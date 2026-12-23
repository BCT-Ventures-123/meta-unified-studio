/* Activity Logs tab — one separate, persistent, downloadable log per task. */
(function () {
  const LOG_STATE = {
    cat: localStorage.getItem('actlog_cat') || 'launch',
    categories: [],
    summary: {},
    items: [],
    total: 0,
    sortAsc: false,
    searchTimer: null,
    liveTimer: null
  };

  const STATUS_STYLE = {
    SUCCESS: 'bg-emerald-100 text-emerald-800',
    FAILED: 'bg-rose-100 text-rose-800',
    'DRY RUN': 'bg-violet-100 text-violet-800',
    WARNING: 'bg-amber-100 text-amber-800',
    INFO: 'bg-slate-100 text-slate-700'
  };

  const h = s => (typeof esc === 'function' ? esc(s) : String(s == null ? '' : s));

  function fmtIst(iso) {
    try {
      return new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    } catch { return iso; }
  }

  function filterParams(extra = {}) {
    const p = new URLSearchParams();
    p.set('cat', extra.cat || LOG_STATE.cat);
    const acctList = window.AcctMulti ? AcctMulti.list('actLogAccount') : [document.getElementById('actLogAccount')?.value || 'ALL'];
    const acct = acctList.includes('ALL') ? 'ALL' : acctList.join(',');
    const status = document.getElementById('actLogStatus')?.value || 'ALL';
    const kind = document.getElementById('actLogKind')?.value || 'all';
    const since = document.getElementById('actLogSince')?.value || '';
    const until = document.getElementById('actLogUntil')?.value || '';
    const q = document.getElementById('actLogSearch')?.value || '';
    if (acct !== 'ALL') p.set('account', acct);
    if (status !== 'ALL') p.set('status', status);
    if (kind !== 'all') p.set('kind', kind);
    if (since) p.set('since', since);
    if (until) p.set('until', until);
    if (q.trim()) p.set('q', q.trim());
    Object.entries(extra).forEach(([k, v]) => { if (k !== 'cat' && v != null) p.set(k, v); });
    return p;
  }

  function renderTabs() {
    const wrap = document.getElementById('activityLogTabs');
    if (!wrap) return;
    wrap.innerHTML = LOG_STATE.categories.map(c => {
      const s = LOG_STATE.summary[c.key] || {};
      const active = c.key === LOG_STATE.cat;
      const fail = s.failed ? `<span class="ml-1 px-1 rounded bg-rose-500 text-white text-[9px]">${s.failed}</span>` : '';
      return `<button onclick="selectActivityLogCat('${c.key}')" class="px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition ${active ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'}">${h(c.label)} <span class="opacity-60">(${s.count || 0})</span>${fail}</button>`;
    }).join('');
  }

  function renderAccountFilter() {
    const sel = document.getElementById('actLogAccount');
    if (!sel) return;
    if (!sel.options.length) {
      const names = (typeof STATE !== 'undefined' && STATE.accounts && STATE.accounts.length)
        ? STATE.accounts.map(a => a.name)
        : ['MA1', 'MA2', 'MA3', 'MA4', 'FA1', 'FA2', 'FA3', 'FA5'];
      sel.innerHTML = ['ALL', ...names].map(n => `<option value="${h(n)}">${n === 'ALL' ? 'All accounts' : h(n)}</option>`).join('');
    }
    if (window.AcctMulti) {
      AcctMulti.enhance('actLogAccount', { onChange: () => loadActivityLogs() });
      AcctMulti.refresh('actLogAccount');
    }
  }

  function renderRows() {
    const body = document.getElementById('actLogBody');
    if (!body) return;
    const rows = LOG_STATE.sortAsc ? [...LOG_STATE.items].reverse() : LOG_STATE.items;
    if (!rows.length) {
      body.innerHTML = '<tr><td colspan="7" class="p-6 text-center text-slate-400">No log entries for these filters yet.</td></tr>';
      return;
    }
    body.innerHTML = rows.map(it => {
      const what = it.kind === 'line'
        ? `<span class="text-slate-700">${h(it.msg)}</span>`
        : `<div class="font-semibold text-slate-800">${h(it.action)}</div><div class="text-slate-500">${h([it.campaign, it.adset].filter(Boolean).join(' › ') || it.target)}</div>${it.targetId ? `<div class="text-[10px] text-slate-400">${h(it.targetId)}</div>` : ''}`;
      const change = it.from || it.to
        ? `<span class="whitespace-nowrap">${h(it.from)} → <strong>${h(it.to)}</strong></span>`
        : h(it.change);
      const detail = [it.detail, it.error ? `<span class="text-rose-700">${h(it.error)}</span>` : ''].filter(Boolean);
      const origin = it.origin && LOG_STATE.cat === 'errors' ? `<div class="text-[10px] text-slate-400">${h((LOG_STATE.categories.find(c => c.key === it.origin) || {}).label || it.origin)}</div>` : '';
      return `<tr class="border-t border-slate-100 align-top ${it.status === 'FAILED' ? 'bg-rose-50/40' : ''}">
        <td class="p-2 whitespace-nowrap text-slate-500">${h(fmtIst(it.at))}</td>
        <td class="p-2"><span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${STATUS_STYLE[it.status] || STATUS_STYLE.INFO}">${h(it.status)}</span>${origin}</td>
        <td class="p-2 font-semibold">${h(it.account)}</td>
        <td class="p-2 text-slate-500">${h(it.user)}</td>
        <td class="p-2 min-w-[240px]">${what}</td>
        <td class="p-2">${change}</td>
        <td class="p-2 min-w-[200px] text-slate-600">${detail.map(d => (d.startsWith('<span') ? d : h(d))).join('<br>')}</td>
      </tr>`;
    }).join('');
  }

  async function loadSummary() {
    try {
      const d = await api('/api/activity-logs/summary');
      LOG_STATE.categories = d.categories.map(c => ({ key: c.key, label: c.label }));
      LOG_STATE.summary = Object.fromEntries(d.categories.map(c => [c.key, c]));
      renderTabs();
      const perm = document.getElementById('permCsvInfo');
      if (perm && Array.isArray(d.permanentCsv)) {
        const bytes = d.permanentCsv.reduce((s, f) => s + (f.bytes || 0), 0);
        perm.textContent = d.permanentCsv.length ? `(${d.permanentCsv.length} month${d.permanentCsv.length > 1 ? 's' : ''} · ${bytes > 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB'})` : '';
      }
      const note = document.getElementById('logsStorageNote');
      if (note && d.storage) {
        const st = d.storage;
        note.classList.remove('hidden');
        if (st.persistent) {
          note.className = 'mt-1 text-[11px] font-semibold px-2 py-1 rounded-lg bg-emerald-50 text-emerald-800';
          note.textContent = '✓ Saved on permanent storage — logs stay after every deploy / update.';
        } else if (st.onRailway) {
          note.className = 'mt-1 text-[11px] font-semibold px-2 py-1 rounded-lg bg-rose-50 text-rose-700';
          note.textContent = '⚠ Logs are on a temporary disk — every deploy / update wipes them. Attach a Railway Volume to this service to keep them.';
        } else {
          note.className = 'mt-1 text-[11px] font-semibold px-2 py-1 rounded-lg bg-slate-100 text-slate-600';
          note.textContent = 'Saved in this computer\'s data folder.';
        }
      }
    } catch {}
  }

  async function loadActivityLogs() {
    try {
      const d = await api(`/api/activity-logs?${filterParams({ limit: 1000 }).toString()}`);
      LOG_STATE.items = d.items || [];
      LOG_STATE.total = d.total || 0;
      if (!LOG_STATE.categories.length && d.categories) LOG_STATE.categories = d.categories;
      const meta = document.getElementById('actLogMeta');
      if (meta) meta.textContent = `Showing ${LOG_STATE.items.length} of ${LOG_STATE.total} matching entries${LOG_STATE.total > LOG_STATE.items.length ? ' — download to get all of them' : ''}.`;
      renderRows();
      loadSummary();
    } catch (e) {
      if (typeof showErrorBanner === 'function') showErrorBanner(e.message);
    }
  }

  window.loadActivityLogs = loadActivityLogs;

  window.initActivityLogsView = function () {
    renderAccountFilter();
    loadSummary().then(loadActivityLogs);
  };

  window.selectActivityLogCat = function (cat) {
    LOG_STATE.cat = cat;
    try { localStorage.setItem('actlog_cat', cat); } catch {}
    renderTabs();
    loadActivityLogs();
  };

  window.onActivityLogSearch = function () {
    clearTimeout(LOG_STATE.searchTimer);
    LOG_STATE.searchTimer = setTimeout(loadActivityLogs, 300);
  };

  window.toggleActivityLogSort = function () {
    LOG_STATE.sortAsc = !LOG_STATE.sortAsc;
    const btn = document.getElementById('actLogSortBtn');
    if (btn) btn.textContent = LOG_STATE.sortAsc ? 'Time ↑ Oldest' : 'Time ↓ Newest';
    renderRows();
  };

  window.downloadActivityLogs = function (format, cat) {
    const p = filterParams({ cat: cat || LOG_STATE.cat, format });
    const a = document.createElement('a');
    a.href = `/api/activity-logs/export?${p.toString()}`;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  // Permanent CSV (all months, never trimmed)
  window.downloadPermanentLogs = function (month) {
    const a = document.createElement('a');
    a.href = `/api/activity-logs/permanent?month=${encodeURIComponent(month || 'all')}`;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  window.clearActivityLogs = async function () {
    const label = (LOG_STATE.categories.find(c => c.key === LOG_STATE.cat) || {}).label || LOG_STATE.cat;
    if (!confirm(`Clear the "${label}" log? It disappears from this screen, but every entry stays in the Permanent CSV.`)) return;
    try {
      await api(`/api/activity-logs?cat=${encodeURIComponent(LOG_STATE.cat)}`, { method: 'DELETE' });
      loadActivityLogs();
    } catch (e) {
      if (typeof showErrorBanner === 'function') showErrorBanner(e.message);
    }
  };

  // Live refresh while the Logs tab is open (fed by app.js's event stream)
  window.onActivityLogEvent = function () {
    if (typeof STATE === 'undefined' || STATE.activeMode !== 'logs') return;
    clearTimeout(LOG_STATE.liveTimer);
    LOG_STATE.liveTimer = setTimeout(loadActivityLogs, 800);
  };
  document.addEventListener('DOMContentLoaded', () => {
    if (typeof STATE !== 'undefined' && STATE.activeMode === 'logs') window.initActivityLogsView();
  });
})();

/* Yesterday's IST calendar day, shown on the Sales Budget Cut card (the data the 3 AM run uses). */
function getYesterdayIstLabel() {
  const ist = new Date(Date.now() + 5.5 * 3600 * 1000 - 24 * 3600 * 1000);
  const label = ist.toLocaleDateString('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short' });
  return `${label}, 12:00 AM–11:59 PM IST`;
}
(function () {
  const paint = () => {
    const el = document.getElementById('salesCutDataRange');
    if (el) el.textContent = `Data: ${getYesterdayIstLabel()}`;
  };
  document.addEventListener('DOMContentLoaded', paint);
  setInterval(paint, 5 * 60 * 1000);
})();
