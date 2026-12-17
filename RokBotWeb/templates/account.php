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

<section class="panel glass" id="servers">
  <h2>Servers</h2>
  <p class="muted">A <b>server</b> is a machine that runs your emulators and the Warhorn agent. Pair it and its bots show up as Warhorn tiles under <a href="/">My bots</a>: you start, stop and configure them from here. The server connects out to this site (nothing to open on your network). Click <b>Add server</b>, then enter the code in Warhorn (tray icon, Pair with portal).</p>
  <?php if (!empty($newPairing)): ?>
    <div class="flash success">
      <p><b>Pairing code</b> - shown only this once, valid until <?= t($newPairing['expires']) ?> (10 minutes), usable once:</p>
      <div class="row">
        <input id="paircode" readonly value="<?= h(substr($newPairing['code'], 0, 4) . '-' . substr($newPairing['code'], 4)) ?>" style="width: 11em; font-size: 1.4rem; letter-spacing: .12em; text-align: center; font-family: ui-monospace, Consolas, monospace" aria-label="Pairing code">
        <button type="button" class="ghost sm" data-copy="paircode">Copy</button>
      </div>
    </div>
  <?php endif; ?>
  <?php if (!empty($agents)): ?>
    <table class="tbl">
      <tr><th>Server name</th><th>Last seen</th><th>Version</th><th>Emulators</th><th></th></tr>
      <?php foreach ($agents as $ag): $seen = wh_ts($ag['last_seen']); $on = $seen !== null && $seen > time() - AGENT_OFFLINE_AFTER; ?>
        <tr>
          <td>
            <form method="post" action="/account/servers/<?= (int)$ag['id'] ?>/rename" class="row" style="gap:6px">
              <?= csrf_field() ?>
              <input name="name" value="<?= h($ag['name']) ?>" maxlength="100" aria-label="Server name" style="max-width: 15em">
              <button class="ghost sm" title="Rename this server">Rename</button>
            </form>
          </td>
          <td><?php if ($seen === null): ?><span class="muted">never connected</span><?php else: ?><?= t(wh_utc($ag['last_seen']), 'ago') ?> <?= $on ? '<span class="chip">online</span>' : '<span class="chip warn">offline</span>' ?><?php endif; ?></td>
          <td><?= $ag['version'] ? h($ag['version']) : '<span class="muted">—</span>' ?></td>
          <td><?= (int)$ag['emus'] ?></td>
          <td class="row end">
            <a class="btn ghost sm" href="/warhorn/<?= (int)$ag['id'] ?>/accounts" title="Add, edit and remove the accounts (bot setups) of this server">Manage accounts</a>
            <a class="btn ghost sm" href="/warhorn/<?= (int)$ag['id'] ?>/diagnostics" title="Packet capture, storage, data link and static data of this server">Diagnostics</a>
            <form method="post" action="/account/servers/<?= (int)$ag['id'] ?>/remove" data-confirm="Remove server &quot;<?= h($ag['name']) ?>&quot;? Its bots disappear from the portal and the server is disconnected; pair it again to bring it back.">
              <?= csrf_field() ?><button class="ghost sm danger">Remove server</button>
            </form>
          </td>
        </tr>
      <?php endforeach; ?>
    </table>
  <?php else: ?>
    <p class="muted">No servers yet.</p>
  <?php endif; ?>
  <form method="post" action="/account/servers" class="inline">
    <?= csrf_field() ?>
    <button class="primary">＋ Add server</button>
  </form>
</section>

<section class="panel glass" id="tokens">
  <h2>API tokens</h2>
  <p class="muted">Let another app of yours (such as Warhorn) read every preset, your own schedules and your bots, including the Stop and Start times. A token is <b>read-only</b>: it can't change anything or press Start / Stop. Keep it secret like a password, and revoke it here if it leaks. The app sends it as <code>Authorization: Bearer &lt;token&gt;</code> to <code>/api/v1/…</code> on this site.</p>
  <?php if (!empty($newToken)): ?>
    <div class="flash success">
      <p><b>Token "<?= h($newToken['name']) ?>" created.</b> Copy it now: it is shown only this once, and the site keeps no copy.</p>
      <div class="row">
        <input id="newtoken" readonly value="<?= h($newToken['token']) ?>" style="flex: 1; min-width: 260px; font-family: ui-monospace, Consolas, monospace" aria-label="New API token">
        <button type="button" class="ghost sm" data-copy="newtoken">Copy</button>
      </div>
    </div>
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
