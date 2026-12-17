<?php /** @var array $w @var array $cmds @var bool $assisting @var array $owner @var ?array $cfg @var ?array $apply @var string $tab */
$bot = $w['bot'];
$base = '/warhorn/' . (int)$w['agent_id'] . '/' . $w['emu_key'];
$title = warhorn_title($w);
$pc = json_decode((string)$w['pc_json'], true);
$pc = is_array($pc) ? $pc : [];
$shotMs = wh_ms($w['shot_at']);
$dash = '<span class="muted">—</span>';
$busy = warhorn_busy($bot);

// ---- what the browser editor needs (never the 2Captcha key)
$boot = [
    'base' => $base, 'tab' => $tab, 'busy' => $busy, 'online' => (bool)$w['online'], 'botTitle' => $title,
    'bot' => $bot ? ['state' => $bot['state'] ?? null, 'character' => $bot['character'] ?? null, 'detail' => $bot['detail'] ?? null,
                     'lastActivity' => $bot['lastActivity'] ?? null, 'activity' => $bot['activity'] ?? [], 'marchesOut' => $bot['marchesOut'] ?? null, 'marchesTotal' => $bot['marchesTotal'] ?? null, 'allHomeAt' => $bot['allHomeAt'] ?? null] : null,
    'marches' => $w['marches'], 'timeline' => $w['timeline'], 'marchesAtMs' => (wh_ts($w['updated_at']) ?? time()) * 1000,
    'cityTasks' => WH_CITY_TASKS, 'config' => $bot['config'] ?? null, 'gameAccount' => $bot['gameAccount'] ?? null,
];
$notice = null;       // [text, withDiscard]
if ($cfg) {
    [$st, $stPaths] = wh_json_decode_keep((string)$cfg['settings_json']);
    if (is_array($st)) {
        [$pub] = wh_settings_public($st);
        $acc = json_decode((string)$cfg['account_json'], true);
        $acc = is_array($acc) ? $acc : [];
        $pj = $cfg['presets_json'] ? json_decode((string)$cfg['presets_json'], true) : null;
        $dj = $cfg['detected_json'] ? json_decode((string)$cfg['detected_json'], true) : null;
        // the 2Captcha key is an ACCOUNT setting (accounts.json captcha_api_key): only "set / not set" is known here, as a mask
        $boot += ['settings' => json_decode(wh_settings_encode($pub, $stPaths)), 'hasKey' => (string)($acc['captcha_api_key'] ?? '') !== '', 'version' => (int)$cfg['version'], 'source' => $cfg['source'],
                  'account' => $acc ?: new stdClass(), 'presets' => is_array($pj) ? $pj : null, 'detected' => is_array($dj) ? $dj : null];
        if ($cfg['source'] === 'portal' && $apply) {
            $res = wh_apply_result($apply['result_json']);
            if (in_array($apply['state'], ['queued', 'sent'], true)) $boot['pendingCmd'] = (int)$apply['id'];
            elseif ($apply['state'] === 'failed' || $apply['state'] === 'expired' || ($apply['state'] === 'done' && empty($res['ok']))) {
                $notice = ['Your last save was not applied by the server: ' . ($apply['state'] === 'expired' ? 'it did not pick the change up within 10 minutes.' : ($res['message'] ?? 'it refused the settings') . (isset($res['status']) ? ' (' . (int)$res['status'] . ')' : '')) . ' The settings shown are your unapplied edit.', true];
            }
        }
        if ($cfg['conflict_json']) $notice = ['While you edited, the server uploaded different settings (it was changed locally). Saving here would overwrite them - or take the server\'s version.', true];
    }
}
?>
<div class="head">
  <div>
    <h1><?= h($title) ?></h1>
    <div class="muted"><?= warhorn_chip($w) ?> <?= h((string)($w['emu']['name'] ?? $w['emu_key'])) ?>
      <?php if ($assisting): ?> · <span class="chip warn">assisting <?= h($w['owner_name']) ?></span><?php endif; ?></div>
  </div>
  <div class="row"><a class="btn ghost" href="/warhorn/<?= (int)$w['agent_id'] ?>/accounts">Manage accounts</a><a class="btn ghost" href="/warhorn/<?= (int)$w['agent_id'] ?>/diagnostics">Diagnostics</a><a class="btn ghost" href="/">‹ My bots</a></div>
</div>

<?php if ($notice): ?>
  <div class="wh-notice"><span><?= h($notice[0]) ?></span>
    <?php if ($notice[1]): ?><form method="post" action="<?= h($base) ?>/settings/discard"><?= csrf_field() ?><button class="ghost sm" data-confirm="Discard your unapplied edit?">Discard my edit</button></form><?php endif; ?></div>
<?php endif; ?>

<div class="wh-page" id="wh-editor">
<div class="wh-tabs" role="tablist" aria-label="Bot sections">
  <button type="button" role="tab" data-wh-tab="overview" aria-selected="true">Overview</button>
  <button type="button" role="tab" data-wh-tab="setup" aria-selected="false">March setup</button>
  <button type="button" role="tab" data-wh-tab="settings" aria-selected="false">Settings</button>
  <button type="button" role="tab" data-wh-tab="recs" aria-selected="false">Recommendations</button>
  <button type="button" role="tab" data-wh-tab="logs" aria-selected="false">Logs</button>
  <button type="button" role="tab" data-wh-tab="screenshot" aria-selected="false">Screenshot</button>
</div>

<!-- ============================================================ Overview -->
<div data-wh-panel="overview">
  <div class="wh-two">
    <section class="panel glass">
      <h2>Control</h2>
      <p><span class="state" data-wh-badge><?= warhorn_badge($w) ?></span><?= !empty($w['live']) ? ' <span class="chip preset" title="Live connection to the server (WebSocket)">live</span>' : '' ?>
        <span class="muted small">server seen <?= t(wh_utc($w['last_seen']), 'ago') ?></span></p>
      <div class="wh-bot" id="wh-botsum">
        <span>Character</span><span><?= !empty($bot['character']) ? h($bot['character']) : $dash ?></span>
        <span>State</span><span><?= !empty($bot['state']) ? h($bot['state']) : $dash ?></span>
        <span>Last activity</span><span class="wh-log"><?= !empty($bot['lastActivity']['text']) ? h($bot['lastActivity']['text']) . ' <span class="muted small">' . t(gmdate('Y-m-d H:i:s', strtotime((string)$bot['lastActivity']['at'])), 'ago') . '</span>' : $dash ?></span>
      </div>
      <div class="actions big">
        <?php foreach (['start' => ['▶', 'Start', 'go'], 'stop' => ['■', 'Stop now', 'halt'], 'stop_after_round' => ['⏹', 'Stop after round', 'ghost']] as $cmd => [$ic, $lbl, $cls]): ?>
          <form method="post" action="<?= h($base) ?>/cmd">
            <?= csrf_field() ?><input type="hidden" name="cmd" value="<?= $cmd ?>">
            <button class="<?= $cls ?>"<?= !$w['online'] ? ' disabled title="The server is offline"' : (in_array($cmd, $w['pending'], true) ? ' disabled title="Already queued"' : '') ?>><?= $ic ?> <?= $lbl ?></button>
          </form>
        <?php endforeach; ?>
      </div>
      <p class="muted small">Commands reach the server at once while it shows "live", otherwise with its next check-in (every few seconds while this page is open). A command it does not pick up within 10 minutes is dropped. <b>Stop now</b> stops at once; <b>Stop after round</b> finishes the current round first.</p>
    </section>
    <section class="panel glass">
      <h2>Farming · last 24 hours</h2>
      <?php include __DIR__ . '/_wh_stats.php'; ?>
      <p class="muted small">Account totals (all its governors). Reload the page for fresh numbers.</p>
    </section>
  </div>

  <div id="wh-marches"></div>
  <div id="wh-char"></div>
  <div id="wh-timeline"></div>

  <section class="panel glass wh-activity" id="wh-activity-card">
    <h2>Activity</h2>
    <div id="wh-activity"><?= warhorn_activity_html($bot['activity'] ?? []) ?></div>
    <p class="muted small">What the bot did lately, newest first. Updates while this page is open.</p>
  </section>

  <div class="cols">
    <section class="panel glass">
      <h2>Details</h2>
      <div class="kv">
        <span>Config</span><span><?= !empty($bot['config']) ? h($bot['config']) : $dash ?></span>
        <span>Mode</span><span><?= !empty($bot['mode']) ? h($bot['mode']) : $dash ?></span>
        <span>All home</span><span><?= !empty($bot['allHomeAt']) ? t(gmdate('Y-m-d H:i:s', strtotime($bot['allHomeAt']))) : $dash ?></span>
        <span>Today</span>
        <span><?php if ($bot && !empty($bot['gainsToday'])): foreach ($bot['gainsToday'] as $k => $n): ?><span class="chip"><?= h((string)$k) ?> <?= h(compact_num((int)$n)) ?></span><?php endforeach; else: ?><?= $dash ?><?php endif; ?></span>
        <span>Emulator</span><span><?= h((string)($w['emu']['name'] ?? $w['emu_key'])) ?><?= !empty($w['emu']['adb']) ? ' <span class="muted small">' . h($w['emu']['adb']) . '</span>' : '' ?></span>
        <span>Server</span><span><?= h($w['agent_name']) ?><?= !empty($pc['host']) ? ' <span class="muted small">' . h($pc['host']) . '</span>' : '' ?><?= $w['version'] ? ' <span class="chip">Warhorn ' . h($w['version']) . '</span>' : '' ?></span>
        <span>Updated</span><span><?= t(wh_utc($w['updated_at']), 'ago') ?></span>
      </div>
    </section>
    <?php if ($cmds): ?>
    <section class="panel glass">
      <h2>Recent commands</h2>
      <table class="tbl">
        <tr><th>Command</th><th>State</th><th>Result</th><th>By</th><th>When</th></tr>
        <?php foreach ($cmds as $c): $res = wh_apply_result($c['result_json']); ?>
          <tr>
            <td><b><?= h($c['cmd']) ?></b></td>
            <td><span class="chip<?= in_array($c['state'], ['failed', 'expired'], true) ? ' warn' : '' ?>"><?= h($c['state']) ?></span></td>
            <td><?php if (!empty($res['applied'])): ?><?= h((string)$res['applied']) ?><?= !empty($res['pendingRestart']) ? ' (next start: ' . h(implode(', ', $res['pendingRestart'])) . ')' : '' ?><?php elseif (!empty($res['message'])): ?><?= h((string)$res['message']) ?><?php else: ?><span class="muted">—</span><?php endif; ?></td>
            <td><?= h((string)$c['who']) ?></td>
            <td><?= t($c['created_at'], 'ago') ?></td>
          </tr>
        <?php endforeach; ?>
      </table>
    </section>
    <?php endif; ?>
  </div>
</div>

<!-- ============================================================ March setup / Settings (rendered by warhorn.js from #wh-boot) -->
<div data-wh-panel="setup" hidden><div id="wh-setup"></div></div>
<div data-wh-panel="settings" hidden><div id="wh-settings"></div></div>
<div id="wh-savebar" aria-live="polite"></div>

<!-- ============================================================ Recommendations + META guide (wh-recs.js / wh-meta.js) -->
<div data-wh-panel="recs" hidden><div id="wh-recs"></div></div>

<!-- ============================================================ Logs: the technical log (wh-logs.js); the friendly feed is Overview > Activity -->
<div data-wh-panel="logs" hidden><div id="wh-logs"></div></div>

<!-- ============================================================ Screenshot -->
<div data-wh-panel="screenshot" hidden>
<section class="panel glass shot" data-wh-shot="<?= h($base) ?>" data-shot-ms="<?= $shotMs ?>">
  <div class="head">
    <h2>Latest screenshot</h2>
    <form method="post" action="<?= h($base) ?>/cmd" class="row">
      <?= csrf_field() ?><input type="hidden" name="cmd" value="screenshot">
      <span class="muted small shot-stamp"><?= t(wh_utc($w['shot_at'])) ?></span>
      <button class="ghost"<?= !$w['online'] ? ' disabled title="The server is offline"' : '' ?>>⟳ Refresh</button>
    </form>
  </div>
  <p class="shot-msg small" hidden></p>
  <img class="shot-img" alt="Latest screenshot of <?= h($title) ?>"<?= $shotMs ? ' src="' . h($base) . '/shot.jpg?v=' . $shotMs . '"' : ' hidden' ?>>
  <p class="muted small shot-none"<?= $shotMs ? ' hidden' : '' ?>>No screenshot yet - press Refresh. The server takes a read-only screen capture of the emulator (no taps).</p>
</section>
</div>
</div>

<script type="application/json" id="wh-boot"><?= json_encode($boot, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE) ?></script>
<link rel="stylesheet" href="/assets/wh-views.css?v=<?= APP_VERSION ?>">
<link rel="stylesheet" href="/assets/wh-recs.css?v=<?= APP_VERSION ?>">
<script src="/assets/warhorn.js?v=<?= APP_VERSION ?>" defer></script>
<script src="/assets/wh-data.js?v=<?= APP_VERSION ?>" defer></script>
<script src="/assets/wh-char.js?v=<?= APP_VERSION ?>" defer></script>
<script src="/assets/wh-recs.js?v=<?= APP_VERSION ?>" defer></script>
<script src="/assets/wh-meta.js?v=<?= APP_VERSION ?>" defer></script>
<link rel="stylesheet" href="/assets/wh-diag.css?v=<?= APP_VERSION ?>">
<script src="/assets/wh-logs.js?v=<?= APP_VERSION ?>" defer></script>
