<?php /** @var bool $admin @var array $members @var bool $noServers @var bool $configured */ ?>
<div class="head">
  <h1>Statistics</h1>
  <span class="muted small">Resources gained, spent and received by your Warhorn characters - decoded from the game's own traffic.</span>
</div>
<?php if ($noServers): ?>
  <section class="panel glass">
    <h2>No bot server yet</h2>
    <p class="muted">Statistics come from a Warhorn bot server paired to this portal. Pair one under <a href="/account">Account</a> and its numbers show up here.</p>
  </section>
<?php elseif (!$configured): ?>
  <section class="panel glass">
    <h2>Statistics are not set up</h2>
    <p class="muted">The statistics service is not configured on this portal (<code>warhorn_data</code> in config.json).</p>
  </section>
<?php else: ?>
  <script type="application/json" id="whs-boot"><?= json_encode(['admin' => $admin, 'members' => $members], JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_UNICODE) ?></script>
  <div id="whs-root" class="whs"><div class="panel glass muted">Loading statistics…</div></div>
  <script src="/assets/wh-stats.js?v=<?= APP_VERSION ?>" defer></script>
<?php endif; ?>
