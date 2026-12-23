'use strict';

const { loadStore, appendTeamActivity } = require('./store');
const { langOrHindi, productOfName } = require('./presets');
const { getRootsForProduct } = require('./drive');
const {
  metaRequest,
  fetchAllMeta,
  parseMetaError,
  resolveRealConversionsForAccount,
  sumRealActions,
  updateAdStatusWithCreativeFallback,
  runBoundedPool
} = require('./meta');
const {
  runAccountQueue,
  mapAccountsBounded,
  isJobStopped,
  getAccountApiSnapshot
} = require('./gateway');
const { parseAdSetFlexible, resolveAccounts, getIstDateOffsetStr } = require('./analyzer_pusher');
const { resolveState, recordAutomationRun } = require('./rules');
const topAds = require('./top_ads');

const { comparePerf, calcPerfScore, makeRootLangKey } = topAds._guard;

function acctSeriesRank(name) {
  const m = String(name || '').trim().toUpperCase().match(/^(MA|FA)(\d+)$/);
  if (m) return { g: m[1] === 'MA' ? 0 : 1, n: parseInt(m[2], 10) };
  return { g: 2, n: 9999 };
}

function compareAccountNames(a, b) {
  const ra = acctSeriesRank(a);
  const rb = acctSeriesRank(b);
  return (ra.g - rb.g) || (ra.n - rb.n) || String(a || '').localeCompare(String(b || ''));
}

/**
 * Shared Top-Ad-Sets winner comparator for ranking similar ad sets inside one campaign.
 * Returns < 0 if `a` performed better than `b` (so `a` should be KEPT first).
 */
function compareAdSetsForKeep(a, b, refCpt = 250) {
  const perf = comparePerf(a.sales || 0, a.cpt || 0, b.sales || 0, b.cpt || 0, refCpt);
  if (perf !== 0) return perf;
  const aActive = String(a.effectiveStatus || '').toUpperCase() === 'ACTIVE' ? 1 : 0;
  const bActive = String(b.effectiveStatus || '').toUpperCase() === 'ACTIVE' ? 1 : 0;
  if (bActive !== aActive) return bActive - aActive;
  const aClicks = Number(a.clicks || 0);
  const bClicks = Number(b.clicks || 0);
  if (bClicks !== aClicks) return bClicks - aClicks;
  const aHasSpend = (Number(a.spend || 0) > 0) ? 1 : 0;
  const bHasSpend = (Number(b.spend || 0) > 0) ? 1 : 0;
  if (bHasSpend !== aHasSpend) return bHasSpend - aHasSpend;
  return (Number(b.createdMs || 0) - Number(a.createdMs || 0)) || String(a.adsetId || '').localeCompare(String(b.adsetId || ''));
}

/**
 * Rule 1 (Cleanup): Scan each campaign for 2+ ad sets matching the same Product + Root + Language
 * from full ad set name parsing, score them on last N days (default 3d) using Top Ad Set logic,
 * and mark #1 KEEP + weaker duplicate(s) PAUSE.
 */
async function scanSimilarAdSets({ accounts = ['ALL'], days = 3, refCpt = 250, includePaused = false } = {}) {
  const winDays = Math.max(1, Math.min(30, parseInt(days, 10) || 3));
  const cptCap = Math.max(50, parseFloat(refCpt) || 250);
  const targetAccts = resolveAccounts(accounts);

  const sinceStr = getIstDateOffsetStr(winDays - 1);
  const untilStr = getIstDateOffsetStr(0);

  const offersPromise = Promise.all([
    getRootsForProduct('AT').catch(() => []),
    getRootsForProduct('MT').catch(() => [])
  ]).then(([AT, MT]) => ({ AT, MT }));

  const groups = [];
  const rows = [];
  const errors = [];
  const rateLimitedAccounts = [];

  await mapAccountsBounded(targetAccts, async acct => {
    const preSnap = getAccountApiSnapshot(acct.name);
    if (preSnap.inCooldown || preSnap.status === 'cooldown') {
      rateLimitedAccounts.push({
        account: acct.name,
        cooldownSecLeft: preSnap.cooldownSecLeft || 300,
        reason: preSnap.lastReason || `API usage ${preSnap.effectivePct}%`
      });
      return;
    }

    try {
      const asStatuses = includePaused ? ['ACTIVE', 'PAUSED'] : ['ACTIVE'];
      const asFilter = encodeURIComponent(JSON.stringify([{ field: 'effective_status', operator: 'IN', value: asStatuses }]));
      const asFields = 'id,name,effective_status,created_time,daily_budget,campaign_id,campaign{id,name,effective_status}';
      const asUrl = `/${acct.id}/adsets?fields=${encodeURIComponent(asFields)}&filtering=${asFilter}&limit=250`;

      const insFilter = encodeURIComponent(JSON.stringify([{ field: 'adset.effective_status', operator: 'IN', value: asStatuses }]));
      const timeRange = encodeURIComponent(JSON.stringify({ since: sinceStr, until: untilStr }));
      const insUrl = `/${acct.id}/insights?level=adset&time_range=${timeRange}&filtering=${insFilter}&fields=adset_id,spend,clicks,impressions,actions&limit=500`;

      const rawAdsets = [];
      const insByAdset = new Map();

      const [realConvs] = await Promise.all([
        resolveRealConversionsForAccount(acct),
        fetchAllMeta(asUrl, acct.token, as => {
          if (!as || !as.id) return;
          if (!includePaused && as.campaign && String(as.campaign.effective_status || '').toUpperCase() !== 'ACTIVE') return;
          rawAdsets.push(as);
        }, { accountName: acct.name, maxPages: 12, failFastOnCooldown: true }),
        fetchAllMeta(insUrl, acct.token, r => {
          if (!r || !r.adset_id) return;
          insByAdset.set(String(r.adset_id), r);
        }, { accountName: acct.name, maxPages: 12, failFastOnCooldown: true })
      ]);

      const offersByProduct = await offersPromise;
      const buckets = new Map();

      for (const as of rawAdsets) {
        const asId = String(as.id);
        const asName = as.name || asId;
        const camp = as.campaign || {};
        const campId = String(as.campaign_id || camp.id || '');
        const campName = camp.name || campId;
        if (!campId) continue;

        const parsed = parseAdSetFlexible(asName, campName, offersByProduct);
        if (!parsed.valid || !parsed.offer || parsed.offer === 'ROOT') continue;

        const lang = langOrHindi(parsed.lang);
        const rlKey = makeRootLangKey(parsed.product, parsed.offer, lang);
        if (!rlKey) continue;

        const groupKey = `${campId}::${rlKey}`;
        if (!buckets.has(groupKey)) {
          buckets.set(groupKey, {
            groupKey,
            account: acct.name,
            state: resolveState(campName) || 'Unmapped',
            campaignId: campId,
            campaignName: campName,
            product: parsed.product,
            offer: parsed.offer,
            lang,
            rlKey,
            items: []
          });
        }

        const ins = insByAdset.get(asId) || null;
        const spend = ins ? (parseFloat(ins.spend || 0) || 0) : 0;
        const sales = ins ? sumRealActions(ins.actions, realConvs) : 0;
        const clicks = ins ? (parseInt(ins.clicks || 0, 10) || 0) : 0;
        const impressions = ins ? (parseInt(ins.impressions || 0, 10) || 0) : 0;
        const cpt = sales > 0 ? Math.round(spend / sales) : 0;
        const createdMs = as.created_time ? new Date(as.created_time).getTime() : 0;
        const ageDays = createdMs ? Math.max(0, Math.floor((Date.now() - createdMs) / 86400000)) : 0;

        buckets.get(groupKey).items.push({
          uid: `dup_${acct.name}_${asId}`,
          account: acct.name,
          state: resolveState(campName) || 'Unmapped',
          campaignId: campId,
          campaignName: campName,
          adsetId: asId,
          adsetName: asName,
          effectiveStatus: as.effective_status || 'ACTIVE',
          budgetRs: as.daily_budget ? Math.round(parseInt(as.daily_budget, 10) / 100) : 0,
          createdTime: as.created_time || '',
          createdMs,
          ageDays,
          product: parsed.product || productOfName(asName, campName),
          offer: parsed.offer,
          lang,
          rlKey,
          spend: Math.round(spend * 100) / 100,
          sales: Math.round(sales * 100) / 100,
          cpt,
          clicks,
          impressions,
          perfScore: Math.round(calcPerfScore(sales, cpt, cptCap) * 100) / 100
        });
      }

      for (const grp of buckets.values()) {
        if (grp.items.length < 2) continue;
        grp.items.sort((a, b) => compareAdSetsForKeep(a, b, cptCap));
        const winner = grp.items[0];
        const decorated = grp.items.map((it, idx) => {
          const isKeep = idx === 0;
          const reason = isKeep
            ? (it.sales > 0
              ? `Best in group (${it.sales}s · ₹${it.cpt} CPT over ${winDays}d) — KEEP`
              : `No ${winDays}d sales in group — best activity / newest — KEEP`)
            : (winner.sales > 0
              ? `Weaker than "${winner.adsetName}" (${winner.sales}s · ₹${winner.cpt}) — PAUSE`
              : `Duplicate of "${winner.adsetName}" — PAUSE`);
          return {
            ...it,
            groupKey: grp.groupKey,
            groupSize: grp.items.length,
            rank: idx + 1,
            role: isKeep ? 'KEEP' : 'PAUSE',
            suggestedPause: !isKeep,
            selected: !isKeep,
            reason
          };
        });
        groups.push({
          ...grp,
          items: decorated
        });
        rows.push(...decorated);
      }
    } catch (e) {
      if (e.isApiLimit || /API_LIMIT_REACHED/i.test(e.message || '')) {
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
  }, 5);

  groups.sort((a, b) => compareAccountNames(a.account, b.account) || a.campaignName.localeCompare(b.campaignName) || a.offer.localeCompare(b.offer));
  rows.sort((a, b) => compareAccountNames(a.account, b.account) || a.campaignName.localeCompare(b.campaignName) || a.groupKey.localeCompare(b.groupKey) || (a.rank - b.rank));

  const summary = {
    groupsCount: groups.length,
    totalAdsets: rows.length,
    keepCount: rows.filter(r => r.role === 'KEEP').length,
    pauseCount: rows.filter(r => r.role === 'PAUSE').length,
    days: winDays,
    refCpt: cptCap
  };
  return { ok: true, groups, rows, summary, window: { since: sinceStr, until: untilStr, days: winDays }, errors, rateLimitedAccounts };
}

async function pauseCleanupEntities({
  items = [],
  idField = 'adsetId',
  nameField = 'adsetName',
  actionLabel = 'PAUSE',
  moduleLabel = 'Cleanup',
  taskName = 'Cleanup',
  userName = 'Team',
  jobId = '',
  pauseFn,
  summaryVerb = 'Paused'
}) {
  const startedAt = Date.now();
  const st = loadStore();
  const byAcct = new Map();
  for (const it of items) {
    const aName = String(it.account || '').toUpperCase();
    if (!byAcct.has(aName)) byAcct.set(aName, []);
    byAcct.get(aName).push(it);
  }
  const accts = Array.from(byAcct.keys()).map(k => st.accounts[k]).filter(Boolean);
  const results = [];
  const logEntries = [];

  await runAccountQueue({
    accts,
    itemsByAcct: byAcct,
    jobId,
    concurrency: 2,
    lockInfo: (acct, n) => ({ holder: userName, task: taskName, detail: `${summaryVerb} ${n} item(s)` }),
    shouldStop: () => isJobStopped(jobId),
    onGiveUp: (acct, rem, reason) => {
      for (const it of rem) {
        const eid = it[idField];
        const ename = it[nameField] || eid;
        results.push({ uid: it.uid, [idField]: eid, adsetId: it.adsetId, account: acct.name, ok: false, message: reason });
        logEntries.push({ account: acct.name, state: it.state || '', campaign: it.campaignName || '', adset: it.adsetName || '', target: ename, targetId: eid, action: actionLabel, ok: false, result: 'FAILED', error: reason });
      }
    }
  }, async (acct, list, ctx) => {
    const shouldStop = () => isJobStopped(jobId);
    await runBoundedPool(list, 3, async it => {
      if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
      if (ctx.shouldPark()) return;
      const eid = it[idField];
      const ename = it[nameField] || eid;
      try {
        await pauseFn(acct, it, shouldStop);
        results.push({ uid: it.uid, [idField]: eid, adsetId: it.adsetId, account: acct.name, ok: true, message: 'PAUSED' });
        logEntries.push({ account: acct.name, state: it.state || '', campaign: it.campaignName || '', adset: it.adsetName || '', target: ename, targetId: eid, action: actionLabel, ok: true, detail: it.reason || '', result: 'PAUSED' });
        ctx.markDone(it);
      } catch (e) {
        if (ctx.parkOnLimitError(e)) return;
        results.push({ uid: it.uid, [idField]: eid, adsetId: it.adsetId, account: acct.name, ok: false, message: e.message });
        logEntries.push({ account: acct.name, state: it.state || '', campaign: it.campaignName || '', adset: it.adsetName || '', target: ename, targetId: eid, action: actionLabel, ok: false, result: 'FAILED', error: e.message });
        ctx.markDone(it);
      }
    });
    const okCnt = results.filter(r => r.account === acct.name && r.ok).length;
    appendTeamActivity({ user: userName, module: taskName, account: acct.name, summary: `${summaryVerb} ${okCnt}/${list.length}` });
  });

  recordAutomationRun({
    module: 'tools',
    moduleLabel,
    source: `manual:${userName}`,
    elapsedSec: Math.round((Date.now() - startedAt) / 1000),
    entries: logEntries
  });

  return { ok: true, results };
}

function logCleanupDryRun({ items = [], idField = 'adsetId', nameField = 'adsetName', actionLabel = 'DRY RUN', moduleLabel = 'Cleanup', userName = 'Team' }) {
  const entries = (items || []).map(it => ({
    account: it.account || '',
    state: it.state || '',
    campaign: it.campaignName || '',
    adset: it.adsetName || '',
    target: it[nameField] || it[idField] || '',
    targetId: it[idField] || '',
    action: actionLabel,
    ok: true,
    detail: it.reason || '',
    result: '(dry run)'
  }));
  recordAutomationRun({
    module: 'tools',
    moduleLabel,
    source: `manual:${userName}`,
    dryRun: true,
    emptyNote: '0 items flagged for pause',
    entries
  });
  return { ok: true, loggedCount: entries.length };
}

/**
 * Pause selected weaker duplicate ad sets inside Cleanup.
 */
async function pauseSimilarAdSets({ items = [], userName = 'Team', jobId = '' } = {}) {
  return pauseCleanupEntities({
    items,
    idField: 'adsetId',
    nameField: 'adsetName',
    actionLabel: 'PAUSE DUP ADSET',
    moduleLabel: 'Cleanup: Similar Ad Sets',
    taskName: 'Similar AdSets Cleanup',
    summaryVerb: 'Paused weaker duplicate ad set(s)',
    userName,
    jobId,
    pauseFn: async (acct, it, shouldStop) => {
      const res = await metaRequest(`/${it.adsetId}`, 'POST', { status: 'PAUSED' }, acct.token, 2, { accountName: acct.name, shouldStop, entityType: 'adset', entityId: it.adsetId });
      if (res && res.error) throw new Error(parseMetaError(res));
    }
  });
}

/**
 * Pure trimming selector for a single over-cap ad set (shared & unit-tested).
 * Only trims ads whose ageDays >= minAgeDays so newer ads (< minAgeDays) get a grace period.
 * Worst order:
 *   1. Not spending in noSpendDays (noSpendSpend <= noSpendMaxRs) — lowest spend first
 *   2. 0 sales in perfDays — highest wasted spend first
 *   3. Lowest Top-Ads performance score (fewest sales / highest CPT) in perfDays
 */
function pickAdsToTrim(adsInSet, { maxAds = 6, minAgeDays = 2, noSpendDays = 2, noSpendMaxRs = 5, perfDays = 7, refCpt = 250 } = {}) {
  const list = Array.isArray(adsInSet) ? adsInSet : [];
  const cap = Math.max(1, parseInt(maxAds, 10) || 6);
  const minAge = Math.max(0, Number(minAgeDays) || 0);
  const spendCap = Math.max(0, Number(noSpendMaxRs) || 0);
  const cptCap = Math.max(50, Number(refCpt) || 250);

  if (list.length <= cap) {
    return list.map(a => ({
      ...a,
      role: 'KEEP',
      selected: false,
      suggestedPause: false,
      reason: `Within cap (${list.length}/${cap})`
    }));
  }

  const excess = list.length - cap;
  const isProtected = a => Number(a.ageDays || 0) < minAge;
  const isNoSpend = a => Number(a.noSpendSpend || 0) <= spendCap;

  const eligible = list.filter(a => !isProtected(a));
  const eligibleSortedWorstFirst = eligible.slice().sort((a, b) => {
    const aNs = isNoSpend(a) ? 1 : 0;
    const bNs = isNoSpend(b) ? 1 : 0;
    if (aNs !== bNs) return bNs - aNs; // non-spending first to pause
    if (aNs && bNs) {
      return (Number(a.noSpendSpend || 0) - Number(b.noSpendSpend || 0))
        || (Number(a.perfSales || 0) - Number(b.perfSales || 0))
        || (Number(a.perfSpend || 0) - Number(b.perfSpend || 0));
    }
    const aZeroSale = Number(a.perfSales || 0) <= 0 ? 1 : 0;
    const bZeroSale = Number(b.perfSales || 0) <= 0 ? 1 : 0;
    if (aZeroSale !== bZeroSale) return bZeroSale - aZeroSale; // 0-sale ads next to pause
    if (aZeroSale && bZeroSale) {
      return (Number(b.perfSpend || 0) - Number(a.perfSpend || 0))
        || (Number(a.clicks || 0) - Number(b.clicks || 0)); // highest wasted spend first
    }
    // Converting ads: reverse comparePerf so weakest performer comes first
    return comparePerf(b.perfSales || 0, b.perfCpt || 0, a.perfSales || 0, a.perfCpt || 0, cptCap);
  });

  const pauseIds = new Set(eligibleSortedWorstFirst.slice(0, excess).map(a => String(a.adId)));

  // Order display rows neatly: PAUSE first, then KEEP (best first), then PROTECTED
  const out = list.map(a => {
    const aid = String(a.adId);
    if (isProtected(a)) {
      return {
        ...a,
        role: 'PROTECTED',
        selected: false,
        suggestedPause: false,
        reason: `Protected — only ${Math.floor(Number(a.ageDays || 0))}d old (< ${minAge}d grace)`
      };
    }
    if (pauseIds.has(aid)) {
      let why;
      if (isNoSpend(a)) why = `Not spending (₹${Math.round(a.noSpendSpend || 0)} in ${noSpendDays}d ≤ ₹${spendCap}) — PAUSE`;
      else if (Number(a.perfSales || 0) <= 0) why = `0 sales in ${perfDays}d (₹${Math.round(a.perfSpend || 0)} spent) — PAUSE`;
      else why = `Weak ${perfDays}d perf (${a.perfSales}s · ₹${a.perfCpt} CPT) — PAUSE`;
      return {
        ...a,
        role: 'PAUSE',
        selected: true,
        suggestedPause: true,
        reason: why
      };
    }
    const keepWhy = Number(a.perfSales || 0) > 0
      ? `Top keeper (${a.perfSales}s · ₹${a.perfCpt} CPT in ${perfDays}d)`
      : `Kept within cap (₹${Math.round(a.perfSpend || 0)} in ${perfDays}d)`;
    return {
      ...a,
      role: 'KEEP',
      selected: false,
      suggestedPause: false,
      reason: keepWhy
    };
  });

  const roleRank = r => (r === 'PAUSE' ? 0 : (r === 'KEEP' ? 1 : 2));
  out.sort((a, b) => (roleRank(a.role) - roleRank(b.role))
    || (a.role === 'KEEP' ? comparePerf(a.perfSales || 0, a.perfCpt || 0, b.perfSales || 0, b.perfCpt || 0, cptCap) : 0));
  return out;
}

/**
 * Rule 2 (Cleanup — Ads Trimmer): Scan active ad sets exceeding Max Active Ads,
 * fetch daily ad insights across max(perfDays, noSpendDays), protect ads younger
 * than minAgeDays, and trim worst ads (non-spending first, then poor 7d performers)
 * down to maxAds.
 */
async function scanAdsTrimmer({
  accounts = ['ALL'],
  maxAds = 6,
  perfDays = 7,
  minAgeDays = 2,
  noSpendDays = 2,
  noSpendMaxRs = 5,
  refCpt = 250
} = {}) {
  const cap = Math.max(1, Math.min(50, parseInt(maxAds, 10) || 6));
  const pDays = Math.max(2, Math.min(30, parseInt(perfDays, 10) || 7));
  const mAge = Math.max(0, Math.min(14, Number(minAgeDays) || 2));
  const nsDays = Math.max(1, Math.min(14, parseInt(noSpendDays, 10) || 2));
  const rawSpendCap = parseFloat(noSpendMaxRs);
  const nsSpendCap = (Number.isFinite(rawSpendCap) && rawSpendCap >= 0) ? rawSpendCap : 5;
  const cptCap = Math.max(50, parseFloat(refCpt) || 250);

  const lookbackDays = Math.max(pDays, nsDays);
  const sinceStr = getIstDateOffsetStr(lookbackDays - 1);
  const untilStr = getIstDateOffsetStr(0);
  const perfSince = getIstDateOffsetStr(pDays - 1);
  const noSpendSince = getIstDateOffsetStr(nsDays - 1);

  const targetAccts = resolveAccounts(accounts);
  const rows = [];
  const errors = [];
  const rateLimitedAccounts = [];
  let totalAdsetsScanned = 0;
  let overCapAdsets = 0;

  await mapAccountsBounded(targetAccts, async acct => {
    const preSnap = getAccountApiSnapshot(acct.name);
    if (preSnap.inCooldown || preSnap.status === 'cooldown') {
      rateLimitedAccounts.push({
        account: acct.name,
        cooldownSecLeft: preSnap.cooldownSecLeft || 300,
        reason: preSnap.lastReason || `API usage ${preSnap.effectivePct}%`
      });
      return;
    }

    try {
      const adFields = 'id,name,created_time,effective_status,adset_id,adset{id,name,effective_status,campaign{id,name,effective_status}}';
      const adFilter = encodeURIComponent(JSON.stringify([{ field: 'effective_status', operator: 'IN', value: ['ACTIVE'] }]));
      const adsUrl = `/${acct.id}/ads?fields=${encodeURIComponent(adFields)}&filtering=${adFilter}&limit=200`;

      const insFilter = encodeURIComponent(JSON.stringify([{ field: 'ad.effective_status', operator: 'IN', value: ['ACTIVE'] }]));
      const timeRange = encodeURIComponent(JSON.stringify({ since: sinceStr, until: untilStr }));
      const insUrl = `/${acct.id}/insights?level=ad&time_increment=1&time_range=${timeRange}&filtering=${insFilter}&fields=ad_id,date_start,spend,clicks,impressions,actions&limit=500`;

      const adsBySet = new Map();
      const metricsByAd = new Map();

      const [realConvs] = await Promise.all([
        resolveRealConversionsForAccount(acct),
        fetchAllMeta(adsUrl, acct.token, ad => {
          if (!ad || !ad.id) return;
          const as = ad.adset || {};
          const camp = as.campaign || {};
          if (String(as.effective_status || '').toUpperCase() !== 'ACTIVE') return;
          if (String(camp.effective_status || '').toUpperCase() !== 'ACTIVE') return;
          const asid = String(ad.adset_id || as.id || '');
          if (!asid) return;
          if (!adsBySet.has(asid)) adsBySet.set(asid, []);
          adsBySet.get(asid).push(ad);
        }, { accountName: acct.name, maxPages: 15, failFastOnCooldown: true }),
        fetchAllMeta(insUrl, acct.token, r => {
          if (!r || !r.ad_id) return;
          const id = String(r.ad_id);
          if (!metricsByAd.has(id)) {
            metricsByAd.set(id, { perfSpend: 0, perfSales: 0, clicks: 0, impressions: 0, noSpendSpend: 0 });
          }
          const m = metricsByAd.get(id);
          const ds = String(r.date_start || '');
          const sp = parseFloat(r.spend || 0) || 0;
          if (!ds || ds >= perfSince) {
            m.perfSpend += sp;
            m.clicks += parseInt(r.clicks || 0, 10) || 0;
            m.impressions += parseInt(r.impressions || 0, 10) || 0;
          }
          if (!ds || ds >= noSpendSince) {
            m.noSpendSpend += sp;
          }
          // Accumulate actions outside separately if needed — handled below with realConvs
          if (!m._rawActions) m._rawActions = [];
          if (!ds || ds >= perfSince) m._rawActions.push(r.actions);
        }, { accountName: acct.name, maxPages: 20, failFastOnCooldown: true })
      ]);

      for (const m of metricsByAd.values()) {
        if (m._rawActions) {
          for (const acts of m._rawActions) m.perfSales += sumRealActions(acts, realConvs);
          delete m._rawActions;
        }
      }

      for (const [asid, adList] of adsBySet.entries()) {
        totalAdsetsScanned++;
        if (adList.length <= cap) continue;
        overCapAdsets++;
        const sample = adList[0];
        const as = sample.adset || {};
        const camp = as.campaign || {};
        const campName = camp.name || '';
        const asName = as.name || asid;
        const state = resolveState(campName) || 'Unmapped';

        const enriched = adList.map(ad => {
          const aid = String(ad.id);
          const m = metricsByAd.get(aid) || { perfSpend: 0, perfSales: 0, clicks: 0, impressions: 0, noSpendSpend: 0 };
          const createdMs = ad.created_time ? new Date(ad.created_time).getTime() : 0;
          const ageDaysExact = createdMs ? Math.max(0, (Date.now() - createdMs) / 86400000) : pDays;
          const perfSales = Math.round(m.perfSales * 100) / 100;
          const perfSpend = Math.round(m.perfSpend * 100) / 100;
          const perfCpt = perfSales > 0 ? Math.round(perfSpend / perfSales) : 0;
          return {
            uid: `trim_${acct.name}_${aid}`,
            account: acct.name,
            state,
            campaignId: String(camp.id || ''),
            campaignName: campName,
            adsetId: asid,
            adsetName: asName,
            activeInSet: adList.length,
            maxAds: cap,
            adId: aid,
            adName: ad.name || aid,
            createdTime: ad.created_time || '',
            ageDays: Math.round(ageDaysExact * 10) / 10,
            noSpendSpend: Math.round(m.noSpendSpend * 100) / 100,
            perfSpend,
            perfSales,
            perfCpt,
            clicks: m.clicks,
            impressions: m.impressions
          };
        });

        const picked = pickAdsToTrim(enriched, {
          maxAds: cap,
          minAgeDays: mAge,
          noSpendDays: nsDays,
          noSpendMaxRs: nsSpendCap,
          perfDays: pDays,
          refCpt: cptCap
        });
        rows.push(...picked);
      }
    } catch (e) {
      if (e.isApiLimit || /API_LIMIT_REACHED/i.test(e.message || '')) {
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
  }, 5);

  rows.sort((a, b) => compareAccountNames(a.account, b.account) || a.campaignName.localeCompare(b.campaignName) || a.adsetName.localeCompare(b.adsetName));

  const summary = {
    totalAdsetsScanned,
    overCapAdsets,
    totalAdsInOverCapSets: rows.length,
    pauseCount: rows.filter(r => r.role === 'PAUSE').length,
    keepCount: rows.filter(r => r.role === 'KEEP').length,
    protectedCount: rows.filter(r => r.role === 'PROTECTED').length,
    maxAds: cap,
    perfDays: pDays,
    minAgeDays: mAge,
    noSpendDays: nsDays,
    noSpendMaxRs: nsSpendCap
  };
  return { ok: true, rows, summary, window: { perfSince, noSpendSince, until: untilStr }, errors, rateLimitedAccounts };
}

/**
 * Pause selected trimmed ads inside Cleanup.
 */
async function pauseTrimmedAds({ items = [], userName = 'Team', jobId = '' } = {}) {
  return pauseCleanupEntities({
    items,
    idField: 'adId',
    nameField: 'adName',
    actionLabel: 'TRIM PAUSE AD',
    moduleLabel: 'Cleanup: Ads Trimmer',
    taskName: 'Ads Trimmer Cleanup',
    summaryVerb: 'Trimmed & paused ad(s)',
    userName,
    jobId,
    pauseFn: async (acct, it, shouldStop) => {
      await updateAdStatusWithCreativeFallback(acct, it.adId, 'PAUSED', it.adName, shouldStop);
    }
  });
}

/**
 * Pick ad sets to PAUSE vs KEEP inside a campaign.
 * pauseMode:
 *   - 'excess_worst'        : Keep top `maxAdsets` performers, pause worst excess down to cap.
 *   - 'non_performing_only' : Only pause non-performing ad sets (0 sales / no-spend / CPT > refCpt); never pause good converters.
 *   - 'all_new'             : Pause ALL new ad sets (age <= newMaxAgeDays, e.g. Today / <=1d).
 *   - 'new_non_performing'  : Pause ONLY new ad sets that are non-performing (age <= newMaxAgeDays & 0 sales / no-spend / CPT > refCpt).
 */
function pickAdSetsToTrim(adsetsInCamp, {
  maxAdsets = 6,
  minAgeDays = 0,
  noSpendDays = 1,
  noSpendMaxRs = 5,
  perfDays = 1,
  refCpt = 250,
  pauseMode = 'excess_worst',
  newMaxAgeDays = 1,
  includeUnderCap = false
} = {}) {
  const list = Array.isArray(adsetsInCamp) ? adsetsInCamp : [];
  const cap = Math.max(1, parseInt(maxAdsets, 10) || 6);
  const minAge = Math.max(0, Number(minAgeDays) || 0);
  const spendCap = Math.max(0, Number(noSpendMaxRs) || 0);
  const cptCap = Math.max(50, Number(refCpt) || 250);
  const newCapDays = Math.max(0.25, Number(newMaxAgeDays) || 1);
  const mode = String(pauseMode || 'excess_worst');

  const isNoSpend = a => Number(a.noSpendSpend || 0) <= spendCap;
  const isNonPerf = a => isNoSpend(a) || Number(a.perfSales || 0) <= 0 || (Number(a.perfCpt || 0) > cptCap);
  const isNewSet = a => !!a.isNew || Number(a.ageDays || 0) <= newCapDays;

  if (list.length <= cap && !includeUnderCap && mode === 'excess_worst') {
    return list.map(a => ({
      ...a,
      isNew: isNewSet(a),
      isNonPerforming: isNonPerf(a),
      role: 'KEEP',
      selected: false,
      suggestedPause: false,
      reason: `Within cap (${list.length}/${cap})`
    }));
  }

  const excess = Math.max(0, list.length - cap);
  const isProtected = a => mode === 'excess_worst' && minAge > 0 && Number(a.ageDays || 0) < minAge;

  const sortWorstFirst = arr => arr.slice().sort((a, b) => {
    const aNs = isNoSpend(a) ? 1 : 0;
    const bNs = isNoSpend(b) ? 1 : 0;
    if (aNs !== bNs) return bNs - aNs;
    if (aNs && bNs) {
      return (Number(a.noSpendSpend || 0) - Number(b.noSpendSpend || 0))
        || (Number(a.clicks || 0) - Number(b.clicks || 0))
        || (Number(a.perfSales || 0) - Number(b.perfSales || 0));
    }
    const aZeroSale = Number(a.perfSales || 0) <= 0 ? 1 : 0;
    const bZeroSale = Number(b.perfSales || 0) <= 0 ? 1 : 0;
    if (aZeroSale !== bZeroSale) return bZeroSale - aZeroSale;
    if (aZeroSale && bZeroSale) {
      return (Number(b.perfSpend || 0) - Number(a.perfSpend || 0))
        || (Number(a.clicks || 0) - Number(b.clicks || 0));
    }
    return comparePerf(b.perfSales || 0, b.perfCpt || 0, a.perfSales || 0, a.perfCpt || 0, cptCap);
  });

  const eligible = list.filter(a => !isProtected(a));
  let candidates = [];
  if (mode === 'all_new') {
    candidates = sortWorstFirst(eligible.filter(a => isNewSet(a)));
  } else if (mode === 'new_non_performing') {
    candidates = sortWorstFirst(eligible.filter(a => isNewSet(a) && isNonPerf(a)));
  } else if (mode === 'non_performing_only') {
    candidates = sortWorstFirst(eligible.filter(a => isNonPerf(a)));
  } else {
    candidates = sortWorstFirst(eligible);
  }

  const limitToExcess = (mode === 'excess_worst') || !includeUnderCap;
  const toPause = limitToExcess ? candidates.slice(0, excess || candidates.length) : candidates;
  const pauseIds = new Set(
    (mode === 'excess_worst' ? candidates.slice(0, excess) : (includeUnderCap ? candidates : candidates.slice(0, excess)))
      .map(a => String(a.adsetId))
  );
  const pLabel = perfDays === 1 ? 'today' : `${perfDays}d`;

  const out = list.map(a => {
    const asid = String(a.adsetId);
    const aNew = isNewSet(a);
    const aNonPerf = isNonPerf(a);
    if (isProtected(a)) {
      return {
        ...a,
        isNew: aNew,
        isNonPerforming: aNonPerf,
        role: 'PROTECTED',
        selected: false,
        suggestedPause: false,
        reason: `Protected — only ${Math.floor(Number(a.ageDays || 0))}d old (< ${minAge}d grace)`
      };
    }
    if (pauseIds.has(asid)) {
      let why;
      if (mode === 'all_new') {
        why = `New ad set (${a.ageDays}d old${Number(a.perfSales || 0) > 0 ? `, ${a.perfSales}s · ₹${a.perfCpt}` : `, 0s · ₹${Math.round(a.perfSpend || 0)}`}) — PAUSE ALL NEW`;
      } else if (isNoSpend(a)) {
        why = `${aNew ? '[NEW] ' : ''}Not spending (₹${Math.round(a.noSpendSpend || 0)} in ${noSpendDays}d ≤ ₹${spendCap}) — PAUSE`;
      } else if (Number(a.perfSales || 0) <= 0) {
        why = `${aNew ? '[NEW] ' : ''}0 sales ${pLabel} (₹${Math.round(a.perfSpend || 0)} spent) — PAUSE`;
      } else {
        why = `${aNew ? '[NEW] ' : ''}Weak ${pLabel} perf (${a.perfSales}s · ₹${a.perfCpt} CPT) — PAUSE`;
      }
      return {
        ...a,
        isNew: aNew,
        isNonPerforming: aNonPerf,
        role: 'PAUSE',
        selected: true,
        suggestedPause: true,
        reason: why
      };
    }
    const keepWhy = Number(a.perfSales || 0) > 0
      ? `Top keeper (${a.perfSales}s · ₹${a.perfCpt} CPT ${pLabel})`
      : `Kept (₹${Math.round(a.perfSpend || 0)} ${pLabel})`;
    return {
      ...a,
      isNew: aNew,
      isNonPerforming: aNonPerf,
      role: 'KEEP',
      selected: false,
      suggestedPause: false,
      reason: keepWhy
    };
  });

  const roleRank = r => (r === 'PAUSE' ? 0 : (r === 'KEEP' ? 1 : 2));
  out.sort((a, b) => (roleRank(a.role) - roleRank(b.role))
    || (a.role === 'KEEP' ? comparePerf(a.perfSales || 0, a.perfCpt || 0, b.perfSales || 0, b.perfCpt || 0, cptCap) : 0));
  return out;
}

/**
 * Scan active campaigns exceeding `maxAdsets` active ad sets (or all matching campaigns when `includeUnderCap` is true),
 * score ad sets on today (or N-day) performance, and mark PAUSE according to `pauseMode`.
 */
async function scanAdSetsTrimmer({
  accounts = ['ALL'],
  campaigns = ['ALL'],
  maxAdsets = 6,
  perfDays = 1,
  minAgeDays = 0,
  noSpendDays = 1,
  noSpendMaxRs = 5,
  refCpt = 250,
  pauseMode = 'excess_worst',
  newMaxAgeDays = 1,
  includeUnderCap = false
} = {}) {
  const cap = Math.max(1, Math.min(50, parseInt(maxAdsets, 10) || 6));
  const pDays = Math.max(1, Math.min(30, parseInt(perfDays, 10) || 1));
  const mAge = Math.max(0, Math.min(14, Number(minAgeDays) || 0));
  const nsDays = Math.max(1, Math.min(14, parseInt(noSpendDays, 10) || 1));
  const rawSpendCap = parseFloat(noSpendMaxRs);
  const nsSpendCap = (Number.isFinite(rawSpendCap) && rawSpendCap >= 0) ? rawSpendCap : 5;
  const cptCap = Math.max(50, parseFloat(refCpt) || 250);
  const mode = String(pauseMode || 'excess_worst');
  const newCapDays = Math.max(0.25, Number(newMaxAgeDays) || 1);
  const scanUnderCap = !!includeUnderCap && mode !== 'excess_worst';
  const todayIst = getIstDateOffsetStr(0);

  const lookbackDays = Math.max(pDays, nsDays);
  const sinceStr = getIstDateOffsetStr(lookbackDays - 1);
  const untilStr = getIstDateOffsetStr(0);
  const perfSince = getIstDateOffsetStr(pDays - 1);
  const noSpendSince = getIstDateOffsetStr(nsDays - 1);

  const wantCampList = Array.isArray(campaigns)
    ? campaigns.map(String).filter(x => x && x !== 'ALL')
    : String(campaigns || '').split(/[,;\s]+/).filter(x => x && x !== 'ALL');
  const wantCampSet = wantCampList.length ? new Set(wantCampList) : null;

  const targetAccts = resolveAccounts(accounts);
  const rows = [];
  const campaignsList = [];
  const byAccount = {};
  const errors = [];
  const rateLimitedAccounts = [];
  let totalCampaignsScanned = 0;
  let overCapCampaigns = 0;

  await mapAccountsBounded(targetAccts, async acct => {
    const preSnap = getAccountApiSnapshot(acct.name);
    if (preSnap.inCooldown || preSnap.status === 'cooldown') {
      rateLimitedAccounts.push({
        account: acct.name,
        cooldownSecLeft: preSnap.cooldownSecLeft || 300,
        reason: preSnap.lastReason || `API usage ${preSnap.effectivePct}%`
      });
      return;
    }

    byAccount[acct.name] = {
      campaignsScanned: 0,
      overCapCampaigns: 0,
      keepCount: 0,
      pauseCount: 0,
      protectedCount: 0,
      totalSpend: 0,
      totalSales: 0
    };

    try {
      const asFields = 'id,name,created_time,effective_status,daily_budget,bid_amount,campaign_id,campaign{id,name,effective_status}';
      const asFilter = encodeURIComponent(JSON.stringify([{ field: 'effective_status', operator: 'IN', value: ['ACTIVE'] }]));
      const asUrl = `/${acct.id}/adsets?fields=${encodeURIComponent(asFields)}&filtering=${asFilter}&limit=250`;

      const insFilter = encodeURIComponent(JSON.stringify([{ field: 'adset.effective_status', operator: 'IN', value: ['ACTIVE'] }]));
      const timeRange = encodeURIComponent(JSON.stringify({ since: sinceStr, until: untilStr }));
      const insUrl = `/${acct.id}/insights?level=adset&time_increment=1&time_range=${timeRange}&filtering=${insFilter}&fields=adset_id,date_start,spend,clicks,impressions,actions&limit=250`;

      const setsByCamp = new Map();
      const metricsBySet = new Map();

      const [realConvs] = await Promise.all([
        resolveRealConversionsForAccount(acct),
        fetchAllMeta(asUrl, acct.token, as => {
          if (!as || !as.id) return;
          const camp = as.campaign || {};
          if (String(camp.effective_status || '').toUpperCase() !== 'ACTIVE') return;
          const cid = String(as.campaign_id || camp.id || '');
          if (!cid) return;
          if (!setsByCamp.has(cid)) setsByCamp.set(cid, []);
          setsByCamp.get(cid).push(as);
        }, { accountName: acct.name, maxPages: 15, failFastOnCooldown: true }),
        fetchAllMeta(insUrl, acct.token, r => {
          if (!r || !r.adset_id) return;
          const id = String(r.adset_id);
          if (!metricsBySet.has(id)) {
            metricsBySet.set(id, { perfSpend: 0, perfSales: 0, clicks: 0, impressions: 0, noSpendSpend: 0, _rawActions: [] });
          }
          const m = metricsBySet.get(id);
          const ds = String(r.date_start || '');
          const sp = parseFloat(r.spend || 0) || 0;
          if (!ds || ds >= perfSince) {
            m.perfSpend += sp;
            m.clicks += parseInt(r.clicks || 0, 10) || 0;
            m.impressions += parseInt(r.impressions || 0, 10) || 0;
            m._rawActions.push(r.actions);
          }
          if (!ds || ds >= noSpendSince) {
            m.noSpendSpend += sp;
          }
        }, { accountName: acct.name, maxPages: 15, failFastOnCooldown: true })
      ]);

      for (const m of metricsBySet.values()) {
        if (m._rawActions) {
          for (const acts of m._rawActions) m.perfSales += sumRealActions(acts, realConvs);
          delete m._rawActions;
        }
      }

      const acctStat = byAccount[acct.name];
      for (const [cid, setList] of setsByCamp.entries()) {
        const sample = setList[0];
        const camp = sample.campaign || {};
        const campName = camp.name || cid;
        const state = resolveState(campName) || 'Unmapped';
        campaignsList.push({
          account: acct.name,
          campaignId: cid,
          campaignName: campName,
          state,
          activeCount: setList.length,
          overCap: setList.length > cap
        });

        if (wantCampSet && !wantCampSet.has(cid)) continue;

        totalCampaignsScanned++;
        acctStat.campaignsScanned++;
        const isOverCap = setList.length > cap;
        if (!isOverCap && !scanUnderCap) continue;
        if (isOverCap) {
          overCapCampaigns++;
          acctStat.overCapCampaigns++;
        }

        const enriched = setList.map(as => {
          const asid = String(as.id);
          const m = metricsBySet.get(asid) || { perfSpend: 0, perfSales: 0, clicks: 0, impressions: 0, noSpendSpend: 0 };
          const createdMs = as.created_time ? new Date(as.created_time).getTime() : 0;
          const ageDaysExact = createdMs ? Math.max(0, (Date.now() - createdMs) / 86400000) : pDays;
          const createdIst = as.created_time
            ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(as.created_time))
            : '';
          const perfSales = Math.round(m.perfSales * 100) / 100;
          const perfSpend = Math.round(m.perfSpend * 100) / 100;
          const perfCpt = perfSales > 0 ? Math.round(perfSpend / perfSales) : 0;
          acctStat.totalSpend += perfSpend;
          acctStat.totalSales += perfSales;
          return {
            uid: `trimset_${acct.name}_${asid}`,
            account: acct.name,
            state,
            campaignId: cid,
            campaignName: campName,
            activeInCamp: setList.length,
            maxAdsets: cap,
            adsetId: asid,
            adsetName: as.name || asid,
            dailyBudgetRs: as.daily_budget ? Math.round(parseInt(as.daily_budget, 10) / 100) : 0,
            bidRs: as.bid_amount ? Math.round(parseInt(as.bid_amount, 10) / 100) : 0,
            createdTime: as.created_time || '',
            createdIst,
            ageDays: Math.round(ageDaysExact * 10) / 10,
            isNew: (createdIst === todayIst) || ageDaysExact <= newCapDays,
            noSpendSpend: Math.round(m.noSpendSpend * 100) / 100,
            perfSpend,
            perfSales,
            perfCpt,
            clicks: m.clicks,
            impressions: m.impressions
          };
        });

        const picked = pickAdSetsToTrim(enriched, {
          maxAdsets: cap,
          minAgeDays: mAge,
          noSpendDays: nsDays,
          noSpendMaxRs: nsSpendCap,
          perfDays: pDays,
          refCpt: cptCap,
          pauseMode: mode,
          newMaxAgeDays: newCapDays,
          includeUnderCap: scanUnderCap
        });
        for (const p of picked) {
          if (p.role === 'PAUSE') acctStat.pauseCount++;
          else if (p.role === 'PROTECTED') acctStat.protectedCount++;
          else acctStat.keepCount++;
        }
        rows.push(...picked);
      }
      acctStat.totalSpend = Math.round(acctStat.totalSpend * 100) / 100;
      acctStat.totalSales = Math.round(acctStat.totalSales * 100) / 100;
    } catch (e) {
      if (e.isApiLimit || /API_LIMIT_REACHED/i.test(e.message || '')) {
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
  }, 5);

  rows.sort((a, b) => compareAccountNames(a.account, b.account) || a.campaignName.localeCompare(b.campaignName));
  campaignsList.sort((a, b) => compareAccountNames(a.account, b.account) || (b.activeCount - a.activeCount) || a.campaignName.localeCompare(b.campaignName));

  const summary = {
    totalCampaignsScanned,
    overCapCampaigns,
    totalAdsetsInOverCapCamps: rows.length,
    pauseCount: rows.filter(r => r.role === 'PAUSE').length,
    keepCount: rows.filter(r => r.role === 'KEEP').length,
    protectedCount: rows.filter(r => r.role === 'PROTECTED').length,
    newCount: rows.filter(r => r.isNew).length,
    nonPerfCount: rows.filter(r => r.isNonPerforming).length,
    maxAdsets: cap,
    perfDays: pDays,
    minAgeDays: mAge,
    noSpendDays: nsDays,
    noSpendMaxRs: nsSpendCap,
    pauseMode: mode,
    newMaxAgeDays: newCapDays,
    includeUnderCap: scanUnderCap
  };
  return { ok: true, rows, campaignsList, byAccount, summary, window: { perfSince, noSpendSince, until: untilStr }, errors, rateLimitedAccounts };
}

/**
 * Pause selected trimmed ad sets inside Cleanup.
 */
async function pauseTrimmedAdSets({ items = [], userName = 'Team', jobId = '' } = {}) {
  return pauseCleanupEntities({
    items,
    idField: 'adsetId',
    nameField: 'adsetName',
    actionLabel: 'TRIM PAUSE ADSET',
    moduleLabel: 'Cleanup: AdSets Trimmer',
    taskName: 'AdSets Trimmer Cleanup',
    summaryVerb: 'Trimmed & paused ad set(s)',
    userName,
    jobId,
    pauseFn: async (acct, it, shouldStop) => {
      const res = await metaRequest(`/${it.adsetId}`, 'POST', { status: 'PAUSED' }, acct.token, 1, {
        accountName: acct.name,
        shouldStop,
        entityType: 'adset',
        entityId: it.adsetId
      });
      if (!res || res.error || res.success === false) {
        throw new Error(parseMetaError(res) || `Failed to pause ad set ${it.adsetId}`);
      }
    }
  });
}

module.exports = {
  _guard: { compareAdSetsForKeep, pickAdsToTrim, pickAdSetsToTrim },
  scanSimilarAdSets,
  pauseSimilarAdSets,
  scanAdsTrimmer,
  pauseTrimmedAds,
  scanAdSetsTrimmer,
  pauseTrimmedAdSets,
  logCleanupDryRun
};
