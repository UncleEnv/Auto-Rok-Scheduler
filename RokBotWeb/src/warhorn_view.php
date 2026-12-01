<?php
declare(strict_types=1);

// Warhorn v2 Phase C (2026-12-01): ONE general, scoped READ proxy to the Warhorn data service for the ported Warhorn views.
//
//   GET /wh/api/d/<data service path>?<query>                    all agents of the viewer (admin: all)
//   GET /wh/api/bot/<agent>/<emu>/d/<data service path>?<query>  ONE agent, and only the config that emulator reports (bot page)
//
// Only the ALLOWLIST in wh_d_routes() is forwarded (data service GET endpoints of CONTRACT "Data service read side"; no avatars - they
// have their own routes in warhorn_data.php - no /api/stats/* - same, no /static/status, no /health). Rules, all enforced HERE:
//  * session required (401 JSON); the same ownership model as the Warhorn pages (own agents; admins: every agent). Anything not the viewer's is 404.
//  * `agents=` is built server-side (own agent ids / `all` / the one agent of a bot-scoped route); a client `agents` / `member` is dropped, as is every
//    other query parameter that is not validated for that endpoint.
//  * {name} of an ACCOUNT = a config name one of the viewer's agents reports (agent_emulators.state_json bot.config or warhorn_configs.name); the
//    canonical (reported) spelling is what is forwarded. {name} of a GOVERNOR must be in the data service's governors list of the viewer's agents.
//    Kingdom / map endpoints and the lists (`governors`, `game-accounts`, `storage`, `advisor/meta`) are scoped by `agents=` alone.
//  * path segments are percent-decoded once and refused when they hold `/`, `\`, control characters or are `.` / `..` (traversal, encoded slashes).
//  * body cap 6 MB, JSON content type (octet-stream only for zones.bin), the service being down / misbehaving / too slow is a friendly 502 and no
//    internals (url, key, status text) are leaked. Reuses wh_data_get() / wh_data_json() from warhorn_data.php.
//
// Keep the allowlist in step with C:\REPOS\ROK-BOT\warhorn\src\Warhorn.DataService\{DataServiceApp.cs,Endpoints\QueryEndpoints.cs}.

const WH_D_NAME_MAX = 100;

/** Allowlist: [regex on the raw path after the prefix, kind, allowed query params]. kind: acct | gov | map | open | bin (zones.bin). */
function wh_d_routes(): array
{
    // CHANGED 2026-12-01 (review): + !*'() - encodeURIComponent leaves them raw, so names like "Jack's (F3)" got 404
    $seg = '([A-Za-z0-9%._~+!*()\'\-]{1,400})';
    $k = '(\d{1,6})';
    return [
        ["#^accounts/$seg/characters$#D",          'acct', ['from', 'to', 'tz', 'at']],
        ["#^accounts/$seg/characters/detected$#D", 'acct', []],
        ["#^accounts/$seg/presets$#D",             'acct', []],
        ["#^accounts/$seg/all-home$#D",            'acct', ['since', 'at']],
        ["#^accounts/$seg/meta$#D",                'acct', []],
        ["#^accounts/$seg/recommendations$#D",     'acct', ['days', 'at']],
        ["#^accounts/$seg/gem-context$#D",         'acct', ['governor']],
        ["#^governors/$seg/marches$#D",            'gov',  ['tz', 'at']],
        ["#^governors/$seg/history$#D",            'gov',  ['from', 'to', 'tz', 'bucket']],
        ["#^governors/$seg/bag$#D",                'gov',  ['tz']],
        ["#^governors/$seg/recommendations$#D",    'gov',  ['days', 'at']],
        ['#^advisor/meta$#D',                      'open', []],
        ['#^game-accounts$#D',                     'open', []],
        ['#^governors$#D',                         'open', []],
        ['#^storage$#D',                           'open', []],
        ['#^map/kingdoms$#D',                      'map',  []],
        ["#^map/$k/nodes$#D",                      'map',  ['types', 'includeGone', 'sinceHours', 'at']],
        ["#^map/$k/nodes/(\\d{1,18})$#D",          'map',  ['at']],
        ["#^map/$k/cities$#D",                     'map',  ['sinceDays', 'at']],
        ["#^map/$k/gems/candidates$#D",            'map',  ['x', 'y', 'maxDistance', 'zone', 'maxAgeMin', 'exclude', 'limit', 'includeContested', 'at']],
        ["#^map/$k/zone$#D",                       'map',  ['x', 'y']],
        ["#^map/$k/zones\\.bin$#D",                'bin',  []],
        ["#^map/$k/static$#D",                     'map',  []],
        ["#^map/$k/coverage$#D",                   'map',  ['sinceMin', 'at']],
        ["#^map/$k/gem-history$#D",                'map',  ['days', 'at']],
    ];
}

/** Validates one forwarded parameter of the view endpoints; the clean string or null (= 400). */
function wh_d_param(string $name, mixed $v): ?string
{
    if (!is_string($v) || strlen($v) > 300 || preg_match('/[\x00-\x1f\x7f]/', $v)) return null;
    $num = fn(float $lo, float $hi) => preg_match('/^-?\d{1,7}(\.\d{1,6})?$/', $v) && (float)$v >= $lo && (float)$v <= $hi ? $v : null;
    switch ($name) {
        case 'from':
        case 'to':
        case 'at':
            return preg_match('/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,7})?)?(Z|[+-]\d{2}:\d{2})$/', $v) ? $v : null;
        case 'since':   // ISO instant or epoch seconds / milliseconds
            return preg_match('/^\d{9,13}$/', $v) || preg_match('/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,7})?)?(Z|[+-]\d{2}:\d{2})$/', $v) ? $v : null;
        case 'tz':
        case 'bucket':
        case 'days':
            if ($name === 'tz') return preg_match('#^(UTC|[A-Za-z][A-Za-z0-9_+\-]{0,30}(/[A-Za-z0-9_+\-]{1,40}){0,2})$#D', $v) ? $v : null;
            if ($name === 'bucket') return in_array($v, ['hour', 'day', 'auto'], true) ? $v : null;
            // CHANGED 2026-12-01 (review): whole days only - the service binds int? days and answered "1.5" with an empty 400
            return preg_match('/^\d{1,3}$/', $v) && (int)$v >= 1 && (int)$v <= 400 ? $v : null;
        case 'sinceHours': case 'sinceDays': case 'sinceMin': case 'maxAgeMin': case 'maxDistance':
            return $num(0, 100000);
        case 'x': case 'y':
            return $num(-100000, 100000);
        case 'zone':
            return preg_match('/^\d{1,4}$/', $v) ? $v : null;
        case 'limit':
            return preg_match('/^\d{1,3}$/', $v) && (int)$v >= 1 && (int)$v <= 200 ? $v : null;
        case 'includeGone':
        case 'includeContested':
            return in_array($v, ['true', 'false'], true) ? $v : null;
        case 'exclude':
            return preg_match('/^\d{1,18}(,\d{1,18}){0,40}$/', $v) ? $v : null;
        case 'types':
            return preg_match('/^[A-Za-z0-9_,\-]{1,120}$/', $v) ? $v : null;
        case 'governor':
            return $v !== '' && mb_strlen($v) <= WH_D_NAME_MAX ? $v : null;
    }
    return null;
}

function wh_d_down(): never
{
    wh_data_json(502, ['error' => 'unavailable', 'message' => 'The Warhorn data service is not reachable right now, so this cannot be shown. It usually comes back by itself - try again in a minute.']);
}

/** One path segment, percent-decoded once; null when it must be refused. */
function wh_d_name(string $raw): ?string
{
    $n = rawurldecode($raw);
    if ($n === '' || $n === '.' || $n === '..' || mb_strlen($n) > WH_D_NAME_MAX || preg_match('#[\x00-\x1f\x7f/\\\\]#', $n) || !mb_check_encoding($n, 'UTF-8')) return null;
    return $n;
}

/** Config names the given agents report (all agents when $agentIds is null): [lower-case => canonical]. */
function wh_d_account_names(?array $agentIds, ?string $onlyEmu = null): array
{
    $names = [];
    $add = function ($n) use (&$names) {
        if (is_string($n) && $n !== '' && mb_strlen($n) <= WH_D_NAME_MAX && !preg_match('#[\x00-\x1f\x7f/\\\\]#', $n)) $names[mb_strtolower($n)] ??= $n;
    };
    $in = $agentIds !== null ? ' WHERE agent_id IN (' . implode(',', array_map('intval', $agentIds)) . ')' : '';
    if ($agentIds !== null && !$agentIds) return [];
    foreach (rows('SELECT emu_key, state_json FROM agent_emulators' . $in) as $r) {
        if ($onlyEmu !== null && $r['emu_key'] !== $onlyEmu) continue;
        $st = json_decode((string)$r['state_json'], true);
        $add(is_array($st) ? ($st['bot']['config'] ?? null) : null);
    }
    if ($onlyEmu === null) foreach (rows('SELECT name FROM warhorn_configs' . $in) as $r) $add($r['name']);
    return $names;
}

/** Governor names the data service stores for these agents ($agents = csv | 'all'): [lower-case => canonical], or null when the service is down. */
function wh_d_governor_names(string $agents): ?array
{
    static $memo = [];     // per request (the list is ~25 KB and every proxied call of one page load needs it)
    if (!array_key_exists($agents, $memo)) {
        $r = wh_data_get('/api/governors?agents=' . rawurlencode($agents));
        $j = $r && $r[0] === 200 ? json_decode($r[1], true) : null;
        if (!is_array($j)) { $memo[$agents] = null; }
        else {
            $out = [];
            foreach ($j as $g) if (is_array($g) && is_string($g['name'] ?? null) && $g['name'] !== '') $out[mb_strtolower($g['name'])] ??= $g['name'];
            $memo[$agents] = $out;
        }
    }
    return $memo[$agents];
}

/**
 * The shared core. $agentIds = the viewer's agent ids (null = admin, all), $onlyEmu = bot-scoped emulator key or null.
 * $agentsParam = what `agents=` becomes. Ends the request.
 */
function wh_d_serve(string $rest, ?array $agentIds, ?string $onlyEmu, string $agentsParam): never
{
    $hit = null;
    foreach (wh_d_routes() as [$re, $kind, $allowed]) {
        if (preg_match($re, $rest, $m)) { $hit = [$kind, $allowed, $m]; break; }
    }
    if ($hit === null) wh_data_json(404, ['error' => 'not_found', 'message' => 'Unknown endpoint.']);
    [$kind, $allowed, $m] = $hit;

    $q = [];
    foreach ($allowed as $name) {
        if (!isset($_GET[$name])) continue;
        $clean = wh_d_param($name, $_GET[$name]);
        if ($clean === null) wh_data_json(400, ['error' => 'bad_request', 'message' => "Invalid value for \"$name\"."]);
        $q[$name] = $clean;
    }

    // rebuild the service path: the {name} segment is replaced by the CANONICAL reported name, re-encoded
    $svc = '/api/' . $rest;
    if ($kind === 'acct' || $kind === 'gov') {
        $name = wh_d_name($m[1]);
        if ($name === null) wh_data_json(404, ['error' => 'not_found', 'message' => 'Unknown account.']);
        if ($kind === 'acct') {
            $canon = wh_d_account_names($agentIds, $onlyEmu)[mb_strtolower($name)] ?? null;
        } else {
            $list = wh_d_governor_names($agentsParam);
            if ($list === null) wh_d_down();
            $canon = $list[mb_strtolower($name)] ?? null;
        }
        if ($canon === null) wh_data_json(404, ['error' => 'not_found', 'message' => $kind === 'acct' ? 'Unknown account.' : 'Unknown character.']);
        $svc = preg_replace('#^(accounts|governors)/[^/]+#', '$1/' . rawurlencode($canon), $rest);
        $svc = '/api/' . $svc;
    }
    $q = ['agents' => $agentsParam] + $q;     // set here; never taken from the browser

    $bin = $kind === 'bin';
    $r = wh_data_get($svc . '?' . http_build_query($q, '', '&', PHP_QUERY_RFC3986), WH_DATA_MAX_BYTES, $bin ? 'application/octet-stream' : 'application/json');
    if ($r === null) wh_d_down();
    [$code, $body, $type] = $r;
    if ($code === 200) {
        if (strlen($body) > WH_DATA_MAX_BYTES) wh_data_json(502, ['error' => 'too_large', 'message' => 'The answer is too large to show.']);
        if ($bin ? $type === 'application/octet-stream' : $type === 'application/json') {
            // ADDED 2026-12-01 (review): the database size is the whole schema (all tenants) - admins only
            if ($rest === 'storage' && $agentIds !== null) {
                $j = json_decode($body, true);
                if (!is_array($j)) wh_d_down();
                $j['dbBytes'] = null;
                $body = json_encode($j, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
            }
            header('Cache-Control: private, no-store');
            header('X-Content-Type-Options: nosniff');
            header('Content-Type: ' . ($bin ? 'application/octet-stream' : 'application/json'));
            echo $body;
            exit;
        }
    } elseif ($code === 400 || $code === 404) {
        $j = json_decode($body, true);
        if (is_array($j) && isset($j['error']) && is_string($j['error'])) wh_data_json($code, ['error' => 'rejected', 'message' => mb_substr($j['error'], 0, 300)]);
    }
    error_log("[rokbot wh-d] data service answered $code for $kind");
    wh_d_down();
}

/** GET /wh/api/d/<rest>: the viewer's agents (members: own; admins: all). */
function wh_d_general(string $rest): never
{
    $u = current_user();
    if (!$u) wh_data_json(401, ['error' => 'login', 'message' => 'Your session expired - sign in again.']);
    // ADDED 2026-12-01 (review): release the session lock before the upstream calls (a hanging service must not block the
    // user's other requests - status poll, Start/Stop); nothing below writes the session
    if (session_status() === PHP_SESSION_ACTIVE) session_write_close();
    if (is_admin($u)) wh_d_serve($rest, null, null, 'all');
    $ids = array_map('intval', array_column(rows('SELECT id FROM agents WHERE user_id = ? ORDER BY id', [(int)$u['id']]), 'id'));
    if (!$ids) wh_data_json(404, ['error' => 'no_servers', 'message' => 'No bot server is paired to this account yet.']);
    wh_d_serve($rest, $ids, null, implode(',', $ids));
}

/** GET /wh/api/bot/<agent>/<emu>/d/<rest>: one agent, only the config that emulator reports (ownership as wh_data_bot_config). */
function wh_d_bot(int $agentId, string $emu, string $rest): never
{
    wh_data_bot_config($agentId, $emu);      // 401 / 403 / 404 itself; the config name is re-derived inside wh_d_account_names
    if (session_status() === PHP_SESSION_ACTIVE) session_write_close();   // ADDED 2026-12-01 (review): see wh_d_general
    wh_d_serve($rest, [$agentId], $emu, (string)$agentId);
}
