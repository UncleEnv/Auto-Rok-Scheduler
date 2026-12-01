// Smoke test for the Marches CHARACTER TABS on the Warhorn bot page + the proxy /wh/api/bot/<agent>/<emu>/characters (LOCAL stack only).
//   node .claude/skills/portal-local-test/scripts/smoke-wh-tabs.mjs          (SHOTS=<dir> saves desktop + phone screenshots, KEEP=1 keeps the seeded data)
// Seeds members tabOwner / tabForeign, one fake bot server (agent) of tabOwner with two emulators: leidian1 = multi-character config with 4 enabled
// characters (+1 disabled), leidian2 = a config without a cycle (no tabs). The data service is a tiny fake on 127.0.0.1:5392 that records what the
// portal asked (agents=, config name) and answers with extra private fields the proxy must drop. Browser checks via headless Edge (CDP).
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';

const B = process.env.B || 'http://127.0.0.1:8088';
const T = process.env.TEMP + '/portal-stack';
const CFG = T + '/cfg/config.json';
const FAKE_PORT = 5392;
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
const setCfg = (patch) => { const c = JSON.parse(readFileSync(CFG, 'utf8')); Object.assign(c, patch); writeFileSync(CFG, JSON.stringify(c)); };
const cfg0 = JSON.parse(readFileSync(CFG, 'utf8'));
const origWh = cfg0.warhorn_data;

// ---------------------------------------------------------------- fake data service
const asked = [];
const CHARS = [
  { governor: 'Tenacious', label: 'Tenacious', role: 'main', slotIndex: 0, active: false, marchesOut: 1, queueSize: 5, playerId: 123456789, power: 99999999, city: { x: 10, y: 20 }, avatarUrl: '/api/governors/Tenacious/avatar', avatarFrameUrl: '/api/governors/Tenacious/avatar-frame',
    conduct: { score: 92, level: 1, levelName: 'Excellent', seenAt: '2026-12-01T08:00:00Z' }, resources: { food: 400000000, wood: 300000000, stone: 100000000, gold: 44400000, gems: 5 } },
  { governor: 'FarmOne', label: 'FarmOne', role: 'farm', slotIndex: 1, active: false, marchesOut: 0, queueSize: 5, playerId: 223456789, avatarUrl: '/api/governors/FarmOne/avatar', avatarFrameUrl: '/api/governors/FarmOne/avatar-frame', conduct: { score: 70, level: 2, levelName: 'Good', seenAt: '2026-12-01T08:00:00Z' }, resources: { food: 1000000, wood: 2000000, stone: 3000000, gold: 4000000, gems: 1 } },
  { governor: 'FarmTwo', label: 'FarmTwo', role: 'farm', slotIndex: 2, active: false, marchesOut: 2, queueSize: 4, playerId: 323456789, avatarUrl: '/api/governors/FarmTwo/avatar', avatarFrameUrl: null, conduct: { score: 35, level: 4, levelName: 'At Risk', seenAt: '2026-12-01T08:00:00Z' }, resources: { food: 5, wood: 5, stone: 5, gold: 5, gems: 0 } },
  { governor: null, label: 'FarmThree', role: 'farm', slotIndex: 3, active: false, marchesOut: null, queueSize: null, conduct: null, resources: null },
];
// ---- real (small) images for the avatar + frame: a gradient disc-able square and a gold ring with a transparent hole (what Warhorn's CDN frames look like)
const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function png(w, h, px) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 4 + 1) + 1 + x * 4, [r, g, b, a] = px(x, y); raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = a; }
  const chunk = (t, d) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td)); return Buffer.concat([l, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const AVATAR_PNG = png(96, 96, (x, y) => [40 + x * 2, 90 + y, 200 - x, 255]);
const FRAME_PNG = png(110, 110, (x, y) => { const d = Math.hypot(x - 54.5, y - 54.5); return d > 36 && d < 52 ? [226, 178, 70, 255] : d >= 52 && d < 54 ? [120, 80, 20, 200] : [0, 0, 0, 0]; });
// smallest valid JPEG (1x1) - for the magic-byte path of a jpeg avatar
const TINY_JPG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k=', 'base64');
let fakeMode = 'ok', avMode = 'ok';
const fake = createServer((req, res) => {
  asked.push({ url: req.url, key: req.headers['x-warhorn-key'] });
  const av = /^\/api\/governors\/([^/]+)\/(avatar|avatar-frame)\?agents=\d+$/.exec(req.url);
  if (av) {
    const gov = decodeURIComponent(av[1]), frame = av[2] === 'avatar-frame';
    if (avMode === 'down' || (frame && gov === 'FarmTwo') || !['Tenacious', 'FarmOne', 'FarmTwo'].includes(gov)) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{"error":"nope"}'); return; }
    if (avMode === 'html') { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end('<html><script>alert(1)</script></html>'); return; }
    if (avMode === 'text') { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(frame ? FRAME_PNG : AVATAR_PNG); return; }
    if (avMode === 'big') { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(Buffer.concat([AVATAR_PNG, Buffer.alloc(1100 * 1024)])); return; }
    if (avMode === 'ok') { res.writeHead(200, { 'Content-Type': gov === 'FarmTwo' ? 'image/jpeg' : 'image/png', 'Cache-Control': 'public, max-age=3600' }); res.end(gov === 'FarmTwo' ? TINY_JPG : frame ? FRAME_PNG : AVATAR_PNG); return; }
  }
  if (fakeMode === 'err') { res.writeHead(500); res.end('boom'); return; }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ account: 'x', activeCharacter: 'FarmOne', characters: CHARS, totals: {} }));
});
await new Promise((r) => fake.listen(FAKE_PORT, '127.0.0.1', r));
setCfg({ warhorn_data: { url: `http://127.0.0.1:${FAKE_PORT}`, key: 'tabkey' } });

// ---------------------------------------------------------------- members + fake bot server
const admin = await login('admin', 'localadmin1');
check('admin login', admin.ok);
sql("delete from users where username in ('tabOwner','tabForeign')");
sql("delete from agents where name = 'tabs-srv'");
for (const [u, p] of [['tabOwner', 'memberpwO1'], ['tabForeign', 'memberpwF1']]) {
  await http(admin.jar, 'POST', '/admin/members/save', { form: { _csrf: admin.jar.csrf, id: 0, username: u, display_name: `Tab ${u}`, role: 'member', password: p } });
}
const ownerId = sql("select id from users where username='tabOwner'");
const TOKEN = 'rba_' + 'T'.repeat(43);
sql(`insert into agents (user_id, name, token_hash, created_at) values (${ownerId}, 'tabs-srv', '${createHash('sha256').update(TOKEN).digest('hex')}', utc_timestamp())`);
const AID = sql("select id from agents where name='tabs-srv'");
const owner = await login('tabOwner', 'memberpwO1'), foreign = await login('tabForeign', 'memberpwF1');
check('members can log in', owner.ok && foreign.ok);

const now = new Date();
const iso = (ms = 0) => new Date(now.getTime() + ms).toISOString().replace(/\.\d+Z$/, 'Z');
const baseSettings = (mc) => ({
  num_marches: 3, resend_delay_min: 5, resend_delay_max: 15, farming_mode: 'resources', farming_enabled: true, debug_screenshots: false, profile_name: 'P',
  adb_host: '127.0.0.1', adb_port: 5557, emulator_type: 'ldplayer', gem_take_disputed: false, gem_max_distance_km: 150, gem_stay_in_zone: true, gem_known_first: true,
  combined_mode: false, wait_all_home: true, march_select_mode: 'preset',
  march_slots: [0, 1, 2].map((i) => ({ slot_id: i, resource_type: ['gold_ml', 'stone', 'wood'][i], enabled: true, preset_color: 'blue', preset_number: i + 1 })),
  rest: { enabled: true, min_minutes: 120, max_minutes: 150 }, captcha: { enabled: true, use_2captcha: false, api_key: '***', poll_interval_s: 5, poll_timeout_s: 180, max_retries: 2 },
  city_management: { enabled: false, interval_minutes: 60, tasks: { read_mail: true } }, features: {}, multi_character: mc,
});
const cycle = { enabled: true, settle_after_switch_s: 5, characters: [
  { slot_index: 3, label: 'FarmThree', role: 'farm', enabled: true }, { slot_index: 0, label: 'Tenacious', role: 'main', enabled: true },
  { slot_index: 2, label: 'FarmTwo', role: 'farm', enabled: true }, { slot_index: 1, label: 'FarmOne', role: 'farm', enabled: true }, { slot_index: 4, label: 'Disabled Guy', role: 'farm', enabled: false }] };
const upload = (name, mc) => ({ name, gameAccount: 'ga-aaaaaaaaaaaa', account: { name, emulator_type: 'ldplayer', adb_host: '127.0.0.1', adb_port: 5557, vm: 'x', captcha_api_key: '***' },
  settings: baseSettings(mc), version: 1, hash: 'b'.repeat(64), updatedAt: iso(), source: 'agent' });
// march data per character: n marches out of `size`; resource level = marker so the bars differ
const mk = (n, size, resource, live) => ({ governor: 'x', confirmedAt: iso(-3 * 3600000), queueSize: size, outCount: n, queueLive: live, presets: [],
  marches: Array.from({ length: n }, (_, i) => ({ marchId: i + 1, preset: i + 1, commanders: [{ id: 5, name: 'Sun Tzu', level: 60, rarity: 'legendary' }], resource, level: 6, node: { x: 1, y: 2 }, total: 100000, gatheredNow: 1000, ratePerHour: 90000, status: 'gathering', start: iso(-600000), end: iso(2400000), returnEta: iso(2700000), fromQueue: live })) });
const shapes = { Tenacious: [1, 5, 'gold'], FarmOne: [3, 5, 'stone'], FarmTwo: [2, 4, 'wood'], FarmThree: [4, 5, 'food'] };
let lastBeat = 0;
async function beat(liveName) {
  await sleep(Math.max(0, 700 - (Date.now() - lastBeat)));
  lastBeat = Date.now();
  const tl = Object.entries(shapes).map(([label, [n, size, res]]) => ({ label, key: label, live: label === liveName, selected: label === liveName, data: mk(n, size, res, label === liveName) }));
  const body = { version: '9.9.9-test', uptimeSec: 100, configs: [upload('Tabs Cycle', cycle), upload('Tabs Solo', { enabled: false, characters: [] })],
    emulators: [
      { key: 'leidian1', name: 'LDPlayer 1', adb: '127.0.0.1:5557', running: true, bot: { config: 'Tabs Cycle', title: 'Cycle bot', state: 'running', detail: 'x', character: liveName, gameAccount: 'ga-aaaaaaaaaaaa', mode: 'resources', marchesOut: shapes[liveName][0], marchesTotal: shapes[liveName][1], marches: tl.find((r) => r.live).data, timeline: tl } },
      { key: 'leidian2', name: 'LDPlayer 2', adb: '127.0.0.1:5559', running: true, bot: { config: 'Tabs Solo', title: 'Solo bot', state: 'running', detail: 'x', character: 'Solo', mode: 'resources', marchesOut: 2, marchesTotal: 3, marches: mk(2, 3, 'stone', true), timeline: [{ label: 'Solo', key: 'Solo', live: true, data: mk(2, 3, 'stone', true) }] } }] };
  const res = await fetch(B + '/api/agent/v1/heartbeat', { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return res.status;
}
check('heartbeat accepted (live = FarmOne)', (await beat('FarmOne')) === 200);

// ---------------------------------------------------------------- the proxy
const P = `/wh/api/bot/${AID}/leidian1/characters`;
const anon = await http(new Jar(), 'GET', P);
check('anonymous -> login redirect, no data', anon.status === 302 || anon.status === 303 || anon.status === 401, anon.status);
let r = await http(owner.jar, 'GET', P);
let j = r.json();
check('owner: 200 + 4 characters', r.status === 200 && j?.characters?.length === 4, r.text);
check('owner: only the whitelisted fields (no player id, power, city, avatar URLs, active, gems)', j && j.characters.every((c) => Object.keys(c).sort().join() === 'avatar,avatarFrame,conduct,governor,label,marchesOut,queueSize,resources,role,slotIndex')
  && !/playerId|power|city|avatarUrl|avatarFrameUrl|api\/governors|"x"|gems|"active"/.test(r.text) && Object.keys(j.characters[0].resources).sort().join() === 'food,gold,stone,wood', r.text);
check('owner: avatar / avatarFrame are booleans (Tenacious + FarmOne: both, FarmTwo: avatar only, FarmThree: none)', j?.characters[0].avatar === true && j.characters[0].avatarFrame === true && j.characters[2].avatar === true && j.characters[2].avatarFrame === false && j.characters[3].avatar === false && j.characters[3].avatarFrame === false, JSON.stringify(j?.characters.map((c) => [c.avatar, c.avatarFrame])));
check('owner: conduct + resources passed through', j?.characters[0].conduct.score === 92 && j.characters[0].resources.gold === 44400000 && j.characters[3].conduct === null && j.characters[3].resources === null);
const q = asked.at(-1)?.url || '';
check('data service was asked with agents=<this agent> and the config name from our own table', q === `/api/accounts/Tabs%20Cycle/characters?agents=${AID}` && asked.at(-1).key === 'tabkey', q);
r = await http(owner.jar, 'GET', P + `?agents=99&member=1&x=1`);
check('browser-supplied agents / member are ignored', r.status === 200 && asked.at(-1).url === `/api/accounts/Tabs%20Cycle/characters?agents=${AID}`, asked.at(-1)?.url);
r = await http(foreign.jar, 'GET', P);
check('foreign member: 403', r.status === 403 && !r.text.includes('Tenacious'), r.status);
r = await http(admin.jar, 'GET', P);
check('admin: 200', r.status === 200);
check('unknown agent id: 404', (await http(owner.jar, 'GET', '/wh/api/bot/999999/leidian1/characters')).status === 404);
check('unknown emulator: 404', (await http(owner.jar, 'GET', `/wh/api/bot/${AID}/nope/characters`)).status === 404);
check('bad id (non-numeric / injection): 404, never forwarded', (await http(owner.jar, 'GET', '/wh/api/bot/abc/leidian1/characters')).status === 404 && (await http(owner.jar, 'GET', `/wh/api/bot/${AID}/leidian1%2F..%2Fx/characters`)).status === 404);
check('POST is refused (405)', (await http(owner.jar, 'POST', P, { form: { _csrf: owner.jar.csrf } })).status === 405);
fakeMode = 'err';
r = await http(owner.jar, 'GET', P);
check('data service answers 500 -> friendly 502 without internals', r.status === 502 && !r.text.includes('boom'), r.text);
fakeMode = 'ok';
setCfg({ warhorn_data: { url: 'http://127.0.0.1:5399', key: 'tabkey' } });   // nothing listens there
r = await http(owner.jar, 'GET', P);
check('data service down -> 502', r.status === 502, r.status);
setCfg({ warhorn_data: { url: `http://127.0.0.1:${FAKE_PORT}`, key: 'tabkey' } });

// ---------------------------------------------------------------- the avatar proxy
async function bin(jar, path, extra = {}) {
  const res = await fetch(B + path, { headers: { Cookie: jar.header, ...extra }, redirect: 'manual' });
  return { status: res.status, type: res.headers.get('content-type') || '', h: res.headers, buf: Buffer.from(await res.arrayBuffer()) };
}
const AV = (slot, frame = false) => `/wh/api/bot/${AID}/leidian1/avatar${frame ? '-frame' : ''}/${slot}`;
let a = await bin(owner.jar, AV(0));
// CHANGED 2026-12-01: 5-min private cache + ETag (was a day) so an in-game avatar change shows within minutes
check('avatar: owner 200 image/png with the service bytes, nosniff, private 5-min cache + ETag',
  a.status === 200 && a.type === 'image/png' && a.buf.equals(AVATAR_PNG) && a.h.get('x-content-type-options') === 'nosniff' && /private/.test(a.h.get('cache-control')) && /max-age=300/.test(a.h.get('cache-control')) && !/public|no-store/.test(a.h.get('cache-control')) && /^"[0-9a-f]{20}"$/.test(a.h.get('etag') || ''),
  `${a.status} ${a.type} ${a.buf.length} ${a.h.get('cache-control')} ${a.h.get('etag')}`);
check('avatar: governor resolved server-side (data service asked for Tenacious with agents=<this agent>)', asked.at(-1).url === `/api/governors/Tenacious/avatar?agents=${AID}` && asked.at(-1).key === 'tabkey', asked.at(-1).url);
{
  const etag = a.h.get('etag');
  const r304 = await bin(owner.jar, AV(0), { 'If-None-Match': etag });
  check('avatar: revalidation with the same ETag -> 304, no body', r304.status === 304 && r304.buf.length === 0, `${r304.status} ${r304.buf.length}`);
  const rOther = await bin(owner.jar, AV(0), { 'If-None-Match': '"0000000000000000dead"' });
  check('avatar: a stale ETag (image changed in-game) -> 200 with the bytes', rOther.status === 200 && rOther.buf.equals(AVATAR_PNG), `${rOther.status}`);
  const rFrame = await bin(owner.jar, AV(0, true));
  check('avatar-frame: its own ETag (different bytes -> different ETag)', rFrame.status === 200 && (rFrame.h.get('etag') || '') !== etag, `${rFrame.h.get('etag')} vs ${etag}`);
}
a = await bin(owner.jar, AV(0, true));
check('avatar-frame: owner 200 image/png bytes', a.status === 200 && a.type === 'image/png' && a.buf.equals(FRAME_PNG) && asked.at(-1).url === `/api/governors/Tenacious/avatar-frame?agents=${AID}`, `${a.status} ${a.type}`);
a = await bin(owner.jar, AV(2));
check('avatar: a jpeg (magic bytes) is served as image/jpeg', a.status === 200 && a.type === 'image/jpeg' && a.buf.equals(TINY_JPG), `${a.status} ${a.type}`);
a = await bin(owner.jar, AV(0) + '?governor=Evil&agents=99&member=1');
check('avatar: a client-supplied governor / agents / member is ignored', a.status === 200 && asked.at(-1).url === `/api/governors/Tenacious/avatar?agents=${AID}`, asked.at(-1).url);
check('avatar: slot of a character without a governor (3) / unknown slot (9) / out-of-range (100) / not a number: 404',
  (await bin(owner.jar, AV(3))).status === 404 && (await bin(owner.jar, AV(9))).status === 404 && (await bin(owner.jar, AV(100))).status === 404 && (await bin(owner.jar, AV('abc'))).status === 404);
check('avatar-frame the service has no image for (FarmTwo): 404', (await bin(owner.jar, AV(2, true))).status === 404);
a = await bin(foreign.jar, AV(0));
check('avatar: foreign member 403, no image bytes', a.status === 403 && !a.buf.equals(AVATAR_PNG), a.status);
check('avatar: admin 200', (await bin(admin.jar, AV(0))).status === 200);
a = await bin(new Jar(), AV(0));
check('avatar: anonymous gets no image (login redirect / 401)', [301, 302, 303, 401].includes(a.status) && !a.buf.equals(AVATAR_PNG), a.status);
check('avatar: unknown agent / unknown emulator: 404', (await bin(owner.jar, `/wh/api/bot/999999/leidian1/avatar/0`)).status === 404 && (await bin(owner.jar, `/wh/api/bot/${AID}/nope/avatar/0`)).status === 404);
for (const [mode, why] of [['html', 'html body behind an image content type (no magic bytes)'], ['text', 'real PNG bytes but content-type text/html'], ['big', 'larger than 1 MB'], ['down', 'service answers 404']]) {
  avMode = mode; a = await bin(owner.jar, AV(0));
  check(`avatar refused (${why}): 404, no body`, a.status === 404 && !a.type.startsWith('image/') && !/script/.test(a.buf.toString()), `${a.status} ${a.type}`);
}
avMode = 'ok';
fakeMode = 'err'; a = await bin(owner.jar, AV(0));
check('avatar: data service 500 -> 404 (the tab keeps its initials)', a.status === 404, a.status);
fakeMode = 'ok';
setCfg({ warhorn_data: { url: 'http://127.0.0.1:5399', key: 'tabkey' } });
a = await bin(owner.jar, AV(0));
check('avatar: data service down -> 404', a.status === 404, a.status);
setCfg({ warhorn_data: { url: `http://127.0.0.1:${FAKE_PORT}`, key: 'tabkey' } });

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
  edge = spawn(EDGE, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'whtab-edge-'))}`, '--no-first-run', '--disable-gpu', '--timezone=Europe/Amsterdam', 'about:blank'], { stdio: 'ignore' });
  let cdp;
  for (let i = 0; i < 40; i++) { try { cdp = await cdpSession(port); break; } catch { await sleep(500); } }
  check('headless Edge started', !!cdp);
  if (cdp) {
    const { send, evalJs } = cdp;
    const errors = [], requested = [];
    cdp.onEvent((m) => {
      if (m.method === 'Network.requestWillBeSent') requested.push(m.params.request.url);
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args?.map((a) => a.value || a.description).join(' '));
      if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error' && !/favicon/.test(m.params.entry.url || '')) errors.push(m.params.entry.text + ' ' + (m.params.entry.url || ''));
    });
    await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable'); await send('Network.enable');
    await send('Network.clearBrowserCookies');
    for (const [name, value] of Object.entries(owner.jar.c)) await send('Network.setCookie', { name, value, url: B, httpOnly: true });
    const waitFor = async (expr, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await evalJs(expr)) return true; await sleep(150); } return false; };
    const phone = (on) => send('Emulation.setDeviceMetricsOverride', on ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: true } : { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
    const open = async (emu) => { await send('Page.navigate', { url: `${B}/warhorn/${AID}/${emu}` }); await sleep(600); };
    const sel = `(document.querySelector('.mq-tab[aria-selected=true] .mq-tn')||{}).textContent`;
    const rowsN = `document.querySelectorAll('#wh-marches .mq-row:not(.empty)').length`;
    const shot = async (name) => { if (!process.env.SHOTS) return; mkdirSync(process.env.SHOTS, { recursive: true }); const s = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); writeFileSync(join(process.env.SHOTS, name), Buffer.from(s.result.data, 'base64')); };
    const click = (name) => evalJs(`[...document.querySelectorAll('.mq-tab')].find(b=>b.querySelector('.mq-tn').textContent===${JSON.stringify(name)}).click()`);

    // ---- desktop: tabs, default = logged in
    await phone(false); await open('leidian1');
    check('4 tabs on the cycle account, one per ENABLED character, ordered by slot', await waitFor(`document.querySelectorAll('.mq-tab').length === 4`) && JSON.stringify(await evalJs(`[...document.querySelectorAll('.mq-tn')].map(e=>e.textContent)`)) === '["Tenacious","FarmOne","FarmTwo","FarmThree"]', await evalJs(`[...document.querySelectorAll('.mq-tn')].map(e=>e.textContent)`));
    check('tablist / tab roles, exactly one selected, it is the logged-in character', await evalJs(`document.querySelector('[role=tablist]')!==null && document.querySelectorAll('.mq-tabs [role=tab][aria-selected=true]').length===1`) && (await evalJs(sel)) === 'FarmOne');
    check('data service rows arrive: MAIN badge, conduct chips, resources, Active now', await waitFor(`document.querySelectorAll('.mq-cond').length === 3`), await evalJs(`document.querySelector('.mq-tabs').textContent`));
    const txt = await evalJs(`document.querySelector('.mq-tabs').innerText.replace(/\\s+/g,' ')`);
    check('tab text: main badge, 92, 844.4M res, Active now, counts from the LIVE rows (1/5, 3/5, 2/4, 4/5)', /MAIN/.test(txt) && txt.includes('92') && txt.includes('844.4M res') && txt.includes('Active now') && ['1/5', '3/5', '2/4', '4/5'].every((c) => txt.includes(c)), txt);
    check('conduct level colours: 92 = lv1, 35 = lv4', await evalJs(`!!document.querySelector('.mq-cond.lv1') && !!document.querySelector('.mq-cond.lv4')`));
    check('logged-in tab: bars of FarmOne (3 rows), "live queue" chip shown', (await evalJs(rowsN)) === 3 && await evalJs(`!!document.querySelector('#wh-marches .chip.live')`));
    check('avatars: 3 tabs show a round image (loaded), FarmThree keeps its initials; 2 frames drawn over the avatars', await waitFor(`document.querySelectorAll('.mq-tav.has-img').length === 3`)
      && await evalJs(`[...document.querySelectorAll('.mq-av-img')].every(i=>i.complete&&i.naturalWidth>0)`) && (await evalJs(`document.querySelectorAll('.mq-av-frame').length`)) === 2
      && await evalJs(`(()=>{const t=[...document.querySelectorAll('.mq-tab')].find(b=>b.querySelector('.mq-tn').textContent==='FarmThree').querySelector('.mq-tav'); return !t.classList.contains('has-img') && getComputedStyle(t.querySelector('.mq-av-txt')).visibility==='visible'})()`));
    check('avatars: every image comes from the portal itself (/wh/api/bot/.../avatar...), never a CDN host; the frame is above the avatar',
      requested.filter((u) => /avatar/.test(u)).length >= 5 && requested.filter((u) => /avatar/.test(u)).every((u) => u.startsWith(B + '/wh/api/bot/')) && await evalJs(`(()=>{const f=document.querySelector('.mq-av-frame'), a=document.querySelector('.mq-av-img'); return +getComputedStyle(f).zIndex > +getComputedStyle(a).zIndex && f.getBoundingClientRect().width > a.getBoundingClientRect().width})()`), requested.filter((u) => /avatar/.test(u)).join(' '));
    check('no layout shift: every tab avatar box is 34x34 (image or initials) and all tabs have the same height', await evalJs(`(()=>{const bx=[...document.querySelectorAll('.mq-tav')].map(e=>{const r=e.getBoundingClientRect();return Math.round(r.width)+'x'+Math.round(r.height)}); const hs=new Set([...document.querySelectorAll('.mq-tab')].map(e=>Math.round(e.getBoundingClientRect().height))); return bx.every(v=>v==='34x34') && hs.size===1})()`));
    check('live tab keeps its pulsing dot above the frame', await evalJs(`(()=>{const d=document.querySelector('.mq-tab.live .mq-tdot'); return !!d && +getComputedStyle(d).zIndex >= 3})()`));
    await shot('tabs_desktop.png');
    await click('FarmThree');
    check('click FarmThree: selected, its 4 bars shown', (await evalJs(sel)) === 'FarmThree' && (await evalJs(rowsN)) === 4);
    check('non-live tab: "confirmed at login", never the live queue chip', await evalJs(`document.querySelector('#wh-marches .mq-conf').textContent.includes('confirmed at login') && !document.querySelector('#wh-marches .chip.live')`));
    await click('Tenacious');
    check('click Tenacious: 1 bar', (await evalJs(sel)) === 'Tenacious' && (await evalJs(rowsN)) === 1);
    // keyboard
    await evalJs(`document.querySelector('.mq-tab[aria-selected=true]').focus()`);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 });
    await sleep(200);
    check('keyboard: ArrowRight selects + focuses the next tab', (await evalJs(sel)) === 'FarmOne' && await evalJs(`document.activeElement.getAttribute('role')==='tab' && document.activeElement.getAttribute('aria-selected')==='true'`));
    // switching character in the game: the selection follows unless the user clicked within 2 minutes
    check('heartbeat: bot switched to FarmTwo', (await beat('FarmTwo')) === 200);
    await sleep(6500);
    check('user clicked a tab < 2 min ago: the selection is kept (FarmOne) while Active now moved to FarmTwo', (await evalJs(sel)) === 'FarmOne' && await evalJs(`document.querySelector('.mq-tab.live .mq-tn').textContent==='FarmTwo'`), await evalJs(sel));
    await open('leidian1');
    check('fresh page: default = new logged-in FarmTwo (2 bars)', await waitFor(`(${sel})==='FarmTwo'`) && (await evalJs(rowsN)) === 2);
    check('heartbeat: bot switches to Tenacious', (await beat('Tenacious')) === 200);
    check('no click yet: the selection follows the switch (<= ~10 s)', await waitFor(`(${sel})==='Tenacious'`, 12000));
    check('char fetch is throttled (one request per page load so far, not one per poll)', requested.filter((u) => u.endsWith('/characters')).length <= 8, requested.filter((u) => u.endsWith('/characters')).length);

    // ---- the images fail (html body served as png -> proxy 404): error listeners fall back to the initials, tab size unchanged
    avMode = 'html'; await send('Network.setCacheDisabled', { cacheDisabled: true });   // the browser caches good avatars for a day: bypass it here
    await open('leidian1');
    check('images refused by the proxy: initials shown in every tab, no broken-image icons, same box size', await waitFor(`document.querySelectorAll('.mq-tab').length === 4`) && await waitFor(`document.querySelectorAll('.mq-av-i').length === 0 && document.querySelectorAll('.mq-tav.has-img').length === 0`, 8000)
      && await evalJs(`[...document.querySelectorAll('.mq-tav')].every(e=>{const r=e.getBoundingClientRect(); return Math.round(r.width)===34 && getComputedStyle(e.querySelector('.mq-av-txt')).visibility==='visible'})`), await evalJs(`document.querySelector('.mq-tabs').innerHTML.slice(0,400)`));
    await shot('tabs_fallback_initials.png');
    avMode = 'ok'; await send('Network.setCacheDisabled', { cacheDisabled: false });

    // ---- no cycle: no tabs, card unchanged
    await open('leidian2');
    check('account without a cycle: Marches card rendered, NO tabs', await waitFor(`!!document.querySelector('#wh-marches .mq-card')`) && (await evalJs(`document.querySelectorAll('.mq-tab,.mq-tabs').length`)) === 0 && await evalJs(`!!document.querySelector('#wh-marches .chip.live')`));

    // ---- data service down: tabs still render from the live rows
    setCfg({ warhorn_data: { url: 'http://127.0.0.1:5399', key: 'tabkey' } });
    await open('leidian1');
    check('data service down: tabs render (names, counts, Active now), no conduct / res, initials only (no avatar request can be made)', await waitFor(`document.querySelectorAll('.mq-tab').length === 4`) && (await evalJs(`document.querySelectorAll('.mq-av-i').length`)) === 0 && await sleep(1500) === undefined && (await evalJs(`document.querySelectorAll('.mq-cond').length`)) === 0
      && /Active now/.test(await evalJs(`document.querySelector('.mq-tabs').innerText`)) && !/ res/.test(await evalJs(`document.querySelector('.mq-tabs').innerText`)) && /4\/5/.test(await evalJs(`document.querySelector('.mq-tabs').innerText`)));
    setCfg({ warhorn_data: { url: `http://127.0.0.1:${FAKE_PORT}`, key: 'tabkey' } });

    // ---- phone
    await phone(true); await open('leidian1');
    await waitFor(`document.querySelectorAll('.mq-cond').length === 3`);
    await sleep(500);
    const lay = await evalJs(`(()=>{const vw=document.documentElement.clientWidth; const cards=[...document.querySelectorAll('main .mq-card, main .panel')].filter(e=>e.getBoundingClientRect().width>0).map(e=>Math.round(e.getBoundingClientRect().width)); const s=document.querySelector('.mq-tabs'); const over=[]; for(const e of document.querySelectorAll('main *')){const b=e.getBoundingClientRect(); if(b.width>0&&b.right>vw+1&&!e.closest('.mq-tabs')&&![...e.children].some(c=>c.getBoundingClientRect().right>vw+1)) over.push(e.tagName.toLowerCase()+'.'+String(e.className).split(' ')[0]);} return {vw, scrollW:document.documentElement.scrollWidth, cards:[...new Set(cards)], tabsScroll:s.scrollWidth, tabsClient:s.clientWidth, over:over.slice(0,6)}})()`);
    check('phone 390 px: no horizontal page overflow', lay.scrollW <= lay.vw, JSON.stringify(lay));
    check('phone: the tab row scrolls inside the card (wider than its box), nothing else sticks out', lay.tabsScroll > lay.tabsClient && lay.over.length === 0, JSON.stringify(lay));
    check('phone: the Marches card is as wide as the other cards', lay.cards.length === 1 || Math.max(...lay.cards) - Math.min(...lay.cards) <= 1, JSON.stringify(lay.cards));
    await shot('tabs_phone.png');
    const realErrors = errors.filter((e) => !/502 \(Bad Gateway\).*\/characters/.test(e) && !/404 \(Not Found\).*\/avatar/.test(e) && !/404 \(Not Found\).*\/d\/governors\/.*\/bag/.test(e));   // (the stubbed characters have no bag in the data service) the deliberate data-service-down and refused-image steps
    check('no console errors / exceptions (besides the deliberate 502 of the data-service-down step)', realErrors.length === 0, realErrors.join(' | '));
    cdp.ws.close();
  }
  edge?.kill();
}

setCfg({ warhorn_data: origWh });
fake.close();
if (!process.env.KEEP) { sql("delete from users where username in ('tabOwner','tabForeign')"); sql("delete from agents where name = 'tabs-srv'"); }
console.log(`\nwh tabs smoke: ${pass}/${pass + fail} passed`);
process.exit(fail ? 1 : 0);
