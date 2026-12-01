<?php
declare(strict_types=1);

// ---------------------------------------------------------------- bootstrap

const APP_NAME = 'RoK Bot Portal';
const APP_VERSION = '1.3.3';
define('APP_ROOT', dirname(__DIR__));

date_default_timezone_set('UTC');   // everything server-side is UTC; the browser localises

function config(): array
{
    static $cfg = null;
    if ($cfg !== null) return $cfg;
    $path = getenv('ROKBOT_CONFIG') ?: APP_ROOT . '/config/config.json';
    if (!is_file($path)) {
        http_response_code(503);
        exit('Not configured: config/config.json is missing.');
    }
    $cfg = json_decode((string)file_get_contents($path), true, 512, JSON_THROW_ON_ERROR);
    return $cfg;
}

function db(): PDO
{
    static $pdo = null;
    if ($pdo) return $pdo;
    $c = config()['db'];
    $pdo = new PDO(
        "mysql:host={$c['host']};port={$c['port']};dbname={$c['name']};charset=utf8mb4",
        $c['user'], $c['pass'],
        [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
        ]
    );
    $pdo->exec("SET time_zone = '+00:00'");
    return $pdo;
}

function q(string $sql, array $args = []): PDOStatement
{
    $st = db()->prepare($sql);
    $st->execute($args);
    return $st;
}
function row(string $sql, array $args = []): ?array { $r = q($sql, $args)->fetch(); return $r ?: null; }
function rows(string $sql, array $args = []): array { return q($sql, $args)->fetchAll(); }
function val(string $sql, array $args = []): mixed { $v = q($sql, $args)->fetchColumn(); return $v === false ? null : $v; }
function now_utc(): string { return gmdate('Y-m-d H:i:s'); }

// ---------------------------------------------------------------- session

function start_session(): void
{
    if (session_status() === PHP_SESSION_ACTIVE) return;
    $https = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off');
    session_name('rokbot');
    session_set_cookie_params([
        'lifetime' => 60 * 60 * 24 * 30,   // stay signed in for a month
        'path' => '/',
        'secure' => $https,
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
    ini_set('session.gc_maxlifetime', (string)(60 * 60 * 24 * 30));
    ini_set('session.use_strict_mode', '1');
    session_start();
}

function csrf_token(): string
{
    if (empty($_SESSION['csrf'])) $_SESSION['csrf'] = bin2hex(random_bytes(32));
    return $_SESSION['csrf'];
}
function csrf_field(): string { return '<input type="hidden" name="_csrf" value="' . h(csrf_token()) . '">'; }
function check_csrf(): void
{
    $t = $_POST['_csrf'] ?? ($_SERVER['HTTP_X_CSRF_TOKEN'] ?? '');
    if (!is_string($t) || !hash_equals(csrf_token(), $t)) {
        http_response_code(419);
        exit('Your session expired — go back, reload the page and try again.');
    }
}

// ---------------------------------------------------------------- auth

function current_user(): ?array
{
    static $u = false;
    if ($u !== false) return $u;
    $id = $_SESSION['uid'] ?? null;
    $u = $id ? row('SELECT * FROM users WHERE id = ? AND active = 1', [$id]) : null;
    if ($id && !$u) unset($_SESSION['uid']);   // deleted or disabled while signed in
    return $u;
}
function require_login(): array
{
    $u = current_user();
    if (!$u) redirect('/login');
    return $u;
}
function is_admin(?array $u = null): bool { $u ??= current_user(); return $u && $u['role'] === 'admin'; }
function require_admin(): array
{
    $u = require_login();
    if (!is_admin($u)) forbidden();
    return $u;
}
function forbidden(): never
{
    http_response_code(403);
    render('error', ['title' => 'Not allowed', 'message' => "That belongs to someone else, or needs an administrator."]);
    exit;
}
function not_found(): never
{
    http_response_code(404);
    render('error', ['title' => 'Not found', 'message' => 'That page or item does not exist (any more).']);
    exit;
}

// ---------------------------------------------------------------- ownership rules
// One place for "who may do what", so no handler can forget a check.

function can_manage_bot(array $bot, ?array $u = null): bool
{
    $u ??= current_user();
    return $u && ((int)$bot['user_id'] === (int)$u['id'] || is_admin($u));
}
function can_edit_schedule(array $s, ?array $u = null): bool
{
    $u ??= current_user();
    if (!$u) return false;
    if ((int)$s['is_preset'] === 1) return is_admin($u);
    return (int)$s['owner_id'] === (int)$u['id'] || is_admin($u);
}
/** A bot may follow its owner's own schedules or any preset — never another member's schedule. */
function can_attach(array $bot, array $s): bool
{
    return (int)$s['is_preset'] === 1 || (int)$s['owner_id'] === (int)$bot['user_id'];
}
function bot_or_404(int $id): array
{
    $b = row('SELECT b.*, u.display_name AS owner_name, u.username AS owner_username FROM bots b JOIN users u ON u.id = b.user_id WHERE b.id = ?', [$id]);
    if (!$b) not_found();
    if (!can_manage_bot($b)) forbidden();
    return $b;
}
function schedule_or_404(int $id, bool $forEdit = true): array
{
    $s = row('SELECT * FROM schedules WHERE id = ?', [$id]);
    if (!$s) not_found();
    if ($forEdit && !can_edit_schedule($s)) forbidden();
    if (!$forEdit && !$s['is_preset'] && !can_edit_schedule($s)) forbidden();
    return $s;
}

// ---------------------------------------------------------------- jobs & log

/** Queues a manual action. A newer start/stop replaces an older one still waiting. */
function queue_job(int $botId, string $action, ?int $userId): void
{
    db()->beginTransaction();
    if ($action !== 'status') {
        q("UPDATE jobs SET status='superseded', message='superseded by newer job', finished_at=UTC_TIMESTAMP()
           WHERE bot_id = ? AND status = 'queued' AND action IN ('start','stop')", [$botId]);
    }
    q("INSERT INTO jobs (bot_id, action, source, requested_by, due_at, status, created_at)
       VALUES (?, ?, 'manual', ?, UTC_TIMESTAMP(), 'queued', UTC_TIMESTAMP())", [$botId, $action, $userId]);
    db()->commit();
}

function bot_log(?int $botId, string $level, string $message): void
{
    q('INSERT INTO bot_log (bot_id, ts, level, message) VALUES (?, UTC_TIMESTAMP(3), ?, ?)',
      [$botId, $level, mb_substr($message, 0, 1000)]);
}

function worker_status(): array
{
    $hb = val("SELECT v FROM meta WHERE k = 'worker_heartbeat'");
    $age = $hb ? time() - strtotime($hb . ' UTC') : null;
    return ['online' => $age !== null && $age < 90, 'heartbeat' => $hb, 'age' => $age];
}

// ---------------------------------------------------------------- http / view helpers

function h(?string $s): string { return htmlspecialchars((string)$s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8'); }

function redirect(string $to): never
{
    header('Location: ' . $to, true, 303);
    exit;
}
function back(string $fallback = '/'): never
{
    $ref = $_SERVER['HTTP_REFERER'] ?? '';
    $host = $_SERVER['HTTP_HOST'] ?? '';
    // Only ever bounce back within this site.
    if ($ref && ($p = parse_url($ref)) && ($p['host'] ?? '') === explode(':', $host)[0]) {
        redirect(($p['path'] ?? '/') . (isset($p['query']) ? '?' . $p['query'] : ''));
    }
    redirect($fallback);
}
function flash(string $type, string $msg): void { $_SESSION['flash'][] = [$type, $msg]; }
function take_flashes(): array { $f = $_SESSION['flash'] ?? []; unset($_SESSION['flash']); return $f; }

function post(string $k, string $d = ''): string { $v = $_POST[$k] ?? $d; return is_string($v) ? trim($v) : $d; }
function post_int(string $k, int $d = 0): int { return (int)($_POST[$k] ?? $d); }

/** <time> that the browser shows in local time or UTC, per the header switch. */
function t(?string $utc, string $fmt = 'datetime'): string
{
    if (!$utc) return '<span class="muted">—</span>';
    $iso = gmdate('Y-m-d\TH:i:s\Z', strtotime($utc . ' UTC'));
    return '<time class="t" data-utc="' . $iso . '" data-fmt="' . h($fmt) . '">' . h(gmdate('d M H:i', strtotime($utc . ' UTC'))) . ' UTC</time>';
}

function state_badge(string $state, ?string $msg = null): string
{
    $label = ['running' => 'Running', 'stopped' => 'Stopped', 'working' => 'Working…', 'error' => 'Error', 'unknown' => 'Unknown'][$state] ?? $state;
    return '<span class="badge st-' . h($state) . '"' . ($msg ? ' title="' . h($msg) . '"' : '') . '><i></i>' . h($label) . '</span>';
}

function service_label(string $s): string { return $s === 'rokbots' ? 'ROKBOT' : 'Auto-RoK'; }

/** 55840 → "15h 30m" (the format auto-rok.pro's own Stats tab uses). */
function duration_hm(int $seconds): string
{
    $h = intdiv($seconds, 3600);
    $m = intdiv($seconds % 3600, 60);
    return $h > 0 ? "{$h}h {$m}m" : "{$m}m";
}

/** 99159 → "99.2K", 1250000 → "1.25M"; small numbers keep their separators. */
function compact_num(int $n): string
{
    if ($n >= 1_000_000) return rtrim(rtrim(number_format($n / 1_000_000, 2), '0'), '.') . 'M';
    if ($n >= 10_000) return rtrim(rtrim(number_format($n / 1_000, 1), '0'), '.') . 'K';
    return number_format($n);
}

function render(string $view, array $vars = []): void
{
    extract($vars, EXTR_SKIP);
    $user = current_user();
    $flashes = take_flashes();
    ob_start();
    require APP_ROOT . '/templates/' . $view . '.php';
    $content = ob_get_clean();
    require APP_ROOT . '/templates/layout.php';
}

function json_out(array $data, int $code = 200): never
{
    http_response_code($code);
    header('Content-Type: application/json');
    echo json_encode($data);
    exit;
}
