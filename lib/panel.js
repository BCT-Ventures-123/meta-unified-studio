'use strict';

const fs = require('fs');
const path = require('path');
const { DATA_DIR, atomicWriteJson, loadStore, appendTeamActivity } = require('./store');

const PANEL_LOGS_PATH = path.join(DATA_DIR, 'panel-logs.json');

function loadPanelEditLogs() {
  try {
    if (fs.existsSync(PANEL_LOGS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(PANEL_LOGS_PATH, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch {}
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
    } catch {}
  }
  const next = [...stamped.reverse(), ...cur].slice(0, 500);
  try {
    atomicWriteJson(PANEL_LOGS_PATH, next);
  } catch {}
  return next;
}

function clearPanelEditLogs() {
  try {
    atomicWriteJson(PANEL_LOGS_PATH, []);
  } catch {}
  return [];
}
const { DEFAULT_LINK } = require('./presets');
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
  updateAdStatusWithCreativeFallback,
  sanitizeTargetingAdvantageOff,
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
  enforceAccountPixel
} = require('./meta');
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
  const ins = buildInsightsField('spend,impressions,clicks,inline_link_clicks,cpm,cpc,ctr,actions', dateOpts);
  if (view === 'campaigns') {
    return `id,name,status,effective_status,created_time,daily_budget,lifetime_budget,bid_strategy,${ins},adsets.limit(50){id,daily_budget,lifetime_budget,bid_amount,effective_status}`;
  }
  if (view === 'ads') {
    return `id,name,status,effective_status,created_time,adset{id,name},campaign{id,name},creative{id,thumbnail_url,image_url},${ins}`;
  }
  return `id,name,status,effective_status,created_time,daily_budget,lifetime_budget,bid_strategy,bid_amount,campaign{id,name,daily_budget,lifetime_budget},${ins}`;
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
  const cpt = realSales > 0 ? Math.round(spendExact / realSales) : null;
  const cvr = (clicks > 0 && realSales > 0) ? Math.round((realSales / clicks) * 10000) / 100 : 0;
  const linkCvr = (linkClicks > 0 && realSales > 0) ? Math.round((realSales / linkClicks) * 10000) / 100 : 0;

  return {
    spendToday,
    impressions,
    clicks,
    linkClicks,
    cpm: Math.round((Number.isFinite(cpmRaw) ? cpmRaw : 0) * 100) / 100,
    cpc: Math.round((Number.isFinite(cpcRaw) ? cpcRaw : 0) * 100) / 100,
    ctr: Math.round((Number.isFinite(ctrRaw) ? ctrRaw : 0) * 100) / 100,
    cvr,
    linkCvr,
    realSales,
    cpt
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
  for (const asObj of (activeAdsets.length ? activeAdsets : validAdsets)) {
    if (asObj.bid_amount) {
      curAdSetBidRs = Math.round(parseInt(asObj.bid_amount, 10) / 100);
      break;
    }
  }

  const aboActive = summarizeAboAdSets(activeAdsets);
  const aboAll = summarizeAboAdSets(validAdsets);
  const metrics = extractPanelInsightsMetrics(c, realConvs);

  return {
    id: String(c.id),
    account: acctName,
    name: c.name || c.id,
    createdTime: c.created_time || '',
    status: c.effective_status || c.status || 'PAUSED',
    budgetMode: isCbo ? 'CBO' : 'ABO',
    isCbo,
    curBudgetRs,
    curAdSetBidRs,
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
  const bidStrategy = as.bid_strategy || 'LOWEST_COST_WITHOUT_CAP';
  const metrics = extractPanelInsightsMetrics(as, realConvs);

  return {
    id: String(as.id),
    account: acctName,
    campaignId: camp.id ? String(camp.id) : '',
    campaignName: camp.name || camp.id || '',
    name: as.name || as.id,
    createdTime: as.created_time || '',
    status: as.effective_status || as.status || 'PAUSED',
    budgetMode: isCbo ? 'CBO' : 'ABO',
    isCbo,
    curBudgetRs,
    bidStrategy,
    curBidRs,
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

  rows.sort(comparePanelRowsBySeries);
  return { ok: true, rows, errors, rateLimitedAccounts };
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

  rows.sort(comparePanelRowsBySeries);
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

  rows.sort(comparePanelRowsBySeries);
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
        const [campRes, asRes] = await Promise.all([
          metaRequest(`/${acct.id}/campaigns?fields=${encodeURIComponent(campFields)}&filtering=${fltId}&limit=50`, 'GET', null, acct.token, 1, { accountName: acct.name, failFastOnCooldown: true }),
          metaRequest(`/${acct.id}/adsets?fields=id,campaign_id&filtering=${fltId}&limit=50`, 'GET', null, acct.token, 1, { accountName: acct.name, failFastOnCooldown: true })
        ]);
        for (const c of (campRes && campRes.data) || []) {
          if (!seenCamp.has(String(c.id))) {
            seenCamp.add(String(c.id));
            campaigns.push(mapCampaignRow(c, acct.name, realConvs));
          }
        }
        const parentCampIds = Array.from(new Set(((asRes && asRes.data) || []).map(a => String(a.campaign_id)).filter(id => id && !seenCamp.has(id))));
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
        const [asById, asByCamp] = await Promise.all([
          metaRequest(`/${acct.id}/adsets?fields=${encodeURIComponent(adsetFields)}&filtering=${fltId}&limit=100`, 'GET', null, acct.token, 1, { accountName: acct.name, failFastOnCooldown: true }),
          metaRequest(`/${acct.id}/adsets?fields=${encodeURIComponent(adsetFields)}&filtering=${fltCamp}&limit=100`, 'GET', null, acct.token, 1, { accountName: acct.name, failFastOnCooldown: true })
        ]);
        for (const asObj of [...((asById && asById.data) || []), ...((asByCamp && asByCamp.data) || [])]) {
          if (!seenAs.has(String(asObj.id))) {
            seenAs.add(String(asObj.id));
            adsets.push(mapAdSetRow(asObj, acct.name, realConvs));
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
  rows.sort(comparePanelRowsBySeries);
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
                const r = await metaRequest(`/${it.id}`, 'POST', campPayload, acct.token, 2, { accountName: acct.name, shouldStop });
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

              if (it.newAdSetBidRs > 0 && Number(it.newAdSetBidRs) !== Number(it.curAdSetBidRs)) {
                const asRes = await metaRequest(
                  `/${it.id}/adsets?fields=id,bid_strategy&effective_status=${encodeURIComponent('["ACTIVE"]')}&limit=100`,
                  'GET',
                  null,
                  acct.token,
                  2,
                  { accountName: acct.name, shouldStop }
                );
                const activeAdsets = (asRes && asRes.data) || [];
                let bidOk = 0;
                for (let bIdx = 0; bIdx < activeAdsets.length; bIdx += 5) {
                  if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
                  const bChunk = activeAdsets.slice(bIdx, bIdx + 5);
                  await Promise.all(bChunk.map(async asObj => {
                    const bidPayload = { bid_amount: String(Math.round(Number(it.newAdSetBidRs) * 100)) };
                    if (asObj.bid_strategy !== 'COST_CAP' && asObj.bid_strategy !== 'LOWEST_COST_WITH_BID_CAP') {
                      bidPayload.bid_strategy = 'COST_CAP';
                    }
                    const br = await metaRequest(`/${asObj.id}`, 'POST', bidPayload, acct.token, 1, { accountName: acct.name, shouldStop });
                    if (!br || !br.error) bidOk++;
                  }));
                }
                msgParts.push(`Bid ₹${Math.round(Number(it.newAdSetBidRs))} on ${bidOk}/${activeAdsets.length} adsets`);
              }

              if (!msgParts.length) return { id: it.id, name: it.name || it.id, account: acct.name, ok: false, message: 'No changes detected' };
              return { id: it.id, name: campPayload.name || it.name || it.id, updatedName: campPayload.name || null, account: acct.name, ok: true, message: msgParts.join(' · '), updatedAboActive, updatedAboAll };
            } else if (mode === 'ads') {
              if (!it.newStatus || (it.newStatus !== 'ACTIVE' && it.newStatus !== 'PAUSED') || it.newStatus === it.curStatus) {
                return { id: it.id, name: it.name || it.id, account: acct.name, ok: false, message: 'No status change detected' };
              }
              const out = await updateAdStatusWithCreativeFallback(acct, it.id, it.newStatus, it.name || '', shouldStop);
              return { id: it.id, name: it.name || it.id, account: acct.name, ok: true, message: out.cleaned ? `Status ${it.newStatus} (cleaned creative)` : `Status ${it.newStatus}` };
            } else {
              const payload = {};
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
              if (!Object.keys(payload).length) {
                return { id: it.id, name: it.name || it.id, account: acct.name, ok: false, message: it.isCbo ? 'No valid changes (CBO budget is on Campaign)' : 'No changes detected' };
              }
              const r = await metaRequest(`/${it.id}`, 'POST', payload, acct.token, 2, { accountName: acct.name, shouldStop });
              if (r && r.error) throw new Error(parseMetaError(r));

              const parts = [];
              if (payload.status) parts.push(payload.status);
              if (payload.daily_budget) parts.push(`Budget ₹${Math.round(Number(it.newBudgetRs))}`);
              if (payload.bid_amount) parts.push(`Bid ₹${Math.round(Number(it.newBidRs))}`);
              return { id: it.id, name: it.name || it.id, account: acct.name, ok: true, message: parts.join(' · ') };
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

    const copyFallback = getAdCopyForLang((parsedAdset && parsedAdset.lang) || 'Hindi');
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
    const destUrl = (vData.call_to_action && vData.call_to_action.value && vData.call_to_action.value.link)
      || lData.link
      || (afs.link_urls && afs.link_urls[0] && afs.link_urls[0].website_url)
      || tgtAcct.destUrl
      || DEFAULT_LINK;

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

async function duplicateCampaignCrossAccount({
  srcAccount,
  targetAccount,
  campaignId,
  name = '',
  customName = '',
  statusOption = 'PAUSED',
  budgetOverrideRs = null,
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

  const lk = acquireAccountLock(tgtAcctName, {
    holder: userName,
    task: `Cross-Acct Dup (${srcAcctName} -> ${tgtAcctName})`,
    detail: name || campaignId,
    jobId
  });
  if (!lk.ok) throw new Error(lk.error);

  const shouldStop = () => isJobStopped(jobId);
  let newCampId = '';

  try {
    const campFields = 'id,name,objective,status,effective_status,daily_budget,lifetime_budget,bid_strategy,special_ad_categories';
    const srcCamp = await metaRequest(`/${campaignId}?fields=${encodeURIComponent(campFields)}`, 'GET', null, srcAcct.token, 2, { accountName: srcAcctName, shouldStop });
    if (!srcCamp || !srcCamp.id) throw new Error(`Failed reading source campaign: ${parseMetaError(srcCamp)}`);

    const newCampName = String(customName || '').trim() || `${srcCamp.name || name || campaignId} (${tgtAcctName})`.trim();
    const isCbo = !!(srcCamp.daily_budget || srcCamp.lifetime_budget);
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
      if (srcCamp.bid_strategy) campPayload.bid_strategy = srcCamp.bid_strategy;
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

    // Fetch source ad sets & ads
    const asFields = 'id,name,status,effective_status,daily_budget,lifetime_budget,bid_amount,bid_strategy,bid_constraints,billing_event,optimization_goal,targeting,promoted_object,attribution_spec,pacing_type,destination_type,ads.limit(100){id,name,status,effective_status,creative{id,name,object_story_spec,asset_feed_spec,branded_content_sponsor_page_id}}';
    const srcAdsets = [];
    await fetchAllMeta(
      `/${campaignId}/adsets?fields=${encodeURIComponent(asFields)}&effective_status=${encodeURIComponent('["ACTIVE","PAUSED"]')}&limit=100`,
      srcAcct.token,
      as => { if (as && as.id) srcAdsets.push(as); },
      { accountName: srcAcctName, maxPages: 10, shouldStop }
    );
    if (!srcAdsets.length) {
      await rollbackEmptyCampaign(tgtAcct, newCampId);
      throw new Error('Source campaign has no active or paused ad sets to duplicate.');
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
      if (srcAs.destination_type && srcAs.destination_type !== 'UNDEFINED') asPayload.destination_type = srcAs.destination_type;
      if (srcAs.attribution_spec) asPayload.attribution_spec = JSON.stringify(srcAs.attribution_spec);
      if (srcAs.pacing_type) asPayload.pacing_type = JSON.stringify(srcAs.pacing_type);

      // Remap Pixel to Target Account's pixel
      if (tgtAcct.pixel) {
        const srcEv = (srcAs.promoted_object && srcAs.promoted_object.custom_event_type) || 'PURCHASE';
        asPayload.promoted_object = JSON.stringify({ pixel_id: tgtAcct.pixel, custom_event_type: srcEv });
      }
      if (srcAs.targeting) {
        const rawTgt = typeof srcAs.targeting === 'string' ? JSON.parse(srcAs.targeting) : srcAs.targeting;
        asPayload.targeting = JSON.stringify(sanitizeTargetingAdvantageOff(rawTgt));
      }

      let asRes = await metaRequest(`/${tgtAcct.id}/adsets`, 'POST', asPayload, tgtAcct.token, 2, { accountName: tgtAcctName, shouldStop });
      if (asRes && asRes.error && /1359036|too many adgroups/i.test(parseMetaError(asRes))) {
        await freeAccountQuotaWithLock(tgtAcct, 10);
        asRes = await metaRequest(`/${tgtAcct.id}/adsets`, 'POST', asPayload, tgtAcct.token, 1, { accountName: tgtAcctName, shouldStop });
      }
      if (!asRes || !asRes.id) {
        warnings.push(`AdSet "${srcAs.name}": ${parseMetaError(asRes)}`);
        return;
      }
      const newAsId = String(asRes.id);

      const srcAds = ((srcAs.ads && srcAs.ads.data) || []).filter(a => {
        const eff = String(a.effective_status || a.status || '').toUpperCase();
        return eff !== 'DELETED' && eff !== 'ARCHIVED';
      });
      const activeSrcAds = srcAds.filter(a => String(a.effective_status || a.status || '').toUpperCase() === 'ACTIVE');
      const adsToClone = activeSrcAds.length ? activeSrcAds : srcAds;

      let adsOkHere = 0;
      await runBoundedPool(adsToClone, 4, async ad => {
        if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
        for (const pm of passes) {
          const clonedName = `${String(ad.name || 'Ad').trim()}${pm.suffix}`;
          try {
            const crId = await cloneCreativeToTargetAccount(srcAcct, tgtAcct, ad, tgtPageId, pm.sponsorPageId, parsed, offersByProduct, uploadCache, shouldStop);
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

    appendPanelEditLogs([{
      user: userName,
      account: `${srcAcctName} -> ${tgtAcctName}`,
      action: 'Cross-Account Clone',
      level: 'campaigns',
      targetId: newCampId,
      targetName: `${srcCamp.name || campaignId} -> ${newCampName}`,
      change: `${createdAdsets} sets, ${createdAds} ads (${statusOption})${warnings.length ? ` · ${warnings.length} warning(s)` : ''}`,
      ok: true
    }]);
    appendTeamActivity({
      user: userName,
      module: 'Panel Control',
      account: tgtAcctName,
      summary: `Cross-duplicated ${srcAcctName} campaign "${srcCamp.name}" -> ${tgtAcctName} "${newCampName}" (${createdAdsets} sets, ${createdAds} ads)`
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
      await rollbackEmptyCampaign(tgtAcct, newCampId).catch(() => {});
    }
    throw err;
  } finally {
    if (!keepParentLock) releaseAccountLock(tgtAcctName, jobId);
  }
}

async function duplicatePanelEntity({ type = 'adset', account, targetAccount = '', id, name = '', customName = '', statusOption = 'PAUSED', budgetOverrideRs = null, userName = 'Team', jobId = '', keepParentLock = false }) {
  const st = loadStore();
  const acctName = String(account || '').toUpperCase();
  const tgtName = String(targetAccount || acctName).toUpperCase();
  if (type === 'campaign' && tgtName && tgtName !== acctName) {
    return duplicateCampaignCrossAccount({
      srcAccount: acctName,
      targetAccount: tgtName,
      campaignId: id,
      name,
      customName,
      statusOption,
      budgetOverrideRs,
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

    if (copyRes && copyRes.error && /1359036|too many adgroups/i.test(parseMetaError(copyRes))) {
      await freeAccountQuota(acct, 10);
      copyRes = await metaRequest(
        `/${id}/copies`,
        'POST',
        { deep_copy: 'true', status_option: statusOption === 'ACTIVE' ? 'ACTIVE' : 'PAUSED' },
        acct.token,
        2,
        { accountName: acctName, shouldStop }
      );
    }

    const newId = copyRes && (copyRes.copied_campaign_id || copyRes.copied_adset_id || copyRes.copied_ad_id || copyRes.id);
    if (!newId) {
      throw new Error(`Duplicate failed: ${parseMetaError(copyRes)}`);
    }

    await metaRequest(`/${newId}`, 'POST', { name: newName }, acct.token, 1, { accountName: acctName, shouldStop });
    // Pixel always from Settings → Accounts & Quota (copied ad sets may carry another pixel)
    try {
      if (type === 'adset') {
        await enforceAccountPixel(acct, String(newId), undefined, shouldStop);
      } else if (type === 'campaign') {
        const ch = await metaRequest(`/${newId}/adsets?fields=id,promoted_object&limit=100`, 'GET', null, acct.token, 1, { accountName: acctName, shouldStop });
        for (const as of ((ch && ch.data) || [])) await enforceAccountPixel(acct, as.id, as.promoted_object || null, shouldStop);
      }
    } catch (e) { console.warn('[pixel] duplicate check failed:', e && e.message); }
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

    return { ok: true, newId: String(newId), newName, targetAccount: acctName, status: statusOption };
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
  userName = 'Team',
  jobId = '',
  onProgress = () => {}
}) {
  const srcCamps = (Array.isArray(campaigns) ? campaigns : []).filter(c => c && c.id && c.account);
  const tgtList = Array.from(new Set((Array.isArray(targetAccounts) ? targetAccounts : []).map(a => String(a || '').trim().toUpperCase()).filter(Boolean)));
  if (!srcCamps.length) throw new Error('Select at least one source campaign.');
  if (!tgtList.length) throw new Error('Select at least one target account.');

  const total = srcCamps.length * tgtList.length;
  const suffix = String(nameSuffix || '').trim();
  const singlePairCustom = (total === 1 && String(customName || '').trim()) ? String(customName || '').trim() : '';

  const byTarget = new Map();
  for (const tgtAcct of tgtList) {
    const queue = [];
    for (const c of srcCamps) {
      const srcAcct = String(c.account || '').toUpperCase();
      const baseName = String(c.name || c.id || '').trim();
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
    say: msg => { try { onProgress(msg); } catch {} },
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

module.exports = {
  fetchPanelCampaigns,
  fetchPanelAdSets,
  fetchPanelAds,
  lookupPanelById,
  pushPanelUpdates,
  duplicatePanelEntity,
  duplicateCampaignsBatch,
  scanAdsetsGeoExpansion,
  disableAdsetsGeoExpansion,
  loadPanelEditLogs,
  clearPanelEditLogs
};
