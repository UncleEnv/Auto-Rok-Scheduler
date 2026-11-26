<?php
declare(strict_types=1);
/*
 * One-shot setup, safe to re-run:
 *   php bin/setup.php                       apply schema (idempotent) + seed presets
 *   php bin/setup.php --admin USER "Display Name" PASSWORD
 *                                           also create (or reset) an administrator
 * Reads config/config.json like the site does (or ROKBOT_CONFIG).
 */
if (PHP_SAPI !== 'cli') exit('CLI only');
require dirname(__DIR__) . '/src/core.php';
require dirname(__DIR__) . '/src/schedule.php';

$sql = file_get_contents(APP_ROOT . '/sql/schema.sql');
foreach (array_filter(array_map('trim', preg_split('/;\s*$/m', preg_replace('/^--.*$/m', '', $sql)))) as $stmt) db()->exec($stmt);
q("INSERT INTO meta (k, v) VALUES ('schema_version', '1') ON DUPLICATE KEY UPDATE v = '1'");
echo "Schema OK\n";

$args = array_slice($argv, 1);
if (($args[0] ?? '') === '--admin') {
    [, $user, $display, $pass] = $args + [null, null, null, null];
    if (!$user || !$pass || strlen($pass) < 8) exit("usage: --admin USER \"Display Name\" PASSWORD(8+)\n");
    $user = mb_strtolower($user);
    if ($id = val('SELECT id FROM users WHERE username = ?', [$user])) {
        q("UPDATE users SET password_hash = ?, role = 'admin', active = 1, display_name = ? WHERE id = ?", [password_hash($pass, PASSWORD_DEFAULT), $display ?: $user, $id]);
        echo "Admin '$user' updated\n";
    } else {
        q("INSERT INTO users (username, display_name, password_hash, role, created_at) VALUES (?, ?, ?, 'admin', UTC_TIMESTAMP())",
          [$user, $display ?: $user, password_hash($pass, PASSWORD_DEFAULT)]);
        echo "Admin '$user' created\n";
    }
}

// Seed presets from sql/presets/*.txt once each (matched by name; never overwrites edits).
foreach (glob(APP_ROOT . '/sql/presets/*.txt') as $file) {
    $text = file_get_contents($file);
    preg_match('/^#\s*name:\s*(.+)$/mi', $text, $n);
    preg_match('/^#\s*kingdom:\s*(.+)$/mi', $text, $k);
    preg_match('/^#\s*year:\s*(\d{4})$/mi', $text, $y);
    preg_match('/^#\s*stop_before:\s*(\d+)$/mi', $text, $sb);
    preg_match('/^#\s*restart_after:\s*(\d+)$/mi', $text, $ra);
    preg_match('/^#\s*description:\s*(.+)$/mi', $text, $d);
    $name = trim($n[1] ?? basename($file, '.txt'));
    if (val('SELECT id FROM schedules WHERE is_preset = 1 AND name = ?', [$name])) { echo "Preset '$name' exists — left alone\n"; continue; }
    [$entries, $errors] = build_event_entries($text, (int)($y[1] ?? gmdate('Y')), (int)($sb[1] ?? 45), (int)($ra[1] ?? 140));
    if ($errors) exit("Preset $file: " . implode('; ', $errors) . "\n");
    $admin = val("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1");
    q('INSERT INTO schedules (owner_id, is_preset, name, kingdom, description, created_by, created_at, updated_at) VALUES (NULL, 1, ?, ?, ?, ?, UTC_TIMESTAMP(), UTC_TIMESTAMP())',
      [$name, trim($k[1] ?? '') ?: null, trim($d[1] ?? '') ?: null, $admin]);
    insert_entries((int)db()->lastInsertId(), $entries);
    echo "Preset '$name' created with " . count($entries) . " entries\n";
}
