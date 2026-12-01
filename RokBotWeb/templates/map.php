<?php /** @var bool $noServers @var bool $configured */ ?>
<div class="head">
  <h1>Map</h1>
  <span class="muted small">Your kingdom as your Warhorn bot servers see it: zones, resource and gem nodes, gem heatmap, scan coverage and cities - decoded from the game's own traffic.</span>
</div>
<?php if ($noServers): ?>
  <section class="panel glass">
    <h2>No bot server yet</h2>
    <p class="muted">The map comes from a Warhorn bot server paired to this portal. Pair one under <a href="/account">Account</a> and your kingdom shows up here.</p>
  </section>
<?php elseif (!$configured): ?>
  <section class="panel glass">
    <h2>The map is not set up</h2>
    <p class="muted">The Warhorn data service is not configured on this portal (<code>warhorn_data</code> in config.json).</p>
  </section>
<?php else: ?>
  <link rel="stylesheet" href="/assets/wh-map.css?v=<?= APP_VERSION ?>">
  <div id="whm-root" class="whm"><div class="panel glass muted">Loading the map…</div></div>
  <script src="/assets/wh-data.js?v=<?= APP_VERSION ?>" defer></script>
  <script src="/assets/wh-map.js?v=<?= APP_VERSION ?>" defer></script>
<?php endif; ?>
