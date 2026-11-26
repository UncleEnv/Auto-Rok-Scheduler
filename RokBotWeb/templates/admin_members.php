<?php /** @var array $members */ $me = current_user(); ?>
<div class="head"><h1>Members</h1></div>

<div class="cols wide-left">
<section class="panel glass">
  <h2>Accounts</h2>
  <table class="tbl">
    <tr><th>Name</th><th>Username</th><th>Role</th><th>Bots</th><th>Zone</th><th>Last sign-in</th><th></th></tr>
    <?php foreach ($members as $m): ?>
      <tr class="<?= $m['active'] ? '' : 'off' ?>">
        <td><b><?= h($m['display_name']) ?></b><?= $m['active'] ? '' : ' <span class="chip warn">disabled</span>' ?></td>
        <td>@<?= h($m['username']) ?></td>
        <td><span class="chip<?= $m['role'] === 'admin' ? ' preset' : '' ?>"><?= h($m['role']) ?></span></td>
        <td><?= (int)$m['bots'] ?></td>
        <td class="muted small"><?= h($m['timezone']) ?></td>
        <td><?= t($m['last_login_at']) ?></td>
        <td class="row end">
          <button class="ghost sm" type="button" data-edit-member='<?= h(json_encode(['id' => (int)$m['id'], 'display_name' => $m['display_name'], 'role' => $m['role'], 'active' => (int)$m['active'], 'username' => $m['username']])) ?>'>Edit</button>
          <?php if ((int)$m['id'] !== (int)$me['id']): ?>
          <form method="post" action="/admin/members/<?= (int)$m['id'] ?>/delete" data-confirm="Delete <?= h($m['display_name']) ?> and all of their bots and schedules? This cannot be undone.">
            <?= csrf_field() ?><button class="ghost sm danger">Delete</button>
          </form>
          <?php endif; ?>
        </td>
      </tr>
    <?php endforeach; ?>
  </table>
</section>

<section class="panel glass" id="memberform">
  <h2 data-title-new="New account" data-title-edit="Edit account">New account</h2>
  <form method="post" action="/admin/members/save" class="form" autocomplete="off">
    <?= csrf_field() ?><input type="hidden" name="id" value="0">
    <label>Username <span class="muted small">— what they sign in with</span><input name="username" pattern="[A-Za-z0-9._\-]{3,64}" maxlength="64" autocapitalize="none" required></label>
    <label>Display name<input name="display_name" maxlength="100"></label>
    <label>Role
      <select name="role"><option value="member">Member — own bots and schedules only</option><option value="admin">Administrator — everything</option></select></label>
    <label data-edit-only hidden>Status<select name="active"><option value="1">Active</option><option value="0">Disabled (can't sign in; their bots' schedules pause)</option></select></label>
    <label>Password <span class="muted small" data-edit-only hidden>— leave empty to keep it</span>
      <span class="row"><input name="password" type="text" minlength="8" autocomplete="new-password" required><button type="button" class="ghost sm" data-genpw>Generate</button></span></label>
    <div class="row end"><button type="button" class="ghost" data-reset-member hidden>Cancel edit</button><button class="primary">Save</button></div>
  </form>
</section>
</div>
