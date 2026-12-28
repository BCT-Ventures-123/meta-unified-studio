'use strict';

const fs = require('fs');
const path = require('path');
const { DATA_DIR, loadStore, atomicWriteJson } = require('./store');
const { parseJsonEnv } = require('./env');
const { callMeta, mapAccountsBounded } = require('./gateway');
const { updateAdStatusWithCreativeFallback } = require('./meta');
const { appendActivity, categoryForModule } = require('./activity_log');
const { fetchRecentShopifyOrders } = require('./shopify');

const RULES_STORE_PATH = path.join(DATA_DIR, 'rules-store.json');

const API_VERSION = 'v25.0';
const CURRENCY_DIVISOR = 100;
const UNPAUSE_LOG_DAYS = 7;
const DEFAULT_BUDGET_GAP_MIN = 30;
const BUDGET_GAP_MS = DEFAULT_BUDGET_GAP_MIN * 60 * 1000;
const MAX_RETRIES = 3;
const INITIAL_WAIT_MS = 2500;
const EXCLUDED_CAMPAIGN_PREFIXES = ['zj'];
// Pin Campaigns (Beta) run their own day-wise rules — every other automation skips them
const PIN_CAMPAIGN_RE = /^\s*PIN\s*\|/i;
function isPinCampaign(name) { return PIN_CAMPAIGN_RE.test(String(name || '')); }

// Default Control Panel configuration (matches Code.js DEFAULTS)
const DEFAULT_RULES_CONFIG = {
  accounts: 'all',
  states: 'all',
  realOrder: 'real purchase, real order',
  noSaleImpressions: 1000,
  noSaleSpend: 150,
  noClickSpend: 25,
  noClickImpressions: 150,
  blockSize: 1000,
  salesGrace: 500,
  cptMax: 250,
  unpauseCptMax: 260,
  unpauseCpcMax: 45,
  budgetTriggerPct: 80,
  budgetIncreasePct: 10,
  budgetGapMinutes: 30,
  highSpendCutThreshold: 5000,
  highSpendCutPct: 40,
  ctrMin: 1,
  cpcMax: 22,
  cpcKill: 25,
  minImprRates: 150
};

const DEFAULT_CPT_SCALE_CONFIG = {
  enabled: true,
  intervalMin: 60,
  startHour: 4,
  endHour: 21,
  morningStartHour: 4,
  morningEndHour: 12,
  accounts: 'ALL',
  maxBudgetRs: 3500,
  maxCptRs: 300,
  lowCptRs: 200,
  minSales: 1,
  requireNewSale: true,
  boostMode: 'both', // 'both' | 'time' | 'cpt'
  morningBoostPct: 15,
  dayBoostPct: 10,
  morningMinSpendPct: 20,
  dayMinSpendPct: 60,
  cooldownMin: 60,
  lastRunAt: null,
  nextRunAt: null
};

const DEFAULT_SHOPIFY_ORDER_SCALE_CONFIG = {
  enabled: false,
  pollIntervalMin: 5,
  startHour: 12,
  endHour: 24,
  includeEarlierToday: true,
  accounts: 'ALL',
  splitBudgetRs: 1000,
  lowBoostPct: 25,
  highBoostPct: 15,
  maxBudgetCapRs: 3500,
  maxCptRs: 0,
  cooldownMin: 0,
  enabledAtIso: '',
  lastRunAt: null,
  nextRunAt: null
};

const REAL_BY_ACCOUNT = {
  MA1: 'real purchase',
  MA2: 'real purchase',
  MA3: 'real purchase',
  MA4: 'real order',
  FA1: 'real purchase',
  FA2: 'real purchase',
  FA3: 'real purchase',
  FA5: 'real purchase'
};

// State resolution maps (Rule 3)
const STATE_FULL = {
  'delhi main': 'Delhi Main', 'delhi up': 'Delhi UP', 'delhi hr': 'Delhi HR', 'delhi haryana': 'Delhi HR',
  'andhra pradesh': 'Andhra Pradesh', 'telangana': 'Telangana', 'kerala': 'Kerala', 'delhi': 'Delhi Main',
  'new delhi': 'Delhi Main', 'delhi ncr': 'Delhi Main', 'gujarat': 'Gujarat', 'rajasthan': 'Rajasthan', 'uttar pradesh': 'Uttar Pradesh',
  'madhya pradesh': 'Madhya Pradesh', 'karnataka': 'Karnataka', 'tamil nadu': 'Tamil Nadu', 'tamilnadu': 'Tamil Nadu',
  'west bengal': 'West Bengal', 'bengal': 'West Bengal', 'north bengal': 'West Bengal', 'bihar': 'Bihar',
  'haryana': 'Haryana', 'punjab': 'Punjab', 'maharashtra': 'Maharashtra', 'odisha': 'Odisha', 'orissa': 'Odisha',
  'assam': 'Assam', 'jharkhand': 'Jharkhand', 'chhattisgarh': 'Chhattisgarh', 'uttarakhand': 'Uttarakhand',
  'himachal pradesh': 'Himachal Pradesh', 'goa': 'Goa', 'jammu': 'Jammu & Kashmir', 'kashmir': 'Jammu & Kashmir'
};

const STATE_CITY = {
  'hyderabad': 'Telangana', 'hyd': 'Telangana', 'vijayawada': 'Andhra Pradesh', 'visakhapatnam': 'Andhra Pradesh', 'vizag': 'Andhra Pradesh',
  'bangalore': 'Karnataka', 'bengaluru': 'Karnataka', 'mysore': 'Karnataka', 'mysuru': 'Karnataka', 'mangalore': 'Karnataka',
  'chennai': 'Tamil Nadu', 'coimbatore': 'Tamil Nadu', 'madurai': 'Tamil Nadu',
  'kochi': 'Kerala', 'cochin': 'Kerala', 'trivandrum': 'Kerala', 'calicut': 'Kerala',
  'mumbai': 'Maharashtra', 'pune': 'Maharashtra', 'nagpur': 'Maharashtra', 'nashik': 'Maharashtra', 'thane': 'Maharashtra',
  'ahmedabad': 'Gujarat', 'surat': 'Gujarat', 'vadodara': 'Gujarat', 'rajkot': 'Gujarat',
  'jaipur': 'Rajasthan', 'jodhpur': 'Rajasthan', 'udaipur': 'Rajasthan', 'kota': 'Rajasthan',
  'indore': 'Madhya Pradesh', 'bhopal': 'Madhya Pradesh', 'gwalior': 'Madhya Pradesh', 'jabalpur': 'Madhya Pradesh',
  'lucknow': 'Uttar Pradesh', 'kanpur': 'Uttar Pradesh', 'noida': 'Uttar Pradesh', 'varanasi': 'Uttar Pradesh', 'agra': 'Uttar Pradesh', 'prayagraj': 'Uttar Pradesh', 'allahabad': 'Uttar Pradesh',
  'gurgaon': 'Haryana', 'gurugram': 'Haryana', 'faridabad': 'Haryana', 'panipat': 'Haryana',
  'ludhiana': 'Punjab', 'amritsar': 'Punjab', 'jalandhar': 'Punjab', 'chandigarh': 'Punjab',
  'patna': 'Bihar', 'gaya': 'Bihar', 'muzaffarpur': 'Bihar',
  'ranchi': 'Jharkhand', 'jamshedpur': 'Jharkhand', 'dhanbad': 'Jharkhand',
  'kolkata': 'West Bengal', 'calcutta': 'West Bengal', 'howrah': 'West Bengal', 'siliguri': 'West Bengal', 'durgapur': 'West Bengal', 'asansol': 'West Bengal', 'malda': 'West Bengal', 'murshidabad': 'West Bengal',
  'bhubaneswar': 'Odisha', 'cuttack': 'Odisha', 'guwahati': 'Assam'
};

const STATE_CODE = {
  MH: 'Maharashtra', TG: 'Telangana', TS: 'Telangana', HY: 'Telangana', KL: 'Kerala', DL: 'Delhi Main',
  GJ: 'Gujarat', RJ: 'Rajasthan', UP: 'Uttar Pradesh', MP: 'Madhya Pradesh', KA: 'Karnataka', KN: 'Karnataka',
  TN: 'Tamil Nadu', AP: 'Andhra Pradesh', WB: 'West Bengal', BR: 'Bihar', HR: 'Haryana', PB: 'Punjab',
  OD: 'Odisha', AS: 'Assam', JH: 'Jharkhand', CG: 'Chhattisgarh', UK: 'Uttarakhand', HP: 'Himachal Pradesh', GA: 'Goa'
};

// Short forms accepted in any letter case (not AS/GA/UK/OR/HP etc. which are also normal words)
const STATE_SHORT_ANYCASE = {
  KL: 'Kerala', KER: 'Kerala', MH: 'Maharashtra', MAH: 'Maharashtra', UP: 'Uttar Pradesh', UNP: 'Uttar Pradesh',
  RJ: 'Rajasthan', RAJ: 'Rajasthan', TN: 'Tamil Nadu', KA: 'Karnataka', KAR: 'Karnataka', KTK: 'Karnataka', KN: 'Karnataka',
  WB: 'West Bengal', DL: 'Delhi', NCR: 'Delhi', HR: 'Haryana', BR: 'Bihar', JH: 'Jharkhand', PB: 'Punjab', GJ: 'Gujarat',
  TS: 'Telangana', TG: 'Telangana', AP: 'Andhra Pradesh', MP: 'Madhya Pradesh', CG: 'Chhattisgarh', OD: 'Odisha'
};

const FULL_KEYS_SORTED = Object.keys(STATE_FULL).sort((a, b) => b.length - a.length);
const CITY_KEYS_SORTED = Object.keys(STATE_CITY).sort((a, b) => b.length - a.length);

// In-memory custom conversion cache (6h TTL)
const convCache = new Map();
const CONV_CACHE_TTL_MS = 6 * 3600 * 1000;

// Runtime execution guards
let isRulesRunning = false;
let currentTaskName = null;
let stopRulesRequested = false;
let schedulerTimer = null;
let broadcastFn = () => {};
let pusherAutoRunner = null;
let isPusherRunning = false;

function num(x, fallback = 0) {
  const n = parseFloat(x);
  return Number.isFinite(n) ? n : fallback;
}

function round2(n) {
  return Math.round(num(n, 0) * 100) / 100;
}

function cleanActId(id) {
  return String(id || '').replace(/^act_/i, '').trim();
}

function getLocalDateParts(date = new Date()) {
  // Use Asia/Kolkata (IST) consistent with Indian Meta accounts & 11:30 PM nightly rule
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
  const parts = {};
  for (const p of fmt.formatToParts(date)) {
    if (p.type !== 'literal') parts[p.type] = p.value;
  }
  const hour = parseInt(parts.hour, 10) % 24;
  const minute = parseInt(parts.minute, 10);
  const dateStr = `${parts.year}-${parts.month}-${parts.day}`;
  return { dateStr, hour, minute };
}

function defaultHourlyBudgetConfig() {
  const arr = [];
  for (let h = 0; h < 24; h++) {
    arr.push({
      hour: h,
      triggerPct: DEFAULT_RULES_CONFIG.budgetTriggerPct,
      increasePct: DEFAULT_RULES_CONFIG.budgetIncreasePct
    });
  }
  return arr;
}

function defaultRulesStore() {
  const envCfg = parseJsonEnv('RULES_CONFIG_JSON', null);
  const envHourly = parseJsonEnv('HOURLY_BUDGET_CONFIG_JSON', null);
  const envScheds = parseJsonEnv('RULES_SCHEDULES_JSON', null);
  const defScheds = {
    autoApply: { enabled: false, intervalMin: 30, accounts: 'ALL', lastRunAt: null, nextRunAt: null },
    budgetAuto: { enabled: false, intervalMin: 30, accounts: 'ALL', lastRunAt: null, nextRunAt: null },
    hourlyCptScale: { ...DEFAULT_CPT_SCALE_CONFIG },
    shopifyOrderScale: { ...DEFAULT_SHOPIFY_ORDER_SCALE_CONFIG },
    nightlyCut: { enabled: false, hour: 23, minute: 30, accounts: 'ALL', skipAboveSpendRs: 0, skipCptMode: 'none', skipCptRs: 0, skipCombineMode: 'or', lastRunAt: null, nextRunAt: null },
    salesCut: { enabled: false, hour: 3, minute: 0, accounts: 'ALL', lastRunAt: null, nextRunAt: null },
    highSpendCut: { enabled: false, hour: 2, minute: 0, accounts: 'ALL', lastRunAt: null, nextRunAt: null },
    pusherAuto: {
      enabled: false,
      mode: 'hours',
      hours: [0, 9, 14], // Sheet DAILY_RUN_HOURS default (12am, 9am, 2pm IST)
      intervalMin: 180,
      accounts: 'ALL',
      targetLiveAds: 6,
      partnershipMode: 'config',
      lastRunSlot: '',
      lastRunAt: null,
      nextRunAt: null,
      lastSummary: ''
    }
  };
  return {
    config: { ...DEFAULT_RULES_CONFIG, ...(envCfg && typeof envCfg === 'object' ? envCfg : {}) },
    hourlyBudgetConfig: (Array.isArray(envHourly) && envHourly.length === 24) ? envHourly : defaultHourlyBudgetConfig(),
    state: {
      origDay: '',
      orig: {},
      bgtLast: {},
      cptScaleSalesDay: '',
      cptScaleLastSales: {},
      shopifyOrderDay: '',
      shopifyProcessedOrders: {},
      paused: {},
      nightCutAppliedDate: '',
      salesCutAppliedDate: '',
      highSpendCutAppliedDate: '',
      lastBudgetRunAt: 0
    },
    schedules: {
      autoApply: { ...defScheds.autoApply, ...((envScheds && envScheds.autoApply) || {}) },
      budgetAuto: { ...defScheds.budgetAuto, ...((envScheds && envScheds.budgetAuto) || {}) },
      hourlyCptScale: { ...defScheds.hourlyCptScale, ...((envScheds && envScheds.hourlyCptScale) || {}) },
      shopifyOrderScale: { ...defScheds.shopifyOrderScale, ...((envScheds && envScheds.shopifyOrderScale) || {}) },
      nightlyCut: { ...defScheds.nightlyCut, ...((envScheds && envScheds.nightlyCut) || {}) },
      salesCut: { ...defScheds.salesCut, ...((envScheds && envScheds.salesCut) || {}) },
      highSpendCut: { ...defScheds.highSpendCut, ...((envScheds && envScheds.highSpendCut) || {}) },
      pusherAuto: { ...defScheds.pusherAuto, ...((envScheds && envScheds.pusherAuto) || {}) }
    },
    ruleExclusions: {},
    lastSuggestions: [],
    lastSuggestionsMeta: null,
    lastDashboard: null,
    autoLogs: [],
    budgetLogs: [],
    automationLogs: [],
    debugLogs: []
  };
}

let cachedRulesStore = null;

function loadRulesStore() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (cachedRulesStore) return cachedRulesStore;
  if (fs.existsSync(RULES_STORE_PATH)) {
    try {
      const raw = JSON.parse(fs.readFileSync(RULES_STORE_PATH, 'utf8'));
      const def = defaultRulesStore();
      cachedRulesStore = {
        ...def,
        ...raw,
        config: { ...def.config, ...(raw.config || {}) },
        hourlyBudgetConfig: (Array.isArray(raw.hourlyBudgetConfig) && raw.hourlyBudgetConfig.length === 24)
          ? raw.hourlyBudgetConfig
          : def.hourlyBudgetConfig,
        state: {
          ...def.state,
          ...(raw.state || {}),
          orig: (raw.state && raw.state.orig) || {},
          bgtLast: (raw.state && raw.state.bgtLast) || {},
          cptScaleLastSales: (raw.state && raw.state.cptScaleLastSales) || {},
          shopifyProcessedOrders: (raw.state && raw.state.shopifyProcessedOrders) || {},
          paused: (raw.state && raw.state.paused) || {}
        },
        schedules: {
          autoApply: { ...def.schedules.autoApply, ...((raw.schedules && raw.schedules.autoApply) || {}) },
          budgetAuto: { ...def.schedules.budgetAuto, ...((raw.schedules && raw.schedules.budgetAuto) || {}) },
          hourlyCptScale: { ...def.schedules.hourlyCptScale, ...((raw.schedules && raw.schedules.hourlyCptScale) || {}), enabled: false },
          shopifyOrderScale: { ...def.schedules.shopifyOrderScale, ...((raw.schedules && raw.schedules.shopifyOrderScale) || {}) },
          nightlyCut: { ...def.schedules.nightlyCut, ...((raw.schedules && raw.schedules.nightlyCut) || {}) },
          salesCut: { ...def.schedules.salesCut, ...((raw.schedules && raw.schedules.salesCut) || {}) },
          highSpendCut: { ...def.schedules.highSpendCut, ...((raw.schedules && raw.schedules.highSpendCut) || {}) },
          pusherAuto: { ...def.schedules.pusherAuto, ...((raw.schedules && raw.schedules.pusherAuto) || {}), partnershipMode: 'config' }
        },
        lastSuggestions: Array.isArray(raw.lastSuggestions) ? raw.lastSuggestions : [],
        autoLogs: Array.isArray(raw.autoLogs) ? raw.autoLogs : [],
        budgetLogs: Array.isArray(raw.budgetLogs) ? raw.budgetLogs : [],
        automationLogs: Array.isArray(raw.automationLogs) ? raw.automationLogs : [],
        debugLogs: Array.isArray(raw.debugLogs) ? raw.debugLogs : []
      };
      // Strip legacy per-ad lists from lastDashboard (kept 1.75MB+ of unused data in rules-store.json)
      if (cachedRulesStore.lastDashboard && Array.isArray(cachedRulesStore.lastDashboard.states)) {
        cachedRulesStore.lastDashboard.states = cachedRulesStore.lastDashboard.states.map(row => {
          if (!row || !row.ads) return row;
          const { ads, ...summary } = row;
          return summary;
        });
      }
      return cachedRulesStore;
    } catch {
      cachedRulesStore = defaultRulesStore();
      saveRulesStore(cachedRulesStore);
      return cachedRulesStore;
    }
  }
  cachedRulesStore = defaultRulesStore();
  saveRulesStore(cachedRulesStore);
  return cachedRulesStore;
}

let rulesSaveTimer = null;
let rulesDirty = false;

function flushRulesStoreSync() {
  if (rulesSaveTimer) {
    clearTimeout(rulesSaveTimer);
    rulesSaveTimer = null;
  }
  if (!rulesDirty || !cachedRulesStore) return;
  rulesDirty = false;
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  atomicWriteJson(RULES_STORE_PATH, cachedRulesStore);
}

for (const sig of ['SIGINT', 'SIGTERM', 'exit']) {
  try { process.once(sig, flushRulesStoreSync); } catch {}
}

function saveRulesStore(next, opts = {}) {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  cachedRulesStore = next || cachedRulesStore || defaultRulesStore();
  if (opts && opts.defer) {
    rulesDirty = true;
    if (!rulesSaveTimer) {
      rulesSaveTimer = setTimeout(() => {
        rulesSaveTimer = null;
        try { flushRulesStoreSync(); } catch {}
      }, 2500);
      if (rulesSaveTimer.unref) rulesSaveTimer.unref();
    }
    return cachedRulesStore;
  }
  if (rulesSaveTimer) {
    clearTimeout(rulesSaveTimer);
    rulesSaveTimer = null;
  }
  rulesDirty = false;
  atomicWriteJson(RULES_STORE_PATH, cachedRulesStore);
  return cachedRulesStore;
}

function parseList(s) {
  const str = String(s || '').trim();
  if (!str || /^all$/i.test(str)) return [];
  return str.split(/[,;]+/).map(x => x.trim().toLowerCase()).filter(Boolean);
}

function buildEffectiveConfig(rawCfg) {
  const c = { ...DEFAULT_RULES_CONFIG, ...(rawCfg || {}) };
  return {
    raw: c,
    accounts: parseList(c.accounts),
    states: parseList(c.states),
    real: String(c.realOrder || DEFAULT_RULES_CONFIG.realOrder)
      .split(/[,;]+/)
      .map(s => s.trim().toLowerCase())
      .filter(Boolean),
    noSaleImpr: num(c.noSaleImpressions, DEFAULT_RULES_CONFIG.noSaleImpressions),
    noSaleSpend: num(c.noSaleSpend, DEFAULT_RULES_CONFIG.noSaleSpend),
    noClickSpend: num(c.noClickSpend, DEFAULT_RULES_CONFIG.noClickSpend),
    noClickImpr: num(c.noClickImpressions, DEFAULT_RULES_CONFIG.noClickImpressions),
    blockSize: Math.max(1, num(c.blockSize, DEFAULT_RULES_CONFIG.blockSize)),
    budgetTrig: num(c.budgetTriggerPct, DEFAULT_RULES_CONFIG.budgetTriggerPct) / 100,
    budgetInc: num(c.budgetIncreasePct, DEFAULT_RULES_CONFIG.budgetIncreasePct) / 100,
    budgetGapMinutes: Math.max(5, num(c.budgetGapMinutes, DEFAULT_RULES_CONFIG.budgetGapMinutes)),
    highSpendCutThreshold: Math.max(100, num(c.highSpendCutThreshold, DEFAULT_RULES_CONFIG.highSpendCutThreshold)),
    highSpendCutPct: Math.min(95, Math.max(5, num(c.highSpendCutPct, DEFAULT_RULES_CONFIG.highSpendCutPct))),
    ctrMin: num(c.ctrMin, DEFAULT_RULES_CONFIG.ctrMin),
    cpcMax: num(c.cpcMax, DEFAULT_RULES_CONFIG.cpcMax),
    cpcKill: num(c.cpcKill, DEFAULT_RULES_CONFIG.cpcKill),
    minImprRates: num(c.minImprRates, DEFAULT_RULES_CONFIG.minImprRates),
    salesGrace: num(c.salesGrace, DEFAULT_RULES_CONFIG.salesGrace),
    unpauseCpcMax: num(c.unpauseCpcMax, DEFAULT_RULES_CONFIG.unpauseCpcMax),
    cptMax: num(c.cptMax, DEFAULT_RULES_CONFIG.cptMax),
    unpauseCptMax: num(c.unpauseCptMax, DEFAULT_RULES_CONFIG.unpauseCptMax)
  };
}

function getAllAccountsList() {
  const st = loadStore();
  return Object.keys(st.accounts).map(name => st.accounts[name]);
}

function normalizeAccountsSetting(val) {
  const arr = Array.isArray(val) ? val : String(val || 'ALL').split(/[,;\s+]+/);
  const list = Array.from(new Set(arr.map(x => String(x || '').trim().toUpperCase()).filter(Boolean)));
  if (!list.length || list.includes('ALL')) return 'ALL';
  return list.join(',');
}

function filterAccountsScope(baseAccts, overrideAccounts) {
  const norm = normalizeAccountsSetting(overrideAccounts);
  if (norm === 'ALL') return baseAccts;
  const want = new Set(norm.split(','));
  return baseAccts.filter(a => want.has(String(a.name || '').toUpperCase()));
}

function accountsToRun(cfg) {
  const all = getAllAccountsList().filter(a => a && a.id && a.token);
  if (!cfg.accounts.length) return all;
  return all.filter(a => cfg.accounts.includes(a.name.toLowerCase()));
}

function resolveState(campaign) {
  const raw = String(campaign || '');
  if (!raw) return 'Unmapped';
  if (/\bdelhi\b[\s\-_()]*\b(?:up|uttar\s*pradesh)\b/i.test(raw) || /\b(?:up|uttar\s*pradesh)\b[\s\-_()]*\bdelhi\b/i.test(raw)) return 'Delhi UP';
  if (/\bdelhi\b[\s\-_()]*\b(?:hr|haryana)\b/i.test(raw) || /\b(?:hr|haryana)\b[\s\-_()]*\bdelhi\b/i.test(raw)) return 'Delhi HR';
  if (/\bdelhi\b[\s\-_()]*\bmain\b/i.test(raw) || /\bnew\s+delhi\b/i.test(raw)) return 'Delhi Main';
  const low = ' ' + raw.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
  for (let i = 0; i < FULL_KEYS_SORTED.length; i++) {
    if (low.includes(' ' + FULL_KEYS_SORTED[i] + ' ')) return STATE_FULL[FULL_KEYS_SORTED[i]];
  }
  for (let i = 0; i < CITY_KEYS_SORTED.length; i++) {
    if (low.includes(' ' + CITY_KEYS_SORTED[i] + ' ')) return STATE_CITY[CITY_KEYS_SORTED[i]];
  }
  const tokens = raw.split(/[^A-Za-z]+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const up = tokens[i].toUpperCase();
    if (up === 'APTS' || up === 'APT') return 'Andhra Pradesh & Telangana';
  }
  for (let i = 0; i < tokens.length; i++) {
    const tk = tokens[i];
    if (tk.length === 2 && tk === tk.toUpperCase() && STATE_CODE[tk]) return STATE_CODE[tk];
  }
  // Short forms in any case (KL, Mh, UNP, RJ, KTK...) — only codes that are never normal words
  for (let i = 0; i < tokens.length; i++) {
    const up = tokens[i].toUpperCase();
    if (STATE_SHORT_ANYCASE[up]) return STATE_SHORT_ANYCASE[up];
  }
  // Multi-state campaigns: "North Camp", "AT South 4 States"
  if (/\bsouth\b/i.test(raw)) return 'South India';
  if (/\bnorth\b/i.test(raw) && !/\bnorth\s+bengal\b/i.test(raw)) return 'North India';
  if (/\bpan\s*india\b/i.test(raw)) return 'PAN India';
  return 'Unmapped';
}

function resolveAllStates(campaign) {
  const raw = String(campaign || '');
  if (!raw) return [];
  const found = [];
  const add = s => { if (s && !found.includes(s)) found.push(s); };
  let cleaned = raw;
  cleaned = cleaned.replace(/\bdelhi\b[\s\-_()]*\b(?:up|uttar\s*pradesh)\b|\b(?:up|uttar\s*pradesh)\b[\s\-_()]*\bdelhi\b/gi, () => { add('Delhi UP'); return ' '; });
  cleaned = cleaned.replace(/\bdelhi\b[\s\-_()]*\b(?:hr|haryana)\b|\b(?:hr|haryana)\b[\s\-_()]*\bdelhi\b/gi, () => { add('Delhi HR'); return ' '; });
  cleaned = cleaned.replace(/\bdelhi\b[\s\-_()]*\bmain\b|\bnew\s+delhi\b/gi, () => { add('Delhi Main'); return ' '; });
  const low = ' ' + cleaned.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
  for (let i = 0; i < FULL_KEYS_SORTED.length; i++) {
    if (low.includes(' ' + FULL_KEYS_SORTED[i] + ' ')) add(STATE_FULL[FULL_KEYS_SORTED[i]]);
  }
  for (let i = 0; i < CITY_KEYS_SORTED.length; i++) {
    if (low.includes(' ' + CITY_KEYS_SORTED[i] + ' ')) add(STATE_CITY[CITY_KEYS_SORTED[i]]);
  }
  const tokens = cleaned.split(/[^A-Za-z]+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const up = tokens[i].toUpperCase();
    if (up === 'APTS' || up === 'APT') add('Andhra Pradesh & Telangana');
  }
  for (let i = 0; i < tokens.length; i++) {
    const tk = tokens[i];
    if (tk.length === 2 && tk === tk.toUpperCase() && STATE_CODE[tk]) add(STATE_CODE[tk]);
  }
  for (let i = 0; i < tokens.length; i++) {
    const up = tokens[i].toUpperCase();
    if (STATE_SHORT_ANYCASE[up]) add(STATE_SHORT_ANYCASE[up]);
  }
  if (/\bsouth\b/i.test(cleaned)) add('South India');
  if (/\bnorth\b/i.test(cleaned) && !/\bnorth\s+bengal\b/i.test(cleaned)) add('North India');
  if (/\bpan\s*india\b/i.test(cleaned)) add('PAN India');
  return found;
}

function stateAllowed(stateName, cfg) {
  if (!cfg.states.length) return true;
  const sn = String(stateName || '').toLowerCase();
  for (let i = 0; i < cfg.states.length; i++) {
    const want = cfg.states[i];
    if (sn.includes(want)) return true;
    if (STATE_CODE[want.toUpperCase()] && STATE_CODE[want.toUpperCase()].toLowerCase() === sn) return true;
    if (STATE_FULL[want] && STATE_FULL[want].toLowerCase() === sn) return true;
    if (STATE_CITY[want] && STATE_CITY[want].toLowerCase() === sn) return true;
  }
  return false;
}

function hasNoBudgetIncreaseTag(campaignName) {
  if (!campaignName) return false;
  const str = String(campaignName).toLowerCase();
  const clean = str.replace(/[\-_]+/g, ' ').replace(/\s+/g, ' ');
  if (clean.includes('no budget increase')) return true;
  if (str.replace(/[^a-z]/g, '').includes('nobudgetincrease')) return true;
  return false;
}

// "Exclude IDs": every automation keeps its OWN list of campaign IDs and/or ad set IDs, so one can be
// excluded from e.g. Budget Auto-Raise and still be covered by Auto Pause.
const EXCLUSION_RULES = ['autoApply', 'budgetAuto', 'hourlyCptScale', 'shopifyOrderScale', 'nightlyCut', 'highSpendCut', 'salesCut', 'pusherAuto'];
const SUGGESTION_RULE = { pause: 'autoApply', unpause: 'autoApply', bgt: 'budgetAuto', cptscale: 'hourlyCptScale', shopscale: 'shopifyOrderScale', nightly: 'nightlyCut', highspend: 'highSpendCut', salescut: 'salesCut' };
function suggestionRule(s) { return SUGGESTION_RULE[String((s && s.uid) || '').split('_')[0]] || ''; }

function parseCampaignIds(input) {
  const text = Array.isArray(input) ? input.join(' ') : String(input || '');
  return Array.from(new Set(text.match(/\d{8,}/g) || []));
}
function getRuleExclusions() {
  const saved = loadRulesStore().ruleExclusions || {};
  return Object.fromEntries(EXCLUSION_RULES.map(r => [r, parseCampaignIds(saved[r] || [])]));
}
function getExcludedCampaignIds(rule) {
  return getRuleExclusions()[rule] || [];
}
function setExcludedCampaignIds(rule, input) {
  if (!EXCLUSION_RULES.includes(rule)) throw new Error(`Unknown automation: ${rule}`);
  const rs = loadRulesStore();
  const ids = parseCampaignIds(input);
  rs.ruleExclusions = { ...getRuleExclusions(), [rule]: ids };
  const set = new Set(ids);
  rs.lastSuggestions = (rs.lastSuggestions || []).filter(s => !(suggestionRule(s) === rule && (set.has(String(s.campaignId || '')) || set.has(String(s.adsetId || '')))));
  saveRulesStore(rs);
  return ids;
}

function isCampaignExcluded(campaignName, campaignId, rule, adsetId) {
  if (rule) {
    const list = (loadRulesStore().ruleExclusions || {})[rule] || [];
    if (campaignId && list.includes(String(campaignId))) return true;
    if (adsetId && list.includes(String(adsetId))) return true;
  }
  if (!campaignName) return false;
  if (isPinCampaign(campaignName)) return true;
  if (hasNoBudgetIncreaseTag(campaignName)) return true;
  const name = String(campaignName).trim().replace(/^[\[\(\{<_\-\s]+/, '').toLowerCase();
  for (const pfx of EXCLUDED_CAMPAIGN_PREFIXES) {
    if (name.startsWith(pfx.toLowerCase())) return true;
  }
  return false;
}

function formatMetrics(ad) {
  const impr = ad.impressions || 0;
  const clk = ad.clicks || 0;
  const spend = ad.spend || 0;
  const ctr = impr > 0 ? (clk / impr) * 100 : 0;
  const cpm = impr > 0 ? (spend / impr) * 1000 : 0;
  const cpc = clk > 0 ? spend / clk : 0;
  return `impr ${impr} | link clk ${clk} | CTR ${round2(ctr)}% | CPM ₹${round2(cpm)} | CPC ₹${round2(cpc)} | ₹${round2(spend)} | sales ${ad.sales || 0}`;
}

// ─── LOW-LEVEL META GRAPH CLIENT WITH "WAIT & REHEAT" RETRY ──────────────────
function edgeUrl(acctId, edge, qs) {
  const base = `https://graph.facebook.com/${API_VERSION}/act_${cleanActId(acctId)}/${edge}?${qs}`;
  return base.replace(/\{/g, '%7B').replace(/\}/g, '%7D').replace(/\[/g, '%5B').replace(/\]/g, '%5D').replace(/"/g, '%22');
}

function nodeUrl(id) {
  return `https://graph.facebook.com/${API_VERSION}/${id}`;
}

function isRateLimitOrTransient(errCode, errMsg, httpCode) {
  if (httpCode === 429 || (httpCode >= 500 && httpCode <= 504)) return true;
  const code = Number(errCode);
  if ([1, 2, 4, 17, 32, 613, 80000, 80001, 80002, 80003, 80004, 80005, 80006, 80008].includes(code)) return true;
  const msg = String(errMsg || '').toLowerCase();
  return (
    msg.includes('rate limit') ||
    msg.includes('request limit') ||
    msg.includes('too many calls') ||
    msg.includes('temporarily') ||
    msg.includes('reduce the amount of data') ||
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('socket') ||
    msg.includes('exceeded') ||
    msg.includes('fetch failed')
  );
}

async function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function apiFetchWithRetry(url, options = {}, maxRetries = MAX_RETRIES, dbgArr = null, accountName = '') {
  const method = (options && options.method) || 'GET';
  let bodyObj = null;
  let token = (options && options.token) || '';
  if (options && options.body) {
    const params = new URLSearchParams(String(options.body));
    bodyObj = {};
    for (const [k, v] of params.entries()) {
      if (k === 'access_token') token = v;
      else bodyObj[k] = v;
    }
  }
  return callMeta({
    accountName: accountName || (options && options.accountName) || '',
    pathOrUrl: url,
    method,
    bodyObj,
    token,
    retries: Math.max(1, maxRetries - 1),
    shouldStop: () => stopRulesRequested,
    throwOnError: true
  });
}

async function apiGet(url, token, dbgArr = null, accountName = '') {
  const full = url + (url.includes('?') ? '&' : '?') + 'access_token=' + encodeURIComponent(token);
  return apiFetchWithRetry(full, { method: 'GET', accountName }, MAX_RETRIES, dbgArr, accountName);
}

async function apiPost(url, token, payload, dbgArr = null, accountName = '') {
  const form = new URLSearchParams();
  form.append('access_token', token);
  for (const [k, v] of Object.entries(payload || {})) {
    if (v !== undefined && v !== null) form.append(k, String(v));
  }
  return apiFetchWithRetry(url, {
    method: 'POST',
    accountName,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString()
  }, MAX_RETRIES, dbgArr, accountName);
}

async function fetchAll(url, token, onItem, dbgArr = null, accountName = '') {
  let full = url + (url.includes('?') ? '&' : '?') + 'access_token=' + encodeURIComponent(token);
  let pageCount = 0;
  while (full && pageCount < 80) {
    if (stopRulesRequested) throw new Error('STOPPED: Cancelled by user.');
    pageCount++;
    const b = await apiFetchWithRetry(full, { method: 'GET', accountName }, MAX_RETRIES, dbgArr, accountName);
    const data = b.data || [];
    if (!data.length) break;
    for (const row of data) onItem(row);
    full = (b.paging && b.paging.next) ? b.paging.next : null;
  }
}

// ─── CONVERSION & DATA FETCHING ──────────────────────────────────────────────
function sumReal(actions, matchList) {
  if (!Array.isArray(actions) || !actions.length || !Array.isArray(matchList) || !matchList.length) return 0;
  let n = 0;
  for (const a of actions) {
    const at = String(a.action_type || '').toLowerCase();
    for (const m of matchList) {
      if (at.includes(m)) {
        n += parseFloat(a.value || 0) || 0;
        break;
      }
    }
  }
  return n;
}

async function resolveRealMatch(acct, cfg, dbgArr = null) {
  const cached = convCache.get(acct.name);
  if (cached && (Date.now() - cached.at) < CONV_CACHE_TTL_MS) {
    return cached.terms;
  }
  const accountTermsStr = REAL_BY_ACCOUNT[acct.name] || acct.realConv;
  const terms = accountTermsStr
    ? String(accountTermsStr).split(/[,;]+/).map(s => s.trim().toLowerCase()).filter(Boolean)
    : cfg.real;
  const out = terms.slice();
  try {
    const b = await apiGet(edgeUrl(acct.id, 'customconversions', 'fields=id,name&limit=200'), acct.token, dbgArr, acct.name);
    for (const c of (b.data || [])) {
      const nm = String(c.name || '').toLowerCase();
      if (terms.some(t => nm.includes(t))) {
        out.push(`offsite_conversion.custom.${c.id}`);
      }
    }
    convCache.set(acct.name, { terms: out, at: Date.now() });
  } catch {
    // Keep base terms on error
  }
  return out;
}

async function fetchAds(acct, realList, dbgArr = null) {
  const rows = [];
  const filter = encodeURIComponent(JSON.stringify([
    { field: 'ad.effective_status', operator: 'IN', value: ['ACTIVE'] }
  ]));
  const qs = `level=ad&date_preset=today&filtering=${filter}&fields=ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,impressions,inline_link_clicks,spend,actions&limit=500`;
  await fetchAll(edgeUrl(acct.id, 'insights', qs), acct.token, r => {
    if (isCampaignExcluded(r.campaign_name)) return;
    rows.push({
      id: r.ad_id,
      name: r.ad_name || '',
      effStatus: 'ACTIVE',
      adsetId: r.adset_id || '',
      adsetName: r.adset_name || '',
      campaign: r.campaign_name || '',
      campaignId: r.campaign_id || '',
      impressions: parseInt(r.impressions || 0, 10) || 0,
      clicks: parseInt(r.inline_link_clicks || 0, 10) || 0,
      spend: parseFloat(r.spend || 0) || 0,
      sales: sumReal(r.actions, realList)
    });
  }, dbgArr, acct.name);
  return rows;
}

async function fetchAdSets(acct, cfg, dbgArr = null, datePreset = 'today') {
  const out = {};
  const realList = await resolveRealMatch(acct, cfg, dbgArr);
  const preset = (datePreset === 'yesterday' || datePreset === 'last_3d') ? datePreset : 'today';
  const asFields = encodeURIComponent(`id,name,daily_budget,created_time,start_time,campaign{id,name,daily_budget},insights.date_preset(${preset}){spend,actions}`);
  const cFields = encodeURIComponent(`id,name,daily_budget,created_time,start_time,insights.date_preset(${preset}){spend,actions}`);
  const eff = encodeURIComponent(JSON.stringify(['ACTIVE']));
  const asQs = `fields=${asFields}&effective_status=${eff}&limit=250`;
  const cQs = `fields=${cFields}&effective_status=${eff}&limit=250`;

  await Promise.all([
    fetchAll(edgeUrl(acct.id, 'adsets', asQs), acct.token, as => {
      const campName = (as.campaign && as.campaign.name) || '';
      const campId = (as.campaign && as.campaign.id) || '';
      if (isCampaignExcluded(campName)) return;
      const stName = resolveState(campName);
      if (!stateAllowed(stName, cfg)) return;
      if (as.daily_budget == null || as.daily_budget === '') return;
      if (as.campaign && as.campaign.daily_budget && parseInt(as.campaign.daily_budget, 10) > 0) return;

      const ins = (as.insights && as.insights.data && as.insights.data[0]) ? as.insights.data[0] : null;
      const sp = ins ? (parseFloat(ins.spend || 0) || 0) : 0;
      const sales = ins ? sumReal(ins.actions, realList) : 0;

      out[as.id] = {
        isCbo: false,
        name: as.name || '',
        campaign: campName,
        campaignId: campId,
        todaySpend: sp,
        todaySales: sales,
        state: stName,
        daily: parseInt(as.daily_budget, 10),
        created_time: as.created_time || '',
        start_time: as.start_time || ''
      };
    }, dbgArr, acct.name),
    fetchAll(edgeUrl(acct.id, 'campaigns', cQs), acct.token, c => {
      const campName = c.name || '';
      const campId = String(c.id || '');
      if (!campId || isCampaignExcluded(campName)) return;
      const stName = resolveState(campName);
      if (!stateAllowed(stName, cfg)) return;
      const cDaily = c.daily_budget != null && c.daily_budget !== '' ? parseInt(c.daily_budget, 10) : 0;
      if (!cDaily || cDaily <= 0) return;

      const ins = (c.insights && c.insights.data && c.insights.data[0]) ? c.insights.data[0] : null;
      const sp = ins ? (parseFloat(ins.spend || 0) || 0) : 0;
      const sales = ins ? sumReal(ins.actions, realList) : 0;

      out[campId] = {
        isCbo: true,
        name: '(CBO Campaign Budget)',
        campaign: campName,
        campaignId: campId,
        todaySpend: sp,
        todaySales: sales,
        state: stName,
        daily: cDaily,
        created_time: c.created_time || '',
        start_time: c.start_time || ''
      };
    }, dbgArr, acct.name)
  ]);
  return out;
}

// ─── RULE EVALUATORS ─────────────────────────────────────────────────────────
function pauseReasons(ad, cfg) {
  const reasons = [];
  const impr = ad.impressions;
  const clk = ad.clicks;
  const spend = ad.spend;
  const sales = ad.sales;
  const enough = impr >= cfg.minImprRates;
  const ctr = impr > 0 ? (clk / impr) * 100 : 0;
  const cpc = clk > 0 ? spend / clk : 0;

  if (sales === 0 && enough && clk > 0) {
    if (cpc > cfg.cpcKill) {
      reasons.push(`CPC ₹${round2(cpc)} > ₹${cfg.cpcKill} (kill switch — ignores CTR)`);
    } else {
      const ctrGood = ctr > cfg.ctrMin;
      const cpcGood = cpc < cfg.cpcMax;
      if (!ctrGood && !cpcGood) {
        reasons.push(`CTR ${round2(ctr)}% ≤ ${cfg.ctrMin}% AND CPC ₹${round2(cpc)} ≥ ₹${cfg.cpcMax}`);
      }
    }
  }
  if (spend >= cfg.noClickSpend && clk === 0) reasons.push(`₹${round2(spend)} spent, 0 link clicks`);
  if (impr >= cfg.noClickImpr && clk === 0) reasons.push(`${impr} impressions, 0 link clicks`);
  if (impr >= cfg.noSaleImpr && sales === 0) reasons.push(`${impr} impressions, 0 sales`);
  if (spend >= cfg.noSaleSpend && sales === 0) reasons.push(`₹${round2(spend)} spent, 0 sales`);

  if (sales >= 1) {
    const cpt = spend / sales;
    if (cpt >= cfg.cptMax) {
      const ctrGood = clk > 0 && ctr > cfg.ctrMin;
      const grace = ctrGood ? cfg.salesGrace : 0;
      const needed = Math.floor((impr - grace) / cfg.blockSize);
      if (needed > sales) {
        reasons.push(
          `sales pace: ${sales} sale(s) at ${impr} impr — need ≥${needed} (1 per ${cfg.blockSize}${grace ? ` impr, +${grace} CTR-good grace` : ' impr'}; CPT ₹${round2(cpt)} ≥ ₹${cfg.cptMax})`
        );
      }
    }
  }
  return reasons;
}

function pausedForAccount(state, acctName) {
  const out = [];
  const paused = state.paused || {};
  for (const [adId, rec] of Object.entries(paused)) {
    if (rec && rec.account === acctName) {
      out.push({ id: adId, adsetId: rec.adsetId || '', t: rec.t || 0 });
    }
  }
  return out;
}

function markPaused(state, adId, acctName, adsetId, meta = {}) {
  state.paused = state.paused || {};
  const existing = state.paused[adId];
  const t = (existing && existing.t) ? existing.t : Date.now();
  state.paused[adId] = {
    account: acctName,
    adsetId: adsetId || (existing && existing.adsetId) || '',
    t,
    adName: meta.adName || (existing && existing.adName) || '',
    campaign: meta.campaign || (existing && existing.campaign) || ''
  };
}

function unmarkPaused(state, adId) {
  if (state.paused) delete state.paused[adId];
}

async function unpauseCandidates(acct, cfg, state, realList, dbgArr = null) {
  const out = [];
  let recs = pausedForAccount(state, acct.name);
  if (!recs.length) return out;
  const now = Date.now();
  recs = recs.filter(r => {
    if (r.t && (now - r.t) > UNPAUSE_LOG_DAYS * 86400000) {
      unmarkPaused(state, r.id);
      return false;
    }
    return true;
  });
  if (!recs.length) return out;

  const flds = encodeURIComponent('name,effective_status,adset{id,name,effective_status},campaign{id,name},insights.date_preset(today){spend,actions,inline_link_clicks,impressions}');

  // Use Meta's multi-ID batch endpoint (?ids=a,b,c) so up to 45 ads take just 1 API call instead of 45
  for (let i = 0; i < recs.length; i += 45) {
    if (stopRulesRequested) throw new Error('STOPPED: Cancelled by user.');
    const chunk = recs.slice(i, i + 45);
    let batchMap = {};
    try {
      const idsParam = chunk.map(r => r.id).join(',');
      const url = `https://graph.facebook.com/${API_VERSION}/?ids=${encodeURIComponent(idsParam)}&fields=${flds}`;
      batchMap = await apiGet(url, acct.token, dbgArr, acct.name);
    } catch (e) {
      batchMap = {};
    }
    const settled = chunk.map(rec => {
      const ad = batchMap && batchMap[rec.id];
      return ad ? { adId: rec.id, ad } : { adId: rec.id, err: 'not returned' };
    });

    for (const item of settled) {
      if (item.err || !item.ad || item.ad.error) {
        if (item.ad && item.ad.error) unmarkPaused(state, item.adId);
        continue;
      }
      const ad = item.ad;
      const eff = String(ad.effective_status || '').toUpperCase();
      if (eff === 'ACTIVE') {
        unmarkPaused(state, item.adId);
        continue;
      }
      const campName = (ad.campaign && ad.campaign.name) || '';
      if (isCampaignExcluded(campName, ad.campaign && ad.campaign.id, 'autoApply', ad.adset && ad.adset.id)) continue;
      const adsetId = (ad.adset && ad.adset.id) || '';
      if (adsetId) markPaused(state, item.adId, acct.name, adsetId, { adName: ad.name, campaign: campName });
      if (ad.adset && ad.adset.effective_status && ad.adset.effective_status !== 'ACTIVE') continue;

      const ins = (ad.insights && ad.insights.data && ad.insights.data[0]) ? ad.insights.data[0] : {};
      const spendU = parseFloat(ins.spend || 0) || 0;
      if (spendU <= 0) continue;

      const impr = parseInt(ins.impressions || 0, 10) || 0;
      const clkU = parseInt(ins.inline_link_clicks || 0, 10) || 0;
      const sales = sumReal(ins.actions, realList);
      const ctrU = impr > 0 ? (clkU / impr) * 100 : 0;
      const cpcU = clkU > 0 ? spendU / clkU : 0;
      let why = null;

      if (sales > 0 && (clkU === 0 || cpcU <= cfg.unpauseCpcMax)) {
        const cptU = spendU / sales;
        const graceU = (clkU > 0 && ctrU > cfg.ctrMin) ? cfg.salesGrace : 0;
        const neededU = Math.floor((impr - graceU) / cfg.blockSize);
        if (cptU < cfg.unpauseCptMax || sales >= neededU) {
          why = `now shows ${sales} real sale(s) today (CPT ₹${round2(cptU)}) — turn back ON?`;
        }
      } else if (impr >= cfg.minImprRates && impr < cfg.noSaleImpr && spendU < cfg.noSaleSpend && clkU > 0 && cpcU <= cfg.cpcKill && (ctrU > cfg.ctrMin || cpcU < cfg.cpcMax)) {
        const stillFails = pauseReasons({ spend: spendU, impressions: impr, clicks: clkU, sales }, cfg);
        if (!stillFails.length) {
          const parts = [];
          if (ctrU > cfg.ctrMin) parts.push(`CTR ${round2(ctrU)}% > ${cfg.ctrMin}%`);
          if (cpcU < cfg.cpcMax) parts.push(`CPC ₹${round2(cpcU)} < ₹${cfg.cpcMax}`);
          why = `metrics recovered — ${parts.join(' · ')} — turn back ON?`;
        }
      }
      if (!why) continue;

      out.push({
        uid: `unpause_${item.adId}`,
        account: acct.name,
        state: resolveState(campName),
        campaign: campName,
        campaignId: (ad.campaign && ad.campaign.id) || '',
        adset: (ad.adset && ad.adset.name) || '',
        ad: ad.name || item.adId,
        action: 'UNPAUSE',
        type: 'unpause',
        id: item.adId,
        newBudget: '',
        adsetId,
        why,
        metrics: `impr ${impr} | clk ${clkU} | CTR ${round2(ctrU)}% | CPC ₹${round2(cpcU)} | ₹${round2(spendU)} | sales ${sales}`,
        stats: { impr, clicks: clkU, spend: spendU, sales, ctr: round2(ctrU), cpc: round2(cpcU) },
        result: ''
      });
    }
  }
  if (dbgArr) dbgArr.push({ at: new Date().toISOString(), step: acct.name, detail: `Unpause checked (${recs.length} watched), ${out.length} candidate(s)` });
  return out;
}

// ─── NIGHTLY 11:30 PM BUDGET DOWN ────────────────────────────────────────────
function isNightlyBudgetWindow() {
  const { hour, minute } = getLocalDateParts();
  return hour === 23 && minute >= 20 && minute <= 45;
}

function getAdSetAgeDays(timeStr) {
  if (!timeStr) return -1;
  let d = new Date(timeStr);
  if (Number.isNaN(d.getTime())) {
    const m = String(timeStr).match(/^(\d{4}-\d{2}-\d{2})/);
    if (!m) return -1;
    d = new Date(`${m[1]}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return -1;
  }
  const todayStr = getLocalDateParts(new Date()).dateStr;
  const targetStr = getLocalDateParts(d).dateStr;
  const tParts = todayStr.split('-').map(Number);
  const cParts = targetStr.split('-').map(Number);
  const dToday = Date.UTC(tParts[0], tParts[1] - 1, tParts[2]);
  const dTarget = Date.UTC(cParts[0], cParts[1] - 1, cParts[2]);
  return Math.round((dToday - dTarget) / (24 * 60 * 60 * 1000));
}

async function computeNightlyBudgetDown(cfg, state, dbgArr = null, onProgress = null, opts = {}) {
  const suggestions = [];
  const errors = [];
  const floorRs = Math.max(100, num(opts && opts.floorRs, 300));
  const targetPct = Math.max(5, Math.min(200, num(opts && opts.targetSpendPct, 80)));
  const targetUtilization = targetPct / 100;
  const minAgeDays = Math.max(0, parseInt((opts && opts.minAgeDays) ?? 3, 10) || 0);
  const datePreset = (opts && opts.datePreset === 'yesterday') ? 'yesterday' : 'today';
  const skipSpendRs = Math.max(0, num(opts && opts.skipAboveSpendRs, 0));
  const rawCptMode = String((opts && opts.skipCptMode) || 'none').toLowerCase();
  const skipCptMode = ['lt', 'gt'].includes(rawCptMode) ? rawCptMode : 'none';
  const skipCptRs = Math.max(0, num(opts && opts.skipCptRs, 0));
  const skipCombineMode = String((opts && opts.skipCombineMode) || 'or').toLowerCase() === 'and' ? 'and' : 'or';
  const accts = filterAccountsScope(accountsToRun(cfg), opts && opts.accounts);

  let doneCount = 0;
  await mapAccountsBounded(accts, async acct => {
    if (stopRulesRequested) throw new Error('STOPPED: Cancelled by user.');
    let adsets;
    try {
      adsets = (opts && opts.mockAdsetsByAcct && opts.mockAdsetsByAcct[acct.name])
        ? opts.mockAdsetsByAcct[acct.name]
        : await fetchAdSets(acct, cfg, dbgArr, datePreset);
    } catch (e) {
      errors.push(`${acct.name} adsets: ${e.message}`);
      return;
    }

    for (const [asid, as] of Object.entries(adsets)) {
      const targetAdsetId = as.isCbo ? '' : asid;
      if (as.daily == null || isCampaignExcluded(as.campaign, as.campaignId, 'nightlyCut', targetAdsetId)) continue;
      const effectiveTime = (as.start_time && as.start_time > as.created_time) ? as.start_time : (as.created_time || as.start_time);
      const ageDays = getAdSetAgeDays(effectiveTime);
      if (ageDays < minAgeDays) {
        if (dbgArr) dbgArr.push({ at: new Date().toISOString(), step: 'NIGHTLY_RULE', detail: `${as.name} (${asid}) skipped — age ${ageDays >= 0 ? ageDays + 'd' : 'unknown'} (< ${minAgeDays}d)` });
        continue;
      }

      const curPaise = as.daily;
      const curRs = curPaise / CURRENCY_DIVISOR;
      const spendRs = num(as.todaySpend, 0);
      const sales = Math.max(0, num(as.todaySales, 0));
      const cpt = sales > 0 ? (spendRs / sales) : null;

      // Protection / Exclude rule: skip cutting if Spend >= threshold OR/AND CPT meets condition
      const hasSpendRule = skipSpendRs > 0;
      const hasCptRule = skipCptMode !== 'none' && skipCptRs > 0;
      if (hasSpendRule || hasCptRule) {
        const spendMatch = hasSpendRule && (spendRs >= skipSpendRs);
        let cptMatch = false;
        if (hasCptRule) {
          if (skipCptMode === 'lt') cptMatch = (cpt !== null && cpt < skipCptRs);
          else if (skipCptMode === 'gt') cptMatch = (spendRs > 0 && (cpt === null || cpt > skipCptRs));
        }
        const shouldSkip = (hasSpendRule && hasCptRule)
          ? (skipCombineMode === 'and' ? (spendMatch && cptMatch) : (spendMatch || cptMatch))
          : (spendMatch || cptMatch);
        if (shouldSkip) {
          const cptLabel = cpt !== null ? `₹${round2(cpt)}` : '0-sale';
          const reasonParts = [];
          if (spendMatch) reasonParts.push(`spend ₹${round2(spendRs)} ≥ ₹${skipSpendRs}`);
          if (cptMatch) reasonParts.push(`CPT ${cptLabel} ${skipCptMode === 'lt' ? '<' : '>'} ₹${skipCptRs}`);
          if (dbgArr) dbgArr.push({ at: new Date().toISOString(), step: 'NIGHTLY_SKIP_PROTECTED', detail: `${acct.name} · ${as.name} (${asid}) NOT cut — ${reasonParts.join(skipCombineMode === 'and' ? ' & ' : ' / ')}` });
          continue;
        }
      }

      if (spendRs < curRs * targetUtilization) {
        const targetRs = spendRs / targetUtilization;
        const newRs = Math.round(Math.max(floorRs, targetRs));
        const newPaise = newRs * CURRENCY_DIVISOR;

        if (newPaise < curPaise) {
          const cptMetric = cpt !== null ? ` · CPT ₹${round2(cpt)}` : '';
          suggestions.push({
            uid: `nightly_${asid}`,
            account: acct.name,
            state: as.state || resolveState(as.campaign),
            campaign: as.campaign,
            campaignId: as.campaignId,
            adset: as.name,
            isCbo: !!as.isCbo,
            ad: as.isCbo ? '(11:30 PM CBO budget cut)' : '(11:30 PM budget cut)',
            action: as.isCbo ? 'LOWER CBO BUDGET' : 'LOWER BUDGET',
            type: 'budget',
            subtype: 'nightly_down',
            id: asid,
            adsetId: targetAdsetId,
            newBudget: newPaise,
            currentBudgetRs: round2(curRs),
            newBudgetRs: newRs,
            why: `11:30 PM${as.isCbo ? ' [CBO]' : ''} rule: ₹${round2(spendRs)} spend (<${targetPct}% of ₹${round2(curRs)}, age ${ageDays}d${cptMetric}) → set budget to ₹${newRs}${newRs === floorRs ? ` (₹${floorRs} floor)` : ` (${targetPct}% target)`}`,
            metrics: `${as.isCbo ? 'CBO ' : ''}budget ₹${round2(curRs)} | ${datePreset} spend ₹${round2(spendRs)}${cptMetric} | age ${ageDays}d`,
            stats: { spend: spendRs, sales, cpt: cpt !== null ? round2(cpt) : null, budget: curRs, ageDays, isCbo: !!as.isCbo },
            result: ''
          });
        }
      }
    }
    doneCount++;
    if (onProgress) onProgress(Math.round((doneCount / Math.max(1, accts.length)) * 100), `11:30 PM Budget scan: ${doneCount}/${accts.length} accounts...`);
  }, 3);
  return { suggestions, errors };
}

// ─── RULE 1: BUDGET RAISE (3-HOUR GAP) ───────────────────────────────────────
function readCurrentHourBudgetRule(rs, cfg) {
  const { hour } = getLocalDateParts();
  let trig = cfg.budgetTrig;
  let inc = cfg.budgetInc;
  const row = Array.isArray(rs.hourlyBudgetConfig) ? rs.hourlyBudgetConfig.find(r => r.hour === hour) : null;
  if (row) {
    if (num(row.triggerPct, 0) > 0) trig = num(row.triggerPct) / 100;
    if (num(row.increasePct, 0) > 0) inc = num(row.increasePct) / 100;
  }
  return { trig, inc, hour, trigPct: Math.round(trig * 100), incPct: Math.round(inc * 100) };
}

async function computeBudgetRaises(rs, cfg, dbgArr = null, onProgress = null, opts = {}) {
  const suggestions = [];
  const errors = [];
  const bh = readCurrentHourBudgetRule(rs, cfg);
  const { dateStr } = getLocalDateParts();
  if (rs.state.origDay !== dateStr) {
    rs.state.origDay = dateStr;
    rs.state.orig = {};
  }
  const now = Date.now();
  const gapMin = Math.max(5, num(cfg.budgetGapMinutes, DEFAULT_BUDGET_GAP_MIN));
  const gapMs = Math.max(60 * 1000, gapMin * 60 * 1000 - 60 * 1000);
  const bAutoSched = (rs.schedules && rs.schedules.budgetAuto) || {};
  const accts = filterAccountsScope(accountsToRun(cfg), bAutoSched.accounts);
  const minSalesReq = Math.max(1, parseInt(bAutoSched.minSales || 1, 10) || 1);
  const stepPerSaleRs = Math.max(50, num(bAutoSched.stepPerSaleRs, 300));
  const hardMaxCapRs = Math.max(0, num(bAutoSched.maxBudgetCapRs, 0));

  let doneCount = 0;
  await mapAccountsBounded(accts, async acct => {
    if (stopRulesRequested) throw new Error('STOPPED: Cancelled by user.');
    let adsets;
    try {
      adsets = (opts && opts.mockAdsetsByAcct && opts.mockAdsetsByAcct[acct.name])
        ? opts.mockAdsetsByAcct[acct.name]
        : await fetchAdSets(acct, cfg, dbgArr);
    } catch (e) {
      errors.push(`${acct.name} adsets: ${e.message}`);
      return;
    }

    for (const [asid, as] of Object.entries(adsets)) {
      const targetAdsetId = as.isCbo ? '' : asid;
      if (as.daily == null || isCampaignExcluded(as.campaign, as.campaignId, 'budgetAuto', targetAdsetId)) continue;
      const curPaise = as.daily;
      const curRs = curPaise / CURRENCY_DIVISOR;
      if (rs.state.orig[asid] == null || curPaise < rs.state.orig[asid]) {
        rs.state.orig[asid] = curPaise;
      }
      const origPaise = num(rs.state.orig[asid], curPaise);
      const origRs = origPaise / CURRENCY_DIVISOR;

      const lastBgt = num(rs.state.bgtLast[asid], 0);
      if (lastBgt && (now - lastBgt) < gapMs) {
        const elapsedMin = Math.round((now - lastBgt) / 60000);
        if (dbgArr) dbgArr.push({ at: new Date().toISOString(), step: 'BUDGET_COOLDOWN', detail: `${as.name} (${asid}) skipped — raised ${elapsedMin}m ago (< ${gapMin}m gap)` });
        continue;
      }

      const wholeSales = Math.floor(Math.max(0, num(as.todaySales, 0)));
      if (wholeSales < minSalesReq) {
        if (dbgArr) dbgArr.push({ at: new Date().toISOString(), step: 'BUDGET_SALES_GATE', detail: `${as.campaign} ${as.name} (${asid}) skipped — ${wholeSales} order(s) today (requires ≥${minSalesReq})` });
        continue;
      }
      // Strict order cap rule:
      // - ABO (₹300 base): 1 order -> max ₹600, 2 orders -> max ₹900: (wholeSales + 1) * stepPerSaleRs
      // - CBO: same tier when started <= stepPerSaleRs, else starting budget + wholeSales * stepPerSaleRs
      const baseCapRs = (wholeSales + 1) * stepPerSaleRs;
      const tierMaxRs = as.isCbo && origRs > stepPerSaleRs
        ? Math.max(baseCapRs, Math.round(origRs) + wholeSales * stepPerSaleRs)
        : baseCapRs;
      const maxAllowedRs = hardMaxCapRs > 0 ? Math.min(tierMaxRs, hardMaxCapRs) : tierMaxRs;
      const maxCapPaise = maxAllowedRs * CURRENCY_DIVISOR;
      if (curRs >= maxAllowedRs) {
        if (dbgArr) dbgArr.push({ at: new Date().toISOString(), step: 'BUDGET_CAP_REACHED', detail: `${as.name} (${asid}) stopped — budget ₹${round2(curRs)} reached max ₹${maxAllowedRs} for ${wholeSales} order(s)` });
        continue;
      }

      if (as.todaySpend >= curRs * bh.trig) {
        const rawNewPaise = curPaise + Math.round(origPaise * bh.inc);
        const newPaise = Math.min(rawNewPaise, maxCapPaise);
        if (newPaise <= curPaise) continue;
        const newRs = round2(newPaise / CURRENCY_DIVISOR);
        suggestions.push({
          uid: `bgt_${asid}`,
          account: acct.name,
          state: as.state || resolveState(as.campaign),
          campaign: as.campaign,
          campaignId: as.campaignId,
          adset: as.name,
          isCbo: !!as.isCbo,
          ad: as.isCbo ? '(CBO Campaign Budget raise)' : '(Budget raise)',
          action: as.isCbo ? 'RAISE CBO BUDGET' : 'RAISE BUDGET',
          type: 'budget',
          subtype: 'raise',
          id: asid,
          adsetId: targetAdsetId,
          newBudget: newPaise,
          currentBudgetRs: round2(curRs),
          newBudgetRs: newRs,
          why: `${as.isCbo ? '[CBO] ' : ''}${wholeSales} order(s) (max cap ₹${maxAllowedRs}) · ₹${round2(as.todaySpend)} ≥ ${Math.round(bh.trig * 100)}% of ₹${round2(curRs)} → +${Math.round(bh.inc * 100)}% orig → ₹${newRs}`,
          metrics: `${as.isCbo ? 'CBO ' : ''}budget ₹${round2(curRs)} | orders ${wholeSales} | cap ₹${maxAllowedRs} | spend ₹${round2(as.todaySpend)}`,
          stats: { spend: as.todaySpend, sales: wholeSales, budget: curRs, origBudget: origRs, maxCap: maxAllowedRs, isCbo: !!as.isCbo },
          result: ''
        });
      }
    }
    doneCount++;
    if (onProgress) onProgress(Math.round((doneCount / Math.max(1, accts.length)) * 100), `Budget scan (${bh.hour}:00): ${doneCount}/${accts.length} accounts...`);
  }, 6);
  return { suggestions, errors, hourInfo: bh };
}

// ─── RULE 1B: HOURLY CPT BUDGET SCALING (TIME + BALANCE CEILING + CPT) ─────
function isHourInWindow(hour, startHour, endHour) {
  const h = ((parseInt(hour, 10) || 0) % 24 + 24) % 24;
  const s = Math.max(0, Math.min(24, parseInt(startHour, 10) || 0));
  const e = Math.max(0, Math.min(24, parseInt(endHour, 10) || 0));
  if (s === e || (s === 0 && e === 24)) return true;
  if (s < e) return h >= s && h < e;
  return h >= s || h < e;
}

function normalizeHourlyCptScaleSettings(raw = {}) {
  const s = { ...DEFAULT_CPT_SCALE_CONFIG, ...(raw && typeof raw === 'object' ? raw : {}) };
  const clampInt = (v, min, max, def) => {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def;
  };
  const clampNum = (v, min, max, def) => {
    const n = parseFloat(v);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def;
  };
  return {
    ...s,
    enabled: !!s.enabled,
    intervalMin: clampInt(s.intervalMin, 15, 720, 60),
    startHour: clampInt(s.startHour, 0, 23, 4),
    endHour: clampInt(s.endHour, 1, 24, 21),
    morningStartHour: clampInt(s.morningStartHour, 0, 23, 4),
    morningEndHour: clampInt(s.morningEndHour, 1, 24, 12),
    accounts: normalizeAccountsSetting(s.accounts),
    maxBudgetRs: clampNum(s.maxBudgetRs, 300, 100000, 3500),
    maxCptRs: clampNum(s.maxCptRs, 50, 5000, 300),
    lowCptRs: clampNum(s.lowCptRs, 0, 5000, 200),
    minSales: clampInt(s.minSales, 1, 100, 1),
    requireNewSale: s.requireNewSale !== false,
    boostMode: ['both', 'time', 'cpt'].includes(String(s.boostMode || '').toLowerCase()) ? String(s.boostMode).toLowerCase() : 'both',
    morningBoostPct: clampNum(s.morningBoostPct, 1, 100, 15),
    dayBoostPct: clampNum(s.dayBoostPct, 1, 100, 10),
    morningMinSpendPct: clampNum(s.morningMinSpendPct, 0, 500, 20),
    dayMinSpendPct: clampNum(s.dayMinSpendPct, 0, 500, 60),
    cooldownMin: clampInt(s.cooldownMin, 5, 1440, 60)
  };
}

async function computeHourlyCptScale(rs, cfg, dbgArr = null, onProgress = null, opts = {}) {
  const suggestions = [];
  const errors = [];
  const sc = normalizeHourlyCptScaleSettings(rs && rs.schedules && rs.schedules.hourlyCptScale);
  const localParts = getLocalDateParts();
  const dateStr = (opts && opts.dateOverride) ? opts.dateOverride : localParts.dateStr;
  const { hour } = (opts && Number.isInteger(opts.hourOverride)) ? { hour: opts.hourOverride } : localParts;
  if (!rs.state) rs.state = {};
  if (rs.state.cptScaleSalesDay !== dateStr) {
    rs.state.cptScaleSalesDay = dateStr;
    rs.state.cptScaleLastSales = {};
  }
  if (!rs.state.cptScaleLastSales || typeof rs.state.cptScaleLastSales !== 'object') {
    rs.state.cptScaleLastSales = {};
  }
  const inActiveWindow = isHourInWindow(hour, sc.startHour, sc.endHour);
  const inMorning = isHourInWindow(hour, sc.morningStartHour, sc.morningEndHour);
  const now = (opts && opts.nowOverride) ? Number(opts.nowOverride) : Date.now();
  const gapMs = Math.max(60 * 1000, sc.cooldownMin * 60 * 1000 - 60 * 1000);

  const accts = filterAccountsScope(accountsToRun(cfg), sc.accounts);

  let doneCount = 0;
  await mapAccountsBounded(accts, async acct => {
    if (stopRulesRequested) throw new Error('STOPPED: Cancelled by user.');
    let adsets;
    try {
      adsets = (opts && opts.mockAdsetsByAcct && opts.mockAdsetsByAcct[acct.name])
        ? opts.mockAdsetsByAcct[acct.name]
        : await fetchAdSets(acct, cfg, dbgArr);
    } catch (e) {
      errors.push(`${acct.name} adsets: ${e.message}`);
      return;
    }

    for (const [asid, as] of Object.entries(adsets || {})) {
      const targetAdsetId = as.isCbo ? '' : asid;
      if (as.daily == null || isCampaignExcluded(as.campaign, as.campaignId, 'hourlyCptScale', targetAdsetId)) continue;
      const curPaise = as.daily;
      const curRs = curPaise / CURRENCY_DIVISOR;

      // Balance / Ceiling gate: stop scaling high budgets (e.g. ₹3,000–₹4,000+)
      if (curRs >= sc.maxBudgetRs) {
        if (dbgArr) dbgArr.push({ at: new Date().toISOString(), step: 'CPT_SCALE_CAP', detail: `${as.name} (${asid}) skipped — budget ₹${round2(curRs)} ≥ cap ₹${sc.maxBudgetRs}` });
        continue;
      }

      const lastBgt = num(rs.state && rs.state.bgtLast && rs.state.bgtLast[asid], 0);
      if (lastBgt && (now - lastBgt) < gapMs) {
        const elapsedMin = Math.round((now - lastBgt) / 60000);
        if (dbgArr) dbgArr.push({ at: new Date().toISOString(), step: 'CPT_SCALE_COOLDOWN', detail: `${as.name} (${asid}) skipped — raised ${elapsedMin}m ago (< ${sc.cooldownMin}m gap)` });
        continue;
      }

      const sales = num(as.todaySales, 0);
      const wholeSales = Math.floor(Math.max(0, sales));
      if (wholeSales < Math.max(1, sc.minSales)) {
        if (dbgArr) dbgArr.push({ at: new Date().toISOString(), step: 'CPT_SCALE_SALES_GATE', detail: `${as.name} (${asid}) skipped — ${wholeSales} sale(s) < min ${sc.minSales}` });
        continue;
      }
      const prevScaledSales = Math.floor(Math.max(0, num(rs.state.cptScaleLastSales[asid], 0)));
      if (sc.requireNewSale !== false && wholeSales <= prevScaledSales) {
        if (dbgArr) dbgArr.push({ at: new Date().toISOString(), step: 'CPT_SCALE_NO_NEW_SALES', detail: `${as.name} (${asid}) skipped — still at ${wholeSales} sale(s) (no new order since last raise at ${prevScaledSales})` });
        continue;
      }

      const spend = num(as.todaySpend, 0);
      const cpt = spend / Math.max(1, sales);
      if (!(cpt < sc.maxCptRs)) {
        if (dbgArr) dbgArr.push({ at: new Date().toISOString(), step: 'CPT_SCALE_CPT_GATE', detail: `${as.name} (${asid}) skipped — CPT ₹${round2(cpt)} ≥ ₹${sc.maxCptRs}` });
        continue;
      }

      const minSpendPct = inMorning ? sc.morningMinSpendPct : sc.dayMinSpendPct;
      if (minSpendPct > 0 && spend < curRs * (minSpendPct / 100)) {
        if (dbgArr) dbgArr.push({ at: new Date().toISOString(), step: 'CPT_SCALE_PACE_GATE', detail: `${as.name} (${asid}) skipped — spend ₹${round2(spend)} < ${minSpendPct}% of ₹${round2(curRs)}` });
        continue;
      }

      const isLowCpt = sc.lowCptRs > 0 && cpt < sc.lowCptRs;
      let incPct = sc.dayBoostPct;
      if (sc.boostMode === 'time') incPct = inMorning ? sc.morningBoostPct : sc.dayBoostPct;
      else if (sc.boostMode === 'cpt') incPct = isLowCpt ? sc.morningBoostPct : sc.dayBoostPct;
      else incPct = (inMorning || isLowCpt) ? sc.morningBoostPct : sc.dayBoostPct;

      const rawNewRs = Math.round(curRs * (1 + incPct / 100));
      const newRs = Math.min(sc.maxBudgetRs, rawNewRs);
      const newPaise = Math.round(newRs * CURRENCY_DIVISOR);
      if (newPaise <= curPaise) continue;

      const winTag = inMorning ? `Morning ${sc.morningStartHour}-${sc.morningEndHour}h` : `Day ${sc.startHour}-${sc.endHour}h`;
      const outsideNote = !inActiveWindow ? ` [Outside active window ${sc.startHour}-${sc.endHour}h]` : '';
      const newOrderDelta = wholeSales - prevScaledSales;
      const orderTag = sc.requireNewSale !== false ? `+${newOrderDelta} new → ${wholeSales}s` : `${wholeSales}s`;
      suggestions.push({
        uid: `cptscale_${asid}`,
        account: acct.name,
        state: as.state || resolveState(as.campaign),
        campaign: as.campaign,
        campaignId: as.campaignId,
        adset: as.name,
        isCbo: !!as.isCbo,
        ad: as.isCbo ? '(Hourly CPT Scale CBO)' : '(Hourly CPT Scale)',
        action: as.isCbo ? `CPT SCALE CBO +${incPct}%` : `CPT SCALE +${incPct}%`,
        type: 'budget',
        subtype: 'cpt_scale',
        id: asid,
        adsetId: targetAdsetId,
        newBudget: newPaise,
        currentBudgetRs: round2(curRs),
        newBudgetRs: round2(newRs),
        why: `${as.isCbo ? '[CBO] ' : ''}${winTag} · ${orderTag} · CPT ₹${round2(cpt)} < ₹${sc.maxCptRs} (₹${round2(spend)}) → +${incPct}% (cap ₹${sc.maxBudgetRs}) → ₹${round2(newRs)}${outsideNote}`,
        metrics: `${as.isCbo ? 'CBO ' : ''}₹${round2(curRs)} | CPT ₹${round2(cpt)} | ${orderTag} | cap ₹${sc.maxBudgetRs}`,
        stats: { spend, sales: wholeSales, prevScaledSales, cpt: round2(cpt), budget: curRs, maxCap: sc.maxBudgetRs, incPct, isCbo: !!as.isCbo },
        result: ''
      });
    }
    doneCount++;
    if (onProgress) onProgress(Math.round((doneCount / Math.max(1, accts.length)) * 100), `Hourly CPT Scale (${hour}:00 IST): ${doneCount}/${accts.length} accounts...`);
  }, 6);

  return { suggestions, errors, settings: sc, hour, inActiveWindow, inMorning };
}

// ─── RULE: SHOPIFY ORDER-BY-ORDER BUDGET SCALING (12:00 PM+ TIERED +25% / +15%) ─
function normalizeShopifyOrderScaleSettings(raw = {}) {
  const s = { ...DEFAULT_SHOPIFY_ORDER_SCALE_CONFIG, ...(raw && typeof raw === 'object' ? raw : {}) };
  const clampInt = (v, min, max, def) => {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def;
  };
  const clampNum = (v, min, max, def) => {
    const n = parseFloat(v);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def;
  };
  return {
    ...s,
    enabled: !!s.enabled,
    pollIntervalMin: clampInt(s.pollIntervalMin, 1, 60, 5),
    startHour: clampInt(s.startHour, 0, 23, 12),
    endHour: clampInt(s.endHour, 1, 24, 24),
    includeEarlierToday: s.includeEarlierToday !== false,
    accounts: normalizeAccountsSetting(s.accounts),
    splitBudgetRs: clampNum(s.splitBudgetRs, 100, 50000, 1000),
    lowBoostPct: clampNum(s.lowBoostPct, 1, 200, 25),
    highBoostPct: clampNum(s.highBoostPct, 1, 200, 15),
    maxBudgetCapRs: clampNum(s.maxBudgetCapRs, 300, 100000, 3500),
    maxCptRs: clampNum(s.maxCptRs, 0, 10000, 0),
    cooldownMin: clampInt(s.cooldownMin, 0, 1440, 0),
    enabledAtIso: s.enabledAtIso ? String(s.enabledAtIso) : ''
  };
}

async function computeShopifyOrderScale(rs, cfg, dbgArr = null, onProgress = null, opts = {}) {
  const suggestions = [];
  const errors = [];
  const baselineOrderIds = [];
  const sc = normalizeShopifyOrderScaleSettings(rs && rs.schedules && rs.schedules.shopifyOrderScale);
  const localParts = getLocalDateParts();
  const dateStr = (opts && opts.dateOverride) ? opts.dateOverride : localParts.dateStr;
  const { hour } = (opts && Number.isInteger(opts.hourOverride)) ? { hour: opts.hourOverride } : localParts;

  if (!rs.state) rs.state = {};
  if (rs.state.shopifyOrderDay !== dateStr) {
    rs.state.shopifyOrderDay = dateStr;
    rs.state.shopifyProcessedOrders = {};
  }
  if (!rs.state.shopifyProcessedOrders || typeof rs.state.shopifyProcessedOrders !== 'object') {
    rs.state.shopifyProcessedOrders = {};
  }

  const inActiveWindow = isHourInWindow(hour, sc.startHour, sc.endHour);
  const includeEarlierToday = sc.includeEarlierToday !== false;
  const dayStartIso = `${dateStr}T00:00:00+05:30`;
  const dayStartMs = Date.parse(dayStartIso) || 0;
  const startIso = `${dateStr}T${String(sc.startHour).padStart(2, '0')}:00:00+05:30`;
  const startMs = Date.parse(startIso) || 0;
  const scanSinceIso = includeEarlierToday ? dayStartIso : startIso;
  const effectiveStartMs = includeEarlierToday ? dayStartMs : startMs;
  const enabledAtMs = sc.enabledAtIso ? (Date.parse(sc.enabledAtIso) || 0) : 0;

  let shopOrders = [];
  let shopConfigured = true;
  if (opts && Array.isArray(opts.mockOrders)) {
    shopOrders = [...opts.mockOrders].sort((a, b) => (a.createdMs || 0) - (b.createdMs || 0));
  } else {
    const res = await fetchRecentShopifyOrders({ sinceIso: scanSinceIso });
    shopConfigured = !!(res && res.configured);
    if (!shopConfigured) {
      return { suggestions, errors: ['Shopify store is not configured yet (open Settings → Shopify Connect).'], settings: sc, hour, inActiveWindow, totalOrdersScanned: 0, baselineOrderIds };
    }
    shopOrders = (res && res.orders) || [];
  }

  const pendingOrders = [];
  for (const ord of shopOrders) {
    if (!ord || !ord.id) continue;
    const oid = String(ord.id);
    if (rs.state.shopifyProcessedOrders[oid]) continue;
    const oMs = ord.createdMs || (ord.createdAt ? Date.parse(ord.createdAt) : 0) || 0;
    if (effectiveStartMs && oMs && oMs < effectiveStartMs) continue;
    if (!includeEarlierToday && opts && opts.apply && enabledAtMs && oMs && oMs < (enabledAtMs - 120000)) {
      baselineOrderIds.push(oid);
      continue;
    }
    pendingOrders.push(ord);
  }

  if (!pendingOrders.length) {
    return { suggestions, errors, settings: sc, hour, inActiveWindow, totalOrdersScanned: shopOrders.length, baselineOrderIds };
  }

  const accts = filterAccountsScope(accountsToRun(cfg), sc.accounts);
  const adsetById = new Map();
  const cboCampById = new Map();
  const aboCampSets = new Map();

  let doneCount = 0;
  await mapAccountsBounded(accts, async acct => {
    if (stopRulesRequested) throw new Error('STOPPED: Cancelled by user.');
    let adsets;
    try {
      adsets = (opts && opts.mockAdsetsByAcct && opts.mockAdsetsByAcct[acct.name])
        ? opts.mockAdsetsByAcct[acct.name]
        : await fetchAdSets(acct, cfg, dbgArr);
    } catch (e) {
      errors.push(`${acct.name} adsets: ${e.message}`);
      return;
    }
    for (const [asid, as] of Object.entries(adsets || {})) {
      if (as.daily == null) continue;
      const entry = { acct, asid: String(asid), as };
      adsetById.set(String(asid), entry);
      const cid = String(as.campaignId || '');
      if (cid) {
        if (as.isCbo) {
          if (!cboCampById.has(cid)) cboCampById.set(cid, entry);
        } else {
          if (!aboCampSets.has(cid)) aboCampSets.set(cid, []);
          aboCampSets.get(cid).push(entry);
        }
      }
    }
    doneCount++;
    if (onProgress) onProgress(Math.round((doneCount / Math.max(1, accts.length)) * 80), `Shopify Order Scale: scanned ${doneCount}/${accts.length} accounts...`);
  }, 6);

  const resolveOrderTarget = ord => {
    if (ord.adsetKey && adsetById.has(String(ord.adsetKey))) return adsetById.get(String(ord.adsetKey));
    if (ord.campaignKey && cboCampById.has(String(ord.campaignKey))) return cboCampById.get(String(ord.campaignKey));
    if (ord.campaignKey && aboCampSets.has(String(ord.campaignKey))) {
      const l = aboCampSets.get(String(ord.campaignKey));
      if (l && l.length === 1) return l[0];
    }
    return null;
  };

  const shopOrdersByEntity = new Map();
  for (const ord of shopOrders) {
    const oMs = ord.createdMs || (ord.createdAt ? Date.parse(ord.createdAt) : 0) || 0;
    if (effectiveStartMs && oMs && oMs < effectiveStartMs) continue;
    const tgt = resolveOrderTarget(ord);
    if (tgt) {
      const ek = tgt.as.isCbo ? `camp_${tgt.as.campaignId}` : `adset_${tgt.asid}`;
      shopOrdersByEntity.set(ek, (shopOrdersByEntity.get(ek) || 0) + 1);
    }
  }

  const runningBudgetRs = new Map();
  const lastRaisedMsByKey = new Map();
  const planByKey = new Map();
  const now = (opts && opts.nowOverride) ? Number(opts.nowOverride) : Date.now();
  const cooldownMs = sc.cooldownMin > 0 ? Math.max(60 * 1000, sc.cooldownMin * 60 * 1000) : 0;

  for (const ord of pendingOrders) {
    const target = resolveOrderTarget(ord);

    if (!target) {
      if (dbgArr) dbgArr.push({ at: new Date().toISOString(), step: 'SHOPIFY_ORDER_UNMAPPED', detail: `Order ${ord.name} (campaign=${ord.campaignKey || '-'}, adset=${ord.adsetKey || '-'}) skipped — no matching active Ad Set/CBO in ${sc.accounts}` });
      continue;
    }

    const { acct, asid, as } = target;
    const targetAdsetId = as.isCbo ? '' : asid;
    if (isCampaignExcluded(as.campaign, as.campaignId, 'shopifyOrderScale', targetAdsetId)) continue;

    const entityKey = as.isCbo ? `camp_${as.campaignId}` : `adset_${asid}`;
    const initRs = as.daily / CURRENCY_DIVISOR;
    const curRs = runningBudgetRs.has(entityKey) ? runningBudgetRs.get(entityKey) : initRs;

    if (curRs >= sc.maxBudgetCapRs) {
      if (dbgArr) dbgArr.push({ at: new Date().toISOString(), step: 'SHOPIFY_ORDER_CAP', detail: `Order ${ord.name} → ${as.name} (${asid}) skipped — budget ₹${round2(curRs)} ≥ cap ₹${sc.maxBudgetCapRs}` });
      continue;
    }

    if (sc.maxCptRs > 0) {
      const effectiveSales = Math.max(num(as.todaySales, 0), shopOrdersByEntity.get(entityKey) || 1);
      const cpt = num(as.todaySpend, 0) / Math.max(1, effectiveSales);
      if (!(cpt < sc.maxCptRs)) {
        if (dbgArr) dbgArr.push({ at: new Date().toISOString(), step: 'SHOPIFY_ORDER_CPT_GATE', detail: `Order ${ord.name} → ${as.name} skipped — CPT ₹${round2(cpt)} ≥ ₹${sc.maxCptRs}` });
        continue;
      }
    }

    const ordMs = ord.createdMs || now;
    if (cooldownMs > 0) {
      const lastBgt = lastRaisedMsByKey.has(entityKey) ? lastRaisedMsByKey.get(entityKey) : num(rs.state && rs.state.bgtLast && rs.state.bgtLast[asid], 0);
      if (lastBgt && (ordMs - lastBgt) < cooldownMs) {
        if (dbgArr) dbgArr.push({ at: new Date().toISOString(), step: 'SHOPIFY_ORDER_COOLDOWN', detail: `Order ${ord.name} → ${as.name} skipped (< ${sc.cooldownMin}m cooldown)` });
        continue;
      }
    }

    // Tiered rule: > splitBudgetRs (default ₹1,000) -> +highBoostPct (15%), <= splitBudgetRs -> +lowBoostPct (25%)
    const incPct = (curRs > sc.splitBudgetRs) ? sc.highBoostPct : sc.lowBoostPct;
    const rawNewRs = Math.round(curRs * (1 + incPct / 100));
    const newRs = Math.min(sc.maxBudgetCapRs, rawNewRs);
    if (newRs <= curRs) continue;

    runningBudgetRs.set(entityKey, newRs);
    lastRaisedMsByKey.set(entityKey, ordMs);

    let plan = planByKey.get(entityKey);
    if (!plan) {
      plan = {
        entityKey,
        acct,
        asid,
        as,
        targetAdsetId,
        startBudgetRs: initRs,
        endBudgetRs: newRs,
        steps: [],
        orderIds: [],
        orderNames: []
      };
      planByKey.set(entityKey, plan);
    }
    plan.endBudgetRs = newRs;
    plan.steps.push(`${ord.name} (+${incPct}%: ₹${round2(curRs)}→₹${round2(newRs)})`);
    plan.orderIds.push(String(ord.id));
    plan.orderNames.push(ord.name);
  }

  for (const plan of planByKey.values()) {
    const { acct, asid, as, targetAdsetId, startBudgetRs, endBudgetRs, steps, orderIds, orderNames } = plan;
    const newPaise = Math.round(endBudgetRs * CURRENCY_DIVISOR);
    const totalPct = startBudgetRs > 0 ? Math.round(((endBudgetRs - startBudgetRs) / startBudgetRs) * 100) : 0;
    const outsideNote = !inActiveWindow ? ` [Outside ${sc.startHour}-${sc.endHour}h IST]` : '';
    suggestions.push({
      uid: `shopscale_${asid}`,
      account: acct.name,
      state: as.state || resolveState(as.campaign),
      campaign: as.campaign,
      campaignId: as.campaignId,
      adset: as.name,
      isCbo: !!as.isCbo,
      ad: as.isCbo ? '(Shopify Order Scale CBO)' : '(Shopify Order Scale)',
      action: `${as.isCbo ? 'SHOPIFY CBO' : 'SHOPIFY SCALE'} +${totalPct}%`,
      type: 'budget',
      subtype: 'shopify_order_scale',
      id: asid,
      adsetId: targetAdsetId,
      newBudget: newPaise,
      currentBudgetRs: round2(startBudgetRs),
      newBudgetRs: round2(endBudgetRs),
      orderIds,
      orderNames,
      why: `${as.isCbo ? '[CBO] ' : ''}${orderNames.length} Shopify order(s): ${steps.join(' ; ')} (cap ₹${sc.maxBudgetCapRs}, ≤₹${sc.splitBudgetRs}: +${sc.lowBoostPct}%, >₹${sc.splitBudgetRs}: +${sc.highBoostPct}%)${outsideNote}`,
      metrics: `${as.isCbo ? 'CBO ' : ''}₹${round2(startBudgetRs)} → ₹${round2(endBudgetRs)} | ${orderNames.join(', ')}`,
      stats: { spend: num(as.todaySpend, 0), sales: num(as.todaySales, 0), budget: startBudgetRs, newBudget: endBudgetRs, orders: orderNames.length, maxCap: sc.maxBudgetCapRs, isCbo: !!as.isCbo },
      result: ''
    });
  }

  return { suggestions, errors, settings: sc, hour, inActiveWindow, totalOrdersScanned: shopOrders.length, baselineOrderIds };
}

// ─── MANUAL & NIGHTLY SALES-BASED BUDGET CUT (₹300/ORDER TIER, FLOOR ₹300) ────
async function computeSalesBudgetCut(cfg, state, dbgArr = null, onProgress = null, opts = {}) {
  const suggestions = [];
  const errors = [];
  const accts = filterAccountsScope(accountsToRun(cfg), opts && opts.accounts);
  const datePreset = (opts && opts.datePreset) || 'today';
  const presetLabel = datePreset === 'yesterday' ? 'yesterday' : 'today';
  const perOrderRs = Math.max(50, num(opts && opts.perOrderRs, 300));
  const floorRs = Math.max(100, num(opts && opts.floorRs, 300));

  let doneCount = 0;
  await mapAccountsBounded(accts, async acct => {
    if (stopRulesRequested) throw new Error('STOPPED: Cancelled by user.');
    let adsets;
    try {
      adsets = (opts && opts.mockAdsetsByAcct && opts.mockAdsetsByAcct[acct.name])
        ? opts.mockAdsetsByAcct[acct.name]
        : await fetchAdSets(acct, cfg, dbgArr, datePreset);
    } catch (e) {
      errors.push(`${acct.name} adsets: ${e.message}`);
      return;
    }

    for (const [asid, as] of Object.entries(adsets)) {
      const targetAdsetId = as.isCbo ? '' : asid;
      if (as.daily == null || isCampaignExcluded(as.campaign, as.campaignId, 'salesCut', targetAdsetId)) continue;
      const curPaise = as.daily;
      const curRs = curPaise / CURRENCY_DIVISOR;
      const orders = Math.floor(Math.max(0, num(as.todaySales, 0)));
      const targetRs = Math.round(Math.max(floorRs, orders * perOrderRs)); // default: 0->300, 1->300, 2->600, 3->900...
      const newPaise = targetRs * CURRENCY_DIVISOR;

      if (newPaise < curPaise) {
        suggestions.push({
          uid: `salescut_${asid}`,
          account: acct.name,
          state: as.state || resolveState(as.campaign),
          campaign: as.campaign,
          campaignId: as.campaignId,
          adset: as.name,
          isCbo: !!as.isCbo,
          ad: `(${as.isCbo ? 'CBO ' : ''}Sales budget cut · ${presetLabel})`,
          action: as.isCbo ? 'LOWER CBO BUDGET' : 'LOWER BUDGET',
          type: 'budget',
          subtype: 'sales_cut',
          id: asid,
          adsetId: targetAdsetId,
          newBudget: newPaise,
          currentBudgetRs: round2(curRs),
          newBudgetRs: targetRs,
          why: `${as.isCbo ? '[CBO] ' : ''}${presetLabel} sales cut (${orders} order${orders === 1 ? '' : 's'}, spend ₹${round2(as.todaySpend)}) → reset to ₹${targetRs} (from ₹${round2(curRs)})`,
          metrics: `${as.isCbo ? 'CBO ' : ''}budget ₹${round2(curRs)} | ${presetLabel} orders ${orders} | spend ₹${round2(as.todaySpend)}`,
          stats: { spend: as.todaySpend, sales: orders, budget: curRs, datePreset, isCbo: !!as.isCbo },
          result: ''
        });
      }
    }
    doneCount++;
    if (onProgress) onProgress(Math.round((doneCount / Math.max(1, accts.length)) * 100), `Sales Budget Cut (${presetLabel}): ${doneCount}/${accts.length} accounts...`);
  }, 6);
  return { suggestions, errors, datePreset };
}

// ─── NIGHTLY HIGH-SPEND (> ₹5,000) 40% BUDGET CUT ────────────────────────────
async function computeHighSpendCut(cfg, state, dbgArr = null, onProgress = null, opts = {}) {
  const suggestions = [];
  const errors = [];
  const accts = filterAccountsScope(accountsToRun(cfg), opts && opts.accounts);
  const datePreset = (opts && opts.datePreset) || 'yesterday';
  const threshold = Math.max(100, num((opts && opts.thresholdRs) || cfg.highSpendCutThreshold, 5000));
  const cutPct = Math.min(95, Math.max(5, num((opts && opts.cutPct) || cfg.highSpendCutPct, 40)));
  const floorRs = Math.max(100, num(opts && opts.floorRs, 300));

  let doneCount = 0;
  await mapAccountsBounded(accts, async acct => {
    if (stopRulesRequested) throw new Error('STOPPED: Cancelled by user.');
    let adsets;
    try {
      adsets = (opts && opts.mockAdsetsByAcct && opts.mockAdsetsByAcct[acct.name])
        ? opts.mockAdsetsByAcct[acct.name]
        : await fetchAdSets(acct, cfg, dbgArr, datePreset);
    } catch (e) {
      errors.push(`${acct.name} adsets: ${e.message}`);
      return;
    }

    for (const [asid, as] of Object.entries(adsets)) {
      const targetAdsetId = as.isCbo ? '' : asid;
      if (as.daily == null || isCampaignExcluded(as.campaign, as.campaignId, 'highSpendCut', targetAdsetId)) continue;
      if (as.todaySpend <= threshold) continue;
      const curPaise = as.daily;
      const curRs = curPaise / CURRENCY_DIVISOR;
      const targetRs = Math.max(floorRs, Math.round(curRs * (1 - cutPct / 100)));
      const newPaise = targetRs * CURRENCY_DIVISOR;

      if (newPaise < curPaise) {
        suggestions.push({
          uid: `highspend_${asid}`,
          account: acct.name,
          state: as.state || resolveState(as.campaign),
          campaign: as.campaign,
          campaignId: as.campaignId,
          adset: as.name,
          isCbo: !!as.isCbo,
          ad: `(${as.isCbo ? 'CBO ' : ''}High-Spend -${cutPct}% cut · ${datePreset})`,
          action: as.isCbo ? 'LOWER CBO BUDGET' : 'LOWER BUDGET',
          type: 'budget',
          subtype: 'high_spend_cut',
          id: asid,
          adsetId: targetAdsetId,
          newBudget: newPaise,
          currentBudgetRs: round2(curRs),
          newBudgetRs: targetRs,
          why: `${as.isCbo ? '[CBO] ' : ''}${datePreset} spend ₹${round2(as.todaySpend)} > ₹${threshold} → -${cutPct}% cut to ₹${targetRs} (from ₹${round2(curRs)})`,
          metrics: `${as.isCbo ? 'CBO ' : ''}budget ₹${round2(curRs)} | ${datePreset} spend ₹${round2(as.todaySpend)} | orders ${as.todaySales}`,
          stats: { spend: as.todaySpend, sales: as.todaySales, budget: curRs, datePreset, isCbo: !!as.isCbo },
          result: ''
        });
      }
    }
    doneCount++;
    if (onProgress) onProgress(Math.round((doneCount / Math.max(1, accts.length)) * 100), `High-Spend Cut (${datePreset}): ${doneCount}/${accts.length} accounts...`);
  }, 6);
  return { suggestions, errors, datePreset, threshold, cutPct };
}

// ─── PARALLEL ACTION EXECUTOR ────────────────────────────────────────────────
function isBudgetRaiseItem(item) {
  if (!item || item.type !== 'budget') return false;
  if (item.subtype === 'raise') return true;
  if (/RAISE/i.test(String(item.action || ''))) return true;
  const curRs = num(item.currentBudgetRs, 0);
  const nextRs = num(item.newBudget, 0) / CURRENCY_DIVISOR;
  return curRs > 0 && nextRs > curRs;
}

/** Counts Meta sales OR confirmed Shopify orders (`shopify_order_scale`) before blocking a budget raise. */
function hasConfirmedSaleForBudgetRaise(item) {
  const metaSales = Math.floor(Math.max(0, num(item && item.stats && item.stats.sales, 0)));
  if (metaSales >= 1) return true;
  if (item && item.subtype === 'shopify_order_scale') {
    const shopOrders = Math.floor(Math.max(0, num(item.stats && item.stats.orders, 0)));
    if (shopOrders >= 1) return true;
  }
  return false;
}

/** Marks all Shopify order IDs on a suggestion as processed for today so they never boost twice. */
function markShopifyOrderProcessed(state, suggestion) {
  if (!state || !suggestion || suggestion.subtype !== 'shopify_order_scale' || !Array.isArray(suggestion.orderIds)) return;
  const todayStr = getLocalDateParts().dateStr;
  if (state.shopifyOrderDay !== todayStr) {
    state.shopifyOrderDay = todayStr;
    state.shopifyProcessedOrders = {};
  } else if (!state.shopifyProcessedOrders || typeof state.shopifyProcessedOrders !== 'object') {
    state.shopifyProcessedOrders = {};
  }
  const nowIso = new Date().toISOString();
  for (const oid of suggestion.orderIds) {
    if (!oid) continue;
    state.shopifyProcessedOrders[String(oid)] = {
      at: nowIso,
      adsetId: suggestion.id,
      from: suggestion.currentBudgetRs,
      to: suggestion.newBudgetRs
    };
  }
}

async function executeActionsBatch(actionItems, state, dbgArr = null) {
  const st = loadStore();
  const tokens = {};
  for (const [k, a] of Object.entries(st.accounts)) {
    tokens[k] = a.token;
  }

  const results = new Array(actionItems.length);
  for (let c = 0; c < actionItems.length; c += 6) {
    if (stopRulesRequested) throw new Error('STOPPED: Cancelled by user.');
    const chunk = actionItems.slice(c, c + 6);
    const settled = await Promise.all(chunk.map(async (item, offset) => {
      const idx = c + offset;
      const token = tokens[item.account];
      if (!token) return { idx, resText: `FAIL: no token for account ${item.account}` };

      const acctObj = st.accounts[item.account] || { name: item.account, token };
      try {
        if (item.type === 'pause' || item.type === 'unpause') {
          const targetStatus = item.type === 'pause' ? 'PAUSED' : 'ACTIVE';
          const out = await updateAdStatusWithCreativeFallback(acctObj, item.id, targetStatus, item.ad || '', () => false, 'adset');
          if (item.type === 'pause') {
            markPaused(state, item.id, item.account, item.adsetId, { adName: item.ad, campaign: item.campaign });
            return { idx, resText: out.cleaned ? 'PAUSED (cleaned WhatsApp/welcome extension)' : 'PAUSED' };
          }
          unmarkPaused(state, item.id);
          return { idx, resText: out.cleaned ? 'UNPAUSED (cleaned WhatsApp/welcome extension)' : 'UNPAUSED' };
        }
        if (item.type === 'budget') {
          if (isBudgetRaiseItem(item) && !hasConfirmedSaleForBudgetRaise(item)) {
            return { idx, resText: 'BLOCKED: 0 sales — never increase budget without at least 1 real sale' };
          }
          await apiPost(nodeUrl(item.id), token, { daily_budget: String(item.newBudget) }, dbgArr, item.account);
          state.bgtLast[item.id] = Date.now();
          if (item.subtype === 'cpt_scale') {
            if (!state.cptScaleLastSales || typeof state.cptScaleLastSales !== 'object') state.cptScaleLastSales = {};
            state.cptScaleLastSales[item.id] = Math.floor(Math.max(0, num(item.stats && item.stats.sales, 0)));
          }
          return { idx, resText: `BUDGET SET ₹${round2(Number(item.newBudget) / CURRENCY_DIVISOR)}` };
        }
        return { idx, resText: 'FAIL: unknown action type' };
      } catch (err) {
        return { idx, resText: `FAIL: ${err.message}` };
      }
    }));

    for (const r of settled) {
      results[r.idx] = r.resText;
    }
  }
  return results;
}

// ─── STATE DASHBOARD BUILDER (RULE 3) ────────────────────────────────────────
function buildDashboardData(allAds) {
  const byState = {};
  let totalAds = 0;
  let totalImpr = 0;
  let totalClicks = 0;
  let totalSpend = 0;
  let totalSales = 0;

  for (const ad of allAds) {
    const s = ad.state || 'Unmapped';
    if (!byState[s]) {
      byState[s] = { state: s, activeCount: 0, impr: 0, clicks: 0, spend: 0, sales: 0 };
    }
    const g = byState[s];
    g.activeCount++;
    g.impr += ad.impressions;
    g.clicks += ad.clicks;
    g.spend += ad.spend;
    g.sales += ad.sales;

    totalAds++;
    totalImpr += ad.impressions;
    totalClicks += ad.clicks;
    totalSpend += ad.spend;
    totalSales += ad.sales;
  }

  const states = Object.values(byState).sort((a, b) => {
    if (a.state === 'Unmapped') return 1;
    if (b.state === 'Unmapped') return -1;
    return b.spend - a.spend;
  }).map(g => ({
    state: g.state,
    adsCount: g.activeCount,
    activeCount: g.activeCount,
    impr: g.impr,
    clicks: g.clicks,
    spend: round2(g.spend),
    sales: round2(g.sales),
    ctr: g.impr > 0 ? round2((g.clicks / g.impr) * 100) : 0,
    cpc: g.clicks > 0 ? round2(g.spend / g.clicks) : 0,
    cpt: g.sales > 0 ? round2(g.spend / g.sales) : 0
  }));

  return {
    updatedAt: new Date().toISOString(),
    totals: {
      statesCount: states.length,
      activeAds: totalAds,
      impr: totalImpr,
      clicks: totalClicks,
      spend: round2(totalSpend),
      sales: round2(totalSales),
      ctr: totalImpr > 0 ? round2((totalClicks / totalImpr) * 100) : 0,
      cpc: totalClicks > 0 ? round2(totalSpend / totalClicks) : 0,
      cpt: totalSales > 0 ? round2(totalSpend / totalSales) : 0
    },
    states
  };
}

// ─── CORE EVALUATION RUNNER ──────────────────────────────────────────────────
async function evaluateRules(rs, cfg, dbgArr, onProgress, opts = {}) {
  const suggestions = [];
  const allAds = [];
  const errors = [];
  const aaAccts = rs && rs.schedules && rs.schedules.autoApply && rs.schedules.autoApply.accounts;
  const accts = filterAccountsScope(accountsToRun(cfg), (opts && opts.accounts) || aaAccts);

  dbgArr.push({ at: new Date().toISOString(), step: 'RUN START', detail: `Accounts: ${accts.map(a => a.name).join(', ')}` });

  let doneCount = 0;
  await mapAccountsBounded(accts, async acct => {
    if (stopRulesRequested) throw new Error('STOPPED: Cancelled by user.');

    const t0 = Date.now();
    const realList = (opts && opts.mockAdsByAcct) ? [] : await resolveRealMatch(acct, cfg, dbgArr);
    dbgArr.push({ at: new Date().toISOString(), step: acct.name, detail: `Sale conversions resolved: ${realList.length} (${Date.now() - t0}ms)` });

    let ads = [];
    try {
      ads = (opts && opts.mockAdsByAcct)
        ? (opts.mockAdsByAcct[acct.name] || [])
        : await fetchAds(acct, realList, dbgArr);
    } catch (e) {
      errors.push(`${acct.name} ads: ${e.message}`);
      dbgArr.push({ at: new Date().toISOString(), step: acct.name, detail: `ads ERROR: ${e.message}` });
    }
    dbgArr.push({ at: new Date().toISOString(), step: acct.name, detail: `Active ads delivering today: ${ads.length}` });

    for (const ad of ads) {
      if (isCampaignExcluded(ad.campaign)) continue;
      ad.account = acct.name;
      ad.state = resolveState(ad.campaign);
      if (!stateAllowed(ad.state, cfg)) continue;
      allAds.push(ad);
      if (isCampaignExcluded(ad.campaign, ad.campaignId, 'autoApply', ad.adsetId)) continue;

      const reasons = pauseReasons(ad, cfg);
      if (reasons.length) {
        const ctr = ad.impressions > 0 ? (ad.clicks / ad.impressions) * 100 : 0;
        const cpc = ad.clicks > 0 ? ad.spend / ad.clicks : 0;
        suggestions.push({
          uid: `pause_${ad.id}`,
          account: acct.name,
          state: ad.state,
          campaign: ad.campaign,
          campaignId: ad.campaignId,
          adset: ad.adsetName || ad.adsetId,
          ad: ad.name,
          action: 'PAUSE',
          type: 'pause',
          id: ad.id,
          newBudget: '',
          adsetId: ad.adsetId,
          why: reasons.join('; '),
          metrics: formatMetrics(ad),
          stats: { impr: ad.impressions, clicks: ad.clicks, spend: round2(ad.spend), sales: round2(ad.sales), ctr: round2(ctr), cpc: round2(cpc) },
          result: ''
        });
      }
    }

    const unpauses = await unpauseCandidates(acct, cfg, rs.state, realList, dbgArr);
    for (const u of unpauses) {
      if (isCampaignExcluded(u.campaign, u.campaignId, 'autoApply', u.adsetId)) continue;
      if (stateAllowed(u.state, cfg)) suggestions.push(u);
    }

    doneCount++;
    if (onProgress) onProgress(Math.round((doneCount / Math.max(1, accts.length)) * 90), `Scanned ${acct.name} (${doneCount}/${accts.length})...`);
  }, 3);

  return { suggestions, allAds, errors };
}

function appendRunLog(rs, kind, summaryObj) {
  const arrName = kind === 'budget' ? 'budgetLogs' : 'autoLogs';
  rs[arrName] = Array.isArray(rs[arrName]) ? rs[arrName] : [];
  rs[arrName].unshift(summaryObj);
  if (rs[arrName].length > 80) rs[arrName] = rs[arrName].slice(0, 80);
}

function diagnoseFailureHint(errText) {
  const msg = String(errText || '');
  if (!msg) return '';
  if (/\b190\b|error validating access token|session has expired|invalid oauth/i.test(msg)) {
    return 'Token expired or invalid — update the Graph API access token in Settings → Accounts.';
  }
  if (/1359036|too many adgroups/i.test(msg)) {
    return 'Account hit Meta 51,000 object cap — run Free Quota (delete oldest paused ads) in Panel/Settings.';
  }
  if (/4289001|partnership|branded_content|sponsor/i.test(msg)) {
    return 'Partnership permission missing — switch Push Identity / Partnership to OFF (Own Page Only) or grant Business Suite permission.';
  }
  if (/2446880|whatsapp|page_welcome_message/i.test(msg)) {
    return 'Ad has a WhatsApp/Welcome message attachment without an active WhatsApp number, blocking edits/pauses on Meta. Next Pause Rules run auto-cleans this creative to pause it, or pause it manually / remove the welcome message in Meta Ads Manager.';
  }
  if (/2490392|explore_home|instagram explore/i.test(msg)) {
    return 'Source ad set had Instagram "explore_home" without "explore" selected. This is now auto-fixed on restart — retry Relaunch for this ad set.';
  }
  if (/1487790|promoted object/i.test(msg)) {
    return 'A source ad creative was deleted or marked WITH_ISSUES (1487790). Retry Relaunch now to auto-recreate it or pull the next healthy ad.';
  }
  if (/1885183|development mode/i.test(msg)) {
    return 'Meta App is in Development Mode — switch the app to Live in Meta Developer Dashboard.';
  }
  if (/1443226|thumbnail|video.*ready/i.test(msg)) {
    return 'Video thumbnail/encoding not ready yet on Meta — wait a minute or retry.';
  }
  if (/no unused|no media|folder not found|drive folder|drive/i.test(msg)) {
    return 'Google Drive folder missing or all numbered creatives already live in this ad set — upload higher-numbered creatives to Drive.';
  }
  if (/0 ads created/i.test(msg)) {
    return 'Ad creation failed inside new ad set (empty ad set rolled back). Check creative/page permissions below.';
  }
  if (/locked|busy|held by/i.test(msg)) {
    return 'Account lock held by another running job — wait for active job to complete and retry.';
  }
  if (/api_limit_reached|rate limit|user request limit|too many calls|code\s*(?:4|17|613|80004)\b/i.test(msg)) {
    return 'Meta API rate limit / cooldown active — wait for cooldown timer in top strip to reach 0.';
  }
  if (/1487079|age_range|targeting_automation/i.test(msg)) {
    return 'Source ad set had age_range with Advantage+ Audience OFF (1487079). This is auto-cleaned on the current server build — retry Relaunch (or Clear Analyzer Logs to clear older pre-fix entries).';
  }
  if (/100\//i.test(msg)) {
    return 'Meta parameter/targeting mismatch (code 100) — check template ad set age/targeting or page settings.';
  }
  if (/stopped:\s*cancelled/i.test(msg)) {
    return 'Stopped manually by user.';
  }
  return 'Inspect raw error details above and verify account token, Drive folder, or template ad set.';
}

function extractAccountPrefix(text) {
  const m = String(text || '').trim().match(/^(MA\d+|FA\d+)\b/i);
  return m ? m[1].toUpperCase() : '';
}

const RULES_LOG_MODULES = new Set(['rules_auto', 'rules_selected', 'budget_auto', 'hourly_cpt_scale', 'nightly_cut', 'sales_cut', 'high_spend_cut']);
const ANALYZER_LOG_MODULES = new Set(['analyzer', 'pusher_auto', 'pusher_manual']);

function recordAutomationRun({
  rs = null,
  module = 'automation',
  moduleLabel = 'Automation',
  source = 'manual',
  elapsedSec = 0,
  entries = [],
  errors = [],
  emptyNote = '',
  dryRun = false,
  suggestions = null
} = {}) {
  if (dryRun && (!entries || !entries.length) && Array.isArray(suggestions)) {
    entries = suggestions.map(s => ({
      account: s.account,
      state: s.state || '',
      campaign: s.campaign,
      adset: s.adset,
      target: s.ad || s.adset || s.campaign,
      targetId: s.id,
      from: s.currentBudgetRs ?? '',
      to: s.newBudgetRs ?? '',
      action: s.action,
      ok: true,
      detail: s.why,
      result: '(dry run)'
    }));
  }
  const targetRs = rs || loadRulesStore();
  targetRs.automationLogs = Array.isArray(targetRs.automationLogs) ? targetRs.automationLogs : [];

  const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const nowIso = new Date().toISOString();
  const records = [];

  for (let i = 0; i < (entries || []).length; i++) {
    const e = entries[i] || {};
    const ok = e.ok !== false;
    const rawErr = ok ? '' : String(e.error || e.result || 'Failed').replace(/^FAIL:\s*/i, '').trim();
    records.push({
      id: `act_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
      runId,
      at: e.at || nowIso,
      elapsedSec,
      module,
      moduleLabel,
      source: String(source || 'manual'),
      account: String(e.account || ''),
      state: String(e.state || ''),
      campaign: String(e.campaign || ''),
      adset: String(e.adset || ''),
      target: String(e.target || e.ad || e.adset || e.campaign || moduleLabel),
      targetId: String(e.targetId || ''),
      action: String(e.action || 'ACTION'),
      from: e.from == null ? '' : String(e.from),
      to: e.to == null ? '' : String(e.to),
      ok,
      status: ok ? (dryRun ? 'DRY RUN' : 'SUCCESS') : 'FAILED',
      detail: String(e.detail || e.why || ''),
      result: String(e.result || (ok ? 'OK' : 'FAILED')),
      error: rawErr,
      fixHint: ok ? '' : String(e.fixHint || diagnoseFailureHint(rawErr))
    });
  }

  for (let j = 0; j < (errors || []).length; j++) {
    const errMsg = String(errors[j] || '').trim();
    if (!errMsg) continue;
    records.push({
      id: `err_${Date.now()}_${j}_${Math.random().toString(36).slice(2, 6)}`,
      runId,
      at: nowIso,
      elapsedSec,
      module,
      moduleLabel,
      source: String(source || 'manual'),
      account: extractAccountPrefix(errMsg),
      state: '',
      campaign: '',
      adset: '',
      target: extractAccountPrefix(errMsg) ? `${extractAccountPrefix(errMsg)} Account Scan` : `${moduleLabel} Scan`,
      targetId: '',
      action: 'SCAN ERROR',
      ok: false,
      status: 'FAILED',
      detail: 'Scan / fetch error during automation run',
      result: 'FAILED',
      error: errMsg,
      fixHint: diagnoseFailureHint(errMsg)
    });
  }

  if (!records.length && emptyNote) {
    records.push({
      id: `chk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      runId,
      at: nowIso,
      elapsedSec,
      module,
      moduleLabel,
      source: String(source || 'manual'),
      account: 'ALL',
      state: '',
      campaign: '',
      adset: '',
      target: moduleLabel,
      targetId: '',
      action: 'CHECK',
      ok: true,
      status: 'INFO',
      detail: String(emptyNote),
      result: 'No changes needed',
      error: '',
      fixHint: ''
    });
  }

  // Mirror every record into the central per-category Activity Log
  const actCat = categoryForModule(module);
  for (const rec of records) {
    try {
      appendActivity({
        cat: actCat,
        at: rec.at,
        runId,
        source: rec.source,
        user: String(source || '').startsWith('scheduler') ? 'scheduler' : '',
        dryRun,
        account: rec.account,
        campaign: rec.campaign,
        adset: rec.adset,
        target: rec.target,
        targetId: rec.targetId,
        action: rec.action,
        from: rec.from ? `₹${rec.from}` : '',
        to: rec.to ? `₹${rec.to}` : '',
        status: rec.status,
        detail: rec.detail,
        error: rec.error,
        msg: `${rec.moduleLabel}${dryRun ? ' [DRY RUN]' : ''} · ${rec.result}`
      });
    } catch {}
  }
  if (dryRun) return records;

  // Keep chronological newest-first within each scope without one evicting the other
  const combined = [...records.reverse(), ...targetRs.automationLogs];
  let rCount = 0;
  let aCount = 0;
  targetRs.automationLogs = combined.filter(item => {
    if (ANALYZER_LOG_MODULES.has(item.module)) {
      aCount++;
      return aCount <= 350;
    }
    rCount++;
    return rCount <= 350;
  });
  if (!rs) saveRulesStore(targetRs, { defer: true });
  try {
    broadcastFn('automation_log_updated', {
      module,
      scope: ANALYZER_LOG_MODULES.has(module) ? 'analyzer' : 'rules',
      added: records.length,
      failedCount: records.filter(r => r.status === 'FAILED').length
    });
  } catch {}
  return records;
}

function clearAutomationLogs(scope = 'all') {
  const rs = loadRulesStore();
  const sc = String(scope || 'all').toLowerCase();
  if (sc === 'rules') {
    rs.automationLogs = (rs.automationLogs || []).filter(x => !RULES_LOG_MODULES.has(x.module));
    rs.autoLogs = [];
    rs.budgetLogs = [];
  } else if (sc === 'analyzer') {
    rs.automationLogs = (rs.automationLogs || []).filter(x => !ANALYZER_LOG_MODULES.has(x.module));
  } else {
    rs.automationLogs = [];
    rs.autoLogs = [];
    rs.budgetLogs = [];
  }
  saveRulesStore(rs);
  return getRulesStatePayload();
}

// ─── HIGH-LEVEL PUBLIC OPERATIONS ────────────────────────────────────────────
function emitProgress(pct, label) {
  broadcastFn('rules_progress', { pct, label });
}

function rulesLogCategory(taskName) {
  const t = String(taskName || '').toLowerCase();
  if (t.includes('cpt')) return 'hourly_cpt_scale';
  if (t.includes('sales')) return 'sales_cut';
  if (t.includes('high-spend')) return 'high_spend_cut';
  if (t.includes('11:30') || t.includes('nightly')) return 'nightly_cut';
  if (t.includes('budget')) return 'budget_auto';
  if (t.includes('rules') || t.includes('selected')) return 'rules_auto';
  return 'other';
}

function emitLog(msg, type = 'info') {
  broadcastFn('rules_log', { msg, type });
  try {
    const dry = /dry run/i.test(String(currentTaskName || ''));
    appendActivity({
      cat: rulesLogCategory(currentTaskName),
      kind: 'line',
      dryRun: dry,
      msg: String(msg || ''),
      type,
      status: type === 'error' ? 'FAILED' : (dry ? 'DRY RUN' : (type === 'success' ? 'SUCCESS' : 'INFO'))
    });
  } catch {}
}

async function runRulesDryRun(source = 'manual') {
  if (isRulesRunning) throw new Error(`Already running: ${currentTaskName}`);
  isRulesRunning = true;
  currentTaskName = 'Rules Dry Run';
  stopRulesRequested = false;
  const startedAt = Date.now();
  const rs = loadRulesStore();
  const cfg = buildEffectiveConfig(rs.config);
  const dbgArr = [];

  try {
    emitProgress(5, 'Starting Rules Dry Run across accounts...');
    emitLog('🔍 Running Rules Dry Run (read-only analysis)...', 'info');
    const r = await evaluateRules(rs, cfg, dbgArr, emitProgress);

    if (isNightlyBudgetWindow()) {
      const nSched = (rs.schedules && rs.schedules.nightlyCut) || {};
      const nightRes = await computeNightlyBudgetDown(cfg, rs.state, dbgArr, emitProgress, {
        accounts: nSched.accounts,
        floorRs: nSched.floorRs,
        targetSpendPct: nSched.targetSpendPct,
        minAgeDays: nSched.minAgeDays,
        skipAboveSpendRs: nSched.skipAboveSpendRs,
        skipCptMode: nSched.skipCptMode,
        skipCptRs: nSched.skipCptRs,
        skipCombineMode: nSched.skipCombineMode
      });
      if (nightRes.suggestions.length) r.suggestions.push(...nightRes.suggestions);
      if (nightRes.errors.length) r.errors.push(...nightRes.errors);
    }

    rs.lastSuggestions = r.suggestions;
    rs.lastSuggestionsMeta = {
      updatedAt: new Date().toISOString(),
      source,
      elapsedSec: Math.round((Date.now() - startedAt) / 1000),
      total: r.suggestions.length,
      pauseCount: r.suggestions.filter(s => s.type === 'pause').length,
      unpauseCount: r.suggestions.filter(s => s.type === 'unpause').length,
      budgetCount: r.suggestions.filter(s => s.type === 'budget').length,
      errors: r.errors
    };
    rs.lastDashboard = buildDashboardData(r.allAds);
    rs.debugLogs = dbgArr.slice(-250);
    recordAutomationRun({
      rs, module: 'rules_auto', moduleLabel: 'Pause / Unpause Rules', source,
      elapsedSec: rs.lastSuggestionsMeta.elapsedSec,
      dryRun: true, suggestions: r.suggestions, errors: r.errors,
      emptyNote: 'Dry run — no Pause, Unpause or Cut triggers hit.'
    });
    saveRulesStore(rs);

    emitProgress(100, `Dry Run complete (${r.suggestions.length} suggestions)`);
    emitLog(`✅ Dry Run done in ${rs.lastSuggestionsMeta.elapsedSec}s: ${r.suggestions.length} suggestion(s) (Pause: ${rs.lastSuggestionsMeta.pauseCount}, Unpause: ${rs.lastSuggestionsMeta.unpauseCount}, Budget: ${rs.lastSuggestionsMeta.budgetCount}).`, 'success');
    const out = { ok: true, mode: 'dry_run', meta: rs.lastSuggestionsMeta, suggestions: rs.lastSuggestions, dashboard: rs.lastDashboard };
    broadcastFn('rules_done', out);
    return out;
  } catch (err) {
    rs.debugLogs = dbgArr.slice(-250);
    saveRulesStore(rs);
    emitProgress(100, 'Dry Run stopped / failed');
    emitLog(`❌ Rules Dry Run error: ${err.message}`, 'error');
    const out = { ok: false, error: err.message };
    broadcastFn('rules_done', out);
    return out;
  } finally {
    isRulesRunning = false;
    currentTaskName = null;
  }
}

async function runRulesApplyNow(source = 'manual') {
  if (isRulesRunning) throw new Error(`Already running: ${currentTaskName}`);
  isRulesRunning = true;
  currentTaskName = source === 'scheduler' ? 'Auto-Apply Rules' : 'Apply Rules NOW';
  stopRulesRequested = false;
  const startedAt = Date.now();
  const rs = loadRulesStore();
  const cfg = buildEffectiveConfig(rs.config);
  const dbgArr = [];
  const todayStr = getLocalDateParts().dateStr;

  try {
    emitProgress(5, 'Evaluating rules across active Meta accounts...');
    emitLog(`⚡ ${source === 'scheduler' ? '[Auto-Scheduler]' : '[Manual]'} Applying Pause / Unpause rules live...`, 'info');
    const r = await evaluateRules(rs, cfg, dbgArr, emitProgress);

    if (isNightlyBudgetWindow() && rs.state.nightCutAppliedDate !== todayStr) {
      dbgArr.push({ at: new Date().toISOString(), step: 'NIGHTLY_RULE', detail: '11:30 PM window detected — checking budget cuts (<80% spend)' });
      const nSched = (rs.schedules && rs.schedules.nightlyCut) || {};
      const nightRes = await computeNightlyBudgetDown(cfg, rs.state, dbgArr, emitProgress, {
        accounts: nSched.accounts,
        floorRs: nSched.floorRs,
        targetSpendPct: nSched.targetSpendPct,
        minAgeDays: nSched.minAgeDays,
        skipAboveSpendRs: nSched.skipAboveSpendRs,
        skipCptMode: nSched.skipCptMode,
        skipCptRs: nSched.skipCptRs,
        skipCombineMode: nSched.skipCombineMode
      });
      if (nightRes.suggestions.length) r.suggestions.push(...nightRes.suggestions);
      if (nightRes.errors.length) r.errors.push(...nightRes.errors);
      rs.state.nightCutAppliedDate = todayStr;
    }

    let done = 0;
    let fail = 0;
    let paused = 0;
    let unpaused = 0;
    let budgetRaised = 0;
    let budgetCut = 0;
    const rows = [];
    const autoEntries = [];
    if (r.suggestions.length) {
      emitProgress(88, `Executing ${r.suggestions.length} action(s) in parallel...`);
      const batchResults = await executeActionsBatch(r.suggestions, rs.state, dbgArr);
      for (let i = 0; i < r.suggestions.length; i++) {
        const s = r.suggestions[i];
        const res = batchResults[i] || 'FAIL';
        s.result = res;
        const ok = !res.startsWith('FAIL');
        if (ok) {
          done++;
          if (s.type === 'pause') paused++;
          else if (s.type === 'unpause') unpaused++;
          else if (s.type === 'budget') {
            if (s.subtype === 'nightly_down') budgetCut++;
            else budgetRaised++;
          }
        } else {
          fail++;
        }
        rows.push({
          at: new Date().toISOString(),
          account: s.account,
          state: s.state,
          campaign: s.campaign,
          adset: s.adset,
          ad: s.ad,
          action: s.action,
          why: s.why,
          result: res
        });
        autoEntries.push({
          account: s.account,
          state: s.state,
          campaign: s.campaign,
          adset: s.adset,
          target: s.ad || s.adset || s.campaign,
          targetId: s.id,
          from: s.currentBudgetRs ?? '',
          to: s.newBudgetRs ?? '',
          action: s.action,
          ok,
          detail: s.why,
          result: res,
          error: ok ? '' : res
        });
      }
    }

    const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
    rs.lastSuggestions = r.suggestions;
    rs.lastSuggestionsMeta = {
      updatedAt: new Date().toISOString(),
      source,
      elapsedSec,
      total: r.suggestions.length,
      pauseCount: r.suggestions.filter(s => s.type === 'pause').length,
      unpauseCount: r.suggestions.filter(s => s.type === 'unpause').length,
      budgetCount: r.suggestions.filter(s => s.type === 'budget').length,
      done,
      fail,
      errors: r.errors
    };
    rs.lastDashboard = buildDashboardData(r.allAds);
    rs.debugLogs = dbgArr.slice(-250);
    appendRunLog(rs, 'auto', {
      id: `run_${Date.now()}`,
      at: new Date().toISOString(),
      mode: source === 'scheduler' ? 'Auto-Apply Rules' : 'Apply Rules NOW',
      source,
      elapsedSec,
      paused,
      unpaused,
      budgetRaised: budgetRaised + budgetCut,
      done,
      fail,
      errors: r.errors,
      items: rows.slice(0, 120)
    });
    recordAutomationRun({
      rs,
      module: 'rules_auto',
      moduleLabel: 'Pause / Unpause Rules',
      source,
      elapsedSec,
      entries: autoEntries,
      errors: r.errors,
      emptyNote: 'Evaluated eligible accounts — no Pause, Unpause, or Cut triggers hit.'
    });
    saveRulesStore(rs);

    emitProgress(100, `Applied ${done}, Failed ${fail} (${elapsedSec}s)`);
    emitLog(`✅ Rules applied in ${elapsedSec}s: ${done} succeeded, ${fail} failed.`, fail ? 'error' : 'success');
    const out = { ok: true, mode: 'apply_now', meta: rs.lastSuggestionsMeta, suggestions: rs.lastSuggestions, dashboard: rs.lastDashboard };
    broadcastFn('rules_done', out);
    return out;
  } catch (err) {
    recordAutomationRun({
      rs,
      module: 'rules_auto',
      moduleLabel: 'Pause / Unpause Rules',
      source,
      elapsedSec: Math.round((Date.now() - startedAt) / 1000),
      entries: [{ action: 'JOB ERROR', ok: false, target: 'Rules Engine', detail: 'Apply Rules run aborted', error: err.message }]
    });
    rs.debugLogs = dbgArr.slice(-250);
    saveRulesStore(rs);
    emitProgress(100, 'Apply Rules failed');
    emitLog(`❌ Apply Rules error: ${err.message}`, 'error');
    const out = { ok: false, error: err.message };
    broadcastFn('rules_done', out);
    return out;
  } finally {
    isRulesRunning = false;
    currentTaskName = null;
  }
}

async function applySelectedSuggestions(uids) {
  if (isRulesRunning) throw new Error(`Already running: ${currentTaskName}`);
  isRulesRunning = true;
  currentTaskName = 'Apply Selected Suggestions';
  stopRulesRequested = false;
  const startedAt = Date.now();
  const rs = loadRulesStore();
  const dbgArr = [];

  try {
    const uidSet = new Set(Array.isArray(uids) ? uids : []);
    const picked = (rs.lastSuggestions || []).filter(s => uidSet.has(s.uid));
    if (!picked.length) throw new Error('No suggestions selected.');

    emitProgress(20, `Applying ${picked.length} selected action(s)...`);
    emitLog(`⚡ Executing ${picked.length} selected suggestion(s)...`, 'info');

    const toRun = [];
    const skipped = [];
    for (const s of picked) {
      if (isCampaignExcluded(s.campaign, s.campaignId, suggestionRule(s), s.adsetId)) {
        s.result = "SKIPPED: Excluded (campaign/ad set is in this rule's Exclude IDs list, starts with ZJ or contains 'no budget increase')";
        skipped.push(s);
      } else if (isBudgetRaiseItem(s) && !hasConfirmedSaleForBudgetRaise(s)) {
        s.result = 'BLOCKED: 0 sales — never increase budget without at least 1 real sale';
        skipped.push(s);
      } else {
        toRun.push(s);
      }
    }

    let done = 0;
    let fail = 0;
    let paused = 0;
    let unpaused = 0;
    let budgetRaised = 0;
    const logRows = [];
    const autoEntries = [];
    if (toRun.length) {
      const batchResults = await executeActionsBatch(toRun, rs.state, dbgArr);
      for (let i = 0; i < toRun.length; i++) {
        const s = toRun[i];
        const res = batchResults[i] || 'FAIL';
        s.result = res;
        const ok = !res.startsWith('FAIL') && !res.startsWith('BLOCKED');
        if (ok) {
          done++;
          if (s.type === 'pause') paused++;
          else if (s.type === 'unpause') unpaused++;
          else if (s.type === 'budget') {
            budgetRaised++;
            markShopifyOrderProcessed(rs.state, s);
          }
        } else {
          fail++;
        }
        logRows.push({
          at: new Date().toISOString(),
          account: s.account,
          state: s.state,
          campaign: s.campaign,
          adset: s.adset,
          ad: s.ad,
          action: s.action,
          why: s.why,
          result: res
        });
        autoEntries.push({
          account: s.account,
          state: s.state,
          campaign: s.campaign,
          adset: s.adset,
          target: s.ad || s.adset || s.campaign,
          targetId: s.id,
          from: s.currentBudgetRs ?? '',
          to: s.newBudgetRs ?? '',
          action: s.action,
          ok,
          detail: s.why,
          result: res,
          error: ok ? '' : res
        });
      }
    }

    const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
    appendRunLog(rs, 'auto', {
      id: `sel_${Date.now()}`,
      at: new Date().toISOString(),
      mode: 'Selected Actions',
      source: 'selected',
      elapsedSec,
      paused,
      unpaused,
      budgetRaised,
      done,
      fail,
      errors: [],
      items: logRows
    });
    recordAutomationRun({
      rs,
      module: 'rules_selected',
      moduleLabel: 'Rules (Selected)',
      source: 'manual:selected',
      elapsedSec,
      entries: autoEntries
    });
    rs.debugLogs = dbgArr.slice(-250);
    saveRulesStore(rs);

    emitProgress(100, `Applied ${done}, Failed ${fail} (${elapsedSec}s)`);
    emitLog(`✅ Selected actions finished in ${elapsedSec}s: ${done} succeeded, ${fail} failed, ${skipped.length} skipped.`, fail ? 'error' : 'success');
    const out = { ok: true, mode: 'apply_selected', done, fail, skipped: skipped.length, suggestions: rs.lastSuggestions };
    broadcastFn('rules_done', out);
    return out;
  } catch (err) {
    recordAutomationRun({
      rs,
      module: 'rules_selected',
      moduleLabel: 'Rules (Selected)',
      source: 'manual:selected',
      elapsedSec: Math.round((Date.now() - startedAt) / 1000),
      entries: [{ action: 'JOB ERROR', ok: false, target: 'Apply Selected', detail: 'Selected actions crashed', error: err.message }]
    });
    saveRulesStore(rs);
    emitProgress(100, 'Apply Selected failed');
    emitLog(`❌ Apply Selected error: ${err.message}`, 'error');
    const out = { ok: false, error: err.message };
    broadcastFn('rules_done', out);
    return out;
  } finally {
    isRulesRunning = false;
    currentTaskName = null;
  }
}

async function runBudgetJob({ apply = false, source = 'manual' } = {}) {
  if (isRulesRunning) throw new Error(`Already running: ${currentTaskName}`);
  isRulesRunning = true;
  currentTaskName = apply ? 'Apply Budget Raises (3h gap)' : 'Budget Dry Run';
  stopRulesRequested = false;
  const startedAt = Date.now();
  const rs = loadRulesStore();
  const cfg = buildEffectiveConfig(rs.config);
  const dbgArr = [];

  try {
    emitProgress(10, apply ? 'Applying Budget Rules (3h gap)...' : 'Scanning ad sets for Budget Dry Run...');
    emitLog(`💰 Running Budget ${apply ? 'Apply' : 'Dry Run'} (3-hour gap check)...`, 'info');
    const r = await computeBudgetRaises(rs, cfg, dbgArr, emitProgress);

    let done = 0;
    let fail = 0;
    const rows = [];
    const budgetEntries = [];
    if (apply && r.suggestions.length) {
      rs.state.lastBudgetRunAt = Date.now();
      emitProgress(85, `Updating ${r.suggestions.length} ad set budget(s)...`);
      const batchResults = await executeActionsBatch(r.suggestions, rs.state, dbgArr);
      for (let i = 0; i < r.suggestions.length; i++) {
        const s = r.suggestions[i];
        const res = batchResults[i] || 'FAIL';
        s.result = res;
        const ok = !res.startsWith('FAIL');
        if (ok) done++;
        else fail++;
        rows.push({
          at: new Date().toISOString(),
          account: s.account,
          campaign: s.campaign,
          adset: s.adset,
          why: s.why,
          result: res
        });
        budgetEntries.push({
          account: s.account,
          state: s.state || resolveState(s.campaign),
          campaign: s.campaign,
          adset: s.adset,
          target: s.adset || s.campaign,
          targetId: s.id,
          from: s.currentBudgetRs ?? '',
          to: s.newBudgetRs ?? '',
          action: s.action || 'BUDGET UP',
          ok,
          detail: s.why,
          result: res,
          error: ok ? '' : res
        });
      }
    } else {
      if (apply) rs.state.lastBudgetRunAt = Date.now();
      for (const s of r.suggestions) {
        s.result = apply ? '' : '(dry run)';
        rows.push({
          at: new Date().toISOString(),
          account: s.account,
          campaign: s.campaign,
          adset: s.adset,
          why: s.why,
          result: '(dry run)'
        });
      }
    }

    const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
    // Merge or replace budget suggestions in lastSuggestions so user can also cherry-pick from dry run
    const nonBudget = (rs.lastSuggestions || []).filter(s => s.type !== 'budget');
    rs.lastSuggestions = [...r.suggestions, ...nonBudget];
    rs.lastSuggestionsMeta = {
      ...(rs.lastSuggestionsMeta || {}),
      updatedAt: new Date().toISOString(),
      source: apply ? 'budget_apply' : 'budget_dry_run',
      elapsedSec,
      total: rs.lastSuggestions.length,
      pauseCount: rs.lastSuggestions.filter(s => s.type === 'pause').length,
      unpauseCount: rs.lastSuggestions.filter(s => s.type === 'unpause').length,
      budgetCount: rs.lastSuggestions.filter(s => s.type === 'budget').length,
      errors: r.errors
    };
    appendRunLog(rs, 'budget', {
      id: `bgt_${Date.now()}`,
      at: new Date().toISOString(),
      kind: apply ? 'BUDGET APPLY' : 'BUDGET DRY RUN',
      source,
      hour: r.hourInfo.hour,
      elapsedSec,
      done,
      fail,
      found: r.suggestions.length,
      errors: r.errors,
      items: rows
    });
    if (apply) {
      appendRunLog(rs, 'auto', {
        id: `bgtauto_${Date.now()}`,
        at: new Date().toISOString(),
        mode: source === 'scheduler' ? 'Auto Budget Raise' : 'Budget Raise',
        source,
        elapsedSec,
        paused: 0,
        unpaused: 0,
        budgetRaised: done,
        done,
        fail,
        errors: r.errors
      });
      recordAutomationRun({
        rs,
        module: 'budget_auto',
        moduleLabel: 'Budget Auto-Raise',
        source,
        elapsedSec,
        entries: budgetEntries,
        errors: r.errors,
        emptyNote: `Hour ${r.hourInfo.hour} IST check complete — 0 ad sets qualified (spend ≥ ${r.hourInfo.triggerPct}% & 3h cooldown).`
      });
    } else {
      recordAutomationRun({
        rs, module: 'budget_auto', moduleLabel: 'Budget Auto-Raise', source, elapsedSec,
        dryRun: true, suggestions: r.suggestions, errors: r.errors,
        emptyNote: 'Dry run — 0 ad sets would be raised right now.'
      });
    }
    rs.debugLogs = dbgArr.slice(-250);
    saveRulesStore(rs);

    emitProgress(100, `Budget ${apply ? 'Apply' : 'Dry Run'} complete (${r.suggestions.length} found)`);
    emitLog(
      apply
        ? `💰 Budget Apply finished in ${elapsedSec}s: ${done} raised, ${fail} failed.`
        : `💰 Budget Dry Run finished in ${elapsedSec}s: ${r.suggestions.length} ad set(s) ready to raise.`,
      fail ? 'error' : 'success'
    );
    const out = { ok: true, mode: apply ? 'budget_apply' : 'budget_dry_run', suggestions: rs.lastSuggestions, budgetCount: r.suggestions.length, done, fail, errors: r.errors };
    broadcastFn('rules_done', out);
    return out;
  } catch (err) {
    if (apply) {
      recordAutomationRun({
        rs,
        module: 'budget_auto',
        moduleLabel: 'Budget Auto-Raise',
        source,
        elapsedSec: Math.round((Date.now() - startedAt) / 1000),
        entries: [{ action: 'JOB ERROR', ok: false, target: 'Budget Auto-Raise', detail: 'Budget raise job aborted', error: err.message }]
      });
    }
    rs.debugLogs = dbgArr.slice(-250);
    saveRulesStore(rs);
    emitProgress(100, 'Budget run failed');
    emitLog(`❌ Budget run error: ${err.message}`, 'error');
    const out = { ok: false, error: err.message };
    broadcastFn('rules_done', out);
    return out;
  } finally {
    isRulesRunning = false;
    currentTaskName = null;
  }
}

async function runHourlyCptScaleJob({ apply = false, source = 'manual' } = {}) {
  if (isRulesRunning) throw new Error(`Already running: ${currentTaskName}`);
  isRulesRunning = true;
  currentTaskName = apply ? 'Apply Hourly CPT Scale' : 'Hourly CPT Scale Dry Run';
  stopRulesRequested = false;
  const startedAt = Date.now();
  const rs = loadRulesStore();
  const cfg = buildEffectiveConfig(rs.config);
  const dbgArr = [];

  try {
    const scPreview = normalizeHourlyCptScaleSettings(rs.schedules && rs.schedules.hourlyCptScale);
    emitProgress(10, apply
      ? `Scaling CPT < ₹${scPreview.maxCptRs} (cap ₹${scPreview.maxBudgetRs})...`
      : `Scanning CPT < ₹${scPreview.maxCptRs} (Dry Run)...`);
    emitLog(`📈 Running Hourly CPT Scale ${apply ? 'Apply' : 'Dry Run'} (CPT < ₹${scPreview.maxCptRs}, cap ₹${scPreview.maxBudgetRs})...`, 'info');
    const r = await computeHourlyCptScale(rs, cfg, dbgArr, emitProgress);

    let done = 0;
    let fail = 0;
    const rows = [];
    const scaleEntries = [];
    if (apply && r.suggestions.length) {
      emitProgress(85, `Updating ${r.suggestions.length} budget(s)...`);
      const batchResults = await executeActionsBatch(r.suggestions, rs.state, dbgArr);
      for (let i = 0; i < r.suggestions.length; i++) {
        const s = r.suggestions[i];
        const res = batchResults[i] || 'FAIL';
        s.result = res;
        const ok = !res.startsWith('FAIL') && !res.startsWith('BLOCKED');
        if (ok) done++;
        else fail++;
        rows.push({ at: new Date().toISOString(), account: s.account, campaign: s.campaign, adset: s.adset, why: s.why, result: res });
        scaleEntries.push({
          account: s.account,
          state: s.state || resolveState(s.campaign),
          campaign: s.campaign,
          adset: s.adset,
          target: s.adset || s.campaign,
          targetId: s.id,
          from: s.currentBudgetRs ?? '',
          to: s.newBudgetRs ?? '',
          action: s.action || 'CPT SCALE',
          ok,
          detail: s.why,
          result: res,
          error: ok ? '' : res
        });
      }
    } else {
      for (const s of r.suggestions) {
        s.result = apply ? '' : '(dry run)';
        rows.push({ at: new Date().toISOString(), account: s.account, campaign: s.campaign, adset: s.adset, why: s.why, result: '(dry run)' });
      }
    }

    const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
    const others = (rs.lastSuggestions || []).filter(s => s.subtype !== 'cpt_scale');
    rs.lastSuggestions = [...r.suggestions, ...others];
    rs.lastSuggestionsMeta = {
      ...(rs.lastSuggestionsMeta || {}),
      updatedAt: new Date().toISOString(),
      source: apply ? 'cpt_scale_apply' : 'cpt_scale_dry_run',
      elapsedSec,
      total: rs.lastSuggestions.length,
      pauseCount: rs.lastSuggestions.filter(s => s.type === 'pause').length,
      unpauseCount: rs.lastSuggestions.filter(s => s.type === 'unpause').length,
      budgetCount: rs.lastSuggestions.filter(s => s.type === 'budget').length,
      errors: r.errors
    };
    const emptyMsg = `${r.hour}:00 IST (${r.inMorning ? 'Morning' : (r.inActiveWindow ? 'Day' : 'Outside window')}) — 0 qualified (CPT < ₹${r.settings.maxCptRs}, cap ₹${r.settings.maxBudgetRs}).`;
    if (apply) {
      appendRunLog(rs, 'auto', {
        id: `cptscale_${Date.now()}`,
        at: new Date().toISOString(),
        mode: source === 'scheduler' ? 'Auto Hourly CPT Scale' : 'Hourly CPT Scale',
        source,
        elapsedSec,
        paused: 0,
        unpaused: 0,
        budgetRaised: done,
        done,
        fail,
        errors: r.errors
      });
      recordAutomationRun({
        rs,
        module: 'hourly_cpt_scale',
        moduleLabel: 'Hourly CPT Scale',
        source,
        elapsedSec,
        entries: scaleEntries,
        errors: r.errors,
        emptyNote: emptyMsg
      });
    } else {
      recordAutomationRun({
        rs,
        module: 'hourly_cpt_scale',
        moduleLabel: 'Hourly CPT Scale',
        source,
        elapsedSec,
        dryRun: true,
        suggestions: r.suggestions,
        errors: r.errors,
        emptyNote: emptyMsg
      });
    }
    rs.debugLogs = dbgArr.slice(-250);
    saveRulesStore(rs);

    emitProgress(100, `Hourly CPT Scale ${apply ? 'Apply' : 'Dry Run'} complete (${r.suggestions.length} found)`);
    emitLog(
      apply
        ? `📈 Hourly CPT Scale finished in ${elapsedSec}s: ${done} raised, ${fail} failed.`
        : `📈 Hourly CPT Scale Dry Run finished in ${elapsedSec}s: ${r.suggestions.length} qualified.`,
      fail ? 'error' : 'success'
    );
    const out = { ok: true, mode: apply ? 'cpt_scale_apply' : 'cpt_scale_dry_run', suggestions: rs.lastSuggestions, budgetCount: r.suggestions.length, done, fail, errors: r.errors };
    broadcastFn('rules_done', out);
    return out;
  } catch (err) {
    if (apply) {
      recordAutomationRun({
        rs,
        module: 'hourly_cpt_scale',
        moduleLabel: 'Hourly CPT Scale',
        source,
        elapsedSec: Math.round((Date.now() - startedAt) / 1000),
        entries: [{ action: 'JOB ERROR', ok: false, target: 'Hourly CPT Scale', detail: 'Hourly CPT Scale job aborted', error: err.message }]
      });
    }
    rs.debugLogs = dbgArr.slice(-250);
    saveRulesStore(rs);
    emitProgress(100, 'Hourly CPT Scale failed');
    emitLog(`❌ Hourly CPT Scale error: ${err.message}`, 'error');
    const out = { ok: false, error: err.message };
    broadcastFn('rules_done', out);
    return out;
  } finally {
    isRulesRunning = false;
    currentTaskName = null;
  }
}

async function runShopifyOrderScaleJob({ apply = false, source = 'manual' } = {}) {
  if (isRulesRunning) throw new Error(`Already running: ${currentTaskName}`);
  isRulesRunning = true;
  currentTaskName = apply ? 'Apply Shopify Order Scale' : 'Shopify Order Scale Dry Run';
  stopRulesRequested = false;
  const startedAt = Date.now();
  const rs = loadRulesStore();
  const cfg = buildEffectiveConfig(rs.config);
  const dbgArr = [];

  try {
    const scPreview = normalizeShopifyOrderScaleSettings(rs.schedules && rs.schedules.shopifyOrderScale);
    emitProgress(10, apply
      ? `Checking new Shopify orders (+${scPreview.lowBoostPct}% / +${scPreview.highBoostPct}%)...`
      : `Previewing Shopify Order Scale (+${scPreview.lowBoostPct}% ≤₹${scPreview.splitBudgetRs}, +${scPreview.highBoostPct}% >₹${scPreview.splitBudgetRs})...`);
    emitLog(`🛒 Running Shopify Order Scale ${apply ? 'Apply' : 'Dry Run'} (≤₹${scPreview.splitBudgetRs}: +${scPreview.lowBoostPct}%, >₹${scPreview.splitBudgetRs}: +${scPreview.highBoostPct}%)...`, 'info');
    const r = await computeShopifyOrderScale(rs, cfg, dbgArr, emitProgress, { apply });

    if (apply && Array.isArray(r.baselineOrderIds) && r.baselineOrderIds.length) {
      for (const oid of r.baselineOrderIds) {
        rs.state.shopifyProcessedOrders[oid] = { at: new Date().toISOString(), status: 'baseline_or_cap' };
      }
    }

    let done = 0;
    let fail = 0;
    const rows = [];
    const scaleEntries = [];
    if (apply && r.suggestions.length) {
      emitProgress(85, `Updating ${r.suggestions.length} Shopify-order budget(s)...`);
      const batchResults = await executeActionsBatch(r.suggestions, rs.state, dbgArr);
      for (let i = 0; i < r.suggestions.length; i++) {
        const s = r.suggestions[i];
        const res = batchResults[i] || 'FAIL';
        s.result = res;
        const ok = !res.startsWith('FAIL') && !res.startsWith('BLOCKED');
        if (ok) {
          done++;
          markShopifyOrderProcessed(rs.state, s);
        } else {
          fail++;
        }
        rows.push({ at: new Date().toISOString(), account: s.account, campaign: s.campaign, adset: s.adset, why: s.why, result: res });
        scaleEntries.push({
          account: s.account,
          state: s.state || resolveState(s.campaign),
          campaign: s.campaign,
          adset: s.adset,
          target: s.adset || s.campaign,
          targetId: s.id,
          from: s.currentBudgetRs ?? '',
          to: s.newBudgetRs ?? '',
          action: s.action || 'SHOPIFY SCALE',
          ok,
          detail: s.why,
          result: res,
          error: ok ? '' : res
        });
      }
    } else {
      for (const s of r.suggestions) {
        s.result = 'DRY_RUN';
        rows.push({ at: new Date().toISOString(), account: s.account, campaign: s.campaign, adset: s.adset, why: s.why, result: 'DRY_RUN' });
      }
    }

    rs.lastSuggestions = r.suggestions;
    rs.lastSuggestionsMeta = {
      updatedAt: new Date().toISOString(),
      source,
      elapsedSec: Math.round((Date.now() - startedAt) / 1000),
      total: r.suggestions.length,
      pauseCount: 0,
      unpauseCount: 0,
      budgetCount: r.suggestions.length,
      errors: r.errors
    };
    const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
    if (rows.length) {
      rs.budgetLogs = [...rows, ...(rs.budgetLogs || [])].slice(0, 120);
    }
    const emptyMsg = `Shopify Order Scale (${r.hour}:00 IST) — scanned ${r.totalOrdersScanned} today order(s), 0 new qualified raises.`;
    if (apply && (r.suggestions.length || (r.errors && r.errors.length))) {
      appendRunLog(rs, 'auto', {
        id: `shopscale_${Date.now()}`,
        at: new Date().toISOString(),
        mode: source === 'scheduler' ? 'Auto Shopify Order Scale' : 'Shopify Order Scale',
        source,
        elapsedSec,
        paused: 0,
        unpaused: 0,
        budgetRaised: done,
        done,
        fail,
        errors: r.errors
      });
      recordAutomationRun({
        rs,
        module: 'shopify_order_scale',
        moduleLabel: 'Shopify Order Scale',
        source,
        elapsedSec,
        entries: scaleEntries,
        errors: r.errors,
        emptyNote: emptyMsg
      });
    } else if (!apply) {
      recordAutomationRun({
        rs,
        module: 'shopify_order_scale',
        moduleLabel: 'Shopify Order Scale',
        source,
        elapsedSec,
        dryRun: true,
        suggestions: r.suggestions,
        errors: r.errors,
        emptyNote: emptyMsg
      });
    }
    rs.debugLogs = dbgArr.slice(-250);
    saveRulesStore(rs);

    emitProgress(100, `Shopify Order Scale ${apply ? 'Apply' : 'Dry Run'} complete (${r.suggestions.length} found)`);
    emitLog(
      apply
        ? `🛒 Shopify Order Scale finished in ${elapsedSec}s: ${done} raised, ${fail} failed.`
        : `🛒 Shopify Order Scale Dry Run finished in ${elapsedSec}s: ${r.suggestions.length} qualified.`,
      fail ? 'error' : 'success'
    );
    const out = { ok: true, mode: apply ? 'shopify_scale_apply' : 'shopify_scale_dry_run', suggestions: rs.lastSuggestions, budgetCount: r.suggestions.length, done, fail, errors: r.errors };
    broadcastFn('rules_done', out);
    return out;
  } catch (err) {
    if (apply) {
      recordAutomationRun({
        rs,
        module: 'shopify_order_scale',
        moduleLabel: 'Shopify Order Scale',
        source,
        elapsedSec: Math.round((Date.now() - startedAt) / 1000),
        entries: [{ action: 'JOB ERROR', ok: false, target: 'Shopify Order Scale', detail: 'Shopify Order Scale job aborted', error: err.message }]
      });
    }
    rs.debugLogs = dbgArr.slice(-250);
    saveRulesStore(rs);
    emitProgress(100, 'Shopify Order Scale failed');
    emitLog(`❌ Shopify Order Scale error: ${err.message}`, 'error');
    const out = { ok: false, error: err.message };
    broadcastFn('rules_done', out);
    return out;
  } finally {
    isRulesRunning = false;
    currentTaskName = null;
  }
}

async function runNightlyBudgetJob({ apply = false, source = 'manual', datePreset = null } = {}) {
  if (isRulesRunning) throw new Error(`Already running: ${currentTaskName}`);
  isRulesRunning = true;
  currentTaskName = apply ? 'Apply 11:30 PM Budget Down' : '11:30 PM Budget Dry Run';
  stopRulesRequested = false;
  const startedAt = Date.now();
  const rs = loadRulesStore();
  const cfg = buildEffectiveConfig(rs.config);
  const dbgArr = [];
  const todayStr = getLocalDateParts().dateStr;
  const nSched = (rs.schedules && rs.schedules.nightlyCut) || {};
  const schedH = num(nSched.hour, 23);
  const effectivePreset = (datePreset === 'yesterday' || datePreset === 'today')
    ? datePreset
    : ((nSched.datePreset === 'yesterday' || nSched.datePreset === 'today') ? nSched.datePreset : (schedH < 12 ? 'yesterday' : 'today'));

  try {
    emitProgress(10, apply ? `Applying Nightly Budget Down (${effectivePreset})...` : `Scanning ad sets (≥${nSched.minAgeDays ?? 3}d old · ${effectivePreset}) for Nightly Budget Down...`);
    emitLog(`🌙 Running Nightly Budget Down ${apply ? 'Apply' : 'Dry Run'} (${effectivePreset})...`, 'info');
    const r = await computeNightlyBudgetDown(cfg, rs.state, dbgArr, emitProgress, {
      accounts: nSched.accounts,
      datePreset: effectivePreset,
      floorRs: nSched.floorRs,
      targetSpendPct: nSched.targetSpendPct,
      minAgeDays: nSched.minAgeDays,
      skipAboveSpendRs: nSched.skipAboveSpendRs,
      skipCptMode: nSched.skipCptMode,
      skipCptRs: nSched.skipCptRs,
      skipCombineMode: nSched.skipCombineMode
    });

    let done = 0;
    let fail = 0;
    const rows = [];
    const nightlyEntries = [];
    if (apply && r.suggestions.length) {
      emitProgress(85, `Lowering ${r.suggestions.length} ad set budget(s)...`);
      const batchResults = await executeActionsBatch(r.suggestions, rs.state, dbgArr);
      for (let i = 0; i < r.suggestions.length; i++) {
        const s = r.suggestions[i];
        const res = batchResults[i] || 'FAIL';
        s.result = res;
        const ok = !res.startsWith('FAIL');
        if (ok) done++;
        else fail++;
        rows.push({
          at: new Date().toISOString(),
          account: s.account,
          campaign: s.campaign,
          adset: s.adset,
          why: s.why,
          result: res
        });
        nightlyEntries.push({
          account: s.account,
          state: s.state || resolveState(s.campaign),
          campaign: s.campaign,
          adset: s.adset,
          target: s.adset || s.campaign,
          targetId: s.id,
          from: s.currentBudgetRs ?? '',
          to: s.newBudgetRs ?? '',
          action: s.action || 'BUDGET DOWN',
          ok,
          detail: s.why,
          result: res,
          error: ok ? '' : res
        });
      }
      rs.state.nightCutAppliedDate = todayStr;
    } else {
      if (apply) rs.state.nightCutAppliedDate = todayStr;
      for (const s of r.suggestions) {
        s.result = apply ? '' : '(dry run)';
        rows.push({
          at: new Date().toISOString(),
          account: s.account,
          campaign: s.campaign,
          adset: s.adset,
          why: s.why,
          result: '(dry run)'
        });
      }
    }

    const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
    const nonNightly = (rs.lastSuggestions || []).filter(s => s.subtype !== 'nightly_down');
    rs.lastSuggestions = [...r.suggestions, ...nonNightly];
    rs.lastSuggestionsMeta = {
      ...(rs.lastSuggestionsMeta || {}),
      updatedAt: new Date().toISOString(),
      source: apply ? 'nightly_apply' : 'nightly_dry_run',
      elapsedSec,
      total: rs.lastSuggestions.length,
      pauseCount: rs.lastSuggestions.filter(s => s.type === 'pause').length,
      unpauseCount: rs.lastSuggestions.filter(s => s.type === 'unpause').length,
      budgetCount: rs.lastSuggestions.filter(s => s.type === 'budget').length,
      errors: r.errors
    };
    appendRunLog(rs, 'budget', {
      id: `night_${Date.now()}`,
      at: new Date().toISOString(),
      kind: apply ? '11:30 PM BUDGET DOWN' : '11:30 PM DRY RUN',
      source,
      elapsedSec,
      done,
      fail,
      found: r.suggestions.length,
      errors: r.errors,
      items: rows
    });
    if (apply) {
      appendRunLog(rs, 'auto', {
        id: `nightauto_${Date.now()}`,
        at: new Date().toISOString(),
        mode: '11:30 PM Budget Cut',
        source,
        elapsedSec,
        paused: 0,
        unpaused: 0,
        budgetRaised: done,
        done,
        fail,
        errors: r.errors
      });
      recordAutomationRun({
        rs,
        module: 'nightly_cut',
        moduleLabel: '11:30 PM Budget Cut',
        source,
        elapsedSec,
        entries: nightlyEntries,
        errors: r.errors,
        emptyNote: 'Checked ≥3d active ad sets (<80% spend) — 0 budget cuts needed.'
      });
    } else {
      recordAutomationRun({
        rs, module: 'nightly_cut', moduleLabel: '11:30 PM Budget Cut', source, elapsedSec,
        dryRun: true, suggestions: r.suggestions, errors: r.errors,
        emptyNote: 'Dry run — 0 ad sets would be cut.'
      });
    }
    rs.debugLogs = dbgArr.slice(-250);
    saveRulesStore(rs);

    emitProgress(100, `11:30 PM Budget ${apply ? 'Apply' : 'Dry Run'} done`);
    emitLog(
      apply
        ? `🌙 11:30 PM Budget Down applied in ${elapsedSec}s: ${done} lowered, ${fail} failed.`
        : `🌙 11:30 PM Dry Run found ${r.suggestions.length} ad set(s) (≥3d old) below 80% spend.`,
      fail ? 'error' : 'success'
    );
    const out = { ok: true, mode: apply ? 'nightly_apply' : 'nightly_dry_run', suggestions: rs.lastSuggestions, count: r.suggestions.length, done, fail, errors: r.errors };
    broadcastFn('rules_done', out);
    return out;
  } catch (err) {
    if (apply) {
      recordAutomationRun({
        rs,
        module: 'nightly_cut',
        moduleLabel: '11:30 PM Budget Cut',
        source,
        elapsedSec: Math.round((Date.now() - startedAt) / 1000),
        entries: [{ action: 'JOB ERROR', ok: false, target: '11:30 PM Budget Cut', detail: 'Nightly budget job aborted', error: err.message }]
      });
    }
    rs.debugLogs = dbgArr.slice(-250);
    saveRulesStore(rs);
    emitProgress(100, '11:30 PM Budget run failed');
    emitLog(`❌ 11:30 PM Budget error: ${err.message}`, 'error');
    const out = { ok: false, error: err.message };
    broadcastFn('rules_done', out);
    return out;
  } finally {
    isRulesRunning = false;
    currentTaskName = null;
  }
}

async function runSalesBudgetCutJob({ apply = false, source = 'manual', datePreset = null } = {}) {
  if (isRulesRunning) throw new Error(`Already running: ${currentTaskName}`);
  isRulesRunning = true;
  currentTaskName = apply ? 'Apply Sales Budget Cut' : 'Sales Budget Cut Dry Run';
  stopRulesRequested = false;
  const startedAt = Date.now();
  const rs = loadRulesStore();
  const cfg = buildEffectiveConfig(rs.config);
  const dbgArr = [];
  const sSched = (rs.schedules && rs.schedules.salesCut) || {};
  // Always judge on YESTERDAY's full day by default unless user explicitly configured 'today'
  const effectivePreset = datePreset || sSched.datePreset || 'yesterday';

  try {
    emitProgress(10, apply ? `Applying Sales Budget Cut (${effectivePreset})...` : `Scanning ad sets for Sales Budget Cut (${effectivePreset})...`);
    emitLog(`✂️ Running Sales Budget Cut ${apply ? 'Apply' : 'Dry Run'} (${effectivePreset})...`, 'info');
    const r = await computeSalesBudgetCut(cfg, rs.state, dbgArr, emitProgress, {
      accounts: sSched.accounts,
      datePreset: effectivePreset,
      perOrderRs: sSched.perOrderRs,
      floorRs: sSched.floorRs
    });

    let done = 0;
    let fail = 0;
    const rows = [];
    const entries = [];
    if (apply && r.suggestions.length) {
      emitProgress(85, `Cutting ${r.suggestions.length} ad set budget(s)...`);
      const batchResults = await executeActionsBatch(r.suggestions, rs.state, dbgArr);
      for (let i = 0; i < r.suggestions.length; i++) {
        const s = r.suggestions[i];
        const res = batchResults[i] || 'FAIL';
        s.result = res;
        const ok = !res.startsWith('FAIL');
        if (ok) done++;
        else fail++;
        rows.push({ at: new Date().toISOString(), account: s.account, campaign: s.campaign, adset: s.adset, why: s.why, result: res });
        entries.push({
          account: s.account,
          state: s.state || resolveState(s.campaign),
          campaign: s.campaign,
          adset: s.adset,
          target: s.adset || s.campaign,
          targetId: s.id,
          from: s.currentBudgetRs ?? '',
          to: s.newBudgetRs ?? '',
          action: s.action || 'LOWER BUDGET',
          ok,
          detail: s.why,
          result: res,
          error: ok ? '' : res
        });
      }
    } else {
      for (const s of r.suggestions) {
        s.result = apply ? '' : '(dry run)';
        rows.push({ at: new Date().toISOString(), account: s.account, campaign: s.campaign, adset: s.adset, why: s.why, result: '(dry run)' });
      }
    }

    const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
    const nonSalesCut = (rs.lastSuggestions || []).filter(s => s.subtype !== 'sales_cut');
    rs.lastSuggestions = [...r.suggestions, ...nonSalesCut];
    rs.lastSuggestionsMeta = {
      ...(rs.lastSuggestionsMeta || {}),
      updatedAt: new Date().toISOString(),
      source: apply ? 'sales_cut_apply' : 'sales_cut_dry_run',
      elapsedSec,
      total: rs.lastSuggestions.length,
      pauseCount: rs.lastSuggestions.filter(s => s.type === 'pause').length,
      unpauseCount: rs.lastSuggestions.filter(s => s.type === 'unpause').length,
      budgetCount: rs.lastSuggestions.filter(s => s.type === 'budget').length,
      errors: r.errors
    };
    if (apply && source === 'scheduler') {
      rs.state.salesCutAppliedDate = getLocalDateParts(new Date()).dateStr;
    }
    appendRunLog(rs, 'budget', {
      id: `salescut_${Date.now()}`,
      at: new Date().toISOString(),
      kind: apply ? `SALES BUDGET CUT (${effectivePreset})` : `SALES CUT DRY RUN (${effectivePreset})`,
      source,
      elapsedSec,
      done,
      fail,
      found: r.suggestions.length,
      errors: r.errors,
      items: rows
    });
    {
      recordAutomationRun({
        rs,
        module: 'sales_cut',
        moduleLabel: `Sales Budget Cut (${effectivePreset})`,
        source,
        elapsedSec,
        dryRun: !apply,
        suggestions: r.suggestions,
        entries,
        errors: r.errors,
        emptyNote: `Checked active daily-budget ad sets (${effectivePreset}) — 0 cuts needed.`
      });
    }
    rs.debugLogs = dbgArr.slice(-250);
    saveRulesStore(rs);

    emitProgress(100, `Sales Budget Cut ${apply ? 'Apply' : 'Dry Run'} done`);
    emitLog(
      apply
        ? `✂️ Sales Budget Cut (${effectivePreset}) applied in ${elapsedSec}s: ${done} lowered, ${fail} failed.`
        : `✂️ Sales Budget Cut (${effectivePreset}) Dry Run found ${r.suggestions.length} ad set(s) above order tier cap.`,
      fail ? 'error' : 'success'
    );
    const out = { ok: true, mode: apply ? 'sales_cut_apply' : 'sales_cut_dry_run', datePreset: effectivePreset, suggestions: rs.lastSuggestions, count: r.suggestions.length, done, fail, errors: r.errors };
    broadcastFn('rules_done', out);
    return out;
  } catch (err) {
    if (apply) {
      recordAutomationRun({
        rs,
        module: 'sales_cut',
        moduleLabel: 'Sales Budget Cut',
        source,
        elapsedSec: Math.round((Date.now() - startedAt) / 1000),
        entries: [{ action: 'JOB ERROR', ok: false, target: 'Sales Budget Cut', detail: 'Sales cut aborted', error: err.message }]
      });
    }
    rs.debugLogs = dbgArr.slice(-250);
    saveRulesStore(rs);
    emitProgress(100, 'Sales Budget Cut failed');
    emitLog(`❌ Sales Budget Cut error: ${err.message}`, 'error');
    const out = { ok: false, error: err.message };
    broadcastFn('rules_done', out);
    return out;
  } finally {
    isRulesRunning = false;
    currentTaskName = null;
  }
}

async function runHighSpendCutJob({ apply = false, source = 'manual', datePreset = null } = {}) {
  if (isRulesRunning) throw new Error(`Already running: ${currentTaskName}`);
  isRulesRunning = true;
  currentTaskName = apply ? 'Apply High-Spend Cut' : 'High-Spend Cut Dry Run';
  stopRulesRequested = false;
  const startedAt = Date.now();
  const rs = loadRulesStore();
  const cfg = buildEffectiveConfig(rs.config);
  const hSched = (rs.schedules && rs.schedules.highSpendCut) || {};
  const effectivePreset = datePreset || hSched.datePreset || 'yesterday';
  const effThreshold = Math.max(100, num(hSched.thresholdRs || cfg.highSpendCutThreshold, 5000));
  const effCutPct = Math.min(95, Math.max(5, num(hSched.cutPct || cfg.highSpendCutPct, 40)));
  const dbgArr = [];

  try {
    emitProgress(10, apply ? `Applying High-Spend ${effCutPct}% Cut (${effectivePreset})...` : `Scanning high-spend (>₹${effThreshold}) ad sets (${effectivePreset})...`);
    emitLog(`🔥 Running High-Spend >₹${effThreshold} (-${effCutPct}%) Cut ${apply ? 'Apply' : 'Dry Run'} (${effectivePreset})...`, 'info');
    const r = await computeHighSpendCut(cfg, rs.state, dbgArr, emitProgress, {
      accounts: hSched.accounts,
      datePreset: effectivePreset,
      thresholdRs: effThreshold,
      cutPct: effCutPct,
      floorRs: hSched.floorRs
    });

    let done = 0;
    let fail = 0;
    const rows = [];
    const entries = [];
    if (apply && r.suggestions.length) {
      emitProgress(85, `Cutting ${r.suggestions.length} high-spend ad set(s) by ${cfg.highSpendCutPct}%...`);
      const batchResults = await executeActionsBatch(r.suggestions, rs.state, dbgArr);
      for (let i = 0; i < r.suggestions.length; i++) {
        const s = r.suggestions[i];
        const res = batchResults[i] || 'FAIL';
        s.result = res;
        const ok = !res.startsWith('FAIL');
        if (ok) done++;
        else fail++;
        rows.push({ at: new Date().toISOString(), account: s.account, campaign: s.campaign, adset: s.adset, why: s.why, result: res });
        entries.push({
          account: s.account,
          state: s.state || resolveState(s.campaign),
          campaign: s.campaign,
          adset: s.adset,
          target: s.adset || s.campaign,
          targetId: s.id,
          from: s.currentBudgetRs ?? '',
          to: s.newBudgetRs ?? '',
          action: s.action || 'LOWER BUDGET',
          ok,
          detail: s.why,
          result: res,
          error: ok ? '' : res
        });
      }
    } else {
      for (const s of r.suggestions) {
        s.result = apply ? '' : '(dry run)';
        rows.push({ at: new Date().toISOString(), account: s.account, campaign: s.campaign, adset: s.adset, why: s.why, result: '(dry run)' });
      }
    }

    const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
    const nonHighSpend = (rs.lastSuggestions || []).filter(s => s.subtype !== 'high_spend_cut');
    rs.lastSuggestions = [...r.suggestions, ...nonHighSpend];
    rs.lastSuggestionsMeta = {
      ...(rs.lastSuggestionsMeta || {}),
      updatedAt: new Date().toISOString(),
      source: apply ? 'high_spend_cut_apply' : 'high_spend_cut_dry_run',
      elapsedSec,
      total: rs.lastSuggestions.length,
      pauseCount: rs.lastSuggestions.filter(s => s.type === 'pause').length,
      unpauseCount: rs.lastSuggestions.filter(s => s.type === 'unpause').length,
      budgetCount: rs.lastSuggestions.filter(s => s.type === 'budget').length,
      errors: r.errors
    };
    if (apply && source === 'scheduler') {
      rs.state.highSpendCutAppliedDate = getLocalDateParts(new Date()).dateStr;
    }
    appendRunLog(rs, 'budget', {
      id: `highspend_${Date.now()}`,
      at: new Date().toISOString(),
      kind: apply ? `HIGH SPEND -${cfg.highSpendCutPct}% CUT` : `HIGH SPEND CUT DRY RUN`,
      source,
      elapsedSec,
      done,
      fail,
      found: r.suggestions.length,
      errors: r.errors,
      items: rows
    });
    {
      recordAutomationRun({
        rs,
        module: 'high_spend_cut',
        moduleLabel: `High-Spend >₹${cfg.highSpendCutThreshold} (-${cfg.highSpendCutPct}%) Cut`,
        source,
        elapsedSec,
        dryRun: !apply,
        suggestions: r.suggestions,
        entries,
        errors: r.errors,
        emptyNote: `Checked active ad sets (${datePreset}) — none exceeded ₹${cfg.highSpendCutThreshold}.`
      });
    }
    rs.debugLogs = dbgArr.slice(-250);
    saveRulesStore(rs);

    emitProgress(100, `High-Spend Cut ${apply ? 'Apply' : 'Dry Run'} done`);
    emitLog(
      apply
        ? `🔥 High-Spend Cut applied in ${elapsedSec}s: ${done} reduced (-${cfg.highSpendCutPct}%), ${fail} failed.`
        : `🔥 High-Spend Cut Dry Run found ${r.suggestions.length} ad set(s) > ₹${cfg.highSpendCutThreshold} (${datePreset}).`,
      fail ? 'error' : 'success'
    );
    const out = { ok: true, mode: apply ? 'high_spend_cut_apply' : 'high_spend_cut_dry_run', datePreset, suggestions: rs.lastSuggestions, count: r.suggestions.length, done, fail, errors: r.errors };
    broadcastFn('rules_done', out);
    return out;
  } catch (err) {
    if (apply) {
      recordAutomationRun({
        rs,
        module: 'high_spend_cut',
        moduleLabel: 'High-Spend 40% Cut',
        source,
        elapsedSec: Math.round((Date.now() - startedAt) / 1000),
        entries: [{ action: 'JOB ERROR', ok: false, target: 'High-Spend Cut', detail: 'High-spend cut aborted', error: err.message }]
      });
    }
    rs.debugLogs = dbgArr.slice(-250);
    saveRulesStore(rs);
    emitProgress(100, 'High-Spend Cut failed');
    emitLog(`❌ High-Spend Cut error: ${err.message}`, 'error');
    const out = { ok: false, error: err.message };
    broadcastFn('rules_done', out);
    return out;
  } finally {
    isRulesRunning = false;
    currentTaskName = null;
  }
}

async function refreshStateDashboard() {
  if (isRulesRunning) throw new Error(`Already running: ${currentTaskName}`);
  isRulesRunning = true;
  currentTaskName = 'Refresh State Dashboard';
  stopRulesRequested = false;
  const startedAt = Date.now();
  const rs = loadRulesStore();
  const cfg = buildEffectiveConfig(rs.config);
  const dbgArr = [];

  try {
    const accts = accountsToRun(cfg);
    const allAds = [];
    const errors = [];

    let doneDash = 0;
    await mapAccountsBounded(accts, async acct => {
      if (stopRulesRequested) throw new Error('STOPPED: Cancelled by user.');
      const realList = await resolveRealMatch(acct, cfg, dbgArr);
      try {
        const ads = await fetchAds(acct, realList, dbgArr);
        for (const ad of ads) {
          if (isCampaignExcluded(ad.campaign)) continue;
          ad.account = acct.name;
          ad.state = resolveState(ad.campaign);
          if (stateAllowed(ad.state, cfg)) allAds.push(ad);
        }
      } catch (e) {
        errors.push(`${acct.name}: ${e.message}`);
      }
      doneDash++;
      emitProgress(Math.round((doneDash / Math.max(1, accts.length)) * 100), `Fetched ${acct.name} (${doneDash}/${accts.length})...`);
    }, 3);

    rs.lastDashboard = buildDashboardData(allAds);
    rs.debugLogs = dbgArr.slice(-250);
    saveRulesStore(rs);
    const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
    emitProgress(100, `State Dashboard refreshed (${allAds.length} active ads)`);
    emitLog(`📊 State Dashboard refreshed in ${elapsedSec}s: ${allAds.length} active ads across ${rs.lastDashboard.states.length} state(s).`, 'success');
    const out = { ok: true, mode: 'dashboard', dashboard: rs.lastDashboard, errors };
    broadcastFn('rules_done', out);
    return out;
  } catch (err) {
    emitProgress(100, 'Dashboard refresh failed');
    emitLog(`❌ Dashboard refresh error: ${err.message}`, 'error');
    const out = { ok: false, error: err.message };
    broadcastFn('rules_done', out);
    return out;
  } finally {
    isRulesRunning = false;
    currentTaskName = null;
  }
}

async function listCustomConversions() {
  const rs = loadRulesStore();
  const cfg = buildEffectiveConfig(rs.config);
  const accts = accountsToRun(cfg);
  const rows = [];
  for (const acct of accts) {
    try {
      const b = await apiGet(edgeUrl(acct.id, 'customconversions', 'fields=id,name&limit=100'), acct.token, null, acct.name);
      for (const c of (b.data || [])) {
        rows.push({
          account: acct.name,
          id: String(c.id),
          name: c.name || '',
          actionType: `offsite_conversion.custom.${c.id}`
        });
      }
    } catch (e) {
      rows.push({ account: acct.name, id: '', name: `ERROR: ${e.message}`, actionType: '' });
    }
  }
  return rows;
}

function getRulesStatePayload() {
  const rs = loadRulesStore();
  const pausedList = Object.entries(rs.state.paused || {}).map(([adId, rec]) => ({
    adId,
    account: rec.account,
    adsetId: rec.adsetId,
    adName: rec.adName || '',
    campaign: rec.campaign || '',
    pausedAt: rec.t ? new Date(rec.t).toISOString() : null
  }));
  const cooldownList = Object.entries(rs.state.bgtLast || {}).map(([asid, ts]) => {
    const remainingMs = Math.max(0, BUDGET_GAP_MS - (Date.now() - ts));
    return {
      adsetId: asid,
      origBudgetRs: rs.state.orig[asid] ? round2(rs.state.orig[asid] / CURRENCY_DIVISOR) : null,
      lastRaisedAt: new Date(ts).toISOString(),
      cooldownRemainingMin: Math.ceil(remainingMs / 60000)
    };
  });
  const localNow = getLocalDateParts();

  const normalizedLogs = (rs.automationLogs || []).map(item => (
    item && item.status === 'FAILED'
      ? { ...item, fixHint: diagnoseFailureHint(item.error || item.result) || item.fixHint || '' }
      : item
  ));
  const rulesAutomationLogs = normalizedLogs.filter(x => !ANALYZER_LOG_MODULES.has(x.module)).slice(0, 300);
  const analyzerAutomationLogs = normalizedLogs.filter(x => ANALYZER_LOG_MODULES.has(x.module)).slice(0, 300);

  return {
    ok: true,
    isRulesRunning,
    currentTaskName,
    istHour: localNow.hour,
    istDate: localNow.dateStr,
    config: rs.config,
    ruleExclusions: getRuleExclusions(),
    defaults: DEFAULT_RULES_CONFIG,
    hourlyBudgetConfig: rs.hourlyBudgetConfig,
    schedules: rs.schedules,
    lastSuggestions: rs.lastSuggestions || [],
    lastSuggestionsMeta: rs.lastSuggestionsMeta || null,
    lastDashboard: rs.lastDashboard || null,
    autoLogs: (rs.autoLogs || []).slice(0, 25),
    budgetLogs: (rs.budgetLogs || []).slice(0, 25),
    automationLogs: normalizedLogs.slice(0, 300),
    rulesAutomationLogs,
    analyzerAutomationLogs,
    debugLogs: (rs.debugLogs || []).slice(-120).reverse(),
    stateSummary: {
      origBudgetsCount: Object.keys(rs.state.orig || {}).length,
      cooldownsCount: Object.keys(rs.state.bgtLast || {}).length,
      pausedWatchCount: pausedList.length,
      nightCutAppliedDate: rs.state.nightCutAppliedDate || '',
      pausedList: pausedList.slice(0, 100),
      cooldownList: cooldownList.slice(0, 100)
    }
  };
}

function resetStoredRulesState() {
  const rs = loadRulesStore();
  rs.state = {
    orig: {},
    bgtLast: {},
    cptScaleSalesDay: '',
    cptScaleLastSales: {},
    paused: {},
    nightCutAppliedDate: '',
    lastBudgetRunAt: 0
  };
  convCache.clear();
  saveRulesStore(rs);
  return getRulesStatePayload();
}

function requestRulesStop() {
  stopRulesRequested = true;
  emitLog('🛑 Stop requested for running Rules job.', 'error');
  return { ok: true, isRulesRunning };
}

function setPusherAutoRunner(fn) {
  if (typeof fn === 'function') pusherAutoRunner = fn;
}

function computeNextPusherRunIso(sched, nowMs = Date.now()) {
  if (!sched || !sched.enabled) return null;
  if (sched.mode === 'interval') {
    const ms = Math.max(15, num(sched.intervalMin, 180)) * 60 * 1000;
    return new Date(nowMs + ms).toISOString();
  }
  const hrs = Array.isArray(sched.hours) && sched.hours.length ? sched.hours.map(h => parseInt(h, 10)).filter(h => h >= 0 && h <= 23).sort((a, b) => a - b) : [0, 9, 14];
  const { hour: curH, minute: curM } = getLocalDateParts(new Date(nowMs));
  // IST is UTC+05:30 fixed; calculate delta minutes cleanly to next scheduled hour
  let minDelta = null;
  for (const h of hrs) {
    let deltaMin = (h - curH) * 60 + (5 - curM);
    if (deltaMin <= 0) deltaMin += 24 * 60;
    if (minDelta === null || deltaMin < minDelta) minDelta = deltaMin;
  }
  return minDelta !== null ? new Date(nowMs + minDelta * 60 * 1000).toISOString() : null;
}

/** Ads per ad set for a timer slot (IST hour) — from the timer table, else the default number. */
function pusherAdsForHour(sched, hour) {
  const v = sched && sched.slotAds && sched.slotAds[String(hour)];
  const n = parseInt(v, 10);
  return Math.max(1, Math.min(20, Number.isInteger(n) ? n : (parseInt(sched && sched.targetLiveAds, 10) || 6)));
}

async function runPusherAutoScheduleNow(source = 'scheduler', { slotHour = null } = {}) {
  if (!pusherAutoRunner || isPusherRunning) return null;
  const rs = loadRulesStore();
  const base = rs.schedules.pusherAuto || {};
  // A timer slot uses its own number of ads from the timer table
  const sched = slotHour !== null && base.mode !== 'interval'
    ? { ...base, targetLiveAds: pusherAdsForHour(base, slotHour), slotHour }
    : base;
  isPusherRunning = true;
  const now = Date.now();
  try {
    const out = await pusherAutoRunner(sched, source);
    const rsAfter = loadRulesStore();
    rsAfter.schedules.pusherAuto = {
      ...rsAfter.schedules.pusherAuto,
      lastRunAt: new Date(now).toISOString(),
      nextRunAt: computeNextPusherRunIso(rsAfter.schedules.pusherAuto, now + 60000),
      lastSummary: (out && out.summary) || 'Completed'
    };
    saveRulesStore(rsAfter);
    return out;
  } catch (e) {
    const rsErr = loadRulesStore();
    rsErr.schedules.pusherAuto = {
      ...rsErr.schedules.pusherAuto,
      lastRunAt: new Date(now).toISOString(),
      lastSummary: `Error: ${e.message}`
    };
    recordAutomationRun({
      rs: rsErr,
      module: 'pusher_auto',
      moduleLabel: 'Auto Ad Pusher',
      source,
      entries: [{ action: 'JOB ERROR', ok: false, target: 'Auto Ad Pusher Timer', detail: 'Scheduled Auto-Push failed', error: e.message }]
    });
    saveRulesStore(rsErr);
    throw e;
  } finally {
    isPusherRunning = false;
  }
}

// ─── BACKGROUND SCHEDULER (REPLACES GOOGLE APPS SCRIPT TRIGGERS) ──────────────
async function schedulerTick() {
  const rs = loadRulesStore();
  const now = Date.now();
  const { dateStr, hour, minute } = getLocalDateParts();

  // Check Auto Ad Pusher timer (can run independently when Rules engine isn't busy)
  if (!isRulesRunning && !isPusherRunning && rs.schedules.pusherAuto && rs.schedules.pusherAuto.enabled && pusherAutoRunner) {
    const pSched = rs.schedules.pusherAuto;
    let shouldTrigger = false;
    let slotKey = pSched.lastRunSlot || '';
    if (pSched.mode === 'interval') {
      const intervalMs = Math.max(15, num(pSched.intervalMin, 180)) * 60 * 1000;
      const last = pSched.lastRunAt ? new Date(pSched.lastRunAt).getTime() : 0;
      if (!last || (now - last) >= intervalMs) {
        shouldTrigger = true;
        slotKey = `${dateStr}_${hour}_${minute}`;
      }
    } else {
      const hrs = Array.isArray(pSched.hours) && pSched.hours.length ? pSched.hours.map(x => parseInt(x, 10)) : [0, 9, 14];
      const curSlot = `${dateStr}_${hour}`;
      if (hrs.includes(hour) && minute >= 0 && minute <= 25 && pSched.lastRunSlot !== curSlot) {
        shouldTrigger = true;
        slotKey = curSlot;
      }
    }
    if (shouldTrigger) {
      rs.schedules.pusherAuto.lastRunSlot = slotKey;
      saveRulesStore(rs);
      await runPusherAutoScheduleNow('scheduler', { slotHour: pSched.mode === 'interval' ? null : hour });
      return;
    }
  }

  if (isRulesRunning) return;

  // 1. Auto-Apply Rules (every N min, default 30 min)
  if (rs.schedules.autoApply && rs.schedules.autoApply.enabled) {
    const intervalMs = Math.max(5, num(rs.schedules.autoApply.intervalMin, 30)) * 60 * 1000;
    const last = rs.schedules.autoApply.lastRunAt ? new Date(rs.schedules.autoApply.lastRunAt).getTime() : 0;
    if (!last || (now - last) >= intervalMs) {
      rs.schedules.autoApply.lastRunAt = new Date(now).toISOString();
      rs.schedules.autoApply.nextRunAt = new Date(now + intervalMs).toISOString();
      saveRulesStore(rs);
      await runRulesApplyNow('scheduler');
      return;
    }
  }

  // 2. Budget Auto-Raise (configurable interval, default 30m, 1-sale ₹600 cap)
  if (rs.schedules.budgetAuto && rs.schedules.budgetAuto.enabled) {
    const gapMin = Math.max(5, num(rs.schedules.budgetAuto.intervalMin || (rs.config && rs.config.budgetGapMinutes), DEFAULT_BUDGET_GAP_MIN));
    const gapMs = Math.max(60 * 1000, gapMin * 60 * 1000 - 30 * 1000);
    const last = rs.state.lastBudgetRunAt || (rs.schedules.budgetAuto.lastRunAt ? new Date(rs.schedules.budgetAuto.lastRunAt).getTime() : 0);
    if (!last || (now - last) >= gapMs) {
      rs.schedules.budgetAuto.lastRunAt = new Date(now).toISOString();
      rs.schedules.budgetAuto.nextRunAt = new Date(now + gapMin * 60 * 1000).toISOString();
      saveRulesStore(rs);
      await runBudgetJob({ apply: true, source: 'scheduler' });
      return;
    }
  }

  // 2B. Shopify Order-by-Order Budget Scaling (replaced old Hourly CPT Scale)
  if (rs.schedules.shopifyOrderScale && rs.schedules.shopifyOrderScale.enabled) {
    const sc = normalizeShopifyOrderScaleSettings(rs.schedules.shopifyOrderScale);
    const intervalMs = Math.max(1, sc.pollIntervalMin) * 60 * 1000;
    const last = sc.lastRunAt ? new Date(sc.lastRunAt).getTime() : 0;
    if (isHourInWindow(hour, sc.startHour, sc.endHour) && (!last || (now - last) >= intervalMs - 10 * 1000)) {
      rs.schedules.shopifyOrderScale.lastRunAt = new Date(now).toISOString();
      rs.schedules.shopifyOrderScale.nextRunAt = new Date(now + intervalMs).toISOString();
      saveRulesStore(rs);
      await runShopifyOrderScaleJob({ apply: true, source: 'scheduler' });
      return;
    }
  }

  // 3. 11:30 PM Nightly Budget Down (runs once per day inside window)
  if (rs.schedules.nightlyCut && rs.schedules.nightlyCut.enabled) {
    const targetH = num(rs.schedules.nightlyCut.hour, 23);
    const targetM = num(rs.schedules.nightlyCut.minute, 30);
    const inWindow = (hour === targetH && minute >= targetM && minute <= Math.min(59, targetM + 20));
    if (inWindow && rs.state.nightCutAppliedDate !== dateStr) {
      rs.schedules.nightlyCut.lastRunAt = new Date(now).toISOString();
      saveRulesStore(rs);
      await runNightlyBudgetJob({ apply: true, source: 'scheduler', datePreset: rs.schedules.nightlyCut.datePreset || (targetH < 12 ? 'yesterday' : 'today') });
      return;
    }
  }

  // 4. 2:00 AM High-Spend > ₹5,000 (-40%) Cut (previous day stats, editable time)
  if (rs.schedules.highSpendCut && rs.schedules.highSpendCut.enabled) {
    const targetH = num(rs.schedules.highSpendCut.hour, 2);
    const targetM = num(rs.schedules.highSpendCut.minute, 0);
    const inWindow = (hour === targetH && minute >= targetM && minute <= Math.min(59, targetM + 20));
    if (inWindow && rs.state.highSpendCutAppliedDate !== dateStr) {
      rs.schedules.highSpendCut.lastRunAt = new Date(now).toISOString();
      saveRulesStore(rs);
      await runHighSpendCutJob({ apply: true, source: 'scheduler', datePreset: rs.schedules.highSpendCut.datePreset || 'yesterday' });
      return;
    }
  }

  // 5. 3:00 AM Yesterday Sales Budget Cut (reset to max(300, orders * 300), editable time)
  if (rs.schedules.salesCut && rs.schedules.salesCut.enabled) {
    const targetH = num(rs.schedules.salesCut.hour, 3);
    const targetM = num(rs.schedules.salesCut.minute, 0);
    const inWindow = (hour === targetH && minute >= targetM && minute <= Math.min(59, targetM + 20));
    if (inWindow && rs.state.salesCutAppliedDate !== dateStr) {
      rs.schedules.salesCut.lastRunAt = new Date(now).toISOString();
      saveRulesStore(rs);
      await runSalesBudgetCutJob({ apply: true, source: 'scheduler', datePreset: rs.schedules.salesCut.datePreset || 'yesterday' });
      return;
    }
  }
}

function startRulesScheduler(broadcast) {
  if (typeof broadcast === 'function') broadcastFn = broadcast;
  if (schedulerTimer) clearInterval(schedulerTimer);
  schedulerTimer = setInterval(() => {
    schedulerTick().catch(err => {
      emitLog(`⚠️ Scheduler error: ${err.message}`, 'error');
    });
  }, 30000);
}

module.exports = {
  pusherAdsForHour,
  DEFAULT_RULES_CONFIG,
  DEFAULT_CPT_SCALE_CONFIG,
  DEFAULT_SHOPIFY_ORDER_SCALE_CONFIG,
  loadRulesStore,
  saveRulesStore,
  getRulesStatePayload,
  runRulesDryRun,
  runRulesApplyNow,
  applySelectedSuggestions,
  runBudgetJob,
  runHourlyCptScaleJob,
  runShopifyOrderScaleJob,
  runNightlyBudgetJob,
  runSalesBudgetCutJob,
  runHighSpendCutJob,
  refreshStateDashboard,
  listCustomConversions,
  resetStoredRulesState,
  clearAutomationLogs,
  recordAutomationRun,
  diagnoseFailureHint,
  requestRulesStop,
  startRulesScheduler,
  setPusherAutoRunner,
  computeNextPusherRunIso,
  runPusherAutoScheduleNow,
  // Exported for unit tests
  resolveState,
  resolveAllStates,
  isCampaignExcluded,
  getExcludedCampaignIds,
  setExcludedCampaignIds,
  isPinCampaign,
  getLocalDateParts,
  isHourInWindow,
  normalizeHourlyCptScaleSettings,
  normalizeShopifyOrderScaleSettings,
  pauseReasons,
  buildEffectiveConfig,
  getAdSetAgeDays,
  isBudgetRaiseItem,
  hasConfirmedSaleForBudgetRaise,
  markShopifyOrderProcessed,
  computeBudgetRaises,
  computeHourlyCptScale,
  computeShopifyOrderScale,
  computeNightlyBudgetDown,
  computeSalesBudgetCut,
  computeHighSpendCut,
  evaluateRules,
  normalizeAccountsSetting,
  filterAccountsScope,
  executeActionsBatch
};
