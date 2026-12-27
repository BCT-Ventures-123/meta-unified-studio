'use strict';

const fs = require('fs');
const path = require('path');
const { getAccountDisplayMetaName } = require('./account_resolver');
const {
  DRIVE_ROOTS,
  DEFAULT_ACCOUNTS,
  KNOWN_ACCOUNT_PIXELS,
  VALUE_RULE_CACHE,
  DEFAULT_LOCATIONS,
  MASTER_IG_PRESETS,
  DEFAULT_AD_COPIES,
  DEFAULT_SPONSOR_PAGE,
  DEFAULT_LINK,
  syncLocationLanguages
} = require('./presets');

const LOCAL_DATA_DIR = path.join(__dirname, '..', 'data');
const DATA_DIR = path.resolve(
  String(process.env.STUDIO_DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || LOCAL_DATA_DIR).trim()
);
const USING_EXTERNAL_VOLUME = DATA_DIR !== LOCAL_DATA_DIR;
const STORE_PATH = path.join(DATA_DIR, 'store.json');
const UPLOADS_DIR = USING_EXTERNAL_VOLUME ? path.join(DATA_DIR, 'uploads') : path.join(__dirname, '..', 'uploads');

function ensureDirs() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  if (USING_EXTERNAL_VOLUME && fs.existsSync(LOCAL_DATA_DIR)) {
    for (const fileName of ['store.json', 'users.json', 'rules-store.json', 'panel-logs.json', 'launch-logs.json', 'media-asset-cache.json', 'relaunch-checkpoint.json', 'api-stats.json', 'top-ads-cache.json']) {
      const src = path.join(LOCAL_DATA_DIR, fileName);
      const dst = path.join(DATA_DIR, fileName);
      if (fs.existsSync(src) && !fs.existsSync(dst)) {
        try { fs.copyFileSync(src, dst); } catch {}
      }
    }
  }
}

/**
 * Atomically writes JSON to disk using a unique temp file + rename
 * so concurrent requests from multiple team members never corrupt files.
 */
function atomicWriteJson(filePath, data, opts = {}) {
  ensureDirs();
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}.tmp`;
  // Compact JSON by default cuts large cache file sizes and stringify CPU by ~35-45% unless compact:false is requested.
  const compact = !(opts && opts.compact === false);
  fs.writeFileSync(tmpPath, compact ? JSON.stringify(data) : JSON.stringify(data, null, 2), 'utf8');
  try {
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    // Windows fallback if destination is briefly locked
    fs.copyFileSync(tmpPath, filePath);
    try { fs.unlinkSync(tmpPath); } catch {}
  }
}

function defaultStore() {
  return {
    accounts: JSON.parse(JSON.stringify(DEFAULT_ACCOUNTS)),
    pixelsByAccount: JSON.parse(JSON.stringify(KNOWN_ACCOUNT_PIXELS)),
    valueRulesByAccount: JSON.parse(JSON.stringify(VALUE_RULE_CACHE)),
    healthByAccount: {},
    locations: JSON.parse(JSON.stringify(DEFAULT_LOCATIONS)),
    igPresets: JSON.parse(JSON.stringify(MASTER_IG_PRESETS)),
    adCopies: JSON.parse(JSON.stringify(DEFAULT_AD_COPIES)),
    mtAdCopies: {},
    igTargetingCache: {},
    driveOffersCache: {},
    driveRoots: {
      AT: DRIVE_ROOTS.AT || '',
      MT: DRIVE_ROOTS.MT || ''
    },
    baseGroups: [],
    stagedQueue: [],
    launchHistory: [],
    teamActivity: []
  };
}

function cleanupStaleTmpFiles() {
  try {
    const cutoff = Date.now() - 60 * 1000;
    for (const f of fs.readdirSync(DATA_DIR)) {
      if (!/\.tmp$/.test(f)) continue;
      const p = path.join(DATA_DIR, f);
      try {
        if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p);
      } catch {}
    }
  } catch {}
}

/** Keeps active/pending queue items intact while capping historical published items and launchHistory bloat. */
function pruneStoreBloat(st) {
  if (!st || typeof st !== 'object') return false;
  let changed = false;
  if (Array.isArray(st.stagedQueue)) {
    const active = [];
    const done = [];
    for (const q of st.stagedQueue) {
      if (!q) { changed = true; continue; }
      const s = String(q.status || '').toLowerCase();
      if (s === 'published' || s === 'launched') {
        done.push(q);
      } else {
        active.push(q);
      }
    }
    if (done.length > 40) {
      // stagedQueue is unshift-ordered (newest first); preserve the 40 newest completed items.
      const keptDone = new Set(done.slice(0, 40));
      st.stagedQueue = st.stagedQueue.filter(q => q && (!['published', 'launched'].includes(String(q.status || '').toLowerCase()) || keptDone.has(q)));
      changed = true;
    }
  }
  if (Array.isArray(st.launchHistory) && st.launchHistory.length > 120) {
    st.launchHistory = st.launchHistory.slice(-120);
    changed = true;
  }
  return changed;
}

function summarizeLocationForBootstrap(loc) {
  if (!loc || typeof loc !== 'object') return loc;
  const geo = Array.isArray(loc.geoItems) ? loc.geoItems : null;
  const exc = Array.isArray(loc.excludeGeoItems) ? loc.excludeGeoItems : null;
  return {
    id: loc.id,
    name: loc.name,
    kind: loc.kind,
    placesText: loc.placesText,
    radiusKm: loc.radiusKm,
    languages: loc.languages,
    verified: loc.verified,
    builtIn: loc.builtIn,
    updatedAt: loc.updatedAt,
    geoCount: geo ? geo.length : (loc.geoCount || 0),
    zipCount: geo ? geo.filter(g => g && g.type === 'zip').length : (loc.zipCount || 0),
    excludeCount: exc ? exc.length : (loc.excludeCount || 0)
  };
}

let cachedStore = null;
let storeSaveTimer = null;
let storeDirty = false;

function flushStoreSync() {
  if (storeSaveTimer) {
    clearTimeout(storeSaveTimer);
    storeSaveTimer = null;
  }
  if (!storeDirty || !cachedStore) return;
  storeDirty = false;
  syncLocationLanguages(cachedStore.locations);
  atomicWriteJson(STORE_PATH, cachedStore, { compact: true });
}

function scheduleStoreFlush(delayMs = 1500) {
  storeDirty = true;
  if (storeSaveTimer) return;
  storeSaveTimer = setTimeout(() => {
    storeSaveTimer = null;
    try { flushStoreSync(); } catch {}
  }, delayMs);
  if (storeSaveTimer.unref) storeSaveTimer.unref();
}

for (const sig of ['SIGINT', 'SIGTERM', 'beforeExit']) {
  try { process.on(sig, () => { try { flushStoreSync(); } catch {} }); } catch {}
}

function loadStore() {
  ensureDirs();
  if (cachedStore) return cachedStore;
  if (fs.existsSync(STORE_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
      const def = defaultStore();
      cachedStore = {
        ...def,
        ...parsed,
        accounts: { ...def.accounts, ...(parsed.accounts || {}) },
        pixelsByAccount: { ...def.pixelsByAccount, ...(parsed.pixelsByAccount || {}) },
        valueRulesByAccount: { ...def.valueRulesByAccount, ...(parsed.valueRulesByAccount || {}) },
        adCopies: { ...def.adCopies, ...(parsed.adCopies || {}) },
        mtAdCopies: (parsed.mtAdCopies && typeof parsed.mtAdCopies === 'object') ? parsed.mtAdCopies : {},
        locations: (Array.isArray(parsed.locations) && parsed.locations.length) ? parsed.locations : def.locations,
        driveRoots: {
          AT: String((parsed.driveRoots && parsed.driveRoots.AT) || def.driveRoots.AT || '').trim(),
          MT: String((parsed.driveRoots && parsed.driveRoots.MT) || def.driveRoots.MT || '').trim()
        },
        baseGroups: Array.isArray(parsed.baseGroups) ? parsed.baseGroups : [],
        teamActivity: Array.isArray(parsed.teamActivity) ? parsed.teamActivity : []
      };
      syncLocationLanguages(cachedStore.locations);
      // Ensure all 8 official accounts are always preserved with binary Partnership (ON='always_on', OFF=false)
      for (const k of Object.keys(def.accounts)) {
        if (!cachedStore.accounts[k]) {
          cachedStore.accounts[k] = def.accounts[k];
        } else {
          cachedStore.accounts[k] = { ...def.accounts[k], ...cachedStore.accounts[k] };
        }
        const pRaw = cachedStore.accounts[k].partner;
        const isPartnerOn = (pRaw === true || /^(always_on|on|true|1)$/i.test(String(pRaw || '').trim()));
        cachedStore.accounts[k].partner = isPartnerOn ? 'always_on' : false;
        cachedStore.accounts[k].mtDestUrl = String(cachedStore.accounts[k].mtDestUrl || '').trim();
        cachedStore.accounts[k].driveOrder = String(cachedStore.accounts[k].driveOrder || '').toLowerCase() === 'desc' ? 'desc' : 'asc';
      }
      for (const k of Object.keys(cachedStore.accounts)) {
        if (!cachedStore.accounts[k]) continue;
        cachedStore.accounts[k].mtDestUrl = String(cachedStore.accounts[k].mtDestUrl || '').trim();
        cachedStore.accounts[k].driveOrder = String(cachedStore.accounts[k].driveOrder || '').toLowerCase() === 'desc' ? 'desc' : 'asc';
      }
      // Recover any campaign stuck in 'launching' if the server restarted mid-job
      if (Array.isArray(cachedStore.stagedQueue)) {
        let recovered = false;
        const recoveredLogs = [];
        cachedStore.stagedQueue.forEach(q => {
          if (q && q.status === 'launching') {
            q.status = 'warning';
            if (q.launchCheckpoint && q.launchCheckpoint.campaignId) {
              const done = Array.isArray(q.launchCheckpoint.completedAdsets) ? q.launchCheckpoint.completedAdsets.length : 0;
              const tot = q.launchCheckpoint.totalAdsets || (q.adsets ? q.adsets.length : 0);
              q.statusText = `Interrupted (${done}/${tot} Ad Sets · Ready to Continue)`;
              recoveredLogs.push({
                account: q.accountName || '',
                campaignName: q.campName || q.launchCheckpoint.campaignName || '',
                campaignId: q.launchCheckpoint.campaignId,
                stage: 'INTERRUPTED',
                status: 'warning',
                detail: `Server restarted mid-launch (${done}/${tot} Ad Sets completed${q.launchCheckpoint.activeAdset ? `; stopped during "${q.launchCheckpoint.activeAdset.asName}"` : ''}). Click Continue to resume.`
              });
            } else {
              q.statusText = 'Interrupted (check Ads Manager)';
              recoveredLogs.push({
                account: q.accountName || '',
                campaignName: q.campName || '',
                campaignId: '',
                stage: 'INTERRUPTED',
                status: 'warning',
                detail: 'Server restarted before campaign ID checkpoint was saved. Check Ads Manager or click Continue/Launch.'
              });
            }
            recovered = true;
          }
        });
        if (recovered) {
          saveStore(cachedStore);
          recoveredLogs.forEach(entry => appendLaunchLog(entry));
        }
      }
      cleanupStaleTmpFiles();
      if (pruneStoreBloat(cachedStore)) {
        saveStore(cachedStore, { defer: true });
      }
      return cachedStore;
    } catch (e) {
      cachedStore = defaultStore();
      saveStore(cachedStore);
      return cachedStore;
    }
  }
  cachedStore = defaultStore();
  saveStore(cachedStore);
  return cachedStore;
}

function saveStore(nextStore, opts = {}) {
  cachedStore = nextStore || cachedStore || defaultStore();
  if (opts && opts.defer) {
    scheduleStoreFlush(1500);
    return cachedStore;
  }
  if (storeSaveTimer) {
    clearTimeout(storeSaveTimer);
    storeSaveTimer = null;
  }
  storeDirty = false;
  syncLocationLanguages(cachedStore.locations);
  atomicWriteJson(STORE_PATH, cachedStore, { compact: true });
  return cachedStore;
}

function upsertQueueItem(item, ownerName = 'team') {
  const st = loadStore();
  st.stagedQueue = Array.isArray(st.stagedQueue) ? st.stagedQueue : [];
  const next = {
    ...item,
    owner: item.owner || ownerName,
    updatedBy: ownerName,
    updatedAt: new Date().toISOString()
  };
  const idx = st.stagedQueue.findIndex(q => q.uid === next.uid);
  if (idx >= 0) {
    st.stagedQueue[idx] = { ...st.stagedQueue[idx], ...next };
  } else {
    st.stagedQueue.unshift(next);
  }
  const saved = idx >= 0 ? st.stagedQueue[idx] : next;
  saveStore(st, { defer: true });
  return saved;
}

function upsertQueueItemsBatch(items, ownerName = 'team') {
  const st = loadStore();
  st.stagedQueue = Array.isArray(st.stagedQueue) ? st.stagedQueue : [];
  const nowIso = new Date().toISOString();
  const saved = [];
  for (const item of (Array.isArray(items) ? items : [])) {
    if (!item || !item.uid) continue;
    const next = {
      ...item,
      owner: item.owner || ownerName,
      updatedBy: ownerName,
      updatedAt: nowIso
    };
    const idx = st.stagedQueue.findIndex(q => q.uid === next.uid);
    if (idx >= 0) {
      st.stagedQueue[idx] = { ...st.stagedQueue[idx], ...next };
      saved.push(st.stagedQueue[idx]);
    } else {
      st.stagedQueue.unshift(next);
      saved.push(next);
    }
  }
  if (saved.length) saveStore(st, { defer: true });
  return saved;
}

function setQueueSelectionBatch(uids, selected) {
  const st = loadStore();
  st.stagedQueue = Array.isArray(st.stagedQueue) ? st.stagedQueue : [];
  const uidSet = new Set((Array.isArray(uids) ? uids : []).map(String));
  const changedUids = [];
  const flag = !!selected;
  for (const q of st.stagedQueue) {
    if (q && uidSet.has(String(q.uid)) && !!q.selected !== flag) {
      q.selected = flag;
      changedUids.push(String(q.uid));
    }
  }
  if (changedUids.length) saveStore(st, { defer: true });
  return changedUids;
}

function deleteQueueItem(uid) {
  const st = loadStore();
  st.stagedQueue = (st.stagedQueue || []).filter(q => q.uid !== uid);
  saveStore(st, { defer: true });
  return st.stagedQueue;
}

function clearCompletedQueueItems(ownerFilter = null) {
  const st = loadStore();
  st.stagedQueue = (st.stagedQueue || []).filter(q => {
    const s = String((q && q.status) || '').toLowerCase();
    if (s !== 'launched' && s !== 'published') return true;
    if (ownerFilter && q.owner && q.owner !== ownerFilter) return true;
    return false;
  });
  saveStore(st, { defer: true });
  return st.stagedQueue;
}

const LAUNCH_LOGS_PATH = path.join(DATA_DIR, 'launch-logs.json');

function loadLaunchLogs() {
  ensureDirs();
  if (!fs.existsSync(LAUNCH_LOGS_PATH)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(LAUNCH_LOGS_PATH, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function appendLaunchLog(entry) {
  const logs = loadLaunchLogs();
  const item = {
    id: `llog_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    at: new Date().toISOString(),
    ...entry
  };
  logs.unshift(item);
  if (logs.length > 250) logs.length = 250;
  atomicWriteJson(LAUNCH_LOGS_PATH, logs);
  try {
    // Lazy require: activity_log depends on this module
    const st = String(item.status || '').toLowerCase();
    require('./activity_log').appendActivity({
      cat: 'launch',
      at: item.at,
      user: item.user || item.owner || '',
      account: item.account,
      campaign: item.campaignName || '',
      adset: item.adsetName || '',
      target: item.adsetName || item.campaignName || '',
      targetId: item.adsetId || item.campaignId || '',
      action: item.stage || 'LAUNCH',
      status: st === 'error' || st === 'failed' ? 'FAILED' : (st === 'warning' ? 'WARNING' : 'SUCCESS'),
      detail: item.detail || '',
      error: item.error || ''
    });
  } catch {}
  return item;
}

function clearLaunchLogs() {
  atomicWriteJson(LAUNCH_LOGS_PATH, []);
  return [];
}

function updateQueueItemPatch(uid, patch, opts = {}) {
  const st = loadStore();
  st.stagedQueue = Array.isArray(st.stagedQueue) ? st.stagedQueue : [];
  const idx = st.stagedQueue.findIndex(q => q.uid === uid);
  if (idx < 0) return null;
  st.stagedQueue[idx] = {
    ...st.stagedQueue[idx],
    ...patch,
    updatedAt: new Date().toISOString()
  };
  saveStore(st, opts);
  return st.stagedQueue[idx];
}

function appendTeamActivity(entry) {
  const st = loadStore();
  st.teamActivity = Array.isArray(st.teamActivity) ? st.teamActivity : [];
  st.teamActivity.unshift({
    id: `act_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    at: new Date().toISOString(),
    ...entry
  });
  if (st.teamActivity.length > 150) st.teamActivity = st.teamActivity.slice(0, 150);
  saveStore(st);
  return st.teamActivity[0];
}

function getAccountPublicList() {
  const st = loadStore();
  return Object.keys(st.accounts).map(name => {
    const a = st.accounts[name];
    const pxCached = st.pixelsByAccount[name] || [];
    const mergedPx = [];
    const seen = new Set();
    pxCached.forEach(p => {
      const idMatch = String(p).match(/(\d{6,})/);
      const id = idMatch ? idMatch[1] : String(p);
      if (id && !seen.has(id)) {
        seen.add(id);
        mergedPx.push(p);
      }
    });
    if (a.pixel && !seen.has(a.pixel)) {
      mergedPx.unshift(`${a.pixel} - Active Pixel`);
    }

    const tok = String(a.token || '');
    const tokenPreview = tok.length > 14 ? `${tok.slice(0, 6)}...${tok.slice(-6)}` : (tok ? 'Configured' : '');
    const vrNames = ['None', ...Object.keys(st.valueRulesByAccount[name] || {})];

    return {
      name,
      id: a.id,
      page: a.page || '',
      ig: a.ig || '',
      pixel: a.pixel || '',
      availablePixels: mergedPx,
      destUrl: a.destUrl || DEFAULT_LINK,
      mtDestUrl: a.mtDestUrl || '',
      driveOrder: String(a.driveOrder || '').toLowerCase() === 'desc' ? 'desc' : 'asc',
      realConv: a.realConv || 'real purchase',
      partner: a.partner,
      partnerSponsor: a.partnerSponsor || DEFAULT_SPONSOR_PAGE,
      hasToken: !!tok,
      tokenPreview,
      valueRules: vrNames,
      metaName: getAccountDisplayMetaName(name, st),
      health: st.healthByAccount[name] || null
    };
  });
}

module.exports = {
  DATA_DIR,
  USING_EXTERNAL_VOLUME,
  UPLOADS_DIR,
  ensureDirs,
  atomicWriteJson,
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
  getAccountPublicList
};
