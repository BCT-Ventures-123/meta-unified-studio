'use strict';

const fs = require('fs');
const path = require('path');
const { DATA_DIR, atomicWriteJson, loadStore, appendTeamActivity } = require('./store');
const { parseXlsxBuffer } = require('./xlsx_parse');
const { resolveAccountMatch, getAccountDisplayMetaName, ensureAccountMetaNames } = require('./account_resolver');

const PANEL_LOGS_PATH = path.join(DATA_DIR, 'panel-logs.json');
const PANEL_VIEWS_PATH = path.join(DATA_DIR, 'panel-views.json');

function loadAllPanelViews() {
  try {
    if (fs.existsSync(PANEL_VIEWS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(PANEL_VIEWS_PATH, 'utf8'));
      return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    }
  } catch { }
  return {};
}

function getUserPanelViews(username) {
  const key = String(username || '').trim().toLowerCase();
  if (!key) return { activeViewId: 'default', views: [] };
  const all = loadAllPanelViews();
  const entry = all[key];
  if (!entry || typeof entry !== 'object') return { activeViewId: 'default', views: [] };
  return {
    activeViewId: String(entry.activeViewId || 'default'),
    views: Array.isArray(entry.views) ? entry.views : []
  };
}

function saveUserPanelViews(username, payload = {}) {
  const key = String(username || '').trim().toLowerCase();
  if (!key) throw new Error('Username is required to save personal views.');
  const all = loadAllPanelViews();
  const rawViews = Array.isArray(payload.views) ? payload.views : [];
  const cleanViews = [];
  const seenIds = new Set();
  for (const v of rawViews.slice(0, 30)) {
    if (!v || typeof v !== 'object') continue;
    const id = String(v.id || '').trim().slice(0, 64);
    const name = String(v.name || '').trim().slice(0, 80);
    if (!id || !name || seenIds.has(id)) continue;
    seenIds.add(id);
    const cols = Array.isArray(v.columns)
      ? v.columns.filter(c => c && c.id).map(c => ({ id: String(c.id).trim(), visible: c.visible !== false }))
      : [];
    cleanViews.push({
      id,
      name,
      columns: cols,
      updatedAt: new Date().toISOString()
    });
  }
  const activeViewId = String(payload.activeViewId || 'default').trim().slice(0, 64) || 'default';
  all[key] = { activeViewId, views: cleanViews };
  atomicWriteJson(PANEL_VIEWS_PATH, all);
  return all[key];
}

function loadPanelEditLogs() {
  try {
    if (fs.existsSync(PANEL_LOGS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(PANEL_LOGS_PATH, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch { }
  return [];
}

function appendPanelEditLogs(entries = []) {
  const list = Array.isArray(entries) ? entries.filter(Boolean) : [entries];
  if (!list.length) return loadPanelEditLogs();
  const cur = loadPanelEditLogs();
  const nowIso = new Date().toISOString();
  const stamped = list.map(e => ({
    id: `plog_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    at: nowIso,
    user: e.user || 'Team',
    account: String(e.account || '').toUpperCase(),
    action: e.action || 'Edit',
    level: e.level || 'campaigns',
    targetId: String(e.targetId || ''),
    targetName: String(e.targetName || e.targetId || ''),
    change: String(e.change || ''),
    ok: !!e.ok,
    error: e.ok ? '' : String(e.error || e.change || '')
  }));
  for (const e of stamped) {
    try {
      const isTool = /duplicat|clone|geo/i.test(e.action);
      appendActivity({
        cat: isTool ? 'tools' : 'panel_edit',
        at: e.at,
        user: e.user,
        account: e.account,
        target: e.targetName,
        targetId: e.targetId,
        action: `${e.action}${e.level ? ` (${e.level})` : ''}`,
        change: e.change,
        status: e.ok ? 'SUCCESS' : 'FAILED',
        error: e.error,
        msg: `${e.action}: ${e.targetName} ${e.change}`.trim()
      });
    } catch { }
  }
  const next = [...stamped.reverse(), ...cur].slice(0, 500);
  try {
    atomicWriteJson(PANEL_LOGS_PATH, next);
  } catch { }
  return next;
}

function clearPanelEditLogs() {
  try {
    atomicWriteJson(PANEL_LOGS_PATH, []);
  } catch { }
  return [];
}
const { DEFAULT_LINK, formatIGGroup, ownProductOfName } = require('./presets');
const { resolveState } = require('./rules');
const { appendActivity } = require('./activity_log');
const { getRootsForProduct, listFilesInDriveFolder } = require('./drive');
const { parseAdSetFlexible, adNumberFromName } = require('./analyzer_pusher');
const {
  metaRequest,
  fetchAllMeta,
  parseMetaError,
  resolveRealConversionsForAccount,
  sumRealActions,
  freeAccountQuota,
  freeAccountQuotaWithLock,
  freeQuotaForMetaError,
  updateAdStatusWithCreativeFallback,
  sanitizeTargetingAdvantageOff,
  resolveGeo,
  resolveExcludeGeo,
  buildGeoFromItems,
  mergeGeoSpecs,
  resolveIGTargeting,
  resolveAccountPageId,
  resolveAccountPolicyPasses,
  uploadImageToMeta,
  uploadVideoToMeta,
  createSingleCreative,
  createVideoCreative,
  rollbackEmptyCampaign,
  rollbackEmptyAdSet,
  getAdCopyForLang,
  runBoundedPool,
  enforceAccountPixel,
  effectiveDestUrl
} = require('./meta');
const {
  isShopifyConfigured,
  fetchShopifyAttribution,
  attachShopifyToPanelRows
} = require('./shopify');
const {
  acquireAccountLock,
  updateAccountLock,
  releaseAccountLock,
  runAccountQueue,
  mapAccountsBounded,
  isJobStopped,
  getAccountApiSnapshot
} = require('./gateway');

const VALID_DATE_PRESETS = new Set([
  'today', 'yesterday', 'last_3d', 'last_7d', 'last_14d', 'last_30d', 'this_month', 'last_month', 'maximum'
]);

function compareAccountSeries(aName, bName) {
  const rank = name => {
    const s = String(name || '').trim().toUpperCase();
    const m = s.match(/^(MA|FA)(\d+)$/);
    if (m) return { grp: m[1] === 'MA' ? 0 : 1, num: parseInt(m[2], 10), raw: s };
    return { grp: 2, num: 999999, raw: s };
  };
  const ra = rank(aName);
  const rb = rank(bName);
  if (ra.grp !== rb.grp) return ra.grp - rb.grp;
  if (ra.num !== rb.num) return ra.num - rb.num;
  return ra.raw.localeCompare(rb.raw);
}

function comparePanelRowsBySeries(a, b) {
  return compareAccountSeries(a.account, b.account) || (Number(b.spendToday || 0) - Number(a.spendToday || 0));
}

function compareStateGroup(aState, bState) {
  const rankSpecial = st => {
    const s = String(st || '').trim();
    if (!s || /^unmapped$/i.test(s)) return 3;
    if (/^pan\s*india$/i.test(s)) return 2;
    if (/^(?:north|south)\s*india$/i.test(s)) return 1;
    return 0;
  };
  const ra = rankSpecial(aState);
  const rb = rankSpecial(bState);
  if (ra !== rb) return ra - rb;
  return String(aState || '').localeCompare(String(bState || ''));
}

function comparePanelRowsByStateAndSeries(a, b) {
  return compareStateGroup(a.state, b.state)
    || compareAccountSeries(a.account, b.account)
    || (Number(b.spendToday || 0) - Number(a.spendToday || 0));
}

function buildInsightsField(metrics = 'spend,actions', { datePreset = 'today', since = '', until = '' } = {}) {
  const s = String(since || '').trim();
  const u = String(until || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s) && /^\d{4}-\d{2}-\d{2}$/.test(u)) {
    return `insights.time_range(${JSON.stringify({ since: s, until: u })}){${metrics}}`;
  }
  const dp = VALID_DATE_PRESETS.has(String(datePreset || '').trim()) ? String(datePreset).trim() : 'today';
  return `insights.date_preset(${dp}){${metrics}}`;
}

function getPanelFields(view, dateOpts = {}) {
  const ins = buildInsightsField('spend,impressions,clicks,inline_link_clicks,cpm,cpc,ctr,actions,action_values,purchase_roas,website_purchase_roas', dateOpts);
  if (view === 'campaigns') {
    return `id,name,status,effective_status,created_time,daily_budget,lifetime_budget,bid_strategy,${ins},adsets.limit(50){id,daily_budget,lifetime_budget,bid_amount,bid_strategy,optimization_goal,bid_constraints,effective_status}`;
  }
  if (view === 'ads') {
    return `id,name,status,effective_status,created_time,adset{id,name},campaign{id,name},creative{id,thumbnail_url,image_url},${ins}`;
  }
  return `id,name,status,effective_status,created_time,daily_budget,lifetime_budget,bid_strategy,bid_amount,optimization_goal,bid_constraints,campaign{id,name,daily_budget,lifetime_budget,bid_strategy},${ins}`;
}

const PANEL_PURCHASE_TYPES = ['omni_purchase', 'purchase', 'offsite_conversion.fb_pixel_purchase'];

function extractMetaActionMax(list, types) {
  if (!Array.isArray(list) || !list.length) return 0;
  let best = 0;
  for (const t of types) {
    const hit = list.find(x => String(x.action_type || '').toLowerCase() === t);
    if (hit) best = Math.max(best, parseFloat(hit.value || 0) || 0);
  }
  return best;
}

function extractPanelRoas(ins, spendExact) {
  if (!ins) return 0;
  for (const arr of [ins.website_purchase_roas, ins.purchase_roas]) {
    if (Array.isArray(arr) && arr.length) {
      const v = parseFloat(arr[0].value || 0);
      if (Number.isFinite(v) && v > 0) return Math.round(v * 100) / 100;
    }
  }
  const purchaseVal = extractMetaActionMax(ins.action_values, PANEL_PURCHASE_TYPES);
  if (purchaseVal > 0 && spendExact > 0) {
    return Math.round((purchaseVal / spendExact) * 100) / 100;
  }
  return 0;
}

function parseRoasInfo(bidConstraints, optGoal, bidStrat) {
  const bc = (bidConstraints && typeof bidConstraints === 'object') ? bidConstraints : {};
  const raw = bc.roas_average_floor != null ? bc.roas_average_floor : bc.roasAverageFloor;
  const g = String(optGoal || '').toUpperCase();
  const s = String(bidStrat || '').toUpperCase();
  const isRoas = g === 'VALUE' || g === 'ADVERTISER_SILOED_VALUE' || s === 'LOWEST_COST_WITH_MIN_ROAS' || (raw != null && raw !== '');
  let curRoas = 0;
  if (raw != null && raw !== '') {
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) curRoas = Math.round((n >= 100 ? n / 10000 : n) * 100) / 100;
  }
  return { isRoas, curRoas };
}

function extractPanelInsightsMetrics(entity, realConvs) {
  const ins = (entity && entity.insights && entity.insights.data && entity.insights.data[0]) || {};
  const spendExact = parseFloat(ins.spend || 0) || 0;
  const spendToday = Math.round(spendExact);
  const impressions = parseInt(ins.impressions || 0, 10) || 0;
  const clicks = parseInt(ins.clicks || 0, 10) || 0;
  const linkClicks = parseInt(ins.inline_link_clicks || 0, 10) || 0;
  const cpmRaw = ins.cpm != null ? parseFloat(ins.cpm) : (impressions > 0 ? (spendExact / impressions) * 1000 : 0);
  const cpcRaw = ins.cpc != null ? parseFloat(ins.cpc) : (clicks > 0 ? (spendExact / clicks) : 0);
  const ctrRaw = ins.ctr != null ? parseFloat(ins.ctr) : (impressions > 0 ? (clicks / impressions) * 100 : 0);
  const realSales = Math.round(sumRealActions(ins.actions, realConvs) * 100) / 100;
  const metaPurchases = Math.round(extractMetaActionMax(ins.actions, PANEL_PURCHASE_TYPES) * 100) / 100;
  const panelRoas = extractPanelRoas(ins, spendExact);
  const realActionVal = sumRealActions(ins.action_values, realConvs);
  let realRoas = (realActionVal > 0 && spendExact > 0) ? Math.round((realActionVal / spendExact) * 100) / 100 : 0;
  if (realRoas === 0 && panelRoas > 0 && metaPurchases > 0 && realSales > 0) {
    realRoas = Math.round((panelRoas * (realSales / metaPurchases)) * 100) / 100;
  }
  const purchaseVal = extractMetaActionMax(ins.action_values, PANEL_PURCHASE_TYPES);
  const cpt = realSales > 0 ? Math.round(spendExact / realSales) : null;
  const panelCpt = metaPurchases > 0 ? Math.round(spendExact / metaPurchases) : null;
  const clickCvr = (clicks > 0 && realSales > 0) ? Math.round((realSales / clicks) * 10000) / 100 : 0;
  const linkCvr = (linkClicks > 0 && realSales > 0) ? Math.round((realSales / linkClicks) * 10000) / 100 : 0;
  const cvr = linkClicks > 0 ? linkCvr : clickCvr;
  const panelClickCvr = (clicks > 0 && metaPurchases > 0) ? Math.round((metaPurchases / clicks) * 10000) / 100 : 0;
  const panelLinkCvr = (linkClicks > 0 && metaPurchases > 0) ? Math.round((metaPurchases / linkClicks) * 10000) / 100 : 0;
  const panelCvr = linkClicks > 0 ? panelLinkCvr : panelClickCvr;
  const purchRatioInfinite = metaPurchases > 0 && realSales <= 0;
  const purchRatio = realSales > 0 ? Math.round((metaPurchases / realSales) * 100) / 100 : (purchRatioInfinite ? null : 0);

  return {
    spendToday,
    spendExact: Math.round(spendExact * 100) / 100,
    impressions,
    clicks,
    linkClicks,
    cpm: Math.round((Number.isFinite(cpmRaw) ? cpmRaw : 0) * 100) / 100,
    cpc: Math.round((Number.isFinite(cpcRaw) ? cpcRaw : 0) * 100) / 100,
    ctr: Math.round((Number.isFinite(ctrRaw) ? ctrRaw : 0) * 100) / 100,
    cvr,
    linkCvr,
    panelCvr,
    realSales,
    metaPurchases,
    roas: panelRoas,
    panelRoas,
    realRoas,
    realActionVal: Math.round(realActionVal * 100) / 100,
    purchaseVal: Math.round(purchaseVal * 100) / 100,
    purchRatio,
    purchRatioInfinite,
    cpt,
    panelCpt
  };
}

function resolveTargetAccounts(accountList) {
  const st = loadStore();
  const all = Object.values(st.accounts).filter(a => a && a.token && a.id);
  if (!Array.isArray(accountList) || !accountList.length || accountList.includes('ALL')) {
    return all;
  }
  const want = new Set(accountList.map(x => String(x).trim().toUpperCase()));
  return all.filter(a => want.has(a.name));
}

function incrementSeriesName(name) {
  const str = String(name || '').trim();
  const m = str.match(/^(.*?\bseries\s*)(\d+)(.*)$/i);
  if (m) {
    return `${m[1]}${parseInt(m[2], 10) + 1}${m[3]}`.trim();
  }
  return `${str} Series 2`.trim();
}

function summarizeAboAdSets(list) {
  const withDaily = list.filter(a => a.daily_budget && parseInt(a.daily_budget, 10) > 0);
  const budgets = withDaily.map(a => Math.round(parseInt(a.daily_budget, 10) / 100));
  const totalRs = budgets.reduce((s, x) => s + x, 0);
  const minRs = budgets.length ? Math.min(...budgets) : 0;
  const maxRs = budgets.length ? Math.max(...budgets) : 0;
  const uniformRs = (budgets.length && minRs === maxRs) ? minRs : 0;
  return {
    count: withDaily.length,
    setCount: list.length,
    totalRs,
    minRs,
    maxRs,
    uniformRs
  };
}

function mapCampaignRow(c, acctName, realConvs) {
  const isCbo = !!(c.daily_budget || c.lifetime_budget);
  const curBudgetRs = c.daily_budget
    ? Math.round(parseInt(c.daily_budget, 10) / 100)
    : (c.lifetime_budget ? Math.round(parseInt(c.lifetime_budget, 10) / 100) : 0);

  const rawAdsets = (c.adsets && c.adsets.data) || [];
  const validAdsets = rawAdsets.filter(a => a.effective_status !== 'DELETED' && a.effective_status !== 'ARCHIVED');
  const activeAdsets = validAdsets.filter(a => a.effective_status === 'ACTIVE');

  let curAdSetBidRs = 0;
  let curAdSetBidMin = 0;
  let curAdSetBidMax = 0;
  let bidMixed = false;
  let curAdSetRoas = 0;
  let curAdSetRoasMin = 0;
  let curAdSetRoasMax = 0;
  let roasMixed = false;
  let isRoas = String(c.bid_strategy || '').toUpperCase() === 'LOWEST_COST_WITH_MIN_ROAS';
  const distinctBids = [];
  const distinctRoas = [];
  for (const asObj of (activeAdsets.length ? activeAdsets : validAdsets)) {
    const ri = parseRoasInfo(asObj.bid_constraints, asObj.optimization_goal, asObj.bid_strategy || c.bid_strategy);
    if (ri.isRoas) isRoas = true;
    if (ri.curRoas > 0 && !curAdSetRoas) curAdSetRoas = ri.curRoas;
    if (asObj.bid_amount && !curAdSetBidRs) {
      curAdSetBidRs = Math.round(parseInt(asObj.bid_amount, 10) / 100);
    }
  }
  for (const asObj of validAdsets) {
    const ri = parseRoasInfo(asObj.bid_constraints, asObj.optimization_goal, asObj.bid_strategy || c.bid_strategy);
    if (ri.curRoas > 0) distinctRoas.push(ri.curRoas);
    if (asObj.bid_amount) distinctBids.push(Math.round(parseInt(asObj.bid_amount, 10) / 100));
  }
  if (distinctBids.length) {
    curAdSetBidMin = Math.min(...distinctBids);
    curAdSetBidMax = Math.max(...distinctBids);
    bidMixed = curAdSetBidMin !== curAdSetBidMax;
  }
  if (distinctRoas.length) {
    curAdSetRoasMin = Math.min(...distinctRoas);
    curAdSetRoasMax = Math.max(...distinctRoas);
    roasMixed = curAdSetRoasMin !== curAdSetRoasMax;
  }

  const aboActive = summarizeAboAdSets(activeAdsets);
  const aboAll = summarizeAboAdSets(validAdsets);
  const metrics = extractPanelInsightsMetrics(c, realConvs);

  return {
    id: String(c.id),
    account: acctName,
    state: resolveState(c.name || c.id || ''),
    name: c.name || c.id,
    createdTime: c.created_time || '',
    status: c.effective_status || c.status || 'PAUSED',
    budgetMode: isCbo ? 'CBO' : 'ABO',
    isCbo,
    isRoas,
    bidStrategy: c.bid_strategy || '',
    curBudgetRs,
    curAdSetBidRs,
    curAdSetBidMin,
    curAdSetBidMax,
    bidMixed,
    curAdSetRoas,
    curAdSetRoasMin,
    curAdSetRoasMax,
    roasMixed,
    adsetsCount: validAdsets.length,
    activeAdsetsCount: activeAdsets.length,
    adsetIds: validAdsets.map(a => String(a.id)),
    aboActive,
    aboAll,
    aboHasMoreAdsets: !!(c.adsets && c.adsets.paging && c.adsets.paging.next),
    ...metrics
  };
}

function mapAdSetRow(as, acctName, realConvs) {
  const camp = as.campaign || {};
  const isCbo = !!(camp.daily_budget || camp.lifetime_budget);
  const curBudgetRs = as.daily_budget ? Math.round(parseInt(as.daily_budget, 10) / 100) : 0;
  const curBidRs = as.bid_amount ? Math.round(parseInt(as.bid_amount, 10) / 100) : 0;
  const bidStrategy = as.bid_strategy || camp.bid_strategy || 'LOWEST_COST_WITHOUT_CAP';
  const { isRoas, curRoas } = parseRoasInfo(as.bid_constraints, as.optimization_goal, bidStrategy);
  const metrics = extractPanelInsightsMetrics(as, realConvs);

  return {
    id: String(as.id),
    account: acctName,
    state: resolveState((camp && camp.name) || as.name || as.id || ''),
    campaignId: camp.id ? String(camp.id) : '',
    campaignName: camp.name || camp.id || '',
    name: as.name || as.id,
    createdTime: as.created_time || '',
    status: as.effective_status || as.status || 'PAUSED',
    budgetMode: isCbo ? 'CBO' : 'ABO',
    isCbo,
    isRoas,
    optimizationGoal: as.optimization_goal || '',
    curBudgetRs,
    bidStrategy,
    curBidRs,
    curRoas,
    ...metrics
  };
}

function mapAdRow(ad, acctName, realConvs) {
  const asObj = ad.adset || {};
  const camp = ad.campaign || {};
  const cr = ad.creative || {};
  const metrics = extractPanelInsightsMetrics(ad, realConvs);

  return {
    id: String(ad.id),
    account: acctName,
    state: resolveState((camp && camp.name) || (asObj && asObj.name) || ad.name || ad.id || ''),
    adsetId: asObj.id ? String(asObj.id) : '',
    adsetName: asObj.name || asObj.id || '',
    campaignId: camp.id ? String(camp.id) : '',
    campaignName: camp.name || camp.id || '',
    name: ad.name || ad.id,
    createdTime: ad.created_time || '',
    status: (ad.status || ad.effective_status || 'PAUSED').toUpperCase() === 'ACTIVE' ? 'ACTIVE' : 'PAUSED',
    deliveryStatus: ad.effective_status || ad.status || 'PAUSED',
    thumbUrl: cr.thumbnail_url || cr.image_url || '',
    ...metrics
  };
}

function checkCooldownGuard(acct, rateLimitedAccounts) {
  const preSnap = getAccountApiSnapshot(acct.name);
  if (preSnap.inCooldown || preSnap.status === 'cooldown') {
    rateLimitedAccounts.push({
      account: acct.name,
      cooldownSecLeft: preSnap.cooldownSecLeft || 300,
      reason: preSnap.lastReason || `API usage ${preSnap.effectivePct}%`
    });
    return true;
  }
  return false;
}

function handleFetchError(e, acct, rateLimitedAccounts, errors) {
  if (e.isApiLimit || /API_LIMIT_REACHED/i.test(e.message)) {
    const snap = getAccountApiSnapshot(acct.name);
    rateLimitedAccounts.push({
      account: acct.name,
      cooldownSecLeft: e.cooldownSecLeft || snap.cooldownSecLeft || 300,
      reason: e.reason || snap.lastReason || e.message
    });
  } else {
    errors.push(`${acct.name}: ${e.message}`);
  }
}

function groupScopeByAccount(scopeItems, fallbackAccounts) {
  const st = loadStore();
  const byAcct = new Map();
  for (const item of scopeItems) {
    const id = String(item && item.id ? item.id : item || '').trim();
    if (!id) continue;
    const acctName = item && item.account ? String(item.account).trim().toUpperCase() : '';
    if (acctName && st.accounts[acctName]) {
      if (!byAcct.has(acctName)) byAcct.set(acctName, []);
      byAcct.get(acctName).push(id);
    }
  }
  if (byAcct.size > 0) {
    return Array.from(byAcct.entries()).map(([name, ids]) => ({ acct: st.accounts[name], ids }));
  }
  const allIds = scopeItems.map(x => String(x && x.id ? x.id : x || '').trim()).filter(Boolean);
  return resolveTargetAccounts(fallbackAccounts).map(acct => ({ acct, ids: allIds }));
}

async function fetchPanelCampaigns({ accounts = ['ALL'], includePaused = false, datePreset = 'today', since = '', until = '' } = {}) {
  const targetAccts = resolveTargetAccounts(accounts);
  const statuses = includePaused ? ['ACTIVE', 'PAUSED'] : ['ACTIVE'];
  const fields = getPanelFields('campaigns', { datePreset, since, until });
  const rows = [];
  const errors = [];
  const rateLimitedAccounts = [];

  await mapAccountsBounded(targetAccts, async acct => {
    if (checkCooldownGuard(acct, rateLimitedAccounts)) return;
    try {
      const realConvs = await resolveRealConversionsForAccount(acct);
      const url = `/${acct.id}/campaigns?fields=${encodeURIComponent(fields)}&effective_status=${encodeURIComponent(JSON.stringify(statuses))}&limit=100`;
      await fetchAllMeta(url, acct.token, c => {
        rows.push(mapCampaignRow(c, acct.name, realConvs));
      }, { accountName: acct.name, maxPages: 15, failFastOnCooldown: true });
    } catch (e) {
      handleFetchError(e, acct, rateLimitedAccounts, errors);
    }
  }, 3);

  rows.sort(comparePanelRowsByStateAndSeries);
  await enrichRowsWithShopify(rows, 'campaigns', { datePreset, since, until });
  return { ok: true, rows, errors, rateLimitedAccounts };
}

async function enrichRowsWithShopify(rows, view, dateOpts, accountCampaignIdsByAcct = null) {
  if (!isShopifyConfigured() || !Array.isArray(rows) || !rows.length) return null;
  try {
    const shopifyData = await fetchShopifyAttribution(dateOpts);
    attachShopifyToPanelRows(rows, view, shopifyData, accountCampaignIdsByAcct);
    return shopifyData;
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
}

async function fetchPanelAccountDetails({ accounts = ['ALL'], datePreset = 'today', since = '', until = '' } = {}) {
  const targetAccts = resolveTargetAccounts(accounts).slice().sort((a, b) => compareAccountSeries(a.name, b.name));
  const metricFields = 'spend,impressions,clicks,inline_link_clicks,cpm,cpc,ctr,actions,action_values,purchase_roas,website_purchase_roas';
  const s = String(since || '').trim();
  const u = String(until || '').trim();
  const rangeQs = (/^\d{4}-\d{2}-\d{2}$/.test(s) && /^\d{4}-\d{2}-\d{2}$/.test(u))
    ? `time_range=${encodeURIComponent(JSON.stringify({ since: s, until: u }))}`
    : `date_preset=${encodeURIComponent(VALID_DATE_PRESETS.has(String(datePreset || '').trim()) ? String(datePreset).trim() : 'today')}`;

  const rows = [];
  const errors = [];
  const rateLimitedAccounts = [];
  const shopifyOn = isShopifyConfigured();
  const accountCampaignIdsByAcct = new Map();

  await mapAccountsBounded(targetAccts, async acct => {
    if (checkCooldownGuard(acct, rateLimitedAccounts)) return;
    try {
      const realConvs = await resolveRealConversionsForAccount(acct);
      const url = `/${acct.id}/insights?level=account&fields=${encodeURIComponent(metricFields)}&${rangeQs}&limit=1`;
      const [res, campsRes] = await Promise.all([
        metaRequest(url, 'GET', null, acct.token, 1, { accountName: acct.name, failFastOnCooldown: true }),
        shopifyOn
          ? metaRequest(`/${acct.id}/campaigns?fields=id&limit=500`, 'GET', null, acct.token, 1, { accountName: acct.name, failFastOnCooldown: true }).catch(() => null)
          : Promise.resolve(null)
      ]);
      if (shopifyOn && campsRes && Array.isArray(campsRes.data)) {
        accountCampaignIdsByAcct.set(acct.name.toUpperCase(), campsRes.data.map(c => String(c.id)).filter(Boolean));
      }
      const insArr = (res && Array.isArray(res.data)) ? res.data : [];
      const metrics = extractPanelInsightsMetrics({ insights: { data: insArr } }, realConvs);
      const metaDisplay = getAccountDisplayMetaName(acct.name, loadStore());
      rows.push({
        id: acct.id,
        account: acct.name,
        metaName: metaDisplay || acct.name,
        name: metaDisplay ? `${acct.name} (${metaDisplay})` : `${acct.name} Account`,
        state: 'Account',
        status: 'ACTIVE',
        budgetMode: 'ACCOUNT',
        ...metrics
      });
    } catch (e) {
      handleFetchError(e, acct, rateLimitedAccounts, errors);
    }
  }, 4);

  rows.sort((a, b) => compareAccountSeries(a.account, b.account));
  await enrichRowsWithShopify(rows, 'accounts', { datePreset, since, until }, accountCampaignIdsByAcct);

  let totalSpend = 0;
  let totalImp = 0;
  let totalClicks = 0;
  let totalLinkClicks = 0;
  let totalRealSales = 0;
  let totalPurchases = 0;
  let totalRealVal = 0;
  let totalPurchVal = 0;
  let totalShopifyUnits = 0;
  let totalShopifyOrders = 0;
  let totalShopifyRev = 0;
  let hasShopify = false;
  for (const r of rows) {
    totalSpend += Number(r.spendExact || r.spendToday || 0);
    totalImp += Number(r.impressions || 0);
    totalClicks += Number(r.clicks || 0);
    totalLinkClicks += Number(r.linkClicks || 0);
    totalRealSales += Number(r.realSales || 0);
    totalPurchases += Number(r.metaPurchases || 0);
    totalRealVal += Number(r.realActionVal || (Number(r.realRoas || 0) * Number(r.spendExact || r.spendToday || 0)));
    totalPurchVal += Number(r.purchaseVal || (Number(r.panelRoas || r.roas || 0) * Number(r.spendExact || r.spendToday || 0)));
    if (r.shopifyUnits !== undefined && r.shopifyUnits !== null) {
      hasShopify = true;
      totalShopifyUnits += Number(r.shopifyUnits || 0);
      totalShopifyOrders += Number(r.shopifyOrders || 0);
      totalShopifyRev += Number(r.shopifyRevenue || 0);
    }
  }
  const summary = {
    id: 'ALL_ACCOUNTS_TOTAL',
    account: 'ALL',
    name: `Overall (${rows.length} accounts)`,
    state: 'Overall',
    status: 'ACTIVE',
    budgetMode: 'TOTAL',
    spendToday: Math.round(totalSpend),
    spendExact: Math.round(totalSpend * 100) / 100,
    impressions: totalImp,
    clicks: totalClicks,
    linkClicks: totalLinkClicks,
    cpm: totalImp > 0 ? Math.round(((totalSpend / totalImp) * 1000) * 100) / 100 : 0,
    cpc: totalClicks > 0 ? Math.round((totalSpend / totalClicks) * 100) / 100 : 0,
    ctr: totalImp > 0 ? Math.round(((totalClicks / totalImp) * 100) * 100) / 100 : 0,
    cvr: totalLinkClicks > 0 ? Math.round(((totalRealSales / totalLinkClicks) * 100) * 100) / 100 : (totalClicks > 0 ? Math.round(((totalRealSales / totalClicks) * 100) * 100) / 100 : 0),
    panelCvr: totalLinkClicks > 0 ? Math.round(((totalPurchases / totalLinkClicks) * 100) * 100) / 100 : (totalClicks > 0 ? Math.round(((totalPurchases / totalClicks) * 100) * 100) / 100 : 0),
    realSales: Math.round(totalRealSales * 100) / 100,
    metaPurchases: Math.round(totalPurchases * 100) / 100,
    cpt: totalRealSales > 0 ? Math.round(totalSpend / totalRealSales) : null,
    panelCpt: totalPurchases > 0 ? Math.round(totalSpend / totalPurchases) : null,
    roas: totalSpend > 0 ? Math.round((totalPurchVal / totalSpend) * 100) / 100 : 0,
    panelRoas: totalSpend > 0 ? Math.round((totalPurchVal / totalSpend) * 100) / 100 : 0,
    realRoas: totalSpend > 0 ? Math.round((totalRealVal / totalSpend) * 100) / 100 : 0,
    purchRatio: totalRealSales > 0 ? Math.round((totalPurchases / totalRealSales) * 100) / 100 : (totalPurchases > 0 ? null : 0),
    purchRatioInfinite: totalPurchases > 0 && totalRealSales <= 0,
    ...(hasShopify ? {
      shopifyUnits: Math.round(totalShopifyUnits * 100) / 100,
      shopifyOrders: totalShopifyOrders,
      shopifyRevenue: Math.round(totalShopifyRev * 100) / 100,
      shopifyCpt: (totalShopifyUnits > 0 && totalSpend > 0) ? Math.round(totalSpend / totalShopifyUnits) : (totalShopifyUnits > 0 ? 0 : null),
      shopifyRoas: (totalShopifyRev > 0 && totalSpend > 0) ? Math.round((totalShopifyRev / totalSpend) * 100) / 100 : 0
    } : {})
  };

  return { ok: true, rows, summary, errors, rateLimitedAccounts };
}

async function fetchPanelAdSets({ accounts = ['ALL'], includePaused = false, scopeItems = [], datePreset = 'today', since = '', until = '' } = {}) {
  const statuses = includePaused ? ['ACTIVE', 'PAUSED'] : ['ACTIVE'];
  const fields = getPanelFields('adsets', { datePreset, since, until });
  const rows = [];
  const errors = [];
  const rateLimitedAccounts = [];
  const hasScope = Array.isArray(scopeItems) && scopeItems.length > 0;

  if (hasScope) {
    const scoped = groupScopeByAccount(scopeItems, accounts);
    await mapAccountsBounded(scoped.map(s => s.acct), async acct => {
      if (checkCooldownGuard(acct, rateLimitedAccounts)) return;
      const campIds = scoped.find(s => s.acct.name === acct.name)?.ids || [];
      try {
        const realConvs = await resolveRealConversionsForAccount(acct);
        for (const campId of campIds) {
          const url = `/${campId}/adsets?fields=${encodeURIComponent(fields)}&effective_status=${encodeURIComponent(JSON.stringify(statuses))}&limit=250`;
          await fetchAllMeta(url, acct.token, as => {
            rows.push(mapAdSetRow(as, acct.name, realConvs));
          }, { accountName: acct.name, maxPages: 10, failFastOnCooldown: true });
        }
      } catch (e) {
        handleFetchError(e, acct, rateLimitedAccounts, errors);
      }
    }, 3);
  } else {
    const targetAccts = resolveTargetAccounts(accounts);
    await mapAccountsBounded(targetAccts, async acct => {
      if (checkCooldownGuard(acct, rateLimitedAccounts)) return;
      try {
        const realConvs = await resolveRealConversionsForAccount(acct);
        const url = `/${acct.id}/adsets?fields=${encodeURIComponent(fields)}&effective_status=${encodeURIComponent(JSON.stringify(statuses))}&limit=250`;
        await fetchAllMeta(url, acct.token, as => {
          rows.push(mapAdSetRow(as, acct.name, realConvs));
        }, { accountName: acct.name, maxPages: 15, failFastOnCooldown: true });
      } catch (e) {
        handleFetchError(e, acct, rateLimitedAccounts, errors);
      }
    }, 3);
  }

  rows.sort(comparePanelRowsByStateAndSeries);
  await enrichRowsWithShopify(rows, 'adsets', { datePreset, since, until });
  return { ok: true, rows, errors, rateLimitedAccounts };
}

async function fetchPanelAds({ accounts = ['ALL'], includePaused = false, campaignScope = [], adsetScope = [], datePreset = 'today', since = '', until = '' } = {}) {
  const statuses = includePaused ? ['ACTIVE', 'PAUSED'] : ['ACTIVE'];
  const fields = getPanelFields('ads', { datePreset, since, until });
  const rows = [];
  const errors = [];
  const rateLimitedAccounts = [];
  const hasAdsetScope = Array.isArray(adsetScope) && adsetScope.length > 0;
  const hasCampScope = Array.isArray(campaignScope) && campaignScope.length > 0;

  if (hasAdsetScope || hasCampScope) {
    const scoped = groupScopeByAccount(hasAdsetScope ? adsetScope : campaignScope, accounts);
    await mapAccountsBounded(scoped.map(s => s.acct), async acct => {
      if (checkCooldownGuard(acct, rateLimitedAccounts)) return;
      const parentIds = scoped.find(s => s.acct.name === acct.name)?.ids || [];
      try {
        const realConvs = await resolveRealConversionsForAccount(acct);
        for (const pid of parentIds) {
          const url = `/${pid}/ads?fields=${encodeURIComponent(fields)}&effective_status=${encodeURIComponent(JSON.stringify(statuses))}&limit=100`;
          await fetchAllMeta(url, acct.token, ad => {
            rows.push(mapAdRow(ad, acct.name, realConvs));
          }, { accountName: acct.name, maxPages: 10, failFastOnCooldown: true });
        }
      } catch (e) {
        handleFetchError(e, acct, rateLimitedAccounts, errors);
      }
    }, 3);
  } else {
    const targetAccts = resolveTargetAccounts(accounts);
    await mapAccountsBounded(targetAccts, async acct => {
      if (checkCooldownGuard(acct, rateLimitedAccounts)) return;
      try {
        const realConvs = await resolveRealConversionsForAccount(acct);
        const url = `/${acct.id}/ads?fields=${encodeURIComponent(fields)}&effective_status=${encodeURIComponent(JSON.stringify(statuses))}&limit=100`;
        await fetchAllMeta(url, acct.token, ad => {
          rows.push(mapAdRow(ad, acct.name, realConvs));
        }, { accountName: acct.name, maxPages: 6, failFastOnCooldown: true });
      } catch (e) {
        handleFetchError(e, acct, rateLimitedAccounts, errors);
      }
    }, 3);
  }

  rows.sort(comparePanelRowsByStateAndSeries);
  await enrichRowsWithShopify(rows, 'ads', { datePreset, since, until });
  return { ok: true, rows, errors, rateLimitedAccounts };
}

/**
 * Direct Meta Graph API lookup by Campaign ID, Ad Set ID, or Ad ID.
 * Uses account-level `filtering` (`field: "id", operator: "IN"`) so non-owning accounts
 * return empty data cleanly without errors.
 */
async function lookupPanelById({ query = '', view = 'campaigns', accounts = ['ALL'], datePreset = 'today', since = '', until = '' } = {}) {
  const ids = Array.from(new Set(
    String(query || '')
      .split(/[\s,;]+/)
      .map(s => s.replace(/^id:/i, '').trim())
      .filter(s => /^\d{6,}$/.test(s))
  ));
  if (!ids.length) {
    return { ok: false, error: 'Enter at least one valid numeric Campaign ID, Ad Set ID, or Ad ID.' };
  }

  const targetAccts = resolveTargetAccounts(accounts);
  const campFields = getPanelFields('campaigns', { datePreset, since, until });
  const adsetFields = getPanelFields('adsets', { datePreset, since, until });
  const adFields = getPanelFields('ads', { datePreset, since, until });
  const fltId = encodeURIComponent(JSON.stringify([{ field: 'id', operator: 'IN', value: ids }]));
  const fltCamp = encodeURIComponent(JSON.stringify([{ field: 'campaign.id', operator: 'IN', value: ids }]));
  const fltAs = encodeURIComponent(JSON.stringify([{ field: 'adset.id', operator: 'IN', value: ids }]));
  const campaigns = [];
  const adsets = [];
  const ads = [];
  const seenCamp = new Set();
  const seenAs = new Set();
  const seenAd = new Set();
  const errors = [];
  const rateLimitedAccounts = [];

  await mapAccountsBounded(targetAccts, async acct => {
    if (checkCooldownGuard(acct, rateLimitedAccounts)) return;
    try {
      const realConvs = await resolveRealConversionsForAccount(acct);

      if (view === 'campaigns') {
        const [campRes, asRes, adRes] = await Promise.all([
          metaRequest(`/${acct.id}/campaigns?fields=${encodeURIComponent(campFields)}&filtering=${fltId}&limit=50`, 'GET', null, acct.token, 1, { accountName: acct.name, failFastOnCooldown: true }),
          metaRequest(`/${acct.id}/adsets?fields=id,campaign_id&filtering=${fltId}&limit=50`, 'GET', null, acct.token, 1, { accountName: acct.name, failFastOnCooldown: true }),
          metaRequest(`/${acct.id}/ads?fields=id,campaign_id&filtering=${fltId}&limit=50`, 'GET', null, acct.token, 1, { accountName: acct.name, failFastOnCooldown: true })
        ]);
        for (const c of (campRes && campRes.data) || []) {
          if (!seenCamp.has(String(c.id))) {
            seenCamp.add(String(c.id));
            campaigns.push(mapCampaignRow(c, acct.name, realConvs));
          }
        }
        const parentCampIds = Array.from(new Set([
          ...((asRes && asRes.data) || []).map(a => String(a.campaign_id)),
          ...((adRes && adRes.data) || []).map(a => String(a.campaign_id))
        ].filter(id => id && !seenCamp.has(id))));
        if (parentCampIds.length) {
          const fltParent = encodeURIComponent(JSON.stringify([{ field: 'id', operator: 'IN', value: parentCampIds }]));
          const pRes = await metaRequest(`/${acct.id}/campaigns?fields=${encodeURIComponent(campFields)}&filtering=${fltParent}&limit=50`, 'GET', null, acct.token, 1, { accountName: acct.name, failFastOnCooldown: true });
          for (const c of (pRes && pRes.data) || []) {
            if (!seenCamp.has(String(c.id))) {
              seenCamp.add(String(c.id));
              campaigns.push(mapCampaignRow(c, acct.name, realConvs));
            }
          }
        }
      } else if (view === 'adsets') {
        const [asById, asByCamp, adRes] = await Promise.all([
          metaRequest(`/${acct.id}/adsets?fields=${encodeURIComponent(adsetFields)}&filtering=${fltId}&limit=100`, 'GET', null, acct.token, 1, { accountName: acct.name, failFastOnCooldown: true }),
          metaRequest(`/${acct.id}/adsets?fields=${encodeURIComponent(adsetFields)}&filtering=${fltCamp}&limit=100`, 'GET', null, acct.token, 1, { accountName: acct.name, failFastOnCooldown: true }),
          metaRequest(`/${acct.id}/ads?fields=id,adset_id&filtering=${fltId}&limit=50`, 'GET', null, acct.token, 1, { accountName: acct.name, failFastOnCooldown: true })
        ]);
        for (const asObj of [...((asById && asById.data) || []), ...((asByCamp && asByCamp.data) || [])]) {
          if (!seenAs.has(String(asObj.id))) {
            seenAs.add(String(asObj.id));
            adsets.push(mapAdSetRow(asObj, acct.name, realConvs));
          }
        }
        const parentAsIds = Array.from(new Set(((adRes && adRes.data) || []).map(a => String(a.adset_id)).filter(id => id && !seenAs.has(id))));
        if (parentAsIds.length) {
          const fltAsParent = encodeURIComponent(JSON.stringify([{ field: 'id', operator: 'IN', value: parentAsIds }]));
          const paRes = await metaRequest(`/${acct.id}/adsets?fields=${encodeURIComponent(adsetFields)}&filtering=${fltAsParent}&limit=50`, 'GET', null, acct.token, 1, { accountName: acct.name, failFastOnCooldown: true });
          for (const asObj of (paRes && paRes.data) || []) {
            if (!seenAs.has(String(asObj.id))) {
              seenAs.add(String(asObj.id));
              adsets.push(mapAdSetRow(asObj, acct.name, realConvs));
            }
          }
        }
      } else {
        const [adById, adByAs, adByCamp] = await Promise.all([
          metaRequest(`/${acct.id}/ads?fields=${encodeURIComponent(adFields)}&filtering=${fltId}&limit=100`, 'GET', null, acct.token, 1, { accountName: acct.name, failFastOnCooldown: true }),
          metaRequest(`/${acct.id}/ads?fields=${encodeURIComponent(adFields)}&filtering=${fltAs}&limit=100`, 'GET', null, acct.token, 1, { accountName: acct.name, failFastOnCooldown: true }),
          metaRequest(`/${acct.id}/ads?fields=${encodeURIComponent(adFields)}&filtering=${fltCamp}&limit=100`, 'GET', null, acct.token, 1, { accountName: acct.name, failFastOnCooldown: true })
        ]);
        for (const adObj of [...((adById && adById.data) || []), ...((adByAs && adByAs.data) || []), ...((adByCamp && adByCamp.data) || [])]) {
          if (!seenAd.has(String(adObj.id))) {
            seenAd.add(String(adObj.id));
            ads.push(mapAdRow(adObj, acct.name, realConvs));
          }
        }
      }
    } catch (e) {
      handleFetchError(e, acct, rateLimitedAccounts, errors);
    }
  }, 3);

  const rows = view === 'campaigns' ? campaigns : (view === 'adsets' ? adsets : ads);
  rows.sort(comparePanelRowsByStateAndSeries);
  await enrichRowsWithShopify(rows, view, { datePreset, since, until });
  return { ok: true, view, rows, ids, errors, rateLimitedAccounts };
}

function computeNextAboBudgetRs(curRs, op, val) {
  const numVal = Number(val);
  if (!Number.isFinite(numVal)) return curRs;
  if (op === 'pct') return Math.max(100, Math.round(curRs * (1 + numVal / 100)));
  if (op === 'flat') return Math.max(100, Math.round(curRs + numVal));
  if (op === 'set') return Math.max(1, Math.round(numVal));
  return curRs;
}

async function applyAboCampaignBudgetEdit(acct, it, shouldStop) {
  const edit = it.aboBudgetEdit || {};
  const op = edit.op;
  const val = Number(edit.value);
  if (!op || !Number.isFinite(val)) return null;
  if (op === 'set' && val <= 0) return null;
  if ((op === 'pct' || op === 'flat') && val === 0) return null;

  const allSets = [];
  await fetchAllMeta(
    `/${it.id}/adsets?fields=id,name,daily_budget,effective_status,status&limit=200`,
    acct.token,
    as => allSets.push(as),
    { accountName: acct.name, maxPages: 10, shouldStop }
  );

  const valid = allSets.filter(a => a.effective_status !== 'DELETED' && a.effective_status !== 'ARCHIVED' && a.daily_budget && parseInt(a.daily_budget, 10) > 0);
  const active = valid.filter(a => a.effective_status === 'ACTIVE');
  const targets = (!edit.includePaused && active.length > 0) ? active : valid;

  if (!targets.length) {
    throw new Error('No daily-budget Ad Sets found inside this ABO campaign');
  }

  let okCnt = 0;
  const nextById = new Map();
  let firstErr = '';

  for (let i = 0; i < targets.length; i += 5) {
    if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
    const chunk = targets.slice(i, i + 5);
    await Promise.all(chunk.map(async asObj => {
      const curRs = Math.round(parseInt(asObj.daily_budget, 10) / 100);
      const nextRs = computeNextAboBudgetRs(curRs, op, val);
      if (nextRs === curRs) {
        okCnt++;
        nextById.set(String(asObj.id), curRs);
        return;
      }
      const r = await metaRequest(`/${asObj.id}`, 'POST', { daily_budget: String(nextRs * 100) }, acct.token, 2, { accountName: acct.name, shouldStop });
      if (r && r.error) {
        if (!firstErr) firstErr = parseMetaError(r);
        nextById.set(String(asObj.id), curRs);
      } else {
        okCnt++;
        nextById.set(String(asObj.id), nextRs);
      }
    }));
  }

  if (okCnt === 0 && firstErr) throw new Error(firstErr);

  const summarizeUpdated = (list) => {
    const budgets = list.map(a => nextById.has(String(a.id)) ? nextById.get(String(a.id)) : Math.round(parseInt(a.daily_budget, 10) / 100));
    const totalRs = budgets.reduce((s, x) => s + x, 0);
    const minRs = budgets.length ? Math.min(...budgets) : 0;
    const maxRs = budgets.length ? Math.max(...budgets) : 0;
    const uniformRs = (budgets.length && minRs === maxRs) ? minRs : 0;
    return { count: budgets.length, setCount: list.length, totalRs, minRs, maxRs, uniformRs };
  };
  const opLabel = op === 'set'
    ? `Set ₹${Math.round(val)}/set`
    : (op === 'pct' ? `${val > 0 ? '+' : ''}${val}%` : `${val > 0 ? '+₹' : '-₹'}${Math.abs(Math.round(val))}/set`);

  return {
    message: `ABO Budget ${opLabel} on ${okCnt}/${targets.length} ad sets`,
    summaryActive: summarizeUpdated(active),
    summaryAll: summarizeUpdated(valid)
  };
}

async function pushPanelUpdates({ mode = 'adsets', items = [], userName = 'Team', jobId = '' }) {
  const st = loadStore();
  const byAcct = new Map();
  for (const item of items) {
    const acctName = String(item.account || '').toUpperCase();
    if (!byAcct.has(acctName)) byAcct.set(acctName, []);
    byAcct.get(acctName).push(item);
  }

  const results = [];
  const acctsToProcess = Array.from(byAcct.keys()).map(name => st.accounts[name]).filter(Boolean);

  await runAccountQueue({
    accts: acctsToProcess,
    itemsByAcct: byAcct,
    jobId,
    concurrency: 2,
    lockInfo: (acct, n) => ({ holder: userName, task: `Panel Push (${mode})`, detail: `${n} item(s)` }),
    shouldStop: () => isJobStopped(jobId),
    onGiveUp: (acct, rem, reason) => {
      for (const it of rem) results.push({ id: it.id, name: it.name || it.id, account: acct.name, ok: false, message: reason });
    }
  }, async (acct, list, ctx) => {
    const shouldStop = () => isJobStopped(jobId);
    for (let i = 0; i < list.length; i += 5) {
      if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
      if (ctx.shouldPark()) break;
      const chunk = list.slice(i, i + 5);
      updateAccountLock(acct.name, `Updating ${Math.min(i + chunk.length, list.length)}/${list.length}`);

      const chunkRes = await Promise.all(chunk.map(async it => {
        try {
          if (mode === 'campaigns') {
            const campPayload = {};
            const trimmedNewName = it.newName != null ? String(it.newName).trim() : '';
            const curCampName = String(it.curName || it.name || '').trim();
            if (trimmedNewName && trimmedNewName !== curCampName) {
              campPayload.name = trimmedNewName;
            }
            if (it.newStatus && (it.newStatus === 'ACTIVE' || it.newStatus === 'PAUSED') && it.newStatus !== it.curStatus) {
              campPayload.status = it.newStatus;
            }
            if (it.isCbo && it.newBudgetRs > 0 && Number(it.newBudgetRs) !== Number(it.curBudgetRs)) {
              campPayload.daily_budget = String(Math.round(Number(it.newBudgetRs) * 100));
            }

            const msgParts = [];
            let updatedAboActive = null;
            let updatedAboAll = null;

            if (Object.keys(campPayload).length > 0) {
              const r = await metaRequest(`/${it.id}`, 'POST', campPayload, acct.token, 2, { accountName: acct.name, shouldStop, entityType: 'campaign', entityId: it.id });
              if (r && r.error) throw new Error(parseMetaError(r));
              if (campPayload.name) msgParts.push(`Renamed -> "${campPayload.name}"`);
              if (campPayload.status) msgParts.push(`Status ${campPayload.status}`);
              if (campPayload.daily_budget) msgParts.push(`Budget ₹${Math.round(Number(it.newBudgetRs))}`);
            }

            if (!it.isCbo && it.aboBudgetEdit) {
              const aboRes = await applyAboCampaignBudgetEdit(acct, it, shouldStop);
              if (aboRes) {
                msgParts.push(aboRes.message);
                updatedAboActive = aboRes.summaryActive;
                updatedAboAll = aboRes.summaryAll;
              }
            }

            if (it.newAdSetBidRs > 0 && (it.forceAdSetBid || it.bidMixed || Number(it.newAdSetBidRs) !== Number(it.curAdSetBidRs))) {
              const allSets = [];
              await fetchAllMeta(
                `/${it.id}/adsets?fields=id,bid_amount,bid_strategy,effective_status,status&limit=200`,
                acct.token,
                as => allSets.push(as),
                { accountName: acct.name, maxPages: 10, shouldStop }
              );
              const validSets = allSets.filter(a => a && a.effective_status !== 'DELETED' && a.effective_status !== 'ARCHIVED');
              const targetBidPaise = Math.round(Number(it.newAdSetBidRs) * 100);
              let bidOk = 0;
              let alreadySame = 0;
              let bidFail = 0;
              let firstBidErr = '';
              for (let bIdx = 0; bIdx < validSets.length; bIdx += 5) {
                if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
                const bChunk = validSets.slice(bIdx, bIdx + 5);
                await Promise.all(bChunk.map(async asObj => {
                  const isCapStrat = asObj.bid_strategy === 'COST_CAP' || asObj.bid_strategy === 'LOWEST_COST_WITH_BID_CAP';
                  const curPaise = parseInt(asObj.bid_amount || 0, 10) || 0;
                  if (isCapStrat && curPaise === targetBidPaise) {
                    alreadySame++;
                    return;
                  }
                  const bidPayload = { bid_amount: String(targetBidPaise) };
                  if (!isCapStrat) bidPayload.bid_strategy = 'COST_CAP';
                  const br = await metaRequest(`/${asObj.id}`, 'POST', bidPayload, acct.token, 1, { accountName: acct.name, shouldStop });
                  if (!br || !br.error) bidOk++;
                  else {
                    bidFail++;
                    if (!firstBidErr) firstBidErr = parseMetaError(br);
                  }
                }));
              }
              if (bidOk === 0 && alreadySame === 0 && bidFail > 0) {
                throw new Error(firstBidErr || 'Failed to update ad set bids');
              }
              const doneCnt = bidOk + alreadySame;
              msgParts.push(`Bid ₹${Math.round(Number(it.newAdSetBidRs))} on ${doneCnt}/${validSets.length} adsets${bidFail ? ` (${bidFail} failed: ${firstBidErr})` : ''}`);
            }

            if (it.newAdSetRoas > 0 && (it.forceAdSetRoas || it.roasMixed || Number(it.newAdSetRoas) !== Number(it.curAdSetRoas))) {
              const floorVal = Math.round(Number(it.newAdSetRoas) * 10000);
              if (it.isCbo && String(it.bidStrategy || '').toUpperCase() !== 'LOWEST_COST_WITH_MIN_ROAS') {
                await metaRequest(`/${it.id}`, 'POST', { bid_strategy: 'LOWEST_COST_WITH_MIN_ROAS' }, acct.token, 1, { accountName: acct.name, shouldStop }).catch(() => { });
              }
              const allSets = [];
              await fetchAllMeta(
                `/${it.id}/adsets?fields=id,bid_strategy,bid_constraints,optimization_goal,effective_status,status&limit=200`,
                acct.token,
                as => allSets.push(as),
                { accountName: acct.name, maxPages: 10, shouldStop }
              );
              const runSets = allSets.filter(a => a && a.effective_status !== 'DELETED' && a.effective_status !== 'ARCHIVED');
              let roasOk = 0;
              let roasFail = 0;
              let firstRoasErr = '';
              for (let bIdx = 0; bIdx < runSets.length; bIdx += 5) {
                if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
                await Promise.all(runSets.slice(bIdx, bIdx + 5).map(async asObj => {
                  const rp = { bid_constraints: JSON.stringify({ roas_average_floor: floorVal }) };
                  if (!it.isCbo) rp.bid_strategy = 'LOWEST_COST_WITH_MIN_ROAS';
                  const rr = await metaRequest(`/${asObj.id}`, 'POST', rp, acct.token, 1, { accountName: acct.name, shouldStop });
                  if (!rr || !rr.error) roasOk++;
                  else {
                    roasFail++;
                    if (!firstRoasErr) firstRoasErr = parseMetaError(rr);
                  }
                }));
              }
              if (roasOk === 0 && roasFail > 0) throw new Error(firstRoasErr || 'Failed to update ROAS on ad sets');
              msgParts.push(`ROAS ${Number(it.newAdSetRoas)}x on ${roasOk}/${runSets.length} adsets${roasFail ? ` (${roasFail} failed: ${firstRoasErr})` : ''}`);
            }

            if (!msgParts.length) return { id: it.id, name: it.name || it.id, account: acct.name, ok: false, message: 'No changes detected' };
            return { id: it.id, name: campPayload.name || it.name || it.id, updatedName: campPayload.name || null, account: acct.name, ok: true, message: msgParts.join(' · '), updatedAboActive, updatedAboAll };
          } else if (mode === 'ads') {
            const trimmedNewName = it.newName != null ? String(it.newName).trim() : '';
            const curAdName = String(it.curName || it.name || '').trim();
            const hasRename = !!(trimmedNewName && trimmedNewName !== curAdName);
            const hasStatus = !!(it.newStatus && (it.newStatus === 'ACTIVE' || it.newStatus === 'PAUSED') && it.newStatus !== it.curStatus);
            if (!hasRename && !hasStatus) {
              return { id: it.id, name: it.name || it.id, account: acct.name, ok: false, message: 'No changes detected' };
            }
            const adParts = [];
            if (hasRename) {
              const rn = await metaRequest(`/${it.id}`, 'POST', { name: trimmedNewName }, acct.token, 2, { accountName: acct.name, shouldStop });
              if (rn && rn.error) throw new Error(parseMetaError(rn));
              adParts.push(`Renamed -> "${trimmedNewName}"`);
            }
            if (hasStatus) {
              const out = await updateAdStatusWithCreativeFallback(acct, it.id, it.newStatus, trimmedNewName || it.name || '', shouldStop);
              adParts.push(out.cleaned ? `Status ${it.newStatus} (cleaned creative)` : `Status ${it.newStatus}`);
            }
            return { id: it.id, name: trimmedNewName || it.name || it.id, updatedName: hasRename ? trimmedNewName : null, account: acct.name, ok: true, message: adParts.join(' · ') };
          } else {
            const payload = {};
            const trimmedNewName = it.newName != null ? String(it.newName).trim() : '';
            const curSetName = String(it.curName || it.name || '').trim();
            if (trimmedNewName && trimmedNewName !== curSetName) {
              payload.name = trimmedNewName;
            }
            if (it.newStatus && (it.newStatus === 'ACTIVE' || it.newStatus === 'PAUSED') && it.newStatus !== it.curStatus) {
              payload.status = it.newStatus;
            }
            if (!it.isCbo && it.newBudgetRs > 0 && Number(it.newBudgetRs) !== Number(it.curBudgetRs)) {
              payload.daily_budget = String(Math.round(Number(it.newBudgetRs) * 100));
            }
            if (it.newBidRs > 0 && Number(it.newBidRs) !== Number(it.curBidRs)) {
              payload.bid_amount = String(Math.round(Number(it.newBidRs) * 100));
              if (it.bidStrategy !== 'COST_CAP' && it.bidStrategy !== 'LOWEST_COST_WITH_BID_CAP') {
                payload.bid_strategy = 'COST_CAP';
              }
            }
            if (it.newRoas > 0 && Number(it.newRoas) !== Number(it.curRoas)) {
              payload.bid_constraints = JSON.stringify({ roas_average_floor: Math.round(Number(it.newRoas) * 10000) });
              if (!it.isCbo && it.bidStrategy !== 'LOWEST_COST_WITH_MIN_ROAS') {
                payload.bid_strategy = 'LOWEST_COST_WITH_MIN_ROAS';
              }
            }
            if (!Object.keys(payload).length) {
              return { id: it.id, name: it.name || it.id, account: acct.name, ok: false, message: it.isCbo ? 'No valid changes (CBO budget is on Campaign)' : 'No changes detected' };
            }
            const r = await metaRequest(`/${it.id}`, 'POST', payload, acct.token, 2, { accountName: acct.name, shouldStop, entityType: 'adset', entityId: it.id });
            if (r && r.error) throw new Error(parseMetaError(r));

            const parts = [];
            if (payload.name) parts.push(`Renamed -> "${payload.name}"`);
            if (payload.status) parts.push(payload.status);
            if (payload.daily_budget) parts.push(`Budget ₹${Math.round(Number(it.newBudgetRs))}`);
            if (payload.bid_amount) parts.push(`Bid ₹${Math.round(Number(it.newBidRs))}`);
            if (payload.bid_constraints) parts.push(`ROAS ${Number(it.newRoas)}x`);
            return { id: it.id, name: payload.name || it.name || it.id, updatedName: payload.name || null, account: acct.name, ok: true, message: parts.join(' · ') };
          }
        } catch (e) {
          return { id: it.id, name: it.name || it.id, account: acct.name, ok: false, message: e.message };
        }
      }));
      results.push(...chunkRes);
      chunk.forEach(it => ctx.markDone(it));
    }

    const acctResults = results.filter(r => r.account === acct.name);
    const okCnt = acctResults.filter(r => r.ok).length;
    appendPanelEditLogs(acctResults.map(r => ({
      user: userName,
      account: acct.name,
      action: mode === 'campaigns' ? 'Campaign Edit' : (mode === 'adsets' ? 'AdSet Edit' : 'Ad Edit'),
      level: mode,
      targetId: r.id,
      targetName: r.name || r.id,
      change: r.message,
      ok: r.ok,
      error: r.ok ? '' : r.message
    })));
    appendTeamActivity({
      user: userName,
      module: 'Panel Control',
      account: acct.name,
      summary: `Updated ${okCnt}/${list.length} ${mode}`
    });
  });

  return { ok: true, results };
}

async function cloneCreativeToTargetAccount(srcAcct, tgtAcct, ad, tgtPageId, sponsorPageId, parsedAdset, offersByProduct, uploadCache, shouldStop) {
  const cr = ad.creative || {};
  const crId = cr.id ? String(cr.id) : '';
  const cacheKey = `panelxcr:${srcAcct.name}->${tgtAcct.name}:${crId || ad.id}:${sponsorPageId || 'own'}`;
  if (uploadCache.has(cacheKey)) return uploadCache.get(cacheKey);

  const run = async () => {
    const fullCr = crId
      ? await metaRequest(`/${crId}?fields=id,name,object_story_spec,asset_feed_spec,thumbnail_url,image_hash,video_id`, 'GET', null, srcAcct.token, 2, { accountName: srcAcct.name, shouldStop }).catch(() => cr)
      : cr;
    const story = (fullCr && fullCr.object_story_spec) || {};
    const afs = (fullCr && fullCr.asset_feed_spec) || {};
    const vData = story.video_data || {};
    const lData = story.link_data || {};

    const adProd = ownProductOfName(ad.name) || (parsedAdset && parsedAdset.product) || 'AT';
    const copyFallback = getAdCopyForLang((parsedAdset && parsedAdset.lang) || 'Hindi', adProd);
    const customCopy = {
      primaryText: vData.message || lData.message || (afs.bodies && afs.bodies[0] && afs.bodies[0].text) || copyFallback.primaryText,
      headline: vData.title || lData.name || (afs.titles && afs.titles[0] && afs.titles[0].text) || copyFallback.headline,
      description: vData.link_description || lData.description || (afs.descriptions && afs.descriptions[0] && afs.descriptions[0].text) || copyFallback.description || '',
      cta: (vData.call_to_action && vData.call_to_action.type && vData.call_to_action.type !== 'WHATSAPP_MESSAGE')
        ? vData.call_to_action.type
        : ((lData.call_to_action && lData.call_to_action.type && lData.call_to_action.type !== 'WHATSAPP_MESSAGE')
          ? lData.call_to_action.type
          : ((afs.call_to_action_types && afs.call_to_action_types[0] && afs.call_to_action_types[0] !== 'WHATSAPP_MESSAGE')
            ? afs.call_to_action_types[0]
            : (copyFallback.cta || 'ORDER_NOW')))
    };
    const destUrl = effectiveDestUrl(
      tgtAcct,
      (vData.call_to_action && vData.call_to_action.value && vData.call_to_action.value.link)
        || lData.link
        || (afs.link_urls && afs.link_urls[0] && afs.link_urls[0].website_url)
        || '',
      adProd
    );

    const vidId = (fullCr && fullCr.video_id)
      || vData.video_id
      || (afs.videos && afs.videos[0] && afs.videos[0].video_id)
      || '';
    if (vidId) {
      const vMeta = await metaRequest(`/${vidId}?fields=source,picture,title`, 'GET', null, srcAcct.token, 2, { accountName: srcAcct.name, shouldStop }).catch(() => null);
      if (vMeta && vMeta.source) {
        const up = await uploadVideoToMeta(tgtAcct, { source: 'url', url: vMeta.source, name: `${ad.name || vidId}.mp4` }, shouldStop);
        return createVideoCreative(tgtAcct, {
          name: `${ad.name || 'Ad'} (${tgtAcct.name})`,
          pageId: tgtPageId,
          sponsorPageId,
          videoId: up.videoId,
          thumbUrl: up.thumbUrl,
          thumbHash: up.thumbHash,
          destUrl,
          copy: customCopy
        });
      }
    }

    // Resolve image URL via adimages hash lookup first for full quality, then story/thumbnail URL
    const imgHash = (fullCr && fullCr.image_hash) || lData.image_hash || (afs.images && afs.images[0] && afs.images[0].hash) || '';
    let imgUrl = lData.picture || vData.image_url || (fullCr && fullCr.thumbnail_url) || '';
    if (imgHash && !vidId) {
      const imgRes = await metaRequest(`/${srcAcct.id}/adimages?hashes=${encodeURIComponent(JSON.stringify([imgHash]))}&fields=hash,permalink_url,url`, 'GET', null, srcAcct.token, 1, { accountName: srcAcct.name, shouldStop }).catch(() => null);
      const hit = imgRes && imgRes.data && imgRes.data[0];
      if (hit && (hit.permalink_url || hit.url)) imgUrl = hit.permalink_url || hit.url;
    }
    if (imgUrl && !vidId) {
      const upHash = await uploadImageToMeta(tgtAcct, { source: 'url', url: imgUrl, name: `${ad.name || 'image'}.jpg` }, shouldStop);
      return createSingleCreative(tgtAcct, {
        name: `${ad.name || 'Ad'} (${tgtAcct.name})`,
        pageId: tgtPageId,
        sponsorPageId,
        imageHash: upHash,
        destUrl,
        copy: customCopy
      });
    }

    // Drive fallback by creative number + parsed Product/Root/Lang
    const adNum = adNumberFromName(ad.name);
    if (adNum > 0 && parsedAdset && parsedAdset.valid && parsedAdset.offer && parsedAdset.lang) {
      const dr = await listFilesInDriveFolder(parsedAdset.product || 'AT', parsedAdset.offer, parsedAdset.lang, adNum);
      const matchGroup = (dr.files || []).find(g => Number(g.num) === Number(adNum));
      if (matchGroup) {
        const targetFile = matchGroup.single || matchGroup.fb || matchGroup.ig;
        if (targetFile && targetFile.type === 'video') {
          const up = await uploadVideoToMeta(tgtAcct, targetFile, shouldStop);
          return createVideoCreative(tgtAcct, {
            name: `${ad.name || 'Ad'} (${tgtAcct.name})`,
            pageId: tgtPageId,
            sponsorPageId,
            videoId: up.videoId,
            thumbUrl: up.thumbUrl,
            thumbHash: up.thumbHash,
            destUrl,
            copy: customCopy
          });
        }
        if (targetFile) {
          const upHash = await uploadImageToMeta(tgtAcct, targetFile, shouldStop);
          return createSingleCreative(tgtAcct, {
            name: `${ad.name || 'Ad'} (${tgtAcct.name})`,
            pageId: tgtPageId,
            sponsorPageId,
            imageHash: upHash,
            destUrl,
            copy: customCopy
          });
        }
      }
    }

    throw new Error(`Could not transfer creative "${ad.name}" (Meta did not expose media URL & Drive match not found).`);
  };

  const p = run().catch(err => {
    uploadCache.delete(cacheKey);
    throw err;
  });
  uploadCache.set(cacheKey, p);
  return p;
}

function isEntityActiveForClone(entity, parentCampActive = true) {
  if (!entity || typeof entity !== 'object') return false;
  const status = String(entity.status || '').toUpperCase();
  const eff = String(entity.effective_status || '').toUpperCase();
  if (eff === 'DELETED' || eff === 'ARCHIVED' || status === 'DELETED' || status === 'ARCHIVED' || status === 'PAUSED') {
    return false;
  }
  if (parentCampActive) {
    return eff === 'ACTIVE' && (!status || status === 'ACTIVE');
  }
  // Parent campaign was paused: keep children whose own status is ACTIVE, skip individually paused ones
  if (eff === 'PAUSED' || eff === 'ADSET_PAUSED') return false;
  return status === 'ACTIVE';
}

async function duplicateCampaignCrossAccount({
  srcAccount,
  targetAccount,
  campaignId,
  name = '',
  customName = '',
  statusOption = 'PAUSED',
  budgetOverrideRs = null,
  bidOverrideRs = null,
  roasOverride = null,
  igOverride = '',
  locationOverride = '',
  userName = 'Team',
  jobId = '',
  keepParentLock = false
}) {
  const st = loadStore();
  const srcAcctName = String(srcAccount || '').toUpperCase();
  const tgtAcctName = String(targetAccount || '').toUpperCase();
  const srcAcct = st.accounts[srcAcctName];
  const tgtAcct = st.accounts[tgtAcctName];
  if (!srcAcct || !srcAcct.token) throw new Error(`Source account ${srcAcctName} not found or missing token.`);
  if (!tgtAcct || !tgtAcct.token) throw new Error(`Target account ${tgtAcctName} not found or missing token.`);

  let lk = { ok: true };
  if (!keepParentLock) {
    lk = acquireAccountLock(tgtAcctName, {
      holder: userName,
      task: `${srcAcctName === tgtAcctName ? 'Duplicate' : 'Cross-Acct Dup'} (${srcAcctName} -> ${tgtAcctName})`,
      detail: name || campaignId,
      jobId
    });
    if (!lk.ok) throw new Error(lk.error);
  }

  const shouldStop = () => isJobStopped(jobId);
  let newCampId = '';

  try {
    const campFields = 'id,name,objective,status,effective_status,daily_budget,lifetime_budget,bid_strategy,special_ad_categories';
    const srcCamp = await metaRequest(`/${campaignId}?fields=${encodeURIComponent(campFields)}`, 'GET', null, srcAcct.token, 2, { accountName: srcAcctName, shouldStop });
    if (!srcCamp || !srcCamp.id) throw new Error(`Failed reading source campaign: ${parseMetaError(srcCamp)}`);

    const defaultDupSuffix = srcAcctName === tgtAcctName ? '(Copy)' : `(${tgtAcctName})`;
    const baseSrcName = String(igOverride || '').trim()
      ? replaceCampaignIgInName(srcCamp.name || name || campaignId, igOverride, st.igPresets)
      : (srcCamp.name || name || campaignId);
    const newCampName = String(customName || '').trim() || `${baseSrcName} ${defaultDupSuffix}`.trim();
    const isCbo = !!(srcCamp.daily_budget || srcCamp.lifetime_budget);
    const hasRoasOverride = roasOverride != null && Number(roasOverride) > 0;
    const hasBidOverride = !hasRoasOverride && bidOverrideRs != null && Number(bidOverrideRs) > 0;
    const campPayload = {
      name: newCampName,
      objective: srcCamp.objective || 'OUTCOME_SALES',
      status: 'PAUSED',
      special_ad_categories: JSON.stringify(Array.isArray(srcCamp.special_ad_categories) ? srcCamp.special_ad_categories : [])
    };
    if (isCbo) {
      if (budgetOverrideRs && Number(budgetOverrideRs) > 0) {
        campPayload.daily_budget = String(Math.round(Number(budgetOverrideRs) * 100));
      } else if (srcCamp.daily_budget) {
        campPayload.daily_budget = String(srcCamp.daily_budget);
      } else if (srcCamp.lifetime_budget) {
        campPayload.lifetime_budget = String(srcCamp.lifetime_budget);
      }
      if (hasRoasOverride) campPayload.bid_strategy = 'LOWEST_COST_WITH_MIN_ROAS';
      else if (hasBidOverride) campPayload.bid_strategy = 'COST_CAP';
      else if (srcCamp.bid_strategy) campPayload.bid_strategy = srcCamp.bid_strategy;
    } else {
      campPayload.is_adset_budget_sharing_enabled = 'false';
    }

    let cRes = await metaRequest(`/${tgtAcct.id}/campaigns`, 'POST', campPayload, tgtAcct.token, 2, { accountName: tgtAcctName, shouldStop });
    if (cRes && cRes.error && /is_adset_budget_sharing_enabled/i.test(parseMetaError(cRes))) {
      delete campPayload.is_adset_budget_sharing_enabled;
      cRes = await metaRequest(`/${tgtAcct.id}/campaigns`, 'POST', campPayload, tgtAcct.token, 2, { accountName: tgtAcctName, shouldStop });
    }
    if (!cRes || !cRes.id) throw new Error(`Failed creating campaign on ${tgtAcctName}: ${parseMetaError(cRes)}`);
    newCampId = String(cRes.id);

    // Pre-resolve optional overrides (Location & IG) once
    let overrideGeo = null;
    const locStr = String(locationOverride || '').trim();
    if (locStr) {
      overrideGeo = await resolveGeo(locStr, tgtAcct.token, { customLocations: st.locations, shouldStop });
      if (!overrideGeo || !Object.keys(overrideGeo).length) {
        throw new Error(`Could not resolve Location override "${locStr}" for ${tgtAcctName}.`);
      }
    }
    const igStr = String(igOverride || '').trim();
    let overrideIgMode = '';
    let overrideIgSpec = null;
    if (igStr) {
      if (/^broad$/i.test(igStr)) {
        overrideIgMode = 'broad';
      } else {
        overrideIgSpec = await resolveIGTargeting(igStr, tgtAcct.token, tgtAcct.id);
        if (!overrideIgSpec || !overrideIgSpec.length) {
          throw new Error(`Could not resolve IG override "${igStr}" for ${tgtAcctName}.`);
        }
        overrideIgMode = 'set';
      }
    }

    const srcCampActive = String(srcCamp.effective_status || srcCamp.status || '').toUpperCase() === 'ACTIVE';
    // Fetch only ACTIVE ad sets (or CAMPAIGN_PAUSED if parent campaign itself was paused); never duplicate paused ad sets/ads
    const asFields = 'id,name,status,effective_status,daily_budget,lifetime_budget,bid_amount,bid_strategy,bid_constraints,billing_event,optimization_goal,targeting,promoted_object,attribution_spec,pacing_type,destination_type,ads.limit(100){id,name,status,effective_status,creative{id,name,object_story_spec,asset_feed_spec,branded_content_sponsor_page_id}}';
    const allowedAsEff = srcCampActive ? ['ACTIVE'] : ['ACTIVE', 'CAMPAIGN_PAUSED'];
    const rawAdsets = [];
    await fetchAllMeta(
      `/${campaignId}/adsets?fields=${encodeURIComponent(asFields)}&effective_status=${encodeURIComponent(JSON.stringify(allowedAsEff))}&limit=100`,
      srcAcct.token,
      as => { if (as && as.id) rawAdsets.push(as); },
      { accountName: srcAcctName, maxPages: 10, shouldStop }
    );
    const srcAdsets = rawAdsets.filter(as => isEntityActiveForClone(as, srcCampActive));
    if (!srcAdsets.length) {
      await rollbackEmptyCampaign(tgtAcct, newCampId);
      throw new Error('Source campaign has no active ad sets to duplicate (paused ad sets are skipped).');
    }

    const tgtPageId = await resolveAccountPageId(tgtAcct, shouldStop);
    const passes = resolveAccountPolicyPasses(tgtAcct, { mode: 'config', hasSponsorInTemplate: false });
    const [offersAT, offersMT] = await Promise.all([
      getRootsForProduct('AT').catch(() => []),
      getRootsForProduct('MT').catch(() => [])
    ]);
    const offersByProduct = { AT: offersAT, MT: offersMT };
    const uploadCache = new Map();

    let createdAdsets = 0;
    let createdAds = 0;
    const warnings = [];

    await runBoundedPool(srcAdsets, 4, async srcAs => {
      if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
      let rawAds = (srcAs.ads && Array.isArray(srcAs.ads.data)) ? srcAs.ads.data : [];
      if (srcAs.ads && srcAs.ads.paging && srcAs.ads.paging.next) {
        const pagedAds = [];
        const adFields = 'id,name,status,effective_status,creative{id,name,object_story_spec,asset_feed_spec,branded_content_sponsor_page_id}';
        const adFilter = encodeURIComponent(JSON.stringify([{ field: 'effective_status', operator: 'IN', value: allowedAsEff }]));
        await fetchAllMeta(
          `/${srcAs.id}/ads?fields=${encodeURIComponent(adFields)}&filtering=${adFilter}&limit=200`,
          srcAcct.token,
          ad => { if (ad && ad.id) pagedAds.push(ad); },
          { accountName: srcAcctName, maxPages: 10, shouldStop }
        );
        rawAds = pagedAds;
      }
      const adsToClone = rawAds.filter(a => isEntityActiveForClone(a, srcCampActive));
      if (!adsToClone.length) {
        warnings.push(`Skipped AdSet "${srcAs.name}" (0 active ads — paused ads skipped).`);
        return;
      }

      const parsed = parseAdSetFlexible(srcAs.name, srcCamp.name, offersByProduct);
      const asPayload = {
        name: srcAs.name || `${newCampName} Set`,
        campaign_id: newCampId,
        billing_event: srcAs.billing_event || 'IMPRESSIONS',
        optimization_goal: srcAs.optimization_goal || 'OFFSITE_CONVERSIONS',
        status: 'PAUSED'
      };
      if (!isCbo) {
        if (budgetOverrideRs && Number(budgetOverrideRs) > 0) {
          asPayload.daily_budget = String(Math.round(Number(budgetOverrideRs) * 100));
        } else if (srcAs.daily_budget) {
          asPayload.daily_budget = String(srcAs.daily_budget);
        } else if (srcAs.lifetime_budget) {
          asPayload.lifetime_budget = String(srcAs.lifetime_budget);
        }
      }
      if (hasRoasOverride) {
        asPayload.optimization_goal = 'VALUE';
        asPayload.bid_constraints = JSON.stringify({ roas_average_floor: Math.round(Number(roasOverride) * 10000) });
        if (!isCbo) asPayload.bid_strategy = 'LOWEST_COST_WITH_MIN_ROAS';
      } else if (hasBidOverride) {
        if (asPayload.optimization_goal === 'VALUE' || asPayload.optimization_goal === 'ADVERTISER_SILOED_VALUE') {
          asPayload.optimization_goal = 'OFFSITE_CONVERSIONS';
        }
        asPayload.bid_amount = String(Math.round(Number(bidOverrideRs) * 100));
        if (!isCbo) asPayload.bid_strategy = 'COST_CAP';
      } else {
        if (srcAs.bid_amount) asPayload.bid_amount = String(srcAs.bid_amount);
        if (srcAs.bid_constraints) {
          asPayload.bid_constraints = typeof srcAs.bid_constraints === 'string' ? srcAs.bid_constraints : JSON.stringify(srcAs.bid_constraints);
        }
        if (srcAs.bid_strategy) {
          if (!isCbo) {
            if (/^(COST_CAP|LOWEST_COST_WITH_BID_CAP)$/.test(String(srcAs.bid_strategy)) && !srcAs.bid_amount) {
              asPayload.bid_strategy = 'LOWEST_COST_WITHOUT_CAP';
            } else {
              asPayload.bid_strategy = srcAs.bid_strategy;
            }
          }
        }
      }
      if (srcAs.destination_type && srcAs.destination_type !== 'UNDEFINED') asPayload.destination_type = srcAs.destination_type;
      if (srcAs.attribution_spec) asPayload.attribution_spec = JSON.stringify(srcAs.attribution_spec);
      if (srcAs.pacing_type) asPayload.pacing_type = JSON.stringify(srcAs.pacing_type);

      // Remap Pixel to Target Account's pixel
      if (tgtAcct.pixel) {
        const srcEv = (srcAs.promoted_object && srcAs.promoted_object.custom_event_type) || 'PURCHASE';
        asPayload.promoted_object = JSON.stringify({ pixel_id: tgtAcct.pixel, custom_event_type: srcEv });
      }
      if (srcAs.targeting || overrideGeo || overrideIgMode) {
        const rawTgt = srcAs.targeting ? (typeof srcAs.targeting === 'string' ? JSON.parse(srcAs.targeting) : srcAs.targeting) : {};
        const nextTgt = sanitizeTargetingAdvantageOff(rawTgt);
        if (overrideGeo && Object.keys(overrideGeo).length) {
          nextTgt.geo_locations = JSON.parse(JSON.stringify(overrideGeo));
        }
        if (overrideIgMode === 'broad') {
          delete nextTgt.flexible_spec;
        } else if (overrideIgMode === 'set' && overrideIgSpec) {
          nextTgt.flexible_spec = JSON.parse(JSON.stringify(overrideIgSpec));
        }
        asPayload.targeting = JSON.stringify(sanitizeTargetingAdvantageOff(nextTgt));
      }

      let asRes = await metaRequest(`/${tgtAcct.id}/adsets`, 'POST', asPayload, tgtAcct.token, 2, { accountName: tgtAcctName, shouldStop });
      if (asRes && asRes.error && await freeQuotaForMetaError(tgtAcct, parseMetaError(asRes), 20)) {
        asRes = await metaRequest(`/${tgtAcct.id}/adsets`, 'POST', asPayload, tgtAcct.token, 1, { accountName: tgtAcctName, shouldStop });
      }
      if (!asRes || !asRes.id) {
        warnings.push(`AdSet "${srcAs.name}": ${parseMetaError(asRes)}`);
        return;
      }
      const newAsId = String(asRes.id);

      let adsOkHere = 0;
      await runBoundedPool(adsToClone, 4, async ad => {
        if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
        for (const pm of passes) {
          const clonedName = `${String(ad.name || 'Ad').trim()}${pm.suffix}`;
          try {
            let crId = '';
            const sameAccountDirectOk = srcAcctName === tgtAcctName
              && ad.creative && ad.creative.id
              && String(pm.sponsorPageId || '') === String(ad.creative.branded_content_sponsor_page_id || '');
            if (sameAccountDirectOk) {
              crId = String(ad.creative.id);
            } else {
              crId = await cloneCreativeToTargetAccount(srcAcct, tgtAcct, ad, tgtPageId, pm.sponsorPageId, parsed, offersByProduct, uploadCache, shouldStop);
            }
            const adPayload = {
              name: clonedName,
              adset_id: newAsId,
              creative: JSON.stringify({ creative_id: crId }),
              status: statusOption === 'ACTIVE' ? 'ACTIVE' : 'PAUSED'
            };
            let adRes = await metaRequest(`/${tgtAcct.id}/ads`, 'POST', adPayload, tgtAcct.token, 2, { accountName: tgtAcctName, shouldStop });
            if (adRes && adRes.error && /1359036|too many adgroups/i.test(parseMetaError(adRes))) {
              await freeAccountQuotaWithLock(tgtAcct, 10);
              adRes = await metaRequest(`/${tgtAcct.id}/ads`, 'POST', adPayload, tgtAcct.token, 1, { accountName: tgtAcctName, shouldStop });
            }
            if (!adRes || !adRes.id) throw new Error(parseMetaError(adRes));
            createdAds++;
            adsOkHere++;
          } catch (e) {
            warnings.push(`${clonedName}: ${e.message}`);
          }
        }
      });

      if (adsOkHere === 0) {
        await rollbackEmptyAdSet(tgtAcct, newAsId);
        warnings.push(`Rolled back empty AdSet "${srcAs.name}" (0 ads copied).`);
        return;
      }
      if (statusOption === 'ACTIVE') {
        await metaRequest(`/${newAsId}`, 'POST', { status: 'ACTIVE' }, tgtAcct.token, 1, { accountName: tgtAcctName, shouldStop });
      }
      createdAdsets++;
    });

    if (createdAdsets === 0) {
      await rollbackEmptyCampaign(tgtAcct, newCampId);
      throw new Error(warnings[0] || `All ad sets failed copying into ${tgtAcctName} (empty campaign rolled back).`);
    }

    if (statusOption === 'ACTIVE') {
      await metaRequest(`/${newCampId}`, 'POST', { status: 'ACTIVE' }, tgtAcct.token, 1, { accountName: tgtAcctName, shouldStop });
    }

    const overrideNotes = [
      budgetOverrideRs && Number(budgetOverrideRs) > 0 ? `Budget ₹${Math.round(Number(budgetOverrideRs))}` : '',
      hasRoasOverride ? `ROAS ${Number(roasOverride)}x` : (hasBidOverride ? `Bid ₹${Math.round(Number(bidOverrideRs))}` : ''),
      igStr ? `IG ${igStr}` : '',
      locStr ? `Loc ${locStr}` : ''
    ].filter(Boolean).join(', ');
    appendPanelEditLogs([{
      user: userName,
      account: srcAcctName === tgtAcctName ? tgtAcctName : `${srcAcctName} -> ${tgtAcctName}`,
      action: srcAcctName === tgtAcctName ? 'Duplicate' : 'Cross-Account Clone',
      level: 'campaigns',
      targetId: newCampId,
      targetName: `${srcCamp.name || campaignId} -> ${newCampName}`,
      change: `${createdAdsets} sets, ${createdAds} ads (${statusOption})${overrideNotes ? ` · ${overrideNotes}` : ''}${warnings.length ? ` · ${warnings.length} warning(s)` : ''}`,
      ok: true
    }]);
    appendTeamActivity({
      user: userName,
      module: 'Panel Control',
      account: tgtAcctName,
      summary: `Duplicated ${srcAcctName} campaign "${srcCamp.name}" -> ${tgtAcctName} "${newCampName}" (${createdAdsets} sets, ${createdAds} ads${overrideNotes ? `, ${overrideNotes}` : ''})`
    });

    return {
      ok: true,
      newId: newCampId,
      newName: newCampName,
      targetAccount: tgtAcctName,
      createdAdsets,
      createdAds,
      warnings,
      status: statusOption
    };
  } catch (err) {
    if (newCampId) {
      await rollbackEmptyCampaign(tgtAcct, newCampId).catch(() => { });
    }
    throw err;
  } finally {
    if (!keepParentLock) releaseAccountLock(tgtAcctName, jobId);
  }
}

async function duplicateAdSetSameCampaignFallback(acct, srcAdsetId, newName, statusOption, userName, shouldStop) {
  const fields = 'id,name,campaign_id,daily_budget,lifetime_budget,bid_amount,bid_strategy,bid_constraints,billing_event,optimization_goal,targeting,promoted_object,attribution_spec,pacing_type,destination_type,campaign{id,name,daily_budget,lifetime_budget},ads.limit(100){id,name,status,effective_status,creative{id,name,object_story_spec,asset_feed_spec,branded_content_sponsor_page_id}}';
  const srcAs = await metaRequest(`/${srcAdsetId}?fields=${encodeURIComponent(fields)}`, 'GET', null, acct.token, 2, { accountName: acct.name, shouldStop });
  if (!srcAs || !srcAs.id || !srcAs.campaign_id) {
    throw new Error(`Could not read source ad set ${srcAdsetId}: ${parseMetaError(srcAs)}`);
  }
  const camp = srcAs.campaign || {};
  const isCbo = !!(camp.daily_budget || camp.lifetime_budget);
  const asPayload = {
    name: newName,
    campaign_id: String(srcAs.campaign_id),
    billing_event: srcAs.billing_event || 'IMPRESSIONS',
    optimization_goal: srcAs.optimization_goal || 'OFFSITE_CONVERSIONS',
    status: 'PAUSED'
  };
  if (!isCbo) {
    if (srcAs.daily_budget) asPayload.daily_budget = String(srcAs.daily_budget);
    else if (srcAs.lifetime_budget) asPayload.lifetime_budget = String(srcAs.lifetime_budget);
  }
  if (srcAs.bid_amount) asPayload.bid_amount = String(srcAs.bid_amount);
  if (srcAs.bid_constraints) {
    asPayload.bid_constraints = typeof srcAs.bid_constraints === 'string' ? srcAs.bid_constraints : JSON.stringify(srcAs.bid_constraints);
  }
  if (srcAs.bid_strategy && !isCbo) {
    if (/^(COST_CAP|LOWEST_COST_WITH_BID_CAP)$/.test(String(srcAs.bid_strategy)) && !srcAs.bid_amount) {
      asPayload.bid_strategy = 'LOWEST_COST_WITHOUT_CAP';
    } else {
      asPayload.bid_strategy = srcAs.bid_strategy;
    }
  }
  if (srcAs.destination_type && srcAs.destination_type !== 'UNDEFINED') asPayload.destination_type = srcAs.destination_type;
  if (srcAs.attribution_spec) asPayload.attribution_spec = JSON.stringify(srcAs.attribution_spec);
  if (srcAs.pacing_type) asPayload.pacing_type = JSON.stringify(srcAs.pacing_type);
  if (acct.pixel) {
    const srcEv = (srcAs.promoted_object && srcAs.promoted_object.custom_event_type) || 'PURCHASE';
    asPayload.promoted_object = JSON.stringify({ pixel_id: acct.pixel, custom_event_type: srcEv });
  } else if (srcAs.promoted_object) {
    asPayload.promoted_object = typeof srcAs.promoted_object === 'string' ? srcAs.promoted_object : JSON.stringify(srcAs.promoted_object);
  }
  if (srcAs.targeting) {
    const rawTgt = typeof srcAs.targeting === 'string' ? JSON.parse(srcAs.targeting) : srcAs.targeting;
    asPayload.targeting = JSON.stringify(sanitizeTargetingAdvantageOff(rawTgt));
  }

  let asRes = await metaRequest(`/${acct.id}/adsets`, 'POST', asPayload, acct.token, 2, { accountName: acct.name, shouldStop });
  if (asRes && asRes.error && await freeQuotaForMetaError(acct, parseMetaError(asRes), 20)) {
    asRes = await metaRequest(`/${acct.id}/adsets`, 'POST', asPayload, acct.token, 1, { accountName: acct.name, shouldStop });
  }
  if (!asRes || !asRes.id) throw new Error(`Fallback AdSet create failed: ${parseMetaError(asRes)}`);
  const newAsId = String(asRes.id);

  const srcAds = ((srcAs.ads && srcAs.ads.data) || []).filter(a => {
    const eff = String(a.effective_status || a.status || '').toUpperCase();
    return eff !== 'DELETED' && eff !== 'ARCHIVED';
  });
  const activeAds = srcAds.filter(a => String(a.effective_status || a.status || '').toUpperCase() === 'ACTIVE');
  const adsToClone = activeAds.length ? activeAds : srcAds;

  let adsOk = 0;
  let lastAdErr = '';
  if (adsToClone.length) {
    const tgtPageId = await resolveAccountPageId(acct, shouldStop);
    const passes = resolveAccountPolicyPasses(acct, { mode: 'config', hasSponsorInTemplate: false });
    const [offersAT, offersMT] = await Promise.all([getRootsForProduct('AT').catch(() => []), getRootsForProduct('MT').catch(() => [])]);
    const offersByProduct = { AT: offersAT, MT: offersMT };
    const parsed = parseAdSetFlexible(srcAs.name || '', camp.name || '', offersByProduct);
    const uploadCache = new Map();

    await runBoundedPool(adsToClone, 4, async ad => {
      if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
      const crIdSrc = ad.creative && ad.creative.id ? String(ad.creative.id) : '';
      let doneThisAd = false;
      if (crIdSrc) {
        const directRes = await metaRequest(`/${acct.id}/ads`, 'POST', {
          name: String(ad.name || 'Ad').trim(),
          adset_id: newAsId,
          creative: JSON.stringify({ creative_id: crIdSrc }),
          status: statusOption === 'ACTIVE' ? 'ACTIVE' : 'PAUSED'
        }, acct.token, 1, { accountName: acct.name, shouldStop }).catch(e => ({ error: { message: e.message } }));
        if (directRes && directRes.id) {
          adsOk++;
          doneThisAd = true;
        } else {
          lastAdErr = parseMetaError(directRes);
        }
      }
      if (!doneThisAd) {
        for (const pm of passes) {
          try {
            const crId = await cloneCreativeToTargetAccount(acct, acct, ad, tgtPageId, pm.sponsorPageId, parsed, offersByProduct, uploadCache, shouldStop);
            const adRes = await metaRequest(`/${acct.id}/ads`, 'POST', {
              name: `${String(ad.name || 'Ad').trim()}${pm.suffix}`,
              adset_id: newAsId,
              creative: JSON.stringify({ creative_id: crId }),
              status: statusOption === 'ACTIVE' ? 'ACTIVE' : 'PAUSED'
            }, acct.token, 1, { accountName: acct.name, shouldStop });
            if (adRes && adRes.id) adsOk++;
            else lastAdErr = parseMetaError(adRes);
          } catch (e) {
            lastAdErr = e.message;
          }
        }
      }
    });
  }

  if (adsToClone.length > 0 && adsOk === 0) {
    await rollbackEmptyAdSet(acct, newAsId);
    throw new Error(lastAdErr || 'AdSet duplicate failed (0 ads could be cloned).');
  }
  if (statusOption === 'ACTIVE') {
    await metaRequest(`/${newAsId}`, 'POST', { status: 'ACTIVE' }, acct.token, 1, { accountName: acct.name, shouldStop });
  }
  return { newId: newAsId, campaignId: String(srcAs.campaign_id), adsOk };
}

async function duplicatePanelEntity({
  type = 'adset',
  account,
  targetAccount = '',
  id,
  name = '',
  customName = '',
  statusOption = 'PAUSED',
  budgetOverrideRs = null,
  bidOverrideRs = null,
  roasOverride = null,
  igOverride = '',
  locationOverride = '',
  userName = 'Team',
  jobId = '',
  keepParentLock = false
}) {
  const st = loadStore();
  const acctName = String(account || '').toUpperCase();
  const tgtName = String(targetAccount || acctName).toUpperCase();
  if (type === 'campaign') {
    return duplicateCampaignCrossAccount({
      srcAccount: acctName,
      targetAccount: tgtName || acctName,
      campaignId: id,
      name,
      customName,
      statusOption,
      budgetOverrideRs,
      bidOverrideRs,
      roasOverride,
      igOverride,
      locationOverride,
      userName,
      jobId,
      keepParentLock
    });
  }

  const acct = st.accounts[acctName];
  if (!acct || !acct.token) throw new Error(`Account ${acctName} not found or missing token.`);

  const lk = acquireAccountLock(acctName, {
    holder: userName,
    task: `Duplicate ${type}`,
    detail: name || id,
    jobId
  });
  if (!lk.ok) throw new Error(lk.error);

  try {
    const newName = String(customName || '').trim() || incrementSeriesName(name || id);
    const shouldStop = () => isJobStopped(jobId);

    let copyRes = await metaRequest(
      `/${id}/copies`,
      'POST',
      { deep_copy: 'true', status_option: statusOption === 'ACTIVE' ? 'ACTIVE' : 'PAUSED', rename_options: JSON.stringify({ rename_strategy: 'ONLY_TOP_LEVEL_RENAME', rename_suffix: '' }) },
      acct.token,
      2,
      { accountName: acctName, shouldStop }
    );

    if (copyRes && copyRes.error) {
      const errMsg = parseMetaError(copyRes);
      if (await freeQuotaForMetaError(acct, errMsg, 20)) {
        copyRes = await metaRequest(
          `/${id}/copies`,
          'POST',
          { deep_copy: 'true', status_option: statusOption === 'ACTIVE' ? 'ACTIVE' : 'PAUSED', rename_options: JSON.stringify({ rename_strategy: 'ONLY_TOP_LEVEL_RENAME', rename_suffix: '' }) },
          acct.token,
          2,
          { accountName: acctName, shouldStop }
        );
      }
      if (copyRes && copyRes.error && /1359036|1359133|too many adgroups|maximum number of ad sets|rename_options|rename_strategy/i.test(parseMetaError(copyRes))) {
        copyRes = await metaRequest(
          `/${id}/copies`,
          'POST',
          { deep_copy: 'true', status_option: statusOption === 'ACTIVE' ? 'ACTIVE' : 'PAUSED' },
          acct.token,
          2,
          { accountName: acctName, shouldStop }
        );
      }
    }

    let newId = copyRes && (copyRes.copied_campaign_id || copyRes.copied_adset_id || copyRes.copied_ad_id || copyRes.id);
    let campaignId = '';
    if (!newId && type === 'adset') {
      const fb = await duplicateAdSetSameCampaignFallback(acct, id, newName, statusOption, userName, shouldStop);
      newId = fb.newId;
      campaignId = fb.campaignId || '';
    } else if (!newId) {
      throw new Error(`Duplicate failed: ${parseMetaError(copyRes)}`);
    } else {
      await metaRequest(`/${newId}`, 'POST', { name: newName }, acct.token, 1, { accountName: acctName, shouldStop });
      // Pixel always from Settings → Accounts & Quota (copied ad sets may carry another pixel)
      try {
        if (type === 'adset') {
          await enforceAccountPixel(acct, String(newId), undefined, shouldStop);
          const asMeta = await metaRequest(`/${newId}?fields=campaign_id`, 'GET', null, acct.token, 1, { accountName: acctName, shouldStop }).catch(() => null);
          campaignId = (asMeta && asMeta.campaign_id) ? String(asMeta.campaign_id) : '';
        } else if (type === 'campaign') {
          const ch = await metaRequest(`/${newId}/adsets?fields=id,promoted_object&limit=100`, 'GET', null, acct.token, 1, { accountName: acctName, shouldStop });
          for (const as of ((ch && ch.data) || [])) await enforceAccountPixel(acct, as.id, as.promoted_object || null, shouldStop);
        }
      } catch (e) { console.warn('[pixel] duplicate check failed:', e && e.message); }
    }
    appendPanelEditLogs([{
      user: userName,
      account: acctName,
      action: `Duplicate ${type}`,
      level: type === 'adset' ? 'adsets' : (type === 'ad' ? 'ads' : 'campaigns'),
      targetId: String(newId),
      targetName: `${name || id} -> ${newName}`,
      change: `Status ${statusOption}`,
      ok: true
    }]);
    appendTeamActivity({
      user: userName,
      module: 'Panel Control',
      account: acctName,
      summary: `Duplicated ${type} "${name}" -> "${newName}" (${statusOption})`
    });

    return { ok: true, newId: String(newId), newName, campaignId, targetAccount: acctName, status: statusOption };
  } finally {
    if (!keepParentLock) releaseAccountLock(acctName, jobId);
  }
}

async function summarizeGeoPlaces(geoLoc) {
  if (!geoLoc || typeof geoLoc !== 'object') return 'India';
  const parts = [];
  if (Array.isArray(geoLoc.regions) && geoLoc.regions.length) parts.push(...geoLoc.regions.map(r => r.name || r.key));
  if (Array.isArray(geoLoc.cities) && geoLoc.cities.length) parts.push(...geoLoc.cities.map(c => c.name || c.key));
  if (!parts.length && Array.isArray(geoLoc.countries) && geoLoc.countries.length) parts.push(...geoLoc.countries);
  return parts.filter(Boolean).slice(0, 4).join(', ') || 'Custom';
}

async function scanAdsetsGeoExpansion({ accounts = ['ALL'], includePaused = false } = {}) {
  const targetAccts = resolveTargetAccounts(accounts);
  const statusList = includePaused ? ['ACTIVE', 'PAUSED'] : ['ACTIVE'];
  const asFilter = encodeURIComponent(JSON.stringify([{ field: 'effective_status', operator: 'IN', value: statusList }]));
  const fields = 'id,name,effective_status,campaign_id,campaign{id,name,effective_status},targeting';

  const rows = [];
  const errors = [];
  const rateLimitedAccounts = [];

  await mapAccountsBounded(targetAccts, async acct => {
    const snap = getAccountApiSnapshot(acct.name);
    if (snap.inCooldown || snap.status === 'cooldown') {
      rateLimitedAccounts.push({ account: acct.name, cooldownSecLeft: snap.cooldownSecLeft || 300, reason: snap.lastReason || `API usage ${snap.effectivePct}%` });
      return;
    }
    try {
      const list = [];
      await fetchAllMeta(
        `/${acct.id}/adsets?fields=${encodeURIComponent(fields)}&filtering=${asFilter}&limit=250`,
        acct.token,
        as => { if (as && as.id) list.push(as); },
        { accountName: acct.name, maxPages: 12, failFastOnCooldown: true }
      );
      for (const as of list) {
        if (!includePaused && as.campaign && String(as.campaign.effective_status || '').toUpperCase() !== 'ACTIVE') continue;
        const tgt = (as.targeting && typeof as.targeting === 'object') ? as.targeting : {};
        const ta = tgt.targeting_automation || {};
        const ind = ta.individual_setting || {};
        const geoVal = ind.geo;
        const geoState = (geoVal === 1 || geoVal === true) ? 'ON' : (geoVal === 0 || geoVal === false ? 'OFF' : 'DEFAULT');
        rows.push({
          uid: `geo_${acct.name}_${as.id}`,
          account: acct.name,
          adsetId: String(as.id),
          adsetName: as.name || String(as.id),
          campaignId: String(as.campaign_id || (as.campaign && as.campaign.id) || ''),
          campaignName: (as.campaign && as.campaign.name) || '',
          effectiveStatus: as.effective_status || '',
          geoState,
          advAudience: ta.advantage_audience === 1 ? 1 : 0,
          locationsSummary: await summarizeGeoPlaces(tgt.geo_locations)
        });
      }
    } catch (e) {
      if (e.isApiLimit || /API_LIMIT_REACHED/i.test(e.message)) {
        const s2 = getAccountApiSnapshot(acct.name);
        rateLimitedAccounts.push({ account: acct.name, cooldownSecLeft: e.cooldownSecLeft || s2.cooldownSecLeft || 300, reason: e.reason || s2.lastReason || e.message });
      } else {
        errors.push(`${acct.name}: ${e.message}`);
      }
    }
  }, 5);

  const orderRank = s => (s === 'ON' ? 0 : (s === 'DEFAULT' ? 1 : 2));
  rows.sort((a, b) => (orderRank(a.geoState) - orderRank(b.geoState)) || comparePanelRowsBySeries(a, b) || a.adsetName.localeCompare(b.adsetName));

  const summary = {
    total: rows.length,
    onCount: rows.filter(r => r.geoState === 'ON').length,
    defaultCount: rows.filter(r => r.geoState === 'DEFAULT').length,
    offCount: rows.filter(r => r.geoState === 'OFF').length
  };
  return { ok: true, rows, summary, errors, rateLimitedAccounts };
}

async function disableAdsetsGeoExpansion({ items = [], userName = 'Team', jobId = '' } = {}) {
  const st = loadStore();
  const byAcct = new Map();
  for (const it of items) {
    const aName = String(it.account || '').toUpperCase();
    if (!byAcct.has(aName)) byAcct.set(aName, []);
    byAcct.get(aName).push(it);
  }
  const accts = Array.from(byAcct.keys()).map(k => st.accounts[k]).filter(Boolean);
  const results = [];

  await runAccountQueue({
    accts,
    itemsByAcct: byAcct,
    jobId,
    concurrency: 2,
    lockInfo: (acct, n) => ({ holder: userName, task: 'Geo Expansion OFF', detail: `${n} adset(s)` }),
    shouldStop: () => isJobStopped(jobId),
    onGiveUp: (acct, rem, reason) => {
      for (const it of rem) results.push({ uid: it.uid, adsetId: it.adsetId, account: acct.name, ok: false, message: reason });
    }
  }, async (acct, list, ctx) => {
    const shouldStop = () => isJobStopped(jobId);
    await runBoundedPool(list, 3, async it => {
      if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
      if (ctx.shouldPark()) return;
      try {
        const cur = await metaRequest(`/${it.adsetId}?fields=id,targeting`, 'GET', null, acct.token, 2, { accountName: acct.name, shouldStop });
        if (!cur || !cur.targeting) throw new Error(parseMetaError(cur || { error: { message: 'Missing targeting' } }));
        const cleanTgt = sanitizeTargetingAdvantageOff(cur.targeting);
        let upd = await metaRequest(`/${it.adsetId}`, 'POST', { targeting: JSON.stringify(cleanTgt) }, acct.token, 2, { accountName: acct.name, shouldStop });
        if (upd && upd.error) throw new Error(parseMetaError(upd));
        results.push({ uid: it.uid, adsetId: it.adsetId, account: acct.name, ok: true, geoState: 'OFF', message: 'Turned OFF (geo: 0)' });
        ctx.markDone(it);
      } catch (e) {
        if (ctx.parkOnLimitError(e)) return;
        results.push({ uid: it.uid, adsetId: it.adsetId, account: acct.name, ok: false, message: e.message });
        ctx.markDone(it);
      }
    });
    const okCnt = results.filter(r => r.account === acct.name && r.ok).length;
    appendTeamActivity({ user: userName, module: 'Geo Cleanup', account: acct.name, summary: `Turned OFF Location Expansion on ${okCnt}/${list.length} ad set(s)` });
  });

  return { ok: true, results };
}

async function duplicateCampaignsBatch({
  campaigns = [],
  targetAccounts = [],
  customName = '',
  nameSuffix = '',
  statusOption = 'PAUSED',
  budgetOverrideRs = null,
  bidOverrideRs = null,
  roasOverride = null,
  igOverride = '',
  locationOverride = '',
  userName = 'Team',
  jobId = '',
  onProgress = () => { }
}) {
  const srcCamps = (Array.isArray(campaigns) ? campaigns : []).filter(c => c && c.id && c.account);
  const tgtList = Array.from(new Set((Array.isArray(targetAccounts) ? targetAccounts : []).map(a => String(a || '').trim().toUpperCase()).filter(Boolean)));
  if (!srcCamps.length) throw new Error('Select at least one source campaign.');
  if (!tgtList.length) throw new Error('Select at least one target account.');

  const total = srcCamps.length * tgtList.length;
  const suffix = String(nameSuffix || '').trim();
  const singlePairCustom = (total === 1 && String(customName || '').trim()) ? String(customName || '').trim() : '';

  const byTarget = new Map();
  const stBatch = loadStore();
  for (const tgtAcct of tgtList) {
    const queue = [];
    for (const c of srcCamps) {
      const srcAcct = String(c.account || '').toUpperCase();
      const rawBase = String(c.name || c.id || '').trim();
      const baseName = String(igOverride || '').trim()
        ? replaceCampaignIgInName(rawBase, igOverride, stBatch.igPresets)
        : rawBase;
      const resolvedName = singlePairCustom || (tgtAcct === srcAcct
        ? `${baseName}${suffix ? ` ${suffix}` : ''} (Copy)`.trim()
        : `${baseName}${suffix ? ` ${suffix}` : ''} (${tgtAcct})`.trim());
      queue.push({ camp: c, srcAcct, tgtAcct, resolvedName });
    }
    byTarget.set(tgtAcct, queue);
  }

  const results = [];
  let done = 0;

  const st = loadStore();
  const tgtAccts = tgtList.map(k => st.accounts[k]).filter(Boolean);
  await runAccountQueue({
    accts: tgtAccts,
    itemsByAcct: byTarget,
    jobId,
    concurrency: 2,
    lockInfo: (acct, n) => ({ holder: userName, task: 'Duplicate Campaign Batch', detail: `${n} campaign(s)` }),
    shouldStop: () => isJobStopped(jobId),
    say: msg => { try { onProgress(msg); } catch { } },
    onGiveUp: (acct, rem, reason) => {
      for (const item of rem) {
        done++;
        results.push({ ok: false, sourceId: item.camp.id, sourceAccount: item.srcAcct, sourceName: item.camp.name || item.camp.id, targetAccount: acct.name, adsetName: `${item.camp.name || item.camp.id} → ${acct.name}`, message: reason });
      }
    }
  }, async (acct, items, ctx) => {
    const tgtAcct = acct.name;
    for (const item of items) {
      if (isJobStopped(jobId)) throw new Error('STOPPED: Cancelled by user.');
      if (ctx.shouldPark()) break;
      const { camp, srcAcct, resolvedName } = item;
      onProgress(`(${done + 1}/${total}) Duplicating "${camp.name || camp.id}" (${srcAcct}) -> ${tgtAcct}...`);
      try {
        const res = await duplicatePanelEntity({
          type: 'campaign',
          account: srcAcct,
          targetAccount: tgtAcct,
          id: camp.id,
          name: camp.name || '',
          customName: resolvedName,
          budgetOverrideRs,
          bidOverrideRs,
          roasOverride,
          igOverride,
          locationOverride,
          statusOption,
          userName,
          jobId,
          keepParentLock: true
        });
        done++;
        results.push({
          ok: true,
          sourceId: camp.id,
          sourceAccount: srcAcct,
          sourceName: camp.name || camp.id,
          targetAccount: tgtAcct,
          newId: res.newId,
          newName: res.newName,
          adsetName: `${camp.name || camp.id} → ${tgtAcct}`,
          createdAdsets: res.createdAdsets || 0,
          createdAds: res.createdAds || 0,
          warnings: res.warnings || [],
          message: `Copied -> "${res.newName}"${res.createdAdsets ? ` (${res.createdAdsets} sets, ${res.createdAds || 0} ads)` : ''}`
        });
        ctx.markDone(item);
        onProgress(`(${done}/${total}) Done ${srcAcct} "${camp.name || camp.id}" -> ${tgtAcct}`);
      } catch (e) {
        if (ctx.parkOnLimitError(e)) return;
        done++;
        results.push({
          ok: false,
          sourceId: camp.id,
          sourceAccount: srcAcct,
          sourceName: camp.name || camp.id,
          targetAccount: tgtAcct,
          adsetName: `${camp.name || camp.id} → ${tgtAcct}`,
          message: e.message
        });
        ctx.markDone(item);
        onProgress(`(${done}/${total}) Failed ${srcAcct} "${camp.name || camp.id}" -> ${tgtAcct}: ${e.message}`);
      }
    }
  });

  const okCount = results.filter(r => r.ok).length;
  const failCount = results.length - okCount;
  const failLogs = results.filter(r => !r.ok).map(r => ({
    user: userName,
    account: `${r.sourceAccount} -> ${r.targetAccount || '?'}`,
    action: 'Cross-Account Clone',
    level: 'campaigns',
    targetId: r.sourceId,
    targetName: r.sourceName,
    change: r.message,
    ok: false,
    error: r.message
  }));
  if (failLogs.length) appendPanelEditLogs(failLogs);
  return { ok: okCount > 0, total, okCount, failCount, results };
}

async function summarizeTargetingObject(tgt) {
  const t = (tgt && typeof tgt === 'object') ? tgt : {};
  const includeSummary = await summarizeGeoPlaces(t.geo_locations || {});
  const excludeSummary = t.excluded_geo_locations ? await summarizeGeoPlaces(t.excluded_geo_locations) : 'None';
  const ageMin = Number(t.age_min || (Array.isArray(t.age_range) && t.age_range[0]) || 18);
  const ageMax = Number(t.age_max || (Array.isArray(t.age_range) && t.age_range[1]) || 65);
  const gArr = Array.isArray(t.genders) ? t.genders : [];
  const gender = (gArr.includes(1) && !gArr.includes(2)) ? 'MALE' : ((gArr.includes(2) && !gArr.includes(1)) ? 'FEMALE' : 'ALL');
  const flex = Array.isArray(t.flexible_spec) ? t.flexible_spec : [];
  const igNames = [];
  for (const grp of flex) {
    if (!grp || typeof grp !== 'object') continue;
    for (const val of Object.values(grp)) {
      if (Array.isArray(val)) {
        for (const item of val) {
          if (item && item.name) igNames.push(item.name);
        }
      }
    }
  }
  return {
    includeSummary: includeSummary || 'Not set',
    excludeSummary: excludeSummary || 'None',
    ageMin,
    ageMax,
    gender,
    igSummary: igNames.length ? `${igNames.slice(0, 6).join(', ')}${igNames.length > 6 ? ` (+${igNames.length - 6})` : ''}` : 'Broad (No IG filter)',
    targeting: t
  };
}

async function fetchEntityTargeting({ account, level = 'adsets', id, adsetId = '' }) {
  const st = loadStore();
  const acct = st.accounts[String(account || '').toUpperCase()];
  if (!acct || !acct.token) throw new Error(`Account "${account}" not found`);
  let tgtAdsetId = String(id || '').trim();
  let adsetName = '';
  if (level === 'ads') {
    if (adsetId) {
      tgtAdsetId = String(adsetId);
    } else {
      const adRes = await metaRequest(`/${tgtAdsetId}?fields=adset_id,adset{id,name}`, 'GET', null, acct.token, 1, { accountName: acct.name });
      tgtAdsetId = String((adRes && adRes.adset_id) || (adRes && adRes.adset && adRes.adset.id) || '');
      adsetName = (adRes && adRes.adset && adRes.adset.name) || '';
    }
  } else if (level === 'campaigns') {
    const asRes = await metaRequest(`/${tgtAdsetId}/adsets?fields=id,name,effective_status,targeting&limit=10`, 'GET', null, acct.token, 1, { accountName: acct.name });
    const list = ((asRes && asRes.data) || []).filter(x => x.effective_status !== 'DELETED' && x.effective_status !== 'ARCHIVED');
    const pick = list.find(x => x.effective_status === 'ACTIVE') || list[0];
    if (!pick) throw new Error('No active/paused ad sets found inside campaign.');
    const sum = await summarizeTargetingObject(pick.targeting || {});
    return { ok: true, adsetId: String(pick.id), adsetName: pick.name || '', ...sum };
  }
  if (!tgtAdsetId) throw new Error('Could not resolve Ad Set ID');
  const res = await metaRequest(`/${tgtAdsetId}?fields=id,name,targeting`, 'GET', null, acct.token, 1, { accountName: acct.name });
  if (!res || res.error) throw new Error(parseMetaError(res) || 'Failed to read targeting');
  const sum = await summarizeTargetingObject(res.targeting || {});
  return { ok: true, adsetId: String(res.id), adsetName: res.name || adsetName, ...sum };
}

function formatJoinedIgTag(rawIg, igPresets = []) {
  const s = String(rawIg || '').trim();
  if (!s || /^broad$/i.test(s)) return 'Broad';
  // Raw comma-separated keywords (not preset names)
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
  const single = formatIGGroup(s);
  return single || s;
}

function replaceCampaignIgInName(campName, newIgRaw, igPresets = []) {
  const rawName = String(campName || '').trim();
  if (!rawName) return rawName;
  const newTag = formatJoinedIgTag(newIgRaw, igPresets);
  if (!newTag) return rawName;

  // Protected attribution / campaign suffixes that must never be treated as an IG
  const protectedRe = /^(?:7-?1-?1|1-?1-?1|abo|cbo|cpt|roas|camp\s*\d+|state|arjuna\s*tea|milk\s*tea|mt|at|new|copy)$/i;
  const isProtected = tok => protectedRe.test(String(tok || '').trim());

  // 1. Explicit IG... or Broad token, optionally followed by +joined IG tokens (e.g. "IG16+18", "IG 1 Old+3D+5", "ig1Old+3D+5+6")
  const explicitIgRe = /\b(?:IG\s*[-_]?\s*(?:1\s*Old|1\s*New|3D|9[ab]|P\s*\d+|NEW\s*\d+|SP\d+|Luxury(?:\s+Affluent)?|\d+[a-z]*)(?:\s*\+\s*(?:IG\s*)?(?:1\s*Old|1\s*New|3D|9[ab]|P\s*\d+|NEW\s*\d+|SP\d+|\d+[a-z]*))*|IG\s+(?:Broad|Luxury)|\bBroad\b)/i;
  if (explicitIgRe.test(rawName)) {
    return rawName.replace(explicitIgRe, newTag).replace(/\s+/g, ' ').trim();
  }

  // 2. Plus-joined preset chain without "IG" prefix (e.g. "1Old+3D+5", "16+18", "9a+9b", "11+16+18")
  const plusChainRe = /\b(?:1\s*Old|1\s*New|3D|9[ab]|P\s*\d+|NEW\s*\d+|SP\d+|\d+[a-z]{0,3})(?:\s*\+\s*(?:1\s*Old|1\s*New|3D|9[ab]|P\s*\d+|NEW\s*\d+|SP\d+|\d+[a-z]{0,3}))+\b/i;
  if (plusChainRe.test(rawName)) {
    return rawName.replace(plusChainRe, newTag).replace(/\s+/g, ' ').trim();
  }

  // 3. Known preset names without IG prefix (3D, 9a, 9b, 1 Old, SP2, P1, NEW 1, Luxury)
  const presetNames = Array.from(new Set(
    (Array.isArray(igPresets) ? igPresets : [])
      .map(p => String((p && p.name) || '').trim())
      .filter(n => n && !isProtected(n) && n.length >= 2)
  )).sort((a, b) => b.length - a.length);
  for (const pn of presetNames) {
    if (/^\d+$/.test(pn)) continue; // bare standalone digits checked carefully below so "Camp 2" or "4 States" isn't replaced
    const escRe = pn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    const rx = new RegExp(`(^|[\\s_\\-|])(${escRe})(?=$|[\\s_\\-|])`, 'i');
    if (rx.test(rawName)) {
      return rawName.replace(rx, `$1${newTag}`).replace(/\s+/g, ' ').trim();
    }
  }

  // 4. Insert cleanly before "Camp N" or strategy/mode tokens if no existing IG token was found
  const campMatch = rawName.match(/\bCamp\s*\d+/i);
  if (campMatch) {
    return rawName.replace(/\b(Camp\s*\d+)/i, `${newTag} $1`).replace(/\s+/g, ' ').trim();
  }
  const tailMatch = rawName.match(/\b(ABO|CBO|CPT|ROAS|7-?1-?1|1-?1-?1)\b/i);
  if (tailMatch) {
    return rawName.replace(/\b(ABO|CBO|CPT|ROAS|7-?1-?1|1-?1-?1)\b/i, `${newTag} $1`).replace(/\s+/g, ' ').trim();
  }
  return `${rawName} ${newTag}`.replace(/\s+/g, ' ').trim();
}

async function updatePanelTargeting({ items = [], patch = {}, userName = 'Team', jobId = '' }) {
  const st = loadStore();
  const byAcct = new Map();
  for (const it of items) {
    const a = String(it.account || '').toUpperCase();
    if (!byAcct.has(a)) byAcct.set(a, []);
    byAcct.get(a).push(it);
  }
  const accts = Array.from(byAcct.keys()).map(k => st.accounts[k]).filter(Boolean);
  const results = [];

  await runAccountQueue({
    accts,
    itemsByAcct: byAcct,
    jobId,
    concurrency: 2,
    lockInfo: (acct, n) => ({ holder: userName, task: 'Edit Targeting', detail: `${n} item(s)` }),
    shouldStop: () => isJobStopped(jobId),
    onGiveUp: (acct, rem, reason) => {
      for (const it of rem) results.push({ id: it.id, name: it.name || it.id, account: acct.name, ok: false, message: reason });
    }
  }, async (acct, list, ctx) => {
    const shouldStop = () => isJobStopped(jobId);

    // Pre-resolve geo & IG once for this account
    let resolvedIncGeo = null;
    if (patch.includeMode === 'add' || patch.includeMode === 'replace') {
      if (Array.isArray(patch.includeGeoItems) && patch.includeGeoItems.length) {
        resolvedIncGeo = buildGeoFromItems(patch.includeGeoItems);
      } else if (patch.includeLocation) {
        resolvedIncGeo = await resolveGeo(patch.includeLocation, acct.token);
      }
      if (!resolvedIncGeo || !Object.keys(resolvedIncGeo).length) {
        throw new Error('Select at least one Include Location first.');
      }
    }

    let resolvedExcGeo = null;
    if (patch.excludeMode === 'add' || patch.excludeMode === 'replace') {
      if (patch.excludeLocation) {
        resolvedExcGeo = await resolveExcludeGeo(patch.excludeLocation, acct.token, patch.includeLocation || '');
      }
      if (!resolvedExcGeo || !Object.keys(resolvedExcGeo).length) {
        throw new Error('Could not resolve Exclude Location.');
      }
    }

    let resolvedFlex = null;
    if (patch.igMode === 'set' && patch.ig) {
      resolvedFlex = await resolveIGTargeting(patch.ig, acct.token, acct.id);
      if (!resolvedFlex || !resolvedFlex.length) {
        throw new Error(`Could not resolve IG preset "${patch.ig}" for ${acct.name}.`);
      }
    }

    const patchAdSet = async asObj => {
      const next = sanitizeTargetingAdvantageOff(asObj.targeting || {});
      if (patch.includeMode === 'replace') {
        next.geo_locations = JSON.parse(JSON.stringify(resolvedIncGeo));
      } else if (patch.includeMode === 'add') {
        next.geo_locations = mergeGeoSpecs([next.geo_locations, resolvedIncGeo]);
      }

      if (patch.excludeMode === 'clear') {
        delete next.excluded_geo_locations;
      } else if (patch.excludeMode === 'replace') {
        next.excluded_geo_locations = JSON.parse(JSON.stringify(resolvedExcGeo));
      } else if (patch.excludeMode === 'add') {
        next.excluded_geo_locations = mergeGeoSpecs([next.excluded_geo_locations, resolvedExcGeo]);
      }

      if (patch.ageMode === 'edit') {
        const minA = Math.max(18, Math.min(65, parseInt(patch.ageMin, 10) || 18));
        const maxA = Math.max(minA, Math.min(65, parseInt(patch.ageMax, 10) || 65));
        delete next.age_range;
        next.age_min = minA;
        next.age_max = maxA;
      }

      if (patch.genderMode === 'edit') {
        const g = String(patch.gender || 'ALL').toUpperCase();
        if (g === 'MALE') next.genders = [1];
        else if (g === 'FEMALE') next.genders = [2];
        else delete next.genders;
      }

      if (patch.igMode === 'broad') {
        delete next.flexible_spec;
      } else if (patch.igMode === 'set') {
        next.flexible_spec = JSON.parse(JSON.stringify(resolvedFlex));
      }

      const r = await metaRequest(`/${asObj.id}`, 'POST', { targeting: JSON.stringify(next) }, acct.token, 2, { accountName: acct.name, shouldStop });
      if (r && r.error) throw new Error(parseMetaError(r));
    };

    const doneMsgs = [];
    if (patch.includeMode && patch.includeMode !== 'keep') doneMsgs.push(`Loc ${patch.includeMode}`);
    if (patch.excludeMode && patch.excludeMode !== 'keep') doneMsgs.push(`Excl ${patch.excludeMode}`);
    if (patch.ageMode === 'edit') doneMsgs.push(`Age ${patch.ageMin}-${patch.ageMax}`);
    if (patch.genderMode === 'edit') doneMsgs.push(`Gender ${patch.gender}`);
    if (patch.igMode === 'broad') doneMsgs.push('IG Broad');
    else if (patch.igMode === 'set') doneMsgs.push(`IG ${patch.ig}`);
    const changeSummary = doneMsgs.join(' · ') || 'Targeting updated';

    const shouldRenameCampaign = !!(patch.renameCampaign && (patch.igMode === 'set' || patch.igMode === 'broad'));
    const nextIgLabelForName = patch.igMode === 'broad' ? 'Broad' : String(patch.ig || '').trim();
    const renamedCampIds = new Set();

    const maybeRenameCampaignForItem = async (campId, curCampName) => {
      if (!shouldRenameCampaign || !campId || renamedCampIds.has(String(campId))) return '';
      renamedCampIds.add(String(campId));
      let baseCampName = String(curCampName || '').trim();
      if (!baseCampName) {
        const cInfo = await metaRequest(`/${campId}?fields=id,name`, 'GET', null, acct.token, 1, { accountName: acct.name, shouldStop }).catch(() => null);
        baseCampName = (cInfo && cInfo.name) ? String(cInfo.name) : '';
      }
      if (!baseCampName) return '';
      const nextCampName = replaceCampaignIgInName(baseCampName, nextIgLabelForName, st.igPresets);
      if (!nextCampName || nextCampName === baseCampName) return '';
      const rnRes = await metaRequest(`/${campId}`, 'POST', { name: nextCampName }, acct.token, 1, { accountName: acct.name, shouldStop });
      if (rnRes && rnRes.error) return '';
      return nextCampName;
    };

    for (const it of list) {
      if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
      if (ctx.shouldPark()) break;
      try {
        if (it.level === 'campaigns') {
          const allSets = [];
          await fetchAllMeta(`/${it.id}/adsets?fields=id,name,effective_status,targeting&limit=100`, acct.token, a => {
            if (a && a.id && a.effective_status !== 'DELETED' && a.effective_status !== 'ARCHIVED') allSets.push(a);
          }, { accountName: acct.name, maxPages: 10 });
          const targetSets = patch.includePausedAdsets ? allSets : (allSets.filter(x => x.effective_status === 'ACTIVE').length ? allSets.filter(x => x.effective_status === 'ACTIVE') : allSets);
          if (!targetSets.length) throw new Error('No ad sets inside campaign.');
          let okHere = 0;
          const errsHere = [];
          await runBoundedPool(targetSets, 4, async a => {
            try { await patchAdSet(a); okHere++; } catch (e) { errsHere.push(`${a.name}: ${e.message}`); }
          });
          if (!okHere) throw new Error(errsHere[0] || 'Failed updating campaign ad sets');
          const newCampName = await maybeRenameCampaignForItem(it.id, it.name);
          const campRenameNote = newCampName ? ` · Camp -> "${newCampName}"` : '';
          results.push({ id: it.id, campaignId: String(it.id), newCampaignName: newCampName || '', name: newCampName || it.name || it.id, account: acct.name, ok: true, message: `${changeSummary} (${okHere}/${targetSets.length} sets)${campRenameNote}` });
        } else {
          let targetAsId = String(it.adsetId || it.id);
          if (it.level === 'ads' && !it.adsetId) {
            const adR = await metaRequest(`/${it.id}?fields=adset_id`, 'GET', null, acct.token, 1, { accountName: acct.name });
            targetAsId = String((adR && adR.adset_id) || '');
          }
          const asObj = await metaRequest(`/${targetAsId}?fields=id,name,campaign_id,campaign{id,name},targeting`, 'GET', null, acct.token, 1, { accountName: acct.name, shouldStop });
          if (!asObj || !asObj.id || asObj.error) throw new Error(parseMetaError(asObj) || 'Failed to load Ad Set targeting');
          await patchAdSet(asObj);
          const parentCampId = String(it.campaignId || asObj.campaign_id || (asObj.campaign && asObj.campaign.id) || '');
          const parentCampName = String(it.campaignName || (asObj.campaign && asObj.campaign.name) || '');
          const newCampName = await maybeRenameCampaignForItem(parentCampId, parentCampName);
          const campRenameNote = newCampName ? ` · Camp -> "${newCampName}"` : '';
          results.push({ id: it.id, campaignId: parentCampId, newCampaignName: newCampName || '', name: it.name || it.id, account: acct.name, ok: true, message: `${changeSummary}${it.level === 'ads' ? ' (Ad Set)' : ''}${campRenameNote}` });
        }
        ctx.markDone(it);
      } catch (e) {
        ctx.markDone(it);
        results.push({ id: it.id, name: it.name || it.id, account: acct.name, ok: false, message: e.message });
      }
    }

    appendPanelEditLogs(results.filter(r => r.account === acct.name).map(r => ({
      user: userName,
      account: acct.name,
      action: 'Targeting Edit',
      level: 'targeting',
      targetId: r.id,
      targetName: r.name,
      change: r.message,
      ok: r.ok,
      error: r.ok ? '' : r.message
    })));
    appendTeamActivity({ user: userName, module: 'Panel Control', account: acct.name, summary: `Edited Targeting (${changeSummary}) on ${list.length} item(s)` });
  });

  const okCount = results.filter(r => r.ok).length;
  return { ok: okCount > 0, okCount, failCount: results.length - okCount, results };
}

function parseDelimitedTo2D(text) {
  const raw = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/^\n+|\n+$/g, '');
  if (!raw.trim()) return [];
  const lines = raw.split('\n').filter(l => l.trim().length > 0);
  const firstLine = lines[0] || '';
  const delim = (firstLine.includes('\t') && !firstLine.includes(','))
    ? '\t'
    : (firstLine.includes('\t') && (firstLine.match(/\t/g) || []).length >= (firstLine.match(/,/g) || []).length ? '\t' : ',');
  const parseLine = line => {
    if (delim === '\t') return line.split('\t').map(x => x.trim());
    const out = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
        else inQ = !inQ;
      } else if (ch === ',' && !inQ) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };
  return lines.map(parseLine);
}

function colRefLettersToIndex(letters) {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function resolveFormulaOrCellVal(rawVal, rowCells) {
  const s = String(rawVal == null ? '' : rawVal).trim();
  if (!s.startsWith('=')) return s;
  // Evaluate basic Excel cell-arithmetic formulas (e.g. =ROUND(G5*1.15,0), =H5+I5) if cached value was omitted
  let expr = s.slice(1).trim();
  const roundM = expr.match(/^ROUND\((.+),\s*\d+\)$/i);
  if (roundM) expr = roundM[1];
  const arithM = expr.match(/^([A-Z]{1,3})\d+\s*([+\-*/])\s*([A-Z]{1,3}\d+|[\d.]+)$/i);
  if (arithM && Array.isArray(rowCells)) {
    const leftIdx = colRefLettersToIndex(arithM[1].toUpperCase());
    const leftVal = parseFloat(String(rowCells[leftIdx] ?? '').replace(/[₹,\s]/g, ''));
    let rightVal = NaN;
    if (/^[A-Z]/i.test(arithM[3])) {
      const rCol = arithM[3].match(/^([A-Z]+)/i)[1].toUpperCase();
      rightVal = parseFloat(String(rowCells[colRefLettersToIndex(rCol)] ?? '').replace(/[₹,\s]/g, ''));
    } else {
      rightVal = parseFloat(arithM[3]);
    }
    if (Number.isFinite(leftVal) && Number.isFinite(rightVal)) {
      let calc = NaN;
      if (arithM[2] === '+') calc = leftVal + rightVal;
      else if (arithM[2] === '-') calc = leftVal - rightVal;
      else if (arithM[2] === '*') calc = leftVal * rightVal;
      else if (arithM[2] === '/' && rightVal !== 0) calc = leftVal / rightVal;
      if (Number.isFinite(calc)) return String(roundM ? Math.round(calc) : Math.round(calc * 100) / 100);
    }
  }
  return '';
}

function normEntityMatchName(str) {
  return String(str || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

const INFO_ONLY_TAB_RE = /^(daily\s*plan|summary|state\s*daily|budget\s*by\s*campaign|new\s*ad\s*sets?|5\s*check\s*delivery|6\s*leave\s*as\s*is|7\s*new\s*ads)$/i;

function isInfoOnlyTab(tabName) {
  const clean = String(tabName || '').trim();
  if (!clean) return false;
  return INFO_ONLY_TAB_RE.test(clean) || /check\s*delivery|leave\s*as\s*is|new\s*ads|new\s*ad\s*sets|summary|daily\s*plan|state\s*daily/i.test(clean);
}

function detectHeaderRowIndex(rows2d) {
  const limit = Math.min(rows2d.length, 15);
  let bestIdx = 0;
  let bestScore = -1;
  const keySet = new Set([
    'account', 'acct', 'adaccount', 'accountname', 'adaccountname',
    'targetid', 'entityid', 'adsetid', 'campaignid', 'adid',
    'campaign', 'campaignname', 'adset', 'adsetname', 'adname',
    'action', 'whattodo', 'status', 'newbudget', 'budget', 'newbid', 'bid', 'done', 'raisenow'
  ]);
  for (let i = 0; i < limit; i++) {
    const row = Array.isArray(rows2d[i]) ? rows2d[i] : [];
    const normCells = row.map(c => String(c || '').toLowerCase().replace(/[^a-z0-9]/g, '')).filter(Boolean);
    if (normCells.length < 2) continue;
    let score = 0;
    for (const nc of normCells) {
      if (keySet.has(nc)) score += 2;
      else if (nc === 'id' || nc === 'state' || nc === 'rename' || nc === 'why') score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return { headerIdx: bestIdx, hasHeader: bestScore >= 2 };
}

function parseSheet2DTab(rows2d, { tabName = '', store = {}, allowInfoTab = false } = {}) {
  if (!Array.isArray(rows2d) || !rows2d.length) return { rows: [], skippedTab: false, tabReason: 'Empty sheet' };
  const cleanTab = String(tabName || '').trim();
  const tabLower = cleanTab.toLowerCase();

  const { headerIdx, hasHeader } = detectHeaderRowIndex(rows2d);
  const headersRaw = hasHeader ? (rows2d[headerIdx] || []) : [];
  const normH = h => String(h || '').toLowerCase().replace(/[^a-z0-9%]/g, '');
  const idxOf = (candidates, { exactOnly = false, reject = [] } = {}) => {
    const normList = headersRaw.map(normH);
    for (const c of candidates) {
      const exact = normList.findIndex(h => h === c);
      if (exact >= 0) return exact;
    }
    if (exactOnly) return -1;
    return normList.findIndex(h => candidates.some(c => c.length >= 4 && h.includes(c)) && !reject.some(r => h.includes(r)));
  };

  const colIdx = {
    done: idxOf(['done', 'completed']),
    raiseNow: idxOf(['raisenow', 'applynow', 'apply'], { exactOnly: true }),
    account: idxOf(['account', 'acct', 'adaccount', 'accountname', 'adaccountname'], { reject: ['accountid'] }),
    targetId: idxOf(['targetid', 'entityid', 'id'], { exactOnly: true }),
    campaignId: idxOf(['campaignid', 'campid']),
    campaignName: idxOf(['campaignname', 'campname', 'campaign'], { reject: ['campaignid', 'campid', 'campaignstatus', 'budgetbycampaign', 'why', 'reason', 'flag', 'note', 'comment', 'remark'] }),
    adsetId: idxOf(['adsetid'], { reject: ['why', 'reason', 'flag', 'note'] }),
    adsetName: idxOf(['adsetname', 'adset'], { reject: ['adsetid', 'why', 'reason', 'flag', 'note', 'comment', 'remark', 'replace'] }),
    adId: idxOf(['adid'], { exactOnly: true }),
    adName: idxOf(['adname', 'ad'], { exactOnly: true }),
    level: idxOf(['level', 'entitytype', 'type'], { exactOnly: true }),
    action: idxOf(['action', 'whattodo', 'status', 'toggle', 'launch', 'how'], { exactOnly: true }),
    budget: idxOf(['newbudget', 'budgetedit', 'budget'], { reject: ['budgetnow', 'budgetused', 'budgetbycampaign', 'why', 'reason', 'flag', 'note'] }),
    raisePct: idxOf(['raise%', 'raisepct', 'budgetpct'], { exactOnly: true }),
    raiseAmt: idxOf(['raiseby', 'raisebyrs', 'change']),
    bid: idxOf(['newbid', 'bidroas', 'bidorras', 'bidcap', 'roasgoal', 'roas', 'bid'], { reject: ['bidnow', 'bidchange', 'why', 'reason', 'flag', 'note'] }),
    rename: idxOf(['rename', 'newname'], { exactOnly: true }),
    ig: idxOf(['ig', 'interest', 'iggroup', 'detailedtargeting', 'interestgroup', 'igpreset'], { exactOnly: true }),
    includeLoc: idxOf(['includelocation', 'includeloc', 'addlocation', 'location', 'locations'], { reject: ['exclude'] }),
    excludeLoc: idxOf(['excludelocation', 'excludeloc', 'excludecity', 'exclusions', 'exclude']),
    age: idxOf(['age', 'agerange'], { exactOnly: true }),
    gender: idxOf(['gender', 'sex'], { exactOnly: true })
  };

  if (hasHeader) {
    const normList = headersRaw.map(normH);
    const hasLaunchCols = normList.includes('root') && (normList.includes('language') || normList.includes('ads') || normList.includes('ad#') || normList.includes('adno'));
    const hasEditCols = normList.includes('targetid') || normList.includes('action') || normList.includes('whattodo') || normList.includes('rename');
    if (hasLaunchCols && !hasEditCols) {
      return { rows: [], skippedTab: true, isLaunchSheet: true, tabReason: 'This is a Launch sheet (has Root / Language / Ad # columns), not a Panel Bulk Edit sheet.' };
    }
  }

  if (!allowInfoTab && isInfoOnlyTab(cleanTab)) {
    return { rows: [], skippedTab: true, tabReason: 'Info / Summary tab (no direct Meta push)' };
  }

  const startRow = hasHeader ? (headerIdx + 1) : 0;
  const tabAccountsAcct = cleanTab ? resolveAccountMatch(cleanTab, store) : null;
  const isTabCampOnly = /\bcampaign/i.test(tabLower) && !/inside\s*campaign|ad\s*set|adset/i.test(tabLower);
  const isTabAdOnly = /\bads?\b/i.test(tabLower) && !/ad\s*set|adset|campaign/i.test(tabLower);
  const isTabBid = /\bbid/i.test(tabLower);
  const isTabBudget = /\bbudget/i.test(tabLower);

  const rows = [];
  for (let r = startRow; r < rows2d.length; r++) {
    const cells = Array.isArray(rows2d[r]) ? rows2d[r] : [];
    if (!cells.some(c => String(c == null ? '' : c).trim() !== '')) continue;

    const get = (k, defIdx = -1) => {
      const idx = colIdx[k] >= 0 ? colIdx[k] : defIdx;
      if (idx < 0 || idx >= cells.length) return '';
      return resolveFormulaOrCellVal(cells[idx], cells);
    };
    const rawCell = k => {
      const idx = colIdx[k];
      return (idx >= 0 && idx < cells.length) ? String(cells[idx] == null ? '' : cells[idx]).trim() : '';
    };

    const doneVal = get('done');
    const raiseNowVal = rawCell('raiseNow').startsWith('=') ? '' : get('raiseNow');
    const rawAcct = hasHeader ? get('account') : (/^\d{6,}$/.test(String(cells[0] || '').trim()) ? '' : String(cells[0] || '').trim());
    const acctVal = rawAcct || (tabAccountsAcct ? tabAccountsAcct.name : '');

    // Ignore placeholder rows like "Nothing to pause today"
    if (/^nothing/i.test(acctVal) || /^nothing/i.test(get('campaignName')) || /^nothing/i.test(get('adsetName'))) continue;

    const targetIdRaw = hasHeader ? get('targetId') : String(cells[1] || cells[0] || '').trim();
    const campIdRaw = hasHeader ? get('campaignId') : '';
    const adsetIdRaw = hasHeader ? get('adsetId') : '';
    const adIdRaw = hasHeader ? get('adId') : '';

    const campName = hasHeader ? get('campaignName') : '';
    const adsetName = hasHeader ? get('adsetName') : '';
    const adName = hasHeader ? get('adName') : '';
    const levelCol = (hasHeader ? get('level') : '').toLowerCase();

    let chosenIdRaw = targetIdRaw;
    let levelHint = levelCol.includes('camp') ? 'campaigns' : (levelCol.includes('adset') ? 'adsets' : (levelCol === 'ad' || levelCol === 'ads' ? 'ads' : ''));
    let entityNameHint = '';
    let parentCampHint = campName;

    const campHasId = /^\d{6,}$/.test(String(campIdRaw || '').replace(/^'+/, ''));
    const adsetHasId = /^\d{6,}$/.test(String(adsetIdRaw || '').replace(/^'+/, ''));
    const adHasId = /^\d{6,}$/.test(String(adIdRaw || '').replace(/^'+/, ''));
    const targetHasId = /^\d{6,}$/.test(String(targetIdRaw || '').replace(/^'+/, ''));
    let expectedCampaignId = '';

    if (targetHasId && !campHasId && !adsetHasId && !adHasId) {
      chosenIdRaw = targetIdRaw;
      entityNameHint = adName || adsetName || campName;
    } else if (isTabCampOnly && (campIdRaw || campName)) {
      chosenIdRaw = campIdRaw || targetIdRaw;
      levelHint = 'campaigns';
      entityNameHint = campName;
    } else if ((isTabAdOnly || levelHint === 'ads') && (adIdRaw || adName)) {
      chosenIdRaw = adIdRaw || targetIdRaw;
      levelHint = 'ads';
      entityNameHint = adName;
    } else if (adsetHasId) {
      chosenIdRaw = adsetIdRaw;
      levelHint = 'adsets';
      entityNameHint = adsetName;
      if (campHasId) expectedCampaignId = String(campIdRaw).replace(/^'+/, '').match(/\d{6,}/)[0];
    } else if (campHasId) {
      chosenIdRaw = campIdRaw;
      levelHint = 'campaigns';
      entityNameHint = campName;
    } else if (adsetIdRaw || adsetName) {
      chosenIdRaw = adsetIdRaw || targetIdRaw;
      levelHint = 'adsets';
      entityNameHint = adsetName;
    } else if (targetIdRaw) {
      chosenIdRaw = targetIdRaw;
      entityNameHint = adName || adsetName || campName;
    } else if (adIdRaw || adName) {
      chosenIdRaw = adIdRaw;
      levelHint = 'ads';
      entityNameHint = adName;
    } else if (campIdRaw || campName) {
      chosenIdRaw = campIdRaw;
      levelHint = 'campaigns';
      entityNameHint = campName;
    }

    let actionStr = hasHeader ? get('action') : String(cells[2] || '').trim();
    let budgetStr = hasHeader ? get('budget') : String(cells[3] || '').trim();
    let bidStr = hasHeader ? get('bid') : String(cells[4] || '').trim();

    if (/no\s*sales/i.test(budgetStr)) budgetStr = '';
    if (/no\s*sales/i.test(bidStr)) bidStr = '';

    // Parse composite action text like "1 SCALE: budget +15% once a day"
    const isSnapshotExport = hasHeader && headersRaw.some(h => /^delivery$/i.test(String(h || '').trim()));
    if (isSnapshotExport && actionStr) {
      // Snapshot exports put current Budget/Bid in Budget/Bid columns and desired change inside Action
      if (!/new\s*budget/i.test(String(headersRaw[colIdx.budget] || ''))) budgetStr = '';
      if (!/new\s*bid/i.test(String(headersRaw[colIdx.bid] || ''))) bidStr = '';
    }
    if (actionStr) {
      const bScaleM = actionStr.match(/budget\s*([+-]?\s*\d+(?:\.\d+)?\s*%?)/i);
      if (bScaleM && !budgetStr) {
        const numRaw = bScaleM[1].replace(/\s+/g, '');
        budgetStr = /^[+-]/.test(numRaw) ? numRaw : `+${numRaw}`;
      }
      const bidScaleM = actionStr.match(/\bbid\s*([+-]\s*\d+(?:\.\d+)?)/i);
      if (bidScaleM && !bidStr) {
        bidStr = bidScaleM[1].replace(/\s+/g, '');
      }
    }

    // Handle Raise % and Raise by ₹ / Change columns cleanly
    if (!budgetStr && colIdx.raisePct >= 0) {
      const pctRaw = get('raisePct');
      const pctNum = parseFloat(String(pctRaw).replace(/[%\s]/g, ''));
      if (Number.isFinite(pctNum) && pctNum !== 0) {
        const normPct = (Math.abs(pctNum) <= 1 && !String(pctRaw).includes('%')) ? Math.round(pctNum * 100) : Math.round(pctNum * 10) / 10;
        budgetStr = `${normPct > 0 ? '+' : ''}${normPct}%`;
      }
    }
    const amtRaw = colIdx.raiseAmt >= 0 ? get('raiseAmt') : '';
    const amtNum = parseFloat(String(amtRaw).replace(/[₹,\s]/g, ''));
    if (Number.isFinite(amtNum) && amtNum !== 0) {
      if ((isTabBid || colIdx.bid >= 0) && !bidStr) {
        bidStr = `${amtNum > 0 ? '+' : ''}${amtNum}`;
      } else if ((isTabBudget || colIdx.budget >= 0) && !budgetStr) {
        budgetStr = `${amtNum > 0 ? '+' : ''}${amtNum}`;
      }
    }

    // Tab-name default action fallback if Action cell isn't explicit status
    const hasExplicitStatusAction = /\b(pause|paused|stop|off|turn\s*off|active|on|turn\s*on|keep\s*on|unpause|enable|start|launch|activate|resume|run|live|disable)\b/i.test(actionStr);
    if (!hasExplicitStatusAction) {
      if (/pause/i.test(tabLower)) actionStr = 'PAUSED';
      else if (/turn\s*on|\bon\b/i.test(tabLower)) actionStr = 'ACTIVE';
    }

    const skipReasons = [];
    if (/^(yes|done|true|y|1)$/i.test(doneVal)) skipReasons.push('Already marked Done in sheet');
    if (raiseNowVal && /^(no|false|n|0|skip)$/i.test(raiseNowVal)) skipReasons.push('Raise now? = NO');

    const idMatches = String(chosenIdRaw || '').replace(/^'+/, '').match(/\d{6,}/g) || [];
    const baseRow = {
      rowNum: r + 1,
      tabName: cleanTab,
      account: acctVal,
      excelAccount: rawAcct || acctVal,
      levelHint,
      expectedCampaignId,
      entityNameHint,
      parentCampHint,
      action: actionStr,
      budget: budgetStr,
      bid: bidStr,
      rename: hasHeader ? get('rename') : String(cells[5] || '').trim(),
      ig: hasHeader ? get('ig') : String(cells[6] || '').trim(),
      includeLoc: hasHeader ? get('includeLoc') : String(cells[7] || '').trim(),
      excludeLoc: hasHeader ? get('excludeLoc') : String(cells[8] || '').trim(),
      age: hasHeader ? get('age') : String(cells[9] || '').trim(),
      gender: hasHeader ? get('gender') : String(cells[10] || '').trim(),
      _skipReason: skipReasons.join(' · ')
    };

    const hasAnyPayload = !!(baseRow.action || baseRow.budget || baseRow.bid || baseRow.rename || baseRow.ig || baseRow.includeLoc || baseRow.excludeLoc || baseRow.age || baseRow.gender);
    if (!idMatches.length) {
      const hasNameLookup = !!(baseRow.entityNameHint && baseRow.account);
      if (hasNameLookup || hasAnyPayload || String(chosenIdRaw || '').trim()) {
        rows.push({
          ...baseRow,
          targetId: String(chosenIdRaw || '').trim(),
          _missingTargetId: !hasNameLookup,
          _lookupByName: hasNameLookup,
          _sciError: /\d\.\d+e\+\d+/i.test(String(chosenIdRaw || ''))
        });
      }
      continue;
    }
    for (const oneId of idMatches) {
      rows.push({ ...baseRow, targetId: oneId });
    }
  }
  return { rows, skippedTab: false, tabReason: '' };
}

function parseSheetDelimited(text, store = {}) {
  const rows2d = parseDelimitedTo2D(text);
  if (!rows2d.length) return [];
  const res = parseSheet2DTab(rows2d, { tabName: '', store, allowInfoTab: true });
  if (res.isLaunchSheet) {
    throw new Error('This is a Campaign / Ad Set LAUNCH sheet (has Root, Language, Ad # columns). Use Launch Studio → "➕ Ad Sets in Existing Camp (Sheet)" (or Ad Set Launch → "➕ Launch Ad Sets from Sheet"), not Panel Control Sheet Bulk Edits.');
  }
  return res.rows;
}

function parseWorkbookSheets(sheets = [], { store = {}, selectedTab = 'ALL' } = {}) {
  const list = Array.isArray(sheets) ? sheets : [];
  const want = String(selectedTab || 'ALL').trim();
  const wantAll = !want || want.toUpperCase() === 'ALL';
  const allRows = [];
  const tabsSummary = [];

  for (const sh of list) {
    if (!sh || !Array.isArray(sh.rows)) continue;
    const tName = String(sh.name || 'Sheet1').trim();
    if (!wantAll && tName !== want) {
      tabsSummary.push({ name: tName, count: 0, skipped: true, reason: 'Filtered out by tab selector' });
      continue;
    }
    const parsed = parseSheet2DTab(sh.rows, { tabName: tName, store, allowInfoTab: !wantAll });
    tabsSummary.push({
      name: tName,
      count: parsed.rows.length,
      skipped: !!parsed.skippedTab,
      reason: parsed.tabReason || ''
    });
    for (const row of parsed.rows) allRows.push(row);
  }
  return { rows: allRows, tabsSummary };
}

async function fetchSheetDataInput({ sheetUrl = '', pastedText = '', sheets = null, xlsxBase64 = '', selectedTab = 'ALL', runGsheetsCli = null } = {}) {
  const st = loadStore();
  if (Array.isArray(sheets) && sheets.length) {
    const { rows, tabsSummary } = parseWorkbookSheets(sheets, { store: st, selectedTab });
    return { parsedRows: rows, tabsSummary };
  }
  const b64 = String(xlsxBase64 || '').trim();
  if (b64) {
    const rawB64 = b64.includes(',') ? b64.split(',').pop() : b64;
    const buf = Buffer.from(rawB64, 'base64');
    const wbSheets = parseXlsxBuffer(buf);
    const { rows, tabsSummary } = parseWorkbookSheets(wbSheets, { store: st, selectedTab });
    return { parsedRows: rows, tabsSummary };
  }
  const pasted = String(pastedText || '').trim();
  if (pasted) {
    return { parsedRows: parseSheetDelimited(pasted, st), tabsSummary: [] };
  }
  const url = String(sheetUrl || '').trim();
  if (!url) throw new Error('Upload an Excel / CSV file, paste a Google Sheet URL, or paste rows directly.');
  const m = url.match(/\/d\/([a-zA-Z0-9_-]+)/) || url.match(/^([A-Za-z0-9_-]{10,80})$/);
  if (!m) throw new Error('Invalid Google Sheet URL (expected docs.google.com/spreadsheets/d/<ID>).');
  const sheetId = m[1];
  const gidM = url.match(/[?#&]gid=(\d+)/);
  const gid = gidM ? gidM[1] : '0';

  if (typeof runGsheetsCli === 'function') {
    try {
      const meta = await runGsheetsCli(['readonly', 'list-sheets', sheetId, '--json']);
      const sheetMetaList = Array.isArray(meta.sheets) ? meta.sheets : (Array.isArray(meta) ? meta : []);
      const target = (gidM && sheetMetaList.find(s => String(s.sheetId) === gid || String(s.id) === gid)) || sheetMetaList[0] || { title: 'Sheet1' };
      const tabTitle = String(target.title || 'Sheet1').replace(/'/g, '');
      const sheetData = await runGsheetsCli(['readonly', 'read', sheetId, `${tabTitle}!A1:Z2000`, '--json']);
      const values = Array.isArray(sheetData.values) ? sheetData.values : (Array.isArray(sheetData) ? sheetData : []);
      if (values.length) {
        const parsed = parseSheet2DTab(values, { tabName: tabTitle, store: st, allowInfoTab: true });
        return { parsedRows: parsed.rows, tabsSummary: [{ name: tabTitle, count: parsed.rows.length, skipped: false }] };
      }
    } catch {
      // Fallback transparently to public CSV export
    }
  }

  const csvUrl = `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&gid=${gid}`;
  const resp = await fetch(csvUrl, { redirect: 'follow', signal: AbortSignal.timeout(15000) });
  const body = await resp.text();
  if (!resp.ok || /^\s*<!doctype\s+html/i.test(body)) {
    throw new Error('Could not read Google Sheet directly — set Share access to "Anyone with link can view", or upload the Excel/CSV file from your computer.');
  }
  return { parsedRows: parseSheetDelimited(body, st), tabsSummary: [] };
}

function computeAdjustedValue(curVal, expr, { isRoas = false } = {}) {
  const raw = String(expr || '').trim();
  if (!raw) return null;
  if (isRoas || /roas|x$/i.test(raw)) {
    const clean = raw.replace(/roas|x/gi, '').trim();
    const pctM = clean.match(/^([+-])\s*([\d.]+)\s*%$/);
    if (pctM && curVal > 0) {
      const sign = pctM[1] === '-' ? -1 : 1;
      const next = curVal * (1 + sign * (parseFloat(pctM[2]) / 100));
      return { kind: 'roas', value: Math.max(0.1, Math.round(next * 100) / 100) };
    }
    const relM = clean.match(/^([+-])\s*([\d.]+)$/);
    if (relM && curVal > 0) {
      const sign = relM[1] === '-' ? -1 : 1;
      return { kind: 'roas', value: Math.max(0.1, Math.round((curVal + sign * parseFloat(relM[2])) * 100) / 100) };
    }
    const abs = parseFloat(clean);
    if (Number.isFinite(abs) && abs > 0) return { kind: 'roas', value: Math.round(abs * 100) / 100 };
    return null;
  }
  const clean = raw.replace(/[₹,\s]/g, '');
  const pctM = clean.match(/^([+-])([\d.]+)%$/);
  if (pctM && curVal > 0) {
    const sign = pctM[1] === '-' ? -1 : 1;
    return { kind: 'num', value: Math.max(1, Math.round(curVal * (1 + sign * (parseFloat(pctM[2]) / 100)))) };
  }
  const relM = clean.match(/^([+-])([\d.]+)$/);
  if (relM && curVal > 0) {
    const sign = relM[1] === '-' ? -1 : 1;
    return { kind: 'num', value: Math.max(1, Math.round(curVal + sign * parseFloat(relM[2]))) };
  }
  const abs = parseFloat(clean);
  if (Number.isFinite(abs) && abs > 0) return { kind: 'num', value: Math.round(abs) };
  return null;
}

const SHEET_ENTITY_FIELDS = {
  campaigns: 'id,name,account_id,effective_status,status,daily_budget,lifetime_budget,bid_strategy,objective',
  adsets: 'id,name,account_id,effective_status,status,daily_budget,bid_amount,bid_strategy,optimization_goal,bid_constraints,campaign_id,campaign{id,name,daily_budget,bid_strategy}',
  ads: 'id,name,account_id,effective_status,status,adset_id,campaign_id,adset{id,name},campaign{id,name}'
};

function toActPathId(acct) {
  const raw = String((acct && acct.id) || '').trim();
  return /^act_/i.test(raw) ? raw : `act_${raw}`;
}

async function fetchEntityTypedForSheet(id, acct, levelHint = '') {
  const tok = acct.token;
  const opt = { accountName: acct.name, failFastOnCooldown: true };
  const fetchCamp = () => metaRequest(`/${id}?fields=${SHEET_ENTITY_FIELDS.campaigns}`, 'GET', null, tok, 0, opt).catch(() => null);
  const fetchAdset = () => metaRequest(`/${id}?fields=${SHEET_ENTITY_FIELDS.adsets}`, 'GET', null, tok, 0, opt).catch(() => null);
  const fetchAd = () => metaRequest(`/${id}?fields=${SHEET_ENTITY_FIELDS.ads}`, 'GET', null, tok, 0, opt).catch(() => null);

  if (levelHint === 'campaigns') {
    const cRes = await fetchCamp();
    if (cRes && cRes.id && !cRes.error && cRes.objective) return { level: 'campaigns', entity: cRes };
  } else if (levelHint === 'adsets') {
    const asRes = await fetchAdset();
    if (asRes && asRes.id && !asRes.error && (asRes.optimization_goal || asRes.campaign_id)) return { level: 'adsets', entity: asRes };
  } else if (levelHint === 'ads') {
    const adRes = await fetchAd();
    if (adRes && adRes.id && !adRes.error && (adRes.adset_id || adRes.adset)) return { level: 'ads', entity: adRes };
  }

  const [cRes, asRes, adRes] = await Promise.all([fetchCamp(), fetchAdset(), fetchAd()]);
  if (adRes && adRes.id && !adRes.error && (adRes.adset_id || adRes.adset)) return { level: 'ads', entity: adRes };
  if (asRes && asRes.id && !asRes.error && (asRes.optimization_goal || asRes.campaign_id)) return { level: 'adsets', entity: asRes };
  if (cRes && cRes.id && !cRes.error) return { level: 'campaigns', entity: cRes };
  return null;
}

async function batchFetchEntitiesByIds(acct, ids = [], wantLevels = ['campaigns', 'adsets', 'ads'], outMap = new Map()) {
  const uniqueIds = Array.from(new Set((ids || []).map(String).filter(Boolean))).filter(id => !outMap.has(id));
  if (!uniqueIds.length || !acct || !acct.token) return { count: 0, error: '' };
  const snap = getAccountApiSnapshot(acct.name);
  if (snap && (snap.inCooldown || snap.status === 'cooldown')) {
    return { count: 0, error: `${acct.name} is on API cooldown (${snap.cooldownSecLeft || 120}s left)` };
  }

  const actId = toActPathId(acct);
  const levels = (Array.isArray(wantLevels) && wantLevels.length) ? wantLevels : ['campaigns', 'adsets', 'ads'];
  let added = 0;
  let lastErr = '';

  for (let i = 0; i < uniqueIds.length; i += 100) {
    const chunk = uniqueIds.slice(i, i + 100).filter(id => !outMap.has(id));
    if (!chunk.length) continue;
    const filt = encodeURIComponent(JSON.stringify([{ field: 'id', operator: 'IN', value: chunk }]));
    await Promise.all(levels.map(async lvl => {
      if (chunk.every(id => outMap.has(id))) return;
      const fields = SHEET_ENTITY_FIELDS[lvl];
      if (!fields) return;
      try {
        const url = `/${actId}/${lvl}?fields=${encodeURIComponent(fields)}&filtering=${filt}&limit=150`;
        const res = await metaRequest(url, 'GET', null, acct.token, 0, { accountName: acct.name, failFastOnCooldown: true });
        for (const item of ((res && Array.isArray(res.data)) ? res.data : [])) {
          if (item && item.id && !outMap.has(String(item.id))) {
            outMap.set(String(item.id), { level: lvl, entity: item, acct });
            added++;
          }
        }
      } catch (e) {
        if (!lastErr) lastErr = e.message || 'Meta lookup failed';
      }
    }));
  }
  return { count: added, error: lastErr };
}

async function fetchEntitiesByNameFilter(acct, level, rawName, indexCache) {
  const fields = SHEET_ENTITY_FIELDS[level] || SHEET_ENTITY_FIELDS.adsets;
  const actId = toActPathId(acct);
  const normWant = normEntityMatchName(rawName);
  const fKey = `${acct.name}::${level}::q::${normWant}`;
  if (indexCache.has(fKey)) return indexCache.get(fKey);
  const p = (async () => {
    try {
      const filt = JSON.stringify([{ field: 'name', operator: 'CONTAIN', value: String(rawName || '').trim() }]);
      const url = `/${actId}/${level}?fields=${encodeURIComponent(fields)}&filtering=${encodeURIComponent(filt)}&limit=100`;
      const res = await metaRequest(url, 'GET', null, acct.token, 0, { accountName: acct.name, failFastOnCooldown: true });
      const data = (res && Array.isArray(res.data)) ? res.data : [];
      if (data.length) return data;
    } catch { }
    return fetchAccountEntitiesIndex(acct, level, indexCache);
  })();
  indexCache.set(fKey, p);
  return p;
}

async function fetchAccountEntitiesIndex(acct, level, indexCache) {
  const cacheKey = `${acct.name}::${level}`;
  if (indexCache.has(cacheKey)) return indexCache.get(cacheKey);
  const p = (async () => {
    const fields = SHEET_ENTITY_FIELDS[level] || SHEET_ENTITY_FIELDS.adsets;
    const actId = toActPathId(acct);
    const items = [];
    let nextUrl = `/${actId}/${level}?fields=${encodeURIComponent(fields)}&limit=250`;
    for (let page = 0; page < 3 && nextUrl; page++) {
      const res = await metaRequest(nextUrl, 'GET', null, acct.token, 0, { accountName: acct.name, failFastOnCooldown: true });
      if (res && Array.isArray(res.data)) items.push(...res.data);
      const next = res && res.paging && res.paging.next;
      if (next && items.length < 750) {
        nextUrl = next.replace(/^https:\/\/graph\.facebook\.com\/v[\d.]+/, '');
      } else {
        nextUrl = '';
      }
    }
    return items;
  })();
  indexCache.set(cacheKey, p);
  return p;
}

async function resolveSheetRows(parsedRows) {
  const st = loadStore();
  await ensureAccountMetaNames(st, metaRequest).catch(() => {});
  const allAccts = Object.values(st.accounts || {}).filter(a => a && a.token && a.id);
  const byToken = [];
  const seenTok = new Set();
  for (const a of allAccts) {
    if (!seenTok.has(a.token)) { seenTok.add(a.token); byToken.push(a); }
  }
  const entityIndexCache = new Map();

  // Pre-resolve ALL numeric Target IDs in batches of 100 per account (1-3 Meta calls per 100 IDs instead of 3-24 calls per row)
  const preResolvedById = new Map(); // id -> { level, entity, acct }
  const acctBatchErrors = new Map(); // acctName -> error message
  const idsByAcct = new Map();       // acctName -> { acct, ids: Set, levels: Set }
  const unmappedIds = new Set();

  for (const row of parsedRows) {
    const idStr = String(row.targetId || '').trim();
    if (!/^\d{6,}$/.test(idStr)) continue;
    const matched = row.account ? resolveAccountMatch(row.account, st) : null;
    if (matched && matched.token) {
      if (!idsByAcct.has(matched.name)) {
        idsByAcct.set(matched.name, { acct: matched, ids: new Set(), levels: new Set() });
      }
      const entry = idsByAcct.get(matched.name);
      entry.ids.add(idStr);
      entry.levels.add(row.levelHint || '*');
    } else {
      unmappedIds.add(idStr);
    }
  }

  await Promise.all(Array.from(idsByAcct.values()).map(async ({ acct, ids, levels }) => {
    const wantLevels = levels.has('*') ? ['campaigns', 'adsets', 'ads'] : Array.from(levels);
    const res = await batchFetchEntitiesByIds(acct, Array.from(ids), wantLevels, preResolvedById);
    if (res.error && !acctBatchErrors.has(acct.name)) acctBatchErrors.set(acct.name, res.error);
  }));

  // Batch fallback ONLY for unmapped IDs (no Account column) or IDs not found on the stated account (skipping accounts in cooldown)
  const stillMissingIds = [];
  for (const row of parsedRows) {
    const idStr = String(row.targetId || '').trim();
    if (!/^\d{6,}$/.test(idStr) || preResolvedById.has(idStr)) continue;
    const matched = row.account ? resolveAccountMatch(row.account, st) : null;
    if (matched && acctBatchErrors.has(matched.name)) continue; // don't spam 7 other accounts when matched account is on cooldown
    if (!stillMissingIds.includes(idStr)) stillMissingIds.push(idStr);
  }
  if (stillMissingIds.length) {
    const readyAccts = allAccts.filter(a => {
      const snap = getAccountApiSnapshot(a.name);
      return !snap || (!snap.inCooldown && snap.status !== 'cooldown');
    });
    await runBoundedPool(readyAccts, 4, async a => {
      const rem = stillMissingIds.filter(id => !preResolvedById.has(id));
      if (!rem.length) return;
      await batchFetchEntitiesByIds(a, rem, ['campaigns', 'adsets', 'ads'], preResolvedById);
    });
  }

  const resolved = await runBoundedPool(parsedRows, 5, async row => {
    let matchedAcct = row.account ? resolveAccountMatch(row.account, st) : null;
    if (row.account && !matchedAcct && !/^\d{6,}$/.test(String(row.targetId || ''))) {
      return {
        ...row,
        ok: false,
        selected: false,
        error: `Account "${row.account}" could not be matched to configured accounts (MA1-MA4 / FA1-FA5).`
      };
    }

    let typed = null;
    let matchSource = 'id';
    const hasNumericId = /^\d{6,}$/.test(String(row.targetId || ''));

    if (hasNumericId) {
      const hit = preResolvedById.get(String(row.targetId).trim());
      if (hit && hit.entity) {
        typed = { level: hit.level, entity: hit.entity };
        if (hit.acct) matchedAcct = hit.acct;
      } else if (matchedAcct && acctBatchErrors.has(matchedAcct.name)) {
        return {
          ...row,
          ok: false,
          selected: false,
          account: matchedAcct.name,
          metaAccountName: getAccountDisplayMetaName(matchedAcct.name, st),
          error: acctBatchErrors.get(matchedAcct.name)
        };
      }
    } else if (row.entityNameHint && matchedAcct) {
      const levelToSearch = row.levelHint === 'campaigns' ? 'campaigns' : (row.levelHint === 'ads' ? 'ads' : 'adsets');
      const pool = await fetchEntitiesByNameFilter(matchedAcct, levelToSearch, row.entityNameHint, entityIndexCache).catch(() => []);
      const wantName = normEntityMatchName(row.entityNameHint);
      const wantCamp = normEntityMatchName(row.parentCampHint);
      let hits = pool.filter(e => normEntityMatchName(e.name) === wantName);
      if (hits.length > 1 && wantCamp && levelToSearch !== 'campaigns') {
        const scoped = hits.filter(e => e.campaign && normEntityMatchName(e.campaign.name) === wantCamp);
        if (scoped.length) hits = scoped;
      }
      if (hits.length === 1) {
        typed = { level: levelToSearch, entity: hits[0] };
        matchSource = 'name';
      } else if (hits.length > 1) {
        return {
          ...row,
          ok: false,
          selected: false,
          account: matchedAcct.name,
          metaAccountName: getAccountDisplayMetaName(matchedAcct.name, st),
          error: `${hits.length} ${levelToSearch} named "${row.entityNameHint}" found in ${matchedAcct.name} — keep Campaign Name or Target ID to disambiguate.`
        };
      } else {
        return {
          ...row,
          ok: false,
          selected: false,
          account: matchedAcct.name,
          metaAccountName: getAccountDisplayMetaName(matchedAcct.name, st),
          error: `${levelToSearch.slice(0, -1)} "${row.entityNameHint}" not found in ${matchedAcct.name}${row._sciError ? ' (Excel Target ID was scientific notation)' : ''}.`
        };
      }
    } else {
      return {
        ...row,
        ok: false,
        selected: false,
        error: row._sciError
          ? 'Target ID is in Excel scientific notation (e.g. 1.20E+17) and no Campaign/Ad Set Name + Account was given to look it up.'
          : `Missing Target ID${row.account ? ` for ${row.account}` : ''} — upload an Excel sheet with IDs or Campaign/Ad Set Names, or pick from "Choose Target IDs".`
      };
    }

    if (typed && typed.entity && typed.entity.account_id) {
      const rawActId = String(typed.entity.account_id).replace(/^act_/i, '');
      const ownerAcct = allAccts.find(x => String(x.id || '').replace(/^act_/i, '') === rawActId);
      if (ownerAcct) matchedAcct = ownerAcct;
    }

    if (!typed || !typed.entity || !matchedAcct) {
      return { ...row, ok: false, selected: false, error: `ID ${row.targetId} not found${row.account ? ` in ${row.account} or other accounts` : ''}` };
    }
    const { level, entity } = typed;
    const resolvedTargetId = String(entity.id || row.targetId);
    const parentCampId = level === 'campaigns'
      ? String(entity.id)
      : String(entity.campaign_id || (entity.campaign && entity.campaign.id) || '');
    const parentCampName = level === 'campaigns'
      ? String(entity.name || '')
      : String((entity.campaign && entity.campaign.name) || '');
    if (level === 'adsets' && row.expectedCampaignId && parentCampId && row.expectedCampaignId !== parentCampId) {
      return {
        ...row,
        targetId: resolvedTargetId,
        campaignId: parentCampId,
        campaignName: parentCampName,
        ok: false,
        selected: false,
        account: matchedAcct.name,
        metaAccountName: getAccountDisplayMetaName(matchedAcct.name, st),
        error: `AdSet ${resolvedTargetId} belongs to Campaign ${parentCampId}, not Campaign ${row.expectedCampaignId}.`
      };
    }

    const curStatus = entity.effective_status || entity.status || 'PAUSED';
    const curOwnStatus = entity.status || curStatus;
    const actNorm = String(row.action || '').trim().toUpperCase();
    const newStatus = /^(ACTIVE|ON|TURN ON|KEEP ON|UNPAUSE|ENABLE|START|LAUNCH|ACTIVATE|RESUME|RUN|LIVE)$/.test(actNorm)
      ? 'ACTIVE'
      : (/^(PAUSE|PAUSED|OFF|TURN OFF|DISABLE|STOP)$/.test(actNorm) ? 'PAUSED' : '');

    const isCbo = level === 'campaigns'
      ? !!(entity.daily_budget || entity.lifetime_budget)
      : !!(entity.campaign && (entity.campaign.daily_budget || entity.campaign.lifetime_budget));
    const curBudgetRs = entity.daily_budget ? Math.round(parseInt(entity.daily_budget, 10) / 100) : 0;
    const curBidRs = entity.bid_amount ? Math.round(parseInt(entity.bid_amount, 10) / 100) : 0;
    const ri = parseRoasInfo(entity.bid_constraints, entity.optimization_goal, entity.bid_strategy || (entity.campaign && entity.campaign.bid_strategy));

    const bgtEdit = computeAdjustedValue(curBudgetRs, row.budget, { isRoas: false });
    const bidEdit = row.bid ? computeAdjustedValue(ri.isRoas ? ri.curRoas : curBidRs, row.bid, { isRoas: ri.isRoas || /roas|x$/i.test(row.bid) }) : null;

    const actionsSummary = [];
    const statusDiffers = !!(newStatus && (newStatus !== curStatus || newStatus !== curOwnStatus));
    const renameDiffers = !!(row.rename && row.rename !== entity.name);
    const bgtDiffers = !!(bgtEdit && (level === 'campaigns' && !isCbo ? true : bgtEdit.value !== curBudgetRs));
    const bidDiffers = !!(bidEdit && (bidEdit.kind === 'roas' ? bidEdit.value !== ri.curRoas : bidEdit.value !== curBidRs));

    if (statusDiffers) actionsSummary.push(`Status ${curStatus} → ${newStatus}`);
    if (renameDiffers) actionsSummary.push(`Rename → "${row.rename}"`);
    if (bgtDiffers) actionsSummary.push(`Budget -> ${level === 'campaigns' && !isCbo ? `${row.budget} (ABO sets)` : `₹${curBudgetRs} → ₹${bgtEdit.value}`}`);
    if (bidDiffers) actionsSummary.push(bidEdit.kind === 'roas' ? `ROAS ${ri.curRoas || 0}x → ${bidEdit.value}x` : `Bid ₹${curBidRs} → ₹${bidEdit.value}`);
    if (row.ig) actionsSummary.push(`IG -> ${row.ig}`);
    if (row.includeLoc) actionsSummary.push(`Include Loc -> ${row.includeLoc}`);
    if (row.excludeLoc) actionsSummary.push(`Exclude Loc -> ${row.excludeLoc}`);
    if (row.age) actionsSummary.push(`Age -> ${row.age}`);
    if (row.gender) actionsSummary.push(`Gender -> ${row.gender}`);

    const hasRealChange = statusDiffers || renameDiffers || bgtDiffers || bidDiffers || !!(row.ig || row.includeLoc || row.excludeLoc || row.age || row.gender);
    if (!actionsSummary.length && newStatus) actionsSummary.push(`Already ${newStatus}`);
    if (row._skipReason) actionsSummary.unshift(`Skipped (${row._skipReason})`);

    return {
      ...row,
      targetId: resolvedTargetId,
      matchSource,
      ok: true,
      selected: hasRealChange && !row._skipReason,
      hasRealChange,
      account: matchedAcct.name,
      metaAccountName: getAccountDisplayMetaName(matchedAcct.name, st),
      level,
      entityName: entity.name || resolvedTargetId,
      campaignId: parentCampId,
      campaignName: parentCampName,
      adsetId: entity.adset_id || (entity.adset && entity.adset.id) || (level === 'adsets' ? String(entity.id) : ''),
      isCbo,
      isRoas: ri.isRoas,
      curStatus,
      newStatus,
      curBudgetRs,
      newBudgetRs: (bgtEdit && bgtEdit.value) || 0,
      budgetExpr: row.budget || '',
      curBidRs,
      curRoas: ri.curRoas,
      bidStrategy: entity.bid_strategy || (entity.campaign && entity.campaign.bid_strategy) || '',
      newBidRs: (bidEdit && bidEdit.kind === 'num') ? bidEdit.value : 0,
      newRoas: (bidEdit && bidEdit.kind === 'roas') ? bidEdit.value : 0,
      actionsSummary: actionsSummary.join(' · ') || 'No change detected'
    };
  });

  return resolved;
}

async function previewSheetActions({ sheetUrl = '', pastedText = '', sheets = null, xlsxBase64 = '', selectedTab = 'ALL', runGsheetsCli = null }) {
  const { parsedRows, tabsSummary } = await fetchSheetDataInput({ sheetUrl, pastedText, sheets, xlsxBase64, selectedTab, runGsheetsCli });
  const launchHit = Array.isArray(tabsSummary) && tabsSummary.find(t => /Launch sheet/i.test(String(t.reason || '')));
  if (launchHit) {
    throw new Error('This file is a Campaign / Ad Set LAUNCH sheet (has Root, Language, Ad # columns). Use Launch Studio → "➕ Ad Sets in Existing Camp (Sheet)" (or Ad Set Launch → "➕ Launch Ad Sets from Sheet"), not Panel Control Sheet Bulk Edits.');
  }
  if (!parsedRows.length) {
    throw new Error('No actionable rows found in the uploaded Excel / sheet.');
  }
  const rows = await resolveSheetRows(parsedRows);
  return {
    ok: true,
    total: rows.length,
    validCount: rows.filter(r => r.ok).length,
    actionableCount: rows.filter(r => r.ok && r.selected).length,
    tabsSummary: tabsSummary || [],
    rows
  };
}

async function executeSheetActions({ rows = [], userName = 'Team', jobId = '' }) {
  const valid = rows.filter(r => r.ok && r.account && r.targetId);
  const allResults = [];

  // 1. Standard entity updates (status, rename, budget, bid, ROAS) grouped by level
  for (const lvl of ['campaigns', 'adsets', 'ads']) {
    const pushItems = [];
    for (const r of valid.filter(x => x.level === lvl)) {
      const hasStatus = !!(r.newStatus && r.newStatus !== r.curStatus);
      const hasRename = !!(r.rename && r.rename !== r.entityName);
      const hasBgt = !!(r.budgetExpr || r.newBudgetRs > 0);
      const hasBid = !!(r.newBidRs > 0 && r.newBidRs !== r.curBidRs);
      const hasRoas = !!(r.newRoas > 0 && r.newRoas !== r.curRoas);
      if (!hasStatus && !hasRename && !hasBgt && !hasBid && !hasRoas) continue;

      let aboBudgetEdit = null;
      if (lvl === 'campaigns' && !r.isCbo && r.budgetExpr) {
        const clean = String(r.budgetExpr).trim().replace(/[₹,\s]/g, '');
        const pctM = clean.match(/^([+-])([\d.]+)%$/);
        const relM = clean.match(/^([+-])([\d.]+)$/);
        if (pctM) aboBudgetEdit = { op: 'pct', value: (pctM[1] === '-' ? -1 : 1) * parseFloat(pctM[2]), includePaused: false };
        else if (relM) aboBudgetEdit = { op: 'flat', value: (relM[1] === '-' ? -1 : 1) * parseFloat(relM[2]), includePaused: false };
        else if (parseFloat(clean) > 0) aboBudgetEdit = { op: 'set', value: parseFloat(clean), includePaused: false };
      }

      pushItems.push({
        id: r.targetId,
        name: r.entityName,
        curName: r.entityName,
        newName: hasRename ? r.rename : '',
        account: r.account,
        isCbo: !!r.isCbo,
        curStatus: r.curStatus,
        newStatus: r.newStatus || r.curStatus,
        curBudgetRs: r.curBudgetRs || 0,
        newBudgetRs: r.newBudgetRs || 0,
        aboBudgetEdit,
        curBidRs: r.curBidRs || 0,
        newBidRs: r.newBidRs || 0,
        curAdSetBidRs: r.curBidRs || 0,
        newAdSetBidRs: r.newBidRs || 0,
        curRoas: r.curRoas || 0,
        newRoas: r.newRoas || 0,
        curAdSetRoas: 0,
        newAdSetRoas: r.newRoas || 0,
        bidStrategy: r.bidStrategy || ''
      });
    }
    if (pushItems.length) {
      const pRes = await pushPanelUpdates({ mode: lvl, items: pushItems, userName, jobId });
      for (const out of (pRes.results || [])) allResults.push({ ...out, kind: 'panel' });
    }
  }

  // 2. Targeting updates grouped by identical patch signature
  const tgtBuckets = new Map();
  for (const r of valid) {
    if (!r.ig && !r.includeLoc && !r.excludeLoc && !r.age && !r.gender) continue;
    const patch = { includeMode: 'keep', excludeMode: 'keep', ageMode: 'keep', genderMode: 'keep', igMode: 'keep' };
    if (r.includeLoc) {
      const s = String(r.includeLoc).trim();
      if (/^\+/.test(s)) { patch.includeMode = 'add'; patch.includeLocation = s.slice(1).trim(); }
      else { patch.includeMode = 'replace'; patch.includeLocation = s.replace(/^replace:/i, '').trim(); }
    }
    if (r.excludeLoc) {
      const s = String(r.excludeLoc).trim();
      if (/^clear$/i.test(s)) patch.excludeMode = 'clear';
      else if (/^replace:/i.test(s)) { patch.excludeMode = 'replace'; patch.excludeLocation = s.replace(/^replace:/i, '').trim(); }
      else { patch.excludeMode = 'add'; patch.excludeLocation = s.replace(/^\+/, '').trim(); }
    }
    if (r.age) {
      const m = String(r.age).match(/(\d{2})\s*[-–to]+\s*(\d{2})/i) || String(r.age).match(/(\d{2})\+/);
      if (m) {
        patch.ageMode = 'edit';
        patch.ageMin = parseInt(m[1], 10);
        patch.ageMax = m[2] ? parseInt(m[2], 10) : 65;
      }
    }
    if (r.gender) {
      const g = String(r.gender).trim().toUpperCase();
      patch.genderMode = 'edit';
      patch.gender = /^M/.test(g) ? 'MALE' : (/^F/.test(g) ? 'FEMALE' : 'ALL');
    }
    if (r.ig) {
      const ig = String(r.ig).trim();
      if (/^(broad|clear|none)$/i.test(ig)) patch.igMode = 'broad';
      else { patch.igMode = 'set'; patch.ig = ig; }
    }
    const sig = JSON.stringify(patch);
    if (!tgtBuckets.has(sig)) tgtBuckets.set(sig, { patch, items: [] });
    tgtBuckets.get(sig).items.push({ id: r.targetId, adsetId: r.adsetId || '', account: r.account, level: r.level, name: r.entityName });
  }

  for (const { patch, items } of tgtBuckets.values()) {
    const tRes = await updatePanelTargeting({ items, patch, userName, jobId });
    for (const out of (tRes.results || [])) allResults.push({ ...out, kind: 'targeting' });
  }

  const okCount = allResults.filter(x => x.ok).length;
  return { ok: okCount > 0 || allResults.length === 0, okCount, failCount: allResults.length - okCount, results: allResults };
}

module.exports = {
  fetchPanelCampaigns,
  fetchPanelAccountDetails,
  fetchPanelAdSets,
  fetchPanelAds,
  lookupPanelById,
  pushPanelUpdates,
  fetchEntityTargeting,
  updatePanelTargeting,
  previewSheetActions,
  executeSheetActions,
  duplicatePanelEntity,
  duplicateCampaignsBatch,
  scanAdsetsGeoExpansion,
  disableAdsetsGeoExpansion,
  loadPanelEditLogs,
  clearPanelEditLogs,
  getUserPanelViews,
  saveUserPanelViews,
  replaceCampaignIgInName,
  _guard: { isEntityActiveForClone, parseSheet2DTab }
};
