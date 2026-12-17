// RoK Bot Portal - Warhorn "Manage accounts" of one bot server (Phase C). Server side: src/warhorn_accounts.php.
// Lists the server's accounts (configs), creates / edits / renames / removes them and binds game accounts by queueing the agent commands
// account_create / account_update / account_remove / game_account_bind / game_account_unbind; the agent's answer is polled and shown in plain words.
// SECURITY: everything from the bot server (names, labels, states) is untrusted - every interpolation goes through esc(); rows are addressed by index.
(() => {
  'use strict';
  const root = document.getElementById('wha-root');
  const bootEl = document.getElementById('wha-boot');
  if (!root || !bootEl) return;
  const base = root.dataset.base;
  const csrf = document.querySelector('meta[name=csrf]')?.content || '';
  let d = JSON.parse(bootEl.textContent || '{}');
  const esc = (s) => String(s ?? '').replace(/[&<>"'`]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const NAME_MAX = 60;

  let msg = null;                 // {kind: ok|err|off|info, text}
  let open = null;                // {i: account index, mode: 'edit'|'bind'}
  let draft = null;               // the open form's values
  let busy = new Set();           // account names with a command on its way ('' = the new-account form)
  let nform = null;               // the new-account draft (kept across re-renders)

  // ---------------------------------------------------------------- helpers
  const instNum = (vm) => /^leidian(\d+)$/i.exec(vm || '')?.[1];
  const portFor = (vm) => (instNum(vm) !== undefined ? 5555 + 2 * +instNum(vm) : null);
  function instances() {
    const set = new Set();
    for (const e of d.emulators || []) if (instNum(e.key) !== undefined) set.add(e.key.toLowerCase());
    for (const a of d.accounts || []) if (a.vm && instNum(a.vm) !== undefined) set.add(a.vm.toLowerCase());
    const l = [...set].sort((a, b) => +instNum(a) - +instNum(b));
    return l.length ? l : ['leidian0'];
  }
  const emuName = (vm) => `LDPlayer ${instNum(vm)}`;
  const freshNform = () => {
    const ins = instances();
    return { name: '', type: 'ldplayer', vm: ins[0], other: '', host: '127.0.0.1', port: String(portFor(ins[0]) ?? 5555) };
  };
  nform = freshNform();

  function checkName(v, what = 'Name') {
    const n = String(v ?? '').trim();
    if (!n) return `${what} is required.`;
    if (n.length > NAME_MAX) return `${what} is too long (${NAME_MAX} characters at most).`;
    if (n === '*' || n.toLowerCase() === 'warhorn') return 'That name is reserved.';
    if (/[\x00-\x1f\x7f]/.test(n)) return `${what} contains characters that are not allowed.`;
    return null;
  }
  function checkConn(f, { create }) {
    if (!['ldplayer', 'bluestacks'].includes(f.type)) return 'Pick LDPlayer or BlueStacks.';
    const h = f.host.trim();
    if (h && (h.length > 100 || !/^[A-Za-z0-9._:-]+$/.test(h))) return 'That host does not look right (use an IP address or a name).';
    const p = f.port.trim();
    if (!/^\d{1,5}$/.test(p) || +p < 1 || +p > 65535) return 'The ADB port must be between 1 and 65535.';
    if (f.type === 'ldplayer') {
      const vm = f.vm === '__other' ? (/^\d{1,3}$/.test(f.other.trim()) ? 'leidian' + +f.other.trim() : '') : f.vm;
      if (create && !vm) return 'Enter the number of the LDPlayer instance.';
    }
    return null;
  }
  const vmOf = (f) => (f.type !== 'ldplayer' ? null : f.vm === '__other' ? (/^\d{1,3}$/.test(f.other.trim()) ? 'leidian' + +f.other.trim() : null) : f.vm);

  function setMsg(kind, text) { msg = text ? { kind, text } : null; renderMsg(); }
  function renderMsg() {
    const el = root.querySelector('#wha-msg');
    if (!el) return;
    el.hidden = !msg;
    el.className = 'wha-msg ' + (msg?.kind || '');
    el.textContent = msg?.text || '';
  }

  // ---------------------------------------------------------------- commands
  async function post(body) {
    const res = await fetch(base + '/cmd', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, Accept: 'application/json' }, body: JSON.stringify(body) });
    let j = null;
    try { j = await res.json(); } catch { /* not JSON */ }
    if (!res.ok || !j?.ok) return { ok: false, message: j?.message || 'Something went wrong - reload the page and try again.' };
    return j;
  }
  async function result(id) {
    for (let n = 0; n < 60; n++) {
      await sleep(n < 5 ? 700 : 1500);
      let j = null;
      try { j = await (await fetch(`${base}/result/${id}`, { headers: { Accept: 'application/json' } })).json(); } catch { continue; }
      if (j && j.state && j.state !== 'pending') return j;
    }
    return { state: 'failed', ok: false, message: 'The server did not answer in time - check that it is online.' };
  }
  /** Sends one action and follows it to the agent's answer. key = what is locked meanwhile; onDone(ok) runs after. */
  async function run(key, body, okText) {
    if (busy.has(key)) return;
    busy.add(key); render();
    setMsg('info', 'Sending to the server…');
    const q = await post(body);
    let ok = false;
    if (!q.ok) setMsg('err', q.message);
    else {
      setMsg('info', 'Waiting for the server…');
      const r = await result(q.id);
      ok = r.ok === true;
      setMsg(ok ? 'ok' : 'err', ok ? (okText || r.message) : r.message);
    }
    busy.delete(key);
    if (ok) { open = null; draft = null; if (key === '') nform = freshNform(); }
    await refresh(true);
    if (ok) { await sleep(1500); await refresh(true); }
    return ok;
  }

  // ---------------------------------------------------------------- data
  const sigOf = (x) => JSON.stringify([x.online, x.accounts, x.gameAccounts, x.emulators, x.commands]);
  async function refresh(force = false) {
    const before = sigOf(d);
    try {
      const res = await fetch(base + '/data', { headers: { Accept: 'application/json' }, cache: 'no-store' });
      if (!res.ok) return;
      d = await res.json();
    } catch { return; }
    const typing = root.contains(document.activeElement) && /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName);
    if (force || (sigOf(d) !== before && !open && !busy.size && !typing)) render();
    else renderHeaderOnly();
  }
  function renderHeaderOnly() { const o = root.querySelector('#wha-off'); if (o) o.hidden = !!d.online; }

  // ---------------------------------------------------------------- render
  const stateChip = (a) => {
    if (a.state === null || a.state === undefined) return '<span class="chip" title="No emulator reports this account right now">No bot running</span>';
    const s = String(a.state) || 'unknown';
    return `<span class="chip${a.busy ? ' preset' : ''}" title="${esc(a.tile ? 'Shown on My bots as the tile of ' + a.tile : '')}">${esc(s.charAt(0).toUpperCase() + s.slice(1))}</span>`;
  };
  function instanceSelect(id, f) {
    const ins = instances();
    if (f.vm && f.vm !== '__other' && !ins.includes(f.vm.toLowerCase())) ins.push(f.vm.toLowerCase());
    return `<select id="${id}" data-f="vm"${f.type === 'ldplayer' ? '' : ' disabled'}>${ins.map((v) => `<option value="${esc(v)}"${v === (f.vm || '').toLowerCase() ? ' selected' : ''}>${esc(instNum(v) !== undefined ? emuName(v) : v)}</option>`).join('')}<option value="__other"${f.vm === '__other' ? ' selected' : ''}>Another instance…</option></select>`;
  }
  function connFields(p, f, { name, nameLabel }) {
    return `<div class="wha-grid">
      <div class="wha-field wide"><label for="${p}-name">${nameLabel}</label><input id="${p}-name" data-f="name" maxlength="${NAME_MAX}" autocomplete="off" placeholder="e.g. Envillion F3 - F8" value="${esc(f.name)}"></div>
      <div class="wha-field"><label for="${p}-type">Emulator</label><select id="${p}-type" data-f="type"><option value="ldplayer"${f.type === 'ldplayer' ? ' selected' : ''}>LDPlayer</option><option value="bluestacks"${f.type === 'bluestacks' ? ' selected' : ''}>BlueStacks</option></select></div>
      <div class="wha-field" ${f.type === 'ldplayer' ? '' : 'hidden'}><label for="${p}-vm">LDPlayer instance</label>${instanceSelect(p + '-vm', f)}
        <input id="${p}-other" data-f="other" type="number" min="0" max="99" placeholder="Instance number, e.g. 4" value="${esc(f.other)}" ${f.vm === '__other' ? '' : 'hidden'}></div>
      <div class="wha-field"><label for="${p}-host">Host</label><input id="${p}-host" data-f="host" autocomplete="off" value="${esc(f.host)}"></div>
      <div class="wha-field"><label for="${p}-port">ADB port</label><input id="${p}-port" data-f="port" type="number" min="1" max="65535" value="${esc(f.port)}"></div>
    </div>`;
  }
  function editForm(a, i) {
    const f = draft;
    return `<div class="wha-form" data-form="edit" data-i="${i}">
      ${connFields('wha-e', f, { nameLabel: 'Account name (changing it renames the account)' })}
      <p class="wha-err" data-err></p>
      <div class="wha-bar"><button type="button" class="primary sm" data-act="save" data-i="${i}">Save</button><button type="button" class="ghost sm" data-act="cancel">Cancel</button>
        <span class="muted small">Only what you change is sent.</span></div></div>`;
  }
  function bindForm(a, i) {
    const games = d.gameAccounts || [];
    const cur = a.gameAccount?.key || '';
    const optLabel = (g) => `${g.label}${g.characters?.length ? ' - ' + g.characters.slice(0, 3).join(', ') + (g.characters.length > 3 ? '…' : '') : ''}${g.boundTo && g.boundTo !== a.name ? ' (bound to ' + g.boundTo + ')' : ''}`;
    return `<div class="wha-form" data-form="bind" data-i="${i}">
      ${games.length ? `<div class="wha-field"><label for="wha-g">Game account of this account</label>
        <select id="wha-g" data-f="gkey"><option value=""${cur === '' ? ' selected' : ''}>None (not bound)</option>${games.map((g) => `<option value="${esc(g.key)}"${g.key === (draft.gkey ?? cur) ? ' selected' : ''}${g.boundTo && g.boundTo !== a.name ? ' disabled' : ''}>${esc(optLabel(g))}</option>`).join('')}</select></div>
        <p class="wha-note">A game account is the Rise of Kingdoms login with its governors. The account follows it: its governors and statistics show up here.</p>`
        : '<p class="wha-note">This server has not seen a game account yet. Log in on its emulator once and it appears here.</p>'}
      <p class="wha-err" data-err></p>
      <div class="wha-bar">${games.length ? `<button type="button" class="primary sm" data-act="savebind" data-i="${i}">Save</button>` : ''}<button type="button" class="ghost sm" data-act="cancel">${games.length ? 'Cancel' : 'Close'}</button></div></div>`;
  }
  function accountCard(a, i) {
    const lock = a.busy;
    const isBusy = busy.has(a.name);
    const dis = lock || isBusy || !d.online ? 'disabled' : '';
    const why = !d.online ? 'The server is offline' : lock ? 'Stop the bot first' : '';
    const ga = a.gameAccount;
    return `<article class="wha-acct${isBusy ? ' pending' : ''}" data-i="${i}">
      <div class="wha-ahead"><h3 class="wha-name">${esc(a.name)}</h3>
        <div class="wha-acts">
          <button type="button" class="ghost sm" data-act="edit" data-i="${i}" ${dis} ${why ? `title="${esc(why)}"` : ''}>Edit</button>
          <button type="button" class="ghost sm" data-act="bind" data-i="${i}" ${dis} ${why ? `title="${esc(why)}"` : ''}>Game account</button>
          <button type="button" class="ghost sm danger" data-act="remove" data-i="${i}" ${dis} ${why ? `title="${esc(why)}"` : ''}>Remove</button>
        </div></div>
      <div class="wha-chips"><span class="chip">${esc(a.emulatorLabel)}</span><span class="chip" title="ADB address">${esc(a.adbHost)}:${esc(a.adbPort || '?')}</span>${stateChip(a)}
        ${ga ? `<span class="chip preset" title="Game account">${esc(ga.label)}</span>` : '<span class="chip" title="No game account is bound">No game account</span>'}</div>
      ${lock ? '<p class="wha-lock">The bot of this account is running - stop it to edit, remove or rebind it.</p>' : ''}
      ${open?.i === i && open.mode === 'edit' ? editForm(a, i) : ''}${open?.i === i && open.mode === 'bind' ? bindForm(a, i) : ''}
    </article>`;
  }
  function recent() {
    const l = (d.commands || []).filter((c) => c.state !== 'pending').slice(0, 4);
    if (!l.length) return '';
    return `<ul class="wha-recent">${l.map((c) => `<li><span class="chip ${c.ok ? '' : 'warn'}">${c.ok ? 'Done' : 'Not done'}</span><span>${c.name ? esc(c.name) + ': ' : ''}${esc(c.message)}</span></li>`).join('')}</ul>`;
  }
  function render() {
    const accts = d.accounts || [];
    const nf = nform, nb = busy.has('');
    root.innerHTML = `<div class="wha-msg off" id="wha-off" ${d.online ? 'hidden' : ''}>This server is offline right now - changes cannot be sent until it is back.</div>
      <div class="wha-msg" id="wha-msg" hidden role="status" aria-live="polite"></div>
      <section class="panel glass">
        <div class="wha-top"><h2>Accounts on ${esc(d.server)}</h2><span class="muted small">${accts.length} account${accts.length === 1 ? '' : 's'}</span></div>
        <p class="muted small" style="margin:0">One account = one bot setup: which emulator it uses, its ADB address and the game account it follows. Accounts need their bot stopped to be changed.</p>
        ${accts.length ? `<div class="wha-list">${accts.map(accountCard).join('')}</div>` : '<p class="muted wha-empty">The server has not reported any account yet.</p>'}
        ${recent()}
      </section>
      <section class="panel glass">
        <div class="wha-top"><h2>New account</h2></div>
        <div data-form="new">
          ${connFields('wha-n', nf, { nameLabel: 'Account name' })}
          <p class="wha-err" data-err></p>
          <div class="wha-bar"><button type="button" class="primary" data-act="create" ${nb || !d.online ? 'disabled' : ''}>Create account</button>${!d.online ? '<span class="muted small">The server is offline</span>' : ''}</div>
        </div>
        <p class="wha-note">On My bots each <b>emulator</b> has one tile, showing the account that is running (or was last logged in) on it. An account on an emulator that already has one is listed here and takes over the tile when it runs; an account on a new emulator gets a tile of its own once that emulator reports it.</p>
      </section>`;
    renderMsg();
  }

  // ---------------------------------------------------------------- events
  const formOf = (el) => el.closest('[data-form]');
  function draftOf(form) { return form.dataset.form === 'new' ? nform : draft; }
  root.addEventListener('input', (e) => {
    const t = e.target, form = formOf(t);
    if (!form || !t.dataset.f) return;
    const f = draftOf(form);
    if (f) f[t.dataset.f] = t.value;
    const er = form.querySelector('[data-err]'); if (er) er.textContent = '';
  });
  root.addEventListener('change', (e) => {
    const t = e.target, form = formOf(t);
    if (!form || !t.dataset.f) return;
    const f = draftOf(form);
    if (!f) return;
    f[t.dataset.f] = t.value;
    if (t.dataset.f === 'type') f.port = f.type === 'bluestacks' ? '5625' : String(portFor(f.vm === '__other' ? null : f.vm) ?? f.port);
    if (t.dataset.f === 'vm' && t.value !== '__other' && portFor(t.value) !== null) f.port = String(portFor(t.value));
    if (t.dataset.f === 'other' && /^\d{1,2}$/.test(t.value.trim())) f.port = String(5555 + 2 * +t.value.trim());
    if (['type', 'vm'].includes(t.dataset.f)) render();
    else if (t.dataset.f === 'other') { const p = form.querySelector('[data-f=port]'); if (p) p.value = f.port; }
  });
  const showErr = (el, text) => { const e = formOf(el)?.querySelector('[data-err]'); if (e) e.textContent = text || ''; };

  root.addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b || b.disabled) return;
    const act = b.dataset.act, i = b.dataset.i !== undefined ? +b.dataset.i : null;
    const a = i !== null ? d.accounts?.[i] : null;
    if (act === 'cancel') { open = null; draft = null; render(); return; }
    if (act === 'edit' && a) {
      const ins = a.vm ? a.vm.toLowerCase() : instances()[0];
      open = { i, mode: 'edit' };
      draft = { name: a.name, type: a.emulatorType, vm: a.emulatorType === 'ldplayer' ? ins : ins, other: '', host: a.adbHost, port: String(a.adbPort || 5555), orig: { ...a } };
      render(); root.querySelector('#wha-e-name')?.focus(); return;
    }
    if (act === 'bind' && a) { open = { i, mode: 'bind' }; draft = { gkey: a.gameAccount?.key || '' }; render(); return; }
    if (act === 'save' && a) {
      const f = draft, o = f.orig;
      let err = checkName(f.name) || checkConn(f, { create: false });
      if (err) { showErr(b, err); return; }
      const body = { op: 'update', name: a.name };
      if (f.name.trim() !== a.name) body.newName = f.name.trim();
      if (f.type !== o.emulatorType) body.emulatorType = f.type;
      if (f.host.trim() !== o.adbHost) body.adbHost = f.host.trim();
      if (+f.port !== o.adbPort) body.adbPort = +f.port;
      const vm = vmOf(f);
      if (f.type === 'ldplayer' && vm && (vm !== (o.vm || '').toLowerCase() || o.emulatorType !== 'ldplayer')) body.vm = vm;
      if (Object.keys(body).length === 2) { showErr(b, 'Nothing was changed.'); return; }
      showErr(b, '');
      await run(a.name, body, body.newName ? 'Account renamed and saved.' : 'Account saved.');
      return;
    }
    if (act === 'savebind' && a) {
      const key = draft.gkey ?? '';
      const cur = a.gameAccount?.key || '';
      if (key === cur) { showErr(b, 'Nothing was changed.'); return; }
      showErr(b, '');
      await run(a.name, key ? { op: 'bind', name: a.name, key } : { op: 'unbind', name: a.name }, key ? 'Game account bound.' : 'Game account unbound.');
      return;
    }
    if (act === 'remove' && a) {
      if (!confirm(`Remove the account "${a.name}"? Its settings, saved march state and schedule entries are deleted from the server. This cannot be undone.`)) return;
      await run(a.name, { op: 'remove', name: a.name }, 'Account removed.');
      return;
    }
    if (act === 'create') {
      const f = nform;
      const err = checkName(f.name) || checkConn(f, { create: true });
      if (err) { showErr(b, err); return; }
      if ((d.accounts || []).some((x) => x.name.toLowerCase() === f.name.trim().toLowerCase())) { showErr(b, 'An account with that name already exists on this server.'); return; }
      showErr(b, '');
      const body = { op: 'create', name: f.name.trim(), emulatorType: f.type, adbHost: f.host.trim() || '127.0.0.1', adbPort: +f.port };
      const vm = vmOf(f);
      if (f.type === 'ldplayer' && vm) body.vm = vm;
      await run('', body, 'Account created.');
    }
  });

  render();
  setInterval(() => { if (!document.hidden) refresh(false); }, 6000);
})();
