# CLAUDE.md

Guidance for Claude Code in this repo. **Kept short on purpose** — it is loaded into every
session. Details live in `docs/agents/*.md` and in skills; open them only when the task needs
them (routing table below). Nothing was dropped: `node tools/check-docs.mjs` proves every line
of the old long CLAUDE.md still exists somewhere.

## What this is (Nov 2026)

**Production is the RoK Bot Portal** — https://botportal.digitalarch.nl, on the home server
ARKSERV. Members sign in, add bot logins (auto-rok.pro or rokbots.org), follow schedules or
kingdom presets; admins assist. Two parts:

- `RokBotWeb/` — PHP 8.4 + MariaDB site (no framework). Reference: `RokBotWeb/README.md`.
- `RokBotWorker/` — .NET 10 Windows service (`RokBotWorker`, runs as `svc-rokbot`) that fires
  schedule slots, drives headless Edge, reads stats, and polls live troops/AP.

`AutoRokScheduler/` is the **retired desktop app**, but its `SeleniumBot` + `Models` are the
bot engine: RokBotWorker compiles them in by link. It must keep building.

## Routing — read this before that

| Task | Read / use |
|---|---|
| Deploy anything to the server | skill **portal-deploy** (one script; never hand-roll PowerShell) |
| Something is broken / "doesn't update" / a run failed | skill **portal-troubleshoot** (read-only ladder first) |
| Test a change before deploying | skill **portal-local-test** |
| Find how auto-rok.pro / rokbots.org does something | skill **site-recon**, then `docs/agents/sites.md` |
| Change SeleniumBot, Models, SiteConfig, desktop code | `docs/agents/desktop-app.md` (invariants!) |
| Change schedules, presets, worker, live polling | `docs/agents/portal.md` + `RokBotWeb/README.md` |
| Server facts (IPs, Apache, MariaDB, other sites) | user skill **arkserv** |
| Project history / why things are the way they are | `docs/agents/overview.md`, memory |

## Hard rules (each one was learned the hard way)

1. **Live bots are real accounts.** Tests against auto-rok.pro are read-only (status / stats)
   unless the user asks; if you must toggle, restore the state you found and say so.
2. **ARKSERV is shared production** (other sites, game servers, a parked security plan).
   Apache changes only through `httpd -t`-validated scripts; ask before reboots or touching
   anything that isn't ours. Deploy around schedule slots (the deploy script shows them).
3. **The Windows admin password is supplied per session** — never write it to a file, memory
   or the repo. Scripts read `$env:ARKSERV_PASS`; ask the user for it when needed.
4. **Be light on auto-rok.pro**: reuse sessions, poll only what someone is viewing; no new
   timers that sign in or open a browser. See `docs/agents/portal.md`.
5. **Editing a schedule never fires a slot** (guard = last change / attach time). Preset events
   expand in two places that must agree: `event_pair()` (PHP) and `Db.Expand` (C#).
6. **Schema changes** = idempotent `ALTER … IF NOT EXISTS` in `RokBotWeb/sql/schema.sql` + bump
   the `schema_version` in `bin/setup.php`; back up the DB before migrating (deploy does it).
7. Commit only when asked; work on branch `botportal`. Another session (ROK-BOT/Warhorn) also
   edits this repo — check `git status`/`git log` before assuming a change is yours.
8. Before deleting user data, **look at it first** — assumptions go stale (the "old" desktop
   config turned out to hold three live accounts).

## Commands

```bash
DOTNET="/c/Program Files/dotnet/dotnet.exe"          # dotnet is NOT on PATH
"$DOTNET" build RokBotWorker/RokBotWorker.csproj -v q --nologo        # also builds the linked engine
"$DOTNET" build AutoRokScheduler/AutoRokScheduler.csproj -v q --nologo  # desktop must still build
"$DOTNET" publish RokBotWorker/RokBotWorker.csproj -c Release -r win-x64 --self-contained true \
  -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -o RokBotWorker/bin/publish
node tools/check-docs.mjs                              # after editing CLAUDE.md or docs/agents
```

There is no PHP on this PC — lint/test PHP on the server (portal-deploy `-LintOnly`) or with the
portal-local-test stack.

## Working cheaply (token + cost discipline)

- **Delegate lookups** to the `scout` agent (haiku): "where is X", log digging, summarising a
  file. Routine, well-specified edits → `portal-dev` (sonnet). Keep Opus for design, review
  (`reviewer`) and anything touching schedules, credentials or the server.
- **Read slices, not files**: Grep first, then Read with offset/limit. Never print whole
  bundles, logs or JSON — filter (`grep`, `head`, a `node -e` one-liner) to the lines you need.
- **Use the skill scripts** instead of rewriting remote PowerShell: most wasted tokens in the
  first sessions went into re-creating WMI/SMB helpers and fighting bash escaping.
- Write `.ps1` / `.mjs` files with the Write tool — bash heredocs and `-Command` strings eat
  backslashes (`\\server\C$` becomes `\server\C$`) and `$_` vars.
- Batch independent tool calls in one message; don't re-run a check whose answer you have.
- Verification is proportional: build + targeted test for small changes; the full ladder
  (local stack → deploy → live read) only for schedule/worker/schema changes.

## Before you /clear or end a session

Knowledge that isn't in the repo is lost on `/clear`. So, at the end of a piece of work:
1. Facts about code/behaviour → the right `docs/agents/*.md` or `RokBotWeb/README.md`.
2. Facts about the user, decisions, live state (what's deployed, what's pending) → memory.
3. Server facts that matter to other repos → the `arkserv` user skill.
4. `node tools/check-docs.mjs` must pass.
