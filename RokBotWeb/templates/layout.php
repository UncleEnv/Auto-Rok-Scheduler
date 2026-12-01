<?php
/** @var string $content @var ?array $user @var array $flashes @var string $title */
$path = rtrim(parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH) ?: '/', '/') ?: '/';
$nav = function (string $href, string $label) use ($path): string {
    $active = $href === '/' ? $path === '/' || str_starts_with($path, '/bots') || str_starts_with($path, '/warhorn') : str_starts_with($path, $href);
    return '<a href="' . $href . '"' . ($active ? ' class="on"' : '') . '>' . $label . '</a>';
};
?><!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="csrf" content="<?= h(csrf_token()) ?>">
<title><?= h(($title ?? '') ? $title . ' · ' : '') ?><?= APP_NAME ?></title>
<link rel="icon" href="/assets/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/assets/app.css?v=<?= APP_VERSION ?>">
<script src="/assets/app.js?v=<?= APP_VERSION ?>" defer></script>
</head>
<body class="<?= $user ? '' : 'bare' ?>">
<div class="bg"></div>
<?php if ($user): ?>
<header class="top glass">
  <a class="brand" href="/"><img src="/assets/icon.svg" alt=""><span>RoK Bot<b>Portal</b></span></a>
  <button type="button" class="navtoggle ghost sm" id="navtoggle" aria-label="Menu" aria-expanded="false" aria-controls="mainnav">☰</button>
  <nav id="mainnav">
    <?= $nav('/', 'My bots') ?>
    <?php if ((string)(config()['warhorn_data']['url'] ?? '') !== ''): /* hidden until the Warhorn data service is set up on this server */ ?><?= $nav('/stats', 'Statistics') ?><?= $nav('/map', 'Map') ?><?php endif; ?>
    <?= $nav('/schedules', 'Schedules') ?>
    <?php if (is_admin($user)): ?>
      <span class="sep"></span>
      <?= $nav('/admin/bots', 'All bots') ?>
      <?= $nav('/admin/members', 'Members') ?>
    <?php endif; ?>
    <span class="sep"></span>
    <?= $nav('/activity', 'Activity') ?>
  </nav>
  <div class="right">
    <button type="button" class="tzswitch" id="tzswitch" title="Show every time in your local zone or in UTC (game time). UTC is what schedules are stored in.">
      <span data-mode="local">Local</span><span data-mode="utc">UTC</span>
    </button>
    <a class="me" href="/account" title="Account"><?= h($user['display_name']) ?><?php if (is_admin($user)): ?> <small>admin</small><?php endif; ?></a>
    <form method="post" action="/logout"><?= csrf_field() ?><button class="ghost sm" title="Sign out">⏻</button></form>
  </div>
</header>
<div class="tzline" id="tzline"></div>
<?php endif; ?>
<main class="wrap">
  <?php foreach ($flashes as [$type, $msg]): ?>
    <div class="flash <?= h($type) ?> glass"><?= h($msg) ?></div>
  <?php endforeach; ?>
  <?= $content ?>
</main>
<?php if ($user): ?><footer class="foot">UTC is leading — times show in <span id="tzname">your local time</span>. Starts run within ±5 min of their time (so the bot doesn't look scripted); stops run on the minute.</footer><?php endif; ?>
</body>
</html>
