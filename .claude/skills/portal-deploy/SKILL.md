---
name: portal-deploy
description: Deploy RokBotWeb (PHP site) and/or RokBotWorker (Windows service) to ARKSERV safely - preflight of running jobs and upcoming slots, PHP lint on the server, DB backup + migration, service restart, HTTPS smoke check. Use for every change that has to go live on botportal.digitalarch.nl.
---
# Deploy the RoK Bot Portal

One script does it all: `.claude/skills/portal-deploy/scripts/deploy.ps1`. It needs the ARKSERV
admin password **from the user, per session** (never store it) - ask for it if you don't have it.

```bash
D="$(cygpath -w .claude/skills/portal-deploy/scripts/deploy.ps1)"
run() { ARKSERV_PASS="$PW" powershell -NoProfile -ExecutionPolicy Bypass -File "$D" "$@"; }
run -Preflight                 # read-only: worker/apache state, jobs running/queued, slots due in 60 min, schema version
run -LintOnly                  # php -l every file with the server's PHP, from a staging copy
run -Site                      # lint, then copy RokBotWeb (config\ and var\ are never touched)
run -Worker                    # stop service, swap exe, start, show log tail
run -Site -Worker -Migrate     # + DB backup to C:\www\auto-rok\var\backup-*.sql and bin/setup.php
run -BackupOnly                # just the DB backup (added 2026-11-30)
run -Hub                       # RokBotHub (agent WebSocket service): stop, swap exe, start, /health. Independent of jobs/slots. Needs RokBotHub\bin\publish
```

## Steps

1. **Check whose changes you are shipping**: `git status` / `git log -3`. The ROK-BOT (Warhorn)
   session also edits `RokBotWeb/`. Don't deploy work you haven't seen unless the user says so.
2. Build what changed:
   - Worker or engine (`RokBotWorker/`, `AutoRokScheduler/Services|Models`):
     `"/c/Program Files/dotnet/dotnet.exe" publish RokBotWorker/RokBotWorker.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -o RokBotWorker/bin/publish -v q --nologo`
   - Agent hub (`RokBotHub/`): `"/c/Program Files/dotnet/dotnet.exe" publish RokBotHub/RokBotHub.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -o RokBotHub/bin/publish -v q --nologo`; test: `dotnet run --project RokBotHub.Tests -c Release`. FIRST install on the server (once): `-Site -Hub`, then `RokBotHub\deploy\install-hub.ps1`, then `RokBotWeb\deploy\apache-ws.ps1` (both via the arkserv skill, owner's OK).
   - Desktop must still build: `"/c/Program Files/dotnet/dotnet.exe" build AutoRokScheduler/AutoRokScheduler.csproj -v q --nologo`
3. `run -Preflight`. If a job is running, or a slot is due within a few minutes, wait - a
   restart takes ~30 s and the worker does **not** catch up a slot it was down for. The script
   refuses `-Worker`/`-Migrate` when something is due within the hour unless you pass `-Force`
   (do that only after you've checked the slot times shown are clear of the next minute or two).
4. Deploy with the smallest set of switches. Schema changed? Use `-Migrate` (it backs up first).
   Until 2026-11-30 that backup was 0 bytes (mariadb-dump rejected the option file's `database=` line) and the
   migration ran anyway. Fixed: the DB name is passed as an argument and the deploy stops when the backup is under
   1 KB. Still read the `db backup: ... (N bytes)` line.
5. Verify the thing you changed on the live site, read-only (see portal-troubleshoot for the
   status/card readers). For worker changes, at least watch the log tail the script prints.

## Rules

- Site-only PHP/CSS/JS changes don't need a worker restart.
- Never copy `RokBotWeb/config/` (DB password, encryption key) or `var/` (sessions, backups).
- Apache/vhost/cert changes are **not** part of this script: they affect other sites. Use the
  validated scripts in `RokBotWeb/deploy/` (`apache.ps1`) via the **arkserv** skill, and ask first.
- Output is deliberately short; don't add `Get-Content` of whole logs.
