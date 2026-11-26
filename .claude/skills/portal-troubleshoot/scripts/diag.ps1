# Read-only diagnostics for the RoK Bot Portal on ARKSERV, compact output. Changes nothing.
#
#   $env:ARKSERV_PASS = '<per session>'
#   diag.ps1                 # services, heartbeat, bots (state, stats/live freshness), recent failed jobs, log tails
#   diag.ps1 -Bot 3          # + that bot's last 25 log lines and 10 jobs
#   diag.ps1 -Logs 60        # longer worker/Apache/PHP tails
param([int]$Bot = 0, [int]$Logs = 15)
$ErrorActionPreference = 'Continue'
$ark = Join-Path $env:USERPROFILE '.claude\skills\arkserv\scripts'
$f = Join-Path $env:TEMP ('portal-diag-' + [Guid]::NewGuid().ToString('N').Substring(0, 6) + '.ps1')

$botSql = if ($Bot -gt 0) { @"
SELECT '--- bot $Bot log';
SELECT CONCAT(DATE_FORMAT(ts,'%m-%d %H:%i:%s'),' ',level,' ',LEFT(message,160)) FROM (SELECT * FROM bot_log WHERE bot_id=$Bot ORDER BY id DESC LIMIT 25) x ORDER BY id;
SELECT '--- bot $Bot jobs';
SELECT CONCAT(id,' ',DATE_FORMAT(created_at,'%m-%d %H:%i'),' ',action,'/',source,' ',status,' ',IFNULL(result_state,''),' ',LEFT(IFNULL(message,''),120)) FROM jobs WHERE bot_id=$Bot ORDER BY id DESC LIMIT 10;
"@ } else { '' }

Set-Content -Path $f -Encoding UTF8 -Value (@"
`$ErrorActionPreference = 'Continue'
"services: worker `$((Get-Service RokBotWorker).Status) | apache `$((Get-Service Apache2.4).Status) | mariadb `$((Get-Service MariaDB).Status)"
`$cfg = Get-Content 'C:\www\auto-rok\config\config.json' -Raw | ConvertFrom-Json
`$opt = Join-Path `$env:TEMP ('rk-' + [guid]::NewGuid().ToString('N') + '.cnf')
Set-Content `$opt -Encoding ASCII -Value "[client]``nuser=`$(`$cfg.db.user)``npassword=`$(`$cfg.db.pass)``nhost=127.0.0.1``nport=3307``ndatabase=`$(`$cfg.db.name)"
@'
SELECT CONCAT('utc ', DATE_FORMAT(UTC_TIMESTAMP(),'%H:%i:%s'), ' | heartbeat ', v, ' (', TIMESTAMPDIFF(SECOND, v, UTC_TIMESTAMP()), ' s ago)') FROM meta WHERE k='worker_heartbeat';
SELECT '--- bots: id name service state | stats age | live age | viewed age | schedules on';
SELECT CONCAT(b.id,' ',b.name,' ',b.service,' ',b.state,' | ',
  IFNULL(CONCAT(TIMESTAMPDIFF(MINUTE,b.stats_at,UTC_TIMESTAMP()),'m'),'-'),' | ',
  IFNULL(CONCAT(TIMESTAMPDIFF(MINUTE,b.live_at,UTC_TIMESTAMP()),'m'),'-'),' | ',
  IFNULL(CONCAT(TIMESTAMPDIFF(MINUTE,b.viewed_at,UTC_TIMESTAMP()),'m'),'-'),' | ',b.schedules_enabled,
  IF(b.state='error', CONCAT(' | ', LEFT(b.state_message,100)), ''))
  FROM bots b ORDER BY b.id;
SELECT '--- failed jobs, last 24 h';
SELECT CONCAT(j.id,' bot ',j.bot_id,' ',DATE_FORMAT(j.created_at,'%m-%d %H:%i'),' ',j.action,'/',j.source,': ',LEFT(IFNULL(j.message,''),140))
  FROM jobs j WHERE j.status='failed' AND j.created_at > UTC_TIMESTAMP() - INTERVAL 1 DAY ORDER BY j.id DESC LIMIT 10;
$botSql
'@ | & 'C:\Program Files\MariaDB 10.11\bin\mariadb.exe' "--defaults-extra-file=`$opt" -N 2>&1
Remove-Item `$opt -Force
'--- worker log'
Get-Content 'C:\ProgramData\RokBot\logs\service-stdout.log' -Tail $Logs
'--- apache errors (botportal)'
Get-Content 'C:\Program Files\Webserver\Apache24\logs\botportal-error.log' -Tail ([math]::Min($Logs, 8)) -ErrorAction SilentlyContinue
'--- php errors'
Get-Content 'C:\www\auto-rok\var\log\php.log' -Tail ([math]::Min($Logs, 8)) -ErrorAction SilentlyContinue
"@)
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $ark 'ark-run.ps1') -Script $f -TimeoutSec 120
Remove-Item $f -Force
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $ark 'ark-disconnect.ps1') | Out-Null
