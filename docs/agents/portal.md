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

## Warhorn Phase A - portal side (2026-11-30, built locally, NOT deployed / NOT migrated to v7 on the server)
Warhorn bot page tabs Overview / March setup / Settings / Screenshot, `warhorn_configs` (schema v7), `apply_settings` push, Scheduler vs
Warhorn groups on My bots / All bots, "Servers" wording, APP_VERSION 1.2.0. Details, routes, field parity table and tests:
`RokBotWeb/README.md` "Warhorn bot page, configs and the Scheduler / Warhorn groups". Code: `src/warhorn_config.php` (config store,
validation, save / apply status / discard), `src/warhorn.php` (agent API + tiles), `templates/warhorn_bot.php`, `_wh_stats.php`,
`public/assets/warhorn.js` (march bars + editor), hub: `RokBotHub/AgentRules.cs` (`DecideConfig`, `CleanStats`, `ResultData`) +
`HubHost.cs` `configs` case. Invariants: (1) the config upsert rules live in TWO places (`wh_config_decide` PHP, `AgentRules.DecideConfig`
hub) - change both + tests; (2) a typed 2Captcha key is only ever in the command args and is scrubbed when the command ends
(`wh_scrub_apply_args`), the page never gets the key field; (3) the agent deep-merges settings, so removals are sent as `null`
(`march_override: null`), never by omission; (4) a save marks the config `source='portal'` until the agent answers - the hub then keeps
that edit against uploads while the `apply_settings` is queued/sent; (5) character rows are read-only while the bot runs (409).
(6) the 2Captcha key is an ACCOUNT setting: `accountPatch.captcha_api_key` in the apply_settings args, never a settings field; (7) the site sends a CSP with `script-src 'self'` - no inline scripts / handlers anywhere, escape every agent-supplied value in `warhorn.js` (`esc()`, `fin()`, `has()`, `safeKey()`); (8) finished apply_settings args are scrubbed and `sent` commands expire at 10 min (PHP + hub). Test: `node .claude/skills/portal-local-test/scripts/smoke-warhorn.mjs` (local stack only, 73 checks). Deploy: `portal-deploy -Site -Migrate` (+ `-Hub`
for the new `configs` message), after the server agent that sends `configs`; nothing breaks while no agent sends them.

## Warhorn integration (2026-11-30, planned)
Design: `C:\REPOS\ROK-BOT\docs\warhorn-portal-integration.md` (PC agent = Warhorn in the tray, outbound HTTPS to
`/api/agent/v1/*` with per-PC agent tokens; Warhorn emulator tiles under My bots; latest screenshot + Refresh on the
bot page; configs bound to game accounts). Done 11-30: two tiles per row (`.grid`), phone menu (☰ below 760 px,
`#navtoggle` in layout.php + app.js), APP_VERSION 1.0.1 (bump it with every CSS/JS change - the asset URLs carry it).

### Warhorn Phase 1 - portal side built locally (2026-11-30, NOT deployed, NOT migrated, PHP unlinted)
Code: `RokBotWeb/src/warhorn.php` (agent API + member pages + commands), templates `_warhorn_card.php`,
`warhorn_bot.php`, the PCs section in `account.php`, tiles in `dashboard.php` / `admin_bots.php`, the screenshot poller
in `app.js` (APP_VERSION 1.1.0), schema v6 in `sql/schema.sql` + `bin/setup.php`. Routes/tables/API: `RokBotWeb/README.md`
("Warhorn PCs"). Facts worth keeping: `/api/agent/v1/*` is dispatched in `public/index.php` before the session starts
(like `/api/v1`); `/warhorn/...` paths carry a STRING emulator key so `dispatch()` hands them to `warhorn_dispatch()`
instead of the int-only route table; `agents.last_seen` and `agent_emulators.shot_at` are DATETIME(3) (heartbeat rate limit =
atomic UPDATE on last_seen; screenshot cache-buster = shot_at in ms); pairing attempts reuse `login_attempts` with username
`agent-pair`; screenshots live in `var/shots/<agentId>/<emu>.jpg` (web user needs write access; deploy never touches var/).
Deploy checklist: `portal-deploy` (back up DB, migrate to v6), check `var/shots` is writable by PHP, check Apache serves
`/warhorn/<id>/<emu>/shot.jpg` through FallbackResource (a `.jpg` path that is not a file), then pair a PC.

### Agent hub (RokBotHub, 2026-11-30, built locally, NOT deployed / installed / proxied)
New project `RokBotHub/` (.NET 10, ASP.NET Core minimal, MySqlConnector; `RokBotHub.Tests/` = offline checks, 44). One WebSocket per Warhorn
PC at `/agent/ws` (Bearer `rba_` token -> SHA-256 hex -> `agents.token_hash`), `state`/`result`/`pong` in, `command`/`ping`/`error` out; the
hub does the SAME DB writes as `agent_v1_heartbeat` (rules mirrored in `RokBotHub/AgentRules.cs` - PHP and hub MUST agree, change both +
the fixture test), pushes queued commands at once (PHP `agent_hub_notify()` -> `POST 127.0.0.1:5090/notify?agent=` + `X-Hub-Secret` from
`config.json hub.notify_secret`; 2 s DB poll fallback; claim = `queued -> sent` UPDATE per row), expires queued > 10 min, pings every 20 s,
drops after 60 s of silence. `pc_json.transport` = `ws` (hub) / `https` (PHP heartbeat) drives the "live" chip (`warhorn_live` logic in
`warhorn_tiles()`, `$t['live']`, no CSS so APP_VERSION stays 1.1.0). `/api/agent/v1/*` is unchanged and remains the fallback.
Deploy scripts (NEVER run from a session without the owner's go-ahead; they need ARKSERV_PASS): `RokBotHub/deploy/install-hub.ps1`
(nssm service; CHANGED 2026-11-30: runs as the virtual account `NT SERVICE\RokBotHub` - no password, svc-rokbot and
RokBotWorker are never touched (the first draft reset svc-rokbot's password); creates `hub.notify_secret`), `RokBotWeb/deploy/apache-ws.ps1` (enables mod_proxy + mod_proxy_wstunnel
only if missing, refuses when `ProxyRequests On`, `httpd -t` before restart, rolls httpd.conf + botportal.conf back on failure; `-Check` is
read-only), `portal-deploy -Hub` (publish dir `RokBotHub/bin/publish`). The vhost block sits in `deploy/botportal.conf` inside
`<IfModule proxy_wstunnel_module>` so `apache.ps1` keeps it and stays valid before the modules exist. Build/test:
`"$DOTNET" build RokBotHub/RokBotHub.csproj` and `"$DOTNET" run --project RokBotHub.Tests -c Release`. Details: README "Agent hub" + ROK-BOT
`docs/warhorn-portal-integration.md` 6c.
**Ingest relay (2026-11-30, Phase B dual write, local only):** `RokBotHub/IngestRelay.cs` (`IIngestRelay` / `HttpIngestRelay`, `IngestRules`) + `HubHost.cs` (`ingest` binary gzip frames, `ingest_status`, `ingest_rebase`;
per-connection bounded worker) relay the agents' game-data batches to the Warhorn data service on 127.0.0.1:5091 with `config.json warhorn_data {url,key,timeout_s}` (same section as the PHP stats proxy) and
the headers `X-Warhorn-Key` + `X-Warhorn-Agent` (= the authenticated agent; the batch's agentId is overwritten). Tests: `RokBotHub.Tests/IngestChecks.cs` (fake data service; 121 checks in total).

## Statistics page (2026-11-30, built locally, NOT deployed; APP_VERSION 1.3.0)
`/stats` + proxy `/wh/api/stats/*` to the Warhorn data service: `src/warhorn_data.php`, `templates/stats.php`, `public/assets/wh-stats.js`, CSS block
"STATISTICS page" at the end of `app.css`; config.json `warhorn_data {url,key}`. Invariants: `agents=` comes from ownership server-side only (member = own
agents, admin = all or `member=`), whitelisted params, loopback url only, escape everything in JS, no inline script (boot = JSON block). Phone rule: one column,
all cards equal width. Details, parity table and test: `RokBotWeb/README.md` "Statistics page"; test `smoke-stats.mjs`. Deploy needs the data service running on
ARKSERV (127.0.0.1:5091) and the `warhorn_data` section in the server's config.json.

## Character tab avatars (1.3.3, 2026-12-01)
Warhorn bot page tabs show the governor avatar + frame. CSP stays `img-src 'self' data:`: the browser only loads
`/wh/api/bot/<agent>/<emu>/avatar/<slot>` and `.../avatar-frame/<slot>` (warhorn_data.php, same ownership rule as `/characters`,
governor resolved server-side from that config's rows by slotIndex). Bytes come from the Warhorn data service (which now serves cached
CDN bytes, `avatars.cacheDir`); only jpeg/png/webp/gif <= 1 MB (magic bytes checked); any failure = 404 and the JS keeps the initials.
`/characters` gains booleans `avatar` / `avatarFrame`. Smoke: smoke-wh-tabs.mjs (63 checks).
In-game changes (CHANGED 2026-12-01 ~11:00): the login message (api 15 f7) carries the avatar/frame URL at every login; the shared
applier stores the newer one (bot server + MariaDB via forwarding); the data service's cache is keyed by URL (new URL = new download).
The portal image URL is per slot, so it answers `Cache-Control: private, max-age=300` + an ETag of the bytes (304 when unchanged) --
was a day, which kept a changed avatar on screen up to 24 h. Change visible = the character's next login + <= 5 min. Smoke: 66 checks.

## Control buttons without a confirm prompt (2026-12-01)
Owner request: Start / Stop / Check (scheduler bots: `_botcard.php`, `bot.php`) and Start / Stop / Stop after round (Warhorn:
`_warhorn_card.php`, `warhorn_bot.php`) submit at once - their forms no longer carry `data-confirm`. Don't re-add it there; the
irreversible actions (delete bot / schedule / member, revoke token, remove server, stop following, discard edit) keep theirs.
Deployed with `-Site` 2026-12-01 11:45 UTC from the full working tree (server already on schema v7, so the "NOT deployed / NOT
migrated" headings above are stale for the site part; the hub was not touched by this deploy).

## Warhorn bot page: Run city tasks + Detect characters (Phase C, 2026-12-01)

- Both live on the bot page's **Settings** tab (like Warhorn's City tasks / Characters tabs) and submit at once, no confirm.
  `POST /warhorn/<agent>/<emu>/cmd` with `cmd=city_run` + `tasks[]` or `cmd=detect_characters`; owner/admin only.
- City run: task names are validated server-side against `WH_CITY_TASKS` + the config's own task keys (and `WH_KEY_RE`); empty/unknown
  -> 400. Allowed while the bot runs (Warhorn too), refused (409) while it is stopping. Message: "City run started: N tasks".
- Detect: refused (409, "Stop the bot first") while the bot is not stopped (same as Warhorn's `DetectCharacters`). Button reads
  "Detect characters" (no list yet) / "Rescan characters" / "Scanning...". After queueing, the page polls
  `/status?det=1` (returns `detected` + `detectCmd`) every 4 s for up to 7 min and swaps the list in when `scanned_at` changes.
- Agent gap: the agent only re-sends `configs` (incl. `detectedCharacters`) every 5 min (`ConfigsRefresh`) or on a config change;
  a finished detection does not signal it, so the portal shows the result up to ~5 min late. Needs `SignalConfigs()` on detection done.
- Smoke: `.claude/skills/portal-local-test/scripts/smoke-wh-actions.mjs` (34 checks, SHOTS=<dir> for screenshots).

## Warhorn v2 Phase C part 1 - scoped data read proxy + character details panel (2026-12-01, built locally, NOT deployed)
Code: `RokBotWeb/src/warhorn_view.php` (required from `warhorn_data.php`, dispatched in `wh_data_dispatch`), `public/assets/wh-data.js`
(`window.WhData`: esc/abbr/tz helpers + `get()` / `botGet()`), `wh-char.js` (panel, mounts in `#wh-char` under `#wh-marches`), `wh-views.css`
(`.whc-*`); templates/warhorn_bot.php has the mount div + 3 tags. APP_VERSION untouched. Test: `smoke-wh-data.mjs` (106 checks; needs the data
service + `warhorn_data` in the local config.json, header of smoke-stats.mjs) next to smoke-stats / smoke-warhorn / smoke-wh-tabs.
- Routes: `GET /wh/api/d/<service path>` (all of the viewer's agents; admin = `all`) and `GET /wh/api/bot/<agent>/<emu>/d/<path>` (that ONE agent;
  accounts limited to the config that emulator reports). Allowlist = `wh_d_routes()` (accounts/{n}: characters, characters/detected, presets,
  all-home, meta, recommendations, gem-context; governors/{n}: marches, history, bag, recommendations; advisor/meta, game-accounts, governors,
  storage, map/kingdoms + map/{k}/{nodes, nodes/{id}, cities, gems/candidates, zone, zones.bin, static, coverage, gem-history}). Keep it in
  step with the data service's QueryEndpoints. NOT proxied: avatars (own routes), /api/stats/* (own routes), static/status, health.
- Rules: 401 without session; `agents=` always built server-side, client `agents`/`member` dropped; per-endpoint validated params only (`wh_d_param`),
  unknown params dropped, bad value 400; account `{n}` must be a config name reported by the viewer's agents (agent_emulators bot.config or
  warhorn_configs.name, case-insensitive, canonical spelling forwarded) else 404; governor `{n}` must be in the data service's governors list for
  those agents (memoised per request only, no cross-request cache) else 404; segments percent-decoded once, `/ \ control . ..` refused;
  6 MB cap, JSON (octet-stream for zones.bin only), service down/bad key/remote url/oversize -> friendly 502.
- Panel: follows the selected Marches tab by OBSERVING `#wh-marches` (aria-selected on `.mq-tab`, matched by title label then slot) - warhorn.js
  untouched. Not ported: game-art icons (CSP img-src 'self'; Warhorn's icon store is not on the data service), sparkline, live feed, Upcoming.
- Local test-data gotchas: the imported snapshot ends 2026-11-30; shift `resource_events.epoch_sec` so "today" has data (smoke-stats chart check)
  and thin agent 2's rows so A and B differ. `smoke-stats.mjs` leaves config.json with key `localkey` when it crashes - reset it.

## Warhorn v2 Phase C batch 2b - Map page (2026-12-01, built locally, NOT deployed; APP_VERSION untouched)
`/map` (nav "Map" next to Statistics, only when `warhorn_data.url` is set). Code: `src/warhorn_map.php` (page shell, required from warhorn_data.php, dispatched
there + one line in routes.php), `templates/map.php`, `public/assets/wh-map.js` + `wh-map.css` (`.whm-*`), uses `window.WhData` (wh-data.js). Port of Warhorn
`views/map.js`; data only via the scoped proxy (`/wh/api/d/map/kingdoms|<k>/nodes|nodes/<id>|cities|static|zones.bin|coverage|gem-history`), allowlist unchanged.
- Ported: kingdom picker, zones (zones.bin + static labels/passes/holy sites), gather range, resource/gem nodes + type/gem/Gone filters, gem heatmap (+7/14/30 d),
  coverage, city filter (mine/alliance/all), nearest free gems list, node details on click (+ `nodes/<id>` for remaining/leaves-at), zone/XY readout, prefs in
  localStorage `portal.whmap.prefs`. Touch: one-finger pan, two-finger pinch, tap = details; map is 100 vw tall-clamped on phones.
- NOT ported (live-only, not on the data service; later over the agent link): camera path, live position, live incoming armies. Gather range is the 150 km default
  (per-account `gem_max_distance_km` is not proxied). Polls every 30 s (nodes list ~1 MB), not 10 s.
- Test: `smoke-wh-map.mjs` (42 checks; seeds mapOwner = agent id 2 + mapOther, never agent 1 / config.json; "service down" simulated via CDP Fetch 502).
  Screenshots `C:\tmp\lab\phasec\map_*.png`.

## Warhorn v2 Phase C batch 2a - Recommendations tab + META guide on the bot page (2026-12-01, built locally, NOT deployed)
Code: `RokBotWeb/public/assets/wh-recs.js` (tab, controls, data loading, Recommendations renderer, gem march sets), `wh-meta.js` (META renderer, registers
`window.WhMeta`), `wh-recs.css` (`.whr*`); `templates/warhorn_bot.php` got the tab button, `#wh-recs` panel and 3 tags. APP_VERSION untouched, proxy allowlist
untouched (accounts/{n}/recommendations, accounts/{n}/meta, advisor/meta already there). Test: `smoke-wh-recs.mjs` (54 checks; needs the data service
with agent 1 data, seeds recOwner/recOther + agent id 1; SHOTS=<dir>, VERBOSE=1).
- One fetch `accounts/<config>/recommendations?days=N` (3/7/14/30) feeds everything; the character picker is local (default = the bot's logged-in
  character), so `governors/<n>/recommendations` is not used. META: `accounts/<config>/meta` (`advisor/meta` when the bot has no config). Sub-view switch
  Recommendations / META guide inside the tab; loading starts when the tab is first shown (click or #recs hash).
- Not ported: game-art icons (commanders = rarity-coloured hexagon (CSS clip-path) with initials, resources = coloured letter), account picker (one account per
  bot page), deep links `#/recommendations/<acct>/<gov>`, Warhorn's display font.
- Smoke simulates "data service down" in the browser (CDP Fetch 502) so the shared service / config.json are never touched. Phone screenshots: cap the clip
  height (a 9000+ px captureBeyondViewport hung headless Edge).

## Warhorn v2 Phase C - Manage accounts (2026-12-01, built locally, NOT deployed; APP_VERSION untouched)
- Page `/warhorn/<agent>/accounts` (owner or admin; reached from Account > Servers and the bot page header). Code: `src/warhorn_accounts.php` (required from `public/index.php`, routed first in `warhorn_dispatch`), `templates/warhorn_accounts.php`, `public/assets/wh-accounts.{js,css}`. Routes: `GET .../accounts/data` (JSON), `POST .../accounts/cmd` (JSON `{op: create|update|remove|bind|unbind, ...}` + `X-CSRF-Token`), `GET .../accounts/result/<cmd>`. JSON routes answer 401/403/404 as JSON (`wh_acct_agent`), never the HTML error page.
- Commands are server-level: queued under emu_key `server`, cmd `account_create|account_update|account_remove|game_account_bind|game_account_unbind` (const `WH_ACCT_COMMANDS`; deliberately NOT in `AGENT_USER_COMMANDS`, which is what the per-emulator `/cmd` accepts). Args: see ROK-BOT `warhorn/CONTRACT.md` "Phase C: account management". Validation mirrors Warhorn's form (name 1-60, no control chars, not `*`/`warhorn`; type ldplayer|bluestacks; port 1-65535; vm `[A-Za-z0-9_-]`), plus busy-bot / last-account / name-taken / key-bound-elsewhere pre-checks; the agent validates again. Limit 60 changes per hour per member and per server.
- Data: accounts = `warhorn_configs` rows (account_json: type/host/port/vm); bot state from the tile whose `bot.config` = the account; game accounts = data service `/api/game-accounts?agents=<id>` merged with every config's `detected_json.game_accounts` (provisional `ga-r...` never offered).
- The hub only upserts configs, so a finished remove / rename deletes the stale `warhorn_configs` row of the old name (`wh_acct_reconcile`, only rows not re-uploaded since). KNOWN GAP: an account removed in Warhorn's own UI stays listed here until removed from the portal (hub does not prune on a full `configs` message).
- Tests: `smoke-wh-accounts.mjs` (109; agent id 8/9, members `acct*`, SHOTS=<dir> screenshots).
- Review fix L1: create / rename are also refused (409) when the new name equals another config's name UNDER THE DB COLLATION (`wh_acct_collisions()` = `SELECT name FROM warhorn_configs WHERE agent_id=? AND name=?`,
  utf8mb4_unicode_ci = case + accent insensitive; the hub upserts by `name = @n`, so such a pair would be one row), and a rename that only changes the case / accents of the account's own name is refused.

## Warhorn v2 Phase C: Logs tab + Diagnostics page (2026-12-01, built locally, NOT deployed)
Code: `RokBotWeb/src/warhorn_diag.php` (all routes + cleaning; hooks in warhorn.php: `agent_result_data` payload, heartbeat pc -> `wh_diag_apply_pc`, `wh_diag_route` in
`warhorn_dispatch`, logs rows excluded from the 300/h limit), `templates/warhorn_diag.php`, `public/assets/wh-logs.js`, `wh-diag.js`, `wh-diag.css` (`.whl*` / `.whd*`);
hub `RokBotHub/AgentPayload.cs` + `AgentRules` (result `payload`, `pc_json.diagnostics`; 130 hub checks). Contract: ROK-BOT `warhorn/CONTRACT.md` "Portal diagnostics".
- Logs tab on the bot page: `GET /warhorn/<agent>/<emu>/logs?lines&level[&fresh=1|&id=]` queues the agent `logs` command (one per emulator; a finished answer < 5 s is shared, `fresh=1` = Refresh
  skips that; finished `logs` rows are deleted before a new one, so auto-refresh every 10 s never piles up rows). Offline -> `{state:'offline'}` plain message. Owner / admin only.
- Diagnostics: `/warhorn/<agent>/diagnostics` (+ `/status` JSON, `/cmd` JSON POST with X-CSRF-Token, `/health` ADMIN only). Server-level commands use emu_key `diagnostics`; preconditions known from the last
  state are refused in the agent's wording, the agent re-checks. Admin section = data service `/health` subset + `/wh/api/d/storage` (never requested for members). Links: Account > Servers and the bot page header.
- Gotcha: shell heredocs / sed collapsed backslashes and upper-cased `\u` in this session - write regexes / Windows paths with the Edit/Write tools.
- Review fixes: one `logs` command per server+emulator every 3 s (`WH_LOGS_MIN_GAP`, 429 + `Retry-After: 3`, judged by the LAST command's `created_at` - the old row-count check never fired because finished rows
  are deleted first; `wh-logs.js` waits 3.2 s between requests so the UI never sees it); the My bots tile's "Queued" chips ignore `logs` (read-only). The agent sends a fresh `diagnostics` block at once after a diagnostics command.
- Test: `node .claude/skills/portal-local-test/scripts/smoke-wh-diag.mjs` (77 checks; agent id 7, members `diag*`; SHOTS default `C:/tmp/lab/phasec`).

## Agent sign-in pairing (2026-12-01, built locally, NOT deployed / NOT migrated to schema v8)
A bot server (Warhorn's new tray-first agent window, ROK-BOT `warhorn/CONTRACT.md` "Agent window + sign-in pairing") links itself to a member's account with
username + password instead of a one-time code: `POST /api/agent/v1/pair-login` `{username, password, serverName, machineId, pc?}` -> `{agentId, token, name, username, pollSeconds, serverTime}`.
- Code: `RokBotWeb/src/warhorn_login.php` (required from `public/index.php`; routed in `agent_api_dispatch`, no token needed), `auth_check_credentials()` in `src/routes.php` = the web
  login's credential check + throttling extracted so `do_login` and pair-login share ONE rule set (10 failed attempts per IP per 15 min -> 429 + `Retry-After: 900`; failures recorded as
  ip + username; disabled / unknown / wrong all answer the same 401 "Wrong username or password."; the IP counter is shared with the web login, but NOT with the code pairing's `agent-pair` rows).
  Review fixes (2026-12-01): the attempt row is inserted BEFORE it is counted (a parallel burst cannot exceed 10; a throttled attempt deletes its own row); a success deletes only THIS ip + THIS
  username (never other usernames' failures, never `agent-pair` rows) and leaves a marker row `username='ok:<user>'` (30 days); a per-username cap of 30 failures per hour from any IP -> 429, EXEMPT for IPs
  with a marker (the owner cannot be locked out by someone guessing); IPv6 clients are keyed by their /64 (`auth_ip_key()`, also used for `agent-pair`); `password_verify` always runs (a fixed dummy
  bcrypt hash when the user does not exist / is disabled = no timing enumeration). The hub re-check (`AgentStillValidAsync(agentId, tokenHash)`) also compares `agents.token_hash`, so a ROTATED token ends the
  old open WebSocket at the next re-check (30 s).
- Schema v8 (idempotent, in `sql/schema.sql`): `agents.machine_id VARCHAR(64) NULL` + index `(user_id, machine_id)`. Same member + same `machineId` -> that agent's token is ROTATED
  (old token dead at once, same agent id, the portal-side name kept = a rename on the portal wins); another machineId -> a new row (limit `AGENT_MAX_PER_USER` -> 409, a re-link of an
  existing machine still works at the limit). Only the SHA-256 of the token is stored. A live hub WebSocket opened with the OLD token is dropped at the next validity re-check (token_hash compare).
- Secrets: JSON over HTTPS, no session, no CSRF cookie. The password parameter is `#[\SensitiveParameter]`, the handler logs `class: message` only (never the exception object, whose trace
  can carry call arguments when `zend.exception_ignore_args=Off`), nothing about the password is ever written. Activity: `bot_log(NULL, 'info', "Bot server X linked|re-linked by sign-in ...")`
  (NULL bot id: only visible in the admin "all" activity view).
- Test: `node .claude/skills/portal-local-test/scripts/smoke-wh-pairlogin.mjs` (52 checks; members `plmember/plother/pldisabled/plmany`, deletes them afterwards; the lockout part clears the
  127.0.0.1 `login_attempts` rows when done; starts a private `php -S` on :8097 with `error_log` + `exception_ignore_args=Off` to prove no password reaches the PHP error log).
  Apply the schema to the local stack with `php bin/setup.php` (the running stack needs it once).
