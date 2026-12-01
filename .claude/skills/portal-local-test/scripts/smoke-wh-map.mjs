// Smoke test for the portal MAP page (/map, templates/map.php + public/assets/wh-map.js) against the LOCAL stack. Never the live site.
//   node .claude/skills/portal-local-test/scripts/smoke-wh-map.mjs      (SHOTS=C:/tmp/lab/phasec saves map_*.png; KEEP=1 keeps the seeded rows)
// Needs the data service with real data for agent 2 (header of smoke-wh-data.mjs; database warhorn_portal_test, :5091) and "warhorn_data" in the
// local config.json. Seeds ONLY members mapOwner (agent id 2 = "map-srv", emulator reporting config "Env F9 - F12") and mapOther (no agent); never
// touches agent 1 (the Recommendations tests) or config.json. "Data service down" is simulated in the browser (CDP Fetch -> 502), so the shared
// service / config stay as they are.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';

const B = process.env.B || 'http://127.0.0.1:8088';
const SVC = process.env.WH_DATA || 'http://127.0.0.1:5091';
const T = process.env.TEMP + '/portal-stack';
const CFG = T + '/cfg/config.json';
const KEY = JSON.parse(readFileSync(CFG, 'utf8')).warhorn_data?.key || '';
const AID = 2;
const sql = (q) => execFileSync(T + '/mariadb/bin/mariadb.exe', ['-h127.0.0.1', '-P3399', '-uroot', '-plocaltest', 'rokbot', '-N', '-B', '-e', q], { encoding: 'utf8' }).trim();
let pass = 0, fail = 0;
const check = (name, ok, detail) => { if (ok) pass++; else { fail++; console.log(`FAIL ${name}${detail !== undefined ? '  -> ' + String(detail).slice(0, 300) : ''}`); } };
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
  return { status: res.status, text, headers: res.headers, json: () => { try { return JSON.parse(text); } catch { return null; } } };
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
if (!h?.ok) { console.log(`The data service is not running at ${SVC} (see the header of smoke-wh-data.mjs).`); process.exit(2); }
const direct = async (p) => (await fetch(`${SVC}/api/${p}`, { headers: { 'X-Warhorn-Key': KEY } })).json();

// ---------------------------------------------------------------- seed
const admin = await login('admin', 'localadmin1');
check('admin login', admin.ok);
const cleanup = () => { sql("delete from users where username in ('mapOwner','mapOther')"); sql(`delete from agents where id = ${AID} and name = 'map-srv'`); };
cleanup();
if (sql(`select count(*) from agents where id = ${AID}`) !== '0') { console.log(`agent id ${AID} exists and is not ours - aborting`); process.exit(2); }
for (const [u, p] of [['mapOwner', 'memberpwM1'], ['mapOther', 'memberpwM2']]) {
  await http(admin.jar, 'POST', '/admin/members/save', { form: { _csrf: admin.jar.csrf, id: 0, username: u, display_name: `Map ${u}`, role: 'member', password: p } });
}
const uid = sql("select id from users where username='mapOwner'");
sql(`insert into agents (id, user_id, name, token_hash, created_at) values (${AID}, ${uid}, 'map-srv', '${createHash('sha256').update(randomBytes(16)).digest('hex')}', utc_timestamp())`);
const emuState = JSON.stringify({ emu: { name: 'LDPlayer', adb: '127.0.0.1:5557', running: true }, bot: { config: 'Env F9 - F12', state: 'stopped', character: null } });
sql(`insert into agent_emulators (agent_id, emu_key, state_json, updated_at) values (${AID}, 'ldp1', '${emuState.replace(/'/g, "''")}', utc_timestamp())`);
const owner = await login('mapOwner', 'memberpwM1'), other = await login('mapOther', 'memberpwM2');
check('members can log in', owner.ok && other.ok);

// ---------------------------------------------------------------- server side
const anon = new Jar();
const a0 = await http(anon, 'GET', '/map');
check('anonymous /map -> redirected to login', [302, 303].includes(a0.status), a0.status);
const pOwner = await http(owner.jar, 'GET', '/map');
check('owner /map 200, has the Map nav item, #whm-root, the wh-map assets', pOwner.status === 200 && /href="\/map"/.test(pOwner.text) && pOwner.text.includes('id="whm-root"') && pOwner.text.includes('/assets/wh-map.js') && pOwner.text.includes('/assets/wh-map.css'), pOwner.status);
check('page has no inline script / inline handlers (strict CSP)', !/<script(?![^>]*\bsrc=)[^>]*>/.test(pOwner.text) && !/\son[a-z]+\s*=\s*["']/i.test(pOwner.text));
const pOther = await http(other.jar, 'GET', '/map');
check('member without a bot server: friendly empty state, no map mount', pOther.status === 200 && /No bot server yet/.test(pOther.text) && !pOther.text.includes('id="whm-root"'));
const kOther = await http(other.jar, 'GET', '/wh/api/d/map/kingdoms');
check('member without agents: proxy answers 404 no_servers (no foreign kingdoms)', kOther.status === 404 && kOther.json()?.error === 'no_servers', kOther.status);
const kOwner = await http(owner.jar, 'GET', '/wh/api/d/map/kingdoms');
const dOwn = await direct('map/kingdoms?agents=' + AID), dFor = await direct('map/kingdoms?agents=1');
const govs = (j) => JSON.stringify((j?.kingdoms || []).flatMap((k) => (k.cities || []).map((c) => `${k.kingdom}:${c.governor}`)).sort());
check('owner kingdoms through the proxy = the data service scoped to agent 2 (own cities only)', kOwner.status === 200 && govs(kOwner.json()) === govs(dOwn) && govs(dOwn) !== '[]', govs(kOwner.json()).slice(0, 120));
const nodesApi = (await http(owner.jar, 'GET', '/wh/api/d/map/2217/nodes?types=gems,food,wood,stone,gold&includeGone=false&sinceHours=72')).json();
check('proxy nodes list answers', Array.isArray(nodesApi?.nodes) && nodesApi.nodes.length > 100, nodesApi?.nodes?.length);
const zb = await fetch(B + '/wh/api/d/map/2217/zones.bin', { headers: { Cookie: owner.jar.header } });
check('zones.bin through the proxy: 1 440 000 bytes, octet-stream', zb.status === 200 && (await zb.arrayBuffer()).byteLength === 1440000 && /octet-stream/.test(zb.headers.get('content-type') || ''), zb.status);

// ---------------------------------------------------------------- browser
const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
let edge = null;
async function cdpSession(port) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
  let id = 0; const pending = new Map(); const handlers = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } else if (m.method) handlers.forEach((fn) => fn(m)); };
  await new Promise((r) => { ws.onopen = r; });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const evalJs = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); return r.result?.result?.value; };
  return { send, evalJs, ws, onEvent: (fn) => handlers.push(fn) };
}
if (!EDGE) console.log('SKIP browser checks: msedge not found');
else {
  const port = 9900 + Math.floor(Math.random() * 90);
  edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'whmap-edge-'))}`, '--no-first-run', '--disable-gpu', '--timezone=Europe/Amsterdam', 'about:blank'], { stdio: 'ignore' });
  let cdp;
  for (let i = 0; i < 40; i++) { try { cdp = await cdpSession(port); break; } catch { await sleep(500); } }
  check('headless Edge started', !!cdp);
  if (cdp) {
    const { send, evalJs } = cdp;
    const errors = [], requested = [];
    let intercept502 = false;
    cdp.onEvent((m) => {
      if (m.method === 'Network.requestWillBeSent') requested.push(m.params.request.url);
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args?.map((a) => a.value || a.description).join(' '));
      if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon/.test(m.params.entry.url || '')) errors.push(m.params.entry.text + ' ' + (m.params.entry.url || ''));
      if (m.method === 'Fetch.requestPaused') {
        send('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 502, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
          body: Buffer.from(JSON.stringify({ error: 'unavailable', message: 'The Warhorn data service is not reachable right now, so this cannot be shown. It usually comes back by itself - try again in a minute.' })).toString('base64') });
      }
    });
    await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable'); await send('Network.enable');
    await send('Network.clearBrowserCookies');
    for (const [name, value] of Object.entries(owner.jar.c)) await send('Network.setCookie', { name, value, url: B, httpOnly: true });
    const waitFor = async (expr, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await evalJs(expr)) return true; await sleep(150); } return false; };
    const phone = (on) => Promise.all([send('Emulation.setDeviceMetricsOverride', on ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: true } : { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false }), send('Emulation.setTouchEmulationEnabled', { enabled: on })]);
    const open = async () => { await send('Page.navigate', { url: `${B}/map` }); await sleep(500); };
    const shot = async (name) => { if (!process.env.SHOTS) return; mkdirSync(process.env.SHOTS, { recursive: true }); const s = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); writeFileSync(join(process.env.SHOTS, name), Buffer.from(s.result.data, 'base64')); };
    const click = (sel) => evalJs(`document.querySelector(${JSON.stringify(sel)}).click()`);
    const ink = () => evalJs(`(()=>{const c=document.getElementById('whm-canvas'),g=c.getContext('2d'),d=g.getImageData(0,0,c.width,c.height).data;let n=0;for(let i=0;i<d.length;i+=16){n+=Math.abs(d[i]-10)+Math.abs(d[i+1]-18)+Math.abs(d[i+2]-36)}return Math.round(n/1000)})()`);
    const mouse = async (type, x, y) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, buttons: type === 'mouseReleased' ? 0 : 1 });

    // ---- desktop
    await phone(false);
    await send('Page.navigate', { url: `${B}/` }); await sleep(300);
    await evalJs(`localStorage.removeItem('portal.whmap.prefs')`);
    await open();
    check('map boots: kingdoms + nodes loaded, no loading placeholder', await waitFor(`window.WhMap && WhMap.ui.nodes.length > 0 && !WhMap.ui.loading`), await evalJs(`document.getElementById('whm-root').innerText.slice(0,200)`));
    const apiNodes = await evalJs(`fetch('/wh/api/d/map/2217/nodes?types=gems,food,wood,stone,gold&includeGone=false&sinceHours=72').then(r=>r.json()).then(j=>j.nodes.length)`);
    check('node count on the page = the API node count', (await evalJs(`WhMap.ui.nodes.length`)) === apiNodes && (await evalJs(`document.getElementById('whm-nodecount').textContent`)) === String(apiNodes), apiNodes);
    check('kingdom picker lists the viewer\'s kingdom (2217) selected', await evalJs(`(()=>{const s=document.getElementById('whm-k');return s && s.value==='2217' && [...s.options].every(o=>/^Kingdom \\d+/.test(o.textContent))})()`));
    check('only the viewer\'s cities (agent 2) are in the page data', await evalJs(`JSON.stringify(WhMap.ui.kingdoms.flatMap(k=>k.cities.map(c=>k.kingdom+':'+c.governor)).sort())`) === JSON.stringify([...JSON.parse(govs(dOwn))]));
    check('zones.bin + static geometry loaded (zones canvas, zone labels data)', await waitFor(`!!WhMap.ui.zones && !!WhMap.ui.statics && WhMap.ui.statics.zones.length > 5`));
    await sleep(300);
    const inkZones = await ink();
    await click('[data-layer=zones]');
    await sleep(250);
    const inkNoZones = await ink();
    check('zones are drawn: switching the Zones layer off lowers the painted colour mass', inkZones > inkNoZones * 1.15 && inkZones > 500, `${inkZones} -> ${inkNoZones}`);
    await click('[data-layer=zones]'); await sleep(200);
    check('layer toggles: aria-pressed flips and is stored', (await evalJs(`document.querySelector('[data-layer=zones]').getAttribute('aria-pressed')`)) === 'true' && await evalJs(`JSON.parse(localStorage.getItem('portal.whmap.prefs')).layers.zones === true`));
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: '0' }).catch(() => {});

    // gem list -> pins + centres; then a REAL mouse click on the canvas opens details
    check('side panel lists free gems nearest first (buttons)', await evalJs(`document.querySelectorAll('.whm-gem').length > 0 && +document.getElementById('whm-freegems').textContent === WhMap.ui.nodes.filter(n=>n.type==='gems'&&n.state==='free').length`));
    const nid = await evalJs(`WhMap.ui.nodes.find(n=>n.type==='gems'&&n.state==='free').id`);
    await click('.whm-gem');
    await sleep(500);
    const firstGemId = await evalJs(`WhMap.ui.pin && WhMap.ui.pin.obj.id`);
    check('gem list click pins that gem and zooms in', !!firstGemId && (await evalJs(`WhMap.view.scale`)) >= 8 && !(await evalJs(`document.getElementById('whm-tip').hidden`)));
    await evalJs(`document.getElementById('whm-canvas').focus()`);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(200);
    check('Escape clears the selection', await evalJs(`document.getElementById('whm-tip').hidden`));
    const pos = await evalJs(`(()=>{const n=WhMap.ui.nodes.find(x=>x.id===${firstGemId});const c=document.getElementById('whm-canvas');c.scrollIntoView({block:'center'});const r=c.getBoundingClientRect();const [px,py]=WhMap.screenOf(n.x,n.y);return {x:r.left+px,y:r.top+py}})()`);
    await sleep(200);
    const pos2 = await evalJs(`(()=>{const n=WhMap.ui.nodes.find(x=>x.id===${firstGemId});const c=document.getElementById('whm-canvas');const r=c.getBoundingClientRect();const [px,py]=WhMap.screenOf(n.x,n.y);return {x:r.left+px,y:r.top+py}})()`);
    requested.length = 0;
    await mouse('mouseMoved', pos2.x, pos2.y); await mouse('mousePressed', pos2.x, pos2.y); await mouse('mouseReleased', pos2.x, pos2.y);
    await sleep(700);
    const tipTxt = await evalJs(`document.getElementById('whm-tip').innerText`);
    check('a click on a node (real mouse) opens the details: type, level, state, position', !(await evalJs(`document.getElementById('whm-tip').hidden`)) && /Gems . level \d+/.test(tipTxt) && /State:/.test(tipTxt) && /zone/.test(tipTxt), tipTxt);
    check('the single-node endpoint (map/<k>/nodes/<id>) was asked for the details', requested.some((u) => u.includes(`/wh/api/d/map/2217/nodes/${firstGemId}`)), requested.filter((u) => u.includes('/nodes/')).join(' '));
    check('coordinate readout shows X/Y and a zone', /X \d+\s+Y \d+/.test(await evalJs(`document.getElementById('whm-coord').textContent`)));
    check('details carry a close button; it clears the pin', await evalJs(`!!document.querySelector('[data-tipclose]')`) && (await mouse('mouseMoved', 3, 3), await click('[data-tipclose]'), await sleep(200), await evalJs(`document.getElementById('whm-tip').hidden`)));
    await shot('map_desktop_detail.png');

    // filters
    await click('.whm-zoom [data-zoom=fit]'); await sleep(300);
    const hitsAll = await evalJs(`WhMap.hitCount()`);
    await click('[data-type=gems]'); await click('[data-type=food]'); await sleep(250);
    const hitsLess = await evalJs(`WhMap.hitCount()`);
    check('node-type filters: switching Gems + Food off drops the clickable nodes; state is stored', hitsLess < hitsAll && (await evalJs(`WhMap.prefs.types.gems===false && JSON.parse(localStorage.getItem('portal.whmap.prefs')).types.food===false`)), `${hitsAll} -> ${hitsLess}`);
    await click('[data-type=gems]'); await click('[data-type=food]'); await sleep(200);
    await click('[data-gemf=free]'); await sleep(200);
    check('gem filter: Free off hides the free gems', (await evalJs(`WhMap.hitCount()`)) < hitsAll);
    await click('[data-gemf=free]'); await sleep(200);
    requested.length = 0;
    await click('[data-gone]');
    check('"Gone" toggle re-asks the nodes with includeGone=true', await waitFor(`WhMap.ui.nodes.some(n=>n.state==='gone')`, 8000) && requested.some((u) => /includeGone=true/.test(u)), requested.filter((u) => u.includes('/nodes?')).join(' '));
    await click('[data-gone]'); await sleep(600);
    requested.length = 0;
    await click('[data-cityfilter=all]');
    check('city filter "All cities" loads /cities and draws other players', await waitFor(`WhMap.ui.pcities.length > 0`, 8000) && requested.some((u) => u.includes('/map/2217/cities')) && (await evalJs(`WhMap.hitCount()`)) > hitsAll, await evalJs(`WhMap.ui.pcities.length`));
    await click('[data-cityfilter=alliance]'); await sleep(300);
    check('city filter "Alliance" shows the alliance chip', await evalJs(`/Alliance|No alliance/.test(document.querySelector('.whm-controls').innerText)`));
    await click('[data-cityfilter=mine]');
    requested.length = 0;
    await click('[data-layer=coverage]');
    check('Coverage layer asks /coverage and stays error-free', await waitFor(`true`) && (await sleep(900), requested.some((u) => u.includes('/map/2217/coverage'))));
    await click('[data-layer=coverage]');
    const inkBefore = await ink();
    await click('[data-layer=heat]');
    check('gem heatmap: history loaded, heat canvas built, canvas gains painted pixels', await waitFor(`WhMap.ui.history.length > 0 && !!WhMap.ui.heat`, 8000) && (await sleep(300), await ink()) > inkBefore, `${inkBefore} -> ${await ink()}`);
    check('heatmap window selector (7/14/30 d) appears and re-asks gem-history', await (async () => { requested.length = 0; await click('[data-heatdays="7"]'); await sleep(900); return requested.some((u) => /gem-history\?.*days=7/.test(u)); })());
    check('every request goes to the portal itself (no external tiles / hosts)', requested.every((u) => u.startsWith(B) || u.startsWith('data:')), requested.filter((u) => !u.startsWith(B)).join(' '));
    await shot('map_desktop_heat.png');
    await click('[data-layer=heat]'); await click('[data-cityfilter=mine]'); await sleep(300);
    await click('.whm-zoom [data-zoom=fit]'); await sleep(400);
    await evalJs(`window.scrollTo(0,0)`);
    await shot('map_desktop.png');

    // ---- phone
    await phone(true);
    await evalJs(`localStorage.removeItem('portal.whmap.prefs')`);
    await open();
    await waitFor(`window.WhMap && WhMap.ui.nodes.length > 0`);
    await sleep(600);
    const lay = await evalJs(`(()=>{const vw=document.documentElement.clientWidth;const c=document.getElementById('whm-canvas').getBoundingClientRect();const over=[...document.querySelectorAll('.whm *')].filter(e=>e.getBoundingClientRect().right>vw+1&&!e.closest('.whm-gems')).map(e=>e.tagName+'.'+e.className).slice(0,5);return {vw,scrollW:document.documentElement.scrollWidth,canvasW:Math.round(c.width),canvasH:Math.round(c.height),over}})()`);
    check('phone 390 px: no horizontal page overflow, nothing sticks out', lay.scrollW <= lay.vw && lay.over.length === 0, JSON.stringify(lay));
    check('phone: the map fits the content width and is a usable size', lay.canvasW <= lay.vw && lay.canvasW >= 280 && lay.canvasH >= 300, JSON.stringify(lay));
    await shot('map_phone.png');
    // pinch with two touches
    const c0 = await evalJs(`(()=>{document.getElementById('whm-canvas').scrollIntoView({block:'center'});const r=document.getElementById('whm-canvas').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,s:WhMap.view.scale}})()`);
    await sleep(200);
    const c1 = await evalJs(`(()=>{const r=document.getElementById('whm-canvas').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,s:WhMap.view.scale}})()`);
    const tp = (type, pts) => send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], i) => ({ x, y, id: i + 1 })) });
    await tp('touchStart', [[c1.x - 30, c1.y], [c1.x + 30, c1.y]]);
    for (let i = 1; i <= 8; i++) { await tp('touchMove', [[c1.x - 30 - i * 8, c1.y], [c1.x + 30 + i * 8, c1.y]]); await sleep(30); }
    await tp('touchEnd', []);
    await sleep(300);
    const s2 = await evalJs(`WhMap.view.scale`);
    check('phone: two-finger pinch zooms the map in', s2 > c1.s * 1.5, `${c1.s} -> ${s2}`);
    // one-finger drag pans
    const cx0 = await evalJs(`WhMap.view.cx`);
    await tp('touchStart', [[c1.x, c1.y]]);
    for (let i = 1; i <= 6; i++) { await tp('touchMove', [[c1.x - i * 15, c1.y]]); await sleep(30); }
    await tp('touchEnd', []);
    await sleep(300);
    check('phone: one-finger drag pans the map', Math.abs((await evalJs(`WhMap.view.cx`)) - cx0) > 1, `${cx0} -> ${await evalJs(`WhMap.view.cx`)}`);
    // tap a gem from the list -> details inside the map, within the viewport width
    await click('.whm-gem'); await sleep(500);
    const tip = await evalJs(`(()=>{const t=document.getElementById('whm-tip');const r=t.getBoundingClientRect();return {hidden:t.hidden,l:r.left,r:r.right,vw:document.documentElement.clientWidth}})()`);
    check('phone: node details visible and inside the screen', !tip.hidden && tip.l >= 0 && tip.r <= tip.vw, JSON.stringify(tip));
    await shot('map_phone_detail.png');
    const lay2 = await evalJs(`document.documentElement.scrollWidth <= document.documentElement.clientWidth`);
    check('phone: still no overflow with details open', lay2);

    // ---- data service down: friendly message (simulated in the browser)
    await phone(false);
    await send('Fetch.enable', { patterns: [{ urlPattern: '*/wh/api/d/map/*' }] });
    await open();
    check('data service down: friendly message, no raw error, page still renders', await waitFor(`!!document.querySelector('.whm-note.err') && /not reachable/.test(document.querySelector('.whm-note.err').textContent)`, 10000), await evalJs(`document.getElementById('whm-root').innerText.slice(0,200)`));
    await shot('map_down.png');
    await send('Fetch.disable');

    const realErrors = errors.filter((e) => !/502/.test(e));
    check('no console errors / exceptions (besides the deliberate 502 of the service-down step)', realErrors.length === 0, realErrors.join(' | '));
    cdp.ws.close();
  }
  edge?.kill();
}

if (!process.env.KEEP) cleanup();
console.log(`\nwh map smoke: ${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
