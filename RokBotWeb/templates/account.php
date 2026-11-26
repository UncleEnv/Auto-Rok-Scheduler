<?php $u = current_user(); ?>
<div class="cols">
<section class="panel glass">
  <h1><?= h($u['display_name']) ?></h1>
  <div class="kv">
    <span>Username</span><span>@<?= h($u['username']) ?></span>
    <span>Role</span><span><?= h($u['role']) ?></span>
    <span>Your time zone</span><span><span id="tzdetected"><?= h($u['timezone']) ?></span> <span class="muted small">— detected from this browser, updated automatically when you travel</span></span>
    <span>Member since</span><span><?= t($u['created_at'], 'date') ?></span>
  </div>
  <p class="muted small">Schedules are stored in UTC (game time). Every time on this site is shown in your local zone; the <b>Local / UTC</b> switch at the top shows the raw UTC instead.</p>
</section>
<section class="panel glass">
  <h2>Change password</h2>
  <form method="post" action="/account/password" class="form">
    <?= csrf_field() ?>
    <label>Current password<input type="password" name="current" autocomplete="current-password" required></label>
    <label>New password<input type="password" name="new" minlength="8" autocomplete="new-password" required></label>
    <label>New password again<input type="password" name="again" minlength="8" autocomplete="new-password" required></label>
    <button class="primary">Change</button>
  </form>
</section>
</div>
