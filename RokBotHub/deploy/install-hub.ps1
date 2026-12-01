# Runs ON THE SERVER (copy to the server and run elevated, or via the arkserv ark-run.ps1 helper).
# Installs / updates the RokBotHub Windows service with nssm: the live WebSocket hub for the Warhorn PC agents
# (docs/warhorn-portal-integration.md, section 6c). Kestrel listens on 127.0.0.1:5090 ONLY; Apache proxies
# /agent/ws to it (RokBotWeb/deploy/apache-ws.ps1). Same shape as RokBotWeb/deploy/service.ps1 (RokBotWorker).
#
#   install-hub.ps1     runs as the VIRTUAL service account "NT SERVICE\RokBotHub" (CHANGED 2026-11-30: no password, no
#                       new local user, and svc-rokbot / RokBotWorker are never touched -- the first version reset
#                       svc-rokbot's password and re-stored the worker's credential). Rights: read config.json, modify
#                       C:\ProgramData\RokBot\logs.
#
# Prerequisite: C:\Program Files\RokBot\RokBotHub.exe (portal-deploy.ps1 -Hub copies it). Nothing secret is printed.
$ErrorActionPreference = 'Continue'
$nssm = 'C:\Tools\nssm-2.24\win64\nssm.exe'
$exe = 'C:\Program Files\RokBot\RokBotHub.exe'
$name = 'RokBotHub'
$cfgPath = 'C:\www\auto-rok\config\config.json'
$logDir = 'C:\ProgramData\RokBot\logs'
$account = "NT SERVICE\$name"
$port = 5090

if (-not (Test-Path $exe)) { throw "No $exe - run portal-deploy -Hub first." }
if (-not (Test-Path $nssm)) { throw "nssm not found at $nssm" }
New-Item -ItemType Directory -Force $logDir | Out-Null

# Port 5090 must be free or already ours.
$busy = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
$svc = Get-Service $name -ErrorAction SilentlyContinue
if ($busy -and -not ($svc -and $svc.Status -eq 'Running')) { throw "Port $port is in use by PID $($busy[0].OwningProcess) - not ours; stop whatever uses it (the Apache block in botportal.conf is fixed to 5090)." }

# config.json gets hub.notify_secret (shared with PHP: warhorn.php agent_hub_notify). Backed up first; other keys untouched; never printed.
$cfg = Get-Content $cfgPath -Raw | ConvertFrom-Json
if (-not $cfg.PSObject.Properties['hub']) { $cfg | Add-Member -NotePropertyName hub -NotePropertyValue ([pscustomobject]@{}) }
if (-not $cfg.hub.PSObject.Properties['notify_secret'] -or [string]::IsNullOrWhiteSpace($cfg.hub.notify_secret)) {
    Copy-Item $cfgPath "$cfgPath.bak-hub" -Force
    $b = New-Object byte[] 32
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
    $secret = [Convert]::ToBase64String($b).TrimEnd('=').Replace('+', '-').Replace('/', '_')
    $cfg.hub | Add-Member -NotePropertyName notify_secret -NotePropertyValue $secret -Force
    if (-not $cfg.hub.PSObject.Properties['port']) { $cfg.hub | Add-Member -NotePropertyName port -NotePropertyValue $port }
    [IO.File]::WriteAllText($cfgPath, ($cfg | ConvertTo-Json -Depth 10), (New-Object Text.UTF8Encoding($false)))
    'config.json: hub.notify_secret created (backup: config.json.bak-hub)'
} else { 'config.json: hub.notify_secret already present' }
if ($cfg.hub.PSObject.Properties['port']) { $port = [int]$cfg.hub.port }

if (-not $svc) { & $nssm install $name $exe | Out-Null }
& $nssm set $name Application $exe | Out-Null
& $nssm set $name AppParameters "--config $cfgPath" | Out-Null
& $nssm set $name AppDirectory 'C:\Program Files\RokBot' | Out-Null
& $nssm set $name DisplayName 'RoK Bot Portal agent hub' | Out-Null
& $nssm set $name Description 'Live WebSocket hub for the Warhorn PC agents (127.0.0.1 only; Apache proxies /agent/ws).' | Out-Null
& $nssm set $name Start SERVICE_AUTO_START | Out-Null
& $nssm set $name AppStopMethodConsole 15000 | Out-Null      # Ctrl+C = graceful stop (sockets are closed)
& $nssm set $name AppExit Default Restart | Out-Null
& $nssm set $name AppRestartDelay 5000 | Out-Null
& $nssm set $name AppStdout "$logDir\hub-stdout.log" | Out-Null
& $nssm set $name AppStderr "$logDir\hub-stdout.log" | Out-Null
& $nssm set $name AppRotateFiles 1 | Out-Null
& $nssm set $name AppRotateBytes 5242880 | Out-Null
# Virtual service account (the SCM manages it; no password). The service must exist before its SID resolves for icacls.
& sc.exe config $name obj= "$account" 2>&1 | Out-String
icacls $logDir /grant "${account}:(OI)(CI)M" /C /Q | Out-Null
icacls $cfgPath /grant "${account}:R" /C /Q | Out-Null
"rights: $account -> modify $logDir, read $cfgPath"

& $nssm restart $name 2>&1 | Out-String
Start-Sleep -Seconds 8
"Service: $((Get-Service $name).Status), runs as: $((Get-CimInstance Win32_Service -Filter "Name='$name'").StartName)"
try { 'health: ' + (Invoke-RestMethod "http://127.0.0.1:$port/health" -TimeoutSec 5 | ConvertTo-Json -Compress) } catch { "health FAILED: $($_.Exception.Message)" }
Get-Content "$logDir\hub-stdout.log" -Tail 6 -ErrorAction SilentlyContinue
