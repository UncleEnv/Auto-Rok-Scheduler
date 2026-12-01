<?php /** @var array $w (a warhorn_tiles() row) @var bool $showOwner */
$bot = $w['bot'];
$base = '/warhorn/' . (int)$w['agent_id'] . '/' . $w['emu_key'];
$title = warhorn_title($w);
$out = $bot['marchesOut'] ?? null;
$total = $bot['marchesTotal'] ?? null;
$allHome = !empty($bot['allHomeAt']) ? gmdate('Y-m-d H:i:s', strtotime($bot['allHomeAt'])) : null;
?>
<article class="card glass wh-card<?= $w['online'] ? '' : ' offline' ?>">
  <header>
    <div>
      <h3><a href="<?= h($base) ?>"><?= h($title) ?></a></h3>
      <div class="muted small">
        <?php if (!empty($showOwner)): ?><b><?= h($w['owner_name']) ?></b> · <?php endif; ?>
        <?= warhorn_chip($w) ?> <?= h((string)($w['emu']['name'] ?? $w['emu_key'])) ?>
      </div>
    </div>
    <span class="state"><?= warhorn_badge($w) ?><?= !empty($w['live']) ? ' <span class="chip preset" title="Live connection to the server (WebSocket): commands arrive at once">live</span>' : '' ?></span>
  </header>

  <div class="actions">
    <?php foreach (['start' => ['▶', 'Start', 'go'], 'stop' => ['■', 'Stop', 'halt']] as $cmd => [$ic, $lbl, $cls]): ?>
      <form method="post" action="<?= h($base) ?>/cmd">
        <?= csrf_field() ?><input type="hidden" name="cmd" value="<?= $cmd ?>">
        <button class="<?= $cls ?>"<?= !$w['online'] ? ' disabled title="The server is offline"' : (in_array($cmd, $w['pending'], true) ? ' disabled title="Already queued"' : '') ?>><?= $ic ?> <?= $lbl ?></button>
      </form>
    <?php endforeach; ?>
  </div>

  <?php include __DIR__ . '/_wh_stats.php'; ?>

  <div class="kv">
    <span>Character</span><span><?= !empty($bot['character']) ? h($bot['character']) : '<span class="muted">—</span>' ?></span>
    <span>Marches</span><span><?= $out !== null && $total !== null ? '<b>' . (int)$out . '/' . (int)$total . '</b>' : '<span class="muted">—</span>' ?><?= !empty($bot['mode']) ? ' <span class="chip">' . h($bot['mode']) . '</span>' : '' ?></span>
    <span>All home</span><span><?= t($allHome) ?></span>
    <span>Last activity</span>
    <span class="wh-log"><?php if (!empty($bot['lastActivity']['text'])): ?><?= h($bot['lastActivity']['text']) ?><?php if (!empty($bot['lastActivity']['at'])): ?> <span class="muted small"><?= t(gmdate('Y-m-d H:i:s', strtotime($bot['lastActivity']['at'])), 'ago') ?></span><?php endif; ?><?php else: ?><span class="muted">—</span><?php endif; ?></span>
    <?php if ($w['pending']): ?><span>Queued</span><span><?php foreach ($w['pending'] as $p): ?><span class="chip warn"><?= h($p) ?></span><?php endforeach; ?></span><?php endif; ?>
  </div>
</article>
