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

## Warhorn servers (schema v6, `src/warhorn.php`; "PC" was renamed "server" 2026-11-30)

A member pairs a server (a machine that runs emulators + the Warhorn agent) that runs Warhorn (the owner's command center); its emulators then show as
tiles under **My bots** (group "Warhorn", same `.card` / 2-per-row style; admins see every
member's on **All bots**). The contract is `ROK-BOT/docs/warhorn-portal-integration.md`, 6a.
Nothing here touches the auto-rok / rokbots bots, the schedules or the worker.

**Tables** (all `ON DELETE CASCADE` from the user / agent): `agents` (id, user_id, name,
`token_hash` SHA-256, `last_seen` DATETIME(3), version, pc_json, `watched_until`, created_at),
`agent_pairing` (code_hash, expires_at, used_at), `agent_emulators` (agent_id + emu_key, state_json,
updated_at, `shot_at` DATETIME(3)), `agent_commands` (agent_id, emu_key, cmd, args_json, created_by,
created_at, state `queued|sent|done|failed|expired`, result_json, done_at). Screenshots are files:
`var/shots/<agentId>/<emu>.jpg` (latest only; `var/` is never deployed over and must be writable by the
web server's PHP user).

**Member pages** (session + CSRF like the rest):

| Route | What |
|---|---|
| `POST /account/servers` (alias `/account/pcs`) | Add server: makes an 8-character code (A-Z 2-9, shown as `ABCD-EFGH` once, valid 10 min, stored hashed; max 5 unused) |
| `POST /account/servers/{id}/remove` (alias `/account/pcs/{id}/remove`) | Remove server (own servers only): deletes the agent, its tiles/commands and screenshots; the token dies at once |
| `GET /warhorn/{agentId}/{emu}` | bot page: control, details, recent commands, **Latest screenshot** at the bottom with Refresh |
| `GET /warhorn/{agentId}/{emu}/status` | small JSON the page polls: `{online, badge, shotMs, shotHtml, cmd}`; keeps the agent watched |
| `GET /warhorn/{agentId}/{emu}/shot.jpg` | the latest screenshot file, owner or admin only (`private, no-store`) |
| `POST /warhorn/{agentId}/{emu}/cmd` | `cmd` = start, stop, stop_after_round, city_run, screenshot, detect_characters -> `agent_commands` (answers JSON when `Accept: application/json`). Refused while the PC is offline; an identical pending command is not stacked; max 20 pending per PC |

Owner scoping: `warhorn_agent_or_404()` (owner or admin, else 403) guards every `/warhorn/...` route.
Viewing My bots / All bots / a bot page sets `agents.watched_until = now + 60 s` (the status poll renews
it); the heartbeat then answers `pollSeconds` 5 instead of 30. A tile shows "Server offline" when
`last_seen` is older than 90 s. The tiles are server-rendered (reload to refresh); only the bot page polls.

**Agent API** (`/api/agent/v1/`, session-less JSON, `Authorization: Bearer rba_<43 base64url>`, no CSRF, no
cookie; errors `{error, message}` like `/api/v1`). Only the SHA-256 of the token is stored.

| Endpoint | Behaviour |
|---|---|
| `POST pair` `{code, name, pc:{host,os,version}}` | no token; the one-time code is the credential. Consumes the code, returns `{agentId, token, pollSeconds, serverTime}`. 10 wrong codes per IP per 15 min -> 429 (counted in `login_attempts`, username `agent-pair`); max 10 servers per member |
| `POST heartbeat` `{version, uptimeSec, emulators:[{key,name,adb,running,bot:{...}}], results:[{id,ok,message}]}` | body <= 256 KB (was 64 KB; + optional `configs` list, + `stats` / `marches` in `bot`, flat apply_settings result fields in `results`); keys `[A-Za-z0-9_-]{1,40}`, <= 32 emulators, text fields whitelisted and truncated; upserts `agents.last_seen/version/pc_json` and `agent_emulators` (emulators missing from the list are deleted; no `emulators` key = leave them); stores `results` on `sent` commands; expires `queued` commands older than 10 min; returns `{commands:[{id,emulator,cmd,args}], pollSeconds, serverTime}` and marks them `sent`. Rate limit: one request per 0.5 s per agent (atomic UPDATE on `last_seen`) -> 429 |
| `POST screenshot?emulator=<key>&command=<id>` body `image/jpeg` | <= 600 KB, JPEG magic bytes checked, emulator must have been reported by a heartbeat, stored atomically (temp file + rename), sets `shot_at`, completes the command; 1 per second per emulator |

Errors: 400 bad input, 401 bad/removed token, 403 bad pairing code, 404, 405 (POST only), 413 too large,
415 not image/jpeg, 429, 500 (also when `var/shots` is not writable).

## Warhorn bot page, configs and the Scheduler / Warhorn groups (Phase A, schema v7, 2026-11-30)

Contract: ROK-BOT `docs/warhorn-v2-architecture.md` section 7 (+ the server agent's actual shapes: see "Agent message shapes"
below). Wording: a **server** is a machine that runs emulators + the Warhorn agent (the old "PC"); routes
`/account/servers[...]` are the real ones, `/account/pcs[...]` stay as aliases.

**My bots / All bots** have two groups. **Scheduler** = the auto-rok.pro / rokbots.org bots the portal runs itself (chip
"Scheduler · auto-rok.pro" / "Scheduler · rokbots.org", `scheduler_chip()`); **Warhorn** = the emulators of paired servers (chip
"Warhorn · <server name>", `warhorn_chip()`). A Warhorn tile shows the SAME stats block as `_stats.php` (Active 24h + meter, Gems 24h
+ bonus + nodes, Gems per day 7-day chart through the same `.gemchart` JS, footer barbarians / forts / crystal + updated) PLUS a
resources row (food / wood / stone / gold 24h) from `state.bot.stats` (`templates/_wh_stats.php`). Still 2 tiles per row.

**Tables / state.** `warhorn_configs` (id, agent_id FK, name, game_account, account_json, settings_json MEDIUMTEXT, version, hash,
updated_at, updated_by NULL = agent, source `agent|portal`, `conflict_json`, plus `base_json` = the agent's settings before a pending
portal edit (for "Discard my edit") and `presets_json` / `detected_json` = Warhorn's loadout scan and character detection; UNIQUE agent_id + name). `agent_emulators.state_json`, `agent_commands.args_json` / `result_json`
are MEDIUMTEXT now. Message / body limit 256 KB (hub `MaxMessageBytes`, PHP `AGENT_MAX_BODY`); `state.bot.marches` is kept up to 120 KB.

**Upsert rules** (`wh_config_decide()` here, `AgentRules.DecideConfig` in the hub; both tested): nothing stored = insert; the row is a
portal edit (source `portal`) AND an `apply_settings` for that config is queued/sent (<= 15 min) = a different upload is kept as
`conflict_json` (ours stays), an identical hash confirms; otherwise a different hash or a newer version overwrites (source `agent`,
conflict cleared). Uploads arrive as the `configs` WebSocket message or as `configs` in the HTTPS heartbeat (same function).
Secrets: the agent masks them (`"***"` set / `""` not set) before uploading; the account entry keeps only that mask for key-like fields; the portal never stores a typed key (the new key travels in the command args as `accountPatch` only and is scrubbed when the command finishes); the page never receives a key field.

**Routes** (owner or admin, like the rest of `warhorn.php`):

| Route | What |
|---|---|
| `GET /warhorn/{a}/{emu}` | bot page with tabs Overview / March setup / Settings / Screenshot (`#setup` etc. deep-link) |
| `POST /warhorn/{a}/{emu}/settings` | JSON `{config, settings (FULL), baseVersion, captchaKey?, clearCaptchaKey?}` + `X-CSRF-Token`; validates (`wh_settings_check`), 409 when baseVersion is stale / a save is still in flight / character rows change while the bot runs, queues `apply_settings` and marks the config a pending portal edit |
| `GET /warhorn/{a}/{emu}/apply/{cmd}` | the agent's answer: `{state, ok, message, applied: live\|partial\|next_start\|none, changed, live, pendingRestart, status, version}`; also settles the stored config (done -> source agent, version from the result) |
| `POST /warhorn/{a}/{emu}/settings/discard` | drop an unapplied portal edit (back to the conflict / base version) |
| `GET /warhorn/{a}/{emu}/status` | + `busy`, `bot` summary, `marches`, `marchesAtMs` (the Overview polls it every 5 s) |
| `POST /warhorn/{a}/{emu}/cmd` | + `city_run` needs `tasks[]` (the Settings tab picker), `detect_characters` ("Rescan characters") |
| `POST /account/servers`, `/account/servers/{id}/remove`, `/account/servers/{id}/rename` | Add server / Remove server / server name |

**Front end.** `public/assets/warhorn.js` (loaded on the bot page only; data in `<script id="wh-boot" type="application/json">`)
holds (1) the march bars, ported from Warhorn `views/marches.js` (same phases marching / gathering / returning / home / idle, resource
colours, live ticking, "est." markers for predicted marches, load + node hints, return ETAs) with portal CSS variables, hexagon
commander badges without game images, (2) the settings editor ported from `views/settingsform.js` (draft + unsaved count + Cancel +
sticky save bar, validation like Warhorn, the `apply_settings` answer shown live). CSS: end of `app.css`.

**March setup tab** (docs/portal-march-setup-proposal.md): feature cards Farming / Timing / Marches / Gems (collapsed unless Gems or
Combined mode) / Characters (summary + combined mode + settle delay) / Safety. Marches card: scope picker ("Account default" or a
character = per-character `march_override`, own number of marches / resend delay / loadouts / resources / gem options; "Remove own
setup" sends `march_override: null` because the agent deep-merges and cannot delete keys), number-of-marches 1-7, Presets /
Auto-select, a numbered strip 1..N (gold = on, ring = being edited) with a summary line per march and ONE editor (enabled, resource
Food / Wood / Stone / Gold / Gold ML, colour swatches + preset number 1-15, duplicate and Gold-ML-in-Auto warnings, slot actions).
The **all-home switch** (`wait_all_home`) sits in Timing with its explanation: ON = a round starts only when every march of every
character is home (Gold ML excluded), then one resend delay; it exists because each character switch costs 1-3 min and is the riskiest
bot action, so one pass per round minimises switches; OFF = each character is visited when its own marches are home. Character rows
and own setups are read-only while the bot runs (the agent would 409).

**Field parity with Warhorn `settingsform.js` / `account.js` (every field):**

| Warhorn field (tab) | Portal |
|---|---|
| `farming_enabled` (setup) | March setup > Farming > "Farming on" |
| `farming_mode` resources / gems (setup) | March setup > Farming > Mode |
| `gem_take_disputed`, `gem_known_first` (setup) | March setup > Gems > Advanced |
| `gem_max_distance_km`, `gem_stay_in_zone` (setup) | March setup > Gems (scope-aware: also per character) |
| `resend_delay_min/max` (setup) | March setup > Timing (scope-aware) |
| `wait_all_home` (setup) | March setup > Timing, with the explanation |
| `rest.enabled/min_minutes/max_minutes` (setup) | March setup > Timing |
| `features{}` (setup, empty today) | Settings > Feature toggles (shown when the config has keys) |
| `num_marches`, `march_select_mode` (setup) | March setup > Marches |
| `march_slots[i].resource_type/enabled/preset_color/preset_number` (setup) | Marches strip + editor |
| "Loadouts of character" picker + scan names + "(empty)/(not found)" (setup) | March setup > Marches: loadout names in the dropdown / strip summary, the picker, the source line, from `configs[].presets` (`warhorn_configs.presets_json`); numbers 1-15 until a scan exists |
| `debug_screenshots`, `captcha.enabled` (setup) | March setup > Safety and troubleshooting |
| Connection card (setup) | Settings > Connection (read-only; emulator / ADB / game account are set on the server) |
| `captcha.api_key` / `use_2captcha` (Manage accounts) | Settings > Captcha solving: the key is an ACCOUNT setting (the worker takes it from accounts.json `captcha_api_key` and derives "solve" from it), so it travels as `accountPatch.captcha_api_key` (`"***"` keep = omitted, new value, `""` clear) in the apply_settings args and is never echoed; the settings fields `captcha.api_key` / `use_2captcha` are ignored by the engine and are not shown |
| `captcha.poll_interval_s / poll_timeout_s / max_retries` (config.py, read by the engine) | Settings > Captcha solving > Polling |
| `multi_character.characters[]` farm / main / slot / label (characters) | Settings > Characters (rows come from the config; read-only while running) |
| `multi_character.enabled` (derived: a farm ticked) | derived the same way |
| `combined_mode`, `multi_character.settle_after_switch_s` (characters) | March setup > Characters |
| `characters[].march_override` (characters) | March setup > scope picker |
| "Rescan screen" (characters) | Settings > Characters > "Rescan characters" (`detect_characters`) |
| detected character list: kingdom, power, last login, "Normal characters", "Drop missing", source line, other game accounts (characters) | Settings > Characters from `configs[].detectedCharacters` (`detected_json`); falls back to the config's rows when there is no scan; rows follow the detected card order on save |
| `city_management.enabled/interval_minutes/tasks{}` (city) | Settings > City management (all 17 tasks) |
| "Run selected now" (city) | Settings > City management > "Run N selected now" (`city_run` with `args.tasks`) |
| Marches tab (bars, return timeline) | Overview: Warhorn's march bars from `state.bot.marches` + the multi-character Return timeline strip from `state.bot.timeline` (`[{label, key, live, selected, data = that character's marches json}]`, <= 12 rows, 120 KB) |
| Start / Stop / Stop after round / screenshot | Overview buttons + Screenshot tab |

**Agent message shapes (as built by the server agent).** `configs` entries: `{name, gameAccount, account (raw accounts.json entry,
snake_case: emulator_type, adb_host, adb_port, vm, mainCharacter, captcha_api_key "***"), settings (full, secrets masked), version
(+1 per local change), hash (sha256 of the compact masked settings), updatedAt, source}`. `apply_settings` args
`{config, settings (FULL, always), baseVersion}`; the result fields are FLAT (`ok, message, applied, changed, live, pendingRestart,
version` or `ok:false, message, status 400|404|409`) and are stored in `result_json.data`. The agent deep-merges (keys cannot be deleted:
send `null`, not omission). `stats` / `marches` as in the architecture doc (state messages <= 200 KB, marches dropped first).

**Security (review 2026-11-30).** Everything the bot server sends is untrusted (any member can pair a fake server and target an admin who opens the page): `warhorn.js` escapes every interpolation (`esc()` also escapes backticks), coerces numbers with `fin()` (finite + clamped), bounds loops (<= 100 marches, preset <= 30, queue <= 50, timeline <= 12 rows) and looks tables up with `Object.hasOwn` ("constructor" as status / rarity / resource); city task / feature names must match `[a-z0-9_]{1,40}` (dropped on upload in PHP + hub, rejected on save, filtered again on output). The whole site sends a Content-Security-Policy (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'`) from `public/index.php`; there is no inline script or event-handler attribute anywhere (the three former inline scripts live in `app.js`; `#wh-boot` is a JSON data block that is read, never executed). Finished `apply_settings` commands keep only `{config, baseVersion}` (`wh_scrub_apply_args` in PHP, `ScrubAsync` in the hub); `sent` commands expire after 10 min like `queued` ones (which also unlocks Save); saves are limited to 30 per hour per member and per server, other commands to 300 per hour per member. Rendering never changes the draft (no phantom unsaved edits); empty objects (`{}`) survive the PHP round trip (`wh_json_decode_keep` / `wh_settings_encode`); a portal edit is confirmed by canonical-equal settings (`wh_canon` / `AgentRules.Canon`), not by the agent's hash; the hub re-checks every 30 s that the agent still exists and its member is active and closes the socket otherwise; a failing config store is retried once per config and never drops the others.

**Tests.** `dotnet run --project RokBotHub.Tests -c Release` (80 checks: + stats / marches cleaning, flat result data, configs
parse / secret-key stripping / decide matrix / WebSocket upsert incl. conflict, 256 KB limit). PHP: against the local stack,
`node .claude/skills/portal-local-test/scripts/smoke-warhorn.mjs` (73 checks: seeds a fake server through the real agent API, renders
every page, Save -> queued `apply_settings` -> answer -> reconcile, 400 / 409 refusals, discard, conflict, secrets never echoed,
member isolation, CSP + no inline scripts on every page, expiry of lost `sent` commands, save rate limit; `KEEP=1` leaves the data to look at the pages).

## Agent hub: live WebSocket for the Warhorn servers (`RokBotHub/`, 2026-11-30, built locally, NOT deployed)

Optional upgrade over the polling API above (which stays and is the fallback): a .NET service **RokBotHub**
(`RokBotHub/`, Kestrel on 127.0.0.1:5090 only, nssm service run as svc-rokbot) holds one WebSocket per PC.
Apache proxies `wss://botportal.digitalarch.nl/agent/ws` to it (`ProxyPass` block in `deploy/botportal.conf`,
inert until `mod_proxy_wstunnel` is loaded by `deploy/apache-ws.ps1`). Contract: ROK-BOT
`docs/warhorn-portal-integration.md` 6c.

* **Auth**: `Authorization: Bearer rba_...` on the upgrade, SHA-256 hex -> `agents.token_hash`, member active (same as `agent_auth()`).
* **Messages**: agent -> hub `state` (= heartbeat body + `type`), `configs` (Phase A), `result` (flat apply_settings fields allowed), `pong`; messages <= 256 KB; hub -> agent `command`, `ping` (20 s; 60 s silence = drop), `error`.
* **Ingest relay (Phase B dual write, 2026-11-30, built locally, NOT deployed)**: agent -> hub `ingest_status`, binary gzip `ingest` frames (<= 4 MB / 32 MB inflated), `ingest_rebase`;
  hub -> agent `ingest_ack`, `ingest_status_result`, `ingest_rebase_result`. `RokBotHub/IngestRelay.cs` forwards them to the Warhorn data service (`config.json`
  `"warhorn_data":{"url":"http://127.0.0.1:5091","key":"<X-Warhorn-Key>","timeout_s":45}` - the section the PHP stats proxy `src/warhorn_data.php` reads) with `X-Warhorn-Key` +
  `X-Warhorn-Agent` (the AUTHENTICATED agent id; the batch's own agentId is overwritten); one worker per connection, bounded (429), never blocks the receive loop; no `url` -> every ingest message
  is answered 503. The browser proxy `/wh/api/*` cannot reach `/ingest*`. Contract: ROK-BOT `docs/warhorn-portal-integration.md` 6c + `warhorn/CONTRACT.md`.
* **Same writes as the PHP heartbeat** (rules in `RokBotHub/AgentRules.cs` mirror `agent_clean_emulator/agent_str/agent_int/agent_time`
  here - change both, and the fixture in `RokBotHub.Tests`): `agents.last_seen/version/pc_json` (`pc_json.transport` = `ws` by the hub,
  `https` by the PHP heartbeat -> the tiles show **live** when `ws` and `last_seen` < 45 s), emulators upsert/delete, results -> done/failed,
  queued > 10 min -> expired.
* **Commands**: `warhorn_queue()` calls `agent_hub_notify()` (POST `127.0.0.1:5090/notify?agent=<id>`, header `X-Hub-Secret` =
  `config.json` `hub.notify_secret`, 0.25 s timeout, failures ignored); the hub also polls the DB every 2 s and pushes on connect.
  Claiming is `UPDATE ... SET state='sent' WHERE state='queued'` per row, so the hub, a notify and an HTTPS heartbeat never both deliver one.
* **config.json** gains `"hub":{"port":5090,"notify_secret":"<random>","poll_ms":2000}` (`install-hub.ps1` creates the secret; never in the repo).
* **Deploy**: `dotnet publish RokBotHub -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -o RokBotHub/bin/publish`,
  `deploy.ps1 -Site -Hub`, then on the server `RokBotHub\deploy\install-hub.ps1` (once) and `RokBotWeb\deploy\apache-ws.ps1` (once;
  `-Check` = read-only). Rollback: stop RokBotHub (agents poll again) or remove the `<IfModule proxy_wstunnel_module>` block.
* **Logs**: `C:\ProgramData\RokBot\logs\hub-YYYYMMDD.log` and `hub-stdout.log`; agent ids only, never a token.
* **Tests**: `dotnet run --project RokBotHub.Tests -c Release` (121 checks incl. 34 for the ingest relay against a fake data service in `IngestChecks.cs`; 72 before the relay, 44 before Phase A: rules fixtures + the hub over a real loopback WebSocket with an in-memory repository).

## Server layout (192.168.1.200)

| What | Where |
|---|---|
| Site | `C:\www\auto-rok\` (DocumentRoot `public\`; everything else denied) |
| Config + secrets | `C:\www\auto-rok\config\config.json` (ACL: SYSTEM, Administrators, svc-rokbot read) |
| Sessions / PHP log | `C:\www\auto-rok\var\` |
| Vhost | `Apache24\conf\extra\digitalarch-projects\botportal.conf` (from `deploy\botportal.conf`) |
| Certificate | `C:\Certbot\live\botportal.digitalarch.nl\` (renewed by the existing certbot task) |
| Worker | `C:\Program Files\RokBot\RokBotWorker.exe`, service **RokBotWorker** (nssm) |
| Agent hub | `C:\Program Files\RokBot\RokBotHub.exe`, service **RokBotHub** (nssm, 127.0.0.1:5090; not installed until `install-hub.ps1`) |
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
   need it. Schema v6 added the Warhorn tables `agents`, `agent_pairing`, `agent_emulators`, `agent_commands`; v7 added `warhorn_configs` and made `agent_emulators.state_json` / `agent_commands.args_json` + `result_json` MEDIUMTEXT.)
4. Apache changes: `deploy\apache.ps1`. It validates with `httpd -t` and rolls back on failure. The agent WebSocket proxy: `deploy\apache-ws.ps1` (same validation + rollback; see "Agent hub").

Locally: `php -S 127.0.0.1:8088 public/index.php` with `ROKBOT_CONFIG` pointing at a
config.json for a scratch MariaDB.

## Statistics page (2026-11-30, APP_VERSION 1.3.0, built locally, NOT deployed)

Nav "Statistics" (My bots / Statistics / Schedules). `GET /stats` (`templates/stats.php`, `public/assets/wh-stats.js`, CSS = the marked
STATISTICS block at the end of `app.css`, namespaced `.whs-*`) shows Warhorn's Stats page for a chosen scope: **All my accounts**, each
**game account** (Warhorn's label), each **character**, each **bot configuration**. Data comes from the Warhorn data service
(`Warhorn.DataService`, 127.0.0.1) through `src/warhorn_data.php`; config.json: `"warhorn_data": {"url": "http://127.0.0.1:5091", "key": "<X-Warhorn-Key>"}`
(loopback URLs only; missing = "not set up" page, 502 on the API).

| Route | |
|---|---|
| `GET /stats` | page; a member with no paired server gets a friendly empty state |
| `GET /wh/api/stats/scopes` | -> `/api/stats/scopes` (empty lists when the member has no server) |
| `GET /wh/api/stats/scope?scope&from&to&tz&bucket` | -> `/api/stats/scope`; scope = `all` / `game-account:<key>` / `governor:<playerId>` / `account:<name>` |
| `GET /wh/api/stats/range?from&to&tz&bucket&governor`, `/daily?days&governor&tz` | passthrough of the same service endpoints (page uses `scope`) |

**Security.** `agents=` is NEVER taken from the browser (dropped): a member gets their own agent ids from `agents.user_id`; an admin gets
`agents=all`, or `member=<user id>` = that member's agents (the page offers a Member select; `member` is ignored for non-members-admins).
Only whitelisted paths/params are forwarded, each regex-validated (400 otherwise); POST = 405; 20 s timeout; response cap 6 MB; 400/404 from
the service pass through as `{error:"rejected", message}`, everything else (down, wrong key, 5xx) becomes 502 `{error:"unavailable", message}`
without internals; the key never reaches the browser; `Cache-Control: private, no-store`. `wh-stats.js` escapes every interpolation (`esc()` incl.
backtick), coerces numbers (`fin`), uses `Object.hasOwn` tables; boot data is `<script type="application/json" id="whs-boot">` (read only).
Time zone follows the header Local/UTC switch (`rokZone()`, event `rok:tz`); the page has a mirror toggle that clicks it.

**Phones (<= 760 px):** one column, every card (filters, 5 tiles, chart, breakdown, 6 counts, items) the same width, `min-width:0`, chart redrawn at the
container width; the custom-range popover becomes an in-flow block (a fixed one would be trapped by the glass backdrop-filter).

**Parity with Warhorn `views/stats.js` (+ `range.js`):**
| Warhorn element | Portal |
|---|---|
| range bar 1 day / 7 days / 1 month / Custom (popover: From/To date + 24 h time, presets Today / Yesterday / This week / Last 30 days / Since 00:00 UTC reset, summary, Reset/Cancel/Apply, chip) | same, key `whs.range` |
| Local / UTC toggle, reset hint | mirror of the portal header switch + same hint |
| Governor dropdown | scope picker (character / game account / configuration / all) - superset |
| Resource buttons All/food/wood/stone/gold/gems | same (coloured coin glyphs instead of the game art) |
| 5 resource tiles (value, avg/day-or-h, today / this hour) | same |
| Gains by source: stacked SVG bars hourly/daily, totals on caps, legend, axis labels, tooltip, keyboard focus | same (width-adaptive for phones; tap shows the tooltip) |
| Table view toggle | same |
| By governor bars | "By character" bars (hidden for a single-character scope, like Warhorn) |
| Spent (per resource, today) | same |
| Activity counts (6) with today / avg | same |
| Items received (top 12) | same |
| (new) | By game account bars + Combined (from `breakdown`), scope line with the characters, Member select (admin), Refresh |

Test: `node .claude/skills/portal-local-test/scripts/smoke-stats.mjs` (78 checks; needs the local stack + the data service running locally:
`dotnet run --project C:\REPOS\ROK-BOT-dev\warhorn\src\Warhorn.DataService -c Release -- --config <json>` with `{"db":{"host":"127.0.0.1","port":3399,"name":"warhorn_test","user":"root","pass":"localtest"},"service":{"port":5091,"apiKey":"localkey","migrateOnStart":false}}`;
the script sets/restores `warhorn_data` in the local config). It covers scopes, every scope in the browser (CDP/headless Edge), member isolation + tampering,
whitelist, service down / wrong key / non-loopback url, XSS with a stubbed hostile answer, phone 390 px widths. `SHOT=<png>` saves a phone screenshot.
