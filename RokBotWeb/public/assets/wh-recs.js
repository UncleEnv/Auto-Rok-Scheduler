// RoK Bot Portal - Warhorn bot page: "Recommendations" tab (Warhorn v2 Phase C batch 2a, 2026-12-01).
// Port of Warhorn's js/views/recommendations.js (Advisor: round critical path, conclusions, issues, per-character march conclusions, action plan,
// commander roster, gear / sculpture / talent / crafting plans, gem march sets) and js/views/gemsets.js. The META guide (js/views/meta.js) is the
// second sub-view of the same tab: wh-meta.js registers window.WhMeta, this file owns the tab, the controls and the data loading.
// Data: the bot-scoped read proxy (wh-data.js -> /wh/api/bot/<agent>/<emu>/d/...): accounts/<config>/recommendations?days=N,
// accounts/<config>/meta (advisor/meta when the bot has no config yet). One account payload carries every character, so switching the character
// is local (Warhorn's governors/<name>/recommendations is the same data and is not needed).
// Not ported: game-art icons (CSP img-src 'self'; Warhorn serves them from its own store - commanders are a rarity-coloured hexagon with their
// initials, resources a coloured letter), the account picker (the bot page is ONE account), deep links (#/recommendations/<account>/<governor>).
// SECURITY: everything from the service goes through esc(); numbers through fin(); no inline handlers, no eval.
(() => {
  'use strict';
  const host = document.getElementById('wh-recs');
  const W = window.WhData;
  if (!host || !W) return;
  const { esc, fin, abbr, enc } = W;
  // ADDED 2026-12-01 (review): lookups keyed by server strings must ignore Object.prototype members ("constructor", "__proto__" ...)
  const own = (o, k) => (k != null && Object.hasOwn(o, k) ? o[k] : undefined);
  let boot = {};
  try { boot = JSON.parse(document.getElementById('wh-boot')?.textContent || '{}') || {}; } catch { boot = {}; }
  const cfg = typeof boot.config === 'string' ? boot.config : '';
  const base = typeof boot.base === 'string' ? boot.base : '';
  if (!base) { host.hidden = true; return; }

  const DAYS = [3, 7, 14, 30];
  const RES_LABEL = { gold_ml: 'Gold ML', gold: 'Gold', stone: 'Stone', wood: 'Wood', food: 'Food' };
  const GLYPH = { gold_ml: 'M', gold: 'G', stone: 'S', wood: 'W', food: 'F' };
  const ACC = { good: ['good', 'Model accuracy: good'], fair: ['live', 'Model accuracy: fair'], poor: ['warn', 'Model accuracy: poor'], untested: ['off', 'Model: untested'] };
  const SEV = { high: ['bad', 'High', 0], medium: ['warn', 'Medium', 1], low: ['live', 'Low', 2] };
  const VERDICT = { ok: ['good', 'OK'], improve: ['live', 'Improve'], bottleneck: ['warn', 'Bottleneck'], problem: ['bad', 'Problem'] };
  const KIND_ICON = { pairing: 'user', gear: 'shield', talent: 'star', sculpture: 'book', craft: 'gear', troops: 'march', alliance: 'crest', city: 'city', bot: 'play', info: 'info' };
  const KIND_LABEL = { pairing: 'Re-pair', gear: 'Gear', talent: 'Talents', sculpture: 'Sculptures', craft: 'Craft', troops: 'Troops', alliance: 'Alliance', city: 'City', bot: 'Bot', info: 'Info' };
  const SRC_LABEL = { talent: 'Talents', gear: 'Gear', set: 'Set bonus', 'skill-primary': 'Primary skills', 'skill-secondary': 'Secondary skills' };
  const CONF = { high: 'good', medium: 'live', low: 'warn' };
  const RAR = { 5: 'legendary', 4: 'epic', 3: 'elite', 2: 'adv', 1: 'adv', legendary: 'legendary', epic: 'epic', elite: 'elite', advanced: 'adv', adv: 'adv', normal: 'adv' };
  const ICONS = {
    check: 'M5 12.5l4.5 4.5L19 7.5', alert: 'M12 4 3 20h18z M12 10v4.5 M12 17.5v.01', info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z M12 11v5 M12 8v.01',
    user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4.5 20c.8-3.6 3.7-5.5 7.5-5.5s6.7 1.9 7.5 5.5', shield: 'M12 3 19 6v5.5c0 4.4-3 7.7-7 9.2-4-1.5-7-4.8-7-9.2V6z',
    star: 'M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 17l-5.2 2.7 1-5.9-4.3-4.1 5.9-.8z', book: 'M5 4.5h9a3 3 0 0 1 3 3V20H8a3 3 0 0 1-3-3z M5 17a3 3 0 0 1 3-3h9',
    gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M12 3v3 M12 18v3 M3 12h3 M18 12h3 M5.6 5.6l2.1 2.1 M16.3 16.3l2.1 2.1 M18.4 5.6l-2.1 2.1 M7.7 16.3l-2.1 2.1',
    march: 'M4 20V5 M4 5h11l-2 4 2 4H4', crest: 'M12 3 19 6v5.5c0 4.4-3 7.7-7 9.2-4-1.5-7-4.8-7-9.2V6z M12 8v8', city: 'M4 20V10l5-3v13 M9 20V4l7 3v13 M3 20h18',
    play: 'M8 5v14l11-7z', rec: 'M5 19V9 M12 19V5 M19 19v-7',
  };
  const icon = (n) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${ICONS[n] || ICONS.info}"/></svg>`;

  // ---------------------------------------------------------------- formatting (ports of the helpers of recommendations.js)
  const arr = (v) => (Array.isArray(v) ? v : []);
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const num1 = (v) => { v = fin(v); return Math.abs(v) < 10 && v % 1 ? v.toFixed(1) : v.toFixed(0); };
  const pp = (v) => (!isNum(v) ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${num1(Math.abs(v))}%`);
  const ppPlain = (v) => (!isNum(v) ? '—' : `${num1(v)}%`);
  const mult = (m) => (!isNum(m) ? '—' : `×${m.toFixed(2)}`);
  function mins(m) {
    if (!isNum(m)) return '—';
    const t = Math.round(Math.abs(m));
    const s = t >= 60 ? `${Math.floor(t / 60)}h ${String(t % 60).padStart(2, '0')}m` : `${t}m`;
    return m < 0 ? `−${s}` : s;
  }
  const dmin = (m) => (!isNum(m) ? '—' : m === 0 ? '±0m' : `${m < 0 ? '−' : '+'}${mins(Math.abs(m))}`);
  const resName = (r) => RES_LABEL[r] || (r ? String(r)[0].toUpperCase() + String(r).slice(1) : '?');
  const resKey = (r) => (Object.hasOwn(RES_LABEL, r) ? r : 'gold');
  const rIcon = (r) => `<span class="whr-res r-${resKey(r)}" title="${esc(resName(r))}" aria-hidden="true">${GLYPH[resKey(r)]}</span>`;
  const chip = (cls, text, tip = '') => `<span class="chip ${cls}"${tip ? ` title="${esc(tip)}"` : ''}>${esc(text)}</span>`;
  const emptyNote = (t) => `<p class="muted whr-none">${esc(t)}</p>`;
  const f0 = (v) => (v == null ? '—' : esc(Math.round(fin(v))));
  const f1 = (v) => (v == null ? '—' : esc(Math.round(fin(v) * 10) / 10));
  const empty = (ic, title, text, extra = '') => `<div class="whr-empty">${icon(ic)}<strong>${esc(title)}</strong>${text ? `<span>${esc(text)}</span>` : ''}${extra}</div>`;

  function commanderAvatar(c) {
    const rar = RAR[c?.rarity] || 'none';
    const name = String(c?.name || (c?.id != null ? `Hero #${c.id}` : '?'));
    const ini = name.replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter((w) => /^[\p{Lu}\p{N}]/u.test(w)).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
    const lv = c?.level ? `<span class="ca-lv">${esc(c.level)}</span>` : '';
    return `<span class="cmd-av rar-${esc(rar)}" aria-hidden="true"><span class="ca-ring"></span><span class="ca-face"><span class="ca-ini">${esc(ini)}</span></span>${lv}</span>`;
  }
  const heroInline = (h, cls = '') => (h ? `<span class="rec-hero ${cls}" title="${esc(`${h.name} · Lv ${h.level ?? '?'} · ${h.star ?? '?'}★`)}">${commanderAvatar(h)}<span class="nm">${esc(h.name)}</span></span>` : '<span class="muted">—</span>');
  const pairInline = (p) => (p ? `<span class="whr-pair">${heroInline(p.primary)}${p.secondary ? `<span class="whr-plus">+</span>${heroInline(p.secondary, 'sec')}` : '<span class="muted whr-plus">+ any</span>'}</span>` : '<span class="muted">not set</span>');
  const section = (id, title, right, body, cls = '') => `<section class="panel glass whr-sec ${cls}" aria-labelledby="h-${id}">
    <div class="card-head"><h2 class="card-title" id="h-${id}">${esc(title)}</h2><span class="spacer"></span>${right || ''}</div>${body}</section>`;

  // ---------------------------------------------------------------- gem march sets (port of gemsets.js)
  const gearLine = (m) => {
    const g = arr(m.gear);
    if (!g.length) return '<span class="muted">no gathering gear owned</span>';
    return g.map((x) => {
      const where = x.alreadyWorn ? 'already on him' : x.inBag ? 'in the bag' : x.from ? `now on ${x.from.name}` : '';
      return `<span class="chip ${x.alreadyWorn ? 'good' : 'off'}" title="${esc(`${x.slotName}${where ? ' · ' + where : ''}${x.special ? ' · special talent' : ''}`)}">${esc(x.name)}${where ? ` <span class="muted">(${esc(where)})</span>` : ''}</span>`;
    }).join(' ');
  };
  function gemGov(g, n, withName) {
    const rows = arr(g[`marches${n}`]);
    const notes = arr(g.notes).map((t) => `<p class="muted whr-none">${esc(t)}</p>`).join('');
    return `<div class="whr-gemgov">
      ${withName ? `<h3>${esc(g.governor)} <span class="muted" style="font-weight:500;font-size:12px">· ~${f0(g[`gph${n}`])} gems/h in total</span></h3>` : `<p class="muted whr-none">Total ~${f0(g[`gph${n}`])} gems/h with ${n} marches.</p>`}
      ${rows.length ? rows.map((m, i) => `<div class="whr-tp owned" title="${esc(m.why || '')}">
          <span class="muted tnum" style="width:18px">${i + 1}</span>${heroInline(m.primary)}<span class="whr-plus">+</span>${heroInline(m.secondary, 'sec')}<span class="spacer"></span>
          <b class="tnum" title="Expected gems per hour of this march (trip model)">~${f0(m.gemsPerHour)} gems/h</b>
          <span class="tnum muted" title="Gathering Speed + Gem Gathering Speed of the pair, gear included">+${f1(m.gatherPct)}% gathering</span>
          <span class="tnum muted" title="March speed of the pair">+${f1(m.marchPct)}% march speed</span>
          ${m.noGatherSecondary ? '<span class="chip warn" title="The secondary adds no gathering speed">no gathering secondary</span>' : ''}
          <span class="muted rl-note">Gear: ${gearLine(m)}${m.gearPct ? ` <span class="tnum">(+${f1(m.gearPct)}% gathering)</span>` : ''}</span></div>`).join('') : '<p class="muted whr-none">No commanders with captured detail yet.</p>'}
      ${notes}</div>`;
  }
  /** gems: GemAdvice | null; n: 5|6|7; only: governor name to show (null = all). '' when the server has no gem data. */
  function gemSection(gems, n, only) {
    if (!gems) return '';
    const govs = arr(gems.governors).filter((g) => !only || g.governor === only);
    const m = gems.model;
    const model = m ? `<p class="muted whr-none" style="font-size:12px">Trip model: ${f0(m.gemsPerTrip)} gems per trip, ${f0(m.distanceTiles)} tiles each way, base walk ${esc(m.walkTilesPerSec)} tiles/s, base gather ${esc(m.gatherGemsPerSec)} gems/s (calibrated on live gem marches).</p>` : '';
    const seg = `<div class="whr-seg" role="group" aria-label="Number of gem marches">${[5, 6, 7].map((k) => `<button type="button" data-gemn="${k}" data-fid="gemn:${k}" aria-pressed="${k === n}">${k} marches</button>`).join('')}</div>`;
    return section('adv-gems', 'Gem farming marches', seg, `<p class="muted whr-none">${esc(gems.scoring || '')}</p>${model}
      ${govs.length ? govs.map((g) => gemGov(g, n, !only)).join('') : '<p class="muted whr-none">No character data yet.</p>'}`, 'adv-gems');
  }

  // ---------------------------------------------------------------- Recommendations renderer
  function recMain(ui) {
    const data = ui.rec.data;
    const gov = arr(data?.governors).find((g) => g.governor === ui.govName) || arr(data?.governors)[0] || null;

    const roundBanner = () => {
      const r = data.round;
      if (!r) return section('adv-round', 'Round length', '', emptyNote('No round estimate yet (no marches with a known gather rate).'));
      const cp = r.criticalPath;
      const list = arr(r.marches);
      const maxM = Math.max(1, ...list.map((x) => Math.max(fin(x.minutes), fin(x.recommendedMinutes))));
      const saved = r.savedMinutes;
      const stat = (lbl, val, cls = '', tip = '') => `<div class="whr-stat ${cls}" title="${esc(tip)}"><span class="lbl">${esc(lbl)}</span><b>${val}</b></div>`;
      return section('adv-round', 'Round length', '<span class="muted" style="font-size:12px">the slowest march of all characters decides the next round</span>', `
        <div class="whr-stats">
          ${stat('Now (predicted)', mins(r.currentMinutes), '', 'Model prediction for the current setup')}
          ${stat('After changes', mins(r.recommendedMinutes), saved > 0 ? 'good' : '', 'With the recommended pairs and gear')}
          ${stat('Saved per round', saved > 0 ? `−${mins(saved)}` : saved < 0 ? `+${mins(-saved)}` : '—', saved > 0 ? 'good' : '', 'currentMinutes − recommendedMinutes')}
          ${r.observedMinutes != null ? stat('Observed', mins(r.observedMinutes), '', 'Measured dispatch-to-return of the slowest march') : ''}
        </div>
        ${cp ? `<div class="whr-crit">${icon('alert')}<div><b>Critical path:</b> ${esc(cp.governor)} · preset ${esc(cp.preset)} ${rIcon(cp.resource)} ${esc(resName(cp.resource))} · <b>${mins(cp.minutes)}</b>
          ${cp.reason ? `<div class="muted">${esc(cp.reason)}</div>` : ''}</div></div>` : ''}
        ${list.length ? `<div class="whr-bars" role="list" aria-label="All marches of the account">${list.map((x) => `
          <div role="listitem"><button type="button" class="whr-bar${x.critical ? ' crit' : ''}" data-gov="${esc(x.governor)}" data-fid="bar:${esc(x.governor)}:${esc(x.slot)}" title="${esc(`${x.governor} preset ${x.preset} ${resName(x.resource)}: now ${mins(x.minutes)}, recommended ${mins(x.recommendedMinutes)}`)}">
            <span class="ab-name">${esc(x.governor)}</span><span class="ab-res">${rIcon(x.resource)}<span class="muted">p${esc(x.preset)}</span></span>
            <span class="ab-track"><i class="ab-now" style="width:${Math.max(1, fin(x.minutes) / maxM * 100).toFixed(1)}%"></i>${x.recommendedMinutes != null ? `<i class="ab-rec" style="left:${Math.min(100, (fin(x.recommendedMinutes) / maxM) * 100).toFixed(1)}%"></i>` : ''}</span>
            <span class="ab-v tnum">${mins(x.minutes)}</span><span class="ab-v tnum muted">${x.recommendedMinutes != null ? `→ ${mins(x.recommendedMinutes)}` : ''}</span>
          </button></div>`).join('')}</div>
          <div class="muted whr-legend"><i class="ab-sw now"></i>current <i class="ab-sw rec"></i>recommended · Gold ML marches run for hours and are not on the critical path</div>` : ''}`);
    };
    const headline = () => {
      const h = arr(data.headline);
      return h.length ? section('adv-head', 'Conclusions', '', `<ul class="whr-headline">${h.map((t) => `<li>${icon('check')}<span>${esc(t)}</span></li>`).join('')}</ul>`) : '';
    };
    const issues = () => {
      const all = arr(data.issues).slice().sort((a, b) => (own(SEV, a.severity)?.[2] ?? 9) - (own(SEV, b.severity)?.[2] ?? 9));
      const shown = ui.issueFilter === 'char' && gov ? all.filter((i) => i.scope === 'account' || i.governor === gov.governor) : all;
      const count = (sev) => all.filter((i) => i.severity === sev).length;
      const right = `<div class="whr-sevs">${['high', 'medium', 'low'].map((s) => (count(s) ? chip(SEV[s][0], `${count(s)} ${SEV[s][1].toLowerCase()}`) : '')).join('')}</div>
        <div class="whr-seg" role="group" aria-label="Issue filter"><button type="button" data-ifilter="all" data-fid="if:all" aria-pressed="${ui.issueFilter !== 'char'}">All</button>
        <button type="button" data-ifilter="char" data-fid="if:char" aria-pressed="${ui.issueFilter === 'char'}" title="Account-wide issues plus the selected character">Selected</button></div>`;
      const body = shown.length ? `<div class="whr-issues">${shown.map((i) => {
        const [cls, label] = own(SEV, i.severity) || ['off', String(i.severity || '?')];
        const sl = i.scope === 'account' ? 'Account' : i.scope === 'preset' ? `Preset ${i.preset ?? ''}`.trim() : 'Character';
        const ev = i.evidence && typeof i.evidence === 'object' ? Object.entries(i.evidence) : [];
        return `<article class="whr-issue sev-${esc(i.severity)}">
          <div class="ai-top">${chip(cls, label)}<b class="ai-title">${esc(i.title)}</b><span class="spacer"></span><span class="chip off" title="Scope">${esc(sl)}${i.governor ? ` · ${esc(i.governor)}` : ''}</span></div>
          ${i.message ? `<p class="ai-msg">${esc(i.message)}</p>` : ''}
          ${i.action ? `<p class="ai-act">${icon('check')}<span>${esc(i.action)}</span></p>` : ''}
          ${ev.length ? `<div class="ai-ev muted">${ev.map(([k, v]) => `<span>${esc(k)}: <b>${esc(v !== null && typeof v === 'object' ? JSON.stringify(v) : v)}</b></span>`).join('')}</div>` : ''}
        </article>`;
      }).join('')}</div>` : `<div class="whr-empty small">${icon('check')}No issues detected${ui.issueFilter === 'char' ? ' for this selection' : ''}.</div>`;
      return section('adv-issues', 'Issues', right, body);
    };
    const tabs = () => {
      const govs = arr(data.governors);
      if (!govs.length) return '';
      const crit = data.round?.criticalPath?.governor;
      const live = typeof boot.bot?.character === 'string' ? boot.bot.character : '';
      return `<div class="whr-strip" role="tablist" aria-label="Characters">${govs.map((g) => {
        const sel = g.governor === gov?.governor;
        const mine = arr(data.issues).filter((i) => i.governor === g.governor);
        const n = mine.length, hi = mine.some((i) => i.severity === 'high');
        return `<button type="button" role="tab" class="char-chip${g.governor === live ? ' live' : ''}" data-gov="${esc(g.governor)}" data-fid="tab:${esc(g.governor)}" aria-selected="${sel}" tabindex="${sel ? 0 : -1}">
          <span class="cc-txt"><span class="cc-name">${esc(g.governor)}${g.role === 'main' ? '<span class="role">Main</span>' : ''}</span>
            <span class="cc-sub">${g.alliance ? esc(g.alliance) : '<span style="color:var(--warn)">no alliance</span>'}${g.lostKingdom ? ' · <span style="color:#ffe3a1" title="Lost Kingdom: global bonuses are volatile">LK</span>' : ''}${g.governor === crit ? ' · <span style="color:var(--bad)" title="Owns the account critical path">critical</span>' : ''}${g.governor === live ? ' · logged in' : ''}</span></span>
          ${n ? `<span class="chip ${hi ? 'bad' : 'warn'} adv-badge" title="${n} issue(s)">${n}</span>` : ''}</button>`;
      }).join('')}</div>`;
    };
    const partsList = (s) => {
      const parts = arr(s?.parts);
      return !parts.length ? '<p class="muted whr-none">No breakdown.</p>'
        : `<ul class="rec-list">${parts.map((p) => `<li><span class="chip off">${esc(SRC_LABEL[p.source] || p.source)}</span><span class="nm">${esc(p.label)}</span><span class="spacer"></span><b>${pp(p.pct)}</b></li>`).join('')}</ul>`;
    };
    const statLine = (s) => {
      if (!s) return '';
      const bits = [
        `<span title="Gather bonus from the commander pair"><span class="muted">commander</span> <b>${pp(s.commanderPct)}</b></span>`,
        `<span title="Bonus learned for this character: VIP, alliance, research, ..."><span class="muted">global</span> <b>${pp(s.globalPct)}</b></span>`,
        `<span title="Total gather multiplier"><span class="muted">total</span> <b>${mult(s.multiplier)}</b></span>`,
        s.ratePerHour != null ? `<span><span class="muted">rate</span> <b>${abbr(s.ratePerHour)}/h</b></span>` : '',
        s.load != null ? `<span title="Load of the preset; node holds ${s.nodeAmount != null ? abbr(s.nodeAmount) : '?'}"><span class="muted">load</span> <b>${abbr(s.load)}</b> <span class="muted">/ L${esc(s.nodeLevel ?? '?')} node ${s.nodeAmount != null ? abbr(s.nodeAmount) : '?'}</span></span>` : '',
        s.loadLimited ? '<span class="chip warn" title="The preset carries less than the node holds: more troops or load would shorten nothing, but the march returns with less">load-limited</span>' : '',
      ].filter(Boolean);
      return `<div class="whr-statline">${bits.join('')}</div>`;
    };
    const obsLine = (s) => {
      const o = s?.observed;
      if (!o) return '<p class="muted whr-none">No observed march for this exact pair yet.</p>';
      return `<p class="whr-obs"><span class="muted">Observed:</span> round trip <b>${mins(o.roundTripMinutes)}</b> · ${mult(o.multiplier)} · ${esc(o.samples)} sample${o.samples === 1 ? '' : 's'}${o.lastAt ? ` · last ${esc(String(o.lastAt).slice(0, 16).replace('T', ' '))}` : ''}</p>`;
    };
    const marchCard = (g, m) => {
      const key = `${g.governor}:${m.slot}`;
      const open = ui.open.has(key);
      const v = m.verdict || {};
      const [vc, vl] = own(VERDICT, v.level) || ['off', String(v.level || '—')];
      const cur = m.current, rec = m.recommended;
      const critMin = data.round?.criticalPath?.minutes;
      const vsCrit = cur && critMin != null ? fin(cur.roundTripMinutes) - fin(critMin) : null;
      const gain = m.deltaMinutes;
      const bodyId = `am-${key.replace(/[^A-Za-z0-9_-]/g, '_')}`;
      return `<article class="whr-march v-${esc(v.level || 'none')}${m.isCriticalPath ? ' crit' : ''}">
        <button type="button" class="am-head" data-march="${esc(key)}" aria-expanded="${open}" aria-controls="${esc(bodyId)}" data-fid="march:${esc(key)}">
          <span class="am-res">${rIcon(m.resource)}<span><b>${esc(m.label || resName(m.resource))}</b><span class="muted am-preset">preset ${esc(m.preset)}</span></span></span>
          <span class="am-pair">${pairInline(cur)}</span>
          <span class="am-chips">${chip(vc, vl)}${m.isCriticalPath ? chip('bad', 'Account critical path', 'The slowest march of the whole account') : m.isGovernorBottleneck ? chip('warn', 'Slowest of this character') : ''}</span>
          <span class="am-time tnum">${cur ? `<b>${mins(cur.roundTripMinutes)}</b>${m.isMotherLode ? '' : vsCrit != null && vsCrit !== 0 ? `<span class="muted" title="Versus the account's critical path">${dmin(vsCrit)}</span>` : ''}` : '<span class="muted">—</span>'}</span>
          <span class="am-mult tnum">${cur ? `<b>${mult(cur.multiplier)}</b><span class="muted">${pp(cur.commanderPct)} cmd</span>` : ''}</span>
          <span class="am-load tnum">${cur?.load != null ? `<b>${abbr(cur.load)}</b><span class="muted">of ${cur.nodeAmount != null ? abbr(cur.nodeAmount) : '?'} L${esc(cur.nodeLevel ?? '?')}</span>` : ''}</span>
          <span class="am-rec">${rec ? `<span class="am-arrow">→</span>${pairInline(rec)}<span class="am-gain ${gain != null && gain < 0 ? 'good' : ''} tnum">${gain != null ? dmin(gain) : ''}</span>` : '<span class="muted">best pair already</span>'}</span>
          <span class="am-chev">${open ? '▾' : '▸'}</span>
        </button>
        ${v.headline ? `<p class="am-headline">${esc(v.headline)}</p>` : ''}
        ${open ? `<div class="am-body" id="${esc(bodyId)}"><div class="am-cols">
            <div><h4>Current ${cur ? chip(CONF[cur.confidence] || 'off', `${cur.confidence || '?'} confidence`) : ''}</h4>${statLine(cur)}${partsList(cur)}${obsLine(cur)}
              ${cur ? `<p class="muted whr-none">Gather ${mins(cur.gatherMinutes)} + 2 × travel ${mins(cur.travelMinutes)} = ${mins(cur.roundTripMinutes)}</p>` : ''}</div>
            ${rec ? `<div><h4>Recommended ${chip(CONF[rec.confidence] || 'off', `${rec.confidence || '?'} confidence`)}</h4>${statLine(rec)}${partsList(rec)}
              <p class="muted whr-none">Gather ${mins(rec.gatherMinutes)} + 2 × travel ${mins(rec.travelMinutes)} = ${mins(rec.roundTripMinutes)}</p></div>` : ''}
          </div>${arr(v.details).length ? `<ul class="whr-details">${arr(v.details).map((d) => `<li>${esc(d)}</li>`).join('')}</ul>` : ''}</div>` : ''}
      </article>`;
    };
    const marches = (g) => {
      const list = arr(g.marches);
      return section('adv-marches', 'March conclusions', '<span class="muted" style="font-size:12px">tap a card for the bonus breakdown</span>',
        list.length ? `<div class="whr-marches">${list.map((m) => marchCard(g, m)).join('')}</div>` : `<div class="whr-empty small">${icon('info')}No march presets configured for this character.</div>`);
    };
    const pctG = (v) => (!isNum(v) ? '—' : pp(v * 100));
    const summary = (g) => {
      const gl = g.global;
      const gtxt = gl ? `Global bonus (${esc(gl.source || '?')}, ${esc(gl.samples ?? 0)} samples): food ${pctG(gl.food)} · wood ${pctG(gl.wood)} · stone ${pctG(gl.stone)} · gold ${pctG(gl.gold)}` : '';
      return `<div class="whr-summary"><p class="whr-sum-line">${esc(g.summary || '')}</p>
        <div class="muted whr-sum-meta">
          ${g.slowestMinutes != null ? `<span>Slowest march <b>${mins(g.slowestMinutes)}</b>${g.recommendedSlowestMinutes != null ? ` → <b class="good">${mins(g.recommendedSlowestMinutes)}</b>` : ''}</span>` : ''}
          ${gtxt ? `<span title="Learned from this character's observed marches">${gtxt}</span>` : ''}
          ${g.lostKingdom ? '<span class="chip gold" title="Global bonuses are volatile in the Lost Kingdom">Lost Kingdom: lower confidence</span>' : ''}
          ${g.alliance ? `<span class="chip off">${esc(g.alliance)}</span>` : '<span class="chip warn">no alliance</span>'}
        </div></div>`;
    };
    const actions = (g) => {
      const list = arr(g.actions).slice().sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99));
      return section('adv-actions', 'Action plan', '<span class="muted" style="font-size:12px">most valuable first</span>', list.length ? `<ol class="whr-actions">${list.map((a, i) => `
        <li class="whr-action k-${esc(a.kind)}"><span class="aa-n">${i + 1}</span>
          <span class="aa-ic" title="${esc(KIND_LABEL[a.kind] || a.kind)}">${icon(KIND_ICON[a.kind] || 'info')}</span>
          <div class="aa-body"><div class="aa-title"><b>${esc(a.title)}</b>${a.preset != null ? `<span class="chip off">preset ${esc(a.preset)}</span>` : ''}<span class="chip off">${esc(KIND_LABEL[a.kind] || a.kind || '')}</span></div>
            ${a.detail ? `<div class="muted aa-detail">${esc(a.detail)}</div>` : ''}
            ${arr(a.heroes).length ? `<div class="aa-heroes">${arr(a.heroes).map((h) => heroInline(h)).join('')}</div>` : ''}</div>
          <span class="aa-gain tnum">${a.gainMinutes != null ? `<b class="good">${dmin(-Math.abs(fin(a.gainMinutes)))}</b>` : ''}${a.gainPp != null ? `<span class="muted">${pp(a.gainPp)}</span>` : ''}</span>
        </li>`).join('')}</ol>` : `<div class="whr-empty small">${icon('check')}Nothing to change for this character.</div>`);
    };
    const skillPips = (c) => {
      const gs = new Set(arr(c.gatherSkills).map((s) => s.slot));
      const sk = arr(c.skills);
      if (!sk.length) return `<span class="muted">${esc(c.skillsCode || '—')}</span>`;
      const tip = arr(c.gatherSkills).map((s) => `S${s.slot} ${s.name} Lv${s.level}${s.text ? `: ${s.text}` : ''}`).join('\n');
      return `<span class="whr-pips" title="${esc(`${c.skillsCode || ''}${c.expertise ? ' · expertise' : ''}${tip ? `\n${tip}` : ''}`)}" aria-label="Skills ${esc(c.skillsCode || '')}">${sk.map((lv, i) => `<i class="pip l${fin(lv)}${gs.has(i + 1) ? ' g' : ''}">${esc(lv)}</i>`).join('')}</span>`;
    };
    const resPct = (o) => (o ? ['food', 'wood', 'stone', 'gold'].map((r) => `<span class="rp${fin(o[r]) <= 0 ? ' z' : ''}" title="${esc(resName(r))} ${pp(o[r])}">${rIcon(r)}${o[r] == null ? '—' : Math.round(fin(o[r]))}</span>`).join('') : '<span class="muted">—</span>');
    const commanders = (g) => {
      const list = arr(g.commanders);
      const roles = (x) => arr(x).map((u) => `<span class="chip ${u.role === 'primary' ? 'live' : 'off'}" title="${esc(u.role)}">p${esc(u.preset)}${u.role === 'primary' ? '' : 's'}</span>`).join('') || '<span class="muted">—</span>';
      return section('adv-cmds', 'Commanders', '<span class="muted" style="font-size:12px">gathering-relevant commanders you own · % = modelled gather bonus per resource</span>',
        list.length ? `<div class="tbl-wrap"><table class="tbl whr-tbl"><thead><tr>
          <th>Commander</th><th title="Level / star">Lv</th><th title="Skill levels; highlighted pips carry gathering or load effects">Skills</th><th title="Talent points spent / available">Talents</th><th>Gear</th>
          <th title="Bonus when this commander is the primary">As primary</th><th title="Bonus when this commander is the secondary (skills only)">As secondary</th><th>Used in</th><th>Recommended</th></tr></thead>
          <tbody>${list.map((c) => {
            const t = c.talent;
            const gear = arr(c.gear);
            const unspent = t ? fin(t.points) - fin(t.spent) : 0;
            return `<tr>
              <td>${heroInline(c.hero)}</td>
              <td class="tnum">${esc(c.hero?.level ?? '?')} <span class="muted">${esc(c.hero?.star ?? '?')}★</span></td>
              <td>${skillPips(c)}</td>
              <td class="tnum" title="${t ? esc(`${t.spent}/${t.points} points spent, ${t.gatherTreePoints ?? 0} in the Gathering tree`) : ''}">${t ? `${esc(t.spent)}/${esc(t.points)}${unspent > 0 ? ` <span class="chip warn" title="Unspent talent points">+${unspent}</span>` : ''}${t.resourceMastery ? ` ${rIcon(t.resourceMastery)}` : ''}` : '<span class="muted">—</span>'}</td>
              <td class="tnum" title="${esc(gear.map((p) => `${p.name}${p.special ? ' (special talent)' : ''} ${pp(p.pct)}`).join('\n'))}">${gear.length ? `${gear.length} pc${gear.some((p) => p.special) ? ' <span class="whr-star" title="Special-talent piece">★</span>' : ''}` : '<span class="muted">0</span>'}</td>
              <td>${resPct(c.asPrimary)}</td><td>${resPct(c.asSecondary)}</td><td>${roles(c.usedIn)}</td><td>${roles(c.recommendedIn)}</td></tr>`;
          }).join('')}</tbody></table></div>` : `<div class="whr-empty small">${icon('info')}No gathering commanders in the latest roster snapshot.</div>`);
    };
    const half = (title, right, body) => `<section class="panel glass whr-sec"><div class="card-head"><h2 class="card-title">${esc(title)}</h2><span class="spacer"></span>${right || ''}</div>${body}</section>`;
    const gearPlan = (g) => {
      const p = g.gearPlan;
      const moves = arr(p?.moves), unused = arr(p?.unused), notes = arr(p?.notes);
      return half('Gear plan', '', !moves.length && !unused.length && !notes.length ? emptyNote('No gear moves recommended.') : `
        ${moves.length ? `<ul class="rec-list">${moves.map((m) => `<li><b class="nm">${esc(m.piece)}</b><span class="muted">slot ${esc(m.slot)}</span>
          ${m.from ? heroInline(m.from) : '<span class="chip off">from the bag</span>'}<span class="whr-plus">→</span>${heroInline(m.to)}<span class="spacer"></span><b class="good tnum">${pp(m.gainPp)}</b></li>`).join('')}</ul>` : ''}
        ${unused.length ? `<h4>Unused in the bag</h4><div class="whr-tags">${unused.map((u) => `<span class="chip off">${esc(u.piece)}</span>`).join('')}</div>` : ''}
        ${notes.length ? `<ul class="whr-details">${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}`);
    };
    const sculptures = (g) => {
      const list = arr(g.sculptures);
      return half('Sculptures', '<span class="muted" style="font-size:12px">skill upgrades are random</span>', list.length ? `<ul class="rec-list">${list.map((s) => `<li>${heroInline(s.hero)}<span class="whr-pips"><i class="pip">${esc(s.skillsCode || '?')}</i></span>
        <span class="spacer"></span><span class="muted" title="Sculptures held (hero-specific / universal)">have ${esc(s.have ?? 0)}${s.universalHave ? ` + ${esc(s.universalHave)} univ.` : ''}</span>
        <span title="About this many sculptures to reach 5555">to max <b>${abbr(s.toMax ?? 0)}</b></span><b class="good tnum">${pp(s.gainPpIfMaxed)}</b>
        ${s.advice ? `<span class="muted rl-note">${esc(s.advice)}</span>` : ''}</li>`).join('')}</ul>` : emptyNote('No sculpture investment recommended.'));
    };
    const talents = (g) => {
      const list = arr(g.talents);
      return half('Talents', '', list.length ? `<ul class="rec-list">${list.map((t) => `<li>${heroInline(t.hero)}<span class="spacer"></span>
        <span class="tnum" title="Spent / available; Gathering tree points">${esc(t.spent)}/${esc(t.points)} <span class="muted">· gather ${esc(t.gatherTreePoints ?? 0)}</span></span>
        ${fin(t.unspent) > 0 ? chip('warn', `${fin(t.unspent)} unspent`) : ''}${t.resourceMastery ? rIcon(t.resourceMastery) : ''}${t.legal === false ? chip('bad', 'illegal tree') : ''}
        ${t.advice ? `<span class="muted rl-note">${esc(t.advice)}</span>` : ''}</li>`).join('')}</ul>` : emptyNote('Talents are in order.'));
    };
    const crafting = (g) => {
      const list = arr(g.crafting);
      return half('Crafting', '', list.length ? `<ul class="rec-list">${list.slice(0, 12).map((o) => `<li class="${o.gainPct > 0 ? '' : 'lowc'}"><b class="nm">${esc(o.name)}</b><span class="muted">${esc(o.slotName || (o.slot != null ? `slot ${o.slot}` : ''))}</span><span class="spacer"></span>
        <b class="tnum ${o.gainPct > 0 ? 'good' : ''}">${pp(o.gainPct)}</b>${o.canCraft ? chip('good', 'Craft now') : chip('off', 'Not yet')}
        ${arr(o.materials).length ? `<span class="muted rl-note">${arr(o.materials).map((m) => `${esc(m.name)} ${abbr(m.have ?? 0)}/${abbr(m.need ?? 0)}`).join(', ')}${o.goldNeed != null ? ` · gold ${abbr(o.goldHave ?? 0)}/${abbr(o.goldNeed)}` : ''}</span>` : ''}</li>`).join('')}</ul>` : emptyNote('Nothing to craft from the current bag.'));
    };
    const metaLink = () => section('adv-meta', 'META guide', '<button type="button" class="sm" data-sub="meta" data-fid="meta-link">Open</button>',
      '<p class="muted whr-none">Principles, best pairings per resource, the Gathering talent tree with the build through it, gear rules and progression are in the META guide (the second view of this tab).</p>');

    const r = ui.rec;
    if (!cfg) return empty('info', 'No configuration yet', 'The bot server has not told the portal which account this bot runs, so there are no recommendations to show. The META guide does not need it.');
    if (r.loading && !data) return '<div class="whr-skel"></div>';
    if (r.err) return empty('alert', 'Could not load the advisor', r.err, '<button type="button" class="sm" data-reload>Retry</button>');
    if (!data) return '';
    if (!arr(data.governors).length) return `${roundBanner()}${headline()}${issues()}${empty('info', 'No characters linked to this account yet', arr(data.model?.notes).join(' '))}${metaLink()}`;
    return `${roundBanner()}${headline()}${issues()}${tabs()}
      <div class="whr-char" role="tabpanel" aria-label="${esc(gov?.governor || '')}">
        ${gov ? `${marches(gov)}${summary(gov)}${actions(gov)}${commanders(gov)}${gemSection(data.gems, ui.gemN, gov.governor)}
        <div class="whr-grid">${gearPlan(gov)}${sculptures(gov)}${talents(gov)}${crafting(gov)}</div>` : ''}
      </div>${metaLink()}`;
  }

  // ---------------------------------------------------------------- tab: controls + data
  const ui = {
    sub: 'rec', days: 7, govName: typeof boot.bot?.character === 'string' ? boot.bot.character : '', open: new Set(), issueFilter: 'all', gemN: 7,
    res: 'gold_ml', heroId: 0, metaGov: '', nodeId: 0,
    rec: { data: null, err: null, loading: false, seq: 0, key: '' }, meta: { data: null, err: null, loading: false, seq: 0 },
  };
  let started = false;
  const subSeg = () => `<div class="whr-seg whr-sub" role="group" aria-label="View">
    <button type="button" data-sub="rec" data-fid="sub:rec" aria-pressed="${ui.sub === 'rec'}">Recommendations</button>
    <button type="button" data-sub="meta" data-fid="sub:meta" aria-pressed="${ui.sub === 'meta'}">META guide</button></div>`;
  function controls() {
    if (ui.sub === 'meta') {
      return `<div class="panel glass whr-controls"><div class="row">${subSeg()}<span class="lbl muted" style="margin-left:6px">Resource</span>
        <div class="whr-seg" role="group" aria-label="Resource">${['gold_ml', 'gold', 'stone', 'wood', 'food'].map((r) => `<button type="button" data-mres="${r}" data-fid="mres:${r}" aria-pressed="${r === ui.res}">${rIcon(r)}${esc(resName(r))}</button>`).join('')}</div>
        <span class="spacer"></span>${cfg ? `<span class="chip off" title="Account (this bot's config)">${esc(cfg)}</span>` : ''}</div></div>`;
    }
    const d = ui.rec.data, m = d?.model, v = m?.validation;
    const [mc, ml] = !d ? ['off', ''] : !m?.available ? ['off', 'Model: no static data'] : (own(ACC, v?.accuracy) || ACC.untested);
    const tip = !m ? '' : !m.available ? arr(m.notes).join(' ') : `${m.formula || ''} Validated on ${v?.marches ?? 0} marches (${v?.exact ?? 0} within the game's rounding), RMS ${v?.rmsPp ?? '?'} pp. ${arr(m.notes).join(' ')}`;
    return `<div class="panel glass whr-controls"><div class="row">${subSeg()}<span class="lbl muted" style="margin-left:6px">Window</span>
      <div class="whr-seg" role="group" aria-label="Window in days">${DAYS.map((x) => `<button type="button" data-days="${x}" data-fid="days:${x}" aria-pressed="${x === ui.days}">${x}d</button>`).join('')}</div>
      <button type="button" class="sm" data-reload data-fid="reload"${ui.rec.loading ? ' disabled' : ''}>↻ ${ui.rec.loading ? 'Loading…' : 'Refresh'}</button><span class="spacer"></span>
      ${ml ? `<span class="chip ${mc}" title="${esc(tip)}">${esc(ml)}${v?.rmsPp != null && m?.available ? ` · ±${esc(v.rmsPp)} pp` : ''}</span>` : ''}
      ${d?.generatedAt ? `<span class="muted" style="font-size:12px">${esc(String(d.generatedAt).slice(0, 16).replace('T', ' '))} UTC</span>` : ''}
      ${cfg ? `<span class="chip off" title="Account (this bot's config)">${esc(cfg)}</span>` : ''}</div></div>`;
  }
  const api = { esc, fin, arr, isNum, pp, ppPlain, mins, resName, rIcon, chip, heroInline, emptyNote, section, icon, empty, gemSection, abbr };
  function render() {
    const focus = document.activeElement?.closest?.('#wh-recs') ? document.activeElement.dataset?.fid : null;
    const scrolls = [...host.querySelectorAll('.mt-scroll')].map((e) => e.scrollLeft);
    let main = '';
    if (ui.sub === 'meta') main = window.WhMeta ? window.WhMeta.main(ui, { ...api, cfg, boot }) : empty('alert', 'META guide unavailable', 'The META script did not load. Reload the page.');
    else main = recMain(ui);
    const loading = ui.sub === 'meta' ? ui.meta.loading && ui.meta.data : ui.rec.loading && ui.rec.data;
    host.innerHTML = `<div class="whr">${controls()}<div class="whr-main${loading ? ' is-loading' : ''}">${main}</div></div>`;
    host.querySelectorAll('.mt-scroll').forEach((e, i) => { if (scrolls[i]) e.scrollLeft = scrolls[i]; });
    if (focus) host.querySelector(`[data-fid="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  }
  async function loadRec() {
    if (!cfg) { render(); return; }
    const my = ++ui.rec.seq;
    ui.rec.loading = true; ui.rec.err = null; render();
    try {
      const d = await W.botGet(base, `accounts/${enc(cfg)}/recommendations`, { days: ui.days });
      if (my !== ui.rec.seq) return;
      ui.rec.data = d && typeof d === 'object' ? d : null;
      const names = arr(ui.rec.data?.governors).map((g) => g.governor);
      if (!names.includes(ui.govName)) ui.govName = names[0] || '';
    } catch (e) { if (my === ui.rec.seq) { ui.rec.err = e.message; ui.rec.data = null; } }
    if (my === ui.rec.seq) { ui.rec.loading = false; render(); }
  }
  async function loadMeta() {
    const my = ++ui.meta.seq;
    ui.meta.loading = true; ui.meta.err = null; render();
    try {
      const d = await W.botGet(base, cfg ? `accounts/${enc(cfg)}/meta` : 'advisor/meta');
      if (my !== ui.meta.seq) return;
      ui.meta.data = d && typeof d === 'object' ? d : null;
      if (!arr(ui.meta.data?.commanders).some((c) => c.governor === ui.metaGov && c.hero?.id === ui.heroId)) { ui.metaGov = ''; ui.heroId = 0; }
    } catch (e) { if (my === ui.meta.seq) { ui.meta.err = e.message; ui.meta.data = null; } }
    if (my === ui.meta.seq) { ui.meta.loading = false; render(); }
  }
  function show() {
    if (started) return;
    started = true;
    render();
    loadRec();
  }
  function setSub(s) {
    ui.sub = s;
    render();
    if (s === 'meta' && !ui.meta.data && !ui.meta.loading) loadMeta();
  }

  host.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !host.contains(b)) return;
    const d = b.dataset;
    if (d.sub) { setSub(d.sub); return; }
    if (d.gov) { ui.govName = d.gov; render(); return; }
    if (d.days) { ui.days = +d.days; loadRec(); return; }
    if (d.gemn) { ui.gemN = +d.gemn; render(); return; }
    if (d.ifilter) { ui.issueFilter = d.ifilter; render(); return; }
    if (d.march) { if (ui.open.has(d.march)) ui.open.delete(d.march); else ui.open.add(d.march); render(); return; }
    if (d.mres) { ui.res = d.mres; render(); return; }
    if (d.node) { const id = +d.node; ui.nodeId = ui.nodeId === id ? 0 : id; render(); return; }
    if ('nodeClear' in d) { ui.nodeId = 0; render(); return; }
    if ('reload' in d) { if (ui.sub === 'meta') loadMeta(); else loadRec(); }
  });
  host.addEventListener('change', (e) => {
    if (e.target.id !== 'mt-cmd') return;
    const sv = String(e.target.value), cut = sv.lastIndexOf('|');   // CHANGED 2026-12-01 (review): a governor name may contain '|'
    const g = cut >= 0 ? sv.slice(0, cut) : sv, h = cut >= 0 ? sv.slice(cut + 1) : '';
    ui.metaGov = g || ''; ui.heroId = h ? +h : 0;
    render();
    host.querySelector('[data-fid="mt-cmd"]')?.focus();
  });
  // roving arrow-key navigation across the character tabs
  host.addEventListener('keydown', (e) => {
    const t = e.target.closest?.('[role="tab"][data-gov]');
    if (!t || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const govs = arr(ui.rec.data?.governors).map((g) => g.governor);
    let i = govs.indexOf(t.dataset.gov);
    if (i < 0) return;
    if (e.key === 'ArrowRight') i = (i + 1) % govs.length;
    else if (e.key === 'ArrowLeft') i = (i - 1 + govs.length) % govs.length;
    else i = e.key === 'Home' ? 0 : govs.length - 1;
    e.preventDefault();
    ui.govName = govs[i]; render();
    host.querySelector(`[data-fid="tab:${CSS.escape(govs[i])}"]`)?.focus();
  });

  // The tab is shown by warhorn.js (data-wh-tab / data-wh-panel): start loading when it first becomes visible.
  document.querySelectorAll('[data-wh-tab="recs"]').forEach((b) => b.addEventListener('click', show));
  const panel = host.closest('[data-wh-panel]');
  const startIfVisible = () => { if (panel && !panel.hidden) show(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startIfVisible); else startIfVisible();
  window.addEventListener('hashchange', () => setTimeout(startIfVisible, 0));
})();
