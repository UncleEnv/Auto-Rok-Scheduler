<?php
declare(strict_types=1);

/*
 * Warhorn bot servers (agents; schema v6, configs v7). Contract: ROK-BOT docs/warhorn-portal-integration.md, 6a.
 *
 *  1. Agent API under /api/agent/v1/ (session-less JSON, token auth, no CSRF, no cookie):
 *       POST pair        {code, name, pc}  -> {agentId, token}      (the code is the credential)
 *       POST heartbeat   state in, queued commands out
 *       POST screenshot  ?emulator=<key>&command=<id>, body image/jpeg
 *     Token = "rba_" + 43 base64url characters; only its SHA-256 is stored (like api_tokens).
 *  2. Member pages (session): Account -> Servers, the Warhorn tiles on My bots / All bots, and
 *     /warhorn/<agentId>/<emu> with the latest screenshot. A member sees and commands only
 *     their own agents; an administrator sees all.
 *
 *  3. Live WebSocket (RokBotHub, docs/warhorn-portal-integration.md 6c): agents connected to the hub send the same state and get
 *     commands pushed. The hub does the SAME writes as agent_v1_heartbeat (rules in RokBotHub/AgentRules.cs, mirrored from
 *     agent_clean_emulator / agent_str / agent_int / agent_time here - change one, change both). pc_json.transport says which
 *     path wrote last ("ws" by the hub, "https" by the heartbeat below); a queued command triggers agent_hub_notify().
 *
 * Nothing here touches the auto-rok / rokbots bots, schedules or the worker.
 */

const AGENT_TOKEN_PREFIX = 'rba_';
const AGENT_OFFLINE_AFTER = 90;      // seconds without a heartbeat -> "Server offline"
const AGENT_WATCH_SECONDS = 60;      // a page showing an agent keeps it "watched" this long
const AGENT_LIVE_FRESH = 45;         // WebSocket agent: state at least every 15 s, so "live" = last_seen within 45 s
const AGENT_POLL_WATCHED = 5;
const AGENT_POLL_IDLE = 30;
const AGENT_MAX_BODY = 262144;       // JSON bodies (256 KB: state with march bars + stats, configs with full settings)
const AGENT_MAX_MARCHES_JSON = 120000; // bytes of state.bot.marches kept
const AGENT_MAX_SHOT = 614400;       // 600 KB JPEG
const AGENT_MAX_PER_USER = 10;
const AGENT_MAX_EMULATORS = 32;
const AGENT_MAX_PENDING = 20;        // queued + sent commands per agent
const AGENT_PAIR_MINUTES = 10;
const AGENT_COMMAND_TTL = 600;       // a command nobody fetched in 10 minutes expires
const AGENT_USER_COMMANDS = ['start', 'stop', 'stop_after_round', 'city_run', 'screenshot', 'detect_characters'];   // + apply_settings (own route: its args carry the settings)
// (the account_* / game_account_* commands of Manage accounts are NOT here: own route + validation in src/warhorn_accounts.php)
const AGENT_EMU_RE = '/^[A-Za-z0-9_-]{1,40}$/';
const AGENT_ACTIVITY_KINDS = ['march', 'chain', 'city', 'switch', 'wait', 'start', 'stop', 'warn', 'info'];
const AGENT_ACTIVITY_MAX = 20;       // items of state.bot.activity kept (newest first)
const AGENT_ACTIVITY_SCAN = 40;      // items of state.bot.activity looked at (junk is skipped, then the 20 newest are kept)
const AGENT_ACTIVITY_TEXT = 140;     // characters of one activity text
const AGENT_JSON_FLAGS = JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE;

// ================================================================ small helpers

function agent_token_generate(): string
{
    return AGENT_TOKEN_PREFIX . rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
}

function agent_shots_dir(int $agentId): string { return APP_ROOT . '/var/shots/' . $agentId; }

/** Text from the outside: valid UTF-8, no control characters, trimmed and cut to $max characters. */
function agent_str(mixed $v, int $max): ?string
{
    if (!is_string($v)) return null;
    $v = mb_scrub($v);
    $v = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/', '', $v) ?? '';
    $v = trim($v);
    return $v === '' ? null : mb_substr($v, 0, $max);
}

function agent_int(mixed $v, int $min, int $max): ?int
{
    if (!(is_int($v) || is_float($v) || (is_string($v) && is_numeric($v)))) return null;
    return max($min, min($max, (int)$v));
}

/** Any parseable time -> "2026-11-30T08:59:52Z", or null when absent / absurd. */
function agent_time(mixed $v): ?string
{
    if (!is_string($v) || strlen($v) > 40) return null;
    $t = strtotime($v);
    if ($t === false || $t < 946684800 || $t > time() + 10 * 365 * 86400) return null;
    return gmdate('Y-m-d\TH:i:s\Z', $t);
}

/** Column value ("2026-11-30 08:00:00.123") -> "2026-11-30 08:00:00" for t() / strtotime. */
function wh_utc(?string $s): ?string { return ($s === null || $s === '') ? null : substr($s, 0, 19); }
function wh_ts(?string $s): ?int { $u = wh_utc($s); return $u === null ? null : (strtotime($u . ' UTC') ?: null); }
/** Column value -> milliseconds since the epoch (0 = none); the screenshot cache-buster. */
function wh_ms(?string $s): int
{
    $ts = wh_ts($s);
    if ($ts === null) return 0;
    return $ts * 1000 + (strlen((string)$s) > 20 ? (int)str_pad(substr((string)$s, 20, 3), 3, '0') : 0);
}

function agent_clean_pc(array $pc): array
{
    $out = [];
    foreach (['host' => 80, 'os' => 120, 'version' => 40] as $k => $max) {
        if (($s = agent_str($pc[$k] ?? null, $max)) !== null) $out[$k] = $s;
    }
    return $out;
}

/** The optional result details of apply_settings (applied, changed[], live[], pendingRestart[], version, status) -> a small clean object, or null. */
function agent_result_data(array $r): ?array
{
    $d = [];
    if (($a = agent_str($r['applied'] ?? null, 20)) !== null) $d['applied'] = $a;
    foreach (['changed', 'live', 'pendingRestart'] as $k) {
        if (!is_array($r[$k] ?? null) || !array_is_list($r[$k])) continue;
        $d[$k] = array_values(array_filter(array_map(fn($x) => agent_str($x, 80), array_slice($r[$k], 0, 60)), fn($x) => $x !== null));
    }
    if (($v = agent_int($r['version'] ?? null, 0, 4294967295)) !== null) $d['version'] = $v;
    if (($c = agent_int($r['status'] ?? null, 100, 599)) !== null) $d['status'] = $c;
    if (($pl = wh_diag_payload($r['payload'] ?? null)) !== null) $d['payload'] = $pl;   // 2026-12-01: logs {lines} (src/warhorn_diag.php)
    return $d ?: null;
}

/** One activity item {at, text, kind} from the agent -> clean {at, text, kind}, or null (no text / no time). AgentRules.CleanActivityItem mirrors it. */
function agent_clean_activity_item(mixed $r): ?array
{
    if (!is_array($r)) return null;
    $text = agent_str($r['text'] ?? null, AGENT_ACTIVITY_TEXT);
    $at = agent_time($r['at'] ?? null);
    if ($text === null || $at === null) return null;
    $kind = ($k = agent_str($r['kind'] ?? null, 10)) !== null ? strtolower($k) : 'info';
    return ['at' => $at, 'text' => $text, 'kind' => in_array($kind, AGENT_ACTIVITY_KINDS, true) ? $kind : 'info'];
}

/** state.bot.activity: the 20 newest clean items, newest first (junk items skipped first; looks at the first 40 sent; stable sort by time). AgentRules.CleanActivity mirrors it. */
function agent_clean_activity(mixed $list): array
{
    if (!is_array($list) || !array_is_list($list)) return [];
    $out = [];
    foreach (array_slice($list, 0, AGENT_ACTIVITY_SCAN) as $r) {
        if (($it = agent_clean_activity_item($r)) !== null) $out[] = $it;
    }
    usort($out, fn($a, $b) => strcmp($b['at'], $a['at']));   // ISO-8601 UTC strings sort as time; usort is stable (PHP 8)
    return array_slice($out, 0, AGENT_ACTIVITY_MAX);
}

const WH_ACTIVITY_ICON = ['march' => '⚑', 'chain' => '⇢', 'city' => '⌂', 'switch' => '⇄', 'wait' => '…', 'start' => '▶', 'stop' => '■', 'warn' => '!', 'info' => 'i'];

/** The Activity card list (server-rendered; warhorn.js re-renders the same markup on every status poll). Everything escaped. */
function warhorn_activity_html(array $items): string
{
    if (!$items) return '<p class="muted small" data-wh-act-empty>Nothing yet. What the bot does shows up here as it happens.</p>';
    $h = '<ul class="wh-act">';
    foreach (array_slice($items, 0, AGENT_ACTIVITY_MAX) as $it) {
        $k = in_array($it['kind'] ?? '', AGENT_ACTIVITY_KINDS, true) ? $it['kind'] : 'info';
        $h .= '<li class="wh-act-i k-' . h($k) . '"><span class="wh-act-ic" aria-hidden="true">' . h(WH_ACTIVITY_ICON[$k]) . '</span>'
            . '<span class="wh-act-t">' . h((string)($it['text'] ?? '')) . '</span>'
            . t(gmdate('Y-m-d H:i:s', strtotime((string)($it['at'] ?? ''))), 'hm') . '</li>';
    }
    return $h . '</ul>';
}

/** One heartbeat emulator -> the whitelisted shape that is stored (and later shown, escaped). */
function agent_clean_emulator(array $e): array
{
    $out = ['name' => agent_str($e['name'] ?? null, 80), 'adb' => agent_str($e['adb'] ?? null, 60),
            'running' => isset($e['running']) ? (bool)$e['running'] : null, 'bot' => null];
    if (isset($e['bot']) && is_array($e['bot'])) {
        $b = $e['bot'];
        $gains = [];
        foreach (['food', 'wood', 'stone', 'gold', 'gems'] as $k) {
            $gains[$k] = agent_int($b['gainsToday'][$k] ?? null, 0, 9007199254740991) ?? 0;
        }
        $out['bot'] = [
            'config' => agent_str($b['config'] ?? null, 80),
            'title' => agent_str($b['title'] ?? null, 80),
            'state' => ($s = agent_str($b['state'] ?? null, 20)) !== null ? strtolower($s) : null,
            'detail' => agent_str($b['detail'] ?? null, 200),
            'character' => agent_str($b['character'] ?? null, 80),
            'gameAccount' => agent_str($b['gameAccount'] ?? null, 40),
            'mode' => agent_str($b['mode'] ?? null, 20),
            'marchesOut' => agent_int($b['marchesOut'] ?? null, 0, 99),
            'marchesTotal' => agent_int($b['marchesTotal'] ?? null, 0, 99),
            'allHomeAt' => agent_time($b['allHomeAt'] ?? null),
            'lastLog' => agent_str($b['lastLog'] ?? null, 300),
            'lastLogAt' => agent_time($b['lastLogAt'] ?? null),
            'gainsToday' => $gains,
        ];
        // Bot activity feed (contract 2026-11-30): what the bot did, in plain words. Only kept when sent.
        if (($act = agent_clean_activity($b['activity'] ?? null)) !== []) $out['bot']['activity'] = $act;
        if (($la = agent_clean_activity_item($b['lastActivity'] ?? null)) !== null) $out['bot']['lastActivity'] = $la;
        // Phase A (contract 7): the same stats as the Scheduler tiles + the input of Warhorn's march bars. Only kept when sent.
        if (is_array($b['stats'] ?? null)) $out['bot']['stats'] = agent_clean_stats($b['stats']);
        if (is_array($b['timeline'] ?? null) && ($tl = agent_clean_timeline($b['timeline'])) !== null) $out['bot']['timeline'] = $tl;
        if (is_array($b['marches'] ?? null) && ($mj = json_encode($b['marches'], AGENT_JSON_FLAGS)) !== false && strlen($mj) <= AGENT_MAX_MARCHES_JSON) $out['bot']['marches'] = $b['marches'];
    }
    return $out;
}

/** state.bot.timeline: the rows of Warhorn's multi-character "Return timeline" [{label, key, live, selected, data = that character's marches json}], at most 12, kept up to 120 KB (else dropped). */
function agent_clean_timeline(array $rows): ?array
{
    $out = [];
    foreach (array_slice(array_is_list($rows) ? $rows : [], 0, 12) as $r) {
        $label = is_array($r) ? agent_str($r['label'] ?? null, 80) : null;
        if ($label === null) continue;
        $out[] = ['label' => $label, 'key' => agent_str($r['key'] ?? null, 80) ?? agent_str($r['governor'] ?? null, 80) ?? $label, 'live' => !empty($r['live']), 'selected' => !empty($r['selected']),
                  'data' => is_array($r['data'] ?? null) ? $r['data'] : null];
    }
    $j = json_encode($out, AGENT_JSON_FLAGS);
    return $j !== false && strlen($j) <= AGENT_MAX_MARCHES_JSON ? $out : null;
}

/** state.bot.stats -> the whitelisted shape (AgentRules.CleanStats mirrors it). */
function agent_clean_stats(array $st): array
{
    $n = fn($v) => agent_int($v, 0, 9007199254740991) ?? 0;
    $res = [];
    foreach (['food', 'wood', 'stone', 'gold'] as $k) $res[$k] = $n(is_array($st['res24h'] ?? null) ? ($st['res24h'][$k] ?? null) : null);
    $daily = [];
    foreach (array_slice(is_array($st['daily7'] ?? null) && array_is_list($st['daily7']) ? $st['daily7'] : [], 0, 7) as $d) {
        $day = is_array($d) ? agent_str($d['day'] ?? null, 10) : null;
        if ($day === null || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $day)) continue;
        $daily[] = ['day' => $day, 'gems' => $n($d['gems'] ?? null), 'food' => $n($d['food'] ?? null), 'wood' => $n($d['wood'] ?? null),
                    'stone' => $n($d['stone'] ?? null), 'gold' => $n($d['gold'] ?? null)];
    }
    return [
        'active24hSec' => $n($st['active24hSec'] ?? null), 'of24hSec' => $n($st['of24hSec'] ?? null),
        'gems24h' => $n($st['gems24h'] ?? null), 'gemBonus24h' => $n($st['gemBonus24h'] ?? null), 'gemNodes24h' => $n($st['gemNodes24h'] ?? null),
        'res24h' => $res, 'nodes24h' => $n($st['nodes24h'] ?? null), 'daily7' => $daily,
        'barbs24h' => $n($st['barbs24h'] ?? null), 'forts24h' => $n($st['forts24h'] ?? null), 'crystal24h' => $n($st['crystal24h'] ?? null),
        'at' => agent_time($st['at'] ?? null),
    ];
}

// ================================================================ agent API

function agent_api_dispatch(string $method, string $path): never
{
    header('Cache-Control: no-store');
    $routes = [
        '#^/api/agent/v1/pair$#'       => 'agent_v1_pair',
        '#^/api/agent/v1/pair-login$#' => 'agent_v1_pair_login',   // src/warhorn_login.php
        '#^/api/agent/v1/heartbeat$#'  => 'agent_v1_heartbeat',
        '#^/api/agent/v1/screenshot$#' => 'agent_v1_screenshot',
    ];
    foreach ($routes as $re => $fn) {
        if (!preg_match($re, $path)) continue;
        if ($method !== 'POST') {
            header('Allow: POST');
            api_error(405, 'method_not_allowed', 'Use POST.');
        }
        in_array($fn, ['agent_v1_pair', 'agent_v1_pair_login'], true) ? $fn() : $fn(agent_auth());
    }
    api_error(404, 'not_found', 'No such endpoint.');
}

/** The agent behind the request's token, or a 401. Same method as api_auth(): hash lookup, then hash_equals. */
function agent_auth(): array
{
    $token = api_presented_token();
    if ($token === null) api_unauthorized('Missing agent token. Send "Authorization: Bearer <token>".');
    $hash = api_token_hash($token);
    $a = preg_match('/^' . AGENT_TOKEN_PREFIX . '[A-Za-z0-9_-]{43}$/', $token)
        ? row('SELECT a.*, u.active AS user_active FROM agents a JOIN users u ON u.id = a.user_id WHERE a.token_hash = ?', [$hash])
        : null;
    if (!$a || !hash_equals((string)$a['token_hash'], $hash)) api_unauthorized('Invalid or removed agent token.');
    if ((int)$a['user_active'] !== 1) api_unauthorized('This member account is disabled.');
    return $a;
}

function agent_body(int $max): string
{
    if ((int)($_SERVER['CONTENT_LENGTH'] ?? 0) > $max) api_error(413, 'too_large', "The body may be at most $max bytes.");
    $in = fopen('php://input', 'rb');
    $b = $in ? stream_get_contents($in, $max + 1) : '';
    if ($in) fclose($in);
    if ($b === false) $b = '';
    if (strlen($b) > $max) api_error(413, 'too_large', "The body may be at most $max bytes.");
    return $b;
}

function agent_json_body(): array
{
    $data = json_decode(agent_body(AGENT_MAX_BODY), true, 32);
    if (!is_array($data) || ($data && array_is_list($data))) api_error(400, 'bad_request', 'Send a JSON object.');
    return $data;
}

/** POST /pair {code, name, pc:{host, os, version}} -> {agentId, token}. The one-time code is consumed. */
function agent_v1_pair(): never
{
    $ip = auth_ip_key($_SERVER['REMOTE_ADDR'] ?? '?');
    if ((int)val("SELECT COUNT(*) FROM login_attempts WHERE ip = ? AND username = 'agent-pair' AND ts > UTC_TIMESTAMP() - INTERVAL 15 MINUTE", [$ip]) >= 10) {
        header('Retry-After: 900');
        api_error(429, 'rate_limited', 'Too many wrong codes. Try again in 15 minutes.');
    }
    $data = agent_json_body();
    $code = strtoupper(preg_replace('/[^A-Za-z0-9]/', '', is_string($data['code'] ?? null) ? $data['code'] : '') ?? '');
    $pc = is_array($data['pc'] ?? null) ? agent_clean_pc($data['pc']) : [];
    $name = agent_str($data['name'] ?? null, 100) ?? ($pc['host'] ?? 'Server');

    $p = strlen($code) === 8
        ? row('SELECT id, user_id FROM agent_pairing WHERE code_hash = ? AND used_at IS NULL AND expires_at > UTC_TIMESTAMP() ORDER BY id DESC LIMIT 1', [hash('sha256', $code)])
        : null;
    $user = $p ? row('SELECT id, active FROM users WHERE id = ?', [$p['user_id']]) : null;
    if (!$p || !$user || (int)$user['active'] !== 1) {
        q("INSERT INTO login_attempts (ip, username, ts) VALUES (?, 'agent-pair', UTC_TIMESTAMP())", [$ip]);
        api_error(403, 'bad_code', 'That pairing code is wrong, already used or expired. Make a new one on the portal (Account, Servers, Add server).');
    }
    if ((int)val('SELECT COUNT(*) FROM agents WHERE user_id = ?', [$user['id']]) >= AGENT_MAX_PER_USER) {
        api_error(409, 'too_many_pcs', 'This member already has ' . AGENT_MAX_PER_USER . ' servers. Remove one on the Account page first.');
    }

    $token = agent_token_generate();
    $agentId = 0;
    db()->beginTransaction();
    try {
        // Consume the code first; whoever flips used_at wins a race between two pair calls.
        $used = q('UPDATE agent_pairing SET used_at = UTC_TIMESTAMP() WHERE id = ? AND used_at IS NULL', [$p['id']])->rowCount();
        if ($used !== 1) { db()->rollBack(); api_error(403, 'bad_code', 'That pairing code was just used.'); }
        q('INSERT INTO agents (user_id, name, token_hash, version, pc_json, created_at) VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP())',
          [$user['id'], $name, api_token_hash($token), $pc['version'] ?? null, json_encode($pc, AGENT_JSON_FLAGS)]);
        $agentId = (int)db()->lastInsertId();
        db()->commit();
    } catch (Throwable $e) {
        if (db()->inTransaction()) db()->rollBack();
        throw $e;
    }
    api_out(['agentId' => $agentId, 'token' => $token, 'pollSeconds' => AGENT_POLL_IDLE, 'serverTime' => api_time(now_utc())]);
}

/**
 * POST /heartbeat: state in (agents.last_seen/version/pc_json, agent_emulators), command results
 * stored, queued commands out (marked sent). Everything is validated before anything is written.
 */
function agent_v1_heartbeat(array $a): never
{
    $data = agent_json_body();
    $aid = (int)$a['id'];

    $emus = null;
    if (array_key_exists('emulators', $data)) {
        if (!is_array($data['emulators']) || count($data['emulators']) > AGENT_MAX_EMULATORS || ($data['emulators'] && !array_is_list($data['emulators']))) {
            api_error(400, 'bad_request', '"emulators" must be a list of at most ' . AGENT_MAX_EMULATORS . '.');
        }
        $emus = [];
        foreach ($data['emulators'] as $e) {
            $key = is_array($e) ? ($e['key'] ?? null) : null;
            if (!is_string($key) || !preg_match(AGENT_EMU_RE, $key)) {
                api_error(400, 'bad_request', 'Every emulator needs a "key" of 1-40 characters A-Z a-z 0-9 _ -.');
            }
            $json = json_encode(agent_clean_emulator($e), AGENT_JSON_FLAGS);
            if ($json === false) api_error(400, 'bad_request', 'Emulator "' . $key . '" holds data that cannot be stored.');
            $emus[$key] = $json;
        }
    }
    $configs = null;
    if (isset($data['configs'])) {
        if (!is_array($data['configs']) || ($data['configs'] && !array_is_list($data['configs']))) api_error(400, 'bad_request', '"configs" must be a list.');
        $configs = $data['configs'];
    }
    $results = [];
    if (isset($data['results'])) {
        if (!is_array($data['results'])) api_error(400, 'bad_request', '"results" must be a list.');
        foreach (array_slice($data['results'], 0, 100) as $r) {
            $id = is_array($r) ? agent_int($r['id'] ?? null, 1, 4294967295) : null;
            if ($id === null) continue;
            $results[] = [$id, !empty($r['ok']), agent_str($r['message'] ?? null, 300), agent_result_data($r)];
        }
    }

    // Rate limit (about 1 request per second per agent) and last_seen in one atomic UPDATE.
    $pc = json_decode((string)$a['pc_json'], true);
    if (!is_array($pc)) $pc = [];
    $oldDiag = $pc['diagnostics'] ?? null;
    if (isset($data['pc']) && is_array($data['pc'])) $pc = agent_clean_pc($data['pc']) + ['uptimeSec' => $pc['uptimeSec'] ?? null];
    if (($up = agent_int($data['uptimeSec'] ?? null, 0, 315360000)) !== null) $pc['uptimeSec'] = $up;
    $pc = wh_diag_apply_pc($pc, $oldDiag, $data['diagnostics'] ?? null);   // 2026-12-01: the server-level diagnostics block (src/warhorn_diag.php)
    $pc['transport'] = 'https';   // the hub writes 'ws'; whoever wrote last tells how the server is connected
    $st = q('UPDATE agents SET last_seen = UTC_TIMESTAMP(3), version = ?, pc_json = ?
             WHERE id = ? AND (last_seen IS NULL OR last_seen <= UTC_TIMESTAMP(3) - INTERVAL 500000 MICROSECOND)',
            [agent_str($data['version'] ?? null, 40) ?? $a['version'], json_encode($pc, AGENT_JSON_FLAGS), $aid]);
    if ($st->rowCount() === 0) {
        header('Retry-After: 1');
        api_error(429, 'rate_limited', 'At most about one request per second per agent.');
    }

    if ($emus !== null) {
        foreach ($emus as $key => $json) {
            q('INSERT INTO agent_emulators (agent_id, emu_key, state_json, updated_at) VALUES (?, ?, ?, UTC_TIMESTAMP())
               ON DUPLICATE KEY UPDATE state_json = VALUES(state_json), updated_at = VALUES(updated_at)', [$aid, $key, $json]);
        }
        $keys = array_map('strval', array_keys($emus));   // numeric-looking keys come back as ints
        if ($keys) {
            q('DELETE FROM agent_emulators WHERE agent_id = ? AND emu_key NOT IN (' . implode(',', array_fill(0, count($keys), '?')) . ')', array_merge([$aid], $keys));
        } else {
            q('DELETE FROM agent_emulators WHERE agent_id = ?', [$aid]);
        }
    }

    if ($configs !== null) wh_configs_apply($aid, $configs);

    foreach ($results as [$id, $ok, $message, $data]) {
        q("UPDATE agent_commands SET state = ?, result_json = ?, done_at = UTC_TIMESTAMP() WHERE id = ? AND agent_id = ? AND state IN ('sent','queued')",
          [$ok ? 'done' : 'failed', json_encode(['ok' => $ok, 'message' => $message] + ($data ? ['data' => $data] : []), AGENT_JSON_FLAGS), $id, $aid]);
        wh_scrub_apply_args($aid);  // a typed 2Captcha key must not outlive its command (this server's finished rows)
    }

    q("UPDATE agent_commands SET state = 'expired', done_at = UTC_TIMESTAMP()
       WHERE agent_id = ? AND ((state = 'queued' AND created_at < UTC_TIMESTAMP() - INTERVAL " . AGENT_COMMAND_TTL . " SECOND)
          OR (state = 'sent' AND created_at < UTC_TIMESTAMP() - INTERVAL " . (2 * AGENT_COMMAND_TTL) . ' SECOND))', [$aid]);   // sent: its own TTL after a late hand-out
    wh_scrub_apply_args($aid);
    $out = [];
    foreach (rows("SELECT id, emu_key, cmd, args_json FROM agent_commands WHERE agent_id = ? AND state = 'queued' ORDER BY id LIMIT 20", [$aid]) as $c) {
        // Only the heartbeat that flips queued -> sent gets the command (two overlapping heartbeats can't both).
        if (q("UPDATE agent_commands SET state = 'sent' WHERE id = ? AND state = 'queued'", [$c['id']])->rowCount() !== 1) continue;
        $args = json_decode((string)$c['args_json'], false);   // objects stay objects: {} must not become [] (agent deep merge)
        $out[] = ['id' => (int)$c['id'], 'emulator' => (string)$c['emu_key'], 'cmd' => $c['cmd'], 'args' => is_object($args) ? $args : new stdClass()];
    }
    $watched = (int)val('SELECT COUNT(*) FROM agents WHERE id = ? AND watched_until > UTC_TIMESTAMP()', [$aid]) > 0;
    api_out(['commands' => $out, 'pollSeconds' => $watched ? AGENT_POLL_WATCHED : AGENT_POLL_IDLE, 'serverTime' => api_time(now_utc())]);
}

/** POST /screenshot?emulator=<key>&command=<id>, body image/jpeg <= 600 KB: stored as the latest for that emulator. */
function agent_v1_screenshot(array $a): never
{
    $aid = (int)$a['id'];
    $emu = $_GET['emulator'] ?? '';
    if (!is_string($emu) || !preg_match(AGENT_EMU_RE, $emu)) api_error(400, 'bad_request', '"emulator" must be 1-40 characters A-Z a-z 0-9 _ -.');
    $cmd = api_query_int('command', 1, 4294967295, null, 'a command id');
    $ct = strtolower(trim(explode(';', (string)($_SERVER['CONTENT_TYPE'] ?? ''))[0]));
    if ($ct !== 'image/jpeg') api_error(415, 'unsupported_media_type', 'Send the screenshot as Content-Type: image/jpeg.');
    $e = row('SELECT shot_at > UTC_TIMESTAMP(3) - INTERVAL 1000000 MICROSECOND AS recent FROM agent_emulators WHERE agent_id = ? AND emu_key = ?', [$aid, $emu]);
    if (!$e) api_error(404, 'unknown_emulator', 'Send a heartbeat that lists this emulator first.');
    if ((int)$e['recent'] === 1) { header('Retry-After: 1'); api_error(429, 'rate_limited', 'At most one screenshot per second per emulator.'); }

    $body = agent_body(AGENT_MAX_SHOT);
    if (strlen($body) < 4 || substr($body, 0, 3) !== "\xFF\xD8\xFF") api_error(400, 'not_a_jpeg', 'The body is not a JPEG image.');

    $dir = agent_shots_dir($aid);
    if (!is_dir($dir) && !@mkdir($dir, 0775, true) && !is_dir($dir)) {
        error_log("[rokbot agent] cannot create $dir");
        api_error(500, 'server_error', 'The portal cannot store screenshots (var/shots is not writable).');
    }
    $tmp = $dir . '/.' . $emu . '.' . bin2hex(random_bytes(4)) . '.tmp';
    if (file_put_contents($tmp, $body, LOCK_EX) !== strlen($body) || !@rename($tmp, $dir . '/' . $emu . '.jpg')) {
        @unlink($tmp);
        error_log("[rokbot agent] cannot write a screenshot into $dir");
        api_error(500, 'server_error', 'The portal cannot store screenshots (var/shots is not writable).');
    }
    q('UPDATE agent_emulators SET shot_at = UTC_TIMESTAMP(3) WHERE agent_id = ? AND emu_key = ?', [$aid, $emu]);
    if ($cmd !== null) {
        q("UPDATE agent_commands SET state = 'done', result_json = ?, done_at = UTC_TIMESTAMP()
           WHERE id = ? AND agent_id = ? AND emu_key = ? AND cmd = 'screenshot' AND state IN ('queued','sent','done')",
          [json_encode(['ok' => true, 'message' => 'screenshot stored', 'bytes' => strlen($body)]), $cmd, $aid, $emu]);
    }
    api_out(['ok' => true, 'bytes' => strlen($body), 'serverTime' => api_time(now_utc())]);
}

// ================================================================ member pages: routing + lookups

/** /warhorn/<agentId>/<emu>[/status|/shot.jpg|/cmd|/settings|/settings/discard|/apply/<cmdId>] (the emulator key is a string, so dispatch() hands the path over). */
function warhorn_dispatch(string $method, string $path): void
{
    if (wh_diag_route($method, $path)) return;   // /warhorn/<agent>/diagnostics[...] and /warhorn/<agent>/<emu>/logs (src/warhorn_diag.php)
    if (wh_acct_route($method, $path)) return;   // /warhorn/<agent>/accounts[...] (src/warhorn_accounts.php), before the emulator-key routes
    $emu = '([A-Za-z0-9_-]{1,40})';
    if ($method === 'GET' && preg_match("#^/warhorn/(\d+)/$emu$#", $path, $m))             page_warhorn_bot((int)$m[1], $m[2]);
    elseif ($method === 'GET' && preg_match("#^/warhorn/(\d+)/$emu/status$#", $path, $m))  warhorn_status((int)$m[1], $m[2]);
    elseif ($method === 'GET' && preg_match("#^/warhorn/(\d+)/$emu/shot\.jpg$#", $path, $m)) warhorn_shot((int)$m[1], $m[2]);
    elseif ($method === 'POST' && preg_match("#^/warhorn/(\d+)/$emu/cmd$#", $path, $m))    do_warhorn_cmd((int)$m[1], $m[2]);
    elseif ($method === 'POST' && preg_match("#^/warhorn/(\d+)/$emu/settings$#", $path, $m)) do_warhorn_settings((int)$m[1], $m[2]);
    elseif ($method === 'POST' && preg_match("#^/warhorn/(\d+)/$emu/settings/discard$#", $path, $m)) do_warhorn_settings_discard((int)$m[1], $m[2]);
    elseif ($method === 'GET' && preg_match("#^/warhorn/(\d+)/$emu/apply/(\d+)$#", $path, $m)) warhorn_apply_status((int)$m[1], $m[2], (int)$m[3]);
    else not_found();
}

/** The agent, only for its owner or an administrator. */
function warhorn_agent_or_404(int $id): array
{
    $u = require_login();
    $a = row('SELECT a.*, u.display_name AS owner_name, u.username AS owner_username FROM agents a JOIN users u ON u.id = a.user_id WHERE a.id = ?', [$id]);
    if (!$a) not_found();
    if ((int)$a['user_id'] !== (int)$u['id'] && !is_admin($u)) forbidden();
    return $a;
}

/** Tiles (one per emulator): all of a member's agents, or every agent's ($userId null), or one emulator. */
function warhorn_tiles(?int $userId, ?int $agentId = null, ?string $emu = null): array
{
    $where = [];
    $args = [];
    if ($userId !== null) { $where[] = 'a.user_id = ?'; $args[] = $userId; }
    if ($agentId !== null) { $where[] = 'a.id = ?'; $args[] = $agentId; }
    if ($emu !== null) { $where[] = 'e.emu_key = ?'; $args[] = $emu; }
    $tiles = rows('SELECT e.agent_id, e.emu_key, e.state_json, e.updated_at, e.shot_at,
                          a.name AS agent_name, a.last_seen, a.version, a.user_id, a.pc_json,
                          u.display_name AS owner_name, u.username AS owner_username
                   FROM agent_emulators e JOIN agents a ON a.id = e.agent_id JOIN users u ON u.id = a.user_id'
                  . ($where ? ' WHERE ' . implode(' AND ', $where) : '')
                  . ' ORDER BY u.display_name, a.name, e.emu_key', $args);
    if (!$tiles) return [];
    $pending = [];
    $ids = array_values(array_unique(array_map(fn($t) => (int)$t['agent_id'], $tiles)));
    foreach (rows("SELECT agent_id, emu_key, cmd FROM agent_commands WHERE state IN ('queued','sent') AND cmd <> 'logs'
                     AND created_at > UTC_TIMESTAMP() - INTERVAL " . AGENT_COMMAND_TTL . ' SECOND AND agent_id IN (' . implode(',', $ids) . ')') as $c) {
        $pending[$c['agent_id'] . '/' . $c['emu_key']][] = $c['cmd'];
    }
    $now = time();
    foreach ($tiles as &$t) {
        $emu = json_decode((string)$t['state_json'], true);
        $t['emu'] = is_array($emu) ? $emu : [];
        $t['bot'] = is_array($t['emu']['bot'] ?? null) ? $t['emu']['bot'] : null;
        $t['stats'] = is_array($t['bot']['stats'] ?? null) ? $t['bot']['stats'] : null;
        $t['marches'] = is_array($t['bot']['marches'] ?? null) ? $t['bot']['marches'] : null;
        $t['timeline'] = is_array($t['bot']['timeline'] ?? null) ? $t['bot']['timeline'] : null;
        $seen = wh_ts($t['last_seen']);
        $t['online'] = $seen !== null && $seen > $now - AGENT_OFFLINE_AFTER;
        $t['live'] = $seen !== null && $seen > $now - AGENT_LIVE_FRESH && (json_decode((string)$t['pc_json'], true)['transport'] ?? null) === 'ws';
        $t['pending'] = $pending[$t['agent_id'] . '/' . $t['emu_key']] ?? [];
    }
    unset($t);
    return $tiles;
}

/** Pages that show agents keep them "watched": the heartbeat answers pollSeconds 5 for the next minute. */
function warhorn_watch(array $agentIds): void
{
    $ids = array_values(array_unique(array_filter(array_map('intval', $agentIds))));
    if ($ids) q('UPDATE agents SET watched_until = UTC_TIMESTAMP() + INTERVAL ' . AGENT_WATCH_SECONDS . ' SECOND WHERE id IN (' . implode(',', $ids) . ')');
}

/** Everything the My bots / All bots pages need for the Warhorn group (and marks those agents watched). */
function warhorn_tiles_for_page(?int $userId): array
{
    $tiles = warhorn_tiles($userId);
    warhorn_watch(array_column($tiles, 'agent_id'));
    return $tiles;
}

/** "Warhorn · <server name>": the chip that tells a Warhorn tile from a Scheduler one. */
function warhorn_chip(array $t): string
{
    return '<span class="chip src wh" title="Runs on the bot server \'' . h($t['agent_name']) . '\' (Warhorn)">Warhorn · ' . h($t['agent_name']) . '</span>';
}

/** Is a bot in a state where the agent would refuse character rows (409)? Everything but stopped / idle / off / error. */
function warhorn_busy(?array $bot): bool
{
    return $bot !== null && !in_array((string)($bot['state'] ?? ''), ['', 'stopped', 'idle', 'off', 'error', 'failed'], true);
}

/** "Scheduler · auto-rok.pro" / "Scheduler · rokbots.org": the chip on the bots the portal runs itself (as opposed to Warhorn bot servers). */
function scheduler_chip(string $service): string
{
    $site = $service === 'rokbots' ? 'rokbots.org' : 'auto-rok.pro';
    return '<span class="chip src sch" title="Started and stopped by the portal on ' . $site . ' (Scheduler)">Scheduler · ' . $site . '</span>';
}

function warhorn_title(array $t): string
{
    $b = $t['bot'];
    return (string)($b['title'] ?? null ?: ($b['config'] ?? null ?: ($t['emu']['name'] ?? null ?: $t['emu_key'])));
}

/** State chip: "Server offline" beats everything; the state classes are the site's own st-* ones. */
function warhorn_badge(array $t): string
{
    if (!$t['online']) return '<span class="badge st-unknown" title="No heartbeat from the server for over ' . AGENT_OFFLINE_AFTER . ' s"><i></i>Server offline</span>';
    if (array_key_exists('running', $t['emu']) && $t['emu']['running'] === false) return '<span class="badge st-stopped"><i></i>Emulator off</span>';
    if (!$t['bot']) return '<span class="badge st-unknown"><i></i>No bot</span>';
    $s = (string)($t['bot']['state'] ?? '');
    $class = match (true) {
        $s === 'running' => 'running',
        in_array($s, ['stopped', 'idle', 'off', 'paused'], true) => 'stopped',
        in_array($s, ['error', 'failed'], true) => 'error',
        in_array($s, ['starting', 'stopping', 'working', 'busy'], true) => 'working',
        default => 'unknown',
    };
    return '<span class="badge st-' . $class . '"' . ($t['bot']['detail'] ? ' title="' . h($t['bot']['detail']) . '"' : '') . '><i></i>'
         . h($s === '' ? 'Unknown' : ucfirst($s)) . '</span>';
}

/** Tells the hub (127.0.0.1 only) that this agent has a queued command: it pushes it over the open WebSocket at once.
 *  Short timeout, every failure ignored: the hub's 2 s DB poll and the HTTPS heartbeat remain the fallbacks. */
function agent_hub_notify(int $agentId): void
{
    $h = config()['hub'] ?? null;
    $secret = is_array($h) ? (string)($h['notify_secret'] ?? '') : '';
    if ($secret === '') return;
    $port = (int)($h['port'] ?? 5090);
    $fp = @fsockopen('127.0.0.1', $port, $errno, $errstr, 0.25);
    if (!$fp) return;
    stream_set_timeout($fp, 0, 300000);
    @fwrite($fp, "POST /notify?agent=$agentId HTTP/1.1\r\nHost: 127.0.0.1:$port\r\nX-Hub-Secret: $secret\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    @fread($fp, 128);
    @fclose($fp);
}

/** Queues a command for an agent's emulator. Returns [id, null] or [null, error message]. */
function warhorn_queue(array $agent, string $emu, string $cmd, int $userId, array $args = [], bool $dedupe = true): array
{
    $aid = (int)$agent['id'];
    $seen = wh_ts($agent['last_seen']);
    if ($seen === null || $seen <= time() - AGENT_OFFLINE_AFTER) return [null, 'The server "' . $agent['name'] . '" is offline - nothing was queued.'];
    if ($cmd !== 'logs' && (int)val("SELECT COUNT(*) FROM agent_commands WHERE created_by = ? AND cmd <> 'logs' AND created_at > UTC_TIMESTAMP() - INTERVAL 1 HOUR", [$userId]) >= 300) return [null, 'Too many commands in the last hour - wait a while.'];
    $live = "state IN ('queued','sent') AND created_at > UTC_TIMESTAMP() - INTERVAL " . AGENT_COMMAND_TTL . ' SECOND';
    $same = $dedupe ? val("SELECT id FROM agent_commands WHERE agent_id = ? AND emu_key = ? AND cmd = ? AND $live ORDER BY id DESC LIMIT 1", [$aid, $emu, $cmd]) : null;
    if ($same) return [(int)$same, null];   // already on its way: don't stack duplicates
    if ((int)val("SELECT COUNT(*) FROM agent_commands WHERE agent_id = ? AND $live", [$aid]) >= AGENT_MAX_PENDING) {
        return [null, 'This server has too many commands waiting - give it a moment.'];
    }
    q("INSERT INTO agent_commands (agent_id, emu_key, cmd, args_json, created_by, created_at, state) VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(), 'queued')",
      [$aid, $emu, $cmd, $args ? json_encode($args, AGENT_JSON_FLAGS) : '{}', $userId]);
    $id = (int)db()->lastInsertId();
    agent_hub_notify($aid);
    return [$id, null];
}

// ================================================================ member pages

function page_warhorn_bot(int $agentId, string $emu): void
{
    $agent = warhorn_agent_or_404($agentId);
    $tiles = warhorn_tiles(null, $agentId, $emu);
    if (!$tiles) not_found();
    $w = $tiles[0];
    warhorn_watch([$agentId]);
    $u = current_user();
    $cmds = rows('SELECT c.id, c.cmd, c.state, c.result_json, c.created_at, c.done_at, u.display_name AS who
                  FROM agent_commands c LEFT JOIN users u ON u.id = c.created_by
                  WHERE c.agent_id = ? AND c.emu_key = ? AND c.cmd <> \'logs\' ORDER BY c.id DESC LIMIT 12', [$agentId, $emu]);
    $cfgName = (string)($w['bot']['config'] ?? '');
    $cfg = $cfgName !== '' ? wh_config_row($agentId, $cfgName) : null;
    $apply = $cfg ? wh_last_apply($agentId, $emu, $cfgName) : null;
    if ($cfg) $cfg = wh_config_reconcile($cfg, $apply);
    $tab = (string)($_GET['tab'] ?? 'overview');
    if (!in_array($tab, ['overview', 'setup', 'settings', 'logs', 'screenshot'], true)) $tab = 'overview';
    render('warhorn_bot', ['title' => warhorn_title($w), 'w' => $w, 'cmds' => $cmds, 'cfg' => $cfg, 'apply' => $apply, 'tab' => $tab,
                           'assisting' => (int)$agent['user_id'] !== (int)$u['id'], 'owner' => $agent]);
}

/** Small JSON the bot page polls: chip, screenshot stamp and the latest screenshot command. Also keeps the agent watched. */
function warhorn_status(int $agentId, string $emu): void
{
    warhorn_agent_or_404($agentId);
    $tiles = warhorn_tiles(null, $agentId, $emu);
    if (!$tiles) json_out(['error' => 'not_found'], 404);
    $w = $tiles[0];
    warhorn_watch([$agentId]);
    $c = row("SELECT id, state, result_json FROM agent_commands WHERE agent_id = ? AND emu_key = ? AND cmd = 'screenshot' ORDER BY id DESC LIMIT 1", [$agentId, $emu]);
    $res = $c ? json_decode((string)$c['result_json'], true) : null;
    $dc = row("SELECT id, state, result_json FROM agent_commands WHERE agent_id = ? AND emu_key = ? AND cmd = 'detect_characters' ORDER BY id DESC LIMIT 1", [$agentId, $emu]);
    $dres = $dc ? json_decode((string)$dc['result_json'], true) : null;
    $detected = null;
    if (isset($_GET['det']) && ($cn = (string)($w['bot']['config'] ?? '')) !== '' && ($crow = wh_config_row($agentId, $cn)) && $crow['detected_json']) {
        $dj = json_decode((string)$crow['detected_json'], true);
        $detected = is_array($dj) ? $dj : null;   // only while a scan runs: the page polls with ?det=1
    }
    header('Cache-Control: no-store');
    json_out([
        'online' => $w['online'],
        'badge' => warhorn_badge($w),
        'shotMs' => wh_ms($w['shot_at']),
        'shotHtml' => t(wh_utc($w['shot_at'])),
        'busy' => warhorn_busy($w['bot']),
        'marches' => $w['marches'],
        'timeline' => $w['timeline'],
        'marchesAtMs' => (wh_ts($w['updated_at']) ?? time()) * 1000,
        'bot' => $w['bot'] ? ['state' => $w['bot']['state'] ?? null, 'character' => $w['bot']['character'] ?? null, 'detail' => $w['bot']['detail'] ?? null,
                              'lastActivity' => $w['bot']['lastActivity'] ?? null, 'activity' => $w['bot']['activity'] ?? [],
                              'marchesOut' => $w['bot']['marchesOut'] ?? null, 'marchesTotal' => $w['bot']['marchesTotal'] ?? null, 'allHomeAt' => $w['bot']['allHomeAt'] ?? null] : null,
        'cmd' => $c ? ['id' => (int)$c['id'], 'state' => $c['state'], 'message' => is_array($res) ? ($res['message'] ?? null) : null] : null,
        'detectCmd' => $dc ? ['id' => (int)$dc['id'], 'state' => $dc['state'], 'ok' => is_array($dres) ? !empty($dres['ok']) : null] : null,
        'detected' => $detected,
    ]);
}

/** The latest screenshot file, only for the owner or an administrator. */
function warhorn_shot(int $agentId, string $emu): void
{
    warhorn_agent_or_404($agentId);
    $file = agent_shots_dir($agentId) . '/' . $emu . '.jpg';
    if (!row('SELECT 1 AS x FROM agent_emulators WHERE agent_id = ? AND emu_key = ? AND shot_at IS NOT NULL', [$agentId, $emu]) || !is_file($file)) {
        http_response_code(404);
        header('Content-Type: text/plain; charset=utf-8');
        exit('No screenshot yet.');
    }
    session_write_close();   // don't hold the session lock while the file streams
    header('Content-Type: image/jpeg');
    header('Content-Length: ' . (string)filesize($file));
    header('Cache-Control: private, no-store');
    readfile($file);
    exit;
}

/** Start / Stop / ... buttons and the screenshot Refresh (POST + CSRF; JSON answer when the page asks for it). */
function do_warhorn_cmd(int $agentId, string $emu): void
{
    $u = require_login();
    $agent = warhorn_agent_or_404($agentId);
    $json = str_contains((string)($_SERVER['HTTP_ACCEPT'] ?? ''), 'application/json');
    $cmd = post('cmd');
    $fail = function (int $code, string $msg) use ($json, $agentId, $emu): never {
        if ($json) json_out(['ok' => false, 'message' => $msg], $code);
        flash('error', $msg);
        back("/warhorn/$agentId/$emu");
    };
    if (!in_array($cmd, AGENT_USER_COMMANDS, true)) $fail(400, 'Unknown command.');
    if (!row('SELECT 1 AS x FROM agent_emulators WHERE agent_id = ? AND emu_key = ?', [$agentId, $emu])) $fail(404, 'That emulator is not reported by this server (any more).');
    $args = [];
    $bot0 = warhorn_tiles(null, $agentId, $emu)[0]['bot'] ?? null;
    if ($cmd === 'city_run') {
        $known = array_keys(WH_CITY_TASKS);
        $cfgRow = ($c = (string)(warhorn_tiles(null, $agentId, $emu)[0]['bot']['config'] ?? '')) !== '' ? wh_config_row($agentId, $c) : null;
        $st = $cfgRow ? json_decode((string)$cfgRow['settings_json'], true) : null;
        if (is_array($st['city_management']['tasks'] ?? null)) $known = array_merge($known, array_map('strval', array_keys($st['city_management']['tasks'])));
        $known = array_values(array_filter($known, fn($k) => preg_match(WH_KEY_RE, (string)$k) === 1));
        $tasks = $_POST['tasks'] ?? [];
        $tasks = is_array($tasks) ? array_values(array_unique(array_filter($tasks, fn($x) => is_string($x) && in_array($x, $known, true)))) : [];
        if (!$tasks) $fail(400, 'Pick at least one city task to run.');
        $args = ['tasks' => $tasks];
        if (in_array((string)($bot0['state'] ?? ''), ['stopping', 'stopping_after_round'], true)) $fail(409, 'The bot is stopping - try again in a moment.');
    }
    if ($cmd === 'detect_characters' && warhorn_busy($bot0)) $fail(409, 'Stop the bot first - characters can only be detected while it is stopped.');
    [$id, $err] = warhorn_queue($agent, $emu, $cmd, (int)$u['id'], $args);
    if ($err !== null) $fail(409, $err);
    warhorn_watch([$agentId]);
    if ($json) json_out(['ok' => true, 'id' => $id]);
    if ($cmd === 'city_run') { flash('success', 'City run started: ' . count($args['tasks']) . ' task' . (count($args['tasks']) === 1 ? '' : 's')); back("/warhorn/$agentId/$emu"); }
    if ($cmd === 'detect_characters') { flash('success', 'Detecting characters…'); back("/warhorn/$agentId/$emu"); }
    $label = ['start' => 'Start', 'stop' => 'Stop now', 'stop_after_round' => 'Stop after round', 'city_run' => 'City run',
              'screenshot' => 'Screenshot', 'detect_characters' => 'Detect characters'][$cmd];
    flash('success', "$label queued for the server - it picks it up within a few seconds.");
    back("/warhorn/$agentId/$emu");
}

// ================================================================ Account: Servers

/** What the Account page shows: this member's servers and the pairing code that was just made (shown once). */
function warhorn_account_data(int $userId): array
{
    $agents = rows('SELECT a.id, a.name, a.last_seen, a.version, a.pc_json, a.created_at,
                           (SELECT COUNT(*) FROM agent_emulators e WHERE e.agent_id = a.id) AS emus
                    FROM agents a WHERE a.user_id = ? ORDER BY a.name, a.id', [$userId]);
    $new = $_SESSION['new_pairing'] ?? null;
    unset($_SESSION['new_pairing']);
    return ['agents' => $agents, 'newPairing' => $new];
}

function do_agent_pair_create(): void
{
    $u = require_login();
    q('DELETE FROM agent_pairing WHERE expires_at < UTC_TIMESTAMP() - INTERVAL 1 DAY');
    if ((int)val('SELECT COUNT(*) FROM agents WHERE user_id = ?', [$u['id']]) >= AGENT_MAX_PER_USER) {
        flash('error', 'You have ' . AGENT_MAX_PER_USER . ' servers already - remove one you no longer use first.');
        redirect('/account#servers');
    }
    if ((int)val('SELECT COUNT(*) FROM agent_pairing WHERE user_id = ? AND used_at IS NULL AND expires_at > UTC_TIMESTAMP()', [$u['id']]) >= 5) {
        flash('error', 'You have 5 unused codes waiting already - use one, or wait ' . AGENT_PAIR_MINUTES . ' minutes for them to expire.');
        redirect('/account#servers');
    }
    $alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // no 0/O/1/I
    do {
        $code = '';
        for ($i = 0; $i < 8; $i++) $code .= $alphabet[random_int(0, strlen($alphabet) - 1)];
        $hash = hash('sha256', $code);
    } while (val('SELECT 1 FROM agent_pairing WHERE code_hash = ? AND used_at IS NULL AND expires_at > UTC_TIMESTAMP()', [$hash]));
    q('INSERT INTO agent_pairing (user_id, code_hash, expires_at) VALUES (?, ?, UTC_TIMESTAMP() + INTERVAL ' . AGENT_PAIR_MINUTES . ' MINUTE)', [$u['id'], $hash]);
    $_SESSION['new_pairing'] = ['code' => $code, 'expires' => gmdate('Y-m-d H:i:s', time() + AGENT_PAIR_MINUTES * 60)];
    redirect('/account#servers');
}

function do_agent_remove(int $id): void
{
    $u = require_login();
    $a = row('SELECT id, name FROM agents WHERE id = ? AND user_id = ?', [$id, $u['id']]);
    if (!$a) not_found();
    q('DELETE FROM agents WHERE id = ?', [$id]);   // emulators + commands go with it (FK cascade)
    $dir = agent_shots_dir($id);
    if (is_dir($dir)) {
        foreach (scandir($dir) ?: [] as $f) if ($f !== '.' && $f !== '..' && is_file($dir . '/' . $f)) @unlink($dir . '/' . $f);
        @rmdir($dir);
    }
    flash('success', "Server \"{$a['name']}\" removed - its agent token stops working immediately.");
    redirect('/account#servers');
}
