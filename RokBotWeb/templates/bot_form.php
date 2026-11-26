<?php /** @var ?array $bot @var array $owners @var int $forUser */ $svc = $bot['service'] ?? 'autorok'; ?>
<div class="panel glass narrow">
  <h1><?= $bot ? 'Edit ' . h($bot['name']) : 'Add a bot' ?></h1>
  <form method="post" action="/bots/save" class="form" autocomplete="off">
    <?= csrf_field() ?>
    <input type="hidden" name="id" value="<?= (int)($bot['id'] ?? 0) ?>">
    <?php if (!$bot && $owners): ?>
      <label>Owner
        <select name="owner_id">
          <?php foreach ($owners as $o): ?>
            <option value="<?= (int)$o['id'] ?>"<?= ($forUser ? $forUser === (int)$o['id'] : (int)$o['id'] === (int)current_user()['id']) ? ' selected' : '' ?>><?= h($o['display_name']) ?> (<?= h($o['username']) ?>)</option>
          <?php endforeach; ?>
        </select>
      </label>
    <?php endif; ?>
    <label>Name <span class="muted small">— anything, e.g. your governor name</span>
      <input name="name" required maxlength="100" value="<?= h($bot['name'] ?? '') ?>"></label>
    <label>Bot service
      <select name="service" id="service">
        <option value="autorok"<?= $svc === 'autorok' ? ' selected' : '' ?>>Auto-RoK (auto-rok.pro)</option>
        <option value="rokbots"<?= $svc === 'rokbots' ? ' selected' : '' ?>>ROKBOT (rokbots.org)</option>
      </select></label>
    <label>Login (username on that site)
      <input name="login" required maxlength="190" autocomplete="off" autocapitalize="none" value="<?= h($bot['login'] ?? '') ?>"></label>
    <label>Password <?php if ($bot): ?><span class="muted small">— leave empty to keep the current one</span><?php endif; ?>
      <input name="password" type="password" autocomplete="new-password" <?= $bot ? '' : 'required' ?>></label>
    <label data-show-for="rokbots">Site language <span class="muted small">— the bot reads English labels; keep EN</span>
      <select name="language"><?php foreach (['EN', 'VI', 'TR', 'PT'] as $l): ?><option<?= ($bot['language'] ?? 'EN') === $l ? ' selected' : '' ?>><?= $l ?></option><?php endforeach; ?></select></label>
    <p class="muted small">The password is stored encrypted and only used by the portal's runner to sign in to the bot site. If the login holds several game tabs, Start/Stop switches all of them.</p>
    <div class="row end">
      <a class="btn ghost" href="<?= $bot ? '/bots/' . (int)$bot['id'] : '/' ?>">Cancel</a>
      <button class="primary"><?= $bot ? 'Save' : 'Add bot' ?></button>
    </div>
  </form>
</div>
