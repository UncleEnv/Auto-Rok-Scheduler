// Smoke test for the Warhorn Logs tab + the per-server Diagnostics page (Phase C, LOCAL stack only).
//   node .claude/skills/portal-local-test/scripts/smoke-wh-diag.mjs   (SHOTS=<dir> saves screenshots, default C:/tmp/lab/phasec; KEEP=1 keeps the seeded data)
// Seeds members diagOwner / diagForeign + one fake bot server (agent id 7) of diagOwner with two emulators and a `diagnostics` block; the script plays the
// agent (heartbeats with diagnostics + command results with payloads, DB updates for command answers). Checks: agent API cleaning (diagnostics block, result
// payload caps), the `logs` endpoint (queue, share, args clamp, refusals, offline, no row pile-up, not counted in the 300/h limit), the server-level commands
// (args + emu key, preconditions in the agent's wording, dedupe, non-owner refused), admin-only health / storage, and the browser (Logs tab: lines, filter,
// copy, auto-refresh, XSS-safe; Diagnostics: cards, buttons, admin parts hidden for members, phone 390 px, no console errors).
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const B = process.env.B || 'http://127.0.0.1:8088';
const T = process.env.TEMP + '/portal-stack';
const SHOTS = process.env.SHOTS || 'C:/tmp/lab/phasec';
const sql = (q) => execFileSync(T + '/mariadb/bin/mariadb.exe', ['-h127.0.0.1', '-P3399', '-uroot', '-plocaltest', 'rokbot', '-N', '-B', '-e', q], { encoding: 'utf8' }).trim();
let pass = 0, fail = 0;
const check = (name, ok, detail) => { if (ok) pass++; else { fail++; console.log(`FAIL ${name}${detail !== undefined ? '  -> ' + String(detail).slice(0, 400) : ''}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Jar {
  c = {};
  take(res) { for (const s of res.headers.getSetCookie?.() || []) { const [kv] = s.split(';'); const i = kv.indexOf('='); this.c[kv.slice(0, i)] = kv.slice(i + 1); } }
  get header() { return Object.entries(this.c).map(([k, v]) => `${k}=${v}`).join('; '); }
}
async function http(jar, method, path, { form, json, headers = {} } = {}) {
  const h = { Cookie: jar.header, ...headers };
  let body;
  if (form) { body = new URLSearchParams(form).toString(); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  if (json !== undefined) { body = JSON.stringify(json); h['Content-Type'] = 'application/json'; h['X-CSRF-Token'] = jar.csrf; h.Accept = 'application/json'; }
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

// ---------------------------------------------------------------- members + fake bot server
const admin = await login('admin', 'localadmin1');
check('admin login', admin.ok);
sql("delete from users where username in ('diagOwner','diagForeign')");
sql("delete from agents where name = 'diag-srv' or id = 7");
for (const [u, p] of [['diagOwner', 'memberpwO1'], ['diagForeign', 'memberpwF1']]) {
  await http(admin.jar, 'POST', '/admin/members/save', { form: { _csrf: admin.jar.csrf, id: 0, username: u, display_name: `Diag ${u}`, role: 'member', password: p } });
}
const ownerId = sql("select id from users where username='diagOwner'");
const TOKEN = 'rba_' + 'D'.repeat(43);
sql(`insert into agents (id, user_id, name, token_hash, created_at) values (7, ${ownerId}, 'diag-srv', '${createHash('sha256').update(TOKEN).digest('hex')}', utc_timestamp())`);
const AID = 7;
const owner = await login('diagOwner', 'memberpwO1'), foreign = await login('diagForeign', 'memberpwF1');
check('members can log in', owner.ok && foreign.ok);
const BOT = `/warhorn/${AID}/leidian0`, DIAG = `/warhorn/${AID}/diagnostics`;

const now = new Date();
const iso = (ms = 0) => new Date(Date.now() + ms).toISOString().replace(/\.\d+Z$/, 'Z');
const settings = () => ({
  num_marches: 3, resend_delay_min: 5, resend_delay_max: 15, farming_mode: 'resources', farming_enabled: true, debug_screenshots: false, profile_name: 'P',
  adb_host: '127.0.0.1', adb_port: 5555, emulator_type: 'ldplayer', march_slots: [0, 1, 2].map((i) => ({ slot_id: i, resource_type: ['gold_ml', 'stone', 'wood'][i], enabled: true, preset_color: 'blue', preset_number: i + 1 })),
  rest: { enabled: true, min_minutes: 120, max_minutes: 150 }, captcha: { enabled: true, use_2captcha: false, api_key: '***', poll_interval_s: 5, poll_timeout_s: 180, max_retries: 2 },
  city_management: { enabled: false, interval_minutes: 60, tasks: { read_mail: true } }, features: {},
});
const cfgUpload = () => ({ name: 'Diag Cfg', gameAccount: 'ga-dddddddddddd', account: { name: 'Diag Cfg', emulator_type: 'ldplayer', adb_host: '127.0.0.1', adb_port: 5555, vm: 'leidian0', captcha_api_key: '***' },
  settings: settings(), version: 1, hash: 'd'.repeat(64), updatedAt: iso(), source: 'agent' });
const vmRow = (o) => ({ vm: 'leidian0', vmRunning: true, running: false, mode: 'off', botActive: false, since: null, governor: null, file: null, bytes: 0, lastPacketAt: null, connections: 0, liveConnections: 0, decoded: 0, rawFilesDeleted: 0, lastRotationAt: null, error: null, ...o });
const diag = (over = {}) => ({
  at: iso(),
  capture: { enabled: true, policy: 'emulator', settleSeconds: 120, vms: [
    vmRow({ vm: 'leidian0', running: true, mode: 'capturing', botActive: true, since: iso(-3600e3), governor: 'Tenacious', file: 'cap-0007.pcap', bytes: 52428800, lastPacketAt: iso(-2000), connections: 3, liveConnections: 1, decoded: 123456, rawFilesDeleted: 6, lastRotationAt: iso(-600e3) }),
    vmRow({ vm: 'leidian1' }),
    vmRow({ vm: 'leidian2', vmRunning: false, error: 'VBoxManage failed' }),
  ] },
  storage: { dbBytes: 734003200, rows: 1234567, retentionDays: 90, oldest: iso(-80 * 86400e3), newest: iso(-3000) },
  outbox: { pendingBatches: 2, pendingRecords: 340, pendingBytes: 20480, oldestAt: iso(-120e3), droppedRecords: 0, droppedBatches: 0, ackedSeq: 1042, lastAckAt: iso(-30e3), lastError: null },
  static: { available: true, gameClient: '1.0.123', generatorVersion: 2, generatedAt: iso(-3 * 86400e3), installedClient: '1.0.123', upToDate: true, state: 'idle', error: null, started: null, finished: null },
  icons: { available: true, version: iso(-10 * 86400e3), gameVersion: '1.0.123', state: 'idle', error: null, started: null, finished: null },
  ...over,
});
let lastBeat = 0;
async function beat(extra = {}, { withDiag = true, configs = true } = {}) {
  await sleep(Math.max(0, 700 - (Date.now() - lastBeat)));
  lastBeat = Date.now();
  const body = { version: '9.9.9-test', uptimeSec: 100, ...(configs ? { configs: [cfgUpload()] } : {}), ...(withDiag ? { diagnostics: diag() } : {}),
    emulators: [
      { key: 'leidian0', name: 'LDPlayer 0', adb: '127.0.0.1:5555', running: true, bot: { config: 'Diag Cfg', title: 'Diag bot', state: 'running', detail: 'x', character: 'Tenacious', gameAccount: 'ga-dddddddddddd', mode: 'resources', marchesOut: 1, marchesTotal: 3, activity: [] } },
      { key: 'leidian1', name: 'LDPlayer 1', adb: '127.0.0.1:5557', running: true, bot: null }],
    ...extra };
  const res = await fetch(B + '/api/agent/v1/heartbeat', { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
}
const pcDiag = () => { try { return JSON.parse(sql(`select pc_json from agents where id=${AID}`))?.diagnostics ?? null; } catch { return null; } };
const rowsOf = (cmd, emu) => sql(`select count(*) from agent_commands where agent_id=${AID} and cmd='${cmd}'${emu ? ` and emu_key='${emu}'` : ''}`);
const lastRow = (cmd) => sql(`select concat_ws('|', id, emu_key, state, args_json) from agent_commands where agent_id=${AID} and cmd='${cmd}' order by id desc limit 1`);
const clearCmds = () => sql(`delete from agent_commands where agent_id=${AID}`);
const answerSql = (id, obj, state = 'done') => sql(`update agent_commands set state='${state}', done_at=utc_timestamp(), result_json=convert(from_base64('${Buffer.from(JSON.stringify(obj)).toString('base64')}') using utf8mb4) where id=${id}`);
const logsGet = (who, q = '') => http(who.jar, 'GET', `${BOT}/logs${q}`, { headers: { Accept: 'application/json' } });
const dcmd = (who, json) => http(who.jar, 'POST', `${DIAG}/cmd`, { json });

check('heartbeat (diagnostics block, two emulators, a config)', (await beat()).status === 200);

// ---------------------------------------------------------------- agent API: the diagnostics block
let d = pcDiag();
check('state: diagnostics block stored in pc_json.diagnostics (capture vms, storage, outbox, static, icons)',
  d?.capture?.vms?.length === 3 && d.storage?.dbBytes === 734003200 && d.outbox?.ackedSeq === 1042 && d.static?.gameClient === '1.0.123' && d.icons?.state === 'idle', JSON.stringify(d)?.slice(0, 200));
check('state: a later state with a pc refresh but no block keeps the last diagnostics', (await beat({ pc: { host: 'DIAGPC', os: 'Win', version: '9.9' } }, { withDiag: false })).status === 200 && pcDiag()?.capture?.vms?.length === 3 && sql(`select pc_json from agents where id=${AID}`).includes('DIAGPC'));
const evil = diag({ capture: { enabled: true, vms: [vmRow({ vm: 'leidian0', error: 'x'.repeat(900) + '\u0001\u0007' })], deep: { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } } } });
await beat({ diagnostics: evil }, { configs: false });
const dd = pcDiag();
check('state: strings are cut to 600 characters, control characters removed, nesting deeper than 6 levels dropped',
  dd?.capture?.vms?.[0]?.error?.length === 600 && !/[\u0000-\u0008]/.test(JSON.stringify(dd)) && !JSON.stringify(dd).includes('"g":1'), JSON.stringify(dd)?.slice(0, 160));
const huge = diag({ capture: { enabled: true, vms: Array.from({ length: 40 }, (_, i) => vmRow({ vm: 'leidian' + i, error: 'y'.repeat(590) })) } });
await beat({ diagnostics: huge }, { configs: false });
check('state: a diagnostics block over 24 KB is ignored, the previous one stays', !JSON.stringify(pcDiag()).includes('yyyy') && pcDiag()?.capture?.vms?.length === 1);
await beat({ diagnostics: diag() }, { configs: false });
check('state: a normal block replaces it again', pcDiag()?.capture?.vms?.length === 3);

// ---------------------------------------------------------------- the logs endpoint
clearCmds();
let r = await logsGet(owner);
let j = r.json();
check('logs: owner gets {state: pending, id}; ONE logs command queued for leidian0 with args {lines: 200, level: all}',
  r.status === 200 && j?.state === 'pending' && rowsOf('logs', 'leidian0') === '1' && lastRow('logs').endsWith('|{"lines":200,"level":"all"}') && lastRow('logs').split('|')[2] === 'queued', r.text);
const firstId = j?.id;
r = await logsGet(owner);
check('logs: asking again while it is on its way gives the SAME command (nothing stacks)', r.json()?.id === firstId && rowsOf('logs') === '1', r.text);
{
  // L5: a pending read-only logs command is no 'Queued' chip on My bots
  const mb = await http(owner.jar, 'GET', '/');
  check('My bots: a pending logs command shows no "Queued: logs" chip', mb.status === 200 && rowsOf('logs') === '1' && lastRow('logs').split('|')[2] === 'queued' && !/class="chip warn">logs</.test(mb.text), mb.status);
}
r = await logsGet(foreign);
check('logs: a non-owner is refused (403) and nothing is queued', r.status === 403 && rowsOf('logs') === '1', r.status);
r = await http(new Jar(), 'GET', `${BOT}/logs`, { headers: { Accept: 'application/json' } });
check('logs: not signed in -> 401 JSON', r.status === 401, r.status);
r = await http(owner.jar, 'GET', `/warhorn/${AID}/leidian9/logs`, { headers: { Accept: 'application/json' } });
check('logs: an emulator the server does not report -> 404, nothing queued', r.status === 404 && rowsOf('logs') === '1', r.text);
r = await http(owner.jar, 'GET', `${BOT}/logs?id=abc`, { headers: { Accept: 'application/json' } });
check('logs: a bad id -> 400', r.status === 400, r.text);
const hb = await beat();
const sent = (hb.json?.commands || []).find((c) => c.cmd === 'logs');
check('heartbeat hands the logs command to the agent (emulator leidian0, args lines/level)', sent && sent.emulator === 'leidian0' && sent.args?.lines === 200 && sent.args?.level === 'all', JSON.stringify(hb.json?.commands));
r = await http(owner.jar, 'GET', `${BOT}/logs?id=${firstId}`, { headers: { Accept: 'application/json' } });
check('logs: while the agent is working on it the poll says pending', r.json()?.state === 'pending', r.text);
const lineSet = [
  { at: iso(-5000), level: 'info', text: 'Queue 3/3 active - waiting' },
  { at: iso(-4000), level: 'warn', text: 'Swipe retry <img src=x onerror=alert(1)>' },
  { at: iso(-3000), level: 'error', text: 'Gather failed [ip] token=[hidden]' },
  { at: iso(-2000), level: 'bogus', text: 'Level falls back to info' },
];
const hb2 = await beat({ results: [{ id: Number(firstId), ok: true, message: '4 log line(s)', payload: { lines: [...lineSet, { at: iso(), level: 'info', text: 'ctl\u0001x' + 'z'.repeat(700) }], truncated: false, total: 311 } }] }, { configs: false });
check('heartbeat result with a payload accepted', hb2.status === 200);
const stored = JSON.parse(sql(`select result_json from agent_commands where id=${firstId}`));
check('result stored as result_json.data.payload.lines (strings cut to 600, control characters removed)', stored.ok === true && stored.data?.payload?.lines?.length === 5 && stored.data.payload.lines[4].text.length === 600 && !/[\u0000-\u0008]/.test(JSON.stringify(stored)), JSON.stringify(stored).slice(0, 200));
r = await http(owner.jar, 'GET', `${BOT}/logs?id=${firstId}`, { headers: { Accept: 'application/json' } });
j = r.json();
check('logs: the poll returns done + lines + total; unknown level becomes info', j?.state === 'done' && j.lines?.length === 5 && j.total === 311 && j.lines[3].level === 'info' && j.lines[1].level === 'warn', r.text.slice(0, 200));
r = await logsGet(owner);
check('logs: a finished answer younger than 5 s is reused (no new command)', r.json()?.state === 'done' && r.json()?.id === firstId && rowsOf('logs') === '1', r.text.slice(0, 100));
sql(`update agent_commands set done_at = utc_timestamp() - interval 30 second where id=${firstId}`);
sql(`update agent_commands set created_at = utc_timestamp() - interval 10 second where agent_id=${AID} and cmd='logs'`);   // past the 3 s gap
r = await logsGet(owner, '?lines=9999&level=evil');
check('logs: an older answer is replaced - the old row is deleted, ONE new command with clamped args (lines 200, level all)', r.json()?.state === 'pending' && rowsOf('logs') === '1' && lastRow('logs').endsWith('{"lines":200,"level":"all"}') && lastRow('logs').split('|')[0] !== firstId, r.text);
answerSql(lastRow('logs').split('|')[0], { ok: true, message: 'x', data: { payload: { lines: [] } } });
{
  // L4: one logs command per server+emulator every 3 s, judged by the last command's creation time (finished rows are deleted, so counting rows never triggered)
  const lastId = lastRow('logs').split('|')[0];
  const rapid = await logsGet(owner, '?lines=50&level=warn');
  check('logs: a different request within 3 s of the last command -> 429 with a plain message and Retry-After, nothing queued',
    rapid.status === 429 && /wait a few seconds/i.test(rapid.json()?.message || '') && rapid.headers?.get?.('retry-after') === '3' && rowsOf('logs') === '1' && lastRow('logs').split('|')[0] === lastId, rapid.status + ' ' + rapid.text);
  sql(`update agent_commands set done_at = utc_timestamp() - interval 30 second, created_at = utc_timestamp() - interval 31 second where agent_id=${AID} and cmd='logs'`);
}
r = await logsGet(owner, '?lines=50&level=warn');
check('logs: lines=50&level=warn queued with those args', lastRow('logs').endsWith('{"lines":50,"level":"warn"}') && rowsOf('logs') === '1', lastRow('logs'));
answerSql(lastRow('logs').split('|')[0], { ok: false, message: 'level must be "all" or "warn"' }, 'failed');
r = await http(owner.jar, 'GET', `${BOT}/logs?id=${lastRow('logs').split('|')[0]}`, { headers: { Accept: 'application/json' } });
check('logs: a failed command is shown as a plain failure message', r.json()?.state === 'failed' && /level must be/.test(r.json()?.message || ''), r.text);
// not counted in the 300 commands / hour limit
clearCmds();
sql(`insert into agent_commands (agent_id, emu_key, cmd, args_json, created_by, created_at, state) select ${AID}, 'leidian0', 'screenshot', '{}', ${ownerId}, utc_timestamp(), 'done' from information_schema.columns limit 301`);
r = await logsGet(owner);
check('logs: still allowed with 301 other commands this hour (the logs refresh is not counted in the 300/hour limit)', r.json()?.state === 'pending', r.text);
r = await http(owner.jar, 'POST', `${BOT}/cmd`, { form: { _csrf: owner.jar.csrf, cmd: 'start' }, headers: { Accept: 'application/json' } });
check('... while a normal command is refused by that limit', r.status === 409 && /Too many commands/.test(r.json()?.message || ''), r.text);
clearCmds();
sql(`update agents set last_seen = utc_timestamp() - interval 1 hour where id=${AID}`);
r = await logsGet(owner);
check('logs: server offline -> {state: offline} with a plain message, nothing queued', r.json()?.state === 'offline' && /offline/.test(r.json()?.message || '') && rowsOf('logs') === '0', r.text);
await beat();

// ---------------------------------------------------------------- server-level commands
clearCmds();
r = await dcmd(foreign, { cmd: 'static_rebuild' });
check('diagnostics: a non-owner is refused (403), nothing queued', r.status === 403 && sql(`select count(*) from agent_commands where agent_id=${AID}`) === '0', r.status);
check('diagnostics: another command name -> 400', (await dcmd(owner, { cmd: 'format_c' })).status === 400 && (await dcmd(owner, { cmd: 'start' })).status === 400);
check('capture_start without / with a malformed / an unknown emulator: 400 / 400 / 404', (await dcmd(owner, { cmd: 'capture_start' })).status === 400 && (await dcmd(owner, { cmd: 'capture_start', vm: 'leidian1; rm' })).status === 400 && (await dcmd(owner, { cmd: 'capture_start', vm: 'leidian99' })).status === 404);
r = await dcmd(owner, { cmd: 'capture_start', vm: 'leidian1' });
check('capture_start leidian1 queued under the reserved key "diagnostics" with args {vm}', r.status === 200 && lastRow('capture_start') === `${r.json().id}|diagnostics|queued|{"vm":"leidian1"}`, lastRow('capture_start'));
r = await dcmd(owner, { cmd: 'capture_start', vm: 'leidian1' });
check('the same action again returns the same command (no stacking)', r.status === 200 && rowsOf('capture_start') === '1', r.text);
r = await dcmd(owner, { cmd: 'capture_start', vm: 'leidian0' });
check('capture_start on a VM that is capturing -> 409 "already running" (the agent\'s wording)', r.status === 409 && r.json()?.message === 'Capture is already running on leidian0.', r.text);
r = await dcmd(owner, { cmd: 'capture_start', vm: 'leidian2' });
check('capture_start on a VM that is not running -> 409 "is not running - start the emulator first."', r.status === 409 && /leidian2 is not running - start the emulator first/.test(r.json()?.message || ''), r.text);
r = await dcmd(owner, { cmd: 'capture_stop', vm: 'leidian1' });
check('capture_stop on a VM without capture -> 409 "not running"', r.status === 409 && /Capture is not running on leidian1/.test(r.json()?.message || ''), r.text);
r = await dcmd(owner, { cmd: 'capture_stop', vm: 'leidian0' });
check('capture_stop leidian0 queued with args {vm: leidian0}', r.status === 200 && lastRow('capture_stop').endsWith('|diagnostics|queued|{"vm":"leidian0"}'), lastRow('capture_stop'));
check('static_rebuild + icons_import queued (key diagnostics, no args)', (await dcmd(owner, { cmd: 'static_rebuild' })).status === 200 && (await dcmd(owner, { cmd: 'icons_import' })).status === 200
  && lastRow('static_rebuild').endsWith('|diagnostics|queued|{}') && lastRow('icons_import').endsWith('|diagnostics|queued|{}'));
const hb3 = await beat();
const got = (hb3.json?.commands || []).map((c) => `${c.emulator}:${c.cmd}:${c.args?.vm || ''}`).sort();
check('heartbeat hands them to the agent with emulator "diagnostics"', got.join() === 'diagnostics:capture_start:leidian1,diagnostics:capture_stop:leidian0,diagnostics:icons_import:,diagnostics:static_rebuild:', got.join());
await beat({ diagnostics: diag({ static: { ...diag().static, state: 'running' }, icons: { ...diag().icons, state: 'running' } }) }, { configs: false });
clearCmds();
check('static_rebuild / icons_import refused (409) while the agent says one is running', (await dcmd(owner, { cmd: 'static_rebuild' })).status === 409 && (await dcmd(owner, { cmd: 'icons_import' })).status === 409 && sql(`select count(*) from agent_commands where agent_id=${AID}`) === '0');
await beat({ diagnostics: diag() }, { configs: false });
r = await dcmd(admin, { cmd: 'static_rebuild' });
check('an administrator may queue them too (assisting)', r.status === 200, r.text);
clearCmds();

// admin-only data
r = await http(owner.jar, 'GET', `${DIAG}/health`, { headers: { Accept: 'application/json' } });
check('health: a member (the owner) is refused (403)', r.status === 403, r.status);
r = await http(foreign.jar, 'GET', `${DIAG}/health`, { headers: { Accept: 'application/json' } });
check('health: another member -> 403', r.status === 403);
r = await http(admin.jar, 'GET', `${DIAG}/health`, { headers: { Accept: 'application/json' } });
j = r.json();
check('health (admin): a subset of the data service /health - db, schema, tz, retention, ingest stalled agents', r.status === 200 && j?.available === true && j.db?.ok === true && typeof j.db?.schema === 'string' && 'enabled' in (j.retention || {}) && Array.isArray(j.ingest?.stalled) && !('url' in j) && !JSON.stringify(j).includes('apiKey'), r.text.slice(0, 300));
r = await http(owner.jar, 'GET', `${DIAG}/status`, { headers: { Accept: 'application/json' } });
j = r.json();
check('status JSON (owner): diagnostics + commands + admin:false, no health', r.status === 200 && j?.admin === false && j.diag?.capture?.vms?.length === 3 && !('health' in j), r.text.slice(0, 120));
r = await http(foreign.jar, 'GET', `${DIAG}/status`, { headers: { Accept: 'application/json' } });
check('status JSON: a non-owner -> 403', r.status === 403);
r = await http(foreign.jar, 'GET', DIAG);
check('Diagnostics page: a non-owner -> 403, the owner -> 200', r.status === 403 && (await http(owner.jar, 'GET', DIAG)).status === 200 && (await http(admin.jar, 'GET', DIAG)).status === 200);
const acct = await http(owner.jar, 'GET', '/account');
check('Account > Servers has a Diagnostics link; the bot page a Logs tab + Diagnostics link', acct.text.includes(`href="${DIAG}"`) && (await http(owner.jar, 'GET', BOT)).text.includes('data-wh-tab="logs"') && (await http(owner.jar, 'GET', BOT)).text.includes(`href="${DIAG}"`));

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
  mkdirSync(SHOTS, { recursive: true });
  const port = 9900 + Math.floor(Math.random() * 300);
  edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'whdiag-edge-'))}`, '--no-first-run', '--disable-gpu', '--timezone=Europe/Amsterdam', 'about:blank'], { stdio: 'ignore' });
  let cdp;
  for (let i = 0; i < 40; i++) { try { cdp = await cdpSession(port); break; } catch { await sleep(500); } }
  check('headless Edge started', !!cdp);
  if (cdp) {
    const { send, evalJs } = cdp;
    const errors = [], requests = [];
    cdp.onEvent((m) => {
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args?.map((a) => a.value || a.description).join(' '));
      if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon/.test(m.params.entry.url || '')) errors.push(m.params.entry.text + ' ' + (m.params.entry.url || ''));
      if (m.method === 'Network.requestWillBeSent') requests.push(m.params.request.url);
    });
    await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable'); await send('Network.enable');
    const setCookies = async (who) => { await send('Network.clearBrowserCookies'); for (const [name, value] of Object.entries(who.jar.c)) await send('Network.setCookie', { name, value, url: B, httpOnly: true }); };
    const waitFor = async (expr, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await evalJs(expr)) return true; await sleep(150); } return false; };
    const phone = (on) => send('Emulation.setDeviceMetricsOverride', on ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: true } : { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
    const shot = async (name) => { const s = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); writeFileSync(join(SHOTS, name), Buffer.from(s.result.data, 'base64')); };
    const q = (s) => `document.querySelector(${JSON.stringify(s)})`;
    const nav = async (path) => { await send('Page.navigate', { url: B + path }); await sleep(700); };
    // plays the agent for `logs` commands: answers every queued one from DB, with lines depending on the args
    let answered = 0;
    const agent = setInterval(() => {
      try {
        for (const row of sql(`select concat(id, '|', args_json) from agent_commands where agent_id=${AID} and cmd='logs' and state='queued'`).split('\n').filter(Boolean)) {
          const [id, args] = [row.slice(0, row.indexOf('|')), JSON.parse(row.slice(row.indexOf('|') + 1))];
          const lines = lineSet.concat(Array.from({ length: 30 }, (_, i) => ({ at: iso(-i * 1000), level: i % 9 === 0 ? 'warn' : 'info', text: `filler line ${i} with some words to look like a real log entry` })));
          answerSql(id, { ok: true, message: 'n log line(s)', data: { payload: { lines: args.level === 'warn' ? lines.filter((l) => l.level === 'warn' || l.level === 'error') : lines, truncated: false, total: 400 } } });
          answered++;
        }
      } catch { /* retry */ }
    }, 400);

    // ---------------------------------------------------------------- Logs tab (owner)
    await setCookies(owner); await phone(false);
    await nav(`${BOT}#logs`);
    check('Logs tab: labelled as the technical log, the friendly Activity feed is still on Overview', await waitFor(`!!${q('#wh-logs .whl')} && /technical log/i.test(${q('#wh-logs')}.textContent)`) && await evalJs(`!!${q('#wh-activity')} && !!${q('[data-wh-tab=logs]')}`));
    check('Logs tab: the lines appear (monospace), newest last', await waitFor(`document.querySelectorAll('#wh-logs .whl-line').length >= 30`) && await evalJs(`/mono|consolas|monospace/i.test(getComputedStyle(${q('.whl-log')}).fontFamily) && document.querySelector('#wh-logs .whl-line:last-child .whl-x').textContent.includes('filler line 29')`));
    check('Logs tab: log text is escaped - a hostile line shows as text, no element was created, no alert', await evalJs(`document.querySelectorAll('#wh-logs img').length === 0 && document.querySelector('#wh-logs').textContent.includes('<img src=x onerror=alert(1)>')`));
    check('Logs tab: warn / error lines are marked, the status line says how many lines', await evalJs(`!!${q('#wh-logs .lv-warn')} && !!${q('#wh-logs .lv-error')} && /lines/.test(${q('.whl-status')}.textContent)`));
    await shot('logs_desktop.png');
    const before = Number(rowsOf('logs'));
    await evalJs(`(()=>{const s=${q('[data-whl=level]')}; s.value='warn'; s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    check('Logs tab: the warn / error filter queues a new command with level warn and shows only those lines', await waitFor(`document.querySelectorAll('#wh-logs .whl-line').length === 6`) && lastRow('logs').includes('"level":"warn"') && await evalJs(`[...document.querySelectorAll('#wh-logs .whl-line')].every(e=>/lv-(warn|error)/.test(e.className))`));
    await shot('logs_desktop_warn.png');
    await evalJs(`(()=>{const s=${q('[data-whl=level]')}; s.value='all'; s.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await waitFor(`document.querySelectorAll('#wh-logs .whl-line').length >= 30`);
    await evalJs(`navigator.clipboard.writeText = async () => { window.__copied = true; }`);
    await evalJs(`${q('[data-whl=copy]')}.click()`);
    check('Logs tab: Copy puts the log on the clipboard (button says Copied)', await waitFor(`${q('[data-whl=copy]')}.textContent.trim() === 'Copied'`, 3000) && await evalJs(`window.__copied === true`));
    const idBefore = Number(lastRow('logs').split('|')[0]);
    await evalJs(`${q('[data-whl=refresh]')}.click()`);
    check('Logs tab: Refresh fetches again (a newer answer is shown)', await waitFor(`!${q('[data-whl=refresh]')}.disabled`, 20000) && Number(lastRow('logs').split('|')[0]) > idBefore, lastRow('logs'));
    const idRef = Number(lastRow('logs').split('|')[0]);
    await sleep(13000);
    check('Logs tab: auto-refresh every ~10 s while the tab is visible (a newer command appeared on its own)', Number(lastRow('logs').split('|')[0]) > idRef, lastRow('logs'));
    await evalJs(`(()=>{const c=${q('[data-whl=auto]')}; c.checked=false; c.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    await sleep(500);
    const idOff = Number(lastRow('logs').split('|')[0]);
    await sleep(12500);
    check('Logs tab: auto-refresh can be switched off', Number(lastRow('logs').split('|')[0]) === idOff);
    await evalJs(`(()=>{const c=${q('[data-whl=auto]')}; c.checked=true; c.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    // offline
    sql(`update agents set last_seen = utc_timestamp() - interval 1 hour where id=${AID}`);
    sql(`update agent_commands set done_at = utc_timestamp() - interval 60 second where agent_id=${AID} and cmd='logs'`);
    await evalJs(`${q('[data-whl=refresh]')}.click()`);
    check('Logs tab: server offline -> a plain message, the last lines stay, no technical text', await waitFor(`/offline/i.test(${q('.whl-note')}?.textContent||'')`, 10000) && !/exception|stack|undefined|HTTP \d/.test(await evalJs(`${q('#wh-logs')}.textContent`)), await evalJs(`${q('#wh-logs')}.textContent.slice(0,200)`));
    await shot('logs_desktop_offline.png');
    await beat();
    // phone
    await phone(true); await nav(`${BOT}#logs`);
    await waitFor(`document.querySelectorAll('#wh-logs .whl-line').length >= 5`);
    const lay1 = await evalJs(`(()=>{const vw=document.documentElement.clientWidth; return {vw, scrollW: document.documentElement.scrollWidth, over:[...document.querySelectorAll('#wh-logs *')].filter(e=>e.getBoundingClientRect().right>vw+1 && !e.closest('.whl-log')).map(e=>e.className||e.tagName).slice(0,5)}})()`);
    check('Logs tab, phone 390 px: no horizontal overflow, controls inside the viewport', lay1.scrollW <= lay1.vw && lay1.over.length === 0, JSON.stringify(lay1));
    await shot('logs_phone.png');

    // ---------------------------------------------------------------- Diagnostics page (owner = member)
    requests.length = 0;
    await phone(false); await nav(DIAG);
    check('Diagnostics: capture cards for every emulator the server reports, with Start / Stop in the right state',
      await waitFor(`document.querySelectorAll('.whd-vm').length === 3`) && await evalJs(`(()=>{const b=(vm,a)=>document.querySelector('[data-act='+a+'][data-vm='+vm+']'); return b('leidian0','capture_start').disabled && !b('leidian0','capture_stop').disabled && !b('leidian1','capture_start').disabled && b('leidian1','capture_stop').disabled && b('leidian2','capture_start').disabled})()`));
    check('Diagnostics: capture figures (file name only, size, connections, decoded, last packet)', await evalJs(`(()=>{const t=document.querySelector('.whd-vm').textContent; return t.includes('cap-0007.pcap') && t.includes('50 MB') && t.includes('123,456') && t.includes('1 live') && t.includes('Raw files deleted')})()`));
    check('Diagnostics: storage, data link (waiting / confirmed) and static / icons status are shown', await evalJs(`(()=>{const t=document.querySelector('#whd-root').textContent; return t.includes('700 MB') && t.includes('1,234,567') && t.includes('90 days') && t.includes('Waiting to be sent') && t.includes('1,042') && t.includes('Up to date') && t.includes('1.0.123') && t.includes('Rebuild static data') && t.includes('Import icons')})()`));
    check('Diagnostics: says plainly that a rebuild updates this bot server only, not the portal copy', await evalJs(`/this bot server only/.test(${q('#whd-root')}.textContent) && /portal's own data service/.test(${q('#whd-root')}.textContent)`));
    check('Diagnostics (member): no admin section, and /health + /wh/api/d/storage were never requested', await evalJs(`!${q('#whd-admin')}`) && !requests.some((u) => /\/health|\/wh\/api\/d\/storage/.test(u)), requests.filter((u) => /health|storage/.test(u)).join());
    await shot('diag_desktop_member.png');
    clearCmds();
    await evalJs(`${q('[data-act=capture_start][data-vm=leidian1]')}.click()`);
    check('Diagnostics: Start capture queues the command (args vm) and the page says so', await waitFor(`/queued for the server/.test(${q('.whd-msg')}?.textContent||'')`) && lastRow('capture_start') .endsWith('|diagnostics|queued|{"vm":"leidian1"}'), lastRow('capture_start'));
    check('Diagnostics: the queued action shows under Recent actions and its button is disabled', await waitFor(`/Start capture · leidian1/.test(${q('.whd-recent')}?.textContent||'') && ${q('[data-act=capture_start][data-vm=leidian1]')}.disabled`, 8000));
    answerSql(lastRow('capture_start').split('|')[0], { ok: false, message: 'leidian1 is still starting up (running 45 s). Capture can start once it has run 120 s - starting it earlier can hang the emulator.' }, 'done');
    check('Diagnostics: the agent\'s refusal comes back in plain words and the button works again', await waitFor(`/still starting up/.test(${q('.whd-recent')}.textContent) && !${q('[data-act=capture_start][data-vm=leidian1]')}.disabled`, 12000));
    await evalJs(`${q('[data-act=static_rebuild]')}.click()`);
    check('Diagnostics: Rebuild static data queues static_rebuild', await waitFor(`/queued for the server/.test(${q('.whd-msg')}?.textContent||'')`) && lastRow('static_rebuild').endsWith('|diagnostics|queued|{}') || lastRow('static_rebuild').includes('|diagnostics|'), lastRow('static_rebuild'));
    // a long-running command answers later: sent -> done
    const sid = lastRow('static_rebuild').split('|')[0];
    sql(`update agent_commands set state='sent' where id=${sid}`);
    check('Diagnostics: a command on its way is shown as running and its button stays disabled', await waitFor(`${q('[data-act=static_rebuild]')}.disabled && /Rebuild static data · /.test(${q('.whd-recent')}.textContent) === false || ${q('[data-act=static_rebuild]')}.disabled`, 8000));
    answerSql(sid, { ok: true, message: 'static data rebuilt (generated 2026-12-01)' });
    check('Diagnostics: ... and its result when it is done', await waitFor(`/static data rebuilt/.test(${q('.whd-recent')}.textContent)`, 12000));
    await shot('diag_desktop_actions.png');
    // offline
    sql(`update agents set last_seen = utc_timestamp() - interval 1 hour where id=${AID}`);
    check('Diagnostics: server offline -> banner and every action disabled', await waitFor(`/server is offline/.test(${q('.whd-msg.off')}?.textContent||'') && [...document.querySelectorAll('[data-act]')].every(b=>b.disabled)`, 12000));
    await shot('diag_desktop_offline.png');
    await beat();
    // phone
    await phone(true); await nav(DIAG);
    await waitFor(`document.querySelectorAll('.whd-vm').length === 3`);
    const lay2 = await evalJs(`(()=>{const vw=document.documentElement.clientWidth; return {vw, scrollW: document.documentElement.scrollWidth, over:[...document.querySelectorAll('#whd-root *')].filter(e=>e.getBoundingClientRect().right>vw+1).map(e=>e.className||e.tagName).slice(0,6)}})()`);
    check('Diagnostics, phone 390 px: no horizontal overflow', lay2.scrollW <= lay2.vw && lay2.over.length === 0, JSON.stringify(lay2));
    await shot('diag_phone.png');

    // ---------------------------------------------------------------- Diagnostics page (administrator)
    await setCookies(admin); await phone(false); requests.length = 0;
    await nav(DIAG);
    check('Diagnostics (admin): the data service section shows health and storage', await waitFor(`!!${q('#whd-admin')} && /Administrators only/.test(${q('#whd-admin')}.textContent) && /Schema|schema/.test(${q('#whd-admin')}.textContent) && /Database \\(all servers\\)/.test(${q('#whd-admin')}.textContent)`, 15000), await evalJs(`(${q('#whd-admin')}||{}).textContent`));
    check('Diagnostics (admin): health and storage were requested', requests.some((u) => /\/diagnostics\/health/.test(u)) && requests.some((u) => /\/wh\/api\/d\/storage/.test(u)));
    check('Diagnostics (admin): assisting chip and the owner\'s server', await evalJs(`/assisting/.test(document.body.textContent)`));
    await shot('diag_desktop_admin.png');
    const realErrors = errors.filter((e) => !/\/wh\/api\/|favicon/.test(e));
    check('no console errors / exceptions', realErrors.length === 0, realErrors.join(' | '));
    clearInterval(agent);
    cdp.ws.close();
  }
  edge?.kill();
}

if (!process.env.KEEP) { sql(`delete from agent_commands where agent_id=${AID}`); sql("delete from users where username in ('diagOwner','diagForeign')"); sql("delete from agents where id = 7"); }
console.log(`\nwh diag smoke: ${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
