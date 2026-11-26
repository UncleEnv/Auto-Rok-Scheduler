# Runs ON THE SERVER. Moves the portal from auto-rok.digitalarch.nl to botportal.digitalarch.nl
# (the old name becomes a permanent redirect). Every Apache change is validated with `httpd -t`
# and rolled back on failure: a broken config would take every site on this server down.
$ErrorActionPreference = 'Continue'   # native tools write normal output to stderr
$ap = 'C:\Program Files\Webserver\Apache24'
$httpd = "$ap\bin\httpd.exe"
$dir = "$ap\conf\extra\digitalarch-projects"
$old = "$dir\auto-rok.conf"
$stage1 = "$dir\botportal-stage1.conf"
$final = "$dir\botportal.conf"
$deploy = 'C:\www\auto-rok\deploy'
$cert = 'C:\Certbot\live\botportal.digitalarch.nl\fullchain.pem'

function Apply([string]$what, [scriptblock]$rollback) {
    $test = cmd /c "`"$httpd`" -t 2>&1" | Out-String
    if ($LASTEXITCODE -ne 0 -or $test -notmatch 'Syntax OK') { & $rollback; throw "$what : httpd -t failed, rolled back:`n$test" }
    & $httpd -k restart -n Apache2.4 2>&1 | Out-Null
    Start-Sleep -Seconds 4
    "$what : Apache $((Get-Service Apache2.4).Status)"
}

# Stage 1: port-80 vhost for the new name so certbot can validate it.
if (-not (Test-Path $cert)) {
    Copy-Item "$deploy\botportal-stage1.conf" $stage1 -Force
    Apply 'stage 1' { Remove-Item $stage1 -Force }
    & 'C:\Program Files (x86)\Certbot\bin\certbot.exe' certonly --webroot -w C:\www\acme -d botportal.digitalarch.nl `
        --non-interactive --agree-tos --register-unsafely-without-email 2>&1 |
        Select-String 'Congratulations|expire|rror|fail' | ForEach-Object { $_.Line.Trim() }
    if (-not (Test-Path $cert)) {
        Remove-Item $stage1 -Force; Apply 'undo stage 1' {}
        throw 'Certificate was not issued - previous config restored.'
    }
}

# Stage 2: final config; the old file and the stage-1 file go.
$backup = "$deploy\auto-rok.conf.previous"
if (Test-Path $old) { Move-Item $old $backup -Force }
Remove-Item $stage1 -Force -ErrorAction SilentlyContinue
Copy-Item "$deploy\botportal.conf" $final -Force
Apply 'stage 2' { Remove-Item $final -Force; if (Test-Path $backup) { Copy-Item $backup $old -Force } }

# The worker's service description names the site.
& 'C:\Tools\nssm-2.24\win64\nssm.exe' set RokBotWorker Description 'Runs scheduled and manual Start/Stop jobs for https://botportal.digitalarch.nl (headless Edge).' | Out-Null
'done'
