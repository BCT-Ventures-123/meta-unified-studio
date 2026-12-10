/* Pin Campaigns (Beta) tab — Sets (pin codes) + Bases (campaign skeletons) + Cycles (IG rotation) + Pairings, finder, day-wise rules, schedule. */
(function () {
  const PIN = { data: null, sel: new Set(), ruleTab: 'day1', log: [], loaded: false, busy: {}, locPick: new Set(), editor: { name: '', pins: '', found: null }, open: {}, baseDraft: null, cycDraft: null, gapDraft: undefined, langsByProd: null };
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
      const first = !PIN.loaded;
      PIN.data = await api('/api/pin/state');
      PIN.loaded = true;
      render();
      if (first) { loadDriveLangs('AT'); loadDriveLangs('MT'); }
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
          <p class="text-xs text-slate-500">Sets (pin codes) are paired with Bases (campaign skeletons) and launched on an IG cycle. Campaigns are named <b>PIN | …</b> — all other automations skip them; only the day-wise rules below pause them. Times are IST.</p>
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
            <button onclick="pinLaunch(false)" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#1877F2] text-white hover:bg-[#166FE5]">Launch everything due now</button>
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
      <div class="text-[11px] text-slate-500">Due today: <b>${PIN.data.dueToday}</b> pairing(s) · live pin campaigns: <b>${PIN.data.liveCount}</b> · launched so far: <b>${PIN.data.launchedCount}</b>${PIN.data.running && (PIN.data.running.launch || PIN.data.running.rules || PIN.data.running.finder) ? ' · <b class="text-amber-700">running now…</b>' : ''}</div>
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
      ${(p.skipped || []).length ? `<div class="text-[11px] text-amber-800">Skipped: ${p.skipped.map(s => `${h(s.location)} (${h(s.reason)})`).join(' · ')}</div>` : ''}
      ${camps.length ? `<div class="overflow-auto max-h-96"><table class="w-full text-[11px]">
        <thead class="bg-slate-50 text-slate-600 sticky top-0"><tr><th class="p-1.5 text-left">Campaign</th><th class="p-1.5 text-left">Account</th><th class="p-1.5 text-left">IG</th><th class="p-1.5 text-left">Goal</th><th class="p-1.5 text-left">Ad sets (route / language → ads)</th></tr></thead>
        <tbody>${camps.map(c => `<tr class="border-t border-slate-100 align-top">
          <td class="p-1.5 font-semibold">${h(c.campName)}<div class="font-normal text-slate-500">${h(c.location)} + ${h(c.base)} · ${c.pins} pins · step ${c.step}/${c.steps}</div></td>
          <td class="p-1.5">${h(c.account)}</td><td class="p-1.5">${h(c.ig)}</td><td class="p-1.5">${h(c.goal)} ${h(c.attribution)}</td>
          <td class="p-1.5">${(c.adsets || []).map(a => `<div><b>${h(a.route)}</b> / ${h(a.lang)} → <span class="${/Top set/.test(a.source) ? 'text-emerald-700' : /Real-sale/.test(a.source) ? 'text-sky-700' : 'text-slate-500'}">${h(a.source)}</span></div>`).join('')}</td></tr>`).join('')}</tbody></table></div>` : ''}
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

  // ---------- 1. Sets ----------
  function setsHtml(d) {
    const sets = (d.locations || []).filter(l => l.pinCount);
    const used = {};
    (d.pairings || []).forEach(p => { used[p.location] = (used[p.location] || 0) + 1; });
    return `
    <div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3">
      <div><h3 class="text-sm font-bold text-slate-900">① Sets <span class="text-slate-400 font-normal">— batches of pin codes (${sets.length})</span></h3>
      <div class="text-[11px] text-slate-500">A set = a saved Location that has pin codes. Its exclusions (Settings › Locations) are applied automatically at launch.</div></div>
      ${(d.legacyRows || []).length ? `<div class="text-[11px] text-amber-800 bg-amber-50 rounded p-2">From the old sheet you had: ${d.legacyRows.map(r => `${h(r.location)} × ${h(r.lang)}`).join(', ')}. To launch them now, make a base per language (e.g. "MH Hindi", "MH Marathi", "MH English") in ② and connect the sets in ④.</div>` : ''}
      <div class="flex flex-wrap gap-1.5">${sets.length ? sets.map(l => `<span class="px-2 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-xs"><b>${h(l.name)}</b> · ${l.pinCount} pins${l.excluded ? ` · <span class="text-rose-700">−${l.excluded} excl</span>` : ''}${l.state ? ` · ${h(l.state)}` : ''}${used[l.name] ? ` · <span class="text-sky-700">${used[l.name]} pairing(s)</span>` : ''}</span>`).join('') : '<span class="text-xs text-slate-400">No pin-code sets yet — create one below.</span>'}</div>
      <details ontoggle="pinDetails('editor', this.open)" class="rounded-xl border border-slate-200 p-3" ${(PIN.open.editor ?? !sets.length) ? 'open' : ''}>
        <summary class="text-xs font-bold text-slate-700 cursor-pointer">✏️ Create / edit a set (pin-code location)</summary>
        ${locationEditorHtml(d)}
      </details>
    </div>`;
  }

  // ---------- 2. Bases ----------
  function blankBase(d) {
    return { id: '', name: '', state: '', product: 'AT', account: '', budget: 300, bidStrategy: 'Lowest Cost', bid: 0, excludeState: '', campNameTemplate: d.defaultCampTemplate, adsets: [{ route: '', lang: '', adsCount: d.settings.adsPerAdset, name: '' }] };
  }
  function langsForRoute(prod, route) {
    const all = (PIN.langsByProd || {})[prod];
    if (!all) return null;
    return all.filter(l => !route || !l.routes || l.routes.includes(route)).map(l => l.name);
  }
  function previewName(d, b, ad, j) {
    const cyc = d.settings.cycles[0] || {};
    const today = new Date();
    const vars = { state: (d.stateCodes || {})[b.state] || b.state || 'ST', stateName: b.state || 'State', set: 'Pune Set A', base: b.name || 'Base', lang: (b.adsets[0] || {}).lang || 'Lang', ig: cyc.ig ? 'IG1' : 'Broad', igName: cyc.ig || 'Broad', step: 1, round: 1, goal: cyc.goal || 'CPT', attr: cyc.attribution || '7-1-1', date: today.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }), product: b.product };
    const fill = t => String(t || '').replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? vars[k] : m));
    if (ad) return ad.name ? fill(String(ad.name).replace(/\{route\}/g, ad.route).replace(/\{n\}/g, j + 1)) : `${b.product} ${ad.route || 'ROUTE'} ${ad.lang || 'Lang'} (auto)`;
    let t = fill(b.campNameTemplate);
    if (!/^\s*PIN\s*\|/i.test(t)) t = `PIN | ${t}`;
    return t;
  }
  function basesHtml(d) {
    const b = PIN.baseDraft || (PIN.baseDraft = blankBase(d));
    const routes = (d.driveRoutes || {})[b.product] || [];
    const stateNames = Object.keys(d.stateCodes || {});
    const inp = (f, label, val, type = 'text', extra = '') => `<label class="font-semibold text-slate-600 flex flex-col gap-0.5">${label}<input type="${type}" value="${h(val)}" ${extra} onchange="pinBD('${f}', this.value)" class="border border-slate-300 rounded px-2 py-1 font-normal"></label>`;
    const sel = (f, label, val, opts, rerender) => `<label class="font-semibold text-slate-600 flex flex-col gap-0.5">${label}<select onchange="pinBD('${f}', this.value, ${rerender ? 1 : 0})" class="border border-slate-300 rounded px-2 py-1 font-normal">${opts.map(o => { const [v, l] = Array.isArray(o) ? o : [o, o]; return `<option value="${h(v)}" ${String(v) === String(val) ? 'selected' : ''}>${h(l)}</option>`; }).join('')}</select></label>`;
    return `
    <div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3">
      <div><h3 class="text-sm font-bold text-slate-900">② Bases <span class="text-slate-400 font-normal">— campaign skeletons (${d.bases.length})</span></h3>
      <div class="text-[11px] text-slate-500">A base = campaign structure: budget, bid, and its ad sets (route + language from Drive). Make one per state/language, e.g. "MH Marathi", "UP Hindi".</div></div>
      ${d.bases.length ? `<div class="overflow-auto"><table class="w-full text-[11px]"><thead class="bg-slate-50 text-slate-600"><tr><th class="p-1.5 text-left">Base</th><th class="p-1.5 text-left">State</th><th class="p-1.5 text-left">Account</th><th class="p-1.5 text-left">Budget</th><th class="p-1.5 text-left">Ad sets</th><th class="p-1.5 text-left">Used by</th><th></th></tr></thead>
        <tbody>${d.bases.map(x => `<tr class="border-t border-slate-100 align-top ${PIN.baseDraft && PIN.baseDraft.id === x.id ? 'bg-sky-50' : ''}"><td class="p-1.5 font-semibold">${h(x.name)}<div class="font-normal text-slate-400">${h(x.campNameTemplate)}</div></td><td class="p-1.5">${h(x.state || 'from set')}</td><td class="p-1.5">${h(x.account || 'default')}</td><td class="p-1.5">₹${x.budget} · ${h(x.bidStrategy)}${x.bid ? ' ₹' + x.bid : ''}</td>
          <td class="p-1.5">${x.adsets.map(a => `${h(a.route)} / ${h(a.lang)} ×${a.adsCount || d.settings.adsPerAdset}`).join('<br>')}</td><td class="p-1.5">${d.pairings.filter(p => p.baseId === x.id).length} pairing(s)</td>
          <td class="p-1.5 whitespace-nowrap"><button onclick="pinBaseEdit('${x.id}')" class="text-[#1877F2] font-semibold">Edit</button> · <button onclick="pinBaseEdit('${x.id}', true)" class="text-slate-600 font-semibold">Clone</button> · <button onclick="pinBaseDelete('${x.id}')" class="text-rose-600 font-semibold">Delete</button></td></tr>`).join('')}</tbody></table></div>` : ''}
      <details ontoggle="pinDetails('base', this.open)" class="rounded-xl border border-slate-200 p-3" ${(PIN.open.base ?? !d.bases.length) ? 'open' : ''}>
        <summary class="text-xs font-bold text-slate-700 cursor-pointer">${b.id ? `✏️ Editing base: ${h(b.name)}` : '➕ New base'}</summary>
        <div class="mt-3 space-y-3 text-xs">
          <div class="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-8 gap-2">
            ${inp('name', 'Base name', b.name, 'text', 'placeholder="MH Marathi"')}
            ${sel('state', 'State', b.state, [['', 'From the set\'s pin codes'], ...stateNames], true)}
            ${sel('product', 'Product', b.product, ['AT', 'MT'], true)}
            ${sel('account', 'Account', b.account, [['', `Default (${d.settings.defaultAccount})`], ...ACCOUNTS])}
            ${inp('budget', 'Budget / ad set (₹)', b.budget, 'number', 'min="1"')}
            ${sel('bidStrategy', 'Bid strategy (CPT)', b.bidStrategy, ['Lowest Cost', 'Cost Cap', 'Bid Cap'])}
            ${inp('bid', 'Bid / cap (₹)', b.bid, 'number', 'min="0"')}
            ${inp('excludeState', 'Also exclude (optional)', b.excludeState, 'text', 'list="excludeLocSuggestions" placeholder="saved location name"')}
          </div>
          <div class="space-y-1">
            <label class="font-semibold text-slate-600 flex flex-col gap-0.5">Campaign name<input value="${h(b.campNameTemplate)}" oninput="pinBD('campNameTemplate', this.value); document.getElementById('pinBaseNamePrev').textContent = pinBasePreview()" class="border border-slate-300 rounded px-2 py-1 font-mono font-normal"></label>
            <div class="text-[11px] text-slate-500">Words in {…} are filled in: <code>{state}</code> MH · <code>{stateName}</code> · <code>{set}</code> · <code>{base}</code> · <code>{lang}</code> · <code>{ig}</code> IG1/IG2 · <code>{igName}</code> · <code>{step}</code> · <code>{round}</code> · <code>{goal}</code> · <code>{attr}</code> · <code>{date}</code> · <code>{product}</code>. It always starts with "PIN |".</div>
            <div class="text-[11px]">Preview: <b id="pinBaseNamePrev" class="font-mono">${h(previewName(d, b))}</b></div>
          </div>
          <div>
            <div class="font-bold text-slate-700 mb-1">Ad sets <span class="font-normal text-slate-400">(each = one route + one language; ads come from top ad sets → real-sale ads → Drive)</span>${PIN.langsByProd && PIN.langsByProd[b.product] ? '' : ' <span class="text-amber-700 font-normal">loading Drive languages…</span>'}</div>
            <table class="text-xs"><thead class="text-slate-500"><tr><th class="p-1 text-left">#</th><th class="p-1 text-left">Route (Drive folder)</th><th class="p-1 text-left">Language</th><th class="p-1 text-left">Ads</th><th class="p-1 text-left">Ad set name (blank = auto)</th><th></th></tr></thead>
              <tbody>${b.adsets.map((a, i) => { const langs = langsForRoute(b.product, a.route); const lopts = langs ? (a.lang && !langs.includes(a.lang) ? [a.lang, ...langs] : langs) : (a.lang ? [a.lang] : []); return `<tr>
                <td class="p-1 font-bold">${i + 1}</td>
                <td class="p-1"><select onchange="pinBA(${i}, 'route', this.value, 1)" class="border border-slate-300 rounded px-1 py-1"><option value="">— pick —</option>${(a.route && !routes.includes(a.route) ? [a.route, ...routes] : routes).map(r => `<option ${r === a.route ? 'selected' : ''}>${h(r)}</option>`).join('')}</select></td>
                <td class="p-1"><select onchange="pinBA(${i}, 'lang', this.value, 1)" class="border border-slate-300 rounded px-1 py-1 ${a.lang && langs && !langs.includes(a.lang) ? 'border-rose-400 text-rose-700' : ''}"><option value="">— pick —</option>${lopts.map(l => `<option ${l === a.lang ? 'selected' : ''}>${h(l)}</option>`).join('')}</select>${a.route && langs && !langs.length ? ' <span class="text-rose-700">no languages in Drive</span>' : ''}</td>
                <td class="p-1"><input type="number" min="1" max="50" value="${a.adsCount || d.settings.adsPerAdset}" onchange="pinBA(${i}, 'adsCount', this.value)" class="w-14 border border-slate-300 rounded px-1 py-1"></td>
                <td class="p-1"><input value="${h(a.name)}" placeholder="${h(previewName(d, b, a, i))}" onchange="pinBA(${i}, 'name', this.value)" class="w-56 border border-slate-300 rounded px-1 py-1"></td>
                <td class="p-1 whitespace-nowrap"><button onclick="pinBAMove(${i},-1)" class="text-slate-400">▲</button><button onclick="pinBAMove(${i},1)" class="text-slate-400">▼</button> <button onclick="pinBADel(${i})" class="text-rose-600 font-bold px-1">✕</button></td></tr>`; }).join('')}</tbody></table>
            <button onclick="pinBAAdd()" class="text-xs font-semibold text-[#1877F2] mt-1">+ Add ad set</button>
          </div>
          <div class="flex gap-2">
            <button onclick="pinBaseSave()" class="px-3 py-1.5 rounded-lg font-semibold bg-emerald-600 text-white">${b.id ? 'Save changes' : 'Save base'}</button>
            ${b.id || b.name ? '<button onclick="pinBaseNew()" class="px-3 py-1.5 rounded-lg font-semibold bg-white border border-slate-300 text-slate-700">New / clear</button>' : ''}
          </div>
        </div>
      </details>
    </div>`;
  }

  // ---------- 3. Cycles ----------
  function cyclesHtml(d) {
    const s = d.settings;
    const presets = d.igPresets && d.igPresets.length ? d.igPresets : ((typeof STATE !== 'undefined' && Array.isArray(STATE.igPresets)) ? STATE.igPresets.map(p => p.name) : []);
    const cyc = PIN.cycDraft || (PIN.cycDraft = JSON.parse(JSON.stringify(s.cycles)));
    const total = cyc.reduce((a, c) => a + (parseInt(c.days, 10) || 0), 0) + (parseInt(PIN.gapDraft ?? s.cycleGapDays, 10) || 0);
    return `
    <div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3">
      <div class="flex items-center justify-between gap-2"><div><h3 class="text-sm font-bold text-slate-900">③ Cycles <span class="text-slate-400 font-normal">— IG rotation (${cyc.length} step${cyc.length === 1 ? '' : 's'})</span></h3>
        <div class="text-[11px] text-slate-500">Each pairing launches with step 1's IG; after its days it launches again with step 2, and so on. After the last step it waits the gap, then starts again at step 1 — a full circle.</div></div>
        <button onclick="pinSaveCycles()" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 text-white">Save cycles</button></div>
      <table class="text-xs"><thead class="text-slate-500"><tr><th class="p-1 text-left">Step</th><th class="p-1 text-left">IG</th><th class="p-1 text-left">Runs for (days)</th><th class="p-1 text-left">Goal</th><th class="p-1 text-left">Attribution</th><th></th></tr></thead>
        <tbody>${cyc.map((c, i) => `<tr>
          <td class="p-1 font-bold">IG${i + 1}</td>
          <td class="p-1"><select onchange="pinCyc(${i}, 'ig', this.value)" class="border border-slate-300 rounded px-1 py-1 w-56"><option value="">— Broad (no IG) —</option>${(c.ig && !presets.includes(c.ig) ? [c.ig, ...presets] : presets).map(p => `<option ${p === c.ig ? 'selected' : ''}>${h(p)}</option>`).join('')}</select></td>
          <td class="p-1"><input type="number" min="1" max="60" value="${c.days}" onchange="pinCyc(${i}, 'days', this.value, 1)" class="w-16 border border-slate-300 rounded px-1 py-1"></td>
          <td class="p-1"><select onchange="pinCyc(${i}, 'goal', this.value)" class="border border-slate-300 rounded px-1 py-1">${['CPT', 'ROAS'].map(g => `<option ${g === c.goal ? 'selected' : ''}>${g}</option>`).join('')}</select></td>
          <td class="p-1"><select onchange="pinCyc(${i}, 'attribution', this.value)" class="border border-slate-300 rounded px-1 py-1">${['7-1-1', '1-1-1'].map(g => `<option ${g === c.attribution ? 'selected' : ''}>${g}</option>`).join('')}</select></td>
          <td class="p-1"><button onclick="pinCycDel(${i})" class="text-rose-600 font-bold px-1 ${cyc.length < 2 ? 'hidden' : ''}">✕</button></td></tr>`).join('')}</tbody></table>
      <div class="flex flex-wrap items-end gap-4 text-xs">
        <button onclick="pinCycAdd()" class="font-semibold text-[#1877F2]">+ Add step</button>
        <label class="font-semibold text-slate-600 flex flex-col gap-0.5">Gap after the last step (days)<input type="number" min="0" max="60" value="${h(PIN.gapDraft ?? s.cycleGapDays)}" onchange="PIN_setGap(this.value)" class="w-24 border border-slate-300 rounded px-1 py-1 font-normal"></label>
        <label class="font-semibold text-slate-600 flex flex-col gap-0.5">Max launches per day (0 = no limit)<input id="pinMaxPerDay" type="number" min="0" value="${s.maxPerDay}" class="w-24 border border-slate-300 rounded px-1 py-1 font-normal"></label>
        <span class="text-slate-500">One full circle = <b>${total} days</b>. Over the limit? The rest wait for the next day.</span>
      </div>
    </div>`;
  }

  // ---------- 4. Pairings ----------
  function pairingsHtml(d) {
    const sets = (d.locations || []).filter(l => l.pinCount);
    const statusCls = { due: 'bg-emerald-100 text-emerald-800', wait: 'bg-sky-100 text-sky-800', off: 'bg-slate-200 text-slate-600' };
    const list = d.pairings || [];
    const allSel = list.length && list.every(p => PIN.sel.has(p.id));
    return `
    <div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div><h3 class="text-sm font-bold text-slate-900">④ Pairings <span class="text-slate-400 font-normal">— Set + Base (${list.length}, ${d.dueToday} due today)</span></h3>
        <div class="text-[11px] text-slate-500">Each pairing walks the cycle on its own dates. Auto-launch (and "Launch due now") launches every pairing that is due.</div></div>
        <a href="/api/pin/pairings/export" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-white border border-slate-300 text-slate-700 hover:bg-slate-100">Download (CSV)</a>
      </div>
      <details ontoggle="pinDetails('pair', this.open)" class="rounded-xl border border-slate-200 p-3" ${(PIN.open.pair ?? !list.length) ? 'open' : ''}>
        <summary class="text-xs font-bold text-slate-700 cursor-pointer">🔗 Connect sets with a base</summary>
        <div class="grid lg:grid-cols-2 gap-4 mt-3 text-xs">
          <div class="space-y-1"><div class="font-semibold text-slate-600">1. Tick sets</div>
            <div class="max-h-48 overflow-auto border border-slate-200 rounded-lg divide-y divide-slate-100">${sets.length ? sets.map(l => `<label class="flex items-center gap-2 px-2 py-1.5 cursor-pointer hover:bg-slate-50"><input type="checkbox" ${PIN.locPick.has(l.name) ? 'checked' : ''} onchange="pinLocPick(${h(JSON.stringify(l.name))}, this.checked)"><span class="font-semibold flex-1">${h(l.name)}</span><span class="text-slate-500">${l.pinCount} pins${l.state ? ' · ' + h(l.state) : ''}</span></label>`).join('') : '<div class="p-2 text-slate-400">No sets yet (step ①).</div>'}</div></div>
          <div class="space-y-2">
            <label class="font-semibold text-slate-600 flex flex-col gap-0.5">2. Base<select id="pinPairBase" class="border border-slate-300 rounded px-2 py-1 font-normal">${d.bases.length ? d.bases.map(b => `<option value="${h(b.id)}">${h(b.name)}${b.state ? ' · ' + h(b.state) : ''} (${b.adsets.length} ad sets)</option>`).join('') : '<option value="">No bases yet (step ②)</option>'}</select></label>
            <label class="font-semibold text-slate-600 flex flex-col gap-0.5">3. First launch date<input id="pinPairStart" type="date" value="${new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })}" class="border border-slate-300 rounded px-2 py-1 font-normal w-44"></label>
            <button onclick="pinPairAdd()" class="px-3 py-1.5 rounded-lg font-semibold bg-emerald-600 text-white">Connect ${PIN.locPick.size} set(s)</button>
            <div class="text-[11px] text-slate-500">Tip: give the same set different bases (e.g. Hindi and Marathi), or start sets on different dates to spread launches.</div>
          </div>
        </div>
      </details>
      ${list.length ? `
      <div class="flex flex-wrap items-center gap-2 text-xs bg-slate-50 rounded-lg p-2">
        <span class="font-semibold">${PIN.sel.size} selected:</span>
        <button onclick="pinLaunchSelected(true)" class="px-2 py-1 rounded bg-violet-600 text-white font-semibold">Dry run</button>
        <button onclick="pinLaunchSelected(false)" class="px-2 py-1 rounded bg-[#1877F2] text-white font-semibold">Launch now</button>
        <button onclick="pinPairBulk({enabled:true})" class="px-2 py-1 rounded bg-white border border-slate-300">Turn on</button>
        <button onclick="pinPairBulk({enabled:false})" class="px-2 py-1 rounded bg-white border border-slate-300">Turn off</button>
        <button onclick="pinPairBulk({resetCycle:true})" class="px-2 py-1 rounded bg-white border border-slate-300" title="Back to step 1, due today">Restart cycle</button>
        <select onchange="if(this.value){pinPairBulk({baseId:this.value});this.value=''}" class="rounded border border-slate-300 px-1 py-1"><option value="">Change base…</option>${d.bases.map(b => `<option value="${h(b.id)}">${h(b.name)}</option>`).join('')}</select>
        <button onclick="pinPairDelete()" class="px-2 py-1 rounded bg-white border border-rose-300 text-rose-700">Delete</button>
      </div>
      <div class="overflow-auto max-h-[28rem]"><table class="w-full text-[11px]">
        <thead class="bg-slate-50 text-slate-600 sticky top-0"><tr><th class="p-1.5"><input type="checkbox" ${allSel ? 'checked' : ''} onchange="pinSelectAll(this.checked)"></th><th class="p-1.5 text-left">Set</th><th class="p-1.5 text-left">Base</th><th class="p-1.5 text-left">Status</th><th class="p-1.5 text-left">Next launch</th><th class="p-1.5 text-left">Coming up</th><th class="p-1.5 text-left">Launched</th></tr></thead>
        <tbody>${list.map(p => `<tr class="border-t border-slate-100 align-top">
          <td class="p-1.5"><input type="checkbox" ${PIN.sel.has(p.id) ? 'checked' : ''} onchange="pinSelect('${p.id}', this.checked)"></td>
          <td class="p-1.5 font-semibold">${h(p.location)}<div class="font-normal text-slate-400">${p.pinCount} pins · ${h(p.state || '')}</div></td>
          <td class="p-1.5">${h(p.baseName)}</td>
          <td class="p-1.5"><span class="px-1.5 py-0.5 rounded font-semibold ${statusCls[p.statusCode] || ''}">${h(p.statusLabel)}</span>
            <div class="mt-1"><button onclick="pinPairBulk({enabled:${!p.enabled}}, '${p.id}')" class="text-[#1877F2] font-semibold">${p.enabled ? 'Turn off' : 'Turn on'}</button></div></td>
          <td class="p-1.5">Step ${p.nextStep.step}/${p.nextStep.of} · <b>${h(p.nextStep.ig)}</b><div>${h(p.nextStep.goal)} ${h(p.nextStep.attribution)} · round ${p.round || 1}</div>
            <input type="date" value="${h(p.nextDate)}" onchange="pinPairBulk({nextDate:this.value}, '${p.id}')" class="mt-0.5 border border-slate-300 rounded px-1 text-[11px]"></td>
          <td class="p-1.5 text-slate-600">${(p.preview || []).slice(1, 6).map(x => `${h(x.date.slice(5))} IG${x.step}${x.round !== (p.round || 1) ? ' ↻' : ''}`).join(' → ')}</td>
          <td class="p-1.5">${(p.history || []).length}${p.lastLaunch ? `<div class="text-slate-400">last ${h(p.lastLaunch.date)}</div>` : ''}</td></tr>`).join('')}</tbody></table></div>` : ''}
    </div>`;
  }

  // ---------- common settings ----------
  function settingsHtml(d) {
    const s = d.settings;
    const num = (id, label, val, extra = '') => `<label class="text-xs font-semibold text-slate-600 flex flex-col gap-0.5">${label}<input id="${id}" type="number" value="${h(val)}" ${extra} class="border border-slate-300 rounded px-2 py-1 font-normal"></label>`;
    const sel = (id, label, val, opts) => `<label class="text-xs font-semibold text-slate-600 flex flex-col gap-0.5">${label}<select id="${id}" class="border border-slate-300 rounded px-2 py-1 font-normal">${opts.map(o => `<option ${String(o) === String(val) ? 'selected' : ''}>${h(o)}</option>`).join('')}</select></label>`;
    return `
    <div class="bg-white rounded-2xl border border-slate-200 p-4 shadow-sm space-y-3">
      <div class="flex items-center justify-between"><h3 class="text-sm font-bold text-slate-900">Common launch settings <span class="text-slate-400 font-normal">(all bases)</span></h3>
        <button onclick="pinSaveAllSettings()" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 text-white">Save settings</button></div>
      <div class="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3">
        ${sel('pinDefAcct', 'Default account', s.defaultAccount, ACCOUNTS)}
        ${sel('pinLaunchStatus', 'Launch as', s.launchStatus, ['ACTIVE', 'PAUSED'])}
        ${num('pinMinRoas', 'Min ROAS (ROAS steps, 0 = none)', s.minRoas, 'min="0" step="0.1"')}
        ${num('pinAgeMin', 'Age min', s.ageMin)}
        ${num('pinAgeMax', 'Age max', s.ageMax)}
        ${sel('pinGender', 'Gender', s.gender, ['ALL', 'MALE', 'FEMALE'])}
        ${sel('pinPartnership', 'Partnership', s.partnership, ['Auto', 'ON', 'OFF'])}
        ${num('pinAdsPer', 'Default ads per ad set', s.adsPerAdset, 'min="1" max="50"')}
        ${num('pinMinGood', 'Min good ads for a "top" ad set', s.minGoodAds, 'min="1"')}
        ${num('pinGoodCpt', 'Good ad = real CPT ≤ (₹)', s.goodCpt, 'min="1"')}
        <label class="text-xs font-semibold text-slate-600 flex flex-col gap-0.5 col-span-2">Take top ads from<select id="pinTopScope" class="border border-slate-300 rounded px-2 py-1 font-normal">
          <option value="all" ${s.topAdsScope !== 'state' ? 'selected' : ''}>All 8 accounts — match by route + language (any state)</option>
          <option value="state" ${s.topAdsScope === 'state' ? 'selected' : ''}>All 8 accounts — same state only</option></select></label>
      </div>
      <div class="text-[11px] text-slate-500">Ads in each ad set: ① a top ad set (from any of the 8 accounts, same route + language${s.topAdsScope === 'state' ? ' + state' : ''}) with ${s.minGoodAds}+ good ads → its best ads; ② otherwise ads with a real sale; ③ the rest from that route's Drive folder.</div>
    </div>`;
  }

  function locationEditorHtml(d) {
    const ed = PIN.editor;
    const pinLocs = (d.locations || []).filter(l => l.pinCount && !l.otherPlaces);
    const f = ed.found;
    return `
    <div class="grid lg:grid-cols-2 gap-4 mt-3">
      <div class="space-y-2 text-xs">
        <label class="font-semibold text-slate-600 flex flex-col gap-0.5">Edit an existing pin-code location (or leave on "New")
          <select onchange="pinEditLoad(this.value)" class="border border-slate-300 rounded px-2 py-1 font-normal"><option value="">— New location —</option>${pinLocs.map(l => `<option ${ed.name === l.name ? 'selected' : ''}>${h(l.name)}</option>`).join('')}</select></label>
        <label class="font-semibold text-slate-600 flex flex-col gap-0.5">Location name<input id="pinEdName" value="${h(ed.name)}" placeholder="e.g. MH Pune Set 1" class="border border-slate-300 rounded px-2 py-1 font-normal"></label>
        <label class="font-semibold text-slate-600 flex flex-col gap-0.5">Pin codes<textarea id="pinEdPins" rows="6" class="border border-slate-300 rounded-lg p-2 font-mono font-normal" placeholder="Paste pin codes — one per line, or comma / space separated">${h(ed.pins)}</textarea></label>
        <div class="flex gap-2">
          <button onclick="pinEdLookup()" class="px-3 py-1.5 rounded-lg font-semibold bg-slate-800 text-white">${PIN.busy.lookup ? 'Checking…' : 'Check pin codes in Meta'}</button>
          <button onclick="pinEdSave()" class="px-3 py-1.5 rounded-lg font-semibold bg-emerald-600 text-white ${f && f.found.length ? '' : 'opacity-50'}">Save to Locations</button>
        </div>
        <div class="text-[11px] text-slate-500">Saved here = saved in Settings › Locations too, so you can also use it in the normal Launch tab. Locations that mix states/cities with pin codes are edited in Settings › Locations.</div>
      </div>
      <div class="text-xs space-y-1">
        ${f ? `<div class="font-semibold ${f.notFound.length ? 'text-amber-700' : 'text-emerald-700'}">${f.found.length} found in Meta${f.notFound.length ? ` · ${f.notFound.length} not found` : ''}${f.dup ? ` · ${f.dup} duplicate(s) removed` : ''}${f.ms !== undefined ? ` · ${(f.ms / 1000).toFixed(1)}s` : ''}</div>
          ${f.notFound.length ? `<div class="text-rose-700">Not found: ${h(f.notFound.join(', '))}</div>` : ''}
          <div class="max-h-56 overflow-auto flex flex-wrap gap-1">${f.found.map(z => `<span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800">${h(String(z.key).replace(/^IN:/, ''))} · ${h(z.primary_city || z.name || '')}${z.region ? ', ' + h(z.region) : ''}</span>`).join('')}</div>` : '<div class="text-slate-400">Click "Check pin codes in Meta" to see which codes Meta knows before saving.</div>'}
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
        <div><h3 class="text-sm font-bold text-slate-900">Top Ad Set finder <span class="text-slate-400 font-normal">(${s.topAdsScope === 'state' ? 'state' : 'route'} × language, all 8 accounts)</span></h3>
        <div class="text-[11px] text-slate-500">A "top" ad set needs at least ${s.minGoodAds} ads with real CPT ≤ ₹${s.goodCpt}. Your normal Top Ads page is not changed. ${f ? `Last scan ${fmtIst(new Date(f.scannedAt).toISOString())} (${h(f.window.since)} → ${h(f.window.until)}), ${f.totalAds} ads with real sales.` : 'Not scanned yet — a launch scans automatically if data is older than ' + s.finderMaxAgeHours + 'h.'}</div></div>
        <button onclick="pinRunFinder()" class="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-800 text-white">${PIN.busy.finder ? 'Scanning…' : 'Fetch top ad sets'}</button>
      </div>
      <div class="flex flex-wrap items-end gap-3 text-xs">
        <label class="font-semibold text-slate-600 flex flex-col gap-0.5">Data range
          <select id="pinFinderMode" onchange="pinFinderModeChange(this.value)" class="border border-slate-300 rounded px-2 py-1 font-normal">
            <option value="rolling" ${s.finderFrom ? '' : 'selected'}>Last N days (rolling)</option>
            <option value="custom" ${s.finderFrom ? 'selected' : ''}>Fixed dates</option></select></label>
        <label class="font-semibold text-slate-600 flex flex-col gap-0.5 ${s.finderFrom ? 'hidden' : ''}" id="pinFinderDaysWrap">Days back (incl. today)<input id="pinFinderDays" type="number" min="1" max="90" value="${s.finderDays}" class="border border-slate-300 rounded px-2 py-1 w-24 font-normal"></label>
        <label class="font-semibold text-slate-600 flex flex-col gap-0.5 ${s.finderFrom ? '' : 'hidden'}" data-pin-custom>From<input id="pinFinderFrom" type="date" value="${h(s.finderFrom)}" class="border border-slate-300 rounded px-2 py-1 font-normal"></label>
        <label class="font-semibold text-slate-600 flex flex-col gap-0.5 ${s.finderFrom ? '' : 'hidden'}" data-pin-custom>To (blank = today)<input id="pinFinderTo" type="date" value="${h(s.finderTo)}" class="border border-slate-300 rounded px-2 py-1 font-normal"></label>
        <button onclick="pinSaveFinderRange()" class="px-3 py-1.5 rounded-lg font-semibold bg-emerald-600 text-white">Save range</button>
        <span class="text-[11px] text-slate-500">Used now: <b>${h(d.finderWindow.since)} → ${h(d.finderWindow.until)}</b>. Launches use this same range (re-scanned if older than ${s.finderMaxAgeHours}h or the range changed).</span>
      </div>
      ${f && (f.errors || []).length ? `<div class="text-xs text-rose-700 bg-rose-50 rounded p-2">${f.errors.map(h).join('<br>')}</div>` : ''}
      ${f && f.grid.length ? `<div class="overflow-auto max-h-96"><table class="w-full text-[11px]">
        <thead class="bg-slate-50 text-slate-600 sticky top-0"><tr><th class="p-1.5 text-left">${s.topAdsScope === 'state' ? 'State' : 'Route'}</th><th class="p-1.5 text-left">Language</th><th class="p-1.5 text-left">Result</th><th class="p-1.5 text-left">Best ad set</th><th class="p-1.5 text-left">Good ads</th><th class="p-1.5 text-left">CPT</th><th class="p-1.5 text-left">Ads it would use</th></tr></thead>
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
    const y = window.scrollY;
    root.innerHTML = [controlBar(d.settings), planHtml(d.lastPlan), rulesResultHtml(d.lastRules), setsHtml(d), basesHtml(d), cyclesHtml(d), pairingsHtml(d), settingsHtml(d), finderHtml(d), rulesHtml(d), launchedHtml(d)].join('');
    if (typeof lucide !== 'undefined') lucide.createIcons();
    window.scrollTo(0, y);
  }

  async function loadDriveLangs(prod) {
    PIN.langsByProd = PIN.langsByProd || {};
    if (PIN.langsByProd[prod] || PIN.busy['langs' + prod]) return;
    const routes = ((PIN.data.driveRoutes || {})[prod] || []);
    if (!routes.length) { PIN.langsByProd[prod] = []; render(); return; }
    PIN.busy['langs' + prod] = true;
    try {
      const out = await api(`/api/pin/drive-languages?product=${encodeURIComponent(prod)}&routes=${encodeURIComponent(routes.join('|'))}`);
      PIN.langsByProd[prod] = out.languages || [];
    } catch { PIN.langsByProd[prod] = null; }
    PIN.busy['langs' + prod] = false;
    render();
  }

  // ---------- actions ----------
  window.pinToggleMaster = () => {
    const on = !PIN.data.settings.master;
    if (on && !confirm('Turn the Pin Campaigns master switch ON?\n\nScheduled auto-launch and day-wise rules (if their own switches are ON) will then run on their own on the server.')) return;
    saveSettings({ master: on }, true);
  };
  window.pinToggleSched = key => saveSettings({ [key]: { enabled: !PIN.data.settings[key].enabled } }, true);
  window.pinSetTime = (key, val) => saveSettings({ [key]: { time: val } }, true);
  window.pinToggleDay = (key, i) => {
    const days = new Set(PIN.data.settings[key].days);
    if (days.has(i)) days.delete(i); else days.add(i);
    saveSettings({ [key]: { days: Array.from(days) } }, true);
  };
  window.pinDetails = (k, open) => { PIN.open[k] = open; };
  window.pinSelect = (id, on) => { if (on) PIN.sel.add(id); else PIN.sel.delete(id); render(); };
  window.pinSelectAll = on => { (PIN.data.pairings || []).forEach(p => (on ? PIN.sel.add(p.id) : PIN.sel.delete(p.id))); render(); };
  window.pinLocPick = (name, on) => { if (on) PIN.locPick.add(name); else PIN.locPick.delete(name); render(); };

  // bases
  window.pinBD = (f, v, rerender) => {
    const b = PIN.baseDraft;
    b[f] = v;
    if (f === 'product') { b.adsets.forEach(a => { a.route = ''; a.lang = ''; }); loadDriveLangs(v); }
    if (rerender) render();
  };
  window.pinBasePreview = () => previewName(PIN.data, PIN.baseDraft);
  window.pinBA = (i, f, v, rerender) => {
    const a = PIN.baseDraft.adsets[i];
    a[f] = v;
    if (f === 'route') { const ls = langsForRoute(PIN.baseDraft.product, v); if (ls && a.lang && !ls.includes(a.lang)) a.lang = ''; }
    if (rerender) render();
  };
  window.pinBAAdd = () => {
    const b = PIN.baseDraft;
    const last = b.adsets[b.adsets.length - 1];
    b.adsets.push({ route: '', lang: last ? last.lang : '', adsCount: last ? last.adsCount : PIN.data.settings.adsPerAdset, name: '' });
    render();
  };
  window.pinBADel = i => { PIN.baseDraft.adsets.splice(i, 1); render(); };
  window.pinBAMove = (i, dir) => {
    const a = PIN.baseDraft.adsets; const j = i + dir;
    if (j < 0 || j >= a.length) return;
    [a[i], a[j]] = [a[j], a[i]]; render();
  };
  window.pinBaseNew = () => { PIN.baseDraft = blankBase(PIN.data); render(); };
  window.pinBaseEdit = (id, cloneIt) => {
    const b = PIN.data.bases.find(x => x.id === id);
    if (!b) return;
    PIN.baseDraft = JSON.parse(JSON.stringify(b));
    if (cloneIt) { PIN.baseDraft.id = ''; PIN.baseDraft.name = `${b.name} copy`; }
    PIN.open.base = true;
    loadDriveLangs(b.product);
    render();
  };
  window.pinBaseSave = async () => {
    const b = PIN.baseDraft;
    if (!String(b.name || '').trim()) return toast('Give the base a name', 'error');
    const bad = b.adsets.filter(a => !a.route || !a.lang);
    if (bad.length) return toast('Every ad set needs a route and a language', 'error');
    try {
      const out = await api('/api/pin/bases/save', { method: 'POST', body: JSON.stringify({ base: b }) });
      if (!out.ok) return toast(out.error, 'error');
      toast(`Base "${out.base.name}" saved`, 'success');
      PIN.baseDraft = blankBase(PIN.data);
      await load();
    } catch (e) { toast(e.message, 'error'); }
  };
  window.pinBaseDelete = async id => {
    const b = PIN.data.bases.find(x => x.id === id);
    if (!b || !confirm(`Delete base "${b.name}"?`)) return;
    try {
      const out = await api('/api/pin/bases/delete', { method: 'POST', body: JSON.stringify({ id }) });
      if (!out.ok) return toast(out.error, 'error');
      if (PIN.baseDraft && PIN.baseDraft.id === id) PIN.baseDraft = null;
      await load();
    } catch (e) { toast(e.message, 'error'); }
  };

  // cycles
  window.pinCyc = (i, f, v, rerender) => { PIN.cycDraft[i][f] = v; if (rerender) render(); };
  window.pinCycAdd = () => { const last = PIN.cycDraft[PIN.cycDraft.length - 1] || {}; PIN.cycDraft.push({ ig: '', days: last.days || 3, goal: last.goal || 'CPT', attribution: last.attribution || '7-1-1' }); render(); };
  window.pinCycDel = i => { if (PIN.cycDraft.length > 1) { PIN.cycDraft.splice(i, 1); render(); } };
  window.PIN_setGap = v => { PIN.gapDraft = v; render(); };
  window.pinSaveCycles = async () => {
    await saveSettings({ cycles: PIN.cycDraft, cycleGapDays: PIN.gapDraft ?? PIN.data.settings.cycleGapDays, maxPerDay: $('pinMaxPerDay').value });
    PIN.cycDraft = null; PIN.gapDraft = undefined; render();
  };

  // pairings
  window.pinPairAdd = async () => {
    if (!PIN.locPick.size) return toast('Tick at least one set', 'error');
    const baseId = $('pinPairBase').value;
    if (!baseId) return toast('Create a base first', 'error');
    try {
      const out = await api('/api/pin/pairings/add', { method: 'POST', body: JSON.stringify({ sets: Array.from(PIN.locPick), baseId, startDate: $('pinPairStart').value }) });
      if (!out.ok) return toast(out.error, 'error');
      toast(`Connected ${out.added} set(s)${out.errors.length ? `, ${out.errors.length} skipped` : ''}`, out.errors.length ? 'warn' : 'success');
      if (out.errors.length) alert(`Skipped:\n${out.errors.join('\n')}`);
      PIN.locPick.clear();
      await load();
    } catch (e) { toast(e.message, 'error'); }
  };
  window.pinPairBulk = async (patch, oneId) => {
    const ids = oneId ? [oneId] : Array.from(PIN.sel);
    if (!ids.length) return toast('Select some pairings first', 'error');
    try {
      await api('/api/pin/pairings/update', { method: 'POST', body: JSON.stringify({ ids, patch }) });
      await load();
    } catch (e) { toast(e.message, 'error'); }
  };
  window.pinPairDelete = async () => {
    if (!PIN.sel.size) return;
    if (!confirm(`Delete ${PIN.sel.size} pairing(s)? (Campaigns already on Meta are not touched.)`)) return;
    try {
      await api('/api/pin/pairings/delete', { method: 'POST', body: JSON.stringify({ ids: Array.from(PIN.sel) }) });
      PIN.sel.clear();
      await load();
    } catch (e) { toast(e.message, 'error'); }
  };

  window.pinSaveAllSettings = () => {
    const v = id => $(id) ? $(id).value : undefined;
    saveSettings({
      defaultAccount: v('pinDefAcct'), minRoas: v('pinMinRoas'), launchStatus: v('pinLaunchStatus'),
      ageMin: v('pinAgeMin'), ageMax: v('pinAgeMax'), gender: v('pinGender'), partnership: v('pinPartnership'),
      adsPerAdset: v('pinAdsPer'), minGoodAds: v('pinMinGood'), goodCpt: v('pinGoodCpt'), topAdsScope: v('pinTopScope')
    });
  };

  async function launch(dryRun, pairingIds) {
    if (!dryRun) {
      const what = pairingIds ? `${pairingIds.length} selected pairing(s)` : 'every pairing that is due today';
      if (!confirm(`LIVE launch ${what} on Meta now?\n\nTip: run "Dry run" first to see exactly what will be created.`)) return;
    }
    try {
      toast(dryRun ? 'Planning dry run…' : 'Pin launch started — progress shows in the log below and in Logs', 'info');
      const out = await api('/api/pin/launch', { method: 'POST', body: JSON.stringify({ dryRun, pairingIds: pairingIds || null }), _noRetry: true });
      if (!out.ok) toast(out.error, 'error');
      else if (dryRun) toast(`Dry run: ${(out.plan.campaigns || []).length} campaign(s) would launch`, 'success');
      await load();
    } catch (e) { toast(e.message, 'error'); }
  }
  window.pinLaunch = dryRun => launch(dryRun, null);
  window.pinLaunchSelected = dryRun => {
    if (!PIN.sel.size) return toast('Select some pairings first', 'error');
    launch(dryRun, Array.from(PIN.sel));
  };
  window.pinEditLoad = name => {
    const loc = (PIN.data.locations || []).find(l => l.name === name);
    PIN.editor = { name: loc ? loc.name : '', pins: loc ? (loc.pins || []).join(', ') : '', found: null };
    render();
  };
  window.pinEdLookup = async () => {
    PIN.editor.name = $('pinEdName').value.trim();
    PIN.editor.pins = $('pinEdPins').value;
    if (!PIN.editor.pins.trim()) return toast('Type some pin codes first', 'error');
    PIN.busy.lookup = true; render();
    try {
      const out = await api('/api/locations/pincodes', { method: 'POST', body: JSON.stringify({ pins: PIN.editor.pins, account: PIN.data.settings.defaultAccount }) });
      PIN.editor.found = { found: out.found || [], notFound: out.notFound || [], dup: out.duplicatesRemoved || 0, ms: out.ms };
      if ((out.errors || []).length) toast(`Some lookups failed: ${out.errors[0]}`, 'error');
    } catch (e) { toast(e.message, 'error'); }
    PIN.busy.lookup = false; render();
  };
  window.pinEdSave = async () => {
    const f = PIN.editor.found;
    PIN.editor.name = $('pinEdName').value.trim();
    if (!PIN.editor.name) return toast('Give the location a name', 'error');
    if (!f || !f.found.length) return toast('Check the pin codes in Meta first', 'error');
    if (f.notFound.length && !confirm(`${f.notFound.length} pin code(s) were not found in Meta and will be left out. Save the other ${f.found.length}?`)) return;
    const exists = (PIN.data.locations || []).find(l => l.name.toLowerCase() === PIN.editor.name.toLowerCase());
    if (exists && !confirm(`Overwrite the saved location "${exists.name}" with these ${f.found.length} pin codes?`)) return;
    try {
      const out = await api('/api/locations', { method: 'POST', body: JSON.stringify({ name: PIN.editor.name, geoItems: f.found, placesText: '', radiusKm: 40, kind: 'cluster' }) });
      if (typeof STATE !== 'undefined') STATE.locations = out.locations || STATE.locations;
      toast(`Saved "${PIN.editor.name}" (${f.found.length} pin codes) to Locations`, 'success');
      PIN.editor = { name: '', pins: '', found: null };
      await load();
    } catch (e) { toast(e.message, 'error'); }
  };
  window.pinFinderModeChange = v => {
    document.querySelectorAll('[data-pin-custom]').forEach(el => el.classList.toggle('hidden', v !== 'custom'));
    $('pinFinderDaysWrap').classList.toggle('hidden', v === 'custom');
  };
  window.pinSaveFinderRange = () => {
    const custom = $('pinFinderMode').value === 'custom';
    if (custom && !$('pinFinderFrom').value) return toast('Pick a From date', 'error');
    saveSettings(custom
      ? { finderFrom: $('pinFinderFrom').value, finderTo: $('pinFinderTo').value }
      : { finderFrom: '', finderTo: '', finderDays: $('pinFinderDays').value });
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
