// Smoke test for the Warhorn bot page ACTIONS: "Run city tasks" (task picker) and "Detect characters" (LOCAL stack only).
//   node .claude/skills/portal-local-test/scripts/smoke-wh-actions.mjs   (SHOTS=<dir> saves desktop + phone screenshots, KEEP=1 keeps the seeded data)
// Seeds members actOwner / actForeign + one fake bot server (agent) of actOwner with one emulator. Checks the queued command rows (args), the
// refusals (non-owner, unknown task, empty list, busy / stopping bot), the button states in the browser, the detection poll (a new scan result
// shows without a reload), the phone layout (390 px) and the console. Browser checks via headless Edge (CDP).
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const B = process.env.B || 'http://127.0.0.1:8088';
const T = process.env.TEMP + '/portal-stack';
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

// ---------------------------------------------------------------- members + fake bot server
const admin = await login('admin', 'localadmin1');
check('admin login', admin.ok);
sql("delete from users where username in ('actOwner','actForeign')");
sql("delete from agents where name = 'acts-srv'");
for (const [u, p] of [['actOwner', 'memberpwO1'], ['actForeign', 'memberpwF1']]) {
  await http(admin.jar, 'POST', '/admin/members/save', { form: { _csrf: admin.jar.csrf, id: 0, username: u, display_name: `Act ${u}`, role: 'member', password: p } });
}
const ownerId = sql("select id from users where username='actOwner'");
const TOKEN = 'rba_' + 'A'.repeat(43);
sql(`insert into agents (user_id, name, token_hash, created_at) values (${ownerId}, 'acts-srv', '${createHash('sha256').update(TOKEN).digest('hex')}', utc_timestamp())`);
const AID = sql("select id from agents where name='acts-srv'");
const owner = await login('actOwner', 'memberpwO1'), foreign = await login('actForeign', 'memberpwF1');
check('members can log in', owner.ok && foreign.ok);
const BASE = `/warhorn/${AID}/leidian1`;

const now = new Date();
const iso = (ms = 0) => new Date(now.getTime() + ms).toISOString().replace(/\.\d+Z$/, 'Z');
const settings = () => ({
  num_marches: 3, resend_delay_min: 5, resend_delay_max: 15, farming_mode: 'resources', farming_enabled: true, debug_screenshots: false, profile_name: 'P',
  adb_host: '127.0.0.1', adb_port: 5557, emulator_type: 'ldplayer', gem_take_disputed: false, gem_max_distance_km: 150, gem_stay_in_zone: true, gem_known_first: true,
  combined_mode: false, wait_all_home: true, march_select_mode: 'preset',
  march_slots: [0, 1, 2].map((i) => ({ slot_id: i, resource_type: ['gold_ml', 'stone', 'wood'][i], enabled: true, preset_color: 'blue', preset_number: i + 1 })),
  rest: { enabled: true, min_minutes: 120, max_minutes: 150 }, captcha: { enabled: true, use_2captcha: false, api_key: '***', poll_interval_s: 5, poll_timeout_s: 180, max_retries: 2 },
  city_management: { enabled: false, interval_minutes: 60, tasks: { read_mail: true, claim_gifts: false } }, features: {},
  multi_character: { enabled: true, settle_after_switch_s: 5, characters: [{ slot_index: 0, label: 'Tenacious', role: 'main', enabled: true }, { slot_index: 1, label: 'FarmOne', role: 'farm', enabled: true }] },
});
const detected = (stamp, extra = []) => ({ source: 'network', scanned_at: stamp, current: 'Tenacious', characters: [
  { index: 0, name: 'Tenacious', tag: 'ENV', section: 'star', kingdom_id: 2217, kingdom_name: 'Baulur', power: 123456789, current: true },
  { index: 1, name: 'FarmOne', tag: 'ENV', section: 'star' }, ...extra] });
const cfgUpload = (det) => ({ name: 'Act Cfg', gameAccount: 'ga-aaaaaaaaaaaa', account: { name: 'Act Cfg', emulator_type: 'ldplayer', adb_host: '127.0.0.1', adb_port: 5557, vm: 'x', captcha_api_key: '***' },
  settings: settings(), version: 1, hash: 'c'.repeat(64), updatedAt: iso(), source: 'agent', detectedCharacters: det });
let lastBeat = 0;
async function beat(state, det) {
  await sleep(Math.max(0, 700 - (Date.now() - lastBeat)));
  lastBeat = Date.now();
  const body = { version: '9.9.9-test', uptimeSec: 100, ...(det ? { configs: [cfgUpload(det)] } : {}),
    emulators: [{ key: 'leidian1', name: 'LDPlayer 1', adb: '127.0.0.1:5557', running: true, bot: { config: 'Act Cfg', title: 'Act bot', state, detail: 'x', character: 'Tenacious', gameAccount: 'ga-aaaaaaaaaaaa', mode: 'resources', marchesOut: 1, marchesTotal: 3, activity: [] } }] };
  const res = await fetch(B + '/api/agent/v1/heartbeat', { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return res.status;
}
const lastCmd = (c) => sql(`select concat_ws('|', id, state, args_json) from agent_commands where agent_id=${AID} and cmd='${c}' order by id desc limit 1`);
const clearCmds = () => sql(`delete from agent_commands where agent_id=${AID}`);
const cmd = (who, form) => http(who.jar, 'POST', BASE + '/cmd', { form: { _csrf: who.jar.csrf, ...form }, headers: { Accept: 'application/json' } });

check('heartbeat (stopped bot, detected list v1)', (await beat('stopped', detected(iso(-3600000)))) === 200);

// ---------------------------------------------------------------- server side
clearCmds();
let r = await cmd(owner, { cmd: 'city_run', 'tasks[]': 'read_mail' });
check('city run: queued, args.tasks = [read_mail]', r.status === 200 && JSON.parse(sql(`select args_json from agent_commands where id=${r.json().id}`)).tasks.join() === 'read_mail', r.text);
clearCmds();
clearCmds();
{
  const body = 'cmd=city_run&tasks%5B%5D=read_mail&tasks%5B%5D=claim_gifts&tasks%5B%5D=read_mail&_csrf=' + encodeURIComponent(owner.jar.csrf);
  const res = await fetch(B + BASE + '/cmd', { method: 'POST', headers: { Cookie: owner.jar.header, Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  const j = await res.json();
  check('city run: several tasks, duplicates dropped, order kept', res.status === 200 && JSON.parse(sql(`select args_json from agent_commands where id=${j.id}`)).tasks.join() === 'read_mail,claim_gifts', JSON.stringify(j));
}
clearCmds();
r = await cmd(owner, { cmd: 'city_run', 'tasks[]': 'drop_table' });
check('city run: unknown task refused (400), nothing queued', r.status === 400 && sql(`select count(*) from agent_commands where agent_id=${AID}`) === '0', r.text);
r = await cmd(owner, { cmd: 'city_run', 'tasks[]': 'x"><img src=x>' });
check('city run: hostile task name refused (400)', r.status === 400 && sql(`select count(*) from agent_commands where agent_id=${AID}`) === '0', r.text);
r = await cmd(owner, { cmd: 'city_run' });
check('city run: no tasks refused (400)', r.status === 400 && /at least one/i.test(r.json()?.message || ''), r.text);
r = await cmd(foreign, { cmd: 'city_run', 'tasks[]': 'read_mail' });
check('city run: a non-owner is refused (403), nothing queued', r.status === 403 && sql(`select count(*) from agent_commands where agent_id=${AID}`) === '0', r.status);
r = await cmd(foreign, { cmd: 'detect_characters' });
check('detect: a non-owner is refused (403)', r.status === 403 && sql(`select count(*) from agent_commands where agent_id=${AID}`) === '0', r.status);
r = await cmd(owner, { cmd: 'detect_characters' });
check('detect: queued for the owner', r.status === 200 && lastCmd('detect_characters').split('|')[1] === 'queued', r.text);
clearCmds();

check('heartbeat (running bot)', (await beat('running', detected(iso(-3600000)))) === 200);
r = await cmd(owner, { cmd: 'detect_characters' });
check('detect while the bot runs: refused (409) with a plain message, nothing queued', r.status === 409 && /Stop the bot first/.test(r.json()?.message || '') && sql(`select count(*) from agent_commands where agent_id=${AID}`) === '0', r.text);
r = await cmd(owner, { cmd: 'city_run', 'tasks[]': 'read_mail' });
check('city run while the bot runs: allowed (Warhorn does too)', r.status === 200, r.text);
clearCmds();
check('heartbeat (stopping bot)', (await beat('stopping', detected(iso(-3600000)))) === 200);
r = await cmd(owner, { cmd: 'city_run', 'tasks[]': 'read_mail' });
check('city run while the bot stops: refused (409)', r.status === 409 && /stopping/.test(r.json()?.message || ''), r.text);
clearCmds();
check('heartbeat (stopped again)', (await beat('stopped', detected(iso(-3600000)))) === 200);

// ---------------------------------------------------------------- browser
const EDGE = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
let edge = null;
async function cdpSession(port) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const ws = new WebSocket(list.find((t) => t.type === 'page').webSocketDebuggerUrl);
  let id = 0; const pending = new Map(); const handlers = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } else if (m.method) handlers.forEach((h) => h(m)); };
  await new Promise((r) => { ws.onopen = r; });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  const evalJs = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); return r.result?.result?.value; };
  return { send, evalJs, ws, onEvent: (fn) => handlers.push(fn) };
}
if (!EDGE) console.log('SKIP browser checks: msedge not found');
else {
  const port = 9600 + Math.floor(Math.random() * 300);
  edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'whact-edge-'))}`, '--no-first-run', '--disable-gpu', '--timezone=Europe/Amsterdam', 'about:blank'], { stdio: 'ignore' });
  let cdp;
  for (let i = 0; i < 40; i++) { try { cdp = await cdpSession(port); break; } catch { await sleep(500); } }
  check('headless Edge started', !!cdp);
  if (cdp) {
    const { send, evalJs } = cdp;
    const errors = [];
    cdp.onEvent((m) => {
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args?.map((a) => a.value || a.description).join(' '));
      if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon/.test(m.params.entry.url || '')) errors.push(m.params.entry.text + ' ' + (m.params.entry.url || ''));
    });
    await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
    await send('Network.enable'); await send('Network.clearBrowserCookies');
    for (const [name, value] of Object.entries(owner.jar.c)) await send('Network.setCookie', { name, value, url: B, httpOnly: true });
    const waitFor = async (expr, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await evalJs(expr)) return true; await sleep(150); } return false; };
    const phone = (on) => send('Emulation.setDeviceMetricsOverride', on ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: true } : { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
    const open = async () => { await send('Page.navigate', { url: B + BASE + '#settings' }); await sleep(800); await waitFor(`!!document.querySelector('[data-act=city-run]')`); };
    const shot = async (name) => { if (!process.env.SHOTS) return; mkdirSync(process.env.SHOTS, { recursive: true }); const s = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); writeFileSync(join(process.env.SHOTS, name), Buffer.from(s.result.data, 'base64')); };
    const q = (s) => `document.querySelector(${JSON.stringify(s)})`;
    const runBtn = q('[data-act=city-run]'), detBtn = q('[data-cmd=detect_characters]');
    const note = `((document.querySelector('#wh-savebar .note')||{}).textContent||'')`;

    await phone(false); await open();
    check('city run button: disabled with a reason while nothing is ticked', await evalJs(`${runBtn}.disabled && ${runBtn}.title === 'Tick at least one task first'`));
    check('task picker lists every task with a "run" tick, Select all / Clear exist', (await evalJs(`document.querySelectorAll('[data-pick]').length`)) >= 17 && await evalJs(`!!${q('[data-act=pick-all]')} && !!${q('[data-act=pick-none]')}`));
    check('labels are Warhorn\'s ("Read Mail", "Claim Gifts")', await evalJs(`/Read Mail/.test(document.querySelector('.task-grid').textContent) && /Claim Gifts/.test(document.querySelector('.task-grid').textContent)`));
    check('detect button says "Rescan characters" (a list exists) and is enabled', await evalJs(`${detBtn}.textContent.trim() === 'Rescan characters' && !${detBtn}.disabled`));
    await evalJs(`${q('[data-pick=read_mail]')}.click()`); await evalJs(`${q('[data-pick=claim_gifts]')}.click()`);
    check('ticking enables "Run 2 selected now"', await evalJs(`!${runBtn}.disabled && /Run 2 selected now/.test(${runBtn}.textContent)`));
    await evalJs(`${q('[data-act=pick-all]')}.click()`);
    check('Select all ticks every task', await evalJs(`document.querySelectorAll('[data-pick]:checked').length === document.querySelectorAll('[data-pick]').length`));
    await evalJs(`${q('[data-act=pick-none]')}.click()`); await evalJs(`${q('[data-pick=read_mail]')}.click()`); await evalJs(`${q('[data-pick=claim_gifts]')}.click()`);
    await shot('actions_desktop_before.png');
    clearCmds();
    await evalJs(`${runBtn}.click()`);   // no confirm prompt: the click submits at once
    check('click Run: message "City run started: 2 tasks" and the command is queued with both tasks', await waitFor(`/City run started: 2 tasks/.test(${note})`) && lastCmd('city_run').endsWith('"tasks":["read_mail","claim_gifts"]}'), lastCmd('city_run') + ' / ' + await evalJs(note));
    await shot('actions_desktop_cityrun.png');

    // detection: click, "Detecting characters…", then the agent re-sends configs with a newer scan and the page shows it without a reload
    clearCmds();
    await evalJs(`${detBtn}.click()`);
    check('click Detect: "Detecting characters…" shown, button reads "Scanning…" and is disabled, command queued', await waitFor(`${detBtn}.disabled && ${detBtn}.textContent.trim() === 'Scanning…' && /Detecting characters/.test(${note})`) && lastCmd('detect_characters').split('|')[1] === 'queued', await evalJs(`${detBtn}.textContent + ' / ' + ${note}`));
    await shot('actions_desktop_scanning.png');
    check('the page has no star character "NewChar" yet', !(await evalJs(`document.body.textContent.includes('NewChar')`)));
    await beat('stopped', detected(iso(), [{ index: 2, name: 'NewChar', tag: 'ENV', section: 'star' }]));
    check('new scan result shows up without a reload (NewChar listed, message "Characters detected: 3 star characters", button back to Rescan)',
      await waitFor(`document.body.textContent.includes('NewChar') && /Characters detected: 3 star characters/.test(${note}) && ${detBtn}.textContent.trim() === 'Rescan characters' && !${detBtn}.disabled`, 20000), await evalJs(`${detBtn}.textContent + ' / ' + ${note}`));
    await shot('actions_desktop_detected.png');

    // detection that fails on the agent (command failed) -> a plain message, button usable again
    clearCmds();
    await evalJs(`${detBtn}.click()`);
    await waitFor(`${detBtn}.textContent.trim() === 'Scanning…'`);
    sql(`update agent_commands set state='failed', result_json='{"ok":false,"message":"HTTP 409 conflict: the bot for x is running; stop it before detecting characters"}' where agent_id=${AID} and cmd='detect_characters'`);
    check('a refused scan ends with a plain message (no HTTP / technical text), button usable again', await waitFor(`/could not start/.test(${note}) && !${detBtn}.disabled`, 15000) && !/HTTP|409|conflict/.test(await evalJs(note)), await evalJs(note));

    // disabled / explained states
    await beat('running', detected(iso()));
    check('bot running: Rescan is disabled with "Stop the bot first", city run stays allowed', await waitFor(`${detBtn}.disabled && ${detBtn}.title === 'Stop the bot first'`, 12000) && await evalJs(`!${runBtn}.disabled`));
    await beat('stopping', detected(iso()));
    check('bot stopping: city run disabled with "The bot is stopping"', await waitFor(`${runBtn}.disabled && ${runBtn}.title === 'The bot is stopping'`, 12000));
    await beat('stopped', detected(iso()));
    await waitFor(`!${runBtn}.disabled`, 12000);
    sql(`update agents set last_seen = utc_timestamp() - interval 1 hour where id=${AID}`);
    check('server offline: both buttons disabled and explained', await waitFor(`${runBtn}.disabled && ${runBtn}.title === 'The server is offline' && ${detBtn}.disabled && ${detBtn}.title === 'The server is offline'`, 12000));
    await beat('stopped', detected(iso()));

    // phone
    await phone(true); await open();
    await evalJs(`${q('[data-pick=read_mail]')}.click()`);
    await sleep(400);
    const lay = await evalJs(`(()=>{const vw=document.documentElement.clientWidth; const over=[...document.querySelectorAll('.task-grid, .task, [data-act=city-run], [data-cmd=detect_characters], .wh-sec')].filter(e=>e.getBoundingClientRect().right>vw+1).map(e=>e.className||e.tagName); return {vw, scrollW: document.documentElement.scrollWidth, over}})()`);
    check('phone 390 px: no horizontal page overflow, task grid and both buttons inside the viewport', lay.scrollW <= lay.vw && lay.over.length === 0, JSON.stringify(lay));
    await shot('actions_phone.png');
    const realErrors = errors.filter((e) => !/\/wh\/api\//.test(e));   // no data service in this seed: its 5xx are not ours
    check('no console errors / exceptions', realErrors.length === 0, realErrors.join(' | '));
    cdp.ws.close();
  }
  edge?.kill();
}

if (!process.env.KEEP) { sql("delete from users where username in ('actOwner','actForeign')"); sql("delete from agents where name = 'acts-srv'"); }
console.log(`\nwh actions smoke: ${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
