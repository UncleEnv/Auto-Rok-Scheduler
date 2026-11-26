---
name: site-recon
description: Find out how auto-rok.pro (or rokbots.org) does something - page markup, its JSON API (/api/call methods and fields), labels and translations - using a throwaway headless Edge, DevTools and the site's JS bundle. Use before changing selectors, StatsScript, LivePoller calls, or adding a new number to the portal.
---
# Reverse-engineering the bot sites (read-only)

Known already - check `docs/agents/sites.md` first, it may answer the question.

## auto-rok.pro API in one paragraph

React SPA; everything is `POST /api/call` with body `{"m": "<Method>", "a": [args]}` and header
**`X-Rok: 1`** (without it: 403 "forbidden"); `X-Rok-Lang: en` for English messages. Response
`{"r": result}` or `{"e": "error"}`. Session cookie from `/login`. `GET /api/me` lists the
methods the login may call. Tab ids look like `"t141"`. Used by the portal:
`Devices` (tabs: id, state, auto, char, res), `TabStats [tab, charId|"", from, to]`
(points + `mail`: `active{seconds,of_seconds}`, `gathered[{res_type 5=gems, amount, bonus, nodes}]`,
`barb{kills, summary.crystal}`, `rally{rallies, kills}`, `gems[[unix, n]]`),
`TabOverview [tab]` (`marches[{show|phase, leader}]`, `slots{used,limit}`, `rally`, `ap{cur,max,perHour,at}`,
`marchesAgeMs`). The site's own Overview polls TabOverview every 15 s.

## Recipe

```bash
R="$(cygpath -w .claude/skills/site-recon/scripts/cdp.mjs)"; export CDP_PORT=9333
"/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" --headless=new --inprivate \
  --remote-debugging-port=$CDP_PORT --user-data-dir="$(cygpath -w "$TEMP/recon/profile")" \
  --no-first-run --disable-sync about:blank &          # run_in_background; InPrivate = no MS-account sync
node "$R" nav https://auto-rok.pro/login
node "$R" type "input[autocomplete=username]" "<login>"; node "$R" type "input[type=password]" "<pw>"
node "$R" eval "document.querySelector('form button[type=submit]').click()"
node "$R" net "https://auto-rok.pro/tabs/141?pane=stats"   # every /api/ call the page makes
node "$R" call TabOverview '["t141"]'                       # call one yourself
```
Use the bot's own login only with the user's OK, and **read** methods only - never
`SwitchAuto`/`SetConfig`/`RecallMarch`/etc. A switch toggle starts the game on the user's PC.

## The bundle answers "where does this number come from"

```bash
mkdir -p "$TEMP/recon" && cd "$TEMP/recon" && curl -s -o index.js "https://auto-rok.pro$(curl -s https://auto-rok.pro/ | grep -o '/assets/index-[^"]*\.js' | head -1)"
# UI text is Vietnamese in the source, English via a translation map: find the key first
node -e "const s=require('fs').readFileSync('index.js','utf8');console.log(s.match(/\"([^\"]{1,80})\":\`Gems farmed\`/))"
# then print the code around the source key (V(\`<key>\`)) to see which fields it renders
node -e "const s=require('fs').readFileSync('index.js','utf8');const i=s.indexOf('V(\`Gem farm được\`)');console.log(s.slice(i-1500,i+800))"
```
Minified names repeat (several `tc`, `$8`…) - search by string literals, not identifiers.
Print slices, never the whole bundle (2 MB).

## Clean up

Stop the Edge you started (match `--user-data-dir` in the command line, never all msedge),
delete `%TEMP%\recon`. Record new findings in `docs/agents/sites.md`.
