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

<?php foreach ($byOwner as $owner => $list): ?>
  <h2 class="owner"><?= h($owner) ?> <span class="muted small">@<?= h($list[0]['owner_username']) ?></span></h2>
  <div class="grid">
    <?php foreach ($list as $b): $showOwner = false; include __DIR__ . '/_botcard.php'; endforeach; ?>
  </div>
<?php endforeach; ?>
<?php if (!$bots): ?><div class="panel glass center muted">No bots yet.</div><?php endif; ?>
