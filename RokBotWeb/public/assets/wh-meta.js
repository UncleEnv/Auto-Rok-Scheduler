// RoK Bot Portal - META guide sub-view of the Recommendations tab (Warhorn v2 Phase C batch 2a, 2026-12-01).
// Port of Warhorn's js/views/meta.js: principles, best pairings per resource, the Gathering talent tree with the META build drawn through it
// (+ a commander's real talent allocation as overlay), gear rules, progression, gem march sets. Pure renderer: window.WhMeta.main(ui, helpers)
// returns the HTML below the controls; wh-recs.js owns the tab, the controls (resource switch), the loading and the click handling
// (data-mres / data-node / data-node-clear / #mt-cmd / data-gemn). Data: accounts/<config>/meta (advisor/meta without a config).
// Every list may be empty and every object null - null-safe. SECURITY: everything from the service goes through esc(); numbers through fin().
(() => {
  'use strict';
  const TIER_CLS = { S: 'gold', A: 'good', B: 'live', C: 'off' };
  const COL_GAP = 0.172;      // min horizontal distance between node centres (fraction of the width)
  const ROW_H = 122, NODE_H = 98;
  const arr = (v) => (Array.isArray(v) ? v : []);

  /** nodes: MetaTreeNode[] -> { pos: Map(id -> {x (0..1), y (px)}), height }. Pure (same layout as Warhorn: rows by depth, barycentre columns). */
  function layoutTree(nodes) {
    const depths = [...new Set(nodes.map((n) => n.depth))].sort((a, b) => a - b);
    const pos = new Map();
    for (const d of depths) {
      const row = nodes.filter((n) => n.depth === d);
      const want = new Map(row.map((n) => {
        const ps = arr(n.requires).map((r) => pos.get(r)?.x).filter((x) => x != null);
        return [n.id, ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : 0.5];
      }));
      row.sort((a, b) => want.get(a.id) - want.get(b.id) || a.index - b.index);
      const xs = row.map((n) => want.get(n.id));
      for (let i = 1; i < xs.length; i++) xs[i] = Math.max(xs[i], xs[i - 1] + COL_GAP);
      if (xs.length) {
        const sh = row.reduce((a, n) => a + want.get(n.id), 0) / row.length - xs.reduce((a, b) => a + b, 0) / xs.length;
        for (let i = 0; i < xs.length; i++) xs[i] += sh;
      }
      const lo = COL_GAP / 2 + 0.01, hi = 1 - lo;
      const over = xs.length ? xs[xs.length - 1] - hi : 0;
      if (over > 0) for (let i = 0; i < xs.length; i++) xs[i] -= over;
      for (let i = xs.length - 2; i >= 0; i--) xs[i] = Math.min(xs[i], xs[i + 1] - COL_GAP);
      const under = xs.length ? lo - xs[0] : 0;
      if (under > 0) for (let i = 0; i < xs.length; i++) xs[i] += under;
      row.forEach((n, i) => pos.set(n.id, { x: xs[i], y: depths.indexOf(d) * ROW_H }));
    }
    return { pos, height: depths.length * ROW_H - (ROW_H - NODE_H) };
  }

  /** Status of a node under a commander overlay: done | partial | missing (in the build, none yet) | extra (spent, not in the build) | '' */
  function nodeState(n, alloc, inBuild) {
    const have = alloc ? (alloc[n.id] || 0) : 0;
    if (have >= n.maxLv && n.maxLv > 0) return 'done';
    if (have > 0) return inBuild ? 'partial' : 'extra';
    return inBuild ? 'missing' : '';
  }

  function main(ui, A) {
    const { esc, fin, pp, ppPlain, resName, rIcon, chip, heroInline, emptyNote, section, icon, empty, gemSection } = A;
    const { data, err, loading } = ui.meta;
    const res = ui.res;
    const m = data?.guide;
    const tree = data?.tree;

    const pairings = () => {
      const tiers = arr(m?.pairings?.[res]);
      return section('meta-pairs', 'Best pairings', `<span class="muted" style="font-size:12px">${esc(resName(res))} · gather bonus with skills 5555 / 5511</span>`,
        tiers.length ? tiers.map((t) => `<div class="whr-tier"><span class="chip ${TIER_CLS[t.tier] || 'off'} whr-tier-l">${esc(t.tier)}</span><div class="whr-tier-pairs">${arr(t.pairs).map((p) => `
          <div class="whr-tp${p.owned ? ' owned' : ''}" title="${esc(p.note || '')}">${heroInline(p.primary)}<span class="whr-plus">+</span>${heroInline(p.secondary, 'sec')}
            <span class="spacer"></span><span class="tnum" title="Gather bonus with skills 5555 / 5511">${ppPlain(p.gatherPct5555)} <span class="muted">/ ${ppPlain(p.gatherPct5511)}</span></span>
            ${p.loadPct ? `<span class="muted tnum" title="Load bonus">load ${pp(p.loadPct)}</span>` : ''}${p.owned ? chip('good', 'owned') : ''}${p.note ? `<span class="muted rl-note">${esc(p.note)}</span>` : ''}</div>`).join('')}</div></div>`).join('') : emptyNote('No pairing data for this resource.'));
    };

    const talentTree = () => {
      const tb = m?.talentBuild;
      if (!tree || !arr(tree.nodes).length) return section('meta-tree', 'Gathering talent tree', '', emptyNote('Talent tree data is not available (static game data missing).'));
      const steps = arr(tree.builds?.[res]);
      const stepOf = new Map(steps.map((s) => [s.talentId, s]));
      const everUsed = new Set(Object.values(tree.builds || {}).flatMap((b) => arr(b).map((s) => s.talentId)));
      const cmd = arr(data.commanders).find((c) => c.hero?.id === ui.heroId && c.governor === ui.metaGov) || null;
      const alloc = cmd ? cmd.allocated || {} : null;
      const { pos, height } = layoutTree(tree.nodes);
      const byId = new Map(tree.nodes.map((n) => [n.id, n]));
      const sel = byId.get(ui.nodeId) || null;

      const edges = tree.nodes.flatMap((n) => arr(n.requires).map((r) => {
        const a = pos.get(r), b = pos.get(n.id);
        if (!a || !b) return '';
        const x1 = (a.x * 1000).toFixed(1), x2 = (b.x * 1000).toFixed(1), y1 = a.y + NODE_H, y2 = b.y, mid = (y1 + y2) / 2;
        const live = stepOf.has(r) && stepOf.has(n.id);
        const got = alloc && (alloc[r] || 0) >= (byId.get(r)?.maxLv || 99);
        return `<path class="mt-edge${live ? ' build' : ''}${got ? ' got' : ''}" d="M${x1} ${y1} C${x1} ${mid} ${x2} ${mid} ${x2} ${y2}" vector-effect="non-scaling-stroke"/>`;
      })).join('');

      const nodeHtml = (n) => {
        const p = pos.get(n.id);
        const st = stepOf.get(n.id);
        const inBuild = !!st;
        const state = alloc ? nodeState(n, alloc, inBuild) : '';
        const have = alloc ? alloc[n.id] || 0 : null;
        const combat = !everUsed.has(n.id);
        const lv = arr(n.levels).map((t, i) => `Lv${i + 1}: ${t ?? '—'}`).join('\n');
        const tip = `${n.name} (max ${n.maxLv})\n${lv}\nNeeds: ${arr(n.requires).map((r) => byId.get(r)?.name || r).join(' + ') || 'nothing (root)'}${arr(n.requires).length > 1 ? ' (all at max)' : ''}`
          + `${st ? `\n${resName(res)} build: step ${st.step}, ${st.cumulative} points in total, commander level ${st.heroLevel}` : combat ? '\nNot part of any gathering build (combat-only).' : `\nNot part of the ${resName(res)} build (another resource's mastery).`}`
          + `${alloc ? `\n${cmd.hero.name}: ${have}/${n.maxLv}` : ''}`;
        const cls = ['mt-node', n.core ? 'core' : '', inBuild ? 'in' : 'out', combat ? 'combat' : '', state, sel?.id === n.id ? 'sel' : ''].filter(Boolean).join(' ');
        return `<button type="button" class="${cls}" style="left:${(p.x * 100).toFixed(2)}%;top:${p.y}px" data-node="${fin(n.id)}" data-fid="node:${fin(n.id)}"
          aria-pressed="${sel?.id === n.id}" title="${esc(tip)}" aria-label="${esc(`${n.name}, max ${n.maxLv}${st ? `, ${resName(res)} build step ${st.step}, commander level ${st.heroLevel}` : combat ? ', combat only' : ', not in this build'}${alloc ? `, ${cmd.hero.name} has ${have} of ${n.maxLv}` : ''}`)}">
          ${st ? `<span class="mt-step" title="Step ${esc(st.step)} of the ${esc(resName(res))} build">${esc(st.step)}</span>` : ''}
          <span class="mt-name">${esc(n.name)}</span>
          <span class="mt-pts tnum">${alloc ? `<b>${esc(have)}</b>/${esc(n.maxLv)}` : `${esc(n.maxLv)} pt${n.maxLv === 1 ? '' : 's'}`}${st ? ` <span class="muted">· ${esc(st.cumulative)}p · Lv${esc(st.heroLevel)}</span>` : ''}</span>
          <span class="mt-eff">${esc(n.effect || '')}</span>
        </button>`;
      };

      const detail = sel ? `<div class="mt-detail" role="region" aria-label="${esc(sel.name)}">
          <div class="ai-top"><b>${esc(sel.name)}</b>${sel.core ? chip('gold', 'core') : ''}${stepOf.has(sel.id) ? chip('good', `${resName(res)} build step ${stepOf.get(sel.id).step}`) : chip('off', everUsed.has(sel.id) ? 'not in this build' : 'combat only')}<span class="spacer"></span>
            <button type="button" class="sm" data-node-clear data-fid="node-clear">Close</button></div>
          <p class="muted whr-none">Needs ${arr(sel.requires).length ? arr(sel.requires).map((r) => `<b>${esc(byId.get(r)?.name || r)}</b>`).join(' and ') + ' at max level' : 'nothing (root talent)'}.</p>
          <ol class="mt-lv">${arr(sel.levels).map((t, i) => `<li><span class="chip off">Lv ${i + 1}</span> ${esc(t ?? '—')}</li>`).join('')}</ol></div>` : '';

      let overlay = '';
      if (cmd) {
        const rem = [];
        let left = fin(cmd.unspent);
        for (const s of steps) {
          const have = alloc[s.talentId] || 0;
          if (have >= s.points) continue;
          const take = Math.min(s.points - have, left);
          rem.push({ s, have, take });
          left -= take;
          if (left <= 0) break;
        }
        const first = steps.find((s) => (alloc[s.talentId] || 0) < s.points);
        const nm = (id) => byId.get(id)?.name || `talent ${id}`;
        const off = tree.nodes.filter((n) => (alloc[n.id] || 0) > 0 && !stepOf.has(n.id));
        overlay = `<div class="mt-over">
          <div class="whr-stats">
            <div class="whr-stat"><span class="lbl">Points</span><b>${esc(cmd.spent)}/${esc(cmd.points)}</b></div>
            <div class="whr-stat ${cmd.unspent > 0 ? 'warn' : 'good'}"><span class="lbl">Unspent</span><b>${esc(cmd.unspent)}</b></div>
            <div class="whr-stat"><span class="lbl">In Gathering tree</span><b>${esc(cmd.gatherTreePoints)}</b></div>
            <div class="whr-stat ${first ? '' : 'good'}"><span class="lbl">Next step</span><b style="font-size:14px">${first ? esc(`#${first.step} ${nm(first.talentId)}`) : 'build complete'}</b></div>
          </div>
          ${cmd.legal ? '' : `<p class="muted whr-none">${chip('bad', 'illegal tree')} the captured page breaks a prerequisite - overlay shows it as captured.</p>`}
          ${rem.length && cmd.unspent > 0 ? `<p class="whr-none"><b>Spend ${esc(cmd.unspent)} unspent point${cmd.unspent === 1 ? '' : 's'}:</b> ${rem.filter((r) => r.take > 0).map((r) => `${esc(nm(r.s.talentId))} +${esc(r.take)}`).join(' → ')}</p>` : ''}
          ${off.length ? `<p class="muted whr-none">Points outside the ${esc(resName(res))} build: ${off.map((n) => `${esc(n.name)} ${esc(alloc[n.id])}/${esc(n.maxLv)}`).join(', ')}. Respec if they were not intended.</p>` : ''}
        </div>`;
      }

      const cmds = arr(data.commanders).filter((c) => c && c.hero);   // CHANGED 2026-12-01 (review): a null hero broke the whole view
      const picker = cmds.length ? `<div class="row" style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:0 0 10px">
          <label class="lbl muted" for="mt-cmd">Overlay a commander's real talents</label>
          <select id="mt-cmd" class="mt-select" data-fid="mt-cmd" aria-label="Commander whose real talent allocation is overlaid">
            <option value="">— none (META build only) —</option>
            ${cmds.map((c) => { const v = `${c.governor}|${c.hero.id}`; return `<option value="${esc(v)}"${cmd && cmd.governor === c.governor && cmd.hero.id === c.hero.id ? ' selected' : ''}>${esc(c.hero.name)} · ${esc(c.governor)} · Lv ${esc(c.hero.level ?? '?')} · ${esc(c.spent)}/${esc(c.points)} pts${c.unspent > 0 ? ` · ${esc(c.unspent)} unspent` : ''}</option>`; }).join('')}
          </select></div>` : `<p class="muted whr-none">${A.cfg ? 'No gathering commanders with captured talent data for this account yet - the overlay needs a login with the roster captured.' : ''}</p>`;

      const legend = `<div class="muted mt-legend"><span><i class="mt-sw in"></i>in the ${esc(resName(res))} build (number = fill step)</span><span><i class="mt-sw core"></i>core gathering talent</span><span><i class="mt-sw out"></i>not in this build / combat-only</span>${cmd ? '<span><i class="mt-sw done"></i>maxed</span><span><i class="mt-sw partial"></i>partial</span><span><i class="mt-sw missing"></i>missing from the build</span><span><i class="mt-sw extra"></i>spent outside the build</span>' : ''}</div>`;

      const stepsTbl = steps.length ? `<div class="tbl-wrap"><table class="tbl whr-tbl mt-steps"><caption class="sr-only">${esc(resName(res))} fill order</caption><thead><tr><th>#</th><th>Talent</th><th>Points</th><th title="Points spent after this step">Total</th><th title="Commander level that gives these points (points = level − 1)">Cmd level</th><th>Effect at max</th>${cmd ? '<th>' + esc(cmd.hero.name) + '</th>' : ''}</tr></thead><tbody>
        ${steps.map((s) => { const n = byId.get(s.talentId); const have = alloc ? alloc[s.talentId] || 0 : 0;
          const stt = alloc ? (have >= s.points ? chip('good', 'done') : have > 0 ? chip('warn', `${have}/${s.points}`) : chip('off', 'todo')) : '';
          return `<tr><td class="tnum">${esc(s.step)}</td><td><b>${esc(n?.name || `talent ${s.talentId}`)}</b>${n?.core ? ' <span class="whr-star" title="Core gathering talent">★</span>' : ''}</td><td class="tnum">+${esc(s.points)}</td><td class="tnum">${esc(s.cumulative)}</td><td class="tnum">${esc(s.heroLevel)}</td><td class="muted">${esc(n?.effect || '')}</td>${cmd ? `<td>${stt}</td>` : ''}</tr>`; }).join('')}
        </tbody></table></div>` : emptyNote('No build data for this resource.');

      const summary = tb?.summary ? `<p class="muted whr-none">${esc(tb.summary)}</p>` : '';
      const notes = arr(tb?.milestones).length ? `<ul class="whr-details">${arr(tb.milestones).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '';
      return section('meta-tree', `Gathering talent tree · ${resName(res)} build`, `<span class="muted" style="font-size:12px">${steps.length ? `${esc(steps[steps.length - 1].cumulative)} points · commander level ${esc(steps[steps.length - 1].heroLevel)}` : ''}</span>`, `
        ${summary}${picker}${overlay}
        <div class="mt-scroll"><div class="mt-tree" style="height:${fin(height)}px" role="group" aria-label="Gathering talent tree, one row per depth">
          <svg class="mt-edges" viewBox="0 0 1000 ${fin(height)}" preserveAspectRatio="none" aria-hidden="true">${edges}</svg>
          ${tree.nodes.map(nodeHtml).join('')}
        </div></div>
        ${legend}${detail}
        <h3 style="margin:16px 0 8px;font-size:13px;color:var(--soft)">Fill order</h3>${stepsTbl}${notes}`);
    };

    const gear = () => section('meta-gear', 'Gear', '', `<ul class="whr-details">${arr(m?.gear?.rules).map((x) => `<li>${esc(x)}</li>`).join('') || '<li class="muted">—</li>'}</ul>
      ${arr(m?.gear?.pieces).length ? `<ul class="rec-list" style="margin-top:10px">${arr(m.gear.pieces).map((p) => `<li><b class="nm">${esc(p.name)}</b><span class="muted">slot ${esc(p.slot)}</span>${p.effect ? `<span class="muted rl-note">${esc(p.effect)}</span>` : ''}</li>`).join('')}</ul>` : ''}`);

    if (loading && !data) return '<div class="whr-skel"></div>';
    if (err) return empty('alert', 'Could not load the META guide', err, '<button type="button" class="sm" data-reload>Retry</button>');
    if (!data) return '';
    if (!m) return empty('info', 'No META data', arr(data.notes).join(' '));
    return `${section('meta-principles', 'Principles', '', `<ul class="whr-details">${arr(m.principles).map((p) => `<li>${esc(p)}</li>`).join('') || '<li class="muted">—</li>'}</ul>`)}
      ${pairings()}${gemSection(data.gems, ui.gemN, null)}${talentTree()}${gear()}
      ${section('meta-prog', 'Progression', '', `<ol class="whr-fill">${arr(m.progression).map((p) => `<li>${esc(p)}</li>`).join('') || '<li class="muted">—</li>'}</ol>`)}`;
  }

  window.WhMeta = { main, layoutTree };
})();
