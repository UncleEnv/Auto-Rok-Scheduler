// RoK Bot Portal — client side. Every time is rendered server-side in UTC with its ISO
// value attached; this script shows it in the viewer's current zone, or in UTC when the
// header switch says so. The zone is whatever this browser is in *now*, so travelling
// members see their own clock without changing a setting.
(() => {
  'use strict';
  const BROWSER_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const csrf = document.querySelector('meta[name=csrf]')?.content || '';
  let mode = localStorage.getItem('tzmode') === 'utc' ? 'utc' : 'local';
  const zone = () => (mode === 'utc' ? 'UTC' : BROWSER_TZ);

  // ------------------------------------------------------------ formatting
  const FMT = {
    datetime: { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
    long: { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' },
    time: { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' },
    date: { day: '2-digit', month: 'short', year: 'numeric' },
  };
  const fmt = (d, kind) => new Intl.DateTimeFormat('en-GB', { ...(FMT[kind] || FMT.datetime), timeZone: zone() }).format(d);
  const shortZone = () => {
    if (mode === 'utc') return 'UTC';
    const p = new Intl.DateTimeFormat('en-GB', { timeZone: BROWSER_TZ, timeZoneName: 'short' }).formatToParts(new Date());
    return (p.find(x => x.type === 'timeZoneName') || {}).value || BROWSER_TZ;
  };

  // Weekly entries are stored as UTC time + UTC weekday bitmask (Mon=1 … Sun=64, 0 = daily).
  const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  function weeklyLocal(timeUtc, mask) {
    const [h, m] = timeUtc.split(':').map(Number);
    const now = new Date();
    const ref = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), h, m));
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
      timeZone: zone(), weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(ref).map(p => [p.type, p.value]));
    const utcIdx = (ref.getUTCDay() + 6) % 7;
    let shift = DAYS.indexOf(parts.weekday) - utcIdx;
    if (shift > 1) shift -= 7;
    if (shift < -1) shift += 7;
    let days;
    if (!mask || mask === 127) days = 'Every day';
    else {
      const out = [];
      for (let i = 0; i < 7; i++) if (mask & (1 << i)) out.push((i + shift + 7) % 7);
      out.sort((a, b) => a - b);
      days = out.map(i => DAYS[i]).join(', ');
      if (days === 'Mon, Tue, Wed, Thu, Fri') days = 'Mon–Fri';
      if (days === 'Sat, Sun') days = 'Sat–Sun';
    }
    return { time: `${parts.hour}:${parts.minute}`, days };
  }

  function paint() {
    document.querySelectorAll('time.t[data-utc]').forEach(el => {
      const d = new Date(el.dataset.utc);
      el.textContent = fmt(d, el.dataset.fmt);
      // Hover shows the other view, so either one is a glance away.
      el.title = mode === 'utc'
        ? new Intl.DateTimeFormat('en-GB', { ...FMT.long, timeZone: BROWSER_TZ }).format(d) + ' your time'
        : new Intl.DateTimeFormat('en-GB', { ...FMT.long, timeZone: 'UTC' }).format(d) + ' UTC';
    });
    document.querySelectorAll('.wk').forEach(el => { el.textContent = weeklyLocal(el.dataset.time, +el.dataset.days).time; });
    document.querySelectorAll('.wkdays').forEach(el => { el.textContent = weeklyLocal(el.dataset.time, +el.dataset.days).days; });
    document.querySelectorAll('.tz-input').forEach(el => { el.value = zone(); });
    document.querySelectorAll('.tzhint').forEach(el => { el.textContent = `(${mode === 'utc' ? 'UTC' : 'your time, ' + shortZone()})`; });
    const sw = document.getElementById('tzswitch');
    if (sw) sw.dataset.on = mode;
    const name = document.getElementById('tzname');
    if (name) name.textContent = mode === 'utc' ? 'UTC (game time)' : `your local time (${BROWSER_TZ}, ${shortZone()})`;
    const line = document.getElementById('tzline');
    if (line) line.textContent = mode === 'utc' ? 'Showing UTC — game time' : `Showing your time · ${BROWSER_TZ}`;
  }

  document.getElementById('tzswitch')?.addEventListener('click', () => {
    mode = mode === 'utc' ? 'local' : 'utc';
    localStorage.setItem('tzmode', mode);
    paint();
  });

  // Tell the server where this member is now (once per browser session per zone).
  if (csrf && document.getElementById('tzswitch') && sessionStorage.getItem('tzsent') !== BROWSER_TZ) {
    fetch('/tz', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                   body: new URLSearchParams({ tz: BROWSER_TZ, _csrf: csrf }) })
      .then(r => { if (r.ok) sessionStorage.setItem('tzsent', BROWSER_TZ); });
  }
  const det = document.getElementById('tzdetected');
  if (det) det.textContent = BROWSER_TZ;

  // ------------------------------------------------------------ forms
  document.addEventListener('submit', e => {
    const msg = e.target.dataset.confirm;
    if (msg && !confirm(msg)) e.preventDefault();
  });

  // Entry form: show the date field only for one-off entries.
  document.querySelectorAll('.entryform').forEach(form => {
    const sync = () => {
      const kind = form.querySelector('[name=kind]:checked').value;
      form.querySelectorAll('[data-kind]').forEach(el => { el.hidden = el.dataset.kind !== kind; });
      const date = form.querySelector('[name=date]');
      date.required = kind === 'once';
      if (kind === 'once' && !date.value) date.value = new Intl.DateTimeFormat('en-CA', { timeZone: zone() }).format(new Date());
    };
    form.addEventListener('change', sync);
    sync();
  });

  // Bot form: language only matters for ROKBOT.
  const svc = document.getElementById('service');
  if (svc) {
    const sync = () => document.querySelectorAll('[data-show-for]').forEach(el => { el.hidden = el.dataset.showFor !== svc.value; });
    svc.addEventListener('change', sync);
    sync();
  }

  // Members: edit fills the side form; generate makes a readable random password.
  const mf = document.querySelector('#memberform form');
  if (mf) {
    const title = document.querySelector('#memberform h2');
    const setEdit = m => {
      mf.id.value = m ? m.id : 0;
      mf.username.value = m ? m.username : '';
      mf.username.readOnly = !!m;
      mf.display_name.value = m ? m.display_name : '';
      mf.role.value = m ? m.role : 'member';
      mf.active.value = m ? String(m.active) : '1';
      mf.password.value = '';
      mf.password.required = !m;
      mf.querySelectorAll('[data-edit-only]').forEach(el => { el.hidden = !m; });
      mf.querySelector('[data-reset-member]').hidden = !m;
      title.textContent = m ? `${title.dataset.titleEdit}: ${m.display_name}` : title.dataset.titleNew;
      if (m) mf.scrollIntoView({ behavior: 'smooth' });
    };
    document.querySelectorAll('[data-edit-member]').forEach(b => b.addEventListener('click', () => setEdit(JSON.parse(b.dataset.editMember))));
    mf.querySelector('[data-reset-member]').addEventListener('click', () => setEdit(null));
    mf.querySelector('[data-genpw]').addEventListener('click', () => {
      const a = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      const r = crypto.getRandomValues(new Uint32Array(12));
      mf.password.value = Array.from(r, x => a[x % a.length]).join('');
    });
  }

  // ------------------------------------------------------------ live status
  const ids = [...new Set([...document.querySelectorAll('[data-state-for]')].map(el => el.dataset.stateFor))];
  async function poll() {
    try {
      const r = await fetch('/api/status?bots=' + ids.join(','), { headers: { Accept: 'application/json' } });
      if (!r.ok) return;
      const data = await r.json();
      const w = document.getElementById('worker');
      if (w) {
        w.className = 'worker ' + (data.worker.online ? 'ok' : 'down');
        w.lastChild.textContent = data.worker.online ? 'Runner online' : 'Runner offline';
      }
      for (const [id, b] of Object.entries(data.bots)) {
        document.querySelectorAll(`[data-state-for="${id}"]`).forEach(el => { if (el.innerHTML !== b.badge) el.innerHTML = b.badge; });
        document.querySelectorAll(`[data-bot="${id}"] .actions button, .actions[data-bot="${id}"] button`).forEach(btn => { btn.disabled = b.busy; });
        // A run just finished: reload once so "last run", log and errors are current.
        const card = document.querySelector(`[data-state-for="${id}"]`);
        if (card && card.dataset.busy === '1' && !b.busy) location.reload();
        if (card) card.dataset.busy = b.busy ? '1' : '0';
      }
    } catch { /* offline for a moment; try again next round */ }
  }
  if (ids.length || document.getElementById('worker')) { poll(); setInterval(poll, 5000); }

  paint();
})();
