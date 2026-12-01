// RoK Bot Portal - Warhorn v2 Phase C batch 2b: the Map page (2026-12-01).
// Port of Warhorn's views/map.js (docs/agents/gem-map.md, CONTRACT section 14) on the portal's scoped read proxy (window.WhData, wh-data.js):
//   GET /wh/api/d/map/kingdoms | map/<k>/nodes | nodes/<id> | cities | static | zones.bin | coverage | gem-history
// One canvas, no libraries, no external tiles. Positions are tiles (1 tile = 6 world units); the kingdom is 1200 x 1200 tiles and Y grows
// UP in game coordinates, so every draw flips Y. Layers: zones (zones.bin + static geometry), gather range (150 km default circle of our
// cities), resource / gem nodes, gem heatmap, scan coverage; city filter (mine / alliance / all); gem + node-type filters, "Gone".
// NOT ported (live-only, they come from Warhorn's own tracker and are not on the data service): camera path, incoming armies of the
// live feed, live position. Per-account gather range setting (accounts/<n>/settings) is not proxied either -> the 150 km default.
// Everything that comes from the service reaches innerHTML through esc(); numbers through fin()/Math.round.
(() => {
  'use strict';
  const root = document.getElementById('whm-root');
  if (!root || !window.WhData) return;
  const { esc, fin, get, enc, tzId } = window.WhData;

  const SIZE = 1200;
  const POLL_MS = 30000;          // the nodes list is ~1 MB: gentler than Warhorn's 10 s
  const TYPES = ['gems', 'food', 'wood', 'stone', 'gold'];
  const TYPE_LABEL = { gems: 'Gems', food: 'Food', wood: 'Wood', stone: 'Stone', gold: 'Gold' };
  const LAYERS = [['zones', 'Zones'], ['range', 'Gather range'], ['nodes', 'Nodes'], ['heat', 'Gem heatmap'], ['coverage', 'Coverage']];
  const CITY_FILTERS = [['none', 'None'], ['mine', 'My cities'], ['alliance', 'Alliance'], ['all', 'All cities']];
  const GEM_FILTERS = [['mine', 'My gathering'], ['others', 'Others'], ['free', 'Free']];
  const HEAT_DAYS = [7, 14, 30];
  const PREF_KEY = 'portal.whmap.prefs';
  const LABEL_TAG_SCALE = 0.9, LABEL_NAME_SCALE = 2.6;
  const MAX_LIST = 60;
  const DEFAULT_KM = 150;
  const COLORS = { gems: '#ea3a55', food: '#ecc35c', wood: '#bf8550', stone: '#96a3b6', gold: '#ffd23f' };
  const INK = '#0a1224', TEAL = '#67d4ff', GOLD = '#d9a94c', GOLD_HI = '#ffe3a1', TEXT = '#e6eefc';

  const arr = (v) => (Array.isArray(v) ? v : []);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const toMs = (v) => {
    if (v == null || v === '') return null;
    if (typeof v === 'number') return v < 1e11 ? v * 1000 : v;
    const t = Date.parse(v);
    return Number.isNaN(t) ? null : t;
  };
  const kName = (k) => `Kingdom ${fin(k)}`;
  const tilesToKm = (t) => (t * 6) / 10;
  const kmToTiles = (km) => (km * 10) / 6;
  const relTime = (ms, now) => {
    if (ms == null) return '-';
    const d = Math.round((now - ms) / 1000), a = Math.abs(d);
    const t = a < 90 ? `${a} s` : a < 5400 ? `${Math.round(a / 60)} min` : a < 129600 ? `${Math.round(a / 3600)} h` : `${Math.round(a / 86400)} d`;
    return d >= 0 ? `${t} ago` : `in ${t}`;
  };
  const clockOf = (ms) => {
    if (ms == null) return '-';
    try { return new Intl.DateTimeFormat('en-GB', { timeZone: tzId(), hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms)); } catch { return '-'; }
  };
  const fmtDur = (ms) => {
    const t = Math.max(0, Math.round(ms / 1000)), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
    return h ? `${h} h ${String(m).padStart(2, '0')} min` : m ? `${m} min ${String(s).padStart(2, '0')} s` : `${s} s`;
  };
  const tagHue = (tag) => { let h = 7; for (const ch of String(tag)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return (h * 47) % 360; };
  const tagColor = (tag, a = 1) => (tag ? `hsla(${tagHue(tag)}, 62%, 62%, ${a})` : `rgba(160,172,194,${a})`);
  const gemShown = (n, gem) => n.state === 'gone' || (n.state === 'free' ? gem.free !== false : n.occupant?.own ? gem.mine !== false : gem.others !== false);

  function loadPrefs() {
    const def = { layers: { zones: true, range: true, nodes: true, heat: false, coverage: false }, types: { gems: true, food: true, wood: true, stone: true, gold: true }, gone: false, cityFilter: 'mine', gem: { mine: true, others: true, free: true }, heatDays: 30, kingdom: null };
    try {
      const s = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
      return {
        layers: { ...def.layers, ...(s.layers || {}) }, types: { ...def.types, ...(s.types || {}) }, gone: !!s.gone,
        cityFilter: CITY_FILTERS.some(([id]) => id === s.cityFilter) ? s.cityFilter : 'mine', gem: { ...def.gem, ...(s.gem || {}) },
        heatDays: HEAT_DAYS.includes(s.heatDays) ? s.heatDays : 30, kingdom: Number.isInteger(s.kingdom) ? s.kingdom : null,
      };
    } catch { return def; }
  }
  const prefs = loadPrefs();
  const savePrefs = () => { try { localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); } catch { /* private mode */ } };

  // ------------------------------------------------------------------ data helpers
  async function fetchZonesBin(k) {
    try {
      const res = await fetch(`/wh/api/d/map/${enc(k)}/zones.bin`, { cache: 'no-store', credentials: 'same-origin' });
      if (!res.ok) return null;
      const buf = new Uint8Array(await res.arrayBuffer());
      return buf.length === SIZE * SIZE ? buf : null;
    } catch { return null; }
  }
  /** zones.bin (index y*1200+x) -> offscreen canvas, row 0 = top = Y 1199 (north up). */
  function zonesCanvas(bytes) {
    const cv = document.createElement('canvas');
    cv.width = SIZE; cv.height = SIZE;
    const g = cv.getContext('2d');
    const img = g.createImageData(SIZE, SIZE), px = img.data;
    const pal = new Uint8Array(256 * 4);
    for (let id = 1; id < 256; id++) {
      const h = (id * 47) % 360, s = 0.55, l = 0.55;
      const f = (n) => { const k = (n + h / 30) % 12; return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
      pal[id * 4] = f(0) * 255; pal[id * 4 + 1] = f(8) * 255; pal[id * 4 + 2] = f(4) * 255; pal[id * 4 + 3] = 44;
    }
    pal[0] = 255; pal[1] = 255; pal[2] = 255; pal[3] = 26;
    for (let y = 0; y < SIZE; y++) {
      const row = (SIZE - 1 - y) * SIZE;
      for (let x = 0; x < SIZE; x++) {
        const o = (row + x) * 4, p = (bytes[y * SIZE + x] & 255) * 4;
        px[o] = pal[p]; px[o + 1] = pal[p + 1]; px[o + 2] = pal[p + 2]; px[o + 3] = pal[p + 3];
      }
    }
    g.putImageData(img, 0, 0);
    return cv;
  }
  /** Kernel density of gem-history points on a 4-tile grid -> 300x300 canvas (gold -> red). */
  function heatCanvas(points) {
    const G = 300, cell = 4, sigma = 3, R = 8;
    const grid = new Float32Array(G * G);
    let max = 0;
    for (const p of points) {
      const gx = Math.floor(fin(p.x) / cell), gy = Math.floor(fin(p.y) / cell);
      for (let dy = -R; dy <= R; dy++) {
        const y = gy + dy; if (y < 0 || y >= G) continue;
        for (let dx = -R; dx <= R; dx++) {
          const x = gx + dx; if (x < 0 || x >= G) continue;
          const v = (grid[y * G + x] += Math.exp(-(dx * dx + dy * dy) / (2 * sigma * sigma)));
          if (v > max) max = v;
        }
      }
    }
    const cv = document.createElement('canvas');
    cv.width = G; cv.height = G;
    const g = cv.getContext('2d');
    const img = g.createImageData(G, G);
    for (let y = 0; y < G; y++) {
      for (let x = 0; x < G; x++) {
        const t = max ? Math.sqrt(grid[y * G + x] / max) : 0;
        const o = ((G - 1 - y) * G + x) * 4;
        if (t < 0.06) continue;
        img.data[o] = 217 + (240 - 217) * t; img.data[o + 1] = 169 - (169 - 70) * t; img.data[o + 2] = 76 + (95 - 76) * t;
        img.data[o + 3] = Math.min(235, 40 + t * 200);
      }
    }
    g.putImageData(img, 0, 0);
    return cv;
  }

  // ------------------------------------------------------------------ view
  const ui = {
    kingdom: prefs.kingdom, kingdoms: [], err: null, loading: true, cityKey: '', pin: null, hover: null, coord: null,
    variant: null, nodes: [], nodesAt: 0, offset: 0, statics: null, zones: null, zonesBytes: null, zonesFor: null, zonesTried: null,
    coverage: [], history: [], heat: null, heatFor: null, pcities: [], ownTags: [], fitted: null, updatedAt: 0, detail: new Map(),
  };
  const view = { cx: 600, cy: 600, scale: 0.6 };
  let alive = true, seq = 0, size = { W: 800, H: 600, dpr: 1 }, hits = [], pollCount = 0, raf = 0;

  root.innerHTML = `<div class="whm-controls panel glass" id="whm-controls"></div>
    <div id="whm-banner"></div>
    <div class="whm-layout">
      <div class="whm-stage panel glass">
        <div class="whm-wrap" id="whm-wrap">
          <canvas id="whm-canvas" tabindex="0" role="application"
            aria-label="Kingdom map. Drag or arrow keys pan, wheel / pinch / plus and minus zoom, zero fits the cities, G and Shift+G step through free gems, Escape clears the selection."></canvas>
          <div class="whm-zoom" role="group" aria-label="Zoom">
            <button type="button" class="ghost sm" data-zoom="in" aria-label="Zoom in">+</button>
            <button type="button" class="ghost sm" data-zoom="out" aria-label="Zoom out">&minus;</button>
            <button type="button" class="ghost sm" data-zoom="fit" aria-label="Fit to cities" title="Fit to cities">Fit</button>
          </div>
          <div class="whm-tip" id="whm-tip" role="status" aria-live="polite" hidden></div>
        </div>
        <div class="whm-coord muted" id="whm-coord" aria-live="off">Tap or hover the map for coordinates and zone.</div>
      </div>
      <aside class="whm-side panel glass" id="whm-side" aria-label="Map summary"></aside>
    </div>`;
  const $ = (s) => root.querySelector(s);
  const controlsEl = $('#whm-controls'), bannerEl = $('#whm-banner'), sideEl = $('#whm-side'), wrap = $('#whm-wrap'), canvas = $('#whm-canvas'), tipEl = $('#whm-tip'), coordEl = $('#whm-coord');
  const g = canvas.getContext('2d');

  /** innerHTML that keeps keyboard focus on the control with the same data-fid. */
  function setHtml(el, html) {
    const fid = document.activeElement && el.contains(document.activeElement) ? document.activeElement.dataset?.fid : null;
    el.innerHTML = html;
    if (fid) { const n = [...el.querySelectorAll('[data-fid]')].find((x) => x.dataset.fid === fid); if (n) n.focus({ preventScroll: true }); }
  }

  const srvNow = () => Date.now() + ui.offset;
  const kInfo = () => ui.kingdoms.find((k) => k.kingdom === ui.kingdom) || null;
  const cities = () => arr(kInfo()?.cities);
  const curCity = () => cities().find((c) => c.governor === ui.cityKey) || cities()[0] || null;
  const nodeAge = (n) => (n.ageSec || 0) + (Date.now() - ui.nodesAt) / 1000;
  const freeGems = () => ui.nodes.filter((n) => n.type === 'gems' && n.state === 'free');

  // ---------------------------------------------------------------- transforms
  const sx = (x) => (x - view.cx) * view.scale + size.W / 2;
  const sy = (y) => size.H / 2 - (y - view.cy) * view.scale;
  const minScale = () => Math.min(size.W, size.H) / (SIZE * 1.1);
  const wx = (px) => (px - size.W / 2) / view.scale + view.cx;
  const wy = (py) => view.cy - (py - size.H / 2) / view.scale;
  function setView(cx, cy, scale) {
    view.scale = clamp(scale, minScale() * 0.9, 40);
    view.cx = clamp(cx, -100, SIZE + 100); view.cy = clamp(cy, -100, SIZE + 100);
    redraw();
  }
  function fit() {
    const cs = cities();
    if (!cs.length) { setView(SIZE / 2, SIZE / 2, minScale()); return; }
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    cs.forEach((c) => { x0 = Math.min(x0, c.x); x1 = Math.max(x1, c.x); y0 = Math.min(y0, c.y); y1 = Math.max(y1, c.y); });
    const pad = 70;
    setView((x0 + x1) / 2, (y0 + y1) / 2, Math.min(Math.min(size.W / (x1 - x0 + 2 * pad), size.H / (y1 - y0 + 2 * pad)), 6));
  }
  function zoomAt(f, mx = size.W / 2, my = size.H / 2) {
    const ax = wx(mx), ay = wy(my);
    const s2 = clamp(view.scale * f, minScale() * 0.9, 40);
    view.scale = s2;
    view.cx = clamp(ax - (mx - size.W / 2) / s2, -100, SIZE + 100);
    view.cy = clamp(ay + (my - size.H / 2) / s2, -100, SIZE + 100);
    redraw();
  }
  const centreOn = (x, y, minZoom = 7) => setView(x, y, Math.max(view.scale, minZoom));
  const zoneAt = (x, y) => {
    const b = ui.zonesBytes, ix = Math.floor(x), iy = Math.floor(y);
    return b && ix >= 0 && iy >= 0 && ix < SIZE && iy < SIZE ? b[iy * SIZE + ix] & 255 : null;
  };

  // ---------------------------------------------------------------- drawing
  function redraw() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; draw(); }); }
  const nodeR = (n) => (n.type === 'gems' ? clamp(4 + view.scale * 1.1, 5, 11) : clamp(2 + view.scale * 0.7, 2.5, 7));

  function otherCities() {
    const mine = new Set(ui.ownTags);
    return ui.pcities.filter((c) => !c.own && (prefs.cityFilter === 'all' || (c.allianceTag && mine.has(c.allianceTag))));
  }
  function drawOtherCities() {
    const { W, H } = size, s = view.scale;
    const R = clamp(2 + s * 0.8, 2.5, 5.5), tag = s >= LABEL_TAG_SCALE, name = s >= LABEL_NAME_SCALE;
    g.font = '500 11px "Segoe UI", system-ui, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
    const vis = [];
    for (const c of otherCities()) {
      const px = sx(c.x), py = sy(c.y);
      if (px < -30 || py < -30 || px > W + 30 || py > H + 30) continue;
      g.globalAlpha = 0.8; g.fillStyle = tagColor(c.allianceTag, 0.9);
      g.beginPath(); g.arc(px, py, R, 0, 6.2832); g.fill();
      g.strokeStyle = 'rgba(11,18,38,0.85)'; g.lineWidth = 1; g.stroke();
      g.globalAlpha = 1;
      hits.push({ kind: 'pcity', obj: c, x: px, y: py, r: Math.max(R, 5) + 2 });
      vis.push([c, px, py]);
    }
    if (!tag || vis.length > 900) return;
    for (const [c, px, py] of vis) {
      const txt = name && c.name ? (c.allianceTag ? `[${c.allianceTag}] ${c.name}` : c.name) : (c.allianceTag ? `[${c.allianceTag}]` : '');
      if (!txt) continue;
      g.lineWidth = 3; g.strokeStyle = INK; g.strokeText(txt, px + R + 3, py);
      g.fillStyle = tagColor(c.allianceTag, 0.95); g.fillText(txt, px + R + 3, py);
    }
  }

  function draw() {
    if (!alive) return;
    const { W, H, dpr } = size, s = view.scale;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    g.fillStyle = INK; g.fillRect(0, 0, W, H);
    const x0 = sx(0), y0 = sy(SIZE), side = SIZE * s;
    g.fillStyle = 'rgba(255,255,255,0.025)'; g.fillRect(x0, y0, side, side);
    hits = [];

    if (prefs.layers.zones && ui.zones) { g.imageSmoothingEnabled = false; g.drawImage(ui.zones, x0, y0, side, side); }
    g.strokeStyle = 'rgba(255,255,255,0.05)'; g.lineWidth = 1; g.beginPath();
    for (let t = 0; t <= SIZE; t += 100) { g.moveTo(sx(t), y0); g.lineTo(sx(t), y0 + side); g.moveTo(x0, sy(t)); g.lineTo(x0 + side, sy(t)); }
    g.stroke();
    g.strokeStyle = 'rgba(255,255,255,0.18)'; g.strokeRect(x0, y0, side, side);

    if (prefs.layers.heat && ui.heat) { g.imageSmoothingEnabled = true; g.globalAlpha = 0.85; g.drawImage(ui.heat, x0, y0, side, side); g.globalAlpha = 1; }

    if (prefs.layers.coverage) {
      for (const [cx, cy, age] of ui.coverage) {
        const px = sx(cx * 6), py = sy(cy * 6 + 6), w = 6 * s;
        if (px > W || py > H || px + w < 0 || py + w < 0) continue;
        g.fillStyle = TEAL; g.globalAlpha = clamp(0.5 * (1 - age / 3600), 0.06, 0.5);
        g.fillRect(px, py, w + 0.5, w + 0.5);
      }
      g.globalAlpha = 1;
    }

    if (prefs.layers.zones && ui.statics) {
      g.textAlign = 'center'; g.textBaseline = 'middle';
      if (s > 0.35) {
        g.font = `700 ${clamp(10 + s * 3, 11, 20)}px "Segoe UI", system-ui, sans-serif`; g.fillStyle = 'rgba(230,238,252,0.45)';
        arr(ui.statics.zones).forEach((z) => g.fillText(String(z.id), sx(z.cx), sy(z.cy)));
      }
      if (s > 0.3) {
        g.font = '600 10px "Segoe UI", system-ui, sans-serif';
        arr(ui.statics.passes).forEach((p) => {
          const px = sx(p.x), py = sy(p.y);
          g.fillStyle = 'rgba(217,169,76,0.85)'; g.beginPath(); g.moveTo(px, py - 5); g.lineTo(px + 5, py); g.lineTo(px, py + 5); g.lineTo(px - 5, py); g.closePath(); g.fill();
          g.fillStyle = INK; g.fillText(String(p.level), px, py + 0.5);
        });
        arr(ui.statics.holySites).forEach((h) => {
          const px = sx(h.x), py = sy(h.y);
          g.strokeStyle = 'rgba(217,169,76,0.7)'; g.strokeRect(px - 4, py - 4, 8, 8);
          if (s > 1) { g.fillStyle = 'rgba(230,238,252,0.55)'; g.fillText(String(h.label || ''), px, py - 11); }
        });
      }
    }

    if (prefs.layers.range) {
      for (const c of cities()) {
        g.beginPath(); g.arc(sx(c.x), sy(c.y), kmToTiles(DEFAULT_KM) * s, 0, 6.2832);
        g.fillStyle = 'rgba(217,169,76,0.05)'; g.fill();
        g.strokeStyle = 'rgba(217,169,76,0.55)'; g.lineWidth = 1.2; g.setLineDash([7, 5]); g.stroke(); g.setLineDash([]);
      }
    }

    if (prefs.layers.nodes) {
      const list = ui.nodes.filter((n) => prefs.types[n.type] !== false && (n.state !== 'gone' || prefs.gone) && (n.type !== 'gems' || gemShown(n, prefs.gem)));
      list.sort((a, b) => (a.type === 'gems') - (b.type === 'gems'));
      for (const n of list) {
        const px = sx(n.x), py = sy(n.y);
        if (px < -20 || py < -20 || px > W + 20 || py > H + 20) continue;
        const R = nodeR(n), c = COLORS[n.type] || '#fff', gem = n.type === 'gems';
        g.globalAlpha = n.state === 'gone' ? 0.3 : clamp(1 - (nodeAge(n) / (72 * 3600)) * 0.65, 0.35, 1);
        if (gem) {
          if (n.state === 'free') { g.shadowColor = c; g.shadowBlur = 12; }
          g.beginPath(); g.moveTo(px, py - R); g.lineTo(px + R * 0.85, py); g.lineTo(px, py + R); g.lineTo(px - R * 0.85, py); g.closePath();
          g.fillStyle = n.state === 'free' ? c : 'rgba(234,58,85,0.18)'; g.fill();
          g.strokeStyle = n.state === 'free' ? '#fff' : c; g.lineWidth = n.state === 'free' ? 1.4 : 2; g.stroke();
          g.shadowBlur = 0;
        } else if (n.state === 'free') {
          g.fillStyle = c; g.beginPath(); g.arc(px, py, R, 0, 6.2832); g.fill();
        } else if (n.state === 'occupied') {
          g.strokeStyle = c; g.lineWidth = 2; g.beginPath(); g.arc(px, py, R, 0, 6.2832); g.stroke();
        } else {
          g.strokeStyle = c; g.lineWidth = 1; g.beginPath(); g.moveTo(px - R, py - R); g.lineTo(px + R, py + R); g.moveTo(px + R, py - R); g.lineTo(px - R, py + R); g.stroke();
        }
        if (n.occupant?.own) { g.globalAlpha = 1; g.strokeStyle = TEAL; g.lineWidth = 2; g.beginPath(); g.arc(px, py, R + 3.5, 0, 6.2832); g.stroke(); }
        g.globalAlpha = 1;
        hits.push({ kind: 'node', obj: n, x: px, y: py, r: Math.max(R, 6) + 3 });
      }
    }

    if (prefs.cityFilter === 'alliance' || prefs.cityFilter === 'all') drawOtherCities();

    if (prefs.cityFilter !== 'none') {
      g.font = '600 12px "Segoe UI", system-ui, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
      for (const c of cities()) {
        const px = sx(c.x), py = sy(c.y), sel = c.governor === curCity()?.governor;
        g.fillStyle = GOLD_HI; g.strokeStyle = sel ? TEAL : INK; g.lineWidth = 2;
        g.beginPath(); g.rect(px - 5, py - 5, 10, 10); g.fill(); g.stroke();
        g.lineWidth = 3; g.strokeStyle = INK; g.strokeText(c.governor, px + 9, py);
        g.fillStyle = TEXT; g.fillText(c.governor, px + 9, py);
        hits.push({ kind: 'city', obj: c, x: px, y: py, r: 12 });
      }
    }

    const t = tipTarget();
    if (t) {
      g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.beginPath(); g.arc(sx(t.obj.x), sy(t.obj.y), (t.kind === 'node' ? nodeR(t.obj) : 8) + 7, 0, 6.2832); g.stroke();
    }
    updateTip();
  }

  // ---------------------------------------------------------------- tooltip / details
  const sameObj = (a, b) => a && b && a.kind === b.kind && (a.kind === 'city' ? a.obj.governor === b.obj.governor : a.obj.id === b.obj.id);
  function resolve(t) {
    if (!t) return null;
    if (t.kind === 'node') { const n = ui.nodes.find((x) => x.id === t.obj.id); return n ? { kind: 'node', obj: n } : null; }
    if (t.kind === 'pcity') { const pc = ui.pcities.find((x) => x.id === t.obj.id); return pc ? { kind: 'pcity', obj: pc } : null; }
    const c = cities().find((x) => x.governor === t.obj.governor);
    return c ? { kind: 'city', obj: c } : null;
  }
  const tipTarget = () => resolve(ui.hover) || resolve(ui.pin);
  const pinned = () => !!resolve(ui.pin) && (!resolve(ui.hover) || sameObj(ui.hover, ui.pin));
  function tipHtml(t) {
    const now = srvNow();
    const close = pinned() ? '<button type="button" class="ghost sm whm-tipx" data-tipclose aria-label="Close details">&times;</button>' : '';
    if (t.kind === 'pcity') {
      const c = t.obj;
      return `${close}<b>${esc(c.name || 'Unknown player')}</b>${c.allianceTag ? ` <span class="whm-chip" style="color:${tagColor(c.allianceTag)}">[${esc(c.allianceTag)}]</span>` : ''}
        ${c.allianceName ? `<div class="muted">${esc(c.allianceName)}</div>` : ''}
        <div>${c.cityLevel ? `City level ${esc(c.cityLevel)}` : 'City level unknown'}${c.power != null ? ` &middot; power ${esc(Math.round(fin(c.power)).toLocaleString('en-US'))}` : ''}</div>
        <div class="muted">${esc(Math.round(fin(c.x)))}, ${esc(Math.round(fin(c.y)))} &middot; seen ${esc(relTime(toMs(c.lastSeen), now))}</div>`;
    }
    if (t.kind === 'city') {
      const c = t.obj;
      return `${close}<b>${esc(c.governor)}</b><div class="muted">City &middot; account ${esc(c.account || '?')}</div>
        <div>Position ${esc(Math.round(fin(c.x)))}, ${esc(Math.round(fin(c.y)))}${c.zone != null ? ` &middot; zone ${esc(c.zone)}` : ''}</div>`;
    }
    const n = { ...t.obj, ...(ui.detail.get(t.obj.id) || {}) }, o = n.occupant;
    const stateTxt = n.state === 'free' ? 'free' : n.state === 'occupied' ? 'occupied' : 'gone';
    const gem = n.type === 'gems', total = n.total ?? null;
    const startMs = toMs(n.gatherStart), emptyMs = toMs(n.emptyAt);
    const left = n.state === 'occupied' && n.remaining != null ? clamp(n.remaining, 0, total ?? n.remaining)
      : n.state === 'occupied' && n.amount != null && startMs != null && n.rate != null ? clamp(n.amount - ((now - startMs) / 1000) * n.rate, 0, total ?? n.amount) : null;
    const unit = gem ? 'gems' : 'resources';
    const amountLine = gem && n.state === 'free' ? `<div>Total ${esc(Math.round(fin(total ?? n.amount)))} gems</div>`
      : left != null ? `<div>Remaining <b class="tnum">${esc(Math.round(left))} / ${esc(Math.round(fin(total ?? n.amount)))}</b> ${unit}</div>`
        : n.amount == null ? '' : `<div>Amount ${esc(Math.round(fin(n.amount)))} / ${esc(Math.round(fin(total)))}</div>`;
    const emptyLine = gem && n.state === 'occupied' && emptyMs != null
      ? (emptyMs > now ? `<div>Cleared in <b class="tnum">${esc(fmtDur(emptyMs - now))}</b> <span class="muted">(~${esc(clockOf(emptyMs))})</span></div>`
        : `<div>Should be cleared <span class="muted">(~${esc(clockOf(emptyMs))}, waiting for the next view)</span></div>`)
      : n.emptyAt ? `<div>Empty ${esc(relTime(emptyMs, now))} <span class="muted">(${esc(clockOf(emptyMs))})</span></div>` : '';
    return `${close}<b>${esc(TYPE_LABEL[n.type] || n.type)} &middot; level ${esc(n.level)}</b>
      <div>State: <span class="whm-st ${esc(n.state)}">${esc(stateTxt)}</span>${n.state === 'gone' && n.goneAt ? ` ${esc(relTime(toMs(n.goneAt), now))}` : ''}${n.contested ? ' <span class="whm-chip">contested</span>' : ''}</div>
      ${amountLine}
      ${o ? `<div>Occupant: ${esc(o.name || '?')}${o.own ? ' <span class="whm-chip live">ours</span>' : ''}${o.cityLevel ? ` <span class="muted">city ${esc(o.cityLevel)}</span>` : ''}</div>` : ''}
      ${arr(n.incoming).filter((i) => !i.own).map((i) => { const etaMs = toMs(i.eta); return `<div>${esc(i.name || 'Another player')}${i.allianceTag ? ` [${esc(i.allianceTag)}]` : ''} is marching here${etaMs == null ? '' : etaMs > now ? `, ETA <b class="tnum">${esc(fmtDur(etaMs - now))}</b>` : ' (due now)'}</div>`; }).join('')}
      ${emptyLine}
      ${n.territory?.tag ? `<div>Territory [${esc(n.territory.tag)}] ${esc(n.territory.name || '')}</div>` : ''}
      <div class="muted">${esc(Math.round(fin(n.x)))}, ${esc(Math.round(fin(n.y)))}${n.zone != null ? ` &middot; zone ${esc(n.zone)}` : ''} &middot; seen ${esc(relTime(toMs(n.lastSeen), now))}</div>`;
  }
  function updateTip() {
    const t = tipTarget();
    if (!t) { if (!tipEl.hidden) { tipEl.hidden = true; tipEl._h = ''; } return; }
    const html = tipHtml(t);
    if (tipEl._h !== html) { tipEl.innerHTML = html; tipEl._h = html; }
    tipEl.hidden = false;
    tipEl.classList.toggle('pinned', pinned());
    const px = sx(t.obj.x), py = sy(t.obj.y), w = tipEl.offsetWidth, h = tipEl.offsetHeight;
    const left = px + 16 + w > size.W ? px - 16 - w : px + 16;
    tipEl.style.left = `${Math.max(4, Math.min(left, size.W - w - 4))}px`;
    tipEl.style.top = `${clamp(py - h / 2, 4, Math.max(4, size.H - h - 4))}px`;
  }
  /** Fetches the single-node detail (remaining, leaves-at, incoming) once per pin; failures are silent (the list data is enough). */
  async function loadDetail(n) {
    const k = ui.kingdom;
    try {
      const d = await get(`map/${enc(k)}/nodes/${enc(n.id)}`);
      if (!alive || ui.kingdom !== k || !d) return;
      ui.detail.set(n.id, d);
      if (ui.pin?.obj?.id === n.id) redraw();
    } catch { /* keep the list data */ }
  }
  function pinTo(h) {
    ui.pin = h;
    if (h?.kind === 'node') loadDetail(h.obj);
  }

  // ---------------------------------------------------------------- canvas input (mouse + touch: drag, pinch)
  function hitAt(mx, my) {
    let best = null, bd = Infinity;
    for (let i = hits.length - 1; i >= 0; i--) {
      const h = hits[i], d = Math.hypot(h.x - mx, h.y - my);
      if (d <= h.r && d < bd) { best = h; bd = d; }
    }
    return best ? { kind: best.kind, obj: best.obj } : null;
  }
  const ptrs = new Map();
  let drag = null, pinch = null;
  const rect = () => canvas.getBoundingClientRect();
  function showCoord(mx, my) {
    const x = wx(mx), y = wy(my);
    if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) { coordEl.textContent = 'Outside the kingdom.'; return; }
    const z = zoneAt(x, y);
    coordEl.textContent = `X ${Math.floor(x)}  Y ${Math.floor(y)}${z == null ? '' : z === 0 ? '  · ridge / no zone' : `  · zone ${z}`}`;
  }
  canvas.addEventListener('pointerdown', (e) => {
    canvas.focus({ preventScroll: true });
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { canvas.setPointerCapture(e.pointerId); } catch { /* gone */ }
    if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1 };
      drag = null;
    } else if (ptrs.size === 1) {
      drag = { x: e.clientX, y: e.clientY, cx: view.cx, cy: view.cy, moved: false, touch: e.pointerType !== 'mouse' };
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    const rc = rect(), mx = e.clientX - rc.left, my = e.clientY - rc.top;
    if (ptrs.has(e.pointerId)) ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && ptrs.size >= 2) {
      const [a, b] = [...ptrs.values()], d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      zoomAt(d / pinch.d, (a.x + b.x) / 2 - rc.left, (a.y + b.y) / 2 - rc.top);
      pinch.d = d; ui.hover = null;
      return;
    }
    if (drag) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) > (drag.touch ? 8 : 3)) drag.moved = true;
      if (drag.moved) { view.cx = clamp(drag.cx - dx / view.scale, -100, SIZE + 100); view.cy = clamp(drag.cy + dy / view.scale, -100, SIZE + 100); ui.hover = null; redraw(); }
      return;
    }
    if (e.pointerType !== 'mouse') return;
    showCoord(mx, my);
    const h = hitAt(mx, my);
    if (!sameObj(h, ui.hover)) { ui.hover = h; canvas.style.cursor = h ? 'pointer' : 'grab'; redraw(); }
  });
  function endPtr(e, up) {
    const wasClick = up && drag && !drag.moved && ptrs.size === 1 && !pinch;
    ptrs.delete(e.pointerId);
    if (ptrs.size < 2) pinch = null;
    if (ptrs.size === 0) drag = null;
    else if (ptrs.size === 1) { const [p] = [...ptrs.values()]; drag = { x: p.x, y: p.y, cx: view.cx, cy: view.cy, moved: true, touch: true }; }
    if (!wasClick) return;
    const rc = rect(), mx = e.clientX - rc.left, my = e.clientY - rc.top;
    const h = hitAt(mx, my);
    pinTo(h);
    if (h?.kind === 'city') { ui.cityKey = h.obj.governor; renderSide(); }
    showCoord(mx, my);
    redraw();
  }
  canvas.addEventListener('pointerup', (e) => endPtr(e, true));
  canvas.addEventListener('pointercancel', (e) => endPtr(e, false));
  canvas.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse' && ui.hover && !drag) { ui.hover = null; redraw(); } });
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); const rc = rect(); zoomAt(Math.exp(-e.deltaY * 0.0016), e.clientX - rc.left, e.clientY - rc.top); }, { passive: false });
  canvas.addEventListener('dblclick', (e) => { const rc = rect(); zoomAt(1.8, e.clientX - rc.left, e.clientY - rc.top); });
  function stepGem(dir) {
    const list = sortedGems();
    if (!list.length) return;
    const i = list.findIndex((n) => ui.pin?.kind === 'node' && ui.pin.obj.id === n.id);
    const n = list[(i + dir + list.length) % list.length];
    pinTo({ kind: 'node', obj: n });
    centreOn(n.x, n.y, 5);
  }
  canvas.addEventListener('keydown', (e) => {
    const step = 90 / view.scale;
    switch (e.key) {
      case 'ArrowLeft': setView(view.cx - step, view.cy, view.scale); break;
      case 'ArrowRight': setView(view.cx + step, view.cy, view.scale); break;
      case 'ArrowUp': setView(view.cx, view.cy + step, view.scale); break;
      case 'ArrowDown': setView(view.cx, view.cy - step, view.scale); break;
      case '+': case '=': zoomAt(1.4); break;
      case '-': case '_': zoomAt(1 / 1.4); break;
      case '0': fit(); break;
      case 'g': stepGem(1); break;
      case 'G': stepGem(-1); break;
      case 'Escape': ui.pin = null; ui.hover = null; redraw(); break;
      default: return;
    }
    e.preventDefault();
  });

  // ---------------------------------------------------------------- panels
  function sortedGems() {
    const c = curCity() || { x: SIZE / 2, y: SIZE / 2 };
    return freeGems().map((n) => ({ ...n, _d: Math.hypot(n.x - c.x, n.y - c.y) })).sort((a, b) => a._d - b._d);
  }
  const dot = (t) => `<span class="whm-dot ${esc(t)}" aria-hidden="true"></span>`;
  const seg = (label, attr, items, on) => `<div class="whm-ctl"><span class="whm-lbl">${esc(label)}</span><div class="whm-seg" role="group" aria-label="${esc(label)}">${items.map(([id, text, pre]) => `<button type="button" data-${attr}="${esc(id)}" data-fid="${attr}:${esc(id)}" aria-pressed="${on(id)}">${pre || ''}${esc(text)}</button>`).join('')}</div></div>`;

  function renderControls() {
    const k = kInfo();
    const chip = (cls, t, tip = '') => `<span class="whm-chip ${cls}"${tip ? ` title="${esc(tip)}"` : ''}>${esc(t)}</span>`;
    setHtml(controlsEl, `<div class="whm-row">
      <div class="whm-ctl"><label class="whm-lbl" for="whm-k">Kingdom</label>
        <select id="whm-k" data-fid="whm-k" aria-label="Kingdom">${ui.kingdoms.map((x) => `<option value="${esc(x.kingdom)}" ${x.kingdom === ui.kingdom ? 'selected' : ''}>${esc(kName(x.kingdom))}${x.freeGems ? ` · ${esc(x.freeGems)} free gems` : ''}</option>`).join('') || '<option>No data yet</option>'}</select>
        ${k ? (k.variant ? chip('good', `Map ${k.variant}`, 'Map variant recognised from villages and caves') : chip('warn', 'Variant unknown')) : ''}</div>
      ${seg('Layers', 'layer', LAYERS, (id) => !!prefs.layers[id])}
      ${prefs.layers.heat ? seg('Heatmap', 'heatdays', HEAT_DAYS.map((d) => [d, `${d} d`]), (id) => prefs.heatDays === +id) : ''}
      ${seg('Cities', 'cityfilter', CITY_FILTERS, (id) => prefs.cityFilter === id)}
      ${prefs.cityFilter === 'alliance' ? (ui.ownTags.length ? chip('good', `Alliance ${ui.ownTags.map((t) => `[${t}]`).join(' ')} · ${otherCities().length} cities`, 'Cities whose alliance tag equals one of our governors in this kingdom') : chip('warn', 'No alliance known for our governors here')) : prefs.cityFilter === 'all' ? chip('', `${otherCities().length} other cities seen`, 'Other players cities seen in the last 14 days') : ''}
      ${seg('Gems', 'gemf', GEM_FILTERS, (id) => prefs.gem[id] !== false)}
      <div class="whm-ctl"><span class="whm-lbl">Nodes</span><div class="whm-seg" role="group" aria-label="Node types">${TYPES.map((t) => `<button type="button" data-type="${t}" data-fid="type:${t}" aria-pressed="${prefs.types[t] !== false}">${dot(t)}${esc(TYPE_LABEL[t])}</button>`).join('')}<button type="button" data-gone data-fid="type:gone" aria-pressed="${prefs.gone}" title="Also show nodes that have disappeared">Gone</button></div></div>
    </div>`);
  }

  function renderBanner() {
    let html = '';
    if (ui.err) html = `<div class="whm-note err" role="alert">${esc(ui.err)}</div>`;
    else if (!ui.loading && !ui.kingdoms.length) html = '<div class="whm-note">No map data yet. The map fills while a character is logged in to the game with network capture running on your bot server.</div>';
    else if (kInfo() && !kInfo().variant && !ui.variant) html = `<div class="whm-note">Zones appear once the kingdom's map is recognised - it needs a few villages/caves in view.${arr(kInfo().variantEvidence).length ? ` Evidence so far: ${arr(kInfo().variantEvidence).map((v) => `${esc(v.variant)} (${esc(v.matches)})`).join(', ')}.` : ''}</div>`;
    setHtml(bannerEl, html);
  }

  function renderSide() {
    const k = kInfo(), now = srvNow(), gems = sortedGems();
    const seen24 = ui.history.filter((p) => (toMs(p.lastSeen) ?? 0) >= now - 86400000 || (toMs(p.firstSeen) ?? 0) >= now - 86400000).length;
    const cs = cities(), city = curCity(), list = gems.slice(0, MAX_LIST);
    const sc = sideEl.querySelector('.whm-gems')?.scrollTop || 0;
    setHtml(sideEl, `
      <div class="whm-sidehead"><h2 id="whm-h">${esc(k ? kName(k.kingdom) : 'Map')}</h2><span class="muted small" title="Last poll">${ui.updatedAt ? `updated ${esc(clockOf(ui.updatedAt))}` : ''}</span></div>
      <dl class="whm-stats">
        <div><dt>Free gems now</dt><dd class="tnum" id="whm-freegems">${gems.length}</dd></div>
        <div><dt>Gems seen 24 h</dt><dd class="tnum">${ui.history.length ? fin(seen24) : (k?.gems != null ? fin(k.gems) : '-')}</dd></div>
        <div><dt>Nodes tracked</dt><dd class="tnum" id="whm-nodecount">${fin(ui.nodes.length || k?.nodes)}</dd></div>
      </dl>
      <p class="muted small whm-p">Last seen in this kingdom: ${esc(k?.lastSeen ? relTime(toMs(k.lastSeen), now) : '-')}. Gather range drawn at ${DEFAULT_KM} km.</p>
      ${cs.length ? `<div class="whm-field"><label class="whm-lbl" for="whm-city">Distance measured from</label>
        <select id="whm-city" data-fid="whm-city">${cs.map((c) => `<option value="${esc(c.governor)}" ${c.governor === city?.governor ? 'selected' : ''}>${esc(c.governor)}</option>`).join('')}</select></div>` : ''}
      <h3>Free gems${gems.length > MAX_LIST ? ` (nearest ${MAX_LIST} of ${gems.length})` : ''}</h3>
      <ul class="whm-gems" aria-label="Free gems, nearest first">${list.map((n) => `<li><button type="button" class="whm-gem" data-gem="${esc(n.id)}" data-fid="gem:${esc(n.id)}">
        ${dot('gems')}<span class="grow"><b>L${esc(n.level)}</b> <span class="tnum">${esc(Math.round(n.x))}, ${esc(Math.round(n.y))}</span>${n.zone != null ? ` <span class="muted">z${esc(n.zone)}</span>` : ''}</span>
        <span class="muted tnum" title="${esc(Math.round(n._d))} tiles">${esc(Math.round(tilesToKm(n._d)))} km</span></button></li>`).join('') || '<li class="muted whm-p">No free gems known right now.</li>'}</ul>`);
    const ul = sideEl.querySelector('.whm-gems');
    if (ul) ul.scrollTop = sc;
  }
  const renderAll = () => { renderControls(); renderBanner(); renderSide(); redraw(); };

  // ---------------------------------------------------------------- loading
  async function loadKingdoms() {
    const d = await get('map/kingdoms');
    ui.kingdoms = arr(d?.kingdoms);
    if (ui.kingdom == null || !ui.kingdoms.some((k) => k.kingdom === ui.kingdom)) {
      const mine = ui.kingdoms.find((k) => arr(k.cities).length);
      ui.kingdom = ui.kingdoms.length ? (mine || [...ui.kingdoms].sort((a, b) => (b.freeGems || 0) - (a.freeGems || 0))[0]).kingdom : null;
    }
    if (!cities().some((c) => c.governor === ui.cityKey)) ui.cityKey = cities()[0]?.governor || '';
  }
  async function loadStatic(k) {
    const [st, bytes] = await Promise.all([get(`map/${enc(k)}/static`).catch(() => null), fetchZonesBin(k)]);
    if (!alive || ui.kingdom !== k) return;
    ui.statics = st; ui.zonesBytes = bytes; ui.zones = bytes ? zonesCanvas(bytes) : null; ui.zonesFor = k;
  }

  async function poll(initial = false) {
    const my = ++seq;
    try {
      await loadKingdoms();
      if (!alive || my !== seq) return;
      const k = ui.kingdom;
      if (k == null) { ui.loading = false; ui.err = null; renderAll(); return; }
      const tasks = [get(`map/${enc(k)}/nodes`, { types: TYPES.join(','), includeGone: prefs.gone, sinceHours: 72 })];
      tasks.push(prefs.layers.coverage ? get(`map/${enc(k)}/coverage`, { sinceMin: 60 }).catch(() => null) : Promise.resolve(undefined));
      const doHist = initial || ui.heatFor !== prefs.heatDays || pollCount % 6 === 0;
      tasks.push(doHist ? get(`map/${enc(k)}/gem-history`, { days: prefs.heatDays }).catch(() => null) : Promise.resolve(undefined));
      tasks.push(prefs.cityFilter === 'alliance' || prefs.cityFilter === 'all' ? get(`map/${enc(k)}/cities`, { sinceDays: 14 }).catch(() => null) : Promise.resolve(undefined));
      const [nodes, cov, hist, pcs] = await Promise.all(tasks);
      if (!alive || my !== seq || ui.kingdom !== k) return;
      ui.nodes = arr(nodes?.nodes);
      ui.variant = nodes?.variant ?? kInfo()?.variant ?? null;
      ui.nodesAt = Date.now();
      const sn = toMs(nodes?.now);
      ui.offset = sn ? sn - Date.now() : 0;
      if (cov !== undefined) ui.coverage = arr(cov?.cells).map((c) => (Math.max(c[0], c[1]) > 200 ? [Math.floor(c[0] / 6), Math.floor(c[1] / 6), c[2]] : c));
      if (hist) { ui.history = arr(hist.points); ui.heat = ui.history.length ? heatCanvas(ui.history) : null; ui.heatFor = prefs.heatDays; }
      if (pcs) { ui.pcities = arr(pcs.cities); ui.ownTags = arr(pcs.ownAllianceTags); }
      if (ui.zonesFor !== k || (!ui.zones && ui.variant && ui.zonesTried !== ui.variant)) { ui.zonesTried = ui.variant; await loadStatic(k); }
      if (!alive || my !== seq) return;
      pollCount++;
      ui.updatedAt = Date.now(); ui.err = null; ui.loading = false;
      if (ui.fitted !== k) { ui.fitted = k; resize(); fit(); }
      renderAll();
    } catch (e) {
      if (!alive || my !== seq) return;
      ui.err = e.status === 404 ? 'No bot server of yours has map data here yet.' : `Could not load the map: ${e.message}`;
      ui.loading = false; renderAll();
    }
  }
  function switchKingdom(k) {
    ui.kingdom = k; prefs.kingdom = k; savePrefs();
    Object.assign(ui, { nodes: [], coverage: [], history: [], heat: null, heatFor: null, pcities: [], ownTags: [], statics: null, zones: null, zonesBytes: null, zonesFor: null, zonesTried: null, pin: null, hover: null, fitted: null });
    ui.detail.clear(); ui.cityKey = cities()[0]?.governor || ''; pollCount = 0;
    renderAll(); poll(true);
  }

  // ---------------------------------------------------------------- events
  root.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    if ('tipclose' in d) { ui.pin = null; redraw(); return; }
    if (d.layer) { prefs.layers[d.layer] = !prefs.layers[d.layer]; savePrefs(); renderControls(); redraw(); if (['coverage', 'heat'].includes(d.layer) && prefs.layers[d.layer]) poll(); return; }
    if (d.heatdays) { prefs.heatDays = +d.heatdays; savePrefs(); renderControls(); poll(); return; }
    if (d.cityfilter) { prefs.cityFilter = d.cityfilter; savePrefs(); renderControls(); redraw(); if (d.cityfilter === 'alliance' || d.cityfilter === 'all') poll(); return; }
    if (d.gemf) { prefs.gem[d.gemf] = prefs.gem[d.gemf] === false; savePrefs(); renderControls(); redraw(); return; }
    if (d.type) { prefs.types[d.type] = prefs.types[d.type] === false; savePrefs(); renderControls(); redraw(); return; }
    if ('gone' in d) { prefs.gone = !prefs.gone; savePrefs(); renderControls(); poll(); return; }
    if (d.zoom) { if (d.zoom === 'fit') fit(); else zoomAt(d.zoom === 'in' ? 1.5 : 1 / 1.5); return; }
    if (d.gem) {
      const n = ui.nodes.find((x) => String(x.id) === d.gem);
      if (n) { pinTo({ kind: 'node', obj: n }); centreOn(n.x, n.y, 8); canvas.focus({ preventScroll: true }); }
    }
  });
  root.addEventListener('change', (e) => {
    if (e.target.id === 'whm-k') { const k = +e.target.value; if (k !== ui.kingdom) switchKingdom(k); }
    else if (e.target.id === 'whm-city') { ui.cityKey = e.target.value; renderSide(); redraw(); }
  });

  function resize() {
    const rc = wrap.getBoundingClientRect();
    const W = Math.max(200, Math.round(rc.width)), H = Math.max(240, Math.round(rc.height)), dpr = Math.min(2, window.devicePixelRatio || 1);
    size = { W, H, dpr };
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    canvas.style.width = `${W}px`; canvas.style.height = `${H}px`;
  }
  const ro = new ResizeObserver(() => { resize(); redraw(); });
  ro.observe(wrap);
  resize();
  canvas.style.cursor = 'grab';
  fit();

  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
  setInterval(() => { if (!document.hidden && alive) poll(); }, POLL_MS);
  setInterval(() => { if (!document.hidden && !tipEl.hidden) updateTip(); }, 1000);   // live countdown / age in the open details
  renderAll();
  poll(true);
  window.WhMap = { ui, view, prefs, hitCount: () => hits.length, screenOf: (x, y) => [sx(x), sy(y)] };   // read-only handle for the smoke test
})();
