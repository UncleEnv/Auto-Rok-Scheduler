# Deploy the RoK Bot Portal to ARKSERV in one go, safely and with compact output.
#
#   $env:ARKSERV_PASS = '<per session>'
#   deploy.ps1 -Preflight                 # read-only: worker state, running/queued jobs, slots in the next hour
#   deploy.ps1 -LintOnly                  # lint all PHP with the server's PHP (staging copy; nothing goes live)
#   deploy.ps1 -Site                      # lint, then copy RokBotWeb (never config\ or var\)
#   deploy.ps1 -Worker                    # stop service, swap RokBotWorker.exe, start
#   deploy.ps1 -Site -Worker -Migrate     # full: lint, DB backup, stop, copy, setup.php, start
#
# -Worker expects a fresh `dotnet publish` in RokBotWorker\bin\publish (see SKILL.md).
# Every run ends with an HTTPS smoke check and drops the share mapping.
param([switch]$Preflight, [switch]$LintOnly, [switch]$Site, [switch]$Worker, [switch]$Migrate, [switch]$Force)
$ErrorActionPreference = 'Continue'
$ark = Join-Path $env:USERPROFILE '.claude\skills\arkserv\scripts'
. (Join-Path $ark 'ark-common.ps1')
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..\..')).Path
$server = Get-ArkHost
$null = Get-ArkCredential
$unc = Connect-ArkShare $server
$tmp = Join-Path $env:TEMP ('portal-deploy-' + [Guid]::NewGuid().ToString('N').Substring(0, 6))
New-Item -ItemType Directory -Force $tmp | Out-Null

function Invoke-Remote([string]$name, [string]$body, [int]$timeout = 600) {
    $f = Join-Path $tmp "$name.ps1"
    Set-Content -Path $f -Value $body -Encoding UTF8
    & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $ark 'ark-run.ps1') -Script $f -TimeoutSec $timeout
}

# Builds a mariadb option file from the app's own config (rokbot user, not root) - server-side.
$dbOpt = @'
$cfg = Get-Content 'C:\www\auto-rok\config\config.json' -Raw | ConvertFrom-Json
$opt = Join-Path $env:TEMP ("rk-" + [guid]::NewGuid().ToString('N') + '.cnf')
Set-Content $opt -Encoding ASCII -Value "[client]`nuser=$($cfg.db.user)`npassword=$($cfg.db.pass)`nhost=127.0.0.1`nport=3307`ndatabase=$($cfg.db.name)"
'@

# ---------------------------------------------------------------- preflight (always)
$pre = Invoke-Remote 'preflight' (@"
`$ErrorActionPreference = 'Continue'
$dbOpt
"worker: `$((Get-Service RokBotWorker).Status) | apache: `$((Get-Service Apache2.4).Status)"
`$q = @'
SELECT CONCAT('jobs running/queued: ', COUNT(IF(status='running',1,NULL)), '/', COUNT(IF(status='queued',1,NULL))) FROM jobs WHERE status IN ('running','queued');
SELECT CONCAT('next 60 min: ', IFNULL(GROUP_CONCAT(x ORDER BY t SEPARATOR ', '), 'nothing')) FROM (
  SELECT DATE_FORMAT(e.run_at_utc - INTERVAL COALESCE(bs.stop_before, s.event_stop_before) MINUTE, '%H:%i stop') x,
         e.run_at_utc - INTERVAL COALESCE(bs.stop_before, s.event_stop_before) MINUTE t
    FROM schedule_entries e JOIN schedules s ON s.id=e.schedule_id JOIN bot_schedules bs ON bs.schedule_id=s.id
   WHERE e.action='event' AND e.enabled=1
  UNION SELECT DATE_FORMAT(e.run_at_utc + INTERVAL COALESCE(bs.start_after, s.event_start_after) MINUTE, '%H:%i start'),
         e.run_at_utc + INTERVAL COALESCE(bs.start_after, s.event_start_after) MINUTE
    FROM schedule_entries e JOIN schedules s ON s.id=e.schedule_id JOIN bot_schedules bs ON bs.schedule_id=s.id
   WHERE e.action='event' AND e.enabled=1
  UNION SELECT DATE_FORMAT(e.run_at_utc, '%H:%i ') , e.run_at_utc FROM schedule_entries e
   WHERE e.kind='once' AND e.action IN ('start','stop') AND e.enabled=1
) z WHERE t BETWEEN UTC_TIMESTAMP() AND UTC_TIMESTAMP() + INTERVAL 60 MINUTE;
SELECT CONCAT('utc now: ', DATE_FORMAT(UTC_TIMESTAMP(), '%H:%i'), ' | schema v', v) FROM meta WHERE k='schema_version';
'@
`$q | & 'C:\Program Files\MariaDB 10.11\bin\mariadb.exe' "--defaults-extra-file=`$opt" -N 2>&1
Remove-Item `$opt -Force
"@)
$pre
$busy = $pre -match 'running/queued: [1-9]'
$soon = ($pre -match 'next 60 min: (?!nothing)') -and ($Worker -or $Migrate)
if ($Preflight -and -not ($LintOnly -or $Site -or $Worker -or $Migrate)) { Disconnect-ArkShare $server; Remove-Item $tmp -Recurse -Force; exit 0 }
if (($busy -or $soon) -and ($Worker -or $Migrate) -and -not $Force) {
    "STOP: a job is running/queued or a dated slot is due within the hour (lines above; weekly"
    "entries are not listed). A slot that falls inside the ~30 s restart would be missed. Pick a"
    "moment clear of it and re-run with -Force (stopping waits up to 25 s for running jobs)."
    Disconnect-ArkShare $server; Remove-Item $tmp -Recurse -Force; exit 5
}

# ---------------------------------------------------------------- lint (site deploys and -LintOnly)
if ($Site -or $LintOnly) {
    $stage = "$unc\Tools\portal-stage"
    Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
    robocopy (Join-Path $repo 'RokBotWeb') $stage /E /XD config var /NFL /NDL /NJH /NJS /NP | Out-Null
    $lint = Invoke-Remote 'lint' @'
$bad = 0
Get-ChildItem C:\Tools\portal-stage -Recurse -Filter *.php | ForEach-Object {
    $o = & 'C:\Program Files\Webserver\PHP 8.4\php.exe' -l $_.FullName 2>&1 | Out-String
    if ($o -notmatch 'No syntax errors') { $bad++; $o.Trim() }
}
"lint: $bad file(s) with errors"
Remove-Item C:\Tools\portal-stage -Recurse -Force
'@
    $lint
    if ($lint -notmatch 'lint: 0 file') { "STOP: fix the PHP errors first."; Disconnect-ArkShare $server; exit 6 }
    if ($LintOnly) { Disconnect-ArkShare $server; Remove-Item $tmp -Recurse -Force; exit 0 }
}

# ---------------------------------------------------------------- backup + stop
if ($Migrate) {
    Invoke-Remote 'backup' (@"
$dbOpt
`$dump = "C:\www\auto-rok\var\backup-`$(Get-Date -Format yyyyMMdd-HHmmss).sql"
& 'C:\Program Files\MariaDB 10.11\bin\mariadb-dump.exe' "--defaults-extra-file=`$opt" --single-transaction --result-file=`$dump 2>&1 | Out-String
Remove-Item `$opt -Force
"db backup: `$dump (`$((Get-Item `$dump).Length) bytes)"
"@)
}
if ($Worker -or $Migrate) {
    Invoke-Remote 'stop' "& 'C:\Tools\nssm-2.24\win64\nssm.exe' stop RokBotWorker 2>&1 | Out-Null; ""worker: `$((Get-Service RokBotWorker).Status)"""
}

# ---------------------------------------------------------------- copy
if ($Site) {
    $src = Join-Path $repo 'RokBotWeb'
    robocopy $src "$unc\www\auto-rok" /E /XD (Join-Path $src 'config') (Join-Path $src 'var') /XF config.json /NFL /NDL /NJH /NJS /NP | Out-Null
    "site copied (robocopy exit $LASTEXITCODE; below 8 = ok)"
}
if ($Worker) {
    $exe = Join-Path $repo 'RokBotWorker\bin\publish\RokBotWorker.exe'
    if (-not (Test-Path $exe)) { "STOP: no published exe at $exe - run dotnet publish first." }
    else {
        Copy-Item $exe "$unc\Program Files\RokBot\" -Force
        "worker exe: $((Get-Item "$unc\Program Files\RokBot\RokBotWorker.exe").LastWriteTime) (local build $((Get-Item $exe).LastWriteTime))"
    }
}

# ---------------------------------------------------------------- migrate + start
$tail = @'
& 'C:\Tools\nssm-2.24\win64\nssm.exe' start RokBotWorker 2>&1 | Out-Null
Start-Sleep -Seconds 10
"worker: $((Get-Service RokBotWorker).Status)"
Get-Content 'C:\ProgramData\RokBot\logs\service-stdout.log' -Tail 3
'@
if ($Migrate) { Invoke-Remote 'migrate' ("& 'C:\Program Files\Webserver\PHP 8.4\php.exe' 'C:\www\auto-rok\bin\setup.php' 2>&1 | Out-String`n" + $tail) }
elseif ($Worker) { Invoke-Remote 'start' $tail }

# ---------------------------------------------------------------- smoke
try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri 'https://botportal.digitalarch.nl/login' -TimeoutSec 20
    "smoke: https /login -> $($r.StatusCode)"
} catch { "smoke: https /login FAILED - $($_.Exception.Message)" }

Disconnect-ArkShare $server
Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
