<?php /** @var array $bot @var array $available @var array $log @var array $jobs @var bool $assisting */ ?>
<div class="head">
  <div>
    <h1><?= h($bot['name']) ?></h1>
    <div class="muted"><?= service_label($bot['service']) ?> · <?= h($bot['login']) ?>
      <?php if ($assisting): ?> · <span class="chip warn">assisting <?= h($bot['owner_name']) ?></span><?php endif; ?></div>
  </div>
  <div class="row">
    <a class="btn ghost" href="/bots/<?= (int)$bot['id'] ?>/edit">Edit</a>
    <form method="post" action="/bots/<?= (int)$bot['id'] ?>/delete" data-confirm="Delete <?= h($bot['name']) ?>? Its schedule links and log go too.">
      <?= csrf_field() ?><button class="danger ghost">Delete</button>
    </form>
  </div>
</div>

<div class="cols">
  <section class="panel glass">
    <h2>Control</h2>
    <p><span class="state" data-state-for="<?= (int)$bot['id'] ?>"><?= state_badge($bot['state'], $bot['state_message']) ?></span>
      <span class="muted small">checked <?= t($bot['state_at']) ?></span></p>
    <?php if ($bot['state_message'] && $bot['state'] === 'error'): ?><p class="flash error"><?= h($bot['state_message']) ?></p><?php endif; ?>
    <div class="actions big" data-bot="<?= (int)$bot['id'] ?>">
      <?php foreach (['start' => ['▶', 'Start now', 'go'], 'stop' => ['■', 'Stop now', 'halt'], 'status' => ['⟳', 'Check status', 'ghost']] as $a => [$ic, $lbl, $cls]): ?>
        <form method="post" action="/bots/<?= (int)$bot['id'] ?>/run" data-confirm="<?= $a === 'status' ? '' : h(ucfirst($a) . ' ' . $bot['name'] . ' now?') ?>">
          <?= csrf_field() ?><input type="hidden" name="action" value="<?= $a ?>">
          <button class="<?= $cls ?>"<?= $bot['busy'] ? ' disabled' : '' ?>><?= $ic ?> <?= $lbl ?></button>
        </form>
      <?php endforeach; ?>
    </div>
    <?php $b = $bot; include __DIR__ . '/_stats.php'; ?>
    <form method="post" action="/bots/<?= (int)$bot['id'] ?>/pause" class="pausebar">
      <?= csrf_field() ?>
      <?php if ($bot['schedules_enabled']): ?>
        <span>Schedules are <b class="ok">active</b>.</span><button class="ghost sm">Pause schedules</button>
      <?php else: ?>
        <span>Schedules are <b class="warn">paused</b> — nothing runs automatically.</span><button class="primary sm">Resume</button>
      <?php endif; ?>
    </form>
  </section>

  <section class="panel glass">
    <h2>Follows</h2>
    <?php if (!$bot['schedules']): ?><p class="muted">No schedules yet. Pick a kingdom preset or one of your own below.</p><?php endif; ?>
    <ul class="list">
      <?php foreach ($bot['schedules'] as $s): ?>
        <li>
          <a href="/schedules/<?= (int)$s['id'] ?>"><?= h($s['name']) ?></a>
          <?php if ($s['is_preset']): ?><span class="chip preset">preset<?= $s['kingdom'] ? ' · ' . h($s['kingdom']) : '' ?></span><?php endif; ?>
          <form method="post" action="/bots/<?= (int)$bot['id'] ?>/detach" data-confirm="Stop following <?= h($s['name']) ?>?">
            <?= csrf_field() ?><input type="hidden" name="schedule_id" value="<?= (int)$s['id'] ?>"><button class="ghost sm">Remove</button>
          </form>
        </li>
        <?php if ($s['is_preset'] && $s['events'] > 0):
          $defB = (int)$s['event_stop_before']; $defA = (int)$s['event_start_after'];
          $tb = $s['stop_before'] !== null ? (int)$s['stop_before'] : null;
          $ta = $s['start_after'] !== null ? (int)$s['start_after'] : null;
          $custom = $tb !== null || $ta !== null; ?>
          <li class="timing">
            <form method="post" action="/bots/<?= (int)$bot['id'] ?>/timing" class="timingform" data-def-before="<?= $defB ?>" data-def-after="<?= $defA ?>" data-next-event="<?= $s['next_event'] ? gmdate('Y-m-d\TH:i:s\Z', strtotime($s['next_event'] . ' UTC')) : '' ?>">
              <?= csrf_field() ?><input type="hidden" name="schedule_id" value="<?= (int)$s['id'] ?>">
              <div class="tm-head">
                <span class="tm-title">Timing around each event</span>
                <?= $custom ? '<span class="chip warn">custom</span>' : '<span class="chip">preset default</span>' ?>
              </div>
              <div class="tm-row">
                <label><span class="act stop">Stop</span>
                  <input type="number" name="stop_before" min="0" max="720" step="1" value="<?= $tb ?? $defB ?>" aria-label="Stop, minutes before each event"> <span>min before</span></label>
                <span class="tm-event">event</span>
                <label><span class="act start">Start</span>
                  <input type="number" name="start_after" min="1" max="1440" step="1" value="<?= $ta ?? $defA ?>" aria-label="Start, minutes after each event"> <span>min after</span></label>
              </div>
              <div class="tm-foot">
                <span class="tm-preview muted small"></span>
                <span class="row">
                  <?php if ($custom): ?><button class="ghost sm" name="reset" value="1" title="Back to <?= $defB ?> / <?= $defA ?> minutes">Reset</button><?php endif; ?>
                  <button class="primary sm">Save timing</button>
                </span>
              </div>
            </form>
          </li>
        <?php endif; ?>
      <?php endforeach; ?>
    </ul>
    <?php if ($available): ?>
      <form method="post" action="/bots/<?= (int)$bot['id'] ?>/attach" class="inline">
        <?= csrf_field() ?>
        <select name="schedule_id" required>
          <option value="">Add a schedule…</option>
          <?php $grp = null; foreach ($available as $s): $g = $s['is_preset'] ? 'Kingdom presets' : ($assisting ? $bot['owner_name'] . "'s schedules" : 'My schedules');
            if ($g !== $grp) { if ($grp) echo '</optgroup>'; echo '<optgroup label="' . h($g) . '">'; $grp = $g; } ?>
            <option value="<?= (int)$s['id'] ?>"><?= h($s['name']) ?><?= $s['kingdom'] ? ' (' . h($s['kingdom']) . ')' : '' ?></option>
          <?php endforeach; if ($grp) echo '</optgroup>'; ?>
        </select>
        <button class="primary">Follow</button>
      </form>
    <?php endif; ?>
    <p class="small"><a href="/schedules/new<?= $assisting ? '?for=' . (int)$bot['user_id'] : '' ?>">＋ Make a new schedule</a></p>

    <h3>Coming up (3 days)</h3>
    <?php if (!$bot['upcoming']): ?><p class="muted">Nothing.</p><?php endif; ?>
    <ul class="timeline">
      <?php foreach ($bot['upcoming'] as $n): ?>
        <li><span class="act <?= $n['action'] ?>"><?= ucfirst($n['action']) ?></span> <?= t($n['at']) ?> <span class="muted small"><?= h($n['schedule']) ?><?= $n['note'] ? ' · ' . h($n['note']) : '' ?></span></li>
      <?php endforeach; ?>
    </ul>
  </section>
</div>

<div class="cols">
  <section class="panel glass">
    <h2>Recent runs</h2>
    <table class="tbl">
      <tr><th>When</th><th>Action</th><th>From</th><th>Result</th></tr>
      <?php foreach ($jobs as $j): ?>
        <tr>
          <td><?= t($j['created_at']) ?></td>
          <td><?= ucfirst($j['action']) ?></td>
          <td class="muted"><?= match ($j['source']) { 'schedule' => 'schedule', 'auto' => 'stats refresh', default => h($j['who'] ?? 'manual') } ?></td>
          <td><span class="job-<?= h($j['status']) ?>"><?= h($j['status']) ?></span><?= $j['result_state'] ? ' → ' . h($j['result_state']) : '' ?>
            <?php if ($j['message']): ?><div class="muted small"><?= h($j['message']) ?></div><?php endif; ?></td>
        </tr>
      <?php endforeach; ?>
      <?php if (!$jobs): ?><tr><td colspan="4" class="muted">No runs yet.</td></tr><?php endif; ?>
    </table>
  </section>
  <section class="panel glass">
    <h2>Log</h2>
    <div class="log">
      <?php foreach ($log as $l): ?>
        <div class="lv-<?= h($l['level']) ?>"><?= t($l['ts'], 'time') ?> <?= h($l['message']) ?></div>
      <?php endforeach; ?>
      <?php if (!$log): ?><div class="muted">Empty.</div><?php endif; ?>
    </div>
  </section>
</div>
