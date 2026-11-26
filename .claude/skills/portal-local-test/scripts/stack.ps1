# A throwaway local copy of the portal: the server's exact PHP 8.4 + MariaDB 10.11 binaries,
# a scratch database on 127.0.0.1:3399, and `php -S` on http://127.0.0.1:8088.
#
#   stack.ps1 -Up [-Old <git-ref>]  # copy binaries (once; needs ARKSERV_PASS), init DB, run setup, start both
#   stack.ps1 -Down                  # stop everything this stack started and delete it (+ C:\ProgramData\RokBot)
#
# -Old <ref> first creates the database with the RokBotWeb code from that git ref (e.g. the
# last deployed commit), then runs the current setup.php over it - the way to test a migration.
# Logins after -Up: admin `admin` / `localadmin1`. Nothing here touches the real server or site.
param([switch]$Up, [switch]$Down, [string]$Old)
$ErrorActionPreference = 'Continue'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..\..')).Path
$T = Join-Path $env:TEMP 'portal-stack'
$php = Join-Path $T 'php\php.exe'
$phpArgs = @('-c', (Join-Path $T 'php\php.ini'), '-d', "extension_dir=$(Join-Path $T 'php\ext')")
$db = Join-Path $T 'mariadb\bin\mariadb.exe'
$cfg = Join-Path $T 'cfg\config.json'
# Explicit --host/--port: PowerShell splits a bare -h127.0.0.1 at the dots.
$dbArgs = @('--host=127.0.0.1', '--port=3399', '--user=root', '--password=localtest')

if ($Down) {
    Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'php|mysqld|msedge|RokBotWorker' -and $_.CommandLine -match 'portal-stack|ProgramData\\RokBot' } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 2
    # The worker, run locally, keeps signed-in browser profiles there - never leave them behind.
    foreach ($d in $T, 'C:\ProgramData\RokBot') { Remove-Item $d -Recurse -Force -ErrorAction SilentlyContinue; "$d gone: $(-not (Test-Path $d))" }
    exit 0
}
if (-not $Up) { 'Use -Up or -Down.'; exit 1 }

if (-not (Test-Path $php) -or -not (Test-Path $db)) {
    $ark = Join-Path $env:USERPROFILE '.claude\skills\arkserv\scripts'
    . (Join-Path $ark 'ark-common.ps1')
    $server = Get-ArkHost; $null = Get-ArkCredential; $unc = Connect-ArkShare $server
    New-Item -ItemType Directory -Force $T | Out-Null
    Copy-Item -Recurse -Force "$unc\Program Files\Webserver\PHP 8.4" (Join-Path $T 'php')
    Copy-Item -Recurse -Force "$unc\Program Files\MariaDB 10.11" (Join-Path $T 'mariadb')
    Disconnect-ArkShare $server
    'binaries copied from the server'
}

$data = Join-Path $T 'data'
if (-not (Test-Path $data)) {
    & (Join-Path $T 'mariadb\bin\mariadb-install-db.exe') "--datadir=$data" --port=3399 --password=localtest 2>&1 | Select-Object -Last 1
}
Start-Process -WindowStyle Hidden -FilePath (Join-Path $T 'mariadb\bin\mysqld.exe') -ArgumentList '--no-defaults', "--datadir=$data", '--port=3399', '--bind-address=127.0.0.1'
foreach ($i in 1..30) { & $db @dbArgs -e 'select 1' 2>$null | Out-Null; if ($LASTEXITCODE -eq 0) { break }; Start-Sleep 1 }
# SQL over stdin: PowerShell 5 mangles quoted -e arguments to native programs.
@"
CREATE DATABASE IF NOT EXISTS rokbot CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS 'rokbot'@'127.0.0.1' IDENTIFIED BY 'testpw123';
GRANT ALL ON rokbot.* TO 'rokbot'@'127.0.0.1';
"@ | & $db @dbArgs 2>&1

if (-not (Test-Path $cfg)) {
    New-Item -ItemType Directory -Force (Split-Path $cfg) | Out-Null
    $key = [Convert]::ToBase64String((1..32 | ForEach-Object { Get-Random -Maximum 256 }) -as [byte[]])
    # Live features off by default so a local worker never polls the real site unasked.
    Set-Content $cfg -Encoding ASCII -Value ('{"db":{"host":"127.0.0.1","port":3399,"name":"rokbot","user":"rokbot","pass":"testpw123"},"secret_key":"' + $key + '","worker":{"poll_seconds":5,"max_parallel":3,"headless":true,"action_timeout_seconds":120,"jitter_minutes":5,"stats_refresh_minutes":0,"live_seconds":0,"live_stats_seconds":0}}')
}
$env:ROKBOT_CONFIG = $cfg

if ($Old) {
    $oldDir = Join-Path $T 'old'
    Remove-Item $oldDir -Recurse -Force -ErrorAction SilentlyContinue; New-Item -ItemType Directory $oldDir | Out-Null
    # Through cmd: a PowerShell pipe would re-encode the binary tar stream.
    cmd /c "cd /d `"$repo`" && git archive $Old RokBotWeb | tar -x -C `"$oldDir`""
    "== setup with $Old"; & $php @phpArgs (Join-Path $oldDir 'RokBotWeb\bin\setup.php') --admin admin Admin localadmin1
}
'== setup (current)'; & $php @phpArgs (Join-Path $repo 'RokBotWeb\bin\setup.php') --admin admin Admin localadmin1

Start-Process -WindowStyle Hidden -WorkingDirectory (Join-Path $repo 'RokBotWeb\public') -FilePath $php -ArgumentList ($phpArgs + @('-S', '127.0.0.1:8088', 'index.php'))
Start-Sleep 2
try { "site: http://127.0.0.1:8088/login -> $((Invoke-WebRequest -UseBasicParsing http://127.0.0.1:8088/login -TimeoutSec 10).StatusCode)" } catch { "site: not answering - $($_.Exception.Message)" }
"config for the worker / ROKBOT_CONFIG: $cfg"
"db shell: & '$db' --host=127.0.0.1 --port=3399 -uroot -plocaltest rokbot"
