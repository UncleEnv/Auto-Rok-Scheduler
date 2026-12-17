<?php /** @var array $agent @var bool $assisting @var array $boot */
$flags = JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE;
?>
<link rel="stylesheet" href="/assets/wh-diag.css?v=<?= APP_VERSION ?>">
<div class="head">
  <div>
    <h1>Diagnostics</h1>
    <div class="muted"><span class="chip src wh" title="Bot server (Warhorn)">Warhorn · <?= h($agent['name']) ?></span>
      <?php if ($assisting): ?> <span class="chip warn">assisting <?= h($agent['owner_name']) ?></span><?php endif; ?></div>
  </div>
  <div class="row"><a class="btn ghost" href="/account#servers">‹ Servers</a><a class="btn ghost" href="/">My bots</a></div>
</div>

<div class="whd" id="whd-root" data-base="<?= h($boot['base']) ?>">
  <div class="panel glass muted">Loading the diagnostics…</div>
</div>

<script type="application/json" id="whd-boot"><?= json_encode($boot, $flags) ?></script>
<script src="/assets/wh-diag.js?v=<?= APP_VERSION ?>" defer></script>
