<?php /** @var array $s @var array $entries @var ?array $owner @var array $followers @var bool $canEdit @var array $attachBots */
$weekly = array_filter($entries, fn($e) => $e['kind'] === 'weekly');
$once = array_filter($entries, fn($e) => $e['kind'] === 'once' && $e['action'] !== 'event');
$events = array_filter($entries, fn($e) => $e['action'] === 'event');
$evBefore = (int)($s['event_stop_before'] ?? 45);
$evAfter = (int)($s['event_start_after'] ?? 140);
// An event stays listed until its default restart has passed.
$upcomingEvents = array_filter($events, fn($e) => strtotime($e['run_at_utc'] . ' UTC') + $evAfter * 60 > time());
$upcomingOnce = array_filter($once, fn($e) => $e['run_at_utc'] > now_utc());
$pastOnce = count($once) - count($upcomingOnce);
?>
<div class="head">
  <div>
    <h1><?= h($s['name']) ?></h1>
    <div class="muted">
      <?= $s['is_preset'] ? 'Kingdom preset' . ($s['kingdom'] ? ' · ' . h($s['kingdom']) : '') : 'Personal schedule of ' . h($owner['display_name'] ?? '?') ?>
      <?php if (!$s['is_preset'] && (int)$s['owner_id'] !== (int)current_user()['id']): ?> · <span class="chip warn">assisting</span><?php endif; ?>
    </div>
    <?php if ($s['description']): ?><p><?= nl2br(h($s['description'])) ?></p><?php endif; ?>
  </div>
  <?php if ($canEdit): ?>
  <form method="post" action="/schedules/<?= (int)$s['id'] ?>/delete" data-confirm="Delete &quot;<?= h($s['name']) ?>&quot;? Every bot following it stops doing so.">
    <?= csrf_field() ?><button class="danger ghost">Delete schedule</button>
  </form>
  <?php endif; ?>
</div>

<div class="cols">
  <section class="panel glass">
    <h2>Followed by</h2>
    <ul class="list">
      <?php foreach ($followers as $f): ?><li><a href="/bots/<?= (int)$f['id'] ?>"><?= h($f['name']) ?></a> <span class="muted small"><?= h($f['owner']) ?></span></li><?php endforeach; ?>
      <?php if (!$followers): ?><li class="muted">No bots<?= is_admin() ? '' : ' of yours' ?> yet.</li><?php endif; ?>
    </ul>
    <?php if ($attachBots): ?>
      <form method="post" class="inline" id="followform">
        <?= csrf_field() ?><input type="hidden" name="schedule_id" value="<?= (int)$s['id'] ?>">
        <select id="followbot" required>
          <?php foreach ($attachBots as $b): ?><option value="<?= (int)$b['id'] ?>"><?= h($b['name']) ?></option><?php endforeach; ?>
        </select>
        <button class="primary">Follow with this bot</button>
      </form>
      <script>document.getElementById('followform').addEventListener('submit', e => { e.target.action = '/bots/' + document.getElementById('followbot').value + '/attach'; });</script>
    <?php endif; ?>
  </section>

  <?php if ($canEdit): ?>
  <section class="panel glass">
    <h2>Add a time</h2>
    <form method="post" action="/schedules/<?= (int)$s['id'] ?>/entries" class="form entryform">
      <?= csrf_field() ?><input type="hidden" name="tz" class="tz-input">
      <div class="seg">
        <label><input type="radio" name="action" value="stop" checked> ■ Stop</label>
        <label><input type="radio" name="action" value="start"> ▶ Start</label>
      </div>
      <div class="seg">
        <label><input type="radio" name="kind" value="weekly" checked> Repeats</label>
        <label><input type="radio" name="kind" value="once"> One date</label>
      </div>
      <div class="row">
        <label>Time <span class="muted small tzhint"></span><input type="time" name="time" required></label>
        <label data-kind="once" hidden>Date<input type="date" name="date"></label>
      </div>
      <div data-kind="weekly" class="days">
        <?php foreach (DAY_NAMES as $iso => $n): ?><label><input type="checkbox" name="days[]" value="<?= $iso ?>"> <?= $n ?></label><?php endforeach; ?>
        <span class="muted small">none ticked = every day</span>
      </div>
      <label>Note <span class="muted small">(optional)</span><input name="note" maxlength="120"></label>
      <button class="primary">Add</button>
    </form>
  </section>
  <?php endif; ?>
</div>

<?php if ($canEdit && $s['is_preset']): ?>
<section class="panel glass">
  <h2>Build from event times</h2>
  <p class="muted">Paste a kingdom's published event times (UTC), one date per line: <code>26/11 02:00 11:15 22:15</code>. Every time becomes an event: a following bot <b>stops</b> before it and <b>starts</b> again after it — by default <?= minutes_label($evBefore) ?> before and <?= minutes_label($evAfter) ?> after (set under Details); each bot can change its own numbers on its page.</p>
  <form method="post" action="/schedules/<?= (int)$s['id'] ?>/generate" class="form">
    <?= csrf_field() ?>
    <textarea name="lines" rows="6" placeholder="26/11 02:00 11:15 22:15&#10;27/11 07:30 16:45 -" required></textarea>
    <div class="row">
      <label>Year of first line<input type="number" name="year" value="<?= gmdate('Y') ?>" min="2024" max="2100"></label>
    </div>
    <label class="check"><input type="checkbox" name="replace" value="1"> Replace this preset's existing events</label>
    <button class="primary">Build</button>
  </form>
</section>
<?php endif; ?>

<?php if ($weekly): ?>
<section class="panel glass">
  <h2>Repeating times</h2>
  <table class="tbl">
    <tr><th>Action</th><th>Time</th><th>Days</th><th>Note</th><?php if ($canEdit): ?><th></th><?php endif; ?></tr>
    <?php foreach ($weekly as $e): ?>
      <tr class="<?= $e['enabled'] ? '' : 'off' ?>">
        <td><span class="act <?= $e['action'] ?>"><?= ucfirst($e['action']) ?></span></td>
        <td><span class="wk" data-time="<?= h($e['time_utc']) ?>" data-days="<?= (int)$e['days'] ?>"><?= substr($e['time_utc'], 0, 5) ?> UTC</span></td>
        <td><span class="wkdays" data-time="<?= h($e['time_utc']) ?>" data-days="<?= (int)$e['days'] ?>"><?= h(days_label((int)$e['days'])) ?></span></td>
        <td class="muted"><?= h($e['note']) ?></td>
        <?php if ($canEdit): ?><td class="row end"><?php include __DIR__ . '/_entrybtns.php'; ?></td><?php endif; ?>
      </tr>
    <?php endforeach; ?>
  </table>
</section>
<?php endif; ?>

<?php if ($events): ?>
<section class="panel glass">
  <h2>Events <span class="muted small"><?= count($upcomingEvents) ?> upcoming<?= count($events) - count($upcomingEvents) ? ' · ' . (count($events) - count($upcomingEvents)) . ' past (hidden)' : '' ?></span></h2>
  <p class="muted small">Stop and start shown with this preset's defaults (<?= minutes_label($evBefore) ?> before, <?= minutes_label($evAfter) ?> after). A bot with its own numbers moves accordingly.</p>
  <table class="tbl dated">
    <tr><th>Event</th><th>Stop</th><th>Start</th><?php if ($canEdit): ?><th></th><?php endif; ?></tr>
    <?php foreach ($upcomingEvents as $e): [$stop, $start] = event_pair($e['run_at_utc'], $evBefore, $evAfter); ?>
      <tr class="<?= $e['enabled'] ? '' : 'off' ?>">
        <td><b><?= t($e['run_at_utc'], 'long') ?></b></td>
        <td><span class="act stop">Stop</span> <?= t($stop['at']->format('Y-m-d H:i:s'), 'time') ?></td>
        <td><span class="act start">Start</span> <?= t($start['at']->format('Y-m-d H:i:s'), 'datetime') ?></td>
        <?php if ($canEdit): ?><td class="row end"><?php include __DIR__ . '/_entrybtns.php'; ?></td><?php endif; ?>
      </tr>
    <?php endforeach; ?>
  </table>
</section>
<?php endif; ?>

<?php if ($once): ?>
<section class="panel glass">
  <h2>Dated times <span class="muted small"><?= count($upcomingOnce) ?> upcoming<?= $pastOnce ? " · $pastOnce past (hidden)" : '' ?></span></h2>
  <table class="tbl dated">
    <tr><th>Action</th><th>When</th><th>Note</th><?php if ($canEdit): ?><th></th><?php endif; ?></tr>
    <?php foreach ($upcomingOnce as $e): ?>
      <tr class="<?= $e['enabled'] ? '' : 'off' ?> <?= $e['action'] ?>">
        <td><span class="act <?= $e['action'] ?>"><?= ucfirst($e['action']) ?></span></td>
        <td><?= t($e['run_at_utc'], 'long') ?></td>
        <td class="muted"><?= h($e['note']) ?></td>
        <?php if ($canEdit): ?><td class="row end"><?php include __DIR__ . '/_entrybtns.php'; ?></td><?php endif; ?>
      </tr>
    <?php endforeach; ?>
  </table>
</section>
<?php endif; ?>

<?php if (!$entries): ?><div class="panel glass center muted">No times yet<?= $canEdit ? ' — add one above.' : '.' ?></div><?php endif; ?>

<?php if ($canEdit): ?>
<section class="panel glass narrow">
  <h2>Details</h2>
  <form method="post" action="/schedules/save" class="form">
    <?= csrf_field() ?><input type="hidden" name="id" value="<?= (int)$s['id'] ?>">
    <label>Name<input name="name" required maxlength="120" value="<?= h($s['name']) ?>"></label>
    <?php if ($s['is_preset']): ?><label>Kingdom<input name="kingdom" maxlength="32" value="<?= h($s['kingdom']) ?>"></label>
      <div class="row">
        <label>Default stop: minutes before each event<input type="number" name="event_stop_before" min="0" max="720" value="<?= $evBefore ?>"></label>
        <label>Default start: minutes after each event<input type="number" name="event_start_after" min="1" max="1440" value="<?= $evAfter ?>"></label>
      </div>
      <p class="muted small">Bots that set their own numbers keep them; all others move to the new defaults (times already past are not run).</p>
    <?php endif; ?>
    <label>Description<textarea name="description" rows="2"><?= h($s['description']) ?></textarea></label>
    <button class="primary">Save</button>
  </form>
</section>
<?php endif; ?>
