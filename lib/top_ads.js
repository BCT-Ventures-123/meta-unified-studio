'use strict';

const fs = require('fs');
const path = require('path');
const { DATA_DIR, atomicWriteJson, loadStore, appendTeamActivity } = require('./store');
const { isLangAllowedForState, isMultiOrUnsureCampaign, isLangAllowedForCampaign, productOfName, campaignProduct, ownProductOfName, langOrHindi, alnum } = require('./presets');
const { creativeOrigin } = require('./drive_index');
const { recordPush } = require('./push_results');
const { getRootsForProduct, listFilesInDriveFolder, parseAdNumbersList } = require('./drive');
const {
  DEFAULT_LINK,
  metaRequest,
  fetchAllMeta,
  parseMetaError,
  resolveRealConversionsForAccount,
  sumRealActions,
  resolveGeo,
  resolveExcludeGeo,
  resolveIGTargeting,
  sanitizeTargetingAdvantageOff,
  adSetHasVideoMedia,
  createAdSet,
  createAdsForAdSet,
  trimAdsetActiveAdsToCap,
  copyEmptyAdset,
  resolveAdSetMediaGroups,
  rollbackEmptyAdSet,
  sanitizeAndRecreateCreative,
  ensureCreativePartnership,
  updateAdStatusWithCreativeFallback,
  resolveAccountPageId,
  uploadImageToMeta,
  uploadVideoToMeta,
  createSingleCreative,
  createVideoCreative,
  createPACCreative,
  createVideoPACCreative,
  getAccountPartnerState,
  resolvePartnershipModes,
  resolveAccountPolicyPasses,
  getAdCopyForLang,
  freeAccountQuotaWithLock,
  freeQuotaForMetaError,
  runBoundedPool,
  computeAdsetName,
  pinAdsetName,
  effectiveDestUrl
} = require('./meta');
const {
  acquireAccountLock,
  waitForAccountLock,
  runAccountQueue,
  isApiLimitError,
  updateAccountLock,
  releaseAccountLock,
  mapAccountsBounded,
  isJobStopped,
  getAccountApiSnapshot
} = require('./gateway');
const { parseAdSetFlexible, adNumberFromName, resolveAccounts, fillAdSetFromDrive } = require('./analyzer_pusher');
const { getCachedAccountAsset, setCachedAccountAsset, invalidateCachedAccountAsset } = require('./media_cache');

// Cross-account media memory counters (shown per account as "media: X reused, Y uploaded")
const XMEDIA_STATS = { reused: 0, uploaded: 0 };
const { resolveState, resolveAllStates, recordAutomationRun } = require('./rules');

const TOP_ADS_CACHE_PATH = path.join(DATA_DIR, 'top-ads-cache.json');
const TOP_ADS_USERS_DIR = path.join(DATA_DIR, 'top-ads-users');
const userTopAdsMap = new Map(); // normalized userKey -> cached scan payload

function normalizeTopAdsUserKey(userKey) {
  return String(userKey || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
}

function getUserTopAdsPath(userKey) {
  const safe = normalizeTopAdsUserKey(userKey);
  return safe ? path.join(TOP_ADS_USERS_DIR, `${safe}.json`) : '';
}

function loadUserTopAdsCache(userKey) {
  const safe = normalizeTopAdsUserKey(userKey);
  if (!safe) return null;
  if (userTopAdsMap.has(safe)) return userTopAdsMap.get(safe);
  const p = getUserTopAdsPath(safe);
  if (!p || !fs.existsSync(p)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (parsed && Array.isArray(parsed.ads)) {
      if (userTopAdsMap.size >= 2) userTopAdsMap.delete(userTopAdsMap.keys().next().value);
      userTopAdsMap.set(safe, parsed);
      return parsed;
    }
  } catch {}
  return null;
}

function saveUserTopAdsCache(userKey, data) {
  const safe = normalizeTopAdsUserKey(userKey);
  if (!safe || !data) return;
  if (!userTopAdsMap.has(safe) && userTopAdsMap.size >= 2) {
    userTopAdsMap.delete(userTopAdsMap.keys().next().value);
  }
  userTopAdsMap.set(safe, data);
  try {
    if (!fs.existsSync(TOP_ADS_USERS_DIR)) fs.mkdirSync(TOP_ADS_USERS_DIR, { recursive: true });
    atomicWriteJson(getUserTopAdsPath(safe), data);
  } catch {}
}

// Persisted 7-day Top Ads cache (not auto-refreshed on tab switches unless user explicitly clicks Scan / Refresh)
let lastTopAdsScan = {
  scannedAt: 0,
  window: null,
  maxCpt: 250,
  ads: [],
  backupAds: [],
  groups: [],
  byAdset: [],
  states: [],
  adsetCreativeIndex: {},
  lastAutoScanDate: '',
  autoScanConfig: { enabled: true, hour: 6, minute: 30, maxCpt: 250, days: 7 }
};

function loadTopAdsCache() {
  try {
    if (fs.existsSync(TOP_ADS_CACHE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(TOP_ADS_CACHE_PATH, 'utf8'));
      if (parsed && Array.isArray(parsed.ads)) {
        lastTopAdsScan = {
          ...lastTopAdsScan,
          ...parsed,
          autoScanConfig: { ...lastTopAdsScan.autoScanConfig, ...(parsed.autoScanConfig || {}) }
        };
      }
    }
  } catch {}
}

function saveTopAdsCache() {
  try {
    atomicWriteJson(TOP_ADS_CACHE_PATH, lastTopAdsScan);
  } catch {}
}

loadTopAdsCache();

function getLastTopAdsScan(userKey = '') {
  const safe = normalizeTopAdsUserKey(userKey);
  if (safe) {
    const personal = loadUserTopAdsCache(safe);
    if (personal) {
      return {
        ...personal,
        owner: safe,
        isPersonalCache: true,
        autoScanConfig: { ...(lastTopAdsScan.autoScanConfig || { enabled: true, hour: 6, minute: 30, maxCpt: 250, days: 7 }) }
      };
    }
  }
  return {
    ...lastTopAdsScan,
    owner: safe || '',
    isPersonalCache: false
  };
}

function getIstDateStr(daysAgo = 0) {
  const d = new Date(Date.now() - daysAgo * 86400000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(d);
}

function extractCreativeFingerprint(ad) {
  const cr = (ad && ad.creative) || {};
  const story = cr.object_story_spec || {};
  const vData = story.video_data || {};
  const lData = story.link_data || {};
  const creativeId = cr.id ? String(cr.id) : '';
  const videoId = cr.video_id ? String(cr.video_id) : (vData.video_id ? String(vData.video_id) : '');
  const imageHash = cr.image_hash ? String(cr.image_hash) : (lData.image_hash ? String(lData.image_hash) : '');
  const thumbUrl = cr.thumbnail_url || vData.image_url || lData.picture || '';
  const num = adNumberFromName(ad && ad.name);
  const normName = String((ad && ad.name) || '')
    .replace(/\s*[-–|]\s*(?:partnership|own\s*page)\s*$/i, '')
    .replace(/\s*(?:\((?:toprelaunch|copy(?:\s*\d+)?)\)|-\s*copy(?:\s*\d+)?)\s*$/ig, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  return { creativeId, videoId, imageHash, thumbUrl, num, normName };
}

function makeEmptySigBucket() {
  return {
    creativeIds: new Set(),
    videoIds: new Set(),
    imageHashes: new Set(),
    nums: new Set(),
    names: new Set(),
    activeAdsCount: 0
  };
}

function addToSigBucket(bucket, fp) {
  if (!bucket || !fp) return;
  if (fp.creativeId) bucket.creativeIds.add(fp.creativeId);
  if (fp.videoId) bucket.videoIds.add(fp.videoId);
  if (fp.imageHash) bucket.imageHashes.add(fp.imageHash);
  if (fp.num > 0) bucket.nums.add(fp.num);
  if (fp.normName) bucket.names.add(fp.normName);
}

function isAdAlreadyInSigBucket(adObj, bucket) {
  if (!bucket || !adObj) return false;
  if (adObj.creativeId && bucket.creativeIds.has(String(adObj.creativeId))) return true;
  if (adObj.videoId && bucket.videoIds.has(String(adObj.videoId))) return true;
  if (adObj.imageHash && bucket.imageHashes.has(String(adObj.imageHash))) return true;
  if (adObj.normName && bucket.names.has(String(adObj.normName).toLowerCase())) return true;
  if (adObj.num > 0 && bucket.nums.has(Number(adObj.num)) && bucket.sameRootLang) return true;
  return false;
}

async function fetchAdsetExistingSignatures(acct, adsetId, { targetProduct = '', targetOffer = '', targetLang = '' } = {}, shouldStop = () => false) {
  const bucket = makeEmptySigBucket();
  const asFields = 'id,name,effective_status,creative{id,name,video_id,image_hash,object_story_spec}';
  const [asInfo, offersByProduct] = await Promise.all([
    metaRequest(`/${adsetId}?fields=id,name,campaign{name}`, 'GET', null, acct.token, 1, { accountName: acct.name, shouldStop }).catch(() => null),
    getOffersByProductCached()
  ]);
  const liveAds = [];
  await fetchAllMeta(
    `/${adsetId}/ads?fields=${encodeURIComponent(asFields)}&limit=200`,
    acct.token,
    ad => liveAds.push(ad),
    { accountName: acct.name, shouldStop }
  );
  const asName = (asInfo && asInfo.name) || '';
  const campName = (asInfo && asInfo.campaign && asInfo.campaign.name) || '';
  const parsedTgt = parseAdSetFlexible(asName, campName, offersByProduct);
  bucket.sameRootLang = !!(
    parsedTgt.valid &&
    targetProduct &&
    targetOffer &&
    targetLang &&
    parsedTgt.product.toUpperCase() === String(targetProduct).toUpperCase() &&
    sameRoot(parsedTgt.offer, targetOffer) &&
    sameLang(parsedTgt.lang, targetLang)
  );

  for (const ad of liveAds) {
    const eff = String(ad.effective_status || '').toUpperCase();
    if (eff === 'DELETED' || eff === 'ARCHIVED') continue;
    if (eff === 'ACTIVE') bucket.activeAdsCount++;
    addToSigBucket(bucket, extractCreativeFingerprint(ad));
  }
  return bucket;
}

function buildTopAdsAggregations(adsList = [], adsetIndex = {}, refCpt = 250) {
  const cptCap = Math.max(1, parseFloat(refCpt) || 250);
  const groupMap = new Map();
  const byAsMap = new Map();
  const stateSet = new Set();

  for (const r of (Array.isArray(adsList) ? adsList : [])) {
    if (!r) continue;
    if (r.state) stateSet.add(r.state);
    const gk = `${r.product}::${r.offer}::${r.lang}`;
    if (!groupMap.has(gk)) {
      groupMap.set(gk, {
        key: gk,
        product: r.product,
        offer: r.offer,
        lang: r.lang,
        count: 0,
        bestCpt: r.cpt,
        totalSpend: 0,
        totalSales: 0,
        states: new Set(),
        accounts: new Set(),
        ads: []
      });
    }
    const g = groupMap.get(gk);
    g.count++;
    if (r.cpt < g.bestCpt) g.bestCpt = r.cpt;
    g.totalSpend += Number(r.spend || 0);
    g.totalSales += Number(r.sales || 0);
    g.states.add(r.state);
    g.accounts.add(r.account);
    g.ads.push(r);

    if (r.adsetId) {
      const asid = String(r.adsetId);
      if (!byAsMap.has(asid)) {
        const meta = (adsetIndex && adsetIndex[asid]) || null;
        byAsMap.set(asid, {
          account: r.account,
          adsetId: asid,
          adsetName: (meta && meta.adsetName) || r.adsetName || asid,
          createdTime: (meta && meta.createdTime) || r.createdTime || '',
          campaignId: (meta && meta.campaignId) || r.campaignId || '',
          campaignName: (meta && meta.campaignName) || r.campaignName || '',
          state: (meta && meta.state) || r.state || 'Unmapped',
          product: (meta && meta.product) || r.product,
          offer: (meta && meta.offer) || r.offer,
          lang: (meta && meta.lang) || r.lang,
          topAds: []
        });
      }
      byAsMap.get(asid).topAds.push(r);
    }
  }

  const groups = Array.from(groupMap.values())
    .map(g => ({
      ...g,
      totalSales: Math.round(g.totalSales * 100) / 100,
      avgCpt: g.totalSales > 0 ? Math.round(g.totalSpend / g.totalSales) : g.bestCpt,
      states: Array.from(g.states).sort(),
      accounts: Array.from(g.accounts).sort()
    }))
    .sort((a, b) => comparePerf(a.totalSales, a.avgCpt || a.bestCpt, b.totalSales, b.avgCpt || b.bestCpt, cptCap));

  const byAdset = Array.from(byAsMap.values())
    .map(x => {
      const sorted = x.topAds.slice().sort((a, b) => comparePerf(a.sales, a.cpt, b.sales, b.cpt, cptCap));
      const totalSpend = sorted.reduce((s, r) => s + Number(r.spend || 0), 0);
      const totalSales = Math.round(sorted.reduce((s, r) => s + Number(r.sales || 0), 0) * 100) / 100;
      return {
        account: x.account,
        adsetId: x.adsetId,
        adsetName: x.adsetName,
        createdTime: x.createdTime || (sorted[0] && sorted[0].createdTime) || '',
        campaignId: x.campaignId,
        campaignName: x.campaignName,
        state: x.state,
        product: x.product,
        offer: x.offer,
        lang: x.lang,
        topCount: sorted.length,
        bestCpt: sorted[0].cpt,
        totalSales,
        avgCpt: totalSales > 0 ? Math.round(totalSpend / totalSales) : sorted[0].cpt,
        ads: sorted
      };
    })
    .sort((a, b) => comparePerf(a.totalSales, a.avgCpt || a.bestCpt, b.totalSales, b.avgCpt || b.bestCpt, cptCap) || (b.topCount - a.topCount));

  return { groups, byAdset, states: Array.from(stateSet).sort() };
}

async function scanTopAds({
  accounts = ['ALL'],
  dateFrom = '',
  dateTo = '',
  maxCpt = 250,
  productFilter = 'ALL',
  offerFilter = 'ALL',
  langFilter = 'ALL',
  persist = true,
  userKey = ''
} = {}) {
  const targetAccts = resolveAccounts(accounts);
  const cptCap = Math.max(1, parseFloat(maxCpt) || 250);
  const untilStr = dateTo || getIstDateStr(0);
  const sinceStr = dateFrom || getIstDateStr(6);

  // Explicit refresh always fetches fresh Drive roots & invalidates cached ad set / campaign language maps
  CAMP_SCANNED_LANGS_CACHE.clear();
  ADSET_IDENTITY_CACHE.clear();
  const offersPromise = Promise.all([
    getRootsForProduct('AT', true).catch(() => []),
    getRootsForProduct('MT', true).catch(() => [])
  ]).then(([atOffers, mtOffers]) => ({ AT: atOffers, MT: mtOffers }));

  const adsOut = [];
  const backupAdsOut = [];
  const backupCap = Math.max(cptCap, 500);
  const errors = [];
  const rateLimitedAccounts = [];
  const succeededAccts = new Set();
  const adsetMetaMap = {}; // adsetId -> { account, adsetId, adsetName, campaignId, campaignName, state, product, offer, lang, sigBucket }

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
      const adFields = 'id,name,status,effective_status,created_time,adset_id,adset{id,name,effective_status,created_time},campaign_id,campaign{id,name,effective_status,created_time},creative{id,name,video_id,image_hash,thumbnail_url}';
      const activeAdUrl = `/${acct.id}/ads?fields=${encodeURIComponent(adFields)}&filtering=${encodeURIComponent(JSON.stringify([{ field: 'effective_status', operator: 'IN', value: ['ACTIVE'] }]))}&limit=200`;
      const activeAsUrl = `/${acct.id}/adsets?fields=id,name,effective_status,created_time,campaign_id,campaign{id,name,effective_status}&filtering=${encodeURIComponent(JSON.stringify([{ field: 'effective_status', operator: 'IN', value: ['ACTIVE'] }]))}&limit=250`;
      const timeRange = encodeURIComponent(JSON.stringify({ since: sinceStr, until: untilStr }));
      const campFilter = encodeURIComponent(JSON.stringify([{ field: 'campaign.effective_status', operator: 'IN', value: ['ACTIVE'] }]));
      const insUrl = `/${acct.id}/insights?level=ad&time_range=${timeRange}&filtering=${campFilter}&fields=ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,spend,ctr,actions&limit=250`;

      const adsById = new Map();
      const insByAdId = new Map();
      const activeAdsetsList = [];

      const [realConvs] = await Promise.all([
        resolveRealConversionsForAccount(acct),
        fetchAllMeta(activeAdUrl, acct.token, ad => {
          if (ad && ad.id) adsById.set(String(ad.id), ad);
        }, { accountName: acct.name, maxPages: 30, failFastOnCooldown: true }),
        fetchAllMeta(activeAsUrl, acct.token, as => {
          if (as && as.id) activeAdsetsList.push(as);
        }, { accountName: acct.name, maxPages: 25, failFastOnCooldown: true }),
        fetchAllMeta(insUrl, acct.token, r => {
          if (r && r.ad_id) insByAdId.set(String(r.ad_id), r);
        }, { accountName: acct.name, maxPages: 30, failFastOnCooldown: true })
      ]);

      // Hydrate creative details only for paused/historical winning ads whose CPT <= cptCap
      const missingWinnerIds = [];
      for (const [adId, ins] of insByAdId.entries()) {
        if (adsById.has(adId)) continue;
        const spend = parseFloat(ins.spend || 0) || 0;
        const sales = sumRealActions(ins.actions, realConvs);
        if (sales <= 0) continue;
        const cpt = Math.round(spend / sales);
        if (cpt > 0 && cpt <= cptCap) missingWinnerIds.push(adId);
      }

      if (missingWinnerIds.length) {
        const chunks = [];
        for (let i = 0; i < missingWinnerIds.length; i += 50) chunks.push(missingWinnerIds.slice(i, i + 50));
        await runBoundedPool(chunks, 3, async ids => {
          const res = await metaRequest(`/?ids=${ids.join(',')}&fields=${encodeURIComponent(adFields)}`, 'GET', null, acct.token, 1, { accountName: acct.name }).catch(() => null);
          if (res && typeof res === 'object') {
            for (const id of ids) {
              if (res[id] && res[id].id) adsById.set(String(id), res[id]);
            }
          }
        });
      }

      const offersByProduct = await offersPromise;

      // Register all active existing ad sets first so cross-state / root+lang matching includes every active ad set
      for (const as of activeAdsetsList) {
        const asid = String(as.id);
        const asName = as.name || asid;
        const campId = String(as.campaign_id || (as.campaign && as.campaign.id) || '');
        const campName = (as.campaign && as.campaign.name) || '';
        const campActive = !as.campaign || String(as.campaign.effective_status || 'ACTIVE').toUpperCase() === 'ACTIVE';
        const parsed = parseAdSetFlexible(asName, campName, offersByProduct);
        if (!adsetMetaMap[asid]) {
          adsetMetaMap[asid] = {
            account: acct.name,
            adsetId: asid,
            adsetName: asName,
            createdTime: as.created_time || '',
            campaignId: campId,
            campaignName: campName,
            state: resolveState(campName) || 'Unmapped',
            product: parsed.valid ? parsed.product : 'AT',
            offer: parsed.valid ? parsed.offer : '',
            lang: parsed.valid ? parsed.lang : '',
            isActive: campActive,
            activeAdsCount: 0,
            sigBucket: makeEmptySigBucket(),
            topAds: []
          };
        }
      }

      // Build existing creative signature index per adset first so duplicate guard knows ALL ads inside each adset
      for (const ad of adsById.values()) {
        const asid = String(ad.adset_id || (ad.adset && ad.adset.id) || '');
        if (!asid) continue;
        const asName = (ad.adset && ad.adset.name) || '';
        const campId = String(ad.campaign_id || (ad.campaign && ad.campaign.id) || '');
        const campName = (ad.campaign && ad.campaign.name) || '';
        const parsed = parseAdSetFlexible(asName, campName, offersByProduct);
        if (!adsetMetaMap[asid]) {
          adsetMetaMap[asid] = {
            account: acct.name,
            adsetId: asid,
            adsetName: asName || asid,
            createdTime: (ad.adset && ad.adset.created_time) || ad.created_time || '',
            campaignId: campId,
            campaignName: campName,
            state: resolveState(campName) || 'Unmapped',
            product: parsed.valid ? parsed.product : 'AT',
            offer: parsed.valid ? parsed.offer : '',
            lang: parsed.valid ? parsed.lang : '',
            isActive: String((ad.adset && ad.adset.effective_status) || '').toUpperCase() === 'ACTIVE',
            activeAdsCount: 0,
            sigBucket: makeEmptySigBucket(),
            topAds: []
          };
        }
        if (String(ad.effective_status || '').toUpperCase() === 'ACTIVE') {
          adsetMetaMap[asid].activeAdsCount = (adsetMetaMap[asid].activeAdsCount || 0) + 1;
        }
        addToSigBucket(adsetMetaMap[asid].sigBucket, extractCreativeFingerprint(ad));
      }

      // Evaluate insights against CPT threshold (keeping ads <= 500 CPT in backupAds for Rank 2 sales backfill)
      for (const [adId, ins] of insByAdId.entries()) {
        const spend = parseFloat(ins.spend || 0) || 0;
        const sales = sumRealActions(ins.actions, realConvs);
        if (sales <= 0) continue;
        const cpt = Math.round(spend / sales);
        if (cpt <= 0 || cpt > backupCap) continue;
        const isBackupOnly = cpt > cptCap;

        const adObj = adsById.get(adId);
        const asid = String((adObj && (adObj.adset_id || (adObj.adset && adObj.adset.id))) || ins.adset_id || '');
        const asName = (adObj && adObj.adset && adObj.adset.name) || ins.adset_name || '';
        const campId = String((adObj && (adObj.campaign_id || (adObj.campaign && adObj.campaign.id))) || ins.campaign_id || '');
        const campName = (adObj && adObj.campaign && adObj.campaign.name) || ins.campaign_name || '';
        const parsed = parseAdSetFlexible(asName, campName, offersByProduct);
        const prod = parsed.valid ? parsed.product : 'AT';
        const offer = parsed.valid ? parsed.offer : 'Unclassified';
        const lang = parsed.valid ? parsed.lang : 'Unknown';
        const state = resolveState(campName) || 'Unmapped';

        if (productFilter !== 'ALL' && prod.toUpperCase() !== String(productFilter).toUpperCase()) continue;
        if (offerFilter !== 'ALL' && offer.toLowerCase() !== String(offerFilter).toLowerCase()) continue;
        if (langFilter !== 'ALL' && lang.toLowerCase() !== String(langFilter).toLowerCase()) continue;

        const fp = adObj ? extractCreativeFingerprint(adObj) : {
          creativeId: '',
          videoId: '',
          imageHash: '',
          thumbUrl: '',
          num: adNumberFromName(ins.ad_name),
          normName: String(ins.ad_name || '').trim().toLowerCase()
        };

        const row = {
          uid: `top_${acct.name}_${adId}`,
          account: acct.name,
          adId,
          adName: (adObj && adObj.name) || ins.ad_name || adId,
          createdTime: (adObj && adObj.created_time) || (adObj && adObj.adset && adObj.adset.created_time) || '',
          effectiveStatus: (adObj && adObj.effective_status) || 'UNKNOWN',
          adsetId: asid,
          adsetName: asName || asid,
          campaignId: campId,
          campaignName: campName,
          state,
          product: prod,
          offer,
          lang,
          creativeId: fp.creativeId,
          videoId: fp.videoId,
          imageHash: fp.imageHash,
          thumbUrl: fp.thumbUrl,
          num: fp.num,
          normName: fp.normName,
          spend: Math.round(spend),
          sales: Math.round(sales * 100) / 100,
          cpt,
          ctr: Math.round((parseFloat(ins.ctr || 0) || 0) * 100) / 100
        };
        if (isBackupOnly) {
          backupAdsOut.push(row);
        } else {
          adsOut.push(row);
        }
      }
      succeededAccts.add(acct.name);
    } catch (e) {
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
  }, 5);

  adsOut.sort((a, b) => comparePerf(a.sales, a.cpt, b.sales, b.cpt, cptCap) || (b.spend - a.spend));
  backupAdsOut.sort((a, b) => comparePerf(a.sales, a.cpt, b.sales, b.cpt, cptCap) || (b.spend - a.spend));

  // Serializable signature summary per adset + campaign existing languages for UI matching
  const campLangsMap = new Map();
  const campStatesMap = new Map();
  for (const meta of Object.values(adsetMetaMap)) {
    if (!meta.campaignId) continue;
    const cid = String(meta.campaignId);
    if (!campStatesMap.has(cid)) campStatesMap.set(cid, resolveAllStates(meta.campaignName));
    if (meta.lang) {
      if (!campLangsMap.has(cid)) campLangsMap.set(cid, new Set());
      campLangsMap.get(cid).add(langOrHindi(meta.lang));
    }
  }
  const adsetCreativeIndex = {};
  for (const [asid, meta] of Object.entries(adsetMetaMap)) {
    const cid = String(meta.campaignId || '');
    adsetCreativeIndex[asid] = {
      account: meta.account,
      adsetId: asid,
      adsetName: meta.adsetName,
      createdTime: meta.createdTime || '',
      campaignId: meta.campaignId,
      campaignName: meta.campaignName,
      state: meta.state,
      allStates: campStatesMap.get(cid) || resolveAllStates(meta.campaignName),
      campaignExistingLangs: Array.from(campLangsMap.get(cid) || []),
      product: meta.product,
      offer: meta.offer,
      lang: meta.lang,
      isActive: !!meta.isActive,
      activeAdsCount: meta.activeAdsCount || 0,
      creativeIds: Array.from(meta.sigBucket.creativeIds),
      videoIds: Array.from(meta.sigBucket.videoIds),
      imageHashes: Array.from(meta.sigBucket.imageHashes),
      nums: Array.from(meta.sigBucket.nums),
      names: Array.from(meta.sigBucket.names)
    };
  }

  const agg = buildTopAdsAggregations(adsOut, adsetCreativeIndex, cptCap);

  const payload = {
    ok: true,
    scannedAt: Date.now(),
    window: { since: sinceStr, until: untilStr },
    maxCpt: cptCap,
    totalAds: adsOut.length,
    ads: adsOut,
    backupAds: backupAdsOut,
    groups: agg.groups,
    byAdset: agg.byAdset,
    states: agg.states,
    adsetCreativeIndex,
    errors,
    rateLimitedAccounts
  };

  if (!persist) return payload;

  const safeUser = normalizeTopAdsUserKey(userKey);
  const prevStore = safeUser
    ? (loadUserTopAdsCache(safeUser) || { ads: [], backupAds: [], adsetCreativeIndex: {} })
    : lastTopAdsScan;

  // Replace cache only for accounts that succeeded cleanly; preserve prior cache for untouched or rate-limited accounts
  const keptPrevAds = (prevStore.ads || []).filter(x => !succeededAccts.has(x.account));
  const keptPrevBackups = (prevStore.backupAds || []).filter(x => !succeededAccts.has(x.account));
  const mergedAds = [...keptPrevAds, ...adsOut].sort((a, b) => comparePerf(a.sales, a.cpt, b.sales, b.cpt, cptCap) || (b.spend - a.spend));
  const mergedBackups = [...keptPrevBackups, ...backupAdsOut].sort((a, b) => comparePerf(a.sales, a.cpt, b.sales, b.cpt, cptCap) || (b.spend - a.spend));
  const mergedIndex = {};
  for (const [k, v] of Object.entries(prevStore.adsetCreativeIndex || {})) {
    if (v && !succeededAccts.has(v.account)) mergedIndex[k] = v;
  }
  Object.assign(mergedIndex, adsetCreativeIndex);

  const mergedAgg = buildTopAdsAggregations(mergedAds, mergedIndex, cptCap);
  const nextStore = {
    ...(safeUser ? {} : lastTopAdsScan),
    ...payload,
    owner: safeUser || '',
    totalAds: mergedAds.length,
    ads: mergedAds,
    backupAds: mergedBackups,
    groups: mergedAgg.groups,
    byAdset: mergedAgg.byAdset,
    states: mergedAgg.states,
    adsetCreativeIndex: mergedIndex
  };

  if (safeUser) {
    saveUserTopAdsCache(safeUser, nextStore);
    return {
      ...nextStore,
      isPersonalCache: true,
      autoScanConfig: { ...(lastTopAdsScan.autoScanConfig || { enabled: true, hour: 6, minute: 30, maxCpt: 250, days: 7 }) }
    };
  }

  lastTopAdsScan = {
    ...nextStore,
    lastAutoScanDate: lastTopAdsScan.lastAutoScanDate || '',
    autoScanConfig: { ...(lastTopAdsScan.autoScanConfig || { enabled: true, hour: 6, minute: 30, maxCpt: 250, days: 7 }) }
  };
  saveTopAdsCache();

  return payload;
}

function normalizeTopAdsAutoAccounts(val) {
  const arr = Array.isArray(val) ? val : String(val || 'ALL').split(/[,;\s+]+/);
  const list = Array.from(new Set(arr.map(x => String(x || '').trim().toUpperCase()).filter(Boolean)));
  if (!list.length || list.includes('ALL')) return ['ALL'];
  return list;
}

function getTopAdsAutoScanConfig() {
  const cfg = lastTopAdsScan.autoScanConfig || {};
  return {
    enabled: cfg ? cfg.enabled !== false : true,
    hour: Number(cfg && cfg.hour) || 6,
    minute: Number(cfg && cfg.minute !== undefined ? cfg.minute : 30),
    maxCpt: Number(cfg && cfg.maxCpt) || 250,
    days: Number(cfg && cfg.days) || 7,
    accounts: normalizeTopAdsAutoAccounts(cfg && cfg.accounts),
    lastAutoScanDate: lastTopAdsScan.lastAutoScanDate || '',
    scannedAt: lastTopAdsScan.scannedAt || 0
  };
}

function updateTopAdsAutoScanConfig(patch = {}) {
  const cur = getTopAdsAutoScanConfig();
  lastTopAdsScan.autoScanConfig = {
    enabled: patch.enabled !== undefined ? !!patch.enabled : cur.enabled,
    hour: Math.max(0, Math.min(23, parseInt(patch.hour ?? cur.hour, 10) || 6)),
    minute: Math.max(0, Math.min(59, parseInt(patch.minute ?? cur.minute, 10) || 0)),
    maxCpt: Math.max(10, parseFloat(patch.maxCpt ?? cur.maxCpt) || 250),
    days: Math.max(1, Math.min(30, parseInt(patch.days ?? cur.days, 10) || 7)),
    accounts: patch.accounts !== undefined ? normalizeTopAdsAutoAccounts(patch.accounts) : normalizeTopAdsAutoAccounts(cur.accounts)
  };
  saveTopAdsCache();
  return getTopAdsAutoScanConfig();
}

let morningTopAdsRunning = false;
async function checkAndRunMorningTopAdsAutoScan(broadcast = () => {}) {
  const cfg = getTopAdsAutoScanConfig();
  if (!cfg.enabled || morningTopAdsRunning) return false;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(new Date());
  const byType = Object.fromEntries(parts.map(p => [p.type, p.value]));
  const dateStr = `${byType.year}-${byType.month}-${byType.day}`;
  const curMins = (parseInt(byType.hour, 10) || 0) * 60 + (parseInt(byType.minute, 10) || 0);
  const tgtMins = (cfg.hour * 60) + cfg.minute;
  if (curMins < tgtMins || curMins > tgtMins + 25) return false;
  if (lastTopAdsScan.lastAutoScanDate === dateStr) return false;

  morningTopAdsRunning = true;
  lastTopAdsScan.lastAutoScanDate = dateStr;
  saveTopAdsCache();
  try {
    const until = getIstDateStr(0);
    const since = getIstDateStr(Math.max(0, cfg.days - 1));
    const scanAccts = normalizeTopAdsAutoAccounts(cfg.accounts);
    broadcast('log', { type: 'info', msg: `☀️ Morning Auto-Fetch (${String(cfg.hour).padStart(2, '0')}:${String(cfg.minute).padStart(2, '0')} IST · ${scanAccts.join(',')}): Scanning Top Ads for ${since}..${until}...` });
    const data = await scanTopAds({ accounts: scanAccts, dateFrom: since, dateTo: until, maxCpt: cfg.maxCpt, persist: true });
    lastTopAdsScan.lastAutoScanDate = dateStr;
    saveTopAdsCache();
    broadcast('log', { type: 'success', msg: `☀️ Morning Top Ads Auto-Fetch cached ${data.totalAds || 0} winning ads cleanly.` });
    broadcast('top_ads_cache_updated', { scannedAt: data.scannedAt, totalAds: data.totalAds || 0, auto: true });
    return true;
  } catch (e) {
    broadcast('log', { type: 'warn', msg: `Morning Top Ads Auto-Fetch skipped/failed: ${e.message}` });
    return false;
  } finally {
    morningTopAdsRunning = false;
  }
}

function calcPerfScore(sales, cpt, refCpt = 250) {
  const s = Number(sales) || 0;
  const c = Number(cpt) || 0;
  if (s <= 0 || c <= 0 || c >= 99999) return 0;
  const effCpt = Math.max(80, c);
  const target = Math.max(100, Number(refCpt) || 250);
  // Sales volume dominates within good CPT ("end goal is our sale"); lower CPT boosts comparable-volume winners
  const cptFactor = Math.max(0.35, 1 + 0.5 * ((target - effCpt) / target));
  return s * cptFactor;
}

function comparePerf(aSales, aCpt, bSales, bCpt, refCpt = 250) {
  const sa = calcPerfScore(aSales, aCpt, refCpt);
  const sb = calcPerfScore(bSales, bCpt, refCpt);
  if (Math.abs(sb - sa) > 1e-6) return sb - sa;
  return ((Number(bSales) || 0) - (Number(aSales) || 0)) || ((Number(aCpt) || 99999) - (Number(bCpt) || 99999));
}

function queryCachedTopAds({ product = '', offer = '', lang = '', maxCpt = 250, includeBackups = false, backupCpt = 350, minBackupSales = 1, userKey = '' } = {}) {
  const scanData = getLastTopAdsScan(userKey);
  const p = String(product || '').trim().toUpperCase();
  const o = String(offer || '').trim().toLowerCase();
  const l = String(lang || '').trim().toLowerCase();
  const cap = parseFloat(maxCpt) || 250;
  const matchMeta = r => {
    if (p && p !== 'ALL' && String(r.product || '').toUpperCase() !== p) return false;
    if (o && o !== 'all' && String(r.offer || '').toLowerCase() !== o) return false;
    if (l && l !== 'all' && String(r.lang || '').toLowerCase() !== l) return false;
    return true;
  };
  const rank1 = (scanData.ads || [])
    .filter(r => r.cpt <= cap && matchMeta(r))
    .sort((a, b) => comparePerf(a.sales, a.cpt, b.sales, b.cpt, cap));
  if (!includeBackups) return rank1;
  const bCap = Math.max(cap, parseFloat(backupCpt) || 350);
  const bSales = Math.max(1, parseFloat(minBackupSales) || 1);
  const seen = new Set(rank1.map(r => String(r.uid || r.adId)));
  const rank2 = [
    ...(scanData.ads || []).filter(r => r.cpt > cap && r.cpt <= bCap && Number(r.sales || 0) >= bSales && matchMeta(r)),
    ...(scanData.backupAds || []).filter(r => r.cpt > cap && r.cpt <= bCap && Number(r.sales || 0) >= bSales && matchMeta(r))
  ]
    .filter(r => { const k = String(r.uid || r.adId); if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => comparePerf(a.sales, a.cpt, b.sales, b.cpt, bCap));
  return [...rank1, ...rank2];
}

async function resolveCrossAccountCreative(srcAcct, tgtAcct, sourceAd, tgtPageId, partnershipMode, copyLangFallback, uploadCache, shouldStop) {
  const cacheKey = `xcr:${srcAcct.name}->${tgtAcct.name}:${sourceAd.creativeId || sourceAd.adId}:${partnershipMode || 'auto'}`;
  if (uploadCache && uploadCache.has(cacheKey)) {
    return uploadCache.get(cacheKey);
  }

  const run = async () => {
    const partnerModes = resolvePartnershipModes(tgtAcct, partnershipMode || 'Auto');
    const sponsorPageId = partnerModes[0] ? partnerModes[0].sponsorPageId : null;
    const idn = adIdentity(sourceAd);
    const num = Number(sourceAd.num || (idn.origin && idn.origin.num) || adNumberFromName(sourceAd.adName) || 0);
    const defaultCopy = getAdCopyForLang(idn.lang || sourceAd.lang || copyLangFallback || 'Hindi');
    const adProd = String(idn.product || productOfName(sourceAd.product, sourceAd.adName) || 'AT').toUpperCase();
    const defaultDestUrl = effectiveDestUrl(tgtAcct, '', adProd);
    let transferErr = '';

    const uploadImgFast = fileObj => {
      const ck = `img:${tgtAcct.name}:${fileObj.id || fileObj.localPath || fileObj.name}`;
      if (uploadCache && uploadCache.has(ck)) return uploadCache.get(ck);
      const pm = uploadImageToMeta(tgtAcct, fileObj, shouldStop).catch(err => {
        if (uploadCache) uploadCache.delete(ck);
        throw err;
      });
      if (uploadCache) uploadCache.set(ck, pm);
      return pm;
    };
    const uploadVidFast = fileObj => {
      const ck = `vid:${tgtAcct.name}:${fileObj.id || fileObj.localPath || fileObj.name}`;
      if (uploadCache && uploadCache.has(ck)) return uploadCache.get(ck);
      const pm = uploadVideoToMeta(tgtAcct, fileObj, shouldStop).catch(err => {
        if (uploadCache) uploadCache.delete(ck);
        throw err;
      });
      if (uploadCache) uploadCache.set(ck, pm);
      return pm;
    };

    // Fast path: when root + language + number are known, load directly from Drive + Tier-1/Tier-2 caches
    // (same fast pipeline as Campaign Launch & Ad Set Launch — zero Meta source-account API calls)
    if (num > 0 && idn.product && idn.offer && idn.lang && idn.offer !== 'Unclassified') {
      const drvKey = `drv:${idn.product}:${idn.offer}:${idn.lang}`;
      let drPromise = uploadCache && uploadCache.get(drvKey);
      if (!drPromise) {
        drPromise = listFilesInDriveFolder(idn.product, idn.offer, idn.lang, 1).catch(err => {
          if (uploadCache) uploadCache.delete(drvKey);
          throw err;
        });
        if (uploadCache) uploadCache.set(drvKey, drPromise);
      }
      const dr = await drPromise.catch(() => null);
      const matchGroup = dr && (dr.files || []).find(g => Number(g.num) === num);
      if (matchGroup) {
        try {
          if (matchGroup.isPair && matchGroup.fb.type === 'image' && matchGroup.ig.type === 'image') {
            const [fbHash, igHash] = await Promise.all([uploadImgFast(matchGroup.fb), uploadImgFast(matchGroup.ig)]);
            XMEDIA_STATS.reused++;
            return createPACCreative(tgtAcct, {
              name: `${sourceAd.adName} Drive PAC Creative`,
              pageId: tgtPageId,
              sponsorPageId,
              fbHash,
              igHash,
              destUrl: defaultDestUrl,
              copy: defaultCopy
            });
          }
          if (matchGroup.isPair && matchGroup.fb.type === 'video' && matchGroup.ig.type === 'video') {
            const [fbVid, igVid] = await Promise.all([uploadVidFast(matchGroup.fb), uploadVidFast(matchGroup.ig)]);
            XMEDIA_STATS.reused++;
            return createVideoPACCreative(tgtAcct, {
              name: `${sourceAd.adName} Drive Video PAC Creative`,
              pageId: tgtPageId,
              sponsorPageId,
              fbVid,
              igVid,
              destUrl: defaultDestUrl,
              copy: defaultCopy
            });
          }
          if (matchGroup.type === 'video' || (matchGroup.isPair && (matchGroup.fb.type === 'video' || matchGroup.ig.type === 'video'))) {
            const vidTarget = (matchGroup.isPair && (matchGroup.fb.type === 'video' || matchGroup.ig.type === 'video'))
              ? (matchGroup.fb.type === 'video' ? matchGroup.fb : matchGroup.ig)
              : matchGroup.primaryFile;
            const up = await uploadVidFast(vidTarget);
            XMEDIA_STATS.reused++;
            return createVideoCreative(tgtAcct, {
              name: `${sourceAd.adName} Drive Video`,
              pageId: tgtPageId,
              sponsorPageId,
              videoId: up.videoId,
              thumbUrl: up.thumbUrl,
              thumbHash: up.thumbHash,
              destUrl: defaultDestUrl,
              copy: defaultCopy
            });
          }
          const imageHash = await uploadImgFast(matchGroup.primaryFile);
          XMEDIA_STATS.reused++;
          return createSingleCreative(tgtAcct, {
            name: `${sourceAd.adName} Drive Img`,
            pageId: tgtPageId,
            sponsorPageId,
            imageHash,
            destUrl: defaultDestUrl,
            copy: defaultCopy
          });
        } catch (e) {
          if (shouldStop() || (e && (e.isApiLimit || /^STOPPED:/i.test(e.message)))) throw e;
          transferErr = e.message || String(e);
        }
      }
    }

    // Fallback when creative is not numbered/found in Drive: copy directly from source Meta account
    const cr = sourceAd.creativeId
      ? await metaRequest(`/${sourceAd.creativeId}?fields=name,image_hash,image_url,object_story_spec,asset_feed_spec,thumbnail_url`, 'GET', null, srcAcct.token, 2, { accountName: srcAcct.name, shouldStop }).catch(() => null)
      : null;

    const story = (cr && cr.object_story_spec) || {};
    const vData = story.video_data || {};
    const lData = story.link_data || {};
    const feed = (cr && cr.asset_feed_spec) || {};
    const adCopy = defaultCopy;
    const customCopy = {
      primaryText: vData.message || lData.message || (feed.bodies && feed.bodies[0] && feed.bodies[0].text) || adCopy.primaryText,
      headline: vData.title || lData.name || (feed.titles && feed.titles[0] && feed.titles[0].text) || adCopy.headline,
      description: vData.link_description || lData.description || (feed.descriptions && feed.descriptions[0] && feed.descriptions[0].text) || adCopy.description,
      cta: (vData.call_to_action && vData.call_to_action.type && vData.call_to_action.type !== 'WHATSAPP_MESSAGE')
        ? vData.call_to_action.type
        : ((lData.call_to_action && lData.call_to_action.type && lData.call_to_action.type !== 'WHATSAPP_MESSAGE')
          ? lData.call_to_action.type
          : ((feed.call_to_action_types && feed.call_to_action_types[0] && feed.call_to_action_types[0] !== 'WHATSAPP_MESSAGE') ? feed.call_to_action_types[0] : adCopy.cta))
    };
    // Target account's own Destination URL (Settings → Accounts & Quota; MT uses mtDestUrl) wins over the source ad's link
    const destUrl = effectiveDestUrl(tgtAcct, (vData.call_to_action && vData.call_to_action.value && vData.call_to_action.value.link) || lData.link || (feed.link_urls && feed.link_urls[0] && feed.link_urls[0].website_url), adProd);

    const vidId = sourceAd.videoId || vData.video_id || (feed.videos && feed.videos[0] && feed.videos[0].video_id) || '';
    if (vidId) {
      // Remembered per target account: the same winner video is uploaded to an account only once
      const memKey = `${srcAcct.name}:${vidId}`;
      const makeVideoCreative = up => createVideoCreative(tgtAcct, {
        name: `${sourceAd.adName} TopAd Video`,
        pageId: tgtPageId,
        sponsorPageId,
        videoId: up.videoId,
        thumbUrl: up.thumbUrl || '',
        thumbHash: up.thumbHash || null,
        destUrl,
        copy: customCopy
      });
      const remembered = getCachedAccountAsset(tgtAcct.name, 'xvid', memKey);
      if (remembered && remembered.videoId && remembered.thumbHash) {
        try {
          const crOut = await makeVideoCreative(remembered);
          XMEDIA_STATS.reused++;
          return crOut;
        } catch (e) {
          if (shouldStop() || (e && (e.isApiLimit || /^STOPPED:/i.test(e.message)))) throw e;
          invalidateCachedAccountAsset(tgtAcct.name, 'xvid', memKey); // video gone from the account — upload again
        }
      }
      const vMeta = await metaRequest(`/${vidId}?fields=source,picture,title,thumbnails{uri,is_preferred,height}`, 'GET', null, srcAcct.token, 2, { accountName: srcAcct.name, shouldStop }).catch(() => null);
      if (vMeta && vMeta.source) {
        try {
          const ths = (vMeta.thumbnails && vMeta.thumbnails.data) || [];
          const bestThumb = (ths.find(t => t.is_preferred) || ths.slice().sort((a, b) => (b.height || 0) - (a.height || 0))[0] || {}).uri || vMeta.picture || '';
          const up = await uploadVideoToMeta(tgtAcct, { source: 'url', url: vMeta.source, name: `${sourceAd.adName || vidId}.mp4` }, shouldStop, { knownThumbUrl: bestThumb });
          XMEDIA_STATS.uploaded++;
          if (up.videoId && up.thumbHash) setCachedAccountAsset(tgtAcct.name, 'xvid', memKey, { videoId: up.videoId, thumbHash: up.thumbHash, name: sourceAd.adName || '' });
          return makeVideoCreative(up);
        } catch (e) {
          if (shouldStop() || (e && (e.isApiLimit || /^STOPPED:/i.test(e.message)))) throw e;
          transferErr = e.message || String(e);
        }
      }
    }

    if (!vidId) {
      const imgHashSrc = sourceAd.imageHash || (cr && cr.image_hash) || lData.image_hash || (feed.images && feed.images[0] && feed.images[0].hash) || '';
      const imgKey = `${srcAcct.name}:${imgHashSrc || sourceAd.creativeId || sourceAd.adId}`;
      const rememberedImg = getCachedAccountAsset(tgtAcct.name, 'ximg', imgKey);
      let imageHash = rememberedImg && rememberedImg.imageHash;
      if (imageHash) {
        XMEDIA_STATS.reused++;
        return createSingleCreative(tgtAcct, {
          name: `${sourceAd.adName} TopAd Image`,
          pageId: tgtPageId,
          sponsorPageId,
          imageHash,
          destUrl,
          copy: customCopy
        });
      }

      // Build full-res image URLs first (scontent / Meta permalink_url), avoiding external.*.fbcdn.net 64x64 proxy URLs that may fail DNS locally
      const candidateUrls = [];
      const pushUrl = u => {
        if (!u || typeof u !== 'string') return;
        const clean = u.trim();
        if (clean && !candidateUrls.includes(clean)) candidateUrls.push(clean);
        try {
          const parsed = new URL(clean);
          const inner = parsed.searchParams.get('url');
          if (inner && /^https?:\/\//i.test(inner) && !candidateUrls.includes(inner)) candidateUrls.push(inner);
        } catch { }
      };

      if (cr && cr.image_url) pushUrl(cr.image_url);
      if (vData.image_url) pushUrl(vData.image_url);
      if (imgHashSrc) {
        const srcActId = String(srcAcct.id || '').startsWith('act_') ? srcAcct.id : `act_${srcAcct.id}`;
        const imgsRes = await metaRequest(`/${srcActId}/adimages?hashes=${encodeURIComponent(JSON.stringify([imgHashSrc]))}&fields=hash,url,permalink_url`, 'GET', null, srcAcct.token, 2, { accountName: srcAcct.name, shouldStop }).catch(() => null);
        const imgRow = imgsRes && imgsRes.data && imgsRes.data[0];
        if (imgRow) {
          if (imgRow.url) pushUrl(imgRow.url);
          if (imgRow.permalink_url) pushUrl(imgRow.permalink_url);
        }
      }
      if (lData.picture) pushUrl(lData.picture);
      if (sourceAd.thumbUrl) pushUrl(sourceAd.thumbUrl);
      if (cr && cr.thumbnail_url) pushUrl(cr.thumbnail_url);

      // Prefer non-external.* CDN URLs before proxy URLs
      const sortedUrls = candidateUrls.slice().sort((a, b) => {
        const aExt = /:\/\/external\.[^/]*fbcdn\.net/i.test(a) ? 1 : 0;
        const bExt = /:\/\/external\.[^/]*fbcdn\.net/i.test(b) ? 1 : 0;
        return aExt - bExt;
      });

      for (const u of sortedUrls) {
        if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
        try {
          imageHash = await uploadImageToMeta(tgtAcct, { source: 'url', url: u, name: `${sourceAd.adName || 'image'}.jpg` }, shouldStop);
          if (imageHash) {
            XMEDIA_STATS.uploaded++;
            setCachedAccountAsset(tgtAcct.name, 'ximg', imgKey, { imageHash, name: sourceAd.adName || '' });
            return createSingleCreative(tgtAcct, {
              name: `${sourceAd.adName} TopAd Image`,
              pageId: tgtPageId,
              sponsorPageId,
              imageHash,
              destUrl,
              copy: customCopy
            });
          }
        } catch (e) {
          if (shouldStop() || (e && (e.isApiLimit || /^STOPPED:/i.test(e.message)))) throw e;
          transferErr = e.message || String(e);
        }
      }
    }

    throw new Error(transferErr
      ? `Cross-account transfer failed for "${sourceAd.adName}": ${transferErr}`
      : `Cross-account transfer unavailable for "${sourceAd.adName}" (Drive #${num || '?'} not matched & Meta dark post source not downloadable).`);
  };

  const p = run().catch(err => {
    if (uploadCache) uploadCache.delete(cacheKey);
    throw err;
  });
  if (uploadCache) uploadCache.set(cacheKey, p);
  return p;
}

// Product / root / language of a source ad. Drive origin (which Drive folder the creative came from) wins,
// then the ad's own name, then its ad set / campaign (campaign rule: MT campaigns say MT, the rest are AT).
function adIdentity(ad) {
  if (!ad) return { product: '', offer: '', lang: 'Hindi', origin: null };
  const origin = creativeOrigin({ videoId: ad.videoId, imageHash: ad.imageHash });
  const named = String(ad.product || '').toUpperCase().replace(/[^A-Z]/g, '');
  const product = (origin && origin.product)
    || ownProductOfName(ad.adName)
    || (named === 'AT' || named === 'MT' ? named : '')
    || ownProductOfName(ad.adsetName)
    || campaignProduct(ad.campaignName);
  return {
    product,
    offer: (origin && origin.offer) || ad.offer || '',
    lang: langOrHindi((origin && origin.lang) || ad.lang),
    origin
  };
}
function adProduct(ad) { return adIdentity(ad).product; }

const rootKey = r => alnum(String(r || '')).toLowerCase().replace(/s$/, '');
const sameRoot = (a, b) => !!rootKey(a) && rootKey(a) === rootKey(b);
const sameLang = (a, b) => String(langOrHindi(a)).toLowerCase() === String(langOrHindi(b)).toLowerCase();
const makeRootLangKey = (product, offer, lang) => {
  const rk = rootKey(offer);
  if (!rk) return '';
  return `${String(product || '').toUpperCase()}::${rk}::${String(langOrHindi(lang)).toLowerCase()}`;
};

async function getOffersByProductCached() {
  const cached = (loadStore().driveOffersCache) || {};
  const [atOffers, mtOffers] = await Promise.all([
    getRootsForProduct('AT').catch(() => cached.AT || []),
    getRootsForProduct('MT').catch(() => cached.MT || [])
  ]);
  return {
    AT: (atOffers && atOffers.length) ? atOffers : (cached.AT || []),
    MT: (mtOffers && mtOffers.length) ? mtOffers : (cached.MT || [])
  };
}

// Scan ad sets inside a multi-state / unsure campaign to learn which languages already run there
const CAMP_SCANNED_LANGS_CACHE = new Map();
async function getCampaignScannedLangs(acct, campaignId, campaignName, offersByProduct, shouldStop = () => false) {
  const cid = String(campaignId || '');
  if (!cid) return [];
  const hit = CAMP_SCANNED_LANGS_CACHE.get(cid);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.langs;
  const stF = encodeURIComponent(JSON.stringify(['ACTIVE', 'PAUSED', 'CAMPAIGN_PAUSED', 'ADSET_PAUSED']));
  const children = [];
  await fetchAllMeta(
    `/${cid}/adsets?fields=id,name,effective_status&effective_status=${stF}&limit=200`,
    acct.token,
    ch => children.push(ch),
    { accountName: acct.name, shouldStop, maxPages: 10 }
  ).catch(() => null);
  const langs = [];
  const seen = new Set();
  for (const ch of children) {
    const parsed = parseAdSetFlexible(ch.name, campaignName, offersByProduct);
    if (parsed.valid) {
      const l = langOrHindi(parsed.lang);
      const low = l.toLowerCase();
      if (!seen.has(low)) { seen.add(low); langs.push(l); }
    }
  }
  CAMP_SCANNED_LANGS_CACHE.set(cid, { at: Date.now(), langs });
  return langs;
}

// Target ad set identity (name + campaign) — product comes from the CAMPAIGN name
const ADSET_IDENTITY_CACHE = new Map();
async function adsetIdentity(acct, adsetId, shouldStop = () => false) {
  const key = String(adsetId || '');
  if (!key) return null;
  const hit = ADSET_IDENTITY_CACHE.get(key);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.v;
  let res = null;
  try {
    res = await metaRequest(`/${key}?fields=name,campaign{id,name}`, 'GET', null, acct.token, 2, { accountName: acct.name, shouldStop });
  } catch (e) {
    if (String((e && e.message) || '').startsWith('STOPPED') || (e && e.isApiLimit)) throw e;
    return null;
  }
  if (!res || res.error || !res.name) return null;
  const campId = String((res.campaign && res.campaign.id) || '');
  const campName = (res.campaign && res.campaign.name) || '';
  const offersByProduct = await getOffersByProductCached();
  const parsed = parseAdSetFlexible(res.name, campName, offersByProduct);
  const state = resolveState(campName) || 'Unmapped';
  const allStates = resolveAllStates(campName);
  const scannedLangs = (campId && isMultiOrUnsureCampaign({ campaignName: campName, state, allStates }))
    ? await getCampaignScannedLangs(acct, campId, campName, offersByProduct, shouldStop)
    : [];
  const v = {
    adsetName: res.name,
    campaignId: campId,
    campaignName: campName,
    campProduct: campaignProduct(campName),
    ownProduct: ownProductOfName(res.name),
    offer: parsed.valid ? parsed.offer : '',
    lang: langOrHindi(parsed.valid ? parsed.lang : ''),
    state,
    allStates,
    scannedLangs
  };
  ADSET_IDENTITY_CACHE.set(key, { at: Date.now(), v });
  return v;
}

/**
 * HARD RULE (always on): an ad only goes into an ad set when
 *  1. product matches the campaign (AT ↔ AT, MT ↔ MT),
 *  2. root (offer) matches the ad set's root,
 *  3. language matches the ad set's language (no language written = Hindi),
 *  4. the language is allowed in the campaign's state (multi-state / unsure campaigns scan existing ad sets; English always allowed).
 */
function checkAdsAgainstTarget(sourceAds, idn) {
  const kept = [];
  const skipped = { product: 0, root: 0, lang: 0, state: 0 };
  for (const ad of sourceAds) {
    const a = adIdentity(ad);
    if (a.product !== idn.campProduct) { skipped.product++; continue; }
    if (!sameRoot(a.offer, idn.offer)) { skipped.root++; continue; }
    if (!sameLang(a.lang, idn.lang)) { skipped.lang++; continue; }
    if (!isLangAllowedForCampaign({ lang: a.lang, campaignName: idn.campaignName, state: idn.state, allStates: idn.allStates, scannedLangs: idn.scannedLangs })) { skipped.state++; continue; }
    kept.push(ad);
  }
  return { kept, skipped };
}

const ADSET_PRODUCT_CACHE = new Map();
async function productOfAdset(acct, adsetId, shouldStop = () => false) {
  const key = String(adsetId || '');
  if (!key) return '';
  if (ADSET_PRODUCT_CACHE.has(key)) return ADSET_PRODUCT_CACHE.get(key);
  let prod = '';
  try {
    const res = await metaRequest(`/${key}?fields=name,campaign{name}`, 'GET', null, acct.token, 1, { accountName: acct.name, shouldStop });
    if (res && !res.error) prod = productOfName(res.name, res.campaign && res.campaign.name);
  } catch (e) {
    if (String((e && e.message) || '').startsWith('STOPPED') || (e && e.isApiLimit)) throw e;
  }
  if (prod) ADSET_PRODUCT_CACHE.set(key, prod);
  return prod;
}

async function deployTopAdsIntoAdSet({
  tgtAcct,
  targetAdsetId,
  sourceAds = [],
  allAccountsMap = {},
  partnershipMode = 'Auto',
  launchStatus = 'ACTIVE',
  maxAds = 50,
  targetTotalMode = false,
  trimToCap = false,
  existingSignatures = null,
  preIdentity = null,
  uploadCache = null,
  shouldStop = () => false,
  onAdDone = () => {},
  keepOrder = false,
  targetProduct = ''
}) {
  // Hard guard: product (from campaign) + root + language + state language — always on, cannot be switched off
  const idn = (preIdentity && preIdentity.campaignName && preIdentity.adsetName)
    ? preIdentity
    : await adsetIdentity(tgtAcct, targetAdsetId, shouldStop);
  const blank = extra => ({ created: 0, skippedDup: 0, skippedProduct: 0, skippedMismatch: sourceAds.length, skippedNames: [], errors: [], ...extra });
  if (!idn) return blank({ message: 'Skipped — could not read the target ad set / campaign name, so product, root and language could not be checked.' });
  if (idn.ownProduct && idn.ownProduct !== idn.campProduct) {
    return blank({ message: `Skipped — ad set "${idn.adsetName}" is ${idn.ownProduct} but its campaign is ${idn.campProduct} (crossed ad set — nothing pushed).` });
  }
  const chk = checkAdsAgainstTarget(sourceAds, idn);
  const skippedProduct = chk.skipped.product;
  const skippedMismatch = chk.skipped.root + chk.skipped.lang + chk.skipped.state;
  const why = [
    chk.skipped.product ? `${chk.skipped.product} other product (campaign is ${idn.campProduct})` : '',
    chk.skipped.root ? `${chk.skipped.root} other root (ad set is ${idn.offer || '?'})` : '',
    chk.skipped.lang ? `${chk.skipped.lang} other language (ad set is ${idn.lang})` : '',
    chk.skipped.state ? `${chk.skipped.state} language not used in ${idn.state}` : ''
  ].filter(Boolean).join(', ');
  if (!chk.kept.length && sourceAds.length) {
    return { created: 0, skippedDup: 0, skippedProduct, skippedMismatch, skippedNames: [], errors: [], message: `Skipped — no ad matches ${idn.campProduct} / ${idn.offer || '?'} / ${idn.lang} in ${idn.state}: ${why}.` };
  }
  sourceAds = chk.kept;
  const sigs = existingSignatures || await fetchAdsetExistingSignatures(tgtAcct, targetAdsetId, {
    targetProduct: sourceAds[0] && sourceAds[0].product,
    targetOffer: sourceAds[0] && sourceAds[0].offer,
    targetLang: sourceAds[0] && sourceAds[0].lang
  }, shouldStop);

  const tgtPageId = await resolveAccountPageId(tgtAcct, shouldStop);
  const maxCap = Math.max(1, Math.min(50, parseInt(maxAds, 10) || 50));
  const liveActive = sigs.activeAdsCount || 0;
  const slotsAllowed = trimToCap ? maxCap : (targetTotalMode ? Math.max(0, maxCap - liveActive) : maxCap);

  if (targetTotalMode && !trimToCap && slotsAllowed <= 0) {
    return {
      created: 0,
      skippedDup: 0,
      atCap: true,
      liveActive,
      skippedProduct,
      skippedMismatch,
      skippedNames: [],
      errors: [],
      message: `Already has ${liveActive} active ad(s) (target ${maxCap}) — skipped.`
    };
  }

  let created = 0;
  let skippedDup = 0;
  const skippedNames = [];
  const errors = [];
  const seenBatchCreativeIds = new Set();
  const seenBatchNums = new Set();

  // Rank sourceAds by combined Sales + CPT so proven multi-sale winners rank above lucky 1-sale flukes
  const rankedAds = keepOrder ? sourceAds.slice() : sourceAds.slice().sort((a, b) => comparePerf(a.sales, a.cpt, b.sales, b.cpt, 250));
  const prefNums = rankedAds.map(a => Number(a.num) || adNumberFromName(a.adName)).filter(n => n > 0);

  // Deduplicate rankedAds both against existing target adset AND within this batch
  const toDeploy = [];
  for (const ad of rankedAds) {
    if (toDeploy.length >= slotsAllowed) break;
    if (isAdAlreadyInSigBucket(ad, sigs)) {
      skippedDup++;
      skippedNames.push(ad.adName || ad.creativeId);
      continue;
    }
    if (ad.creativeId && seenBatchCreativeIds.has(String(ad.creativeId))) continue;
    if (ad.num > 0 && seenBatchNums.has(`${ad.product}::${ad.offer}::${ad.lang}::${ad.num}`)) continue;
    if (ad.creativeId) seenBatchCreativeIds.add(String(ad.creativeId));
    if (ad.num > 0) seenBatchNums.add(`${ad.product}::${ad.offer}::${ad.lang}::${ad.num}`);
    toDeploy.push(ad);
  }

  if (!toDeploy.length) {
    let pausedExtras = 0;
    if (trimToCap && liveActive > maxCap) {
      const tr = await trimAdsetActiveAdsToCap(tgtAcct, targetAdsetId, maxCap, prefNums, shouldStop).catch(() => ({ pausedCount: 0 }));
      pausedExtras = tr.pausedCount || 0;
    }
    return {
      created: 0,
      pausedExtras,
      skippedDup,
      skippedProduct,
      skippedNames,
      errors,
      message: pausedExtras
        ? `Trimmed ${pausedExtras} extra ad(s) to keep ${maxCap} active (all Top Ads already present).`
        : (skippedDup ? `All ${skippedDup} selected ad(s) already exist in this ad set — skipped.` : 'No Top Ads to deploy.')
    };
  }

  const passes = String(partnershipMode || '').toUpperCase() === 'OFF' || String(partnershipMode || '').toUpperCase() === 'ON'
    ? resolvePartnershipModes(tgtAcct, partnershipMode)
    : resolveAccountPolicyPasses(tgtAcct);

  await runBoundedPool(toDeploy, 4, async (ad, idx) => {
    if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
    const srcAcct = allAccountsMap[String(ad.account || '').toUpperCase()] || tgtAcct;
    const baseAdName = String(ad.adName || `${ad.product}_${ad.offer}_${ad.lang}_${ad.num || (idx + 1)}`).trim();

    const adProd = String(ad.product || productOfName(ad.adName) || 'AT').toUpperCase();

    try {
      for (const pm of passes) {
        const adName = `${baseAdName}${pm.suffix}`;
        let creativeId = '';
        if (srcAcct.name === tgtAcct.name && ad.creativeId) {
          creativeId = await ensureCreativePartnership(tgtAcct, ad.creativeId, adName, pm.sponsorPageId || null, shouldStop, undefined, adProd);
        } else {
          creativeId = await resolveCrossAccountCreative(srcAcct, tgtAcct, ad, tgtPageId, pm.sponsorPageId ? 'ON' : 'OFF', ad.lang, uploadCache, shouldStop);
        }

        const payload = {
          name: adName,
          adset_id: targetAdsetId,
          creative: JSON.stringify({ creative_id: creativeId }),
          status: launchStatus === 'PAUSED' ? 'PAUSED' : 'ACTIVE'
        };
        let res = await metaRequest(`/${tgtAcct.id}/ads`, 'POST', payload, tgtAcct.token, 2, { accountName: tgtAcct.name, shouldStop });
        if (res && res.error) {
          const msg = parseMetaError(res);
          if (/1359036|too many adgroups/i.test(msg)) {
            await freeAccountQuotaWithLock(tgtAcct, 10);
            res = await metaRequest(`/${tgtAcct.id}/ads`, 'POST', payload, tgtAcct.token, 1, { accountName: tgtAcct.name, shouldStop });
          }
          if (res && res.error && srcAcct.name === tgtAcct.name && ad.creativeId && /1487790|2446880|whatsapp|4289001|1443226|1885183|100/i.test(parseMetaError(res))) {
            const cleanCr = await sanitizeAndRecreateCreative(tgtAcct, ad.creativeId, adName, shouldStop, { overrideSponsorPageId: pm.sponsorPageId, product: adProd });
            if (cleanCr) {
              res = await metaRequest(`/${tgtAcct.id}/ads`, 'POST', { ...payload, creative: JSON.stringify({ creative_id: cleanCr }) }, tgtAcct.token, 1, { accountName: tgtAcct.name, shouldStop });
            }
          }
        }
        if (!res || !res.id) throw new Error(parseMetaError(res));
      }
      addToSigBucket(sigs, { creativeId: ad.creativeId, videoId: ad.videoId, imageHash: ad.imageHash, num: ad.num, normName: ad.normName });
      created++;
      onAdDone(baseAdName, created, toDeploy.length);
    } catch (e) {
      errors.push(`${baseAdName}: ${e.message}`);
    }
  });

  let pausedExtras = 0;
  if (trimToCap && (created > 0 || liveActive > maxCap)) {
    const tr = await trimAdsetActiveAdsToCap(tgtAcct, targetAdsetId, maxCap, prefNums, shouldStop).catch(() => ({ pausedCount: 0 }));
    pausedExtras = tr.pausedCount || 0;
  }

  return { created, pausedExtras, liveActive, skippedDup, skippedProduct, skippedMismatch, mismatchWhy: why, skippedNames, errors };
}

// Top Ads / Top Ad Sets work through accounts one by one, in the order above. Only the account
// being worked on is locked. An account that hits its API limit or is busy with another job is
// parked: the queue does the next account meanwhile and comes back for what is left.
// ── Resume checkpoints for Top Ads / Top Ad Sets ────────────────────────────────────────
// Each push saves what it was asked to do and which targets are finished. If the server
// restarts (deploy, crash) the Top Ads tab offers "Continue" for the targets still left.
const TOPADS_CP_PATH = path.join(DATA_DIR, 'topads-checkpoints.json');
function readTopAdsCheckpoints() {
  try { const d = JSON.parse(fs.readFileSync(TOPADS_CP_PATH, 'utf8')); return (d && typeof d === 'object' && d.jobs) ? d : { jobs: {} }; } catch { return { jobs: {} }; }
}
function writeTopAdsCheckpoints(d) {
  try { atomicWriteJson(TOPADS_CP_PATH, d); } catch {}
}
function listTopAdsCheckpoints() {
  const d = readTopAdsCheckpoints();
  return Object.values(d.jobs).filter(cp => cp && cp.total > (cp.doneKeys || []).length)
    .map(cp => ({ id: cp.id, kind: cp.kind, label: cp.label, userName: cp.userName, startedAt: cp.startedAt, updatedAt: cp.updatedAt, total: cp.total, done: (cp.doneKeys || []).length, running: !!cp.running }));
}
function getTopAdsCheckpoint(id) { return readTopAdsCheckpoints().jobs[id] || null; }
function clearTopAdsCheckpoint(id) { const d = readTopAdsCheckpoints(); delete d.jobs[id]; writeTopAdsCheckpoints(d); }
// After a restart nothing is running any more
(function markCheckpointsNotRunning() {
  const d = readTopAdsCheckpoints();
  let changed = false;
  for (const cp of Object.values(d.jobs)) if (cp && cp.running) { cp.running = false; changed = true; }
  if (changed) writeTopAdsCheckpoints(d);
})();

function openTopAdsCheckpoint({ resumeId = '', kind, label, params, items, keyOf, userName }) {
  const d = readTopAdsCheckpoints();
  const prev = resumeId ? d.jobs[resumeId] : null;
  const id = prev ? prev.id : `${kind}_${Date.now().toString(36)}`;
  const cp = prev || { id, kind, label, params, userName, startedAt: new Date().toISOString(), total: items.length, doneKeys: [] };
  cp.running = true;
  cp.updatedAt = new Date().toISOString();
  d.jobs[id] = cp;
  writeTopAdsCheckpoints(d);
  const done = new Set(cp.doneKeys || []);
  return {
    id,
    pending: items.filter(it => !done.has(keyOf(it))),
    markDone(it) {
      const k = keyOf(it);
      if (done.has(k)) return;
      done.add(k);
      const dd = readTopAdsCheckpoints();
      if (!dd.jobs[id]) return;
      dd.jobs[id].doneKeys = Array.from(done);
      dd.jobs[id].updatedAt = new Date().toISOString();
      writeTopAdsCheckpoints(dd);
    },
    finish(stopped) {
      const dd = readTopAdsCheckpoints();
      if (!dd.jobs[id]) return;
      if (done.size >= cp.total) delete dd.jobs[id];
      else { dd.jobs[id].running = false; dd.jobs[id].stopped = !!stopped; }
      writeTopAdsCheckpoints(dd);
    }
  };
}

async function runAccountsOneByOne(accts, byAcct, { jobId, concurrency = 2, lockInfo, onProgress, onGiveUp, checkpoint = null }, workerFn) {
  const say = msg => { try { onProgress(msg); } catch {} };
  const onItemDone = checkpoint ? (it => checkpoint.markDone(it)) : null;
  try {
  await runAccountQueue({
    accts,
    itemsByAcct: byAcct,
    jobId,
    concurrency,
    lockInfo,
    shouldStop: () => isJobStopped(jobId),
    say,
    onGiveUp
  }, async (acct, items, ctx) => {
    const mediaBefore = { ...XMEDIA_STATS };
    if (onItemDone) {
      const md = ctx.markDone;
      ctx.markDone = it => { md(it); try { onItemDone(it); } catch {} };
    }
    try {
      await workerFn(acct, items, ctx);
    } finally {
      const reused = XMEDIA_STATS.reused - mediaBefore.reused;
      const uploaded = XMEDIA_STATS.uploaded - mediaBefore.uploaded;
      if (reused || uploaded) say(`${acct.name} media: ${reused} reused, ${uploaded} uploaded`);
    }
  });
  } finally {
    if (checkpoint) checkpoint.finish(isJobStopped(jobId));
  }
}

async function lookupAdSetsByIds(ids = []) {
  const cleanIds = Array.from(new Set((Array.isArray(ids) ? ids : []).map(x => String(x || '').trim()).filter(x => /^\d{6,}$/.test(x)))).slice(0, 40);
  if (!cleanIds.length) return [];
  const st = loadStore();
  const allAccts = Object.values(st.accounts || {}).filter(a => a && a.token && a.id);
  const byToken = [];
  const seenTok = new Set();
  for (const a of allAccts) {
    if (!seenTok.has(a.token)) {
      seenTok.add(a.token);
      byToken.push(a);
    }
  }
  const [atOffers, mtOffers] = await Promise.all([
    getRootsForProduct('AT').catch(() => []),
    getRootsForProduct('MT').catch(() => [])
  ]);
  const offersByProduct = { AT: atOffers, MT: mtOffers };
  const fields = 'id,name,account_id,effective_status,campaign{id,name,effective_status},ads.limit(100){id,name,effective_status}';

  const results = await runBoundedPool(cleanIds, 6, async asid => {
    // Race unique tokens concurrently; first non-error response with .id wins
    const probed = await Promise.all(byToken.map(a =>
      metaRequest(`/${asid}?fields=${encodeURIComponent(fields)}`, 'GET', null, a.token, 0, { accountName: a.name }).catch(() => null)
    ));
    const hit = probed.find(r => r && r.id && !r.error);
    if (!hit) return null;
    const rawActId = String(hit.account_id || '').replace(/^act_/i, '');
    const matchedAcct = allAccts.find(a => String(a.id || '').replace(/^act_/i, '') === rawActId)
      || byToken.find((a, idx) => probed[idx] === hit)
      || allAccts[0];
    const camp = hit.campaign || {};
    const campName = camp.name || '';
    const parsed = parseAdSetFlexible(hit.name || '', campName, offersByProduct);
    const adsData = (hit.ads && Array.isArray(hit.ads.data)) ? hit.ads.data : [];
    const activeAdsCount = adsData.filter(x => String(x.effective_status || '').toUpperCase() === 'ACTIVE').length;
    return {
      account: matchedAcct ? matchedAcct.name : '',
      adsetId: String(hit.id),
      adsetName: hit.name || String(hit.id),
      effectiveStatus: String(hit.effective_status || ''),
      campaignId: String(camp.id || ''),
      campaignName: campName,
      state: resolveState(campName) || 'Unmapped',
      product: parsed.valid ? parsed.product : (ownProductOfName(hit.name || '') || campaignProduct(campName)),
      offer: parsed.valid ? parsed.offer : '',
      lang: parsed.valid ? parsed.lang : '',
      isActive: String(hit.effective_status || '').toUpperCase() === 'ACTIVE',
      activeAdsCount,
      fromIdLookup: true
    };
  });
  return results.filter(Boolean);
}

async function launchTopAdsIntoTargets({
  sourceAds = [],
  targetMode = 'existing_adset',
  relaunchStyle = 'unpause',
  targets = [],
  allowedAccounts = ['ALL'],
  maxAds = 6,
  maxAdsetsPerCamp = null,
  targetTotalMode = true,
  trimToCap = false,
  matchSameRootLang = true,
  launchStatus = 'ACTIVE',
  partnershipMode = 'Auto',
  userName = 'Team',
  jobId = '',
  resumeId = '',
  onProgress = () => {}
}) {
  const startedAt = Date.now();
  const st = loadStore();
  const allowList = Array.isArray(allowedAccounts) ? allowedAccounts.map(a => String(a || '').trim().toUpperCase()).filter(Boolean) : [];
  const allowAll = !allowList.length || allowList.includes('ALL');
  const allowSet = new Set(allowList);
  const scopedTargets = allowAll ? targets : targets.filter(t => allowSet.has(String(t.account || '').trim().toUpperCase()));
  if (!scopedTargets.length) {
    return { ok: true, results: [], message: `Skipped — no targets in allowed account(s): ${allowList.join(', ') || 'ALL'}` };
  }
  const tKey = t => `${String(t.account || '').toUpperCase()}|${t.adsetId || ''}|${t.campaignId || ''}|${t.templateAdsetId || ''}`;
  const cpt = openTopAdsCheckpoint({
    resumeId, kind: 'top_ads', userName, items: scopedTargets, keyOf: tKey,
    label: `Top Ads → ${scopedTargets.length} target(s)`,
    params: { sourceAds, targetMode, relaunchStyle, targets: scopedTargets, allowedAccounts: allowList, maxAds, maxAdsetsPerCamp, targetTotalMode, trimToCap, matchSameRootLang, launchStatus, partnershipMode }
  });
  if (resumeId) onProgress(`↻ Continuing: ${cpt.pending.length} of ${scopedTargets.length} target(s) left`);
  const byAcct = new Map();
  for (const t of cpt.pending) {
    const aName = String(t.account || '').toUpperCase();
    if (!byAcct.has(aName)) byAcct.set(aName, []);
    byAcct.get(aName).push(t);
  }

  const accts = Array.from(byAcct.keys()).map(k => st.accounts[k]).filter(Boolean);
  const results = [];
  const logEntries = [];

  // Parallel rolling account queue (2 unblocked accounts simultaneously, skips locked/cooldown accounts first & returns cleanly when unlocked)
  await runAccountsOneByOne(accts, byAcct, {
    jobId,
    concurrency: 2,
    lockInfo: (acct, n) => ({ holder: userName, task: 'Top Ads Launch', detail: `${n} target(s)` }),
    onProgress,
    checkpoint: cpt,
    onGiveUp: (acct, list, reason) => {
      for (const t of list) results.push({ targetId: t.adsetId || t.campaignId, targetName: t.adsetName || t.campaignName, account: acct.name, ok: false, message: reason });
    }
  }, async (acct, tList, ctx) => {
    try {
      const shouldStop = () => isJobStopped(jobId);
      const uploadCache = new Map();
      await runBoundedPool(tList, 4, async t => {
        if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
        if (ctx.shouldPark()) return; // API limit: left for when the queue comes back to this account
        try {
          if (targetMode === 'relaunch_in_same_adset') {
            const adsForHere = sourceAds.filter(a => String(a.adsetId || '') === String(t.adsetId || ''));
            const style = t.relaunchStyle || relaunchStyle || 'unpause';
            if (!adsForHere.length) throw new Error('No winning ads matched for this ad set.');
            let doneHere = 0;
            const errs = [];
            await runBoundedPool(adsForHere, 4, async ad => {
              if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
              try {
                if (style === 'fresh_copy') {
                  if (!ad.creativeId) throw new Error('Missing creative ID to relaunch.');
                  const newName = `${String(ad.adName || 'Ad').replace(/\s*\(TopRelaunch\)$/i, '')} (TopRelaunch)`;
                  const acctPartnerOn = getAccountPartnerState(acct) === 'on';
                  const wantSponsor = acctPartnerOn ? (acct.partnerSponsor || process.env.DEFAULT_SPONSOR_PAGE || null) : null;
                  const adProd = String(ad.product || productOfName(ad.adName) || 'AT').toUpperCase();
                  const effectiveCrId = await ensureCreativePartnership(acct, ad.creativeId, newName, wantSponsor, shouldStop, undefined, adProd);
                  let payload = { name: newName, adset_id: t.adsetId, creative: JSON.stringify({ creative_id: effectiveCrId }), status: 'ACTIVE' };
                  let res = await metaRequest(`/${acct.id}/ads`, 'POST', payload, acct.token, 2, { accountName: acct.name, shouldStop });
                  if (res && res.error && /1359036|too many adgroups/i.test(parseMetaError(res))) {
                    await freeAccountQuotaWithLock(acct, 10);
                    res = await metaRequest(`/${acct.id}/ads`, 'POST', payload, acct.token, 1, { accountName: acct.name, shouldStop });
                  }
                  if (res && res.error && /1487790|2446880|whatsapp|4289001|1443226|1885183|100/i.test(parseMetaError(res))) {
                    const cleanCr = await sanitizeAndRecreateCreative(acct, ad.creativeId, newName, shouldStop, { overrideSponsorPageId: wantSponsor, product: adProd });
                    if (cleanCr) {
                      res = await metaRequest(`/${acct.id}/ads`, 'POST', { ...payload, creative: JSON.stringify({ creative_id: cleanCr }) }, acct.token, 1, { accountName: acct.name, shouldStop });
                    }
                  }
                  if (!res || !res.id) throw new Error(parseMetaError(res));
                } else {
                  await updateAdStatusWithCreativeFallback(acct, ad.adId, 'ACTIVE', ad.adName, shouldStop);
                }
                doneHere++;
              } catch (err) {
                errs.push(`${ad.adName}: ${err.message}`);
              }
            });
            if (doneHere === 0) throw new Error(errs[0] || 'Failed relaunching ads inside ad set');
            const msg = style === 'fresh_copy'
              ? `Relaunched ${doneHere}/${adsForHere.length} fresh Top Ad copy(s) inside "${t.adsetName || t.adsetId}"`
              : `Reactivated ${doneHere}/${adsForHere.length} paused Top Ad(s) inside "${t.adsetName || t.adsetId}"`;
            results.push({ targetId: t.adsetId, targetName: t.adsetName || t.adsetId, account: acct.name, ok: true, message: msg });
            logEntries.push({ account: acct.name, action: 'TOP ADS SAME ADSET', ok: true, target: t.adsetName || t.adsetId, targetId: t.adsetId, result: msg });
          } else if (targetMode === 'new_adset') {
            let newName = String(t.newAdsetName || `${sourceAds[0]?.product || 'AT'} ${sourceAds[0]?.offer || 'TopAds'} ${sourceAds[0]?.lang || ''} TopAds`).trim();
            const templateAdsetId = t.templateAdsetId || t.adsetId;
            if (!templateAdsetId) throw new Error('Missing template Ad Set ID inside target campaign.');
            const tmplIdn = t.campaignName ? null : await adsetIdentity(acct, templateAdsetId, shouldStop);
            const campName = t.campaignName || (tmplIdn && tmplIdn.campaignName) || '';
            const campId = String(t.campaignId || (tmplIdn && tmplIdn.campaignId) || '');
            const campProduct = campaignProduct(campName);
            const campState = resolveState(campName) || 'Unmapped';
            const allStates = resolveAllStates(campName);
            const offersByProduct = await getOffersByProductCached();
            const existingRL = new Set();
            const scannedLangs = [];
            const seenScanLangs = new Set();
            if (campId) {
              const childAs = [];
              const stF = encodeURIComponent(JSON.stringify(['ACTIVE', 'PAUSED', 'CAMPAIGN_PAUSED', 'ADSET_PAUSED', 'IN_PROCESS', 'PENDING_REVIEW', 'PREAPPROVED', 'WITH_ISSUES']));
              await fetchAllMeta(
                `/${campId}/adsets?fields=id,name,effective_status&effective_status=${stF}&limit=200`,
                acct.token,
                ch => childAs.push(ch),
                { accountName: acct.name, shouldStop }
              ).catch(() => null);
              const liveChildAsCount = childAs.filter(ch => ['ACTIVE', 'IN_PROCESS', 'PENDING_REVIEW', 'PREAPPROVED', 'WITH_ISSUES'].includes(String(ch.effective_status || '').toUpperCase())).length;
              const campCap = Number(maxAdsetsPerCamp) > 0 ? Math.max(1, Math.round(Number(maxAdsetsPerCamp))) : 0;
              if (campCap > 0 && liveChildAsCount >= campCap) {
                const msg = `Skipped — "${campName || campId}" already has ${liveChildAsCount}/${campCap} active ad set(s)`;
                results.push({ targetId: campId || templateAdsetId, targetName: campName || templateAdsetId, account: acct.name, ok: true, message: msg });
                ctx.markDone(t);
                return;
              }
              for (const ch of childAs) {
                const parsed = parseAdSetFlexible(ch.name, campName, offersByProduct);
                if (parsed.valid) {
                  const cl = langOrHindi(parsed.lang);
                  if (!seenScanLangs.has(cl.toLowerCase())) { seenScanLangs.add(cl.toLowerCase()); scannedLangs.push(cl); }
                  if (parsed.offer && parsed.lang) {
                    const rl = makeRootLangKey(parsed.product, parsed.offer, parsed.lang);
                    if (rl) existingRL.add(rl);
                  }
                }
              }
            }
            // Rank eligible ads top-to-bottom by Sales + CPT and enforce product + campaign/state language rule
            const eligible = sourceAds
              .filter(a => { const x = adIdentity(a); return x.product === campProduct && isLangAllowedForCampaign({ lang: x.lang, campaignName: campName, state: campState, allStates, scannedLangs }); })
              .slice()
              .sort((a, b) => comparePerf(a.sales, a.cpt, b.sales, b.cpt, 250));
            if (!eligible.length) {
              const msg = `Skipped — none of the selected ads fit ${campProduct} campaign "${campName || campId}" (${scannedLangs.length ? `scanned: ${scannedLangs.join(', ')}` : campState}): different product or language not used there.`;
              results.push({ targetId: campId || templateAdsetId, targetName: campName || templateAdsetId, account: acct.name, ok: true, message: msg });
              ctx.markDone(t);
              return;
            }
            // Pick highest-ranked Root/Lang group not already in this campaign (#1 first, else #2, #3...)
            let nameAd = null;
            for (const cand of eligible) {
              const cIdn = adIdentity(cand);
              const rl = makeRootLangKey(campProduct, cIdn.offer, cIdn.lang);
              if (rl && existingRL.has(rl)) continue;
              nameAd = cand;
              break;
            }
            if (!nameAd) {
              const msg = `Skipped — campaign "${campName || campId}" already has all selected Root/Lang ad set(s)`;
              results.push({ targetId: campId || templateAdsetId, targetName: campName || templateAdsetId, account: acct.name, ok: true, message: msg });
              ctx.markDone(t);
              return;
            }
            const nameIdn = adIdentity(nameAd);
            const matchedRootAds = eligible.filter(a => {
              const x = adIdentity(a);
              return sameRoot(x.offer, nameIdn.offer) && sameLang(x.lang, nameIdn.lang);
            });
            const autoName = `${campProduct} ${nameIdn.offer || 'TopAds'} ${nameIdn.lang} TopAds`.replace(/\s+/g, ' ').trim();
            const custom = String(t.newAdsetName || '').trim();
            // A custom name must still carry the root + language, otherwise the guard can't match the ads to it
            newName = custom && sameRoot(parseAdSetFlexible(custom, campName, offersByProduct).offer, nameIdn.offer) ? custom : (custom ? `${autoName} ${custom}` : autoName);
            const newAdsetId = await copyEmptyAdset(acct, templateAdsetId, newName, t.budgetRs || null, shouldStop, { bidRs: t.bidRs || null });
            const out = await deployTopAdsIntoAdSet({
              tgtAcct: acct,
              targetAdsetId: newAdsetId,
              sourceAds: matchedRootAds,
              targetProduct: campProduct,
              allAccountsMap: st.accounts,
              partnershipMode,
              launchStatus: 'ACTIVE',
              maxAds,
              targetTotalMode: false,
              existingSignatures: makeEmptySigBucket(),
              uploadCache,
              shouldStop
            });
            if (out.created === 0) {
              await rollbackEmptyAdSet(acct, newAdsetId);
              throw new Error(out.errors[0] || out.message || '0 ads created in new ad set');
            }
            if (launchStatus === 'ACTIVE') {
              await metaRequest(`/${newAdsetId}`, 'POST', { status: 'ACTIVE' }, acct.token, 1, { accountName: acct.name, shouldStop });
            }
            recordPush({ adsetId: newAdsetId, account: acct.name, name: newName, kind: 'Top Ads (new ad set)', product: campProduct || (nameAd && nameAd.product) || '', offer: nameAd && nameAd.offer, lang: nameAd && nameAd.lang, campaignName: t.campaignName, source: `${out.created} top ads`, user: userName });
            const msg = `Created "${newName}" (${out.created} top ads${out.skippedDup ? `, ${out.skippedDup} dup skipped` : ''})`;
            results.push({ targetId: newAdsetId, targetName: newName, account: acct.name, ok: true, message: msg });
            logEntries.push({ account: acct.name, action: 'TOP ADS NEW ADSET', ok: true, target: newName, targetId: newAdsetId, result: msg });
          } else {
            // Root + language match is ALWAYS on (final check happens again inside deployTopAdsIntoAdSet)
            const adsForTarget = t.offer
              ? sourceAds.filter(a => { const x = adIdentity(a); return sameRoot(x.offer, t.offer) && sameLang(x.lang, t.lang); })
              : sourceAds;
            if (!adsForTarget.length) {
              results.push({ targetId: t.adsetId, targetName: t.adsetName || t.adsetId, account: acct.name, ok: true, message: `Skipped — 0 selected ads matched ${t.product}/${t.offer}/${t.lang}` });
              ctx.markDone(t);
              return;
            }
            // Always check live ads in target ad set so cached scans never push duplicates again
            const out = await deployTopAdsIntoAdSet({
              tgtAcct: acct,
              targetAdsetId: t.adsetId,
              sourceAds: adsForTarget,
              targetProduct: productOfName(t.adsetName, t.campaignName) || productOfName(t.product),
              allAccountsMap: st.accounts,
              partnershipMode,
              launchStatus,
              maxAds,
              targetTotalMode,
              trimToCap,
              existingSignatures: null,
              preIdentity: null,
              uploadCache,
              shouldStop
            });
            if (out.created === 0 && !out.pausedExtras && !out.skippedDup && !out.atCap && !out.skippedProduct && !out.skippedMismatch) {
              throw new Error(out.errors[0] || out.message || 'No ads created');
            }
            const msg = (out.created > 0 || out.pausedExtras > 0)
              ? `${out.created > 0 ? `Pushed ${out.created} best missing ad(s)` : 'All Top Ads present'}${out.pausedExtras ? ` · Paused ${out.pausedExtras} extra ad(s)` : ''} (target ${maxAds} active)${out.skippedDup ? `, ${out.skippedDup} dup skipped` : ''}${out.skippedProduct ? `, ${out.skippedProduct} other-product ad(s) blocked` : ''}${out.skippedMismatch ? `, ${out.skippedMismatch} blocked (${out.mismatchWhy})` : ''}`
              : (out.message || `Skipped — all ${out.skippedDup} ad(s) already exist in ad set`);
            results.push({ targetId: t.adsetId, targetName: t.adsetName || t.adsetId, account: acct.name, ok: true, message: msg });
            logEntries.push({ account: acct.name, action: 'TOP ADS PUSH', ok: true, target: t.adsetName || t.adsetId, targetId: t.adsetId, result: msg });
          }
          onProgress(`${acct.name}: finished ${t.adsetName || t.campaignName}`);
          ctx.markDone(t);
        } catch (e) {
          if (ctx.parkOnLimitError(e)) return;
          ctx.markDone(t);
          results.push({ targetId: t.adsetId || t.campaignId, targetName: t.adsetName || t.campaignName, account: acct.name, ok: false, message: e.message });
          logEntries.push({ account: acct.name, action: 'TOP ADS', ok: false, target: t.adsetName || t.campaignName, targetId: t.adsetId || t.campaignId, result: 'FAILED', error: e.message });
        }
      });
      appendTeamActivity({ user: userName, module: 'Top Ads', account: acct.name, summary: `Deployed Top Ads to ${tList.length} target(s)` });
    } finally {
      releaseAccountLock(acct.name, jobId);
    }
  });

  recordAutomationRun({
    module: 'analyzer',
    moduleLabel: 'Top Ads',
    source: `manual:${userName}`,
    elapsedSec: Math.round((Date.now() - startedAt) / 1000),
    entries: logEntries
  });

  return { ok: true, results };
}

function isAdSetRoasMode(asObj) {
  if (!asObj || typeof asObj !== 'object') return false;
  const g = String(asObj.optimization_goal || '').toUpperCase();
  const s = String(asObj.bid_strategy || '').toUpperCase();
  let bc = asObj.bid_constraints;
  if (typeof bc === 'string') {
    try { bc = JSON.parse(bc); } catch { bc = null; }
  }
  const hasFloor = !!(bc && typeof bc === 'object' && Number(bc.roas_average_floor || 0) > 0);
  return g === 'VALUE' || g === 'ADVERTISER_SILOED_VALUE' || s === 'LOWEST_COST_WITH_MIN_ROAS' || hasFloor;
}

function resolveCampaignGoalMode(camp = {}, children = []) {
  const valid = (Array.isArray(children) ? children : []).filter(x => {
    const eff = String((x && x.effective_status) || '').toUpperCase();
    return eff !== 'DELETED' && eff !== 'ARCHIVED';
  });
  const active = valid.filter(x => String(x.effective_status || '').toUpperCase() === 'ACTIVE');
  const pool = active.length ? active : valid;
  let roasCnt = 0;
  let nonRoasCnt = 0;
  for (const ch of pool) {
    if (isAdSetRoasMode(ch)) roasCnt++;
    else nonRoasCnt++;
  }
  const campStrat = String(camp.bid_strategy || camp.bidStrategy || '').toUpperCase();
  const campName = String(camp.name || camp.campaignName || '');
  const roasPct = pool.length > 0 ? (roasCnt / pool.length) : 0;
  let targetIsRoas = false;
  if (pool.length > 0) {
    // >=50% (including 50/50 split) -> ROAS; <50% -> Cost Cap
    targetIsRoas = roasPct >= 0.5;
  } else {
    targetIsRoas = campStrat === 'LOWEST_COST_WITH_MIN_ROAS' || /\broas\b/i.test(campName);
  }
  const sampleAs = targetIsRoas
    ? (pool.find(isAdSetRoasMode) || active[0] || valid[0] || null)
    : (pool.find(ch => !isAdSetRoasMode(ch)) || active[0] || valid[0] || null);
  return { targetIsRoas, sampleAs, roasCnt, nonRoasCnt, roasPct };
}

function pickModeMedianValue(allValues = [], activeValues = []) {
  const nums = (Array.isArray(allValues) ? allValues : [])
    .map(Number)
    .filter(v => Number.isFinite(v) && v > 0);
  if (!nums.length) return 0;

  const freqAll = new Map();
  for (const v of nums) freqAll.set(v, (freqAll.get(v) || 0) + 1);

  const freqAct = new Map();
  for (const v of (Array.isArray(activeValues) ? activeValues : [])) {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) freqAct.set(n, (freqAct.get(n) || 0) + 1);
  }

  let maxFreq = 0;
  for (const c of freqAll.values()) if (c > maxFreq) maxFreq = c;
  let tiedModes = Array.from(freqAll.entries())
    .filter(([, c]) => c === maxFreq)
    .map(([v]) => v);

  if (tiedModes.length > 1 && freqAct.size) {
    let maxAct = -1;
    for (const v of tiedModes) maxAct = Math.max(maxAct, freqAct.get(v) || 0);
    const actFiltered = tiedModes.filter(v => (freqAct.get(v) || 0) === maxAct);
    if (actFiltered.length) tiedModes = actFiltered;
  }

  // Pick the unique mode, or the median among tied modes / unique values (ignoring top & bottom extremes)
  tiedModes.sort((a, b) => a - b);
  return tiedModes[Math.floor((tiedModes.length - 1) / 2)];
}

function classifyAdsetMetaRow(ch = {}, campObj = {}) {
  let bc = ch && ch.bid_constraints;
  if (typeof bc === 'string') {
    try { bc = JSON.parse(bc); } catch { bc = null; }
  }
  const roasRaw = bc && typeof bc === 'object'
    ? (bc.roas_average_floor != null ? bc.roas_average_floor : bc.roasAverageFloor)
    : 0;
  const roasFloor = Number(roasRaw) > 0 ? Number((Number(roasRaw) / 10000).toFixed(4)) : 0;
  const rawStrat = String((ch && ch.bid_strategy) || (campObj && campObj.bid_strategy) || '').toUpperCase();
  const rawOptGoal = String((ch && ch.optimization_goal) || '').toUpperCase();
  const isRoas = rawOptGoal === 'VALUE' || rawOptGoal === 'ADVERTISER_SILOED_VALUE' || rawStrat === 'LOWEST_COST_WITH_MIN_ROAS' || roasFloor > 0;
  const bidRs = ch && Number(ch.bid_amount) > 0 ? Number((Number(ch.bid_amount) / 100).toFixed(2)) : 0;
  const budgetRs = ch && ch.daily_budget ? Math.round(parseInt(ch.daily_budget, 10) / 100) : 0;

  let strategy = 'Highest Volume';
  if (isRoas) strategy = 'ROAS';
  else if (rawStrat === 'LOWEST_COST_WITH_BID_CAP' && bidRs > 0) strategy = 'Bid Cap';
  else if ((rawStrat === 'COST_CAP' || bidRs > 0) && rawStrat !== 'LOWEST_COST_WITHOUT_CAP') strategy = 'Cost Cap';

  return { strategy, budgetRs, bidRs, roasFloor, isActive: String(ch.effective_status || '').toUpperCase() === 'ACTIVE' };
}

function extractAdsetBudgetAndBidMeta(campObj = {}, activeChild = null, childrenList = []) {
  const rawPool = Array.isArray(childrenList) && childrenList.length
    ? childrenList.filter(Boolean)
    : (activeChild ? [activeChild] : []);
  const nonDeleted = rawPool.filter(ch => !/^(DELETED|ARCHIVED)$/i.test(String(ch.effective_status || '')));
  const pool = nonDeleted.length ? nonDeleted : rawPool;
  const classified = pool.map(ch => classifyAdsetMetaRow(ch, campObj));
  const activeClassified = classified.filter(x => x.isActive);

  const isCbo = !!(campObj && campObj.daily_budget);
  const sampleBudgetRs = pickModeMedianValue(
    classified.map(x => x.budgetRs),
    activeClassified.map(x => x.budgetRs)
  );
  const budgetRs = campObj && campObj.daily_budget
    ? Math.round(parseInt(campObj.daily_budget, 10) / 100)
    : sampleBudgetRs;

  // Mode of Bid Strategy across all ad sets in campaign (tie-break by active ad sets, then ROAS > Cost Cap > Bid Cap > Highest Volume)
  const stratFreqAll = new Map();
  const stratFreqAct = new Map();
  for (const x of classified) stratFreqAll.set(x.strategy, (stratFreqAll.get(x.strategy) || 0) + 1);
  for (const x of activeClassified) stratFreqAct.set(x.strategy, (stratFreqAct.get(x.strategy) || 0) + 1);

  let sampleBidStrategy = '';
  if (stratFreqAll.size) {
    let maxStratCnt = 0;
    for (const c of stratFreqAll.values()) if (c > maxStratCnt) maxStratCnt = c;
    let topStrats = Array.from(stratFreqAll.entries()).filter(([, c]) => c === maxStratCnt).map(([s]) => s);
    if (topStrats.length > 1 && stratFreqAct.size) {
      let maxAct = -1;
      for (const s of topStrats) maxAct = Math.max(maxAct, stratFreqAct.get(s) || 0);
      const actStrats = topStrats.filter(s => (stratFreqAct.get(s) || 0) === maxAct);
      if (actStrats.length) topStrats = actStrats;
    }
    const prio = ['ROAS', 'Cost Cap', 'Bid Cap', 'Highest Volume'];
    topStrats.sort((a, b) => prio.indexOf(a) - prio.indexOf(b));
    sampleBidStrategy = topStrats[0];
  } else {
    const cStrat = String((campObj && campObj.bid_strategy) || '').toUpperCase();
    sampleBidStrategy = cStrat === 'LOWEST_COST_WITH_MIN_ROAS'
      ? 'ROAS'
      : (cStrat === 'LOWEST_COST_WITH_BID_CAP' ? 'Bid Cap' : (cStrat === 'COST_CAP' ? 'Cost Cap' : 'Highest Volume'));
  }

  const stratPool = classified.filter(x => x.strategy === sampleBidStrategy);
  const stratActPool = activeClassified.filter(x => x.strategy === sampleBidStrategy);
  const sampleGoal = sampleBidStrategy === 'ROAS' ? 'ROAS' : 'CPT';
  const sampleMinRoas = sampleBidStrategy === 'ROAS'
    ? pickModeMedianValue(stratPool.map(x => x.roasFloor), stratActPool.map(x => x.roasFloor))
    : 0;
  const sampleBidRs = (sampleBidStrategy === 'Cost Cap' || sampleBidStrategy === 'Bid Cap')
    ? pickModeMedianValue(stratPool.map(x => x.bidRs), stratActPool.map(x => x.bidRs))
    : 0;

  return {
    isCbo,
    budgetRs,
    sampleBudgetRs,
    sampleBidStrategy,
    sampleBidRs,
    sampleMinRoas,
    sampleGoal
  };
}

async function fetchExistingCampaigns({ accounts = ['ALL'], includePaused = false, includeTargeting = true } = {}) {
  const targetAccts = resolveAccounts(accounts);
  const campaigns = [];
  const errors = [];
  const rateLimitedAccounts = [];
  const campStatuses = includePaused ? ['ACTIVE', 'PAUSED'] : ['ACTIVE'];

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
      const cFilter = encodeURIComponent(JSON.stringify([{ field: 'effective_status', operator: 'IN', value: campStatuses }]));
      const cBaseFields = 'id,name,status,effective_status,daily_budget,bid_strategy,objective,created_time';
      const cFieldsNested = `${cBaseFields},adsets.limit(200){id,name,effective_status,daily_budget,optimization_goal,bid_strategy,bid_amount,bid_constraints}`;
      const cUrlNested = `/${acct.id}/campaigns?fields=${encodeURIComponent(cFieldsNested)}&filtering=${cFilter}&limit=50`;
      const cUrlPlain = `/${acct.id}/campaigns?fields=${encodeURIComponent(cBaseFields)}&filtering=${cFilter}&limit=100`;

      const rawCamps = [];
      const adsetsByCamp = new Map();
      let gotNestedAdsets = false;
      let anyNestedTruncated = false;

      try {
        await fetchAllMeta(cUrlNested, acct.token, c => {
          if (!c || !c.id) return;
          rawCamps.push(c);
          const nested = (c.adsets && Array.isArray(c.adsets.data)) ? c.adsets.data : [];
          if (c.adsets && c.adsets.paging && c.adsets.paging.next) anyNestedTruncated = true;
          if (nested.length) {
            gotNestedAdsets = true;
            adsetsByCamp.set(String(c.id), nested.map(a => ({ ...a, campaign_id: String(c.id) })));
          }
        }, { accountName: acct.name, maxPages: 25, failFastOnCooldown: true });
      } catch (nestedErr) {
        if (/reduce the amount of data/i.test(nestedErr.message || '')) {
          rawCamps.length = 0;
          adsetsByCamp.clear();
          anyNestedTruncated = true;
          await fetchAllMeta(cUrlPlain, acct.token, c => {
            if (c && c.id) rawCamps.push(c);
          }, { accountName: acct.name, maxPages: 15, failFastOnCooldown: true });
        } else {
          throw nestedErr;
        }
      }

      if (rawCamps.length && (!gotNestedAdsets || anyNestedTruncated || includeTargeting)) {
        const asStatuses = includePaused ? ['ACTIVE', 'PAUSED', 'CAMPAIGN_PAUSED', 'ADSET_PAUSED'] : ['ACTIVE', 'PAUSED'];
        const asFilter = encodeURIComponent(JSON.stringify([{ field: 'effective_status', operator: 'IN', value: asStatuses }]));
        const asFields = includeTargeting
          ? 'id,name,campaign_id,effective_status,targeting,attribution_spec,bid_strategy,bid_amount,bid_constraints,optimization_goal,daily_budget'
          : 'id,name,campaign_id,effective_status,daily_budget,optimization_goal,bid_strategy,bid_constraints';
        const asUrl = `/${acct.id}/adsets?fields=${encodeURIComponent(asFields)}&filtering=${asFilter}&limit=${includeTargeting ? 50 : 100}`;
        const detailedByCamp = new Map();
        try {
          await fetchAllMeta(asUrl, acct.token, as => {
            if (!as || !as.campaign_id) return;
            const cid = String(as.campaign_id);
            if (!detailedByCamp.has(cid)) detailedByCamp.set(cid, []);
            detailedByCamp.get(cid).push(as);
          }, { accountName: acct.name, maxPages: 20, failFastOnCooldown: true });
          for (const [cid, list] of detailedByCamp.entries()) {
            adsetsByCamp.set(cid, list);
          }
        } catch (asErr) {
          if (asErr.isApiLimit || /API_LIMIT_REACHED/i.test(asErr.message || '')) {
            // Keep fetched campaigns even if detailed adset edge hit rate limit
          } else if (!gotNestedAdsets && !/reduce the amount of data/i.test(asErr.message || '')) {
            errors.push(`${acct.name} adsets: ${asErr.message}`);
          }
        }
      }

      const [offersAT, offersMT] = await Promise.all([
        getRootsForProduct('AT').catch(() => []),
        getRootsForProduct('MT').catch(() => [])
      ]);
      const offersByProduct = { AT: offersAT, MT: offersMT };

      for (const c of rawCamps) {
        const cid = String(c.id);
        const children = adsetsByCamp.get(cid) || [];
        const activeChildren = children.filter(x => ['ACTIVE', 'IN_PROCESS', 'PENDING_REVIEW', 'PREAPPROVED', 'WITH_ISSUES'].includes(String(x.effective_status || '').toUpperCase()));
        const activeChild = activeChildren[0] || children[0] || null;
        const { targetIsRoas: campIsRoas } = resolveCampaignGoalMode(c, children);
        const parsedState = resolveState(c.name) || 'Unmapped';
        const allStates = resolveAllStates(c.name);
        const rootLangKeys = new Set();
        const existingLangs = [];
        const seenLangs = new Set();
        children.forEach(ch => {
          const eff = String(ch.effective_status || '').toUpperCase();
          if (eff === 'DELETED' || eff === 'ARCHIVED') return;
          const parsed = parseAdSetFlexible(ch.name, c.name, offersByProduct);
          if (parsed.valid) {
            const cl = langOrHindi(parsed.lang);
            if (!seenLangs.has(cl.toLowerCase())) { seenLangs.add(cl.toLowerCase()); existingLangs.push(cl); }
            if (parsed.offer && parsed.lang) {
              const rl = makeRootLangKey(parsed.product, parsed.offer, parsed.lang);
              if (rl) rootLangKeys.add(rl);
            }
          }
        });
        const budgetBidMeta = extractAdsetBudgetAndBidMeta(c, activeChild, children);
        campaigns.push({
          uid: `ecamp_${acct.name}_${cid}`,
          account: acct.name,
          campaignId: cid,
          campaignName: c.name || cid,
          createdTime: c.created_time || '',
          state: parsedState,
          allStates,
          existingLangs,
          status: c.effective_status || c.status || 'UNKNOWN',
          isCbo: budgetBidMeta.isCbo,
          isRoas: campIsRoas || budgetBidMeta.sampleGoal === 'ROAS',
          bidStrategy: c.bid_strategy || '',
          budgetRs: budgetBidMeta.budgetRs,
          sampleBudgetRs: budgetBidMeta.sampleBudgetRs,
          sampleBidStrategy: budgetBidMeta.sampleBidStrategy,
          sampleBidRs: budgetBidMeta.sampleBidRs,
          sampleMinRoas: budgetBidMeta.sampleMinRoas,
          sampleGoal: budgetBidMeta.sampleGoal,
          adsetCount: children.length,
          activeAdsetCount: activeChildren.length,
          existingRootLangKeys: Array.from(rootLangKeys),
          sampleAdsetId: activeChild ? String(activeChild.id) : '',
          sampleAdsetName: activeChild ? activeChild.name : '',
          sampleTargeting: (activeChild && activeChild.targeting) || null
        });
      }
    } catch (e) {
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
  }, 5);

  // Series order MA1..MA4 -> FA1..FA5
  const acctRank = name => {
    const m = String(name || '').trim().toUpperCase().match(/^(MA|FA)(\d+)$/);
    if (m) return { g: m[1] === 'MA' ? 0 : 1, n: parseInt(m[2], 10) };
    return { g: 2, n: 9999 };
  };
  campaigns.sort((a, b) => {
    const ra = acctRank(a.account);
    const rb = acctRank(b.account);
    return (ra.g - rb.g) || (ra.n - rb.n) || a.campaignName.localeCompare(b.campaignName);
  });

  return { ok: true, campaigns, errors, rateLimitedAccounts };
}

async function launchAdSetsIntoCampaigns({
  targets = [],
  adsets = [],
  template = {},
  userName = 'Team',
  jobId = '',
  onProgress = () => {}
}) {
  const st = loadStore();
  const byAcct = new Map();
  for (const t of targets) {
    const aName = String(t.account || t.accountName || '').toUpperCase();
    if (!byAcct.has(aName)) byAcct.set(aName, []);
    byAcct.get(aName).push(t);
  }

  const accts = Array.from(byAcct.keys()).map(k => st.accounts[k]).filter(Boolean);
  const results = [];

  // 2 unblocked accounts simultaneously + skip locked/cooldown accounts first & return when unlocked
  await runAccountQueue({
    accts,
    itemsByAcct: byAcct,
    jobId,
    concurrency: 2,
    lockInfo: (acct, n) => ({ holder: userName, task: 'Ad Set Launch', detail: `${n} camp(s) × ${adsets.length} ad set(s)` }),
    shouldStop: () => isJobStopped(jobId),
    say: msg => { try { onProgress(msg); } catch {} },
    onGiveUp: (acct, remCamps, reason) => {
      for (const c of remCamps) {
        results.push({ account: acct.name, campaignId: c.campaignId, campaignName: c.campaignName, ok: false, message: reason });
      }
    }
  }, async (acct, camps, ctx) => {
    const shouldStop = () => isJobStopped(jobId);
    const uploadCache = new Map();

    // Pre-resolve media once per adset template row
    const preparedTemplates = await Promise.all(adsets.map(async (as, aIdx) => {
      const driveAdNumbers = parseAdNumbersList(as.driveAdNumbers || as.driveAdNumbersText || '');
      const rawAdsCount = Math.max(1, Math.min(50, parseInt(as.adsCount, 10) || 6));
      const spec = {
        product: String(as.product || template.product || 'AT').toUpperCase(),
        offer: String(as.offer || '').trim(),
        lang: String(as.lang || '').trim(),
        adsCount: driveAdNumbers.length ? Math.min(50, driveAdNumbers.length) : rawAdsCount,
        driveStartNum: driveAdNumbers.length ? driveAdNumbers[0] : (parseInt(as.driveStartNum, 10) || 1),
        driveAdNumbers,
        mediaSource: as.mediaSource || 'drive',
        multiLangMode: as.multiLangMode || 'auto',
        localFiles: as.localFiles || [],
        topAdIds: Array.isArray(as.topAdIds) ? as.topAdIds : [],
        maxCpt: parseFloat(as.maxCpt || template.maxCpt || 250) || 250,
        asName: String(as.asName
          || computeAdsetName(as.product || template.product || 'AT', as.offer, as.lang, aIdx + 1))
      };

      if (spec.mediaSource === 'multi_lang') {
        return { spec, topAdsList: null, groups: null, reason: 'PER_CAMPAIGN' };
      }

      if (spec.mediaSource === 'top_ads') {
        let pool = [];
        if (spec.topAdIds.length) {
          const want = new Set(spec.topAdIds.map(String));
          pool = [...(lastTopAdsScan.ads || []), ...(lastTopAdsScan.backupAds || [])].filter(x => want.has(String(x.uid)) || want.has(String(x.adId)));
        } else {
          pool = queryCachedTopAds({ product: spec.product, offer: spec.offer, lang: spec.lang, maxCpt: spec.maxCpt, includeBackups: true });
        }
        const chosen = pool.slice(0, spec.adsCount);
        const needDrive = Math.max(0, (spec.adsCount || 6) - chosen.length);
        let driveGroups = [];
        let driveReason = '';
        let driveWrapResets = [];
        if (needDrive > 0 && spec.offer && spec.lang) {
          try {
            const usedNums = new Set(chosen.map(x => Number(x.num) || adNumberFromName(x.adName)).filter(n => n > 0));
            const drv = await resolveAdSetMediaGroups({ ...spec, mediaSource: 'drive', driveStartNum: 1, adsCount: spec.adsCount }, { acct });
            driveGroups = (drv.groups || []).filter(g => !usedNums.has(Number(g.num)));
            driveWrapResets = drv.wrapResets || [];
            driveReason = drv.reason || '';
          } catch (e) {
            driveReason = e.message || 'Drive lookup failed';
          }
        }
        const okAny = chosen.length > 0 || driveGroups.length > 0;
        return {
          spec,
          topAdsList: chosen,
          driveGroups,
          groups: null,
          wrapResets: driveWrapResets,
          reason: okAny ? 'OK' : `No Top Ads cached (≤ ₹${spec.maxCpt}) or Drive creatives for ${spec.product}/${spec.offer}/${spec.lang}${driveReason ? ` (${driveReason})` : ''}`
        };
      }

      const mediaRes = await resolveAdSetMediaGroups(spec, { acct });
      return { spec, topAdsList: null, groups: mediaRes.groups || [], wrapResets: mediaRes.wrapResets || [], reason: mediaRes.reason || 'OK' };
    }));

    // Fallback custom targeting pre-resolve if user didn't choose Inherit
    let customPreGeo = null;
    let customPreExcludeGeo = null;
    let customPreIG = null;
    if (!template.inheritTargeting) {
      [customPreGeo, customPreExcludeGeo, customPreIG] = await Promise.all([
        resolveGeo(template.state || 'PAN India', acct.token),
        resolveExcludeGeo(template.excludeState, acct.token, template.state || ''),
        template.ig && !/broad|inherit/i.test(template.ig) ? resolveIGTargeting(template.ig, acct.token, acct.id) : Promise.resolve(null)
      ]);
    } else {
      // Inheriting: still honour exclusions, and a picked include location overrides the copied one
      [customPreExcludeGeo, customPreGeo] = await Promise.all([
        resolveExcludeGeo(template.excludeState, acct.token, template.overrideState || ''),
        template.overrideState ? resolveGeo(template.overrideState, acct.token) : Promise.resolve(null)
      ]);
    }

    const multiLangCache = new Map();
    const campBudgetBidCache = new Map();
    await runBoundedPool(camps, 3, async camp => {
      if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
      if (ctx.shouldPark()) return;
      let createdHere = 0;
      let totalAdsHere = 0;
      const campErrs = [];

      // Resolve campaign ad set budget & bid when Copy Budget & Bid from Campaign's existing Ad Set is enabled
      let copiedBudgetBid = null;
      if (template.inheritBudgetBid) {
        if (camp.sampleBidStrategy && (camp.isCbo || Number(camp.sampleBudgetRs || camp.budgetRs) > 0)) {
          copiedBudgetBid = {
            isCbo: !!camp.isCbo,
            sampleBudgetRs: Number(camp.sampleBudgetRs) || Number(camp.budgetRs) || 0,
            budgetRs: Number(camp.budgetRs) || Number(camp.sampleBudgetRs) || 0,
            sampleBidStrategy: camp.sampleBidStrategy,
            sampleBidRs: Number(camp.sampleBidRs) || 0,
            sampleMinRoas: Number(camp.sampleMinRoas) || 0,
            sampleGoal: camp.sampleGoal || (camp.sampleBidStrategy === 'ROAS' ? 'ROAS' : 'CPT')
          };
        } else {
          if (!campBudgetBidCache.has(camp.campaignId)) {
            campBudgetBidCache.set(camp.campaignId, (async () => {
              const [cDetail, asListRes] = await Promise.all([
                metaRequest(`/${camp.campaignId}?fields=id,daily_budget,bid_strategy`, 'GET', null, acct.token, 2, { accountName: acct.name }).catch(() => null),
                metaRequest(`/${camp.campaignId}/adsets?fields=id,effective_status,daily_budget,optimization_goal,bid_strategy,bid_amount,bid_constraints&limit=200`, 'GET', null, acct.token, 2, { accountName: acct.name }).catch(() => null)
              ]);
              const list = (asListRes && Array.isArray(asListRes.data)) ? asListRes.data : [];
              const act = list.find(x => String(x.effective_status || '').toUpperCase() === 'ACTIVE') || list[0] || null;
              return extractAdsetBudgetAndBidMeta(cDetail || { daily_budget: camp.isCbo ? 1 : 0, bid_strategy: camp.bidStrategy }, act, list);
            })());
          }
          copiedBudgetBid = await campBudgetBidCache.get(camp.campaignId);
        }
      }

      for (let aIdx = 0; aIdx < preparedTemplates.length; aIdx++) {
        if (ctx.shouldPark()) break;
        const item = preparedTemplates[aIdx];
        const effCampState = (template.inheritTargeting ? (template.overrideState || camp.state || template.state) : (template.state || camp.state)) || 'PAN India';
        let resolvedGroups = item.groups;
        let resolvedReason = item.reason;
        if (item.spec.mediaSource === 'multi_lang') {
          const mk = `${item.spec.product}|${item.spec.offer}|${effCampState}|${item.spec.driveStartNum}|${item.spec.adsCount}|${item.spec.multiLangMode}|${(item.spec.driveAdNumbers || []).join(',')}`;
          if (!multiLangCache.has(mk)) {
            multiLangCache.set(mk, resolveAdSetMediaGroups({ ...item.spec, state: effCampState }, { acct }));
          }
          const m = await multiLangCache.get(mk);
          resolvedGroups = (m && m.groups) || [];
          resolvedReason = (m && m.reason) || 'No multi-lang creatives found';
        }
        if (item.spec.mediaSource === 'top_ads' && !(item.topAdsList && item.topAdsList.length) && !(item.driveGroups && item.driveGroups.length)) {
          campErrs.push(`${item.spec.asName}: ${resolvedReason}`);
          continue;
        }
        if (item.spec.mediaSource !== 'top_ads' && (!resolvedGroups || !resolvedGroups.length)) {
          campErrs.push(`${item.spec.asName}: ${resolvedReason}`);
          continue;
        }

        const acctOv = (template.accountOverrides && template.accountOverrides[acct.name]) || {};
        let effBudget = acctOv.budget !== undefined ? parseFloat(acctOv.budget) : parseFloat(template.budget);
        let effBid = acctOv.bid !== undefined ? parseFloat(acctOv.bid) : parseFloat(template.bid);
        let effBidStrategy = template.bidStrategy || 'Highest Volume';
        let effGoal = template.goal || (effBidStrategy === 'ROAS' ? 'ROAS' : 'CPT');
        let effMinRoas = effBidStrategy === 'ROAS' ? (effBid > 0 ? effBid : (parseFloat(template.minRoas) || 0)) : 0;

        if (template.inheritBudgetBid && copiedBudgetBid) {
          effBudget = (copiedBudgetBid.sampleBudgetRs > 0 ? copiedBudgetBid.sampleBudgetRs : copiedBudgetBid.budgetRs) || effBudget || camp.budgetRs || 500;
          effBidStrategy = copiedBudgetBid.sampleBidStrategy || effBidStrategy;
          effGoal = copiedBudgetBid.sampleGoal || (effBidStrategy === 'ROAS' ? 'ROAS' : 'CPT');
          effBid = (effBidStrategy === 'Cost Cap' || effBidStrategy === 'Bid Cap') ? (copiedBudgetBid.sampleBidRs || 0) : 0;
          effMinRoas = effBidStrategy === 'ROAS' ? (copiedBudgetBid.sampleMinRoas || 0) : 0;
        }

        const effValueRule = acctOv.valueRule !== undefined ? acctOv.valueRule : (template.valueRule || 'None');
        const effPartnership = acctOv.partnership !== undefined ? acctOv.partnership : (template.partnership || 'CONFIG');
        const explicitUrlOverride = String(acctOv.destUrl || template.destUrl || '').trim();
        const effDestUrl = effectiveDestUrl(acct, explicitUrlOverride, item.spec.product);

        const subSpec = {
          ...item.spec,
          budgetMode: camp.isCbo ? 'CBO' : 'ABO',
          budget: effBudget || camp.budgetRs || 500,
          bidStrategy: effBidStrategy,
          bid: effBid || 0,
          goal: effGoal,
          minRoas: effMinRoas,
          attribution: template.attribution || '7-1-1',
          valueRule: effValueRule || 'None',
          partnership: effPartnership || 'CONFIG',
          placements: template.placements || (template.inheritTargeting ? 'Inherit' : 'Feed + Story + Reels (Dominant)'),
          gender: template.gender || 'ALL',
          ageMin: parseInt(template.ageMin, 10) || 24,
          ageMax: parseInt(template.ageMax, 10) || 64,
          advAudience: 'OFF',
          state: effCampState,
          excludeState: String(template.excludeState || '').trim(),
          ig: template.ig || 'Broad (No IG)',
          destUrl: effDestUrl,
          _explicitDestUrl: explicitUrlOverride,
          _wrapResets: item.wrapResets || [],
          launchStatus: template.launchStatus === 'PAUSED' ? 'PAUSED' : 'ACTIVE',
          _preResolvedGeo: customPreGeo,
          _preResolvedExcludeGeo: customPreExcludeGeo,
          _preResolvedIG: customPreIG,
          _customTargeting: (template.inheritTargeting && camp.sampleTargeting) ? camp.sampleTargeting : null,
          _overrideGeo: (template.inheritTargeting && template.overrideState) ? customPreGeo : null,
          _preResolvedGroups: resolvedGroups,
          _hasVideo: adSetHasVideoMedia([...(item.topAdsList || []), ...(item.driveGroups || resolvedGroups || [])])
        };

        let newAsId = null;
        try {
          onProgress(`${acct.name}: Creating "${subSpec.asName}" in "${camp.campaignName}"...`);
          newAsId = await createAdSet(acct, subSpec, camp.campaignId);
          if (subSpec.mediaSource === 'top_ads') {
            const adsGoal = subSpec.adsCount || 6;
            let topCreated = 0;
            let topErrMsg = '';
            if (item.topAdsList && item.topAdsList.length) {
              const out = await deployTopAdsIntoAdSet({
                tgtAcct: acct,
                targetAdsetId: newAsId,
                sourceAds: item.topAdsList,
                allAccountsMap: st.accounts,
                partnershipMode: subSpec.partnership,
                launchStatus: subSpec.launchStatus,
                maxAds: adsGoal,
                existingSignatures: makeEmptySigBucket(),
                uploadCache,
                shouldStop
              });
              topCreated = out.created || 0;
              if (!topCreated && ((out.errors && out.errors.length) || out.message)) {
                topErrMsg = (out.errors && out.errors[0]) || out.message;
              }
            }
            const needDrive = Math.max(0, adsGoal - topCreated);
            const dg = (item.driveGroups || []).slice(0, needDrive);
            let driveCreated = 0;
            if (dg.length && !shouldStop()) {
              try {
                const drvIds = await createAdsForAdSet(
                  acct,
                  { ...subSpec, mediaSource: 'drive', _preResolvedGroups: dg, adsCount: dg.length },
                  newAsId,
                  m => onProgress(`${acct.name}: ${m}`),
                  shouldStop,
                  uploadCache
                );
                driveCreated = (drvIds || []).length;
              } catch (drvErr) {
                if (/Emergency Stop|STOPPED/i.test(drvErr.message || '')) throw drvErr;
                if (!topCreated) throw new Error(topErrMsg ? `${topErrMsg}; Drive: ${drvErr.message}` : drvErr.message);
              }
            } else if (!topCreated && topErrMsg) {
              throw new Error(topErrMsg);
            }
            if ((topCreated + driveCreated) === 0) throw new Error(topErrMsg || '0 ads created');
            totalAdsHere += (topCreated + driveCreated);
          } else {
            const adIds = await createAdsForAdSet(acct, subSpec, newAsId, m => onProgress(`${acct.name}: ${m}`), shouldStop, uploadCache);
            totalAdsHere += adIds.length;
          }
          createdHere++;
        } catch (e) {
          if (newAsId) await rollbackEmptyAdSet(acct, newAsId).catch(() => {});
          if (ctx.parkOnLimitError(e)) return;
          campErrs.push(`${subSpec.asName}: ${e.message}`);
        }
      }

      if (ctx.shouldPark() && createdHere === 0) return;

      if (createdHere > 0) {
        results.push({
          account: acct.name,
          campaignId: camp.campaignId,
          campaignName: camp.campaignName,
          ok: true,
          message: `Added ${createdHere}/${preparedTemplates.length} Ad Set(s), ${totalAdsHere} Ad(s)${campErrs.length ? ` (${campErrs[0]})` : ''}`
        });
      } else {
        results.push({
          account: acct.name,
          campaignId: camp.campaignId,
          campaignName: camp.campaignName,
          ok: false,
          message: campErrs[0] || '0 ad sets created'
        });
      }
      ctx.markDone(camp);
    });

    const okCnt = results.filter(r => r.account === acct.name && r.ok).length;
    appendTeamActivity({ user: userName, module: 'Ad Set Launch', account: acct.name, summary: `Launched ad sets into ${okCnt}/${camps.length} campaigns` });
  });

  return { ok: true, results };
}

async function launchTopAdSetsIntoCampaigns({
  sourceAdSets = [],
  targetCampaigns = [],
  allowedAccounts = ['ALL'],
  maxAdsetsPerCamp = 10,
  budgetRs = null,
  bidRs = null,
  roas = null,
  launchStatus = 'ACTIVE',
  ignoreLangLock = false,
  userName = 'Team',
  jobId = '',
  resumeId = '',
  onProgress = () => {}
}) {
  const st = loadStore();
  const allowList = Array.isArray(allowedAccounts) ? allowedAccounts.map(a => String(a || '').trim().toUpperCase()).filter(Boolean) : [];
  const allowAll = !allowList.length || allowList.includes('ALL');
  const allowSet = new Set(allowList);
  const scopedCampaigns = allowAll ? targetCampaigns : targetCampaigns.filter(c => allowSet.has(String(c.account || '').trim().toUpperCase()));
  if (!scopedCampaigns.length) {
    return { ok: true, results: [], message: `Skipped — no target campaigns in allowed account(s): ${allowList.join(', ') || 'ALL'}` };
  }
  const cKey = c => `${String(c.account || '').toUpperCase()}|${c.campaignId || ''}`;
  const cpt = openTopAdsCheckpoint({
    resumeId, kind: 'top_adsets', userName, items: scopedCampaigns, keyOf: cKey,
    label: `Top Ad Sets → ${scopedCampaigns.length} campaign(s)`,
    params: { sourceAdSets, targetCampaigns: scopedCampaigns, allowedAccounts: allowList, maxAdsetsPerCamp, budgetRs, bidRs, roas, launchStatus, ignoreLangLock }
  });
  if (resumeId) onProgress(`↻ Continuing: ${cpt.pending.length} of ${scopedCampaigns.length} campaign(s) left`);
  const cap = Math.max(1, Math.min(50, parseInt(maxAdsetsPerCamp, 10) || 10));
  const rankedSourceSets = sourceAdSets.slice().sort((a, b) => comparePerf(a.totalSales, a.avgCpt || a.bestCpt, b.totalSales, b.avgCpt || b.bestCpt, 250) || ((b.topCount || 0) - (a.topCount || 0)));
  const [offersAT, offersMT] = await Promise.all([getRootsForProduct('AT').catch(() => []), getRootsForProduct('MT').catch(() => [])]);
  const offersByProduct = { AT: offersAT, MT: offersMT };

  // Pre-cache source adset details once per unique source adset across the whole batch
  const srcDetailsCache = new Map();
  await runBoundedPool(rankedSourceSets, 5, async srcAs => {
    const asId = String(srcAs.adsetId || '');
    if (!asId || srcDetailsCache.has(asId)) return;
    const srcAcct = st.accounts[String(srcAs.account || '').toUpperCase()];
    if (!srcAcct || !srcAcct.token) return;
    const d = await metaRequest(
      `/${asId}?fields=id,name,targeting,billing_event,optimization_goal,attribution_spec,daily_budget,bid_strategy,bid_amount,bid_constraints,value_rule_set_id`,
      'GET', null, srcAcct.token, 2, { accountName: srcAcct.name }
    ).catch(() => null);
    if (d && d.id) srcDetailsCache.set(asId, d);
  });

  const igPresetsSorted = (Array.isArray(st.igPresets) ? st.igPresets : [])
    .filter(p => p && p.name && !/broad/i.test(p.name))
    .slice()
    .sort((a, b) => String(b.name).length - String(a.name).length);

  function extractIgNamesFromCampaignTitle(campName = '') {
    const raw = String(campName || '');
    if (!raw) return [];
    const low = raw.toLowerCase();
    const matched = [];
    for (const p of igPresetsSorted) {
      const pName = String(p.name).trim();
      const pLow = pName.toLowerCase();
      const escaped = pLow.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(low)) {
        matched.push(pName);
      }
    }
    if (!matched.length) {
      const tokMatches = raw.match(/\big\s*\d+(?:\s*\+\s*ig\s*\d+)*/ig);
      if (tokMatches && tokMatches.length) {
        tokMatches[0].split('+').forEach(part => {
          const clean = part.trim().toLowerCase().replace(/\s+/g, '');
          const found = igPresetsSorted.find(p => String(p.name).toLowerCase().replace(/\s+/g, '') === clean);
          if (found) matched.push(found.name);
        });
      }
    }
    return Array.from(new Set(matched));
  }

  const byAcct = new Map();
  for (const c of cpt.pending) {
    const aName = String(c.account || '').toUpperCase();
    if (!byAcct.has(aName)) byAcct.set(aName, []);
    byAcct.get(aName).push(c);
  }
  const accts = Array.from(byAcct.keys()).map(k => st.accounts[k]).filter(Boolean);
  const results = [];
  const logEntries = [];

  // Parallel rolling account queue (2 unblocked accounts simultaneously, skips locked/cooldown accounts first & returns cleanly when unlocked)
  await runAccountsOneByOne(accts, byAcct, {
    jobId,
    concurrency: 2,
    lockInfo: (acct, n) => ({ holder: userName, task: 'Top AdSets Push', detail: `${n} camp(s) · Cap ${cap}` }),
    onProgress,
    checkpoint: cpt,
    onGiveUp: (acct, list, reason) => {
      for (const c of list) results.push({ account: acct.name, campaignId: c.campaignId, campaignName: c.campaignName, ok: false, message: reason });
    }
  }, async (acct, campList, ctx) => {
    try {
      const shouldStop = () => isJobStopped(jobId);
      const uploadCache = new Map();
      const statusFilter = encodeURIComponent(JSON.stringify(['ACTIVE', 'PAUSED', 'CAMPAIGN_PAUSED', 'ADSET_PAUSED', 'IN_PROCESS', 'PENDING_REVIEW', 'PREAPPROVED', 'WITH_ISSUES']));

      // 2 campaigns at a time × up to 3 new ad sets each (keeps one account's call rate safe)
      await runBoundedPool(campList, 2, async camp => {
        if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
        if (ctx.shouldPark()) return; // API limit: left for when the queue comes back to this account
        try {
          // Fast pre-skip only when caller explicitly supplied >= cap active ad sets
          if (camp.activeAdsetCount !== undefined && camp.activeAdsetCount !== null && camp.activeAdsetCount !== '' && Number.isFinite(Number(camp.activeAdsetCount)) && Number(camp.activeAdsetCount) >= cap) {
            const msg = `Skipped — already has ${camp.activeAdsetCount}/${cap} active ad set(s)`;
            results.push({ account: acct.name, campaignId: camp.campaignId, campaignName: camp.campaignName, ok: true, message: msg });
            ctx.markDone(camp);
            return;
          }
          const campState = resolveState(camp.campaignName) || camp.state || 'Unmapped';
          const allStates = (Array.isArray(camp.allStates) && camp.allStates.length) ? camp.allStates : resolveAllStates(camp.campaignName);
          const preScanReady = !isMultiOrUnsureCampaign({ campaignName: camp.campaignName, state: campState, allStates }) || Array.isArray(camp.existingLangs);
          if (Array.isArray(camp.existingRootLangKeys) && preScanReady) {
            const preRL = new Set(camp.existingRootLangKeys.map(k => {
              const parts = String(k || '').split('::');
              return parts.length >= 3 ? makeRootLangKey(parts[0], parts[1], parts[2]) : String(k || '').toLowerCase();
            }).filter(Boolean));
            const cProd = campaignProduct(camp.campaignName);
            const hasAnyNew = rankedSourceSets.some(srcAs => {
              const sProd = String(srcAs.product || '').toUpperCase() === 'MT' ? 'MT' : (String(srcAs.product || '').toUpperCase() === 'AT' ? 'AT' : (ownProductOfName(srcAs.adsetName) || campaignProduct(srcAs.campaignName)));
              if (sProd !== cProd) return false;
              const parsedSrc = parseAdSetFlexible(srcAs.adsetName, srcAs.campaignName, offersByProduct);
              const srcLang = langOrHindi((parsedSrc.valid && parsedSrc.lang) || srcAs.lang);
              if (!isLangAllowedForCampaign({ lang: srcLang, campaignName: camp.campaignName, state: campState, allStates, scannedLangs: camp.existingLangs || [] })) return false;
              const k = makeRootLangKey(sProd, srcAs.offer, srcLang);
              return !k || !preRL.has(k);
            });
            if (!hasAnyNew) {
              const msg = `Skipped — already has all selected Root/Lang ad set(s)`;
              results.push({ account: acct.name, campaignId: camp.campaignId, campaignName: camp.campaignName, ok: true, message: msg });
              ctx.markDone(camp);
              return;
            }
          }

          const curChildren = [];
          const [campRes] = await Promise.all([
            metaRequest(`/${camp.campaignId}?fields=id,daily_budget,lifetime_budget,bid_strategy`, 'GET', null, acct.token, 1, { accountName: acct.name, shouldStop }).catch(() => null),
            fetchAllMeta(
              `/${camp.campaignId}/adsets?fields=id,name,effective_status,targeting,daily_budget,bid_strategy,bid_amount,bid_constraints,billing_event,optimization_goal,attribution_spec&effective_status=${statusFilter}&limit=200`,
              acct.token,
              ch => curChildren.push(ch),
              { accountName: acct.name, shouldStop }
            )
          ]);
          const campIsCbo = campRes
            ? (Number(campRes.daily_budget || 0) > 0 || Number(campRes.lifetime_budget || 0) > 0)
            : !!camp.isCbo;
          const campBidStrat = String((campRes && campRes.bid_strategy) || camp.bidStrategy || '').toUpperCase();
          const activeChildren = curChildren.filter(x => ['ACTIVE', 'IN_PROCESS', 'PENDING_REVIEW', 'PREAPPROVED', 'WITH_ISSUES'].includes(String(x.effective_status || '').toUpperCase()));
          const pausedChildren = curChildren.filter(x => !['ACTIVE', 'IN_PROCESS', 'PENDING_REVIEW', 'PREAPPROVED', 'WITH_ISSUES'].includes(String(x.effective_status || '').toUpperCase()));
          const activeCount = activeChildren.length;
          const slotsLeft = Math.max(0, cap - activeCount);
          if (slotsLeft <= 0) {
            const msg = `Skipped — already has ${activeCount}/${cap} active ad set(s)`;
            results.push({ account: acct.name, campaignId: camp.campaignId, campaignName: camp.campaignName, ok: true, message: msg });
            logEntries.push({ account: acct.name, action: 'TOP ADSETS CAP', ok: true, target: camp.campaignName, targetId: camp.campaignId, result: msg });
            ctx.markDone(camp);
            return;
          }

          const existingRL = new Set();
          const scannedLangs = [];
          const seenScanLangs = new Set();
          const childProducts = new Set();
          curChildren.forEach(ch => {
            const p = productOfName(ch.name);
            if (p) childProducts.add(p);
          });
          // Campaign's product: from its name, else from its ad sets when they are all one product
          const campProduct = campaignProduct(camp.campaignName); // team rule: MT campaigns say MT, all others are AT
          curChildren.forEach(ch => {
            const parsed = parseAdSetFlexible(ch.name, camp.campaignName, offersByProduct);
            if (parsed.valid) {
              const cl = langOrHindi(parsed.lang);
              if (!seenScanLangs.has(cl.toLowerCase())) { seenScanLangs.add(cl.toLowerCase()); scannedLangs.push(cl); }
              if (parsed.offer && parsed.lang) {
                const rl = makeRootLangKey(parsed.product, parsed.offer, parsed.lang);
                if (rl) existingRL.add(rl);
              }
            }
          });

          // Inspect other ad sets in this campaign to auto-detect ROAS vs Cost Cap and pick matching template adset
          const { targetIsRoas, sampleAs } = resolveCampaignGoalMode(
            { ...(campRes || {}), name: camp.campaignName, bidStrategy: campBidStrat },
            curChildren
          );
          const campModeBudgetBid = extractAdsetBudgetAndBidMeta(
            { ...(campRes || {}), name: camp.campaignName, bid_strategy: campBidStrat },
            sampleAs,
            curChildren
          );
          const igSourceAs = activeChildren.find(x => x.targeting && Array.isArray(x.targeting.flexible_spec) && x.targeting.flexible_spec.length)
            || pausedChildren.find(x => x.targeting && Array.isArray(x.targeting.flexible_spec) && x.targeting.flexible_spec.length)
            || null;
          let resolvedCampFlex = (igSourceAs && igSourceAs.targeting && igSourceAs.targeting.flexible_spec)
            ? JSON.parse(JSON.stringify(igSourceAs.targeting.flexible_spec))
            : null;
          if (!resolvedCampFlex && !curChildren.length) {
            const campIgNames = extractIgNamesFromCampaignTitle(camp.campaignName);
            if (campIgNames.length) {
              resolvedCampFlex = await resolveIGTargeting(campIgNames.join('+'), acct.token, acct.id).catch(() => null);
            }
          }

          const targetGeo = (sampleAs && sampleAs.targeting && sampleAs.targeting.geo_locations)
            || (camp.sampleTargeting && camp.sampleTargeting.geo_locations)
            || await resolveGeo(camp.state || 'PAN India', acct.token);

          let createdSets = 0;
          let createdAds = 0;
          let skippedDupRL = 0;
          let skippedLangGuard = 0;
          let skippedProduct = 0;
          const errs = [];

          // Pick the next source ad set that fits this campaign (state/language rule, not already there)
          let nextSrcIdx = 0;
          const takeNextSource = () => {
            while (nextSrcIdx < rankedSourceSets.length) {
              const srcAs = rankedSourceSets[nextSrcIdx++];
              const srcProduct = String(srcAs.product || '').toUpperCase() === 'MT' ? 'MT' : String(srcAs.product || '').toUpperCase() === 'AT' ? 'AT' : (ownProductOfName(srcAs.adsetName) || campaignProduct(srcAs.campaignName));
              if (srcProduct !== campProduct) {
                skippedProduct++; // AT ad sets never go into MT campaigns and vice versa
                continue;
              }
              const parsedSrc = parseAdSetFlexible(srcAs.adsetName, srcAs.campaignName, offersByProduct);
              const srcLang = langOrHindi((parsedSrc.valid && parsedSrc.lang) || srcAs.lang);
              if (!isLangAllowedForCampaign({ lang: srcLang, campaignName: camp.campaignName, state: campState, allStates, scannedLangs })) { // always on — cannot be switched off
                skippedLangGuard++;
                continue;
              }
              const rlKey = makeRootLangKey(srcProduct, srcAs.offer, srcLang);
              if (rlKey && existingRL.has(rlKey)) {
                skippedDupRL++;
                continue;
              }
              if (rlKey) existingRL.add(rlKey); // reserved; released again if this ad set fails
              return { srcAs, rlKey };
            }
            return null;
          };

          const createOneTopAdSet = async ({ srcAs, rlKey }) => {
              if (createdSets >= slotsLeft) return false;

              const srcAcct = st.accounts[String(srcAs.account || '').toUpperCase()] || acct;
              const srcDetails = srcDetailsCache.get(String(srcAs.adsetId || '')) || null;

              const baseTargeting = (sampleAs && sampleAs.targeting) || (srcDetails && srcDetails.targeting) || {};
              const cleanTgt = sanitizeTargetingAdvantageOff(baseTargeting);
              cleanTgt.geo_locations = targetGeo;
              if (!sampleAs && srcAcct.name !== acct.name) {
                delete cleanTgt.custom_audiences;
                delete cleanTgt.excluded_custom_audiences;
                delete cleanTgt.saved_audience_id;
              }
              if (resolvedCampFlex && resolvedCampFlex.length) {
                cleanTgt.flexible_spec = JSON.parse(JSON.stringify(resolvedCampFlex));
              } else if (sampleAs) {
                // Target campaign's active/paused adsets explicitly have Broad targeting (no flexible_spec)
                delete cleanTgt.flexible_spec;
              }
              const newName = String(srcAs.adsetName || `${srcAs.product} ${srcAs.offer} ${srcAs.lang} TopSet`).trim();
              const hasVideo = adSetHasVideoMedia(srcAs.ads || []);

              const asPayload = {
                name: newName,
                campaign_id: camp.campaignId,
                billing_event: (sampleAs && sampleAs.billing_event) || (srcDetails && srcDetails.billing_event) || 'IMPRESSIONS',
                optimization_goal: (sampleAs && sampleAs.optimization_goal) || 'OFFSITE_CONVERSIONS',
                targeting: JSON.stringify(cleanTgt),
                status: 'PAUSED'
              };
              if (acct.pixel) {
                asPayload.promoted_object = JSON.stringify({ pixel_id: acct.pixel, custom_event_type: 'PURCHASE' });
              }
              if ((sampleAs && sampleAs.attribution_spec) || (srcDetails && srcDetails.attribution_spec)) {
                asPayload.attribution_spec = JSON.stringify((sampleAs && sampleAs.attribution_spec) || srcDetails.attribution_spec);
              }
              // per new ad set Budget / Cost Cap Bid / ROAS / Ads (typed in the push window), else the global values for all
              const setBudgetRs = Number(srcAs.budgetRs) > 0 ? Number(srcAs.budgetRs) : budgetRs;
              const setBidRs = Number(srcAs.bidRs) > 0 ? Number(srcAs.bidRs) : bidRs;
              const setRoas = Number(srcAs.roas) > 0 ? Number(srcAs.roas) : roas;
              const setAdsCount = Number(srcAs.adsCount) > 0 ? Math.max(1, Math.min(20, Math.round(Number(srcAs.adsCount)))) : null;
              const sampleGoal = String((sampleAs && sampleAs.optimization_goal) || '').toUpperCase();
              const sampleStrat = String((sampleAs && sampleAs.bid_strategy) || '').toUpperCase();

              if (!campIsCbo) {
                const useBgt = (setBudgetRs && Number(setBudgetRs) > 0)
                  ? Math.round(Number(setBudgetRs) * 100)
                  : ((campModeBudgetBid && campModeBudgetBid.sampleBudgetRs > 0)
                    ? Math.round(campModeBudgetBid.sampleBudgetRs * 100)
                    : ((sampleAs && sampleAs.daily_budget) ? parseInt(sampleAs.daily_budget, 10) : ((srcDetails && srcDetails.daily_budget) ? parseInt(srcDetails.daily_budget, 10) : 50000)));
                asPayload.daily_budget = String(useBgt);
              }

              if (targetIsRoas) {
                asPayload.optimization_goal = (sampleGoal === 'ADVERTISER_SILOED_VALUE') ? 'ADVERTISER_SILOED_VALUE' : 'VALUE';
                delete asPayload.bid_amount;
                let rawConstraints = (setRoas && Number(setRoas) > 0)
                  ? { roas_average_floor: Math.round(Number(setRoas) * 10000) }
                  : ((campModeBudgetBid && campModeBudgetBid.sampleMinRoas > 0)
                    ? { roas_average_floor: Math.round(Number(campModeBudgetBid.sampleMinRoas) * 10000) }
                    : ((sampleAs && sampleAs.bid_constraints) || (srcDetails && srcDetails.bid_constraints) || null));
                if (typeof rawConstraints === 'string') {
                  try { rawConstraints = JSON.parse(rawConstraints); } catch { rawConstraints = null; }
                }
                const roasFloor = rawConstraints && Number(rawConstraints.roas_average_floor || 0);
                if (roasFloor > 0) {
                  asPayload.bid_constraints = JSON.stringify({ roas_average_floor: roasFloor });
                }
                if (!campIsCbo) {
                  asPayload.bid_strategy = roasFloor > 0
                    ? 'LOWEST_COST_WITH_MIN_ROAS'
                    : 'LOWEST_COST_WITHOUT_CAP';
                }
              } else {
                asPayload.optimization_goal = (sampleGoal && sampleGoal !== 'VALUE' && sampleGoal !== 'ADVERTISER_SILOED_VALUE')
                  ? sampleGoal
                  : 'OFFSITE_CONVERSIONS';
                const campNeedsBidCap = campBidStrat === 'COST_CAP' || campBidStrat === 'LOWEST_COST_WITH_BID_CAP';
                const modeStratMeta = (campModeBudgetBid && campModeBudgetBid.sampleBidStrategy === 'Bid Cap')
                  ? 'LOWEST_COST_WITH_BID_CAP'
                  : (campModeBudgetBid && campModeBudgetBid.sampleBidStrategy === 'Cost Cap' ? 'COST_CAP' : sampleStrat);
                const stratToUse = (!campIsCbo && setBidRs > 0)
                  ? (/^(COST_CAP|LOWEST_COST_WITH_BID_CAP)$/.test(modeStratMeta) ? modeStratMeta : 'COST_CAP')
                  : (!campIsCbo ? modeStratMeta : '');
                const resolvedBidPaise = (setBidRs && Number(setBidRs) > 0)
                  ? Math.round(Number(setBidRs) * 100)
                  : ((campModeBudgetBid && campModeBudgetBid.sampleBidRs > 0)
                    ? Math.round(Number(campModeBudgetBid.sampleBidRs) * 100)
                    : ((sampleAs && Number(sampleAs.bid_amount) > 0)
                      ? Number(sampleAs.bid_amount)
                      : ((srcDetails && Number(srcDetails.bid_amount) > 0) ? Number(srcDetails.bid_amount) : 0)));

                if (!campIsCbo) {
                  if (resolvedBidPaise > 0 && (setBidRs > 0 || /^(COST_CAP|LOWEST_COST_WITH_BID_CAP)$/.test(stratToUse))) {
                    asPayload.bid_strategy = /^(COST_CAP|LOWEST_COST_WITH_BID_CAP)$/.test(stratToUse) ? stratToUse : 'COST_CAP';
                    asPayload.bid_amount = String(resolvedBidPaise);
                  } else if (stratToUse && !/^(COST_CAP|LOWEST_COST_WITH_BID_CAP|LOWEST_COST_WITH_MIN_ROAS)$/.test(stratToUse)) {
                    asPayload.bid_strategy = stratToUse;
                  } else {
                    asPayload.bid_strategy = 'LOWEST_COST_WITHOUT_CAP';
                  }
                } else if (campNeedsBidCap || (sampleAs && Number(sampleAs.bid_amount) > 0)) {
                  if (resolvedBidPaise > 0) asPayload.bid_amount = String(resolvedBidPaise);
                }
              }
              // Keep Value Rule None in background for video ad sets or VALUE/ROAS optimization
              if (!targetIsRoas && !hasVideo && srcAcct.name === acct.name && srcDetails && srcDetails.value_rule_set_id) {
                asPayload.value_rule_set_id = srcDetails.value_rule_set_id;
              }

              let asRes = await metaRequest(`/${acct.id}/adsets`, 'POST', asPayload, acct.token, 2, { accountName: acct.name, shouldStop });
              if (asRes && asRes.error && await freeQuotaForMetaError(acct, parseMetaError(asRes), 20)) {
                asRes = await metaRequest(`/${acct.id}/adsets`, 'POST', asPayload, acct.token, 1, { accountName: acct.name, shouldStop });
              }
              if (asRes && asRes.error && /3858492|exclusions|custom_audiences|saved_audience/i.test(parseMetaError(asRes))) {
                const stripped = sanitizeTargetingAdvantageOff(cleanTgt);
                delete stripped.custom_audiences;
                delete stripped.excluded_custom_audiences;
                delete stripped.saved_audience_id;
                asRes = await metaRequest(`/${acct.id}/adsets`, 'POST', { ...asPayload, targeting: JSON.stringify(stripped) }, acct.token, 1, { accountName: acct.name, shouldStop });
              }
              if (!asRes || !asRes.id) {
                errs.push(`${newName}: ${parseMetaError(asRes)}`);
                return false;
              }
              const newAsId = String(asRes.id);
              const adsOut = await deployTopAdsIntoAdSet({
                tgtAcct: acct,
                targetAdsetId: newAsId,
                sourceAds: srcAs.ads || [],
                targetProduct: campProduct || productOfName(srcAs.product, srcAs.adsetName),
                allAccountsMap: st.accounts,
                partnershipMode: getAccountPartnerState(acct) === 'on' ? 'ON' : 'OFF',
                launchStatus,
                maxAds: setAdsCount || 6,
                keepOrder: !!setAdsCount,
                targetTotalMode: false,
                existingSignatures: makeEmptySigBucket(),
                uploadCache,
                shouldStop
              });
              // Still short of the ads count? Fill the rest from Drive, first ads (#1, #2, ...) of this root/language
              const effectiveAdsCap = setAdsCount || 6;
              let driveAds = 0;
              let driveNote = '';
              if (effectiveAdsCap && adsOut.created < effectiveAdsCap && !shouldStop()) {
                const matchSrcRL = a => sameRoot(a.offer, srcAs.offer) && sameLang(a.lang, srcAs.lang);
                const usedNums = (srcAs.ads || []).filter(matchSrcRL).map(a => Number(a.num) || adNumberFromName(a.adName)).filter(n => n > 0);
                try {
                  const dOut = await fillAdSetFromDrive(acct, {
                    adsetId: newAsId,
                    product: campProduct || productOfName(srcAs.product, srcAs.adsetName) || srcAs.product,
                    offer: srcAs.offer,
                    lang: srcAs.lang,
                    count: effectiveAdsCap - adsOut.created,
                    skipNums: usedNums,
                    shouldStop
                  });
                  driveAds = dOut.created;
                  if (driveAds) driveNote = ` + ${driveAds} from Drive (#${dOut.nums.sort((a, b) => a - b).join(', #')})`;
                  else if (dOut.reason || (dOut.errs && dOut.errs[0])) driveNote = ` (Drive fill: ${dOut.reason || dOut.errs[0]})`;
                } catch (e) {
                  if (String((e && e.message) || '').startsWith('STOPPED') || isApiLimitError(e)) throw e;
                  driveNote = ` (Drive fill failed: ${String(e.message || e).slice(0, 80)})`;
                }
              }
              if (adsOut.created + driveAds === 0) {
                await rollbackEmptyAdSet(acct, newAsId);
                errs.push(`${newName}: ${adsOut.errors[0] || adsOut.message}${driveNote}`);
                return false;
              }
              if (launchStatus === 'ACTIVE') {
                await metaRequest(`/${newAsId}`, 'POST', { status: 'ACTIVE' }, acct.token, 1, { accountName: acct.name, shouldStop });
              }
              createdSets++;
              createdAds += adsOut.created + driveAds;
              recordPush({ adsetId: newAsId, account: acct.name, name: newName, kind: 'Top Ad Set', product: campProduct || srcAs.product, offer: srcAs.offer, lang: srcAs.lang, campaignName: camp.campaignName, source: `${srcAs.account || ''} ${srcAs.adsetName || ''}`.trim(), user: userName });
              onProgress(`${acct.name}: Pushed Top Ad Set "${newName}" (${adsOut.created} top ads${driveNote}) -> "${camp.campaignName}"`);
            return true;
          };

          // Up to 3 new ad sets at once, never more than the campaign's free slots
          let inFlight = 0;
          const setWorker = async () => {
            while (createdSets + inFlight < slotsLeft) {
              if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
              const next = takeNextSource();
              if (!next) break;
              inFlight++;
              let ok = false;
              try { ok = await createOneTopAdSet(next); } finally { inFlight--; }
              if (!ok) existingRL.delete(next.rlKey);
            }
          };
          const workerCount = Math.max(1, Math.min(3, slotsLeft));
          await Promise.all(Array.from({ length: workerCount }, () => setWorker()));

          // Stopped by the API limit part-way: come back later for the free slots still left
          const limitErr = errs.find(x => isApiLimitError(x));
          if (limitErr && ctx.parkOnLimitError(new Error(limitErr))) {
            onProgress(`⏸ ${acct.name}: "${camp.campaignName}" — ${createdSets} set(s) pushed, rest after the API cooldown`);
            return;
          }
          if (createdSets === 0 && errs.length) throw new Error(errs[0]);
          const skipParts = [];
          if (skippedDupRL) skipParts.push(`${skippedDupRL} existing Root/Lang skipped`);
          if (skippedLangGuard) skipParts.push(`${skippedLangGuard} skipped (State/Lang rule)`);
          if (skippedProduct) skipParts.push(`${skippedProduct} blocked (other product — ${campProduct} campaign)`);
          const msg = createdSets > 0
            ? `Pushed ${createdSets} Top Ad Set(s), ${createdAds} Ad(s) (was ${activeCount}/${cap})${skipParts.length ? `, ${skipParts.join(', ')}` : ''}`
            : `Skipped — ${skipParts.length ? skipParts.join(', ') : 'no compatible Root/Lang ad sets for this state'}`;
          results.push({ account: acct.name, campaignId: camp.campaignId, campaignName: camp.campaignName, ok: true, message: msg });
          logEntries.push({ account: acct.name, action: 'TOP ADSETS PUSH', ok: true, target: camp.campaignName, targetId: camp.campaignId, result: msg });
          ctx.markDone(camp);
        } catch (e) {
          if (ctx.parkOnLimitError(e)) return;
          ctx.markDone(camp);
          results.push({ account: acct.name, campaignId: camp.campaignId, campaignName: camp.campaignName, ok: false, message: e.message });
          logEntries.push({ account: acct.name, action: 'TOP ADSETS PUSH', ok: false, target: camp.campaignName, targetId: camp.campaignId, result: 'FAILED', error: e.message });
        }
      });
      appendTeamActivity({ user: userName, module: 'Top Ad Sets', account: acct.name, summary: `Pushed Top Ad Sets into ${campList.length} campaign(s) (Max ${cap})` });
    } finally {
      releaseAccountLock(acct.name, jobId);
    }
  });

  recordAutomationRun({ module: 'analyzer', moduleLabel: 'Top Ad Sets', source: `manual:${userName}`, elapsedSec: 1, entries: logEntries });
  return { ok: true, results };
}

module.exports = {
  _guard: { adIdentity, adsetIdentity, checkAdsAgainstTarget, calcPerfScore, comparePerf, rootKey, sameRoot, sameLang, makeRootLangKey, extractCreativeFingerprint, isAdAlreadyInSigBucket, resolveCampaignGoalMode, buildTopAdsAggregations },
  getLastTopAdsScan,
  getTopAdsAutoScanConfig,
  updateTopAdsAutoScanConfig,
  checkAndRunMorningTopAdsAutoScan,
  scanTopAds,
  queryCachedTopAds,
  lookupAdSetsByIds,
  deployTopAdsIntoAdSet,
  launchTopAdsIntoTargets,
  fetchExistingCampaigns,
  launchAdSetsIntoCampaigns,
  launchTopAdSetsIntoCampaigns,
  listTopAdsCheckpoints,
  getTopAdsCheckpoint,
  clearTopAdsCheckpoint
};
