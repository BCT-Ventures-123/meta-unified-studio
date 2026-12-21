/* IG multi-picker: choose one or many saved IG Presets (e.g. "IG 16" + "IG 18" -> "IG 16+IG 18").
   Backend resolveIGTargeting & naming already split on "+" and merge all interest keywords cleanly. */
(function () {
  const meta = {};
  const h = s => (typeof esc === 'function' ? esc(s) : String(s == null ? '' : s));
  const SEP = '+';

  function allIgs() {
    const S = (typeof STATE !== 'undefined') ? STATE : window.STATE;
    const list = (S && Array.isArray(S.igPresets)) ? S.igPresets : [];
    return list.map(ig => ({
      name: String(ig.name || '').trim(),
      notes: String(ig.notes || '').trim(),
      keywords: Array.isArray(ig.keywords) ? ig.keywords.join(', ') : String(ig.keywords || ''),
      isBroad: /^broad/i.test(String(ig.name || '').trim())
    })).filter(x => x.name);
  }

  function split(v) { return String(v || '').split(SEP).map(x => x.trim()).filter(Boolean); }
  function lc(s) { return String(s || '').toLowerCase(); }
  function normKey(s) { return lc(s).replace(/^ig\s*[-_]?\s*/i, '').replace(/\s+/g, ''); }

  function value(id) {
    const m = meta[id];
    if (!m) return document.getElementById(id)?.value || '';
    return m.picked.join(SEP);
  }

  function label(id) {
    const m = meta[id];
    const parts = m ? m.picked : [];
    if (!parts.length) return (m && m.opts.emptyLabel) || 'Choose IG(s)…';
    if (parts.length <= 3) return parts.join(' + ');
    return `${parts[0]} + ${parts[1]} + ${parts.length - 2} more`;
  }

  // Keep the underlying <select>.value synchronized so existing code reading el.value works transparently
  function syncField(id) {
    const m = meta[id];
    const el = document.getElementById(id);
    if (!m || !el) return;
    const v = value(id);
    Array.from(el.querySelectorAll('option[data-im-multi]')).forEach(o => o.remove());
    if (v && !Array.from(el.options).some(o => o.value === v)) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = label(id);
      o.setAttribute('data-im-multi', '1');
      el.appendChild(o);
    }
    el.value = v;
  }

  function render(id) {
    const m = meta[id];
    if (!m) return;
    const lblEl = m.wrap.querySelector('[data-im-label]');
    const cntEl = m.wrap.querySelector('[data-im-count]');
    if (lblEl) lblEl.textContent = label(id);
    if (cntEl) cntEl.textContent = m.picked.length > 1 ? `${m.picked.length} IGs` : '';
    const panel = m.wrap.querySelector('[data-im-panel]');
    if (!panel || panel.classList.contains('hidden')) return;

    const q = lc(m.q || '');
    const igs = allIgs().filter(ig => !q || lc(ig.name).includes(q) || lc(ig.notes).includes(q) || lc(ig.keywords).includes(q));
    const pickedSet = new Set(m.picked.map(lc));

    panel.querySelector('[data-im-list]').innerHTML = igs.length
      ? igs.map(ig => {
        const checked = pickedSet.has(lc(ig.name));
        const kwText = ig.keywords ? ig.keywords : (ig.isBroad ? 'No interest restrictions' : '');
        return `<label class="flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-slate-50 cursor-pointer">
          <input type="checkbox" ${checked ? 'checked' : ''} onchange="IgMulti._toggle('${id}', ${h(JSON.stringify(ig.name))}, this.checked)" class="rounded border-slate-300" />
          <div class="min-w-0 flex-1">
            <div class="font-semibold text-slate-800 truncate">${h(ig.name)}${ig.notes ? ` <span class="font-normal text-slate-500">— ${h(ig.notes)}</span>` : ''}</div>
            ${kwText ? `<div class="text-[10px] text-slate-400 truncate">${h(kwText)}</div>` : ''}
          </div>
        </label>`;
      }).join('')
      : '<div class="p-2 text-slate-400">No IG preset matches.</div>';

    panel.querySelector('[data-im-picked]').innerHTML = m.picked.length
      ? m.picked.map((n, i) => `<span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-indigo-100 text-indigo-800 text-[11px] font-semibold">${h(n)} <button type="button" onclick="IgMulti._remove('${id}', ${i})">✕</button></span>`).join('')
        + (m.picked.length > 1 ? ` <button type="button" onclick="IgMulti._clear('${id}')" class="text-[11px] text-rose-600 font-semibold">Reset to 1</button>` : '')
      : '<span class="text-[11px] text-slate-400">Tick one or more IGs below.</span>';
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
    if (typeof showToast === 'function') showToast('Keep at least one IG selected — tick another one first.', 'info');
    render(id);
  }

  window.IgMulti = {
    enhance(id, opts = {}) {
      const el = document.getElementById(id);
      if (!el) return;
      if (meta[id]) {
        // If DOM select was replaced (e.g. dynamic multi-camp rows), clean old wrapper first
        if (!meta[id].wrap.isConnected || el.nextElementSibling !== meta[id].wrap) {
          this.destroy(id);
        } else {
          return;
        }
      }
      const wrap = document.createElement('div');
      wrap.className = 'relative';
      const padCls = opts.compact ? 'px-2.5 py-1.5 text-xs rounded-lg' : 'px-3 py-2 text-sm rounded-xl';
      wrap.innerHTML = `<button type="button" data-im-btn class="w-full flex items-center justify-between gap-2 border border-slate-300 bg-white ${padCls} text-left">
          <span data-im-label class="truncate font-medium text-slate-800"></span>
          <span class="flex items-center gap-1 shrink-0"><span data-im-count class="text-[10px] font-bold text-indigo-700"></span><span class="text-slate-400">▾</span></span>
        </button>
        <div data-im-panel class="hidden absolute z-50 mt-1 left-0 right-0 min-w-[18rem] rounded-xl border border-slate-200 bg-white shadow-xl p-2 text-xs text-slate-700 space-y-2">
          <div data-im-picked class="flex flex-wrap gap-1"></div>
          <input data-im-q placeholder="Search IG name, notes, or keyword…" class="w-full rounded-lg border border-slate-300 px-2 py-1 outline-none focus:border-indigo-500" />
          <div data-im-list class="max-h-64 overflow-auto divide-y divide-slate-50"></div>
          <div class="flex items-center justify-between gap-2 pt-1 border-t border-slate-100">
            <span class="text-[10px] text-slate-400">Tick multiple IGs to combine interests</span>
            <button type="button" data-im-done class="px-2.5 py-1 rounded bg-slate-800 text-white font-semibold">Done</button>
          </div>
        </div>`;
      el.insertAdjacentElement('afterend', wrap);
      el.style.display = 'none';
      const m = meta[id] = { wrap, opts, picked: [], q: '' };
      const panel = wrap.querySelector('[data-im-panel]');
      wrap.querySelector('[data-im-btn]').addEventListener('click', e => {
        e.stopPropagation();
        document.querySelectorAll('[data-lm-panel],[data-am-panel],[data-im-panel]').forEach(x => { if (x !== panel) x.classList.add('hidden'); });
        panel.classList.toggle('hidden');
        render(id);
        if (!panel.classList.contains('hidden')) wrap.querySelector('[data-im-q]').focus();
      });
      panel.addEventListener('click', e => e.stopPropagation());
      wrap.querySelector('[data-im-q]').addEventListener('input', e => { m.q = e.target.value; render(id); });
      wrap.querySelector('[data-im-done]').addEventListener('click', () => panel.classList.add('hidden'));
      this.set(id, el.value, true);
    },
    destroy(id) {
      const m = meta[id];
      if (!m) return;
      if (m.wrap && m.wrap.parentNode) m.wrap.parentNode.removeChild(m.wrap);
      const el = document.getElementById(id);
      if (el) el.style.display = '';
      delete meta[id];
    },
    value,
    set(id, v, silent) {
      const m = meta[id];
      if (!m) { const el = document.getElementById(id); if (el) el.value = v || ''; return; }
      const list = allIgs();
      const byNorm = new Map(list.map(x => [normKey(x.name), x.name]));
      const byExact = new Map(list.map(x => [lc(x.name), x.name]));
      const seen = new Set();
      const resolved = [];
      for (const part of split(v)) {
        const hit = byExact.get(lc(part)) || byNorm.get(normKey(part)) || part;
        const k = lc(hit);
        if (hit && !seen.has(k)) { seen.add(k); resolved.push(hit); }
      }
      if (!resolved.length && list.length) resolved.push(list[0].name);
      m.picked = resolved;
      if (silent) { syncField(id); render(id); } else changed(id);
    },
    refresh(id) {
      const m = meta[id];
      if (!m) return;
      const el = document.getElementById(id);
      if (!m.picked.length && el && el.value) m.picked = split(el.value);
      syncField(id);
      render(id);
    },
    _toggle(id, name, on) {
      const m = meta[id];
      if (!m) return;
      const isBroad = /^broad/i.test(String(name || '').trim());
      if (!on && m.picked.length === 1 && lc(m.picked[0]) === lc(name)) return keepOne(id);
      if (on) {
        if (isBroad) {
          m.picked = [name];
        } else {
          m.picked = m.picked.filter(x => !/^broad/i.test(String(x || '').trim()));
          if (!m.picked.some(x => lc(x) === lc(name))) m.picked.push(name);
        }
      } else {
        m.picked = m.picked.filter(n => lc(n) !== lc(name));
      }
      changed(id);
    },
    _remove(id, i) {
      const m = meta[id];
      if (!m) return;
      if (m.picked.length === 1) return keepOne(id);
      m.picked.splice(i, 1);
      changed(id);
    },
    _clear(id) {
      const m = meta[id];
      if (!m) return;
      m.picked = m.picked.slice(0, 1);
      changed(id);
    }
  };

  document.addEventListener('click', () => document.querySelectorAll('[data-im-panel]').forEach(x => x.classList.add('hidden')));
})();
