---
name: portal-local-test
description: Test RokBotWeb/RokBotWorker changes on a throwaway local copy (the server's exact PHP 8.4 + MariaDB 10.11 on this PC), including migrations from the deployed version, a regression smoke test, and running the worker against the scratch DB. Use before deploying anything non-trivial; never test against the live site.
---
# Local test stack

```bash
S="$(cygpath -w .claude/skills/portal-local-test/scripts/stack.ps1)"
ARKSERV_PASS="$PW" powershell -NoProfile -ExecutionPolicy Bypass -File "$S" -Up            # first run copies binaries from ARKSERV
ARKSERV_PASS="$PW" powershell -NoProfile -ExecutionPolicy Bypass -File "$S" -Up -Old <ref> # DB built by deployed code, then migrated
bash .claude/skills/portal-local-test/scripts/smoke.sh                                      # 18 checks, prints failures only
powershell -NoProfile -ExecutionPolicy Bypass -File "$S" -Down                              # ALWAYS when done
```

- Site: http://127.0.0.1:8088 (admin `admin` / `localadmin1`), DB 127.0.0.1:3399 (root /
  `localtest`). Config at `%TEMP%\portal-stack\cfg\config.json` - point `ROKBOT_CONFIG` at it.
- `-Old <ref>`: use the commit that is live (see `git log`) to rehearse a schema migration.
- Live features (stats refresh, live troops) are **off** in the local config, so a local worker
  never polls the real site unless you switch them on for a deliberate, read-only test.

## Running the worker locally

```bash
"/c/Program Files/dotnet/dotnet.exe" build RokBotWorker/RokBotWorker.csproj -v q --nologo
timeout 60 "/c/Program Files/dotnet/dotnet.exe" run --project RokBotWorker/RokBotWorker.csproj --no-build -- --config "$(cygpath -w "$TEMP/portal-stack/cfg/config.json")"
```
- Before starting it, **cancel queued jobs and detach test bots** whose made-up logins could
  belong to real people on rokbots.org / auto-rok.pro. A bot with a nonsense login
  (`rokbot-pipeline-test-nouser-…`) is the safe way to test the whole pipeline: it fails with
  "Wrong username or password" and touches no account.
- It writes browser profiles to `C:\ProgramData\RokBot` on **this PC** - `-Down` deletes them
  (they can hold a signed-in session).

## Scheduling logic without a database

For `Occurrences` / `Db.Expand` changes, a throwaway console project in `%TEMP%` that
`<Compile Include>`s `RokBotWorker\Occurrences.cs`, `Db.cs`, `Log.cs` (+ MySqlConnector) and
sweeps 15 s ticks across the interesting moments is fastest (exact stop, start within
jitter, fires once, guard after an edit, midnight). Delete it afterwards.

## Screenshots

Headless Edge with `--remote-debugging-port` + a small CDP script (see **site-recon**) - log
in, navigate, `Page.captureScreenshot`. Pass `--timezone=Europe/Amsterdam` to check local-time
rendering, and use `MSYS_NO_PATHCONV=1` when passing `/paths` from Git Bash.
