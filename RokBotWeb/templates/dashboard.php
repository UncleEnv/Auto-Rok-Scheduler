<?php /** @var array $bots @var array $worker @var array $warhorn */ ?>
<div class="head">
  <h1>My bots</h1>
  <div class="row">
    <?php include __DIR__ . '/_worker.php'; ?>
    <a class="btn primary" href="/bots/new">＋ Add bot</a>
  </div>
</div>

<?php if (!$bots && empty($warhorn)): ?>
  <div class="panel glass center">
    <h2>No bots yet</h2>
    <p class="muted">Add the login of your bot service (auto-rok.pro or ROKBOT). The portal signs in for you and switches the bot on and off on your schedules. Running Warhorn on your own machine? Add it under Account, Servers.</p>
    <a class="btn primary" href="/bots/new">＋ Add your first bot</a>
  </div>
<?php endif; ?>

<?php if ($bots): ?>
  <h2 class="owner grp">Scheduler <span class="muted small">bots started and stopped by the portal (auto-rok.pro / rokbots.org)</span></h2>
  <div class="grid">
    <?php foreach ($bots as $b): $showOwner = false; include __DIR__ . '/_botcard.php'; endforeach; ?>
  </div>
<?php endif; ?>

<?php if (!empty($warhorn)): ?>
  <h2 class="owner grp">Warhorn <span class="muted small">bots on your servers</span></h2>
  <div class="grid">
    <?php foreach ($warhorn as $w): $showOwner = false; include __DIR__ . '/_warhorn_card.php'; endforeach; ?>
  </div>
<?php endif; ?>
