// RoK Bot Portal - Warhorn v2 Phase C: shared helpers of the ported Warhorn views (2026-12-01).
//   window.WhData = { get(path, query), botGet(base, path, query), esc, fin, has, abbr, full, tzId, startOfDay, ago, dur, speedText, ... }
// get() calls the session-checked, allowlisted read proxy GET /wh/api/d/<service path> (src/warhorn_view.php); botGet() the bot-scoped
// form /wh/api/bot/<agent>/<emu>/d/<path> (one agent, only that emulator's config). The browser never names an agent: the portal builds
// `agents=` from the session. Everything that reaches innerHTML from the service goes through esc(); numbers through fin().
(() => {
  'use strict';
  const esc = (s) => String(s ?? '').replace(/[&<>"'`]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
  const fin = (n) => (Number.isFinite(+n) ? +n : 0);
  const has = (o, k) => !!o && typeof o === 'object' && Object.hasOwn(o, k);
  const grp = (s, sep) => s.replace(/\B(?=(\d{3})+(?!\d))/g, sep);
  const full = (n) => { n = fin(n); return (n < 0 ? '−' : '') + grp(Math.trunc(Math.abs(n)).toString(), ' '); };
  // mirrors the in-game HUD: < 100,000 whole with commas, above that ONE truncated decimal (6.3M)
  function abbr(n) {
    n = fin(n);
    const a = Math.abs(n);
    let out;
    if (a < 100000) out = grp(Math.trunc(a).toString(), ',');
    else {
      const [v, u] = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']].find(([x]) => a >= x);
      out = (Math.trunc((a / v) * 10) / 10).toFixed(1) + u;
    }
    return (n < 0 ? '−' : '') + out;
  }
  /** seconds -> "12d 4h", "5h 30m", "45m" (speedup durations). */
  function speedText(sec) {
    sec = Math.max(0, Math.floor(fin(sec)));
    const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
    if (d) return h ? `${d}d ${h}h` : `${d}d`;
    if (h) return m ? `${h}h ${m}m` : `${h}h`;
    return `${m}m`;
  }

  // ---------------------------------------------------------------- time zone (the portal's header switch decides)
  const tzId = () => { try { return (typeof window.rokZone === 'function' ? window.rokZone() : Intl.DateTimeFormat().resolvedOptions().timeZone) || 'UTC'; } catch { return 'UTC'; } };
  const dtfCache = new Map();
  const dtf = (tz, o) => { const k = tz + JSON.stringify(o); let f = dtfCache.get(k); if (!f) { f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, ...o }); dtfCache.set(k, f); } return f; };
  function zoneParts(d, tz) {
    const o = Object.fromEntries(dtf(tz, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((p) => [p.type, p.value]));
    return { y: +o.year, mo: +o.month, d: +o.day, h: +o.hour, mi: +o.minute, s: +o.second };
  }
  /** The instant of 00:00 (+addDays) on the calendar day `now` falls in, in zone tz. */
  function startOfDay(now, tz, addDays = 0) {
    const p = zoneParts(now, tz);
    let guess = Date.UTC(p.y, p.mo - 1, p.d + addDays, 0, 0, 0);
    for (let i = 0; i < 3; i++) {                       // offset at that instant -> corrected guess (DST safe)
      const q = zoneParts(new Date(guess), tz);
      const off = Date.UTC(q.y, q.mo - 1, q.d, q.h, q.mi, q.s) - guess;
      guess = Date.UTC(p.y, p.mo - 1, p.d + addDays, 0, 0, 0) - off;
    }
    return new Date(guess);
  }
  function fmtDateTime(ms, tz = tzId()) {
    if (!Number.isFinite(ms)) return '';
    try { return new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms)); } catch { return ''; }
  }
  /** "5m ago" style; ms epoch or ISO. */
  function ago(v, now = Date.now()) {
    const t = typeof v === 'number' ? v : Date.parse(v);
    if (!Number.isFinite(t)) return '';
    const s = Math.max(0, Math.round((now - t) / 1000));
    if (s < 45) return 'just now';
    if (s < 3600) return `${Math.round(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m ago`;
    return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h ago`;
  }

  // ---------------------------------------------------------------- data (the allowlisted read proxy)
  const enc = encodeURIComponent;
  const qs = (q) => {
    const u = new URLSearchParams();
    Object.entries(q || {}).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== '') u.set(k, String(v)); });
    const s = u.toString();
    return s ? `?${s}` : '';
  };
  async function call(url) {
    let r;
    try { r = await fetch(url, { headers: { Accept: 'application/json' }, cache: 'no-store', credentials: 'same-origin' }); }
    catch { const e = new Error('Network error - the portal is not reachable.'); e.status = 0; throw e; }
    let j = null;
    try { j = await r.json(); } catch { /* not json */ }
    if (!r.ok) {
      const e = new Error((j && typeof j.message === 'string' && j.message) || `Request failed (${r.status}).`);
      e.status = r.status;
      throw e;
    }
    return j;
  }
  /** path = the data service path after /api/, e.g. 'accounts/Env%20F3/characters' (encode names with enc()). */
  const get = (path, query) => call(`/wh/api/d/${path}${qs(query)}`);
  /** base = the bot page base ('/warhorn/<agent>/<emu>'). */
  const botGet = (base, path, query) => call(`${String(base).replace('/warhorn/', '/wh/api/bot/')}/d/${path}${qs(query)}`);

  window.WhData = { esc, fin, has, abbr, full, speedText, tzId, startOfDay, zoneParts, fmtDateTime, ago, enc, get, botGet };
})();
