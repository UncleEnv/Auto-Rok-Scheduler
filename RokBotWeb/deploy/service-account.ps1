# Runs ON THE SERVER. Moves the worker off LocalSystem (where Chromium refuses to start in
# the service session) onto a dedicated, non-admin local account. The password is random and
# only ever stored in the service configuration (LSA secret); nobody needs to know it.
$ErrorActionPreference = 'Continue'
$user = 'svc-rokbot'
$nssm = 'C:\Tools\nssm-2.24\win64\nssm.exe'

$chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!#%+'
$bytes = New-Object byte[] 28
[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$pw = -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })

if (-not (Get-LocalUser $user -ErrorAction SilentlyContinue)) {
    New-LocalUser -Name $user -Password (ConvertTo-SecureString $pw -AsPlainText -Force) -PasswordNeverExpires `
        -UserMayNotChangePassword -Description 'Runs the RokBotWorker service (RoK Bot Portal)' | Out-Null
    "created $user"
} else {
    Set-LocalUser -Name $user -Password (ConvertTo-SecureString $pw -AsPlainText -Force)
    "reset password of $user"
}

& $nssm stop RokBotWorker 2>&1 | Out-Null
# Stray browsers from the LocalSystem attempt would hold the profile folder.
Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" |
    Where-Object { $_.CommandLine -match 'ProgramData\\RokBot\\BrowserProfiles' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

icacls 'C:\ProgramData\RokBot' /grant "${user}:(OI)(CI)M" /T /C /Q | Out-Null
icacls 'C:\www\auto-rok\config' /grant "${user}:(OI)(CI)R" /T /C /Q | Out-Null

& $nssm set RokBotWorker ObjectName ".\$user" $pw 2>&1 | Out-String
& $nssm start RokBotWorker 2>&1 | Out-String
Start-Sleep -Seconds 20
"Service: $((Get-Service RokBotWorker).Status), runs as: $((Get-CimInstance Win32_Service -Filter "Name='RokBotWorker'").StartName)"
Get-Content 'C:\ProgramData\RokBot\logs\service-stdout.log' -Tail 6 -ErrorAction SilentlyContinue
