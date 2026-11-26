# Runs ON THE SERVER (as Administrator). Idempotent: safe to re-run after an update.
#   - creates the rokbot MariaDB database + user (only if config.json does not exist yet)
#   - writes C:\www\auto-rok\config\config.json with a fresh DB password and encryption key
#   - applies the schema / seeds presets (bin/setup.php), creates the first admin if asked
# Usage: provision.ps1 -RootPassword <mariadb root pw> [-AdminUser u -AdminName "Name" -AdminPassword p]
param(
    [Parameter(Mandatory)][string]$RootPassword,
    [string]$AdminUser, [string]$AdminName, [string]$AdminPassword
)
$ErrorActionPreference = 'Stop'
$app = 'C:\www\auto-rok'
$php = 'C:\Program Files\Webserver\PHP 8.4\php.exe'
$mariadb = 'C:\Program Files\MariaDB 10.11\bin\mariadb.exe'
$cfgFile = "$app\config\config.json"

New-Item -ItemType Directory -Force "$app\config", "$app\var\sessions", "$app\var\log" | Out-Null

function New-Secret([int]$bytes) {
    $b = New-Object byte[] $bytes
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
    return $b
}

if (-not (Test-Path $cfgFile)) {
    $dbPass = ([Convert]::ToBase64String((New-Secret 24))) -replace '[+/=]', 'x'
    $key = [Convert]::ToBase64String((New-Secret 32))

    # Root password goes in a throwaway option file, not on a command line.
    $opt = Join-Path $env:TEMP ("rk-" + [guid]::NewGuid().ToString('N') + '.cnf')
    Set-Content -Path $opt -Encoding ASCII -Value "[client]`nuser=root`npassword=$RootPassword`nhost=127.0.0.1`nport=3307"
    try {
        $sql = @"
CREATE DATABASE IF NOT EXISTS rokbot CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS 'rokbot'@'127.0.0.1' IDENTIFIED BY '$dbPass';
CREATE USER IF NOT EXISTS 'rokbot'@'localhost' IDENTIFIED BY '$dbPass';
ALTER USER 'rokbot'@'127.0.0.1' IDENTIFIED BY '$dbPass';
ALTER USER 'rokbot'@'localhost' IDENTIFIED BY '$dbPass';
GRANT ALL PRIVILEGES ON rokbot.* TO 'rokbot'@'127.0.0.1';
GRANT ALL PRIVILEGES ON rokbot.* TO 'rokbot'@'localhost';
FLUSH PRIVILEGES;
"@
        $sql | & $mariadb "--defaults-extra-file=$opt" 2>&1
        if ($LASTEXITCODE -ne 0) { throw "MariaDB provisioning failed ($LASTEXITCODE)" }
    } finally { Remove-Item $opt -Force -ErrorAction SilentlyContinue }

    $cfg = [ordered]@{
        db = [ordered]@{ host = '127.0.0.1'; port = 3307; name = 'rokbot'; user = 'rokbot'; pass = $dbPass }
        secret_key = $key
        worker = [ordered]@{ poll_seconds = 15; max_parallel = 3; headless = $true; action_timeout_seconds = 120; jitter_minutes = 5 }
    }
    [IO.File]::WriteAllText($cfgFile, ($cfg | ConvertTo-Json -Depth 4), (New-Object Text.UTF8Encoding $false))
    "config.json written; database and user created."
} else {
    "config.json exists - database left as is."
}

# Only SYSTEM and Administrators may read the config (DB password + encryption key).
icacls "$app\config" /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F" | Out-Null

$args = @("$app\bin\setup.php")
if ($AdminUser) { $args += @('--admin', $AdminUser, $AdminName, $AdminPassword) }
& $php @args 2>&1
if ($LASTEXITCODE -ne 0) { throw "setup.php failed ($LASTEXITCODE)" }
