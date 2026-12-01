<?php
declare(strict_types=1);

// Warhorn statistics (2026-11-30): the "Statistics" page (/stats) and its session-checked proxy to the Warhorn DATA SERVICE
// (Warhorn.DataService, 127.0.0.1 only; config.json "warhorn_data": {"url": "http://127.0.0.1:5091", "key": "<X-Warhorn-Key>"}).
//
//   GET /stats                         the page (templates/stats.php + public/assets/wh-stats.js)
//   GET /wh/api/stats/scopes           -> /api/stats/scopes   (member? for admins)
//   GET /wh/api/stats/scope            -> /api/stats/scope    (scope, from, to, tz, bucket, member?)
//   GET /wh/api/stats/range            -> /api/stats/range    (from, to, tz, bucket, governor, member?)
//   GET /wh/api/stats/daily            -> /api/stats/daily    (days, governor, tz, member?)
//   GET /wh/api/bot/<agent>/<emu>/characters -> /api/accounts/<config>/characters (Marches character tabs; wh_data_bot_characters)
//   GET /wh/api/bot/<agent>/<emu>/avatar/<slot> | avatar-frame/<slot> -> the governor's image BYTES via /api/governors/<name>/avatar[-frame]
//       (1.3.3; governor resolved server-side from that config's character rows, never client-supplied; wh_data_bot_avatar)
//
// SECURITY: the service trusts whatever `agents=` it is given, so the browser NEVER supplies it. It is derived here from the
// session: a member gets the ids of their own agents, an admin gets `all` or - with `member=<user id>` - that member's agents.
// Only the whitelisted paths and parameters (each validated) are forwarded; an `agents=` from the browser is dropped. The key
// never reaches the browser. Errors the service raises about the request (400/404) pass through, everything else
// (down, bad key, 5xx, timeout) becomes a friendly 502 so no internals leak.

require_once __DIR__ . '/warhorn_map.php';    // the Map page shell (Phase C 2b)
require_once __DIR__ . '/warhorn_view.php';   // the general scoped read proxy /wh/api/d/... (Phase C)

const WH_DATA_TIMEOUT = 20;          // seconds for the whole request
const WH_DATA_MAX_BYTES = 6_000_000; // a month of hourly buckets for a big scope is well below this

/** Whitelist: endpoint => [service path, allowed query parameters]. */
function wh_data_endpoints(): array
{
    return [
        'scopes' => ['/api/stats/scopes', []],
        'scope'  => ['/api/stats/scope',  ['scope', 'from', 'to', 'tz', 'bucket']],
        'range'  => ['/api/stats/range',  ['from', 'to', 'tz', 'bucket', 'governor']],
        'daily'  => ['/api/stats/daily',  ['days', 'governor', 'tz']],
    ];
}

/** Validates one forwarded parameter; returns the clean string or null (= drop the request as bad). */
function wh_data_param(string $name, mixed $v): ?string
{
    if (!is_string($v) || strlen($v) > 200 || preg_match('/[\x00-\x1f\x7f]/', $v)) return null;
    switch ($name) {
        case 'from':
        case 'to':
            return preg_match('/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,7})?)?(Z|[+-]\d{2}:\d{2})$/', $v) ? $v : null;
        case 'tz':
            return preg_match('#^(UTC|[A-Za-z][A-Za-z0-9_+\-]{0,30}(/[A-Za-z0-9_+\-]{1,40}){0,2})$#', $v) ? $v : null;
        case 'bucket':
            return in_array($v, ['hour', 'day', 'auto'], true) ? $v : null;
        case 'days':
            return preg_match('/^\d{1,3}$/', $v) && (int)$v >= 1 && (int)$v <= 400 ? $v : null;
        case 'scope':
            if ($v === 'all') return $v;
            return preg_match('/^(game-account:[A-Za-z0-9_-]{1,40}|governor:.{1,100}|account:.{1,100})$/us', $v) ? $v : null;
        case 'governor':
            return $v !== '' && mb_strlen($v) <= 100 ? $v : null;
    }
    return null;
}

/** The agent ids this viewer may see: [csv|'all', null] or [null, 'why not']. A member only ever gets their own. */
function wh_data_agents(array $u): array
{
    if (is_admin($u)) {
        $m = $_GET['member'] ?? '';
        if (is_string($m) && $m !== '') {
            if (!ctype_digit($m) || strlen($m) > 9) return [null, 'Unknown member.'];
            $ids = array_map('intval', array_column(rows('SELECT id FROM agents WHERE user_id = ? ORDER BY id', [(int)$m]), 'id'));
            return $ids ? [implode(',', $ids), null] : [null, ''];
        }
        return ['all', null];
    }
    $ids = array_map('intval', array_column(rows('SELECT id FROM agents WHERE user_id = ? ORDER BY id', [(int)$u['id']]), 'id'));
    return $ids ? [implode(',', $ids), null] : [null, ''];
}

function wh_data_json(int $code, array $body): never
{
    header('Cache-Control: private, no-store');
    json_out($body, $code);
}

function wh_data_down(string $why = ''): never
{
    wh_data_json(502, ['error' => 'unavailable', 'message' => 'The statistics service is not reachable right now, so no statistics can be shown. It usually comes back by itself - try again in a minute.' . ($why !== '' ? ' (' . $why . ')' : '')]);
}

/** GET against the data service; returns [status, body, content-type] or null when it cannot be reached. */
function wh_data_get(string $pathAndQuery, int $maxBytes = WH_DATA_MAX_BYTES, string $accept = 'application/json'): ?array
{
    $c = config()['warhorn_data'] ?? null;
    $base = is_array($c) ? rtrim((string)($c['url'] ?? ''), '/') : '';
    if ($base === '' || !preg_match('#^http://(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$#', $base)) return null;   // loopback only
    $hdr = "Accept: $accept\r\nConnection: close\r\n";
    $key = (string)($c['key'] ?? '');
    if ($key !== '') $hdr .= "X-Warhorn-Key: $key\r\n";
    $ctx = stream_context_create(['http' => ['method' => 'GET', 'header' => $hdr, 'timeout' => WH_DATA_TIMEOUT, 'ignore_errors' => true, 'follow_location' => 0]]);
    $body = @file_get_contents($base . $pathAndQuery, false, $ctx, 0, $maxBytes + 1);   // one byte more than allowed: the caller sees "too big"
    if ($body === false || empty($http_response_header[0])) return null;
    if (!preg_match('#^HTTP/\S+\s+(\d{3})#', $http_response_header[0], $m)) return null;
    $type = '';
    foreach ($http_response_header as $h) if (stripos($h, 'Content-Type:') === 0) $type = strtolower(trim(explode(';', substr($h, 13))[0]));
    return [(int)$m[1], $body, $type];
}

/** GET /wh/api/stats/<scopes|scope|range|daily>. */
function wh_data_api(string $endpoint): never
{
    $u = current_user();
    if (!$u) wh_data_json(401, ['error' => 'login', 'message' => 'Your session expired - sign in again.']);
    $eps = wh_data_endpoints();
    if (!isset($eps[$endpoint])) wh_data_json(404, ['error' => 'not_found', 'message' => 'Unknown statistics endpoint.']);
    [$svcPath, $allowed] = $eps[$endpoint];

    $q = [];
    foreach ($allowed as $name) {
        if (!isset($_GET[$name])) continue;
        $clean = wh_data_param($name, $_GET[$name]);
        if ($clean === null) wh_data_json(400, ['error' => 'bad_request', 'message' => "Invalid value for \"$name\"."]);
        $q[$name] = $clean;
    }
    [$agents, $why] = wh_data_agents($u);
    if ($agents === null) {
        if ($why !== '') wh_data_json(404, ['error' => 'not_found', 'message' => $why]);
        // no server paired: nothing to show (an empty scope list, not an error)
        if ($endpoint === 'scopes') wh_data_json(200, ['agents' => [], 'gameAccounts' => [], 'governors' => [], 'accounts' => [], 'withoutGameAccount' => []]);
        wh_data_json(404, ['error' => 'no_servers', 'message' => 'No bot server is paired to this account yet.']);
    }
    $q = ['agents' => $agents] + $q;   // set by the portal; never taken from the browser

    $r = wh_data_get($svcPath . '?' . http_build_query($q, '', '&', PHP_QUERY_RFC3986));
    if ($r === null) wh_data_down();
    [$code, $body] = $r;
    $j = json_decode($body, true);
    if ($code === 200 && is_array($j)) {
        header('Cache-Control: private, no-store');
        header('Content-Type: application/json');
        echo $body;     // passthrough
        exit;
    }
    if (($code === 400 || $code === 404) && is_array($j) && isset($j['error']) && is_string($j['error'])) {
        wh_data_json($code, ['error' => 'rejected', 'message' => mb_substr($j['error'], 0, 300)]);
    }
    error_log("[rokbot stats] data service answered $code for $endpoint");
    wh_data_down('status ' . $code);
}

/** Session user + ownership + the emulator's settings profile name; ends the request with 401/403/404 itself. */
function wh_data_bot_config(int $agentId, string $emu): string
{
    $u = current_user();
    if (!$u) wh_data_json(401, ['error' => 'login', 'message' => 'Your session expired - sign in again.']);
    $a = row('SELECT id, user_id FROM agents WHERE id = ?', [$agentId]);
    if (!$a) wh_data_json(404, ['error' => 'not_found', 'message' => 'Unknown server.']);
    if ((int)$a['user_id'] !== (int)$u['id'] && !is_admin($u)) wh_data_json(403, ['error' => 'forbidden', 'message' => 'Not your server.']);
    $e = row('SELECT state_json FROM agent_emulators WHERE agent_id = ? AND emu_key = ?', [$agentId, $emu]);
    if (!$e) wh_data_json(404, ['error' => 'not_found', 'message' => 'Unknown emulator.']);
    $st = json_decode((string)$e['state_json'], true);
    $cfg = is_array($st) && is_string($st['bot']['config'] ?? null) ? $st['bot']['config'] : '';
    if ($cfg === '' || strlen($cfg) > 100 || preg_match('#[\x00-\x1f\x7f/\\\\]#', $cfg)) wh_data_json(404, ['error' => 'no_config', 'message' => 'This bot reports no settings profile yet.']);
    return $cfg;
}

/**
 * GET /wh/api/bot/<agent id>/<emulator key>/characters - what the Marches character tabs on the Warhorn bot page need.
 * Ownership = the same rule as the bot page (warhorn_agent_or_404): the agent's owner or an administrator; anything else 403, unknown agent / emulator 404.
 * The browser supplies nothing but the two path ids: `agents=` is that ONE agent id, the config name is the one the agent itself reports for this
 * emulator (state.bot.config, read from our own table). Only the fields the tabs show are returned (no player ids, coordinates, avatar urls, power; `avatar` / `avatarFrame` are booleans).
 * NOTE 2026-12-01: this minimisation is for the tabs only. The general read proxy (warhorn_view.php, /wh/api/d/... and .../d/...) gives the
 * OWNER (or an admin) the data service's full answers incl. player ids / coordinates / power - by design, it is their own data.
 */
function wh_data_bot_characters(int $agentId, string $emu): never
{
    $cfg = wh_data_bot_config($agentId, $emu);
    $j = wh_data_bot_char_rows($agentId, $cfg);
    if ($j === null) wh_data_down();
    $num = fn($v) => is_int($v) || is_float($v) ? max(0, min(9007199254740991, $v)) : 0;
    $str = fn($v, int $n) => is_string($v) && $v !== '' ? mb_substr($v, 0, $n) : null;
    $out = [];
    foreach (array_slice($j['characters'], 0, 12) as $c) {
        if (!is_array($c)) continue;
        $label = $str($c['label'] ?? null, 80) ?? $str($c['governor'] ?? null, 80);
        if ($label === null) continue;
        $cd = is_array($c['conduct'] ?? null) && is_numeric($c['conduct']['score'] ?? null)
            ? ['score' => (int)$c['conduct']['score'], 'level' => (int)($c['conduct']['level'] ?? 0), 'levelName' => $str($c['conduct']['levelName'] ?? null, 30), 'seenAt' => $str($c['conduct']['seenAt'] ?? null, 40)] : null;
        $res = null;
        if (is_array($c['resources'] ?? null)) {
            $res = [];
            foreach (['food', 'wood', 'stone', 'gold'] as $k) $res[$k] = $num($c['resources'][$k] ?? null);
        }
        // avatar / avatarFrame = "the data service knows an image for this governor" (flags only: the browser fetches the BYTES from our
        // own .../avatar/<slot> routes, never a CDN url - the CSP is img-src 'self')
        $out[] = ['governor' => $str($c['governor'] ?? null, 80), 'label' => $label, 'role' => ($c['role'] ?? null) === 'main' ? 'main' : 'farm',
                  'slotIndex' => is_int($c['slotIndex'] ?? null) ? $c['slotIndex'] : null, 'conduct' => $cd, 'resources' => $res,
                  'marchesOut' => is_int($c['marchesOut'] ?? null) ? $c['marchesOut'] : null, 'queueSize' => is_int($c['queueSize'] ?? null) ? $c['queueSize'] : null,
                  'avatar' => $str($c['governor'] ?? null, 80) !== null && $str($c['avatarUrl'] ?? null, 300) !== null,
                  'avatarFrame' => $str($c['governor'] ?? null, 80) !== null && $str($c['avatarFrameUrl'] ?? null, 300) !== null];
    }
    wh_data_json(200, ['characters' => $out]);
}

/** The data service's characters answer for one config of this agent (array with a `characters` list), or null when unavailable (logged). */
function wh_data_bot_char_rows(int $agentId, string $cfg): ?array
{
    $r = wh_data_get('/api/accounts/' . rawurlencode($cfg) . '/characters?agents=' . $agentId);
    if ($r === null) return null;
    [$code, $body] = $r;
    $j = json_decode($body, true);
    if ($code !== 200 || !is_array($j) || !is_array($j['characters'] ?? null)) {
        error_log("[rokbot chars] data service answered $code for agent $agentId");
        return null;
    }
    return $j;
}

const WH_AVATAR_MAX_BYTES = 1048576;   // the data service refuses anything bigger from the CDN as well

/** Image type from the magic bytes (the service's content-type is only a second opinion), or null when it is not a raster image we serve. */
function wh_avatar_sniff(string $b): ?string
{
    if (strncmp($b, "\x89PNG\r\n\x1a\n", 8) === 0) return 'image/png';
    if (strncmp($b, "\xFF\xD8\xFF", 3) === 0) return 'image/jpeg';
    if (strlen($b) >= 12 && substr($b, 0, 4) === 'RIFF' && substr($b, 8, 4) === 'WEBP') return 'image/webp';
    if (strncmp($b, 'GIF8', 4) === 0) return 'image/gif';
    return null;
}

/**
 * GET /wh/api/bot/<agent>/<emu>/avatar/<slot> and .../avatar-frame/<slot> - the governor's avatar / frame image BYTES for the character tabs.
 * Same ownership rule as the characters answer (401/403/404). The governor is resolved HERE from the data service's character list of this
 * emulator's config; <slot> must be the slotIndex of one of its rows - the browser never names a governor. The bytes come from the data
 * service (which caches them from the game CDN); only jpeg/png/webp/gif up to 1 MB pass. Anything else (service down, 404, wrong type) is a plain
 * 404 and the tab keeps the initials.
 */
function wh_data_bot_avatar(int $agentId, string $emu, bool $frame, int $slot): never
{
    $cfg = wh_data_bot_config($agentId, $emu);
    $j = wh_data_bot_char_rows($agentId, $cfg);
    if ($j === null) wh_data_json(404, ['error' => 'not_found', 'message' => 'No image.']);
    $gov = null;
    foreach (array_slice($j['characters'], 0, 12) as $c) {
        if (is_array($c) && is_int($c['slotIndex'] ?? null) && $c['slotIndex'] === $slot && is_string($c['governor'] ?? null) && $c['governor'] !== '' && mb_strlen($c['governor']) <= 100) { $gov = $c['governor']; break; }
    }
    if ($gov === null) wh_data_json(404, ['error' => 'not_found', 'message' => 'No such character.']);
    $r = wh_data_get('/api/governors/' . rawurlencode($gov) . '/' . ($frame ? 'avatar-frame' : 'avatar') . '?agents=' . $agentId, WH_AVATAR_MAX_BYTES, 'image/*');
    if ($r === null || $r[0] !== 200) wh_data_json(404, ['error' => 'not_found', 'message' => 'No image.']);
    [, $bytes, $type] = $r;
    $real = strlen($bytes) > 0 && strlen($bytes) <= WH_AVATAR_MAX_BYTES ? wh_avatar_sniff($bytes) : null;
    if ($real === null || !in_array($type, ['image/jpeg', 'image/png', 'image/webp', 'image/gif'], true)) wh_data_json(404, ['error' => 'not_found', 'message' => 'No image.']);
    // CHANGED 2026-12-01 (owner: avatars must follow in-game changes): the URL is per slot, not per image, so a long max-age kept a changed
    // avatar on screen for up to a day. Now 5 min + an ETag of the bytes: after that the browser revalidates and gets a cheap 304 unless the
    // game (seen at the character's next login) gave a new image.
    $etag = '"' . substr(sha1($bytes), 0, 20) . '"';
    header_remove('Pragma'); header_remove('Expires');
    header('X-Content-Type-Options: nosniff');
    header('Cache-Control: private, max-age=300');
    header('ETag: ' . $etag);
    $inm = (string)($_SERVER['HTTP_IF_NONE_MATCH'] ?? '');
    if ($inm !== '' && in_array($etag, array_map('trim', explode(',', $inm)), true)) { http_response_code(304); exit; }
    header('Content-Type: ' . $real);
    header('Content-Length: ' . strlen($bytes));
    echo $bytes;
    exit;
}

/** /stats and /wh/api/stats/*: called from dispatch() (session already started). */
function wh_data_dispatch(string $method, string $path): void
{
    if ($method !== 'GET') { http_response_code(405); header('Allow: GET'); exit('GET only.'); }
    if ($path === '/stats') { page_stats(); return; }
    if ($path === '/map') { page_map(); return; }
    if (preg_match('#^/wh/api/d/(.{1,500})$#sD', $path, $m)) wh_d_general($m[1]);                                    // src/warhorn_view.php
    if (preg_match('#^/wh/api/bot/(\d{1,9})/([A-Za-z0-9_-]{1,40})/d/(.{1,500})$#sD', $path, $m)) wh_d_bot((int)$m[1], $m[2], $m[3]);
    if (preg_match('#^/wh/api/bot/(\d{1,9})/([A-Za-z0-9_-]{1,40})/characters$#D', $path, $m)) wh_data_bot_characters((int)$m[1], $m[2]);
    if (preg_match('#^/wh/api/bot/(\d{1,9})/([A-Za-z0-9_-]{1,40})/avatar(-frame)?/(\d{1,2})$#D', $path, $m)) wh_data_bot_avatar((int)$m[1], $m[2], $m[3] !== '', (int)$m[4]);
    if (preg_match('#^/wh/api/stats/([a-z]{1,10})$#', $path, $m)) wh_data_api($m[1]);
    if (str_starts_with($path, '/wh/api/')) wh_data_json(404, ['error' => 'not_found', 'message' => 'Unknown statistics endpoint.']);
    not_found();
}

function page_stats(): void
{
    $u = require_login();
    $admin = is_admin($u);
    $members = [];
    if ($admin) {
        foreach (rows('SELECT u.id, u.display_name, u.username, COUNT(a.id) AS servers FROM users u JOIN agents a ON a.user_id = u.id GROUP BY u.id, u.display_name, u.username ORDER BY u.display_name') as $r) {
            $members[] = ['id' => (int)$r['id'], 'name' => $r['display_name'] . ' (' . $r['servers'] . ' server' . ((int)$r['servers'] === 1 ? '' : 's') . ')'];
        }
    }
    $mine = (int)val('SELECT COUNT(*) FROM agents WHERE user_id = ?', [$u['id']]);
    $any = $admin ? (bool)$members : $mine > 0;
    $configured = is_array(config()['warhorn_data'] ?? null) && (string)(config()['warhorn_data']['url'] ?? '') !== '';
    render('stats', ['title' => 'Statistics', 'admin' => $admin, 'members' => $members, 'noServers' => !$any, 'configured' => $configured]);
}
