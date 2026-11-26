<?php
declare(strict_types=1);

/*
 * Read-only JSON API under /api/v1 — how another app of a member reads what the portal
 * knows. Warhorn (the owner's command center) imports kingdom presets from it, so it stops
 * its own bots in the same windows as the portal does.
 *
 *  - GET only. Nothing here changes data, except the token's last-used / rate-limit columns.
 *  - Auth: "Authorization: Bearer rbp_…" (or "X-Api-Token: rbp_…"). No session, no cookie,
 *    no CSRF, no CORS headers (a browser page on another site can't use it).
 *  - A token sees exactly what its member sees: every preset, their own schedules and their
 *    own bots. That holds for an administrator's token too (no "All bots" via the API).
 *  - Times are UTC, ISO-8601 with "Z". Stop/Start moments come from entry_actions() in
 *    schedule.php — the same expansion the pages use.
 *
 * Tokens are made on the Account page (routes.php: do_token_create); only a SHA-256 is kept.
 */

const API_TOKEN_PREFIX = 'rbp_';
const API_TOKEN_LENGTH = 40;      // base62 characters after the prefix (~238 bits)
const API_RATE_LIMIT = 120;       // requests per token …
const API_RATE_WINDOW = 600;      // … per this many seconds (fixed window)
const API_MAX_TOKENS = 10;        // per member

function api_token_generate(): string
{
    $alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
    $t = API_TOKEN_PREFIX;
    for ($i = 0; $i < API_TOKEN_LENGTH; $i++) $t .= $alphabet[random_int(0, 61)];
    return $t;
}

function api_token_hash(string $token): string { return hash('sha256', $token); }

/** What the token list shows, e.g. "rbp_x7Gq2B". Not enough to guess the rest. */
function api_token_prefix(string $token): string { return substr($token, 0, strlen(API_TOKEN_PREFIX) + 6); }

// ---------------------------------------------------------------- plumbing

function api_out(array $data, int $code = 200): never
{
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($data, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

function api_error(int $code, string $error, string $message): never
{
    api_out(['error' => $error, 'message' => $message], $code);
}

function api_unauthorized(string $message): never
{
    header('WWW-Authenticate: Bearer realm="' . APP_NAME . '"');
    api_error(401, 'unauthorized', $message);
}

/** A stored UTC DATETIME (or a DateTimeImmutable) → "2026-11-26T02:00:00Z". */
function api_time(DateTimeInterface|string|null $t): ?string
{
    if ($t === null || $t === '') return null;
    if (is_string($t)) $t = new DateTimeImmutable($t, new DateTimeZone('UTC'));
    return $t->setTimezone(new DateTimeZone('UTC'))->format('Y-m-d\TH:i:s\Z');
}

/** An optional whole-number query parameter in [$min, $max]; anything else is a 400. */
function api_query_int(string $name, int $min, int $max, ?int $default, ?string $what = null): ?int
{
    $v = $_GET[$name] ?? '';
    if ($v === '') return $default;
    if (!is_string($v) || !preg_match('/^\d{1,10}$/', $v) || (int)$v < $min || (int)$v > $max) {
        api_error(400, 'bad_request', "\"$name\" must be " . ($what ?? "a whole number from $min to $max") . '.');
    }
    return (int)$v;
}

function api_dispatch(string $method, string $path): never
{
    header('Cache-Control: no-store');
    $routes = [
        ['#^/api/v1/me$#',                       'api_v1_me'],
        ['#^/api/v1/schedules$#',                'api_v1_schedules'],
        ['#^/api/v1/schedules/(\d+)/actions$#',  'api_v1_schedule_actions'],
        ['#^/api/v1/bots$#',                     'api_v1_bots'],
    ];
    foreach ($routes as [$re, $fn]) {
        if (!preg_match($re, $path, $m)) continue;
        if ($method !== 'GET') {
            header('Allow: GET');
            api_error(405, 'method_not_allowed', 'This API is read-only: use GET.');
        }
        $fn(api_auth(), ...array_map('intval', array_slice($m, 1)));
    }
    api_error(404, 'not_found', 'No such endpoint.');
}

// ---------------------------------------------------------------- auth + rate limit

function api_presented_token(): ?string
{
    $auth = $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '';
    // mod_php doesn't put Authorization in $_SERVER (Apache only passes it with CGIPassAuth).
    if ($auth === '' && function_exists('getallheaders')) {
        foreach (getallheaders() as $k => $v) if (strcasecmp((string)$k, 'Authorization') === 0) $auth = (string)$v;
    }
    if (preg_match('/^\s*Bearer\s+(\S+)\s*$/i', $auth, $m)) return $m[1];
    $x = trim((string)($_SERVER['HTTP_X_API_TOKEN'] ?? ''));
    return $x !== '' ? $x : null;
}

/**
 * The member behind the request's token, or a 401 / 429 response. The token is looked up
 * by its SHA-256 — a caller can't steer the hash, so the index lookup leaks nothing about
 * stored tokens — and then compared with hash_equals. Each request bumps the token's
 * fixed-window counter in one UPDATE; last_used_at moves at most once a minute.
 */
function api_auth(): array
{
    $token = api_presented_token();
    if ($token === null) api_unauthorized('Missing API token. Send "Authorization: Bearer <token>".');
    $hash = api_token_hash($token);
    $t = preg_match('/^' . API_TOKEN_PREFIX . '[0-9A-Za-z]{' . API_TOKEN_LENGTH . '}$/', $token)
        ? row('SELECT t.id, t.token_hash, u.id AS user_id, u.username, u.display_name, u.role, u.active
               FROM api_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?', [$hash])
        : null;
    if (!$t || !hash_equals((string)$t['token_hash'], $hash)) api_unauthorized('Invalid or revoked API token.');
    if ((int)$t['active'] !== 1) api_unauthorized('This member account is disabled.');

    $win = API_RATE_WINDOW;
    q("UPDATE api_tokens SET
         rate_count     = IF(rate_window_at IS NULL OR rate_window_at <= UTC_TIMESTAMP() - INTERVAL $win SECOND, 1, LEAST(rate_count + 1, 1000000)),
         rate_window_at = IF(rate_window_at IS NULL OR rate_window_at <= UTC_TIMESTAMP() - INTERVAL $win SECOND, UTC_TIMESTAMP(), rate_window_at),
         last_used_at   = IF(last_used_at IS NULL OR last_used_at <= UTC_TIMESTAMP() - INTERVAL 1 MINUTE, UTC_TIMESTAMP(), last_used_at)
       WHERE id = ?", [$t['id']]);
    $r = row('SELECT rate_count, rate_window_at FROM api_tokens WHERE id = ?', [$t['id']]);
    if ($r && (int)$r['rate_count'] > API_RATE_LIMIT) {
        $retry = max(1, strtotime($r['rate_window_at'] . ' UTC') + $win - time());
        header('Retry-After: ' . $retry);
        api_error(429, 'rate_limited', 'At most ' . API_RATE_LIMIT . ' requests per ' . intdiv($win, 60) . " minutes per token. Try again in {$retry} s.");
    }
    return ['id' => (int)$t['user_id'], 'username' => $t['username'], 'display_name' => $t['display_name'], 'role' => $t['role']];
}

// ---------------------------------------------------------------- endpoints

function api_v1_me(array $u): never
{
    api_out(['user' => ['id' => $u['id'], 'username' => $u['username'], 'displayName' => $u['display_name'], 'role' => $u['role']],
             'serverTime' => api_time(gmdate('Y-m-d H:i:s'))]);
}

/** Every preset and the member's own schedules (what the Schedules page lists). */
function api_v1_schedules(array $u): never
{
    $now = gmdate('Y-m-d H:i:s');
    // updatedAt also moves with entry edits, so a client can tell "re-read the actions".
    $list = rows("SELECT s.id, s.name, s.is_preset, s.kingdom, s.description, s.event_stop_before, s.event_start_after,
                         GREATEST(s.updated_at, COALESCE((SELECT MAX(e.updated_at) FROM schedule_entries e WHERE e.schedule_id = s.id), s.updated_at)) AS updated_at,
                         (SELECT COUNT(*) FROM schedule_entries e WHERE e.schedule_id = s.id AND e.enabled = 1) AS entries,
                         (SELECT MIN(e.run_at_utc) FROM schedule_entries e WHERE e.schedule_id = s.id AND e.action = 'event'
                            AND e.enabled = 1 AND e.run_at_utc > ?) AS next_event
                  FROM schedules s WHERE s.is_preset = 1 OR s.owner_id = ?
                  ORDER BY s.is_preset DESC, s.kingdom, s.name, s.id", [$now, $u['id']]);
    api_out(['serverTime' => api_time($now), 'schedules' => array_map(fn($s) => [
        'id' => (int)$s['id'],
        'name' => $s['name'],
        'isPreset' => (bool)$s['is_preset'],
        'kingdom' => $s['kingdom'],
        'description' => $s['description'],
        'eventStopBefore' => (int)$s['event_stop_before'],
        'eventStartAfter' => (int)$s['event_start_after'],
        'updatedAt' => api_time($s['updated_at']),
        'entries' => (int)$s['entries'],
        'nextEventAt' => api_time($s['next_event']),
    ], $list)]);
}

/** The member's own bots and what each follows, with its effective minutes around events. */
function api_v1_bots(array $u): never
{
    $bots = rows('SELECT id, name, service FROM bots WHERE user_id = ? ORDER BY name, id', [$u['id']]);
    $links = rows('SELECT bs.bot_id, bs.stop_before, bs.start_after, bs.attached_at,
                          s.id AS schedule_id, s.name AS schedule_name, s.is_preset, s.event_stop_before, s.event_start_after
                   FROM bot_schedules bs JOIN bots b ON b.id = bs.bot_id JOIN schedules s ON s.id = bs.schedule_id
                   WHERE b.user_id = ? ORDER BY s.is_preset DESC, s.name, s.id', [$u['id']]);
    $by = [];
    foreach ($links as $l) {
        $by[(int)$l['bot_id']][] = [
            'scheduleId' => (int)$l['schedule_id'],
            'scheduleName' => $l['schedule_name'],
            'isPreset' => (bool)$l['is_preset'],
            'stopBefore' => $l['stop_before'] !== null ? (int)$l['stop_before'] : (int)$l['event_stop_before'],
            'startAfter' => $l['start_after'] !== null ? (int)$l['start_after'] : (int)$l['event_start_after'],
            'stopBeforeOverride' => $l['stop_before'] !== null ? (int)$l['stop_before'] : null,
            'startAfterOverride' => $l['start_after'] !== null ? (int)$l['start_after'] : null,
            'attachedAt' => api_time($l['attached_at']),
        ];
    }
    api_out(['serverTime' => api_time(gmdate('Y-m-d H:i:s')), 'bots' => array_map(fn($b) => [
        'id' => (int)$b['id'],
        'name' => $b['name'],
        'service' => $b['service'],
        'schedules' => $by[(int)$b['id']] ?? [],
    ], $bots)]);
}

/**
 * The Stop/Start moments one schedule produces from 24 h ago to `days` ahead, with the event
 * windows. Minutes around events: query stopBefore/startAfter, else the given bot's own
 * numbers, else the schedule's defaults — per value.
 */
function api_v1_schedule_actions(array $u, int $id): never
{
    $s = row('SELECT * FROM schedules WHERE id = ? AND (is_preset = 1 OR owner_id = ?)', [$id, $u['id']]);
    if (!$s) api_error(404, 'not_found', 'No such schedule, or it belongs to another member.');

    $days = api_query_int('days', 1, 31, 7);
    $qBefore = api_query_int('stopBefore', 0, 1440, null);
    $qAfter = api_query_int('startAfter', 0, 1440, null);
    $botId = api_query_int('bot', 1, 4294967295, null, 'a bot id');

    $before = (int)$s['event_stop_before'];
    $after = (int)$s['event_start_after'];
    $source = 'preset';
    if ($botId !== null) {
        if (!row('SELECT id FROM bots WHERE id = ? AND user_id = ?', [$botId, $u['id']])) {
            api_error(404, 'bot_not_found', 'No such bot, or it belongs to another member.');
        }
        $link = row('SELECT stop_before, start_after FROM bot_schedules WHERE bot_id = ? AND schedule_id = ?', [$botId, $id]);
        if (!$link) api_error(400, 'bot_not_attached', 'That bot does not follow this schedule.');
        if ($link['stop_before'] !== null) { $before = (int)$link['stop_before']; $source = 'bot'; }
        if ($link['start_after'] !== null) { $after = (int)$link['start_after']; $source = 'bot'; }
    }
    if ($qBefore !== null) { $before = $qBefore; $source = 'query'; }
    if ($qAfter !== null) { $after = $qAfter; $source = 'query'; }

    $utc = new DateTimeZone('UTC');
    $now = new DateTimeImmutable(gmdate('Y-m-d H:i:s'), $utc);
    $from = $now->modify('-24 hours');
    $until = $now->modify("+{$days} days");
    // Events up to a day (the largest offset) outside the range can still put a Stop or
    // Start inside it; entry_actions() trims to the exact range.
    $entries = rows("SELECT * FROM schedule_entries WHERE schedule_id = ? AND enabled = 1
                       AND (kind = 'weekly' OR run_at_utc BETWEEN ? AND ?)
                     ORDER BY id",
                    [$id, $from->modify('-2 days')->format('Y-m-d H:i:s'), $until->modify('+2 days')->format('Y-m-d H:i:s')]);
    $x = schedule_actions($entries, $before, $after, $from, $until);

    api_out([
        'serverTime' => api_time($now),
        'schedule' => [
            'id' => (int)$s['id'],
            'name' => $s['name'],
            'isPreset' => (bool)$s['is_preset'],
            'updatedAt' => api_time(max((string)$s['updated_at'], (string)val('SELECT MAX(updated_at) FROM schedule_entries WHERE schedule_id = ?', [$id]))),
            'eventStopBefore' => (int)$s['event_stop_before'],
            'eventStartAfter' => (int)$s['event_start_after'],
        ],
        'timing' => ['stopBefore' => $before, 'startAfter' => $after, 'source' => $source],
        'from' => api_time($from),
        'until' => api_time($until),
        'actions' => array_map(fn($a) => [
            'at' => api_time($a['at']),
            'action' => $a['action'],
            'entryId' => (int)$a['entry']['id'],
            'kind' => $a['entry']['action'] === 'event' ? 'event' : $a['entry']['kind'],
            'eventAt' => api_time($a['event']),
            'note' => $a['entry']['note'] ?? null,
        ], $x['actions']),
        'windows' => array_map(fn($w) => [
            'eventAt' => api_time($w['event']),
            'stopAt' => api_time($w['stop']),
            'startAt' => api_time($w['start']),
            'entryId' => (int)$w['entry']['id'],
        ], $x['windows']),
    ]);
}
