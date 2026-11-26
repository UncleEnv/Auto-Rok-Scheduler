<?php
/**
 * Farming stats for one bot (from bot_stats()). Used on the bot card and the bot page.
 * @var array $b  the bot, with 'stats' (array|null) and 'service'
 */
$s = $b['stats'] ?? null;
if ($b['service'] !== 'autorok') return;   // only auto-rok.pro exposes stats so far
?>
<div class="troops" data-troops-for="<?= (int)$b['id'] ?>"><span class="tr-title">Troops</span><span class="tr-body"><?= troops_html($b) ?></span></div>
<?php if (!$s): ?>
  <div class="stats empty">
    <span class="muted small">Farming stats appear after the bot's next run or check.</span>
  </div>
<?php else:
  $pct = $s['of'] > 0 ? (int)round(100 * $s['active'] / $s['of']) : 0;
  $title = implode(', ', array_filter($s['names']));
?>
  <div class="stats" title="<?= h($title) ?>">
    <div class="tile">
      <div class="tl"><span class="ico clock"></span>Active · 24h<?= $s['tabs'] > 1 ? ' <span class="muted">avg</span>' : '' ?></div>
      <div class="big"><?= duration_hm($s['active']) ?></div>
      <div class="meter" role="img" aria-label="<?= $pct ?>% of the time"><i style="width: <?= min(100, $pct) ?>%"></i></div>
      <div class="sub"><?= $pct ?>% of the time</div>
    </div>
    <div class="tile">
      <div class="tl"><span class="ico gem"></span>Gems · 24h</div>
      <div class="big"><?= number_format($s['gems']) ?></div>
      <div class="sub">incl. <?= number_format($s['bonus']) ?> bonus · <?= number_format($s['nodes']) ?> nodes</div>
    </div>
    <div class="gemchart" data-hourly="<?= h(json_encode($s['hourly'])) ?>" aria-label="Gems per day, last 7 days">
      <div class="tl"><span class="ico gem"></span>Gems per day</div>
      <div class="bars"></div>
    </div>
    <div class="statfoot">
      <span title="Barbarians defeated in the last 24 hours"><span class="ico sword"></span><?= number_format($s['barbs']) ?> barbarians</span>
      <span title="Barbarian forts defeated in the last 24 hours<?= $s['rallies'] ? ', in ' . number_format($s['rallies']) . ' rallies' : '' ?>"><span class="ico fort"></span><?= number_format($s['forts']) ?> forts</span>
      <?php if ($s['crystal'] > 0): ?><span title="Crystal from barbarians, last 24 hours"><span class="ico crystal"></span><?= compact_num($s['crystal']) ?> crystal</span><?php endif; ?>
      <span class="upd">updated <?= t($s['at'], 'ago') ?></span>
    </div>
  </div>
<?php endif; ?>
