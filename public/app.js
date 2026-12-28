'use strict';

const STATE = {
  user: null,
  _prefsHydratedUser: '',
  userPrefs: {},
  activeMode: localStorage.getItem('studio_mode') || 'launch',
  queuePanelCollapsed: localStorage.getItem('queue_panel_collapsed') === '1',
  queueScope: 'mine',
  editingQueueId: null,
  accounts: [],
  accountMap: {},
  teamStatus: { limits: {}, accounts: {}, activeJobs: [] },
  teamActivity: [],
  offersByProduct: { AT: [], MT: [] },
  langsByOfferCache: {},
  langsPending: {},
  locations: [],
  locMap: {},
  locPickedGeoItems: [],
  locExcludeItems: [],
  locPickMode: 'include',
  editingLocationId: null,
  languages: [],
  igPresets: [],
  igMap: {},
  igCombineCheckedIdx: new Set(),
  adCopies: {},
  mtAdCopies: {},
  adCopyTab: 'AT',
  driveMemory: {},
  driveOrderSelectedAccts: new Set(),
  baseGroups: [],
  editingBaseGroupId: null,
  bgEditorAdSets: [],
  builderAdSets: [],
  builderMultiMode: false,
  builderMultiAccounts: [],
  builderAccountOverrides: {},
  builderMultiStateMode: false,
  builderMultiStates: [],
  builderMultiStateFilter: 'ALL',
  builderMultiStateSearch: '',
  multiCloneAccountOverrides: {},
  campNameManual: false,
  queue: [],
  launchHistory: [],
  logs: [],
  // Panel Control (Meta Ads Manager-style hierarchy: campaigns -> adsets -> ads)
  panelMode: 'campaigns',
  panelRows: [],
  panelLogs: [],
  panelDupCampaigns: [],
  activePanelDupJobId: null,
  panelDupRow: null,
  panelCache: { campaigns: [], adsets: [], ads: [], accounts: [] },
  panelSummaryRow: null,
  panelFilterCampaigns: [],
  panelFilterAdSets: [],
  panelExpandedCamps: new Set(),
  panelExpandedAdsets: new Set(),
  panelCampAdsets: {},
  panelAdsetAds: {},
  panelLoadingExpand: new Set(),
  panelColumns: null,
  panelUserViews: { activeViewId: 'default', views: [] },
  panelDraggedColId: null,
  panelRenderLimit: 150,
  // Analyzer & Pusher
  analyzerTab: 'analyze',
  analyzerFilter: 'ALL',
  analyzerStateFilter: 'ALL',
  analyzerSearch: '',
  analyzerSearchExclude: '',
  analyzerSort: '',
  analyzerSelectedUids: new Set(),
  analyzerRenderLimit: 150,
  aslRenderLimit: 150,
  analyzerCheckpoint: null,
  driveRoots: { AT: '', MT: '' },
  topAdsAutoScan: { enabled: true, hour: 6, minute: 30, maxCpt: 250, days: 7 },
  bestAdSetsCtx: null,
  analyzerRows: [],
  pusherRows: [],
  noSpendRows: [],
  noSpendSelectedUids: new Set(),
  activeAnalyzerJobId: null,
  activePusherJobId: null,
  activeNoSpendJobId: null,
  anaLogFilterStatus: 'ALL',
  anaLogFilterModule: 'ALL',
  anaLogFilterAccount: 'ALL',
  anaLogSearch: '',
  // Rules Engine & Pause/Budget Logs
  rulesState: null,
  selectedSugUids: new Set(),
  pendingRulesAction: null,
  autoLogFilterStatus: 'ALL',
  autoLogFilterModule: 'ALL',
  autoLogFilterAccount: 'ALL',
  autoLogSearch: '',
  // Busy / double-click lock & rate limit popup
  inFlight: new Set(),
  rateLimitAlertItems: [],
  rateLimitContext: '',
  // Launch Subtabs (Camp Launch vs Ad Set Launch) & Top Ads
  launchSubTab: 'camp',
  aslAdSets: [],
  aslCampaigns: [],
  aslSelectedIds: new Set(),
  aslAccountOverrides: {},
  activeAslJobId: null,
  topAdsData: null,
  topAdsSubTab: 'ads',
  topAdsLever: 'adset',
  topAdsSelectedUids: new Set(),
  topAdSetsSelectedIds: new Set(),
  topAdSetsDeployCtx: null,
  activeTopAdsJobId: null,
  pickTopAdsCtx: null,
  topDeployCtx: null,
  cachedTopAdsAll: [],
  geoCleanupRows: [],
  dupAdsetCleanupRows: [],
  dupAdsetCleanupSummary: null,
  trimAdsCleanupRows: [],
  trimAdsCleanupSummary: null,
  acctBalances: { fetchedAt: 0, loading: false, loadingAcct: '', byName: {} }
};

function getSearchTokens(rawQuery) {
  const raw = String(rawQuery || '').trim();
  if (!raw) return [];
  const spaceCommaTokens = raw.split(/[\s,;]+/).map(t => t.replace(/^id:/i, '').trim().toLowerCase()).filter(Boolean);
  if (spaceCommaTokens.length > 0 && spaceCommaTokens.every(t => /^\d{6,}$/.test(t))) {
    return spaceCommaTokens;
  }
  return raw.split(/[,;\n]+/).map(g => g.replace(/^id:/i, '').trim().toLowerCase()).filter(Boolean);
}

function getSearchMatchOrderIndex(rawQuery, haystackFields) {
  const tokens = getSearchTokens(rawQuery);
  if (!tokens.length) return 0;
  const hay = (Array.isArray(haystackFields) ? haystackFields : [haystackFields])
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  for (let i = 0; i < tokens.length; i++) {
    const group = tokens[i];
    if (hay.includes(group)) return i;
    const words = group.split(/\s+/).filter(Boolean);
    if (words.length > 1 && words.every(w => hay.includes(w))) return i;
  }
  return 999999;
}

function matchesMultiSearch(rawQuery, haystackFields) {
  const raw = String(rawQuery || '').trim();
  if (!raw) return true;
  return getSearchMatchOrderIndex(raw, haystackFields) < 999999;
}

function applyThemeMode(mode) {
  const isDark = mode === 'dark';
  document.documentElement.classList.toggle('dark', isDark);
  const icon = document.getElementById('themeToggleIcon');
  const txt = document.getElementById('themeToggleText');
  if (icon) icon.textContent = isDark ? '☀️' : '🌙';
  if (txt) txt.textContent = isDark ? 'Light' : 'Dark';
}

function userScopedStorageKey(base) {
  const u = (STATE.user && STATE.user.username) ? String(STATE.user.username).trim().toLowerCase() : '';
  return u ? `${base}::${u}` : base;
}

function getUserLocal(base, fallback = null) {
  try {
    const sk = userScopedStorageKey(base);
    const v = localStorage.getItem(sk);
    if (v !== null) return v;
    if (sk !== base) {
      const legacy = localStorage.getItem(base);
      if (legacy !== null) return legacy;
    }
  } catch { }
  return fallback;
}

function setUserLocal(base, val) {
  try {
    localStorage.setItem(userScopedStorageKey(base), String(val));
  } catch { }
}

let _prefsSaveTimer = null;
let _prefsPendingPatch = {};
let _prefsHydrating = false;

function saveUserPrefs(patch = {}) {
  if (_prefsHydrating || !STATE.user) return;
  STATE.userPrefs = { ...(STATE.userPrefs || {}), ...patch };
  _prefsPendingPatch = { ..._prefsPendingPatch, ...patch };
  clearTimeout(_prefsSaveTimer);
  _prefsSaveTimer = setTimeout(() => {
    const out = { ..._prefsPendingPatch };
    _prefsPendingPatch = {};
    api('/api/user/prefs', { method: 'PUT', body: JSON.stringify(out) }).catch(() => { });
  }, 300);
}

function getOffersForProd(prod) {
  const p = String(prod || 'AT').trim().toUpperCase();
  const byProd = STATE.offersByProduct || { AT: [], MT: [] };
  if (p === 'BOTH' || p === 'AT+MT' || p === 'AT_MT') {
    if (Array.isArray(byProd.BOTH) && byProd.BOTH.length) return byProd.BOTH;
    const at = Array.isArray(byProd.AT) ? byProd.AT : [];
    const mt = Array.isArray(byProd.MT) ? byProd.MT : [];
    const mtSet = new Set(mt.map(x => String(x).toLowerCase()));
    const shared = at.filter(x => mtSet.has(String(x).toLowerCase()));
    if (shared.length) return shared;
    return Array.from(new Set([...at, ...mt]));
  }
  return Array.isArray(byProd[p]) ? byProd[p] : [];
}

function formatProdLabel(prod) {
  const p = String(prod || 'AT').trim().toUpperCase();
  return (p === 'BOTH' || p === 'AT+MT' || p === 'AT_MT') ? 'AT+MT' : p;
}

function applyUserPrefs(prefs = {}) {
  const p = (prefs && typeof prefs === 'object') ? prefs : {};
  _prefsHydrating = true;
  try {
    STATE.userPrefs = { ...p };
    const savedMode = p.activeMode || getUserLocal('studio_mode', STATE.activeMode || 'launch');
    if (savedMode) STATE.activeMode = savedMode;

    const savedTheme = p.theme || getUserLocal('studio_theme', 'light');
    if (savedTheme) applyThemeMode(savedTheme);

    const savedMob = p.mobileView !== undefined ? (p.mobileView ? '1' : '0') : getUserLocal('studio_mobile_view', null);
    if (savedMob !== null) applyMobileView(savedMob === '1');

    if (p.queuePanelCollapsed !== undefined) STATE.queuePanelCollapsed = !!p.queuePanelCollapsed;
    else {
      const qc = getUserLocal('queue_panel_collapsed', null);
      if (qc !== null) STATE.queuePanelCollapsed = qc === '1';
    }

    if (p.queueScope === 'mine' || p.queueScope === 'team') setQueueScope(p.queueScope);
    if (p.workDockOpen !== undefined) WORK_DOCK.open = !!p.workDockOpen;
    else WORK_DOCK.open = getUserLocal('workDockOpen', WORK_DOCK.open ? '1' : '0') === '1';
    if (p.workDockPos !== undefined) WORK_DOCK.pos = p.workDockPos;
    else {
      try { const wp = JSON.parse(getUserLocal('workDockPos', 'null') || 'null'); if (wp) WORK_DOCK.pos = wp; } catch { }
    }

    const setElVal = (id, val) => {
      if (val === undefined || val === null || val === '') return;
      const el = document.getElementById(id);
      if (!el) return;
      if (el.tagName === 'SELECT') {
        if (Array.from(el.options).some(o => o.value === String(val))) el.value = String(val);
      } else {
        el.value = String(val);
      }
    };

    if (p.builderProduct === 'AT' || p.builderProduct === 'MT' || p.builderProduct === 'BOTH') {
      const fp = document.getElementById('fProduct');
      if (fp && fp.value !== p.builderProduct) {
        fp.value = p.builderProduct;
        const offers = getOffersForProd(p.builderProduct);
        (STATE.builderAdSets || []).forEach(as => {
          as.product = p.builderProduct;
          if (offers.length && !offers.includes(as.offer)) as.offer = offers[0];
        });
      }
    }
    setElVal('fAccount', p.builderAccount);

    if (p.panelMode && ['campaigns', 'adsets', 'ads', 'accounts', 'logs'].includes(p.panelMode)) {
      STATE.panelMode = p.panelMode;
    }
    setElVal('panelDatePreset', p.panelDatePreset);
    setElVal('panelDateSince', p.panelDateSince);
    setElVal('panelDateUntil', p.panelDateUntil);
    const customWrap = document.getElementById('panelDateCustomWrap');
    if (customWrap) customWrap.classList.toggle('hidden', (document.getElementById('panelDatePreset')?.value || 'today') !== 'custom');
    const pip = document.getElementById('panelIncludePaused');
    if (pip && p.panelIncludePaused !== undefined) pip.checked = !!p.panelIncludePaused;
    if (p.panelAccountFilter && window.AcctMulti) {
      const list = Array.isArray(p.panelAccountFilter) ? p.panelAccountFilter : [p.panelAccountFilter];
      AcctMulti.set('panelAccountFilter', list, true);
    }

    if (p.topAdsSubTab === 'ads' || p.topAdsSubTab === 'adsets') STATE.topAdsSubTab = p.topAdsSubTab;
    if (['adset', 'state', 'global'].includes(p.topAdsLever)) STATE.topAdsLever = p.topAdsLever;
    setElVal('topAdsProductFilter', p.topAdsProductFilter);
    setElVal('topAdsMaxCpt', p.topAdsMaxCpt);
    setElVal('topAdsDateFrom', p.topAdsDateFrom);
    setElVal('topAdsDateTo', p.topAdsDateTo);
    setElVal('topAdsOfferFilter', p.topAdsOfferFilter);
    setElVal('topAdsLangFilter', p.topAdsLangFilter);
    if (p.topAdsAccountFilter && window.AcctMulti) {
      const list = Array.isArray(p.topAdsAccountFilter) ? p.topAdsAccountFilter : [p.topAdsAccountFilter];
      AcctMulti.set('topAdsAccountFilter', list, true);
    }

    setElVal('anaMinDays', p.anaMinDays);
    setElVal('anaTargetCpt', p.anaTargetCpt);
    if (p.anaAccountFilter && window.AcctMulti) {
      const list = Array.isArray(p.anaAccountFilter) ? p.anaAccountFilter : [p.anaAccountFilter];
      AcctMulti.set('anaAccountFilter', list, true);
    }
    if (p.anaStateFilter) STATE.analyzerStateFilter = p.anaStateFilter;

    setElVal('ageDatePreset', p.ageDatePreset);
    const aip = document.getElementById('ageIncludePausedChk');
    if (aip && p.ageIncludePaused !== undefined) aip.checked = !!p.ageIncludePaused;
    setElVal('ageAcctFilter', p.ageAcctFilter);
    setElVal('ageCohortDays', p.ageCohortDays);
    setElVal('ageCohortWindow', p.ageCohortWindow);
    setElVal('ageCohortEntity', p.ageCohortEntity);
    setElVal('ageCohortMetric', p.ageCohortMetric);
  } finally {
    _prefsHydrating = false;
  }
}

document.addEventListener('change', e => {
  if (_prefsHydrating || !STATE.user) return;
  const el = e.target;
  if (!el || !el.id) return;
  const map = {
    fAccount: () => ({ builderAccount: el.value }),
    panelIncludePaused: () => ({ panelIncludePaused: !!el.checked }),
    panelDateSince: () => ({ panelDateSince: el.value }),
    panelDateUntil: () => ({ panelDateUntil: el.value }),
    panelAccountFilter: () => ({ panelAccountFilter: window.AcctMulti ? AcctMulti.list('panelAccountFilter') : el.value }),
    topAdsMaxCpt: () => ({ topAdsMaxCpt: el.value }),
    topAdsDateFrom: () => ({ topAdsDateFrom: el.value }),
    topAdsDateTo: () => ({ topAdsDateTo: el.value }),
    topAdsAccountFilter: () => ({ topAdsAccountFilter: window.AcctMulti ? AcctMulti.list('topAdsAccountFilter') : el.value }),
    topAdsOfferFilter: () => ({ topAdsOfferFilter: el.value }),
    topAdsLangFilter: () => ({ topAdsLangFilter: el.value }),
    topAdsMainStateFilter: () => ({ topAdsMainStateFilter: el.value }),
    anaAccountFilter: () => ({ anaAccountFilter: window.AcctMulti ? AcctMulti.list('anaAccountFilter') : el.value }),
    anaMinDays: () => ({ anaMinDays: el.value }),
    anaTargetCpt: () => ({ anaTargetCpt: el.value }),
    anaStateFilter: () => ({ anaStateFilter: el.value }),
    ageDatePreset: () => ({ ageDatePreset: el.value }),
    ageIncludePausedChk: () => ({ ageIncludePaused: !!el.checked }),
    ageAcctFilter: () => ({ ageAcctFilter: el.value }),
    ageCohortDays: () => ({ ageCohortDays: el.value }),
    ageCohortWindow: () => ({ ageCohortWindow: el.value }),
    ageCohortEntity: () => ({ ageCohortEntity: el.value }),
    ageCohortMetric: () => ({ ageCohortMetric: el.value })
  };
  if (map[el.id]) saveUserPrefs(map[el.id]());
});

function toggleThemeMode() {
  const next = document.documentElement.classList.contains('dark') ? 'light' : 'dark';
  setUserLocal('studio_theme', next);
  applyThemeMode(next);
  saveUserPrefs({ theme: next });
}

function applyMobileView(on) {
  const isMobile = !!on;
  document.body.classList.toggle('mobile-view', isMobile);
  const btn = document.getElementById('btnMobileViewToggle');
  const txt = document.getElementById('mobileViewToggleText');
  if (btn) {
    btn.className = isMobile
      ? 'inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-bold bg-indigo-600 text-white shadow-sm transition'
      : 'inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 transition';
  }
  if (txt) txt.textContent = isMobile ? 'Desktop' : 'Mobile';
}

function toggleMobileView() {
  const next = !document.body.classList.contains('mobile-view');
  setUserLocal('studio_mobile_view', next ? '1' : '0');
  applyMobileView(next);
  saveUserPrefs({ mobileView: next });
}

try {
  applyThemeMode(localStorage.getItem('studio_theme') || 'light');
  const savedMob = localStorage.getItem('studio_mobile_view');
  if (savedMob === '1' || (savedMob === null && window.innerWidth <= 640)) {
    applyMobileView(true);
  }
} catch { }

let loadingTimerInterval = null;

async function withBusyAction(key, title, subtitle, btnId, fn) {
  if (STATE.inFlight.has(key)) return;
  STATE.inFlight.add(key);
  const btn = btnId ? document.getElementById(btnId) : null;
  const origHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<span class="inline-block w-3.5 h-3.5 rounded-full border-2 border-current border-t-transparent animate-spin"></span><span>Working...</span>`;
  }
  showLoadingOverlay(title, subtitle);
  try {
    return await fn();
  } finally {
    STATE.inFlight.delete(key);
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
    hideLoadingOverlay();
    lucide.createIcons();
  }
}

// ── Work-in-progress box (dark, draggable, minimizable). It never pops open by itself:
// it starts as a small pill and opens only when the user clicks it (that choice is remembered).
const WORK_DOCK = { busy: null, live: null, started: 0, open: false, pos: null, wired: false };
try {
  WORK_DOCK.open = localStorage.getItem('workDockOpen') === '1';
  WORK_DOCK.pos = JSON.parse(localStorage.getItem('workDockPos') || 'null');
} catch { }

function placeWorkDock() {
  const el = document.getElementById('workDock');
  if (!el || !WORK_DOCK.pos) return;
  const x = Math.max(4, Math.min(WORK_DOCK.pos.x, window.innerWidth - el.offsetWidth - 4));
  const y = Math.max(4, Math.min(WORK_DOCK.pos.y, window.innerHeight - el.offsetHeight - 4));
  Object.assign(el.style, { left: `${x}px`, top: `${y}px`, right: 'auto', bottom: 'auto' });
}

function setWorkDockOpen(open) {
  WORK_DOCK.open = open;
  setUserLocal('workDockOpen', open ? '1' : '0');
  saveUserPrefs({ workDockOpen: !!open });
  renderWorkDock();
}

function wireWorkDock() {
  const el = document.getElementById('workDock');
  if (!el || WORK_DOCK.wired) return;
  WORK_DOCK.wired = true;
  let drag = null;
  el.addEventListener('pointerdown', e => {
    if (e.button !== 0 || e.target.closest('#workDockMin') || !e.target.closest('#workDockPill, #workDockHead')) return;
    const r = el.getBoundingClientRect();
    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, x0: e.clientX, y0: e.clientY, moved: false, pill: !!e.target.closest('#workDockPill') };
    el.setPointerCapture(e.pointerId);
  });
  el.addEventListener('pointermove', e => {
    if (!drag) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 4) return;
    drag.moved = true;
    WORK_DOCK.pos = { x: e.clientX - drag.dx, y: e.clientY - drag.dy };
    placeWorkDock();
  });
  el.addEventListener('pointerup', () => {
    if (!drag) return;
    const { moved, pill } = drag;
    drag = null;
    if (moved) {
      setUserLocal('workDockPos', JSON.stringify(WORK_DOCK.pos));
      saveUserPrefs({ workDockPos: WORK_DOCK.pos });
    }
    else if (pill) setWorkDockOpen(true);
  });
  el.addEventListener('pointercancel', () => { drag = null; });
  // keyboard open (mouse/touch opening is handled by pointerup above)
  document.getElementById('workDockPill').addEventListener('click', e => { if (e.detail === 0) setWorkDockOpen(true); });
  document.getElementById('workDockMin').addEventListener('click', () => setWorkDockOpen(false));
  window.addEventListener('resize', placeWorkDock);
}

function renderWorkDock() {
  const el = document.getElementById('workDock');
  if (!el) return;
  wireWorkDock();
  const { busy, live } = WORK_DOCK;
  if (!busy && !live) {
    el.classList.add('hidden');
    if (loadingTimerInterval) { clearInterval(loadingTimerInterval); loadingTimerInterval = null; }
    return;
  }
  const title = busy ? busy.title : 'Working…';
  const sub = live ? live.label : busy.sub;
  const pct = live ? Math.min(100, live.pct || 0) : null;
  const tick = () => { document.getElementById('workDockTimer').textContent = `Elapsed: ${Math.floor((Date.now() - WORK_DOCK.started) / 1000)}s`; };
  if (!loadingTimerInterval) {
    WORK_DOCK.started = Date.now();
    loadingTimerInterval = setInterval(tick, 500);
  }
  tick();
  document.getElementById('workDockTitle').textContent = title;
  document.getElementById('workDockSub').textContent = sub || '';
  document.getElementById('workDockPillText').textContent = busy ? title : (sub || title);
  document.getElementById('workDockPillPct').textContent = pct == null ? '' : `${pct}%`;
  document.getElementById('workDockPct').textContent = pct == null ? '' : `${pct}%`;
  document.getElementById('workDockBar').style.width = `${pct == null ? 100 : pct}%`;
  el.classList.remove('hidden');
  document.getElementById('workDockPill').classList.toggle('hidden', WORK_DOCK.open);
  document.getElementById('workDockCard').classList.toggle('hidden', !WORK_DOCK.open);
  placeWorkDock();
}

function showLoadingOverlay(title, subtitle) {
  WORK_DOCK.busy = { title: title || 'Working…', sub: subtitle || 'Please wait — preventing duplicate clicks.' };
  renderWorkDock();
}

function hideLoadingOverlay() {
  WORK_DOCK.busy = null;
  renderWorkDock();
}

function showRateLimitPopup(items, contextType) {
  if (!Array.isArray(items) || !items.length) {
    hideRateLimitPopup();
    return;
  }
  STATE.rateLimitAlertItems = items.map(it => ({
    ...it,
    untilMs: Date.now() + (Number(it.cooldownSecLeft) || 60) * 1000
  }));
  STATE.rateLimitContext = contextType || '';
  renderRateLimitPopup();
  document.getElementById('rateLimitPopup').classList.remove('hidden');
  lucide.createIcons();
}

function hideRateLimitPopup() {
  STATE.rateLimitAlertItems = [];
  const el = document.getElementById('rateLimitPopup');
  if (el) el.classList.add('hidden');
}

function renderRateLimitPopup() {
  const wrap = document.getElementById('rateLimitPopupList');
  if (!wrap || !STATE.rateLimitAlertItems.length) return;
  const unlocked = !!(STATE.user && STATE.user.adminUnlocked);
  wrap.innerHTML = STATE.rateLimitAlertItems.map(it => {
    const secLeft = Math.max(0, Math.ceil((it.untilMs - Date.now()) / 1000));
    const mm = Math.floor(secLeft / 60);
    const ss = String(secLeft % 60).padStart(2, '0');
    const ready = secLeft <= 0;
    return `
      <div class="rounded-xl bg-white border border-amber-300 px-3 py-2 text-xs flex items-center gap-2.5 shadow-sm">
        <div>
          <span class="font-bold text-rose-700">${esc(it.account)}</span>
          <span class="text-slate-600">· ${esc(it.reason || 'API Limit')}</span>
          <div class="text-[11px] font-semibold ${ready ? 'text-emerald-700' : 'text-amber-800'}">
            ${ready ? 'Ready to rerun now' : `Rerun in ${mm}:${ss}`}
          </div>
        </div>
        ${ready
        ? `<button onclick="retryRateLimitedAccount('${esc(it.account)}')" class="px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-semibold hover:bg-emerald-700">Load ${esc(it.account)}</button>`
        : (unlocked ? `<button onclick="resetAndRetryAccount('${esc(it.account)}')" class="px-2.5 py-1 rounded-lg bg-amber-100 text-amber-900 font-semibold hover:bg-amber-200">Reset &amp; Load</button>` : '')}
      </div>`;
  }).join('');
}

async function resetAndRetryAccount(acctName) {
  await resetAcctCooldown(acctName);
  await retryRateLimitedAccount(acctName);
}

async function retryRateLimitedAccount(acctName) {
  if (STATE.rateLimitContext === 'panel') {
    AcctMulti.set('panelAccountFilter', [acctName], true);
    await loadPanelData(true);
  } else if (STATE.rateLimitContext === 'analyzer') {
    AcctMulti.set('anaAccountFilter', [acctName], true);
    await runAnalyzerScan(true);
  } else if (STATE.rateLimitContext === 'pusher') {
    AcctMulti.set('anaAccountFilter', [acctName], true);
    await runPusherScan(true);
  }
}

let sseSource = null;

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function api(url, opts = {}) {
  const maxRetries = (!opts._noRetry && (!opts.method || String(opts.method).toUpperCase() === 'GET' || url.startsWith('/api/'))) ? 2 : 0;
  let lastErr = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
        ...opts
      });
      if ([502, 503, 504].includes(res.status) && attempt < maxRetries) {
        await new Promise(r => setTimeout(r, 700 * (attempt + 1)));
        continue;
      }
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        showLoginScreen(true);
        throw new Error(data.error || 'Please sign in.');
      }
      if (!res.ok) {
        if ([502, 503, 504].includes(res.status)) {
          throw new Error(`Server temporarily busy / restarting (HTTP ${res.status}) — please retry or click Continue.`);
        }
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      return data;
    } catch (err) {
      lastErr = err;
      if (attempt < maxRetries && /Failed to fetch|NetworkError|temporarily busy/i.test(String(err && err.message || ''))) {
        await new Promise(r => setTimeout(r, 700 * (attempt + 1)));
        continue;
      }
      throw err;
    }
  }
  throw lastErr || new Error('Request failed');
}

// ══════════════════════════════════════════════════════════════════════════════
// AUTH & INITIALIZATION
// ══════════════════════════════════════════════════════════════════════════════
let ACTIVE_INVITE_CREDS = null;

window.addEventListener('DOMContentLoaded', async () => {
  lucide.createIcons();
  try {
    const urlParams = new URLSearchParams(window.location.search);
    const inviteToken = urlParams.get('acceptInvite') || '';
    const inviteId = urlParams.get('id') || '';
    if (inviteToken && inviteId) {
      await openAcceptInviteScreen(inviteId, inviteToken);
      return;
    }
    const me = await fetch('/api/auth/me').then(r => r.json());
    if (!me.authenticated) {
      showLoginScreen(me.isDefaultSetup);
      return;
    }
    STATE.user = me.user;
    await initAuthenticatedApp();
  } catch (e) {
    showErrorBanner(e.message);
  }
});

function switchAuthPanel(panel = 'login') {
  const tabs = document.getElementById('authModeTabs');
  const tLogin = document.getElementById('authTabSignIn');
  const tReq = document.getElementById('authTabRequest');
  const pLogin = document.getElementById('loginForm');
  const pReq = document.getElementById('requestAccessPanel');
  const pInv = document.getElementById('acceptInvitePanel');
  if (!pLogin || !pReq || !pInv) return;

  pLogin.classList.toggle('hidden', panel !== 'login');
  pReq.classList.toggle('hidden', panel !== 'request');
  pInv.classList.toggle('hidden', panel !== 'invite');
  if (tabs) tabs.classList.toggle('hidden', panel === 'invite');
  if (tLogin) {
    tLogin.className = panel === 'login'
      ? 'py-2 rounded-lg bg-white text-slate-900 shadow-sm transition'
      : 'py-2 rounded-lg text-slate-600 hover:text-slate-900 transition';
  }
  if (tReq) {
    tReq.className = panel === 'request'
      ? 'py-2 rounded-lg bg-white text-slate-900 shadow-sm transition'
      : 'py-2 rounded-lg text-slate-600 hover:text-slate-900 transition';
  }
}

function showLoginScreen(isDefaultSetup = false, initialPanel = 'login') {
  document.getElementById('appShell').classList.add('hidden');
  document.getElementById('loginScreen').classList.remove('hidden');
  document.getElementById('defaultSetupNotice').classList.toggle('hidden', !isDefaultSetup || initialPanel === 'invite');
  switchAuthPanel(initialPanel);
  lucide.createIcons();
}

async function openAcceptInviteScreen(id, token) {
  showLoginScreen(false, 'invite');
  const errEl = document.getElementById('inviteError');
  const fieldsEl = document.getElementById('invitePasswordFields');
  const submitBtn = document.getElementById('btnCompleteInvite');
  errEl.classList.add('hidden');
  try {
    const res = await fetch(`/api/auth/access/invite-info?id=${encodeURIComponent(id)}&token=${encodeURIComponent(token)}`);
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Invite link is invalid or expired.');
    ACTIVE_INVITE_CREDS = { id, token, email: data.invite.email };
    document.getElementById('inviteLockedEmail').value = data.invite.email || '';
    document.getElementById('inviteDisplayName').textContent = data.invite.displayName || data.invite.email || 'Team Member';
    document.getElementById('inviteRoleBadge').textContent = String(data.invite.role || 'operator').toUpperCase();
    document.getElementById('invitePassword').value = '';
    document.getElementById('invitePasswordConfirm').value = '';
    if (fieldsEl) fieldsEl.classList.remove('hidden');
    if (submitBtn) submitBtn.classList.remove('hidden');
  } catch (err) {
    ACTIVE_INVITE_CREDS = null;
    if (fieldsEl) fieldsEl.classList.add('hidden');
    if (submitBtn) submitBtn.classList.add('hidden');
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
}

function cancelInviteView() {
  ACTIVE_INVITE_CREDS = null;
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete('acceptInvite');
    url.searchParams.delete('id');
    window.history.replaceState({}, '', url.pathname + url.search);
  } catch {}
  showLoginScreen(false, 'login');
}

async function submitAccessRequest(e) {
  e.preventDefault();
  const errEl = document.getElementById('reqAccessError');
  const okEl = document.getElementById('reqAccessSuccess');
  const btn = document.getElementById('btnReqAccessSubmit');
  errEl.classList.add('hidden');
  okEl.classList.add('hidden');
  btn.disabled = true;
  try {
    const res = await fetch('/api/auth/request-access', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        displayName: document.getElementById('reqAccessName').value.trim(),
        email: document.getElementById('reqAccessEmail').value.trim(),
        note: document.getElementById('reqAccessNote').value.trim()
      })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Could not send access request.');
    okEl.innerHTML = data.emailSent
      ? `Request emailed to Primary Admin! Once approved, you'll receive an email to accept access and create your password for <strong>${esc(data.request.email)}</strong>.`
      : `Request saved for <strong>${esc(data.request.email)}</strong>. (${esc(data.emailError || 'Ask Admin to approve in Settings -> Team.')})`;
    okEl.classList.remove('hidden');
    document.getElementById('reqAccessName').value = '';
    document.getElementById('reqAccessEmail').value = '';
    document.getElementById('reqAccessNote').value = '';
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  } finally {
    btn.disabled = false;
  }
}

async function submitCompleteInvite(e) {
  e.preventDefault();
  const errEl = document.getElementById('inviteError');
  const btn = document.getElementById('btnCompleteInvite');
  errEl.classList.add('hidden');
  if (!ACTIVE_INVITE_CREDS) {
    errEl.textContent = 'Invite session missing. Open your invite email link again.';
    errEl.classList.remove('hidden');
    return;
  }
  const pass1 = document.getElementById('invitePassword').value;
  const pass2 = document.getElementById('invitePasswordConfirm').value;
  if (pass1.length < 6) {
    errEl.textContent = 'Password must be at least 6 characters.';
    errEl.classList.remove('hidden');
    return;
  }
  if (pass1 !== pass2) {
    errEl.textContent = 'Passwords do not match.';
    errEl.classList.remove('hidden');
    return;
  }
  btn.disabled = true;
  try {
    const res = await fetch('/api/auth/access/complete-invite', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: ACTIVE_INVITE_CREDS.id,
        token: ACTIVE_INVITE_CREDS.token,
        password: pass1
      })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Could not activate account.');
    ACTIVE_INVITE_CREDS = null;
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('acceptInvite');
      url.searchParams.delete('id');
      window.history.replaceState({}, '', url.pathname + url.search);
    } catch {}
    STATE.user = data.user;
    document.getElementById('loginScreen').classList.add('hidden');
    await initAuthenticatedApp();
    showToast(`Welcome ${data.user.displayName}! Your login is bound to ${data.user.email}.`, 'success');
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  } finally {
    btn.disabled = false;
  }
}

async function submitLogin(e) {
  e.preventDefault();
  const errEl = document.getElementById('loginError');
  errEl.classList.add('hidden');
  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: document.getElementById('loginUsername').value.trim(),
        password: document.getElementById('loginPassword').value
      })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Login failed');
    STATE.user = data.user;
    document.getElementById('loginScreen').classList.add('hidden');
    await initAuthenticatedApp();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
}

async function logoutUser() {
  await fetch('/api/auth/logout', { method: 'POST' });
  if (sseSource) { sseSource.close(); sseSource = null; }
  STATE.user = null;
  STATE._prefsHydratedUser = '';
  STATE.userPrefs = {};
  STATE.topAdsData = null;
  STATE.topAdsSelectedUids.clear();
  STATE.topAdSetsSelectedIds.clear();
  STATE.analyzerRows = [];
  STATE.panelRows = [];
  STATE.panelCache = { campaigns: [], adsets: [], ads: [], accounts: [] };
  STATE.ageBreakdown = null;
  showLoginScreen(false);
}

async function initAuthenticatedApp() {
  document.getElementById('loginScreen').classList.add('hidden');
  document.getElementById('appShell').classList.remove('hidden');
  renderUserAdminBadge();
  connectSSE();
  await bootstrapWorkspace();
  switchMode(STATE.activeMode);
}

function renderUserAdminBadge() {
  const u = STATE.user || {};
  const badge = document.getElementById('btnAdminBadge');
  const txt = document.getElementById('userBadgeText');
  const lockBadge = document.getElementById('rulesAdminLockBadge');
  const unlocked = !!u.adminUnlocked;

  txt.textContent = `${u.displayName || u.username || 'Team'} · ${unlocked ? 'Admin' : 'Operator'}`;
  badge.className = unlocked
    ? 'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-semibold border bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100 transition'
    : 'inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-semibold border bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100 transition';

  if (lockBadge) {
    lockBadge.textContent = unlocked ? 'Unlocked' : 'Locked (View Only)';
    lockBadge.className = unlocked
      ? 'px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-800'
      : 'px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-800';
  }

  document.querySelectorAll('.admin-lockable').forEach(el => {
    el.disabled = !unlocked;
    el.classList.toggle('opacity-50', !unlocked);
    el.classList.toggle('cursor-not-allowed', !unlocked);
  });
}

async function handleAdminLockClick() {
  if (!STATE.user) return;
  if (STATE.user.adminUnlocked && STATE.user.role !== 'admin') {
    await api('/api/auth/unlock-admin', { method: 'POST', body: JSON.stringify({ lock: true }) });
    STATE.user.adminUnlocked = false;
    renderUserAdminBadge();
    return;
  }
  if (STATE.user.adminUnlocked) return;
  document.getElementById('adminPinInput').value = '';
  document.getElementById('modalAdminPin').classList.remove('hidden');
}

async function submitAdminPin() {
  try {
    const pin = document.getElementById('adminPinInput').value;
    const res = await api('/api/auth/unlock-admin', { method: 'POST', body: JSON.stringify({ pin }) });
    STATE.user.adminUnlocked = !!res.adminUnlocked;
    closeModal('modalAdminPin');
    renderUserAdminBadge();
    appendLog('Admin controls unlocked.', 'success');
  } catch (e) {
    showErrorBanner(e.message);
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// SSE LIVE SYNC (API METERS, VISIBLE TEAM LOCKS, PROGRESS & LOGS)
// ══════════════════════════════════════════════════════════════════════════════
function connectSSE() {
  if (sseSource) sseSource.close();
  const es = new EventSource('/api/events');
  es.addEventListener('activity_log', () => { if (typeof window.onActivityLogEvent === 'function') window.onActivityLogEvent(); });
  ['pin_log', 'pin_finder_done', 'pin_launch_done', 'pin_rules_done'].forEach(t => es.addEventListener(t, e => {
    if (typeof window.onPinEvent === 'function') { try { window.onPinEvent(t, JSON.parse(e.data || '{}')); } catch { } }
  }));
  sseSource = es;

  es.addEventListener('team_status', e => {
    STATE.teamStatus = JSON.parse(e.data || '{}');
    debounceUi('meterStrip', renderAccountMeterStrip, 250);
  });

  es.addEventListener('daily_counters', e => {
    const d = JSON.parse(e.data || '{}');
    if (d && d.ok) {
      STATE.dailyCountersToday = d;
      const selDate = document.getElementById('dailyCounterDateInput')?.value || d.today;
      if (!STATE.dailyCounters || selDate === d.today) {
        const acct = document.getElementById('dailyCounterAcctSelect')?.value || 'ALL';
        if (acct === 'ALL') {
          STATE.dailyCounters = d;
        } else {
          const b = (d.byAccount && d.byAccount[acct]) || {};
          STATE.dailyCounters = {
            ...d,
            account: acct,
            totals: {
              campsLaunched: b.campsLaunched || 0,
              adsetsLaunched: b.adsetsLaunched || 0,
              adsLaunched: b.adsLaunched || 0,
              campsPaused: b.campsPaused || 0,
              adsetsPaused: b.adsetsPaused || 0,
              adsPaused: b.adsPaused || 0
            }
          };
        }
        renderDailyCounterStrip();
      }
      renderAccountMeterStrip();
    }
  });

  es.addEventListener('queue_changed', e => {
    const d = JSON.parse(e.data || '{}');
    if (applyQueueDeltaToState(d)) scheduleRenderQueue();
  });

  function applyQueueDeltaToState(d) {
    if (!d || typeof d !== 'object') return false;
    if (Array.isArray(d.stagedQueue)) {
      STATE.queue = d.stagedQueue;
      return true;
    }
    STATE.queue = Array.isArray(STATE.queue) ? STATE.queue : [];
    if (d.op === 'upsert' && d.item && d.item.uid) {
      const idx = STATE.queue.findIndex(q => q.uid === d.item.uid);
      if (idx >= 0) STATE.queue[idx] = { ...STATE.queue[idx], ...d.item };
      else STATE.queue.unshift(d.item);
      return true;
    }
    if (d.op === 'upsert_many' && Array.isArray(d.items)) {
      for (let i = d.items.length - 1; i >= 0; i--) {
        const it = d.items[i];
        if (!it || !it.uid) continue;
        const idx = STATE.queue.findIndex(q => q.uid === it.uid);
        if (idx >= 0) STATE.queue[idx] = { ...STATE.queue[idx], ...it };
        else STATE.queue.unshift(it);
      }
      return true;
    }
    if (d.op === 'select_many' && Array.isArray(d.uids)) {
      const set = new Set(d.uids.map(String));
      const flag = !!d.selected;
      STATE.queue.forEach(q => { if (q && set.has(String(q.uid))) q.selected = flag; });
      return true;
    }
    if (d.op === 'delete' && d.uid) {
      STATE.queue = STATE.queue.filter(q => q.uid !== d.uid);
      return true;
    }
    return false;
  }
  window.applyQueueDeltaToState = applyQueueDeltaToState;

  let queueRenderTimer = null;
  const scheduleRenderQueue = () => {
    if (queueRenderTimer) return;
    queueRenderTimer = setTimeout(() => {
      queueRenderTimer = null;
      renderQueue();
    }, 120);
  };

  es.addEventListener('item_update', e => {
    const patch = JSON.parse(e.data || '{}');
    const idx = STATE.queue.findIndex(q => q.uid === patch.uid);
    if (idx >= 0) {
      STATE.queue[idx] = { ...STATE.queue[idx], ...patch };
      scheduleRenderQueue();
    }
  });

  es.addEventListener('progress', e => {
    const d = JSON.parse(e.data || '{}');
    showLiveBanner(d.pct, d.label);
  });

  es.addEventListener('log', e => {
    const d = JSON.parse(e.data || '{}');
    appendLog(d.msg, d.type);
  });

  es.addEventListener('launch_done', async e => {
    const d = JSON.parse(e.data || '{}');
    if (!d.ok && d.error) showErrorBanner(d.error);
    await refreshBootstrapQuiet();
    setTimeout(hideLiveBanner, 2500);
  });

  es.addEventListener('sheet_sync_done', async e => {
    const d = JSON.parse(e.data || '{}');
    if (!d.ok && d.error) showErrorBanner(d.error);
    else if (d.ok) {
      const msg = `Sheet Sync done (${d.campaignsChecked || 0} camp): +${d.campaignsCreated || 0} new camp, +${d.adsetsCreated || 0} missing ad set(s), +${d.adsPushed || 0} ads pushed, ${d.adsPaused || 0} extra ads paused (${(d.emptyDriveSkipped || []).length} Drive-empty skipped).`;
      showToast(msg, (d.errors && d.errors.length) ? 'warn' : 'success');
    }
    await refreshBootstrapQuiet();
    setTimeout(hideLiveBanner, 2500);
  });

  es.addEventListener('analyzer_progress', e => {
    const d = JSON.parse(e.data || '{}');
    if (STATE.activeAnalyzerJobId && d.jobId && d.jobId !== STATE.activeAnalyzerJobId) return;
    if (d.lanes) renderAnalyzerParallelLanes(d.lanes, d.done, d.total);
    if (d.msg) {
      const pct = (d.total > 0) ? Math.max(12, Math.min(95, Math.round((d.done / d.total) * 100))) : 55;
      showLiveBanner(pct, d.msg);
      renderApplyBannerProgress('anaApplyStatusBanner', d.msg);
    }
  });

  es.addEventListener('analyzer_done', e => {
    const d = JSON.parse(e.data || '{}');
    STATE.activeAnalyzerJobId = null;
    hideAnalyzerParallelLanes();
    if (!d.ok && d.error) showErrorBanner(d.error);
    const list = Array.isArray(d.results) ? d.results : [];
    list.forEach(r => {
      const row = STATE.analyzerRows.find(x => x.uid === r.uid);
      if (row) {
        row.resultMsg = (r.ok ? '✅ ' : '❌ ') + r.message;
        if (r.ok) row.action = 'Keep';
      }
    });
    if (list.length) renderAnalyzerTable();
    renderApplyBannerResult('anaApplyStatusBanner', 'Analyzer Apply', d, "setAnalyzerTab('logs')");
    const okCount = list.filter(r => r.ok).length;
    const failCount = list.length - okCount;
    if (!d.ok && d.error) {
      showToast(`Analyzer apply failed: ${d.error}`, 'error');
    } else if (list.length) {
      showToast(
        failCount ? `Analyzer: ${okCount}/${list.length} succeeded, ${failCount} failed` : `✅ Analyzer applied ${okCount}/${list.length} cleanly!`,
        failCount ? 'error' : 'success'
      );
    }
    setTimeout(hideLiveBanner, 1200);
    loadRulesState();
    loadAnalyzerCheckpoint().catch(() => { });
    loadTopAdsCheckpoints().catch(() => { });
    refreshTeamStatusQuiet();
  });

  es.addEventListener('pusher_progress', e => {
    const d = JSON.parse(e.data || '{}');
    if (STATE.activePusherJobId && d.jobId && d.jobId !== STATE.activePusherJobId) return;
    if (d.msg) {
      showLiveBanner(55, d.msg);
      renderApplyBannerProgress('pusherApplyStatusBanner', d.msg);
    }
  });

  es.addEventListener('pusher_done', e => {
    const d = JSON.parse(e.data || '{}');
    STATE.activePusherJobId = null;
    if (!d.ok && d.error) showErrorBanner(d.error);
    const list = Array.isArray(d.results) ? d.results : [];
    list.forEach(r => {
      const row = STATE.pusherRows.find(x => x.uid === r.uid);
      if (row) row.resultMsg = (r.ok ? '✅ ' : '❌ ') + r.message;
    });
    if (list.length) renderPusherTable();
    renderApplyBannerResult('pusherApplyStatusBanner', d.auto ? 'Auto Ad Pusher' : 'Ad Pusher Top-Up', d, "setAnalyzerTab('logs', 'pusher_manual')");
    const okCount = list.filter(r => r.ok).length;
    const failCount = list.length - okCount;
    if (!d.ok && d.error) {
      showToast(`Ad Pusher failed: ${d.error}`, 'error');
    } else if (d.summary) {
      showToast(d.summary, 'success');
    } else if (list.length) {
      showToast(
        failCount ? `Ad Pusher: ${okCount}/${list.length} pushed, ${failCount} failed` : `✅ Pushed ${okCount}/${list.length} ad set(s)!`,
        failCount ? 'error' : 'success'
      );
    }
    setTimeout(hideLiveBanner, 1200);
    loadRulesState();
    loadAnalyzerCheckpoint().catch(() => { });
    loadTopAdsCheckpoints().catch(() => { });
    refreshTeamStatusQuiet();
  });

  es.addEventListener('adset_launch_progress', e => {
    const d = JSON.parse(e.data || '{}');
    if (STATE.activeAslJobId && d.jobId && d.jobId !== STATE.activeAslJobId) return;
    if (d.msg) {
      showLiveBanner(55, d.msg);
      renderApplyBannerProgress('aslStatusBanner', d.msg);
    }
  });

  es.addEventListener('adset_launch_done', e => {
    const d = JSON.parse(e.data || '{}');
    STATE.activeAslJobId = null;
    if (!d.ok && d.error) showErrorBanner(d.error);
    const list = Array.isArray(d.results) ? d.results : [];
    list.forEach(r => {
      const row = (STATE.aslCampaigns || []).find(x => x.campaignId === r.campaignId);
      if (row) row.resultMsg = (r.ok ? '✅ ' : '❌ ') + r.message;
    });
    if (list.length) renderAslCampaignsTable();
    renderApplyBannerResult('aslStatusBanner', 'Ad Set Launch', d.results ? { ...d, results: d.results.map(x => ({ ...x, adsetName: x.campaignName })) } : d);
    const okCount = list.filter(r => r.ok).length;
    if (!d.ok && d.error) showToast(`Ad Set Launch failed: ${d.error}`, 'error');
    else if (list.length) showToast(`Ad Set Launch: ${okCount}/${list.length} campaign(s) updated`, okCount === list.length ? 'success' : 'error');
    setTimeout(hideLiveBanner, 1200);
    refreshTeamStatusQuiet();
  });

  es.addEventListener('queue_status', e => {
    const d = JSON.parse(e.data || '{}');
    if (!d.jobId) return;
    STATE.queues = STATE.queues || {};
    STATE.queues[d.jobId] = { ...d, seenAt: Date.now() };
    if (d.finished) setTimeout(() => { if (STATE.queues[d.jobId] && STATE.queues[d.jobId].finished) { delete STATE.queues[d.jobId]; debounceUi('queuePanel', () => { renderQueuePanel(); updateQueueBadge(); }, 250); } }, 30000);
    debounceUi('queuePanel', () => {
      renderQueuePanel();
      updateQueueBadge();
      if (!document.getElementById('modalQueueList')?.classList.contains('hidden')) {
        renderQueueListModalBody();
      }
    }, 250);
  });

  es.addEventListener('top_ads_cache_updated', async () => {
    // Do not overwrite another user's personal Top Ads scan when morning auto-scan or another user updates cache
    if (STATE.topAdsData && STATE.topAdsData.isPersonalCache) return;
    try {
      const d = await api('/api/top-ads/cache');
      if (d && d.scannedAt) {
        STATE.topAdsData = d;
        populateTopAdsFilters();
        renderTopAdsCurrentLever();
      }
    } catch { }
  });

  es.addEventListener('zero_spend_progress', e => {
    const d = JSON.parse(e.data || '{}');
    if (STATE.activeNoSpendJobId && d.jobId && d.jobId !== STATE.activeNoSpendJobId) return;
    if (d.msg) {
      showLiveBanner(55, d.msg);
      renderApplyBannerProgress('noSpendApplyStatusBanner', d.msg);
    }
  });

  es.addEventListener('zero_spend_done', e => {
    const d = JSON.parse(e.data || '{}');
    STATE.activeNoSpendJobId = null;
    if (!d.ok && d.error) showErrorBanner(d.error);
    const list = Array.isArray(d.results) ? d.results : [];
    list.forEach(r => {
      const row = (STATE.noSpendRows || []).find(x => x.uid === r.uid);
      if (row) {
        row.resultMsg = (r.ok ? '✅ ' : '❌ ') + r.message;
        if (r.ok) STATE.noSpendSelectedUids.delete(row.uid);
      }
    });
    if (list.length) renderNoSpendTable();
    renderApplyBannerResult('noSpendApplyStatusBanner', 'Non-Spending Ads Action', d, "setAnalyzerTab('logs', 'analyzer')");
    const okCount = list.filter(r => r.ok).length;
    const failCount = list.length - okCount;
    if (!d.ok && d.error) {
      showToast(`Non-Spending Ads failed: ${d.error}`, 'error');
    } else if (list.length) {
      showToast(failCount ? `Non-Spending Ads: ${okCount}/${list.length} ok, ${failCount} failed` : `✅ Non-Spending Ads: ${okCount}/${list.length} done!`, failCount ? 'error' : 'success');
    }
    setTimeout(hideLiveBanner, 1200);
    loadRulesState();
    refreshTeamStatusQuiet();
  });

  es.addEventListener('top_ads_progress', e => {
    const d = JSON.parse(e.data || '{}');
    if (d.owner && STATE.user && d.owner !== STATE.user.username && (!STATE.activeTopAdsJobId || d.jobId !== STATE.activeTopAdsJobId)) return;
    if (STATE.activeTopAdsJobId && d.jobId && d.jobId !== STATE.activeTopAdsJobId) return;
    if (d.msg) {
      showLiveBanner(55, d.msg);
      renderApplyBannerProgress('topAdsStatusBanner', d.msg);
    }
  });

  es.addEventListener('top_ads_done', e => {
    const d = JSON.parse(e.data || '{}');
    if (d.owner && STATE.user && d.owner !== STATE.user.username && (!STATE.activeTopAdsJobId || d.jobId !== STATE.activeTopAdsJobId)) return;
    STATE.activeTopAdsJobId = null;
    if (!d.ok && d.error) showErrorBanner(d.error);
    renderApplyBannerResult('topAdsStatusBanner', 'Top Ads Launch', d.results ? { ...d, results: d.results.map(x => ({ ...x, adsetName: x.targetName })) } : d);
    const list = Array.isArray(d.results) ? d.results : [];
    const okCount = list.filter(r => r.ok).length;
    if (!d.ok && d.error) showToast(`Top Ads Launch failed: ${d.error}`, 'error');
    else if (list.length) showToast(`Top Ads: ${okCount}/${list.length} target(s) completed`, okCount === list.length ? 'success' : 'error');
    setTimeout(hideLiveBanner, 1200);
    loadTopAdsCheckpoints().catch(() => { });
    refreshTeamStatusQuiet();
  });

  es.addEventListener('panel_dup_progress', e => {
    const d = JSON.parse(e.data || '{}');
    if (STATE.activePanelDupJobId && d.jobId && d.jobId !== STATE.activePanelDupJobId) return;
    if (d.msg) {
      showLiveBanner(55, d.msg);
      renderApplyBannerProgress('panelDupStatusBanner', d.msg);
    }
  });

  es.addEventListener('panel_dup_done', e => {
    const d = JSON.parse(e.data || '{}');
    STATE.activePanelDupJobId = null;
    if (!d.ok && d.error) showErrorBanner(d.error);
    const list = Array.isArray(d.results) ? d.results : [];
    if (list.length) {
      const bySrc = new Map();
      list.forEach(r => {
        if (!bySrc.has(r.sourceId)) bySrc.set(r.sourceId, { ok: [], fail: [] });
        const bucket = bySrc.get(r.sourceId);
        if (r.ok) bucket.ok.push(r.targetAccount);
        else bucket.fail.push(r.targetAccount);
      });
      bySrc.forEach((b, srcId) => {
        const row = (STATE.panelRows || []).find(x => x.id === srcId);
        if (row) {
          const parts = [];
          if (b.ok.length) parts.push(`✅ Copied -> ${b.ok.join(', ')}`);
          if (b.fail.length) parts.push(`❌ Failed -> ${b.fail.join(', ')}`);
          row.resultMsg = parts.join(' · ');
        }
      });
      renderPanelTable();
    }
    renderApplyBannerResult('panelDupStatusBanner', 'Campaign Duplicate', d);
    const okCount = list.filter(r => r.ok).length;
    if (!d.ok && d.error) showToast(`Duplicate failed: ${d.error}`, 'error');
    else if (list.length) showToast(`Duplicated ${okCount}/${list.length} campaign copy(ies)!`, okCount === list.length ? 'success' : 'info');
    setTimeout(hideLiveBanner, 1200);
    if (STATE.panelMode === 'logs') loadPanelEditLogs(false);
    refreshTeamStatusQuiet();
  });

  es.addEventListener('automation_log_updated', () => {
    if (STATE.activeMode === 'rules' || STATE.activeMode === 'analyzer') {
      debounceUi('rulesStateLoad', loadRulesState, 1500);
    } else {
      STATE._rulesDirty = true;
    }
  });

  es.addEventListener('rules_progress', e => {
    const d = JSON.parse(e.data || '{}');
    showLiveBanner(d.pct, d.label);
  });

  es.addEventListener('rules_log', e => {
    const d = JSON.parse(e.data || '{}');
    appendLog(`[Rules] ${d.msg}`, d.type);
  });

  es.addEventListener('rules_done', async e => {
    const d = JSON.parse(e.data || '{}');
    if (!d.ok && d.error) showErrorBanner(d.error);
    await loadRulesState();
    setTimeout(hideLiveBanner, 2000);
  });
}

// Cooldown countdown ticker for top meter strip & popup alert
setInterval(() => {
  const accts = (STATE.teamStatus && STATE.teamStatus.accounts) || {};
  let hasCooldown = false;
  for (const a of Object.values(accts)) {
    if (a.inCooldown && a.cooldownSecLeft > 0) {
      a.cooldownSecLeft = Math.max(0, a.cooldownSecLeft - 1);
      hasCooldown = true;
    }
  }
  if (hasCooldown) renderAccountMeterStrip();
  if (STATE.rateLimitAlertItems.length) renderRateLimitPopup();
}, 1000);

function renderAccountMeterStrip() {
  const wrap = document.getElementById('accountMeterStrip');
  if (!wrap) return;
  const acctsMap = (STATE.teamStatus && STATE.teamStatus.accounts) || {};
  const names = STATE.accounts.length ? STATE.accounts.map(a => a.name) : Object.keys(acctsMap);
  const unlocked = !!(STATE.user && STATE.user.adminUnlocked);

  wrap.innerHTML = names.map(name => {
    const st = acctsMap[name] || { calls1h: 0, hourlyCallCap: 250, effectivePct: 0, status: 'healthy', lock: null };
    const lk = st.lock;
    let ring = 'border-slate-200 bg-slate-50 text-slate-700';
    let barColor = 'bg-emerald-500';
    let statusTxt = 'Ready';

    if (st.inCooldown || st.status === 'cooldown') {
      ring = 'border-rose-300 bg-rose-50 text-rose-800';
      barColor = 'bg-rose-500';
      const mins = Math.floor((st.cooldownSecLeft || 0) / 60);
      const secs = String((st.cooldownSecLeft || 0) % 60).padStart(2, '0');
      statusTxt = st.waitingReset
        ? `⏳ ${st.effectivePct}% → ≤${st.resumeAtPct || 50}% (${mins}:${secs})`
        : `⛔ ${mins}:${secs}`;
    } else if (lk) {
      ring = 'border-blue-300 bg-blue-50 text-blue-900';
      barColor = st.effectivePct >= 70 ? 'bg-amber-500' : 'bg-[#1877F2]';
      statusTxt = `🔒 ${lk.holder}: ${lk.task}`;
    } else if (st.status === 'warning') {
      ring = 'border-amber-300 bg-amber-50 text-amber-900';
      barColor = 'bg-amber-500';
      statusTxt = 'Slowing';
    }

    const adminAction = (unlocked && lk)
      ? `<button onclick="forceUnlockAccount('${esc(name)}')" title="Admin Force Unlock" class="ml-1 text-[10px] underline font-bold text-rose-700">Unlock</button>`
      : (unlocked && st.inCooldown)
        ? `<button onclick="resetAcctCooldown('${esc(name)}')" title="Reset API Cooldown" class="ml-1 text-[10px] underline font-bold text-rose-700">Reset</button>`
        : '';

    const todayTxt = st.callsToday != null ? ` · Today ${st.callsToday}` : '';
    const metaNote = st.metaPct ? `Meta API header: ${st.metaPct}%` : 'Idle / Low';
    const dcMap = (STATE.dailyCountersToday && STATE.dailyCountersToday.byAccount) || (STATE.dailyCounters && STATE.dailyCounters.byAccount) || {};
    const dc = dcMap[name] || {};
    const dcLaunchParts = [dc.campsLaunched ? `${dc.campsLaunched}C` : '', dc.adsetsLaunched ? `${dc.adsetsLaunched}AS` : '', dc.adsLaunched ? `${dc.adsLaunched}Ad` : ''].filter(Boolean);
    const dcPauseParts = [dc.campsPaused ? `${dc.campsPaused}C` : '', dc.adsetsPaused ? `${dc.adsetsPaused}AS` : '', dc.adsPaused ? `${dc.adsPaused}Ad` : ''].filter(Boolean);
    const dcLine = (dcLaunchParts.length || dcPauseParts.length)
      ? `<div class="flex items-center justify-between text-[9px] font-semibold border-t border-black/5 pt-0.5"><span class="text-emerald-700">${dcLaunchParts.length ? `▲ ${dcLaunchParts.join('/')}` : ''}</span><span class="text-rose-700">${dcPauseParts.length ? `⏸ ${dcPauseParts.join('/')}` : ''}</span></div>`
      : '';
    const metaLbl = (STATE.accountMap && STATE.accountMap[name] && STATE.accountMap[name].metaName) || '';
    const titleLbl = metaLbl ? `${name} (${metaLbl})` : name;
    return `
      <div class="shrink-0 rounded-xl border ${ring} px-2.5 py-1.5 min-w-[158px] space-y-1" title="${esc(titleLbl)}">
        <div class="flex items-center justify-between gap-1.5 text-[11px]">
          <span class="font-bold truncate max-w-[115px]">${esc(name)}${metaLbl && metaLbl !== name ? ` <span class="font-normal text-[10px] opacity-65">· ${esc(metaLbl)}</span>` : ''}</span>
          <span class="font-semibold shrink-0" title="${esc(metaNote)} | 1h ${st.calls1h}/${st.hourlyCallCap}${todayTxt}">${st.effectivePct}% <span class="opacity-70">(${st.calls1h}/${st.hourlyCallCap}${todayTxt})</span></span>
        </div>
        <div class="w-full h-1 rounded-full bg-white/80 overflow-hidden border border-black/5">
          <div class="h-full ${barColor} transition-all" style="width:${Math.min(100, st.effectivePct)}%"></div>
        </div>
        <div class="flex items-center justify-between text-[10px] font-medium truncate">
          <span class="truncate" title="${esc(lk ? lk.detail : st.lastReason || 'Ready')}">${esc(statusTxt)}</span>
          ${adminAction}
        </div>
        ${dcLine}
      </div>`;
  }).join('');
}

function renderDailyCounterStrip() {
  const d = STATE.dailyCounters;
  if (!d) return;
  const dateInput = document.getElementById('dailyCounterDateInput');
  const acctSel = document.getElementById('dailyCounterAcctSelect');
  const badgesEl = document.getElementById('dailyCounterBadges');
  const btnToday = document.getElementById('btnDailyToday');
  const btnYest = document.getElementById('btnDailyYesterday');

  if (dateInput && d.date) {
    dateInput.value = d.date;
    if (d.today) dateInput.max = d.today;
  }
  if (acctSel) {
    const names = STATE.accounts.length ? STATE.accounts.map(a => a.name) : Object.keys(d.byAccount || {});
    const opts = ['<option value="ALL">All Accounts</option>', ...names.map(n => `<option value="${esc(n)}">${esc(n)}</option>`)].join('');
    if (acctSel.innerHTML !== opts) acctSel.innerHTML = opts;
    if (window.AcctMulti) {
      AcctMulti.enhance('dailyCounterAcctSelect', { onChange: () => fetchDailyCounters({}) });
      AcctMulti.refresh('dailyCounterAcctSelect');
    }
  }
  const activeCls = 'bg-[#1877F2] text-white shadow-sm';
  const idleCls = 'text-slate-600 hover:bg-white';
  if (btnToday) btnToday.className = `px-2 py-0.5 rounded-md font-semibold transition ${d.date === d.today ? activeCls : idleCls}`;
  if (btnYest) btnYest.className = `px-2 py-0.5 rounded-md font-semibold transition ${d.date === d.yesterday ? activeCls : idleCls}`;

  const t = d.totals || {};
  const scopeLabel = (d.account && d.account !== 'ALL') ? `${d.account} · ` : '';
  if (badgesEl) {
    badgesEl.innerHTML = `
      <span class="px-2 py-0.5 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 font-bold" title="${esc(scopeLabel)}Campaigns Launched on ${esc(d.date)}">🚀 Camps +${t.campsLaunched || 0}</span>
      <span class="px-2 py-0.5 rounded-lg bg-blue-50 text-blue-800 border border-blue-200 font-bold" title="${esc(scopeLabel)}Ad Sets Launched on ${esc(d.date)}">📦 Ad Sets +${t.adsetsLaunched || 0}</span>
      <span class="px-2 py-0.5 rounded-lg bg-indigo-50 text-indigo-800 border border-indigo-200 font-bold" title="${esc(scopeLabel)}Ads Launched on ${esc(d.date)}">🎯 Ads +${t.adsLaunched || 0}</span>
      <span class="px-2 py-0.5 rounded-lg bg-rose-50 text-rose-800 border border-rose-200 font-bold" title="${esc(scopeLabel)}Campaigns Paused/Stopped on ${esc(d.date)}">⏸ Camps ${t.campsPaused || 0}</span>
      <span class="px-2 py-0.5 rounded-lg bg-amber-50 text-amber-800 border border-amber-200 font-bold" title="${esc(scopeLabel)}Ad Sets Paused/Stopped on ${esc(d.date)}">⏸ Ad Sets ${t.adsetsPaused || 0}</span>
      <span class="px-2 py-0.5 rounded-lg bg-orange-50 text-orange-800 border border-orange-200 font-bold" title="${esc(scopeLabel)}Ads Paused/Stopped on ${esc(d.date)}">⏸ Ads ${t.adsPaused || 0}</span>
    `;
  }

  const pop = document.getElementById('dailyCounterPopover');
  if (pop && !pop.classList.contains('hidden')) {
    renderDailyCounterPopoverBody(d);
  }
  if (STATE.activeMode === 'counters') {
    renderCountersPanelSection();
  }
}

function initCountersPanelView() {
  renderDailyCounterStrip();
  renderCountersPanelSection();
  if (!STATE.activeDelivery && !STATE.activeDeliveryLoading) {
    fetchActiveDeliveryCounts(false);
  } else {
    renderActiveDeliverySection();
  }
  if (!STATE.ageBreakdown && !STATE.ageLoading) {
    scanAgeBreakdown(false);
  } else {
    renderAgeBreakdownView();
  }
}

async function fetchActiveDeliveryCounts(refresh = false) {
  STATE.activeDeliveryLoading = true;
  const btn = document.getElementById('btnRefreshActiveDelivery');
  if (btn) { btn.disabled = true; btn.textContent = 'Loading...'; }
  try {
    const res = await api(`/api/counters/active-totals?accounts=ALL&refresh=${refresh ? '1' : '0'}`);
    if (res && res.ok) {
      STATE.activeDelivery = res;
      renderActiveDeliverySection();
      if ((res.errors || []).length) showToast(`Active counts loaded with note: ${res.errors[0]}`, 'warn');
    }
  } catch (e) {
    showErrorBanner(e.message);
  } finally {
    STATE.activeDeliveryLoading = false;
    if (btn) { btn.disabled = false; btn.textContent = '↻ Refresh Active Counts'; }
  }
}

function renderActiveDeliverySection() {
  const data = STATE.activeDelivery;
  const kpiEl = document.getElementById('activeDeliveryKpis');
  const tblEl = document.getElementById('activeDeliveryTableWrap');
  const tsEl = document.getElementById('activeDeliveryUpdatedAt');
  if (!tblEl) return;
  if (!data || !data.byAccount) {
    tblEl.innerHTML = '<div class="p-4 text-center text-xs text-slate-400">Click <strong>↻ Refresh Active Counts</strong> to load live delivery-ACTIVE counts across all 8 accounts.</div>';
    return;
  }
  if (tsEl && data.fetchedAt) {
    tsEl.textContent = `Updated ${new Date(data.fetchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
  }
  const selAccts = getSelectedAgeAccounts(data);
  const shownNames = (data.accounts || Object.keys(data.byAccount || {})).filter(n => selAccts.isAll || selAccts.list.includes(n));
  const scopeTot = shownNames.reduce((acc, n) => {
    const v = data.byAccount[n] || {};
    acc.campaigns += Number(v.campaigns || 0);
    acc.adsets += Number(v.adsets || 0);
    acc.ads += Number(v.ads || 0);
    return acc;
  }, { campaigns: 0, adsets: 0, ads: 0 });
  if (kpiEl) {
    kpiEl.innerHTML = `
      <div class="rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-950 p-3">
        <div class="text-[10px] font-semibold opacity-80">Total Active Campaigns (${esc(selAccts.label)})</div>
        <div class="text-xl font-extrabold mt-0.5">${scopeTot.campaigns.toLocaleString('en-IN')}</div>
      </div>
      <div class="rounded-xl border border-blue-200 bg-blue-50 text-blue-950 p-3">
        <div class="text-[10px] font-semibold opacity-80">Total Active Ad Sets (${esc(selAccts.label)})</div>
        <div class="text-xl font-extrabold mt-0.5">${scopeTot.adsets.toLocaleString('en-IN')}</div>
      </div>
      <div class="rounded-xl border border-indigo-200 bg-indigo-50 text-indigo-950 p-3">
        <div class="text-[10px] font-semibold opacity-80">Total Active Ads (${esc(selAccts.label)})</div>
        <div class="text-xl font-extrabold mt-0.5">${scopeTot.ads.toLocaleString('en-IN')}</div>
      </div>`;
  }
  tblEl.innerHTML = `
    <table class="w-full text-left text-xs">
      <thead class="bg-slate-50 text-slate-600 border-b border-slate-200">
        <tr>
          <th class="p-2.5 font-bold">Account</th>
          <th class="p-2.5 font-bold text-emerald-700 text-right">Active Campaigns</th>
          <th class="p-2.5 font-bold text-blue-700 text-right">Active Ad Sets</th>
          <th class="p-2.5 font-bold text-indigo-700 text-right">Active Ads</th>
          <th class="p-2.5 font-bold text-slate-500 text-right">Status</th>
        </tr>
      </thead>
      <tbody class="divide-y divide-slate-100">
        ${shownNames.map(name => {
    const v = data.byAccount[name] || { campaigns: 0, adsets: 0, ads: 0, error: '' };
    return `
            <tr class="hover:bg-slate-50">
              <td class="p-2.5 font-bold text-slate-900">${esc(name)}</td>
              <td class="p-2.5 text-right font-extrabold text-emerald-700">${Number(v.campaigns || 0).toLocaleString('en-IN')}</td>
              <td class="p-2.5 text-right font-extrabold text-blue-700">${Number(v.adsets || 0).toLocaleString('en-IN')}</td>
              <td class="p-2.5 text-right font-extrabold text-indigo-700">${Number(v.ads || 0).toLocaleString('en-IN')}</td>
              <td class="p-2.5 text-right text-[11px] ${v.error ? 'text-rose-600 font-semibold' : 'text-emerald-700 font-semibold'}">${v.error ? esc(v.error) : 'Delivery: ACTIVE'}</td>
            </tr>`;
  }).join('')}
      </tbody>
      <tfoot class="bg-slate-100/80 border-t border-slate-200 font-extrabold">
        <tr>
          <td class="p-2.5 text-slate-900">TOTAL (${shownNames.length} accounts)</td>
          <td class="p-2.5 text-right text-emerald-900">${scopeTot.campaigns.toLocaleString('en-IN')}</td>
          <td class="p-2.5 text-right text-blue-900">${scopeTot.adsets.toLocaleString('en-IN')}</td>
          <td class="p-2.5 text-right text-indigo-900">${scopeTot.ads.toLocaleString('en-IN')}</td>
          <td class="p-2.5 text-right text-[10px] text-slate-500">effective_status = ACTIVE</td>
        </tr>
      </tfoot>
    </table>`;
}

function renderCountersPanelSection() {
  const d = STATE.dailyCounters;
  if (!d) return;
  const pDate = document.getElementById('panelCounterDateInput');
  const pAcct = document.getElementById('panelCounterAcctSelect');
  const dLbl = document.getElementById('panelCounterDateLabel');
  const sLbl = document.getElementById('panelCounterScopeLabel');
  const cardsEl = document.getElementById('panelCounterCards');
  const acctEl = document.getElementById('panelCounterAcctTable');
  const d7El = document.getElementById('panelCounter7dTable');

  if (pDate && d.date) {
    pDate.value = d.date;
    if (d.today) pDate.max = d.today;
  }
  if (pAcct) {
    const names = STATE.accounts.length ? STATE.accounts.map(a => a.name) : Object.keys(d.byAccount || {});
    const opts = ['<option value="ALL">All Accounts</option>', ...names.map(n => `<option value="${esc(n)}">${esc(n)}</option>`)].join('');
    if (pAcct.innerHTML !== opts) pAcct.innerHTML = opts;
    if (window.AcctMulti) {
      AcctMulti.enhance('panelCounterAcctSelect', { onChange: () => { const sel = AcctMulti.list('panelCounterAcctSelect'); AcctMulti.set('dailyCounterAcctSelect', sel, true); fetchDailyCounters({ account: sel.includes('ALL') ? 'ALL' : sel.join(',') }); } });
      AcctMulti.refresh('panelCounterAcctSelect');
    } else {
      pAcct.value = names.includes(d.account) || d.account === 'ALL' ? d.account : 'ALL';
    }
  }
  if (dLbl) dLbl.textContent = d.date || 'Today';
  if (sLbl) sLbl.textContent = d.account === 'ALL' ? 'All Accounts' : d.account;

  const t = d.totals || {};
  if (cardsEl) {
    const kpis = [
      { lbl: 'Campaigns Launched', val: `+${t.campsLaunched || 0}`, cls: 'bg-emerald-50 border-emerald-200 text-emerald-900' },
      { lbl: 'Ad Sets Launched', val: `+${t.adsetsLaunched || 0}`, cls: 'bg-blue-50 border-blue-200 text-blue-900' },
      { lbl: 'Ads Launched', val: `+${t.adsLaunched || 0}`, cls: 'bg-indigo-50 border-indigo-200 text-indigo-900' },
      { lbl: 'Campaigns Paused', val: `${t.campsPaused || 0}`, cls: 'bg-rose-50 border-rose-200 text-rose-900' },
      { lbl: 'Ad Sets Paused', val: `${t.adsetsPaused || 0}`, cls: 'bg-amber-50 border-amber-200 text-amber-900' },
      { lbl: 'Ads Paused', val: `${t.adsPaused || 0}`, cls: 'bg-orange-50 border-orange-200 text-orange-900' }
    ];
    cardsEl.innerHTML = kpis.map(k => `<div class="rounded-xl border ${k.cls} p-3"><div class="text-[10px] font-semibold opacity-80">${esc(k.lbl)}</div><div class="text-lg font-extrabold mt-0.5">${esc(k.val)}</div></div>`).join('');
  }

  // Reuse popover table builders into panel containers safely
  const tmpWrap = { acctWrap: acctEl, daysWrap: d7El };
  if (tmpWrap.acctWrap) {
    const entries = Object.entries(d.byAccount || {});
    const tot = Object.values(d.byAccount || {}).reduce((acc, v) => {
      acc.campsLaunched += v.campsLaunched || 0;
      acc.adsetsLaunched += v.adsetsLaunched || 0;
      acc.adsLaunched += v.adsLaunched || 0;
      acc.campsPaused += v.campsPaused || 0;
      acc.adsetsPaused += v.adsetsPaused || 0;
      acc.adsPaused += v.adsPaused || 0;
      return acc;
    }, { campsLaunched: 0, adsetsLaunched: 0, adsLaunched: 0, campsPaused: 0, adsetsPaused: 0, adsPaused: 0 });
    tmpWrap.acctWrap.innerHTML = `
      <table class="w-full text-left text-xs">
        <thead class="bg-slate-50 text-slate-600 border-b border-slate-200 sticky top-0">
          <tr>
            <th class="p-2 font-bold">Account</th>
            <th class="p-2 font-bold text-emerald-700 text-right">Camps +</th>
            <th class="p-2 font-bold text-blue-700 text-right">Ad Sets +</th>
            <th class="p-2 font-bold text-indigo-700 text-right">Ads +</th>
            <th class="p-2 font-bold text-rose-700 text-right">Camps ⏸</th>
            <th class="p-2 font-bold text-amber-700 text-right">Ad Sets ⏸</th>
            <th class="p-2 font-bold text-orange-700 text-right">Ads ⏸</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-slate-100">
          ${entries.map(([name, v]) => `
            <tr class="hover:bg-slate-50 cursor-pointer ${d.account === name ? 'bg-indigo-50/70' : ''}" onclick="selectDailyCounterAccount('${esc(name)}')">
              <td class="p-2 font-bold text-slate-900">${esc(name)}</td>
              <td class="p-2 text-right font-semibold text-emerald-700">${v.campsLaunched || 0}</td>
              <td class="p-2 text-right font-semibold text-blue-700">${v.adsetsLaunched || 0}</td>
              <td class="p-2 text-right font-semibold text-indigo-700">${v.adsLaunched || 0}</td>
              <td class="p-2 text-right font-semibold text-rose-700">${v.campsPaused || 0}</td>
              <td class="p-2 text-right font-semibold text-amber-700">${v.adsetsPaused || 0}</td>
              <td class="p-2 text-right font-semibold text-orange-700">${v.adsPaused || 0}</td>
            </tr>`).join('')}
        </tbody>
        <tfoot class="bg-slate-100/80 border-t border-slate-200 font-bold">
          <tr>
            <td class="p-2 text-slate-900">TOTAL</td>
            <td class="p-2 text-right text-emerald-800">${tot.campsLaunched}</td>
            <td class="p-2 text-right text-blue-800">${tot.adsetsLaunched}</td>
            <td class="p-2 text-right text-indigo-800">${tot.adsLaunched}</td>
            <td class="p-2 text-right text-rose-800">${tot.campsPaused}</td>
            <td class="p-2 text-right text-amber-800">${tot.adsetsPaused}</td>
            <td class="p-2 text-right text-orange-800">${tot.adsPaused}</td>
          </tr>
        </tfoot>
      </table>`;
  }
  if (tmpWrap.daysWrap) {
    const rows = Array.isArray(d.recentDays) ? d.recentDays : [];
    tmpWrap.daysWrap.innerHTML = `
      <table class="w-full text-left text-xs">
        <thead class="bg-slate-50 text-slate-600 border-b border-slate-200 sticky top-0">
          <tr>
            <th class="p-2 font-bold">Date (IST)</th>
            <th class="p-2 font-bold text-emerald-700 text-right">Camps +</th>
            <th class="p-2 font-bold text-blue-700 text-right">Ad Sets +</th>
            <th class="p-2 font-bold text-indigo-700 text-right">Ads +</th>
            <th class="p-2 font-bold text-rose-700 text-right">Camps ⏸</th>
            <th class="p-2 font-bold text-amber-700 text-right">Ad Sets ⏸</th>
            <th class="p-2 font-bold text-orange-700 text-right">Ads ⏸</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-slate-100">
          ${rows.map(r => `
            <tr class="hover:bg-slate-50 cursor-pointer ${r.date === d.date ? 'bg-indigo-50/70 font-bold' : ''}" onclick="setDailyCounterQuickDate('${esc(r.date)}')">
              <td class="p-2 text-slate-900">${esc(r.date)}${r.date === d.today ? ' <span class="text-[10px] text-emerald-700">(Today)</span>' : (r.date === d.yesterday ? ' <span class="text-[10px] text-slate-500">(Yesterday)</span>' : '')}</td>
              <td class="p-2 text-right font-semibold text-emerald-700">${r.campsLaunched || 0}</td>
              <td class="p-2 text-right font-semibold text-blue-700">${r.adsetsLaunched || 0}</td>
              <td class="p-2 text-right font-semibold text-indigo-700">${r.adsLaunched || 0}</td>
              <td class="p-2 text-right font-semibold text-rose-700">${r.campsPaused || 0}</td>
              <td class="p-2 text-right font-semibold text-amber-700">${r.adsetsPaused || 0}</td>
              <td class="p-2 text-right font-semibold text-orange-700">${r.adsPaused || 0}</td>
            </tr>`).join('')}
        </tbody>
      </table>`;
  }
}

function ageLabelText(key) {
  return ({ d0: 'Today (0d)', d1: '1 Day Old', d2: '2 Days Old', d3: '3 Days Old', d4: '4 Days Old', d5p: '5+ Days Old' })[key] || key;
}

function ageBadgeCls(key) {
  return ({
    d0: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    d1: 'bg-blue-50 text-blue-800 border-blue-200',
    d2: 'bg-indigo-50 text-indigo-800 border-indigo-200',
    d3: 'bg-amber-50 text-amber-800 border-amber-200',
    d4: 'bg-orange-50 text-orange-800 border-orange-200',
    d5p: 'bg-rose-50 text-rose-800 border-rose-200'
  })[key] || 'bg-slate-100 text-slate-700 border-slate-200';
}

async function scanAgeBreakdown(refresh = true) {
  const acctSel = document.getElementById('ageAcctFilter');
  const includePaused = !!document.getElementById('ageIncludePausedChk')?.checked;
  const datePreset = document.getElementById('ageDatePreset')?.value || 'today';
  const accounts = acctSel?.value || 'ALL';
  STATE.ageLoading = true;
  STATE.ageExpandedIds = STATE.ageExpandedIds || new Set();
  const sumEl = document.getElementById('ageSummaryWrap');
  if (sumEl && !STATE.ageBreakdown) {
    sumEl.innerHTML = '<div class="p-4 text-center text-xs text-slate-500">Scanning Campaigns, Ad Sets, Ads &amp; Spend/Sales/CPT from Meta...</div>';
  }
  await withBusyAction('scan_age_breakdown', 'Scanning Ages, Spend, Sales & CPT...', 'Fetching live Meta Campaigns, Ad Sets, Ads + Same-Window Multi-Day Cohort...', 'btnScanAge', async () => {
    try {
      const qs = new URLSearchParams({ accounts: 'ALL', includePaused: includePaused ? '1' : '0', refresh: refresh ? '1' : '0', datePreset });
      const cohortQs = new URLSearchParams({
        accounts: 'ALL',
        days: document.getElementById('ageCohortDays')?.value || '3',
        windowMode: document.getElementById('ageCohortWindow')?.value || 'now',
        entity: document.getElementById('ageCohortEntity')?.value || 'campaign',
        refresh: refresh ? '1' : '0'
      });
      const cohortWrap = document.getElementById('ageCohortWrap');
      if (cohortWrap && !STATE.ageCohort) {
        cohortWrap.innerHTML = '<div class="p-4 text-center text-xs text-slate-500">Loading same-window multi-day comparison in background...</div>';
      }
      const cohortPromise = api(`/api/counters/age-cohort?${cohortQs.toString()}`)
        .then(cohortData => {
          if (cohortData && cohortData.ok) {
            STATE.ageCohort = cohortData;
            renderAgeCohortCards();
          }
          return cohortData;
        })
        .catch(() => null);

      const data = await api(`/api/counters/age-breakdown?${qs.toString()}`);
      if (data && data.ok) {
        STATE.ageBreakdown = data;
        if (data.summary && data.summary.activeOnly && data.byAccount) {
          const syncedByAcct = {};
          for (const n of (data.accounts || [])) {
            const ao = data.byAccount[n]?.activeOnly;
            syncedByAcct[n] = { campaigns: Number(ao?.campaigns || 0), adsets: Number(ao?.adsets || 0), ads: Number(ao?.ads || 0), error: '' };
          }
          STATE.activeDelivery = {
            ok: true,
            fetchedAt: data.fetchedAt,
            accounts: data.accounts,
            totals: data.summary.activeOnly,
            byAccount: syncedByAcct
          };
          renderActiveDeliverySection();
        }
        if (acctSel) {
          const prevMulti = window.AcctMulti ? AcctMulti.list('ageAcctFilter') : [acctSel.value || accounts];
          const opts = ['<option value="ALL">All Accounts</option>', ...(data.accounts || []).map(a => `<option value="${esc(a)}">${esc(a)}</option>`)].join('');
          if (acctSel.innerHTML !== opts) acctSel.innerHTML = opts;
          if (window.AcctMulti) {
            const validPrev = prevMulti.filter(a => a === 'ALL' || (data.accounts || []).includes(a));
            AcctMulti.set('ageAcctFilter', validPrev.length ? validPrev : ['ALL'], true);
            AcctMulti.refresh('ageAcctFilter');
          } else {
            const cur = acctSel.value || accounts;
            acctSel.value = (data.accounts || []).includes(cur) || cur === 'ALL' ? cur : 'ALL';
          }
        }
        renderAgeBreakdownView();
        renderAgeCohortCards();
        const errs = [...(data.errors || [])];
        if (errs.length) {
          showToast(`Age scan done with ${errs.length} account note(s): ${errs[0]}`, 'warn');
        }
      }
      await cohortPromise;
    } catch (e) {
      showErrorBanner(e.message);
    } finally {
      STATE.ageLoading = false;
    }
  });
}

async function scanAgeCohort(refresh = true) {
  const wrap = document.getElementById('ageCohortWrap');
  if (wrap) wrap.innerHTML = '<div class="p-6 text-center text-xs text-slate-500">Loading same-window multi-day cohort tables...</div>';
  try {
    const cohortQs = new URLSearchParams({
      accounts: 'ALL',
      days: document.getElementById('ageCohortDays')?.value || '3',
      windowMode: document.getElementById('ageCohortWindow')?.value || 'now',
      entity: document.getElementById('ageCohortEntity')?.value || 'campaign',
      refresh: refresh ? '1' : '0'
    });
    const cohortData = await api(`/api/counters/age-cohort?${cohortQs.toString()}`);
    if (cohortData && cohortData.ok) {
      STATE.ageCohort = cohortData;
      renderAgeCohortCards();
    }
  } catch (e) {
    showErrorBanner(e.message);
  }
}

function fmtAgeRs(val) {
  const n = Math.round(Number(val) || 0);
  return '₹' + n.toLocaleString('en-IN');
}

function fmtAgeSales(val) {
  const n = Number(val) || 0;
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

function agePresetLabelText(preset) {
  return ({
    today: 'Today',
    yesterday: 'Yesterday',
    last_3d: 'Last 3 Days',
    last_7d: 'Last 7 Days',
    this_month: 'This Month'
  })[preset] || 'Today';
}

function onAgeFilterChange() {
  renderActiveDeliverySection();
  renderAgeBreakdownView();
  renderAgeCohortCards();
}

function setAgeBucketFilter(bucketKey) {
  STATE.ageBucketFilter = bucketKey || 'ALL';
  document.querySelectorAll('.age-filter-btn').forEach(btn => {
    const k = btn.getAttribute('data-age');
    const active = k === STATE.ageBucketFilter;
    btn.classList.toggle('ring-2', active);
    btn.classList.toggle('ring-[#1877F2]', active);
    btn.classList.toggle('ring-offset-1', active);
  });
  renderAgeCampaignsList();
}

function getSelectedAgeAccounts(data) {
  const list = window.AcctMulti ? AcctMulti.list('ageAcctFilter') : [document.getElementById('ageAcctFilter')?.value || 'ALL'];
  if (!list.length || list.includes('ALL')) return { isAll: true, list: ['ALL'], label: 'All Accounts' };
  const avail = (data && data.accounts) ? list.filter(a => data.accounts.includes(a)) : list;
  if (!avail.length) return { isAll: true, list: ['ALL'], label: 'All Accounts' };
  return { isAll: false, list: avail, label: avail.join(' + ') };
}

function mergeAgeScopeForAccounts(data, acctNames) {
  const keys = ['total', 'd0', 'd1', 'd2', 'd3', 'd4', 'd5p'];
  const zeroCnt = () => ({ total: 0, d0: 0, d1: 0, d2: 0, d3: 0, d4: 0, d5p: 0 });
  const zeroMet = () => Object.fromEntries(keys.map(k => [k, { count: 0, spend: 0, sales: 0, cpt: null, shopifyUnits: 0, shopifyCpt: null }]));
  const out = { campaigns: zeroCnt(), adsets: zeroCnt(), ads: zeroCnt(), metrics: { campaigns: zeroMet(), adsets: zeroMet(), ads: zeroMet() } };
  for (const name of acctNames) {
    const src = data.byAccount && data.byAccount[name];
    if (!src) continue;
    for (const lvl of ['campaigns', 'adsets', 'ads']) {
      for (const k of keys) {
        out[lvl][k] += Number((src[lvl] && src[lvl][k]) || 0);
        const sm = src.metrics && src.metrics[lvl] && src.metrics[lvl][k];
        if (sm) {
          out.metrics[lvl][k].count += Number(sm.count || 0);
          out.metrics[lvl][k].spend += Number(sm.spend || 0);
          out.metrics[lvl][k].sales += Number(sm.sales || 0);
          out.metrics[lvl][k].shopifyUnits += Number(sm.shopifyUnits || 0);
        }
      }
    }
  }
  for (const lvl of ['campaigns', 'adsets', 'ads']) {
    for (const k of keys) {
      const m = out.metrics[lvl][k];
      m.spend = Math.round(m.spend * 100) / 100;
      m.sales = Math.round(m.sales * 100) / 100;
      m.shopifyUnits = Math.round(m.shopifyUnits * 100) / 100;
      m.cpt = m.sales > 0 ? Math.round(m.spend / m.sales) : null;
      m.shopifyCpt = m.shopifyUnits > 0 ? Math.round(m.spend / m.shopifyUnits) : null;
    }
  }
  return out;
}

function renderAgeBreakdownView() {
  const data = STATE.ageBreakdown;
  const sumEl = document.getElementById('ageSummaryWrap');
  if (!data || !sumEl) return;

  const selAccts = getSelectedAgeAccounts(data);
  const scopeAcct = selAccts.isAll
    ? data.summary
    : (selAccts.list.length === 1 && data.byAccount && data.byAccount[selAccts.list[0]]
      ? data.byAccount[selAccts.list[0]]
      : mergeAgeScopeForAccounts(data, selAccts.list));
  const metricsRoot = scopeAcct.metrics || {};
  const presetLabel = agePresetLabelText(data.datePreset || 'today');
  const shopOn = !!data.shopifyConfigured;

  const renderMetricBucketRow = (title, countsObj = {}, metricsObj = {}, highlightToday = false) => {
    const keys = ['d0', 'd1', 'd2', 'd3', 'd4', 'd5p'];
    const totM = metricsObj.total || { count: countsObj.total || 0, spend: 0, sales: 0, cpt: null, shopifyUnits: 0, shopifyCpt: null };
    return `
      <div class="rounded-xl border border-slate-200 bg-slate-50/60 p-3">
        <div class="flex flex-wrap items-center justify-between gap-2 mb-2">
          <span class="text-xs font-bold text-slate-800">${esc(title)} <span class="text-[10px] font-semibold text-slate-500">(${esc(presetLabel)})</span></span>
          <div class="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span class="px-2 py-0.5 rounded-full bg-slate-900 text-white font-bold">Total: ${totM.count ?? countsObj.total ?? 0}</span>
            <span class="px-2 py-0.5 rounded-full bg-white border border-slate-300 text-slate-800 font-bold">Spend ${fmtAgeRs(totM.spend)}</span>
            <span class="px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 font-bold">Sales ${fmtAgeSales(totM.sales)}</span>
            <span class="px-2 py-0.5 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-800 font-bold">CPT ${totM.cpt != null ? fmtAgeRs(totM.cpt) : '—'}</span>
            ${shopOn && totM.shopifyUnits > 0 ? `<span class="px-2 py-0.5 rounded-full bg-teal-50 border border-teal-200 text-teal-800 font-bold">Shopify ${fmtAgeSales(totM.shopifyUnits)} · ${totM.shopifyCpt != null ? fmtAgeRs(totM.shopifyCpt) : '—'}</span>` : ''}
          </div>
        </div>
        <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-xs">
          ${keys.map(k => {
      const m = metricsObj[k] || { count: countsObj[k] || 0, spend: 0, sales: 0, cpt: null, shopifyUnits: 0, shopifyCpt: null };
      const cnt = m.count ?? countsObj[k] ?? 0;
      const ringCls = (highlightToday && k === 'd0') ? 'ring-1 ring-emerald-400' : '';
      return `
              <button type="button" onclick="setAgeBucketFilter('${k}')" class="rounded-xl border ${ageBadgeCls(k)} ${ringCls} p-2 text-left hover:shadow-sm transition space-y-1">
                <div class="flex items-center justify-between gap-1">
                  <span class="text-[10px] font-bold opacity-85">${esc(ageLabelText(k))}</span>
                  <span class="text-sm font-extrabold">${cnt}</span>
                </div>
                <div class="text-[11px] font-semibold border-t border-current/10 pt-1 space-y-0.5">
                  <div class="flex justify-between gap-1"><span class="opacity-75">Spend</span><span class="font-bold">${fmtAgeRs(m.spend)}</span></div>
                  <div class="flex justify-between gap-1"><span class="opacity-75">Sales</span><span class="font-bold">${fmtAgeSales(m.sales)}</span></div>
                  <div class="flex justify-between gap-1"><span class="opacity-75">CPT</span><span class="font-extrabold">${m.cpt != null ? fmtAgeRs(m.cpt) : '—'}</span></div>
                  ${shopOn && m.shopifyUnits > 0 ? `<div class="flex justify-between gap-1 text-[10px] opacity-85"><span>Shop</span><span>${fmtAgeSales(m.shopifyUnits)} (${m.shopifyCpt != null ? fmtAgeRs(m.shopifyCpt) : '—'})</span></div>` : ''}
                </div>
              </button>`;
    }).join('')}
        </div>
      </div>`;
  };

  sumEl.innerHTML = `
    <div class="space-y-3">
      ${renderMetricBucketRow(`Campaigns by Age (${selAccts.label})`, scopeAcct.campaigns || {}, metricsRoot.campaigns || {})}
      ${renderMetricBucketRow(`Ad Sets by Age (${selAccts.label})`, scopeAcct.adsets || {}, metricsRoot.adsets || {})}
      ${renderMetricBucketRow(`Ads by Age — Today Ads (0d) & Aged Ads (${selAccts.label})`, scopeAcct.ads || {}, metricsRoot.ads || {}, true)}
    </div>`;

  renderAgeCohortCards();
  renderAgeCampaignsList();
}

function fmtCohortShortDate(ymd) {
  try {
    const dt = new Date(`${ymd}T12:00:00+05:30`);
    return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' }).format(dt);
  } catch {
    return ymd;
  }
}

function renderAgeCohortCards() {
  const data = STATE.ageCohort;
  const wrap = document.getElementById('ageCohortWrap');
  const winBadge = document.getElementById('ageCohortWindowBadge');
  if (!wrap) return;
  if (!data || !data.dates) return;

  if (winBadge) winBadge.textContent = data.windowLabel || '12:00 AM – Now IST';
  const metricSel = document.getElementById('ageCohortMetric')?.value || 'meta';
  const useShopify = metricSel === 'shopify' && !!data.shopifyConfigured;
  const selAccts = getSelectedAgeAccounts(data);
  const acctFilter = selAccts.isAll ? 'ALL' : (selAccts.list.length === 1 ? selAccts.list[0] : 'MULTI');
  const entityWord = data.entity === 'adset' ? 'ad set age' : 'campaign age';

  const rowDefs = [
    { key: 'd0', label: 'Day 0', cls: '' },
    { key: 'd1', label: 'Day 1', cls: '' },
    { key: 'd2', label: 'Day 2', cls: '' },
    { key: 'd3', label: 'Day 3', cls: '' },
    { key: 'd4p', label: 'Day 4+', cls: '' },
    { key: 'total', label: 'TOTAL', cls: 'bg-slate-100 font-extrabold' }
  ];

  const renderCard = (title, grid, acctKey = '') => {
    const selectedBorder = (acctKey && acctFilter === acctKey) ? 'ring-2 ring-[#1877F2]' : '';
    const clickAttr = acctKey
      ? `onclick="if(window.AcctMulti){AcctMulti.set('ageAcctFilter',['${esc(acctKey)}']);}else{document.getElementById('ageAcctFilter').value='${esc(acctKey)}';onAgeFilterChange();}saveUserPrefs({ageAcctFilter:['${esc(acctKey)}']});" class="border border-slate-200 rounded-xl overflow-hidden bg-white shadow-sm cursor-pointer hover:border-[#1877F2] transition ${selectedBorder}"`
      : `class="border border-slate-300 rounded-xl overflow-hidden bg-white shadow-sm"`;
    return `
      <div ${clickAttr}>
        <div class="px-3 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
          <div class="text-xs font-extrabold text-slate-900">${esc(title)}</div>
          <span class="text-[10px] font-semibold text-slate-500">${esc(data.windowLabel || '')}</span>
        </div>
        <div class="overflow-x-auto">
          <table class="w-full text-[11px] border-collapse">
            <thead>
              <tr class="bg-[#1E3A6D] text-white">
                <th class="px-2.5 py-1.5 text-left font-bold border-r border-white/15">Age group</th>
                ${data.dates.map(d => `<th class="px-2.5 py-1.5 text-right font-bold border-r border-white/15 last:border-r-0">${esc(fmtCohortShortDate(d))}${d === data.today ? ' <span class="text-[9px] font-normal opacity-80">(Today)</span>' : ''}</th>`).join('')}
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-200">
              ${rowDefs.map(rd => `
                <tr class="${rd.cls || 'hover:bg-slate-50/70'}">
                  <td class="px-2.5 py-1.5 font-semibold text-slate-800 border-r border-slate-200 whitespace-nowrap">${esc(rd.label)}</td>
                  ${data.dates.map(d => {
      const cell = (grid && grid[d] && grid[d][rd.key]) || { spend: 0, sales: 0, cpt: null, shopifyUnits: 0, shopifyCpt: null };
      const primaryVal = useShopify ? cell.shopifyUnits : cell.sales;
      const primaryCpt = useShopify ? cell.shopifyCpt : cell.cpt;
      const altBadge = (data.shopifyConfigured && !useShopify && cell.shopifyUnits > 0)
        ? ` · <span class="text-teal-700 font-semibold">${fmtAgeSales(cell.shopifyUnits)}u</span>`
        : ((data.shopifyConfigured && useShopify && cell.sales > 0)
          ? ` · <span class="text-indigo-700 font-semibold">${fmtAgeSales(cell.sales)}s</span>`
          : '');
      return `
                      <td class="px-2.5 py-1.5 text-right border-r border-slate-100 last:border-r-0 align-top">
                        <div class="text-xs font-extrabold text-slate-900">${fmtAgeSales(primaryVal)}</div>
                        <div class="text-[10px] font-normal text-slate-500 whitespace-nowrap">${fmtAgeRs(cell.spend)} · ${primaryCpt != null ? fmtAgeRs(primaryCpt) : '—'}${altBadge}</div>
                      </td>`;
    }).join('')}
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>`;
  };

  const cards = [];
  if (selAccts.isAll) {
    cards.push(renderCard(`ALL ACCOUNTS — ${useShopify ? 'units' : 'sales'} by ${entityWord}`, data.allAccounts, ''));
    for (const acctName of (data.accounts || [])) {
      if (data.byAccount && data.byAccount[acctName]) {
        cards.push(renderCard(`${acctName} — ${useShopify ? 'units' : 'sales'} by ${entityWord}`, data.byAccount[acctName], acctName));
      }
    }
  } else {
    if (selAccts.list.length > 1) {
      const merged = {};
      for (const d of data.dates) {
        merged[d] = {};
        for (const rk of ['d0', 'd1', 'd2', 'd3', 'd4p', 'total']) {
          const cell = { spend: 0, sales: 0, cpt: null, shopifyUnits: 0, shopifyRevenue: 0, shopifyCpt: null };
          for (const an of selAccts.list) {
            const c = data.byAccount?.[an]?.[d]?.[rk];
            if (c) {
              cell.spend += Number(c.spend || 0);
              cell.sales += Number(c.sales || 0);
              cell.shopifyUnits += Number(c.shopifyUnits || 0);
              cell.shopifyRevenue += Number(c.shopifyRevenue || 0);
            }
          }
          cell.spend = Math.round(cell.spend * 100) / 100;
          cell.sales = Math.round(cell.sales * 100) / 100;
          cell.shopifyUnits = Math.round(cell.shopifyUnits * 100) / 100;
          cell.cpt = cell.sales > 0 ? Math.round(cell.spend / cell.sales) : null;
          cell.shopifyCpt = cell.shopifyUnits > 0 ? Math.round(cell.spend / cell.shopifyUnits) : null;
          merged[d][rk] = cell;
        }
      }
      cards.push(renderCard(`${selAccts.label} — ${useShopify ? 'units' : 'sales'} by ${entityWord}`, merged, ''));
    }
    for (const an of selAccts.list) {
      if (data.byAccount && data.byAccount[an]) {
        cards.push(renderCard(`${an} — ${useShopify ? 'units' : 'sales'} by ${entityWord}`, data.byAccount[an], an));
      }
    }
  }

  wrap.innerHTML = `<div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">${cards.join('')}</div>`;
}

function renderAgeCampaignsList() {
  const data = STATE.ageBreakdown;
  const wrap = document.getElementById('ageCampaignsWrap');
  if (!data || !wrap) return;

  const selAccts = getSelectedAgeAccounts(data);
  const bucketFilter = STATE.ageBucketFilter || 'ALL';
  const q = String(document.getElementById('ageSearchInput')?.value || '').trim().toLowerCase();
  const expanded = STATE.ageExpandedIds || new Set();

  const camps = (data.campaigns || []).filter(c => {
    if (!selAccts.isAll && !selAccts.list.includes(c.account)) return false;
    if (bucketFilter !== 'ALL') {
      const campHit = c.ageBucket === bucketFilter;
      const setHit = (c.adsets || []).some(a => a.ageBucket === bucketFilter);
      if (!campHit && !setHit) return false;
    }
    if (q) {
      const hay = `${c.account} ${c.campaignName} ${(c.adsets || []).map(a => a.name).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (!camps.length) {
    wrap.innerHTML = '<div class="p-6 text-center text-xs text-slate-400 border border-slate-200 rounded-xl">No campaigns/ad sets match the current filters.</div>';
    return;
  }

  wrap.innerHTML = camps.map(c => {
    const isExp = expanded.has(c.campaignId);
    const sets = (c.adsets || []).filter(a => {
      if (bucketFilter !== 'ALL' && a.ageBucket !== bucketFilter && c.ageBucket !== bucketFilter) return false;
      if (q && !c.campaignName.toLowerCase().includes(q) && !a.name.toLowerCase().includes(q)) return false;
      return true;
    });
    const keys = ['d0', 'd1', 'd2', 'd3', 'd4', 'd5p'];
    const setSummaryPills = keys
      .filter(k => (c.adsetCounts && c.adsetCounts[k] > 0))
      .map(k => `<span class="px-1.5 py-0.5 rounded border text-[10px] font-semibold ${ageBadgeCls(k)}">${c.adsetCounts[k]}× ${esc(ageLabelText(k))}</span>`)
      .join(' ');
    const todayAds = c.adCounts?.d0 || 0;

    return `
      <div class="border border-slate-200 rounded-xl overflow-hidden bg-white">
        <div onclick="toggleAgeCampExpand('${esc(c.campaignId)}')" class="p-3 flex flex-wrap items-center justify-between gap-2 cursor-pointer hover:bg-slate-50 transition">
          <div class="flex flex-wrap items-center gap-2 min-w-0">
            <span class="text-slate-400 font-bold text-xs">${isExp ? '▾' : '▸'}</span>
            <span class="px-2 py-0.5 rounded-lg bg-slate-900 text-white text-[10px] font-bold">${esc(c.account)}</span>
            <span class="px-2 py-0.5 rounded-lg border text-[10px] font-bold ${ageBadgeCls(c.ageBucket)}">${esc(ageLabelText(c.ageBucket))} · ${esc(c.createdIstDate)}</span>
            <span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${c.status === 'ACTIVE' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-700'}">${esc(c.status)}</span>
            <span class="font-bold text-slate-900 text-xs truncate max-w-[340px]" title="${esc(c.campaignName)}">${esc(c.campaignName)}</span>
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="px-2 py-0.5 rounded-lg bg-slate-100 text-slate-800 text-[11px] font-bold">Spend ${fmtAgeRs(c.spend)}</span>
            <span class="px-2 py-0.5 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-bold">Sales ${fmtAgeSales(c.sales)}</span>
            <span class="px-2 py-0.5 rounded-lg bg-indigo-50 text-indigo-800 border border-indigo-200 text-[11px] font-bold">CPT ${c.cpt != null ? fmtAgeRs(c.cpt) : '—'}</span>
            ${todayAds > 0 ? `<span class="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-bold">${todayAds} Today Ads</span>` : ''}
            <span class="text-[11px] font-bold text-slate-600">${(c.adsets || []).length} AS:</span>
            ${setSummaryPills || '<span class="text-[10px] text-slate-400">0 ad sets</span>'}
          </div>
        </div>
        ${isExp ? `
          <div class="border-t border-slate-200 bg-slate-50/60 divide-y divide-slate-100">
            ${sets.length ? sets.map(a => `
              <div class="px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div class="flex items-center gap-2 min-w-0">
                  <span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${a.status === 'ACTIVE' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-700'}">${esc(a.status)}</span>
                  <span class="font-semibold text-slate-800 truncate max-w-[360px]" title="${esc(a.name)}">${esc(a.name)}</span>
                </div>
                <div class="flex flex-wrap items-center gap-2 shrink-0">
                  <span class="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[11px] font-bold text-slate-700">Spend ${fmtAgeRs(a.spend)}</span>
                  <span class="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[11px] font-bold text-emerald-800">Sales ${fmtAgeSales(a.sales)}</span>
                  <span class="px-1.5 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-[11px] font-bold text-indigo-800">CPT ${a.cpt != null ? fmtAgeRs(a.cpt) : '—'}</span>
                  <span class="text-[10px] font-semibold text-slate-600">${a.adsCount || 0} Ads${a.todayAdsCount ? ` (<span class="text-emerald-700 font-bold">${a.todayAdsCount} Today</span>)` : ''}</span>
                  <span class="text-[11px] text-slate-500">Created: ${esc(a.createdIstDate)}</span>
                  <span class="px-2 py-0.5 rounded-lg border text-[10px] font-bold ${ageBadgeCls(a.ageBucket)}">${esc(ageLabelText(a.ageBucket))} (${a.ageDays}d)</span>
                </div>
              </div>`).join('') : '<div class="p-3 text-center text-[11px] text-slate-400">No ad sets match filter.</div>'}
          </div>` : ''}
      </div>`;
  }).join('');
}

function toggleAgeCampExpand(campId) {
  STATE.ageExpandedIds = STATE.ageExpandedIds || new Set();
  if (STATE.ageExpandedIds.has(campId)) STATE.ageExpandedIds.delete(campId);
  else STATE.ageExpandedIds.add(campId);
  renderAgeCampaignsList();
}

function toggleAllAgeCampaigns(expand) {
  STATE.ageExpandedIds = new Set();
  if (expand && STATE.ageBreakdown && Array.isArray(STATE.ageBreakdown.campaigns)) {
    STATE.ageBreakdown.campaigns.forEach(c => STATE.ageExpandedIds.add(c.campaignId));
  }
  renderAgeCampaignsList();
}

function renderDailyCounterPopoverBody(d) {
  const dateLbl = document.getElementById('dailyCounterPopoverDate');
  const scopeLbl = document.getElementById('dailyCounter7dScope');
  const acctWrap = document.getElementById('dailyCounterAcctTableWrap');
  const daysWrap = document.getElementById('dailyCounter7dWrap');
  if (dateLbl) dateLbl.textContent = d.date || 'Today';
  if (scopeLbl) scopeLbl.textContent = d.account === 'ALL' ? 'All Accounts' : d.account;

  if (acctWrap) {
    const entries = Object.entries(d.byAccount || {});
    const tot = Object.values(d.byAccount || {}).reduce((acc, v) => {
      acc.campsLaunched += v.campsLaunched || 0;
      acc.adsetsLaunched += v.adsetsLaunched || 0;
      acc.adsLaunched += v.adsLaunched || 0;
      acc.campsPaused += v.campsPaused || 0;
      acc.adsetsPaused += v.adsetsPaused || 0;
      acc.adsPaused += v.adsPaused || 0;
      return acc;
    }, { campsLaunched: 0, adsetsLaunched: 0, adsLaunched: 0, campsPaused: 0, adsetsPaused: 0, adsPaused: 0 });
    acctWrap.innerHTML = `
      <table class="w-full text-left text-[11px]">
        <thead class="bg-slate-50 text-slate-600 border-b border-slate-200">
          <tr>
            <th class="p-2 font-bold">Account</th>
            <th class="p-2 font-bold text-emerald-700 text-right">Camps +</th>
            <th class="p-2 font-bold text-blue-700 text-right">Ad Sets +</th>
            <th class="p-2 font-bold text-indigo-700 text-right">Ads +</th>
            <th class="p-2 font-bold text-rose-700 text-right">Camps ⏸</th>
            <th class="p-2 font-bold text-amber-700 text-right">Ad Sets ⏸</th>
            <th class="p-2 font-bold text-orange-700 text-right">Ads ⏸</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-slate-100">
          ${entries.map(([name, v]) => `
            <tr class="hover:bg-slate-50 cursor-pointer ${d.account === name ? 'bg-indigo-50/70' : ''}" onclick="selectDailyCounterAccount('${esc(name)}')">
              <td class="p-2 font-bold text-slate-900">${esc(name)}</td>
              <td class="p-2 text-right font-semibold text-emerald-700">${v.campsLaunched || 0}</td>
              <td class="p-2 text-right font-semibold text-blue-700">${v.adsetsLaunched || 0}</td>
              <td class="p-2 text-right font-semibold text-indigo-700">${v.adsLaunched || 0}</td>
              <td class="p-2 text-right font-semibold text-rose-700">${v.campsPaused || 0}</td>
              <td class="p-2 text-right font-semibold text-amber-700">${v.adsetsPaused || 0}</td>
              <td class="p-2 text-right font-semibold text-orange-700">${v.adsPaused || 0}</td>
            </tr>`).join('')}
        </tbody>
        <tfoot class="bg-slate-100/80 border-t border-slate-200 font-bold">
          <tr>
            <td class="p-2 text-slate-900">TOTAL</td>
            <td class="p-2 text-right text-emerald-800">${tot.campsLaunched}</td>
            <td class="p-2 text-right text-blue-800">${tot.adsetsLaunched}</td>
            <td class="p-2 text-right text-indigo-800">${tot.adsLaunched}</td>
            <td class="p-2 text-right text-rose-800">${tot.campsPaused}</td>
            <td class="p-2 text-right text-amber-800">${tot.adsetsPaused}</td>
            <td class="p-2 text-right text-orange-800">${tot.adsPaused}</td>
          </tr>
        </tfoot>
      </table>`;
  }

  if (daysWrap) {
    const rows = Array.isArray(d.recentDays) ? d.recentDays : [];
    daysWrap.innerHTML = `
      <table class="w-full text-left text-[11px]">
        <thead class="bg-slate-50 text-slate-600 border-b border-slate-200">
          <tr>
            <th class="p-2 font-bold">Date (IST)</th>
            <th class="p-2 font-bold text-emerald-700 text-right">Camps +</th>
            <th class="p-2 font-bold text-blue-700 text-right">Ad Sets +</th>
            <th class="p-2 font-bold text-indigo-700 text-right">Ads +</th>
            <th class="p-2 font-bold text-rose-700 text-right">Camps ⏸</th>
            <th class="p-2 font-bold text-amber-700 text-right">Ad Sets ⏸</th>
            <th class="p-2 font-bold text-orange-700 text-right">Ads ⏸</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-slate-100">
          ${rows.map(r => `
            <tr class="hover:bg-slate-50 cursor-pointer ${r.date === d.date ? 'bg-indigo-50/70 font-bold' : ''}" onclick="setDailyCounterQuickDate('${esc(r.date)}')">
              <td class="p-2 text-slate-900">${esc(r.date)}${r.date === d.today ? ' <span class="text-[9px] text-emerald-700">(Today)</span>' : (r.date === d.yesterday ? ' <span class="text-[9px] text-slate-500">(Yesterday)</span>' : '')}</td>
              <td class="p-2 text-right font-semibold text-emerald-700">${r.campsLaunched || 0}</td>
              <td class="p-2 text-right font-semibold text-blue-700">${r.adsetsLaunched || 0}</td>
              <td class="p-2 text-right font-semibold text-indigo-700">${r.adsLaunched || 0}</td>
              <td class="p-2 text-right font-semibold text-rose-700">${r.campsPaused || 0}</td>
              <td class="p-2 text-right font-semibold text-amber-700">${r.adsetsPaused || 0}</td>
              <td class="p-2 text-right font-semibold text-orange-700">${r.adsPaused || 0}</td>
            </tr>`).join('')}
        </tbody>
      </table>`;
  }
}

async function fetchDailyCounters({ date = '', account = '', refresh = false } = {}) {
  const dateVal = date || document.getElementById('dailyCounterDateInput')?.value || '';
  const acctList = account
    ? [account]
    : (window.AcctMulti ? AcctMulti.list('dailyCounterAcctSelect') : [document.getElementById('dailyCounterAcctSelect')?.value || 'ALL']);
  const acctVal = acctList.includes('ALL') ? 'ALL' : acctList.join(',');
  try {
    const qs = new URLSearchParams();
    if (dateVal) qs.set('date', dateVal);
    if (acctVal) qs.set('account', acctVal);
    if (refresh) qs.set('refresh', '1');
    const data = await api(`/api/daily-counters?${qs.toString()}`);
    if (data && data.ok) {
      STATE.dailyCounters = data;
      if (data.date === data.today && data.account === 'ALL') STATE.dailyCountersToday = data;
      renderDailyCounterStrip();
      renderAccountMeterStrip();
    }
  } catch (e) { showErrorBanner(e.message); }
}

function setDailyCounterQuickDate(modeOrDate) {
  const d = STATE.dailyCounters || {};
  let next = modeOrDate;
  if (modeOrDate === 'today') next = d.today || '';
  else if (modeOrDate === 'yesterday') next = d.yesterday || '';
  const inp = document.getElementById('dailyCounterDateInput');
  if (inp && next) inp.value = next;
  fetchDailyCounters({ date: next });
}

function selectDailyCounterAccount(acctName) {
  const next = acctName || 'ALL';
  const sel = document.getElementById('dailyCounterAcctSelect');
  if (sel) sel.value = next;
  const pSel = document.getElementById('panelCounterAcctSelect');
  if (pSel) pSel.value = next;
  if (window.AcctMulti) {
    AcctMulti.set('dailyCounterAcctSelect', [next], true);
    AcctMulti.set('panelCounterAcctSelect', [next], true);
  }
  fetchDailyCounters({ account: next });
}

function onDailyCounterFilterChange() {
  fetchDailyCounters({});
}

function toggleDailyCounterBreakdown(ev) {
  if (ev) ev.stopPropagation();
  const pop = document.getElementById('dailyCounterPopover');
  if (!pop) return;
  const hidden = pop.classList.contains('hidden');
  if (hidden) {
    pop.classList.remove('hidden');
    if (STATE.dailyCounters) renderDailyCounterPopoverBody(STATE.dailyCounters);
  } else {
    pop.classList.add('hidden');
  }
}

function closeDailyCounterBreakdown() {
  document.getElementById('dailyCounterPopover')?.classList.add('hidden');
}

document.addEventListener('click', () => {
  const pop = document.getElementById('dailyCounterPopover');
  if (pop && !pop.classList.contains('hidden')) pop.classList.add('hidden');
});

async function forceUnlockAccount(acctName) {
  try {
    await api('/api/locks/force-unlock', { method: 'POST', body: JSON.stringify({ account: acctName }) });
    appendLog(`Admin force-unlocked ${acctName}.`, 'info');
  } catch (e) { showErrorBanner(e.message); }
}

async function resetAcctCooldown(acctName) {
  try {
    await api('/api/api-limits/reset', { method: 'POST', body: JSON.stringify({ account: acctName, clearCounter: true }) });
    appendLog(`Reset API cooldown for ${acctName}.`, 'success');
  } catch (e) { showErrorBanner(e.message); }
}

// ══════════════════════════════════════════════════════════════════════════════
// BOOTSTRAP & NAVIGATION
// ══════════════════════════════════════════════════════════════════════════════
async function bootstrapWorkspace() {
  const data = await api('/api/bootstrap');
  applyBootstrapData(data);
  if (STATE.builderAdSets.length === 0) {
    const firstOffer = (STATE.offersByProduct.AT || [])[0] || '';
    addBuilderAdSet({ offer: firstOffer, lang: '', adsCount: 6, driveStartNum: 1 });
  }
  renderQueue();
  renderLaunchHistory();
  renderAccountMeterStrip();
  renderDailyCounterStrip();
  renderTeamActivity();
  loadRulesState().catch(() => { });
  lucide.createIcons();
}

async function refreshBootstrapQuiet() {
  try {
    const data = await api('/api/bootstrap');
    applyBootstrapData(data);
    renderQueue();
    renderLaunchHistory();
    renderDailyCounterStrip();
    renderTeamActivity();
  } catch { }
}

async function refreshTeamStatusQuiet() {
  try {
    const d = await api('/api/team/status');
    STATE.teamStatus = d;
    STATE.teamActivity = d.teamActivity || [];
    renderAccountMeterStrip();
    renderTeamActivity();
  } catch { }
}

function applyBootstrapData(data) {
  STATE.accounts = data.accounts || [];
  STATE.accountMap = {};
  STATE.accounts.forEach(a => { STATE.accountMap[a.name] = a; });
  STATE.teamStatus = data.teamStatus || STATE.teamStatus;
  STATE.teamActivity = data.teamActivity || [];
  STATE.offersByProduct = data.offersByProduct || { AT: [], MT: [] };
  STATE.locations = data.locations || [];
  STATE.locMap = {};
  STATE.locations.forEach(l => { STATE.locMap[l.name] = l; });
  STATE.states = STATE.locations.length ? STATE.locations.map(l => l.name) : (data.states || ['APTS']);
  STATE.languages = Array.isArray(data.languages) ? data.languages : [];
  STATE.igPresets = data.igPresets || [];
  STATE.igMap = {};
  STATE.igPresets.forEach(ig => { STATE.igMap[ig.name] = ig; });
  STATE.stateAllowedLangs = data.stateAllowedLangs || {};
  STATE.baseGroups = Array.isArray(data.baseGroups) ? data.baseGroups : [];
  STATE.driveRoots = data.driveRoots || { AT: '', MT: '' };
  STATE.topAdsAutoScan = data.topAdsAutoScan || { enabled: true, hour: 6, minute: 30, maxCpt: 250, days: 7 };
  STATE.panelUserViews = (data.panelViews && typeof data.panelViews === 'object')
    ? { activeViewId: String(data.panelViews.activeViewId || 'default'), views: Array.isArray(data.panelViews.views) ? data.panelViews.views : [] }
    : { activeViewId: 'default', views: [] };
  STATE.panelColumns = null;
  if (Array.isArray(data.queues) && data.queues.length) {
    STATE.queues = STATE.queues || {};
    data.queues.forEach(q => { if (q && q.jobId) STATE.queues[q.jobId] = q; });
  }
  STATE.adCopies = data.adCopies || {};
  STATE.mtAdCopies = data.mtAdCopies || {};
  STATE.driveMemory = data.driveMemory || {};
  STATE.queue = Array.isArray(data.stagedQueue) ? data.stagedQueue : [];
  STATE.launchHistory = data.launchHistory || [];
  if (data.dailyCounters && data.dailyCounters.ok) {
    STATE.dailyCountersToday = data.dailyCounters;
    const selDate = document.getElementById('dailyCounterDateInput')?.value;
    if (!STATE.dailyCounters || !selDate || selDate === data.dailyCounters.today) {
      STATE.dailyCounters = data.dailyCounters;
    }
  }
  populateDropdowns();
  if (typeof renderAllDriveOrderPills === 'function') renderAllDriveOrderPills();
  const curUname = (STATE.user && STATE.user.username) ? String(STATE.user.username).trim().toLowerCase() : '';
  if (curUname && STATE._prefsHydratedUser !== curUname) {
    STATE._prefsHydratedUser = curUname;
    applyUserPrefs(data.userPrefs || {});
  }
  if (typeof renderPanelUserViewsControls === 'function') renderPanelUserViewsControls();
  if (typeof renderQueuePanel === 'function') renderQueuePanel();
  if (typeof updateQueueBadge === 'function') updateQueueBadge();
}

function populateDropdowns() {
  const acctOpts = STATE.accounts.map(a => `<option value="${esc(a.name)}">${esc(a.name)}</option>`).join('');
  const preserveSelect = (id, html, fallbackVal = '') => {
    const el = document.getElementById(id);
    if (!el) return;
    const prev = el.value;
    el.innerHTML = html;
    if (prev && Array.from(el.options).some(o => o.value === prev)) el.value = prev;
    else if (fallbackVal && Array.from(el.options).some(o => o.value === fallbackVal)) el.value = fallbackVal;
  };

  preserveSelect('fAccount', acctOpts);
  const allAcctOpts = `<option value="ALL">All ${STATE.accounts.length} Accounts</option>` + acctOpts;
  preserveSelect('toolQuotaAccount', allAcctOpts, 'ALL');
  preserveSelect('panelAccountFilter', allAcctOpts, 'ALL');
  preserveSelect('anaAccountFilter', allAcctOpts, 'ALL');
  preserveSelect('autoLogAccountFilter', `<option value="ALL">All Accounts</option>` + acctOpts, 'ALL');
  preserveSelect('anaLogAccountFilter', `<option value="ALL">All Accounts</option>` + acctOpts, 'ALL');
  preserveSelect('ageAcctFilter', allAcctOpts, 'ALL');
  preserveSelect('dailyCounterAcctSelect', allAcctOpts, 'ALL');
  preserveSelect('panelCounterAcctSelect', allAcctOpts, 'ALL');

  const fStateHtml = STATE.locations.map(l => `<option value="${esc(l.name)}">${esc(l.name)}${!l.builtIn ? ' ★' : ''}</option>`).join('');
  preserveSelect('fState', fStateHtml, STATE.states.includes('APTS') ? 'APTS' : '');

  const igHtml = STATE.igPresets.map(ig => `<option value="${esc(ig.name)}">${esc(ig.name)}${ig.notes ? ' — ' + esc(ig.notes) : ''}</option>`).join('');
  preserveSelect('fIG', igHtml);

  preserveSelect('topAdsAccountFilter', allAcctOpts, 'ALL');
  preserveSelect('aslAccountFilter', allAcctOpts, 'ALL');
  preserveSelect('geoCleanupAccountFilter', allAcctOpts, 'ALL');
  preserveSelect('dupAdsetAccountFilter', allAcctOpts, 'ALL');
  preserveSelect('trimAdsAccountFilter', allAcctOpts, 'ALL');
  preserveSelect('trimAdsetsAccountFilter', allAcctOpts, 'ALL');
  preserveSelect('cleanupQuotaAccount', allAcctOpts, 'ALL');
  preserveSelect('topAdSetsTgtAcctFilter', allAcctOpts, 'ALL');
  preserveSelect('topDeployTgtAcctFilter', allAcctOpts, 'ALL');
  preserveSelect('topAdsAutoAcctFilter', allAcctOpts, 'ALL');
  preserveSelect('pusherSchedAccounts', allAcctOpts, 'ALL');
  preserveSelect('dbAcctFilter', allAcctOpts, 'ALL');
  const ruleAcctIds = [
    'ruleCardAcct-autoApply', 'ruleCardAcct-budgetAuto', 'ruleCardAcct-shopifyOrderScale',
    'ruleCardAcct-nightlyCut', 'ruleCardAcct-highSpendCut', 'ruleCardAcct-salesCut', 'ruleCardAcct-pusherAuto',
    'aaAccounts', 'baAccounts', 'soAccounts', 'ncAccounts', 'hsAccounts', 'scAccounts', 'paAccounts'
  ];
  ruleAcctIds.forEach(id => preserveSelect(id, allAcctOpts, 'ALL'));
  if (window.AcctMulti) {
    AcctMulti.enhance('topDeployTgtAcctFilter', { onChange: () => renderTopDeployTargetOptions() });
    AcctMulti.enhance('panelAccountFilter');
    AcctMulti.enhance('anaAccountFilter');
    AcctMulti.enhance('aslAccountFilter', { onChange: () => renderAslCampaignsTable() });
    AcctMulti.enhance('topAdsAccountFilter');
    AcctMulti.enhance('topAdSetsTgtAcctFilter', { onChange: () => renderTopAdSetsDeployCampaigns() });
    AcctMulti.enhance('geoCleanupAccountFilter');
    AcctMulti.enhance('dupAdsetAccountFilter');
    AcctMulti.enhance('trimAdsAccountFilter');
    AcctMulti.enhance('trimAdsetsAccountFilter');
    AcctMulti.enhance('cleanupQuotaAccount');
    AcctMulti.enhance('toolQuotaAccount');
    AcctMulti.enhance('topAdsAutoAcctFilter', { onChange: () => saveTopAdsAutoScanConfig() });
    AcctMulti.enhance('dbAcctFilter');
    AcctMulti.enhance('pusherSchedAccounts', {
      onChange: () => {
        const accts = AcctMulti.list('pusherSchedAccounts').filter(x => x !== 'ALL');
        AcctMulti.set('ruleCardAcct-pusherAuto', accts, true);
        AcctMulti.set('paAccounts', accts, true);
      }
    });
    const ruleDrawerMap = {
      autoApply: 'aaAccounts',
      budgetAuto: 'baAccounts',
      shopifyOrderScale: 'soAccounts',
      nightlyCut: 'ncAccounts',
      highSpendCut: 'hsAccounts',
      salesCut: 'scAccounts',
      pusherAuto: 'paAccounts'
    };
    Object.entries(ruleDrawerMap).forEach(([which, drawerId]) => {
      AcctMulti.enhance(`ruleCardAcct-${which}`, { onChange: () => saveAutoRuleAccounts(which, `ruleCardAcct-${which}`) });
      AcctMulti.enhance(drawerId);
    });
    AcctMulti.enhance('ageAcctFilter', { onChange: () => { saveUserPrefs({ ageAcctFilter: AcctMulti.list('ageAcctFilter') }); onAgeFilterChange(); } });
    AcctMulti.enhance('dailyCounterAcctSelect', { onChange: () => fetchDailyCounters({}) });
    AcctMulti.enhance('panelCounterAcctSelect', { onChange: () => { const sel = AcctMulti.list('panelCounterAcctSelect'); if (window.AcctMulti) AcctMulti.set('dailyCounterAcctSelect', sel, true); fetchDailyCounters({ account: sel.includes('ALL') ? 'ALL' : sel.join(',') }); } });
    AcctMulti.enhance('autoLogAccountFilter', { onChange: () => renderAutomationLogs() });
    AcctMulti.enhance('anaLogAccountFilter', { onChange: () => renderAnalyzerLogs() });
    AcctMulti.enhance('panelLogAccountFilter', { onChange: () => renderPanelEditLogs() });
    [
      'panelAccountFilter', 'anaAccountFilter', 'aslAccountFilter', 'topAdsAccountFilter',
      'topAdSetsTgtAcctFilter', 'topDeployTgtAcctFilter', 'geoCleanupAccountFilter', 'dupAdsetAccountFilter',
      'trimAdsAccountFilter', 'trimAdsetsAccountFilter', 'cleanupQuotaAccount', 'toolQuotaAccount',
      'ageAcctFilter', 'dailyCounterAcctSelect', 'panelCounterAcctSelect',
      'autoLogAccountFilter', 'anaLogAccountFilter', 'panelLogAccountFilter',
      'topAdsAutoAcctFilter', 'pusherSchedAccounts', ...ruleAcctIds
    ].forEach(id => AcctMulti.refresh(id));
  }
  if (window.CampMulti) {
    CampMulti.enhance('panelCampFilter', { onChange: () => renderPanelTable(), allLabel: 'All Campaigns' });
    CampMulti.enhance('anaCampFilter', { onChange: () => renderAnalyzerTable(), allLabel: 'All Campaigns' });
    CampMulti.enhance('geoCleanupCampFilter', { onChange: () => renderGeoCleanupTable(), allLabel: 'All Campaigns' });
    CampMulti.enhance('dupAdsetCampFilter', { onChange: () => renderDupAdsetCleanupTable(), allLabel: 'All Campaigns' });
    CampMulti.enhance('trimAdsCampFilter', { onChange: () => renderTrimAdsCleanupTable(), allLabel: 'All Campaigns' });
    CampMulti.enhance('trimAdsetsCampFilter', { onChange: () => renderTrimAdsetsCleanupTable(), allLabel: 'All Campaigns' });
  }
  if (window.StateMulti) {
    StateMulti.enhance('panelStateFilter', { onChange: () => renderPanelTable(), allLabel: 'All States' });
    StateMulti.enhance('anaStateFilter', { onChange: () => { STATE.analyzerStateFilter = 'ALL'; renderAnalyzerFilterChips(); renderAnalyzerTable(); }, allLabel: 'All States' });
    StateMulti.enhance('aslStateFilter', { onChange: () => renderAslCampaignsTable(), allLabel: 'All States' });
    StateMulti.enhance('topAdsMainStateFilter', { onChange: () => renderTopAdsCurrentLever(), allLabel: 'All States' });
    StateMulti.enhance('topAdsSrcState', { onChange: () => renderTopAdsLeverState(), allLabel: 'All Source States' });
    StateMulti.enhance('topAdsTgtState', { onChange: () => renderTopAdsLeverState(), allLabel: 'All Other States' });
    StateMulti.enhance('topAdSetsTgtStateFilter', { onChange: () => renderTopAdSetsDeployCampaigns(), allLabel: 'All States' });
    StateMulti.enhance('noSpendStateFilter', { onChange: () => renderNoSpendTable(), allLabel: 'All States' });
  }
  preserveSelect('aslState', fStateHtml, STATE.states.includes('APTS') ? 'APTS' : '');
  if (window.LocMulti) {
    LocMulti.enhance('fState');
    LocMulti.enhance('aslState', { onChange: () => { if (typeof renderAslAdSets === 'function') renderAslAdSets(); } });
    LocMulti.enhance('fExcludeState', { emptyLabel: 'None excluded (optional)' });
    LocMulti.enhance('aslExcludeState', { emptyLabel: 'None excluded (optional)' });
    ['fState', 'aslState', 'fExcludeState', 'aslExcludeState'].forEach(id => LocMulti.refresh(id));
  }
  preserveSelect('aslIG', igHtml);
  if (window.IgMulti) {
    IgMulti.enhance('fIG');
    IgMulti.enhance('aslIG', { compact: true });
    IgMulti.refresh('fIG');
    IgMulti.refresh('aslIG');
  }
  const allVrNames = Array.from(new Set(['None', ...STATE.accounts.flatMap(a => Array.isArray(a.valueRules) ? a.valueRules : [])]));
  preserveSelect('aslValueRule', allVrNames.map(r => `<option value="${esc(r)}">${esc(r)}</option>`).join(''), 'None');

  const exclList = document.getElementById('excludeLocSuggestions');
  if (exclList) {
    const cityDefaults = ['Hyderabad', 'Mumbai', 'Delhi', 'Bengaluru', 'Chennai', 'Kolkata', 'Pune', 'Ahmedabad'];
    const allLocNames = Array.from(new Set([...cityDefaults, ...STATE.locations.map(l => l.name)]));
    exclList.innerHTML = allLocNames.map(n => `<option value="${esc(n)}">`).join('');
  }

  onBuilderAccountChange();
  onBuilderStateChange();
  onBuilderIGChange();
  onBuilderCampCountChange();
  renderBuilderMultiAcctUi();
  renderBuilderMultiStateUi();
  if (typeof populateBaseGroupDropdowns === 'function') populateBaseGroupDropdowns();
  if (typeof initQuickLaunchCommandBar === 'function') initQuickLaunchCommandBar();
}

function mountGeoPickers() {
  if (!window.GeoPicker) return;
  if (document.getElementById('fGeoPicker')) GeoPicker.mount('fGeoPicker', {
    getAccount: () => document.getElementById('fAccount')?.value || '',
    getBase: () => ({ include: document.getElementById('fState')?.value || '', exclude: (document.getElementById('fExcludeState')?.value || '').trim() })
  });
  if (document.getElementById('aslGeoPicker')) GeoPicker.mount('aslGeoPicker', {
    onlyLabel: 'Use ONLY these places (ignore Fallback State). With "Inherit" ticked, included places always replace the copied location.',
    getAccount: () => '',
    getBase: () => ({ include: document.getElementById('aslInheritTargeting')?.checked ? '' : (document.getElementById('aslState')?.value || ''), exclude: (document.getElementById('aslExcludeState')?.value || '').trim() })
  });
}
document.addEventListener('DOMContentLoaded', mountGeoPickers);

function switchMode(mode) {
  STATE.activeMode = mode;
  setUserLocal('studio_mode', mode);
  saveUserPrefs({ activeMode: mode });
  ['launch', 'panel', 'analyzer', 'topads', 'rules', 'tools', 'pin', 'logs', 'basegroups', 'counters', 'dbperf'].forEach(m => {
    const el = document.getElementById(`view-${m}`);
    if (el) el.classList.toggle('hidden', m !== mode);
    const btn = document.getElementById(`modeBtn-${m}`);
    if (!btn) return;
    if (m === mode) {
      btn.className = 'mode-btn px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition bg-white text-slate-900 shadow-sm';
    } else {
      btn.className = 'mode-btn px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition text-slate-600 hover:text-slate-900';
    }
  });
  if (mode === 'panel') renderPanelTable();
  if ((mode === 'rules' || mode === 'analyzer') && STATE._rulesDirty) {
    STATE._rulesDirty = false;
    loadRulesState().catch(() => { });
  }
  if (mode === 'analyzer') { loadAnalyzerCheckpoint().catch(() => { }); loadTopAdsCheckpoints().catch(() => { }); }
  if (mode === 'topads') initTopAdsDefaults();
  if (mode === 'logs' && typeof initActivityLogsView === 'function') initActivityLogsView();
  if (mode === 'pin' && typeof initPinCampaignsView === 'function') initPinCampaignsView();
  if (mode === 'basegroups' && typeof initBaseGroupsView === 'function') initBaseGroupsView();
  if (mode === 'counters' && typeof initCountersPanelView === 'function') initCountersPanelView();
  if (mode === 'dbperf' && typeof initDbPerfView === 'function') initDbPerfView();
  lucide.createIcons();
}

async function stopMyActiveJobs() {
  try {
    await api('/api/stop', { method: 'POST', body: JSON.stringify({}) });
    appendLog('Stop signal sent for your active jobs.', 'warn');
  } catch (e) { showErrorBanner(e.message); }
}

// ══════════════════════════════════════════════════════════════════════════════
// MODE 1: LAUNCH STUDIO & ATOMIC MULTI-USER QUEUE
// ══════════════════════════════════════════════════════════════════════════════
function isAcctPartnerOn(acct) {
  return !!(acct && (acct.partner === true || acct.partner === 'always_on' || String(acct.partner || '').toLowerCase() === 'on'));
}

function syncPartnershipControlForAccount(acct, preferredVal = null) {
  const pSel = document.getElementById('fPartnership');
  if (!pSel || !acct) return;
  const isConfigOn = isAcctPartnerOn(acct);
  const optOn = Array.from(pSel.options).find(o => o.value === 'ON');
  if (optOn) {
    optOn.disabled = !isConfigOn;
    optOn.textContent = isConfigOn ? 'ON (Sponsor Partnership)' : 'ON (OFF in Account Config)';
  }
  if (!isConfigOn) {
    pSel.value = 'OFF';
  } else if (preferredVal === 'OFF') {
    pSel.value = 'OFF';
  } else {
    pSel.value = 'ON';
  }
  STATE.lastBuilderAccount = acct.name;
}

function onBuilderAccountChange(opts = {}) {
  const acct = STATE.accountMap[document.getElementById('fAccount').value];
  if (!acct) return;
  const acctChanged = STATE.lastBuilderAccount !== acct.name;
  const forceUrl = !!(opts && opts.forceUrl);
  const curProd = document.getElementById('fProduct')?.value || 'AT';
  const isConfigOn = isAcctPartnerOn(acct);
  const partnerLbl = isConfigOn ? 'Partnership ON' : 'Partnership OFF (Direct)';
  document.getElementById('fAccountPixelHint').textContent = `Page: ${acct.page || 'Auto'} · Pixel: ${acct.pixel || 'Auto'} · ${partnerLbl}`;
  const keepDupUrl = !!(STATE.duplicatingMode && document.getElementById('fDupKeepUrl')?.checked);
  const urlInput = document.getElementById('fDestUrl');
  if (!STATE.editingQueueId) {
    if (!keepDupUrl && (acctChanged || forceUrl || !(urlInput && urlInput.value.trim()))) {
      if (urlInput) urlInput.value = getAcctDestUrl(acct, curProd);
      const badge = document.getElementById('urlVerifyBadge');
      if (badge) badge.textContent = '';
    }
    const prefPartnership = (STATE.duplicatingMode && !acctChanged) ? document.getElementById('fPartnership')?.value : null;
    syncPartnershipControlForAccount(acct, prefPartnership);
    if (STATE.duplicatingMode && acctChanged) {
      const prod = document.getElementById('fProduct')?.value || 'AT';
      const state = document.getElementById('fState')?.value || 'APTS';
      const ig = document.getElementById('fIG')?.value || '';
      const mode = document.getElementById('fBudgetMode')?.value || 'ABO';
      const curNum = document.getElementById('fCampNum')?.value || 'Camp 1';
      document.getElementById('fCampNum').value = nextCampNumOption(acct.name, prod, state, ig, mode, curNum);
    }
  } else {
    syncPartnershipControlForAccount(acct, document.getElementById('fPartnership')?.value);
  }
  const vrSel = document.getElementById('fValueRule');
  const prevRule = vrSel.value;
  const rules = acct.valueRules || ['None'];
  vrSel.innerHTML = rules.map(r => `<option value="${esc(r)}">${esc(r)}</option>`).join('');
  if (prevRule && rules.includes(prevRule)) vrSel.value = prevRule;
  if (STATE.builderMultiMode && !STATE.builderMultiAccounts.includes(acct.name)) {
    STATE.builderMultiAccounts = [acct.name, ...STATE.builderMultiAccounts];
  }
  updateBuilderDestUrlHint();
  renderBuilderMultiAcctUi();
  updateNamePreview();
}

function getAcctDestUrl(acct, prod = 'AT') {
  if (!acct) return '';
  const p = String(prod || 'AT').trim().toUpperCase();
  const mt = String(acct.mtDestUrl || '').trim();
  if (p === 'MT' && mt) return mt;
  return String(acct.destUrl || '').trim();
}

function updateBuilderDestUrlHint() {
  const el = document.getElementById('fDestUrlProductHint');
  if (!el) return;
  const acctName = document.getElementById('fAccount')?.value;
  const acct = STATE.accountMap[acctName];
  const prod = String(document.getElementById('fProduct')?.value || 'AT').toUpperCase();
  if (!acct) { el.textContent = ''; return; }
  const mtUrl = String(acct.mtDestUrl || '').trim();
  if (prod === 'MT') {
    el.className = `mt-1 text-[11px] font-medium ${mtUrl ? 'text-amber-700' : 'text-slate-400'}`;
    el.textContent = mtUrl ? `Using MT URL from Settings (${acct.name})` : `No MT URL set in Settings for ${acct.name} — using AT URL`;
  } else if (prod === 'BOTH') {
    el.className = `mt-1 text-[11px] font-medium ${mtUrl ? 'text-indigo-700' : 'text-slate-400'}`;
    el.textContent = mtUrl ? `AT ads → AT URL · MT ads → ${mtUrl}` : `No MT URL set in Settings for ${acct.name} — both AT & MT use AT URL`;
  } else {
    el.className = 'mt-1 text-[11px] text-slate-500';
    el.textContent = '';
  }
}

function updateAslDestUrlHint() {
  const el = document.getElementById('aslDestUrlProductHint');
  if (!el) return;
  const prod = String(document.getElementById('aslProduct')?.value || 'AT').toUpperCase();
  if (prod === 'MT') {
    el.className = 'mt-0.5 text-[10px] font-medium text-amber-700';
    el.textContent = 'Blank = each account MT URL (from Settings)';
  } else if (prod === 'BOTH') {
    el.className = 'mt-0.5 text-[10px] font-medium text-indigo-700';
    el.textContent = 'Blank = AT URL for AT ads · MT URL for MT ads';
  } else {
    el.className = 'mt-0.5 text-[10px] text-slate-400';
    el.textContent = '';
  }
}

function getOrInitAccountOverride(storeObj, acctName, defaults = {}) {
  const acct = STATE.accountMap[acctName];
  if (!acct) return null;
  const rules = Array.isArray(acct.valueRules) && acct.valueRules.length ? acct.valueRules : ['None'];
  const defAcctUrl = getAcctDestUrl(acct, defaults.product || 'AT');
  if (!storeObj[acctName]) {
    const defVr = defaults.valueRule && rules.includes(defaults.valueRule) ? defaults.valueRule : rules[0];
    const defPartner = defaults.partnership !== undefined
      ? defaults.partnership
      : (isAcctPartnerOn(acct) ? 'ON' : 'OFF');
    storeObj[acctName] = {
      destUrl: defaults.keepUrl && defaults.destUrl ? defaults.destUrl : (defAcctUrl || defaults.destUrl || ''),
      valueRule: defVr,
      budget: defaults.budget !== undefined ? defaults.budget : 500,
      bid: defaults.bid !== undefined ? defaults.bid : 120,
      partnership: defPartner,
      _budgetManual: false,
      _bidManual: false,
      _urlManual: false
    };
  } else {
    const cur = storeObj[acctName];
    if (!rules.includes(cur.valueRule)) cur.valueRule = rules[0];
    if (defaults.syncUrlIfAuto && !cur._urlManual) {
      cur.destUrl = (defaults.keepUrl && defaults.destUrl) ? defaults.destUrl : (defAcctUrl || defaults.destUrl || '');
    }
    if (defaults.syncBudgetIfAuto && !cur._budgetManual && defaults.budget !== undefined) {
      cur.budget = defaults.budget;
    }
    if (defaults.syncBidIfAuto && !cur._bidManual && defaults.bid !== undefined) {
      cur.bid = defaults.bid;
    }
  }
  return storeObj[acctName];
}

function renderAccountConfigCard({
  acct,
  ov,
  scope,
  subtitle = '',
  product = 'AT',
  budgetDisabled = false,
  bidDisabled = false,
  bidIsRoas = false,
  budgetLabel = 'Budget (₹)',
  partnershipMode = 'ON_OFF',
  onChangeFn = ''
}) {
  if (!acct || !ov) return '';
  const rules = Array.isArray(acct.valueRules) && acct.valueRules.length ? acct.valueRules : ['None'];
  const vrOpts = rules.map(r => `<option value="${esc(r)}" ${ov.valueRule === r ? 'selected' : ''}>${esc(r)}</option>`).join('');
  const partnerOn = isAcctPartnerOn(acct);
  const partnerOpts = partnershipMode === 'CONFIG_ON_OFF'
    ? `<option value="CONFIG" ${ov.partnership === 'CONFIG' ? 'selected' : ''}>Auto (${partnerOn ? 'ON' : 'OFF'})</option>
       <option value="ON" ${ov.partnership === 'ON' ? 'selected' : ''} ${partnerOn ? '' : 'disabled'}>ON</option>
       <option value="OFF" ${ov.partnership === 'OFF' ? 'selected' : ''}>OFF</option>`
    : `<option value="ON" ${ov.partnership === 'ON' ? 'selected' : ''} ${partnerOn ? '' : 'disabled'}>ON${partnerOn ? '' : ' (OFF)'}</option>
       <option value="OFF" ${ov.partnership === 'OFF' ? 'selected' : ''}>OFF</option>`;
  const bidVal = bidDisabled ? 0 : (ov.bid ?? 0);
  const pUp = String(product || 'AT').toUpperCase();
  const acctProdUrl = getAcctDestUrl(acct, pUp);
  const urlLabel = pUp === 'MT' ? `MT URL (${acct.name})` : (pUp === 'BOTH' ? `AT URL (${acct.name})` : `Destination URL (${acct.name})`);
  const bothMtHint = pUp === 'BOTH'
    ? `<div class="text-[9px] truncate ${acct.mtDestUrl ? 'text-amber-700 font-medium' : 'text-slate-400'}">MT → ${esc(acct.mtDestUrl || '(Uses AT URL)')}</div>`
    : '';

  return `
    <div class="rounded-xl bg-white border border-indigo-200/80 p-2.5 space-y-2 shadow-xs">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <span class="px-2 py-0.5 rounded-md bg-indigo-600 text-white text-[11px] font-bold">${esc(acct.name)}</span>
          <span class="text-[10px] text-slate-500">${esc(subtitle || `Pixel: ${acct.pixel || 'Auto'} · ${partnerOn ? 'Partner ON' : 'Partner OFF'}`)}</span>
        </div>
        <div class="flex items-center gap-1.5 text-[10px]">
          <span class="text-slate-400 font-semibold">Partner:</span>
          <select onchange="${onChangeFn}('${esc(acct.name)}', 'partnership', this.value)" class="rounded-md border border-slate-300 bg-white px-1.5 py-0.5 text-[11px] font-semibold outline-none">${partnerOpts}</select>
        </div>
      </div>
      <div class="grid grid-cols-12 gap-1.5 items-end">
        <div class="col-span-5 sm:col-span-5">
          <label class="block text-[10px] font-semibold text-slate-600 mb-0.5">${esc(urlLabel)}</label>
          <input type="url" value="${esc(ov.destUrl || '')}" onchange="${onChangeFn}('${esc(acct.name)}', 'destUrl', this.value)" placeholder="${esc(acctProdUrl || 'https://...')}" class="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] outline-none focus:border-indigo-500" />
          ${bothMtHint}
        </div>
        <div class="col-span-3 sm:col-span-3">
          <label class="block text-[10px] font-semibold text-slate-600 mb-0.5">Value Rule</label>
          <select onchange="${onChangeFn}('${esc(acct.name)}', 'valueRule', this.value)" class="w-full rounded-lg border border-slate-300 bg-white px-1.5 py-1 text-[11px] font-semibold outline-none">${vrOpts}</select>
        </div>
        <div class="col-span-2 sm:col-span-2">
          <label class="block text-[10px] font-semibold text-slate-600 mb-0.5">${esc(budgetLabel)}</label>
          <input type="number" min="100" step="50" value="${esc(ov.budget)}" ${budgetDisabled ? 'disabled' : ''} onchange="${onChangeFn}('${esc(acct.name)}', 'budget', this.value)" class="w-full rounded-lg border border-slate-300 bg-white px-1.5 py-1 text-[11px] font-semibold outline-none disabled:bg-slate-100 disabled:text-slate-400" />
        </div>
        <div class="col-span-2 sm:col-span-2">
          <label class="block text-[10px] font-semibold text-slate-600 mb-0.5">${bidIsRoas ? 'ROAS goal (×)' : 'Bid (₹)'}</label>
          <input type="number" min="0" step="${bidIsRoas ? '0.1' : '5'}" value="${esc(bidVal)}" ${bidDisabled ? 'disabled' : ''} onchange="${onChangeFn}('${esc(acct.name)}', 'bid', this.value)" class="w-full rounded-lg border border-slate-300 bg-white px-1.5 py-1 text-[11px] font-semibold outline-none disabled:bg-slate-100 disabled:text-slate-400" />
        </div>
      </div>
    </div>`;
}

function getBuilderTargetAccountNames() {
  if (!STATE.editingQueueId && STATE.builderMultiMode) {
    const valid = (STATE.builderMultiAccounts || []).filter(n => !!STATE.accountMap[n]);
    if (valid.length) return valid;
  }
  const single = document.getElementById('fAccount')?.value;
  return single && STATE.accountMap[single] ? [single] : [];
}

function toggleBuilderMultiAccountMode(forceVal = null) {
  if (STATE.editingQueueId && forceVal !== false) {
    return showToast('Finish or cancel editing this staged item before using Multi-Account mode.', 'warn');
  }
  const next = forceVal !== null ? !!forceVal : !STATE.builderMultiMode;
  STATE.builderMultiMode = next;
  if (next) {
    const cur = document.getElementById('fAccount')?.value;
    if (!STATE.builderMultiAccounts.length && cur) {
      STATE.builderMultiAccounts = [cur];
    }
  }
  renderBuilderMultiAcctUi();
  updateNamePreview();
}

function selectBuilderMultiAccounts(preset) {
  if (preset === 'SINGLE') {
    toggleBuilderMultiAccountMode(false);
    return;
  }
  STATE.builderMultiMode = true;
  if (preset === 'MA') {
    STATE.builderMultiAccounts = STATE.accounts.filter(a => /^MA/i.test(a.name)).map(a => a.name);
  } else if (preset === 'FA') {
    STATE.builderMultiAccounts = STATE.accounts.filter(a => /^FA/i.test(a.name)).map(a => a.name);
  } else {
    STATE.builderMultiAccounts = STATE.accounts.map(a => a.name);
  }
  if (!STATE.builderMultiAccounts.length && STATE.accounts[0]) {
    STATE.builderMultiAccounts = [STATE.accounts[0].name];
  }
  renderBuilderMultiAcctUi();
  updateNamePreview();
}

function toggleBuilderMultiAccountPill(acctName) {
  const cur = new Set(STATE.builderMultiAccounts || []);
  if (cur.has(acctName)) {
    if (cur.size <= 1) {
      return showToast('Keep at least 1 account selected, or click "Single" to return to single-account mode.', 'info');
    }
    cur.delete(acctName);
  } else {
    cur.add(acctName);
  }
  STATE.builderMultiAccounts = STATE.accounts.map(a => a.name).filter(n => cur.has(n));
  renderBuilderMultiAcctUi();
  updateNamePreview();
}

function updateBuilderAcctOverride(acctName, field, rawVal) {
  const ov = getOrInitAccountOverride(STATE.builderAccountOverrides, acctName, {
    product: document.getElementById('fProduct')?.value || 'AT',
    budget: parseFloat(document.getElementById('fBudget')?.value) || 500,
    bid: parseFloat(document.getElementById('fBid')?.value) || 120,
    valueRule: document.getElementById('fValueRule')?.value || 'None'
  });
  if (!ov) return;
  if (field === 'destUrl') {
    ov.destUrl = String(rawVal || '').trim();
    ov._urlManual = true;
  } else if (field === 'valueRule') {
    ov.valueRule = String(rawVal || 'None');
  } else if (field === 'budget') {
    ov.budget = parseFloat(rawVal) || 500;
    ov._budgetManual = true;
  } else if (field === 'bid') {
    ov.bid = parseFloat(rawVal) || 0;
    ov._bidManual = true;
  } else if (field === 'partnership') {
    const acct = STATE.accountMap[acctName];
    ov.partnership = isAcctPartnerOn(acct) ? String(rawVal || 'OFF') : 'OFF';
  }
}

function onBuilderGlobalBudgetOrBidChange(which) {
  const budget = parseFloat(document.getElementById('fBudget')?.value) || 500;
  const bid = parseFloat(document.getElementById('fBid')?.value) || 0;
  for (const acctName of Object.keys(STATE.builderAccountOverrides || {})) {
    const ov = STATE.builderAccountOverrides[acctName];
    if (!ov) continue;
    if (which === 'budget' && !ov._budgetManual) ov.budget = budget;
    if (which === 'bid' && !ov._bidManual) ov.bid = bid;
  }
  if (STATE.builderMultiMode) renderBuilderMultiAcctUi();
  updateNamePreview();
}

function renderBuilderMultiAcctUi() {
  const wrap = document.getElementById('builderMultiAcctWrap');
  const btn = document.getElementById('btnToggleMultiAcct');
  const pillsEl = document.getElementById('builderMultiAcctPills');
  const rowsEl = document.getElementById('builderMultiAcctConfigRows');
  const fAcctEl = document.getElementById('fAccount');
  if (!wrap || !pillsEl || !rowsEl) return;

  const isMulti = !!(STATE.builderMultiMode && !STATE.editingQueueId);
  wrap.classList.toggle('hidden', !isMulti);
  if (fAcctEl) fAcctEl.disabled = isMulti;
  if (btn) {
    btn.textContent = isMulti ? `Multi-Account (${(STATE.builderMultiAccounts || []).length})` : '+ Multi-Account';
    btn.className = isMulti
      ? 'px-2 py-0.5 rounded-md text-[10px] font-bold bg-indigo-600 text-white border border-indigo-600 hover:bg-indigo-700 transition'
      : 'px-2 py-0.5 rounded-md text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100 transition';
  }
  if (!isMulti) return;

  const selectedSet = new Set(STATE.builderMultiAccounts || []);
  pillsEl.innerHTML = STATE.accounts.map(a => {
    const on = selectedSet.has(a.name);
    return `<button type="button" onclick="toggleBuilderMultiAccountPill('${esc(a.name)}')" class="px-2.5 py-1 rounded-lg text-[11px] font-bold border transition ${on ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs' : 'bg-white text-slate-600 border-slate-300 hover:border-indigo-300'}">${esc(a.name)}</button>`;
  }).join('');

  const curProd = document.getElementById('fProduct')?.value || 'AT';
  const defBudget = parseFloat(document.getElementById('fBudget')?.value) || 500;
  const defBid = parseFloat(document.getElementById('fBid')?.value) || 120;
  const defVr = document.getElementById('fValueRule')?.value || 'None';
  const bidDisabled = (document.getElementById('fBidStrategy')?.value || '') === 'Highest Volume';
  const bidIsRoas = (document.getElementById('fBidStrategy')?.value || '') === 'ROAS';

  const selectedAccts = STATE.accounts.filter(a => selectedSet.has(a.name));
  rowsEl.innerHTML = selectedAccts.map(acct => {
    const ov = getOrInitAccountOverride(STATE.builderAccountOverrides, acct.name, {
      product: curProd,
      budget: defBudget,
      bid: defBid,
      valueRule: defVr,
      syncUrlIfAuto: true
    });
    return renderAccountConfigCard({
      acct,
      ov,
      scope: 'builder',
      product: curProd,
      bidDisabled,
      bidIsRoas: typeof bidIsRoas !== 'undefined' ? bidIsRoas : false,
      budgetLabel: 'Budget (₹)',
      partnershipMode: 'ON_OFF',
      onChangeFn: 'updateBuilderAcctOverride'
    });
  }).join('');
}

function classifyLocCategory(loc) {
  if (!loc) return 'CLUSTER';
  const name = String(loc.name || '');
  if (/pin\s*codes?\b/i.test(name)) return 'PIN';
  if (String(loc.kind || '').toLowerCase() === 'state') return 'STATE';
  return 'CLUSTER';
}

function getBuilderTargetStates() {
  if (!STATE.editingQueueId && STATE.builderMultiStateMode) {
    const valid = Array.from(new Set((STATE.builderMultiStates || []).filter(n => !!STATE.locMap[n])));
    if (valid.length) return valid;
  }
  const single = document.getElementById('fState')?.value;
  return single ? [single] : [];
}

function toggleBuilderMultiStateMode(forceVal = null) {
  if (STATE.editingQueueId && forceVal !== false) {
    return showToast('Finish or cancel editing this staged item before using Multi-State / Cluster mode.', 'warn');
  }
  const next = forceVal !== null ? !!forceVal : !STATE.builderMultiStateMode;
  STATE.builderMultiStateMode = next;
  if (next) {
    const cur = document.getElementById('fState')?.value;
    if (!(STATE.builderMultiStates || []).length && cur && STATE.locMap[cur]) {
      STATE.builderMultiStates = [cur];
    }
  }
  renderBuilderMultiStateUi();
  updateNamePreview();
}

function setBuilderMultiStateFilter(filter) {
  STATE.builderMultiStateFilter = ['ALL', 'CLUSTER', 'STATE', 'PIN'].includes(filter) ? filter : 'ALL';
  renderBuilderMultiStateUi();
}

function onBuilderMultiStateSearch(val) {
  STATE.builderMultiStateSearch = String(val || '');
  renderBuilderMultiStateUi();
}

function getFilteredBuilderMultiLocs() {
  const filter = STATE.builderMultiStateFilter || 'ALL';
  const q = String(STATE.builderMultiStateSearch || '').trim().toLowerCase();
  return (STATE.locations || []).filter(loc => {
    const cat = classifyLocCategory(loc);
    if (filter !== 'ALL' && cat !== filter) return false;
    if (q) {
      const hay = `${loc.name || ''} ${loc.placesText || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function selectBuilderMultiStates(preset) {
  if (preset === 'SINGLE') {
    toggleBuilderMultiStateMode(false);
    return;
  }
  STATE.builderMultiStateMode = true;
  const allLocs = STATE.locations || [];
  let nextNames = [];
  if (preset === 'STATES') {
    nextNames = allLocs.filter(l => classifyLocCategory(l) === 'STATE').map(l => l.name);
  } else if (preset === 'CLUSTERS') {
    nextNames = allLocs.filter(l => classifyLocCategory(l) === 'CLUSTER').map(l => l.name);
  } else if (preset === 'PINS') {
    nextNames = allLocs.filter(l => classifyLocCategory(l) === 'PIN').map(l => l.name);
  } else if (preset === 'DELHI3') {
    nextNames = ['Delhi Main', 'Delhi UP', 'Delhi HR'].filter(n => !!STATE.locMap[n]);
  } else if (preset === 'SELECT_SHOWN') {
    const shown = getFilteredBuilderMultiLocs().map(l => l.name);
    const curSet = new Set(STATE.builderMultiStates || []);
    shown.forEach(n => curSet.add(n));
    nextNames = allLocs.map(l => l.name).filter(n => curSet.has(n));
  } else if (preset === 'RESET_ONE') {
    const cur = document.getElementById('fState')?.value;
    nextNames = (cur && STATE.locMap[cur]) ? [cur] : (allLocs[0] ? [allLocs[0].name] : []);
  }
  if (!nextNames.length && allLocs[0]) {
    nextNames = [allLocs[0].name];
  }
  STATE.builderMultiStates = Array.from(new Set(nextNames));
  renderBuilderMultiStateUi();
  updateNamePreview();
}

function toggleBuilderMultiStatePill(locName) {
  const cur = new Set(STATE.builderMultiStates || []);
  if (cur.has(locName)) {
    if (cur.size <= 1) {
      return showToast('Keep at least 1 state/cluster selected, or click "Single" to return to single-state mode.', 'info');
    }
    cur.delete(locName);
  } else {
    cur.add(locName);
  }
  STATE.builderMultiStates = (STATE.locations || []).map(l => l.name).filter(n => cur.has(n));
  renderBuilderMultiStateUi();
  updateNamePreview();
}

function renderBuilderMultiStateUi() {
  const wrap = document.getElementById('builderMultiStateWrap');
  const btn = document.getElementById('btnToggleMultiState');
  const pillsEl = document.getElementById('builderMultiStatePills');
  const chipsEl = document.getElementById('builderMultiStateSelectedChips');
  const fStateEl = document.getElementById('fState');
  if (!wrap || !pillsEl) return;

  const isMulti = !!(STATE.builderMultiStateMode && !STATE.editingQueueId);
  wrap.classList.toggle('hidden', !isMulti);
  if (fStateEl) {
    fStateEl.disabled = isMulti;
    const lmBtn = fStateEl.nextElementSibling && fStateEl.nextElementSibling.querySelector('[data-lm-btn]');
    if (lmBtn) {
      lmBtn.disabled = isMulti;
      lmBtn.classList.toggle('opacity-50', isMulti);
      lmBtn.classList.toggle('cursor-not-allowed', isMulti);
    }
  }
  const selCount = (STATE.builderMultiStates || []).filter(n => !!STATE.locMap[n]).length;
  if (btn) {
    btn.textContent = isMulti ? `Multi-State/Cluster (${selCount})` : '+ Multi-State / Cluster';
    btn.className = isMulti
      ? 'px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-600 text-white border border-emerald-600 hover:bg-emerald-700 transition'
      : 'px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 transition';
  }
  if (!isMulti) return;

  const filter = STATE.builderMultiStateFilter || 'ALL';
  const tabsWrap = document.getElementById('builderMultiStateFilterTabs');
  if (tabsWrap) {
    tabsWrap.querySelectorAll('button[data-msf]').forEach(tb => {
      const active = tb.getAttribute('data-msf') === filter;
      tb.className = active
        ? 'px-2 py-0.5 rounded-md bg-emerald-600 text-white'
        : 'px-2 py-0.5 rounded-md bg-white border border-emerald-200 text-emerald-800 hover:bg-emerald-100';
    });
  }
  const searchEl = document.getElementById('builderMultiStateSearch');
  if (searchEl && searchEl.value !== (STATE.builderMultiStateSearch || '')) {
    searchEl.value = STATE.builderMultiStateSearch || '';
  }

  const validSelected = (STATE.builderMultiStates || []).filter(n => !!STATE.locMap[n]);
  const selectedSet = new Set(validSelected);

  if (chipsEl) {
    chipsEl.innerHTML = `<span class="text-[10px] font-bold text-emerald-800 mr-1">Selected (${validSelected.length}):</span>` +
      validSelected.map(n => {
        const loc = STATE.locMap[n];
        const cat = classifyLocCategory(loc);
        const badgeCls = cat === 'PIN' ? 'bg-amber-100 text-amber-900 border-amber-300' : (cat === 'CLUSTER' ? 'bg-emerald-100 text-emerald-900 border-emerald-300' : 'bg-blue-100 text-blue-900 border-blue-300');
        return `<button type="button" onclick="toggleBuilderMultiStatePill('${esc(n)}')" title="Click to remove" class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border ${badgeCls} text-[10px] font-bold hover:opacity-80">${esc(n)} <span>✕</span></button>`;
      }).join('');
  }

  const visible = getFilteredBuilderMultiLocs();
  const clusters = visible.filter(l => classifyLocCategory(l) === 'CLUSTER');
  const states = visible.filter(l => classifyLocCategory(l) === 'STATE');
  const pins = visible.filter(l => classifyLocCategory(l) === 'PIN');

  const renderGroup = (title, items) => {
    if (!items.length) return '';
    return `
      <div>
        <div class="text-[10px] font-extrabold uppercase tracking-wide text-emerald-900/75 mb-1">${esc(title)} (${items.length})</div>
        <div class="flex flex-wrap gap-1.5">
          ${items.map(l => {
      const on = selectedSet.has(l.name);
      const pinCnt = l.zipCount != null ? l.zipCount : (l.geoItems || []).filter(g => g && g.type === 'zip').length;
      const sub = pinCnt ? `${pinCnt}p` : '';
      return `<button type="button" onclick="toggleBuilderMultiStatePill('${esc(l.name)}')" title="${esc(l.placesText || l.name)}" class="px-2 py-1 rounded-lg text-[11px] font-semibold border transition ${on ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs' : 'bg-white text-slate-700 border-slate-300 hover:border-emerald-400'}">${esc(l.name)}${!l.builtIn ? ' ★' : ''}${sub ? ` <span class="opacity-75 text-[9px]">(${sub})</span>` : ''}</button>`;
    }).join('')}
        </div>
      </div>`;
  };

  const htmlParts = [
    renderGroup('Clusters & Custom Regions', clusters),
    renderGroup('States', states),
    renderGroup('Pin Code Clusters', pins)
  ].filter(Boolean);

  pillsEl.innerHTML = htmlParts.length
    ? htmlParts.join('')
    : '<p class="text-[11px] text-slate-500 py-2">No saved States or Clusters match your filter/search.</p>';
}

function langsCacheKey(product, offer) {
  return `${String(product || 'AT').toUpperCase()}::${String(offer || '').trim()}`;
}

function syncRowsWithOfferLangs(product, offer, langs) {
  const p = String(product || 'AT').toUpperCase();
  const o = String(offer || '').trim();
  const list = Array.isArray(langs) ? langs : [];
  let builderChanged = false;
  STATE.builderAdSets.forEach(as => {
    if (String(as.product || '').toUpperCase() === p && String(as.offer || '').trim() === o) {
      if (as.mediaSource === 'local') return;
      const match = list.find(l => l.toLowerCase() === String(as.lang || '').trim().toLowerCase());
      const next = match || (list[0] || '');
      if (as.lang !== next) {
        as.lang = next;
        builderChanged = true;
      }
    }
  });

  let anaChanged = false;
  (STATE.analyzerRows || []).forEach(r => {
    if (r.action === 'New Root' && String(r.product || '').toUpperCase() === p && String(r.newOffer || '').trim() === o) {
      const match = list.find(l => l.toLowerCase() === String(r.newLang || '').trim().toLowerCase());
      const next = match || (list[0] || '');
      if (r.newLang !== next) {
        r.newLang = next;
        anaChanged = true;
      }
    }
  });

  let aslChanged = false;
  (STATE.aslAdSets || []).forEach(as => {
    if (String(as.product || '').toUpperCase() === p && String(as.offer || '').trim() === o) {
      if (as.mediaSource === 'local') return;
      const match = list.find(l => l.toLowerCase() === String(as.lang || '').trim().toLowerCase());
      const next = match || (list[0] || '');
      if (as.lang !== next) {
        as.lang = next;
        aslChanged = true;
      }
    }
  });

  if (builderChanged || STATE.builderAdSets.some(as => String(as.product || '').toUpperCase() === p && String(as.offer || '').trim() === o)) {
    renderBuilderAdSets();
    updateNamePreview();
  }
  if (aslChanged || (STATE.aslAdSets || []).some(as => String(as.product || '').toUpperCase() === p && String(as.offer || '').trim() === o)) {
    if (typeof renderAslAdSets === 'function') renderAslAdSets();
  }
  if (anaChanged || (STATE.analyzerRows || []).some(r => r.action === 'New Root' && String(r.product || '').toUpperCase() === p && String(r.newOffer || '').trim() === o)) {
    renderAnalyzerTable();
  }
}

async function ensureLanguagesForOffer(product, offer, { forceRefresh = false } = {}) {
  const p = String(product || 'AT').toUpperCase();
  const o = String(offer || '').trim();
  if (!o) return [];
  const key = langsCacheKey(p, o);
  if (!forceRefresh && Array.isArray(STATE.langsByOfferCache[key])) {
    syncRowsWithOfferLangs(p, o, STATE.langsByOfferCache[key]);
    return STATE.langsByOfferCache[key];
  }
  if (!forceRefresh && STATE.langsPending[key]) {
    return STATE.langsPending[key];
  }
  const req = api(`/api/drive/languages?product=${encodeURIComponent(p)}&offer=${encodeURIComponent(o)}${forceRefresh ? '&refresh=1' : ''}`)
    .then(d => {
      const langs = Array.isArray(d && d.languages) ? d.languages : [];
      STATE.langsByOfferCache[key] = langs;
      delete STATE.langsPending[key];
      syncRowsWithOfferLangs(p, o, langs);
      return langs;
    })
    .catch(() => {
      delete STATE.langsPending[key];
      return Array.isArray(STATE.langsByOfferCache[key]) ? STATE.langsByOfferCache[key] : [];
    });
  STATE.langsPending[key] = req;
  return req;
}

async function onBuilderProductChange() {
  const prod = document.getElementById('fProduct').value;
  saveUserPrefs({ builderProduct: prod });
  const acct = STATE.accountMap[document.getElementById('fAccount')?.value];
  const urlInput = document.getElementById('fDestUrl');
  if (acct && urlInput && !STATE.editingQueueId) {
    const curVal = urlInput.value.trim();
    const normU = u => String(u || '').trim().replace(/\/+$/, '').toLowerCase();
    const isAutoAcctUrl = !curVal || normU(curVal) === normU(acct.destUrl) || (acct.mtDestUrl && normU(curVal) === normU(acct.mtDestUrl));
    if (isAutoAcctUrl) {
      urlInput.value = getAcctDestUrl(acct, prod);
      const badge = document.getElementById('urlVerifyBadge');
      if (badge) badge.textContent = '';
    }
  }
  updateBuilderDestUrlHint();
  if (STATE.builderMultiMode) renderBuilderMultiAcctUi();
  let offers = getOffersForProd(prod);
  STATE.builderAdSets.forEach(as => {
    as.product = prod;
    if (offers.length) {
      if (!offers.includes(as.offer)) as.offer = offers[0];
    } else {
      as.offer = '';
    }
    const cached = STATE.langsByOfferCache[langsCacheKey(prod, as.offer)];
    as.lang = Array.isArray(cached) ? (cached[0] || '') : '';
  });
  renderBuilderAdSets();
  updateNamePreview();
  try {
    const d = await api(`/api/drive/offers?product=${encodeURIComponent(prod)}&refresh=1`);
    if (d && Array.isArray(d.offers)) {
      STATE.offersByProduct[prod] = d.offers;
      const seenOffers = new Set();
      STATE.builderAdSets.forEach(as => {
        if (as.product === prod) {
          if (d.offers.length) {
            if (!d.offers.includes(as.offer)) {
              as.offer = d.offers[0];
              as.lang = '';
            }
          } else {
            as.offer = '';
            as.lang = '';
          }
          if (as.offer) seenOffers.add(as.offer);
        }
      });
      renderBuilderAdSets();
      updateNamePreview();
      seenOffers.forEach(o => ensureLanguagesForOffer(prod, o, { forceRefresh: true }));
    }
  } catch { }
}

// Ad set level naming intentionally omits state names (only Product, Root, Language, Series #)
function pinAdsetNameUi() {
  return '';
}

// auto name for a Camp Launch ad set row (before any manual edit)
const META_SUPPORTED_LANG_UI = {
  english: 'EN', hindi: 'HI', marathi: 'MR', telugu: 'TE', tamil: 'TA',
  kannada: 'KN', malayalam: 'ML', bengali: 'BN', gujarati: 'GU', punjabi: 'PA', urdu: 'UR'
};

function getMultiLangUiInfo(stateStr) {
  const s = String(stateStr || '').split('||')[0].trim().toLowerCase();
  const map = STATE.stateAllowedLangs || {};
  let raw = [];
  if (s && map[s]) {
    raw = map[s].slice();
  } else if (s && s !== 'unmapped' && s !== 'pan india') {
    const keys = Object.keys(map).filter(k => k !== 'up' && k !== 'mp' && k !== 'ncr' && s.includes(k)).sort((a, b) => b.length - a.length);
    const seen = new Set();
    keys.forEach(k => (map[k] || []).forEach(l => { if (!seen.has(l)) { seen.add(l); raw.push(l); } }));
  }
  if (!raw.length || raw.includes('*')) raw = ['hindi', 'english'];
  const active = [];
  const skipped = [];
  const tags = [];
  const seen = new Set();
  raw.forEach(l => {
    if (l === '*') return;
    const low = String(l).trim().toLowerCase();
    if (seen.has(low)) return;
    seen.add(low);
    const nice = low.charAt(0).toUpperCase() + low.slice(1);
    if (META_SUPPORTED_LANG_UI[low]) {
      active.push(nice);
      tags.push(META_SUPPORTED_LANG_UI[low]);
    } else {
      skipped.push(nice);
    }
  });
  return { active, skipped, tagsStr: tags.join('+') || 'MultiLang' };
}

function builderSeriesNumberForRow(as, list = STATE.builderAdSets) {
  if (!as || !Array.isArray(list)) return 1;
  const keyOf = x => `${x?.product || ''}::${x?.offer || ''}::${x?.mediaSource === 'multi_lang' ? 'ML' : (x?.lang || '')}`;
  const targetKey = keyOf(as);
  let seq = 0;
  for (const row of list) {
    if (keyOf(row) === targetKey) seq++;
    if (row === as) return Math.max(1, seq);
  }
  return 1;
}

function builderAutoAdsetName(as, stateStr) {
  const ser = builderSeriesNumberForRow(as);
  const pLbl = formatProdLabel(as && as.product);
  if (as && as.mediaSource === 'multi_lang') {
    const info = getMultiLangUiInfo(stateStr);
    return `${pLbl} ${as.offer} MultiLang (${info.tagsStr}) Series ${ser}`;
  }
  return [pLbl, as.offer, as.lang, `Series ${ser}`].filter(Boolean).join(' ');
}
function builderAdsetName(as, stateStr) {
  return (as.customName && as.customName.trim()) || builderAutoAdsetName(as, stateStr);
}
// auto name for an Ad Set Launch row (also Root + Lang + Series #, no state)
function aslPinAdsetName() {
  return '';
}
function aslAutoAdsetName(as, idx) {
  const prod = formatProdLabel(as && as.product);
  if (as && as.mediaSource === 'multi_lang') {
    const inherit = !!document.getElementById('aslInheritTargeting')?.checked;
    const stStr = inherit ? '' : (document.getElementById('aslState')?.value || '');
    const tag = stStr ? getMultiLangUiInfo(stStr).tagsStr : 'Multi';
    return [prod, as.offer, `MultiLang (${tag})`, `Series ${(idx || 0) + 1}`].filter(Boolean).join(' ');
  }
  return [prod, as.offer, as.lang, `Series ${(idx || 0) + 1}`].filter(Boolean).join(' ');
}
// editable ad set name box (blank or same as auto = keep following the auto name)
function adsetNameInputHtml(kind, idx, as, auto, disabled) {
  const custom = !!(as.customName && as.customName.trim());
  return `<div class="flex items-center gap-1">
      <input ${disabled ? 'disabled' : ''} type="text" value="${esc(custom ? as.customName : auto)}" title="Ad set name — type to change it"
        onchange="setRowAdsetName('${kind}', ${idx}, this.value)"
        class="flex-1 min-w-0 rounded-lg border ${custom ? 'border-amber-400 bg-amber-50' : 'border-slate-300 bg-white'} px-2 py-1 text-xs font-bold text-slate-800">
      ${custom && !disabled ? `<button type="button" onclick="setRowAdsetName('${kind}', ${idx}, '')" title="Back to the automatic name" class="px-1.5 py-1 rounded-lg bg-white border border-slate-300 text-[11px] font-semibold text-slate-600 shrink-0">↺ Auto</button>` : ''}
    </div>`;
}
function setRowAdsetName(kind, idx, val) {
  const list = kind === 'asl' ? STATE.aslAdSets : STATE.builderAdSets;
  const as = list && list[idx];
  if (!as) return;
  const auto = kind === 'asl' ? aslAutoAdsetName(as, idx) : builderAutoAdsetName(as, document.getElementById('fState').value);
  const v = String(val || '').replace(/\s+/g, ' ').trim();
  as.customName = (v && v !== auto) ? v : '';
  if (kind === 'asl') renderAslAdSets(); else { renderBuilderAdSets(); if (typeof updateNamePreview === 'function') updateNamePreview(); }
}

function locNameLabel(v) {
  return String(v || '').split('||').map(x => x.trim()).filter(Boolean).join(' + ');
}

function onBuilderStateChange() {
  const v = document.getElementById('fState').value;
  if (typeof renderBuilderAdSets === 'function') renderBuilderAdSets(); // auto ad set names follow the location
  const parts = String(v || '').split('||').map(x => x.trim()).filter(Boolean);
  const loc = STATE.locMap[v];
  const pinsOf = l => l ? (l.zipCount != null ? l.zipCount : (l.geoItems ? l.geoItems.filter(g => g.type === 'zip').length : 0)) : 0;
  document.getElementById('fStateDetailsHint').textContent = parts.length > 1
    ? `${parts.length} locations combined${(() => { const n = parts.reduce((a, p) => a + pinsOf(STATE.locMap[p]), 0); return n ? ` · ${n} pin codes` : ''; })()} — use "Verify with Meta" below to check they don't overlap`
    : (loc ? `${pinsOf(loc) ? pinsOf(loc) + ' pin codes · ' : ''}${loc.placesText} (${loc.radiusKm || 40}km)` : '');
  if (typeof populateBaseGroupDropdowns === 'function') populateBaseGroupDropdowns();
  updateNamePreview();
}

function onBuilderIGChange() {
  const val = String(document.getElementById('fIG')?.value || '').trim();
  const parts = val.split('+').map(s => s.trim()).filter(Boolean);
  const kws = [];
  const seenKw = new Set();
  for (const part of parts) {
    const ig = STATE.igMap[part]
      || Object.values(STATE.igMap || {}).find(x => String(x.name || '').toLowerCase() === part.toLowerCase());
    if (!ig) continue;
    for (const kw of igKeywordsToArray(ig.keywords)) {
      const kLow = kw.toLowerCase();
      if (!seenKw.has(kLow)) { seenKw.add(kLow); kws.push(kw); }
    }
  }
  const cntEl = document.getElementById('fIgKeywordCount');
  const prevEl = document.getElementById('fIgKeywordsPreview');
  if (cntEl) cntEl.textContent = kws.length ? `${kws.length} keywords${parts.length > 1 ? ` · ${parts.length} IGs` : ''}` : 'Broad';
  if (prevEl) prevEl.textContent = kws.length ? kws.join(', ') : 'Broad targeting (no interest restrictions).';
  updateNamePreview();
}

// Both ABO and CBO support "ROAS" bid strategy; with it, the Bid box becomes the ROAS goal
function onBudgetModeChange() {
  const sel = document.getElementById('fBidStrategy');
  if (sel && !Array.from(sel.options).some(o => o.value === 'ROAS')) {
    const o = document.createElement('option');
    o.value = 'ROAS';
    o.textContent = 'ROAS (Min ROAS goal)';
    sel.appendChild(o);
  }
  onBidStrategyChange();
  updateNamePreview();
}

function onBidStrategyChange() {
  const strat = document.getElementById('fBidStrategy').value;
  const bidEl = document.getElementById('fBid');
  const label = document.getElementById('fBidLabel');
  const wasRoas = bidEl.dataset.mode === 'roas';
  const isRoas = strat === 'ROAS';
  if (isRoas !== wasRoas) {
    // keep the ₹ bid and the ROAS goal separately, so switching back restores each
    if (isRoas) { bidEl.dataset.rupeeBid = bidEl.value; bidEl.value = bidEl.dataset.roasGoal || '1.2'; }
    else { bidEl.dataset.roasGoal = bidEl.value; bidEl.value = bidEl.dataset.rupeeBid || '120'; }
    bidEl.dataset.mode = isRoas ? 'roas' : 'rupee';
    // per-account rows follow the new unit
    for (const ov of Object.values(STATE.builderAccountOverrides || {})) if (ov) ov.bid = parseFloat(bidEl.value) || 0;
  }
  if (label) label.textContent = isRoas ? 'ROAS goal (×)' : 'Bid (₹)';
  bidEl.step = isRoas ? '0.1' : '5';
  bidEl.title = isRoas ? 'Minimum ROAS for the campaign, e.g. 1.2 = ₹1.20 back for every ₹1 spent. 0 = highest value, no floor.' : '';
  bidEl.disabled = strat === 'Highest Volume';
  if (bidEl.disabled) bidEl.value = 0;
  else if (!isRoas && Number(bidEl.value) === 0) bidEl.value = 120;
  if (STATE.builderMultiMode) renderBuilderMultiAcctUi();
  updateNamePreview();
}

function onDestUrlInput() {
  document.getElementById('urlVerifyBadge').textContent = '';
}

async function verifyBuilderUrl() {
  const url = document.getElementById('fDestUrl').value.trim();
  const badge = document.getElementById('urlVerifyBadge');
  badge.textContent = 'Checking URL...';
  try {
    const res = await api('/api/url/check', { method: 'POST', body: JSON.stringify({ url }) });
    badge.className = `mt-1 text-[11px] font-semibold ${res.ok ? 'text-emerald-600' : 'text-rose-600'}`;
    badge.textContent = (res.ok ? '✓ ' : '✗ ') + res.message;
  } catch (e) {
    badge.className = 'mt-1 text-[11px] text-rose-600';
    badge.textContent = e.message;
  }
}

async function rescanDriveQuick() {
  const btn = document.getElementById('btnQuickRescanDrive');
  btn.disabled = true;
  try {
    STATE.langsByOfferCache = {};
    STATE.langsPending = {};
    const d = await api('/api/drive/rescan', { method: 'POST', body: JSON.stringify({}) });
    STATE.offersByProduct = d.offersByProduct || STATE.offersByProduct;
    const toFetch = [];
    STATE.builderAdSets.forEach(as => {
      const list = getOffersForProd(as.product);
      if (as.mediaSource !== 'local' && list.length && !list.includes(as.offer)) {
        as.offer = list[0];
        as.lang = '';
      }
      if (as.offer) toFetch.push([as.product, as.offer]);
    });
    (STATE.analyzerRows || []).forEach(r => {
      if (r.action === 'New Root' && r.newOffer) toFetch.push([r.product, r.newOffer]);
    });
    renderBuilderAdSets();
    if (STATE.analyzerRows && STATE.analyzerRows.length) renderAnalyzerTable();
    const seen = new Set();
    await Promise.all(toFetch.map(([p, o]) => {
      const k = langsCacheKey(p, o);
      if (seen.has(k)) return Promise.resolve();
      seen.add(k);
      return ensureLanguagesForOffer(p, o, { forceRefresh: true });
    }));
    const atCnt = (STATE.offersByProduct.AT || []).length;
    const mtCnt = (STATE.offersByProduct.MT || []).length;
    showToast(`Drive folders synced: ${atCnt} AT roots, ${mtCnt} MT roots`, 'success');
    appendLog(`Drive folders rescanned (${atCnt} AT, ${mtCnt} MT).`, 'success');
  } catch (e) { showErrorBanner(e.message); }
  btn.disabled = false;
}

function parseClientAdNumbers(raw) {
  if (Array.isArray(raw)) {
    const seen = new Set();
    const out = [];
    for (const x of raw) {
      const n = parseInt(String(x || '').replace(/[^0-9]/g, ''), 10);
      if (Number.isFinite(n) && n > 0 && !seen.has(n)) {
        seen.add(n);
        out.push(n);
      }
    }
    return out;
  }
  const s = String(raw || '').trim();
  if (!s) return [];
  const seen = new Set();
  const out = [];
  for (const part of s.split(/[\s,;|\n]+/)) {
    const clean = part.replace(/^#+/, '').trim();
    if (!clean) continue;
    const rangeM = clean.match(/^(\d+)\s*-\s*(\d+)$/);
    if (rangeM) {
      const a = parseInt(rangeM[1], 10);
      const b = parseInt(rangeM[2], 10);
      if (a > 0 && b >= a && (b - a) <= 50) {
        for (let k = a; k <= b; k++) {
          if (!seen.has(k)) { seen.add(k); out.push(k); }
        }
        continue;
      }
    }
    const n = parseInt(clean, 10);
    if (Number.isFinite(n) && n > 0 && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

function addBuilderAdSet(preset = {}) {
  const prod = preset.product || document.getElementById('fProduct').value || 'AT';
  const offers = getOffersForProd(prod);
  const chosenOffer = preset.offer !== undefined ? preset.offer : (offers[0] || '');
  const cachedLangs = STATE.langsByOfferCache[langsCacheKey(prod, chosenOffer)];
  const chosenLang = preset.lang !== undefined
    ? preset.lang
    : (Array.isArray(cachedLangs) ? (cachedLangs[0] || '') : '');
  const adNums = parseClientAdNumbers(preset.driveAdNumbers || preset.driveAdNumbersText || '');
  STATE.builderAdSets.push({
    product: prod,
    offer: chosenOffer,
    lang: chosenLang,
    adsCount: adNums.length ? Math.min(50, adNums.length) : (preset.adsCount || 6),
    driveStartNum: adNums.length ? adNums[0] : (preset.driveStartNum || 1),
    driveAdNumbers: adNums,
    driveAdNumbersText: adNums.join(', '),
    mediaSource: preset.mediaSource || 'drive',
    localFiles: preset.localFiles || [],
    topAdIds: Array.isArray(preset.topAdIds) ? preset.topAdIds : [],
    maxCpt: preset.maxCpt || 250
  });
  document.getElementById('fAdsetCount').value = STATE.builderAdSets.length;
  renderBuilderAdSets();
  updateNamePreview();
  if (chosenOffer && (STATE.builderAdSets[STATE.builderAdSets.length - 1].mediaSource !== 'local')) {
    ensureLanguagesForOffer(prod, chosenOffer);
  }
}

function setBuilderAdSetCount(val) {
  const n = Math.max(1, Math.min(12, parseInt(val, 10) || 1));
  while (STATE.builderAdSets.length < n) addBuilderAdSet();
  if (STATE.builderAdSets.length > n) {
    STATE.builderAdSets = STATE.builderAdSets.slice(0, n);
    renderBuilderAdSets();
    updateNamePreview();
  }
}

function removeBuilderAdSet(idx) {
  if (STATE.builderAdSets.length <= 1) return;
  STATE.builderAdSets.splice(idx, 1);
  document.getElementById('fAdsetCount').value = STATE.builderAdSets.length;
  renderBuilderAdSets();
  updateNamePreview();
}

function updateBuilderAdSetField(idx, field, val) {
  const as = STATE.builderAdSets[idx];
  if (!as) return;
  if (field === 'driveAdNumbersText') {
    const nums = parseClientAdNumbers(val);
    as.driveAdNumbers = nums;
    as.driveAdNumbersText = nums.join(', ');
    if (nums.length) {
      as.adsCount = Math.min(50, nums.length);
      as.driveStartNum = nums[0];
    }
    renderBuilderAdSets();
    updateNamePreview();
    return;
  }
  as[field] = val;
  if (field === 'mediaSource' && val === 'multi_lang') {
    if (!as.multiLangMode) as.multiLangMode = 'auto';
    if (!as.adsCount || as.adsCount === 6) as.adsCount = 3;
  } else if (field === 'offer') {
    const cached = STATE.langsByOfferCache[langsCacheKey(as.product, val)];
    if (Array.isArray(cached)) {
      const match = cached.find(l => l.toLowerCase() === String(as.lang || '').trim().toLowerCase());
      as.lang = match || (cached[0] || '');
    } else {
      as.lang = '';
      ensureLanguagesForOffer(as.product, val);
    }
    renderBuilderAdSets();
  }
  updateNamePreview();
}

function renderBuilderAdSets() {
  const wrap = document.getElementById('builderAdSetsContainer');
  const locked = !!STATE.adsetsLocked;
  const disAttr = locked ? 'disabled' : '';
  const lockCls = locked ? 'opacity-75 bg-slate-100 cursor-not-allowed' : 'bg-white';
  const countCtrl = document.getElementById('builderAdsetCountControls');
  if (countCtrl) countCtrl.classList.toggle('hidden', locked);
  const curStateVal = document.getElementById('fState')?.value || '';
  const mlUi = getMultiLangUiInfo(curStateVal);

  wrap.innerHTML = STATE.builderAdSets.map((as, idx) => {
    let offers = getOffersForProd(as.product).slice();
    if (as.offer && !offers.includes(as.offer)) offers.unshift(as.offer);
    const offerOpts = offers.length
      ? offers.map(o => `<option value="${esc(o)}" ${o === as.offer ? 'selected' : ''}>${esc(o)}</option>`).join('')
      : '<option value="">No Drive folders</option>';

    const cKey = langsCacheKey(as.product, as.offer);
    const cachedLangs = STATE.langsByOfferCache[cKey];
    let langOpts = '';
    let langWarn = '';
    if (!as.offer) {
      langOpts = '<option value="">Select Root first</option>';
    } else if (cachedLangs === undefined) {
      if (as.mediaSource !== 'local') ensureLanguagesForOffer(as.product, as.offer);
      langOpts = as.lang
        ? `<option value="${esc(as.lang)}" selected>${esc(as.lang)}</option>`
        : '<option value="">Loading folders...</option>';
    } else if (!cachedLangs.length) {
      langOpts = '<option value="">No language folders</option>';
      if (as.mediaSource !== 'local') {
        langWarn = `<p class="text-[11px] text-amber-700 font-semibold">⚠ No language subfolders found inside "${esc(as.offer)}" in ${esc(as.product)} Drive.</p>`;
      }
    } else {
      langOpts = cachedLangs.map(l => `<option value="${esc(l)}" ${l === as.lang ? 'selected' : ''}>${esc(l)}</option>`).join('');
    }
    const src = as.mediaSource || 'drive';
    const pickedCnt = Array.isArray(as.topAdIds) ? as.topAdIds.length : 0;
    const mlMode = as.multiLangMode || 'auto';
    const adNumsList = parseClientAdNumbers(as.driveAdNumbers || as.driveAdNumbersText || '');
    const adNumsTxt = as.driveAdNumbersText !== undefined ? as.driveAdNumbersText : adNumsList.join(', ');
    const hasAdNums = adNumsList.length > 0;
    return `
      <div class="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 space-y-2 text-xs">
        <div class="flex flex-wrap items-center justify-between gap-1.5">
          <span class="font-bold text-slate-700">Ad Set ${idx + 1} ${locked ? '<span class="ml-1 px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700 text-[10px]">Locked</span>' : ''}</span>
          <div class="flex items-center gap-1 flex-wrap">
            ${!locked ? `<select onchange="updateBuilderAdSetField(${idx}, 'mediaSource', this.value); renderBuilderAdSets();" class="rounded-md border border-slate-300 bg-white px-1.5 py-0.5 text-[11px] font-semibold">
              <option value="drive" ${src === 'drive' ? 'selected' : ''}>Drive Start #</option>
              <option value="multi_lang" ${src === 'multi_lang' ? 'selected' : ''}>Multi-Lang (State)</option>
              <option value="top_ads" ${src === 'top_ads' ? 'selected' : ''}>Top Ads (&le; ₹${as.maxCpt || 250})</option>
              <option value="local" ${src === 'local' ? 'selected' : ''}>Local Files</option>
            </select>` : ''}
            ${(src === 'drive' || src === 'multi_lang') ? `<button type="button" onclick="previewAdSetDrive(${idx}, 'camp')" class="px-2 py-0.5 rounded-md bg-white border border-slate-200 text-[11px] font-semibold text-[#1877F2] hover:bg-blue-50">Preview</button>` : ''}
            ${!locked ? `<button type="button" onclick="useBestAdsForRow('camp', ${idx})" class="px-2 py-0.5 rounded-md bg-amber-50 border border-amber-300 text-[11px] font-bold text-amber-800 hover:bg-amber-100" title="Fetch best winning ads from cached 7-day Top Ads">⭐ Best</button>` : ''}
            ${src === 'top_ads' ? `<button type="button" onclick="openPickTopAdsModal('camp', ${idx})" class="px-2 py-0.5 rounded-md bg-rose-50 border border-rose-200 text-[11px] font-semibold text-rose-700 hover:bg-rose-100">Pick Top Ads (${pickedCnt || 'Auto'}${pickedCnt && (Number(as.adsCount) || 0) > pickedCnt ? ` + ${Number(as.adsCount) - pickedCnt} Drive` : ''})</button>` : ''}
            ${!locked ? `<label class="px-2 py-0.5 rounded-md bg-white border border-slate-200 text-[11px] font-semibold text-slate-600 cursor-pointer hover:bg-slate-100">
              Upload<input type="file" multiple accept="image/*,video/*" class="hidden" onchange="uploadLocalAdSetFiles(${idx}, this.files)" />
            </label>` : ''}
            ${(!locked && STATE.builderAdSets.length > 1) ? `<button type="button" onclick="removeBuilderAdSet(${idx})" class="text-rose-500 hover:text-rose-700 font-bold px-1">✕</button>` : ''}
          </div>
        </div>
        ${adsetNameInputHtml('camp', idx, as, builderAutoAdsetName(as, curStateVal), locked)}
        <div class="grid grid-cols-12 gap-1.5 items-center">
          <select ${disAttr} onchange="updateBuilderAdSetField(${idx}, 'offer', this.value)" class="col-span-4 rounded-lg border border-slate-300 ${lockCls} px-2 py-1 font-medium">${offerOpts}</select>
          ${src === 'multi_lang'
        ? `<select ${disAttr} onchange="updateBuilderAdSetField(${idx}, 'multiLangMode', this.value)" title="Multi-Language pairing across Drive folders" class="col-span-3 rounded-lg border border-indigo-300 ${lockCls} px-1.5 py-1 font-semibold text-indigo-800">
                <option value="auto" ${mlMode === 'auto' ? 'selected' : ''}>Match # → Order</option>
                <option value="strict_num" ${mlMode === 'strict_num' ? 'selected' : ''}>Exact # Only</option>
              </select>`
        : `<select ${disAttr} onchange="updateBuilderAdSetField(${idx}, 'lang', this.value)" class="col-span-3 rounded-lg border border-slate-300 ${lockCls} px-2 py-1 font-medium">${langOpts}</select>`}
          <div class="col-span-3 flex items-center gap-1">
            <input ${disAttr} type="number" min="1" max="50" value="${as.adsCount}" onchange="updateBuilderAdSetField(${idx}, 'adsCount', Number(this.value))" title="Max Ads count" class="w-full rounded-lg border border-slate-300 ${lockCls} px-1.5 py-1 text-center font-semibold" />
            ${!locked ? `<button type="button" onclick="setRowMaxAds('camp', ${idx})" title="Set to maximum available" class="px-1.5 py-1 rounded-lg bg-slate-200 hover:bg-slate-300 text-[10px] font-bold shrink-0">Max</button>` : ''}
          </div>
          ${src === 'top_ads'
        ? `<input ${disAttr} type="number" min="10" step="10" value="${as.maxCpt || 250}" onchange="updateBuilderAdSetField(${idx}, 'maxCpt', Number(this.value)); renderBuilderAdSets();" title="Max CPT (₹)" class="col-span-2 rounded-lg border border-rose-300 ${lockCls} px-1.5 py-1 text-center font-semibold text-rose-700" />`
        : `<input ${disAttr || (hasAdNums ? 'disabled' : '')} type="number" min="1" value="${as.driveStartNum}" onchange="updateBuilderAdSetField(${idx}, 'driveStartNum', Number(this.value))" title="${hasAdNums ? 'Overridden by Ad #s below' : 'Start from Drive file #'}" class="col-span-2 rounded-lg border border-slate-300 ${hasAdNums ? 'opacity-50 bg-slate-100' : lockCls} px-1.5 py-1 text-center font-semibold" />`}
        </div>
        ${(src === 'drive' || src === 'multi_lang') ? `
        <div class="flex items-center gap-1.5">
          <span class="text-[10px] font-bold text-slate-500 uppercase shrink-0">Ad #s</span>
          <input ${disAttr} type="text" value="${esc(adNumsTxt)}" onchange="updateBuilderAdSetField(${idx}, 'driveAdNumbersText', this.value)" placeholder="Comma-separated ad #s (e.g. 1, 3, 5, 12) — optional" title="Comma-separated Drive ad numbers to launch" class="flex-1 rounded-lg border border-slate-300 ${lockCls} px-2 py-1 font-mono text-[11px] font-semibold" />
          ${hasAdNums ? `<span class="px-1.5 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-indigo-700 text-[10px] font-bold shrink-0">${adNumsList.length} exact</span>` : ''}
        </div>` : ''}
        ${langWarn}
        ${src === 'multi_lang' ? `<p class="text-[11px] text-indigo-700 font-semibold">Multi-Lang (${esc(curStateVal || 'State')}): ${esc(mlUi.active.join(' + '))} inside each Ad${mlUi.skipped.length ? ` · <span class="text-amber-700">${esc(mlUi.skipped.join(', '))} skipped (no Meta locale)</span>` : ''}.</p>` : ''}
        ${src === 'top_ads' ? `<p class="text-[11px] text-rose-700 font-semibold">${pickedCnt ? `${pickedCnt} specific Top Ad(s) picked` : `Auto top ${as.adsCount} winning ads (&le; ₹${as.maxCpt || 250}) for ${esc(as.offer || 'Root')} / ${esc(as.lang || 'Lang')}`}.</p>` : ''}
        ${src === 'local' && as.localFiles.length ? `<p class="text-[11px] text-emerald-700 font-semibold">Using ${as.localFiles.length} local file(s) ${!locked ? `· <button type="button" onclick="updateBuilderAdSetField(${idx}, 'mediaSource', 'drive'); renderBuilderAdSets()" class="underline">Switch to Drive</button>` : ''}</p>` : ''}
      </div>`;
  }).join('');
}

async function previewAdSetDrive(idx, targetKind = 'camp') {
  const arr = targetKind === 'asl' ? STATE.aslAdSets : STATE.builderAdSets;
  const as = arr[idx];
  if (!as) return;
  try {
    const stateVal = targetKind === 'asl'
      ? (document.getElementById('aslState')?.value || 'PAN India')
      : (document.getElementById('fState')?.value || 'PAN India');
    const adNums = parseClientAdNumbers(as.driveAdNumbers || as.driveAdNumbersText || '');
    const adNumsParam = adNums.length ? `&adNums=${encodeURIComponent(adNums.join(','))}` : '';
    const acctName = targetKind === 'asl'
      ? (window.AcctMulti ? AcctMulti.list('aslAccountFilter').filter(x => x !== 'ALL')[0] : '') || ''
      : (STATE.builderMultiMode ? (STATE.builderMultiAccounts[0] || '') : (document.getElementById('fAccount')?.value || ''));
    const acctParam = acctName ? `&account=${encodeURIComponent(acctName)}` : '';
    const url = as.mediaSource === 'multi_lang'
      ? `/api/drive/preview?mediaSource=multi_lang&product=${encodeURIComponent(as.product)}&offer=${encodeURIComponent(as.offer)}&state=${encodeURIComponent(stateVal)}&multiLangMode=${encodeURIComponent(as.multiLangMode || 'auto')}&start=${as.driveStartNum}&count=${as.adsCount}${adNumsParam}${acctParam}`
      : `/api/drive/preview?product=${encodeURIComponent(as.product)}&offer=${encodeURIComponent(as.offer)}&lang=${encodeURIComponent(as.lang)}&start=${as.driveStartNum}&count=${as.adsCount}${adNumsParam}${acctParam}`;
    const d = await api(url);
    const prodLbl = formatProdLabel(as.product);
    document.getElementById('previewModalMeta').textContent = as.mediaSource === 'multi_lang'
      ? `${prodLbl} / ${as.offer} (${stateVal}) — ${d.selectedCount} multi-lang ad(s): ${d.reason}`
      : `${prodLbl} / ${as.offer} / ${as.lang}${acctName ? ` [${acctName}: ${d.direction === 'desc' ? 'Bottom→Top' : 'Top→Bottom'}]` : ''} — ${d.selectedCount} selected (${d.totalAvailable} available): ${d.reason}`;
    document.getElementById('previewModalList').innerHTML = (d.items || []).map(it =>
      `<div class="p-2 rounded-lg bg-slate-50 border border-slate-200 flex justify-between gap-2"><span class="truncate">${it.product ? `<span class="px-1.5 py-0.5 mr-1 rounded text-[10px] font-bold ${it.product === 'MT' ? 'bg-amber-100 text-amber-800' : 'bg-blue-100 text-blue-800'}">${esc(it.product)}</span>` : ''}${esc(it.name)}</span><span class="font-bold uppercase text-[#1877F2] shrink-0">${esc(it.type)}</span></div>`
    ).join('') || '<p class="text-rose-600">No files found.</p>';
    document.getElementById('modalPreviewFiles').classList.remove('hidden');
  } catch (e) { showErrorBanner(e.message); }
}

async function uploadLocalAdSetFiles(idx, fileList) {
  if (!fileList || !fileList.length) return;
  const files = [];
  for (const f of fileList) {
    const dataBase64 = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = reject;
      r.readAsDataURL(f);
    });
    files.push({ name: f.name, dataBase64 });
  }
  try {
    const res = await api('/api/media/upload', { method: 'POST', body: JSON.stringify({ files }) });
    STATE.builderAdSets[idx].mediaSource = 'local';
    STATE.builderAdSets[idx].localFiles = res.files || [];
    renderBuilderAdSets();
  } catch (e) { showErrorBanner(e.message); }
}

function getBuilderMultiIgSelections() {
  const count = Math.max(1, Math.min(5, parseInt(document.getElementById('fCampCount')?.value, 10) || 1));
  if (count <= 1) return [document.getElementById('fIG')?.value || 'IG 1'];
  const out = [];
  for (let i = 0; i < count; i++) {
    const el = document.getElementById(`fMultiIg_${i}`);
    out.push((el && el.value) || document.getElementById('fIG')?.value || 'IG 1');
  }
  return out;
}

function renderBuilderMultiIgRows() {
  const count = Math.max(1, Math.min(5, parseInt(document.getElementById('fCampCount')?.value, 10) || 1));
  const singleWrap = document.getElementById('builderSingleIgWrap');
  const multiWrap = document.getElementById('builderMultiIgWrap');
  const rowsEl = document.getElementById('builderMultiIgRows');
  if (!singleWrap || !multiWrap || !rowsEl) return;

  const prevSelected = Array.from({ length: 5 }, (_, idx) => {
    const el = document.getElementById(`fMultiIg_${idx}`);
    return el ? el.value : '';
  });
  for (let i = 0; i < 5; i++) {
    if (window.IgMulti) IgMulti.destroy(`fMultiIg_${i}`);
  }

  if (count <= 1) {
    singleWrap.classList.remove('hidden');
    multiWrap.classList.add('hidden');
    return;
  }

  singleWrap.classList.add('hidden');
  multiWrap.classList.remove('hidden');
  const startNumRaw = document.getElementById('fCampNum')?.value || 'Camp 1';
  const startN = parseInt((startNumRaw.match(/\d+/) || ['1'])[0], 10) || 1;
  const presets = STATE.igPresets || [];
  const baseIg = document.getElementById('fIG')?.value || (presets[0] && presets[0].name) || 'IG 1';

  rowsEl.innerHTML = Array.from({ length: count }, (_, idx) => {
    const prevSel = prevSelected[idx];
    const defaultIg = prevSel || (presets[idx] && presets[idx].name) || baseIg;
    const optsHtml = presets.map(ig => `<option value="${esc(ig.name)}" ${ig.name === defaultIg ? 'selected' : ''}>${esc(ig.name)}${ig.notes ? ' — ' + esc(ig.notes) : ''}</option>`).join('');
    return `
      <div class="rounded-lg bg-white border border-indigo-200 p-2">
        <label class="block text-[11px] font-bold text-indigo-800 mb-1">Camp ${startN + idx} IG Targeting</label>
        <select id="fMultiIg_${idx}" onchange="updateNamePreview()" class="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs outline-none focus:border-indigo-500">${optsHtml}</select>
      </div>`;
  }).join('');

  if (window.IgMulti) {
    for (let idx = 0; idx < count; idx++) {
      const def = prevSelected[idx] || (presets[idx] && presets[idx].name) || baseIg;
      IgMulti.enhance(`fMultiIg_${idx}`, { compact: true });
      IgMulti.set(`fMultiIg_${idx}`, def, true);
    }
  }
}

function onBuilderCampCountChange() {
  renderBuilderMultiIgRows();
  updateNamePreview();
}

function onCustomCampNameInput() {
  STATE.campNameManual = true;
}

function resetCustomCampName() {
  STATE.campNameManual = false;
  updateNamePreview();
}

function campNameAttrDigits(attr) {
  return String(attr || '7-1-1').replace(/[^0-9]/g, '') || '711';
}

function formatAutoCampName({ product, state, ig, campNum, budgetMode, attribution, bidStrategy, goal, prefixOverride = '' }) {
  const prod = String(product || 'AT').trim().toUpperCase();
  const prodTag = prod === 'MT' ? 'MT ' : (prod === 'BOTH' ? 'AT+MT ' : '');
  const basePrefix = prefixOverride ? prefixOverride : `${prodTag}${locNameLabel(state)}`;
  const igClean = String(ig || '').replace(/\s+/g, '');
  const attrDigits = campNameAttrDigits(attribution);
  const strat = bidStrategy || (document.getElementById('fBidStrategy')?.value || 'Cost Cap');
  const goalTag = (/roas/i.test(String(strat)) || /roas/i.test(String(goal || ''))) ? 'ROAS' : 'CPT';
  return `${basePrefix} ${igClean} ${campNum} ${budgetMode} ${goalTag} ${attrDigits}`.replace(/\s+/g, ' ').trim();
}

function updateNamePreview() {
  const prod = document.getElementById('fProduct').value;
  const targetStates = getBuilderTargetStates();
  const isMultiStates = !STATE.editingQueueId && STATE.builderMultiStateMode && targetStates.length > 1;
  const primaryStateRaw = isMultiStates ? targetStates[0] : document.getElementById('fState').value;
  const state = locNameLabel(primaryStateRaw); // "A||B" -> "A + B" for names
  const prodPrefix = prod === 'MT' ? 'MT ' : (prod === 'BOTH' ? 'AT+MT ' : '');
  const count = Math.max(1, Math.min(5, parseInt(document.getElementById('fCampCount')?.value, 10) || 1));
  const targetAccts = getBuilderTargetAccountNames();
  const isMultiAccts = !STATE.editingQueueId && STATE.builderMultiMode && targetAccts.length > 1;
  const mode = document.getElementById('fBudgetMode').value;
  const strat = document.getElementById('fBidStrategy')?.value || 'Cost Cap';
  const goalTag = /roas/i.test(strat) ? 'ROAS' : 'CPT';
  const num = document.getElementById('fCampNum').value;
  const attr = document.getElementById('fAttribution')?.value || '7-1-1';
  const attrDigits = campNameAttrDigits(attr);
  const bgt = document.getElementById('fBudget').value || 500;
  const nameEl = document.getElementById('fCampName');
  const hintEl = document.getElementById('fCampNameMultiHint');
  if ((count > 1 || isMultiAccts || isMultiStates) && !STATE.editingQueueId) {
    const startN = parseInt((String(num).match(/\d+/) || ['1'])[0], 10) || 1;
    const igs = getBuilderMultiIgSelections().map(x => x.replace(/\s+/g, '')).join('/');
    if (count > 1 && nameEl && !STATE.campNameManual) {
      nameEl.value = isMultiStates ? `${prodPrefix}<State/Cluster>` : `${prodPrefix}${state}`;
    } else if (count === 1 && nameEl && !STATE.campNameManual) {
      const ig = document.getElementById('fIG').value || '';
      nameEl.value = formatAutoCampName({ product: prod, state, ig, campNum: num, budgetMode: mode, attribution: attr, bidStrategy: strat });
    }
    if (hintEl) {
      hintEl.classList.remove('hidden');
      const totalCamps = targetAccts.length * targetStates.length * count;
      const acctTxt = isMultiAccts ? `${targetAccts.length} accounts (${targetAccts.join(', ')}) × ` : '';
      const stateTxt = isMultiStates ? `${targetStates.length} states/clusters (${targetStates.slice(0, 3).join(', ')}${targetStates.length > 3 ? ` +${targetStates.length - 3}` : ''}) × ` : '';
      const campRange = count > 1 ? `Camp ${startN}..${startN + count - 1}` : num;
      const basePrefix = isMultiStates ? `${prodPrefix}<State/Cluster>` : ((nameEl && nameEl.value.trim()) || `${prodPrefix}${state}`);
      hintEl.textContent = `Stages ${acctTxt}${stateTxt}${count} camp(s) = ${totalCamps} campaign(s) (${(count > 1 || isMultiStates) ? basePrefix + ' ' : ''}[${igs}] ${campRange} ${mode} ${goalTag} ${attrDigits}) with same Ad Sets`;
    }
  } else {
    const ig = document.getElementById('fIG').value || '';
    if (nameEl && !STATE.campNameManual) {
      nameEl.value = formatAutoCampName({ product: prod, state, ig, campNum: num, budgetMode: mode, attribution: attr, bidStrategy: strat });
    }
    if (hintEl) hintEl.classList.add('hidden');
  }
  const tagParts = [mode, goalTag, `₹${bgt}/day`, attrDigits];
  if (isMultiAccts) tagParts.push(`${targetAccts.length} Accts`);
  if (isMultiStates) tagParts.push(`${targetStates.length} States/Clusters`);
  if (count > 1 && !STATE.editingQueueId) tagParts.push(`${count} Camps`);
  document.getElementById('previewBudgetTag').textContent = tagParts.join(' • ');
  document.getElementById('previewAdsetNames').innerHTML = STATE.builderAdSets.map((as, i) =>
    `<span class="px-2 py-0.5 rounded-md bg-white border border-blue-200 text-[11px] font-medium text-slate-700">${esc(builderAdsetName(as, primaryStateRaw))} (${as.adsCount} ads)</span>`
  ).join('');
}

function updateDuplicateUiState() {
  const banner = document.getElementById('duplicateCampaignBanner');
  const txtEl = document.getElementById('dupBannerText');
  const lockBtn = document.getElementById('btnToggleAdSetLock');
  const prodSel = document.getElementById('fProduct');
  if (banner) banner.classList.toggle('hidden', !STATE.duplicatingMode);
  if (txtEl && STATE.duplicatingMode) {
    txtEl.textContent = `Duplicating Campaign — ${STATE.builderAdSets.length} Ad Set(s) Preserved (Change Account / IG / Budget / Camp #)`;
  }
  if (lockBtn) lockBtn.textContent = STATE.adsetsLocked ? 'Unlock Ad Sets' : 'Lock Ad Sets';
  if (prodSel) prodSel.disabled = !!(STATE.duplicatingMode && STATE.adsetsLocked);
}

function toggleAdSetsLock() {
  STATE.adsetsLocked = !STATE.adsetsLocked;
  updateDuplicateUiState();
  renderBuilderAdSets();
}

function cancelDuplicateMode() {
  resetBuilderForm();
}

function nextCampNumOption(accountName, product, state, ig, budgetMode, fallback = 'Camp 1') {
  const used = new Set(
    (STATE.queue || [])
      .filter(q => q.accountName === accountName && q.product === product && q.state === state && q.ig === ig && q.budgetMode === budgetMode)
      .map(q => String(q.campNum || 'Camp 1'))
  );
  for (let n = 1; n <= 10; n++) {
    const label = `Camp ${n}`;
    if (!used.has(label)) return label;
  }
  return fallback;
}

function resetBuilderForm() {
  STATE.editingQueueId = null;
  STATE.duplicatingMode = false;
  STATE.adsetsLocked = false;
  STATE.campNameManual = false;
  STATE.builderMultiMode = false;
  STATE.builderMultiAccounts = [];
  STATE.builderAccountOverrides = {};
  STATE.builderMultiStateMode = false;
  STATE.builderMultiStates = [];
  STATE.builderMultiStateSearch = '';
  const keepCb = document.getElementById('fDupKeepUrl');
  if (keepCb) keepCb.checked = false;
  const exclEl = document.getElementById('fExcludeState');
  if (exclEl) exclEl.value = '';
  const cntEl = document.getElementById('fCampCount');
  if (cntEl) { cntEl.value = '1'; cntEl.disabled = false; }
  const badge = document.getElementById('urlVerifyBadge');
  if (badge) badge.textContent = '';
  document.getElementById('btnSaveToQueueText').textContent = 'Add Campaign to Queue';
  document.getElementById('btnCancelEdit').classList.add('hidden');
  updateDuplicateUiState();
  clearBuilderScheduleTimer();
  STATE.builderAdSets = [];
  addBuilderAdSet();
  onBuilderAccountChange({ forceUrl: true });
  onBuilderStateChange();
  const firstIg = (STATE.igPresets && STATE.igPresets[0]) ? STATE.igPresets[0].name : '';
  if (firstIg && window.IgMulti) IgMulti.set('fIG', firstIg, true);
  onBuilderIGChange();
  onBuilderCampCountChange();
  onBidStrategyChange();
  renderBuilderMultiAcctUi();
  renderBuilderMultiStateUi();
  updateNamePreview();
}

function cancelEditQueue() {
  resetBuilderForm();
}

function setBuilderSchedulePreset(hhmm) {
  const el = document.getElementById('fScheduleTime');
  if (el) el.value = hhmm;
}

function clearBuilderScheduleTimer() {
  const d = document.getElementById('fScheduleDate');
  const t = document.getElementById('fScheduleTime');
  if (d) d.value = '';
  if (t) t.value = '';
}

function parse24hTimeClient(rawTime, rawDate = '') {
  const txt = String(rawTime || '').trim();
  if (!txt) return null;
  let datePart = String(rawDate || '').trim();
  let timePart = txt;
  const dtM = txt.match(/^(\d{4}-\d{2}-\d{2})[\sT]+(.+)$/);
  if (dtM) { datePart = dtM[1]; timePart = dtM[2].trim(); }
  const m = timePart.match(/^(\d{1,2})[:.](\d{2})$/) || timePart.match(/^(\d{2})(\d{2})$/);
  if (!m) return { error: `Invalid 24h time "${txt}" (expected HH:MM e.g. 14:30)` };
  const hh = parseInt(m[1], 10);
  const mm = parseInt(m[2], 10);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return { error: `Invalid 24h time "${txt}" (00:00 - 23:59)` };
  const todayIst = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  let tgtDate = /^\d{4}-\d{2}-\d{2}$/.test(datePart) ? datePart : todayIst;
  const hhStr = String(hh).padStart(2, '0');
  const mmStr = String(mm).padStart(2, '0');
  let ms = Date.parse(`${tgtDate}T${hhStr}:${mmStr}:00+05:30`);
  if (!datePart && ms <= Date.now() - 60000) {
    const base = new Date(`${todayIst}T12:00:00+05:30`);
    base.setUTCDate(base.getUTCDate() + 1);
    tgtDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(base);
    ms = Date.parse(`${tgtDate}T${hhStr}:${mmStr}:00+05:30`);
  }
  const dayLbl = new Date(ms).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' });
  return {
    scheduledAt: new Date(ms).toISOString(),
    scheduledDateIst: tgtDate,
    scheduledTimeIst: `${hhStr}:${mmStr}`,
    scheduledDisplay: `${dayLbl} ${hhStr}:${mmStr} IST`
  };
}

function adaptAdSetLangForState(as, targetState) {
  if (!as || as.mediaSource === 'local' || as.mediaSource === 'multi_lang') return as;
  if (typeof isLangAllowedForStateUi !== 'function' || isLangAllowedForStateUi(as.lang, targetState)) return as;
  const cachedLangs = (STATE.langsByOfferCache && STATE.langsByOfferCache[langsCacheKey(as.product, as.offer)]) || [];
  if (!cachedLangs.length) return as;
  const allowed = cachedLangs.filter(l => isLangAllowedForStateUi(l, targetState));
  if (!allowed.length) return as;
  const pick = allowed.find(l => !/^(english|hindi)$/i.test(l))
    || allowed.find(l => /^hindi$/i.test(l))
    || allowed.find(l => /^english$/i.test(l))
    || allowed[0];
  if (!pick || String(pick).toLowerCase() === String(as.lang || '').toLowerCase()) return as;
  const updated = { ...as, lang: pick, customName: '' };
  if (updated.mediaSource === 'top_ads') updated.topAdIds = [];
  return updated;
}

function buildQueueItemFromBuilder(overrides = {}) {
  const acctName = overrides.accountName || document.getElementById('fAccount').value;
  const acctObj = STATE.accountMap[acctName];
  const prod = document.getElementById('fProduct').value;
  const state = overrides.state || document.getElementById('fState').value;
  const excludeState = (document.getElementById('fExcludeState')?.value || '').trim();
  const ig = overrides.ig || document.getElementById('fIG').value;
  const budgetMode = document.getElementById('fBudgetMode').value;
  const campNum = overrides.campNum || document.getElementById('fCampNum').value;
  const attribution = document.getElementById('fAttribution').value;
  const strat = document.getElementById('fBidStrategy').value;
  const autoSingleName = formatAutoCampName({ product: prod, state, ig, campNum, budgetMode, attribution, bidStrategy: strat });
  const typedCampName = (document.getElementById('fCampName')?.value || '').trim();
  let campName = autoSingleName;
  if (overrides.isMulti) {
    const prodPrefix = prod === 'MT' ? 'MT ' : '';
    const basePrefix = (STATE.campNameManual && typedCampName && !overrides.isMultiStateBatch) ? typedCampName : `${prodPrefix}${locNameLabel(state)}`;
    campName = formatAutoCampName({ product: prod, state, ig, campNum, budgetMode, attribution, bidStrategy: strat, prefixOverride: basePrefix });
  } else if (overrides.forceAutoName) {
    campName = autoSingleName;
  } else if (typedCampName) {
    campName = typedCampName;
  }
  const rawBudget = overrides.budget !== undefined ? parseFloat(overrides.budget) : parseFloat(document.getElementById('fBudget').value);
  const rawBid = overrides.bid !== undefined ? parseFloat(overrides.bid) : parseFloat(document.getElementById('fBid').value);
  const partnershipVal = overrides.partnership !== undefined
    ? overrides.partnership
    : document.getElementById('fPartnership').value;
  const destUrlVal = overrides.destUrl !== undefined
    ? String(overrides.destUrl || '').trim()
    : document.getElementById('fDestUrl').value.trim();

  const rawSchedTime = (document.getElementById('fScheduleTime')?.value || '').trim();
  const rawSchedDate = (document.getElementById('fScheduleDate')?.value || '').trim();
  const schedParsed = rawSchedTime ? parse24hTimeClient(rawSchedTime, rawSchedDate) : null;
  if (schedParsed && schedParsed.error) {
    showErrorBanner(schedParsed.error);
    throw new Error(schedParsed.error);
  }

  const editingExisting = (!overrides.uid && STATE.editingQueueId)
    ? (STATE.queue || []).find(q => q.uid === STATE.editingQueueId)
    : null;
  const existingCampId = editingExisting
    ? ((editingExisting.launchCheckpoint && editingExisting.launchCheckpoint.campaignId) || (editingExisting.result && editingExisting.result.campaignId) || '')
    : '';

  return {
    uid: overrides.uid || STATE.editingQueueId || `q_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    selected: true,
    status: existingCampId ? 'warning' : 'draft',
    statusText: existingCampId
      ? 'Edited (Ready to Continue in Same Camp)'
      : (schedParsed ? `Scheduled ⏰ ${schedParsed.scheduledDisplay}` : 'Draft'),
    ...(existingCampId ? {
      launchCheckpoint: {
        ...(editingExisting.launchCheckpoint || {}),
        campaignId: existingCampId,
        completed: false
      },
      result: editingExisting.result || null
    } : {}),
    scheduledAt: schedParsed ? schedParsed.scheduledAt : null,
    scheduledDateIst: schedParsed ? schedParsed.scheduledDateIst : '',
    scheduledTimeIst: schedParsed ? schedParsed.scheduledTimeIst : '',
    scheduledDisplay: schedParsed ? schedParsed.scheduledDisplay : '',
    accountName: acctName,
    product: prod,
    state,
    excludeState,
    ...(window.GeoPicker ? GeoPicker.value('fGeoPicker') : {}),
    ig,
    budgetMode,
    campNum,
    campName,
    budget: rawBudget || 500,
    bidStrategy: strat,
    bid: (strat === 'Highest Volume' || strat === 'ROAS') ? 0 : (rawBid || 0),
    goal: strat === 'ROAS' ? 'ROAS' : 'CPT',
    minRoas: strat === 'ROAS' ? (rawBid > 0 ? rawBid : 0) : 0,
    attribution: document.getElementById('fAttribution').value,
    valueRule: overrides.valueRule !== undefined ? overrides.valueRule : document.getElementById('fValueRule').value,
    partnership: isAcctPartnerOn(acctObj) ? partnershipVal : 'OFF',
    placements: document.getElementById('fPlacements').value,
    gender: document.getElementById('fGender').value,
    ageMin: parseInt(document.getElementById('fAgeMin').value, 10) || 24,
    ageMax: parseInt(document.getElementById('fAgeMax').value, 10) || 64,
    destUrl: destUrlVal,
    adsets: STATE.builderAdSets.map(as => {
      const resolvedAs = overrides.adaptLangForState ? adaptAdSetLangForState(as, state) : as;
      return {
        ...resolvedAs,
        asName: builderAdsetName(resolvedAs, state)
      };
    })
  };
}

function findNextFreeCampNumForBatch(acctName, prod, state, ig, mode, desiredN, batchUsedKeys) {
  const queuedNums = new Set(
    (STATE.queue || [])
      .filter(q => q.accountName === acctName && q.product === prod && q.state === state && q.ig === ig && q.budgetMode === mode)
      .map(q => String(q.campNum || 'Camp 1'))
  );
  let n = Math.max(1, desiredN || 1);
  while (n <= 50) {
    const label = `Camp ${n}`;
    const bKey = `${acctName}::${prod}::${state}::${ig}::${mode}::${label}`;
    if (!queuedNums.has(label) && !batchUsedKeys.has(bKey)) {
      batchUsedKeys.add(bKey);
      return label;
    }
    n++;
  }
  return `Camp ${desiredN}`;
}

async function saveBuilderToQueue({ keepForDuplicate = false } = {}) {
  for (let i = 0; i < STATE.builderAdSets.length; i++) {
    const as = STATE.builderAdSets[i];
    if (as.mediaSource === 'local' && as.localFiles && as.localFiles.length) continue;
    if (!as.offer) {
      return showErrorBanner(`Ad Set ${i + 1}: Select a valid Root folder first.`);
    }
    if (as.mediaSource === 'top_ads') {
      if (!as.lang) return showErrorBanner(`Ad Set ${i + 1}: Select a Language for Top Ads.`);
      continue;
    }
    const langs = await ensureLanguagesForOffer(as.product, as.offer);
    if (!langs.length) {
      return showErrorBanner(`Ad Set ${i + 1}: Root "${as.offer}" has no language subfolders in ${as.product} Drive. Pick another Root or upload Local files.`);
    }
    if (as.mediaSource === 'multi_lang') continue;
    if (!as.lang || !langs.some(l => l.toLowerCase() === String(as.lang).trim().toLowerCase())) {
      return showErrorBanner(`Ad Set ${i + 1}: Language "${as.lang || '(none)'}" does not exist inside "${as.offer}" in Drive.`);
    }
  }

  const targetAccts = getBuilderTargetAccountNames();
  if (!targetAccts.length) return showErrorBanner('Select at least 1 Meta Ad Account.');
  const targetStates = getBuilderTargetStates();
  if (!targetStates.length) return showErrorBanner('Select at least 1 State / Cluster.');
  const isMultiStateBatch = !STATE.editingQueueId && STATE.builderMultiStateMode && targetStates.length > 1;
  const autoAdaptLang = !!document.getElementById('fMultiStateAutoLang')?.checked;
  const useMultiAcctCfg = !STATE.editingQueueId && STATE.builderMultiMode;
  const campCount = STATE.editingQueueId ? 1 : Math.max(1, Math.min(5, parseInt(document.getElementById('fCampCount')?.value, 10) || 1));
  const startNumRaw = document.getElementById('fCampNum')?.value || 'Camp 1';
  const startN = parseInt((String(startNumRaw).match(/\d+/) || ['1'])[0], 10) || 1;
  const igSelections = getBuilderMultiIgSelections();
  const prod = document.getElementById('fProduct').value;
  const budgetMode = document.getElementById('fBudgetMode').value;
  const defBudget = parseFloat(document.getElementById('fBudget')?.value) || 500;
  const defBid = parseFloat(document.getElementById('fBid')?.value) || 0;
  const defVr = document.getElementById('fValueRule')?.value || 'None';

  const itemsToStage = [];
  const batchUsedKeys = new Set();

  for (const acctName of targetAccts) {
    const acct = STATE.accountMap[acctName];
    const ov = useMultiAcctCfg
      ? getOrInitAccountOverride(STATE.builderAccountOverrides, acctName, { product: prod, budget: defBudget, bid: defBid, valueRule: defVr })
      : null;
    if (ov && !String(ov.destUrl || '').trim()) {
      return showErrorBanner(`Enter a Destination URL for ${acctName} in Multi-Account Launch.`);
    }

    for (const targetState of targetStates) {
      for (let idx = 0; idx < campCount; idx++) {
        const igName = igSelections[idx];
        const desiredN = startN + idx;
        const campNum = (targetAccts.length > 1 || isMultiStateBatch)
          ? findNextFreeCampNumForBatch(acctName, prod, targetState, igName, budgetMode, desiredN, batchUsedKeys)
          : `Camp ${desiredN}`;

        const overrides = {
          accountName: acctName,
          state: targetState,
          ig: igName,
          campNum,
          isMulti: campCount > 1,
          isMultiStateBatch,
          adaptLangForState: isMultiStateBatch && autoAdaptLang,
          forceAutoName: (targetAccts.length > 1 || isMultiStateBatch) && campCount === 1 && (!STATE.campNameManual || isMultiStateBatch)
        };
        if (ov) {
          overrides.budget = ov.budget;
          overrides.bid = ov.bid;
          overrides.valueRule = ov.valueRule;
          overrides.partnership = isAcctPartnerOn(acct) ? ov.partnership : 'OFF';
          overrides.destUrl = ov.destUrl;
        }
        itemsToStage.push(buildQueueItemFromBuilder(overrides));
      }
    }
  }

  try {
    // Stage backwards in a single batch so unshift puts Camp 1 at the very top of Staging Queue, followed by Camp 2, 3...
    const orderedItems = itemsToStage.slice().reverse();
    const res = await api('/api/queue/batch', { method: 'POST', body: JSON.stringify({ items: orderedItems }) });
    if (typeof window.applyQueueDeltaToState === 'function') window.applyQueueDeltaToState(res);
    else if (res && res.stagedQueue) STATE.queue = res.stagedQueue;
    renderQueue();
    const firstItem = itemsToStage[0];
    if (keepForDuplicate) {
      STATE.editingQueueId = null;
      STATE.duplicatingMode = true;
      STATE.adsetsLocked = true;
      const keepCb = document.getElementById('fDupKeepUrl');
      if (keepCb) keepCb.checked = false;
      document.getElementById('fCampNum').value = nextCampNumOption(firstItem.accountName, firstItem.product, firstItem.state, firstItem.ig, firstItem.budgetMode, firstItem.campNum);
      document.getElementById('btnSaveToQueueText').textContent = 'Add Duplicate to Queue';
      document.getElementById('btnCancelEdit').classList.remove('hidden');
      updateDuplicateUiState();
      renderBuilderAdSets();
      updateNamePreview();
      showToast(`Staged ${itemsToStage.length} campaign(s) across ${targetAccts.length} account(s) — all Ad Sets kept!`, 'success');
    } else {
      if (itemsToStage.length > 1) {
        const partsSummary = [];
        if (targetAccts.length > 1) partsSummary.push(`${targetAccts.length} accounts (${targetAccts.join(', ')})`);
        if (targetStates.length > 1) partsSummary.push(`${targetStates.length} states/clusters`);
        showToast(`Staged ${itemsToStage.length} campaign(s)${partsSummary.length ? ' across ' + partsSummary.join(' × ') : ''} at top of queue!`, 'success');
      }
      resetBuilderForm();
    }
    return itemsToStage;
  } catch (e) { showErrorBanner(e.message); return null; }
}

async function saveBuilderAndDuplicate() {
  await saveBuilderToQueue({ keepForDuplicate: true });
}

function duplicateQueueItem(uid) {
  const q = STATE.queue.find(x => x.uid === uid);
  if (!q) return;
  STATE.editingQueueId = null;
  STATE.duplicatingMode = true;
  STATE.adsetsLocked = true;
  const keepCb = document.getElementById('fDupKeepUrl');
  if (keepCb) keepCb.checked = false;
  document.getElementById('fAccount').value = q.accountName;
  onBuilderAccountChange({ forceUrl: false });
  document.getElementById('fProduct').value = q.product;
  document.getElementById('fState').value = q.state;
  if (window.LocMulti) LocMulti.set('fState', q.state, true);
  const exclEl = document.getElementById('fExcludeState');
  if (exclEl) exclEl.value = q.excludeState || '';
  if (window.LocMulti) LocMulti.set('fExcludeState', q.excludeState || '', true);
  if (window.GeoPicker) GeoPicker.set('fGeoPicker', q);
  const cntEl = document.getElementById('fCampCount');
  if (cntEl) { cntEl.value = '1'; cntEl.disabled = false; }
  document.getElementById('fBudgetMode').value = q.budgetMode;
  document.getElementById('fIG').value = q.ig;
  if (window.IgMulti) IgMulti.set('fIG', q.ig, true);
  onBuilderCampCountChange();
  document.getElementById('fCampNum').value = nextCampNumOption(q.accountName, q.product, q.state, q.ig, q.budgetMode, q.campNum || 'Camp 1');
  document.getElementById('fBudget').value = q.budget;
  onBudgetModeChange();
  document.getElementById('fBidStrategy').value = q.bidStrategy;
  onBidStrategyChange();
  document.getElementById('fBid').value = q.bidStrategy === 'ROAS' ? (q.minRoas || 0) : q.bid;
  if (q.attribution) document.getElementById('fAttribution').value = q.attribution;
  if (q.valueRule && Array.from(document.getElementById('fValueRule').options).some(o => o.value === q.valueRule)) {
    document.getElementById('fValueRule').value = q.valueRule;
  }
  const acct = STATE.accountMap[q.accountName];
  syncPartnershipControlForAccount(acct, q.partnership || (isAcctPartnerOn(acct) ? 'ON' : 'OFF'));
  if (q.placements) document.getElementById('fPlacements').value = q.placements;
  if (q.gender) document.getElementById('fGender').value = q.gender;
  if (q.ageMin) document.getElementById('fAgeMin').value = q.ageMin;
  if (q.ageMax) document.getElementById('fAgeMax').value = q.ageMax;
  document.getElementById('fDestUrl').value = q.destUrl || getAcctDestUrl(acct, q.product) || '';
  STATE.builderAdSets = JSON.parse(JSON.stringify(q.adsets || []));
  STATE.builderAdSets.forEach(as => {
    if (as.mediaSource !== 'local' && as.offer) ensureLanguagesForOffer(as.product, as.offer);
  });
  document.getElementById('fAdsetCount').value = STATE.builderAdSets.length || 1;
  document.getElementById('btnSaveToQueueText').textContent = 'Add Duplicate to Queue';
  document.getElementById('btnCancelEdit').classList.remove('hidden');
  onBuilderStateChange();
  onBuilderIGChange();
  onBidStrategyChange();
  updateDuplicateUiState();
  updateBuilderDestUrlHint();
  renderBuilderAdSets();
  STATE.campNameManual = false;
  updateNamePreview();
  document.getElementById('btnSaveToQueue').scrollIntoView({ behavior: 'smooth', block: 'center' });
  showToast(`Loaded "${q.campName}" with ${STATE.builderAdSets.length} Ad Sets preserved — switch Account to auto-load its URL & Settings!`, 'info');
}

function openMultiCloneModal() {
  const curAcct = document.getElementById('fAccount').value;
  const curIg = document.getElementById('fIG').value;
  STATE.multiCloneAccountOverrides = {};
  document.getElementById('multiCloneAccounts').innerHTML = STATE.accounts.map(a => `
    <label class="flex items-center justify-between gap-2 px-2 py-1 rounded hover:bg-white cursor-pointer">
      <span class="flex items-center gap-1.5 font-semibold"><input type="checkbox" class="mc-acct rounded" onchange="renderMultiCloneAccountConfigs()" value="${esc(a.name)}" ${a.name === curAcct ? 'checked' : ''} /> ${esc(a.name)}</span>
      <span class="text-[10px] text-slate-400">${isAcctPartnerOn(a) ? 'Partner ON' : 'Partner OFF'}</span>
    </label>`).join('');
  document.getElementById('multiCloneIgs').innerHTML = STATE.igPresets.map(ig => `
    <label class="flex items-center gap-1.5 px-2 py-1 rounded hover:bg-white cursor-pointer font-medium">
      <input type="checkbox" class="mc-ig rounded" value="${esc(ig.name)}" ${ig.name === curIg ? 'checked' : ''} />
      <span>${esc(ig.name)}</span>
    </label>`).join('');
  renderMultiCloneAccountConfigs();
  document.getElementById('modalMultiClone').classList.remove('hidden');
}

function updateMultiCloneAcctOverride(acctName, field, rawVal) {
  const baseProd = document.getElementById('fProduct')?.value || 'AT';
  const baseBudget = parseFloat(document.getElementById('fBudget')?.value) || 500;
  const baseBid = parseFloat(document.getElementById('fBid')?.value) || 0;
  const baseVr = document.getElementById('fValueRule')?.value || 'None';
  const baseUrl = document.getElementById('fDestUrl')?.value.trim() || '';
  const keepUrl = !!document.getElementById('multiCloneKeepUrl')?.checked;
  const ov = getOrInitAccountOverride(STATE.multiCloneAccountOverrides, acctName, {
    product: baseProd,
    budget: baseBudget,
    bid: baseBid,
    valueRule: baseVr,
    destUrl: baseUrl,
    keepUrl
  });
  if (!ov) return;
  if (field === 'destUrl') {
    ov.destUrl = String(rawVal || '').trim();
    ov._urlManual = true;
  } else if (field === 'valueRule') {
    ov.valueRule = String(rawVal || 'None');
  } else if (field === 'budget') {
    ov.budget = parseFloat(rawVal) || 500;
    ov._budgetManual = true;
  } else if (field === 'bid') {
    ov.bid = parseFloat(rawVal) || 0;
    ov._bidManual = true;
  } else if (field === 'partnership') {
    const acct = STATE.accountMap[acctName];
    ov.partnership = isAcctPartnerOn(acct) ? String(rawVal || 'OFF') : 'OFF';
  }
}

function renderMultiCloneAccountConfigs() {
  const wrap = document.getElementById('multiCloneAccountConfigs');
  if (!wrap) return;
  const accts = Array.from(document.querySelectorAll('.mc-acct:checked')).map(el => el.value);
  if (!accts.length) {
    wrap.innerHTML = '<p class="text-slate-400 italic p-2">Select one or more Target Accounts above.</p>';
    return;
  }
  const baseProd = document.getElementById('fProduct')?.value || 'AT';
  const baseBudget = parseFloat(document.getElementById('fBudget')?.value) || 500;
  const baseBid = parseFloat(document.getElementById('fBid')?.value) || 0;
  const baseVr = document.getElementById('fValueRule')?.value || 'None';
  const baseUrl = document.getElementById('fDestUrl')?.value.trim() || '';
  const keepUrl = !!document.getElementById('multiCloneKeepUrl')?.checked;
  const bidDisabled = (document.getElementById('fBidStrategy')?.value || '') === 'Highest Volume';
  const bidIsRoas = (document.getElementById('fBidStrategy')?.value || '') === 'ROAS';

  wrap.innerHTML = accts.map(acctName => {
    const acct = STATE.accountMap[acctName];
    const ov = getOrInitAccountOverride(STATE.multiCloneAccountOverrides, acctName, {
      product: baseProd,
      budget: baseBudget,
      bid: baseBid,
      valueRule: baseVr,
      destUrl: baseUrl,
      keepUrl,
      syncUrlIfAuto: true
    });
    return renderAccountConfigCard({
      acct,
      ov,
      scope: 'multiclone',
      product: baseProd,
      bidDisabled,
      bidIsRoas: typeof bidIsRoas !== 'undefined' ? bidIsRoas : false,
      budgetLabel: 'Budget (₹)',
      partnershipMode: 'ON_OFF',
      onChangeFn: 'updateMultiCloneAcctOverride'
    });
  }).join('');
}

async function confirmMultiClone() {
  const accts = Array.from(document.querySelectorAll('.mc-acct:checked')).map(el => el.value);
  const igs = Array.from(document.querySelectorAll('.mc-ig:checked')).map(el => el.value);
  if (!accts.length || !igs.length) return showErrorBanner('Select at least 1 Account and 1 IG Preset.');
  const keepUrl = !!document.getElementById('multiCloneKeepUrl')?.checked;
  const baseItem = buildQueueItemFromBuilder();
  const strat = baseItem.bidStrategy;
  closeModal('modalMultiClone');

  const clonesToStage = [];
  for (const acctName of accts) {
    const acct = STATE.accountMap[acctName];
    const ov = getOrInitAccountOverride(STATE.multiCloneAccountOverrides, acctName, {
      product: baseItem.product,
      budget: baseItem.budget,
      bid: baseItem.bid,
      valueRule: baseItem.valueRule,
      destUrl: baseItem.destUrl,
      keepUrl
    });
    const vrRules = (acct && acct.valueRules) || ['None'];
    const chosenVr = (ov && vrRules.includes(ov.valueRule)) ? ov.valueRule : (vrRules.includes(baseItem.valueRule) ? baseItem.valueRule : 'None');
    const chosenUrl = (ov && ov.destUrl) || (keepUrl ? baseItem.destUrl : (getAcctDestUrl(acct, baseItem.product) || baseItem.destUrl));
    const chosenBudget = (ov && Number(ov.budget)) || baseItem.budget;
    const chosenBid = strat === 'Highest Volume' ? 0 : ((ov && ov.bid !== undefined) ? Number(ov.bid) : (strat === 'ROAS' ? (baseItem.minRoas || 0) : baseItem.bid));
    const chosenPartner = isAcctPartnerOn(acct) ? ((ov && ov.partnership) || ((acct.name === baseItem.accountName && baseItem.partnership === 'OFF') ? 'OFF' : 'ON')) : 'OFF';

    for (const igName of igs) {
      const nextNum = nextCampNumOption(acctName, baseItem.product, baseItem.state, igName, baseItem.budgetMode, baseItem.campNum);
      const igClean = igName.replace(/\s+/g, '');
      const campPrefix = baseItem.product === 'MT' ? 'MT ' : (baseItem.product === 'BOTH' ? 'AT+MT ' : '');
      const campName = `${campPrefix}${locNameLabel(baseItem.state)} ${igClean} ${nextNum} ${baseItem.budgetMode}`.replace(/\s+/g, ' ').trim();
      clonesToStage.push({
        ...baseItem,
        uid: `q_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        accountName: acctName,
        ig: igName,
        campNum: nextNum,
        campName,
        budget: chosenBudget,
        bid: chosenBid,
        partnership: chosenPartner,
        valueRule: chosenVr,
        destUrl: chosenUrl,
        adsets: JSON.parse(JSON.stringify(baseItem.adsets || []))
      });
    }
  }
  let added = 0;
  if (clonesToStage.length) {
    try {
      const res = await api('/api/queue/batch', { method: 'POST', body: JSON.stringify({ items: clonesToStage }) });
      if (typeof window.applyQueueDeltaToState === 'function') window.applyQueueDeltaToState(res);
      else if (res && res.stagedQueue) STATE.queue = res.stagedQueue;
      added = (res && Array.isArray(res.items)) ? res.items.length : clonesToStage.length;
    } catch (e) { showErrorBanner(e.message); }
  }
  renderQueue();
  showToast(`Staged ${added} cloned campaign(s) keeping all ${baseItem.adsets.length} Ad Sets!`, 'success');
}

function setQueueScope(scope) {
  STATE.queueScope = scope;
  saveUserPrefs({ queueScope: scope });
  document.getElementById('qScopeMine').className = scope === 'mine' ? 'px-2.5 py-1 rounded-md bg-white text-slate-900 shadow-sm' : 'px-2.5 py-1 rounded-md text-slate-600';
  document.getElementById('qScopeTeam').className = scope === 'team' ? 'px-2.5 py-1 rounded-md bg-white text-slate-900 shadow-sm' : 'px-2.5 py-1 rounded-md text-slate-600';
  renderQueue();
}

function getVisibleQueue() {
  const me = STATE.user && STATE.user.displayName;
  if (STATE.queueScope === 'mine' && me) {
    return STATE.queue.filter(q => !q.owner || q.owner === me);
  }
  return STATE.queue;
}

function isQueueItemResumable(q) {
  if (!q || q.status === 'published' || q.status === 'launching') return false;
  if (['warning', 'error', 'stopped'].includes(q.status)) return true;
  return !!(
    (q.launchCheckpoint && q.launchCheckpoint.campaignId && !q.launchCheckpoint.completed)
    || (q.result && q.result.campaignId)
  );
}

function renderQueue() {
  const wrap = document.getElementById('stagingQueueContainer');
  const list = getVisibleQueue();
  const resumableList = list.filter(isQueueItemResumable);
  const resumeAllBtn = document.getElementById('btnResumeAllInterrupted');
  const resumeAllCount = document.getElementById('resumeAllCount');
  if (resumeAllBtn && resumeAllCount) {
    resumeAllCount.textContent = String(resumableList.length);
    resumeAllBtn.classList.toggle('hidden', resumableList.length === 0);
  }
  if (!list.length) {
    wrap.innerHTML = `<div class="p-8 text-center text-xs text-slate-400">No campaigns staged in ${STATE.queueScope === 'mine' ? 'your queue' : 'team queue'} yet.</div>`;
    return;
  }
  wrap.innerHTML = list.map(q => {
    const stColor = q.status === 'published' ? 'bg-emerald-100 text-emerald-800'
      : q.status === 'error' ? 'bg-rose-100 text-rose-800'
        : (q.status === 'warning' || q.status === 'stopped') ? 'bg-amber-100 text-amber-800'
          : q.status === 'launching' ? 'bg-blue-100 text-blue-800'
            : q.status === 'validated' ? 'bg-emerald-50 text-emerald-700'
              : 'bg-slate-100 text-slate-700';
    const cp = q.launchCheckpoint;
    const cpDone = cp && Array.isArray(cp.completedAdsets) ? cp.completedAdsets.length : 0;
    const cpTot = (cp && cp.totalAdsets) ? cp.totalAdsets : (q.adsets || []).length;
    const activeNames = cp && cp.activeAdsets && Object.keys(cp.activeAdsets).length
      ? Object.values(cp.activeAdsets).map(a => a && a.asName).filter(Boolean).join(', ')
      : (cp && cp.activeAdset && cp.activeAdset.asName ? cp.activeAdset.asName : '');
    const canContinue = isQueueItemResumable(q);
    const canDiscardPartial = canContinue && cpDone < 3 && !!(cp && cp.campaignId || q.result && q.result.campaignId);
    return `
      <div class="rounded-xl border border-slate-200 p-3.5 space-y-2 hover:border-slate-300 transition">
        <div class="flex items-start justify-between gap-2">
          <label class="flex items-start gap-2.5 cursor-pointer flex-1 min-w-0">
            <input type="checkbox" ${q.selected ? 'checked' : ''} onchange="toggleQueueItemSelect('${esc(q.uid)}', this.checked)" class="mt-0.5 rounded border-slate-300" />
            <div class="min-w-0">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="px-2 py-0.5 rounded-md bg-slate-900 text-white text-[10px] font-bold">${esc(q.accountName)}</span>
                <span class="text-xs font-bold text-slate-900 truncate">${esc(q.campName)}</span>
                <span class="px-2 py-0.5 rounded-full text-[10px] font-semibold ${stColor}">${esc(q.statusText || q.status)}</span>
                ${q.scheduledAt && q.status !== 'published' ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-100 text-indigo-800" title="Auto-launches at ${esc(q.scheduledDisplay || q.scheduledAt)}">⏰ ${esc(q.scheduledDisplay || q.scheduledTimeIst)}</span>` : ''}
                ${q.owner ? `<span class="text-[10px] text-slate-400">by ${esc(q.owner)}</span>` : ''}
              </div>
              <p class="text-[11px] text-slate-500 mt-1">${q.budgetMode} ₹${q.budget}/day · ${q.bidStrategy === 'ROAS' ? `ROAS${q.minRoas ? ` ≥ ${q.minRoas}×` : ' (highest value)'}` : `${q.bidStrategy}${q.bid ? ` ₹${q.bid}` : ''}`} · ${(q.adsets || []).length} ad set(s)${q.excludeState ? ` · <span class="text-rose-700 font-semibold">Excl: ${esc(q.excludeState)}</span>` : ''}${(() => { const g = window.GeoPicker ? GeoPicker.summary(q) : null; return g && (g.inc || g.exc) ? ` · <span class="font-semibold text-emerald-700">${g.only ? 'Only ' : '+'}${g.inc} place(s)</span>${g.exc ? ` <span class="font-semibold text-rose-700">−${g.exc}</span>` : ''}` : ''; })()}</p>
              ${cp && cp.campaignId && !cp.completed ? `<p class="text-[11px] text-amber-700 font-medium mt-1">Checkpoint: Camp <code>${esc(cp.campaignId)}</code> · ${cpDone}/${cpTot} Ad Set(s) saved${activeNames ? ` · Interrupted in "${esc(activeNames)}" (auto-deletes partial set &amp; restarts cleanly)` : ''}</p>` : ''}
              ${q.validation && q.validation.errors && q.validation.errors.length ? `<p class="text-[11px] text-rose-600 mt-1">${esc(q.validation.errors.join(' | '))}</p>` : ''}
              ${q.validation && q.validation.warnings && q.validation.warnings.length ? `<p class="text-[11px] text-amber-700 mt-1">⚠ ${esc(q.validation.warnings.join(' | '))}</p>` : ''}
              ${q.result && q.result.adsManagerUrl ? `<a href="${esc(q.result.adsManagerUrl)}" target="_blank" class="inline-block text-[11px] font-semibold text-[#1877F2] hover:underline mt-1">Open in Ads Manager ↗</a>` : ''}
            </div>
          </label>
          <div class="flex items-center gap-1 text-xs shrink-0 flex-wrap justify-end">
            ${canContinue ? `<button onclick="resumeQueueItems(['${esc(q.uid)}'])" class="px-2.5 py-1 rounded-lg bg-amber-500 text-white hover:bg-amber-600 font-semibold shadow-sm" title="Continue from last completed Ad Set (deletes any incomplete mid-way Ad Set automatically)">Continue</button>` : ''}
            ${canDiscardPartial ? `<button onclick="discardQueueCampaign('${esc(q.uid)}', ${cpDone})" class="px-2 py-1 rounded-lg bg-rose-600 text-white hover:bg-rose-700 font-semibold shadow-sm" title="Less than 3 Ad Sets completed — Delete partial campaign from Meta and reset to Draft">Delete &amp; Reset</button>` : ''}
            <button onclick="duplicateQueueItem('${esc(q.uid)}')" class="px-2 py-1 rounded-lg bg-indigo-50 text-indigo-700 hover:bg-indigo-100 font-semibold" title="Duplicate campaign details while keeping all Ad Sets">Dup</button>
            ${q.status !== 'published' && q.status !== 'launching' ? `<button onclick="promptQueueItemTimer('${esc(q.uid)}')" class="px-2 py-1 rounded-lg bg-violet-50 text-violet-700 hover:bg-violet-100 font-semibold" title="Set or clear 24h IST auto-launch timer">${q.scheduledAt ? '⏰ Edit' : '⏰ Timer'}</button>` : ''}
            <button onclick="editQueueItem('${esc(q.uid)}')" class="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 font-semibold">Edit</button>
            <button onclick="removeQueueItem('${esc(q.uid)}')" class="px-2 py-1 rounded-lg bg-rose-50 text-rose-600 hover:bg-rose-100 font-semibold">✕</button>
          </div>
        </div>
      </div>`;
  }).join('');
}

async function toggleQueueItemSelect(uid, checked) {
  const item = STATE.queue.find(q => q.uid === uid);
  if (!item) return;
  item.selected = checked;
  await api('/api/queue/batch', { method: 'POST', body: JSON.stringify({ selectUids: [uid], selected: checked }) }).catch(() => { });
}

async function toggleSelectAllQueue(val) {
  const visible = getVisibleQueue();
  const uids = visible.map(item => { item.selected = val; return item.uid; });
  renderQueue();
  if (uids.length) {
    await api('/api/queue/batch', { method: 'POST', body: JSON.stringify({ selectUids: uids, selected: val }) }).catch(() => { });
  }
}

async function removeQueueItem(uid) {
  const res = await api('/api/queue/item', { method: 'DELETE', body: JSON.stringify({ uid }) });
  if (typeof window.applyQueueDeltaToState === 'function') window.applyQueueDeltaToState(res);
  else if (res && res.stagedQueue) STATE.queue = res.stagedQueue;
  renderQueue();
}

async function clearCompletedQueue() {
  const res = await api('/api/queue/clear-launched', { method: 'POST', body: JSON.stringify({ onlyMine: STATE.queueScope === 'mine' }) });
  STATE.queue = res.stagedQueue || [];
  renderQueue();
}

async function promptQueueItemTimer(uid) {
  const q = STATE.queue.find(x => x.uid === uid);
  if (!q) return;
  const cur = q.scheduledDateIst && q.scheduledTimeIst ? `${q.scheduledDateIst} ${q.scheduledTimeIst}` : (q.scheduledTimeIst || '');
  const val = prompt(`Set 24-hour IST Launch Timer for "${q.campName}"\nExamples: 14:30, 09:00, or 2026-12-23 18:00\nLeave blank to clear timer:`, cur);
  if (val === null) return;
  try {
    const res = await api('/api/queue/schedule', {
      method: 'POST',
      body: JSON.stringify({ uid, scheduledTime: val.trim(), clear: !val.trim() })
    });
    if (typeof window.applyQueueDeltaToState === 'function') window.applyQueueDeltaToState(res);
    else if (res && res.stagedQueue) STATE.queue = res.stagedQueue;
    renderQueue();
    showToast(val.trim() ? `Scheduled "${q.campName}" for ${res.scheduled?.scheduledDisplay || val.trim()}!` : `Cleared timer on "${q.campName}".`, 'success');
  } catch (e) { showErrorBanner(e.message); }
}

function editQueueItem(uid) {
  const q = STATE.queue.find(x => x.uid === uid);
  if (!q) return;
  STATE.editingQueueId = q.uid;
  STATE.duplicatingMode = false;
  STATE.adsetsLocked = false;
  STATE.builderMultiMode = false;
  STATE.builderMultiAccounts = [];
  STATE.builderAccountOverrides = {};
  STATE.builderMultiStateMode = false;
  STATE.builderMultiStates = [];
  STATE.builderMultiStateSearch = '';
  updateDuplicateUiState();
  renderBuilderMultiAcctUi();
  renderBuilderMultiStateUi();
  document.getElementById('fAccount').value = q.accountName;
  onBuilderAccountChange();
  document.getElementById('fProduct').value = q.product;
  document.getElementById('fState').value = q.state;
  if (window.LocMulti) LocMulti.set('fState', q.state, true);
  if (window.GeoPicker) GeoPicker.set('fGeoPicker', q);
  document.getElementById('fBudgetMode').value = q.budgetMode;
  document.getElementById('fCampNum').value = q.campNum || 'Camp 1';
  document.getElementById('fIG').value = q.ig;
  if (window.IgMulti) IgMulti.set('fIG', q.ig, true);
  document.getElementById('fBudget').value = q.budget;
  onBudgetModeChange();
  document.getElementById('fBidStrategy').value = q.bidStrategy;
  onBidStrategyChange();
  document.getElementById('fBid').value = q.bidStrategy === 'ROAS' ? (q.minRoas || 0) : q.bid;
  if (q.attribution) document.getElementById('fAttribution').value = q.attribution;
  if (q.valueRule && Array.from(document.getElementById('fValueRule').options).some(o => o.value === q.valueRule)) {
    document.getElementById('fValueRule').value = q.valueRule;
  }
  const acct = STATE.accountMap[q.accountName];
  syncPartnershipControlForAccount(acct, q.partnership || (isAcctPartnerOn(acct) ? 'ON' : 'OFF'));
  if (q.placements) document.getElementById('fPlacements').value = q.placements;
  if (q.gender) document.getElementById('fGender').value = q.gender;
  if (q.ageMin) document.getElementById('fAgeMin').value = q.ageMin;
  if (q.ageMax) document.getElementById('fAgeMax').value = q.ageMax;
  document.getElementById('fDestUrl').value = q.destUrl || getAcctDestUrl(acct, q.product) || '';
  updateBuilderDestUrlHint();
  STATE.builderAdSets = JSON.parse(JSON.stringify(q.adsets || []));
  STATE.builderAdSets.forEach(as => {
    if (as.mediaSource !== 'local' && as.offer) ensureLanguagesForOffer(as.product, as.offer);
  });
  onBuilderStateChange();
  onBuilderIGChange();
  onBidStrategyChange();
  renderBuilderAdSets();
  if (q.campName) {
    STATE.campNameManual = true;
    const nameEl = document.getElementById('fCampName');
    if (nameEl) nameEl.value = q.campName;
  } else {
    STATE.campNameManual = false;
  }
  updateNamePreview();
  const sd = document.getElementById('fScheduleDate');
  const st = document.getElementById('fScheduleTime');
  if (sd) sd.value = q.scheduledDateIst || '';
  if (st) st.value = q.scheduledTimeIst || '';
  document.getElementById('btnSaveToQueueText').textContent = 'Update Staged Campaign';
  document.getElementById('btnCancelEdit').classList.remove('hidden');
}

async function handleValidateAll() {
  const items = getVisibleQueue().filter(q => q.selected);
  if (!items.length) return showErrorBanner('Select at least one campaign in the Queue to validate.');
  await withBusyAction('validate_queue', 'Validating Staged Campaigns...', 'Checking Meta pixels, URLs, and Drive creative folders.', 'btnValidate', async () => {
    try {
      await api('/api/validate', { method: 'POST', body: JSON.stringify({ items }) });
      await refreshBootstrapQuiet();
    } catch (e) { showErrorBanner(e.message); }
  });
}

function openConfirmLaunchModal() {
  const items = getVisibleQueue().filter(q => q.selected);
  if (!items.length) return showErrorBanner('Select at least one campaign in the Queue to launch.');
  document.getElementById('confirmLaunchDesc').textContent = `Ready to launch ${items.length} selected campaign(s). API counters & per-account locks will protect every account.`;
  document.getElementById('modalConfirmLaunch').classList.remove('hidden');
}

async function confirmLaunchExecution() {
  closeModal('modalConfirmLaunch');
  const items = getVisibleQueue().filter(q => q.selected);
  const statusEl = document.querySelector('input[name="launchStatusRadio"]:checked');
  const launchStatus = statusEl ? statusEl.value : 'ACTIVE';
  try {
    await api('/api/launch', { method: 'POST', body: JSON.stringify({ items, launchStatus }) });
  } catch (e) { showErrorBanner(e.message); }
}

async function resumeQueueItems(uids) {
  if (!Array.isArray(uids) || !uids.length) return;
  try {
    await api('/api/launch/resume', { method: 'POST', body: JSON.stringify({ uids }) });
    showToast(`Resuming ${uids.length} campaign(s) from saved checkpoint...`, 'info');
  } catch (e) { showErrorBanner(e.message); }
}

async function resumeAllInterruptedQueue() {
  const resumable = getVisibleQueue().filter(isQueueItemResumable);
  if (!resumable.length) return showErrorBanner('No interrupted or paused campaigns to continue.');
  await resumeQueueItems(resumable.map(q => q.uid));
}

async function discardQueueCampaign(uid, cpDone = 0) {
  if (!uid) return;
  if (!confirm(`Delete partial Meta campaign (${cpDone} Ad Set(s)) and reset this campaign to Draft?`)) return;
  try {
    const res = await api('/api/launch/discard', { method: 'POST', body: JSON.stringify({ uid }) });
    if (Array.isArray(res.items)) STATE.queue = res.items;
    renderQueue();
    if (!res.ok) {
      const errMsg = (res.results || []).map(r => r.error).filter(Boolean).join(' | ');
      return showErrorBanner(errMsg || 'Could not reset partial campaign.');
    }
    showToast('Deleted partial Meta campaign & reset to Draft!', 'success');
  } catch (e) { showErrorBanner(e.message); }
}

let LAUNCH_LOGS_CACHE = [];

async function openLaunchLogsModal() {
  document.getElementById('modalLaunchLogs')?.classList.remove('hidden');
  await refreshLaunchLogs(false);
}

async function refreshLaunchLogs(showFeedback = false) {
  try {
    const res = await api('/api/launch/logs');
    LAUNCH_LOGS_CACHE = Array.isArray(res.logs) ? res.logs : [];
    const sel = document.getElementById('launchLogAcctFilter');
    if (sel) {
      const accts = Array.from(new Set(LAUNCH_LOGS_CACHE.map(l => l.account).filter(Boolean))).sort();
      sel.innerHTML = `<option value="ALL">All Accounts</option>` + accts.map(a => `<option value="${esc(a)}">${esc(a)}</option>`).join('');
      if (window.AcctMulti) {
        AcctMulti.enhance('launchLogAcctFilter', { onChange: () => renderLaunchLogsModal() });
        AcctMulti.refresh('launchLogAcctFilter');
      }
    }
    renderLaunchLogsModal();
    if (showFeedback) showToast(`Loaded ${LAUNCH_LOGS_CACHE.length} Launch log(s).`, 'info');
  } catch (e) {
    showErrorBanner(e.message);
  }
}

function renderLaunchLogsModal() {
  const tbody = document.getElementById('launchLogsTableBody');
  if (!tbody) return;
  const q = String(document.getElementById('launchLogSearch')?.value || '').trim().toLowerCase();
  const rows = (LAUNCH_LOGS_CACHE || []).filter(l => {
    if (window.AcctMulti ? !AcctMulti.has('launchLogAcctFilter', l.account) : ((document.getElementById('launchLogAcctFilter')?.value || 'ALL') !== 'ALL' && l.account !== document.getElementById('launchLogAcctFilter')?.value)) return false;
    if (q) {
      const hay = `${l.account || ''} ${l.campaignName || ''} ${l.campaignId || ''} ${l.adsetName || ''} ${l.stage || ''} ${l.detail || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="py-6 text-center text-slate-400">No launch checkpoint logs recorded yet.</td></tr>';
    return;
  }
  tbody.innerHTML = rows.map(l => {
    const stCls = l.status === 'success' ? 'bg-emerald-100 text-emerald-800'
      : l.status === 'error' ? 'bg-rose-100 text-rose-800'
        : l.status === 'warning' ? 'bg-amber-100 text-amber-800'
          : 'bg-blue-100 text-blue-800';
    const dt = l.at ? new Date(l.at).toLocaleString('en-IN', { hour12: true }) : '';
    return `
      <tr class="hover:bg-slate-50 align-top">
        <td class="py-2 pr-2 text-[11px] text-slate-500 whitespace-nowrap">${esc(dt)}</td>
        <td class="py-2 pr-2 font-bold text-slate-900 whitespace-nowrap">${esc(l.account || '-')}</td>
        <td class="py-2 pr-2 whitespace-nowrap"><span class="px-2 py-0.5 rounded-full text-[10px] font-semibold ${stCls}">${esc(l.stage || l.status || 'INFO')}</span></td>
        <td class="py-2 pr-2 text-[11px]">
          <div class="font-semibold text-slate-800">${esc(l.campaignName || '-')}</div>
          ${l.adsetName ? `<div class="text-slate-500">${esc(l.adsetName)}</div>` : ''}
          ${l.campaignId ? `<div class="text-[10px] text-slate-400">Camp: ${esc(l.campaignId)}${l.adsetId ? ` · Set: ${esc(l.adsetId)}` : ''}</div>` : ''}
        </td>
        <td class="py-2 text-[11px] text-slate-700">${esc(l.detail || '')}</td>
      </tr>`;
  }).join('');
}

async function clearLaunchLogsFromModal() {
  if (!STATE.user || !STATE.user.adminUnlocked) {
    return showErrorBanner('Admin unlock required to clear Launch Logs.');
  }
  try {
    await api('/api/launch/logs', { method: 'DELETE' });
    LAUNCH_LOGS_CACHE = [];
    renderLaunchLogsModal();
    showToast('Launch checkpoint logs cleared.', 'info');
  } catch (e) { showErrorBanner(e.message); }
}

function renderLaunchHistory() {
  const wrap = document.getElementById('launchHistoryContainer');
  if (!STATE.launchHistory.length) {
    wrap.innerHTML = '<p class="text-xs text-slate-400">No launches yet.</p>';
    return;
  }
  wrap.innerHTML = STATE.launchHistory.slice(0, 12).map(h => `
    <div class="rounded-xl border border-slate-200 px-3 py-2 flex items-center justify-between gap-2 text-xs">
      <div class="min-w-0">
        <span class="font-bold text-slate-900">${esc(h.accountName)}</span> · <span class="font-medium">${esc(h.campaignName)}</span>
        <span class="text-[11px] text-slate-500">(${h.totalAds} ads · ${esc(h.launchedBy || 'Team')})</span>
      </div>
      ${h.adsManagerUrl ? `<a href="${esc(h.adsManagerUrl)}" target="_blank" class="text-[11px] font-semibold text-[#1877F2] hover:underline shrink-0">Ads Mgr ↗</a>` : ''}
    </div>
  `).join('');
}

// ══════════════════════════════════════════════════════════════════════════════
// MODE 2: PANEL CONTROL (Meta Ads Manager-style Hierarchy, ID Search & ABO Scaling)
// ══════════════════════════════════════════════════════════════════════════════
function parseMetaDateMs(iso) {
  if (!iso) return 0;
  const s = String(iso).trim().replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : 0;
}

function formatPanelCreatedDateHtml(createdTime) {
  const ms = parseMetaDateMs(createdTime);
  if (!ms) return '<span class="text-slate-400">—</span>';
  const d = new Date(ms);
  const dateStr = d.toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });
  const timeStr = d.toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  });
  const fullStr = d.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  });
  return `<div class="leading-tight" title="Launched / Created: ${esc(fullStr)} IST">
    <div class="font-semibold text-slate-800">${esc(dateStr)}</div>
    <div class="text-[10px] text-slate-400">${esc(timeStr)}</div>
  </div>`;
}

function mapClientPanelRow(r, mode) {
  return {
    ...r,
    _panelLevel: mode,
    createdTime: r.createdTime || '',
    createdTimeMs: parseMetaDateMs(r.createdTime),
    spendToday: Number(r.spendToday || 0),
    impressions: Number(r.impressions || 0),
    clicks: Number(r.clicks || 0),
    linkClicks: Number(r.linkClicks || 0),
    cpm: Number(r.cpm || 0),
    cpc: Number(r.cpc || 0),
    ctr: Number(r.ctr || 0),
    cvr: Number(r.cvr || 0),
    linkCvr: Number(r.linkCvr || 0),
    panelCvr: Number(r.panelCvr || 0),
    realSales: Number(r.realSales || 0),
    metaPurchases: Number(r.metaPurchases || 0),
    shopifyUnits: (r.shopifyUnits != null && r.shopifyUnits !== '') ? Number(r.shopifyUnits) : null,
    shopifyOrders: (r.shopifyOrders != null && r.shopifyOrders !== '') ? Number(r.shopifyOrders) : null,
    shopifyRevenue: (r.shopifyRevenue != null && r.shopifyRevenue !== '') ? Number(r.shopifyRevenue) : null,
    shopifyCpt: (r.shopifyCpt != null && r.shopifyCpt !== '') ? Number(r.shopifyCpt) : null,
    shopifyRoas: (r.shopifyRoas != null && r.shopifyRoas !== '') ? Number(r.shopifyRoas) : null,
    roas: Number(r.panelRoas != null ? r.panelRoas : (r.roas || 0)),
    panelRoas: Number(r.panelRoas != null ? r.panelRoas : (r.roas || 0)),
    realRoas: Number(r.realRoas || 0),
    purchRatio: (r.purchRatio != null && r.purchRatio !== '') ? Number(r.purchRatio) : null,
    purchRatioInfinite: !!r.purchRatioInfinite,
    cpt: r.cpt != null ? Number(r.cpt) : null,
    panelCpt: r.panelCpt != null ? Number(r.panelCpt) : null,
    selected: false,
    newName: r.name || '',
    newStatus: r.status,
    newBudgetRs: r.curBudgetRs || '',
    newBidRs: mode === 'campaigns' ? (r.curAdSetBidRs || '') : (r.curBidRs || ''),
    curAdSetBidMin: Number(r.curAdSetBidMin || 0),
    curAdSetBidMax: Number(r.curAdSetBidMax || 0),
    bidMixed: !!r.bidMixed,
    curAdSetRoas: Number(r.curAdSetRoas || 0),
    curAdSetRoasMin: Number(r.curAdSetRoasMin || 0),
    curAdSetRoasMax: Number(r.curAdSetRoasMax || 0),
    roasMixed: !!r.roasMixed,
    curRoas: Number(r.curRoas || 0),
    newRoas: mode === 'campaigns' ? (r.curAdSetRoas || '') : (r.curRoas || ''),
    aboBudgetOp: 'pct',
    aboBudgetVal: '',
    resultMsg: ''
  };
}

const PANEL_ALL_COLUMNS = [
  { id: 'curBudget', label: 'Cur Budget', sortKey: 'curBudget', desc: 'Current daily budget (CBO / ABO sets)' },
  { id: 'newBudget', label: 'New Budget', sortKey: null, desc: 'Editable budget input (CBO / ABO / Ad Set)' },
  { id: 'curBid', label: 'Cur Bid / ROAS', sortKey: 'curBid', desc: 'Current Bid Cap or Min ROAS goal' },
  { id: 'newBid', label: 'New Bid / ROAS', sortKey: null, desc: 'Editable Bid ₹ or Min ROAS x input' },
  { id: 'spend', label: 'Spend', sortKey: 'spend', desc: 'Total spend for selected date range' },
  { id: 'cpm', label: 'CPM', sortKey: 'cpm', desc: 'Cost per 1,000 impressions' },
  { id: 'ctr', label: 'CTR', sortKey: 'ctr', desc: 'Click-through rate (%)' },
  { id: 'cpc', label: 'CPC', sortKey: 'cpc', desc: 'Cost per click (₹)' },
  { id: 'linkClicks', label: 'Link Clicks', sortKey: 'linkClicks', desc: 'Unique/inline link clicks' },
  { id: 'cvr', label: 'Real CVR', sortKey: 'cvr', desc: 'Conversion rate % (Real Orders / Link Clicks)' },
  { id: 'panelCvr', label: 'Panel CVR', sortKey: 'panelCvr', desc: 'Conversion rate % (Meta Purchases / Link Clicks)' },
  { id: 'cpt', label: 'Real CPT', sortKey: 'cpt', desc: 'Cost per Real Order / Real Purchase (₹)' },
  { id: 'panelCpt', label: 'Panel CPT', sortKey: 'panelCpt', desc: 'Cost per Meta Purchase (₹)' },
  { id: 'purchases', label: 'Purchases', sortKey: 'purchases', desc: 'Standard Meta Purchases count' },
  { id: 'realSales', label: 'Real Orders', sortKey: 'sales', desc: 'Account Real Purchase / Real Order custom conversion' },
  { id: 'shopifyUnits', label: 'Shopify Units', sortKey: 'shopifyUnits', desc: 'Verified product units sold in Shopify matched via Meta Campaign / Ad Set / Ad UTM IDs' },
  { id: 'shopifyCpt', label: 'Shopify CPT', sortKey: 'shopifyCpt', desc: 'Spend ÷ Shopify Units (₹)' },
  { id: 'shopifyRoas', label: 'Shopify ROAS', sortKey: 'shopifyRoas', desc: 'Shopify Revenue ÷ Spend (x)' },
  { id: 'realRoas', label: 'Real ROAS', sortKey: 'realRoas', desc: 'Real Purchase / Real Order ROAS (x)' },
  { id: 'roas', label: 'Panel ROAS', sortKey: 'roas', desc: 'Meta Purchase Return on Ad Spend (x)' },
  { id: 'purchRatio', label: 'Purch / Real', sortKey: 'purchRatio', desc: 'Ratio: Meta Purchases ÷ Real Orders' }
];
const PANEL_COL_DEF_MAP = Object.fromEntries(PANEL_ALL_COLUMNS.map(c => [c.id, c]));

function normalizePanelColumnList(saved) {
  const out = [];
  const seen = new Set();
  for (const item of (Array.isArray(saved) ? saved : [])) {
    const id = item && item.id;
    if (id && PANEL_COL_DEF_MAP[id] && !seen.has(id)) {
      seen.add(id);
      out.push({ id, visible: item.visible !== false });
    }
  }
  for (const def of PANEL_ALL_COLUMNS) {
    if (!seen.has(def.id)) out.push({ id: def.id, visible: true });
  }
  return out;
}

function getPanelUserViewLocalKey() {
  const u = (STATE.user && STATE.user.username) ? String(STATE.user.username).trim().toLowerCase() : 'anon';
  return `meta_studio_panel_cols_user_${u}_v2`;
}

function getActivePanelUserView() {
  const uv = STATE.panelUserViews || { activeViewId: 'default', views: [] };
  if (uv.activeViewId && uv.activeViewId !== 'default') {
    return (uv.views || []).find(v => v.id === uv.activeViewId) || null;
  }
  return null;
}

function getPanelColumnsConfig() {
  if (Array.isArray(STATE.panelColumns) && STATE.panelColumns.length) return STATE.panelColumns;
  const activeView = getActivePanelUserView();
  if (activeView && Array.isArray(activeView.columns)) {
    STATE.panelColumns = normalizePanelColumnList(activeView.columns);
    return STATE.panelColumns;
  }
  const uv = STATE.panelUserViews || {};
  const defaultEntry = (uv.views || []).find(v => v.id === '__default__');
  if (defaultEntry && Array.isArray(defaultEntry.columns) && defaultEntry.columns.length) {
    STATE.panelColumns = normalizePanelColumnList(defaultEntry.columns);
    return STATE.panelColumns;
  }
  let saved = [];
  try {
    const raw = JSON.parse(localStorage.getItem(getPanelUserViewLocalKey()) || '[]');
    if (Array.isArray(raw)) saved = raw;
  } catch { }
  STATE.panelColumns = normalizePanelColumnList(saved);
  return STATE.panelColumns;
}

function persistPanelUserViewsToServer() {
  const uv = STATE.panelUserViews || { activeViewId: 'default', views: [] };
  api('/api/panel/views', {
    method: 'PUT',
    body: JSON.stringify(uv)
  }).catch(() => { });
}

function savePanelColumnsConfig(list) {
  const clean = normalizePanelColumnList(list);
  STATE.panelColumns = clean;
  if (!STATE.panelUserViews) STATE.panelUserViews = { activeViewId: 'default', views: [] };
  const uv = STATE.panelUserViews;
  const activeId = uv.activeViewId || 'default';
  if (activeId !== 'default') {
    const idx = (uv.views || []).findIndex(v => v.id === activeId);
    if (idx >= 0) {
      uv.views[idx] = { ...uv.views[idx], columns: clean.map(c => ({ id: c.id, visible: c.visible !== false })) };
    }
  } else {
    const defIdx = (uv.views || []).findIndex(v => v.id === '__default__');
    const defObj = { id: '__default__', name: 'Default View', columns: clean.map(c => ({ id: c.id, visible: c.visible !== false })) };
    if (defIdx >= 0) uv.views[defIdx] = defObj;
    else uv.views.unshift(defObj);
    try { localStorage.setItem(getPanelUserViewLocalKey(), JSON.stringify(clean)); } catch { }
  }
  persistPanelUserViewsToServer();
  const cntEl = document.getElementById('panelColCount');
  if (cntEl) cntEl.textContent = String(clean.filter(x => x.visible).length);
}

function renderPanelUserViewsControls() {
  const uv = STATE.panelUserViews || { activeViewId: 'default', views: [] };
  const customViews = (uv.views || []).filter(v => v && v.id && v.id !== '__default__');
  const activeId = customViews.some(v => v.id === uv.activeViewId) ? uv.activeViewId : 'default';
  uv.activeViewId = activeId;
  const optsHtml = `<option value="default" ${activeId === 'default' ? 'selected' : ''}>My Default View</option>`
    + customViews.map(v => `<option value="${esc(v.id)}" ${activeId === v.id ? 'selected' : ''}>${esc(v.name)}</option>`).join('');
  ['panelUserViewSelect', 'panelColModalViewSelect'].forEach(selId => {
    const el = document.getElementById(selId);
    if (el) el.innerHTML = optsHtml;
  });
  const ownerBadge = document.getElementById('panelColViewOwnerBadge');
  if (ownerBadge) ownerBadge.textContent = (STATE.user && (STATE.user.displayName || STATE.user.username)) || 'Me';
  const isCustom = activeId !== 'default';
  const renBtn = document.getElementById('btnRenamePanelView');
  const delBtn = document.getElementById('btnDeletePanelView');
  if (renBtn) renBtn.disabled = !isCustom;
  if (delBtn) delBtn.disabled = !isCustom;
  const cntEl = document.getElementById('panelColCount');
  if (cntEl) cntEl.textContent = String(getVisiblePanelColumns().length);
}

function switchPanelUserView(viewId) {
  if (!STATE.panelUserViews) STATE.panelUserViews = { activeViewId: 'default', views: [] };
  STATE.panelUserViews.activeViewId = String(viewId || 'default');
  STATE.panelColumns = null;
  getPanelColumnsConfig();
  persistPanelUserViewsToServer();
  renderPanelUserViewsControls();
  if (!document.getElementById('modalPanelColumns')?.classList.contains('hidden')) {
    renderPanelColumnsEditor();
  }
  renderPanelTable();
}

function createPanelUserViewPrompt() {
  const name = prompt('Name your new personal Panel View (visible only to you):', '');
  if (!name || !name.trim()) return;
  if (!STATE.panelUserViews) STATE.panelUserViews = { activeViewId: 'default', views: [] };
  const curCols = getPanelColumnsConfig().map(c => ({ id: c.id, visible: c.visible !== false }));
  const newView = {
    id: `view_${Date.now().toString(36)}`,
    name: name.trim(),
    columns: curCols
  };
  STATE.panelUserViews.views.push(newView);
  STATE.panelUserViews.activeViewId = newView.id;
  STATE.panelColumns = curCols;
  persistPanelUserViewsToServer();
  renderPanelUserViewsControls();
  renderPanelColumnsEditor();
  renderPanelTable();
  showToast(`Created personal view "${newView.name}"`, 'success');
}

function renameActivePanelUserViewPrompt() {
  const v = getActivePanelUserView();
  if (!v) return showToast('Select a custom view to rename (Default View stays named Default).', 'info');
  const next = prompt('Rename your personal view:', v.name || '');
  if (!next || !next.trim()) return;
  v.name = next.trim();
  persistPanelUserViewsToServer();
  renderPanelUserViewsControls();
  showToast(`Renamed view to "${v.name}"`, 'success');
}

function deleteActivePanelUserView() {
  const v = getActivePanelUserView();
  if (!v) return;
  if (!confirm(`Delete personal view "${v.name}"?`)) return;
  STATE.panelUserViews.views = (STATE.panelUserViews.views || []).filter(x => x.id !== v.id);
  STATE.panelUserViews.activeViewId = 'default';
  STATE.panelColumns = null;
  getPanelColumnsConfig();
  persistPanelUserViewsToServer();
  renderPanelUserViewsControls();
  renderPanelColumnsEditor();
  renderPanelTable();
  showToast(`Deleted view "${v.name}"`, 'info');
}

function getVisiblePanelColumns() {
  const cols = getPanelColumnsConfig().filter(c => c.visible && PANEL_COL_DEF_MAP[c.id]).map(c => PANEL_COL_DEF_MAP[c.id]);
  if (STATE.panelMode === 'accounts') {
    return cols.filter(c => !['curBudget', 'newBudget', 'curBid', 'newBid'].includes(c.id));
  }
  return cols;
}

function getAllExpandedTreeRows() {
  const list = [];
  Object.values(STATE.panelCampAdsets || {}).forEach(arr => { if (Array.isArray(arr)) list.push(...arr); });
  Object.values(STATE.panelAdsetAds || {}).forEach(arr => { if (Array.isArray(arr)) list.push(...arr); });
  return list;
}

function getAllEditablePanelRows() {
  const byId = new Map();
  for (const r of (STATE.panelRows || [])) { if (r && r.id) byId.set(String(r.id), r); }
  for (const r of getAllExpandedTreeRows()) { if (r && r.id && !byId.has(String(r.id))) byId.set(String(r.id), r); }
  return Array.from(byId.values());
}

function findPanelRowAny(id) {
  const target = String(id || '');
  return (STATE.panelRows || []).find(x => String(x.id) === target)
    || getAllExpandedTreeRows().find(x => String(x.id) === target)
    || null;
}

function getTickedPanelRowsAll() {
  return getAllEditablePanelRows().filter(r => r.selected);
}

function hasPanelRowPendingEdit(r) {
  if (!r) return false;
  const lvl = r._panelLevel || STATE.panelMode;
  if ((r.newName || '').trim() !== String(r.name || '').trim()) return true;
  if (r.newStatus && r.newStatus !== r.status) return true;
  if (lvl === 'ads') return false;
  if (lvl === 'campaigns') {
    if (r.isCbo && Number(r.newBudgetRs) > 0 && Number(r.newBudgetRs) !== Number(r.curBudgetRs)) return true;
    if (!r.isCbo && r.aboBudgetVal !== '' && r.aboBudgetVal != null && Number(r.aboBudgetVal) !== 0) return true;
    if (Number(r.newBidRs) > 0 && (r._bidEdited || r.bidMixed || Number(r.newBidRs) !== Number(r.curAdSetBidRs))) return true;
    if (Number(r.newRoas) > 0 && (r._roasEdited || r.roasMixed || Number(r.newRoas) !== Number(r.curAdSetRoas))) return true;
  } else {
    if (!r.isCbo && Number(r.newBudgetRs) > 0 && Number(r.newBudgetRs) !== Number(r.curBudgetRs)) return true;
    if (Number(r.newBidRs) > 0 && Number(r.newBidRs) !== Number(r.curBidRs)) return true;
    if (Number(r.newRoas) > 0 && Number(r.newRoas) !== Number(r.curRoas)) return true;
  }
  return false;
}

function getAboTargetSummary(r) {
  const includePaused = !!document.getElementById('panelIncludePaused')?.checked;
  if (includePaused || !r.aboActive || r.aboActive.count === 0) {
    return r.aboAll || { count: 0, setCount: 0, totalRs: 0, minRs: 0, maxRs: 0, uniformRs: 0 };
  }
  return r.aboActive;
}

function formatAboCurBudget(r) {
  const s = getAboTargetSummary(r);
  if (!s || s.count === 0) {
    return { main: '—', sub: `${r.adsetsCount || 0} sets (no daily)` };
  }
  const perSet = s.uniformRs > 0 ? `₹${s.uniformRs}/set` : `₹${s.minRs}–₹${s.maxRs}/set`;
  const includePaused = !!document.getElementById('panelIncludePaused')?.checked;
  const scopeLbl = (!includePaused && r.aboActive?.count > 0) ? 'active' : 'sets';
  return {
    main: perSet,
    sub: `${s.count} ${scopeLbl} · ₹${s.totalRs} sum${r.aboHasMoreAdsets ? '+' : ''}`
  };
}

function formatAboNewPreview(r) {
  const raw = r.aboBudgetVal;
  if (raw === '' || raw === null || raw === undefined) return '';
  const val = Number(raw);
  if (!Number.isFinite(val) || val === 0) return '';
  const op = r.aboBudgetOp || 'pct';
  if (op === 'set' && val <= 0) return '';
  const s = getAboTargetSummary(r);
  if (!s || s.count === 0) return 'No daily-budget ad sets found';

  if (op === 'set') {
    const next = Math.max(1, Math.round(val));
    return `→ ₹${next}/set (${s.count} sets · ₹${next * s.count} sum)`;
  }
  if (op === 'pct') {
    const nMin = Math.max(100, Math.round(s.minRs * (1 + val / 100)));
    const nMax = Math.max(100, Math.round(s.maxRs * (1 + val / 100)));
    const nTot = Math.max(s.count * 100, Math.round(s.totalRs * (1 + val / 100)));
    return nMin === nMax
      ? `→ ₹${nMin}/set (₹${nMin * s.count} sum)`
      : `→ ₹${nMin}–₹${nMax}/set (~₹${nTot} sum)`;
  }
  const nMin = Math.max(100, Math.round(s.minRs + val));
  const nMax = Math.max(100, Math.round(s.maxRs + val));
  const nTot = Math.max(s.count * 100, Math.round(s.totalRs + val * s.count));
  return nMin === nMax
    ? `→ ₹${nMin}/set (₹${nMin * s.count} sum)`
    : `→ ₹${nMin}–₹${nMax}/set (~₹${nTot} sum)`;
}

function updatePanelChrome() {
  const mode = STATE.panelMode;
  const isLogs = mode === 'logs';
  const isAccounts = mode === 'accounts';
  ['campaigns', 'adsets', 'ads', 'accounts', 'logs'].forEach(m => {
    const btn = document.getElementById(`panelSubBtn-${m}`);
    if (btn) {
      btn.className = m === mode
        ? 'px-3 py-1.5 rounded-lg bg-white text-indigo-700 shadow-sm inline-flex items-center gap-1.5'
        : 'px-3 py-1.5 rounded-lg text-slate-600 hover:text-slate-900 inline-flex items-center gap-1.5';
    }
    const badge = document.getElementById(`panelTabBadge-${m}`);
    if (badge) {
      const cnt = m === 'logs' ? (STATE.panelLogs || []).length : (m === mode ? STATE.panelRows : (STATE.panelCache[m] || [])).length;
      if (cnt > 0) {
        badge.textContent = cnt;
        badge.classList.remove('hidden');
      } else {
        badge.classList.add('hidden');
      }
    }
  });

  document.getElementById('panelTableWrap')?.classList.toggle('hidden', isLogs);
  document.getElementById('panelLogsView')?.classList.toggle('hidden', !isLogs);

  const isReadOnlyTab = isLogs || isAccounts;
  const isAds = mode === 'ads' || isReadOnlyTab;
  const budgetGrp = document.getElementById('panelQuickBudgetGroup');
  const bidGrp = document.getElementById('panelQuickBidGroup');
  if (budgetGrp) budgetGrp.classList.toggle('hidden', isAds);
  if (bidGrp) bidGrp.classList.toggle('hidden', isAds);
  const pushBtn = document.getElementById('btnPanelPush');
  if (pushBtn) pushBtn.classList.toggle('hidden', isReadOnlyTab);

  const allTicked = getTickedPanelRowsAll();
  const tickedCount = allTicked.length;
  const colCntEl = document.getElementById('panelColCount');
  if (colCntEl) colCntEl.textContent = String(getVisiblePanelColumns().length);
  const collapseBtn = document.getElementById('btnPanelCollapseAll');
  if (collapseBtn) {
    const hasOpen = mode === 'campaigns' && ((STATE.panelExpandedCamps && STATE.panelExpandedCamps.size > 0) || (STATE.panelExpandedAdsets && STATE.panelExpandedAdsets.size > 0));
    collapseBtn.classList.toggle('hidden', !hasOpen);
  }
  const bulkDupBtn = document.getElementById('btnPanelBulkDup');
  const bulkDupLbl = document.getElementById('btnPanelBulkDupLabel');
  if (bulkDupBtn && bulkDupLbl) {
    const tickedCamps = (STATE.panelRows || []).filter(r => r.selected).length;
    if (mode === 'campaigns' && tickedCamps > 0) {
      bulkDupLbl.textContent = `Duplicate Checked (${tickedCamps})`;
      bulkDupBtn.classList.remove('hidden');
    } else {
      bulkDupBtn.classList.add('hidden');
    }
  }
  const drillBtn = document.getElementById('btnPanelDrill');
  const drillLbl = document.getElementById('btnPanelDrillLabel');
  if (drillBtn && drillLbl) {
    const topTicked = (STATE.panelRows || []).filter(r => r.selected).length;
    if (mode === 'campaigns' && topTicked > 0) {
      drillLbl.textContent = `View Ad Sets (${topTicked}) →`;
      drillBtn.classList.remove('hidden');
    } else if (mode === 'adsets' && topTicked > 0) {
      drillLbl.textContent = `View Ads (${topTicked}) →`;
      drillBtn.classList.remove('hidden');
    } else {
      drillBtn.classList.add('hidden');
    }
  }

  const pushLbl = document.getElementById('btnPanelPushLabel');
  if (pushLbl) {
    pushLbl.textContent = tickedCount > 0 ? `Push Edits (${tickedCount})` : 'Push Edits';
  }

  // Render Meta-style breadcrumb & active filter chips
  const bc = document.getElementById('panelBreadcrumbBar');
  if (bc) {
    const campChips = STATE.panelFilterCampaigns || [];
    const asChips = STATE.panelFilterAdSets || [];
    let leftHtml = '';
    if (mode === 'campaigns') {
      leftHtml = `<span class="font-bold text-slate-800">Campaigns Tree</span>
        ${tickedCount > 0 ? `<span class="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 font-semibold">${tickedCount} ticked across Campaign / Ad Sets / Ads</span>` : '<span class="text-slate-400">Sorted by State → Account Series · click ▸ on any Campaign to open Ad Sets underneath · click ▸ on Ad Set to view Live Ads</span>'}`;
    } else if (mode === 'accounts') {
      leftHtml = `<span class="font-bold text-slate-800">Account Detail Overview</span>
        <span class="text-slate-400">Account-level totals &amp; averages across Real vs Panel metrics (Read-only)</span>`;
    } else if (mode === 'adsets') {
      const filterDesc = campChips.length === 1
        ? `${campChips[0].name}`
        : `${campChips.length} Campaigns`;
      leftHtml = `
        <button onclick="setPanelMode('campaigns', { keepFilter: true })" class="font-semibold text-indigo-600 hover:underline">← Campaigns</button>
        <span class="text-slate-300">›</span>
        <span class="font-bold text-slate-800">Ad Sets</span>
        ${campChips.length
          ? `<span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-blue-50 text-blue-800 border border-blue-200 font-semibold">
               <span>Filtered by Campaign: ${esc(filterDesc)}</span>
               <button onclick="clearPanelHierarchyFilter('campaigns')" class="text-blue-600 hover:text-rose-600 font-bold" title="Show all Ad Sets">✕</button>
             </span>`
          : '<span class="text-slate-400">All Ad Sets · click any ad set or "Ads →" to view Ads</span>'}`;
    } else {
      const asDesc = asChips.length === 1 ? asChips[0].name : `${asChips.length} Ad Sets`;
      const campDesc = campChips.length === 1 ? campChips[0].name : `${campChips.length} Campaigns`;
      leftHtml = `
        <button onclick="setPanelMode('campaigns', { keepFilter: true })" class="font-semibold text-indigo-600 hover:underline">← Campaigns</button>
        <span class="text-slate-300">›</span>
        <button onclick="setPanelMode('adsets', { keepFilter: true })" class="font-semibold text-indigo-600 hover:underline">Ad Sets</button>
        <span class="text-slate-300">›</span>
        <span class="font-bold text-slate-800">Ads</span>
        ${asChips.length
          ? `<span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-blue-50 text-blue-800 border border-blue-200 font-semibold">
               <span>Ad Set: ${esc(asDesc)}</span>
               <button onclick="clearPanelHierarchyFilter('adsets')" class="text-blue-600 hover:text-rose-600 font-bold" title="Clear Ad Set filter">✕</button>
             </span>`
          : (campChips.length
            ? `<span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-blue-50 text-blue-800 border border-blue-200 font-semibold">
                 <span>Campaign: ${esc(campDesc)}</span>
                 <button onclick="clearPanelHierarchyFilter('campaigns')" class="text-blue-600 hover:text-rose-600 font-bold" title="Clear Campaign filter">✕</button>
               </span>`
            : '<span class="text-slate-400">All Ads</span>')}`;
    }
    bc.innerHTML = `<div class="flex flex-wrap items-center gap-2">${leftHtml}</div>`;
  }
}

function getPanelDatePayload() {
  const preset = document.getElementById('panelDatePreset')?.value || 'today';
  if (preset === 'custom') {
    return {
      datePreset: 'custom',
      since: document.getElementById('panelDateSince')?.value || '',
      until: document.getElementById('panelDateUntil')?.value || ''
    };
  }
  return { datePreset: preset, since: '', until: '' };
}

function getPanelDateShortLabel() {
  const preset = document.getElementById('panelDatePreset')?.value || 'today';
  const map = {
    today: 'Today',
    yesterday: 'Yest',
    last_3d: '3d',
    last_7d: '7d',
    last_14d: '14d',
    last_30d: '30d',
    this_month: 'Month',
    maximum: 'Max',
    custom: 'Range'
  };
  return map[preset] || 'Today';
}

function onPanelDatePresetChange() {
  const preset = document.getElementById('panelDatePreset')?.value || 'today';
  saveUserPrefs({ panelDatePreset: preset });
  const customWrap = document.getElementById('panelDateCustomWrap');
  if (customWrap) customWrap.classList.toggle('hidden', preset !== 'custom');
  if (preset !== 'custom') {
    if ((STATE.panelRows || []).length || (STATE.panelCache.campaigns || []).length) {
      loadPanelData();
    }
  }
}

function updatePanelDateSortBtn() {
  // Header ⇅ pills now reflect sort state directly inside renderPanelTable
}

// Click header ⇅: 1st click = High→Low (↓), 2nd click = Low→High (↑), 3rd click = Reset to State -> Account Series
function togglePanelMetricSort(metric) {
  const cur = document.getElementById('panelSortBy')?.value || 'state_series';
  let next = `${metric}_desc`;
  if (cur === `${metric}_desc`) next = `${metric}_asc`;
  else if (cur === `${metric}_asc`) next = 'state_series';
  setPanelSort(next);
}

function togglePanelDateSort() {
  togglePanelMetricSort('created');
}

function setPanelSort(val) {
  const el = document.getElementById('panelSortBy');
  if (el && el.value !== val) el.value = val;
  updatePanelDateSortBtn();
  renderPanelTable();
}

function onPanelMetricPresetChange() {
  const p = document.getElementById('panelMetricPreset')?.value || 'all';
  const maxEl = document.getElementById('panelFilterMaxSpend');
  const minEl = document.getElementById('panelFilterMinCpt');
  const spendOpEl = document.getElementById('panelSpendOp');
  const cptOpEl = document.getElementById('panelCptOp');
  if (p === 'spend_lt_50') {
    if (spendOpEl) spendOpEl.value = 'lt';
    if (maxEl) maxEl.value = '50';
    if (minEl) minEl.value = '';
  } else if (p === 'cpt_gt_300') {
    if (cptOpEl) cptOpEl.value = 'gt';
    if (maxEl) maxEl.value = '';
    if (minEl) minEl.value = '300';
  } else if (p === 'cpt_gt_350') {
    if (cptOpEl) cptOpEl.value = 'gt';
    if (maxEl) maxEl.value = '';
    if (minEl) minEl.value = '350';
  } else if (p === 'all' || p === 'high_spend_nosale') {
    if (spendOpEl) spendOpEl.value = 'gte';
    if (cptOpEl) cptOpEl.value = 'gte';
    if (maxEl) maxEl.value = '';
    if (minEl) minEl.value = '';
  }
  renderPanelTable();
}

const _uiDebounceTimers = new Map();
function debounceUi(key, fn, waitMs = 180) {
  if (_uiDebounceTimers.has(key)) clearTimeout(_uiDebounceTimers.get(key));
  _uiDebounceTimers.set(key, setTimeout(() => {
    _uiDebounceTimers.delete(key);
    fn();
  }, waitMs));
}

function renderWindowMoreRow(shownCount, totalCount, colSpan, moreFnName, allFnName, unit = 'rows') {
  if (shownCount >= totalCount) return '';
  const rem = totalCount - shownCount;
  return `<tr class="bg-slate-50 border-t border-slate-200"><td colspan="${colSpan}" class="px-4 py-2.5 text-center text-xs text-slate-600">
    Showing <strong>${shownCount}</strong> of <strong>${totalCount}</strong> ${esc(unit)} (${rem} more hidden for speed)
    <button type="button" onclick="${moreFnName}(200, false)" class="ml-2 px-2.5 py-1 rounded-lg bg-indigo-600 text-white font-semibold hover:bg-indigo-700 text-[11px]">Show +${Math.min(200, rem)} more</button>
    <button type="button" onclick="${allFnName}()" class="ml-1 px-2.5 py-1 rounded-lg bg-white border border-slate-300 text-slate-700 font-semibold hover:bg-slate-100 text-[11px]">Show All (${totalCount})</button>
  </td></tr>`;
}

function scheduleRenderPanelTable(resetLimit = false) {
  if (resetLimit) STATE.panelRenderLimit = 150;
  debounceUi('panelTable', renderPanelTable, 180);
}
function showMorePanelRows(add = 200, showAll = false) {
  STATE.panelRenderLimit = showAll ? 100000 : ((STATE.panelRenderLimit || 150) + add);
  renderPanelTable();
}
function showMoreAnalyzerRows(add = 200, showAll = false) {
  STATE.analyzerRenderLimit = showAll ? 100000 : ((STATE.analyzerRenderLimit || 150) + add);
  renderAnalyzerTable();
}
function showMoreAslRows(add = 200, showAll = false) {
  STATE.aslRenderLimit = showAll ? 100000 : ((STATE.aslRenderLimit || 150) + add);
  renderAslCampaignsTable();
}
function scheduleRenderAslTable(resetLimit = false) {
  if (resetLimit) STATE.aslRenderLimit = 150;
  debounceUi('aslTable', renderAslCampaignsTable, 180);
}
function scheduleRenderTopAds() {
  debounceUi('topAds', renderTopAdsCurrentLever, 180);
}
function scheduleRenderAgeCampaigns() {
  debounceUi('ageCamps', renderAgeCampaignsList, 180);
}

function onPanelCustomThresholdInput() {
  const pEl = document.getElementById('panelMetricPreset');
  if (pEl) pEl.value = 'custom';
  scheduleRenderPanelTable(true);
}

function applyPanelFilterPill(kind) {
  const stEl = document.getElementById('panelStatusFilter');
  const pEl = document.getElementById('panelMetricPreset');
  const maxEl = document.getElementById('panelFilterMaxSpend');
  const minEl = document.getElementById('panelFilterMinCpt');
  const spendOpEl = document.getElementById('panelSpendOp');
  const cptOpEl = document.getElementById('panelCptOp');
  if (kind === 'active') {
    if (stEl) stEl.value = (stEl.value === 'ACTIVE') ? 'ALL' : 'ACTIVE';
  } else if (kind === 'spend_lt_50') {
    if (pEl) pEl.value = 'spend_lt_50';
    if (spendOpEl) spendOpEl.value = 'lt';
    if (maxEl) maxEl.value = '50';
    if (minEl) minEl.value = '';
  } else if (kind === 'cpt_gt_300') {
    if (pEl) pEl.value = 'cpt_gt_300';
    if (cptOpEl) cptOpEl.value = 'gt';
    if (maxEl) maxEl.value = '';
    if (minEl) minEl.value = '300';
  } else if (kind === 'cpt_gt_350') {
    if (pEl) pEl.value = 'cpt_gt_350';
    if (cptOpEl) cptOpEl.value = 'gt';
    if (maxEl) maxEl.value = '';
    if (minEl) minEl.value = '350';
  } else if (kind === 'reset') {
    if (stEl) stEl.value = 'ALL';
    if (pEl) pEl.value = 'all';
    if (spendOpEl) spendOpEl.value = 'gte';
    if (cptOpEl) cptOpEl.value = 'gte';
    if (maxEl) maxEl.value = '';
    if (minEl) minEl.value = '';
    ['panelAcctFilter', 'panelProductFilter', 'panelBudgetModeFilter', 'panelGoalFilter'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.value = 'ALL';
    });
    const cfEl = document.getElementById('panelCreatedFrom');
    const ctEl = document.getElementById('panelCreatedTo');
    if (cfEl) cfEl.value = '';
    if (ctEl) ctEl.value = '';
    const rvEl = document.getElementById('panelRuleVal');
    if (rvEl) rvEl.value = '';
    STATE.panelMetricRules = [];
    renderPanelActiveRulesBar();
    const sEl = document.getElementById('panelSearch');
    if (sEl) sEl.value = '';
    const exEl = document.getElementById('panelSearchExclude');
    if (exEl) exEl.value = '';
  }
  renderPanelTable();
}

function getPanelScopeKey(mode) {
  const camps = (STATE.panelFilterCampaigns || []).map(c => String(c.id)).sort().join(',');
  const adsets = (STATE.panelFilterAdSets || []).map(a => String(a.id)).sort().join(',');
  const dp = getPanelDatePayload();
  const dKey = `${dp.datePreset}:${dp.since}:${dp.until}`;
  if (mode === 'campaigns') return `ALL|${dKey}`;
  if (mode === 'adsets') return `${camps ? 'CAMP:' + camps : 'ALL'}|${dKey}`;
  if (adsets) return `AS:${adsets}|${dKey}`;
  if (camps) return `CAMP:${camps}|${dKey}`;
  return `ALL|${dKey}`;
}

async function setPanelMode(mode, opts = {}) {
  const prevMode = STATE.panelMode;
  saveUserPrefs({ panelMode: mode });
  if (mode === 'logs') {
    if (prevMode !== 'logs') STATE.panelCache[prevMode] = STATE.panelRows;
    STATE.panelMode = 'logs';
    updatePanelChrome();
    await loadPanelEditLogs(false);
    return;
  }
  if (prevMode === mode && !opts.force) {
    updatePanelChrome();
    renderPanelTable();
    return;
  }

  // Persist current tab's rows in cache before switching (ignore logs tab)
  if (prevMode !== 'logs') STATE.panelCache[prevMode] = STATE.panelRows;
  STATE.panelCacheScope = STATE.panelCacheScope || {};

  // Meta Ads Manager hierarchy rules:
  // - If rows ARE ticked on parent tab, scope strictly to those rows and auto-fetch.
  // - If NO rows are ticked on parent tab (and not using a breadcrumb link), clear stale child/parent filters so all items in that tab show cleanly.
  let shouldAutoFetch = false;
  if (!opts.keepFilter) {
    if (prevMode === 'campaigns' && (mode === 'adsets' || mode === 'ads')) {
      const ticked = (STATE.panelCache.campaigns || []).filter(r => r.selected);
      if (ticked.length > 0) {
        STATE.panelFilterCampaigns = ticked.map(c => ({ id: c.id, name: c.name, account: c.account }));
        STATE.panelFilterAdSets = [];
        const searchEl = document.getElementById('panelSearch');
        if (searchEl) searchEl.value = '';
        shouldAutoFetch = true;
      } else if (STATE.panelFilterCampaigns.length || STATE.panelFilterAdSets.length) {
        STATE.panelFilterCampaigns = [];
        STATE.panelFilterAdSets = [];
        STATE.panelCache[mode] = [];
        shouldAutoFetch = true;
      }
    } else if (prevMode === 'adsets' && mode === 'ads') {
      const ticked = (STATE.panelCache.adsets || []).filter(r => r.selected);
      if (ticked.length > 0) {
        STATE.panelFilterAdSets = ticked.map(a => ({ id: a.id, name: a.name, account: a.account, campaignId: a.campaignId, campaignName: a.campaignName }));
        const searchEl = document.getElementById('panelSearch');
        if (searchEl) searchEl.value = '';
        shouldAutoFetch = true;
      } else if (STATE.panelFilterAdSets.length) {
        STATE.panelFilterAdSets = [];
        STATE.panelCache.ads = [];
        shouldAutoFetch = true;
      }
    } else if (mode === 'campaigns') {
      // Moving back to Campaigns keeps campaign list intact
    } else if (mode === 'adsets' && prevMode === 'ads') {
      STATE.panelFilterAdSets = [];
    }
  }

  const targetScope = getPanelScopeKey(mode);
  if (mode === 'accounts' && (!STATE.panelCache.accounts || !STATE.panelCache.accounts.length || STATE.panelCacheScope.accounts !== targetScope)) {
    shouldAutoFetch = true;
  } else if (mode !== 'campaigns' && mode !== 'accounts' && STATE.panelCacheScope[mode] && STATE.panelCacheScope[mode] !== targetScope) {
    STATE.panelCache[mode] = [];
    shouldAutoFetch = true;
  }
  if (!shouldAutoFetch && mode !== 'campaigns' && mode !== 'accounts' && (!STATE.panelCache[mode] || !STATE.panelCache[mode].length) && targetScope === 'ALL' && (STATE.panelCache.campaigns || []).length > 0) {
    shouldAutoFetch = true;
  }

  STATE.panelMode = mode;
  if (shouldAutoFetch) {
    STATE.panelRows = [];
    renderPanelTable();
    await loadPanelData();
    return;
  }

  STATE.panelRows = STATE.panelCache[mode] || [];
  renderPanelTable();
}

async function drillPanelCampaignToAdSets(campId) {
  const camp = STATE.panelRows.find(x => x.id === campId) || (STATE.panelCache.campaigns || []).find(x => x.id === campId);
  if (!camp) return;
  if (STATE.panelMode === 'campaigns') STATE.panelCache.campaigns = STATE.panelRows;
  STATE.panelFilterCampaigns = [{ id: camp.id, name: camp.name, account: camp.account }];
  STATE.panelFilterAdSets = [];
  const searchEl = document.getElementById('panelSearch');
  if (searchEl) searchEl.value = '';
  STATE.panelMode = 'adsets';
  STATE.panelRows = [];
  renderPanelTable();
  await loadPanelData();
}

async function drillPanelAdSetToAds(adsetId) {
  const asRow = STATE.panelRows.find(x => x.id === adsetId) || (STATE.panelCache.adsets || []).find(x => x.id === adsetId);
  if (!asRow) return;
  if (STATE.panelMode === 'adsets') STATE.panelCache.adsets = STATE.panelRows;
  STATE.panelFilterAdSets = [{ id: asRow.id, name: asRow.name, account: asRow.account, campaignId: asRow.campaignId, campaignName: asRow.campaignName }];
  const searchEl = document.getElementById('panelSearch');
  if (searchEl) searchEl.value = '';
  STATE.panelMode = 'ads';
  STATE.panelRows = [];
  renderPanelTable();
  await loadPanelData();
}

async function drillPanelSelected() {
  const ticked = STATE.panelRows.filter(r => r.selected);
  if (!ticked.length) return showErrorBanner('Tick at least one row first.');
  if (STATE.panelMode === 'campaigns') {
    await setPanelMode('adsets');
  } else if (STATE.panelMode === 'adsets') {
    await setPanelMode('ads');
  }
}

async function clearPanelHierarchyFilter(which) {
  if (which === 'campaigns') {
    STATE.panelFilterCampaigns = [];
    STATE.panelFilterAdSets = [];
  } else if (which === 'adsets') {
    STATE.panelFilterAdSets = [];
  }
  await loadPanelData();
}

async function loadPanelData(mergeExisting = false) {
  const acctList = AcctMulti.list('panelAccountFilter');
  const acct = acctList.includes('ALL') ? 'ALL' : acctList.join(' + ');
  const includePaused = document.getElementById('panelIncludePaused').checked;
  const mode = STATE.panelMode;
  const label = mode === 'campaigns' ? 'Campaigns' : (mode === 'accounts' ? 'Account Details' : (mode === 'ads' ? 'Ads' : 'Ad Sets'));
  const scopeCamps = STATE.panelFilterCampaigns || [];
  const scopeAdsets = STATE.panelFilterAdSets || [];
  const subLabel = mode === 'adsets' && scopeCamps.length
    ? `Fetching Ad Sets for ${scopeCamps.length} selected campaign(s)...`
    : (mode === 'ads' && (scopeAdsets.length || scopeCamps.length)
      ? `Fetching Ads for selected ${scopeAdsets.length ? 'ad set(s)' : 'campaign(s)'}...`
      : `Fetching ${acct === 'ALL' ? 'all available accounts' : acct} from Meta. Please wait.`);

  await withBusyAction('panel_load', `Loading Live ${label}...`, subLabel, 'btnPanelLoad', async () => {
    try {
      const datePayload = getPanelDatePayload();
      if (datePayload.datePreset === 'custom' && (!datePayload.since || !datePayload.until)) {
        showErrorBanner('Select both Start and End dates for Custom date range.');
        return;
      }
      const payload = { view: mode, accounts: acctList, includePaused, ...datePayload };
      if (mode === 'adsets' && scopeCamps.length) {
        payload.scopeItems = scopeCamps.map(c => ({ id: c.id, account: c.account }));
      } else if (mode === 'ads') {
        if (scopeAdsets.length) payload.adsetScope = scopeAdsets.map(a => ({ id: a.id, account: a.account }));
        else if (scopeCamps.length) payload.campaignScope = scopeCamps.map(c => ({ id: c.id, account: c.account }));
      }

      const res = await api('/api/panel/fetch', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      const freshRows = (res.rows || []).map(r => mapClientPanelRow(r, mode));
      if (mode === 'ads' && (res.rows || []).length && res.rows[0].impressions === undefined && res.rows[0].effectiveBudgetRs !== undefined) {
        showToast('Server is running older Panel code — restart START_STUDIO.bat / node server.js so Ads view loads properly.', 'error');
      }
      if (mergeExisting && acct !== 'ALL') {
        STATE.panelRows = [...STATE.panelRows.filter(x => !acctList.includes(x.account)), ...freshRows];
      } else {
        STATE.panelRows = freshRows;
        if (mode === 'accounts') {
          STATE.panelSummaryRow = res.summary ? mapClientPanelRow(res.summary, 'accounts') : null;
        }
        if (mode === 'campaigns') {
          STATE.panelCampAdsets = {};
          STATE.panelAdsetAds = {};
          STATE.panelExpandedCamps = new Set();
          STATE.panelExpandedAdsets = new Set();
        }
      }
      STATE.panelCache[mode] = STATE.panelRows;
      STATE.panelCacheScope = STATE.panelCacheScope || {};
      STATE.panelCacheScope[mode] = getPanelScopeKey(mode);

      const rl = res.rateLimitedAccounts || [];
      if (rl.length) {
        showRateLimitPopup(rl, 'panel');
      } else if (!mergeExisting) {
        hideRateLimitPopup();
      } else {
        STATE.rateLimitAlertItems = STATE.rateLimitAlertItems.filter(x => !acctList.includes(x.account));
        if (!STATE.rateLimitAlertItems.length) hideRateLimitPopup();
        else renderRateLimitPopup();
      }
      const skippedTxt = rl.length ? ` · Skipped (API Limit): ${rl.map(x => x.account).join(', ')}` : '';
      const errTxt = res.errors && res.errors.length ? ` · Errors: ${res.errors.join(', ')}` : '';
      document.getElementById('panelMetaSummary').textContent = `Loaded ${STATE.panelRows.length} ${label.toLowerCase()}${skippedTxt}${errTxt}`;
      populatePanelAccountFilter();
      populatePanelStateFilter();
      populatePanelCampFilter();
      renderPanelTable();
      refreshTeamStatusQuiet();
    } catch (e) { showErrorBanner(e.message); }
  });
}

function clearPanelSearch() {
  const el = document.getElementById('panelSearch');
  if (el) el.value = '';
  renderPanelTable();
}

function clearPanelExcludeSearch() {
  const el = document.getElementById('panelSearchExclude');
  if (el) el.value = '';
  renderPanelTable();
}

function handlePanelSearchEnter() {
  const q = (document.getElementById('panelSearch').value || '').trim();
  if (!q) return;
  const filtered = getFilteredPanelRows();
  if (!filtered.length && /\d{6,}/.test(q)) {
    lookupPanelIdFromSearch();
  }
}

async function lookupPanelIdFromSearch() {
  const q = (document.getElementById('panelSearch').value || '').trim();
  if (!/\d{6,}/.test(q)) {
    return showErrorBanner('Enter a numeric Campaign ID, Ad Set ID, or Ad ID (6+ digits) to look up on Meta.');
  }
  const acctList = AcctMulti.list('panelAccountFilter');
  const acct = acctList.includes('ALL') ? 'ALL' : acctList.join(' + ');
  const mode = STATE.panelMode;
  const datePayload = getPanelDatePayload();
  await withBusyAction('panel_lookup', 'Looking up ID on Meta...', `Searching ${acct === 'ALL' ? 'all accounts' : acct} for "${q}"`, null, async () => {
    try {
      const res = await api('/api/panel/lookup', {
        method: 'POST',
        body: JSON.stringify({ query: q, view: mode, accounts: acctList, ...datePayload })
      });
      const freshRows = (res.rows || []).map(r => mapClientPanelRow(r, mode));
      if (!freshRows.length) {
        showToast(`No ${mode} found on Meta for ID "${q}"`, 'warn');
        document.getElementById('panelMetaSummary').textContent = `0 ${mode} matched ID "${q}" on Meta`;
        return;
      }
      // Merge looked-up rows into panelRows without duplicates so user sees them immediately
      const existingMap = new Map(STATE.panelRows.map(r => [r.id, r]));
      freshRows.forEach(r => existingMap.set(r.id, r));
      STATE.panelRows = Array.from(existingMap.values());
      STATE.panelCache[mode] = STATE.panelRows;
      document.getElementById('panelMetaSummary').textContent = `Found ${freshRows.length} ${mode} matching ID from Meta`;
      renderPanelTable();
      showToast(`Found ${freshRows.length} match(es) on Meta!`, 'success');
    } catch (e) { showErrorBanner(e.message); }
  });
}

function copyPanelId(id, evt) {
  if (evt) evt.stopPropagation();
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(String(id)).then(() => showToast(`Copied ID: ${id}`, 'success')).catch(() => { });
  } else {
    showToast(`ID: ${id}`, 'info');
  }
}

function uiResolveState(rawName) {
  if (typeof rawName !== 'string' || !rawName.trim()) return 'Unmapped';
  if (/\bdelhi\b[\s\-_()]*\b(?:up|uttar\s*pradesh)\b/i.test(rawName) || /\b(?:up|uttar\s*pradesh)\b[\s\-_()]*\bdelhi\b/i.test(rawName)) return 'Delhi UP';
  if (/\bdelhi\b[\s\-_()]*\b(?:hr|haryana)\b/i.test(rawName) || /\b(?:hr|haryana)\b[\s\-_()]*\bdelhi\b/i.test(rawName)) return 'Delhi HR';
  if (/\bdelhi\b[\s\-_()]*\bmain\b/i.test(rawName) || /\bnew\s+delhi\b/i.test(rawName)) return 'Delhi Main';
  const low = ' ' + rawName.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
  const full = [
    ['andhra pradesh', 'Andhra Pradesh'], ['telangana', 'Telangana'], ['kerala', 'Kerala'], ['delhi', 'Delhi Main'],
    ['gujarat', 'Gujarat'], ['rajasthan', 'Rajasthan'], ['uttar pradesh', 'Uttar Pradesh'], ['madhya pradesh', 'Madhya Pradesh'],
    ['karnataka', 'Karnataka'], ['tamil nadu', 'Tamil Nadu'], ['tamilnadu', 'Tamil Nadu'], ['west bengal', 'West Bengal'],
    ['north bengal', 'West Bengal'], ['bihar', 'Bihar'], ['haryana', 'Haryana'], ['punjab', 'Punjab'],
    ['maharashtra', 'Maharashtra'], ['odisha', 'Odisha'], ['assam', 'Assam'], ['jharkhand', 'Jharkhand'],
    ['chhattisgarh', 'Chhattisgarh'], ['uttarakhand', 'Uttarakhand'], ['himachal pradesh', 'Himachal Pradesh'],
    ['goa', 'Goa'], ['jammu & kashmir', 'Jammu & Kashmir']
  ];
  for (const [k, v] of full) if (low.includes(' ' + k + ' ')) return v;
  const cities = { mumbai: 'Maharashtra', pune: 'Maharashtra', nagpur: 'Maharashtra', thane: 'Maharashtra', nashik: 'Maharashtra', kolkata: 'West Bengal', howrah: 'West Bengal', siliguri: 'West Bengal', hyderabad: 'Telangana', bangalore: 'Karnataka', bengaluru: 'Karnataka', chennai: 'Tamil Nadu', ahmedabad: 'Gujarat', surat: 'Gujarat', jaipur: 'Rajasthan', lucknow: 'Uttar Pradesh', kanpur: 'Uttar Pradesh', noida: 'Uttar Pradesh', patna: 'Bihar', gurgaon: 'Haryana', gurugram: 'Haryana' };
  for (const [ck, cv] of Object.entries(cities)) if (low.includes(' ' + ck + ' ')) return cv;
  if (/\b(apts|apt)\b/i.test(rawName)) return 'Andhra Pradesh & Telangana';
  const codes = { MH: 'Maharashtra', TG: 'Telangana', TS: 'Telangana', KL: 'Kerala', DL: 'Delhi Main', GJ: 'Gujarat', RJ: 'Rajasthan', UP: 'Uttar Pradesh', MP: 'Madhya Pradesh', KA: 'Karnataka', KN: 'Karnataka', TN: 'Tamil Nadu', AP: 'Andhra Pradesh', WB: 'West Bengal', BR: 'Bihar', HR: 'Haryana', PB: 'Punjab', OD: 'Odisha', JH: 'Jharkhand', CG: 'Chhattisgarh' };
  const tokens = rawName.split(/[^A-Za-z]+/).filter(Boolean);
  for (const tk of tokens) { if (codes[tk.toUpperCase()] && (tk.length >= 2)) { if (['UP', 'MH', 'KL', 'RJ', 'DL', 'WB', 'TN', 'AP', 'TS', 'TG', 'KA', 'KN', 'GJ', 'MP', 'BR', 'HR', 'PB', 'OD', 'JH', 'CG'].includes(tk.toUpperCase())) return codes[tk.toUpperCase()]; } }
  if (/\bsouth\b/i.test(rawName)) return 'South India';
  if (/\bnorth\b/i.test(rawName) && !/\bnorth\s+bengal\b/i.test(rawName)) return 'North India';
  if (/\bpan\s*india\b/i.test(rawName)) return 'PAN India';
  return 'Unmapped';
}

function populatePanelAccountFilter() {
  const sel = document.getElementById('panelAcctFilter');
  if (!sel) return;
  const prev = sel.value || 'ALL';
  const counts = {};
  (STATE.panelRows || []).forEach(r => {
    const a = String(r.account || '').toUpperCase();
    if (a) counts[a] = (counts[a] || 0) + 1;
  });
  const accts = Object.keys(counts).sort();
  sel.innerHTML = `<option value="ALL">All Accounts (${(STATE.panelRows || []).length})</option>` + accts.map(a => `<option value="${esc(a)}">${esc(a)} (${counts[a]})</option>`).join('');
  sel.value = accts.includes(prev) ? prev : 'ALL';
}

function metaCreatedIstYmd(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

function panelRowProduct(r) {
  const text = `${r.campaignName || ''} ${r.adsetName || ''} ${r.name || ''}`.trim();
  if (/^MT\b|\bMT\b/i.test(text)) return 'MT';
  return 'AT';
}

function getPanelMetricValue(r, key) {
  if (!r) return null;
  if (key === 'curBudget') {
    return (r._panelLevel === 'campaigns' && !r.isCbo)
      ? Number((r.aboAll && r.aboAll.totalRs) || 0)
      : Number(r.curBudgetRs || 0);
  }
  if (key === 'curBid') {
    if (r.isRoas) return Number(r._panelLevel === 'campaigns' ? (r.curAdSetRoas || 0) : (r.curRoas || 0));
    return Number(r._panelLevel === 'campaigns' ? (r.curAdSetBidRs || 0) : (r.curBidRs || 0));
  }
  if (key === 'cpt' || key === 'panelCpt' || key === 'shopifyCpt') {
    const v = r[key];
    return (v != null && Number.isFinite(Number(v))) ? Number(v) : null;
  }
  if (key === 'roas') return Number(r.panelRoas != null ? r.panelRoas : (r.roas || 0));
  const raw = r[key];
  if (raw == null || raw === '') return 0;
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

function evalPanelMetricOp(val, op, target) {
  if (val == null || !Number.isFinite(val) || !Number.isFinite(target)) return false;
  if (op === 'gte') return val >= target;
  if (op === 'lte') return val <= target;
  if (op === 'gt') return val > target;
  if (op === 'lt') return val < target;
  if (op === 'eq') return val === target;
  return true;
}

const PANEL_RULE_LABELS = {
  spendToday: 'Spend', realSales: 'Real Sales', cpt: 'Real CPT', metaPurchases: 'Meta Sales',
  panelCpt: 'Panel CPT', curBudget: 'Budget', curBid: 'Bid/ROAS', roas: 'Meta ROAS',
  realRoas: 'Real ROAS', shopifyUnits: 'Shopify Orders', shopifyCpt: 'Shopify CPT',
  shopifyRoas: 'Shopify ROAS', ctr: 'CTR%', cpc: 'CPC', cpm: 'CPM',
  impressions: 'Impr', clicks: 'Clicks', linkClicks: 'Link Clicks',
  cvr: 'Real CVR%', panelCvr: 'Panel CVR%', adsetsCount: 'Ad Sets'
};
const PANEL_OP_SYMBOL = { gte: '>=', lte: '<=', gt: '>', lt: '<', eq: '=' };

function renderPanelActiveRulesBar() {
  const bar = document.getElementById('panelActiveRulesBar');
  if (!bar) return;
  const rules = STATE.panelMetricRules || [];
  bar.classList.toggle('hidden', !rules.length);
  if (!rules.length) { bar.innerHTML = ''; return; }
  bar.innerHTML = `<span class="text-[10px] font-bold text-indigo-800">Active Rules:</span>` + rules.map((rl, idx) =>
    `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-900 text-[10px] font-bold">${esc(PANEL_RULE_LABELS[rl.metric] || rl.metric)} ${esc(PANEL_OP_SYMBOL[rl.op] || rl.op)} ${esc(rl.val)} <button type="button" onclick="removePanelMetricRule(${idx})" class="hover:text-rose-700 font-bold">×</button></span>`
  ).join('');
}

function addPanelMetricRule() {
  const metric = document.getElementById('panelRuleMetric')?.value || 'spendToday';
  const op = document.getElementById('panelRuleOp')?.value || 'gte';
  const raw = document.getElementById('panelRuleVal')?.value;
  const val = parseFloat(raw);
  if (raw === '' || raw == null || !Number.isFinite(val)) return showToast('Enter a number first for the metric filter.', 'warn');
  STATE.panelMetricRules = STATE.panelMetricRules || [];
  STATE.panelMetricRules.push({ metric, op, val });
  document.getElementById('panelRuleVal').value = '';
  renderPanelActiveRulesBar();
  renderPanelTable();
}

function removePanelMetricRule(idx) {
  STATE.panelMetricRules = (STATE.panelMetricRules || []).filter((_, i) => i !== idx);
  renderPanelActiveRulesBar();
  renderPanelTable();
}

function populatePanelStateFilter() {
  const sel = document.getElementById('panelStateFilter');
  if (!sel) return;
  const counts = {};
  (STATE.panelRows || []).forEach(r => {
    const st = r.state || uiResolveState(r.campaignName || r.name || '');
    r.state = st;
    counts[st] = (counts[st] || 0) + 1;
  });
  const states = Object.keys(counts).sort((a, b) => (a === 'Unmapped' ? 1 : b === 'Unmapped' ? -1 : a.localeCompare(b)));
  sel.innerHTML = `<option value="ALL">All States (${STATE.panelRows.length})</option>` + states.map(s => `<option value="${esc(s)}">${esc(s)} (${counts[s]})</option>`).join('');
  if (window.StateMulti) StateMulti.refresh('panelStateFilter');
}

function getFilteredPanelRows() {
  const mode = STATE.panelMode;
  let baseRows = (STATE.panelRows || []).slice();

  // 1b. Account, Product, Budget Mode, Goal, State, Campaign & Created Date filters
  const acctFlt = String(document.getElementById('panelAcctFilter')?.value || 'ALL').toUpperCase();
  const prodFlt = String(document.getElementById('panelProductFilter')?.value || 'ALL').toUpperCase();
  const bgtModeFlt = String(document.getElementById('panelBudgetModeFilter')?.value || 'ALL').toUpperCase();
  const goalFlt = String(document.getElementById('panelGoalFilter')?.value || 'ALL').toUpperCase();
  const createdFrom = String(document.getElementById('panelCreatedFrom')?.value || '').trim();
  const createdTo = String(document.getElementById('panelCreatedTo')?.value || '').trim();

  baseRows = baseRows.filter(r => {
    const st = r.state || uiResolveState(r.campaignName || r.name || '');
    r.state = st;
    if (acctFlt !== 'ALL' && String(r.account || '').toUpperCase() !== acctFlt) return false;
    if (prodFlt !== 'ALL' && panelRowProduct(r) !== prodFlt) return false;
    if (bgtModeFlt !== 'ALL' && String(r.budgetMode || (r.isCbo ? 'CBO' : 'ABO')).toUpperCase() !== bgtModeFlt) return false;
    if (goalFlt === 'ROAS' && !r.isRoas) return false;
    if (goalFlt === 'CPT' && r.isRoas) return false;
    if (createdFrom || createdTo) {
      const ymd = metaCreatedIstYmd(r.createdTime);
      if (!ymd) return false;
      if (createdFrom && ymd < createdFrom) return false;
      if (createdTo && ymd > createdTo) return false;
    }
    if (window.StateMulti && !StateMulti.has('panelStateFilter', st)) return false;
    const cid = mode === 'campaigns' ? String(r.id || '') : String(r.campaignId || '');
    if (window.CampMulti && cid && !CampMulti.has('panelCampFilter', cid)) return false;
    return true;
  });

  // 1. Strictly enforce parent hierarchy filters client-side so child tabs never leak unrelated rows
  if (mode === 'adsets' && (STATE.panelFilterCampaigns || []).length > 0) {
    const campSet = new Set(STATE.panelFilterCampaigns.map(c => String(c.id)));
    baseRows = baseRows.filter(r => campSet.has(String(r.campaignId || '')));
  } else if (mode === 'ads') {
    if ((STATE.panelFilterAdSets || []).length > 0) {
      const asSet = new Set(STATE.panelFilterAdSets.map(a => String(a.id)));
      baseRows = baseRows.filter(r => asSet.has(String(r.adsetId || '')));
    } else if ((STATE.panelFilterCampaigns || []).length > 0) {
      const campSet = new Set(STATE.panelFilterCampaigns.map(c => String(c.id)));
      baseRows = baseRows.filter(r => campSet.has(String(r.campaignId || '')));
    }
  }

  // 2. Status filter (Active Campaigns / Active AdSets / Active Ads)
  const statusFlt = document.getElementById('panelStatusFilter')?.value || 'ALL';
  if (statusFlt === 'ACTIVE') {
    baseRows = baseRows.filter(r => {
      const st = String(r.status || '').toUpperCase();
      const deliv = String(r.deliveryStatus || st).toUpperCase();
      return mode === 'ads' ? (st === 'ACTIVE' && deliv === 'ACTIVE') : st === 'ACTIVE';
    });
  } else if (statusFlt === 'PAUSED') {
    baseRows = baseRows.filter(r => String(r.status || '').toUpperCase() === 'PAUSED');
  } else if (statusFlt === 'ISSUES') {
    baseRows = baseRows.filter(r => /ISSUE|DISAPPROVED|ERROR|PAUSED/i.test(String(r.deliveryStatus || r.status || '')));
  }

  // 3. Metric threshold filters (Spend, CPT & Universal Metric Rule Builder with >=, <=, >, <, =)
  const metricPreset = document.getElementById('panelMetricPreset')?.value || 'all';
  const maxSpendRaw = document.getElementById('panelFilterMaxSpend')?.value;
  const minCptRaw = document.getElementById('panelFilterMinCpt')?.value;
  const spendOp = document.getElementById('panelSpendOp')?.value || 'gte';
  const cptOp = document.getElementById('panelCptOp')?.value || 'gte';
  if (metricPreset === 'high_spend_nosale') {
    baseRows = baseRows.filter(r => Number(r.spendToday || 0) >= 200 && Number(r.realSales || 0) === 0);
  } else {
    const spendVal = maxSpendRaw !== '' && maxSpendRaw != null ? parseFloat(maxSpendRaw) : (metricPreset === 'spend_lt_50' ? 50 : NaN);
    const spendUseOp = (maxSpendRaw !== '' && maxSpendRaw != null) ? spendOp : 'lt';
    const cptVal = minCptRaw !== '' && minCptRaw != null ? parseFloat(minCptRaw) : (metricPreset === 'cpt_gt_300' ? 300 : (metricPreset === 'cpt_gt_350' ? 350 : NaN));
    const cptUseOp = (minCptRaw !== '' && minCptRaw != null) ? cptOp : 'gt';
    if (Number.isFinite(spendVal)) {
      baseRows = baseRows.filter(r => evalPanelMetricOp(Number(r.spendToday || 0), spendUseOp, spendVal));
    }
    if (Number.isFinite(cptVal)) {
      baseRows = baseRows.filter(r => evalPanelMetricOp(r.cpt != null ? Number(r.cpt) : null, cptUseOp, cptVal));
    }
  }
  const activeRules = [...(STATE.panelMetricRules || [])];
  const liveRuleVal = document.getElementById('panelRuleVal')?.value;
  if (liveRuleVal !== '' && liveRuleVal != null && Number.isFinite(parseFloat(liveRuleVal))) {
    activeRules.push({
      metric: document.getElementById('panelRuleMetric')?.value || 'spendToday',
      op: document.getElementById('panelRuleOp')?.value || 'gte',
      val: parseFloat(liveRuleVal)
    });
  }
  if (activeRules.length) {
    baseRows = baseRows.filter(r => activeRules.every(rl => evalPanelMetricOp(getPanelMetricValue(r, rl.metric), rl.op, rl.val)));
  }

  // 4. Text & ID Search filter (Include + Separate Exclude)
  const raw = (document.getElementById('panelSearch')?.value || '').trim();
  const clrBtn = document.getElementById('panelSearchClear');
  if (clrBtn) clrBtn.classList.toggle('hidden', !raw);
  const excRaw = (document.getElementById('panelSearchExclude')?.value || '').trim();
  const excClrBtn = document.getElementById('panelSearchExcludeClear');
  if (excClrBtn) excClrBtn.classList.toggle('hidden', !excRaw);

  const getHay = r => [r.id, r.campaignId, r.adsetId, ...((r.adsetIds || []).map(String)), r.name, r.campaignName, r.adsetName, r.account];
  if (excRaw) {
    baseRows = baseRows.filter(r => !matchesMultiSearch(excRaw, getHay(r)));
  }
  const sortBy = document.getElementById('panelSortBy')?.value || 'state_series';
  if (raw) {
    const tokens = getSearchTokens(raw);
    baseRows = baseRows.filter(r => matchesMultiSearch(raw, getHay(r)));
    if (tokens.length >= 2 && sortBy !== 'created_desc' && sortBy !== 'created_asc') {
      baseRows.sort((a, b) => getSearchMatchOrderIndex(raw, getHay(a)) - getSearchMatchOrderIndex(raw, getHay(b)));
      return baseRows;
    }
  }

  // 5. Universal column sorting across Campaigns, Ad Sets, and Ads
  sortPanelRowsArray(baseRows, sortBy);
  return baseRows;
}

function sortPanelRowsArray(arr, sortBy = 'state_series') {
  const acctSeriesRank = name => {
    const s = String(name || '').trim().toUpperCase();
    const m = s.match(/^(MA|FA)(\d+)$/);
    if (m) return { grp: m[1] === 'MA' ? 0 : 1, num: parseInt(m[2], 10), raw: s };
    return { grp: 2, num: 999999, raw: s };
  };
  const cmpAcctSeries = (aName, bName) => {
    const ra = acctSeriesRank(aName);
    const rb = acctSeriesRank(bName);
    if (ra.grp !== rb.grp) return ra.grp - rb.grp;
    if (ra.num !== rb.num) return ra.num - rb.num;
    return ra.raw.localeCompare(rb.raw);
  };
  const cmpStateGroup = (aSt, bSt) => {
    const rankSpecial = st => {
      const s = String(st || '').trim();
      if (!s || /^unmapped$/i.test(s)) return 3;
      if (/^pan\s*india$/i.test(s)) return 2;
      if (/^(?:north|south)\s*india$/i.test(s)) return 1;
      return 0;
    };
    const ra = rankSpecial(aSt);
    const rb = rankSpecial(bSt);
    if (ra !== rb) return ra - rb;
    return String(aSt || '').localeCompare(String(bSt || ''));
  };
  const rowCreatedMs = r => (Number(r.createdTimeMs) || parseMetaDateMs(r.createdTime));
  const rowBudgetVal = r => {
    if (r._panelLevel === 'campaigns' && !r.isCbo) return Number((r.aboAll && r.aboAll.totalRs) || 0);
    return Number(r.curBudgetRs || 0);
  };
  const rowBidVal = r => {
    if (r.isRoas) return Number(r._panelLevel === 'campaigns' ? (r.curAdSetRoas || 0) : (r.curRoas || 0));
    return Number(r._panelLevel === 'campaigns' ? (r.curAdSetBidRs || 0) : (r.curBidRs || 0));
  };
  const metricNum = (r, key, dir) => {
    if (key === 'curBudget') return rowBudgetVal(r);
    if (key === 'curBid') return rowBidVal(r);
    if (key === 'spend') return Number(r.spendToday || 0);
    if (key === 'cpm') return Number(r.cpm || 0);
    if (key === 'ctr') return Number(r.ctr || 0);
    if (key === 'cpc') return Number(r.cpc || 0);
    if (key === 'linkClicks') return Number(r.linkClicks || 0);
    if (key === 'cvr') return Number(r.cvr || 0);
    if (key === 'panelCvr') return Number(r.panelCvr || 0);
    if (key === 'purchases') return Number(r.metaPurchases || 0);
    if (key === 'sales') return Number(r.realSales || 0);
    if (key === 'shopifyUnits') return Number(r.shopifyUnits || 0);
    if (key === 'shopifyCpt') return (r.shopifyCpt != null && Number(r.shopifyCpt) > 0) ? Number(r.shopifyCpt) : (dir === 'asc' ? 999999999 : -1);
    if (key === 'shopifyRoas') return Number(r.shopifyRoas || 0);
    if (key === 'roas') return Number(r.panelRoas != null ? r.panelRoas : (r.roas || 0));
    if (key === 'realRoas') return Number(r.realRoas || 0);
    if (key === 'cpt') return (r.cpt != null && Number(r.cpt) > 0) ? Number(r.cpt) : (dir === 'asc' ? 999999999 : -1);
    if (key === 'panelCpt') return (r.panelCpt != null && Number(r.panelCpt) > 0) ? Number(r.panelCpt) : (dir === 'asc' ? 999999999 : -1);
    if (key === 'purchRatio') {
      if (r.purchRatioInfinite) return 999999999;
      return r.purchRatio != null ? Number(r.purchRatio) : (dir === 'asc' ? 999999999 : -1);
    }
    return 0;
  };
  arr.sort((a, b) => {
    if (sortBy === 'state_series') {
      const sa = a.state || uiResolveState(a.campaignName || a.name || '');
      const sb = b.state || uiResolveState(b.campaignName || b.name || '');
      return cmpStateGroup(sa, sb) || cmpAcctSeries(a.account, b.account) || (Number(b.spendToday || 0) - Number(a.spendToday || 0));
    }
    if (sortBy === 'account_series' || sortBy === 'account_asc') {
      return cmpAcctSeries(a.account, b.account) || (Number(b.spendToday || 0) - Number(a.spendToday || 0));
    }
    if (sortBy === 'account_desc') {
      return cmpAcctSeries(b.account, a.account) || (Number(b.spendToday || 0) - Number(a.spendToday || 0));
    }
    if (sortBy === 'created_desc') {
      return ((rowCreatedMs(b) || -1) - (rowCreatedMs(a) || -1)) || cmpAcctSeries(a.account, b.account);
    }
    if (sortBy === 'created_asc') {
      return ((rowCreatedMs(a) || Number.MAX_SAFE_INTEGER) - (rowCreatedMs(b) || Number.MAX_SAFE_INTEGER)) || cmpAcctSeries(a.account, b.account);
    }
    const m = String(sortBy || '').match(/^([a-zA-Z0-9_]+)_(desc|asc)$/);
    if (m) {
      const [, key, dir] = m;
      const va = metricNum(a, key, dir);
      const vb = metricNum(b, key, dir);
      if (va !== vb) return dir === 'asc' ? (va - vb) : (vb - va);
    }
    return (Number(b.spendToday || 0) - Number(a.spendToday || 0)) || cmpAcctSeries(a.account, b.account);
  });
  return arr;
}

// Column Customizer Modal Helpers (Per-user isolated views + Drag & Drop)
function openPanelColumnsModal() {
  renderPanelUserViewsControls();
  renderPanelColumnsEditor();
  document.getElementById('modalPanelColumns')?.classList.remove('hidden');
}

function renderPanelColumnsEditor() {
  const wrap = document.getElementById('panelColumnsEditorList');
  if (!wrap) return;
  const cols = getPanelColumnsConfig();
  wrap.innerHTML = cols.map((c, idx) => {
    const def = PANEL_COL_DEF_MAP[c.id];
    if (!def) return '';
    return `
      <div draggable="true" data-col-id="${esc(c.id)}" ondragstart="onPanelColDragStart(event, '${esc(c.id)}')" ondragover="onPanelColDragOver(event)" ondragleave="onPanelColDragLeave(event)" ondrop="onPanelColDrop(event, '${esc(c.id)}')" ondragend="onPanelColDragEnd(event)" class="panel-col-drag-row px-3 py-2 flex items-center justify-between gap-2 bg-white hover:bg-slate-50 cursor-grab active:cursor-grabbing transition">
        <div class="flex items-center gap-2 min-w-0 flex-1">
          <span class="text-slate-400 hover:text-indigo-600 font-bold text-sm select-none px-1" title="Drag to reorder">⋮⋮</span>
          <label class="flex items-center gap-2.5 min-w-0 cursor-pointer flex-1">
            <input type="checkbox" ${c.visible ? 'checked' : ''} onchange="togglePanelColumnVisible('${esc(c.id)}', this.checked)" class="rounded border-slate-300" />
            <div class="min-w-0">
              <span class="font-bold text-slate-900">${esc(def.label)}</span>
              <span class="text-[11px] text-slate-500 ml-2">${esc(def.desc)}</span>
            </div>
          </label>
        </div>
        <div class="flex items-center gap-1 shrink-0">
          <span class="text-[10px] font-mono text-slate-400 mr-1">#${idx + 1}</span>
          <button type="button" onclick="movePanelColumn('${esc(c.id)}', -1)" ${idx === 0 ? 'disabled' : ''} class="px-2 py-1 rounded-lg border border-slate-300 bg-white hover:bg-indigo-50 text-[11px] font-bold disabled:opacity-35" title="Move Forward (Left)">↑</button>
          <button type="button" onclick="movePanelColumn('${esc(c.id)}', 1)" ${idx === cols.length - 1 ? 'disabled' : ''} class="px-2 py-1 rounded-lg border border-slate-300 bg-white hover:bg-indigo-50 text-[11px] font-bold disabled:opacity-35" title="Move Backward (Right)">↓</button>
        </div>
      </div>`;
  }).join('');
}

function onPanelColDragStart(ev, colId) {
  STATE.panelDraggedColId = colId;
  if (ev.dataTransfer) {
    ev.dataTransfer.effectAllowed = 'move';
    ev.dataTransfer.setData('text/plain', colId);
  }
  if (ev.currentTarget) ev.currentTarget.classList.add('opacity-50', 'bg-indigo-50');
}

function onPanelColDragOver(ev) {
  ev.preventDefault();
  if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
  if (ev.currentTarget) ev.currentTarget.classList.add('border-t-2', 'border-t-indigo-500');
}

function onPanelColDragLeave(ev) {
  if (ev.currentTarget) ev.currentTarget.classList.remove('border-t-2', 'border-t-indigo-500');
}

function onPanelColDrop(ev, targetColId) {
  ev.preventDefault();
  if (ev.currentTarget) ev.currentTarget.classList.remove('border-t-2', 'border-t-indigo-500');
  const srcId = STATE.panelDraggedColId || (ev.dataTransfer ? ev.dataTransfer.getData('text/plain') : '');
  STATE.panelDraggedColId = null;
  if (!srcId || srcId === targetColId) return;
  const cols = getPanelColumnsConfig().slice();
  const fromIdx = cols.findIndex(c => c.id === srcId);
  const toIdx = cols.findIndex(c => c.id === targetColId);
  if (fromIdx < 0 || toIdx < 0) return;
  const [moved] = cols.splice(fromIdx, 1);
  cols.splice(toIdx, 0, moved);
  savePanelColumnsConfig(cols);
  renderPanelColumnsEditor();
  renderPanelTable();
}

function onPanelColDragEnd(ev) {
  STATE.panelDraggedColId = null;
  document.querySelectorAll('.panel-col-drag-row').forEach(el => {
    el.classList.remove('opacity-50', 'bg-indigo-50', 'border-t-2', 'border-t-indigo-500');
  });
}

function togglePanelColumnVisible(colId, checked) {
  const cols = getPanelColumnsConfig().map(c => c.id === colId ? { ...c, visible: !!checked } : c);
  savePanelColumnsConfig(cols);
  renderPanelTable();
}

function movePanelColumn(colId, delta) {
  const cols = getPanelColumnsConfig().slice();
  const idx = cols.findIndex(c => c.id === colId);
  const nextIdx = idx + delta;
  if (idx < 0 || nextIdx < 0 || nextIdx >= cols.length) return;
  const [item] = cols.splice(idx, 1);
  cols.splice(nextIdx, 0, item);
  savePanelColumnsConfig(cols);
  renderPanelColumnsEditor();
  renderPanelTable();
}

function toggleAllPanelColumns(visible) {
  const cols = getPanelColumnsConfig().map(c => ({ ...c, visible: !!visible }));
  savePanelColumnsConfig(cols);
  renderPanelColumnsEditor();
  renderPanelTable();
}

function applyPanelColPreset(preset) {
  const orderMap = {
    default: PANEL_ALL_COLUMNS.map(c => c.id),
    cpt_roas: ['cpt', 'shopifyUnits', 'shopifyCpt', 'panelCpt', 'realSales', 'purchases', 'purchRatio', 'shopifyRoas', 'realRoas', 'roas', 'spend', 'curBudget', 'newBudget', 'curBid', 'newBid', 'cpm', 'ctr', 'cpc', 'linkClicks', 'cvr', 'panelCvr'],
    cvr_ctr: ['cvr', 'panelCvr', 'ctr', 'cpc', 'cpm', 'linkClicks', 'spend', 'shopifyUnits', 'shopifyCpt', 'cpt', 'panelCpt', 'realSales', 'purchases', 'purchRatio', 'shopifyRoas', 'realRoas', 'roas', 'curBudget', 'newBudget', 'curBid', 'newBid']
  };
  const order = orderMap[preset] || orderMap.default;
  const cols = order.filter(id => PANEL_COL_DEF_MAP[id]).map(id => ({ id, visible: true }));
  for (const def of PANEL_ALL_COLUMNS) {
    if (!cols.some(x => x.id === def.id)) cols.push({ id: def.id, visible: true });
  }
  savePanelColumnsConfig(cols);
  renderPanelColumnsEditor();
  renderPanelTable();
}

// Inline Expandable Tree Actions (Campaign ▾ Ad Sets ▾ Live Ads)
async function togglePanelCampExpand(campId, forceReload = false) {
  const id = String(campId || '');
  if (!id) return;
  if (!STATE.panelExpandedCamps) STATE.panelExpandedCamps = new Set();
  if (!STATE.panelCampAdsets) STATE.panelCampAdsets = {};
  if (!STATE.panelLoadingExpand) STATE.panelLoadingExpand = new Set();

  if (!forceReload && STATE.panelExpandedCamps.has(id)) {
    STATE.panelExpandedCamps.delete(id);
    renderPanelTable();
    return;
  }
  STATE.panelExpandedCamps.add(id);
  const camp = (STATE.panelRows || []).find(c => String(c.id) === id);
  if (camp && (!STATE.panelCampAdsets[id] || forceReload)) {
    STATE.panelLoadingExpand.add(id);
    renderPanelTable();
    try {
      const includePaused = !!document.getElementById('panelIncludePaused')?.checked;
      const datePayload = getPanelDatePayload();
      const res = await api('/api/panel/fetch', {
        method: 'POST',
        body: JSON.stringify({
          view: 'adsets',
          accounts: [camp.account],
          includePaused,
          scopeItems: [{ id: camp.id, account: camp.account }],
          ...datePayload
        })
      });
      STATE.panelCampAdsets[id] = (res.rows || []).map(r => mapClientPanelRow(r, 'adsets'));
    } catch (e) {
      showErrorBanner(`Could not load Ad Sets for "${camp.name}": ${e.message}`);
      STATE.panelCampAdsets[id] = [];
    } finally {
      STATE.panelLoadingExpand.delete(id);
    }
  }
  renderPanelTable();
}

async function togglePanelAsExpand(adsetId, account, forceReload = false) {
  const id = String(adsetId || '');
  if (!id) return;
  if (!STATE.panelExpandedAdsets) STATE.panelExpandedAdsets = new Set();
  if (!STATE.panelAdsetAds) STATE.panelAdsetAds = {};
  if (!STATE.panelLoadingExpand) STATE.panelLoadingExpand = new Set();

  if (!forceReload && STATE.panelExpandedAdsets.has(id)) {
    STATE.panelExpandedAdsets.delete(id);
    renderPanelTable();
    return;
  }
  STATE.panelExpandedAdsets.add(id);
  if (!STATE.panelAdsetAds[id] || forceReload) {
    STATE.panelLoadingExpand.add(`as_${id}`);
    renderPanelTable();
    try {
      const includePaused = !!document.getElementById('panelIncludePaused')?.checked;
      const datePayload = getPanelDatePayload();
      const row = findPanelRowAny(id);
      const acctName = account || (row && row.account) || 'ALL';
      const res = await api('/api/panel/fetch', {
        method: 'POST',
        body: JSON.stringify({
          view: 'ads',
          accounts: acctName === 'ALL' ? ['ALL'] : [acctName],
          includePaused,
          adsetScope: [{ id, account: acctName }],
          ...datePayload
        })
      });
      STATE.panelAdsetAds[id] = (res.rows || []).map(r => mapClientPanelRow(r, 'ads'));
    } catch (e) {
      showErrorBanner(`Could not load Ads for Ad Set ${id}: ${e.message}`);
      STATE.panelAdsetAds[id] = [];
    } finally {
      STATE.panelLoadingExpand.delete(`as_${id}`);
    }
  }
  renderPanelTable();
}

function collapseAllPanelTree() {
  if (STATE.panelExpandedCamps) STATE.panelExpandedCamps.clear();
  if (STATE.panelExpandedAdsets) STATE.panelExpandedAdsets.clear();
  renderPanelTable();
}

function renderPanelSortableTh(label, metric, sortVal, extraCls = '') {
  if (!metric) return `<th class="px-2.5 py-2.5 whitespace-nowrap ${extraCls}">${esc(label)}</th>`;
  const isDesc = sortVal === `${metric}_desc`;
  const isAsc = sortVal === `${metric}_asc`;
  const icon = isDesc ? '↓' : (isAsc ? '↑' : '⇅');
  const active = isDesc || isAsc;
  return `<th class="px-2.5 py-2.5 whitespace-nowrap ${extraCls}">
    <button type="button" onclick="togglePanelMetricSort('${esc(metric)}')" title="Click to sort ${esc(label)} (High→Low / Low→High / Reset)" class="inline-flex items-center gap-1 font-bold uppercase tracking-wider hover:text-indigo-600 transition ${active ? 'text-indigo-700' : 'text-slate-600'}">
      <span>${esc(label)}</span>
      <span class="px-1 py-0.2 rounded text-[10px] ${active ? 'bg-indigo-100 text-indigo-700' : 'bg-slate-200/70 text-slate-600'}">${icon}</span>
    </button>
  </th>`;
}

function renderPanelMetricCell(colId, r, rowLevel, aboCur, aboPrev) {
  const id = String(r.id);
  const ratioVal = r.purchRatioInfinite
    ? '<span class="text-rose-600 font-bold" title="Meta shows purchases while Real Orders = 0">∞</span>'
    : (r.purchRatio != null && Number(r.purchRatio) > 0
      ? `<span class="font-bold ${r.purchRatio > 1.5 ? 'text-amber-700' : 'text-slate-800'}">${Number(r.purchRatio).toFixed(2)}x</span>`
      : '<span class="text-slate-300">—</span>');
  const cptCls = r.cpt ? (r.cpt <= 250 ? 'text-emerald-700 font-bold' : (r.cpt > 300 ? 'text-rose-700 font-bold' : 'text-amber-700 font-bold')) : 'text-slate-400';

  switch (colId) {
    case 'curBudget':
      if (rowLevel === 'ads') return '<td class="px-2.5 py-2 text-slate-300 whitespace-nowrap">—</td>';
      if (rowLevel === 'campaigns') {
        return `<td class="px-2.5 py-2 whitespace-nowrap tabular-nums">${r.isCbo
          ? `<span class="font-semibold text-slate-800">₹${r.curBudgetRs}</span><p class="text-[10px] text-slate-400">CBO</p>`
          : `<span class="font-semibold text-slate-800">${esc(aboCur.main)}</span><p class="text-[10px] text-slate-400">${esc(aboCur.sub)}</p>`}</td>`;
      }
      return `<td class="px-2.5 py-2 whitespace-nowrap tabular-nums font-semibold">${r.curBudgetRs ? `₹${r.curBudgetRs}` : '<span class="text-slate-400">—</span>'}</td>`;
    case 'newBudget':
      if (rowLevel === 'ads') return '<td class="px-2.5 py-2 text-slate-300 whitespace-nowrap">—</td>';
      if (rowLevel === 'campaigns') {
        return `<td class="px-2.5 py-2 whitespace-nowrap">${r.isCbo
          ? `<input type="number" value="${esc(r.newBudgetRs)}" onchange="panelEditField('${esc(id)}', 'newBudgetRs', this.value)" class="w-20 rounded-lg border border-slate-300 bg-white px-2 py-1 font-semibold" />`
          : `<div class="space-y-0.5"><div class="flex items-center gap-1"><select onchange="panelEditAboBudget('${esc(id)}', 'op', this.value)" class="rounded border border-slate-300 bg-white px-1 py-0.5 text-[10px] font-semibold"><option value="pct" ${(r.aboBudgetOp || 'pct') === 'pct' ? 'selected' : ''}>+%</option><option value="flat" ${r.aboBudgetOp === 'flat' ? 'selected' : ''}>+₹</option><option value="set" ${r.aboBudgetOp === 'set' ? 'selected' : ''}>Set</option></select><input type="number" value="${esc(r.aboBudgetVal)}" oninput="panelEditAboBudget('${esc(id)}', 'val', this.value, true)" onchange="panelEditAboBudget('${esc(id)}', 'val', this.value)" placeholder="val" class="w-14 rounded border border-slate-300 bg-white px-1.5 py-0.5 font-semibold text-[11px]" /></div><p id="aboPrev_${esc(id)}" class="text-[10px] font-semibold text-emerald-700 ${aboPrev ? '' : 'hidden'}">${esc(aboPrev)}</p></div>`}</td>`;
      }
      return `<td class="px-2.5 py-2 whitespace-nowrap">${!r.isCbo
        ? `<input type="number" value="${esc(r.newBudgetRs)}" onchange="panelEditField('${esc(id)}', 'newBudgetRs', this.value)" class="w-20 rounded-lg border border-slate-300 bg-white px-2 py-1 font-semibold" />`
        : '<span class="text-[10px] text-slate-400">On Camp</span>'}</td>`;
    case 'curBid': {
      if (rowLevel === 'ads') return '<td class="px-2.5 py-2 text-slate-300 whitespace-nowrap">—</td>';
      const curBid = rowLevel === 'campaigns' ? r.curAdSetBidRs : r.curBidRs;
      const curRoasVal = rowLevel === 'campaigns' ? r.curAdSetRoas : r.curRoas;
      const bidHtml = (rowLevel === 'campaigns' && r.bidMixed && r.curAdSetBidMin && r.curAdSetBidMax)
        ? `<span title="Mixed bids across ad sets in this campaign">₹${r.curAdSetBidMin}–₹${r.curAdSetBidMax}</span> <span class="text-[9px] text-amber-700 font-bold">mixed</span>`
        : (curBid ? `₹${curBid}` : '<span class="text-slate-400">—</span>');
      const roasHtml = (rowLevel === 'campaigns' && r.roasMixed && r.curAdSetRoasMin && r.curAdSetRoasMax)
        ? `ROAS ${r.curAdSetRoasMin}–${r.curAdSetRoasMax}x`
        : (curRoasVal ? `ROAS ${curRoasVal}x` : '<span class="text-violet-700 text-[10px]">Max Value</span>');
      return `<td class="px-2.5 py-2 whitespace-nowrap tabular-nums font-semibold">${r.isRoas ? roasHtml : bidHtml}</td>`;
    }
    case 'newBid':
      if (rowLevel === 'ads') return '<td class="px-2.5 py-2 text-slate-300 whitespace-nowrap">—</td>';
      return `<td class="px-2.5 py-2 whitespace-nowrap">${r.isRoas
        ? `<input type="number" step="0.1" min="0" value="${esc(r.newRoas)}" onchange="panelEditField('${esc(id)}', 'newRoas', this.value)" placeholder="ROAS" class="w-16 rounded-lg border border-violet-300 bg-violet-50/40 px-2 py-1 font-semibold text-violet-900" />`
        : `<input type="number" value="${esc(r.newBidRs)}" onchange="panelEditField('${esc(id)}', 'newBidRs', this.value)" placeholder="Bid ₹" class="w-16 rounded-lg border border-slate-300 bg-white px-2 py-1 font-semibold" />`}</td>`;
    case 'spend':
      return `<td class="px-2.5 py-2 whitespace-nowrap tabular-nums font-semibold text-slate-900">₹${Number(r.spendToday || 0).toLocaleString()}</td>`;
    case 'cpm':
      return `<td class="px-2.5 py-2 whitespace-nowrap tabular-nums text-slate-700">₹${Number(r.cpm || 0)}</td>`;
    case 'ctr':
      return `<td class="px-2.5 py-2 whitespace-nowrap tabular-nums text-slate-700">${Number(r.ctr || 0)}%</td>`;
    case 'cpc':
      return `<td class="px-2.5 py-2 whitespace-nowrap tabular-nums text-slate-700">₹${Number(r.cpc || 0)}</td>`;
    case 'linkClicks':
      return `<td class="px-2.5 py-2 whitespace-nowrap tabular-nums text-slate-700" title="Impressions: ${Number(r.impressions || 0).toLocaleString()} · All Clicks: ${Number(r.clicks || 0).toLocaleString()}">${Number(r.linkClicks || 0).toLocaleString()}</td>`;
    case 'cvr':
      return `<td class="px-2.5 py-2 whitespace-nowrap tabular-nums font-semibold ${Number(r.cvr || 0) > 0 ? 'text-emerald-700' : 'text-slate-400'}">${Number(r.cvr || 0)}%</td>`;
    case 'panelCvr':
      return `<td class="px-2.5 py-2 whitespace-nowrap tabular-nums font-semibold ${Number(r.panelCvr || 0) > 0 ? 'text-indigo-700' : 'text-slate-400'}">${Number(r.panelCvr || 0)}%</td>`;
    case 'cpt':
      return `<td class="px-2.5 py-2 whitespace-nowrap tabular-nums ${cptCls}">${r.cpt ? `₹${r.cpt}` : '—'}</td>`;
    case 'panelCpt': {
      const pc = r.panelCpt;
      const pcCls = pc ? (pc <= 250 ? 'text-indigo-700 font-bold' : (pc > 300 ? 'text-rose-700 font-bold' : 'text-amber-700 font-bold')) : 'text-slate-400';
      return `<td class="px-2.5 py-2 whitespace-nowrap tabular-nums ${pcCls}">${pc ? `₹${pc}` : '—'}</td>`;
    }
    case 'purchases':
      return `<td class="px-2.5 py-2 whitespace-nowrap tabular-nums font-semibold text-indigo-800">${Number(r.metaPurchases || 0)}</td>`;
    case 'realSales':
      return `<td class="px-2.5 py-2 whitespace-nowrap tabular-nums font-bold ${Number(r.realSales || 0) > 0 ? 'text-emerald-700' : 'text-slate-400'}">${Number(r.realSales || 0)}</td>`;
    case 'shopifyUnits': {
      const su = r.shopifyUnits;
      if (su == null) return '<td class="px-2.5 py-2 whitespace-nowrap text-slate-300" title="Shopify not configured">—</td>';
      const so = Number(r.shopifyOrders || 0);
      const rev = Number(r.shopifyRevenue || 0);
      return `<td class="px-2.5 py-2 whitespace-nowrap tabular-nums font-bold ${su > 0 ? 'text-teal-700' : 'text-slate-400'}" title="${so} Shopify order(s) · ₹${rev.toLocaleString()}">${su}${so > 0 && so !== su ? ` <span class="text-[10px] font-normal text-slate-400">(${so}o)</span>` : ''}</td>`;
    }
    case 'shopifyCpt': {
      const sc = r.shopifyCpt;
      if (r.shopifyUnits == null) return '<td class="px-2.5 py-2 whitespace-nowrap text-slate-300">—</td>';
      const scCls = sc ? (sc <= 250 ? 'text-teal-700 font-bold' : (sc > 300 ? 'text-rose-700 font-bold' : 'text-amber-700 font-bold')) : 'text-slate-400';
      return `<td class="px-2.5 py-2 whitespace-nowrap tabular-nums ${scCls}">${sc ? `₹${sc}` : '—'}</td>`;
    }
    case 'shopifyRoas': {
      if (r.shopifyUnits == null) return '<td class="px-2.5 py-2 whitespace-nowrap text-slate-300">—</td>';
      const sr = Number(r.shopifyRoas || 0);
      return `<td class="px-2.5 py-2 whitespace-nowrap tabular-nums font-bold ${sr >= 1 ? 'text-teal-700' : 'text-slate-400'}">${sr > 0 ? `${sr.toFixed(2)}x` : '—'}</td>`;
    }
    case 'realRoas':
      return `<td class="px-2.5 py-2 whitespace-nowrap tabular-nums font-bold ${Number(r.realRoas || 0) >= 1 ? 'text-emerald-700' : 'text-slate-400'}">${Number(r.realRoas || 0) > 0 ? `${Number(r.realRoas).toFixed(2)}x` : '—'}</td>`;
    case 'roas': {
      const pr = Number(r.panelRoas != null ? r.panelRoas : (r.roas || 0));
      return `<td class="px-2.5 py-2 whitespace-nowrap tabular-nums font-bold ${pr >= 1 ? 'text-violet-700' : 'text-slate-400'}">${pr > 0 ? `${pr.toFixed(2)}x` : '—'}</td>`;
    }
    case 'purchRatio':
      return `<td class="px-2.5 py-2 whitespace-nowrap tabular-nums" title="Meta Purchases (${Number(r.metaPurchases || 0)}) ÷ Account Real Orders (${Number(r.realSales || 0)})">${ratioVal}</td>`;
    default:
      return '<td class="px-2.5 py-2">—</td>';
  }
}

function renderPanelSingleRowHtml(r, rowLevel, visibleCols, opts = {}) {
  const indent = opts.indent || 0; // 0 = top row, 1 = child adset under campaign, 2 = child live ad under adset
  const isCamp = rowLevel === 'campaigns';
  const isAs = rowLevel === 'adsets';
  const isAds = rowLevel === 'ads';
  const id = String(r.id);
  const aboCur = (isCamp && !r.isCbo) ? formatAboCurBudget(r) : null;
  const aboPrev = (isCamp && !r.isCbo) ? formatAboNewPreview(r) : '';
  const dirty = hasPanelRowPendingEdit(r);
  const isCampOpen = isCamp && STATE.panelExpandedCamps && STATE.panelExpandedCamps.has(id);
  const isAsOpen = isAs && STATE.panelExpandedAdsets && STATE.panelExpandedAdsets.has(id);

  let rowBg = 'bg-white hover:bg-slate-50';
  if (indent === 1) rowBg = 'bg-indigo-100/75 hover:bg-indigo-100 border-l-4 border-l-indigo-600';
  if (indent === 2) rowBg = 'bg-emerald-100/65 hover:bg-emerald-100 border-l-4 border-l-emerald-600';

  const padStyle = indent === 1 ? 'padding-left: 1.5rem;' : (indent === 2 ? 'padding-left: 2.75rem;' : '');
  const expandBtn = isCamp
    ? `<button type="button" onclick="togglePanelCampExpand('${esc(id)}')" class="w-6 h-6 rounded-md border ${isCampOpen ? 'border-indigo-500 bg-indigo-600 text-white' : 'border-slate-300 bg-white text-slate-600 hover:bg-indigo-50'} font-bold text-xs flex items-center justify-center shrink-0" title="${isCampOpen ? 'Collapse Ad Sets' : 'Expand Ad Sets underneath'}">${isCampOpen ? '▾' : '▸'}</button>`
    : (isAs
      ? `<button type="button" onclick="togglePanelAsExpand('${esc(id)}', '${esc(r.account)}')" class="w-6 h-6 rounded-md border ${isAsOpen ? 'border-emerald-500 bg-emerald-600 text-white' : 'border-indigo-300 bg-white text-indigo-700 hover:bg-emerald-50'} font-bold text-xs flex items-center justify-center shrink-0" title="${isAsOpen ? 'Collapse Live Ads' : 'Expand Live Ads underneath'}">${isAsOpen ? '▾' : '▸'}</button>`
      : (r.thumbUrl
        ? `<img src="${esc(r.thumbUrl)}" alt="" class="w-7 h-7 rounded object-cover border border-slate-200 shrink-0" />`
        : `<span class="w-7 h-7 rounded bg-slate-100 text-slate-400 flex items-center justify-center shrink-0 text-[9px] font-bold">AD</span>`));

  const levelBadge = indent === 1
    ? '<span class="px-1.5 py-0.2 rounded bg-indigo-600 text-white text-[9px] font-bold shrink-0">AD SET</span>'
    : (indent === 2
      ? `<span class="px-1.5 py-0.2 rounded ${String(r.deliveryStatus || '').toUpperCase() === 'ACTIVE' ? 'bg-emerald-600 text-white' : 'bg-slate-600 text-white'} text-[9px] font-bold shrink-0">${esc(String(r.deliveryStatus || 'AD').toUpperCase())}</span>`
      : '');

  const stateTag = (indent === 0 && r.state && r.state !== 'Unmapped')
    ? `<span class="px-1.5 py-0.2 rounded bg-sky-50 text-sky-800 border border-sky-200 font-semibold shrink-0">${esc(r.state)}</span>`
    : '';
  const subMeta = isCamp
    ? `${stateTag}<span>${r.activeAdsetsCount || 0}/${r.adsetsCount || 0} sets</span>`
    : (isAs
      ? (indent === 0 ? `${stateTag}<span class="truncate">${esc(r.campaignName || '')}</span>` : '')
      : (indent === 0 ? `${stateTag}<span class="truncate">Set: ${esc(r.adsetName || '')}</span>` : ''));

  const nameBlock = `
    <div class="flex items-start gap-2 min-w-[230px] max-w-[310px]" style="${padStyle}">
      ${expandBtn}
      <div class="min-w-0 flex-1 space-y-1">
        <div class="flex items-center gap-1.5">
          ${levelBadge}
          <input type="text" value="${esc(r.newName)}" onchange="panelEditField('${esc(id)}', 'newName', this.value)" title="Click to edit ${isCamp ? 'Campaign' : (isAs ? 'Ad Set' : 'Ad')} name" class="w-full rounded border border-transparent hover:border-slate-300 focus:border-indigo-500 bg-transparent focus:bg-white px-1.5 py-0.5 text-[11px] font-semibold text-slate-900 outline-none" />
        </div>
        <div class="flex items-center gap-2 px-1.5 text-[10px] text-slate-400">
          <button type="button" onclick="copyPanelId('${esc(id)}', event)" class="hover:text-indigo-600 font-mono shrink-0" title="Click to copy ID">ID: ${esc(id)}</button>
          ${subMeta}
        </div>
      </div>
    </div>`;

  const modeBadge = isAds
    ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${String(r.deliveryStatus || '').toUpperCase() === 'ACTIVE' ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}">${esc(String(r.deliveryStatus || 'PAUSED').toUpperCase())}</span>`
    : `<span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${r.isCbo ? 'bg-indigo-50 text-indigo-700' : 'bg-slate-100 text-slate-700'}">${esc(r.budgetMode)}</span>`;

  const dupTitle = isAs ? 'Duplicate Ad Set in same campaign' : (isCamp ? 'Duplicate Campaign (same or cross account)' : 'Duplicate Ad');

  return `
    <tr class="${rowBg} border-b border-slate-100">
      <td class="px-2.5 py-2"><input type="checkbox" ${r.selected ? 'checked' : ''} onchange="panelToggleRow('${esc(id)}', this.checked)" /></td>
      <td class="px-2.5 py-2 font-bold text-slate-900 whitespace-nowrap">${esc(r.account)}</td>
      <td class="px-2 py-2">${nameBlock}</td>
      <td class="px-2.5 py-2 whitespace-nowrap text-[11px]">${formatPanelCreatedDateHtml(r.createdTime)}</td>
      <td class="px-2.5 py-2 whitespace-nowrap">${modeBadge}</td>
      <td class="px-2.5 py-2 whitespace-nowrap">
        <select onchange="panelEditField('${esc(id)}', 'newStatus', this.value)" class="rounded-lg border border-slate-300 bg-white px-1.5 py-1 text-[11px] font-semibold ${r.newStatus === 'ACTIVE' ? 'text-emerald-700' : 'text-slate-600'}">
          <option value="ACTIVE" ${r.newStatus === 'ACTIVE' ? 'selected' : ''}>ACTIVE</option>
          <option value="PAUSED" ${r.newStatus === 'PAUSED' ? 'selected' : ''}>PAUSED</option>
        </select>
      </td>
      ${visibleCols.map(c => renderPanelMetricCell(c.id, r, rowLevel, aboCur, aboPrev)).join('')}
      <td class="px-2.5 py-2 whitespace-nowrap space-y-1">
        <div class="flex items-center gap-1 justify-end">
          ${dirty ? `<button type="button" onclick="pushSinglePanelRow('${esc(id)}')" title="Save edits on this row to Meta" class="px-2 py-1 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 text-[10px] font-bold">Save</button>` : ''}
          <button type="button" onclick="openPanelTargetingModal(['${esc(id)}'])" title="Edit Location, Age, Gender &amp; IG Targeting" class="px-2 py-1 rounded-lg bg-indigo-50 text-indigo-800 hover:bg-indigo-100 text-[11px] font-semibold">Edit 🎯</button>
          <button type="button" onclick="duplicatePanelRow('${esc(id)}')" title="${esc(dupTitle)}" class="px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-[11px] font-semibold">Dup</button>
        </div>
        ${r.resultMsg ? `<p class="text-[10px] font-semibold text-right">${esc(r.resultMsg)}</p>` : ''}
      </td>
    </tr>`;
}

function renderPanelTable() {
  updatePanelChrome();
  const head = document.getElementById('panelTableHead');
  const body = document.getElementById('panelTableBody');
  const mode = STATE.panelMode;
  if (mode === 'logs') return;
  const sortVal = document.getElementById('panelSortBy')?.value || 'state_series';
  const dateLbl = getPanelDateShortLabel();
  const visibleCols = getVisiblePanelColumns();

  if (mode === 'accounts') {
    head.innerHTML = `
      ${renderPanelSortableTh('Account', 'account', sortVal)}
      <th class="px-2.5 py-2.5 whitespace-nowrap">Scope <span class="text-[10px] font-normal text-slate-400">(${esc(dateLbl)})</span></th>
      ${visibleCols.map(c => renderPanelSortableTh(c.label, c.sortKey, sortVal)).join('')}`;
    const acctRows = (STATE.panelRows || []).slice();
    if (!acctRows.length) {
      body.innerHTML = `<tr><td colspan="${2 + visibleCols.length}" class="p-8 text-center text-slate-400">Select accounts and click <strong>Load Live</strong> (or wait for auto-fetch) to view Account-Level totals &amp; Real vs Panel metrics.</td></tr>`;
      return;
    }
    sortPanelRowsArray(acctRows, sortVal === 'state_series' ? 'account_series' : sortVal);
    const renderAcctDetailTr = (r, isSummary = false) => `
      <tr class="${isSummary ? 'bg-indigo-50/90 border-t-2 border-indigo-300 font-bold' : 'bg-white hover:bg-slate-50 border-b border-slate-100'}">
        <td class="px-2.5 py-2.5 whitespace-nowrap font-bold ${isSummary ? 'text-indigo-900' : 'text-slate-900'}">${esc(r.account)}</td>
        <td class="px-2.5 py-2.5 whitespace-nowrap text-slate-600 font-semibold">${esc(r.name || r.account)}</td>
        ${visibleCols.map(c => renderPanelMetricCell(c.id, r, 'accounts', null, '')).join('')}
      </tr>`;
    const bodyHtml = acctRows.map(r => renderAcctDetailTr(r, false));
    if (STATE.panelSummaryRow) bodyHtml.push(renderAcctDetailTr(STATE.panelSummaryRow, true));
    body.innerHTML = bodyHtml.join('');
    return;
  }

  const isCamp = mode === 'campaigns';
  const isAds = mode === 'ads';
  const rows = getFilteredPanelRows();
  const allTicked = rows.length > 0 && rows.every(r => r.selected);
  const hierarchyLabel = isCamp ? 'Campaign ▾ Ad Sets ▾ Ads (Editable Name)' : (isAds ? 'Ad (Editable Name)' : 'Ad Set ▾ Ads (Editable Name)');

  head.innerHTML = `
    <th class="px-2.5 py-2.5 w-8"><input type="checkbox" ${allTicked ? 'checked' : ''} onchange="togglePanelSelectAll(this.checked)" /></th>
    ${renderPanelSortableTh('Account', 'account', sortVal)}
    <th class="px-2 py-2.5 whitespace-nowrap">${esc(hierarchyLabel)} <span class="text-[10px] font-normal text-slate-400">(${esc(dateLbl)})</span></th>
    ${renderPanelSortableTh('Created', 'created', sortVal)}
    <th class="px-2.5 py-2.5 whitespace-nowrap">${isAds ? 'Delivery' : 'Mode'}</th>
    <th class="px-2.5 py-2.5 whitespace-nowrap">Status</th>
    ${visibleCols.map(c => renderPanelSortableTh(c.label, c.sortKey, sortVal)).join('')}
    <th class="px-2.5 py-2.5 whitespace-nowrap text-right">Actions</th>`;

  const colSpan = 7 + visibleCols.length;
  if (!rows.length) {
    const q = (document.getElementById('panelSearch').value || '').trim();
    const hasId = /\d{6,}/.test(q);
    const hasParentFilter = (!isCamp && ((STATE.panelFilterCampaigns || []).length > 0 || (STATE.panelFilterAdSets || []).length > 0));
    const includePaused = !!document.getElementById('panelIncludePaused')?.checked;
    body.innerHTML = `<tr><td colspan="${colSpan}" class="p-8 text-center text-slate-400 space-y-2">
      <p>No ${mode} match${STATE.panelRows.length ? ' the current filter' : ' (none loaded yet)'}${hasParentFilter && !includePaused ? ' — try ticking "Include Paused" and clicking Load Live if items are paused' : ''}.</p>
      ${hasId ? `<button onclick="lookupPanelIdFromSearch()" class="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700">🔍 Find ID "${esc(q)}" directly on Meta</button>` : ''}
    </td></tr>`;
    return;
  }

  const totalRows = rows.length;
  const limit = Math.max(50, Number(STATE.panelRenderLimit) || 150);
  const visibleRows = rows.slice(0, limit);
  const htmlParts = [];
  for (const r of visibleRows) {
    htmlParts.push(renderPanelSingleRowHtml(r, mode, visibleCols, { indent: 0 }));

    // Expanded child Ad Sets directly underneath Campaign row
    if (isCamp && STATE.panelExpandedCamps && STATE.panelExpandedCamps.has(String(r.id))) {
      const cid = String(r.id);
      if (STATE.panelLoadingExpand && STATE.panelLoadingExpand.has(cid)) {
        htmlParts.push(`<tr class="bg-indigo-50/20"><td colspan="${colSpan}" class="px-8 py-2.5 text-[11px] text-indigo-700 font-semibold">⏳ Loading Ad Sets for "${esc(r.name)}"...</td></tr>`);
      } else {
        const childSets = sortPanelRowsArray((STATE.panelCampAdsets[cid] || []).slice(), sortVal);
        if (!childSets.length) {
          htmlParts.push(`<tr class="bg-indigo-50/15"><td colspan="${colSpan}" class="px-8 py-2 text-[11px] text-slate-400">No active Ad Sets in this campaign (tick "Include Paused" if sets are paused).</td></tr>`);
        } else {
          for (const asRow of childSets) {
            htmlParts.push(renderPanelSingleRowHtml(asRow, 'adsets', visibleCols, { indent: 1 }));
            // Expanded Live Ads directly underneath Ad Set row
            const asId = String(asRow.id);
            if (STATE.panelExpandedAdsets && STATE.panelExpandedAdsets.has(asId)) {
              if (STATE.panelLoadingExpand && STATE.panelLoadingExpand.has(`as_${asId}`)) {
                htmlParts.push(`<tr class="bg-emerald-50/20"><td colspan="${colSpan}" class="px-12 py-2 text-[11px] text-emerald-700 font-semibold">⏳ Loading Live Ads for "${esc(asRow.name)}"...</td></tr>`);
              } else {
                const childAds = sortPanelRowsArray((STATE.panelAdsetAds[asId] || []).slice(), sortVal);
                if (!childAds.length) {
                  htmlParts.push(`<tr class="bg-emerald-50/15"><td colspan="${colSpan}" class="px-12 py-2 text-[11px] text-slate-400">No active Ads found in this Ad Set.</td></tr>`);
                } else {
                  for (const adRow of childAds) {
                    htmlParts.push(renderPanelSingleRowHtml(adRow, 'ads', visibleCols, { indent: 2 }));
                  }
                }
              }
            }
          }
        }
      }
    }

    // Expanded Live Ads directly underneath flat Ad Sets view
    if (mode === 'adsets' && STATE.panelExpandedAdsets && STATE.panelExpandedAdsets.has(String(r.id))) {
      const asId = String(r.id);
      if (STATE.panelLoadingExpand && STATE.panelLoadingExpand.has(`as_${asId}`)) {
        htmlParts.push(`<tr class="bg-emerald-50/20"><td colspan="${colSpan}" class="px-10 py-2 text-[11px] text-emerald-700 font-semibold">⏳ Loading Live Ads for "${esc(r.name)}"...</td></tr>`);
      } else {
        const childAds = sortPanelRowsArray((STATE.panelAdsetAds[asId] || []).slice(), sortVal);
        if (!childAds.length) {
          htmlParts.push(`<tr class="bg-emerald-50/15"><td colspan="${colSpan}" class="px-10 py-2 text-[11px] text-slate-400">No active Ads found in this Ad Set.</td></tr>`);
        } else {
          for (const adRow of childAds) {
            htmlParts.push(renderPanelSingleRowHtml(adRow, 'ads', visibleCols, { indent: 1 }));
          }
        }
      }
    }
  }
  if (totalRows > visibleRows.length) {
    htmlParts.push(renderWindowMoreRow(visibleRows.length, totalRows, colSpan, 'showMorePanelRows', '() => showMorePanelRows(0, true)', mode));
  }
  body.innerHTML = htmlParts.join('');
}

function formatPanelIstFull(iso) {
  if (!iso) return '';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true
    }).format(new Date(iso));
  } catch {
    return String(iso || '');
  }
}

function panelMetricExportValue(colId, r, rowLevel) {
  switch (colId) {
    case 'curBudget':
      if (rowLevel === 'ads' || rowLevel === 'accounts') return '';
      if (rowLevel === 'campaigns' && !r.isCbo) {
        const abo = formatAboCurBudget(r);
        return `${abo.main}${abo.sub ? ` (${abo.sub})` : ''}`;
      }
      return Number(r.curBudgetRs || 0) || '';
    case 'newBudget':
      if (rowLevel === 'ads' || rowLevel === 'accounts') return '';
      if (rowLevel === 'campaigns' && !r.isCbo) {
        return formatAboNewPreview(r) || '';
      }
      return r.newBudgetRs !== '' && r.newBudgetRs != null ? Number(r.newBudgetRs) : '';
    case 'curBid': {
      if (rowLevel === 'ads' || rowLevel === 'accounts') return '';
      if (r.isRoas) {
        const rv = rowLevel === 'campaigns' ? r.curAdSetRoas : r.curRoas;
        return rv ? Number(rv) : 'Max Value';
      }
      const bv = rowLevel === 'campaigns' ? r.curAdSetBidRs : r.curBidRs;
      return bv ? Number(bv) : '';
    }
    case 'newBid':
      if (rowLevel === 'ads' || rowLevel === 'accounts') return '';
      return r.isRoas
        ? (r.newRoas !== '' && r.newRoas != null ? Number(r.newRoas) : '')
        : (r.newBidRs !== '' && r.newBidRs != null ? Number(r.newBidRs) : '');
    case 'spend':
      return Number(r.spendToday || 0);
    case 'cpm':
      return Number(r.cpm || 0);
    case 'ctr':
      return Number(r.ctr || 0);
    case 'cpc':
      return Number(r.cpc || 0);
    case 'linkClicks':
      return Number(r.linkClicks || 0);
    case 'cvr':
      return Number(r.cvr || 0);
    case 'panelCvr':
      return Number(r.panelCvr || 0);
    case 'cpt':
      return r.cpt != null ? Number(r.cpt) : '';
    case 'panelCpt':
      return r.panelCpt != null ? Number(r.panelCpt) : '';
    case 'purchases':
      return Number(r.metaPurchases || 0);
    case 'realSales':
      return Number(r.realSales || 0);
    case 'shopifyUnits':
      return r.shopifyUnits != null ? Number(r.shopifyUnits) : '';
    case 'shopifyCpt':
      return r.shopifyCpt != null ? Number(r.shopifyCpt) : '';
    case 'shopifyRoas':
      return r.shopifyRoas != null ? Number(r.shopifyRoas) : '';
    case 'realRoas':
      return Number(r.realRoas || 0);
    case 'roas':
      return Number(r.panelRoas != null ? r.panelRoas : (r.roas || 0));
    case 'purchRatio':
      return r.purchRatioInfinite ? 'INF' : (r.purchRatio != null ? Number(Number(r.purchRatio).toFixed(2)) : '');
    default:
      return '';
  }
}

function triggerFileBlobDownload(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    a.remove();
  }, 500);
}

function downloadPanelData(format = 'xlsx') {
  const mode = STATE.panelMode || 'campaigns';
  const sortVal = document.getElementById('panelSortBy')?.value || 'state_series';
  const dateLbl = getPanelDateShortLabel().replace(/[^a-z0-9_-]+/gi, '_').replace(/^_+|_+$/g, '') || 'today';
  const todayStamp = new Date().toISOString().slice(0, 10);
  const visibleCols = getVisiblePanelColumns();
  let headers = [];
  let aoaRows = [];

  if (mode === 'logs') {
    const statusF = document.getElementById('panelLogStatusFilter')?.value || 'ALL';
    const q = String(document.getElementById('panelLogSearch')?.value || '').trim().toLowerCase();
    const rows = (STATE.panelLogs || []).filter(l => {
      if (!AcctMulti.has('panelLogAccountFilter', l.account)) return false;
      if (statusF === 'OK' && !l.ok) return false;
      if (statusF === 'FAIL' && l.ok) return false;
      if (q && !matchesMultiSearch(q, [l.user, l.account, l.action, l.level, l.targetName, l.targetId, l.change, l.error])) return false;
      return true;
    });
    if (!rows.length) return showErrorBanner('No Panel Edit Logs match the current filter to download.');
    headers = ['Time (IST)', 'User', 'Account', 'Action', 'Level', 'Target Name', 'Target ID', 'Change', 'Status', 'Error'];
    aoaRows = rows.map(l => [
      formatPanelIstFull(l.at),
      l.user || 'Team',
      l.account || '',
      l.action || '',
      l.level || '',
      l.targetName || '',
      String(l.targetId || ''),
      l.change || '',
      l.ok ? 'OK' : 'FAILED',
      l.error || ''
    ]);
  } else if (mode === 'accounts') {
    const acctRows = (STATE.panelRows || []).slice();
    if (!acctRows.length) return showErrorBanner('Load Account Detail data first before downloading.');
    sortPanelRowsArray(acctRows, sortVal === 'state_series' ? 'account_series' : sortVal);
    const list = STATE.panelSummaryRow ? [...acctRows, STATE.panelSummaryRow] : acctRows;
    headers = ['Account', 'Scope', 'Date Range', ...visibleCols.map(c => c.label)];
    aoaRows = list.map(r => [
      r.account || '',
      r.name || r.account || '',
      getPanelDateShortLabel(),
      ...visibleCols.map(c => panelMetricExportValue(c.id, r, 'accounts'))
    ]);
  } else {
    const topRows = getFilteredPanelRows();
    if (!topRows.length) return showErrorBanner(`No ${mode} rows to download. Load data or clear filters first.`);
    const flatItems = [];
    for (const r of topRows) {
      flatItems.push({ row: r, level: mode, parentCamp: r.campaignName || '', parentAs: r.adsetName || '' });
      if (mode === 'campaigns' && STATE.panelExpandedCamps && STATE.panelExpandedCamps.has(String(r.id))) {
        const childSets = sortPanelRowsArray((STATE.panelCampAdsets[String(r.id)] || []).slice(), sortVal);
        for (const asRow of childSets) {
          flatItems.push({ row: asRow, level: 'adsets', parentCamp: r.name || '', parentAs: '' });
          if (STATE.panelExpandedAdsets && STATE.panelExpandedAdsets.has(String(asRow.id))) {
            const childAds = sortPanelRowsArray((STATE.panelAdsetAds[String(asRow.id)] || []).slice(), sortVal);
            for (const adRow of childAds) {
              flatItems.push({ row: adRow, level: 'ads', parentCamp: r.name || '', parentAs: asRow.name || '' });
            }
          }
        }
      } else if (mode === 'adsets' && STATE.panelExpandedAdsets && STATE.panelExpandedAdsets.has(String(r.id))) {
        const childAds = sortPanelRowsArray((STATE.panelAdsetAds[String(r.id)] || []).slice(), sortVal);
        for (const adRow of childAds) {
          flatItems.push({ row: adRow, level: 'ads', parentCamp: r.campaignName || '', parentAs: r.name || '' });
        }
      }
    }

    const levelLabel = lv => lv === 'campaigns' ? 'Campaign' : (lv === 'adsets' ? 'Ad Set' : 'Ad');
    headers = [
      'Level', 'Account', 'State', 'Name', 'ID',
      'Parent Campaign', 'Parent Ad Set', 'Created (IST)',
      'Mode / Delivery', 'Status',
      ...visibleCols.map(c => c.label),
      'Impressions', 'All Clicks', 'Shopify Orders', 'Shopify Revenue (₹)'
    ];
    aoaRows = flatItems.map(({ row: r, level, parentCamp, parentAs }) => [
      levelLabel(level),
      r.account || '',
      r.state && r.state !== 'Unmapped' ? r.state : '',
      r.newName || r.name || '',
      String(r.id || ''),
      parentCamp || r.campaignName || '',
      parentAs || r.adsetName || '',
      formatPanelIstFull(r.createdTime),
      level === 'ads' ? String(r.deliveryStatus || '').toUpperCase() : (r.budgetMode || ''),
      r.newStatus || r.status || '',
      ...visibleCols.map(c => panelMetricExportValue(c.id, r, level)),
      Number(r.impressions || 0),
      Number(r.clicks || 0),
      r.shopifyOrders != null ? Number(r.shopifyOrders) : '',
      r.shopifyRevenue != null ? Number(r.shopifyRevenue) : ''
    ]);
  }

  const baseName = `panel-${mode}-${dateLbl}-${todayStamp}`;
  if (format === 'xlsx' && typeof XLSX !== 'undefined') {
    const ws = XLSX.utils.aoa_to_sheet([headers, ...aoaRows]);
    ws['!cols'] = headers.map((h, colIdx) => {
      let maxLen = String(h || '').length;
      for (let r = 0; r < Math.min(aoaRows.length, 200); r++) {
        const len = String(aoaRows[r][colIdx] ?? '').length;
        if (len > maxLen) maxLen = len;
      }
      return { wch: Math.min(48, Math.max(10, maxLen + 2)) };
    });
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, mode.slice(0, 31));
    XLSX.writeFile(wb, `${baseName}.xlsx`);
    showToast(`Downloaded ${aoaRows.length} ${mode} row(s) as Excel (.xlsx)`, 'success');
    appendLog(`Downloaded Panel ${mode} (${aoaRows.length} rows) as ${baseName}.xlsx`, 'info');
    return;
  }

  const csvCell = v => {
    const s = v == null ? '' : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csvLines = ['\ufeff' + headers.map(csvCell).join(',')];
  for (const row of aoaRows) csvLines.push(row.map(csvCell).join(','));
  triggerFileBlobDownload(`${baseName}.csv`, csvLines.join('\r\n'), 'text/csv;charset=utf-8;');
  showToast(`Downloaded ${aoaRows.length} ${mode} row(s) as CSV`, 'success');
  appendLog(`Downloaded Panel ${mode} (${aoaRows.length} rows) as ${baseName}.csv`, 'info');
}

function panelToggleRow(id, checked) {
  const r = findPanelRowAny(id);
  if (r) {
    r.selected = checked;
    updatePanelChrome();
  }
}

function togglePanelSelectAll(checked) {
  getFilteredPanelRows().forEach(r => { r.selected = checked; });
  renderPanelTable();
}

function panelEditField(id, field, val) {
  const r = findPanelRowAny(id);
  if (!r) return;
  r[field] = val;
  if (field === 'newBidRs') r._bidEdited = true;
  if (field === 'newRoas') r._roasEdited = true;
  r.selected = true;
  renderPanelTable();
}

function panelEditAboBudget(id, key, val, previewOnly = false) {
  const r = findPanelRowAny(id);
  if (!r) return;
  if (key === 'op') r.aboBudgetOp = val;
  else r.aboBudgetVal = val;
  r.selected = true;
  if (previewOnly) {
    const el = document.getElementById(`aboPrev_${id}`);
    if (el) {
      const txt = formatAboNewPreview(r);
      el.textContent = txt;
      el.classList.toggle('hidden', !txt);
    }
    updatePanelChrome();
  } else {
    renderPanelTable();
  }
}

// Converts the editor's op (inc_flat / dec_flat / inc_pct / dec_pct / set) + typed amount into (mode, signedAmount)
function parsePanelEditOp(op, raw) {
  const amt = parseFloat(raw);
  if (raw === '' || raw == null || !Number.isFinite(amt)) return null;
  if (op === 'set') return amt > 0 ? { mode: 'set', amount: amt } : { error: 'Set amount must be greater than 0.' };
  if (amt === 0) return null;
  const a = Math.abs(amt);
  if (op === 'inc_flat') return { mode: 'flat', amount: a };
  if (op === 'dec_flat') return { mode: 'flat', amount: -a };
  if (op === 'inc_pct') return { mode: 'pct', amount: a };
  if (op === 'dec_pct') return { mode: 'pct', amount: -a };
  // legacy values
  if (op === 'pct' || op === 'flat') return { mode: op, amount: amt };
  return null;
}

function applyPanelBidBudgetTogether() {
  if (STATE.panelMode === 'ads') return showErrorBanner('Budget / Bid / ROAS edits work on Campaigns or Ad Sets, not Ads.');
  const ticked = getTickedPanelRowsAll().filter(r => (r._panelLevel || STATE.panelMode) !== 'ads');
  if (!ticked.length) return showErrorBanner('Tick at least one row first.');
  const b = parsePanelEditOp(document.getElementById('panelCustomBudgetOp')?.value, document.getElementById('panelCustomBudgetVal')?.value);
  const d = parsePanelEditOp(document.getElementById('panelCustomBidOp')?.value, document.getElementById('panelCustomBidVal')?.value);
  const ro = parsePanelEditOp(document.getElementById('panelCustomRoasOp')?.value, document.getElementById('panelCustomRoasVal')?.value);
  if (b && b.error) return showErrorBanner(`Budget: ${b.error}`);
  if (d && d.error) return showErrorBanner(`Bid: ${d.error}`);
  if (ro && ro.error) return showErrorBanner(`ROAS: ${ro.error}`);
  if (!b && !d && !ro) return showErrorBanner('Type a Budget, Bid, or ROAS change first.');
  if (b) applyPanelQuickAdjust('budget', b.mode, b.amount, { render: false });
  if (d) applyPanelQuickAdjust('bid', d.mode, d.amount, { render: false });
  if (ro) applyPanelQuickAdjust('roas', ro.mode, ro.amount, { render: false });
  renderPanelTable();
  const parts = [];
  const fmt = (x, label, unit = '₹') => (x.mode === 'set' ? `${label} set to ${unit === 'x' ? x.amount + 'x' : '₹' + x.amount}` : `${label} ${x.amount > 0 ? '+' : '−'}${x.mode === 'pct' ? `${Math.abs(x.amount)}%` : (unit === 'x' ? `${Math.abs(x.amount)}x` : `₹${Math.abs(x.amount)}`)}`);
  if (b) parts.push(fmt(b, 'Budget'));
  if (d) parts.push(fmt(d, 'Bid'));
  if (ro) parts.push(fmt(ro, 'ROAS', 'x'));
  showToast(`${parts.join(' & ')} staged on ${ticked.length} row(s). Check values in the table, then click Push Edits.`, 'info');
}

function resetPanelBidBudgetEdits() {
  const ticked = getTickedPanelRowsAll();
  if (!ticked.length) return showErrorBanner('Tick the rows to undo first.');
  ticked.forEach(r => {
    const lvl = r._panelLevel || STATE.panelMode;
    r.newName = r.name || '';
    r.newStatus = r.status;
    r.newBudgetRs = r.curBudgetRs || '';
    r.newBidRs = lvl === 'campaigns' ? (r.curAdSetBidRs || '') : (r.curBidRs || '');
    r.newRoas = lvl === 'campaigns' ? (r.curAdSetRoas || '') : (r.curRoas || '');
    r._bidEdited = false;
    r._roasEdited = false;
    r.aboBudgetOp = 'pct';
    r.aboBudgetVal = '';
  });
  renderPanelTable();
}

function applyPanelCustomBudget() {
  applyPanelBidBudgetTogether();
}

function applyPanelQuickAdjust(kind, mode, amount, opts = {}) {
  if (STATE.panelMode === 'ads') return;
  const ticked = getTickedPanelRowsAll().filter(r => (r._panelLevel || STATE.panelMode) !== 'ads');
  if (!ticked.length) return showErrorBanner('Tick at least one Campaign or Ad Set row first.');
  ticked.forEach(r => {
    const rowLevel = r._panelLevel || STATE.panelMode;
    if (kind === 'budget') {
      if (rowLevel === 'campaigns') {
        if (r.isCbo) {
          const base = parseFloat(r.newBudgetRs || r.curBudgetRs) || 0;
          if (!base && mode !== 'set') return;
          r.newBudgetRs = mode === 'set'
            ? Math.max(1, Math.round(amount))
            : Math.max(100, Math.round(mode === 'pct' ? base * (1 + amount / 100) : base + amount));
        } else {
          if (mode === 'pct') {
            if (r.aboBudgetOp === 'pct' && r.aboBudgetVal !== '' && r.aboBudgetVal != null) {
              const curPct = Number(r.aboBudgetVal) || 0;
              r.aboBudgetVal = Math.round(((1 + curPct / 100) * (1 + amount / 100) - 1) * 1000) / 10;
            } else {
              r.aboBudgetOp = 'pct';
              r.aboBudgetVal = amount;
            }
          } else if (mode === 'flat') {
            if (r.aboBudgetOp === 'flat' && r.aboBudgetVal !== '' && r.aboBudgetVal != null) {
              r.aboBudgetVal = Number(r.aboBudgetVal) + amount;
            } else {
              r.aboBudgetOp = 'flat';
              r.aboBudgetVal = amount;
            }
          } else if (mode === 'set') {
            r.aboBudgetOp = 'set';
            r.aboBudgetVal = Math.max(1, Math.round(amount));
          }
        }
      } else {
        if (r.isCbo) return;
        const base = parseFloat(r.newBudgetRs || r.curBudgetRs) || 0;
        if (!base && mode !== 'set') return;
        r.newBudgetRs = mode === 'set'
          ? Math.max(1, Math.round(amount))
          : Math.max(100, Math.round(mode === 'pct' ? base * (1 + amount / 100) : base + amount));
      }
    } else if (kind === 'bid') {
      if (r.isRoas) return;
      const base = parseFloat(r.newBidRs || (rowLevel === 'campaigns' ? r.curAdSetBidRs : r.curBidRs)) || 0;
      if (!base && mode !== 'set') return;
      const nextBid = mode === 'set'
        ? amount
        : (mode === 'pct' ? base * (1 + amount / 100) : base + amount);
      r.newBidRs = Math.max(1, Math.round(nextBid * 100) / 100);
      r._bidEdited = true;
    } else if (kind === 'roas') {
      if (!r.isRoas) return;
      const base = parseFloat(r.newRoas || (rowLevel === 'campaigns' ? r.curAdSetRoas : r.curRoas)) || 0;
      if (!base && mode !== 'set') return;
      const nextRoas = mode === 'set'
        ? amount
        : (mode === 'pct' ? base * (1 + amount / 100) : base + amount);
      r.newRoas = Math.max(0.1, Math.round(nextRoas * 100) / 100);
      r._roasEdited = true;
    }
  });
  if (opts.render !== false) renderPanelTable();
}

function applyPanelQuickStatus(stVal) {
  const ticked = getTickedPanelRowsAll();
  if (!ticked.length) return showErrorBanner('Tick at least one row first.');
  ticked.forEach(r => { r.newStatus = stVal; });
  renderPanelTable();
}

function buildPanelPushPayloadItem(r, rowLevel, includePaused) {
  return {
    id: r.id,
    name: r.name,
    curName: r.name,
    newName: (r.newName || '').trim(),
    account: r.account,
    isCbo: !!r.isCbo,
    curStatus: r.status,
    newStatus: r.newStatus,
    curBudgetRs: r.curBudgetRs,
    newBudgetRs: parseFloat(r.newBudgetRs) || 0,
    aboBudgetEdit: (rowLevel === 'campaigns' && !r.isCbo && r.aboBudgetVal !== '' && r.aboBudgetVal != null && Number(r.aboBudgetVal) !== 0)
      ? { op: r.aboBudgetOp || 'pct', value: Number(r.aboBudgetVal), includePaused }
      : null,
    curBidRs: r.curBidRs,
    newBidRs: parseFloat(r.newBidRs) || 0,
    curAdSetBidRs: r.curAdSetBidRs,
    newAdSetBidRs: parseFloat(r.newBidRs) || 0,
    bidMixed: !!r.bidMixed,
    forceAdSetBid: !!(r._bidEdited || r.bidMixed),
    curRoas: r.curRoas || 0,
    newRoas: parseFloat(r.newRoas) || 0,
    curAdSetRoas: r.curAdSetRoas || 0,
    newAdSetRoas: parseFloat(r.newRoas) || 0,
    roasMixed: !!r.roasMixed,
    forceAdSetRoas: !!(r._roasEdited || r.roasMixed),
    bidStrategy: r.bidStrategy
  };
}

function applyPanelPushResultsToCache(results, lvl) {
  (results || []).forEach(out => {
    const row = findPanelRowAny(out.id);
    if (!row) return;
    row.resultMsg = (out.ok ? '✅ ' : '❌ ') + out.message;
    if (out.ok) {
      if (out.updatedName) {
        row.name = out.updatedName;
        row.newName = out.updatedName;
      }
      row.status = row.newStatus;
      if (lvl === 'ads') row.deliveryStatus = row.newStatus;
      if (row.newBudgetRs && row.isCbo === (lvl === 'campaigns')) row.curBudgetRs = Number(row.newBudgetRs);
      if (out.updatedAboActive) row.aboActive = out.updatedAboActive;
      if (out.updatedAboAll) row.aboAll = out.updatedAboAll;
      if (out.updatedAboActive || out.updatedAboAll) row.aboBudgetVal = '';
      if (row.newBidRs) {
        if (lvl === 'campaigns') {
          row.curAdSetBidRs = Number(row.newBidRs);
          row.curAdSetBidMin = Number(row.newBidRs);
          row.curAdSetBidMax = Number(row.newBidRs);
          row.bidMixed = false;
          row._bidEdited = false;
          (STATE.panelCampAdsets && STATE.panelCampAdsets[row.id] ? STATE.panelCampAdsets[row.id] : []).forEach(child => {
            child.curBidRs = Number(row.newBidRs);
            child.newBidRs = Number(row.newBidRs);
          });
        } else if (lvl === 'adsets') {
          row.curBidRs = Number(row.newBidRs);
          row._bidEdited = false;
        }
      }
      if (row.newRoas) {
        if (lvl === 'campaigns') {
          row.curAdSetRoas = Number(row.newRoas);
          row.curAdSetRoasMin = Number(row.newRoas);
          row.curAdSetRoasMax = Number(row.newRoas);
          row.roasMixed = false;
          row._roasEdited = false;
          (STATE.panelCampAdsets && STATE.panelCampAdsets[row.id] ? STATE.panelCampAdsets[row.id] : []).forEach(child => {
            child.curRoas = Number(row.newRoas);
            child.newRoas = Number(row.newRoas);
          });
        } else if (lvl === 'adsets') {
          row.curRoas = Number(row.newRoas);
          row._roasEdited = false;
        }
      }
      row.selected = false;
    }
  });
}

async function pushSinglePanelRow(id) {
  const r = findPanelRowAny(id);
  if (!r) return;
  r.selected = true;
  const lvl = r._panelLevel || STATE.panelMode;
  const includePaused = !!document.getElementById('panelIncludePaused')?.checked;
  await withBusyAction(`panel_push_${id}`, `Saving "${r.name}"...`, 'Pushing row edits directly to Meta...', null, async () => {
    try {
      const res = await api('/api/panel/push', {
        method: 'POST',
        body: JSON.stringify({ mode: lvl, items: [buildPanelPushPayloadItem(r, lvl, includePaused)] })
      });
      applyPanelPushResultsToCache(res.results || [], lvl);
      renderPanelTable();
      refreshTeamStatusQuiet();
    } catch (e) { showErrorBanner(e.message); }
  });
}

async function pushPanelSelected() {
  const ticked = getTickedPanelRowsAll();
  if (!ticked.length) return showErrorBanner('Tick or edit rows before clicking Push Edits.');
  const includePaused = !!document.getElementById('panelIncludePaused')?.checked;
  const byLevel = { campaigns: [], adsets: [], ads: [] };
  for (const r of ticked) {
    const lvl = r._panelLevel || STATE.panelMode;
    if (byLevel[lvl]) byLevel[lvl].push(r);
  }

  await withBusyAction('panel_push', `Pushing ${ticked.length} Panel Edit(s)...`, 'Updating edited Campaigns, Ad Sets & Ads on Meta.', 'btnPanelPush', async () => {
    try {
      for (const lvl of ['campaigns', 'adsets', 'ads']) {
        if (!byLevel[lvl].length) continue;
        const items = byLevel[lvl].map(r => buildPanelPushPayloadItem(r, lvl, includePaused));
        const res = await api('/api/panel/push', { method: 'POST', body: JSON.stringify({ mode: lvl, items }) });
        applyPanelPushResultsToCache(res.results || [], lvl);
      }
      STATE.panelCache[STATE.panelMode] = STATE.panelRows;
      renderPanelTable();
      refreshTeamStatusQuiet();
    } catch (e) { showErrorBanner(e.message); }
  });
}

// ── PANEL CASCADING AUDIENCE & TARGETING EDITOR ──
function uiFormatJoinedIgTag(rawIg) {
  const s = String(rawIg || '').trim();
  if (!s || /^broad$/i.test(s)) return 'Broad';
  const parts = s.split('+').map(x => x.trim()).filter(Boolean);
  if (parts.length === 1 && s.includes(',') && s.length > 22) return 'CustomIG';
  const normPart = p => {
    const clean = String(p || '').trim();
    if (/^ig\s*[-_]?\s*/i.test(clean)) return clean.replace(/^ig\s*[-_]?\s*/i, '').replace(/\s+/g, '');
    if (/^\d+\s*(?:old|new)$/i.test(clean)) return clean.replace(/\s+/g, '');
    return clean.replace(/\s+/g, '');
  };
  if (parts.length > 1) {
    const joined = parts.map(normPart).filter(Boolean).join('+');
    return /^ig/i.test(joined) ? joined : `IG${joined}`;
  }
  const clean = s.replace(/\s+/g, '');
  if (/^(?:MT|P\d+|NEW\d+|SP\d+|Luxury|IG\w+)/i.test(clean)) return clean;
  if (/^\d+/.test(clean)) return `IG${clean}`;
  return s.split(/[-–—(]/)[0].trim();
}

function uiReplaceCampaignIgInName(campName, newIgRaw) {
  const rawName = String(campName || '').trim();
  if (!rawName) return rawName;
  const newTag = uiFormatJoinedIgTag(newIgRaw);
  if (!newTag) return rawName;
  const protectedRe = /^(?:7-?1-?1|1-?1-?1|abo|cbo|cpt|roas|camp\s*\d+|state|arjuna\s*tea|milk\s*tea|mt|at|new|copy)$/i;
  const explicitIgRe = /\b(?:IG\s*[-_]?\s*(?:1\s*Old|1\s*New|3D|9[ab]|P\s*\d+|NEW\s*\d+|SP\d+|Luxury(?:\s+Affluent)?|\d+[a-z]*)(?:\s*\+\s*(?:IG\s*)?(?:1\s*Old|1\s*New|3D|9[ab]|P\s*\d+|NEW\s*\d+|SP\d+|\d+[a-z]*))*|IG\s+(?:Broad|Luxury)|\bBroad\b)/i;
  if (explicitIgRe.test(rawName)) {
    return rawName.replace(explicitIgRe, newTag).replace(/\s+/g, ' ').trim();
  }
  const plusChainRe = /\b(?:1\s*Old|1\s*New|3D|9[ab]|P\s*\d+|NEW\s*\d+|SP\d+|\d+[a-z]{0,3})(?:\s*\+\s*(?:1\s*Old|1\s*New|3D|9[ab]|P\s*\d+|NEW\s*\d+|SP\d+|\d+[a-z]{0,3}))+\b/i;
  if (plusChainRe.test(rawName)) {
    return rawName.replace(plusChainRe, newTag).replace(/\s+/g, ' ').trim();
  }
  const presetNames = Array.from(new Set(
    (STATE.igPresets || [])
      .map(p => String((p && p.name) || '').trim())
      .filter(n => n && !protectedRe.test(n) && n.length >= 2)
  )).sort((a, b) => b.length - a.length);
  for (const pn of presetNames) {
    if (/^\d+$/.test(pn)) continue;
    const escRe = pn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    const rx = new RegExp(`(^|[\\s_\\-|])(${escRe})(?=$|[\\s_\\-|])`, 'i');
    if (rx.test(rawName)) {
      return rawName.replace(rx, `$1${newTag}`).replace(/\s+/g, ' ').trim();
    }
  }
  if (/\bCamp\s*\d+/i.test(rawName)) {
    return rawName.replace(/\b(Camp\s*\d+)/i, `${newTag} $1`).replace(/\s+/g, ' ').trim();
  }
  if (/\b(ABO|CBO|CPT|ROAS|7-?1-?1|1-?1-?1)\b/i.test(rawName)) {
    return rawName.replace(/\b(ABO|CBO|CPT|ROAS|7-?1-?1|1-?1-?1)\b/i, `${newTag} $1`).replace(/\s+/g, ' ').trim();
  }
  return `${rawName} ${newTag}`.replace(/\s+/g, ' ').trim();
}

function getPtSelectedIgParts() {
  const raw = String(document.getElementById('ptIgCustom')?.value || '').trim();
  if (!raw || raw.includes(',')) return [];
  return raw.split('+').map(x => x.trim().toLowerCase().replace(/^ig\s*[-_]?\s*/i, '')).filter(Boolean);
}

function renderPtIgChips() {
  const wrap = document.getElementById('ptIgChips');
  if (!wrap) return;
  const activeParts = new Set(getPtSelectedIgParts());
  const presets = (STATE.igPresets || []).filter(x => x && x.name && !/broad/i.test(x.name));
  wrap.innerHTML = presets.map(ig => {
    const cleanKey = String(ig.name).trim().toLowerCase().replace(/^ig\s*[-_]?\s*/i, '');
    const on = activeParts.has(cleanKey) || activeParts.has(String(ig.name).trim().toLowerCase());
    return `<button type="button" onclick="togglePtIgChip('${esc(ig.name)}')" title="${esc(ig.notes || ig.name)}" class="px-2 py-1 rounded-lg border text-[11px] font-bold transition ${on ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm' : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-indigo-50'}">${on ? '✓ ' : '+ '}${esc(ig.name)}</button>`;
  }).join('');
}

function togglePtIgChip(igName) {
  const customEl = document.getElementById('ptIgCustom');
  if (!customEl) return;
  const cur = String(customEl.value || '').trim();
  const list = (cur && !cur.includes(',')) ? cur.split('+').map(x => x.trim()).filter(Boolean) : [];
  const norm = s => s.toLowerCase().replace(/^ig\s*[-_]?\s*/i, '').replace(/\s+/g, '');
  const idx = list.findIndex(x => norm(x) === norm(igName));
  if (idx >= 0) list.splice(idx, 1);
  else list.push(igName);
  customEl.value = list.join('+');
  const sel = document.getElementById('ptIgSelect');
  if (sel) sel.value = list.length === 1 ? list[0] : '';
  renderPtIgChips();
  updatePtCampaignRenamePreview();
}

function clearPtIgSelections() {
  const customEl = document.getElementById('ptIgCustom');
  if (customEl) customEl.value = '';
  const sel = document.getElementById('ptIgSelect');
  if (sel) sel.value = '';
  renderPtIgChips();
  updatePtCampaignRenamePreview();
}

function onPtIgSelectChange() {
  const sel = document.getElementById('ptIgSelect');
  const customEl = document.getElementById('ptIgCustom');
  if (sel && customEl && sel.value) {
    customEl.value = sel.value;
    renderPtIgChips();
    updatePtCampaignRenamePreview();
  }
}

function onPtIgCustomInput() {
  const customEl = document.getElementById('ptIgCustom');
  const sel = document.getElementById('ptIgSelect');
  if (sel && customEl) {
    const val = customEl.value.trim();
    sel.value = Array.from(sel.options).some(o => o.value === val) ? val : '';
  }
  renderPtIgChips();
  updatePtCampaignRenamePreview();
}

function updatePtCampaignRenamePreview() {
  const prevEl = document.getElementById('ptRenameCampaignPreview');
  if (!prevEl) return;
  const igM = document.getElementById('ptIgMode')?.value || 'keep';
  const renameOn = !!document.getElementById('ptRenameCampaign')?.checked;
  const ctx = STATE.panelTargetingCtx;
  if (!renameOn || igM === 'keep' || !ctx || !ctx.rows.length) {
    prevEl.classList.add('hidden');
    return;
  }
  const newIg = igM === 'broad' ? 'Broad' : String(document.getElementById('ptIgCustom')?.value || document.getElementById('ptIgSelect')?.value || '').trim();
  if (!newIg) {
    prevEl.classList.add('hidden');
    return;
  }
  const sampleRow = ctx.rows[0];
  const srcCampName = sampleRow._panelLevel === 'campaigns' ? sampleRow.name : (sampleRow.campaignName || sampleRow.name || '');
  const nextCampName = uiReplaceCampaignIgInName(srcCampName, newIg);
  prevEl.textContent = ctx.rows.length === 1 && srcCampName
    ? `Preview: "${srcCampName}" → "${nextCampName}"`
    : `Preview on ${ctx.rows.length} selected item(s): campaign IG tag → "${uiFormatJoinedIgTag(newIg)}"`;
  prevEl.classList.remove('hidden');
}

function openPanelTargetingModalForTicked() {
  const ticked = getTickedPanelRowsAll();
  if (!ticked.length) return showErrorBanner('Tick at least one Campaign, Ad Set, or Ad row first.');
  openPanelTargetingModal(ticked.map(r => r.id));
}

function togglePtStepPanels() {
  const incM = document.getElementById('ptIncludeMode')?.value || 'keep';
  const excM = document.getElementById('ptExcludeMode')?.value || 'keep';
  const ageM = document.getElementById('ptAgeMode')?.value || 'keep';
  const genM = document.getElementById('ptGenderMode')?.value || 'keep';
  const igM = document.getElementById('ptIgMode')?.value || 'keep';
  document.getElementById('ptIncludeWrap')?.classList.toggle('hidden', incM === 'keep');
  document.getElementById('ptExcludeWrap')?.classList.toggle('hidden', excM === 'keep' || excM === 'clear');
  document.getElementById('ptAudienceWrap')?.classList.toggle('hidden', ageM === 'keep' && genM === 'keep');
  document.getElementById('ptAgeInputs')?.classList.toggle('hidden', ageM === 'keep');
  document.getElementById('ptGenderInputWrap')?.classList.toggle('hidden', genM === 'keep');
  document.getElementById('ptIgWrap')?.classList.toggle('hidden', igM !== 'set');
  document.getElementById('ptRenameCampWrap')?.classList.toggle('hidden', igM === 'keep');
  updatePtCampaignRenamePreview();
}

async function openPanelTargetingModal(ids) {
  const idSet = new Set((ids || []).map(String));
  const rows = getAllEditablePanelRows().filter(r => idSet.has(String(r.id)));
  if (!rows.length) return;
  const level = (rows.length === 1 && rows[0]._panelLevel) ? rows[0]._panelLevel : (rows[0]._panelLevel || STATE.panelMode); // campaigns | adsets | ads
  STATE.panelTargetingCtx = { level, rows };

  document.getElementById('ptModalTitle').textContent = rows.length === 1
    ? `🎯 Edit Targeting — ${rows[0].name}`
    : `🎯 Bulk Edit Targeting (${rows.length} ${level})`;
  document.getElementById('ptModalSub').textContent = level === 'campaigns'
    ? 'Changes apply to Ad Sets inside the selected campaign(s). Only sections switched from "Keep Current" are modified.'
    : (level === 'ads'
      ? 'Changes apply to each selected Ad’s parent Ad Set. Only sections switched from "Keep Current" are modified.'
      : 'Only sections switched away from "Keep Current" are modified on Meta.');

  // Populate location & IG dropdowns
  const locSel = document.getElementById('ptLocInclude');
  if (locSel) {
    locSel.innerHTML = (STATE.locations || []).map(l => `<option value="${esc(l.name)}">${esc(l.name)}</option>`).join('');
    if (window.LocMulti) {
      LocMulti.enhance('ptLocInclude');
      LocMulti.enhance('ptLocExclude', { emptyLabel: 'Pick or type excluded places' });
      LocMulti.set('ptLocInclude', (STATE.locations && STATE.locations[0]) ? STATE.locations[0].name : '', true);
      LocMulti.set('ptLocExclude', '', true);
      LocMulti.refresh('ptLocInclude');
      LocMulti.refresh('ptLocExclude');
    }
  }
  if (window.GeoPicker) {
    GeoPicker.mount('ptGeoPicker', { accounts: Array.from(new Set(rows.map(r => r.account))), includeId: 'ptLocInclude', excludeId: 'ptLocExclude' });
  }
  const igSel = document.getElementById('ptIgSelect');
  if (igSel) {
    igSel.innerHTML = `<option value="">-- Quick pick single IG preset --</option>` + (STATE.igPresets || []).filter(x => !/broad/i.test(x.name)).map(ig => `<option value="${esc(ig.name)}">${esc(ig.name)}${ig.notes ? ' — ' + esc(ig.notes) : ''}</option>`).join('');
  }
  const ptIgCust = document.getElementById('ptIgCustom');
  if (ptIgCust) ptIgCust.value = '';
  const renameChk = document.getElementById('ptRenameCampaign');
  if (renameChk) renameChk.checked = true;
  renderPtIgChips();

  ['ptIncludeMode', 'ptExcludeMode', 'ptAgeMode', 'ptGenderMode', 'ptIgMode'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = 'keep';
  });
  togglePtStepPanels();
  document.getElementById('modalPanelTargeting').classList.remove('hidden');

  const liveBox = document.getElementById('ptCurrentLiveBox');
  if (liveBox) {
    if (rows.length === 1) {
      liveBox.innerHTML = '<span class="font-semibold">Loading current Meta targeting...</span>';
      try {
        const cur = await api('/api/panel/targeting/get', {
          method: 'POST',
          body: JSON.stringify({ account: rows[0].account, level, id: rows[0].id, adsetId: rows[0].adsetId || '' })
        });
        if (cur && cur.ok) {
          document.getElementById('ptAgeMin').value = cur.ageMin || 24;
          document.getElementById('ptAgeMax').value = cur.ageMax || 64;
          document.getElementById('ptGender').value = cur.gender || 'ALL';
          liveBox.innerHTML = `
            <div class="font-bold">Current Targeting on Meta ${cur.adsetName ? `<span class="font-normal">(${esc(cur.adsetName)})</span>` : ''}:</div>
            <div>📍 <b>Include:</b> ${esc(cur.includeSummary)} · 🚫 <b>Exclude:</b> ${esc(cur.excludeSummary)}</div>
            <div>👤 <b>Audience:</b> Age ${cur.ageMin}–${cur.ageMax} · ${esc(cur.gender)} · 🎯 <b>IG:</b> ${esc(cur.igSummary)}</div>`;
        }
      } catch (e) {
        liveBox.innerHTML = `<span class="text-rose-700">Could not read preview (${esc(e.message)}) — you can still apply edits below.</span>`;
      }
    } else {
      liveBox.innerHTML = `<b>Bulk Editing ${rows.length} ${level}</b> across ${Array.from(new Set(rows.map(r => r.account))).join(', ')}. Leave any step on <b>Keep Current</b> to preserve existing settings.`;
    }
  }
}

async function submitPanelTargetingUpdate() {
  const ctx = STATE.panelTargetingCtx;
  if (!ctx || !ctx.rows.length) return;
  const includeMode = document.getElementById('ptIncludeMode')?.value || 'keep';
  const excludeMode = document.getElementById('ptExcludeMode')?.value || 'keep';
  const ageMode = document.getElementById('ptAgeMode')?.value || 'keep';
  const genderMode = document.getElementById('ptGenderMode')?.value || 'keep';
  const igMode = document.getElementById('ptIgMode')?.value || 'keep';
  if (includeMode === 'keep' && excludeMode === 'keep' && ageMode === 'keep' && genderMode === 'keep' && igMode === 'keep') {
    return showErrorBanner('Change at least one dropdown from "Keep Current" first.');
  }
  const igVal = String(document.getElementById('ptIgCustom')?.value || document.getElementById('ptIgSelect')?.value || '').trim();
  if (igMode === 'set' && !igVal) {
    return showErrorBanner('Select, join (`+`), or type an IG preset / custom keywords first.');
  }
  const geoPicked = (window.GeoPicker && GeoPicker.value('ptGeoPicker')) || {};
  const patch = {
    includeMode,
    includeLocation: window.LocMulti ? LocMulti.value('ptLocInclude') : (document.getElementById('ptLocInclude')?.value || ''),
    includeGeoItems: Array.isArray(geoPicked.geoItems) ? geoPicked.geoItems : [],
    excludeMode,
    excludeLocation: window.LocMulti ? LocMulti.value('ptLocExclude') : (document.getElementById('ptLocExclude')?.value || ''),
    ageMode,
    ageMin: parseInt(document.getElementById('ptAgeMin')?.value || '24', 10) || 24,
    ageMax: parseInt(document.getElementById('ptAgeMax')?.value || '64', 10) || 64,
    genderMode,
    gender: document.getElementById('ptGender')?.value || 'ALL',
    igMode,
    ig: igVal,
    renameCampaign: !!document.getElementById('ptRenameCampaign')?.checked,
    includePausedAdsets: !!document.getElementById('ptIncludePausedAdsets')?.checked
  };
  const items = ctx.rows.map(r => ({
    id: r.id,
    adsetId: r.adsetId || '',
    campaignId: r._panelLevel === 'campaigns' ? r.id : (r.campaignId || ''),
    campaignName: r._panelLevel === 'campaigns' ? r.name : (r.campaignName || ''),
    account: r.account,
    level: r._panelLevel || ctx.level,
    name: r.name
  }));
  closeModal('modalPanelTargeting');
  await withBusyAction('panel_targeting', `Updating Targeting (${items.length})...`, 'Updating Meta Ad Set targeting cleanly...', 'btnApplyPanelTargeting', async () => {
    try {
      const res = await api('/api/panel/targeting/update', { method: 'POST', body: JSON.stringify({ items, patch }) });
      const renamedCamps = new Map();
      (res.results || []).forEach(out => {
        const row = findPanelRowAny(out.id);
        if (row) {
          row.resultMsg = (out.ok ? '✅ ' : '❌ ') + out.message;
          if (out.ok && out.newCampaignName) {
            if (row._panelLevel === 'campaigns') {
              row.name = out.newCampaignName;
              row.newName = out.newCampaignName;
            } else {
              row.campaignName = out.newCampaignName;
            }
          }
        }
        if (out.ok && out.campaignId && out.newCampaignName) {
          renamedCamps.set(String(out.campaignId), out.newCampaignName);
        }
      });
      if (renamedCamps.size) {
        const patchList = list => (list || []).forEach(r => {
          if (r && r._panelLevel === 'campaigns' && renamedCamps.has(String(r.id))) {
            r.name = renamedCamps.get(String(r.id));
            r.newName = r.name;
          } else if (r && r.campaignId && renamedCamps.has(String(r.campaignId))) {
            r.campaignName = renamedCamps.get(String(r.campaignId));
          }
        });
        patchList(STATE.panelRows);
        patchList(STATE.panelCache?.campaigns);
        patchList(STATE.panelCache?.adsets);
        patchList(STATE.panelCache?.ads);
        Object.values(STATE.panelCampAdsets || {}).forEach(patchList);
      }
      renderPanelTable();
      showToast(`Targeting updated on ${res.okCount}/${items.length} item(s).`, res.failCount ? 'warn' : 'success');
    } catch (e) { showErrorBanner(e.message); }
  });
}

// ── GOOGLE SHEET BULK ACTIONS ──
const PANEL_SHEET_HEADERS = ['Account', 'Target ID', 'Action', 'Budget', 'Bid / ROAS', 'Rename', 'IG', 'Include Location', 'Exclude Location', 'Age', 'Gender'];

function openPanelSheetModal() {
  clearPanelSheetFile();
  document.getElementById('panelSheetCrossCheckBar')?.classList.add('hidden');
  const savedUrl = getUserLocal('panel_sheet_url', '') || (STATE.userPrefs && STATE.userPrefs.panelSheetUrl) || '';
  const urlEl = document.getElementById('panelSheetUrl');
  if (urlEl && !urlEl.value && savedUrl) urlEl.value = savedUrl;
  STATE.panelSheetPreviewRows = [];
  STATE.panelSheetPickedIds = new Set();
  const acctSel = document.getElementById('panelSheetPickAcct');
  if (acctSel) {
    acctSel.innerHTML = '<option value="ALL">All Accounts</option>'
      + (STATE.accounts || []).map(a => `<option value="${esc(a.name)}">${esc(a.name)}${a.metaName && a.metaName !== a.name ? ` (${esc(a.metaName)})` : ''}</option>`).join('');
    if (window.AcctMulti) {
      AcctMulti.enhance('panelSheetPickAcct', { onChange: () => renderPanelSheetIdPicker() });
      AcctMulti.refresh('panelSheetPickAcct');
    }
  }
  const lvlSel = document.getElementById('panelSheetPickLevel');
  if (lvlSel && ['campaigns', 'adsets', 'ads'].includes(STATE.panelMode)) lvlSel.value = STATE.panelMode;
  const ticked = typeof getTickedPanelRowsAll === 'function' ? getTickedPanelRowsAll() : [];
  const tickedBtn = document.getElementById('btnPanelSheetUseTicked');
  if (tickedBtn) tickedBtn.textContent = `Load Ticked Panel Rows (${ticked.length})`;
  document.getElementById('modalPanelSheet').classList.remove('hidden');
  loadPanelSheetIdPicker(false);
}

function getPanelSheetPickerPool() {
  const level = document.getElementById('panelSheetPickLevel')?.value || 'adsets';
  const cached = (STATE.panelCache && Array.isArray(STATE.panelCache[level])) ? STATE.panelCache[level] : [];
  const tree = typeof getAllExpandedTreeRows === 'function'
    ? getAllExpandedTreeRows().filter(r => (r._panelLevel || '') === level)
    : [];
  const byId = new Map();
  for (const r of [...cached, ...tree]) {
    if (r && r.id && !byId.has(String(r.id))) byId.set(String(r.id), r);
  }
  return Array.from(byId.values());
}

function getFilteredPanelSheetPickerRows() {
  const q = String(document.getElementById('panelSheetPickSearch')?.value || '').trim().toLowerCase();
  const terms = q ? q.split(',').map(s => s.trim()).filter(Boolean) : [];
  return getPanelSheetPickerPool().filter(r => {
    if (window.AcctMulti ? !AcctMulti.has('panelSheetPickAcct', r.account) : ((document.getElementById('panelSheetPickAcct')?.value || 'ALL') !== 'ALL' && r.account !== document.getElementById('panelSheetPickAcct')?.value)) return false;
    if (!terms.length) return true;
    const hay = `${r.account} ${r.name} ${r.id} ${r.campaignName || ''} ${r.adsetName || ''}`.toLowerCase();
    return terms.some(t => hay.includes(t));
  });
}

function renderPanelSheetIdPicker() {
  const wrap = document.getElementById('panelSheetPickList');
  const badge = document.getElementById('panelSheetPickerBadge');
  const picked = STATE.panelSheetPickedIds || (STATE.panelSheetPickedIds = new Set());
  if (badge) badge.textContent = `${picked.size} selected`;
  if (!wrap) return;
  const rows = getFilteredPanelSheetPickerRows();
  const level = document.getElementById('panelSheetPickLevel')?.value || 'adsets';
  if (!rows.length) {
    wrap.innerHTML = `<div class="p-3 text-center text-slate-400">No ${esc(level)} cached yet for this filter — click <strong>Fetch IDs</strong> to load from Meta.</div>`;
    return;
  }
  const lvlTag = level === 'campaigns' ? 'CAMP' : (level === 'ads' ? 'AD' : 'ADSET');
  wrap.innerHTML = rows.slice(0, 200).map(r => {
    const id = String(r.id);
    const chk = picked.has(id) ? 'checked' : '';
    const stCls = r.status === 'ACTIVE' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-700';
    return `<label class="flex items-center gap-2 px-2.5 py-1.5 hover:bg-slate-50 cursor-pointer">
      <input type="checkbox" ${chk} onchange="togglePanelSheetPickId('${esc(id)}', this.checked)" class="rounded border-slate-300" />
      <span class="px-1.5 py-0.5 rounded bg-slate-900 text-white text-[10px] font-bold shrink-0">${esc(r.account)}</span>
      <span class="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[10px] font-bold shrink-0">${lvlTag}</span>
      <span class="px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 ${stCls}">${esc(r.status || r.effectiveStatus || '')}</span>
      <span class="font-semibold text-slate-800 truncate flex-1" title="${esc(r.name)}">${esc(r.name)}</span>
      <span class="font-mono text-[10px] text-slate-500 shrink-0">${esc(id)}</span>
    </label>`;
  }).join('') + (rows.length > 200 ? `<div class="p-2 text-center text-[10px] text-slate-400">Showing first 200 of ${rows.length} — narrow with Search above.</div>` : '');
}

function togglePanelSheetPickId(id, on) {
  const picked = STATE.panelSheetPickedIds || (STATE.panelSheetPickedIds = new Set());
  if (on) picked.add(String(id)); else picked.delete(String(id));
  const badge = document.getElementById('panelSheetPickerBadge');
  if (badge) badge.textContent = `${picked.size} selected`;
}

function toggleAllPanelSheetPickIds(checked) {
  const picked = STATE.panelSheetPickedIds || (STATE.panelSheetPickedIds = new Set());
  const vis = getFilteredPanelSheetPickerRows();
  vis.forEach(r => {
    if (checked) picked.add(String(r.id));
    else picked.delete(String(r.id));
  });
  renderPanelSheetIdPicker();
}

async function loadPanelSheetIdPicker(fetchLive = true) {
  if (!fetchLive) {
    renderPanelSheetIdPicker();
    return;
  }
  const level = document.getElementById('panelSheetPickLevel')?.value || 'adsets';
  const acctVal = document.getElementById('panelSheetPickAcct')?.value || 'ALL';
  const accounts = acctVal === 'ALL' ? ['ALL'] : [acctVal];
  const q = String(document.getElementById('panelSheetPickSearch')?.value || '').trim();
  const datePayload = typeof getPanelDatePayload === 'function' ? getPanelDatePayload() : { datePreset: 'today' };
  const btn = document.getElementById('btnPanelSheetFetchIds');
  if (btn) { btn.disabled = true; btn.textContent = 'Loading...'; }
  try {
    let res;
    if (/\d{6,}/.test(q)) {
      res = await api('/api/panel/lookup', { method: 'POST', body: JSON.stringify({ query: q, view: level, accounts, ...datePayload }) });
    } else {
      res = await api('/api/panel/data', { method: 'POST', body: JSON.stringify({ view: level, accounts, includePaused: true, ...datePayload }) });
    }
    const mapped = (res.rows || []).map(r => mapClientPanelRow(r, level));
    STATE.panelCache = STATE.panelCache || {};
    const prev = Array.isArray(STATE.panelCache[level]) ? STATE.panelCache[level] : [];
    const merged = new Map(prev.map(r => [String(r.id), r]));
    mapped.forEach(r => merged.set(String(r.id), r));
    STATE.panelCache[level] = Array.from(merged.values());
    renderPanelSheetIdPicker();
    if (!mapped.length) showToast(`No ${level} found for this filter.`, 'warn');
  } catch (e) {
    showErrorBanner(e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Fetch IDs'; }
  }
}

function appendSheetPickerRowsToTextarea(rowsToAppend) {
  clearPanelSheetFile();
  const ta = document.getElementById('panelSheetPaste');
  if (!ta) return;
  const action = document.getElementById('panelSheetPickAction')?.value || '';
  const curLines = String(ta.value || '').trim() ? String(ta.value).trim().split(/\r?\n/) : [];
  if (!curLines.length) curLines.push(PANEL_SHEET_HEADERS.join('\t'));
  const existingIds = new Set(curLines.map(l => (l.match(/\d{6,}/) || [])[0]).filter(Boolean));
  let added = 0;
  for (const r of rowsToAppend) {
    const id = String(r.id || '').trim();
    if (!id || existingIds.has(id)) continue;
    existingIds.add(id);
    curLines.push([r.account || '', id, action, '', '', '', '', '', '', '', ''].join('\t'));
    added++;
  }
  ta.value = curLines.join('\n');
  return added;
}

function appendPickedIdsToSheetTable() {
  const picked = STATE.panelSheetPickedIds || new Set();
  if (!picked.size) return showErrorBanner('Tick at least one Campaign, Ad Set, or Ad ID first.');
  const allPools = ['campaigns', 'adsets', 'ads'].flatMap(lvl => (STATE.panelCache && Array.isArray(STATE.panelCache[lvl])) ? STATE.panelCache[lvl] : []);
  const tree = typeof getAllExpandedTreeRows === 'function' ? getAllExpandedTreeRows() : [];
  const byId = new Map([...allPools, ...tree].filter(r => r && r.id).map(r => [String(r.id), r]));
  const chosen = Array.from(picked).map(id => byId.get(String(id))).filter(Boolean);
  const added = appendSheetPickerRowsToTextarea(chosen);
  STATE.panelSheetPickedIds.clear();
  renderPanelSheetIdPicker();
  if (added) {
    previewPanelSheet();
  } else {
    showToast('Selected ID(s) are already in the sheet box.', 'info');
  }
}

function addTickedPanelRowsToSheet() {
  const ticked = typeof getTickedPanelRowsAll === 'function' ? getTickedPanelRowsAll() : [];
  if (!ticked.length) return showErrorBanner('Tick one or more rows in Panel Control first, or use "Fetch IDs" here.');
  appendSheetPickerRowsToTextarea(ticked);
  previewPanelSheet();
}

function copyPanelSheetPattern() {
  const row1 = PANEL_SHEET_HEADERS.join('\t');
  const row2 = ['MA1', '120250000000000000', 'PAUSED', '600', '1.5x', '', 'IG9b', 'Maharashtra', 'Pune', '25-55', 'All'].join('\t');
  const txt = `${row1}\n${row2}`;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(txt).then(() => showToast('Copied Google Sheet header + sample row — paste directly into Row 1 Col A!', 'success')).catch(() => { });
  }
}

function downloadPanelSheetTemplate() {
  const lines = [
    PANEL_SHEET_HEADERS.join(','),
    ['MA1', '120250000000000000', 'PAUSED', '', '', '', '', '', '', '', ''].join(','),
    ['MA2', '120250000000000001', 'ACTIVE', '+20%', '135', '', 'IG9b', 'Maharashtra', 'Hyderabad', '25-55', 'All'].join(','),
    ['', '120250000000000002', '', '800', '1.6x', 'MH IG9b Camp 2 ABO ROAS 711', '', '+Gujarat', '', '', 'Female'].join(',')
  ];
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'meta-bulk-actions-template.csv';
  a.click();
}

function arrayBufferToBase64Client(buf) {
  const bytes = new Uint8Array(buf);
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function sheetToExact2DRows(ws) {
  if (!ws || !ws['!ref'] || typeof XLSX === 'undefined') return [];
  const range = XLSX.utils.decode_range(ws['!ref']);
  const maxR = Math.min(range.e.r, 5000);
  const maxC = Math.min(range.e.c, 60);
  const out = [];
  for (let r = range.s.r; r <= maxR; r++) {
    const row = [];
    for (let c = range.s.c; c <= maxC; c++) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = ws[addr];
      if (!cell) { row.push(''); continue; }
      if (cell.t === 'e') { row.push(''); continue; }
      if (cell.t === 's' || typeof cell.v === 'string') {
        row.push(cell.v);
      } else if (cell.t === 'n') {
        const w = cell.w ? String(cell.w).trim() : '';
        if (/^\d{13,}$/.test(w)) row.push(w);
        else row.push(cell.v);
      } else if (cell.t === 'b') {
        row.push(cell.v ? 'TRUE' : 'FALSE');
      } else {
        row.push(cell.w != null ? cell.w : (cell.v != null ? cell.v : ''));
      }
    }
    out.push(row);
  }
  return out;
}

async function readSpreadsheetFileClient(file) {
  const fileName = String(file.name || 'workbook.xlsx');
  const ext = (fileName.split('.').pop() || '').toLowerCase();
  const buf = await file.arrayBuffer();
  if (typeof XLSX !== 'undefined') {
    const wb = XLSX.read(buf, { type: 'array', raw: true });
    const sheets = (wb.SheetNames || []).map(name => ({
      name,
      rows: sheetToExact2DRows(wb.Sheets[name])
    }));
    return { fileName, sheets, tabNames: wb.SheetNames || [] };
  }
  if (ext === 'csv' || ext === 'tsv' || ext === 'txt') {
    const text = new TextDecoder('utf-8').decode(buf);
    return { fileName, pastedText: text, sheets: null, tabNames: [] };
  }
  return { fileName, xlsxBase64: arrayBufferToBase64Client(buf), sheets: null, tabNames: [] };
}

async function handlePanelSheetFileUpload(inputEl) {
  const file = inputEl && inputEl.files && inputEl.files[0];
  if (!file) return;
  try {
    const parsed = await readSpreadsheetFileClient(file);
    STATE.panelSheetUpload = parsed;
    const lbl = document.getElementById('panelSheetFileLabel');
    const clr = document.getElementById('btnClearPanelSheetFile');
    const tabSel = document.getElementById('panelSheetTabSelect');
    const tabs = parsed.tabNames || [];
    if (lbl) lbl.textContent = `Loaded: ${parsed.fileName}${tabs.length ? ` (${tabs.length} tab${tabs.length > 1 ? 's' : ''})` : ''}`;
    if (clr) clr.classList.remove('hidden');
    if (tabSel) {
      if (tabs.length > 1) {
        tabSel.innerHTML = `<option value="ALL">All Actionable Tabs (${tabs.length})</option>` + tabs.map(t => `<option value="${esc(t)}">${esc(t)}</option>`).join('');
        tabSel.value = 'ALL';
        tabSel.classList.remove('hidden');
      } else {
        tabSel.classList.add('hidden');
      }
    }
    await previewPanelSheet();
  } catch (e) {
    showErrorBanner(`Failed to read Excel file: ${e.message}`);
  }
}

function clearPanelSheetFile() {
  STATE.panelSheetUpload = null;
  const inp = document.getElementById('panelSheetFile');
  if (inp) inp.value = '';
  const lbl = document.getElementById('panelSheetFileLabel');
  if (lbl) lbl.textContent = 'No Excel file uploaded';
  document.getElementById('btnClearPanelSheetFile')?.classList.add('hidden');
  document.getElementById('panelSheetTabSelect')?.classList.add('hidden');
}

function getFilteredPanelSheetRows() {
  const rows = STATE.panelSheetPreviewRows || [];
  const fTab = document.getElementById('panelSheetFilterTab')?.value || 'ALL';
  const fKind = document.getElementById('panelSheetFilterKind')?.value || 'ALL';
  const q = String(document.getElementById('panelSheetFilterSearch')?.value || '').trim();
  return rows.map((r, idx) => ({ r, idx })).filter(({ r }) => {
    if (fTab !== 'ALL' && String(r.tabName || '') !== fTab) return false;
    if (window.AcctMulti ? !AcctMulti.has('panelSheetFilterAcct', r.account) : ((document.getElementById('panelSheetFilterAcct')?.value || 'ALL') !== 'ALL' && String(r.account || '') !== document.getElementById('panelSheetFilterAcct')?.value)) return false;
    if (fKind === 'SELECTED' && !(r.ok && r.selected)) return false;
    if (fKind === 'ACTIONABLE' && !(r.ok && r.hasRealChange && !r._skipReason)) return false;
    if (fKind === 'NOCHANGE' && !(r.ok && (!r.hasRealChange || r._skipReason))) return false;
    if (fKind === 'ERROR' && r.ok) return false;
    if (q && !matchesMultiSearch(q, [r.tabName, r.account, r.metaAccountName, r.excelAccount, r.entityName, r.targetId, r.actionsSummary, r.error])) return false;
    return true;
  });
}

function updatePanelSheetCrossCheckFilters() {
  const rows = STATE.panelSheetPreviewRows || [];
  const bar = document.getElementById('panelSheetCrossCheckBar');
  if (bar) bar.classList.toggle('hidden', rows.length === 0);
  const tabSel = document.getElementById('panelSheetFilterTab');
  if (tabSel) {
    const prev = tabSel.value || 'ALL';
    const tabs = Array.from(new Set(rows.map(r => r.tabName).filter(Boolean)));
    tabSel.innerHTML = '<option value="ALL">All Tabs</option>' + tabs.map(t => `<option value="${esc(t)}">${esc(t)}</option>`).join('');
    tabSel.value = tabs.includes(prev) ? prev : 'ALL';
  }
  const acctSel = document.getElementById('panelSheetFilterAcct');
  if (acctSel) {
    const accts = Array.from(new Set(rows.map(r => r.account).filter(Boolean)));
    acctSel.innerHTML = '<option value="ALL">All Accounts</option>' + accts.map(a => {
      const m = rows.find(x => x.account === a && x.metaAccountName)?.metaAccountName || STATE.accountMap?.[a]?.metaName || '';
      return `<option value="${esc(a)}">${esc(a)}${m && m !== a ? ` (${esc(m)})` : ''}</option>`;
    }).join('');
    if (window.AcctMulti) {
      AcctMulti.enhance('panelSheetFilterAcct', { onChange: () => renderPanelSheetCrossCheckTable() });
      AcctMulti.refresh('panelSheetFilterAcct');
    }
  }
}

function renderPanelSheetCrossCheckTable() {
  const rows = STATE.panelSheetPreviewRows || [];
  const wrap = document.getElementById('panelSheetPreviewWrap');
  const sumEl = document.getElementById('panelSheetSummary');
  const applyBtn = document.getElementById('btnApplyPanelSheet');
  const selectedRows = rows.filter(r => r.ok && r.selected);
  const validRows = rows.filter(r => r.ok);
  const errRows = rows.filter(r => !r.ok);

  if (applyBtn) applyBtn.textContent = `⚡ Push Selected Changes (${selectedRows.length})`;
  if (sumEl) {
    const perAcct = {};
    selectedRows.forEach(r => { perAcct[r.account] = (perAcct[r.account] || 0) + 1; });
    const acctBreakdown = Object.entries(perAcct).map(([k, n]) => `${k}:${n}`).join(' · ');
    sumEl.innerHTML = `<strong>${selectedRows.length}</strong> ticked to push · ${validRows.length}/${rows.length} matched${errRows.length ? ` · <span class="text-rose-700">${errRows.length} error(s)</span>` : ''}${acctBreakdown ? ` <span class="text-slate-400">|</span> <span class="text-indigo-700">${esc(acctBreakdown)}</span>` : ''}`;
  }
  if (!wrap) return;
  if (!rows.length) {
    wrap.innerHTML = '<p class="p-6 text-center text-slate-400">No rows found to preview.</p>';
    return;
  }
  const filtered = getFilteredPanelSheetRows();
  const visValid = filtered.filter(({ r }) => r.ok);
  const allVisChecked = visValid.length > 0 && visValid.every(({ r }) => r.selected);
  wrap.innerHTML = `<table class="w-full text-left text-[11px]">
    <thead class="bg-slate-100 text-slate-600 uppercase text-[10px] sticky top-0 z-10">
      <tr>
        <th class="p-2 w-7"><input type="checkbox" ${allVisChecked ? 'checked' : ''} onchange="toggleAllVisiblePanelSheetRows(this.checked)" title="Toggle all visible valid rows" /></th>
        <th class="p-2">Row / Tab</th>
        <th class="p-2">Account</th>
        <th class="p-2">Level</th>
        <th class="p-2">Entity on Meta</th>
        <th class="p-2">Planned Action</th>
      </tr>
    </thead>
    <tbody class="divide-y divide-slate-200">${filtered.map(({ r, idx }) => {
    if (!r.ok) {
      return `<tr class="bg-rose-50/70"><td class="p-2"></td><td class="p-2 font-mono text-[10px]">#${r.rowNum}${r.tabName ? `<div class="text-slate-500">${esc(r.tabName)}</div>` : ''}</td><td class="p-2 font-semibold text-slate-700">${esc(r.excelAccount || r.account || '-')}</td><td colspan="3" class="p-2 text-rose-700 font-semibold">❌ ${esc(r.error)}</td></tr>`;
    }
    const metaAcc = r.metaAccountName || STATE.accountMap?.[r.account]?.metaName || '';
    const sheetAccNote = (r.excelAccount && r.excelAccount.toUpperCase() !== String(r.account || '').toUpperCase()) ? `From "${r.excelAccount}"` : '';
    const rowCls = r.selected ? 'hover:bg-white bg-emerald-50/20' : 'opacity-65 bg-slate-50/80 hover:bg-white';
    const actCls = r.selected ? 'text-emerald-700 font-bold' : 'text-slate-500 font-semibold';
    return `<tr class="${rowCls}">
        <td class="p-2"><input type="checkbox" ${r.selected ? 'checked' : ''} onchange="togglePanelSheetRow(${idx}, this.checked)" /></td>
        <td class="p-2 font-mono text-[10px]">#${r.rowNum}${r.tabName ? `<div class="text-[9px] px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 font-sans font-bold inline-block mt-0.5">${esc(r.tabName)}</div>` : ''}</td>
        <td class="p-2">
          <div class="font-bold text-slate-900">${esc(r.account)}</div>
          ${metaAcc && metaAcc !== r.account ? `<div class="text-[10px] text-slate-500">${esc(metaAcc)}</div>` : ''}
          ${sheetAccNote ? `<div class="text-[9px] text-indigo-600 font-semibold">${esc(sheetAccNote)}</div>` : ''}
        </td>
        <td class="p-2"><span class="px-1.5 py-0.5 rounded font-bold uppercase text-[10px] ${r.level === 'campaigns' ? 'bg-purple-100 text-purple-800' : (r.level === 'adsets' ? 'bg-indigo-50 text-indigo-700' : 'bg-sky-100 text-sky-800')}">${esc(r.level === 'campaigns' ? 'CAMPAIGN' : (r.level === 'adsets' ? 'ADSET' : 'AD'))}</span></td>
        <td class="p-2 max-w-[260px]">
          <div class="font-semibold text-slate-900 truncate" title="${esc(r.entityName)} (${esc(r.targetId)})">${esc(r.entityName)}</div>
          <div class="text-[10px] font-mono text-slate-400">${esc(r.targetId)} · ${esc(r.curStatus)}${r.curBudgetRs ? ` · ₹${r.curBudgetRs}` : ''}${r.curBidRs ? ` · Bid ₹${r.curBidRs}` : ''}${r.matchSource === 'name' ? ' <span class="text-indigo-600 font-sans font-bold">[Matched by Name]</span>' : ''}</div>
          ${(r.level !== 'campaigns' && (r.campaignId || r.campaignName)) ? `<div class="text-[10px] text-indigo-700 truncate" title="${esc(r.campaignName || '')} (${esc(r.campaignId || '')})">Camp: ${esc(r.campaignName || '')}${r.campaignId ? ` <span class="font-mono">(${esc(r.campaignId)})</span>` : ''}</div>` : ''}
        </td>
        <td class="p-2 ${actCls}">${esc(r.actionsSummary)}</td>
      </tr>`;
  }).join('') || '<tr><td colspan="6" class="p-6 text-center text-slate-400">No rows match the current filter.</td></tr>'}</tbody></table>`;
}

function togglePanelSheetRow(idx, checked) {
  const r = (STATE.panelSheetPreviewRows || [])[idx];
  if (r && r.ok) r.selected = !!checked;
  renderPanelSheetCrossCheckTable();
}

function toggleAllVisiblePanelSheetRows(checked) {
  getFilteredPanelSheetRows().forEach(({ r }) => {
    if (r && r.ok) r.selected = !!checked;
  });
  renderPanelSheetCrossCheckTable();
}

function selectPanelSheetRows(mode) {
  (STATE.panelSheetPreviewRows || []).forEach(r => {
    if (!r || !r.ok) return;
    if (mode === 'ACTIONABLE') r.selected = !!(r.hasRealChange && !r._skipReason);
    else if (mode === 'NONE') r.selected = false;
  });
  renderPanelSheetCrossCheckTable();
}

async function previewPanelSheet() {
  const sheetUrl = document.getElementById('panelSheetUrl')?.value.trim() || '';
  const pastedText = document.getElementById('panelSheetPaste')?.value.trim() || '';
  const upload = STATE.panelSheetUpload || null;
  const selectedTab = document.getElementById('panelSheetTabSelect')?.value || 'ALL';
  if (sheetUrl) { setUserLocal('panel_sheet_url', sheetUrl); saveUserPrefs({ panelSheetUrl: sheetUrl }); }
  const wrap = document.getElementById('panelSheetPreviewWrap');
  const sumEl = document.getElementById('panelSheetSummary');
  if (wrap) wrap.innerHTML = '<div class="p-6 text-center text-slate-500">Reading sheet, mapping accounts (MA1–MA4, FA1–FA5) &amp; resolving entities on Meta...</div>';
  await withBusyAction('panel_sheet_prev', 'Generating Cross-Check List...', 'Mapping account names & verifying entities on Meta before pushing...', 'btnPreviewPanelSheet', async () => {
    try {
      const mode = STATE.sheetLaunchMode || 'campaign';
      const payload = upload
        ? { sheets: upload.sheets || null, xlsxBase64: upload.xlsxBase64 || '', pastedText: upload.pastedText || pastedText, selectedTab, mode }
        : { sheetUrl, pastedText, mode };
      const res = await api('/api/panel/sheet-preview', { method: 'POST', body: JSON.stringify(payload) });
      STATE.panelSheetPreviewRows = (res.rows || []).map(r => ({
        ...r,
        selected: r.ok ? (r.selected !== undefined ? !!r.selected : true) : false
      }));
      updatePanelSheetCrossCheckFilters();
      renderPanelSheetCrossCheckTable();
      if ((res.tabsSummary || []).length && sumEl) {
        const activeTabs = res.tabsSummary.filter(t => !t.skipped && t.count > 0).length;
        showToast(`Cross-check list ready: ${res.actionableCount ?? res.validCount} actionable row(s) across ${activeTabs || 1} tab(s). Review before pushing!`, 'success');
      }
    } catch (e) {
      if (wrap) wrap.innerHTML = `<div class="p-4 text-rose-700 font-semibold">❌ ${esc(e.message)}</div>`;
      showErrorBanner(e.message);
    }
  });
}

// ── CLEANUP SECTION 3: SIMILAR AD SETS IN SAME CAMPAIGN (3D + TOP AD SET LOGIC) ──
async function scanSimilarAdSetsCleanup(dryRun = false) {
  const acctList = AcctMulti.list('dupAdsetAccountFilter');
  const acct = acctList.includes('ALL') ? 'ALL' : acctList.join(' + ');
  const days = Math.max(1, Math.min(30, parseInt(document.getElementById('dupAdsetDays')?.value || '3', 10) || 3));
  const refCpt = Math.max(50, parseFloat(document.getElementById('dupAdsetRefCpt')?.value || '250') || 250);
  const includePaused = !!document.getElementById('dupAdsetIncludePaused')?.checked;
  const dryEl = document.getElementById('dupAdsetDryBanner');
  if (dryEl) dryEl.classList.add('hidden');

  await withBusyAction('dup_adsets_scan', dryRun ? 'Dry Run: Scanning Similar Ad Sets...' : 'Scanning Similar Ad Sets...', `Checking matching Root + Language ad sets across ${acct} (last ${days}d)...`, dryRun ? 'btnDryDupAdsets' : 'btnScanDupAdsets', async () => {
    try {
      const res = await api('/api/tools/similar-adsets/scan', {
        method: 'POST',
        body: JSON.stringify({ accounts: acctList, days, refCpt, includePaused, dryRun })
      });
      STATE.dupAdsetCleanupRows = (res.rows || []).map(r => ({ ...r, resultMsg: '' }));
      STATE.dupAdsetCleanupSummary = res.summary || null;
      populateCampFilterFromRows('dupAdsetCampFilter', STATE.dupAdsetCleanupRows, { idKey: 'campaignId', nameKey: 'campaignName' });
      renderDupAdsetCleanupTable();
      if ((res.rateLimitedAccounts || []).length) showRateLimitPopup(res.rateLimitedAccounts, 'dup_adset_cleanup');
      const s = res.summary || {};
      if (dryRun && dryEl) {
        dryEl.innerHTML = `🧪 <strong>Dry Run Preview (saved to Tools Log — nothing changed on Meta):</strong> Found <strong>${s.groupsCount || 0}</strong> duplicate Root/Lang group(s) across ${acct} (${days}d window, Ref CPT ₹${refCpt}) → would keep <strong>${s.keepCount || 0}</strong> #1 winner(s) and pause <strong>${s.pauseCount || 0}</strong> weaker duplicate(s).`;
        dryEl.classList.remove('hidden');
      }
      showToast(`Found ${s.groupsCount || 0} duplicate Root/Lang group(s) (${s.pauseCount || 0} weaker ad set(s) suggested to pause).`, 'success');
    } catch (e) { showErrorBanner(e.message); }
  });
}

function getFilteredDupAdsetRows() {
  const roleFilter = document.getElementById('dupAdsetRoleFilter')?.value || 'ALL';
  const q = document.getElementById('dupAdsetSearch')?.value || '';
  return (STATE.dupAdsetCleanupRows || []).filter(r => {
    if (roleFilter !== 'ALL' && r.role !== roleFilter) return false;
    if (window.CampMulti && r.campaignId && !CampMulti.has('dupAdsetCampFilter', r.campaignId)) return false;
    if (q && !matchesMultiSearch(q, [r.account, r.state, r.campaignName, r.offer, r.lang, r.adsetName, r.adsetId])) return false;
    return true;
  });
}

function renderDupAdsetCleanupTable() {
  const body = document.getElementById('dupAdsetTableBody');
  const pill = document.getElementById('dupAdsetSummaryPill');
  if (!body) return;
  const all = STATE.dupAdsetCleanupRows || [];
  const sum = STATE.dupAdsetCleanupSummary;
  if (pill) {
    if (sum) {
      const pauseCnt = all.filter(r => r.role === 'PAUSE').length;
      const selCnt = all.filter(r => r.selected).length;
      pill.textContent = `${sum.groupsCount || 0} Group(s) · ${sum.keepCount || 0} Keep · ${pauseCnt} Suggested Pause (${selCnt} ticked)`;
    } else {
      pill.textContent = 'Not scanned yet';
    }
  }
  const rows = getFilteredDupAdsetRows();
  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="7" class="p-8 text-center text-slate-400">${sum ? 'No similar Root+Language duplicate ad sets match these filters.' : 'Select Account(s) above and click <strong>Scan Similar Ad Sets</strong> (or <strong>Dry Run</strong>).'}</td></tr>`;
    return;
  }
  body.innerHTML = rows.map(r => {
    const isKeep = r.role === 'KEEP';
    const isPausedDone = r.role === 'PAUSED_DONE';
    const badgeCls = isKeep ? 'bg-emerald-100 text-emerald-800' : (isPausedDone ? 'bg-slate-200 text-slate-700' : 'bg-rose-100 text-rose-800');
    const badgeTxt = isKeep ? `#${r.rank} KEEP (Winner)` : (isPausedDone ? 'PAUSED' : `#${r.rank} PAUSE`);
    const rowBg = isKeep ? 'bg-emerald-50/30' : 'hover:bg-slate-50/70';
    return `
    <tr class="${rowBg}">
      <td class="p-3"><input type="checkbox" ${r.selected ? 'checked' : ''} ${isPausedDone ? 'disabled' : ''} onchange="toggleDupAdsetRow('${esc(r.uid)}', this.checked)" /></td>
      <td class="p-3">
        <div class="font-bold text-slate-900">${esc(r.account)}</div>
        <div class="text-[11px] text-indigo-700 font-semibold">${esc(r.state || 'Unmapped')}</div>
      </td>
      <td class="p-3 max-w-[260px]">
        <p class="font-semibold text-slate-900 truncate" title="${esc(r.campaignName)}">${esc(r.campaignName)}</p>
        <p class="text-[11px] text-violet-700 font-bold">${esc(r.product)} · ${esc(r.offer)} · ${esc(r.lang)} <span class="text-slate-400 font-normal">(${r.groupSize} sets)</span></p>
      </td>
      <td class="p-3 max-w-[240px]">
        <p class="font-semibold text-slate-900 truncate" title="${esc(r.adsetName)}">${esc(r.adsetName)}</p>
        <p class="text-[10px] font-mono text-slate-400">${esc(r.adsetId)} · ₹${r.budgetRs || 0}/d · ${r.ageDays}d old</p>
      </td>
      <td class="p-3 whitespace-nowrap">
        <div class="font-bold ${r.sales > 0 ? 'text-emerald-700' : 'text-slate-700'}">${r.sales} sale(s) · ${r.sales > 0 ? `₹${r.cpt} CPT` : '₹0 CPT'}</div>
        <div class="text-[11px] text-slate-500">₹${Math.round(r.spend)} spend · ${r.clicks} clicks</div>
      </td>
      <td class="p-3 max-w-[240px]">
        <span class="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold ${badgeCls}">${esc(badgeTxt)}</span>
        <p class="text-[11px] text-slate-600 mt-0.5">${esc(r.reason || '')}</p>
      </td>
      <td class="p-3 text-[11px] font-semibold">${esc(r.resultMsg || '')}</td>
    </tr>`;
  }).join('');
}

function toggleDupAdsetRow(uid, checked) {
  const r = (STATE.dupAdsetCleanupRows || []).find(x => x.uid === uid);
  if (r) r.selected = !!checked;
  renderDupAdsetCleanupTable();
}

function toggleDupAdsetAllVisible(checked) {
  const vis = new Set(getFilteredDupAdsetRows().filter(r => r.role !== 'PAUSED_DONE').map(r => r.uid));
  (STATE.dupAdsetCleanupRows || []).forEach(r => { if (vis.has(r.uid)) r.selected = !!checked; });
  renderDupAdsetCleanupTable();
}

function selectDupAdsetRows(mode) {
  (STATE.dupAdsetCleanupRows || []).forEach(r => {
    if (r.role === 'PAUSED_DONE') r.selected = false;
    else if (mode === 'NONE') r.selected = false;
    else if (mode === 'PAUSE') r.selected = (r.role === 'PAUSE');
  });
  renderDupAdsetCleanupTable();
}

async function pauseSelectedSimilarAdsets() {
  const items = (STATE.dupAdsetCleanupRows || []).filter(r => r.selected);
  if (!items.length) return showErrorBanner('Select at least one duplicate ad set to pause.');
  await withBusyAction('dup_adsets_pause', `Pausing ${items.length} Duplicate Ad Set(s)...`, 'Setting weaker Root/Lang duplicates to PAUSED.', 'btnPauseDupAdsets', async () => {
    try {
      const res = await api('/api/tools/similar-adsets/pause', {
        method: 'POST',
        body: JSON.stringify({ items: items.map(x => ({ uid: x.uid, account: x.account, state: x.state, campaignName: x.campaignName, adsetId: x.adsetId, adsetName: x.adsetName, reason: x.reason })) })
      });
      const resMap = new Map((res.results || []).map(x => [x.uid, x]));
      let okCnt = 0;
      (STATE.dupAdsetCleanupRows || []).forEach(r => {
        const hit = resMap.get(r.uid);
        if (hit) {
          if (hit.ok) {
            r.role = 'PAUSED_DONE';
            r.selected = false;
            r.resultMsg = '✅ PAUSED';
            okCnt++;
          } else {
            r.resultMsg = `❌ ${hit.message}`;
          }
        }
      });
      renderDupAdsetCleanupTable();
      showToast(`Paused ${okCnt}/${items.length} weaker duplicate ad set(s).`, okCnt ? 'success' : 'error');
    } catch (e) { showErrorBanner(e.message); }
  });
}

// ── CLEANUP SECTION 4: ADS TRIMMER (MAX ADS / AD SET + NON-SPENDING + WEAK 7D) ──
async function scanAdsTrimmerCleanup(dryRun = false) {
  const acctList = AcctMulti.list('trimAdsAccountFilter');
  const acct = acctList.includes('ALL') ? 'ALL' : acctList.join(' + ');
  const maxAds = Math.max(1, Math.min(50, parseInt(document.getElementById('trimAdsMaxPerSet')?.value || '6', 10) || 6));
  const noSpendDays = Math.max(1, Math.min(14, parseInt(document.getElementById('trimAdsNoSpendDays')?.value || '2', 10) || 2));
  const rawNsRs = parseFloat(document.getElementById('trimAdsNoSpendMaxRs')?.value);
  const noSpendMaxRs = (Number.isFinite(rawNsRs) && rawNsRs >= 0) ? rawNsRs : 5;
  const perfDays = Math.max(2, Math.min(30, parseInt(document.getElementById('trimAdsPerfDays')?.value || '7', 10) || 7));
  const rawMinAge = parseFloat(document.getElementById('trimAdsMinAgeDays')?.value);
  const minAgeDays = (Number.isFinite(rawMinAge) && rawMinAge >= 0) ? rawMinAge : 2;
  const refCpt = Math.max(50, parseFloat(document.getElementById('trimAdsRefCpt')?.value || '250') || 250);
  const dryEl = document.getElementById('trimAdsDryBanner');
  if (dryEl) dryEl.classList.add('hidden');

  await withBusyAction('trim_ads_scan', dryRun ? 'Dry Run: Scanning Over-Cap Ad Sets...' : 'Scanning Over-Cap Ad Sets...', `Checking active ad sets > ${maxAds} ads across ${acct}...`, dryRun ? 'btnDryTrimAds' : 'btnScanTrimAds', async () => {
    try {
      const res = await api('/api/tools/ads-trimmer/scan', {
        method: 'POST',
        body: JSON.stringify({ accounts: acctList, maxAds, noSpendDays, noSpendMaxRs, perfDays, minAgeDays, refCpt, dryRun })
      });
      STATE.trimAdsCleanupRows = (res.rows || []).map(r => ({ ...r, resultMsg: '' }));
      STATE.trimAdsCleanupSummary = res.summary || null;
      populateCampFilterFromRows('trimAdsCampFilter', STATE.trimAdsCleanupRows, { idKey: 'campaignId', nameKey: 'campaignName' });
      renderTrimAdsCleanupTable();
      if ((res.rateLimitedAccounts || []).length) showRateLimitPopup(res.rateLimitedAccounts, 'trim_ads_cleanup');
      const s = res.summary || {};
      if (dryRun && dryEl) {
        dryEl.innerHTML = `🧪 <strong>Dry Run Preview (saved to Tools Log — nothing changed on Meta):</strong> Scanned <strong>${s.totalAdsetsScanned || 0}</strong> active ad sets → <strong>${s.overCapAdsets || 0}</strong> over Max ${s.maxAds} ads → would pause <strong>${s.pauseCount || 0}</strong> ad(s), keep <strong>${s.keepCount || 0}</strong>, protect <strong>${s.protectedCount || 0}</strong> (&lt; ${s.minAgeDays}d old).`;
        dryEl.classList.remove('hidden');
      }
      showToast(`Found ${s.overCapAdsets || 0} ad set(s) above ${maxAds} ads (${s.pauseCount || 0} ad(s) suggested to pause).`, 'success');
    } catch (e) { showErrorBanner(e.message); }
  });
}

function getFilteredTrimAdsRows() {
  const roleFilter = document.getElementById('trimAdsRoleFilter')?.value || 'ALL';
  const q = document.getElementById('trimAdsSearch')?.value || '';
  return (STATE.trimAdsCleanupRows || []).filter(r => {
    if (roleFilter !== 'ALL' && r.role !== roleFilter) return false;
    if (window.CampMulti && r.campaignId && !CampMulti.has('trimAdsCampFilter', r.campaignId)) return false;
    if (q && !matchesMultiSearch(q, [r.account, r.state, r.campaignName, r.adsetName, r.adName, r.adId, r.adsetId])) return false;
    return true;
  });
}

function renderTrimAdsCleanupTable() {
  const body = document.getElementById('trimAdsTableBody');
  const pill = document.getElementById('trimAdsSummaryPill');
  if (!body) return;
  const all = STATE.trimAdsCleanupRows || [];
  const sum = STATE.trimAdsCleanupSummary;
  if (pill) {
    if (sum) {
      const selCnt = all.filter(r => r.selected).length;
      pill.textContent = `${sum.overCapAdsets || 0}/${sum.totalAdsetsScanned || 0} Over Cap (>${sum.maxAds}) · ${sum.pauseCount || 0} Pause · ${sum.keepCount || 0} Keep · ${sum.protectedCount || 0} Protected (${selCnt} ticked)`;
    } else {
      pill.textContent = 'Not scanned yet';
    }
  }
  const rows = getFilteredTrimAdsRows();
  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="8" class="p-8 text-center text-slate-400">${sum ? 'No ads in over-cap ad sets match these filters.' : 'Set your limits above and click <strong>Scan Over-Cap Ads</strong> (or <strong>Dry Run</strong>).'}</td></tr>`;
    return;
  }
  const nsDays = (sum && sum.noSpendDays) || 2;
  const pDays = (sum && sum.perfDays) || 7;
  body.innerHTML = rows.map(r => {
    const badgeCls = r.role === 'PAUSE'
      ? 'bg-rose-100 text-rose-800'
      : (r.role === 'PROTECTED'
        ? 'bg-amber-100 text-amber-800'
        : (r.role === 'PAUSED_DONE' ? 'bg-slate-200 text-slate-700' : 'bg-emerald-100 text-emerald-800'));
    const badgeTxt = r.role === 'PAUSE' ? 'PAUSE' : (r.role === 'PROTECTED' ? 'PROTECTED' : (r.role === 'PAUSED_DONE' ? 'PAUSED' : 'KEEP'));
    const disabled = r.role === 'PAUSED_DONE';
    return `
    <tr class="${r.role === 'PAUSE' ? 'bg-rose-50/25 hover:bg-rose-50/40' : 'hover:bg-slate-50/70'}">
      <td class="p-3"><input type="checkbox" ${r.selected ? 'checked' : ''} ${disabled ? 'disabled' : ''} onchange="toggleTrimAdsRow('${esc(r.uid)}', this.checked)" /></td>
      <td class="p-3">
        <div class="font-bold text-slate-900">${esc(r.account)}</div>
        <div class="text-[11px] text-indigo-700 font-semibold">${esc(r.state || 'Unmapped')}</div>
      </td>
      <td class="p-3 max-w-[240px]">
        <p class="font-semibold text-slate-900 truncate" title="${esc(r.adsetName)}">${esc(r.adsetName)}</p>
        <p class="text-[11px] text-slate-500 truncate" title="${esc(r.campaignName)}">${esc(r.campaignName)}</p>
        <span class="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800 text-[10px] font-bold">${r.activeInSet} active → Max ${r.maxAds}</span>
      </td>
      <td class="p-3 max-w-[220px]">
        <p class="font-semibold text-slate-900 truncate" title="${esc(r.adName)}">${esc(r.adName)}</p>
        <p class="text-[10px] font-mono text-slate-400">${esc(r.adId)} · <strong class="text-slate-600">${r.ageDays}d old</strong></p>
      </td>
      <td class="p-3 whitespace-nowrap text-slate-700">
        <div class="font-semibold">₹${r.noSpendSpend}</div>
        <div class="text-[10px] text-slate-400">last ${nsDays}d</div>
      </td>
      <td class="p-3 whitespace-nowrap">
        <div class="font-bold ${r.perfSales > 0 ? 'text-emerald-700' : 'text-slate-700'}">${r.perfSales}s · ${r.perfSales > 0 ? `₹${r.perfCpt}` : '₹0 CPT'}</div>
        <div class="text-[11px] text-slate-500">₹${r.perfSpend} / ${pDays}d</div>
      </td>
      <td class="p-3 max-w-[240px]">
        <span class="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold ${badgeCls}">${esc(badgeTxt)}</span>
        <p class="text-[11px] text-slate-600 mt-0.5">${esc(r.reason || '')}</p>
      </td>
      <td class="p-3 text-[11px] font-semibold">${esc(r.resultMsg || '')}</td>
    </tr>`;
  }).join('');
}

function toggleTrimAdsRow(uid, checked) {
  const r = (STATE.trimAdsCleanupRows || []).find(x => x.uid === uid);
  if (r) r.selected = !!checked;
  renderTrimAdsCleanupTable();
}

function toggleTrimAdsAllVisible(checked) {
  const vis = new Set(getFilteredTrimAdsRows().filter(r => r.role !== 'PAUSED_DONE').map(r => r.uid));
  (STATE.trimAdsCleanupRows || []).forEach(r => { if (vis.has(r.uid)) r.selected = !!checked; });
  renderTrimAdsCleanupTable();
}

function selectTrimAdsRows(mode) {
  (STATE.trimAdsCleanupRows || []).forEach(r => {
    if (r.role === 'PAUSED_DONE') r.selected = false;
    else if (mode === 'NONE') r.selected = false;
    else if (mode === 'PAUSE') r.selected = (r.role === 'PAUSE');
  });
  renderTrimAdsCleanupTable();
}

async function pauseSelectedTrimmedAds() {
  const items = (STATE.trimAdsCleanupRows || []).filter(r => r.selected);
  if (!items.length) return showErrorBanner('Select at least one ad to pause.');
  await withBusyAction('trim_ads_pause', `Pausing ${items.length} Ad(s)...`, 'Trimming ad sets down toward Max Active Ads.', 'btnPauseTrimAds', async () => {
    try {
      const res = await api('/api/tools/ads-trimmer/pause', {
        method: 'POST',
        body: JSON.stringify({ items: items.map(x => ({ uid: x.uid, account: x.account, state: x.state, campaignName: x.campaignName, adsetId: x.adsetId, adsetName: x.adsetName, adId: x.adId, adName: x.adName, reason: x.reason })) })
      });
      const resMap = new Map((res.results || []).map(x => [x.uid, x]));
      let okCnt = 0;
      (STATE.trimAdsCleanupRows || []).forEach(r => {
        const hit = resMap.get(r.uid);
        if (hit) {
          if (hit.ok) {
            r.role = 'PAUSED_DONE';
            r.selected = false;
            r.resultMsg = '✅ PAUSED';
            okCnt++;
          } else {
            r.resultMsg = `❌ ${hit.message}`;
          }
        }
      });
      renderTrimAdsCleanupTable();
      showToast(`Paused ${okCnt}/${items.length} trimmed ad(s).`, okCnt ? 'success' : 'error');
    } catch (e) { showErrorBanner(e.message); }
  });
}

// ── CLEANUP SECTION 5: AD SETS TRIMMER (MAX AD SETS / CAMPAIGN + TODAY PERFORMANCE) ──
async function scanAdSetsTrimmerCleanup(dryRun = false) {
  const acctList = AcctMulti.list('trimAdsetsAccountFilter');
  const acct = acctList.includes('ALL') ? 'ALL' : acctList.join(' + ');
  const campList = window.CampMulti ? CampMulti.list('trimAdsetsCampFilter') : ['ALL'];
  const maxAdsets = Math.max(1, Math.min(50, parseInt(document.getElementById('trimAdsetsMaxPerCamp')?.value || '6', 10) || 6));
  const perfDays = Math.max(1, Math.min(30, parseInt(document.getElementById('trimAdsetsPerfDays')?.value || '1', 10) || 1));
  const noSpendDays = Math.max(1, Math.min(14, parseInt(document.getElementById('trimAdsetsNoSpendDays')?.value || '1', 10) || 1));
  const rawNsRs = parseFloat(document.getElementById('trimAdsetsNoSpendMaxRs')?.value);
  const noSpendMaxRs = (Number.isFinite(rawNsRs) && rawNsRs >= 0) ? rawNsRs : 5;
  const rawMinAge = parseFloat(document.getElementById('trimAdsetsMinAgeDays')?.value);
  const minAgeDays = (Number.isFinite(rawMinAge) && rawMinAge >= 0) ? rawMinAge : 0;
  const refCpt = Math.max(50, parseFloat(document.getElementById('trimAdsetsRefCpt')?.value || '250') || 250);
  const pauseMode = document.getElementById('trimAdsetsPauseMode')?.value || 'excess_worst';
  const rawNewMax = parseFloat(document.getElementById('trimAdsetsNewMaxAgeDays')?.value);
  const newMaxAgeDays = (Number.isFinite(rawNewMax) && rawNewMax >= 0.25) ? rawNewMax : 1;
  const includeUnderCap = !!document.getElementById('trimAdsetsIncludeUnderCap')?.checked;
  const dryEl = document.getElementById('trimAdsetsDryBanner');
  if (dryEl) dryEl.classList.add('hidden');

  await withBusyAction('trim_adsets_scan', dryRun ? 'Dry Run: Scanning Campaigns & Ad Sets...' : 'Scanning Campaigns & Ad Sets...', `Checking ad sets (${perfDays === 1 ? 'Today' : `${perfDays}d`} perf, mode: ${pauseMode}) across ${acct}...`, dryRun ? 'btnDryTrimAdsets' : 'btnScanTrimAdsets', async () => {
    try {
      const res = await api('/api/tools/adsets-trimmer/scan', {
        method: 'POST',
        body: JSON.stringify({ accounts: acctList, campaigns: ['ALL'], maxAdsets, perfDays, noSpendDays, noSpendMaxRs, minAgeDays, refCpt, pauseMode, newMaxAgeDays, includeUnderCap, dryRun })
      });
      STATE.trimAdsetsCleanupRows = (res.rows || []).map(r => ({ ...r, resultMsg: '' }));
      STATE.trimAdsetsCleanupSummary = res.summary || null;
      STATE.trimAdsetsByAccount = res.byAccount || {};
      STATE.trimAdsetsAcctFocus = 'ALL';
      const campOptsSrc = (res.campaignsList || []).filter(c => c.overCap || includeUnderCap || (STATE.trimAdsetsCleanupRows || []).some(r => r.campaignId === c.campaignId));
      populateCampFilterFromRows('trimAdsetsCampFilter', campOptsSrc.length ? campOptsSrc : (res.campaignsList || []), { idKey: 'campaignId', nameKey: 'campaignName' });
      if (!campList.includes('ALL') && window.CampMulti) CampMulti.set('trimAdsetsCampFilter', campList, true);
      renderTrimAdsetsAccountStrip();
      renderTrimAdsetsCleanupTable();
      if ((res.rateLimitedAccounts || []).length) showRateLimitPopup(res.rateLimitedAccounts, 'trim_adsets_cleanup');
      const s = res.summary || {};
      if (dryRun && dryEl) {
        dryEl.innerHTML = `🧪 <strong>Dry Run Preview (saved to Tools Log — nothing changed on Meta):</strong> Scanned <strong>${s.totalCampaignsScanned || 0}</strong> active campaigns (${s.overCapCampaigns || 0} over Max ${s.maxAdsets}) → would pause <strong>${s.pauseCount || 0}</strong> ad set(s), keep <strong>${s.keepCount || 0}</strong> (New: ${s.newCount || 0}, Non-Perf: ${s.nonPerfCount || 0}).`;
        dryEl.classList.remove('hidden');
      }
      showToast(`Scanned ${s.totalCampaignsScanned || 0} campaign(s) (${s.pauseCount || 0} ad set(s) suggested to pause · ${s.newCount || 0} New · ${s.nonPerfCount || 0} Non-Perf).`, 'success');
    } catch (e) { showErrorBanner(e.message); }
  });
}

function setTrimAdsetsAccountFocus(acctName) {
  STATE.trimAdsetsAcctFocus = acctName || 'ALL';
  renderTrimAdsetsAccountStrip();
  renderTrimAdsetsCleanupTable();
}

function renderTrimAdsetsAccountStrip() {
  const strip = document.getElementById('trimAdsetsByAccountStrip');
  if (!strip) return;
  const byAcct = STATE.trimAdsetsByAccount || {};
  const entries = Object.entries(byAcct);
  if (!entries.length) {
    strip.classList.add('hidden');
    strip.innerHTML = '';
    return;
  }
  const focus = STATE.trimAdsetsAcctFocus || 'ALL';
  strip.classList.remove('hidden');
  strip.innerHTML = `<button type="button" onclick="setTrimAdsetsAccountFocus('ALL')" class="px-2.5 py-1 rounded-lg border font-bold ${focus === 'ALL' ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'}">All (${entries.length})</button>`
    + entries.map(([name, st]) => {
      const active = focus === name;
      const cls = active
        ? 'bg-[#1877F2] text-white border-[#1877F2]'
        : (st.overCapCampaigns > 0 ? 'bg-rose-50 text-rose-800 border-rose-200 hover:bg-rose-100' : 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100');
      return `<button type="button" onclick="setTrimAdsetsAccountFocus('${esc(name)}')" class="px-2.5 py-1 rounded-lg border font-semibold ${cls}">${esc(name)}: ${st.overCapCampaigns || 0} over (${st.pauseCount || 0}P / ${st.keepCount || 0}K)</button>`;
    }).join('');
}

function getFilteredTrimAdsetsRows() {
  const roleFilter = document.getElementById('trimAdsetsRoleFilter')?.value || 'ALL';
  const focusAcct = STATE.trimAdsetsAcctFocus || 'ALL';
  const q = document.getElementById('trimAdsetsSearch')?.value || '';
  return (STATE.trimAdsetsCleanupRows || []).filter(r => {
    if (focusAcct !== 'ALL' && r.account !== focusAcct) return false;
    if (roleFilter === 'NEW') { if (!r.isNew) return false; }
    else if (roleFilter === 'NON_PERF') { if (!r.isNonPerforming) return false; }
    else if (roleFilter === 'NEW_NON_PERF') { if (!r.isNew || !r.isNonPerforming) return false; }
    else if (roleFilter !== 'ALL' && r.role !== roleFilter) return false;
    if (window.CampMulti && r.campaignId && !CampMulti.has('trimAdsetsCampFilter', r.campaignId)) return false;
    if (q && !matchesMultiSearch(q, [r.account, r.state, r.campaignName, r.adsetName, r.adsetId, r.campaignId])) return false;
    return true;
  });
}

function renderTrimAdsetsCleanupTable() {
  const body = document.getElementById('trimAdsetsTableBody');
  const pill = document.getElementById('trimAdsetsSummaryPill');
  if (!body) return;
  const all = STATE.trimAdsetsCleanupRows || [];
  const sum = STATE.trimAdsetsCleanupSummary;
  if (pill) {
    if (sum) {
      const selCnt = all.filter(r => r.selected).length;
      pill.textContent = `${sum.overCapCampaigns || 0}/${sum.totalCampaignsScanned || 0} Over Cap (>${sum.maxAdsets}) · ${sum.pauseCount || 0} Pause · ${sum.keepCount || 0} Keep (${selCnt} ticked)`;
    } else {
      pill.textContent = 'Not scanned yet';
    }
  }
  const rows = getFilteredTrimAdsetsRows();
  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="8" class="p-8 text-center text-slate-400">${sum ? 'No ad sets in over-cap campaigns match these filters.' : 'Set your <strong>Max Ad Sets</strong> &amp; performance window above and click <strong>Scan Over-Cap Ad Sets</strong> (or <strong>Dry Run</strong>).'}</td></tr>`;
    return;
  }
  const nsDays = (sum && sum.noSpendDays) || 1;
  const pDays = (sum && sum.perfDays) || 1;
  const pTxt = pDays === 1 ? 'Today' : `${pDays}d`;
  body.innerHTML = rows.map(r => {
    const badgeCls = r.role === 'PAUSE'
      ? 'bg-rose-100 text-rose-800'
      : (r.role === 'PROTECTED'
        ? 'bg-amber-100 text-amber-800'
        : (r.role === 'PAUSED_DONE' ? 'bg-slate-200 text-slate-700' : 'bg-emerald-100 text-emerald-800'));
    const badgeTxt = r.role === 'PAUSE' ? 'PAUSE' : (r.role === 'PROTECTED' ? 'PROTECTED' : (r.role === 'PAUSED_DONE' ? 'PAUSED' : 'KEEP'));
    const disabled = r.role === 'PAUSED_DONE';
    return `
    <tr class="${r.role === 'PAUSE' ? 'bg-rose-50/25 hover:bg-rose-50/40' : 'hover:bg-slate-50/70'}">
      <td class="p-3"><input type="checkbox" ${r.selected ? 'checked' : ''} ${disabled ? 'disabled' : ''} onchange="toggleTrimAdsetsRow('${esc(r.uid)}', this.checked)" /></td>
      <td class="p-3">
        <div class="font-bold text-slate-900">${esc(r.account)}</div>
        <div class="text-[11px] text-indigo-700 font-semibold">${esc(r.state || 'Unmapped')}</div>
      </td>
      <td class="p-3 max-w-[240px]">
        <p class="font-semibold text-slate-900 truncate" title="${esc(r.campaignName)}">${esc(r.campaignName)}</p>
        <span class="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800 text-[10px] font-bold">${r.activeInCamp} active → Max ${r.maxAdsets}</span>
      </td>
      <td class="p-3 max-w-[240px]">
        <div class="flex items-center gap-1.5">
          <p class="font-semibold text-slate-900 truncate" title="${esc(r.adsetName)}">${esc(r.adsetName)}</p>
          ${r.isNew ? '<span class="px-1.5 py-0.2 rounded bg-emerald-100 text-emerald-800 text-[9px] font-bold shrink-0">NEW</span>' : ''}
        </div>
        <p class="text-[10px] font-mono text-slate-400">${esc(r.adsetId)} · ₹${r.dailyBudgetRs || 0}/day · <strong class="text-slate-600">${r.ageDays}d old</strong></p>
      </td>
      <td class="p-3 whitespace-nowrap text-slate-700">
        <div class="font-semibold">₹${r.noSpendSpend}</div>
        <div class="text-[10px] text-slate-400">${nsDays === 1 ? 'today' : `last ${nsDays}d`}</div>
      </td>
      <td class="p-3 whitespace-nowrap">
        <div class="font-bold ${r.perfSales > 0 ? 'text-emerald-700' : 'text-slate-700'}">${r.perfSales}s · ${r.perfSales > 0 ? `₹${r.perfCpt}` : '₹0 CPT'}</div>
        <div class="text-[11px] text-slate-500">₹${r.perfSpend} (${pTxt}) · ${r.clicks || 0}c</div>
      </td>
      <td class="p-3 max-w-[240px]">
        <span class="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold ${badgeCls}">${esc(badgeTxt)}</span>
        <p class="text-[11px] text-slate-600 mt-0.5">${esc(r.reason || '')}</p>
      </td>
      <td class="p-3 text-[11px] font-semibold">${esc(r.resultMsg || '')}</td>
    </tr>`;
  }).join('');
}

function toggleTrimAdsetsRow(uid, checked) {
  const r = (STATE.trimAdsetsCleanupRows || []).find(x => x.uid === uid);
  if (r) r.selected = !!checked;
  renderTrimAdsetsCleanupTable();
}

function toggleTrimAdsetsAllVisible(checked) {
  const vis = new Set(getFilteredTrimAdsetsRows().filter(r => r.role !== 'PAUSED_DONE').map(r => r.uid));
  (STATE.trimAdsetsCleanupRows || []).forEach(r => { if (vis.has(r.uid)) r.selected = !!checked; });
  renderTrimAdsetsCleanupTable();
}

function selectTrimAdsetsRows(mode) {
  const focusAcct = STATE.trimAdsetsAcctFocus || 'ALL';
  const rawNewMax = parseFloat(document.getElementById('trimAdsetsNewMaxAgeDays')?.value);
  const newMax = (Number.isFinite(rawNewMax) && rawNewMax >= 0.25) ? rawNewMax : 1;
  (STATE.trimAdsetsCleanupRows || []).forEach(r => {
    if (r.role === 'PAUSED_DONE') { r.selected = false; return; }
    if (mode === 'NONE') { r.selected = false; return; }
    if (focusAcct !== 'ALL' && r.account !== focusAcct) return;
    if (window.CampMulti && r.campaignId && !CampMulti.has('trimAdsetsCampFilter', r.campaignId)) return;
    const isNewRow = !!r.isNew || Number(r.ageDays || 0) <= newMax;
    if (mode === 'PAUSE') r.selected = (r.role === 'PAUSE');
    else if (mode === 'ALL_NEW') r.selected = isNewRow;
    else if (mode === 'NON_PERF') r.selected = !!r.isNonPerforming;
    else if (mode === 'NEW_NON_PERF') r.selected = isNewRow && !!r.isNonPerforming;
  });
  renderTrimAdsetsCleanupTable();
}

async function pauseSelectedTrimmedAdsets() {
  const items = (STATE.trimAdsetsCleanupRows || []).filter(r => r.selected);
  if (!items.length) return showErrorBanner('Select at least one ad set to pause.');
  await withBusyAction('trim_adsets_pause', `Pausing ${items.length} Ad Set(s)...`, 'Trimming campaigns down toward Max Active Ad Sets.', 'btnPauseTrimAdsets', async () => {
    try {
      const res = await api('/api/tools/adsets-trimmer/pause', {
        method: 'POST',
        body: JSON.stringify({ items: items.map(x => ({ uid: x.uid, account: x.account, state: x.state, campaignId: x.campaignId, campaignName: x.campaignName, adsetId: x.adsetId, adsetName: x.adsetName, reason: x.reason })) })
      });
      const resMap = new Map((res.results || []).map(x => [x.uid, x]));
      let okCnt = 0;
      (STATE.trimAdsetsCleanupRows || []).forEach(r => {
        const hit = resMap.get(r.uid);
        if (hit) {
          if (hit.ok) {
            r.role = 'PAUSED_DONE';
            r.selected = false;
            r.resultMsg = '✅ PAUSED';
            okCnt++;
          } else {
            r.resultMsg = `❌ ${hit.message}`;
          }
        }
      });
      renderTrimAdsetsCleanupTable();
      showToast(`Paused ${okCnt}/${items.length} trimmed ad set(s).`, okCnt ? 'success' : 'error');
    } catch (e) { showErrorBanner(e.message); }
  });
}

async function applyPanelSheetChanges() {
  const rows = (STATE.panelSheetPreviewRows || []).filter(r => r.ok && r.selected);
  if (!rows.length) return showErrorBanner('Generate the cross-check list and tick at least 1 valid actionable row first.');
  const wrap = document.getElementById('panelSheetPreviewWrap');
  await withBusyAction('panel_sheet_apply', `Executing ${rows.length} Sheet Row(s)...`, 'Applying status, budget, bid/ROAS & targeting changes to Meta...', 'btnApplyPanelSheet', async () => {
    try {
      const res = await api('/api/panel/sheet-apply', { method: 'POST', body: JSON.stringify({ rows }) });
      const results = res.results || [];
      if (wrap) {
        wrap.innerHTML = `<div class="p-3 bg-emerald-50 border-b border-emerald-200 font-bold text-emerald-900">Finished: ${res.okCount} succeeded · ${res.failCount} failed</div>` +
          `<div class="divide-y divide-slate-200 p-2">${results.map(x => `<div class="py-1.5 flex items-center justify-between gap-2 text-[11px]"><span><b>${esc(x.account)}</b> · ${esc(x.name || x.id)} <span class="text-slate-400 font-mono">(${esc(x.id)})</span></span><span class="font-bold ${x.ok ? 'text-emerald-700' : 'text-rose-700'}">${x.ok ? '✅' : '❌'} ${esc(x.message)}</span></div>`).join('')}</div>`;
      }
      showToast(`Sheet Apply: ${res.okCount} succeeded, ${res.failCount} failed.`, res.failCount ? 'warn' : 'success');
      refreshTeamStatusQuiet();
    } catch (e) { showErrorBanner(e.message); }
  });
}

async function loadPanelEditLogs(showFeedback = false) {
  try {
    const res = await api('/api/panel/logs');
    STATE.panelLogs = Array.isArray(res.logs) ? res.logs : [];
    const acctEl = document.getElementById('panelLogAccountFilter');
    if (acctEl) {
      const prev = acctEl.value || 'ALL';
      const extra = Array.from(new Set(STATE.panelLogs.map(l => l.account).filter(Boolean))).sort();
      const baseAccts = (STATE.accounts || []).map(a => a.name);
      const merged = Array.from(new Set([...baseAccts, ...extra]));
      acctEl.innerHTML = `<option value="ALL">All Accounts</option>` + merged.map(a => `<option value="${esc(a)}">${esc(a)}</option>`).join('');
      if (prev === 'ALL' || merged.includes(prev)) acctEl.value = prev;
    }
    renderPanelEditLogs();
    updatePanelChrome();
    if (showFeedback) showToast(`Loaded ${STATE.panelLogs.length} Panel edit log(s).`, 'info');
  } catch (e) {
    showErrorBanner(e.message);
  }
}

function renderPanelEditLogs() {
  const tbody = document.getElementById('panelLogsTableBody');
  if (!tbody) return;
  const acct = document.getElementById('panelLogAccountFilter')?.value || 'ALL';
  const statusF = document.getElementById('panelLogStatusFilter')?.value || 'ALL';
  const q = String(document.getElementById('panelLogSearch')?.value || '').trim().toLowerCase();

  const rows = (STATE.panelLogs || []).filter(l => {
    if (!AcctMulti.has('panelLogAccountFilter', l.account)) return false;
    if (statusF === 'OK' && !l.ok) return false;
    if (statusF === 'FAIL' && l.ok) return false;
    if (q && !matchesMultiSearch(q, [l.user, l.account, l.action, l.level, l.targetName, l.targetId, l.change, l.error])) return false;
    return true;
  });

  const fmtTime = iso => {
    try {
      return new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true
      }).format(new Date(iso));
    } catch { return String(iso || ''); }
  };

  tbody.innerHTML = rows.map(l => `
    <tr class="${l.ok ? 'hover:bg-slate-50' : 'bg-rose-50/40 hover:bg-rose-50/70'}">
      <td class="px-3 py-2 text-slate-500 whitespace-nowrap">${esc(fmtTime(l.at))}</td>
      <td class="px-3 py-2 font-semibold text-slate-700">${esc(l.user || 'Team')}</td>
      <td class="px-3 py-2 font-bold text-slate-900 whitespace-nowrap">${esc(l.account)}</td>
      <td class="px-3 py-2"><span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${l.ok ? 'bg-indigo-50 text-indigo-700' : 'bg-rose-100 text-rose-700'}">${esc(l.action)}</span></td>
      <td class="px-3 py-2 max-w-[260px]">
        <p class="font-semibold text-slate-900 truncate" title="${esc(l.targetName)}">${esc(l.targetName)}</p>
        <p class="text-[10px] text-slate-400 font-mono">${esc(l.targetId)}</p>
      </td>
      <td class="px-3 py-2 ${l.ok ? 'text-emerald-700 font-semibold' : 'text-rose-700 font-semibold'}">${l.ok ? '✅ ' : '❌ '}${esc(l.change || l.error)}</td>
    </tr>`).join('') || '<tr><td colspan="6" class="p-8 text-center text-slate-400">No Panel edit logs match current filters yet.</td></tr>';
}

async function clearPanelEditLogsUi() {
  if (!confirm('Clear all saved Panel Edit Logs?')) return;
  try {
    await api('/api/panel/logs', { method: 'DELETE' });
    STATE.panelLogs = [];
    renderPanelEditLogs();
    updatePanelChrome();
    showToast('Panel Edit Logs cleared.', 'info');
  } catch (e) { showErrorBanner(e.message); }
}

async function duplicatePanelRow(id) {
  const r = findPanelRowAny(id);
  if (!r) return;
  const rowLevel = r._panelLevel || STATE.panelMode;
  if (rowLevel === 'campaigns') {
    openPanelDuplicateCampaignModal(r);
    return;
  }
  const dupType = rowLevel === 'ads' ? 'ad' : 'adset';
  await withBusyAction(`panel_dup_${id}`, `Duplicating "${r.name}"...`, 'Creating paused copy with incremented Series name inside same campaign.', null, async () => {
    try {
      const res = await api('/api/panel/duplicate', {
        method: 'POST',
        body: JSON.stringify({
          type: dupType,
          account: r.account,
          id: r.id,
          name: r.name,
          statusOption: 'PAUSED'
        })
      });
      r.resultMsg = `✅ Copied -> ${res.newName}`;
      if (dupType === 'adset' && r.campaignId && STATE.panelCampAdsets && STATE.panelCampAdsets[String(r.campaignId)]) {
        await togglePanelCampExpand(String(r.campaignId), true);
      } else {
        renderPanelTable();
      }
      appendLog(`Duplicated ${r.name} -> ${res.newName} (PAUSED)`, 'success');
      showToast(`Duplicated -> "${res.newName}" (PAUSED)`, 'success');
    } catch (e) { showErrorBanner(e.message); }
  });
}

function openPanelDuplicateCheckedCampaigns() {
  if (STATE.panelMode !== 'campaigns') return showErrorBanner('Switch to the Campaigns tab to duplicate campaigns.');
  const selected = (STATE.panelRows || []).filter(r => r.selected);
  if (!selected.length) return showErrorBanner('Tick at least one campaign checkbox first.');
  openPanelDuplicateCampaignModalForList(selected);
}

function openPanelDuplicateCampaignModal(row) {
  if (!row) return;
  openPanelDuplicateCampaignModalForList([row]);
}

function openPanelDuplicateCampaignModalForList(rows) {
  const list = Array.isArray(rows) ? rows.filter(Boolean) : [];
  if (!list.length) return;
  STATE.panelDupCampaigns = list;
  STATE.panelDupRow = list[0];

  const srcAccts = new Set(list.map(r => String(r.account || '').toUpperCase()));
  document.getElementById('panelDupSub').textContent = list.length === 1
    ? `Source: ${list[0].account} · "${list[0].name}" (${list[0].budgetMode || 'ABO'}, ${list[0].adsetsCount || 0} ad sets). Check one or more target accounts:`
    : `${list.length} source campaign(s) selected across ${Array.from(srcAccts).join(', ')}. Check one or more target accounts:`;

  document.getElementById('panelDupSourceSummary').innerHTML = list.map(r => `
    <div class="flex items-center justify-between gap-2">
      <span class="font-semibold truncate"><span class="px-1.5 py-0.5 rounded bg-slate-200 text-slate-800 text-[10px] mr-1">${esc(r.account)}</span>${esc(r.name)}</span>
      <span class="shrink-0 text-slate-500">${esc(r.budgetMode || 'ABO')} · ${r.adsetsCount || 0} sets</span>
    </div>`).join('');

  const grid = document.getElementById('panelDupTargetGrid');
  grid.innerHTML = STATE.accounts.map(a => {
    const isDefaultChecked = list.length === 1 && a.name === list[0].account;
    const isSame = srcAccts.size === 1 && srcAccts.has(a.name);
    const badge = isSame ? 'Same Acct' : 'Cross';
    return `
      <label class="flex items-center gap-1.5 px-2 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 cursor-pointer">
        <input type="checkbox" value="${esc(a.name)}" ${isDefaultChecked ? 'checked' : ''} onchange="onPanelDupTargetChange()" class="panel-dup-acct-chk rounded border-slate-300" />
        <span class="font-bold text-slate-800">${esc(a.name)}</span>
        <span class="text-[9px] text-slate-400 ml-auto">${badge}</span>
      </label>`;
  }).join('');

  document.getElementById('panelDupStatus').value = 'PAUSED';
  document.getElementById('panelDupBudget').value = '';
  const bidEl = document.getElementById('panelDupBid');
  if (bidEl) bidEl.value = '';
  const roasEl = document.getElementById('panelDupRoas');
  if (roasEl) roasEl.value = '';
  const igSel = document.getElementById('panelDupIg');
  if (igSel) {
    const igOpts = (STATE.igPresets || []).map(ig => `<option value="${esc(ig.name)}">${esc(ig.name)}</option>`).join('');
    igSel.innerHTML = `<option value="">Keep Same IG</option><option value="Broad">Broad (No Interest)</option>${igOpts}`;
    igSel.value = '';
  }
  const dupIgCust = document.getElementById('panelDupIgCustom');
  if (dupIgCust) dupIgCust.value = '';
  renderPanelDupIgChips();
  const locSel = document.getElementById('panelDupLocation');
  if (locSel) {
    const seenLocs = new Set();
    const locNames = [...(STATE.states || []), 'Delhi Main', 'Delhi UP', 'Delhi HR'].filter(n => {
      const s = String(n || '').trim();
      if (!s || seenLocs.has(s.toLowerCase())) return false;
      seenLocs.add(s.toLowerCase());
      return true;
    });
    locSel.innerHTML = `<option value="">Keep Same Location</option>` + locNames.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
    locSel.value = '';
  }
  onPanelDupTargetChange();
  document.getElementById('modalPanelDuplicate').classList.remove('hidden');
}

function togglePanelDupAllAccounts(checked) {
  document.querySelectorAll('.panel-dup-acct-chk').forEach(el => { el.checked = !!checked; });
  onPanelDupTargetChange();
}

function getSelectedPanelDupAccounts() {
  return Array.from(document.querySelectorAll('.panel-dup-acct-chk:checked')).map(el => el.value);
}

function renderPanelDupIgChips() {
  const wrap = document.getElementById('panelDupIgChips');
  if (!wrap) return;
  const raw = String(document.getElementById('panelDupIgCustom')?.value || '').trim();
  const active = new Set((raw && !raw.includes(',')) ? raw.split('+').map(x => x.trim().toLowerCase().replace(/^ig\s*[-_]?\s*/i, '')) : []);
  const presets = (STATE.igPresets || []).filter(x => x && x.name && !/broad/i.test(x.name));
  wrap.innerHTML = presets.map(ig => {
    const k = String(ig.name).trim().toLowerCase().replace(/^ig\s*[-_]?\s*/i, '');
    const on = active.has(k) || active.has(String(ig.name).trim().toLowerCase());
    return `<button type="button" onclick="togglePanelDupIgChip('${esc(ig.name)}')" class="px-1.5 py-0.5 rounded border text-[10px] font-bold ${on ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-700 border-slate-200 hover:bg-indigo-50'}">${on ? '✓ ' : '+ '}${esc(ig.name)}</button>`;
  }).join('');
}

function togglePanelDupIgChip(igName) {
  const custEl = document.getElementById('panelDupIgCustom');
  if (!custEl) return;
  const cur = String(custEl.value || '').trim();
  const list = (cur && !cur.includes(',')) ? cur.split('+').map(x => x.trim()).filter(Boolean) : [];
  const norm = s => s.toLowerCase().replace(/^ig\s*[-_]?\s*/i, '').replace(/\s+/g, '');
  const idx = list.findIndex(x => norm(x) === norm(igName));
  if (idx >= 0) list.splice(idx, 1);
  else list.push(igName);
  custEl.value = list.join('+');
  const sel = document.getElementById('panelDupIg');
  if (sel) sel.value = list.length === 1 ? list[0] : '';
  renderPanelDupIgChips();
  onPanelDupTargetChange();
}

function onPanelDupIgSelectChange() {
  const sel = document.getElementById('panelDupIg');
  const custEl = document.getElementById('panelDupIgCustom');
  if (sel && custEl) custEl.value = sel.value || '';
  renderPanelDupIgChips();
  onPanelDupTargetChange();
}

function onPanelDupIgCustomInput() {
  const custEl = document.getElementById('panelDupIgCustom');
  const sel = document.getElementById('panelDupIg');
  if (sel && custEl) {
    const v = custEl.value.trim();
    sel.value = Array.from(sel.options).some(o => o.value === v) ? v : '';
  }
  renderPanelDupIgChips();
  onPanelDupTargetChange();
}

function onPanelDupTargetChange() {
  const list = STATE.panelDupCampaigns || (STATE.panelDupRow ? [STATE.panelDupRow] : []);
  const tgts = getSelectedPanelDupAccounts();
  const totalCopies = list.length * tgts.length;

  const allChk = document.getElementById('panelDupSelectAllChk');
  const boxes = Array.from(document.querySelectorAll('.panel-dup-acct-chk'));
  if (allChk) allChk.checked = boxes.length > 0 && boxes.every(b => b.checked);

  const countEl = document.getElementById('panelDupPairCount');
  if (countEl) {
    countEl.textContent = tgts.length
      ? `${list.length} campaign(s) × ${tgts.length} account(s) = ${totalCopies} duplicate(s)`
      : 'Select at least 1 target account.';
  }

  const nameLbl = document.getElementById('panelDupNameLabel');
  const nameEl = document.getElementById('panelDupNewName');
  const igOverrideVal = String(document.getElementById('panelDupIgCustom')?.value || document.getElementById('panelDupIg')?.value || '').trim();
  if (totalCopies === 1 && list.length === 1 && tgts.length === 1) {
    if (nameLbl) nameLbl.textContent = 'New Campaign Name';
    if (nameEl) {
      nameEl.placeholder = 'Enter campaign name';
      const baseCampName = igOverrideVal ? uiReplaceCampaignIgInName(list[0].name, igOverrideVal) : list[0].name;
      nameEl.value = tgts[0] === list[0].account ? `${baseCampName} (Copy)` : `${baseCampName} (${tgts[0]})`;
    }
  } else {
    if (nameLbl) nameLbl.textContent = 'Optional Name Suffix / Tag (applied to each copy)';
    if (nameEl) {
      nameEl.value = '';
      nameEl.placeholder = 'Leave blank to keep "{Original Name} ({TargetAccount})"';
    }
  }
}

async function confirmPanelDuplicateCampaign() {
  const list = STATE.panelDupCampaigns || (STATE.panelDupRow ? [STATE.panelDupRow] : []);
  if (!list.length) return;
  const targetAccounts = getSelectedPanelDupAccounts();
  if (!targetAccounts.length) return showErrorBanner('Select at least one Target Account.');

  const nameVal = document.getElementById('panelDupNewName').value.trim();
  const totalCopies = list.length * targetAccounts.length;
  const customName = totalCopies === 1 ? nameVal : '';
  const nameSuffix = totalCopies > 1 ? nameVal : '';
  const statusOption = document.getElementById('panelDupStatus').value || 'PAUSED';
  const budgetVal = parseFloat(document.getElementById('panelDupBudget').value || '');
  const budgetOverrideRs = (Number.isFinite(budgetVal) && budgetVal > 0) ? budgetVal : null;
  const bidVal = parseFloat(document.getElementById('panelDupBid')?.value || '');
  const bidOverrideRs = (Number.isFinite(bidVal) && bidVal > 0) ? bidVal : null;
  const roasVal = parseFloat(document.getElementById('panelDupRoas')?.value || '');
  const roasOverride = (Number.isFinite(roasVal) && roasVal > 0) ? roasVal : null;
  const igOverride = String(document.getElementById('panelDupIgCustom')?.value || document.getElementById('panelDupIg')?.value || '').trim();
  const locationOverride = String(document.getElementById('panelDupLocation')?.value || '').trim();

  closeModal('modalPanelDuplicate');
  await withBusyAction(
    `panel_dup_batch`,
    `Starting ${totalCopies} Campaign Duplicate(s)...`,
    `Duplicating ${list.length} campaign(s) into ${targetAccounts.join(', ')}.`,
    'btnConfirmPanelDup',
    async () => {
      try {
        const res = await api('/api/panel/duplicate-batch', {
          method: 'POST',
          body: JSON.stringify({
            campaigns: list.map(r => ({ id: r.id, account: r.account, name: r.name })),
            targetAccounts,
            customName,
            nameSuffix,
            budgetOverrideRs,
            bidOverrideRs,
            roasOverride,
            igOverride,
            locationOverride,
            statusOption
          })
        });
        STATE.activePanelDupJobId = res.jobId || null;
        showLiveBanner(15, `Duplicating ${list.length} campaign(s) across ${targetAccounts.length} account(s) (${totalCopies} total)...`);
        renderApplyBannerProgress('panelDupStatusBanner', `Starting ${totalCopies} duplicate(s) across ${targetAccounts.join(', ')}...`);
        showToast(`Started ${totalCopies} campaign duplicate(s) across ${targetAccounts.length} account(s).`, 'info');
      } catch (e) { showErrorBanner(e.message); }
    }
  );
}

// ══════════════════════════════════════════════════════════════════════════════
// MODE 3: ANALYZER & AD PUSHER
// ══════════════════════════════════════════════════════════════════════════════
function setAnalyzerTab(tab, moduleFilter = null) {
  STATE.analyzerTab = tab;
  document.getElementById('anaSubBtn-analyze').className = tab === 'analyze' ? 'px-3.5 py-1.5 rounded-lg bg-white text-emerald-700 shadow-sm' : 'px-3.5 py-1.5 rounded-lg text-slate-600';
  document.getElementById('anaSubBtn-pusher').className = tab === 'pusher' ? 'px-3.5 py-1.5 rounded-lg bg-white text-violet-700 shadow-sm' : 'px-3.5 py-1.5 rounded-lg text-slate-600';
  const nsBtn = document.getElementById('anaSubBtn-nospend');
  if (nsBtn) nsBtn.className = tab === 'nospend' ? 'px-3.5 py-1.5 rounded-lg bg-white text-indigo-700 shadow-sm' : 'px-3.5 py-1.5 rounded-lg text-slate-600';
  const logBtn = document.getElementById('anaSubBtn-logs');
  if (logBtn) {
    logBtn.className = tab === 'logs'
      ? 'px-3.5 py-1.5 rounded-lg bg-white text-slate-900 shadow-sm inline-flex items-center gap-1.5'
      : 'px-3.5 py-1.5 rounded-lg text-slate-600 inline-flex items-center gap-1.5';
  }
  document.getElementById('anaPanel-analyze').classList.toggle('hidden', tab !== 'analyze');
  document.getElementById('anaPanel-pusher').classList.toggle('hidden', tab !== 'pusher');
  const nsPanel = document.getElementById('anaPanel-nospend');
  if (nsPanel) nsPanel.classList.toggle('hidden', tab !== 'nospend');
  const logPanel = document.getElementById('anaPanel-logs');
  if (logPanel) logPanel.classList.toggle('hidden', tab !== 'logs');
  document.getElementById('anaControlsAnalyze').classList.toggle('hidden', tab !== 'analyze');
  document.getElementById('anaControlsPusher').classList.toggle('hidden', tab !== 'pusher');
  const nsCtrl = document.getElementById('anaControlsNoSpend');
  if (nsCtrl) nsCtrl.classList.toggle('hidden', tab !== 'nospend');
  document.getElementById('anaAccountFilter').classList.toggle('hidden', tab === 'logs');
  if (tab === 'logs') {
    if (moduleFilter) {
      STATE.anaLogFilterModule = moduleFilter;
      const modEl = document.getElementById('anaLogModuleFilter');
      if (modEl) modEl.value = moduleFilter;
    }
    loadRulesState();
    renderAnalyzerLogs();
  }
}

function renderAnalyzerParallelLanes(lanes, done = 0, total = 0, modeLabel = '3-Column Parallel Apply') {
  const wrap = document.getElementById('anaParallelLanes');
  if (!wrap || !lanes) return;
  wrap.className = 'grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs';
  wrap.innerHTML = [1, 2, 3].map(n => {
    const lane = lanes[n] || { status: 'idle', label: 'Standby', done: 0 };
    const st = String(lane.status || 'idle');
    const borderCls = st === 'working' ? 'border-blue-300 bg-blue-50/70'
      : st === 'throttled' ? 'border-amber-300 bg-amber-50/70'
        : st === 'done' ? 'border-emerald-300 bg-emerald-50/70'
          : 'border-slate-200 bg-white';
    const badgeCls = st === 'working' ? 'bg-blue-600 text-white'
      : st === 'throttled' ? 'bg-amber-600 text-white'
        : st === 'done' ? 'bg-emerald-600 text-white'
          : 'bg-slate-200 text-slate-700';
    const badgeTxt = st === 'working' ? 'Running'
      : st === 'throttled' ? 'Yielding'
        : st === 'done' ? 'Done'
          : 'Standby';
    return `
      <div class="rounded-xl border ${borderCls} p-3 shadow-sm space-y-1">
        <div class="flex items-center justify-between gap-2">
          <span class="font-bold text-slate-800">Column ${n} · ${esc(modeLabel.split(' ')[0])}</span>
          <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${badgeCls}">${badgeTxt}${lane.done ? ` (${lane.done})` : ''}</span>
        </div>
        <p class="text-[11px] text-slate-700 font-medium truncate" title="${esc(lane.label || '')}">${esc(lane.label || 'Standby')}</p>
        ${total > 0 ? `<p class="text-[10px] text-slate-400">Overall: ${done}/${total}</p>` : ''}
      </div>`;
  }).join('');
}

function hideAnalyzerParallelLanes() {
  const wrap = document.getElementById('anaParallelLanes');
  if (wrap) {
    wrap.classList.add('hidden');
    wrap.innerHTML = '';
  }
}

async function runAnalyzerScan(mergeExisting = false) {
  const acctList = AcctMulti.list('anaAccountFilter');
  const acct = acctList.includes('ALL') ? 'ALL' : acctList.join(' + ');
  renderAnalyzerParallelLanes({
    1: { status: 'working', label: `${acct}: Fetching Active Ad Sets...`, done: 0 },
    2: { status: 'working', label: `${acct}: Pulling Daily Insights...`, done: 0 },
    3: { status: 'working', label: `${acct}: Conversions & Drive Roots...`, done: 0 }
  }, 0, 0, 'Scan Parallel');
  await withBusyAction('ana_scan', 'Analyzing Active Ad Sets...', `Scanning ${acct === 'ALL' ? 'all available accounts' : acct} day-wise performance in parallel.`, 'btnAnaScan', async () => {
    try {
      const res = await api('/api/analyzer/scan', {
        method: 'POST',
        body: JSON.stringify({
          accounts: acctList,
          nDays: Number(document.getElementById('anaMinDays').value) || 5,
          targetCpt: Number(document.getElementById('anaTargetCpt').value) || 300
        })
      });
      const freshRows = (res.rows || []).map(r => ({
        ...r,
        action: 'Keep', // Safe default: decision belongs to user
        desiredBudgetRs: r.budgetRs || '',
        desiredBidRs: r.bidRs || '',
        newOffer: r.offer,
        newLang: r.lang,
        nAds: 4,
        resultMsg: ''
      }));
      if (mergeExisting && acct !== 'ALL') {
        STATE.analyzerRows = [...STATE.analyzerRows.filter(x => !acctList.includes(x.account)), ...freshRows];
      } else {
        STATE.analyzerRows = freshRows;
      }
      const rl = res.rateLimitedAccounts || [];
      if (rl.length) showRateLimitPopup(rl, 'analyzer');
      else if (!mergeExisting) hideRateLimitPopup();
      else {
        STATE.rateLimitAlertItems = STATE.rateLimitAlertItems.filter(x => !acctList.includes(x.account));
        if (!STATE.rateLimitAlertItems.length) hideRateLimitPopup();
        else renderRateLimitPopup();
      }
      populateAnalyzerStateOptions();
      renderAnalyzerFilterChips();
      renderAnalyzerTable();
      refreshTeamStatusQuiet();
    } catch (e) { showErrorBanner(e.message); } finally {
      hideAnalyzerParallelLanes();
    }
  });
}

function populateCampFilterFromRows(selectId, rows = [], { idKey = 'campaignId', nameKey = 'campaignName' } = {}) {
  if (!window.CampMulti) return;
  const byId = new Map();
  for (const r of (rows || [])) {
    const cid = String(r && r[idKey] ? r[idKey] : '').trim();
    if (!cid) continue;
    if (!byId.has(cid)) {
      const acct = r.account ? `[${r.account}] ` : '';
      const cname = String(r[nameKey] || r.name || cid).trim();
      byId.set(cid, { value: cid, label: `${acct}${cname}` });
    }
  }
  const entries = Array.from(byId.values()).sort((a, b) => a.label.localeCompare(b.label));
  CampMulti.setOptions(selectId, entries);
}

function populatePanelCampFilter() {
  const mode = STATE.panelMode;
  if (mode === 'campaigns') {
    populateCampFilterFromRows('panelCampFilter', STATE.panelRows || [], { idKey: 'id', nameKey: 'name' });
  } else {
    populateCampFilterFromRows('panelCampFilter', STATE.panelRows || [], { idKey: 'campaignId', nameKey: 'campaignName' });
  }
}

function populateAnalyzerStateOptions() {
  const sel = document.getElementById('anaStateFilter');
  if (!sel) return;
  const prev = sel.value || STATE.analyzerStateFilter || 'ALL';
  const counts = {};
  (STATE.analyzerRows || []).forEach(r => {
    const st = String(r.state || 'Unmapped').trim() || 'Unmapped';
    counts[st] = (counts[st] || 0) + 1;
  });
  const states = Object.keys(counts).sort((a, b) => {
    if (a === 'Unmapped') return 1;
    if (b === 'Unmapped') return -1;
    return a.localeCompare(b);
  });
  sel.innerHTML = `<option value="ALL">All States (${STATE.analyzerRows.length})</option>` +
    states.map(st => `<option value="${esc(st)}">${esc(st)} (${counts[st]})</option>`).join('');
  if (window.StateMulti) {
    StateMulti.refresh('anaStateFilter');
  } else if (prev !== 'ALL' && counts[prev]) {
    sel.value = prev;
    STATE.analyzerStateFilter = prev;
  } else {
    sel.value = 'ALL';
    STATE.analyzerStateFilter = 'ALL';
  }
  populateCampFilterFromRows('anaCampFilter', STATE.analyzerRows || [], { idKey: 'campaignId', nameKey: 'campaignName' });
}

function setAnalyzerStateFilter(val) {
  STATE.analyzerStateFilter = val || 'ALL';
  renderAnalyzerFilterChips();
  renderAnalyzerTable();
}

function setAnalyzerSearch(val) {
  STATE.analyzerSearch = String(val || '');
  const clr = document.getElementById('btnAnaSearchClear');
  if (clr) clr.classList.toggle('hidden', !STATE.analyzerSearch.trim());
  STATE.analyzerRenderLimit = 150;
  renderAnalyzerFilterChips();
  debounceUi('anaTable', renderAnalyzerTable, 180);
}

function clearAnalyzerSearch() {
  const el = document.getElementById('anaSearch');
  if (el) el.value = '';
  STATE.analyzerSearch = '';
  const clr = document.getElementById('btnAnaSearchClear');
  if (clr) clr.classList.add('hidden');
  STATE.analyzerRenderLimit = 150;
  renderAnalyzerFilterChips();
  renderAnalyzerTable();
}

function setAnalyzerExcludeSearch(val) {
  STATE.analyzerSearchExclude = String(val || '');
  const clr = document.getElementById('btnAnaSearchExcludeClear');
  if (clr) clr.classList.toggle('hidden', !STATE.analyzerSearchExclude.trim());
  STATE.analyzerRenderLimit = 150;
  renderAnalyzerFilterChips();
  debounceUi('anaTable', renderAnalyzerTable, 180);
}

function clearAnalyzerExcludeSearch() {
  const el = document.getElementById('anaSearchExclude');
  if (el) el.value = '';
  setAnalyzerExcludeSearch('');
}

async function loadAnalyzerCheckpoint() {
  try {
    const res = await api('/api/analyzer/checkpoint');
    STATE.analyzerCheckpoint = (res && res.checkpoint) || null;
    renderAnalyzerCheckpointBanner();
  } catch { }
}

function renderAnalyzerCheckpointBanner() {
  const el = document.getElementById('anaContinueRelaunchBanner');
  if (!el) return;
  const cp = STATE.analyzerCheckpoint;
  const total = cp && Array.isArray(cp.items) ? cp.items.length : 0;
  const doneSet = new Set((cp && Array.isArray(cp.completedUids)) ? cp.completedUids.map(String) : []);
  const remaining = cp && !cp.completed ? cp.items.filter(i => !doneSet.has(String(i.uid))).length : 0;
  if (!cp || cp.completed || remaining <= 0) {
    el.classList.add('hidden');
    el.innerHTML = '';
    return;
  }
  el.classList.remove('hidden');
  el.innerHTML = `
    <div>
      <strong class="text-amber-900">⏸ Interrupted Analyzer Relaunch Found:</strong>
      <span class="text-amber-800 ml-1">${doneSet.size}/${total} completed · <strong>${remaining}</strong> remaining${cp.activeAdset && cp.activeAdset.adsetName ? ` (interrupted inside "${esc(cp.activeAdset.adsetName)}" — will auto-clean &amp; restart)` : ''}</span>
    </div>
    <div class="flex items-center gap-2">
      <button type="button" onclick="resumeAnalyzerCheckpoint()" class="px-3 py-1 rounded-lg bg-amber-600 text-white font-bold hover:bg-amber-700 shadow-sm">Continue Relaunch (${remaining})</button>
      <button type="button" onclick="dismissAnalyzerCheckpoint()" class="px-2.5 py-1 rounded-lg bg-white border border-amber-300 text-amber-800 font-semibold hover:bg-amber-100">Dismiss</button>
    </div>`;
}

// ── Live account queue panel ──
const QUEUE_STATE_STYLE = {
  queued: { icon: '⏳', label: 'queued', cls: 'text-slate-500' },
  working: { icon: '▶', label: 'working', cls: 'text-blue-700 font-bold' },
  parked: { icon: '⏸', label: 'parked', cls: 'text-amber-700 font-semibold' },
  waiting: { icon: '⏳', label: 'waiting', cls: 'text-amber-700' },
  done: { icon: '✓', label: 'done', cls: 'text-emerald-700 font-semibold' },
  stopped: { icon: '■', label: 'stopped', cls: 'text-slate-500' },
  gaveup: { icon: '✗', label: 'gave up', cls: 'text-rose-700 font-semibold' }
};

function toggleQueuePanelSide(forceCollapsed) {
  STATE.queuePanelCollapsed = (typeof forceCollapsed === 'boolean') ? forceCollapsed : !STATE.queuePanelCollapsed;
  setUserLocal('queue_panel_collapsed', STATE.queuePanelCollapsed ? '1' : '0');
  saveUserPrefs({ queuePanelCollapsed: STATE.queuePanelCollapsed });
  renderQueuePanel();
}

function renderQueuePanel() {
  const el = document.getElementById('queuePanel');
  if (!el) return;
  const qs = Object.values(STATE.queues || {});
  if (!qs.length) { el.classList.add('hidden'); el.innerHTML = ''; clearInterval(STATE.queueTicker); STATE.queueTicker = null; return; }
  el.classList.remove('hidden');
  const now = Date.now();
  const totalAccts = qs.reduce((n, q) => n + (q.accounts ? q.accounts.length : 0), 0);
  const doneAcctsAll = qs.reduce((n, q) => n + (q.accounts ? q.accounts.filter(r => r.state === 'done').length : 0), 0);
  const workingCount = qs.reduce((n, q) => n + (q.accounts ? q.accounts.filter(r => r.state === 'working').length : 0), 0);

  if (STATE.queuePanelCollapsed) {
    el.innerHTML = `<button type="button" onclick="toggleQueuePanelSide(false)" title="Expand Live Queue Sidebar" class="pointer-events-auto flex items-center gap-1.5 rounded-l-xl border border-r-0 border-slate-700 bg-slate-900/95 text-white px-2.5 py-2.5 shadow-xl hover:bg-slate-800 transition text-[11px] font-bold">
      <span class="text-emerald-400">${workingCount ? '▶' : '◀'}</span>
      <span>Queue ${doneAcctsAll}/${totalAccts}</span>
    </button>`;
  } else {
    el.innerHTML = `<div class="pointer-events-auto w-72 sm:w-80 max-h-[75vh] flex flex-col rounded-l-2xl border border-r-0 border-slate-300 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 shadow-2xl backdrop-blur overflow-hidden">
      <div onclick="toggleQueuePanelSide(true)" title="Click to tuck onto the right side" class="cursor-pointer select-none px-3 py-2 bg-slate-900 text-white flex items-center justify-between gap-2 text-[11px] font-bold hover:bg-slate-800 transition">
        <span class="truncate">Live Queue (${qs.length}) · ${doneAcctsAll}/${totalAccts} accounts</span>
        <span class="shrink-0 px-1.5 py-0.5 rounded bg-slate-700 text-[10px]">Side ❯</span>
      </div>
      <div class="p-2.5 space-y-2 overflow-y-auto thin-scroll">
        ${qs.map(q => {
      const doneAccts = q.accounts.filter(r => r.state === 'done').length;
      return `<div class="rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/90 p-2 text-[11px]">
            <div class="flex items-center justify-between gap-2 mb-1.5">
              <div class="font-bold text-slate-800 dark:text-slate-100 truncate">${esc(q.task)}${q.holder ? ` <span class="font-normal text-slate-500">· ${esc(q.holder)}</span>` : ''}</div>
              <div class="text-slate-500 shrink-0">${q.finished ? 'finished' : `${doneAccts}/${q.accounts.length}`}</div>
            </div>
            ${q.accounts.map(r => {
        const st = QUEUE_STATE_STYLE[r.state] || QUEUE_STATE_STYLE.queued;
        const secs = r.retryAt ? Math.max(0, Math.round((r.retryAt - now) / 1000)) : 0;
        const extra = r.state === 'parked' && secs
          ? `API ${r.apiPct != null ? r.apiPct + '% ' : ''}→ ≤${q.resumeAtPct || 50}% (recheck ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')})`
          : r.state === 'waiting' ? esc(r.note || '') : (r.note ? esc(r.note) : '');
        const pct = r.total ? Math.round(100 * r.done / r.total) : 0;
        return `<div class="py-0.5">
                <div class="flex items-center justify-between gap-2">
                  <span class="${st.cls}">${st.icon} ${esc(r.name)} <span class="font-normal">${st.label}</span></span>
                  <span class="text-slate-500">${r.done}/${r.total}</span>
                </div>
                ${extra ? `<div class="text-[10px] text-slate-500 truncate pl-4" title="${extra}">${extra}</div>` : ''}
                <div class="h-1 rounded bg-slate-100 overflow-hidden ml-4"><div class="h-1 ${r.state === 'parked' ? 'bg-amber-400' : r.state === 'gaveup' ? 'bg-rose-400' : 'bg-emerald-500'}" style="width:${pct}%"></div></div>
              </div>`;
      }).join('')}
          </div>`;
    }).join('')}
      </div>
    </div>`;
  }
  // tick the "back in m:ss" countdown while something is parked
  const anyParked = qs.some(q => q.accounts.some(r => r.state === 'parked' && r.retryAt > now));
  if (anyParked && !STATE.queueTicker) STATE.queueTicker = setInterval(renderQueuePanel, 1000);
  if (!anyParked && STATE.queueTicker) { clearInterval(STATE.queueTicker); STATE.queueTicker = null; }
}

// ── Unfinished Top Ads / Top Ad Sets pushes (server restarted or job stopped) ──
async function loadTopAdsCheckpoints() {
  try {
    const res = await api('/api/top-ads/checkpoints');
    STATE.topAdsCheckpoints = (res && res.checkpoints) || [];
    renderTopAdsCheckpoints();
  } catch { }
}

function renderTopAdsCheckpoints() {
  const el = document.getElementById('topAdsResumeBanner');
  if (!el) return;
  const list = (STATE.topAdsCheckpoints || []).filter(cp => !cp.running);
  if (!list.length) { el.classList.add('hidden'); el.innerHTML = ''; return; }
  el.classList.remove('hidden');
  el.innerHTML = list.map(cp => {
    const left = cp.total - cp.done;
    const when = cp.updatedAt ? new Date(cp.updatedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
    return `<div class="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs">
      <div><strong class="text-amber-900">⏸ Unfinished ${esc(cp.label || 'Top Ads push')}</strong>
        <span class="text-amber-800 ml-1">${cp.done}/${cp.total} done · <strong>${left}</strong> left · by ${esc(cp.userName || '')}${when ? ` · last progress ${esc(when)}` : ''}</span></div>
      <div class="flex items-center gap-2">
        <button type="button" onclick="resumeTopAdsCheckpoint('${esc(cp.id)}')" class="px-3 py-1 rounded-lg bg-amber-600 text-white font-bold hover:bg-amber-700 shadow-sm">Continue (${left})</button>
        <button type="button" onclick="dismissTopAdsCheckpoint('${esc(cp.id)}')" class="px-2.5 py-1 rounded-lg bg-white border border-amber-300 text-amber-800 font-semibold hover:bg-amber-100">Dismiss</button>
      </div>
    </div>`;
  }).join('');
}

async function resumeTopAdsCheckpoint(id) {
  try {
    const res = await api('/api/top-ads/resume', { method: 'POST', body: JSON.stringify({ id }) });
    STATE.activeTopAdsJobId = res.jobId || null;
    STATE.topAdsCheckpoints = (STATE.topAdsCheckpoints || []).map(cp => cp.id === id ? { ...cp, running: true } : cp);
    renderTopAdsCheckpoints();
    showLiveBanner(15, `Continuing unfinished push (${res.remaining || ''} left)...`);
    renderApplyBannerProgress('topAdsStatusBanner', `Continuing unfinished push — ${res.remaining || ''} target(s) left...`);
  } catch (e) { showErrorBanner(e.message); }
}

async function dismissTopAdsCheckpoint(id) {
  await api('/api/top-ads/checkpoints/clear', { method: 'POST', body: JSON.stringify({ id }) }).catch(() => { });
  STATE.topAdsCheckpoints = (STATE.topAdsCheckpoints || []).filter(cp => cp.id !== id);
  renderTopAdsCheckpoints();
}

async function resumeAnalyzerCheckpoint() {
  await withBusyAction('ana_resume', 'Resuming Analyzer Relaunch...', 'Cleaning up interrupted Ad Set and continuing remaining items...', null, async () => {
    try {
      const res = await api('/api/analyzer/resume', { method: 'POST', body: '{}' });
      STATE.activeAnalyzerJobId = res.jobId || null;
      showLiveBanner(15, `Resuming ${res.remaining || ''} Analyzer Relaunch item(s)...`);
      renderApplyBannerProgress('anaApplyStatusBanner', `Continuing interrupted Relaunch (${res.remaining || ''} remaining)...`);
    } catch (e) { showErrorBanner(e.message); }
  });
}

async function dismissAnalyzerCheckpoint() {
  await api('/api/analyzer/checkpoint/clear', { method: 'POST', body: '{}' }).catch(() => { });
  STATE.analyzerCheckpoint = null;
  renderAnalyzerCheckpointBanner();
}

function getFilteredAnalyzerRows({ ignoreCategory = false } = {}) {
  const stateFilter = STATE.analyzerStateFilter || 'ALL';
  const q = String(STATE.analyzerSearch || '').trim().toLowerCase();
  const excQ = String(STATE.analyzerSearchExclude || '').trim().toLowerCase();
  const getHay = r => [r.account, r.state, r.adsetName, r.adsetId, r.campaignName, r.campaignId, r.offer, r.lang, r.product, r.reason, r.suggest, r.deliveryStatus, r.learningLimited ? 'Learning Limited' : ''];
  const rows = (STATE.analyzerRows || []).filter(r => {
    if (!ignoreCategory && STATE.analyzerFilter !== 'ALL') {
      if (STATE.analyzerFilter === 'LEARNING_LIMITED') {
        if (!r.learningLimited) return false;
      } else if (r.suggest !== STATE.analyzerFilter) {
        return false;
      }
    }
    if (window.StateMulti) {
      if (!StateMulti.has('anaStateFilter', r.state || 'Unmapped')) return false;
    } else if (stateFilter !== 'ALL' && (r.state || 'Unmapped') !== stateFilter) return false;
    if (window.CampMulti && r.campaignId && !CampMulti.has('anaCampFilter', r.campaignId)) return false;
    if (excQ && matchesMultiSearch(excQ, getHay(r))) return false;
    if (q) {
      if (!matchesMultiSearch(q, getHay(r))) return false;
    }
    return true;
  });
  if (q && getSearchTokens(q).length >= 2 && !STATE.analyzerSort) {
    rows.sort((a, b) => getSearchMatchOrderIndex(q, getHay(a)) - getSearchMatchOrderIndex(q, getHay(b)));
  } else if (STATE.analyzerSort) {
    const [metric, dir] = STATE.analyzerSort.split('_');
    const val = r => {
      if (metric === 'created') return parseMetaDateMs(r.createdTime) || (dir === 'asc' ? Number.MAX_SAFE_INTEGER : -1);
      if (metric === 'spend') return Number(r.totalSpend || 0);
      if (metric === 'sales') return Number(r.totalSales || 0);
      if (metric === 'shopify') return Number(r.shopifyUnits || 0);
      if (metric === 'cpt') return r.overallCpt > 0 ? Number(r.overallCpt) : (dir === 'asc' ? Number.MAX_SAFE_INTEGER : -1);
      return 0;
    };
    rows.sort((a, b) => (dir === 'asc' ? val(a) - val(b) : val(b) - val(a)));
  }
  return rows;
}

function toggleAnalyzerSort(metric) {
  const cur = STATE.analyzerSort || '';
  STATE.analyzerSort = cur === `${metric}_desc` ? `${metric}_asc` : (cur === `${metric}_asc` ? '' : `${metric}_desc`);
  ['created', 'spend', 'cpt', 'sales', 'shopify'].forEach(m => {
    const btn = document.getElementById(`anaSortBtn-${m}`);
    if (!btn) return;
    const label = m === 'created' ? 'Created' : (m === 'cpt' ? 'CPT' : (m === 'spend' ? 'Spend' : (m === 'shopify' ? 'Shop' : 'Sales')));
    const on = STATE.analyzerSort && STATE.analyzerSort.startsWith(`${m}_`);
    const descTxt = m === 'created' ? '↓ Newest' : '↓ High→Low';
    const ascTxt = m === 'created' ? '↑ Oldest' : '↑ Low→High';
    btn.textContent = on ? `${label} ${STATE.analyzerSort.endsWith('desc') ? descTxt : ascTxt}` : `${label} ⇅`;
    btn.className = on
      ? 'rounded-lg border border-indigo-400 bg-indigo-50 px-2 py-1 text-[11px] font-bold text-indigo-700 hover:bg-indigo-100 transition'
      : 'rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-indigo-50 transition';
  });
  renderAnalyzerTable();
}

function renderAnalyzerFilterChips() {
  const bar = document.getElementById('anaFilterBar');
  if (bar) bar.classList.remove('hidden');
  const baseRows = getFilteredAnalyzerRows({ ignoreCategory: true });
  const counts = {
    total: baseRows.length,
    relaunch: baseRows.filter(x => x.suggest === 'Relaunch').length,
    learningLimited: baseRows.filter(x => x.learningLimited).length,
    stopOrNewRoot: baseRows.filter(x => x.suggest === 'Stop or New Root').length,
    keep: baseRows.filter(x => x.suggest === 'Keep').length
  };
  const chips = [
    { key: 'ALL', label: `All (${counts.total})` },
    { key: 'Relaunch', label: `Relaunch (${counts.relaunch})` },
    { key: 'LEARNING_LIMITED', label: `⚠️ Learning Limited (${counts.learningLimited})`, tone: 'amber' },
    { key: 'Stop or New Root', label: `Stop / New Root (${counts.stopOrNewRoot})` },
    { key: 'Keep', label: `Keep (${counts.keep})` }
  ];
  document.getElementById('anaCategoryChips').innerHTML = chips.map(c => {
    const active = STATE.analyzerFilter === c.key;
    const cls = active
      ? (c.tone === 'amber' ? 'bg-amber-600 text-white' : 'bg-slate-900 text-white')
      : (c.tone === 'amber' && counts.learningLimited > 0 ? 'bg-amber-50 text-amber-800 border border-amber-300' : 'bg-slate-100 text-slate-700');
    return `<button onclick="STATE.analyzerFilter='${c.key}'; renderAnalyzerFilterChips(); renderAnalyzerTable()" class="px-2.5 py-1 rounded-lg font-semibold ${cls}">${c.label}</button>`;
  }).join('') + (counts.learningLimited > 0
    ? `<button onclick="setLearningLimitedRelaunch()" class="px-2.5 py-1 rounded-lg font-bold bg-indigo-600 text-white hover:bg-indigo-700 transition" title="Show all Learning Limited ad sets and set Action = Relaunch (Top 6)">↻ Relaunch Learning Limited (${counts.learningLimited})</button>`
    : '');
}

function setLearningLimitedRelaunch() {
  STATE.analyzerFilter = 'LEARNING_LIMITED';
  renderAnalyzerFilterChips();
  const rows = getFilteredAnalyzerRows();
  rows.forEach(r => { r.action = 'Relaunch'; });
  renderAnalyzerTable();
  showToast(`Filtered ${rows.length} Learning Limited ad set(s) and set Action → Relaunch (Top 6). Click Apply Actions to launch.`, 'info');
}

function setAnalyzerAllSuggested() {
  const rows = getFilteredAnalyzerRows();
  rows.forEach(r => {
    if (r.suggest === 'Relaunch') r.action = 'Relaunch';
    else if (r.suggest === 'Stop or New Root') r.action = 'Stop';
    else r.action = 'Keep';
  });
  renderAnalyzerTable();
}

function updateAnaBulkUi(rows) {
  const bar = document.getElementById('anaBulkBar');
  const badge = document.getElementById('anaSelCountBadge');
  const allChk = document.getElementById('anaSelectAllChk');
  const list = Array.isArray(rows) ? rows : getFilteredAnalyzerRows();
  if (bar) {
    bar.classList.toggle('hidden', !STATE.analyzerRows.length);
    bar.classList.toggle('flex', !!STATE.analyzerRows.length);
  }
  const selVisible = list.filter(r => STATE.analyzerSelectedUids.has(r.uid)).length;
  if (badge) badge.textContent = `${selVisible} selected (${list.length} visible)`;
  if (allChk) {
    allChk.checked = list.length > 0 && selVisible === list.length;
    allChk.indeterminate = selVisible > 0 && selVisible < list.length;
  }
}

function toggleAnaRowCheck(uid, checked) {
  if (checked) STATE.analyzerSelectedUids.add(uid);
  else STATE.analyzerSelectedUids.delete(uid);
  updateAnaBulkUi();
}

function toggleSelectAllAnalyzerRows(checked) {
  const rows = getFilteredAnalyzerRows();
  rows.forEach(r => {
    if (checked) STATE.analyzerSelectedUids.add(r.uid);
    else STATE.analyzerSelectedUids.delete(r.uid);
  });
  renderAnalyzerTable();
}

function bulkSetAnalyzerAction(action) {
  const rows = getFilteredAnalyzerRows();
  const checkedRows = rows.filter(r => STATE.analyzerSelectedUids.has(r.uid));
  const targets = checkedRows.length ? checkedRows : rows;
  if (!targets.length) return showToast('No visible rows to update.', 'warn');
  targets.forEach(r => {
    r.action = action;
    if (action === 'New Root') {
      const offers = getOffersForProd(r.product);
      if (!r.newOffer || (offers.length && !offers.includes(r.newOffer))) r.newOffer = offers[0] || '';
      if (r.newOffer) ensureLanguagesForOffer(r.product, r.newOffer);
    }
  });
  renderAnalyzerTable();
  const scopeLabel = checkedRows.length ? `${targets.length} selected row(s)` : `all ${targets.length} visible row(s)`;
  showToast(`Set ${scopeLabel} → "${action}". Click Apply Actions to run.`, 'success');
}

function setAnalyzerAllKeep() {
  getFilteredAnalyzerRows().forEach(r => { r.action = 'Keep'; });
  STATE.analyzerSelectedUids.clear();
  renderAnalyzerTable();
}

function renderAnalyzerTable() {
  const body = document.getElementById('anaTableBody');
  const rows = getFilteredAnalyzerRows();
  const countEl = document.getElementById('anaMatchCount');
  if (countEl) {
    countEl.textContent = STATE.analyzerRows.length
      ? `Showing ${rows.length} of ${STATE.analyzerRows.length}`
      : '';
  }
  updateAnaBulkUi(rows);
  if (!rows.length) {
    body.innerHTML = '<tr><td colspan="12" class="p-8 text-center text-slate-400">No ad sets match current filter/search.</td></tr>';
    return;
  }
  const anaLimit = Math.max(50, Number(STATE.analyzerRenderLimit) || 150);
  const visAna = rows.slice(0, anaLimit);
  body.innerHTML = visAna.map(r => {
    const isRowChecked = STATE.analyzerSelectedUids.has(r.uid);
    const badgeCls = r.suggest === 'Relaunch' ? 'bg-blue-100 text-blue-800'
      : r.suggest === 'Stop or New Root' ? 'bg-rose-100 text-rose-800'
        : 'bg-emerald-100 text-emerald-800';
    let offers = getOffersForProd(r.product).slice();
    if (r.newOffer && !offers.includes(r.newOffer)) offers.unshift(r.newOffer);
    const chosenOffer = r.newOffer || offers[0] || '';
    const anaLangKey = langsCacheKey(r.product, chosenOffer);
    const anaLangs = STATE.langsByOfferCache[anaLangKey];
    let anaLangOpts = '';
    if (!chosenOffer) {
      anaLangOpts = '<option value="">No Roots</option>';
    } else if (anaLangs === undefined) {
      if (r.action === 'New Root') ensureLanguagesForOffer(r.product, chosenOffer);
      anaLangOpts = r.newLang
        ? `<option value="${esc(r.newLang)}" selected>${esc(r.newLang)}</option>`
        : '<option value="">Loading...</option>';
    } else if (!anaLangs.length) {
      anaLangOpts = '<option value="">No language folders</option>';
    } else {
      anaLangOpts = anaLangs.map(l => `<option value="${esc(l)}" ${l === r.newLang ? 'selected' : ''}>${esc(l)}</option>`).join('');
    }
    return `
      <tr class="hover:bg-slate-50/70 align-top ${isRowChecked ? 'bg-indigo-50/40' : ''}">
        <td class="p-3"><input type="checkbox" ${isRowChecked ? 'checked' : ''} onchange="toggleAnaRowCheck('${esc(r.uid)}', this.checked)" class="rounded border-slate-300" /></td>
        <td class="p-3">
          <div class="font-bold text-slate-900">${esc(r.account)}</div>
          <span class="inline-block mt-1 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[10px] font-bold">${esc(r.state || 'Unmapped')}</span>
        </td>
        <td class="p-3 max-w-[220px]">
          <p class="font-semibold text-slate-900">${esc(r.adsetName)}</p>
          <p class="text-[11px] text-slate-500 truncate">${esc(r.campaignName)}</p>
        </td>
        <td class="p-3 whitespace-nowrap text-[11px]" data-sort="${parseMetaDateMs(r.createdTime)}">${formatPanelCreatedDateHtml(r.createdTime)}</td>
        <td class="p-3">${r.ageDays}d</td>
        <td class="p-3 whitespace-nowrap font-medium">₹${r.totalSpend} · ${r.totalSales}s · ${r.overallCpt ? '₹' + r.overallCpt : '—'}</td>
        <td class="p-3 whitespace-nowrap text-[11px]">${r.shopifyUnits == null
          ? '<span class="text-slate-300">—</span>'
          : `<div class="font-bold ${r.shopifyUnits > 0 ? 'text-teal-700' : 'text-slate-400'}">${r.shopifyUnits}u (${r.shopifyOrders || 0} ord)</div>
             <div class="text-[10px] ${r.shopifyCpt ? 'text-slate-600' : 'text-slate-400'}">${r.shopifyCpt ? `CPT ₹${r.shopifyCpt} · ` : ''}Rev ₹${Number(r.shopifyRevenue || 0).toLocaleString()}${r.shopifyRoas ? ` · ${r.shopifyRoas}x` : ''}</div>`}</td>
        <td class="p-3 max-w-[240px] text-[11px] text-slate-600">
          <div>${esc(r.daywise)}</div>
          ${r.shopifyDaywise ? `<div class="mt-0.5 text-[10px] font-semibold text-teal-700">Shopify: ${esc(r.shopifyDaywise)}</div>` : ''}
        </td>
        <td class="p-3">
          <div class="flex flex-wrap items-center gap-1">
            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${badgeCls}">${esc(r.suggest)}</span>
            ${r.learningLimited ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300" title="Meta Delivery: Learning Limited (${r.learningConversions || 0} conversions)">⚠️ Learning Limited</span>` : ''}
          </div>
          <p class="text-[11px] text-slate-500 mt-1">${esc(r.reason)}</p>
        </td>
        <td class="p-3">
          <select onchange="updateAnaRow('${esc(r.uid)}', 'action', this.value)" class="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs font-semibold">
            <option value="Keep" ${r.action === 'Keep' ? 'selected' : ''}>Keep</option>
            <option value="Relaunch" ${r.action === 'Relaunch' ? 'selected' : ''}>Relaunch (Top 6)</option>
            <option value="New Root" ${r.action === 'New Root' ? 'selected' : ''}>New Root</option>
            <option value="Stop" ${r.action === 'Stop' ? 'selected' : ''}>Stop (Pause)</option>
          </select>
        </td>
        <td class="p-3 space-y-1">
          <div class="flex gap-1">
            <label class="flex flex-col text-[10px] text-slate-500 font-semibold">Budget ₹<input type="number" min="0" step="50" value="${esc(r.desiredBudgetRs)}" onchange="updateAnaRow('${esc(r.uid)}', 'desiredBudgetRs', this.value)" placeholder="${r.isCbo ? 'CBO' : 'Budget'}" title="${r.isCbo ? 'CBO campaign — budget is set on the campaign' : 'Daily budget for the new ad set'}" class="w-20 rounded-lg border border-slate-300 px-2 py-1 text-xs text-slate-800 font-normal" /></label>
            <label class="flex flex-col text-[10px] text-slate-500 font-semibold">Bid ₹<input type="number" min="0" step="5" value="${esc(r.desiredBidRs)}" onchange="updateAnaRow('${esc(r.uid)}', 'desiredBidRs', this.value)" placeholder="${r.bidRs ? r.bidRs : 'No cap'}" title="Bid for the new ad set${r.bidStrategy ? ' (' + esc(String(r.bidStrategy).replace(/_/g, ' ').toLowerCase()) + ')' : ''} — leave as is to copy the current bid" class="w-16 rounded-lg border border-slate-300 px-2 py-1 text-xs text-slate-800 font-normal" /></label>
          </div>
          ${r.action === 'New Root' ? `
            <div class="flex gap-1">
              <select onchange="updateAnaRow('${esc(r.uid)}', 'newOffer', this.value)" class="rounded-lg border border-slate-300 bg-white px-1.5 py-0.5 text-[11px]">
                ${offers.length ? offers.map(o => `<option value="${esc(o)}" ${o === chosenOffer ? 'selected' : ''}>${esc(o)}</option>`).join('') : '<option value="">No Roots</option>'}
              </select>
              <select onchange="updateAnaRow('${esc(r.uid)}', 'newLang', this.value)" class="rounded-lg border border-slate-300 bg-white px-1.5 py-0.5 text-[11px]">
                ${anaLangOpts}
              </select>
            </div>` : ''}
        </td>
        <td class="p-3 text-[11px] font-semibold">${esc(r.resultMsg || '')}</td>
      </tr>`;
  }).join('') + renderWindowMoreRow(visAna.length, rows.length, 12, 'showMoreAnalyzerRows', '() => showMoreAnalyzerRows(0, true)', 'ad sets');
}

function updateAnaRow(uid, field, val) {
  const row = STATE.analyzerRows.find(r => r.uid === uid);
  if (!row) return;
  row[field] = val;
  if (field === 'action') {
    if (val === 'New Root') {
      const offers = getOffersForProd(row.product);
      if (!row.newOffer || (offers.length && !offers.includes(row.newOffer))) {
        row.newOffer = offers[0] || '';
      }
      if (row.newOffer) ensureLanguagesForOffer(row.product, row.newOffer);
    }
    renderAnalyzerTable();
  } else if (field === 'newOffer') {
    const cached = STATE.langsByOfferCache[langsCacheKey(row.product, val)];
    if (Array.isArray(cached)) {
      const match = cached.find(l => l.toLowerCase() === String(row.newLang || '').trim().toLowerCase());
      row.newLang = match || (cached[0] || '');
    } else {
      row.newLang = '';
      if (val) ensureLanguagesForOffer(row.product, val);
    }
    renderAnalyzerTable();
  }
}

async function applyAnalyzerSelected() {
  const items = STATE.analyzerRows.filter(r => r.action && r.action !== 'Keep');
  if (!items.length) return showErrorBanner('Choose at least one Relaunch, New Root, or Stop action first.');
  for (const r of items) {
    if (r.action === 'New Root') {
      if (!r.newOffer) return showErrorBanner(`${r.adsetName}: Select a valid Drive Root folder for New Root.`);
      const langs = await ensureLanguagesForOffer(r.product, r.newOffer);
      if (!langs.length) return showErrorBanner(`${r.adsetName}: Root "${r.newOffer}" has no language subfolders in ${r.product} Drive.`);
      if (!r.newLang || !langs.some(l => l.toLowerCase() === String(r.newLang).trim().toLowerCase())) {
        return showErrorBanner(`${r.adsetName}: Language "${r.newLang || '(none)'}" does not exist inside "${r.newOffer}".`);
      }
    }
  }
  await withBusyAction('ana_apply', `Applying ${items.length} Analyzer Action(s)...`, 'Running up to 3 parallel worker columns simultaneously.', 'btnAnaApply', async () => {
    try {
      const res = await api('/api/analyzer/apply', { method: 'POST', body: JSON.stringify({ items }) });
      STATE.activeAnalyzerJobId = (res && res.jobId) || null;
      appendLog(`Started 3-column parallel apply for ${items.length} Analyzer action(s)...`, 'info');
      showLiveBanner(15, `Applying ${items.length} Analyzer action(s) across 3 columns...`);
      renderAnalyzerParallelLanes({
        1: { status: items[0] ? 'working' : 'idle', label: items[0] ? `${items[0].account} · ${items[0].action}: ${items[0].adsetName}` : 'Standby', done: 0 },
        2: { status: items[1] ? 'working' : 'idle', label: items[1] ? `${items[1].account} · ${items[1].action}: ${items[1].adsetName}` : 'Standby', done: 0 },
        3: { status: items[2] ? 'working' : 'idle', label: items[2] ? `${items[2].account} · ${items[2].action}: ${items[2].adsetName}` : 'Standby', done: 0 }
      }, 0, items.length, 'Apply Parallel');
      renderApplyBannerProgress('anaApplyStatusBanner', `Applying ${items.length} Analyzer action(s) across 3 parallel columns — please wait...`);
    } catch (e) { showErrorBanner(e.message); hideAnalyzerParallelLanes(); }
  });
}

async function runPusherScan(mergeExisting = false) {
  const acctList = AcctMulti.list('anaAccountFilter');
  const acct = acctList.includes('ALL') ? 'ALL' : acctList.join(' + ');
  await withBusyAction('pusher_scan', 'Scanning Ad Sets for Ad Pusher...', `Checking live ad counts & unused Drive creatives on ${acct === 'ALL' ? 'all available accounts' : acct}.`, 'btnPusherScan', async () => {
    try {
      const res = await api('/api/pusher/scan', {
        method: 'POST',
        body: JSON.stringify({
          accounts: acctList,
          targetLiveAds: Number(document.getElementById('pusherTargetAds').value) || 6
        })
      });
      const freshRows = (res.rows || []).map(r => ({ ...r, selected: r.canPush, resultMsg: '' }));
      if (mergeExisting && acct !== 'ALL') {
        STATE.pusherRows = [...STATE.pusherRows.filter(x => !acctList.includes(x.account)), ...freshRows];
      } else {
        STATE.pusherRows = freshRows;
      }
      const rl = res.rateLimitedAccounts || [];
      if (rl.length) showRateLimitPopup(rl, 'pusher');
      else if (!mergeExisting) hideRateLimitPopup();
      else {
        STATE.rateLimitAlertItems = STATE.rateLimitAlertItems.filter(x => !acctList.includes(x.account));
        if (!STATE.rateLimitAlertItems.length) hideRateLimitPopup();
        else renderRateLimitPopup();
      }
      renderPusherTable();
      refreshTeamStatusQuiet();
    } catch (e) { showErrorBanner(e.message); }
  });
}

function getFilteredPusherRows() {
  const q = String(document.getElementById('pusherSearch')?.value || '').trim();
  const exc = String(document.getElementById('pusherExclude')?.value || '').trim();
  return (STATE.pusherRows || []).filter(r => {
    const hay = [r.account, r.state, r.adsetName, r.adsetId, r.campaignName, r.product, formatProdLabel(r.product), r.offer, r.lang, r.reason];
    if (exc && matchesMultiSearch(exc, hay)) return false;
    if (q && !matchesMultiSearch(q, hay)) return false;
    return true;
  });
}

function togglePusherSelectAll(checked) {
  getFilteredPusherRows().forEach(r => { if (r.canPush) r.selected = checked; });
  renderPusherTable();
}

function renderPusherTable() {
  if (typeof renderAllDriveOrderPills === 'function') renderAllDriveOrderPills();
  const body = document.getElementById('pusherTableBody');
  const pill = document.getElementById('pusherSummaryPill');
  const chkAll = document.getElementById('pusherSelectAll');
  if (!STATE.pusherRows.length) {
    if (pill) pill.textContent = '0 short ad sets';
    if (chkAll) chkAll.checked = false;
    body.innerHTML = '<tr><td colspan="7" class="p-8 text-center text-slate-400">All active ad sets already have enough live ads!</td></tr>';
    return;
  }
  const rows = getFilteredPusherRows();
  const readyVisible = rows.filter(r => r.canPush);
  const selectedReady = readyVisible.filter(r => r.selected);
  const hiddenCnt = STATE.pusherRows.length - rows.length;
  if (pill) {
    pill.textContent = `${rows.length} shown (${readyVisible.length} ready, ${selectedReady.length} selected)${hiddenCnt ? ` · ${hiddenCnt} excluded/hidden` : ''}`;
  }
  if (chkAll) {
    chkAll.checked = readyVisible.length > 0 && selectedReady.length === readyVisible.length;
  }
  if (!rows.length) {
    body.innerHTML = '<tr><td colspan="7" class="p-8 text-center text-slate-400">No ad sets match the current Include / Exclude filter.</td></tr>';
    return;
  }
  body.innerHTML = rows.map(r => {
    const acctObj = STATE.accountMap[r.account] || {};
    const dir = (r.driveOrder || acctObj.driveOrder || 'asc') === 'desc' ? 'desc' : 'asc';
    const dirBadge = dir === 'desc'
      ? '<span class="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 text-[10px] font-bold">↓ N→1</span>'
      : '<span class="px-1.5 py-0.5 rounded bg-blue-100 text-blue-800 text-[10px] font-bold">↑ 1→N</span>';
    const memBadge = Number(r.memCount || 0) > 0
      ? `<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-semibold" title="Previously pushed numbers remembered in Drive Memory">Mem:${r.memCount}</span>`
      : '';
    const wrapBadge = r.wrapped
      ? '<span class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold" title="Cycle completed — wrapped back around">↻ Wrap</span>'
      : '';
    const prodLabel = formatProdLabel(r.product);
    return `
    <tr class="hover:bg-slate-50/70">
      <td class="p-3"><input type="checkbox" ${r.selected ? 'checked' : ''} ${!r.canPush ? 'disabled' : ''} onchange="updatePusherSelect('${esc(r.uid)}', this.checked)" /></td>
      <td class="p-3">
        <div class="font-bold">${esc(r.account)}</div>
        <div class="flex flex-wrap gap-1 mt-0.5">${dirBadge}${memBadge}${wrapBadge}</div>
      </td>
      <td class="p-3 max-w-[240px]">
        <p class="font-semibold text-slate-900 truncate">${esc(r.adsetName)}</p>
        <p class="text-[11px] text-slate-500 truncate">${esc(r.campaignName)}</p>
      </td>
      <td class="p-3 font-semibold">${r.liveCount} / ${r.targetCount} <span class="text-violet-700">(+${r.needed})</span></td>
      <td class="p-3">${r.product ? `<span class="px-2 py-0.5 rounded-md ${prodLabel === 'AT+MT' ? 'bg-amber-100 text-amber-900' : 'bg-slate-100'} font-semibold">${esc(`${prodLabel} / ${r.offer} / ${r.lang}`)}</span>` : '—'}</td>
      <td class="p-3 text-[11px] text-slate-600">${r.plannedFiles.length ? esc(r.plannedFiles.map(f => f.adName).join(', ')) : esc(r.reason)}</td>
      <td class="p-3 text-[11px] font-semibold">${esc(r.resultMsg || r.reason)}</td>
    </tr>`;
  }).join('');
}

function updatePusherSelect(uid, checked) {
  const r = STATE.pusherRows.find(x => x.uid === uid);
  if (r) r.selected = checked;
  const rows = getFilteredPusherRows();
  const readyVisible = rows.filter(x => x.canPush);
  const selectedReady = readyVisible.filter(x => x.selected);
  const hiddenCnt = STATE.pusherRows.length - rows.length;
  const pill = document.getElementById('pusherSummaryPill');
  if (pill) pill.textContent = `${rows.length} shown (${readyVisible.length} ready, ${selectedReady.length} selected)${hiddenCnt ? ` · ${hiddenCnt} excluded/hidden` : ''}`;
  const chkAll = document.getElementById('pusherSelectAll');
  if (chkAll) chkAll.checked = readyVisible.length > 0 && selectedReady.length === readyVisible.length;
}

async function applyPusherSelected() {
  const items = getFilteredPusherRows().filter(r => r.selected && r.canPush);
  if (!items.length) return showErrorBanner('Select at least one ready ad set to top up.');
  const modeLabel = 'Account Config (ON / OFF)';
  await withBusyAction('pusher_apply', `Starting Ad Pusher (${items.length} Ad Sets)...`, `Uploading unused Drive creatives (${modeLabel}).`, 'btnPusherApply', async () => {
    try {
      const res = await api('/api/pusher/apply', { method: 'POST', body: JSON.stringify({ items, partnershipMode: 'config' }) });
      STATE.activePusherJobId = (res && res.jobId) || null;
      appendLog(`Started Ad Pusher top-up for ${items.length} ad set(s) [${modeLabel}]...`, 'info');
      showLiveBanner(15, `Pushing top-up ads to ${items.length} ad set(s)...`);
      renderApplyBannerProgress('pusherApplyStatusBanner', `Pushing top-up creatives to ${items.length} ad set(s) (${modeLabel}) — please wait...`);
    } catch (e) { showErrorBanner(e.message); }
  });
}

// ── NON-SPENDING ADS (2-3 DAYS -> PAUSE & TOP-ADS REPLACE) ──
async function runNoSpendScan() {
  const acctList = AcctMulti.list('anaAccountFilter');
  const days = Math.max(1, Math.min(14, parseInt(document.getElementById('noSpendDays')?.value || '2', 10) || 2));
  const maxSpend = Math.max(0, parseFloat(document.getElementById('noSpendMaxRs')?.value || '5') || 0);
  await withBusyAction('nospend_scan', `Scanning Non-Spending Ads (${days}d)...`, `Finding active ads ≥${days} days old with spend ≤₹${maxSpend}...`, 'btnNoSpendScan', async () => {
    try {
      const res = await api('/api/analyzer/zero-spend-ads', {
        method: 'POST',
        body: JSON.stringify({ accounts: acctList, days, maxSpend, maxCpt: 250 })
      });
      STATE.noSpendRows = (res.rows || []).map(r => ({ ...r, resultMsg: '' }));
      STATE.noSpendSelectedUids.clear();
      const stEl = document.getElementById('noSpendStateFilter');
      if (stEl) {
        const counts = {};
        STATE.noSpendRows.forEach(r => { const s = r.state || 'Unmapped'; counts[s] = (counts[s] || 0) + 1; });
        const states = Object.keys(counts).sort();
        stEl.innerHTML = `<option value="ALL">All States (${STATE.noSpendRows.length})</option>` + states.map(s => `<option value="${esc(s)}">${esc(s)} (${counts[s]})</option>`).join('');
        if (window.StateMulti) StateMulti.refresh('noSpendStateFilter');
      }
      renderNoSpendTable();
      if ((res.rateLimitedAccounts || []).length) showRateLimitPopup(res.rateLimitedAccounts, 'nospend');
      showToast(`Found ${STATE.noSpendRows.length} non-spending active ad(s) (≥${days}d old, spend ≤₹${maxSpend}).`, 'success');
    } catch (e) { showErrorBanner(e.message); }
  });
}

function getFilteredNoSpendRows() {
  const q = document.getElementById('noSpendSearch')?.value || '';
  const exc = document.getElementById('noSpendExclude')?.value || '';
  return (STATE.noSpendRows || []).filter(r => {
    if (window.StateMulti && !StateMulti.has('noSpendStateFilter', r.state || 'Unmapped')) return false;
    const hay = [r.account, r.state, r.adName, r.adId, r.adsetName, r.adsetId, r.campaignName, r.product, r.offer, r.lang];
    if (exc && matchesMultiSearch(exc, hay)) return false;
    if (q && !matchesMultiSearch(q, hay)) return false;
    return true;
  });
}

function renderNoSpendTable() {
  const body = document.getElementById('noSpendTableBody');
  const pill = document.getElementById('noSpendSummaryPill');
  if (!body) return;
  const rows = getFilteredNoSpendRows();
  if (pill) {
    const sel = STATE.noSpendSelectedUids.size;
    pill.textContent = `${rows.length} of ${(STATE.noSpendRows || []).length} ads shown · ${sel} selected`;
  }
  const chkAll = document.getElementById('noSpendSelectAllChk');
  if (chkAll) chkAll.checked = rows.length > 0 && rows.every(r => STATE.noSpendSelectedUids.has(r.uid));

  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="8" class="p-8 text-center text-slate-400">${(STATE.noSpendRows || []).length ? 'No non-spending ads match current filters.' : 'Click <strong>Scan Non-Spending Ads</strong> to inspect inactive-delivery active ads.'}</td></tr>`;
    return;
  }

  body.innerHTML = rows.map(r => {
    const checked = STATE.noSpendSelectedUids.has(r.uid);
    const repTxt = r.topAdsCount > 0
      ? `<span class="text-emerald-700 font-bold">${r.topAdsCount} Best Top Ads</span>${r.topPickName ? `<div class="text-[10px] text-slate-500 truncate max-w-[190px]">e.g. ${esc(r.topPickName)} (₹${r.topPickCpt})</div>` : ''}`
      : (r.backupAdsCount > 0
        ? `<span class="text-amber-700 font-bold">${r.backupAdsCount} Backup Ads + Drive</span>`
        : `<span class="text-sky-700 font-semibold">${r.offer ? 'Drive creatives (same Root/Lang)' : 'Root unparsed — pause only'}</span>`);
    return `
      <tr class="hover:bg-slate-50/70">
        <td class="p-3"><input type="checkbox" ${checked ? 'checked' : ''} onchange="toggleNoSpendUid('${esc(r.uid)}', this.checked)" class="rounded border-slate-300" /></td>
        <td class="p-3">
          <div class="font-bold text-slate-900">${esc(r.account)}</div>
          <span class="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[10px] font-bold">${esc(r.state)}</span>
        </td>
        <td class="p-3 max-w-[260px]">
          <p class="font-bold text-slate-900 truncate" title="${esc(r.adName)}">${esc(r.adName)}</p>
          <p class="text-[11px] text-slate-600 truncate" title="${esc(r.adsetName)}">${esc(r.adsetName)}</p>
          <p class="text-[10px] text-slate-400 truncate" title="${esc(r.campaignName)}">${esc(r.campaignName)}</p>
        </td>
        <td class="p-3 font-semibold text-slate-700">${r.ageDays}d</td>
        <td class="p-3">
          <span class="font-bold ${r.spend === 0 ? 'text-rose-700' : 'text-amber-700'}">₹${r.spend}</span>
          <span class="block text-[10px] text-slate-400">${r.impressions} impr</span>
        </td>
        <td class="p-3">
          <span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-800 font-bold text-[10px]">${esc(r.product)}</span>
          <div class="font-semibold text-slate-800 mt-0.5">${esc(r.offer || '—')} · ${esc(r.lang || '')}</div>
        </td>
        <td class="p-3">${repTxt}</td>
        <td class="p-3 text-[11px] font-semibold">${esc(r.resultMsg || '')}</td>
      </tr>`;
  }).join('') + renderWindowMoreRow(visAna.length, rows.length, 12, 'showMoreAnalyzerRows', '() => showMoreAnalyzerRows(0, true)', 'ad sets');
}

function toggleNoSpendUid(uid, on) {
  if (on) STATE.noSpendSelectedUids.add(uid);
  else STATE.noSpendSelectedUids.delete(uid);
  const pill = document.getElementById('noSpendSummaryPill');
  if (pill) pill.textContent = `${getFilteredNoSpendRows().length} of ${(STATE.noSpendRows || []).length} ads shown · ${STATE.noSpendSelectedUids.size} selected`;
}

function toggleSelectAllNoSpend(on) {
  const rows = getFilteredNoSpendRows();
  rows.forEach(r => STATE.noSpendSelectedUids[on ? 'add' : 'delete'](r.uid));
  renderNoSpendTable();
}

async function applyNoSpendSelected(mode = 'pause_and_replace') {
  const items = (STATE.noSpendRows || []).filter(r => STATE.noSpendSelectedUids.has(r.uid));
  if (!items.length) return showErrorBanner('Select at least one non-spending ad first.');
  const label = mode === 'pause_and_replace'
    ? `Pause & Replace ${items.length} Non-Spending Ad(s)...`
    : `Pause ${items.length} Non-Spending Ad(s)...`;
  await withBusyAction('nospend_apply', label, mode === 'pause_and_replace' ? 'Pausing 0-spend ads & pushing matching Root/Lang Top Ads...' : 'Pausing selected 0-spend ads...', mode === 'pause_and_replace' ? 'btnNoSpendReplace' : 'btnNoSpendPause', async () => {
    try {
      const res = await api('/api/analyzer/zero-spend-ads/apply', {
        method: 'POST',
        body: JSON.stringify({ items, mode, maxCpt: 250, backupMaxCpt: 350, partnershipMode: 'config' })
      });
      STATE.activeNoSpendJobId = (res && res.jobId) || null;
      showLiveBanner(15, label);
      renderApplyBannerProgress('noSpendApplyStatusBanner', label);
    } catch (e) { showErrorBanner(e.message); }
  });
}

// ══════════════════════════════════════════════════════════════════════════════
// MODE 4: RULES ENGINE (SIMPLIFIED)
// ══════════════════════════════════════════════════════════════════════════════
async function loadRulesState() {
  try {
    const data = await api('/api/rules/state');
    STATE.rulesState = data;
    renderRulesAll();
  } catch { }
}

// ── Exclude campaign / ad set IDs: each automation has its own list ──
const EXCL_RULE_NAMES = {
  autoApply: 'Auto-Apply Pause/Unpause',
  budgetAuto: 'Budget Auto-Raise',
  shopifyOrderScale: 'Shopify Order Scale (+25% / +15%)',
  nightlyCut: 'Nightly Spend Cut',
  highSpendCut: '2:00 AM High-Spend -40%',
  salesCut: 'Sales Budget Cut',
  pusherAuto: 'Auto Ad Pusher'
};
let exclRule = '';

function excludedIdsFor(rule) {
  return ((STATE.rulesState && STATE.rulesState.ruleExclusions) || {})[rule] || [];
}

function renderExcludedCampaigns() {
  Object.keys(EXCL_RULE_NAMES).forEach(rule => {
    const btn = document.getElementById(`exclBtn-${rule}`);
    if (!btn) return;
    const n = excludedIdsFor(rule).length;
    btn.textContent = `Exclude IDs (${n})`;
    btn.classList.toggle('!bg-amber-100', n > 0);
    btn.classList.toggle('!border-amber-400', n > 0);
    btn.classList.toggle('!text-amber-900', n > 0);
  });
  const chips = document.getElementById('exclChips');
  if (!chips || !exclRule) return;
  document.getElementById('exclRuleName').textContent = EXCL_RULE_NAMES[exclRule];
  chips.innerHTML = excludedIdsFor(exclRule).map(id => `<span class="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-mono text-slate-800">${esc(id)}<button type="button" onclick="removeExcludedCampaign('${esc(id)}')" class="text-rose-600 font-bold admin-lockable" title="Remove">×</button></span>`).join('')
    || '<span class="text-[11px] text-slate-500">Nothing excluded from this automation.</span>';
}

function openExclPanel(rule) {
  if (exclRule !== rule) document.getElementById('exclInput').value = '';
  exclRule = rule;
  const panel = document.getElementById('exclPanel');
  panel.classList.remove('hidden');
  renderExcludedCampaigns();
  panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function closeExclPanel() {
  document.getElementById('exclPanel').classList.add('hidden');
}

async function saveExcludedCampaigns(rule, ids, okMsg) {
  try {
    const res = await api('/api/rules/exclusions', { method: 'PUT', body: JSON.stringify({ rule, ids }) });
    if (!res.ok) throw new Error(res.error || 'Could not save the list.');
    STATE.rulesState.ruleExclusions = { ...(STATE.rulesState.ruleExclusions || {}), [rule]: res.ids };
    renderExcludedCampaigns();
    showToast(okMsg(res.ids), 'success');
    return true;
  } catch (e) {
    showToast(e.message, 'error');
    return false;
  }
}

async function addExcludedCampaigns() {
  const rule = exclRule;
  const input = document.getElementById('exclInput');
  const found = input.value.match(/\d{8,}/g) || [];
  if (!found.length) return showToast('Paste at least one campaign ID or ad set ID (numbers only).', 'warn');
  const current = excludedIdsFor(rule);
  const ok = await saveExcludedCampaigns(rule, [...current, ...found], list => `${EXCL_RULE_NAMES[rule]}: ${list.length} ID(s) excluded, ${list.length - current.length} new.`);
  if (ok) input.value = '';
}

function removeExcludedCampaign(id) {
  const rule = exclRule;
  saveExcludedCampaigns(rule, excludedIdsFor(rule).filter(x => x !== id), () => `${id} is back under ${EXCL_RULE_NAMES[rule]}.`);
}

function clearExcludedCampaigns() {
  const rule = exclRule;
  const current = excludedIdsFor(rule);
  if (!current.length || !confirm(`Remove all ${current.length} ID(s) from the ${EXCL_RULE_NAMES[rule]} exclude list?`)) return;
  saveExcludedCampaigns(rule, [], () => `${EXCL_RULE_NAMES[rule]}: exclude list is now empty.`);
}

function renderRulesAll() {
  const st = STATE.rulesState;
  if (!st) return;
  renderExcludedCampaigns();

  const sched = st.schedules || {};
  const autoOn = !!(sched.autoApply && sched.autoApply.enabled);
  const bgtOn = !!(sched.budgetAuto && sched.budgetAuto.enabled);
  const shopScaleOn = !!(sched.shopifyOrderScale && sched.shopifyOrderScale.enabled);
  const nightOn = !!(sched.nightlyCut && sched.nightlyCut.enabled);
  const salesCutOn = !!(sched.salesCut && sched.salesCut.enabled);
  const highSpendOn = !!(sched.highSpendCut && sched.highSpendCut.enabled);
  const pusherOn = !!(sched.pusherAuto && sched.pusherAuto.enabled);

  document.getElementById('navRulesAutoDot').classList.toggle('hidden', !(autoOn || bgtOn || shopScaleOn || nightOn || salesCutOn || highSpendOn || pusherOn));
  const setToggleBtn = (id, on) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = on ? 'ON' : 'OFF';
    el.className = `px-3 py-1 rounded-lg text-xs font-bold admin-lockable ${on ? 'bg-emerald-600 text-white' : 'bg-slate-200 text-slate-700'}`;
  };
  setToggleBtn('btnToggleAutoApply', autoOn);
  setToggleBtn('btnToggleBudgetAuto', bgtOn);
  setToggleBtn('btnToggleShopifyOrderScale', shopScaleOn);
  setToggleBtn('btnToggleNightlyCut', nightOn);
  setToggleBtn('btnToggleSalesCut', salesCutOn);
  setToggleBtn('btnToggleHighSpendCut', highSpendOn);
  setToggleBtn('btnTogglePusherAuto', pusherOn);
  setToggleBtn('btnTogglePusherAutoRules', pusherOn);
  document.getElementById('schedIntervalMin').value = (sched.autoApply && sched.autoApply.intervalMin) || 30;
  const fmtHm = (obj, dh, dm) => `${String(obj && obj.hour != null ? obj.hour : dh).padStart(2, '0')}:${String(obj && obj.minute != null ? obj.minute : dm).padStart(2, '0')}`;
  if (document.getElementById('schedNightlyTime')) document.getElementById('schedNightlyTime').value = fmtHm(sched.nightlyCut, 23, 30);
  if (document.getElementById('schedHighSpendTime')) document.getElementById('schedHighSpendTime').value = fmtHm(sched.highSpendCut, 2, 0);
  if (document.getElementById('schedSalesCutTime')) document.getElementById('schedSalesCutTime').value = fmtHm(sched.salesCut, 3, 0);
  const cfgObj = st.config || {};
  const acctLabel = raw => {
    const arr = Array.isArray(raw) ? raw : String(raw || 'ALL').split(/[,;\s+]+/);
    const clean = arr.map(x => String(x || '').trim().toUpperCase()).filter(x => x && x !== 'ALL');
    return clean.length ? clean.join(',') : 'ALL';
  };
  const aaAccts = (sched.autoApply && sched.autoApply.accounts) || 'ALL';
  const baAccts = (sched.budgetAuto && sched.budgetAuto.accounts) || 'ALL';
  const soAccts = (sched.shopifyOrderScale && sched.shopifyOrderScale.accounts) || 'ALL';
  const ncAccts = (sched.nightlyCut && sched.nightlyCut.accounts) || 'ALL';
  const hsAccts = (sched.highSpendCut && sched.highSpendCut.accounts) || 'ALL';
  const scAccts = (sched.salesCut && sched.salesCut.accounts) || 'ALL';
  const paAccts = (sched.pusherAuto && sched.pusherAuto.accounts) || 'ALL';
  setRuleAcctMulti('ruleCardAcct-autoApply', aaAccts);
  setRuleAcctMulti('ruleCardAcct-budgetAuto', baAccts);
  setRuleAcctMulti('ruleCardAcct-shopifyOrderScale', soAccts);
  setRuleAcctMulti('ruleCardAcct-nightlyCut', ncAccts);
  setRuleAcctMulti('ruleCardAcct-highSpendCut', hsAccts);
  setRuleAcctMulti('ruleCardAcct-salesCut', scAccts);
  setRuleAcctMulti('ruleCardAcct-pusherAuto', paAccts);

  const autoInterval = (sched.autoApply && sched.autoApply.intervalMin) || 30;
  if (document.getElementById('autoApplyMeta')) {
    document.getElementById('autoApplyMeta').textContent = `Every ${autoInterval}m · ${acctLabel(aaAccts)} · 0-Sale ₹${cfgObj.noSaleSpend ?? 150}/${cfgObj.noSaleImpressions ?? 1500} · CPT<₹${cfgObj.cptMax ?? 300}`;
  }
  const bAuto = sched.budgetAuto || {};
  const bStep = bAuto.stepPerSaleRs ?? 300;
  const bCap = bAuto.maxBudgetCapRs ?? 0;
  const bMinSales = bAuto.minSales ?? 1;
  if (document.getElementById('budgetAutoMeta')) {
    document.getElementById('budgetAutoMeta').textContent = `${acctLabel(baAccts)} · ${bMinSales} sale→max ₹${bStep * 2} · +${bStep}/sale${bCap > 0 ? ` · Cap ₹${bCap}` : ''} · ${bAuto.intervalMin || cfgObj.budgetGapMinutes || 30}m`;
  }
  const so = sched.shopifyOrderScale || {};
  if (document.getElementById('shopifyOrderScaleMeta')) {
    document.getElementById('shopifyOrderScaleMeta').textContent = `${acctLabel(soAccts)} · ≤₹${so.splitBudgetRs ?? 1000} +${so.lowBoostPct ?? 25}% · >₹${so.splitBudgetRs ?? 1000} +${so.highBoostPct ?? 15}% · Cap ₹${so.maxBudgetCapRs ?? 3500} · ${so.startHour ?? 12}–${so.endHour ?? 24}h${so.includeEarlierToday !== false ? ' (+0h catch-up)' : ''} · Every ${so.pollIntervalMin ?? 5}m`;
  }
  const setVal = (id, val) => { const el = document.getElementById(id); if (el && val !== undefined && val !== null) el.value = val; };
  // Populate inline Auto-Apply settings panel
  setVal('aaIntervalMin', autoInterval);
  setRuleAcctMulti('aaAccounts', aaAccts);
  setVal('aaStates', cfgObj.states || 'all');
  setVal('aaNoClickSpend', cfgObj.noClickSpend ?? 25);
  setVal('aaNoClickImpr', cfgObj.noClickImpressions ?? 150);
  setVal('aaNoSaleSpend', cfgObj.noSaleSpend ?? 150);
  setVal('aaNoSaleImpr', cfgObj.noSaleImpressions ?? 1000);
  setVal('aaCpcKill', cfgObj.cpcKill ?? 25);
  setVal('aaCpcMax', cfgObj.cpcMax ?? 22);
  setVal('aaCtrMin', cfgObj.ctrMin ?? 1);
  setVal('aaMinImprRates', cfgObj.minImprRates ?? 150);
  setVal('aaCptMax', cfgObj.cptMax ?? 250);
  setVal('aaBlockSize', cfgObj.blockSize ?? 1000);
  setVal('aaSalesGrace', cfgObj.salesGrace ?? 500);
  setVal('aaUnpauseCptMax', cfgObj.unpauseCptMax ?? 260);
  setVal('aaUnpauseCpcMax', cfgObj.unpauseCpcMax ?? 45);
  // Populate inline Budget Auto-Raise settings panel
  setVal('baGapMin', bAuto.intervalMin || cfgObj.budgetGapMinutes || 30);
  setVal('baStepPerSaleRs', bStep);
  setVal('baMaxBudgetCapRs', bCap);
  setVal('baMinSales', bMinSales);
  setVal('baTrigPct', cfgObj.budgetTriggerPct ?? 80);
  setVal('baIncPct', cfgObj.budgetIncreasePct ?? 10);
  setRuleAcctMulti('baAccounts', baAccts);
  // Populate inline Shopify Order Scale panel
  setVal('soPollIntervalMin', so.pollIntervalMin ?? 5);
  setVal('soStartHour', so.startHour ?? 12);
  setVal('soEndHour', so.endHour ?? 24);
  setVal('soSplitBudgetRs', so.splitBudgetRs ?? 1000);
  setVal('soLowBoostPct', so.lowBoostPct ?? 25);
  setVal('soHighBoostPct', so.highBoostPct ?? 15);
  setVal('soMaxBudgetCapRs', so.maxBudgetCapRs ?? 3500);
  setVal('soCooldownMin', so.cooldownMin ?? 0);
  setVal('soMaxCptRs', so.maxCptRs ?? 0);
  if (document.getElementById('soIncludeEarlierToday')) document.getElementById('soIncludeEarlierToday').checked = so.includeEarlierToday !== false;
  setRuleAcctMulti('soAccounts', soAccts);
  // Populate inline Nightly, High-Spend & Sales Cut panels
  const nCut = sched.nightlyCut || {};
  setVal('ncTime', fmtHm(nCut, 23, 30));
  setVal('ncTargetSpendPct', nCut.targetSpendPct ?? 80);
  setVal('ncMinAgeDays', nCut.minAgeDays ?? 3);
  setVal('ncFloorRs', nCut.floorRs ?? 300);
  setVal('ncDatePreset', nCut.datePreset || ((nCut.hour ?? 23) < 12 ? 'yesterday' : 'today'));
  setVal('ncSkipAboveSpendRs', nCut.skipAboveSpendRs ?? 0);
  setVal('ncSkipCptMode', nCut.skipCptMode || 'none');
  setVal('ncSkipCptRs', nCut.skipCptRs ?? 0);
  setVal('ncSkipCombineMode', nCut.skipCombineMode || 'or');
  setRuleAcctMulti('ncAccounts', ncAccts);
  if (document.getElementById('nightlyCutMeta')) {
    const skSp = Number(nCut.skipAboveSpendRs) || 0;
    const skMode = nCut.skipCptMode || 'none';
    const skCpt = Number(nCut.skipCptRs) || 0;
    const skJoin = (nCut.skipCombineMode || 'or') === 'and' ? ' & ' : ' OR ';
    const skParts = [];
    if (skSp > 0) skParts.push(`Spend≥₹${skSp}`);
    if (skMode !== 'none' && skCpt > 0) skParts.push(`CPT${skMode === 'lt' ? '<' : '>'}₹${skCpt}`);
    const skTxt = skParts.length ? ` · Excl ${skParts.join(skJoin)}` : '';
    document.getElementById('nightlyCutMeta').textContent = `${acctLabel(ncAccts)} · Floor ₹${nCut.floorRs ?? 300} · <${nCut.targetSpendPct ?? 80}% spend · ≥${nCut.minAgeDays ?? 3}d (${nCut.datePreset === 'yesterday' ? 'Yest' : 'Today'})${skTxt}`;
  }
  const hCut = sched.highSpendCut || {};
  const hThresh = hCut.thresholdRs ?? cfgObj.highSpendCutThreshold ?? 5000;
  const hPct = hCut.cutPct ?? cfgObj.highSpendCutPct ?? 40;
  const hFloor = hCut.floorRs ?? 300;
  setVal('hsTime', fmtHm(hCut, 2, 0));
  setVal('hsThresholdRs', hThresh);
  setVal('hsCutPct', hPct);
  setVal('hsFloorRs', hFloor);
  setVal('hsDatePreset', hCut.datePreset || 'yesterday');
  setRuleAcctMulti('hsAccounts', hsAccts);
  if (document.getElementById('highSpendCutMeta')) {
    document.getElementById('highSpendCutMeta').textContent = `${acctLabel(hsAccts)} · ${hCut.datePreset === 'today' ? 'Today' : 'Yest'} > ₹${hThresh} → -${hPct}% (${fmtHm(hCut, 2, 0)} Auto)`;
  }
  const sCut = sched.salesCut || {};
  const sPer = sCut.perOrderRs ?? 300;
  const sFloor = sCut.floorRs ?? 300;
  setVal('scTime', fmtHm(sCut, 3, 0));
  setVal('scPerOrderRs', sPer);
  setVal('scFloorRs', sFloor);
  setVal('scDatePreset', sCut.datePreset || 'yesterday');
  setRuleAcctMulti('scAccounts', scAccts);
  if (document.getElementById('salesCutMeta')) {
    document.getElementById('salesCutMeta').textContent = `${acctLabel(scAccts)} · 0/1→₹${sFloor} · 2→₹${sPer * 2} · ${sCut.datePreset === 'today' ? 'Today' : 'Yest'} ${fmtHm(sCut, 3, 0)} Auto`;
  }

  // Populate Auto Ad Pusher timer UI
  const pSched = sched.pusherAuto || {};
  if (document.getElementById('pusherSchedMode')) {
    document.getElementById('pusherSchedMode').value = pSched.mode || 'hours';
    document.getElementById('pusherSchedHours').value = Array.isArray(pSched.hours) ? pSched.hours.join(', ') : '0, 9, 14';
    document.getElementById('pusherSchedIntervalMin').value = pSched.intervalMin || 180;
    setRuleAcctMulti('pusherSchedAccounts', paAccts);
    document.getElementById('pusherSchedTargetAds').value = pSched.targetLiveAds || 6;
    renderPusherSlotsTable(pSched);
    const pmEl = document.getElementById('pusherPartnershipMode');
    if (pmEl) pmEl.value = pSched.partnershipMode || 'config';
    onPusherSchedModeChange();
    const lastTxt = pSched.lastRunAt ? `Last: ${new Date(pSched.lastRunAt).toLocaleString()}` : 'Last: Never';
    const nextTxt = (pusherOn && pSched.nextRunAt) ? `Next: ${new Date(pSched.nextRunAt).toLocaleTimeString()}` : (pusherOn ? 'Scheduled' : 'Timer OFF');
    const sumTxt = pSched.lastSummary ? ` · ${pSched.lastSummary}` : '';
    document.getElementById('pusherSchedStatus').textContent = `${lastTxt} · ${nextTxt}${sumTxt}`;
    const metaEl = document.getElementById('pusherAutoRulesMeta');
    if (metaEl) {
      const pLbl = (pSched.partnershipMode || 'config') === 'config' ? 'Account Config' : (pSched.partnershipMode === 'block' ? 'Own Page' : 'Template');
      metaEl.textContent = `${acctLabel(paAccts)} · ` + (pSched.mode === 'interval'
        ? `Every ${pSched.intervalMin || 180}m · ${pLbl}`
        : `${(Array.isArray(pSched.hours) ? pSched.hours : [0, 9, 14]).map(h => `${h}:00→${(pSched.slotAds || {})[String(h)] || pSched.targetLiveAds || 6} ads`).join(', ')} IST · ${pLbl}`) + (pSched.mode === 'interval' ? ` · ${pSched.targetLiveAds || 6} ads per ad set` : '');
    }
    setVal('paMode', pSched.mode || 'hours');
    setVal('paHours', Array.isArray(pSched.hours) ? pSched.hours.join(', ') : '0, 9, 14');
    setVal('paIntervalMin', pSched.intervalMin || 180);
    setRuleAcctMulti('paAccounts', paAccts);
    setVal('paTargetAds', pSched.targetLiveAds || 6);
    setVal('paPartnership', pSched.partnershipMode || 'config');
  }

  const sugs = st.lastSuggestions || [];
  const badge = document.getElementById('navRulesBadge');
  badge.textContent = sugs.length;
  badge.classList.toggle('hidden', sugs.length === 0);

  document.getElementById('rulesSugSummary').textContent = st.lastSuggestionsMeta && st.lastSuggestionsMeta.updatedAt
    ? `${sugs.length} suggestion(s) · Last run ${new Date(st.lastSuggestionsMeta.updatedAt).toLocaleTimeString()}`
    : 'No scan run yet';

  const body = document.getElementById('rulesSuggestionsBody');
  body.innerHTML = sugs.length ? sugs.map(s => `
    <tr>
      <td class="p-2.5"><input type="checkbox" ${STATE.selectedSugUids.has(s.uid) ? 'checked' : ''} onchange="toggleSug('${esc(s.uid)}', this.checked)" /></td>
      <td class="p-2.5"><strong>${esc(s.account)}</strong><br><span class="text-[11px] text-slate-500">${esc(s.state)}</span></td>
      <td class="p-2.5"><p class="font-semibold">${esc(s.ad)}</p><p class="text-[11px] text-slate-500">${esc(s.campaign)}</p></td>
      <td class="p-2.5"><span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${s.type === 'pause' ? 'bg-rose-100 text-rose-800' : s.type === 'unpause' ? 'bg-emerald-100 text-emerald-800' : 'bg-blue-100 text-blue-800'}">${esc(s.action)}</span></td>
      <td class="p-2.5 text-[11px]"><p class="font-medium">${esc(s.why)}</p><p class="text-slate-500">${esc(s.metrics)}</p></td>
      <td class="p-2.5 text-[11px] font-semibold">${esc(s.result || '')}</td>
    </tr>`).join('')
    : '<tr><td colspan="6" class="p-6 text-center text-slate-400">No suggestions. Click Dry Run to scan live accounts.</td></tr>';

  // State Dashboard
  const dash = st.lastDashboard || { states: [] };
  document.getElementById('rulesStateDashboardContainer').innerHTML = (dash.states || []).map(row => `
    <div class="rounded-xl border border-slate-200 p-3 text-xs flex items-center justify-between">
      <div><p class="font-bold text-slate-900">${esc(row.state)}</p><p class="text-[11px] text-slate-500">${row.adsCount} active ads</p></div>
      <div class="text-right"><p class="font-bold">₹${Math.round(row.spend)} · ${row.sales}s</p><p class="text-[11px] text-slate-500">CPT ${row.cpt ? '₹' + row.cpt : '—'}</p></div>
    </div>`).join('') || '<p class="text-xs text-slate-400">Click Refresh Live to load state stats.</p>';

  // Control Panel values
  const c = st.config || {};
  document.getElementById('cfgAccounts').value = c.accounts || 'all';
  document.getElementById('cfgStates').value = c.states || 'all';
  document.getElementById('cfgRealOrder').value = c.realOrder || 'real purchase, real order';
  document.getElementById('cfgNoClickSpend').value = c.noClickSpend ?? 25;
  document.getElementById('cfgNoClickImpr').value = c.noClickImpressions ?? 150;
  document.getElementById('cfgNoSaleSpend').value = c.noSaleSpend ?? 150;
  document.getElementById('cfgNoSaleImpr').value = c.noSaleImpressions ?? 1000;
  document.getElementById('cfgCpcKill').value = c.cpcKill ?? 25;
  document.getElementById('cfgCptMax').value = c.cptMax ?? 250;
  document.getElementById('cfgBudgetTrig').value = c.budgetTriggerPct ?? 80;
  document.getElementById('cfgBudgetInc').value = c.budgetIncreasePct ?? 10;
  if (document.getElementById('cfgBudgetGapMin')) document.getElementById('cfgBudgetGapMin').value = c.budgetGapMinutes ?? 30;
  if (document.getElementById('cfgHighSpendThreshold')) document.getElementById('cfgHighSpendThreshold').value = c.highSpendCutThreshold ?? 5000;
  if (document.getElementById('cfgHighSpendCutPct')) document.getElementById('cfgHighSpendCutPct').value = c.highSpendCutPct ?? 40;
  document.getElementById('cfgMinImprRates').value = c.minImprRates ?? 150;
  document.getElementById('cfgCtrMin').value = c.ctrMin ?? 1;
  document.getElementById('cfgCpcMax').value = c.cpcMax ?? 22;
  document.getElementById('cfgBlockSize').value = c.blockSize ?? 1000;
  document.getElementById('cfgSalesGrace').value = c.salesGrace ?? 500;
  document.getElementById('cfgUnpauseCpcMax').value = c.unpauseCpcMax ?? 45;
  document.getElementById('cfgUnpauseCptMax').value = c.unpauseCptMax ?? 260;

  // 24h Budget Table (AM / PM side-by-side)
  renderHourlyBudgetTable(st);

  // Separated Action Logs: Pause/Budget on Rules panel, Analyzer/Pusher on Analyzing panel
  renderAutomationLogs();
  renderAnalyzerLogs();
  document.getElementById('rulesRunLogsContainer').innerHTML = (st.autoLogs || []).slice(0, 20).map(l => `
    <div class="rounded-lg border ${l.fail ? 'border-rose-200 bg-rose-50/40' : 'border-slate-200 bg-white'} px-3 py-2 flex flex-wrap justify-between gap-2">
      <span><strong>${esc(l.mode || l.source)}</strong> (${esc(l.source || '')}) — Paused: ${l.paused || 0}, Unpaused: ${l.unpaused || 0}, Budget: ${l.budgetRaised || 0}, Failed: <strong class="${l.fail ? 'text-rose-700' : ''}">${l.fail || 0}</strong></span>
      <span class="text-slate-400">${l.at ? new Date(l.at).toLocaleString() : ''}</span>
    </div>`).join('') || '<p class="text-slate-400">No rule runs logged yet.</p>';

  renderUserAdminBadge();
}

const ANALYZER_LOG_MODULES = new Set(['analyzer', 'pusher_auto', 'pusher_manual']);

function dismissApplyBanner(id) {
  const el = document.getElementById(id);
  if (el) el.classList.add('hidden');
}

function renderApplyBannerProgress(elId, msg) {
  const el = document.getElementById(elId);
  if (!el) return;
  el.className = 'rounded-2xl border border-blue-200 bg-blue-50/80 p-4 text-xs shadow-sm space-y-1.5';
  el.innerHTML = `
    <div class="flex items-center justify-between gap-2">
      <div class="flex items-center gap-2 font-bold text-blue-900">
        <span class="inline-block w-3.5 h-3.5 rounded-full border-2 border-blue-600 border-t-transparent animate-spin shrink-0"></span>
        <span>Working on Meta...</span>
      </div>
      <button onclick="dismissApplyBanner('${esc(elId)}')" class="text-blue-500 hover:text-blue-800 font-bold px-1">×</button>
    </div>
    <p class="text-blue-800 font-medium">${esc(msg)}</p>`;
}

function renderApplyBannerResult(elId, title, donePayload, logActionJs) {
  const el = document.getElementById(elId);
  if (!el) return;
  const list = Array.isArray(donePayload && donePayload.results) ? donePayload.results : [];
  const okItems = list.filter(r => r.ok);
  const failItems = list.filter(r => !r.ok);
  const hasTopError = donePayload && !donePayload.ok && donePayload.error;
  const isSuccessOnly = !hasTopError && failItems.length === 0;

  if (!list.length && !hasTopError && !donePayload.summary) return;

  el.className = isSuccessOnly
    ? 'rounded-2xl border border-emerald-300 bg-emerald-50/90 p-4 text-xs shadow-sm space-y-2'
    : 'rounded-2xl border border-rose-300 bg-rose-50/90 p-4 text-xs shadow-sm space-y-2';

  const headline = hasTopError
    ? `❌ ${title} Failed: ${donePayload.error}`
    : (donePayload.summary && !list.length)
      ? `✅ ${title}: ${donePayload.summary}`
      : isSuccessOnly
        ? `✅ ${title} Went Through Successfully (${okItems.length}/${list.length} completed)`
        : `⚠️ ${title} Finished: ${okItems.length} succeeded, ${failItems.length} failed`;

  const rowsHtml = list.map(r => `
    <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 ${r.ok ? 'bg-white/80 text-emerald-900 border border-emerald-200' : 'bg-white text-rose-900 border border-rose-200'}">
      <span class="font-semibold">${r.ok ? '✅' : '❌'} ${esc(r.account || '')}${r.action ? ` · ${esc(r.action)}` : ''} — ${esc(r.adsetName || r.adsetId || r.uid || '')}</span>
      <span class="font-medium break-words max-w-xl text-right">${esc(r.message || '')}</span>
    </div>`).join('');

  el.innerHTML = `
    <div class="flex flex-wrap items-center justify-between gap-2">
      <span class="font-bold text-sm ${isSuccessOnly ? 'text-emerald-900' : 'text-rose-900'}">${esc(headline)}</span>
      <div class="flex items-center gap-2">
        <button onclick="${esc(logActionJs)}" class="px-2.5 py-1 rounded-lg bg-slate-900 text-white text-[11px] font-semibold hover:bg-slate-800">Open Analyzer Logs →</button>
        <button onclick="dismissApplyBanner('${esc(elId)}')" class="px-1.5 py-0.5 rounded text-slate-500 hover:text-slate-900 font-bold">×</button>
      </div>
    </div>
    ${rowsHtml ? `<div class="space-y-1 max-h-48 overflow-y-auto thin-scroll">${rowsHtml}</div>` : ''}`;
}

function setAutoLogStatusFilter(status) {
  STATE.autoLogFilterStatus = status || 'ALL';
  renderAutomationLogs();
}

function setAutoLogModuleFilter(mod) {
  STATE.autoLogFilterModule = mod || 'ALL';
  renderAutomationLogs();
}

function setAutoLogAccountFilter(acct) {
  STATE.autoLogFilterAccount = acct || 'ALL';
  renderAutomationLogs();
}

function setAutoLogSearch(val) {
  STATE.autoLogSearch = String(val || '');
  const clr = document.getElementById('btnAutoLogSearchClear');
  if (clr) clr.classList.toggle('hidden', !STATE.autoLogSearch.trim());
  renderAutomationLogs();
}

function clearAutoLogSearch() {
  const el = document.getElementById('autoLogSearch');
  if (el) el.value = '';
  setAutoLogSearch('');
}

function setAnaLogStatusFilter(status) {
  STATE.anaLogFilterStatus = status || 'ALL';
  renderAnalyzerLogs();
}

function setAnaLogModuleFilter(mod) {
  STATE.anaLogFilterModule = mod || 'ALL';
  renderAnalyzerLogs();
}

function setAnaLogAccountFilter(acct) {
  STATE.anaLogFilterAccount = acct || 'ALL';
  renderAnalyzerLogs();
}

function setAnaLogSearch(val) {
  STATE.anaLogSearch = String(val || '');
  const clr = document.getElementById('btnAnaLogSearchClear');
  if (clr) clr.classList.toggle('hidden', !STATE.anaLogSearch.trim());
  renderAnalyzerLogs();
}

function clearAnaLogSearch() {
  const el = document.getElementById('anaLogSearch');
  if (el) el.value = '';
  setAnaLogSearch('');
}

function openAutomationLogsView(moduleFilter = 'ALL', statusFilter = 'ALL') {
  if (ANALYZER_LOG_MODULES.has(moduleFilter)) {
    STATE.anaLogFilterStatus = statusFilter || 'ALL';
    switchMode('analyzer');
    setAnalyzerTab('logs', moduleFilter);
    return;
  }
  STATE.autoLogFilterModule = moduleFilter || 'ALL';
  STATE.autoLogFilterStatus = statusFilter || 'ALL';
  const modEl = document.getElementById('autoLogModuleFilter');
  if (modEl) modEl.value = STATE.autoLogFilterModule;
  switchMode('rules');
  switchRulesSubTab('logs');
  loadRulesState();
}

async function clearAutomationLogsUi(scope = 'all') {
  try {
    const res = await api('/api/rules/clear-logs', { method: 'POST', body: JSON.stringify({ scope }) });
    STATE.rulesState = res;
    renderRulesAll();
    showToast(scope === 'analyzer' ? 'Analyzer & Pusher logs cleared.' : scope === 'rules' ? 'Pause & Budget logs cleared.' : 'Logs cleared.', 'info');
  } catch (e) { showErrorBanner(e.message); }
}

function renderScopedLogPanel({
  logs,
  containerId,
  summaryId,
  badgeId,
  btnPrefix,
  filterStatus,
  filterModule,
  filterAccount,
  searchQuery,
  emptyLabel
}) {
  const container = document.getElementById(containerId);
  if (!container) return;

  const totalFailed = logs.filter(x => x.status === 'FAILED').length;
  const totalSuccess = logs.filter(x => x.status === 'SUCCESS').length;
  const failBtn = document.getElementById(`${btnPrefix}-FAILED`);
  if (failBtn) failBtn.textContent = `Failed Only (${totalFailed})`;

  ['ALL', 'FAILED', 'SUCCESS'].forEach(k => {
    const btn = document.getElementById(`${btnPrefix}-${k}`);
    if (!btn) return;
    const active = filterStatus === k;
    if (k === 'FAILED') {
      btn.className = active
        ? 'px-2.5 py-1 rounded-lg font-semibold bg-rose-600 text-white'
        : 'px-2.5 py-1 rounded-lg font-semibold bg-white border border-rose-200 text-rose-700 hover:bg-rose-50';
    } else {
      btn.className = active
        ? 'px-2.5 py-1 rounded-lg font-semibold bg-slate-900 text-white'
        : 'px-2.5 py-1 rounded-lg font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-100';
    }
  });

  const subBadge = document.getElementById(badgeId);
  if (subBadge) {
    subBadge.textContent = totalFailed;
    subBadge.classList.toggle('hidden', totalFailed === 0);
  }
  const summaryEl = document.getElementById(summaryId);
  if (summaryEl) {
    summaryEl.textContent = `Showing ${logs.length} record(s) · ${totalSuccess} succeeded · ${totalFailed} failed${totalFailed ? ' — filter "Failed Only" to troubleshoot & solve' : ''}`;
  }

  const stF = filterStatus || 'ALL';
  const modF = filterModule || 'ALL';
  const acctF = filterAccount || 'ALL';
  const q = String(searchQuery || '').trim().toLowerCase();

  const filtered = logs.filter(item => {
    if (stF !== 'ALL' && item.status !== stF) return false;
    if (modF !== 'ALL' && item.module !== modF) return false;
    if (Array.isArray(acctF)) {
      if (!acctF.includes('ALL') && !acctF.includes(String(item.account || '').toUpperCase())) return false;
    } else if (acctF !== 'ALL' && String(item.account || '').toUpperCase() !== acctF) return false;
    if (q) {
      if (!matchesMultiSearch(q, [item.moduleLabel, item.source, item.account, item.state, item.campaign, item.adset, item.target, item.targetId, item.action, item.detail, item.result, item.error, item.fixHint])) return false;
    }
    return true;
  });

  if (!filtered.length) {
    container.innerHTML = `<div class="rounded-xl border border-dashed border-slate-200 p-6 text-center text-slate-400">${logs.length ? 'No log entries match these filters.' : emptyLabel}</div>`;
    return;
  }

  container.innerHTML = filtered.slice(0, 150).map(item => {
    const isFail = item.status === 'FAILED';
    const isInfo = item.status === 'INFO';
    const cardCls = isFail
      ? 'border-rose-200 bg-rose-50/40'
      : isInfo
        ? 'border-slate-200 bg-slate-50/50'
        : 'border-emerald-200/80 bg-white';
    const statusBadge = isFail
      ? 'bg-rose-100 text-rose-800 border border-rose-200'
      : isInfo
        ? 'bg-slate-200 text-slate-700'
        : 'bg-emerald-100 text-emerald-800';
    const timeTxt = item.at ? new Date(item.at).toLocaleString() : '';
    const subPath = [item.campaign, item.adset].filter(Boolean).join(' → ');

    return `
      <div class="rounded-xl border ${cardCls} p-3 space-y-1.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${statusBadge}">${esc(item.status)}</span>
            <span class="px-2 py-0.5 rounded-md bg-slate-900 text-white text-[10px] font-bold">${esc(item.moduleLabel || item.module)}</span>
            <span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-semibold">${esc(item.source || 'manual')}</span>
            ${item.account ? `<span class="px-1.5 py-0.5 rounded bg-blue-50 text-blue-800 text-[10px] font-bold">${esc(item.account)}</span>` : ''}
            ${item.state ? `<span class="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[10px] font-semibold">${esc(locNameLabel(item.state))}</span>` : ''}
            <span class="px-2 py-0.5 rounded bg-slate-100 text-slate-800 text-[10px] font-bold">${esc(item.action)}</span>
          </div>
          <span class="text-[11px] text-slate-400 whitespace-nowrap">${esc(timeTxt)}${item.elapsedSec ? ` · ${item.elapsedSec}s` : ''}</span>
        </div>
        <div class="flex flex-wrap items-baseline justify-between gap-2">
          <div class="min-w-0 flex-1">
            <p class="font-bold text-slate-900 break-words">${esc(item.target)}${item.targetId ? ` <span class="font-mono text-[10px] font-normal text-slate-400">(${esc(item.targetId)})</span>` : ''}</p>
            ${subPath && subPath !== item.target ? `<p class="text-[11px] text-slate-500 truncate" title="${esc(subPath)}">${esc(subPath)}</p>` : ''}
            ${item.detail ? `<p class="text-[11px] text-slate-600 mt-0.5">${esc(item.detail)}</p>` : ''}
          </div>
          <div class="text-right text-[11px] font-semibold ${isFail ? 'text-rose-700' : 'text-emerald-700'} max-w-sm break-words">
            ${esc(isFail ? (item.error || item.result) : item.result)}
          </div>
        </div>
        ${isFail && item.fixHint ? `
          <div class="rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-1.5 text-[11px] text-amber-900 flex items-start gap-1.5">
            <span class="font-bold shrink-0">How to solve:</span>
            <span>${esc(item.fixHint)}</span>
          </div>` : ''}
      </div>`;
  }).join('');
}

function renderAutomationLogs() {
  const st = STATE.rulesState || {};
  const logs = Array.isArray(st.rulesAutomationLogs)
    ? st.rulesAutomationLogs
    : ((st.automationLogs || []).filter(x => !ANALYZER_LOG_MODULES.has(x.module)));
  renderScopedLogPanel({
    logs,
    containerId: 'rulesAutomationLogsContainer',
    summaryId: 'autoLogSummaryStats',
    badgeId: 'rSubLogsFailBadge',
    btnPrefix: 'autoLogStatusBtn',
    filterStatus: STATE.autoLogFilterStatus,
    filterModule: STATE.autoLogFilterModule,
    filterAccount: window.AcctMulti ? AcctMulti.list('autoLogAccountFilter') : STATE.autoLogFilterAccount,
    searchQuery: STATE.autoLogSearch,
    emptyLabel: 'No Pause, Unpause, or Budget actions logged yet.'
  });
}

function renderAnalyzerLogs() {
  const st = STATE.rulesState || {};
  const logs = Array.isArray(st.analyzerAutomationLogs)
    ? st.analyzerAutomationLogs
    : ((st.automationLogs || []).filter(x => ANALYZER_LOG_MODULES.has(x.module)));
  renderScopedLogPanel({
    logs,
    containerId: 'anaLogsContainer',
    summaryId: 'anaLogSummaryStats',
    badgeId: 'anaLogsFailBadge',
    btnPrefix: 'anaLogStatusBtn',
    filterStatus: STATE.anaLogFilterStatus,
    filterModule: STATE.anaLogFilterModule,
    filterAccount: window.AcctMulti ? AcctMulti.list('anaLogAccountFilter') : STATE.anaLogFilterAccount,
    searchQuery: STATE.anaLogSearch,
    emptyLabel: 'No Analyzer (Relaunch / New Root / Stop) or Ad Pusher logs yet.'
  });
}

function formatHourLabel24(h) {
  const ap = h < 12 ? 'AM' : 'PM';
  const hr = (h % 12) === 0 ? 12 : (h % 12);
  return `${hr}:00 ${ap}`;
}

function initHourlyRangeSelectors() {
  const sEl = document.getElementById('rangeHourStart');
  const eEl = document.getElementById('rangeHourEnd');
  if (!sEl || !eEl || sEl.options.length === 24) return;
  const opts = Array.from({ length: 24 }, (_, h) => `<option value="${h}">${esc(formatHourLabel24(h))}</option>`).join('');
  sEl.innerHTML = opts;
  eEl.innerHTML = opts;
  sEl.value = '9';
  eEl.value = '21';
}

function onHourlyInputChanged(h) {
  const tVal = parseFloat(document.getElementById(`hrTrig_${h}`)?.value);
  const iVal = parseFloat(document.getElementById(`hrInc_${h}`)?.value);
  const prevEl = document.getElementById(`hrPrev_${h}`);
  if (prevEl) {
    const trig = Number.isFinite(tVal) && tVal > 0 ? tVal : 80;
    const inc = Number.isFinite(iVal) && iVal > 0 ? iVal : 10;
    prevEl.innerHTML = `<span class="text-slate-500">at ₹${Math.round(10 * trig)}</span> <span class="text-emerald-700 font-bold">→ +₹${Math.round(10 * inc)}</span>`;
  }
  const badge = document.getElementById('hourlyUnsavedBadge');
  if (badge) badge.classList.remove('hidden');
}

function renderHourlyBudgetTable(st) {
  initHourlyRangeSelectors();
  const tbodyAM = document.getElementById('hourlyBudgetBodyAM');
  const tbodyPM = document.getElementById('hourlyBudgetBodyPM');
  if (!tbodyAM || !tbodyPM) return;

  const rows = (st && Array.isArray(st.hourlyBudgetConfig) && st.hourlyBudgetConfig.length === 24)
    ? st.hourlyBudgetConfig
    : Array.from({ length: 24 }, (_, h) => ({ hour: h, triggerPct: 80, increasePct: 10 }));
  const curH = st && st.istHour != null ? st.istHour : new Date().getHours();

  const buildRows = slice => slice.map(row => {
    const isNow = row.hour === curH;
    const trig = Number.isFinite(Number(row.triggerPct)) && row.triggerPct !== null && row.triggerPct !== '' ? Number(row.triggerPct) : 80;
    const inc = Number.isFinite(Number(row.increasePct)) && row.increasePct !== null && row.increasePct !== '' ? Number(row.increasePct) : 10;
    return `
      <tr class="${isNow ? 'bg-blue-50/90' : 'hover:bg-slate-50'}">
        <td class="px-3 py-1.5 font-semibold text-slate-900 whitespace-nowrap">
          <span class="font-mono text-[11px] text-slate-400 mr-1">${String(row.hour).padStart(2, '0')}</span>
          ${esc(formatHourLabel24(row.hour))}
          ${isNow ? '<span class="ml-1 px-1.5 py-0.5 rounded bg-[#1877F2] text-white text-[9px] font-bold">NOW</span>' : ''}
        </td>
        <td class="px-3 py-1.5">
          <div class="inline-flex items-center gap-1">
            <input type="number" min="1" max="500" id="hrTrig_${row.hour}" value="${row.triggerPct ?? ''}" oninput="onHourlyInputChanged(${row.hour})" placeholder="80" class="w-16 rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs font-bold text-center admin-lockable" />
            <span class="text-slate-400 text-[11px]">%</span>
          </div>
        </td>
        <td class="px-3 py-1.5">
          <div class="inline-flex items-center gap-1">
            <input type="number" min="1" max="500" id="hrInc_${row.hour}" value="${row.increasePct ?? ''}" oninput="onHourlyInputChanged(${row.hour})" placeholder="10" class="w-16 rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs font-bold text-center text-emerald-700 admin-lockable" />
            <span class="text-slate-400 text-[11px]">%</span>
          </div>
        </td>
        <td id="hrPrev_${row.hour}" class="px-3 py-1.5 text-[11px] whitespace-nowrap">
          <span class="text-slate-500">at ₹${Math.round(10 * trig)}</span> <span class="text-emerald-700 font-bold">→ +₹${Math.round(10 * inc)}</span>
        </td>
      </tr>`;
  }).join('');

  tbodyAM.innerHTML = buildRows(rows.slice(0, 12));
  tbodyPM.innerHTML = buildRows(rows.slice(12, 24));
  const badge = document.getElementById('hourlyUnsavedBadge');
  if (badge) badge.classList.add('hidden');
}

function applyRangeHourlyBudget() {
  const sH = parseInt(document.getElementById('rangeHourStart')?.value || '0', 10);
  const eH = parseInt(document.getElementById('rangeHourEnd')?.value || '23', 10);
  const trig = document.getElementById('bulkHourTrig').value;
  const inc = document.getElementById('bulkHourInc').value;
  const lo = Math.min(sH, eH);
  const hi = Math.max(sH, eH);
  for (let h = lo; h <= hi; h++) {
    const tEl = document.getElementById(`hrTrig_${h}`);
    const iEl = document.getElementById(`hrInc_${h}`);
    if (tEl) tEl.value = trig;
    if (iEl) iEl.value = inc;
    onHourlyInputChanged(h);
  }
}

function applyBulkHourlyBudget() {
  const trig = document.getElementById('bulkHourTrig').value;
  const inc = document.getElementById('bulkHourInc').value;
  for (let h = 0; h < 24; h++) {
    const tEl = document.getElementById(`hrTrig_${h}`);
    const iEl = document.getElementById(`hrInc_${h}`);
    if (tEl) tEl.value = trig;
    if (iEl) iEl.value = inc;
    onHourlyInputChanged(h);
  }
}

function resetHourlyBudgetDefaults() {
  for (let h = 0; h < 24; h++) {
    const tEl = document.getElementById(`hrTrig_${h}`);
    const iEl = document.getElementById(`hrInc_${h}`);
    if (tEl) tEl.value = 80;
    if (iEl) iEl.value = 10;
    onHourlyInputChanged(h);
  }
}

function switchRulesSubTab(tab) {
  ['suggestions', 'budget', 'control', 'logs'].forEach(t => {
    const view = document.getElementById(`rSubView-${t}`);
    const btn = document.getElementById(`rSubBtn-${t}`);
    if (view) view.classList.toggle('hidden', t !== tab);
    if (btn) {
      btn.className = t === tab
        ? 'px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-900 text-white'
        : 'px-3 py-1.5 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100';
    }
  });
}

function toggleSug(uid, checked) {
  if (checked) STATE.selectedSugUids.add(uid);
  else STATE.selectedSugUids.delete(uid);
}

function toggleAllSugSelection(val) {
  STATE.selectedSugUids.clear();
  if (val && STATE.rulesState && STATE.rulesState.lastSuggestions) {
    STATE.rulesState.lastSuggestions.forEach(s => STATE.selectedSugUids.add(s.uid));
  }
  renderRulesAll();
}

async function triggerRulesDryRun() {
  await withBusyAction('rules_dry', 'Starting Rules Dry Run...', 'Scanning active ads across accounts (read-only).', null, async () => {
    try {
      await api('/api/rules/dry-run', { method: 'POST', body: '{}' });
      showLiveBanner(10, 'Rules Dry Run running across accounts...');
    } catch (e) { showErrorBanner(e.message); }
  });
}
async function triggerBudgetJob(apply) {
  await withBusyAction('rules_budget', apply ? 'Running Budget Raise...' : 'Budget Dry Run...', 'Scanning ad set spend vs budget.', null, async () => {
    try {
      await api(apply ? '/api/rules/budget/apply' : '/api/rules/budget/dry-run', { method: 'POST', body: '{}' });
      showLiveBanner(10, 'Budget scan running...');
    } catch (e) { showErrorBanner(e.message); }
  });
}
function ruleAcctStr(id) {
  const l = window.AcctMulti ? AcctMulti.list(id) : [document.getElementById(id)?.value || 'ALL'];
  if (!l.length || l.includes('ALL')) return 'ALL';
  return l.join(',');
}
function setRuleAcctMulti(id, val) {
  const arr = Array.isArray(val) ? val : String(val || 'ALL').split(/[,;\s+]+/);
  const list = arr.map(x => String(x || '').trim().toUpperCase()).filter(x => x && x !== 'ALL');
  if (window.AcctMulti) AcctMulti.set(id, list, true);
  else {
    const el = document.getElementById(id);
    if (el) el.value = list[0] || 'ALL';
  }
}
const RULE_DRAWER_ACCT_IDS = {
  autoApply: 'aaAccounts',
  budgetAuto: 'baAccounts',
  shopifyOrderScale: 'soAccounts',
  nightlyCut: 'ncAccounts',
  highSpendCut: 'hsAccounts',
  salesCut: 'scAccounts',
  pusherAuto: 'paAccounts'
};
const RULE_LABELS = {
  autoApply: 'Auto-Apply Pause/Unpause',
  budgetAuto: 'Budget Auto-Raise',
  shopifyOrderScale: 'Shopify Order Scale',
  nightlyCut: 'Nightly Spend Cut',
  highSpendCut: 'High-Spend Cut',
  salesCut: 'Sales Budget Cut',
  pusherAuto: 'Auto Ad Pusher'
};
async function saveAutoRuleAccounts(which, sourceId) {
  try {
    const accts = ruleAcctStr(sourceId || `ruleCardAcct-${which}`);
    setRuleAcctMulti(`ruleCardAcct-${which}`, accts);
    if (RULE_DRAWER_ACCT_IDS[which]) setRuleAcctMulti(RULE_DRAWER_ACCT_IDS[which], accts);
    if (which === 'pusherAuto') setRuleAcctMulti('pusherSchedAccounts', accts);
    await api('/api/rules/schedules', { method: 'PUT', body: JSON.stringify({ [which]: { accounts: accts } }) });
    await loadRulesState();
    showToast(`${RULE_LABELS[which] || which} accounts: ${accts}`, 'success');
  } catch (e) { showErrorBanner(e.message); }
}

function toggleAutoPanelSettings(which, force) {
  const targetId = which === 'hourlyCptScale' ? 'cptScaleSettingsPanel' : `ruleSettingsPanel-${which}`;
  const targetEl = document.getElementById(targetId);
  if (!targetEl) return;
  const wantOpen = typeof force === 'boolean' ? force : targetEl.classList.contains('hidden');
  document.querySelectorAll('.rule-settings-panel').forEach(p => p.classList.add('hidden'));
  if (wantOpen) targetEl.classList.remove('hidden');
}
function toggleCptScaleSettingsPanel(force) {
  toggleAutoPanelSettings('hourlyCptScale', force);
}
async function saveAutoApplyPanelSettings() {
  try {
    const sched = (STATE.rulesState && STATE.rulesState.schedules) || {};
    const curEnabled = !!(sched.autoApply && sched.autoApply.enabled);
    const intervalMin = Math.max(5, Math.min(180, Number(document.getElementById('aaIntervalMin')?.value) || 30));
    const accounts = ruleAcctStr('aaAccounts');
    setRuleAcctMulti('ruleCardAcct-autoApply', accounts);
    const curCfg = (STATE.rulesState && STATE.rulesState.config) || {};
    const config = {
      ...curCfg,
      accounts: 'all',
      states: document.getElementById('aaStates')?.value.trim() || 'all',
      noClickSpend: Number(document.getElementById('aaNoClickSpend')?.value ?? 25),
      noClickImpressions: Number(document.getElementById('aaNoClickImpr')?.value ?? 150),
      noSaleSpend: Number(document.getElementById('aaNoSaleSpend')?.value ?? 150),
      noSaleImpressions: Number(document.getElementById('aaNoSaleImpr')?.value ?? 1000),
      cpcKill: Number(document.getElementById('aaCpcKill')?.value ?? 25),
      cpcMax: Number(document.getElementById('aaCpcMax')?.value ?? 22),
      ctrMin: Number(document.getElementById('aaCtrMin')?.value ?? 1),
      minImprRates: Number(document.getElementById('aaMinImprRates')?.value ?? 150),
      cptMax: Number(document.getElementById('aaCptMax')?.value ?? 250),
      blockSize: Number(document.getElementById('aaBlockSize')?.value ?? 1000),
      salesGrace: Number(document.getElementById('aaSalesGrace')?.value ?? 500),
      unpauseCptMax: Number(document.getElementById('aaUnpauseCptMax')?.value ?? 260),
      unpauseCpcMax: Number(document.getElementById('aaUnpauseCpcMax')?.value ?? 45)
    };
    await Promise.all([
      api('/api/rules/schedules', { method: 'PUT', body: JSON.stringify({ autoApply: { enabled: curEnabled, intervalMin, accounts } }) }),
      api('/api/rules/config', { method: 'PUT', body: JSON.stringify({ config }) })
    ]);
    await loadRulesState();
    showToast('Auto-Apply Pause/Unpause settings saved!', 'success');
  } catch (e) { showErrorBanner(e.message); }
}
async function saveBudgetAutoPanelSettings() {
  try {
    const sched = (STATE.rulesState && STATE.rulesState.schedules) || {};
    const curEnabled = !!(sched.budgetAuto && sched.budgetAuto.enabled);
    const intervalMin = Math.max(5, Math.min(1440, Number(document.getElementById('baGapMin')?.value) || 30));
    const accounts = ruleAcctStr('baAccounts');
    setRuleAcctMulti('ruleCardAcct-budgetAuto', accounts);
    const curCfg = (STATE.rulesState && STATE.rulesState.config) || {};
    const config = {
      ...curCfg,
      budgetGapMinutes: intervalMin,
      budgetTriggerPct: Number(document.getElementById('baTrigPct')?.value ?? 80),
      budgetIncreasePct: Number(document.getElementById('baIncPct')?.value ?? 10)
    };
    const budgetAuto = {
      enabled: curEnabled,
      intervalMin,
      accounts,
      stepPerSaleRs: Math.max(50, Number(document.getElementById('baStepPerSaleRs')?.value) || 300),
      maxBudgetCapRs: Math.max(0, Number(document.getElementById('baMaxBudgetCapRs')?.value) || 0),
      minSales: Math.max(1, parseInt(document.getElementById('baMinSales')?.value || '1', 10) || 1)
    };
    await Promise.all([
      api('/api/rules/schedules', { method: 'PUT', body: JSON.stringify({ budgetAuto }) }),
      api('/api/rules/config', { method: 'PUT', body: JSON.stringify({ config }) })
    ]);
    await loadRulesState();
    showToast('Budget Auto-Raise settings saved!', 'success');
  } catch (e) { showErrorBanner(e.message); }
}
async function saveNightlyCutPanelSettings() {
  try {
    const sched = (STATE.rulesState && STATE.rulesState.schedules) || {};
    const curEnabled = !!(sched.nightlyCut && sched.nightlyCut.enabled);
    const tVal = document.getElementById('ncTime')?.value || '23:30';
    const m = tVal.match(/^(\d{1,2}):(\d{2})$/);
    const hour = m ? parseInt(m[1], 10) : 23;
    const minute = m ? parseInt(m[2], 10) : 30;
    const accounts = ruleAcctStr('ncAccounts');
    setRuleAcctMulti('ruleCardAcct-nightlyCut', accounts);
    await api('/api/rules/schedules', {
      method: 'PUT',
      body: JSON.stringify({
        nightlyCut: {
          enabled: curEnabled,
          hour,
          minute,
          accounts,
          targetSpendPct: Math.max(5, Math.min(200, Number(document.getElementById('ncTargetSpendPct')?.value) || 80)),
          minAgeDays: Math.max(0, parseInt(document.getElementById('ncMinAgeDays')?.value || '3', 10) || 0),
          floorRs: Math.max(100, Number(document.getElementById('ncFloorRs')?.value) || 300),
          datePreset: document.getElementById('ncDatePreset')?.value || 'today',
          skipAboveSpendRs: Math.max(0, Number(document.getElementById('ncSkipAboveSpendRs')?.value) || 0),
          skipCptMode: document.getElementById('ncSkipCptMode')?.value || 'none',
          skipCptRs: Math.max(0, Number(document.getElementById('ncSkipCptRs')?.value) || 0),
          skipCombineMode: document.getElementById('ncSkipCombineMode')?.value || 'or'
        }
      })
    });
    await loadRulesState();
    showToast('Nightly Spend Cut settings saved!', 'success');
  } catch (e) { showErrorBanner(e.message); }
}
async function saveHighSpendCutPanelSettings() {
  try {
    const sched = (STATE.rulesState && STATE.rulesState.schedules) || {};
    const curEnabled = !!(sched.highSpendCut && sched.highSpendCut.enabled);
    const tVal = document.getElementById('hsTime')?.value || '02:00';
    const m = tVal.match(/^(\d{1,2}):(\d{2})$/);
    const hour = m ? parseInt(m[1], 10) : 2;
    const minute = m ? parseInt(m[2], 10) : 0;
    const thresholdRs = Math.max(100, Number(document.getElementById('hsThresholdRs')?.value) || 5000);
    const cutPct = Math.max(5, Math.min(95, Number(document.getElementById('hsCutPct')?.value) || 40));
    const accounts = ruleAcctStr('hsAccounts');
    setRuleAcctMulti('ruleCardAcct-highSpendCut', accounts);
    const curCfg = (STATE.rulesState && STATE.rulesState.config) || {};
    await Promise.all([
      api('/api/rules/schedules', {
        method: 'PUT',
        body: JSON.stringify({
          highSpendCut: {
            enabled: curEnabled,
            hour,
            minute,
            accounts,
            thresholdRs,
            cutPct,
            floorRs: Math.max(100, Number(document.getElementById('hsFloorRs')?.value) || 300),
            datePreset: document.getElementById('hsDatePreset')?.value || 'yesterday'
          }
        })
      }),
      api('/api/rules/config', {
        method: 'PUT',
        body: JSON.stringify({ config: { ...curCfg, highSpendCutThreshold: thresholdRs, highSpendCutPct: cutPct } })
      })
    ]);
    await loadRulesState();
    showToast('High-Spend Cut settings saved!', 'success');
  } catch (e) { showErrorBanner(e.message); }
}
async function saveSalesCutPanelSettings() {
  try {
    const sched = (STATE.rulesState && STATE.rulesState.schedules) || {};
    const curEnabled = !!(sched.salesCut && sched.salesCut.enabled);
    const tVal = document.getElementById('scTime')?.value || '03:00';
    const m = tVal.match(/^(\d{1,2}):(\d{2})$/);
    const hour = m ? parseInt(m[1], 10) : 3;
    const minute = m ? parseInt(m[2], 10) : 0;
    const accounts = ruleAcctStr('scAccounts');
    setRuleAcctMulti('ruleCardAcct-salesCut', accounts);
    await api('/api/rules/schedules', {
      method: 'PUT',
      body: JSON.stringify({
        salesCut: {
          enabled: curEnabled,
          hour,
          minute,
          accounts,
          perOrderRs: Math.max(50, Number(document.getElementById('scPerOrderRs')?.value) || 300),
          floorRs: Math.max(100, Number(document.getElementById('scFloorRs')?.value) || 300),
          datePreset: document.getElementById('scDatePreset')?.value || 'yesterday'
        }
      })
    });
    await loadRulesState();
    showToast('Sales Budget Cut settings saved!', 'success');
  } catch (e) { showErrorBanner(e.message); }
}
async function savePusherAutoPanelSettings() {
  try {
    const sched = (STATE.rulesState && STATE.rulesState.schedules) || {};
    const curEnabled = !!(sched.pusherAuto && sched.pusherAuto.enabled);
    const accounts = ruleAcctStr('paAccounts');
    setRuleAcctMulti('ruleCardAcct-pusherAuto', accounts);
    setRuleAcctMulti('pusherSchedAccounts', accounts);
    await api('/api/rules/schedules', {
      method: 'PUT',
      body: JSON.stringify({
        pusherAuto: {
          enabled: curEnabled,
          mode: document.getElementById('paMode')?.value || 'hours',
          hours: document.getElementById('paHours')?.value || '0, 9, 14',
          intervalMin: Math.max(15, Number(document.getElementById('paIntervalMin')?.value) || 180),
          accounts,
          targetLiveAds: Math.max(1, Math.min(20, parseInt(document.getElementById('paTargetAds')?.value || '6', 10) || 6)),
          partnershipMode: document.getElementById('paPartnership')?.value || 'config'
        }
      })
    });
    await loadRulesState();
    showToast('Auto Ad Pusher settings saved!', 'success');
  } catch (e) { showErrorBanner(e.message); }
}
function readHourlyCptScaleFormPayload(enabled) {
  const accounts = ruleAcctStr('cptScaleAccounts');
  setRuleAcctMulti('ruleCardAcct-hourlyCptScale', accounts);
  return {
    enabled: !!enabled,
    intervalMin: Number(document.getElementById('cptScaleIntervalMin')?.value) || 60,
    startHour: Number(document.getElementById('cptScaleStartHour')?.value ?? 4),
    endHour: Number(document.getElementById('cptScaleEndHour')?.value ?? 21),
    morningStartHour: Number(document.getElementById('cptScaleMorningStartHour')?.value ?? 4),
    morningEndHour: Number(document.getElementById('cptScaleMorningEndHour')?.value ?? 12),
    cooldownMin: Number(document.getElementById('cptScaleCooldownMin')?.value) || 60,
    maxBudgetRs: Number(document.getElementById('cptScaleMaxBudgetRs')?.value) || 3500,
    maxCptRs: Number(document.getElementById('cptScaleMaxCptRs')?.value) || 300,
    lowCptRs: Number(document.getElementById('cptScaleLowCptRs')?.value ?? 200),
    minSales: Number(document.getElementById('cptScaleMinSales')?.value) || 1,
    requireNewSale: document.getElementById('cptScaleRequireNewSale') ? !!document.getElementById('cptScaleRequireNewSale').checked : true,
    morningBoostPct: Number(document.getElementById('cptScaleMorningBoostPct')?.value) || 15,
    dayBoostPct: Number(document.getElementById('cptScaleDayBoostPct')?.value) || 10,
    boostMode: document.getElementById('cptScaleBoostMode')?.value || 'both',
    morningMinSpendPct: Number(document.getElementById('cptScaleMorningMinSpendPct')?.value ?? 20),
    dayMinSpendPct: Number(document.getElementById('cptScaleDayMinSpendPct')?.value ?? 60),
    accounts
  };
}
async function saveHourlyCptScaleSettings() {
  try {
    const sched = (STATE.rulesState && STATE.rulesState.schedules) || {};
    const curEnabled = !!(sched.hourlyCptScale && sched.hourlyCptScale.enabled);
    await api('/api/rules/schedules', {
      method: 'PUT',
      body: JSON.stringify({ hourlyCptScale: readHourlyCptScaleFormPayload(curEnabled) })
    });
    await loadRulesState();
    showToast('Hourly CPT Scale settings saved!', 'success');
  } catch (e) { showErrorBanner(e.message); }
}
async function saveShopifyOrderScaleSettings() {
  try {
    const sched = (STATE.rulesState && STATE.rulesState.schedules) || {};
    const curEnabled = !!(sched.shopifyOrderScale && sched.shopifyOrderScale.enabled);
    const accounts = ruleAcctStr('soAccounts');
    setRuleAcctMulti('ruleCardAcct-shopifyOrderScale', accounts);
    await api('/api/rules/schedules', {
      method: 'PUT',
      body: JSON.stringify({
        shopifyOrderScale: {
          enabled: curEnabled,
          pollIntervalMin: Math.max(1, Math.min(60, Number(document.getElementById('soPollIntervalMin')?.value) || 5)),
          startHour: Number(document.getElementById('soStartHour')?.value ?? 12),
          endHour: Number(document.getElementById('soEndHour')?.value ?? 24),
          splitBudgetRs: Math.max(100, Number(document.getElementById('soSplitBudgetRs')?.value) || 1000),
          lowBoostPct: Math.max(1, Number(document.getElementById('soLowBoostPct')?.value) || 25),
          highBoostPct: Math.max(1, Number(document.getElementById('soHighBoostPct')?.value) || 15),
          maxBudgetCapRs: Math.max(300, Number(document.getElementById('soMaxBudgetCapRs')?.value) || 3500),
          cooldownMin: Math.max(0, Number(document.getElementById('soCooldownMin')?.value) || 0),
          maxCptRs: Math.max(0, Number(document.getElementById('soMaxCptRs')?.value) || 0),
          includeEarlierToday: document.getElementById('soIncludeEarlierToday') ? !!document.getElementById('soIncludeEarlierToday').checked : true,
          accounts
        }
      })
    });
    await loadRulesState();
    showToast('Shopify Order Scale settings saved!', 'success');
  } catch (e) { showErrorBanner(e.message); }
}
async function triggerShopifyOrderScaleJob(apply) {
  await withBusyAction('rules_shopify_scale', apply ? 'Running Shopify Order Scale...' : 'Shopify Order Scale Dry Run...', 'Checking Shopify orders (≤₹1k +25%, >₹1k +15%).', null, async () => {
    try {
      await api(apply ? '/api/rules/shopify-scale/apply' : '/api/rules/shopify-scale/dry-run', { method: 'POST', body: '{}' });
      showLiveBanner(10, 'Shopify Order Scale scan running...');
    } catch (e) { showErrorBanner(e.message); }
  });
}
async function triggerHourlyCptScaleJob(apply) {
  await withBusyAction('rules_cpt_scale', apply ? 'Running Hourly CPT Scale...' : 'Hourly CPT Scale Dry Run...', 'Checking CPT < target, time window & high-budget cap.', null, async () => {
    try {
      await api(apply ? '/api/rules/cpt-scale/apply' : '/api/rules/cpt-scale/dry-run', { method: 'POST', body: '{}' });
      showLiveBanner(10, 'Hourly CPT Scale scan running...');
    } catch (e) { showErrorBanner(e.message); }
  });
}
async function triggerNightlyJob(apply) {
  await withBusyAction('rules_nightly', apply ? 'Running 11:30 PM Cut...' : 'Nightly Cut Dry Run...', 'Checking under-spending ad sets.', null, async () => {
    try {
      await api(apply ? '/api/rules/nightly/apply' : '/api/rules/nightly/dry-run', { method: 'POST', body: '{}' });
      showLiveBanner(10, 'Nightly cut scan running...');
    } catch (e) { showErrorBanner(e.message); }
  });
}
async function triggerSalesCutJob(apply) {
  await withBusyAction('rules_salescut', apply ? 'Running Sales Budget Cut...' : 'Sales Cut Dry Run...', `Checking active budgets against YESTERDAY's spend & orders (${getYesterdayIstLabel()}).`, null, async () => {
    try {
      await api(apply ? '/api/rules/sales-cut/apply' : '/api/rules/sales-cut/dry-run', { method: 'POST', body: JSON.stringify({ datePreset: 'yesterday' }) });
      showLiveBanner(10, 'Sales budget cut scan running...');
    } catch (e) { showErrorBanner(e.message); }
  });
}
async function triggerHighSpendCutJob(apply) {
  await withBusyAction('rules_highspend', apply ? 'Applying High-Spend Cut...' : 'High-Spend Cut Dry Run...', 'Scanning previous day high-spend ad sets (> ₹5,000 → -40% cut).', null, async () => {
    try {
      await api(apply ? '/api/rules/high-spend/apply' : '/api/rules/high-spend/dry-run', { method: 'POST', body: JSON.stringify({ datePreset: 'yesterday' }) });
      showLiveBanner(10, 'High-Spend cut scan running...');
    } catch (e) { showErrorBanner(e.message); }
  });
}
async function refreshRulesDashboard() {
  await withBusyAction('rules_dash', 'Refreshing State Dashboard...', 'Fetching today’s active ad stats by state.', null, async () => {
    try {
      await api('/api/rules/dashboard/refresh', { method: 'POST', body: '{}' });
      showLiveBanner(10, 'Refreshing State Dashboard...');
    } catch (e) { showErrorBanner(e.message); }
  });
}
async function stopRulesJob() { await api('/api/rules/stop', { method: 'POST', body: '{}' }).catch(e => showErrorBanner(e.message)); }

function confirmRulesAction(action) {
  STATE.pendingRulesAction = action;
  document.getElementById('rulesConfirmTitle').textContent = action === 'apply_now' ? 'Apply Rules Live NOW?' : 'Apply Ticked Suggestions?';
  document.getElementById('rulesConfirmText').textContent = action === 'apply_now'
    ? 'This will pause weak ads and unpause recovering ads across active Meta accounts.'
    : `Apply ${STATE.selectedSugUids.size} selected suggestion(s) on Meta.`;
  document.getElementById('modalRulesConfirm').classList.remove('hidden');
}

async function executeConfirmedRulesAction() {
  closeModal('modalRulesConfirm');
  try {
    if (STATE.pendingRulesAction === 'apply_now') {
      await api('/api/rules/apply-now', { method: 'POST', body: '{}' });
    } else {
      await api('/api/rules/apply-selected', { method: 'POST', body: JSON.stringify({ uids: Array.from(STATE.selectedSugUids) }) });
    }
  } catch (e) { showErrorBanner(e.message); }
}

async function toggleRulesSchedule(which) {
  try {
    const sched = (STATE.rulesState && STATE.rulesState.schedules) || {};
    const cur = sched[which] && sched[which].enabled;
    const payload = {};
    const parseHm = (id, dh, dm) => {
      const val = document.getElementById(id)?.value || '';
      const m = val.match(/^(\d{1,2}):(\d{2})$/);
      return m ? { hour: parseInt(m[1], 10), minute: parseInt(m[2], 10) } : { hour: dh, minute: dm };
    };
    if (which === 'autoApply') payload.autoApply = { enabled: !cur, intervalMin: Number(document.getElementById('schedIntervalMin').value) || 30, accounts: ruleAcctStr('ruleCardAcct-autoApply') };
    if (which === 'budgetAuto') payload.budgetAuto = { enabled: !cur, intervalMin: Number(document.getElementById('baGapMin')?.value) || (sched.budgetAuto && sched.budgetAuto.intervalMin) || 30, accounts: ruleAcctStr('ruleCardAcct-budgetAuto') };
    if (which === 'shopifyOrderScale') payload.shopifyOrderScale = { enabled: !cur, accounts: ruleAcctStr('ruleCardAcct-shopifyOrderScale') };
    if (which === 'nightlyCut') payload.nightlyCut = { enabled: !cur, ...parseHm('schedNightlyTime', 23, 30), accounts: ruleAcctStr('ruleCardAcct-nightlyCut') };
    if (which === 'salesCut') payload.salesCut = { enabled: !cur, ...parseHm('schedSalesCutTime', 3, 0), accounts: ruleAcctStr('ruleCardAcct-salesCut') };
    if (which === 'highSpendCut') payload.highSpendCut = { enabled: !cur, ...parseHm('schedHighSpendTime', 2, 0), accounts: ruleAcctStr('ruleCardAcct-highSpendCut') };
    await api('/api/rules/schedules', { method: 'PUT', body: JSON.stringify(payload) });
    await loadRulesState();
  } catch (e) { showErrorBanner(e.message); }
}

async function saveScheduleTime(which, hhmm) {
  const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return;
  try {
    const sched = (STATE.rulesState && STATE.rulesState.schedules) || {};
    const cur = !!(sched[which] && sched[which].enabled);
    const payload = { [which]: { enabled: cur, hour: parseInt(m[1], 10), minute: parseInt(m[2], 10) } };
    await api('/api/rules/schedules', { method: 'PUT', body: JSON.stringify(payload) });
    await loadRulesState();
    showToast(`Schedule time saved (${hhmm} IST).`, 'success');
  } catch (e) { showErrorBanner(e.message); }
}

function onPusherSchedModeChange() {
  const mode = document.getElementById('pusherSchedMode')?.value || 'hours';
  const hEl = document.getElementById('pusherSchedHours');
  const iEl = document.getElementById('pusherSchedIntervalMin');
  if (hEl) hEl.classList.toggle('hidden', mode !== 'hours');
  if (iEl) iEl.classList.toggle('hidden', mode !== 'interval');
  const tEl = document.getElementById('pusherSlotsWrap');
  if (tEl) tEl.classList.toggle('hidden', mode !== 'hours');
}

// ── Auto-Push timer table: one row per time, each with its own number of ads ──
function pusherHourLabel(h) {
  const n = parseInt(h, 10);
  const ampm = n < 12 ? 'AM' : 'PM';
  const h12 = n % 12 === 0 ? 12 : n % 12;
  return `${String(n).padStart(2, '0')}:00 (${h12} ${ampm})`;
}
function pusherSlotRowHtml(hour, ads) {
  const opts = Array.from({ length: 24 }, (_, h) => `<option value="${h}" ${h === hour ? 'selected' : ''}>${pusherHourLabel(h)}</option>`).join('');
  return `<tr class="border-t border-slate-100 pusher-slot-row">
    <td class="px-2 py-1"><select class="pusher-slot-hour rounded-md border border-slate-300 bg-white px-1.5 py-0.5 font-semibold admin-lockable">${opts}</select></td>
    <td class="px-2 py-1"><input class="pusher-slot-ads w-16 rounded-md border border-violet-300 px-1.5 py-0.5 font-bold text-center admin-lockable" type="number" min="1" max="20" value="${ads}" /></td>
    <td class="px-2 py-1 text-right"><button type="button" onclick="this.closest('tr').remove()" class="px-1.5 py-0.5 rounded text-rose-600 hover:bg-rose-50 font-bold admin-lockable" title="Remove this time">✕</button></td>
  </tr>`;
}
function renderPusherSlotsTable(sched) {
  const body = document.getElementById('pusherSlotsBody');
  if (!body) return;
  const hrs = Array.isArray(sched.hours) && sched.hours.length ? sched.hours.map(h => parseInt(h, 10)) : [0, 9, 14];
  const def = parseInt(sched.targetLiveAds, 10) || 6;
  body.innerHTML = hrs.map(h => pusherSlotRowHtml(h, parseInt((sched.slotAds || {})[String(h)], 10) || def)).join('');
}
function addPusherSlotRow() {
  const body = document.getElementById('pusherSlotsBody');
  if (!body) return;
  const used = new Set(readPusherSlots().map(s => s.hour));
  let h = 12; while (used.has(h) && h < 23) h++;
  const def = parseInt(document.getElementById('pusherSchedTargetAds')?.value, 10) || 6;
  body.insertAdjacentHTML('beforeend', pusherSlotRowHtml(h, def));
}
function readPusherSlots() {
  const def = parseInt(document.getElementById('pusherSchedTargetAds')?.value, 10) || 6;
  const seen = new Map();
  document.querySelectorAll('#pusherSlotsBody .pusher-slot-row').forEach(tr => {
    const hour = parseInt(tr.querySelector('.pusher-slot-hour')?.value, 10);
    const ads = Math.max(1, Math.min(20, parseInt(tr.querySelector('.pusher-slot-ads')?.value, 10) || def));
    if (Number.isInteger(hour)) seen.set(hour, ads); // same time twice → last row wins
  });
  return Array.from(seen, ([hour, ads]) => ({ hour, ads })).sort((a, b) => a.hour - b.hour);
}

function buildPusherSchedulePayload(enabledOverride = null) {
  const cur = (STATE.rulesState && STATE.rulesState.schedules && STATE.rulesState.schedules.pusherAuto) || {};
  const slots = readPusherSlots();
  return {
    enabled: enabledOverride !== null ? !!enabledOverride : !!cur.enabled,
    mode: document.getElementById('pusherSchedMode')?.value || 'hours',
    hours: slots.length ? slots.map(s => s.hour).join(', ') : (document.getElementById('pusherSchedHours')?.value || '0, 9, 14'),
    slots,
    intervalMin: Number(document.getElementById('pusherSchedIntervalMin')?.value) || 180,
    accounts: ruleAcctStr('pusherSchedAccounts'),
    targetLiveAds: Math.max(1, Math.min(20, parseInt(document.getElementById('pusherSchedTargetAds')?.value, 10) || 6)),
    partnershipMode: document.getElementById('pusherPartnershipMode')?.value || 'config'
  };
}

async function togglePusherAutoSchedule() {
  try {
    const cur = !!(STATE.rulesState && STATE.rulesState.schedules && STATE.rulesState.schedules.pusherAuto && STATE.rulesState.schedules.pusherAuto.enabled);
    await api('/api/rules/schedules', { method: 'PUT', body: JSON.stringify({ pusherAuto: buildPusherSchedulePayload(!cur) }) });
    await loadRulesState();
    showToast(`Auto Ad Pusher Timer turned ${!cur ? 'ON' : 'OFF'}.`, !cur ? 'success' : 'info');
  } catch (e) { showErrorBanner(e.message); }
}

async function savePusherSchedule() {
  try {
    await api('/api/rules/schedules', { method: 'PUT', body: JSON.stringify({ pusherAuto: buildPusherSchedulePayload(null) }) });
    await loadRulesState();
    const p = buildPusherSchedulePayload(null);
    showToast(p.mode === 'interval' ? `Auto Ad Pusher saved — ${p.targetLiveAds} ads per ad set.` : `Auto Ad Pusher saved — ${p.slots.map(s => `${s.hour}:00 → ${s.ads} ads`).join(', ')}`, 'success');
  } catch (e) { showErrorBanner(e.message); }
}

async function runAutoPusherDryRun() {
  const cfg = { ...buildPusherSchedulePayload(null), dryRun: true };
  await withBusyAction('pusher_auto_dry', 'Auto Ad Pusher Dry Run...', `Scanning ${cfg.accounts} — nothing will be created on Meta.`, null, async () => {
    try {
      const res = await api('/api/pusher/auto-run', { method: 'POST', body: JSON.stringify(cfg) });
      STATE.activePusherJobId = (res && res.jobId) || null;
      appendLog('Auto-Push DRY RUN started — results go to Logs › Auto-Push Timer.', 'info');
      showLiveBanner(15, `Auto-Push Dry Run (${cfg.accounts})...`);
    } catch (e) { showErrorBanner(e.message); }
  });
}

async function runAutoPusherManual() {
  const cfg = buildPusherSchedulePayload(null);
  const modeLabel = cfg.partnershipMode === 'config'
    ? 'Account Config'
    : (cfg.partnershipMode === 'block' ? 'Own Page Only' : 'Template Mode');
  await withBusyAction('pusher_auto_manual', 'Running Auto Ad Pusher...', `Scanning ${cfg.accounts} & pushing creatives (${modeLabel}).`, null, async () => {
    try {
      const res = await api('/api/pusher/auto-run', { method: 'POST', body: JSON.stringify(cfg) });
      STATE.activePusherJobId = (res && res.jobId) || null;
      appendLog(`Manual Auto-Push cycle started (${modeLabel})...`, 'info');
      showLiveBanner(15, `Running Auto Ad Pusher (${cfg.accounts})...`);
      renderApplyBannerProgress('pusherApplyStatusBanner', `Auto-Push scanning ${cfg.accounts} (Target ${cfg.targetLiveAds} live ads, ${modeLabel})...`);
    } catch (e) { showErrorBanner(e.message); }
  });
}

async function saveRulesConfig() {
  try {
    const config = {
      accounts: document.getElementById('cfgAccounts').value.trim() || 'all',
      states: document.getElementById('cfgStates').value.trim() || 'all',
      realOrder: document.getElementById('cfgRealOrder').value.trim() || 'real purchase, real order',
      noClickSpend: Number(document.getElementById('cfgNoClickSpend').value),
      noClickImpressions: Number(document.getElementById('cfgNoClickImpr').value),
      noSaleSpend: Number(document.getElementById('cfgNoSaleSpend').value),
      noSaleImpressions: Number(document.getElementById('cfgNoSaleImpr').value),
      cpcKill: Number(document.getElementById('cfgCpcKill').value),
      cptMax: Number(document.getElementById('cfgCptMax').value),
      budgetTriggerPct: Number(document.getElementById('cfgBudgetTrig').value),
      budgetIncreasePct: Number(document.getElementById('cfgBudgetInc').value),
      budgetGapMinutes: Number(document.getElementById('cfgBudgetGapMin')?.value) || 30,
      highSpendCutThreshold: Number(document.getElementById('cfgHighSpendThreshold')?.value) || 5000,
      highSpendCutPct: Number(document.getElementById('cfgHighSpendCutPct')?.value) || 40,
      minImprRates: Number(document.getElementById('cfgMinImprRates').value),
      ctrMin: Number(document.getElementById('cfgCtrMin').value),
      cpcMax: Number(document.getElementById('cfgCpcMax').value),
      blockSize: Number(document.getElementById('cfgBlockSize').value),
      salesGrace: Number(document.getElementById('cfgSalesGrace').value),
      unpauseCpcMax: Number(document.getElementById('cfgUnpauseCpcMax').value),
      unpauseCptMax: Number(document.getElementById('cfgUnpauseCptMax').value)
    };
    await api('/api/rules/config', { method: 'PUT', body: JSON.stringify({ config }) });
    await loadRulesState();
    showToast('Rules Control Panel saved!', 'success');
    appendLog('Rules Control Panel settings saved.', 'success');
  } catch (e) { showErrorBanner(e.message); }
}

async function resetRulesConfigDefaults() {
  try {
    await api('/api/rules/config', { method: 'PUT', body: JSON.stringify({ reset: true }) });
    await loadRulesState();
    showToast('Rules reset to defaults.', 'info');
  } catch (e) { showErrorBanner(e.message); }
}

async function saveHourlyBudgetConfig() {
  try {
    const arr = [];
    for (let h = 0; h < 24; h++) {
      const t = document.getElementById(`hrTrig_${h}`).value;
      const i = document.getElementById(`hrInc_${h}`).value;
      arr.push({ hour: h, triggerPct: t === '' ? null : Number(t), increasePct: i === '' ? null : Number(i) });
    }
    await api('/api/rules/budget-config', { method: 'PUT', body: JSON.stringify({ hourlyBudgetConfig: arr }) });
    await loadRulesState();
    showToast('24h Budget Schedule saved!', 'success');
    appendLog('24h Budget Schedule saved.', 'success');
  } catch (e) { showErrorBanner(e.message); }
}

async function fetchCustomConversions() {
  try {
    const res = await api('/api/rules/conversions');
    document.getElementById('rulesConversionsContainer').innerHTML = (res.conversions || []).map(c =>
      `<div class="p-2 rounded-lg bg-slate-50 border border-slate-200 flex justify-between"><span><strong>${esc(c.account)}</strong> · ${esc(c.name)}</span><code class="text-[10px]">${esc(c.actionType)}</code></div>`
    ).join('');
  } catch (e) { showErrorBanner(e.message); }
}

async function resetRulesStoredState() {
  try {
    await api('/api/rules/reset-state', { method: 'POST', body: '{}' });
    await loadRulesState();
    appendLog('Rules cooldown & pause-tracking state reset.', 'info');
  } catch (e) { showErrorBanner(e.message); }
}

// ══════════════════════════════════════════════════════════════════════════════
// SETTINGS MODAL (ACCOUNTS, LOCATIONS, IGs & TEXTS, TEAM & API LIMITS)
// ══════════════════════════════════════════════════════════════════════════════
function openSettingsModal(tab = 'accounts') {
  document.getElementById('settingsModal').classList.remove('hidden');
  switchSettingsTab(tab);
}

function closeSettingsModal() {
  document.getElementById('settingsModal').classList.add('hidden');
}

function switchSettingsTab(tab) {
  ['accounts', 'locations', 'library', 'shopify', 'team'].forEach(t => {
    const v = document.getElementById(`setView-${t}`);
    const b = document.getElementById(`setTabBtn-${t}`);
    if (v) v.classList.toggle('hidden', t !== tab);
    if (b) {
      b.className = t === tab
        ? 'px-3 py-1 rounded-lg bg-white text-slate-900 shadow-sm'
        : 'px-3 py-1 rounded-lg text-slate-600';
    }
  });
  if (tab === 'accounts') renderAccountsGrid();
  if (tab === 'locations') renderLocationsView();
  if (tab === 'library') renderLibraryView();
  if (tab === 'shopify') loadShopifySettings();
  if (tab === 'team') { loadTeamAndLimitsSettings(); loadMediaCacheStats(); }
  renderUserAdminBadge();
}

async function loadShopifySettings() {
  try {
    const res = await api('/api/shopify/config');
    const c = (res && res.shopify) || {};
    const domEl = document.getElementById('shopifyDomainInput');
    const cidEl = document.getElementById('shopifyClientIdInput');
    const secEl = document.getElementById('shopifyClientSecretInput');
    const excEl = document.getElementById('shopifyExcludeCancelledInput');
    const enEl = document.getElementById('shopifyEnabledInput');
    const badgeEl = document.getElementById('shopifyStatusBadge');
    const resEl = document.getElementById('shopifyTestResult');
    if (domEl) domEl.value = c.shopDomain || '';
    if (cidEl) cidEl.value = c.clientId || '';
    if (secEl) {
      secEl.value = '';
      secEl.placeholder = c.hasClientSecret ? `Saved (${c.clientSecretMasked}) — leave blank to keep` : 'shpss_...';
    }
    if (excEl) excEl.checked = c.excludeCancelled !== false;
    if (enEl) enEl.checked = c.enabled !== false;
    if (badgeEl) {
      badgeEl.className = c.configured
        ? 'px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800'
        : 'px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-100 text-slate-600';
      badgeEl.textContent = c.configured ? `Connected (${c.shopDomain})` : 'Not configured';
    }
    if (resEl) resEl.textContent = '';
  } catch (e) {
    showErrorBanner(e.message);
  }
}

async function saveShopifySettings() {
  const shopDomain = (document.getElementById('shopifyDomainInput')?.value || '').trim();
  const clientId = (document.getElementById('shopifyClientIdInput')?.value || '').trim();
  const clientSecret = (document.getElementById('shopifyClientSecretInput')?.value || '').trim();
  const excludeCancelled = !!document.getElementById('shopifyExcludeCancelledInput')?.checked;
  const enabled = !!document.getElementById('shopifyEnabledInput')?.checked;
  const resEl = document.getElementById('shopifyTestResult');
  const btn = document.getElementById('btnSaveShopify');
  if (btn) { btn.disabled = true; btn.textContent = 'Connecting...'; }
  try {
    const out = await api('/api/shopify/config', {
      method: 'POST',
      body: JSON.stringify({ shopDomain, clientId, clientSecret, excludeCancelled, enabled })
    });
    await loadShopifySettings();
    if (out.test && out.test.ok) {
      if (resEl) {
        resEl.className = 'text-[11px] font-semibold text-emerald-700';
        resEl.textContent = `✓ Connected! Today: ${out.test.totalOrdersToday} orders · ${out.test.totalUnitsToday} units (Latest ${out.test.latestOrderName || '-'})`;
      }
      showToast('Shopify connected & synced!', 'success');
    } else if (out.testError) {
      if (resEl) {
        resEl.className = 'text-[11px] font-semibold text-rose-700';
        resEl.textContent = `Saved, but connection check failed: ${out.testError}`;
      }
      showErrorBanner(out.testError);
    } else {
      showToast('Shopify settings saved.', 'success');
    }
  } catch (e) {
    showErrorBanner(e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Save & Connect Shopify'; }
  }
}

async function testShopifySettings() {
  const resEl = document.getElementById('shopifyTestResult');
  const btn = document.getElementById('btnTestShopify');
  if (btn) { btn.disabled = true; btn.textContent = 'Testing...'; }
  try {
    const out = await api('/api/shopify/test', { method: 'POST', body: '{}' });
    if (resEl) {
      resEl.className = 'text-[11px] font-semibold text-emerald-700';
      resEl.textContent = `✓ Live Today: ${out.totalOrdersToday} orders · ${out.totalUnitsToday} units · ₹${Number(out.totalRevenueToday || 0).toLocaleString()} (Latest ${out.latestOrderName || '-'})`;
    }
    showToast(`Shopify Today: ${out.totalUnitsToday} units across ${out.totalOrdersToday} orders`, 'success');
  } catch (e) {
    if (resEl) {
      resEl.className = 'text-[11px] font-semibold text-rose-700';
      resEl.textContent = `✗ ${e.message}`;
    }
    showErrorBanner(e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Test Today Orders'; }
  }
}

async function loadMediaCacheStats() {
  const el = document.getElementById('settingsMediaCacheStats');
  if (!el) return;
  try {
    const res = await api('/api/media-cache/stats');
    const s = res.stats || {};
    el.textContent = `Tier-1 Disk Temp: ${s.tier1Files || 0} file(s) (${s.tier1Mb || 0}/${s.tier1MaxMb || 350} MB, ${s.tier1TtlHours || 3}h TTL) · Tier-2 Evergreen Hash Cache: ${s.tier2Entries || 0}/${s.tier2MaxEntries || 20000} entries (${s.tier2Kb || 0} KB, auto-pruned if unused > ${s.tier2UnusedDays || 21}d)`;
  } catch (e) {
    el.textContent = `Cache stats unavailable: ${e.message}`;
  }
}

async function clearMediaCacheNow() {
  if (!confirm('Clear Tier-1 temp files & Tier-2 evergreen Meta image/video hashes? Next launch will re-upload fresh hashes once per account.')) return;
  try {
    const res = await api('/api/media-cache/clear', { method: 'POST', body: '{}' });
    const c = res.cleared || {};
    showToast(`Cleared ${c.tempFiles || 0} temp file(s) & ${c.assetEntries || 0} cached hash(es).`, 'success');
    await loadMediaCacheStats();
  } catch (e) { showErrorBanner(e.message); }
}

function renderAccountsGrid() {
  document.getElementById('accountsGrid').innerHTML = STATE.accounts.map(a => {
    const h = a.health;
    const badgeCls = h && h.ok
      ? 'bg-emerald-100 text-emerald-700'
      : (h ? 'bg-rose-100 text-rose-700' : 'bg-slate-100 text-slate-600');
    const badgeTxt = h ? (h.ok ? (h.accountStatus || 'ACTIVE') : (h.status || 'ERROR')) : 'Unchecked';
    const partnerOn = (a.partner === 'always_on' || a.partner === true || String(a.partner || '').toLowerCase() === 'on');
    const pBadgeCls = partnerOn
      ? 'bg-emerald-50 border-emerald-300 text-emerald-700'
      : 'bg-slate-100 border-slate-300 text-slate-600';
    const pBadgeTxt = partnerOn ? 'Partnership ON' : 'Partnership OFF';
    const isDesc = String(a.driveOrder || 'asc').toLowerCase() === 'desc';
    const dBadgeCls = isDesc
      ? 'bg-indigo-50 border-indigo-300 text-indigo-800 hover:bg-indigo-100'
      : 'bg-blue-50 border-blue-200 text-[#1877F2] hover:bg-blue-100';
    const dBadgeTxt = isDesc ? '↓ Bottom→Top (N→1)' : '↑ Top→Bottom (1→N)';
    return `
      <div class="rounded-2xl border border-slate-200 p-4 space-y-2 text-xs">
        <div class="flex items-center justify-between">
          <span class="font-bold text-sm text-slate-900">${esc(a.name)}${h && h.metaName && h.metaName !== a.name ? ` <span class="text-xs font-normal text-slate-500">(${esc(h.metaName)})</span>` : ''}</span>
          <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${badgeCls}">${esc(badgeTxt)}</span>
        </div>
        <p class="text-slate-500">ID: ${esc(a.id)} · Pixel: ${esc(a.pixel || 'Auto')}</p>
        <p class="text-slate-500 truncate">Page: ${esc(a.page)} · IG: ${esc(a.ig || 'None')}</p>
        <p class="text-[11px] text-slate-500 truncate">AT URL: <span class="text-slate-700 font-medium">${esc(a.destUrl || 'Default')}</span></p>
        <p class="text-[11px] text-slate-500 truncate">MT URL: <span class="${a.mtDestUrl ? 'text-amber-700 font-semibold' : 'text-slate-400'}">${esc(a.mtDestUrl || '(Uses AT URL)')}</span></p>
        <p class="text-[11px] text-slate-400 truncate">Token: ${esc(a.tokenPreview || 'Missing')}</p>
        <div class="flex items-center justify-between gap-2 pt-0.5">
          <span class="px-2 py-0.5 rounded-md border text-[10px] font-bold ${pBadgeCls}">${esc(pBadgeTxt)}</span>
          <label class="inline-flex items-center gap-1.5 cursor-pointer select-none" title="Partnership Ad ON/OFF across Launch, Ad Pusher &amp; Relaunch">
            <span class="text-[10px] font-bold ${partnerOn ? 'text-[#1877F2]' : 'text-slate-400'}">${partnerOn ? 'ON' : 'OFF'}</span>
            <input type="checkbox" ${partnerOn ? 'checked' : ''} onchange="toggleAccountPartner('${esc(a.name)}', this.checked ? 'always_on' : 'off')" class="sr-only peer admin-lockable" />
            <div class="relative w-9 h-5 bg-slate-300 peer-checked:bg-[#1877F2] peer-disabled:opacity-50 peer-disabled:cursor-not-allowed rounded-full transition-colors after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:after:translate-x-4"></div>
          </label>
        </div>
        <div class="flex items-center justify-between gap-2">
          <button type="button" onclick="toggleAccountDriveOrder('${esc(a.name)}')" class="w-full px-2 py-1 rounded-lg border text-[11px] font-bold ${dBadgeCls} admin-lockable" title="Click to toggle Drive creative push direction for ${esc(a.name)}">
            Drive Order: ${dBadgeTxt}
          </button>
        </div>
        ${h && !h.ok && h.message ? `<p class="text-[11px] text-rose-600 font-medium break-words">${esc(h.message)}</p>` : ''}
        <div class="flex gap-2 pt-1">
          <button onclick="verifyOneAccount('${esc(a.name)}')" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 font-semibold">Verify</button>
          <button onclick="openEditAccountModal('${esc(a.name)}')" class="px-2.5 py-1 rounded-lg bg-blue-50 text-[#1877F2] hover:bg-blue-100 font-semibold admin-lockable">Edit</button>
        </div>
      </div>`;
  }).join('');
  renderAllDriveOrderPills();
  renderUserAdminBadge();
}

function renderDriveOrderPillsInto(containerId) {
  const el = document.getElementById(containerId);
  if (!el) return;
  const selSet = STATE.driveOrderSelectedAccts || (STATE.driveOrderSelectedAccts = new Set());
  el.innerHTML = (STATE.accounts || []).map((a, idx) => {
    const isDesc = String(a.driveOrder || 'asc').toLowerCase() === 'desc';
    const isChecked = selSet.has(a.name);
    const pillCls = isDesc
      ? 'bg-indigo-50 border-indigo-300 text-indigo-900'
      : 'bg-blue-50 border-blue-200 text-blue-900';
    return `
      <div class="inline-flex items-center gap-1 rounded-xl border px-2 py-1 text-[11px] font-bold ${pillCls}">
        <input type="checkbox" ${isChecked ? 'checked' : ''} onchange="toggleDriveOrderPick('${esc(a.name)}', this.checked)" title="Check to include ${esc(a.name)} in bulk assignment" class="rounded border-slate-400 cursor-pointer admin-lockable" />
        <button type="button" onclick="toggleAccountDriveOrder('${esc(a.name)}')" class="inline-flex items-center gap-1 hover:underline admin-lockable" title="#${idx + 1} ${esc(a.name)} — Click to toggle Top→Bottom vs Bottom→Top">
          <span class="text-slate-500 font-normal">#${idx + 1}</span>
          <span>${esc(a.name)}</span>
          <span>${isDesc ? '↓ N→1' : '↑ 1→N'}</span>
        </button>
      </div>`;
  }).join('');
}

function renderAllDriveOrderPills() {
  renderDriveOrderPillsInto('settingsDriveOrderPills');
  renderDriveOrderPillsInto('pusherDriveOrderPills');
  const memBadge = document.getElementById('driveMemoryBadge');
  if (memBadge) {
    const dm = STATE.driveMemory || {};
    const adsets = Object.keys(dm).length;
    const totalNums = Object.values(dm).reduce((sum, entry) => {
      if (!entry || !entry.byKey) return sum;
      return sum + Object.values(entry.byKey).reduce((s2, rec) => s2 + (Array.isArray(rec.pushedNums) ? rec.pushedNums.length : 0), 0);
    }, 0);
    memBadge.textContent = `Memory: ${adsets} ad set${adsets === 1 ? '' : 's'} · ${totalNums} numbers tracked`;
  }
}

function toggleDriveOrderPick(name, checked) {
  if (!STATE.driveOrderSelectedAccts) STATE.driveOrderSelectedAccts = new Set();
  if (checked) STATE.driveOrderSelectedAccts.add(name);
  else STATE.driveOrderSelectedAccts.delete(name);
  renderAllDriveOrderPills();
}

async function toggleAccountDriveOrder(name) {
  const cur = (STATE.accountMap[name]?.driveOrder || 'asc').toLowerCase();
  const next = cur === 'desc' ? 'asc' : 'desc';
  try {
    const res = await api('/api/accounts/drive-order', {
      method: 'POST',
      body: JSON.stringify({ name, driveOrder: next })
    });
    if (res && Array.isArray(res.accounts)) {
      STATE.accounts = res.accounts;
      STATE.accountMap = Object.fromEntries(res.accounts.map(a => [a.name, a]));
    }
    renderAccountsGrid();
    renderAllDriveOrderPills();
    showToast(`${name} Drive Order → ${next === 'desc' ? 'Bottom→Top (N→1)' : 'Top→Bottom (1→N)'}`, 'success');
  } catch (e) { showErrorBanner(e.message); }
}

async function applyBulkDriveOrder(dir) {
  const picked = Array.from(STATE.driveOrderSelectedAccts || []);
  const targets = picked.length ? picked : (STATE.accounts || []).map(a => a.name);
  const payload = dir === 'desc' ? { descAccounts: targets } : { ascAccounts: targets };
  try {
    const res = await api('/api/accounts/drive-order', { method: 'POST', body: JSON.stringify(payload) });
    if (res && Array.isArray(res.accounts)) {
      STATE.accounts = res.accounts;
      STATE.accountMap = Object.fromEntries(res.accounts.map(a => [a.name, a]));
    }
    renderAccountsGrid();
    renderAllDriveOrderPills();
    showToast(`${picked.length ? picked.join(', ') : 'All accounts'} → ${dir === 'desc' ? 'Bottom→Top (N→1)' : 'Top→Bottom (1→N)'}`, 'success');
  } catch (e) { showErrorBanner(e.message); }
}

async function applyInverseBulkDriveOrder(checkedDir = 'asc') {
  const picked = new Set(Array.from(STATE.driveOrderSelectedAccts || []));
  if (!picked.size) return showToast('Check one or more accounts first (e.g. #1, #3, #5).', 'warn');
  const all = (STATE.accounts || []).map(a => a.name);
  const checkedList = all.filter(n => picked.has(n));
  const restList = all.filter(n => !picked.has(n));
  const payload = checkedDir === 'desc'
    ? { descAccounts: checkedList, ascAccounts: restList }
    : { ascAccounts: checkedList, descAccounts: restList };
  try {
    const res = await api('/api/accounts/drive-order', { method: 'POST', body: JSON.stringify(payload) });
    if (res && Array.isArray(res.accounts)) {
      STATE.accounts = res.accounts;
      STATE.accountMap = Object.fromEntries(res.accounts.map(a => [a.name, a]));
    }
    renderAccountsGrid();
    renderAllDriveOrderPills();
    showToast(`Set ${checkedList.join(', ')} → ↑ 1→N, and ${restList.join(', ') || 'none'} → ↓ N→1`, 'success');
  } catch (e) { showErrorBanner(e.message); }
}

async function resetAllDriveMemoryPrompt() {
  if (!confirm('Clear ALL Drive creative push memory across every ad set? Next push will only skip currently LIVE ads on Meta.')) return;
  try {
    await api('/api/drive/memory/reset', { method: 'POST', body: JSON.stringify({ all: true }) });
    STATE.driveMemory = {};
    renderAllDriveOrderPills();
    showToast('Drive push memory cleared.', 'success');
  } catch (e) { showErrorBanner(e.message); }
}

async function toggleAccountPartner(name, partner) {
  try {
    const res = await api('/api/accounts/partner', { method: 'POST', body: JSON.stringify({ name, partner }) });
    if (res && Array.isArray(res.accounts)) {
      STATE.accounts = res.accounts;
      STATE.accountMap = Object.fromEntries(res.accounts.map(a => [a.name, a]));
      renderAccountsGrid();
    } else {
      await refreshBootstrapQuiet();
      renderAccountsGrid();
    }
    const isOn = (partner === 'always_on' || partner === true || String(partner || '').toLowerCase() === 'on');
    showToast(`${name} Partnership set to ${isOn ? 'ON' : 'OFF'}.`, 'success');
  } catch (e) { showErrorBanner(e.message); }
}

async function verifyOneAccount(name) {
  await withBusyAction(`verify_${name}`, `Verifying ${name}...`, 'Checking Meta account status, Pixels, Page & Value Rules.', null, async () => {
    try {
      const res = await api('/api/accounts/verify', { method: 'POST', body: JSON.stringify({ name }) });
      STATE.accounts = res.accounts || STATE.accounts;
      STATE.accountMap = {};
      STATE.accounts.forEach(a => { STATE.accountMap[a.name] = a; });
      renderAccountsGrid();
      refreshTeamStatusQuiet();
      if (res.health && res.health.ok) {
        showToast(`${name} verified (${res.health.metaName} · ${res.health.accountStatus})`, 'success');
      } else {
        showToast(`${name} verify failed: ${(res.health && res.health.message) || 'Check token'}`, 'error');
      }
    } catch (e) { showErrorBanner(e.message); }
  });
}

async function verifyAllAccounts() {
  await withBusyAction('verify_all_accts', 'Verifying All 8 Accounts...', 'Checking Pixels, Pages, IG & Value Rules.', 'btnVerifyAllAccts', async () => {
    try {
      const res = await api('/api/accounts/verify', { method: 'POST', body: '{}' });
      STATE.accounts = res.accounts || STATE.accounts;
      STATE.accountMap = {};
      STATE.accounts.forEach(a => { STATE.accountMap[a.name] = a; });
      renderAccountsGrid();
      refreshTeamStatusQuiet();
      const okCnt = (res.results || []).filter(r => r && r.ok).length;
      showToast(`Verified ${okCnt}/${(res.results || []).length} accounts.`, okCnt === (res.results || []).length ? 'success' : 'warn');
    } catch (e) { showErrorBanner(e.message); }
  });
}

function setAccountModalStatus(msg, type = 'error') {
  const box = document.getElementById('accModalStatus');
  if (!box) return;
  if (!msg) {
    box.classList.add('hidden');
    box.textContent = '';
    return;
  }
  box.className = `rounded-xl p-2.5 text-xs font-medium ${type === 'success' ? 'bg-emerald-50 border border-emerald-200 text-emerald-800' : 'bg-rose-50 border border-rose-200 text-rose-800'}`;
  box.textContent = msg;
  box.classList.remove('hidden');
}

function openAddAccountModal() {
  setAccountModalStatus('');
  document.getElementById('accName').value = '';
  document.getElementById('accId').value = '';
  document.getElementById('accPage').value = '';
  document.getElementById('accIg').value = '';
  document.getElementById('accPixel').value = '';
  document.getElementById('accRealConv').value = 'real purchase';
  document.getElementById('accPartner').value = 'always_on';
  document.getElementById('accSponsor').value = '';
  document.getElementById('accDriveOrder').value = 'asc';
  document.getElementById('accDestUrl').value = '';
  document.getElementById('accMtDestUrl').value = '';
  document.getElementById('accToken').value = '';
  document.getElementById('modalAddAccount').classList.remove('hidden');
}

function openEditAccountModal(name) {
  setAccountModalStatus('');
  const a = STATE.accountMap[name];
  if (!a) return;
  document.getElementById('accName').value = a.name;
  document.getElementById('accId').value = a.id;
  document.getElementById('accPage').value = a.page;
  document.getElementById('accIg').value = a.ig;
  document.getElementById('accPixel').value = a.pixel;
  document.getElementById('accRealConv').value = a.realConv || 'real purchase';
  document.getElementById('accPartner').value = (a.partner === 'always_on' || a.partner === true) ? 'always_on' : 'off';
  document.getElementById('accSponsor').value = a.partnerSponsor || '';
  document.getElementById('accDriveOrder').value = (String(a.driveOrder || 'asc').toLowerCase() === 'desc') ? 'desc' : 'asc';
  document.getElementById('accDestUrl').value = a.destUrl || '';
  document.getElementById('accMtDestUrl').value = a.mtDestUrl || '';
  document.getElementById('accToken').value = '';
  document.getElementById('modalAddAccount').classList.remove('hidden');
}

async function saveNewAccountFromModal() {
  setAccountModalStatus('');
  const name = document.getElementById('accName').value.trim().toUpperCase();
  await withBusyAction('save_account_modal', `Saving & Verifying ${name || 'Account'}...`, 'Saving credentials and testing Meta Graph API.', 'btnSaveAccount', async () => {
    try {
      const res = await api('/api/accounts', {
        method: 'POST',
        body: JSON.stringify({
          name: document.getElementById('accName').value,
          id: document.getElementById('accId').value,
          page: document.getElementById('accPage').value,
          ig: document.getElementById('accIg').value,
          pixel: document.getElementById('accPixel').value,
          realConv: document.getElementById('accRealConv').value,
          partner: document.getElementById('accPartner')?.value || 'off',
          partnerSponsor: document.getElementById('accSponsor')?.value || '',
          driveOrder: document.getElementById('accDriveOrder')?.value || 'asc',
          destUrl: document.getElementById('accDestUrl').value,
          mtDestUrl: document.getElementById('accMtDestUrl')?.value || '',
          token: document.getElementById('accToken').value
        })
      });
      await refreshBootstrapQuiet();
      renderAccountsGrid();
      renderAccountMeterStrip();
      if (res.health && !res.health.ok) {
        setAccountModalStatus(`Saved changes, but Meta verification failed: ${res.health.message}`, 'error');
        showToast(`${name} saved, verify failed: ${res.health.message}`, 'error');
        return;
      }
      closeModal('modalAddAccount');
      showToast(`${name} saved & verified (${(res.health && res.health.metaName) || 'ACTIVE'})!`, 'success');
    } catch (e) {
      setAccountModalStatus(e.message, 'error');
      showToast(e.message, 'error');
    }
  });
}

async function runToolFreeQuota(kind = 'ads') {
  const acctList = window.AcctMulti ? AcctMulti.list('toolQuotaAccount') : [document.getElementById('toolQuotaAccount').value];
  const acctLbl = acctList.includes('ALL') ? 'ALL Accounts' : acctList.join(' + ');
  const isAdsets = kind === 'adsets';
  const count = isAdsets ? 20 : 10;
  const label = isAdsets ? 'ad sets' : 'ads';
  await withBusyAction('free_quota', `Freeing ${isAdsets ? 'Ad Set ' : ''}Quota on ${acctLbl}...`, `Deleting up to ${count} oldest paused ${label} per account (keeping campaigns intact).`, null, async () => {
    try {
      const res = await api('/api/tools/free-quota', { method: 'POST', body: JSON.stringify({ accounts: acctList, kind, count }) });
      showToast(`Deleted ${res.deletedCount} oldest paused ${label} across ${acctLbl}.`, 'success');
      appendLog(`Deleted ${res.deletedCount} oldest paused ${label} across ${acctLbl}.`, 'success');
    } catch (e) { showErrorBanner(e.message); }
  });
}

function igKeywordsToArray(kw) {
  if (Array.isArray(kw)) return kw.map(x => String(x || '').trim()).filter(Boolean);
  return String(kw || '').split(/[,;\n]+|\s+or\s+/i).map(x => x.trim()).filter(Boolean);
}

const LOC_LANG_PRESETS = ['Hindi', 'English', 'Marathi', 'Telugu', 'Tamil', 'Kannada', 'Malayalam', 'Bengali', 'Gujarati', 'Bhojpuri', 'Punjabi', 'Odia', 'Marwari', 'Haryanvi', 'Assamese'];

function parseLocLanguagesInput(raw) {
  return String(raw || '')
    .split(/[,;|/\n]+/)
    .map(s => s.trim())
    .filter(Boolean)
    .map(s => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase());
}

function getEffectiveLanguagesForLocation(loc) {
  if (loc && Array.isArray(loc.languages) && loc.languages.length) {
    return loc.languages.map(l => l === '*' ? '*' : (String(l).charAt(0).toUpperCase() + String(l).slice(1)));
  }
  const map = STATE.stateAllowedLangs || {};
  const k = String((loc && loc.name) || '').trim().toLowerCase();
  const mapped = k && map[k];
  if (Array.isArray(mapped) && mapped.length) {
    return mapped.map(l => l === '*' ? '*' : (String(l).charAt(0).toUpperCase() + String(l).slice(1)));
  }
  return [];
}

function renderLocLangChips() {
  const box = document.getElementById('locLangChips');
  const inp = document.getElementById('locLanguagesInput');
  if (!box || !inp) return;
  const cur = new Set(parseLocLanguagesInput(inp.value).map(x => x.toLowerCase()));
  box.innerHTML = LOC_LANG_PRESETS.map(lang => {
    const on = cur.has(lang.toLowerCase());
    return `<button type="button" onclick="toggleLocLangChip('${lang}')" class="px-2 py-0.5 rounded-full text-[11px] font-semibold border transition ${on ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-700 border-slate-300 hover:bg-indigo-50'}">${on ? '✓ ' : '+ '}${lang}</button>`;
  }).join('');
}

function toggleLocLangChip(lang) {
  const inp = document.getElementById('locLanguagesInput');
  if (!inp) return;
  const list = parseLocLanguagesInput(inp.value);
  const low = lang.toLowerCase();
  const idx = list.findIndex(x => x.toLowerCase() === low);
  if (idx >= 0) list.splice(idx, 1);
  else list.push(lang);
  inp.value = list.join(', ');
  renderLocLangChips();
}

function renderLocationsView() {
  document.getElementById('locTotalCount').textContent = STATE.locations.length;
  renderLocLangChips();
  document.getElementById('locationsListContainer').innerHTML = STATE.locations.map(l => {
    const effLangs = getEffectiveLanguagesForLocation(l);
    const hasCustomLangs = Array.isArray(l.languages) && l.languages.length > 0;
    const langBadges = effLangs.length
      ? effLangs.map(lg => `<span class="inline-block px-1.5 py-0.5 rounded ${hasCustomLangs ? 'bg-indigo-100 text-indigo-800 font-bold' : 'bg-slate-100 text-slate-600 font-semibold'} text-[10px]">${esc(lg === '*' ? 'All Languages' : lg)}</span>`).join(' ')
      : '<span class="text-[10px] text-slate-400">Default</span>';
    return `
    <div class="rounded-xl border border-slate-200 p-3 text-xs flex items-start justify-between gap-2">
      <div class="min-w-0 space-y-1">
        <p class="font-bold text-slate-900">${esc(l.name)}${l.verified ? ' <span class="text-[10px] font-bold text-emerald-700">✓ Verified</span>' : ''}${l.builtIn ? ' <span class="text-[10px] font-semibold text-slate-400">Built-in</span>' : ''}</p>
        <p class="text-[11px] text-slate-500 truncate">${(() => { const z = l.zipCount != null ? l.zipCount : (l.geoItems || []).filter(g => g.type === 'zip').length; return z ? `<span class="font-bold text-emerald-700">${z} pin code${z === 1 ? '' : 's'}</span> · ` : ''; })()}${(l.excludeCount != null ? l.excludeCount : (l.excludeGeoItems || []).length) ? `<span class="font-bold text-rose-700">−${l.excludeCount != null ? l.excludeCount : l.excludeGeoItems.length} excluded</span> · ` : ''}${esc(l.placesText)} (${l.radiusKm || 40}km)</p>
        <div class="flex flex-wrap items-center gap-1">${langBadges}</div>
      </div>
      <div class="flex items-center gap-1 shrink-0">
        <button type="button" onclick="editCustomLocation('${esc(l.id)}')" class="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-blue-50 text-[#1877F2] font-semibold">${l.builtIn ? 'Langs' : 'Edit'}</button>
        ${!l.builtIn ? `<button type="button" onclick="deleteCustomLocation('${esc(l.id)}')" class="text-rose-600 font-bold px-1">✕</button>` : ''}
      </div>
    </div>`;
  }).join('');
}

function renderPickedGeoItems() {
  const zipCount = STATE.locPickedGeoItems.filter(g => g.type === 'zip').length;
  document.getElementById('locPickedCount').textContent = STATE.locPickedGeoItems.length + (zipCount ? ` · ${zipCount} pin code${zipCount === 1 ? '' : 's'}` : '');
  document.getElementById('locPickedList').innerHTML = STATE.locPickedGeoItems.map((g, i) =>
    `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full ${g.type === 'zip' ? 'bg-emerald-100 text-emerald-800' : 'bg-blue-100 text-blue-800'} text-[11px] font-semibold" title="${esc(g.type === 'zip' ? `${g.primary_city || ''}, ${g.region || ''}` : (g.region || g.type || ''))}">${esc(g.name)} <button type="button" onclick="removePickedGeoItem(${i})" class="hover:text-rose-700">✕</button></span>`
  ).join('') + (STATE.locPickedGeoItems.length > 1 ? ` <button type="button" onclick="STATE.locPickedGeoItems=[];renderPickedGeoItems()" class="text-[11px] text-rose-600 font-semibold">Clear all</button>` : '');

  const overlapEl = document.getElementById('locOverlapBanner');
  if (overlapEl) {
    const overlaps = findPinOverlaps(STATE.locPickedGeoItems || []);
    if (overlaps.length) {
      overlapEl.textContent = `⚠ Overlap with Pin Codes (Meta may reject unless overlapping area or pin codes are removed): ${overlaps.join(' | ')}`;
      overlapEl.classList.remove('hidden');
    } else {
      overlapEl.classList.add('hidden');
      overlapEl.textContent = '';
    }
  }
  const verEl = document.getElementById('locVerifyMetaStatus');
  if (verEl) {
    verEl.className = 'text-slate-500';
    verEl.textContent = 'Checks pin codes + cities + exclusions directly with Meta Ads API before saving.';
  }
}

function setLocPickMode(mode) {
  STATE.locPickMode = mode === 'exclude' ? 'exclude' : 'include';
  const inc = document.getElementById('locModeInc');
  const exc = document.getElementById('locModeExc');
  if (inc) inc.className = `px-2 py-0.5 rounded-lg font-bold ${STATE.locPickMode === 'include' ? 'bg-emerald-600 text-white' : 'bg-white border border-emerald-300 text-emerald-700'}`;
  if (exc) exc.className = `px-2 py-0.5 rounded-lg font-bold ${STATE.locPickMode === 'exclude' ? 'bg-rose-600 text-white' : 'bg-white border border-rose-300 text-rose-700'}`;
}

function renderExcludedGeoItems() {
  const list = STATE.locExcludeItems || [];
  const cnt = document.getElementById('locExcludedCount');
  if (cnt) cnt.textContent = list.length;
  const box = document.getElementById('locExcludedList');
  if (!box) return;
  box.innerHTML = list.map((g, i) =>
    `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 text-[11px] font-semibold">− ${esc(g.name)} <button type="button" onclick="STATE.locExcludeItems.splice(${i},1);renderExcludedGeoItems()" class="hover:text-slate-900">✕</button></span>`
  ).join('') + (list.length > 1 ? ` <button type="button" onclick="STATE.locExcludeItems=[];renderExcludedGeoItems()" class="text-[11px] text-rose-600 font-semibold">Clear all</button>` : '');
}

function removePickedGeoItem(idx) {
  STATE.locPickedGeoItems.splice(idx, 1);
  renderPickedGeoItems();
}

async function editCustomLocation(id) {
  let loc = STATE.locations.find(l => l.id === id);
  if (!loc) return;
  if (!Array.isArray(loc.geoItems) && (loc.geoCount || loc.zipCount || loc.excludeCount)) {
    try {
      const fullRes = await api(`/api/locations?id=${encodeURIComponent(id)}`);
      if (fullRes && fullRes.location) {
        loc = fullRes.location;
        const idx = STATE.locations.findIndex(l => l.id === id);
        if (idx >= 0) STATE.locations[idx] = loc;
      }
    } catch {}
  }
  STATE.editingLocationId = loc.id;
  STATE.locPickedGeoItems = Array.isArray(loc.geoItems) ? loc.geoItems.slice() : [];
  STATE.locExcludeItems = Array.isArray(loc.excludeGeoItems) ? loc.excludeGeoItems.slice() : [];
  renderExcludedGeoItems();
  document.getElementById('locFormTitle').textContent = loc.builtIn ? `Allowed Languages: ${loc.name}` : `Edit Location: ${loc.name}`;
  document.getElementById('btnCancelLocEdit').classList.remove('hidden');
  document.getElementById('locNameInput').value = loc.name || '';
  document.getElementById('locPlacesTextInput').value = loc.placesText || '';
  document.getElementById('locRadiusInput').value = loc.radiusKm || 40;
  const langInp = document.getElementById('locLanguagesInput');
  if (langInp) langInp.value = getEffectiveLanguagesForLocation(loc).filter(x => x !== '*').join(', ');
  document.getElementById('btnSaveLocLangsFast')?.classList.remove('hidden');
  renderLocLangChips();
  renderPickedGeoItems();
}

function resetLocationForm() {
  STATE.editingLocationId = null;
  STATE.locPickedGeoItems = [];
  STATE.locExcludeItems = [];
  renderExcludedGeoItems();
  setLocPickMode('include');
  document.getElementById('locFormTitle').textContent = 'Create Location / Cluster';
  document.getElementById('btnCancelLocEdit').classList.add('hidden');
  document.getElementById('locNameInput').value = '';
  document.getElementById('locPlacesTextInput').value = '';
  const langInp = document.getElementById('locLanguagesInput');
  if (langInp) langInp.value = '';
  document.getElementById('btnSaveLocLangsFast')?.classList.add('hidden');
  renderLocLangChips();
  renderPickedGeoItems();
}

async function lookupPinCodes() {
  const raw = document.getElementById('locPinInput')?.value || '';
  if (!raw.trim()) return showErrorBanner('Paste at least one pin code.');
  const summary = document.getElementById('locPinSummary');
  const btn = document.getElementById('btnLookupPins');
  if (btn) { btn.disabled = true; btn.textContent = 'Finding...'; }
  if (summary) summary.textContent = `Checking ${(raw.match(/\d{6}/g) || []).length} pin code(s) in Meta...`;
  try {
    const res = await api('/api/locations/pincodes', { method: 'POST', body: JSON.stringify({ pins: raw }) });
    STATE.locPinFound = res.found || [];
    const nf = res.notFound || [];
    if (summary) summary.textContent = `Found ${STATE.locPinFound.length} of ${res.requested}${nf.length ? ` · ${nf.length} not found` : ''}${res.duplicatesRemoved ? ` · ${res.duplicatesRemoved} duplicate(s) removed` : ''} · ${(res.ms / 1000).toFixed(1)}s${res.fromCache ? ` (${res.fromCache} already known)` : ''}`;
    document.getElementById('btnAddAllPins')?.classList.toggle('hidden', !STATE.locPinFound.length);
    const rows = STATE.locPinFound.map(p =>
      `<div class="flex items-center justify-between gap-2 px-1.5 py-0.5 rounded bg-white border border-slate-200"><span><strong>${esc(p.name)}</strong> · ${esc(p.primary_city || '')}${p.region ? ', ' + esc(p.region) : ''}</span><button type="button" onclick='pickGeoLocation(${JSON.stringify(p).replace(/'/g, "&#39;")})' class="text-[#1877F2] font-semibold">+ Add</button></div>`
    );
    if (nf.length) rows.push(`<div class="px-1.5 py-1 rounded bg-rose-50 border border-rose-200 text-rose-700"><strong>Not found in Meta (check these):</strong> ${nf.map(esc).join(', ')}</div>`);
    document.getElementById('locPinResults').innerHTML = rows.join('');
  } catch (e) {
    if (summary) summary.textContent = '';
    showErrorBanner(e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Find pin codes'; }
  }
}

function addAllFoundPins() {
  const list = STATE.locPinFound || [];
  let added = 0;
  const toExc = STATE.locPickMode === 'exclude';
  const target = toExc ? STATE.locExcludeItems : STATE.locPickedGeoItems;
  list.forEach(p => {
    if (!target.some(x => x.key === p.key)) {
      target.push(p);
      added++;
    }
  });
  renderPickedGeoItems();
  renderExcludedGeoItems();
  showToast(`Added ${added} pin code(s) to ${toExc ? 'EXCLUDE' : 'include'}.`, 'success');
}

// Meta rejects an ad set where a pin code sits inside a picked city/state — warn before saving
function findPinOverlaps(items) {
  const zips = items.filter(g => g.type === 'zip');
  const areas = items.filter(g => g.type === 'city' || g.type === 'region');
  const out = [];
  for (const a of areas) {
    const nm = String(a.name || '').toLowerCase();
    const inside = zips.filter(z => (a.type === 'region' ? String(z.region || '').toLowerCase() === nm : String(z.primary_city || '').toLowerCase() === nm));
    if (inside.length) out.push(`${a.name} (${a.type === 'region' ? 'state' : 'city'}) already covers ${inside.length} pin code(s): ${inside.slice(0, 6).map(z => z.name).join(', ')}${inside.length > 6 ? '…' : ''}`);
  }
  return out;
}

let locSearchTimer = null;
let locSearchSeq = 0;

function locGeoTypeBadge(type) {
  const t = String(type || 'city').toLowerCase();
  if (t === 'region') return { label: 'State', cls: 'bg-indigo-50 text-indigo-700 border-indigo-200' };
  if (t === 'subcity') return { label: 'Subcity/Dist', cls: 'bg-violet-50 text-violet-700 border-violet-200' };
  if (t === 'neighborhood') return { label: 'Area', cls: 'bg-amber-50 text-amber-800 border-amber-200' };
  if (t === 'zip') return { label: 'Pin Code', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' };
  if (t === 'country') return { label: 'Country', cls: 'bg-slate-100 text-slate-700 border-slate-200' };
  return { label: 'City', cls: 'bg-blue-50 text-blue-700 border-blue-200' };
}

function onLocSearchInput(rawVal) {
  clearTimeout(locSearchTimer);
  const q = String(rawVal || '').trim();
  const box = document.getElementById('locSearchResults');
  if (!q) {
    if (box) box.innerHTML = '';
    return;
  }
  locSearchTimer = setTimeout(() => {
    searchMetaLocations(true);
  }, 240);
}

async function searchMetaLocations(fromTyping = false) {
  const q = document.getElementById('locSearchQuery').value.trim();
  const box = document.getElementById('locSearchResults');
  if (!q) {
    if (box) box.innerHTML = '';
    return;
  }
  const seq = ++locSearchSeq;
  if (box && !box.innerHTML.trim()) {
    box.innerHTML = '<p class="text-[11px] text-slate-400 px-1">Searching Meta locations...</p>';
  }
  try {
    const res = await api(`/api/locations/search?q=${encodeURIComponent(q)}`);
    if (seq !== locSearchSeq) return;
    box.innerHTML = (res.results || []).map(item => {
      const b = locGeoTypeBadge(item.type);
      const itemJson = JSON.stringify(item).replace(/'/g, "&#39;");
      return `
      <div class="p-1.5 rounded-lg bg-white border border-slate-200 flex items-center justify-between gap-2 hover:border-blue-300">
        <div class="min-w-0 flex items-center gap-1.5 flex-wrap">
          <span class="font-semibold text-slate-800">${esc(item.name)}</span>
          <span class="px-1.5 py-0.5 rounded border text-[10px] font-bold ${b.cls}">${esc(b.label)}</span>
          ${item.region ? `<span class="text-[11px] text-slate-500">${esc(item.region)}</span>` : ''}
        </div>
        <div class="flex items-center gap-1 shrink-0">
          <button type="button" onclick='pickGeoLocation(${itemJson}, false)' class="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 font-semibold hover:bg-emerald-100">+ Include</button>
          <button type="button" onclick='pickGeoLocation(${itemJson}, true)' class="px-2 py-0.5 rounded bg-rose-50 text-rose-700 font-semibold hover:bg-rose-100">− Exclude</button>
        </div>
      </div>`;
    }).join('') || '<p class="text-slate-400 px-1">No matching Meta city, state, district, or area.</p>';
  } catch (e) {
    if (!fromTyping) showErrorBanner(e.message);
  }
}

function pickGeoLocation(item, forceExclude = null) {
  const toExc = forceExclude !== null ? !!forceExclude : (STATE.locPickMode === 'exclude');
  const target = toExc ? STATE.locExcludeItems : STATE.locPickedGeoItems;
  const other = toExc ? STATE.locPickedGeoItems : STATE.locExcludeItems;
  if (item && item.key && !target.some(x => x.key === item.key)) target.push(item);
  const j = other.findIndex(x => item && x.key === item.key);
  if (j >= 0) other.splice(j, 1);
  renderPickedGeoItems();
  renderExcludedGeoItems();
}

async function verifyCustomLocationWithMeta() {
  const items = STATE.locPickedGeoItems || [];
  const excl = STATE.locExcludeItems || [];
  const placesText = (document.getElementById('locPlacesTextInput')?.value || '').trim();
  const statusEl = document.getElementById('locVerifyMetaStatus');
  const btn = document.getElementById('btnVerifyCustomLoc');
  const rad = Math.max(17, Math.min(80, Number(document.getElementById('locRadiusInput')?.value) || 40));

  const incToken = items.length
    ? `GEO:${JSON.stringify(items.map(g => ({ ...g, radius: g.type === 'city' ? rad : g.radius })))}`
    : placesText;
  if (!incToken) {
    if (statusEl) {
      statusEl.className = 'text-rose-700 font-semibold';
      statusEl.textContent = 'Add at least 1 city/state/pin code first.';
    }
    return;
  }

  const overlaps = findPinOverlaps(items);
  if (overlaps.length && statusEl) {
    statusEl.className = 'text-amber-700 font-semibold';
    statusEl.textContent = `Checking with Meta (note overlap: ${overlaps[0]})...`;
  } else if (statusEl) {
    statusEl.className = 'text-slate-600';
    statusEl.textContent = 'Checking reach & validity with Meta...';
  }
  if (btn) { btn.disabled = true; btn.textContent = 'Checking...'; }

  try {
    const exclToken = excl.length ? `GEO:${JSON.stringify(excl)}` : '';
    const acct = document.getElementById('fAccount')?.value || '';
    const out = await api('/api/locations/verify-targeting', {
      method: 'POST',
      body: JSON.stringify({ account: acct, include: incToken, exclude: exclToken })
    });
    if (out.ok) {
      const fmt = n => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n));
      const incParts = [];
      if (out.include) {
        if (out.include.regions) incParts.push(`${out.include.regions} state(s)`);
        if (out.include.cities) incParts.push(`${out.include.cities} city(s)`);
        if (out.include.subcities) incParts.push(`${out.include.subcities} subcity(s)`);
        if (out.include.neighborhoods) incParts.push(`${out.include.neighborhoods} area(s)`);
        if (out.include.zips) incParts.push(`${out.include.zips} pin(s)`);
      }
      const ex = out.exclude ? ` · −${(out.exclude.regions || 0) + (out.exclude.cities || 0) + (out.exclude.subcities || 0) + (out.exclude.neighborhoods || 0) + (out.exclude.zips || 0)} excluded` : '';
      if (statusEl) {
        statusEl.className = 'text-emerald-700 font-semibold';
        statusEl.textContent = `✓ Meta accepts it — ${fmt(out.lower)}–${fmt(out.upper)} people (${incParts.join(', ') || out.account}${ex})`;
      }
    } else {
      if (statusEl) {
        statusEl.className = 'text-rose-700 font-semibold';
        statusEl.textContent = `✗ Meta rejected: ${out.error}`;
      }
    }
  } catch (e) {
    if (statusEl) {
      statusEl.className = 'text-rose-700 font-semibold';
      statusEl.textContent = `✗ ${e.message}`;
    }
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '✓ Verify with Meta'; }
  }
}

async function saveLocationLanguagesFast() {
  const name = document.getElementById('locNameInput')?.value.trim() || '';
  if (!STATE.editingLocationId && !name) return showErrorBanner('Pick a Location from the list first.');
  const languages = parseLocLanguagesInput(document.getElementById('locLanguagesInput')?.value || '');
  try {
    const res = await api('/api/locations/languages', {
      method: 'POST',
      body: JSON.stringify({ id: STATE.editingLocationId, name, languages })
    });
    STATE.locations = res.locations || STATE.locations;
    if (res.stateAllowedLangs) STATE.stateAllowedLangs = res.stateAllowedLangs;
    renderLocationsView();
    if (typeof renderBuilderAdSets === 'function') renderBuilderAdSets();
    if (typeof renderAslAdSets === 'function') renderAslAdSets();
    showToast(`Saved languages for "${(res.location && res.location.name) || name}": ${languages.join(', ') || 'Default'}`, 'success');
  } catch (e) { showErrorBanner(e.message); }
}

async function saveCustomLocation() {
  const name = document.getElementById('locNameInput').value.trim();
  if (!name) return showErrorBanner('Location name is required.');
  const overlaps = findPinOverlaps(STATE.locPickedGeoItems || []);
  if (overlaps.length && !confirm(`Meta will reject overlapping locations:\n\n${overlaps.join('\n')}\n\nRemove the city/state or those pin codes first. Save anyway?`)) return;
  const languages = parseLocLanguagesInput(document.getElementById('locLanguagesInput')?.value || '');
  await withBusyAction('save_location', `Verifying & Saving "${name}"...`, 'Checking places against Meta Geolocation API.', null, async () => {
    try {
      const res = await api('/api/locations', {
        method: 'POST',
        body: JSON.stringify({
          id: STATE.editingLocationId,
          name,
          geoItems: STATE.locPickedGeoItems,
          excludeGeoItems: STATE.locExcludeItems || [],
          placesText: document.getElementById('locPlacesTextInput').value.trim(),
          radiusKm: Number(document.getElementById('locRadiusInput').value) || 40,
          languages
        })
      });
      STATE.locations = res.locations || [];
      if (res.stateAllowedLangs) STATE.stateAllowedLangs = res.stateAllowedLangs;
      resetLocationForm();
      await refreshBootstrapQuiet();
      renderLocationsView();
      const verSummary = res.verification && res.verification.summary ? ` — Verified: ${res.verification.summary}` : '';
      showToast(`Location "${name}" verified & saved${verSummary}!`, 'success');
    } catch (e) { showErrorBanner(e.message); }
  });
}

async function deleteCustomLocation(id) {
  try {
    const res = await api('/api/locations/delete', { method: 'POST', body: JSON.stringify({ id }) });
    STATE.locations = res.locations || [];
    await refreshBootstrapQuiet();
    renderLocationsView();
    showToast('Location deleted.', 'info');
  } catch (e) { showErrorBanner(e.message); }
}

function renderLibraryView() {
  const q = (document.getElementById('libIgSearch')?.value || '').trim();
  const indexed = STATE.igPresets.map((ig, idx) => ({ ig, idx }))
    .filter(({ ig }) => !q || matchesMultiSearch(q, [ig.name, ig.notes, igKeywordsToArray(ig.keywords).join(' ')]));
  document.getElementById('libIgCount').textContent = `${indexed.length}/${STATE.igPresets.length}`;
  document.getElementById('libraryIgContainer').innerHTML = indexed.map(({ ig, idx }) => {
    const kwText = igKeywordsToArray(ig.keywords).join(', ');
    return `
    <div class="rounded-xl border border-slate-200 p-3 text-xs flex items-start justify-between gap-2 hover:bg-slate-50">
      <div class="min-w-0">
        <p class="font-bold text-slate-900">${esc(ig.name)} ${ig.notes ? '— ' + esc(ig.notes) : ''}</p>
        <p class="text-[11px] text-slate-500 mt-0.5 break-words">${esc(kwText || 'Broad')}</p>
      </div>
      <div class="flex items-center gap-1 shrink-0">
        <button type="button" onclick="openEditIgModal(${idx})" class="px-2 py-1 rounded-lg bg-slate-100 hover:bg-blue-50 text-[#1877F2] font-semibold">Edit</button>
        ${idx > 0 ? `<button type="button" onclick="deleteIgPreset(${idx})" class="px-2 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 font-semibold">Del</button>` : ''}
      </div>
    </div>`;
  }).join('') || '<p class="text-xs text-slate-400 p-4 text-center">No matching IG presets found.</p>';

  const tab = (STATE.adCopyTab === 'MT') ? 'MT' : 'AT';
  const btnAt = document.getElementById('copyTabBtn-AT');
  const btnMt = document.getElementById('copyTabBtn-MT');
  if (btnAt) btnAt.className = `px-2.5 py-1 rounded-md ${tab === 'AT' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'}`;
  if (btnMt) btnMt.className = `px-2.5 py-1 rounded-md ${tab === 'MT' ? 'bg-amber-100 text-amber-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'}`;

  const map = tab === 'MT' ? (STATE.mtAdCopies || {}) : (STATE.adCopies || {});
  const entries = Object.entries(map);
  document.getElementById('libCopyCount').textContent = `${entries.length} (${tab})`;
  document.getElementById('libraryCopiesContainer').innerHTML = entries.map(([key, c]) => `
    <div class="rounded-xl border ${tab === 'MT' ? 'border-amber-200 bg-amber-50/30' : 'border-slate-200'} p-3 text-xs space-y-1">
      <div class="flex items-center justify-between gap-2">
        <p class="font-bold text-slate-900">${esc(c.lang || key)} · ${esc(c.cta || 'ORDER_NOW')}</p>
        <div class="flex items-center gap-1 shrink-0">
          <button type="button" onclick="openAddEditAdCopyForm('${esc(key)}')" class="px-2 py-0.5 rounded-md bg-slate-100 hover:bg-blue-50 text-[#1877F2] font-semibold">Edit</button>
          ${tab === 'MT' ? `<button type="button" onclick="deleteMtAdCopy('${esc(key)}')" class="px-2 py-0.5 rounded-md bg-rose-50 hover:bg-rose-100 text-rose-600 font-semibold">Del</button>` : ''}
        </div>
      </div>
      <p class="font-medium text-slate-700">${esc(c.headline)}</p>
      <p class="text-[11px] text-slate-500 line-clamp-2">${esc(c.primaryText)}</p>
    </div>`).join('') || `<p class="text-xs text-slate-400 p-4 text-center border border-dashed border-slate-200 rounded-xl">${tab === 'MT' ? 'No MT-specific texts yet. MT ads inherit AT texts until you click "+ Add / Edit Text".' : 'No AT language texts yet.'}</p>`;
}

function switchAdCopyProductTab(tab) {
  STATE.adCopyTab = (tab === 'MT') ? 'MT' : 'AT';
  closeAdCopyEditorForm();
  renderLibraryView();
}

function openAddEditAdCopyForm(langKey = '') {
  const tab = (STATE.adCopyTab === 'MT') ? 'MT' : 'AT';
  const srcMap = tab === 'MT' ? (STATE.mtAdCopies || {}) : (STATE.adCopies || {});
  const existing = langKey ? (srcMap[langKey] || (STATE.adCopies || {})[langKey]) : null;
  document.getElementById('adCopyFormTitle').textContent = `${existing ? 'Edit' : 'Add'} ${tab} Language Text`;
  document.getElementById('acLangInput').value = existing?.lang || (langKey ? String(langKey).toUpperCase() : '');
  document.getElementById('acCtaInput').value = existing?.cta || 'ORDER_NOW';
  document.getElementById('acHeadlineInput').value = existing?.headline || '';
  document.getElementById('acPrimaryTextInput').value = existing?.primaryText || '';
  document.getElementById('acDescInput').value = existing?.description || '';
  document.getElementById('adCopyEditorForm').classList.remove('hidden');
}

function closeAdCopyEditorForm() {
  document.getElementById('adCopyEditorForm')?.classList.add('hidden');
}

async function saveAdCopyFromForm() {
  const tab = (STATE.adCopyTab === 'MT') ? 'MT' : 'AT';
  const lang = document.getElementById('acLangInput').value.trim();
  if (!lang) return showToast('Enter a language name (e.g. Hindi, English, Marathi).', 'warn');
  const key = lang.toLowerCase();
  const entry = {
    lang,
    cta: document.getElementById('acCtaInput').value || 'ORDER_NOW',
    headline: document.getElementById('acHeadlineInput').value.trim(),
    primaryText: document.getElementById('acPrimaryTextInput').value.trim(),
    description: document.getElementById('acDescInput').value.trim()
  };
  const nextAdCopies = { ...(STATE.adCopies || {}) };
  const nextMtCopies = { ...(STATE.mtAdCopies || {}) };
  if (tab === 'MT') nextMtCopies[key] = entry;
  else nextAdCopies[key] = entry;
  try {
    const res = await api('/api/ad-copies', {
      method: 'PUT',
      body: JSON.stringify({ adCopies: nextAdCopies, mtAdCopies: nextMtCopies })
    });
    STATE.adCopies = res.adCopies || nextAdCopies;
    STATE.mtAdCopies = res.mtAdCopies || nextMtCopies;
    closeAdCopyEditorForm();
    renderLibraryView();
    showToast(`Saved ${tab} text for ${lang}!`, 'success');
  } catch (e) { showErrorBanner(e.message); }
}

async function deleteMtAdCopy(langKey) {
  const nextMtCopies = { ...(STATE.mtAdCopies || {}) };
  delete nextMtCopies[langKey];
  try {
    const res = await api('/api/ad-copies', {
      method: 'PUT',
      body: JSON.stringify({ adCopies: STATE.adCopies || {}, mtAdCopies: nextMtCopies })
    });
    STATE.adCopies = res.adCopies || STATE.adCopies;
    STATE.mtAdCopies = res.mtAdCopies || nextMtCopies;
    renderLibraryView();
    showToast(`Removed MT override for ${langKey} (will use AT text).`, 'success');
  } catch (e) { showErrorBanner(e.message); }
}

function updateCombineIgBtn() {
  const btn = document.getElementById('btnCombineIgs');
  if (!btn) return;
  const n = STATE.igCombineCheckedIdx.size;
  btn.textContent = `Combine Checked (${n})`;
  btn.classList.toggle('opacity-50', n < 2);
}

function toggleIgCombineCheck(idx, checked) {
  if (checked) STATE.igCombineCheckedIdx.add(idx);
  else STATE.igCombineCheckedIdx.delete(idx);
  updateCombineIgBtn();
}

function combineCheckedIgPresets() {
  if (STATE.igCombineCheckedIdx.size < 2) {
    return showErrorBanner('Tick at least 2 existing IGs below to combine them.');
  }
  const picks = Array.from(STATE.igCombineCheckedIdx).sort((a, b) => a - b).map(i => STATE.igPresets[i]).filter(Boolean);
  const mergedNames = picks.map(p => String(p.name || '').trim()).filter(Boolean);
  const seenKw = new Set();
  const mergedKw = [];
  picks.forEach(p => {
    igKeywordsToArray(p.keywords).forEach(k => {
      const kl = k.toLowerCase();
      if (!seenKw.has(kl)) {
        seenKw.add(kl);
        mergedKw.push(k);
      }
    });
  });

  document.getElementById('igEditIdx').value = '-1';
  document.getElementById('modalIgTitle').textContent = `New Combined IG Preset (${picks.length} merged)`;
  document.getElementById('igNewName').value = mergedNames.join('+');
  document.getElementById('igNewNotes').value = `Combined: ${mergedNames.join(' + ')}`;
  document.getElementById('igNewKeywords').value = mergedKw.join(', ');
  showToast(`Combined ${picks.length} IGs (${mergedKw.length} unique interests). Review & click Save Preset.`, 'success');
}

function renderModalIgExistingList() {
  const wrap = document.getElementById('modalIgExistingList');
  if (!wrap) return;
  const editIdx = parseInt(document.getElementById('igEditIdx')?.value || '-1', 10);
  wrap.innerHTML = STATE.igPresets.map((ig, idx) => {
    const kws = igKeywordsToArray(ig.keywords);
    return `
    <div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border ${idx === editIdx ? 'border-[#1877F2] bg-blue-50' : 'border-slate-200 hover:bg-slate-50'}">
      <label class="flex items-center gap-2 min-w-0 flex-1 cursor-pointer">
        <input type="checkbox" ${STATE.igCombineCheckedIdx.has(idx) ? 'checked' : ''} onchange="toggleIgCombineCheck(${idx}, this.checked)" class="rounded border-slate-300 shrink-0" />
        <span onclick="event.preventDefault(); openEditIgModal(${idx})" class="font-semibold text-slate-800 truncate">${esc(ig.name)}${ig.notes ? ' — ' + esc(ig.notes) : ''}</span>
      </label>
      <button type="button" onclick="openEditIgModal(${idx})" class="text-[10px] text-[#1877F2] font-semibold shrink-0">${kws.length ? `${kws.length} kw` : 'Broad'} · Edit</button>
    </div>`;
  }).join('');
  updateCombineIgBtn();
}

function openAddIgModal() {
  STATE.igCombineCheckedIdx.clear();
  document.getElementById('modalIgTitle').textContent = 'Add IG Preset (Click Edit or Combine 2+ Below)';
  document.getElementById('igEditIdx').value = '-1';
  document.getElementById('igNewName').value = '';
  document.getElementById('igNewNotes').value = '';
  document.getElementById('igNewKeywords').value = '';
  renderModalIgExistingList();
  document.getElementById('modalAddIg').classList.remove('hidden');
}

function openEditIgModal(idx) {
  const ig = STATE.igPresets[idx];
  if (!ig) return;
  document.getElementById('modalIgTitle').textContent = `Edit IG Preset: ${ig.name}`;
  document.getElementById('igEditIdx').value = String(idx);
  document.getElementById('igNewName').value = ig.name || '';
  document.getElementById('igNewNotes').value = ig.notes || '';
  document.getElementById('igNewKeywords').value = igKeywordsToArray(ig.keywords).join(', ');
  renderModalIgExistingList();
  document.getElementById('modalAddIg').classList.remove('hidden');
}

async function deleteIgPreset(idx) {
  const ig = STATE.igPresets[idx];
  if (!ig) return;
  if (!confirm(`Delete IG Preset "${ig.name}"?`)) return;
  try {
    const next = STATE.igPresets.filter((_, i) => i !== idx);
    await api('/api/ig-presets', { method: 'PUT', body: JSON.stringify({ igPresets: next }) });
    await refreshBootstrapQuiet();
    renderLibraryView();
    showToast(`Deleted IG preset "${ig.name}".`, 'info');
  } catch (e) { showErrorBanner(e.message); }
}

async function saveNewIgPreset() {
  const editIdx = parseInt(document.getElementById('igEditIdx').value || '-1', 10);
  const name = document.getElementById('igNewName').value.trim();
  const notes = document.getElementById('igNewNotes').value.trim();
  const kwArr = igKeywordsToArray(document.getElementById('igNewKeywords').value);
  const keywords = kwArr.join(', ');
  if (!name) return showErrorBanner('Preset Name is required.');
  await withBusyAction('save_ig_preset', `Saving & Verifying "${name}"...`, 'Checking IG interest terms against Meta Targeting API.', null, async () => {
    try {
      const next = STATE.igPresets.slice();
      if (editIdx >= 0 && editIdx < next.length) {
        next[editIdx] = { name, notes, keywords };
      } else {
        next.push({ name, notes, keywords });
      }
      const res = await api('/api/ig-presets', {
        method: 'PUT',
        body: JSON.stringify({ igPresets: next, verifyKeywords: keywords })
      });
      closeModal('modalAddIg');
      await refreshBootstrapQuiet();
      renderLibraryView();
      const ver = res && res.verification;
      if (ver && ver.unmatched && ver.unmatched.length) {
        showToast(`Saved "${name}" (${ver.matched.length}/${ver.total} matched in Meta; unmatched: ${ver.unmatched.slice(0, 3).join(', ')})`, 'info');
      } else if (ver && ver.total) {
        showToast(`IG preset "${name}" verified (${ver.matched.length}/${ver.total} Meta interests matched) & saved!`, 'success');
      } else {
        showToast(`IG preset "${name}" ${editIdx >= 0 ? 'updated' : 'saved'}!`, 'success');
      }
    } catch (e) { showErrorBanner(e.message); }
  });
}

async function loadTeamAndLimitsSettings() {
  const lim = (STATE.teamStatus && STATE.teamStatus.limits) || {};
  document.getElementById('apiCapHourly').value = lim.hourlyCallCap ?? 4000;
  document.getElementById('apiSoftWarnPct').value = lim.softWarnPct ?? 80;
  document.getElementById('apiHardStopPct').value = lim.hardStopPct ?? 92;
  const resEl = document.getElementById('apiResumeAtPct');
  if (resEl) resEl.value = lim.resumeAtPct ?? 50;
  document.getElementById('apiCooldownMin').value = lim.cooldownMinutes ?? 2;
  document.getElementById('apiCooldownMode').value = lim.cooldownMode || 'auto_resume';
  const dAt = document.getElementById('driveUrlAT');
  const dMt = document.getElementById('driveUrlMT');
  if (dAt) dAt.value = (STATE.driveRoots && STATE.driveRoots.AT) || '';
  if (dMt) dMt.value = (STATE.driveRoots && STATE.driveRoots.MT) || '';

  if (STATE.user && STATE.user.adminUnlocked) {
    try {
      const [res, reqRes] = await Promise.all([
        api('/api/auth/users'),
        api('/api/auth/access/requests').catch(() => ({ ok: false }))
      ]);
      document.getElementById('teamUsersList').innerHTML = (res.users || []).map(u => `
        <div class="rounded-xl border border-slate-200 p-2.5 flex items-center justify-between gap-2">
          <div class="min-w-0">
            <p class="font-bold truncate">${esc(u.displayName)} <span class="text-slate-400">(@${esc(u.username)})</span></p>
            ${u.email ? `<p class="text-[11px] text-slate-600 truncate">${esc(u.email)} ${u.loginByEmailOnly ? '<span class="ml-1 px-1.5 py-0.2 rounded bg-blue-50 text-blue-700 font-semibold">Email-Only</span>' : ''}</p>` : ''}
            <p class="text-[11px] uppercase font-semibold ${u.role === 'admin' ? 'text-emerald-700' : 'text-slate-500'}">${esc(u.role)}</p>
          </div>
          <button onclick="deleteTeamUserRow('${esc(u.username)}')" class="text-rose-600 font-bold text-xs shrink-0">✕</button>
        </div>`).join('');

      if (reqRes && reqRes.ok) {
        const es = reqRes.emailSettings || {};
        if (document.getElementById('emailPrimaryAdmin')) document.getElementById('emailPrimaryAdmin').value = es.primaryAdminEmail || 'krishnamahto265@gmail.com';
        if (document.getElementById('emailSmtpUser')) document.getElementById('emailSmtpUser').value = es.smtpUser || es.primaryAdminEmail || 'krishnamahto265@gmail.com';
        if (document.getElementById('emailSmtpHost')) document.getElementById('emailSmtpHost').value = es.smtpHost || 'smtp.gmail.com';
        if (document.getElementById('emailSmtpPort')) document.getElementById('emailSmtpPort').value = es.smtpPort || 465;
        if (document.getElementById('emailAppBaseUrl')) document.getElementById('emailAppBaseUrl').value = es.appBaseUrl || '';
        const passEl = document.getElementById('emailSmtpPass');
        if (passEl) {
          passEl.value = '';
          passEl.placeholder = es.hasSmtpPass ? `Saved (${es.smtpPassMasked}) — leave blank to keep` : 'Paste 16-letter Gmail App Password';
        }
        const badge = document.getElementById('emailSmtpStatusBadge');
        if (badge) {
          badge.textContent = es.hasSmtpPass ? 'Gmail SMTP Ready' : 'App Password Not Set';
          badge.className = es.hasSmtpPass
            ? 'px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-800'
            : 'px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-100 text-amber-800';
        }
        renderPendingAccessRequests(reqRes.requests || []);
      }
    } catch { }
  } else {
    document.getElementById('teamUsersList').innerHTML = '<p class="text-xs text-amber-700">Enter Admin PIN to manage team logins.</p>';
    const reqList = document.getElementById('pendingAccessRequestsList');
    if (reqList) reqList.innerHTML = '<p class="text-xs text-amber-700">Enter Admin PIN to view pending access requests and email settings.</p>';
  }
}

function renderPendingAccessRequests(requests) {
  const box = document.getElementById('pendingAccessRequestsList');
  if (!box) return;
  if (!requests.length) {
    box.innerHTML = '<p class="text-[11px] text-slate-400">No pending requests or email invites yet.</p>';
    return;
  }
  const statusPill = {
    pending_admin: { label: 'Needs Approval', cls: 'bg-amber-100 text-amber-800' },
    approved_pending_password: { label: 'Approved · Waiting User Password', cls: 'bg-blue-100 text-blue-800' },
    completed: { label: 'Active', cls: 'bg-emerald-100 text-emerald-800' },
    rejected: { label: 'Rejected', cls: 'bg-rose-100 text-rose-800' }
  };
  box.innerHTML = requests.map(r => {
    const st = statusPill[r.status] || { label: r.status, cls: 'bg-slate-100 text-slate-700' };
    const mailNote = r.emailSent
      ? '<span class="text-emerald-700 font-semibold">Email sent</span>'
      : (r.lastEmailError ? `<span class="text-amber-700">${esc(r.lastEmailError)}</span>` : '');
    return `
      <div class="rounded-xl border border-slate-200 p-2.5 flex flex-wrap items-center justify-between gap-2">
        <div class="min-w-0 space-y-0.5">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="font-bold text-slate-900">${esc(r.displayName)}</span>
            <span class="text-slate-600 font-mono text-[11px]">${esc(r.email)}</span>
            <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${st.cls}">${esc(st.label)}</span>
            <span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-semibold uppercase">${esc(r.role)}</span>
          </div>
          <p class="text-[11px] text-slate-500">
            ${r.note ? `${esc(r.note)} · ` : ''}${r.createdAt ? esc(r.createdAt.slice(0, 16).replace('T', ' ')) : ''} ${mailNote ? `· ${mailNote}` : ''}
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-1.5">
          ${r.status === 'pending_admin' ? `
            <button type="button" onclick="decideAccessReq('${esc(r.id)}','approve','operator')" class="px-2.5 py-1 rounded-lg bg-[#1877F2] text-white font-semibold hover:bg-[#166FE5]">Approve Op</button>
            <button type="button" onclick="decideAccessReq('${esc(r.id)}','approve','admin')" class="px-2.5 py-1 rounded-lg bg-teal-700 text-white font-semibold hover:bg-teal-800">Approve Admin</button>
            <button type="button" onclick="decideAccessReq('${esc(r.id)}','reject')" class="px-2.5 py-1 rounded-lg bg-rose-600 text-white font-semibold hover:bg-rose-700">Reject</button>
          ` : ''}
          ${r.status === 'approved_pending_password' ? `
            <button type="button" onclick="resendAccessInvite('${esc(r.id)}')" class="px-2.5 py-1 rounded-lg bg-slate-900 text-white font-semibold hover:bg-slate-800">Resend &amp; Get Link</button>
          ` : ''}
          <button type="button" onclick="deleteAccessReqRow('${esc(r.id)}')" class="px-2 py-1 rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-100 font-semibold">✕</button>
        </div>
      </div>`;
  }).join('');
}

function showInviteLinkBox(acceptUrl, email, emailSent, emailError) {
  const box = document.getElementById('inviteLastLinkBox');
  if (!box) return;
  if (!acceptUrl) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  box.innerHTML = `
    <div class="flex flex-wrap items-center justify-between gap-2">
      <span class="font-bold text-emerald-950">
        ${emailSent ? `Accept &amp; Create Password email sent to ${esc(email)}` : `Invite ready for ${esc(email)} (${esc(emailError || 'SMTP not configured yet')})`}
      </span>
      <div class="flex items-center gap-1.5">
        <button type="button" onclick="copyInviteLink('${esc(acceptUrl)}')" class="px-2.5 py-1 rounded-lg bg-emerald-700 text-white font-semibold">Copy Accept Link</button>
        <a href="${esc(acceptUrl)}" target="_blank" rel="noopener" class="px-2.5 py-1 rounded-lg bg-white border border-emerald-400 text-emerald-900 font-semibold">Open Link</a>
      </div>
    </div>
    <p class="font-mono text-[11px] text-emerald-900 break-all">${esc(acceptUrl)}</p>`;
}

async function copyInviteLink(url) {
  try {
    await navigator.clipboard.writeText(url);
    showToast('Accept & Set Password link copied!', 'success');
  } catch {
    showToast(url, 'info');
  }
}

async function saveEmailSettings() {
  try {
    const res = await api('/api/auth/email-settings', {
      method: 'PUT',
      body: JSON.stringify({
        primaryAdminEmail: document.getElementById('emailPrimaryAdmin').value.trim(),
        smtpUser: document.getElementById('emailSmtpUser').value.trim(),
        smtpPass: document.getElementById('emailSmtpPass').value,
        smtpHost: document.getElementById('emailSmtpHost').value.trim(),
        smtpPort: Number(document.getElementById('emailSmtpPort').value || 465),
        appBaseUrl: document.getElementById('emailAppBaseUrl').value.trim()
      })
    });
    showToast(`Email settings saved (${res.emailSettings.primaryAdminEmail})!`, 'success');
    loadTeamAndLimitsSettings();
  } catch (e) { showErrorBanner(e.message); }
}

async function sendTestEmailSettings() {
  try {
    await withBusyAction('test_smtp', 'Sending Test Email via Gmail SMTP...', 'Connecting to smtp.gmail.com and verifying your 16-letter App Password...', null, async () => {
      const res = await api('/api/auth/email-settings/test', {
        method: 'POST',
        body: JSON.stringify({
          primaryAdminEmail: document.getElementById('emailPrimaryAdmin').value.trim(),
          smtpUser: document.getElementById('emailSmtpUser').value.trim(),
          smtpPass: document.getElementById('emailSmtpPass').value,
          smtpHost: document.getElementById('emailSmtpHost').value.trim(),
          smtpPort: Number(document.getElementById('emailSmtpPort').value || 465),
          appBaseUrl: document.getElementById('emailAppBaseUrl').value.trim()
        })
      });
      showToast(`Test email sent to ${res.emailSettings.primaryAdminEmail}! Check your inbox.`, 'success');
      loadTeamAndLimitsSettings();
    });
  } catch (e) { showErrorBanner(e.message); }
}

async function sendEmailInvite() {
  try {
    const email = document.getElementById('inviteUserEmail').value.trim();
    const displayName = document.getElementById('inviteUserName').value.trim();
    const role = document.getElementById('inviteUserRole').value;
    const copyAdmin = document.getElementById('inviteCopyAdmin')?.checked !== false;
    const res = await api('/api/auth/access/invite', {
      method: 'POST',
      body: JSON.stringify({ email, displayName, role, copyAdmin })
    });
    document.getElementById('inviteUserEmail').value = '';
    document.getElementById('inviteUserName').value = '';
    showInviteLinkBox(res.acceptUrl, res.request.email, res.emailSent, res.emailError);
    renderPendingAccessRequests(res.requests || []);
    showToast(res.emailSent ? `Invite email sent to ${res.request.email}!` : 'Invite link generated below (configure App Password to auto-email).', res.emailSent ? 'success' : 'info');
  } catch (e) { showErrorBanner(e.message); }
}

async function decideAccessReq(id, action, role) {
  try {
    const res = await api('/api/auth/access/decide', {
      method: 'POST',
      body: JSON.stringify({ id, action, role })
    });
    if (action === 'approve' && res.acceptUrl) {
      showInviteLinkBox(res.acceptUrl, res.request.email, res.emailSent, res.emailError);
    }
    renderPendingAccessRequests(res.requests || []);
    showToast(action === 'reject' ? `Rejected ${res.request.email}` : `Approved ${res.request.email}!`, action === 'reject' ? 'info' : 'success');
  } catch (e) { showErrorBanner(e.message); }
}

async function resendAccessInvite(id) {
  try {
    const res = await api('/api/auth/access/resend', {
      method: 'POST',
      body: JSON.stringify({ id })
    });
    showInviteLinkBox(res.acceptUrl, res.request.email, res.emailSent, res.emailError);
    renderPendingAccessRequests(res.requests || []);
    showToast(res.emailSent ? `Resent invite to ${res.request.email}!` : 'Generated fresh Accept link below.', res.emailSent ? 'success' : 'info');
  } catch (e) { showErrorBanner(e.message); }
}

async function deleteAccessReqRow(id) {
  try {
    const res = await api('/api/auth/access/requests', {
      method: 'DELETE',
      body: JSON.stringify({ id })
    });
    renderPendingAccessRequests(res.requests || []);
  } catch (e) { showErrorBanner(e.message); }
}

async function saveApiLimitsConfig() {
  try {
    const res = await api('/api/api-limits', {
      method: 'PUT',
      body: JSON.stringify({
        hourlyCallCap: Number(document.getElementById('apiCapHourly').value),
        softWarnPct: Number(document.getElementById('apiSoftWarnPct').value),
        hardStopPct: Number(document.getElementById('apiHardStopPct').value),
        resumeAtPct: Number(document.getElementById('apiResumeAtPct')?.value || 50),
        cooldownMinutes: Number(document.getElementById('apiCooldownMin').value),
        cooldownMode: document.getElementById('apiCooldownMode').value
      })
    });
    STATE.teamStatus.limits = res.limits;
    renderAccountMeterStrip();
    showToast(`API limits saved (Auto-resume at ≤ ${res.limits.resumeAtPct || 50}%)!`, 'success');
    appendLog(`API limits updated (Resume ≤ ${res.limits.resumeAtPct || 50}%).`, 'success');
  } catch (e) { showErrorBanner(e.message); }
}

async function saveDriveRootsSettings() {
  const atVal = document.getElementById('driveUrlAT')?.value.trim() || '';
  const mtVal = document.getElementById('driveUrlMT')?.value.trim() || '';
  await withBusyAction('save_drive', 'Saving Drive Links & Rescanning Folders...', 'Fetching latest Root folders from the updated Google Drive links...', null, async () => {
    try {
      const res = await api('/api/settings/drive', {
        method: 'PUT',
        body: JSON.stringify({ AT: atVal, MT: mtVal })
      });
      STATE.driveRoots = res.driveRoots || { AT: atVal, MT: mtVal };
      if (res.offersByProduct) STATE.offersByProduct = res.offersByProduct;
      STATE.langsByOfferCache = {};
      if (typeof renderBuilderAdSets === 'function') renderBuilderAdSets();
      if (typeof renderAslAdSets === 'function') renderAslAdSets();
      if (typeof renderBgAdSetsEditor === 'function') renderBgAdSetsEditor();
      const dAt = document.getElementById('driveUrlAT');
      const dMt = document.getElementById('driveUrlMT');
      if (dAt) dAt.value = STATE.driveRoots.AT || '';
      if (dMt) dMt.value = STATE.driveRoots.MT || '';
      showToast(`Saved Drive folders (AT: ${(STATE.offersByProduct.AT || []).length} roots, MT: ${(STATE.offersByProduct.MT || []).length} roots)!`, 'success');
    } catch (e) { showErrorBanner(e.message); }
  });
}

async function saveTeamUser() {
  try {
    const emailVal = document.getElementById('tuEmail')?.value.trim() || '';
    await api('/api/auth/users', {
      method: 'POST',
      body: JSON.stringify({
        username: document.getElementById('tuUsername').value,
        email: emailVal || undefined,
        displayName: document.getElementById('tuDisplay').value,
        password: document.getElementById('tuPassword').value,
        role: document.getElementById('tuRole').value,
        loginByEmailOnly: !!emailVal
      })
    });
    document.getElementById('tuUsername').value = '';
    if (document.getElementById('tuEmail')) document.getElementById('tuEmail').value = '';
    document.getElementById('tuDisplay').value = '';
    document.getElementById('tuPassword').value = '';
    loadTeamAndLimitsSettings();
    showToast('Team member saved!', 'success');
  } catch (e) { showErrorBanner(e.message); }
}

async function deleteTeamUserRow(username) {
  try {
    await api('/api/auth/users', { method: 'DELETE', body: JSON.stringify({ username }) });
    loadTeamAndLimitsSettings();
    showToast(`Removed ${username}`, 'info');
  } catch (e) { showErrorBanner(e.message); }
}

async function changeAdminPin() {
  try {
    await api('/api/auth/admin-pin', { method: 'POST', body: JSON.stringify({ pin: document.getElementById('newAdminPinInput').value }) });
    document.getElementById('newAdminPinInput').value = '';
    showToast('Admin PIN updated!', 'success');
    appendLog('Admin PIN updated.', 'success');
  } catch (e) { showErrorBanner(e.message); }
}

async function copyLiveRailwayEnvJson() {
  try {
    const res = await api('/api/admin/export-railway-env');
    const txt = JSON.stringify(res.railwayEnv || {}, null, 2);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(txt);
      showToast('Copied Live Railway .env JSON (includes URLs, Rules & hashed users)!', 'success');
    } else {
      const blob = new Blob([txt], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'studio-railway-env.json';
      a.click();
      showToast('Downloaded studio-railway-env.json!', 'success');
    }
  } catch (e) { showErrorBanner(e.message); }
}

async function downloadStudioBackup() {
  try {
    const res = await api('/api/admin/backup');
    const txt = JSON.stringify(res, null, 2);
    const blob = new Blob([txt], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `meta-studio-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    showToast('Downloaded full Studio backup!', 'success');
  } catch (e) { showErrorBanner(e.message); }
}

async function restoreStudioBackupFile(inputEl) {
  const file = inputEl?.files?.[0];
  if (!file) return;
  try {
    const txt = await file.text();
    const parsed = JSON.parse(txt);
    if (!confirm('Import this file? Accepted: Studio backup, Railway .env JSON or .env.json. Locations are merged by name — nothing saved here is deleted.')) return;
    const res = await api('/api/admin/restore', { method: 'POST', body: JSON.stringify(parsed) });
    if (Array.isArray(res.locations)) STATE.locations = res.locations;
    await refreshBootstrapQuiet();
    await loadRulesState();
    loadTeamAndLimitsSettings();
    if (typeof renderLocationsView === 'function' && document.getElementById('locationsListContainer')) renderLocationsView();
    const text = (res.summary && res.summary.text) || 'Imported.';
    alert(`Import complete\n\n${text}`);
    showToast(text, 'success');
  } catch (e) {
    showErrorBanner(`Restore failed: ${e.message}`);
  } finally {
    if (inputEl) inputEl.value = '';
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// DRAWERS, MODALS & LOGS HELPERS
// ══════════════════════════════════════════════════════════════════════════════
function toggleActivityDrawer(force) {
  const el = document.getElementById('activityDrawer');
  const open = force !== undefined ? force : el.classList.contains('hidden');
  el.classList.toggle('hidden', !open);
  if (open) renderTeamActivity();
}

function appendLog(msg, type = 'info') {
  const cls = type === 'error' ? 'text-rose-700' : type === 'success' ? 'text-emerald-700' : type === 'warn' ? 'text-amber-700' : 'text-slate-700';
  STATE.logs.unshift(`<div class="${cls}"><span class="text-slate-400 mr-1">[${new Date().toLocaleTimeString()}]</span>${esc(msg)}</div>`);
  if (STATE.logs.length > 100) STATE.logs.pop();
  debounceUi('activityLogFeed', () => {
    const feed = document.getElementById('activityLogFeed');
    if (feed) feed.innerHTML = STATE.logs.join('');
  }, 250);
}

function clearActivityLog() {
  STATE.logs = [];
  document.getElementById('activityLogFeed').innerHTML = '<div class="text-slate-400 italic">Cleared.</div>';
}

function renderTeamActivity() {
  const wrap = document.getElementById('teamActivityFeed');
  if (!wrap) return;
  wrap.innerHTML = (STATE.teamActivity || []).slice(0, 25).map(a => `
    <div class="rounded-lg border border-slate-200 p-2">
      <div class="flex justify-between text-[11px]"><strong class="text-slate-900">${esc(a.user)} · ${esc(a.module)}</strong><span class="text-slate-400">${esc(a.account)}</span></div>
      <p class="text-[11px] text-slate-600 mt-0.5">${esc(a.summary)}</p>
    </div>`).join('') || '<p class="text-slate-400">No team actions recorded yet.</p>';
}

function showLiveBanner(pct, label) {
  WORK_DOCK.live = { pct: pct || 0, label: label || 'Working…' };
  debounceUi('workDock', renderWorkDock, 120);
}

function hideLiveBanner() {
  WORK_DOCK.live = null;
  renderWorkDock();
}

function showToast(msg, type = 'info') {
  const wrap = document.getElementById('toastContainer');
  if (!wrap) return;
  const cls = type === 'success'
    ? 'bg-emerald-600 text-white border-emerald-700'
    : type === 'error'
      ? 'bg-rose-600 text-white border-rose-700'
      : type === 'warn'
        ? 'bg-amber-600 text-white border-amber-700'
        : 'bg-slate-900 text-white border-slate-800';
  const el = document.createElement('div');
  el.className = `pointer-events-auto rounded-xl border px-4 py-3 text-xs font-semibold shadow-xl flex items-start justify-between gap-3 ${cls}`;
  el.innerHTML = `<span class="break-words">${esc(msg)}</span><button onclick="this.parentElement.remove()" class="opacity-80 hover:opacity-100 shrink-0">✕</button>`;
  wrap.appendChild(el);
  setTimeout(() => { try { el.remove(); } catch { } }, type === 'error' ? 7000 : 4000);
}

function showErrorBanner(msg) {
  document.getElementById('errorAlertText').textContent = msg;
  document.getElementById('errorAlertBanner').classList.remove('hidden');
  showToast(msg, 'error');
  appendLog(msg, 'error');
}

function hideErrorBanner() {
  document.getElementById('errorAlertBanner').classList.add('hidden');
}

function closeModal(id) {
  document.getElementById(id).classList.add('hidden');
}

// ── Push Results: how the ad sets made by pushes are doing ──
async function openPushResults() {
  document.getElementById('modalPushResults').classList.remove('hidden');
  await loadPushResults();
}

async function loadPushResults() {
  const days = document.getElementById('pushResultsDays')?.value || '3';
  const tbl = document.getElementById('pushResultsTable');
  if (tbl) tbl.innerHTML = '<div class="p-4 text-slate-500">Reading spend &amp; sales from Meta...</div>';
  try {
    const d = await api(`/api/push-results?days=${encodeURIComponent(days)}`);
    STATE.pushResults = d;
    const fill = (id, vals, all) => {
      const el = document.getElementById(id);
      if (!el) return;
      const cur = el.value;
      el.innerHTML = `<option value="">${all}</option>` + vals.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
      if (vals.includes(cur)) el.value = cur;
    };
    fill('pushResultsKind', Array.from(new Set((d.rows || []).map(r => r.kind))).sort(), 'All push types');
    fill('pushResultsAcct', Array.from(new Set((d.rows || []).map(r => r.account))).sort(), 'All accounts');
    if (window.AcctMulti) {
      AcctMulti.enhance('pushResultsAcct', { onChange: () => renderPushResults() });
      AcctMulti.refresh('pushResultsAcct');
    }
    renderPushResults();
  } catch (e) {
    if (tbl) tbl.innerHTML = `<div class="p-4 text-rose-600">${esc(e.message)}</div>`;
  }
}

function renderPushResults() {
  const d = STATE.pushResults;
  const tbl = document.getElementById('pushResultsTable');
  const sum = document.getElementById('pushResultsSummary');
  if (!d || !tbl) return;
  const good = parseFloat(document.getElementById('pushResultsGoodCpt')?.value || '250') || 250;
  const kind = document.getElementById('pushResultsKind')?.value || '';
  const acctList = window.AcctMulti ? AcctMulti.list('pushResultsAcct') : [document.getElementById('pushResultsAcct')?.value || 'ALL'];
  const terms = String(document.getElementById('pushResultsSearch')?.value || '').toLowerCase().split(',').map(t => t.trim()).filter(Boolean);
  const rows = (d.rows || []).filter(r => (!kind || r.kind === kind)
    && (acctList.includes('ALL') || acctList.includes(r.account))
    && (!terms.length || terms.some(t => `${r.name} ${r.offer} ${r.lang} ${r.campaignName}`.toLowerCase().includes(t))));
  const tot = rows.reduce((a, r) => { a.spend += r.spend; a.sales += r.sales; if (r.sales > 0) a.withSale++; if (r.cpt && r.cpt <= good) a.good++; return a; }, { spend: 0, sales: 0, withSale: 0, good: 0 });
  const card = (label, val, cls = 'text-slate-900') => `<div class="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2"><div class="text-[10px] uppercase text-slate-500 font-semibold">${label}</div><div class="text-base font-bold ${cls}">${val}</div></div>`;
  if (sum) sum.innerHTML = card('Ad sets pushed', rows.length)
    + card('Spend · Sales', `₹${tot.spend.toLocaleString('en-IN')} · ${tot.sales}`)
    + card('Overall CPT', tot.sales ? `₹${Math.round(tot.spend / tot.sales)}` : '—', tot.sales && tot.spend / tot.sales <= good ? 'text-emerald-700' : 'text-rose-700')
    + card('Got a sale · Good CPT', `${tot.withSale}/${rows.length} · ${tot.good}`, 'text-indigo-700');
  if (!rows.length) { tbl.innerHTML = '<div class="p-4 text-slate-500">No pushed ad sets in this period yet. New ad sets are recorded from now on.</div>'; return; }
  const sorted = rows.slice().sort((a, b) => (Date.parse(b.at) - Date.parse(a.at)));
  tbl.innerHTML = `<table class="w-full text-[11px]">
    <thead class="bg-slate-50 text-slate-500 uppercase text-[10px]"><tr>
      <th class="p-1.5 text-left">Ad set</th><th class="p-1.5 text-left">Type</th><th class="p-1.5">Acct</th><th class="p-1.5">Age</th>
      <th class="p-1.5 text-right">Spend</th><th class="p-1.5 text-right">Sales</th><th class="p-1.5 text-right">CPT</th><th class="p-1.5">Status</th></tr></thead>
    <tbody class="divide-y divide-slate-100">${sorted.map(r => {
    const cptCls = r.cpt == null ? (r.spend > good ? 'text-rose-600 font-semibold' : 'text-slate-400') : r.cpt <= good ? 'text-emerald-700 font-bold' : 'text-rose-600 font-semibold';
    const age = r.hours < 48 ? `${r.hours}h` : `${Math.round(r.hours / 24)}d`;
    return `<tr>
        <td class="p-1.5 max-w-[280px]"><div class="font-semibold text-slate-800 truncate" title="${esc(r.name)}">${esc(r.name)}</div><div class="text-[10px] text-slate-500 truncate" title="${esc(r.campaignName)}">${esc(r.campaignName)}${r.source ? ` · from ${esc(r.source)}` : ''}</div></td>
        <td class="p-1.5">${esc(r.kind)}</td>
        <td class="p-1.5 text-center">${esc(r.account)}</td>
        <td class="p-1.5 text-center">${age}</td>
        <td class="p-1.5 text-right">₹${r.spend.toLocaleString('en-IN')}</td>
        <td class="p-1.5 text-right">${r.sales}</td>
        <td class="p-1.5 text-right ${cptCls}">${r.cpt == null ? (r.spend ? 'no sale' : '—') : `₹${r.cpt}`}</td>
        <td class="p-1.5 text-center text-[10px] ${r.error ? 'text-rose-600' : 'text-slate-500'}" title="${esc(r.error || '')}">${esc(r.error ? 'error' : (r.status || '').replace(/_/g, ' ').toLowerCase())}</td>
      </tr>`;
  }).join('')}</tbody></table>`;
}

// ══════════════════════════════════════════════════════════════════════════════
// LAUNCH ROW MAX ADS + TOP ADS PICKER MODAL (SHARED BY CAMP LAUNCH & AD SET LAUNCH)
// ══════════════════════════════════════════════════════════════════════════════
async function setRowMaxAds(targetKind, idx) {
  const arr = targetKind === 'asl' ? STATE.aslAdSets : STATE.builderAdSets;
  const as = arr[idx];
  if (!as) return;
  if (!as.offer || !as.lang) return showErrorBanner('Select a Root folder and Language first.');
  try {
    if (as.mediaSource === 'top_ads') {
      const d = await api(`/api/top-ads/list?product=${encodeURIComponent(as.product)}&offer=${encodeURIComponent(as.offer)}&lang=${encodeURIComponent(as.lang)}&maxCpt=${as.maxCpt || 250}`);
      const list = d.ads || [];
      if (!list.length) return showErrorBanner(`No Top Ads found for ${as.product}/${as.offer}/${as.lang} <= ₹${as.maxCpt || 250}. Try clicking "Pick Top Ads -> Rescan Live Top Ads".`);
      as.adsCount = Math.min(50, list.length);
      as.topAdIds = list.slice(0, as.adsCount).map(x => x.uid);
      showToast(`Set Max Ads to ${as.adsCount} Top Ads (${list.length} available)`, 'success');
    } else {
      as.driveAdNumbers = [];
      as.driveAdNumbersText = '';
      const acctName = targetKind === 'asl'
        ? (window.AcctMulti ? AcctMulti.list('aslAccountFilter').filter(x => x !== 'ALL')[0] : '') || ''
        : (STATE.builderMultiMode ? (STATE.builderMultiAccounts[0] || '') : (document.getElementById('fAccount')?.value || ''));
      const d = await api(`/api/drive/preview?product=${encodeURIComponent(as.product)}&offer=${encodeURIComponent(as.offer)}&lang=${encodeURIComponent(as.lang)}&start=${as.driveStartNum || 1}&count=100${acctName ? `&account=${encodeURIComponent(acctName)}` : ''}`);
      const avail = Number(d.totalAvailable || 0);
      if (!avail) return showErrorBanner(d.reason || `No files found from #${as.driveStartNum || 1}.`);
      as.adsCount = Math.min(50, avail);
      showToast(`Set Max Ads to ${as.adsCount} (${avail} available in Drive from #${as.driveStartNum || 1})`, 'success');
    }
    if (targetKind === 'asl') renderAslAdSets();
    else { renderBuilderAdSets(); updateNamePreview(); }
  } catch (e) { showErrorBanner(e.message); }
}

async function openPickTopAdsModal(targetKind, idx) {
  const arr = targetKind === 'asl' ? STATE.aslAdSets : STATE.builderAdSets;
  const as = arr[idx];
  if (!as) return;
  if (!as.offer || !as.lang) return showErrorBanner('Select a Root folder and Language first before picking Top Ads.');
  STATE.pickTopAdsCtx = { targetKind, idx, selected: new Set((as.topAdIds || []).map(String)), ads: [] };
  document.getElementById('pickTopAdsTitle').textContent = `Pick Top Ads — ${as.product} / ${as.offer} / ${as.lang}`;
  document.getElementById('pickTopAdsCpt').value = as.maxCpt || 250;
  document.getElementById('modalPickTopAds').classList.remove('hidden');
  await refreshPickTopAdsList(false);
}

async function refreshPickTopAdsList(forceRescan = false) {
  const ctx = STATE.pickTopAdsCtx;
  if (!ctx) return;
  const arr = ctx.targetKind === 'asl' ? STATE.aslAdSets : STATE.builderAdSets;
  const as = arr[ctx.idx];
  if (!as) return;
  const maxCpt = parseFloat(document.getElementById('pickTopAdsCpt').value) || 250;
  document.getElementById('pickTopAdsScrollList').innerHTML = '<div class="p-6 text-center text-slate-500">Scanning Top Ads...</div>';
  try {
    const d = await api(`/api/top-ads/list?product=${encodeURIComponent(as.product)}&offer=${encodeURIComponent(as.offer)}&lang=${encodeURIComponent(as.lang)}&maxCpt=${maxCpt}${forceRescan ? '&refresh=1' : ''}`);
    ctx.ads = d.ads || [];
    document.getElementById('pickTopAdsSub').textContent = `${ctx.ads.length} Top Ad(s) <= ₹${maxCpt} found for ${as.product}/${as.offer}/${as.lang}${d.window ? ` (${d.window.since} to ${d.window.until})` : ''}. Scroll & tick to pick.`;
    renderPickTopAdsScrollList();
  } catch (e) {
    document.getElementById('pickTopAdsScrollList').innerHTML = `<div class="p-4 text-rose-600">${esc(e.message)}</div>`;
  }
}

function renderPickTopAdsScrollList() {
  const ctx = STATE.pickTopAdsCtx;
  if (!ctx) return;
  const wrap = document.getElementById('pickTopAdsScrollList');
  if (!ctx.ads.length) {
    wrap.innerHTML = '<div class="p-6 text-center text-slate-400">No Top Ads found for this Root & Language under the CPT limit. Click <strong>Rescan Live Top Ads</strong> to pull fresh data.</div>';
    return;
  }
  wrap.innerHTML = ctx.ads.map(ad => `
    <label class="flex items-center justify-between gap-2 p-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 cursor-pointer">
      <div class="flex items-center gap-2.5 min-w-0">
        <input type="checkbox" ${ctx.selected.has(ad.uid) ? 'checked' : ''} onchange="STATE.pickTopAdsCtx.selected[this.checked ? 'add' : 'delete']('${esc(ad.uid)}')" class="rounded border-slate-300" />
        <div class="min-w-0">
          <p class="font-bold text-slate-900 truncate">${esc(ad.adName)}</p>
          <p class="text-[11px] text-slate-500 truncate">${esc(ad.account)} · ${esc(ad.state)} · ${esc(ad.adsetName)}</p>
        </div>
      </div>
      <div class="text-right shrink-0">
        <span class="inline-block px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold">₹${ad.cpt} CPT</span>
        <p class="text-[11px] text-slate-500 mt-0.5">${ad.sales} sales · ₹${ad.spend}</p>
      </div>
    </label>`).join('');
}

function togglePickTopAdsAll(checked) {
  const ctx = STATE.pickTopAdsCtx;
  if (!ctx) return;
  if (checked) ctx.ads.slice(0, 50).forEach(a => ctx.selected.add(a.uid));
  else ctx.selected.clear();
  renderPickTopAdsScrollList();
}

function applyPickedTopAdsToRow() {
  const ctx = STATE.pickTopAdsCtx;
  if (!ctx) return;
  const arr = ctx.targetKind === 'asl' ? STATE.aslAdSets : STATE.builderAdSets;
  const as = arr[ctx.idx];
  if (as) {
    as.maxCpt = parseFloat(document.getElementById('pickTopAdsCpt').value) || 250;
    as.topAdIds = Array.from(ctx.selected);
    if (as.topAdIds.length) as.adsCount = Math.min(50, as.topAdIds.length);
  }
  closeModal('modalPickTopAds');
  if (ctx.targetKind === 'asl') renderAslAdSets();
  else { renderBuilderAdSets(); updateNamePreview(); }
}

async function useBestAdsForRow(targetKind, idx) {
  const arr = targetKind === 'asl' ? STATE.aslAdSets : STATE.builderAdSets;
  const as = arr[idx];
  if (!as) return;
  if (!as.offer || !as.lang) return showErrorBanner('Select a Root folder and Language first before fetching Best ads.');
  const maxCpt = as.maxCpt || 250;
  const limit = Math.min(50, Math.max(1, Number(as.adsCount) || 6));
  try {
    const d = await api(`/api/top-ads/list?product=${encodeURIComponent(as.product)}&offer=${encodeURIComponent(as.offer)}&lang=${encodeURIComponent(as.lang)}&maxCpt=${maxCpt}`);
    const ads = d.ads || [];
    if (!ads.length) {
      return showErrorBanner(d.scannedAt
        ? `No cached Top Ads (<= ₹${maxCpt}) found for ${as.product} / ${as.offer} / ${as.lang}. Click Refresh Top Ads in the Top Ads tab if needed.`
        : 'No 7-day Top Ads cache saved yet. Open Top Ads and click Refresh Top Ads once.');
    }
    const picked = ads.slice(0, limit).map(a => a.uid);
    as.mediaSource = 'top_ads';
    as.maxCpt = maxCpt;
    as.topAdIds = picked;
    if (targetKind === 'asl') renderAslAdSets();
    else { renderBuilderAdSets(); updateNamePreview(); }
    showToast(`Loaded ${picked.length} Best ad(s) for ${as.offer} / ${as.lang} from cached 7-day data (best CPT ₹${ads[0].cpt}).`, 'success');
  } catch (e) { showErrorBanner(e.message); }
}

async function applyBestToAllBuilderRows() {
  if (!STATE.builderAdSets.length) return;
  let updated = 0;
  let missing = 0;
  for (let i = 0; i < STATE.builderAdSets.length; i++) {
    const as = STATE.builderAdSets[i];
    if (!as.offer || !as.lang) { missing++; continue; }
    const maxCpt = as.maxCpt || 250;
    const limit = Math.min(50, Math.max(1, Number(as.adsCount) || 6));
    try {
      const d = await api(`/api/top-ads/list?product=${encodeURIComponent(as.product)}&offer=${encodeURIComponent(as.offer)}&lang=${encodeURIComponent(as.lang)}&maxCpt=${maxCpt}`);
      const ads = d.ads || [];
      if (ads.length) {
        as.mediaSource = 'top_ads';
        as.maxCpt = maxCpt;
        as.topAdIds = ads.slice(0, limit).map(a => a.uid);
        updated++;
      } else missing++;
    } catch { missing++; }
  }
  renderBuilderAdSets();
  updateNamePreview();
  if (updated) showToast(`Applied cached Best Top Ads to ${updated} ad set row(s)${missing ? ` (${missing} had no cached winners)` : ''}.`, 'success');
  else showErrorBanner('No matching cached Top Ads found. Open the Top Ads tab and run Refresh Top Ads once.');
}

function canonBestSetsStates(locStr) {
  const parts = String(locStr || '').split(/\|\||[,+&]+/).map(s => s.trim()).filter(Boolean);
  const out = new Set();
  for (const raw of parts) {
    const k = raw.toLowerCase().replace(/\bpin\s*codes?\b/gi, '').trim();
    if (!k || k === 'pan india' || k === 'all' || k === 'tier 1 cities') return null; // null = no state restriction
    if (k === 'south' || k === 'south 4 states') {
      ['Andhra Pradesh', 'Telangana', 'APTS', 'Karnataka', 'Tamil Nadu', 'Kerala'].forEach(x => out.add(x));
    } else if (k === 'apts' || k.includes('andhra') || k.includes('telangana')) {
      out.add('APTS'); out.add('Andhra Pradesh'); out.add('Telangana');
    } else if (k === 'mh' || k.includes('maharashtra') || k.includes('mumbai') || k.includes('pune')) {
      out.add('Maharashtra');
    } else if (k === 'up' || k.includes('uttar pradesh')) {
      if (k.includes('delhi')) { out.add('Delhi UP'); out.add('Delhi'); }
      else out.add('Uttar Pradesh');
    } else if (k.includes('bihar')) {
      out.add('Bihar');
    } else if (k.includes('delhi') && (k.includes('hr') || k.includes('haryana'))) {
      out.add('Delhi HR'); out.add('Delhi');
    } else if (k.includes('delhi') || k === 'dl') {
      out.add('Delhi Main'); out.add('Delhi');
    } else if (k === 'rj' || k.includes('rajasthan')) {
      out.add('Rajasthan');
    } else if (k === 'wb' || k.includes('west bengal') || k.includes('bengal')) {
      out.add('West Bengal');
    } else if (k === 'ka' || k.includes('karnataka')) {
      out.add('Karnataka');
    } else if (k === 'tn' || k.includes('tamil')) {
      out.add('Tamil Nadu');
    } else if (k === 'kl' || k.includes('kerala')) {
      out.add('Kerala');
    } else if (k === 'gj' || k.includes('gujarat')) {
      out.add('Gujarat');
    } else if (k === 'mp' || k.includes('madhya pradesh')) {
      out.add('Madhya Pradesh');
    } else if (k === 'hr' || k.includes('haryana')) {
      out.add('Haryana');
    } else if (k === 'pb' || k.includes('punjab')) {
      out.add('Punjab');
    } else if (k === 'od' || k.includes('odisha') || k.includes('orissa')) {
      out.add('Odisha');
    } else {
      out.add(raw.replace(/\bpin\s*codes?\b/gi, '').trim());
    }
  }
  return out.size ? out : null;
}

// ── BEST AD SETS & BEST ADS BUILDER MODAL ────────────────────────────────────
async function openBestAdSetsModal({ forceRescan = false } = {}) {
  const modal = document.getElementById('modalBestAdSetsBuilder');
  if (!modal) return;
  modal.classList.remove('hidden');

  const prodEl = document.getElementById('bestSetsProduct');
  const bProd = document.getElementById('fProduct')?.value || 'AT';
  if (prodEl && !forceRescan) prodEl.value = bProd;

  const stLbl = document.getElementById('bestSetsBuilderStateLbl');
  const bState = document.getElementById('fState')?.value || 'APTS';
  if (stLbl) stLbl.textContent = locNameLabel(bState);
  const scopeStateOpt = document.getElementById('bestSetsScopeStateOpt');
  if (scopeStateOpt) scopeStateOpt.textContent = `Over State Only (${locNameLabel(bState)})`;

  const listEl = document.getElementById('bestAdSetsList');
  if (forceRescan || !STATE.topAdsData || !Array.isArray(STATE.topAdsData.ads) || !STATE.topAdsData.ads.length) {
    if (listEl) listEl.innerHTML = '<div class="p-8 text-center text-slate-500">Scanning live Top Ads across accounts...</div>';
    try {
      const res = await api(forceRescan ? '/api/top-ads/scan' : '/api/top-ads/cache', forceRescan
        ? { method: 'POST', body: JSON.stringify({ accounts: ['ALL'], maxCpt: parseFloat(document.getElementById('bestSetsMaxCpt')?.value) || 250 }) }
        : {});
      if (res && Array.isArray(res.ads) && res.ads.length) {
        STATE.topAdsData = res;
      } else if (!forceRescan) {
        const scanned = await api('/api/top-ads/scan', { method: 'POST', body: JSON.stringify({ accounts: ['ALL'], maxCpt: parseFloat(document.getElementById('bestSetsMaxCpt')?.value) || 250 }) });
        if (scanned && Array.isArray(scanned.ads)) STATE.topAdsData = scanned;
      }
    } catch (e) {
      if (listEl) listEl.innerHTML = `<div class="p-6 text-center text-rose-600">${esc(e.message)}</div>`;
      return;
    }
  }
  rebuildBestAdSetsCandidates({ autoSelect: true });
}

function rebuildBestAdSetsCandidates({ autoSelect = false } = {}) {
  const data = STATE.topAdsData || {};
  const rawBestAds = Array.isArray(data.ads) ? data.ads : [];
  const rawBackupAds = Array.isArray(data.backupAds) ? data.backupAds : [];
  const allAds = [...rawBestAds, ...rawBackupAds];
  const maxCpt = parseFloat(document.getElementById('bestSetsMaxCpt')?.value) || 250;
  const backupCpt = Math.max(maxCpt, parseFloat(document.getElementById('bestSetsBackupCpt')?.value) || 350);
  const backupMinSales = Math.max(1, parseInt(document.getElementById('bestSetsBackupSales')?.value, 10) || 1);
  const adsPerSet = Math.max(1, Math.min(50, parseInt(document.getElementById('bestSetsAdsPerSet')?.value, 10) || 6));
  const scopeMode = document.getElementById('bestSetsScope')?.value || 'all';
  const bState = document.getElementById('fState')?.value || 'APTS';
  const scopeStateOpt = document.getElementById('bestSetsScopeStateOpt');
  if (scopeStateOpt) scopeStateOpt.textContent = `Over State Only (${locNameLabel(bState)})`;
  const targetStatesSet = scopeMode === 'state' ? canonBestSetsStates(bState) : null;

  const scopedAds = targetStatesSet
    ? allAds.filter(a => {
      const adStates = canonBestSetsStates(a.state || '');
      if (!adStates) return false;
      for (const s of adStates) { if (targetStatesSet.has(s)) return true; }
      return false;
    })
    : allAds;

  const hint = document.getElementById('bestAdSetsWindowHint');
  if (hint && data.window) {
    const bestCnt = scopedAds.filter(a => Number(a.cpt || 999999) <= maxCpt).length;
    const bakCnt = scopedAds.filter(a => Number(a.cpt || 999999) > maxCpt && Number(a.cpt || 999999) <= backupCpt && Number(a.sales || 0) >= backupMinSales).length;
    hint.textContent = scopeMode === 'state' && targetStatesSet
      ? `Source: ${data.window.since || ''}..${data.window.until || ''} · ${locNameLabel(bState)}: ${bestCnt} best (≤₹${maxCpt}) + ${bakCnt} sales backups (≤₹${backupCpt}) · rest from Drive.`
      : `Source: ${data.window.since || ''}..${data.window.until || ''} · ${bestCnt} best (≤₹${maxCpt}) + ${bakCnt} sales backups (≤₹${backupCpt}) · rest from Drive.`;
  }

  const byKey = new Map();
  const seenUid = new Set();
  for (const a of scopedAds) {
    const uidKey = String(a.uid || a.adId);
    if (seenUid.has(uidKey)) continue;
    seenUid.add(uidKey);
    const cpt = Number(a.cpt || 999999);
    const sales = Number(a.sales || 0);
    const isRank1 = cpt > 0 && cpt <= maxCpt;
    const isRank2 = !isRank1 && cpt > 0 && cpt <= backupCpt && sales >= backupMinSales;
    if (!isRank1 && !isRank2) continue;
    const prod = String(a.product || 'AT').toUpperCase();
    const offer = String(a.offer || '').trim() || 'General';
    const lang = uiLangOrHindi(a.lang || '');
    const key = `${prod}::${offer.toLowerCase()}::${lang.toLowerCase()}`;
    if (!byKey.has(key)) {
      byKey.set(key, {
        key,
        product: prod,
        offer,
        lang,
        rank1Ads: [],
        rank2Ads: [],
        ads: [],
        states: new Set(),
        accounts: new Set(),
        adsetNames: new Set(),
        totalSpend: 0,
        totalSales: 0,
        bestCpt: Number(cpt || 999999),
        newestCreatedMs: 0,
        newestCreatedTime: ''
      });
    }
    const g = byKey.get(key);
    const tagged = { ...a, _tier: isRank1 ? 1 : 2 };
    if (isRank1) g.rank1Ads.push(tagged);
    else g.rank2Ads.push(tagged);
    g.states.add(a.state || 'Unmapped');
    g.accounts.add(a.account);
    if (a.adsetName) g.adsetNames.add(a.adsetName);
    g.totalSpend += Number(a.spend || 0);
    g.totalSales += sales;
    if (cpt < g.bestCpt) g.bestCpt = cpt;
    const ms = parseMetaDateMs(a.createdTime);
    if (ms > g.newestCreatedMs) {
      g.newestCreatedMs = ms;
      g.newestCreatedTime = a.createdTime;
    }
  }

  const candidates = Array.from(byKey.values()).map(g => {
    g.rank1Ads.sort((a, b) => compareTopPerf(a.sales, a.cpt, b.sales, b.cpt, maxCpt) || (Number(b.spend) - Number(a.spend)));
    g.rank2Ads.sort((a, b) => compareTopPerf(a.sales, a.cpt, b.sales, b.cpt, maxCpt) || (Number(b.spend) - Number(a.spend)));
    g.ads = [...g.rank1Ads, ...g.rank2Ads];
    g.tierRank = g.rank1Ads.length > 0 ? 1 : 2;
    g.totalSales = Math.round(g.totalSales * 100) / 100;
    g.avgCpt = g.totalSales > 0 ? Math.round(g.totalSpend / g.totalSales) : g.bestCpt;
    g.statesList = Array.from(g.states).sort();
    g.accountsList = Array.from(g.accounts).sort();
    return g;
  }).sort((a, b) => (a.tierRank - b.tierRank) || compareTopPerf(a.totalSales, a.avgCpt || a.bestCpt, b.totalSales, b.avgCpt || b.bestCpt, maxCpt));

  const prev = STATE.bestAdSetsCtx || {};
  const pickedAdsByKey = autoSelect ? {} : (prev.pickedAdsByKey || {});
  for (const g of candidates) {
    if (!pickedAdsByKey[g.key]) {
      pickedAdsByKey[g.key] = new Set(g.ads.slice(0, adsPerSet).map(x => String(x.uid)));
    } else {
      const validUids = new Set(g.ads.map(x => String(x.uid)));
      for (const id of Array.from(pickedAdsByKey[g.key])) {
        if (!validUids.has(id)) pickedAdsByKey[g.key].delete(id);
      }
      if (!pickedAdsByKey[g.key].size) pickedAdsByKey[g.key] = new Set(g.ads.slice(0, adsPerSet).map(x => String(x.uid)));
    }
  }
  STATE.bestAdSetsCtx = {
    candidates,
    selectedKeys: autoSelect ? new Set() : (prev.selectedKeys || new Set()),
    pickedAdsByKey,
    expandedKeys: prev.expandedKeys || new Set(),
    sort: prev.sort || 'cpt_asc'
  };
  if (autoSelect) autoSelectBestAdSetsTopN();
  else renderBestAdSetsModalList();
}

function getFilteredBestAdSetCandidates() {
  const ctx = STATE.bestAdSetsCtx;
  if (!ctx) return [];
  const prodF = document.getElementById('bestSetsProduct')?.value || 'ALL';
  const matchState = !!document.getElementById('bestSetsMatchStateLang')?.checked;
  const builderState = document.getElementById('fState')?.value || 'PAN India';
  const q = String(document.getElementById('bestSetsSearch')?.value || '').trim();
  const excQ = String(document.getElementById('bestSetsSearchExclude')?.value || '').trim();

  const list = ctx.candidates.filter(g => {
    if (prodF !== 'ALL' && g.product !== prodF) return false;
    if (matchState && !isLangAllowedForStateUi(g.lang, builderState)) return false;
    const hay = [g.product, g.offer, g.lang, ...g.statesList, ...g.accountsList, ...Array.from(g.adsetNames)];
    if (excQ && matchesMultiSearch(excQ, hay)) return false;
    if (q && !matchesMultiSearch(q, hay)) return false;
    return true;
  });

  const adsPerSet = Math.max(1, Math.min(50, parseInt(document.getElementById('bestSetsAdsPerSet')?.value, 10) || 6));
  const [metric, dir] = String(ctx.sort || 'cpt_asc').split('_');
  const val = g => {
    if (metric === 'sales') return Number(g.totalSales || 0);
    if (metric === 'spend') return Number(g.totalSpend || 0);
    if (metric === 'created') return Number(g.newestCreatedMs || 0);
    return Number(g.bestCpt || 999999);
  };
  list.sort((a, b) => (a.tierRank - b.tierRank) || (dir === 'asc' ? val(a) - val(b) : val(b) - val(a)));
  return list;
}

function summarizeBestAdSetPicked(g, pickedSet, adsPerSet) {
  let r1 = 0;
  let r2 = 0;
  for (const a of (g.ads || [])) {
    if (!pickedSet.has(String(a.uid))) continue;
    if (a._tier === 2) r2++;
    else r1++;
  }
  const drive = Math.max(0, adsPerSet - (r1 + r2));
  return { r1, r2, drive, total: Math.max(adsPerSet, r1 + r2) };
}

function toggleBestSetsSort(metric) {
  const ctx = STATE.bestAdSetsCtx;
  if (!ctx) return;
  const cur = ctx.sort || 'cpt_asc';
  const defDir = metric === 'cpt' ? 'asc' : 'desc';
  const altDir = defDir === 'asc' ? 'desc' : 'asc';
  ctx.sort = cur === `${metric}_${defDir}` ? `${metric}_${altDir}` : `${metric}_${defDir}`;
  ['cpt', 'sales', 'spend', 'created'].forEach(m => {
    const btn = document.getElementById(`bestSetsSortBtn-${m}`);
    if (!btn) return;
    const lbl = m === 'cpt' ? 'CPT' : (m === 'sales' ? 'Sales' : (m === 'spend' ? 'Spend' : 'Created'));
    const on = ctx.sort.startsWith(`${m}_`);
    const descLbl = m === 'created' ? '↓ Newest' : '↓ High→Low';
    const ascLbl = m === 'created' ? '↑ Oldest' : '↑ Low→High';
    btn.textContent = on ? `${lbl} ${ctx.sort.endsWith('desc') ? descLbl : ascLbl}` : `${lbl} ⇅`;
    btn.className = on
      ? 'rounded-lg border border-indigo-400 bg-indigo-50 px-2 py-1 text-[11px] font-bold text-indigo-700'
      : 'rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700';
  });
  renderBestAdSetsModalList();
}

function autoSelectBestAdSetsTopN() {
  const ctx = STATE.bestAdSetsCtx;
  if (!ctx) return;
  const n = Math.max(1, Math.min(25, parseInt(document.getElementById('bestSetsTargetCount')?.value, 10) || 6));
  const adsPerSet = Math.max(1, Math.min(50, parseInt(document.getElementById('bestSetsAdsPerSet')?.value, 10) || 6));
  const visible = getFilteredBestAdSetCandidates();
  ctx.selectedKeys.clear();
  visible.slice(0, n).forEach(g => {
    ctx.selectedKeys.add(g.key);
    ctx.pickedAdsByKey[g.key] = new Set(g.ads.slice(0, adsPerSet).map(a => String(a.uid)));
  });
  renderBestAdSetsModalList();
}

function selectAllBestAdSets(val) {
  const ctx = STATE.bestAdSetsCtx;
  if (!ctx) return;
  if (!val) ctx.selectedKeys.clear();
  else getFilteredBestAdSetCandidates().forEach(g => ctx.selectedKeys.add(g.key));
  renderBestAdSetsModalList();
}

function syncBestAdSetsDefaultAdLimit() {
  const ctx = STATE.bestAdSetsCtx;
  if (!ctx) return;
  const adsPerSet = Math.max(1, Math.min(50, parseInt(document.getElementById('bestSetsAdsPerSet')?.value, 10) || 6));
  for (const g of ctx.candidates) {
    ctx.pickedAdsByKey[g.key] = new Set(g.ads.slice(0, adsPerSet).map(a => String(a.uid)));
  }
  renderBestAdSetsModalList();
}

function toggleBestAdSetChecked(key, checked) {
  const ctx = STATE.bestAdSetsCtx;
  if (!ctx) return;
  ctx.selectedKeys[checked ? 'add' : 'delete'](key);
  updateBestAdSetsFooter();
}

function toggleBestAdSetExpand(key) {
  const ctx = STATE.bestAdSetsCtx;
  if (!ctx) return;
  if (ctx.expandedKeys.has(key)) ctx.expandedKeys.delete(key);
  else ctx.expandedKeys.add(key);
  renderBestAdSetsModalList();
}

function toggleBestAdSetSingleAd(key, adUid, checked) {
  const ctx = STATE.bestAdSetsCtx;
  if (!ctx) return;
  if (!ctx.pickedAdsByKey[key]) ctx.pickedAdsByKey[key] = new Set();
  ctx.pickedAdsByKey[key][checked ? 'add' : 'delete'](String(adUid));
  if (checked) ctx.selectedKeys.add(key);
  renderBestAdSetsModalList();
}

function updateBestAdSetsFooter() {
  const ctx = STATE.bestAdSetsCtx;
  const el = document.getElementById('bestAdSetsFooterSummary');
  if (!ctx || !el) return;
  const adsPerSet = Math.max(1, Math.min(50, parseInt(document.getElementById('bestSetsAdsPerSet')?.value, 10) || 6));
  let sets = 0;
  let r1 = 0;
  let r2 = 0;
  let drive = 0;
  for (const g of ctx.candidates) {
    if (!ctx.selectedKeys.has(g.key)) continue;
    sets++;
    const s = summarizeBestAdSetPicked(g, ctx.pickedAdsByKey[g.key] || new Set(), adsPerSet);
    r1 += s.r1;
    r2 += s.r2;
    drive += s.drive;
  }
  const parts = [];
  if (r1) parts.push(`${r1} Best`);
  if (r2) parts.push(`${r2} Backup Sales`);
  if (drive) parts.push(`${drive} Drive`);
  el.textContent = `${sets} Best Ad Set(s) selected · ${r1 + r2 + drive} ad(s) queued${parts.length ? ` (${parts.join(' + ')})` : ''}`;
}

function renderBestAdSetsModalList() {
  const wrap = document.getElementById('bestAdSetsList');
  const ctx = STATE.bestAdSetsCtx;
  if (!wrap || !ctx) return;
  const rows = getFilteredBestAdSetCandidates();
  const adsPerSet = Math.max(1, Math.min(50, parseInt(document.getElementById('bestSetsAdsPerSet')?.value, 10) || 6));
  if (!rows.length) {
    wrap.innerHTML = '<div class="p-8 text-center text-slate-400">No Best Ad Sets or Sales Backups match these filters. Try raising Max / Backup CPT, unchecking "Match State Languages", or clicking <strong>Rescan Live Top Ads</strong>.</div>';
    updateBestAdSetsFooter();
    return;
  }
  wrap.innerHTML = rows.map(g => {
    const isSel = ctx.selectedKeys.has(g.key);
    const isExp = ctx.expandedKeys.has(g.key);
    const pickedSet = ctx.pickedAdsByKey[g.key] || new Set();
    const sum = summarizeBestAdSetPicked(g, pickedSet, adsPerSet);
    const badgeParts = [];
    if (sum.r1) badgeParts.push(`${sum.r1} best`);
    if (sum.r2) badgeParts.push(`${sum.r2} sales`);
    if (sum.drive) badgeParts.push(`${sum.drive} Drive`);
    const safeKey = esc(g.key);
    return `
      <div class="rounded-xl border ${isSel ? 'border-indigo-300 bg-white shadow-sm' : 'border-slate-200 bg-white/80'} overflow-hidden">
        <div class="p-2.5 flex flex-wrap items-center justify-between gap-2">
          <label class="flex items-center gap-2 cursor-pointer min-w-0 flex-1">
            <input type="checkbox" ${isSel ? 'checked' : ''} onchange="toggleBestAdSetChecked('${safeKey}', this.checked)" class="rounded border-slate-300" />
            <div class="min-w-0">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="px-1.5 py-0.5 rounded bg-slate-900 text-white text-[10px] font-bold">${esc(g.product)}</span>
                <span class="font-bold text-slate-900">${esc(g.offer)} — ${esc(g.lang)}</span>
                ${g.tierRank === 1
        ? `<span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 text-[10px] font-bold">Best ₹${g.bestCpt}</span>`
        : `<span class="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-bold">Rank 2 Sales · ₹${g.bestCpt}</span>`}
                <span class="text-[11px] text-slate-500">${g.totalSales}s · ₹${Math.round(g.totalSpend)}</span>
              </div>
              <p class="text-[10px] text-slate-500 truncate mt-0.5">${esc(g.accountsList.join(', '))} · ${esc(g.statesList.slice(0, 4).join(', '))}${g.newestCreatedTime ? ` · Created ${esc(String(g.newestCreatedTime).slice(0, 10))}` : ''}</p>
            </div>
          </label>
          <div class="flex items-center gap-2 shrink-0">
            <span class="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-800 text-[11px] font-bold">${badgeParts.join(' + ') || `0/${adsPerSet} ads`}</span>
            <button type="button" onclick="toggleBestAdSetExpand('${safeKey}')" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-[11px] font-semibold">
              ${isExp ? 'Hide Ads ▴' : 'Pick Ads ▾'}
            </button>
          </div>
        </div>
        ${isExp ? `
          <div class="border-t border-slate-100 bg-slate-50 p-2 grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-56 overflow-y-auto thin-scroll">
            ${g.ads.slice(0, 50).map(a => {
          const adChecked = pickedSet.has(String(a.uid));
          const isBak = a._tier === 2;
          return `
                <label class="rounded-lg border ${adChecked ? (isBak ? 'border-amber-300 bg-amber-50/30' : 'border-emerald-300 bg-white') : 'border-slate-200 bg-white/60'} p-2 flex items-center justify-between gap-2 cursor-pointer text-[11px]">
                  <span class="flex items-center gap-1.5 min-w-0">
                    <input type="checkbox" ${adChecked ? 'checked' : ''} onchange="toggleBestAdSetSingleAd('${safeKey}', '${esc(a.uid)}', this.checked)" class="rounded border-slate-300 shrink-0" />
                    <span class="min-w-0">
                      <span class="font-semibold text-slate-800 block truncate" title="${esc(a.adName)}">${isBak ? '<span class="text-[9px] font-bold px-1 py-0.5 rounded bg-amber-100 text-amber-800 mr-1">Rank 2</span>' : ''}${esc(a.adName)}</span>
                      <span class="text-[10px] text-slate-400 block truncate">${esc(a.account)} · ${esc(a.state)} · ${esc(a.adsetName)}</span>
                    </span>
                  </span>
                  <span class="shrink-0 text-right">
                    <span class="font-bold ${isBak ? 'text-amber-700' : 'text-emerald-700'} block">₹${a.cpt}</span>
                    <span class="text-[10px] text-slate-500">${a.sales}s · ₹${a.spend}</span>
                  </span>
                </label>`;
        }).join('')}
          </div>` : ''}
      </div>`;
  }).join('');
  updateBestAdSetsFooter();
}

function applyBestAdSetsModalToBuilder() {
  const ctx = STATE.bestAdSetsCtx;
  if (!ctx) return;
  const maxCpt = parseFloat(document.getElementById('bestSetsMaxCpt')?.value) || 250;
  const backupCpt = Math.max(maxCpt, parseFloat(document.getElementById('bestSetsBackupCpt')?.value) || 350);
  const backupMinSales = Math.max(1, parseInt(document.getElementById('bestSetsBackupSales')?.value, 10) || 1);
  const adsPerSet = Math.max(1, Math.min(50, parseInt(document.getElementById('bestSetsAdsPerSet')?.value, 10) || 6));
  const defBudget = parseFloat(document.getElementById('fBudget')?.value) || 500;
  const defBidStrat = document.getElementById('fBidStrategy')?.value || 'Cost Cap';
  const defBid = defBidStrat === 'Highest Volume' ? 0 : (parseFloat(document.getElementById('fBid')?.value) || 0);
  const matchState = !!document.getElementById('bestSetsMatchStateLang')?.checked;
  const builderState = document.getElementById('fState')?.value || 'PAN India';

  const visibleChosen = getFilteredBestAdSetCandidates().filter(g => ctx.selectedKeys.has(g.key));
  const fallbackChosen = visibleChosen.length
    ? visibleChosen
    : ctx.candidates.filter(g => ctx.selectedKeys.has(g.key) && (!matchState || isLangAllowedForStateUi(g.lang, builderState)));
  if (!fallbackChosen.length) {
    return showErrorBanner('Select at least one Best Ad Set matching this state’s allowed languages first.');
  }

  STATE.builderAdSets = fallbackChosen.map(g => {
    const pickedSet = ctx.pickedAdsByKey[g.key] || new Set();
    // Order picked ads Rank 1 first, then Rank 2 backups
    const orderedPicked = g.ads.filter(a => pickedSet.has(String(a.uid))).map(a => String(a.uid));
    return {
      product: g.product,
      offer: g.offer,
      lang: g.lang,
      budget: defBudget,
      bidStrategy: defBidStrat,
      bid: defBid,
      adsCount: Math.max(adsPerSet, orderedPicked.length),
      driveStartNum: 1,
      mediaSource: 'top_ads',
      maxCpt,
      backupCpt,
      backupMinSales,
      topAdIds: orderedPicked,
      asName: `${g.product} ${g.offer} ${g.lang} Series 1`
    };
  });

  if (STATE.builderAdSets[0] && document.getElementById('fProduct')) {
    const allSameProd = STATE.builderAdSets.every(a => a.product === STATE.builderAdSets[0].product);
    if (allSameProd) document.getElementById('fProduct').value = STATE.builderAdSets[0].product;
  }
  const cntEl = document.getElementById('fAdsetCount');
  if (cntEl) cntEl.value = STATE.builderAdSets.length;
  closeModal('modalBestAdSetsBuilder');
  renderBuilderAdSets();
  updateNamePreview();
  showToast(`Loaded ${STATE.builderAdSets.length} Best Ad Set(s) into Campaign Builder! Pick IG(s) / Account(s) & Add to Queue.`, 'success');
}

// ══════════════════════════════════════════════════════════════════════════════
// MODE 1 SUBTAB B: AD SET LAUNCH INTO EXISTING CAMPAIGNS
// ══════════════════════════════════════════════════════════════════════════════
function setLaunchSubTab(tab) {
  STATE.launchSubTab = tab === 'adset' ? 'adset' : 'camp';
  const isCamp = STATE.launchSubTab === 'camp';
  document.getElementById('launchSubBtn-camp').className = isCamp ? 'px-3.5 py-1.5 rounded-lg bg-white text-[#1877F2] shadow-sm' : 'px-3.5 py-1.5 rounded-lg text-slate-600';
  document.getElementById('launchSubBtn-adset').className = !isCamp ? 'px-3.5 py-1.5 rounded-lg bg-white text-[#1877F2] shadow-sm' : 'px-3.5 py-1.5 rounded-lg text-slate-600';
  document.getElementById('launchSubHeading').textContent = isCamp ? 'Campaign Launch Studio' : 'Ad Set Launch (Into Existing Campaigns)';
  document.getElementById('launchSubSubtitle').textContent = isCamp
    ? 'Build campaigns step-by-step, stage in Queue, validate creatives (Drive or Top Ads), and launch.'
    : 'Build Ad Set templates (Drive Start # or Top Ads) and launch across multiple filtered existing campaigns at once.';
  document.getElementById('launchSub-camp').classList.toggle('hidden', !isCamp);
  document.getElementById('launchSub-adset').classList.toggle('hidden', isCamp);
  document.getElementById('launchCampTopActions').classList.toggle('hidden', !isCamp);
  document.getElementById('launchAdsetTopActions').classList.toggle('hidden', isCamp);
  if (!isCamp && !STATE.aslAdSets.length) {
    addAslAdSet();
  }
  lucide.createIcons();
}

function toggleAslInheritTargeting() {
  const inherit = !!document.getElementById('aslInheritTargeting')?.checked;
  document.getElementById('aslCustomTargetRow')?.classList.toggle('hidden', inherit);
  renderAslAdSets(); // ad set names switch to "<route> <language> <States> Pin" for pin-code locations
}

function toggleAslInheritBudgetBid() {
  const inheritBB = !!document.getElementById('aslInheritBudgetBid')?.checked;
  const noteEl = document.getElementById('aslInheritBudgetBidNote');
  const rowEl = document.getElementById('aslManualBudgetBidRow');
  const budgetEl = document.getElementById('aslBudget');
  const stratEl = document.getElementById('aslBidStrategy');
  const bidEl = document.getElementById('aslBid');
  if (noteEl) noteEl.classList.toggle('hidden', !inheritBB);
  if (rowEl) rowEl.classList.toggle('opacity-50', inheritBB);
  if (budgetEl) budgetEl.disabled = inheritBB;
  if (stratEl) stratEl.disabled = inheritBB;
  if (bidEl) {
    if (inheritBB) bidEl.disabled = true;
    else bidEl.disabled = (stratEl?.value === 'Highest Volume');
  }
  renderAslMultiAcctConfig();
}

async function onAslProductChange() {
  const prod = document.getElementById('aslProduct').value || 'AT';
  updateAslDestUrlHint();
  renderAslMultiAcctConfig();
  const offers = getOffersForProd(prod);
  STATE.aslAdSets.forEach(as => {
    as.product = prod;
    as.offer = offers.includes(as.offer) ? as.offer : (offers[0] || '');
    as.lang = '';
    as.topAdIds = [];
  });
  renderAslAdSets();
  try {
    const d = await api(`/api/drive/offers?product=${encodeURIComponent(prod)}&refresh=1`);
    if (d && Array.isArray(d.offers)) {
      STATE.offersByProduct[prod] = d.offers;
      const seen = new Set();
      STATE.aslAdSets.forEach(as => {
        if (!d.offers.includes(as.offer)) { as.offer = d.offers[0] || ''; as.lang = ''; }
        if (as.offer) seen.add(as.offer);
      });
      renderAslAdSets();
      seen.forEach(o => ensureLanguagesForOffer(prod, o, { forceRefresh: true }));
    }
  } catch { }
}

function addAslAdSet(preset = {}) {
  const prod = preset.product || document.getElementById('aslProduct')?.value || 'AT';
  const offers = getOffersForProd(prod);
  const offer = preset.offer !== undefined ? preset.offer : (offers[0] || '');
  const cached = STATE.langsByOfferCache[langsCacheKey(prod, offer)];
  const lang = preset.lang !== undefined ? preset.lang : (Array.isArray(cached) ? (cached[0] || '') : '');
  const adNums = parseClientAdNumbers(preset.driveAdNumbers || preset.driveAdNumbersText || '');
  STATE.aslAdSets.push({
    product: prod,
    offer,
    lang,
    adsCount: adNums.length ? Math.min(50, adNums.length) : (preset.adsCount || 6),
    driveStartNum: adNums.length ? adNums[0] : (preset.driveStartNum || 1),
    driveAdNumbers: adNums,
    driveAdNumbersText: adNums.join(', '),
    mediaSource: preset.mediaSource || 'drive',
    localFiles: preset.localFiles || [],
    topAdIds: [],
    maxCpt: 250
  });
  renderAslAdSets();
  if (offer) ensureLanguagesForOffer(prod, offer);
}

function removeAslAdSet(idx) {
  if (STATE.aslAdSets.length <= 1) return;
  STATE.aslAdSets.splice(idx, 1);
  renderAslAdSets();
}

function updateAslAdSetField(idx, field, val) {
  const as = STATE.aslAdSets[idx];
  if (!as) return;
  if (field === 'driveAdNumbersText') {
    const nums = parseClientAdNumbers(val);
    as.driveAdNumbers = nums;
    as.driveAdNumbersText = nums.join(', ');
    if (nums.length) {
      as.adsCount = Math.min(50, nums.length);
      as.driveStartNum = nums[0];
    }
    renderAslAdSets();
    return;
  }
  as[field] = val;
  if (field === 'mediaSource' && val === 'multi_lang') {
    if (!as.multiLangMode) as.multiLangMode = 'auto';
    if (!as.adsCount || as.adsCount === 6) as.adsCount = 3;
  } else if (field === 'offer') {
    as.topAdIds = [];
    const cached = STATE.langsByOfferCache[langsCacheKey(as.product, val)];
    if (Array.isArray(cached)) {
      const m = cached.find(l => l.toLowerCase() === String(as.lang || '').toLowerCase());
      as.lang = m || (cached[0] || '');
    } else {
      as.lang = '';
      ensureLanguagesForOffer(as.product, val);
    }
    renderAslAdSets();
  } else if (field === 'lang') {
    as.topAdIds = [];
  }
}

async function uploadAslLocalFiles(idx, fileList) {
  if (!fileList || !fileList.length) return;
  const files = [];
  for (const f of fileList) {
    const dataBase64 = await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = reject;
      r.readAsDataURL(f);
    });
    files.push({ name: f.name, dataBase64 });
  }
  try {
    const res = await api('/api/media/upload', { method: 'POST', body: JSON.stringify({ files }) });
    STATE.aslAdSets[idx].mediaSource = 'local';
    STATE.aslAdSets[idx].localFiles = res.files || [];
    renderAslAdSets();
  } catch (e) { showErrorBanner(e.message); }
}

function renderAslAdSets() {
  const wrap = document.getElementById('aslAdSetsContainer');
  if (!wrap) return;
  wrap.innerHTML = STATE.aslAdSets.map((as, idx) => {
    const offers = getOffersForProd(as.product).slice();
    if (as.offer && !offers.includes(as.offer)) offers.unshift(as.offer);
    const offerOpts = offers.length
      ? offers.map(o => `<option value="${esc(o)}" ${o === as.offer ? 'selected' : ''}>${esc(o)}</option>`).join('')
      : '<option value="">No Drive folders</option>';

    const cachedLangs = STATE.langsByOfferCache[langsCacheKey(as.product, as.offer)];
    let langOpts = '';
    if (!as.offer) langOpts = '<option value="">Select Root</option>';
    else if (cachedLangs === undefined) {
      if (as.mediaSource !== 'local') ensureLanguagesForOffer(as.product, as.offer);
      langOpts = as.lang ? `<option value="${esc(as.lang)}" selected>${esc(as.lang)}</option>` : '<option value="">Loading...</option>';
    } else if (!cachedLangs.length) {
      langOpts = '<option value="">No lang folders</option>';
    } else {
      langOpts = cachedLangs.map(l => `<option value="${esc(l)}" ${l === as.lang ? 'selected' : ''}>${esc(l)}</option>`).join('');
    }
    const src = as.mediaSource || 'drive';
    const pickedCnt = Array.isArray(as.topAdIds) ? as.topAdIds.length : 0;
    const mlMode = as.multiLangMode || 'auto';
    const adNumsList = parseClientAdNumbers(as.driveAdNumbers || as.driveAdNumbersText || '');
    const adNumsTxt = as.driveAdNumbersText !== undefined ? as.driveAdNumbersText : adNumsList.join(', ');
    const hasAdNums = adNumsList.length > 0;
    return `
      <div class="rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 space-y-2 text-xs">
        <div class="flex flex-wrap items-center justify-between gap-1.5">
          <span class="font-bold text-slate-700">Ad Set ${idx + 1}</span>
          <div class="flex items-center gap-1 flex-wrap">
            <select onchange="updateAslAdSetField(${idx}, 'mediaSource', this.value); renderAslAdSets();" class="rounded-md border border-slate-300 bg-white px-1.5 py-0.5 text-[11px] font-semibold">
              <option value="drive" ${src === 'drive' ? 'selected' : ''}>Drive Start #</option>
              <option value="multi_lang" ${src === 'multi_lang' ? 'selected' : ''}>Multi-Lang (State)</option>
              <option value="top_ads" ${src === 'top_ads' ? 'selected' : ''}>Top Ads (&le; ₹${as.maxCpt || 250})</option>
              <option value="local" ${src === 'local' ? 'selected' : ''}>Local Files</option>
            </select>
            ${(src === 'drive' || src === 'multi_lang') ? `<button type="button" onclick="previewAdSetDrive(${idx}, 'asl')" class="px-2 py-0.5 rounded-md bg-white border border-slate-200 text-[11px] font-semibold text-[#1877F2] hover:bg-blue-50">Preview</button>` : ''}
            <button type="button" onclick="useBestAdsForRow('asl', ${idx})" class="px-2 py-0.5 rounded-md bg-amber-50 border border-amber-300 text-[11px] font-bold text-amber-800 hover:bg-amber-100" title="Fetch best winning ads from cached 7-day Top Ads">⭐ Best</button>
            ${src === 'top_ads' ? `<button type="button" onclick="openPickTopAdsModal('asl', ${idx})" class="px-2 py-0.5 rounded-md bg-rose-50 border border-rose-200 text-[11px] font-semibold text-rose-700 hover:bg-rose-100">Pick Top Ads (${pickedCnt || 'Auto'})</button>` : ''}
            <label class="px-2 py-0.5 rounded-md bg-white border border-slate-200 text-[11px] font-semibold text-slate-600 cursor-pointer hover:bg-slate-100">
              Upload<input type="file" multiple accept="image/*,video/*" class="hidden" onchange="uploadAslLocalFiles(${idx}, this.files)" />
            </label>
            ${STATE.aslAdSets.length > 1 ? `<button type="button" onclick="removeAslAdSet(${idx})" class="text-rose-500 hover:text-rose-700 font-bold px-1">✕</button>` : ''}
          </div>
        </div>
        ${adsetNameInputHtml('asl', idx, as, aslAutoAdsetName(as, idx), false)}
        <div class="grid grid-cols-12 gap-1.5 items-center">
          <select onchange="updateAslAdSetField(${idx}, 'offer', this.value)" class="col-span-4 rounded-lg border border-slate-300 bg-white px-2 py-1 font-medium">${offerOpts}</select>
          ${src === 'multi_lang'
        ? `<select onchange="updateAslAdSetField(${idx}, 'multiLangMode', this.value)" class="col-span-3 rounded-lg border border-indigo-300 bg-white px-1.5 py-1 font-semibold text-indigo-800">
                <option value="auto" ${mlMode === 'auto' ? 'selected' : ''}>Match # → Order</option>
                <option value="strict_num" ${mlMode === 'strict_num' ? 'selected' : ''}>Exact # Only</option>
              </select>`
        : `<select onchange="updateAslAdSetField(${idx}, 'lang', this.value)" class="col-span-3 rounded-lg border border-slate-300 bg-white px-2 py-1 font-medium">${langOpts}</select>`}
          <div class="col-span-3 flex items-center gap-1">
            <input type="number" min="1" max="50" value="${as.adsCount}" onchange="updateAslAdSetField(${idx}, 'adsCount', Number(this.value))" title="Max Ads" class="w-full rounded-lg border border-slate-300 bg-white px-1.5 py-1 text-center font-semibold" />
            <button type="button" onclick="setRowMaxAds('asl', ${idx})" class="px-1.5 py-1 rounded-lg bg-slate-200 hover:bg-slate-300 text-[10px] font-bold shrink-0">Max</button>
          </div>
          ${src === 'top_ads'
        ? `<input type="number" min="10" step="10" value="${as.maxCpt || 250}" onchange="updateAslAdSetField(${idx}, 'maxCpt', Number(this.value)); renderAslAdSets();" title="Max CPT ₹" class="col-span-2 rounded-lg border border-rose-300 bg-white px-1.5 py-1 text-center font-semibold text-rose-700" />`
        : `<input ${hasAdNums ? 'disabled' : ''} type="number" min="1" value="${as.driveStartNum}" onchange="updateAslAdSetField(${idx}, 'driveStartNum', Number(this.value))" title="${hasAdNums ? 'Overridden by Ad #s below' : 'Start file #'}" class="col-span-2 rounded-lg border border-slate-300 ${hasAdNums ? 'opacity-50 bg-slate-100' : 'bg-white'} px-1.5 py-1 text-center font-semibold" />`}
        </div>
        ${(src === 'drive' || src === 'multi_lang') ? `
        <div class="flex items-center gap-1.5">
          <span class="text-[10px] font-bold text-slate-500 uppercase shrink-0">Ad #s</span>
          <input type="text" value="${esc(adNumsTxt)}" onchange="updateAslAdSetField(${idx}, 'driveAdNumbersText', this.value)" placeholder="Comma-separated ad #s (e.g. 1, 3, 5, 12) — optional" title="Comma-separated Drive ad numbers to launch" class="flex-1 rounded-lg border border-slate-300 bg-white px-2 py-1 font-mono text-[11px] font-semibold" />
          ${hasAdNums ? `<span class="px-1.5 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-indigo-700 text-[10px] font-bold shrink-0">${adNumsList.length} exact</span>` : ''}
        </div>` : ''}
        ${src === 'multi_lang' ? `<p class="text-[11px] text-indigo-700 font-semibold">Auto-matches each target campaign's state languages (${as.adsCount} multi-lang ad(s)/set).</p>` : ''}
        ${src === 'top_ads' ? `<p class="text-[11px] text-rose-700 font-semibold">${pickedCnt ? `${pickedCnt} specific Top Ad(s) picked` : `Auto top ${as.adsCount} winning ads (&le; ₹${as.maxCpt || 250})`}</p>` : ''}
        ${src === 'local' && as.localFiles.length ? `<p class="text-[11px] text-emerald-700 font-semibold">Using ${as.localFiles.length} local file(s)</p>` : ''}
      </div>`;
  }).join('');
}

async function loadExistingCampaignsForAdsetLaunch() {
  const acctList = AcctMulti.list('aslAccountFilter');
  const acct = acctList.includes('ALL') ? 'ALL' : acctList.join(' + ');
  const includePaused = !!document.getElementById('aslIncludePaused')?.checked;
  await withBusyAction('asl_load', 'Loading Existing Campaigns...', `Fetching campaigns & targeting templates for ${acct === 'ALL' ? 'all 8 accounts' : acct}...`, 'btnAslLoadCamps', async () => {
    try {
      const d = await api('/api/campaigns/existing', { method: 'POST', body: JSON.stringify({ accounts: acctList, includePaused }) });
      STATE.aslCampaigns = (d.campaigns || []).map(c => ({ ...c, resultMsg: '' }));
      STATE.aslSelectedIds.clear();
      const states = Array.from(new Set(STATE.aslCampaigns.map(c => c.state || 'Unmapped'))).sort();
      const stEl = document.getElementById('aslStateFilter');
      if (stEl) {
        stEl.innerHTML = `<option value="ALL">All States (${STATE.aslCampaigns.length})</option>` + states.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
        if (window.StateMulti) StateMulti.refresh('aslStateFilter');
      }
      renderAslCampaignsTable();
      if ((d.rateLimitedAccounts || []).length) showRateLimitPopup(d.rateLimitedAccounts, 'asl');
      showToast(`Loaded ${STATE.aslCampaigns.length} existing campaign(s).`, 'success');
    } catch (e) { showErrorBanner(e.message); }
  });
}

function getFilteredAslCampaigns() {
  const acct = document.getElementById('aslAccountFilter')?.value || 'ALL';
  const st = document.getElementById('aslStateFilter')?.value || 'ALL';
  const q = document.getElementById('aslSearch')?.value || '';
  return (STATE.aslCampaigns || []).filter(c => {
    if (!AcctMulti.has('aslAccountFilter', c.account)) return false;
    if (window.StateMulti) {
      if (!StateMulti.has('aslStateFilter', c.state || 'Unmapped')) return false;
    } else if (st !== 'ALL' && (c.state || 'Unmapped') !== st) return false;
    if (q && !matchesMultiSearch(q, [c.account, c.state, c.campaignName, c.campaignId, c.sampleAdsetName])) return false;
    return true;
  });
}

function renderAslCampaignsTable() {
  const rows = getFilteredAslCampaigns();
  const body = document.getElementById('aslCampaignsTableBody');
  const cntEl = document.getElementById('aslMatchCount');
  if (cntEl) cntEl.textContent = `${STATE.aslSelectedIds.size} selected (${rows.length} visible)`;
  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="7" class="p-8 text-center text-slate-400">${STATE.aslCampaigns.length ? 'No campaigns match these filters / multi-name search.' : 'Click <strong>Load Existing Campaigns</strong> to pick target campaigns.'}</td></tr>`;
    return;
  }
  const aslLimit = Math.max(50, Number(STATE.aslRenderLimit) || 150);
  const visAsl = rows.slice(0, aslLimit);
  body.innerHTML = visAsl.map(c => `
    <tr onclick="if(event.target.type!=='checkbox') toggleAslCampaignSelect('${esc(c.campaignId)}')" class="hover:bg-slate-50 cursor-pointer">
      <td class="p-2.5"><input type="checkbox" ${STATE.aslSelectedIds.has(c.campaignId) ? 'checked' : ''} onchange="toggleAslCampaignSelect('${esc(c.campaignId)}', this.checked)" /></td>
      <td class="p-2.5">
        <div class="font-bold text-slate-900">${esc(c.account)}</div>
        <span class="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[10px] font-bold">${esc(c.state)}</span>
      </td>
      <td class="p-2.5 max-w-[260px]">
        <p class="font-semibold text-slate-900 truncate" title="${esc(c.campaignName)}">${esc(c.campaignName)}</p>
        <p class="text-[10px] text-slate-400">${esc(c.campaignId)} · ${esc(c.status)}</p>
      </td>
      <td class="p-2.5 whitespace-nowrap text-[11px]" data-sort="${parseMetaDateMs(c.createdTime)}">${formatPanelCreatedDateHtml(c.createdTime)}</td>
      <td class="p-2.5 whitespace-nowrap">
        <div class="font-semibold">${c.isCbo ? 'CBO' : 'ABO'} · ₹${c.sampleBudgetRs || c.budgetRs || '—'}</div>
        ${c.sampleBidStrategy ? `<div class="text-[10px] text-slate-500">${esc(c.sampleBidStrategy)}${c.sampleBidStrategy === 'ROAS' && c.sampleMinRoas ? ` ${c.sampleMinRoas}×` : (c.sampleBidRs ? ` ₹${c.sampleBidRs}` : '')}</div>` : ''}
      </td>
      <td class="p-2.5 font-semibold">${c.activeAdsetCount !== undefined ? c.activeAdsetCount : (c.adsetCount || 0)}</td>
      <td class="p-2.5 text-[11px] font-semibold">${esc(c.resultMsg || '')}</td>
    </tr>`).join('') + renderWindowMoreRow(visAsl.length, rows.length, 7, 'showMoreAslRows', '() => showMoreAslRows(0, true)', 'campaigns');
  renderAslMultiAcctConfig();
}

function getSelectedAslAccountCounts() {
  const counts = new Map();
  for (const c of (STATE.aslCampaigns || [])) {
    if (!STATE.aslSelectedIds.has(c.campaignId)) continue;
    const a = String(c.account || '').toUpperCase();
    if (!a) continue;
    counts.set(a, (counts.get(a) || 0) + 1);
  }
  return counts;
}

function onAslBidStrategyChange() {
  const strat = document.getElementById('aslBidStrategy')?.value || 'Cost Cap';
  const bidEl = document.getElementById('aslBid');
  const label = document.getElementById('aslBidLabel');
  if (bidEl) {
    const wasRoas = bidEl.dataset.mode === 'roas';
    const isRoas = strat === 'ROAS';
    if (isRoas !== wasRoas) {
      if (isRoas) { bidEl.dataset.rupeeBid = bidEl.value; bidEl.value = bidEl.dataset.roasGoal || '1.2'; }
      else { bidEl.dataset.roasGoal = bidEl.value; bidEl.value = bidEl.dataset.rupeeBid || '120'; }
      bidEl.dataset.mode = isRoas ? 'roas' : 'rupee';
      for (const ov of Object.values(STATE.aslAccountOverrides || {})) if (ov) ov.bid = parseFloat(bidEl.value) || 0;
    }
    if (label) label.textContent = isRoas ? 'ROAS goal (×)' : 'Bid (₹)';
    bidEl.step = isRoas ? '0.1' : '5';
    bidEl.title = isRoas ? 'Minimum ROAS floor, e.g. 1.2 = ₹1.20 return per ₹1 spent. 0 = highest value (no floor).' : '';
    bidEl.disabled = strat === 'Highest Volume';
    if (bidEl.disabled) bidEl.value = 0;
    else if (!isRoas && Number(bidEl.value) === 0) bidEl.value = 120;
  }
  renderAslMultiAcctConfig();
}

function onAslGlobalBudgetOrBidChange(which) {
  const budget = parseFloat(document.getElementById('aslBudget')?.value) || 500;
  const bid = parseFloat(document.getElementById('aslBid')?.value) || 0;
  for (const acctName of Object.keys(STATE.aslAccountOverrides || {})) {
    const ov = STATE.aslAccountOverrides[acctName];
    if (!ov) continue;
    if (which === 'budget' && !ov._budgetManual) ov.budget = budget;
    if (which === 'bid' && !ov._bidManual) ov.bid = bid;
  }
  renderAslMultiAcctConfig();
}

function updateAslAcctOverride(acctName, field, rawVal) {
  const ov = getOrInitAccountOverride(STATE.aslAccountOverrides, acctName, {
    product: document.getElementById('aslProduct')?.value || 'AT',
    budget: parseFloat(document.getElementById('aslBudget')?.value) || 500,
    bid: parseFloat(document.getElementById('aslBid')?.value) || 120,
    valueRule: document.getElementById('aslValueRule')?.value || 'None',
    partnership: document.getElementById('aslPartnership')?.value || 'CONFIG',
    destUrl: document.getElementById('aslDestUrl')?.value.trim() || ''
  });
  if (!ov) return;
  if (field === 'destUrl') {
    ov.destUrl = String(rawVal || '').trim();
    ov._urlManual = true;
  } else if (field === 'valueRule') {
    ov.valueRule = String(rawVal || 'None');
  } else if (field === 'budget') {
    ov.budget = parseFloat(rawVal) || 500;
    ov._budgetManual = true;
  } else if (field === 'bid') {
    ov.bid = parseFloat(rawVal) || 0;
    ov._bidManual = true;
  } else if (field === 'partnership') {
    ov.partnership = String(rawVal || 'CONFIG');
  }
}

function renderAslMultiAcctConfig() {
  const wrap = document.getElementById('aslMultiAcctConfigWrap');
  const rowsEl = document.getElementById('aslMultiAcctConfigRows');
  const cntEl = document.getElementById('aslMultiAcctCount');
  if (!wrap || !rowsEl) return;

  updateAslDestUrlHint();
  const counts = getSelectedAslAccountCounts();
  const selectedAccts = STATE.accounts.filter(a => counts.has(a.name));
  if (!selectedAccts.length) {
    wrap.classList.add('hidden');
    rowsEl.innerHTML = '';
    return;
  }
  wrap.classList.remove('hidden');
  if (cntEl) cntEl.textContent = `${selectedAccts.length} account(s)`;

  const aslProd = document.getElementById('aslProduct')?.value || 'AT';
  const defBudget = parseFloat(document.getElementById('aslBudget')?.value) || 500;
  const defBid = parseFloat(document.getElementById('aslBid')?.value) || 120;
  const defVr = document.getElementById('aslValueRule')?.value || 'None';
  const defPartner = document.getElementById('aslPartnership')?.value || 'CONFIG';
  const defUrl = document.getElementById('aslDestUrl')?.value.trim() || '';
  const aslStrat = document.getElementById('aslBidStrategy')?.value || '';
  const inheritBudgetBid = !!document.getElementById('aslInheritBudgetBid')?.checked;
  const bidDisabled = inheritBudgetBid || aslStrat === 'Highest Volume';
  const bidIsRoas = aslStrat === 'ROAS';

  rowsEl.innerHTML = selectedAccts.map(acct => {
    const ov = getOrInitAccountOverride(STATE.aslAccountOverrides, acct.name, {
      product: aslProd,
      budget: defBudget,
      bid: defBid,
      valueRule: defVr,
      partnership: defPartner,
      destUrl: defUrl,
      syncUrlIfAuto: true
    });
    const campCnt = counts.get(acct.name) || 0;
    return renderAccountConfigCard({
      acct,
      ov,
      scope: 'asl',
      product: aslProd,
      subtitle: inheritBudgetBid
        ? `${campCnt} selected camp(s) · Copying each camp's Ad Set Budget & Bid`
        : `${campCnt} selected camp(s) · ${isAcctPartnerOn(acct) ? 'Partner ON' : 'Partner OFF'}`,
      budgetDisabled: inheritBudgetBid,
      bidDisabled,
      bidIsRoas,
      budgetLabel: 'ABO Budget (₹)',
      partnershipMode: 'CONFIG_ON_OFF',
      onChangeFn: 'updateAslAcctOverride'
    });
  }).join('');
}

function toggleAslCampaignSelect(campId, forceVal = null) {
  const next = forceVal !== null ? !!forceVal : !STATE.aslSelectedIds.has(campId);
  if (next) STATE.aslSelectedIds.add(campId);
  else STATE.aslSelectedIds.delete(campId);
  renderAslCampaignsTable();
}

function toggleAslSelectAll(checked) {
  const rows = getFilteredAslCampaigns();
  rows.forEach(c => {
    if (checked) STATE.aslSelectedIds.add(c.campaignId);
    else STATE.aslSelectedIds.delete(c.campaignId);
  });
  renderAslCampaignsTable();
}

async function launchAdSetsIntoSelectedCampaigns() {
  const targets = (STATE.aslCampaigns || []).filter(c => STATE.aslSelectedIds.has(c.campaignId));
  if (!targets.length) return showErrorBanner('Select at least one existing campaign on the right first.');
  for (let i = 0; i < STATE.aslAdSets.length; i++) {
    const as = STATE.aslAdSets[i];
    if (as.mediaSource !== 'local' && (!as.offer || !as.lang)) {
      return showErrorBanner(`Ad Set row ${i + 1}: Select a Root folder and Language.`);
    }
  }
  const counts = getSelectedAslAccountCounts();
  const aslProd = document.getElementById('aslProduct')?.value || 'AT';
  const defBudget = parseFloat(document.getElementById('aslBudget').value) || 500;
  const strat = document.getElementById('aslBidStrategy').value;
  const rawAslBid = parseFloat(document.getElementById('aslBid').value) || 0;
  const isAslRoas = strat === 'ROAS';
  const defBid = (strat === 'Highest Volume' || isAslRoas) ? 0 : rawAslBid;
  const defVr = document.getElementById('aslValueRule')?.value || 'None';
  const defPartner = document.getElementById('aslPartnership').value;
  const defUrl = document.getElementById('aslDestUrl').value.trim();

  const accountOverrides = {};
  for (const acctName of counts.keys()) {
    const ov = getOrInitAccountOverride(STATE.aslAccountOverrides, acctName, {
      product: aslProd,
      budget: defBudget,
      bid: isAslRoas ? rawAslBid : defBid,
      valueRule: defVr,
      partnership: defPartner,
      destUrl: defUrl
    });
    if (ov) {
      accountOverrides[acctName] = {
        destUrl: String(ov.destUrl || '').trim(),
        valueRule: ov.valueRule || 'None',
        budget: Number(ov.budget) || defBudget,
        bid: strat === 'Highest Volume' ? 0 : (Number(ov.bid) || 0),
        partnership: ov.partnership || defPartner
      };
    }
  }

  const template = {
    product: document.getElementById('aslProduct').value,
    inheritTargeting: !!document.getElementById('aslInheritTargeting')?.checked,
    inheritBudgetBid: !!document.getElementById('aslInheritBudgetBid')?.checked,
    ...(() => {
      // Saved location + picked places; when inheriting, included places replace the copied location
      const gv = window.GeoPicker ? GeoPicker.value('aslGeoPicker') : { includeExtra: '', excludeExtra: '', includeOnly: false };
      const saved = document.getElementById('aslState')?.value || 'APTS';
      return {
        state: gv.includeExtra ? (gv.includeOnly ? gv.includeExtra : `${saved}||${gv.includeExtra}`) : saved,
        overrideState: gv.includeExtra || '',
        excludeState: [(document.getElementById('aslExcludeState')?.value || '').trim(), gv.excludeExtra].filter(Boolean).join('||')
      };
    })(),
    ig: document.getElementById('aslIG')?.value || 'Broad (No IG)',
    budget: defBudget,
    bidStrategy: strat,
    bid: defBid,
    goal: isAslRoas ? 'ROAS' : 'CPT',
    minRoas: isAslRoas ? (rawAslBid > 0 ? rawAslBid : 0) : 0,
    placements: document.getElementById('aslPlacements').value,
    partnership: defPartner,
    launchStatus: document.getElementById('aslLaunchStatus').value,
    attribution: document.getElementById('aslAttribution').value,
    valueRule: defVr,
    destUrl: defUrl,
    accountOverrides
  };
  await withBusyAction('asl_launch', `Launching Ad Sets into ${targets.length} Campaign(s)...`, 'Creating new Ad Sets across selected campaigns...', 'btnAslLaunch', async () => {
    try {
      const res = await api('/api/adsets/launch', { method: 'POST', body: JSON.stringify({ targets, adsets: STATE.aslAdSets.map(as => ({ ...as, asName: (as.customName && as.customName.trim()) || aslPinAdsetName(as) || undefined })), template }) });
      STATE.activeAslJobId = res.jobId || null;
      showLiveBanner(15, `Launching Ad Sets into ${targets.length} campaign(s)...`);
      renderApplyBannerProgress('aslStatusBanner', `Launching ${STATE.aslAdSets.length} Ad Set template(s) into ${targets.length} selected campaign(s)...`);
    } catch (e) { showErrorBanner(e.message); }
  });
}

// ══════════════════════════════════════════════════════════════════════════════
// MODE 4: TOP ADS (CPT <= ₹250, CUSTOM DATES, 3 LEVERS, ROOT + LANG)
// ══════════════════════════════════════════════════════════════════════════════
async function initTopAdsDefaults() {
  const fromEl = document.getElementById('topAdsDateFrom');
  const toEl = document.getElementById('topAdsDateTo');
  if (fromEl && (!fromEl.value || !toEl?.value)) setTopAdsQuickDays(7);
  setTopAdsSubTab(STATE.topAdsSubTab || 'ads', { skipRender: true });
  syncTopAdsAutoScanUi(STATE.topAdsAutoScan);
  if (!STATE.topAdsData) {
    try {
      const d = await api('/api/top-ads/cache');
      if (d && d.autoScanConfig) syncTopAdsAutoScanUi(d.autoScanConfig);
      if (d && d.scannedAt) {
        STATE.topAdsData = d;
        // Keep date inputs on current 7d window through today so clicking Refresh scans live data up to today
        populateTopAdsFilters();
      }
    } catch { }
  }
  renderTopAdsCurrentLever();
}

function syncTopAdsAutoScanUi(cfg) {
  if (!cfg) return;
  STATE.topAdsAutoScan = cfg;
  const en = document.getElementById('topAdsAutoEnabled');
  const tm = document.getElementById('topAdsAutoTime');
  if (en) en.checked = cfg.enabled !== false;
  if (tm) {
    const val = `${String(cfg.hour ?? 6).padStart(2, '0')}:${String(cfg.minute ?? 30).padStart(2, '0')}`;
    if (!Array.from(tm.options).some(o => o.value === val)) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = val + ' IST';
      tm.appendChild(opt);
    }
    tm.value = val;
  }
  setRuleAcctMulti('topAdsAutoAcctFilter', cfg.accounts || ['ALL']);
}

async function saveTopAdsAutoScanConfig() {
  const enabled = !!document.getElementById('topAdsAutoEnabled')?.checked;
  const tm = document.getElementById('topAdsAutoTime')?.value || '06:30';
  const [hStr, mStr] = tm.split(':');
  const accounts = window.AcctMulti ? AcctMulti.list('topAdsAutoAcctFilter') : ['ALL'];
  try {
    const res = await api('/api/top-ads/auto-scan', {
      method: 'PUT',
      body: JSON.stringify({
        enabled,
        hour: parseInt(hStr, 10) || 6,
        minute: parseInt(mStr, 10) || 0,
        maxCpt: parseFloat(document.getElementById('topAdsMaxCpt')?.value) || 250,
        accounts
      })
    });
    if (res && res.autoScanConfig) syncTopAdsAutoScanUi(res.autoScanConfig);
    const acctDesc = accounts.includes('ALL') ? 'ALL accounts' : accounts.join(', ');
    showToast(enabled ? `Daily Top Ads Auto-Fetch scheduled at ${tm} IST (${acctDesc})` : 'Daily Top Ads Auto-Fetch turned OFF (manual cache stays saved)', 'info');
  } catch (e) { showErrorBanner(e.message); }
}

function setTopAdsQuickDays(days) {
  const fmt = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  const now = new Date();
  const from = new Date(Date.now() - Math.max(0, days - 1) * 86400000);
  const fEl = document.getElementById('topAdsDateFrom');
  const tEl = document.getElementById('topAdsDateTo');
  if (fEl) fEl.value = fmt(from);
  if (tEl) tEl.value = fmt(now);
  if (fEl && tEl) saveUserPrefs({ topAdsDateFrom: fEl.value, topAdsDateTo: tEl.value });
}

function setTopAdsSubTab(subTab, opts = {}) {
  const isAdSet = subTab === 'adsets';
  STATE.topAdsSubTab = isAdSet ? 'adsets' : 'ads';
  if (!opts.skipRender) saveUserPrefs({ topAdsSubTab: STATE.topAdsSubTab });

  const adsBtn = document.getElementById('topSubBtn-ads');
  const adsetsBtn = document.getElementById('topSubBtn-adsets');
  if (adsBtn) adsBtn.className = !isAdSet ? 'px-3.5 py-1.5 rounded-lg bg-white text-rose-700 shadow-sm' : 'px-3.5 py-1.5 rounded-lg text-slate-600';
  if (adsetsBtn) adsetsBtn.className = isAdSet ? 'px-3.5 py-1.5 rounded-lg bg-white text-indigo-700 shadow-sm' : 'px-3.5 py-1.5 rounded-lg text-slate-600';

  const h = document.getElementById('topSubHeading');
  const sub = document.getElementById('topSubSubtitle');
  if (h) h.textContent = isAdSet ? 'Top Ad Sets Intelligence & Campaign Cloner' : 'Top Ads Intelligence & Cross-State Launcher';
  if (sub) sub.textContent = isAdSet
    ? 'Clone winning Ad Sets into Target Campaigns (Level 2 Cross-State & Level 3 All-Over Root/Lang, Max 10 active ad sets cap).'
    : 'Winners below CPT threshold across custom dates — differentiated by Root & Language, skipping ads already inside target ad sets.';

  // Hide Lever 1 (Existing Ad Set) when in Top Ad Sets mode
  const lever1Btn = document.getElementById('topLeverBtn-adset');
  if (lever1Btn) lever1Btn.classList.toggle('hidden', isAdSet);

  // Toggle full-width Ad Level vs AdSet Level panels inside Lever 2 & Lever 3
  document.getElementById('topAdsStateWrap')?.classList.toggle('hidden', isAdSet);
  document.getElementById('topAdSetsStateWrap')?.classList.toggle('hidden', !isAdSet);
  document.getElementById('topAdsStateFocusWrap')?.classList.toggle('hidden', isAdSet);
  document.getElementById('topAdsStateToolbarActions')?.classList.toggle('hidden', isAdSet);
  document.getElementById('topAdsGlobalWrap')?.classList.toggle('hidden', isAdSet);
  document.getElementById('topAdSetsGlobalWrap')?.classList.toggle('hidden', !isAdSet);

  if (isAdSet && STATE.topAdsLever === 'adset') {
    STATE.topAdsLever = 'state';
  }
  if (!opts.skipRender) setTopAdsLever(STATE.topAdsLever);
  else syncTopAdsLeverButtons();
}

function syncTopAdsLeverButtons() {
  const isAdSet = STATE.topAdsSubTab === 'adsets';
  const activeColor = isAdSet ? 'text-indigo-700' : 'text-rose-700';
  ['adset', 'state', 'global'].forEach(l => {
    const btn = document.getElementById(`topLeverBtn-${l}`);
    const pnl = document.getElementById(`topLeverPanel-${l}`);
    const isHidden = isAdSet && l === 'adset';
    if (btn) btn.className = (l === STATE.topAdsLever ? `px-3 py-1.5 rounded-lg bg-white ${activeColor} shadow-sm` : 'px-3 py-1.5 rounded-lg text-slate-600') + (isHidden ? ' hidden' : '');
    if (pnl) pnl.classList.toggle('hidden', l !== STATE.topAdsLever);
  });
}

function setTopAdsLever(lever) {
  if (STATE.topAdsSubTab === 'adsets' && lever === 'adset') lever = 'state';
  STATE.topAdsLever = lever;
  saveUserPrefs({ topAdsLever: lever });
  syncTopAdsLeverButtons();
  renderTopAdsCurrentLever();
}

async function runTopAdsScan() {
  const acctList = AcctMulti.list('topAdsAccountFilter');
  const acct = acctList.includes('ALL') ? 'ALL' : acctList.join(' + ');
  const maxCpt = parseFloat(document.getElementById('topAdsMaxCpt').value) || 250;
  const dateFrom = document.getElementById('topAdsDateFrom').value || '';
  const dateTo = document.getElementById('topAdsDateTo').value || '';
  await withBusyAction('top_ads_scan', 'Scanning Top Ads & Ad Sets...', `Fetching live Meta data <= ₹${maxCpt} (${dateFrom || '7d'} to ${dateTo || 'today'}) across ${acct}...`, 'btnTopAdsScan', async () => {
    try {
      const d = await api('/api/top-ads/scan', {
        method: 'POST',
        body: JSON.stringify({ accounts: acctList, dateFrom, dateTo, maxCpt })
      });
      STATE.topAdsData = d;
      STATE.topAdsSelectedUids.clear();
      STATE.topAdSetsSelectedIds.clear();
      STATE.topDeployCtx = null;
      STATE.topAdSetsDeployCtx = null;
      populateTopAdsFilters();
      renderTopAdsCurrentLever();
      if ((d.rateLimitedAccounts || []).length) showRateLimitPopup(d.rateLimitedAccounts, 'topads');
      showToast(`Refreshed ${d.totalAds || 0} Top Ads & ${(d.byAdset || []).length} Top Ad Sets <= ₹${d.maxCpt} from Meta.`, 'success');
    } catch (e) { showErrorBanner(e.message); }
  });
}

function populateTopAdsFilters() {
  const data = STATE.topAdsData;
  if (!data) return;
  const prod = document.getElementById('topAdsProductFilter').value || 'ALL';
  const ads = (data.ads || []).filter(a => prod === 'ALL' || a.product === prod);
  const offers = Array.from(new Set(ads.map(a => a.offer))).sort();
  const offerEl = document.getElementById('topAdsOfferFilter');
  const prevOffer = offerEl.value;
  offerEl.innerHTML = `<option value="ALL">All Roots (${offers.length})</option>` + offers.map(o => `<option value="${esc(o)}">${esc(o)}</option>`).join('');
  if (prevOffer && offers.includes(prevOffer)) offerEl.value = prevOffer;

  const chosenOffer = offerEl.value;
  const langs = Array.from(new Set(ads.filter(a => chosenOffer === 'ALL' || a.offer === chosenOffer).map(a => a.lang))).sort();
  const langEl = document.getElementById('topAdsLangFilter');
  const prevLang = langEl.value;
  langEl.innerHTML = `<option value="ALL">All Languages (${langs.length})</option>` + langs.map(l => `<option value="${esc(l)}">${esc(l)}</option>`).join('');
  if (prevLang && langs.includes(prevLang)) langEl.value = prevLang;

  const states = data.states || [];
  const mainStEl = document.getElementById('topAdsMainStateFilter');
  if (mainStEl) {
    const pMain = mainStEl.value;
    mainStEl.innerHTML = `<option value="ALL">All States (${states.length})</option>` + states.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
    if (pMain && states.includes(pMain)) mainStEl.value = pMain;
    else mainStEl.value = 'ALL';
    if (window.StateMulti) StateMulti.refresh('topAdsMainStateFilter');
  }
  const srcEl = document.getElementById('topAdsSrcState');
  const tgtEl = document.getElementById('topAdsTgtState');
  if (srcEl && tgtEl) {
    const opts = states.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
    const pSrc = srcEl.value;
    const pTgt = tgtEl.value;
    srcEl.innerHTML = `<option value="">All Source States</option>` + opts;
    tgtEl.innerHTML = `<option value="ALL_OTHER">All Other States (Same Root & Lang)</option>` + opts;
    // Default to All Source States + All Other Target States (never auto-lock to states[0])
    srcEl.value = (pSrc && states.includes(pSrc)) ? pSrc : '';
    tgtEl.value = (pTgt && (pTgt === 'ALL_OTHER' || states.includes(pTgt))) ? pTgt : 'ALL_OTHER';
    if (window.StateMulti) {
      StateMulti.refresh('topAdsSrcState');
      StateMulti.refresh('topAdsTgtState');
    }
  }
}

function onTopAdsFilterChange() {
  saveUserPrefs({
    topAdsProductFilter: document.getElementById('topAdsProductFilter')?.value || 'ALL',
    topAdsOfferFilter: document.getElementById('topAdsOfferFilter')?.value || 'ALL',
    topAdsLangFilter: document.getElementById('topAdsLangFilter')?.value || 'ALL'
  });
  populateTopAdsFilters();
  renderTopAdsCurrentLever();
}

function calcTopPerfScore(sales, cpt, refCpt = 250) {
  const s = Number(sales) || 0;
  const c = Number(cpt) || 0;
  if (s <= 0 || c <= 0 || c >= 99999) return 0;
  const effCpt = Math.max(80, c);
  const target = Math.max(100, Number(refCpt) || 250);
  // Sales volume dominates within target CPT ("end goal is our sale"); lower CPT boosts comparable-volume winners
  const cptFactor = Math.max(0.35, 1 + 0.5 * ((target - effCpt) / target));
  return s * cptFactor;
}

function compareTopPerf(aSales, aCpt, bSales, bCpt, refCpt = 250) {
  const sa = calcTopPerfScore(aSales, aCpt, refCpt);
  const sb = calcTopPerfScore(bSales, bCpt, refCpt);
  if (Math.abs(sb - sa) > 1e-6) return sb - sa;
  return ((Number(bSales) || 0) - (Number(aSales) || 0)) || ((Number(aCpt) || 99999) - (Number(bCpt) || 99999));
}

function getFilteredTopAds() {
  const data = STATE.topAdsData;
  if (!data) return [];
  const prod = document.getElementById('topAdsProductFilter')?.value || 'ALL';
  const offer = document.getElementById('topAdsOfferFilter')?.value || 'ALL';
  const lang = document.getElementById('topAdsLangFilter')?.value || 'ALL';
  const maxCpt = parseFloat(document.getElementById('topAdsMaxCpt')?.value) || 250;
  const q = document.getElementById('topAdsSearch')?.value || '';
  const excQ = document.getElementById('topAdsSearchExclude')?.value || '';
  const excClr = document.getElementById('topAdsExcludeClear');
  if (excClr) excClr.classList.toggle('hidden', !excQ.trim());
  const getHay = r => [r.account, r.state, r.product, r.offer, r.lang, r.adName, r.adsetName, r.campaignName, r.adId, r.adsetId];
  const list = (data.ads || []).filter(r => {
    if (r.cpt > maxCpt) return false;
    if (window.StateMulti && !StateMulti.has('topAdsMainStateFilter', r.state || 'Unmapped')) return false;
    if (prod !== 'ALL' && r.product !== prod) return false;
    if (offer !== 'ALL' && r.offer !== offer) return false;
    if (lang !== 'ALL' && r.lang !== lang) return false;
    if (excQ && matchesMultiSearch(excQ, getHay(r))) return false;
    if (q && !matchesMultiSearch(q, getHay(r))) return false;
    return true;
  });
  if (q && getSearchTokens(q).length >= 2) {
    list.sort((a, b) => getSearchMatchOrderIndex(q, getHay(a)) - getSearchMatchOrderIndex(q, getHay(b)));
  } else if (STATE.topAdsSort) {
    const [metric, dir] = STATE.topAdsSort.split('_');
    const val = r => metric === 'created'
      ? (parseMetaDateMs(r.createdTime) || (dir === 'asc' ? Number.MAX_SAFE_INTEGER : -1))
      : Number(r[metric] || 0);
    list.sort((a, b) => (dir === 'asc' ? val(a) - val(b) : val(b) - val(a)));
  } else {
    list.sort((a, b) => compareTopPerf(a.sales, a.cpt, b.sales, b.cpt, maxCpt));
  }
  return list;
}

// Created / Spend / CPT / Sales toggles for Top Ads: first click High→Low (Newest), second Low→High (Oldest), third click clears
function toggleTopAdsSort(metric) {
  const cur = STATE.topAdsSort || '';
  STATE.topAdsSort = cur === `${metric}_desc` ? `${metric}_asc` : (cur === `${metric}_asc` ? '' : `${metric}_desc`);
  ['created', 'spend', 'cpt', 'sales'].forEach(m => {
    const btn = document.getElementById(`topAdsSortBtn-${m}`);
    if (!btn) return;
    const label = m === 'created' ? 'Created' : (m === 'cpt' ? 'CPT' : (m === 'spend' ? 'Spend' : 'Sales'));
    const on = STATE.topAdsSort && STATE.topAdsSort.startsWith(`${m}_`);
    const descTxt = m === 'created' ? '↓ Newest' : '↓ High→Low';
    const ascTxt = m === 'created' ? '↑ Oldest' : '↑ Low→High';
    btn.textContent = on ? `${label} ${STATE.topAdsSort.endsWith('desc') ? descTxt : ascTxt}` : `${label} ⇅`;
    btn.className = on
      ? 'rounded-lg border border-indigo-400 bg-indigo-50 px-2 py-1 text-[11px] font-bold text-indigo-700 hover:bg-indigo-100 transition'
      : 'rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-indigo-50 transition';
  });
  renderTopAdsCurrentLever();
}

function renderTopAdsCurrentLever() {
  const data = STATE.topAdsData;
  const pill = document.getElementById('topAdsSummaryPill');
  if (!data || !data.scannedAt) {
    if (pill) pill.textContent = 'Not scanned yet — click Refresh Top Ads';
    return;
  }
  const filtered = getFilteredTopAds();
  if (pill) {
    const tsNum = Number(data.scannedAt || 0);
    const scanDate = tsNum > 0
      ? new Date(tsNum).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
      : String(data.scannedAt || '').slice(0, 16).replace('T', ' ');
    pill.textContent = `${filtered.length} Top Ads <= ₹${document.getElementById('topAdsMaxCpt')?.value || data.maxCpt} (${data.window?.since || ''}..${data.window?.until || ''} · Updated ${scanDate} IST)`;
  }
  if (STATE.topAdsLever === 'adset') renderTopAdsLeverAdset(filtered);
  else if (STATE.topAdsLever === 'state') renderTopAdsLeverState(filtered);
  else renderTopAdsLeverGlobal(filtered);
}

function updateTopAdsSelectionChrome() {
  const n = STATE.topAdsSelectedUids.size;
  const wrap = document.getElementById('topAdsSelectedWrap');
  const txt = document.getElementById('topAdsSelectedCountText');
  if (wrap) wrap.classList.toggle('hidden', n === 0);
  if (txt) txt.textContent = `${n} selected`;

  const syncMasterChk = (chkId, cls) => {
    const master = document.getElementById(chkId);
    if (!master) return;
    const boxes = Array.from(document.querySelectorAll(cls));
    master.checked = boxes.length > 0 && boxes.every(b => b.checked);
  };
  syncMasterChk('topAdsAdsetSelectAllChk', '.top-adset-chk');
  syncMasterChk('topAdsStateSelectAllChk', '.top-state-chk');
  syncMasterChk('topAdsGlobalSelectAllChk', '.top-global-chk');
}

function clearTopAdsSelection() {
  STATE.topAdsSelectedUids.clear();
  renderTopAdsCurrentLever();
  updateTopAdsSelectionChrome();
}

function onTopAdUidToggle(uid, checked) {
  STATE.topAdsSelectedUids[checked ? 'add' : 'delete'](uid);
  updateTopAdsSelectionChrome();
}

function toggleSelectAllVisibleTopAds(checked) {
  const cls = STATE.topAdsLever === 'global' ? '.top-global-chk' : (STATE.topAdsLever === 'state' ? '.top-state-chk' : '.top-adset-chk');
  document.querySelectorAll(cls).forEach(el => {
    el.checked = !!checked;
    const uid = el.getAttribute('data-uid');
    if (uid) STATE.topAdsSelectedUids[checked ? 'add' : 'delete'](uid);
  });
  updateTopAdsSelectionChrome();
}

function toggleSelectAllGroupTopAds(uids, checked) {
  (uids || []).forEach(uid => {
    STATE.topAdsSelectedUids[checked ? 'add' : 'delete'](uid);
  });
  renderTopAdsCurrentLever();
}

function renderTopAdsLeverAdset(filtered) {
  const wrap = document.getElementById('topAdsAdsetContainer');
  if (!wrap) return;
  const pausedOnly = !!document.getElementById('topAdsPausedOnly')?.checked;
  const byAs = new Map();
  for (const r of filtered) {
    if (!byAs.has(r.adsetId)) {
      byAs.set(r.adsetId, { account: r.account, adsetId: r.adsetId, adsetName: r.adsetName, campaignId: r.campaignId, campaignName: r.campaignName, state: r.state, product: r.product, offer: r.offer, lang: r.lang, ads: [] });
    }
    byAs.get(r.adsetId).ads.push(r);
  }
  // With a Spend/CPT/Sales toggle on, keep groups in the sorted order of their best ad; otherwise rank by Sales + CPT
  let groups = STATE.topAdsSort ? Array.from(byAs.values()) : Array.from(byAs.values()).sort((a, b) => {
    const aSales = a.ads.reduce((s, r) => s + Number(r.sales || 0), 0);
    const bSales = b.ads.reduce((s, r) => s + Number(r.sales || 0), 0);
    const aSpend = a.ads.reduce((s, r) => s + Number(r.spend || 0), 0);
    const bSpend = b.ads.reduce((s, r) => s + Number(r.spend || 0), 0);
    return compareTopPerf(aSales, aSales > 0 ? (aSpend / aSales) : a.ads[0].cpt, bSales, bSales > 0 ? (bSpend / bSales) : b.ads[0].cpt);
  });
  if (pausedOnly) {
    groups = groups.filter(g => g.ads.some(a => String(a.effectiveStatus || '').toUpperCase() !== 'ACTIVE'));
  }
  if (!groups.length) {
    wrap.innerHTML = '<div class="p-8 text-center text-slate-400">No winning ads match these filters. Try raising Max CPT or unchecking Paused Only.</div>';
    updateTopAdsSelectionChrome();
    return;
  }
  wrap.innerHTML = groups.map(g => {
    const pausedAds = g.ads.filter(a => String(a.effectiveStatus || '').toUpperCase() !== 'ACTIVE');
    const shownAds = g.ads.slice(0, 12);
    const groupAllChecked = shownAds.length > 0 && shownAds.every(a => STATE.topAdsSelectedUids.has(a.uid));
    return `
    <div class="p-4 space-y-2.5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div class="flex items-center gap-1.5 flex-wrap">
            <span class="px-2 py-0.5 rounded bg-slate-900 text-white text-[10px] font-bold">${esc(g.account)}</span>
            <span class="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[10px] font-bold">${esc(g.state)}</span>
            <span class="px-2 py-0.5 rounded bg-rose-50 text-rose-700 text-[10px] font-bold">${esc(`${g.product} · ${g.offer} · ${g.lang}`)}</span>
            <span class="font-bold text-slate-900">${esc(g.adsetName)}</span>
          </div>
          <p class="text-[11px] text-slate-500 mt-0.5">${esc(g.campaignName)} · Best CPT ₹${g.ads[0].cpt} · ${g.ads.length} top ad(s)${pausedAds.length ? ` · <span class="font-bold text-amber-700">${pausedAds.length} Paused</span>` : ''}</p>
        </div>
        <div class="flex items-center gap-1.5 flex-wrap">
          <label class="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-[11px] font-semibold cursor-pointer">
            <input type="checkbox" ${groupAllChecked ? 'checked' : ''} onchange='toggleSelectAllGroupTopAds(${JSON.stringify(shownAds.map(x => x.uid)).replace(/'/g, "&#39;")}, this.checked)' class="rounded border-slate-300" />
            <span>All</span>
          </label>
          ${pausedAds.length ? `<button type="button" onclick="relaunchTopAdsInSameAdset('${esc(g.adsetId)}', 'unpause')" class="px-2.5 py-1.5 rounded-xl bg-amber-600 text-white text-[11px] font-semibold hover:bg-amber-700" title="Turn paused winning ads back ACTIVE inside this same existing ad set">Reactivate Paused (${pausedAds.length})</button>` : ''}
          ${pausedAds.length ? `<button type="button" onclick="relaunchTopAdsInSameAdset('${esc(g.adsetId)}', 'fresh_copy')" class="px-2.5 py-1.5 rounded-xl bg-slate-800 text-white text-[11px] font-semibold hover:bg-slate-900" title="Create fresh active copies of paused/checked winners inside this same existing ad set">Relaunch Fresh in Ad Set</button>` : ''}
          <button type="button" onclick="openTopAdsDeployModalFromAdset('${esc(g.adsetId)}')" class="px-2.5 py-1.5 rounded-xl bg-rose-600 text-white text-[11px] font-semibold hover:bg-rose-700">Push to Same-Root/Lang Existing Ad Sets</button>
        </div>
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
        ${shownAds.map(a => {
      const isPaused = String(a.effectiveStatus || '').toUpperCase() !== 'ACTIVE';
      return `
          <label class="rounded-xl border ${isPaused ? 'border-amber-200 bg-amber-50/50' : 'border-slate-200 bg-slate-50'} p-2 flex items-center justify-between gap-2 cursor-pointer">
            <span class="flex items-center gap-1.5 min-w-0">
              <input type="checkbox" ${STATE.topAdsSelectedUids.has(a.uid) ? 'checked' : ''} onchange="onTopAdUidToggle('${esc(a.uid)}', this.checked)" class="top-adset-chk rounded border-slate-300 shrink-0" data-uid="${esc(a.uid)}" />
              <span class="font-semibold text-slate-800 truncate" title="${esc(a.adName)}">${esc(a.adName)}</span>
            </span>
            <span class="shrink-0 flex items-center gap-1.5">
              <span class="px-1.5 py-0.5 rounded text-[9px] font-bold ${isPaused ? 'bg-amber-200 text-amber-900' : 'bg-emerald-100 text-emerald-800'}">${isPaused ? 'PAUSED' : 'ACTIVE'}</span>
              <span class="font-bold text-emerald-700">₹${a.cpt} · ${a.sales}s</span>
            </span>
          </label>`;
    }).join('')}
      </div>
    </div>`;
  }).join('');
  updateTopAdsSelectionChrome();
}

async function relaunchTopAdsInSameAdset(adsetId, relaunchStyle = 'unpause') {
  const data = STATE.topAdsData;
  if (!data) return;
  const allHere = getFilteredTopAds().filter(a => a.adsetId === adsetId);
  const checkedHere = allHere.filter(a => STATE.topAdsSelectedUids.has(a.uid));
  let candidates = checkedHere.length ? checkedHere : allHere.filter(a => String(a.effectiveStatus || '').toUpperCase() !== 'ACTIVE');
  if (!candidates.length && relaunchStyle === 'fresh_copy') candidates = allHere;
  if (!candidates.length) return showErrorBanner('No paused or checked Top Ads found inside this ad set.');

  const first = candidates[0];
  await withBusyAction('top_relaunch_same', `${relaunchStyle === 'fresh_copy' ? 'Relaunching' : 'Reactivating'} ${candidates.length} Top Ad(s)...`, `Updating "${first.adsetName}" (${first.account})...`, null, async () => {
    try {
      const res = await api('/api/top-ads/launch', {
        method: 'POST',
        body: JSON.stringify({
          sourceAds: candidates,
          targetMode: 'relaunch_in_same_adset',
          relaunchStyle,
          targets: [{ account: first.account, adsetId: first.adsetId, adsetName: first.adsetName, campaignId: first.campaignId, campaignName: first.campaignName, relaunchStyle }]
        })
      });
      STATE.activeTopAdsJobId = res.jobId || null;
      showLiveBanner(15, `${relaunchStyle === 'fresh_copy' ? 'Relaunching fresh' : 'Reactivating paused'} Top Ads in "${first.adsetName}"...`);
      renderApplyBannerProgress('topAdsStatusBanner', `${relaunchStyle === 'fresh_copy' ? 'Creating fresh active ads' : 'Reactivating paused winning ads'} (${candidates.length}) inside "${first.adsetName}"...`);
    } catch (e) { showErrorBanner(e.message); }
  });
}

function isAdAlreadyInIndexMeta(ad, tgtMeta) {
  if (!tgtMeta || !ad) return false;
  if (ad.creativeId && (tgtMeta.creativeIds || []).includes(ad.creativeId)) return true;
  if (ad.videoId && (tgtMeta.videoIds || []).includes(ad.videoId)) return true;
  if (ad.imageHash && (tgtMeta.imageHashes || []).includes(ad.imageHash)) return true;
  if (ad.normName && (tgtMeta.names || []).includes(ad.normName)) return true;
  const sameRL = tgtMeta.product === ad.product && uiRootKey(tgtMeta.offer) === uiRootKey(ad.offer) && uiLangOrHindi(tgtMeta.lang).toLowerCase() === uiLangOrHindi(ad.lang).toLowerCase();
  if (sameRL && ad.num > 0 && (tgtMeta.nums || []).includes(ad.num)) return true;
  return false;
}

function getMatchingExistingAdsetsForAds(adsList, { targetStateFilter = '' } = {}) {
  const idxMap = (STATE.topAdsData && STATE.topAdsData.adsetCreativeIndex) || {};
  const keyOf = (p, o, l) => `${p}::${uiRootKey(o)}::${uiLangOrHindi(l).toLowerCase()}`;
  const wantKeys = new Set(adsList.map(a => keyOf(uiAdProduct(a), a.offer, a.lang)));
  const tgtArr = Array.isArray(targetStateFilter)
    ? targetStateFilter
    : (targetStateFilter && targetStateFilter !== 'ALL_OTHER' ? [targetStateFilter] : []);
  return Object.values(idxMap).filter(m => {
    if (!m.offer) return false;
    const campProd = uiCampaignProduct(m.campaignName);
    const own = uiOwnProduct(m.adsetName);
    if (own && own !== campProd) return false;
    if (!wantKeys.has(keyOf(campProd, m.offer, m.lang))) return false;
    if (!isLangAllowedForStateUi(m.lang, m.state, { campaignName: m.campaignName, allStates: m.allStates, existingLangs: m.campaignExistingLangs })) return false;
    if (tgtArr.length && !tgtArr.includes(m.state)) return false;
    return true;
  }).sort((a, b) => a.state.localeCompare(b.state) || a.account.localeCompare(b.account) || a.adsetName.localeCompare(b.adsetName));
}

function renderTopAdsLeverState(filteredPre) {
  const data = STATE.topAdsData;
  const lbEl = document.getElementById('topAdsStateLeaderboard');
  const listEl = document.getElementById('topAdsCrossStateContainer');
  const tgtSel = document.getElementById('topAdsTgtAdsetSelect');
  if (!data || !lbEl || !listEl || !tgtSel) return;

  const filtered = filteredPre || getFilteredTopAds();
  const srcStates = window.StateMulti ? StateMulti.list('topAdsSrcState') : ((document.getElementById('topAdsSrcState')?.value || '') ? [document.getElementById('topAdsSrcState').value] : []);
  const tgtStates = window.StateMulti ? StateMulti.list('topAdsTgtState') : ((document.getElementById('topAdsTgtState')?.value && document.getElementById('topAdsTgtState').value !== 'ALL_OTHER') ? [document.getElementById('topAdsTgtState').value] : []);

  // Populate Focus Target Ad Sets dropdown in tgtState (strictly active existing ad sets of same Root/Lang)
  const idxMap = data.adsetCreativeIndex || {};
  const prod = document.getElementById('topAdsProductFilter')?.value || 'ALL';
  const offer = document.getElementById('topAdsOfferFilter')?.value || 'ALL';
  const lang = document.getElementById('topAdsLangFilter')?.value || 'ALL';
  const tgtAdsets = Object.values(idxMap).filter(m => {
    if (tgtStates.length) {
      if (!tgtStates.includes(m.state)) return false;
    } else if (srcStates.length && srcStates.length === 1 && m.state === srcStates[0]) {
      return false;
    }
    if (prod !== 'ALL' && m.product !== prod) return false;
    if (offer !== 'ALL' && m.offer !== offer) return false;
    if (lang !== 'ALL' && m.lang !== lang) return false;
    return true;
  }).sort((a, b) => a.state.localeCompare(b.state) || a.account.localeCompare(b.account) || a.adsetName.localeCompare(b.adsetName));

  const prevTgt = tgtSel.value;
  tgtSel.innerHTML = `<option value="">All ${tgtAdsets.length} Matching Target Existing Ad Set(s)</option>` +
    tgtAdsets.map(m => `<option value="${esc(m.adsetId)}">${esc(`[${m.state} · ${m.account}] ${m.adsetName}`)}</option>`).join('');
  if (prevTgt && tgtAdsets.some(m => m.adsetId === prevTgt)) tgtSel.value = prevTgt;

  // State-wise best ad sets leaderboard
  const byAs = new Map();
  filtered.forEach(r => {
    if (!byAs.has(r.adsetId)) byAs.set(r.adsetId, { ...r, count: 0, totalSales: 0, totalSpend: 0, bestCpt: r.cpt });
    const g = byAs.get(r.adsetId);
    g.count++;
    g.totalSales += Number(r.sales || 0);
    g.totalSpend += Number(r.spend || 0);
    if (r.cpt < g.bestCpt) g.bestCpt = r.cpt;
  });
  const lbRows = Array.from(byAs.values()).sort((a, b) => compareTopPerf(a.totalSales, a.totalSales > 0 ? (a.totalSpend / a.totalSales) : a.bestCpt, b.totalSales, b.totalSales > 0 ? (b.totalSpend / b.totalSales) : b.bestCpt));
  lbEl.innerHTML = lbRows.map(g => `
    <div class="p-2.5 space-y-0.5 hover:bg-slate-50">
      <div class="flex items-center justify-between gap-2">
        <span class="font-bold text-slate-900 truncate">${esc(g.state)} · ${esc(g.account)}</span>
        <span class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold">₹${g.bestCpt} · ${g.count} ads</span>
      </div>
      <p class="text-[11px] text-slate-600 truncate">${esc(`${g.offer} / ${g.lang} — ${g.adsetName}`)}</p>
    </div>`).join('') || '<div class="p-6 text-center text-slate-400">No state winners under current filters.</div>';

  // Source State Top Ads matched strictly by Root + Language against target existing ad set(s)
  const chosenSingleMeta = tgtSel.value ? idxMap[tgtSel.value] : null;
  const srcAds = filtered.filter(a => (!srcStates.length || srcStates.includes(a.state)));
  const dedupedSrc = [];
  const seenKey = new Set();
  for (const a of srcAds) {
    const dk = a.creativeId || `${a.product}::${a.offer}::${a.lang}::${a.num || a.adName}`;
    if (seenKey.has(dk)) continue;
    seenKey.add(dk);
    const matchingTgts = chosenSingleMeta
      ? [chosenSingleMeta]
      : tgtAdsets.filter(m => m.product === a.product && uiRootKey(m.offer) === uiRootKey(a.offer) && uiLangOrHindi(m.lang).toLowerCase() === uiLangOrHindi(a.lang).toLowerCase() && m.state !== a.state);
    const missingInCount = matchingTgts.filter(m => !isAdAlreadyInIndexMeta(a, m)).length;
    dedupedSrc.push({ ...a, missingInCount, totalTgts: matchingTgts.length });
  }
  const missingOnly = dedupedSrc.filter(x => x.missingInCount > 0 || x.totalTgts === 0);
  const alreadyEverywhereCnt = dedupedSrc.length - missingOnly.length;

  listEl.innerHTML = (alreadyEverywhereCnt ? `<div class="px-3 py-1.5 bg-amber-50 text-amber-800 text-[11px] font-semibold">${alreadyEverywhereCnt} Source State ad(s) hidden because they already exist in all target existing ad sets of the same Root &amp; Language.</div>` : '') +
    (missingOnly.map(a => `
      <label class="p-2.5 flex items-center justify-between gap-2 hover:bg-slate-50 cursor-pointer">
        <div class="flex items-center gap-2 min-w-0">
          <input type="checkbox" ${STATE.topAdsSelectedUids.has(a.uid) ? 'checked' : ''} onchange="onTopAdUidToggle('${esc(a.uid)}', this.checked)" class="top-state-chk rounded border-slate-300" data-uid="${esc(a.uid)}" />
          <div class="min-w-0">
            <p class="font-bold text-slate-900 truncate">${esc(a.adName)} <span class="font-normal text-slate-500">(${esc(a.state)} · ${esc(a.account)})</span></p>
            <p class="text-[11px] text-slate-500 truncate">${esc(`${a.product} / ${a.offer} / ${a.lang}`)} · <span class="text-rose-700 font-semibold">${a.missingInCount} target existing ad set(s) missing this ad</span></p>
          </div>
        </div>
        <span class="shrink-0 font-bold text-emerald-700">₹${a.cpt} CPT · ${a.sales}s</span>
      </label>`).join('') || '<div class="p-6 text-center text-slate-400">No missing Top Ads to push across states under these filters.</div>');

  renderTopAdSetsLeverState(srcAds);
  updateTopAdsSelectionChrome();
}

function buildTopAdSetsList(adsList) {
  const byAs = new Map();
  for (const r of (adsList || [])) {
    if (!r.adsetId) continue;
    if (!byAs.has(r.adsetId)) {
      byAs.set(r.adsetId, {
        account: r.account,
        adsetId: r.adsetId,
        adsetName: r.adsetName,
        campaignId: r.campaignId,
        campaignName: r.campaignName,
        state: r.state,
        product: r.product,
        offer: r.offer,
        lang: r.lang,
        ads: [],
        totalSpend: 0,
        totalSales: 0,
        bestCpt: r.cpt
      });
    }
    const g = byAs.get(r.adsetId);
    g.ads.push(r);
    g.totalSpend += Number(r.spend || 0);
    g.totalSales += Number(r.sales || 0);
    if (r.cpt < g.bestCpt) g.bestCpt = r.cpt;
  }
  const q = document.getElementById('topAdsSearch')?.value || '';
  const preserveOrder = q && getSearchTokens(q).length >= 2;
  const getHay = g => [g.account, g.state, g.product, g.offer, g.lang, g.adsetName, g.campaignName, g.adsetId];
  return Array.from(byAs.values()).map(g => {
    const sortedAds = STATE.topAdsSort ? g.ads : g.ads.slice().sort((a, b) => compareTopPerf(a.sales, a.cpt, b.sales, b.cpt));
    const totalSales = Math.round(g.totalSales * 100) / 100;
    return {
      ...g,
      ads: sortedAds,
      topCount: sortedAds.length,
      totalSales,
      avgCpt: totalSales > 0 ? Math.round(g.totalSpend / totalSales) : g.bestCpt
    };
  }).sort((a, b) => {
    if (preserveOrder) return (getSearchMatchOrderIndex(q, getHay(a)) - getSearchMatchOrderIndex(q, getHay(b))) || compareTopPerf(a.totalSales, a.avgCpt || a.bestCpt, b.totalSales, b.avgCpt || b.bestCpt);
    if (STATE.topAdsSort) {
      const [metric, dir] = STATE.topAdsSort.split('_');
      const val = x => Number(metric === 'spend' ? x.totalSpend : (metric === 'sales' ? x.totalSales : x.avgCpt)) || 0;
      return dir === 'asc' ? val(a) - val(b) : val(b) - val(a);
    }
    return compareTopPerf(a.totalSales, a.avgCpt || a.bestCpt, b.totalSales, b.avgCpt || b.bestCpt) || (b.topCount - a.topCount);
  });
}

function renderTopAdSetsLeverState(srcAds) {
  const wrap = document.getElementById('topAdSetsStateContainer');
  if (!wrap) return;
  const sets = buildTopAdSetsList(srcAds);
  wrap.innerHTML = sets.map(g => `
    <label class="p-3 flex items-center justify-between gap-2 hover:bg-indigo-50/40 cursor-pointer">
      <div class="flex items-center gap-2 min-w-0">
        <input type="checkbox" ${STATE.topAdSetsSelectedIds.has(g.adsetId) ? 'checked' : ''} onchange="STATE.topAdSetsSelectedIds[this.checked ? 'add' : 'delete']('${esc(g.adsetId)}'); syncTopAdSetSelectAll('state');" class="top-adset-state-chk rounded border-slate-300" data-asid="${esc(g.adsetId)}" />
        <div class="min-w-0">
          <div class="flex items-center gap-1.5 flex-wrap">
            <span class="px-1.5 py-0.5 rounded bg-slate-900 text-white text-[9px] font-bold">${esc(g.account)}</span>
            <span class="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 text-[9px] font-bold">${esc(g.state)}</span>
            <span class="font-bold text-slate-900 truncate">${esc(g.adsetName)}</span>
          </div>
          <p class="text-[11px] text-slate-500 truncate mt-0.5">${esc(`${g.product} / ${g.offer} / ${g.lang}`)} · ${esc(g.campaignName)}</p>
        </div>
      </div>
      <div class="text-right shrink-0">
        <span class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold">₹${g.bestCpt} best</span>
        <p class="text-[10px] text-slate-500 mt-0.5">${g.topCount} top ads · ${g.totalSales}s</p>
      </div>
    </label>`).join('') || '<div class="p-6 text-center text-slate-400">No winning Source State Top Ad Sets under current filters.</div>';
  syncTopAdSetSelectAll('state');
}

function syncTopAdSetSelectAll(kind) {
  const chk = document.getElementById(kind === 'global' ? 'topAdSetsGlobalSelectAllChk' : 'topAdSetsStateSelectAllChk');
  const cls = kind === 'global' ? '.top-adset-global-chk' : '.top-adset-state-chk';
  if (!chk) return;
  const boxes = Array.from(document.querySelectorAll(cls));
  chk.checked = boxes.length > 0 && boxes.every(b => b.checked);
}

function toggleSelectAllTopAdSets(kind, checked) {
  const cls = kind === 'global' ? '.top-adset-global-chk' : '.top-adset-state-chk';
  document.querySelectorAll(cls).forEach(el => {
    el.checked = !!checked;
    const asid = el.getAttribute('data-asid');
    if (asid) STATE.topAdSetsSelectedIds[checked ? 'add' : 'delete'](asid);
  });
  syncTopAdSetSelectAll(kind);
}

function toggleTopAdSetsGroup(asIds, checked) {
  (asIds || []).forEach(id => STATE.topAdSetsSelectedIds[checked ? 'add' : 'delete'](id));
  renderTopAdsCurrentLever();
}

function toggleSelectAllTopStateAds(checked) {
  document.querySelectorAll('.top-state-chk').forEach(el => {
    el.checked = checked;
    const uid = el.getAttribute('data-uid');
    if (uid) STATE.topAdsSelectedUids[checked ? 'add' : 'delete'](uid);
  });
  updateTopAdsSelectionChrome();
}

async function deploySelectedCrossStateToAllMatching() {
  const data = STATE.topAdsData;
  if (!data) return;
  const sourceAds = (data.ads || []).filter(a => STATE.topAdsSelectedUids.has(a.uid));
  if (!sourceAds.length) return showErrorBanner('Tick at least one missing Top Ad first.');
  const tgtAsId = document.getElementById('topAdsTgtAdsetSelect')?.value || '';
  const tgtStates = window.StateMulti ? StateMulti.list('topAdsTgtState') : ((document.getElementById('topAdsTgtState')?.value && document.getElementById('topAdsTgtState').value !== 'ALL_OTHER') ? [document.getElementById('topAdsTgtState').value] : []);
  const allowedAccts = window.AcctMulti ? AcctMulti.list('topAdsAccountFilter') : ['ALL'];
  const inMainAcct = a => !window.AcctMulti || AcctMulti.has('topAdsAccountFilter', a);
  const idxMap = data.adsetCreativeIndex || {};
  const maxAds = Math.max(1, Math.min(50, parseInt(document.getElementById('topDeployMaxAds')?.value || '6', 10) || 6));

  let targets = [];
  if (tgtAsId && idxMap[tgtAsId]) {
    if (!inMainAcct(idxMap[tgtAsId].account)) return showErrorBanner(`Focused target ad set belongs to ${idxMap[tgtAsId].account}, which is excluded by your Account filter.`);
    targets = [{ ...idxMap[tgtAsId] }];
  } else {
    targets = getMatchingExistingAdsetsForAds(sourceAds, { targetStateFilter: tgtStates })
      .filter(m => inMainAcct(m.account) && sourceAds.some(a => a.product === m.product && uiRootKey(a.offer) === uiRootKey(m.offer) && uiLangOrHindi(a.lang).toLowerCase() === uiLangOrHindi(m.lang).toLowerCase() && m.state !== a.state && !isAdAlreadyInIndexMeta(a, m)))
      .map(m => ({ ...m }));
  }
  if (!targets.length) return showErrorBanner('No matching existing ad sets in Target State(s) & selected Account(s) are missing the selected Top Ad(s).');

  await withBusyAction('top_ads_push', 'Pushing Top Ads to Existing Ad Sets...', `Pushing ${sourceAds.length} Top Ad(s) into ${targets.length} existing same-Root/Lang ad set(s) (skipping duplicates)...`, null, async () => {
    try {
      const res = await api('/api/top-ads/launch', {
        method: 'POST',
        body: JSON.stringify({
          sourceAds,
          targetMode: 'existing_adset',
          targets,
          allowedAccounts: allowedAccts,
          maxAds,
          targetTotalMode: true
        })
      });
      STATE.activeTopAdsJobId = res.jobId || null;
      showLiveBanner(15, `Pushing ${sourceAds.length} Top Ad(s) into ${targets.length} existing ad set(s) (Target Cap ${maxAds})...`);
      renderApplyBannerProgress('topAdsStatusBanner', `Pushing missing Top Ad(s) up to Target ${maxAds} active across ${targets.length} matching existing ad set(s)...`);
    } catch (e) { showErrorBanner(e.message); }
  });
}

function renderTopAdsLeverGlobal(filtered) {
  const wrap = document.getElementById('topAdsGlobalGroupsContainer');
  if (!wrap) return;
  const gMap = new Map();
  for (const r of filtered) {
    const k = `${r.product}::${r.offer}::${r.lang}`;
    if (!gMap.has(k)) gMap.set(k, { product: r.product, offer: r.offer, lang: r.lang, ads: [] });
    gMap.get(k).ads.push(r);
  }
  const groups = STATE.topAdsSort ? Array.from(gMap.values()) : Array.from(gMap.values()).sort((a, b) => {
    const agg = grp => grp.ads.reduce((acc, x) => ({ s: acc.s + Number(x.sales || 0), sp: acc.sp + Number(x.spend || 0) }), { s: 0, sp: 0 });
    const aa = agg(a);
    const bb = agg(b);
    return compareTopPerf(aa.s, aa.s > 0 ? (aa.sp / aa.s) : a.ads[0].cpt, bb.s, bb.s > 0 ? (bb.sp / bb.s) : b.ads[0].cpt);
  });
  if (!groups.length) {
    wrap.innerHTML = '<div class="bg-white rounded-2xl border border-slate-200 p-8 text-center text-xs text-slate-400">No Top Ads match your filters.</div>';
    updateTopAdsSelectionChrome();
    return;
  }
  wrap.innerHTML = groups.map(g => {
    const matchCount = getMatchingExistingAdsetsForAds(g.ads).length;
    const shownAds = g.ads.slice(0, 20);
    const groupAllChecked = shownAds.length > 0 && shownAds.every(a => STATE.topAdsSelectedUids.has(a.uid));
    return `
    <div class="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
      <div class="px-4 py-2.5 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div class="flex items-center gap-2">
          <label class="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-slate-200 font-semibold cursor-pointer">
            <input type="checkbox" ${groupAllChecked ? 'checked' : ''} onchange='toggleSelectAllGroupTopAds(${JSON.stringify(shownAds.map(x => x.uid)).replace(/'/g, "&#39;")}, this.checked)' class="rounded border-slate-300" />
            <span>All</span>
          </label>
          <span class="px-2 py-0.5 rounded bg-rose-600 text-white font-bold">${esc(g.product)}</span>
          <span class="font-bold text-slate-900">${esc(g.offer)} — ${esc(g.lang)}</span>
          <span class="text-slate-500">(${g.ads.length} ads · Best ₹${g.ads[0].cpt} · ${matchCount} matching existing ad sets)</span>
        </div>
        <button type="button" onclick="openTopAdsDeployModalForGroup('${esc(g.product)}', '${esc(g.offer)}', '${esc(g.lang)}')" class="px-3 py-1 rounded-lg bg-rose-600 text-white font-semibold hover:bg-rose-700">Push ${esc(g.offer)}/${esc(g.lang)} to Existing Ad Sets</button>
      </div>
      <div class="divide-y divide-slate-100 text-xs">
        ${shownAds.map(a => {
      const isPaused = String(a.effectiveStatus || '').toUpperCase() !== 'ACTIVE';
      return `
          <label class="px-4 py-2 flex items-center justify-between gap-2 hover:bg-slate-50 cursor-pointer">
            <div class="flex items-center gap-2.5 min-w-0">
              <input type="checkbox" ${STATE.topAdsSelectedUids.has(a.uid) ? 'checked' : ''} onchange="onTopAdUidToggle('${esc(a.uid)}', this.checked)" class="top-global-chk rounded border-slate-300" data-uid="${esc(a.uid)}" />
              <div class="min-w-0">
                <p class="font-bold text-slate-900 truncate">${esc(a.adName)} <span class="font-normal text-slate-500">(${esc(a.account)} · ${esc(a.state)})</span></p>
                <p class="text-[11px] text-slate-500 truncate">${esc(a.campaignName)} -> ${esc(a.adsetName)}</p>
              </div>
            </div>
            <div class="text-right shrink-0 flex items-center gap-2">
              <span class="px-1.5 py-0.5 rounded text-[9px] font-bold ${isPaused ? 'bg-amber-200 text-amber-900' : 'bg-emerald-100 text-emerald-800'}">${isPaused ? 'PAUSED' : 'ACTIVE'}</span>
              <span class="font-bold text-emerald-700">₹${a.cpt} CPT</span>
              <span class="text-slate-500">${a.sales}s · ₹${a.spend}</span>
            </div>
          </label>`;
    }).join('')}
      </div>
    </div>`;
  }).join('');

  renderTopAdSetsLeverGlobal(filtered);
  updateTopAdsSelectionChrome();
}

function renderTopAdSetsLeverGlobal(filtered) {
  const wrap = document.getElementById('topAdSetsGlobalContainer');
  if (!wrap) return;
  const allSets = buildTopAdSetsList(filtered);
  const gMap = new Map();
  for (const s of allSets) {
    const k = `${s.product}::${s.offer}::${s.lang}`;
    if (!gMap.has(k)) gMap.set(k, { product: s.product, offer: s.offer, lang: s.lang, sets: [] });
    gMap.get(k).sets.push(s);
  }
  const groups = STATE.topAdsSort ? Array.from(gMap.values()) : Array.from(gMap.values()).sort((a, b) => {
    const agg = grp => grp.sets.reduce((acc, x) => ({ s: acc.s + Number(x.totalSales || 0), sp: acc.sp + Number(x.totalSpend || 0) }), { s: 0, sp: 0 });
    const aa = agg(a);
    const bb = agg(b);
    return compareTopPerf(aa.s, aa.s > 0 ? (aa.sp / aa.s) : (a.sets[0].avgCpt || a.sets[0].bestCpt), bb.s, bb.s > 0 ? (bb.sp / bb.s) : (b.sets[0].avgCpt || b.sets[0].bestCpt));
  });
  wrap.innerHTML = groups.map(g => {
    const shown = g.sets.slice(0, 12);
    const allChk = shown.length > 0 && shown.every(x => STATE.topAdSetsSelectedIds.has(x.adsetId));
    return `
    <div class="bg-white rounded-2xl border border-indigo-200 shadow-sm overflow-hidden">
      <div class="px-3.5 py-2 border-b border-indigo-100 bg-indigo-50/50 flex items-center justify-between gap-2 text-xs">
        <div class="flex items-center gap-2 min-w-0">
          <label class="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-indigo-200 font-semibold cursor-pointer">
            <input type="checkbox" ${allChk ? 'checked' : ''} onchange='toggleTopAdSetsGroup(${JSON.stringify(shown.map(x => x.adsetId)).replace(/'/g, "&#39;")}, this.checked)' class="rounded border-slate-300" />
            <span>All</span>
          </label>
          <span class="px-1.5 py-0.5 rounded bg-indigo-600 text-white text-[10px] font-bold">${esc(g.product)}</span>
          <span class="font-bold text-slate-900 truncate">${esc(g.offer)} — ${esc(g.lang)}</span>
        </div>
        <span class="text-[11px] text-slate-500 shrink-0">${g.sets.length} sets · Best ₹${g.sets[0].bestCpt}</span>
      </div>
      <div class="divide-y divide-slate-100 text-xs">
        ${shown.map(s => `
          <label class="px-3.5 py-2 flex items-center justify-between gap-2 hover:bg-indigo-50/30 cursor-pointer">
            <div class="flex items-center gap-2 min-w-0">
              <input type="checkbox" ${STATE.topAdSetsSelectedIds.has(s.adsetId) ? 'checked' : ''} onchange="STATE.topAdSetsSelectedIds[this.checked ? 'add' : 'delete']('${esc(s.adsetId)}'); syncTopAdSetSelectAll('global');" class="top-adset-global-chk rounded border-slate-300" data-asid="${esc(s.adsetId)}" />
              <div class="min-w-0">
                <p class="font-bold text-slate-900 truncate">${esc(s.adsetName)} <span class="font-normal text-slate-500">(${esc(s.account)} · ${esc(s.state)})</span></p>
                <p class="text-[10px] text-slate-500 truncate">${esc(s.campaignName)}</p>
              </div>
            </div>
            <div class="text-right shrink-0">
              <span class="font-bold text-emerald-700">₹${s.bestCpt}</span>
              <span class="text-[10px] text-slate-500 block">${s.topCount} ads · ${s.totalSales}s</span>
            </div>
          </label>`).join('')}
      </div>
    </div>`;
  }).join('') || '<div class="bg-white rounded-2xl border border-slate-200 p-8 text-center text-xs text-slate-400">No winning Top Ad Sets match your filters.</div>';
  syncTopAdSetSelectAll('global');
}

// Team rules (same as server lib/presets.js): MT campaigns always say MT, all other campaigns are AT;
// no language written = Hindi.
function uiCampaignProduct(name) {
  return /(?:^|[^A-Za-z])(?:MT|Milk\s*Tea|Milktea|Milti)(?:[^A-Za-z]|$)/i.test(String(name || '')) ? 'MT' : 'AT';
}
function uiOwnProduct(name) {
  const n = String(name || '').trim();
  if (/^(?:AT|Arjuna?\s*Tea|Arjuna)(?:[\s_\-|]|$)/i.test(n)) return 'AT';
  if (/^(?:MT|Milk\s*Tea|Milktea|Milti)(?:[\s_\-|]|$)/i.test(n)) return 'MT';
  return '';
}
function uiLangOrHindi(lang) {
  const l = String(lang || '').trim();
  return (!l || /^(unknown|other|unclassified|\?)$/i.test(l)) ? 'Hindi' : l;
}
function uiAdProduct(a) { return uiOwnProduct(a && a.adName) || String((a && a.product) || '').toUpperCase() || uiCampaignProduct(a && a.campaignName); }
const uiRootKey = r => String(r || '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/s$/, '');

function isLangAllowedForStateUi(lang, state, extra = {}) {
  const map = (STATE.stateAllowedLangs && Object.keys(STATE.stateAllowedLangs).length) ? STATE.stateAllowedLangs : {};
  const l = uiLangOrHindi(lang).toLowerCase();
  if (l === 'english') return true;
  const rawState = String(state || '').trim();
  const cName = String((extra && extra.campaignName) || '');
  const allStates = Array.isArray(extra && extra.allStates) ? extra.allStates : [];
  const scanned = Array.isArray(extra && extra.existingLangs)
    ? extra.existingLangs.map(x => uiLangOrHindi(x).toLowerCase()).filter(Boolean)
    : [];
  const checkSingle = st => {
    const raw = String(st || '').trim();
    const parts = raw.split(/\|\|/).map(x => x.trim()).filter(Boolean);
    if (parts.length > 1) return parts.some(checkSingle);
    const stLow = raw.toLowerCase();
    if (!stLow || stLow === 'unmapped' || stLow === 'pan india') return true;
    if (map[stLow]) return map[stLow].includes('*') || map[stLow].includes(l);
    const resolved = uiResolveState(raw);
    if (resolved && resolved !== 'Unmapped' && resolved !== 'PAN India') {
      const rk = resolved.toLowerCase();
      if (map[rk]) return map[rk].includes('*') || map[rk].includes(l);
    }
    const matched = Object.keys(map).filter(k => k !== 'up' && k !== 'mp' && k !== 'ncr' && stLow.includes(k)).sort((a, b) => b.length - a.length);
    if (!matched.length) return true;
    return matched.some(k => map[k].includes('*') || map[k].includes(l));
  };
  const parts = rawState.split(/\|\|/).map(x => x.trim()).filter(Boolean);
  if (parts.length > 1) {
    return parts.some(checkSingle);
  }
  const s = rawState.toLowerCase();
  const isMultiOrUnsure = !s || s === 'unmapped' || s === 'pan india' || s === 'north india' || s === 'south india'
    || (allStates.length > 0 && allStates.length !== 1)
    || allStates.some(x => /^(?:north india|south india|pan india|unmapped)$/i.test(String(x || '').trim()))
    || /\b(?:south|pan\s*india|multi\s*state|all\s*states?)\b/i.test(cName)
    || (/\bnorth\b/i.test(cName) && !/\bnorth\s+bengal\b/i.test(cName))
    || (!map[s] && (!uiResolveState(rawState) || uiResolveState(rawState) === 'Unmapped') && !Object.keys(map).some(k => k !== 'up' && k !== 'mp' && k !== 'ncr' && s.includes(k)));
  if (isMultiOrUnsure) {
    if (scanned.length) return scanned.includes(l);
    if (allStates.length) return allStates.some(checkSingle);
    return checkSingle(state);
  }
  return checkSingle(allStates[0] || state);
}

async function openTopAdSetsDeployModal(leverKind) {
  const allSets = buildTopAdSetsList(getFilteredTopAds());
  const sourceAdSets = allSets.filter(s => STATE.topAdSetsSelectedIds.has(s.adsetId));
  if (!sourceAdSets.length) return showErrorBanner('Tick at least one Top Ad Set in Column 2 first.');
  STATE.topAdSetsDeployCtx = {
    leverKind,
    sourceAdSets,
    campaigns: null,
    selectedCampIds: new Set()
  };
  const srcLangs = Array.from(new Set(sourceAdSets.map(s => s.lang).filter(Boolean)));
  document.getElementById('topAdSetsDeployTitle').textContent = `Push ${sourceAdSets.length} Top Ad Set(s) into Target Campaigns`;
  document.getElementById('topAdSetsDeploySub').textContent = `Selected language(s): ${srcLangs.join(', ') || 'All'} — Max Active Ad Sets cap applies per campaign; State ↔ Language lock prevents wrong-language pushes.`;
  document.getElementById('topAdSetsMaxPerCamp').value = '10';
  document.getElementById('topAdSetsBudget').value = '';
  document.getElementById('topAdSetsBid').value = '';
  const roasEl = document.getElementById('topAdSetsRoas');
  if (roasEl) roasEl.value = '';
  const perSetEl = document.getElementById('topAdSetsAdsPerSet');
  if (perSetEl) perSetEl.value = '6';
  const idInput = document.getElementById('topAdSetsCampIdsInput');
  if (idInput) idInput.value = '';
  const exInput = document.getElementById('topAdSetsTgtExclude');
  if (exInput) exInput.value = '';
  if (window.AcctMulti) {
    const mainAccts = AcctMulti.list('topAdsAccountFilter');
    AcctMulti.set('topAdSetsTgtAcctFilter', mainAccts.length ? mainAccts : ['ALL'], true);
  }
  STATE.topAdSetsDeployCtx.perSet = {};
  renderTopAdSetsPerSet();
  updateTopAdSetsSelBadge();
  document.getElementById('modalTopAdSetsDeploy').classList.remove('hidden');
  await reloadTopAdSetsDeployCampaigns(leverKind);
}

function topAdSetCampNeedMeta(c, sourceAdSets, maxCap) {
  const activeCnt = Number(c.activeAdsetCount !== undefined ? c.activeAdsetCount : (c.adsetCount || 0));
  const slotsLeft = Math.max(0, maxCap - activeCnt);
  const campProd = uiCampaignProduct(c.campaignName);
  const normRLKey = (prod, off, lng) => `${String(prod || '').toUpperCase()}::${uiRootKey(off)}::${uiLangOrHindi(lng).toLowerCase()}`;
  const existingRL = new Set((c.existingRootLangKeys || []).map(k => {
    const p = String(k || '').split('::');
    return p.length >= 3 ? normRLKey(p[0], p[1], p[2]) : String(k || '').toLowerCase();
  }));
  const matchingSets = (sourceAdSets || []).filter(sa => (uiOwnProduct(sa.adsetName) || String(sa.product || '').toUpperCase() || uiCampaignProduct(sa.campaignName)) === campProd && isLangAllowedForStateUi(sa.lang, c.state, { campaignName: c.campaignName, allStates: c.allStates, existingLangs: c.existingLangs }));
  let alreadyHaveCount = 0;
  for (const sa of matchingSets) {
    const sProd = uiOwnProduct(sa.adsetName) || String(sa.product || '').toUpperCase() || uiCampaignProduct(sa.campaignName);
    const key = normRLKey(sProd, sa.offer, sa.lang);
    if (sa.offer && sa.lang && existingRL.has(key)) alreadyHaveCount++;
  }
  const newNeededCount = Math.max(0, matchingSets.length - alreadyHaveCount);
  const willPushCount = Math.min(slotsLeft, newNeededCount);
  const langBlocked = matchingSets.length === 0;
  const full = !langBlocked && slotsLeft <= 0;
  const alreadyHasAll = !langBlocked && !full && newNeededCount === 0;
  const actionable = !langBlocked && !full && !alreadyHasAll && willPushCount > 0;
  return { activeCnt, slotsLeft, matchingCount: matchingSets.length, alreadyHaveCount, newNeededCount, willPushCount, langBlocked, full, alreadyHasAll, actionable };
}

async function reloadTopAdSetsDeployCampaigns(initialLeverKind = null) {
  const ctx = STATE.topAdSetsDeployCtx;
  if (!ctx) return;
  const includePaused = !!document.getElementById('topAdSetsIncludePaused')?.checked;
  const listEl = document.getElementById('topAdSetsDeployCampList');
  if (listEl) listEl.innerHTML = '<div class="p-6 text-center text-slate-500">Loading campaigns across all 8 accounts...</div>';
  const noticeEl = document.getElementById('topAdSetsDeployNotice');
  if (noticeEl) { noticeEl.classList.add('hidden'); noticeEl.innerHTML = ''; }
  try {
    const campRes = await api('/api/campaigns/existing', { method: 'POST', body: JSON.stringify({ accounts: ['ALL'], includePaused, includeTargeting: false }) });
    if (STATE.topAdSetsDeployCtx) {
      STATE.topAdSetsDeployCtx.campaigns = campRes.campaigns || [];
      STATE.topAdSetsDeployCtx.loadErrors = campRes.errors || [];
      STATE.topAdSetsDeployCtx.rateLimitedAccounts = campRes.rateLimitedAccounts || [];
      const stEl = document.getElementById('topAdSetsTgtStateFilter');
      if (stEl) {
        const states = Array.from(new Set(STATE.topAdSetsDeployCtx.campaigns.map(c => c.state || 'Unmapped'))).sort();
        stEl.innerHTML = `<option value="ALL">All States (${states.length})</option>` + states.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
        if (window.StateMulti) StateMulti.refresh('topAdSetsTgtStateFilter');
      }
      // Never auto-select campaigns across accounts; only pre-filter target states if explicitly selected
      if (initialLeverKind === 'state') {
        const tgtStates = window.StateMulti ? StateMulti.list('topAdsTgtState') : ((document.getElementById('topAdsTgtState')?.value && document.getElementById('topAdsTgtState').value !== 'ALL_OTHER') ? [document.getElementById('topAdsTgtState').value] : []);
        if (tgtStates.length && window.StateMulti) StateMulti.set('topAdSetsTgtStateFilter', tgtStates, true);
      }
      renderTopAdSetsDeployCampaigns();
    }
  } catch (e) {
    if (listEl) listEl.innerHTML = `<div class="p-4 text-rose-600">${esc(e.message)}</div>`;
  }
}

function getFilteredTopAdSetsDeployCampaigns() {
  const ctx = STATE.topAdSetsDeployCtx;
  if (!ctx || !ctx.campaigns) return [];
  const q = document.getElementById('topAdSetsTgtSearch')?.value || '';
  const exQ = String(document.getElementById('topAdSetsTgtExclude')?.value || '').trim();
  const idQ = document.getElementById('topAdSetsCampIdsInput')?.value || '';
  const pastedIds = idQ.split(/[\s,;|\n]+/).map(s => s.trim()).filter(Boolean);
  let list = ctx.campaigns.filter(c => {
    if (!AcctMulti.has('topAdSetsTgtAcctFilter', c.account)) return false;
    if (window.StateMulti && !StateMulti.has('topAdSetsTgtStateFilter', c.state || 'Unmapped')) return false;
    const hay = [c.account, c.state, c.campaignName, c.campaignId];
    if (exQ && matchesMultiSearch(exQ, hay)) return false;
    if (q && !matchesMultiSearch(q, hay)) return false;
    if (pastedIds.length && !pastedIds.some(pid => String(c.campaignId) === pid || String(c.campaignId).includes(pid))) return false;
    return true;
  });
  if (pastedIds.length) {
    list.sort((a, b) => {
      const ia = pastedIds.findIndex(pid => String(a.campaignId) === pid || String(a.campaignId).includes(pid));
      const ib = pastedIds.findIndex(pid => String(b.campaignId) === pid || String(b.campaignId).includes(pid));
      return (ia < 0 ? 9999 : ia) - (ib < 0 ? 9999 : ib);
    });
  }
  return list;
}

function selectTopAdSetsByPastedIds() {
  const ctx = STATE.topAdSetsDeployCtx;
  if (!ctx) return;
  const idQ = document.getElementById('topAdSetsCampIdsInput')?.value || '';
  const exQ = String(document.getElementById('topAdSetsTgtExclude')?.value || '').trim();
  const pastedIds = idQ.split(/[\s,;|\n]+/).map(s => s.trim()).filter(Boolean);
  if (!pastedIds.length) return showToast('Paste at least one Campaign ID first.', 'warn');
  const maxCap = Math.max(1, Math.min(50, parseInt(document.getElementById('topAdSetsMaxPerCamp')?.value || '10', 10) || 10));
  let matched = 0;
  let blocked = 0;
  (ctx.campaigns || []).forEach(c => {
    if (!AcctMulti.has('topAdSetsTgtAcctFilter', c.account)) return;
    if (window.StateMulti && !StateMulti.has('topAdSetsTgtStateFilter', c.state || 'Unmapped')) return;
    if (exQ && matchesMultiSearch(exQ, [c.account, c.state, c.campaignName, c.campaignId])) return;
    if (!pastedIds.some(pid => String(c.campaignId) === pid || String(c.campaignId).includes(pid))) return;
    const m = topAdSetCampNeedMeta(c, ctx.sourceAdSets, maxCap);
    if (m.actionable) {
      ctx.selectedCampIds.add(c.campaignId);
      matched++;
    } else {
      blocked++;
    }
  });
  renderTopAdSetsDeployCampaigns();
  showToast(`Checked ${matched} needing Campaign ID(s) in current filter${blocked ? ` (${blocked} skipped — Full / Already Has All / Lang Rule)` : ''}.`, matched ? 'success' : 'warn');
}

function updateTopAdSetsSelBadge() {
  const ctx = STATE.topAdSetsDeployCtx;
  const cnt = ctx ? ctx.selectedCampIds.size : 0;
  const el = document.getElementById('topAdSetsSelCount');
  if (el) el.textContent = `${cnt} campaign(s) selected`;
  const btn = document.getElementById('btnConfirmTopAdSetsDeploy');
  if (btn) btn.textContent = cnt ? `Push Top Ad Sets Now (${cnt} selected)` : 'Push Top Ad Sets Now';
}

function clearTopAdSetsDeploySelection() {
  if (!STATE.topAdSetsDeployCtx) return;
  STATE.topAdSetsDeployCtx.selectedCampIds.clear();
  document.querySelectorAll('.top-adsets-camp-chk').forEach(c => { c.checked = false; });
  updateTopAdSetsSelBadge();
}

function renderTopAdSetsDeployCampaigns() {
  const ctx = STATE.topAdSetsDeployCtx;
  if (!ctx || !ctx.campaigns) return;
  const noticeEl = document.getElementById('topAdSetsDeployNotice');
  if (noticeEl) {
    const notes = [];
    (ctx.rateLimitedAccounts || []).forEach(r => notes.push(`⏸ <b>${esc(r.account)}</b> rate-limited (${Math.ceil((r.cooldownSecLeft || 0) / 60) || 1}m cooldown)`));
    (ctx.loadErrors || []).forEach(err => notes.push(`⚠️ ${esc(err)}`));
    if (notes.length) {
      noticeEl.innerHTML = notes.join(' · ');
      noticeEl.classList.remove('hidden');
    } else {
      noticeEl.classList.add('hidden');
      noticeEl.innerHTML = '';
    }
  }
  const maxCap = Math.max(1, Math.min(50, parseInt(document.getElementById('topAdSetsMaxPerCamp')?.value || '10', 10) || 10));
  const exQ = String(document.getElementById('topAdSetsTgtExclude')?.value || '').trim();
  // Prune any selection outside active Account/State/Exclude filters so hidden targets never push
  (ctx.campaigns || []).forEach(c => {
    if (!AcctMulti.has('topAdSetsTgtAcctFilter', c.account) || (window.StateMulti && !StateMulti.has('topAdSetsTgtStateFilter', c.state || 'Unmapped')) || (exQ && matchesMultiSearch(exQ, [c.account, c.state, c.campaignName, c.campaignId]))) {
      ctx.selectedCampIds.delete(c.campaignId);
    }
  });
  const onlyActionable = !!document.getElementById('topAdSetsOnlyActionable')?.checked;
  const hasPastedIds = !!(document.getElementById('topAdSetsCampIdsInput')?.value || '').trim();
  const baseList = getFilteredTopAdSetsDeployCampaigns();
  let actionableCnt = 0;
  let fullCnt = 0;
  let dupAllCnt = 0;
  const decorated = baseList.map(c => {
    const m = topAdSetCampNeedMeta(c, ctx.sourceAdSets, maxCap);
    if (m.actionable) actionableCnt++;
    else if (m.full) fullCnt++;
    else if (m.alreadyHasAll) dupAllCnt++;
    return { c, m };
  });
  const sumEl = document.getElementById('topAdSetsActionableSummary');
  if (sumEl) {
    const parts = [];
    if (fullCnt) parts.push(`${fullCnt} full`);
    if (dupAllCnt) parts.push(`${dupAllCnt} already have all`);
    sumEl.textContent = `${actionableCnt} need sets${parts.length ? ` (${parts.join(' · ')}${onlyActionable && !hasPastedIds ? ' hidden' : ''})` : ''}`;
  }
  const shown = (onlyActionable && !hasPastedIds) ? decorated.filter(x => x.m.actionable) : decorated;
  document.getElementById('topAdSetsDeployCampList').innerHTML = shown.map(({ c, m }) => {
    const disabled = !m.actionable;
    if (disabled) ctx.selectedCampIds.delete(c.campaignId);
    const capTxt = m.langBlocked
      ? `Blocked (Lang Rule)`
      : m.full
        ? `${m.activeCnt}/${maxCap} active (Full — won't push)`
        : m.alreadyHasAll
          ? `${m.activeCnt}/${maxCap} · All ${m.matchingCount} Root/Lang already exist (Skip)`
          : `${m.activeCnt}/${maxCap} · +${m.willPushCount} fits${m.newNeededCount > m.willPushCount ? ` (${m.newNeededCount} selected)` : ''}${m.alreadyHaveCount ? ` (${m.alreadyHaveCount} already exist)` : ''}`;
    const capCls = m.langBlocked ? 'text-amber-700 font-bold' : (m.full ? 'text-rose-600 font-bold' : (m.alreadyHasAll ? 'text-slate-500 font-semibold' : 'text-emerald-700 font-bold'));
    const isChecked = !disabled && ctx.selectedCampIds.has(c.campaignId);
    const campGoalBadge = c.isRoas
      ? `<span class="px-1.5 py-0.2 rounded bg-violet-100 text-violet-800 text-[9px] font-bold shrink-0">ROAS</span>`
      : `<span class="px-1.5 py-0.2 rounded bg-sky-100 text-sky-800 text-[9px] font-bold shrink-0">Cost Cap</span>`;
    return `
      <label class="flex items-center justify-between gap-2 p-1.5 rounded ${disabled ? 'opacity-55 cursor-not-allowed' : 'hover:bg-white cursor-pointer'}">
        <span class="flex items-center gap-2 min-w-0">
          <input type="checkbox" ${isChecked ? 'checked' : ''} ${disabled ? 'disabled' : ''} onchange="STATE.topAdSetsDeployCtx.selectedCampIds[this.checked ? 'add' : 'delete']('${esc(c.campaignId)}');updateTopAdSetsSelBadge();" class="top-adsets-camp-chk" data-cid="${esc(c.campaignId)}" />
          <strong class="shrink-0">${esc(c.account)}</strong>
          <span class="text-indigo-700 font-semibold shrink-0">${esc(c.state)}</span>
          ${campGoalBadge}
          <span class="truncate">${esc(c.campaignName)}</span>
          <span class="text-[10px] font-mono text-slate-400 shrink-0">${esc(c.campaignId)}</span>
        </span>
        <span class="text-[10px] shrink-0 ${capCls}">${esc(capTxt)}</span>
      </label>`;
  }).join('') || `<p class="p-4 text-center text-slate-400">${baseList.length && onlyActionable ? 'All matching campaigns are already Full or already contain these Root/Lang ad sets (uncheck "Only Needing New Sets" to inspect).' : 'No campaigns match filters or pasted IDs.'}</p>`;
  updateTopAdSetsSelBadge();
}

function toggleTopAdSetsDeployAllVisible() {
  const chks = Array.from(document.querySelectorAll('.top-adsets-camp-chk')).filter(c => !c.disabled);
  const all = chks.length > 0 && chks.every(c => c.checked);
  chks.forEach(c => {
    c.checked = !all;
    const cid = c.getAttribute('data-cid');
    if (cid && STATE.topAdSetsDeployCtx) STATE.topAdSetsDeployCtx.selectedCampIds[!all ? 'add' : 'delete'](cid);
  });
  updateTopAdSetsSelBadge();
}

// Ordered ads for a new Top Ad Set: winners (≤ Max CPT, best CPT first), then other ads from the
// same ad set that got a sale, ranked by sales — used when the winners are fewer than the ads count.
function topAdSetOrderedAds(srcAs) {
  const winners = (srcAs.ads || []).slice().sort((a, b) => compareTopPerf(a.sales, a.cpt, b.sales, b.cpt, 250));
  const have = new Set(winners.map(a => String(a.adId)));
  // Backups: more sales + good CPT within backup CPT cap
  const minSales = Math.max(1, parseInt(document.getElementById('topAdSetsBackupSales')?.value || '2', 10) || 2);
  const maxCpt = parseFloat(document.getElementById('topAdSetsBackupCpt')?.value || '350') || 350;
  const fillers = ((STATE.topAdsData && STATE.topAdsData.ads) || [])
    .filter(a => String(a.adsetId) === String(srcAs.adsetId) && !have.has(String(a.adId))
      && Number(a.sales || 0) >= minSales && Number(a.cpt || 0) > 0 && Number(a.cpt) <= maxCpt)
    .sort((a, b) => compareTopPerf(a.sales, a.cpt, b.sales, b.cpt, maxCpt));
  return { winners, fillers };
}

function topAdSetsNum(id) {
  const v = parseFloat(document.getElementById(id)?.value || '');
  return (Number.isFinite(v) && v > 0) ? v : null;
}

// Per new ad set settings: own value if typed, else the "all" value from the top row
function topAdSetsEffective(srcAs) {
  const ctx = STATE.topAdSetsDeployCtx || {};
  const own = (ctx.perSet && ctx.perSet[srcAs.adsetId]) || {};
  const num = v => { const n = parseFloat(v); return (Number.isFinite(n) && n > 0) ? n : null; };
  const adsCount = num(own.adsCount) || topAdSetsNum('topAdSetsAdsPerSet') || 6;
  return {
    budgetRs: num(own.budgetRs) || topAdSetsNum('topAdSetsBudget'),
    bidRs: num(own.bidRs) || topAdSetsNum('topAdSetsBid'),
    roas: num(own.roas) || topAdSetsNum('topAdSetsRoas'),
    adsCount: Math.max(1, Math.min(20, Math.round(adsCount)))
  };
}

function setTopAdSetPerSet(adsetId, field, val) {
  const ctx = STATE.topAdSetsDeployCtx;
  if (!ctx) return;
  ctx.perSet = ctx.perSet || {};
  ctx.perSet[adsetId] = { ...(ctx.perSet[adsetId] || {}), [field]: val };
  renderTopAdSetsPerSet();
}

function renderTopAdSetsPerSet() {
  const el = document.getElementById('topAdSetsPerSetList');
  const ctx = STATE.topAdSetsDeployCtx;
  if (!el || !ctx) return;
  const allBudget = topAdSetsNum('topAdSetsBudget');
  const allBid = topAdSetsNum('topAdSetsBid');
  const allRoas = topAdSetsNum('topAdSetsRoas');
  const allAds = topAdSetsNum('topAdSetsAdsPerSet') || 6;
  el.innerHTML = `<table class="w-full text-[11px]">
    <thead class="bg-slate-50 text-slate-500 uppercase text-[10px]"><tr><th class="p-1.5 text-left">Ad set</th><th class="p-1.5 text-left">Ads that will go</th><th class="p-1.5">Budget ₹</th><th class="p-1.5 text-sky-800">Cost Cap ₹</th><th class="p-1.5 text-violet-800">ROAS x</th><th class="p-1.5">Ads</th></tr></thead>
    <tbody class="divide-y divide-slate-100">${ctx.sourceAdSets.map(s => {
    const own = (ctx.perSet && ctx.perSet[s.adsetId]) || {};
    const eff = topAdSetsEffective(s);
    const { winners, fillers } = topAdSetOrderedAds(s);
    const n = eff.adsCount;
    let plan;
    if (!n) plan = `<span class="text-slate-600">All ${winners.length} winner(s)</span>`;
    else {
      const w = Math.min(n, winners.length);
      const f = Math.min(n - w, fillers.length);
      const short = n - w - f;
      plan = `<span class="text-emerald-700 font-semibold">${w} best</span>${f ? ` + <span class="text-amber-700 font-semibold">${f} backup by sales</span>` : ''}${short > 0 ? ` + <span class="text-sky-700 font-semibold">${short} from Drive (first ads)</span>` : ''}`;
    }
    const inp = (field, val, ph, w, step = 'any', cls = 'border-slate-300') => `<input type="number" min="0" step="${step}" value="${esc(val || '')}" placeholder="${esc(ph)}" onchange="setTopAdSetPerSet('${esc(s.adsetId)}', '${field}', this.value)" class="${w} rounded border ${cls} px-1.5 py-0.5 text-center">`;
    return `<tr>
        <td class="p-1.5 max-w-[220px]"><div class="font-semibold text-slate-800 truncate" title="${esc(s.adsetName)}">${esc(s.adsetName)}</div><div class="text-[10px] text-slate-500">${esc(s.account)} · ${esc(s.state || '')} · best ₹${esc(s.bestCpt)}</div></td>
        <td class="p-1.5">${plan}</td>
        <td class="p-1.5 text-center">${inp('budgetRs', own.budgetRs, allBudget || 'Inherit', 'w-20', '50')}</td>
        <td class="p-1.5 text-center">${inp('bidRs', own.bidRs, allBid || 'Inherit', 'w-16', '5', 'border-sky-300')}</td>
        <td class="p-1.5 text-center">${inp('roas', own.roas, allRoas || 'Inherit', 'w-16', '0.05', 'border-violet-300')}</td>
        <td class="p-1.5 text-center">${inp('adsCount', own.adsCount, allAds || 'All', 'w-14', '1')}</td>
      </tr>`;
  }).join('')}</tbody></table>`;
}

async function confirmTopAdSetsDeployExecution() {
  const ctx = STATE.topAdSetsDeployCtx;
  if (!ctx || !ctx.campaigns) return;
  const maxAdsetsPerCamp = Math.max(1, Math.min(50, parseInt(document.getElementById('topAdSetsMaxPerCamp')?.value || '10', 10) || 10));
  const bgt = parseFloat(document.getElementById('topAdSetsBudget')?.value || '');
  const bid = parseFloat(document.getElementById('topAdSetsBid')?.value || '');
  const roasVal = parseFloat(document.getElementById('topAdSetsRoas')?.value || '');
  const ignoreLangLock = false; // always on
  const allowedAccounts = window.AcctMulti ? AcctMulti.list('topAdSetsTgtAcctFilter') : ['ALL'];
  const inAcct = a => !window.AcctMulti || AcctMulti.has('topAdSetsTgtAcctFilter', a);
  const inState = stName => !window.StateMulti || StateMulti.has('topAdSetsTgtStateFilter', stName || 'Unmapped');
  const targetCampaigns = ctx.campaigns.filter(c => ctx.selectedCampIds.has(c.campaignId) && inAcct(c.account) && inState(c.state) && topAdSetCampNeedMeta(c, ctx.sourceAdSets, maxAdsetsPerCamp).actionable);
  if (!targetCampaigns.length) return showErrorBanner('Select at least one target campaign in the chosen Account/State that is not Full and needs new Root/Lang ad sets.');

  closeModal('modalTopAdSetsDeploy');
  try {
    const res = await api('/api/top-ads/launch-adsets', {
      method: 'POST',
      body: JSON.stringify({
        sourceAdSets: ctx.sourceAdSets.map(s => {
          const eff = topAdSetsEffective(s);
          const { winners, fillers } = topAdSetOrderedAds(s);
          // with an ads count: winners first, then sale-ranked fillers (kept in this order on the server)
          return { ...s, ads: eff.adsCount ? [...winners, ...fillers] : s.ads, adsCount: eff.adsCount, budgetRs: eff.budgetRs, bidRs: eff.bidRs, roas: eff.roas };
        }),
        targetCampaigns,
        allowedAccounts,
        maxAdsetsPerCamp,
        ignoreLangLock,
        budgetRs: (Number.isFinite(bgt) && bgt > 0) ? bgt : null,
        bidRs: (Number.isFinite(bid) && bid > 0) ? bid : null,
        roas: (Number.isFinite(roasVal) && roasVal > 0) ? roasVal : null
      })
    });
    STATE.activeTopAdsJobId = res.jobId || null;
    showLiveBanner(15, `Pushing ${ctx.sourceAdSets.length} Top Ad Set(s) into ${targetCampaigns.length} campaign(s) (Max ${maxAdsetsPerCamp})...`);
    renderApplyBannerProgress('topAdsStatusBanner', `Pushing Top Ad Sets into ${targetCampaigns.length} campaign(s) (strictly capped at ${maxAdsetsPerCamp} active ad sets per campaign)...`);
  } catch (e) { showErrorBanner(e.message); }
}

// ══════════════════════════════════════════════════════════════════════════════
// MODE 6: CLEANUP & TOOLS (GEO EXPANSION OFF + DELETE OLDEST PAUSED ADS)
// ══════════════════════════════════════════════════════════════════════════════
async function scanGeoExpansionAdsets() {
  const acctList = AcctMulti.list('geoCleanupAccountFilter');
  const acct = acctList.includes('ALL') ? 'ALL' : acctList.join(' + ');
  const includePaused = !!document.getElementById('geoCleanupIncludePaused')?.checked;
  await withBusyAction('geo_scan', 'Scanning Location Expansion...', `Checking "Reach more people likely to respond" across ${acct}...`, 'btnScanGeoExp', async () => {
    try {
      const res = await api('/api/tools/geo-expansion/scan', {
        method: 'POST',
        body: JSON.stringify({ accounts: acctList, includePaused })
      });
      STATE.geoCleanupRows = (res.rows || []).map(r => ({ ...r, selected: r.geoState === 'ON', resultMsg: '' }));
      populateCampFilterFromRows('geoCleanupCampFilter', STATE.geoCleanupRows, { idKey: 'campaignId', nameKey: 'campaignName' });
      renderGeoCleanupTable();
      if ((res.rateLimitedAccounts || []).length) showRateLimitPopup(res.rateLimitedAccounts, 'geo_cleanup');
      const sum = res.summary || {};
      showToast(`Scanned ${sum.total || 0} ad sets — ${sum.onCount || 0} ON, ${sum.defaultCount || 0} Default, ${sum.offCount || 0} OFF.`, 'success');
    } catch (e) { showErrorBanner(e.message); }
  });
}

function getFilteredGeoCleanupRows() {
  const stFilter = document.getElementById('geoCleanupStateFilter')?.value || 'ALL';
  const q = document.getElementById('geoCleanupSearch')?.value || '';
  return (STATE.geoCleanupRows || []).filter(r => {
    if (stFilter === 'ON' && r.geoState !== 'ON') return false;
    if (stFilter === 'ON_OR_DEFAULT' && r.geoState === 'OFF') return false;
    if (stFilter === 'OFF' && r.geoState !== 'OFF') return false;
    if (window.CampMulti && r.campaignId && !CampMulti.has('geoCleanupCampFilter', r.campaignId)) return false;
    if (q && !matchesMultiSearch(q, [r.account, r.adsetName, r.campaignName, r.adsetId, r.locationsSummary])) return false;
    return true;
  });
}

function renderGeoCleanupTable() {
  const body = document.getElementById('geoCleanupTableBody');
  const pill = document.getElementById('geoCleanupSummaryPill');
  if (!body) return;
  const all = STATE.geoCleanupRows || [];
  if (pill) {
    const onCnt = all.filter(r => r.geoState === 'ON').length;
    const defCnt = all.filter(r => r.geoState === 'DEFAULT').length;
    const offCnt = all.filter(r => r.geoState === 'OFF').length;
    pill.textContent = all.length ? `${all.length} Ad Sets · ${onCnt} ON · ${defCnt} Default · ${offCnt} OFF` : 'Not scanned yet';
  }
  const rows = getFilteredGeoCleanupRows();
  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="7" class="p-8 text-center text-slate-400">${all.length ? 'No Ad Sets match these filters.' : 'Select Account(s) above and click <strong>Scan Ad Sets</strong>.'}</td></tr>`;
    return;
  }
  body.innerHTML = rows.map(r => {
    const badgeCls = r.geoState === 'ON'
      ? 'bg-rose-100 text-rose-800'
      : (r.geoState === 'DEFAULT' ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800');
    const badgeTxt = r.geoState === 'ON' ? 'ON (geo: 1)' : (r.geoState === 'DEFAULT' ? 'Default / Unset' : 'OFF (geo: 0)');
    return `
    <tr class="hover:bg-slate-50/70">
      <td class="p-3"><input type="checkbox" ${r.selected ? 'checked' : ''} onchange="toggleGeoExpansionRow('${esc(r.uid)}', this.checked)" /></td>
      <td class="p-3 font-bold text-slate-900">${esc(r.account)}</td>
      <td class="p-3 max-w-[280px]">
        <p class="font-semibold text-slate-900 truncate" title="${esc(r.adsetName)}">${esc(r.adsetName)}</p>
        <p class="text-[11px] text-slate-500 truncate" title="${esc(r.campaignName)}">${esc(r.campaignName)}</p>
      </td>
      <td class="p-3 text-slate-600">${esc(r.locationsSummary || '—')}</td>
      <td class="p-3"><span class="px-2 py-0.5 rounded text-[10px] font-bold ${r.effectiveStatus === 'ACTIVE' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600'}">${esc(r.effectiveStatus)}</span></td>
      <td class="p-3"><span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${badgeCls}">${esc(badgeTxt)}</span></td>
      <td class="p-3 text-[11px] font-semibold">${esc(r.resultMsg || '')}</td>
    </tr>`;
  }).join('');
}

function toggleGeoExpansionRow(uid, checked) {
  const r = (STATE.geoCleanupRows || []).find(x => x.uid === uid);
  if (r) r.selected = !!checked;
}

function toggleGeoExpansionAllVisible(checked) {
  const vis = new Set(getFilteredGeoCleanupRows().map(r => r.uid));
  (STATE.geoCleanupRows || []).forEach(r => { if (vis.has(r.uid)) r.selected = !!checked; });
  renderGeoCleanupTable();
}

function selectGeoExpansionRows(mode) {
  (STATE.geoCleanupRows || []).forEach(r => {
    if (mode === 'NONE') r.selected = false;
    else if (mode === 'ON') r.selected = (r.geoState === 'ON');
    else if (mode === 'ON_OR_DEFAULT') r.selected = (r.geoState !== 'OFF');
  });
  renderGeoCleanupTable();
}

async function disableSelectedGeoExpansion() {
  const items = (STATE.geoCleanupRows || []).filter(r => r.selected);
  if (!items.length) return showErrorBanner('Select at least one Ad Set to turn OFF Location Expansion.');
  await withBusyAction('geo_disable', `Turning OFF on ${items.length} Ad Set(s)...`, 'Patching targeting_automation.individual_setting.geo = 0.', 'btnDisableGeoExp', async () => {
    try {
      const res = await api('/api/tools/geo-expansion/disable', {
        method: 'POST',
        body: JSON.stringify({ items: items.map(x => ({ uid: x.uid, account: x.account, adsetId: x.adsetId, adsetName: x.adsetName })) })
      });
      const resMap = new Map((res.results || []).map(x => [x.uid, x]));
      let okCnt = 0;
      (STATE.geoCleanupRows || []).forEach(r => {
        const hit = resMap.get(r.uid);
        if (hit) {
          if (hit.ok) {
            r.geoState = 'OFF';
            r.selected = false;
            r.resultMsg = '✅ Turned OFF';
            okCnt++;
          } else {
            r.resultMsg = `❌ ${hit.message}`;
          }
        }
      });
      renderGeoCleanupTable();
      showToast(`Turned OFF Location Expansion on ${okCnt}/${items.length} Ad Set(s).`, okCnt ? 'success' : 'error');
    } catch (e) { showErrorBanner(e.message); }
  });
}

function setCleanupQuotaCount(val) {
  const el = document.getElementById('cleanupQuotaCount');
  if (el) el.value = String(Math.max(1, Math.min(5000, parseInt(val, 10) || 100)));
}

async function runCleanupQuotaTool(kind = 'ads') {
  const acctList = window.AcctMulti ? AcctMulti.list('cleanupQuotaAccount') : [document.getElementById('cleanupQuotaAccount')?.value || 'ALL'];
  const acctLbl = acctList.includes('ALL') ? 'ALL Accounts' : acctList.join(' + ');
  const rawCount = parseInt(document.getElementById('cleanupQuotaCount')?.value || '0', 10);
  const isAdsets = kind === 'adsets';
  const label = isAdsets ? 'ad sets' : 'ads';
  const btnId = isAdsets ? 'btnCleanupFreeAdsetQuota' : 'btnCleanupFreeQuota';
  if (!acctList.length) return;
  if (!Number.isFinite(rawCount) || rawCount < 1) return showErrorBanner(`Enter a valid number of ${label} to delete (1 - 5000).`);
  const count = Math.min(5000, rawCount);
  const outEl = document.getElementById('cleanupQuotaResult');
  await withBusyAction('cleanup_quota', `Freeing ${isAdsets ? 'Ad Set ' : ''}Quota on ${acctLbl}...`, `Deleting up to ${count} oldest paused ${label} per account from PAUSED campaigns (keeping campaigns intact).`, btnId, async () => {
    try {
      const res = await api('/api/tools/free-quota', { method: 'POST', body: JSON.stringify({ accounts: acctList, kind, count }) });
      if (outEl) {
        outEl.className = 'rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-800 p-3 text-xs font-semibold';
        const breakdown = Array.isArray(res.perAccount) && res.perAccount.length > 1
          ? ` (${res.perAccount.map(p => `${p.account}: ${p.deletedCount}`).join(', ')})`
          : '';
        outEl.textContent = `✅ Deleted ${res.deletedCount} oldest paused ${label} across ${acctLbl}${breakdown} (all active ${label} and campaigns untouched).`;
        outEl.classList.remove('hidden');
      }
      showToast(`Deleted ${res.deletedCount} oldest paused ${label} across ${acctLbl}.`, 'success');
      appendLog(`Deleted ${res.deletedCount} oldest paused ${label} across ${acctLbl}.`, 'success');
    } catch (e) {
      if (outEl) {
        outEl.className = 'rounded-xl border border-rose-200 bg-rose-50 text-rose-800 p-3 text-xs font-semibold';
        outEl.textContent = `❌ ${e.message}`;
        outEl.classList.remove('hidden');
      }
      showErrorBanner(e.message);
    }
  });
}

// ── CLEANUP SECTION 3: SIMILAR AD SETS IN SAME CAMPAIGN (3D + TOP AD SET LOGIC) ──
async function scanSimilarAdSetsCleanup(dryRun = false) {
  const acctList = AcctMulti.list('dupAdsetAccountFilter');
  const acct = acctList.includes('ALL') ? 'ALL' : acctList.join(' + ');
  const days = Math.max(1, Math.min(30, parseInt(document.getElementById('dupAdsetDays')?.value || '3', 10) || 3));
  const refCpt = Math.max(50, parseFloat(document.getElementById('dupAdsetRefCpt')?.value || '250') || 250);
  const includePaused = !!document.getElementById('dupAdsetIncludePaused')?.checked;
  const dryEl = document.getElementById('dupAdsetDryBanner');
  if (dryEl) dryEl.classList.add('hidden');

  await withBusyAction('dup_adsets_scan', dryRun ? 'Dry Run: Scanning Similar Ad Sets...' : 'Scanning Similar Ad Sets...', `Checking matching Root + Language ad sets across ${acct} (last ${days}d)...`, dryRun ? 'btnDryDupAdsets' : 'btnScanDupAdsets', async () => {
    try {
      const res = await api('/api/tools/similar-adsets/scan', {
        method: 'POST',
        body: JSON.stringify({ accounts: acctList, days, refCpt, includePaused, dryRun })
      });
      STATE.dupAdsetCleanupRows = (res.rows || []).map(r => ({ ...r, resultMsg: '' }));
      STATE.dupAdsetCleanupSummary = res.summary || null;
      populateCampFilterFromRows('dupAdsetCampFilter', STATE.dupAdsetCleanupRows, { idKey: 'campaignId', nameKey: 'campaignName' });
      renderDupAdsetCleanupTable();
      if ((res.rateLimitedAccounts || []).length) showRateLimitPopup(res.rateLimitedAccounts, 'dup_adset_cleanup');
      const s = res.summary || {};
      if (dryRun && dryEl) {
        dryEl.innerHTML = `🧪 <strong>Dry Run Preview (saved to Tools Log — nothing changed on Meta):</strong> Found <strong>${s.groupsCount || 0}</strong> duplicate Root/Lang group(s) across ${acct} (${days}d window, Ref CPT ₹${refCpt}) → would keep <strong>${s.keepCount || 0}</strong> #1 winner(s) and pause <strong>${s.pauseCount || 0}</strong> weaker duplicate(s).`;
        dryEl.classList.remove('hidden');
      }
      showToast(`Found ${s.groupsCount || 0} duplicate Root/Lang group(s) (${s.pauseCount || 0} weaker ad set(s) suggested to pause).`, 'success');
    } catch (e) { showErrorBanner(e.message); }
  });
}

function getFilteredDupAdsetRows() {
  const roleFilter = document.getElementById('dupAdsetRoleFilter')?.value || 'ALL';
  const q = document.getElementById('dupAdsetSearch')?.value || '';
  return (STATE.dupAdsetCleanupRows || []).filter(r => {
    if (roleFilter !== 'ALL' && r.role !== roleFilter) return false;
    if (window.CampMulti && r.campaignId && !CampMulti.has('dupAdsetCampFilter', r.campaignId)) return false;
    if (q && !matchesMultiSearch(q, [r.account, r.state, r.campaignName, r.offer, r.lang, r.adsetName, r.adsetId])) return false;
    return true;
  });
}

function renderDupAdsetCleanupTable() {
  const body = document.getElementById('dupAdsetTableBody');
  const pill = document.getElementById('dupAdsetSummaryPill');
  if (!body) return;
  const all = STATE.dupAdsetCleanupRows || [];
  const sum = STATE.dupAdsetCleanupSummary;
  if (pill) {
    if (sum) {
      const pauseCnt = all.filter(r => r.role === 'PAUSE').length;
      const selCnt = all.filter(r => r.selected).length;
      pill.textContent = `${sum.groupsCount || 0} Group(s) · ${sum.keepCount || 0} Keep · ${pauseCnt} Suggested Pause (${selCnt} ticked)`;
    } else {
      pill.textContent = 'Not scanned yet';
    }
  }
  const rows = getFilteredDupAdsetRows();
  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="7" class="p-8 text-center text-slate-400">${sum ? 'No similar Root+Language duplicate ad sets match these filters.' : 'Select Account(s) above and click <strong>Scan Similar Ad Sets</strong> (or <strong>Dry Run</strong>).'}</td></tr>`;
    return;
  }
  body.innerHTML = rows.map(r => {
    const isKeep = r.role === 'KEEP';
    const isPausedDone = r.role === 'PAUSED_DONE';
    const badgeCls = isKeep ? 'bg-emerald-100 text-emerald-800' : (isPausedDone ? 'bg-slate-200 text-slate-700' : 'bg-rose-100 text-rose-800');
    const badgeTxt = isKeep ? `#${r.rank} KEEP (Winner)` : (isPausedDone ? 'PAUSED' : `#${r.rank} PAUSE`);
    const rowBg = isKeep ? 'bg-emerald-50/30' : 'hover:bg-slate-50/70';
    return `
    <tr class="${rowBg}">
      <td class="p-3"><input type="checkbox" ${r.selected ? 'checked' : ''} ${isPausedDone ? 'disabled' : ''} onchange="toggleDupAdsetRow('${esc(r.uid)}', this.checked)" /></td>
      <td class="p-3">
        <div class="font-bold text-slate-900">${esc(r.account)}</div>
        <div class="text-[11px] text-indigo-700 font-semibold">${esc(r.state || 'Unmapped')}</div>
      </td>
      <td class="p-3 max-w-[260px]">
        <p class="font-semibold text-slate-900 truncate" title="${esc(r.campaignName)}">${esc(r.campaignName)}</p>
        <p class="text-[11px] text-violet-700 font-bold">${esc(r.product)} · ${esc(r.offer)} · ${esc(r.lang)} <span class="text-slate-400 font-normal">(${r.groupSize} sets)</span></p>
      </td>
      <td class="p-3 max-w-[240px]">
        <p class="font-semibold text-slate-900 truncate" title="${esc(r.adsetName)}">${esc(r.adsetName)}</p>
        <p class="text-[10px] font-mono text-slate-400">${esc(r.adsetId)} · ₹${r.budgetRs || 0}/d · ${r.ageDays}d old</p>
      </td>
      <td class="p-3 whitespace-nowrap">
        <div class="font-bold ${r.sales > 0 ? 'text-emerald-700' : 'text-slate-700'}">${r.sales} sale(s) · ${r.sales > 0 ? `₹${r.cpt} CPT` : '₹0 CPT'}</div>
        <div class="text-[11px] text-slate-500">₹${Math.round(r.spend)} spend · ${r.clicks} clicks</div>
      </td>
      <td class="p-3 max-w-[240px]">
        <span class="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold ${badgeCls}">${esc(badgeTxt)}</span>
        <p class="text-[11px] text-slate-600 mt-0.5">${esc(r.reason || '')}</p>
      </td>
      <td class="p-3 text-[11px] font-semibold">${esc(r.resultMsg || '')}</td>
    </tr>`;
  }).join('');
}

function toggleDupAdsetRow(uid, checked) {
  const r = (STATE.dupAdsetCleanupRows || []).find(x => x.uid === uid);
  if (r) r.selected = !!checked;
  renderDupAdsetCleanupTable();
}

function toggleDupAdsetAllVisible(checked) {
  const vis = new Set(getFilteredDupAdsetRows().filter(r => r.role !== 'PAUSED_DONE').map(r => r.uid));
  (STATE.dupAdsetCleanupRows || []).forEach(r => { if (vis.has(r.uid)) r.selected = !!checked; });
  renderDupAdsetCleanupTable();
}

function selectDupAdsetRows(mode) {
  (STATE.dupAdsetCleanupRows || []).forEach(r => {
    if (r.role === 'PAUSED_DONE') r.selected = false;
    else if (mode === 'NONE') r.selected = false;
    else if (mode === 'PAUSE') r.selected = (r.role === 'PAUSE');
  });
  renderDupAdsetCleanupTable();
}

async function pauseSelectedSimilarAdsets() {
  const items = (STATE.dupAdsetCleanupRows || []).filter(r => r.selected);
  if (!items.length) return showErrorBanner('Select at least one duplicate ad set to pause.');
  await withBusyAction('dup_adsets_pause', `Pausing ${items.length} Duplicate Ad Set(s)...`, 'Setting weaker Root/Lang duplicates to PAUSED.', 'btnPauseDupAdsets', async () => {
    try {
      const res = await api('/api/tools/similar-adsets/pause', {
        method: 'POST',
        body: JSON.stringify({ items: items.map(x => ({ uid: x.uid, account: x.account, state: x.state, campaignName: x.campaignName, adsetId: x.adsetId, adsetName: x.adsetName, reason: x.reason })) })
      });
      const resMap = new Map((res.results || []).map(x => [x.uid, x]));
      let okCnt = 0;
      (STATE.dupAdsetCleanupRows || []).forEach(r => {
        const hit = resMap.get(r.uid);
        if (hit) {
          if (hit.ok) {
            r.role = 'PAUSED_DONE';
            r.selected = false;
            r.resultMsg = '✅ PAUSED';
            okCnt++;
          } else {
            r.resultMsg = `❌ ${hit.message}`;
          }
        }
      });
      renderDupAdsetCleanupTable();
      showToast(`Paused ${okCnt}/${items.length} weaker duplicate ad set(s).`, okCnt ? 'success' : 'error');
    } catch (e) { showErrorBanner(e.message); }
  });
}

// ── CLEANUP SECTION 4: ADS TRIMMER (MAX ADS / AD SET + NON-SPENDING + WEAK 7D) ──
async function scanAdsTrimmerCleanup(dryRun = false) {
  const acctList = AcctMulti.list('trimAdsAccountFilter');
  const acct = acctList.includes('ALL') ? 'ALL' : acctList.join(' + ');
  const maxAds = Math.max(1, Math.min(50, parseInt(document.getElementById('trimAdsMaxPerSet')?.value || '6', 10) || 6));
  const noSpendDays = Math.max(1, Math.min(14, parseInt(document.getElementById('trimAdsNoSpendDays')?.value || '2', 10) || 2));
  const rawNsRs = parseFloat(document.getElementById('trimAdsNoSpendMaxRs')?.value);
  const noSpendMaxRs = (Number.isFinite(rawNsRs) && rawNsRs >= 0) ? rawNsRs : 5;
  const perfDays = Math.max(2, Math.min(30, parseInt(document.getElementById('trimAdsPerfDays')?.value || '7', 10) || 7));
  const rawMinAge = parseFloat(document.getElementById('trimAdsMinAgeDays')?.value);
  const minAgeDays = (Number.isFinite(rawMinAge) && rawMinAge >= 0) ? rawMinAge : 2;
  const refCpt = Math.max(50, parseFloat(document.getElementById('trimAdsRefCpt')?.value || '250') || 250);
  const dryEl = document.getElementById('trimAdsDryBanner');
  if (dryEl) dryEl.classList.add('hidden');

  await withBusyAction('trim_ads_scan', dryRun ? 'Dry Run: Scanning Over-Cap Ad Sets...' : 'Scanning Over-Cap Ad Sets...', `Checking active ad sets > ${maxAds} ads across ${acct}...`, dryRun ? 'btnDryTrimAds' : 'btnScanTrimAds', async () => {
    try {
      const res = await api('/api/tools/ads-trimmer/scan', {
        method: 'POST',
        body: JSON.stringify({ accounts: acctList, maxAds, noSpendDays, noSpendMaxRs, perfDays, minAgeDays, refCpt, dryRun })
      });
      STATE.trimAdsCleanupRows = (res.rows || []).map(r => ({ ...r, resultMsg: '' }));
      STATE.trimAdsCleanupSummary = res.summary || null;
      populateCampFilterFromRows('trimAdsCampFilter', STATE.trimAdsCleanupRows, { idKey: 'campaignId', nameKey: 'campaignName' });
      renderTrimAdsCleanupTable();
      if ((res.rateLimitedAccounts || []).length) showRateLimitPopup(res.rateLimitedAccounts, 'trim_ads_cleanup');
      const s = res.summary || {};
      if (dryRun && dryEl) {
        dryEl.innerHTML = `🧪 <strong>Dry Run Preview (saved to Tools Log — nothing changed on Meta):</strong> Scanned <strong>${s.totalAdsetsScanned || 0}</strong> active ad sets → <strong>${s.overCapAdsets || 0}</strong> over Max ${s.maxAds} ads → would pause <strong>${s.pauseCount || 0}</strong> ad(s), keep <strong>${s.keepCount || 0}</strong>, protect <strong>${s.protectedCount || 0}</strong> (&lt; ${s.minAgeDays}d old).`;
        dryEl.classList.remove('hidden');
      }
      showToast(`Found ${s.overCapAdsets || 0} ad set(s) above ${maxAds} ads (${s.pauseCount || 0} ad(s) suggested to pause).`, 'success');
    } catch (e) { showErrorBanner(e.message); }
  });
}

function getFilteredTrimAdsRows() {
  const roleFilter = document.getElementById('trimAdsRoleFilter')?.value || 'ALL';
  const q = document.getElementById('trimAdsSearch')?.value || '';
  return (STATE.trimAdsCleanupRows || []).filter(r => {
    if (roleFilter !== 'ALL' && r.role !== roleFilter) return false;
    if (window.CampMulti && r.campaignId && !CampMulti.has('trimAdsCampFilter', r.campaignId)) return false;
    if (q && !matchesMultiSearch(q, [r.account, r.state, r.campaignName, r.adsetName, r.adName, r.adId, r.adsetId])) return false;
    return true;
  });
}

function renderTrimAdsCleanupTable() {
  const body = document.getElementById('trimAdsTableBody');
  const pill = document.getElementById('trimAdsSummaryPill');
  if (!body) return;
  const all = STATE.trimAdsCleanupRows || [];
  const sum = STATE.trimAdsCleanupSummary;
  if (pill) {
    if (sum) {
      const selCnt = all.filter(r => r.selected).length;
      pill.textContent = `${sum.overCapAdsets || 0}/${sum.totalAdsetsScanned || 0} Over Cap (>${sum.maxAds}) · ${sum.pauseCount || 0} Pause · ${sum.keepCount || 0} Keep · ${sum.protectedCount || 0} Protected (${selCnt} ticked)`;
    } else {
      pill.textContent = 'Not scanned yet';
    }
  }
  const rows = getFilteredTrimAdsRows();
  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="8" class="p-8 text-center text-slate-400">${sum ? 'No ads in over-cap ad sets match these filters.' : 'Set your limits above and click <strong>Scan Over-Cap Ads</strong> (or <strong>Dry Run</strong>).'}</td></tr>`;
    return;
  }
  const nsDays = (sum && sum.noSpendDays) || 2;
  const pDays = (sum && sum.perfDays) || 7;
  body.innerHTML = rows.map(r => {
    const badgeCls = r.role === 'PAUSE'
      ? 'bg-rose-100 text-rose-800'
      : (r.role === 'PROTECTED'
        ? 'bg-amber-100 text-amber-800'
        : (r.role === 'PAUSED_DONE' ? 'bg-slate-200 text-slate-700' : 'bg-emerald-100 text-emerald-800'));
    const badgeTxt = r.role === 'PAUSE' ? 'PAUSE' : (r.role === 'PROTECTED' ? 'PROTECTED' : (r.role === 'PAUSED_DONE' ? 'PAUSED' : 'KEEP'));
    const disabled = r.role === 'PAUSED_DONE';
    return `
    <tr class="${r.role === 'PAUSE' ? 'bg-rose-50/25 hover:bg-rose-50/40' : 'hover:bg-slate-50/70'}">
      <td class="p-3"><input type="checkbox" ${r.selected ? 'checked' : ''} ${disabled ? 'disabled' : ''} onchange="toggleTrimAdsRow('${esc(r.uid)}', this.checked)" /></td>
      <td class="p-3">
        <div class="font-bold text-slate-900">${esc(r.account)}</div>
        <div class="text-[11px] text-indigo-700 font-semibold">${esc(r.state || 'Unmapped')}</div>
      </td>
      <td class="p-3 max-w-[240px]">
        <p class="font-semibold text-slate-900 truncate" title="${esc(r.adsetName)}">${esc(r.adsetName)}</p>
        <p class="text-[11px] text-slate-500 truncate" title="${esc(r.campaignName)}">${esc(r.campaignName)}</p>
        <span class="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800 text-[10px] font-bold">${r.activeInSet} active → Max ${r.maxAds}</span>
      </td>
      <td class="p-3 max-w-[220px]">
        <p class="font-semibold text-slate-900 truncate" title="${esc(r.adName)}">${esc(r.adName)}</p>
        <p class="text-[10px] font-mono text-slate-400">${esc(r.adId)} · <strong class="text-slate-600">${r.ageDays}d old</strong></p>
      </td>
      <td class="p-3 whitespace-nowrap text-slate-700">
        <div class="font-semibold">₹${r.noSpendSpend}</div>
        <div class="text-[10px] text-slate-400">last ${nsDays}d</div>
      </td>
      <td class="p-3 whitespace-nowrap">
        <div class="font-bold ${r.perfSales > 0 ? 'text-emerald-700' : 'text-slate-700'}">${r.perfSales}s · ${r.perfSales > 0 ? `₹${r.perfCpt}` : '₹0 CPT'}</div>
        <div class="text-[11px] text-slate-500">₹${r.perfSpend} / ${pDays}d</div>
      </td>
      <td class="p-3 max-w-[240px]">
        <span class="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold ${badgeCls}">${esc(badgeTxt)}</span>
        <p class="text-[11px] text-slate-600 mt-0.5">${esc(r.reason || '')}</p>
      </td>
      <td class="p-3 text-[11px] font-semibold">${esc(r.resultMsg || '')}</td>
    </tr>`;
  }).join('');
}

function toggleTrimAdsRow(uid, checked) {
  const r = (STATE.trimAdsCleanupRows || []).find(x => x.uid === uid);
  if (r) r.selected = !!checked;
  renderTrimAdsCleanupTable();
}

function toggleTrimAdsAllVisible(checked) {
  const vis = new Set(getFilteredTrimAdsRows().filter(r => r.role !== 'PAUSED_DONE').map(r => r.uid));
  (STATE.trimAdsCleanupRows || []).forEach(r => { if (vis.has(r.uid)) r.selected = !!checked; });
  renderTrimAdsCleanupTable();
}

function selectTrimAdsRows(mode) {
  (STATE.trimAdsCleanupRows || []).forEach(r => {
    if (r.role === 'PAUSED_DONE') r.selected = false;
    else if (mode === 'NONE') r.selected = false;
    else if (mode === 'PAUSE') r.selected = (r.role === 'PAUSE');
  });
  renderTrimAdsCleanupTable();
}

async function pauseSelectedTrimmedAds() {
  const items = (STATE.trimAdsCleanupRows || []).filter(r => r.selected);
  if (!items.length) return showErrorBanner('Select at least one ad to pause.');
  await withBusyAction('trim_ads_pause', `Pausing ${items.length} Ad(s)...`, 'Trimming ad sets down toward Max Active Ads.', 'btnPauseTrimAds', async () => {
    try {
      const res = await api('/api/tools/ads-trimmer/pause', {
        method: 'POST',
        body: JSON.stringify({ items: items.map(x => ({ uid: x.uid, account: x.account, state: x.state, campaignName: x.campaignName, adsetId: x.adsetId, adsetName: x.adsetName, adId: x.adId, adName: x.adName, reason: x.reason })) })
      });
      const resMap = new Map((res.results || []).map(x => [x.uid, x]));
      let okCnt = 0;
      (STATE.trimAdsCleanupRows || []).forEach(r => {
        const hit = resMap.get(r.uid);
        if (hit) {
          if (hit.ok) {
            r.role = 'PAUSED_DONE';
            r.selected = false;
            r.resultMsg = '✅ PAUSED';
            okCnt++;
          } else {
            r.resultMsg = `❌ ${hit.message}`;
          }
        }
      });
      renderTrimAdsCleanupTable();
      showToast(`Paused ${okCnt}/${items.length} trimmed ad(s).`, okCnt ? 'success' : 'error');
    } catch (e) { showErrorBanner(e.message); }
  });
}

// ── CLEANUP SECTION 5: AD SETS TRIMMER (MAX AD SETS / CAMPAIGN + TODAY PERFORMANCE) ──
async function scanAdSetsTrimmerCleanup(dryRun = false) {
  const acctList = AcctMulti.list('trimAdsetsAccountFilter');
  const acct = acctList.includes('ALL') ? 'ALL' : acctList.join(' + ');
  const campList = window.CampMulti ? CampMulti.list('trimAdsetsCampFilter') : ['ALL'];
  const maxAdsets = Math.max(1, Math.min(50, parseInt(document.getElementById('trimAdsetsMaxPerCamp')?.value || '6', 10) || 6));
  const perfDays = Math.max(1, Math.min(30, parseInt(document.getElementById('trimAdsetsPerfDays')?.value || '1', 10) || 1));
  const noSpendDays = Math.max(1, Math.min(14, parseInt(document.getElementById('trimAdsetsNoSpendDays')?.value || '1', 10) || 1));
  const rawNsRs = parseFloat(document.getElementById('trimAdsetsNoSpendMaxRs')?.value);
  const noSpendMaxRs = (Number.isFinite(rawNsRs) && rawNsRs >= 0) ? rawNsRs : 5;
  const rawMinAge = parseFloat(document.getElementById('trimAdsetsMinAgeDays')?.value);
  const minAgeDays = (Number.isFinite(rawMinAge) && rawMinAge >= 0) ? rawMinAge : 0;
  const refCpt = Math.max(50, parseFloat(document.getElementById('trimAdsetsRefCpt')?.value || '250') || 250);
  const pauseMode = document.getElementById('trimAdsetsPauseMode')?.value || 'excess_worst';
  const rawNewMax = parseFloat(document.getElementById('trimAdsetsNewMaxAgeDays')?.value);
  const newMaxAgeDays = (Number.isFinite(rawNewMax) && rawNewMax >= 0.25) ? rawNewMax : 1;
  const includeUnderCap = !!document.getElementById('trimAdsetsIncludeUnderCap')?.checked;
  const dryEl = document.getElementById('trimAdsetsDryBanner');
  if (dryEl) dryEl.classList.add('hidden');

  await withBusyAction('trim_adsets_scan', dryRun ? 'Dry Run: Scanning Campaigns & Ad Sets...' : 'Scanning Campaigns & Ad Sets...', `Checking ad sets (${perfDays === 1 ? 'Today' : `${perfDays}d`} perf, mode: ${pauseMode}) across ${acct}...`, dryRun ? 'btnDryTrimAdsets' : 'btnScanTrimAdsets', async () => {
    try {
      const res = await api('/api/tools/adsets-trimmer/scan', {
        method: 'POST',
        body: JSON.stringify({ accounts: acctList, campaigns: ['ALL'], maxAdsets, perfDays, noSpendDays, noSpendMaxRs, minAgeDays, refCpt, pauseMode, newMaxAgeDays, includeUnderCap, dryRun })
      });
      STATE.trimAdsetsCleanupRows = (res.rows || []).map(r => ({ ...r, resultMsg: '' }));
      STATE.trimAdsetsCleanupSummary = res.summary || null;
      STATE.trimAdsetsByAccount = res.byAccount || {};
      STATE.trimAdsetsAcctFocus = 'ALL';
      const campOptsSrc = (res.campaignsList || []).filter(c => c.overCap || includeUnderCap || (STATE.trimAdsetsCleanupRows || []).some(r => r.campaignId === c.campaignId));
      populateCampFilterFromRows('trimAdsetsCampFilter', campOptsSrc.length ? campOptsSrc : (res.campaignsList || []), { idKey: 'campaignId', nameKey: 'campaignName' });
      if (!campList.includes('ALL') && window.CampMulti) CampMulti.set('trimAdsetsCampFilter', campList, true);
      renderTrimAdsetsAccountStrip();
      renderTrimAdsetsCleanupTable();
      if ((res.rateLimitedAccounts || []).length) showRateLimitPopup(res.rateLimitedAccounts, 'trim_adsets_cleanup');
      const s = res.summary || {};
      if (dryRun && dryEl) {
        dryEl.innerHTML = `🧪 <strong>Dry Run Preview (saved to Tools Log — nothing changed on Meta):</strong> Scanned <strong>${s.totalCampaignsScanned || 0}</strong> active campaigns (${s.overCapCampaigns || 0} over Max ${s.maxAdsets}) → would pause <strong>${s.pauseCount || 0}</strong> ad set(s), keep <strong>${s.keepCount || 0}</strong> (New: ${s.newCount || 0}, Non-Perf: ${s.nonPerfCount || 0}).`;
        dryEl.classList.remove('hidden');
      }
      showToast(`Scanned ${s.totalCampaignsScanned || 0} campaign(s) (${s.pauseCount || 0} ad set(s) suggested to pause · ${s.newCount || 0} New · ${s.nonPerfCount || 0} Non-Perf).`, 'success');
    } catch (e) { showErrorBanner(e.message); }
  });
}

function setTrimAdsetsAccountFocus(acctName) {
  STATE.trimAdsetsAcctFocus = acctName || 'ALL';
  renderTrimAdsetsAccountStrip();
  renderTrimAdsetsCleanupTable();
}

function renderTrimAdsetsAccountStrip() {
  const strip = document.getElementById('trimAdsetsByAccountStrip');
  if (!strip) return;
  const byAcct = STATE.trimAdsetsByAccount || {};
  const entries = Object.entries(byAcct);
  if (!entries.length) {
    strip.classList.add('hidden');
    strip.innerHTML = '';
    return;
  }
  const focus = STATE.trimAdsetsAcctFocus || 'ALL';
  strip.classList.remove('hidden');
  strip.innerHTML = `<button type="button" onclick="setTrimAdsetsAccountFocus('ALL')" class="px-2.5 py-1 rounded-lg border font-bold ${focus === 'ALL' ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'}">All (${entries.length})</button>`
    + entries.map(([name, st]) => {
      const active = focus === name;
      const cls = active
        ? 'bg-[#1877F2] text-white border-[#1877F2]'
        : (st.overCapCampaigns > 0 ? 'bg-rose-50 text-rose-800 border-rose-200 hover:bg-rose-100' : 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100');
      return `<button type="button" onclick="setTrimAdsetsAccountFocus('${esc(name)}')" class="px-2.5 py-1 rounded-lg border font-semibold ${cls}">${esc(name)}: ${st.overCapCampaigns || 0} over (${st.pauseCount || 0}P / ${st.keepCount || 0}K)</button>`;
    }).join('');
}

function getFilteredTrimAdsetsRows() {
  const roleFilter = document.getElementById('trimAdsetsRoleFilter')?.value || 'ALL';
  const focusAcct = STATE.trimAdsetsAcctFocus || 'ALL';
  const q = document.getElementById('trimAdsetsSearch')?.value || '';
  return (STATE.trimAdsetsCleanupRows || []).filter(r => {
    if (focusAcct !== 'ALL' && r.account !== focusAcct) return false;
    if (roleFilter === 'NEW') { if (!r.isNew) return false; }
    else if (roleFilter === 'NON_PERF') { if (!r.isNonPerforming) return false; }
    else if (roleFilter === 'NEW_NON_PERF') { if (!r.isNew || !r.isNonPerforming) return false; }
    else if (roleFilter !== 'ALL' && r.role !== roleFilter) return false;
    if (window.CampMulti && r.campaignId && !CampMulti.has('trimAdsetsCampFilter', r.campaignId)) return false;
    if (q && !matchesMultiSearch(q, [r.account, r.state, r.campaignName, r.adsetName, r.adsetId, r.campaignId])) return false;
    return true;
  });
}

function renderTrimAdsetsCleanupTable() {
  const body = document.getElementById('trimAdsetsTableBody');
  const pill = document.getElementById('trimAdsetsSummaryPill');
  if (!body) return;
  const all = STATE.trimAdsetsCleanupRows || [];
  const sum = STATE.trimAdsetsCleanupSummary;
  if (pill) {
    if (sum) {
      const selCnt = all.filter(r => r.selected).length;
      pill.textContent = `${sum.overCapCampaigns || 0}/${sum.totalCampaignsScanned || 0} Over Cap (>${sum.maxAdsets}) · ${sum.pauseCount || 0} Pause · ${sum.keepCount || 0} Keep (${selCnt} ticked)`;
    } else {
      pill.textContent = 'Not scanned yet';
    }
  }
  const rows = getFilteredTrimAdsetsRows();
  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="8" class="p-8 text-center text-slate-400">${sum ? 'No ad sets in over-cap campaigns match these filters.' : 'Set your <strong>Max Ad Sets</strong> &amp; performance window above and click <strong>Scan Over-Cap Ad Sets</strong> (or <strong>Dry Run</strong>).'}</td></tr>`;
    return;
  }
  const nsDays = (sum && sum.noSpendDays) || 1;
  const pDays = (sum && sum.perfDays) || 1;
  const pTxt = pDays === 1 ? 'Today' : `${pDays}d`;
  body.innerHTML = rows.map(r => {
    const badgeCls = r.role === 'PAUSE'
      ? 'bg-rose-100 text-rose-800'
      : (r.role === 'PROTECTED'
        ? 'bg-amber-100 text-amber-800'
        : (r.role === 'PAUSED_DONE' ? 'bg-slate-200 text-slate-700' : 'bg-emerald-100 text-emerald-800'));
    const badgeTxt = r.role === 'PAUSE' ? 'PAUSE' : (r.role === 'PROTECTED' ? 'PROTECTED' : (r.role === 'PAUSED_DONE' ? 'PAUSED' : 'KEEP'));
    const disabled = r.role === 'PAUSED_DONE';
    return `
    <tr class="${r.role === 'PAUSE' ? 'bg-rose-50/25 hover:bg-rose-50/40' : 'hover:bg-slate-50/70'}">
      <td class="p-3"><input type="checkbox" ${r.selected ? 'checked' : ''} ${disabled ? 'disabled' : ''} onchange="toggleTrimAdsetsRow('${esc(r.uid)}', this.checked)" /></td>
      <td class="p-3">
        <div class="font-bold text-slate-900">${esc(r.account)}</div>
        <div class="text-[11px] text-indigo-700 font-semibold">${esc(r.state || 'Unmapped')}</div>
      </td>
      <td class="p-3 max-w-[240px]">
        <p class="font-semibold text-slate-900 truncate" title="${esc(r.campaignName)}">${esc(r.campaignName)}</p>
        <span class="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800 text-[10px] font-bold">${r.activeInCamp} active → Max ${r.maxAdsets}</span>
      </td>
      <td class="p-3 max-w-[240px]">
        <div class="flex items-center gap-1.5">
          <p class="font-semibold text-slate-900 truncate" title="${esc(r.adsetName)}">${esc(r.adsetName)}</p>
          ${r.isNew ? '<span class="px-1.5 py-0.2 rounded bg-emerald-100 text-emerald-800 text-[9px] font-bold shrink-0">NEW</span>' : ''}
        </div>
        <p class="text-[10px] font-mono text-slate-400">${esc(r.adsetId)} · ₹${r.dailyBudgetRs || 0}/day · <strong class="text-slate-600">${r.ageDays}d old</strong></p>
      </td>
      <td class="p-3 whitespace-nowrap text-slate-700">
        <div class="font-semibold">₹${r.noSpendSpend}</div>
        <div class="text-[10px] text-slate-400">${nsDays === 1 ? 'today' : `last ${nsDays}d`}</div>
      </td>
      <td class="p-3 whitespace-nowrap">
        <div class="font-bold ${r.perfSales > 0 ? 'text-emerald-700' : 'text-slate-700'}">${r.perfSales}s · ${r.perfSales > 0 ? `₹${r.perfCpt}` : '₹0 CPT'}</div>
        <div class="text-[11px] text-slate-500">₹${r.perfSpend} (${pTxt}) · ${r.clicks || 0}c</div>
      </td>
      <td class="p-3 max-w-[240px]">
        <span class="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold ${badgeCls}">${esc(badgeTxt)}</span>
        <p class="text-[11px] text-slate-600 mt-0.5">${esc(r.reason || '')}</p>
      </td>
      <td class="p-3 text-[11px] font-semibold">${esc(r.resultMsg || '')}</td>
    </tr>`;
  }).join('');
}

function toggleTrimAdsetsRow(uid, checked) {
  const r = (STATE.trimAdsetsCleanupRows || []).find(x => x.uid === uid);
  if (r) r.selected = !!checked;
  renderTrimAdsetsCleanupTable();
}

function toggleTrimAdsetsAllVisible(checked) {
  const vis = new Set(getFilteredTrimAdsetsRows().filter(r => r.role !== 'PAUSED_DONE').map(r => r.uid));
  (STATE.trimAdsetsCleanupRows || []).forEach(r => { if (vis.has(r.uid)) r.selected = !!checked; });
  renderTrimAdsetsCleanupTable();
}

function selectTrimAdsetsRows(mode) {
  const focusAcct = STATE.trimAdsetsAcctFocus || 'ALL';
  const rawNewMax = parseFloat(document.getElementById('trimAdsetsNewMaxAgeDays')?.value);
  const newMax = (Number.isFinite(rawNewMax) && rawNewMax >= 0.25) ? rawNewMax : 1;
  (STATE.trimAdsetsCleanupRows || []).forEach(r => {
    if (r.role === 'PAUSED_DONE') { r.selected = false; return; }
    if (mode === 'NONE') { r.selected = false; return; }
    if (focusAcct !== 'ALL' && r.account !== focusAcct) return;
    if (window.CampMulti && r.campaignId && !CampMulti.has('trimAdsetsCampFilter', r.campaignId)) return;
    const isNewRow = !!r.isNew || Number(r.ageDays || 0) <= newMax;
    if (mode === 'PAUSE') r.selected = (r.role === 'PAUSE');
    else if (mode === 'ALL_NEW') r.selected = isNewRow;
    else if (mode === 'NON_PERF') r.selected = !!r.isNonPerforming;
    else if (mode === 'NEW_NON_PERF') r.selected = isNewRow && !!r.isNonPerforming;
  });
  renderTrimAdsetsCleanupTable();
}

async function pauseSelectedTrimmedAdsets() {
  const items = (STATE.trimAdsetsCleanupRows || []).filter(r => r.selected);
  if (!items.length) return showErrorBanner('Select at least one ad set to pause.');
  await withBusyAction('trim_adsets_pause', `Pausing ${items.length} Ad Set(s)...`, 'Trimming campaigns down toward Max Active Ad Sets.', 'btnPauseTrimAdsets', async () => {
    try {
      const res = await api('/api/tools/adsets-trimmer/pause', {
        method: 'POST',
        body: JSON.stringify({ items: items.map(x => ({ uid: x.uid, account: x.account, state: x.state, campaignId: x.campaignId, campaignName: x.campaignName, adsetId: x.adsetId, adsetName: x.adsetName, reason: x.reason })) })
      });
      const resMap = new Map((res.results || []).map(x => [x.uid, x]));
      let okCnt = 0;
      (STATE.trimAdsetsCleanupRows || []).forEach(r => {
        const hit = resMap.get(r.uid);
        if (hit) {
          if (hit.ok) {
            r.role = 'PAUSED_DONE';
            r.selected = false;
            r.resultMsg = '✅ PAUSED';
            okCnt++;
          } else {
            r.resultMsg = `❌ ${hit.message}`;
          }
        }
      });
      renderTrimAdsetsCleanupTable();
      showToast(`Paused ${okCnt}/${items.length} trimmed ad set(s).`, okCnt ? 'success' : 'error');
    } catch (e) { showErrorBanner(e.message); }
  });
}

async function openTopAdsDeployModal(sourceAds, defaultMode = 'existing_adset', preCheckedId = '') {
  if (!sourceAds.length) return showErrorBanner('Select at least one Top Ad first.');
  const limitEl = document.getElementById('topDeployLimitMode');
  if (limitEl) limitEl.value = 'cap_total';
  const maxEl = document.getElementById('topDeployMaxAds');
  if (maxEl) maxEl.value = '6';
  const matchedAdsets = defaultMode === 'existing_adset' ? getMatchingExistingAdsetsForAds(sourceAds) : [];
  const preMatchedIds = preCheckedId ? [preCheckedId] : [];
  if (window.AcctMulti) {
    const mainAccts = AcctMulti.list('topAdsAccountFilter');
    AcctMulti.set('topDeployTgtAcctFilter', mainAccts.length ? mainAccts : ['ALL'], true);
  }
  const uniqGroups = Array.from(new Set(sourceAds.map(a => `${a.product}/${a.offer}/${a.lang}`)));
  STATE.topDeployCtx = { sourceAds, selectedTargetIds: new Set(preMatchedIds), campaigns: null, lookupById: {}, lookupPending: new Set(), lookupDoneIds: new Set() };
  document.getElementById('topDeployTitle').textContent = `Push ${sourceAds.length} Top Ad(s) into Target Ad Sets`;
  document.getElementById('topDeploySub').textContent = `${uniqGroups.length === 1 ? uniqGroups[0] : `${uniqGroups.length} Root/Lang groups`} — checks live active ads on Meta and skips any ad set already at your Target Total (Cap).`;
  document.getElementById('topDeployMode').value = defaultMode;
  const bidEl = document.getElementById('topDeployBid');
  if (bidEl) bidEl.value = '';
  const tdExEl = document.getElementById('topDeployExclude');
  if (tdExEl) tdExEl.value = '';
  document.getElementById('modalTopAdsDeployTarget').classList.remove('hidden');
  renderTopDeployTargetOptions();
  if (defaultMode === 'existing_adset') {
    const liveCheckIds = (preCheckedId ? [preCheckedId, ...matchedAdsets.map(m => m.adsetId)] : matchedAdsets.map(m => m.adsetId)).slice(0, 40);
    if (liveCheckIds.length) fetchMissingTopDeployAdsets(Array.from(new Set(liveCheckIds)), false);
  }
  if (!STATE.topDeployCtx.campaigns && defaultMode === 'new_adset') {
    const campRes = await api('/api/campaigns/existing', { method: 'POST', body: JSON.stringify({ accounts: ['ALL'], includePaused: false, includeTargeting: false }) }).catch(() => ({ campaigns: [] }));
    if (STATE.topDeployCtx) {
      STATE.topDeployCtx.campaigns = campRes.campaigns || [];
      renderTopDeployTargetOptions();
    }
  }
}

function openTopAdsDeployModalFromAdset(adsetId) {
  const data = STATE.topAdsData;
  if (!data) return;
  const allHere = getFilteredTopAds().filter(a => a.adsetId === adsetId);
  const checkedHere = allHere.filter(a => STATE.topAdsSelectedUids.has(a.uid));
  const sourceAds = checkedHere.length ? checkedHere : allHere;
  if (!sourceAds.length) return;
  openTopAdsDeployModal(sourceAds, 'existing_adset', '');
}

function openTopAdsDeployModalFromState() {
  const data = STATE.topAdsData;
  if (!data) return;
  const sourceAds = (data.ads || []).filter(a => STATE.topAdsSelectedUids.has(a.uid));
  openTopAdsDeployModal(sourceAds, 'existing_adset', '');
}

function openTopAdsDeployModalGlobal() {
  const data = STATE.topAdsData;
  if (!data) return;
  const sourceAds = (data.ads || []).filter(a => STATE.topAdsSelectedUids.has(a.uid));
  openTopAdsDeployModal(sourceAds, 'existing_adset', '');
}

function openTopAdsDeployModalForGroup(product, offer, lang) {
  const data = STATE.topAdsData;
  if (!data) return;
  const groupAds = getFilteredTopAds().filter(a => a.product === product && a.offer === offer && a.lang === lang);
  const checkedInGroup = groupAds.filter(a => STATE.topAdsSelectedUids.has(a.uid));
  openTopAdsDeployModal(checkedInGroup.length ? checkedInGroup : groupAds, 'existing_adset', '');
}

async function fetchMissingTopDeployAdsets(missingIds, syncAtCapSelection = false) {
  const ctx = STATE.topDeployCtx;
  if (!ctx || !missingIds.length) return;
  missingIds.forEach(id => ctx.lookupPending.add(id));
  const idxMap = (STATE.topAdsData && STATE.topAdsData.adsetCreativeIndex) || {};
  try {
    const res = await api('/api/top-ads/lookup-adsets', { method: 'POST', body: JSON.stringify({ ids: missingIds }) });
    for (const m of (res && res.adsets) || []) {
      if (m && m.adsetId) {
        const sid = String(m.adsetId);
        ctx.lookupById[sid] = { ...(idxMap[sid] || {}), ...m };
        if (idxMap[sid]) idxMap[sid].activeAdsCount = m.activeAdsCount;
        if (syncAtCapSelection) {
          const maxCap = Math.max(1, Math.min(50, parseInt(document.getElementById('topDeployMaxAds')?.value || '6', 10) || 6));
          const limitMode = document.getElementById('topDeployLimitMode')?.value || 'cap_total';
          if (limitMode !== 'max_push' && Number(m.activeAdsCount || 0) >= maxCap) {
            ctx.selectedTargetIds.delete(sid);
          }
        }
      }
    }
  } catch { }
  missingIds.forEach(id => {
    ctx.lookupPending.delete(id);
    ctx.lookupDoneIds.add(id);
  });
  if (STATE.topDeployCtx === ctx) renderTopDeployTargetOptions();
}

async function renderTopDeployTargetOptions() {
  const ctx = STATE.topDeployCtx;
  if (!ctx) return;
  const mode = document.getElementById('topDeployMode').value;
  const limitMode = document.getElementById('topDeployLimitMode')?.value || 'cap_total';
  const trimToCap = limitMode === 'replace_to_cap';
  const targetTotalMode = limitMode !== 'max_push';
  const q = document.getElementById('topDeploySearch').value || '';
  const exQ = String(document.getElementById('topDeployExclude')?.value || '').trim();
  const sameRLOnly = true; // root + language match is always on
  const inAcct = a => !window.AcctMulti || AcctMulti.has('topDeployTgtAcctFilter', a);
  const srcProducts = new Set(ctx.sourceAds.map(uiAdProduct));
  const maxCap = Math.max(1, Math.min(50, parseInt(document.getElementById('topDeployMaxAds')?.value || '6', 10) || 6));

  const limitWrap = document.getElementById('topDeployLimitWrap');
  if (limitWrap) limitWrap.classList.toggle('hidden', mode !== 'existing_adset');
  const newOptsEl = document.getElementById('topDeployNewOpts');
  if (newOptsEl) newOptsEl.classList.toggle('hidden', mode !== 'new_adset');
  const maxLbl = document.getElementById('topDeployMaxAdsLabel');
  if (maxLbl) {
    maxLbl.textContent = mode === 'new_adset'
      ? 'Ads to Create in New Ad Set'
      : (trimToCap ? 'Max Active Ads to Keep (Pause Extras)' : (targetTotalMode ? 'Target Active Ads (Cap)' : 'Max Ads to Push'));
  }
  const nameIn = document.getElementById('topDeployNameInput');
  if (nameIn) nameIn.classList.toggle('hidden', mode !== 'new_adset');
  const wrap = document.getElementById('topDeployTargetsList');

  if (mode === 'existing_adset') {
    const idxMap = (STATE.topAdsData && STATE.topAdsData.adsetCreativeIndex) || {};
    const combinedMap = { ...idxMap, ...ctx.lookupById };
    // Prune any selection whose account is excluded by Account or Exclude filter
    Array.from(ctx.selectedTargetIds).forEach(id => {
      const m = combinedMap[id];
      if (m && (!inAcct(m.account) || (exQ && matchesMultiSearch(exQ, [m.account, m.state, m.adsetName, m.campaignName, m.adsetId, m.offer, m.lang])))) {
        ctx.selectedTargetIds.delete(id);
      }
    });
    const keyOf = (p, o, l) => `${p}::${uiRootKey(o)}::${uiLangOrHindi(l).toLowerCase()}`;
    const wantKeys = new Set(ctx.sourceAds.map(a => keyOf(uiAdProduct(a), a.offer, a.lang)));

    // Detect pasted Ad Set IDs (8+ digits) cleanly in search box and preserve pasted sequence
    const rawTokens = String(q || '').split(/[\s,;|\n]+/).map(s => s.trim()).filter(Boolean);
    const idTokens = Array.from(new Set(rawTokens.filter(t => /^\d{8,}$/.test(t))));

    let adsets = [];
    let pendingLookupNote = '';
    if (idTokens.length > 0) {
      const missingIds = idTokens.filter(id => !combinedMap[id] && !ctx.lookupPending.has(id) && !ctx.lookupDoneIds.has(id));
      if (missingIds.length) {
        fetchMissingTopDeployAdsets(missingIds);
      }
      const waitingIds = idTokens.filter(id => ctx.lookupPending.has(id));
      if (waitingIds.length) {
        pendingLookupNote = `<div class="px-2 py-1.5 rounded bg-indigo-50 text-indigo-800 text-[11px] font-semibold">🔍 Looking up ${waitingIds.length} pasted Ad Set ID(s) on Meta...</div>`;
      }
      adsets = idTokens.map(id => combinedMap[id]).filter(Boolean).filter(m => inAcct(m.account) && (!exQ || !matchesMultiSearch(exQ, [m.account, m.state, m.adsetName, m.campaignName, m.adsetId, m.offer, m.lang])));
    } else {
      adsets = Object.values(combinedMap).filter(m => {
        if (!inAcct(m.account)) return false;
        const campProd = uiCampaignProduct(m.campaignName);
        const own = uiOwnProduct(m.adsetName);
        if (own && own !== campProd) return false; // crossed ad set (MT ad set in AT campaign or the other way)
        if (!m.offer || !wantKeys.has(keyOf(campProd, m.offer, m.lang))) return false;
        if (!isLangAllowedForStateUi(m.lang, m.state, { campaignName: m.campaignName, allStates: m.allStates, existingLangs: m.campaignExistingLangs })) return false;
        const hay = [m.account, m.state, m.adsetName, m.campaignName, m.adsetId, m.offer, m.lang];
        if (exQ && matchesMultiSearch(exQ, hay)) return false;
        if (q && !matchesMultiSearch(q, hay)) return false;
        return true;
      }).sort((a, b) => a.state.localeCompare(b.state) || a.account.localeCompare(b.account) || a.adsetName.localeCompare(b.adsetName));
    }

    const listHtml = adsets.map(m => {
      const relevantAds = ctx.sourceAds.filter(a => uiAdProduct(a) === uiCampaignProduct(m.campaignName) && (!m.offer || uiRootKey(a.offer) === uiRootKey(m.offer)) && (!m.lang || uiLangOrHindi(a.lang).toLowerCase() === uiLangOrHindi(m.lang).toLowerCase()));
      const missingCnt = relevantAds.filter(a => !isAdAlreadyInIndexMeta(a, m)).length;
      const liveActive = Number(m.activeAdsCount || 0);
      const slotsLeft = trimToCap ? maxCap : (targetTotalMode ? Math.max(0, maxCap - liveActive) : maxCap);
      const willPush = Math.min(slotsLeft, missingCnt);
      let badgeTxt = '';
      let badgeCls = 'text-slate-400';
      if (!relevantAds.length) {
        badgeTxt = `${liveActive} active · 0 matching ads (prod/root/lang)`;
        badgeCls = 'text-rose-600 font-semibold';
      } else if (trimToCap) {
        const extraPause = Math.max(0, liveActive + willPush - maxCap);
        badgeTxt = willPush > 0
          ? `${liveActive} active · +${willPush} top${extraPause ? `, -${extraPause} pause` : ''} → ${maxCap}`
          : (liveActive > maxCap ? `${liveActive} active · Trim -${liveActive - maxCap} → ${maxCap}` : `${liveActive} active · All present`);
        badgeCls = (willPush > 0 || liveActive > maxCap) ? 'text-emerald-700 font-bold' : 'text-slate-400';
      } else if (targetTotalMode && slotsLeft <= 0) {
        badgeTxt = `${liveActive} active · At cap (${maxCap})`;
      } else if (willPush > 0) {
        badgeTxt = targetTotalMode
          ? `${liveActive} active · +${willPush} best (${missingCnt} missing)`
          : `${liveActive} active · Push up to ${willPush} (max ${maxCap})`;
        badgeCls = 'text-emerald-700 font-bold';
      } else {
        badgeTxt = `${liveActive} active · All present`;
      }
      return `
      <label class="flex items-center justify-between gap-2 p-1.5 rounded hover:bg-white cursor-pointer">
        <span class="flex items-center gap-2 min-w-0">
          <input type="checkbox" ${ctx.selectedTargetIds.has(m.adsetId) ? 'checked' : ''} onchange="STATE.topDeployCtx.selectedTargetIds[this.checked ? 'add' : 'delete']('${esc(m.adsetId)}');updateTopDeploySelBadge();" class="top-deploy-vis-chk" data-tid="${esc(m.adsetId)}" />
          <strong class="shrink-0">${esc(m.account)}</strong>
          <span class="text-indigo-700 font-semibold shrink-0">${esc(m.state)}</span>
          ${m.effectiveStatus && m.effectiveStatus !== 'ACTIVE' ? `<span class="px-1 rounded bg-slate-200 text-slate-700 text-[9px] font-bold shrink-0">${esc(m.effectiveStatus)}</span>` : ''}
          <span class="truncate" title="${esc(m.campaignName)} (${esc(m.adsetId)})">${esc(m.adsetName)}</span>
          <span class="text-[10px] text-slate-400 font-mono shrink-0">${esc(m.adsetId)}</span>
        </span>
        <span class="text-[10px] shrink-0 ${badgeCls}">${esc(badgeTxt)}</span>
      </label>`;
    }).join('');
    wrap.innerHTML = pendingLookupNote + (listHtml || (!pendingLookupNote ? '<p class="p-4 text-center text-slate-400">No matching existing Ad Sets found. You can paste Ad Set ID(s) directly in the search box.</p>' : ''));
  } else {
    if (!ctx.campaigns) {
      wrap.innerHTML = '<div class="p-4 text-center text-slate-500">Loading campaigns...</div>';
      const campRes = await api('/api/campaigns/existing', { method: 'POST', body: JSON.stringify({ accounts: ['ALL'], includePaused: false, includeTargeting: false }) }).catch(() => ({ campaigns: [] }));
      ctx.campaigns = campRes.campaigns || [];
    }
    // Prune any selection whose account is excluded by Account or Exclude filter
    (ctx.campaigns || []).forEach(c => {
      if (!inAcct(c.account) || (exQ && matchesMultiSearch(exQ, [c.account, c.state, c.campaignName, c.campaignId]))) ctx.selectedTargetIds.delete(c.campaignId);
    });
    const camps = (ctx.campaigns || []).filter(c => c.sampleAdsetId && inAcct(c.account)
      && srcProducts.has(uiCampaignProduct(c.campaignName))
      && ctx.sourceAds.some(a => uiAdProduct(a) === uiCampaignProduct(c.campaignName) && isLangAllowedForStateUi(a.lang, c.state, { campaignName: c.campaignName, allStates: c.allStates, existingLangs: c.existingLangs }))
      && (!exQ || !matchesMultiSearch(exQ, [c.account, c.state, c.campaignName, c.campaignId]))
      && (!q || matchesMultiSearch(q, [c.account, c.state, c.campaignName, c.campaignId])));
    wrap.innerHTML = camps.map(c => `
      <label class="flex items-center justify-between gap-2 p-1.5 rounded hover:bg-white cursor-pointer">
        <span class="flex items-center gap-2 min-w-0"><input type="checkbox" ${ctx.selectedTargetIds.has(c.campaignId) ? 'checked' : ''} onchange="STATE.topDeployCtx.selectedTargetIds[this.checked ? 'add' : 'delete']('${esc(c.campaignId)}');updateTopDeploySelBadge();" class="top-deploy-vis-chk" data-tid="${esc(c.campaignId)}" /> <strong class="shrink-0">${esc(c.account)}</strong> <span class="text-indigo-700 font-semibold shrink-0">${esc(c.state)}</span> <span class="truncate">${esc(c.campaignName)}</span></span>
        <span class="text-[10px] text-slate-400 shrink-0">${c.isCbo ? 'CBO' : 'ABO'}</span>
      </label>`).join('') || '<p class="p-4 text-center text-slate-400">No campaigns found.</p>';
  }
  updateTopDeploySelBadge();
}

function updateTopDeploySelBadge() {
  const ctx = STATE.topDeployCtx;
  const cnt = ctx ? ctx.selectedTargetIds.size : 0;
  const el = document.getElementById('topDeploySelCount');
  if (el) el.textContent = `${cnt} target(s) selected`;
  const btn = document.getElementById('btnConfirmTopDeploy');
  if (btn) btn.textContent = cnt ? `Launch Now (${cnt} selected)` : 'Launch Now (Skip Duplicates)';
}

function clearTopDeploySelection() {
  if (!STATE.topDeployCtx) return;
  STATE.topDeployCtx.selectedTargetIds.clear();
  document.querySelectorAll('.top-deploy-vis-chk').forEach(c => { c.checked = false; });
  updateTopDeploySelBadge();
}

function toggleTopDeployAllVisible() {
  const chks = Array.from(document.querySelectorAll('.top-deploy-vis-chk'));
  const allChecked = chks.length > 0 && chks.every(c => c.checked);
  chks.forEach(c => {
    c.checked = !allChecked;
    const id = c.getAttribute('data-tid');
    if (id) STATE.topDeployCtx.selectedTargetIds[!allChecked ? 'add' : 'delete'](id);
  });
  updateTopDeploySelBadge();
}

async function confirmTopAdsDeployExecution() {
  const ctx = STATE.topDeployCtx;
  if (!ctx) return;
  const mode = document.getElementById('topDeployMode').value;
  const limitMode = document.getElementById('topDeployLimitMode')?.value || 'cap_total';
  const trimToCap = limitMode === 'replace_to_cap';
  const targetTotalMode = limitMode !== 'max_push';
  const maxAds = parseInt(document.getElementById('topDeployMaxAds').value, 10) || 6;
  const budgetRs = parseFloat(document.getElementById('topDeployBudget').value) || 500;
  const bidVal = parseFloat(document.getElementById('topDeployBid')?.value || '');
  const bidRs = (Number.isFinite(bidVal) && bidVal > 0) ? bidVal : null;
  const matchSameRootLang = true; // always on
  const customName = document.getElementById('topDeployNameInput').value.trim();

  const allowedAccounts = window.AcctMulti ? AcctMulti.list('topDeployTgtAcctFilter') : ['ALL'];
  const inAcct = a => !window.AcctMulti || AcctMulti.has('topDeployTgtAcctFilter', a);

  let targets = [];
  if (mode === 'existing_adset') {
    const preIdx = (STATE.topAdsData && STATE.topAdsData.adsetCreativeIndex) || {};
    const idxMap = { ...preIdx, ...(ctx.lookupById || {}) };
    targets = Array.from(ctx.selectedTargetIds).map(id => {
      const m = idxMap[id];
      if (!m || !inAcct(m.account)) return null;
      return { ...m };
    }).filter(Boolean);
  } else {
    targets = (ctx.campaigns || [])
      .filter(c => ctx.selectedTargetIds.has(c.campaignId) && inAcct(c.account))
      .map(c => ({
        account: c.account,
        campaignId: c.campaignId,
        campaignName: c.campaignName,
        templateAdsetId: c.sampleAdsetId,
        budgetRs: c.isCbo ? null : budgetRs,
        bidRs,
        newAdsetName: customName || `${ctx.sourceAds[0].product} ${ctx.sourceAds[0].offer} ${ctx.sourceAds[0].lang} TopAds`
      }));
  }
  if (!targets.length) return showErrorBanner('Select at least one target in the chosen Account(s) first.');
  closeModal('modalTopAdsDeployTarget');
  try {
    const res = await api('/api/top-ads/launch', {
      method: 'POST',
      body: JSON.stringify({ sourceAds: ctx.sourceAds, targetMode: mode, targets, allowedAccounts, maxAds, targetTotalMode, trimToCap, matchSameRootLang })
    });
    STATE.activeTopAdsJobId = res.jobId || null;
    showLiveBanner(15, `Launching Top Ads to ${targets.length} target(s)...`);
    renderApplyBannerProgress('topAdsStatusBanner', mode === 'new_adset'
      ? `Creating new Ad Set(s) with up to ${maxAds} Top Ads (Budget ₹${budgetRs}${bidRs ? `, Bid Cap ₹${bidRs}` : ''})...`
      : (trimToCap
        ? `Pushing Top Ads & auto-pausing extras to keep max ${maxAds} active across ${targets.length} Ad Set(s)...`
        : (targetTotalMode
          ? `Filling open active slots up to Target ${maxAds} across ${targets.length} existing Ad Set(s) (skipping duplicates)...`
          : `Pushing up to ${maxAds} Top Ad(s) into ${targets.length} selected Ad Set(s) (skipping duplicates)...`)));
  } catch (e) { showErrorBanner(e.message); }
}

// ── UPPER-RIGHT ACCOUNT BALANCE WIDGET (MANUAL FETCH ONLY) ─────────────────────
function formatBalanceInr(n) {
  if (n === null || n === undefined || isNaN(Number(n))) return '—';
  return '₹' + Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function closeBalancePopover() {
  document.getElementById('balancePopover')?.classList.add('hidden');
}

function toggleBalancePopover(ev) {
  if (ev) ev.stopPropagation();
  const pop = document.getElementById('balancePopover');
  if (!pop) return;
  const opening = pop.classList.contains('hidden');
  pop.classList.toggle('hidden', !opening);
  if (opening) renderBalancePopover();
}

document.addEventListener('click', (e) => {
  const wrap = document.getElementById('walletCornerWrap');
  const pop = document.getElementById('balancePopover');
  if (pop && !pop.classList.contains('hidden') && wrap && !wrap.contains(e.target)) {
    pop.classList.add('hidden');
  }
});

function renderBalancePopover() {
  const listEl = document.getElementById('balanceAccountsList');
  const sumEl = document.getElementById('balanceSummaryBar');
  const tsEl = document.getElementById('balanceLastChecked');
  if (!listEl) return;

  const balState = STATE.acctBalances || { fetchedAt: 0, loading: false, loadingAcct: '', byName: {} };
  const accts = Array.isArray(STATE.accounts) && STATE.accounts.length
    ? STATE.accounts
    : Object.keys(balState.byName).map(name => ({ name }));

  if (tsEl) {
    tsEl.textContent = balState.fetchedAt
      ? `Last checked: ${new Date(balState.fetchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })} · Manual only`
      : 'Manual check only — click Check All or Check per account';
  }

  let totalPrepay = 0;
  let prepayChecked = 0;
  for (const a of accts) {
    const rec = balState.byName[String(a.name || '').toUpperCase()];
    if (rec && rec.isPrepay && rec.availableRs !== null) {
      totalPrepay += Number(rec.availableRs || 0);
      prepayChecked++;
    }
  }
  if (sumEl) {
    if (prepayChecked > 0) {
      sumEl.classList.remove('hidden');
      sumEl.innerHTML = `<span class="font-semibold text-slate-600">Total Prepaid (${prepayChecked} acct${prepayChecked === 1 ? '' : 's'}):</span><span class="font-bold text-emerald-700">${formatBalanceInr(totalPrepay)}</span>`;
    } else {
      sumEl.classList.add('hidden');
    }
  }

  const allBtn = document.getElementById('btnFetchAllBalances');
  if (allBtn) {
    allBtn.disabled = !!balState.loading;
    allBtn.textContent = balState.loading ? 'Checking...' : '↻ Check All';
  }

  listEl.innerHTML = accts.map(a => {
    const name = String(a.name || '').toUpperCase();
    const rec = balState.byName[name];
    const isBusy = balState.loading || balState.loadingAcct === name;

    let bodyHtml = '<span class="text-[11px] text-slate-400">Not checked yet</span>';
    if (rec) {
      if (rec.error) {
        bodyHtml = `<span class="text-[11px] text-rose-600 font-semibold break-all">${esc(rec.error)}</span>`;
      } else if (rec.isPrepay && rec.availableRs !== null) {
        const low = rec.availableRs < 15000;
        const tone = low ? 'text-rose-700 bg-rose-50 border-rose-200' : 'text-emerald-700 bg-emerald-50 border-emerald-200';
        bodyHtml = `
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="px-2 py-0.5 rounded-lg border font-bold text-[12px] ${tone}">${formatBalanceInr(rec.availableRs)}</span>
            ${rec.currentDueRs > 0 ? `<span class="text-[10px] text-slate-500">Due: ${formatBalanceInr(rec.currentDueRs)}</span>` : ''}
            ${rec.couponDisplay ? `<span class="text-[10px] text-indigo-700 font-semibold">Coupon: ${esc(rec.couponDisplay)}</span>` : ''}
          </div>`;
      } else {
        bodyHtml = `
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="px-2 py-0.5 rounded-lg bg-indigo-50 text-indigo-800 border border-indigo-200 font-bold text-[11px]">${esc(rec.displayString || 'Postpaid / Monthly')}</span>
            ${rec.currentDueRs > 0 ? `<span class="text-[11px] font-semibold text-slate-700">Billed/Due: ${formatBalanceInr(rec.currentDueRs)}</span>` : ''}
            ${rec.couponDisplay ? `<span class="text-[10px] text-indigo-700 font-semibold">Coupon: ${esc(rec.couponDisplay)}</span>` : ''}
          </div>`;
      }
    }

    const stDot = rec && !rec.error
      ? (rec.accountStatus === 1 ? '<span class="w-1.5 h-1.5 rounded-full bg-emerald-500 inline-block"></span>' : '<span class="w-1.5 h-1.5 rounded-full bg-rose-500 inline-block" title="Account Status ' + rec.accountStatus + '"></span>')
      : '';

    return `
      <div class="rounded-xl border border-slate-200 bg-slate-50/70 px-2.5 py-2 flex items-center justify-between gap-2">
        <div class="min-w-0 flex-1 space-y-0.5">
          <div class="flex items-center gap-1.5">
            ${stDot}
            <span class="font-bold text-slate-900">${esc(name)}</span>
            ${rec && rec.adAccountName ? `<span class="text-[10px] text-slate-500 truncate">${esc(rec.adAccountName)}</span>` : ''}
          </div>
          <div>${bodyHtml}</div>
        </div>
        <button type="button" ${isBusy ? 'disabled' : ''} onclick="fetchAccountBalances('${esc(name)}')" class="shrink-0 px-2 py-1 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-[11px] font-semibold text-slate-700 disabled:opacity-50">${balState.loadingAcct === name ? '...' : (rec ? '↻' : 'Check')}</button>
      </div>`;
  }).join('') || '<p class="text-center text-slate-400 py-4">No accounts configured.</p>';
}

async function fetchAccountBalances(target = 'ALL') {
  const tgt = String(target || 'ALL').toUpperCase();
  if (tgt === 'ALL') STATE.acctBalances.loading = true;
  else STATE.acctBalances.loadingAcct = tgt;
  renderBalancePopover();
  try {
    const res = await api(`/api/accounts/balances?account=${encodeURIComponent(tgt)}`);
    for (const row of (res && res.accounts) || []) {
      if (row && row.name) STATE.acctBalances.byName[String(row.name).toUpperCase()] = row;
    }
    STATE.acctBalances.fetchedAt = (res && res.fetchedAt) || Date.now();
  } catch (e) {
    showErrorBanner(e.message || 'Failed to fetch account balance');
  } finally {
    STATE.acctBalances.loading = false;
    STATE.acctBalances.loadingAcct = '';
    renderBalancePopover();
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// BASE AD SET GROUPS (SAVED REUSABLE AD SET STACKS BY STATE & SHEET IMPORTER)
// ══════════════════════════════════════════════════════════════════════════════
function populateBaseGroupDropdowns() {
  const groups = Array.isArray(STATE.baseGroups) ? STATE.baseGroups : [];
  const activeState = (document.getElementById('fState')?.value || '').split('||')[0].trim().toLowerCase();
  const sorted = groups.slice().sort((a, b) => {
    const aMatch = activeState && String(a.state || '').trim().toLowerCase() === activeState ? 1 : 0;
    const bMatch = activeState && String(b.state || '').trim().toLowerCase() === activeState ? 1 : 0;
    if (aMatch !== bMatch) return bMatch - aMatch;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });

  const makeOpts = (emptyText) => {
    if (!sorted.length) return `<option value="">${emptyText}</option>`;
    return `<option value="">-- Pick Base Group (${sorted.length}) --</option>` + sorted.map(g => {
      const cnt = (g.adsets || []).length;
      const isMatch = activeState && String(g.state || '').trim().toLowerCase() === activeState;
      return `<option value="${esc(g.id)}">${isMatch ? '★ ' : ''}${esc(g.name)} (${esc(g.state || 'PAN India')} · ${esc(g.product || 'AT')} · ${cnt} sets)</option>`;
    }).join('');
  };

  const bSel = document.getElementById('fBaseGroupSelect');
  if (bSel) {
    const prev = bSel.value;
    bSel.innerHTML = makeOpts('No Base Groups saved yet');
    if (prev && sorted.some(g => g.id === prev)) bSel.value = prev;
  }
  const aslSel = document.getElementById('aslBaseGroupSelect');
  if (aslSel) {
    const prev = aslSel.value;
    aslSel.innerHTML = makeOpts('No Base Groups');
    if (prev && sorted.some(g => g.id === prev)) aslSel.value = prev;
  }
}

function populateBgStateSelectors() {
  const locNames = STATE.locations.map(l => l.name);
  const stateOpts = locNames.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
  const preserve = (id, html, defVal = '') => {
    const el = document.getElementById(id);
    if (!el) return;
    const prev = el.value;
    el.innerHTML = html;
    if (prev && Array.from(el.options).some(o => o.value === prev)) el.value = prev;
    else if (defVal && Array.from(el.options).some(o => o.value === defVal)) el.value = defVal;
  };
  preserve('bgStateSelect', stateOpts, locNames.includes('Maharashtra') ? 'Maharashtra' : (locNames[0] || ''));
  preserve('bgImportDefState', `<option value="">From Sheet Column (or PAN India)</option>` + stateOpts);
  preserve('bgFilterState', `<option value="ALL">All States</option>` + stateOpts, 'ALL');
}

function initBaseGroupsView() {
  populateBgStateSelectors();
  if (!Array.isArray(STATE.bgEditorAdSets) || !STATE.bgEditorAdSets.length) {
    addBgAdSetRow();
  } else {
    renderBgAdSetsEditor();
  }
  renderBaseGroupsView();
}

function addBgAdSetRow(preset = {}) {
  const prod = preset.product || document.getElementById('bgProductSelect')?.value || 'AT';
  const offers = getOffersForProd(prod);
  const chosenOffer = preset.offer !== undefined ? preset.offer : (offers[0] || '');
  const cachedLangs = STATE.langsByOfferCache[langsCacheKey(prod, chosenOffer)];
  const chosenLang = preset.lang !== undefined
    ? preset.lang
    : (Array.isArray(cachedLangs) ? (cachedLangs[0] || '') : '');
  STATE.bgEditorAdSets.push({
    product: prod,
    offer: chosenOffer,
    lang: chosenLang,
    mediaSource: preset.mediaSource || 'drive',
    adsCount: preset.adsCount || (preset.mediaSource === 'multi_lang' ? 3 : 6),
    driveStartNum: preset.driveStartNum || 1,
    maxCpt: preset.maxCpt || 250,
    multiLangMode: preset.multiLangMode || 'auto',
    customName: preset.customName || ''
  });
  renderBgAdSetsEditor();
  if (chosenOffer && preset.mediaSource !== 'local') {
    ensureLanguagesForOffer(prod, chosenOffer).then(() => {
      if (STATE.activeMode === 'basegroups') renderBgAdSetsEditor();
    });
  }
}

function removeBgAdSetRow(idx) {
  if (STATE.bgEditorAdSets.length <= 1) return;
  STATE.bgEditorAdSets.splice(idx, 1);
  renderBgAdSetsEditor();
}

function updateBgAdSetField(idx, field, val) {
  const row = STATE.bgEditorAdSets[idx];
  if (!row) return;
  row[field] = val;
  if (field === 'mediaSource' && val === 'multi_lang') {
    if (!row.multiLangMode) row.multiLangMode = 'auto';
    if (!row.adsCount || row.adsCount === 6) row.adsCount = 3;
    renderBgAdSetsEditor();
  } else if (field === 'offer') {
    const cached = STATE.langsByOfferCache[langsCacheKey(row.product, val)];
    if (Array.isArray(cached)) {
      const m = cached.find(l => l.toLowerCase() === String(row.lang || '').toLowerCase());
      row.lang = m || (cached[0] || '');
      renderBgAdSetsEditor();
    } else {
      row.lang = '';
      renderBgAdSetsEditor();
      ensureLanguagesForOffer(row.product, val).then(() => {
        if (STATE.activeMode === 'basegroups') renderBgAdSetsEditor();
      });
    }
  }
}

function onBgProductChange() {
  const prod = document.getElementById('bgProductSelect')?.value || 'AT';
  const offers = getOffersForProd(prod);
  STATE.bgEditorAdSets.forEach(r => {
    r.product = prod;
    if (!offers.includes(r.offer)) r.offer = offers[0] || '';
  });
  renderBgAdSetsEditor();
}

function renderBgAdSetsEditor() {
  const wrap = document.getElementById('bgAdSetsEditorContainer');
  const cntEl = document.getElementById('bgAdSetsCountLabel');
  if (cntEl) cntEl.textContent = (STATE.bgEditorAdSets || []).length;
  if (!wrap) return;

  wrap.innerHTML = (STATE.bgEditorAdSets || []).map((as, idx) => {
    const offers = getOffersForProd(as.product).slice();
    if (as.offer && !offers.includes(as.offer)) offers.unshift(as.offer);
    const offerOpts = offers.length
      ? offers.map(o => `<option value="${esc(o)}" ${o === as.offer ? 'selected' : ''}>${esc(o)}</option>`).join('')
      : '<option value="">No Drive folders</option>';

    const cachedLangs = STATE.langsByOfferCache[langsCacheKey(as.product, as.offer)];
    let langOpts = '';
    if (!as.offer) langOpts = '<option value="">Select Root</option>';
    else if (cachedLangs === undefined) {
      ensureLanguagesForOffer(as.product, as.offer).then(() => {
        if (STATE.activeMode === 'basegroups') renderBgAdSetsEditor();
      });
      langOpts = as.lang ? `<option value="${esc(as.lang)}" selected>${esc(as.lang)}</option>` : '<option value="">Loading...</option>';
    } else if (!cachedLangs.length) {
      langOpts = as.lang ? `<option value="${esc(as.lang)}" selected>${esc(as.lang)}</option>` : '<option value="">No lang folders</option>';
    } else {
      const mergedLangs = (as.lang && !cachedLangs.some(l => l.toLowerCase() === String(as.lang).toLowerCase()))
        ? [as.lang, ...cachedLangs]
        : cachedLangs;
      langOpts = mergedLangs.map(l => `<option value="${esc(l)}" ${l.toLowerCase() === String(as.lang || '').toLowerCase() ? 'selected' : ''}>${esc(l)}</option>`).join('');
    }
    const src = as.mediaSource || 'drive';
    return `
      <div class="rounded-xl border border-slate-200 bg-slate-50/70 p-2 space-y-1.5 text-xs">
        <div class="flex items-center justify-between gap-2">
          <span class="font-bold text-slate-700">Set ${idx + 1}</span>
          <div class="flex items-center gap-1.5">
            <select onchange="updateBgAdSetField(${idx}, 'mediaSource', this.value)" class="rounded-lg border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-semibold">
              <option value="drive" ${src === 'drive' ? 'selected' : ''}>Drive Start #</option>
              <option value="multi_lang" ${src === 'multi_lang' ? 'selected' : ''}>Multi-Lang (State)</option>
              <option value="top_ads" ${src === 'top_ads' ? 'selected' : ''}>Top Ads</option>
            </select>
            ${STATE.bgEditorAdSets.length > 1 ? `<button type="button" onclick="removeBgAdSetRow(${idx})" class="text-rose-600 hover:text-rose-800 font-bold px-1">✕</button>` : ''}
          </div>
        </div>
        <div class="grid grid-cols-12 gap-1.5 items-center">
          <select onchange="updateBgAdSetField(${idx}, 'offer', this.value)" class="col-span-5 rounded-lg border border-slate-300 bg-white px-2 py-1 font-medium">${offerOpts}</select>
          ${src === 'multi_lang'
        ? `<select onchange="updateBgAdSetField(${idx}, 'multiLangMode', this.value)" class="col-span-3 rounded-lg border border-indigo-300 bg-white px-1.5 py-1 font-semibold text-indigo-800">
                <option value="auto" ${as.multiLangMode !== 'strict_num' ? 'selected' : ''}>Match #</option>
                <option value="strict_num" ${as.multiLangMode === 'strict_num' ? 'selected' : ''}>Exact #</option>
              </select>`
        : `<select onchange="updateBgAdSetField(${idx}, 'lang', this.value)" class="col-span-3 rounded-lg border border-slate-300 bg-white px-2 py-1 font-medium">${langOpts}</select>`}
          <input type="number" min="1" max="50" value="${as.adsCount || 6}" onchange="updateBgAdSetField(${idx}, 'adsCount', Number(this.value))" title="Ads count" class="col-span-2 rounded-lg border border-slate-300 bg-white px-1.5 py-1 text-center font-semibold" />
          ${src === 'top_ads'
        ? `<input type="number" min="10" step="10" value="${as.maxCpt || 250}" onchange="updateBgAdSetField(${idx}, 'maxCpt', Number(this.value))" title="Max CPT ₹" class="col-span-2 rounded-lg border border-rose-300 bg-white px-1.5 py-1 text-center font-semibold text-rose-700" />`
        : `<input type="number" min="1" value="${as.driveStartNum || 1}" onchange="updateBgAdSetField(${idx}, 'driveStartNum', Number(this.value))" title="Start file #" class="col-span-2 rounded-lg border border-slate-300 bg-white px-1.5 py-1 text-center font-semibold" />`}
        </div>
      </div>`;
  }).join('');
}

function resetBaseGroupForm() {
  STATE.editingBaseGroupId = null;
  document.getElementById('bgFormTitle').textContent = 'Create Base Group';
  document.getElementById('btnCancelBgEdit')?.classList.add('hidden');
  document.getElementById('bgNameInput').value = '';
  document.getElementById('bgNotesInput').value = '';
  STATE.bgEditorAdSets = [];
  addBgAdSetRow();
}

function editBaseGroup(id) {
  const g = (STATE.baseGroups || []).find(x => x.id === id);
  if (!g) return;
  STATE.editingBaseGroupId = g.id;
  document.getElementById('bgFormTitle').textContent = `Edit Group: ${g.name}`;
  document.getElementById('btnCancelBgEdit')?.classList.remove('hidden');
  document.getElementById('bgNameInput').value = g.name || '';
  document.getElementById('bgNotesInput').value = g.notes || '';
  const stSel = document.getElementById('bgStateSelect');
  if (stSel && Array.from(stSel.options).some(o => o.value === g.state)) stSel.value = g.state;
  const pSel = document.getElementById('bgProductSelect');
  if (pSel) pSel.value = g.product || 'AT';
  STATE.bgEditorAdSets = (g.adsets || []).map(a => ({ ...a }));
  if (!STATE.bgEditorAdSets.length) addBgAdSetRow();
  else renderBgAdSetsEditor();
}

function loadCurrentBuilderIntoBgEditor() {
  if (!Array.isArray(STATE.builderAdSets) || !STATE.builderAdSets.length) {
    return showToast('Campaign Launch builder has no Ad Set rows yet.', 'warn');
  }
  const prod = document.getElementById('fProduct')?.value || 'AT';
  const st = (document.getElementById('fState')?.value || '').split('||')[0].trim();
  const stSel = document.getElementById('bgStateSelect');
  if (stSel && st && Array.from(stSel.options).some(o => o.value === st)) stSel.value = st;
  const pSel = document.getElementById('bgProductSelect');
  if (pSel) pSel.value = prod;
  STATE.bgEditorAdSets = STATE.builderAdSets.map(a => ({
    product: a.product || prod,
    offer: a.offer || '',
    lang: a.lang || '',
    mediaSource: a.mediaSource === 'local' ? 'drive' : (a.mediaSource || 'drive'),
    adsCount: a.adsCount || 6,
    driveStartNum: a.driveStartNum || 1,
    maxCpt: a.maxCpt || 250,
    multiLangMode: a.multiLangMode || 'auto',
    customName: a.customName || ''
  }));
  renderBgAdSetsEditor();
  showToast(`Loaded ${STATE.bgEditorAdSets.length} Ad Set row(s) from Campaign Launch.`, 'info');
}

async function saveBaseGroup() {
  const name = document.getElementById('bgNameInput')?.value.trim() || '';
  if (!name) return showErrorBanner('Base Group Name is required.');
  const state = document.getElementById('bgStateSelect')?.value || 'PAN India';
  const product = document.getElementById('bgProductSelect')?.value || 'AT';
  const notes = document.getElementById('bgNotesInput')?.value.trim() || '';
  const adsets = (STATE.bgEditorAdSets || []).filter(a => a && a.offer);
  if (!adsets.length) return showErrorBanner('Select a Root folder on at least one Ad Set row.');

  try {
    const res = await api('/api/base-groups', {
      method: 'POST',
      body: JSON.stringify({ id: STATE.editingBaseGroupId, name, state, product, notes, adsets })
    });
    STATE.baseGroups = res.baseGroups || [];
    resetBaseGroupForm();
    renderBaseGroupsView();
    populateBaseGroupDropdowns();
    showToast(`Saved Base Group "${name}" (${adsets.length} Ad Sets).`, 'success');
  } catch (e) { showErrorBanner(e.message); }
}

async function duplicateBaseGroup(id) {
  const g = (STATE.baseGroups || []).find(x => x.id === id);
  if (!g) return;
  try {
    const res = await api('/api/base-groups', {
      method: 'POST',
      body: JSON.stringify({
        name: `${g.name} (Copy)`,
        state: g.state,
        product: g.product,
        notes: g.notes,
        adsets: g.adsets || []
      })
    });
    STATE.baseGroups = res.baseGroups || [];
    renderBaseGroupsView();
    populateBaseGroupDropdowns();
    showToast(`Duplicated "${g.name}".`, 'success');
  } catch (e) { showErrorBanner(e.message); }
}

async function deleteBaseGroup(id) {
  const g = (STATE.baseGroups || []).find(x => x.id === id);
  if (!g || !confirm(`Delete Base Group "${g.name}"?`)) return;
  try {
    const res = await api('/api/base-groups/delete', { method: 'POST', body: JSON.stringify({ id }) });
    STATE.baseGroups = res.baseGroups || [];
    renderBaseGroupsView();
    populateBaseGroupDropdowns();
    showToast('Base Group deleted.', 'info');
  } catch (e) { showErrorBanner(e.message); }
}

function renderBaseGroupsView() {
  const container = document.getElementById('bgListContainer');
  const cntEl = document.getElementById('bgSavedCount');
  if (!container) return;
  const stFilter = document.getElementById('bgFilterState')?.value || 'ALL';
  const prodFilter = document.getElementById('bgFilterProd')?.value || 'ALL';
  const q = (document.getElementById('bgSearchInput')?.value || '').trim().toLowerCase();

  const rows = (STATE.baseGroups || []).filter(g => {
    if (stFilter !== 'ALL' && String(g.state || '').toLowerCase() !== stFilter.toLowerCase()) return false;
    if (prodFilter !== 'ALL' && String(g.product || 'AT').toUpperCase() !== prodFilter) return false;
    if (q) {
      const hay = [g.name, g.state, g.product, g.notes, ...(g.adsets || []).map(a => `${a.offer} ${a.lang}`)].join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  if (cntEl) cntEl.textContent = rows.length;
  if (!rows.length) {
    container.innerHTML = `<div class="col-span-full p-8 text-center text-slate-400 rounded-xl border border-dashed border-slate-200">${(STATE.baseGroups || []).length ? 'No Base Groups match your filter.' : 'No Base Groups saved yet. Create one on the left or click <strong>Import Sheet / Paste CSV</strong> above.'}</div>`;
    return;
  }

  container.innerHTML = rows.map(g => {
    const sets = Array.isArray(g.adsets) ? g.adsets : [];
    const pills = sets.map(a => {
      const srcBadge = a.mediaSource === 'multi_lang' ? 'MultiLang' : (a.mediaSource === 'top_ads' ? `Top≤₹${a.maxCpt || 250}` : `#${a.driveStartNum || 1}`);
      return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-100 text-slate-800 text-[11px] font-semibold">${esc(a.offer)} · ${esc(a.mediaSource === 'multi_lang' ? 'State Langs' : (a.lang || 'Any'))} · ${esc(srcBadge)} · ${a.adsCount || 6} ads</span>`;
    }).join(' ');
    return `
      <div class="rounded-xl border border-slate-200 p-3 space-y-2.5 bg-slate-50/50 flex flex-col justify-between">
        <div class="space-y-1.5">
          <div class="flex items-start justify-between gap-2">
            <div>
              <h4 class="font-bold text-slate-900 text-sm">${esc(g.name)}</h4>
              <p class="text-[11px] text-slate-500">${esc(g.state || 'PAN India')} · <strong>${esc(g.product || 'AT')}</strong> · ${sets.length} Ad Set(s)${g.notes ? ' · ' + esc(g.notes) : ''}</p>
            </div>
            <div class="flex items-center gap-1 shrink-0">
              <button type="button" onclick="editBaseGroup('${esc(g.id)}')" class="px-1.5 py-0.5 rounded bg-white border border-slate-200 hover:bg-blue-50 text-[#1877F2] font-semibold text-[11px]">Edit</button>
              <button type="button" onclick="duplicateBaseGroup('${esc(g.id)}')" class="px-1.5 py-0.5 rounded bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 font-semibold text-[11px]" title="Duplicate">Dup</button>
              <button type="button" onclick="deleteBaseGroup('${esc(g.id)}')" class="px-1.5 py-0.5 rounded text-rose-600 hover:bg-rose-50 font-bold text-[11px]">✕</button>
            </div>
          </div>
          <div class="flex flex-wrap gap-1">${pills}</div>
        </div>
        <div class="flex items-center gap-1.5 pt-2 border-t border-slate-200">
          <button type="button" onclick="applyBaseGroupToBuilder('${esc(g.id)}', true)" class="flex-1 py-1.5 rounded-lg bg-[#1877F2] hover:bg-[#166FE5] text-white font-bold text-[11px]">Use in Campaign Launch</button>
          <button type="button" onclick="applyBaseGroupToAsl('${esc(g.id)}', true)" class="flex-1 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-[11px]">Use in Ad Set Launch</button>
        </div>
      </div>`;
  }).join('');
}

function toggleBgImportBox(forceVal = null) {
  const el = document.getElementById('bgImportCard');
  if (!el) return;
  if (forceVal === null) el.classList.toggle('hidden');
  else el.classList.toggle('hidden', !forceVal);
}

async function importBaseGroupsFromSheet(allTemplates = false) {
  const url = document.getElementById('bgSheetUrlInput')?.value.trim() || '';
  const defaultState = document.getElementById('bgImportDefState')?.value || '';
  const defaultProduct = document.getElementById('bgImportDefProd')?.value || 'AT';
  const defaultGroupName = document.getElementById('bgImportDefName')?.value.trim() || '';
  const statusEl = document.getElementById('bgImportStatus');
  if (!url) return showErrorBanner('Paste the Google Sheet URL first.');
  if (statusEl) statusEl.textContent = allTemplates ? 'Reading all states from "Templates" tab...' : 'Reading Google Sheet tab...';
  try {
    const res = await api('/api/base-groups/import-sheet', {
      method: 'POST',
      body: JSON.stringify({ url, allTemplates: !!allTemplates, defaultState, defaultProduct, defaultGroupName })
    });
    STATE.baseGroups = res.baseGroups || [];
    renderBaseGroupsView();
    populateBaseGroupDropdowns();
    if (statusEl) statusEl.textContent = `Imported ${res.savedCount || 0} Base Group(s) from "${res.sheetTitle || 'Sheet'}".`;
    showToast(`Imported ${res.savedCount || 0} Base Group(s) from "${res.sheetTitle || 'Google Sheet'}"!`, 'success');
  } catch (e) {
    if (statusEl) statusEl.textContent = e.message;
    showErrorBanner(e.message);
  }
}

async function importBaseGroupsFromPaste() {
  const text = document.getElementById('bgCsvPasteInput')?.value || '';
  const defaultState = document.getElementById('bgImportDefState')?.value || '';
  const defaultProduct = document.getElementById('bgImportDefProd')?.value || 'AT';
  const defaultGroupName = document.getElementById('bgImportDefName')?.value.trim() || '';
  const statusEl = document.getElementById('bgImportStatus');
  if (!text.trim()) return showErrorBanner('Paste rows from Google Sheets or CSV first.');
  if (statusEl) statusEl.textContent = 'Parsing & saving Base Groups...';
  try {
    const res = await api('/api/base-groups/import-csv', {
      method: 'POST',
      body: JSON.stringify({ text, defaultState, defaultProduct, defaultGroupName })
    });
    STATE.baseGroups = res.baseGroups || [];
    document.getElementById('bgCsvPasteInput').value = '';
    renderBaseGroupsView();
    populateBaseGroupDropdowns();
    if (statusEl) statusEl.textContent = `Saved ${res.savedCount || 0} Base Group(s)!`;
    showToast(`Imported & saved ${res.savedCount || 0} Base Group(s)!`, 'success');
  } catch (e) {
    if (statusEl) statusEl.textContent = e.message;
    showErrorBanner(e.message);
  }
}

function cloneBaseGroupAdsets(group) {
  return (group.adsets || []).map(a => ({
    product: a.product || group.product || 'AT',
    offer: a.offer || '',
    lang: a.lang || '',
    adsCount: a.adsCount || 6,
    driveStartNum: a.driveStartNum || 1,
    mediaSource: a.mediaSource || 'drive',
    localFiles: [],
    topAdIds: Array.isArray(a.topAdIds) ? a.topAdIds.slice() : [],
    maxCpt: a.maxCpt || 250,
    multiLangMode: a.multiLangMode || 'auto',
    customName: a.customName || ''
  }));
}

function applyBaseGroupToBuilder(explicitId = null, switchToLaunch = false) {
  const id = explicitId || document.getElementById('fBaseGroupSelect')?.value;
  if (!id) return showToast('Pick a Base Group from the dropdown first.', 'warn');
  const g = (STATE.baseGroups || []).find(x => x.id === id);
  if (!g) return showErrorBanner('Base Group not found.');
  STATE.adsetsLocked = false;
  updateDuplicateUiState();
  const prodEl = document.getElementById('fProduct');
  if (prodEl && g.product) prodEl.value = g.product;
  const stEl = document.getElementById('fState');
  if (switchToLaunch && stEl && g.state && Array.from(stEl.options).some(o => o.value === g.state)) {
    stEl.value = g.state;
    onBuilderStateChange();
  }
  STATE.builderAdSets = cloneBaseGroupAdsets(g);
  const activeBuilderState = (stEl && stEl.value) || g.state || 'PAN India';
  const beforeLen = STATE.builderAdSets.length;
  const langFiltered = STATE.builderAdSets.filter(r => !r.lang || isLangAllowedForStateUi(r.lang, activeBuilderState));
  if (langFiltered.length > 0 && langFiltered.length < beforeLen) {
    STATE.builderAdSets = langFiltered;
    showToast(`Filtered out ${beforeLen - langFiltered.length} ad set(s) whose language is not allowed for ${locNameLabel(activeBuilderState)}.`, 'info');
  }
  document.getElementById('fAdsetCount').value = STATE.builderAdSets.length;
  for (const row of STATE.builderAdSets) {
    if (row.offer && row.mediaSource !== 'local') ensureLanguagesForOffer(row.product, row.offer);
  }
  const bSel = document.getElementById('fBaseGroupSelect');
  if (bSel) bSel.value = g.id;
  renderBuilderAdSets();
  updateNamePreview();
  if (switchToLaunch) switchMode('launch');
  showToast(`Loaded Base Group "${g.name}" (${STATE.builderAdSets.length} Ad Sets) into Campaign Launch.`, 'success');
}

// ── QUICK SAY / COMMAND BASE GROUP CAMPAIGN LAUNCHER ──
function initQuickLaunchCommandBar() {
  const pillsWrap = document.getElementById('quickCmdBasePills');
  if (pillsWrap) {
    const bgs = (STATE.baseGroups || []).slice(0, 5);
    const topAdsPill = `<button type="button" onclick="pickQuickCmdTopAds()" class="px-2 py-0.5 rounded-full bg-amber-50 border border-amber-300 hover:bg-amber-100 text-[10px] font-bold text-amber-900">🏆 Top Ads</button>`;
    pillsWrap.innerHTML = topAdsPill + bgs.map(g =>
      `<button type="button" onclick="pickQuickCmdBase('${esc(g.name)}')" class="px-2 py-0.5 rounded-full bg-white border border-indigo-200 hover:bg-indigo-100 text-[10px] font-bold text-indigo-800">${esc(g.name)}</button>`
    ).join('');
  }
  const micBtn = document.getElementById('btnQuickCmdMic');
  if (micBtn) {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    micBtn.classList.toggle('hidden', !SpeechRec);
  }
}

function pickQuickCmdTopAds() {
  const inp = document.getElementById('quickCmdLaunchInput');
  if (!inp) return;
  const curAcct = document.getElementById('fAccount')?.value || 'MA1';
  const curState = locNameLabel(document.getElementById('fState')?.value || 'Maharashtra');
  inp.value = `Launch ${curState} in ${curAcct} with Top Ads`;
  previewQuickLaunchCommand();
  inp.focus();
}

function pickQuickCmdBase(baseName) {
  const inp = document.getElementById('quickCmdLaunchInput');
  if (!inp) return;
  const curAcct = document.getElementById('fAccount')?.value || 'MA1';
  inp.value = `Launch campaign in ${curAcct} with ${baseName}`;
  previewQuickLaunchCommand();
  inp.focus();
}

function startQuickLaunchVoice() {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) return showToast('Voice speech recognition is not supported in this browser.', 'warn');
  const micBtn = document.getElementById('btnQuickCmdMic');
  const inp = document.getElementById('quickCmdLaunchInput');
  const rec = new SpeechRec();
  rec.lang = 'en-IN';
  rec.interimResults = false;
  rec.maxAlternatives = 1;
  if (micBtn) micBtn.textContent = '🔴 Listening...';
  rec.onresult = ev => {
    const transcript = (ev.results && ev.results[0] && ev.results[0][0] && ev.results[0][0].transcript) || '';
    if (inp && transcript) {
      inp.value = transcript.trim();
      previewQuickLaunchCommand();
      if (/\blaunch\b/i.test(transcript) && /\bnow\b|\bimmediately\b/i.test(transcript)) {
        runQuickLaunchCommand('launch');
      }
    }
  };
  rec.onerror = ev => showToast(`Mic error: ${ev.error || 'cancelled'}`, 'warn');
  rec.onend = () => { if (micBtn) micBtn.textContent = '🎤 Say'; };
  try { rec.start(); } catch { }
}

function matchBaseGroupFromText(rawText) {
  const groups = STATE.baseGroups || [];
  if (!groups.length) return null;
  const low = String(rawText || '').toLowerCase();
  const clean = low.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const stateAliases = {
    mh: 'maharashtra', up: 'uttar pradesh', gj: 'gujarat', rj: 'rajasthan',
    wb: 'west bengal', ka: 'karnataka', tn: 'tamil nadu', kl: 'kerala',
    mp: 'madhya pradesh', hr: 'haryana', pb: 'punjab', br: 'bihar',
    apts: 'apts', dl: 'delhi'
  };
  let best = null;
  let bestScore = 0;
  for (const g of groups) {
    const gName = String(g.name || '').toLowerCase().trim();
    const gState = String(g.state || '').toLowerCase().trim();
    const gProd = String(g.product || '').toLowerCase().trim();
    let score = 0;
    if (gName && low.includes(gName)) score += 100 + gName.length;
    const gTokens = gName.replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(t => t.length >= 2 && !['base', 'group', 'set', 'sets', 'camp', 'the', 'with'].includes(t));
    for (const tk of gTokens) {
      if (new RegExp(`\\b${tk}\\b`, 'i').test(clean)) score += 20;
    }
    if (gState && clean.includes(gState)) score += 25;
    for (const [abbr, full] of Object.entries(stateAliases)) {
      if (new RegExp(`\\b${abbr}\\b`, 'i').test(clean) && (gName.includes(full) || gState.includes(full) || gName.includes(abbr))) {
        score += 18;
      }
    }
    if (gProd && new RegExp(`\\b${gProd}\\b`, 'i').test(clean)) score += 6;
    if (score > bestScore) { bestScore = score; best = g; }
  }
  return bestScore >= 18 ? best : null;
}

function matchLocationFromText(rawText) {
  const low = String(rawText || '').toLowerCase();
  if (/\bdelhi[\s\-_()]*up\b/i.test(rawText) || /\bdelhi\s+uttar\s*pradesh\b/i.test(rawText)) {
    const hit = (STATE.locations || []).find(l => /^delhi\s*up$/i.test(l.name));
    if (hit) return hit.name;
  }
  if (/\bdelhi[\s\-_()]*hr\b/i.test(rawText) || /\bdelhi\s+haryana\b/i.test(rawText)) {
    const hit = (STATE.locations || []).find(l => /^delhi\s*hr$/i.test(l.name));
    if (hit) return hit.name;
  }
  if (/\bdelhi[\s\-_()]*(?:main|ncr)?\b/i.test(rawText)) {
    const hit = (STATE.locations || []).find(l => /^delhi\s*main$/i.test(l.name)) || (STATE.locations || []).find(l => /^delhi$/i.test(l.name));
    if (hit) return hit.name;
  }
  const abbrs = { mh: 'Maharashtra', up: 'Uttar Pradesh', apts: 'APTS', gj: 'Gujarat', rj: 'Rajasthan', wb: 'West Bengal', ka: 'Karnataka', tn: 'Tamil Nadu', kl: 'Kerala', mp: 'Madhya Pradesh', hr: 'Haryana', pb: 'Punjab', br: 'Bihar' };
  const sortedLocs = (STATE.locations || []).slice().sort((a, b) => String(b.name || '').length - String(a.name || '').length);
  for (const loc of sortedLocs) {
    const n = String(loc.name || '').trim();
    if (n && new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(low)) return n;
  }
  for (const [abbr, targetName] of Object.entries(abbrs)) {
    if (new RegExp(`\\b${abbr}\\b`, 'i').test(low)) {
      const hit = (STATE.locations || []).find(l => String(l.name || '').toLowerCase() === targetName.toLowerCase());
      if (hit) return hit.name;
    }
  }
  return '';
}

function parseQuickLaunchCommand(rawText) {
  const txt = String(rawText || '').trim();
  if (!txt) return null;

  // 1. Accounts
  const acctNames = (STATE.accounts || []).map(a => a.name);
  let accounts = [];
  if (/\ball\s+(?:8\s+)?accounts\b/i.test(txt)) accounts = acctNames.slice();
  else if (/\ball\s+ma\b/i.test(txt)) accounts = acctNames.filter(n => /^MA/i.test(n));
  else if (/\ball\s+fa\b/i.test(txt)) accounts = acctNames.filter(n => /^FA/i.test(n));
  else {
    const hits = txt.toUpperCase().match(/\b(?:MA|FA)\s*\d+\b/g) || [];
    for (const h of hits) {
      const clean = h.replace(/\s+/g, '');
      if (acctNames.includes(clean) && !accounts.includes(clean)) accounts.push(clean);
    }
  }

  // 2. Base Group
  const baseGroup = matchBaseGroupFromText(txt);

  // 3. Product & State
  let product = '';
  if (/\b(?:MT|milk\s*tea)\b/i.test(txt)) product = 'MT';
  else if (/\b(?:AT|arjuna(?:\s*tea)?)\b/i.test(txt)) product = 'AT';
  else if (baseGroup && baseGroup.product) product = baseGroup.product;

  const state = matchLocationFromText(txt) || (baseGroup && baseGroup.state) || '';

  // 4. Budget Mode & Budget ₹
  let budgetMode = '';
  if (/\bCBO\b/i.test(txt)) budgetMode = 'CBO';
  else if (/\bABO\b/i.test(txt)) budgetMode = 'ABO';

  let budget = null;
  const bgtM = txt.match(/\b(?:abo|cbo|budget|rs|₹)\s*[:=]?\s*(\d{2,6})\b/i) || txt.match(/₹\s*(\d{2,6})\b/i);
  if (bgtM) budget = parseFloat(bgtM[1]);

  // 5. Bid Strategy & Bid/ROAS
  let bidStrategy = '';
  let bid = null;
  const roasM = txt.match(/\broas\s*[:=]?\s*(\d+(?:\.\d+)?)\s*x?\b/i);
  const costCapM = txt.match(/\bcost\s*cap\s*[:=]?\s*(\d+(?:\.\d+)?)\b/i);
  const bidCapM = txt.match(/\bbid\s*(?:cap)?\s*[:=]?\s*(\d+(?:\.\d+)?)\b/i);
  if (roasM) { bidStrategy = 'ROAS'; bid = parseFloat(roasM[1]); }
  else if (/\broas\b/i.test(txt)) { bidStrategy = 'ROAS'; }
  else if (costCapM) { bidStrategy = 'Cost Cap'; bid = parseFloat(costCapM[1]); }
  else if (bidCapM) { bidStrategy = 'Bid Cap'; bid = parseFloat(bidCapM[1]); }
  else if (/\bhighest\s*volume\b/i.test(txt)) { bidStrategy = 'Highest Volume'; bid = 0; }

  // 6. Attribution & Partnership
  let attribution = '';
  if (/\b1[\s\-]?1[\s\-]?1\b/.test(txt)) attribution = '1-1-1';
  else if (/\b7[\s\-]?1[\s\-]?1\b/.test(txt)) attribution = '7-1-1';

  let partnership = '';
  if (/\bpartner(?:ship)?\s*on\b/i.test(txt)) partnership = 'ON';
  else if (/\bpartner(?:ship)?\s*off\b/i.test(txt)) partnership = 'OFF';

  // 7. IG(s) — supports joined "+" and multi-camp "/"
  let igSpec = '';
  if (/\bbroad\b/i.test(txt)) {
    igSpec = 'Broad';
  } else {
    const igExplicit = txt.match(/\bIG\s*[:=]?\s*([A-Za-z0-9+/\s\-]+?)(?=\s*(?:,|abo|cbo|budget|cost|bid|roas|7-?1-?1|1-?1-?1|camp|partner|with|in|top\s*ads|best\s*ads|₹|$))/i);
    if (igExplicit) {
      igSpec = igExplicit[1].trim().replace(/\s*\+\s*/g, '+').replace(/\s*\/\s*/g, '/');
    } else {
      const plusIg = txt.match(/\b(?:IG\s*)?(?:1\s*Old|1\s*New|3D|9[ab]|P\s*\d+|NEW\s*\d+|SP\d+|\d+[a-z]*)(?:\s*\+\s*(?:IG\s*)?(?:1\s*Old|1\s*New|3D|9[ab]|P\s*\d+|NEW\s*\d+|SP\d+|\d+[a-z]*))+\b/i);
      if (plusIg) igSpec = plusIg[0].trim();
    }
  }

  // 8. Top Ads / Best Ad Sets detection + optional counts
  const useTopAds = /\b(?:top\s*ads?|best\s*ads?|top\s*ad\s*sets?|best\s*ad\s*sets?|best\s*sets?)\b/i.test(txt);
  const setCntM = txt.match(/(\d{1,2})\s*(?:top|best)?\s*(?:ad\s*sets?|sets?)\b/i);
  const adCntM = txt.match(/(\d{1,2})\s*(?:top|best)?\s*ads?(?:\s*per\s*set)?\b/i);
  const adsetCount = setCntM ? Math.max(1, Math.min(20, parseInt(setCntM[1], 10))) : 6;
  const adsPerSet = adCntM ? Math.max(1, Math.min(20, parseInt(adCntM[1], 10))) : 6;
  const topScopeStateOnly = /\b(?:state\s*only|over\s*state|same\s*state)\b/i.test(txt);

  return { raw: txt, accounts, baseGroup, useTopAds, adsetCount, adsPerSet, topScopeStateOnly, product, state, budgetMode, budget, bidStrategy, bid, attribution, partnership, igSpec };
}

function resolveBuilderIgValue(rawIgSpec) {
  const clean = String(rawIgSpec || '').trim();
  if (!clean) return '';
  if (/^broad$/i.test(clean)) {
    const bOpt = (STATE.igPresets || []).find(p => /broad/i.test(p.name));
    return bOpt ? bOpt.name : 'Broad';
  }
  const norm = s => s.toLowerCase().replace(/^ig\s*[-_]?\s*/i, '').replace(/\s+/g, '');
  const exact = (STATE.igPresets || []).find(p => norm(p.name) === norm(clean));
  if (exact) return exact.name;
  // Joined "+" preset chain
  const parts = clean.split('+').map(p => {
    const hit = (STATE.igPresets || []).find(x => norm(x.name) === norm(p));
    return hit ? hit.name : p.trim();
  }).filter(Boolean);
  return parts.join('+');
}

function ensureBuilderIgOptionAndSelect(igVal) {
  const fIg = document.getElementById('fIG');
  if (!fIg || !igVal) return;
  if (window.IgMulti) {
    IgMulti.set('fIG', igVal, true);
    onBuilderIGChange();
    return;
  }
  if (!Array.from(fIg.options).some(o => o.value === igVal)) {
    const opt = document.createElement('option');
    opt.value = igVal;
    opt.textContent = `${igVal} (Joined)`;
    fIg.appendChild(opt);
  }
  fIg.value = igVal;
  onBuilderIGChange();
}

function previewQuickLaunchCommand() {
  const txt = document.getElementById('quickCmdLaunchInput')?.value || '';
  const prevEl = document.getElementById('quickCmdPreview');
  if (!prevEl) return;
  if (!txt.trim()) { prevEl.classList.add('hidden'); return; }
  const p = parseQuickLaunchCommand(txt);
  const acctsLabel = p.accounts.length ? p.accounts.join(', ') : (document.getElementById('fAccount')?.value || 'Current');
  const sourceLabel = p.useTopAds
    ? (p.baseGroup ? `${p.baseGroup.name} + Top Ads` : `🏆 Top Ads (${p.adsetCount} best sets × ${p.adsPerSet} ads${p.topScopeStateOnly ? ', State Only' : ''})`)
    : (p.baseGroup ? `${p.baseGroup.name} (${(p.baseGroup.adsets || []).length} sets)` : 'None matched (keeps current Ad Sets)');
  const parts = [
    `Acct: ${acctsLabel}`,
    `Source: ${sourceLabel}`,
    p.state ? `State: ${p.state}` : '',
    p.product ? `Prod: ${p.product}` : '',
    p.igSpec ? `IG: ${p.igSpec}` : '',
    p.budgetMode ? p.budgetMode : '',
    p.budget ? `₹${p.budget}` : '',
    p.bidStrategy ? `${p.bidStrategy}${p.bid ? ' ' + p.bid : ''}` : '',
    p.attribution ? p.attribution : ''
  ].filter(Boolean);
  prevEl.textContent = parts.join(' · ');
  prevEl.classList.remove('hidden');
}

async function buildTopAdsSetsForQuickCommand({ product, state, adsetCount = 6, adsPerSet = 6, stateOnly = false, defBudget = 500, defBidStrat = 'Cost Cap', defBid = 0 }) {
  if (!STATE.topAdsData || !Array.isArray(STATE.topAdsData.ads) || !STATE.topAdsData.ads.length) {
    try {
      const cached = await api('/api/top-ads/cache');
      if (cached && Array.isArray(cached.ads) && cached.ads.length) {
        STATE.topAdsData = cached;
      } else {
        showToast('Scanning live Top Ads across accounts first...', 'info');
        const scanned = await api('/api/top-ads/scan', { method: 'POST', body: JSON.stringify({ accounts: ['ALL'], maxCpt: 250 }) });
        if (scanned && Array.isArray(scanned.ads)) STATE.topAdsData = scanned;
      }
    } catch (e) {
      throw new Error(`Could not load Top Ads: ${e.message}`);
    }
  }
  const data = STATE.topAdsData || {};
  const allAds = [...(Array.isArray(data.ads) ? data.ads : []), ...(Array.isArray(data.backupAds) ? data.backupAds : [])];
  const maxCpt = 250;
  const backupCpt = 350;
  const targetProd = String(product || 'AT').toUpperCase();
  const targetStatesSet = stateOnly ? canonBestSetsStates(state) : null;

  const scoped = allAds.filter(a => {
    if (String(a.product || 'AT').toUpperCase() !== targetProd) return false;
    const lang = uiLangOrHindi(a.lang || '');
    if (!isLangAllowedForStateUi(lang, state)) return false;
    if (targetStatesSet) {
      const adStates = canonBestSetsStates(a.state || '');
      if (!adStates) return false;
      let hit = false;
      for (const s of adStates) { if (targetStatesSet.has(s)) { hit = true; break; } }
      if (!hit) return false;
    }
    return true;
  });

  const byKey = new Map();
  const seenUid = new Set();
  for (const a of scoped) {
    const uidKey = String(a.uid || a.adId);
    if (seenUid.has(uidKey)) continue;
    seenUid.add(uidKey);
    const cpt = Number(a.cpt || 999999);
    const sales = Number(a.sales || 0);
    const isRank1 = cpt > 0 && cpt <= maxCpt;
    const isRank2 = !isRank1 && cpt > 0 && cpt <= backupCpt && sales >= 1;
    if (!isRank1 && !isRank2) continue;
    const offer = String(a.offer || '').trim() || 'General';
    const lang = uiLangOrHindi(a.lang || '');
    const key = `${targetProd}::${offer.toLowerCase()}::${lang.toLowerCase()}`;
    if (!byKey.has(key)) {
      byKey.set(key, { product: targetProd, offer, lang, rank1Ads: [], rank2Ads: [], totalSpend: 0, totalSales: 0, bestCpt: cpt });
    }
    const g = byKey.get(key);
    if (isRank1) g.rank1Ads.push(a);
    else g.rank2Ads.push(a);
    g.totalSpend += Number(a.spend || 0);
    g.totalSales += sales;
    if (cpt < g.bestCpt) g.bestCpt = cpt;
  }

  const groups = Array.from(byKey.values()).map(g => {
    g.rank1Ads.sort((a, b) => compareTopPerf(a.sales, a.cpt, b.sales, b.cpt, maxCpt) || (Number(b.spend) - Number(a.spend)));
    g.rank2Ads.sort((a, b) => compareTopPerf(a.sales, a.cpt, b.sales, b.cpt, maxCpt) || (Number(b.spend) - Number(a.spend)));
    g.ads = [...g.rank1Ads, ...g.rank2Ads];
    g.tierRank = g.rank1Ads.length > 0 ? 1 : 2;
    g.avgCpt = g.totalSales > 0 ? Math.round(g.totalSpend / g.totalSales) : g.bestCpt;
    return g;
  }).sort((a, b) => (a.tierRank - b.tierRank) || compareTopPerf(a.totalSales, a.avgCpt || a.bestCpt, b.totalSales, b.avgCpt || b.bestCpt, maxCpt));

  return groups.slice(0, adsetCount).map(g => {
    const picked = g.ads.slice(0, adsPerSet).map(a => String(a.uid));
    return {
      product: g.product,
      offer: g.offer,
      lang: g.lang,
      budget: defBudget,
      bidStrategy: defBidStrat,
      bid: defBid,
      adsCount: Math.max(adsPerSet, picked.length),
      driveStartNum: 1,
      mediaSource: 'top_ads',
      maxCpt,
      backupCpt,
      backupMinSales: 1,
      topAdIds: picked,
      asName: `${g.product} ${g.offer} ${g.lang} Series 1`
    };
  });
}

async function runQuickLaunchCommand(mode = 'load') {
  const raw = (document.getElementById('quickCmdLaunchInput')?.value || '').trim();
  if (!raw) return showToast('Type or say a launch instruction first (e.g. "Launch Maharashtra in MA1 with Top Ads" or "with Maharashtra Base").', 'warn');
  const p = parseQuickLaunchCommand(raw);
  if (!p.useTopAds && !p.baseGroup && (!STATE.builderAdSets || !STATE.builderAdSets.length)) {
    return showErrorBanner('Say "with Top Ads" or include a Base Group name (or click one of the pills above).');
  }

  // Accounts setup
  if (p.accounts.length > 1) {
    STATE.builderMultiMode = true;
    STATE.builderMultiAccounts = p.accounts.slice();
    document.getElementById('fAccount').value = p.accounts[0];
    onBuilderAccountChange();
  } else if (p.accounts.length === 1) {
    STATE.builderMultiMode = false;
    STATE.builderMultiAccounts = [p.accounts[0]];
    document.getElementById('fAccount').value = p.accounts[0];
    onBuilderAccountChange();
  }
  renderBuilderMultiAcctUi();

  if (p.product && document.getElementById('fProduct')) document.getElementById('fProduct').value = p.product;
  if (p.state && document.getElementById('fState')) {
    document.getElementById('fState').value = p.state;
    if (window.LocMulti) LocMulti.set('fState', p.state, true);
    onBuilderStateChange();
  }

  if (p.baseGroup) {
    applyBaseGroupToBuilder(p.baseGroup.id, false);
  }
  if (p.product && document.getElementById('fProduct')) document.getElementById('fProduct').value = p.product;
  if (p.state && document.getElementById('fState')) {
    document.getElementById('fState').value = p.state;
    if (window.LocMulti) LocMulti.set('fState', p.state, true);
    onBuilderStateChange();
  }

  if (p.igSpec) {
    const igList = p.igSpec.split('/').map(resolveBuilderIgValue).filter(Boolean);
    const cntEl = document.getElementById('fCampCount');
    if (igList.length > 1 && cntEl) {
      cntEl.value = String(Math.min(5, igList.length));
      onBuilderCampCountChange();
      igList.slice(0, 5).forEach((igVal, idx) => {
        const multiId = document.getElementById(`fMultiIg_${idx}`) ? `fMultiIg_${idx}` : `fIGMulti_${idx}`;
        const multiEl = document.getElementById(multiId);
        if (multiEl) {
          if (window.IgMulti) {
            IgMulti.set(multiId, igVal, true);
          } else {
            if (!Array.from(multiEl.options).some(o => o.value === igVal)) {
              const o = document.createElement('option'); o.value = igVal; o.textContent = `${igVal} (Joined)`; multiEl.appendChild(o);
            }
            multiEl.value = igVal;
          }
        }
      });
    } else if (igList[0]) {
      if (cntEl) { cntEl.value = '1'; onBuilderCampCountChange(); }
      ensureBuilderIgOptionAndSelect(igList[0]);
    }
  }

  if (p.budgetMode && document.getElementById('fBudgetMode')) {
    document.getElementById('fBudgetMode').value = p.budgetMode;
    onBudgetModeChange();
  }
  if (p.budget && document.getElementById('fBudget')) {
    document.getElementById('fBudget').value = p.budget;
    onBuilderGlobalBudgetOrBidChange('budget');
  }
  if (p.bidStrategy && document.getElementById('fBidStrategy')) {
    document.getElementById('fBidStrategy').value = p.bidStrategy;
    onBidStrategyChange();
  }
  if (p.bid != null && document.getElementById('fBid')) {
    document.getElementById('fBid').value = p.bid;
    onBuilderGlobalBudgetOrBidChange('bid');
  }
  if (p.attribution && document.getElementById('fAttribution')) {
    document.getElementById('fAttribution').value = p.attribution;
  }
  if (p.partnership && document.getElementById('fPartnership')) {
    document.getElementById('fPartnership').value = p.partnership;
  }

  if (p.useTopAds) {
    if (p.baseGroup && STATE.builderAdSets.length) {
      STATE.builderAdSets.forEach(as => {
        as.mediaSource = 'top_ads';
        as.maxCpt = 250;
        as.backupCpt = 350;
        as.backupMinSales = 1;
      });
      await applyBestToAllBuilderRows();
    } else {
      const targetProd = document.getElementById('fProduct')?.value || 'AT';
      const targetState = document.getElementById('fState')?.value || 'PAN India';
      const defBudget = parseFloat(document.getElementById('fBudget')?.value) || 500;
      const defBidStrat = document.getElementById('fBidStrategy')?.value || 'Cost Cap';
      const defBid = defBidStrat === 'Highest Volume' ? 0 : (parseFloat(document.getElementById('fBid')?.value) || 0);
      try {
        const builtSets = await buildTopAdsSetsForQuickCommand({
          product: targetProd,
          state: targetState,
          adsetCount: p.adsetCount || 6,
          adsPerSet: p.adsPerSet || 6,
          stateOnly: !!p.topScopeStateOnly,
          defBudget,
          defBidStrat,
          defBid
        });
        if (!builtSets.length) {
          return showErrorBanner(`No winning Top Ads matched ${targetProd} + ${locNameLabel(targetState)} allowed languages.`);
        }
        STATE.builderAdSets = builtSets;
        const cntEl = document.getElementById('fAdsetCount');
        if (cntEl) cntEl.value = builtSets.length;
        renderBuilderAdSets();
      } catch (e) {
        return showErrorBanner(e.message);
      }
    }
  }

  STATE.campNameManual = false;
  updateNamePreview();

  if (mode === 'load') {
    showToast(`Filled Campaign Builder${p.useTopAds ? ` with ${STATE.builderAdSets.length} Top Ads Set(s)` : (p.baseGroup ? ` from "${p.baseGroup.name}"` : '')}!`, 'success');
    return;
  }

  const stagedItems = await saveBuilderToQueue();
  if (!stagedItems || !stagedItems.length) return;

  if (mode === 'launch') {
    const newUids = new Set(stagedItems.map(x => String(x.uid)));
    (STATE.queue || []).forEach(q => { q.selected = newUids.has(String(q.uid)); });
    renderQueue();
    await confirmLaunchExecution();
    showToast(`Launching ${stagedItems.length} campaign(s) built from "${p.useTopAds ? 'Top Ads' : ((p.baseGroup && p.baseGroup.name) || 'Command')}"!`, 'success');
  } else {
    showToast(`Added ${stagedItems.length} campaign(s) to Staging Queue!`, 'success');
  }
}

function applyBaseGroupToAsl(explicitId = null, switchToAsl = false) {
  const id = explicitId || document.getElementById('aslBaseGroupSelect')?.value;
  if (!id) return showToast('Pick a Base Group first.', 'warn');
  const g = (STATE.baseGroups || []).find(x => x.id === id);
  if (!g) return showErrorBanner('Base Group not found.');
  const prodEl = document.getElementById('aslProduct');
  if (prodEl && g.product) prodEl.value = g.product;
  STATE.aslAdSets = cloneBaseGroupAdsets(g);
  const activeAslState = document.getElementById('aslState')?.value || g.state || 'PAN India';
  const aslBeforeLen = STATE.aslAdSets.length;
  const aslLangFiltered = STATE.aslAdSets.filter(r => !r.lang || isLangAllowedForStateUi(r.lang, activeAslState));
  if (aslLangFiltered.length > 0 && aslLangFiltered.length < aslBeforeLen) {
    STATE.aslAdSets = aslLangFiltered;
    showToast(`Filtered out ${aslBeforeLen - aslLangFiltered.length} ad set(s) whose language is not allowed for ${locNameLabel(activeAslState)}.`, 'info');
  }
  for (const row of STATE.aslAdSets) {
    if (row.offer && row.mediaSource !== 'local') ensureLanguagesForOffer(row.product, row.offer);
  }
  const aSel = document.getElementById('aslBaseGroupSelect');
  if (aSel) aSel.value = g.id;
  if (switchToAsl) {
    switchMode('launch');
    setLaunchSubTab('adset');
  }
  renderAslAdSets();
  showToast(`Loaded Base Group "${g.name}" (${STATE.aslAdSets.length} Ad Sets) into Ad Set Launch.`, 'success');
}

async function saveRowsAsBaseGroupPrompt(rows, defaultState, defaultProduct) {
  const clean = (rows || []).filter(r => r && r.offer).map(r => ({
    product: r.product || defaultProduct || 'AT',
    offer: r.offer,
    lang: r.lang || '',
    mediaSource: r.mediaSource === 'local' ? 'drive' : (r.mediaSource || 'drive'),
    adsCount: r.adsCount || 6,
    driveStartNum: r.driveStartNum || 1,
    maxCpt: r.maxCpt || 250,
    multiLangMode: r.multiLangMode || 'auto',
    customName: r.customName || ''
  }));
  if (!clean.length) return showErrorBanner('Add at least 1 Ad Set row with a Root folder first.');
  const suggested = `${defaultState || 'PAN India'} ${defaultProduct || 'AT'} Base ${clean.length}`;
  const name = prompt('Enter a name for this Base Group:', suggested);
  if (!name || !name.trim()) return;
  try {
    const res = await api('/api/base-groups', {
      method: 'POST',
      body: JSON.stringify({
        name: name.trim(),
        state: defaultState || 'PAN India',
        product: defaultProduct || 'AT',
        adsets: clean
      })
    });
    STATE.baseGroups = res.baseGroups || [];
    populateBaseGroupDropdowns();
    renderBaseGroupsView();
    showToast(`Saved Base Group "${name.trim()}"!`, 'success');
  } catch (e) { showErrorBanner(e.message); }
}

function saveBuilderAsBaseGroup() {
  const st = (document.getElementById('fState')?.value || '').split('||')[0].trim();
  const prod = document.getElementById('fProduct')?.value || 'AT';
  saveRowsAsBaseGroupPrompt(STATE.builderAdSets, st, prod);
}

function saveAslAsBaseGroup() {
  const st = (document.getElementById('aslState')?.value || '').split('||')[0].trim();
  const prod = document.getElementById('aslProduct')?.value || 'AT';
  saveRowsAsBaseGroupPrompt(STATE.aslAdSets, st, prod);
}

document.addEventListener('DOMContentLoaded', () => {
  const langInp = document.getElementById('locLanguagesInput');
  if (langInp) langInp.addEventListener('input', renderLocLangChips);
});

// ══════════════════════════════════════════════════════════════════════════════
// LIVE QUEUE LIST & OVERNIGHT AUTO-CONTINUE MONITOR
// ══════════════════════════════════════════════════════════════════════════════
function updateQueueBadge() {
  const badge = document.getElementById('navQueueBadge');
  if (!badge) return;
  const activeQs = Object.values(STATE.queues || {}).filter(q => q && !q.finished).length;
  const cpTop = Array.isArray(STATE.topAdsCheckpoints) ? STATE.topAdsCheckpoints.length : 0;
  const cpAna = (STATE.analyzerCheckpoint && !STATE.analyzerCheckpoint.completed) ? 1 : 0;
  const total = activeQs + cpTop + cpAna;
  badge.textContent = String(total);
  badge.classList.toggle('hidden', total === 0);
}

async function openQueueListModal() {
  document.getElementById('modalQueueList')?.classList.remove('hidden');
  await refreshQueueListModal();
}

async function refreshQueueListModal() {
  const body = document.getElementById('queueListModalBody');
  if (body) body.innerHTML = '<p class="text-slate-500 p-4 text-center">Loading live queue &amp; overnight checkpoints...</p>';
  try {
    const d = await api('/api/queue-list');
    STATE._lastQueueListData = d;
    if (Array.isArray(d.queues)) {
      STATE.queues = STATE.queues || {};
      d.queues.forEach(q => { if (q && q.jobId) STATE.queues[q.jobId] = q; });
    }
    STATE.topAdsCheckpoints = d.topAdsCheckpoints || [];
    STATE.analyzerCheckpoint = d.relaunchCheckpoint || null;
    updateQueueBadge();
    renderQueueListModalBody();
  } catch (e) {
    if (body) body.innerHTML = `<p class="text-rose-600 p-4">${esc(e.message)}</p>`;
  }
}

function renderQueueListModalBody() {
  const body = document.getElementById('queueListModalBody');
  if (!body) return;
  const d = STATE._lastQueueListData || {};
  const lim = (d.limits || (STATE.teamStatus && STATE.teamStatus.limits) || {});
  const targetPct = lim.resumeAtPct ?? 50;
  const pctLbl = document.getElementById('queueListTargetPctLabel');
  if (pctLbl) pctLbl.textContent = `≤ ${targetPct}% (configurable in Settings)`;

  const qs = Object.values(STATE.queues || {});
  const acctSnaps = (d.teamStatus && d.teamStatus.accounts) || (STATE.teamStatus && STATE.teamStatus.accounts) || {};
  const coolingAccts = Object.values(acctSnaps).filter(a => a && (a.inCooldown || a.waitingReset));
  const anaCp = d.relaunchCheckpoint || STATE.analyzerCheckpoint;
  const topCps = d.topAdsCheckpoints || STATE.topAdsCheckpoints || [];
  const staged = d.stagedPending || [];

  const blocks = [];

  if (coolingAccts.length) {
    blocks.push(`
      <div class="rounded-xl border border-amber-300 bg-amber-50/70 p-3 space-y-2">
        <div class="font-bold text-amber-900">⏳ Accounts Waiting for API Reset down to ≤ ${targetPct}%</div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
          ${coolingAccts.map(a => `
            <div class="rounded-lg bg-white border border-amber-200 px-3 py-2 flex items-center justify-between gap-2">
              <div>
                <p class="font-bold text-slate-900">${esc(a.name)} — Now <span class="text-rose-700">${a.effectivePct}%</span> (Target ≤ ${targetPct}%)</p>
                <p class="text-[10px] text-slate-500">${esc(a.lastReason || 'Rate limit reset check active every 30s')}</p>
              </div>
              <button type="button" onclick="resetAcctCooldown('${esc(a.name)}'); setTimeout(refreshQueueListModal, 400);" class="px-2 py-1 rounded bg-amber-100 hover:bg-amber-200 text-amber-900 font-bold text-[10px]">Force Ready</button>
            </div>`).join('')}
        </div>
      </div>`);
  }

  if (qs.length) {
    blocks.push(`
      <div class="space-y-2">
        <h4 class="font-bold text-slate-800">⚡ Active &amp; Recent Multi-Account Queues (${qs.length})</h4>
        ${qs.map(q => `
          <div class="rounded-xl border border-slate-200 p-3 space-y-2 bg-slate-50/60">
            <div class="flex items-center justify-between gap-2">
              <span class="font-bold text-slate-900">${esc(q.task)}${q.holder ? ` · ${esc(q.holder)}` : ''}</span>
              <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${q.finished ? 'bg-emerald-100 text-emerald-800' : 'bg-blue-100 text-blue-800'}">${q.finished ? 'Finished' : 'Running / Auto-Waiting'}</span>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              ${(q.accounts || []).map(r => {
      const pct = r.total ? Math.round((100 * r.done) / r.total) : 0;
      return `<div class="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5 space-y-1">
                  <div class="flex items-center justify-between text-[11px]">
                    <span class="font-bold">${esc(r.name)} · ${esc(r.state)}</span>
                    <span class="text-slate-600">${r.done}/${r.total} (API ${r.apiPct ?? (acctSnaps[r.name]?.effectivePct ?? 0)}%)</span>
                  </div>
                  ${r.note ? `<p class="text-[10px] text-slate-500 truncate">${esc(r.note)}</p>` : ''}
                  <div class="h-1.5 rounded bg-slate-100 overflow-hidden"><div class="h-1.5 ${r.state === 'parked' ? 'bg-amber-400' : 'bg-emerald-500'}" style="width:${pct}%"></div></div>
                </div>`;
    }).join('')}
            </div>
          </div>`).join('')}
      </div>`);
  }

  const cpRows = [];
  if (anaCp && !anaCp.completed && Array.isArray(anaCp.items) && anaCp.items.length) {
    const doneCnt = Array.isArray(anaCp.completedUids) ? anaCp.completedUids.length : 0;
    const tot = anaCp.items.length;
    cpRows.push(`
      <div class="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <p class="font-bold text-indigo-950">Analyzer Relaunch Queue (${doneCnt}/${tot} done · ${tot - doneCnt} remaining)</p>
          <p class="text-[10px] text-indigo-800">${anaCp.manualStopped ? 'Manually stopped — click Resume Now to continue.' : `Auto-Resumes automatically when account API drops ≤ ${targetPct}%`}</p>
        </div>
        <div class="flex items-center gap-1.5">
          <button type="button" onclick="resumeAnalyzerCheckpoint(); closeModal('modalQueueList');" class="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold">Resume Now</button>
          <button type="button" onclick="dismissAnalyzerCheckpoint().then(refreshQueueListModal)" class="px-2.5 py-1 rounded-lg bg-white border border-slate-300 text-slate-700 font-semibold">Dismiss</button>
        </div>
      </div>`);
  }
  topCps.forEach(cp => {
    cpRows.push(`
      <div class="rounded-xl border border-rose-200 bg-rose-50/40 p-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <p class="font-bold text-slate-900">${esc(cp.label)} (${cp.done}/${cp.total} done)</p>
          <p class="text-[10px] text-slate-600">${cp.stopped ? 'Stopped manually — click Resume Now to continue.' : `Auto-Resumes automatically when account API drops ≤ ${targetPct}%`}</p>
        </div>
        <div class="flex items-center gap-1.5">
          <button type="button" onclick="resumeTopAdsCheckpoint('${esc(cp.id)}'); closeModal('modalQueueList');" class="px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold">Resume Now</button>
          <button type="button" onclick="dismissTopAdsCheckpoint('${esc(cp.id)}').then(refreshQueueListModal)" class="px-2.5 py-1 rounded-lg bg-white border border-slate-300 text-slate-700 font-semibold">Dismiss</button>
        </div>
      </div>`);
  });
  staged.forEach(q => {
    cpRows.push(`
      <div class="rounded-xl border border-slate-200 bg-white p-2.5 flex items-center justify-between gap-2">
        <div>
          <p class="font-bold text-slate-900">${esc(q.accountName)} · ${esc(q.campName)}</p>
          <p class="text-[10px] text-slate-500">Launch Queue: ${esc(q.statusText || q.status)} (${q.completedAdsets}/${q.totalAdsets} sets)</p>
        </div>
        <span class="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold text-[10px]">${esc(q.status)}</span>
      </div>`);
  });

  if (cpRows.length) {
    blocks.push(`<div class="space-y-2"><h4 class="font-bold text-slate-800">🔄 Saved Queues &amp; Auto-Resume Checkpoints (${cpRows.length})</h4>${cpRows.join('')}</div>`);
  }

  if (!blocks.length) {
    blocks.push('<div class="p-8 text-center text-slate-400 rounded-xl border border-dashed border-slate-200">No active queues, cooling-down channels, or pending checkpoints right now.</div>');
  }
  body.innerHTML = blocks.join('');
}

// ── LAUNCH CAMPAIGNS, AD SETS & EXISTING-ADSET ADS FROM GOOGLE SHEET / CSV ───
function openSheetLaunchModal(mode = 'campaign') {
  const nextMode = mode === 'adset' ? 'adset' : (mode === 'ads' ? 'ads' : 'campaign');
  if (STATE.sheetLaunchMode && STATE.sheetLaunchMode !== nextMode) {
    STATE.sheetLaunchCampaigns = [];
  }
  STATE.sheetLaunchMode = nextMode;
  STATE.sheetLaunchCampaigns = STATE.sheetLaunchCampaigns || [];

  const titleEl = document.getElementById('sheetLaunchModalTitle');
  const subEl = document.getElementById('sheetLaunchModalSubtitle');
  const adsetBanner = document.getElementById('sheetLaunchAdsetPatternBanner');
  const copyBtn = document.getElementById('btnCopySheetLaunchTpl');
  const pastedEl = document.getElementById('sheetLaunchPastedInput');
  const btnAds = document.getElementById('btnSheetPushAdsNow');
  const btnAdset = document.getElementById('btnSheetAdsetLaunchNow');
  const btnSync = document.getElementById('btnSheetSyncExisting');
  const btnQueue = document.getElementById('btnSheetStageQueue');
  const btnLaunch = document.getElementById('btnSheetLaunchNow');

  if (nextMode === 'ads') {
    if (titleEl) titleEl.textContent = '🎬 Push Ads into Existing Ad Sets (Excel / Google Sheet)';
    if (subEl) subEl.innerHTML = 'Push additional <strong>Ad #</strong> (or next <strong>Ads</strong> from Drive) into <strong>EXISTING Ad Sets</strong>. Include <code>Product</code> (<code>AT</code>, <code>MT</code>, or <code>BOTH</code>) to choose which Drive to push from. Match by <code>Ad Set ID</code> (or <code>Campaign ID</code> + <code>Ad Set Name</code> / <code>Root</code> + <code>Language</code>). Skips ads already active; reason/note columns are ignored.';
    if (adsetBanner) {
      adsetBanner.innerHTML = '<strong>🎬 Existing Ad Set Ads Mode:</strong> Required: <code>Account</code>, <code>Ad Set ID</code> (or <code>Campaign ID</code> + <code>Ad Set Name</code> / <code>Root</code> + <code>Language</code>), <code>Product</code> (<code>AT</code> / <code>MT</code> / <code>BOTH</code>), <code>Root</code>, <code>Language</code>, <code>Ad #</code> (or <code>Ads</code> + <code>Start #</code>). Budget &amp; Bid are not needed; reason columns are ignored.';
      adsetBanner.classList.remove('hidden');
    }
    if (copyBtn) copyBtn.textContent = '📋 Copy Ads Sheet Format';
    if (pastedEl) pastedEl.placeholder = 'Account\tAd Set ID\tCampaign ID\tCampaign Name\tAd Set Name\tProduct\tRoot\tLanguage\tAd #\tAds\tStart #\tStatus\tPartnership\nMA1\t120252333182280015\t120252333182270015\tAT Uttar Pradesh state Camp  IG 18 CPT ABO\tAT SWAP Hindi Series 1\tAT\tSWAP\tHindi\t139,126,136,129\t4\t1\tACTIVE\tAuto';
    btnAds?.classList.remove('hidden');
    btnAdset?.classList.add('hidden');
    btnSync?.classList.add('hidden');
    btnQueue?.classList.add('hidden');
    btnLaunch?.classList.add('hidden');
  } else if (nextMode === 'adset') {
    if (titleEl) titleEl.textContent = '➕ Launch New Ad Sets into Existing Campaigns (Excel / Google Sheet)';
    if (subEl) subEl.innerHTML = 'Upload your <strong>Existing-Campaign Ad Set Excel</strong> or Google Sheet. Use <code>Product</code> (<code>AT</code>, <code>MT</code>, or <code>BOTH</code>). Matches <code>Campaign ID</code> (or Campaign Name), inherits <strong>ONLY State / Location</strong> from existing campaign ad sets, and uses all other settings directly from your Sheet.';
    if (adsetBanner) {
      adsetBanner.innerHTML = '<strong>➕ Existing Campaign Ad Set Mode:</strong> Required in Sheet (blank = error): <code>Account</code>, <code>Campaign ID</code> (or <code>Campaign Name</code>), <code>Budget</code>, <code>Bid Strategy</code>, <code>Bid / ROAS</code>, <code>Product</code>, <code>Root</code>, <code>Language</code>, <code>IG</code>, <code>Attribution</code>, <code>Ad #</code> / <code>Ads</code>. <strong>Location / State column removed — ONLY State &amp; Location are inherited from existing campaign ad sets</strong>.';
      adsetBanner.classList.remove('hidden');
    }
    if (copyBtn) copyBtn.textContent = '📋 Copy Ad Set Sheet Format';
    if (pastedEl) pastedEl.placeholder = 'Account\tCampaign ID\tCampaign Name\tBudget\tBid Strategy\tBid / ROAS\tProduct\tRoot\tLanguage\tAd #\tAds\tStart #\tStatus\tIG\tAttribution\tPartnership\nMA1\t120252333182270015\tAT Uttar Pradesh state Camp  IG 18 CPT ABO\t2282\tCost Cap\t70\tAT\tLT5\tHindi\t23,21,14,13,22,24,31,32\t8\t1\tACTIVE\tIG 18\t7-1-1\tAuto';
    btnAds?.classList.add('hidden');
    btnAdset?.classList.remove('hidden');
    btnSync?.classList.add('hidden');
    btnQueue?.classList.add('hidden');
    btnLaunch?.classList.add('hidden');
  } else {
    if (titleEl) titleEl.textContent = '🚀 Launch New Campaigns from Excel / Google Sheet';
    if (subEl) subEl.innerHTML = 'Upload an <strong>Excel (<code>.xlsx</code>, <code>.xls</code>, <code>.csv</code>)</strong> file from your computer, paste a Google Sheet URL (<strong>Anyone with link can view</strong>), or paste rows. Supports short codes (<code>MA1–MA4, FA1–FA5</code>) AND Meta account names (<code>Jadoo Diet</code>, <code>DBC 2</code>, <code>Dr.Bimal\'s</code>, etc.). Use <code>Product</code> column: <code>AT</code>, <code>MT</code>, or <code>BOTH</code>.';
    adsetBanner?.classList.add('hidden');
    if (copyBtn) copyBtn.textContent = '📋 Copy Campaign Sheet Format';
    if (pastedEl) pastedEl.placeholder = 'Account\tCampaign Name\tState\tProduct\tIG\tBudget Mode\tBudget\tBid Strategy\tBid / ROAS\tAttribution\tPartnership\tSource\tRoot\tLanguage\tAd #\tAds\tStart #\tStatus\tLaunch Time\nMA1\tMH | IG 16 | ABO 711 | Camp 1\tMaharashtra\tAT\tIG 16\tABO\t500\tCost Cap\t140\t7-1-1\tAuto\tdrive\tSWAP\tHindi\t1,2,4,7\t4\t1\tACTIVE\t14:30';
    btnAds?.classList.add('hidden');
    btnAdset?.classList.add('hidden');
    btnSync?.classList.remove('hidden');
    btnQueue?.classList.remove('hidden');
    btnLaunch?.classList.remove('hidden');
  }

  document.getElementById('modalSheetLaunch')?.classList.remove('hidden');
  renderSheetLaunchPreview();
}

function copySheetLaunchTemplate() {
  if (STATE.sheetLaunchMode === 'ads') {
    const header = ['Account', 'Ad Set ID', 'Campaign ID', 'Campaign Name', 'Ad Set Name', 'Product', 'Root', 'Language', 'Ad #', 'Ads', 'Start #', 'Status', 'Partnership'].join('\t');
    const row1 = ['MA1', '120252333182280015', '120252333182270015', 'AT Uttar Pradesh state Camp  IG 18 CPT ABO', 'AT SWAP Hindi Series 1', 'AT', 'SWAP', 'Hindi', '139,126,136,129', '4', '1', 'ACTIVE', 'Auto'].join('\t');
    const row2 = ['MA1', '120252333182280016', '120252333182270015', 'MT Uttar Pradesh state Camp  IG 18 CPT ABO', 'MT SWAP Hindi Series 1', 'MT', 'SWAP', 'Hindi', '', '6', '1', 'ACTIVE', 'Auto'].join('\t');
    const tpl = `${header}\n${row1}\n${row2}`;
    navigator.clipboard?.writeText(tpl).then(
      () => showToast('Copied Ads-in-Existing-AdSet Sheet Format (with Product: AT / MT / BOTH) — paste into A1!', 'success'),
      () => showToast('Columns: Account, Ad Set ID, Campaign ID, Campaign Name, Ad Set Name, Product, Root, Language, Ad #, Ads, Start #, Status, Partnership', 'info')
    );
    return;
  }
  if (STATE.sheetLaunchMode === 'adset') {
    const header = ['Account', 'Campaign ID', 'Campaign Name', 'Budget', 'Bid Strategy', 'Bid / ROAS', 'Product', 'Root', 'Language', 'Ad #', 'Ads', 'Start #', 'Status', 'IG', 'Attribution', 'Partnership'].join('\t');
    const row1 = ['MA1', '120252333182270015', 'AT Uttar Pradesh state Camp  IG 18 CPT ABO', '2282', 'Cost Cap', '70', 'AT', 'LT5', 'Hindi', '23,21,14,13,22,24,31,32', '8', '1', 'ACTIVE', 'IG 18', '7-1-1', 'Auto'].join('\t');
    const row2 = ['MA1', '120252333182270015', 'MT Uttar Pradesh state Camp  IG 18 CPT ABO', '2282', 'Cost Cap', '70', 'MT', 'SWAP', 'Hindi', '139,126,136,129,153,150', '6', '1', 'ACTIVE', 'IG 18', '7-1-1', 'Auto'].join('\t');
    const tpl = `${header}\n${row1}\n${row2}`;
    navigator.clipboard?.writeText(tpl).then(
      () => showToast('Copied Ad Set Sheet Format (State/Location removed — inherited from campaign; all other fields required in Sheet)!', 'success'),
      () => showToast('Columns: Account, Campaign ID, Campaign Name, Budget, Bid Strategy, Bid / ROAS, Product, Root, Language, Ad #, Ads, Start #, Status, IG, Attribution, Partnership', 'info')
    );
    return;
  }
  const header = ['Account', 'Campaign Name', 'State', 'Product', 'IG', 'Budget Mode', 'Budget', 'Bid Strategy', 'Bid / ROAS', 'Attribution', 'Partnership', 'Source', 'Root', 'Language', 'Ad #', 'Ads', 'Start #', 'Status', 'Launch Time'].join('\t');
  const row1 = ['MA1', 'MH | IG 16 | ABO 711 | Camp 1', 'Maharashtra', 'AT', 'IG 16', 'ABO', '500', 'Cost Cap', '140', '7-1-1', 'Auto', 'drive', 'SWAP', 'Hindi', '1,2,4,7', '4', '1', 'ACTIVE', '14:30'].join('\t');
  const row2 = ['MA1', 'MH | IG 16 | ABO 711 | Camp 1', 'Maharashtra', 'MT', 'IG 16', 'ABO', '500', 'Cost Cap', '140', '7-1-1', 'Auto', 'drive', 'DR 1ST', 'Marathi', '', '6', '1', 'ACTIVE', '14:30'].join('\t');
  const tpl = `${header}\n${row1}\n${row2}`;
  navigator.clipboard?.writeText(tpl).then(
    () => showToast('Copied Campaign Sheet Format (Product: AT / MT / BOTH, with Launch Time 24h) — paste into A1 of your Google Sheet!', 'success'),
    () => showToast('Use columns: Account, Campaign Name, State, Product, IG, Budget Mode, Budget, Bid Strategy, Bid / ROAS, Attribution, Partnership, Source, Root, Language, Ad #, Ads, Start #, Status, Launch Time', 'info')
  );
}

async function handleSheetLaunchFileUpload(inputEl) {
  const file = inputEl && inputEl.files && inputEl.files[0];
  if (!file) return;
  try {
    const parsed = await readSpreadsheetFileClient(file);
    STATE.sheetLaunchUpload = parsed;
    const lbl = document.getElementById('sheetLaunchFileLabel');
    const clr = document.getElementById('btnClearSheetLaunchFile');
    const tabSel = document.getElementById('sheetLaunchTabSelect');
    const tabs = parsed.tabNames || [];
    if (lbl) lbl.textContent = `Loaded: ${parsed.fileName}`;
    if (clr) clr.classList.remove('hidden');
    if (tabSel) {
      if (tabs.length > 1) {
        tabSel.innerHTML = `<option value="__ALL__" selected>All Account Tabs (${tabs.length} sheets)</option>`
          + tabs.map(t => `<option value="${esc(t)}">${esc(t)}</option>`).join('');
        tabSel.classList.remove('hidden');
      } else {
        tabSel.classList.add('hidden');
      }
    }
    await previewSheetLaunchRows();
  } catch (e) {
    showErrorBanner(`Failed to read Excel file: ${e.message}`);
  }
}

function clearSheetLaunchFile() {
  STATE.sheetLaunchUpload = null;
  const inp = document.getElementById('sheetLaunchFile');
  if (inp) inp.value = '';
  const lbl = document.getElementById('sheetLaunchFileLabel');
  if (lbl) lbl.textContent = 'No Excel file selected';
  document.getElementById('btnClearSheetLaunchFile')?.classList.add('hidden');
  document.getElementById('sheetLaunchTabSelect')?.classList.add('hidden');
}

async function previewSheetLaunchRows() {
  const sheetUrl = document.getElementById('sheetLaunchUrlInput')?.value.trim() || '';
  const pastedText = document.getElementById('sheetLaunchPastedInput')?.value.trim() || '';
  const upload = STATE.sheetLaunchUpload || null;
  const selectedTab = document.getElementById('sheetLaunchTabSelect')?.value || '';
  if (!upload && !sheetUrl && !pastedText) return showErrorBanner('Upload an Excel / CSV file, paste a Google Sheet URL, or paste rows first.');
  await withBusyAction('sheet_launch_preview', 'Reading Launch Sheet...', 'Parsing campaigns, ad sets, roots, and Drive/Top Ads settings.', 'btnSheetLaunchPreview', async () => {
    try {
      const mode = STATE.sheetLaunchMode || 'campaign';
      const payload = upload
        ? { sheets: upload.sheets || null, xlsxBase64: upload.xlsxBase64 || '', pastedText: upload.pastedText || pastedText, selectedTab, mode }
        : { sheetUrl, pastedText, mode };
      const res = await api('/api/launch/sheet-preview', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      STATE.sheetLaunchTitle = res.sheetTitle || (upload ? (upload.fileName || 'Excel / CSV') : (sheetUrl ? 'Google Sheet' : 'Pasted Rows'));
      STATE.sheetLaunchUrl = sheetUrl || '';
      STATE.sheetLaunchCampaigns = (res.campaigns || []).map(c => ({ ...c, selected: true }));
      populateSheetLaunchAcctFilter();
      const alertsEl = document.getElementById('sheetLaunchAlerts');
      if (alertsEl) {
        const lines = [
          ...(res.rowErrors || []).map(e => `<div class="text-rose-700 font-semibold">❌ ${esc(e)}</div>`),
          ...(res.warnings || []).map(w => `<div class="text-amber-800 font-semibold">⚠️ ${esc(w)}</div>`)
        ];
        if (lines.length) {
          alertsEl.innerHTML = lines.join('');
          alertsEl.className = `rounded-xl border p-3 text-[11px] space-y-1 ${(res.rowErrors || []).length ? 'border-rose-200 bg-rose-50/70' : 'border-amber-200 bg-amber-50/70'}`;
          alertsEl.classList.remove('hidden');
        } else {
          alertsEl.classList.add('hidden');
        }
      }
      renderSheetLaunchPreview();
      showToast(`Parsed ${res.totalCampaigns || 0} campaign(s) & ${res.totalAdSets || 0} ad set(s) from "${res.sheetTitle || 'Sheet'}".`, res.totalCampaigns ? 'success' : 'warn');
    } catch (e) { showErrorBanner(e.message); }
  });
}

function populateSheetLaunchAcctFilter() {
  const sel = document.getElementById('sheetLaunchAcctFilter');
  if (!sel) return;
  const list = STATE.sheetLaunchCampaigns || [];
  const counts = new Map();
  list.forEach(c => {
    const a = String(c.accountName || '').toUpperCase() || 'OTHER';
    const prev = counts.get(a) || { camps: 0, sets: 0 };
    prev.camps++;
    prev.sets += (c.adsets && c.adsets.length) || 0;
    counts.set(a, prev);
  });
  const totalSets = list.reduce((s, c) => s + ((c.adsets && c.adsets.length) || 0), 0);
  sel.innerHTML = `<option value="ALL">All Accounts (${list.length} camps · ${totalSets} sets)</option>` +
    Array.from(counts.entries()).map(([a, st]) => `<option value="${esc(a)}">${esc(a)} (${st.camps} camps · ${st.sets} sets)</option>`).join('');
  sel.value = 'ALL';
}

function getVisibleSheetLaunchEntries() {
  const list = STATE.sheetLaunchCampaigns || [];
  const acctFilter = String(document.getElementById('sheetLaunchAcctFilter')?.value || 'ALL').toUpperCase();
  const entries = [];
  list.forEach((c, idx) => {
    if (acctFilter !== 'ALL' && String(c.accountName || '').toUpperCase() !== acctFilter) return;
    entries.push({ c, idx });
  });
  return { list, acctFilter, entries };
}

function renderSheetLaunchPreview() {
  const { list, acctFilter, entries } = getVisibleSheetLaunchEntries();
  const body = document.getElementById('sheetLaunchPreviewBody');
  const pill = document.getElementById('sheetLaunchSummaryPill');
  const selEl = document.getElementById('sheetLaunchSelCount');
  const master = document.getElementById('sheetLaunchMasterChk');
  const onlyBtn = document.getElementById('btnSheetSelectOnlyFiltered');
  if (onlyBtn) {
    onlyBtn.classList.toggle('hidden', acctFilter === 'ALL' || !list.length);
    if (acctFilter !== 'ALL') onlyBtn.textContent = `Select Only ${acctFilter} (${entries.length})`;
  }
  const selectedRows = list.filter(c => c.selected);
  const selCount = selectedRows.length;
  const selSets = selectedRows.reduce((s, c) => s + ((c.adsets && c.adsets.length) || 0), 0);
  const totalSets = list.reduce((s, c) => s + ((c.adsets && c.adsets.length) || 0), 0);
  const visSelected = entries.filter(e => e.c.selected).length;
  if (pill) pill.textContent = list.length ? `${list.length} Campaign(s) · ${totalSets} Ad Set(s)${acctFilter !== 'ALL' ? ` · Showing ${entries.length} (${acctFilter})` : ''}` : 'Paste a Google Sheet URL or rows and click Preview Sheet';
  if (selEl) selEl.textContent = `${selCount} of ${list.length} campaign(s) selected (${selSets} set(s))`;
  if (master) master.checked = entries.length > 0 && visSelected === entries.length;
  if (!body) return;
  if (!list.length) {
    body.innerHTML = '<tr><td colspan="7" class="p-6 text-center text-slate-400">No valid campaigns loaded yet.</td></tr>';
    return;
  }
  if (!entries.length) {
    body.innerHTML = `<tr><td colspan="7" class="p-6 text-center text-slate-400">No campaigns for ${esc(acctFilter)}.</td></tr>`;
    return;
  }
  const stOverride = document.getElementById('sheetLaunchStatusOverride')?.value || 'SHEET';
  const rawTimeOv = (document.getElementById('sheetLaunchScheduleTime')?.value || '').trim();
  const ovTimeParsed = rawTimeOv ? parse24hTimeClient(rawTimeOv) : null;
  body.innerHTML = entries.map(({ c, idx }) => {
    const effStatus = stOverride === 'SHEET' ? (c.launchStatus || 'ACTIVE') : stOverride;
    const effTimer = (ovTimeParsed && !ovTimeParsed.error) ? ovTimeParsed.scheduledDisplay : (c.scheduledDisplay || '');
    const bidInfo = c.bidStrategy === 'ROAS'
      ? `ROAS ${c.minRoas || 0}x`
      : (c.bidStrategy === 'Highest Volume' ? 'Highest Volume' : `${c.bidStrategy} ₹${c.bid || 0}`);
    const setsTxt = (c.adsets || []).map(a => {
      const nums = Array.isArray(a.driveAdNumbers) && a.driveAdNumbers.length
        ? `#${a.driveAdNumbers.join(',')}`
        : `${a.adsCount}ads (from #${a.driveStartNum || 1})`;
      return `${formatProdLabel(a.product || c.product)} | ${a.offer}${a.lang ? `/${a.lang}` : ''} [${a.mediaSource}, ${nums}]`;
    }).join(' · ');
    const isAdsetMode = STATE.sheetLaunchMode === 'adset';
    const isAdsMode = STATE.sheetLaunchMode === 'ads';
    const stateTxt = isAdsMode ? 'Existing Ad Set' : (isAdsetMode ? 'Inherit (Existing Camp Location)' : locNameLabel(c.state));
    const igTxt = isAdsMode ? (c.adsetId ? `AdSet ID: ${c.adsetId}` : 'Match by Name / Root+Lang') : c.ig;
    return `
    <tr class="hover:bg-slate-50/70">
      <td class="p-2.5"><input type="checkbox" ${c.selected ? 'checked' : ''} onchange="toggleSheetLaunchRow(${idx}, this.checked)" /></td>
      <td class="p-2.5 font-bold text-slate-900">${esc(c.accountName)}</td>
      <td class="p-2.5 font-bold text-slate-900 max-w-[220px]" title="${esc(c.campName)}"><div class="truncate">${esc(c.campName)}</div>${c.campaignId ? `<div class="text-[10px] font-mono font-normal text-indigo-600">Camp ID: ${esc(c.campaignId)}</div>` : ''}${c.adsetId ? `<div class="text-[10px] font-mono font-normal text-emerald-700">AdSet ID: ${esc(c.adsetId)}</div>` : ''}</td>
      <td class="p-2.5">
        <div class="font-semibold ${(isAdsetMode && c.stateBlank) || isAdsMode ? 'text-amber-700' : 'text-indigo-700'}">${esc(stateTxt)}${c.excludeState ? ` <span class="text-rose-600">(excl ${esc(c.excludeState)})</span>` : ''}</div>
        <div class="text-[11px] ${isAdsetMode && c.igBlank ? 'text-amber-700 font-semibold' : 'text-slate-500'}">${esc(igTxt)}</div>
      </td>
      <td class="p-2.5 whitespace-nowrap">
        <div class="font-semibold text-slate-800">${isAdsMode ? 'Existing Ad Set (No budget/bid change)' : `${esc(c.budgetMode)} ₹${c.budget} · ${esc(bidInfo)}`}</div>
        <div class="text-[11px] text-slate-500">${isAdsMode ? `Partner ${esc(c.partnership)}` : `${esc(c.attribution)} · Partner ${esc(c.partnership)}`}</div>
      </td>
      <td class="p-2.5 max-w-[260px]">
        <span class="font-bold text-slate-700">${(c.adsets || []).length} set(s):</span>
        <span class="text-[11px] text-slate-600">${esc(setsTxt)}</span>
      </td>
      <td class="p-2.5"><span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${effStatus === 'ACTIVE' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}">${esc(effStatus)}</span>${effTimer ? `<div class="mt-1 text-[10px] font-bold text-indigo-700">⏰ ${esc(effTimer)}</div>` : ''}</td>
    </tr>`;
  }).join('');
}

function toggleSheetLaunchRow(idx, checked) {
  const c = (STATE.sheetLaunchCampaigns || [])[idx];
  if (c) c.selected = !!checked;
  renderSheetLaunchPreview();
}

function toggleAllSheetLaunchRows(checked) {
  const { entries } = getVisibleSheetLaunchEntries();
  entries.forEach(({ c }) => { c.selected = !!checked; });
  renderSheetLaunchPreview();
}

function selectOnlyFilteredSheetRows() {
  const { list, acctFilter } = getVisibleSheetLaunchEntries();
  list.forEach(c => {
    c.selected = acctFilter === 'ALL' ? true : (String(c.accountName || '').toUpperCase() === acctFilter);
  });
  renderSheetLaunchPreview();
}

async function commitSheetLaunch(mode = 'queue') {
  const selected = (STATE.sheetLaunchCampaigns || []).filter(c => c.selected);
  if (!selected.length) return showErrorBanner('Select at least one campaign from the Sheet preview.');
  const stOverride = document.getElementById('sheetLaunchStatusOverride')?.value || 'SHEET';
  const rawTimeOv = (document.getElementById('sheetLaunchScheduleTime')?.value || '').trim();
  const ovTimeParsed = rawTimeOv ? parse24hTimeClient(rawTimeOv) : null;
  if (ovTimeParsed && ovTimeParsed.error) return showErrorBanner(ovTimeParsed.error);
  const baseTs = Date.now().toString(36);
  const sheetMetaTitle = STATE.sheetLaunchTitle || 'Sheet';
  const sheetMetaUrl = STATE.sheetLaunchUrl || '';
  const itemsToStage = selected.map((c, idx) => {
    const sched = (ovTimeParsed && !ovTimeParsed.error)
      ? ovTimeParsed
      : (c.scheduledAt ? { scheduledAt: c.scheduledAt, scheduledDateIst: c.scheduledDateIst || '', scheduledTimeIst: c.scheduledTimeIst || '', scheduledDisplay: c.scheduledDisplay || '' } : null);
    return {
      ...c,
      source: 'sheet',
      sheetTitle: sheetMetaTitle,
      sheetUrl: sheetMetaUrl,
      uid: `q_${baseTs}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      selected: true,
      status: 'draft',
      statusText: (mode !== 'launch' && sched) ? `Scheduled ⏰ ${sched.scheduledDisplay}` : 'Draft (Sheet)',
      scheduledAt: (mode !== 'launch' && sched) ? sched.scheduledAt : null,
      scheduledDateIst: (mode !== 'launch' && sched) ? sched.scheduledDateIst : '',
      scheduledTimeIst: (mode !== 'launch' && sched) ? sched.scheduledTimeIst : '',
      scheduledDisplay: (mode !== 'launch' && sched) ? sched.scheduledDisplay : '',
      launchStatus: stOverride === 'SHEET' ? (c.launchStatus || 'ACTIVE') : stOverride
    };
  });

  const isAdsPush = mode === 'ads_existing';
  const isSyncLike = mode === 'sync' || mode === 'adset_existing';
  const existingOnly = mode === 'adset_existing';
  const btnId = isAdsPush ? 'btnSheetPushAdsNow' : (mode === 'launch' ? 'btnSheetLaunchNow' : (mode === 'adset_existing' ? 'btnSheetAdsetLaunchNow' : (mode === 'sync' ? 'btnSheetSyncExisting' : 'btnSheetStageQueue')));
  const busyTitle = isAdsPush
    ? `Pushing Ads into ${itemsToStage.length} Existing Ad Set Group(s)...`
    : (isSyncLike
      ? `${existingOnly ? 'Launching Ad Sets in Existing' : 'Syncing / Fixing'} ${itemsToStage.length} Campaign(s)...`
      : (mode === 'launch' ? `Launching ${itemsToStage.length} Sheet Campaign(s)...` : `Adding ${itemsToStage.length} Sheet Campaign(s) to Queue...`));
  await withBusyAction('sheet_launch_commit', busyTitle, isAdsPush ? 'Pushing Ad # / Drive creatives directly into existing Ad Sets (skipping already-active ads)...' : (isSyncLike ? 'Matching Campaign IDs, copying live/paused ad set IG/Geo/Attribution & pushing Ad # with Sheet Bid/Budget...' : 'Staging campaigns and starting Meta launch pipeline...'), btnId, async () => {
    try {
      if (isAdsPush) {
        closeModal('modalSheetLaunch');
        const chosenStatus = stOverride === 'SHEET' ? (itemsToStage[0].launchStatus || 'ACTIVE') : stOverride;
        showLiveBanner(8, `Pushing Ads into existing Ad Sets (${itemsToStage.length} group(s))...`);
        await api('/api/launch/sheet-push-ads', {
          method: 'POST',
          body: JSON.stringify({ campaigns: itemsToStage, launchStatus: chosenStatus, sheetTitle: sheetMetaTitle, sheetUrl: sheetMetaUrl })
        });
        showToast(`Started Sheet Ads Push for ${itemsToStage.length} group(s)! Check Live Logs for progress.`, 'success');
        return;
      }
      if (isSyncLike) {
        closeModal('modalSheetLaunch');
        const chosenStatus = stOverride === 'SHEET' ? (itemsToStage[0].launchStatus || 'ACTIVE') : stOverride;
        showLiveBanner(8, `${existingOnly ? 'Launching Ad Sets in' : 'Syncing / Fixing'} ${itemsToStage.length} existing campaign(s)...`);
        await api('/api/launch/sheet-sync', {
          method: 'POST',
          body: JSON.stringify({ campaigns: itemsToStage, launchStatus: chosenStatus, existingOnly, sheetTitle: sheetMetaTitle, sheetUrl: sheetMetaUrl })
        });
        showToast(`Started ${existingOnly ? 'Existing-Campaign Ad Set Launch' : 'Sheet Sync / Fix'} for ${itemsToStage.length} campaign(s)! Check Live Logs for progress.`, 'success');
        return;
      }
      const orderedItems = itemsToStage.slice().reverse();
      const batchRes = await api('/api/queue/batch', { method: 'POST', body: JSON.stringify({ items: orderedItems }) });
      if (typeof window.applyQueueDeltaToState === 'function') window.applyQueueDeltaToState(batchRes);
      else if (batchRes && batchRes.stagedQueue) STATE.queue = batchRes.stagedQueue;
      closeModal('modalSheetLaunch');

      if (mode === 'launch') {
        const newUids = new Set(itemsToStage.map(x => String(x.uid)));
        (STATE.queue || []).forEach(q => { q.selected = newUids.has(String(q.uid)); });
        renderQueue();
        const chosenStatus = stOverride === 'SHEET' ? (itemsToStage[0].launchStatus || 'ACTIVE') : stOverride;
        showLiveBanner(8, `Starting Sheet Launch for ${itemsToStage.length} campaign(s)...`);
        await api('/api/launch', {
          method: 'POST',
          body: JSON.stringify({ items: itemsToStage, launchStatus: chosenStatus })
        });
        showToast(`Launching ${itemsToStage.length} campaign(s) from Google Sheet!`, 'success');
      } else {
        renderQueue();
        showToast(`Added ${itemsToStage.length} campaign(s) from Sheet to Staging Queue!`, 'success');
      }
    } catch (e) {
      hideLiveBanner();
      showErrorBanner(e.message);
    }
  });
}

function openSheetLaunchLogsTab() {
  try { localStorage.setItem('actlog_cat', 'sheet_launch'); } catch {}
  closeModal('modalSheetLaunch');
  switchMode('logs');
  if (typeof selectActivityLogCat === 'function') selectActivityLogCat('sheet_launch');
}

// ══════════════════════════════════════════════════════════════════════════════
// GLOBAL DASHBOARD CLICK & CHANGE AUDIT TRACKER (BATСHED BEACON TO /api/audit/log)
// ══════════════════════════════════════════════════════════════════════════════
(function initDashboardAuditTracker() {
  const AUDIT_ENDPOINT = '/api/audit/log';
  const SENSITIVE_FIELD_RE = /pass|pin|secret|token|smtp/i;
  const beforeCache = new WeakMap();
  const queue = [];
  let flushTimer = null;

  function safeText(s, max = 90) {
    const clean = String(s || '').replace(/\s+/g, ' ').trim();
    return clean.length > max ? `${clean.slice(0, max - 3)}...` : clean;
  }

  function isSensitiveInput(el) {
    if (!el) return false;
    if ((el.type || '').toLowerCase() === 'password') return true;
    const key = `${el.id || ''} ${el.name || ''} ${el.placeholder || ''}`;
    return SENSITIVE_FIELD_RE.test(key);
  }

  function readElementValue(el) {
    if (!el) return '';
    if (isSensitiveInput(el)) return '[REDACTED]';
    const tag = (el.tagName || '').toUpperCase();
    const type = (el.type || '').toLowerCase();
    if (type === 'checkbox' || type === 'radio') return el.checked ? 'checked' : 'unchecked';
    if (tag === 'SELECT' && el.selectedOptions && el.selectedOptions.length) {
      const labels = Array.from(el.selectedOptions).map(o => safeText(o.textContent || o.value, 50));
      return safeText(labels.join(', '), 160);
    }
    return safeText(el.value, 160);
  }

  function labelForElement(el) {
    if (!el) return '';
    const tag = (el.tagName || '').toLowerCase();
    const idPart = el.id ? `#${el.id}` : '';
    const explicit = el.getAttribute('aria-label') || el.getAttribute('title') || '';
    if (explicit) return safeText(`${explicit}${idPart ? ` (${idPart})` : ''}`, 140);
    if (tag === 'input' || tag === 'select' || tag === 'textarea') {
      const lbl = el.closest('label')?.textContent || '';
      const nm = lbl ? safeText(lbl, 60) : (el.placeholder ? safeText(el.placeholder, 50) : (el.id || el.name || tag));
      return safeText(`${tag.toUpperCase()}: ${nm}${idPart ? ` (${idPart})` : ''}`, 140);
    }
    const txt = safeText(el.innerText || el.textContent || '', 80);
    return safeText(`${txt || tag}${idPart ? ` (${idPart})` : ''}`, 140);
  }

  function rowContextForElement(el) {
    if (!el || !el.closest) return '';
    const tr = el.closest('tr');
    if (tr) {
      const cells = Array.from(tr.querySelectorAll('td')).slice(0, 3).map(td => safeText(td.innerText, 45)).filter(Boolean);
      if (cells.length) return safeText(cells.join(' · '), 140);
    }
    const modal = el.closest('[id^="modal"]');
    if (modal && modal.id) return modal.id;
    return '';
  }

  function enqueue(ev) {
    if (typeof STATE === 'undefined' || !STATE.user) return;
    queue.push({
      tsMs: Date.now(),
      tabMode: (typeof STATE !== 'undefined' && STATE.activeMode) || '',
      pathRoute: window.location.pathname + window.location.hash,
      ...ev
    });
    if (queue.length >= 15) flush(false);
    else if (!flushTimer) flushTimer = setTimeout(() => flush(false), 2500);
  }

  function flush(useBeacon = false) {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    if (!queue.length) return;
    const batch = queue.splice(0, 50);
    const body = JSON.stringify({ events: batch });
    try {
      if (useBeacon && navigator.sendBeacon) {
        navigator.sendBeacon(AUDIT_ENDPOINT, new Blob([body], { type: 'application/json' }));
        return;
      }
      fetch(AUDIT_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: true
      }).catch(() => {});
    } catch {}
  }

  document.addEventListener('focusin', (e) => {
    const el = e.target;
    if (!el || !el.tagName) return;
    if (/^(INPUT|SELECT|TEXTAREA)$/i.test(el.tagName)) {
      beforeCache.set(el, readElementValue(el));
    }
  }, true);

  document.addEventListener('change', (e) => {
    const el = e.target;
    if (!el || !el.tagName) return;
    const afterVal = readElementValue(el);
    const beforeVal = beforeCache.has(el) ? beforeCache.get(el) : '';
    beforeCache.set(el, afterVal);
    enqueue({
      source: 'UI Change',
      eventType: 'ui_change',
      elementOrAction: labelForElement(el),
      targetOrAccount: rowContextForElement(el),
      beforeVal,
      afterVal,
      status: 'OK'
    });
  }, true);

  document.addEventListener('click', (e) => {
    const target = e.target && e.target.closest
      ? e.target.closest('button, a, [role="button"], [onclick], summary, input[type="checkbox"], input[type="radio"]')
      : null;
    if (!target) return;
    if (target.tagName === 'INPUT') return; // handled by change listener cleanly
    const extra = target.getAttribute('onclick') || target.getAttribute('href') || '';
    enqueue({
      source: 'UI Click',
      eventType: 'ui_click',
      elementOrAction: labelForElement(target),
      targetOrAccount: rowContextForElement(target),
      afterVal: target.getAttribute('href') ? safeText(target.getAttribute('href'), 100) : '',
      status: 'OK',
      details: extra ? safeText(extra, 140) : ''
    });
  }, true);

  window.addEventListener('pagehide', () => flush(true));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush(true);
  });

  window.addEventListener('DOMContentLoaded', () => {
    if (typeof window.switchMode === 'function' && !window.switchMode._auditWrapped) {
      const origSwitchMode = window.switchMode;
      window.switchMode = function wrappedSwitchMode(mode, ...rest) {
        const prev = (typeof STATE !== 'undefined' && STATE.activeMode) || '';
        const res = origSwitchMode.apply(this, [mode, ...rest]);
        if (mode && mode !== prev) {
          enqueue({
            source: 'Tab Switch',
            eventType: 'tab_view',
            elementOrAction: `Switch Tab -> ${mode}`,
            beforeVal: prev,
            afterVal: String(mode),
            status: 'OK'
          });
        }
        return res;
      };
      window.switchMode._auditWrapped = true;
    }
  });
})();

// ══════════════════════════════════════════════════════════════════════════
// META ADS POSTGRES DB PERFORMANCE & STREAMING CSV EXPORT
// ══════════════════════════════════════════════════════════════════════════
const DB_PERF_STATE = {
  initialized: false,
  configured: null,
  connected: false,
  coverage: [],
  lastPayload: null,
  rows: []
};

function dbTodayIstYmd(deltaDays = 0) {
  const dt = new Date(Date.now() + 5.5 * 3600 * 1000 + deltaDays * 86400 * 1000);
  return dt.toISOString().slice(0, 10);
}

function setDbQuickRange(daysBack, singleDay = false) {
  const fromEl = document.getElementById('dbFromDate');
  const toEl = document.getElementById('dbToDate');
  if (!fromEl || !toEl) return;
  if (singleDay) {
    const d = dbTodayIstYmd(-daysBack);
    fromEl.value = d;
    toEl.value = d;
  } else {
    toEl.value = dbTodayIstYmd(-1);
    fromEl.value = dbTodayIstYmd(-Math.max(1, daysBack));
  }
}

function renderDbCoverageStrip(statusRes) {
  const badge = document.getElementById('dbStatusBadge');
  const strip = document.getElementById('dbCoverageStrip');
  const cov = (statusRes && statusRes.coverage) || [];
  DB_PERF_STATE.coverage = cov;
  if (badge) {
    if (!statusRes || !statusRes.configured) {
      badge.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200';
      badge.textContent = 'DB Env Not Loaded';
    } else if (statusRes.connected) {
      badge.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200';
      badge.textContent = 'Connected (studio_ro)';
    } else {
      badge.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-rose-50 text-rose-700 border border-rose-200';
      badge.textContent = 'DB Unreachable';
    }
  }
  if (!strip) return;
  if (!statusRes || !statusRes.configured || !statusRes.connected) {
    strip.innerHTML = `<span class="text-rose-700 font-semibold">${esc((statusRes && statusRes.reason) || 'PostgreSQL connection unavailable on this environment.')}</span>`;
    return;
  }
  if (!cov.length) {
    strip.innerHTML = '<span class="text-slate-500">No coverage rows reported by <code class="font-mono">shared.v_coverage</code>.</span>';
    return;
  }
  strip.innerHTML = '<span class="font-bold text-slate-700 mr-1">Coverage:</span>' + cov.map(c =>
    `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white border border-slate-200 text-slate-700">
      <strong class="font-mono text-cyan-800">${esc(c.grain)}</strong>
      <span>${esc(c.earliest_date || '?')} → ${esc(c.latest_date || '?')}</span>
      <span class="text-slate-400">(${Number(c.days_present || 0)}d)</span>
    </span>`
  ).join('');
}

async function initDbPerfView(force = false) {
  const fromEl = document.getElementById('dbFromDate');
  const toEl = document.getElementById('dbToDate');
  if (fromEl && !fromEl.value) fromEl.value = dbTodayIstYmd(-7);
  if (toEl && !toEl.value) toEl.value = dbTodayIstYmd(-1);
  if (DB_PERF_STATE.initialized && !force) return;
  try {
    const res = await api('/api/db/status');
    DB_PERF_STATE.initialized = true;
    DB_PERF_STATE.configured = !!res.configured;
    DB_PERF_STATE.connected = !!res.connected;
    renderDbCoverageStrip(res);
    if (res.connected && !DB_PERF_STATE.lastPayload) {
      await loadDbPerformance();
    }
  } catch (e) {
    renderDbCoverageStrip({ configured: false, connected: false, reason: e.message, coverage: [] });
  }
}

async function loadDbPerformance() {
  const level = document.getElementById('dbLevel')?.value || 'adset';
  const from = document.getElementById('dbFromDate')?.value || '';
  const to = document.getElementById('dbToDate')?.value || '';
  const acctList = window.AcctMulti ? AcctMulti.list('dbAcctFilter') : ['ALL'];
  const accounts = acctList.includes('ALL') ? 'ALL' : acctList;
  const warnEl = document.getElementById('dbWarningBanner');
  const btn = document.getElementById('btnLoadDbPerf');
  if (btn) { btn.disabled = true; btn.classList.add('opacity-60'); }
  try {
    const res = await api('/api/db/performance', {
      method: 'POST',
      body: JSON.stringify({ level, from, to, accounts })
    });
    DB_PERF_STATE.lastPayload = res;
    DB_PERF_STATE.rows = Array.isArray(res.rows) ? res.rows : [];
    if (res.coverage && Array.isArray(res.coverage.all)) {
      renderDbCoverageStrip({ configured: true, connected: true, coverage: res.coverage.all });
    }
    if (warnEl) {
      const msgs = Array.isArray(res.warnings) ? res.warnings : [];
      if (msgs.length) {
        warnEl.innerHTML = msgs.map(m => `<div>⚠️ ${esc(m)}</div>`).join('');
        warnEl.classList.remove('hidden');
      } else {
        warnEl.classList.add('hidden');
        warnEl.innerHTML = '';
      }
    }
    renderDbPerfTable();
  } catch (e) {
    if (warnEl) {
      warnEl.innerHTML = `<div>❌ ${esc(e.message)}</div>`;
      warnEl.classList.remove('hidden');
    } else {
      showErrorBanner(e.message);
    }
  } finally {
    if (btn) { btn.disabled = false; btn.classList.remove('opacity-60'); }
  }
}

function getFilteredSortedDbRows() {
  const q = String(document.getElementById('dbSearchInput')?.value || '').trim();
  const exc = String(document.getElementById('dbExcludeInput')?.value || '').trim();
  const sortBy = document.getElementById('dbSortSelect')?.value || 'spend_gst';
  const rows = (DB_PERF_STATE.rows || []).filter(r => {
    const hay = [r.account, r.campaign_name, r.campaign_id, r.adset_name, r.adset_id, r.ad_name, r.ad_id];
    if (exc && matchesMultiSearch(exc, hay)) return false;
    if (q && !matchesMultiSearch(q, hay)) return false;
    return true;
  });
  rows.sort((a, b) => {
    if (sortBy === 'real_orders') return (b.real_orders - a.real_orders) || (b.spend_gst - a.spend_gst);
    if (sortBy === 'units') return (b.units - a.units) || (b.spend_gst - a.spend_gst);
    if (sortBy === 'revenue') return (b.revenue - a.revenue) || (b.spend_gst - a.spend_gst);
    if (sortBy === 'cost_per_order_asc') {
      const av = a.cost_per_order === null ? 999999999 : a.cost_per_order;
      const bv = b.cost_per_order === null ? 999999999 : b.cost_per_order;
      return av - bv;
    }
    if (sortBy === 'cost_per_order_desc') {
      const av = a.cost_per_order === null ? -1 : a.cost_per_order;
      const bv = b.cost_per_order === null ? -1 : b.cost_per_order;
      return bv - av;
    }
    return (b.spend_gst - a.spend_gst) || (b.real_orders - a.real_orders);
  });
  return rows;
}

function fmtInr(v, decimals = 0) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
  return '₹' + Number(v).toLocaleString('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function renderDbPerfTable() {
  const payload = DB_PERF_STATE.lastPayload;
  const level = (payload && payload.level) || (document.getElementById('dbLevel')?.value || 'adset');
  const rows = getFilteredSortedDbRows();
  const cardsEl = document.getElementById('dbTotalsCards');
  const thead = document.getElementById('dbPerfThead');
  const tbody = document.getElementById('dbPerfTbody');
  const sumEl = document.getElementById('dbTableSummary');

  const tot = rows.reduce((a, r) => {
    a.spend_ex += Number(r.spend_ex_gst || 0);
    a.spend_gst += Number(r.spend_gst || 0);
    a.orders += Number(r.real_orders || 0);
    a.units += Number(r.units || 0);
    a.revenue += Number(r.revenue || 0);
    a.meta_p += Number(r.meta_purchases || 0);
    return a;
  }, { spend_ex: 0, spend_gst: 0, orders: 0, units: 0, revenue: 0, meta_p: 0 });
  const cpo = tot.orders > 0 ? tot.spend_gst / tot.orders : null;
  const cpu = tot.units > 0 ? tot.spend_gst / tot.units : null;

  if (cardsEl) {
    cardsEl.innerHTML = `
      <div class="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-sm">
        <div class="text-[11px] font-bold text-slate-500 uppercase">Spend (Incl. 18% GST)</div>
        <div class="text-xl font-extrabold text-slate-900 mt-1">${fmtInr(tot.spend_gst, 0)}</div>
        <div class="text-[11px] text-slate-500 mt-0.5">Ex-GST: ${fmtInr(tot.spend_ex, 0)}</div>
      </div>
      <div class="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-sm">
        <div class="text-[11px] font-bold text-slate-500 uppercase">Real Shopify Orders</div>
        <div class="text-xl font-extrabold text-emerald-700 mt-1">${tot.orders.toLocaleString('en-IN')}</div>
        <div class="text-[11px] text-slate-500 mt-0.5">Meta Pixel Purchases: ${tot.meta_p.toLocaleString('en-IN')}</div>
      </div>
      <div class="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-sm">
        <div class="text-[11px] font-bold text-slate-500 uppercase">Units Sold &amp; Revenue</div>
        <div class="text-xl font-extrabold text-indigo-700 mt-1">${tot.units.toLocaleString('en-IN')} units</div>
        <div class="text-[11px] text-slate-500 mt-0.5">Revenue: ${fmtInr(tot.revenue, 0)}</div>
      </div>
      <div class="bg-white rounded-2xl border border-slate-200 p-3.5 shadow-sm">
        <div class="text-[11px] font-bold text-slate-500 uppercase">Cost / Order (Incl. GST)</div>
        <div class="text-xl font-extrabold text-cyan-700 mt-1">${cpo === null ? '—' : fmtInr(cpo, 0)}</div>
        <div class="text-[11px] text-slate-500 mt-0.5">Cost / Unit: ${cpu === null ? '—' : fmtInr(cpu, 0)}</div>
      </div>`;
  }

  if (sumEl && payload) {
    const provTag = payload.provisional ? ' · Provisional (trailing 10d)' : '';
    sumEl.textContent = `${rows.length} row(s) shown (${level}) · ${payload.range?.from} → ${payload.range?.to}${provTag}`;
  }

  if (thead) {
    const showCamp = level === 'campaign' || level === 'adset' || level === 'ad';
    const showAdset = level === 'adset' || level === 'ad';
    const showAd = level === 'ad';
    thead.innerHTML = `<tr>
      <th class="p-3">Account</th>
      ${level === 'account' ? '<th class="p-3 text-right">Campaigns</th>' : ''}
      ${showCamp ? '<th class="p-3">Campaign</th>' : ''}
      ${showAdset ? '<th class="p-3">Ad Set</th>' : ''}
      ${showAd ? '<th class="p-3">Ad</th>' : ''}
      <th class="p-3 text-right">Spend (Ex-GST)</th>
      <th class="p-3 text-right">Spend (18% GST)</th>
      <th class="p-3 text-right">Real Orders</th>
      <th class="p-3 text-right">Units</th>
      <th class="p-3 text-right">Cost / Order</th>
      <th class="p-3 text-right">Cost / Unit</th>
      <th class="p-3 text-right">Meta Purch</th>
      <th class="p-3 text-right">Revenue</th>
    </tr>`;
  }

  if (!tbody) return;
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="12" class="p-8 text-center text-slate-400">No rows found for the selected range / filters.</td></tr>';
    return;
  }

  const showCamp = level === 'campaign' || level === 'adset' || level === 'ad';
  const showAdset = level === 'adset' || level === 'ad';
  const showAd = level === 'ad';
  tbody.innerHTML = rows.map(r => `
    <tr class="hover:bg-slate-50/80">
      <td class="p-3 font-bold text-slate-900 whitespace-nowrap">${esc(r.account)}</td>
      ${level === 'account' ? `<td class="p-3 text-right font-semibold">${Number(r.campaigns_count || 0)}</td>` : ''}
      ${showCamp ? `<td class="p-3 max-w-[260px]"><div class="font-semibold text-slate-900 truncate" title="${esc(r.campaign_name)}">${esc(r.campaign_name)}</div><div class="text-[10px] font-mono text-slate-400">${esc(r.campaign_id)}</div></td>` : ''}
      ${showAdset ? `<td class="p-3 max-w-[240px]"><div class="font-semibold text-slate-900 truncate" title="${esc(r.adset_name)}">${esc(r.adset_name)}</div><div class="text-[10px] font-mono text-slate-400">${esc(r.adset_id)}</div></td>` : ''}
      ${showAd ? `<td class="p-3 max-w-[220px]"><div class="font-semibold text-slate-900 truncate" title="${esc(r.ad_name)}">${esc(r.ad_name)}</div><div class="text-[10px] font-mono text-slate-400">${esc(r.ad_id)}</div></td>` : ''}
      <td class="p-3 text-right font-mono text-slate-600">${fmtInr(r.spend_ex_gst, 0)}</td>
      <td class="p-3 text-right font-mono font-bold text-slate-900">${fmtInr(r.spend_gst, 0)}</td>
      <td class="p-3 text-right font-bold text-emerald-700">${Number(r.real_orders || 0).toLocaleString('en-IN')}</td>
      <td class="p-3 text-right font-semibold text-indigo-700">${Number(r.units || 0).toLocaleString('en-IN')}</td>
      <td class="p-3 text-right font-bold text-cyan-800">${r.cost_per_order === null ? '—' : fmtInr(r.cost_per_order, 0)}</td>
      <td class="p-3 text-right font-semibold text-slate-700">${r.cost_per_unit === null ? '—' : fmtInr(r.cost_per_unit, 0)}</td>
      <td class="p-3 text-right text-slate-600">${Number(r.meta_purchases || 0).toLocaleString('en-IN')}</td>
      <td class="p-3 text-right font-semibold text-slate-700">${fmtInr(r.revenue, 0)}</td>
    </tr>`).join('');
}

async function downloadDbCsv() {
  const grain = document.getElementById('dbExportGrain')?.value || 'adset_daily';
  const from = document.getElementById('dbFromDate')?.value || '';
  const to = document.getElementById('dbToDate')?.value || '';
  const acctList = window.AcctMulti ? AcctMulti.list('dbAcctFilter') : ['ALL'];
  const accounts = acctList.includes('ALL') ? 'ALL' : acctList.join(',');
  const qs = new URLSearchParams({ grain, from, to, accounts });
  const btn = document.getElementById('btnDbExportCsv');
  if (btn) { btn.disabled = true; btn.classList.add('opacity-60'); }
  try {
    // Pre-check range & shared.v_coverage cleanly before starting streaming browser download
    await api(`/api/db/export.csv?${qs.toString()}&check=1`);
    const a = document.createElement('a');
    a.href = `/api/db/export.csv?${qs.toString()}`;
    a.download = `meta-db-${grain}-${from}_to_${to}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    showToast(`Streaming ${grain} CSV download started...`, 'success');
  } catch (e) {
    const warnEl = document.getElementById('dbWarningBanner');
    if (warnEl) {
      warnEl.innerHTML = `<div>❌ <strong>CSV Export Blocked:</strong> ${esc(e.message)}</div>`;
      warnEl.classList.remove('hidden');
    }
    showErrorBanner(e.message);
  } finally {
    if (btn) { btn.disabled = false; btn.classList.remove('opacity-60'); }
  }
}

