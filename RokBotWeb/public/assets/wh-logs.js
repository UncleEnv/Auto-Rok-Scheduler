// RoK Bot Portal - Warhorn bot page: "Logs" tab (Warhorn v2 Phase C, 2026-12-01). The TECHNICAL log of the bot's configuration on the bot server
// (Warhorn's account Logs tab); the friendly feed stays on Overview > Activity. Server side: src/warhorn_diag.php (GET <bot base>/logs), which queues the
// agent's `logs` command and answers {state: pending|done|failed|offline, lines:[{at, level, text}]}. The server already masks tokens / keys / passwords /
// addresses; this file only shows it. Fetch on first open + Refresh + auto-refresh every 10 s while the tab is visible (toggle), warn / error filter, copy.
// SECURITY: every line is untrusted text from the bot server - interpolated through esc() only; no inline handlers.
(() => {
  'use strict';
  const host = document.getElementById('wh-logs');
  if (!host) return;
  let boot = {};
  try { boot = JSON.parse(document.getElementById('wh-boot')?.textContent || '{}') || {}; } catch { boot = {}; }
  const base = typeof boot.base === 'string' ? boot.base : '';
  if (!base) { host.hidden = true; return; }
  const esc = (s) => String(s ?? '').replace(/[&<>"'`]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const EVERY = 10000;

  const ui = { level: 'all', lines: 200, auto: true, lines_: [], truncated: false, total: null, atMs: null, state: 'idle', message: '', copied: false, busy: false };
  let started = false, seq = 0, timer = null;

  const hms = (iso) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour12: false });
  };
  const textOf = () => ui.lines_.map((l) => `${hms(l.at)} ${String(l.level).toUpperCase().padEnd(5)} ${l.text}`).join('\n');

  function render() {
    const focus = host.contains(document.activeElement) ? document.activeElement.dataset?.whl : null;
    const keep = host.querySelector('.whl-log');
    const atBottom = !keep || keep.scrollHeight - keep.scrollTop - keep.clientHeight < 40;
    const lines = ui.lines_.map((l) => `<div class="whl-line lv-${esc(l.level)}"><span class="whl-t">${esc(hms(l.at))}</span><span class="whl-lv">${esc(l.level)}</span><span class="whl-x">${esc(l.text)}</span></div>`).join('');
    const note = ui.state === 'offline' || ui.state === 'failed' ? `<p class="whl-note warn" role="status">${esc(ui.message)}</p>` : '';
    const status = ui.busy && !ui.lines_.length ? 'Reading the log from the server…'
      : ui.atMs ? `Updated ${esc(new Date(ui.atMs).toLocaleTimeString([], { hour12: false }))} · ${ui.lines_.length} line${ui.lines_.length === 1 ? '' : 's'}${ui.truncated ? ' (older lines cut off to keep the answer small)' : ''}` : '';
    host.innerHTML = `<section class="panel glass whl">
      <div class="whl-head">
        <div><h2>Logs</h2><p class="muted small whl-sub">The technical log of this bot on the server, newest last. For a readable summary of what the bot did, see <b>Activity</b> on the Overview tab.</p></div>
      </div>
      <div class="whl-bar">
        <label class="whl-f"><span class="muted small">Show</span>
          <select data-whl="level" aria-label="Log level"><option value="all"${ui.level === 'all' ? ' selected' : ''}>Everything</option><option value="warn"${ui.level === 'warn' ? ' selected' : ''}>Warnings and errors</option></select></label>
        <label class="whl-f"><span class="muted small">Lines</span>
          <select data-whl="lines" aria-label="Number of lines">${[100, 200, 500].map((n) => `<option value="${n}"${ui.lines === n ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
        <label class="whl-f whl-chk"><input type="checkbox" data-whl="auto"${ui.auto ? ' checked' : ''}> <span>Auto-refresh (10 s)</span></label>
        <span class="whl-sp"></span>
        <button type="button" class="ghost" data-whl="refresh"${ui.busy ? ' disabled' : ''}>⟳ Refresh</button>
        <button type="button" class="ghost" data-whl="copy"${ui.lines_.length ? '' : ' disabled'}>${ui.copied ? 'Copied' : 'Copy'}</button>
      </div>
      ${note}
      <div class="whl-log mono" role="log" aria-label="Technical log" tabindex="0">${lines || `<p class="muted small whl-empty">${ui.busy ? 'Reading the log from the server…' : ui.state === 'offline' ? 'Nothing to show while the server is offline.' : ui.state === 'done' ? (ui.level === 'warn' ? 'No warnings or errors in the log.' : 'The log is empty.') : 'No log yet.'}</p>`}</div>
      <p class="muted small whl-status" aria-live="polite">${status}</p>
    </section>`;
    const el = host.querySelector('.whl-log');
    if (el && atBottom) el.scrollTop = el.scrollHeight;
    if (focus) host.querySelector(`[data-whl="${focus}"]`)?.focus();
  }

  const visible = () => {
    const p = host.closest('[data-wh-panel]');
    return !!p && !p.hidden && document.visibilityState === 'visible';
  };

  let lastReq = 0;   // the portal answers 429 to a second logs request within 3 s: wait here instead of showing an error
  async function load(silent = false, force = false) {
    if (ui.busy) return;
    const my = ++seq;
    ui.busy = true;
    if (!silent) render();
    const q = `lines=${ui.lines}&level=${ui.level}${force ? '&fresh=1' : ''}`;
    try {
      const gap = lastReq + 3200 - Date.now();
      if (gap > 0) await sleep(gap);
      lastReq = Date.now();
      let res = await fetch(`${base}/logs?${q}`, { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
      let j = await res.json().catch(() => null);
      for (let i = 0; res.ok && j?.state === 'pending' && i < 25 && my === seq; i++) {
        await sleep(i < 3 ? 600 : 1000);
        res = await fetch(`${base}/logs?id=${encodeURIComponent(j.id)}`, { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
        j = await res.json().catch(() => null);
      }
      if (my !== seq) return;
      if (!res.ok || !j) { ui.state = 'failed'; ui.message = j?.message || 'The portal could not read the log right now.'; }
      else if (j.state === 'done') {
        ui.state = 'done'; ui.lines_ = Array.isArray(j.lines) ? j.lines : []; ui.truncated = !!j.truncated; ui.total = j.total; ui.atMs = j.atMs || Date.now(); ui.message = '';
      } else if (j.state === 'pending') { ui.state = 'failed'; ui.message = 'The server did not answer in time - try Refresh again.'; }
      else { ui.state = j.state === 'offline' ? 'offline' : 'failed'; ui.message = j.message || 'The log could not be read.'; }
    } catch { if (my === seq) { ui.state = 'failed'; ui.message = 'The portal could not be reached.'; } }
    if (my === seq) { ui.busy = false; render(); }
  }

  function start() {
    if (started) return;
    started = true;
    load();
    timer = setInterval(() => { if (ui.auto && visible() && !ui.busy) load(true); }, EVERY);
  }

  async function copy() {
    const text = textOf();
    try { await navigator.clipboard.writeText(text); }
    catch {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0'; document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch { /* nothing else to try */ }
      ta.remove();
    }
    ui.copied = true; render();
    setTimeout(() => { ui.copied = false; render(); }, 1500);
  }

  host.addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-whl]');
    if (!b) return;
    if (b.dataset.whl === 'refresh') load(false, true);
    else if (b.dataset.whl === 'copy') copy();
  });
  host.addEventListener('change', (e) => {
    const t = e.target;
    if (!t?.dataset?.whl) return;
    if (t.dataset.whl === 'level') { ui.level = t.value === 'warn' ? 'warn' : 'all'; ui.busy = false; seq++; load(false, true); }
    else if (t.dataset.whl === 'lines') { ui.lines = [100, 200, 500].includes(+t.value) ? +t.value : 200; ui.busy = false; seq++; load(false, true); }
    else if (t.dataset.whl === 'auto') { ui.auto = !!t.checked; }
  });

  render();
  // warhorn.js shows the tab (data-wh-tab / data-wh-panel): start loading when it first becomes visible
  document.querySelectorAll('[data-wh-tab="logs"]').forEach((b) => b.addEventListener('click', () => setTimeout(() => { if (visible()) start(); }, 0)));
  const startIfVisible = () => { if (visible()) start(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startIfVisible); else startIfVisible();
  window.addEventListener('hashchange', () => setTimeout(startIfVisible, 0));
})();
