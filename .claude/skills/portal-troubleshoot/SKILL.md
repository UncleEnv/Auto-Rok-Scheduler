---
name: portal-troubleshoot
description: Diagnose RoK Bot Portal problems - a run failed, a bot didn't start/stop on schedule, stats or troops look stale or wrong, the runner shows offline, a page errors, sign-in fails. Read-only diagnostics first (one script), then a table of known causes from real incidents.
---
# Troubleshoot the RoK Bot Portal

**Rule: look before you change.** One read-only call answers most questions:

```bash
D="$(cygpath -w .claude/skills/portal-troubleshoot/scripts/diag.ps1)"
ARKSERV_PASS="$PW" powershell -NoProfile -ExecutionPolicy Bypass -File "$D"            # overview
ARKSERV_PASS="$PW" powershell -NoProfile -ExecutionPolicy Bypass -File "$D" -Bot 1     # + bot 1 log & jobs
```
It prints services, heartbeat age, every bot (state | stats age | live age | viewed age |
schedules on), failed jobs of the last 24 h, and short worker / Apache / PHP log tails.
The password comes from the user, per session.

Delegate log reading to the `scout` agent when the output is long; ask it for the
lines that matter plus `path:line` refs, not the dump.

## Ladder

1. **Is it running?** worker `Running` and heartbeat < 60 s. If not → service log tail, then
   `nssm` state (arkserv skill). Heartbeat stale but service Running → DB unreachable (log).
2. **Did the slot fire?** `-Bot N` → look for "Schedule fired: …" at the slot time. None:
   - bot's schedules paused (`schedules on` = 0), member disabled, or entry disabled;
   - the slot was at/before the guard (entry edited, schedule attached, timing changed) - by design;
   - the worker was down at that moment - no catch-up, by design.
3. **Did the run succeed?** The job line + bot log show the site's own words
   ("Sign-in failed: …", "Start did not take effect … The site says: …").
4. **Is the display stale?** Compare stats/live ages with what the page shows. Stats refresh on
   every browser run, hourly (`auto` check), and every 5 min while someone views the bot; live
   troops/AP every minute only while viewed.
5. Only then reproduce: read-only on the live site (Check button / status job), or locally with
   the **portal-local-test** stack. Never toggle a real bot to "see what happens".

## Known causes (real incidents)

| Symptom | Cause | Fix |
|---|---|---|
| `session not created: Microsoft Edge failed to start: crashed` / DevToolsActivePort | Worker running as LocalSystem, or a stray Edge holding `C:\ProgramData\RokBot\BrowserProfiles\bot-N` | Service must run as `svc-rokbot` (`deploy\service-account.ps1`); `BrowserProcessCleanup` handles strays |
| `Sign-in failed: Wrong username or password.` | Wrong bot credentials (often an old auto-rok.com login) | Member edits the bot; the hourly refresh skips bots in `error` on purpose |
| Gems/active time "not updating" | Stats only re-read on runs; gems arrive in batches when marches report | Fixed 2026-11-26: 5-min light refresh while viewed (`live_stats_seconds`) |
| Troops say "appear while this page is open" | No live session yet (worker restarted) | It queues one read-only check (max every 10 min) - wait ~1 min |
| Troops "N min ago" while bot is off | auto-rok.pro's own last game reading is that old | Not a bug |
| Runner offline on the page | heartbeat > 90 s | Ladder step 1 |
| 419 on a form | Session/CSRF expired | Reload the page |
| Apache `script '…/xmlrpc.php' not found` lines | Internet scanners | Ignore |
| Times off by an hour | DST: weekly entries are stored in UTC, local clock time shifts | By design ("UTC is leading") |
| A Start/Stop with no "Confirming"/"Confirmed" | Site refused (toast) - message quoted in the job | Read the quoted reason |

## Where things are

Worker log `C:\ProgramData\RokBot\logs\service-stdout.log` (+ `worker-YYYYMMDD.log`); Apache
`…\Apache24\logs\botportal-error.log`; PHP `C:\www\auto-rok\var\log\php.log`; per-bot history
in DB tables `bot_log` and `jobs`. Behaviour rules: `docs/agents/portal.md`, `RokBotWeb/README.md`.
