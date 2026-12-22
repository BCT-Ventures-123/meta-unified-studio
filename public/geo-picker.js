/* Shared include / exclude location picker for Camp Launch and Ad Set Launch.
   Search Meta places or type pin codes, add each as Include or Exclude, verify the combination with Meta. */
(function () {
  const h = s => (typeof esc === 'function' ? esc(s) : String(s == null ? '' : s));
  const pickers = {};

  function slim(item) {
    return { key: String(item.key), type: String(item.type || 'city'), name: String(item.name || item.key), region: String(item.region || ''), primary_city: String(item.primary_city || '') };
  }
  function typeBadge(t) {
    const low = String(t || '').toLowerCase();
    if (low === 'region') return 'State';
    if (low === 'subcity') return 'Subcity/Dist';
    if (low === 'neighborhood') return 'Area';
    if (low === 'zip') return 'Pin Code';
    if (low === 'country') return 'Country';
    return 'City';
  }
  const typeTimers = {};
  const searchSeqs = {};
  function token(list) { return list.length ? `GEO:${JSON.stringify(list.map(slim))}` : ''; }
  function parseToken(str) {
    const out = [];
    for (const part of String(str || '').split('||')) {
      const p = part.trim();
      if (!/^GEO:/i.test(p)) continue;
      try { out.push(...JSON.parse(p.slice(4))); } catch { }
    }
    return out;
  }
  function chip(g, kind, id, i) {
    const cls = kind === 'inc' ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800';
    const label = g.type === 'zip' ? `${String(g.name).replace(/^IN:/, '')}${g.primary_city ? ' · ' + g.primary_city : ''}` : `${g.name}${g.type ? ` (${g.type === 'region' ? 'state' : g.type})` : ''}`;
    return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full ${cls} text-[11px] font-semibold">${kind === 'inc' ? '+' : '−'} ${h(label)} <button type="button" onclick="geoPickerRemove('${id}','${kind}',${i})" class="hover:text-slate-900">✕</button></span>`;
  }

  function resultsHtml(id, p) {
    const res = p.results || [];
    if (res.length) {
      return `<div class="max-h-36 overflow-auto space-y-1">${res.map((r, i) => `<div class="flex items-center justify-between gap-2 px-1.5 py-1 rounded bg-white border border-slate-200">
          <span class="truncate"><strong>${h(r.name)}</strong> <span class="text-[10px] px-1 py-0.5 rounded bg-slate-100 text-slate-600 font-semibold">${h(typeBadge(r.type))}</span>${r.region ? ` <span class="text-slate-400">${h(r.region)}</span>` : ''}</span>
          <span class="flex gap-1 shrink-0"><button type="button" onclick="geoPickerAdd('${id}','inc',${i})" class="px-1.5 rounded bg-emerald-50 text-emerald-700 font-semibold">+ Include</button><button type="button" onclick="geoPickerAdd('${id}','exc',${i})" class="px-1.5 rounded bg-rose-50 text-rose-700 font-semibold">− Exclude</button></span></div>`).join('')}</div>`;
    }
    if (p.busySearch) return '<div class="text-slate-400">Searching Meta locations…</div>';
    return p.searched ? '<div class="text-slate-400">No matches.</div>' : '';
  }

  function renderResultsOnly(id) {
    const p = pickers[id];
    const root = document.getElementById(id);
    if (!p || !root) return;
    const slot = root.querySelector('[data-gp-results]');
    if (slot) slot.innerHTML = resultsHtml(id, p);
    const btn = root.querySelector('[data-gp-sbtn]');
    if (btn) btn.textContent = p.busySearch ? '…' : 'Search';
  }

  function render(id) {
    const p = pickers[id];
    const root = document.getElementById(id);
    if (!p || !root) return;
    const pins = p.pinFound;
    root.innerHTML = `
    <details class="rounded-xl border border-slate-200 bg-slate-50/60 p-2 text-xs" ${p.open ? 'open' : ''} ontoggle="geoPickerToggle('${id}', this.open)">
      <summary class="cursor-pointer font-semibold text-slate-700">📍 Add places / pin codes — Include or Exclude
        ${p.inc.length || p.exc.length ? `<span class="ml-1 text-emerald-700">+${p.inc.length}</span> <span class="text-rose-700">−${p.exc.length}</span>` : '<span class="text-slate-400 font-normal">(optional)</span>'}</summary>
      <div class="mt-2 space-y-2">
        <div class="flex gap-1.5">
          <input id="${id}_q" value="${h(p.q || '')}" placeholder="Type city, state or area (e.g. M → Maharashtra, HY → Hyderabad)…" oninput="geoPickerType('${id}', this.value)" onkeydown="if(event.key==='Enter'){event.preventDefault();geoPickerSearch('${id}')}" class="flex-1 rounded-lg border border-slate-300 bg-white px-2 py-1">
          <button type="button" data-gp-sbtn onclick="geoPickerSearch('${id}')" class="px-2.5 py-1 rounded-lg bg-[#1877F2] text-white font-semibold">${p.busySearch ? '…' : 'Search'}</button>
        </div>
        <div data-gp-results>${resultsHtml(id, p)}</div>
        <div class="flex gap-1.5 items-start">
          <textarea id="${id}_pins" rows="2" placeholder="Pin codes — one per line, or comma / space separated" class="flex-1 rounded-lg border border-emerald-200 bg-white px-2 py-1 font-mono">${h(p.pinText || '')}</textarea>
          <button type="button" onclick="geoPickerPins('${id}')" class="px-2.5 py-1 rounded-lg bg-slate-800 text-white font-semibold">${p.busyPins ? '…' : 'Check in Meta'}</button>
        </div>
        ${pins ? `<div class="flex flex-wrap items-center gap-2"><span class="font-semibold ${pins.notFound.length ? 'text-amber-700' : 'text-emerald-700'}">${pins.found.length} found${pins.notFound.length ? `, ${pins.notFound.length} not found: ${h(pins.notFound.slice(0, 30).join(', '))}${pins.notFound.length > 30 ? '…' : ''}` : ''}${pins.dup ? ` · ${pins.dup} duplicate(s) removed` : ''}${pins.ms !== undefined ? ` · ${(pins.ms / 1000).toFixed(1)}s` : ''}</span>
          ${pins.found.length ? `<button type="button" onclick="geoPickerAddPins('${id}','inc')" class="px-1.5 rounded bg-emerald-50 text-emerald-700 font-semibold">+ Include all ${pins.found.length}</button><button type="button" onclick="geoPickerAddPins('${id}','exc')" class="px-1.5 rounded bg-rose-50 text-rose-700 font-semibold">− Exclude all ${pins.found.length}</button>` : ''}</div>` : ''}
        ${p.inc.length ? `<div><div class="font-semibold text-emerald-800 mb-0.5">Include (${p.inc.length})</div><div class="flex flex-wrap gap-1 max-h-28 overflow-auto">${p.inc.map((g, i) => chip(g, 'inc', id, i)).join('')}</div></div>` : ''}
        ${p.exc.length ? `<div><div class="font-semibold text-rose-800 mb-0.5">Exclude (${p.exc.length})</div><div class="flex flex-wrap gap-1 max-h-28 overflow-auto">${p.exc.map((g, i) => chip(g, 'exc', id, i)).join('')}</div></div>` : ''}
        ${p.inc.length ? `<label class="flex items-center gap-1.5 text-slate-700"><input type="checkbox" ${p.only ? 'checked' : ''} onchange="geoPickerOnly('${id}', this.checked)"> ${h(p.opts.onlyLabel || 'Use ONLY the places included here (ignore the saved location above)')}</label>` : ''}
        <div class="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-200">
          <button type="button" onclick="geoPickerVerify('${id}')" class="px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-semibold">${p.busyVerify ? 'Checking…' : 'Verify with Meta'}</button>
          <span class="${p.verify ? (p.verify.ok ? 'text-emerald-700' : 'text-rose-700') : 'text-slate-400'}">${p.verify ? h(p.verify.text) : 'Checks the full include + exclude (incl. the saved location and Exclude box above) and shows the audience size or Meta\'s error.'}</span>
        </div>
      </div>
    </details>`;
  }

  window.GeoPicker = {
    mount(id, opts = {}) {
      pickers[id] = { opts, inc: [], exc: [], only: false, results: [], open: false };
      render(id);
    },
    // Values stored on the queue item / template
    value(id) {
      const p = pickers[id];
      if (!p) return { includeExtra: '', excludeExtra: '', includeOnly: false };
      return { includeExtra: token(p.inc), excludeExtra: token(p.exc), includeOnly: !!(p.only && p.inc.length) };
    },
    set(id, v = {}) {
      const p = pickers[id];
      if (!p) return;
      p.inc = parseToken(v.includeExtra);
      p.exc = parseToken(v.excludeExtra);
      p.only = !!v.includeOnly;
      p.verify = null;
      p.open = !!(p.inc.length || p.exc.length);
      render(id);
    },
    clear(id) { this.set(id, {}); },
    summary(q) {
      const inc = parseToken(q.includeExtra).length;
      const exc = parseToken(q.excludeExtra).length;
      return { inc, exc, only: !!q.includeOnly };
    }
  };

  window.geoPickerToggle = (id, open) => { if (pickers[id]) pickers[id].open = open; };
  window.geoPickerType = (id, val) => {
    const p = pickers[id];
    if (!p) return;
    p.q = String(val || '').trim();
    clearTimeout(typeTimers[id]);
    if (!p.q) {
      p.results = [];
      p.searched = false;
      p.busySearch = false;
      renderResultsOnly(id);
      return;
    }
    typeTimers[id] = setTimeout(() => {
      window.geoPickerSearch(id, true);
    }, 250);
  };
  window.geoPickerSearch = async (id, fromTyping = false) => {
    const p = pickers[id];
    const qEl = document.getElementById(`${id}_q`);
    p.q = qEl ? qEl.value.trim() : (p.q || '');
    if (!p.q) {
      p.results = [];
      p.searched = false;
      renderResultsOnly(id);
      return;
    }
    const seq = (searchSeqs[id] = (searchSeqs[id] || 0) + 1);
    p.busySearch = true;
    renderResultsOnly(id);
    try {
      const acct = p.opts.getAccount ? p.opts.getAccount() : '';
      const out = await api(`/api/locations/search?q=${encodeURIComponent(p.q)}${acct ? `&account=${encodeURIComponent(acct)}` : ''}`);
      if (seq !== searchSeqs[id]) return;
      p.results = out.results || [];
      p.searched = true;
    } catch (e) { if (!fromTyping && typeof showToast === 'function') showToast(e.message, 'error'); }
    if (seq !== searchSeqs[id]) return;
    p.busySearch = false;
    renderResultsOnly(id);
  };
  window.geoPickerAdd = (id, kind, i) => {
    const p = pickers[id];
    const item = p.results[i];
    if (!item) return;
    const list = kind === 'inc' ? p.inc : p.exc;
    const other = kind === 'inc' ? p.exc : p.inc;
    if (!list.some(x => x.key === item.key)) list.push(slim(item));
    const j = other.findIndex(x => x.key === item.key);
    if (j >= 0) other.splice(j, 1);
    p.verify = null; render(id);
  };
  window.geoPickerPins = async id => {
    const p = pickers[id];
    p.pinText = document.getElementById(`${id}_pins`).value;
    if (!p.pinText.trim()) return;
    p.busyPins = true; render(id);
    try {
      const acct = p.opts.getAccount ? p.opts.getAccount() : '';
      const out = await api('/api/locations/pincodes', { method: 'POST', body: JSON.stringify({ pins: p.pinText, account: acct }) });
      p.pinFound = { found: out.found || [], notFound: out.notFound || [], ms: out.ms, dup: out.duplicatesRemoved || 0 };
    } catch (e) { if (typeof showToast === 'function') showToast(e.message, 'error'); }
    p.busyPins = false; render(id);
  };
  window.geoPickerAddPins = (id, kind) => {
    const p = pickers[id];
    const list = kind === 'inc' ? p.inc : p.exc;
    const other = kind === 'inc' ? p.exc : p.inc;
    for (const z of (p.pinFound || {}).found || []) {
      if (!list.some(x => x.key === z.key)) list.push(slim(z));
      const j = other.findIndex(x => x.key === z.key);
      if (j >= 0) other.splice(j, 1);
    }
    p.verify = null; render(id);
  };
  window.geoPickerRemove = (id, kind, i) => {
    const p = pickers[id];
    (kind === 'inc' ? p.inc : p.exc).splice(i, 1);
    p.verify = null; render(id);
  };
  window.geoPickerOnly = (id, on) => { pickers[id].only = on; pickers[id].verify = null; render(id); };
  window.geoPickerVerify = async id => {
    const p = pickers[id];
    const v = window.GeoPicker.value(id);
    const base = p.opts.getBase ? p.opts.getBase() : { include: '', exclude: '' };
    const include = v.includeOnly ? v.includeExtra : [base.include, v.includeExtra].filter(Boolean).join('||');
    const exclude = [base.exclude, v.excludeExtra].filter(Boolean).join('||');
    if (!include) { p.verify = { ok: false, text: 'Nothing to include — pick a saved location or include some places.' }; return render(id); }
    p.busyVerify = true; render(id);
    try {
      const acct = p.opts.getAccount ? p.opts.getAccount() : '';
      const out = await api('/api/locations/verify-targeting', { method: 'POST', body: JSON.stringify({ account: acct, include, exclude }) });
      if (out.ok) {
        const fmt = n => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n));
        const ex = out.exclude ? ` · excluding ${out.exclude.regions + out.exclude.cities + out.exclude.zips} place(s)` : '';
        p.verify = { ok: true, text: `✓ Meta accepts it — ${fmt(out.lower)}–${fmt(out.upper)} people (${out.account})${ex}` };
      } else {
        p.verify = { ok: false, text: `✗ Meta: ${out.error}` };
      }
    } catch (e) { p.verify = { ok: false, text: `✗ ${e.message}` }; }
    p.busyVerify = false; render(id);
  };
})();
