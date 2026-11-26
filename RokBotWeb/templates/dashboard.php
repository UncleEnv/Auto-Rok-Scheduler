<?php /** @var array $bots @var array $worker */ ?>
<div class="head">
  <h1>My bots</h1>
  <div class="row">
    <?php include __DIR__ . '/_worker.php'; ?>
    <a class="btn primary" href="/bots/new">＋ Add bot</a>
  </div>
</div>

<?php if (!$bots): ?>
  <div class="panel glass center">
    <h2>No bots yet</h2>
    <p class="muted">Add the login of your bot service (auto-rok.pro or ROKBOT). The portal signs in for you and switches the bot on and off on your schedules.</p>
    <a class="btn primary" href="/bots/new">＋ Add your first bot</a>
  </div>
<?php endif; ?>

<div class="grid">
  <?php foreach ($bots as $b): $showOwner = false; include __DIR__ . '/_botcard.php'; endforeach; ?>
</div>
