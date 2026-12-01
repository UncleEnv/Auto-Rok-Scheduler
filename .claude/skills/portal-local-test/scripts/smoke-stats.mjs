// Smoke test for the Warhorn STATISTICS page (/stats + /wh/api/stats/*) against the LOCAL stack. Never the live site.
//   1. run the data service locally (Warhorn.DataService, `dotnet run -- --config <temp json>` -> MariaDB database warhorn_test
//      that holds an import of live data for agents 1 and 2; port 5091, apiKey "localkey")
//   2. config.json of the local portal gets  "warhorn_data": {"url": "http://127.0.0.1:5091", "key": "localkey"}
//   node .claude/skills/portal-local-test/scripts/smoke-stats.mjs
// Checks: scopes listed, every scope answers + renders in headless Edge (CDP), member isolation (agents= from the browser is
// ignored, `member=` only for admins), parameter whitelist, service-down / bad-key message, XSS (hostile names via a stubbed
// service answer), phone width at 390 px (all cards the same width, nothing wider than the screen). Creates the members
// stA / stB and the agents with ids 1 / 2 in the scratch portal DB and removes them again (KEEP=1 keeps them).
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';

const B = process.env.B || 'http://127.0.0.1:8088';
const SVC = process.env.WH_DATA || 'http://127.0.0.1:5091';
const KEY = process.env.WH_KEY || 'localkey';
const T = process.env.TEMP + '/portal-stack';
const CFG = T + '/cfg/config.json';
const sql = (q) => execFileSync(T + '/mariadb/bin/mariadb.exe', ['-h127.0.0.1', '-P3399', '-uroot', '-plocaltest', 'rokbot', '-N', '-B', '-e', q], { encoding: 'utf8' }).trim();
let pass = 0, fail = 0;
const check = (name, ok, detail) => { if (ok) pass++; else { fail++; console.log(`FAIL ${name}${detail !== undefined ? '  -> ' + String(detail).slice(0, 300) : ''}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Jar {
  c = {};
  take(res) { for (const s of res.headers.getSetCookie?.() || []) { const [kv] = s.split(';'); const i = kv.indexOf('='); this.c[kv.slice(0, i)] = kv.slice(i + 1); } }
  get header() { return Object.entries(this.c).map(([k, v]) => `${k}=${v}`).join('; '); }
}
async function http(jar, method, path, { form, headers = {} } = {}) {
  const h = { Cookie: jar.header, ...headers };
  let body;
  if (form) { body = new URLSearchParams(form).toString(); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(B + path, { method, headers: h, body, redirect: 'manual' });
  jar.take(res);
  const text = await res.text();
  return { status: res.status, text, headers: res.headers, json: () => { try { return JSON.parse(text); } catch { return null; } }, loc: res.headers.get('location') };
}
const csrfOf = (html) => /name="csrf" content="([^"]+)"/.exec(html)?.[1];
async function login(user, pw) {
  const jar = new Jar();
  const r0 = await http(jar, 'GET', '/login');
  const r = await http(jar, 'POST', '/login', { form: { _csrf: csrfOf(r0.text), username: user, password: pw } });
  jar.csrf = csrfOf((await http(jar, 'GET', '/account')).text);
  return { jar, ok: r.status === 303 || r.status === 302 };
}
const svc = async (agents, path) => (await fetch(`${SVC}${path}${path.includes('?') ? '&' : '?'}agents=${agents}`, { headers: { 'X-Warhorn-Key': KEY } })).json();
const setCfg = (patch) => { const c = JSON.parse(readFileSync(CFG, 'utf8')); Object.assign(c, patch); writeFileSync(CFG, JSON.stringify(c)); };

// ---------------------------------------------------------------- preconditions
let h;
try { h = await (await fetch(SVC + '/health')).json(); } catch { /* down */ }
if (!h?.ok) { console.log(`The data service is not running at ${SVC} (see the header of this file).`); process.exit(2); }
const cfg0 = JSON.parse(readFileSync(CFG, 'utf8'));
const origWh = cfg0.warhorn_data;
setCfg({ warhorn_data: { url: SVC, key: KEY } });

// ---------------------------------------------------------------- members + agents
const admin = await login('admin', 'localadmin1');
check('admin login', admin.ok);
sql("delete from users where username in ('stA','stB','stC')");
sql('delete from agents where id in (1,2)');
for (const [u, p] of [['stA', 'memberpwA1'], ['stB', 'memberpwB1']]) {
  await http(admin.jar, 'POST', '/admin/members/save', { form: { _csrf: admin.jar.csrf, id: 0, username: u, display_name: `Stat ${u}`, role: 'member', password: p } });
}
const idA = sql("select id from users where username='stA'"), idB = sql("select id from users where username='stB'");
for (const [id, uid, name] of [[1, idA, 'stats-srv-A'], [2, idB, 'stats-srv-B']]) {
  sql(`insert into agents (id, user_id, name, token_hash, created_at) values (${id}, ${uid}, '${name}', '${createHash('sha256').update(randomBytes(16)).digest('hex')}', utc_timestamp())`);
}
const A = await login('stA', 'memberpwA1'), Bm = await login('stB', 'memberpwB1');
check('members can log in', A.ok && Bm.ok);
await http(admin.jar, 'POST', '/admin/members/save', { form: { _csrf: admin.jar.csrf, id: 0, username: 'stC', display_name: 'Stat stC', role: 'member', password: 'memberpwC1' } });
const C = await login('stC', 'memberpwC1');   // a member WITHOUT any server

// ---------------------------------------------------------------- page + auth
const anon = new Jar();
const a1 = await http(anon, 'GET', '/stats');
check('anonymous /stats -> login', a1.status === 302 || a1.status === 303, a1.status);
const a2 = await http(anon, 'GET', '/wh/api/stats/scopes');
check('anonymous proxy -> 401 JSON', a2.status === 401 && a2.json()?.error === 'login', a2.text);
const pageA = await http(A.jar, 'GET', '/stats');
check('/stats renders for a member (root + boot + script)', pageA.status === 200 && pageA.text.includes('id="whs-root"') && pageA.text.includes('id="whs-boot"') && /\/assets\/wh-stats\.js\?v=/.test(pageA.text), pageA.status);
check('nav has Statistics between My bots and Schedules', /My bots<\/a>\s*<a href="\/stats"[^>]*>Statistics<\/a>\s*<a href="\/schedules"/.test(pageA.text));
check('CSP header on /stats', /script-src 'self'/.test(pageA.headers.get('content-security-policy') || ''));
const inline = [...pageA.text.matchAll(/<script\b([^>]*)>/g)].filter((m) => !/\bsrc=/.test(m[1]) && !/type="application\/json"/.test(m[1])).length;
check('no inline script on /stats; no event-handler attributes', inline === 0 && !/\son[a-z]+=/i.test(pageA.text.replace(/<script type="application\/json".*?<\/script>/s, '')));
const boot = JSON.parse(/id="whs-boot">(.*?)<\/script>/s.exec(pageA.text)[1]);
check('member boot data: not admin, no members list', boot.admin === false && boot.members.length === 0);
const bootAdmin = JSON.parse(/id="whs-boot">(.*?)<\/script>/s.exec((await http(admin.jar, 'GET', '/stats')).text)[1]);
check('admin boot lists the members that own a server', bootAdmin.admin === true && bootAdmin.members.some((m) => String(m.id) === idA) && bootAdmin.members.some((m) => String(m.id) === idB));
const pageC = await http(C.jar, 'GET', '/stats');
check('member without a server: friendly page, no script', pageC.status === 200 && /No bot server yet/.test(pageC.text) && !/wh-stats\.js/.test(pageC.text));
const scC = await http(C.jar, 'GET', '/wh/api/stats/scopes');
check('member without a server: empty scope list, not an error', scC.status === 200 && scC.json()?.gameAccounts?.length === 0);
const scopeC = await http(C.jar, 'GET', '/wh/api/stats/scope?scope=all');
check('member without a server: stats -> 404 (never `all`)', scopeC.status === 404, scopeC.text);

// ---------------------------------------------------------------- scopes + member isolation
const R = '&from=2026-11-23T00:00:00Z&to=2026-11-30T20:00:00Z&tz=UTC&bucket=day';
const scA = (await http(A.jar, 'GET', '/wh/api/stats/scopes')).json();
check('scopes: agents = [A\'s agent] only', JSON.stringify(scA?.agents) === '[1]', JSON.stringify(scA?.agents));
check('scopes: game accounts + characters + configurations listed', scA.gameAccounts.length >= 3 && scA.governors.length >= 12 && scA.accounts.length >= 3, `${scA.gameAccounts.length}/${scA.governors.length}/${scA.accounts.length}`);
check('scopes: game-account labels are Warhorn\'s', scA.gameAccounts.some((g) => /^Envillion F9 \+\d+$/.test(g.label)));
const scB = (await http(Bm.jar, 'GET', '/wh/api/stats/scopes')).json();
check('B sees only agent 2', JSON.stringify(scB?.agents) === '[2]');
const direct = {};
for (const k of ['1', '2', '1,2', 'all']) direct[k] = await svc(k, `/api/stats/scope?scope=all${R}`);
const viaA = (await http(A.jar, 'GET', `/wh/api/stats/scope?scope=all${R}`)).json();
const viaB = (await http(Bm.jar, 'GET', `/wh/api/stats/scope?scope=all${R}`)).json();
check('A scope=all == service agents=1', JSON.stringify(viaA) === JSON.stringify(direct['1']));
check('B scope=all == service agents=2', JSON.stringify(viaB) === JSON.stringify(direct['2']));
check('A and B see different data (test is meaningful)', JSON.stringify(direct['1'].stats.totals) !== JSON.stringify(direct['2'].stats.totals));
for (const tamper of ['&agents=2', '&agents=all', '&agents=1,2', '&agents[]=2', '&Agents=2', '&member=' + idB, '&agents=2&member=' + idB]) {
  const r = (await http(A.jar, 'GET', `/wh/api/stats/scope?scope=all${R}${tamper}`)).json();
  check(`A cannot reach B's data with "${tamper.slice(1)}"`, JSON.stringify(r) === JSON.stringify(direct['1']), JSON.stringify(r).slice(0, 120));
}
const tamperScopes = (await http(A.jar, 'GET', `/wh/api/stats/scopes?agents=2&member=${idB}`)).json();
check('A cannot list B\'s scopes by tampering', JSON.stringify(tamperScopes.agents) === '[1]');
const gaB = scB.gameAccounts[0].key;
const adm0 = (await http(admin.jar, 'GET', `/wh/api/stats/scope?scope=all${R}`)).json();
check('admin without member = agents=all', JSON.stringify(adm0) === JSON.stringify(direct.all));
const admB = (await http(admin.jar, 'GET', `/wh/api/stats/scope?scope=all${R}&member=${idB}`)).json();
check('admin with member=B == agents=2', JSON.stringify(admB) === JSON.stringify(direct['2']));
check('admin with a member that owns no server -> 404 on stats', (await http(admin.jar, 'GET', '/wh/api/stats/scope?scope=all&member=99999')).status === 404);
const admBad = await http(admin.jar, 'GET', '/wh/api/stats/scope?scope=all&member=abc');
check('admin with a non-numeric member -> 404', admBad.status === 404, admBad.status);
const gov = scA.governors[0];
const govA = await http(A.jar, 'GET', `/wh/api/stats/scope?scope=governor:${gov.playerId}${R}`);
check('governor scope by player id answers', govA.status === 200 && govA.json().scope.kind === 'governor');
const govNoise = await http(A.jar, 'GET', `/wh/api/stats/scope?scope=governor:99999999${R}`);
check('unknown governor -> 404 with the service message', govNoise.status === 404 && /message/.test(govNoise.text), govNoise.text);

// ---------------------------------------------------------------- whitelist / validation
const bad = async (path, status, name) => { const r = await http(A.jar, 'GET', path); check(name, r.status === status, `${r.status} ${r.text.slice(0, 100)}`); };
await bad('/wh/api/stats/scope?scope=bogus', 400, 'scope=bogus -> 400');
await bad('/wh/api/stats/scope?scope=all&tz=../../etc', 400, 'bad tz -> 400');
await bad('/wh/api/stats/scope?scope=all&from=yesterday', 400, 'bad from -> 400');
await bad('/wh/api/stats/scope?scope=all&bucket=week', 400, 'bad bucket -> 400');
await bad('/wh/api/stats/scope?scope[]=all', 400, 'array param -> 400');
await bad('/wh/api/stats/daily?days=9999', 400, 'days out of range -> 400');
await bad('/wh/api/stats/daily?days=7&tz=UTC', 200, 'daily works');
await bad('/wh/api/stats/range?from=2026-11-29T00:00:00Z&to=2026-11-30T00:00:00Z&tz=UTC&bucket=hour', 200, 'range works');
await bad('/wh/api/stats/nothing', 404, 'unknown stats endpoint -> 404');
await bad('/wh/api/accounts/x/characters', 404, 'other service paths are not proxied');
await bad('/wh/api/stats/scopes/../../health', 404, 'path traversal -> 404');
await bad('/wh/health', 404, '/wh/health is not proxied');
check('POST is refused', (await http(A.jar, 'POST', '/wh/api/stats/scopes', { form: { _csrf: A.jar.csrf } })).status === 405);
const unknownParam = (await http(A.jar, 'GET', `/wh/api/stats/scope?scope=all${R}&evil=1&governor=x`)).json();
check('unknown parameters are dropped', JSON.stringify(unknownParam) === JSON.stringify(direct['1']));
const noKey = await fetch(SVC + '/api/stats/scopes?agents=1');
check('the service itself refuses a call without the key (the key is the portal\'s)', noKey.status === 401);
check('the key never reaches the browser', !pageA.text.includes(KEY) && !JSON.stringify(scA).includes(KEY));

// ---------------------------------------------------------------- every scope answers
let scopeCount = 0, scopeFail = [];
const allScopes = ['all', ...scA.gameAccounts.map((g) => 'game-account:' + g.key), ...scA.governors.map((g) => 'governor:' + g.playerId), ...scA.accounts.map((a) => 'account:' + a)];
for (const s of allScopes) {
  const r = await http(A.jar, 'GET', `/wh/api/stats/scope?scope=${encodeURIComponent(s)}${R}`);
  const j = r.json();
  if (r.status === 200 && j?.stats?.totals && j.scope && j.breakdown) scopeCount++; else scopeFail.push(`${s}:${r.status}`);
}
check(`all ${allScopes.length} scopes answer 200 with stats + breakdown`, scopeFail.length === 0, scopeFail.join(' '));
// invariant (service contract): combined = sum of game accounts
const bd = viaA.breakdown;
const sumGa = bd.gameAccounts.reduce((s, g) => s + g.total, 0);
const sumGov = bd.governors.reduce((s, g) => s + g.total, 0);
check('breakdown invariant: combined = sum of game accounts = sum of characters', bd.combined.total === sumGa && sumGa === sumGov, `${bd.combined.total} ${sumGa} ${sumGov}`);

// ---------------------------------------------------------------- service down / bad key
setCfg({ warhorn_data: { url: 'http://127.0.0.1:59999', key: KEY } });
const down = await http(A.jar, 'GET', '/wh/api/stats/scopes');
check('service down -> 502 with a friendly message', down.status === 502 && /not reachable/.test(down.json()?.message || ''), down.text);
setCfg({ warhorn_data: { url: SVC, key: 'wrong-key' } });
const wrongKey = await http(A.jar, 'GET', '/wh/api/stats/scopes');
check('wrong key -> 502, no key / internals in the message', wrongKey.status === 502 && !/wrong-key|X-Warhorn/.test(wrongKey.text), wrongKey.text);
setCfg({ warhorn_data: { url: 'http://example.com', key: KEY } });
const remote = await http(A.jar, 'GET', '/wh/api/stats/scopes');
check('a non-loopback service url is refused (502)', remote.status === 502, remote.text);
const cfgNone = JSON.parse(readFileSync(CFG, 'utf8')); delete cfgNone.warhorn_data; writeFileSync(CFG, JSON.stringify(cfgNone));
check('not configured -> 502 on the API, friendly page', (await http(A.jar, 'GET', '/wh/api/stats/scopes')).status === 502 && /not set up/.test((await http(A.jar, 'GET', '/stats')).text));
setCfg({ warhorn_data: { url: SVC, key: KEY } });
check('back up after restoring the config', (await http(A.jar, 'GET', '/wh/api/stats/scopes')).status === 200);

// ---------------------------------------------------------------- browser (CDP)
const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
let edge = null;
async function cdpSession(port) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
  let id = 0; const pending = new Map(); const events = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } else if (m.method) events.push(m); };
  await new Promise((r) => { ws.onopen = r; });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const evalJs = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); return r.result?.result?.value; };
  return { send, evalJs, events, ws, onEvent: (fn) => { const old = ws.onmessage; ws.onmessage = (e) => { old(e); const m = JSON.parse(e.data); if (m.method) fn(m); }; } };
}
if (!EDGE) { console.log('SKIP browser checks: msedge not found'); }
else {
  const port = 9600 + Math.floor(Math.random() * 300);
  const prof = mkdtempSync(join(tmpdir(), 'whs-edge-'));
  edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, '--no-first-run', '--disable-gpu', '--timezone=Europe/Amsterdam', 'about:blank'], { stdio: 'ignore' });
  let cdp;
  for (let i = 0; i < 40; i++) { try { cdp = await cdpSession(port); break; } catch { await sleep(500); } }
  check('headless Edge started', !!cdp);
  if (cdp) {
    const { send, evalJs } = cdp;
    const consoleErrors = [];
    cdp.onEvent((m) => {
      if (m.method === 'Runtime.exceptionThrown') consoleErrors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleErrors.push(m.params.args?.map((a) => a.value || a.description).join(' '));
      if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon/.test(m.params.entry.url || '')) consoleErrors.push(m.params.entry.text + ' ' + (m.params.entry.url || ''));
    });
    await send('Runtime.enable'); await send('Log.enable'); await send('Network.enable'); await send('Page.enable');
    const asUser = async (jar) => {
      await send('Network.clearBrowserCookies');
      for (const [name, value] of Object.entries(jar.c)) await send('Network.setCookie', { name, value, url: B, httpOnly: true });
    };
    const waitFor = async (expr, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await evalJs(expr)) return true; await sleep(150); } return false; };
    const phone = (on) => send('Emulation.setDeviceMetricsOverride', on ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: true } : { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    const layout = `(()=>{const vw=document.documentElement.clientWidth;const els=[...document.querySelectorAll('#whs-root .card, #whs-root .panel')].filter(e=>e.getBoundingClientRect().width>0);
      const widths=[...new Set(els.map(e=>Math.round(e.getBoundingClientRect().width)))];const over=[];
      for(const e of document.querySelectorAll('main *')){const b=e.getBoundingClientRect();if(b.width>0&&b.right>vw+1&&![...e.children].some(c=>c.getBoundingClientRect().right>vw+1)&&!e.closest('.whs-tbl-wrap'))over.push(e.tagName.toLowerCase()+'.'+String(e.className).split(' ')[0]);}
      return {vw,scrollW:document.documentElement.scrollWidth,cards:els.length,widths,over:over.slice(0,6)};})()`;

    // ---- member A, desktop: page loads, scope picker, every scope renders
    await asUser(A.jar); await phone(false);
    await send('Page.navigate', { url: B + '/stats' });
    check('page: scope picker built from /api/stats/scopes', await waitFor(`document.querySelectorAll('#whs-scope option').length > 10`), await evalJs(`document.getElementById('whs-root')?.textContent.slice(0,200)`));
    check('page: tiles + chart rendered', await waitFor(`!!document.querySelector('.whs-chart') && document.querySelectorAll('.whs-tile').length === 5 && !document.querySelector('.whs-spin')`));
    const opts = await evalJs(`[...document.querySelectorAll('#whs-scope option')].map(o=>o.value)`);
    check('picker offers all / game accounts / characters / configurations', opts[0] === 'all' && opts.some((o) => o.startsWith('game-account:')) && opts.some((o) => o.startsWith('governor:')) && opts.some((o) => o.startsWith('account:')) && opts.length === allScopes.length, `${opts.length} vs ${allScopes.length}`);
    check('page: groups labelled', JSON.stringify(await evalJs(`[...document.querySelectorAll('#whs-scope optgroup')].map(g=>g.label)`)).includes('Game accounts'));
    // 7 days / 1 month / custom / chart-table toggle / resource filter
    await evalJs(`document.querySelector('[data-range="7d"]').click()`);
    check('range 7 days: daily chart', await waitFor(`/Daily gains/.test(document.getElementById('whs-chart-h')?.textContent) && !document.querySelector('.whs-spin')`));
    await evalJs(`document.querySelector('[data-range="1m"]').click()`);
    check('range 1 month: 30 day buckets', await waitFor(`document.querySelectorAll('.whs-chart .col').length === 30`), await evalJs(`document.querySelectorAll('.whs-chart .col').length`));
    await evalJs(`document.querySelector('[data-range="custom"]').click()`);
    check('custom range: picker opens', await waitFor(`!!document.getElementById('whs-pop')`));
    await evalJs(`document.querySelector('[data-preset="yesterday"]').click(); document.querySelector('[data-rngact="apply"]').click()`);
    check('custom range: applied (chip + hourly chart)', await waitFor(`!!document.querySelector('.whs-chip') && /Hourly gains/.test(document.getElementById('whs-chart-h')?.textContent||'') && !document.querySelector('.whs-spin')`));
    await evalJs(`document.querySelector('[data-res="gold"]').click()`);
    check('resource filter gold', await waitFor(`/Gold/.test(document.getElementById('whs-chart-h').textContent)`));
    await evalJs(`document.getElementById('whs-table').click()`);
    check('table view toggle', await waitFor(`!!document.querySelector('.whs-tbl')`));
    await evalJs(`document.getElementById('whs-table').click(); document.querySelector('[data-res="all"]').click(); document.querySelector('[data-range="7d"]').click()`);
    await waitFor(`!document.querySelector('.whs-spin') && !!document.querySelector('.whs-chart')`);
    check('tz toggle: UTC reloads', await (async () => { await evalJs(`document.querySelector('[data-tz="utc"]').click()`); return waitFor(`/UTC/.test(document.querySelector('.whs-cap')?.textContent||'') && !document.querySelector('.whs-spin')`); })());
    await evalJs(`document.querySelector('[data-tz="local"]').click()`); await waitFor(`!document.querySelector('.whs-spin')`);

    // every scope: select it, wait for it to render, expect no error card
    const renderFails = [];
    for (const s of allScopes) {
      await evalJs(`(()=>{const el=document.getElementById('whs-scope');el.value=${JSON.stringify(s)};el.dispatchEvent(new Event('change',{bubbles:true}));})()`);
      const ok = await waitFor(`!document.querySelector('.whs-spin') && document.querySelectorAll('.whs-tile').length===5 && !document.querySelector('.whs-error') && document.querySelector('.whs-scope-line')`, 15000);
      const lab = ok && await evalJs(`document.querySelector('.whs-scope-line strong').textContent`);
      if (!ok || !lab) renderFails.push(s);
    }
    check(`each of the ${allScopes.length} scopes renders in the browser`, renderFails.length === 0, renderFails.join(' '));
    check('no console errors / exceptions on the page', consoleErrors.length === 0, consoleErrors.join(' | '));

    // ---- desktop layout
    await evalJs(`(()=>{const el=document.getElementById('whs-scope');el.value='all';el.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await waitFor(`!document.querySelector('.whs-spin') && document.querySelectorAll('.whs-tile').length===5`);
    const lay = await evalJs(layout);
    check('desktop 1280: no horizontal overflow', lay.scrollW <= lay.vw + 1 && lay.over.length === 0, JSON.stringify(lay));

    // ---- phone 390: every card the same width as the others
    await phone(true);
    await send('Page.navigate', { url: B + '/stats' });
    await waitFor(`!!document.querySelector('.whs-chart') && !document.querySelector('.whs-spin')`);
    await sleep(600);
    for (const [name, steps] of [['1 day', ''], ['table view', `document.getElementById('whs-table').click()`], ['7 days', `document.getElementById('whs-table').click(); document.querySelector('[data-range="7d"]').click()`], ['custom picker open', `document.querySelector('[data-range="custom"]').click()`]]) {
      if (steps) { await evalJs(steps); await sleep(900); await waitFor(`!document.querySelector('.whs-spin')`); }
      const l = await evalJs(layout);
      check(`phone 390 (${name}): all ${l.cards} cards one width (${l.widths.join('/')}), nothing wider than the screen`, l.widths.length === 1 && l.widths[0] <= l.vw && l.scrollW <= l.vw + 1 && l.over.length === 0 && l.cards >= 8, JSON.stringify(l));
    }
    await evalJs(`document.querySelector('[data-rngact="cancel"]')?.click()`);
    if (process.env.SHOT) { const s = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); writeFileSync(process.env.SHOT, Buffer.from(s.result.data, 'base64')); }

    // ---- XSS: a hostile service answer (names, labels, items) is rendered as text
    await phone(false);
    const EVIL = '<img src=x onerror=window.__xss=1>"\'`</script><svg onload=window.__xss=2>';
    await send('Fetch.enable', { patterns: [{ urlPattern: '*/wh/api/stats/*', requestStage: 'Request' }] });
    cdp.onEvent(async (m) => {
      if (m.method !== 'Fetch.requestPaused') return;
      const url = m.params.request.url;
      const gv = { playerId: 1, name: EVIL, account: EVIL, gameAccount: 'ga-x', kingdom: 1, lastSeen: null };
      let body;
      if (/stats\/scopes/.test(url)) body = { agents: [1], gameAccounts: [{ key: 'ga-x', label: EVIL, provisional: false, accounts: [EVIL], governors: [gv], lastLogin: null }], governors: [gv], accounts: [EVIL], withoutGameAccount: [] };
      else {
        const z = { food: 5, wood: 6, stone: 7, gold: 8, gems: 9 };
        body = { scope: { kind: 'all', key: null, label: EVIL, governors: [gv] },
          stats: { from: '2026-11-30T00:00:00+00:00', to: '2026-12-01T00:00:00+00:00', tz: 'UTC', utcOffset: '+00:00', bucket: 'hour',
            buckets: [{ start: '2026-11-30T00:00:00+00:00', end: '2026-11-30T01:00:00+00:00', label: EVIL, gains: { [EVIL]: z, constructor: z, __proto__: z }, spent: z, counts: { [EVIL]: 1 } }],
            totals: { gains: { [EVIL]: z, constructor: z }, spent: z, counts: { marchesReturned: 'x"><b>', [EVIL]: 3 }, perGovernor: { [EVIL]: { ...z, total: 26 } }, itemsReceived: [{ id: 1, name: EVIL, count: 3 }, { id: '<i>', name: null, count: 'NaN' }] } },
          breakdown: { gameAccounts: [{ key: 'ga-x', label: EVIL, gains: z, total: 26, governors: 1 }, { key: 'ga-y', label: EVIL + '2', gains: z, total: 20, governors: 1 }], governors: [], combined: { key: 'c', label: EVIL, gains: z, total: 46, governors: 2 } } };
      }
      await send('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }], body: Buffer.from(JSON.stringify(body)).toString('base64') });
    });
    await asUser(A.jar);
    await send('Page.navigate', { url: B + '/stats' });
    check('XSS: hostile service data still renders', await waitFor(`document.querySelectorAll('.whs-tile').length === 5 && !document.querySelector('.whs-spin') && document.querySelector('.whs-scope-line')`));
    await sleep(500);
    const x = await evalJs(`({xss: window.__xss === undefined, injected: document.querySelectorAll('#whs-root img, #whs-root script, #whs-root iframe').length + [...document.querySelectorAll('#whs-root *')].filter((e) => [...e.attributes].some((a) => /^on/i.test(a.name))).length, text: document.getElementById('whs-root').textContent.includes('<img src=x onerror')})`);
    check('XSS: nothing executed, no element injected, the text is shown literally', x.xss && x.injected === 0 && x.text, JSON.stringify(x));
    await send('Fetch.disable');
    cdp.ws.close();
  }
}
try { edge?.kill(); } catch { /* ignore */ }

// ---------------------------------------------------------------- cleanup
if (origWh) setCfg({ warhorn_data: origWh }); else setCfg({ warhorn_data: { url: SVC, key: KEY } });
if (!process.env.KEEP) {
  sql("delete from users where username in ('stA','stB','stC')");
  sql('delete from agents where id in (1,2)');
}
console.log(`\nstats smoke: ${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
