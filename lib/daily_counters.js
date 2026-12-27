'use strict';

const fs = require('fs');
const path = require('path');
const { DATA_DIR, atomicWriteJson, loadStore } = require('./store');
const { setMetaMutationHook } = require('./gateway');
const { fetchAllMeta, metaRequest, normalizeActId, runBoundedPool, resolveRealConversionsForAccount, sumRealActions } = require('./meta');
const { isShopifyConfigured, fetchShopifyAttribution } = require('./shopify');

const COUNTERS_PATH = path.join(DATA_DIR, 'daily-counters.json');
const LOG_DIR = path.join(DATA_DIR, 'activity-logs');
const PERM_DIR = path.join(LOG_DIR, 'permanent');
const MAX_DAYS_RETAINED = 90;

const ZERO_BUCKET = () => ({
  campsLaunched: 0,
  adsetsLaunched: 0,
  adsLaunched: 0,
  campsPaused: 0,
  adsetsPaused: 0,
  adsPaused: 0
});

const ZERO_AGE_BUCKET = () => ({ total: 0, d0: 0, d1: 0, d2: 0, d3: 0, d4: 0, d5p: 0 });
const ZERO_METRIC_CELL = () => ({ count: 0, spend: 0, sales: 0, cpt: null, shopifyUnits: 0, shopifyCpt: null });
const ZERO_METRIC_BUCKET = () => ({
  total: ZERO_METRIC_CELL(),
  d0: ZERO_METRIC_CELL(),
  d1: ZERO_METRIC_CELL(),
  d2: ZERO_METRIC_CELL(),
  d3: ZERO_METRIC_CELL(),
  d4: ZERO_METRIC_CELL(),
  d5p: ZERO_METRIC_CELL()
});
const VALID_AGE_INSIGHT_PRESETS = new Set(['today', 'yesterday', 'last_3d', 'last_7d', 'last_14d', 'last_30d', 'this_month']);

function addMetricCell(bucket, ageKey, spend, sales, shopifyUnits = 0) {
  for (const k of ['total', ageKey]) {
    const c = bucket[k];
    if (!c) continue;
    c.count += 1;
    c.spend += Number(spend) || 0;
    c.sales += Number(sales) || 0;
    c.shopifyUnits += Number(shopifyUnits) || 0;
  }
}

function finalizeMetricBucket(bucket) {
  for (const c of Object.values(bucket)) {
    c.spend = Math.round((Number(c.spend) || 0) * 100) / 100;
    c.sales = Math.round((Number(c.sales) || 0) * 100) / 100;
    c.shopifyUnits = Math.round((Number(c.shopifyUnits) || 0) * 100) / 100;
    c.cpt = c.sales > 0 ? Math.round(c.spend / c.sales) : null;
    c.shopifyCpt = c.shopifyUnits > 0 ? Math.round(c.spend / c.shopifyUnits) : null;
  }
  return bucket;
}

let counterStore = null; // { monthsSeeded: {}, days: { [YYYY-MM-DD]: { seededAt, seededFromLogs, accounts: {} } } }
let dirty = false;
let flushTimer = null;
let broadcastFn = () => {};
let broadcastTimer = null;

// In-memory dedup for today's live pause/rollback events
const createdEntitiesToday = new Map(); // id -> { date, account, entity: 'campaign'|'adset'|'ad' }
const pausedKeysToday = new Set();      // date|acct|entity|id
const ageCache = new Map();             // cacheKey -> { ts, data }
const cohortCache = new Map();          // cacheKey -> { ts, data }
const activeCountsCache = new Map();    // cacheKey -> { ts, data }
const inFlightAge = new Map();          // cacheKey -> Promise
const inFlightCohort = new Map();       // cacheKey -> Promise
const inFlightActiveCounts = new Map(); // cacheKey -> Promise
const LIVE_CACHE_TTL_MS = 5 * 60 * 1000;
const AGE_CACHE_PATH = path.join(DATA_DIR, 'age-breakdown-cache.json');
const COHORT_CACHE_PATH = path.join(DATA_DIR, 'age-cohort-cache.json');
const ACTIVE_COUNTS_CACHE_PATH = path.join(DATA_DIR, 'active-counts-cache.json');
const COHORT_AGE_KEYS = ['d0', 'd1', 'd2', 'd3', 'd4p'];

function loadMapCacheDisk(filePath, targetMap) {
  try {
    if (!fs.existsSync(filePath)) return;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (raw && typeof raw === 'object') {
      for (const [k, v] of Object.entries(raw)) {
        if (v && v.ts && v.data) targetMap.set(k, v);
      }
    }
  } catch {}
}

function saveMapCacheDisk(filePath, sourceMap, maxEntries = 8) {
  try {
    const entries = Array.from(sourceMap.entries())
      .sort((a, b) => (b[1].ts || 0) - (a[1].ts || 0))
      .slice(0, maxEntries);
    const obj = {};
    for (const [k, v] of entries) obj[k] = v;
    atomicWriteJson(filePath, obj);
  } catch {}
}

function getIstDateStr(dateInput = new Date()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(d);
}

function addDaysIst(dateStr, deltaDays) {
  const base = new Date(`${dateStr}T12:00:00+05:30`);
  if (Number.isNaN(base.getTime())) return dateStr;
  base.setUTCDate(base.getUTCDate() + deltaDays);
  return getIstDateStr(base);
}

function diffIstDays(todayStr, createdStr) {
  if (!todayStr || !createdStr) return 0;
  const a = Date.parse(`${todayStr}T00:00:00Z`);
  const b = Date.parse(`${createdStr}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.round((a - b) / 86400000));
}

function ageBucketKey(days) {
  if (days <= 0) return 'd0';
  if (days === 1) return 'd1';
  if (days === 2) return 'd2';
  if (days === 3) return 'd3';
  if (days === 4) return 'd4';
  return 'd5p';
}

function setDailyCountersBroadcaster(fn) {
  broadcastFn = typeof fn === 'function' ? fn : () => {};
}

function loadCountersDisk() {
  if (counterStore) return counterStore;
  let parsed = null;
  try {
    if (fs.existsSync(COUNTERS_PATH)) {
      parsed = JSON.parse(fs.readFileSync(COUNTERS_PATH, 'utf8'));
    }
  } catch {}
  counterStore = (parsed && typeof parsed === 'object' && parsed.days && typeof parsed.days === 'object')
    ? { monthsSeeded: parsed.monthsSeeded || {}, days: parsed.days }
    : { monthsSeeded: {}, days: {} };
  return counterStore;
}

function scheduleSave() {
  dirty = true;
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    if (!dirty || !counterStore) return;
    dirty = false;
    try {
      const keys = Object.keys(counterStore.days).sort();
      if (keys.length > MAX_DAYS_RETAINED) {
        for (const k of keys.slice(0, keys.length - MAX_DAYS_RETAINED)) {
          delete counterStore.days[k];
        }
      }
      atomicWriteJson(COUNTERS_PATH, counterStore);
    } catch {}
  }, 1000);
  if (flushTimer.unref) flushTimer.unref();
}

function scheduleBroadcast() {
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    try {
      broadcastFn('daily_counters', getDailyCounters({ date: getIstDateStr() }));
    } catch {}
  }, 450);
  if (broadcastTimer.unref) broadcastTimer.unref();
}

function ensureBucket(dayRec, acctName) {
  const key = String(acctName || '').toUpperCase().trim();
  if (!key || key === 'GLOBAL') return null;
  if (!dayRec.accounts[key]) dayRec.accounts[key] = ZERO_BUCKET();
  return dayRec.accounts[key];
}

function parseCsvLine(line) {
  const cells = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cells.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells;
}

function applyLogItemToAccounts(it, bucketFor, launchedCampsSeen) {
  if (!it || it.kind === 'line' || it.dryRun || it.status === 'FAILED' || it.status === 'DRY RUN') return;
  const b = bucketFor(it.account);
  if (!b) return;

  const act = String(it.action || '').toUpperCase();
  const msg = String(it.msg || '');
  const det = String(it.detail || '');
  const chg = String(it.change || '');
  const cat = String(it.cat || '').toLowerCase();

  if (act === 'CAMPAIGN_DONE' || act === 'PIN_CAMPAIGN_CREATED') {
    const ck = `${it.account}|${it.targetId || it.campaign}`;
    if (!launchedCampsSeen.has(ck)) {
      launchedCampsSeen.add(ck);
      b.campsLaunched += 1;
    }
    return;
  }
  if (act === 'ADSET_DONE') {
    b.adsetsLaunched += 1;
    const m = det.match(/\((\d+)\s+ad\(s\)/i);
    if (m) b.adsLaunched += parseInt(m[1], 10) || 0;
    return;
  }
  if (act === 'TOP ADSETS PUSH') {
    const m = `${det} ${msg}`.match(/Pushed\s+(\d+)\s+Top Ad Set\(s\),\s+(\d+)\s+Ad\(s\)/i);
    if (m) {
      b.adsetsLaunched += parseInt(m[1], 10) || 0;
      b.adsLaunched += parseInt(m[2], 10) || 0;
    }
    return;
  }
  if (act === 'TOP ADS NEW ADSET') {
    b.adsetsLaunched += 1;
    const m = `${det} ${msg}`.match(/\((\d+)\s+top ads/i);
    if (m) b.adsLaunched += parseInt(m[1], 10) || 0;
    return;
  }
  if (act === 'TOP-UP PUSH' || act === 'TOP ADS PUSH') {
    const m = `${det} ${msg}`.match(/(?:Created|Pushed)\s+(\d+)\s+(?:best missing\s+)?ad\(s\)/i);
    if (m) b.adsLaunched += parseInt(m[1], 10) || 0;
    return;
  }
  if (act.includes('DUPLICATE') && act.includes('CAMPAIGN')) {
    b.campsLaunched += 1;
    return;
  }
  if (act.includes('DUPLICATE') && act.includes('ADSET')) {
    b.adsetsLaunched += 1;
    return;
  }
  if (act.includes('RELAUNCH') && /New Root|live\s*\(/i.test(`${det} ${msg}`)) {
    b.adsetsLaunched += 1;
    const m = `${det} ${msg}`.match(/(\d+)\/\d+\s+ads/i);
    if (m) b.adsLaunched += parseInt(m[1], 10) || 0;
    return;
  }

  // Pauses
  if (act === 'TRIM PAUSE AD' || act === 'PAUSE ZERO-SPEND') {
    b.adsPaused += 1;
    return;
  }
  if (act === 'PAUSE SIMILAR ADSET') {
    b.adsetsPaused += 1;
    return;
  }
  if (act === 'PAUSE' && (cat.includes('rules') || /Pause \/ Unpause Rules/i.test(msg))) {
    b.adsetsPaused += 1;
    return;
  }
  if (act.includes('(CAMPAIGNS)') && /PAUSED/i.test(chg)) {
    b.campsPaused += 1;
    return;
  }
  if (act.includes('(ADSETS)') && /PAUSED/i.test(chg)) {
    b.adsetsPaused += 1;
    return;
  }
  if (act.includes('(ADS)') && /PAUSED/i.test(chg)) {
    b.adsPaused += 1;
    return;
  }
  if (act === 'STOP' || (act.includes('PAUSE') && /adset/i.test(`${act} ${det} ${msg}`))) {
    b.adsetsPaused += 1;
  }
}

/**
 * Single-pass reader over activity-logs/*.json + permanent/logs-YYYY-MM.csv for an entire month.
 * Fast (~150ms even for 125k+ CSV lines) and seeds every date in that month at once.
 */
function aggregateMonthFromLogs(ym, opts = {}) {
  const onlyDate = (opts && opts.onlyDate) ? String(opts.onlyDate) : '';
  const skipCsv = !!(opts && opts.skipCsv);
  const byDate = new Map(); // dateStr -> { [acct]: bucket }
  const seenSigsByDate = new Map();
  const launchedCampsByDate = new Map();

  const getCtx = (d) => {
    if (!byDate.has(d)) byDate.set(d, {});
    if (!seenSigsByDate.has(d)) seenSigsByDate.set(d, new Set());
    if (!launchedCampsByDate.has(d)) launchedCampsByDate.set(d, new Set());
    const accounts = byDate.get(d);
    const bucketFor = acct => {
      const k = String(acct || '').toUpperCase().trim();
      if (!k || k === 'GLOBAL') return null;
      if (!accounts[k]) accounts[k] = ZERO_BUCKET();
      return accounts[k];
    };
    return { sigs: seenSigsByDate.get(d), camps: launchedCampsByDate.get(d), bucketFor };
  };

  // 1) Read activity-logs/*.json (recent 5000 per category)
  try {
    if (fs.existsSync(LOG_DIR)) {
      for (const f of fs.readdirSync(LOG_DIR)) {
        if (!f.endsWith('.json') || f === 'errors.json') continue;
        try {
          const arr = JSON.parse(fs.readFileSync(path.join(LOG_DIR, f), 'utf8'));
          if (!Array.isArray(arr)) continue;
          for (const it of arr) {
            if (!it || !it.at || it.kind === 'line') continue;
            const d = getIstDateStr(it.at);
            if (!d || !d.startsWith(ym)) continue;
            if (onlyDate && d !== onlyDate) continue;
            const ctx = getCtx(d);
            const sig = `${it.at}|${String(it.account || '').toUpperCase()}|${it.action}|${it.targetId || it.target || it.campaign}`;
            if (ctx.sigs.has(sig)) continue;
            ctx.sigs.add(sig);
            applyLogItemToAccounts(it, ctx.bucketFor, ctx.camps);
          }
        } catch {}
      }
    }
  } catch {}

  // 2) Single linear pass over permanent CSV for this month (skipped when month history is already seeded)
  try {
    const csvFile = path.join(PERM_DIR, `logs-${ym}.csv`);
    if (!skipCsv && fs.existsSync(csvFile)) {
      const txt = fs.readFileSync(csvFile, 'utf8').replace(/^\uFEFF/, '');
      const lines = txt.split(/\r?\n/);
      if (lines.length > 1) {
        const hdr = parseCsvLine(lines[0]).map(h => h.trim().toLowerCase());
        const idxAt = hdr.findIndex(h => h.includes('time (utc'));
        const idxCat = hdr.findIndex(h => h === 'log');
        const idxStatus = hdr.findIndex(h => h === 'status');
        const idxDry = hdr.findIndex(h => h === 'dry run');
        const idxAcct = hdr.findIndex(h => h === 'account');
        const idxCamp = hdr.findIndex(h => h === 'campaign');
        const idxTgt = hdr.findIndex(h => h === 'target');
        const idxTgtId = hdr.findIndex(h => h === 'target id');
        const idxAct = hdr.findIndex(h => h === 'action');
        const idxChg = hdr.findIndex(h => h === 'change');
        const idxDet = hdr.findIndex(h => h === 'detail / reason');
        const idxMsg = hdr.findIndex(h => h === 'message');

        for (let i = 1; i < lines.length; i++) {
          const line = lines[i];
          if (!line) continue;
          const c = parseCsvLine(line);
          const act = c[idxAct] || '';
          if (!act) continue; // skip stream lines fast
          const dry = String(c[idxDry] || '').toUpperCase() === 'YES';
          const status = String(c[idxStatus] || '').toUpperCase();
          if (dry || status === 'FAILED' || status === 'DRY RUN') continue;
          const at = c[idxAt] || '';
          const d = at ? getIstDateStr(at) : '';
          if (!d || !d.startsWith(ym)) continue;
          const acct = String(c[idxAcct] || '').toUpperCase().trim();
          const tgtId = c[idxTgtId] || '';
          const tgt = c[idxTgt] || '';
          const camp = c[idxCamp] || '';
          const ctx = getCtx(d);
          const sig = `${at}|${acct}|${act}|${tgtId || tgt || camp}`;
          if (ctx.sigs.has(sig)) continue;
          ctx.sigs.add(sig);
          applyLogItemToAccounts({
            at,
            cat: String(c[idxCat] || '').toLowerCase(),
            kind: 'event',
            status,
            dryRun: false,
            account: acct,
            campaign: camp,
            target: tgt,
            targetId: tgtId,
            action: act,
            change: c[idxChg] || '',
            detail: c[idxDet] || '',
            msg: c[idxMsg] || ''
          }, ctx.bucketFor, ctx.camps);
        }
      }
    }
  } catch {}

  return byDate;
}

function seedMonthIntoStore(ym, forceRefresh = false) {
  const store = loadCountersDisk();
  const today = getIstDateStr();
  if (!forceRefresh && store.monthsSeeded[ym]) {
    if (ym !== today.slice(0, 7)) return;
    if (store.days[today] && store.days[today].seededFromLogs) return;
  }
  const byDate = aggregateMonthFromLogs(ym, (!forceRefresh && store.monthsSeeded[ym]) ? { onlyDate: today, skipCsv: true } : {});
  for (const [dStr, accts] of byDate.entries()) {
    if (dStr < today) {
      if (forceRefresh || !store.days[dStr] || !store.days[dStr].seededFromLogs) {
        const existing = store.days[dStr] || { accounts: {} };
        if (forceRefresh) existing.accounts = {};
        for (const [acct, vals] of Object.entries(accts)) {
          const b = ensureBucket(existing, acct);
          if (!b) continue;
          for (const k of Object.keys(ZERO_BUCKET())) {
            b[k] = forceRefresh ? (vals[k] || 0) : Math.max(b[k] || 0, vals[k] || 0);
          }
        }
        existing.seededFromLogs = true;
        existing.seededAt = existing.seededAt || new Date().toISOString();
        store.days[dStr] = existing;
      }
    } else if (dStr === today) {
      const existing = store.days[today] || { accounts: {} };
      if (forceRefresh || !existing.seededFromLogs) {
        for (const [acct, vals] of Object.entries(accts)) {
          const b = ensureBucket(existing, acct);
          if (!b) continue;
          for (const k of Object.keys(ZERO_BUCKET())) {
            b[k] = Math.max(b[k] || 0, vals[k] || 0);
          }
        }
        existing.seededFromLogs = true;
        existing.seededAt = existing.seededAt || new Date().toISOString();
        store.days[today] = existing;
      }
    }
  }
  store.monthsSeeded[ym] = new Date().toISOString();
  scheduleSave();
}

function ensureDayRecord(dateStr, forceRefresh = false) {
  const store = loadCountersDisk();
  const ym = dateStr.slice(0, 7);
  if (forceRefresh || !store.days[dateStr] || (!store.days[dateStr].seededFromLogs && !store.monthsSeeded[ym])) {
    seedMonthIntoStore(ym, forceRefresh);
  }
  if (!store.days[dateStr]) {
    store.days[dateStr] = {
      seededFromLogs: true,
      seededAt: new Date().toISOString(),
      accounts: {}
    };
    scheduleSave();
  }
  return store.days[dateStr];
}

function extractEntityIdFromPath(pathOrUrl) {
  const s = String(pathOrUrl || '').split('?')[0].trim();
  const m = s.match(/\/([0-9]{6,30})$/);
  return m ? m[1] : '';
}

function recordMetaMutation({ account = '', pathOrUrl = '', method = 'GET', bodyObj = null, res = null, entityType = '', entityId = '', rollback = false } = {}) {
  const m = String(method || 'GET').toUpperCase();
  const acctKey = String(account || '').toUpperCase().trim();
  if (!acctKey || acctKey === 'GLOBAL' || !res || res.error) return;

  const cleanPath = String(pathOrUrl || '').split('?')[0].trim();
  const today = getIstDateStr();
  const dayRec = ensureDayRecord(today);
  const bucket = ensureBucket(dayRec, acctKey);
  if (!bucket) return;

  let changed = false;

  if (m === 'POST' && res.id) {
    if (/\/(?:act_)?[^/]+\/campaigns$/i.test(cleanPath)) {
      bucket.campsLaunched += 1;
      createdEntitiesToday.set(String(res.id), { date: today, account: acctKey, entity: 'campaign' });
      changed = true;
    } else if (/\/(?:act_)?[^/]+\/adsets$/i.test(cleanPath)) {
      bucket.adsetsLaunched += 1;
      createdEntitiesToday.set(String(res.id), { date: today, account: acctKey, entity: 'adset' });
      changed = true;
    } else if (/\/(?:act_)?[^/]+\/ads$/i.test(cleanPath)) {
      bucket.adsLaunched += 1;
      createdEntitiesToday.set(String(res.id), { date: today, account: acctKey, entity: 'ad' });
      changed = true;
    }
  } else if (m === 'DELETE' && rollback && res.success) {
    const id = String(entityId || extractEntityIdFromPath(cleanPath));
    const created = id ? createdEntitiesToday.get(id) : null;
    if (created && created.date === today) {
      const targetBucket = ensureBucket(dayRec, created.account);
      if (targetBucket) {
        if (created.entity === 'campaign' && targetBucket.campsLaunched > 0) {
          targetBucket.campsLaunched -= 1;
          changed = true;
        } else if (created.entity === 'adset' && targetBucket.adsetsLaunched > 0) {
          targetBucket.adsetsLaunched -= 1;
          changed = true;
        }
      }
      createdEntitiesToday.delete(id);
    }
  } else if (m === 'POST' && bodyObj && String(bodyObj.status || '').toUpperCase() === 'PAUSED' && entityType) {
    const id = String(entityId || extractEntityIdFromPath(cleanPath));
    const dedupKey = `${today}|${acctKey}|${entityType}|${id}`;
    if (!id || !pausedKeysToday.has(dedupKey)) {
      if (id) pausedKeysToday.add(dedupKey);
      if (entityType === 'campaign') { bucket.campsPaused += 1; changed = true; }
      else if (entityType === 'adset') { bucket.adsetsPaused += 1; changed = true; }
      else if (entityType === 'ad') { bucket.adsPaused += 1; changed = true; }
    }
  }

  if (changed) {
    scheduleSave();
    scheduleBroadcast();
  }
}

function sumBuckets(byAccount, filterAcct = 'ALL') {
  const tot = ZERO_BUCKET();
  const raw = String(filterAcct || 'ALL').toUpperCase().trim();
  const list = raw.split(/[,;\s+]+/).filter(Boolean);
  const wantAll = !list.length || list.includes('ALL');
  const wantSet = wantAll ? null : new Set(list);
  for (const [acct, vals] of Object.entries(byAccount || {})) {
    if (wantSet && !wantSet.has(acct.toUpperCase())) continue;
    for (const k of Object.keys(tot)) tot[k] += (Number(vals[k]) || 0);
  }
  return tot;
}

function sortAccountNames(names) {
  const rank = n => {
    const m = String(n).match(/^(MA|FA)(\d+)$/i);
    if (!m) return 9999;
    return (m[1].toUpperCase() === 'MA' ? 0 : 100) + parseInt(m[2], 10);
  };
  return Array.from(new Set(names)).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

function getOrderedAccountList(byAccount) {
  const st = loadStore();
  const storeAccts = Object.keys(st.accounts || {}).map(k => k.toUpperCase());
  const allNames = sortAccountNames([...storeAccts, ...Object.keys(byAccount || {})]);
  const out = {};
  for (const name of allNames) {
    out[name] = { ...ZERO_BUCKET(), ...(byAccount[name] || {}) };
  }
  return out;
}

function getDailyCounters({ date = '', account = 'ALL', refresh = false } = {}) {
  const today = getIstDateStr();
  const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '').trim()) ? String(date).trim() : today;
  const dayRec = ensureDayRecord(targetDate, refresh);
  const byAccount = getOrderedAccountList(dayRec.accounts);
  const totals = sumBuckets(byAccount, account);

  const recentDays = [];
  for (let i = 0; i < 7; i++) {
    const dStr = addDaysIst(today, -i);
    const rec = ensureDayRecord(dStr, false);
    recentDays.push({
      date: dStr,
      ...sumBuckets(rec.accounts, account)
    });
  }

  return {
    ok: true,
    date: targetDate,
    today,
    yesterday: addDaysIst(today, -1),
    account: String(account || 'ALL').toUpperCase(),
    totals,
    byAccount,
    recentDays
  };
}

/**
 * Live Meta Campaign, Ad Set & Ad Age Breakdown (Today 0d, 1d Old, 2d Old, 3d Old, 4d Old, 5d+ Old in IST)
 * with Spend, Real Sales, CPT (and Shopify Units/CPT when connected) for the chosen date preset.
 */
async function fetchLiveAgeBreakdown({ accounts = 'ALL', includePaused = false, refresh = false, datePreset = 'today', since = '', until = '' } = {}) {
  const st = loadStore();
  const rawList = String(accounts || 'ALL').split(/[,;\s]+/).map(s => s.trim().toUpperCase()).filter(Boolean);
  const allNames = sortAccountNames(Object.keys(st.accounts || {}).map(k => k.toUpperCase()));
  const wantAccts = (!rawList.length || rawList.includes('ALL'))
    ? allNames.filter(n => st.accounts[n] && st.accounts[n].token && st.accounts[n].id)
    : rawList.filter(n => st.accounts[n] && st.accounts[n].token && st.accounts[n].id);

  const s = String(since || '').trim();
  const u = String(until || '').trim();
  const hasCustom = /^\d{4}-\d{2}-\d{2}$/.test(s) && /^\d{4}-\d{2}-\d{2}$/.test(u);
  const safePreset = VALID_AGE_INSIGHT_PRESETS.has(String(datePreset || '').trim()) ? String(datePreset).trim() : 'today';
  const rangeQs = hasCustom
    ? `time_range=${encodeURIComponent(JSON.stringify({ since: s, until: u }))}`
    : `date_preset=${encodeURIComponent(safePreset)}`;

  const cacheKey = `${wantAccts.join(',')}|${includePaused ? '1' : '0'}|${hasCustom ? `${s}..${u}` : safePreset}`;
  const cached = ageCache.get(cacheKey);
  if (!refresh && cached && (Date.now() - cached.ts) < LIVE_CACHE_TTL_MS) {
    return { ...cached.data, cached: true };
  }
  if (!refresh && inFlightAge.has(cacheKey)) {
    return inFlightAge.get(cacheKey);
  }

  const runAgeScan = (async () => {

  const today = getIstDateStr();
  const effStatuses = includePaused ? ['ACTIVE', 'PAUSED'] : ['ACTIVE'];
  const statusFilter = encodeURIComponent(JSON.stringify(effStatuses));
  const childStatusFilter = encodeURIComponent(JSON.stringify(includePaused ? ['ACTIVE', 'PAUSED', 'CAMPAIGN_PAUSED', 'ADSET_PAUSED'] : ['ACTIVE']));

  const summary = {
    campaigns: ZERO_AGE_BUCKET(),
    adsets: ZERO_AGE_BUCKET(),
    ads: ZERO_AGE_BUCKET(),
    activeOnly: { campaigns: 0, adsets: 0, ads: 0 },
    metrics: {
      campaigns: ZERO_METRIC_BUCKET(),
      adsets: ZERO_METRIC_BUCKET(),
      ads: ZERO_METRIC_BUCKET()
    }
  };
  const byAccount = {};
  for (const name of wantAccts) {
    byAccount[name] = {
      campaigns: ZERO_AGE_BUCKET(),
      adsets: ZERO_AGE_BUCKET(),
      ads: ZERO_AGE_BUCKET(),
      activeOnly: { campaigns: 0, adsets: 0, ads: 0 },
      metrics: {
        campaigns: ZERO_METRIC_BUCKET(),
        adsets: ZERO_METRIC_BUCKET(),
        ads: ZERO_METRIC_BUCKET()
      }
    };
  }
  const campaignsOut = [];
  const errors = [];

  let shopifyData = null;
  const shopifyPromise = isShopifyConfigured()
    ? fetchShopifyAttribution({ datePreset: safePreset, since: s, until: u }).then(d => { shopifyData = d; return d; }).catch(() => null)
    : Promise.resolve(null);

  const acctObjs = wantAccts.map(name => ({ ...st.accounts[name], name }));
  await Promise.all([
    shopifyPromise,
    runBoundedPool(acctObjs, 8, async (acct) => {
      const actId = normalizeActId(acct.id);
      try {
        const realConvs = await resolveRealConversionsForAccount(acct);
        const liveCamps = [];
        const liveAdsets = [];
        const liveAds = [];
        const campIns = new Map();
        const asIns = new Map();
        const adIns = new Map();

        const parseInsRow = (row, idField, map) => {
          if (!row || !row[idField]) return;
          const id = String(row[idField]);
          const spend = parseFloat(row.spend) || 0;
          const sales = sumRealActions(row.actions, realConvs);
          const prev = map.get(id) || { spend: 0, sales: 0 };
          prev.spend += spend;
          prev.sales += sales;
          map.set(id, prev);
        };

        const campFilterQs = `filtering=${encodeURIComponent(JSON.stringify([{ field: 'campaign.effective_status', operator: 'IN', value: effStatuses }]))}`;
        const fetchInsSafe = async (level, idField, map) => {
          const buildUrl = lim => `/${actId}/insights?level=${level}&fields=${idField},spend,actions&${rangeQs}&${campFilterQs}&limit=${lim}`;
          try {
            await fetchAllMeta(buildUrl(150), acct.token, r => parseInsRow(r, idField, map), { accountName: acct.name });
          } catch (e) {
            if (/reduce the amount of data/i.test(e.message || '')) {
              map.clear();
              await fetchAllMeta(buildUrl(50), acct.token, r => parseInsRow(r, idField, map), { accountName: acct.name });
            } else {
              throw e;
            }
          }
        };

        const fetchListSafe = async (hiUrl, loUrl, arr) => {
          try {
            await fetchAllMeta(hiUrl, acct.token, r => arr.push(r), { accountName: acct.name });
          } catch (e) {
            if (/reduce the amount of data/i.test(e.message || '')) {
              arr.length = 0;
              await fetchAllMeta(loUrl, acct.token, r => arr.push(r), { accountName: acct.name });
            } else {
              throw e;
            }
          }
        };

        await Promise.all([
          fetchListSafe(
            `/${actId}/campaigns?fields=id,name,status,effective_status,created_time&effective_status=${statusFilter}&limit=500`,
            `/${actId}/campaigns?fields=id,name,status,effective_status,created_time&effective_status=${statusFilter}&limit=150`,
            liveCamps
          ),
          fetchListSafe(
            `/${actId}/adsets?fields=id,name,campaign_id,status,effective_status,created_time&effective_status=${childStatusFilter}&limit=500`,
            `/${actId}/adsets?fields=id,name,campaign_id,status,effective_status,created_time&effective_status=${childStatusFilter}&limit=200`,
            liveAdsets
          ),
          fetchListSafe(
            `/${actId}/ads?fields=id,name,adset_id,campaign_id,status,effective_status,created_time&effective_status=${childStatusFilter}&limit=500`,
            `/${actId}/ads?fields=id,name,adset_id,campaign_id,status,effective_status,created_time&effective_status=${childStatusFilter}&limit=150`,
            liveAds
          ),
          fetchInsSafe('campaign', 'campaign_id', campIns),
          fetchInsSafe('adset', 'adset_id', asIns),
          fetchInsSafe('ad', 'ad_id', adIns)
        ]);

        const asByCamp = new Map();
        for (const as of liveAdsets) {
          if (!asByCamp.has(as.campaign_id)) asByCamp.set(as.campaign_id, []);
          asByCamp.get(as.campaign_id).push(as);
        }

        const adsByAs = new Map();
        const adsByCamp = new Map();
        for (const ad of liveAds) {
          if (ad.adset_id) {
            if (!adsByAs.has(ad.adset_id)) adsByAs.set(ad.adset_id, []);
            adsByAs.get(ad.adset_id).push(ad);
          }
          if (ad.campaign_id) {
            if (!adsByCamp.has(ad.campaign_id)) adsByCamp.set(ad.campaign_id, []);
            adsByCamp.get(ad.campaign_id).push(ad);
          }
        }

        const acctSummary = byAccount[acct.name];
        const shopActive = !!(shopifyData && shopifyData.configured);
        const isEffActive = x => String(x && x.effective_status || '').toUpperCase() === 'ACTIVE';
        const activeCampsHere = liveCamps.filter(isEffActive).length;
        const activeAdsetsHere = liveAdsets.filter(isEffActive).length;
        const activeAdsHere = liveAds.filter(isEffActive).length;
        acctSummary.activeOnly = { campaigns: activeCampsHere, adsets: activeAdsetsHere, ads: activeAdsHere };
        summary.activeOnly.campaigns += activeCampsHere;
        summary.activeOnly.adsets += activeAdsetsHere;
        summary.activeOnly.ads += activeAdsHere;

        for (const c of liveCamps) {
          const cDate = getIstDateStr(c.created_time);
          const cAge = diffIstDays(today, cDate);
          const cKey = ageBucketKey(cAge);
          const cStat = campIns.get(String(c.id)) || { spend: 0, sales: 0 };
          const cShop = shopActive
            ? (shopifyData.byCampaign.get(String(c.id)) || (c.name ? shopifyData.byCampaignLower.get(String(c.name).trim().toLowerCase()) : null))
            : null;
          const cShopUnits = cShop ? (Number(cShop.units) || 0) : 0;

          summary.campaigns.total++;
          summary.campaigns[cKey]++;
          acctSummary.campaigns.total++;
          acctSummary.campaigns[cKey]++;
          addMetricCell(summary.metrics.campaigns, cKey, cStat.spend, cStat.sales, cShopUnits);
          addMetricCell(acctSummary.metrics.campaigns, cKey, cStat.spend, cStat.sales, cShopUnits);

          const campAsCounts = ZERO_AGE_BUCKET();
          const campAdCounts = ZERO_AGE_BUCKET();
          const childSets = (asByCamp.get(c.id) || []).map(as => {
            const aDate = getIstDateStr(as.created_time);
            const aAge = diffIstDays(today, aDate);
            const aKey = ageBucketKey(aAge);
            const aStat = asIns.get(String(as.id)) || { spend: 0, sales: 0 };
            const aShop = shopActive ? shopifyData.byAdset.get(String(as.id)) : null;
            const aShopUnits = aShop ? (Number(aShop.units) || 0) : 0;

            summary.adsets.total++;
            summary.adsets[aKey]++;
            acctSummary.adsets.total++;
            acctSummary.adsets[aKey]++;
            campAsCounts.total++;
            campAsCounts[aKey]++;
            addMetricCell(summary.metrics.adsets, aKey, aStat.spend, aStat.sales, aShopUnits);
            addMetricCell(acctSummary.metrics.adsets, aKey, aStat.spend, aStat.sales, aShopUnits);

            const asAds = adsByAs.get(as.id) || [];
            let asTodayAdsCount = 0;
            let asTodayAdsSpend = 0;
            let asTodayAdsSales = 0;
            for (const ad of asAds) {
              const adDate = getIstDateStr(ad.created_time);
              const adAge = diffIstDays(today, adDate);
              const adKey = ageBucketKey(adAge);
              const adStat = adIns.get(String(ad.id)) || { spend: 0, sales: 0 };
              if (adKey === 'd0') {
                asTodayAdsCount++;
                asTodayAdsSpend += adStat.spend;
                asTodayAdsSales += adStat.sales;
              }
            }

            const aSpend = Math.round(aStat.spend * 100) / 100;
            const aSales = Math.round(aStat.sales * 100) / 100;
            return {
              id: String(as.id),
              name: String(as.name || ''),
              status: String(as.effective_status || as.status || ''),
              createdTime: as.created_time || '',
              createdIstDate: aDate,
              ageDays: aAge,
              ageBucket: aKey,
              spend: aSpend,
              sales: aSales,
              cpt: aSales > 0 ? Math.round(aSpend / aSales) : null,
              shopifyUnits: Math.round(aShopUnits * 100) / 100,
              shopifyCpt: aShopUnits > 0 ? Math.round(aSpend / aShopUnits) : null,
              adsCount: asAds.length,
              todayAdsCount: asTodayAdsCount,
              todayAdsSpend: Math.round(asTodayAdsSpend * 100) / 100,
              todayAdsSales: Math.round(asTodayAdsSales * 100) / 100
            };
          });
          childSets.sort((a, b) => a.ageDays - b.ageDays || a.name.localeCompare(b.name));

          const campAds = adsByCamp.get(c.id) || [];
          for (const ad of campAds) {
            const adDate = getIstDateStr(ad.created_time);
            const adAge = diffIstDays(today, adDate);
            const adKey = ageBucketKey(adAge);
            const adStat = adIns.get(String(ad.id)) || { spend: 0, sales: 0 };
            const adShop = shopActive ? shopifyData.byAd.get(String(ad.id)) : null;
            const adShopUnits = adShop ? (Number(adShop.units) || 0) : 0;

            summary.ads.total++;
            summary.ads[adKey]++;
            acctSummary.ads.total++;
            acctSummary.ads[adKey]++;
            campAdCounts.total++;
            campAdCounts[adKey]++;
            addMetricCell(summary.metrics.ads, adKey, adStat.spend, adStat.sales, adShopUnits);
            addMetricCell(acctSummary.metrics.ads, adKey, adStat.spend, adStat.sales, adShopUnits);
          }

          const cSpend = Math.round(cStat.spend * 100) / 100;
          const cSales = Math.round(cStat.sales * 100) / 100;
          campaignsOut.push({
            account: acct.name,
            campaignId: String(c.id),
            campaignName: String(c.name || ''),
            status: String(c.effective_status || c.status || ''),
            createdTime: c.created_time || '',
            createdIstDate: cDate,
            ageDays: cAge,
            ageBucket: cKey,
            spend: cSpend,
            sales: cSales,
            cpt: cSales > 0 ? Math.round(cSpend / cSales) : null,
            shopifyUnits: Math.round(cShopUnits * 100) / 100,
            shopifyCpt: cShopUnits > 0 ? Math.round(cSpend / cShopUnits) : null,
            adsetCounts: campAsCounts,
            adCounts: campAdCounts,
            adsets: childSets
          });
        }
      } catch (err) {
        errors.push(`${acct.name}: ${err.message}`);
      }
    })
  ]);

  finalizeMetricBucket(summary.metrics.campaigns);
  finalizeMetricBucket(summary.metrics.adsets);
  finalizeMetricBucket(summary.metrics.ads);
  for (const acctSum of Object.values(byAccount)) {
    finalizeMetricBucket(acctSum.metrics.campaigns);
    finalizeMetricBucket(acctSum.metrics.adsets);
    finalizeMetricBucket(acctSum.metrics.ads);
  }

  campaignsOut.sort((a, b) => a.ageDays - b.ageDays || a.account.localeCompare(b.account) || a.campaignName.localeCompare(b.campaignName));

  const payload = {
    ok: true,
    today,
    datePreset: hasCustom ? 'custom' : safePreset,
    since: hasCustom ? s : '',
    until: hasCustom ? u : '',
    shopifyConfigured: !!(shopifyData && shopifyData.configured),
    fetchedAt: new Date().toISOString(),
    includePaused: !!includePaused,
    accounts: wantAccts,
    summary,
    byAccount,
    campaigns: campaignsOut,
    errors
  };
  ageCache.set(cacheKey, { ts: Date.now(), data: payload });
  saveMapCacheDisk(AGE_CACHE_PATH, ageCache, 6);
  // Sync fast active delivery counts cache when all accounts were scanned cleanly
  if ((!rawList.length || rawList.includes('ALL')) && errors.length === 0) {
    const activeByAcct = {};
    for (const n of wantAccts) {
      activeByAcct[n] = { ...(byAccount[n]?.activeOnly || { campaigns: 0, adsets: 0, ads: 0 }), error: '' };
    }
    activeCountsCache.set('ALL', {
      ts: Date.now(),
      data: {
        ok: true,
        fetchedAt: payload.fetchedAt,
        accounts: wantAccts,
        totals: { ...summary.activeOnly },
        byAccount: activeByAcct,
        errors: []
      }
    });
    saveMapCacheDisk(ACTIVE_COUNTS_CACHE_PATH, activeCountsCache, 4);
  }
  return payload;
  })().finally(() => {
    inFlightAge.delete(cacheKey);
  });
  inFlightAge.set(cacheKey, runAgeScan);
  return runAgeScan;
}

/**
 * Lightweight live Meta count of entities whose delivery status (`effective_status`) is strictly `ACTIVE`
 * per account (Campaigns, Ad Sets, Ads) across all configured accounts using `summary=total_count&limit=1`.
 */
async function fetchActiveDeliveryCounts({ accounts = 'ALL', refresh = false } = {}) {
  const st = loadStore();
  const rawList = String(accounts || 'ALL').split(/[,;\s]+/).map(s => s.trim().toUpperCase()).filter(Boolean);
  const allNames = sortAccountNames(Object.keys(st.accounts || {}).map(k => k.toUpperCase()));
  const wantAccts = (!rawList.length || rawList.includes('ALL'))
    ? allNames.filter(n => st.accounts[n] && st.accounts[n].token && st.accounts[n].id)
    : rawList.filter(n => st.accounts[n] && st.accounts[n].token && st.accounts[n].id);

  const cacheKey = wantAccts.join(',') || 'ALL';
  const cached = activeCountsCache.get(cacheKey);
  if (!refresh && cached && (Date.now() - cached.ts) < LIVE_CACHE_TTL_MS) {
    return { ...cached.data, cached: true };
  }
  if (!refresh && inFlightActiveCounts.has(cacheKey)) {
    return inFlightActiveCounts.get(cacheKey);
  }

  const runActiveScan = (async () => {
  const activeFilter = encodeURIComponent(JSON.stringify(['ACTIVE']));
  const totals = { campaigns: 0, adsets: 0, ads: 0 };
  const byAccount = {};
  for (const name of wantAccts) {
    byAccount[name] = { campaigns: 0, adsets: 0, ads: 0, error: '' };
  }
  const errors = [];

  const acctObjs = wantAccts.map(name => ({ ...st.accounts[name], name }));
  await runBoundedPool(acctObjs, 8, async (acct) => {
    const actId = normalizeActId(acct.id);
    const fetchFastCount = async (entityPath) => {
      const res = await metaRequest(
        `/${actId}/${entityPath}?fields=id&effective_status=${activeFilter}&summary=total_count&limit=1`,
        'GET',
        null,
        acct.token,
        2,
        { accountName: acct.name }
      );
      if (res && res.summary && Number.isFinite(Number(res.summary.total_count))) {
        return Number(res.summary.total_count);
      }
      let cnt = 0;
      await fetchAllMeta(
        `/${actId}/${entityPath}?fields=id&effective_status=${activeFilter}&limit=500`,
        acct.token,
        () => { cnt++; },
        { accountName: acct.name }
      );
      return cnt;
    };
    try {
      const [cCnt, asCnt, adCnt] = await Promise.all([
        fetchFastCount('campaigns'),
        fetchFastCount('adsets'),
        fetchFastCount('ads')
      ]);
      byAccount[acct.name] = { campaigns: cCnt, adsets: asCnt, ads: adCnt, error: '' };
      totals.campaigns += cCnt;
      totals.adsets += asCnt;
      totals.ads += adCnt;
    } catch (err) {
      byAccount[acct.name] = { campaigns: 0, adsets: 0, ads: 0, error: err.message };
      errors.push(`${acct.name}: ${err.message}`);
    }
  });

  const payload = {
    ok: true,
    fetchedAt: new Date().toISOString(),
    accounts: wantAccts,
    totals,
    byAccount,
    errors
  };
  activeCountsCache.set(cacheKey, { ts: Date.now(), data: payload });
  saveMapCacheDisk(ACTIVE_COUNTS_CACHE_PATH, activeCountsCache, 4);
  return payload;
  })().finally(() => {
    inFlightActiveCounts.delete(cacheKey);
  });
  inFlightActiveCounts.set(cacheKey, runActiveScan);
  return runActiveScan;
}

function makeEmptyCohortGrid(dates) {
  const grid = {};
  for (const d of dates) {
    grid[d] = {};
    for (const k of [...COHORT_AGE_KEYS, 'total']) {
      grid[d][k] = { spend: 0, sales: 0, cpt: null, shopifyUnits: 0, shopifyRevenue: 0, shopifyCpt: null };
    }
  }
  return grid;
}

function addCohortCell(grid, date, key, { spend = 0, sales = 0, shopifyUnits = 0, shopifyRevenue = 0 } = {}) {
  const dayObj = grid && grid[date];
  if (!dayObj) return;
  for (const k of [key, 'total']) {
    const cell = dayObj[k];
    if (!cell) continue;
    cell.spend += Number(spend) || 0;
    cell.sales += Number(sales) || 0;
    cell.shopifyUnits += Number(shopifyUnits) || 0;
    cell.shopifyRevenue += Number(shopifyRevenue) || 0;
  }
}

function finalizeCohortGrid(grid) {
  for (const dayObj of Object.values(grid)) {
    for (const cell of Object.values(dayObj)) {
      cell.spend = Math.round((Number(cell.spend) || 0) * 100) / 100;
      cell.sales = Math.round((Number(cell.sales) || 0) * 100) / 100;
      cell.shopifyUnits = Math.round((Number(cell.shopifyUnits) || 0) * 100) / 100;
      cell.shopifyRevenue = Math.round((Number(cell.shopifyRevenue) || 0) * 100) / 100;
      cell.cpt = cell.sales > 0 ? Math.round(cell.spend / cell.sales) : null;
      cell.shopifyCpt = cell.shopifyUnits > 0 ? Math.round(cell.spend / cell.shopifyUnits) : null;
    }
  }
  return grid;
}

function cohortAgeKey(days) {
  if (days <= 0) return 'd0';
  if (days === 1) return 'd1';
  if (days === 2) return 'd2';
  if (days === 3) return 'd3';
  return 'd4p';
}

/**
 * Multi-day Same-Time-Window Age Cohort Matrix per Account (Day 0, Day 1, Day 2, Day 3, Day 4+, TOTAL).
 * By default compares 12:00 AM IST up to the current IST time on every day ("abhi tak jitna bhi aaya").
 */
async function fetchAgeCohortMatrix({ accounts = 'ALL', days = 3, windowMode = 'now', entity = 'campaign', refresh = false } = {}) {
  const st = loadStore();
  const rawList = String(accounts || 'ALL').split(/[,;\s]+/).map(s => s.trim().toUpperCase()).filter(Boolean);
  const allNames = sortAccountNames(Object.keys(st.accounts || {}).map(k => k.toUpperCase()));
  const wantAccts = (!rawList.length || rawList.includes('ALL'))
    ? allNames.filter(n => st.accounts[n] && st.accounts[n].token && st.accounts[n].id)
    : rawList.filter(n => st.accounts[n] && st.accounts[n].token && st.accounts[n].id);

  const nDays = Math.max(2, Math.min(7, parseInt(days, 10) || 3));
  const isFullDay = windowMode === 'full';
  const entityType = entity === 'adset' ? 'adset' : 'campaign';
  const today = getIstDateStr();
  const dates = Array.from({ length: nDays }, (_, i) => addDaysIst(today, -(nDays - 1 - i)));

  const nowDate = new Date();
  const istParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(nowDate);
  const ip = Object.fromEntries(istParts.map(p => [p.type, p.value]));
  const curIstHour = (parseInt(ip.hour, 10) || 0) % 24;
  const curIstMin = parseInt(ip.minute, 10) || 0;
  const curIstTotalMins = curIstHour * 60 + curIstMin;
  const nowTimeStr = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  }).format(nowDate);
  const windowLabel = isFullDay
    ? 'Full Day (24h)'
    : `12:00 AM – ${nowTimeStr} IST`;

  const cacheKey = `${wantAccts.join(',')}|${nDays}|${isFullDay ? 'full' : `h${curIstHour}`}|${entityType}`;
  const cached = cohortCache.get(cacheKey);
  if (!refresh && cached && (Date.now() - cached.ts) < LIVE_CACHE_TTL_MS) {
    return { ...cached.data, cached: true };
  }
  if (!refresh && inFlightCohort.has(cacheKey)) {
    return inFlightCohort.get(cacheKey);
  }

  const runCohortScan = (async () => {

  const allAccountsGrid = makeEmptyCohortGrid(dates);
  const byAccount = {};
  for (const name of wantAccts) {
    byAccount[name] = makeEmptyCohortGrid(dates);
  }
  const errors = [];

  let shopifyData = null;
  const shopifyPromise = isShopifyConfigured()
    ? fetchShopifyAttribution({ datePreset: 'custom', since: dates[0], until: today }).then(d => { shopifyData = d; return d; }).catch(() => null)
    : Promise.resolve(null);

  const timeRangeQs = `time_range=${encodeURIComponent(JSON.stringify({ since: dates[0], until: today }))}`;
  const idField = entityType === 'adset' ? 'adset_id' : 'campaign_id';
  const nameField = entityType === 'adset' ? 'adset_name' : 'campaign_name';
  const breakdownQs = isFullDay ? '' : '&breakdowns=hourly_stats_aggregated_by_advertiser_time_zone';

  // Per-account lookup maps for Shopify order matching
  const acctEntityMeta = new Map(); // acctName -> { createdById: Map, idByNameLower: Map }

  const acctObjs = wantAccts.map(name => ({ ...st.accounts[name], name }));
  await Promise.all([
    shopifyPromise,
    runBoundedPool(acctObjs, 8, async (acct) => {
      const actId = normalizeActId(acct.id);
      try {
        const realConvs = await resolveRealConversionsForAccount(acct);
        const createdById = new Map();
        const idByNameLower = new Map();
        const insRows = [];

        const fetchInsSafe = async () => {
          const buildUrl = lim => `/${actId}/insights?level=${entityType}&time_increment=1&${timeRangeQs}${breakdownQs}&fields=${idField},${nameField},spend,actions&limit=${lim}`;
          try {
            await fetchAllMeta(buildUrl(250), acct.token, r => insRows.push(r), { accountName: acct.name });
          } catch (e) {
            if (/reduce the amount of data/i.test(e.message || '')) {
              insRows.length = 0;
              await fetchAllMeta(buildUrl(75), acct.token, r => insRows.push(r), { accountName: acct.name });
            } else {
              throw e;
            }
          }
        };

        await Promise.all([
          fetchAllMeta(
            `/${actId}/${entityType}s?fields=id,name,created_time&effective_status=${encodeURIComponent(JSON.stringify(['ACTIVE']))}&limit=500`,
            acct.token,
            r => {
              if (!r || !r.id) return;
              const id = String(r.id);
              if (r.created_time) createdById.set(id, getIstDateStr(r.created_time));
              if (r.name) idByNameLower.set(String(r.name).trim().toLowerCase(), id);
            },
            { accountName: acct.name }
          ).catch(() => {}),
          fetchInsSafe()
        ]);

        // Fetch created_time for any paused/historical entity that spent in the last N days
        const missingIds = [];
        const seenMissing = new Set();
        for (const r of insRows) {
          const eid = r && r[idField] ? String(r[idField]) : '';
          if (!eid) continue;
          if (r[nameField]) idByNameLower.set(String(r[nameField]).trim().toLowerCase(), eid);
          if (!createdById.has(eid) && !seenMissing.has(eid)) {
            seenMissing.add(eid);
            missingIds.push(eid);
          }
        }
        if (missingIds.length) {
          for (let i = 0; i < missingIds.length; i += 50) {
            const chunk = missingIds.slice(i, i + 50);
            const res = await metaRequest(`/?ids=${chunk.join(',')}&fields=id,name,created_time`, 'GET', null, acct.token, 1, { accountName: acct.name }).catch(() => null);
            for (const [id, obj] of Object.entries(res || {})) {
              if (obj && obj.created_time) createdById.set(String(id), getIstDateStr(obj.created_time));
              if (obj && obj.name) idByNameLower.set(String(obj.name).trim().toLowerCase(), String(id));
            }
          }
        }

        acctEntityMeta.set(acct.name, { createdById, idByNameLower });

        const acctGrid = byAccount[acct.name];
        for (const r of insRows) {
          if (!r || !r.date_start) continue;
          const d = String(r.date_start);
          if (!acctGrid[d]) continue;
          if (!isFullDay) {
            const hStr = String(r.hourly_stats_aggregated_by_advertiser_time_zone || '').slice(0, 2);
            const h = parseInt(hStr, 10);
            if (!Number.isFinite(h) || h > curIstHour) continue;
          }
          const eid = r[idField] ? String(r[idField]) : '';
          const cDate = (eid && createdById.get(eid)) || d;
          const age = diffIstDays(d, cDate);
          const grp = cohortAgeKey(age);
          const spend = parseFloat(r.spend) || 0;
          const sales = sumRealActions(r.actions, realConvs);
          addCohortCell(acctGrid, d, grp, { spend, sales });
          addCohortCell(allAccountsGrid, d, grp, { spend, sales });
        }
      } catch (err) {
        errors.push(`${acct.name}: ${err.message}`);
      }
    })
  ]);

  // Attach Shopify units & revenue filtered to the exact same IST cutoff minute on each day
  const shopActive = !!(shopifyData && shopifyData.configured && Array.isArray(shopifyData.orderEvents));
  if (shopActive) {
    const idLookupGlobal = new Map(); // entityId -> { acctName, createdIstDate }
    const nameLookupGlobal = new Map(); // lowerCampName -> { acctName, createdIstDate }
    for (const [acctName, meta] of acctEntityMeta.entries()) {
      for (const [id, cDate] of meta.createdById.entries()) {
        idLookupGlobal.set(id, { acctName, createdIstDate: cDate });
      }
      for (const [lname, id] of meta.idByNameLower.entries()) {
        const cDate = meta.createdById.get(id);
        if (cDate) nameLookupGlobal.set(lname, { acctName, createdIstDate: cDate });
      }
    }

    for (const ev of shopifyData.orderEvents) {
      if (!allAccountsGrid[ev.istDate]) continue;
      if (!isFullDay) {
        const evMins = (ev.istHour * 60) + ev.istMin;
        if (evMins > curIstTotalMins) continue;
      }
      let match = null;
      if (entityType === 'adset') {
        if (ev.adsetKey) match = idLookupGlobal.get(String(ev.adsetKey));
      } else {
        if (ev.campaignKey) match = idLookupGlobal.get(String(ev.campaignKey));
        if (!match && ev.campaignLower) match = nameLookupGlobal.get(ev.campaignLower);
      }
      if (!match) continue;
      const age = diffIstDays(ev.istDate, match.createdIstDate);
      const grp = cohortAgeKey(age);
      const acctGrid = byAccount[match.acctName];
      if (acctGrid) {
        addCohortCell(acctGrid, ev.istDate, grp, { shopifyUnits: ev.units, shopifyRevenue: ev.revenue });
      }
      addCohortCell(allAccountsGrid, ev.istDate, grp, { shopifyUnits: ev.units, shopifyRevenue: ev.revenue });
    }
  }

  finalizeCohortGrid(allAccountsGrid);
  for (const acctGrid of Object.values(byAccount)) {
    finalizeCohortGrid(acctGrid);
  }

  const payload = {
    ok: true,
    today,
    dates,
    days: nDays,
    entity: entityType,
    windowMode: isFullDay ? 'full' : 'now',
    windowLabel,
    shopifyConfigured: shopActive,
    fetchedAt: new Date().toISOString(),
    accounts: wantAccts,
    allAccounts: allAccountsGrid,
    byAccount,
    errors
  };
  cohortCache.set(cacheKey, { ts: Date.now(), data: payload });
  saveMapCacheDisk(COHORT_CACHE_PATH, cohortCache, 6);
  return payload;
  })().finally(() => {
    inFlightCohort.delete(cacheKey);
  });
  inFlightCohort.set(cacheKey, runCohortScan);
  return runCohortScan;
}

function initDailyCounters() {
  setMetaMutationHook(recordMetaMutation);
  // Seed today + recent month & load live disk caches asynchronously on startup
  setImmediate(() => {
    try {
      loadMapCacheDisk(AGE_CACHE_PATH, ageCache);
      loadMapCacheDisk(COHORT_CACHE_PATH, cohortCache);
      loadMapCacheDisk(ACTIVE_COUNTS_CACHE_PATH, activeCountsCache);
      const today = getIstDateStr();
      seedMonthIntoStore(today.slice(0, 7), false);
    } catch {}
  });
}

module.exports = {
  initDailyCounters,
  setDailyCountersBroadcaster,
  getDailyCounters,
  fetchLiveAgeBreakdown,
  fetchAgeCohortMatrix,
  fetchActiveDeliveryCounts,
  recordMetaMutation
};
