/* Pin Campaigns (Beta) tab — sheet of pin code sets, daily launches, finder, day-wise rules, schedule. */
(function () {
  const PIN = { data: null, sel: new Set(), ruleTab: 'day1', stateFilter: 'ALL', log: [], loaded: false, busy: {} };
  const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const ACCOUNTS = ['MA1', 'MA2', 'MA3', 'MA4', 'FA1', 'FA2', 'FA3', 'FA5'];
  const h = s => (typeof esc === 'function' ? esc(s) : String(s == null ? '' : s));
  const toast = (m, t) => (typeof showToast === 'function' ? showToast(m, t) : alert(m));
  const $ = id => document.getElementById(id);

  function fmtIst(iso, withDate = true) {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleString('en-IN', withDate
        ? { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true }
        : { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true });
    } catch { return iso; }
  }

  async function load() {
    try {
      PIN.data = await api('/api/pin/state');
      PIN.loaded = true;
      render();
    } catch (e) {
      const root = $('pinRoot');
      if (root) root.innerHTML = `<div class="p-4 text-sm text-rose-700 bg-rose-50 rounded-xl">Could not load Pin Campaigns: ${h(e.message)}</div>`;
    }
  }

  async function saveSettings(patch, quiet) {
    try {
      const out = await api('/api/pin/settings', { method: 'POST', body: JSON.stringify(patch) });
      PIN.data.settings = out.settings;
      if (!quiet) toast('Pin settings saved', 'success');
      await load();
    } catch (e) { toast(e.message, 'error'); }
  }

  // ---------- control bar ----------
  function toggleHtml(id, on, label, onclick) {
    return `<button id="${id}" onclick="${onclick}" class="flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-bold border ${on ? 'bg-emerald-600 border-emerald-600 text-white' : 'bg-white border-slate-300 text-slate-600'}">
      <span class="inline-block w-7 h-4 rounded-full relative ${on ? 'bg-emerald-300' : 'bg-slate-300'}"><span class="absolute top-0.5 ${on ? 'left-3.5' : 'left-0.5'} w-3 h-3 rounded-full bg-white shadow"></span></span>${h(label)}: ${on ? 'ON' : 'OFF'}</button>`;
  }
  function daysHtml(key, days) {
    return DAY_NAMES.map((d, i) => `<button onclick="pinToggleDay('${key}',${i})" class="w-8 py-1 rounded text-[10px] font-bold ${days.includes(i) ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-400'}">${d}</button>`).join('');
  }
  function controlBar(s) {
    const master = s.master;
    return `
    <div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 class="text-sm sm:text-base font-bold text-slate-900">Pin Campaigns <span class="ml-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold align-middle">BETA</span></h2>
          <p class="text-xs text-slate-500">Pin code sets launch in order each day, with cooldown, IG split and rotating routes. Campaigns are named <b>PIN | …</b> — all other automations skip them; only the day-wise rules below pause them. Times are IST.</p>
        </div>
        ${toggleHtml('pinMasterBtn', master, 'Master switch', 'pinToggleMaster()')}
      </div>
      <div class="grid md:grid-cols-2 gap-3 ${master ? '' : 'opacity-60'}">
        <div class="rounded-xl border border-slate-200 p-3 space-y-2">
          <div class="flex items-center justify-between gap-2">
            ${toggleHtml('pinAutoLaunchBtn', s.autoLaunch.enabled, 'Auto-launch', "pinToggleSched('autoLaunch')")}
            <label class="text-xs font-semibold text-slate-600 flex items-center gap-1">Time <input type="time" value="${h(s.autoLaunch.time)}" onchange="pinSetTime('autoLaunch', this.value)" class="border border-slate-300 rounded px-1 py-0.5 text-xs"></label>
          </div>
          <div class="flex gap-1">${daysHtml('autoLaunch', s.autoLaunch.days)}</div>
          <div class="text-[11px] text-slate-500">Next launch: <b>${PIN.data.nextLaunch ? fmtIst(PIN.data.nextLaunch) : (master ? 'off' : 'master switch is OFF')}</b>${s.autoLaunch.lastRunDate ? ` · last ran ${h(s.autoLaunch.lastRunDate)}` : ''}</div>
          <div class="flex flex-wrap gap-2">
            <button onclick="pinLaunch(true)" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-violet-600 text-white hover:bg-violet-700">Dry run launch</button>
            <button onclick="pinLaunch(false)" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#1877F2] text-white hover:bg-[#166FE5]">Launch today's batch now</button>
          </div>
        </div>
        <div class="rounded-xl border border-slate-200 p-3 space-y-2">
          <div class="flex items-center justify-between gap-2">
            ${toggleHtml('pinDayRulesBtn', s.dayRules.enabled, 'Day-wise rules', "pinToggleSched('dayRules')")}
            <label class="text-xs font-semibold text-slate-600 flex items-center gap-1">Time <input type="time" value="${h(s.dayRules.time)}" onchange="pinSetTime('dayRules', this.value)" class="border border-slate-300 rounded px-1 py-0.5 text-xs"></label>
          </div>
          <div class="flex gap-1">${daysHtml('dayRules', s.dayRules.days)}</div>
          <div class="text-[11px] text-slate-500">Next rules run: <b>${PIN.data.nextRules ? fmtIst(PIN.data.nextRules) : (master ? 'off' : 'master switch is OFF')}</b>${s.dayRules.lastRunDate ? ` · last ran ${h(s.dayRules.lastRunDate)}` : ''}</div>
          <div class="flex flex-wrap gap-2">
            <button onclick="pinRules(true)" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-violet-600 text-white hover:bg-violet-700">Dry run rules</button>
            <button onclick="pinRules(false)" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-rose-600 text-white hover:bg-rose-700">Run rules now</button>
          </div>
        </div>
      </div>
      <div class="text-[11px] text-slate-500">Live pin campaigns: <b>${PIN.data.liveCount}</b> · launched so far: <b>${PIN.data.launchedCount}</b>${PIN.data.running && (PIN.data.running.launch || PIN.data.running.rules || PIN.data.running.finder) ? ' · <b class="text-amber-700">running now…</b>' : ''}</div>
      <div id="pinLiveLog" class="max-h-40 overflow-auto rounded-lg bg-slate-900 text-slate-100 text-[11px] font-mono p-2 ${PIN.log.length ? '' : 'hidden'}">${PIN.log.map(l => `<div class="${l.type === 'error' ? 'text-rose-300' : l.type === 'success' ? 'text-emerald-300' : ''}">${h(fmtIst(l.at, false))} ${h(l.msg)}</div>`).join('')}</div>
    </div>`;
  }

  // ---------- results ----------
  function planHtml(p) {
    if (!p) return '';
    const camps = p.campaigns || [];
    return `
    <div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="text-sm font-bold text-slate-900">${p.dryRun ? '🧪 Last dry run launch' : '🚀 Last launch'} — ${h(p.date || '')}</h3>
        <span class="text-[11px] text-slate-500">${fmtIst(p.at)}${p.launchedOk !== undefined ? ` · launched ${p.launchedOk}, failed ${p.failed}` : ''}</span>
      </div>
      ${p.note ? `<div class="text-xs text-amber-800 bg-amber-50 rounded p-2">${h(p.note)}</div>` : ''}
      <div class="flex flex-wrap gap-2 text-[11px]">${(p.perState || []).map(s => `<span class="px-2 py-1 rounded bg-slate-100">${h(s.state)}: <b>${s.got}/${s.want}</b>${s.short > 0 ? ` <span class="text-amber-700">(${s.short} short)</span>` : ''}</span>`).join('')}</div>
      ${camps.length ? `<div class="overflow-auto max-h-96"><table class="w-full text-[11px]">
        <thead class="bg-slate-50 text-slate-600 sticky top-0"><tr><th class="p-1.5 text-left">Campaign</th><th class="p-1.5 text-left">Account</th><th class="p-1.5 text-left">IG</th><th class="p-1.5 text-left">Goal</th><th class="p-1.5 text-left">Ad sets (route → ads)</th></tr></thead>
        <tbody>${camps.map(c => `<tr class="border-t border-slate-100 align-top">
          <td class="p-1.5 font-semibold">${h(c.campName)}<div class="font-normal text-slate-500">${h(c.setName)} · ${c.pins} pins · ${h(c.lang || 'any language')}</div></td>
          <td class="p-1.5">${h(c.account)}</td><td class="p-1.5">${h(c.ig)}</td><td class="p-1.5">${h(c.goal)} ${h(c.attribution)}</td>
          <td class="p-1.5">${(c.adsets || []).map(a => `<div><b>${h(a.route)}</b> → <span class="${/Top set/.test(a.source) ? 'text-emerald-700' : /Real-sale/.test(a.source) ? 'text-sky-700' : 'text-slate-500'}">${h(a.source)}</span></div>`).join('')}</td></tr>`).join('')}</tbody></table></div>` : ''}
    </div>`;
  }

  function rulesResultHtml(r) {
    if (!r) return '';
    const rows = [];
    for (const c of r.results || []) {
      for (const a of c.adsets || []) rows.push({ c, a });
    }
    return `
    <div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="text-sm font-bold text-slate-900">${r.dryRun ? '🧪 Last dry run — day rules' : '⚖️ Last day rules run'}</h3>
        <span class="text-[11px] text-slate-500">${fmtIst(r.at)} · ${r.checked} campaign(s) · ${r.adsetsChecked || 0} ad set(s) · ${r.toPause || 0} ${r.dryRun ? 'would pause' : 'paused'}</span>
      </div>
      ${r.note ? `<div class="text-xs text-slate-600">${h(r.note)}</div>` : ''}
      ${(r.errors || []).length ? `<div class="text-xs text-rose-700 bg-rose-50 rounded p-2">${r.errors.map(h).join('<br>')}</div>` : ''}
      ${rows.length ? `<div class="overflow-auto max-h-80"><table class="w-full text-[11px]">
        <thead class="bg-slate-50 text-slate-600 sticky top-0"><tr><th class="p-1.5 text-left">Campaign</th><th class="p-1.5 text-left">Day</th><th class="p-1.5 text-left">Ad set</th><th class="p-1.5 text-left">Spend</th><th class="p-1.5 text-left">Real / Panel</th><th class="p-1.5 text-left">Decision</th><th class="p-1.5 text-left">Why</th></tr></thead>
        <tbody>${rows.map(({ c, a }) => `<tr class="border-t border-slate-100 align-top">
          <td class="p-1.5">${h(c.campaignName)}<div class="text-slate-400">${h(c.account)}</div></td><td class="p-1.5">Day ${c.day}</td><td class="p-1.5">${h(a.name)}</td>
          <td class="p-1.5">₹${a.spend}</td><td class="p-1.5">${a.real} / ${a.panel}</td>
          <td class="p-1.5 font-bold ${a.decision === 'PAUSE' ? 'text-rose-700' : 'text-emerald-700'}">${a.decision === 'PAUSE' ? (r.dryRun ? 'WOULD PAUSE' : (a.result || 'PAUSE')) : 'KEEP ON'}</td>
          <td class="p-1.5 text-slate-600">${(a.reasons || []).map(h).join('<br>')}</td></tr>`).join('')}</tbody></table></div>` : ''}
    </div>`;
  }

  // ---------- sheet ----------
  function sheetHtml(d) {
    const s = d.settings;
    const states = Array.from(new Set(d.rows.map(r => r.state))).sort();
    const rows = d.rows.filter(r => PIN.stateFilter === 'ALL' || r.state === PIN.stateFilter);
    const langs = (typeof STATE !== 'undefined' && Array.isArray(STATE.languages) && STATE.languages.length) ? STATE.languages : ['Hindi', 'English', 'Marathi', 'Gujarati', 'Bengali', 'Tamil', 'Telugu', 'Kannada', 'Malayalam', 'Punjabi', 'Odia'];
    const langOpts = langs.map(l => `<option value="${h(l)}">${h(l)}</option>`).join('');
    const statusCls = { ready: 'bg-emerald-100 text-emerald-800', cooldown: 'bg-amber-100 text-amber-800', live: 'bg-sky-100 text-sky-800', off: 'bg-slate-200 text-slate-600' };
    const allSel = rows.length && rows.every(r => PIN.sel.has(r.id));
    return `
    <div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="text-sm font-bold text-slate-900">Pin code sheet <span class="text-slate-400 font-normal">(${d.rows.length} set${d.rows.length === 1 ? '' : 's'})</span></h3>
        <div class="flex flex-wrap gap-2 text-xs">
          <select onchange="pinSetFilter(this.value)" class="rounded-lg border border-slate-300 px-2 py-1 font-semibold"><option value="ALL">All states</option>${states.map(st => `<option ${PIN.stateFilter === st ? 'selected' : ''}>${h(st)}</option>`).join('')}</select>
          <a href="/api/pin/rows/export" class="px-3 py-1.5 rounded-lg font-semibold bg-white border border-slate-300 text-slate-700 hover:bg-slate-100">Download sheet (CSV)</a>
        </div>
      </div>

      <details class="rounded-xl border border-slate-200 p-3" ${d.rows.length ? '' : 'open'}>
        <summary class="text-xs font-bold text-slate-700 cursor-pointer">➕ Add / import sets</summary>
        <div class="grid lg:grid-cols-2 gap-4 mt-3">
          <div class="space-y-2">
            <div class="text-xs font-semibold text-slate-600">Paste from Excel / Google Sheets, or upload a CSV</div>
            <div class="text-[11px] text-slate-500">Columns: <b>State, Set, Pins, Language, Account</b> (header row optional; also accepts Name, Goal, Attribution). Pins separated by spaces or commas. Same State + Set updates the existing row.</div>
            <textarea id="pinImportText" rows="5" class="w-full border border-slate-300 rounded-lg p-2 text-xs font-mono" placeholder="Maharashtra&#9;1&#9;400050 400051 400052&#9;Marathi&#9;FA2"></textarea>
            <div class="flex flex-wrap items-center gap-2 text-xs">
              <input type="file" accept=".csv,.tsv,.txt" onchange="pinImportFile(this)" class="text-xs">
              <select id="pinImportMode" class="rounded border border-slate-300 px-1 py-1"><option value="append">Add / update</option><option value="replace">Replace whole sheet</option></select>
              <button onclick="pinImport()" class="px-3 py-1.5 rounded-lg font-semibold bg-[#1877F2] text-white">Import</button>
            </div>
          </div>
          <div class="space-y-2">
            <div class="text-xs font-semibold text-slate-600">Add one set</div>
            <div class="grid grid-cols-2 gap-2 text-xs">
              <input id="pinAddState" placeholder="State (e.g. Maharashtra or MH)" class="border border-slate-300 rounded px-2 py-1">
              <input id="pinAddSet" type="number" min="1" placeholder="Set # (auto)" class="border border-slate-300 rounded px-2 py-1">
              <select id="pinAddLang" class="border border-slate-300 rounded px-2 py-1"><option value="">Language…</option>${langOpts}</select>
              <select id="pinAddAccount" class="border border-slate-300 rounded px-2 py-1"><option value="">Account: default (${h(s.defaultAccount)})</option>${ACCOUNTS.map(a => `<option>${a}</option>`).join('')}</select>
            </div>
            <textarea id="pinAddPins" rows="3" class="w-full border border-slate-300 rounded-lg p-2 text-xs font-mono" placeholder="Pin codes: 400050, 400051 …"></textarea>
            <button onclick="pinAddRow()" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 text-white">Add set</button>
            <div class="text-[11px] text-slate-500">Tip: the <b>Pin codes</b> finder in Settings › Locations checks which codes Meta knows.</div>
          </div>
        </div>
      </details>

      <div class="flex flex-wrap items-center gap-2 text-xs ${PIN.sel.size ? '' : 'opacity-50'}">
        <span class="font-semibold text-slate-600">${PIN.sel.size} selected:</span>
        <select id="pinBulkGoal" class="rounded border border-slate-300 px-1 py-1"><option value="">Next goal…</option><option>CPT</option><option>ROAS</option></select>
        <select id="pinBulkAttr" class="rounded border border-slate-300 px-1 py-1"><option value="">Next attribution…</option><option>7-1-1</option><option>1-1-1</option></select>
        <select id="pinBulkLang" class="rounded border border-slate-300 px-1 py-1"><option value="">Language…</option>${langOpts}</select>
        <select id="pinBulkAcct" class="rounded border border-slate-300 px-1 py-1"><option value="">Account…</option>${ACCOUNTS.map(a => `<option>${a}</option>`).join('')}</select>
        <button onclick="pinBulkApply()" class="px-2 py-1 rounded bg-slate-800 text-white font-semibold">Apply</button>
        <button onclick="pinBulk({enabled:true})" class="px-2 py-1 rounded border border-slate-300 font-semibold">Turn on</button>
        <button onclick="pinBulk({enabled:false})" class="px-2 py-1 rounded border border-slate-300 font-semibold">Turn off</button>
        <button onclick="pinBulk({resetCooldown:true})" class="px-2 py-1 rounded border border-slate-300 font-semibold">Clear cooldown</button>
        <button onclick="pinLaunchSelected(true)" class="px-2 py-1 rounded bg-violet-600 text-white font-semibold">Dry run selected</button>
        <button onclick="pinLaunchSelected(false)" class="px-2 py-1 rounded bg-[#1877F2] text-white font-semibold">Launch selected now</button>
        <button onclick="pinDeleteSelected()" class="px-2 py-1 rounded border border-rose-300 text-rose-700 font-semibold">Delete</button>
      </div>

      <div class="overflow-auto max-h-[28rem] border border-slate-200 rounded-lg">
        <table class="w-full text-[11px]">
          <thead class="bg-slate-50 text-slate-600 sticky top-0"><tr>
            <th class="p-1.5"><input type="checkbox" ${allSel ? 'checked' : ''} onchange="pinSelectAll(this.checked)"></th>
            <th class="p-1.5 text-left">State</th><th class="p-1.5 text-left">Set</th><th class="p-1.5 text-left">Name</th><th class="p-1.5 text-left">Pins</th>
            <th class="p-1.5 text-left">Language</th><th class="p-1.5 text-left">Account</th><th class="p-1.5 text-left">Status</th>
            <th class="p-1.5 text-left">Last launched</th><th class="p-1.5 text-left">Times</th><th class="p-1.5 text-left">Next goal</th><th class="p-1.5 text-left">Next attribution</th><th class="p-1.5 text-left">Last campaign</th>
          </tr></thead>
          <tbody>${rows.length ? rows.map(r => `<tr class="border-t border-slate-100 ${r.enabled ? '' : 'opacity-50'}">
            <td class="p-1.5 text-center"><input type="checkbox" ${PIN.sel.has(r.id) ? 'checked' : ''} onchange="pinSelect('${r.id}', this.checked)"></td>
            <td class="p-1.5">${h(r.state)}</td><td class="p-1.5 font-bold">${r.setNo}</td><td class="p-1.5">${h(r.name)}</td>
            <td class="p-1.5" title="${h(r.pins.join(', '))}">${r.pins.length} <span class="text-slate-400">(${h(r.pins.slice(0, 3).join(', '))}${r.pins.length > 3 ? '…' : ''})</span></td>
            <td class="p-1.5">${h(r.lang || '—')}</td><td class="p-1.5">${h(r.account || `${d.settings.defaultAccount}*`)}</td>
            <td class="p-1.5"><span class="px-1.5 py-0.5 rounded font-semibold ${statusCls[r.statusCode] || ''}">${h(r.statusLabel)}</span></td>
            <td class="p-1.5">${r.lastLaunchedAt ? fmtIst(r.lastLaunchedAt) : '—'}</td><td class="p-1.5">${r.timesLaunched || 0}</td>
            <td class="p-1.5"><select onchange="pinRowPatch('${r.id}', {nextGoal:this.value})" class="border border-slate-300 rounded px-1">${['CPT', 'ROAS'].map(g => `<option ${r.nextGoal === g ? 'selected' : ''}>${g}</option>`).join('')}</select></td>
            <td class="p-1.5"><select onchange="pinRowPatch('${r.id}', {nextAttribution:this.value})" class="border border-slate-300 rounded px-1">${['7-1-1', '1-1-1'].map(g => `<option ${r.nextAttribution === g ? 'selected' : ''}>${g}</option>`).join('')}</select></td>
            <td class="p-1.5 text-slate-500">${r.lastCampaign ? `${h(r.lastCampaign.date)} · ${h(r.lastCampaign.goal)} ${h(r.lastCampaign.attribution)}` : '—'}</td>
          </tr>`).join('') : '<tr><td colspan="13" class="p-4 text-center text-slate-400">No sets yet — add or import above.</td></tr>'}</tbody>
        </table>
      </div>
      <div class="text-[11px] text-slate-400">* = uses the default account from settings. "Next goal / attribution" is used the next time that set launches.</div>
    </div>`;
  }

  // ---------- settings ----------
  function settingsHtml(d) {
    const s = d.settings;
    const states = Array.from(new Set([...d.rows.map(r => r.state), ...Object.keys(s.perStatePerDay)])).sort();
    const presets = (typeof STATE !== 'undefined' && Array.isArray(STATE.igPresets)) ? STATE.igPresets.map(p => p.name) : [];
    const igRows = (s.igSplit.length ? s.igSplit : [{ preset: '', weight: 1 }]);
    const num = (id, label, val, extra = '') => `<label class="text-xs font-semibold text-slate-600 flex flex-col gap-0.5">${label}<input id="${id}" type="number" value="${h(val)}" ${extra} class="border border-slate-300 rounded px-2 py-1 font-normal"></label>`;
    const sel = (id, label, val, opts) => `<label class="text-xs font-semibold text-slate-600 flex flex-col gap-0.5">${label}<select id="${id}" class="border border-slate-300 rounded px-2 py-1 font-normal">${opts.map(o => `<option ${String(o) === String(val) ? 'selected' : ''}>${h(o)}</option>`).join('')}</select></label>`;
    return `
    <div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-4">
      <div class="flex items-center justify-between"><h3 class="text-sm font-bold text-slate-900">Launch settings</h3>
        <button onclick="pinSaveAllSettings()" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 text-white">Save settings</button></div>

      <div>
        <div class="text-xs font-bold text-slate-700 mb-1">Launch per day, by state</div>
        <div class="flex flex-wrap gap-2">${states.length ? states.map(st => `<label class="text-xs flex items-center gap-1 bg-slate-50 rounded px-2 py-1">${h(st)} <input data-pin-perday="${h(st)}" type="number" min="0" value="${s.perStatePerDay[st] || 0}" class="w-14 border border-slate-300 rounded px-1"></label>`).join('') : '<span class="text-xs text-slate-400">Add sets to the sheet first.</span>'}</div>
      </div>

      <div class="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3">
        ${num('pinCooldown', 'Cooldown (days not reused)', s.cooldownDays, 'min="0"')}
        ${sel('pinDefAcct', 'Default account', s.defaultAccount, ACCOUNTS)}
        ${sel('pinProduct', 'Product', s.product, ['AT', 'MT'])}
        ${num('pinBudget', 'Budget per ad set (₹)', s.budget, 'min="1"')}
        ${sel('pinBidStrategy', 'Bid strategy (CPT)', s.bidStrategy, ['Lowest Cost', 'Cost Cap', 'Bid Cap'])}
        ${num('pinBid', 'Bid / cap (₹, CPT)', s.bid, 'min="0"')}
        ${num('pinMinRoas', 'Min ROAS (ROAS goal, 0 = none)', s.minRoas, 'min="0" step="0.1"')}
        ${sel('pinLaunchStatus', 'Launch as', s.launchStatus, ['ACTIVE', 'PAUSED'])}
        ${num('pinAgeMin', 'Age min', s.ageMin)}
        ${num('pinAgeMax', 'Age max', s.ageMax)}
        ${sel('pinGender', 'Gender', s.gender, ['ALL', 'MALE', 'FEMALE'])}
        ${sel('pinPartnership', 'Partnership', s.partnership, ['Auto', 'ON', 'OFF'])}
      </div>

      <div class="grid md:grid-cols-3 gap-4">
        <div class="space-y-1">
          <div class="text-xs font-bold text-slate-700">Top routes — AT (in order)</div>
          <textarea id="pinRoutesAT" rows="7" class="w-full border border-slate-300 rounded-lg p-2 text-xs" placeholder="One route (Drive folder) per line">${h((s.routes.AT || []).join('\n'))}</textarea>
        </div>
        <div class="space-y-1">
          <div class="text-xs font-bold text-slate-700">Top routes — MT (in order)</div>
          <textarea id="pinRoutesMT" rows="7" class="w-full border border-slate-300 rounded-lg p-2 text-xs" placeholder="One route (Drive folder) per line">${h((s.routes.MT || []).join('\n'))}</textarea>
        </div>
        <div class="space-y-2">
          ${num('pinRouteWindow', 'Routes per campaign (sliding window)', s.routeWindow, 'min="1"')}
          <div class="text-[11px] text-slate-500">Campaign 1 gets routes 1–${s.routeWindow}, campaign 2 gets 2–${s.routeWindow + 1}, then 3–${s.routeWindow + 2}… wrapping round. Each route = one ad set. The position carries over to the next day.</div>
          <label class="text-xs font-semibold text-slate-600 flex items-center gap-2"><input id="pinAutoRotate" type="checkbox" ${s.autoRotateGoal ? 'checked' : ''}> Auto-switch goal after each launch (CPT ↔ ROAS)</label>
        </div>
      </div>

      <div class="grid md:grid-cols-2 gap-4">
        <div class="space-y-1">
          <div class="text-xs font-bold text-slate-700">IG split</div>
          <div id="pinIgRows" class="space-y-1">${igRows.map((x, i) => `<div class="flex gap-2 items-center text-xs" data-pin-ig="${i}">
            <select class="border border-slate-300 rounded px-1 py-1 flex-1" data-ig-preset><option value="">— Broad (no IG) —</option>${(x.preset && !presets.includes(x.preset) ? [x.preset, ...presets] : presets).map(p => `<option ${p === x.preset ? 'selected' : ''}>${h(p)}</option>`).join('')}</select>
            <input type="number" min="0" value="${x.weight}" data-ig-weight class="w-16 border border-slate-300 rounded px-1 py-1"> <span class="text-slate-400">share</span>
            <button onclick="this.parentElement.remove()" class="text-rose-600 font-bold px-1">✕</button></div>`).join('')}</div>
          <button onclick="pinAddIgRow()" class="text-xs font-semibold text-[#1877F2]">+ Add IG set</button>
          <div class="text-[11px] text-slate-500">Equal shares split the day's campaigns evenly in blocks (e.g. 20 → first 10 on IG set 1, next 10 on IG set 2).</div>
        </div>
        <div class="space-y-1">
          <div class="text-xs font-bold text-slate-700">Ads in each ad set</div>
          <div class="grid grid-cols-2 gap-2">
            ${num('pinAdsPer', 'Ads per ad set', s.adsPerAdset, 'min="1" max="50"')}
            ${num('pinMinGood', 'Min good ads for a "top" ad set', s.minGoodAds, 'min="1"')}
            ${num('pinGoodCpt', 'Good ad = real CPT ≤ (₹)', s.goodCpt, 'min="1"')}
            ${num('pinFinderDays', 'Finder looks back (days)', s.finderDays, 'min="1" max="90"')}
          </div>
          <div class="text-[11px] text-slate-500">Order: ① a top ad set (state + language + route) with ${s.minGoodAds}+ good ads → its best ads; ② otherwise ads with a real sale; ③ the rest from that route's Drive folder.</div>
        </div>
      </div>
    </div>`;
  }

  // ---------- day rules ----------
  function rulesHtml(d) {
    const s = d.settings;
    const metrics = d.metrics || {};
    const tab = PIN.ruleTab;
    const r = s.rules[tab] || { minSpend: 0, mode: 'any', rules: [] };
    const tabs = [['day1', 'Day 1'], ['day2', 'Day 2'], ['day3', 'Day 3'], ['day4', 'Day 4+']];
    return `
    <div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h3 class="text-sm font-bold text-slate-900">Day-wise pause rules <span class="text-slate-400 font-normal">(only for PIN campaigns)</span></h3>
        <button onclick="pinSaveRules()" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 text-white">Save rules</button>
      </div>
      <div class="text-[11px] text-slate-500">At the rules time, each live ad set is judged on its numbers since launch using the rules for its day (Day 1 = launch day). Failing ad sets are paused; when every ad set in a campaign is paused, the campaign is paused too. Real = your "real purchase" conversion; Panel = Meta's purchase count. No sales yet counts as CPT ∞.</div>
      <div class="flex gap-1">${tabs.map(([k, l]) => `<button onclick="pinRuleTab('${k}')" class="px-3 py-1 rounded-lg text-xs font-bold ${k === tab ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-600'}">${l}</button>`).join('')}</div>
      <div class="flex flex-wrap gap-3 items-end text-xs">
        <label class="font-semibold text-slate-600 flex flex-col gap-0.5">Judge only after spend ≥ (₹)<input id="pinRuleMinSpend" type="number" min="0" value="${r.minSpend}" class="border border-slate-300 rounded px-2 py-1 w-28"></label>
        <label class="font-semibold text-slate-600 flex flex-col gap-0.5">Pause when<select id="pinRuleMode" class="border border-slate-300 rounded px-2 py-1"><option value="any" ${r.mode === 'any' ? 'selected' : ''}>ANY rule fails</option><option value="all" ${r.mode === 'all' ? 'selected' : ''}>ALL rules fail</option></select></label>
      </div>
      <table class="text-xs"><thead class="text-slate-500"><tr><th class="p-1 text-left">Metric</th><th class="p-1 text-left">Min</th><th class="p-1 text-left">Max</th><th></th></tr></thead>
        <tbody id="pinRuleRows">${(r.rules || []).map(x => ruleRowHtml(x, metrics)).join('')}</tbody></table>
      <button onclick="pinAddRuleRow()" class="text-xs font-semibold text-[#1877F2]">+ Add rule</button>
    </div>`;
  }
  function ruleRowHtml(x, metrics) {
    return `<tr data-pin-rule><td class="p-1"><select data-rule-metric class="border border-slate-300 rounded px-1 py-1">${Object.entries(metrics).map(([k, l]) => `<option value="${k}" ${k === x.metric ? 'selected' : ''}>${h(l)}</option>`).join('')}</select></td>
      <td class="p-1"><input data-rule-min type="number" step="any" value="${x.min ?? ''}" placeholder="—" class="w-20 border border-slate-300 rounded px-1 py-1"></td>
      <td class="p-1"><input data-rule-max type="number" step="any" value="${x.max ?? ''}" placeholder="—" class="w-20 border border-slate-300 rounded px-1 py-1"></td>
      <td class="p-1"><button onclick="this.closest('tr').remove()" class="text-rose-600 font-bold px-1">✕</button></td></tr>`;
  }

  // ---------- finder ----------
  function finderHtml(d) {
    const f = d.finder;
    const s = d.settings;
    return `
    <div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div><h3 class="text-sm font-bold text-slate-900">Top Ad Set finder <span class="text-slate-400 font-normal">(state × language)</span></h3>
        <div class="text-[11px] text-slate-500">A "top" ad set needs at least ${s.minGoodAds} ads with real CPT ≤ ₹${s.goodCpt}. Your normal Top Ads page is not changed. ${f ? `Last scan ${fmtIst(new Date(f.scannedAt).toISOString())} (${h(f.window.since)} → ${h(f.window.until)}), ${f.totalAds} ads with real sales.` : 'Not scanned yet — a launch scans automatically if data is older than ' + s.finderMaxAgeHours + 'h.'}</div></div>
        <button onclick="pinRunFinder()" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 text-white">${PIN.busy.finder ? 'Scanning…' : 'Fetch top ad sets'}</button>
      </div>
      ${f && (f.errors || []).length ? `<div class="text-xs text-rose-700 bg-rose-50 rounded p-2">${f.errors.map(h).join('<br>')}</div>` : ''}
      ${f && f.grid.length ? `<div class="overflow-auto max-h-96"><table class="w-full text-[11px]">
        <thead class="bg-slate-50 text-slate-600 sticky top-0"><tr><th class="p-1.5 text-left">State</th><th class="p-1.5 text-left">Language</th><th class="p-1.5 text-left">Result</th><th class="p-1.5 text-left">Best ad set</th><th class="p-1.5 text-left">Good ads</th><th class="p-1.5 text-left">CPT</th><th class="p-1.5 text-left">Ads it would use</th></tr></thead>
        <tbody>${f.grid.map(g => `<tr class="border-t border-slate-100 align-top">
          <td class="p-1.5">${h(g.state)}</td><td class="p-1.5">${h(g.lang)}</td>
          <td class="p-1.5 font-semibold ${g.qualified ? 'text-emerald-700' : 'text-amber-700'}">${h(g.label)}</td>
          <td class="p-1.5">${h(g.adset || '—')}<div class="text-slate-400">${h(g.account)}</div></td><td class="p-1.5">${g.goodAds}</td><td class="p-1.5">${g.cpt ? '₹' + g.cpt : '—'}</td>
          <td class="p-1.5 text-slate-600">${(g.ads || []).map(a => `${h(a.adName)} <span class="text-slate-400">₹${a.cpt}</span>`).join('<br>')}</td></tr>`).join('')}</tbody></table></div>` : ''}
    </div>`;
  }

  function launchedHtml(d) {
    const list = d.launched || [];
    if (!list.length) return '';
    return `
    <div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-2">
      <h3 class="text-sm font-bold text-slate-900">Pin campaigns launched</h3>
      <div class="overflow-auto max-h-80"><table class="w-full text-[11px]">
        <thead class="bg-slate-50 text-slate-600 sticky top-0"><tr><th class="p-1.5 text-left">Launched</th><th class="p-1.5 text-left">Campaign</th><th class="p-1.5 text-left">Account</th><th class="p-1.5 text-left">Ad sets</th><th class="p-1.5 text-left">Status</th><th class="p-1.5 text-left">Day results</th></tr></thead>
        <tbody>${list.map(c => `<tr class="border-t border-slate-100"><td class="p-1.5">${fmtIst(c.launchedAt)}</td><td class="p-1.5">${h(c.campaignName)}<div class="text-slate-400">${h(c.campaignId)}</div></td><td class="p-1.5">${h(c.account)}</td><td class="p-1.5">${(c.adsets || []).length}</td>
          <td class="p-1.5 font-semibold ${c.status === 'ACTIVE' ? 'text-emerald-700' : 'text-slate-500'}">${c.status === 'ACTIVE' ? 'Live' : 'Paused by rules'}</td>
          <td class="p-1.5 text-slate-600">${(c.dayResults || []).map(x => `D${x.day}: ${x.paused} paused, ${x.left} on`).join(' · ') || '—'}</td></tr>`).join('')}</tbody></table></div>
    </div>`;
  }

  function render() {
    const root = $('pinRoot');
    if (!root || !PIN.data) return;
    const d = PIN.data;
    root.innerHTML = [controlBar(d.settings), planHtml(d.lastPlan), rulesResultHtml(d.lastRules), sheetHtml(d), settingsHtml(d), finderHtml(d), rulesHtml(d), launchedHtml(d)].join('');
    if (typeof lucide !== 'undefined') lucide.createIcons();
  }

  // ---------- actions ----------
  window.pinToggleMaster = () => {
    const on = !PIN.data.settings.master;
    if (on && !confirm('Turn the Pin Campaigns master switch ON?\n\nScheduled auto-launch and day-wise rules (if their own switches are ON) will then run on their own on the server.')) return;
    saveSettings({ master: on }, true);
  };
  window.pinToggleSched = key => {
    const cur = PIN.data.settings[key];
    saveSettings({ [key]: { enabled: !cur.enabled } }, true);
  };
  window.pinSetTime = (key, val) => saveSettings({ [key]: { time: val } }, true);
  window.pinToggleDay = (key, i) => {
    const days = new Set(PIN.data.settings[key].days);
    if (days.has(i)) days.delete(i); else days.add(i);
    saveSettings({ [key]: { days: Array.from(days) } }, true);
  };
  window.pinSetFilter = v => { PIN.stateFilter = v; render(); };
  window.pinSelect = (id, on) => { if (on) PIN.sel.add(id); else PIN.sel.delete(id); render(); };
  window.pinSelectAll = on => {
    const rows = PIN.data.rows.filter(r => PIN.stateFilter === 'ALL' || r.state === PIN.stateFilter);
    rows.forEach(r => (on ? PIN.sel.add(r.id) : PIN.sel.delete(r.id)));
    render();
  };

  async function rowsUpdate(ids, patch) {
    try {
      await api('/api/pin/rows/update', { method: 'POST', body: JSON.stringify({ ids, patch }) });
      await load();
    } catch (e) { toast(e.message, 'error'); }
  }
  window.pinRowPatch = (id, patch) => rowsUpdate([id], patch);
  window.pinBulk = patch => {
    if (!PIN.sel.size) return toast('Select some sets first', 'error');
    rowsUpdate(Array.from(PIN.sel), patch);
  };
  window.pinBulkApply = () => {
    const patch = {};
    const g = $('pinBulkGoal').value; const a = $('pinBulkAttr').value; const l = $('pinBulkLang').value; const ac = $('pinBulkAcct').value;
    if (g) patch.nextGoal = g;
    if (a) patch.nextAttribution = a;
    if (l) patch.lang = l;
    if (ac) patch.account = ac;
    if (!Object.keys(patch).length) return toast('Pick a goal, attribution, language or account to apply', 'error');
    window.pinBulk(patch);
  };
  window.pinDeleteSelected = async () => {
    if (!PIN.sel.size) return;
    if (!confirm(`Delete ${PIN.sel.size} set(s) from the pin sheet? (Campaigns already on Meta are not touched.)`)) return;
    try {
      await api('/api/pin/rows/delete', { method: 'POST', body: JSON.stringify({ ids: Array.from(PIN.sel) }) });
      PIN.sel.clear();
      await load();
    } catch (e) { toast(e.message, 'error'); }
  };
  window.pinImportFile = input => {
    const f = input.files && input.files[0];
    if (!f) return;
    const rd = new FileReader();
    rd.onload = () => { $('pinImportText').value = String(rd.result || ''); };
    rd.readAsText(f);
  };
  window.pinImport = async () => {
    const text = $('pinImportText').value;
    const mode = $('pinImportMode').value;
    if (!text.trim()) return toast('Paste rows or choose a file first', 'error');
    if (mode === 'replace' && !confirm('Replace the whole pin sheet with this import?')) return;
    try {
      const out = await api('/api/pin/rows/import', { method: 'POST', body: JSON.stringify({ text, mode }) });
      toast(`Imported: ${out.added} new, ${out.updated} updated${out.errors.length ? `, ${out.errors.length} skipped` : ''}`, out.errors.length ? 'warn' : 'success');
      if (out.errors.length) alert(`Skipped lines:\n${out.errors.slice(0, 30).join('\n')}`);
      await load();
    } catch (e) { toast(e.message, 'error'); }
  };
  window.pinAddRow = async () => {
    try {
      await api('/api/pin/rows/add', {
        method: 'POST',
        body: JSON.stringify({ state: $('pinAddState').value, setNo: $('pinAddSet').value, lang: $('pinAddLang').value, account: $('pinAddAccount').value, pins: $('pinAddPins').value })
      });
      toast('Set added', 'success');
      await load();
    } catch (e) { toast(e.message, 'error'); }
  };
  window.pinAddIgRow = () => {
    const presets = (typeof STATE !== 'undefined' && Array.isArray(STATE.igPresets)) ? STATE.igPresets.map(p => p.name) : [];
    const div = document.createElement('div');
    div.className = 'flex gap-2 items-center text-xs';
    div.innerHTML = `<select class="border border-slate-300 rounded px-1 py-1 flex-1" data-ig-preset><option value="">— Broad (no IG) —</option>${presets.map(p => `<option>${h(p)}</option>`).join('')}</select>
      <input type="number" min="0" value="1" data-ig-weight class="w-16 border border-slate-300 rounded px-1 py-1"> <span class="text-slate-400">share</span>
      <button onclick="this.parentElement.remove()" class="text-rose-600 font-bold px-1">✕</button>`;
    $('pinIgRows').appendChild(div);
  };
  window.pinSaveAllSettings = () => {
    const v = id => $(id) ? $(id).value : undefined;
    const perDay = {};
    document.querySelectorAll('[data-pin-perday]').forEach(el => { perDay[el.getAttribute('data-pin-perday')] = el.value; });
    const igSplit = [];
    document.querySelectorAll('#pinIgRows > div').forEach(row => {
      const preset = row.querySelector('[data-ig-preset]').value;
      const weight = row.querySelector('[data-ig-weight]').value;
      if (preset) igSplit.push({ preset, weight });
    });
    saveSettings({
      perStatePerDay: perDay,
      cooldownDays: v('pinCooldown'), defaultAccount: v('pinDefAcct'), product: v('pinProduct'), budget: v('pinBudget'),
      bidStrategy: v('pinBidStrategy'), bid: v('pinBid'), minRoas: v('pinMinRoas'), launchStatus: v('pinLaunchStatus'),
      ageMin: v('pinAgeMin'), ageMax: v('pinAgeMax'), gender: v('pinGender'), partnership: v('pinPartnership'),
      routes: { AT: v('pinRoutesAT'), MT: v('pinRoutesMT') }, routeWindow: v('pinRouteWindow'), autoRotateGoal: $('pinAutoRotate').checked,
      igSplit, adsPerAdset: v('pinAdsPer'), minGoodAds: v('pinMinGood'), goodCpt: v('pinGoodCpt'), finderDays: v('pinFinderDays')
    });
  };
  window.pinRuleTab = k => { PIN.ruleTab = k; render(); };
  window.pinAddRuleRow = () => {
    const tb = $('pinRuleRows');
    tb.insertAdjacentHTML('beforeend', ruleRowHtml({ metric: 'cpc' }, PIN.data.metrics || {}));
  };
  window.pinSaveRules = () => {
    const rules = [];
    document.querySelectorAll('#pinRuleRows [data-pin-rule]').forEach(tr => {
      rules.push({ metric: tr.querySelector('[data-rule-metric]').value, min: tr.querySelector('[data-rule-min]').value, max: tr.querySelector('[data-rule-max]').value });
    });
    saveSettings({ rules: { [PIN.ruleTab]: { minSpend: $('pinRuleMinSpend').value, mode: $('pinRuleMode').value, rules } } });
  };

  window.pinRunFinder = async () => {
    if (PIN.busy.finder) return;
    PIN.busy.finder = true;
    render();
    try {
      await api('/api/pin/finder', { method: 'POST', body: JSON.stringify({}), _noRetry: true });
      toast('Scanning top ad sets on all accounts… this takes 1–3 minutes', 'info');
    } catch (e) { PIN.busy.finder = false; toast(e.message, 'error'); render(); }
  };

  async function launch(dryRun, rowIds) {
    if (!dryRun) {
      const what = rowIds ? `${rowIds.length} selected set(s)` : "today's batch";
      if (!confirm(`LIVE launch ${what} on Meta now?\n\nTip: run "Dry run" first to see exactly what will be created.`)) return;
    }
    try {
      toast(dryRun ? 'Planning dry run…' : 'Pin launch started — progress shows in the log below and in Logs › Pin Campaigns — Launch', 'info');
      const out = await api('/api/pin/launch', { method: 'POST', body: JSON.stringify({ dryRun, rowIds: rowIds || null }), _noRetry: true });
      if (!out.ok) toast(out.error, 'error');
      else if (dryRun) toast(`Dry run: ${(out.plan.campaigns || []).length} campaign(s) would launch`, 'success');
      await load();
    } catch (e) { toast(e.message, 'error'); }
  }
  window.pinLaunch = dryRun => launch(dryRun, null);
  window.pinLaunchSelected = dryRun => {
    if (!PIN.sel.size) return toast('Select some sets first', 'error');
    launch(dryRun, Array.from(PIN.sel));
  };
  window.pinRules = async dryRun => {
    if (!dryRun && !confirm('Run the day-wise rules LIVE now? Failing PIN ad sets will be paused on Meta.')) return;
    try {
      toast(dryRun ? 'Checking pin campaigns…' : 'Day rules started', 'info');
      const out = await api('/api/pin/rules', { method: 'POST', body: JSON.stringify({ dryRun }), _noRetry: true });
      if (out && out.ok === false) toast(out.error, 'error');
      await load();
    } catch (e) { toast(e.message, 'error'); }
  };

  // ---------- live events ----------
  window.onPinEvent = (type, data) => {
    if (type === 'pin_log') {
      PIN.log.push(data);
      if (PIN.log.length > 200) PIN.log.shift();
      const box = $('pinLiveLog');
      if (box) {
        box.classList.remove('hidden');
        box.insertAdjacentHTML('beforeend', `<div class="${data.type === 'error' ? 'text-rose-300' : data.type === 'success' ? 'text-emerald-300' : ''}">${h(fmtIst(data.at, false))} ${h(data.msg)}</div>`);
        box.scrollTop = box.scrollHeight;
      }
      return;
    }
    if (type === 'pin_finder_done') {
      PIN.busy.finder = false;
      toast(data.ok ? `Finder done: ${(data.grid || []).filter(g => g.qualified).length}/${(data.grid || []).length} cells have a top ad set` : `Finder failed: ${data.error}`, data.ok ? 'success' : 'error');
    }
    if (type === 'pin_launch_done') toast(data.ok ? `Pin launch finished: ${data.launched} launched${data.failed ? `, ${data.failed} failed` : ''}` : `Pin launch failed: ${data.error}`, data.ok && !data.failed ? 'success' : 'error');
    if (type === 'pin_rules_done') toast(data.ok ? `Day rules: ${data.toPause} ad set(s) paused` : `Day rules failed: ${data.error}`, data.ok ? 'success' : 'error');
    if (PIN.loaded) load();
  };

  window.initPinCampaignsView = () => load();
})();
