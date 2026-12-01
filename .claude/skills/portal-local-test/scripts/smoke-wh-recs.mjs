// Smoke test for the Warhorn bot page "Recommendations" tab + META guide (wh-recs.js / wh-meta.js) against the LOCAL stack. Never the live site.
//   node .claude/skills/portal-local-test/scripts/smoke-wh-recs.mjs   (SHOTS=<dir> saves desktop + iPhone screenshots recs_*.png, KEEP=1 keeps the seed)
// Needs the shared data service with an import of real data for agent 1 (header of smoke-wh-data.mjs; config.json "warhorn_data" set).
// Seeds members recOwner / recOther + agent id 1 ("rec-srv", owner recOwner) with emulators ldp1 = "Envillion F3 - F8", ldp2 = "Envillion F2".
// Checks: the proxy for owner / foreign / anonymous, the tab in the browser (sections, character switch, march card, days selector, issue filter,
// gem count, META sub-view: pairings, tree, commander overlay, node detail, resource switch), the friendly message when the data service is
// unreachable (simulated in the browser with a Fetch.fulfillRequest 502 - the shared service / config are NOT touched), phone 390 px, console.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';

const B = process.env.B || 'http://127.0.0.1:8088';
const SVC = process.env.WH_DATA || 'http://127.0.0.1:5091';
const T = process.env.TEMP + '/portal-stack';
const sql = (q) => execFileSync(T + '/mariadb/bin/mariadb.exe', ['-h127.0.0.1', '-P3399', '-uroot', '-plocaltest', 'rokbot', '-N', '-B', '-e', q], { encoding: 'utf8' }).trim();
let pass = 0, fail = 0;
const check = (name, ok, detail) => { if (process.env.VERBOSE) console.log((ok ? "ok   " : "FAIL ") + name); if (ok) pass++; else { fail++; console.log(`FAIL ${name}${detail !== undefined ? '  -> ' + String(detail).slice(0, 300) : ''}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Jar {
  c = {};
  take(res) { for (const s of res.headers.getSetCookie?.() || []) { const [kv] = s.split(';'); const i = kv.indexOf('='); this.c[kv.slice(0, i)] = kv.slice(i + 1); } }
  get header() { return Object.entries(this.c).map(([k, v]) => `${k}=${v}`).join('; '); }
}
async function http(jar, method, path, { form } = {}) {
  const h = { Cookie: jar.header };
  let body;
  if (form) { body = new URLSearchParams(form).toString(); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(B + path, { method, headers: h, body, redirect: 'manual' });
  jar.take(res);
  const text = await res.text();
  return { status: res.status, text, json: () => { try { return JSON.parse(text); } catch { return null; } } };
}
const csrfOf = (html) => /name="csrf" content="([^"]+)"/.exec(html)?.[1];
async function login(user, pw) {
  const jar = new Jar();
  const r0 = await http(jar, 'GET', '/login');
  const r = await http(jar, 'POST', '/login', { form: { _csrf: csrfOf(r0.text), username: user, password: pw } });
  jar.csrf = csrfOf((await http(jar, 'GET', '/account')).text);
  return { jar, ok: r.status === 303 || r.status === 302 };
}

let h;
try { h = await (await fetch(SVC + '/health')).json(); } catch { /* down */ }
if (!h?.ok) { console.log(`The data service is not running at ${SVC} (see the header of this file).`); process.exit(2); }

// ---------------------------------------------------------------- seed (only OUR rows: members rec*, agent id 1)
const admin = await login('admin', 'localadmin1');
check('admin login', admin.ok);
sql("delete from users where username in ('recOwner','recOther')");
sql('delete from agents where id = 1');
for (const [u, p] of [['recOwner', 'memberpwO1'], ['recOther', 'memberpwF1']]) {
  await http(admin.jar, 'POST', '/admin/members/save', { form: { _csrf: admin.jar.csrf, id: 0, username: u, display_name: `Rec ${u}`, role: 'member', password: p } });
}
const ownerId = sql("select id from users where username='recOwner'");
sql(`insert into agents (id, user_id, name, token_hash, created_at, last_seen) values (1, ${ownerId}, 'rec-srv', '${createHash('sha256').update(randomBytes(16)).digest('hex')}', utc_timestamp(), utc_timestamp())`);
const emuState = (cfgName, ch) => JSON.stringify({ emu: { name: 'LDPlayer', adb: '127.0.0.1:5557', running: true }, bot: { config: cfgName, state: 'stopped', character: ch } });
for (const [emu, c, ch] of [['ldp1', 'Envillion F3 - F8', 'Envillion F3'], ['ldp2', 'Envillion F2', 'Envillion F2']]) {
  sql(`insert into agent_emulators (agent_id, emu_key, state_json, updated_at) values (1, '${emu}', '${emuState(c, ch).replace(/'/g, "''")}', utc_timestamp())`);
}
const owner = await login('recOwner', 'memberpwO1'), foreign = await login('recOther', 'memberpwF1');
check('members can log in', owner.ok && foreign.ok);
const F3 = encodeURIComponent('Envillion F3 - F8');
const BASE = '/warhorn/1/ldp1';
const D = (p) => `/wh/api/bot/1/ldp1/d/${p}`;

// ---------------------------------------------------------------- HTTP: page + proxy
const page = await http(owner.jar, 'GET', BASE);
check('owner: bot page 200 with the Recommendations tab, panel and scripts', page.status === 200 && /data-wh-tab="recs"/.test(page.text) && /id="wh-recs"/.test(page.text) && /wh-recs\.js/.test(page.text) && /wh-meta\.js/.test(page.text) && /wh-recs\.css/.test(page.text), page.status);
const rec = await http(owner.jar, 'GET', D(`accounts/${F3}/recommendations?days=7`));
const recJ = rec.json();
check('owner: recommendations 200 with characters, round and issues', rec.status === 200 && Array.isArray(recJ?.governors) && recJ.governors.length >= 5 && !!recJ.round && Array.isArray(recJ.issues), `${rec.status} ${rec.text.slice(0, 100)}`);
const meta = await http(owner.jar, 'GET', D(`accounts/${F3}/meta`));
check('owner: account META 200 with guide + tree', meta.status === 200 && !!meta.json()?.guide && meta.json()?.tree?.nodes?.length >= 10, meta.status);
check('owner: advisor/meta 200', (await http(owner.jar, 'GET', D('advisor/meta'))).status === 200);
check('owner: governor recommendations 200', (await http(owner.jar, 'GET', D('governors/Envillion%20F3/recommendations'))).status === 200);
check('owner: days is validated (days=x -> 400)', (await http(owner.jar, 'GET', D(`accounts/${F3}/recommendations?days=x`))).status === 400);
const anon = new Jar();
check('anonymous: proxy 401', (await http(anon, 'GET', D(`accounts/${F3}/recommendations`))).status === 401);
const fp = await http(foreign.jar, 'GET', BASE);
check('foreign member: the bot page is refused (403/404)', fp.status === 403 || fp.status === 404, fp.status);
const fr = await http(foreign.jar, 'GET', D(`accounts/${F3}/recommendations`));
check('foreign member: recommendations on the owner\'s bot refused (403/404), no data leaked', (fr.status === 403 || fr.status === 404) && !/governors/.test(fr.text), fr.status);
const fm = await http(foreign.jar, 'GET', D(`accounts/${F3}/meta`));
check('foreign member: META on the owner\'s bot refused (403/404)', fm.status === 403 || fm.status === 404, fm.status);
const fa = await http(foreign.jar, 'GET', `/wh/api/d/accounts/${F3}/recommendations`);
check('foreign member: the general proxy 404 (account not theirs)', fa.status === 404, fa.status);

// ---------------------------------------------------------------- browser
const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
let edge = null;
async function cdpSession(port) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
  let id = 0; const pending = new Map(); const handlers = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } else if (m.method) handlers.forEach((hh) => hh(m)); };
  await new Promise((r) => { ws.onopen = r; });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const evalJs = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); return r.result?.result?.value; };
  return { send, evalJs, ws, onEvent: (fn) => handlers.push(fn) };
}
if (!EDGE) console.log('SKIP browser checks: msedge not found');
else {
  const port = 9900 + Math.floor(Math.random() * 90);
  edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'whrec-edge-'))}`, '--no-first-run', '--disable-gpu', '--timezone=Europe/Amsterdam', 'about:blank'], { stdio: 'ignore' });
  let cdp;
  for (let i = 0; i < 40; i++) { try { cdp = await cdpSession(port); break; } catch { await sleep(500); } }
  check('headless Edge started', !!cdp);
  if (cdp) {
    const { send, evalJs } = cdp;
    const errors = [];
    let fake502 = false;
    cdp.onEvent((m) => {
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args?.map((a) => a.value || a.description).join(' '));
      if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon/.test(m.params.entry.url || '') && !(fake502 && /\/wh\/api\//.test(m.params.entry.url || ''))) errors.push(m.params.entry.text + ' ' + (m.params.entry.url || ''));
      if (m.method === 'Fetch.requestPaused') {
        send('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 502, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
          body: Buffer.from(JSON.stringify({ error: 'unavailable', message: 'Warhorn data is not reachable right now.' })).toString('base64') });
      }
    });
    await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
    await send('Network.enable'); await send('Network.clearBrowserCookies');
    for (const [name, value] of Object.entries(owner.jar.c)) await send('Network.setCookie', { name, value, url: B, httpOnly: true });
    const waitFor = async (expr, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await evalJs(expr)) return true; await sleep(150); } return false; };
    const phone = (on) => send('Emulation.setDeviceMetricsOverride', on ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: true } : { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
    const open = async (hash = 'recs') => { await send('Page.navigate', { url: 'about:blank' }); await sleep(200); await send('Page.navigate', { url: B + BASE + '#' + hash }); await sleep(800); };
    const shot = async (name) => { if (!process.env.SHOTS) return; mkdirSync(process.env.SHOTS, { recursive: true }); const hgt = await evalJs('document.documentElement.scrollHeight'); const wid = await evalJs('document.documentElement.clientWidth'); const s = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: wid, height: Math.min(hgt, wid < 600 ? 4000 : 6000), scale: wid < 600 ? 1.5 : 1 } }); writeFileSync(join(process.env.SHOTS, name), Buffer.from(s.result.data, 'base64')); };
    const q = (s) => `document.querySelector(${JSON.stringify(s)})`;
    const titles = `[...document.querySelectorAll('#wh-recs .card-title')].map(e=>e.textContent.trim())`;
    const overflow = `(()=>{const vw=document.documentElement.clientWidth; const over=[...document.querySelectorAll('#wh-recs *')].filter(e=>{const r=e.getBoundingClientRect(); if(!r.width) return false; if(e.closest('.tbl-wrap, .mt-scroll')) return false; return r.right>vw+1;}).slice(0,5).map(e=>e.className||e.tagName); return {vw, scrollW: document.documentElement.scrollWidth, over}})()`;

    // ---- desktop: Recommendations
    await phone(false); await open('recs');
    check('tab opens from the URL hash and the data loads (round banner shown)', await waitFor(`!!${q('#h-adv-round')}`));
    check('Recommendations tab is the selected one, the others hidden', await evalJs(`${q('[data-wh-tab=recs]')}.getAttribute('aria-selected')==='true' && ${q('[data-wh-panel=overview]')}.hidden && !${q('[data-wh-panel=recs]')}.hidden`));
    const t1 = await evalJs(titles);
    for (const want of ['Round length', 'Conclusions', 'Issues', 'March conclusions', 'Action plan', 'Commanders', 'Gem farming marches', 'Gear plan', 'Sculptures', 'Talents', 'Crafting']) {
      check(`section present: ${want}`, t1.includes(want), t1.join(' | '));
    }
    check('critical path + round stats + per-march bars', await evalJs(`/Critical path/.test(${q('#h-adv-round')}.closest('section').textContent) && document.querySelectorAll('.whr-bar').length >= 5 && document.querySelectorAll('.whr-stat').length >= 3`));
    const chars = await evalJs(`[...document.querySelectorAll('.whr-strip [role=tab]')].map(b=>b.dataset.gov)`);
    check('character picker lists the account\'s characters (6)', chars.length >= 5, JSON.stringify(chars));
    check('default character = the one logged in on the bot (Envillion F3), marked "logged in"', await evalJs(`${q('.whr-strip [aria-selected=true]')}?.dataset.gov==='Envillion F3' && /logged in/.test(${q('.whr-strip [aria-selected=true]')}.textContent)`));
    check('march conclusion cards (cards + preset labels)', await evalJs(`document.querySelectorAll('.whr-march').length>=2 && /preset/.test(${q('.whr-march')}.textContent)`));
    const sum0 = await evalJs(`${q('.whr-sum-line')}.textContent`);
    const other = chars.find((c) => c !== 'Envillion F3');
    await evalJs(`${q(`.whr-strip [data-gov="${other}"]`)}.click()`);
    check('character switch: selected tab + panel label change without a reload', await waitFor(`${q('.whr-strip [aria-selected=true]')}?.dataset.gov===${JSON.stringify(other)} && ${q('.whr-char')}.getAttribute('aria-label')===${JSON.stringify(other)}`));
    check('character switch: the summary line follows the character', (await evalJs(`${q('.whr-sum-line')}.textContent`)) !== sum0);
    await evalJs(`${q('.whr-strip [data-gov="Envillion F3"]')}.click()`);
    await evalJs(`${q('.am-head')}.click()`);
    check('click a march card: expanded body with breakdown', await waitFor(`${q('.am-head')}.getAttribute('aria-expanded')==='true' && !!${q('.am-body')} && /Gather/.test(${q('.am-body')}.textContent)`));
    await evalJs(`${q('[data-ifilter=char]')}.click()`);
    check('issue filter "Selected" toggles', await evalJs(`${q('[data-ifilter=char]')}.getAttribute('aria-pressed')==='true'`));
    await evalJs(`${q('[data-gemn="5"]')}.click()`);
    check('gem count 5 marches selected', await evalJs(`${q('[data-gemn="5"]')}.getAttribute('aria-pressed')==='true' && /with 5 marches/.test(${q('#h-adv-gems')}.closest('section').textContent)`));
    check('game art not hot-linked: no <img> in the tab, hexagon fallbacks used', await evalJs(`document.querySelectorAll('#wh-recs img').length===0 && document.querySelectorAll('#wh-recs .cmd-av').length>5`));
    await evalJs(`performance.clearResourceTimings()`);
    await evalJs(`${q('[data-days="14"]')}.click()`);
    check('days selector: 14d pressed and the data is re-fetched with days=14', await waitFor(`${q('[data-days="14"]')}?.getAttribute('aria-pressed')==='true' && performance.getEntriesByType('resource').some(e=>/recommendations\\?days=14/.test(e.name)) && !document.querySelector('.whr-main.is-loading') && !!${q('#h-adv-round')}`));
    check('days selector: the character and the opened card survive the reload', await evalJs(`${q('.whr-strip [aria-selected=true]')}?.dataset.gov==='Envillion F3' && ${q('.am-head')}.getAttribute('aria-expanded')==='true'`));
    await shot('recs_desktop.png');

    // ---- desktop: META
    await evalJs(`${q('[data-sub=meta]')}.click()`);
    check('META sub-view loads: principles, pairings, tree, gear, progression, gem sets', await waitFor(`!!${q('#h-meta-tree')}`) && await evalJs(`(()=>{const t=${titles}; return ['Principles','Best pairings','Gear','Progression','Gem farming marches'].every(x=>t.includes(x)) && t.some(x=>/Gathering talent tree/.test(x))})()`), await evalJs(titles));
    check('META: talent tree has its nodes inside its own scroll wrapper, pairings show tiers', await evalJs(`document.querySelectorAll('.mt-node').length>=10 && !!${q('.mt-node')}.closest('.mt-scroll') && document.querySelectorAll('.whr-tier').length>=1`));
    await evalJs(`${q('[data-mres=stone]')}.click()`);
    check('META: resource switch to Stone re-renders the build ("Stone build")', await evalJs(`/Stone build/.test(${q('#h-meta-tree')}.textContent) && ${q('[data-mres=stone]')}.getAttribute('aria-pressed')==='true'`));
    await evalJs(`${q('.mt-node')}.click()`);
    check('META: node click opens the detail panel, Close hides it', await waitFor(`!!${q('.mt-detail')}`) && (await evalJs(`${q('[data-node-clear]')}.click(), true`)) && await waitFor(`!${q('.mt-detail')}`));
    const opts = await evalJs(`[...document.querySelectorAll('#mt-cmd option')].map(o=>o.value).filter(Boolean)`);
    if (opts.length) {
      await evalJs(`(()=>{const s=${q('#mt-cmd')}; s.value=${JSON.stringify(opts[0])}; s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
      check('META: commander overlay shows points / unspent / next step', await waitFor(`!!${q('.mt-over')} && /Unspent/.test(${q('.mt-over')}.textContent)`));
    } else check('META: commander overlay picker has commanders', false, 'no options');
    await shot('recs_meta_desktop.png');
    await evalJs(`${q('[data-sub=rec]')}.click()`);
    check('back to Recommendations keeps the loaded data (no skeleton)', await waitFor(`!!${q('#h-adv-round')}`));

    // ---- data service unreachable (simulated for this tab only): friendly message, Retry works
    fake502 = true;
    await send('Fetch.enable', { patterns: [{ urlPattern: '*/wh/api/bot/*', requestStage: 'Request' }] });
    await open('recs');
    const errTxt = async () => evalJs(`document.querySelector('#wh-recs .whr-empty')?.textContent||''`);
    check('service unreachable: "Could not load the advisor" + the friendly text + Retry, no raw status / url', await waitFor(`/Could not load the advisor/.test(document.querySelector('#wh-recs')?.textContent||'')`) && /not reachable/.test(await errTxt()) && !/502|127\.0\.0\.1|Exception|undefined/.test(await errTxt()) && (await evalJs('!!document.querySelector("#wh-recs [data-reload]")')), await errTxt());
    await evalJs(`${q('[data-sub=meta]')}.click()`);
    check('service unreachable: META shows the friendly message too', await waitFor(`/Could not load the META guide/.test(document.querySelector('#wh-recs')?.textContent||'')`));
    await send('Fetch.disable'); fake502 = false;
    await evalJs(`${q('#wh-recs [data-reload]')}.click()`);
    check('Retry recovers once the service is back (META)', await waitFor(`!!${q('#h-meta-tree')}`));
    await evalJs(`${q('[data-sub=rec]')}.click()`);
    await sleep(300);

    // ---- phone
    await phone(true); await open('recs');
    check('phone: tab loads', await waitFor(`!!${q('#h-adv-round')}`));
    await evalJs(`${q('.am-head')}.click()`); await sleep(300);
    let lay = await evalJs(overflow);
    check('phone 390 px: Recommendations has no horizontal page overflow', lay.scrollW <= lay.vw && lay.over.length === 0, JSON.stringify(lay));
    check('phone: the commanders table scrolls inside its own wrapper', await evalJs(`(()=>{const w=${q('.tbl-wrap')}; return !!w && w.scrollWidth>=w.clientWidth && w.getBoundingClientRect().right<=document.documentElement.clientWidth+1})()`));
    await shot('recs_iphone.png');
    await evalJs(`${q('[data-sub=meta]')}.click()`);
    await waitFor(`!!${q('#h-meta-tree')}`); await sleep(300);
    lay = await evalJs(overflow);
    check('phone 390 px: META guide has no horizontal page overflow (tree scrolls in its wrapper)', lay.scrollW <= lay.vw && lay.over.length === 0, JSON.stringify(lay));
    check('phone: the talent tree wrapper scrolls horizontally', await evalJs(`(()=>{const w=${q('.mt-scroll')}; return w.scrollWidth>w.clientWidth})()`));
    await shot('recs_meta_iphone.png');
    check('no console errors / exceptions', errors.length === 0, errors.join(' | '));
    cdp.ws.close();
  }
  edge?.kill();
}

if (!process.env.KEEP) { sql("delete from users where username in ('recOwner','recOther')"); sql('delete from agents where id = 1'); }
console.log(`\nwh recs smoke: ${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
