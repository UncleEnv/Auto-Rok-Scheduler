# RoK Bot Portal (web)

The desktop scheduler as a multi-user website: **https://botportal.digitalarch.nl**.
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
- **Kingdom presets store events, not stop/start times.** "Build from event times" turns lines
  like `26/11 02:00 11:15 22:15` into event entries (`action = 'event'`). Each bot following
  the preset gets a Stop *N minutes before* and a Start *M minutes after* each event. The
  preset holds the defaults (`event_stop_before` / `event_start_after`, 45 / 140 for the
  seeded *Baulur Offseason 2217*). Each bot can set its own two numbers under the preset on its
  page (`bot_schedules.stop_before` / `start_after`, NULL = default). Changing either value,
  or a preset default, moves `attached_at` for the bots affected, so a moment the new numbers
  put in the past never fires. Seeds live in `sql/presets/*.txt` and are applied once by
  `bin/setup.php`, which also converted the old stop/start-pair presets (v4).

## Farming stats and live troops (auto-rok.pro only)

Both come from auto-rok.pro's own JSON API (`POST /api/call {m, a}` with the `X-Rok: 1`
header its web client sends). The values are raw numbers, not page text, so the site's
language doesn't matter.

- **Stats** (card tiles: active time, gems incl. bonus · nodes, gems per day, barbarians,
  forts defeated = `mail.rally.kills`, crystal):
  `SiteConfig.StatsScript` runs inside the signed-in page at the end of every browser run
  (`Devices` → `TabStats` over 24 h and 7 days per game tab). The worker stores the JSON in
  `bots.stats_json`. Bots idle for an hour get a read-only `auto` check
  (`worker.stats_refresh_minutes`, default 60). This is skipped for bots in error (so a bad
  password doesn't cause a failed sign-in every hour), with schedules paused, or of a
  disabled member. Gems-per-day bars are grouped in the browser, so they follow the
  Local/UTC switch. **While a bot is being viewed**, `LivePoller` also re-reads its stats
  every 5 minutes (`worker.live_stats_seconds`) over the same light session, with no browser.
  Gems land in batches as marches report back, so an hourly read alone looked stuck.
  `LivePoller.ReadStatsAsync` builds the same JSON as `StatsScript`, so keep the two in step.
- **Live troops and AP** ("7/7 troops out · 5 gather · 2 on the way · 1,364/1,850 AP"). AP
  comes in the same `TabOverview` reply, and the card estimates it forward from the reading
  with its per-hour rate, as the site does. `LivePoller` keeps the session
  of the last browser run **in memory** and calls `TabOverview` over plain HTTPS about once a
  minute (`worker.live_seconds`). It does this **only for bots someone has open in the portal**
  (`bots.viewed_at`, set by the page's 5-second status poll; `worker.live_view_minutes`,
  default 3). One small request per tab per minute is a quarter of what the site's own
  Overview page does (it polls every 15 s). With nobody watching, there are no requests at
  all. A rejected session is dropped, never retried. A watched bot without a session gets one
  read-only check to sign in, at most every 10 minutes. The counting rules (kinds, order,
  own rally +1) copy the site's own Troops bar.

## API (read-only)

A small JSON API under `/api/v1` lets another app of a member read what the portal knows.
**Warhorn** (the owner's bot command center) uses it to import kingdom presets: someone
pilots a game account by hand during a preset's events, so Warhorn stops its own bots in
the same Stop/Start windows the portal uses for its bots. Code: `src/api.php`.

**Tokens.** Account page → *API tokens*: name it, press *Create token*, copy it. It is shown
once (`rbp_` + 40 letters/digits); the site stores only its SHA-256 and the first
characters for the list, which also shows when it was created and last used (refreshed at
most once a minute). *Revoke* deletes it. At most 10 per member. A disabled member's tokens
are refused; deleting a member deletes them.

**Requests.** `GET` only (anything else: 405). Send `Authorization: Bearer <token>`, or
`X-Api-Token: <token>`. There is no session, cookie or CSRF, and no CORS headers, so a web
page on another site can't call it. Responses are UTF-8 JSON with `Cache-Control: no-store`;
every time is UTC ISO-8601 with `Z` (`2026-11-26T10:30:00Z`). Errors are
`{"error": "<code>", "message": "…"}` with status 400 (`bad_request`, `bot_not_attached`),
401 (`unauthorized`: missing, unknown, revoked, or member disabled), 404 (`not_found`,
`bot_not_found`), 405, 429 (`rate_limited`, with `Retry-After` in seconds) or 500.

**Scope** is what the member sees on the pages: every preset, their own schedules and
their own bots. Another member's schedule or bot is a 404. This holds for an
administrator's token too: the API has no *All bots* or assist view.

**Rate limit.** 120 requests per 10 minutes per token (fixed window), then 429 until the
window ends.

| Endpoint | Returns |
|---|---|
| `GET /api/v1/me` | `{ user: {id, username, displayName, role}, serverTime }` |
| `GET /api/v1/schedules` | `{ serverTime, schedules: [{ id, name, isPreset, kingdom, description, eventStopBefore, eventStartAfter, updatedAt, entries, nextEventAt }] }`: presets first. `entries` = enabled entries; `nextEventAt` = the next enabled event or null; `updatedAt` also moves when an entry is added, toggled or removed |
| `GET /api/v1/bots` | `{ serverTime, bots: [{ id, name, service, schedules: [{ scheduleId, scheduleName, isPreset, stopBefore, startAfter, stopBeforeOverride, startAfterOverride, attachedAt }] }] }`: the member's own bots. `stopBefore`/`startAfter` are effective (bot value, else the schedule's default); the `…Override` fields are the bot's own values or null |
| `GET /api/v1/schedules/{id}/actions` | the Stop/Start moments of one schedule, below |

`/actions` takes `days` (1–31, default 7), `bot` (one of the member's bots that follows this
schedule), `stopBefore` and `startAfter` (0–1440 minutes). The minutes around events are
chosen per value: the query parameter, else the bot's own number, else the schedule's
default. `timing.source` names the highest of those that supplied either value
(`query` > `bot` > `preset`). A bot of another member, or none, is a 404; the member's own bot
that doesn't follow the schedule is a 400.

```
{ serverTime, schedule: { id, name, isPreset, updatedAt, eventStopBefore, eventStartAfter },
  timing: { stopBefore, startAfter, source },
  from, until,
  actions: [{ at, action: "stop"|"start", entryId, kind: "event"|"weekly"|"once", eventAt|null, note|null }],
  windows: [{ eventAt, stopAt, startAt, entryId }] }
```

- The range is `from` = now − 24 h to `until` = now + `days`: a window that is already open
  shows its past Stop. `actions` holds the moments inside the range, sorted by time (a Start
  before a Stop at the same moment). `windows` holds each event's `[stopAt, startAt]` that
  overlaps the range, even if its Stop lies before `from`.
- An event gives Stop = event − stopBefore and Start = event + startAfter, the same rule as the
  portal and the worker (`entry_actions()` in `src/schedule.php`). Plain weekly / once
  entries give their own action. Disabled entries never appear.
- Times are the stated ones. The worker starts a bot within ±5 min of its Start time and stops
  it on the minute.
- Windows can overlap when the minutes are large. The portal then still fires each Start on
  its own; a client that must keep a bot stopped in every window should use the union of
  `windows`, not just the next action.

```
curl -H "Authorization: Bearer $TOKEN" "https://botportal.digitalarch.nl/api/v1/schedules/1/actions?days=7&bot=12"
```

## Server layout (192.168.1.200)

| What | Where |
|---|---|
| Site | `C:\www\auto-rok\` (DocumentRoot `public\`; everything else denied) |
| Config + secrets | `C:\www\auto-rok\config\config.json` (ACL: SYSTEM, Administrators, svc-rokbot read) |
| Sessions / PHP log | `C:\www\auto-rok\var\` |
| Vhost | `Apache24\conf\extra\digitalarch-projects\botportal.conf` (from `deploy\botportal.conf`) |
| Certificate | `C:\Certbot\live\botportal.digitalarch.nl\` (renewed by the existing certbot task) |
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
   they exist. (Schema v5 added the `api_tokens` table; the Account page and `/api/v1`
   need it.)
4. Apache changes: `deploy\apache.ps1`. It validates with `httpd -t` and rolls back on failure.

Locally: `php -S 127.0.0.1:8088 public/index.php` with `ROKBOT_CONFIG` pointing at a
config.json for a scratch MariaDB.
