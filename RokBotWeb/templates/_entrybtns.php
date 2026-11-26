<?php /** @var array $e */ ?>
<form method="post" action="/entries/<?= (int)$e['id'] ?>/toggle"><?= csrf_field() ?><button class="ghost sm" title="<?= $e['enabled'] ? 'Switch this time off without deleting it' : 'Switch back on' ?>"><?= $e['enabled'] ? 'On' : 'Off' ?></button></form>
<form method="post" action="/entries/<?= (int)$e['id'] ?>/delete" data-confirm="Remove this time?"><?= csrf_field() ?><button class="ghost sm danger" title="Remove">✕</button></form>
