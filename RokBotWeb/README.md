# RoK Bot Portal (web)

The desktop scheduler as a multi-user website: **https://botportal.digitalarch.nl** (the first name, auto-rok.digitalarch.nl, redirects to it).
Members sign in, add their bot logins (auto-rok.pro or ROKBOT), make their own schedules or
follow a kingdom preset, and press Start / Stop / Check. Administrators also see every bot
("All bots"), assist members, manage presets, and create/delete member and admin accounts.

## How it fits together

```
Browser ──HTTPS──> Apache + PHP 8.4 (RokBotWeb/public)  ──>  MariaDB 10.11 (127.0.0.1:3307, db "rokbot")
                                                                    ^
                         RokBotWorker (Windows service) ────────────┘
                         └─> headless Edge (SeleniumBot, shared with the desktop app)
```

- The **site** never drives a browser. It writes intentions: users, bots, schedules, and
  `jobs` rows for manual Start/Stop/Check.
- The **worker** (`../RokBotWorker`, a .NET service) turns schedule slots into jobs, runs the
  jobs with the desktop app's live-tested `SeleniumBot`, and writes the results back (job
  status, bot state, `bot_log`, `meta.worker_heartbeat`). The site shows "Runner online" off
  that heartbeat.
- Bot-site passwords are **encrypted, not hashed** (the worker needs them): AES-256-GCM,
  key in `config/config.json`. Portal passwords are bcrypt (`password_hash`).

## Rules worth knowing

- **UTC is stored, local is shown.** Every time on the page is a `<time data-utc>` that
  `app.js` renders in the browser's *current* zone, or in UTC via the header switch. A time a
  member types is converted to UTC once, at save. Weekly entries keep their UTC time, so after
  a DST change their local clock time moves by an hour.
- **Members only touch their own things.** All checks go through `can_manage_bot`,
  `can_edit_schedule` and `can_attach` in `src/core.php`. A bot can follow its owner's
  schedules or any preset, never another member's schedule, and that holds for admins too.
- **Editing never fires a slot.** The worker fires a slot only if its time is after the
  entry's last change and after the moment it was attached. Slots missed while the worker was
  down are not caught up. Starts get ±5 min deterministic jitter; Stops run on the minute.
  This is the same behaviour as the desktop app.
- **A newer Start/Stop replaces a queued older one** for the same bot.
- **Disabled members:** they can't sign in, and their bots' schedules pause.
- **Kingdom presets** are dated stop/start pairs. "Build from event times" on a preset turns
  lines like `26/11 02:00 11:15 22:15` into a Stop N minutes before each time and a Start M
  minutes after that Stop. The seeded *Baulur Offseason 2217* uses 45 / 140.
  Seeds live in `sql/presets/*.txt` and are applied once by `bin/setup.php`.

## Server layout (192.168.1.200)

| What | Where |
|---|---|
| Site | `C:\www\auto-rok\` (DocumentRoot `public\`; everything else denied) |
| Config + secrets | `C:\www\auto-rok\config\config.json` (ACL: SYSTEM, Administrators, svc-rokbot read) |
| Sessions / PHP log | `C:\www\auto-rok\var\` |
| Vhost | `Apache24\conf\extra\digitalarch-projects\botportal.conf` (from `deploy\botportal.conf`) |
| Certificates | `C:\Certbot\live\botportal.digitalarch.nl\`, plus `auto-rok.digitalarch.nl\` for the old-name redirect (both renewed by the existing certbot task) |
| Worker | `C:\Program Files\RokBot\RokBotWorker.exe`, service **RokBotWorker** (nssm) |
| Worker data | `C:\ProgramData\RokBot\` (browser profiles, logs, msedgedriver cache) |

**The worker runs as the local account `svc-rokbot`, not LocalSystem.** Edge crashes on
launch in the LocalSystem service session ("DevToolsActivePort file doesn't exist").
`deploy\service-account.ps1` creates the account with a random password, which is stored
only in the service configuration.

## Deploying an update

1. Copy `RokBotWeb\` to `C:\www\auto-rok\`, never overwriting `config\` or `var\`.
2. For a worker change: stop the service (`nssm stop RokBotWorker`), copy the published
   exe, then start it.
3. On the server: `deploy\provision.ps1 -RootPassword <mariadb root>`. It is idempotent: it
   applies schema changes and seeds new presets, and leaves the DB and config alone once
   they exist.
4. Apache changes: `deploy\apache.ps1`. It validates with `httpd -t` and rolls back on failure.

Locally: `php -S 127.0.0.1:8088 public/index.php` with `ROKBOT_CONFIG` pointing at a
config.json for a scratch MariaDB.
