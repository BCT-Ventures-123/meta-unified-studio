/* State multi-select: turns any State <select> into a checkbox dropdown
   ("All States" or any combination such as "Maharashtra + Gujarat").
   The original <select> stays hidden so existing selectors continue working. */
(function () {
  const sel = {};
  const meta = {};
  const isAllVal = v => v === '' || v === 'ALL' || v === 'ALL_OTHER';
  const escHtml = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function optionEntries(id) {
    const el = document.getElementById(id);
    if (!el) return [];
    const seen = new Set();
    const out = [];
    for (const o of Array.from(el.options)) {
      if (!o.value || isAllVal(o.value) || seen.has(o.value)) continue;
      seen.add(o.value);
      out.push({ value: o.value, text: o.textContent || o.value });
    }
    return out;
  }

  function allLabel(id) {
    const el = document.getElementById(id);
    if (!el) return 'All States';
    const first = Array.from(el.options).find(o => isAllVal(o.value));
    return (first && first.textContent) || meta[id]?.allLabel || 'All States';
  }

  function picked(id) {
    const all = optionEntries(id).map(o => o.value);
    const s = sel[id] || new Set();
    const list = all.filter(v => s.has(v));
    return (list.length && list.length < all.length) ? list : [];
  }

  function btnText(id) {
    const list = picked(id);
    const entries = optionEntries(id);
    if (!list.length) return allLabel(id);
    if (list.length <= 2) return list.join(' + ');
    return `${list.length} of ${entries.length} states`;
  }

  function syncSelect(id) {
    const el = document.getElementById(id);
    if (!el) return;
    const list = picked(id);
    if (list.length === 1) {
      el.value = list[0];
    } else {
      const defAll = Array.from(el.options).find(o => isAllVal(o.value));
      el.value = defAll ? defAll.value : '';
    }
  }

  function render(id) {
    const m = meta[id];
    if (!m) return;
    const btn = m.wrap.querySelector('[data-sm-btn]');
    if (btn) btn.querySelector('[data-sm-label]').textContent = btnText(id);
    const panel = m.wrap.querySelector('[data-sm-panel]');
    if (!panel || panel.classList.contains('hidden')) return;
    const entries = optionEntries(id);
    const list = picked(id);
    const isAll = !list.length;
    const q = String(m.q || '').trim().toLowerCase();
    const filtered = entries.filter(e => !q || e.value.toLowerCase().includes(q) || e.text.toLowerCase().includes(q));
    panel.querySelector('[data-sm-all]').innerHTML = `
      <label class="flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-slate-50 cursor-pointer font-bold">
        <input type="checkbox" ${isAll ? 'checked' : ''} onchange="StateMulti._all('${id}', this.checked)"> <span class="truncate">${escHtml(allLabel(id))}</span>
      </label>`;
    panel.querySelector('[data-sm-list]').innerHTML = filtered.length
      ? filtered.map(e => `
          <label class="flex items-center gap-1.5 px-2 py-1 rounded hover:bg-slate-50 cursor-pointer">
            <input type="checkbox" ${!isAll && list.includes(e.value) ? 'checked' : ''} onchange="StateMulti._one('${id}', ${escHtml(JSON.stringify(e.value))}, this.checked)">
            <span class="truncate">${escHtml(e.text)}</span>
          </label>`).join('')
      : '<div class="px-2 py-2 text-slate-400">No states loaded yet.</div>';
  }

  function changed(id) {
    syncSelect(id);
    render(id);
    const m = meta[id];
    if (m && typeof m.onChange === 'function') m.onChange(StateMulti.list(id));
  }

  window.StateMulti = {
    enhance(id, opts = {}) {
      const el = document.getElementById(id);
      if (!el || meta[id]) return;
      sel[id] = new Set();
      const origCls = String(el.className || '');
      const spanCls = origCls.match(/\b(?:(?:sm|md|lg|xl):)?(?:col-span-\d+|w-full|flex-1|shrink-0)\b/g) || [];
      const wrap = document.createElement('div');
      wrap.className = ['relative', spanCls.length ? spanCls.join(' ') : 'inline-block shrink-0'].join(' ');
      const btnCls = origCls.replace(/\bhidden\b/g, '').replace(/\b(?:(?:sm|md|lg|xl):)?col-span-\d+\b/g, '').trim();
      wrap.innerHTML = `<button type="button" data-sm-btn class="${btnCls} ${spanCls.some(c => /col-span|w-full/.test(c)) ? 'w-full' : ''} inline-flex items-center gap-1.5 min-w-[8.5rem] justify-between"><span data-sm-label class="truncate"></span><span class="text-slate-400 shrink-0">▾</span></button>
        <div data-sm-panel class="hidden absolute z-50 mt-1 left-0 w-64 rounded-xl border border-slate-200 bg-white shadow-xl p-2 text-xs text-slate-700 space-y-1.5">
          <div data-sm-all></div>
          <input data-sm-q type="text" placeholder="Search state..." class="w-full rounded-lg border border-slate-300 px-2 py-1 text-xs outline-none focus:border-indigo-500" />
          <div data-sm-list class="border-t border-slate-100 pt-1 max-h-56 overflow-y-auto space-y-0.5"></div>
          <div class="border-t border-slate-100 pt-1 px-1 flex items-center justify-between gap-2">
            <button type="button" onclick="StateMulti._all('${id}', true)" class="text-[11px] font-semibold text-indigo-600 hover:underline">Reset All</button>
            <button type="button" onclick="StateMulti._close('${id}')" class="px-2.5 py-0.5 rounded bg-slate-800 text-white text-[11px] font-semibold">Done</button>
          </div>
        </div>`;
      el.insertAdjacentElement('afterend', wrap);
      el.style.display = 'none';
      meta[id] = { wrap, onChange: opts.onChange, allLabel: opts.allLabel || 'All States', q: '' };
      const panel = wrap.querySelector('[data-sm-panel]');
      wrap.querySelector('[data-sm-btn]').addEventListener('click', e => {
        e.stopPropagation();
        document.querySelectorAll('[data-sm-panel],[data-am-panel],[data-lm-panel]').forEach(x => { if (x !== panel) x.classList.add('hidden'); });
        panel.classList.toggle('hidden');
        render(id);
        if (!panel.classList.contains('hidden')) wrap.querySelector('[data-sm-q]').focus();
      });
      panel.addEventListener('click', e => e.stopPropagation());
      wrap.querySelector('[data-sm-q]').addEventListener('input', e => { meta[id].q = e.target.value; render(id); });
      el.addEventListener('change', () => StateMulti.set(id, isAllVal(el.value) ? [] : [el.value], true));
      const mirror = () => wrap.classList.toggle('hidden', el.classList.contains('hidden'));
      new MutationObserver(mirror).observe(el, { attributes: true, attributeFilter: ['class'] });
      mirror();
      render(id);
    },
    list(id) {
      if (!meta[id]) {
        const v = document.getElementById(id)?.value || 'ALL';
        return isAllVal(v) ? [] : [v];
      }
      return picked(id);
    },
    has(id, stateName) {
      const l = this.list(id);
      if (!l.length) return true;
      const sn = String(stateName || 'Unmapped').trim();
      return l.includes(sn);
    },
    set(id, list, silent) {
      if (!meta[id]) { const el = document.getElementById(id); if (el) el.value = (list && list[0]) || 'ALL'; return; }
      sel[id] = new Set((list || []).filter(v => v && !isAllVal(v)));
      if (silent) { syncSelect(id); render(id); } else changed(id);
    },
    refresh(id) {
      if (!meta[id]) return;
      const valid = new Set(optionEntries(id).map(o => o.value));
      sel[id] = new Set(Array.from(sel[id] || []).filter(v => valid.has(v)));
      const btn = meta[id].wrap.querySelector('[data-sm-btn]');
      if (btn) btn.querySelector('[data-sm-label]').textContent = btnText(id);
      render(id);
    },
    _all(id, on) {
      sel[id] = on ? new Set() : (optionEntries(id)[0] ? new Set([optionEntries(id)[0].value]) : new Set());
      changed(id);
    },
    _one(id, val, on) {
      const entries = optionEntries(id).map(o => o.value);
      const s = new Set(picked(id));
      if (on) s.add(val); else s.delete(val);
      sel[id] = (!s.size || s.size >= entries.length) ? new Set() : s;
      changed(id);
    },
    _close(id) { meta[id] && meta[id].wrap.querySelector('[data-sm-panel]').classList.add('hidden'); }
  };
  document.addEventListener('click', () => document.querySelectorAll('[data-sm-panel]').forEach(x => x.classList.add('hidden')));
})();
