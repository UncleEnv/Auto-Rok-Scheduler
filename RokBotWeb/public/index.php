<?php
declare(strict_types=1);

// Front controller. Apache sends every non-file request here (FallbackResource);
// `php -S` does the same when this file is passed as the router.
if (PHP_SAPI === 'cli-server' && is_file(__DIR__ . parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH))) return false;

require dirname(__DIR__) . '/src/core.php';
require dirname(__DIR__) . '/src/crypto.php';
require dirname(__DIR__) . '/src/schedule.php';
require dirname(__DIR__) . '/src/routes.php';

header('X-Frame-Options: DENY');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: same-origin');

start_session();
$method = $_SERVER['REQUEST_METHOD'];
$path = rtrim(parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH) ?: '/', '/') ?: '/';
if ($method === 'POST') check_csrf();

try {
    dispatch($method, $path);
} catch (Throwable $e) {
    error_log('[rokbot] ' . $e);
    http_response_code(500);
    render('error', ['title' => 'Something went wrong', 'message' => 'The error was logged. Try again, or tell an administrator.']);
}
