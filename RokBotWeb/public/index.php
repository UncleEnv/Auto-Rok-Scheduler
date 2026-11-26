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

start_session();
if ($method === 'POST') check_csrf();

try {
    dispatch($method, $path);
} catch (Throwable $e) {
    error_log('[rokbot] ' . $e);
    http_response_code(500);
    render('error', ['title' => 'Something went wrong', 'message' => 'The error was logged. Try again, or tell an administrator.']);
}
