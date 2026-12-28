'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');
const { execFile } = require('child_process');

const { loadDotEnv } = require('./lib/env');
loadDotEnv();
const { getUserPrefs, saveUserPrefs } = require('./lib/user_prefs');
const {
  isDbConfigured,
  closeDbPools,
  getCoverage,
  queryPerformanceSummary,
  prepareCsvExport,
  streamCsvExport
} = require('./lib/db');

const {
  LOCATION_PRESETS,
  STATE_ALLOWED_LANGS,
  DEFAULT_LINK,
  DEFAULT_SPONSOR_PAGE,
  makeLocationSlug,
  computeCampName,
  computeAdsetName,
  extractNumericId,
  keywordsToString,
  canonLang,
  normalizeLangListInput,
  getEffectiveStateLangMap
} = require('./lib/presets');
const {
  DATA_DIR,
  USING_EXTERNAL_VOLUME,
  loadStore,
  saveStore,
  upsertQueueItem,
  upsertQueueItemsBatch,
  setQueueSelectionBatch,
  updateQueueItemPatch,
  deleteQueueItem,
  clearCompletedQueueItems,
  summarizeLocationForBootstrap,
  loadLaunchLogs,
  appendLaunchLog,
  clearLaunchLogs,
  appendTeamActivity,
  getAccountPublicList,
  UPLOADS_DIR
} = require('./lib/store');
const {
  parseDriveFolderId,
  parseAdNumbersList,
  getEffectiveDriveRoot,
  getRootsForProduct,
  getLanguagesForOffer,
  listFilesInDriveFolder,
  groupLocalFiles,
  downloadMediaBuffer,
  clearFolderCache
} = require('./lib/drive');
const {
  normalizeDriveOrder,
  getDriveMemoryStats,
  clearAdsetDriveMemory
} = require('./lib/drive_memory');
const {
  getMediaCacheStats,
  clearAllMediaCaches,
  hasDriveTempFile,
  getCachedAccountAsset
} = require('./lib/media_cache');
const {
  verifyAccountHealth,
  searchLocationsInMeta,
  lookupPinCodesInMeta,
  clearGeoCache,
  verifyLocationDetails,
  verifyIGKeywords,
  metaRequest,
  parseMetaError,
  resolveGeo,
  resolveExcludeGeo,
  resolveIGTargeting,
  resolveAccountPageId,
  resolveAdSetMediaGroups,
  resolvePartnershipModes,
  runBoundedPool,
  freeAccountQuota,
  freeAccountAdSetQuota,
  rollbackEmptyCampaign,
  rollbackEmptyAdSet,
  deleteAdSetCompletely,
  deleteCampaignCompletely,
  fetchCampaignResumeState,
  createCampaignShell,
  createAdSet,
  createAdsForAdSet,
  auditCatalogAdSets,
  adSetHasVideoMedia,
  effectiveDestUrl
} = require('./lib/meta');
const {
  DEFAULT_RULES_CONFIG,
  loadRulesStore,
  saveRulesStore,
  setExcludedCampaignIds,
  getRulesStatePayload,
  runRulesDryRun,
  runRulesApplyNow,
  applySelectedSuggestions,
  runBudgetJob,
  runHourlyCptScaleJob,
  runShopifyOrderScaleJob,
  normalizeHourlyCptScaleSettings,
  normalizeShopifyOrderScaleSettings,
  runNightlyBudgetJob,
  runSalesBudgetCutJob,
  runHighSpendCutJob,
  refreshStateDashboard,
  listCustomConversions,
  resetStoredRulesState,
  clearAutomationLogs,
  requestRulesStop,
  startRulesScheduler,
  setPusherAutoRunner,
  computeNextPusherRunIso,
  runPusherAutoScheduleNow
} = require('./lib/rules');
const {
  setGatewayBroadcaster,
  getApiLimitsConfig,
  updateApiLimitsConfig,
  getAccountApiSnapshot,
  probeAccountMetaUsage,
  getQueuesSnapshot,
  resetAccountCooldown,
  getTeamStatusPayload,
  preFlightCheckAccounts,
  acquireAccountLock,
  updateAccountLock,
  releaseAccountLock,
  forceUnlockAccount,
  getActiveLock,
  registerJob,
  cancelJob,
  cancelJobsForOwner,
  finishJob,
  getJobInfo,
  waitForAccountLock,
  withSemaphore,
  runAccountQueue,
  isJobStopped,
  mapAccountsBounded
} = require('./lib/gateway');
const { applyRestore, mergeEnvLocationsOnStartup } = require('./lib/restore');
const pinCampaigns = require('./lib/pin_campaigns');
const {
  ACTIVITY_CATEGORIES,
  categoryForTask,
  appendActivity,
  appendActivityLine,
  queryActivity,
  getActivitySummary,
  clearActivity,
  setActivityBroadcaster,
  activityToCsv,
  activityToExcelXml,
  listPermanentCsv,
  readPermanentCsv
} = require('./lib/activity_log');
const {
  initDailyCounters,
  setDailyCountersBroadcaster,
  getDailyCounters,
  fetchLiveAgeBreakdown,
  fetchAgeCohortMatrix,
  fetchActiveDeliveryCounts
} = require('./lib/daily_counters');
const {
  authenticateLogin,
  getSessionFromRequest,
  issueSessionCookie,
  clearSessionCookies,
  verifyAndIssueAdminCookie,
  clearAdminCookie,
  getPublicUsersList,
  upsertTeamUser,
  deleteTeamUser,
  updateAdminPin,
  getEffectiveEmailSettings,
  getEmailSettingsPublic,
  updateEmailSettings,
  getAccessRequestsPublic,
  createAccessRequest,
  createAdminEmailInvite,
  decideAccessRequest,
  regenerateInviteToken,
  markAccessRequestEmailResult,
  getInvitePreview,
  completeInviteWithPassword,
  deleteAccessRequest,
  loadUsersStore,
  saveUsersStore
} = require('./lib/auth');
const {
  sendAccessRequestToAdminEmail,
  sendInviteAcceptanceEmail,
  sendTestAdminEmail
} = require('./lib/mailer');
const {
  loadAuditConfig,
  saveAuditConfig,
  getAuditConfigPublic,
  recordAuditEvent,
  summarizeApiMutation,
  exportEventsSince,
  skipEventsUntil,
  queryRecentAuditEvents,
  buildAuditCsvAll
} = require('./lib/audit_clicks');
const {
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
  saveUserPanelViews
} = require('./lib/panel');
const {
  getPublicShopifyConfig,
  saveShopifyConfig,
  testShopifyConnection
} = require('./lib/shopify');
const {
  analyzeAdSets,
  applyAnalyzerActions,
  scanZeroSpendAds,
  applyZeroSpendAds,
  scanAdPusher,
  pushTopUpAds,
  runAutoPusherCycle,
  loadRelaunchCheckpoint,
  clearRelaunchCheckpoint
} = require('./lib/analyzer_pusher');
const {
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
} = require('./lib/top_ads');
const { getPushResults } = require('./lib/push_results');
const {
  scanSimilarAdSets,
  pauseSimilarAdSets,
  scanAdsTrimmer,
  pauseTrimmedAds,
  scanAdSetsTrimmer,
  pauseTrimmedAdSets,
  logCleanupDryRun
} = require('./lib/cleanup_tools');
const {
  parseTabularText,
  matchOfferFolderName,
  readLaunchSheetRows,
  parseLaunchSheetRows,
  parseLaunchWorkbookAllTabs,
  parseScheduledLaunchTime
} = require('./lib/sheet_launch');
const {
  syncSheetCampaigns,
  pushAdsIntoExistingAdSets,
  todayIstYmd,
  isCreatedTodayIst,
  normalizeMatchText,
  adsetMatchesSheetRow
} = require('./lib/sheet_sync');

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || undefined;
const PUBLIC_DIR = path.join(__dirname, 'public');

// Initialize default users & audit store on startup
loadUsersStore();
loadAuditConfig();

// Global SSE broadcast state
const sseClients = new Set();

function sseSend(eventName, payload) {
  const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      if (!res.writable || res.destroyed || res.writableEnded) {
        sseClients.delete(res);
        continue;
      }
      // Drop stuck/disconnected SSE clients if kernel/socket send buffer backs up > 512 KB
      if (res.writableNeedDrain && res.writableLength > 512 * 1024) {
        try { res.destroy(); } catch {}
        sseClients.delete(res);
        continue;
      }
      res.write(frame);
    } catch { sseClients.delete(res); }
  }
}

// jobId -> category, remembered after the job finishes so late lines still land in the right log
const jobLogCategory = new Map();
function logCategoryForJob(jobId) {
  if (!jobId) return 'other';
  if (jobLogCategory.has(jobId)) return jobLogCategory.get(jobId);
  const job = getJobInfo(jobId);
  if (!job) return 'other';
  const cat = categoryForTask(job.task);
  jobLogCategory.set(jobId, cat);
  if (jobLogCategory.size > 500) jobLogCategory.delete(jobLogCategory.keys().next().value);
  return cat;
}

function broadcast(eventName, payload) {
  sseSend(eventName, payload);
  // Persist every job log line into its category's Activity Log
  if (eventName === 'log' && payload && payload.msg) {
    try {
      const job = payload.jobId ? getJobInfo(payload.jobId) : null;
      appendActivityLine({
        cat: logCategoryForJob(payload.jobId),
        jobId: payload.jobId || '',
        user: payload.owner || (job && job.owner) || '',
        msg: payload.msg,
        type: payload.type || 'info'
      });
    } catch {}
  }
}

setActivityBroadcaster(sseSend);

setDailyCountersBroadcaster(broadcast);
initDailyCounters();

setGatewayBroadcaster(broadcast);

function sendJson(res, statusCode, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 60 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        const parsed = raw ? JSON.parse(raw) : {};
        req._auditBody = parsed;
        resolve(parsed);
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function normalizeProductChoice(raw, fallback = 'AT') {
  const s = String(raw || fallback || 'AT').trim().toUpperCase();
  if (/^(?:BOTH|AT\s*[+&\/-]\s*MT|MT\s*[+&\/-]\s*AT)$/.test(s)) return 'BOTH';
  return s === 'MT' ? 'MT' : 'AT';
}

function normalizeBaseGroupAdSet(raw = {}, fallbackProd = 'AT') {
  const prod = normalizeProductChoice(raw.product, fallbackProd);
  const srcRaw = String(raw.mediaSource || raw.source || 'drive').trim().toLowerCase();
  const mediaSource = ['drive', 'top_ads', 'multi_lang', 'local'].includes(srcRaw)
    ? srcRaw
    : (/multi/.test(srcRaw) ? 'multi_lang' : (/top|best/.test(srcRaw) ? 'top_ads' : 'drive'));
  const langRaw = String(raw.lang || raw.language || '').trim();
  const driveAdNumbers = parseAdNumbersList(raw.driveAdNumbers || raw.driveAdNumbersText || raw.adNumbers || '');
  return {
    product: prod,
    offer: String(raw.offer || raw.root || '').trim(),
    lang: mediaSource === 'multi_lang' ? '' : (langRaw ? (canonLang(langRaw) || langRaw) : ''),
    mediaSource,
    adsCount: driveAdNumbers.length
      ? Math.min(50, driveAdNumbers.length)
      : Math.max(1, Math.min(50, parseInt(raw.adsCount || raw.ads, 10) || (mediaSource === 'multi_lang' ? 3 : 6))),
    driveStartNum: driveAdNumbers.length ? driveAdNumbers[0] : Math.max(1, parseInt(raw.driveStartNum || raw.startNum, 10) || 1),
    driveAdNumbers,
    driveAdNumbersText: driveAdNumbers.join(', '),
    maxCpt: Math.max(10, parseInt(raw.maxCpt, 10) || 250),
    multiLangMode: raw.multiLangMode === 'strict_num' ? 'strict_num' : 'auto',
    customName: String(raw.customName || raw.asName || '').trim(),
    topAdIds: Array.isArray(raw.topAdIds) ? raw.topAdIds.map(String) : []
  };
}

function rowsToBaseGroups(rows, { defaultState = '', defaultProduct = 'AT', defaultGroupName = '', sheetTabTitle = '', offersByProduct = {} } = {}) {
  if (!Array.isArray(rows) || !rows.length) return [];
  const head = rows[0].map(c => String(c || '').trim().toLowerCase());
  const findCol = (...pats) => {
    const exact = head.findIndex(h => pats.some(p => h === p));
    if (exact >= 0) return exact;
    return head.findIndex(h => pats.some(p => h.includes(p)));
  };
  let colGroup = findCol('template', 'group', 'base group', 'campaign');
  let colState = findCol('state', 'location', 'region');
  let colProd = findCol('product', 'prod', 'brand');
  let colOffer = findCol('root', 'offer', 'folder', 'adset', 'ad set');
  let colCombo = findCol('root x language', 'combo');
  let colLang = findCol('language', 'lang');
  let colSrc = findCol('source', 'mode', 'type');
  let colAds = findCol('ads', 'ads count', 'max ads', 'ad count', 'limit');
  let colStart = findCol('start', 'drive #', 'start num');
  let colCpt = findCol('max cpt', 'cpt cap');
  let colName = findCol('custom name', 'adset name', 'as name');

  const isSectionedStateTab = (colGroup < 0 && colOffer < 0 && rows.some(r => Array.isArray(r) && /^Template\s+\d+/i.test(String(r[0] || '').trim())));
  const hasTopHeader = !isSectionedStateTab && [colGroup, colState, colProd, colOffer, colCombo, colLang, colSrc, colAds, colStart].filter(i => i >= 0).length >= 2;
  const dataRows = hasTopHeader ? rows.slice(1) : rows;
  const groupsMap = new Map();

  let currentSectionTpl = '';
  let localColCombo = colCombo;
  let localColOffer = colOffer;
  let localColLang = colLang;
  let totalCptIdx = -1;

  for (const row of dataRows) {
    if (!Array.isArray(row) || !row.some(c => String(c || '').trim())) continue;
    const firstCell = String(row[0] || '').trim();
    if (/^Total$/i.test(firstCell)) continue;

    // Detect "Template 1 | CPT 280..." section banner inside state-level tabs
    const tplMatch = firstCell.match(/^Template\s+(\d+)\b/i);
    if (tplMatch && row.filter(c => String(c || '').trim()).length <= 2) {
      const statePrefix = sheetTabTitle || defaultState || '';
      currentSectionTpl = statePrefix ? `${statePrefix} - T${tplMatch[1]}` : `Template ${tplMatch[1]}`;
      continue;
    }
    // Detect sub-header inside a section block: ["#", "Root x Language", "Language", "Units", "Spend", "CPT", ...]
    const lowRow = row.map(c => String(c || '').trim().toLowerCase());
    if (lowRow.includes('root x language') || (lowRow.includes('language') && (lowRow.includes('root') || lowRow.includes('#')))) {
      const findLocal = (...ps) => {
        const ex = lowRow.findIndex(h => ps.some(p => h === p));
        return ex >= 0 ? ex : lowRow.findIndex(h => ps.some(p => h.includes(p)));
      };
      localColOffer = findLocal('root', 'offer');
      localColCombo = findLocal('root x language');
      localColLang = findLocal('language', 'lang');
      totalCptIdx = findLocal('cpt');
      continue;
    }
    // Skip top title banner rows on state tabs e.g. "Maharashtra: 3 templates..."
    if (/:\s*\d+\s*templates?/i.test(firstCell) && row.filter(c => String(c || '').trim()).length <= 2) continue;

    const effColOffer = localColOffer >= 0 ? localColOffer : colOffer;
    const effColCombo = localColCombo >= 0 ? localColCombo : colCombo;
    const effColLang = localColLang >= 0 ? localColLang : colLang;
    const cell = i => (i >= 0 && i < row.length) ? String(row[i] || '').trim() : '';

    let state = colState >= 0 ? cell(colState) : (defaultState || sheetTabTitle || 'PAN India');
    const prodRaw = colProd >= 0 ? cell(colProd) : defaultProduct;
    let offerRaw = effColOffer >= 0 ? cell(effColOffer) : '';
    if (!offerRaw && effColCombo >= 0) {
      const comboText = cell(effColCombo);
      offerRaw = comboText.split(/\s+x\s+/i)[0].trim();
    }
    if (!offerRaw && !hasTopHeader && !isSectionedStateTab) {
      offerRaw = row.length >= 3 ? cell(1) : cell(0);
    }
    let langRaw = effColLang >= 0 ? cell(effColLang) : ((!hasTopHeader && !isSectionedStateTab) ? (row.length >= 3 ? cell(2) : cell(1)) : '');
    if (!langRaw && effColCombo >= 0 && cell(effColCombo).includes(' x ')) {
      langRaw = cell(effColCombo).split(/\s+x\s+/i).slice(1).join(' ').trim();
    }
    if (!hasTopHeader && !isSectionedStateTab && row.length >= 4 && colState < 0 && effColOffer < 0) {
      state = cell(0) || defaultState || 'PAN India';
      offerRaw = cell(1);
      langRaw = cell(2);
    }
    if (/^(not tagged|unknown|unclassified|-)$/i.test(langRaw)) langRaw = '';
    if (!offerRaw) continue;
    if (/^units|spend|cpt|total$/i.test(offerRaw)) continue;

    const prod = normalizeProductChoice(prodRaw, defaultProduct || 'AT');
    const grpName = (colGroup >= 0 ? cell(colGroup) : '') || currentSectionTpl || defaultGroupName || `${state || 'PAN India'} ${prod} Base`.trim();
    const isMl = /multi[_\s-]*lang/i.test(colSrc >= 0 ? cell(colSrc) : '') || /multi[_\s-]*lang/i.test(langRaw);
    const mediaSource = isMl ? 'multi_lang' : (colSrc >= 0 ? cell(colSrc) : 'drive');
    const offerPool = prod === 'BOTH' ? Array.from(new Set([...(offersByProduct.AT || []), ...(offersByProduct.MT || [])])) : (offersByProduct[prod] || []);
    const offer = matchOfferFolderName(offerRaw, offerPool);
    const key = `${grpName.toLowerCase()}::${String(state || '').toLowerCase()}::${prod}`;
    if (!groupsMap.has(key)) {
      groupsMap.set(key, {
        name: grpName,
        state: state || defaultState || 'PAN India',
        product: prod,
        notes: sheetTabTitle ? `Imported from "${sheetTabTitle}"` : 'Imported from sheet/CSV',
        adsets: []
      });
    }
    groupsMap.get(key).adsets.push(normalizeBaseGroupAdSet({
      product: prod,
      offer,
      lang: langRaw,
      mediaSource,
      adsCount: colAds >= 0 ? cell(colAds) : ((!hasTopHeader && !isSectionedStateTab && row[3]) ? cell(3) : undefined),
      driveStartNum: colStart >= 0 ? cell(colStart) : undefined,
      maxCpt: colCpt >= 0 ? cell(colCpt) : undefined,
      customName: colName >= 0 ? cell(colName) : ''
    }, prod));
  }
  return Array.from(groupsMap.values()).filter(g => g.adsets.length > 0);
}

function runGsheetsCli(args) {
  return new Promise((resolve, reject) => {
    const isWin = process.platform === 'win32';
    const bin = isWin ? 'gsheets.cmd' : 'gsheets';
    const finalArgs = isWin
      ? args.map(a => (/[\s&|<>^()"]/.test(String(a)) ? `"${String(a).replace(/"/g, '\\"')}"` : String(a)))
      : args;
    execFile(bin, finalArgs, { timeout: 25000, shell: isWin }, (err, stdout, stderr) => {
      if (err) {
        const msg = String(stderr || stdout || err.message || 'gsheets CLI error').trim();
        return reject(new Error(msg));
      }
      try {
        resolve(JSON.parse(stdout || '{}'));
      } catch {
        reject(new Error(String(stdout || stderr || 'Unexpected gsheets output').trim()));
      }
    });
  });
}

async function buildBootstrapPayload(session) {
  const st = loadStore();
  const [atOffers, mtOffers] = await Promise.all([
    getRootsForProduct('AT', true).catch(() => []),
    getRootsForProduct('MT', true).catch(() => [])
  ]);
  return {
    ok: true,
    user: {
      username: session.username,
      displayName: session.displayName,
      role: session.role,
      adminUnlocked: session.adminUnlocked
    },
    teamStatus: getTeamStatusPayload(),
    accounts: getAccountPublicList(),
    products: ['AT', 'MT', 'BOTH'],
    offersByProduct: { AT: atOffers, MT: mtOffers },
    states: (st.locations && st.locations.length ? st.locations.map(l => l.name) : LOCATION_PRESETS),
    locations: (st.locations || []).map(summarizeLocationForBootstrap),
    languages: [],
    igPresets: st.igPresets,
    adCopies: st.adCopies,
    mtAdCopies: st.mtAdCopies || {},
    driveMemory: getDriveMemoryStats(),
    attributions: ['7-1-1', '1-1-1'],
    placements: ['Feed + Story + Reels (Dominant)', 'Feed + Reels', 'Feed Only', 'Automatic (Advantage+)'],
    partnerships: ['Auto', 'ON', 'OFF'],
    stateAllowedLangs: getEffectiveStateLangMap(),
    baseGroups: st.baseGroups || [],
    driveRoots: {
      AT: getEffectiveDriveRoot('AT'),
      MT: getEffectiveDriveRoot('MT')
    },
    topAdsAutoScan: getTopAdsAutoScanConfig(),
    topAdsLastScannedAt: (getLastTopAdsScan(session.username) && getLastTopAdsScan(session.username).scannedAt) || 0,
    userPrefs: getUserPrefs(session.username),
    panelViews: getUserPanelViews(session.username),
    queues: getQueuesSnapshot(),
    dailyCounters: getDailyCounters(),
    stagedQueue: st.stagedQueue || [],
    launchHistory: (st.launchHistory || []).slice(-25).reverse(),
    teamActivity: (st.teamActivity || []).slice(0, 40)
  };
}

async function handleValidateQueue(items, session) {
  const st = loadStore();
  const list = Array.isArray(items) ? items : [];
  const results = [];

  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    const acctName = String(item.accountName || '').trim().toUpperCase();
    const acct = st.accounts[acctName];
    const errors = [];
    const warnings = [];

    const pct = Math.round(((i + 0.4) / Math.max(1, list.length)) * 100);
    broadcast('progress', { owner: session.username, pct, label: `Validating "${item.campName}" (${i + 1}/${list.length})...` });

    if (!acct || !acct.token || !acct.id) {
      errors.push(`Account "${acctName}" is missing credentials.`);
    } else {
      if (!acct.pixel) warnings.push('No Pixel ID configured yet (auto-discovers at launch).');
      if (!acct.page) warnings.push('No Facebook Page ID configured yet (auto-discovers at launch).');
    }

    const destUrl = acct ? effectiveDestUrl(acct, item.destUrl, item.product || 'AT') : String(item.destUrl || '').trim(); // account URL wins
    if (!/^https?:\/\/.+\..+/i.test(destUrl)) {
      errors.push('Destination URL is missing or invalid.');
    }

    const budget = parseFloat(item.budget);
    if (isNaN(budget) || budget <= 0) {
      errors.push('Daily budget must be greater than ₹0.');
    }

    const adsets = item.adsets || [];
    if (!adsets.length) errors.push('At least one Ad Set is required.');

    let totalCreatives = 0;
    let pairedCreatives = 0;
    let videoCreatives = 0;

    // Validate ad sets concurrently within the campaign for speed
    await Promise.all(adsets.map(async (as, aIdx) => {
      const prod = String(as.product || item.product || 'AT').toUpperCase();
      const offer = String(as.offer || '').trim();
      const lang = String(as.lang || '').trim();
      const driveAdNumbers = parseAdNumbersList(as.driveAdNumbers || as.driveAdNumbersText || '');
      const startNum = driveAdNumbers.length ? driveAdNumbers[0] : (parseInt(as.driveStartNum, 10) || 1);
      const adsCount = driveAdNumbers.length ? Math.min(50, driveAdNumbers.length) : (parseInt(as.adsCount || item.adsCount, 10) || 6);

      let found = [];
      let reason = 'OK';
      if (as.mediaSource === 'local' && as.localFiles && as.localFiles.length) {
        found = groupLocalFiles(as.localFiles).slice(0, adsCount);
      } else if (as.mediaSource === 'top_ads') {
        const uKey = session && session.username ? session.username : '';
        const last = getLastTopAdsScan(uKey);
        const allTopPool = [...(last.ads || []), ...(last.backupAds || [])];
        const byUid = new Map();
        for (const x of allTopPool) {
          if (x.uid) byUid.set(String(x.uid), x);
          if (x.adId) byUid.set(String(x.adId), x);
        }
        const wantIds = Array.isArray(as.topAdIds) ? as.topAdIds.map(String) : [];
        let pool = wantIds.length
          ? wantIds.map(id => byUid.get(id)).filter(Boolean)
          : queryCachedTopAds({ product: prod, offer, lang, maxCpt: as.maxCpt || 250, includeBackups: true, backupCpt: as.backupCpt || 350, minBackupSales: as.backupMinSales || 1, userKey: uKey });
        if (!wantIds.length && driveAdNumbers.length) {
          const wantNumSet = new Set(driveAdNumbers);
          const filteredByNum = pool.filter(x => wantNumSet.has(Number(x.num) || adNumberFromName(x.adName)));
          if (filteredByNum.length) pool = filteredByNum;
        }
        const topPicked = pool.slice(0, adsCount);
        const needDrive = Math.max(0, adsCount - topPicked.length);
        let driveFill = [];
        let driveReason = '';
        if (needDrive > 0 && offer && lang) {
          const usedNums = new Set(topPicked.map(x => Number(x.num) || adNumberFromName(x.adName)).filter(n => n > 0));
          const driveRes = await listFilesInDriveFolder(prod, offer, lang, 1, { adNumbers: driveAdNumbers }).catch(e => ({ files: [], reason: e.message }));
          driveFill = (driveRes.files || []).filter(g => !usedNums.has(Number(g.num))).slice(0, needDrive);
          driveReason = driveRes.reason || '';
        }
        found = [...topPicked, ...driveFill];
        reason = found.length
          ? 'OK'
          : `No Top Ads (≤ ₹${as.backupCpt || 350}) or Drive creatives found for ${prod} / ${offer} / ${lang}${driveReason ? ` (${driveReason})` : ''}`;
      } else if (as.mediaSource === 'multi_lang') {
        if (!offer) {
          reason = 'Missing Drive Root folder';
        } else {
          const m = await resolveAdSetMediaGroups({
            mediaSource: 'multi_lang',
            product: prod,
            offer,
            state: item.state || 'PAN India',
            driveStartNum: startNum,
            driveAdNumbers,
            adsCount,
            multiLangMode: as.multiLangMode || 'auto'
          });
          found = m.groups || [];
          reason = m.reason || 'OK';
        }
      } else if (!offer || !lang) {
        reason = !offer ? 'Missing Drive Root folder' : `No Language subfolder selected under "${offer}"`;
      } else {
        const mediaRes = await resolveAdSetMediaGroups({
          product: prod,
          offer,
          lang,
          adsCount,
          driveStartNum: startNum,
          driveAdNumbers,
          mediaSource: 'drive',
          driveOrder: as.driveOrder || item.driveOrder || ''
        }, { acct });
        found = mediaRes.groups || [];
        reason = mediaRes.reason || 'OK';
      }

      if (!found.length) {
        warnings.push(`Ad Set ${aIdx + 1} (${prod} / ${offer} / ${lang}): will be skipped/removed (no files — ${reason}).`);
      } else {
        if (found.length < adsCount) {
          warnings.push(`Ad Set ${aIdx + 1}: Requested ${adsCount} ads, found ${found.length}.`);
        }
        found.forEach(g => {
          totalCreatives++;
          if (g.isPair) pairedCreatives++;
          else if (g.type === 'video') videoCreatives++;
        });
      }
    }));

    if (totalCreatives === 0 && adsets.length > 0) {
      errors.push('No creatives found in Drive or local uploads for any Ad Set in this campaign.');
    }
    if (acct && acct.partner === false && String(item.partnership || '').toUpperCase() === 'ON') {
      warnings.push(`${acctName} has no partnership permission — Partnership will publish OFF (Own Page).`);
    }

    const valRes = {
      uid: item.uid,
      ok: errors.length === 0,
      errors,
      warnings,
      totalCreatives,
      pairedCreatives,
      videoCreatives
    };
    results.push(valRes);

    const qIdx = st.stagedQueue.findIndex(q => q.uid === item.uid);
    if (qIdx >= 0) {
      st.stagedQueue[qIdx].validation = valRes;
      st.stagedQueue[qIdx].status = valRes.ok ? (warnings.length ? 'warning' : 'validated') : 'error';
      st.stagedQueue[qIdx].statusText = valRes.ok ? (warnings.length ? 'Valid (With Warnings)' : 'Validated Ready') : 'Validation Failed';
    }
    broadcast('log', {
      owner: session.username,
      type: valRes.ok ? 'success' : 'error',
      msg: valRes.ok
        ? `✓ "${item.campName}": Verified ${totalCreatives} creative(s) ready (${pairedCreatives} paired, ${videoCreatives} video).`
        : `✗ "${item.campName}": ${errors.join(' | ')}`
    });
  }

  saveStore(st);
  broadcast('progress', { owner: session.username, pct: 100, label: 'Validation complete.' });
  return { ok: results.every(r => r.ok), results };
}

function resolveExistingCheckpoint(storedItem, { resumeMode = false } = {}) {
  if (!storedItem || typeof storedItem !== 'object') return null;
  const cp = (storedItem.launchCheckpoint && typeof storedItem.launchCheckpoint === 'object')
    ? storedItem.launchCheckpoint
    : null;
  const cpCampId = cp && cp.campaignId ? String(cp.campaignId) : '';
  const resCampId = (storedItem.result && storedItem.result.campaignId) ? String(storedItem.result.campaignId) : '';
  const campId = cpCampId || resCampId;
  if (!campId) return null;
  const hasUnfinishedState = resumeMode
    || (cp && !cp.completed)
    || ['warning', 'stopped', 'error'].includes(storedItem.status);
  if (!hasUnfinishedState) return null;
  return {
    ...(cp || {}),
    campaignId: campId,
    completed: false,
    completedAdsets: Array.isArray(cp && cp.completedAdsets) ? cp.completedAdsets : []
  };
}

async function handleLaunchQueue(items, launchStatus = 'ACTIVE', session, job, opts = {}) {
  const st = loadStore();
  const list = Array.isArray(items) ? items : [];
  const launchResults = [];
  const uploadCache = new Map();
  const jobId = job.jobId;
  const shouldStop = () => isJobStopped(jobId);
  const resumeMode = !!(opts && opts.resumeMode);
  const logSheetEvent = (item, fields = {}) => {
    if (!item || item.source !== 'sheet') return;
    try {
      appendActivity({
        cat: 'sheet_launch',
        jobId,
        user: session.displayName || '',
        source: item.sheetTitle || 'Google Sheet / Excel',
        ...fields
      });
    } catch {}
  };

  // 1) Pre-read & resolve all queued campaigns' specs + Drive/local/TopAds groups UPFRONT cleanly
  broadcast('progress', { jobId, owner: session.username, pct: 3, label: `Pre-reading ${list.length} campaign(s) & media index...` });
  const preparedMap = new Map();
  const uniqueDriveFiles = new Map();
  let totalBatchAdsets = 0;

  await runBoundedPool(list, 10, async item => {
    const acctName = String(item.accountName || '').trim().toUpperCase();
    const acct = st.accounts[acctName] || {};
    const storedItem = (st.stagedQueue || []).find(q => q.uid === item.uid) || item;
    const rawAdsets = (storedItem && Array.isArray(storedItem.adsets) && storedItem.adsets.length ? storedItem.adsets : item.adsets) || [];
    const existingCp = resolveExistingCheckpoint(storedItem, { resumeMode });
    const effLaunchStatus = (existingCp && existingCp.launchStatus) ? existingCp.launchStatus : (storedItem.launchStatus || launchStatus);

    const campSpec = {
      accountName: acctName,
      product: String(storedItem.product || 'AT').toUpperCase(),
      // Saved location + places/pin codes picked in the launch form ("||" parts are merged by resolveGeo)
      state: storedItem.includeExtra
        ? (storedItem.includeOnly ? String(storedItem.includeExtra) : `${String(storedItem.state || 'APTS')}||${storedItem.includeExtra}`)
        : String(storedItem.state || 'APTS'),
      excludeState: [String(storedItem.excludeState || '').trim(), String(storedItem.excludeExtra || '').trim()].filter(Boolean).join('||'),
      budgetMode: String(storedItem.budgetMode || 'ABO').toUpperCase(),
      ig: String(storedItem.ig || 'IG 1'),
      campName: String(storedItem.campName || computeCampName(storedItem.product, storedItem.state, storedItem.ig, storedItem.budgetMode, storedItem.campNum || 'Camp 1')),
      budget: parseFloat(storedItem.budget) || 500,
      bidStrategy: String(storedItem.bidStrategy || 'Cost Cap'),
      bid: parseFloat(storedItem.bid) || 0,
      advAudience: String(storedItem.advAudience || 'OFF (Recommended)'),
      ageMin: parseInt(storedItem.ageMin, 10) || 24,
      ageMax: parseInt(storedItem.ageMax, 10) || 64,
      gender: String(storedItem.gender || 'ALL').toUpperCase(),
      placements: String(storedItem.placements || 'Feed + Story + Reels (Dominant)'),
      partnership: String(storedItem.partnership || 'Auto'),
      valueRule: String(storedItem.valueRule || 'None'),
      attribution: String(storedItem.attribution || '7-1-1'),
      goal: String(storedItem.goal || 'CPT').toUpperCase() === 'ROAS' ? 'ROAS' : 'CPT',
      minRoas: parseFloat(storedItem.minRoas) || 0,
      destUrl: effectiveDestUrl(acct, storedItem.destUrl, storedItem.product || 'AT'),
      _explicitDestUrl: String(storedItem.destUrl || '').trim(),
      driveOrder: storedItem.driveOrder || acct.driveOrder || 'asc',
      launchStatus: effLaunchStatus === 'PAUSED' ? 'PAUSED' : 'ACTIVE'
    };

    const preparedAdsets = await Promise.all(rawAdsets.map(async (as, aIdx) => {
      const driveAdNumbers = parseAdNumbersList(as.driveAdNumbers || as.driveAdNumbersText || '');
      const subSpec = {
        ...campSpec,
        product: normalizeProductChoice(as.product, campSpec.product),
        driveOrder: as.driveOrder || campSpec.driveOrder || acct.driveOrder || 'asc',
        offer: String(as.offer || '').trim(),
        lang: String(as.lang || '').trim(),
        budget: parseFloat(as.budget || campSpec.budget) || 500,
        bidStrategy: String(as.bidStrategy || campSpec.bidStrategy),
        bid: parseFloat(as.bid !== undefined && as.bid !== '' ? as.bid : campSpec.bid) || 0,
        adsCount: driveAdNumbers.length ? Math.min(50, driveAdNumbers.length) : (parseInt(as.adsCount || storedItem.adsCount, 10) || 6),
        driveStartNum: driveAdNumbers.length ? driveAdNumbers[0] : (parseInt(as.driveStartNum, 10) || 1),
        driveAdNumbers,
        mediaSource: as.mediaSource || 'drive',
        multiLangMode: as.multiLangMode || 'auto',
        localFiles: as.localFiles || [],
        topAdIds: Array.isArray(as.topAdIds) ? as.topAdIds : [],
        maxCpt: parseFloat(as.maxCpt) || 250,
        backupCpt: parseFloat(as.backupCpt) || 350,
        backupMinSales: parseInt(as.backupMinSales, 10) || 1,
        asName: String(as.asName || computeAdsetName(as.product || campSpec.product, as.offer, as.lang, aIdx + 1))
      };
      try {
        if (subSpec.mediaSource === 'mixed') {
          // Pin campaigns: given top / real-sale ads first, Drive creatives fill the rest
          const rows = (Array.isArray(as.topAdRows) ? as.topAdRows : []).slice(0, subSpec.adsCount || 6);
          const need = Math.max(0, (subSpec.adsCount || 6) - rows.length);
          let driveGroups = [];
          let driveReason = '';
          if (need > 0 && subSpec.offer) {
            try {
              const m = await resolveAdSetMediaGroups({ ...subSpec, mediaSource: 'drive', adsCount: need }, { acct });
              driveGroups = (m.groups || []).slice(0, need);
              driveReason = m.reason || '';
            } catch (e) {
              driveReason = e.message || 'Drive lookup failed';
            }
          }
          const groups = [...rows, ...driveGroups];
          return { aIdx, raw: as, subSpec, topAdsList: rows, driveGroups, groups, reason: groups.length ? 'OK' : `No top/real-sale ads and no Drive creatives for ${subSpec.offer} / ${subSpec.lang}${driveReason ? ` (${driveReason})` : ''}` };
        }
        if (subSpec.mediaSource === 'top_ads') {
          const uKey = session && session.username ? session.username : '';
          const last = getLastTopAdsScan(uKey);
          const allTopPool = [...(last.ads || []), ...(last.backupAds || [])];
          const byUid = new Map();
          for (const x of allTopPool) {
            if (x.uid) byUid.set(String(x.uid), x);
            if (x.adId) byUid.set(String(x.adId), x);
          }
          const wantIds = subSpec.topAdIds.map(String);
          const pool = wantIds.length
            ? wantIds.map(id => byUid.get(id)).filter(Boolean)
            : queryCachedTopAds({
              product: subSpec.product,
              offer: subSpec.offer,
              lang: subSpec.lang,
              maxCpt: subSpec.maxCpt,
              includeBackups: true,
              backupCpt: subSpec.backupCpt,
              minBackupSales: subSpec.backupMinSales,
              userKey: uKey
            });
          const adsGoal = subSpec.adsCount || 6;
          const chosen = pool.slice(0, adsGoal);
          const needDrive = Math.max(0, adsGoal - chosen.length);
          let driveGroups = [];
          let driveReason = '';
          if (needDrive > 0 && subSpec.offer && subSpec.lang) {
            try {
              const usedNums = new Set(chosen.map(x => Number(x.num) || adNumberFromName(x.adName)).filter(n => n > 0));
              const m = await resolveAdSetMediaGroups({ ...subSpec, mediaSource: 'drive', driveStartNum: 1, adsCount: adsGoal }, { acct });
              driveGroups = (m.groups || []).filter(g => !usedNums.has(Number(g.num)));
              driveReason = m.reason || '';
            } catch (e) {
              driveReason = e.message || 'Drive lookup failed';
            }
          }
          const combined = [...chosen, ...driveGroups.slice(0, needDrive)];
          return {
            aIdx,
            raw: as,
            subSpec,
            topAdsList: chosen,
            driveGroups,
            groups: combined,
            reason: combined.length ? 'OK' : `No Top Ads (≤ ₹${subSpec.backupCpt}) or Drive creatives for ${subSpec.product} / ${subSpec.offer} / ${subSpec.lang}${driveReason ? ` (${driveReason})` : ''}`
          };
        }
        const mediaRes = await resolveAdSetMediaGroups(subSpec, { acct });
        return { aIdx, raw: as, subSpec, topAdsList: null, groups: mediaRes.groups || [], wrapResets: mediaRes.wrapResets || [], reason: mediaRes.reason || 'OK' };
      } catch (e) {
        return { aIdx, raw: as, subSpec, topAdsList: null, groups: [], reason: e.message || 'Drive lookup failed' };
      }
    }));

    const skippedAdsets = [];
    const validEntries = [];
    for (const entry of preparedAdsets) {
      if (!entry.groups.length) {
        skippedAdsets.push({ name: entry.subSpec.asName, reason: entry.reason });
      } else {
        validEntries.push(entry);
        const driveOnlyGroups = Array.isArray(entry.driveGroups)
          ? entry.driveGroups.slice(0, Math.max(0, (entry.subSpec.adsCount || 6) - (entry.topAdsList ? entry.topAdsList.length : 0)))
          : (entry.subSpec.mediaSource === 'top_ads' ? [] : entry.groups.slice(0, entry.subSpec.adsCount || 6));
        for (const grp of driveOnlyGroups) {
          if (!grp) continue;
          const filesToWarm = [grp.primaryFile, grp.fb, grp.ig, grp.main, grp.thumb];
          if (grp.isMultiLang && Array.isArray(grp.items)) {
            grp.items.forEach(it => {
              if (it && it.group) filesToWarm.push(it.group.primaryFile, it.group.fb, it.group.ig);
            });
          }
          for (const f of filesToWarm) {
            if (!f || !f.id || f.source === 'local' || f.local) continue;
            const fid = String(f.id);
            const assetKind = f.type === 'video' ? 'vid' : 'img';
            const alreadyInMetaAcct = !!getCachedAccountAsset(acctName, assetKind, fid);
            if (!alreadyInMetaAcct && !hasDriveTempFile(fid) && !uniqueDriveFiles.has(fid)) {
              uniqueDriveFiles.set(fid, f);
            }
          }
        }
      }
    }

    totalBatchAdsets += validEntries.length;
    preparedMap.set(item.uid, { storedItem, rawAdsets, existingCp, campSpec, validEntries, skippedAdsets });
  });

  // Pre-warm only uncached Drive files (bounded to 2 in RAM & first 12 files so launch starts immediately without OOM spikes)
  if (uniqueDriveFiles.size > 0 && !shouldStop()) {
    const driveList = Array.from(uniqueDriveFiles.values()).slice(0, 12);
    let dlDone = 0;
    broadcast('log', { jobId, owner: session.username, type: 'info', msg: `💾 Pre-warming ${driveList.length} new Drive media file(s)${uniqueDriveFiles.size > 12 ? ` (${uniqueDriveFiles.size - 12} more stream on-demand)` : ''} into Tier-1 temp disk cache...` });
    await runBoundedPool(driveList, 2, async fObj => {
      if (shouldStop()) return;
      try {
        await downloadMediaBuffer(fObj);
      } catch {
        // Ignore here; individual ad creation reports exact error if persistent
      } finally {
        dlDone++;
        const warmPct = 4 + Math.round((dlDone / driveList.length) * 6);
        broadcast('progress', { jobId, owner: session.username, pct: warmPct, label: `Media cache warm: ${dlDone}/${driveList.length} file(s)...` });
      }
    });
  }

  // Group items by account so up to 5 independent-token accounts launch in parallel while holding per-account locks
  const byAcct = new Map();
  for (const item of list) {
    const acctName = String(item.accountName || '').trim().toUpperCase();
    if (!byAcct.has(acctName)) byAcct.set(acctName, []);
    byAcct.get(acctName).push(item);
  }

  const targetAccts = Array.from(byAcct.keys()).map(name => ({ name, ...(st.accounts[name] || {}) }));
  let completedCamps = 0;
  let completedBatchAdsets = 0;
  const effectiveTotalAdsets = Math.max(1, totalBatchAdsets);

  const reportAdsetProgress = (labelOverride) => {
    const pct = Math.min(98, Math.max(10, 10 + Math.round((completedBatchAdsets / effectiveTotalAdsets) * 88)));
    broadcast('progress', {
      jobId,
      owner: session.username,
      pct,
      label: labelOverride || `Processed ${completedBatchAdsets}/${effectiveTotalAdsets} Ad Set(s) (${completedCamps}/${list.length} camp)...`
    });
  };

  try {
    broadcast('progress', { jobId, owner: session.username, pct: 10, label: `${resumeMode ? 'Resuming' : 'Starting'} ${list.length} campaign(s) · ${effectiveTotalAdsets} Ad Set(s) [${launchStatus}]...` });

    // Smart Parallel Account Queue: up to 5 unblocked independent-token accounts simultaneously
    await runAccountQueue({
      accts: targetAccts,
      itemsByAcct: byAcct,
      jobId,
      concurrency: Math.min(5, Math.max(1, targetAccts.length)),
      lockInfo: (acct, n) => ({ holder: session.displayName, task: resumeMode ? 'Resuming' : 'Launching', detail: `${n} campaign(s)` }),
      shouldStop,
      say: msg => broadcast('log', { jobId, owner: session.username, type: 'info', msg }),
      onGiveUp: (acct, remItems, reason) => {
        for (const item of remItems) {
          const patch = {
            status: 'warning',
            statusText: reason,
            validation: { ok: false, errors: [reason], warnings: [] }
          };
          updateQueueItemPatch(item.uid, patch);
          broadcast('item_update', { uid: item.uid, ...patch });
          launchResults.push({ ok: false, uid: item.uid, error: reason });
        }
      }
    }, async (acct, acctItems, ctx) => {
      const acctName = acct.name;
      try {
        if (!acct || !acct.token || !acct.id) {
          throw new Error(`Account "${acctName}" missing credentials.`);
        }
        if (!acct.pixel || !acct.page) {
          broadcast('log', { jobId, owner: session.username, type: 'info', msg: `⚡ Auto-discovering Pixel & Page ID for ${acctName}...` });
          await verifyAccountHealth(acctName);
        }
        await resolveAccountPageId(acct, shouldStop);
        let sheetTodayCampsPromise = null;
        const getAcctCampaignsForTodayCheck = () => {
          if (!sheetTodayCampsPromise) {
            const actId = normalizeActId(acct.id);
            sheetTodayCampsPromise = (async () => {
              const list = [];
              await fetchAllMeta(
                `/${actId}/campaigns?fields=id,name,status,effective_status,created_time&limit=200`,
                acct.token,
                row => { if (row && row.id) list.push(row); },
                { accountName: acctName, shouldStop }
              ).catch(() => {});
              return list;
            })();
          }
          return sheetTodayCampsPromise;
        };

        // Run 1 campaign at a time cleanly per account & 1 Ad Set sequentially per campaign (media already pre-warmed + cached per account)
        const launchOne = async (item) => {
          if (shouldStop()) {
            broadcast('log', { jobId, owner: session.username, type: 'error', msg: `🛑 Job stopped — skipped campaign ${item.campName} on ${acctName}.` });
            return { ok: false, stopped: true };
          }
          if (ctx.shouldPark && ctx.shouldPark()) {
            return { ok: false, parked: true };
          }

          const latestSt = loadStore();
          const latestItem = (latestSt.stagedQueue || []).find(q => q.uid === item.uid) || item;
          const prep = preparedMap.get(item.uid) || {};
          const rawAdsets = prep.rawAdsets || item.adsets || [];
          const existingCp = resolveExistingCheckpoint(latestItem, { resumeMode }) || prep.existingCp || null;

          let targetCampId = null;
          let cp = null;
          const createdAdsets = [];
          const skippedAdsets = [...(prep.skippedAdsets || [])];
          let totalAds = 0;

          const updateItemState = (patch, saveOpts = null) => {
            const isTransientTick = !saveOpts && patch && patch.status === 'launching' && !patch.launchCheckpoint;
            updateQueueItemPatch(item.uid, patch, saveOpts || (isTransientTick ? { defer: true } : {}));
            broadcast('item_update', { uid: item.uid, ...patch });
          };

          updateItemState({ status: 'launching', statusText: `${existingCp ? 'Checking resume state' : 'Preparing'} (${session.displayName})...` });
          updateAccountLock(acctName, `Launching ${acctItems.length} camp(s) · ${item.campName}`);

          try {
            const campSpec = prep.campSpec;
            const validEntries = prep.validEntries || [];

            for (const s of skippedAdsets) {
              broadcast('log', { jobId, owner: session.username, type: 'error', msg: `⚠️ Removed/Skipped AdSet "${s.name}" (not created): ${s.reason}` });
            }

            if (!rawAdsets.length) {
              throw new Error('No Ad Sets configured in campaign.');
            }
            if (!validEntries.length) {
              throw new Error(`All ${rawAdsets.length} Ad Set(s) had no Drive/local creatives (${skippedAdsets.map(s => `${s.name}: ${s.reason}`).join('; ')}).`);
            }

            // Pre-resolve geo, exclude geo & IG targeting once per campaign
            const [preGeo, preExcludeGeo, preIG] = await Promise.all([
              resolveGeo(campSpec.state, acct.token),
              resolveExcludeGeo(campSpec.excludeState, acct.token, campSpec.state),
              campSpec.ig && !/broad/i.test(campSpec.ig) ? resolveIGTargeting(campSpec.ig, acct.token, acct.id) : Promise.resolve(null)
            ]);

            // Check checkpoint resume state if a prior run left a campaign shell on Meta
            const doneByAIdx = new Map();
            const skippedTodaySet = new Set();
            let resumedFromCheckpoint = false;
            let reusedTodayCamp = false;
            const todayYmd = todayIstYmd();

            if (existingCp && existingCp.campaignId) {
              broadcast('log', { jobId, owner: session.username, type: 'info', msg: `🔄 Inspecting checkpoint Campaign ${existingCp.campaignId} ("${campSpec.campName}") on ${acctName}...` });
              const campState = await fetchCampaignResumeState(acct, existingCp.campaignId);
              if (campState.exists) {
                targetCampId = String(existingCp.campaignId);
                resumedFromCheckpoint = true;
                if (campSpec.campName && campState.campaign && campState.campaign.name && campState.campaign.name !== campSpec.campName) {
                  await metaRequest(`/${targetCampId}`, 'POST', { name: campSpec.campName }, acct.token, 1, { accountName: acct.name, shouldStop, entityType: 'campaign', entityId: targetCampId }).catch(() => {});
                }

                const liveById = new Map();
                const liveByName = new Map();
                for (const las of campState.adsets) {
                  liveById.set(String(las.id), las);
                  if (!liveByName.has(las.name)) liveByName.set(las.name, []);
                  liveByName.get(las.name).push(las);
                }

                // 1) Always delete any in-progress partial Ad Sets if execution stopped/crashed inside them
                const leftoverPartials = [];
                if (existingCp.activeAdset && existingCp.activeAdset.adsetId) {
                  leftoverPartials.push(existingCp.activeAdset);
                }
                if (existingCp.activeAdsets && typeof existingCp.activeAdsets === 'object') {
                  for (const val of Object.values(existingCp.activeAdsets)) {
                    if (val && val.adsetId) leftoverPartials.push(val);
                  }
                }
                for (const lp of leftoverPartials) {
                  if (!liveById.has(String(lp.adsetId))) continue;
                  const partialAs = liveById.get(String(lp.adsetId));
                  const partialCount = partialAs.adsList.length;
                  broadcast('log', { jobId, owner: session.username, type: 'info', msg: `🗑️ Deleting incomplete partial AdSet "${partialAs.name}" (ID: ${partialAs.id}, ${partialCount} ad(s)) before continuing cleanly...` });
                  await deleteAdSetCompletely(acct, partialAs.id, partialAs.adsList.map(a => a.id));
                  appendLaunchLog({
                    account: acctName,
                    campaignName: campSpec.campName,
                    campaignId: targetCampId,
                    adsetName: partialAs.name,
                    adsetId: partialAs.id,
                    stage: 'DELETE_PARTIAL_ADSET',
                    status: 'warning',
                    detail: `Deleted incomplete Ad Set "${partialAs.name}" (${partialCount} partial ad(s)) to restart cleanly.`
                  });
                  liveById.delete(String(partialAs.id));
                  if (liveByName.has(partialAs.name)) {
                    liveByName.set(partialAs.name, liveByName.get(partialAs.name).filter(x => String(x.id) !== String(partialAs.id)));
                  }
                }

                // 2) Reconcile completed Ad Sets vs any leftover partial Meta Ad Sets with matching names
                const cpDoneList = Array.isArray(existingCp.completedAdsets) ? existingCp.completedAdsets : [];
                for (const entry of validEntries) {
                  const asName = entry.subSpec.asName;
                  const partnerMult = entry.subSpec.mediaSource === 'top_ads'
                    ? 1
                    : resolvePartnershipModes(acct, entry.subSpec.partnership).length;
                  const expectedAds = Math.min(entry.subSpec.adsCount || 6, entry.groups.length) * partnerMult;

                  const cpMatch = cpDoneList.find(c => c.aIdx === entry.aIdx || c.asName === asName);
                  const cpLive = cpMatch && cpMatch.adsetId ? liveById.get(String(cpMatch.adsetId)) : null;

                  if (cpLive && cpLive.adsList.length >= Math.max(1, expectedAds)) {
                    const adIds = cpLive.adsList.map(a => String(a.id));
                    doneByAIdx.set(entry.aIdx, { name: asName, id: cpLive.id, adIds, _raw: entry.raw });
                    createdAdsets.push(doneByAIdx.get(entry.aIdx));
                    totalAds += adIds.length;
                    continue;
                  }

                  // Inspect any live Ad Sets with matching name
                  const nameMatches = liveByName.get(asName) || [];
                  let recoveredComplete = false;
                  for (const cand of nameMatches) {
                    if (!recoveredComplete && cand.adsList.length >= Math.max(1, expectedAds)) {
                      const adIds = cand.adsList.map(a => String(a.id));
                      doneByAIdx.set(entry.aIdx, { name: asName, id: cand.id, adIds, _raw: entry.raw });
                      createdAdsets.push(doneByAIdx.get(entry.aIdx));
                      totalAds += adIds.length;
                      recoveredComplete = true;
                    } else {
                      broadcast('log', { jobId, owner: session.username, type: 'info', msg: `🗑️ Cleaning up incomplete AdSet "${cand.name}" (${cand.adsList.length}/${expectedAds} ads) before recreating...` });
                      await deleteAdSetCompletely(acct, cand.id, cand.adsList.map(a => a.id));
                      appendLaunchLog({
                        account: acctName,
                        campaignName: campSpec.campName,
                        campaignId: targetCampId,
                        adsetName: cand.name,
                        adsetId: cand.id,
                        stage: 'DELETE_PARTIAL_ADSET',
                        status: 'warning',
                        detail: `Deleted incomplete Ad Set "${cand.name}" (${cand.adsList.length}/${expectedAds} ads) on resume.`
                      });
                    }
                  }
                }

                broadcast('log', { jobId, owner: session.username, type: 'success', msg: `♻️ Resuming "${campSpec.campName}" (${targetCampId}): ${doneByAIdx.size}/${validEntries.length} Ad Set(s) already complete; ${validEntries.length - doneByAIdx.size} remaining.` });
                appendLaunchLog({
                  account: acctName,
                  campaignName: campSpec.campName,
                  campaignId: targetCampId,
                  stage: 'RESUME_START',
                  status: 'info',
                  detail: `Resuming campaign (${doneByAIdx.size}/${validEntries.length} completed Ad Sets kept, ${validEntries.length - doneByAIdx.size} to run).`
                });
              } else {
                broadcast('log', { jobId, owner: session.username, type: 'info', msg: `ℹ️ Checkpoint Campaign ${existingCp.campaignId} no longer exists on Meta — creating a fresh campaign.` });
              }
            }

            // Backend Sheet Rule: before creating a new Sheet campaign, check Meta to see if it (and its ad sets) were already launched today.
            if (!targetCampId && item.source === 'sheet' && !resumeMode) {
              const liveCamps = await getAcctCampaignsForTodayCheck();
              const targetNorm = normalizeMatchText(campSpec.campName);
              const targetCampIdHint = String(campSpec.campaignId || '').trim();
              const todayCamp = (targetCampIdHint && liveCamps.find(c => String(c.id) === targetCampIdHint && c.effective_status !== 'DELETED' && c.effective_status !== 'ARCHIVED'))
                || liveCamps.find(c =>
                  c.effective_status !== 'DELETED'
                  && c.effective_status !== 'ARCHIVED'
                  && isCreatedTodayIst(c.created_time, todayYmd)
                  && normalizeMatchText(c.name) === targetNorm
                )
                || null;
              if (todayCamp) {
                const todayState = await fetchCampaignResumeState(acct, todayCamp.id);
                if (todayState.exists && Array.isArray(todayState.adsets) && todayState.adsets.length) {
                  const campProd = /^mt\b|\bmt\b/i.test(campSpec.campName) ? 'MT' : (campSpec.product || 'AT');
                  for (const entry of validEntries) {
                    const matchedTodayAs = todayState.adsets.find(las => {
                      if (!isCreatedTodayIst(las.created_time, todayYmd)) return false;
                      if (!Array.isArray(las.adsList) || !las.adsList.length) return false;
                      return normalizeMatchText(las.name) === normalizeMatchText(entry.subSpec.asName)
                        || adsetMatchesSheetRow(las.name, { product: entry.subSpec.product, offer: entry.subSpec.offer, lang: entry.subSpec.lang, campProduct: campProd });
                    });
                    if (matchedTodayAs) {
                      skippedTodaySet.add(entry.aIdx);
                      broadcast('log', { jobId, owner: session.username, type: 'info', msg: `⏭️ [${acctName}] Skipping "${entry.subSpec.asName}" — already launched today (${matchedTodayAs.id}).` });
                      logSheetEvent(item, {
                        account: acctName,
                        campaign: campSpec.campName,
                        adset: entry.subSpec.asName,
                        target: entry.subSpec.asName,
                        targetId: String(matchedTodayAs.id),
                        action: 'SHEET_ADSET_SKIPPED_TODAY',
                        status: 'INFO',
                        detail: `Skipped "${entry.subSpec.asName}" — already launched today in campaign ${todayCamp.id}.`
                      });
                    }
                  }
                  if (skippedTodaySet.size >= validEntries.length) {
                    broadcast('log', { jobId, owner: session.username, type: 'info', msg: `⏭️ [${acctName}] Skipped "${campSpec.campName}" — all ${validEntries.length} ad set(s) already launched today (${todayCamp.id}).` });
                    updateItemState({
                      status: 'published',
                      statusText: `Skipped — all ${validEntries.length} ad set(s) already launched today`,
                      launchCheckpoint: null,
                      selected: false,
                      validation: { ok: true, errors: [], warnings: [`All ${validEntries.length} ad set(s) already launched today on Meta (${todayCamp.id}).`] },
                      result: { ok: true, skippedToday: true, campaignId: String(todayCamp.id), campaignName: campSpec.campName, totalAds: 0, adsets: [] }
                    });
                    appendLaunchLog({
                      account: acctName,
                      campaignName: campSpec.campName,
                      campaignId: String(todayCamp.id),
                      stage: 'CAMPAIGN_SKIPPED_TODAY',
                      status: 'info',
                      detail: `Skipped Sheet launch — all ${validEntries.length} ad set(s) already launched today.`
                    });
                    logSheetEvent(item, {
                      account: acctName,
                      campaign: campSpec.campName,
                      target: campSpec.campName,
                      targetId: String(todayCamp.id),
                      action: 'SHEET_CAMPAIGN_SKIPPED_TODAY',
                      status: 'INFO',
                      change: `0 launched · ${validEntries.length} skipped (today)`,
                      detail: `Skipped campaign "${campSpec.campName}" — all ${validEntries.length} ad set(s) already launched today.`
                    });
                    completedBatchAdsets += validEntries.length;
                    reportAdsetProgress();
                    ctx.markDone(item);
                    const skipRes = { ok: true, skippedToday: true, campaignId: String(todayCamp.id), campaignName: campSpec.campName, totalAds: 0, adsets: [] };
                    launchResults.push(skipRes);
                    return skipRes;
                  }
                  if (skippedTodaySet.size > 0) {
                    targetCampId = String(todayCamp.id);
                    reusedTodayCamp = true;
                    broadcast('log', { jobId, owner: session.username, type: 'info', msg: `♻️ [${acctName}] Campaign "${campSpec.campName}" (${targetCampId}) already exists today: skipping ${skippedTodaySet.size} launched-today set(s), launching ${validEntries.length - skippedTodaySet.size} remaining.` });
                    logSheetEvent(item, {
                      account: acctName,
                      campaign: campSpec.campName,
                      target: campSpec.campName,
                      targetId: targetCampId,
                      action: 'SHEET_CAMPAIGN_REUSE_TODAY',
                      status: 'INFO',
                      change: `${skippedTodaySet.size} skipped · ${validEntries.length - skippedTodaySet.size} remaining`,
                      detail: `Reusing today's Meta campaign ${targetCampId}; launching remaining ad set(s) only.`
                    });
                  }
                }
              }
            }

            if (!targetCampId) {
              broadcast('log', { jobId, owner: session.username, type: 'info', msg: `⏳ [1/3] Creating Campaign "${campSpec.campName}" (${validEntries.length}/${rawAdsets.length} valid AdSets) on ${acctName}...` });
              targetCampId = await createCampaignShell(acct, campSpec);
              broadcast('log', { jobId, owner: session.username, type: 'success', msg: `✅ Campaign Created! ID: ${targetCampId}` });
              appendLaunchLog({
                account: acctName,
                campaignName: campSpec.campName,
                campaignId: targetCampId,
                stage: 'CAMPAIGN_CREATED',
                status: 'info',
                detail: `Campaign created with ${validEntries.length} queued Ad Set(s) [${campSpec.launchStatus}].`
              });
              logSheetEvent(item, {
                account: acctName,
                campaign: campSpec.campName,
                target: campSpec.campName,
                targetId: String(targetCampId),
                action: 'SHEET_CAMPAIGN_CREATED',
                status: 'INFO',
                detail: `Campaign created with ${validEntries.length} queued Ad Set(s) [${campSpec.launchStatus}].`
              });
            }

            const actNum = String(acct.id || '').replace(/^act_/i, '');
            const adsManagerUrl = `https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${actNum}&selected_campaign_ids=${targetCampId}`;

            cp = {
              campaignId: targetCampId,
              campaignName: campSpec.campName,
              launchStatus: campSpec.launchStatus,
              totalAdsets: validEntries.length,
              completedAdsets: validEntries
                .filter(e => doneByAIdx.has(e.aIdx))
                .map(e => {
                  const d = doneByAIdx.get(e.aIdx);
                  return { aIdx: e.aIdx, asName: d.name, adsetId: d.id, adIds: d.adIds, adsCount: d.adIds.length, finishedAt: new Date().toISOString() };
                }),
              skippedAdsets: [...skippedAdsets],
              activeAdset: null,
              activeAdsets: {},
              completed: false,
              updatedAt: new Date().toISOString()
            };
            if (doneByAIdx.size > 0 || skippedTodaySet.size > 0) {
              completedBatchAdsets += doneByAIdx.size + skippedTodaySet.size;
              reportAdsetProgress();
            }
            updateItemState({
              status: 'launching',
              statusText: `${resumedFromCheckpoint ? 'Resuming' : (reusedTodayCamp ? 'Launching remaining' : 'Launching')} (${cp.completedAdsets.length}/${validEntries.length} Ad Sets)...`,
              launchCheckpoint: cp,
              result: { ok: false, partial: true, campaignId: targetCampId, campaignName: campSpec.campName, adsManagerUrl, totalAds, adsets: createdAdsets.map(({ _raw, ...rest }) => rest) }
            });

            // Launch remaining valid Ad Sets in parallel (3 at a time) inside each campaign
            let stoppedMidway = false;
            const pendingSlots = validEntries
              .map((entry, slot) => ({ entry, slot }))
              .filter(({ entry }) => !doneByAIdx.has(entry.aIdx) && !skippedTodaySet.has(entry.aIdx));

            await runBoundedPool(pendingSlots, 3, async ({ entry, slot }) => {
              if (shouldStop()) {
                stoppedMidway = true;
                return;
              }

              const hasVid = adSetHasVideoMedia(entry.topAdsList || entry.groups);
              const subSpec = {
                ...entry.subSpec,
                _preResolvedGeo: preGeo,
                _preResolvedExcludeGeo: preExcludeGeo,
                _preResolvedIG: preIG,
                _preResolvedGroups: entry.groups,
                _hasVideo: hasVid,
                valueRule: hasVid ? 'None' : entry.subSpec.valueRule
              };
              const partnerMult = subSpec.mediaSource === 'top_ads'
                ? 1
                : resolvePartnershipModes(acct, subSpec.partnership).length;
              const expectedAds = Math.min(subSpec.adsCount || 6, entry.groups.length) * partnerMult;

              updateAccountLock(acctName, `${campSpec.campName} · AdSet ${slot + 1}/${validEntries.length}`);
              broadcast('log', { jobId, owner: session.username, type: 'info', msg: `⚡ [AdSet ${slot + 1}/${validEntries.length}] Creating "${subSpec.asName}" (${entry.groups.length} group(s), ~${expectedAds} ad(s))...` });

              let adsetId = null;
              try {
                adsetId = await createAdSet(acct, subSpec, targetCampId);
                const activeMeta = {
                  aIdx: entry.aIdx,
                  asName: subSpec.asName,
                  adsetId: String(adsetId),
                  expectedAds,
                  startedAt: new Date().toISOString()
                };
                cp.activeAdsets[String(entry.aIdx)] = activeMeta;
                cp.activeAdset = activeMeta;
                cp.updatedAt = new Date().toISOString();
                updateItemState({
                  status: 'launching',
                  statusText: `Launching (${cp.completedAdsets.length}/${validEntries.length} · ${subSpec.asName})...`,
                  launchCheckpoint: cp
                }, { defer: true });
                broadcast('log', { jobId, owner: session.username, type: 'success', msg: `✅ AdSet Created! "${subSpec.asName}" (ID: ${adsetId})` });

                let adIds = [];
                if (subSpec.mediaSource === 'mixed') {
                  const rows = entry.topAdsList || [];
                  if (rows.length) {
                    const out = await deployTopAdsIntoAdSet({
                      tgtAcct: acct,
                      targetAdsetId: adsetId,
                      sourceAds: rows,
                      allAccountsMap: st.accounts,
                      partnershipMode: subSpec.partnership,
                      launchStatus: subSpec.launchStatus,
                      maxAds: rows.length,
                      uploadCache,
                      shouldStop,
                      onAdDone: (adNm, cnt, tot) => broadcast('log', { jobId, owner: session.username, type: 'info', msg: `   [${subSpec.asName}] Copied proven ad ${cnt}/${tot}: ${adNm}` })
                    });
                    for (let k = 0; k < (out.created || 0); k++) adIds.push(`top_${k + 1}`);
                    if (!out.created && out.errors && out.errors.length) {
                      broadcast('log', { jobId, owner: session.username, type: 'error', msg: `   [${subSpec.asName}] Proven ads not copied: ${out.errors[0]}` });
                    }
                  }
                  const dg = entry.driveGroups || [];
                  if (dg.length && !shouldStop()) {
                    const ids = await createAdsForAdSet(
                      acct,
                      { ...subSpec, mediaSource: 'drive', _preResolvedGroups: dg, adsCount: dg.length },
                      adsetId,
                      msg => broadcast('log', { jobId, owner: session.username, type: 'info', msg: `   [${subSpec.asName}] ${msg}` }),
                      shouldStop,
                      uploadCache
                    );
                    adIds.push(...(ids || []));
                  }
                } else if (subSpec.mediaSource === 'top_ads') {
                  const adsGoal = subSpec.adsCount || 6;
                  const rows = entry.topAdsList || [];
                  let topErrMsg = '';
                  if (rows.length) {
                    const out = await deployTopAdsIntoAdSet({
                      tgtAcct: acct,
                      targetAdsetId: adsetId,
                      sourceAds: rows,
                      allAccountsMap: st.accounts,
                      partnershipMode: subSpec.partnership,
                      launchStatus: subSpec.launchStatus,
                      maxAds: adsGoal,
                      keepOrder: true,
                      uploadCache,
                      shouldStop,
                      onAdDone: (adNm, cnt, tot) => broadcast('log', { jobId, owner: session.username, type: 'info', msg: `   [${subSpec.asName}] Published Top/Sales Ad ${cnt}/${tot}: ${adNm}` })
                    });
                    if (out.created > 0) {
                      adIds = Array.from({ length: out.created }, (_, k) => `top_${k + 1}`);
                    }
                    if (!out.created && ((out.errors && out.errors.length) || out.message)) {
                      topErrMsg = (out.errors && out.errors[0]) || out.message;
                    }
                  }
                  const needDrive = Math.max(0, adsGoal - adIds.length);
                  const dg = (entry.driveGroups || []).slice(0, needDrive);
                  if (dg.length && !shouldStop()) {
                    broadcast('log', { jobId, owner: session.username, type: 'info', msg: `   [${subSpec.asName}] Filling remaining ${dg.length} slot(s) from Drive number-wise (#${dg.map(x => x.num).join(', #')})...` });
                    try {
                      const ids = await createAdsForAdSet(
                        acct,
                        { ...subSpec, mediaSource: 'drive', _preResolvedGroups: dg, adsCount: dg.length },
                        adsetId,
                        msg => broadcast('log', { jobId, owner: session.username, type: 'info', msg: `   [${subSpec.asName}] ${msg}` }),
                        shouldStop,
                        uploadCache
                      );
                      adIds.push(...(ids || []));
                    } catch (drvErr) {
                      if (/Emergency Stop|STOPPED/i.test(drvErr.message || '')) throw drvErr;
                      if (!adIds.length) throw new Error(topErrMsg ? `${topErrMsg}; Drive: ${drvErr.message}` : drvErr.message);
                    }
                  } else if (!adIds.length && topErrMsg) {
                    throw new Error(topErrMsg);
                  }
                } else {
                  adIds = await createAdsForAdSet(
                    acct,
                    subSpec,
                    adsetId,
                    msg => broadcast('log', { jobId, owner: session.username, type: 'info', msg: `   [${subSpec.asName}] ${msg}` }),
                    shouldStop,
                    uploadCache
                  );
                }

                delete cp.activeAdsets[String(entry.aIdx)];
                cp.activeAdset = Object.values(cp.activeAdsets)[0] || null;

                if (!adIds.length) {
                  await deleteAdSetCompletely(acct, adsetId);
                  cp.skippedAdsets.push({ name: subSpec.asName, reason: '0 ads published — empty ad set removed' });
                  cp.updatedAt = new Date().toISOString();
                  updateItemState({ launchCheckpoint: cp });
                  skippedAdsets.push({ name: subSpec.asName, reason: '0 ads published — empty ad set removed' });
                  broadcast('log', { jobId, owner: session.username, type: 'error', msg: `⚠️ Removed empty AdSet "${subSpec.asName}" (0 ads created); continuing next.` });
                } else {
                  totalAds += adIds.length;
                  const doneObj = { name: subSpec.asName, id: String(adsetId), adIds, _raw: entry.raw };
                  createdAdsets.push(doneObj);
                  doneByAIdx.set(entry.aIdx, doneObj);

                  cp.completedAdsets.push({
                    aIdx: entry.aIdx,
                    asName: subSpec.asName,
                    adsetId: String(adsetId),
                    adIds,
                    adsCount: adIds.length,
                    finishedAt: new Date().toISOString()
                  });
                  cp.updatedAt = new Date().toISOString();
                  updateItemState({
                    status: 'launching',
                    statusText: `Launching (${cp.completedAdsets.length}/${validEntries.length} Ad Sets)...`,
                    launchCheckpoint: cp
                  });
                  appendLaunchLog({
                    account: acctName,
                    campaignName: campSpec.campName,
                    campaignId: targetCampId,
                    adsetName: subSpec.asName,
                    adsetId: String(adsetId),
                    stage: 'ADSET_DONE',
                    status: 'success',
                    detail: `Completed Ad Set "${subSpec.asName}" (${adIds.length} ad(s) · ${cp.completedAdsets.length}/${validEntries.length}).`
                  });
                  logSheetEvent(item, {
                    account: acctName,
                    campaign: campSpec.campName,
                    adset: subSpec.asName,
                    target: subSpec.asName,
                    targetId: String(adsetId),
                    action: 'SHEET_ADSET_DONE',
                    status: 'SUCCESS',
                    change: `${adIds.length} ad(s)`,
                    detail: `Completed Ad Set "${subSpec.asName}" (${adIds.length} ad(s) · ${cp.completedAdsets.length}/${validEntries.length}).`
                  });
                  broadcast('log', { jobId, owner: session.username, type: 'success', msg: `✅ Published ${adIds.length} Ad(s) in "${subSpec.asName}" (${cp.completedAdsets.length}/${validEntries.length}).` });
                }
              } catch (asErr) {
                const errText = asErr.message || String(asErr);
                delete cp.activeAdsets[String(entry.aIdx)];
                cp.activeAdset = Object.values(cp.activeAdsets)[0] || null;
                if (/Emergency Stop|STOPPED/i.test(errText)) {
                  if (adsetId) {
                    broadcast('log', { jobId, owner: session.username, type: 'info', msg: `🗑️ Stop hit mid-AdSet "${subSpec.asName}" — deleting partial AdSet (${adsetId}) so Continue restarts cleanly from here...` });
                    await deleteAdSetCompletely(acct, adsetId);
                    appendLaunchLog({
                      account: acctName,
                      campaignName: campSpec.campName,
                      campaignId: targetCampId,
                      adsetName: subSpec.asName,
                      adsetId: String(adsetId),
                      stage: 'STOP_CLEANUP_PARTIAL',
                      status: 'warning',
                      detail: `Stopped mid-AdSet "${subSpec.asName}"; deleted partial AdSet (${adsetId}) so Continue recreates it cleanly.`
                    });
                  }
                  cp.updatedAt = new Date().toISOString();
                  stoppedMidway = true;
                  return;
                }
                if (adsetId) {
                  await deleteAdSetCompletely(acct, adsetId);
                }
                cp.skippedAdsets.push({ name: subSpec.asName, reason: errText });
                cp.updatedAt = new Date().toISOString();
                updateItemState({ launchCheckpoint: cp });
                skippedAdsets.push({ name: subSpec.asName, reason: errText });
                appendLaunchLog({
                  account: acctName,
                  campaignName: campSpec.campName,
                  campaignId: targetCampId,
                  adsetName: subSpec.asName,
                  adsetId: adsetId ? String(adsetId) : '',
                  stage: 'ADSET_SKIPPED',
                  status: 'error',
                  detail: `Skipped "${subSpec.asName}": ${errText}`
                });
                logSheetEvent(item, {
                  account: acctName,
                  campaign: campSpec.campName,
                  adset: subSpec.asName,
                  target: subSpec.asName,
                  targetId: adsetId ? String(adsetId) : '',
                  action: 'SHEET_ADSET_SKIPPED',
                  status: 'FAILED',
                  error: errText,
                  detail: `Skipped "${subSpec.asName}": ${errText}`
                });
                broadcast('log', { jobId, owner: session.username, type: 'error', msg: `⚠️ Skipped AdSet "${subSpec.asName}" (${adsetId ? 'cleaned up empty ad set' : 'not created'}): ${errText}. Continuing remaining Ad Sets.` });
              } finally {
                completedBatchAdsets++;
                reportAdsetProgress();
              }
            });

            if (stoppedMidway || (shouldStop() && (createdAdsets.length + skippedAdsets.length + skippedTodaySet.size) < validEntries.length)) {
              if (!createdAdsets.length && !reusedTodayCamp) {
                await rollbackEmptyCampaign(acct, targetCampId);
                updateItemState({
                  status: 'stopped',
                  statusText: 'Stopped (cleaned up empty campaign)',
                  launchCheckpoint: null,
                  result: null,
                  validation: { ok: false, errors: ['Stopped before any Ad Set completed; empty campaign cleaned up.'], warnings: [] }
                });
                appendLaunchLog({
                  account: acctName,
                  campaignName: campSpec.campName,
                  campaignId: targetCampId,
                  stage: 'STOPPED_ROLLED_BACK',
                  status: 'warning',
                  detail: 'Stopped before any Ad Set completed — empty campaign deleted.'
                });
                launchResults.push({ ok: false, uid: item.uid, error: 'Stopped (0 Ad Sets completed)' });
                return;
              }
              const partialAdsets = createdAdsets.map(({ _raw, ...rest }) => rest);
              updateItemState({
                status: 'stopped',
                statusText: `Stopped (${createdAdsets.length}/${validEntries.length} Ad Sets · Ready to Continue)`,
                launchCheckpoint: cp,
                validation: { ok: false, errors: [], warnings: [`Paused at ${createdAdsets.length}/${validEntries.length} Ad Sets. Click Continue to finish remaining Ad Sets.`] },
                result: { ok: false, partial: true, campaignId: targetCampId, campaignName: campSpec.campName, adsManagerUrl, totalAds, adsets: partialAdsets }
              });
              appendLaunchLog({
                account: acctName,
                campaignName: campSpec.campName,
                campaignId: targetCampId,
                stage: 'STOPPED_PAUSED',
                status: 'warning',
                detail: `Stopped at ${createdAdsets.length}/${validEntries.length} Ad Sets (${totalAds} ads). Checkpoint saved for Continue.`
              });
              launchResults.push({ ok: false, partial: true, uid: item.uid, campaignId: targetCampId, error: `Stopped (${createdAdsets.length}/${validEntries.length} Ad Sets)` });
              return;
            }

            if (!createdAdsets.length) {
              throw new Error(`0 Ad Sets succeeded (${skippedAdsets.map(s => `${s.name}: ${s.reason}`).join('; ') || 'stopped'}).`);
            }

            const resultAdsets = createdAdsets.map(({ _raw, ...rest }) => rest);
            const resultObj = {
              ok: true,
              campaignId: targetCampId,
              campaignName: campSpec.campName,
              launchStatus: campSpec.launchStatus,
              adsets: resultAdsets,
              skippedAdsets,
              totalAds,
              adsManagerUrl
            };

            const skipNotes = skippedAdsets.map(s => `Skipped "${s.name}": ${s.reason}`);
            if (skippedAdsets.length) {
              broadcast('log', { jobId, owner: session.username, type: 'error', msg: `📋 Skipped/Removed Summary for "${campSpec.campName}": ${skippedAdsets.map(s => `${s.name} (${s.reason})`).join(' | ')}` });
            }

            cp.completed = (skippedAdsets.length === 0);
            cp.activeAdset = null;
            cp.updatedAt = new Date().toISOString();

            updateItemState({
              status: skippedAdsets.length ? 'warning' : 'published',
              statusText: skippedAdsets.length
                ? `Published (${totalAds} ads • ${skippedAdsets.length} set(s) skipped)`
                : `Published (${totalAds} ads • ${campSpec.launchStatus})`,
              adsets: skippedAdsets.length ? rawAdsets : createdAdsets.map(a => a._raw),
              launchCheckpoint: cp,
              selected: false,
              validation: { ok: true, errors: [], warnings: skipNotes },
              result: resultObj
            });

            const histSt = loadStore();
            histSt.launchHistory.push({
              ...resultObj,
              accountName: acctName,
              launchedBy: session.displayName,
              launchedAt: new Date().toISOString()
            });
            if (histSt.launchHistory.length > 120) histSt.launchHistory = histSt.launchHistory.slice(-120);
            saveStore(histSt, { defer: true });
            appendLaunchLog({
              account: acctName,
              campaignName: campSpec.campName,
              campaignId: targetCampId,
              stage: 'CAMPAIGN_DONE',
              status: skippedAdsets.length ? 'warning' : 'success',
              detail: `${resumedFromCheckpoint ? 'Resumed & completed' : 'Published'} ${createdAdsets.length}/${validEntries.length} Ad Sets (${totalAds} ads${skippedAdsets.length ? `, ${skippedAdsets.length} skipped` : ''}).`
            });
            logSheetEvent(item, {
              account: acctName,
              campaign: campSpec.campName,
              target: campSpec.campName,
              targetId: String(targetCampId),
              action: 'SHEET_CAMPAIGN_DONE',
              status: skippedAdsets.length ? 'WARNING' : 'SUCCESS',
              change: `${createdAdsets.length}/${validEntries.length} sets · ${totalAds} ads`,
              detail: `${resumedFromCheckpoint ? 'Resumed & completed' : 'Published'} ${createdAdsets.length}/${validEntries.length} Ad Sets (${totalAds} ads${skippedAdsets.length ? `, ${skippedAdsets.length} skipped` : ''}).`
            });
            appendTeamActivity({
              user: session.displayName,
              module: resumedFromCheckpoint ? 'Resume Launch' : 'Launch',
              account: acctName,
              summary: `${resumedFromCheckpoint ? 'Resumed' : 'Published'} "${campSpec.campName}" (${createdAdsets.length} ad sets, ${totalAds} ads${skippedAdsets.length ? `, ${skippedAdsets.length} skipped` : ''})`
            });
            launchResults.push(resultObj);
            ctx.markDone(item);
            return resultObj;
          } catch (err) {
            let msg = err.message || String(err);
            const hasPartial = !!(targetCampId && createdAdsets.length > 0);
            if (targetCampId && createdAdsets.length === 0 && !reusedTodayCamp) {
              await rollbackEmptyCampaign(acct, targetCampId);
              msg += ` (Cleaned up empty campaign ${targetCampId})`;
              broadcast('log', { jobId, owner: session.username, type: 'info', msg: `🧹 Auto-rolled back empty campaign ${targetCampId}.` });
            }
            if (hasPartial && cp) {
              cp.updatedAt = new Date().toISOString();
              const actNum = String(acct.id || '').replace(/^act_/i, '');
              const adsManagerUrl = `https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${actNum}&selected_campaign_ids=${targetCampId}`;
              updateItemState({
                status: shouldStop() ? 'stopped' : 'warning',
                statusText: `Paused (${createdAdsets.length}/${cp.totalAdsets || rawAdsets.length} Ad Sets · Ready to Continue)`,
                launchCheckpoint: cp,
                validation: { ok: false, errors: [msg], warnings: skippedAdsets.map(s => `${s.name}: ${s.reason}`) },
                result: { ok: false, partial: true, campaignId: targetCampId, campaignName: item.campName, adsManagerUrl, totalAds, adsets: createdAdsets.map(({ _raw, ...rest }) => rest) }
              });
            } else {
              updateItemState({
                status: shouldStop() ? 'stopped' : 'error',
                statusText: shouldStop() ? 'Stopped' : 'Launch Failed',
                launchCheckpoint: null,
                validation: { ok: false, errors: [msg], warnings: skippedAdsets.map(s => `${s.name}: ${s.reason}`) }
              });
            }
            if (ctx.parkOnLimitError && ctx.parkOnLimitError(err)) {
              updateItemState({
                status: 'warning',
                statusText: hasPartial ? `⏸ Parked at ${createdAdsets.length}/${cp.totalAdsets || rawAdsets.length} sets (API cooldown)` : '⏸ Parked (API cooldown — auto-resuming)'
              });
              return { ok: false, parked: true, error: msg };
            }
            appendLaunchLog({
              account: acctName,
              campaignName: item.campName || '',
              campaignId: targetCampId || '',
              stage: hasPartial ? 'FAILED_PARTIAL' : 'FAILED',
              status: 'error',
              detail: `${msg}${hasPartial ? ` — Saved ${createdAdsets.length} completed Ad Set(s); click Continue to resume.` : ''}`
            });
            logSheetEvent(item, {
              account: acctName,
              campaign: item.campName || '',
              target: item.campName || '',
              targetId: targetCampId ? String(targetCampId) : '',
              action: hasPartial ? 'SHEET_LAUNCH_PARTIAL' : 'SHEET_LAUNCH_FAILED',
              status: 'FAILED',
              error: msg,
              detail: `${msg}${hasPartial ? ` — Saved ${createdAdsets.length} completed Ad Set(s); click Continue to resume.` : ''}`
            });
            broadcast('log', { jobId, owner: session.username, type: 'error', msg: `❌ Launch failed for "${item.campName}": ${msg}` });
            if (!isTransientLaunchError(msg)) ctx.markDone(item);
            launchResults.push({ ok: false, uid: item.uid, error: msg, skippedAdsets });
            return { ok: false, error: msg };
          } finally {
            completedCamps++;
            reportAdsetProgress();
          }
        };

        await runBoundedPool(acctItems, 2, launchOne);

        // Auto-retry campaigns that failed for a temporary reason (non-cooldown transient errors)
        for (let round = 1; round <= LAUNCH_MAX_RETRY_ROUNDS && !shouldStop() && !(ctx.shouldPark && ctx.shouldPark()); round++) {
          const lastByUid = new Map();
          for (const r of launchResults) lastByUid.set(r.uid, r);
          const retryItems = acctItems.filter(it => {
            const r = lastByUid.get(it.uid);
            return r && !r.ok && isTransientLaunchError(r.error);
          });
          if (!retryItems.length) break;
          const waitSec = round * 30;
          broadcast('log', { jobId, owner: session.username, type: 'info', msg: `🔁 ${acctName}: retrying ${retryItems.length} campaign(s) that hit a temporary error (round ${round}/${LAUNCH_MAX_RETRY_ROUNDS}) in ${waitSec}s...` });
          await sleepWithStopLocal(waitSec * 1000, shouldStop);
          if (shouldStop()) break;
          const retryUids = new Set(retryItems.map(it => it.uid));
          for (let i = launchResults.length - 1; i >= 0; i--) {
            if (retryUids.has(launchResults[i].uid)) launchResults.splice(i, 1);
          }
          const fresh = loadStore();
          for (const it of retryItems) {
            const stored = (fresh.stagedQueue || []).find(q => q.uid === it.uid);
            const prep = preparedMap.get(it.uid);
            if (prep) {
              const cpNow = stored && stored.launchCheckpoint;
              prep.existingCp = (cpNow && cpNow.campaignId && !cpNow.completed) ? cpNow : null;
            }
            completedCamps = Math.max(0, completedCamps - 1);
          }
          await runBoundedPool(retryItems, 2, launchOne);
        }
      } catch (acctErr) {
        if (ctx.parkOnLimitError && ctx.parkOnLimitError(acctErr)) return;
        const errMsg = acctErr.message || String(acctErr);
        for (const item of acctItems) {
          const patch = {
            status: 'error',
            statusText: 'Launch Failed',
            validation: { ok: false, errors: [errMsg], warnings: [] }
          };
          updateQueueItemPatch(item.uid, patch);
          broadcast('item_update', { uid: item.uid, ...patch });
          broadcast('log', { jobId, owner: session.username, type: 'error', msg: `❌ Launch failed for "${item.campName}": ${errMsg}` });
          launchResults.push({ ok: false, uid: item.uid, error: errMsg });
          ctx.markDone(item);
        }
      }
    });

    const stopped = shouldStop();
    broadcast('progress', { jobId, owner: session.username, pct: 100, label: stopped ? 'Launch stopped.' : 'Launch completed.' });
    return { ok: true, jobId, owner: session.username, stopped, results: launchResults };
  } finally {
    uploadCache.clear();
    if (uploadCache._mediaCache) uploadCache._mediaCache.clear();
    finishJob(jobId);
  }
}

const LAUNCH_MAX_RETRY_ROUNDS = 2;

function isTransientLaunchError(msg) {
  const m = String(msg || '');
  if (!m) return false;
  if (/stopped|no ad sets configured|had no drive|missing credentials|permission|invalid parameter|1359036|1359133|too many adgroups|maximum number of ad sets/i.test(m)) return false;
  return /rate limit|API_LIMIT_REACHED|too many calls|user request limit|#4\b|#17\b|#32\b|#613\b|80004|80000|\b(code|error)\s*[:#]?\s*(1|2)\b|\[(1|2)\]|unexpected error|temporar|try again|timed? ?out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|socket hang up|fetch failed|network|\b50[0234]\b|service unavailable|bad gateway/i.test(m);
}

function sleepWithStopLocal(ms, shouldStop) {
  return new Promise(resolve => {
    const end = Date.now() + ms;
    const tick = () => {
      if (shouldStop() || Date.now() >= end) return resolve();
      setTimeout(tick, Math.min(1000, end - Date.now()));
    };
    tick();
  });
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg'
};

const server = http.createServer(async (req, res) => {
  try {
    const reqUrl = new URL(req.url, `http://localhost:${PORT}`);
    const pathname = reqUrl.pathname;
    const reqStartedAt = Date.now();
    const reqIp = String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || (req.socket && req.socket.remoteAddress) || '').split(',')[0].trim();

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && !pathname.startsWith('/api/audit/')) {
      res.on('finish', () => {
        try {
          const sess = req._auditSession || getSessionFromRequest(req);
          if (!sess || !sess.authenticated) {
            if (!['/api/auth/login', '/api/auth/logout', '/api/auth/request-access', '/api/auth/access/complete-invite'].includes(pathname)) return;
          }
          summarizeApiMutation({
            method: req.method,
            pathname,
            body: req._auditBody,
            session: sess,
            statusCode: res.statusCode,
            durationMs: Date.now() - reqStartedAt,
            ip: reqIp
          });
        } catch {}
      });
    }

    // ── GCP HEALTH CHECK ──
    if (req.method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, status: 'healthy', tz: process.env.TZ || 'Asia/Kolkata' });
    }

    // ── DASHBOARD AUDIT EXPORT / SKIP (Apps Script Sheet Sync, matches Worker /export + /skip) ──
    const isValidAuditExportKey = () => {
      const cfg = loadAuditConfig();
      const supplied = String(reqUrl.searchParams.get('key') || req.headers['x-audit-key'] || '').trim();
      if (!cfg.exportSecret || !supplied) return false;
      const a = Buffer.from(supplied, 'utf8');
      const b = Buffer.from(cfg.exportSecret, 'utf8');
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    };

    if (req.method === 'GET' && pathname === '/api/audit/export') {
      if (!isValidAuditExportKey()) return sendJson(res, 401, { ok: false, error: 'Unauthorized export key' });
      const cursor = reqUrl.searchParams.get('cursor') || '0';
      const limit = reqUrl.searchParams.get('limit') || '100';
      const cfg = getAuditConfigPublic();
      return sendJson(res, 200, {
        ok: true,
        sheetId: cfg.sheetId,
        sheetUrl: cfg.sheetUrl,
        tabName: cfg.tabName,
        ...exportEventsSince({ cursor, limit })
      });
    }

    if (req.method === 'GET' && pathname === '/api/audit/skip') {
      if (!isValidAuditExportKey()) return sendJson(res, 401, { ok: false, error: 'Unauthorized export key' });
      const since = reqUrl.searchParams.get('since') || '';
      return sendJson(res, 200, { ok: true, ...skipEventsUntil({ since }) });
    }

    // ── AUTHENTICATION ROUTES (PUBLIC) ──
    const getBaseUrlFromReq = () => {
      const es = getEffectiveEmailSettings();
      if (es.appBaseUrl) return es.appBaseUrl.replace(/\/+$/, '');
      const proto = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim() || 'http';
      const host = String(req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`).split(',')[0].trim();
      return `${proto}://${host}`;
    };

    const sendHtmlPage = (statusCode, title, bodyHtml) => {
      const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>body{font-family:Inter,Arial,sans-serif;background:#f8fafc;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:20px}.card{max-width:520px;width:100%;background:#fff;border:1px solid #e2e8f0;border-radius:20px;padding:28px;box-shadow:0 12px 30px rgba(15,23,42,.08)}h1{margin:0 0 10px;font-size:20px}p{font-size:14px;line-height:1.5;color:#475569}.btn{display:inline-block;margin-top:16px;padding:10px 18px;border-radius:10px;background:#1877F2;color:#fff;text-decoration:none;font-weight:600;font-size:14px}.box{margin-top:14px;padding:12px;border-radius:12px;background:#f1f5f9;font-size:12px;word-break:break-all;color:#334155}</style></head><body><div class="card">${bodyHtml}</div></body></html>`;
      res.writeHead(statusCode, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
    };

    if (req.method === 'GET' && pathname === '/api/auth/me') {
      const session = getSessionFromRequest(req);
      const usersMeta = getPublicUsersList();
      const emailMeta = getEmailSettingsPublic();
      return sendJson(res, 200, {
        ok: true,
        authenticated: session.authenticated,
        user: session.authenticated ? session : null,
        isDefaultSetup: usersMeta.isDefaultSetup,
        smtpConfigured: emailMeta.hasSmtpPass
      });
    }

    if (req.method === 'POST' && pathname === '/api/auth/login') {
      const body = await readJsonBody(req);
      const loginId = body.username !== undefined ? body.username : body.email;
      const user = authenticateLogin(loginId, body.password);
      if (!user) {
        return sendJson(res, 401, { ok: false, error: 'Invalid email/username or password.' });
      }
      req._auditSession = { ...user, authenticated: true };
      const cookie = issueSessionCookie(req, user);
      return sendJson(res, 200, { ok: true, user: { ...user, authenticated: true, adminUnlocked: user.role === 'admin' } }, { 'Set-Cookie': cookie });
    }

    if (req.method === 'POST' && pathname === '/api/auth/logout') {
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearSessionCookies(req) });
    }

    if (req.method === 'POST' && pathname === '/api/auth/request-access') {
      const body = await readJsonBody(req);
      const { request: reqObj, adminToken } = createAccessRequest({
        displayName: body.displayName,
        email: body.email,
        note: body.note
      });
      const settings = getEffectiveEmailSettings();
      const baseUrl = getBaseUrlFromReq();
      let emailSent = false;
      let emailError = '';
      if (settings.smtpPass) {
        try {
          await sendAccessRequestToAdminEmail(settings, reqObj, baseUrl, adminToken);
          emailSent = true;
          markAccessRequestEmailResult(reqObj.id, { ok: true });
        } catch (err) {
          emailError = err.message || String(err);
          markAccessRequestEmailResult(reqObj.id, { ok: false, error: emailError });
        }
      } else {
        emailError = 'Gmail App Password not configured yet in Settings -> Team.';
        markAccessRequestEmailResult(reqObj.id, { ok: false, error: emailError });
      }
      appendTeamActivity({ user: reqObj.displayName, module: 'Access Request', account: 'ALL', summary: `Requested access (${reqObj.email}) — emailSent=${emailSent}` });
      return sendJson(res, 200, {
        ok: true,
        request: reqObj,
        emailSent,
        smtpConfigured: !!settings.smtpPass,
        emailError
      });
    }

    if (req.method === 'GET' && pathname === '/api/auth/access/admin-action') {
      const id = String(parsed.searchParams.get('id') || '').trim();
      const action = String(parsed.searchParams.get('action') || '').trim().toLowerCase();
      const role = String(parsed.searchParams.get('role') || 'operator').trim().toLowerCase();
      const token = String(parsed.searchParams.get('token') || '').trim();
      const baseUrl = getBaseUrlFromReq();
      try {
        const settings = getEffectiveEmailSettings();
        const { request: reqObj, inviteToken } = decideAccessRequest({
          id,
          action,
          role,
          actor: settings.primaryAdminEmail,
          token
        });
        if (action === 'reject') {
          appendTeamActivity({ user: 'Admin (Email)', module: 'Access Request', account: 'ALL', summary: `Rejected access for ${reqObj.email}` });
          return sendHtmlPage(200, 'Request Rejected', `
            <h1 style="color:#e11d48;">Access Request Rejected</h1>
            <p>Access request from <strong>${reqObj.email}</strong> has been rejected.</p>
            <a class="btn" href="${baseUrl}">Open Dashboard</a>
          `);
        }
        const acceptUrl = `${baseUrl}/?acceptInvite=${encodeURIComponent(inviteToken)}&id=${encodeURIComponent(reqObj.id)}`;
        let mailMsg = '';
        if (settings.smtpPass) {
          try {
            await sendInviteAcceptanceEmail(settings, reqObj, acceptUrl, { copyAdmin: true });
            markAccessRequestEmailResult(reqObj.id, { ok: true });
            mailMsg = `<p>An <strong>Accept Access &amp; Create Password</strong> email has been sent to <strong>${reqObj.email}</strong> (with a copy to <strong>${settings.primaryAdminEmail}</strong>).</p>`;
          } catch (err) {
            markAccessRequestEmailResult(reqObj.id, { ok: false, error: err.message });
            mailMsg = `<p style="color:#b45309;">Approved, but email delivery failed (${err.message}). Share the link below directly:</p>`;
          }
        } else {
          mailMsg = `<p style="color:#b45309;">Approved, but Gmail App Password is not configured yet. Share this link directly:</p>`;
        }
        appendTeamActivity({ user: 'Admin (Email)', module: 'Access Request', account: 'ALL', summary: `Approved ${reqObj.email} (${reqObj.role})` });
        return sendHtmlPage(200, 'Access Approved', `
          <h1 style="color:#059669;">Approved ${reqObj.email} (${reqObj.role.toUpperCase()})</h1>
          ${mailMsg}
          <div class="box"><strong>Accept &amp; Create Password Link:</strong><br/>${acceptUrl}</div>
          <a class="btn" href="${baseUrl}">Open Dashboard</a>
        `);
      } catch (err) {
        return sendHtmlPage(400, 'Action Invalid', `
          <h1 style="color:#e11d48;">Action Could Not Be Completed</h1>
          <p>${err.message || String(err)}</p>
          <a class="btn" href="${baseUrl}">Back to Dashboard</a>
        `);
      }
    }

    if (req.method === 'GET' && pathname === '/api/auth/access/invite-info') {
      const id = String(parsed.searchParams.get('id') || '').trim();
      const token = String(parsed.searchParams.get('token') || '').trim();
      try {
        const invite = getInvitePreview(id, token);
        return sendJson(res, 200, { ok: true, invite });
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.message || String(err) });
      }
    }

    if (req.method === 'POST' && pathname === '/api/auth/access/complete-invite') {
      const body = await readJsonBody(req);
      const user = completeInviteWithPassword({
        id: body.id,
        token: body.token,
        password: body.password
      });
      const cookie = issueSessionCookie(req, user);
      appendTeamActivity({ user: user.displayName, module: 'Access Invite', account: 'ALL', summary: `Activated email login ${user.email} (${user.role})` });
      return sendJson(res, 200, {
        ok: true,
        user: { ...user, authenticated: true, adminUnlocked: user.role === 'admin' }
      }, { 'Set-Cookie': cookie });
    }

    // ── STATIC FILES (ALWAYS SERVED SO LOGIN SCREEN RENDERS) ──
    if (req.method === 'GET' && !pathname.startsWith('/api/')) {
      let filePath = pathname === '/' ? '/index.html' : pathname;
      const safePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, '');
      const fullPath = path.join(PUBLIC_DIR, safePath);
      if (fullPath.startsWith(PUBLIC_DIR) && fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
        const ext = path.extname(fullPath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
        fs.createReadStream(fullPath).pipe(res);
        return;
      }
    }

    // ── AUTH GUARD FOR ALL REMAINING /api/* ROUTES ──
    const session = getSessionFromRequest(req);
    if (!session.authenticated) {
      return sendJson(res, 401, { ok: false, error: 'Authentication required. Please sign in.' });
    }
    req._auditSession = session;

    // ── DASHBOARD CLICK & CHANGE AUDIT ROUTES ──
    if (req.method === 'POST' && pathname === '/api/audit/log') {
      const body = await readJsonBody(req).catch(() => ({}));
      const list = Array.isArray(body.events) ? body.events : (body && body.eventType ? [body] : []);
      let recorded = 0;
      for (const ev of list.slice(0, 60)) {
        if (!ev || typeof ev !== 'object') continue;
        recordAuditEvent({
          source: ev.source || 'UI Click',
          eventType: ev.eventType || 'ui_click',
          user: session.displayName || session.username,
          username: session.username,
          role: session.role,
          tabMode: ev.tabMode || '',
          elementOrAction: ev.elementOrAction || ev.label || '',
          targetOrAccount: ev.targetOrAccount || '',
          beforeVal: ev.beforeVal || '',
          afterVal: ev.afterVal || '',
          status: ev.status || 'OK',
          pathRoute: ev.pathRoute || '/',
          details: ev.details || '',
          ip: reqIp,
          tsMs: ev.tsMs
        });
        recorded++;
      }
      return sendJson(res, 200, { ok: true, recorded });
    }

    if (req.method === 'GET' && pathname === '/api/audit/events') {
      const limit = reqUrl.searchParams.get('limit') || '200';
      const eventType = reqUrl.searchParams.get('eventType') || '';
      const user = reqUrl.searchParams.get('user') || '';
      const search = reqUrl.searchParams.get('search') || '';
      return sendJson(res, 200, {
        ok: true,
        config: getAuditConfigPublic(),
        ...queryRecentAuditEvents({ limit, eventType, user, search })
      });
    }

    if (req.method === 'GET' && pathname === '/api/audit/csv') {
      const limit = reqUrl.searchParams.get('limit') || '5000';
      const csv = buildAuditCsvAll(limit);
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="dashboard-clicks-${new Date().toISOString().slice(0, 10)}.csv"`,
        'Cache-Control': 'no-cache'
      });
      return res.end(csv);
    }

    if (req.method === 'GET' && pathname === '/api/audit/config') {
      if (!session.adminUnlocked) return sendJson(res, 403, { ok: false, error: 'Admin access required.' });
      return sendJson(res, 200, { ok: true, config: getAuditConfigPublic() });
    }

    if (req.method === 'PUT' && pathname === '/api/audit/config') {
      if (!session.adminUnlocked) return sendJson(res, 403, { ok: false, error: 'Admin access required.' });
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, config: saveAuditConfig(body) });
    }

    const requireAdmin = () => {
      if (!session.adminUnlocked) {
        sendJson(res, 403, { ok: false, error: 'Admin Lock active. Enter Admin PIN or sign in as Admin to modify this setting.' });
        return false;
      }
      return true;
    };

    // ── ADMIN UNLOCK / TEAM USERS MANAGEMENT ──
    if (req.method === 'POST' && pathname === '/api/auth/unlock-admin') {
      const body = await readJsonBody(req);
      if (body.lock) {
        return sendJson(res, 200, { ok: true, adminUnlocked: session.role === 'admin' }, { 'Set-Cookie': clearAdminCookie(req) });
      }
      const cookie = verifyAndIssueAdminCookie(req, session, body.pin);
      if (!cookie) return sendJson(res, 403, { ok: false, error: 'Incorrect Admin PIN.' });
      return sendJson(res, 200, { ok: true, adminUnlocked: true }, { 'Set-Cookie': cookie });
    }

    if (req.method === 'GET' && pathname === '/api/auth/users') {
      if (!requireAdmin()) return;
      return sendJson(res, 200, { ok: true, ...getPublicUsersList() });
    }

    if (req.method === 'POST' && pathname === '/api/auth/users') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const data = upsertTeamUser(body);
      return sendJson(res, 200, { ok: true, ...data });
    }

    if (req.method === 'DELETE' && pathname === '/api/auth/users') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const data = deleteTeamUser(body.username, session.username);
      return sendJson(res, 200, { ok: true, ...data });
    }

    if (req.method === 'POST' && pathname === '/api/auth/admin-pin') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      updateAdminPin(body.pin);
      return sendJson(res, 200, { ok: true });
    }

    // ── EMAIL SETTINGS & ACCESS APPROVALS (ADMIN ONLY) ──
    if (req.method === 'GET' && pathname === '/api/auth/email-settings') {
      if (!requireAdmin()) return;
      return sendJson(res, 200, { ok: true, emailSettings: getEmailSettingsPublic() });
    }

    if (req.method === 'PUT' && pathname === '/api/auth/email-settings') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const saved = updateEmailSettings(body);
      return sendJson(res, 200, { ok: true, emailSettings: saved });
    }

    if (req.method === 'POST' && pathname === '/api/auth/email-settings/test') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req).catch(() => ({}));
      if (body && (body.primaryAdminEmail || body.smtpPass || body.smtpUser || body.smtpHost || body.smtpPort)) {
        updateEmailSettings(body);
      }
      const settings = getEffectiveEmailSettings();
      const baseUrl = getBaseUrlFromReq();
      const info = await sendTestAdminEmail(settings, baseUrl);
      return sendJson(res, 200, { ok: true, emailSettings: getEmailSettingsPublic(), info });
    }

    if (req.method === 'GET' && pathname === '/api/auth/access/requests') {
      if (!requireAdmin()) return;
      return sendJson(res, 200, {
        ok: true,
        requests: getAccessRequestsPublic(),
        emailSettings: getEmailSettingsPublic()
      });
    }

    if (req.method === 'POST' && pathname === '/api/auth/access/invite') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const { request: reqObj, inviteToken } = createAdminEmailInvite({
        displayName: body.displayName,
        email: body.email,
        role: body.role,
        actor: session.displayName || session.username
      });
      const baseUrl = getBaseUrlFromReq();
      const acceptUrl = `${baseUrl}/?acceptInvite=${encodeURIComponent(inviteToken)}&id=${encodeURIComponent(reqObj.id)}`;
      const settings = getEffectiveEmailSettings();
      let emailSent = false;
      let emailError = '';
      if (settings.smtpPass) {
        try {
          await sendInviteAcceptanceEmail(settings, reqObj, acceptUrl, { copyAdmin: body.copyAdmin !== false });
          emailSent = true;
          markAccessRequestEmailResult(reqObj.id, { ok: true });
        } catch (err) {
          emailError = err.message || String(err);
          markAccessRequestEmailResult(reqObj.id, { ok: false, error: emailError });
        }
      } else {
        emailError = 'Gmail App Password not configured yet.';
        markAccessRequestEmailResult(reqObj.id, { ok: false, error: emailError });
      }
      appendTeamActivity({ user: session.displayName, module: 'Access Invite', account: 'ALL', summary: `Invited ${reqObj.email} (${reqObj.role}) — emailSent=${emailSent}` });
      return sendJson(res, 200, {
        ok: true,
        request: reqObj,
        acceptUrl,
        emailSent,
        emailError,
        requests: getAccessRequestsPublic()
      });
    }

    if (req.method === 'POST' && pathname === '/api/auth/access/decide') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const { request: reqObj, inviteToken } = decideAccessRequest({
        id: body.id,
        action: body.action,
        role: body.role,
        actor: session.displayName || session.username
      });
      const baseUrl = getBaseUrlFromReq();
      let acceptUrl = '';
      let emailSent = false;
      let emailError = '';
      if (body.action === 'approve' && inviteToken) {
        acceptUrl = `${baseUrl}/?acceptInvite=${encodeURIComponent(inviteToken)}&id=${encodeURIComponent(reqObj.id)}`;
        const settings = getEffectiveEmailSettings();
        if (settings.smtpPass) {
          try {
            await sendInviteAcceptanceEmail(settings, reqObj, acceptUrl, { copyAdmin: true });
            emailSent = true;
            markAccessRequestEmailResult(reqObj.id, { ok: true });
          } catch (err) {
            emailError = err.message || String(err);
            markAccessRequestEmailResult(reqObj.id, { ok: false, error: emailError });
          }
        } else {
          emailError = 'Gmail App Password not configured yet.';
          markAccessRequestEmailResult(reqObj.id, { ok: false, error: emailError });
        }
      }
      appendTeamActivity({ user: session.displayName, module: 'Access Request', account: 'ALL', summary: `${body.action === 'reject' ? 'Rejected' : 'Approved'} ${reqObj.email}` });
      return sendJson(res, 200, {
        ok: true,
        request: reqObj,
        acceptUrl,
        emailSent,
        emailError,
        requests: getAccessRequestsPublic()
      });
    }

    if (req.method === 'POST' && pathname === '/api/auth/access/resend') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const { request: reqObj, inviteToken } = regenerateInviteToken(body.id);
      const baseUrl = getBaseUrlFromReq();
      const acceptUrl = `${baseUrl}/?acceptInvite=${encodeURIComponent(inviteToken)}&id=${encodeURIComponent(reqObj.id)}`;
      const settings = getEffectiveEmailSettings();
      let emailSent = false;
      let emailError = '';
      if (settings.smtpPass) {
        try {
          await sendInviteAcceptanceEmail(settings, reqObj, acceptUrl, { copyAdmin: true });
          emailSent = true;
          markAccessRequestEmailResult(reqObj.id, { ok: true });
        } catch (err) {
          emailError = err.message || String(err);
          markAccessRequestEmailResult(reqObj.id, { ok: false, error: emailError });
        }
      } else {
        emailError = 'Gmail App Password not configured yet.';
        markAccessRequestEmailResult(reqObj.id, { ok: false, error: emailError });
      }
      return sendJson(res, 200, {
        ok: true,
        request: reqObj,
        acceptUrl,
        emailSent,
        emailError,
        requests: getAccessRequestsPublic()
      });
    }

    if (req.method === 'DELETE' && pathname === '/api/auth/access/requests') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, requests: deleteAccessRequest(body.id) });
    }

    // ── SSE STREAM ──
    if (req.method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      });
      res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, user: session.username })}\n\n`);
      res.write(`event: team_status\ndata: ${JSON.stringify(getTeamStatusPayload())}\n\n`);
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    // ── TEAM STATUS, API COUNTER & LOCKS ──
    if (req.method === 'GET' && pathname === '/api/team/status') {
      const st = loadStore();
      return sendJson(res, 200, {
        ok: true,
        ...getTeamStatusPayload(),
        teamActivity: (st.teamActivity || []).slice(0, 40)
      });
    }

    if (req.method === 'PUT' && pathname === '/api/api-limits') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const limits = updateApiLimitsConfig(body);
      appendTeamActivity({ user: session.displayName, module: 'API Limits', account: 'ALL', summary: `Cap ${limits.hourlyCallCap}/hr · Stop ${limits.hardStopPct}% · Resume ≤${limits.resumeAtPct}% (${limits.cooldownMode})` });
      return sendJson(res, 200, { ok: true, limits });
    }

    // ── META ADS POSTGRES DB (shared schema views + streaming CSV) ──
    if (req.method === 'GET' && pathname === '/api/db/status') {
      const cfg = isDbConfigured('ro');
      if (!cfg.ok) {
        return sendJson(res, 200, { ok: true, configured: false, reason: cfg.reason, coverage: [] });
      }
      try {
        const cov = await getCoverage();
        return sendJson(res, 200, { ok: true, configured: true, connected: true, coverage: cov.items });
      } catch (err) {
        return sendJson(res, 200, { ok: true, configured: true, connected: false, reason: err.message, coverage: [] });
      }
    }

    if (req.method === 'GET' && pathname === '/api/db/coverage') {
      try {
        const cov = await getCoverage();
        return sendJson(res, 200, { ok: true, coverage: cov.items });
      } catch (err) {
        return sendJson(res, err.statusCode || 500, { ok: false, error: err.message });
      }
    }

    if ((req.method === 'POST' || req.method === 'GET') && pathname === '/api/db/performance') {
      try {
        const body = req.method === 'POST' ? await readJsonBody(req) : {};
        const level = body.level || reqUrl.searchParams.get('level') || 'account';
        const from = body.from || reqUrl.searchParams.get('from') || '';
        const to = body.to || reqUrl.searchParams.get('to') || '';
        const accounts = body.accounts || reqUrl.searchParams.get('accounts') || 'ALL';
        const search = body.search !== undefined ? body.search : (reqUrl.searchParams.get('search') || '');
        const out = await queryPerformanceSummary({ level, from, to, accounts, search });
        return sendJson(res, 200, out);
      } catch (err) {
        return sendJson(res, err.statusCode || 500, { ok: false, error: err.message });
      }
    }

    if (req.method === 'GET' && pathname === '/api/db/export.csv') {
      try {
        const grain = reqUrl.searchParams.get('grain') || 'adset_daily';
        const from = reqUrl.searchParams.get('from') || '';
        const to = reqUrl.searchParams.get('to') || '';
        const accounts = reqUrl.searchParams.get('accounts') || 'ALL';
        const checkOnly = reqUrl.searchParams.get('check') === '1';
        if (checkOnly) {
          const meta = await prepareCsvExport({ grain, from, to, accounts });
          return sendJson(res, 200, { ok: true, grain: meta.grainKey, filename: meta.filename, coverage: meta.coverage });
        }
        await streamCsvExport(res, { grain, from, to, accounts });
        return;
      } catch (err) {
        if (!res.headersSent) {
          return sendJson(res, err.statusCode || 500, { ok: false, error: err.message, coverage: err.coverage || null });
        }
        try { res.end(); } catch {}
        return;
      }
    }

    if (req.method === 'GET' && pathname === '/api/queue-list') {
      const st = loadStore();
      const relaunchCp = loadRelaunchCheckpoint();
      const topAdsCps = listTopAdsCheckpoints();
      const stagedPending = (st.stagedQueue || []).filter(q => q && ['draft', 'warning', 'error', 'stopped', 'launching'].includes(q.status) && !q.manualStopped)
        .map(q => ({
          uid: q.uid,
          accountName: q.accountName,
          campName: q.campName,
          status: q.status,
          statusText: q.statusText || '',
          completedAdsets: (q.launchCheckpoint && Array.isArray(q.launchCheckpoint.completedAdsets)) ? q.launchCheckpoint.completedAdsets.length : 0,
          totalAdsets: (q.launchCheckpoint && q.launchCheckpoint.totalAdsets) || (Array.isArray(q.adsets) ? q.adsets.length : 0)
        }));
      return sendJson(res, 200, {
        ok: true,
        limits: getApiLimitsConfig(),
        teamStatus: getTeamStatusPayload(),
        queues: getQueuesSnapshot(),
        relaunchCheckpoint: relaunchCp,
        topAdsCheckpoints: topAdsCps,
        stagedPending
      });
    }

    if (req.method === 'PUT' && pathname === '/api/settings/drive') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const st = loadStore();
      st.driveRoots = {
        AT: body.AT !== undefined ? parseDriveFolderId(body.AT) : getEffectiveDriveRoot('AT'),
        MT: body.MT !== undefined ? parseDriveFolderId(body.MT) : getEffectiveDriveRoot('MT')
      };
      saveStore(st);
      clearFolderCache();
      const [atOffers, mtOffers] = await Promise.all([
        getRootsForProduct('AT', true).catch(() => []),
        getRootsForProduct('MT', true).catch(() => [])
      ]);
      appendTeamActivity({ user: session.displayName, module: 'Drive Config', account: 'ALL', summary: `Updated Drive Folders (AT: ${atOffers.length} roots, MT: ${mtOffers.length} roots)` });
      return sendJson(res, 200, {
        ok: true,
        driveRoots: st.driveRoots,
        offersByProduct: { AT: atOffers, MT: mtOffers }
      });
    }

    if (req.method === 'POST' && pathname === '/api/api-limits/reset') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const acct = resetAccountCooldown(body.account, !!body.clearCounter);
      return sendJson(res, 200, { ok: true, account: acct });
    }

    if (req.method === 'POST' && pathname === '/api/locks/force-unlock') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      forceUnlockAccount(body.account);
      appendTeamActivity({ user: session.displayName, module: 'Locks', account: body.account, summary: 'Admin force-unlocked account' });
      return sendJson(res, 200, { ok: true, teamStatus: getTeamStatusPayload() });
    }

    if (req.method === 'POST' && pathname === '/api/preflight') {
      const body = await readJsonBody(req);
      const resData = preFlightCheckAccounts(body.accounts || [], body.estimatedCalls || 5);
      return sendJson(res, 200, { ok: true, ...resData });
    }

    // ── BOOTSTRAP ──
    if (req.method === 'GET' && pathname === '/api/bootstrap') {
      return sendJson(res, 200, await buildBootstrapPayload(session));
    }

    if (req.method === 'GET' && pathname === '/api/user/prefs') {
      return sendJson(res, 200, { ok: true, prefs: getUserPrefs(session.username) });
    }

    if ((req.method === 'PUT' || req.method === 'POST') && pathname === '/api/user/prefs') {
      const body = await readJsonBody(req);
      const prefs = saveUserPrefs(session.username, body || {});
      return sendJson(res, 200, { ok: true, prefs });
    }

    if (req.method === 'GET' && pathname === '/api/daily-counters') {
      const date = reqUrl.searchParams.get('date') || '';
      const account = reqUrl.searchParams.get('account') || 'ALL';
      const refresh = reqUrl.searchParams.get('refresh') === '1';
      return sendJson(res, 200, getDailyCounters({ date, account, refresh }));
    }

    if (req.method === 'GET' && pathname === '/api/counters/age-breakdown') {
      const accounts = reqUrl.searchParams.get('accounts') || 'ALL';
      const includePaused = reqUrl.searchParams.get('includePaused') === '1';
      const refresh = reqUrl.searchParams.get('refresh') === '1';
      const datePreset = reqUrl.searchParams.get('datePreset') || 'today';
      const since = reqUrl.searchParams.get('since') || '';
      const until = reqUrl.searchParams.get('until') || '';
      return sendJson(res, 200, await fetchLiveAgeBreakdown({ accounts, includePaused, refresh, datePreset, since, until }));
    }

    if (req.method === 'GET' && pathname === '/api/counters/age-cohort') {
      const accounts = reqUrl.searchParams.get('accounts') || 'ALL';
      const days = reqUrl.searchParams.get('days') || '3';
      const windowMode = reqUrl.searchParams.get('windowMode') || 'now';
      const entity = reqUrl.searchParams.get('entity') || 'campaign';
      const refresh = reqUrl.searchParams.get('refresh') === '1';
      return sendJson(res, 200, await fetchAgeCohortMatrix({ accounts, days, windowMode, entity, refresh }));
    }

    if (req.method === 'GET' && pathname === '/api/counters/active-totals') {
      const accounts = reqUrl.searchParams.get('accounts') || 'ALL';
      const refresh = reqUrl.searchParams.get('refresh') === '1';
      return sendJson(res, 200, await fetchActiveDeliveryCounts({ accounts, refresh }));
    }

    // ── GOOGLE DRIVE API ROUTES ──
    if (req.method === 'GET' && pathname === '/api/drive/offers') {
      const rawProd = String(reqUrl.searchParams.get('product') || 'AT').trim().toUpperCase();
      const refresh = reqUrl.searchParams.get('refresh') === '1';
      if (rawProd === 'BOTH') {
        const [at, mt] = await Promise.all([
          getRootsForProduct('AT', refresh).catch(() => []),
          getRootsForProduct('MT', refresh).catch(() => [])
        ]);
        const offers = Array.from(new Set([...(at || []), ...(mt || [])]));
        return sendJson(res, 200, { ok: true, product: 'BOTH', offers, offersByProduct: { AT: at, MT: mt } });
      }
      const offers = await getRootsForProduct(rawProd, refresh);
      return sendJson(res, 200, { ok: true, product: rawProd, offers });
    }

    if (req.method === 'GET' && pathname === '/api/drive/languages') {
      const rawProd = String(reqUrl.searchParams.get('product') || 'AT').trim().toUpperCase();
      const offer = reqUrl.searchParams.get('offer') || '';
      const refresh = reqUrl.searchParams.get('refresh') === '1';
      if (!offer) return sendJson(res, 200, { ok: true, product: rawProd, offer, languages: [] });
      if (rawProd === 'BOTH') {
        const [atLangs, mtLangs] = await Promise.all([
          getLanguagesForOffer('AT', offer, refresh).catch(() => []),
          getLanguagesForOffer('MT', offer, refresh).catch(() => [])
        ]);
        const merged = [];
        const seen = new Set();
        for (const l of [...(atLangs || []), ...(mtLangs || [])]) {
          const k = String(l || '').trim().toLowerCase();
          if (k && !seen.has(k)) { seen.add(k); merged.push(l); }
        }
        return sendJson(res, 200, { ok: true, product: 'BOTH', offer, languages: merged });
      }
      const languages = await getLanguagesForOffer(rawProd, offer, refresh);
      return sendJson(res, 200, { ok: true, product: rawProd, offer, languages });
    }

    if (req.method === 'GET' && pathname === '/api/drive/memory') {
      return sendJson(res, 200, { ok: true, driveMemory: getDriveMemoryStats() });
    }

    if (req.method === 'POST' && pathname === '/api/drive/memory/reset') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      clearAdsetDriveMemory(body.adsetId || '');
      appendTeamActivity({ user: session.displayName, module: 'Drive Memory', account: 'ALL', summary: body.adsetId ? `Reset Drive memory for adset ${body.adsetId}` : 'Cleared full Drive memory' });
      return sendJson(res, 200, { ok: true, driveMemory: getDriveMemoryStats() });
    }

    if (req.method === 'GET' && pathname === '/api/drive/preview') {
      const prod = normalizeProductChoice(reqUrl.searchParams.get('product') || 'AT');
      const offer = reqUrl.searchParams.get('offer') || '';
      const lang = reqUrl.searchParams.get('lang') || '';
      const mediaSource = reqUrl.searchParams.get('mediaSource') || 'drive';
      const state = reqUrl.searchParams.get('state') || 'PAN India';
      const multiLangMode = reqUrl.searchParams.get('multiLangMode') || 'auto';
      const acctName = String(reqUrl.searchParams.get('account') || '').trim().toUpperCase();
      const directionParam = String(reqUrl.searchParams.get('direction') || '').trim().toLowerCase();
      const adNumbers = parseAdNumbersList(reqUrl.searchParams.get('adNums') || '');
      const start = adNumbers.length ? adNumbers[0] : (parseInt(reqUrl.searchParams.get('start') || '1', 10) || 1);
      const count = adNumbers.length ? adNumbers.length : (parseInt(reqUrl.searchParams.get('count') || '6', 10) || 6);
      const previewAcct = acctName ? (loadStore().accounts[acctName] || null) : null;

      if (mediaSource === 'multi_lang') {
        if (!offer) {
          return sendJson(res, 200, {
            ok: true,
            reason: 'Select a Drive Root folder first.',
            totalAvailable: 0, selectedCount: 0, pairedCount: 0, videoCount: 0, singleCount: 0, items: []
          });
        }
        const m = await resolveAdSetMediaGroups({
          mediaSource: 'multi_lang',
          product: prod,
          offer,
          state,
          driveStartNum: start,
          driveAdNumbers: adNumbers,
          adsCount: count,
          multiLangMode
        });
        const items = (m.groups || []).map(g => ({
          num: g.num,
          name: g.name,
          type: g.type === 'video' ? 'multi-vid' : 'multi-img',
          isPair: false
        }));
        return sendJson(res, 200, {
          ok: true,
          reason: m.reason,
          activeLangs: m.activeLangs || [],
          skippedNoLocale: m.skippedNoLocale || [],
          totalAvailable: items.length,
          selectedCount: items.length,
          pairedCount: 0,
          videoCount: items.filter(x => x.type === 'multi-vid').length,
          singleCount: items.filter(x => x.type !== 'multi-vid').length,
          items
        });
      }

      if (!offer || !lang) {
        return sendJson(res, 200, {
          ok: true,
          reason: !offer ? 'Select a Drive Root folder first.' : 'No Language subfolder available under this Root.',
          totalAvailable: 0,
          selectedCount: 0,
          pairedCount: 0,
          videoCount: 0,
          singleCount: 0,
          items: []
        });
      }

      const m = await resolveAdSetMediaGroups({
        product: prod,
        offer,
        lang,
        adsCount: count,
        driveStartNum: start,
        driveAdNumbers: adNumbers,
        mediaSource: 'drive',
        driveOrder: directionParam || (previewAcct && previewAcct.driveOrder) || 'asc'
      }, { acct: previewAcct, directionOverride: directionParam });
      const slice = (m.groups || []).slice(0, count);
      let pairedCount = 0;
      let videoCount = 0;
      let singleCount = 0;
      const items = slice.map(g => {
        if (g.isPair) pairedCount++;
        else if (g.type === 'video') videoCount++;
        else singleCount++;
        return {
          product: g._product || (prod === 'BOTH' ? 'AT' : prod),
          num: g.num,
          name: g.name,
          type: g.isPair ? 'pair' : g.type,
          isPair: g.isPair
        };
      });
      return sendJson(res, 200, {
        ok: true,
        reason: m.reason,
        direction: m.direction || directionParam || (previewAcct && previewAcct.driveOrder) || 'asc',
        totalAvailable: (m.groups || []).length,
        selectedCount: items.length,
        pairedCount,
        videoCount,
        singleCount,
        items
      });
    }

    if (req.method === 'POST' && pathname === '/api/drive/rescan') {
      clearFolderCache();
      const [at, mt] = await Promise.all([getRootsForProduct('AT', true), getRootsForProduct('MT', true)]);
      return sendJson(res, 200, { ok: true, offersByProduct: { AT: at, MT: mt } });
    }

    // ── LOCAL MEDIA UPLOAD ──
    if (req.method === 'POST' && pathname === '/api/media/upload') {
      const body = await readJsonBody(req, 120 * 1024 * 1024);
      const files = Array.isArray(body.files) ? body.files : [];
      const saved = [];
      for (const f of files) {
        const cleanName = path.basename(String(f.name || 'upload.bin')).replace(/[^a-zA-Z0-9._-]/g, '_');
        const storedName = `${Date.now()}_${Math.floor(Math.random() * 10000)}_${cleanName}`;
        const rawB64 = String(f.dataBase64 || '').replace(/^data:[^;]+;base64,/, '');
        fs.writeFileSync(path.join(UPLOADS_DIR, storedName), Buffer.from(rawB64, 'base64'));
        saved.push({ originalName: f.name, storedName });
      }
      return sendJson(res, 200, { ok: true, files: saved, grouped: groupLocalFiles(saved).map(g => ({ num: g.num, name: g.name, type: g.isPair ? 'pair' : g.type, isPair: g.isPair })) });
    }

    // ── URL VERIFICATION ──
    if (req.method === 'POST' && pathname === '/api/url/check') {
      const body = await readJsonBody(req);
      const target = String(body.url || '').trim();
      if (!/^https?:\/\/.+\..+/i.test(target)) {
        return sendJson(res, 200, { ok: false, message: 'Invalid URL format (must start with https:// or http://)' });
      }
      try {
        const resp = await fetch(target, { method: 'GET', redirect: 'follow' });
        return sendJson(res, 200, {
          ok: resp.status >= 200 && resp.status < 400,
          statusCode: resp.status,
          message: resp.status >= 200 && resp.status < 400
            ? `Reachable (HTTP ${resp.status})`
            : `Returned HTTP ${resp.status} — verify product link`
        });
      } catch (e) {
        return sendJson(res, 200, { ok: false, message: `Could not reach URL: ${e.message}` });
      }
    }

    // ── ACCOUNTS & PIXELS ──
    if (req.method === 'POST' && pathname === '/api/accounts') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const st = loadStore();
      const name = String(body.name || '').trim().toUpperCase();
      const idRaw = String(body.id || '').trim();
      if (!name || !idRaw) return sendJson(res, 400, { ok: false, error: 'Account Name and Ad Account ID are required.' });

      const actNum = idRaw.replace(/^act_/i, '').trim();
      const actId = `act_${actNum}`;
      const existing = st.accounts[name] || {};
      const token = String(body.token || '').trim() || existing.token || '';
      if (!token) return sendJson(res, 400, { ok: false, error: 'Access Token is required for a new account.' });

      // Cross-check credentials against Meta before saving if this is a new account or a new token/ID was provided
      const isNewAcct = !st.accounts[name];
      const tokenChanged = !!String(body.token || '').trim();
      const idChanged = existing.id && existing.id !== actId;
      if (isNewAcct || tokenChanged || idChanged) {
        const preCheck = await metaRequest(`/${actId}?fields=name,currency,account_status`, 'GET', null, token, 1, { accountName: name }).catch(e => ({ error: { message: e.message } }));
        if (!preCheck || preCheck.error) {
          return sendJson(res, 400, {
            ok: false,
            error: `Meta verification failed for ${name} (${actId}): ${parseMetaError(preCheck)}`
          });
        }
      }

      let partnerPolicy = 'auto';
      if (/^MA[12]$/i.test(name)) partnerPolicy = 'always_on';
      else if (/^FA/i.test(name)) partnerPolicy = false;

      let resolvedPartner = (existing.partner === true || /^(always_on|on|true|1)$/i.test(String(existing.partner || '').trim()))
        ? 'always_on'
        : false;
      if (body.partner !== undefined) {
        const pv = String(body.partner).trim().toLowerCase();
        resolvedPartner = (body.partner === true || pv === 'on' || pv === 'always_on' || pv === 'true' || pv === '1')
          ? 'always_on'
          : false;
      }

      st.accounts[name] = {
        name,
        id: actId,
        token,
        page: extractNumericId(body.page) || existing.page || '',
        ig: extractNumericId(body.ig) || existing.ig || '',
        pixel: extractNumericId(body.pixel) || existing.pixel || '',
        destUrl: String(body.destUrl || '').trim() || existing.destUrl || DEFAULT_LINK,
        mtDestUrl: body.mtDestUrl !== undefined ? String(body.mtDestUrl || '').trim() : (existing.mtDestUrl || ''),
        driveOrder: body.driveOrder !== undefined ? normalizeDriveOrder(body.driveOrder) : normalizeDriveOrder(existing.driveOrder),
        realConv: String(body.realConv || '').trim() || existing.realConv || 'real purchase',
        partnerSponsor: extractNumericId(body.sponsor || body.partnerSponsor) || existing.partnerSponsor || DEFAULT_SPONSOR_PAGE,
        partner: resolvedPartner
      };
      saveStore(st);

      // If a new token was supplied, clear any stale rate-limit cooldown from the previous token
      if (String(body.token || '').trim()) {
        resetAccountCooldown(name, true);
      }

      const health = await verifyAccountHealth(name);
      const acct = getAccountPublicList().find(a => a.name === name);
      appendTeamActivity({
        user: session.displayName,
        module: 'Accounts',
        account: name,
        summary: health.ok ? `Saved & verified (${health.metaName || name})` : `Saved, verify failed: ${health.message}`
      });
      return sendJson(res, 200, { ok: true, account: acct, health });
    }

    if (req.method === 'POST' && pathname === '/api/accounts/partner') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const st = loadStore();
      const name = String(body.name || '').trim().toUpperCase();
      if (!name || !st.accounts[name]) return sendJson(res, 404, { ok: false, error: `Account "${name}" not found.` });
      const pv = String(body.partner ?? '').trim().toLowerCase();
      st.accounts[name].partner = (body.partner === true || pv === 'on' || pv === 'always_on' || pv === 'true' || pv === '1')
        ? 'always_on'
        : false;
      saveStore(st);
      const acct = getAccountPublicList().find(a => a.name === name);
      appendTeamActivity({ user: session.displayName, module: 'Accounts', account: name, summary: `Set Partnership -> ${st.accounts[name].partner === 'always_on' ? 'ON' : 'OFF'}` });
      return sendJson(res, 200, { ok: true, account: acct, accounts: getAccountPublicList() });
    }

    if (req.method === 'POST' && pathname === '/api/accounts/drive-order') {
      const body = await readJsonBody(req);
      const st = loadStore();
      if (Array.isArray(body.ascAccounts) || Array.isArray(body.descAccounts) || (body.orders && typeof body.orders === 'object')) {
        const ascSet = new Set((body.ascAccounts || []).map(x => String(x || '').trim().toUpperCase()));
        const descSet = new Set((body.descAccounts || []).map(x => String(x || '').trim().toUpperCase()));
        for (const [k, a] of Object.entries(st.accounts || {})) {
          if (!a) continue;
          if (body.orders && body.orders[k] !== undefined) a.driveOrder = normalizeDriveOrder(body.orders[k]);
          else if (ascSet.has(k)) a.driveOrder = 'asc';
          else if (descSet.has(k)) a.driveOrder = 'desc';
        }
        saveStore(st);
        appendTeamActivity({ user: session.displayName, module: 'Drive Order', account: 'ALL', summary: `Updated account Drive order (Asc: ${Array.from(ascSet).join(',') || '—'} · Desc: ${Array.from(descSet).join(',') || '—'})` });
        return sendJson(res, 200, { ok: true, accounts: getAccountPublicList() });
      }
      const name = String(body.name || body.account || '').trim().toUpperCase();
      if (!name || !st.accounts[name]) return sendJson(res, 404, { ok: false, error: `Account "${name}" not found.` });
      st.accounts[name].driveOrder = normalizeDriveOrder(body.driveOrder);
      saveStore(st);
      const acct = getAccountPublicList().find(a => a.name === name);
      appendTeamActivity({ user: session.displayName, module: 'Drive Order', account: name, summary: `Set Drive Push Order -> ${st.accounts[name].driveOrder === 'desc' ? 'Bottom -> Top' : 'Top -> Bottom'}` });
      return sendJson(res, 200, { ok: true, account: acct, accounts: getAccountPublicList() });
    }

    if (req.method === 'POST' && pathname === '/api/accounts/verify') {
      const body = await readJsonBody(req);
      const name = body.name ? String(body.name).toUpperCase() : null;
      if (name) {
        const health = await verifyAccountHealth(name);
        return sendJson(res, 200, { ok: true, accounts: getAccountPublicList(), health });
      }
      const st = loadStore();
      const accts = Object.values(st.accounts).filter(a => a && a.id && a.token);
      const results = await mapAccountsBounded(accts, a => verifyAccountHealth(a.name), 3);
      return sendJson(res, 200, { ok: true, accounts: getAccountPublicList(), results });
    }

    // ── MULTI-USER ATOMIC STAGING QUEUE ──
    if (req.method === 'POST' && pathname === '/api/queue/item') {
      const body = await readJsonBody(req);
      if (!body.item || !body.item.uid) return sendJson(res, 400, { ok: false, error: 'Queue item with uid is required.' });
      const saved = upsertQueueItem(body.item, session.displayName);
      broadcast('queue_changed', { op: 'upsert', item: saved, by: session.displayName });
      return sendJson(res, 200, { ok: true, op: 'upsert', item: saved });
    }

    if (req.method === 'POST' && pathname === '/api/queue/batch') {
      const body = await readJsonBody(req);
      if (Array.isArray(body.items)) {
        const saved = upsertQueueItemsBatch(body.items, session.displayName);
        if (saved.length) broadcast('queue_changed', { op: 'upsert_many', items: saved, by: session.displayName });
        return sendJson(res, 200, { ok: true, op: 'upsert_many', items: saved });
      }
      if (Array.isArray(body.selectUids)) {
        const changed = setQueueSelectionBatch(body.selectUids, !!body.selected);
        if (changed.length) broadcast('queue_changed', { op: 'select_many', uids: changed, selected: !!body.selected, by: session.displayName });
        return sendJson(res, 200, { ok: true, op: 'select_many', uids: changed, selected: !!body.selected });
      }
      return sendJson(res, 400, { ok: false, error: 'Provide items or selectUids.' });
    }

    if (req.method === 'DELETE' && pathname === '/api/queue/item') {
      const body = await readJsonBody(req);
      const uid = String(body.uid || '');
      deleteQueueItem(uid);
      broadcast('queue_changed', { op: 'delete', uid, by: session.displayName });
      return sendJson(res, 200, { ok: true, op: 'delete', uid });
    }

    if (req.method === 'POST' && pathname === '/api/queue/schedule') {
      const body = await readJsonBody(req);
      const uids = Array.isArray(body.uids) ? body.uids.map(String) : (body.uid ? [String(body.uid)] : []);
      if (!uids.length) return sendJson(res, 400, { ok: false, error: 'Missing campaign uid to schedule.' });
      const rawTime = String(body.scheduledTime || '').trim();
      const rawDate = String(body.scheduledDate || '').trim();
      let parsed = null;
      if (rawTime && !body.clear) {
        parsed = parseScheduledLaunchTime(rawTime, rawDate);
        if (!parsed || parsed.error) {
          return sendJson(res, 400, { ok: false, error: (parsed && parsed.error) || 'Invalid 24h time (use HH:MM).' });
        }
      }
      const curSt = loadStore();
      const updatedItems = [];
      for (const uid of uids) {
        const q = (curSt.stagedQueue || []).find(x => String(x.uid) === uid);
        if (!q || q.status === 'published' || q.status === 'launching') continue;
        const patched = parsed
          ? updateQueueItemPatch(uid, {
              scheduledAt: parsed.scheduledAt,
              scheduledDateIst: parsed.scheduledDateIst,
              scheduledTimeIst: parsed.scheduledTimeIst,
              scheduledDisplay: parsed.scheduledDisplay,
              statusText: `Scheduled ⏰ ${parsed.scheduledDisplay}`
            }, { defer: true })
          : updateQueueItemPatch(uid, {
              scheduledAt: null,
              scheduledDateIst: '',
              scheduledTimeIst: '',
              scheduledDisplay: '',
              statusText: q.status === 'validated' ? 'Ready (Validated)' : 'Draft'
            }, { defer: true });
        if (patched) updatedItems.push(patched);
      }
      if (updatedItems.length) broadcast('queue_changed', { op: 'upsert_many', items: updatedItems, by: session.displayName });
      return sendJson(res, 200, { ok: true, op: 'upsert_many', scheduled: parsed, items: updatedItems });
    }

    if (req.method === 'POST' && pathname === '/api/queue/clear-launched') {
      const body = await readJsonBody(req);
      const queue = clearCompletedQueueItems(body.onlyMine ? session.displayName : null);
      broadcast('queue_changed', { stagedQueue: queue, by: session.displayName });
      return sendJson(res, 200, { ok: true, stagedQueue: queue });
    }

    if (req.method === 'PUT' && pathname === '/api/queue') {
      const body = await readJsonBody(req);
      const st = loadStore();
      st.stagedQueue = Array.isArray(body.queue) ? body.queue : [];
      saveStore(st);
      broadcast('queue_changed', { stagedQueue: st.stagedQueue, by: session.displayName });
      return sendJson(res, 200, { ok: true });
    }

    // ── IG PRESETS, LOCATIONS & AD COPIES ──
    if (req.method === 'GET' && pathname === '/api/locations') {
      const st = loadStore();
      const locId = reqUrl.searchParams.get('id');
      if (locId) {
        const found = (st.locations || []).find(l => String(l.id) === String(locId) || String(l.name) === String(locId)) || null;
        return sendJson(res, 200, { ok: true, location: found });
      }
      if (reqUrl.searchParams.get('summary') === '1') {
        return sendJson(res, 200, { ok: true, locations: (st.locations || []).map(summarizeLocationForBootstrap), states: (st.locations || []).map(l => l.name) });
      }
      return sendJson(res, 200, { ok: true, locations: st.locations || [], states: (st.locations || []).map(l => l.name) });
    }

    if (req.method === 'GET' && pathname === '/api/locations/search') {
      const q = reqUrl.searchParams.get('q') || '';
      const account = reqUrl.searchParams.get('account') || '';
      const country = reqUrl.searchParams.get('country') || 'IN';
      const results = await searchLocationsInMeta(q, account, country);
      return sendJson(res, 200, { ok: true, results });
    }

    if (req.method === 'POST' && pathname === '/api/locations/pincodes') {
      const body = await readJsonBody(req);
      const out = await lookupPinCodesInMeta(body.pins || '', body.account || '');
      return sendJson(res, 200, { ok: true, ...out });
    }

    if (req.method === 'POST' && pathname === '/api/locations') {
      const body = await readJsonBody(req);
      const st = loadStore();
      const name = String(body.name || '').trim();
      if (!name) return sendJson(res, 400, { ok: false, error: 'Location name is required.' });

      const radiusKm = Math.max(17, Math.min(80, parseInt(body.radiusKm, 10) || 40));
      let verified;
      try {
        verified = await verifyLocationDetails({
          name,
          geoItems: Array.isArray(body.geoItems) ? body.geoItems : [],
          placesText: body.placesText || '',
          radiusKm
        });
      } catch (verErr) {
        return sendJson(res, 400, { ok: false, error: verErr.message || 'Location verification failed in Meta.' });
      }

      const geoItems = verified.geoItems;
      const placesText = verified.placesText;
      const kind = String(body.kind || (geoItems.length === 1 && geoItems[0].type === 'city' ? 'city' : (geoItems.length === 1 && geoItems[0].type === 'country' ? 'country' : 'cluster')));

      st.locations = Array.isArray(st.locations) ? st.locations : [];
      const editId = body.id ? String(body.id) : '';
      const idx = st.locations.findIndex(l =>
        (editId && l.id === editId) || l.name.toLowerCase() === name.toLowerCase()
      );

      const languages = body.languages !== undefined
        ? normalizeLangListInput(body.languages)
        : (idx >= 0 && Array.isArray(st.locations[idx].languages) ? st.locations[idx].languages : []);

      const entry = {
        id: idx >= 0 ? st.locations[idx].id : `${makeLocationSlug(name)}_${Date.now().toString(36)}`,
        name,
        kind,
        placesText,
        radiusKm,
        geoItems,
        languages,
        // Places/pin codes to EXCLUDE whenever this location is used (picked from Meta search, so keys are verified)
        excludeGeoItems: (Array.isArray(body.excludeGeoItems) ? body.excludeGeoItems : (idx >= 0 ? (st.locations[idx].excludeGeoItems || []) : []))
          .filter(g => g && g.key)
          .map(g => ({ key: String(g.key), type: String(g.type || 'city'), name: String(g.name || g.key), region: String(g.region || ''), primary_city: String(g.primary_city || ''), country_code: String(g.country_code || 'IN') }))
          .slice(0, 2000),
        verified: true,
        builtIn: idx >= 0 ? !!st.locations[idx].builtIn : false,
        updatedAt: new Date().toISOString()
      };

      if (idx >= 0) st.locations[idx] = entry;
      else st.locations.unshift(entry);
      saveStore(st);
      clearGeoCache();
      return sendJson(res, 200, {
        ok: true,
        location: entry,
        locations: st.locations,
        states: st.locations.map(l => l.name),
        stateAllowedLangs: getEffectiveStateLangMap(),
        verification: { verified: true, count: verified.verifiedCount, summary: verified.summary }
      });
    }

    if (req.method === 'POST' && pathname === '/api/locations/languages') {
      const body = await readJsonBody(req);
      const st = loadStore();
      st.locations = Array.isArray(st.locations) ? st.locations : [];
      const id = String(body.id || '').trim();
      const name = String(body.name || '').trim().toLowerCase();
      const idx = st.locations.findIndex(l =>
        (id && l.id === id) || (name && String(l.name || '').trim().toLowerCase() === name)
      );
      if (idx < 0) return sendJson(res, 404, { ok: false, error: 'Location not found.' });
      st.locations[idx].languages = normalizeLangListInput(body.languages);
      st.locations[idx].updatedAt = new Date().toISOString();
      saveStore(st);
      return sendJson(res, 200, {
        ok: true,
        location: st.locations[idx],
        locations: st.locations,
        stateAllowedLangs: getEffectiveStateLangMap()
      });
    }

    if (req.method === 'POST' && pathname === '/api/locations/verify-targeting') {
      // Ask Meta to check an include + exclude combination (returns audience size or Meta's exact error)
      const body = await readJsonBody(req);
      const st = loadStore();
      const acctName = String(body.account || 'FA2').toUpperCase();
      const acct = st.accounts[acctName];
      if (!acct || !acct.token) return sendJson(res, 400, { ok: false, error: `Account ${acctName} is not configured.` });
      try {
        const include = String(body.include || '').trim();
        if (!include) return sendJson(res, 400, { ok: false, error: 'Pick at least one location to include.' });
        const geo = await resolveGeo(include, acct.token);
        const excl = await resolveExcludeGeo(String(body.exclude || ''), acct.token, include);
        const spec = { geo_locations: geo, age_min: 24, age_max: 64 };
        if (excl && Object.keys(excl).length) spec.excluded_geo_locations = excl;
        const actId = String(acct.id).startsWith('act_') ? acct.id : `act_${acct.id}`;
        // Meta answers a new (big) location combo with 0 / estimate_ready:false while it counts — ask again
        let r = null;
        for (let attempt = 0; attempt < 4; attempt++) {
          if (attempt) await new Promise(ok => setTimeout(ok, 1500 * attempt));
          r = await metaRequest(`/${actId}/reachestimate?targeting_spec=${encodeURIComponent(JSON.stringify(spec))}`, 'GET', null, acct.token);
          if (r && r.error) return sendJson(res, 200, { ok: false, error: parseMetaError(r), geo, exclude: excl });
          const dd = (r && r.data) || {};
          if (dd.estimate_ready !== false && (dd.users_upper_bound || 0) > 0) break;
        }
        const d = (r && r.data) || {};
        const count = k => (geo[k] || []).length + 0;
        return sendJson(res, 200, {
          ok: true,
          account: acctName,
          lower: d.users_lower_bound || 0,
          upper: d.users_upper_bound || 0,
          include: { regions: count('regions'), cities: count('cities'), subcities: count('subcities'), neighborhoods: count('neighborhoods'), zips: count('zips'), countries: count('countries') },
          exclude: excl ? { regions: (excl.regions || []).length, cities: (excl.cities || []).length, subcities: (excl.subcities || []).length, neighborhoods: (excl.neighborhoods || []).length, zips: (excl.zips || []).length } : null
        });
      } catch (e) {
        return sendJson(res, 200, { ok: false, error: e.message });
      }
    }

    if (req.method === 'POST' && pathname === '/api/locations/delete') {
      const body = await readJsonBody(req);
      const st = loadStore();
      const id = String(body.id || '').trim();
      const name = String(body.name || '').trim().toLowerCase();
      st.locations = (st.locations || []).filter(l => {
        if (id && l.id === id) return false;
        if (name && l.name.toLowerCase() === name) return false;
        return true;
      });
      saveStore(st);
      clearGeoCache();
      return sendJson(res, 200, {
        ok: true,
        locations: st.locations,
        states: st.locations.map(l => l.name),
        stateAllowedLangs: getEffectiveStateLangMap()
      });
    }

    if (req.method === 'PUT' && pathname === '/api/ig-presets') {
      const body = await readJsonBody(req);
      const st = loadStore();
      if (Array.isArray(body.igPresets)) {
        st.igPresets = body.igPresets
          .filter(p => p && String(p.name || '').trim())
          .map(p => ({
            name: String(p.name).trim(),
            notes: String(p.notes || '').trim(),
            keywords: keywordsToString(p.keywords)
          }));
        st.igTargetingCache = {};
        saveStore(st);
      }
      let verification = null;
      if (body.verifyKeywords) {
        verification = await verifyIGKeywords(body.verifyKeywords).catch(() => null);
      }
      return sendJson(res, 200, { ok: true, igPresets: st.igPresets, verification });
    }

    if (req.method === 'PUT' && pathname === '/api/ad-copies') {
      const body = await readJsonBody(req);
      const st = loadStore();
      if (body.adCopies && typeof body.adCopies === 'object') {
        st.adCopies = body.adCopies;
      }
      if (body.mtAdCopies && typeof body.mtAdCopies === 'object') {
        st.mtAdCopies = body.mtAdCopies;
      }
      saveStore(st);
      appendTeamActivity({ user: session.displayName, module: 'Ad Copies', account: 'ALL', summary: 'Updated AT / MT Language Ad Copies' });
      return sendJson(res, 200, { ok: true, adCopies: st.adCopies, mtAdCopies: st.mtAdCopies || {} });
    }

    // ── BASE AD SET GROUPS (SAVED REUSABLE AD SET STACKS BY STATE) ──
    if (req.method === 'GET' && pathname === '/api/base-groups') {
      const st = loadStore();
      return sendJson(res, 200, { ok: true, baseGroups: st.baseGroups || [] });
    }

    if (req.method === 'POST' && pathname === '/api/base-groups') {
      const body = await readJsonBody(req);
      const st = loadStore();
      st.baseGroups = Array.isArray(st.baseGroups) ? st.baseGroups : [];
      const name = String(body.name || '').trim();
      if (!name) return sendJson(res, 400, { ok: false, error: 'Base Group name is required.' });
      const product = normalizeProductChoice(body.product, 'AT');
      const state = String(body.state || 'PAN India').trim();
      const rawAdsets = Array.isArray(body.adsets) ? body.adsets : [];
      const adsets = rawAdsets.map(a => normalizeBaseGroupAdSet(a, product)).filter(a => a.offer);
      if (!adsets.length) return sendJson(res, 400, { ok: false, error: 'Add at least 1 valid Ad Set with a Root folder.' });

      const editId = body.id ? String(body.id).trim() : '';
      const idx = st.baseGroups.findIndex(g => (editId && g.id === editId) || g.name.toLowerCase() === name.toLowerCase());
      const nowIso = new Date().toISOString();
      const entry = {
        id: idx >= 0 ? st.baseGroups[idx].id : `bg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        name,
        state,
        product,
        notes: String(body.notes || '').trim(),
        adsets,
        createdBy: idx >= 0 ? (st.baseGroups[idx].createdBy || session.displayName) : session.displayName,
        createdAt: idx >= 0 ? (st.baseGroups[idx].createdAt || nowIso) : nowIso,
        updatedAt: nowIso
      };
      if (idx >= 0) st.baseGroups[idx] = entry;
      else st.baseGroups.unshift(entry);
      saveStore(st);
      return sendJson(res, 200, { ok: true, baseGroup: entry, baseGroups: st.baseGroups });
    }

    if (req.method === 'POST' && pathname === '/api/base-groups/delete') {
      const body = await readJsonBody(req);
      const st = loadStore();
      const id = String(body.id || '').trim();
      st.baseGroups = (st.baseGroups || []).filter(g => g && g.id !== id);
      saveStore(st);
      return sendJson(res, 200, { ok: true, baseGroups: st.baseGroups });
    }

    if (req.method === 'POST' && pathname === '/api/base-groups/import-csv') {
      const body = await readJsonBody(req);
      const st = loadStore();
      const rawText = String(body.text || '').trim();
      if (!rawText) return sendJson(res, 400, { ok: false, error: 'Paste CSV / spreadsheet table rows first.' });
      const [atOffers, mtOffers] = await Promise.all([
        getRootsForProduct('AT', true).catch(() => []),
        getRootsForProduct('MT', true).catch(() => [])
      ]);
      const rows = parseTabularText(rawText);
      const parsedGroups = rowsToBaseGroups(rows, {
        defaultState: String(body.defaultState || '').trim(),
        defaultProduct: String(body.defaultProduct || 'AT').trim(),
        defaultGroupName: String(body.defaultGroupName || '').trim(),
        offersByProduct: { AT: atOffers, MT: mtOffers }
      });
      if (!parsedGroups.length) {
        return sendJson(res, 400, { ok: false, error: 'No valid Ad Set rows found. Include columns like Group Name, State, Product, Root, Language.' });
      }
      if (body.dryRun) {
        return sendJson(res, 200, { ok: true, dryRun: true, previewGroups: parsedGroups });
      }
      st.baseGroups = Array.isArray(st.baseGroups) ? st.baseGroups : [];
      const nowIso = new Date().toISOString();
      let savedCount = 0;
      for (const pg of parsedGroups) {
        const idx = st.baseGroups.findIndex(g => g.name.toLowerCase() === pg.name.toLowerCase());
        const entry = {
          id: idx >= 0 ? st.baseGroups[idx].id : `bg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          ...pg,
          createdBy: idx >= 0 ? (st.baseGroups[idx].createdBy || session.displayName) : session.displayName,
          createdAt: idx >= 0 ? (st.baseGroups[idx].createdAt || nowIso) : nowIso,
          updatedAt: nowIso
        };
        if (idx >= 0) st.baseGroups[idx] = entry;
        else st.baseGroups.unshift(entry);
        savedCount++;
      }
      saveStore(st);
      return sendJson(res, 200, { ok: true, savedCount, baseGroups: st.baseGroups });
    }

    if (req.method === 'POST' && pathname === '/api/base-groups/import-sheet') {
      const body = await readJsonBody(req);
      const urlOrId = String(body.url || body.spreadsheetId || '').trim();
      const idMatch = urlOrId.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]{10,80})/) || urlOrId.match(/^([A-Za-z0-9_-]{10,80})$/);
      if (!idMatch) return sendJson(res, 400, { ok: false, error: 'Provide a valid Google Sheet URL or Spreadsheet ID.' });
      const spreadsheetId = idMatch[1];
      const gidMatch = urlOrId.match(/[?&#]gid=(\d+)/);
      const wantGid = body.gid !== undefined ? String(body.gid) : (gidMatch ? gidMatch[1] : '');

      try {
        const meta = await runGsheetsCli(['readonly', 'list-sheets', spreadsheetId, '--json']);
        const sheets = Array.isArray(meta.sheets) ? meta.sheets : (Array.isArray(meta) ? meta : []);
        const wantAllTemplates = !!body.allTemplates;
        const targetSheet = (wantAllTemplates && sheets.find(s => /^templates$/i.test(String(s.title || '').trim())))
          || (wantGid && sheets.find(s => String(s.sheetId) === wantGid || String(s.id) === wantGid))
          || sheets.find(s => /^templates$/i.test(String(s.title || '').trim()))
          || sheets[0]
          || { title: 'Sheet1' };
        const tabTitle = String(targetSheet.title || 'Sheet1').replace(/'/g, '');
        const sheetData = await runGsheetsCli(['readonly', 'read', spreadsheetId, `${tabTitle}!A1:Z2000`, '--json']);
        const values = Array.isArray(sheetData.values) ? sheetData.values : (Array.isArray(sheetData) ? sheetData : []);
        const [atOffers, mtOffers] = await Promise.all([
          getRootsForProduct('AT', true).catch(() => []),
          getRootsForProduct('MT', true).catch(() => [])
        ]);
        const parsedGroups = rowsToBaseGroups(values, {
          defaultState: String(body.defaultState || '').trim(),
          defaultProduct: String(body.defaultProduct || 'AT').trim(),
          defaultGroupName: String(body.defaultGroupName || '').trim(),
          sheetTabTitle: /^templates$/i.test(tabTitle) ? '' : tabTitle,
          offersByProduct: { AT: atOffers, MT: mtOffers }
        });
        if (!parsedGroups.length) {
          return sendJson(res, 400, { ok: false, error: `Read ${values.length} rows from "${tabTitle}" but could not detect Ad Set columns (Root/State/Language).` });
        }
        const st = loadStore();
        st.baseGroups = Array.isArray(st.baseGroups) ? st.baseGroups : [];
        const nowIso = new Date().toISOString();
        for (const pg of parsedGroups) {
          const idx = st.baseGroups.findIndex(g => g.name.toLowerCase() === pg.name.toLowerCase());
          const entry = {
            id: idx >= 0 ? st.baseGroups[idx].id : `bg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            ...pg,
            createdBy: idx >= 0 ? (st.baseGroups[idx].createdBy || session.displayName) : session.displayName,
            createdAt: idx >= 0 ? (st.baseGroups[idx].createdAt || nowIso) : nowIso,
            updatedAt: nowIso
          };
          if (idx >= 0) st.baseGroups[idx] = entry;
          else st.baseGroups.unshift(entry);
        }
        saveStore(st);
        return sendJson(res, 200, { ok: true, sheetTitle: tabTitle, savedCount: parsedGroups.length, baseGroups: st.baseGroups });
      } catch (err) {
        const msg = String(err.message || err);
        const needsAuth = /not signed in|authentication|auth|token|login/i.test(msg);
        return sendJson(res, needsAuth ? 401 : 400, {
          ok: false,
          needsAuth,
          error: needsAuth
            ? 'Google Sheets plugin is not signed in yet. Sign in to Google Sheets in Antigravity Plugins Manager, OR copy-paste the sheet rows into the "Paste Sheet Rows / CSV" box below (works immediately).'
            : msg
        });
      }
    }

    // ── ON-DEMAND ACCOUNT BALANCES (MANUAL FETCH ONLY — NEVER CALLED ON PAGE REFRESH) ──
    if (req.method === 'GET' && pathname === '/api/accounts/balances') {
      const st = loadStore();
      const single = String(reqUrl.searchParams.get('account') || 'ALL').trim().toUpperCase();
      const order = ['MA1', 'MA2', 'MA3', 'MA4', 'FA1', 'FA2', 'FA3', 'FA5'];
      let accts = Object.values(st.accounts || {}).filter(a => a && a.token && a.id);
      if (single && single !== 'ALL') {
        accts = accts.filter(a => String(a.name || '').toUpperCase() === single);
      }
      accts.sort((a, b) => {
        const ia = order.indexOf(String(a.name || '').toUpperCase());
        const ib = order.indexOf(String(b.name || '').toUpperCase());
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
      });

      const fields = encodeURIComponent('name,currency,balance,amount_spent,spend_cap,account_status,is_prepay_account,funding_source_details{display_string,coupon}');
      const results = await mapAccountsBounded(accts, async acct => {
        try {
          const r = await metaRequest(`/${acct.id}?fields=${fields}`, 'GET', null, acct.token, 1, {
            accountName: acct.name,
            failFastOnCooldown: true
          });
          if (!r || r.error) throw new Error(parseMetaError(r || { error: { message: 'Failed to load balance' } }));
          const disp = (r.funding_source_details && r.funding_source_details.display_string) ? String(r.funding_source_details.display_string) : '';
          let availableRs = null;
          if (r.is_prepay_account && disp) {
            const m = disp.match(/([\d,]+(?:\.\d+)?)/);
            if (m) availableRs = Math.round(parseFloat(m[1].replace(/,/g, '')) * 100) / 100;
          }
          const currentDueRs = Math.round((parseFloat(r.balance || 0) / 100) * 100) / 100;
          const amountSpentRs = Math.round((parseFloat(r.amount_spent || 0) / 100) * 100) / 100;
          const spendCapRs = Math.round((parseFloat(r.spend_cap || 0) / 100) * 100) / 100;
          const couponDisplay = (r.funding_source_details && r.funding_source_details.coupon && r.funding_source_details.coupon.display_amount)
            ? String(r.funding_source_details.coupon.display_amount)
            : '';
          return {
            name: acct.name,
            adAccountName: r.name || acct.name,
            currency: r.currency || 'INR',
            accountStatus: r.account_status || 1,
            isPrepay: !!r.is_prepay_account,
            displayString: disp,
            availableRs,
            currentDueRs,
            amountSpentRs,
            spendCapRs,
            couponDisplay,
            checkedAt: Date.now(),
            error: ''
          };
        } catch (e) {
          return {
            name: acct.name,
            adAccountName: acct.name,
            currency: 'INR',
            accountStatus: 0,
            isPrepay: false,
            displayString: '',
            availableRs: null,
            currentDueRs: null,
            amountSpentRs: null,
            spendCapRs: null,
            couponDisplay: '',
            checkedAt: Date.now(),
            error: e.message || String(e)
          };
        }
      }, 4);

      return sendJson(res, 200, { ok: true, fetchedAt: Date.now(), accounts: results });
    }

    // ── VALIDATE / LAUNCH / PER-JOB STOP ──
    if (req.method === 'POST' && pathname === '/api/validate') {
      const body = await readJsonBody(req);
      const resData = await handleValidateQueue(body.items || [], session);
      return sendJson(res, 200, resData);
    }

    if (req.method === 'POST' && pathname === '/api/launch/sheet-preview') {
      const body = await readJsonBody(req);
      const { rows, workbookSheets, sheetTitle, tabs } = await readLaunchSheetRows({
        sheetUrl: body.sheetUrl || '',
        pastedText: body.pastedText || '',
        sheets: Array.isArray(body.sheets) ? body.sheets : null,
        xlsxBase64: body.xlsxBase64 || '',
        selectedTab: body.selectedTab || '',
        runGsheetsCli
      });
      const [atOffers, mtOffers] = await Promise.all([
        getRootsForProduct('AT', true).catch(() => []),
        getRootsForProduct('MT', true).catch(() => [])
      ]);
      const parseOpts = {
        store: loadStore(),
        offersByProduct: { AT: atOffers, MT: mtOffers },
        queryCachedTopAds: opts => queryCachedTopAds({ ...(opts || {}), userKey: session.username }),
        mode: body.mode || 'campaign'
      };
      const parsed = Array.isArray(workbookSheets)
        ? parseLaunchWorkbookAllTabs(workbookSheets, parseOpts)
        : parseLaunchSheetRows(rows, parseOpts);
      return sendJson(res, 200, {
        ok: true,
        sheetTitle,
        tabs: Array.isArray(tabs) ? tabs : [],
        totalRows: parsed.totalRows,
        totalCampaigns: parsed.campaigns.length,
        totalAdSets: parsed.campaigns.reduce((s, c) => s + (c.adsets ? c.adsets.length : 0), 0),
        campaigns: parsed.campaigns,
        rowErrors: parsed.rowErrors,
        warnings: parsed.warnings
      });
    }

    if (req.method === 'POST' && pathname === '/api/launch/sheet-sync') {
      const body = await readJsonBody(req);
      const campaigns = Array.isArray(body.campaigns) ? body.campaigns : [];
      if (!campaigns.length) return sendJson(res, 400, { ok: false, error: 'No campaigns selected to sync/fix.' });
      const acctList = Array.from(new Set(campaigns.map(c => String(c.accountName || '').toUpperCase()).filter(Boolean)));
      const preflight = preFlightCheckAccounts(acctList, campaigns.length * 4, { allowBusyQueue: true });
      if (!preflight.ok && !body.ignoreWarnings) {
        return sendJson(res, 409, { ok: false, error: preflight.blocked.join(' | '), preflight });
      }
      const job = registerJob({
        owner: session.username,
        task: body.existingOnly ? 'Sheet Existing-Camp AdSet Launch' : 'Sheet Sync/Fix',
        accounts: acctList
      });
      const sheetTitle = String(body.sheetTitle || '').trim();
      try {
        appendActivity({
          cat: 'sheet_launch',
          jobId: job.jobId,
          user: session.displayName,
          source: sheetTitle || (body.existingOnly ? 'Sheet (Existing Camp)' : 'Google Sheet / Excel'),
          account: acctList.join(','),
          action: body.existingOnly ? 'SHEET_EXISTING_ADSET_START' : 'SHEET_SYNC_START',
          status: 'INFO',
          change: `${campaigns.length} camp(s)`,
          detail: `Started ${body.existingOnly ? 'Existing-Campaign Ad Set Launch' : 'Sheet Sync / Fix'} for ${campaigns.length} campaign(s) [${body.launchStatus || 'ACTIVE'}].`
        });
      } catch {}
      sendJson(res, 202, { ok: true, started: true, jobId: job.jobId, count: campaigns.length, warnings: preflight.warnings });
      syncSheetCampaigns({
        campaigns,
        launchStatus: body.launchStatus || 'ACTIVE',
        userName: session.displayName,
        jobId: job.jobId,
        existingOnly: !!body.existingOnly,
        sheetTitle,
        onLog: (msg, type = 'info') => broadcast('log', { jobId: job.jobId, owner: session.username, type, msg })
      })
        .then(resData => broadcast('sheet_sync_done', { ...resData, jobId: job.jobId, owner: session.username }))
        .catch(err => broadcast('sheet_sync_done', { ok: false, jobId: job.jobId, owner: session.username, error: err.message || String(err) }))
        .finally(() => finishJob(job.jobId));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/launch/sheet-push-ads') {
      const body = await readJsonBody(req);
      const campaigns = Array.isArray(body.campaigns) ? body.campaigns : [];
      if (!campaigns.length) return sendJson(res, 400, { ok: false, error: 'No ad sets selected to push ads into.' });
      const acctList = Array.from(new Set(campaigns.map(c => String(c.accountName || '').toUpperCase()).filter(Boolean)));
      const preflight = preFlightCheckAccounts(acctList, campaigns.length * 4, { allowBusyQueue: true });
      if (!preflight.ok && !body.ignoreWarnings) {
        return sendJson(res, 409, { ok: false, error: preflight.blocked.join(' | '), preflight });
      }
      const job = registerJob({ owner: session.username, task: 'Sheet Ads Push', accounts: acctList });
      const sheetTitle = String(body.sheetTitle || '').trim();
      try {
        appendActivity({
          cat: 'sheet_launch',
          jobId: job.jobId,
          user: session.displayName,
          source: sheetTitle || 'Sheet (Push Ads)',
          account: acctList.join(','),
          action: 'SHEET_ADS_PUSH_START',
          status: 'INFO',
          change: `${campaigns.length} camp(s)`,
          detail: `Started Sheet Ads Push for ${campaigns.length} campaign group(s) [${body.launchStatus || 'ACTIVE'}].`
        });
      } catch {}
      sendJson(res, 202, { ok: true, started: true, jobId: job.jobId, count: campaigns.length, warnings: preflight.warnings });
      pushAdsIntoExistingAdSets({
        campaigns,
        launchStatus: body.launchStatus || 'ACTIVE',
        userName: session.displayName,
        jobId: job.jobId,
        sheetTitle,
        onLog: (msg, type = 'info') => broadcast('log', { jobId: job.jobId, owner: session.username, type, msg })
      })
        .then(resData => broadcast('sheet_sync_done', { ...resData, jobId: job.jobId, owner: session.username }))
        .catch(err => broadcast('sheet_sync_done', { ok: false, jobId: job.jobId, owner: session.username, error: err.message || String(err) }))
        .finally(() => finishJob(job.jobId));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/launch') {
      const body = await readJsonBody(req);
      const items = Array.isArray(body.items) ? body.items : [];
      const launchStatus = body.launchStatus || 'ACTIVE';
      if (!items.length) return sendJson(res, 400, { ok: false, error: 'No campaigns selected to launch.' });

      const acctList = Array.from(new Set(items.map(x => String(x.accountName || '').toUpperCase()).filter(Boolean)));
      const preflight = preFlightCheckAccounts(acctList, items.length * 8, { allowBusyQueue: true });
      if (!preflight.ok && !body.ignoreWarnings) {
        return sendJson(res, 409, { ok: false, error: preflight.blocked.join(' | '), preflight });
      }

      const sheetItems = items.filter(x => x && x.source === 'sheet');
      const allFromSheet = sheetItems.length > 0 && sheetItems.length === items.length;
      const job = registerJob({ owner: session.username, task: allFromSheet ? 'Sheet Launch' : 'Launch', accounts: acctList });
      if (sheetItems.length) {
        const sheetTitles = Array.from(new Set(sheetItems.map(x => x.sheetTitle || 'Google Sheet / Excel').filter(Boolean)));
        try {
          appendActivity({
            cat: 'sheet_launch',
            jobId: job.jobId,
            user: session.displayName,
            source: sheetTitles.join(', '),
            account: acctList.join(','),
            action: 'SHEET_LAUNCH_START',
            status: 'INFO',
            change: `${sheetItems.length} camp(s)`,
            detail: `Started Sheet Launch for ${sheetItems.length} campaign(s) [${launchStatus}].`
          });
        } catch {}
      }
      for (const it of items) {
        if (it && it.uid) updateQueueItemPatch(it.uid, { scheduledAt: null, scheduledDateIst: '', scheduledTimeIst: '', scheduledDisplay: '' });
      }
      sendJson(res, 202, { ok: true, started: true, jobId: job.jobId, count: items.length, warnings: preflight.warnings });
      handleLaunchQueue(items, launchStatus, session, job)
        .then(resData => broadcast('launch_done', resData))
        .catch(err => broadcast('launch_done', { ok: false, jobId: job.jobId, owner: session.username, error: err.message || String(err), results: [] }));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/launch/resume') {
      const body = await readJsonBody(req);
      const st = loadStore();
      const uids = new Set(Array.isArray(body.uids) ? body.uids.map(String) : (body.uid ? [String(body.uid)] : []));
      const allInterrupted = !!body.allInterrupted;
      const items = (st.stagedQueue || []).filter(q => {
        if (!q || q.status === 'published' || q.status === 'launching') return false;
        const canResume = ['warning', 'error', 'stopped'].includes(q.status)
          || !!(q.launchCheckpoint && q.launchCheckpoint.campaignId)
          || !!(q.result && q.result.campaignId);
        if (!canResume) return false;
        if (allInterrupted) return true;
        return uids.has(String(q.uid));
      });
      if (!items.length) return sendJson(res, 400, { ok: false, error: 'No interrupted or paused campaigns found to continue.' });

      const launchStatus = body.launchStatus || (items[0].launchCheckpoint && items[0].launchCheckpoint.launchStatus) || 'ACTIVE';
      const acctList = Array.from(new Set(items.map(x => String(x.accountName || '').toUpperCase()).filter(Boolean)));
      const preflight = preFlightCheckAccounts(acctList, items.length * 4, { allowBusyQueue: true });
      if (!preflight.ok && !body.ignoreWarnings) {
        return sendJson(res, 409, { ok: false, error: preflight.blocked.join(' | '), preflight });
      }

      const job = registerJob({ owner: session.username, task: 'Resume Launch', accounts: acctList });
      sendJson(res, 202, { ok: true, started: true, resumed: true, jobId: job.jobId, count: items.length, warnings: preflight.warnings });
      handleLaunchQueue(items, launchStatus, session, job, { resumeMode: true })
        .then(resData => broadcast('launch_done', resData))
        .catch(err => broadcast('launch_done', { ok: false, jobId: job.jobId, owner: session.username, error: err.message || String(err), results: [] }));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/launch/discard') {
      const body = await readJsonBody(req);
      const st = loadStore();
      const uids = new Set(Array.isArray(body.uids) ? body.uids.map(String) : (body.uid ? [String(body.uid)] : []));
      if (!uids.size) return sendJson(res, 400, { ok: false, error: 'Missing campaign uid to delete & reset.' });

      const resetResults = [];
      for (const q of (st.stagedQueue || [])) {
        if (!uids.has(String(q.uid))) continue;
        if (q.status === 'launching' || q.status === 'published') {
          resetResults.push({ uid: q.uid, ok: false, error: `Cannot discard campaign with status "${q.status}".` });
          continue;
        }
        const cp = q.launchCheckpoint;
        const campId = (cp && cp.campaignId) || (q.result && q.result.campaignId) || '';
        const completedCount = (cp && Array.isArray(cp.completedAdsets) ? cp.completedAdsets.length : 0)
          || (q.result && Array.isArray(q.result.adsets) ? q.result.adsets.length : 0);
        if (!body.force && completedCount >= 3) {
          resetResults.push({ uid: q.uid, ok: false, error: `${completedCount} Ad Sets already completed (>= 3) — use Continue instead of deleting.` });
          continue;
        }
        const acctName = String(q.accountName || '').toUpperCase();
        const acct = st.accounts[acctName];
        if (campId && acct && acct.token) {
          const del = await deleteCampaignCompletely(acct, campId);
          if (!del.ok) {
            resetResults.push({ uid: q.uid, ok: false, error: `Failed to delete Meta campaign ${campId}: ${del.error}` });
            continue;
          }
          appendLaunchLog({
            account: acctName,
            campaignName: q.campName || '',
            campaignId: String(campId),
            stage: 'CAMPAIGN_DISCARDED',
            status: 'warning',
            detail: `Deleted partial Meta campaign (${completedCount} Ad Set(s)) and reset queue row for fresh launch.`
          });
        }
        const patch = {
          status: 'draft',
          statusText: 'Draft (Reset for Fresh Launch)',
          launchCheckpoint: null,
          result: null,
          validation: null,
          selected: true
        };
        updateQueueItemPatch(q.uid, patch);
        broadcast('item_update', { uid: q.uid, ...patch });
        resetResults.push({ uid: q.uid, ok: true, deletedCampId: campId });
      }
      const nextSt = loadStore();
      return sendJson(res, 200, { ok: resetResults.every(r => r.ok), results: resetResults, items: nextSt.stagedQueue });
    }

    if (req.method === 'GET' && pathname === '/api/launch/logs') {
      return sendJson(res, 200, { ok: true, logs: loadLaunchLogs() });
    }

    if (req.method === 'DELETE' && pathname === '/api/launch/logs') {
      if (!requireAdmin()) return;
      clearLaunchLogs();
      appendTeamActivity({ user: session.displayName, module: 'Launch', account: 'ALL', summary: 'Cleared Launch Checkpoint Logs' });
      return sendJson(res, 200, { ok: true, logs: [] });
    }

    if (req.method === 'POST' && pathname === '/api/stop') {
      const body = await readJsonBody(req);
      if (body.all && session.adminUnlocked) {
        const cnt = cancelJobsForOwner(null);
        broadcast('log', { owner: session.username, type: 'error', msg: `🛑 Admin ${session.displayName} stopped ${cnt} active job(s).` });
        return sendJson(res, 200, { ok: true, stoppedCount: cnt });
      }
      if (body.jobId) {
        const ok = cancelJob(body.jobId);
        broadcast('log', { owner: session.username, type: 'error', msg: `🛑 ${session.displayName} stopped job ${body.jobId}.` });
        return sendJson(res, 200, { ok: ok, stopped: true });
      }
      const cnt = cancelJobsForOwner(session.username);
      broadcast('log', { owner: session.username, type: 'error', msg: `🛑 ${session.displayName} stopped their active job(s).` });
      return sendJson(res, 200, { ok: true, stoppedCount: cnt });
    }

    // ── PANEL CONTROL ROUTES (from paneleditor) ──
    if (req.method === 'GET' && pathname === '/api/panel/views') {
      return sendJson(res, 200, { ok: true, ...getUserPanelViews(session.username) });
    }

    if ((req.method === 'PUT' || req.method === 'POST') && pathname === '/api/panel/views') {
      const body = await readJsonBody(req);
      const saved = saveUserPanelViews(session.username, body || {});
      return sendJson(res, 200, { ok: true, ...saved });
    }

    if (req.method === 'GET' && pathname === '/api/shopify/config') {
      return sendJson(res, 200, { ok: true, shopify: getPublicShopifyConfig() });
    }

    if (req.method === 'POST' && pathname === '/api/shopify/config') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      saveShopifyConfig(body || {});
      let test = null;
      let testError = '';
      if ((body && body.enabled !== false) && getPublicShopifyConfig().configured) {
        try { test = await testShopifyConnection(); } catch (e) { testError = e.message || String(e); }
      }
      return sendJson(res, 200, { ok: true, shopify: getPublicShopifyConfig(), test, testError });
    }

    if (req.method === 'POST' && pathname === '/api/shopify/test') {
      if (!requireAdmin()) return;
      const test = await testShopifyConnection();
      return sendJson(res, 200, { ok: true, ...test, shopify: getPublicShopifyConfig() });
    }

    if (req.method === 'POST' && pathname === '/api/panel/fetch') {
      const body = await readJsonBody(req);
      const view = body.view === 'campaigns'
        ? 'campaigns'
        : (body.view === 'ads' ? 'ads' : (body.view === 'accounts' ? 'accounts' : 'adsets'));
      const dateOpts = {
        datePreset: body.datePreset || 'today',
        since: body.since || '',
        until: body.until || ''
      };
      const data = view === 'campaigns'
        ? await fetchPanelCampaigns({ accounts: body.accounts || ['ALL'], includePaused: !!body.includePaused, ...dateOpts })
        : (view === 'accounts'
          ? await fetchPanelAccountDetails({ accounts: body.accounts || ['ALL'], ...dateOpts })
          : (view === 'ads'
            ? await fetchPanelAds({
                accounts: body.accounts || ['ALL'],
                includePaused: !!body.includePaused,
                campaignScope: Array.isArray(body.campaignScope) ? body.campaignScope : [],
                adsetScope: Array.isArray(body.adsetScope) ? body.adsetScope : [],
                ...dateOpts
              })
            : await fetchPanelAdSets({
                accounts: body.accounts || ['ALL'],
                includePaused: !!body.includePaused,
                scopeItems: Array.isArray(body.scopeItems) ? body.scopeItems : [],
                ...dateOpts
              })));
      return sendJson(res, 200, data);
    }

    if (req.method === 'POST' && pathname === '/api/panel/lookup') {
      const body = await readJsonBody(req);
      const view = body.view === 'campaigns' ? 'campaigns' : (body.view === 'ads' ? 'ads' : 'adsets');
      const data = await lookupPanelById({
        query: body.query || '',
        view,
        accounts: body.accounts || ['ALL'],
        datePreset: body.datePreset || 'today',
        since: body.since || '',
        until: body.until || ''
      });
      return sendJson(res, 200, data);
    }

    // ── CENTRAL ACTIVITY LOGS (per category, downloadable) ──
    // Drive origin index (which Drive creative is AT / MT, root, language)
    if (req.method === 'GET' && pathname === '/api/drive-index/status') {
      return sendJson(res, 200, { ok: true, ...require('./lib/drive_index').driveIndexStatus() });
    }
    if (req.method === 'POST' && pathname === '/api/drive-index/rebuild') {
      const di = require('./lib/drive_index');
      di.rebuildDriveIndex().catch(() => {});
      return sendJson(res, 200, { ok: true, started: true, ...di.driveIndexStatus() });
    }

    // Permanent CSV: every log entry ever written (never trimmed or cleared), one file per month
    if (req.method === 'GET' && pathname === '/api/activity-logs/permanent') {
      const month = /^\d{4}-\d{2}$/.test(reqUrl.searchParams.get('month') || '') ? reqUrl.searchParams.get('month') : 'all';
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="meta-studio-permanent-logs-${month}.csv"`,
        'Cache-Control': 'no-store'
      });
      return res.end(readPermanentCsv(month));
    }

    if (req.method === 'GET' && pathname === '/api/activity-logs/summary') {
      // Where logs live: a Railway Volume / STUDIO_DATA_DIR survives deploys; the container disk does not
      const onRailway = !!(process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PROJECT_ID || process.env.RAILWAY_SERVICE_ID);
      return sendJson(res, 200, { ok: true, categories: getActivitySummary(), storage: { persistent: USING_EXTERNAL_VOLUME, onRailway }, permanentCsv: listPermanentCsv() });
    }

    if (req.method === 'GET' && (pathname === '/api/activity-logs' || pathname === '/api/activity-logs/export')) {
      const q = reqUrl.searchParams;
      const isExport = pathname.endsWith('/export');
      const filters = {
        cat: q.get('cat') || 'launch',
        account: q.get('account') || '',
        status: q.get('status') || '',
        q: q.get('q') || '',
        since: q.get('since') || '',
        until: q.get('until') || '',
        dryRun: q.get('dryRun') || '',
        kind: q.get('kind') || '',
        limit: isExport ? 1e9 : (q.get('limit') || 500),
        offset: q.get('offset') || 0
      };
      const out = queryActivity(filters);
      if (isExport) {
        const fmt = q.get('format') === 'xls' ? 'xls' : 'csv';
        const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
        const fname = `meta-studio-logs-${String(filters.cat).replace(/[^a-z_]/gi, '')}-${day}.${fmt}`;
        const body = fmt === 'xls' ? activityToExcelXml(out.items, filters.cat) : activityToCsv(out.items);
        res.writeHead(200, {
          'Content-Type': fmt === 'xls' ? 'application/vnd.ms-excel; charset=utf-8' : 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${fname}"`,
          'Cache-Control': 'no-store'
        });
        return res.end(body);
      }
      return sendJson(res, 200, { ok: true, categories: ACTIVITY_CATEGORIES, ...out });
    }

    if (req.method === 'DELETE' && pathname === '/api/activity-logs') {
      if (!requireAdmin()) return;
      const cat = reqUrl.searchParams.get('cat') || 'all';
      clearActivity(cat);
      appendTeamActivity({ user: session.displayName, module: 'Activity Logs', account: 'ALL', summary: `Cleared ${cat} log(s)` });
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'GET' && pathname === '/api/panel/logs') {
      return sendJson(res, 200, { ok: true, logs: loadPanelEditLogs() });
    }

    if (req.method === 'DELETE' && pathname === '/api/panel/logs') {
      if (!requireAdmin()) return;
      clearPanelEditLogs();
      appendTeamActivity({ user: session.displayName, module: 'Panel Control', account: 'ALL', summary: 'Cleared Panel Edit Logs' });
      return sendJson(res, 200, { ok: true, logs: [] });
    }

    if (req.method === 'POST' && pathname === '/api/panel/push') {
      const body = await readJsonBody(req);
      const items = Array.isArray(body.items) ? body.items : [];
      if (!items.length) return sendJson(res, 400, { ok: false, error: 'No items selected to push.' });
      const accts = Array.from(new Set(items.map(i => i.account)));
      const preflight = preFlightCheckAccounts(accts, items.length, { allowBusyQueue: true });
      if (!preflight.ok) {
        return sendJson(res, 409, { ok: false, error: preflight.blocked.join(' | '), preflight });
      }
      const mode = body.mode === 'campaigns' ? 'campaigns' : (body.mode === 'ads' ? 'ads' : 'adsets');
      const job = registerJob({ owner: session.username, task: 'Panel Push', accounts: accts });
      try {
        const data = await pushPanelUpdates({
          mode,
          items,
          userName: session.displayName,
          jobId: job.jobId
        });
        return sendJson(res, 200, data);
      } finally {
        finishJob(job.jobId);
      }
    }

    if (req.method === 'POST' && pathname === '/api/panel/sheet-preview') {
      const body = await readJsonBody(req);
      const data = await previewSheetActions({
        sheetUrl: body.sheetUrl || '',
        pastedText: body.pastedText || '',
        sheets: Array.isArray(body.sheets) ? body.sheets : null,
        xlsxBase64: body.xlsxBase64 || '',
        selectedTab: body.selectedTab || 'ALL',
        runGsheetsCli
      });
      return sendJson(res, 200, data);
    }

    if (req.method === 'POST' && pathname === '/api/panel/sheet-apply') {
      const body = await readJsonBody(req);
      const rows = Array.isArray(body.rows) ? body.rows : [];
      if (!rows.length) return sendJson(res, 400, { ok: false, error: 'Run Preview first and keep at least one valid row.' });
      const accts = Array.from(new Set(rows.map(r => String(r.account || '').toUpperCase()).filter(Boolean)));
      const preflight = preFlightCheckAccounts(accts, rows.length * 4, { allowBusyQueue: true });
      if (!preflight.ok) return sendJson(res, 409, { ok: false, error: preflight.blocked.join(' | '), preflight });
      const job = registerJob({ owner: session.username, task: 'Panel Sheet Bulk Apply', accounts: accts });
      try {
        const data = await executeSheetActions({
          rows,
          userName: session.displayName,
          jobId: job.jobId
        });
        return sendJson(res, 200, data);
      } finally {
        finishJob(job.jobId);
      }
    }

    if (req.method === 'POST' && pathname === '/api/panel/targeting/get') {
      const body = await readJsonBody(req);
      const data = await fetchEntityTargeting({
        account: body.account,
        level: body.level || 'adsets',
        id: body.id,
        adsetId: body.adsetId || ''
      });
      return sendJson(res, 200, data);
    }

    if (req.method === 'POST' && pathname === '/api/panel/targeting/update') {
      const body = await readJsonBody(req);
      const items = Array.isArray(body.items) ? body.items : [];
      if (!items.length) return sendJson(res, 400, { ok: false, error: 'Select at least one row to update targeting.' });
      const accts = Array.from(new Set(items.map(i => String(i.account || '').toUpperCase()).filter(Boolean)));
      const preflight = preFlightCheckAccounts(accts, items.length * 4, { allowBusyQueue: true });
      if (!preflight.ok) return sendJson(res, 409, { ok: false, error: preflight.blocked.join(' | '), preflight });
      const job = registerJob({ owner: session.username, task: 'Panel Targeting Edit', accounts: accts });
      try {
        const data = await updatePanelTargeting({
          items,
          patch: body.patch || {},
          userName: session.displayName,
          jobId: job.jobId
        });
        return sendJson(res, 200, data);
      } finally {
        finishJob(job.jobId);
      }
    }

    if (req.method === 'POST' && pathname === '/api/panel/duplicate') {
      const body = await readJsonBody(req);
      const dupType = body.type === 'campaign' ? 'campaign' : (body.type === 'ad' ? 'ad' : 'adset');
      const tgtAcct = String(body.targetAccount || body.account || '').toUpperCase();
      const hasDupOverrides = !!(
        String(body.igOverride || '').trim() ||
        String(body.locationOverride || '').trim() ||
        (body.bidOverrideRs && Number(body.bidOverrideRs) > 0) ||
        (body.roasOverride && Number(body.roasOverride) > 0) ||
        (body.budgetOverrideRs && Number(body.budgetOverrideRs) > 0)
      );
      const preflight = preFlightCheckAccounts([tgtAcct], dupType === 'campaign' && (tgtAcct !== String(body.account || '').toUpperCase() || hasDupOverrides) ? 12 : 4);
      if (!preflight.ok) return sendJson(res, 409, { ok: false, error: preflight.blocked.join(' | '), preflight });
      const job = registerJob({ owner: session.username, task: 'Panel Duplicate', accounts: [tgtAcct] });
      try {
        const data = await duplicatePanelEntity({
          type: dupType,
          account: body.account,
          targetAccount: tgtAcct,
          id: body.id,
          name: body.name || '',
          customName: body.customName || '',
          budgetOverrideRs: body.budgetOverrideRs || null,
          bidOverrideRs: body.bidOverrideRs || null,
          roasOverride: body.roasOverride || null,
          igOverride: body.igOverride || '',
          locationOverride: body.locationOverride || '',
          statusOption: body.statusOption || 'PAUSED',
          userName: session.displayName,
          jobId: job.jobId
        });
        return sendJson(res, 200, data);
      } finally {
        finishJob(job.jobId);
      }
    }

    if (req.method === 'POST' && pathname === '/api/panel/duplicate-batch') {
      const body = await readJsonBody(req);
      const campaigns = Array.isArray(body.campaigns) ? body.campaigns : [];
      const targetAccounts = Array.from(new Set((Array.isArray(body.targetAccounts) ? body.targetAccounts : []).map(a => String(a || '').trim().toUpperCase()).filter(Boolean)));
      if (!campaigns.length) return sendJson(res, 400, { ok: false, error: 'Select at least one campaign.' });
      if (!targetAccounts.length) return sendJson(res, 400, { ok: false, error: 'Select at least one target account.' });

      const preflight = preFlightCheckAccounts(targetAccounts, campaigns.length * 8, { allowBusyQueue: true });
      if (!preflight.ok) return sendJson(res, 409, { ok: false, error: preflight.blocked.join(' | '), preflight });

      const job = registerJob({ owner: session.username, task: 'Panel Duplicate Batch', accounts: targetAccounts });
      sendJson(res, 202, { ok: true, started: true, jobId: job.jobId, total: campaigns.length * targetAccounts.length });
      duplicateCampaignsBatch({
        campaigns,
        targetAccounts,
        customName: body.customName || '',
        nameSuffix: body.nameSuffix || '',
        budgetOverrideRs: body.budgetOverrideRs || null,
        bidOverrideRs: body.bidOverrideRs || null,
        roasOverride: body.roasOverride || null,
        igOverride: body.igOverride || '',
        locationOverride: body.locationOverride || '',
        statusOption: body.statusOption === 'ACTIVE' ? 'ACTIVE' : 'PAUSED',
        userName: session.displayName,
        jobId: job.jobId,
        onProgress: msg => {
          broadcast('log', { jobId: job.jobId, owner: session.username, type: 'info', msg });
          broadcast('panel_dup_progress', { jobId: job.jobId, owner: session.username, msg });
        }
      })
        .then(resData => broadcast('panel_dup_done', { ...resData, jobId: job.jobId, owner: session.username }))
        .catch(err => broadcast('panel_dup_done', { ok: false, jobId: job.jobId, owner: session.username, error: err.message }))
        .finally(() => finishJob(job.jobId));
      return;
    }

    // ── ADSET ANALYZER & AD PUSHER ROUTES ──
    if (req.method === 'POST' && pathname === '/api/analyzer/scan') {
      const body = await readJsonBody(req);
      const data = await analyzeAdSets({
        accounts: body.accounts || ['ALL'],
        nDays: body.nDays,
        targetCpt: body.targetCpt,
        noSaleSpendLimit: body.noSaleSpendLimit,
        stallDays: body.stallDays
      });
      return sendJson(res, 200, data);
    }

    // ── EXISTING CAMPAIGNS & AD SET LAUNCH ROUTES ──
    if (req.method === 'POST' && pathname === '/api/campaigns/existing') {
      const body = await readJsonBody(req);
      const data = await fetchExistingCampaigns({
        accounts: body.accounts || ['ALL'],
        includePaused: !!body.includePaused,
        includeTargeting: body.includeTargeting !== false
      });
      return sendJson(res, 200, data);
    }

    if (req.method === 'POST' && pathname === '/api/adsets/launch') {
      const body = await readJsonBody(req);
      const targets = Array.isArray(body.targets) ? body.targets : [];
      const adsets = Array.isArray(body.adsets) ? body.adsets : [];
      const template = body.template || {};
      if (!targets.length) return sendJson(res, 400, { ok: false, error: 'Select at least one target campaign.' });
      if (!adsets.length) return sendJson(res, 400, { ok: false, error: 'Configure at least one Ad Set row.' });

      const accts = Array.from(new Set(targets.map(t => String(t.account || t.accountName || '').toUpperCase()).filter(Boolean)));
      const preflight = preFlightCheckAccounts(accts, targets.length * adsets.length * 6, { allowBusyQueue: true });
      if (!preflight.ok) return sendJson(res, 409, { ok: false, error: preflight.blocked.join(' | '), preflight });

      const job = registerJob({ owner: session.username, task: 'Ad Set Launch', accounts: accts });
      sendJson(res, 202, { ok: true, started: true, jobId: job.jobId });
      launchAdSetsIntoCampaigns({
        targets,
        adsets,
        template,
        userName: session.displayName,
        jobId: job.jobId,
        onProgress: msg => {
          broadcast('log', { jobId: job.jobId, owner: session.username, type: 'info', msg });
          broadcast('adset_launch_progress', { jobId: job.jobId, owner: session.username, msg });
        }
      })
        .then(resData => broadcast('adset_launch_done', { ...resData, jobId: job.jobId, owner: session.username }))
        .catch(err => broadcast('adset_launch_done', { ok: false, jobId: job.jobId, owner: session.username, error: err.message }))
        .finally(() => finishJob(job.jobId));
      return;
    }

    // ── TOP ADS ROUTES ──
    if (req.method === 'GET' && pathname === '/api/top-ads/cache') {
      const last = getLastTopAdsScan(session.username);
      return sendJson(res, 200, { ...last, autoScanConfig: getTopAdsAutoScanConfig(), ok: true });
    }

    if (req.method === 'GET' && pathname === '/api/top-ads/auto-scan') {
      return sendJson(res, 200, { ok: true, autoScanConfig: getTopAdsAutoScanConfig() });
    }

    if (req.method === 'PUT' && pathname === '/api/top-ads/auto-scan') {
      const body = await readJsonBody(req);
      const cfg = updateTopAdsAutoScanConfig(body || {});
      return sendJson(res, 200, { ok: true, autoScanConfig: cfg });
    }

    if (req.method === 'GET' && pathname === '/api/top-ads/list') {
      const prod = reqUrl.searchParams.get('product') || 'ALL';
      const offer = reqUrl.searchParams.get('offer') || 'ALL';
      const lang = reqUrl.searchParams.get('lang') || 'ALL';
      const maxCpt = parseFloat(reqUrl.searchParams.get('maxCpt') || '250') || 250;
      const force = reqUrl.searchParams.get('refresh') === '1';
      let last = getLastTopAdsScan(session.username);
      if (force) {
        await scanTopAds({ accounts: ['ALL'], maxCpt, userKey: session.username }).catch(() => {});
        last = getLastTopAdsScan(session.username);
      }
      const ads = queryCachedTopAds({ product: prod, offer, lang, maxCpt, userKey: session.username });
      return sendJson(res, 200, { ok: true, scannedAt: last.scannedAt, window: last.window, ads });
    }

    if (req.method === 'POST' && pathname === '/api/top-ads/scan') {
      const body = await readJsonBody(req);
      const data = await scanTopAds({
        accounts: body.accounts || ['ALL'],
        dateFrom: body.dateFrom || '',
        dateTo: body.dateTo || '',
        maxCpt: body.maxCpt || 250,
        productFilter: body.product || 'ALL',
        offerFilter: body.offer || 'ALL',
        langFilter: body.lang || 'ALL',
        userKey: session.username
      });
      return sendJson(res, 200, data);
    }

    if (req.method === 'POST' && pathname === '/api/top-ads/lookup-adsets') {
      const body = await readJsonBody(req);
      const ids = Array.isArray(body.ids) ? body.ids : String(body.ids || '').split(/[\s,;|\n]+/);
      const adsets = await lookupAdSetsByIds(ids);
      return sendJson(res, 200, { ok: true, adsets });
    }

    if (req.method === 'POST' && pathname === '/api/top-ads/launch') {
      const body = await readJsonBody(req);
      const sourceAds = Array.isArray(body.sourceAds) ? body.sourceAds : [];
      const rawTargets = Array.isArray(body.targets) ? body.targets : [];
      const allowedAccounts = Array.isArray(body.allowedAccounts) ? body.allowedAccounts.map(a => String(a || '').trim().toUpperCase()).filter(Boolean) : ['ALL'];
      const allowAll = !allowedAccounts.length || allowedAccounts.includes('ALL');
      const allowSet = new Set(allowedAccounts);
      const targets = allowAll ? rawTargets : rawTargets.filter(t => allowSet.has(String(t.account || '').trim().toUpperCase()));
      if (!sourceAds.length) return sendJson(res, 400, { ok: false, error: 'Select at least one Top Ad.' });
      if (!targets.length) return sendJson(res, 400, { ok: false, error: allowAll ? 'Select at least one target ad set or campaign.' : `No selected targets belong to account(s): ${allowedAccounts.join(', ')}.` });

      const accts = Array.from(new Set(targets.map(t => String(t.account || '').toUpperCase()).filter(Boolean)));
      const preflight = preFlightCheckAccounts(accts, targets.length * sourceAds.length * 2, { allowBusyQueue: true });
      if (!preflight.ok) return sendJson(res, 409, { ok: false, error: preflight.blocked.join(' | '), preflight });

      const job = registerJob({ owner: session.username, task: 'Top Ads Launch', accounts: accts });
      sendJson(res, 202, { ok: true, started: true, jobId: job.jobId });
      const validModes = ['existing_adset', 'new_adset', 'relaunch_in_same_adset'];
      launchTopAdsIntoTargets({
        sourceAds,
        targetMode: validModes.includes(body.targetMode) ? body.targetMode : 'existing_adset',
        relaunchStyle: body.relaunchStyle === 'fresh_copy' ? 'fresh_copy' : 'unpause',
        targets,
        allowedAccounts,
        maxAds: body.maxAds || 6,
        maxAdsetsPerCamp: body.maxAdsetsPerCamp ? parseInt(body.maxAdsetsPerCamp, 10) : null,
        targetTotalMode: body.targetTotalMode !== false,
        trimToCap: !!body.trimToCap,
        matchSameRootLang: body.matchSameRootLang !== false,
        launchStatus: body.launchStatus === 'PAUSED' ? 'PAUSED' : 'ACTIVE',
        partnershipMode: body.partnershipMode || 'Auto',
        userName: session.displayName,
        jobId: job.jobId,
        onProgress: msg => {
          broadcast('log', { jobId: job.jobId, owner: session.username, type: 'info', msg });
          broadcast('top_ads_progress', { jobId: job.jobId, owner: session.username, msg });
        }
      })
        .then(resData => broadcast('top_ads_done', { ...resData, jobId: job.jobId, owner: session.username }))
        .catch(err => broadcast('top_ads_done', { ok: false, jobId: job.jobId, owner: session.username, error: err.message }))
        .finally(() => finishJob(job.jobId));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/top-ads/launch-adsets') {
      const body = await readJsonBody(req);
      const sourceAdSets = Array.isArray(body.sourceAdSets) ? body.sourceAdSets : [];
      const rawCampaigns = Array.isArray(body.targetCampaigns) ? body.targetCampaigns : [];
      const allowedAccounts = Array.isArray(body.allowedAccounts) ? body.allowedAccounts.map(a => String(a || '').trim().toUpperCase()).filter(Boolean) : ['ALL'];
      const allowAll = !allowedAccounts.length || allowedAccounts.includes('ALL');
      const allowSet = new Set(allowedAccounts);
      const targetCampaigns = allowAll ? rawCampaigns : rawCampaigns.filter(c => allowSet.has(String(c.account || '').trim().toUpperCase()));
      if (!sourceAdSets.length) return sendJson(res, 400, { ok: false, error: 'Select at least one Top Ad Set.' });
      if (!targetCampaigns.length) return sendJson(res, 400, { ok: false, error: allowAll ? 'Select at least one Target Campaign.' : `No selected campaigns belong to account(s): ${allowedAccounts.join(', ')}.` });

      const accts = Array.from(new Set(targetCampaigns.map(c => String(c.account || '').toUpperCase()).filter(Boolean)));
      const preflight = preFlightCheckAccounts(accts, targetCampaigns.length * sourceAdSets.length * 4, { allowBusyQueue: true });
      if (!preflight.ok) return sendJson(res, 409, { ok: false, error: preflight.blocked.join(' | '), preflight });

      const job = registerJob({ owner: session.username, task: 'Top Ad Sets Push', accounts: accts });
      sendJson(res, 202, { ok: true, started: true, jobId: job.jobId });
      launchTopAdSetsIntoCampaigns({
        sourceAdSets,
        targetCampaigns,
        allowedAccounts,
        maxAdsetsPerCamp: parseInt(body.maxAdsetsPerCamp, 10) || 10,
        budgetRs: body.budgetRs ? parseFloat(body.budgetRs) : null,
        bidRs: body.bidRs ? parseFloat(body.bidRs) : null,
        roas: body.roas ? parseFloat(body.roas) : null,
        launchStatus: body.launchStatus === 'PAUSED' ? 'PAUSED' : 'ACTIVE',
        ignoreLangLock: !!body.ignoreLangLock,
        userName: session.displayName,
        jobId: job.jobId,
        onProgress: msg => {
          broadcast('log', { jobId: job.jobId, owner: session.username, type: 'info', msg });
          broadcast('top_ads_progress', { jobId: job.jobId, owner: session.username, msg });
        }
      })
        .then(resData => broadcast('top_ads_done', { ...resData, jobId: job.jobId, owner: session.username }))
        .catch(err => broadcast('top_ads_done', { ok: false, jobId: job.jobId, owner: session.username, error: err.message }))
        .finally(() => finishJob(job.jobId));
      return;
    }

    // ── Push results: spend / real sales / CPT of ad sets made by Relaunch, New Root, Top Ads, Top Ad Sets ──
    if (req.method === 'GET' && pathname === '/api/push-results') {
      const days = parseInt(reqUrl.searchParams.get('days') || '7', 10) || 7;
      return sendJson(res, 200, { ok: true, ...(await getPushResults({ days })) });
    }

    // ── Unfinished Top Ads / Top Ad Sets pushes (after a restart or stop): list, continue, dismiss ──
    if (req.method === 'GET' && pathname === '/api/top-ads/checkpoints') {
      return sendJson(res, 200, { ok: true, checkpoints: listTopAdsCheckpoints() });
    }

    if (req.method === 'POST' && pathname === '/api/top-ads/checkpoints/clear') {
      const body = await readJsonBody(req);
      if (body.id) clearTopAdsCheckpoint(String(body.id));
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && pathname === '/api/top-ads/resume') {
      const body = await readJsonBody(req);
      const cp = getTopAdsCheckpoint(String(body.id || ''));
      if (!cp) return sendJson(res, 404, { ok: false, error: 'This unfinished push was not found (already finished or dismissed).' });
      if (cp.running) return sendJson(res, 409, { ok: false, error: 'This push is already running.' });
      const p = cp.params || {};
      const isSets = cp.kind === 'top_adsets';
      const list = isSets ? (p.targetCampaigns || []) : (p.targets || []);
      const accts = Array.from(new Set(list.map(t => String(t.account || '').toUpperCase()).filter(Boolean)));
      const job = registerJob({ owner: session.username, task: isSets ? 'Resume Top Ad Sets Push' : 'Resume Top Ads Launch', accounts: accts });
      const left = cp.total - (cp.doneKeys || []).length;
      sendJson(res, 202, { ok: true, started: true, resumed: true, jobId: job.jobId, remaining: left });
      const common = {
        userName: session.displayName,
        jobId: job.jobId,
        resumeId: cp.id,
        onProgress: msg => {
          broadcast('log', { jobId: job.jobId, owner: session.username, type: 'info', msg });
          broadcast('top_ads_progress', { jobId: job.jobId, owner: session.username, msg });
        }
      };
      (isSets ? launchTopAdSetsIntoCampaigns({ ...p, ...common }) : launchTopAdsIntoTargets({ ...p, ...common }))
        .then(resData => broadcast('top_ads_done', { ...resData, jobId: job.jobId, owner: session.username }))
        .catch(err => broadcast('top_ads_done', { ok: false, jobId: job.jobId, owner: session.username, error: err.message }))
        .finally(() => finishJob(job.jobId));
      return;
    }

    if (req.method === 'GET' && pathname === '/api/analyzer/checkpoint') {
      return sendJson(res, 200, { ok: true, checkpoint: loadRelaunchCheckpoint() });
    }

    if (req.method === 'POST' && pathname === '/api/analyzer/checkpoint/clear') {
      clearRelaunchCheckpoint();
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && pathname === '/api/analyzer/resume') {
      const cp = loadRelaunchCheckpoint();
      if (!cp || cp.completed || !Array.isArray(cp.items) || !cp.items.length) {
        return sendJson(res, 400, { ok: false, error: 'No pending Analyzer Relaunch checkpoint found.' });
      }
      const doneSet = new Set(Array.isArray(cp.completedUids) ? cp.completedUids.map(String) : []);
      const remaining = cp.items.filter(i => !doneSet.has(String(i.uid)));
      if (!remaining.length) {
        clearRelaunchCheckpoint();
        return sendJson(res, 400, { ok: false, error: 'All Analyzer Relaunch items are already complete.' });
      }
      const accts = Array.from(new Set(remaining.map(i => i.account).filter(Boolean)));
      const preflight = preFlightCheckAccounts(accts, remaining.length * 6, { allowBusyQueue: true });
      if (!preflight.ok) return sendJson(res, 409, { ok: false, error: preflight.blocked.join(' | '), preflight });

      const job = registerJob({ owner: session.username, task: 'Resume Analyzer Relaunch', accounts: accts });
      sendJson(res, 202, { ok: true, started: true, resumed: true, jobId: job.jobId, remaining: remaining.length });
      applyAnalyzerActions({
        resume: true,
        userName: session.displayName,
        jobId: job.jobId,
        onProgress: (msg, meta) => {
          broadcast('log', { jobId: job.jobId, owner: session.username, type: 'info', msg });
          broadcast('analyzer_progress', { jobId: job.jobId, owner: session.username, msg, ...(meta || {}) });
        }
      })
        .then(resData => broadcast('analyzer_done', { ...resData, jobId: job.jobId, owner: session.username }))
        .catch(err => broadcast('analyzer_done', { ok: false, jobId: job.jobId, owner: session.username, error: err.message }))
        .finally(() => finishJob(job.jobId));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/analyzer/zero-spend-ads') {
      const body = await readJsonBody(req);
      const data = await scanZeroSpendAds({
        accounts: body.accounts || ['ALL'],
        days: body.days || 2,
        maxSpend: body.maxSpend !== undefined ? body.maxSpend : 5,
        maxCpt: body.maxCpt || 250,
        userKey: session.username
      });
      return sendJson(res, 200, data);
    }

    if (req.method === 'POST' && pathname === '/api/analyzer/zero-spend-ads/apply') {
      const body = await readJsonBody(req);
      const items = Array.isArray(body.items) ? body.items : [];
      if (!items.length) return sendJson(res, 400, { ok: false, error: 'Select at least one non-spending ad first.' });
      const accts = Array.from(new Set(items.map(i => String(i.account || '').toUpperCase()).filter(Boolean)));
      const preflight = preFlightCheckAccounts(accts, items.length * 4, { allowBusyQueue: true });
      if (!preflight.ok) return sendJson(res, 409, { ok: false, error: preflight.blocked.join(' | '), preflight });

      const mode = body.mode === 'pause_only' ? 'pause_only' : 'pause_and_replace';
      const job = registerJob({ owner: session.username, task: mode === 'pause_and_replace' ? 'Non-Spend Pause & Replace' : 'Non-Spend Pause', accounts: accts });
      sendJson(res, 202, { ok: true, started: true, jobId: job.jobId });
      applyZeroSpendAds({
        items,
        mode,
        maxCpt: body.maxCpt || 250,
        backupMaxCpt: body.backupMaxCpt || 350,
        partnershipMode: body.partnershipMode || 'config',
        userName: session.displayName,
        userKey: session.username,
        jobId: job.jobId,
        onProgress: msg => {
          broadcast('log', { jobId: job.jobId, owner: session.username, type: 'info', msg });
          broadcast('zero_spend_progress', { jobId: job.jobId, owner: session.username, msg });
        }
      })
        .then(resData => broadcast('zero_spend_done', { ...resData, jobId: job.jobId, owner: session.username }))
        .catch(err => broadcast('zero_spend_done', { ok: false, jobId: job.jobId, owner: session.username, error: err.message }))
        .finally(() => finishJob(job.jobId));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/analyzer/apply') {
      const body = await readJsonBody(req);
      const items = (Array.isArray(body.items) ? body.items : []).filter(i => i.action && i.action !== 'Keep');
      if (!items.length) return sendJson(res, 400, { ok: false, error: 'No Relaunch / New Root / Stop actions selected.' });
      const accts = Array.from(new Set(items.map(i => i.account)));
      const preflight = preFlightCheckAccounts(accts, items.length * 6, { allowBusyQueue: true });
      if (!preflight.ok) return sendJson(res, 409, { ok: false, error: preflight.blocked.join(' | '), preflight });

      const job = registerJob({ owner: session.username, task: 'Analyzer Apply', accounts: accts });
      sendJson(res, 202, { ok: true, started: true, jobId: job.jobId });
      applyAnalyzerActions({
        items,
        userName: session.displayName,
        jobId: job.jobId,
        onProgress: (msg, meta) => {
          broadcast('log', { jobId: job.jobId, owner: session.username, type: 'info', msg });
          broadcast('analyzer_progress', { jobId: job.jobId, owner: session.username, msg, ...(meta || {}) });
        }
      })
        .then(resData => broadcast('analyzer_done', { ...resData, jobId: job.jobId, owner: session.username }))
        .catch(err => broadcast('analyzer_done', { ok: false, jobId: job.jobId, owner: session.username, error: err.message }))
        .finally(() => finishJob(job.jobId));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/analyzer/zero-spend-ads') {
      const body = await readJsonBody(req);
      const data = await scanZeroSpendAds({
        accounts: body.accounts || ['ALL'],
        days: body.days || 2,
        maxSpend: body.maxSpend !== undefined ? body.maxSpend : 5,
        maxCpt: body.maxCpt || 250,
        userKey: session.username
      });
      return sendJson(res, 200, data);
    }

    if (req.method === 'POST' && pathname === '/api/analyzer/zero-spend-ads/apply') {
      const body = await readJsonBody(req);
      const items = Array.isArray(body.items) ? body.items : [];
      if (!items.length) return sendJson(res, 400, { ok: false, error: 'Select at least one non-spending ad first.' });
      const accts = Array.from(new Set(items.map(i => String(i.account || '').toUpperCase()).filter(Boolean)));
      const preflight = preFlightCheckAccounts(accts, items.length * 4, { allowBusyQueue: true });
      if (!preflight.ok) return sendJson(res, 409, { ok: false, error: preflight.blocked.join(' | '), preflight });

      const mode = body.mode === 'pause_only' ? 'pause_only' : 'pause_and_replace';
      const job = registerJob({ owner: session.username, task: mode === 'pause_and_replace' ? 'Non-Spend Pause & Replace' : 'Non-Spend Pause', accounts: accts });
      sendJson(res, 202, { ok: true, started: true, jobId: job.jobId });
      applyZeroSpendAds({
        items,
        mode,
        maxCpt: body.maxCpt || 250,
        backupMaxCpt: body.backupMaxCpt || 350,
        partnershipMode: body.partnershipMode || 'config',
        userName: session.displayName,
        userKey: session.username,
        jobId: job.jobId,
        onProgress: msg => {
          broadcast('log', { jobId: job.jobId, owner: session.username, type: 'info', msg });
          broadcast('zero_spend_progress', { jobId: job.jobId, owner: session.username, msg });
        }
      })
        .then(resData => broadcast('zero_spend_done', { ...resData, jobId: job.jobId, owner: session.username }))
        .catch(err => broadcast('zero_spend_done', { ok: false, jobId: job.jobId, owner: session.username, error: err.message }))
        .finally(() => finishJob(job.jobId));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/pusher/scan') {
      const body = await readJsonBody(req);
      const data = await scanAdPusher({
        accounts: body.accounts || ['ALL'],
        targetLiveAds: body.targetLiveAds || 6
      });
      return sendJson(res, 200, data);
    }

    if (req.method === 'POST' && pathname === '/api/pusher/apply') {
      const body = await readJsonBody(req);
      const items = Array.isArray(body.items) ? body.items : [];
      if (!items.length) return sendJson(res, 400, { ok: false, error: 'No ad sets selected to push creatives.' });
      const accts = Array.from(new Set(items.map(i => i.account)));
      const preflight = preFlightCheckAccounts(accts, items.length * 8, { allowBusyQueue: true });
      if (!preflight.ok) return sendJson(res, 409, { ok: false, error: preflight.blocked.join(' | '), preflight });

      const job = registerJob({ owner: session.username, task: 'Ad Pusher', accounts: accts });
      const rawPm = String(body.partnershipMode || 'config').trim().toLowerCase();
      const partnershipMode = ['template', 'block', 'config'].includes(rawPm) ? rawPm : 'config';
      sendJson(res, 202, { ok: true, started: true, jobId: job.jobId, partnershipMode });
      pushTopUpAds({
        items,
        partnershipMode,
        userName: session.displayName,
        jobId: job.jobId,
        onProgress: msg => {
          broadcast('log', { jobId: job.jobId, owner: session.username, type: 'info', msg });
          broadcast('pusher_progress', { jobId: job.jobId, owner: session.username, msg });
        }
      })
        .then(resData => broadcast('pusher_done', { ...resData, jobId: job.jobId, owner: session.username }))
        .catch(err => broadcast('pusher_done', { ok: false, jobId: job.jobId, owner: session.username, error: err.message }))
        .finally(() => finishJob(job.jobId));
      return;
    }

    // ---------- Pin Campaigns (Beta) ----------
    if (pathname.startsWith('/api/pin/')) {
      if (req.method === 'GET' && pathname === '/api/pin/state') {
        return sendJson(res, 200, pinCampaigns.getPinState());
      }
      if (req.method === 'GET' && pathname === '/api/pin/drive-languages') {
        // Languages available in Drive across the chosen routes (which routes have each one)
        const prod = (reqUrl.searchParams.get('product') || 'AT').toUpperCase() === 'MT' ? 'MT' : 'AT';
        const routes = String(reqUrl.searchParams.get('routes') || '').split('|').map(x => x.trim()).filter(Boolean);
        const byLang = new Map();
        await Promise.all(routes.map(async r => {
          const langs = await getLanguagesForOffer(prod, r).catch(() => []);
          for (const l of langs || []) {
            const k = String(l).trim().toLowerCase();
            if (!byLang.has(k)) byLang.set(k, { name: String(l).trim().replace(/\w\S*/g, w => w[0].toUpperCase() + w.slice(1).toLowerCase()), routes: [] });
            byLang.get(k).routes.push(r);
          }
        }));
        const languages = Array.from(byLang.values()).sort((a, b) => b.routes.length - a.routes.length || a.name.localeCompare(b.name));
        return sendJson(res, 200, { ok: true, product: prod, routes, languages });
      }
      if (req.method === 'GET' && pathname === '/api/pin/pairings/export') {
        const csv = pinCampaigns.exportCsv();
        res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="pin-code-sets-${new Date().toISOString().slice(0, 10)}.csv"` });
        return res.end(csv);
      }
      if (req.method === 'POST') {
        const body = await readJsonBody(req);
        if (pathname === '/api/pin/settings') return sendJson(res, 200, pinCampaigns.updateSettings(body || {}));
        if (pathname === '/api/pin/bases/save') return sendJson(res, 200, pinCampaigns.saveBase(body.base || {}));
        if (pathname === '/api/pin/bases/delete') return sendJson(res, 200, pinCampaigns.deleteBase(String(body.id || '')));
        if (pathname === '/api/pin/pairings/add') return sendJson(res, 200, pinCampaigns.addPairings({ sets: Array.isArray(body.sets) ? body.sets : [], baseId: String(body.baseId || ''), startDate: String(body.startDate || '') }));
        if (pathname === '/api/pin/pairings/update') return sendJson(res, 200, pinCampaigns.updatePairings(body.ids || [], body.patch || {}));
        if (pathname === '/api/pin/pairings/delete') return sendJson(res, 200, pinCampaigns.deletePairings(body.ids || []));
        if (pathname === '/api/pin/finder') {
          sendJson(res, 202, { ok: true, started: true });
          pinCampaigns.runFinder({ accounts: body.accounts || ['ALL'], days: body.days })
            .then(out => broadcast('pin_finder_done', out))
            .catch(err => broadcast('pin_finder_done', { ok: false, error: err.message }));
          return;
        }
        if (pathname === '/api/pin/launch') {
          const dryRun = body.dryRun !== false;
          const pairingIds = Array.isArray(body.pairingIds) ? body.pairingIds : null;
          if (dryRun) return sendJson(res, 200, await pinCampaigns.runLaunch({ dryRun: true, source: 'manual', pairingIds }));
          sendJson(res, 202, { ok: true, started: true });
          pinCampaigns.runLaunch({ dryRun: false, source: 'manual', pairingIds, session })
            .then(out => broadcast('pin_launch_done', out))
            .catch(err => broadcast('pin_launch_done', { ok: false, error: err.message }));
          return;
        }
        if (pathname === '/api/pin/rules') {
          const dryRun = body.dryRun !== false;
          if (dryRun) return sendJson(res, 200, await pinCampaigns.runDayRules({ dryRun: true, source: 'manual' }));
          sendJson(res, 202, { ok: true, started: true });
          pinCampaigns.runDayRules({ dryRun: false, source: 'manual' })
            .then(out => broadcast('pin_rules_done', out))
            .catch(err => broadcast('pin_rules_done', { ok: false, error: err.message }));
          return;
        }
      }
      return sendJson(res, 404, { ok: false, error: 'Unknown pin route' });
    }

    if (req.method === 'POST' && pathname === '/api/pusher/auto-run') {
      const body = await readJsonBody(req);
      const rs = loadRulesStore();
      const curSched = rs.schedules.pusherAuto || {};
      const accounts = body.accounts || curSched.accounts || 'ALL';
      const targetLiveAds = body.targetLiveAds || curSched.targetLiveAds || 6;
      const rawPm = String(body.partnershipMode || curSched.partnershipMode || 'config').trim().toLowerCase();
      const partnershipMode = ['template', 'block', 'config'].includes(rawPm) ? rawPm : 'config';
      const dryRun = !!body.dryRun;
      const job = registerJob({ owner: session.username, task: dryRun ? 'Auto-Push Dry Run' : 'Auto-Push Run', accounts: Array.isArray(accounts) ? accounts : [accounts] });
      sendJson(res, 202, { ok: true, started: true, jobId: job.jobId, dryRun });
      runAutoPusherCycle({
        accounts,
        targetLiveAds,
        partnershipMode,
        dryRun,
        userName: `Manual Auto-Push (${session.displayName})`,
        source: `manual:${session.displayName}`,
        jobId: job.jobId,
        onProgress: msg => {
          broadcast('log', { jobId: job.jobId, owner: session.username, type: 'info', msg });
          broadcast('pusher_progress', { jobId: job.jobId, owner: session.username, msg });
        }
      })
        .then(out => broadcast('pusher_done', { ...out, jobId: job.jobId, owner: session.username }))
        .catch(err => broadcast('pusher_done', { ok: false, jobId: job.jobId, owner: session.username, error: err.message }))
        .finally(() => finishJob(job.jobId));
      return;
    }

    // ── MAINTENANCE TOOLS ──
    if (req.method === 'POST' && pathname === '/api/tools/audit-catalog') {
      const audit = await auditCatalogAdSets();
      return sendJson(res, 200, audit);
    }

    if (req.method === 'POST' && pathname === '/api/tools/free-quota') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const kind = String(body.kind || 'ads').trim().toLowerCase();
      const st = loadStore();
      const rawAccts = Array.isArray(body.accounts) ? body.accounts : (body.account ? [body.account] : []);
      const cleanAccts = rawAccts.map(x => String(x || '').trim().toUpperCase()).filter(Boolean);
      const targetNames = (!cleanAccts.length || cleanAccts.includes('ALL'))
        ? Object.keys(st.accounts || {}).filter(k => st.accounts[k] && st.accounts[k].token && st.accounts[k].id)
        : cleanAccts;
      const validAccts = targetNames.map(n => st.accounts[n]).filter(Boolean);
      if (!validAccts.length) return sendJson(res, 404, { ok: false, error: 'No matching account(s) found.' });

      const reqCount = parseInt(body.count, 10) || (kind === 'adsets' ? 20 : 10);
      let deletedCount = 0;
      let deletedAdSets = 0;
      let deletedAds = 0;
      const perAccount = [];
      for (const acct of validAccts) {
        const name = acct.name;
        let aSets = 0;
        let aAds = 0;
        if (kind === 'adsets') {
          aSets = await freeAccountAdSetQuota(acct, reqCount);
          deletedAdSets += aSets;
          deletedCount += aSets;
          appendTeamActivity({ user: session.displayName, module: 'Quota Cleanup', account: name, summary: `Deleted ${aSets} oldest paused ad sets` });
        } else if (kind === 'both') {
          aSets = await freeAccountAdSetQuota(acct, reqCount);
          aAds = await freeAccountQuota(acct, reqCount);
          deletedAdSets += aSets;
          deletedAds += aAds;
          deletedCount += aSets + aAds;
          appendTeamActivity({ user: session.displayName, module: 'Quota Cleanup', account: name, summary: `Deleted ${aSets} oldest paused ad sets & ${aAds} oldest paused ads` });
        } else {
          aAds = await freeAccountQuota(acct, reqCount);
          deletedAds += aAds;
          deletedCount += aAds;
          appendTeamActivity({ user: session.displayName, module: 'Quota Cleanup', account: name, summary: `Deleted ${aAds} oldest paused ads` });
        }
        perAccount.push({ account: name, deletedAdSets: aSets, deletedAds: aAds, deletedCount: aSets + aAds });
      }
      return sendJson(res, 200, { ok: true, account: targetNames.join(', '), accounts: targetNames, kind, deletedCount, deletedAdSets, deletedAds, perAccount });
    }

    if (req.method === 'POST' && pathname === '/api/tools/geo-expansion/scan') {
      const body = await readJsonBody(req);
      const data = await scanAdsetsGeoExpansion({
        accounts: body.accounts || ['ALL'],
        includePaused: !!body.includePaused
      });
      return sendJson(res, 200, data);
    }

    if (req.method === 'POST' && pathname === '/api/tools/geo-expansion/disable') {
      const body = await readJsonBody(req);
      const items = Array.isArray(body.items) ? body.items : [];
      if (!items.length) return sendJson(res, 400, { ok: false, error: 'Select at least one ad set to turn OFF.' });
      const accts = Array.from(new Set(items.map(i => String(i.account || '').toUpperCase()).filter(Boolean)));
      const preflight = preFlightCheckAccounts(accts, items.length * 2, { allowBusyQueue: true });
      if (!preflight.ok) return sendJson(res, 409, { ok: false, error: preflight.blocked.join(' | '), preflight });
      const job = registerJob({ owner: session.username, task: 'Geo Cleanup', accounts: accts });
      try {
        const data = await disableAdsetsGeoExpansion({ items, userName: session.displayName, jobId: job.jobId });
        return sendJson(res, 200, data);
      } finally {
        finishJob(job.jobId);
      }
    }

    if (req.method === 'POST' && pathname === '/api/tools/similar-adsets/scan') {
      const body = await readJsonBody(req);
      const data = await scanSimilarAdSets({
        accounts: body.accounts || ['ALL'],
        days: body.days,
        refCpt: body.refCpt,
        includePaused: !!body.includePaused
      });
      if (body.dryRun) {
        const toPause = (data.rows || []).filter(r => r.role === 'PAUSE');
        logCleanupDryRun({
          items: toPause,
          idField: 'adsetId',
          nameField: 'adsetName',
          actionLabel: 'PAUSE DUP ADSET',
          moduleLabel: 'Cleanup: Similar Ad Sets',
          userName: session.displayName
        });
      }
      return sendJson(res, 200, data);
    }

    if (req.method === 'POST' && pathname === '/api/tools/similar-adsets/pause') {
      const body = await readJsonBody(req);
      const items = Array.isArray(body.items) ? body.items : [];
      if (!items.length) return sendJson(res, 400, { ok: false, error: 'Select at least one duplicate ad set to pause.' });
      const accts = Array.from(new Set(items.map(i => String(i.account || '').toUpperCase()).filter(Boolean)));
      const preflight = preFlightCheckAccounts(accts, items.length, { allowBusyQueue: true });
      if (!preflight.ok) return sendJson(res, 409, { ok: false, error: preflight.blocked.join(' | '), preflight });
      const job = registerJob({ owner: session.username, task: 'Similar AdSets Cleanup', accounts: accts });
      try {
        const data = await pauseSimilarAdSets({ items, userName: session.displayName, jobId: job.jobId });
        return sendJson(res, 200, data);
      } finally {
        finishJob(job.jobId);
      }
    }

    if (req.method === 'POST' && pathname === '/api/tools/ads-trimmer/scan') {
      const body = await readJsonBody(req);
      const data = await scanAdsTrimmer({
        accounts: body.accounts || ['ALL'],
        maxAds: body.maxAds,
        perfDays: body.perfDays,
        minAgeDays: body.minAgeDays,
        noSpendDays: body.noSpendDays,
        noSpendMaxRs: body.noSpendMaxRs,
        refCpt: body.refCpt
      });
      if (body.dryRun) {
        const toPause = (data.rows || []).filter(r => r.role === 'PAUSE');
        logCleanupDryRun({
          items: toPause,
          idField: 'adId',
          nameField: 'adName',
          actionLabel: 'TRIM PAUSE AD',
          moduleLabel: 'Cleanup: Ads Trimmer',
          userName: session.displayName
        });
      }
      return sendJson(res, 200, data);
    }

    if (req.method === 'POST' && pathname === '/api/tools/ads-trimmer/pause') {
      const body = await readJsonBody(req);
      const items = Array.isArray(body.items) ? body.items : [];
      if (!items.length) return sendJson(res, 400, { ok: false, error: 'Select at least one ad to pause.' });
      const accts = Array.from(new Set(items.map(i => String(i.account || '').toUpperCase()).filter(Boolean)));
      const preflight = preFlightCheckAccounts(accts, items.length, { allowBusyQueue: true });
      if (!preflight.ok) return sendJson(res, 409, { ok: false, error: preflight.blocked.join(' | '), preflight });
      const job = registerJob({ owner: session.username, task: 'Ads Trimmer Cleanup', accounts: accts });
      try {
        const data = await pauseTrimmedAds({ items, userName: session.displayName, jobId: job.jobId });
        return sendJson(res, 200, data);
      } finally {
        finishJob(job.jobId);
      }
    }

    if (req.method === 'POST' && pathname === '/api/tools/adsets-trimmer/scan') {
      const body = await readJsonBody(req);
      const data = await scanAdSetsTrimmer({
        accounts: body.accounts || ['ALL'],
        campaigns: body.campaigns || ['ALL'],
        maxAdsets: body.maxAdsets,
        perfDays: body.perfDays,
        minAgeDays: body.minAgeDays,
        noSpendDays: body.noSpendDays,
        noSpendMaxRs: body.noSpendMaxRs,
        refCpt: body.refCpt,
        pauseMode: body.pauseMode,
        newMaxAgeDays: body.newMaxAgeDays,
        includeUnderCap: !!body.includeUnderCap
      });
      if (body.dryRun) {
        const toPause = (data.rows || []).filter(r => r.role === 'PAUSE');
        logCleanupDryRun({
          items: toPause,
          idField: 'adsetId',
          nameField: 'adsetName',
          actionLabel: 'TRIM PAUSE ADSET',
          moduleLabel: 'Cleanup: AdSets Trimmer',
          userName: session.displayName
        });
      }
      return sendJson(res, 200, data);
    }

    if (req.method === 'POST' && pathname === '/api/tools/adsets-trimmer/pause') {
      const body = await readJsonBody(req);
      const items = Array.isArray(body.items) ? body.items : [];
      if (!items.length) return sendJson(res, 400, { ok: false, error: 'Select at least one ad set to pause.' });
      const accts = Array.from(new Set(items.map(i => String(i.account || '').toUpperCase()).filter(Boolean)));
      const preflight = preFlightCheckAccounts(accts, items.length, { allowBusyQueue: true });
      if (!preflight.ok) return sendJson(res, 409, { ok: false, error: preflight.blocked.join(' | '), preflight });
      const job = registerJob({ owner: session.username, task: 'AdSets Trimmer Cleanup', accounts: accts });
      try {
        const data = await pauseTrimmedAdSets({ items, userName: session.displayName, jobId: job.jobId });
        return sendJson(res, 200, data);
      } finally {
        finishJob(job.jobId);
      }
    }

    // ── RULES ENGINE & AUTOMATION ROUTES ──
    if (req.method === 'GET' && pathname === '/api/rules/state') {
      return sendJson(res, 200, getRulesStatePayload());
    }

    if (req.method === 'PUT' && pathname === '/api/rules/config') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const rs = loadRulesStore();
      if (body.reset) {
        rs.config = { ...DEFAULT_RULES_CONFIG };
      } else {
        rs.config = { ...DEFAULT_RULES_CONFIG, ...rs.config, ...(body.config || {}) };
      }
      saveRulesStore(rs);
      appendTeamActivity({ user: session.displayName, module: 'Rules Config', account: 'ALL', summary: 'Updated Rule Thresholds' });
      return sendJson(res, 200, { ok: true, config: rs.config });
    }

    if (req.method === 'PUT' && pathname === '/api/rules/exclusions') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      let ids;
      try { ids = setExcludedCampaignIds(String(body.rule || ''), body.ids); }
      catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
      appendTeamActivity({ user: session.displayName, module: 'Rules Config', account: 'ALL', summary: `${body.rule}: exclude list now has ${ids.length} ID(s)` });
      return sendJson(res, 200, { ok: true, rule: body.rule, ids });
    }

    if (req.method === 'PUT' && pathname === '/api/rules/budget-config') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const rs = loadRulesStore();
      if (Array.isArray(body.hourlyBudgetConfig) && body.hourlyBudgetConfig.length === 24) {
        rs.hourlyBudgetConfig = body.hourlyBudgetConfig.map((row, idx) => ({
          hour: idx,
          triggerPct: row.triggerPct === '' || row.triggerPct == null ? null : Number(row.triggerPct),
          increasePct: row.increasePct === '' || row.increasePct == null ? null : Number(row.increasePct)
        }));
        saveRulesStore(rs);
      }
      return sendJson(res, 200, { ok: true, hourlyBudgetConfig: rs.hourlyBudgetConfig });
    }

    if (req.method === 'PUT' && pathname === '/api/rules/schedules') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      const rs = loadRulesStore();
      const now = Date.now();
      const normRuleAccts = (val, fallback = 'ALL') => {
        if (val === undefined) return fallback;
        const arr = Array.isArray(val) ? val : String(val || 'ALL').split(/[,;\s+]+/);
        const list = Array.from(new Set(arr.map(x => String(x || '').trim().toUpperCase()).filter(Boolean)));
        if (!list.length || list.includes('ALL')) return 'ALL';
        return list.join(',');
      };
      if (body.autoApply) {
        const prev = rs.schedules.autoApply;
        const inc = body.autoApply;
        const enabled = inc.enabled !== undefined ? !!inc.enabled : !!prev.enabled;
        const intervalMin = Math.max(5, parseInt(inc.intervalMin || prev.intervalMin || 30, 10));
        rs.schedules.autoApply = {
          ...prev,
          enabled,
          intervalMin,
          accounts: normRuleAccts(inc.accounts, prev.accounts || 'ALL'),
          nextRunAt: enabled ? new Date(now + intervalMin * 60 * 1000).toISOString() : null
        };
      }
      if (body.budgetAuto) {
        const prev = rs.schedules.budgetAuto || {};
        const inc = body.budgetAuto;
        const enabled = inc.enabled !== undefined ? !!inc.enabled : !!prev.enabled;
        const intervalMin = Math.max(5, parseInt(inc.intervalMin || prev.intervalMin || (rs.config && rs.config.budgetGapMinutes) || 30, 10));
        const nextBudgetAuto = {
          ...prev,
          enabled,
          intervalMin,
          accounts: normRuleAccts(inc.accounts, prev.accounts || 'ALL'),
          nextRunAt: enabled ? new Date(now + intervalMin * 60 * 1000).toISOString() : null
        };
        if (inc.stepPerSaleRs != null) nextBudgetAuto.stepPerSaleRs = Math.max(50, Number(inc.stepPerSaleRs) || 300);
        if (inc.maxBudgetCapRs != null) nextBudgetAuto.maxBudgetCapRs = Math.max(0, Number(inc.maxBudgetCapRs) || 0);
        if (inc.minSales != null) nextBudgetAuto.minSales = Math.max(1, parseInt(inc.minSales, 10) || 1);
        rs.schedules.budgetAuto = nextBudgetAuto;
      }
      if (body.hourlyCptScale) {
        const prev = rs.schedules.hourlyCptScale || {};
        const merged = normalizeHourlyCptScaleSettings({ ...prev, ...(body.hourlyCptScale || {}) });
        rs.schedules.hourlyCptScale = {
          ...merged,
          userCustomized: true,
          lastRunAt: prev.lastRunAt || null,
          nextRunAt: merged.enabled ? new Date(now + merged.intervalMin * 60 * 1000).toISOString() : null
        };
      }
      if (body.shopifyOrderScale) {
        const prev = rs.schedules.shopifyOrderScale || {};
        const merged = normalizeShopifyOrderScaleSettings({ ...prev, ...(body.shopifyOrderScale || {}) });
        let enabledAtIso = merged.enabledAtIso || '';
        if (merged.enabled && !prev.enabled && !body.shopifyOrderScale.enabledAtIso) {
          enabledAtIso = new Date(now).toISOString();
        } else if (!merged.enabled) {
          enabledAtIso = '';
        }
        rs.schedules.shopifyOrderScale = {
          ...merged,
          enabledAtIso,
          lastRunAt: prev.lastRunAt || null,
          nextRunAt: merged.enabled ? new Date(now + merged.pollIntervalMin * 60 * 1000).toISOString() : null
        };
      }
      if (body.nightlyCut) {
        const prev = rs.schedules.nightlyCut || {};
        const inc = body.nightlyCut;
        const enabled = inc.enabled !== undefined ? !!inc.enabled : !!prev.enabled;
        const nextNightly = {
          ...prev,
          enabled,
          accounts: normRuleAccts(inc.accounts, prev.accounts || 'ALL'),
          hour: inc.hour != null ? parseInt(inc.hour, 10) : (prev.hour ?? 23),
          minute: inc.minute != null ? parseInt(inc.minute, 10) : (prev.minute ?? 30)
        };
        if (inc.floorRs != null) nextNightly.floorRs = Math.max(100, Number(inc.floorRs) || 300);
        if (inc.targetSpendPct != null) nextNightly.targetSpendPct = Math.max(5, Math.min(200, Number(inc.targetSpendPct) || 80));
        if (inc.minAgeDays != null) nextNightly.minAgeDays = Math.max(0, parseInt(inc.minAgeDays, 10) || 0);
        if (inc.skipAboveSpendRs != null) nextNightly.skipAboveSpendRs = Math.max(0, Number(inc.skipAboveSpendRs) || 0);
        if (inc.skipCptMode != null) {
          const m = String(inc.skipCptMode).toLowerCase();
          nextNightly.skipCptMode = ['none', 'lt', 'gt'].includes(m) ? m : 'none';
        }
        if (inc.skipCptRs != null) nextNightly.skipCptRs = Math.max(0, Number(inc.skipCptRs) || 0);
        if (inc.skipCombineMode != null) {
          nextNightly.skipCombineMode = String(inc.skipCombineMode).toLowerCase() === 'and' ? 'and' : 'or';
        }
        if (inc.datePreset === 'today' || inc.datePreset === 'yesterday') nextNightly.datePreset = inc.datePreset;
        rs.schedules.nightlyCut = nextNightly;
      }
      if (body.salesCut) {
        const prev = rs.schedules.salesCut || {};
        const inc = body.salesCut;
        const enabled = inc.enabled !== undefined ? !!inc.enabled : !!prev.enabled;
        const nextSales = {
          ...prev,
          enabled,
          accounts: normRuleAccts(inc.accounts, prev.accounts || 'ALL'),
          hour: inc.hour != null ? parseInt(inc.hour, 10) : (prev.hour ?? 3),
          minute: inc.minute != null ? parseInt(inc.minute, 10) : (prev.minute ?? 0)
        };
        if (inc.perOrderRs != null) nextSales.perOrderRs = Math.max(50, Number(inc.perOrderRs) || 300);
        if (inc.floorRs != null) nextSales.floorRs = Math.max(100, Number(inc.floorRs) || 300);
        if (inc.datePreset === 'today' || inc.datePreset === 'yesterday') nextSales.datePreset = inc.datePreset;
        rs.schedules.salesCut = nextSales;
      }
      if (body.highSpendCut) {
        const prev = rs.schedules.highSpendCut || {};
        const inc = body.highSpendCut;
        const enabled = inc.enabled !== undefined ? !!inc.enabled : !!prev.enabled;
        const nextHigh = {
          ...prev,
          enabled,
          accounts: normRuleAccts(inc.accounts, prev.accounts || 'ALL'),
          hour: inc.hour != null ? parseInt(inc.hour, 10) : (prev.hour ?? 2),
          minute: inc.minute != null ? parseInt(inc.minute, 10) : (prev.minute ?? 0)
        };
        if (inc.thresholdRs != null) nextHigh.thresholdRs = Math.max(100, Number(inc.thresholdRs) || 5000);
        if (inc.cutPct != null) nextHigh.cutPct = Math.max(5, Math.min(95, Number(inc.cutPct) || 40));
        if (inc.floorRs != null) nextHigh.floorRs = Math.max(100, Number(inc.floorRs) || 300);
        if (inc.datePreset === 'today' || inc.datePreset === 'yesterday') nextHigh.datePreset = inc.datePreset;
        rs.schedules.highSpendCut = nextHigh;
      }
      if (body.pusherAuto) {
        const prev = rs.schedules.pusherAuto || {};
        const inc = body.pusherAuto;
        const enabled = inc.enabled !== undefined ? !!inc.enabled : !!prev.enabled;
        const mode = inc.mode === 'interval' ? 'interval' : (inc.mode === 'hours' ? 'hours' : (prev.mode || 'hours'));
        let hours = prev.hours || [0, 9, 14];
        if (inc.hours !== undefined) {
          const parsedHrs = (Array.isArray(inc.hours) ? inc.hours : String(inc.hours).split(/[,;\s]+/))
            .map(x => parseInt(x, 10))
            .filter(x => Number.isInteger(x) && x >= 0 && x <= 23);
          if (parsedHrs.length) hours = Array.from(new Set(parsedHrs)).sort((a, b) => a - b);
        }
        const intervalMin = Math.max(15, parseInt(inc.intervalMin || prev.intervalMin || 180, 10) || 180);
        const targetLiveAds = Math.max(1, Math.min(20, parseInt(inc.targetLiveAds || prev.targetLiveAds || 6, 10) || 6));
        // Timer table: each time slot (IST hour) has its own number of ads
        let slotAds = { ...(prev.slotAds || {}) };
        if (Array.isArray(inc.slots)) {
          const clean = inc.slots
            .map(x => ({ hour: parseInt(x && x.hour, 10), ads: parseInt(x && x.ads, 10) }))
            .filter(x => Number.isInteger(x.hour) && x.hour >= 0 && x.hour <= 23);
          if (clean.length) {
            hours = Array.from(new Set(clean.map(x => x.hour))).sort((a, b) => a - b);
            slotAds = {};
            for (const x of clean) slotAds[String(x.hour)] = Math.max(1, Math.min(20, Number.isInteger(x.ads) ? x.ads : targetLiveAds));
          }
        }
        for (const k of Object.keys(slotAds)) if (!hours.includes(parseInt(k, 10))) delete slotAds[k];
        const accounts = inc.accounts !== undefined ? String(inc.accounts || 'ALL').trim() : (prev.accounts || 'ALL');
        const rawPm = String(inc.partnershipMode || prev.partnershipMode || 'config').trim().toLowerCase();
        const partnershipMode = ['template', 'block', 'config'].includes(rawPm) ? rawPm : 'config';
        rs.schedules.pusherAuto = {
          ...prev,
          enabled,
          mode,
          hours,
          intervalMin,
          accounts,
          targetLiveAds,
          slotAds,
          partnershipMode
        };
        rs.schedules.pusherAuto.nextRunAt = computeNextPusherRunIso(rs.schedules.pusherAuto, now);
      }
      saveRulesStore(rs);
      return sendJson(res, 200, { ok: true, schedules: rs.schedules });
    }

    if (req.method === 'POST' && pathname === '/api/rules/dry-run') {
      const st = getRulesStatePayload();
      if (st.isRulesRunning) return sendJson(res, 409, { ok: false, error: `Already running: ${st.currentTaskName}` });
      sendJson(res, 202, { ok: true, started: true });
      runRulesDryRun(`manual:${session.displayName}`).catch(err => broadcast('rules_done', { ok: false, error: err.message }));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/rules/apply-now') {
      const st = getRulesStatePayload();
      if (st.isRulesRunning) return sendJson(res, 409, { ok: false, error: `Already running: ${st.currentTaskName}` });
      sendJson(res, 202, { ok: true, started: true });
      runRulesApplyNow(`manual:${session.displayName}`).catch(err => broadcast('rules_done', { ok: false, error: err.message }));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/rules/apply-selected') {
      const st = getRulesStatePayload();
      if (st.isRulesRunning) return sendJson(res, 409, { ok: false, error: `Already running: ${st.currentTaskName}` });
      const body = await readJsonBody(req);
      const uids = Array.isArray(body.uids) ? body.uids : [];
      if (!uids.length) return sendJson(res, 400, { ok: false, error: 'No suggestions ticked.' });
      sendJson(res, 202, { ok: true, started: true });
      applySelectedSuggestions(uids).catch(err => broadcast('rules_done', { ok: false, error: err.message }));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/rules/budget/dry-run') {
      const st = getRulesStatePayload();
      if (st.isRulesRunning) return sendJson(res, 409, { ok: false, error: `Already running: ${st.currentTaskName}` });
      sendJson(res, 202, { ok: true, started: true });
      runBudgetJob({ apply: false, source: `manual:${session.displayName}` }).catch(err => broadcast('rules_done', { ok: false, error: err.message }));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/rules/budget/apply') {
      const st = getRulesStatePayload();
      if (st.isRulesRunning) return sendJson(res, 409, { ok: false, error: `Already running: ${st.currentTaskName}` });
      sendJson(res, 202, { ok: true, started: true });
      runBudgetJob({ apply: true, source: `manual:${session.displayName}` }).catch(err => broadcast('rules_done', { ok: false, error: err.message }));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/rules/cpt-scale/dry-run') {
      const st = getRulesStatePayload();
      if (st.isRulesRunning) return sendJson(res, 409, { ok: false, error: `Already running: ${st.currentTaskName}` });
      sendJson(res, 202, { ok: true, started: true });
      runHourlyCptScaleJob({ apply: false, source: `manual:${session.displayName}` }).catch(err => broadcast('rules_done', { ok: false, error: err.message }));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/rules/cpt-scale/apply') {
      if (!requireAdmin()) return;
      const st = getRulesStatePayload();
      if (st.isRulesRunning) return sendJson(res, 409, { ok: false, error: `Already running: ${st.currentTaskName}` });
      sendJson(res, 202, { ok: true, started: true });
      runHourlyCptScaleJob({ apply: true, source: `manual:${session.displayName}` }).catch(err => broadcast('rules_done', { ok: false, error: err.message }));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/rules/shopify-scale/dry-run') {
      const st = getRulesStatePayload();
      if (st.isRulesRunning) return sendJson(res, 409, { ok: false, error: `Already running: ${st.currentTaskName}` });
      sendJson(res, 202, { ok: true, started: true });
      runShopifyOrderScaleJob({ apply: false, source: `manual:${session.displayName}` }).catch(err => broadcast('rules_done', { ok: false, error: err.message }));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/rules/shopify-scale/apply') {
      if (!requireAdmin()) return;
      const st = getRulesStatePayload();
      if (st.isRulesRunning) return sendJson(res, 409, { ok: false, error: `Already running: ${st.currentTaskName}` });
      sendJson(res, 202, { ok: true, started: true });
      runShopifyOrderScaleJob({ apply: true, source: `manual:${session.displayName}` }).catch(err => broadcast('rules_done', { ok: false, error: err.message }));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/rules/nightly/dry-run') {
      const st = getRulesStatePayload();
      if (st.isRulesRunning) return sendJson(res, 409, { ok: false, error: `Already running: ${st.currentTaskName}` });
      sendJson(res, 202, { ok: true, started: true });
      runNightlyBudgetJob({ apply: false, source: `manual:${session.displayName}` }).catch(err => broadcast('rules_done', { ok: false, error: err.message }));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/rules/nightly/apply') {
      const st = getRulesStatePayload();
      if (st.isRulesRunning) return sendJson(res, 409, { ok: false, error: `Already running: ${st.currentTaskName}` });
      sendJson(res, 202, { ok: true, started: true });
      runNightlyBudgetJob({ apply: true, source: `manual:${session.displayName}` }).catch(err => broadcast('rules_done', { ok: false, error: err.message }));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/rules/sales-cut/dry-run') {
      const st = getRulesStatePayload();
      if (st.isRulesRunning) return sendJson(res, 409, { ok: false, error: `Already running: ${st.currentTaskName}` });
      const body = await readJsonBody(req).catch(() => ({}));
      const datePreset = body.datePreset === 'yesterday' ? 'yesterday' : 'today';
      sendJson(res, 202, { ok: true, started: true, datePreset });
      runSalesBudgetCutJob({ apply: false, source: `manual:${session.displayName}`, datePreset }).catch(err => broadcast('rules_done', { ok: false, error: err.message }));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/rules/sales-cut/apply') {
      const st = getRulesStatePayload();
      if (st.isRulesRunning) return sendJson(res, 409, { ok: false, error: `Already running: ${st.currentTaskName}` });
      const body = await readJsonBody(req).catch(() => ({}));
      const datePreset = body.datePreset === 'yesterday' ? 'yesterday' : 'today';
      sendJson(res, 202, { ok: true, started: true, datePreset });
      runSalesBudgetCutJob({ apply: true, source: `manual:${session.displayName}`, datePreset }).catch(err => broadcast('rules_done', { ok: false, error: err.message }));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/rules/high-spend/dry-run') {
      const st = getRulesStatePayload();
      if (st.isRulesRunning) return sendJson(res, 409, { ok: false, error: `Already running: ${st.currentTaskName}` });
      const body = await readJsonBody(req).catch(() => ({}));
      const datePreset = body.datePreset === 'today' ? 'today' : 'yesterday';
      sendJson(res, 202, { ok: true, started: true, datePreset });
      runHighSpendCutJob({ apply: false, source: `manual:${session.displayName}`, datePreset }).catch(err => broadcast('rules_done', { ok: false, error: err.message }));
      return;
    }

    if (req.method === 'POST' && pathname === '/api/rules/high-spend/apply') {
      const st = getRulesStatePayload();
      if (st.isRulesRunning) return sendJson(res, 409, { ok: false, error: `Already running: ${st.currentTaskName}` });
      const body = await readJsonBody(req).catch(() => ({}));
      const datePreset = body.datePreset === 'today' ? 'today' : 'yesterday';
      sendJson(res, 202, { ok: true, started: true, datePreset });
      runHighSpendCutJob({ apply: true, source: `manual:${session.displayName}`, datePreset }).catch(err => broadcast('rules_done', { ok: false, error: err.message }));
      return;
    }

    if (req.method === 'GET' && pathname === '/api/media-cache/stats') {
      return sendJson(res, 200, { ok: true, stats: getMediaCacheStats() });
    }

    if (req.method === 'POST' && pathname === '/api/media-cache/clear') {
      if (!requireAdmin()) return;
      const cleared = clearAllMediaCaches();
      appendTeamActivity({ user: session.displayName, module: 'Media Cache', account: 'ALL', summary: `Cleared Tier-1 (${cleared.tempFiles} temp) & Tier-2 (${cleared.assetEntries} hash) caches` });
      return sendJson(res, 200, { ok: true, cleared, stats: getMediaCacheStats() });
    }

    if (req.method === 'POST' && pathname === '/api/rules/dashboard/refresh') {
      const st = getRulesStatePayload();
      if (st.isRulesRunning) return sendJson(res, 409, { ok: false, error: `Already running: ${st.currentTaskName}` });
      sendJson(res, 202, { ok: true, started: true });
      refreshStateDashboard().catch(err => broadcast('rules_done', { ok: false, error: err.message }));
      return;
    }

    if (req.method === 'GET' && pathname === '/api/rules/conversions') {
      const rows = await listCustomConversions();
      return sendJson(res, 200, { ok: true, conversions: rows });
    }

    if (req.method === 'POST' && pathname === '/api/rules/reset-state') {
      if (!requireAdmin()) return;
      return sendJson(res, 200, resetStoredRulesState());
    }

    if (req.method === 'POST' && pathname === '/api/rules/clear-logs') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req).catch(() => ({}));
      return sendJson(res, 200, clearAutomationLogs((body && body.scope) || 'all'));
    }

    if (req.method === 'GET' && pathname === '/api/admin/export-railway-env') {
      if (!requireAdmin()) return;
      const st = loadStore();
      const rs = loadRulesStore();
      const us = loadUsersStore();
      const payload = {
        PORT: String(process.env.PORT || '3000'),
        HOST: String(process.env.HOST || '0.0.0.0'),
        TZ: String(process.env.TZ || 'Asia/Kolkata'),
        SESSION_SECRET: us.sessionSecret || process.env.SESSION_SECRET || '',
        DEFAULT_ADMIN_USER: process.env.DEFAULT_ADMIN_USER || ((us.users && us.users[0] && us.users[0].username) || 'admin'),
        DEFAULT_ADMIN_DISPLAY: process.env.DEFAULT_ADMIN_DISPLAY || ((us.users && us.users[0] && us.users[0].displayName) || 'Admin'),
        GOOGLE_DRIVE_API_KEY: process.env.GOOGLE_DRIVE_API_KEY || '',
        STUDIO_AUTH_DISABLED: String(process.env.STUDIO_AUTH_DISABLED || '0'),
        DEFAULT_SPONSOR_PAGE: process.env.DEFAULT_SPONSOR_PAGE || '704124499656040',
        DEFAULT_DEST_URL: process.env.DEFAULT_DEST_URL || DEFAULT_LINK,
        DRIVE_ROOT_AT: getEffectiveDriveRoot('AT') || process.env.DRIVE_ROOT_AT || '',
        DRIVE_ROOT_MT: getEffectiveDriveRoot('MT') || process.env.DRIVE_ROOT_MT || '',
        META_API_VERSION: String(process.env.META_API_VERSION || 'v22.0'),
        META_ACCOUNTS_JSON: JSON.stringify(st.accounts || {}),
        KNOWN_ACCOUNT_PIXELS_JSON: JSON.stringify(st.pixelsByAccount || {}),
        VALUE_RULE_CACHE_JSON: JSON.stringify(st.valueRulesByAccount || {}),
        DEFAULT_AD_COPIES_JSON: JSON.stringify(st.adCopies || {}),
        CUSTOM_LOCATIONS_JSON: JSON.stringify(st.locations || []),
        CUSTOM_IG_PRESETS_JSON: JSON.stringify(st.igPresets || []),
        RULES_CONFIG_JSON: JSON.stringify(rs.config || {}),
        HOURLY_BUDGET_CONFIG_JSON: JSON.stringify(rs.hourlyBudgetConfig || []),
        RULES_SCHEDULES_JSON: JSON.stringify(rs.schedules || {}),
        USERS_BOOTSTRAP_JSON: JSON.stringify({
          sessionSecret: us.sessionSecret,
          adminPinHash: us.adminPinHash,
          isDefaultSetup: !!us.isDefaultSetup,
          users: us.users || [],
          emailSettings: us.emailSettings || {},
          accessRequests: us.accessRequests || []
        })
      };
      return sendJson(res, 200, { ok: true, railwayEnv: payload });
    }

    if (req.method === 'GET' && pathname === '/api/admin/backup') {
      if (!requireAdmin()) return;
      const st = loadStore();
      const rs = loadRulesStore();
      const us = loadUsersStore();
      return sendJson(res, 200, {
        ok: true,
        exportedAt: new Date().toISOString(),
        store: st,
        rules: rs,
        users: us
      });
    }

    if (req.method === 'POST' && pathname === '/api/admin/restore') {
      if (!requireAdmin()) return;
      const body = await readJsonBody(req);
      let summary;
      try {
        summary = applyRestore(body, { loadRulesStore, saveRulesStore, saveUsersStore, clearGeoCache });
      } catch (e) {
        return sendJson(res, 400, { ok: false, error: e.message });
      }
      appendTeamActivity({ user: session.displayName, module: 'Admin Backup', account: 'ALL', summary: `Restored — ${summary.text}` });
      const st = loadStore();
      return sendJson(res, 200, { ok: true, summary, locations: st.locations || [] });
    }

    if (req.method === 'POST' && pathname === '/api/rules/stop') {
      return sendJson(res, 200, requestRulesStop());
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message || String(err) });
  }
});

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;
server.requestTimeout = 0;

server.listen(PORT, HOST, () => {
  setPusherAutoRunner(async (sched, source) => {
    const job = registerJob({ owner: 'scheduler', task: 'Auto-Push Timer', accounts: ['ALL'] });
    const slotTxt = sched.slotHour !== undefined && sched.slotHour !== null ? `${String(sched.slotHour).padStart(2, '0')}:00 slot, ` : '';
    broadcast('log', { jobId: job.jobId, type: 'info', msg: `⏰ Auto Ad Pusher triggered (${source}) — ${slotTxt}${sched.targetLiveAds || 6} ads per ad set...` });
    try {
      const out = await runAutoPusherCycle({
        accounts: sched.accounts || 'ALL',
        targetLiveAds: sched.targetLiveAds || 6,
        partnershipMode: 'config', // partnership + link always follow Settings → Accounts & Quota
        userName: 'Auto-Push Timer',
        source: source || 'scheduler',
        jobId: job.jobId,
        onProgress: msg => broadcast('log', { jobId: job.jobId, type: 'info', msg })
      });
      broadcast('log', { jobId: job.jobId, type: 'success', msg: `⏰ Auto-Push finished: ${out.summary}` });
      broadcast('pusher_done', { ...out, jobId: job.jobId, auto: true });
      return out;
    } finally {
      finishJob(job.jobId);
    }
  });
  // STUDIO_NO_SCHEDULERS=1: preview/demo copy — never run timed rules, auto-push or pin launches
  const noSched = process.env.STUDIO_NO_SCHEDULERS === '1';
  if (noSched) console.log('   Schedulers OFF (STUDIO_NO_SCHEDULERS=1)');
  if (!noSched) startRulesScheduler(broadcast);
  if (!noSched) require('./lib/drive_index').startDriveIndexScheduler();
  if (!noSched) {
    // Scheduled Draft Campaign Launch Timer (checks every 30s for due 24h IST timers)
    let schedLaunchBusy = false;
    setInterval(async () => {
      if (schedLaunchBusy) return;
      schedLaunchBusy = true;
      try {
        const stNow = loadStore();
        const nowMs = Date.now();
        const due = (stNow.stagedQueue || []).filter(q =>
          q
          && q.scheduledAt
          && !['published', 'launching', 'stopped'].includes(q.status)
          && Date.parse(q.scheduledAt) <= nowMs
        );
        if (!due.length) return;
        for (const item of due) {
          updateQueueItemPatch(item.uid, {
            status: 'launching',
            statusText: `⏰ Scheduled Launch (${item.scheduledDisplay || 'Timer'})...`,
            scheduledAt: null
          });
        }
        const byStatus = new Map();
        for (const item of due) {
          const stKey = item.launchStatus === 'PAUSED' ? 'PAUSED' : 'ACTIVE';
          if (!byStatus.has(stKey)) byStatus.set(stKey, []);
          byStatus.get(stKey).push(item);
        }
        const schedSession = { username: 'launch-timer', displayName: '⏰ Launch Timer' };
        for (const [stMode, batch] of byStatus.entries()) {
          const accts = Array.from(new Set(batch.map(x => String(x.accountName || '').toUpperCase()).filter(Boolean)));
          const job = registerJob({ owner: 'launch-timer', task: 'Scheduled Launch', accounts: accts });
          broadcast('log', { jobId: job.jobId, type: 'info', msg: `⏰ Launch Timer triggered for ${batch.length} scheduled campaign(s): ${batch.map(b => b.campName).join(', ')}` });
          handleLaunchQueue(batch, stMode, schedSession, job)
            .then(resData => broadcast('launch_done', resData))
            .catch(err => broadcast('launch_done', { ok: false, jobId: job.jobId, owner: 'launch-timer', error: err.message || String(err), results: [] }));
        }
      } catch (e) {
        console.warn('[ScheduledLaunchTick]', e.message);
      } finally {
        schedLaunchBusy = false;
      }
    }, 30000).unref();
  }
  if (!noSched) {
    let overnightTickBusy = false;
    setInterval(async () => {
      if (overnightTickBusy) return;
      overnightTickBusy = true;
      try {
        await checkAndRunMorningTopAdsAutoScan(broadcast).catch(() => {});

        const lim = getApiLimitsConfig();
        if (lim.cooldownMode === 'hard_stop') return;
        const targetPct = lim.resumeAtPct || 50;

        // 1) Auto-continue interrupted/overnight Analyzer Relaunch checkpoints when accounts are free & <= resumeAtPct
        const rcp = loadRelaunchCheckpoint();
        if (rcp && !rcp.completed && !rcp.manualStopped && Array.isArray(rcp.items) && rcp.items.length) {
          const doneSet = new Set(Array.isArray(rcp.completedUids) ? rcp.completedUids.map(String) : []);
          const rem = rcp.items.filter(i => i && i.action && i.action !== 'Keep' && !doneSet.has(String(i.uid)));
          if (rem.length) {
            const accts = Array.from(new Set(rem.map(i => String(i.account || '').toUpperCase()).filter(Boolean)));
            const allFree = accts.every(a => !getActiveLock(a));
            if (allFree) {
              for (const a of accts) await probeAccountMetaUsage(a).catch(() => {});
              const readyAccts = accts.filter(a => getAccountApiSnapshot(a).effectivePct <= targetPct && !getActiveLock(a));
              if (readyAccts.length > 0) {
                const job = registerJob({ owner: 'auto-resume', task: 'Auto-Resume Analyzer', accounts: accts });
                broadcast('log', { jobId: job.jobId, type: 'info', msg: `🔄 Auto-Resume Timer: Continuing ${rem.length} pending Analyzer action(s) (API ≤ ${targetPct}%)...` });
                applyAnalyzerActions({
                  resume: true,
                  userName: 'Auto-Resume Timer',
                  jobId: job.jobId,
                  onProgress: (msg, meta) => {
                    broadcast('log', { jobId: job.jobId, type: 'info', msg });
                    broadcast('analyzer_progress', { jobId: job.jobId, msg, ...(meta || {}) });
                  }
                })
                  .then(resData => broadcast('analyzer_done', { ...resData, jobId: job.jobId, autoResumed: true }))
                  .catch(err => broadcast('analyzer_done', { ok: false, jobId: job.jobId, error: err.message }))
                  .finally(() => finishJob(job.jobId));
              }
            }
          }
        }

        // 2) Auto-continue interrupted/overnight Top Ads & Top Ad Sets checkpoints
        const topCps = listTopAdsCheckpoints();
        for (const cpSummary of topCps) {
          if (cpSummary.running) continue;
          const cp = getTopAdsCheckpoint(cpSummary.id);
          if (!cp || cp.running || cp.stopped) continue;
          const p = cp.params || {};
          const isSets = cp.kind === 'top_adsets';
          const list = isSets ? (p.targetCampaigns || []) : (p.targets || []);
          const accts = Array.from(new Set(list.map(t => String(t.account || '').toUpperCase()).filter(Boolean)));
          if (!accts.length || accts.some(a => getActiveLock(a))) continue;
          for (const a of accts) await probeAccountMetaUsage(a).catch(() => {});
          if (!accts.some(a => getAccountApiSnapshot(a).effectivePct <= targetPct)) continue;
          const job = registerJob({ owner: 'auto-resume', task: isSets ? 'Auto-Resume Top Ad Sets' : 'Auto-Resume Top Ads', accounts: accts });
          broadcast('log', { jobId: job.jobId, type: 'info', msg: `🔄 Auto-Resume Timer: Continuing "${cp.label}" (${cpSummary.total - cpSummary.done} left)...` });
          const common = {
            userName: 'Auto-Resume Timer',
            jobId: job.jobId,
            resumeId: cp.id,
            onProgress: msg => {
              broadcast('log', { jobId: job.jobId, type: 'info', msg });
              broadcast('top_ads_progress', { jobId: job.jobId, msg });
            }
          };
          (isSets ? launchTopAdSetsIntoCampaigns({ ...p, ...common }) : launchTopAdsIntoTargets({ ...p, ...common }))
            .then(resData => broadcast('top_ads_done', { ...resData, jobId: job.jobId, autoResumed: true }))
            .catch(err => broadcast('top_ads_done', { ok: false, jobId: job.jobId, error: err.message }))
            .finally(() => finishJob(job.jobId));
          break; // Start one checkpoint group per 60s tick to avoid races
        }
      } catch (e) {
        console.warn('[AutoResumeTick]', e.message);
      } finally {
        overnightTickBusy = false;
      }
    }, 60000).unref();
  }
  if (!noSched) pinCampaigns.startPinScheduler({
    broadcast,
    launcher: (items, launchStatus, sess) => {
      const session = sess || { username: 'pin-scheduler', displayName: 'Pin Scheduler' };
      const accts = Array.from(new Set(items.map(x => String(x.accountName || '').toUpperCase()).filter(Boolean)));
      const job = registerJob({ owner: session.username, task: 'Pin Launch', accounts: accts });
      return handleLaunchQueue(items, launchStatus, session, job).then(out => { broadcast('launch_done', out); return out; });
    }
  });
  try {
    const envMerge = mergeEnvLocationsOnStartup();
    if (envMerge && envMerge.added) console.log(`   Added ${envMerge.added} location(s) from CUSTOM_LOCATIONS_JSON: ${envMerge.names.join(', ')}`);
  } catch (e) { console.log(`   Location merge from .env skipped: ${e.message}`); }
  console.log(`\n🚀 Meta Unified Studio running at: http://localhost:${PORT}`);
  console.log(`   Multi-user Locks, Per-Account API Counter & Rules Auto-Pilot active.`);
  console.log(`   Storage DATA_DIR: ${DATA_DIR} (${USING_EXTERNAL_VOLUME ? 'Persistent Volume' : 'Local ./data'})\n`);
});

let shuttingDown = false;
function gracefulShutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const r of sseClients) {
    try { r.end(); } catch {}
  }
  sseClients.clear();
  closeDbPools().catch(() => {});
  try { server.close(() => process.exit(0)); } catch { process.exit(0); }
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGTERM', gracefulShutdown);
process.on('SIGINT', gracefulShutdown);
