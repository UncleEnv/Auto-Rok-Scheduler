// RoK Bot Portal - Warhorn statistics page (2026-11-30). Port of Warhorn's js/views/stats.js + js/range.js onto the
// portal's data proxy (/wh/api/stats/*, src/warhorn_data.php). The boot data is a JSON block (#whs-boot) that is only READ.
// SECURITY: everything that comes from the service (names, labels, item names) goes through esc() before it touches
// innerHTML; numbers go through fin(); no inline handlers, no eval. The agent scoping (which servers' data) is decided
// by the PHP proxy from the session - the page only chooses WHAT to show of what the member already owns.
(() => {
  'use strict';
  const root = document.getElementById('whs-root');
  if (!root) return;
  let boot = {};
  try { boot = JSON.parse(document.getElementById('whs-boot')?.textContent || '{}') || {}; } catch { boot = {}; }

  // ---------------------------------------------------------------- tiny helpers
  const esc = (s) => String(s ?? '').replace(/[&<>"'`]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
  const fin = (n) => (Number.isFinite(+n) ? +n : 0);
  const has = (o, k) => !!o && typeof o === 'object' && Object.hasOwn(o, k);
  const NNBSP = ' ';
  const grp = (s, sep) => s.replace(/\B(?=(\d{3})+(?!\d))/g, sep);
  const full = (n) => { n = fin(n); return (n < 0 ? '−' : '') + grp(Math.trunc(Math.abs(n)).toString(), NNBSP); };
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
  const HOUR = 3600000, DAY = 86400000;
  const p2 = (n) => String(n).padStart(2, '0');
  const RES_LABEL = { food: 'Food', wood: 'Wood', stone: 'Stone', gold: 'Gold', gems: 'Gems' };
  const GLYPH = { food: 'F', wood: 'W', stone: 'S', gold: 'G', gems: '◆' };
  const resLabel = (k) => (has(RES_LABEL, k) ? RES_LABEL[k] : 'Other');
  const resIcon = (k) => `<span class="whs-ri r-${has(RES_LABEL, k) ? k : 'gold'}" aria-hidden="true">${has(GLYPH, k) ? GLYPH[k] : ''}</span>`;
  const byNatural = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });

  // ---------------------------------------------------------------- time zones (the portal's header switch decides)
  const LOCAL_TZ = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } })();
  const tzId = () => (typeof window.rokZone === 'function' ? window.rokZone() : LOCAL_TZ) || 'UTC';
  const tzMode = () => (tzId() === 'UTC' ? 'utc' : 'local');
  const dtfCache = new Map();
  function dtf(tz, opts) {
    const k = tz + JSON.stringify(opts);
    let f = dtfCache.get(k);
    if (!f) { f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, ...opts }); dtfCache.set(k, f); }
    return f;
  }
  function zonedParts(d, tz = tzId()) {
    const p = {};
    dtf(tz, { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short', hourCycle: 'h23' })
      .formatToParts(d instanceof Date ? d : new Date(d)).forEach(({ type, value }) => { p[type] = value; });
    return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second, wd: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
  }
  function offsetMinutes(tz, d = new Date()) {
    if (tz === 'UTC') return 0;
    const t = d.getTime();
    const p = zonedParts(new Date(t), tz);
    return Math.round((Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(t / 1000) * 1000) / 60000);
  }
  function tzOffset(tz = tzId(), d = new Date()) {
    const m = offsetMinutes(tz, d), a = Math.abs(m);
    return `${m < 0 ? '-' : '+'}${p2(Math.floor(a / 60))}:${p2(a % 60)}`;
  }
  function zonedToDate(y, mo, d, h = 0, mi = 0, tz = tzId()) {
    const guess = Date.UTC(y, mo - 1, d, h, mi);
    const offs = new Set([-3, 0, 3].map((k) => offsetMinutes(tz, new Date(guess + k * 3600000))));
    const hits = [...offs].map((o) => guess - o * 60000).filter((t) => { const p = zonedParts(new Date(t), tz); return p.d === d && p.h === h && p.mi === mi; }).sort((a, b) => a - b);
    if (hits.length) return new Date(hits[0]);
    let t = guess - offsetMinutes(tz, new Date(guess)) * 60000;
    t = guess - offsetMinutes(tz, new Date(t)) * 60000;
    return new Date(t);
  }
  function startOfDay(d = new Date(), tz = tzId(), add = 0) {
    const p = zonedParts(d, tz);
    const c = new Date(Date.UTC(p.y, p.mo - 1, p.d + add));
    return zonedToDate(c.getUTCFullYear(), c.getUTCMonth() + 1, c.getUTCDate(), 0, 0, tz);
  }
  const asDate = (x) => (x instanceof Date ? x : new Date(x));
  function fmtTime(x, { tz = tzId() } = {}) { const d = asDate(x); return isNaN(d) ? '' : dtf(tz, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d); }
  function fmtDay(x, { tz = tzId(), weekday = true } = {}) {
    const d = asDate(x); if (isNaN(d)) return '';
    return dtf(tz, { day: 'numeric', month: 'short', ...(weekday ? { weekday: 'short' } : {}) }).format(d).replace(',', '');
  }
  function fmtDateTime(x, { tz = tzId() } = {}) {
    const d = asDate(x); if (isNaN(d)) return '';
    const yr = zonedParts(d, tz).y !== zonedParts(new Date(), tz).y;
    return `${dtf(tz, { day: 'numeric', month: 'short', ...(yr ? { year: 'numeric' } : {}) }).format(d)} ${fmtTime(d, { tz })}`;
  }
  const tzLabel = () => (tzMode() === 'utc' || LOCAL_TZ === 'UTC' ? 'UTC' : `${LOCAL_TZ} (UTC${tzOffset(LOCAL_TZ)})`);

  // ---------------------------------------------------------------- range bar (Warhorn js/range.js)
  const PRESETS = [['today', 'Today'], ['yesterday', 'Yesterday'], ['week', 'This week'], ['last30', 'Last 30 days'], ['reset', 'Since 00:00 UTC reset']];
  const MAX_SPAN = 366 * DAY;
  const RANGES = {
    '1d': { label: '1 day', compute: (now, tz) => ({ from: startOfDay(now, tz), to: startOfDay(now, tz, 1), bucket: 'hour', caption: 'today', per: 'h' }) },
    '7d': { label: '7 days', compute: (now, tz) => ({ from: startOfDay(now, tz, -6), to: now, bucket: 'day', caption: '7 days', per: 'day' }) },
    '1m': { label: '1 month', compute: (now, tz) => ({ from: startOfDay(now, tz, -29), to: now, bucket: 'day', caption: '1 month', per: 'day' }) },
  };
  const RANGE_KEYS = ['1d', '7d', '1m'];
  function spanText(ms) {
    const m = Math.round(ms / 60000);
    if (m < 60) return `${m} min`;
    const h = Math.floor(m / 60), mm = m % 60;
    if (h < 48) return mm ? `${h} h ${p2(mm)} m` : `${h} h`;
    const d = Math.floor(h / 24), hh = h % 24;
    return hh ? `${d} d ${hh} h` : `${d} days`;
  }
  const customText = (c) => `${fmtDateTime(c.from)} → ${fmtDateTime(c.to)}`;
  const dateStr = (d, tz) => { const p = zonedParts(d, tz); return `${p.y}-${p2(p.mo)}-${p2(p.d)}`; };
  const timeStr = (d, tz) => { const p = zonedParts(d, tz); return `${p2(p.h)}:${p2(p.mi)}`; };
  const ceilMinute = (d) => new Date(Math.ceil(d.getTime() / 60000) * 60000);
  function presetRange(name, now = new Date()) {
    const tz = tzId(), to = ceilMinute(now);
    switch (name) {
      case 'today': return [startOfDay(now, tz), to];
      case 'yesterday': return [startOfDay(now, tz, -1), startOfDay(now, tz)];
      case 'week': return [startOfDay(now, tz, -((zonedParts(now, tz).wd + 6) % 7)), to];
      case 'last30': return [startOfDay(now, tz, -29), to];
      case 'reset': return [startOfDay(now, 'UTC'), to];
      default: return null;
    }
  }
  function readPicker(pk) {
    const tz = tzId();
    const parse = (ds, ts, which) => {
      const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ds || '');
      if (!dm) return `Enter a ${which} date.`;
      const tm = /^([01]?\d|2[0-3]):?([0-5]\d)$/.exec((ts || '').trim());
      if (!tm) return `${which[0].toUpperCase()}${which.slice(1)} time must be 24-hour HH:MM.`;
      return zonedToDate(+dm[1], +dm[2], +dm[3], +tm[1], +tm[2], tz);
    };
    const from = parse(pk.fd, pk.ft, 'start'); if (typeof from === 'string') return { error: from };
    const to = parse(pk.td, pk.tt, 'end'); if (typeof to === 'string') return { error: to };
    if (to <= from) return { error: 'The end must be after the start.' };
    if (to - from > MAX_SPAN) return { error: 'Ranges are limited to one year.' };
    return { from, to };
  }
  function pickerSummary(pk) {
    const r = readPicker(pk);
    if (r.error) return `<span class="whs-err" role="alert">${esc(r.error)}</span>`;
    return `<span>${esc(spanText(r.to - r.from))} · ${r.to - r.from <= 48 * HOUR ? 'hourly' : 'daily'} buckets</span>`;
  }

  // ---------------------------------------------------------------- state
  const SOURCES = [
    ['march_return', 'March returns', 'var(--s1)'], ['city_collect', 'City collect', 'var(--s2)'], ['territory', 'Territory', 'var(--s3)'],
    ['gifts', 'Gifts', 'var(--s4)'], ['item_use', 'Item use', 'var(--s5)'], ['other', 'Other', 'var(--s6)'],
  ];
  const RES = ['food', 'wood', 'stone', 'gold', 'gems'];
  const SUMMED = ['food', 'wood', 'stone', 'gold'];
  const COUNT_LABELS = [['marchesReturned', 'Marches returned'], ['nodeSearches', 'Node searches'], ['cityCollects', 'City collects'],
    ['territoryClaims', 'Territory claims'], ['techDonations', 'Tech donations'], ['rejectedActions', 'Rejected actions']];
  const LS = (() => { try { return window.localStorage; } catch { return null; } })();
  const lsGet = (k) => { try { return LS?.getItem(k) ?? null; } catch { return null; } };
  const lsSet = (k, v) => { try { LS?.setItem(k, v); } catch { /* private mode */ } };
  const ui = { range: '1d', custom: null, picker: null, scope: lsGet('whs.scope') || 'all', member: lsGet('whs.member') || '', res: 'all', table: false };
  try {
    const saved = JSON.parse(lsGet('whs.range') || 'null');
    if (saved && (RANGE_KEYS.includes(saved.range) || saved.range === 'custom')) ui.range = saved.range;
    if (saved?.custom?.from && saved?.custom?.to && !isNaN(new Date(saved.custom.from)) && !isNaN(new Date(saved.custom.to))) ui.custom = { from: String(saved.custom.from), to: String(saved.custom.to) };
    if (ui.range === 'custom' && !ui.custom) ui.range = '1d';
  } catch { /* ignore */ }
  const persistRange = () => lsSet('whs.range', JSON.stringify({ range: ui.range, custom: ui.custom }));
  if (!boot.admin) ui.member = '';
  else if (!(boot.members || []).some((m) => String(m.id) === ui.member)) ui.member = '';

  let scopes = null;      // /api/stats/scopes
  let data = null;        // /api/stats/scope
  let loading = true;
  let error = null;
  let seq = 0;
  let loadedTz = tzId();
  let view = { buckets: [], kind: 'hour' };

  function activeRange(now = new Date()) {
    if (ui.range === 'custom' && ui.custom) {
      const from = new Date(ui.custom.from), to = new Date(ui.custom.to);
      return { from, to, bucket: 'auto', caption: spanText(to - from), per: to - from <= 48 * HOUR ? 'h' : 'day', custom: true };
    }
    return { ...(RANGES[ui.range] || RANGES['1d']).compute(now, tzId()), custom: false };
  }
  const captionText = () => (ui.range === 'custom' && ui.custom ? customText(ui.custom) : activeRange().caption);

  // ---------------------------------------------------------------- numbers
  const zero = () => ({ food: 0, wood: 0, stone: 0, gold: 0, gems: 0 });
  const addRes = (a, b) => { RES.forEach((k) => { a[k] += fin(b?.[k]); }); return a; };
  const pick = (r, res) => (res === 'all' ? SUMMED.reduce((s, k) => s + fin(r?.[k]), 0) : fin(r?.[res]));
  function normBucket(b) {
    const gains = {};
    Object.entries(b?.gains || {}).forEach(([src, v]) => {
      const key = SOURCES.some(([k]) => k === src) ? src : 'other';
      gains[key] = addRes(gains[key] || zero(), v);
    });
    return { ...b, gains, startD: new Date(b.start), endD: new Date(b.end), spent: b.spent || zero(), counts: b.counts || {} };
  }
  const isNow = (b, now = Date.now()) => b.startD <= now && now < b.endD;

  // ---------------------------------------------------------------- chart (Warhorn stats.js)
  function niceMax(v) {
    if (v <= 0) return 1;
    const p = Math.pow(10, Math.floor(Math.log10(v))), n = v / p;
    return [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((s) => n <= s) * p;
  }
  const roundTop = (x, y, w, h, r) => { r = Math.min(r, w / 2, h); return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`; };
  function bucketTitle(b, kind) {
    const tz = tzId();
    return kind === 'day' ? fmtDay(b.startD, { tz }) : `${fmtDay(b.startD, { tz })} · ${fmtTime(b.startD, { tz })}–${fmtTime(b.endD, { tz })}`;
  }
  function axisLabels(buckets, kind, narrow) {
    const tz = tzId(), n = buckets.length, out = new Array(n).fill('');
    if (kind === 'day') {
      const step = n <= (narrow ? 7 : 10) ? 1 : Math.ceil(n / (narrow ? 5 : 8));
      for (let i = n - 1; i >= 0; i -= step) { const b = buckets[i]; out[i] = isNow(b) ? 'Today' : fmtDay(b.startD, { tz, weekday: n <= 10 && !narrow }); }
      return out;
    }
    const step = Math.max(1, Math.ceil(n / (narrow ? 6 : 9)));
    const isDay = (t) => !!t && /[a-z]/i.test(t);
    buckets.forEach((b, i) => {
      const p = zonedParts(b.startD, tz);
      if (p.h === 0 && i > 0) out[i] = fmtDay(b.startD, { tz, weekday: false });
      else if (i % step === 0) out[i] = fmtTime(b.startD, { tz });
    });
    out.forEach((t, i) => { if (isDay(t)) { if (out[i - 1] && !isDay(out[i - 1])) out[i - 1] = ''; if (out[i + 1] && !isDay(out[i + 1])) out[i + 1] = ''; } });
    const cur = buckets.findIndex((b) => isNow(b));
    if (cur >= 0 && !out[cur] && !isDay(out[cur - 1]) && !isDay(out[cur + 1])) {
      out[cur] = fmtTime(buckets[cur].startD, { tz });
      if (cur > 0) out[cur - 1] = '';
      if (cur < n - 1) out[cur + 1] = '';
    }
    return out;
  }
  function shortAbbr(v) {
    for (const [u, s] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']]) if (v >= u * 0.95) return `${Math.round(v / u)}${s}`;
    return String(Math.round(v));
  }
  let measureCtx = null;
  function totWidth(text, px = 11) {
    try {
      if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
      measureCtx.font = `600 ${px}px ${getComputedStyle(document.body).fontFamily || 'sans-serif'}`;
      return measureCtx.measureText(text).width;
    } catch { return text.length * px * 0.63; }
  }
  function placeTotals(totals, buckets, { padL, padT, ih, W, padR, slot, bw, y, peak, now, fmt, px }) {
    const TEXT_H = px, PAD = 1, LIFT = 7, n = totals.length;
    const cxOf = (i) => padL + slot * i + slot / 2;
    const hit = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
    const columns = totals.map((t, i) => (t > 0 ? { x0: cxOf(i) - bw / 2, x1: cxOf(i) + bw / 2, y0: y(t), y1: padT + ih } : null));
    const cur = buckets.findIndex((b) => isNow(b, now));
    const order = totals.map((t, i) => i).filter((i) => totals[i] > 0).sort((a, b) => (b === peak) - (a === peak) || (b === cur) - (a === cur) || totals[b] - totals[a]);
    const placed = [], out = new Array(n).fill(null);
    for (const i of order) {
      const text = fmt(totals[i]);
      const half = totWidth(text, px) / 2;
      const x = Math.min(Math.max(cxOf(i), padL + half + 1), W - padR - half);
      const base = y(totals[i]) - LIFT;
      const box = { x0: x - half - PAD, x1: x + half + PAD, y0: base - TEXT_H, y1: base + 3 };
      if (box.y0 < 0) continue;
      if (placed.some((p) => hit(box, p))) continue;
      if (columns.some((c, j) => c && j !== i && hit(box, c))) continue;
      placed.push(box); out[i] = { x, y: base, text };
    }
    return out;
  }
  function stackedChart(buckets, kind, width) {
    const narrow = width < 520;
    const W = Math.max(300, Math.min(760, Math.round(width))), H = narrow ? 250 : 290;
    const padL = narrow ? 42 : 52, padR = 10, padT = 22, padB = 30;
    const totals = buckets.map((d) => SOURCES.reduce((s, [k]) => s + pick(d.gains[k], ui.res), 0));
    const max = niceMax(Math.max(...totals, 0) * 1.08);
    const iw = W - padL - padR, ih = H - padT - padB;
    const slot = iw / Math.max(1, buckets.length);
    const bw = Math.max(3, Math.min(56, slot * (buckets.length > 20 ? 0.7 : 0.62)));
    const y = (v) => padT + ih - (v / max) * ih;
    const peak = totals.indexOf(Math.max(...totals));
    const labels = axisLabels(buckets, kind, narrow);
    const now = Date.now();
    const crowded = (kind === 'day' && buckets.length > 14) || (narrow && buckets.length > 12);
    const fmt = crowded ? shortAbbr : abbr;
    const px = crowded ? 10 : 11;
    const tl = placeTotals(totals, buckets, { padL, padT, ih, W, padR, slot, bw, y, peak, now, fmt, px });
    let out = `<svg class="whs-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Resources gained per ${kind === 'day' ? 'day' : 'hour'}, stacked by source">`;
    [0, 0.25, 0.5, 0.75, 1].map((f) => f * max).forEach((t) => {
      out += `<line class="${t === 0 ? 'axis-l' : 'grid-l'}" x1="${padL}" x2="${W - padR}" y1="${y(t)}" y2="${y(t)}"/>`;
      out += `<text x="${padL - 6}" y="${y(t) + 4}" text-anchor="end">${esc(narrow ? shortAbbr(t) : abbr(t))}</text>`;
    });
    buckets.forEach((d, i) => {
      const cx = padL + slot * i + slot / 2, x = cx - bw / 2;
      let acc = 0;
      const segs = SOURCES.map(([k, , c]) => ({ k, c, v: pick(d.gains[k], ui.res) })).filter((s) => s.v > 0);
      const label = `${bucketTitle(d, kind)}: ${full(totals[i])} total. ` + segs.map((s) => `${SOURCES.find(([k]) => k === s.k)[1]} ${abbr(s.v)}`).join(', ');
      const future = d.startD > now;
      out += `<g class="col" ${future ? '' : 'tabindex="0"'} data-i="${i}" aria-label="${esc(label)}">`;
      out += `<rect class="bar-hit" x="${padL + slot * i}" y="${padT}" width="${slot}" height="${ih}"/>`;
      segs.forEach((s, j) => {
        const y0 = y(acc), y1 = y(acc + s.v);
        acc += s.v;
        const gap = j < segs.length - 1 ? 2 : 0;
        if (j === segs.length - 1) out += `<path d="${roundTop(x, y1, bw, Math.max(0, y0 - y1), bw < 8 ? 2 : 4)}" fill="${s.c}"/>`;
        else out += `<rect x="${x}" y="${y1 + gap}" width="${bw}" height="${Math.max(0, y0 - y1 - gap)}" fill="${s.c}"/>`;
      });
      if (tl[i]) out += `<text class="tot" x="${tl[i].x}" y="${tl[i].y}" text-anchor="middle"${px !== 11 ? ` style="font-size:${px}px"` : ''}>${esc(tl[i].text)}</text>`;
      const cur = isNow(d, now);
      if (labels[i] || cur) out += `<text x="${cx}" y="${H - 9}" text-anchor="middle" ${cur ? 'class="now"' : ''}>${esc(labels[i] || (kind === 'day' ? 'Today' : fmtTime(d.startD)))}</text>`;
      out += '</g>';
    });
    return `${out}</svg>`;
  }
  function tableView(buckets, kind) {
    const now = Date.now();
    const rows = buckets.filter((d) => d.startD <= now && (SOURCES.some(([k]) => pick(d.gains[k], ui.res) > 0) || buckets.length <= 31));
    return `<div class="whs-tbl-wrap"><table class="tbl whs-tbl"><caption class="sr-only">Resources gained per ${kind === 'day' ? 'day' : 'hour'} by source</caption>
      <thead><tr><th scope="col">${kind === 'day' ? 'Day' : 'Hour'}</th>${SOURCES.map(([, l]) => `<th scope="col" class="r">${esc(l)}</th>`).join('')}<th scope="col" class="r">Total</th></tr></thead>
      <tbody>${rows.map((d) => {
        const vals = SOURCES.map(([k]) => pick(d.gains[k], ui.res));
        return `<tr><th scope="row" class="whs-rowh">${esc(bucketTitle(d, kind))}</th>${vals.map((v) => `<td class="r tnum" title="${esc(full(v))}">${esc(abbr(v))}</td>`).join('')}<td class="r tnum"><strong>${esc(abbr(vals.reduce((a, b) => a + b, 0)))}</strong></td></tr>`;
      }).join('')}</tbody></table></div>`;
  }

  // ---------------------------------------------------------------- scope picker (from /api/stats/scopes)
  function scopeList() {
    const s = scopes || {};
    const govs = new Map();
    (Array.isArray(s.governors) ? s.governors : []).forEach((g) => govs.set(String(g.playerId), g));
    (Array.isArray(s.withoutGameAccount) ? s.withoutGameAccount : []).forEach((g) => { if (!govs.has(String(g.playerId))) govs.set(String(g.playerId), g); });
    return {
      gas: (Array.isArray(s.gameAccounts) ? s.gameAccounts : []).slice().sort((a, b) => byNatural(a.label, b.label)),
      govs: [...govs.values()].sort((a, b) => byNatural(a.name, b.name)),
      accounts: (Array.isArray(s.accounts) ? s.accounts : []).slice().sort(byNatural),
    };
  }
  const gaLabel = (key) => (scopes?.gameAccounts || []).find((g) => g.key === key)?.label || '';
  function scopeValues() {
    const l = scopeList();
    return new Set(['all', ...l.gas.map((g) => `game-account:${g.key}`), ...l.govs.map((g) => `governor:${g.playerId}`), ...l.accounts.map((a) => `account:${a}`)]);
  }
  function scopeSelectHtml() {
    const l = scopeList();
    const opt = (v, t) => `<option value="${esc(v)}" ${ui.scope === v ? 'selected' : ''}>${esc(t)}</option>`;
    const allText = boot.admin ? (ui.member ? 'All accounts of this member (combined)' : 'All accounts of all members (combined)') : 'All my accounts (combined)';
    return `<select class="whs-in" id="whs-scope" aria-label="Statistics for">
      ${opt('all', allText)}
      ${l.gas.length ? `<optgroup label="Game accounts (one login each)">${l.gas.map((g) => opt(`game-account:${g.key}`, `${g.label}${g.provisional ? ' (provisional)' : ''} · ${(g.governors || []).length} characters`)).join('')}</optgroup>` : ''}
      ${l.govs.length ? `<optgroup label="Characters">${l.govs.map((g) => opt(`governor:${g.playerId}`, `${g.name}${g.gameAccount && gaLabel(g.gameAccount) ? ` · ${gaLabel(g.gameAccount)}` : ''}`)).join('')}</optgroup>` : ''}
      ${l.accounts.length ? `<optgroup label="Bot configurations">${l.accounts.map((a) => opt(`account:${a}`, a)).join('')}</optgroup>` : ''}
    </select>`;
  }

  // ---------------------------------------------------------------- render
  function rangeBarHtml() {
    const utc = tzMode() === 'utc';
    const pk = ui.picker;
    const zoneTxt = utc ? 'UTC' : tzLabel();
    const fld = (w, d, t) => `<div class="whs-rng-row"><span class="lbl" id="whs-${w}-l">${w === 'f' ? 'From' : 'To'}</span>
      <input type="date" class="whs-in" data-pk="${w}d" value="${esc(d)}" aria-labelledby="whs-${w}-l" max="9999-12-31">
      <input type="text" class="whs-in whs-time" data-pk="${w}t" value="${esc(t)}" inputmode="numeric" maxlength="5" placeholder="HH:MM" autocomplete="off" aria-label="${w === 'f' ? 'From' : 'To'} time, 24-hour HH:MM" spellcheck="false"></div>`;
    const pop = pk ? `<div class="whs-pop" role="dialog" aria-labelledby="whs-rng-h" id="whs-pop">
        <div class="whs-pop-head"><h3 id="whs-rng-h">Custom range</h3><span class="whs-sp"></span><span class="whs-zone">${esc(zoneTxt)}</span></div>
        <div class="whs-presets" role="group" aria-label="Quick presets">${PRESETS.map(([k, l]) => `<button type="button" class="whs-preset" data-preset="${k}" aria-pressed="${pk.preset === k}">${esc(l)}</button>`).join('')}</div>
        ${fld('f', pk.fd, pk.ft)}${fld('t', pk.td, pk.tt)}
        <div class="whs-sum" id="whs-sum" aria-live="polite">${pickerSummary(pk)}</div>
        <div class="whs-foot"><button type="button" class="ghost sm" data-rngact="reset" title="Back to the default range">Reset</button><span class="whs-sp"></span>
          <button type="button" class="sm" data-rngact="cancel">Cancel</button><button type="button" class="go sm" data-rngact="apply">Apply</button></div>
      </div>` : '';
    return `<div class="whs-anchor"><div class="whs-seg" role="group" aria-label="Time range">
        ${RANGE_KEYS.map((k) => `<button type="button" data-range="${k}" aria-pressed="${ui.range === k}">${esc(RANGES[k].label)}</button>`).join('')}
        <button type="button" data-range="custom" id="whs-open" aria-pressed="${ui.range === 'custom'}" aria-haspopup="dialog" aria-expanded="${!!pk}">Custom ▾</button></div>${pop}</div>
      ${ui.range === 'custom' && ui.custom ? `<button type="button" class="whs-chip" data-rngact="edit" title="Edit custom range">${esc(customText(ui.custom))}</button>` : ''}`;
  }
  function zoneRowHtml() {
    const utc = tzMode() === 'utc';
    return `<div class="whs-seg" role="group" aria-label="Time zone">
        <button type="button" data-tz="local" aria-pressed="${!utc}" title="Show times in your browser's time zone">${esc(LOCAL_TZ === 'UTC' ? 'Local (UTC)' : tzLabel())}</button>
        <button type="button" data-tz="utc" aria-pressed="${utc}" title="Show times in UTC (RoK's daily reset is 00:00 UTC)">UTC</button></div>
      ${utc ? '<div class="whs-hint">Rise of Kingdoms resets daily at <strong>00:00 UTC</strong>, so day bars match the in-game day.</div>'
        : LOCAL_TZ === 'UTC' ? '' : `<span class="whs-note">In-game daily reset (00:00 UTC) is ${esc(fmtTime(startOfDay(new Date(), 'UTC'), { tz: LOCAL_TZ }))} your time.</span>`}`;
  }

  function breakdownHtml(bd, cap) {
    const rows = (Array.isArray(bd?.gameAccounts) ? bd.gameAccounts : []);
    if (rows.length < 2) return '';
    const val = (a) => (ui.res === 'all' ? fin(a.total) : fin(a?.gains?.[ui.res]));
    const mx = Math.max(1, ...rows.map(val));
    const comb = bd.combined ? `<div class="whs-line whs-comb"><span>Combined</span><span class="whs-sp"></span><strong class="tnum" title="${esc(full(val(bd.combined)))}">${esc(abbr(val(bd.combined)))}</strong></div>` : '';
    return `<div class="whs-h4">By game account · ${esc(cap)}</div><div class="whs-stack">${rows.slice().sort((a, b) => val(b) - val(a)).map((a) => `
      <div><div class="whs-line"><span>${esc(a.label)}</span><span class="whs-sp"></span><strong class="tnum" title="${esc(full(val(a)))}">${esc(abbr(val(a)))}</strong></div>
      <div class="whs-track"><div class="whs-fill" style="width:${Math.min(100, (val(a) / mx) * 100).toFixed(1)}%"></div></div></div>`).join('')}${comb}</div>`;
  }

  function render() {
    const r = activeRange();
    const d = data?.stats || null;
    const kind = (d?.bucket ?? (r.per === 'day' ? 'day' : 'hour')) === 'day' ? 'day' : 'hour';
    const buckets = (d?.buckets || []).map(normBucket);
    const tot = d?.totals || {};
    const gainsTot = {};
    Object.entries(tot.gains || {}).forEach(([src, v]) => { const key = SOURCES.some(([k]) => k === src) ? src : 'other'; gainsTot[key] = addRes(gainsTot[key] || zero(), v); });
    const gainOf = (k) => SOURCES.reduce((s, [src]) => s + fin(gainsTot[src]?.[k]), 0);
    const spent = { ...zero(), ...(tot.spent || {}) };
    const counts = tot.counts || {};
    const perGov = Object.entries(tot.perGovernor || {});
    const cur = buckets.find((b) => isNow(b));
    const curName = kind === 'day' ? 'today' : 'this hour';
    const fromT = d ? +new Date(d.from) : +r.from;
    const toT = Math.min(d ? +new Date(d.to) : +r.to, Date.now());
    const spanMs = Math.max(1, toT - fromT);
    const units = kind === 'day' ? Math.max(1, spanMs / DAY) : Math.max(1, spanMs / HOUR);
    const perTxt = kind === 'day' ? 'day' : 'h';
    const cap = captionText();
    const govVal = (g) => (ui.res === 'all' ? fin(g?.total) : fin(g?.[ui.res]));
    const govMax = Math.max(1, ...perGov.map(([, g]) => govVal(g)));
    const resName = ui.res === 'all' ? 'Food + wood + stone + gold' : resLabel(ui.res);
    const anyData = buckets.some((b) => Object.keys(b.gains).length) || perGov.length > 0 || Object.values(counts).some((v) => fin(v) > 0);
    const oneChar = data?.scope?.kind === 'governor';
    const sc = data?.scope;
    const chars = Array.isArray(sc?.governors) ? sc.governors : [];
    const width = Math.max(300, (root.querySelector('#whs-chart-card')?.clientWidth || root.clientWidth || 700) - 36);

    root.innerHTML = `
      <section class="panel glass whs-bar" aria-label="Statistics filters">
        <div class="whs-tools">
          ${boot.admin ? `<label class="whs-field"><span>Member</span><select class="whs-in" id="whs-member" aria-label="Member">
              <option value="">All members</option>${(boot.members || []).map((m) => `<option value="${esc(m.id)}" ${String(m.id) === ui.member ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>` : ''}
          <label class="whs-field"><span>Show</span>${scopes ? scopeSelectHtml() : '<select class="whs-in" disabled><option>Loading…</option></select>'}</label>
        </div>
        <div class="whs-tools">
          ${rangeBarHtml()}
          <div class="whs-seg" role="group" aria-label="Resource">
            <button type="button" data-res="all" aria-pressed="${ui.res === 'all'}">All</button>
            ${RES.map((k) => `<button type="button" data-res="${k}" aria-pressed="${ui.res === k}" title="${resLabel(k)}">${resIcon(k)}<span class="sr-only">${resLabel(k)}</span></button>`).join('')}
          </div>
          <span class="whs-sp"></span>
          ${loading ? '<span class="whs-spin" aria-label="Loading"></span>' : ''}
          <button type="button" class="ghost sm" data-act="refresh" title="Reload">Refresh</button>
        </div>
        <div class="whs-tools whs-zone-row">${zoneRowHtml()}</div>
        ${sc ? `<div class="whs-scope-line"><strong>${esc(sc.label || 'All accounts')}</strong>${chars.length ? `<span class="muted"> · ${chars.length} character${chars.length === 1 ? '' : 's'}</span>` : ''}
          <div class="whs-chars">${chars.slice(0, 40).map((g) => `<span class="chip">${esc(g.name)}</span>`).join('')}${chars.length > 40 ? `<span class="chip">+${chars.length - 40}</span>` : ''}</div></div>` : ''}
      </section>
      ${error ? `<section class="panel glass whs-error" role="alert"><strong>Statistics are not available</strong><p>${esc(error)}</p><button type="button" class="sm" data-act="refresh">Try again</button></section>` : ''}
      <div class="whs-tiles">
        ${RES.map((k) => `<div class="card glass whs-tile r-${k}">
          <div class="k">${resIcon(k)}${esc(resLabel(k))} · ${esc(cap)}</div>
          <div class="v tnum" title="${esc(full(gainOf(k)))}">${esc(abbr(gainOf(k)))}</div>
          <div class="s"><span>avg <strong title="${esc(full(gainOf(k) / units))}">${esc(abbr(gainOf(k) / units))}</strong>/${perTxt}</span>${cur && kind === 'day' ? `<span>${curName} <strong>${esc(abbr(SOURCES.reduce((s, [src]) => s + fin(cur.gains[src]?.[k]), 0)))}</strong></span>` : ''}</div>
        </div>`).join('')}
      </div>
      <h2 class="whs-sec">Gains by source</h2>
      <div class="whs-split">
        <section class="card glass" id="whs-chart-card" aria-labelledby="whs-chart-h">
          <div class="whs-card-head"><h3 id="whs-chart-h">${kind === 'day' ? 'Daily' : 'Hourly'} gains · ${esc(resName)}</h3><span class="whs-sp"></span>
            <button type="button" class="sm" id="whs-table" aria-pressed="${ui.table}">${ui.table ? 'Chart view' : 'Table view'}</button></div>
          <div class="whs-chart-sub"><div class="whs-legend">${SOURCES.map(([, l, c]) => `<span><i class="sw" style="background:${c}"></i>${esc(l)}</span>`).join('')}</div>
            <span class="whs-sp"></span><span class="whs-cap">${esc(cap)} · ${esc(tzMode() === 'utc' ? 'UTC' : `UTC${tzOffset(LOCAL_TZ)}`)}</span></div>
          ${!anyData && !loading && data ? '<div class="whs-empty"><strong>No statistics in this range</strong>Totals accumulate from decoded resource changes while the bot server captures traffic.</div>'
            : !buckets.length ? '<div class="whs-skeleton"></div>' : ui.table ? tableView(buckets, kind) : stackedChart(buckets, kind, width)}
        </section>
        <section class="card glass" aria-labelledby="whs-gov-h">
          <div class="whs-card-head"><h3 id="whs-gov-h">${oneChar ? `Spent · ${esc(cap)}` : `Breakdown · ${esc(cap)}`}</h3></div>
          ${oneChar ? '' : `${breakdownHtml(data?.breakdown, cap)}
            <div class="whs-h4">By character · ${esc(cap)}</div><div class="whs-stack">${perGov.slice().sort((a, b) => govVal(b[1]) - govVal(a[1])).map(([g, v]) => `
            <div><div class="whs-line"><span>${esc(g)}</span><span class="whs-sp"></span><strong class="tnum" title="${esc(full(govVal(v)))}">${esc(abbr(govVal(v)))}</strong></div>
            <div class="whs-track"><div class="whs-fill" style="width:${Math.min(100, (govVal(v) / govMax) * 100).toFixed(1)}%"></div></div></div>`).join('') || '<div class="muted">No data</div>'}</div>
            <div class="whs-h4">Spent · ${esc(cap)}</div>`}
          <div class="whs-stack whs-tight">
            ${RES.filter((k) => fin(spent[k]) > 0 || k === 'gold').map((k) => `<div class="whs-line r-${k}">${resIcon(k)}<span>${esc(resLabel(k))}</span><span class="whs-sp"></span>
              ${cur && kind === 'day' ? `<span class="dim tnum" title="${esc(full(cur.spent[k] || 0))}">${curName} ${esc(abbr(cur.spent[k] || 0))}</span>` : ''}
              <strong class="tnum" title="${esc(full(spent[k]))}">${esc(abbr(spent[k]))}</strong></div>`).join('')}
            <div class="hint">Tech donations and other spending.</div>
          </div>
        </section>
      </div>
      <h2 class="whs-sec">Activity</h2>
      <div class="whs-split">
        <div class="whs-counts">${COUNT_LABELS.map(([k, l]) => `<div class="card glass whs-count ${k === 'rejectedActions' && fin(counts[k]) ? 'alert' : ''}">
          <div class="k">${esc(l)}</div><div class="v tnum">${esc(full(counts[k]))}</div>
          <div class="s">${cur ? `${curName}: ${esc(full(cur.counts[k]))}` : `avg ${esc((Math.round((fin(counts[k]) / units) * 10) / 10).toLocaleString('en-US'))}/${perTxt}`}</div></div>`).join('')}</div>
        <section class="card glass" aria-labelledby="whs-items-h">
          <div class="whs-card-head"><h3 id="whs-items-h">Items received · ${esc(cap)}</h3></div>
          <div class="whs-items">${(Array.isArray(tot.itemsReceived) ? tot.itemsReceived : []).slice().sort((a, b) => fin(b.count) - fin(a.count)).slice(0, 12).map((it) =>
            `<div class="it"><span>${esc(it.name || `Item ${it.id}`)}</span><b>×${esc(full(it.count))}</b></div>`).join('') || '<div class="muted">Nothing received in this period.</div>'}</div>
        </section>
      </div>`;
    view = { buckets, kind };
  }

  // ---------------------------------------------------------------- loading
  async function getJson(path, params) {
    const q = new URLSearchParams(params);
    if (ui.member) q.set('member', ui.member);
    const res = await fetch(`/wh/api/stats/${path}?${q}`, { headers: { Accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store' });
    let j = null;
    try { j = await res.json(); } catch { /* not JSON */ }
    if (!res.ok) throw new Error((j && (j.message || j.error)) || `The statistics service answered ${res.status}.`);
    return j;
  }
  async function loadScopes() {
    try { scopes = await getJson('scopes', {}); error = null; } catch (e) { scopes = null; error = e.message; }
    if (scopes && !scopeValues().has(ui.scope)) ui.scope = 'all';
  }
  async function load() {
    const my = ++seq;
    loading = true; render();
    try {
      const r = activeRange();
      const j = await getJson('scope', { scope: ui.scope, from: r.from.toISOString(), to: r.to.toISOString(), tz: tzId(), bucket: r.bucket });
      if (my !== seq) return;
      data = j && typeof j === 'object' ? j : null;
      error = null; loadedTz = tzId();
    } catch (e) {
      if (my !== seq) return;
      error = e.message; data = null;
    }
    loading = false; render();
  }
  async function loadAll() {
    const my = seq + 1;
    loading = true; render();
    await loadScopes();
    if (!scopes) { seq = my; loading = false; data = null; render(); return; }
    await load();
  }

  // ---------------------------------------------------------------- events
  const closePicker = (focus = true) => { if (!ui.picker) return; ui.picker = null; render(); if (focus) root.querySelector('#whs-open')?.focus(); };
  function openPicker() {
    const tz = tzId(), r = activeRange();
    const from = ui.range === 'custom' && ui.custom ? new Date(ui.custom.from) : r.from;
    const to = ui.range === 'custom' && ui.custom ? new Date(ui.custom.to) : ceilMinute(r.to);
    ui.picker = { fd: dateStr(from, tz), ft: timeStr(from, tz), td: dateStr(to, tz), tt: timeStr(to, tz), preset: '' };
  }
  function refreshSummary() {
    const s = root.querySelector('#whs-sum');
    if (s) s.innerHTML = pickerSummary(ui.picker);
    root.querySelectorAll('.whs-preset').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.preset === ui.picker.preset)));
  }
  function applyPicker() {
    const r = readPicker(ui.picker);
    if (r.error) { refreshSummary(); return; }
    ui.custom = { from: r.from.toISOString(), to: r.to.toISOString() };
    ui.range = 'custom'; ui.picker = null; persistRange(); load();
  }
  root.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !root.contains(b)) return;
    if (b.dataset.range) {
      if (b.dataset.range === 'custom') { if (ui.picker) closePicker(false); else { openPicker(); render(); root.querySelector('[data-pk="fd"]')?.focus(); } return; }
      ui.picker = null;
      if (ui.range === b.dataset.range) { render(); return; }
      ui.range = b.dataset.range; persistRange(); load();
    } else if (b.dataset.preset && ui.picker) {
      const pr = presetRange(b.dataset.preset), tz = tzId();
      Object.assign(ui.picker, { fd: dateStr(pr[0], tz), ft: timeStr(pr[0], tz), td: dateStr(pr[1], tz), tt: timeStr(pr[1], tz), preset: b.dataset.preset });
      root.querySelectorAll('[data-pk]').forEach((inp) => { inp.value = ui.picker[inp.dataset.pk]; });
      refreshSummary();
    } else if (b.dataset.rngact === 'apply') applyPicker();
    else if (b.dataset.rngact === 'cancel') closePicker();
    else if (b.dataset.rngact === 'reset') { ui.picker = null; ui.range = '1d'; persistRange(); load(); }
    else if (b.dataset.rngact === 'edit') { openPicker(); render(); root.querySelector('[data-pk="fd"]')?.focus(); }
    else if (b.dataset.tz) { if (tzMode() !== b.dataset.tz) document.getElementById('tzswitch')?.click(); }   // the header switch owns the zone ('rok:tz' reloads)
    else if (b.dataset.res) { ui.res = b.dataset.res; render(); }
    else if (b.id === 'whs-table') { ui.table = !ui.table; render(); }
    else if (b.dataset.act === 'refresh') loadAll();
  });
  root.addEventListener('change', (e) => {
    const id = e.target.id;
    if (id === 'whs-scope') { ui.scope = e.target.value; lsSet('whs.scope', ui.scope); load(); }
    else if (id === 'whs-member') { ui.member = e.target.value; lsSet('whs.member', ui.member); ui.scope = 'all'; scopes = null; data = null; loadAll(); }
  });
  root.addEventListener('input', (e) => {
    const k = e.target.dataset?.pk;
    if (!k || !ui.picker) return;
    ui.picker[k] = e.target.value; ui.picker.preset = ''; refreshSummary();
  });
  root.addEventListener('keydown', (e) => {
    if (!ui.picker) return;
    if (e.key === 'Escape') { e.preventDefault(); closePicker(); }
    else if (e.key === 'Enter' && e.target.dataset?.pk) { e.preventDefault(); applyPicker(); }
  });
  document.addEventListener('mousedown', (e) => { if (ui.picker && !e.target.closest?.('#whs-pop, #whs-open, .whs-chip')) closePicker(false); });
  window.addEventListener('rok:tz', () => {
    if (tzId() === loadedTz) return;
    if (ui.picker) {
      const r = readPicker(ui.picker);
      if (!r.error) { const tz = tzId(); Object.assign(ui.picker, { fd: dateStr(r.from, tz), ft: timeStr(r.from, tz), td: dateStr(r.to, tz), tt: timeStr(r.to, tz) }); }
    }
    load();
  });
  let rz = 0, lastW = root.clientWidth;
  window.addEventListener('resize', () => {
    clearTimeout(rz);
    rz = setTimeout(() => { if (Math.abs(root.clientWidth - lastW) > 30) { lastW = root.clientWidth; if (!ui.picker) render(); } }, 200);
  });

  // tooltip (content is escaped; created once)
  const tip = document.createElement('div');
  tip.className = 'whs-tip'; tip.id = 'whs-tip'; tip.setAttribute('role', 'tooltip');
  document.body.appendChild(tip);
  const hide = () => tip.classList.remove('show');
  function showTip(g, x, yy) {
    const d = view.buckets[+g.dataset.i];
    if (!d || d.startD > Date.now()) { hide(); return; }
    const vals = SOURCES.map(([k, l, c]) => ({ l, c, v: pick(d.gains[k], ui.res) }));
    const tot = vals.reduce((s, v) => s + v.v, 0);
    const zone = tzMode() === 'utc' ? 'UTC' : `UTC${tzOffset(LOCAL_TZ, d.startD)}`;
    tip.innerHTML = `<div class="h">${esc(bucketTitle(d, view.kind))} <span class="z">${esc(zone)}${isNow(d) ? ' · so far' : ''}</span></div>
      ${vals.slice().reverse().map((v) => `<div class="r"><i class="sw" style="background:${v.c}"></i>${esc(v.l)}<b title="${esc(full(v.v))}">${esc(abbr(v.v))}</b></div>`).join('')}
      <div class="r whs-tip-tot">Total<b>${esc(abbr(tot))}</b></div>`;
    tip.classList.add('show');
    const w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = `${Math.max(6, Math.min(window.innerWidth - w - 10, x + 14))}px`;
    tip.style.top = `${Math.max(10, yy - h - 12)}px`;
  }
  root.addEventListener('mousemove', (e) => { const g = e.target.closest?.('.col'); if (g) showTip(g, e.clientX, e.clientY); else hide(); });
  root.addEventListener('mouseleave', hide);
  root.addEventListener('click', (e) => { const g = e.target.closest?.('.col'); if (g && window.matchMedia('(hover: none)').matches) showTip(g, e.clientX, e.clientY); });
  root.addEventListener('focusin', (e) => { const g = e.target.closest?.('.col'); if (g) { const r = g.getBoundingClientRect(); showTip(g, r.left + r.width / 2, r.top + 40); } });
  root.addEventListener('focusout', hide);

  if (boot.noServers) { loading = false; scopes = null; render(); return; }
  render();
  loadAll();
})();
