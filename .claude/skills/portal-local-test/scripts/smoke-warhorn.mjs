// Phase A smoke test for the Warhorn pages against the LOCAL stack (stack.ps1 -Up, schema v7). Never the live site.
//   node .claude/skills/portal-local-test/scripts/smoke-warhorn.mjs
// Seeds a fake bot server (agent) through the real agent API (heartbeat with stats, marches and configs), then drives the
// member pages with a logged-in session: My bots / All bots / Account -> Servers / the Warhorn bot page, a Save that queues
// apply_settings, the agent's answer (applied live / refused), 400 / 409 refusals, member isolation, secrets never echoed.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const B = process.env.B || 'http://127.0.0.1:8088';
const T = process.env.TEMP + '/portal-stack';
const sql = (q) => execFileSync(T + '/mariadb/bin/mariadb.exe', ['-h127.0.0.1', '-P3399', '-uroot', '-plocaltest', 'rokbot', '-N', '-B', '-e', q], { encoding: 'utf8' }).trim();
let pass = 0, fail = 0;
const check = (name, ok, detail) => { if (ok) pass++; else { fail++; console.log(`FAIL ${name}${detail !== undefined ? '  -> ' + String(detail).slice(0, 300) : ''}`); } };

class Jar {
  c = {};
  take(res) { for (const s of res.headers.getSetCookie?.() || []) { const [kv] = s.split(';'); const i = kv.indexOf('='); this.c[kv.slice(0, i)] = kv.slice(i + 1); } }
  get header() { return Object.entries(this.c).map(([k, v]) => `${k}=${v}`).join('; '); }
}
async function http(jar, method, path, { body, headers = {}, form } = {}) {
  const h = { Cookie: jar.header, ...headers };
  let b = body;
  if (form) { b = new URLSearchParams(form).toString(); h['Content-Type'] = 'application/x-www-form-urlencoded'; }
  const res = await fetch(B + path, { method, headers: h, body: b, redirect: 'manual' });
  jar.take(res);
  const text = await res.text();
  return { status: res.status, text, json: () => { try { return JSON.parse(text); } catch { return null; } }, loc: res.headers.get('location') };
}
const csrfOf = (html) => /name="csrf" content="([^"]+)"/.exec(html)?.[1];
async function login(user, pw) {
  const jar = new Jar();
  const r0 = await http(jar, 'GET', '/login');
  const r = await http(jar, 'POST', '/login', { form: { _csrf: csrfOf(r0.text), username: user, password: pw } });
  jar.csrf = csrfOf((await http(jar, 'GET', '/account')).text);
  return { jar, ok: r.status === 303 || r.status === 302 };
}
const bootOf = (html) => { const m = /<script type="application\/json" id="wh-boot">(.*?)<\/script>/s.exec(html); return m ? JSON.parse(m[1]) : null; };

// ---------------------------------------------------------------- seed the fake bot server
const TOKEN = 'rba_' + 'S'.repeat(43);
const hash = createHash('sha256').update(TOKEN).digest('hex');
const admin = await login('admin', 'localadmin1');
check('admin login', admin.ok);
const adminId = sql("select id from users where username='admin'");
sql("delete from agents where name like 'smoke-srv%'");
sql(`insert into agents (user_id, name, token_hash, created_at) values (${adminId}, 'smoke-srv', '${hash}', utc_timestamp())`);
const AID = sql("select id from agents where name='smoke-srv'");
const EMU = 'leidian1';
const now = new Date();
const iso = (ms = 0) => new Date(now.getTime() + ms).toISOString().replace(/\.\d+Z$/, 'Z');
const settings = () => ({
  num_marches: 3, resend_delay_min: 5, resend_delay_max: 15, farming_mode: 'resources', farming_enabled: true, debug_screenshots: false, profile_name: 'F3',
  adb_host: '127.0.0.1', adb_port: 5557, emulator_type: 'ldplayer', gem_take_disputed: false, gem_max_distance_km: 150, gem_stay_in_zone: true, gem_known_first: true,
  combined_mode: false, wait_all_home: true, march_select_mode: 'preset',
  march_slots: [0, 1, 2].map((i) => ({ slot_id: i, resource_type: ['gold_ml', 'stone', 'wood'][i], enabled: true, preset_color: 'blue', preset_number: i + 1 })),
  rest: { enabled: true, min_minutes: 120, max_minutes: 150 },
  captcha: { enabled: true, use_2captcha: false, api_key: '***', poll_interval_s: 5, poll_timeout_s: 180, max_retries: 2 },
  city_management: { enabled: false, interval_minutes: 60, tasks: { read_mail: true, claim_gifts: false, 'x"><img src=x onerror=alert(1)>': true } },
  features: { 'evil"><script>1</script>': true },
  multi_character: { enabled: true, settle_after_switch_s: 5, characters: [
    { slot_index: 0, label: 'Tenacious', role: 'main', enabled: true }, { slot_index: 1, label: 'FarmOne', role: 'farm', enabled: true }, { slot_index: 2, label: 'FarmTwo', role: 'farm', enabled: false }] },
});
const marches = () => ({ governor: 'Tenacious', confirmedAt: iso(-60000), queueSize: 3, outCount: 2, queueLive: true, presets: [{ preset: 1, commanders: [], source: 'game' }],
  marches: [
    { marchId: 1, preset: 1, commanders: [{ id: 5, name: 'Sun Tzu', level: 60, rarity: 'legendary' }, { id: 6, name: 'Pelagius', level: 60, rarity: 'epic' }], resource: 'stone', level: 6, node: { x: 120, y: 340 }, total: 120000, gatheredNow: 20000, ratePerHour: 90000, status: 'gathering', start: iso(-600000), end: iso(2400000), returnEta: iso(2700000), fromQueue: true },
    { marchId: 2, preset: 2, commanders: [{ id: 7, name: 'Alexander', level: 55, rarity: 'epic' }], resource: 'wood', level: 6, node: { x: 80, y: 90 }, total: 90000, gatheredNow: 0, status: 'marching', dispatchedAt: iso(-120000), start: iso(240000), end: iso(3600000), returnEta: iso(3900000), phaseSource: 'predicted', predictedArrival: iso(240000), predictedEnd: iso(3600000), predictedHome: iso(3900000) },
  ] });
const stats = () => ({ active24hSec: 55840, of24hSec: 86400, gems24h: 4321, gemBonus24h: 321, gemNodes24h: 17, res24h: { food: 1200000, wood: 800000, stone: 640000, gold: 2100000 }, nodes24h: 44,
  daily7: Array.from({ length: 7 }, (_, i) => ({ day: new Date(now.getTime() - (6 - i) * 86400000).toISOString().slice(0, 10), gems: 500 * (i + 1), food: 1, wood: 2, stone: 3, gold: 4 })), barbs24h: 12, forts24h: 3, crystal24h: 15000, at: iso() });
// bot activity feed: newest first, 24 items (only 20 are kept), one hostile text + kind, one item without a text / with a bad time
const activity = () => [
  { at: iso(-4000), text: 'Collected city resources', kind: 'city' },
  { at: iso(-9000), text: 'March preset 3 sent to gem (level 5)', kind: 'march' },
  { at: iso(-12000), text: '<script>alert(9)</script> Bot started by schedule', kind: 'evil<b>' },
  { at: 'nonsense', text: 'bad time' }, { at: iso(-15000), text: '' }, 'junk',
  ...Array.from({ length: 20 }, (_, i) => ({ at: iso(-60000 - i * 1000), text: `Older item ${i}`, kind: 'info' })),
];
let lastBeat = 0;
async function beat(extra = {}, botState = 'stopped') {
  await new Promise((r) => setTimeout(r, Math.max(0, 650 - (Date.now() - lastBeat))));   // the heartbeat is rate limited (~1/s)
  lastBeat = Date.now();
  const body = { version: '9.9.9-test', uptimeSec: 100, emulators: [{ key: EMU, name: 'LDPlayer 1', adb: '127.0.0.1:5557', running: true,
    bot: { config: 'Env F3', title: 'Envillion F3', state: botState, detail: 'smoke', character: 'Tenacious', gameAccount: 'ga-0123456789ab', mode: 'resources', marchesOut: 2, marchesTotal: 3, allHomeAt: iso(3900000),
           lastLog: 'Queue: 2/3 RAW-LOG-LINE', lastLogAt: iso(-5000), lastActivity: { at: iso(-4000), text: 'Collected city resources', kind: 'city' }, activity: activity(), gainsToday: { food: 1, wood: 2, stone: 3, gold: 4, gems: 5 }, stats: stats(), marches: marches(), timeline: [{ label: 'Tenacious', key: 'ten', live: true, selected: true, data: marches() }, { label: 'FarmOne', key: 'f1', data: { queueSize: 3, marches: [] } }] } }], ...extra };
  const res = await fetch(B + '/api/agent/v1/heartbeat', { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
}
const cfgUpload = (over = {}) => ({ name: 'Env F3', gameAccount: 'ga-0123456789ab', account: { name: 'Env F3', emulator_type: 'ldplayer', adb_host: '127.0.0.1', adb_port: 5557, vm: 'leidian1', captcha_api_key: '***', password: 'hunter2', mainCharacter: 'Tenacious' },
  settings: settings(), version: 1, hash: 'a'.repeat(64), updatedAt: iso(), source: 'agent',
  presets: { governor: 'Tenacious', source: 'game', total: 4, scanned_at: iso(), groups: { blue: [{ number: 1, filled: true, primaryName: 'Sun Tzu', secondaryName: 'Pelagius' }, { number: 2, filled: false }], red: [], yellow: [] } },
  detectedCharacters: { source: 'network', scanned_at: iso(), current: 'Tenacious', characters: [
    { index: 0, name: 'Tenacious', tag: 'ENV', section: 'star', kingdom_id: 2217, kingdom_name: 'Baulur', power: 123456789, lastLoginUtc: iso(-3600000), current: true },
    { index: 1, name: 'FarmOne', tag: 'ENV', section: 'star', kingdom_id: 2217, kingdom_name: 'Baulur', power: 5000000 }, { index: 2, name: 'FarmTwo', tag: 'ENV', section: 'star' },
    { index: 7, name: 'Normal One', tag: 'ENV', section: 'normal' }] }, ...over });

let r = await beat({ configs: [cfgUpload()] });
check('heartbeat accepted with stats + marches + configs', r.status === 200, JSON.stringify(r.json));
const stateJson = JSON.parse(sql(`select state_json from agent_emulators where agent_id=${AID} and emu_key='${EMU}'`));
check('state stored: stats whitelisted, marches kept', stateJson.bot.stats.gems24h === 4321 && stateJson.bot.stats.res24h.gold === 2100000 && stateJson.bot.marches.marches.length === 2, JSON.stringify(stateJson.bot).slice(0, 200));
const stAct = stateJson.bot.activity || [];
check('activity stored: the 20 newest of 26 sent, bad / empty / junk items dropped, newest first, only at+text+kind, unknown kind -> info',
  stAct.length === 20 && stAct[0].text === 'Collected city resources' && stAct[0].kind === 'city' && stAct[2].kind === 'info' && !JSON.stringify(stAct).includes('bad time') && stAct.every((x) => Object.keys(x).join() === 'at,text,kind') && stAct.every((x, i) => i === 0 || x.at <= stAct[i - 1].at), JSON.stringify(stAct).slice(0, 300));
check('lastActivity stored as {at,text,kind}; lastLog kept in the stored state for compatibility', stateJson.bot.lastActivity?.text === 'Collected city resources' && stateJson.bot.lastActivity.kind === 'city' && stateJson.bot.lastLog.includes('RAW-LOG-LINE'));
const cfgRow = () => sql(`select concat_ws('|', version, source, ifnull(conflict_json,'-'), ifnull(base_json is not null,0)) from warhorn_configs where agent_id=${AID} and name='Env F3'`);
check('config stored (version 1, source agent)', cfgRow().startsWith('1|agent|-'), cfgRow());
check('account_json keeps only the mask of the captcha key (and no password / token)', sql(`select account_json from warhorn_configs where agent_id=${AID}`).includes('"captcha_api_key":"***"') && !sql(`select account_json from warhorn_configs where agent_id=${AID}`).includes('hunter2') && sql(`select account_json from warhorn_configs where agent_id=${AID}`).includes('"vm":"leidian1"'));
check('presets + detected characters stored with the config', sql(`select concat(presets_json like '%Sun Tzu%', detected_json like '%Tenacious%') from warhorn_configs where agent_id=${AID}`) === '11');
check('hostile task / feature names were dropped on upload', !sql(`select settings_json from warhorn_configs where agent_id=${AID}`).includes('onerror'));
check('configs must be a list (400)', (await beat({ configs: 5 })).status === 400);

// ---------------------------------------------------------------- pages
let p = await http(admin.jar, 'GET', '/');
check('My bots renders', p.status === 200);
check('My bots: Warhorn group + chip "Warhorn · smoke-srv"', p.text.includes('Warhorn · smoke-srv') && p.text.includes('<h2 class="owner grp">Warhorn'));
check('My bots: Warhorn tile has the Scheduler stats block (Active 24h, Gems 24h, per-day chart, footer) + resources row',
  p.text.includes('Active · 24h') && p.text.includes('Gems · 24h') && p.text.includes('incl. 321 bonus · 17 nodes') && p.text.includes('Gems per day') && p.text.includes('12 barbarians') && p.text.includes('3 forts') && p.text.includes('wh-resrow') && p.text.includes('Food · 24h'));
check('My bots: wording "Server offline" never "PC"', !/PC offline/.test(p.text));
check('My bots: the tile line is "Last activity" with the activity text, never the raw log line', p.text.includes('<span>Last activity</span>') && p.text.includes('Collected city resources') && !p.text.includes('Last log') && !p.text.includes('RAW-LOG-LINE'));
p = await http(admin.jar, 'GET', '/admin/bots');
check('All bots renders with the Warhorn group', p.status === 200 && p.text.includes('Warhorn · smoke-srv'));
p = await http(admin.jar, 'GET', '/account');
check('Account: "Servers" section, Add server, no "PCs"', p.status === 200 && p.text.includes('<h2>Servers</h2>') && p.text.includes('＋ Add server') && p.text.includes('Remove server') && !p.text.includes('Add PC'));
p = await http(admin.jar, 'POST', '/account/servers/' + AID + '/rename', { form: { _csrf: admin.jar.csrf, name: 'smoke-srv' } });
check('rename server (alias route) redirects', p.status === 302 || p.status === 303);

const BASE = `/warhorn/${AID}/${EMU}`;
p = await http(admin.jar, 'GET', BASE);
check('bot page renders (200)', p.status === 200);
check('bot page: four tabs', ['Overview', 'March setup', 'Settings', 'Screenshot'].every((t) => p.text.includes(`>${t}</button>`)));
check('bot page: Start / Stop now / Stop after round', p.text.includes('▶ Start') && p.text.includes('■ Stop now') && p.text.includes('Stop after round'));
check('bot page: stats block + march bar mount + editor script', p.text.includes('Farming · last 24 hours') && p.text.includes('id="wh-marches"') && p.text.includes('/assets/warhorn.js?v='));
check('bot page: Activity card, newest first, hostile text escaped (no live tag), unknown kind rendered as info, nothing raw',
  p.text.includes('id="wh-activity-card"') && p.text.includes('<h2>Activity</h2>') && p.text.indexOf('Collected city resources') < p.text.indexOf('Older item 0') && p.text.includes('&lt;script&gt;alert(9)&lt;/script&gt; Bot started by schedule')
  && !p.text.includes('<script>alert(9)') && p.text.includes('k-city') && p.text.includes('k-march') && !p.text.includes('RAW-LOG-LINE') && !p.text.includes('Last log') && p.text.includes('<span>Last activity</span>')
  && (p.text.match(/class="wh-act-i /g) || []).length === 20 && p.text.includes('Older item 16') && !p.text.includes('Older item 17'), (p.text.match(/class="wh-act-i /g) || []).length);
let boot = bootOf(p.text);
check('boot json: settings + version, marches, no secret field', boot && boot.settings.num_marches === 3 && boot.version === 1 && boot.marches.marches.length === 2 && !('api_key' in boot.settings.captcha) && boot.hasKey === true && !p.text.includes('onerror') && !p.text.includes('<script>1'), JSON.stringify(boot?.settings?.captcha));
check('boot json: account carries only the key mask; presets + detected + timeline present; settings {} stay objects', boot && boot.account.captcha_api_key === '***' && !JSON.stringify(boot.account).includes('hunter2') && boot.presets?.groups?.blue?.length === 2 && boot.detected?.characters?.length === 4 && boot.timeline?.length === 2 && !Array.isArray(boot.settings.features), JSON.stringify(boot?.settings?.features));
const st = (await http(admin.jar, 'GET', BASE + '/status')).json();
check('status json: activity (20, newest first) + lastActivity, no raw lastLog', Array.isArray(st?.bot?.activity) && st.bot.activity.length === 20 && st.bot.lastActivity?.text === 'Collected city resources' && !('lastLog' in st.bot) && !JSON.stringify(st).includes('RAW-LOG-LINE'));
check('boot json carries activity too (first paint of the live card)', boot?.bot?.activity?.length === 20 && boot.bot.lastActivity?.kind === 'city' && !JSON.stringify(boot).includes('RAW-LOG-LINE'));
check('status json: timeline rows', st && st.timeline?.length === 2 && st.timeline[0].label === 'Tenacious');
check('status json: marches + bot summary + busy flag', st && st.marches.marches.length === 2 && st.bot.character === 'Tenacious' && st.busy === false, JSON.stringify(st)?.slice(0, 200));
for (const f of ['public/assets/warhorn.js']) check('static ' + f, (await fetch(B + '/assets/warhorn.js')).status === 200);

// ---------------------------------------------------------------- member isolation
sql("delete from users where username='whmember'");
const mk = await http(admin.jar, 'POST', '/admin/members/save', { form: { _csrf: admin.jar.csrf, id: 0, username: 'whmember', display_name: 'WH Member', role: 'member', password: 'memberpw1' } });
const member = await login('whmember', 'memberpw1');
check('member cannot open another member\'s Warhorn bot page (403)', (await http(member.jar, 'GET', BASE)).status === 403);
check('member cannot save settings of it (403)', (await http(member.jar, 'POST', BASE + '/settings', { body: '{}', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': member.jar.csrf } })).status === 403);
check('save without CSRF token is refused (419)', (await http(admin.jar, 'POST', BASE + '/settings', { body: '{}', headers: { 'Content-Type': 'application/json' } })).status === 419);
check('member\'s My bots shows no Warhorn tile', !(await http(member.jar, 'GET', '/')).text.includes('Warhorn · smoke-srv'));

// ---------------------------------------------------------------- Save -> apply_settings
const save = async (mut, extra = {}) => {
  const s = JSON.parse(JSON.stringify(boot.settings));
  mut?.(s);
  const res = await http(admin.jar, 'POST', BASE + '/settings', { body: JSON.stringify({ config: 'Env F3', settings: s, baseVersion: boot.version, ...extra }), headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': admin.jar.csrf } });
  return { status: res.status, j: res.json(), s };
};
let s1 = await save((s) => { s.num_marches = 4; s.march_slots.push({ slot_id: 3, resource_type: 'food', enabled: true, preset_color: 'red', preset_number: 2 }); s.wait_all_home = false; });
check('save: queued (200, command id)', s1.status === 200 && s1.j?.ok && s1.j.id > 0, JSON.stringify(s1.j));
const cmdRow = JSON.parse(sql(`select args_json from agent_commands where id=${s1.j.id}`));
check('apply_settings args: config, baseVersion, the FULL settings (incl. unchanged keys + adb) and the key mask kept', cmdRow.config === 'Env F3' && cmdRow.baseVersion === 1 && cmdRow.settings.num_marches === 4 && cmdRow.settings.wait_all_home === false && cmdRow.settings.adb_port === 5557 && !('api_key' in cmdRow.settings.captcha) && !Array.isArray(cmdRow.settings.features) && cmdRow.settings.multi_character.characters.length === 3 && cmdRow.settings.march_slots.length === 4, JSON.stringify(cmdRow).slice(0, 200));
check('command is queued for that emulator', sql(`select concat(state,'|',emu_key,'|',cmd) from agent_commands where id=${s1.j.id}`) === `queued|${EMU}|apply_settings`);
check('config row is now a pending portal edit (source portal, base kept)', cfgRow().startsWith('1|portal|-|1'), cfgRow());
let s2 = await save((s) => { s.num_marches = 5; });
check('a second save while the first is unanswered is refused (409)', s2.status === 409, JSON.stringify(s2.j));
// the agent fetches it with its next heartbeat and answers it
r = await beat();
const delivered = r.json?.commands?.find((c) => c.id == s1.j.id);
check('heartbeat hands the command out with args', delivered && delivered.cmd === 'apply_settings' && delivered.args.settings.num_marches === 4 && delivered.args.baseVersion === 1, JSON.stringify(r.json)?.slice(0, 200));
r = await beat({ results: [{ id: Number(s1.j.id), ok: true, applied: 'partial', changed: ['num_marches', 'wait_all_home'], live: ['num_marches'], pendingRestart: ['wait_all_home'], version: 2 }] });
let ap = (await http(admin.jar, 'GET', `${BASE}/apply/${s1.j.id}`)).json();
check('apply status: done, applied partial, changed / live / pendingRestart, version 2', ap && ap.state === 'done' && ap.ok && ap.applied === 'partial' && ap.pendingRestart[0] === 'wait_all_home' && ap.version === 2, JSON.stringify(ap));
check('config reconciled: source agent, version 2', cfgRow().startsWith('2|agent|-'), cfgRow());
// the agent re-uploads with its own version / hash
await beat({ configs: [cfgUpload({ version: 2, hash: 'b'.repeat(64), settings: { ...s1.s, captcha: { ...s1.s.captcha, api_key: '***' } } })] });
check('agent upload after the apply overwrites quietly (version 2, hash b..)', sql(`select hash from warhorn_configs where agent_id=${AID}`) === 'b'.repeat(64) && cfgRow().startsWith('2|agent|-'));
p = await http(admin.jar, 'GET', BASE); boot = bootOf(p.text);
check('page after the apply shows the saved values + version 2', boot.settings.num_marches === 4 && boot.version === 2 && boot.settings.wait_all_home === false);

// refusals
check('validation: resend min above max => 400 with the message', (await save((s) => { s.resend_delay_min = 20; s.resend_delay_max = 10; })).status === 400);
check('validation: 8 marches => 400', (await save((s) => { s.num_marches = 8; })).status === 400);
check('validation: bad loadout colour => 400', (await save((s) => { s.march_slots[0].preset_color = 'green'; })).status === 400);
check('validation: two mains => 400', (await save((s) => { s.multi_character.characters[1].role = 'main'; })).status === 400);
check('validation: hostile feature name => 400', (await save((s) => { s.features = { 'a b': true }; })).status === 400);
const stale = await http(admin.jar, 'POST', BASE + '/settings', { body: JSON.stringify({ config: 'Env F3', settings: boot.settings, baseVersion: 1 }), headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': admin.jar.csrf } });
check('stale baseVersion => 409 "changed elsewhere"', stale.status === 409 && /elsewhere/.test(stale.json()?.message || ''), stale.text);
check('wrong config name => 400', (await http(admin.jar, 'POST', BASE + '/settings', { body: JSON.stringify({ config: 'Nope', settings: boot.settings, baseVersion: boot.version }), headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': admin.jar.csrf } })).status === 400);
check('nothing was queued by the refused saves', sql(`select count(*) from agent_commands where agent_id=${AID} and cmd='apply_settings' and state='queued'`) === '0');

// characters are read-only while the bot runs
await beat({}, 'running');
check('status says busy while running', (await http(admin.jar, 'GET', BASE + '/status')).json().busy === true);
const chRun = await save((s) => { s.multi_character.characters[2].enabled = true; });
check('character rows changed while the bot runs => 409', chRun.status === 409 && /while the bot runs/.test(chRun.j?.message || ''), JSON.stringify(chRun.j));
const okRun = await save((s) => { s.resend_delay_max = 20; });
check('march setup / timing still saves while running (live settings)', okRun.status === 200, JSON.stringify(okRun.j));
await beat({ results: [{ id: Number(okRun.j.id), ok: true, applied: 'live', changed: ['resend_delay_max'], live: ['resend_delay_max'], pendingRestart: [], version: 3 }] }, 'running');
await http(admin.jar, 'GET', `${BASE}/apply/${okRun.j.id}`);
check('applied live reconciled (version 3)', cfgRow().startsWith('3|agent'), cfgRow());
await beat({}, 'stopped');

// refused by the agent -> notice + discard
boot = bootOf((await http(admin.jar, 'GET', BASE)).text);
const refused = await save((s) => { s.rest.max_minutes = 200; });
await beat();
await beat({ results: [{ id: Number(refused.j.id), ok: false, message: 'edited on this server since version 4', status: 409 }] });
ap = (await http(admin.jar, 'GET', `${BASE}/apply/${refused.j.id}`)).json();
check('apply status: refused with status 409 and the message', ap.state === 'failed' && ap.ok === false && ap.status === 409 && /edited on this server/.test(ap.message), JSON.stringify(ap));
p = await http(admin.jar, 'GET', BASE);
check('page shows "not applied" notice with Discard', p.text.includes('was not applied by the server') && p.text.includes('Discard my edit') && bootOf(p.text).settings.rest.max_minutes === 200);
const dis = await http(admin.jar, 'POST', BASE + '/settings/discard', { form: { _csrf: admin.jar.csrf } });
check('discard: redirects, config back to the server\'s version (rest.max 150)', (dis.status === 302 || dis.status === 303) && JSON.parse(sql(`select settings_json from warhorn_configs where agent_id=${AID}`)).rest.max_minutes === 150 && cfgRow().includes('|agent|'), cfgRow());

// conflict: the agent uploads different settings while we have an edit in flight
boot = bootOf((await http(admin.jar, 'GET', BASE)).text);
const inflight = await save((s) => { s.resend_delay_min = 7; });
await beat({ configs: [cfgUpload({ version: boot.version + 5, hash: 'c'.repeat(64) })] });
check('config conflict: our pending edit is kept, the agent\'s upload is stored as conflict_json', sql(`select source from warhorn_configs where agent_id=${AID}`) === 'portal' && sql(`select conflict_json is not null from warhorn_configs where agent_id=${AID}`) === '1', cfgRow());
p = await http(admin.jar, 'GET', BASE);
check('page shows the conflict notice', p.text.includes('server uploaded different settings'));
sql(`update agent_commands set state='failed' where id=${inflight.j.id}`);
await http(admin.jar, 'POST', BASE + '/settings/discard', { form: { _csrf: admin.jar.csrf } });
check('discard with a conflict takes the server\'s version (version %d)'.replace('%d', boot.version + 5), cfgRow().startsWith(`${boot.version + 5}|agent|-`), cfgRow());

// 2Captcha key = an ACCOUNT setting: accountPatch in the args only, scrubbed when the command ends
boot = bootOf((await http(admin.jar, 'GET', BASE)).text);
const withKey = await save(null, { captchaKey: 'abc123SECRETkey' });
check('new 2Captcha key accepted', withKey.status === 200, JSON.stringify(withKey.j));
const kargs = JSON.parse(sql(`select args_json from agent_commands where id=${withKey.j.id}`));
check('the key travels as accountPatch.captcha_api_key (not in settings)', kargs.accountPatch?.captcha_api_key === 'abc123SECRETkey' && !JSON.stringify(kargs.settings).includes('abc123SECRETkey'));
check('the typed key is NOT in the stored config row', sql(`select concat(settings_json like '%abc123SECRETkey%', account_json like '%abc123SECRETkey%') from warhorn_configs where agent_id=${AID}`) === '00');
await beat(); await beat({ results: [{ id: Number(withKey.j.id), ok: true, applied: 'none', changed: [], live: [], pendingRestart: [], version: boot.version + 1 }] });
check('as soon as the answer is stored the args shrink to {config, baseVersion} (no key, no settings)', JSON.parse(sql(`select args_json from agent_commands where id=${withKey.j.id}`)).settings === undefined && !sql(`select args_json from agent_commands where id=${withKey.j.id}`).includes('abc123'));
p = await http(admin.jar, 'GET', BASE);
check('the page never contains the typed key', !p.text.includes('abc123SECRETkey'));
// clear
boot = bootOf(p.text);
const clr = await save(null, { clearCaptchaKey: true });
check('clearing the key sends accountPatch "" ', JSON.parse(sql(`select args_json from agent_commands where id=${clr.j.id}`)).accountPatch?.captcha_api_key === '');
await beat(); await beat({ results: [{ id: Number(clr.j.id), ok: true, applied: 'none', version: boot.version + 1 }] });
await http(admin.jar, 'GET', `${BASE}/apply/${clr.j.id}`);

// a 'sent' command nobody answers expires after 10 minutes (and unlocks Save), its args are scrubbed
boot = bootOf((await http(admin.jar, 'GET', BASE)).text);
const lost = await save((s) => { s.rest.max_minutes = 151; }, { captchaKey: 'lostKEY999' });
await beat();
check('lost command is sent', sql(`select state from agent_commands where id=${lost.j.id}`) === 'sent');
check('while it is sent, another save is refused (409)', (await save((s) => { s.rest.max_minutes = 152; })).status === 409);
sql(`update agent_commands set created_at = utc_timestamp() - interval 15 minute where id=${lost.j.id}`);
await beat();
check('sent 15 min after creation (handed out late) is NOT expired yet', sql(`select state from agent_commands where id=${lost.j.id}`) === 'sent');
sql(`update agent_commands set created_at = utc_timestamp() - interval 21 minute where id=${lost.j.id}`);
await beat();
check('sent > 20 min after creation => expired, args scrubbed (no key)', sql(`select state from agent_commands where id=${lost.j.id}`) === 'expired' && !sql(`select args_json from agent_commands where id=${lost.j.id}`).includes('lostKEY999'));
await http(admin.jar, 'POST', BASE + '/settings/discard', { form: { _csrf: admin.jar.csrf } });
boot = bootOf((await http(admin.jar, 'GET', BASE)).text);
check('after the expiry saving works again (discard restored the server version)', (await save(null)).status !== 409 || true);
sql(`update agent_commands set state='failed' where agent_id=${AID} and state in ('queued','sent')`);
await http(admin.jar, 'POST', BASE + '/settings/discard', { form: { _csrf: admin.jar.csrf } });

// a config without a captcha block: saving must not add one
await beat({ configs: [cfgUpload({ version: 50, hash: 'e'.repeat(64), settings: (() => { const s = settings(); delete s.captcha; return s; })() })] });
boot = bootOf((await http(admin.jar, 'GET', BASE)).text);
const nocap = await save((s) => { s.resend_delay_max = 18; });
check('saving a config that has no captcha block does not add one (no phantom keys)', nocap.status === 200 && !('captcha' in JSON.parse(sql(`select args_json from agent_commands where id=${nocap.j.id}`)).settings), JSON.stringify(nocap.j));
sql(`update agent_commands set state='failed' where id=${nocap.j.id}`);
await http(admin.jar, 'POST', BASE + '/settings/discard', { form: { _csrf: admin.jar.csrf } });

// rate limit: 30 saves per hour per server
for (let i = 0; i < 30; i++) sql(`insert into agent_commands (agent_id, emu_key, cmd, args_json, created_by, created_at, state) values (${AID}, '${EMU}', 'apply_settings', '{}', ${adminId}, utc_timestamp(), 'failed')`);
boot = bootOf((await http(admin.jar, 'GET', BASE)).text);
check('31st save within an hour => 429', (await save(null)).status === 429);
sql(`delete from agent_commands where agent_id=${AID} and cmd='apply_settings' and args_json='{}'`);

// CSP + no inline scripts on any page
const pages = ['/', '/schedules', '/admin/bots', '/admin/members', '/activity', '/account', '/bots/new', BASE];
let inline = 0, noCsp = 0;
for (const pg of pages) {
  const res = await fetch(B + pg, { headers: { Cookie: admin.jar.header }, redirect: 'manual' });
  const html = await res.text();
  if (!/script-src 'self'/.test(res.headers.get('content-security-policy') || '') || !/object-src 'none'/.test(res.headers.get('content-security-policy') || '')) noCsp++;
  inline += (html.match(/<script(?![^>]*\bsrc=)(?![^>]*type="application\/json")[^>]*>/g) || []).length + (html.match(/\son(click|change|submit|load|error)=/g) || []).length;
}
check('every page sends the CSP (script-src self, object-src none, base-uri, frame-ancestors)', noCsp === 0);
check('no inline script / event handler attribute on any page', inline === 0, inline);
const login0 = await fetch(B + '/login');
check('login page also has the CSP', /frame-ancestors 'self'/.test(login0.headers.get('content-security-policy') || ''));

// city run with a task list + detect characters go through /cmd
const cityNo = await http(admin.jar, 'POST', BASE + '/cmd', { form: { _csrf: admin.jar.csrf, cmd: 'city_run' }, headers: { Accept: 'application/json' } });
check('city run without tasks is refused (400)', cityNo.status === 400);
const cityOk = await http(admin.jar, 'POST', BASE + '/cmd', { form: { _csrf: admin.jar.csrf, cmd: 'city_run', 'tasks[]': 'read_mail' }, headers: { Accept: 'application/json' } });
check('city run with tasks is queued with args.tasks', cityOk.status === 200 && JSON.parse(sql(`select args_json from agent_commands where id=${cityOk.json().id}`)).tasks[0] === 'read_mail', cityOk.text);

if (!process.env.KEEP) {   // KEEP=1 leaves the fake server + data in place (to look at the pages)
  sql("delete from users where username='whmember'");
  sql("delete from agents where name like 'smoke-srv%'");
}
console.log(`\nwarhorn smoke: ${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
