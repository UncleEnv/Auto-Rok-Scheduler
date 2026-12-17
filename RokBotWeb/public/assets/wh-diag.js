// RoK Bot Portal - Warhorn "Diagnostics" of one bot server (Warhorn v2 Phase C, 2026-12-01). Server side: src/warhorn_diag.php.
// Port of Warhorn's Diagnostics view (capture, storage, agent link) + the static data / icons status. Reads the agent's `diagnostics` state block
// (GET <base>/status, every 5 s while open) and queues the server-level commands capture_start / capture_stop (per emulator), static_rebuild, icons_import
// (POST <base>/cmd, answered by the agent - the long ones when they are done). ADMINS additionally see the data service health subset
// (GET <base>/health) and the portal-wide storage (/wh/api/d/storage); both are never requested for members.
// SECURITY: everything from the bot server is untrusted - every interpolation goes through esc(); buttons address rows by data attributes only.
(() => {
  'use strict';
  const root = document.getElementById('whd-root');
  const bootEl = document.getElementById('whd-boot');
  if (!root || !bootEl) return;
  const base = root.dataset.base;
  const csrf = document.querySelector('meta[name=csrf]')?.content || '';
  let d = JSON.parse(bootEl.textContent || '{}');
  let skew = (d.serverNowMs || Date.now()) - Date.now();
  let health = null, storage = null, healthErr = null;
  let msg = null;                                  // {kind: ok|err|off, text}
  const busy = new Set();                          // 'capture_start:leidian1', 'static_rebuild', ...
  let fast = 0;                                    // poll quickly until this time (ms) after an action
  const esc = (s) => String(s ?? '').replace(/[&<>"'`]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
  const num = (n, dflt = 0) => (Number.isFinite(+n) ? +n : dflt);
  const nf = (n) => num(n).toLocaleString('en');
  const bytes = (n) => { n = num(n); if (n < 1024) return `${n} B`; const u = ['KB', 'MB', 'GB', 'TB']; let i = -1; do { n /= 1024; i++; } while (n >= 1024 && i < 3); return `${n.toFixed(n < 10 ? 1 : 0)} ${u[i]}`; };
  const nowMs = () => Date.now() + skew;
  const ms = (iso) => { const t = Date.parse(iso || ''); return Number.isNaN(t) ? null : t; };
  const ago = (t) => {
    if (t == null) return '-';
    const s = Math.max(0, Math.round((nowMs() - t) / 1000));
    if (s < 5) return 'just now';
    if (s < 90) return `${s} s ago`;
    if (s < 5400) return `${Math.round(s / 60)} min ago`;
    if (s < 172800) return `${Math.round(s / 3600)} h ago`;
    return `${Math.round(s / 86400)} days ago`;
  };
  const when = (iso) => { const t = ms(iso); return t == null ? '<span class="muted">-</span>' : `<span title="${esc(new Date(t).toLocaleString())}">${esc(ago(t))}</span>`; };
  const chip = (text, cls = '') => `<span class="chip${cls ? ' ' + cls : ''}">${esc(text)}</span>`;
  const kv = (rows) => `<dl class="whd-kv">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`;
  const MODE = { capturing: ['Capturing', 'preset'], manual: ['Capturing (started here)', 'preset'], grace: ['Winding down', ''], off: ['Off', ''], disabled: ['Disabled', 'warn'], error: ['Error', 'warn'], replay: ['Replay', ''] };

  const online = () => !!d.server?.online;
  const cmdBusy = (cmd, vm) => (d.commands || []).some((c) => c.cmd === cmd && (c.vm || '') === (vm || '') && ['queued', 'sent'].includes(c.state));

  function captureHtml() {
    const c = d.diag?.capture;
    if (!c) return `<p class="muted">The server has not reported its capture status yet${online() ? ' - it sends it about every 45 seconds' : ''}.</p>`;
    const vms = Array.isArray(c.vms) ? c.vms : [];
    const head = `<p class="muted small whd-note">Capture records the emulator's network traffic so the portal can read the game state without touching the screen. It runs by itself while a bot or the emulator is active (policy: <b>${esc(c.policy || 'emulator')}</b>) ${c.enabled === false ? '- <b>switched off on this server</b>' : ''}. You can start or stop it per emulator here; it is only allowed once an emulator has run ${esc(num(c.settleSeconds, 120))} s, because starting it while the emulator boots can hang it.</p>`;
    if (!vms.length) return head + '<p class="muted">This server reports no emulators.</p>';
    return head + `<div class="whd-vms">${vms.map((v) => {
      const mode = MODE[v.mode] || [String(v.mode || 'Off'), ''];
      const bk = (cmd) => `${cmd}:${v.vm}`;
      const startOff = !online() || busy.has(bk('capture_start')) || cmdBusy('capture_start', v.vm) || v.running || !v.vmRunning || c.enabled === false;
      const stopOff = !online() || busy.has(bk('capture_stop')) || cmdBusy('capture_stop', v.vm) || !v.running;
      return `<article class="whd-vm">
        <header><h3>${esc(v.vm)}</h3>${v.vmRunning ? chip('Emulator running') : chip('Emulator stopped', 'warn')}${chip(mode[0], v.running ? 'preset' : mode[1])}${v.botActive ? chip('Bot active') : ''}
          <span class="whd-sp"></span>
          <button type="button" class="go sm" data-act="capture_start" data-vm="${esc(v.vm)}"${startOff ? ' disabled' : ''}>▶ Start capture</button>
          <button type="button" class="halt sm" data-act="capture_stop" data-vm="${esc(v.vm)}"${stopOff ? ' disabled' : ''}>■ Stop capture</button></header>
        ${kv([
          ['Current file', v.file ? `<span class="mono">${esc(v.file)}</span>` : '<span class="muted">-</span>'],
          ['Captured', v.running || num(v.bytes) ? `${esc(bytes(v.bytes))} <span class="muted small">of this file / session</span>` : '<span class="muted">-</span>'],
          ['Last packet', when(v.lastPacketAt)],
          ['Last file change', when(v.lastRotationAt)],
          ['Connections', `${esc(nf(v.connections))} <span class="muted small">(${esc(nf(v.liveConnections))} live)</span>`],
          ['Messages decoded', esc(nf(v.decoded))],
          ['Raw files deleted', esc(nf(v.rawFilesDeleted))],
          ['Logged in', v.governor ? esc(v.governor) : '<span class="muted">-</span>'],
        ])}
        ${v.error ? `<p class="whd-err" role="alert">${esc(v.error)}</p>` : ''}
      </article>`;
    }).join('')}</div>`;
  }

  function storageHtml() {
    const s = d.diag?.storage;
    if (!s) return '<p class="muted">No figures from the server yet.</p>';
    return kv([
      ['Database', `${esc(bytes(s.dbBytes))}`],
      ['Rows', esc(nf(s.rows))],
      ['Retention', `${esc(num(s.retentionDays, 90))} days <span class="muted small">- older rows are deleted daily</span>`],
      ['Oldest record', s.oldest ? when(s.oldest) : '<span class="muted">-</span>'],
      ['Newest record', s.newest ? when(s.newest) : '<span class="muted">-</span>'],
    ]);
  }

  function linkHtml() {
    const o = d.diag?.outbox;
    if (!d.diag) return '<p class="muted">No figures from the server yet.</p>';
    if (!o) return '<p class="muted">Data forwarding is switched off on this server: its game data stays on the server and is not sent to the portal.</p>';
    return `<p class="muted small whd-note">Game data goes from the server to the portal in batches. <b>Waiting</b> = recorded on the server, not yet confirmed by the portal.</p>`
      + kv([
        ['Waiting to be sent', `${esc(nf(o.pendingBatches))} batches <span class="muted small">/ ${esc(nf(o.pendingRecords))} records / ${esc(bytes(o.pendingBytes))}</span>`],
        ['Oldest waiting', o.oldestAt ? when(o.oldestAt) : '<span class="muted">nothing waiting</span>'],
        ['Confirmed up to batch', esc(nf(o.ackedSeq))],
        ['Last confirmation', o.lastAckAt ? when(o.lastAckAt) : '<span class="muted">-</span>'],
        ['Dropped (outbox full)', num(o.droppedRecords) ? `<span class="whd-bad">${esc(nf(o.droppedRecords))} records / ${esc(nf(o.droppedBatches))} batches</span>` : '0'],
      ]) + (o.lastError ? `<p class="whd-err" role="alert">Last problem: ${esc(o.lastError)}</p>` : '');
  }

  function dataHtml() {
    const s = d.diag?.static, i = d.diag?.icons;
    if (!s && !i) return '<p class="muted">No figures from the server yet.</p>';
    const stBusy = !online() || busy.has('static_rebuild') || s?.state === 'running' || cmdBusy('static_rebuild', '');
    const icBusy = !online() || busy.has('icons_import') || i?.state === 'running' || cmdBusy('icons_import', '');
    const state = (x) => (x?.state === 'running' ? chip('Running…', 'preset') : x?.state === 'failed' ? chip('Last run failed', 'warn') : x?.state === 'done' ? chip('Last run finished') : '');
    const serverCopy = d.admin && health?.available && health.static ? ` <span class="muted small">· portal data service: ${esc(health.static.gameClient || '?')}, generated ${when(health.static.generatedAt)}</span>` : '';
    return `<div class="whd-two">
      <section class="whd-sub"><h3>Static game data ${s?.available ? (s.upToDate ? chip('Up to date') : chip('Out of date', 'warn')) : chip('Not built', 'warn')} ${state(s)}</h3>
        <p class="muted small whd-note">Gear, talents, skills and chests, read from the Rise of Kingdoms PC client on the bot server. Rebuilding takes a few minutes.</p>
        ${s ? kv([
          ['Game client', esc(s.gameClient || '-') + (s.installedClient && s.installedClient !== s.gameClient ? ` <span class="muted small">(installed: ${esc(s.installedClient)})</span>` : '')],
          ['Generated', s.generatedAt ? when(s.generatedAt) : '<span class="muted">-</span>'],
          ['Generator version', esc(s.generatorVersion ?? '-')],
        ]) : ''}
        ${s?.error ? `<p class="whd-err" role="alert">${esc(s.error)}</p>` : ''}
        <div class="whd-acts"><button type="button" class="ghost" data-act="static_rebuild"${stBusy ? ' disabled' : ''}>${s?.state === 'running' ? 'Rebuilding…' : '⟳ Rebuild static data'}</button></div>
        <p class="muted small whd-note">This updates <b>this bot server only</b>. The portal's own data service keeps a separate copy of the static data${serverCopy || ' (updated by an administrator)'}.</p>
      </section>
      <section class="whd-sub"><h3>Game icons ${i?.available ? chip('Installed') : chip('Not imported', 'warn')} ${state(i)}</h3>
        <p class="muted small whd-note">Commander, item and resource pictures for Warhorn on the bot server, extracted from the game client.</p>
        ${i ? kv([['Icon set', esc(i.version ? String(i.version).slice(0, 19).replace('T', ' ') : '-')], ['Game version', esc(i.gameVersion ?? '-')]]) : ''}
        ${i?.error ? `<p class="whd-err" role="alert">${esc(i.error)}</p>` : ''}
        <div class="whd-acts"><button type="button" class="ghost" data-act="icons_import"${icBusy ? ' disabled' : ''}>${i?.state === 'running' ? 'Importing…' : '⟳ Import icons'}</button></div>
      </section></div>`;
  }

  function recentHtml() {
    const l = d.commands || [];
    if (!l.length) return '<p class="muted">Nothing yet.</p>';
    return `<ul class="whd-recent">${l.map((c) => {
      const cls = c.state === 'failed' || c.state === 'expired' ? 'warn' : c.state === 'done' ? '' : 'preset';
      return `<li><b>${esc(c.label)}${c.vm ? ' · ' + esc(c.vm) : ''}</b> ${chip(c.state === 'sent' ? 'running' : c.state, cls)} <span class="muted small">${esc(ago(c.atMs))}</span>${c.message ? ` <span>${esc(c.message)}</span>` : ''}</li>`;
    }).join('')}</ul>`;
  }

  function adminHtml() {
    if (!d.admin) return '';
    const ok = (b) => (b === true ? chip('OK') : b === false ? chip('Problem', 'warn') : chip('Unknown'));
    let h;
    if (healthErr) h = `<p class="whd-err" role="alert">${esc(healthErr)}</p>`;
    else if (!health) h = '<p class="muted">Loading…</p>';
    else if (!health.available) h = `<p class="muted">${esc(health.message || 'The data service is not available.')}</p>`;
    else {
      const stalled = health.ingest?.stalled || [];
      h = kv([
        ['Service', `${ok(health.ok)} <span class="muted small">v${esc(health.version || '?')}</span>`],
        ['Database', `${ok(health.db?.ok)} <span class="muted small">${esc(health.db?.provider || '')} · schema ${esc(health.db?.schema || '?')}</span>${health.db?.error ? ` <span class="whd-bad">${esc(health.db.error)}</span>` : ''}`],
        ['Time zones', `${ok(health.tz?.ok)} <span class="muted small">${esc(health.tz?.mode || '')} ${esc(health.tz?.via || '')}</span>`],
        ['Retention', `${health.retention?.enabled ? chip('On') : chip('Off', 'warn')} <span class="muted small">last run</span> ${health.retention?.lastRun ? when(health.retention.lastRun) : '<span class="muted">never</span>'}${health.retention?.lastRunRows != null ? ` <span class="muted small">(${esc(nf(health.retention.lastRunRows))} rows)</span>` : ''}${health.retention?.error ? ` <span class="whd-bad">${esc(health.retention.error)}</span>` : ''}`],
        ['Ingest', stalled.length ? `<span class="whd-bad">${stalled.length} stalled server${stalled.length === 1 ? '' : 's'}</span>${health.ingest?.thisAgentStalled ? ' (including this one)' : ''}` : chip('No stalled servers')],
      ]) + (stalled.length ? `<ul class="whd-recent">${stalled.map((x) => `<li>Server #${esc(x.agentId)}: ${esc(x.error || 'stalled')} <span class="muted small">(${esc(x.failures)} failures)</span></li>`).join('')}</ul>` : '');
    }
    const s = storage;
    const sh = s ? kv([['Database (all servers)', esc(bytes(s.dbBytes))], ['Rows', esc(nf(Object.values(s.rows || {}).reduce((a, b) => a + num(b), 0)))], ['Retention', `${esc(num(s.retentionDays, 90))} days`],
      ['Oldest record', s.oldest ? when(s.oldest) : '<span class="muted">-</span>'], ['Newest record', s.newest ? when(s.newest) : '<span class="muted">-</span>']]) : '<p class="muted">Loading…</p>';
    return `<section class="panel glass" id="whd-admin"><div class="whd-top"><h2>Portal data service</h2>${chip('Administrators only', 'preset')}</div>
      <div class="whd-two"><div><h3>Health</h3>${h}</div><div><h3>Storage</h3>${sh}</div></div></section>`;
  }

  function render() {
    const sv = d.server || {};
    const m = msg ? `<div class="whd-msg ${esc(msg.kind)}" role="${msg.kind === 'err' ? 'alert' : 'status'}">${esc(msg.text)}</div>` : '';
    const offline = !online() ? `<div class="whd-msg off" role="status">The server is offline - what you see is the last it reported${d.diagAtMs ? ' ' + esc(ago(d.diagAtMs)) : ''}, and actions are disabled.</div>` : '';
    const focus = root.contains(document.activeElement) ? document.activeElement.closest('[data-act]') : null;
    const fk = focus ? `${focus.dataset.act}|${focus.dataset.vm || ''}` : null;
    root.innerHTML = `${m}${offline}
      <section class="panel glass"><div class="whd-top"><h2>${esc(sv.name || 'Server')}</h2>${online() ? chip('Online', 'preset') : chip('Offline', 'warn')}${sv.live ? chip('live') : ''}${sv.version ? chip('Warhorn ' + sv.version) : ''}
        <span class="whd-sp"></span><span class="muted small">Figures reported ${d.diagAtMs ? esc(ago(d.diagAtMs)) : '-'} · refreshed every few seconds</span></div></section>
      <section class="panel glass"><h2>Packet capture</h2>${captureHtml()}</section>
      <div class="whd-two wide"><section class="panel glass"><h2>Local storage</h2>${storageHtml()}</section><section class="panel glass"><h2>Data link to the portal</h2>${linkHtml()}</section></div>
      <section class="panel glass"><h2>Static data and icons</h2>${dataHtml()}</section>
      ${adminHtml()}
      <section class="panel glass"><h2>Recent actions</h2>${recentHtml()}</section>`;
    if (fk) {
      const [a, vm] = fk.split('|');
      const sel = `[data-act="${a}"]${vm ? `[data-vm="${vm}"]` : ''}`;
      root.querySelector(sel)?.focus();
    }
  }

  async function act(cmd, vm) {
    const key = vm ? `${cmd}:${vm}` : cmd;
    if (busy.has(key)) return;
    busy.add(key); msg = null; render();
    try {
      const res = await fetch(`${base}/cmd`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, Accept: 'application/json' }, body: JSON.stringify(vm ? { cmd, vm } : { cmd }) });
      const j = await res.json().catch(() => null);
      msg = res.ok && j?.ok ? { kind: 'ok', text: j.message || 'Queued.' } : { kind: 'err', text: j?.message || 'The portal could not queue that.' };
      fast = Date.now() + 120000;
    } catch { msg = { kind: 'err', text: 'The portal could not be reached.' }; }
    busy.delete(key);
    await refresh();
  }

  async function refresh() {
    try {
      const res = await fetch(`${base}/status`, { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
      if (res.ok) { d = await res.json(); skew = (d.serverNowMs || Date.now()) - Date.now(); }
    } catch { /* keep what we have */ }
    render();
  }

  async function loadAdmin() {
    if (!d.admin) return;
    try {
      const r = await fetch(`${base}/health`, { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
      health = r.ok ? await r.json() : null;
      healthErr = r.ok ? null : 'The health check could not be read.';
    } catch { healthErr = 'The health check could not be read.'; }
    try {
      const r = await fetch('/wh/api/d/storage', { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
      storage = r.ok ? await r.json() : null;
    } catch { storage = null; }
    render();
  }

  root.addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-act]');
    if (!b || b.disabled) return;
    act(b.dataset.act, b.dataset.vm || '');
  });

  render();
  loadAdmin();
  let lastAdmin = Date.now();
  setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    refresh();
    if (d.admin && Date.now() - lastAdmin > 30000) { lastAdmin = Date.now(); loadAdmin(); }
  }, 4000);
  setInterval(() => { if (Date.now() < fast && document.visibilityState === 'visible') refresh(); }, 1500);
})();
