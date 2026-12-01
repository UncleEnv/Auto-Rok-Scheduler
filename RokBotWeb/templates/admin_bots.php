<?php /** @var array $bots @var array $worker @var array $members */
$byOwner = [];
foreach ($bots as $b) $byOwner[$b['owner_name']][] = $b;
$counts = array_count_values(array_column($bots, 'state'));
?>
<div class="head">
  <div>
    <h1>All bots</h1>
    <div class="muted"><?= count($bots) ?> bots · <?= $counts['running'] ?? 0 ?> running · <?= $counts['stopped'] ?? 0 ?> stopped<?= !empty($counts['error']) ? ' · <b class="bad">' . $counts['error'] . ' error</b>' : '' ?></div>
  </div>
  <div class="row">
    <?php include __DIR__ . '/_worker.php'; ?>
    <a class="btn primary" href="/bots/new">＋ Add bot for a member</a>
  </div>
</div>
<p class="muted">Assist members here: start, stop or check any bot, and open a bot to change which schedules it follows. Every action you take is logged on that bot with your name.</p>

<?php if ($byOwner): ?><h2 class="owner grp">Scheduler <span class="muted small">auto-rok.pro / rokbots.org bots run by the portal</span></h2><?php endif; ?>
<?php foreach ($byOwner as $owner => $list): ?>
  <h3 class="owner"><?= h($owner) ?> <span class="muted small">@<?= h($list[0]['owner_username']) ?></span></h3>
  <div class="grid">
    <?php foreach ($list as $b): $showOwner = false; include __DIR__ . '/_botcard.php'; endforeach; ?>
  </div>
<?php endforeach; ?>
<?php if (!$bots && empty($warhorn)): ?><div class="panel glass center muted">No bots yet.</div><?php endif; ?>
<?php
$whByOwner = [];
foreach ($warhorn ?? [] as $w) $whByOwner[$w['owner_name']][] = $w;
if ($whByOwner): ?><h2 class="owner grp">Warhorn <span class="muted small">bots on members' own servers</span></h2><?php endif;
foreach ($whByOwner as $owner => $list): ?>
  <h3 class="owner"><?= h($owner) ?> <span class="muted small">@<?= h($list[0]['owner_username']) ?></span></h3>
  <div class="grid">
    <?php foreach ($list as $w): $showOwner = false; include __DIR__ . '/_warhorn_card.php'; endforeach; ?>
  </div>
<?php endforeach; ?>
