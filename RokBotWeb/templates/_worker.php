<?php /** @var array $worker */ ?>
<span class="worker <?= $worker['online'] ? 'ok' : 'down' ?>" id="worker"
      title="<?= $worker['online'] ? 'The bot runner is online and checking schedules.' : 'The bot runner is not responding — schedules will not run until it is back.' ?>">
  <i></i><?= $worker['online'] ? 'Runner online' : 'Runner offline' ?>
</span>
