// Smoke test for the scoped Warhorn data READ proxy (/wh/api/d/... and /wh/api/bot/<agent>/<emu>/d/...; src/warhorn_view.php) against
// the LOCAL stack. Never the live site. Needs the data service running with an import of real data for agents 1 and 2 (header of
// smoke-stats.mjs; Phase C used database warhorn_portal_test, service on :5091, apiKey in C:/tmp/phasec/key.txt) and
// config.json "warhorn_data" pointing at it.   node .claude/skills/portal-local-test/scripts/smoke-wh-data.mjs
// Creates members datA / datB / datC and agents 1 / 2 / 3 (+ emulators reporting configs) in the scratch DB and removes them again (KEEP=1 keeps them).
//   datA owns agent 1 (emulators ldp1 = "Envillion F3 - F8", ldp2 = "Envillion F2"), datB owns agent 2 ("Env F9 - F12"), datC owns agent 3 (no data).
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';

const B = process.env.B || 'http://127.0.0.1:8088';
const SVC = process.env.WH_DATA || 'http://127.0.0.1:5091';
const T = process.env.TEMP + '/portal-stack';
const CFG = T + '/cfg/config.json';
const KEY = process.env.WH_KEY || JSON.parse(readFileSync(CFG, 'utf8')).warhorn_data?.key || '';
const sql = (q) => execFileSync(T + '/mariadb/bin/mariadb.exe', ['-h127.0.0.1', '-P3399', '-uroot', '-plocaltest', 'rokbot', '-N', '-B', '-e', q], { encoding: 'utf8' }).trim();
let pass = 0, fail = 0;
const check = (name, ok, detail) => { if (ok) pass++; else { fail++; console.log(`FAIL ${name}${detail !== undefined ? '  -> ' + String(detail).slice(0, 300) : ''}`); } };
const setCfg = (patch) => { const c = JSON.parse(readFileSync(CFG, 'utf8')); Object.assign(c, patch); writeFileSync(CFG, JSON.stringify(c)); };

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
  const buf = Buffer.from(await res.arrayBuffer());
  const text = buf.toString('utf8');
  return { status: res.status, text, bytes: buf, type: (res.headers.get('content-type') || '').split(';')[0], headers: res.headers, json: () => { try { return JSON.parse(text); } catch { return null; } } };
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
const cfg0 = JSON.parse(readFileSync(CFG, 'utf8'));
const origWh = cfg0.warhorn_data;
if (!origWh?.key) setCfg({ warhorn_data: { url: SVC, key: KEY } });

// ---------------------------------------------------------------- members, agents, emulators
const admin = await login('admin', 'localadmin1');
check('admin login', admin.ok);
sql("delete from users where username in ('datA','datB','datC')");
sql('delete from agents where id in (1,2,3)');
for (const [u, p] of [['datA', 'memberpwA1'], ['datB', 'memberpwB1'], ['datC', 'memberpwC1']]) {
  await http(admin.jar, 'POST', '/admin/members/save', { form: { _csrf: admin.jar.csrf, id: 0, username: u, display_name: `Data ${u}`, role: 'member', password: p } });
}
const uid = Object.fromEntries(['datA', 'datB', 'datC'].map((u) => [u, sql(`select id from users where username='${u}'`)]));
const emuState = (cfgName) => JSON.stringify({ emu: { name: 'LDPlayer', adb: '127.0.0.1:5557', running: true }, bot: { config: cfgName, state: 'stopped', character: null } });
for (const [id, u, name, emus] of [[1, 'datA', 'data-srv-A', { ldp1: 'Envillion F3 - F8', ldp2: 'Envillion F2' }], [2, 'datB', 'data-srv-B', { ldp1: 'Env F9 - F12' }], [3, 'datC', 'data-srv-C', { ldp1: 'Uncle PewPewPew' }]]) {
  sql(`insert into agents (id, user_id, name, token_hash, created_at) values (${id}, ${uid[u]}, '${name}', '${createHash('sha256').update(randomBytes(16)).digest('hex')}', utc_timestamp())`);
  for (const [emu, c] of Object.entries(emus)) sql(`insert into agent_emulators (agent_id, emu_key, state_json, updated_at) values (${id}, '${emu}', '${emuState(c).replace(/'/g, "''")}', utc_timestamp())`);
}
const A = await login('datA', 'memberpwA1'), Bm = await login('datB', 'memberpwB1'), C = await login('datC', 'memberpwC1');
check('members can log in', A.ok && Bm.ok && C.ok);

const F3 = encodeURIComponent('Envillion F3 - F8'), F2 = encodeURIComponent('Envillion F2'), F9 = encodeURIComponent('Env F9 - F12');
const R = 'from=2026-11-23T00:00:00Z&to=2026-12-01T00:00:00Z&tz=UTC';
const D = (p) => `/wh/api/d/${p}`;
const get = (who, p) => http(who.jar, 'GET', p);

// ---------------------------------------------------------------- auth
const anon = new Jar();
const a1 = await http(anon, 'GET', D('governors'));
check('anonymous -> 401 JSON', a1.status === 401 && a1.json()?.error === 'login', a1.status);
check('anonymous bot-scoped -> 401', (await http(anon, 'GET', '/wh/api/bot/1/ldp1/d/governors')).status === 401);
check('POST refused', (await http(A.jar, 'POST', D('governors'), { form: { _csrf: A.jar.csrf } })).status === 405);

// ---------------------------------------------------------------- owner: every endpoint family answers 200 + JSON
const gov = 'Envillion F3';
const govE = encodeURIComponent(gov);
const fam = [
  [`accounts/${F3}/characters?${R}`, (j) => Array.isArray(j.characters) && j.characters.length >= 6],
  [`accounts/${F3}/presets`, () => true],
  [`accounts/${F3}/characters/detected`, () => true],
  [`accounts/${F3}/all-home`, (j) => j && typeof j === 'object'],
  [`accounts/${F3}/meta`, (j) => j && typeof j === 'object'],
  [`accounts/${F3}/recommendations?days=7`, (j) => j && typeof j === 'object'],
  [`accounts/${F3}/gem-context`, (j) => j && typeof j === 'object'],
  [`governors/${govE}/marches`, (j) => j && typeof j === 'object'],
  [`governors/${govE}/history?${R}&bucket=day`, (j) => Array.isArray(j.points)],
  [`governors/${govE}/bag`, (j) => Array.isArray(j.categories)],
  [`governors/${govE}/recommendations`, (j) => j && typeof j === 'object'],
  ['advisor/meta', (j) => j && typeof j === 'object'],
  ['game-accounts', (j) => Array.isArray(j) && j.length >= 1],
  ['governors', (j) => Array.isArray(j) && j.length >= 12],
  ['storage', (j) => j && typeof j === 'object'],
  ['map/kingdoms', (j) => j && typeof j === 'object'],
  ['map/2217/nodes?types=gems&sinceHours=72', (j) => j && typeof j === 'object'],
  ['map/2217/cities', (j) => j && typeof j === 'object'],
  ['map/2217/gems/candidates?x=500&y=500&limit=5', (j) => j && typeof j === 'object'],
  ['map/2217/zone?x=500&y=500', (j) => j && typeof j === 'object'],
  ['map/2217/static', (j) => j && typeof j === 'object'],
  ['map/2217/coverage?sinceMin=60', (j) => j && typeof j === 'object'],
  ['map/2217/gem-history?days=7', (j) => j && typeof j === 'object'],
];
for (const [p, ok] of fam) {
  const r = await get(A, D(p));
  check(`owner 200 JSON: ${p.split('?')[0].replace(F3, '<acct>').replace(govE, '<gov>')}`, r.status === 200 && r.type === 'application/json' && ok(r.json() ?? {}), `${r.status} ${r.type} ${r.text.slice(0, 120)}`);
}
const zb = await get(A, D('map/2217/zones.bin'));
check('zones.bin: 200 octet-stream (or 404 JSON when the map variant is unknown)', (zb.status === 200 && zb.type === 'application/octet-stream' && zb.bytes.length > 100) || (zb.status === 404 && zb.type === 'application/json'), `${zb.status} ${zb.type}`);
const nodeList = (await get(A, D('map/2217/nodes?sinceHours=720'))).json();
const nid = Array.isArray(nodeList) ? nodeList[0]?.id : nodeList?.nodes?.[0]?.id;
if (nid) check('map node by id answers', (await get(A, D(`map/2217/nodes/${nid}`))).status === 200);
check('responses are private + no-store', /no-store/.test((await get(A, D('governors'))).headers.get('cache-control') || ''));
const nodeStatic = (await get(A, D('map/2217/nodes/999999999999'))).status;
check('unknown node id -> the service\'s 404 passes through', nodeStatic === 404);

// ---------------------------------------------------------------- bot-scoped
const bot = (a, e, p) => `/wh/api/bot/${a}/${e}/d/${p}`;
const b1 = await get(A, bot(1, 'ldp1', `accounts/${F3}/characters?${R}`));
check('bot-scoped: own emulator config 200', b1.status === 200 && b1.json()?.characters?.length >= 6, b1.status);
check('bot-scoped: another emulator\'s config of the same agent -> 404', (await get(A, bot(1, 'ldp1', `accounts/${F2}/characters?${R}`))).status === 404);
check('bot-scoped: that other emulator works on its own route', (await get(A, bot(1, 'ldp2', `accounts/${F2}/characters?${R}`))).status === 200);
check('bot-scoped: governor 200', (await get(A, bot(1, 'ldp1', `governors/${govE}/bag`))).status === 200);
check('bot-scoped: foreign member on A\'s agent -> 403', (await get(Bm, bot(1, 'ldp1', 'governors'))).status === 403);
check('bot-scoped: unknown emulator -> 404', (await get(A, bot(1, 'nope', 'governors'))).status === 404);
check('bot-scoped: unknown agent -> 404', (await get(A, bot(999, 'ldp1', 'governors'))).status === 404);
check('bot-scoped: admin may use any bot', (await get(admin, bot(1, 'ldp1', `accounts/${F3}/characters?${R}`))).status === 200);

// ---------------------------------------------------------------- ownership: foreign members
const nf = async (who, label, p) => { const r = await get(who, D(p)); check(label, r.status === 404, `${r.status} ${r.text.slice(0, 100)}`); };
await nf(Bm, 'B cannot read A\'s account (config not reported by B\'s agents)', `accounts/${F3}/characters?${R}`);
await nf(Bm, 'B cannot read A\'s other config', `accounts/${F2}/recommendations`);
await nf(Bm, 'B cannot read A\'s account presets', `accounts/${F3}/presets`);
await nf(C, 'C cannot read A\'s account', `accounts/${F3}/characters?${R}`);
await nf(C, 'C cannot read A\'s governor bag', `governors/${govE}/bag`);
await nf(C, 'C cannot read A\'s governor marches', `governors/${govE}/marches`);
await nf(C, 'C cannot read A\'s governor history', `governors/${govE}/history?${R}`);
await nf(C, 'C cannot read A\'s governor recommendations', `governors/${govE}/recommendations`);
await nf(C, 'governor match is exact (a prefix is not enough)', `governors/${encodeURIComponent('Envillion F')}/bag`);
check('B CAN read its own account', (await get(Bm, D(`accounts/${F9}/characters?${R}`))).status === 200);
check('an account name differing only in case resolves to the reported spelling', (await get(A, D(`accounts/${encodeURIComponent('envillion f3 - f8')}/presets`))).status === 200);
const admAcct = await get(admin, D(`accounts/${F3}/characters?${R}`));
check('admin sees every agent\'s accounts', admAcct.status === 200);
check('admin: unknown account -> 404', (await get(admin, D(`accounts/${encodeURIComponent('No Such Account')}/presets`))).status === 404);
// lists are scoped by the agents the PORTAL derives
const listC = (await get(C, D('governors'))).json();
check('C (agent without data) gets an EMPTY governor list', Array.isArray(listC) && listC.length === 0, JSON.stringify(listC).slice(0, 100));
const listA = (await get(A, D('governors'))).json();
for (const tamper of ['&agents=2', '&agents=all', '&agents=1,2,3', '&agents[]=2', '&Agents=2', `&member=${uid.datB}`]) {
  const r = await get(C, D(`governors?x=1${tamper}`));
  check(`C cannot widen its scope with "${tamper.slice(1)}"`, r.status === 200 && JSON.stringify(r.json()) === '[]', r.text.slice(0, 80));
}
const listATamper = (await get(A, D('governors?agents=3'))).json();
check('A with agents=3 still sees A\'s list', JSON.stringify(listATamper) === JSON.stringify(listA));
const gaC = (await get(C, D(`game-accounts?agents=1`))).json();
check('C game-accounts with agents=1 -> empty', Array.isArray(gaC) && gaC.length === 0);
check('admin governor list = everything (agents=all)', (await get(admin, D('governors'))).json().length >= listA.length);
const noMember = await get(admin, D(`governors?member=${uid.datC}`));
check('admin `member=` is dropped too (still all agents)', noMember.status === 200 && noMember.json().length >= listA.length);

// ---------------------------------------------------------------- review fixes 2026-12-01
{
  // names with ' ( ) ! * (encodeURIComponent leaves them raw): the route must MATCH -> "Unknown account" 404, not "Unknown endpoint"
  const odd = await get(A, D(`accounts/${encodeURIComponent("Jack's (F3)!*")}/presets`));
  check("review: a name with ' ( ) ! * reaches the name check (404 Unknown account, not Unknown endpoint)",
    odd.status === 404 && /Unknown account/.test(odd.text) && !/Unknown endpoint/.test(odd.text), `${odd.status} ${odd.text.slice(0, 80)}`);
  const half = await get(A, D(`accounts/${F3}/recommendations?days=1.5`));
  check('review: days=1.5 -> 400 (whole days only)', half.status === 400, `${half.status}`);
  const zero = await get(A, D(`accounts/${F3}/recommendations?days=0`));
  check('review: days=0 -> 400', zero.status === 400, `${zero.status}`);
  const stM = await get(A, D('storage')), stA = await get(admin, D('storage'));
  check('review: storage for a member hides the whole-schema size (dbBytes null)', stM.status === 200 && stM.json().dbBytes === null, `${stM.status} ${stM.text.slice(0, 80)}`);
  check('review: storage for an admin keeps dbBytes', stA.status === 200 && typeof stA.json().dbBytes === 'number', `${stA.status} ${stA.text.slice(0, 80)}`);
  const nl = await get(A, D(`accounts/${F3}/presets%0A`));
  check('review: a trailing encoded newline does not match a route', nl.status === 404 || nl.status === 400, `${nl.status}`);
}

// ---------------------------------------------------------------- allowlist + traversal + params
const nf2 = async (label, p, ok = [404]) => { const r = await get(A, p); check(label, ok.includes(r.status), `${r.status} ${r.text.slice(0, 100)}`); };
await nf2('path not on the allowlist: health', D('health'));
await nf2('path not on the allowlist: stats/scopes (own proxy)', D('stats/scopes'));
await nf2('path not on the allowlist: static/status', D('static/status'));
await nf2('path not on the allowlist: governor avatar (own route)', D(`governors/${govE}/avatar`));
await nf2('path not on the allowlist: bare account', D(`accounts/${F3}`));
await nf2('path not on the allowlist: accounts list', D('accounts'));
await nf2('path not on the allowlist: map root', D('map'));
await nf2('map kingdom must be numeric', D('map/abc/nodes'));
await nf2('map node id must be numeric', D('map/2217/nodes/abc'));
await nf2('map kingdom too long', D('map/12345678/nodes'));
await nf2('empty rest', '/wh/api/d');
await nf2('traversal: encoded ../ in the account name', D('accounts/..%2f..%2fhealth/characters'));
await nf2('traversal: %2e%2e as the account', D('accounts/%2e%2e/characters'));
await nf2('traversal: literal .. as the account', D('accounts/../characters'));
await nf2('traversal: dotdot after the prefix', D('../health'));
await nf2('encoded slash inside a name', D('accounts/Envillion%2FF3/presets'));
await nf2('encoded backslash inside a name', D('accounts/Envillion%5CF3/presets'));
await nf2('NUL byte in a name', D('governors/Envillion%00F3/bag'));
await nf2('control character in a name', D('governors/Envillion%0AF3/bag'));
await nf2('a name over 100 characters', D(`governors/${'a'.repeat(150)}/bag`));
await nf2('invalid UTF-8 in a name', D('governors/%FF%FE/bag'));
await nf2('double-encoded slash is not decoded twice (name just does not exist)', D('accounts/Envillion%252FF3/presets'));
await nf2('query-ish characters in the path', D('governors/x?agents=all/bag'));
const bad = async (label, p) => { const r = await get(A, D(p)); check(label, r.status === 400, `${r.status} ${r.text.slice(0, 100)}`); };
await bad('bad from -> 400', `accounts/${F3}/characters?from=yesterday`);
await bad('bad tz -> 400', `accounts/${F3}/characters?tz=../../etc`);
await bad('bad bucket -> 400', `governors/${govE}/history?bucket=week`);
await bad('array param -> 400', `accounts/${F3}/recommendations?days[]=7`);
await bad('days out of range -> 400', `accounts/${F3}/recommendations?days=9999`);
await bad('non-numeric x -> 400', 'map/2217/zone?x=abc&y=1');
await bad('limit 0 -> 400', 'map/2217/gems/candidates?x=1&y=1&limit=0');
await bad('exclude must be ids -> 400', 'map/2217/gems/candidates?x=1&y=1&exclude=1,evil');
await bad('includeGone not boolean -> 400', 'map/2217/nodes?includeGone=maybe');
const x = await get(A, D('map/2217/gems/candidates'));
check('missing x/y -> the service\'s 400 passes through', x.status === 400 && /message/.test(x.text), x.text.slice(0, 100));
const unk = await get(A, D(`accounts/${F3}/characters?${R}&evil=1&governor=x`));
const base = await get(A, D(`accounts/${F3}/characters?${R}`));
check('unknown parameters are dropped', unk.status === 200 && JSON.stringify(unk.json().characters.map((c) => c.governor)) === JSON.stringify(base.json().characters.map((c) => c.governor)));
check('the key never reaches the browser', !base.text.includes(KEY) && KEY.length > 16);
check('the service itself refuses a call without the key', (await fetch(SVC + '/api/governors?agents=1')).status === 401);

// ---------------------------------------------------------------- service down / bad key / remote url
const wh = JSON.parse(readFileSync(CFG, 'utf8')).warhorn_data;
setCfg({ warhorn_data: { url: 'http://127.0.0.1:59999', key: wh.key } });
const down = await get(A, D(`accounts/${F3}/characters?${R}`));
check('service down -> 502 friendly', down.status === 502 && /not reachable/.test(down.json()?.message || '') && !/59999|127\.0\.0\.1/.test(down.text), down.text);
const downGov = await get(A, D(`governors/${govE}/bag`));
check('service down on the governor check -> 502', downGov.status === 502, downGov.status);
check('service down: the owner check of an unknown account is still a 404 (no service needed)', (await get(A, D('accounts/Nope/presets'))).status === 404);
setCfg({ warhorn_data: { url: wh.url, key: 'wrong-key' } });
const wk = await get(A, D('governors'));
check('wrong key -> 502 without the key or internals', wk.status === 502 && !/wrong-key|X-Warhorn/.test(wk.text), wk.text);
setCfg({ warhorn_data: { url: 'http://example.com', key: wh.key } });
check('non-loopback service url refused (502)', (await get(A, D('governors'))).status === 502);
setCfg({ warhorn_data: wh });
check('back up after restoring the config', (await get(A, D('governors'))).status === 200);

// ---------------------------------------------------------------- cleanup
if (!process.env.KEEP) { sql("delete from users where username in ('datA','datB','datC')"); sql('delete from agents where id in (1,2,3)'); }
if (origWh) setCfg({ warhorn_data: origWh });
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
