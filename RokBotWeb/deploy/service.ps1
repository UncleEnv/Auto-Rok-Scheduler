# Runs ON THE SERVER. Installs/updates the RokBotWorker Windows service with nssm (LocalSystem).
$ErrorActionPreference = 'Continue'
$nssm = 'C:\Tools\nssm-2.24\win64\nssm.exe'
$exe = 'C:\Program Files\RokBot\RokBotWorker.exe'
$name = 'RokBotWorker'
New-Item -ItemType Directory -Force 'C:\ProgramData\RokBot\logs' | Out-Null

if (-not (Get-Service $name -ErrorAction SilentlyContinue)) {
    & $nssm install $name $exe | Out-Null
}
& $nssm set $name AppParameters '--config C:\www\auto-rok\config\config.json' | Out-Null
& $nssm set $name AppDirectory 'C:\Program Files\RokBot' | Out-Null
& $nssm set $name DisplayName 'RoK Bot Portal worker' | Out-Null
& $nssm set $name Description 'Runs scheduled and manual Start/Stop jobs for https://botportal.digitalarch.nl (headless Edge).' | Out-Null
& $nssm set $name Start SERVICE_AUTO_START | Out-Null
& $nssm set $name AppStopMethodConsole 30000 | Out-Null      # Ctrl+C = graceful stop, jobs get 25 s
& $nssm set $name AppExit Default Restart | Out-Null
& $nssm set $name AppRestartDelay 10000 | Out-Null
& $nssm set $name AppStdout 'C:\ProgramData\RokBot\logs\service-stdout.log' | Out-Null
& $nssm set $name AppStderr 'C:\ProgramData\RokBot\logs\service-stdout.log' | Out-Null
& $nssm set $name AppRotateFiles 1 | Out-Null
& $nssm set $name AppRotateBytes 5242880 | Out-Null

& $nssm restart $name 2>&1 | Out-String
Start-Sleep -Seconds 25
"Service: $((Get-Service $name).Status)"
Get-Content 'C:\ProgramData\RokBot\logs\service-stdout.log' -Tail 15 -ErrorAction SilentlyContinue
