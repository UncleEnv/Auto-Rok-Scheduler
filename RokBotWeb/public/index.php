<?php
declare(strict_types=1);

// Front controller. Apache sends every non-file request here (FallbackResource);
// `php -S` does the same when this file is passed as the router.
if (PHP_SAPI === 'cli-server' && is_file(__DIR__ . parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH))) return false;

require dirname(__DIR__) . '/src/core.php';
require dirname(__DIR__) . '/src/crypto.php';
require dirname(__DIR__) . '/src/schedule.php';
require dirname(__DIR__) . '/src/routes.php';
require dirname(__DIR__) . '/src/api.php';
require dirname(__DIR__) . '/src/warhorn.php';
require dirname(__DIR__) . '/src/warhorn_config.php';
require dirname(__DIR__) . '/src/warhorn_accounts.php';
require dirname(__DIR__) . '/src/warhorn_diag.php';
require dirname(__DIR__) . '/src/warhorn_login.php';
require dirname(__DIR__) . '/src/warhorn_data.php';

// 2026-11-30: no inline script anywhere (JSON data blocks are not executed); inline STYLE attributes are still used by the templates.
header("Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'");
header('X-Frame-Options: DENY');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: same-origin');

$method = $_SERVER['REQUEST_METHOD'];
$path = rtrim(parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH) ?: '/', '/') ?: '/';

// The read-only JSON API (src/api.php): token auth, so no session, no cookie, no CSRF,
// and errors answer in JSON.
if ($path === '/api/v1' || str_starts_with($path, '/api/v1/')) {
    try {
        api_dispatch($method, $path);
    } catch (Throwable $e) {
        error_log('[rokbot api] ' . $e);
        api_error(500, 'server_error', 'Something went wrong; the error was logged.');
    }
}

// The Warhorn PC agent API (src/warhorn.php): agent-token auth, no session, no CSRF, JSON errors.
if ($path === '/api/agent/v1' || str_starts_with($path, '/api/agent/v1/')) {
    try {
        agent_api_dispatch($method, $path);
    } catch (Throwable $e) {
        error_log('[rokbot agent api] ' . $e);
        api_error(500, 'server_error', 'Something went wrong; the error was logged.');
    }
}

start_session();
if ($method === 'POST') check_csrf();

try {
    dispatch($method, $path);
} catch (Throwable $e) {
    error_log('[rokbot] ' . $e);
    http_response_code(500);
    render('error', ['title' => 'Something went wrong', 'message' => 'The error was logged. Try again, or tell an administrator.']);
}
