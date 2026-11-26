<?php /** @var array $mine @var array $presets @var array $myBots */ ?>
<div class="head">
  <h1>Schedules</h1>
  <div class="row">
    <a class="btn primary" href="/schedules/new">＋ New schedule</a>
    <?php if (is_admin()): ?><a class="btn ghost" href="/schedules/new?preset=1">＋ New preset</a><?php endif; ?>
  </div>
</div>

<section class="panel glass">
  <h2>Kingdom presets</h2>
  <p class="muted">Made by administrators. Follow one with your bot and it stops and starts around the kingdom's events — no need to type the times yourself.</p>
  <table class="tbl">
    <tr><th>Preset</th><th>Kingdom</th><th>Moments</th><th>Next</th><th>Runs until</th><th>Bots</th></tr>
    <?php foreach ($presets as $s): ?>
      <tr>
        <td><a href="/schedules/<?= (int)$s['id'] ?>"><b><?= h($s['name']) ?></b></a></td>
        <td><?= h($s['kingdom'] ?? '—') ?></td>
        <td><?= (int)$s['entries'] ?></td>
        <td><?= t($s['next_at']) ?></td>
        <td><?= t($s['last_at'], 'date') ?></td>
        <td><?= (int)$s['followers'] ?></td>
      </tr>
    <?php endforeach; ?>
    <?php if (!$presets): ?><tr><td colspan="6" class="muted">No presets yet.</td></tr><?php endif; ?>
  </table>
</section>

<section class="panel glass">
  <h2>My schedules</h2>
  <table class="tbl">
    <tr><th>Schedule</th><th>Times</th><th>My bots following</th></tr>
    <?php foreach ($mine as $s): ?>
      <tr><td><a href="/schedules/<?= (int)$s['id'] ?>"><b><?= h($s['name']) ?></b></a></td><td><?= (int)$s['entries'] ?></td><td><?= (int)$s['followers'] ?></td></tr>
    <?php endforeach; ?>
    <?php if (!$mine): ?><tr><td colspan="3" class="muted">You have no schedules of your own. Make one, or follow a kingdom preset from your bot's page.</td></tr><?php endif; ?>
  </table>
</section>
