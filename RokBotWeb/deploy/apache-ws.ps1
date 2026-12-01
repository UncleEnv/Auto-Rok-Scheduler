# Runs ON THE SERVER. DO NOT RUN BEFORE THE HUB SERVICE EXISTS (RokBotHub/deploy/install-hub.ps1) - harmless if you do, but pointless.
#
# Puts the WebSocket proxy for the Warhorn agent hub into the botportal vhost ONLY:
#     ProxyPass        "/agent/ws" "ws://127.0.0.1:5090/agent/ws"
#     ProxyPassReverse "/agent/ws" "ws://127.0.0.1:5090/agent/ws"
# (the block already sits in RokBotWeb/deploy/botportal.conf inside <IfModule proxy_wstunnel_module>, so it is inert until the modules
# are loaded and apache.ps1 keeps it on every later vhost install). This script:
#   1. checks mod_proxy + mod_proxy_wstunnel are loaded (httpd -M); if not, enables them in httpd.conf (uncomment / append the two
#      LoadModule lines; both .so files must exist). It REFUSES to continue when httpd.conf contains `ProxyRequests On` (an open forward
#      proxy on a shared production server) and never touches another vhost.
#   2. installs C:\www\auto-rok\deploy\botportal.conf as the vhost (deployed there by portal-deploy -Site),
#   3. runs `httpd -t` BEFORE any restart; on any failure BOTH files are rolled back from their backups and Apache is left as it was
#      (a restart is only done after "Syntax OK"; if the restart itself leaves Apache stopped the old files are restored and started again).
# Backups: httpd.conf.bak-ws and botportal.conf.bak (next to the originals).
#
#   apache-ws.ps1               apply
#   apache-ws.ps1 -Check        read-only: show modules, ProxyRequests, whether the vhost has the block; changes nothing
param([switch]$Check)
$ErrorActionPreference = 'Continue'   # native tools write normal output to stderr
$ap = 'C:\Program Files\Webserver\Apache24'
$httpd = "$ap\bin\httpd.exe"
$conf = "$ap\conf\httpd.conf"
$target = "$ap\conf\extra\digitalarch-projects\botportal.conf"
$source = 'C:\www\auto-rok\deploy\botportal.conf'
$modules = [ordered]@{
    proxy_module           = 'modules/mod_proxy.so'
    proxy_wstunnel_module  = 'modules/mod_proxy_wstunnel.so'
}

function Get-LoadedModules { (cmd /c "`"$httpd`" -M 2>&1" | Out-String) }
function Test-Config { $t = cmd /c "`"$httpd`" -t 2>&1" | Out-String; [pscustomobject]@{ Ok = ($LASTEXITCODE -eq 0 -and $t -match 'Syntax OK'); Text = $t } }

$loaded = Get-LoadedModules
$missing = @($modules.Keys | Where-Object { $loaded -notmatch "\b$_\b" })
$confText = Get-Content $conf -Raw
$openProxy = $confText -match '(?im)^\s*ProxyRequests\s+On\b'
$hasBlock = (Test-Path $target) -and ((Get-Content $target -Raw) -match 'ProxyPass\s+"/agent/ws"')
"modules missing: $(if ($missing) { $missing -join ', ' } else { 'none' }) | ProxyRequests On in httpd.conf: $openProxy | vhost has /agent/ws block: $hasBlock | Apache: $((Get-Service Apache2.4).Status)"
if ($Check) { return }
if ($openProxy) { throw 'httpd.conf has "ProxyRequests On" - refusing to enable mod_proxy on a shared production server. Nothing was changed.' }
if (-not (Test-Path $source)) { throw "$source is missing - run portal-deploy -Site first." }
if ((Get-Content $source -Raw) -notmatch 'ProxyPass\s+"/agent/ws"') { throw "$source has no /agent/ws block - deploy the current RokBotWeb first." }
if (-not (Get-Service Apache2.4 -ErrorAction SilentlyContinue)) { throw 'service Apache2.4 not found' }

function Restore-All {
    if (Test-Path "$conf.bak-ws") { Copy-Item "$conf.bak-ws" $conf -Force }
    if (Test-Path "$target.bak") { Copy-Item "$target.bak" $target -Force }
}

Copy-Item $conf "$conf.bak-ws" -Force
Copy-Item $target "$target.bak" -Force

# 1. modules
foreach ($m in $missing) {
    $so = "$ap\$($modules[$m])"
    if (-not (Test-Path $so)) { Restore-All; throw "$so does not exist - cannot enable $m." }
    $line = "LoadModule $m $($modules[$m])"
    $confText = Get-Content $conf -Raw
    $re = "(?m)^\s*#\s*LoadModule\s+$m\s+\S+\s*$"
    if ($confText -match $re) { $confText = [regex]::Replace($confText, $re, $line) }
    else { $confText = $confText.TrimEnd() + "`r`n$line`r`n" }
    Set-Content -Path $conf -Value $confText -Encoding ASCII -NoNewline
}

# 2. vhost (only the botportal conf is replaced)
Copy-Item $source $target -Force

# 3. validate BEFORE restarting
$t = Test-Config
if (-not $t.Ok) { Restore-All; throw "httpd -t failed, everything rolled back (Apache was not restarted):`n$($t.Text)" }

& $httpd -k restart -n Apache2.4 2>&1 | Out-String
Start-Sleep -Seconds 5
if ((Get-Service Apache2.4).Status -ne 'Running') {
    Restore-All
    & $httpd -k start -n Apache2.4 2>&1 | Out-String
    Start-Sleep -Seconds 4
    throw "Apache did not come back after the restart - files rolled back, Apache is $((Get-Service Apache2.4).Status)."
}
$after = Get-LoadedModules
"Apache restarted: $((Get-Service Apache2.4).Status) | proxy_module: $($after -match '\bproxy_module\b') | proxy_wstunnel_module: $($after -match '\bproxy_wstunnel_module\b')"
try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri 'https://botportal.digitalarch.nl/login' -TimeoutSec 20
    "smoke: /login -> $($r.StatusCode)"
} catch { "smoke: /login FAILED - $($_.Exception.Message)" }
# The proxied endpoint: without an Authorization header the hub answers 400 (not a WebSocket request) or 401; 503 means the hub is down.
try { (Invoke-WebRequest -UseBasicParsing -Uri 'https://botportal.digitalarch.nl/agent/ws' -TimeoutSec 10).StatusCode }
catch { "smoke: /agent/ws -> $([int]$_.Exception.Response.StatusCode) (400/401 = reaches the hub, 503 = hub not running, 404 = block not active)" }
