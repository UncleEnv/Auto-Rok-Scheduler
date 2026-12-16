// RoK Bot Portal - Warhorn bot page: march bars + return timeline (ported from Warhorn's views/marches.js), March setup + Settings editor
// (ported from views/settingsform.js; field-by-field table in RokBotWeb/README.md "Warhorn bot page").
// Data comes from <script id="wh-boot" type="application/json"> (server rendered, never executed); saving POSTs the FULL settings to
// /warhorn/<agent>/<emu>/settings which queues `apply_settings` for the bot server; the answer is polled and shown.
//
// SECURITY RULES for this file (everything from the bot server is untrusted data, a member can pair a fake server):
//  * every interpolation into an HTML string goes through esc() (text / attributes) or fin() (numbers: finite + clamped);
//  * lookups into tables use has() (Object.hasOwn), never `x in table` / table[x] with agent-chosen keys ("constructor");
//  * names used in ids / keys (city tasks, features) must pass safeKey(); loops over agent-sized data are bounded.
(() => {
  'use strict';
  const bootEl = document.getElementById('wh-boot');
  if (!bootEl) return;
  const boot = JSON.parse(bootEl.textContent || '{}');
  const csrf = document.querySelector('meta[name=csrf]')?.content || '';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  // ================================================================ safe helpers
  const esc = (s) => String(s ?? '').replace(/[&<>"'`]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
  /** A finite number clamped to [lo, hi]; anything else (strings that are not numbers, objects, Infinity, NaN) gives the default. */
  const fin = (v, d = 0, lo = -Infinity, hi = Infinity) => {
    const x = typeof v === 'number' || typeof v === 'string' ? +v : NaN;
    return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d;
  };
  const has = (o, k) => (typeof k === 'string' || typeof k === 'number') && Object.hasOwn(o, k);
  const safeKey = (k) => /^[a-z0-9_]{1,40}$/.test(String(k));
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

  // ================================================================ formatting (Warhorn format.js, zone = the portal's Local/UTC switch)
  const NNBSP = ' ';
  const full = (n) => {
    if (n === null || n === undefined || Number.isNaN(n)) return '—';
    const neg = n < 0;
    return (neg ? '−' : '') + Math.trunc(Math.abs(n)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, NNBSP);
  };
  /** Mirrors the in-game HUD: under 100,000 the full number with commas, above that one truncated decimal ("920.0K"). */
  const abbr = (n) => {
    if (n === null || n === undefined || Number.isNaN(n) || !Number.isFinite(n)) return '—';
    const neg = n < 0, a = Math.abs(n);
    let out;
    if (a < 100000) out = Math.trunc(a).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    else {
      const [v, u] = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']].find(([x]) => a >= x) || [1e12, 'T'];
      out = (Math.trunc((a / v) * 10) / 10).toFixed(1) + u;
    }
    return (neg ? '−' : '') + out;
  };
  const clock = (sec) => {
    if (sec === null || sec === undefined || !isFinite(sec)) return '—';
    sec = Math.max(0, Math.floor(sec));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    const p = (x) => String(x).padStart(2, '0');
    return h ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`;
  };
  const tzId = () => (window.rokZone ? window.rokZone() : (Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'));
  const dtf = (tz, o) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, ...o });
  const zonedParts = (d, tz = tzId()) => {
    const p = {};
    dtf(tz, { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' })
      .formatToParts(d instanceof Date ? d : new Date(d)).forEach(({ type, value }) => { p[type] = value; });
    return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second };
  };
  const fmtTime = (iso) => { const d = iso instanceof Date ? iso : new Date(iso); return isNaN(d) ? '' : dtf(tzId(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d); };
  const fmtDateTime = (iso) => {
    const d = iso instanceof Date ? iso : new Date(iso);
    if (isNaN(d)) return '';
    const yr = zonedParts(d).y !== zonedParts(new Date()).y;
    return `${dtf(tzId(), { day: 'numeric', month: 'short', ...(yr ? { year: 'numeric' } : {}) }).format(d)} ${fmtTime(d)}`;
  };
  const ago = (ms) => {
    const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    return s < 5 ? 'just now' : s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86400)} d ago`;
  };
  const RES_LABEL = { food: 'Food', wood: 'Wood', stone: 'Stone', gold: 'Gold', gems: 'Gems', gold_ml: 'Gold ML' };
  const resLabel = (r) => (has(RES_LABEL, r) ? RES_LABEL[r] : typeof r === 'string' && r ? r.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : 'Unknown');
  const RES_GLYPH = { food: 'F', wood: 'W', stone: 'S', gold: 'G', gems: '', gold_ml: 'ML' };
  const resIcon = (r) => { const k = has(RES_GLYPH, r) ? r : 'gold'; return `<span class="res-ic r-${k}" aria-hidden="true">${RES_GLYPH[k]}</span>`; };
  const ICON_MARCH = '<svg class="ic" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/></svg>';
  const ICON_MARCH_S = ICON_MARCH.replace(/width="16" height="16"/, 'width="11" height="11"');
  const ICON_WAIT = '<svg class="ic" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
  const ICON_CHECK = '<svg class="ic" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg>';

  // ================================================================ march bars (Warhorn views/marches.js, same phases / colours / estimates / ticking)
  const STALE_MS = 10 * 60e3;
  const RAR = { 5: ['legendary', 'Legendary'], 4: ['epic', 'Epic'], 3: ['elite', 'Elite'], 2: ['adv', 'Advanced'], 1: ['adv', 'Normal'] };
  for (const [k, v] of Object.entries({ legendary: 5, epic: 4, elite: 3, advanced: 2, adv: 2, normal: 1 })) RAR[k] = RAR[v];
  const rarOf = (v) => (typeof v === 'string' || typeof v === 'number' ? (has(RAR, String(v)) ? RAR[String(v)] : null) : null);
  const ST = { marching: ['live', 'Marching'], gathering: ['good', 'Gathering'], returning: ['warn', 'Returning'], home: ['off', 'Home'], unknown: ['off', 'Unknown'] };
  const tms = (iso) => { if (typeof iso !== 'string' && typeof iso !== 'number') return null; const v = Date.parse(iso); return Number.isFinite(v) ? v : null; };
  const ph = (m) => ({ start: tms(m.start) ?? tms(m.predictedArrival), end: tms(m.end) ?? tms(m.predictedEnd), back: tms(m.returnEta) ?? tms(m.predictedHome) });
  const predicted = (m) => m.phaseSource === 'predicted';
  /** The marches of a payload as a bounded list of objects (the agent's data is untrusted: no non-arrays, no 10^9 entries). */
  const marchList = (d) => (isObj(d) && Array.isArray(d.marches) ? d.marches.filter(isObj).slice(0, 100) : []);
  function estTip(m) {
    const f = (x) => (x ? fmtTime(x) : '?');
    const gate = m.homeBasis ? ` Finish and home are the round gate's time (${m.homeBasis}) — the bot starts the next round only after it.` : '';
    const src = m.predictedRateSource;
    return `Estimated: this character was switched away before the game reported this march's arrival. Predicted from the dispatch (distance ÷ march speed, node amount ÷ the commander's gather rate): arrives ${f(m.predictedArrival)}, finishes ${f(m.predictedEnd)}, home ${f(m.predictedHome)}.${gate} Live data replaces it at the next login.${src && src !== 'commander' ? ` Rate estimated from ${src === 'model' ? "this governor's other marches + the commander's talents / gear" : src === 'governor' ? "this governor's other commanders" : "the account's typical rate"} (no own rate yet) — less accurate.` : ''}${m.predictedStandardNode ? ' Node size assumed (standard full node).' : ''}`;   // always passed through esc() where it is used
  }
  /** Status as of `now`: the status ages between updates, so roll it forward along the march's own timeline. A march from the LIVE packet queue is home only when the game said so. */
  function liveStatus(m, now = Date.now()) {
    const s = typeof m.status === 'string' && has(ST, m.status) ? m.status : 'unknown';
    const { start, end, back } = ph(m);
    const etaHome = !m.fromQueue && back != null && now >= back;
    if (s === 'marching' && start != null && now >= start) return end != null && now >= end ? (etaHome ? 'home' : 'returning') : 'gathering';
    if (s === 'gathering' && end != null && now >= end) return etaHome ? 'home' : 'returning';
    if (s === 'returning' && etaHome) return 'home';
    return s;
  }
  function rateOf(m) {
    const live = fin(m.ratePerHour, 0, 0, 1e12);
    if (live) return live;
    const total = fin(m.total, 0, 0, 1e13);
    const { start, end } = ph(m);
    return total && start != null && end != null && end > start ? total / ((end - start) / 3600e3) : 0;
  }
  function gatheredAt(m, fetchedAt, now) {
    const total = fin(m.total, 0, 0, 1e13);
    const rate = rateOf(m) / 3600000;
    const { start, end } = ph(m);
    if (predicted(m) && m.status === 'gathering' && start != null) {
      const g = rate * Math.max(0, Math.min(now, end ?? now) - start);
      return total ? Math.max(0, Math.min(total, g)) : Math.max(0, g);
    }
    const g0 = fin(m.gatheredNow, 0, 0, 1e13);
    let g;
    if (m.status === 'gathering') g = g0 + rate * Math.max(0, Math.min(now, end ?? now) - fetchedAt);
    else if (m.status === 'marching') g = start != null && now > start ? rate * (Math.min(now, end ?? now) - start) : 0;
    else g = g0;
    return total ? Math.max(0, Math.min(total, g)) : Math.max(0, g);
  }
  function outOf(d, now = Date.now()) {
    const out = marchList(d).filter((m) => liveStatus(m, now) !== 'home').length;
    return { out, size: Math.max(fin(d?.queueSize, 0, 0, 50), out) };
  }
  function whenText(iso) {
    const v = tms(iso);
    if (v == null) return '';
    const a = zonedParts(new Date(v)), b = zonedParts(new Date());
    return (a.y === b.y && a.mo === b.mo && a.d === b.d) || (v > Date.now() && v - Date.now() < 12 * 3600e3) ? fmtTime(iso) : fmtDateTime(iso);
  }
  const sinceText = (ms) => {
    const m = Math.max(0, Math.floor(ms / 60000));
    if (m < 1) return '<1m';
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    return h < 24 ? `${h}h ${String(m % 60).padStart(2, '0')}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
  };
  function commanderAvatar(c, cls = '') {
    const rar = (rarOf(c?.rarity) || ['none'])[0];
    const name = String(c?.name || (c?.id != null ? `Hero #${c.id}` : '?'));
    const ini = name.replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter((w) => /^[\p{Lu}\p{N}]/u.test(w)).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
    const lv = c?.level ? `<span class="ca-lv">${esc(c.level)}</span>` : '';
    return `<span class="cmd-av rar-${rar} ${esc(cls)}" aria-hidden="true"><span class="ca-ring"></span><span class="ca-face"><span class="ca-ini">${esc(ini)}</span></span>${lv}</span>`;
  }
  function cmdHtml(c, i) {
    const [, lbl] = rarOf(c.rarity) || ['none', ''];
    const name = String(c.name || `Hero ${c.id}`);
    return `<span class="mq-c ${i ? 'sec' : ''}" title="${esc(name)}${lbl ? ` · ${lbl}` : ''}${c.level ? ` · Lv ${esc(c.level)}` : ''}${i ? ' · secondary' : ' · primary'}">
      ${commanderAvatar(c, i ? 'sm' : '')}<span class="mq-cn">${esc(c.name || `Hero #${c.id}`)}</span></span>`;
  }
  const cmdsHtml = (list, fallback = '') => {
    const cs = (Array.isArray(list) ? list : []).filter(isObj).slice(0, 2);
    return cs.length ? cs.map(cmdHtml).join('') : `<span class="mq-c none">${esc(fallback || 'Commanders unknown')}</span>`;
  };
  function badgeHtml(p, src) {
    const known = p != null && (typeof p === 'number' || typeof p === 'string');
    const tip = known ? `Preset ${p}${src ? ` · identified by ${src === 'bot' ? 'the bot (the preset it selected for this march)' : src === 'game' ? 'the game loadout' : 'learned from dispatches'}` : ''}` : 'Preset not identified yet';
    return `<div class="mq-badge ${known ? '' : 'unk'}" title="${esc(tip)}"><span class="mq-n">${known ? esc(p) : '?'}</span><span class="mq-pl">${known ? 'Preset' : 'Unassigned'}</span></div>`;
  }
  function loadLeftHtml(m, live) {
    if (m.loadLeft == null || m.capacity == null) return '';
    const cap = fin(m.capacity, 0, 0, 1e13), left = fin(m.loadLeft, 0, 0, 1e13);
    const unit = m.resource === 'gems' ? ' gems' : '';
    const carried0 = fin(m.carried, 0, 0, 1e13);
    const carriedNow = Math.max(0, Math.min(cap, cap - left));
    const tickAttrs = live ? ` data-left data-carried="${carried0}" data-cap="${cap}" data-unit="${esc(unit)}"` : '';
    const one = (v) => `${abbr(v)}${unit}`;
    const num = (v) => (unit ? full(Math.round(v)) : abbr(v));
    let hint = '';
    if (m.limitedBy === 'load') hint = '<span class="mq-hint load" title="This march fills up before the node is empty: the node keeps the rest.">fills up first</span>';
    else if (m.limitedBy === 'node') { const sp = fin(m.spareAfterNode, 0, 0, 1e13); hint = `<span class="mq-hint node" title="The node runs out first; the march leaves with ${esc(full(sp))}${esc(unit)} of its load still free.">node empties first${sp ? ` · ${esc(one(sp))} spare` : ''}</span>`; }
    return `<div class="mq-sub mq-load"><span title="Troop load carried / capacity of this march (still free now: ${esc(full(left))}${esc(unit)})">Load: <b class="tnum"${tickAttrs}>${esc(num(carriedNow))}</b> / ${esc(num(cap))}${esc(unit)}</span>${hint}</div>`;
  }
  function rowHtml(m, presetSrc, fetchedAt, now) {
    const st = liveStatus(m, now);
    const [chip, label] = ST[st];
    const r = typeof m.resource === 'string' ? m.resource : 'unknown';
    const total = fin(m.total, 0, 0, 1e13);
    const g = gatheredAt(m, fetchedAt, now);
    const rateH = rateOf(m);
    const { start, end, back } = ph(m);
    const chained = fin(m.redirects, 0, 0, 1e6) > 0;
    const disp = (chained ? tms(m.redirectedAt) : null) ?? tms(m.dispatchedAt);
    const startIso = m.start ?? m.predictedArrival, endIso = m.end ?? m.predictedEnd, backIso = m.returnEta ?? m.predictedHome;
    const est = predicted(m) ? `<span class="mq-est" title="${esc(estTip(m))}" style="margin-left:6px">est.</span>` : '';
    const lvl = m.level ? ` · Lv ${esc(m.level)}` : '';
    const node = isObj(m.node) && Number.isFinite(+m.node.x) && Number.isFinite(+m.node.y) ? `X ${Math.round(+m.node.x)} · Y ${Math.round(+m.node.y)}` : 'Node unknown';
    let bar, sub, cd, dyn = '';
    const more = (st === 'gathering' || st === 'marching') ? loadLeftHtml(m, st === 'gathering') : '';
    if (st === 'marching') {
      bar = `<div class="track mq-track" ${disp != null && start != null ? `data-span="${disp},${start}"` : ''}><div class="fill marching" style="width:${disp != null && start != null ? Math.max(3, Math.min(100, ((now - disp) / (start - disp)) * 100)) : 30}%"></div></div>`;
      sub = `<span${chained ? ' title="Sent on from its way home to another node (same march, still carrying its load)"' : ''}>${chained ? 'On to the next node' : 'On the way'}${total ? ` · load ${abbr(total)}` : ''}</span>${rateH ? `<span class="mq-rate">${abbr(rateH)}/h</span>` : ''}`;
      cd = start != null ? `arrives in <b class="tnum" data-end="${esc(startIso)}" data-done-text="now">${clock((start - now) / 1000)}</b>${est}` : '';
    } else if (st === 'gathering') {
      const pct = total ? Math.min(100, (g / total) * 100) : 0;
      const live = m.status === 'gathering' && !predicted(m);
      const t0 = live ? fetchedAt : start;
      const g0 = live ? fin(m.gatheredNow, 0, 0, 1e13) : 0;
      dyn = total ? `data-g0="${g0}" data-rate="${rateH / 3600}" data-total="${total}" data-t0="${t0 == null ? 0 : t0}"` : '';
      bar = `<div class="track mq-track" role="progressbar" aria-label="Gathered" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(pct)}"><div class="fill" style="width:${pct}%"></div></div>`;
      sub = `<span class="mq-g" data-glabel title="${esc(full(g))} / ${esc(full(total))}">${total ? `${abbr(g)} / ${abbr(total)}` : 'Gathering'}</span>${rateH ? `<span class="mq-rate" title="Estimated gathering rate">+${abbr(rateH)}/h</span>` : ''}`;
      cd = end != null ? `finishes in <b class="tnum" data-end="${esc(endIso)}" data-done-text="0:00">${clock((end - now) / 1000)}</b>${est}` : '';
    } else if (st === 'returning') {
      bar = `<div class="track mq-track" ${end != null && back != null ? `data-span="${end},${back}"` : ''}><div class="fill returning" style="width:${end != null && back != null && back > end ? Math.max(3, Math.min(100, ((now - end) / (back - end)) * 100)) : 60}%"></div></div>`;
      sub = `<span title="${esc(full(g))}">Carrying ${abbr(g)}</span>${total ? `<span class="mq-rate">of ${abbr(total)}</span>` : ''}`;
      cd = back != null ? `home in <b class="tnum" data-end="${esc(backIso)}" data-done-text="0:00">${clock((back - now) / 1000)}</b>${est}` : '';
    } else if (st === 'home') {
      bar = '<div class="track mq-track"><div class="fill home" style="width:100%"></div></div>';
      sub = m.turnedBack
        ? '<span title="It never started gathering — e.g. its node was already taken">Turned back — never gathered</span>'
        : `<span title="${esc(full(g))}">Delivered ${abbr(g)}</span>`;
      const ret = tms(m.returnedAt);
      const homeAt = ret != null && (back == null || ret < back) ? ret : back;
      if (m.returnObserved === false && ret != null) {
        cd = `<span title="It returned while this character was offline; the game confirmed it home at the next login (${esc(fmtTime(m.returnedAt))}). The exact moment isn't sent while offline.">home · back by <b class="tnum">${esc(fmtTime(m.returnedAt))}</b></span>`;
      } else {
        cd = homeAt != null && homeAt <= now ? `home since <b class="tnum" data-since="${homeAt}">${sinceText(now - homeAt)}</b>` : 'home';
      }
    } else {
      bar = '<div class="track mq-track"><div class="fill home" style="width:0"></div></div>';
      sub = '<span>Status not decoded</span>';
      cd = '';
    }
    const eta = back != null && (st === 'gathering' || st === 'marching') ? `<span class="mq-eta" title="${esc(predicted(m) ? estTip(m) : fmtDateTime(backIso))}">back ${esc(whenText(backIso))}${predicted(m) ? ' (est.)' : ''}</span>` : '';
    return `<div class="mq-row s-${st} r-${esc(r)}" role="listitem" aria-label="Preset ${esc(m.preset ?? 'unassigned')}: ${esc(resLabel(r))}, ${esc(label)}">
      ${badgeHtml(m.preset, presetSrc)}
      <div class="mq-cmds">${cmdsHtml(m.commanders)}</div>
      <div class="mq-node">${resIcon(r)}<div><div class="mq-res">${esc(resLabel(r))}${lvl}</div><div class="mq-xy tnum">${esc(node)}</div></div></div>
      <div class="mq-prog" ${dyn}>${bar}<div class="mq-sub">${sub}</div>${more}</div>
      <div class="mq-st"><span class="chip ${chip}"><span class="dot"></span>${label}</span><div class="mq-cd">${cd}</div>${eta}</div>
    </div>`;
  }
  function emptyRowHtml(p, preset, maybeUnassigned) {
    return `<div class="mq-row empty" role="listitem" aria-label="Preset ${esc(p)}: idle, not out">
      ${badgeHtml(p, preset?.source)}
      <div class="mq-cmds">${Array.isArray(preset?.commanders) && preset.commanders.length ? cmdsHtml(preset.commanders) : '<span class="mq-c none">Commanders not learned yet</span>'}</div>
      <div class="mq-idle">Preset ${esc(p)} — idle / not out${maybeUnassigned ? '<span> · or the unassigned march below</span>' : ''}</div>
      <div class="mq-st"><span class="chip off"><span class="dot"></span>Idle</span></div>
    </div>`;
  }
  function pipsHtml(rows, size, now) {
    const sts = rows.map((m) => liveStatus(m, now)).filter((s) => s !== 'home');
    const order = { gathering: 0, marching: 1, returning: 2, unknown: 3 };
    sts.sort((a, b) => order[a] - order[b]);
    return `<span class="mq-pips" aria-hidden="true">${Array.from({ length: Math.min(50, Math.max(size, sts.length)) }, (_, i) => `<i class="${sts[i] ? `p-${sts[i]}` : ''}"></i>`).join('')}</span>`;
  }
  /** st = { data (GET /api/governors/{name}/marches), fetchedAt (ms) } */
  function marchPanelHtml(st, label, tabs) {
    const tabsHtml = tabs ? tabs.html : "", pOpen = tabs ? tabs.open : "", pClose = tabs ? "</div>" : "";
    const now = Date.now();
    const d = st.data;
    if (!isObj(d)) {
      return `<section class="mq-card" aria-label="Marches">${tabsHtml}${pOpen}<div class="mq-head"><h3 class="card-title">${ICON_MARCH} Marches</h3></div>
        <div class="mq-none">${ICON_WAIT} No marches reported for ${esc(tabs ? tabs.name : label || 'this bot')} yet — the bot server sends them while a bot runs.</div>${pClose}</section>`;
    }
    const marches = marchList(d);
    const presets = new Map((Array.isArray(d.presets) ? d.presets : []).filter(isObj).map((p) => [Math.trunc(fin(p.preset, 0)), p]));
    const { out, size } = outOf(d, now);
    const byPreset = new Map();
    const unassigned = [];
    marches.forEach((m) => {
      const k = m.preset == null ? NaN : Math.trunc(fin(m.preset, NaN));
      if (!Number.isFinite(k) || k < 1 || k > 99) unassigned.push(m);
      else { if (!byPreset.has(k)) byPreset.set(k, []); byPreset.get(k).push(m); }
    });
    const maxP = Math.min(30, Math.max(size, ...[...byPreset.keys()], 0));
    const unOut = unassigned.some((m) => liveStatus(m, now) !== 'home');
    const rows = [];
    const fa = fin(st.fetchedAt, now);
    for (let p = 1; p <= maxP; p++) {
      const ms = byPreset.get(p);
      if (ms?.length) {
        ms.sort((a, b) => (tms(a.dispatchedAt) || 0) - (tms(b.dispatchedAt) || 0)).forEach((m) => rows.push(rowHtml(m, m.presetSource || presets.get(p)?.source, fa, now)));
      } else if (p <= size) rows.push(emptyRowHtml(p, presets.get(p), unOut));
    }
    unassigned.forEach((m) => rows.push(rowHtml(m, null, fa, now)));
    const conf = tms(d.confirmedAt);
    const stale = !d.queueLive && (conf == null || now - conf > STALE_MS);
    const confHtml = conf != null
      ? `<span class="mq-conf" title="Full march queue last read at a login: ${esc(fmtDateTime(d.confirmedAt))}">${ICON_CHECK}confirmed at login <b class="tnum">${esc(whenText(d.confirmedAt))}</b></span>`
      : '<span class="mq-conf none">never confirmed at a login</span>';
    return `<section class="mq-card" aria-labelledby="mq-h">
      ${tabsHtml}${pOpen}
      <div class="mq-head">
        <h3 class="card-title" id="mq-h">${ICON_MARCH} Marches${tabs ? ` <span class="mq-who">· ${esc(tabs.name)}</span>` : ""}</h3>
        <span class="mq-count tnum"><b>${out}</b>/${size} out</span>
        ${pipsHtml(marches, size, now)}
        <span class="spacer"></span>
        ${stale && conf != null ? `<span class="mq-est" title="Nothing confirmed since the last login — statuses roll forward on the recorded ETAs">${ICON_WAIT}estimated from ETAs since last login</span>` : ''}
        ${d.queueLive ? `<span class="chip live" title="Logged in: every march change arrives from the game as it happens${d.queueChangedAt ? ` (last change ${esc(fmtTime(d.queueChangedAt))})` : ''}"><span class="dot"></span>live queue</span>` : ''}
        ${confHtml}
      </div>
      <div class="mq-list" role="list">${rows.join('')}</div>${pClose}
    </section>`;
  }

  // ---------------------------------------------------------------- multi-character return timeline (Warhorn returnTimelineHtml)
  const WIN_H = 4;
  /** rows: [{ label, key, data (marches json of that character), live, selected }] - compact per-character strip of returnEta dots. */
  function returnTimelineHtml(rowsIn) {
    const now = Date.now();
    const span = WIN_H * 3600e3;
    const usable = (Array.isArray(rowsIn) ? rowsIn : []).filter((r) => isObj(r) && isObj(r.data)).slice(0, 12);
    if (!usable.length) return '';
    const x = (ms) => Math.max(0, Math.min(100, ((ms - now) / span) * 100));
    const ticks = [];
    const p = zonedParts(new Date(now));
    const first = now + ((60 - p.mi) * 60 - p.s) * 1000;
    for (let k = first; k < now + span; k += 3600e3) if (k - now > span * 0.07) ticks.push(k);
    const grid = ticks.map((k) => `<i class="rtl-gl" style="left:${x(k)}%"></i>`).join('');
    const tickHtml = ticks.map((k) => `<span class="rtl-tick" style="left:${x(k)}%"><span>${esc(fmtTime(new Date(k)))}</span></span>`).join('');
    let soonest = Infinity, soonestWho = '';
    const lanes = usable.map((r) => {
      const label = String(r.label ?? '?');
      const out = marchList(r.data).filter((m) => liveStatus(m, now) !== 'home');
      const size = Math.max(fin(r.data.queueSize, 0, 0, 50), out.length);
      const etas = out.map((m) => ({ m, v: tms(m.returnEta) })).filter((e) => e.v != null).sort((a, b) => a.v - b.v);
      const later = etas.filter((e) => e.v > now + span).length;
      const last = etas.length && etas.length === out.length ? etas[etas.length - 1].v : null;
      if (last != null && last < soonest) { soonest = last; soonestWho = label; }
      if (!out.length && soonest > now) { soonest = now; soonestWho = label; }
      const placed = [];
      const dots = etas.filter((e) => e.v <= now + span).map((e) => {
        const px = x(e.v);
        const n = placed.filter((q) => Math.abs(q - px) < 1.2).length;
        placed.push(px);
        const st = liveStatus(e.m, now);
        const preset = e.m.preset == null ? null : String(e.m.preset);
        const tip = `${label} · ${preset != null ? `Preset ${preset}` : 'Unassigned'} · ${resLabel(e.m.resource)} — home ${fmtTime(e.m.returnEta)} (${st})`;
        const res = has(RES_LABEL, e.m.resource) ? e.m.resource : 'unknown';
        return `<span class="rtl-dot r-${res} s-${st}" style="left:${px}%;--dy:${n % 2 ? 1 : n ? -1 : 0}" title="${esc(tip)}">${esc(preset == null ? '?' : preset.slice(0, 2))}</span>`;
      }).join('');
      const endTxt = !out.length ? '<span class="rtl-ready">all home</span>'
        : last != null ? `all home <b class="tnum">${esc(whenText(new Date(last).toISOString()))}</b>` : '<span class="muted">ETA unknown</span>';
      return `<div class="rtl-row ${r.selected ? 'sel' : ''}" data-char="${esc(r.key)}">
        <span class="rtl-name">${r.live ? '<span class="chip live pulse rtl-live" aria-hidden="true"><span class="dot"></span></span>' : ''}${esc(label)}<span class="rtl-n tnum">${out.length}/${size}</span></span>
        <div class="rtl-lane">${grid}${dots}${later ? `<span class="rtl-later" title="${later} more after ${esc(fmtTime(new Date(now + span)))}">+${later} ›</span>` : ''}</div>
        <span class="rtl-end">${endTxt}</span>
      </div>`;
    }).join('');
    const head = soonest === Infinity ? ''
      : soonest <= now ? `<span class="rtl-next ready">${ICON_CHECK}<b>${esc(soonestWho)}</b> is ready for a new round now</span>`
        : `<span class="rtl-next">Next full round: <b>${esc(soonestWho)}</b> at <b class="tnum">${esc(whenText(new Date(soonest).toISOString()))}</b> · in <b class="tnum" data-end="${new Date(soonest).toISOString()}" data-done-text="now">${clock((soonest - now) / 1000)}</b></span>`;
    return `<section class="mq-card rtl-card" aria-label="Return timeline — when each character's marches come home, next ${WIN_H} hours">
      <div class="rtl-head"><span class="rtl-t">${ICON_WAIT} Return timeline</span><span class="muted">next ${WIN_H} h · dots = preset coming home</span><span class="spacer"></span>${head}</div>
      <div class="rtl-grid">
        <div class="rtl-row axis" aria-hidden="true"><span></span><div class="rtl-axis"><span class="rtl-now" style="left:0"><span>now</span></span>${tickHtml}</div><span></span></div>
        ${lanes}
      </div>
    </section>`;
  }

  /** ticks every countdown / progress bar once a second (Warhorn ui.js tick()). */
  function tick(root = document) {
    const now = Date.now();
    root.querySelectorAll('[data-end]').forEach((el) => {
      const end = Date.parse(el.dataset.end);
      if (isNaN(end)) return;
      const left = (end - now) / 1000;
      el.textContent = left > 0 ? clock(left) : (el.dataset.doneText || 'due');
    });
    root.querySelectorAll('[data-since]').forEach((el) => { el.textContent = sinceText(now - +el.dataset.since); });
    root.querySelectorAll('[data-span]').forEach((el) => {
      const [a, b] = el.dataset.span.split(',').map(Number);
      const fill = el.querySelector('.fill');
      if (fill && b > a) fill.style.width = `${Math.max(3, Math.min(100, ((now - a) / (b - a)) * 100))}%`;
    });
    root.querySelectorAll('[data-g0]').forEach((el) => {
      const g0 = +el.dataset.g0, rate = +el.dataset.rate || 0, total = +el.dataset.total, t0 = +el.dataset.t0;
      if (!total) return;
      const g = Math.min(total, g0 + rate * (now - t0) / 1000);
      const fill = el.querySelector('.fill');
      if (fill) fill.style.width = `${Math.max(0, Math.min(100, (g / total) * 100))}%`;
      const lbl = el.querySelector('[data-glabel]');
      if (lbl) { lbl.textContent = `${abbr(g)} / ${abbr(total)}`; lbl.title = `${full(g)} / ${full(total)}`; }
      const left = el.querySelector('[data-left]');
      if (left) { const c = Math.min(+left.dataset.cap, (+left.dataset.carried || 0) + g); left.textContent = left.dataset.unit ? full(Math.round(c)) : abbr(c); }
    });
    root.querySelectorAll('[data-wh-ago]').forEach((el) => { el.textContent = ago(+el.dataset.whAgo); });
  }

  // ---------------------------------------------------------------- overview: march bars + timeline + live bot summary
  let marchState = { data: boot.marches || null, fetchedAt: boot.marchesAtMs || Date.now() };
  let timeline = boot.timeline || null;
  let botNow = boot.bot || null;
  // ---- character tabs on top of the Marches card (one per Star Character in the cycle; modelled on Warhorn's character strip)
  let savedSettings = boot.settings || null;       // last saved / applied settings (the editor refreshes it after an applied save)
  const ICON_SHIELD = '<svg class="ic" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 19.5 6v5.5c0 4.6-3.2 8-7.5 9.5-4.3-1.5-7.5-4.9-7.5-9.5V6z"/></svg>';
  const TAB_HOLD_MS = 120000, CHARS_EVERY_MS = 60000;
  const tabSel = { key: null, userAt: 0, lastLive: undefined, reveal: false };
  const charInfo = { at: 0, rows: [], loading: false };
  const nrm = (v) => String(v ?? '').trim().toLowerCase();
  const namesOf = (x) => (isObj(x) ? [x.governor, x.label, x.key] : []).filter((v) => typeof v === 'string' && v.trim()).map(nrm);
  const sameChar = (a, b) => { const n = namesOf(b); return namesOf(a).some((x) => n.includes(x)); };
  const iniOf = (n) => { const w = String(n || '').replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter(Boolean); return (w.length > 1 ? w[0][0] + w[1][0] : (w[0] || '?').slice(0, 2)).toUpperCase(); };
  /** The characters in the cycle: multi-character on and at least two enabled Star Characters, ordered by slot (none otherwise = no tabs). */
  function cycleChars() {
    const m = savedSettings && isObj(savedSettings.multi_character) ? savedSettings.multi_character : null;
    if (!m || !m.enabled || !Array.isArray(m.characters)) return [];
    const list = m.characters.filter((r) => isObj(r) && r.enabled && (typeof r.label === 'string' || typeof r.governor === 'string'))
      .sort((a, b) => fin(a.slot_index, 0) - fin(b.slot_index, 0)).slice(0, 12);
    return list.length >= 2 ? list : [];
  }
  function conductChip(cd) {
    if (!isObj(cd) || cd.score == null || !Number.isFinite(+cd.score)) return '';
    const sc = +cd.score;
    const lv = Math.min(4, Math.max(1, Math.trunc(fin(cd.level, 0)) || (sc > 80 ? 1 : sc > 60 ? 2 : sc > 40 ? 3 : 4)));
    const name = typeof cd.levelName === 'string' && cd.levelName ? cd.levelName : ['Excellent', 'Good', 'Questionable', 'At Risk'][lv - 1];
    const seen = tms(cd.seenAt);
    return `<span class="mq-cond lv${lv}" title="${esc(`Conduct Score ${sc} · ${name}${seen != null ? ` · read at login ${fmtDateTime(seen)}` : ''}`)}">${ICON_SHIELD}<span>${esc(fin(sc, 0, 0, 999))}</span><span class="sr-only"> conduct score, ${esc(name)}</span></span>`;
  }
  /** null = no tabs; else { html, open, name, state } where state is what marchPanelHtml renders for the selected tab. */
  // Avatar + frame in the tab (1.3.3): the image BYTES come from our own proxy (the CSP is img-src 'self'; the CDN is never loaded by the
  // browser). Same layering as Warhorn's avatar.js: round avatar at 80 % with the transparent frame on top; the initials sit underneath and
  // show through when an image is missing or fails (error events do not bubble: one capture listener for the page, no inline handlers).
  const avFailed = new Set();
  const avBase = () => boot.base.replace('/warhorn/', '/wh/api/bot/');
  document.addEventListener('error', (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || !img.classList.contains('mq-av-i')) return;
    avFailed.add(img.getAttribute('src'));
    const box = img.closest('.mq-tav');
    img.remove();
    if (box && !box.querySelector('.mq-av-img')) box.classList.remove('has-img');
    if (box && !box.querySelector('.mq-av-frame')) box.classList.remove('has-frame');
  }, true);
  function avatarHtml(x) {
    const a = x.av && !avFailed.has(x.av) ? x.av : null;
    const f = a && x.frame && !avFailed.has(x.frame) ? x.frame : null;      // a frame around initials looks wrong
    return `<span class="mq-tav${a ? ' has-img' : ''}${f ? ' has-frame' : ''}" aria-hidden="true"><span class="mq-av-txt">${esc(iniOf(x.label))}</span>`
      + (a ? `<img class="mq-av-i mq-av-img" src="${esc(a)}" alt="" decoding="async" draggable="false">` : '')
      + (f ? `<img class="mq-av-i mq-av-frame" src="${esc(f)}" alt="" decoding="async" draggable="false">` : '') + '</span>';
  }
  function tabModel(now) {
    const cyc = cycleChars();
    if (!cyc.length) return null;
    const tl = Array.isArray(timeline) ? timeline.filter(isObj) : [];
    const liveRow = tl.find((r) => r.live) || null;
    const liveName = botNow && typeof botNow.character === 'string' ? nrm(botNow.character) : '';
    const items = cyc.map((r, i) => {
      const tlr = tl.find((t) => sameChar(r, t)) || null;
      const dsr = charInfo.rows.find((c) => sameChar(r, c)) || null;
      const live = liveRow ? tlr === liveRow : !!liveName && namesOf(r).includes(liveName);
      const data = isObj(live ? marchState.data : null) ? marchState.data : isObj(tlr?.data) ? tlr.data : null;
      let cnt = null;
      if (data) cnt = outOf(data, now);
      else if (dsr && Number.isInteger(dsr.queueSize)) cnt = { out: Math.min(fin(dsr.marchesOut, 0, 0, 50), dsr.queueSize), size: fin(dsr.queueSize, 0, 0, 50) };
      const res = isObj(dsr?.resources) ? ['food', 'wood', 'stone', 'gold'].reduce((s, k) => s + fin(dsr.resources[k], 0, 0, 1e15), 0) : null;
      const slot = Number.isInteger(dsr?.slotIndex) && dsr.slotIndex >= 0 && dsr.slotIndex < 100 ? dsr.slotIndex : null;
      const av = slot !== null && dsr.avatar === true ? `${avBase()}/avatar/${slot}` : null;
      const frame = av && dsr.avatarFrame === true ? `${avBase()}/avatar-frame/${slot}` : null;
      return { key: `c${Math.trunc(fin(r.slot_index, i, 0, 99))}`, label: String(r.label || r.governor), main: r.role === 'main' || dsr?.role === 'main', conduct: dsr?.conduct, res, live, data, cnt, av, frame };
    });
    const liveKey = items.find((x) => x.live)?.key ?? null;
    if (liveKey !== tabSel.lastLive) {                         // the bot switched character: follow it unless the user picked a tab lately
      tabSel.lastLive = liveKey;
      if (liveKey && now - tabSel.userAt > TAB_HOLD_MS) { tabSel.key = liveKey; tabSel.reveal = true; }
    }
    if (!items.some((x) => x.key === tabSel.key)) { tabSel.key = liveKey || items[0].key; tabSel.reveal = true; }
    const sel = items.find((x) => x.key === tabSel.key);
    // desktop grid columns (CSS .mq-tabs.cN, >= 761 px): up to 4 in one row, more = even rows (5 -> 3+2, 6 -> 3+3, 7/8 -> 4+3/4+4)
    const cols = items.length <= 4 ? items.length : Math.ceil(items.length / Math.ceil(items.length / 4));
    const html = `<div class="mq-tabs c${Math.max(1, Math.min(4, cols))}" role="tablist" aria-label="Characters in the cycle">${items.map((x) => {
      const on = x.key === sel.key;
      const sub = x.live ? 'Active now' : x.res != null ? `${abbr(x.res)} res` : 'No data yet';
      const cc = x.cnt ? `<span class="cc-mq ${x.cnt.size > 0 && x.cnt.out >= x.cnt.size ? 'full' : x.cnt.out === 0 ? 'zero' : ''}" title="Marches out / queue size">${ICON_MARCH_S}<span class="tnum">${fin(x.cnt.out)}/${fin(x.cnt.size)}</span></span>` : '';
      return `<button type="button" role="tab" id="mqt-${x.key}" class="mq-tab${x.live ? ' live' : ''}${x.res == null && !x.live ? ' nodata' : ''}" data-mq-tab="${x.key}" aria-selected="${on}" tabindex="${on ? 0 : -1}" aria-controls="mq-panel" title="${esc(x.label)}${x.live ? ' · logged in now' : ''}">
        <span class="mq-tavw">${avatarHtml(x)}${x.live ? '<span class="mq-tdot" aria-hidden="true"><span class="dot"></span></span>' : ''}</span>
        <span class="mq-ttx"><span class="mq-tname"><span class="mq-tn">${esc(x.label)}</span>${x.main ? '<span class="mq-role">main</span>' : ''}${conductChip(x.conduct)}</span><span class="mq-tsub">${esc(sub)}</span></span>
        ${cc}${x.live ? '<span class="sr-only">logged in now</span>' : ''}</button>`;
    }).join('')}</div>`;
    const state = sel.live ? { ...marchState } : { data: sel.data ? { ...sel.data, queueLive: false } : null, fetchedAt: marchState.fetchedAt };
    if (sel.live && !state.data && sel.data) state.data = sel.data;
    return { html, open: `<div id="mq-panel" role="tabpanel" aria-labelledby="mqt-${sel.key}">`, name: sel.label, state };
  }
  function pickTab(key, byUser) {
    tabSel.key = key; tabSel.reveal = true;
    if (byUser) tabSel.userAt = Date.now();
    renderMarches();
  }
  async function fetchChars() {
    if (charInfo.loading || document.hidden || !cycleChars().length || Date.now() - charInfo.at < CHARS_EVERY_MS) return;
    charInfo.loading = true;
    try {
      const r = await fetch(`${boot.base.replace('/warhorn/', '/wh/api/bot/')}/characters`, { headers: { Accept: 'application/json' }, cache: 'no-store' });
      const j = r.ok ? await r.json() : null;
      charInfo.rows = j && Array.isArray(j.characters) ? j.characters.filter(isObj).slice(0, 12) : [];
    } catch { charInfo.rows = []; }     // the tabs still render from the live rows (name, march count, Active now)
    charInfo.loading = false; charInfo.at = Date.now();
    renderMarches();
  }
  const marchHost = $('#wh-marches'), rtlHost = $('#wh-timeline');
  function renderMarches() {
    if (marchHost) {
      const fk = document.activeElement && marchHost.contains(document.activeElement) ? document.activeElement.dataset?.mqTab : null;
      const sc = marchHost.querySelector('.mq-tabs')?.scrollLeft || 0;
      const tm = tabModel(Date.now());
      marchHost.innerHTML = tm ? marchPanelHtml(tm.state, boot.botTitle, tm) : marchPanelHtml(marchState, boot.botTitle);
      const strip = marchHost.querySelector('.mq-tabs'), on = strip?.querySelector('[aria-selected="true"]');
      if (strip) { strip.scrollLeft = sc; if (tabSel.reveal && on) { strip.scrollLeft = Math.max(0, on.offsetLeft - (strip.clientWidth - on.offsetWidth) / 2); } tabSel.reveal = false; }
      if (fk) marchHost.querySelector(`[data-mq-tab="${CSS.escape(fk)}"]`)?.focus({ preventScroll: true });
      tick(marchHost);
    }
    if (rtlHost) { rtlHost.innerHTML = returnTimelineHtml(timeline); tick(rtlHost); }
  }
  marchHost?.addEventListener('click', (e) => { const b = e.target.closest?.('[data-mq-tab]'); if (b) pickTab(b.dataset.mqTab, true); });
  marchHost?.addEventListener('keydown', (e) => {
    const b = e.target.closest?.('[data-mq-tab]');
    if (!b || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const all = [...marchHost.querySelectorAll('[data-mq-tab]')], i = all.indexOf(b);
    const n = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + all.length) % all.length;
    e.preventDefault();
    const k = all[n].dataset.mqTab;
    pickTab(k, true);
    marchHost.querySelector(`[data-mq-tab="${CSS.escape(k)}"]`)?.focus();
  });
  function renderBotSummary() {
    const host = $('#wh-botsum');
    if (!host || !botNow) return;
    const out = botNow.marchesOut, tot = botNow.marchesTotal;
    const dash = '<span class="muted">—</span>';
    const la = botNow.lastActivity && typeof botNow.lastActivity.text === 'string' ? botNow.lastActivity : null;
    const actAt = la ? tms(la.at) || 0 : 0;
    host.innerHTML = `
      <span>Character</span><span>${botNow.character ? esc(botNow.character) : dash}</span>
      <span>State</span><span>${botNow.state ? esc(botNow.state) : dash}${botNow.detail ? ` <span class="muted small">${esc(botNow.detail)}</span>` : ''}</span>
      <span>Marches</span><span>${out != null && tot != null ? `<b>${fin(out)}/${fin(tot)}</b>` : dash}</span>
      <span>Last activity</span><span class="wh-log">${la ? esc(la.text) + (actAt ? ` <span class="muted small" data-wh-ago="${actAt}">${esc(ago(actAt))}</span>` : '') : dash}</span>`;
  }
  // Activity card: what the bot did lately (kind icon + colour, time), newest first. Every string escaped; unknown kinds -> info.
  const ACT_ICON = { march: '⚑', chain: '⇢', city: '⌂', switch: '⇄', wait: '…', start: '▶', stop: '■', warn: '!', info: 'i' };
  function renderActivity() {
    const host = $('#wh-activity');
    if (!host) return;
    const list = botNow && Array.isArray(botNow.activity) ? botNow.activity.slice(0, 20) : [];
    if (!list.length) { host.innerHTML = '<p class="muted small" data-wh-act-empty>Nothing yet. What the bot does shows up here as it happens.</p>'; return; }
    host.innerHTML = `<ul class="wh-act">${list.map((it) => {
      const k = has(ACT_ICON, it && it.kind) ? it.kind : 'info';
      const ms = tms(it && it.at);
      return `<li class="wh-act-i k-${k}"><span class="wh-act-ic" aria-hidden="true">${esc(ACT_ICON[k])}</span><span class="wh-act-t">${esc(it && it.text)}</span>${ms ? `<time class="t" title="${esc(fmtDateTime(ms))}">${esc(fmtTime(ms))}</time>` : ''}</li>`;
    }).join('')}</ul>`;
  }
  renderMarches();
  fetchChars();
  renderBotSummary();
  renderActivity();
  setInterval(() => { tick(); }, 1000);
  window.addEventListener('rok:tz', () => { renderMarches(); renderActivity(); });
  // re-roll the panels at the next status boundary so chips flip on time
  setInterval(() => {
    const now = Date.now();
    let best = Infinity;
    const scan = (d) => marchList(d).forEach((m) => [m.start ?? m.predictedArrival, m.end ?? m.predictedEnd, m.returnEta ?? m.predictedHome].forEach((x) => { const v = tms(x); if (v != null && v > now - 2000 && v < now + 2500) best = Math.min(best, v); }));
    scan(marchState.data);
    (Array.isArray(timeline) ? timeline : []).forEach((r) => scan(r?.data));
    if (best !== Infinity) setTimeout(renderMarches, Math.max(0, best - now) + 300);
  }, 2000);

  async function pollStatus() {
    try {
      const r = await fetch(`${boot.base}/status`, { headers: { Accept: 'application/json' }, cache: 'no-store' });
      if (r.ok) {
        const j = await r.json();
        boot.busy = !!j.busy;
        boot.online = !!j.online;
        boot.botState = j.bot ? String(j.bot.state || '') : '';
        botNow = j.bot || null;
        const key = JSON.stringify([j.marches, j.timeline]) + j.marchesAtMs;
        if (key !== marchState.key) { marchState = { data: j.marches || null, fetchedAt: j.marchesAtMs || Date.now(), key }; timeline = j.timeline || null; renderMarches(); }
        renderBotSummary();
        renderActivity();
        fetchChars();
        if (editor) editor.refreshLocks();
      }
    } catch { /* offline for a moment */ }
  }
  setInterval(pollStatus, 5000);

  // ================================================================ tabs
  const tabs = $$('[data-wh-tab]');
  function showTab(k, push) {
    if (!$(`[data-wh-panel="${CSS.escape(k)}"]`)) k = 'overview';
    tabs.forEach((b) => { const on = b.dataset.whTab === k; b.classList.toggle('on', on); b.setAttribute('aria-selected', on ? 'true' : 'false'); });
    $$('[data-wh-panel]').forEach((p) => { p.hidden = p.dataset.whPanel !== k; });
    $('#wh-savebar')?.classList.toggle('show', k === 'setup' || k === 'settings');
    if (push) history.replaceState(null, '', `#${k}`);
    if (k === 'overview') { renderMarches(); }
  }
  tabs.forEach((b) => b.addEventListener('click', () => showTab(b.dataset.whTab, true)));
  const startTab = (location.hash || '').replace('#', '') || boot.tab || 'overview';

  // ================================================================ settings editor (Warhorn settingsform.js)
  const MAX_MARCHES = 7, MAX_PRESET = 15;
  const RES = ['food', 'wood', 'stone', 'gold', 'gold_ml'];
  const COLORS = ['blue', 'red', 'yellow'];
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const numv = (v, d = 0) => (v === '' || v == null || isNaN(+v) ? d : +v);
  const norm = (v) => String(v ?? '').trim().toLowerCase();
  /** id / attrs are built by this file only (ids pass safeKey); label is trusted markup built by callers with esc(). */
  const sw = (id, checked, label, { disabled = false, attrs = '' } = {}) =>
    `<label class="switch"><input type="checkbox" id="${esc(id)}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''} ${attrs}><span class="knob" aria-hidden="true"></span><span>${label}</span></label>`;

  let editor = null;
  const setupHost = $('#wh-setup'), settingsHost = $('#wh-settings');
  if (isObj(boot.settings) && setupHost && settingsHost) editor = createEditor();
  else {
    const msg = '<section class="panel glass"><h2>No configuration yet</h2><p class="muted">The bot server has not sent this bot\'s configuration (it does so when it connects with a Warhorn version that supports the portal settings). Once it has, the march setup and settings appear here.</p></section>';
    if (setupHost) setupHost.innerHTML = msg;
    if (settingsHost) settingsHost.innerHTML = msg;
  }
  showTab(startTab, false);
  if (editor) editor.afterShow();

  function createEditor() {
    let draft = clone(boot.settings);
    const orig = clone(boot.settings);
    let origRef = orig;
    let scope = 'account';      // 'account' or a character row index
    let slotSel = 0;            // the march being edited
    let captchaKey = '';        // typed, never shown back (travels as accountPatch)
    let clearKey = false;
    let hasKey = !!boot.hasKey;
    let presetChar = null;      // whose loadouts the preset dropdowns show
    const citySel = new Set();
    let saving = false, result = boot.applyNote || null, pollTimer = 0;
    let scanning = false, scanTimer = 0;   // a character scan the server was asked for, until its result shows

    // ---- read-only views (rendering NEVER changes the draft: a render must not create an unsaved edit) and writers (user actions only)
    const MC0 = Object.freeze({ enabled: false, characters: [], settle_after_switch_s: 5 });
    const mcr = () => (isObj(draft.multi_character) ? draft.multi_character : MC0);
    const mcw = () => { if (!isObj(draft.multi_character)) draft.multi_character = { enabled: false, characters: [], settle_after_switch_s: 5 }; if (!Array.isArray(draft.multi_character.characters)) draft.multi_character.characters = []; return draft.multi_character; };
    const rows = () => (Array.isArray(mcr().characters) ? mcr().characters.filter(isObj) : []);
    const chars = () => rows().map((r, i) => ({ r, i })).filter(({ r }) => r.role === 'main' || r.enabled);
    const locked = () => !!boot.busy;                 // character rows + own setups: read-only while the bot runs
    const setupObj = () => (scope === 'account' ? draft : (isObj(rows()[scope]?.march_override) ? rows()[scope].march_override : null));
    const isOwn = () => scope !== 'account';
    const setupLocked = () => (isOwn() ? locked() : false);
    const selMode = (o) => (o?.march_select_mode === 'auto' ? 'auto' : 'preset');
    const colorOf = (m) => (COLORS.includes(m?.preset_color) ? m.preset_color : 'blue');
    const numOf = (m, i) => (Number.isInteger(m?.preset_number) && m.preset_number >= 1 ? m.preset_number : (Number.isInteger(m?.slot_id) ? m.slot_id : i) + 1);
    const nOf = (o) => Math.max(1, Math.min(MAX_MARCHES, Math.trunc(fin(o?.num_marches, 1))));
    const newSlot = (i) => ({ slot_id: i, resource_type: 'food', enabled: true, preset_color: 'blue', preset_number: i + 1 });
    /** The n slots of a setup for DISPLAY: the stored ones, missing ones as defaults (not stored until the member edits them). */
    const slotsView = (o) => { const have = Array.isArray(o?.march_slots) ? o.march_slots.filter(isObj) : []; const n = nOf(o); return Array.from({ length: n }, (_, i) => have[i] || newSlot(i)); };
    /** Materialise the missing slots before an edit. */
    function ensureSlots(o) {
      if (!Array.isArray(o.march_slots)) o.march_slots = [];
      const n = nOf(o);
      for (let i = o.march_slots.length; i < n; i++) o.march_slots.push(newSlot(i));
    }
    const OVERRIDE_KEYS = ['num_marches', 'resend_delay_min', 'resend_delay_max', 'march_select_mode', 'march_slots', 'gem_take_disputed', 'gem_max_distance_km', 'gem_stay_in_zone', 'gem_known_first'];
    function copyAccountSetup() {
      const o = {};
      OVERRIDE_KEYS.forEach((k) => { if (draft[k] !== undefined) o[k] = clone(draft[k]); });
      o.march_slots = (Array.isArray(o.march_slots) ? o.march_slots : []).slice(0, Math.max(1, nOf(o)));
      return o;
    }
    function normalizeMc() {
      const m = mcw();
      m.characters.forEach((r) => { if (r.role === 'main') r.enabled = true; });
      m.characters.sort((a, b) => (a.slot_index ?? 0) - (b.slot_index ?? 0));
      m.enabled = m.characters.some((r) => r.enabled && r.role !== 'main');
    }
    const combinedAvailable = () => draft.farming_mode !== 'gems' && rows().some((r) => r.role === 'main') && rows().some((r) => r.enabled && r.role !== 'main');
    const combinedOn = () => !!draft.combined_mode && combinedAvailable();
    const cmr = () => (isObj(draft.city_management) ? draft.city_management : { enabled: false, interval_minutes: 240, tasks: {} });
    const cmw = () => { if (!isObj(draft.city_management)) draft.city_management = { enabled: false, interval_minutes: 240, tasks: {} }; if (!isObj(draft.city_management.tasks)) draft.city_management.tasks = {}; return draft.city_management; };

    // fort_build (bot setting; account level). Read view never touches the draft; the writer creates the block in change handlers only.
    const FB0 = Object.freeze({ enabled: false, slot_id: 4, commander_mode: 'preset', earliest_send_utc: 18, send_margin_min: 30, recall_fallback: true, recall_margin_min: 15, characters: [] });
    const fbr = () => (isObj(draft.fort_build) ? { ...FB0, ...draft.fort_build } : FB0);
    const fbw = () => { if (!isObj(draft.fort_build)) draft.fort_build = clone(FB0); return draft.fort_build; };
    const fbSlots = () => slotsView(draft).map((m, i) => ({ m, i })).filter(({ m }) => m.enabled !== false && m.resource_type !== 'gold_ml');
    const fbChars = () => {
      const seen = new Set(), out = [];
      const add = (n) => { const k = norm(n); if (k && !seen.has(k)) { seen.add(k); out.push(String(n)); } };
      rows().forEach((r) => add(r.label));
      starOf().forEach((c) => add(c.name));
      return out;
    };

    // ---------------------------------------------------------------- Warhorn's loadout scan + detected characters (shipped with the config)
    const scanKeys = (raw) => (!isObj(raw) || raw.groups ? [] : Object.keys(raw).filter((k) => isObj(raw[k]) && raw[k].groups));
    function pickScanKey(raw, prefer) {
      if (!isObj(raw)) return null;
      if (raw.groups) return String(raw.governor || '');
      const keys = scanKeys(raw);
      for (const want of [].concat(prefer || [])) { const hit = keys.find((k) => want && k.toLowerCase() === String(want).toLowerCase()); if (hit) return hit; }
      return keys[0] ?? null;
    }
    function pickScan(raw, prefer) {
      if (!isObj(raw)) return null;
      if (raw.groups) return raw;
      const k = pickScanKey(raw, prefer);
      return k == null ? null : raw[k];
    }
    const det = () => (isObj(boot.detected) && Array.isArray(boot.detected.characters) ? boot.detected : null);
    const mainLabel = () => rows().find((r) => r.role === 'main')?.label;
    const preferChars = () => [presetChar, mainLabel(), det()?.current];
    const scan = () => { const s = pickScan(boot.presets, preferChars()); return isObj(s) && isObj(s.groups) ? s : null; };
    const scanList = (color) => { const s = scan(); const g = s && Array.isArray(s.groups[color]) ? s.groups[color] : null; return g ? g.filter(isObj).map((p) => ({ number: Math.trunc(fin(p.number, 0)), filled: p.filled !== false, a: p.primaryName, b: p.secondaryName })).filter((p) => p.number >= 1 && p.number <= 99) : []; };
    const presetName = (color, n) => { const p = scanList(color).find((x) => x.number === n); return p && p.a ? `${p.a}${p.b ? ` / ${p.b}` : ''}` : ''; };
    const starOf = () => (det()?.characters || []).filter((c) => isObj(c) && c.section === 'star').sort((a, b) => fin(a.index) - fin(b.index));
    const normalOf = () => (det()?.characters || []).filter((c) => isObj(c) && c.section !== 'star');
    const rowOf = (c) => rows().find((r) => norm(r.label) === norm(c.name));
    function ensureRow(c) {
      const m = mcw();
      let r = m.characters.find((x) => isObj(x) && norm(x.label) === norm(c.name));
      if (!r) { r = { slot_index: Math.trunc(fin(c.index, 0)), label: String(c.name), role: 'farm', enabled: false }; m.characters.push(r); }
      r.slot_index = Math.trunc(fin(c.index, 0));
      return r;
    }
    /** Re-point saved rows (matched by label) at the current star index; called when saving (Warhorn syncWithDetected). */
    function syncWithDetected() {
      const star = starOf();
      if (!rows().length || !star.length) return;
      mcw().characters.forEach((r) => { const c = star.find((x) => norm(x.name) === norm(r.label)); if (c) r.slot_index = Math.trunc(fin(c.index, r.slot_index)); });
      normalizeMc();
    }

    // ---------------------------------------------------------------- validation (settingsform.js validate())
    function validate() {
      const errs = [];
      const s = draft;
      if (+s.resend_delay_min > +s.resend_delay_max) errs.push('Resend min is above max');
      if (s.farming_mode === 'gems' && (isNaN(+s.gem_max_distance_km) || +s.gem_max_distance_km < 0)) errs.push('Gem max distance cannot be negative');
      if (+s.resend_delay_min < 0) errs.push('Resend delay cannot be negative');
      if (selMode(s) === 'preset' && slotsView(s).some((m, i) => numOf(m, i) < 1)) errs.push('Preset numbers start at 1');
      if (s.rest?.enabled && +s.rest.min_minutes > +s.rest.max_minutes) errs.push('Rest min is above max');
      const m = mcr();
      if (m.enabled) {
        const cs = rows();
        const mains = cs.filter((c) => c.role === 'main');
        if (mains.length !== 1) errs.push(`Exactly one MAIN character required (found ${mains.length})`);
        const idx = cs.map((c) => c.slot_index);
        if (new Set(idx).size !== idx.length) errs.push('Duplicate character slots');
        if (idx.some((i) => !Number.isInteger(i) || i < 0)) errs.push('Character slot must be a non-negative number');
      }
      if (isObj(s.fort_build) && s.fort_build.enabled) {
        const fb = fbr();
        if (!fbSlots().some(({ i }) => i === Math.trunc(+fb.slot_id))) errs.push('Fort building: pick an enabled march that is not Gold ML');
        const h = +fb.earliest_send_utc;
        if (!Number.isInteger(h) || h < 0 || h > 23) errs.push('Fort building: earliest send hour must be 0-23');
        [['send_margin_min', 'send margin'], ['recall_margin_min', 'recall margin']].forEach(([k, n]) => { const v = +fb[k]; if (!Number.isFinite(v) || v < 0 || v > 180) errs.push(`Fort building: ${n} must be 0-180 minutes`); });
      }
      if (s.city_management && +s.city_management.interval_minutes <= 0) errs.push('City interval must be positive');
      rows().forEach((r) => {
        const o = r.march_override;
        if (!isObj(o)) return;
        if (+o.resend_delay_min > +o.resend_delay_max) errs.push(`${r.label}: own resend min is above max`);
        if (+o.resend_delay_min < 0) errs.push(`${r.label}: own resend delay cannot be negative`);
        if (!slotsView(o).some((x) => x.enabled !== false)) errs.push(`${r.label}: own setup needs an enabled march`);
      });
      return errs;
    }

    // ---------------------------------------------------------------- diff (unsaved count)
    function leaves(o, p, out) {
      if (o !== null && typeof o === 'object') { for (const k of Object.keys(o)) leaves(o[k], `${p}.${k}`, out); if (!Object.keys(o).length) out[p] = '{}'; }
      else out[p] = JSON.stringify(o);
      return out;
    }
    function changes() {
      const a = leaves(origRef, '', {}), b = leaves(draft, '', {});
      const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
      let n = [...keys].filter((k) => a[k] !== b[k]).length;
      if (captchaKey) n++;
      if (clearKey) n++;
      return n;
    }
    const changedIn = (keys) => keys.filter((k) => JSON.stringify(draft[k]) !== JSON.stringify(origRef[k])).length;
    const badge = (n) => (n ? `<span class="chip warn small" title="Options changed on this card, not saved yet">${fin(n)} changed</span>` : '');

    // ---------------------------------------------------------------- March setup tab
    function scopePickerHtml() {
      const cs = chars();
      if (!cs.length) return '';
      return `<div class="field"><span class="lbl">March setup of</span>
        <div class="seg2" role="group" aria-label="Whose march setup">
          <button type="button" data-scope="account" aria-pressed="${scope === 'account'}">Account default</button>
          ${cs.map(({ r, i }) => `<button type="button" data-scope="${i}" aria-pressed="${scope === i}" title="${r.march_override ? 'Has its own march setup' : 'Uses the account default'}">${esc(r.label || `Slot ${r.slot_index}`)}${r.role === 'main' ? ' <span class="muted">main</span>' : ''}${isObj(r.march_override) ? ' <span class="chip gold small">own</span>' : ''}</button>`).join('')}
        </div>
        <span class="hint">Each character farms with the account's march setup unless it has its own (number of marches, resend delay, loadouts, resources and gem options).${locked() ? ' Characters are read-only while the bot runs.' : ''}</span></div>`;
    }
    const cap1 = (c) => c[0].toUpperCase() + c.slice(1);
    const slotSummary = (m, i, o) => {
      const auto = selMode(o) === 'auto';
      const nm = auto ? '' : presetName(colorOf(m), numOf(m, i));
      return `${i + 1}  ${resLabel(m.resource_type)}${auto ? '' : ` · ${cap1(colorOf(m))} ${numOf(m, i)}${nm ? ` — ${nm}` : ''}`}${m.enabled === false ? ' · off' : ''}`;
    };
    /** Loadout dropdown: Warhorn's scan gives names + (empty) / (not found); without a scan the numbers 1-15. */
    function presetOptions(color, n) {
      const sc = scan();
      let list = sc ? scanList(color) : Array.from({ length: MAX_PRESET }, (_, k) => ({ number: k + 1, filled: true }));
      if (!list.some((p) => p.number === n)) list = [...list, { number: n, filled: !sc, missing: !!sc }].sort((a, b) => a.number - b.number);
      const cap = cap1(color);
      return list.map((p) => `<option value="${p.number}" ${p.number === n ? 'selected' : ''} ${!p.filled && p.number !== n ? 'disabled' : ''}>${cap} ${p.number}${p.missing ? ' (not found)' : !p.filled ? ' (empty)' : p.a ? ` — ${esc(p.a)}${p.b ? ` / ${esc(p.b)}` : ''}` : ''}</option>`).join('');
    }
    const SOURCE = { game: 'from game data', scan: 'from screen scan', 'game+scan': 'from game data + screen scan' };
    function presetNote() {
      const sc = scan();
      if (!sc) return 'No loadout names yet: the bot server sends them after it has read your loadouts from the game (a login, or one bot start). Until then pick the number (1-15) of the in-game loadout.';
      const src = has(SOURCE, sc.source) ? SOURCE[sc.source] : 'detected';
      return `Loadouts ${esc(src)}${sc.governor ? ` for ${esc(sc.governor)}` : ''}${sc.scanned_at ? ', ' + esc(String(sc.scanned_at).slice(0, 16).replace('T', ' ')) : ''} (${esc(sc.total ?? '?')} slots; empty ones are disabled).`;
    }
    function presetCharPicker(auto) {
      const keys = scanKeys(boot.presets);
      if (auto || keys.length < 2) return '';
      const sel = pickScanKey(boot.presets, preferChars());
      return `<div class="field"><span class="lbl" id="lbl-pchar">Loadouts of character</span>
        <div class="seg2" role="group" aria-labelledby="lbl-pchar">${keys.map((k) => `<button type="button" data-pchar="${esc(k)}" aria-pressed="${k === sel}">${esc(k)}${norm(k) === norm(mainLabel()) ? ' <span class="muted">main</span>' : ''}</button>`).join('')}</div>
        <span class="hint">Loadouts differ per character; the march configuration itself is per account. Showing the loadouts of <b>${esc(sel || '?')}</b>.</span></div>`;
    }
    function marchesCardHtml() {
      const o = setupObj();
      const own = isOwn();
      const dis = setupLocked() ? 'disabled' : '';
      const gems = !own && draft.farming_mode === 'gems';
      if (own && !o) {
        const r = rows()[scope];
        return `<section class="card glass wh-sec span2" aria-labelledby="h-marches"><header><h3 id="h-marches">Marches</h3></header>${scopePickerHtml()}
          <p class="muted">${esc(r?.label || 'This character')} uses the account's march setup.</p>
          <button type="button" class="ghost" data-act="own-on" ${locked() ? 'disabled' : ''}>Give ${esc(r?.label || 'it')} its own march setup</button></section>`;
      }
      const n = nOf(o);
      if (slotSel >= n) slotSel = n - 1;
      const auto = selMode(o) === 'auto';
      const slots = slotsView(o);
      const on = slots.filter((m) => m.enabled !== false).length;
      const m = slots[slotSel];
      const color = colorOf(m), pn = numOf(m, slotSel);
      const dup = !auto && m.enabled !== false && slots.some((x, j) => j !== slotSel && x.enabled !== false && colorOf(x) === color && numOf(x, j) === pn);
      const mlInAuto = auto && m.resource_type === 'gold_ml';
      const shown = mlInAuto ? 'gold' : m.resource_type;
      return `<section class="card glass wh-sec span2" aria-labelledby="h-marches">
        <header><h3 id="h-marches">Marches ${own ? `<span class="chip gold small">own setup</span>` : ''}</h3><span class="spacer"></span>${badge(own ? 0 : changedIn(['num_marches', 'march_select_mode', 'march_slots']))}
          <span class="muted small"><b>${on}</b> / ${n} marches on</span></header>
        ${scopePickerHtml()}
        ${own ? `<div class="field"><button type="button" class="ghost sm danger" data-act="own-off" ${locked() ? 'disabled' : ''}>Remove own setup (use the account default)</button></div>` : ''}
        <div class="row wrapx">
          <div class="field"><span class="lbl" id="lbl-n">Number of marches</span>
            <div class="seg2" role="group" aria-labelledby="lbl-n">${Array.from({ length: MAX_MARCHES }, (_, i) => `<button type="button" data-num="${i + 1}" aria-pressed="${n === i + 1}" ${dis} aria-label="${i + 1} marches">${i + 1}</button>`).join('')}</div></div>
          <div class="field"><span class="lbl" id="lbl-sel">How troops are chosen</span>
            <div class="seg2" role="group" aria-labelledby="lbl-sel">
              <button type="button" data-sel="preset" aria-pressed="${!auto}" ${dis}>Presets</button>
              <button type="button" data-sel="auto" aria-pressed="${auto}" ${dis}>Auto-select</button></div></div>
        </div>
        ${presetCharPicker(auto)}
        <p class="hint">${auto ? 'Auto-select: New Troop → March with the commanders the game assigns (no Gold ML: the bot downgrades it to Gold).' : 'Presets: the bot loads the chosen in-game loadout for each march (march N defaults to loadout N).'}${gems ? ' Gems mode: every march farms gems, the per-march resource is ignored and the presets are used.' : ''}</p>
        <div class="mq-strip" role="tablist" aria-label="Marches">
          ${slots.map((x, i) => `<button type="button" role="tab" class="mq-slot ${x.enabled !== false ? 'on' : 'off'} ${i === slotSel ? 'sel' : ''}" data-slot="${i}" aria-selected="${i === slotSel}" aria-label="March ${i + 1}, ${x.enabled !== false ? 'on' : 'off'}">${i + 1}</button>`).join('')}
        </div>
        <ol class="mq-sum">${slots.map((x, i) => `<li class="${i === slotSel ? 'sel' : ''} ${x.enabled !== false ? '' : 'off'}" data-slot="${i}">${esc(slotSummary(x, i, o))}</li>`).join('')}</ol>
        <div class="mq-edit">
          <div class="mq-edit-head"><b>March ${slotSel + 1}</b><span class="spacer"></span>${sw(`f-en-${slotSel}`, m.enabled !== false, 'Enabled', { disabled: setupLocked(), attrs: 'data-en' })}</div>
          <div class="field"><span class="lbl">Resource</span>
            <div class="seg2 res" role="group" aria-label="Resource for march ${slotSel + 1}">
              ${RES.map((v) => { const noML = auto && v === 'gold_ml'; return `<button type="button" class="r-${v}" data-res="${v}" aria-pressed="${!gems && shown === v}" ${setupLocked() || gems || noML ? 'disabled' : ''} ${noML ? 'title="Gold ML is not available in Auto-select mode"' : ''}>${resIcon(v)}${esc(resLabel(v))}</button>`; }).join('')}
            </div>
            <span class="hint">Gold ML = a long solo gather on the alliance mother lode (via Alliance → Territory), exempt from the march queue (3-12 h). The resource level is measured by the bot (always the highest it can send).</span></div>
          ${auto ? '' : `<div class="field"><span class="lbl">Loadout</span>
            <div class="row"><span class="swatches">${COLORS.map((c) => `<button type="button" class="sw sw-${c}" data-pc="${c}" aria-pressed="${color === c}" aria-label="${c}" title="${c}" ${dis}></button>`).join('')}</span>
              <select class="preset-num" data-pn aria-label="Preset number for march ${slotSel + 1}" ${dis}>${presetOptions(color, pn)}</select></div>
            ${dup ? `<span class="slot-warn" role="alert">Same ${esc(color)} ${pn} as another enabled march</span>` : ''}</div>`}
          ${mlInAuto ? '<span class="slot-warn" role="alert">Gold ML is not allowed in Auto-select — the bot will gather Gold</span>' : ''}
          <details class="adv"><summary>Slot actions</summary>
            <div class="row wrapx"><span class="muted small">Every march gathers:</span>${RES.filter((v) => !(auto && v === 'gold_ml')).map((v) => `<button type="button" class="ghost sm" data-all="${v}" ${setupLocked() || gems ? 'disabled' : ''}>${esc(resLabel(v))}</button>`).join('')}</div>
            <div class="row"><button type="button" class="ghost sm" data-act="copy-slot" ${setupLocked() ? 'disabled' : ''}>Copy march ${slotSel + 1}'s resource to all marches</button></div>
          </details>
        </div>
        <p class="hint">${auto ? 'Marches are sent in order; up to 7 during KvK.' : presetNote()}</p>
      </section>`;
    }
    function farmingCardHtml() {
      const s = draft, gems = s.farming_mode === 'gems';
      return `<section class="card glass wh-sec" aria-labelledby="h-mode"><header><h3 id="h-mode">Farming</h3><span class="spacer"></span>${badge(changedIn(['farming_enabled', 'farming_mode']))}</header>
        ${sw('f-farming', s.farming_enabled !== false, 'Farming on (the bot sends marches)')}
        ${s.farming_enabled === false ? '<p class="hint">Farming is off: a started bot sends no marches. Set up the march loadouts, then switch this on.</p>' : ''}
        <div class="field"><span class="lbl">Mode</span><div class="seg2" role="group" aria-label="Farming mode">
          <button type="button" data-mode="resources" aria-pressed="${!gems}">${resIcon('food')}Resources</button>
          <button type="button" data-mode="gems" aria-pressed="${gems}">${resIcon('gems')}Gems</button></div></div>
        <p class="hint">${gems ? 'Every march farms gems (packet gem map; the grid sweep where no map exists); per-march resources are ignored, presets are used.' : 'Each march farms the resource you pick in its slot. Gold ML dispatches via Alliance Territory.'}</p>
      </section>`;
    }
    function timingCardHtml() {
      const o = setupObj() || draft;
      const own = isOwn() && setupObj();
      const s = draft, gems = s.farming_mode === 'gems';
      const rest = isObj(s.rest) ? s.rest : { enabled: false, min_minutes: 120, max_minutes: 150 };
      const dis = isOwn() && !setupObj() ? 'disabled' : (setupLocked() ? 'disabled' : '');
      return `<section class="card glass wh-sec" aria-labelledby="h-timing"><header><h3 id="h-timing">Timing</h3><span class="spacer"></span>${badge(changedIn(['resend_delay_min', 'resend_delay_max', 'wait_all_home', 'rest']))}</header>
        <div class="field"><span class="lbl" id="lbl-resend">Resend delay after a march returns${own ? ' <span class="chip gold small">own</span>' : ''}</span>
          <div class="row" role="group" aria-labelledby="lbl-resend">
            <input class="num" type="number" min="0" step="0.5" id="f-rmin" value="${esc(o.resend_delay_min ?? s.resend_delay_min)}" aria-label="Resend delay minimum (minutes)" ${dis}>
            <span class="muted">–</span>
            <input class="num" type="number" min="0" step="0.5" id="f-rmax" value="${esc(o.resend_delay_max ?? s.resend_delay_max)}" aria-label="Resend delay maximum (minutes)" ${dis}>
            <span class="muted">min, random</span></div></div>
        <div class="field">
          ${sw('f-allhome', s.wait_all_home !== false, 'Wait until ALL marches of ALL characters are home before a round', { disabled: gems })}
          <span class="hint">${s.wait_all_home === false
            ? '<b>Off:</b> each character is visited when its OWN marches are home (plus its resend delay); characters that are due together are served in one pass. More character switches.'
            : '<b>On:</b> a round starts only when every march of every character is home (Gold ML excluded), then one resend delay.'}
            Why: each character switch costs 1-3 minutes and is the riskiest thing the bot does, so one pass per round keeps the number of switches at a minimum. Off fits characters with very different march counts or speeds (a character's own resend delay, see March setup, is then used). Needs the bot server's march data.${gems ? ' Not used in Gems mode.' : ''}</span>
        </div>
        <div class="field"><span class="lbl" id="lbl-rest">Rest window after each full cycle</span>
          ${sw('f-rest', !!rest.enabled, 'Auto-rest after cycle', { disabled: gems })}
          <div class="row" role="group" aria-labelledby="lbl-rest">
            <input class="num" type="number" min="0" step="1" id="f-restmin" value="${esc(rest.min_minutes)}" aria-label="Rest minimum (minutes)" ${gems || !rest.enabled ? 'disabled' : ''}>
            <span class="muted">–</span>
            <input class="num" type="number" min="0" step="1" id="f-restmax" value="${esc(rest.max_minutes)}" aria-label="Rest maximum (minutes)" ${gems || !rest.enabled ? 'disabled' : ''}>
            <span class="muted">min</span></div>
          ${gems ? '<span class="hint">Rest is off in Gems mode — gem sweeps need continuous coverage.</span>' : ''}
          ${combinedOn() ? '<span class="hint">Gem farming on the main is on: it replaces the rest window.</span>' : ''}
        </div></section>`;
    }
    function gemsCardHtml() {
      const o = setupObj();
      const own = isOwn();
      const target = o || draft;
      const dis = own && !o ? 'disabled' : (setupLocked() ? 'disabled' : '');
      const gemsMode = draft.farming_mode === 'gems';
      const active = gemsMode || combinedOn();
      const dist = fin(target.gem_max_distance_km, 150);
      const summary = `Gem distance ${dist == 0 ? 'unlimited' : dist + ' km'} · zone ${(target.gem_stay_in_zone ?? true) ? 'on' : 'off'} · known ${(target.gem_known_first ?? true) ? 'on' : 'off'}${target.gem_take_disputed ? ' · disputed on' : ''}`;
      return `<details class="card glass wh-sec" ${active ? 'open' : ''}><summary><h3>Gems</h3> ${badge(own ? 0 : changedIn(['gem_max_distance_km', 'gem_stay_in_zone', 'gem_known_first', 'gem_take_disputed']))}<span class="muted small"> ${esc(summary)}${active ? '' : ' (used in Gems mode and Combined mode)'}</span></summary>
        <div class="field"><label for="f-gemdist" class="lbl">Gem max distance from the city</label>
          <div class="row"><input class="num" type="number" min="0" step="10" id="f-gemdist" value="${esc(dist)}" ${dis}><span class="muted">km (0 = unlimited)</span></div>
          <span class="hint">1 km = 10 world units ≈ 1.7 tiles. Gems mode (and Combined mode).</span></div>
        ${sw('f-gemzone', target.gem_stay_in_zone ?? true, "Only search and send to gems in the city's zone", { disabled: dis })}
        <details class="adv"><summary>Advanced</summary>
          ${sw('f-gemknown', target.gem_known_first ?? true, 'Try known free gems before panning', { disabled: dis })}
          ${sw('f-disputed', !!target.gem_take_disputed, 'Take disputed gems', { disabled: dis })}
        </details></details>`;
    }
    function charsSummaryHtml() {
      const m = mcr();
      const mainRow = rows().find((r) => r.role === 'main');
      const farms = rows().filter((r) => r.enabled && r.role !== 'main').length;
      const ok = combinedAvailable();
      const mainName = mainRow ? esc(mainRow.label) : 'the main';
      return `<section class="card glass wh-sec" aria-labelledby="h-chars"><header><h3 id="h-chars">Characters</h3><span class="spacer"></span>${badge(changedIn(['combined_mode']))}
        <span class="chip ${m.enabled ? 'preset' : ''}" title="Multi-character rotation turns on when at least one Farm is ticked">Rotation ${m.enabled ? 'on' : 'off'}</span></header>
        <p class="muted small">${m.enabled ? `${farms} farm character${farms === 1 ? '' : 's'} + main ${mainRow ? esc(mainRow.label) : '<b>not chosen</b>'}` : 'Tick at least one Farm (Settings tab) to turn rotation on.'} <a href="#settings" data-goto="settings">Open the characters list</a></p>
        ${sw('f-combined', combinedOn(), 'Gem farming on the main between farm rounds', { disabled: !ok })}
        <span class="hint">${ok ? `While the farms' marches are out the bot stays on <b>${mainName}</b> and farms gems with all its marches, re-sending each one as it returns. When the bot server says the farms are home (+ the resend delay) it runs the normal farm round, then goes back to gems. The main sends no resources and no Gold ML; this replaces the rest window. Needs the bot server's march data.`
          : 'Only for the main of a multi-character account: Resources mode, a Main chosen and at least one Farm ticked.'}</span>
        <details class="adv"><summary>Advanced</summary>
          <div class="field"><label for="f-settle" class="lbl">Settle delay after a character switch</label>
            <div class="row"><input class="num" type="number" min="0" step="0.5" id="f-settle" value="${esc(m.settle_after_switch_s ?? 5)}"><span class="muted">seconds</span></div></div>
        </details></section>`;
    }
    function safetyCardHtml() {
      const cap = isObj(draft.captcha) ? draft.captcha : {};
      return `<details class="card glass wh-sec span2"><summary><h3>Safety and troubleshooting</h3> ${badge(changedIn(['debug_screenshots', 'captcha']))}<span class="muted small"> captcha detection ${cap.enabled ? 'on' : 'off'} · debug screenshots ${draft.debug_screenshots ? 'on' : 'off'}</span></summary>
        ${sw('f-cap', !!cap.enabled, 'Detect captcha and pause')}
        ${sw('f-debug', !!draft.debug_screenshots, 'Debug screenshots (annotated PNGs on the bot server)')}
        <p class="hint">Solving captchas through 2Captcha (key, polling) is on the Settings tab.</p></details>`;
    }
    const setupHtml = () => `<div class="wh-grid">${farmingCardHtml()}${timingCardHtml()}${marchesCardHtml()}${gemsCardHtml()}${charsSummaryHtml()}${safetyCardHtml()}</div>`;

    // ---------------------------------------------------------------- Settings tab
    const kingdomCell = (c) => (c.lost_kingdom ? `<span class="chip warn small" title="${esc(c.kingdom_id || '')}">Lost Kingdom</span>` : `<span>${esc(c.kingdom_name || '?')}</span> <span class="muted">${c.kingdom_id ? '#' + esc(c.kingdom_id) : ''}</span>`);
    const powerCell = (n) => `<span class="tnum" title="${esc(full(fin(n, NaN)))}">${Number.isFinite(+n) && n != null ? esc(abbr(+n)) : '—'}</span>`;
    const charName = (c) => `<span class="muted">[${esc(c.tag || '?')}]</span> ${esc(c.name)}`;
    const lastLogin = (c) => { const t = tms(c.lastLoginUtc); return t ? `<span class="muted" title="${esc(c.lastLoginUtc)}">${esc(ago(t))}</span>` : '<span class="muted">—</span>'; };
    const SRC = { network: 'game network data (login)', ocr: 'screen scan', scan: 'screen scan', merged: 'network data + screen scan' };
    const sourceLabel = (src) => {
      if (!src) return null;
      const k = String(src).toLowerCase();
      if (has(SRC, k)) return SRC[k];
      const net = /net|162|login/.test(k), sc = /ocr|scan|screen/.test(k);
      return net && sc ? SRC.merged : net ? SRC.network : sc ? SRC.ocr : String(src);
    };
    function sourceBarHtml() {
      const d = det();
      const src = sourceLabel(d?.source);
      const others = (d?.game_accounts || []).filter((g) => isObj(g) && g.key !== d.game_account);
      return `<div class="row wrapx"><span class="muted small">${d ? `Source: ${esc(src || 'character scan')}${d.scanned_at ? ' · updated ' + esc(String(d.scanned_at).slice(0, 16).replace('T', ' ')) : ''}${d.current ? ' · current: ' + esc(d.current) : ''}${d.game_account_label ? ' · game account: ' + esc(d.game_account_label) : ''}` : 'No character list yet'}</span>
        <span class="spacer"></span><button type="button" class="ghost sm" data-cmd="detect_characters" ${boot.busy || !boot.online || scanning ? 'disabled' : ''} ${boot.busy ? 'title="Stop the bot first"' : !boot.online ? 'title="The server is offline"' : ''}>${scanning ? 'Scanning…' : d ? 'Rescan characters' : 'Detect characters'}</button></div>
        ${d?.star_inferred ? '<p class="hint">The Star list order was inferred from network data. Press "Rescan characters" once to confirm the card order and Lost Kingdom labels.</p>' : ''}
        ${others.length ? `<details class="adv"><summary>Also seen on this emulator: ${esc(others.map((g) => g.label).join(', '))} — those characters belong to their own configuration</summary>
          ${others.map((g) => `<p class="hint"><b>${esc(g.label)}</b>${g.live ? ' <span class="chip warn small">logged in now</span>' : ''}: ${esc((Array.isArray(g.characters) ? g.characters : []).map((c) => c?.name).join(', '))}</p>`).join('')}</details>` : ''}`;
    }
    function charactersHtml() {
      const m = mcr();
      const lock = locked();
      const dis = lock ? 'disabled' : '';
      const gems = draft.farming_mode === 'gems';
      const d = det();
      const star = starOf(), normal = normalOf();
      const missing = d ? rows().filter((r) => !star.some((c) => norm(c.name) === norm(r.label))) : [];
      const farms = rows().filter((r) => r.enabled && r.role !== 'main').length;
      const mainRow = rows().find((r) => r.role === 'main');
      let body;
      if (d && star.length) {
        const row = (c) => {
          const r = rowOf(c);
          const isMain = r?.role === 'main', farm = !!r?.enabled;
          const idx = Math.trunc(fin(c.index, 0));
          return `<tr class="${farm ? 'sel' : ''}">
            <td>${sw(`f-cf-${idx}`, farm, '<span class="sr">Farm</span>', { disabled: lock || isMain, attrs: `data-cf="${idx}"` })}</td>
            <td><input type="radio" name="main-char" data-cm="${idx}" ${isMain ? 'checked' : ''} ${dis} aria-label="Main: ${esc(c.name)}"></td>
            <td class="tnum">${idx}</td><td>${charName(c)}</td><td>${kingdomCell(c)}</td><td>${powerCell(c.power)}</td><td>${lastLogin(c)}</td>
            <td>${c.current ? '<span class="chip live small">Current</span>' : ''} ${isObj(r?.march_override) ? '<span class="chip gold small">own setup</span>' : ''}</td></tr>`;
        };
        body = `${sourceBarHtml()}
          <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Farm</th><th>Main</th><th>Slot</th><th>Star characters</th><th>Kingdom</th><th>Power</th><th>Last login</th><th></th></tr></thead>
            <tbody>${star.map(row).join('')}</tbody></table></div>
          ${missing.length ? `<p class="lock-note">Selected but no longer in the character list: <b>${missing.map((r) => esc(r.label)).join(', ')}</b>. <button type="button" class="ghost sm" data-act="char-drop" ${dis}>Drop them</button></p>` : ''}
          ${normal.length ? `<details class="adv"><summary>Normal characters (${normal.length}) — read-only</summary>
            <p class="hint">Only Star characters can be switched to quickly in the game, so these cannot join the rotation. Add one to your Star list in the game and it appears above.</p>
            <div class="tbl-wrap"><table class="tbl"><tbody>${normal.map((c) => `<tr><td>${charName(c)}</td><td>${kingdomCell(c)}</td><td>${powerCell(c.power)}</td><td>${lastLogin(c)}</td><td>${c.current ? '<span class="chip live small">Current</span>' : ''}</td></tr>`).join('')}</tbody></table></div></details>` : ''}`;
      } else if (rows().length) {
        body = `${sourceBarHtml()}<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Farm</th><th>Main</th><th>Slot</th><th>Character</th><th>Own setup</th></tr></thead><tbody>
          ${rows().map((r, i) => `<tr class="${r.enabled ? 'sel' : ''}">
            <td>${sw(`f-rf-${i}`, !!r.enabled, '<span class="sr">Farm</span>', { disabled: lock || r.role === 'main', attrs: `data-rf="${i}"` })}</td>
            <td><input type="radio" name="main-char" data-rm="${i}" ${r.role === 'main' ? 'checked' : ''} ${dis} aria-label="Main: ${esc(r.label)}"></td>
            <td class="tnum">${esc(r.slot_index)}</td><td>${esc(r.label)}</td>
            <td>${isObj(r.march_override) ? '<span class="chip gold small">own march setup</span>' : '<span class="muted small">account default</span>'}</td></tr>`).join('')}
          </tbody></table></div>`;
      } else {
        body = `${sourceBarHtml()}<p class="muted">No characters yet. Press <b>Rescan characters</b> (the bot server reads the Star list from the game), then they appear here.</p>`;
      }
      return `<section class="card glass wh-sec span2" aria-labelledby="h-charl"><header><h3 id="h-charl">Characters (Star Characters rotation)</h3><span class="spacer"></span>
          <span class="chip ${m.enabled ? 'preset' : ''}" title="Multi-character rotation turns on when at least one Farm is ticked">Rotation ${m.enabled ? 'on' : 'off'}</span></header>
        ${lock ? '<p class="lock-note">The bot is running: character rows are read-only (the server refuses changes until it is stopped). Stop it, or use <i>Stop after round</i>, to edit them.</p>' : ''}
        ${gems ? '<p class="hint">Multi-character rotation only runs in Resources mode — gem sweeps never switch characters.</p>' : ''}
        <p class="hint">Tick <b>Farm</b> to include a Star character in the rotation and pick exactly one <b>Main</b> (rest happens on the main; it is always included). Rotation runs main → farms → main. Each character's own march setup is edited on the March setup tab (scope picker).</p>
        ${body}
        <p class="muted small">${m.enabled ? `${farms} farm character${farms === 1 ? '' : 's'} + main ${mainRow ? esc(mainRow.label) : '<b>not chosen</b>'}` : 'Tick at least one Farm to turn rotation on.'}</p></section>`;
    }
    const cityBlock = () => (!boot.online ? 'The server is offline' : /^stopping/.test(boot.botState || boot.bot?.state || '') ? 'The bot is stopping' : !citySel.size ? 'Tick at least one task first' : '');
    function cityHtml() {
      const cm = cmr();
      const tasksObj = isObj(cm.tasks) ? cm.tasks : {};
      const labels = isObj(boot.cityTasks) ? boot.cityTasks : {};
      const names = [...new Set([...Object.keys(labels), ...Object.keys(tasksObj)])].filter(safeKey);
      return `<section class="card glass wh-sec span2" aria-labelledby="h-city"><header><h3 id="h-city">City management</h3><span class="spacer"></span>${badge(changedIn(['city_management']))}</header>
        <div class="row wrapx">${sw('f-cm', !!cm.enabled, 'Enable city management')}
          <span class="muted small">every</span><input class="num" type="number" min="1" step="1" id="f-cmint" value="${esc(cm.interval_minutes)}" aria-label="City management interval (minutes)"><span class="muted small">min</span></div>
        <p class="hint">In Resources mode city work runs on every full dispatch round, folded into each character's visit; the interval applies to Gems mode.</p>
        <div class="task-grid">${names.map((t) => `<div class="task ${tasksObj[t] ? 'on' : ''}">
          ${sw(`f-t-${t}`, !!tasksObj[t], `<span class="nm">${esc(has(labels, t) ? labels[t] : t.replace(/_/g, ' '))}</span>`, { attrs: `data-task="${esc(t)}"` })}
          <label class="pick" title="Select for a one-off run"><input type="checkbox" data-pick="${esc(t)}" ${citySel.has(t) ? 'checked' : ''} aria-label="Select for run now">run</label></div>`).join('')}</div>
        <div class="row wrapx"><button type="button" class="ghost sm" data-act="pick-all">Select all</button><button type="button" class="ghost sm" data-act="pick-none">Clear</button>
          <button type="button" class="primary sm" data-act="city-run" ${cityBlock() ? `disabled title="${esc(cityBlock())}"` : ''}>Run ${citySel.size || ''} selected now</button></div>
        <p class="hint">Runs the ticked tasks once on the current character (like Warhorn's City tab). The result appears in the bot's log and under Recent commands.</p></section>`;
    }
    function fortHtml() {
      const fb = fbr();
      const auto = selMode(draft) === 'auto';
      const slots = fbSlots();
      const cur = Math.trunc(+fb.slot_id);
      const opts = slots.map(({ m, i }) => `<option value="${i}" ${i === cur ? 'selected' : ''}>March ${i + 1} — ${esc(resLabel(m.resource_type))}${auto ? '' : ` (${esc(cap1(colorOf(m)))} ${numOf(m, i)})`}</option>`);
      if (!slots.some(({ i }) => i === cur)) opts.unshift(`<option value="${esc(cur)}" selected>March ${esc(cur + 1)} — not available (pick another)</option>`);
      const names = fbChars();
      const picked = new Set((Array.isArray(fb.characters) ? fb.characters : []).map(norm));
      const dis = fb.enabled ? '' : 'disabled';
      return `<section class="card glass wh-sec span2" aria-labelledby="h-fort"><header><h3 id="h-fort">Fort building</h3><span class="spacer"></span>${badge(changedIn(['fort_build']))}</header>
        <p class="hint">Sends the chosen march with 1 troop to the alliance fortress under construction in the last round before 00:00 UTC, so it earns tomorrow's 20,000 building credits overnight. That march skips its last evening gather.</p>
        <div class="row wrapx">${sw('f-fb', !!fb.enabled, 'Enable fort building')}</div>
        <div class="row wrapx">
          <div class="field"><label class="lbl" for="f-fbslot">March used</label>
            <select id="f-fbslot" ${dis}>${opts.join('')}</select></div>
          <div class="field"><label class="lbl" for="f-fbmode">Commanders</label>
            <select id="f-fbmode" ${dis}><option value="preset" ${fb.commander_mode !== 'auto' ? 'selected' : ''}>Preset's commanders</option><option value="auto" ${fb.commander_mode === 'auto' ? 'selected' : ''}>Auto (game picks idle commanders)</option><option value="roster" disabled>Pick from roster — coming soon</option></select></div>
        </div>
        <div class="row wrapx">
          <label>Earliest send (UTC hour) <input class="num" type="number" min="0" max="23" step="1" id="f-fbhour" value="${esc(fb.earliest_send_utc)}" ${dis}></label>
          <label>Send in the last round before reset/stop — margin (minutes) <input class="num" type="number" min="0" max="180" step="5" id="f-fbmargin" value="${esc(fb.send_margin_min)}" ${dis}></label>
        </div>
        <div class="row wrapx">${sw('f-fbrecall', !!fb.recall_fallback, "Recall at 20k if the officer bot hasn't kicked it", { disabled: !fb.enabled })}
          <label>Recall margin (minutes) <input class="num" type="number" min="0" max="180" step="5" id="f-fbrmargin" value="${esc(fb.recall_margin_min)}" ${dis}></label></div>
        <div class="field"><span class="lbl">Characters</span>
          ${names.length ? `<div class="row wrapx">${names.map((n) => sw(`f-fbc-${norm(n).replace(/[^a-z0-9]+/g, '-')}`, picked.has(norm(n)), esc(n), { disabled: !fb.enabled, attrs: `data-fbc="${esc(n)}"` })).join('')}</div>` : '<span class="muted small">No characters known yet.</span>'}
          <span class="hint">None ticked = all characters.</span></div></section>`;
    }
    function captchaHtml() {
      const cap = isObj(draft.captcha) ? draft.captcha : {};
      const keyState = captchaKey ? 'a new key will be saved' : clearKey ? 'the stored key will be removed' : hasKey ? 'a key is stored' : 'no key stored';
      return `<section class="card glass wh-sec" aria-labelledby="h-cap"><header><h3 id="h-cap">Captcha solving (2Captcha)</h3><span class="spacer"></span>${badge(changedIn(['captcha']) + (captchaKey || clearKey ? 1 : 0))}</header>
        <div class="field"><label class="lbl" for="f-capkey">2Captcha API key <span class="chip small ${hasKey && !clearKey ? 'preset' : ''}">${esc(keyState)}</span></label>
          <div class="row"><input type="password" id="f-capkey" autocomplete="new-password" placeholder="${hasKey ? '•••••••• stored — type to replace' : 'paste your key'}" value="${esc(captchaKey)}">
            ${hasKey ? `<button type="button" class="ghost sm" data-act="key-clear" ${clearKey ? 'disabled' : ''}>Remove stored key</button>` : ''}</div>
          <span class="hint">The key belongs to the bot's account on the bot server. With a key the bot solves captchas through 2Captcha, without one it pauses for you. It is sent to the server and never shown here again.</span></div>
        <details class="adv"><summary>Polling</summary>
          <div class="row wrapx"><label>Poll every <input class="num" type="number" min="1" step="1" id="f-cappoll" value="${esc(cap.poll_interval_s ?? 5)}"> s</label>
            <label>Give up after <input class="num" type="number" min="1" step="5" id="f-captimeout" value="${esc(cap.poll_timeout_s ?? 180)}"> s</label>
            <label>Retries <input class="num" type="number" min="0" step="1" id="f-capretry" value="${esc(cap.max_retries ?? 2)}"></label></div></details></section>`;
    }
    function featuresHtml() {
      const f = isObj(draft.features) ? draft.features : {};
      const names = Object.keys(f).filter(safeKey);
      if (!names.length) return '';
      return `<section class="card glass wh-sec" aria-labelledby="h-feat"><header><h3 id="h-feat">Feature toggles</h3><span class="spacer"></span><span class="chip live">live</span></header>
        ${names.map((n) => sw(`f-feat-${n}`, !!f[n], esc(n.replace(/_/g, ' ')), { attrs: `data-feat="${esc(n)}"` })).join('')}
        <p class="hint">These take effect while the bot runs (checked every loop iteration).</p></section>`;
    }
    function connectionHtml() {
      const a = isObj(boot.account) ? boot.account : {};
      const adbHost = a.adb_host ?? a.host, adbPort = a.adb_port ?? a.port;
      const items = [['Config', boot.config], ['Game account', boot.gameAccount], ['Emulator', a.emulator_type ?? a.emulatorType], ['Instance', a.vm ?? a.ldplayer_instance ?? a.ldplayerInstance], ['ADB', adbHost ? `${adbHost}${adbPort ? ':' + adbPort : ''}` : null], ['Profile', a.profile_name ?? a.profileName], ['Main character', a.mainCharacter], ['2Captcha key', hasKey ? 'set' : 'not set']]
        .filter(([, v]) => v !== null && v !== undefined && v !== '');
      return `<section class="card glass wh-sec" aria-labelledby="h-conn"><header><h3 id="h-conn">Connection</h3></header>
        <div class="kv">${items.map(([k, v]) => `<span>${esc(k)}</span><span>${esc(v)}</span>`).join('')}<span>Version</span><span>${esc(boot.version)} <span class="muted small">${boot.source === 'portal' ? 'edited here, waiting for the server' : 'from the server'}</span></span></div>
        <p class="hint">Emulator, instance, ADB port and the game account are set on the bot server (Warhorn → Manage accounts).</p></section>`;
    }
    const settingsHtml = () => `<div class="wh-grid">${charactersHtml()}${cityHtml()}${fortHtml()}${captchaHtml()}${featuresHtml()}${connectionHtml()}</div>`;

    // ---------------------------------------------------------------- save bar
    function noteHtml() {
      if (!result) return '';
      const cls = result.kind === 'ok' ? 'ok' : result.kind === 'wait' || result.kind === 'info' ? '' : 'bad';
      return `<span class="note ${cls}">${esc(result.text)}</span>${result.discard ? `<form method="post" action="${esc(boot.base)}/settings/discard" class="inline"><input type="hidden" name="_csrf" value="${esc(csrf)}"><button class="ghost sm">Discard my edit</button></form>` : ''}`;
    }
    function barHtml() {
      const errs = validate();
      const n = changes();
      const pending = result?.kind === 'wait';
      const blockReason = !boot.online ? 'The server is offline' : pending ? 'Waiting for the server' : errs.length ? errs[0] : '';
      return `<div class="bar-in glass"><div class="msg">
          ${n ? `<b>${n} unsaved change${n === 1 ? '' : 's'}</b>` : '<span class="muted">No unsaved changes</span>'}
          ${errs.length ? `<span class="note bad">${esc(errs.join(' · '))}</span>` : ''}
          ${!boot.online ? '<span class="note bad">Server offline: saving is paused</span>' : ''}
          ${noteHtml()}</div>
        <div class="row"><button type="button" class="ghost" data-act="cancel" ${n ? '' : 'disabled'}>Cancel</button>
        <button type="button" class="primary" data-act="save" ${n && !blockReason && !saving ? '' : 'disabled'} ${blockReason ? `title="${esc(blockReason)}"` : ''}>Save</button></div></div>`;
    }
    const barHost = $('#wh-savebar');
    function renderBar() { if (barHost) barHost.innerHTML = barHtml(); }

    function renderAll() {
      const a = document.activeElement;
      const sel = a && a.id && /^[A-Za-z0-9_-]+$/.test(a.id) ? `#${a.id}` : null;
      const y = window.scrollY;
      setupHost.innerHTML = setupHtml();
      settingsHost.innerHTML = settingsHtml();
      renderBar();
      window.scrollTo(0, y);
      if (sel) $(sel)?.focus();
    }
    function refreshLocks() { renderAll(); }

    // ---------------------------------------------------------------- events
    function onInput(t) {
      const s = draft;
      switch (t.id) {
        case 'f-farming': s.farming_enabled = t.checked; break;
        case 'f-disputed': { const o = setupObj() || s; o.gem_take_disputed = t.checked; break; }
        case 'f-gemdist': { const o = setupObj() || s; o.gem_max_distance_km = Math.max(0, numv(t.value, 150)); break; }
        case 'f-gemzone': { const o = setupObj() || s; o.gem_stay_in_zone = t.checked; break; }
        case 'f-gemknown': { const o = setupObj() || s; o.gem_known_first = t.checked; break; }
        case 'f-combined': s.combined_mode = t.checked; break;
        case 'f-allhome': s.wait_all_home = t.checked; break;
        case 'f-rmin': { const o = setupObj() || s; o.resend_delay_min = numv(t.value); break; }
        case 'f-rmax': { const o = setupObj() || s; o.resend_delay_max = numv(t.value); break; }
        case 'f-rest': s.rest = { ...(isObj(s.rest) ? s.rest : {}), enabled: t.checked }; break;
        case 'f-restmin': s.rest = { ...(isObj(s.rest) ? s.rest : {}), min_minutes: numv(t.value) }; break;
        case 'f-restmax': s.rest = { ...(isObj(s.rest) ? s.rest : {}), max_minutes: numv(t.value) }; break;
        case 'f-debug': s.debug_screenshots = t.checked; break;
        case 'f-cap': s.captcha = { ...(isObj(s.captcha) ? s.captcha : {}), enabled: t.checked }; break;
        case 'f-capkey': captchaKey = t.value.trim(); if (captchaKey) clearKey = false; break;
        case 'f-cappoll': s.captcha = { ...(isObj(s.captcha) ? s.captcha : {}), poll_interval_s: numv(t.value, 5) }; break;
        case 'f-captimeout': s.captcha = { ...(isObj(s.captcha) ? s.captcha : {}), poll_timeout_s: numv(t.value, 180) }; break;
        case 'f-capretry': s.captcha = { ...(isObj(s.captcha) ? s.captcha : {}), max_retries: Math.max(0, Math.trunc(numv(t.value, 2))) }; break;
        case 'f-settle': mcw().settle_after_switch_s = numv(t.value, 5); break;
        case 'f-cm': cmw().enabled = t.checked; break;
        case 'f-cmint': cmw().interval_minutes = numv(t.value, 240); break;
        case 'f-fb': fbw().enabled = t.checked; break;
        case 'f-fbslot': fbw().slot_id = Math.max(0, Math.trunc(numv(t.value, 4))); break;
        case 'f-fbmode': fbw().commander_mode = t.value === 'auto' ? 'auto' : 'preset'; break;
        case 'f-fbhour': fbw().earliest_send_utc = Math.trunc(numv(t.value, 18)); break;
        case 'f-fbmargin': fbw().send_margin_min = Math.trunc(numv(t.value, 30)); break;
        case 'f-fbrecall': fbw().recall_fallback = t.checked; break;
        case 'f-fbrmargin': fbw().recall_margin_min = Math.trunc(numv(t.value, 15)); break;
        default:
          if (t.dataset.feat !== undefined) { if (safeKey(t.dataset.feat)) s.features = { ...(isObj(s.features) ? s.features : {}), [t.dataset.feat]: t.checked }; }
          else if (t.dataset.task !== undefined) { if (safeKey(t.dataset.task)) cmw().tasks[t.dataset.task] = t.checked; }
          else if (t.dataset.fbc !== undefined) {
            const f = fbw(), n = norm(t.dataset.fbc);
            const keep = (Array.isArray(f.characters) ? f.characters : []).filter((x) => norm(x) !== n);
            f.characters = t.checked ? [...keep, t.dataset.fbc] : keep;
          }
          else if (t.dataset.pick !== undefined) { t.checked ? citySel.add(t.dataset.pick) : citySel.delete(t.dataset.pick); }
          else if (t.dataset.en !== undefined) { const o = setupObj(); if (o && !setupLocked()) { ensureSlots(o); o.march_slots[slotSel].enabled = t.checked; } }
          else if (t.dataset.pn !== undefined) { const o = setupObj(); if (o) { ensureSlots(o); o.march_slots[slotSel].preset_number = Math.max(1, Math.trunc(+t.value) || 1); } }
          else if (t.dataset.cf !== undefined || t.dataset.cm !== undefined) {
            if (locked()) return false;
            const idx = +(t.dataset.cf ?? t.dataset.cm);
            const c = starOf().find((x) => Math.trunc(fin(x.index, -1)) === idx);
            if (!c) return false;
            const r = ensureRow(c);
            if (t.dataset.cm !== undefined) { mcw().characters.forEach((o) => { if (o !== r && o.role === 'main') o.role = 'farm'; }); r.role = 'main'; r.enabled = true; }
            else if (r.role !== 'main') r.enabled = t.checked;
            normalizeMc();
            if (scope !== 'account' && !chars().some(({ i: k }) => k === scope)) scope = 'account';
          } else if (t.dataset.rf !== undefined || t.dataset.rm !== undefined) {
            if (locked()) return false;
            const i = +(t.dataset.rf ?? t.dataset.rm), r = mcw().characters[i];
            if (!isObj(r)) return false;
            if (t.dataset.rm !== undefined) { mcw().characters.forEach((o) => { if (o !== r && isObj(o) && o.role === 'main') o.role = 'farm'; }); r.role = 'main'; r.enabled = true; }
            else if (r.role !== 'main') r.enabled = t.checked;
            normalizeMc();
            if (scope !== 'account' && !chars().some(({ i: k }) => k === scope)) scope = 'account';
          } else return false;
      }
      return true;
    }
    function onClick(b) {
      const o = setupObj();
      if (b.dataset.scope !== undefined) { scope = b.dataset.scope === 'account' ? 'account' : Math.trunc(fin(b.dataset.scope, 0)); slotSel = 0; return true; }
      if (b.dataset.slot !== undefined) { slotSel = Math.trunc(fin(b.dataset.slot, 0)); return true; }
      if (b.dataset.pchar !== undefined) { presetChar = b.dataset.pchar; return true; }
      if (b.dataset.goto) { showTab(b.dataset.goto, true); return false; }
      if (b.dataset.mode === 'resources' || b.dataset.mode === 'gems') { draft.farming_mode = b.dataset.mode; return true; }
      if (b.dataset.num && o) { o.num_marches = Math.trunc(fin(b.dataset.num, 1, 1, MAX_MARCHES)); ensureSlots(o); return true; }
      if (b.dataset.sel && o) {
        o.march_select_mode = b.dataset.sel === 'auto' ? 'auto' : 'preset';
        if (b.dataset.sel === 'auto') { ensureSlots(o); o.march_slots.forEach((m) => { if (m.resource_type === 'gold_ml') m.resource_type = 'gold'; }); }
        return true;
      }
      if (b.dataset.res && o && RES.includes(b.dataset.res)) { ensureSlots(o); o.march_slots[slotSel].resource_type = b.dataset.res; return true; }
      if (b.dataset.all && o && RES.includes(b.dataset.all)) { ensureSlots(o); o.march_slots.slice(0, nOf(o)).forEach((m) => { m.resource_type = b.dataset.all; }); return true; }
      if (b.dataset.pc && o && COLORS.includes(b.dataset.pc)) { ensureSlots(o); o.march_slots[slotSel].preset_color = b.dataset.pc; return true; }
      if (b.dataset.cmd === 'detect_characters') { sendCmd('detect_characters', b); return false; }
      switch (b.dataset.act) {
        case 'own-on': if (!locked() && rows()[scope]) rows()[scope].march_override = copyAccountSetup(); return true;
        case 'own-off': if (!locked() && rows()[scope]) { rows()[scope].march_override = null; scope = 'account'; slotSel = 0; } return true;   // null, not delete: the agent deep-merges, an omitted key would stay on disk
        case 'copy-slot': if (o) { ensureSlots(o); const v = o.march_slots[slotSel].resource_type; o.march_slots.slice(0, nOf(o)).forEach((m) => { m.resource_type = v; }); } return true;
        case 'pick-all': Object.keys(isObj(boot.cityTasks) ? boot.cityTasks : {}).filter(safeKey).forEach((t) => citySel.add(t)); return true;
        case 'pick-none': citySel.clear(); return true;
        case 'key-clear': clearKey = true; captchaKey = ''; return true;
        case 'char-drop': {
          if (locked()) return false;
          const star = starOf();
          const m = mcw();
          m.characters = m.characters.filter((r) => isObj(r) && star.some((c) => norm(c.name) === norm(r.label)));
          if (m.characters.length && !m.characters.some((r) => r.role === 'main')) m.characters[0].role = 'main';
          normalizeMc();
          scope = 'account';
          return true;
        }
        case 'cancel': draft = clone(origRef); captchaKey = ''; clearKey = false; result = null; scope = 'account'; slotSel = 0; return true;
        case 'save': save(); return false;
        case 'city-run': sendCmd('city_run', b, { tasks: [...citySel].filter(safeKey) }); return false;
        default: return false;
      }
    }
    async function sendCmd(cmd, btn, extra = {}) {
      btn.disabled = true;
      const body = new URLSearchParams({ cmd, _csrf: csrf });
      (extra.tasks || []).forEach((t) => body.append('tasks[]', t));
      const nTasks = (extra.tasks || []).length;
      try {
        const r = await fetch(`${boot.base}/cmd`, { method: 'POST', headers: { Accept: 'application/json', 'X-CSRF-Token': csrf }, body });
        const j = await r.json().catch(() => ({}));
        const good = r.ok && j.ok;
        result = { kind: good ? (cmd === 'city_run' ? 'ok' : 'info') : 'bad', text: good ? (cmd === 'city_run' ? `City run started: ${nTasks} task${nTasks === 1 ? '' : 's'}` : 'Detecting characters…') : (j.message || 'Could not queue the command.') };
        if (good && cmd === 'detect_characters') startScan();
      } catch { result = { kind: 'bad', text: 'Network error - try again.' }; }
      renderAll();
    }
    function startScan() {
      scanning = true;
      const since = det()?.scanned_at || null, until = Date.now() + 7 * 60000;
      clearTimeout(scanTimer);
      const stop = (r) => { scanning = false; result = r; renderAll(); };
      const step = async () => {
        try {
          const r = await fetch(`${boot.base}/status?det=1`, { headers: { Accept: 'application/json' }, cache: 'no-store' });
          const j = r.ok ? await r.json() : null;
          if (j && isObj(j.detected) && Array.isArray(j.detected.characters) && (j.detected.scanned_at || null) !== since) {
            boot.detected = j.detected;
            const n = j.detected.characters.filter((c) => isObj(c) && c.section === 'star').length;
            stop({ kind: 'ok', text: `Characters detected: ${n} star character${n === 1 ? '' : 's'}` }); return;
          }
          const dc = j && j.detectCmd;
          if (dc && (dc.state === 'failed' || dc.state === 'expired' || (dc.state === 'done' && dc.ok === false))) {
            stop({ kind: 'bad', text: dc.state === 'expired' ? 'The server did not pick up the scan. Try again.' : 'The scan could not start. Stop the bot first, then try again.' }); return;
          }
        } catch { /* try again */ }
        if (Date.now() > until) { stop({ kind: 'info', text: 'No result yet. The scan can take a few minutes; it shows here once the server reports it.' }); return; }
        scanTimer = setTimeout(step, 4000);
      };
      scanTimer = setTimeout(step, 3000);
    }
    document.addEventListener('click', (e) => {
      const g = e.target.closest('[data-goto]');
      if (g) { e.preventDefault(); showTab(g.dataset.goto, true); return; }
      const b = e.target.closest('button, li[data-slot]');
      if (!b || b.disabled || !(setupHost.contains(b) || settingsHost.contains(b) || barHost?.contains(b))) return;
      if (b.type === 'submit') return;
      if (onClick(b)) renderAll(); else renderBar();
    });
    document.addEventListener('change', (e) => {
      const t = e.target;
      if (!(setupHost.contains(t) || settingsHost.contains(t))) return;
      if (onInput(t)) renderAll();
    });
    document.addEventListener('input', (e) => {
      const t = e.target;
      if (!(setupHost.contains(t) || settingsHost.contains(t))) return;
      if (t.type === 'number' || t.id === 'f-capkey') { onInput(t); renderBar(); }
    });
    window.addEventListener('beforeunload', (e) => { if (changes() && !saving) { e.preventDefault(); e.returnValue = ''; } });

    // ---------------------------------------------------------------- save -> apply_settings -> live result
    function resultText(j) {
      const pend = (Array.isArray(j.pendingRestart) ? j.pendingRestart : []).join(', ');
      if (j.applied === 'live') return `Applied live (at the bot's next safe point)${Array.isArray(j.live) && j.live.length ? `: ${j.live.join(', ')}` : ''}.`;
      if (j.applied === 'partial') return `The live part is applied at the next safe point; next start: ${pend}.`;
      if (j.applied === 'none') return 'Nothing changed.';
      if (j.applied === 'next_start') return `Applied on the next start${pend ? `: ${pend}` : ''}.`;
      return j.message || 'The server accepted the settings.';
    }
    async function save() {
      if (saving) return;
      const errs = validate();
      if (errs.length) return;
      saving = true; result = { kind: 'wait', text: 'Sending to the server…' }; renderBar();
      try {
        if (!locked()) syncWithDetected();   // saved characters follow the detected card order
        const r = await fetch(`${boot.base}/settings`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-CSRF-Token': csrf },
          body: JSON.stringify({ config: boot.config, settings: draft, baseVersion: boot.version, captchaKey, clearCaptchaKey: clearKey }),
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.ok) {
          result = { kind: 'bad', text: j.message || `Not saved (HTTP ${r.status}).` };
          if (r.status === 409 && j.version != null) result.text += ' (Reload the page to continue.)';
          saving = false; renderAll(); return;
        }
        result = { kind: 'wait', text: 'Sent to the server — waiting for its answer…' };
        renderBar();
        awaitApply(j.id, Date.now() + 120000);
      } catch { result = { kind: 'bad', text: 'Network error - not saved.' }; saving = false; renderAll(); }
    }
    function awaitApply(id, until) {
      clearTimeout(pollTimer);
      const step = async () => {
        try {
          const r = await fetch(`${boot.base}/apply/${encodeURIComponent(id)}`, { headers: { Accept: 'application/json' }, cache: 'no-store' });
          const j = await r.json();
          if (j.state === 'done') {
            if (j.ok) {
              result = { kind: 'ok', text: resultText(j) };
              origRef = clone(draft);
              savedSettings = origRef; renderMarches();
              if (clearKey) hasKey = false;
              if (captchaKey) hasKey = true;
              captchaKey = ''; clearKey = false;
              if (j.version != null) boot.version = j.version;
              saving = false; renderAll(); return;
            }
            result = { kind: 'bad', text: `Refused${j.status ? ` (${j.status})` : ''}: ${j.message || 'the server did not accept the settings'}`, discard: true };
            saving = false; renderAll(); return;
          }
          if (j.state === 'failed' || j.state === 'expired') {
            result = { kind: 'bad', text: j.state === 'expired' ? 'The server did not answer within 10 minutes — nothing was applied.' : `Refused${j.status ? ` (${j.status})` : ''}: ${j.message || 'failed'}`, discard: true };
            saving = false; renderAll(); return;
          }
        } catch { /* try again */ }
        if (Date.now() > until) { result = { kind: 'bad', text: 'No answer from the server yet — it stays queued for 10 minutes; reload the page later to see the result.' }; saving = false; renderAll(); return; }
        pollTimer = setTimeout(step, 1500);
      };
      step();
    }

    renderAll();
    if (boot.pendingCmd) { saving = true; result = { kind: 'wait', text: 'A previous save is still waiting for the server…' }; renderBar(); awaitApply(boot.pendingCmd, Date.now() + 120000); }
    return { refreshLocks, afterShow: () => renderBar() };
  }
})();
