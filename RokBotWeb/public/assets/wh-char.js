// RoK Bot Portal - Warhorn bot page: "Character details" panel (Warhorn v2 Phase C, 2026-12-01).
// Port of the character panel of Warhorn's Overview (js/views/overview.js): header (avatar, alliance, power, conduct, kingdom, last seen),
// resources with gains / sources / items / spent for a selectable range, speedups, and the bag. Data: the allowlisted bot-scoped proxy
// (wh-data.js -> /wh/api/bot/<agent>/<emu>/d/...): accounts/<config>/characters and governors/<name>/bag. The SELECTED character is the
// selected tab of the Marches card (#wh-marches, built by warhorn.js): this file only OBSERVES that DOM (aria-selected on .mq-tab), it
// never changes warhorn.js. Not ported: game-art icons (the CSP is img-src 'self'; Warhorn serves them from its own icon store - text
// glyphs instead), the gains sparkline, the live feed, "Upcoming" (schedules live in the portal's own pages).
// SECURITY: everything from the service goes through esc(); numbers through fin(); no inline handlers, no eval.
(() => {
  'use strict';
  const host = document.getElementById('wh-char');
  const W = window.WhData;
  if (!host || !W) return;
  const { esc, fin, has, abbr, full, speedText, ago, enc } = W;
  let boot = {};
  try { boot = JSON.parse(document.getElementById('wh-boot')?.textContent || '{}') || {}; } catch { boot = {}; }
  const cfg = typeof boot.config === 'string' ? boot.config : '';
  const base = typeof boot.base === 'string' ? boot.base : '';
  if (!cfg || !base) { host.hidden = true; return; }

  const RES4 = ['food', 'wood', 'stone', 'gold'];
  const RES5 = [...RES4, 'gems'];
  const RES_LABEL = { food: 'Food', wood: 'Wood', stone: 'Stone', gold: 'Gold', gems: 'Gems' };
  const GLYPH = { food: 'F', wood: 'W', stone: 'S', gold: 'G', gems: '◆' };
  const SOURCES = [['march_return', 'March returns', 's1'], ['city_collect', 'City collect', 's2'], ['territory', 'Territory', 's3'],
    ['gifts', 'Gifts', 's4'], ['item_use', 'Item use', 's5'], ['other', 'Other', 's6']];
  const SOURCE_KEYS = new Set(SOURCES.map(([k]) => k));
  const SPEEDS = [['universal', 'Universal'], ['training', 'Training'], ['research', 'Research'], ['building', 'Building'], ['healing', 'Healing']];
  const CONDUCT = ['Excellent', 'Good', 'Questionable', 'At Risk'];
  const RANGES = [['today', 'Today'], ['week', '7 days'], ['month', '30 days']];
  const BAG_CATS = [[/resource/i, '#e8b84a'], [/speed/i, '#5fb4ff'], [/boost|buff/i, '#b68cff'], [/chest|key/i, '#f0a64a'], [/craft|material/i, '#e07a55'],
    [/command|sculpt|talent|tome of exp/i, '#f07ca0'], [/equip|blueprint/i, '#56d39b'], [/currenc|token|coin|credit/i, '#ffd76a']];
  const catColor = (n) => (BAG_CATS.find(([re]) => re.test(String(n))) || [null, '#9aa6bd'])[1];
  const catRank = (n) => { const i = BAG_CATS.findIndex(([re]) => re.test(String(n))); return i < 0 ? 99 : i; };
  const BAG_TOP = 12, BAG_MORE = 48;
  const zero5 = () => ({ food: 0, wood: 0, stone: 0, gold: 0, gems: 0 });
  const norm = (s) => String(s ?? '').trim().toLowerCase();
  const ICON_SHIELD = '<svg class="whc-ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 19 6v5.5c0 4.4-3 7.7-7 9.2-4-1.5-7-4.8-7-9.2V6z"/></svg>';
  const ICON_BOLT = '<svg class="whc-ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 3 5 13.5h6L10 21l8-10.5h-6z"/></svg>';

  // ---------------------------------------------------------------- state
  const st = { range: 'today', rows: null, err: null, loading: false, seq: 0, at: 0, key: '', from: null, to: null,
    sel: { label: '', slot: null }, bag: { gov: '', data: null, loading: false, err: null, seq: 0, at: 0 }, bagCat: 'all', bagAll: false };
  try { const r = localStorage.getItem('wh.char.range'); if (RANGES.some(([k]) => k === r)) st.range = r; } catch { /* storage blocked */ }

  function rangeOf(now = new Date()) {
    const tz = W.tzId();
    const from = st.range === 'today' ? W.startOfDay(now, tz) : st.range === 'week' ? W.startOfDay(now, tz, -6) : W.startOfDay(now, tz, -29);
    return { from, to: now, tz, caption: st.range === 'today' ? 'today' : st.range === 'week' ? 'in 7 days' : 'in 30 days' };
  }

  // ---------------------------------------------------------------- loads
  async function loadRows(force) {
    const r = rangeOf();
    const key = `${st.range}|${r.tz}|${r.from.toISOString().slice(0, 13)}`;
    if (!force && st.key === key && st.rows && Date.now() - st.at < 55000) return;
    const my = ++st.seq;
    st.key = key; st.loading = true;
    if (!st.rows) render();
    try {
      const d = await W.botGet(base, `accounts/${enc(cfg)}/characters`, { from: r.from.toISOString(), to: r.to.toISOString(), tz: r.tz });
      if (my !== st.seq) return;
      st.rows = d && Array.isArray(d.characters) ? d.characters.filter((c) => c && typeof c === 'object') : [];
      st.err = null;
    } catch (e) {
      if (my !== st.seq) return;
      st.err = e.message;
    }
    st.loading = false; st.at = Date.now();
    st.cap = r.caption;
    render();
    loadBag(false);
  }
  async function loadBag(force) {
    const row = current();
    const gov = row && row.resources && typeof row.governor === 'string' ? row.governor : '';
    if (!gov) { st.bag = { ...st.bag, gov: '', data: null, loading: false, err: null }; render(); return; }
    const b = st.bag;
    if (!force && b.gov === gov && (b.loading || (b.data && Date.now() - b.at < 120000))) return;
    const my = ++b.seq;
    if (b.gov !== gov) { b.data = null; b.err = null; st.bagCat = 'all'; st.bagAll = false; }
    b.gov = gov; b.loading = true;
    render();
    try {
      const d = await W.botGet(base, `governors/${enc(gov)}/bag`);
      if (my !== b.seq) return;
      b.data = d && typeof d === 'object' ? d : null; b.err = null;
    } catch (e) {
      if (my !== b.seq) return;
      b.data = null; b.err = e.status === 404 ? null : e.message;
    }
    b.loading = false; b.at = Date.now();
    render();
  }

  // ---------------------------------------------------------------- selection (the Marches card's selected tab)
  function readTab() {
    const t = document.querySelector('#wh-marches [data-mq-tab][aria-selected="true"]');
    if (!t) return { label: '', slot: null };
    const m = /^c(\d{1,2})$/.exec(t.dataset.mqTab || '');
    const label = String(t.getAttribute('title') || '').replace(/ · logged in now$/, '');
    return { label, slot: m ? +m[1] : null };
  }
  function current() {
    const rows = st.rows || [];
    if (!rows.length) return null;
    const { label, slot } = st.sel;
    return rows.find((r) => label && (norm(r.label) === norm(label) || norm(r.governor) === norm(label)))
      || (slot !== null ? rows.find((r) => r.slotIndex === slot) : null)
      || (label ? null : rows.find((r) => r.role === 'main') || rows[0]);
  }
  function onTab() {
    const t = readTab();
    if (t.label === st.sel.label && t.slot === st.sel.slot) return;
    st.sel = t;
    st.bagCat = 'all'; st.bagAll = false;
    render();
    loadBag(false);
  }

  // ---------------------------------------------------------------- render
  const resIcon = (k) => `<span class="whc-ri r-${has(RES_LABEL, k) ? k : 'gold'}" aria-hidden="true">${has(GLYPH, k) ? GLYPH[k] : ''}</span>`;
  function conductHtml(cd) {
    if (!cd || !Number.isFinite(+cd.score)) return '';
    const sc = fin(cd.score);
    const lv = Math.min(4, Math.max(1, Math.trunc(fin(cd.level)) || (sc > 80 ? 1 : sc > 60 ? 2 : sc > 40 ? 3 : 4)));
    const name = typeof cd.levelName === 'string' && cd.levelName ? cd.levelName : CONDUCT[lv - 1];
    const seen = cd.seenAt ? ` · read at login ${W.fmtDateTime(Date.parse(cd.seenAt))}` : '';
    return `<span class="whc-cond lv${lv}" title="${esc(`Conduct Score ${sc} · ${name}${seen}`)}">${ICON_SHIELD}<span>Conduct</span><b>${esc(sc)}</b></span>`;
  }
  function normSources(by) {
    const out = {};
    if (by && typeof by === 'object') Object.entries(by).forEach(([src, v]) => {
      const key = SOURCE_KEYS.has(src) ? src : 'other';
      const t = (out[key] ||= zero5());
      RES5.forEach((k) => { t[k] += fin(v && v[k]); });
    });
    return out;
  }
  function srcBar(srcs, k) {
    const vals = SOURCES.map(([s, l, c]) => ({ l, c, v: fin(srcs[s] && srcs[s][k]) })).filter((x) => x.v > 0);
    const tot = vals.reduce((a, b) => a + b.v, 0);
    if (!tot) return '<div class="whc-srcbar empty" aria-hidden="true"></div>';
    return `<div class="whc-srcbar" aria-hidden="true">${vals.map((x) => `<span class="${x.c}" style="flex:${x.v}"></span>`).join('')}</div>`;
  }
  const num = (o, k) => fin(o && o[k]);

  function headHtml(row) {
    const live = false;
    const slot = Number.isInteger(row.slotIndex) && row.slotIndex >= 0 && row.slotIndex < 100 ? row.slotIndex : null;
    const avBase = base.replace('/warhorn/', '/wh/api/bot/');
    const ini = String(row.label || '?').replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter(Boolean).slice(-2).map((w) => w[0]).join('').toUpperCase() || '?';
    const hasAv = slot !== null && typeof row.avatarUrl === 'string' && row.avatarUrl !== '';
    const hasFr = hasAv && typeof row.avatarFrameUrl === 'string' && row.avatarFrameUrl !== '';
    const av = `<span class="whc-av${hasAv ? ' has-img' : ''}${hasFr ? ' has-frame' : ''}" aria-hidden="true"><span class="t">${esc(ini)}</span>`
      + (hasAv ? `<img class="whc-av-i i" src="${esc(`${avBase}/avatar/${slot}`)}" alt="" decoding="async" draggable="false">` : '')
      + (hasFr ? `<img class="whc-av-i f" src="${esc(`${avBase}/avatar-frame/${slot}`)}" alt="" decoding="async" draggable="false">` : '') + '</span>';
    const al = row.alliance && typeof row.alliance === 'object' ? row.alliance : null;
    const seen = typeof row.lastSeen === 'string' ? Date.parse(row.lastSeen) : NaN;
    const power = Number.isFinite(+row.power) ? `<span class="whc-chip" title="Power ${esc(full(row.power))}">${ICON_BOLT}${esc(abbr(row.power))}</span>` : '';
    const city = row.city && Number.isFinite(+row.city.x) ? `<span class="whc-chip tnum" title="City location">X ${Math.round(+row.city.x)} · Y ${Math.round(+row.city.y)}</span>` : '';
    return `<div class="whc-head">${av}
      <div class="whc-id">
        <div class="whc-name">${al && al.tag ? `<span class="whc-tag" title="${esc(al.name || '')}">${esc(al.tag)}</span>` : ''}<span class="n">${esc(row.label)}</span>${row.role === 'main' ? '<span class="whc-role">Main</span>' : ''}</div>
        <div class="whc-meta">${power}${conductHtml(row.conduct)}
          ${row.kingdom ? `<span class="whc-chip">Kingdom ${esc(row.kingdom)}</span>` : ''}
          ${al && al.name ? `<span class="whc-chip" title="Alliance">${esc(al.name)}</span>` : ''}${city}
          ${row.governor && row.governor !== row.label ? `<span class="whc-chip" title="Governor name">${esc(row.governor)}</span>` : ''}</div>
      </div>
      <span class="whc-sp"></span>
      <span class="whc-seen${live ? ' live' : ''}" title="${Number.isFinite(seen) ? esc(W.fmtDateTime(seen)) : ''}">${Number.isFinite(seen) ? `Last seen ${esc(ago(seen))}` : 'Never seen'}</span></div>`;
  }

  function resourcesHtml(row, cap) {
    if (!row.resources) {
      return `<p class="muted small whc-empty">No data yet for ${esc(row.label)}. It appears after the character's next login while the bot runs - totals, bag and marches are read from the login snapshot.</p>`;
    }
    const res = row.resources, gains = row.gains || null, spent = row.spent || zero5(), stashed = row.stashed || zero5();
    const srcs = normSources(row.gainsBySource);
    const card = (k) => {
      const g = num(gains, k), sp = num(spent, k), s = num(stashed, k);
      return `<div class="whc-res r-${k}" title="${esc(RES_LABEL[k])}: ${esc(full(res[k]))}">
        <div class="k">${resIcon(k)}<span>${esc(RES_LABEL[k])}</span>${gains ? `<span class="whc-gain${g > 0 ? ' up' : ''}" title="${esc(full(g))} gained ${esc(cap)}">+${esc(abbr(g))}</span>` : ''}</div>
        <div class="v tnum">${esc(abbr(res[k]))}</div>
        ${gains && k !== 'gems' ? srcBar(srcs, k) : ''}
        <div class="s">${s ? `<span title="In the bag as resource packs: ${esc(full(s))}">${esc(abbr(s))} in items</span>` : '<span></span>'}${sp ? `<span class="whc-spent" title="Spent ${esc(cap)} (tech donations etc.): ${esc(full(sp))}">−${esc(abbr(sp))} spent</span>` : ''}</div></div>`;
    };
    const srcRows = SOURCES.filter(([s]) => srcs[s] && RES5.some((k) => srcs[s][k] > 0));
    const sum4 = (r) => RES4.reduce((a, k) => a + num(r, k), 0);
    const table = !gains ? '<p class="muted small whc-empty">Gains need the statistics data.</p>'
      : srcRows.length ? `<div class="whc-tbl-wrap"><table class="whc-tbl"><caption class="sr-only">Gains by source, ${esc(cap)}</caption>
        <thead><tr><th scope="col">Source</th>${RES5.map((k) => `<th scope="col" class="r">${esc(RES_LABEL[k])}</th>`).join('')}<th scope="col" class="r">Total</th></tr></thead>
        <tbody>${srcRows.map(([s, l, c]) => `<tr><th scope="row"><i class="sw ${c}"></i>${esc(l)}</th>${RES5.map((k) => `<td class="r tnum" title="${esc(full(srcs[s][k]))}">${srcs[s][k] ? esc(abbr(srcs[s][k])) : '<span class="muted">—</span>'}</td>`).join('')}<td class="r tnum"><b>${esc(abbr(sum4(srcs[s])))}</b></td></tr>`).join('')}</tbody>
        <tfoot><tr><th scope="row">Gained</th>${RES5.map((k) => `<td class="r tnum"><b>${esc(abbr(num(gains, k)))}</b></td>`).join('')}<td class="r tnum"><b>${esc(abbr(sum4(gains)))}</b></td></tr>
        ${RES5.some((k) => num(spent, k) > 0) ? `<tr class="spent"><th scope="row">Spent <span class="muted">· tech donations</span></th>${RES5.map((k) => `<td class="r tnum">${num(spent, k) ? `−${esc(abbr(num(spent, k)))}` : '<span class="muted">—</span>'}</td>`).join('')}<td class="r tnum">−${esc(abbr(sum4(spent)))}</td></tr>` : ''}</tfoot></table></div>`
        : `<p class="muted small whc-empty">No gains recorded ${esc(cap)}.</p>`;

    const hasSp = row.bagUpdated || (row.speedups && SPEEDS.some(([k]) => num(row.speedups, k) > 0));
    const sp = hasSp ? row.speedups || {} : null;
    const spTotal = sp ? SPEEDS.reduce((a, [k]) => a + num(sp, k), 0) : 0;
    const spMax = sp ? Math.max(1, ...SPEEDS.map(([k]) => num(sp, k))) : 1;
    const speed = sp ? `<div class="whc-sp-list">${SPEEDS.map(([k, l]) => `<div class="whc-sp-row"><span class="l">${esc(l)}</span><div class="track"><div class="fill sp-${k}" style="width:${(num(sp, k) / spMax) * 100}%"></div></div><b class="tnum">${esc(speedText(num(sp, k)))}</b></div>`).join('')}</div>
      <p class="muted small">${row.bagUpdated ? `From the bag · updated ${esc(ago(row.bagUpdated))}` : 'From the latest bag snapshot'}</p>`
      : '<p class="muted small whc-empty">Bag not decoded yet.</p>';
    return `<div class="whc-rgrid">${RES5.map(card).join('')}</div>
      <div class="whc-two">
        <section class="whc-sub"><h3>Gains by source <span class="muted small">· ${esc(cap)}</span></h3>${table}
          <div class="whc-legend">${SOURCES.map(([, l, c]) => `<span><i class="sw ${c}"></i>${esc(l)}</span>`).join('')}</div></section>
        <section class="whc-sub"><h3>Speedups${sp ? ` <span class="whc-sptotal tnum" title="All speedups combined">${esc(speedText(spTotal))}</span>` : ''}</h3>${speed}</section>
      </div>`;
  }

  function itemValue(it) {
    const cnt = fin(it.count);
    if (it.value == null || !(cnt > 0)) return null;
    const v = fin(it.value), tot = it.totalValue != null ? fin(it.totalValue) : v * cnt;
    if (it.resource) {
      const r = String(it.resource).toLowerCase();
      return { t: `${abbr(cnt)} × ${abbr(v)} ${has(RES_LABEL, r) ? RES_LABEL[r] : r} = ${abbr(tot)}`, title: `${full(cnt)} × ${full(v)} = ${full(tot)}` };
    }
    if (it.speedType || /speed/i.test(String(it.name || ''))) return { t: `${abbr(cnt)} × ${speedText(v)} = ${speedText(tot)}`, title: `${full(cnt)} × ${speedText(v)} = ${speedText(tot)}` };
    return null;     // any other item: the catalog's `value` is an internal game parameter, not an amount the player owns
  }
  function bagHtml(row) {
    const b = st.bag;
    if (!row || !row.governor || !row.resources) return '';
    let body;
    if (b.err) body = `<p class="whc-err small">${esc(b.err)}</p>`;
    else if (!b.data) body = b.loading ? '<div class="whc-skel"></div>' : '';
    else {
      const cats = (Array.isArray(b.data.categories) ? b.data.categories : []).filter((c) => c && Array.isArray(c.items) && c.items.length);
      if (!cats.length) body = `<p class="muted small whc-empty">Bag not decoded yet for ${esc(row.label)}. It is read from the login snapshot - it appears after the next login while the bot runs.</p>`;
      else {
        let items = [];
        cats.forEach((c) => { if (st.bagCat !== 'all' && c.name !== st.bagCat) return; c.items.forEach((it) => { if (it && fin(it.count) > 0) items.push({ ...it, cat: String(c.name ?? '') }); }); });
        const val = (it) => (it.totalValue != null ? fin(it.totalValue) : -1);
        items.sort((x, y) => (catRank(x.cat) - catRank(y.cat)) || val(y) - val(x) || fin(y.count) - fin(x.count));
        const total = items.length;
        const lim = st.bagAll ? BAG_MORE : BAG_TOP;
        const shown = items.slice(0, lim);
        const pills = `<div class="whc-pills" role="group" aria-label="Item categories">
          <button type="button" class="whc-pill" data-cat="all" aria-pressed="${st.bagCat === 'all'}">All</button>
          ${cats.map((c, i) => `<button type="button" class="whc-pill" data-cat-i="${i}" aria-pressed="${st.bagCat === c.name}" style="--cc:${catColor(c.name)}">${esc(c.name)} <span class="n">${fin(c.items.length)}</span></button>`).join('')}</div>`;
        body = `${pills}${shown.length ? `<div class="whc-bag">${shown.map((it) => {
          const vt = itemValue(it);
          return `<div class="whc-item" style="--cc:${catColor(it.cat)}" title="${esc(it.name)} × ${esc(full(it.count))}${vt ? ` — ${esc(vt.title)}` : ''}">
            <span class="g" aria-hidden="true"></span><div class="b"><div class="nm">${esc(it.name)}</div><div class="vl${vt ? '' : ' muted'}">${esc(vt ? vt.t : it.cat)}</div></div><b class="ct tnum">×${esc(abbr(it.count))}</b></div>`;
        }).join('')}</div>` : '<p class="muted small whc-empty">No items in this category.</p>'}
          ${total > BAG_TOP ? `<div class="whc-more"><button type="button" class="ghost sm" data-bagall="${st.bagAll ? 0 : 1}">${st.bagAll ? 'Show fewer' : `Show ${Math.min(total, BAG_MORE)} of ${total} items`}</button></div>` : ''}`;
        st.bagCats = cats.map((c) => c.name);
      }
    }
    const upd = b.data && b.data.updated ? `<span class="muted small">updated ${esc(ago(b.data.updated))}</span>` : '';
    return `<section class="whc-sub whc-bagcard"><h3>Bag ${b.data && fin(b.data.totalItems) ? `<span class="muted small tnum">· ${esc(abbr(b.data.totalItems))} items</span>` : ''} ${upd}</h3>${body}</section>`;
  }

  function render() {
    const active = document.activeElement && host.contains(document.activeElement) ? document.activeElement : null;
    const fk = active ? (active.dataset.range ? `range:${active.dataset.range}` : active.dataset.cat !== undefined ? 'cat:all' : active.dataset.catI !== undefined ? `cati:${active.dataset.catI}` : active.dataset.bagall !== undefined ? 'bagall' : null) : null;
    const row = current();
    const cap = st.cap || rangeOf().caption;
    let inner;
    if (st.err && !st.rows) inner = `<p class="whc-err">${esc(st.err)}</p>`;
    else if (!st.rows) inner = '<div class="whc-skel tall"></div>';
    else if (!row) inner = '<p class="muted small whc-empty">Pick a character in the tabs above.</p>';
    else inner = `${headHtml(row)}
      <div class="whc-rangebar"><h3>Resources &amp; gains</h3><span class="whc-sp"></span>
        <div class="whc-seg" role="group" aria-label="Gains range">${RANGES.map(([k, l]) => `<button type="button" data-range="${k}" aria-pressed="${st.range === k}">${esc(l)}</button>`).join('')}</div></div>
      ${st.err ? `<p class="whc-err small">${esc(st.err)} (showing the last answer)</p>` : ''}
      ${resourcesHtml(row, cap)}${bagHtml(row)}`;
    host.innerHTML = `<section class="panel glass whc" aria-label="Character details"><div class="whc-top"><h2>Character details</h2></div>${inner}</section>`;
    if (fk) {
      const q = fk.startsWith('range:') ? `[data-range="${fk.slice(6)}"]` : fk === 'cat:all' ? '[data-cat="all"]' : fk.startsWith('cati:') ? `[data-cat-i="${fk.slice(5)}"]` : '[data-bagall]';
      host.querySelector(q)?.focus({ preventScroll: true });
    }
  }

  // ---------------------------------------------------------------- events
  host.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('button');
    if (!b) return;
    if (b.dataset.range) {
      if (!RANGES.some(([k]) => k === b.dataset.range) || st.range === b.dataset.range) return;
      st.range = b.dataset.range;
      try { localStorage.setItem('wh.char.range', st.range); } catch { /* storage blocked */ }
      loadRows(true);
    } else if (b.dataset.cat === 'all') { st.bagCat = 'all'; render(); }
    else if (b.dataset.catI !== undefined) { const n = (st.bagCats || [])[+b.dataset.catI]; if (n !== undefined) { st.bagCat = n; render(); } }
    else if (b.dataset.bagall !== undefined) { st.bagAll = b.dataset.bagall === '1'; render(); }
  });
  // a broken avatar / frame image: drop it (the initials underneath stay); error events do not bubble -> one capture listener
  document.addEventListener('error', (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || !img.classList.contains('whc-av-i')) return;
    const box = img.closest('.whc-av');
    img.remove();
    if (box && !box.querySelector('.i')) box.classList.remove('has-img', 'has-frame');
    else if (box && !box.querySelector('.f')) box.classList.remove('has-frame');
  }, true);

  const marches = document.getElementById('wh-marches');
  if (marches) new MutationObserver(() => onTab()).observe(marches, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-selected'] });
  window.addEventListener('rok:tz', () => loadRows(true));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) loadRows(false); });
  setInterval(() => { if (!document.hidden) loadRows(true); }, 60000);
  st.sel = readTab();
  render();
  loadRows(true);
})();
