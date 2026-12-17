<?php
declare(strict_types=1);

/*
 * POST /api/agent/v1/pair-login (2026-12-01): a bot server signs in with the member's portal username + password instead of a
 * pairing code. JSON over HTTPS, no session, no CSRF cookie. Same credential check and throttling as the web login
 * (auth_check_credentials in routes.php: 10 failures per IP per 15 minutes, disabled users count as "wrong").
 *
 * Body {username, password, serverName, machineId, pc?:{host, os, version}} -> {agentId, token, name, username, pollSeconds, serverTime}.
 * machineId = a random id the server generated once per install. The member already has an agent with that id -> its token is rotated
 * (the old one stops working), no duplicate server; else a new agent row is created (limit AGENT_MAX_PER_USER). Only the token hash is
 * stored. The password is never logged: the handler swallows stack traces (they can carry call arguments) and logs the message only.
 */

const AGENT_MACHINE_RE = '/^[A-Za-z0-9_-]{16,64}$/';

function agent_v1_pair_login(): never
{
    try {
        agent_pair_login_run();
    } catch (Throwable $e) {
        // never error_log($e): its trace may contain the password argument
        error_log('[rokbot agent pair-login] ' . get_class($e) . ': ' . $e->getMessage());
        api_error(500, 'server_error', 'The portal could not sign this server in. Try again later.');
    }
}

function agent_pair_login_run(): never
{
    $data = agent_json_body();
    $username = is_string($data['username'] ?? null) ? trim($data['username']) : '';
    $password = is_string($data['password'] ?? null) ? $data['password'] : '';
    $machine = is_string($data['machineId'] ?? null) ? $data['machineId'] : '';
    $pc = is_array($data['pc'] ?? null) ? agent_clean_pc($data['pc']) : [];
    $name = agent_str($data['serverName'] ?? null, 100) ?? ($pc['host'] ?? 'Server');
    if ($username === '' || mb_strlen($username) > 64 || $password === '' || strlen($password) > 1024) {
        api_error(400, 'bad_request', 'Send username and password.');
    }
    if (!preg_match(AGENT_MACHINE_RE, $machine)) api_error(400, 'bad_request', 'Send a machineId (16-64 letters, digits, - or _).');

    $r = auth_check_credentials($_SERVER['REMOTE_ADDR'] ?? '?', $username, $password);
    unset($password, $data['password']);
    if ($r['throttled']) {
        header('Retry-After: 900');
        api_error(429, 'rate_limited', 'Too many failed attempts. Wait 15 minutes and try again.');
    }
    $u = $r['user'];
    if (!$u) api_error(401, 'bad_credentials', 'Wrong username or password.');

    $token = agent_token_generate();
    $hash = api_token_hash($token);
    $pcJson = json_encode($pc, AGENT_JSON_FLAGS);
    $existing = row('SELECT id, name FROM agents WHERE user_id = ? AND machine_id = ? ORDER BY id LIMIT 1', [$u['id'], $machine]);
    if ($existing) {
        q('UPDATE agents SET token_hash = ?, version = ?, pc_json = ? WHERE id = ?', [$hash, $pc['version'] ?? null, $pcJson, $existing['id']]);
        $agentId = (int)$existing['id'];
        $name = (string)$existing['name'];
        $how = 're-linked';
    } else {
        if ((int)val('SELECT COUNT(*) FROM agents WHERE user_id = ?', [$u['id']]) >= AGENT_MAX_PER_USER) {
            api_error(409, 'too_many_pcs', 'This member already has ' . AGENT_MAX_PER_USER . ' servers. Remove one on the Account page first.');
        }
        q('INSERT INTO agents (user_id, name, token_hash, machine_id, version, pc_json, created_at) VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())',
          [$u['id'], $name, $hash, $machine, $pc['version'] ?? null, $pcJson]);
        $agentId = (int)db()->lastInsertId();
        $how = 'linked';
    }
    bot_log(null, 'info', "Bot server $name $how by sign-in (member {$u['username']}, agent $agentId)");
    api_out(['agentId' => $agentId, 'token' => $token, 'name' => $name, 'username' => (string)$u['username'], 'pollSeconds' => AGENT_POLL_IDLE, 'serverTime' => api_time(now_utc())]);
}
