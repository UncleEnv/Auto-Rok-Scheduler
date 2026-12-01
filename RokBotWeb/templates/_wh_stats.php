<?php
/**
 * The same stats block as the Scheduler tiles (_stats.php: Active 24h + meter, Gems 24h + bonus + nodes, Gems per day 7-day chart,
 * barbarians / forts / crystal footer + "updated") PLUS a resources row (food / wood / stone / gold, 24 h), from state.bot.stats.
 * @var array $w a warhorn_tiles() row
 */
$s = $w['stats'] ?? null;
if (!$s): ?>
  <div class="stats empty">
    <span class="muted small">Farming stats appear once the bot server reports them (it sends them with every state update).</span>
  </div>
<?php else:
  $of = max(1, (int)($s['of24hSec'] ?? 86400));
  $active = (int)($s['active24hSec'] ?? 0);
  $pct = (int)round(100 * $active / $of);
  $hourly = [];
  foreach ($s['daily7'] ?? [] as $d) {
      $ts = strtotime($d['day'] . ' 12:00:00 UTC');
      if ($ts) $hourly[] = [$ts, (int)$d['gems']];
  }
  $at = !empty($s['at']) ? gmdate('Y-m-d H:i:s', strtotime($s['at'])) : wh_utc($w['updated_at']);
?>
  <div class="stats wh-res" title="Account totals (all its governors), last 24 hours">
    <div class="tile">
      <div class="tl"><span class="ico clock"></span>Active · 24h</div>
      <div class="big"><?= duration_hm($active) ?></div>
      <div class="meter" role="img" aria-label="<?= $pct ?>% of the time"><i style="width: <?= min(100, $pct) ?>%"></i></div>
      <div class="sub"><?= $pct ?>% of the time</div>
    </div>
    <div class="tile">
      <div class="tl"><span class="ico gem"></span>Gems · 24h</div>
      <div class="big"><?= number_format((int)$s['gems24h']) ?></div>
      <div class="sub">incl. <?= number_format((int)$s['gemBonus24h']) ?> bonus · <?= number_format((int)$s['gemNodes24h']) ?> nodes</div>
    </div>
    <div class="wh-resrow" aria-label="Resources gathered, last 24 hours">
      <?php foreach (['food' => 'F', 'wood' => 'W', 'stone' => 'S', 'gold' => 'G'] as $k => $g): ?>
        <div class="rs" title="<?= h(ucfirst($k)) ?> gathered in the last 24 hours: <?= number_format((int)$s['res24h'][$k]) ?>"><span class="res-ic r-<?= $k ?>"><?= $g ?></span><span><b><?= h(compact_num((int)$s['res24h'][$k])) ?></b><small><?= ucfirst($k) ?> · 24h</small></span></div>
      <?php endforeach; ?>
    </div>
    <div class="gemchart" data-hourly="<?= h(json_encode($hourly)) ?>" aria-label="Gems per day, last 7 days">
      <div class="tl"><span class="ico gem"></span>Gems per day</div>
      <div class="bars"></div>
    </div>
    <div class="statfoot">
      <span title="Barbarians defeated in the last 24 hours"><span class="ico sword"></span><?= number_format((int)$s['barbs24h']) ?> barbarians</span>
      <span title="Barbarian forts defeated in the last 24 hours"><span class="ico fort"></span><?= number_format((int)$s['forts24h']) ?> forts</span>
      <?php if ((int)$s['crystal24h'] > 0): ?><span title="Crystal from barbarians, last 24 hours"><span class="ico crystal"></span><?= compact_num((int)$s['crystal24h']) ?> crystal</span><?php endif; ?>
      <span class="upd">updated <?= t($at, 'ago') ?></span>
    </div>
  </div>
<?php endif; ?>
