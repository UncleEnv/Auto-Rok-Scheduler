<?php /** @var bool $preset @var int $forUser */ ?>
<div class="panel glass narrow">
  <h1><?= $preset ? 'New kingdom preset' : 'New schedule' ?></h1>
  <form method="post" action="/schedules/save" class="form">
    <?= csrf_field() ?>
    <input type="hidden" name="preset" value="<?= $preset ? 1 : 0 ?>">
    <?php if ($forUser): ?><input type="hidden" name="for_user" value="<?= $forUser ?>">
      <p class="chip warn">Creating for <?= h((string)val('SELECT display_name FROM users WHERE id = ?', [$forUser])) ?></p><?php endif; ?>
    <label>Name<input name="name" required maxlength="120" placeholder="<?= $preset ? 'e.g. Baulur offseason' : 'e.g. Night shift' ?>"></label>
    <?php if ($preset): ?><label>Kingdom<input name="kingdom" maxlength="32" placeholder="e.g. 2217"></label><?php endif; ?>
    <label>Description <span class="muted small">(optional)</span><textarea name="description" rows="2"></textarea></label>
    <div class="row end"><a class="btn ghost" href="/schedules">Cancel</a><button class="primary">Create</button></div>
  </form>
</div>
