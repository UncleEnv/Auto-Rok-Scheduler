<?php /** @var array $b  @var bool $showOwner */ ?>
<article class="card glass" data-bot="<?= (int)$b['id'] ?>">
  <header>
    <div>
      <h3><a href="/bots/<?= (int)$b['id'] ?>"><?= h($b['name']) ?></a></h3>
      <div class="muted small">
        <?php if (!empty($showOwner)): ?><b><?= h($b['owner_name']) ?></b> · <?php endif; ?>
        <?= service_label($b['service']) ?> · <?= h($b['login']) ?>
      </div>
    </div>
    <span class="state" data-state-for="<?= (int)$b['id'] ?>"><?= state_badge($b['state'], $b['state_message']) ?></span>
  </header>

  <div class="actions">
    <?php foreach (['start' => ['▶', 'Start', 'go'], 'stop' => ['■', 'Stop', 'halt'], 'status' => ['⟳', 'Check', 'ghost']] as $a => [$ic, $lbl, $cls]): ?>
      <form method="post" action="/bots/<?= (int)$b['id'] ?>/run" data-confirm="<?= $a === 'status' ? '' : h(ucfirst($a) . ' ' . $b['name'] . ' now?') ?>">
        <?= csrf_field() ?><input type="hidden" name="action" value="<?= $a ?>">
        <button class="<?= $cls ?>"<?= $b['busy'] ? ' disabled title="An action is already queued or running"' : '' ?>><?= $ic ?> <?= $lbl ?></button>
      </form>
    <?php endforeach; ?>
  </div>

  <?php include __DIR__ . '/_stats.php'; ?>

  <div class="kv">
    <span>Schedules</span>
    <span>
      <?php if (!$b['schedules']): ?><span class="muted">none — <a href="/bots/<?= (int)$b['id'] ?>">add one</a></span><?php endif; ?>
      <?php foreach ($b['schedules'] as $s): ?>
        <a class="chip<?= $s['is_preset'] ? ' preset' : '' ?>" href="/schedules/<?= (int)$s['id'] ?>"><?= h($s['name']) ?></a>
      <?php endforeach; ?>
      <?php if (!$b['schedules_enabled']): ?><span class="chip warn">paused</span><?php endif; ?>
    </span>
    <span>Next</span>
    <span>
      <?php if (!$b['upcoming'] || !$b['schedules_enabled']): ?><span class="muted">nothing in the next 3 days</span>
      <?php else: $n = $b['upcoming'][0]; ?>
        <span class="act <?= $n['action'] ?>"><?= ucfirst($n['action']) ?></span> <?= t($n['at']) ?>
      <?php endif; ?>
    </span>
    <span>Last</span>
    <span>
      <?php if ($j = $b['last_job']): ?>
        <span class="act <?= h($j['action']) ?>"><?= ucfirst($j['action']) ?></span> <span class="job-<?= h($j['status']) ?>"><?= h($j['status']) ?></span> · <?= t($j['finished_at'] ?? $j['created_at']) ?>
      <?php else: ?><span class="muted">no start/stop yet</span><?php endif; ?>
    </span>
  </div>
</article>
