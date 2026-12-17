<?php
declare(strict_types=1);

/*
 * Warhorn v2 Phase C (2026-12-01): "Manage accounts" of a bot server - the portal side of the agent commands account_create /
 * account_update / account_remove / game_account_bind / game_account_unbind (ROK-BOT warhorn/CONTRACT.md "Phase C: account management").
 *
 *   GET  /warhorn/<agent>/accounts                 the page (templates/warhorn_accounts.php + public/assets/wh-accounts.js)
 *   GET  /warhorn/<agent>/accounts/data            JSON: the server's configs (accounts) with emulator / ADB / bound game account / bot state,
 *                                                  the emulators it reports, the game accounts it knows, the latest account commands
 *   POST /warhorn/<agent>/accounts/cmd             JSON {op: create|update|remove|bind|unbind, ...} + X-CSRF-Token -> validates, queues the command
 *   GET  /warhorn/<agent>/accounts/result/<cmd>    the agent's answer to one account command (settles stale config rows when it is done)
 *
 * Rules: only the owner of the server or an administrator (warhorn_agent_or_404: everyone else gets 403 / 404). The commands are server-level
 * (emulator key 'server'); they are NOT in AGENT_USER_COMMANDS (that list is what the per-emulator /cmd route accepts). Validation mirrors
 * Warhorn's own account form (name, emulator type, host, port 1-65535, LDPlayer instance) - the agent validates again and refuses with plain
 * messages (bot running, name taken, ...), which are shown as they come. A finished remove / rename deletes the stale warhorn_configs row of the
 * old name (the hub only upserts configs; the agent never re-sends a removed one).
 */

const WH_ACCT_EMU = 'server';                 // emu_key of the server-level account commands
const WH_ACCT_NAME_MAX = 60;                  // Warhorn's account form maxlength
const WH_ACCT_COMMANDS = ['account_create', 'account_update', 'account_remove', 'game_account_bind', 'game_account_unbind'];
const WH_ACCT_OPS = ['create' => 'account_create', 'update' => 'account_update', 'remove' => 'account_remove', 'bind' => 'game_account_bind', 'unbind' => 'game_account_unbind'];
const WH_ACCT_DONE = ['account_create' => 'Account created.', 'account_update' => 'Account saved.', 'account_remove' => 'Account removed.',
                      'game_account_bind' => 'Game account bound.', 'game_account_unbind' => 'Game account unbound.'];

/** Routes /warhorn/<agent>/accounts[...]; true when handled (called first by warhorn_dispatch). */
function wh_acct_route(string $method, string $path): bool
{
    if (!preg_match('#^/warhorn/(\d+)/accounts(?:/(data|cmd)|/result/(\d+))?$#D', $path, $m)) return false;
    $aid = (int)$m[1];
    if ($method === 'GET' && !isset($m[2]) && !isset($m[3])) page_warhorn_accounts($aid);
    elseif ($method === 'GET' && ($m[2] ?? '') === 'data') wh_acct_data_out($aid);
    elseif ($method === 'POST' && ($m[2] ?? '') === 'cmd') do_warhorn_account_cmd($aid);
    elseif ($method === 'GET' && isset($m[3])) wh_acct_result_out($aid, (int)$m[3]);
    else not_found();
    return true;
}

/** The agent for the JSON routes: only its owner or an administrator (JSON 401 / 403 / 404, never the HTML error pages of warhorn_agent_or_404). */
function wh_acct_agent(int $id): array
{
    $u = current_user();
    if (!$u) wh_acct_fail(401, 'Your session expired - sign in again.');
    $a = row('SELECT a.*, u.display_name AS owner_name FROM agents a JOIN users u ON u.id = a.user_id WHERE a.id = ?', [$id]);
    if (!$a) wh_acct_fail(404, 'That server does not exist.');
    if ((int)$a['user_id'] !== (int)$u['id'] && !is_admin($u)) wh_acct_fail(403, 'That server belongs to someone else.');
    return $a;
}

function wh_acct_fail(int $code, string $msg, array $extra = []): never
{
    header('Cache-Control: no-store');
    json_out(['ok' => false, 'message' => $msg] + $extra, $code);
}

/** "LDPlayer 1" for leidian1, else the emulator type. */
function wh_acct_emu_label(string $type, ?string $vm): string
{
    if ($type === 'ldplayer') return $vm !== null && preg_match('/^leidian(\d+)$/i', $vm, $m) ? 'LDPlayer ' . $m[1] : ($vm ? 'LDPlayer (' . $vm . ')' : 'LDPlayer');
    return $type === 'bluestacks' ? 'BlueStacks' : ($type !== '' ? $type : 'Emulator');
}

/**
 * Drops the warhorn_configs rows that finished account_remove / rename commands left behind (the hub only upserts). A row that was uploaded
 * AFTER the command finished (the name was created again) stays.
 */
function wh_acct_reconcile(int $agentId): void
{
    foreach (rows("SELECT id, cmd, args_json, done_at FROM agent_commands WHERE agent_id = ? AND emu_key = ? AND state = 'done' AND cmd IN ('account_remove', 'account_update')
                   AND done_at > UTC_TIMESTAMP() - INTERVAL 2 DAY ORDER BY id", [$agentId, WH_ACCT_EMU]) as $c) {
        $a = json_decode((string)$c['args_json'], true);
        $res = json_decode((string)(val('SELECT result_json FROM agent_commands WHERE id = ?', [$c['id']]) ?? ''), true);
        if (!is_array($a) || empty($res['ok'])) continue;
        $name = is_string($a['name'] ?? null) ? $a['name'] : '';
        if ($name === '') continue;
        if ($c['cmd'] === 'account_update' && !(is_string($a['newName'] ?? null) && $a['newName'] !== '' && $a['newName'] !== $name)) continue;
        q('DELETE FROM warhorn_configs WHERE agent_id = ? AND name = ? AND updated_at <= ?', [$agentId, $name, $c['done_at']]);
    }
}

/** Game accounts the server knows: the data service's list for this server (when it answers) + every config's detected list; provisional keys never. */
function wh_acct_game_accounts(int $agentId, array $cfgs): array
{
    $byKey = [];
    $add = function ($key, $label, $chars) use (&$byKey) {
        if (!is_string($key) || !preg_match('/^ga-[0-9a-f]{12}$/', $key)) return;
        $label = agent_str($label, 80) ?? 'Game account';
        $names = [];
        foreach (is_array($chars) ? array_slice($chars, 0, 12) : [] as $c) {
            $n = is_array($c) ? ($c['name'] ?? null) : $c;
            if (($n = agent_str($n, 40)) !== null) $names[] = $n;
        }
        if (!isset($byKey[$key])) $byKey[$key] = ['key' => $key, 'label' => $label, 'characters' => $names, 'boundTo' => null];
        elseif (!$byKey[$key]['characters'] && $names) $byKey[$key]['characters'] = $names;
    };
    foreach ($cfgs as $c) {
        $d = $c['detected_json'] ? json_decode((string)$c['detected_json'], true) : null;
        if (!is_array($d)) continue;
        if (isset($d['game_account'])) $add($d['game_account'], $d['game_account_label'] ?? null, $d['characters'] ?? null);
        foreach (is_array($d['game_accounts'] ?? null) ? array_slice($d['game_accounts'], 0, 30) : [] as $g) {
            if (is_array($g)) $add($g['key'] ?? null, $g['label'] ?? null, $g['characters'] ?? null);
        }
    }
    $r = wh_data_get('/api/game-accounts?agents=' . $agentId);
    $j = $r && $r[0] === 200 ? json_decode($r[1], true) : null;
    foreach (is_array($j) && array_is_list($j) ? array_slice($j, 0, 60) : [] as $g) {
        if (is_array($g)) $add($g['key'] ?? null, $g['label'] ?? null, $g['characters'] ?? null);
    }
    foreach ($cfgs as $c) {   // what is bound is bound, known or not
        if (is_string($c['game_account'] ?? null) && $c['game_account'] !== '') {
            $add($c['game_account'], null, null);
            if (isset($byKey[$c['game_account']])) $byKey[$c['game_account']]['boundTo'] = $c['name'];
        }
    }
    return array_values($byKey);
}

/** Everything the page shows, as one array (JSON-safe). */
function wh_acct_data(array $agent): array
{
    $aid = (int)$agent['id'];
    wh_acct_reconcile($aid);
    $tiles = warhorn_tiles(null, $aid);
    $cfgs = rows('SELECT name, game_account, account_json, version, updated_at, detected_json FROM warhorn_configs WHERE agent_id = ? ORDER BY name', [$aid]);
    $games = wh_acct_game_accounts($aid, $cfgs);
    $gameLabel = [];
    foreach ($games as $g) $gameLabel[$g['key']] = $g['label'];

    $onConfig = [];      // config name -> its tile (the emulator that reports it)
    $emus = [];
    foreach ($tiles as $t) {
        $emus[] = ['key' => (string)$t['emu_key'], 'name' => (string)($t['emu']['name'] ?? $t['emu_key']), 'config' => $t['bot']['config'] ?? null];
        if (is_string($t['bot']['config'] ?? null)) $onConfig[$t['bot']['config']] = $t;
    }
    $out = [];
    foreach ($cfgs as $c) {
        $acc = json_decode((string)$c['account_json'], true);
        $acc = is_array($acc) ? $acc : [];
        $type = is_string($acc['emulator_type'] ?? null) ? strtolower($acc['emulator_type']) : 'ldplayer';
        $vm = is_string($acc['vm'] ?? null) && $acc['vm'] !== '' ? $acc['vm'] : null;
        $t = $onConfig[$c['name']] ?? null;
        $bot = $t['bot'] ?? null;
        $key = is_string($c['game_account']) && $c['game_account'] !== '' ? $c['game_account'] : null;
        $out[] = [
            'name' => $c['name'], 'emulatorType' => $type, 'vm' => $vm, 'adbHost' => agent_str($acc['adb_host'] ?? null, 100) ?? '127.0.0.1',
            'adbPort' => agent_int($acc['adb_port'] ?? null, 1, 65535) ?? 0, 'emulatorLabel' => wh_acct_emu_label($type, $vm),
            'gameAccount' => $key === null ? null : ['key' => $key, 'label' => $gameLabel[$key] ?? 'Game account'],
            'state' => $bot ? (string)($bot['state'] ?? '') : null, 'busy' => $bot !== null && warhorn_busy($bot),
            'tile' => $t ? (string)$t['emu_key'] : null, 'updatedAt' => wh_ts($c['updated_at']),
        ];
    }
    $cmds = [];
    foreach (rows("SELECT id, cmd, state, result_json, args_json, created_at FROM agent_commands WHERE agent_id = ? AND emu_key = ? ORDER BY id DESC LIMIT 8", [$aid, WH_ACCT_EMU]) as $c) {
        $a = json_decode((string)$c['args_json'], true);
        $cmds[] = ['id' => (int)$c['id']] + wh_acct_result_view((string)$c['cmd'], (string)$c['state'], $c['result_json']) + ['name' => is_array($a) && is_string($a['name'] ?? null) ? $a['name'] : null];
    }
    $seen = wh_ts($agent['last_seen']);
    return [
        'server' => $agent['name'], 'online' => $seen !== null && $seen > time() - AGENT_OFFLINE_AFTER,
        'accounts' => $out, 'emulators' => $emus, 'gameAccounts' => $games, 'commands' => $cmds,
    ];
}

/** {state: pending|done|failed, ok, message} of one account command, in plain words. */
function wh_acct_result_view(string $cmd, string $state, ?string $resultJson): array
{
    if ($state === 'queued' || $state === 'sent') return ['state' => 'pending', 'ok' => null, 'message' => $state === 'queued' ? 'Waiting for the server...' : 'The server is working on it...'];
    if ($state === 'expired') return ['state' => 'failed', 'ok' => false, 'message' => 'The server did not pick this up in time - check that it is online and try again.'];
    $r = json_decode((string)$resultJson, true);
    $r = is_array($r) ? $r : [];
    if (!empty($r['ok'])) return ['state' => 'done', 'ok' => true, 'message' => WH_ACCT_DONE[$cmd] ?? 'Done.'];
    $m = is_string($r['message'] ?? null) ? trim($r['message']) : '';
    $m = $m === '' ? 'The server could not do that.' : mb_strtoupper(mb_substr($m, 0, 1)) . mb_substr($m, 1);
    $m = mb_substr($m, 0, 240);
    if (!preg_match('/[.!?]$/u', $m)) $m .= '.';
    $status = (int)($r['data']['status'] ?? 0);
    return ['state' => 'failed', 'ok' => false, 'message' => $m, 'status' => $status ?: null];
}

function wh_acct_data_out(int $agentId): never
{
    $agent = wh_acct_agent($agentId);
    warhorn_watch([$agentId]);
    if (session_status() === PHP_SESSION_ACTIVE) session_write_close();
    header('Cache-Control: no-store');
    json_out(wh_acct_data($agent));
}

function page_warhorn_accounts(int $agentId): void
{
    $u = require_login();
    $agent = warhorn_agent_or_404($agentId);
    warhorn_watch([$agentId]);
    render('warhorn_accounts', ['title' => 'Manage accounts · ' . $agent['name'], 'agent' => $agent, 'assisting' => (int)$agent['user_id'] !== (int)$u['id'],
                                'boot' => wh_acct_data($agent) + ['base' => "/warhorn/$agentId/accounts"]]);
}

/** A config name as typed: trimmed, 1-60 characters, no control characters, not a name the server uses itself. Null + message when invalid. */
function wh_acct_name(mixed $v, string $what = 'Name'): array
{
    if (!is_string($v)) return [null, "$what is required."];
    $n = trim($v);
    if ($n === '') return [null, "$what is required."];
    if (!mb_check_encoding($n, 'UTF-8') || preg_match('/[\x00-\x1F\x7F]/', $n)) return [null, "$what contains characters that are not allowed."];
    if (mb_strlen($n) > WH_ACCT_NAME_MAX) return [null, "$what is too long (" . WH_ACCT_NAME_MAX . ' characters at most).'];
    if ($n === '*' || strtolower($n) === 'warhorn') return [null, 'That name is reserved.'];
    return [$n, null];
}

/**
 * The names of this server's warhorn_configs rows that the DATABASE considers equal to $name: the comparison runs in SQL, so it uses the column's
 * collation (utf8mb4_unicode_ci = case and accent insensitive). Two names that differ only by case / accents are ONE portal row (the hub upserts
 * by name), so a create / rename onto such a name would overwrite or break the other account's row.
 */
function wh_acct_collisions(int $agentId, string $name): array
{
    return array_map(static fn($r) => (string)$r['name'], rows('SELECT name FROM warhorn_configs WHERE agent_id = ? AND name = ?', [$agentId, $name]));
}

/** POST /warhorn/<agent>/accounts/cmd: {op, name, newName?, emulatorType?, adbHost?, adbPort?, vm?, key?}. */
function do_warhorn_account_cmd(int $agentId): never
{
    $agent = wh_acct_agent($agentId);
    $u = current_user();
    $raw = file_get_contents('php://input', false, null, 0, 4097);
    $in = is_string($raw) && strlen($raw) <= 4096 ? json_decode($raw, true) : null;
    if (!is_array($in) || array_is_list($in)) wh_acct_fail(400, 'Something went wrong with that request - reload the page and try again.');
    $op = is_string($in['op'] ?? null) ? $in['op'] : '';
    if (!isset(WH_ACCT_OPS[$op])) wh_acct_fail(400, 'Unknown action.');
    $cmd = WH_ACCT_OPS[$op];
    // account changes are rare: per member and per server at most 60 an hour
    if ((int)val("SELECT COUNT(*) FROM agent_commands WHERE emu_key = ? AND created_by = ? AND created_at > UTC_TIMESTAMP() - INTERVAL 1 HOUR", [WH_ACCT_EMU, $u['id']]) >= 60
        || (int)val("SELECT COUNT(*) FROM agent_commands WHERE emu_key = ? AND agent_id = ? AND created_at > UTC_TIMESTAMP() - INTERVAL 1 HOUR", [WH_ACCT_EMU, $agentId]) >= 60) {
        wh_acct_fail(429, 'Too many account changes in the last hour - wait a while.');
    }
    $d = wh_acct_data($agent);
    $byName = [];
    foreach ($d['accounts'] as $a) $byName[mb_strtolower($a['name'])] = $a;
    $existing = function (mixed $v) use ($byName): array {   // the account a command is about, canonical spelling
        if (!is_string($v) || ($a = $byName[mb_strtolower(trim($v))] ?? null) === null) wh_acct_fail(404, 'That account is not on this server (any more) - reload the page.');
        return $a;
    };
    $conn = function (bool $create) use ($in): array {   // the connection fields, validated like Warhorn's account form
        $a = [];
        if (array_key_exists('emulatorType', $in) && $in['emulatorType'] !== null) {
            $e = is_string($in['emulatorType']) ? strtolower(trim($in['emulatorType'])) : '';
            if (!in_array($e, ['ldplayer', 'bluestacks'], true)) wh_acct_fail(400, 'Pick LDPlayer or BlueStacks.');
            $a['emulatorType'] = $e;
        } elseif ($create) $a['emulatorType'] = 'ldplayer';
        if (array_key_exists('adbHost', $in) && $in['adbHost'] !== null && $in['adbHost'] !== '') {
            $h = is_string($in['adbHost']) ? trim($in['adbHost']) : '';
            if ($h !== '' && (strlen($h) > 100 || !preg_match('/^[A-Za-z0-9._:\-]+$/', $h))) wh_acct_fail(400, 'That host does not look right (use an IP address or a name).');
            if ($h !== '') $a['adbHost'] = $h;
        }
        if (array_key_exists('adbPort', $in) && $in['adbPort'] !== null && $in['adbPort'] !== '') {
            $p = $in['adbPort'];
            $p = is_int($p) ? $p : (is_string($p) && preg_match('/^\d{1,5}$/', trim($p)) ? (int)trim($p) : 0);
            if ($p < 1 || $p > 65535) wh_acct_fail(400, 'The ADB port must be between 1 and 65535.');
            $a['adbPort'] = $p;
        } elseif ($create) wh_acct_fail(400, 'The ADB port must be between 1 and 65535.');
        if (array_key_exists('vm', $in) && $in['vm'] !== null && $in['vm'] !== '') {
            $v = is_string($in['vm']) ? trim($in['vm']) : '';
            if (strlen($v) > 40 || !preg_match('/^[A-Za-z0-9_\-]+$/', $v)) wh_acct_fail(400, 'That LDPlayer instance does not look right.');
            $a['vm'] = $v;
        }
        return $a;
    };

    $args = [];
    $label = '';
    switch ($op) {
        case 'create':
            [$name, $err] = wh_acct_name($in['name'] ?? null);
            if ($err !== null) wh_acct_fail(400, $err);
            if (isset($byName[mb_strtolower($name)])) wh_acct_fail(409, 'An account named "' . $byName[mb_strtolower($name)]['name'] . '" already exists on this server.');
            if (($same = wh_acct_collisions($agentId, $name)) !== []) wh_acct_fail(409, 'An account named "' . $same[0] . '" already exists on this server (names that differ only by capitals or accents count as the same).');
            $args = ['name' => $name] + $conn(true);
            $label = $name;
            break;
        case 'update':
            $cur = $existing($in['name'] ?? null);
            $args = ['name' => $cur['name']];
            if (array_key_exists('newName', $in) && $in['newName'] !== null && trim((string)$in['newName']) !== '' && trim((string)$in['newName']) !== $cur['name']) {
                [$nn, $err] = wh_acct_name($in['newName'], 'The new name');
                if ($err !== null) wh_acct_fail(400, $err);
                if (($o = $byName[mb_strtolower($nn)] ?? null) !== null && $o['name'] !== $cur['name']) wh_acct_fail(409, 'An account named "' . $o['name'] . '" already exists on this server.');
                if ($nn !== $cur['name']) {
                    foreach (wh_acct_collisions($agentId, $nn) as $same) {
                        if ($same === $cur['name']) wh_acct_fail(409, 'That only changes capitals or accents of the current name - choose a different name.');
                        wh_acct_fail(409, 'An account named "' . $same . '" already exists on this server (names that differ only by capitals or accents count as the same).');
                    }
                    $args['newName'] = $nn;
                }
            }
            $args += $conn(false);
            if (count($args) === 1) wh_acct_fail(400, 'Nothing was changed.');
            if ($cur['busy']) wh_acct_fail(409, 'Stop this account\'s bot first - it can only be edited while it is stopped.');
            $label = $cur['name'];
            break;
        case 'remove':
            $cur = $existing($in['name'] ?? null);
            if (count($d['accounts']) <= 1) wh_acct_fail(409, 'This is the only account on the server, so it cannot be removed.');
            if ($cur['busy']) wh_acct_fail(409, 'Stop this account\'s bot first - it can only be removed while it is stopped.');
            $args = ['name' => $cur['name']];
            $label = $cur['name'];
            break;
        case 'bind':
            $cur = $existing($in['name'] ?? null);
            $key = is_string($in['key'] ?? null) ? trim($in['key']) : '';
            $known = null;
            foreach ($d['gameAccounts'] as $g) if ($g['key'] === $key) $known = $g;
            if ($known === null) wh_acct_fail(400, 'Pick one of the game accounts this server has seen.');
            if ($known['boundTo'] !== null && $known['boundTo'] !== $cur['name']) wh_acct_fail(409, 'That game account is already bound to "' . $known['boundTo'] . '".');
            if ($cur['busy']) wh_acct_fail(409, 'Stop this account\'s bot first - the game account can only be changed while it is stopped.');
            $args = ['name' => $cur['name'], 'key' => $key];
            $label = $cur['name'];
            break;
        case 'unbind':
            $cur = $existing($in['name'] ?? null);
            if ($cur['busy']) wh_acct_fail(409, 'Stop this account\'s bot first - the game account can only be changed while it is stopped.');
            $args = ['name' => $cur['name']];
            $label = $cur['name'];
            break;
    }
    [$id, $err] = warhorn_queue($agent, WH_ACCT_EMU, $cmd, (int)$u['id'], $args, false);
    if ($err !== null) wh_acct_fail(409, $err);
    warhorn_watch([$agentId]);
    header('Cache-Control: no-store');
    json_out(['ok' => true, 'id' => $id, 'op' => $op, 'name' => $label]);
}

/** GET /warhorn/<agent>/accounts/result/<cmd>. */
function wh_acct_result_out(int $agentId, int $cmdId): never
{
    wh_acct_agent($agentId);
    $c = row("SELECT id, cmd, state, result_json FROM agent_commands WHERE id = ? AND agent_id = ? AND emu_key = ?", [$cmdId, $agentId, WH_ACCT_EMU]);
    if (!$c || !in_array($c['cmd'], WH_ACCT_COMMANDS, true)) wh_acct_fail(404, 'Unknown command.');
    wh_acct_reconcile($agentId);
    header('Cache-Control: no-store');
    json_out(['id' => (int)$c['id'], 'cmd' => $c['cmd']] + wh_acct_result_view((string)$c['cmd'], (string)$c['state'], $c['result_json']));
}
