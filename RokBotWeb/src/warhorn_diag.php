<?php
declare(strict_types=1);

// Warhorn v2 Phase C (2026-12-01): LOGS tab on the Warhorn bot page + the per-server DIAGNOSTICS page. Agent side: CONTRACT "Portal diagnostics"
// (C:\REPOS\ROK-BOT\warhorn\CONTRACT.md); agent code AgentLogs.cs / ServerDiagnostics.cs. Facts this file relies on:
//  * `logs` is a per-emulator command (args {lines 1-500, level all|warn}); its answer is result_json.data.payload = {lines:[{at,level,text}], truncated, total}.
//    The page polls GET /warhorn/<agent>/<emu>/logs - it reuses a finished answer younger than 5 s (several viewers / quick refreshes share one command),
//    otherwise queues ONE new command and returns {state:'pending', id}; ?id=<n> polls that command. Finished `logs` rows are deleted before a new one is
//    queued (an auto-refreshing tab must not fill agent_commands), and they are not counted in the 300 commands / hour limit (own limit: 1500).
//  * server-level commands (capture_start / capture_stop with {vm}, static_rebuild, icons_import) are queued under the reserved emulator key 'diagnostics'
//    (agent_commands.emu_key; no agent_emulators row exists for it). static_rebuild / icons_import can run for minutes: the agent answers when they are done
//    (a result later than the 10 / 20 minute command TTL is dropped by the existing expiry rules).
//  * the agent's `diagnostics` state block (capture per VM, storage, outbox, static, icons) is stored in agents.pc_json.diagnostics (agent_clean_pc keeps it
//    across `pc` refreshes; see wh_diag_apply_pc) - small, sent about every 45 s.
//  * Owner or administrator only (warhorn_agent_or_404 semantics, JSON errors for the XHR endpoints). The data-service health subset and the storage numbers are
//    ADMIN only (never fetched / rendered for members). SECURITY: everything from the bot server is untrusted data - cleaned here (wh_clean_json) and escaped in
//    wh-logs.js / wh-diag.js.
//  * Mirrors RokBotHub/AgentPayload.cs (the hub applies the same cleaning for the WebSocket path).

const WH_DIAG_EMU = 'diagnostics';
const WH_DIAG_COMMANDS = ['capture_start', 'capture_stop', 'static_rebuild', 'icons_import'];
const WH_DIAG_MAX_BYTES = 24000;      // stored diagnostics block
const WH_PAYLOAD_MAX_BYTES = 80000;   // a command result's payload
const WH_LOGS_FRESH = 5;              // seconds a finished logs answer is reused
const WH_LOGS_MIN_GAP = 3;             // seconds between two logs commands for one server+emulator (429 inside)
const WH_DIAG_DONE = ['capture_start' => 'Capture started.', 'capture_stop' => 'Capture stopped.', 'static_rebuild' => 'Static data rebuilt.', 'icons_import' => 'Icons imported.'];
const WH_DIAG_LABEL = ['capture_start' => 'Start capture', 'capture_stop' => 'Stop capture', 'static_rebuild' => 'Rebuild static data', 'icons_import' => 'Import icons'];

// ================================================================ agent data (called from warhorn.php)

/** Bounded, clean copy of agent JSON (depth 6, strings 600, lists 600, objects 40 keys of 40 chars); null for anything else. */
function wh_clean_json(mixed $v, int $depth = 0): mixed
{
    if ($v === null || is_bool($v) || is_int($v)) return $v;
    if (is_float($v)) return is_finite($v) ? $v : null;
    if (is_string($v)) return agent_str($v, 600) ?? '';
    if (!is_array($v) || $depth >= 6) return null;
    $out = [];
    if (array_is_list($v)) {
        foreach (array_slice($v, 0, 600) as $x) $out[] = wh_clean_json($x, $depth + 1);
        return $out;
    }
    foreach (array_slice($v, 0, 40, true) as $k => $x) {
        $key = agent_str((string)$k, 40);
        if ($key !== null) $out[$key] = wh_clean_json($x, $depth + 1);
    }
    return $out;
}

/** pc_json after a state: keeps the last diagnostics when the state carries none (or a pc refresh replaced pc), takes a valid new block (<= 24 KB). */
function wh_diag_apply_pc(array $pc, mixed $oldDiag, mixed $newDiag): array
{
    if (is_array($oldDiag) && !isset($pc['diagnostics'])) $pc['diagnostics'] = $oldDiag;
    if (is_array($newDiag) && $newDiag && !array_is_list($newDiag)) {
        $c = wh_clean_json($newDiag);
        $j = is_array($c) ? json_encode($c, AGENT_JSON_FLAGS) : false;
        if ($j !== false && strlen($j) <= WH_DIAG_MAX_BYTES) $pc['diagnostics'] = $c;
    }
    return $pc;
}

/** A command result's `payload` object (cleaned, <= 80 KB) or null. */
function wh_diag_payload(mixed $p): ?array
{
    if (!is_array($p) || !$p || array_is_list($p)) return null;
    $c = wh_clean_json($p);
    $j = is_array($c) ? json_encode($c, AGENT_JSON_FLAGS) : false;
    return $j !== false && strlen($j) <= WH_PAYLOAD_MAX_BYTES ? $c : null;
}

// ================================================================ routing

/** /warhorn/<agent>/diagnostics[/status|/cmd|/health] and /warhorn/<agent>/<emu>/logs. Returns true when the path was handled. */
function wh_diag_route(string $method, string $path): bool
{
    if (preg_match('#^/warhorn/(\d+)/diagnostics(?:/(status|cmd|health))?$#D', $path, $m)) {
        $aid = (int)$m[1];
        $sub = $m[2] ?? '';
        if ($method === 'GET' && $sub === '') page_warhorn_diag($aid);
        elseif ($method === 'GET' && $sub === 'status') wh_diag_status_out($aid);
        elseif ($method === 'GET' && $sub === 'health') wh_diag_health_out($aid);
        elseif ($method === 'POST' && $sub === 'cmd') do_warhorn_diag_cmd($aid);
        else not_found();
        return true;
    }
    if ($method === 'GET' && preg_match('#^/warhorn/(\d+)/([A-Za-z0-9_-]{1,40})/logs$#D', $path, $m)) {
        wh_logs_out((int)$m[1], $m[2]);
        return true;
    }
    return false;
}

function wh_diag_fail(int $code, string $msg, array $extra = []): never
{
    header('Cache-Control: no-store');
    json_out(['ok' => false, 'message' => $msg] + $extra, $code);
}

/** The agent for an XHR endpoint: 401 / 404 / 403 as JSON (owner or administrator). */
function wh_diag_agent(int $id): array
{
    $u = current_user();
    if (!$u) wh_diag_fail(401, 'Your session expired - sign in again.');
    $a = row('SELECT a.*, u.display_name AS owner_name FROM agents a JOIN users u ON u.id = a.user_id WHERE a.id = ?', [$id]);
    if (!$a) wh_diag_fail(404, 'That server does not exist.');
    if ((int)$a['user_id'] !== (int)$u['id'] && !is_admin($u)) wh_diag_fail(403, 'That server belongs to someone else.');
    return $a;
}

function wh_diag_online(array $agent): bool
{
    $seen = wh_ts($agent['last_seen']);
    return $seen !== null && $seen > time() - AGENT_OFFLINE_AFTER;
}

// ================================================================ Logs tab

/** A finished `logs` command -> the lines the page shows (re-validated: only {at, level, text}). */
function wh_logs_view(array $c): array
{
    $res = json_decode((string)$c['result_json'], true);
    $p = is_array($res['data']['payload'] ?? null) ? $res['data']['payload'] : [];
    $lines = [];
    foreach (array_slice(is_array($p['lines'] ?? null) ? $p['lines'] : [], 0, 500) as $l) {
        if (!is_array($l) || !is_string($l['text'] ?? null)) continue;
        $lv = is_string($l['level'] ?? null) ? strtolower($l['level']) : 'info';
        $lines[] = ['at' => is_string($l['at'] ?? null) ? mb_substr($l['at'], 0, 30) : '', 'level' => in_array($lv, ['info', 'warn', 'error', 'debug'], true) ? $lv : 'info',
                    'text' => mb_substr($l['text'], 0, 600)];
    }
    return ['lines' => $lines, 'truncated' => !empty($p['truncated']), 'total' => isset($p['total']) ? (int)$p['total'] : null];
}

/** GET /warhorn/<agent>/<emu>/logs?lines=&level=[&id=]: the technical log of the bot's configuration, via the agent's `logs` command. */
function wh_logs_out(int $agentId, string $emu): never
{
    $agent = wh_diag_agent($agentId);
    $u = current_user();
    if (!row('SELECT 1 AS x FROM agent_emulators WHERE agent_id = ? AND emu_key = ?', [$agentId, $emu])) wh_diag_fail(404, 'That emulator is not reported by this server (any more).');
    $lines = (string)($_GET['lines'] ?? '200');
    $lines = preg_match('/^\d{1,3}$/', $lines) && (int)$lines >= 1 && (int)$lines <= 500 ? (int)$lines : 200;
    $level = ($_GET['level'] ?? 'all') === 'warn' ? 'warn' : 'all';
    $args = ['lines' => $lines, 'level' => $level];
    $argsJson = json_encode($args, AGENT_JSON_FLAGS);
    warhorn_watch([$agentId]);
    if (session_status() === PHP_SESSION_ACTIVE) session_write_close();
    header('Cache-Control: no-store');
    $answer = function (array $c) use ($agent): never {
        $at = wh_utc($c['done_at'] ?? null);
        if ($c['state'] === 'done') json_out(['state' => 'done', 'id' => (int)$c['id'], 'atMs' => wh_ms($c['done_at']), 'online' => wh_diag_online($agent)] + wh_logs_view($c));
        if (in_array($c['state'], ['queued', 'sent'], true)) json_out(['state' => 'pending', 'id' => (int)$c['id'], 'online' => wh_diag_online($agent)]);
        $res = json_decode((string)$c['result_json'], true);
        $msg = $c['state'] === 'expired' ? 'The server did not answer in time.' : (is_array($res) && is_string($res['message'] ?? null) ? mb_substr($res['message'], 0, 240) : 'The server could not read its log.');
        json_out(['state' => 'failed', 'id' => (int)$c['id'], 'message' => $msg, 'online' => wh_diag_online($agent)]);
    };
    if (isset($_GET['id'])) {
        $id = (string)$_GET['id'];
        if (!preg_match('/^\d{1,10}$/', $id)) wh_diag_fail(400, 'Bad request.');
        $c = row("SELECT id, state, result_json, done_at FROM agent_commands WHERE id = ? AND agent_id = ? AND emu_key = ? AND cmd = 'logs'", [(int)$id, $agentId, $emu]);
        if (!$c) wh_diag_fail(404, 'Unknown request.');
        $answer($c);
    }
    $last = row("SELECT id, state, args_json, result_json, created_at, done_at FROM agent_commands WHERE agent_id = ? AND emu_key = ? AND cmd = 'logs' ORDER BY id DESC LIMIT 1", [$agentId, $emu]);
    if ($last && $last['args_json'] === $argsJson) {
        $live = in_array($last['state'], ['queued', 'sent'], true) && (wh_ts($last['created_at']) ?? 0) > time() - AGENT_COMMAND_TTL;
        $fresh = !isset($_GET['fresh']) && $last['state'] === 'done' && (wh_ts($last['done_at']) ?? 0) > time() - WH_LOGS_FRESH;   // ?fresh=1 (the Refresh button) never takes a finished answer
        if ($live || $fresh) $answer($last);
    }
    if (!wh_diag_online($agent)) json_out(['state' => 'offline', 'message' => 'The server "' . $agent['name'] . '" is offline - its log cannot be read right now.', 'online' => false]);
    // one log read per server+emulator every 3 s, judged by the last command's creation time - NOT by counting rows (finished ones are deleted below)
    if ($last && (wh_ts($last['created_at']) ?? 0) > time() - WH_LOGS_MIN_GAP) {
        header('Retry-After: ' . WH_LOGS_MIN_GAP);
        wh_diag_fail(429, 'The log was just requested - wait a few seconds and try again.');
    }
    if ((int)val("SELECT COUNT(*) FROM agent_commands WHERE created_by = ? AND cmd = 'logs' AND created_at > UTC_TIMESTAMP() - INTERVAL 1 HOUR", [(int)$u['id']]) >= 1500) {
        wh_diag_fail(429, 'Too many log requests in the last hour - wait a while.');
    }
    q("DELETE FROM agent_commands WHERE agent_id = ? AND emu_key = ? AND cmd = 'logs' AND state IN ('done','failed','expired')", [$agentId, $emu]);
    [$id, $err] = warhorn_queue($agent, $emu, 'logs', (int)$u['id'], $args, true);
    if ($err !== null) json_out(['state' => 'offline', 'message' => $err, 'online' => wh_diag_online($agent)]);
    json_out(['state' => 'pending', 'id' => $id, 'online' => true]);
}

// ================================================================ Diagnostics page

/** The diagnostics block the agent last sent (null = none yet) and when it was written. */
function wh_diag_block(array $agent): array
{
    $pc = json_decode((string)$agent['pc_json'], true);
    $d = is_array($pc) && is_array($pc['diagnostics'] ?? null) ? $pc['diagnostics'] : null;
    $at = $d && is_string($d['at'] ?? null) ? (strtotime($d['at']) ?: null) : null;
    return [$d, $at];
}

/** One agent_commands row of the diagnostics key -> what the page shows. */
function wh_diag_cmd_view(array $c): array
{
    $res = json_decode((string)$c['result_json'], true);
    $args = json_decode((string)$c['args_json'], true);
    $vm = is_array($args) && is_string($args['vm'] ?? null) && preg_match('/^leidian\d{1,3}$/', $args['vm']) ? $args['vm'] : null;
    $state = $c['state'];
    $ok = $state === 'done' && is_array($res) ? !empty($res['ok']) : null;
    $msg = is_array($res) && is_string($res['message'] ?? null) ? mb_substr($res['message'], 0, 240) : null;
    if ($state === 'expired') $msg = 'The server did not answer in time.';
    if ($state === 'done' && $ok === false) $state = 'failed';
    return ['id' => (int)$c['id'], 'cmd' => $c['cmd'], 'label' => WH_DIAG_LABEL[$c['cmd']] ?? $c['cmd'], 'vm' => $vm, 'state' => $state, 'ok' => $ok,
            'message' => $msg, 'atMs' => wh_ms($c['done_at'] ?: $c['created_at'])];
}

function wh_diag_data(array $agent): array
{
    $u = current_user();
    [$diag, $diagAt] = wh_diag_block($agent);
    $aid = (int)$agent['id'];
    $cmds = [];
    foreach (rows('SELECT id, cmd, state, args_json, result_json, created_at, done_at FROM agent_commands WHERE agent_id = ? AND emu_key = ? ORDER BY id DESC LIMIT 12', [$aid, WH_DIAG_EMU]) as $c) $cmds[] = wh_diag_cmd_view($c);
    $emus = [];
    foreach (rows('SELECT emu_key, state_json FROM agent_emulators WHERE agent_id = ? ORDER BY emu_key', [$aid]) as $e) {
        $s = json_decode((string)$e['state_json'], true);
        $emus[] = ['key' => (string)$e['emu_key'], 'name' => is_array($s) && is_string($s['name'] ?? null) ? $s['name'] : (string)$e['emu_key'], 'running' => is_array($s) && !empty($s['running'])];
    }
    $pc = json_decode((string)$agent['pc_json'], true);
    return [
        'server' => ['name' => (string)$agent['name'], 'online' => wh_diag_online($agent), 'lastSeenMs' => wh_ms($agent['last_seen']), 'version' => $agent['version'] ?: null,
                     'live' => is_array($pc) && ($pc['transport'] ?? null) === 'ws'],
        'diag' => $diag, 'diagAtMs' => $diagAt ? $diagAt * 1000 : null,
        'commands' => $cmds, 'emulators' => $emus,
        'admin' => (bool)($u && is_admin($u)),
        'serverNowMs' => time() * 1000,
    ];
}

function wh_diag_status_out(int $agentId): never
{
    $agent = wh_diag_agent($agentId);
    warhorn_watch([$agentId]);
    if (session_status() === PHP_SESSION_ACTIVE) session_write_close();
    header('Cache-Control: no-store');
    json_out(wh_diag_data($agent));
}

function page_warhorn_diag(int $agentId): void
{
    $u = require_login();
    $agent = warhorn_agent_or_404($agentId);
    warhorn_watch([$agentId]);
    render('warhorn_diag', ['title' => 'Diagnostics · ' . $agent['name'], 'agent' => $agent, 'assisting' => (int)$agent['user_id'] !== (int)$u['id'],
                            'boot' => wh_diag_data($agent) + ['base' => "/warhorn/$agentId/diagnostics"]]);
}

/** POST /warhorn/<agent>/diagnostics/cmd (JSON {cmd, vm?}): queues a server-level command. Preconditions that the last known state already answers are
 *  refused here with the agent's own wording; the agent re-checks everything (VM boot settle time, toggle interval ...). */
function do_warhorn_diag_cmd(int $agentId): never
{
    $agent = wh_diag_agent($agentId);
    $u = current_user();
    $raw = file_get_contents('php://input', false, null, 0, 2049);
    $in = is_string($raw) && strlen($raw) <= 2048 ? json_decode($raw, true) : null;
    if (!is_array($in) || array_is_list($in)) wh_diag_fail(400, 'Something went wrong with that request - reload the page and try again.');
    $cmd = is_string($in['cmd'] ?? null) ? $in['cmd'] : '';
    if (!in_array($cmd, WH_DIAG_COMMANDS, true)) wh_diag_fail(400, 'Unknown action.');
    [$diag] = wh_diag_block($agent);
    $args = [];
    $vm = null;
    if ($cmd === 'capture_start' || $cmd === 'capture_stop') {
        $vm = is_string($in['vm'] ?? null) ? strtolower(trim($in['vm'])) : '';
        if (!preg_match('/^leidian\d{1,3}$/', $vm)) wh_diag_fail(400, 'Pick an emulator.');
        $known = [];
        foreach (rows('SELECT emu_key FROM agent_emulators WHERE agent_id = ?', [$agentId]) as $e) $known[strtolower((string)$e['emu_key'])] = true;
        foreach (is_array($diag['capture']['vms'] ?? null) ? $diag['capture']['vms'] : [] as $r) if (is_array($r) && is_string($r['vm'] ?? null)) $known[strtolower($r['vm'])] = true;
        if (!isset($known[$vm])) wh_diag_fail(404, 'That emulator is not reported by this server (any more).');
        $args = ['vm' => $vm];
        $row = null;
        foreach (is_array($diag['capture']['vms'] ?? null) ? $diag['capture']['vms'] : [] as $r) if (is_array($r) && strtolower((string)($r['vm'] ?? '')) === $vm) $row = $r;
        if ($cmd === 'capture_start') {
            if (is_array($diag['capture'] ?? null) && array_key_exists('enabled', $diag['capture']) && !$diag['capture']['enabled']) wh_diag_fail(409, "Capture is switched off in this Warhorn's settings.");
            if ($row && !empty($row['running'])) wh_diag_fail(409, "Capture is already running on $vm.");
            if ($row && array_key_exists('vmRunning', $row) && !$row['vmRunning']) wh_diag_fail(409, "$vm is not running - start the emulator first.");
        } elseif ($row && empty($row['running'])) {
            wh_diag_fail(409, "Capture is not running on $vm.");
        }
    } elseif ($cmd === 'static_rebuild' && ($diag['static']['state'] ?? null) === 'running') {
        wh_diag_fail(409, 'A static data rebuild is already running.');
    } elseif ($cmd === 'icons_import' && ($diag['icons']['state'] ?? null) === 'running') {
        wh_diag_fail(409, 'An icon import is already running.');
    }
    if ((int)val("SELECT COUNT(*) FROM agent_commands WHERE emu_key = ? AND created_by = ? AND created_at > UTC_TIMESTAMP() - INTERVAL 1 HOUR", [WH_DIAG_EMU, (int)$u['id']]) >= 60) {
        wh_diag_fail(429, 'Too many diagnostics actions in the last hour - wait a while.');
    }
    // the same action already on its way (same VM): hand out that one instead of stacking
    $live = "state IN ('queued','sent') AND created_at > UTC_TIMESTAMP() - INTERVAL " . AGENT_COMMAND_TTL . ' SECOND';
    foreach (rows("SELECT id, args_json FROM agent_commands WHERE agent_id = ? AND emu_key = ? AND cmd = ? AND $live ORDER BY id DESC", [$agentId, WH_DIAG_EMU, $cmd]) as $c) {
        $a = json_decode((string)$c['args_json'], true);
        if (($a['vm'] ?? null) === $vm) { warhorn_watch([$agentId]); json_out(['ok' => true, 'id' => (int)$c['id'], 'message' => WH_DIAG_LABEL[$cmd] . ' is already on its way.']); }
    }
    [$id, $err] = warhorn_queue($agent, WH_DIAG_EMU, $cmd, (int)$u['id'], $args, false);
    if ($err !== null) wh_diag_fail(409, $err);
    warhorn_watch([$agentId]);
    json_out(['ok' => true, 'id' => $id, 'message' => WH_DIAG_LABEL[$cmd] . ' queued for the server - it picks it up within a few seconds.']);
}

// ================================================================ admin: data service health + storage

/** GET /warhorn/<agent>/diagnostics/health - ADMIN only: a subset of the data service's /health (db, schema, tz, retention, ingest stalled agents). */
function wh_diag_health_out(int $agentId): never
{
    $agent = wh_diag_agent($agentId);
    $u = current_user();
    if (!is_admin($u)) wh_diag_fail(403, 'Administrators only.');
    if (session_status() === PHP_SESSION_ACTIVE) session_write_close();
    header('Cache-Control: no-store');
    $r = wh_data_get('/health', 200000);
    if ($r === null) json_out(['available' => false, 'message' => 'The data service is not reachable from the portal right now.']);
    [$code, $body] = $r;
    $h = json_decode($body, true);
    if (!is_array($h) || !in_array($code, [200, 503], true)) json_out(['available' => false, 'message' => 'The data service answered something unexpected.']);
    $s = fn($v, int $n = 160) => is_string($v) ? mb_substr(preg_replace('/[\x00-\x1F\x7F]/u', ' ', $v) ?? '', 0, $n) : null;
    $b = fn($v) => $v === null ? null : (bool)$v;
    $stalled = [];
    foreach (is_array($h['ingest']['stalledAgents'] ?? null) ? array_slice($h['ingest']['stalledAgents'], 0, 20) : [] as $x) {
        if (!is_array($x)) continue;
        $stalled[] = ['agentId' => (int)($x['agentId'] ?? 0), 'error' => $s($x['error'] ?? null, 200), 'failures' => (int)($x['failures'] ?? 0), 'nextTry' => $s($x['nextTry'] ?? null, 30)];
    }
    json_out([
        'available' => true, 'ok' => $b($h['ok'] ?? null), 'version' => $s($h['version'] ?? null, 30), 'time' => $s($h['time'] ?? null, 30),
        'db' => ['ok' => $b($h['db']['ok'] ?? null), 'provider' => $s($h['db']['provider'] ?? null, 20), 'schema' => $s($h['db']['schema'] ?? null, 60), 'error' => $s($h['db']['error'] ?? null, 200)],
        'tz' => ['ok' => $b($h['tz']['ok'] ?? null), 'mode' => $s($h['tz']['globalizationMode'] ?? null, 20), 'via' => $s($h['tz']['via'] ?? null, 20), 'error' => $s($h['tz']['error'] ?? null, 160)],
        'retention' => ['enabled' => $b($h['retention']['enabled'] ?? null), 'lastRun' => $s($h['retention']['lastRun'] ?? null, 30), 'lastRunRows' => isset($h['retention']['lastRunRows']) ? (int)$h['retention']['lastRunRows'] : null,
                        'nextRun' => $s($h['retention']['nextRun'] ?? null, 30), 'error' => $s($h['retention']['error'] ?? null, 200)],
        'ingest' => ['ok' => $b($h['ingest']['ok'] ?? null), 'stalled' => $stalled, 'thisAgentStalled' => (bool)array_filter($stalled, fn($x) => $x['agentId'] === $agentId)],
        'static' => is_array($h['static'] ?? null) ? ['gameClient' => $s($h['static']['gameClient'] ?? null, 40), 'generatedAt' => $s($h['static']['generatedAt'] ?? null, 40), 'generatorVersion' => isset($h['static']['generatorVersion']) ? (int)$h['static']['generatorVersion'] : null] : null,
    ]);
}
