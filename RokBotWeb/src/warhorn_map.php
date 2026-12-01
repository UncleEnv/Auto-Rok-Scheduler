<?php
declare(strict_types=1);

// Warhorn v2 Phase C batch 2b (2026-12-01): the Map page. Data comes through the scoped read proxy (warhorn_view.php, /wh/api/d/map/...);
// this only renders the shell (templates/map.php + public/assets/wh-map.js). Required from warhorn_data.php.

function page_map(): void
{
    $u = require_login();
    $mine = (int)val('SELECT COUNT(*) FROM agents WHERE user_id = ?', [$u['id']]);
    $any = is_admin($u) ? (int)val('SELECT COUNT(*) FROM agents') > 0 : $mine > 0;
    $configured = is_array(config()['warhorn_data'] ?? null) && (string)(config()['warhorn_data']['url'] ?? '') !== '';
    render('map', ['title' => 'Map', 'noServers' => !$any, 'configured' => $configured]);
}
