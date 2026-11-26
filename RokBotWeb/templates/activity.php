<?php /** @var array $log @var bool $all */ ?>
<div class="head">
  <h1>Activity</h1>
  <?php if (is_admin()): ?>
    <div class="seg links"><a href="/activity" class="<?= $all ? '' : 'on' ?>">My bots</a><a href="/activity?scope=all" class="<?= $all ? 'on' : '' ?>">Everyone</a></div>
  <?php endif; ?>
</div>
<section class="panel glass">
  <div class="log tall">
    <?php foreach ($log as $l): ?>
      <div class="lv-<?= h($l['level']) ?>"><?= t($l['ts']) ?> <b><?= h($l['bot_name'] ?? 'system') ?></b><?= $all && $l['owner'] ? ' <span class="muted">(' . h($l['owner']) . ')</span>' : '' ?> — <?= h($l['message']) ?></div>
    <?php endforeach; ?>
    <?php if (!$log): ?><div class="muted">Nothing yet.</div><?php endif; ?>
  </div>
</section>
