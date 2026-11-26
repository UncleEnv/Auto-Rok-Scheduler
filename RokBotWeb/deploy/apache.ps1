# Runs ON THE SERVER. Installs the portal vhost (botportal.digitalarch.nl) without ever leaving
# Apache in a broken state: every change is validated with `httpd -t` first and rolled back if
# the test fails. Fresh install only — botportal.conf also serves the old auto-rok.digitalarch.nl
# redirect, whose certificate must exist too (it does on the current server). The live server
# was moved over with rename-host.ps1.
$ErrorActionPreference = 'Continue'   # native tools write normal output to stderr
$ap = 'C:\Program Files\Webserver\Apache24'
$httpd = "$ap\bin\httpd.exe"
$target = "$ap\conf\extra\digitalarch-projects\botportal.conf"
$cert = 'C:\Certbot\live\botportal.digitalarch.nl\fullchain.pem'
$deploy = 'C:\www\auto-rok\deploy'

function Install-Vhost([string]$source) {
    $backup = $null
    if (Test-Path $target) { $backup = "$target.bak"; Copy-Item $target $backup -Force }
    Copy-Item $source $target -Force
    $test = cmd /c "`"$httpd`" -t 2>&1" | Out-String
    if ($LASTEXITCODE -ne 0 -or $test -notmatch 'Syntax OK') {
        if ($backup) { Copy-Item $backup $target -Force } else { Remove-Item $target -Force }
        throw "httpd -t failed, change rolled back:`n$test"
    }
    & $httpd -k restart -n Apache2.4 2>&1 | Out-String
    Start-Sleep -Seconds 4
    "Apache restarted with $(Split-Path $source -Leaf): $((Get-Service Apache2.4).Status)"
}

if (-not (Test-Path $cert)) {
    Install-Vhost "$deploy\bootstrap.conf"
    & 'C:\Program Files (x86)\Certbot\bin\certbot.exe' certonly --webroot -w C:\www\acme -d botportal.digitalarch.nl `
        --non-interactive --agree-tos --register-unsafely-without-email 2>&1 | Out-String
    if (-not (Test-Path $cert)) { throw 'Certificate was not issued - HTTP bootstrap vhost left in place.' }
}
Install-Vhost "$deploy\botportal.conf"
