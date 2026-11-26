<div class="login glass">
  <img src="/assets/icon.svg" alt="" class="logo">
  <h1>RoK Bot <b>Portal</b></h1>
  <p class="muted">Sign in to manage your bots and schedules.</p>
  <form method="post" action="/login" autocomplete="on">
    <?= csrf_field() ?>
    <label>Username<input name="username" autocomplete="username" autocapitalize="none" required autofocus></label>
    <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
    <button class="primary wide">Sign in</button>
  </form>
  <p class="muted small">No account? Ask an administrator.</p>
</div>
