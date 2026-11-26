<?php /** @var array $tokens @var ?array $newToken */ $u = current_user(); ?>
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

<section class="panel glass" id="tokens">
  <h2>API tokens</h2>
  <p class="muted">Let another app of yours (such as Warhorn) read every preset, your own schedules and your bots, including the Stop and Start times. A token is <b>read-only</b>: it can't change anything or press Start / Stop. Keep it secret like a password, and revoke it here if it leaks. The app sends it as <code>Authorization: Bearer &lt;token&gt;</code> to <code>/api/v1/…</code> on this site.</p>
  <?php if (!empty($newToken)): ?>
    <div class="flash success">
      <p><b>Token "<?= h($newToken['name']) ?>" created.</b> Copy it now: it is shown only this once, and the site keeps no copy.</p>
      <div class="row">
        <input id="newtoken" readonly value="<?= h($newToken['token']) ?>" style="flex: 1; min-width: 260px; font-family: ui-monospace, Consolas, monospace" aria-label="New API token">
        <button type="button" class="ghost sm" id="copytoken">Copy</button>
      </div>
    </div>
    <script>
      document.getElementById('copytoken').addEventListener('click', e => {
        const i = document.getElementById('newtoken');
        i.select();
        const done = () => { e.target.textContent = 'Copied'; };
        if (navigator.clipboard) navigator.clipboard.writeText(i.value).then(done, () => { document.execCommand('copy'); done(); });
        else { document.execCommand('copy'); done(); }
      });
    </script>
  <?php endif; ?>
  <?php if ($tokens): ?>
    <table class="tbl">
      <tr><th>Name</th><th>Token</th><th>Created</th><th>Last used</th><th></th></tr>
      <?php foreach ($tokens as $tk): ?>
        <tr>
          <td><b><?= h($tk['name']) ?></b></td>
          <td><code><?= h($tk['token_prefix']) ?>…</code></td>
          <td><?= t($tk['created_at']) ?></td>
          <td><?= $tk['last_used_at'] ? t($tk['last_used_at'], 'ago') : '<span class="muted">never</span>' ?></td>
          <td class="row end">
            <form method="post" action="/account/tokens/<?= (int)$tk['id'] ?>/revoke" data-confirm="Revoke &quot;<?= h($tk['name']) ?>&quot;? Anything still using it is refused from now on.">
              <?= csrf_field() ?><button class="ghost sm danger">Revoke</button>
            </form>
          </td>
        </tr>
      <?php endforeach; ?>
    </table>
  <?php else: ?>
    <p class="muted">No tokens yet.</p>
  <?php endif; ?>
  <form method="post" action="/account/tokens" class="inline">
    <?= csrf_field() ?>
    <input name="name" maxlength="100" placeholder="Name, e.g. Warhorn" aria-label="Token name" style="flex: 1" required>
    <button class="primary">Create token</button>
  </form>
</section>
