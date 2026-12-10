/* Location multi-picker: choose one or many saved Locations (e.g. "Tamil Nadu Pin Codes" + "Kerala Pin Codes").
   Value = names joined with "||" (the server merges them). Works on a <select> (include) or a text <input>
   (exclude, which also keeps free text such as "Hyderabad, Mumbai"). */
(function () {
  const meta = {};
  const h = s => (typeof esc === 'function' ? esc(s) : String(s == null ? '' : s));
  const SEP = '||';

  function allLocs() {
    // app.js keeps STATE as a top-level const (not on window)
    const S = (typeof STATE !== 'undefined') ? STATE : window.STATE;
    const list = (S && Array.isArray(S.locations)) ? S.locations : [];
    return list.map(l => ({
      name: l.name,
      pins: (l.geoItems || []).filter(g => g.type === 'zip').length,
      places: l.placesText || '',
      excl: (l.excludeGeoItems || []).length,
      builtIn: !!l.builtIn
    }));
  }
  function split(v) { return String(v || '').split(SEP).map(x => x.trim()).filter(Boolean); }
  function lc(s) { return String(s || '').toLowerCase(); }

  function value(id) {
    const m = meta[id];
    if (!m) return document.getElementById(id)?.value || '';
    return [...m.picked, ...(m.free ? [m.free] : [])].join(SEP);
  }
  function label(id) {
    const m = meta[id];
    const parts = [...m.picked, ...(m.free ? [m.free] : [])];
    if (!parts.length) return m.opts.emptyLabel || 'Choose location(s)…';
    if (parts.length <= 2) return parts.join(' + ');
    return `${parts[0]} + ${parts.length - 1} more`;
  }

  // keep the original field's value in step so existing code (.value) keeps working
  function syncField(id) {
    const m = meta[id];
    const el = document.getElementById(id);
    if (!m || !el) return;
    const v = value(id);
    if (m.kind === 'select') {
      Array.from(el.querySelectorAll('option[data-lm-multi]')).forEach(o => o.remove());
      if (v && !Array.from(el.options).some(o => o.value === v)) {
        const o = document.createElement('option');
        o.value = v; o.textContent = label(id); o.setAttribute('data-lm-multi', '1');
        el.appendChild(o);
      }
      el.value = v;
    } else {
      el.value = v;
    }
  }

  function render(id) {
    const m = meta[id];
    if (!m) return;
    m.wrap.querySelector('[data-lm-label]').textContent = label(id);
    m.wrap.querySelector('[data-lm-count]').textContent = m.picked.length > 1 ? `${m.picked.length} locations` : '';
    const panel = m.wrap.querySelector('[data-lm-panel]');
    if (panel.classList.contains('hidden')) return;
    const q = lc(m.q || '');
    const locs = allLocs().filter(l => !q || lc(l.name).includes(q) || lc(l.places).includes(q));
    const pinLocs = locs.filter(l => l.pins);
    const other = locs.filter(l => !l.pins);
    const row = l => `<label class="flex items-center gap-2 px-2 py-1 rounded hover:bg-slate-50 cursor-pointer">
        <input type="checkbox" ${m.picked.includes(l.name) ? 'checked' : ''} onchange="LocMulti._toggle('${id}', ${h(JSON.stringify(l.name))}, this.checked)">
        <span class="flex-1 truncate">${h(l.name)}${l.builtIn ? '' : ' <span class="text-amber-500">★</span>'}</span>
        <span class="text-[10px] text-slate-400 shrink-0">${l.pins ? `${l.pins} pins` : h(l.places).slice(0, 28)}${l.excl ? ` · −${l.excl}` : ''}</span></label>`;
    panel.querySelector('[data-lm-list]').innerHTML =
      (pinLocs.length ? `<div class="px-2 pt-1 text-[10px] font-bold text-emerald-700 uppercase">Pin code locations (${pinLocs.length})</div>${pinLocs.map(row).join('')}` : '') +
      (other.length ? `<div class="px-2 pt-2 text-[10px] font-bold text-slate-500 uppercase">States, cities & clusters (${other.length})</div>${other.map(row).join('')}` : '') +
      (!locs.length ? '<div class="p-2 text-slate-400">No saved location matches.</div>' : '');
    panel.querySelector('[data-lm-picked]').innerHTML = m.picked.length
      ? m.picked.map((n, i) => `<span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full ${m.kind === 'select' ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'} text-[11px] font-semibold">${h(n)} <button type="button" onclick="LocMulti._remove('${id}', ${i})">✕</button></span>`).join('') + (m.picked.length > 1 ? ` <button type="button" onclick="LocMulti._clear('${id}')" class="text-[11px] text-rose-600 font-semibold">Clear</button>` : '')
      : `<span class="text-[11px] text-slate-400">${m.kind === 'select' ? 'Tick one or more locations below.' : 'Nothing excluded yet.'}</span>`;
  }

  function changed(id) {
    syncField(id);
    render(id);
    const m = meta[id];
    const el = document.getElementById(id);
    if (el) el.dispatchEvent(new Event('change', { bubbles: true }));
    if (m && typeof m.opts.onChange === 'function') m.opts.onChange(value(id));
  }

  function keepOne(id) {
    if (typeof showToast === 'function') showToast('Keep at least one location to target — tick another one first.', 'info');
    render(id);
  }

  window.LocMulti = {
    enhance(id, opts = {}) {
      const el = document.getElementById(id);
      if (!el || meta[id]) return;
      const kind = el.tagName === 'SELECT' ? 'select' : 'input';
      const wrap = document.createElement('div');
      wrap.className = 'relative';
      const tone = kind === 'select' ? 'border-slate-300' : 'border-rose-200';
      wrap.innerHTML = `<button type="button" data-lm-btn class="w-full flex items-center justify-between gap-2 rounded-xl border ${tone} bg-white px-3 py-2 text-sm text-left">
          <span data-lm-label class="truncate"></span><span class="flex items-center gap-1 shrink-0"><span data-lm-count class="text-[10px] font-bold text-emerald-700"></span><span class="text-slate-400">▾</span></span></button>
        <div data-lm-panel class="hidden absolute z-50 mt-1 left-0 right-0 min-w-[18rem] rounded-xl border border-slate-200 bg-white shadow-xl p-2 text-xs text-slate-700 space-y-2">
          <div data-lm-picked class="flex flex-wrap gap-1"></div>
          <input data-lm-q placeholder="Search saved locations…" class="w-full rounded-lg border border-slate-300 px-2 py-1">
          <div data-lm-list class="max-h-64 overflow-auto"></div>
          ${kind === 'input' ? '<input data-lm-free placeholder="Also type other places (e.g. Hyderabad, Mumbai)" class="w-full rounded-lg border border-rose-200 px-2 py-1">' : ''}
          <div class="flex justify-end"><button type="button" data-lm-done class="px-2.5 py-1 rounded bg-slate-800 text-white font-semibold">Done</button></div>
        </div>`;
      el.insertAdjacentElement('afterend', wrap);
      el.style.display = 'none';
      const m = meta[id] = { kind, wrap, opts, picked: [], free: '', q: '' };
      const panel = wrap.querySelector('[data-lm-panel]');
      wrap.querySelector('[data-lm-btn]').addEventListener('click', e => {
        e.stopPropagation();
        document.querySelectorAll('[data-lm-panel],[data-am-panel]').forEach(x => { if (x !== panel) x.classList.add('hidden'); });
        panel.classList.toggle('hidden');
        render(id);
        if (!panel.classList.contains('hidden')) wrap.querySelector('[data-lm-q]').focus();
      });
      panel.addEventListener('click', e => e.stopPropagation());
      wrap.querySelector('[data-lm-q]').addEventListener('input', e => { m.q = e.target.value; render(id); });
      const free = wrap.querySelector('[data-lm-free]');
      if (free) free.addEventListener('change', e => { m.free = e.target.value.trim(); changed(id); });
      wrap.querySelector('[data-lm-done]').addEventListener('click', () => panel.classList.add('hidden'));
      this.set(id, el.value, true);
    },
    value,
    // set from a stored value (e.g. reloading a staged queue item)
    set(id, v, silent) {
      const m = meta[id];
      if (!m) { const el = document.getElementById(id); if (el) el.value = v || ''; return; }
      const names = new Set(allLocs().map(l => l.name));
      const parts = split(v);
      m.picked = parts.filter(p => names.has(p));
      const rest = parts.filter(p => !names.has(p));
      m.free = m.kind === 'input' ? rest.join(', ') : '';
      if (m.kind === 'select' && !m.picked.length && rest.length) m.picked = rest; // unknown name: keep it visible
      const freeEl = m.wrap.querySelector('[data-lm-free]');
      if (freeEl) freeEl.value = m.free;
      if (silent) { syncField(id); render(id); } else changed(id);
    },
    // after the original <select>'s options are rebuilt
    refresh(id) {
      const m = meta[id];
      if (!m) return;
      const el = document.getElementById(id);
      if (m.kind === 'select' && !m.picked.length && el && el.value) m.picked = [el.value];
      syncField(id);
      render(id);
    },
    label(v) { return split(v).join(' + '); },
    _toggle(id, name, on) {
      const m = meta[id];
      if (!on && m.kind === 'select' && m.picked.length === 1 && m.picked[0] === name) return keepOne(id);
      if (on) { if (!m.picked.includes(name)) m.picked.push(name); } else m.picked = m.picked.filter(n => n !== name);
      changed(id);
    },
    _remove(id, i) {
      const m = meta[id];
      if (m.kind === 'select' && m.picked.length === 1) return keepOne(id);
      m.picked.splice(i, 1); changed(id);
    },
    _clear(id) {
      const m = meta[id];
      m.picked = m.kind === 'select' ? m.picked.slice(0, 1) : [];
      changed(id);
    }
  };
  document.addEventListener('click', () => document.querySelectorAll('[data-lm-panel]').forEach(x => x.classList.add('hidden')));
})();
