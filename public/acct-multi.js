/* Account multi-select: turns an account <select> (options ALL + MA1…FA5) into
   a checkbox dropdown — "All 8 accounts" or any mix such as MA2 + MA3.
   The original <select> stays (hidden) so existing code and preserveSelect keep working. */
(function () {
  const sel = {}; // id -> Set of picked names (empty set = ALL)
  const meta = {};

  function names(id) {
    const el = document.getElementById(id);
    if (!el) return [];
    return Array.from(el.options).map(o => o.value).filter(v => v && v !== 'ALL' && /^[A-Z]{2}\d+$/.test(v));
  }
  function picked(id) {
    const all = names(id);
    const s = sel[id] || new Set();
    const list = all.filter(n => s.has(n));
    return list.length && list.length < all.length ? list : [];
  }
  function label(id) {
    const list = picked(id);
    const all = names(id);
    if (!list.length) return `All ${all.length} accounts`;
    if (list.length <= 3) return list.join(' + ');
    return `${list.length} of ${all.length} accounts`;
  }
  // keep the hidden <select> value in step: ALL, the single name, or ALL for mixes (code then calls AcctMulti.list)
  function syncSelect(id) {
    const el = document.getElementById(id);
    if (!el) return;
    const list = picked(id);
    if (list.length === 1) {
      el.value = list[0];
    } else {
      const defAll = Array.from(el.options).find(o => o.value === 'ALL' || o.value === '');
      el.value = defAll ? defAll.value : 'ALL';
    }
  }
  function render(id) {
    const m = meta[id];
    if (!m) return;
    const btn = m.wrap.querySelector('[data-am-btn]');
    btn.querySelector('[data-am-label]').textContent = label(id);
    const panel = m.wrap.querySelector('[data-am-panel]');
    const all = names(id);
    const list = picked(id);
    const isAll = !list.length;
    panel.innerHTML = `
      <label class="flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-slate-50 cursor-pointer font-bold">
        <input type="checkbox" ${isAll ? 'checked' : ''} onchange="AcctMulti._all('${id}', this.checked)"> All ${all.length} accounts</label>
      <div class="flex gap-1 px-2 pb-1">
        <button type="button" onclick="AcctMulti._group('${id}','MA')" class="px-1.5 py-0.5 rounded bg-slate-100 text-[10px] font-bold">MA only</button>
        <button type="button" onclick="AcctMulti._group('${id}','FA')" class="px-1.5 py-0.5 rounded bg-slate-100 text-[10px] font-bold">FA only</button>
      </div>
      <div class="border-t border-slate-100 pt-1 grid grid-cols-2 gap-x-1">${all.map(n => `
        <label class="flex items-center gap-1.5 px-2 py-1 rounded hover:bg-slate-50 cursor-pointer"><input type="checkbox" ${isAll || list.includes(n) ? 'checked' : ''} onchange="AcctMulti._one('${id}', '${n}', this.checked)"> ${n}</label>`).join('')}</div>
      <div class="border-t border-slate-100 mt-1 pt-1 px-2 flex justify-end"><button type="button" onclick="AcctMulti._close('${id}')" class="px-2 py-0.5 rounded bg-slate-800 text-white text-[11px] font-semibold">Done</button></div>`;
  }
  function changed(id) {
    syncSelect(id);
    render(id);
    const m = meta[id];
    if (m && typeof m.onChange === 'function') m.onChange(AcctMulti.list(id));
  }

  window.AcctMulti = {
    // opts.onChange(list) runs after every change
    enhance(id, opts = {}) {
      const el = document.getElementById(id);
      if (!el || meta[id]) return;
      sel[id] = new Set();
      const origCls = String(el.className || '');
      const spanCls = origCls.match(/\b(?:(?:sm|md|lg|xl):)?(?:col-span-\d+|w-full|flex-1|shrink-0)\b/g) || [];
      const wrap = document.createElement('div');
      wrap.className = ['relative', spanCls.length ? spanCls.join(' ') : 'inline-block shrink-0'].join(' ');
      const btnCls = origCls.replace(/\bhidden\b/g, '').replace(/\b(?:(?:sm|md|lg|xl):)?col-span-\d+\b/g, '').trim();
      const minWCls = spanCls.some(c => /col-span|w-full/.test(c)) ? 'w-full' : (/\bacct-compact\b/.test(origCls) ? 'min-w-[6.25rem]' : 'min-w-[9rem]');
      wrap.innerHTML = `<button type="button" data-am-btn class="${btnCls} ${minWCls} inline-flex items-center gap-1.5 justify-between"><span data-am-label class="truncate"></span><span class="text-slate-400 shrink-0">▾</span></button>
        <div data-am-panel class="hidden absolute z-50 mt-1 left-0 w-56 rounded-xl border border-slate-200 bg-white shadow-lg p-1.5 text-xs text-slate-700"></div>`;
      el.insertAdjacentElement('afterend', wrap);
      el.style.display = 'none';
      meta[id] = { wrap, onChange: opts.onChange };
      wrap.querySelector('[data-am-btn]').addEventListener('click', e => {
        e.stopPropagation();
        const p = wrap.querySelector('[data-am-panel]');
        document.querySelectorAll('[data-am-panel]').forEach(x => { if (x !== p) x.classList.add('hidden'); });
        render(id);
        p.classList.toggle('hidden');
      });
      wrap.querySelector('[data-am-panel]').addEventListener('click', e => e.stopPropagation());
      // the hidden select can still be set by code (e.g. jump from another tab)
      el.addEventListener('change', () => AcctMulti.set(id, el.value === 'ALL' ? [] : [el.value], true));
      // code that hides/shows the old select (class "hidden") now hides/shows the new button
      const mirror = () => wrap.classList.toggle('hidden', el.classList.contains('hidden'));
      new MutationObserver(mirror).observe(el, { attributes: true, attributeFilter: ['class'] });
      mirror();
      render(id);
    },
    // ['ALL'] or the picked names — ready for the API's `accounts` field
    list(id) {
      if (!meta[id]) {
        const v = document.getElementById(id)?.value || 'ALL';
        return [v];
      }
      const l = picked(id);
      return l.length ? l : ['ALL'];
    },
    has(id, accountName) {
      const l = this.list(id);
      if (l.includes('ALL')) return true;
      return l.some(n => String(accountName || '').toUpperCase().includes(n));
    },
    label(id) { return meta[id] ? label(id) : (document.getElementById(id)?.value || 'ALL'); },
    set(id, list, silent) {
      if (!meta[id]) { const el = document.getElementById(id); if (el) el.value = (list && list[0]) || 'ALL'; return; }
      sel[id] = new Set((list || []).filter(n => n && n !== 'ALL'));
      if (silent) { syncSelect(id); render(id); } else changed(id);
    },
    refresh(id) { if (meta[id]) render(id); },
    _all(id, on) { sel[id] = new Set(); if (!on) sel[id] = new Set([names(id)[0]]); changed(id); },
    _group(id, prefix) { sel[id] = new Set(names(id).filter(n => n.startsWith(prefix))); changed(id); },
    _one(id, n, on) {
      const all = names(id);
      let s = picked(id).length ? new Set(picked(id)) : new Set(all);
      if (on) s.add(n); else s.delete(n);
      if (!s.size) { if (typeof showToast === 'function') showToast('Keep at least 1 account ticked', 'info'); s.add(n); }
      sel[id] = s.size === all.length ? new Set() : s;
      changed(id);
    },
    _close(id) { meta[id] && meta[id].wrap.querySelector('[data-am-panel]').classList.add('hidden'); }
  };
  document.addEventListener('click', () => document.querySelectorAll('[data-am-panel]').forEach(x => x.classList.add('hidden')));
})();
