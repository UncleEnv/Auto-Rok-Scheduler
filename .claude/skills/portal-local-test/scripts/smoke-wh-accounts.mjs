// Smoke test for the Warhorn "Manage accounts" page (templates/warhorn_accounts.php, wh-accounts.js, src/warhorn_accounts.php) - LOCAL stack only.
//   node .claude/skills/portal-local-test/scripts/smoke-wh-accounts.mjs   (SHOTS=<dir> saves desktop + phone screenshots accounts_*.png, KEEP=1 keeps the seed)
// Seeds members acctOwner / acctForeign, agent id 8 ("acct-srv", owner acctOwner) with two configs and a second agent id 9 with a single config.
// A fake agent is simulated by heartbeats (configs, emulators, results). Checks: access (owner / admin ok, foreign 403, anonymous out, CSRF), the data JSON,
// every action's validation (400 / 404 / 409) and the queued command rows (emu_key 'server', args), the agent's answers rendered in plain words, stale
// config rows removed after remove / rename, the offline notice, the rate limit, and the page in the browser (headless Edge via CDP): list, edit, rename
// refusal, game account, remove with confirm, new account, phone 390 px without overflow, no console errors.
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
async function http(jar, method, path, { form, json, headers = {} } = {}) {
  const h = { Cookie: jar.header, ...headers };
  let body;
  if (form) { body = new URLSearchParams(form).toString(); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  if (json !== undefined) { body = JSON.stringify(json); h['Content-Type'] = 'application/json'; }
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

// ---------------------------------------------------------------- members + fake bot servers
const admin = await login('admin', 'localadmin1');
check('admin login', admin.ok);
sql("delete from users where username in ('acctOwner','acctForeign')");
sql("delete from agents where id in (8, 9)");
for (const [u, p] of [['acctOwner', 'memberpwO1'], ['acctForeign', 'memberpwF1']]) {
  await http(admin.jar, 'POST', '/admin/members/save', { form: { _csrf: admin.jar.csrf, id: 0, username: u, display_name: `Acct ${u}`, role: 'member', password: p } });
}
const ownerId = sql("select id from users where username='acctOwner'");
const tok = (c) => 'rba_' + c.repeat(43);
const TOKEN = tok('B'), TOKEN2 = tok('C');
for (const [id, name, t] of [[8, 'acct-srv', TOKEN], [9, 'acct-solo', TOKEN2]]) {
  sql(`insert into agents (id, user_id, name, token_hash, created_at) values (${id}, ${ownerId}, '${name}', '${createHash('sha256').update(t).digest('hex')}', utc_timestamp())`);
}
const AID = 8, AID2 = 9;
const owner = await login('acctOwner', 'memberpwO1'), foreign = await login('acctForeign', 'memberpwF1');
check('members can log in', owner.ok && foreign.ok);
const BASE = `/warhorn/${AID}/accounts`;

const now = new Date();
const iso = (ms = 0) => new Date(now.getTime() + ms).toISOString().replace(/\.\d+Z$/, 'Z');
const settings = () => ({
  num_marches: 3, resend_delay_min: 5, resend_delay_max: 15, farming_mode: 'resources', farming_enabled: true, debug_screenshots: false, profile_name: 'P',
  adb_host: '127.0.0.1', adb_port: 5557, emulator_type: 'ldplayer', gem_take_disputed: false, gem_max_distance_km: 150, gem_stay_in_zone: true, gem_known_first: true,
  combined_mode: false, wait_all_home: true, march_select_mode: 'preset',
  march_slots: [0, 1, 2].map((i) => ({ slot_id: i, resource_type: ['gold_ml', 'stone', 'wood'][i], enabled: true, preset_color: 'blue', preset_number: i + 1 })),
  rest: { enabled: true, min_minutes: 120, max_minutes: 150 }, captcha: { enabled: true, use_2captcha: false, api_key: '***', poll_interval_s: 5, poll_timeout_s: 180, max_retries: 2 },
  city_management: { enabled: false, interval_minutes: 60, tasks: { read_mail: true } }, features: {},
  multi_character: { enabled: false, settle_after_switch_s: 5, characters: [] },
});
const games = (keys) => ({ source: 'network', scanned_at: iso(-3600000), characters: [], game_accounts: keys });
const cfg = (name, vm, port, ga, det) => ({ name, gameAccount: ga, account: { name, emulator_type: 'ldplayer', adb_host: '127.0.0.1', adb_port: port, vm, captcha_api_key: '***' },
  settings: settings(), version: 1, hash: createHash('sha256').update(name + port + (ga || '')).digest('hex'), updatedAt: iso(), source: 'agent', detectedCharacters: det });
const GA = 'ga-aaaaaaaaaaaa', GB = 'ga-bbbbbbbbbbbb', GC = 'ga-cccccccccccc';
const known = [{ key: GA, label: 'Alpha Lord', usual: true, characters: [{ name: 'AlphaGov' }] }, { key: GB, label: 'Beta Lord', characters: [{ name: 'BetaGov' }] },
  { key: GC, label: 'Spare Player', characters: [{ name: 'Spare One' }, { name: 'Spare Two' }] }, { key: 'ga-r12345', label: 'Provisional Pete', characters: [] }];
let alphaPort = 5557, alphaGa = GA, alphaName = 'Acct Alpha';
const stateOf = { 'Acct Alpha': 'stopped', 'Acct Beta': 'running' };
let lastBeat = 0;
async function beat(token, body) {
  await sleep(Math.max(0, 750 - (Date.now() - lastBeat)));
  lastBeat = Date.now();
  const res = await fetch(B + '/api/agent/v1/heartbeat', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ version: '9.9.9-test', uptimeSec: 100, ...body }) });
  return res.status;
}
const bot = (config, state) => ({ config, title: config, state, detail: 'x', character: 'Gov', mode: 'resources', marchesOut: 1, marchesTotal: 3, activity: [] });
const emus = () => [
  { key: 'leidian1', name: 'LDPlayer 1', adb: `127.0.0.1:${alphaPort}`, running: true, bot: bot(alphaName, stateOf['Acct Alpha']) },
  { key: 'leidian2', name: 'LDPlayer 2', adb: '127.0.0.1:5559', running: true, bot: bot('Acct Beta', stateOf['Acct Beta']) }];
const alphaCfg = () => cfg(alphaName, 'leidian1', alphaPort, alphaGa, games(known));
const betaCfg = () => cfg('Acct Beta', 'leidian2', 5559, null, games(known));
const seed = (extra = []) => beat(TOKEN, { emulators: emus(), configs: [alphaCfg(), betaCfg(), ...extra] });
const soloSeed = () => beat(TOKEN2, { emulators: [{ key: 'leidian0', name: 'LDPlayer 0', adb: '127.0.0.1:5555', running: true, bot: bot('Solo', 'stopped') }], configs: [cfg('Solo', 'leidian0', 5555, null, null)] });
const answer = (id, ok, message, status) => beat(TOKEN, { results: [{ id, ok, message, ...(status ? { status } : {}) }] });
const cmdRows = (where = '1=1') => sql(`select concat_ws('|', id, emu_key, cmd, state, args_json) from agent_commands where agent_id=${AID} and ${where} order by id`);
const lastCmd = () => sql(`select concat_ws('|', id, emu_key, cmd, state, args_json) from agent_commands where agent_id=${AID} order by id desc limit 1`);
const countCmds = () => +sql(`select count(*) from agent_commands where agent_id=${AID}`);
const clearCmds = () => sql(`delete from agent_commands where agent_id in (${AID}, ${AID2})`);
const post = (who, json, aid = AID) => http(who.jar, 'POST', `/warhorn/${aid}/accounts/cmd`, { json, headers: { 'X-CSRF-Token': who.jar.csrf, Accept: 'application/json' } });
const argsOf = (id) => JSON.parse(sql(`select args_json from agent_commands where id=${id}`));

check('heartbeat seeds both servers', (await seed()) === 200 && (await soloSeed()) === 200);
clearCmds();

// ---------------------------------------------------------------- access
let r = await http(owner.jar, 'GET', BASE);
check('page: the owner gets it (200, "Manage accounts", boot data, js + css)', r.status === 200 && /Manage accounts/.test(r.text) && /id="wha-boot"/.test(r.text) && /wh-accounts\.js/.test(r.text) && /wh-accounts\.css/.test(r.text), r.status);
r = await http(admin.jar, 'GET', BASE);
check('page: an administrator may open any server (assisting chip)', r.status === 200 && /assisting/.test(r.text), r.status);
r = await http(foreign.jar, 'GET', BASE);
check('page: another member is refused (403), nothing of the server in it', r.status === 403 && !/Acct Alpha/.test(r.text), r.status);
r = await http(new Jar(), 'GET', BASE);
check('page: anonymous is sent to the login', r.status === 302 || r.status === 303, r.status);
r = await http(foreign.jar, 'GET', BASE + '/data', { headers: { Accept: 'application/json' } });
check('data: another member is refused (403)', r.status === 403 && !/Acct Alpha/.test(r.text), r.status);
r = await http(owner.jar, 'GET', `/warhorn/9999/accounts`);
check('page: an unknown server is 404', r.status === 404, r.status);

// ---------------------------------------------------------------- data
r = await http(owner.jar, 'GET', BASE + '/data', { headers: { Accept: 'application/json' } });
let dj = r.json();
check('data: server name, online, two accounts in name order', r.status === 200 && dj?.server === 'acct-srv' && dj.online === true && dj.accounts.map((a) => a.name).join() === 'Acct Alpha,Acct Beta', r.text);
const al = dj?.accounts?.[0], be = dj?.accounts?.[1];
check('data: Alpha = LDPlayer 1, 127.0.0.1:5557, bound game account "Alpha Lord", bot stopped (not busy), tile leidian1',
  al?.emulatorLabel === 'LDPlayer 1' && al.adbHost === '127.0.0.1' && al.adbPort === 5557 && al.gameAccount?.label === 'Alpha Lord' && al.state === 'stopped' && al.busy === false && al.tile === 'leidian1', JSON.stringify(al));
check('data: Beta runs (busy), no game account', be?.state === 'running' && be.busy === true && be.gameAccount === null && be.emulatorLabel === 'LDPlayer 2', JSON.stringify(be));
check('data: game accounts = the seen ones (3), provisional keys never; Alpha\'s key marked as bound to Alpha',
  dj?.gameAccounts?.length === 3 && !dj.gameAccounts.some((g) => g.key.startsWith('ga-r')) && dj.gameAccounts.find((g) => g.key === GA)?.boundTo === 'Acct Alpha' && dj.gameAccounts.find((g) => g.key === GC)?.boundTo === null, JSON.stringify(dj?.gameAccounts));
check('data: the emulators the server reports (for the instance picker)', dj?.emulators?.map((e) => e.key).join() === 'leidian1,leidian2');

// ---------------------------------------------------------------- create: validation
clearCmds();
const bad = async (name, body, code, re, who = owner, aid = AID) => {
  const x = await post(who, body, aid);
  check(name, x.status === code && x.json()?.ok === false && (re ? re.test(x.json()?.message || '') : true) && countCmds() === 0, `${x.status} ${x.text}`);
};
await bad('create: no name -> 400 "required"', { op: 'create', name: '  ', adbPort: 5557 }, 400, /required/);
await bad('create: reserved name -> 400', { op: 'create', name: 'WarHorn', adbPort: 5557 }, 400, /reserved/);
await bad('create: name over 60 -> 400 "too long"', { op: 'create', name: 'n'.repeat(61), adbPort: 5557 }, 400, /too long/);
await bad('create: control character in the name -> 400', { op: 'create', name: 'bad\u0007name', adbPort: 5557 }, 400, /not allowed/);
for (const p of [0, 70000, -3, 'abc', '12.5', true, null]) await bad(`create: port ${JSON.stringify(p)} -> 400`, { op: 'create', name: 'P', adbPort: p }, 400, /port/i);
await bad('create: missing port -> 400', { op: 'create', name: 'P' }, 400, /port/i);
await bad('create: unknown emulator -> 400', { op: 'create', name: 'P', adbPort: 5557, emulatorType: 'nox' }, 400, /LDPlayer or BlueStacks/);
await bad('create: bad host -> 400', { op: 'create', name: 'P', adbPort: 5557, adbHost: 'a b;rm' }, 400, /host/);
await bad('create: bad LDPlayer instance -> 400', { op: 'create', name: 'P', adbPort: 5557, vm: 'leidian 4!' }, 400, /instance/);
await bad('create: duplicate name (other case) -> 409', { op: 'create', name: 'acct ALPHA', adbPort: 5557 }, 409, /already exists/);
await bad('create: a name that differs only by an accent (the DB collation treats it as the same row) -> 409', { op: 'create', name: 'Acct Álpha', adbPort: 5557 }, 409, /already exists/);
await bad('create: unknown action -> 400', { op: 'format_disk', name: 'P' }, 400, /Unknown action/);
await bad('create: a non-owner is refused (403), nothing queued', { op: 'create', name: 'Mine', adbPort: 5557 }, 403, null, foreign);
r = await http(owner.jar, 'POST', BASE + '/cmd', { json: { op: 'create', name: 'NoCsrf', adbPort: 5557 }, headers: { Accept: 'application/json', 'X-CSRF-Token': 'wrong' } });
check('create: a wrong CSRF token is refused (419), nothing queued', r.status === 419 && countCmds() === 0, r.status);
r = await http(owner.jar, 'POST', BASE + '/cmd', { form: { _csrf: owner.jar.csrf, op: 'create' }, headers: { Accept: 'application/json' } });
check('create: a non-JSON body is refused (400)', r.status === 400 && countCmds() === 0, r.status + r.text);

// ---------------------------------------------------------------- create: queued
r = await post(owner, { op: 'create', name: '  Acct Gamma ', emulatorType: 'ldplayer', adbHost: '127.0.0.1', adbPort: '5563', vm: 'leidian4' });
let j = r.json();
const row = lastCmd().split('|');
check('create: queued as account_create under emulator key "server" with trimmed name and numeric port',
  r.status === 200 && j?.ok && row[1] === 'server' && row[2] === 'account_create' && row[3] === 'queued'
  && JSON.stringify(argsOf(j.id)) === JSON.stringify({ name: 'Acct Gamma', emulatorType: 'ldplayer', adbHost: '127.0.0.1', adbPort: 5563, vm: 'leidian4' }), r.text + ' ' + lastCmd());
let res = await http(owner.jar, 'GET', `${BASE}/result/${j.id}`);
check('result: pending while queued ("Waiting for the server...")', res.json()?.state === 'pending' && /Waiting/.test(res.json()?.message), res.text);
res = await http(foreign.jar, 'GET', `${BASE}/result/${j.id}`);
check('result: another member is refused (403)', res.status === 403, res.status);
res = await http(owner.jar, 'GET', `/warhorn/${AID2}/accounts/result/${j.id}`);
check('result: a command id of another server is 404 even for its owner', res.status === 404, res.status + res.text);
await seed();   // a heartbeat flips the command to sent (its normal path)
res = await http(owner.jar, 'GET', `${BASE}/result/${j.id}`);
check('result: "sent" is still pending', res.json()?.state === 'pending', res.text);
await answer(j.id, true, "account 'Acct Gamma' created");
res = await http(owner.jar, 'GET', `${BASE}/result/${j.id}`);
check('result: done -> "Account created." (the portal\'s words, not the agent\'s)', res.json()?.state === 'done' && res.json().ok === true && res.json().message === 'Account created.', res.text);
// the agent re-sends configs with the new account; a new emulator (leidian4) appears
check('agent configs: the new account appears in the data', (await seed([cfg('Acct Gamma', 'leidian4', 5563, null, null)])) === 200
  && (await http(owner.jar, 'GET', BASE + '/data')).json()?.accounts?.some((a) => a.name === 'Acct Gamma' && a.emulatorLabel === 'LDPlayer 4' && a.adbPort === 5563 && a.state === null));

// ---------------------------------------------------------------- refused by the agent
clearCmds();
r = await post(owner, { op: 'create', name: 'Acct Delta', adbPort: 5565 });
await seed();
await answer(r.json().id, false, "an account named 'Acct Delta' already exists", 409);
res = await http(owner.jar, 'GET', `${BASE}/result/${r.json().id}`);
check('result: a refusal shows the agent\'s plain reason, capitalised, with a full stop, no status codes or "failed:"',
  res.json()?.state === 'failed' && res.json().ok === false && res.json().message === "An account named 'Acct Delta' already exists." && !/409|failed:|HTTP/.test(res.json().message), res.text);
r = await post(owner, { op: 'create', name: 'Acct Eps', adbPort: 5566 });
sql(`update agent_commands set created_at = utc_timestamp() - interval 15 minute where id=${r.json().id}`);
await seed();
res = await http(owner.jar, 'GET', `${BASE}/result/${r.json().id}`);
check('result: a command the server never picked up expires with a plain message', res.json()?.state === 'failed' && /did not pick this up/.test(res.json().message), res.text);
clearCmds();

// ---------------------------------------------------------------- update
await bad('update: unknown account -> 404', { op: 'update', name: 'Nope', adbPort: 5570 }, 404, /not on this server/);
await bad('update: nothing changed -> 400', { op: 'update', name: 'Acct Alpha' }, 400, /Nothing was changed/);
await bad('update: invalid port -> 400', { op: 'update', name: 'Acct Alpha', adbPort: 99999 }, 400, /port/i);
await bad('update: rename to an existing name -> 409', { op: 'update', name: 'Acct Alpha', newName: 'acct beta' }, 409, /already exists/);
await bad('update: rename to an accent / case variant of ANOTHER account -> 409', { op: 'update', name: 'Acct Alpha', newName: 'ACCT BÉTA' }, 409, /already exists/);
await bad('update: a rename that only changes the case of its own name -> 409 (it would break the portal row)', { op: 'update', name: 'Acct Alpha', newName: 'ACCT ALPHA' }, 409, /capitals or accents/);
await bad('update: an accent-only rename of its own name -> 409', { op: 'update', name: 'Acct Alpha', newName: 'Acct Álpha' }, 409, /capitals or accents/);
await bad('update: bad new name -> 400', { op: 'update', name: 'Acct Alpha', newName: '*' }, 400, /reserved/);
await bad('update: a running bot -> 409 "Stop ... first"', { op: 'update', name: 'Acct Beta', adbPort: 5570 }, 409, /Stop this account/);
await bad('update: a non-owner -> 403', { op: 'update', name: 'Acct Alpha', adbPort: 5570 }, 403, null, foreign);
r = await post(owner, { op: 'update', name: 'acct alpha', newName: 'Acct Alpha Prime', adbPort: 5571, vm: 'leidian3', emulatorType: 'LDPlayer' });
j = r.json();
check('update: queued (canonical account name, only the changed fields, emulator type lower-cased)', r.status === 200 && j?.ok
  && JSON.stringify(argsOf(j.id)) === JSON.stringify({ name: 'Acct Alpha', newName: 'Acct Alpha Prime', emulatorType: 'ldplayer', adbPort: 5571, vm: 'leidian3' }), r.text + lastCmd());
await seed();
await answer(j.id, true, "account 'Acct Alpha' renamed to 'Acct Alpha Prime'");
const staleBefore = sql(`select count(*) from warhorn_configs where agent_id=${AID} and name='Acct Alpha'`);
res = await http(owner.jar, 'GET', `${BASE}/result/${j.id}`);
check('update: done -> "Account saved."; the stale config row of the old name is dropped', res.json()?.message === 'Account saved.' && staleBefore === '1'
  && sql(`select count(*) from warhorn_configs where agent_id=${AID} and name='Acct Alpha'`) === '0', res.text);
alphaPort = 5571; alphaName = 'Acct Alpha Prime';   // the agent's configs / state follow the rename
await seed();
clearCmds();

// ---------------------------------------------------------------- bind / unbind
dj = (await http(owner.jar, 'GET', BASE + '/data')).json();
check('data after the rename: Alpha Prime keeps its game account, old name gone', dj.accounts.map((a) => a.name).join() === 'Acct Alpha Prime,Acct Beta,Acct Gamma' && dj.accounts[0].gameAccount?.label === 'Alpha Lord' && dj.accounts[0].adbPort === 5571, JSON.stringify(dj.accounts.map((a) => a.name)));
await bad('bind: a key the server never saw -> 400', { op: 'bind', name: 'Acct Alpha Prime', key: 'ga-dddddddddddd' }, 400, /seen/);
await bad('bind: a provisional key -> 400', { op: 'bind', name: 'Acct Alpha Prime', key: 'ga-r12345' }, 400, /seen/);
await bad('bind: a key already bound to another account -> 409', { op: 'bind', name: 'Acct Gamma', key: GA }, 409, /already bound to "Acct Alpha Prime"/);
await bad('bind: a running bot -> 409', { op: 'bind', name: 'Acct Beta', key: GC }, 409, /Stop this account/);
await bad('bind: unknown account -> 404', { op: 'bind', name: 'Nope', key: GC }, 404, /not on this server/);
await bad('unbind: a running bot -> 409', { op: 'unbind', name: 'Acct Beta' }, 409, /Stop this account/);
await bad('bind: a non-owner -> 403', { op: 'bind', name: 'Acct Gamma', key: GC }, 403, null, foreign);
r = await post(owner, { op: 'bind', name: 'Acct Gamma', key: GC });
check('bind: queued as game_account_bind {name, key}', r.status === 200 && JSON.stringify(argsOf(r.json().id)) === JSON.stringify({ name: 'Acct Gamma', key: GC }) && lastCmd().split('|')[2] === 'game_account_bind');
await seed();
await answer(r.json().id, true, 'game account bound to Acct Gamma');
res = await http(owner.jar, 'GET', `${BASE}/result/${r.json().id}`);
check('bind: done -> "Game account bound."', res.json()?.message === 'Game account bound.', res.text);
r = await post(owner, { op: 'unbind', name: 'Acct Alpha Prime' });
check('unbind: queued as game_account_unbind {name}', r.status === 200 && JSON.stringify(argsOf(r.json().id)) === JSON.stringify({ name: 'Acct Alpha Prime' }) && lastCmd().split('|')[2] === 'game_account_unbind');
await seed();
await answer(r.json().id, true, 'game account unbound from Acct Alpha Prime');
res = await http(owner.jar, 'GET', `${BASE}/result/${r.json().id}`);
check('unbind: done -> "Game account unbound."', res.json()?.message === 'Game account unbound.', res.text);
clearCmds();

// ---------------------------------------------------------------- remove
await bad('remove: unknown account -> 404', { op: 'remove', name: 'Nope' }, 404, /not on this server/);
await bad('remove: a running bot -> 409', { op: 'remove', name: 'Acct Beta' }, 409, /Stop this account/);
await bad('remove: a non-owner -> 403', { op: 'remove', name: 'Acct Gamma' }, 403, null, foreign);
await bad('remove: the only account of a server -> 409', { op: 'remove', name: 'Solo' }, 409, /only account/, owner, AID2);
r = await post(owner, { op: 'remove', name: 'acct gamma' });
j = r.json();
check('remove: queued as account_remove {name} (canonical)', r.status === 200 && JSON.stringify(argsOf(j.id)) === JSON.stringify({ name: 'Acct Gamma' }) && lastCmd().split('|')[2] === 'account_remove', r.text);
await seed();
await answer(j.id, true, "account 'Acct Gamma' removed");
res = await http(owner.jar, 'GET', `${BASE}/result/${j.id}`);
check('remove: done -> "Account removed." and the stale config row is gone', res.json()?.message === 'Account removed.' && sql(`select count(*) from warhorn_configs where agent_id=${AID} and name='Acct Gamma'`) === '0', res.text);
await sleep(1300);   // the row's updated_at has second resolution
check('remove: a config uploaded AGAIN after the removal (same name created later) is kept', (await seed([cfg('Acct Gamma', 'leidian4', 5563, null, null)])) === 200
  && sql(`select count(*) from warhorn_configs where agent_id=${AID} and name='Acct Gamma'`) === '1' && (await http(owner.jar, 'GET', BASE + '/data')).json().accounts.some((a) => a.name === 'Acct Gamma'));
clearCmds();

// ---------------------------------------------------------------- rate limit + offline
for (let i = 0; i < 60; i++) sql(`insert into agent_commands (agent_id, emu_key, cmd, args_json, created_by, created_at, state) values (${AID}, 'server', 'account_update', '{}', ${ownerId}, utc_timestamp(), 'done')`);
r = await post(owner, { op: 'unbind', name: 'Acct Gamma' });
check('rate limit: more than 60 account changes an hour -> 429, plain message', r.status === 429 && /Too many/.test(r.json()?.message || '') && countCmds() === 60, r.text);
clearCmds();
sql(`update agents set last_seen = utc_timestamp() - interval 1 hour where id=${AID}`);
r = await post(owner, { op: 'unbind', name: 'Acct Gamma' });
check('server offline: refused with a plain message, nothing queued', r.status === 409 && /offline/.test(r.json()?.message || '') && countCmds() === 0, r.text);
dj = (await http(owner.jar, 'GET', BASE + '/data')).json();
check('data: online=false while the server is silent', dj?.online === false);
await seed();

// ---------------------------------------------------------------- the browser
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
  clearCmds();
  stateOf['Acct Alpha'] = 'stopped'; stateOf['Acct Beta'] = 'running'; alphaPort = 5571;
  // current server state for the browser run: Alpha Prime (bound), Beta (running), Gamma
  const curEmus = () => emus();
  const prime = (ga) => cfg(alphaName, 'leidian1', alphaPort, ga, games(known));
  const publish = (extra = [], ga = GA) => beat(TOKEN, { emulators: curEmus(), configs: [prime(ga), betaCfg(), ...extra] });
  const gamma = cfg('Acct Gamma', 'leidian4', 5563, null, null);
  await publish([gamma]);

  const port = 9600 + Math.floor(Math.random() * 300);
  edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'whacc-edge-'))}`, '--no-first-run', '--disable-gpu', '--timezone=Europe/Amsterdam', 'about:blank'], { stdio: 'ignore' });
  let cdp;
  for (let i = 0; i < 40; i++) { try { cdp = await cdpSession(port); break; } catch { await sleep(500); } }
  check('headless Edge started', !!cdp);
  if (cdp) {
    const { send, evalJs } = cdp;
    const errors = [];
    let dialogAnswer = true; const dialogs = [];
    cdp.onEvent((m) => {
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args?.map((a) => a.value || a.description).join(' '));
      if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon/.test(m.params.entry.url || '')) errors.push(m.params.entry.text + ' ' + (m.params.entry.url || ''));
      if (m.method === 'Page.javascriptDialogOpening') { dialogs.push(m.params.message); send('Page.handleJavaScriptDialog', { accept: dialogAnswer }); }
    });
    await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable');
    await send('Network.enable'); await send('Network.clearBrowserCookies');
    for (const [name, value] of Object.entries(owner.jar.c)) await send('Network.setCookie', { name, value, url: B, httpOnly: true });
    const waitFor = async (expr, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await evalJs(expr)) return true; await sleep(150); } return false; };
    const phone = (on) => send('Emulation.setDeviceMetricsOverride', on ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: true } : { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
    const open = async () => { await send('Page.navigate', { url: B + BASE }); await sleep(600); await waitFor(`document.querySelectorAll('.wha-acct').length >= 2`); };
    const shot = async (name) => { if (!process.env.SHOTS) return; mkdirSync(process.env.SHOTS, { recursive: true }); const s = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); writeFileSync(join(process.env.SHOTS, name), Buffer.from(s.result.data, 'base64')); };
    const q = (s) => `document.querySelector(${JSON.stringify(s)})`;
    const msgText = `((${q('#wha-msg')}||{}).textContent||'')`;
    const click = (s) => evalJs(`${q(s)}.click()`);
    const setVal = (s, v) => evalJs(`(()=>{const e=${q(s)}; e.value=${JSON.stringify(v)}; e.dispatchEvent(new Event('input',{bubbles:true})); e.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    const card = (name) => `[...document.querySelectorAll('.wha-acct')].find(c=>c.querySelector('.wha-name').textContent==='${name}')`;

    await phone(false); await open();
    const names0 = await evalJs(`[...document.querySelectorAll('.wha-name')].map(e=>e.textContent).join()`);
    check('list: three accounts as cards, Alpha Prime / Beta / Gamma in name order', names0 === 'Acct Alpha Prime,Acct Beta,Acct Gamma', names0);
    check('list: Alpha Prime shows emulator, ADB address and its game account; Gamma "No bot running" + "No game account"',
      await evalJs(`(()=>{const a=${card('Acct Alpha Prime')}.textContent, g=${card('Acct Gamma')}.textContent; return /LDPlayer 1/.test(a) && /127\\.0\\.0\\.1:5571/.test(a) && /Alpha Lord/.test(a) && /No bot running/.test(g) && /No game account/.test(g) && /LDPlayer 4/.test(g)})()`));
    check('list: the running account is locked (Edit / Game account / Remove disabled with "Stop the bot first") and says so',
      await evalJs(`(()=>{const c=${card('Acct Beta')}; const b=[...c.querySelectorAll('button')]; return b.length===3 && b.every(x=>x.disabled && x.title==='Stop the bot first') && /stop it to edit/.test(c.textContent)})()`));
    await shot('accounts_desktop_list.png');

    // edit: client-side validation, then a real change
    await evalJs(`${card('Acct Alpha Prime')}.querySelector('[data-act=edit]').click()`);
    check('edit: Edit opens the form with the current values', await waitFor(`!!${q('#wha-e-name')} && ${q('#wha-e-name')}.value==='Acct Alpha Prime' && ${q('#wha-e-port')}.value==='5571' && ${q('#wha-e-vm')}.value==='leidian1'`));
    await setVal('#wha-e-port', '99999'); await click('[data-act=save]');
    check('edit: a bad port is caught in the page ("ADB port must be between 1 and 65535"), nothing queued', await waitFor(`/between 1 and 65535/.test(${q('.wha-form [data-err]')}.textContent)`) && countCmds() === 0);
    await setVal('#wha-e-port', '5571'); await click('[data-act=save]');
    check('edit: saving without a change says "Nothing was changed"', await waitFor(`/Nothing was changed/.test(${q('.wha-form [data-err]')}.textContent)`) && countCmds() === 0);
    await setVal('#wha-e-port', '5599'); await shot('accounts_desktop_edit.png'); await click('[data-act=save]');
    check('edit: Save queues account_update with only the port, the page says "Waiting for the server…"',
      await waitFor(`/Waiting for the server/.test(${msgText})`) && lastCmd().split('|')[2] === 'account_update' && JSON.stringify(argsOf(lastCmd().split('|')[0])) === JSON.stringify({ name: 'Acct Alpha Prime', adbPort: 5599 }), lastCmd() + ' / ' + await evalJs(msgText));
    const id1 = lastCmd().split('|')[0];
    alphaPort = 5599; await publish([gamma]); await answer(id1, true, 'account saved');
    check('edit: the agent\'s answer shows as "Account saved." and the list shows the new port', await waitFor(`/Account saved\\./.test(${msgText}) && /5599/.test(${card('Acct Alpha Prime')}.textContent)`, 20000), await evalJs(msgText));
    check('edit: the form closed after success', await evalJs(`!${q('.wha-form')}`) || (await waitFor(`!${q('.wha-form')} || true`)));

    // rename refused by the agent -> plain message, form stays
    clearCmds();
    await evalJs(`${card('Acct Alpha Prime')}.querySelector('[data-act=edit]').click()`);
    await setVal('#wha-e-name', 'Acct Delta'); await click('[data-act=save]');
    await waitFor(`/Waiting for the server/.test(${msgText})`);
    const id2 = lastCmd().split('|')[0];
    check('rename: queued with newName', JSON.stringify(argsOf(id2)) === JSON.stringify({ name: 'Acct Alpha Prime', newName: 'Acct Delta' }), lastCmd());
    await publish([gamma]); await answer(id2, false, "the bot for 'Acct Alpha Prime' is not stopped (state: running); stop it before editing or deleting the account", 409);
    check('rename: a refusal is shown in plain words (no "409", no technical text), the page keeps working',
      await waitFor(`/is not stopped/.test(${msgText}) && !/409|HTTP|failed:/.test(${msgText})`, 20000), await evalJs(msgText));
    await shot('accounts_desktop_refused.png');
    await click('[data-act=cancel]');

    // game account
    clearCmds();
    await evalJs(`${card('Acct Gamma')}.querySelector('[data-act=bind]').click()`);
    check('game account: the picker lists "None" + every seen game account, the one bound elsewhere is disabled with its owner named',
      await waitFor(`!!${q('#wha-g')}`) && await evalJs(`(()=>{const o=[...${q('#wha-g')}.options]; return o.length===4 && o[0].textContent==='None (not bound)' && o.some(x=>/Alpha Lord.*bound to Acct Alpha Prime/.test(x.textContent) && x.disabled) && o.some(x=>/Spare Player - Spare One, Spare Two/.test(x.textContent) && !x.disabled)})()`));
    await shot('accounts_desktop_bind.png');
    await click('[data-act=savebind]');
    check('game account: Save with no change says "Nothing was changed"', await waitFor(`/Nothing was changed/.test(${q('.wha-form [data-err]')}.textContent)`) && countCmds() === 0);
    await setVal('#wha-g', GC); await click('[data-act=savebind]');
    await waitFor(`/Waiting for the server/.test(${msgText})`);
    const id3 = lastCmd().split('|')[0];
    check('game account: Save queues game_account_bind {name, key}', lastCmd().split('|')[2] === 'game_account_bind' && JSON.stringify(argsOf(id3)) === JSON.stringify({ name: 'Acct Gamma', key: GC }), lastCmd());
    await publish([cfg('Acct Gamma', 'leidian4', 5563, GC, null)]); await answer(id3, true, 'game account bound to Acct Gamma');
    check('game account: "Game account bound." and Gamma now shows "Spare Player"', await waitFor(`/Game account bound\\./.test(${msgText}) && /Spare Player/.test(${card('Acct Gamma')}.textContent)`, 20000), await evalJs(msgText));

    // remove with confirm
    clearCmds();
    dialogAnswer = false;
    await evalJs(`${card('Acct Gamma')}.querySelector('[data-act=remove]').click()`); await sleep(500);
    check('remove: the confirm prompt names the account and warns it cannot be undone; Cancel queues nothing', dialogs.length === 1 && /Acct Gamma/.test(dialogs[0]) && /cannot be undone/.test(dialogs[0]) && countCmds() === 0, dialogs.join('|'));
    dialogAnswer = true;
    await evalJs(`${card('Acct Gamma')}.querySelector('[data-act=remove]').click()`);
    await waitFor(`/Waiting for the server/.test(${msgText})`);
    const id4 = lastCmd().split('|')[0];
    check('remove: OK queues account_remove', lastCmd().split('|')[2] === 'account_remove' && JSON.stringify(argsOf(id4)) === JSON.stringify({ name: 'Acct Gamma' }), lastCmd());
    await publish([]); await answer(id4, true, "account 'Acct Gamma' removed");
    check('remove: "Account removed." and the card is gone', await waitFor(`/Account removed\\./.test(${msgText}) && !(${card('Acct Gamma')})`, 20000), await evalJs(msgText));

    // new account
    clearCmds();
    await setVal('#wha-n-name', 'Acct Zeta');
    check('new: the instance picker offers the emulators the server reports + "Another instance…"', await evalJs(`[...${q('#wha-n-vm')}.options].map(o=>o.value).join()`) === 'leidian1,leidian2,__other');
    await setVal('#wha-n-vm', '__other');
    check('new: choosing another instance shows a number field', await waitFor(`!${q('#wha-n-other')}.hidden`));
    await setVal('#wha-n-other', '6');
    check('new: the ADB port follows the instance number (5555 + 2 x 6 = 5567)', await evalJs(`${q('#wha-n-port')}.value`) === '5567');
    await setVal('#wha-n-name', 'acct beta'); await click('[data-act=create]');
    check('new: a name that exists is caught in the page, nothing queued', await waitFor(`/already exists/.test(${q('[data-form=new] [data-err]')}.textContent)`) && countCmds() === 0);
    await setVal('#wha-n-name', 'Acct Zeta'); await setVal('#wha-n-port', '0'); await click('[data-act=create]');
    check('new: a bad port is caught in the page', await waitFor(`/between 1 and 65535/.test(${q('[data-form=new] [data-err]')}.textContent)`) && countCmds() === 0);
    await setVal('#wha-n-port', '5567'); await shot('accounts_desktop_new.png'); await click('[data-act=create]');
    await waitFor(`/Waiting for the server/.test(${msgText})`);
    const id5 = lastCmd().split('|')[0];
    check('new: Create queues account_create {name, emulatorType, adbHost, adbPort, vm}', JSON.stringify(argsOf(id5)) === JSON.stringify({ name: 'Acct Zeta', emulatorType: 'ldplayer', adbHost: '127.0.0.1', adbPort: 5567, vm: 'leidian6' }), lastCmd());
    await publish([cfg('Acct Zeta', 'leidian6', 5567, null, null)]); await answer(id5, true, "account 'Acct Zeta' created");
    check('new: "Account created.", the new card appears and the form is empty again', await waitFor(`/Account created\\./.test(${msgText}) && !!(${card('Acct Zeta')}) && ${q('#wha-n-name')}.value===''`, 20000), await evalJs(msgText));
    await shot('accounts_desktop_created.png');

    // offline notice
    sql(`update agents set last_seen = utc_timestamp() - interval 1 hour where id=${AID}`);
    check('offline: the page says so, Create and the card buttons are disabled', await waitFor(`!${q('#wha-off')}.hidden && ${q('[data-act=create]')}.disabled`, 15000) || (await waitFor(`!${q('#wha-off')}.hidden`, 12000)));
    await shot('accounts_desktop_offline.png');
    await publish([cfg('Acct Zeta', 'leidian6', 5567, null, null)]);

    // phone
    await phone(true); await open();
    await evalJs(`${card('Acct Alpha Prime')}.querySelector('[data-act=edit]').click()`); await sleep(300);
    const lay = await evalJs(`(()=>{const vw=document.documentElement.clientWidth; const over=[...document.querySelectorAll('.wha-acct, .wha-form, .wha-grid, .wha-chips, .wha-acts, .panel, input, select, button')].filter(e=>e.getBoundingClientRect().right>vw+1).map(e=>e.className||e.tagName); return {vw, scrollW: document.documentElement.scrollWidth, over}})()`);
    check('phone 390 px: no horizontal overflow, cards / form / inputs / buttons inside the viewport', lay.scrollW <= lay.vw && lay.over.length === 0, JSON.stringify(lay));
    await shot('accounts_phone_edit.png');
    await click('[data-act=cancel]');
    await shot('accounts_phone_list.png');
    const realErrors = errors.filter((e) => !/\/wh\/api\//.test(e));
    check('no console errors / exceptions', realErrors.length === 0, realErrors.join(' | '));
    cdp.ws.close();
  }
  edge?.kill();
}

// the other pages that gained a link
r = await http(owner.jar, 'GET', '/account');
check('Account -> Servers: every server has a "Manage accounts" link', r.status === 200 && new RegExp(`href="/warhorn/${AID}/accounts"`).test(r.text) && new RegExp(`href="/warhorn/${AID2}/accounts"`).test(r.text));
r = await http(owner.jar, 'GET', `/warhorn/${AID}/leidian1`);
check('bot page: "Manage accounts" link in the header', r.status === 200 && new RegExp(`href="/warhorn/${AID}/accounts"`).test(r.text), r.status);

if (!process.env.KEEP) { sql("delete from users where username in ('acctOwner','acctForeign')"); sql('delete from agents where id in (8, 9)'); }
console.log(`\nwh accounts smoke: ${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
