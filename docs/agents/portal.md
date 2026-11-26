# Web portal invariants (RokBotWeb + RokBotWorker)

> Moved verbatim from the root CLAUDE.md (2026-11-26) so sessions only load it when the
> task needs it. The operational reference is RokBotWeb/README.md; this file holds the rules that tie the portal to the desktop code. Run `node tools/check-docs.mjs` after editing.

## The web portal (RokBotWeb + RokBotWorker)

A multi-user web version runs at **https://botportal.digitalarch.nl** on the server
192.168.1.200 (Windows Server 2016, Apache 2.4 + PHP 8.4, MariaDB 10.11 on **3307**; MySQL 8
owns 3306). `RokBotWeb/README.md` is the reference: architecture, permission rules,
server layout and deploy steps. The invariants that tie it to this desktop code:

- `RokBotWorker` **links** (does not copy) `Models/*.cs`, `SeleniumBot.cs` and friends.
  A change to `SeleniumBot` changes the portal too, so publish and redeploy the worker.
  The two hooks it needs are optional and default to the desktop's behaviour:
  `SeleniumBot`'s `passwordFor` argument (default DPAPI) and `AppPaths.RootOverride`
  (default null).
- Its scheduler keeps this app's semantics: no catch-up, editing never fires a slot
  (guard = last change / attach time), Starts jittered and Stops exact.
- The worker service runs as the local account `svc-rokbot`. **Not LocalSystem**: Edge
  dies on launch there.
- **Stats and live troops must stay light on auto-rok.pro** (see `RokBotWeb/README.md`).
  Stats are read inside the browser run that happens anyway (`SiteConfig.StatsScript`), and
  a failure there never fails a Start/Stop. Live troops reuse the last run's session over
  plain HTTPS, about once a minute, **only for bots someone has open in the portal**. Don't
  add anything that signs in or opens a browser on a timer per viewer. Don't make
  `QueueStatsRefreshAsync` / `QueueLiveBootstrapAsync` include bots in `error`, or a wrong
  password turns into repeated failed sign-ins.
- **A preset event expands into Stop/Start in two places that must agree**:
  `event_pair()` in `RokBotWeb/src/schedule.php` (what the portal shows) and `Db.Expand` in
  `RokBotWorker` (what actually runs). Stop = event − stop_before, Start = event +
  start_after (after the *event*, not after the stop). Per-bot values beat the preset's.
  On the PHP side every expansion goes through **`entry_actions()`** in `schedule.php`,
  used by both the pages (`bot_upcoming`) and the read-only API (`schedule_actions` →
  `/api/v1/schedules/{id}/actions`, which Warhorn reads). Don't expand entries anywhere else,
  or what the portal shows and what Warhorn imports can drift apart.
- **The `/api/v1` JSON API (`src/api.php`) is read-only and session-less.** It authenticates
  with a member's API token (only its SHA-256 is stored), sets no cookie and sends no CORS
  headers. A token sees exactly what its member sees on the pages (presets + own schedules
  + own bots, admins included). Keep it `GET`-only: it has no CSRF protection because nothing
  in it may change data. `public/index.php` routes it **before** `start_session()`.
- Schema changes go in `sql/schema.sql` as idempotent `ALTER … IF NOT EXISTS` lines
  (`bin/setup.php` re-runs the whole file); bump the `schema_version` it writes.
- The server hosts other production sites. Apache changes go through `deploy/apache.ps1`,
  which validates with `httpd -t` and rolls back. An `*:443` vhost pointing at a
  certificate that doesn't exist stops Apache for **every** site.

## Tooling gotchas on this PC (each cost real time once)

- `dotnet` is not on PATH: `"/c/Program Files/dotnet/dotnet.exe"`. There is no PHP and no
  working `python` (Store alias stub); use node for scripting, PHP via the local stack/server.
- Bash heredocs and `powershell -Command "..."` mangle `\server\C$` and `$_` - write `.ps1`
  files with the Write tool and run them with `-File`.
- Windows PowerShell 5 reads BOM-less `.ps1` as ANSI: keep scripts ASCII (an em dash broke
  parsing). Native-arg quirks: `-h127.0.0.1` is split at the dots (use `--host=`), quoted SQL
  in `-e` is unreliable (pipe it on stdin), piping `git archive` through PowerShell corrupts
  the tar (go through `cmd /c`).
- `ErrorActionPreference=Stop` + a native tool writing to stderr = false failure
  (`httpd -t` prints "Syntax OK" on stderr).
- Git Bash rewrites `/paths` passed to native programs - `MSYS_NO_PATHCONV=1`.
- Edge started for exploration without `--inprivate` signs into Jack's Microsoft account and
  starts syncing - always InPrivate + its own `--user-data-dir`.
- WinRM to ARKSERV needs TrustedHosts (elevated); the arkserv skill's WMI + SMB route doesn't.
