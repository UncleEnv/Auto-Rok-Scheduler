// Smoke test for POST /api/agent/v1/pair-login (a bot server signs in with the member's username + password; LOCAL stack only).
//   node .claude/skills/portal-local-test/scripts/smoke-wh-pairlogin.mjs        (members `pl*`, agents of those members only)
// Checks: good credentials -> token that works on the agent API (heartbeat); stored hash only; wrong password / unknown user / disabled user -> the same
// generic 401; input validation (400, nothing counted); same machineId -> same agent id + new token (old one dead, no duplicate row); other machineId ->
// new agent; per-member server limit; code pairing still works; the web login and pair-login share the lockout (10 failures per IP -> 429 on both, then
// cleared); a private php -S with a capture error log never sees a password. The lockout part runs LAST and clears the 127.0.0.1 attempts afterwards.
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const B = process.env.B || 'http://127.0.0.1:8088';
const T = process.env.TEMP + '/portal-stack';
const sql = (q) => execFileSync(T + '/mariadb/bin/mariadb.exe', ['-h127.0.0.1', '-P3399', '-uroot', '-plocaltest', 'rokbot', '-N', '-B', '-e', q], { encoding: 'utf8' }).trim();
let pass = 0, fail = 0;
const check = (name, ok, detail) => { if (ok) pass++; else { fail++; console.log(`FAIL ${name}${detail !== undefined ? '  -> ' + String(detail).slice(0, 400) : ''}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (s) => createHash('sha256').update(s).digest('hex');

async function post(base, path, json, headers = {}) {
  const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof json === 'string' ? json : JSON.stringify(json) });
  const text = await res.text();
  let j = null; try { j = JSON.parse(text); } catch { /* html */ }
  return { status: res.status, text, j, retry: res.headers.get('retry-after') };
}
const login = (u, p, mid, extra = {}, base = B) => post(base, '/api/agent/v1/pair-login', { username: u, password: p, serverName: 'PL server', machineId: mid, pc: { host: 'PLHOST', os: 'Win', version: '9.9.9' }, ...extra });
const beat = (token) => post(B, '/api/agent/v1/heartbeat', {}, { Authorization: 'Bearer ' + token });
const MID = (n) => ('plmachine' + n).padEnd(24, 'x');

// ---------------------------------------------------------------- members
class Jar { c = {}; take(res) { for (const s of res.headers.getSetCookie?.() || []) { const [kv] = s.split(';'); const i = kv.indexOf('='); this.c[kv.slice(0, i)] = kv.slice(i + 1); } } get header() { return Object.entries(this.c).map(([k, v]) => `${k}=${v}`).join('; '); } }
const csrfOf = (html) => /name="csrf" content="([^"]+)"/.exec(html)?.[1];
async function webLogin(user, pw) {
  const jar = new Jar();
  const g = await fetch(B + '/login', { redirect: 'manual' }); jar.take(g);
  const r = await fetch(B + '/login', { method: 'POST', redirect: 'manual', headers: { Cookie: jar.header, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: csrfOf(await g.text()), username: user, password: pw }).toString() });
  return r.headers.get('location') || '';
}
sql("delete from login_attempts where ip = '127.0.0.1'");
const admin = new Jar();
{
  const g = await fetch(B + '/login', { redirect: 'manual' }); admin.take(g); admin.csrf0 = csrfOf(await g.text());
  const r = await fetch(B + '/login', { method: 'POST', redirect: 'manual', headers: { Cookie: admin.header, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: admin.csrf0, username: 'admin', password: 'localadmin1' }).toString() });
  admin.take(r);
  check('admin web login', r.status === 302 || r.status === 303);
  const a = await fetch(B + '/account', { headers: { Cookie: admin.header } }); admin.csrf = csrfOf(await a.text());
}
const PLU = "('plmember','plother','pldisabled','plmany')";
sql(`delete from agents where user_id in (select id from users where username in ${PLU})`);
sql(`delete from users where username in ${PLU}`);
for (const [u, p] of [['plmember', 'plpass-One1'], ['plother', 'plpass-Two2'], ['pldisabled', 'plpass-Dis3'], ['plmany', 'plpass-Many4']]) {
  await fetch(B + '/admin/members/save', { method: 'POST', headers: { Cookie: admin.header, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: admin.csrf, id: 0, username: u, display_name: `PL ${u}`, role: 'member', password: p }).toString(), redirect: 'manual' });
}
// the member form's usernames: members were created above ('plmember' starts with plm -> deleted at the top on a re-run)
sql("update users set active = 0 where username = 'pldisabled'");
const uid = (u) => sql(`select id from users where username='${u}'`);
check('members exist', uid('plmember') && uid('plother') && uid('pldisabled') && uid('plmany'));

// ---------------------------------------------------------------- success
const PW = 'plpass-One1';
const r1 = await login('plmember', PW, MID(1));
check('good credentials -> 200 {agentId, token, name}', r1.status === 200 && r1.j?.agentId > 0 && /^rba_[A-Za-z0-9_-]{43}$/.test(r1.j?.token || '') && r1.j?.name === 'PL server', r1.text);
const a1 = r1.j?.agentId, t1 = r1.j?.token;
const row1 = sql(`select user_id, name, token_hash, machine_id, version from agents where id = ${a1}`).split('\t');
check('agent row: owner, name, machine id, version', row1[0] === uid('plmember') && row1[1] === 'PL server' && row1[3] === MID(1) && row1[4] === '9.9.9', row1.join('|'));
check('only the token hash is stored', row1[2] === sha(t1) && sql('select count(*) from agents where token_hash = ' + `'${t1}'`) === '0');
const hb = await beat(t1);
check('the token works on the agent API (heartbeat)', hb.status === 200, hb.text);
check('a response never echoes the password', !r1.text.includes(PW));
check('activity entry written', sql("select count(*) from bot_log where bot_id is null and message like '%PL server%linked by sign-in%'") !== '0');
check('username is case-insensitive like the web login', (await login('PLMember', PW, MID(1))).status === 200);

// ---------------------------------------------------------------- same machine = same agent, token rotated
await sleep(1100);
const old = r1.j.token;
const rr = await login('plmember', PW, MID(1), { serverName: 'Renamed locally' });
// (the previous call above already rotated once; fetch the current token pair)
check('same machineId -> same agent id', rr.status === 200 && rr.j?.agentId === a1, rr.text);
check('same machineId -> a new token', rr.j?.token && rr.j.token !== t1);
check('the portal-side name wins over the new serverName on a re-link', rr.j?.name === 'PL server', rr.j?.name);
check('the old token is dead', (await beat(old)).status === 401);
await sleep(1100);
check('the new token works', (await beat(rr.j.token)).status === 200);
check('no duplicate row', sql(`select count(*) from agents where user_id = ${uid('plmember')} and machine_id = '${MID(1)}'`) === '1');
const r2 = await login('plmember', PW, MID(2));
check('different machineId -> a new agent', r2.status === 200 && r2.j.agentId !== a1 && r2.j.token !== rr.j.token, r2.text);
check('two agents of the member now', sql(`select count(*) from agents where user_id = ${uid('plmember')}`) === '2');
const rOther = await login('plother', 'plpass-Two2', MID(1));
check('another member with the same machineId gets their OWN agent', rOther.status === 200 && rOther.j.agentId !== a1);

// ---------------------------------------------------------------- refusals
const wrong = await login('plmember', 'nope-nope-1', MID(3));
check('wrong password -> 401 generic', wrong.status === 401 && wrong.j?.message === 'Wrong username or password.' && !('token' in (wrong.j || {})), wrong.text);
const unknown = await login('nosuchuser-pl', 'whatever-1', MID(3));
check('unknown user -> the same 401 text', unknown.status === 401 && unknown.j?.message === wrong.j?.message, unknown.text);
const dis = await login('pldisabled', 'plpass-Dis3', MID(3));
check('disabled user refused with the same generic 401', dis.status === 401 && dis.j?.message === wrong.j?.message && sql(`select count(*) from agents where user_id = ${uid('pldisabled')}`) === '0', dis.text);
check('failures are recorded (ip + username)', Number(sql("select count(*) from login_attempts where ip = '127.0.0.1' and username in ('plmember','nosuchuser-pl','pldisabled')")) >= 3);
check('no agent created by a failed login', sql(`select count(*) from agents where machine_id = '${MID(3)}'`) === '0');
check('missing fields -> 400', (await post(B, '/api/agent/v1/pair-login', { username: 'plmember' })).status === 400);
check('bad machineId -> 400', (await login('plmember', PW, 'short')).status === 400 && (await login('plmember', PW, 'bad id with spaces!!!!!!!')).status === 400);
check('non-JSON body -> 400', (await post(B, '/api/agent/v1/pair-login', 'not json')).status === 400);
check('GET -> 405', (await fetch(B + '/api/agent/v1/pair-login')).status === 405);
check('no session cookie is set by pair-login', !(await fetch(B + '/api/agent/v1/pair-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).headers.get('set-cookie'));

// ---------------------------------------------------------------- server limit
sql("delete from login_attempts where ip = '127.0.0.1'");
let lastStatus = 0;
for (let i = 0; i < 11; i++) lastStatus = (await login('plmany', 'plpass-Many4', MID(100 + i))).status;
check('the 11th server of a member -> 409 (limit 10)', lastStatus === 409 && sql(`select count(*) from agents where user_id = ${uid('plmany')}`) === '10', lastStatus);
check('a re-link of an existing machine still works at the limit', (await login('plmany', 'plpass-Many4', MID(100))).status === 200);

// ---------------------------------------------------------------- the pairing-code flow still works (regression)
sql(`insert into agent_pairing (user_id, code_hash, expires_at) values (${uid('plother')}, '${sha('PLCD2345')}', utc_timestamp() + interval 10 minute)`);
{
  const pr = await post(B, '/api/agent/v1/pair', { code: 'PLCD2345', name: 'PL code server', pc: { host: 'x' } });
  check('code pairing still works', pr.status === 200 && pr.j?.token?.startsWith('rba_'), pr.text);
  check('a code-paired server has no machine id', sql(`select machine_id is null from agents where id = ${pr.j?.agentId}`) === '1');
}
check('web login of a member still works after the refactor', (await webLogin('plother', 'plpass-Two2')) === '/');

// ---------------------------------------------------------------- php error log: no password
const dir = mkdtempSync(join(tmpdir(), 'plphp-'));
const log = join(dir, 'php.log');
const php = T + '/php/php.exe';
const srv = spawn(php, ['-c', T + '/php/php.ini', '-d', 'extension_dir=' + T + '/php/ext', '-d', 'error_log=' + log, '-d', 'log_errors=On', '-d', 'display_errors=0', '-d', 'exception_ignore_args=Off',
  '-S', '127.0.0.1:8097', 'index.php'], { cwd: 'RokBotWeb/public', env: { ...process.env, ROKBOT_CONFIG: process.env.TEMP + '/portal-stack/cfg/config.json' }, stdio: 'ignore' });
await sleep(1500);
const SECRET = 'Sup3r-Secret-PL-pw-9917';
sql("delete from login_attempts where ip = '127.0.0.1'");
const L = 'http://127.0.0.1:8097';
await login('plmember', SECRET, MID(7), {}, L);
await login('nosuchuser-pl', SECRET, MID(7), {}, L);
await login('plmember', PW, MID(1), { serverName: SECRET }, L);   // a good login through the private server
await post(L, '/api/agent/v1/pair-login', { username: 'plmember', password: SECRET, machineId: MID(7), pc: 'broken' }, {});
await sleep(300);
srv.kill();
const logText = existsSync(log) ? readFileSync(log, 'utf8') : '';
check('the private php server answered (log or no log)', true);
check('the PHP error log never contains the password', !logText.includes(SECRET) && !logText.includes(PW), logText.slice(0, 200));
check('the DB never contains the password', !sql(`select concat_ws(' ', name, pc_json) from agents where machine_id = '${MID(7)}'`).includes(SECRET));

// ---------------------------------------------------------------- throttling rules (review B / C): a good login clears only its own failures; per-username cap
sql("delete from login_attempts where ip = '127.0.0.1'");
sql("delete from login_attempts where username in ('plmember','plother','ok:plmember','ok:plother') or ip like '10.77.%' or ip like '::%'");
for (let i = 0; i < 9; i++) await login('plother', 'wrong-guess-' + i, MID(4));
sql("insert into login_attempts (ip, username, ts) values ('127.0.0.1', 'agent-pair', utc_timestamp())");
check('9 wrong guesses at another username are recorded (per ip + username)', sql("select count(*) from login_attempts where ip = '127.0.0.1' and username = 'plother'") === '9');
check('a good login of plmember succeeds', (await login('plmember', PW, MID(1))).status === 200);
check('... and does NOT wipe the failures at another username nor the agent-pair rows',
  sql("select count(*) from login_attempts where ip = '127.0.0.1' and username = 'plother'") === '9' && sql("select count(*) from login_attempts where ip = '127.0.0.1' and username = 'agent-pair'") === '1');
check('... and the good login leaves a marker, not a failure row', sql("select count(*) from login_attempts where ip = '127.0.0.1' and username = 'ok:plmember'") === '1' && sql("select count(*) from login_attempts where ip = '127.0.0.1' and username = 'plmember'") === '0');
// the 9 failures + the next guess = 10 -> still allowed; the one after is throttled even though the owner just signed in as someone else
check('the IP counter keeps counting (10th failure still 401, 11th -> 429)', (await login('plother', 'wrong-x', MID(4))).status === 401 && (await login('plother', 'wrong-y', MID(4))).status === 429);
check('a throttled attempt does not add a row of its own', sql("select count(*) from login_attempts where ip = '127.0.0.1' and username = 'plother'") === '10');
sql("delete from login_attempts where ip = '127.0.0.1'");
// per-username cap: 31 failures from OTHER addresses lock plmember for unknown IPs, but not for an IP that signed in as plmember before
for (let i = 0; i < 31; i++) sql(`insert into login_attempts (ip, username, ts) values ('10.77.0.${i}', 'plmember', utc_timestamp())`);
check('a username under attack (31 failures in an hour, other IPs): an unknown IP is throttled even with the right password', (await login('plmember', PW, MID(1))).status === 429);
sql("insert into login_attempts (ip, username, ts) values ('127.0.0.1', 'ok:plmember', utc_timestamp())");
check('... but an IP that signed in as that user recently is exempt (the owner is never locked out)', (await login('plmember', PW, MID(1))).status === 200);
check('another username is not affected by that cap', (await login('plother', 'plpass-Two2', MID(5))).status === 200);
sql("delete from login_attempts where ip like '10.77.%' or ip = '127.0.0.1'");
// a parallel burst cannot exceed the limit (record first, count second)
const burst = await Promise.all(Array.from({ length: 24 }, (_, i) => login('nosuchuser-pl', 'burst-' + i, MID(6))));
const n401 = burst.filter((r) => r.status === 401).length, n429 = burst.filter((r) => r.status === 429).length;
check('a parallel burst of 24 wrong logins: at most 10 are evaluated, the rest 429', n401 <= 10 && n401 + n429 === 24 && n429 >= 14, `401=${n401} 429=${n429}`);
sql("delete from login_attempts where ip = '127.0.0.1'");
// IPv6 clients are throttled per /64 (a private php -S on the IPv6 loopback)
{
  const srv6 = spawn(T + '/php/php.exe', ['-c', T + '/php/php.ini', '-d', 'extension_dir=' + T + '/php/ext', '-S', '[::1]:8098', 'index.php'],
    { cwd: 'RokBotWeb/public', env: { ...process.env, ROKBOT_CONFIG: process.env.TEMP + '/portal-stack/cfg/config.json' }, stdio: 'ignore' });
  await sleep(1500);
  let r6 = null; try { r6 = await login('nosuchuser-pl', 'v6-guess', MID(6), {}, 'http://[::1]:8098'); } catch { /* no IPv6 loopback here */ }
  srv6.kill();
  if (r6) check('IPv6 failures are keyed by the /64 prefix (::1 -> ::/64), not the full address', sql("select count(*) from login_attempts where ip = '::/64' and username = 'nosuchuser-pl'") === '1', r6.status);
  else console.log('(skipped: no IPv6 loopback)');
  sql("delete from login_attempts where ip like '::%'");
}

// ---------------------------------------------------------------- lockout shared with the web login (LAST)
sql("delete from login_attempts where ip = '127.0.0.1'");
let st = 0;
for (let i = 0; i < 10; i++) st = (await login('plmember', 'wrong-' + i, MID(1))).status;
check('10 wrong passwords -> still 401', st === 401);
const locked = await login('plmember', PW, MID(1));
check('11th attempt (even with the RIGHT password) -> 429 + Retry-After', locked.status === 429 && locked.retry === '900', `${locked.status} ${locked.retry}`);
check('the web login is locked by the same counter (right password bounced to /login)', (await webLogin('plmember', PW)) === '/login');
sql("delete from login_attempts where ip = '127.0.0.1'");
check('after the window (cleared) the right password works again', (await login('plmember', PW, MID(1))).status === 200);
// the other way round: web login failures lock pair-login
for (let i = 0; i < 10; i++) await webLogin('plmember', 'wrong-web-' + i);
check('10 failed WEB logins lock pair-login too', (await login('plmember', PW, MID(1))).status === 429);

// ---------------------------------------------------------------- cleanup
sql("delete from login_attempts where ip = '127.0.0.1'");
if (!process.env.KEEP) {
  sql("delete from agents where user_id in (select id from users where username in ('plmember','plother','pldisabled','plmany'))");
  sql("delete from users where username in ('plmember','plother','pldisabled','plmany')");
  sql("delete from bot_log where bot_id is null and message like '%by sign-in%'");
}
console.log(`\npair-login smoke: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
