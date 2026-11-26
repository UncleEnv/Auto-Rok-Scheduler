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
    ];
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

function do_login(): void
{
    $ip = $_SERVER['REMOTE_ADDR'] ?? '?';
    $username = mb_strtolower(post('username'));
    $recent = (int)val('SELECT COUNT(*) FROM login_attempts WHERE ip = ? AND ts > UTC_TIMESTAMP() - INTERVAL 15 MINUTE', [$ip]);
    if ($recent >= 10) {
        flash('error', 'Too many failed attempts. Wait 15 minutes and try again.');
        redirect('/login');
    }
    $u = row('SELECT * FROM users WHERE username = ? AND active = 1', [$username]);
    if (!$u || !password_verify(post('password'), $u['password_hash'])) {
        q('INSERT INTO login_attempts (ip, username, ts) VALUES (?, ?, UTC_TIMESTAMP())', [$ip, mb_substr($username, 0, 64)]);
        flash('error', 'Wrong username or password.');
        redirect('/login');
    }
    session_regenerate_id(true);
    $_SESSION['uid'] = (int)$u['id'];
    q('UPDATE users SET last_login_at = UTC_TIMESTAMP() WHERE id = ?', [$u['id']]);
    q('DELETE FROM login_attempts WHERE ip = ?', [$ip]);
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
        foreach (rows("SELECT id, user_id, state, state_message, state_at FROM bots WHERE id IN ($in)", $ids) as $b) {
            if (!can_manage_bot($b, $u)) continue;
            $busy = (int)val("SELECT COUNT(*) FROM jobs WHERE bot_id = ? AND status IN ('queued','running')", [$b['id']]);
            $out['bots'][$b['id']] = ['state' => $b['state'], 'message' => $b['state_message'], 'busy' => $busy > 0,
                                      'badge' => state_badge($b['state'], $b['state_message'])];
        }
    }
    json_out($out);
}

// ================================================================ bots

function bots_with_extras(array $bots): array
{
    foreach ($bots as &$b) {
        $b['schedules'] = rows('SELECT s.id, s.name, s.is_preset, s.kingdom FROM bot_schedules bs JOIN schedules s ON s.id = bs.schedule_id WHERE bs.bot_id = ? ORDER BY s.is_preset DESC, s.name', [$b['id']]);
        $b['upcoming'] = bot_upcoming((int)$b['id']);
        $b['busy'] = (int)val("SELECT COUNT(*) FROM jobs WHERE bot_id = ? AND status IN ('queued','running')", [$b['id']]) > 0;
        $b['last_job'] = row('SELECT * FROM jobs WHERE bot_id = ? ORDER BY id DESC LIMIT 1', [$b['id']]);
    }
    return $bots;
}

function page_dashboard(): void
{
    $u = require_login();
    $bots = bots_with_extras(rows('SELECT * FROM bots WHERE user_id = ? ORDER BY name', [$u['id']]));
    render('dashboard', ['title' => 'My bots', 'bots' => $bots, 'worker' => worker_status()]);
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
    flash('success', 'Removed.');
    back();
}

function do_entry_toggle(int $id): void
{
    $e = entry_or_404($id);
    // updated_at moves too: the worker never runs a slot at or before an entry's last
    // change, so re-enabling one whose time just passed can't fire it on the spot.
    q('UPDATE schedule_entries SET enabled = 1 - enabled, updated_at = UTC_TIMESTAMP() WHERE id = ?', [$id]);
    back();
}

function do_schedule_generate(int $id): void
{
    $s = schedule_or_404($id);
    $stopBefore = max(0, post_int('stop_before', 45));
    $restartAfter = max(1, post_int('restart_after', 140));
    [$entries, $errors] = build_event_entries(post('lines'), post_int('year', (int)gmdate('Y')), $stopBefore, $restartAfter);
    if ($errors) { flash('error', implode(' · ', array_slice($errors, 0, 5))); back(); }
    if (!$entries) { flash('error', 'No lines to build from.'); back(); }
    db()->beginTransaction();
    if (post('replace') === '1') q("DELETE FROM schedule_entries WHERE schedule_id = ? AND kind = 'once'", [$id]);
    insert_entries($id, $entries);
    q('UPDATE schedules SET updated_at = UTC_TIMESTAMP() WHERE id = ?', [$id]);
    db()->commit();
    flash('success', count($entries) . ' stop/start moments created.');
    back();
}

// ================================================================ admin

function page_admin_bots(): void
{
    require_admin();
    $bots = bots_with_extras(rows('SELECT b.*, u.display_name AS owner_name, u.username AS owner_username FROM bots b JOIN users u ON u.id = b.user_id ORDER BY u.display_name, b.name'));
    render('admin_bots', ['title' => 'All bots', 'bots' => $bots, 'worker' => worker_status(),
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
    require_login();
    render('account', ['title' => 'Account']);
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
