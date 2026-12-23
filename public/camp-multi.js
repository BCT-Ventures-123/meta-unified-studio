/* Campaign multi-select: turns a Campaign <select> into a searchable checkbox dropdown
   ("All Campaigns" or any subset of campaigns).
   The original <select> stays hidden so existing selectors continue working. */
(function () {
  const sel = {};  // id -> Set of picked campaign IDs (empty = ALL)
  const meta = {};
  const isAllVal = v => !v || v === 'ALL';
  const escHtml = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function optionEntries(id) {
    const el = document.getElementById(id);
    if (!el) return [];
    const seen = new Set();
    const out = [];
    for (const o of Array.from(el.options)) {
      if (isAllVal(o.value) || seen.has(o.value)) continue;
      seen.add(o.value);
      out.push({ value: o.value, text: o.textContent || o.value });
    }
    return out;
  }

  function allLabel(id) {
    const el = document.getElementById(id);
    const first = el && Array.from(el.options).find(o => isAllVal(o.value));
    return (first && first.textContent) || (meta[id] && meta[id].allLabel) || 'All Campaigns';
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
    if (!list.length) return entries.length ? `All Campaigns (${entries.length})` : allLabel(id);
    if (list.length === 1) {
      const hit = entries.find(e => e.value === list[0]);
      return hit ? hit.text : list[0];
    }
    return `${list.length} of ${entries.length} campaigns`;
  }

  function syncSelect(id) {
    const el = document.getElementById(id);
    if (!el) return;
    const list = picked(id);
    if (list.length === 1) el.value = list[0];
    else {
      const defAll = Array.from(el.options).find(o => isAllVal(o.value));
      el.value = defAll ? defAll.value : '';
    }
  }

  function render(id) {
    const m = meta[id];
    if (!m) return;
    const btn = m.wrap.querySelector('[data-cm-btn]');
    if (btn) btn.querySelector('[data-cm-label]').textContent = btnText(id);
    const panel = m.wrap.querySelector('[data-cm-panel]');
    if (!panel || panel.classList.contains('hidden')) return;
    const entries = optionEntries(id);
    const list = picked(id);
    const isAll = !list.length;
    const q = String(m.q || '').trim().toLowerCase();
    const filtered = entries.filter(e => !q || e.value.toLowerCase().includes(q) || e.text.toLowerCase().includes(q));
    panel.querySelector('[data-cm-all]').innerHTML = `
      <label class="flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-slate-50 cursor-pointer font-bold">
        <input type="checkbox" ${isAll ? 'checked' : ''} onchange="CampMulti._all('${id}', this.checked)">
        <span class="truncate">${escHtml(entries.length ? `All Campaigns (${entries.length})` : allLabel(id))}</span>
      </label>`;
    panel.querySelector('[data-cm-list]').innerHTML = filtered.length
      ? filtered.map(e => `
          <label class="flex items-center gap-1.5 px-2 py-1 rounded hover:bg-slate-50 cursor-pointer" title="${escHtml(e.text)}">
            <input type="checkbox" ${!isAll && list.includes(e.value) ? 'checked' : ''} onchange="CampMulti._one('${id}', ${escHtml(JSON.stringify(e.value))}, this.checked)">
            <span class="truncate">${escHtml(e.text)}</span>
          </label>`).join('')
      : '<div class="px-2 py-2 text-slate-400">No campaigns match — scan first to populate campaigns.</div>';
  }

  function changed(id) {
    syncSelect(id);
    render(id);
    const m = meta[id];
    if (m && typeof m.onChange === 'function') m.onChange(CampMulti.list(id));
  }

  window.CampMulti = {
    enhance(id, opts = {}) {
      const el = document.getElementById(id);
      if (!el || meta[id]) return;
      sel[id] = new Set();
      const origCls = String(el.className || '');
      const spanCls = origCls.match(/\b(?:(?:sm|md|lg|xl):)?(?:col-span-\d+|w-full|flex-1|shrink-0)\b/g) || [];
      const wrap = document.createElement('div');
      wrap.className = ['relative', spanCls.length ? spanCls.join(' ') : 'inline-block shrink-0'].join(' ');
      const btnCls = origCls.replace(/\bhidden\b/g, '').replace(/\b(?:(?:sm|md|lg|xl):)?col-span-\d+\b/g, '').trim();
      wrap.innerHTML = `<button type="button" data-cm-btn class="${btnCls} ${spanCls.some(c => /col-span|w-full/.test(c)) ? 'w-full' : ''} inline-flex items-center gap-1.5 min-w-[10.5rem] max-w-[16rem] justify-between"><span data-cm-label class="truncate"></span><span class="text-slate-400 shrink-0">▾</span></button>
        <div data-cm-panel class="hidden absolute z-50 mt-1 left-0 w-80 rounded-xl border border-slate-200 bg-white shadow-xl p-2 text-xs text-slate-700 space-y-1.5">
          <div data-cm-all></div>
          <div class="flex items-center gap-1">
            <input type="text" data-cm-search placeholder="Search campaign name or ID..." class="flex-1 rounded-lg border border-slate-300 px-2 py-1 text-xs outline-none focus:border-indigo-500">
            <button type="button" onclick="CampMulti._pickShown('${id}')" class="px-1.5 py-1 rounded bg-indigo-50 text-indigo-700 text-[10px] font-bold hover:bg-indigo-100" title="Tick all matching search results">Pick</button>
          </div>
          <div data-cm-list class="max-h-56 overflow-y-auto thin-scroll border-t border-slate-100 pt-1 space-y-0.5"></div>
          <div class="border-t border-slate-100 pt-1 flex items-center justify-between">
            <button type="button" onclick="CampMulti._all('${id}', true)" class="px-2 py-0.5 rounded bg-slate-100 text-slate-600 text-[11px] font-semibold">Reset All</button>
            <button type="button" onclick="CampMulti._close('${id}')" class="px-2.5 py-0.5 rounded bg-slate-800 text-white text-[11px] font-semibold">Done</button>
          </div>
        </div>`;
      el.insertAdjacentElement('afterend', wrap);
      el.style.display = 'none';
      meta[id] = { wrap, onChange: opts.onChange, allLabel: opts.allLabel || 'All Campaigns', q: '' };

      wrap.querySelector('[data-cm-btn]').addEventListener('click', e => {
        e.stopPropagation();
        const p = wrap.querySelector('[data-cm-panel]');
        document.querySelectorAll('[data-cm-panel],[data-am-panel],[data-sm-panel]').forEach(x => { if (x !== p) x.classList.add('hidden'); });
        p.classList.toggle('hidden');
        if (!p.classList.contains('hidden')) {
          render(id);
          const inp = wrap.querySelector('[data-cm-search]');
          if (inp) setTimeout(() => inp.focus(), 10);
        }
      });
      wrap.querySelector('[data-cm-panel]').addEventListener('click', e => e.stopPropagation());
      wrap.querySelector('[data-cm-search]').addEventListener('input', e => {
        meta[id].q = e.target.value;
        render(id);
      });
      el.addEventListener('change', () => CampMulti.set(id, isAllVal(el.value) ? [] : [el.value], true));
      const mirror = () => wrap.classList.toggle('hidden', el.classList.contains('hidden'));
      new MutationObserver(mirror).observe(el, { attributes: true, attributeFilter: ['class'] });
      mirror();
      render(id);
    },
    setOptions(id, entries = [], { keepSelection = true } = {}) {
      const el = document.getElementById(id);
      if (!el) return;
      const prevSet = keepSelection && sel[id] ? new Set(sel[id]) : new Set();
      const firstAll = allLabel(id);
      const seen = new Set();
      const uniq = [];
      for (const item of (entries || [])) {
        const v = String(item && item.value != null ? item.value : item || '').trim();
        const l = String((item && item.label) || v).trim();
        if (!v || isAllVal(v) || seen.has(v)) continue;
        seen.add(v);
        uniq.push({ value: v, label: l });
      }
      el.innerHTML = `<option value="ALL">${escHtml(firstAll)}</option>`
        + uniq.map(u => `<option value="${escHtml(u.value)}">${escHtml(u.label)}</option>`).join('');
      if (prevSet.size) {
        const kept = uniq.map(u => u.value).filter(v => prevSet.has(v));
        sel[id] = kept.length && kept.length < uniq.length ? new Set(kept) : new Set();
      } else {
        sel[id] = new Set();
      }
      syncSelect(id);
      render(id);
    },
    list(id) {
      if (!meta[id]) {
        const v = document.getElementById(id)?.value || 'ALL';
        return isAllVal(v) ? ['ALL'] : [v];
      }
      const l = picked(id);
      return l.length ? l : ['ALL'];
    },
    has(id, campaignId) {
      const l = this.list(id);
      if (l.includes('ALL')) return true;
      return l.includes(String(campaignId || ''));
    },
    set(id, list, silent) {
      const clean = (list || []).filter(v => !isAllVal(v)).map(String);
      if (!meta[id]) {
        const el = document.getElementById(id);
        if (el) el.value = clean[0] || 'ALL';
        return;
      }
      sel[id] = new Set(clean);
      if (silent) { syncSelect(id); render(id); } else changed(id);
    },
    refresh(id) { if (meta[id]) render(id); },
    _all(id, on) {
      const all = optionEntries(id).map(o => o.value);
      sel[id] = on ? new Set() : (all.length ? new Set([all[0]]) : new Set());
      changed(id);
    },
    _pickShown(id) {
      const m = meta[id];
      const q = String((m && m.q) || '').trim().toLowerCase();
      const entries = optionEntries(id);
      const shown = entries.filter(e => !q || e.value.toLowerCase().includes(q) || e.text.toLowerCase().includes(q)).map(e => e.value);
      if (!shown.length) return;
      sel[id] = shown.length >= entries.length ? new Set() : new Set(shown);
      changed(id);
    },
    _one(id, val, on) {
      const all = optionEntries(id).map(o => o.value);
      let s = picked(id).length ? new Set(picked(id)) : new Set(all);
      if (on) s.add(val); else s.delete(val);
      if (!s.size) { sel[id] = new Set(); }
      else sel[id] = s.size === all.length ? new Set() : s;
      changed(id);
    },
    _close(id) { meta[id] && meta[id].wrap.querySelector('[data-cm-panel]').classList.add('hidden'); }
  };
  document.addEventListener('click', () => document.querySelectorAll('[data-cm-panel]').forEach(x => x.classList.add('hidden')));
})();
