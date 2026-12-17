<?php
declare(strict_types=1);

function dispatch(string $method, string $path): void
{
    $routes = [
        ['GET',  '#^/login$#',                     'page_login'],
        ['POST', '#^/login$#',                     'do_login'],
        ['POST', '#^/logout$#',                    'do_logout'],
        ['POST', '#^/tz$#',                        'do_timezone'],
        ['GET',  '#^/api/status$#',                'api_status'],

        ['GET',  '#^/$#',                          'page_dashboard'],
        ['GET',  '#^/bots/new$#',                  'page_bot_form'],
        ['GET',  '#^/bots/(\d+)$#',                'page_bot'],
        ['GET',  '#^/bots/(\d+)/edit$#',           'page_bot_form'],
        ['POST', '#^/bots/save$#',                 'do_bot_save'],
        ['POST', '#^/bots/(\d+)/delete$#',         'do_bot_delete'],
        ['POST', '#^/bots/(\d+)/run$#',            'do_bot_run'],
        ['POST', '#^/bots/(\d+)/pause$#',          'do_bot_pause'],
        ['POST', '#^/bots/(\d+)/attach$#',         'do_bot_attach'],
        ['POST', '#^/bots/(\d+)/detach$#',         'do_bot_detach'],
        ['POST', '#^/bots/(\d+)/timing$#',         'do_bot_timing'],

        ['GET',  '#^/schedules$#',                 'page_schedules'],
        ['GET',  '#^/schedules/new$#',             'page_schedule_new'],
        ['GET',  '#^/schedules/(\d+)$#',           'page_schedule'],
        ['POST', '#^/schedules/save$#',            'do_schedule_save'],
        ['POST', '#^/schedules/(\d+)/delete$#',    'do_schedule_delete'],
        ['POST', '#^/schedules/(\d+)/entries$#',   'do_entry_add'],
        ['POST', '#^/schedules/(\d+)/generate$#',  'do_schedule_generate'],
        ['POST', '#^/entries/(\d+)/delete$#',      'do_entry_delete'],
        ['POST', '#^/entries/(\d+)/toggle$#',      'do_entry_toggle'],

        ['GET',  '#^/admin/bots$#',                'page_admin_bots'],
        ['GET',  '#^/admin/members$#',             'page_admin_members'],
        ['POST', '#^/admin/members/save$#',        'do_member_save'],
        ['POST', '#^/admin/members/(\d+)/delete$#','do_member_delete'],

        ['GET',  '#^/activity$#',                  'page_activity'],
        ['GET',  '#^/account$#',                   'page_account'],
        ['POST', '#^/account/password$#',          'do_account_password'],
        ['POST', '#^/account/tokens$#',            'do_token_create'],
        ['POST', '#^/account/tokens/(\d+)/revoke$#','do_token_revoke'],
        ['POST', '#^/account/(?:servers|pcs)$#',         'do_agent_pair_create'],
        ['POST', '#^/account/(?:servers|pcs)/(\d+)/remove$#', 'do_agent_remove'],
        ['POST', '#^/account/servers/(\d+)/rename$#',  'do_agent_rename'],
    ];
    if ($path === '/stats' || str_starts_with($path, '/wh/')) { wh_data_dispatch($method, $path); return; }   // Statistics page + data proxy: src/warhorn_data.php
    if ($path === '/map') { wh_data_dispatch($method, $path); return; }   // Map page (Phase C 2b): src/warhorn_map.php
    if (str_starts_with($path, '/warhorn/')) { warhorn_dispatch($method, $path); return; }   // string emulator key: src/warhorn.php
    foreach ($routes as [$m, $re, $fn]) {
        if ($m === $method && preg_match($re, $path, $mm)) {
            $fn(...array_map('intval', array_slice($mm, 1)));
            return;
        }
    }
    not_found();
}

// ================================================================ auth

function page_login(): void
{
    if (current_user()) redirect('/');
    render('login', ['title' => 'Sign in']);
}

/** The throttling key of a client address: IPv4 as is, IPv6 grouped by its /64 (one household / host owns a whole /64). */
function auth_ip_key(string $ip): string
{
    if (!str_contains($ip, ':')) return mb_substr($ip, 0, 64);
    $bin = @inet_pton($ip);
    if ($bin === false || strlen($bin) !== 16) return mb_substr($ip, 0, 64);
    return inet_ntop(substr($bin, 0, 8) . str_repeat("\0", 8)) . '/64';
}

/** A valid bcrypt hash of a random string nobody knows: verified when the user does not exist so both paths cost the same (no timing enumeration). */
const AUTH_DUMMY_HASH = '$2y$12$TsJLWt6q4tf4juvez8S1L.7P3QF/1JPEIk0IhfPrNwjV9z.eaWAZS';
const AUTH_IP_LIMIT = 10, AUTH_USER_LIMIT = 30;   // failures: per IP (/64) per 15 minutes; per username (any IP) per hour
const AUTH_OK_PREFIX = 'ok:';                     // login_attempts marker row = "this IP signed in as this user recently" (30 days)

/**
 * The web login's credential check + throttling, shared with POST /api/agent/v1/pair-login (one set of rules).
 * ['throttled' => true] after AUTH_IP_LIMIT failed attempts from the IP (/64 for IPv6) in 15 minutes, or AUTH_USER_LIMIT failures for ONE username
 * in an hour (any IP; an IP that signed in as that user within 30 days is exempt, so the owner is never locked out by someone guessing);
 * ['user' => row] on success; else ['user' => null]. No session, no flash: the caller decides.
 * The attempt is recorded BEFORE it is counted (a parallel burst cannot slip past the limit); a throttled attempt removes its own row; a success
 * clears only THIS IP's failures for THIS username (never other usernames' rows, never the 'agent-pair' code-guess rows) and leaves a marker.
 */
function auth_check_credentials(string $ip, string $username, #[\SensitiveParameter] string $password): array
{
    $ipk = auth_ip_key($ip);
    $username = mb_substr(mb_strtolower($username), 0, 64);
    q('INSERT INTO login_attempts (ip, username, ts) VALUES (?, ?, UTC_TIMESTAMP())', [$ipk, $username]);
    $mine = (int)db()->lastInsertId();
    $byIp = (int)val("SELECT COUNT(*) FROM login_attempts WHERE ip = ? AND username <> 'agent-pair' AND username NOT LIKE 'ok:%' AND ts > UTC_TIMESTAMP() - INTERVAL 15 MINUTE", [$ipk]);
    $throttled = $byIp > AUTH_IP_LIMIT;
    if (!$throttled) {
        $byUser = (int)val('SELECT COUNT(*) FROM login_attempts WHERE username = ? AND ts > UTC_TIMESTAMP() - INTERVAL 1 HOUR', [$username]);
        if ($byUser > AUTH_USER_LIMIT) {
            $known = (int)val('SELECT COUNT(*) FROM login_attempts WHERE ip = ? AND username = ? AND ts > UTC_TIMESTAMP() - INTERVAL 30 DAY', [$ipk, AUTH_OK_PREFIX . mb_substr($username, 0, 60)]);
            $throttled = $known === 0;
        }
    }
    if ($throttled) {
        q('DELETE FROM login_attempts WHERE id = ?', [$mine]);
        return ['throttled' => true, 'user' => null];
    }
    $u = row('SELECT * FROM users WHERE username = ? AND active = 1', [$username]);
    $ok = password_verify($password, $u ? $u['password_hash'] : AUTH_DUMMY_HASH);
    if (!$u || !$ok) return ['throttled' => false, 'user' => null];   // the attempt row stays = the recorded failure
    $marker = AUTH_OK_PREFIX . mb_substr($username, 0, 60);
    q('DELETE FROM login_attempts WHERE ip = ? AND (username = ? OR username = ?)', [$ipk, $username, $marker]);
    q('INSERT INTO login_attempts (ip, username, ts) VALUES (?, ?, UTC_TIMESTAMP())', [$ipk, $marker]);
    q('DELETE FROM login_attempts WHERE ts < UTC_TIMESTAMP() - INTERVAL 30 DAY');   // nothing older than the marker window is ever read
    return ['throttled' => false, 'user' => $u];
}

function do_login(): void
{
    $ip = $_SERVER['REMOTE_ADDR'] ?? '?';
    $r = auth_check_credentials($ip, post('username'), post('password'));
    if ($r['throttled']) {
        flash('error', 'Too many failed attempts. Wait 15 minutes and try again.');
        redirect('/login');
    }
    $u = $r['user'];
    if (!$u) {
        flash('error', 'Wrong username or password.');
        redirect('/login');
    }
    session_regenerate_id(true);
    $_SESSION['uid'] = (int)$u['id'];
    q('UPDATE users SET last_login_at = UTC_TIMESTAMP() WHERE id = ?', [$u['id']]);
    redirect('/');
}

function do_logout(): void
{
    $_SESSION = [];
    session_destroy();
    redirect('/login');
}

/** The browser reports its zone on every page; stored so the site knows "where you are now". */
function do_timezone(): void
{
    $u = require_login();
    $tz = post('tz');
    if ($tz && $tz !== $u['timezone'] && in_array($tz, DateTimeZone::listIdentifiers(), true)) {
        q('UPDATE users SET timezone = ? WHERE id = ?', [$tz, $u['id']]);
    }
    json_out(['ok' => true]);
}

function api_status(): void
{
    $u = require_login();
    $ids = array_filter(array_map('intval', explode(',', (string)($_GET['bots'] ?? ''))));
    $out = ['worker' => worker_status(), 'bots' => []];
    if ($ids) {
        $in = implode(',', array_fill(0, count($ids), '?'));
        $seen = [];
        foreach (rows("SELECT id, user_id, service, state, state_message, state_at, live_json, live_at, viewed_at FROM bots WHERE id IN ($in)", $ids) as $b) {
            if (!can_manage_bot($b, $u)) continue;
            $busy = (int)val("SELECT COUNT(*) FROM jobs WHERE bot_id = ? AND status IN ('queued','running')", [$b['id']]);
            $out['bots'][$b['id']] = ['state' => $b['state'], 'message' => $b['state_message'], 'busy' => $busy > 0,
                                      'badge' => state_badge($b['state'], $b['state_message']),
                                      'troops' => troops_html($b)];
            if ($b['service'] === 'autorok' && (!$b['viewed_at'] || strtotime($b['viewed_at'] . ' UTC') < time() - 30)) $seen[] = (int)$b['id'];
        }
        // "Someone is looking at these": the worker only polls live troop counts for bots
        // viewed in the last few minutes. Written at most every 30 s per bot.
        if ($seen) q('UPDATE bots SET viewed_at = UTC_TIMESTAMP() WHERE id IN (' . implode(',', $seen) . ')');
    }
    json_out($out);
}

/**
 * The live troops line for a bot ("7/7 troops out · 5 gather · 2 on the way"), from the
 * worker's latest TabOverview read. Empty when there is no recent reading.
 */
function troops_html(array $b): string
{
    if (($b['service'] ?? '') !== 'autorok') return '';
    $live = !empty($b['live_json']) ? json_decode($b['live_json'], true) : null;
    $fresh = $b['live_at'] && strtotime($b['live_at'] . ' UTC') > time() - 15 * 60;
    if (!$live || !$fresh) {
        return '<span class="tr-wait"><span class="pulse"></span>Live troops appear while this page is open</span>';
    }
    $html = [];
    foreach ($live['tabs'] ?? [] as $t) {
        $apHtml = '';
        if (!empty($t['ap']['max'])) {
            $ap = $t['ap'];
            // Same estimate auto-rok.pro shows: the reading plus regeneration since, capped at max.
            $cur = (int)$ap['cur'];
            if (!empty($ap['at']) && $ap['perHour'] > 0)
                $cur = min((int)$ap['max'], (int)floor($cur + $ap['perHour'] * max(0, time() - (int)$ap['at']) / 3600));
            $apPct = min(100, (int)round(100 * $cur / max(1, $ap['max'])));
            $full = $cur >= $ap['max'];
            $title = $full ? 'Action points full' : ($ap['perHour'] > 0
                ? '+' . $ap['perHour'] . '/h · full in ' . duration_hm((int)ceil(($ap['max'] - $cur) / $ap['perHour'] * 3600))
                : 'Action points');
            $apHtml = '<span class="tr-ap' . ($full ? ' full' : '') . '" title="' . h($title) . '"><span class="ico bolt"></span>'
                    . '<b>' . number_format($cur) . '</b>/' . number_format($ap['max']) . ' AP'
                    . '<span class="ap-meter" style="--p:' . $apPct . '%"></span></span>';
        }
        if (!empty($t['off'])) { $html[] = '<span class="tr-off">No troop data — the game is not running</span>' . $apHtml; continue; }
        $used = (int)($t['used'] ?? $t['out'] ?? 0);
        $limit = (int)($t['limit'] ?? 0);
        $pct = $limit > 0 ? min(100, (int)round(100 * $used / $limit)) : 0;
        $parts = '';
        foreach ($t['parts'] ?? [] as $p) {
            $parts .= '<span class="tr-part k-' . h($p['kind']) . '"><i></i>' . (int)$p['n'] . ' ' . h($p['label']) . '</span>';
        }
        $html[] = '<span class="tr-head"><b>' . $used . ($limit ? '/' . $limit : '') . '</b> troops out</span>'
                . ($limit ? '<span class="tr-meter" style="--p:' . $pct . '%"></span>' : '')
                . $parts . $apHtml;
    }
    $age = time() - strtotime($b['live_at'] . ' UTC') + (int)($live['tabs'][0]['age'] ?? 0);
    $html[] = '<span class="tr-age" title="When auto-rok.pro last read the game">' . ($age < 60 ? 'live' : intdiv($age, 60) . ' min ago') . '</span>';
    return implode('', $html);
}

// ================================================================ bots

function bots_with_extras(array $bots): array
{
    foreach ($bots as &$b) {
        $b['schedules'] = rows("SELECT s.id, s.name, s.is_preset, s.kingdom, s.event_stop_before, s.event_start_after,
                                       bs.stop_before, bs.start_after,
                                       (SELECT COUNT(*) FROM schedule_entries e WHERE e.schedule_id = s.id AND e.action = 'event') AS events,
                                       (SELECT MIN(e.run_at_utc) FROM schedule_entries e WHERE e.schedule_id = s.id AND e.action = 'event'
                                          AND e.enabled = 1 AND e.run_at_utc > UTC_TIMESTAMP()) AS next_event
                                FROM bot_schedules bs JOIN schedules s ON s.id = bs.schedule_id
                                WHERE bs.bot_id = ? ORDER BY s.is_preset DESC, s.name", [$b['id']]);
        $b['upcoming'] = bot_upcoming((int)$b['id']);
        $b['busy'] = (int)val("SELECT COUNT(*) FROM jobs WHERE bot_id = ? AND status IN ('queued','running')", [$b['id']]) > 0;
        // The last thing that actually switched the bot: the hourly stats checks are noise here.
        $b['last_job'] = row("SELECT * FROM jobs WHERE bot_id = ? AND action IN ('start','stop') ORDER BY id DESC LIMIT 1", [$b['id']]);
        $b['stats'] = bot_stats($b);
    }
    return $bots;
}

/**
 * The card's view of the farming stats the worker stored (bots.stats_json): one set of
 * numbers for the login. A login holding several game tabs is summed, except active time,
 * which is averaged (summing it would read as more hours than a day has).
 */
function bot_stats(array $b): ?array
{
    if (empty($b['stats_json'])) return null;
    $raw = json_decode($b['stats_json'], true);
    $tabs = is_array($raw['tabs'] ?? null) ? $raw['tabs'] : [];
    if (!$tabs) return null;
    $s = ['at' => $b['stats_at'], 'tabs' => count($tabs), 'active' => 0, 'of' => 0, 'gems' => 0, 'bonus' => 0,
          'nodes' => 0, 'barbs' => 0, 'crystal' => 0, 'forts' => 0, 'rallies' => 0, 'hourly' => [], 'names' => []];
    foreach ($tabs as $t) {
        $d = $t['day'] ?? [];
        foreach (['active', 'of', 'gems', 'bonus', 'nodes', 'barbs', 'crystal', 'forts', 'rallies'] as $k) $s[$k] += (int)($d[$k] ?? 0);
        foreach ($t['gems'] ?? [] as [$ts, $n]) $s['hourly'][(int)$ts] = ($s['hourly'][(int)$ts] ?? 0) + (int)$n;
        $s['names'][] = trim(($t['tag'] ?? '') !== '' ? "[{$t['tag']}] {$t['name']}" : ($t['name'] ?? ''));
    }
    if ($s['tabs'] > 1) { $s['active'] = intdiv($s['active'], $s['tabs']); $s['of'] = intdiv($s['of'], $s['tabs']); }
    ksort($s['hourly']);
    $s['hourly'] = array_map(fn($ts, $n) => [$ts, $n], array_keys($s['hourly']), array_values($s['hourly']));
    return $s;
}

function page_dashboard(): void
{
    $u = require_login();
    $bots = bots_with_extras(rows('SELECT * FROM bots WHERE user_id = ? ORDER BY name', [$u['id']]));
    render('dashboard', ['title' => 'My bots', 'bots' => $bots, 'worker' => worker_status(),
                         'warhorn' => warhorn_tiles_for_page((int)$u['id'])]);
}

function page_bot(int $id): void
{
    $bot = bots_with_extras([bot_or_404($id)])[0];
    $u = current_user();
    // What this bot may follow: its owner's own schedules + every preset.
    $available = rows('SELECT * FROM schedules WHERE (is_preset = 1 OR owner_id = ?) AND id NOT IN (SELECT schedule_id FROM bot_schedules WHERE bot_id = ?) ORDER BY is_preset DESC, kingdom, name', [$bot['user_id'], $id]);
    $log = rows('SELECT * FROM bot_log WHERE bot_id = ? ORDER BY id DESC LIMIT 60', [$id]);
    $jobs = rows('SELECT j.*, u.display_name AS who FROM jobs j LEFT JOIN users u ON u.id = j.requested_by WHERE j.bot_id = ? ORDER BY j.id DESC LIMIT 15', [$id]);
    render('bot', ['title' => $bot['name'], 'bot' => $bot, 'available' => $available, 'log' => $log, 'jobs' => $jobs,
                   'assisting' => (int)$bot['user_id'] !== (int)$u['id']]);
}

function page_bot_form(int $id = 0): void
{
    $u = require_login();
    $bot = $id ? bot_or_404($id) : null;
    $owners = is_admin($u) ? rows('SELECT id, display_name, username FROM users WHERE active = 1 ORDER BY display_name') : [];
    render('bot_form', ['title' => $bot ? 'Edit bot' : 'Add bot', 'bot' => $bot, 'owners' => $owners,
                        'forUser' => (int)($_GET['for'] ?? 0)]);
}

function do_bot_save(): void
{
    $u = require_login();
    $id = post_int('id');
    $bot = $id ? bot_or_404($id) : null;
    $name = post('name');
    $service = post('service') === 'rokbots' ? 'rokbots' : 'autorok';
    $login = post('login');
    $password = $_POST['password'] ?? '';
    $language = $service === 'rokbots' ? (in_array(post('language'), ['EN', 'VI', 'TR', 'PT'], true) ? post('language') : 'EN') : '';

    // Owner: yourself, unless an admin is creating a bot for a member.
    $ownerId = $bot ? (int)$bot['user_id'] : (int)$u['id'];
    if (!$bot && is_admin($u) && post_int('owner_id') && row('SELECT id FROM users WHERE id = ?', [post_int('owner_id')])) {
        $ownerId = post_int('owner_id');
    }

    $back = $bot ? "/bots/$id/edit" : '/bots/new';
    if ($name === '' || $login === '') { flash('error', 'Name and login are required.'); redirect($back); }
    if (!$bot && $password === '') { flash('error', 'A password is required for a new bot.'); redirect($back); }

    if ($bot) {
        q('UPDATE bots SET name = ?, service = ?, login = ?, language = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?',
          [$name, $service, $login, $language, $id]);
        if ($password !== '') q('UPDATE bots SET password_enc = ? WHERE id = ?', [encrypt_secret($password), $id]);
        bot_log($id, 'info', "Settings changed by {$u['display_name']}.");
        flash('success', 'Bot saved.');
    } else {
        q('INSERT INTO bots (user_id, name, service, login, password_enc, language, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), UTC_TIMESTAMP())',
          [$ownerId, $name, $service, $login, encrypt_secret($password), $language]);
        $id = (int)db()->lastInsertId();
        bot_log($id, 'info', "Bot created by {$u['display_name']}.");
        flash('success', 'Bot added. Use "Check status" to test the login.');
    }
    redirect("/bots/$id");
}

function do_bot_delete(int $id): void
{
    $bot = bot_or_404($id);
    if ((int)val("SELECT COUNT(*) FROM jobs WHERE bot_id = ? AND status = 'running'", [$id])) {
        flash('error', 'That bot is busy right now — try again in a minute.');
        back();
    }
    q('DELETE FROM bots WHERE id = ?', [$id]);
    flash('success', "Bot \"{$bot['name']}\" deleted.");
    redirect((int)$bot['user_id'] === (int)current_user()['id'] ? '/' : '/admin/bots');
}

function do_bot_run(int $id): void
{
    $u = require_login();
    $bot = bot_or_404($id);
    $action = post('action');
    if (!in_array($action, ['start', 'stop', 'status'], true)) back();
    queue_job($id, $action, (int)$u['id']);
    $who = (int)$bot['user_id'] === (int)$u['id'] ? '' : " (by admin {$u['display_name']})";
    bot_log($id, 'info', ucfirst($action) . " requested$who.");
    flash('info', ucfirst($action) . " queued for {$bot['name']} — it runs within seconds.");
    back();
}

function do_bot_pause(int $id): void
{
    $bot = bot_or_404($id);
    $on = $bot['schedules_enabled'] ? 0 : 1;
    q('UPDATE bots SET schedules_enabled = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', [$on, $id]);
    bot_log($id, 'info', $on ? 'Schedules resumed.' : 'Schedules paused.');
    flash('success', $on ? 'Schedules resumed — the next slot will run.' : 'Schedules paused — nothing runs automatically until resumed.');
    back();
}

function do_bot_attach(int $id): void
{
    $bot = bot_or_404($id);
    $s = row('SELECT * FROM schedules WHERE id = ?', [post_int('schedule_id')]);
    if (!$s || !can_attach($bot, $s)) forbidden();
    q('INSERT IGNORE INTO bot_schedules (bot_id, schedule_id, attached_at) VALUES (?, ?, UTC_TIMESTAMP())', [$id, $s['id']]);
    bot_log($id, 'info', "Now following \"{$s['name']}\".");
    flash('success', "{$bot['name']} now follows \"{$s['name']}\". Slots already past are not run.");
    back();
}

function do_bot_detach(int $id): void
{
    $bot = bot_or_404($id);
    $sid = post_int('schedule_id');
    $name = (string)val('SELECT name FROM schedules WHERE id = ?', [$sid]);
    q('DELETE FROM bot_schedules WHERE bot_id = ? AND schedule_id = ?', [$id, $sid]);
    // A slot that fired but is still waiting belongs to a schedule the bot no longer follows.
    q("UPDATE jobs j JOIN schedule_entries e ON e.id = j.entry_id SET j.status = 'cancelled', j.message = 'schedule detached', j.finished_at = UTC_TIMESTAMP()
       WHERE j.bot_id = ? AND j.status = 'queued' AND e.schedule_id = ?", [$id, $sid]);
    bot_log($id, 'info', "Stopped following \"$name\".");
    flash('success', "{$bot['name']} no longer follows \"$name\".");
    back();
}

/**
 * A bot's own minutes around a preset's events: stop N minutes before each event, start
 * M minutes after it. Blank / "reset" = the preset's defaults. Moves attached_at, which the
 * worker treats as "nothing at or before this fires" — so changing the numbers never sets
 * off a slot that the new numbers put in the past.
 */
function do_bot_timing(int $id): void
{
    $bot = bot_or_404($id);
    $sid = post_int('schedule_id');
    $s = row('SELECT s.* FROM bot_schedules bs JOIN schedules s ON s.id = bs.schedule_id WHERE bs.bot_id = ? AND bs.schedule_id = ? AND s.is_preset = 1', [$id, $sid]);
    if (!$s) forbidden();

    if (post('reset') === '1') {
        $before = $after = null;
    } else {
        $before = post('stop_before') === '' ? null : post_int('stop_before');
        $after = post('start_after') === '' ? null : post_int('start_after');
        if (($before !== null && ($before < 0 || $before > 720)) || ($after !== null && ($after < 1 || $after > 1440))) {
            flash('error', 'Stop: 0–720 minutes before. Start: 1–1440 minutes after.');
            back();
        }
        // Same as the preset's default → store NULL, so a later change of the default applies.
        if ($before === (int)$s['event_stop_before']) $before = null;
        if ($after === (int)$s['event_start_after']) $after = null;
    }
    q('UPDATE bot_schedules SET stop_before = ?, start_after = ?, attached_at = UTC_TIMESTAMP() WHERE bot_id = ? AND schedule_id = ?',
      [$before, $after, $id, $sid]);
    $b = $before ?? (int)$s['event_stop_before'];
    $a = $after ?? (int)$s['event_start_after'];
    bot_log($id, 'info', "Timing for \"{$s['name']}\": stop {$b} min before, start {$a} min after each event"
                         . ($before === null && $after === null ? ' (preset default).' : '.'));
    flash('success', "Saved: stops " . minutes_label($b) . " before and starts " . minutes_label($a) . " after each event. Times already past are not run.");
    back();
}

// ================================================================ schedules

function page_schedules(): void
{
    $u = require_login();
    $mine = rows('SELECT s.*, (SELECT COUNT(*) FROM schedule_entries e WHERE e.schedule_id = s.id) AS entries,
                         (SELECT COUNT(*) FROM bot_schedules bs WHERE bs.schedule_id = s.id) AS followers
                  FROM schedules s WHERE s.is_preset = 0 AND s.owner_id = ? ORDER BY s.name', [$u['id']]);
    $presets = rows("SELECT s.*, (SELECT COUNT(*) FROM schedule_entries e WHERE e.schedule_id = s.id) AS entries,
                            (SELECT COUNT(*) FROM bot_schedules bs WHERE bs.schedule_id = s.id) AS followers,
                            (SELECT MIN(run_at_utc) FROM schedule_entries e WHERE e.schedule_id = s.id AND e.kind='once' AND e.run_at_utc > UTC_TIMESTAMP()) AS next_at,
                            (SELECT MAX(run_at_utc) FROM schedule_entries e WHERE e.schedule_id = s.id AND e.kind='once') AS last_at
                     FROM schedules s WHERE s.is_preset = 1 ORDER BY s.kingdom, s.name");
    $myBots = rows('SELECT id, name FROM bots WHERE user_id = ? ORDER BY name', [$u['id']]);
    render('schedules', ['title' => 'Schedules', 'mine' => $mine, 'presets' => $presets, 'myBots' => $myBots]);
}

function page_schedule_new(): void
{
    $u = require_login();
    $preset = !empty($_GET['preset']);
    if ($preset && !is_admin($u)) forbidden();
    render('schedule_new', ['title' => $preset ? 'New preset' : 'New schedule', 'preset' => $preset,
                            'forUser' => is_admin($u) ? (int)($_GET['for'] ?? 0) : 0]);
}

function page_schedule(int $id): void
{
    $s = schedule_or_404($id, false);
    $u = current_user();
    $entries = rows("SELECT * FROM schedule_entries WHERE schedule_id = ? ORDER BY kind = 'once', run_at_utc, time_utc, action", [$id]);
    $owner = $s['owner_id'] ? row('SELECT id, display_name FROM users WHERE id = ?', [$s['owner_id']]) : null;
    // Which bots follow it: everyone's for an admin, only your own for a member looking at a preset.
    $followers = is_admin($u)
        ? rows('SELECT b.id, b.name, u.display_name AS owner FROM bot_schedules bs JOIN bots b ON b.id = bs.bot_id JOIN users u ON u.id = b.user_id WHERE bs.schedule_id = ? ORDER BY u.display_name, b.name', [$id])
        : rows('SELECT b.id, b.name, ? AS owner FROM bot_schedules bs JOIN bots b ON b.id = bs.bot_id WHERE bs.schedule_id = ? AND b.user_id = ? ORDER BY b.name', [$u['display_name'], $id, $u['id']]);
    // Bots that may follow it from here: your own for a preset, the owner's for a personal one.
    $canAttachBots = rows('SELECT id, name FROM bots WHERE user_id = ? AND id NOT IN (SELECT bot_id FROM bot_schedules WHERE schedule_id = ?) ORDER BY name',
                          [$s['is_preset'] ? $u['id'] : $s['owner_id'], $id]);
    render('schedule', ['title' => $s['name'], 's' => $s, 'entries' => $entries, 'owner' => $owner, 'followers' => $followers,
                        'canEdit' => can_edit_schedule($s), 'attachBots' => $canAttachBots]);
}

function do_schedule_save(): void
{
    $u = require_login();
    $id = post_int('id');
    $name = post('name');
    $kingdom = preg_replace('/[^0-9A-Za-z#-]/', '', post('kingdom')) ?: null;
    $desc = post('description') ?: null;
    if ($name === '') { flash('error', 'Give the schedule a name.'); back(); }

    if ($id) {
        $s = schedule_or_404($id);
        q('UPDATE schedules SET name = ?, kingdom = ?, description = ?, updated_at = UTC_TIMESTAMP() WHERE id = ?', [$name, $kingdom, $desc, $id]);
        if ($s['is_preset'] && isset($_POST['event_stop_before'], $_POST['event_start_after'])) {
            $before = post_int('event_stop_before');
            $after = post_int('event_start_after');
            if ($before < 0 || $before > 720 || $after < 1 || $after > 1440) {
                flash('error', 'Default stop: 0–720 minutes before. Default start: 1–1440 minutes after.');
                back();
            }
            if ($before !== (int)$s['event_stop_before'] || $after !== (int)$s['event_start_after']) {
                q('UPDATE schedules SET event_stop_before = ?, event_start_after = ? WHERE id = ?', [$before, $after, $id]);
                // Bots on the defaults now have new times: treat it as an edit for them, so
                // nothing the new numbers put in the past fires (the worker's guard).
                q('UPDATE bot_schedules SET attached_at = UTC_TIMESTAMP() WHERE schedule_id = ? AND (stop_before IS NULL OR start_after IS NULL)', [$id]);
            }
        }
        flash('success', 'Saved.');
        redirect("/schedules/$id");
    }
    $preset = post('preset') === '1';
    if ($preset && !is_admin($u)) forbidden();
    $owner = $preset ? null : (int)$u['id'];
    if (!$preset && is_admin($u) && post_int('for_user')) $owner = post_int('for_user');   // admin assisting a member
    q('INSERT INTO schedules (owner_id, is_preset, name, kingdom, description, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), UTC_TIMESTAMP())',
      [$owner, $preset ? 1 : 0, $name, $kingdom, $desc, $u['id']]);
    $id = (int)db()->lastInsertId();
    flash('success', $preset ? 'Preset created — add its times below.' : 'Schedule created — add its times below.');
    redirect("/schedules/$id");
}

function do_schedule_delete(int $id): void
{
    $s = schedule_or_404($id);
    q('DELETE FROM schedules WHERE id = ?', [$id]);
    flash('success', "\"{$s['name']}\" deleted; bots following it no longer do.");
    redirect('/schedules');
}

function do_entry_add(int $id): void
{
    $s = schedule_or_404($id);
    $action = post('action') === 'stop' ? 'stop' : 'start';
    $tz = post('tz') ?: 'UTC';
    $note = post('note') ?: null;
    if (post('kind') === 'once') {
        $at = once_to_utc(post('date') . ' ' . post('time'), $tz);
        if (!$at) { flash('error', 'Pick a date and time.'); back(); }
        if ($at <= now_utc()) { flash('error', 'That moment has already passed.'); back(); }
        q("INSERT INTO schedule_entries (schedule_id, action, kind, run_at_utc, note, enabled, created_at, updated_at) VALUES (?, ?, 'once', ?, ?, 1, UTC_TIMESTAMP(), UTC_TIMESTAMP())",
          [$id, $action, $at, $note]);
    } else {
        if (!preg_match('/^\d{1,2}:\d{2}$/', post('time'))) { flash('error', 'Pick a time.'); back(); }
        $mask = 0;
        foreach ((array)($_POST['days'] ?? []) as $d) $mask |= DAY_BITS[(int)$d] ?? 0;
        [$timeUtc, $daysUtc] = weekly_to_utc(post('time'), $mask, $tz);
        q("INSERT INTO schedule_entries (schedule_id, action, kind, time_utc, days, note, enabled, created_at, updated_at) VALUES (?, ?, 'weekly', ?, ?, ?, 1, UTC_TIMESTAMP(), UTC_TIMESTAMP())",
          [$id, $action, $timeUtc, $daysUtc, $note]);
    }
    q('UPDATE schedules SET updated_at = UTC_TIMESTAMP() WHERE id = ?', [$id]);
    flash('success', ucfirst($action) . ' added. It runs from its next occurrence — never straight away.');
    back();
}

function entry_or_404(int $id): array
{
    $e = row('SELECT * FROM schedule_entries WHERE id = ?', [$id]);
    if (!$e) not_found();
    schedule_or_404((int)$e['schedule_id']);
    return $e;
}

function do_entry_delete(int $id): void
{
    $e = entry_or_404($id);
    q('DELETE FROM schedule_entries WHERE id = ?', [$id]);
    q("UPDATE jobs SET status = 'cancelled', message = 'schedule entry deleted', finished_at = UTC_TIMESTAMP() WHERE entry_id = ? AND status = 'queued'", [$id]);
    // The API's updatedAt tells other apps to re-read the schedule; a removal must move it too.
    q('UPDATE schedules SET updated_at = UTC_TIMESTAMP() WHERE id = ?', [$e['schedule_id']]);
    flash('success', 'Removed.');
    back();
}

function do_entry_toggle(int $id): void
{
    $e = entry_or_404($id);
    // updated_at moves too: the worker never runs a slot at or before an entry's last
    // change, so re-enabling one whose time just passed can't fire it on the spot.
    q('UPDATE schedule_entries SET enabled = 1 - enabled, updated_at = UTC_TIMESTAMP() WHERE id = ?', [$id]);
    q('UPDATE schedules SET updated_at = UTC_TIMESTAMP() WHERE id = ?', [$e['schedule_id']]);
    back();
}

function do_schedule_generate(int $id): void
{
    $s = schedule_or_404($id);
    if (!$s['is_preset']) forbidden();
    [$entries, $errors] = build_event_entries(post('lines'), post_int('year', (int)gmdate('Y')));
    if ($errors) { flash('error', implode(' · ', array_slice($errors, 0, 5))); back(); }
    if (!$entries) { flash('error', 'No lines to build from.'); back(); }
    db()->beginTransaction();
    if (post('replace') === '1') q("DELETE FROM schedule_entries WHERE schedule_id = ? AND action = 'event'", [$id]);
    insert_entries($id, $entries);
    q('UPDATE schedules SET updated_at = UTC_TIMESTAMP() WHERE id = ?', [$id]);
    db()->commit();
    flash('success', count($entries) . ' events added.');
    back();
}

// ================================================================ admin

function page_admin_bots(): void
{
    require_admin();
    $bots = bots_with_extras(rows('SELECT b.*, u.display_name AS owner_name, u.username AS owner_username FROM bots b JOIN users u ON u.id = b.user_id ORDER BY u.display_name, b.name'));
    render('admin_bots', ['title' => 'All bots', 'bots' => $bots, 'worker' => worker_status(), 'warhorn' => warhorn_tiles_for_page(null),
                          'members' => rows('SELECT id, display_name FROM users WHERE active = 1 ORDER BY display_name')]);
}

function page_admin_members(): void
{
    require_admin();
    $members = rows('SELECT u.*, (SELECT COUNT(*) FROM bots b WHERE b.user_id = u.id) AS bots,
                            (SELECT COUNT(*) FROM schedules s WHERE s.owner_id = u.id) AS schedules
                     FROM users u ORDER BY u.role, u.display_name');
    render('admin_members', ['title' => 'Members', 'members' => $members]);
}

function do_member_save(): void
{
    $me = require_admin();
    $id = post_int('id');
    $display = post('display_name');
    $role = post('role') === 'admin' ? 'admin' : 'member';
    $password = $_POST['password'] ?? '';
    $active = post('active', '1') === '1' ? 1 : 0;

    if ($id) {
        $m = row('SELECT * FROM users WHERE id = ?', [$id]) ?? not_found();
        if ((int)$m['id'] === (int)$me['id'] && ($role !== 'admin' || !$active)) {
            flash('error', "You can't remove your own admin rights or disable yourself."); back();
        }
        q('UPDATE users SET display_name = ?, role = ?, active = ? WHERE id = ?', [$display ?: $m['display_name'], $role, $active, $id]);
        if ($password !== '') {
            if (strlen($password) < 8) { flash('error', 'Passwords need at least 8 characters.'); back(); }
            q('UPDATE users SET password_hash = ? WHERE id = ?', [password_hash($password, PASSWORD_DEFAULT), $id]);
        }
        flash('success', "Saved {$m['display_name']}" . ($password !== '' ? ' (new password set)' : '') . '.');
        redirect('/admin/members');
    }

    $username = mb_strtolower(post('username'));
    if (!preg_match('/^[a-z0-9._-]{3,64}$/', $username)) { flash('error', 'Username: 3–64 characters, letters, digits, . _ -'); back(); }
    if (strlen($password) < 8) { flash('error', 'Passwords need at least 8 characters.'); back(); }
    if (row('SELECT id FROM users WHERE username = ?', [$username])) { flash('error', "Username \"$username\" is taken."); back(); }
    q('INSERT INTO users (username, display_name, password_hash, role, created_at) VALUES (?, ?, ?, ?, UTC_TIMESTAMP())',
      [$username, $display ?: $username, password_hash($password, PASSWORD_DEFAULT), $role]);
    flash('success', ($role === 'admin' ? 'Administrator' : 'Member') . " \"$username\" created. Send them the site address, username and password.");
    redirect('/admin/members');
}

function do_member_delete(int $id): void
{
    $me = require_admin();
    if ($id === (int)$me['id']) { flash('error', "You can't delete your own account."); back(); }
    $m = row('SELECT * FROM users WHERE id = ?', [$id]) ?? not_found();
    if ((int)val("SELECT COUNT(*) FROM jobs j JOIN bots b ON b.id = j.bot_id WHERE b.user_id = ? AND j.status = 'running'", [$id])) {
        flash('error', 'One of their bots is running an action right now — try again in a minute.'); back();
    }
    q('DELETE FROM users WHERE id = ?', [$id]);   // cascades to their bots, schedules, links
    flash('success', "Deleted {$m['display_name']} with their bots and schedules.");
    redirect('/admin/members');
}

// ================================================================ activity & account

function page_activity(): void
{
    $u = require_login();
    $all = is_admin($u) && ($_GET['scope'] ?? '') === 'all';
    $log = $all
        ? rows('SELECT l.*, b.name AS bot_name, u.display_name AS owner FROM bot_log l LEFT JOIN bots b ON b.id = l.bot_id LEFT JOIN users u ON u.id = b.user_id ORDER BY l.id DESC LIMIT 300')
        : rows('SELECT l.*, b.name AS bot_name, ? AS owner FROM bot_log l JOIN bots b ON b.id = l.bot_id WHERE b.user_id = ? ORDER BY l.id DESC LIMIT 300', [$u['display_name'], $u['id']]);
    render('activity', ['title' => 'Activity', 'log' => $log, 'all' => $all]);
}

function page_account(): void
{
    $u = require_login();
    $tokens = rows('SELECT id, name, token_prefix, created_at, last_used_at FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC, id DESC', [$u['id']]);
    // A token just created is shown on this one page view, then forgotten (only its hash is kept).
    $new = $_SESSION['new_api_token'] ?? null;
    unset($_SESSION['new_api_token']);
    if ($new) header('Cache-Control: no-store');
    render('account', ['title' => 'Account', 'tokens' => $tokens, 'newToken' => $new] + warhorn_account_data((int)$u['id']));
}

/** A read-only API token for another app of this member (Warhorn). See src/api.php. */
function do_token_create(): void
{
    $u = require_login();
    $name = mb_substr(post('name'), 0, 100);
    if ($name === '') { flash('error', 'Give the token a name, e.g. the app that will use it.'); redirect('/account#tokens'); }
    if ((int)val('SELECT COUNT(*) FROM api_tokens WHERE user_id = ?', [$u['id']]) >= API_MAX_TOKENS) {
        flash('error', 'You have ' . API_MAX_TOKENS . ' tokens already — revoke one you no longer use first.');
        redirect('/account#tokens');
    }
    $token = api_token_generate();
    q('INSERT INTO api_tokens (user_id, name, token_hash, token_prefix, created_at) VALUES (?, ?, ?, ?, UTC_TIMESTAMP())',
      [$u['id'], $name, api_token_hash($token), api_token_prefix($token)]);
    $_SESSION['new_api_token'] = ['name' => $name, 'token' => $token];
    redirect('/account#tokens');
}

function do_token_revoke(int $id): void
{
    $u = require_login();
    $t = row('SELECT id, name FROM api_tokens WHERE id = ? AND user_id = ?', [$id, $u['id']]);
    if (!$t) not_found();
    q('DELETE FROM api_tokens WHERE id = ?', [$id]);
    flash('success', "Token \"{$t['name']}\" revoked — anything still using it is refused from now on.");
    redirect('/account#tokens');
}

function do_account_password(): void
{
    $u = require_login();
    if (!password_verify($_POST['current'] ?? '', $u['password_hash'])) { flash('error', 'Current password is wrong.'); back(); }
    $new = $_POST['new'] ?? '';
    if (strlen($new) < 8) { flash('error', 'Use at least 8 characters.'); back(); }
    if ($new !== ($_POST['again'] ?? '')) { flash('error', "The two new passwords don't match."); back(); }
    q('UPDATE users SET password_hash = ? WHERE id = ?', [password_hash($new, PASSWORD_DEFAULT), $u['id']]);
    flash('success', 'Password changed.');
    back();
}
