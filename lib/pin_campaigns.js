'use strict';
// Pin Campaigns (Beta)
//  Sets      = pin-code locations saved in Settings › Locations
//  Bases     = campaign skeletons (editable names, ad sets = route + language)
//  Cycles    = IG rotation: step 1 (IG, goal, attribution) for N days → step 2 … → gap → back to step 1
//  Pairings  = which Set launches with which Base; each pairing walks the cycle on its own dates
// Every pin campaign name starts with "PIN |" so all other automations skip it.

const fs = require('fs');
const path = require('path');
const { DATA_DIR, atomicWriteJson, loadStore, saveStore } = require('./store');
const {
  metaRequest,
  fetchAllMeta,
  resolveRealConversionsForAccount,
  sumRealActions,
  computeAdsetName,
  resolveAdSetMediaGroups
} = require('./meta');
const { scanTopAds } = require('./top_ads');
const { appendActivity, appendActivityBatch, flushActivityNow } = require('./activity_log');

const PIN_PATH = path.join(DATA_DIR, 'pin-campaigns.json');
const ACCOUNT_NAMES = ['MA1', 'MA2', 'MA3', 'MA4', 'FA1', 'FA2', 'FA3', 'FA5'];

const STATE_CODES = {
  'Andhra Pradesh': 'AP', 'Arunachal Pradesh': 'AR', Assam: 'AS', Bihar: 'BR', Chhattisgarh: 'CG', Delhi: 'DL', Goa: 'GA',
  Gujarat: 'GJ', Haryana: 'HR', 'Himachal Pradesh': 'HP', Jharkhand: 'JH', Karnataka: 'KA', Kerala: 'KL',
  'Madhya Pradesh': 'MP', Maharashtra: 'MH', Manipur: 'MN', Meghalaya: 'ML', Mizoram: 'MZ', Nagaland: 'NL',
  Odisha: 'OD', Punjab: 'PB', Rajasthan: 'RJ', Sikkim: 'SK', 'Tamil Nadu': 'TN', Telangana: 'TS', Tripura: 'TR',
  'Uttar Pradesh': 'UP', Uttarakhand: 'UK', 'West Bengal': 'WB', 'Jammu and Kashmir': 'JK', Chandigarh: 'CH', Puducherry: 'PY'
};

const METRICS = ['cpc', 'ctr', 'cvr_real', 'cvr_panel', 'cpt_real', 'cpt_panel'];
const METRIC_LABELS = {
  cpc: 'CPC (₹)', ctr: 'CTR (%)', cvr_real: 'CVR Real (%)', cvr_panel: 'CVR Panel (%)', cpt_real: 'CPT Real (₹)', cpt_panel: 'CPT Panel (₹)'
};
const DEFAULT_CAMP_TEMPLATE = 'PIN | {state} | {set} | {ig} | {goal} {attr} | {date}';

function defaultDayRule(day) {
  const presets = {
    day1: { minSpend: 150, mode: 'any', rules: [{ metric: 'cpc', max: 35 }, { metric: 'ctr', min: 0.6 }] },
    day2: { minSpend: 300, mode: 'any', rules: [{ metric: 'cpc', max: 30 }, { metric: 'ctr', min: 0.8 }, { metric: 'cpt_real', max: 600 }] },
    day3: { minSpend: 400, mode: 'any', rules: [{ metric: 'cpt_real', max: 450 }, { metric: 'cvr_real', min: 1 }] },
    day4: { minSpend: 500, mode: 'any', rules: [{ metric: 'cpt_real', max: 350 }, { metric: 'cpt_panel', max: 300 }] }
  };
  return JSON.parse(JSON.stringify(presets[day]));
}

const DEFAULT_SETTINGS = {
  master: false,
  autoLaunch: { enabled: false, time: '10:00', days: [0, 1, 2, 3, 4, 5, 6], lastRunDate: '' },
  dayRules: { enabled: false, time: '23:45', days: [0, 1, 2, 3, 4, 5, 6], lastRunDate: '' },
  defaultAccount: 'FA2',
  maxPerDay: 0,
  cycles: [
    { ig: '', days: 3, goal: 'CPT', attribution: '7-1-1' },
    { ig: '', days: 3, goal: 'CPT', attribution: '7-1-1' }
  ],
  cycleGapDays: 0,
  minRoas: 0,
  ageMin: 24,
  ageMax: 64,
  gender: 'ALL',
  placements: 'Feed + Story + Reels (Dominant)',
  partnership: 'Auto',
  launchStatus: 'ACTIVE',
  adsPerAdset: 6,
  minGoodAds: 6,
  goodCpt: 250,
  // 'all' = top ads matched by route + language from all 8 accounts, any state; 'state' = same state only
  topAdsScope: 'all',
  finderDays: 7,
  finderFrom: '',
  finderTo: '',
  finderMaxAgeHours: 12,
  rules: { day1: defaultDayRule('day1'), day2: defaultDayRule('day2'), day3: defaultDayRule('day3'), day4: defaultDayRule('day4') }
};

let cache = null;
let running = { launch: false, rules: false, finder: false };
let launcherFn = null;
let broadcastFn = null;
let schedTimer = null;

// ---------- helpers ----------
function clone(o) { return JSON.parse(JSON.stringify(o)); }
function num(v, d = 0) { const n = parseFloat(v); return Number.isFinite(n) ? n : d; }
function int(v, d = 0) { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; }
function newId(p) { return `${p}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`; }
function istParts(date = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false
  });
  const p = {};
  for (const x of fmt.formatToParts(date)) p[x.type] = x.value;
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
  return { dateStr: `${p.year}-${p.month}-${p.day}`, hour: int(p.hour) % 24, minute: int(p.minute), weekday: wd };
}
function istDate(iso) { return iso ? istParts(new Date(iso)).dateStr : ''; }
function daysBetween(fromDateStr, toDateStr) {
  if (!fromDateStr || !toDateStr) return Infinity;
  return Math.round((Date.parse(`${toDateStr}T00:00:00Z`) - Date.parse(`${fromDateStr}T00:00:00Z`)) / 86400000);
}
function addDays(dateStr, n) {
  const d = new Date(Date.parse(`${dateStr}T00:00:00Z`) + n * 86400000);
  return d.toISOString().slice(0, 10);
}
function shortDate(dateStr) {
  const [, m, d] = dateStr.split('-');
  return `${int(d)} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][int(m) - 1]}`;
}
function isDate(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')); }
function normLang(l) { return String(l || '').trim().toLowerCase().slice(0, 3); }
function normState(s) {
  const raw = String(s || '').trim();
  if (!raw) return '';
  const up = raw.toUpperCase();
  for (const [full, code] of Object.entries(STATE_CODES)) {
    if (full.toUpperCase() === up || code === up) return full;
  }
  if (up === 'TG') return 'Telangana';
  if (up === 'OR' || up === 'ORISSA') return 'Odisha';
  return raw.replace(/\b\w/g, c => c.toUpperCase());
}
function stateCode(state) { return STATE_CODES[state] || String(state || '').replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase(); }

// Pin codes + state guess from a saved location (Settings › Locations)
function locationInfo(st, name) {
  const loc = (st.locations || []).find(l => String(l.name || '').trim().toLowerCase() === String(name || '').trim().toLowerCase());
  if (!loc) return null;
  const items = Array.isArray(loc.geoItems) ? loc.geoItems : [];
  const zips = items.filter(g => g.type === 'zip').map(g => String(g.key || '').replace(/^IN:/i, '')).filter(Boolean);
  const regionCount = {};
  for (const g of items) {
    const r = g.type === 'zip' ? g.region : (g.type === 'region' ? g.name : g.region);
    if (r) regionCount[r] = (regionCount[r] || 0) + 1;
  }
  const topRegion = Object.entries(regionCount).sort((a, b) => b[1] - a[1])[0];
  return {
    name: loc.name,
    pins: zips,
    otherPlaces: items.length - zips.length,
    excluded: Array.isArray(loc.excludeGeoItems) ? loc.excludeGeoItems.length : 0,
    state: topRegion ? normState(topRegion[0]) : ''
  };
}

function emit(type, payload) { if (broadcastFn) { try { broadcastFn(type, payload); } catch { } } }
function logLine(cat, msg, type = 'info', extra = {}) {
  emit('pin_log', { cat, msg, type, at: new Date().toISOString() });
  try { appendActivity({ cat, kind: 'line', msg, status: type === 'error' ? 'FAILED' : 'INFO', ...extra }); } catch { }
}

// ---------- storage ----------
function cleanCycle(c) {
  return {
    ig: String((c && c.ig) || '').trim(),
    days: Math.max(1, Math.min(60, int(c && c.days, 3) || 3)),
    goal: String((c && c.goal) || '').toUpperCase() === 'ROAS' ? 'ROAS' : 'CPT',
    attribution: /1-1-1/.test(String((c && c.attribution) || '')) ? '1-1-1' : '7-1-1'
  };
}
function migrate(d) {
  const out = d && typeof d === 'object' ? d : {};
  const inS = out.settings || {};
  const s = { ...clone(DEFAULT_SETTINGS), ...inS };
  s.autoLaunch = { ...DEFAULT_SETTINGS.autoLaunch, ...(inS.autoLaunch || {}) };
  s.dayRules = { ...DEFAULT_SETTINGS.dayRules, ...(inS.dayRules || {}) };
  s.rules = { ...clone(DEFAULT_SETTINGS.rules), ...(inS.rules || {}) };
  s.cycles = (Array.isArray(inS.cycles) && inS.cycles.length ? inS.cycles : DEFAULT_SETTINGS.cycles).map(cleanCycle);
  for (const k of ['routes', 'routeWindow', 'igSplit', 'autoRotateGoal', 'perStatePerDay', 'cooldownDays', 'product', 'budget', 'bidStrategy', 'bid']) delete s[k];
  return {
    settings: s,
    bases: Array.isArray(out.bases) ? out.bases : [],
    pairings: Array.isArray(out.pairings) ? out.pairings : [],
    // sets from the old sheet design, kept so nothing the user added is lost
    legacyRows: Array.isArray(out.legacyRows) ? out.legacyRows : (Array.isArray(out.rows) ? out.rows.map(r => ({ location: r.location || '', state: r.state || '', lang: r.lang || '', account: r.account || '' })) : []),
    launched: Array.isArray(out.launched) ? out.launched : [],
    finder: out.finder || null,
    lastPlan: out.lastPlan || null,
    lastRules: out.lastRules || null
  };
}
function loadPin() {
  if (cache) return cache;
  try {
    cache = migrate(fs.existsSync(PIN_PATH) ? JSON.parse(fs.readFileSync(PIN_PATH, 'utf8')) : {});
  } catch {
    cache = migrate({});
  }
  return cache;
}
function savePin(d) {
  cache = d;
  atomicWriteJson(PIN_PATH, d);
}

// ---------- bases (campaign skeletons) ----------
function cleanBase(b, existing) {
  const product = String(b.product || '').toUpperCase() === 'MT' ? 'MT' : 'AT';
  let tpl = String(b.campNameTemplate || DEFAULT_CAMP_TEMPLATE).trim() || DEFAULT_CAMP_TEMPLATE;
  if (!/^\s*PIN\s*\|/i.test(tpl)) tpl = `PIN | ${tpl}`; // keeps other automations away from it
  const adsets = (Array.isArray(b.adsets) ? b.adsets : [])
    .map(a => ({
      route: String(a.route || '').trim(),
      lang: String(a.lang || '').trim(),
      adsCount: Math.max(1, Math.min(50, int(a.adsCount, 0) || 0)) || 0,
      name: String(a.name || '').trim()
    }))
    .filter(a => a.route && a.lang);
  return {
    id: existing ? existing.id : newId('base'),
    name: String(b.name || '').trim() || `Base ${Date.now().toString(36)}`,
    state: normState(b.state || ''),
    product,
    account: ACCOUNT_NAMES.includes(String(b.account || '').toUpperCase()) ? String(b.account).toUpperCase() : '',
    campNameTemplate: tpl,
    budget: Math.max(1, num(b.budget, 300) || 300),
    bidStrategy: ['Lowest Cost', 'Cost Cap', 'Bid Cap'].includes(b.bidStrategy) ? b.bidStrategy : 'Lowest Cost',
    bid: Math.max(0, num(b.bid, 0)),
    excludeState: String(b.excludeState || '').trim(),
    adsets,
    updatedAt: new Date().toISOString(),
    createdAt: existing ? existing.createdAt : new Date().toISOString()
  };
}
function saveBase(b) {
  const d = loadPin();
  const idx = b.id ? d.bases.findIndex(x => x.id === b.id) : -1;
  const clean = cleanBase(b, idx >= 0 ? d.bases[idx] : null);
  if (!clean.adsets.length) return { ok: false, error: 'Add at least one ad set (route + language).' };
  if (d.bases.some(x => x.id !== clean.id && x.name.toLowerCase() === clean.name.toLowerCase())) return { ok: false, error: `A base named "${clean.name}" already exists.` };
  if (idx >= 0) d.bases[idx] = clean; else d.bases.push(clean);
  savePin(d);
  return { ok: true, base: clean };
}
function deleteBase(id) {
  const d = loadPin();
  const used = d.pairings.filter(p => p.baseId === id).length;
  if (used) return { ok: false, error: `This base is used by ${used} pairing(s) — delete or change those first.` };
  d.bases = d.bases.filter(b => b.id !== id);
  savePin(d);
  return { ok: true };
}

// ---------- pairings (Set + Base) ----------
function addPairings({ sets = [], baseId = '', startDate = '' } = {}) {
  const d = loadPin();
  const st = loadStore();
  const base = d.bases.find(b => b.id === baseId);
  if (!base) return { ok: false, error: 'Pick a base.' };
  const today = istParts().dateStr;
  const start = isDate(startDate) && startDate >= today ? startDate : today;
  let added = 0;
  const errors = [];
  for (const name of sets) {
    const info = locationInfo(st, name);
    if (!info) { errors.push(`"${name}": location not found`); continue; }
    if (!info.pins.length) { errors.push(`"${info.name}": has no pin codes`); continue; }
    if (d.pairings.some(p => p.location === info.name && p.baseId === base.id)) { errors.push(`"${info.name}" + "${base.name}" already paired`); continue; }
    d.pairings.push({ id: newId('pair'), location: info.name, baseId: base.id, enabled: true, step: 0, round: 1, nextDate: start, history: [], createdAt: new Date().toISOString() });
    added++;
  }
  savePin(d);
  return { ok: true, added, errors };
}
function updatePairings(ids, patch = {}) {
  const d = loadPin();
  const set = new Set(ids || []);
  const today = istParts().dateStr;
  let n = 0;
  for (const p of d.pairings) {
    if (!set.has(p.id)) continue;
    if (patch.enabled !== undefined) p.enabled = !!patch.enabled;
    if (patch.baseId && d.bases.some(b => b.id === patch.baseId)) p.baseId = patch.baseId;
    if (patch.nextDate && isDate(patch.nextDate)) p.nextDate = patch.nextDate;
    if (patch.step !== undefined) {
      const len = Math.max(1, d.settings.cycles.length);
      p.step = Math.max(0, Math.min(len - 1, int(patch.step, 0)));
    }
    if (patch.resetCycle) { p.step = 0; p.round = 1; p.nextDate = today; }
    n++;
  }
  savePin(d);
  return { ok: true, updated: n };
}
function deletePairings(ids) {
  const d = loadPin();
  const set = new Set(ids || []);
  const before = d.pairings.length;
  d.pairings = d.pairings.filter(p => !set.has(p.id));
  savePin(d);
  return { ok: true, deleted: before - d.pairings.length };
}

// After a launch: move to the next cycle step; after the last step wait the gap, then start again at step 1
function advancePairing(p, s, launchDate) {
  const cycles = s.cycles.length ? s.cycles : DEFAULT_SETTINGS.cycles;
  const cur = cycles[p.step % cycles.length];
  let next = addDays(launchDate, cur.days);
  let step = p.step + 1;
  let round = p.round || 1;
  if (step >= cycles.length) {
    step = 0;
    round += 1;
    next = addDays(next, Math.max(0, int(s.cycleGapDays, 0)));
  }
  return { step, round, nextDate: next };
}

// Preview of the next few launches for one pairing
function cyclePreview(p, s, count = 6) {
  const cycles = s.cycles.length ? s.cycles : DEFAULT_SETTINGS.cycles;
  const out = [];
  let cur = { step: p.step % cycles.length, round: p.round || 1, nextDate: p.nextDate };
  for (let i = 0; i < count; i++) {
    const c = cycles[cur.step];
    out.push({ date: cur.nextDate, step: cur.step + 1, round: cur.round, ig: c.ig || 'Broad', goal: c.goal, attribution: c.attribution });
    cur = { ...cur, ...advancePairing(cur, s, cur.nextDate) };
  }
  return out;
}

// ---------- settings ----------
function updateSettings(patch = {}) {
  const d = loadPin();
  const s = d.settings;
  const p = patch || {};
  if (p.master !== undefined) s.master = !!p.master;
  for (const k of ['autoLaunch', 'dayRules']) {
    if (!p[k]) continue;
    if (p[k].enabled !== undefined) s[k].enabled = !!p[k].enabled;
    if (p[k].time && /^\d{1,2}:\d{2}$/.test(p[k].time)) s[k].time = p[k].time.padStart(5, '0');
    if (Array.isArray(p[k].days)) s[k].days = p[k].days.map(x => int(x)).filter(x => x >= 0 && x <= 6);
  }
  if (p.defaultAccount && ACCOUNT_NAMES.includes(String(p.defaultAccount).toUpperCase())) s.defaultAccount = String(p.defaultAccount).toUpperCase();
  for (const k of ['adsPerAdset', 'minGoodAds', 'finderDays', 'ageMin', 'ageMax', 'finderMaxAgeHours', 'maxPerDay', 'cycleGapDays']) {
    if (p[k] !== undefined && p[k] !== '') s[k] = Math.max(0, int(p[k], s[k]));
  }
  for (const k of ['goodCpt', 'minRoas']) {
    if (p[k] !== undefined && p[k] !== '') s[k] = Math.max(0, num(p[k], s[k]));
  }
  if (p.topAdsScope) s.topAdsScope = p.topAdsScope === 'state' ? 'state' : 'all';
  for (const k of ['gender', 'placements', 'partnership', 'launchStatus']) {
    if (p[k]) s[k] = String(p[k]);
  }
  if (Array.isArray(p.cycles) && p.cycles.length) {
    s.cycles = p.cycles.slice(0, 20).map(cleanCycle);
    for (const pr of d.pairings) if (pr.step >= s.cycles.length) pr.step = 0;
  }
  for (const k of ['finderFrom', 'finderTo']) {
    if (p[k] !== undefined) s[k] = isDate(p[k]) ? String(p[k]) : '';
  }
  if (p.rules && typeof p.rules === 'object') {
    for (const day of ['day1', 'day2', 'day3', 'day4']) {
      const r = p.rules[day];
      if (!r) continue;
      s.rules[day] = {
        minSpend: Math.max(0, num(r.minSpend, 0)),
        mode: r.mode === 'all' ? 'all' : 'any',
        rules: (Array.isArray(r.rules) ? r.rules : []).filter(x => METRICS.includes(x.metric)).map(x => {
          const o = { metric: x.metric };
          if (x.min !== undefined && x.min !== '' && x.min !== null) o.min = num(x.min);
          if (x.max !== undefined && x.max !== '' && x.max !== null) o.max = num(x.max);
          return o;
        }).filter(x => x.min !== undefined || x.max !== undefined)
      };
    }
  }
  savePin(d);
  return { ok: true, settings: s };
}

function nextRunIso(sched) {
  if (!sched || !sched.enabled) return '';
  const [hh, mm] = String(sched.time || '10:00').split(':').map(x => int(x));
  const days = Array.isArray(sched.days) && sched.days.length ? sched.days : [0, 1, 2, 3, 4, 5, 6];
  const now = istParts();
  for (let add = 0; add < 8; add++) {
    const dateStr = addDays(now.dateStr, add);
    const wd = new Date(`${dateStr}T00:00:00Z`).getUTCDay();
    if (!days.includes(wd)) continue;
    if (add === 0) {
      if (sched.lastRunDate === dateStr) continue;
      if (now.hour > hh || (now.hour === hh && now.minute >= mm)) return `${dateStr}T${String(now.hour).padStart(2, '0')}:${String(now.minute).padStart(2, '0')}:00+05:30`;
    }
    return `${dateStr}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00+05:30`;
  }
  return '';
}

function pairingStatus(p, base, info, today) {
  if (!base) return { code: 'off', label: 'Base deleted' };
  if (!info) return { code: 'off', label: 'Set (location) deleted' };
  if (!info.pins.length) return { code: 'off', label: 'Set has no pin codes' };
  if (!p.enabled) return { code: 'off', label: 'Off' };
  if (p.nextDate <= today) return { code: 'due', label: p.nextDate < today ? `Due (since ${shortDate(p.nextDate)})` : 'Due today' };
  return { code: 'wait', label: `Next: ${shortDate(p.nextDate)}` };
}

function getPinState() {
  const d = loadPin();
  const s = d.settings;
  const today = istParts().dateStr;
  const store = loadStore();
  const locations = (store.locations || []).map(l => {
    const info = locationInfo(store, l.name);
    return { name: l.name, pinCount: info.pins.length, otherPlaces: info.otherPlaces, excluded: info.excluded, state: info.state, pins: info.otherPlaces ? undefined : info.pins, updatedAt: l.updatedAt || '' };
  }).sort((a, b) => (b.pinCount > 0) - (a.pinCount > 0) || a.name.localeCompare(b.name));
  const pairings = d.pairings.map(p => {
    const base = d.bases.find(b => b.id === p.baseId) || null;
    const info = locationInfo(store, p.location);
    const st = pairingStatus(p, base, info, today);
    const cyc = s.cycles[p.step % s.cycles.length] || s.cycles[0];
    return {
      ...p,
      baseName: base ? base.name : '(deleted)',
      pinCount: info ? info.pins.length : 0,
      state: (base && base.state) || (info && info.state) || '',
      statusCode: st.code,
      statusLabel: st.label,
      nextStep: { step: (p.step % s.cycles.length) + 1, of: s.cycles.length, ig: cyc.ig || 'Broad', goal: cyc.goal, attribution: cyc.attribution },
      preview: cyclePreview(p, s, Math.min(8, s.cycles.length * 2 + 1)),
      lastLaunch: (p.history || [])[(p.history || []).length - 1] || null
    };
  });
  const driveRoutes = { AT: [], MT: [], ...(store.driveOffersCache || {}) };
  return {
    ok: true,
    settings: s,
    bases: d.bases,
    pairings,
    legacyRows: d.legacyRows,
    locations,
    driveRoutes: { AT: driveRoutes.AT || [], MT: driveRoutes.MT || [] },
    igPresets: (store.igPresets || []).map(x => x.name),
    defaultCampTemplate: DEFAULT_CAMP_TEMPLATE,
    stateCodes: STATE_CODES,
    metrics: METRIC_LABELS,
    finderWindow: finderWindow(s),
    nextLaunch: s.master ? nextRunIso(s.autoLaunch) : '',
    nextRules: s.master ? nextRunIso(s.dayRules) : '',
    dueToday: pairings.filter(p => p.statusCode === 'due').length,
    launchedCount: d.launched.length,
    liveCount: d.launched.filter(c => c.status === 'ACTIVE').length,
    launched: d.launched.slice(-200).reverse(),
    finder: d.finder ? { scannedAt: d.finder.scannedAt, window: d.finder.window, grid: d.finder.grid || [], errors: d.finder.errors || [], totalAds: (d.finder.ads || []).length } : null,
    lastPlan: d.lastPlan,
    lastRules: d.lastRules,
    running
  };
}

function exportCsv() {
  const d = loadPin();
  const st = loadStore();
  const today = istParts().dateStr;
  const head = ['Set (location)', 'Pins', 'Base', 'State', 'Next step', 'Next IG', 'Next goal', 'Next attribution', 'Next date', 'Status', 'Times launched', 'Last campaign'];
  const lines = [head.join(',')];
  const cell = v => { const x = String(v == null ? '' : v); return /[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
  for (const p of d.pairings) {
    const base = d.bases.find(b => b.id === p.baseId);
    const info = locationInfo(st, p.location);
    const c = d.settings.cycles[p.step % d.settings.cycles.length] || {};
    const last = (p.history || [])[(p.history || []).length - 1];
    lines.push([p.location, info ? info.pins.length : 0, base ? base.name : '', (base && base.state) || (info && info.state) || '', `${(p.step % d.settings.cycles.length) + 1}/${d.settings.cycles.length}`, c.ig || 'Broad', c.goal, c.attribution, p.nextDate, pairingStatus(p, base, info, today).label, (p.history || []).length, last ? last.campaignName : ''].map(cell).join(','));
  }
  return '﻿' + lines.join('\r\n');
}

// ---------- finder ----------
function slimAd(a) {
  return {
    uid: a.uid, account: a.account, adId: a.adId, adName: a.adName, adsetId: a.adsetId, adsetName: a.adsetName,
    campaignId: a.campaignId, campaignName: a.campaignName, state: a.state, product: a.product, offer: a.offer, lang: a.lang,
    creativeId: a.creativeId, videoId: a.videoId, imageHash: a.imageHash, thumbUrl: a.thumbUrl, num: a.num, normName: a.normName,
    spend: a.spend, sales: a.sales, cpt: a.cpt, ctr: a.ctr
  };
}
function fingerprint(a) { return a.videoId || a.imageHash || a.creativeId || a.normName || a.adId; }

// Pick ads for one (state, lang[, route]) following the user's order:
// 1) an ad set with >= minGood good ads (CPT <= goodCpt) -> its best ads
// 2) otherwise ads with at least one real sale (best ad set first, then lowest CPT)
// 3) the caller fills the rest from Drive
function pickAds(ads, { state, lang, route, product, want, minGood, goodCpt }) {
  const ls = normLang(lang);
  const cand = ads.filter(a =>
    a.sales > 0 &&
    (!state || a.state === state) &&
    (!ls || normLang(a.lang) === ls) &&
    (!route || String(a.offer || '').toLowerCase() === String(route).toLowerCase()) &&
    (!product || String(a.product || '').toUpperCase() === product)
  );
  const byAdset = new Map();
  for (const a of cand) {
    const g = byAdset.get(a.adsetId) || { adsetId: a.adsetId, adsetName: a.adsetName, account: a.account, campaignName: a.campaignName, ads: [], spend: 0, sales: 0, good: 0 };
    g.ads.push(a);
    g.spend += a.spend;
    g.sales += a.sales;
    if (a.cpt > 0 && a.cpt <= goodCpt) g.good++;
    byAdset.set(a.adsetId, g);
  }
  const sets = Array.from(byAdset.values()).map(g => ({ ...g, cpt: g.sales ? Math.round(g.spend / g.sales) : 0 }));
  const qualified = sets.filter(g => g.good >= minGood).sort((a, b) => (a.cpt - b.cpt) || (b.sales - a.sales));
  const bestAny = sets.slice().sort((a, b) => (b.good - a.good) || (b.sales - a.sales) || (a.cpt - b.cpt))[0] || null;
  const seen = new Set();
  const take = (list, out) => {
    for (const a of list) {
      if (out.length >= want) break;
      const fp = fingerprint(a);
      if (seen.has(fp)) continue;
      seen.add(fp);
      out.push(a);
    }
  };
  let chosen = [];
  let source;
  if (qualified.length) {
    const top = qualified[0];
    const good = top.ads.filter(a => a.cpt > 0 && a.cpt <= goodCpt).sort((a, b) => a.cpt - b.cpt);
    take(good, chosen);
    take(top.ads.slice().sort((a, b) => a.cpt - b.cpt), chosen);
    source = { kind: 'top_set', adset: top.adsetName, account: top.account, good: top.good, cpt: top.cpt };
  } else {
    const best = bestAny ? bestAny.ads.slice().sort((a, b) => a.cpt - b.cpt) : [];
    take(best, chosen);
    take(cand.slice().sort((a, b) => (a.cpt - b.cpt) || (b.sales - a.sales)), chosen);
    source = { kind: chosen.length ? 'real_sale' : 'drive', bestHas: bestAny ? bestAny.good : 0, adset: bestAny ? bestAny.adsetName : '' };
  }
  return { ads: chosen, source, qualifiedCount: qualified.length, best: qualified[0] || bestAny };
}

function buildFinderGrid(ads, s) {
  const byRoute = s.topAdsScope !== 'state';
  const keys = new Map();
  for (const a of ads) {
    if (!a.lang) continue;
    if (byRoute) {
      if (!a.offer || a.offer === 'Unclassified') continue;
      const k = `${a.product}|${String(a.offer).toLowerCase()}|${normLang(a.lang)}`;
      if (!keys.has(k)) keys.set(k, { state: `${a.product} ${a.offer}`, route: a.offer, product: a.product, lang: a.lang });
    } else {
      if (!a.state || a.state === 'Unmapped') continue;
      const k = `${a.state}|${normLang(a.lang)}`;
      if (!keys.has(k)) keys.set(k, { state: a.state, lang: a.lang });
    }
  }
  const grid = [];
  for (const { state, lang, route, product } of keys.values()) {
    const pick = pickAds(ads, byRoute
      ? { state: '', lang, route, product, want: s.adsPerAdset, minGood: s.minGoodAds, goodCpt: s.goodCpt }
      : { state, lang, product: '', want: s.adsPerAdset, minGood: s.minGoodAds, goodCpt: s.goodCpt });
    const b = pick.best;
    grid.push({
      state,
      lang,
      qualified: pick.source.kind === 'top_set',
      adset: b ? b.adsetName : '',
      account: b ? b.account : '',
      goodAds: b ? b.good : 0,
      totalSaleAds: b ? b.ads.length : 0,
      cpt: b ? b.cpt : 0,
      sales: b ? Math.round(b.sales) : 0,
      qualifiedSets: pick.qualifiedCount,
      ads: pick.ads.map(a => ({ adName: a.adName, account: a.account, cpt: a.cpt, sales: a.sales, offer: a.offer, thumbUrl: a.thumbUrl })),
      label: pick.source.kind === 'top_set'
        ? `Top set (${pick.ads.length})`
        : (pick.ads.length ? `Not enough (best has ${pick.source.bestHas}) → real-sale ads ${pick.ads.length}${pick.ads.length < s.adsPerAdset ? ` + Drive ${s.adsPerAdset - pick.ads.length}` : ''}` : 'Drive only')
    });
  }
  grid.sort((a, b) => a.state.localeCompare(b.state) || a.lang.localeCompare(b.lang));
  return grid;
}

function finderWindow(s) {
  const today = istParts().dateStr;
  if (s.finderFrom) {
    const until = s.finderTo && s.finderTo >= s.finderFrom ? s.finderTo : today;
    return { since: s.finderFrom, until: until > today ? today : until, custom: true };
  }
  const n = Math.max(1, int(s.finderDays, 7) || 7);
  return { since: addDays(today, -(n - 1)), until: today, custom: false };
}

async function runFinder({ accounts = ['ALL'], days } = {}) {
  if (running.finder) return { ok: false, error: 'Finder is already running.' };
  running.finder = true;
  const d = loadPin();
  const s = d.settings;
  const nDays = Math.max(1, int(days, s.finderDays) || 7);
  try {
    let { since, until } = finderWindow(s);
    if (days) { until = istParts().dateStr; since = addDays(until, -(nDays - 1)); }
    logLine('pin_launch', `🔎 Top Ad Set finder: scanning ${Array.isArray(accounts) ? accounts.join(', ') : accounts} (${since} → ${until})...`);
    const res = await scanTopAds({ accounts, dateFrom: since, dateTo: until, maxCpt: 1000000, persist: false });
    const ads = (res.ads || []).map(slimAd);
    const grid = buildFinderGrid(ads, s);
    const fresh = loadPin();
    fresh.finder = { scannedAt: Date.now(), window: { since, until }, ads, grid, errors: res.errors || [] };
    savePin(fresh);
    logLine('pin_launch', `🔎 Finder done: ${ads.length} ad(s) with real sales; ${grid.filter(g => g.qualified).length}/${grid.length} ${s.topAdsScope === 'state' ? 'state' : 'route'} × language cells have a top ad set with ${s.minGoodAds}+ good ads.`, 'success');
    return { ok: true, scannedAt: fresh.finder.scannedAt, totalAds: ads.length, grid, errors: res.errors || [] };
  } catch (e) {
    logLine('pin_launch', `❌ Finder failed: ${e.message}`, 'error');
    return { ok: false, error: e.message };
  } finally {
    running.finder = false;
  }
}

// ---------- planner (pairings due today) ----------
function igLabel(preset, idx) { return preset ? `IG${idx + 1}` : 'Broad'; }

function fillTemplate(tpl, vars) {
  return String(tpl || DEFAULT_CAMP_TEMPLATE).replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined ? String(vars[k]) : m)).replace(/\s+/g, ' ').trim();
}

function planBatch(d, { dateStr, onlyIds = null, store = null } = {}) {
  const s = d.settings;
  const today = dateStr || istParts().dateStr;
  const st = store || loadStore();
  const cycles = s.cycles.length ? s.cycles : DEFAULT_SETTINGS.cycles;
  const plans = [];
  const skipped = [];
  const due = d.pairings
    .filter(p => (onlyIds ? onlyIds.has(p.id) : (p.enabled && p.nextDate <= today)))
    .sort((a, b) => a.nextDate.localeCompare(b.nextDate) || a.createdAt.localeCompare(b.createdAt));
  for (const p of due) {
    const base = d.bases.find(b => b.id === p.baseId);
    const info = locationInfo(st, p.location);
    if (!base) { skipped.push({ id: p.id, location: p.location, reason: 'base deleted' }); continue; }
    if (!info || !info.pins.length) { skipped.push({ id: p.id, location: p.location, reason: info ? 'no pin codes' : 'location deleted' }); continue; }
    if (s.maxPerDay > 0 && plans.length >= s.maxPerDay) { skipped.push({ id: p.id, location: p.location, reason: `daily limit ${s.maxPerDay} reached — waits for tomorrow` }); continue; }
    const stepIdx = p.step % cycles.length;
    const c = cycles[stepIdx];
    const state = base.state || info.state || '';
    const igName = c.ig || '';
    const lang = (base.adsets[0] || {}).lang || '';
    const vars = {
      state: stateCode(state) || state, stateName: state, set: info.name, base: base.name, lang,
      ig: igLabel(igName, stepIdx), igName: igName || 'Broad', step: stepIdx + 1, round: p.round || 1,
      goal: c.goal, attr: c.attribution, date: shortDate(today), product: base.product
    };
    plans.push({
      pairingId: p.id,
      location: info.name,
      pins: info.pins.length,
      baseId: base.id,
      baseName: base.name,
      state,
      product: base.product,
      account: base.account || s.defaultAccount,
      ig: igName,
      step: stepIdx + 1,
      steps: cycles.length,
      round: p.round || 1,
      goal: c.goal,
      attribution: c.attribution,
      budget: base.budget,
      bidStrategy: base.bidStrategy,
      bid: base.bid,
      excludeState: base.excludeState,
      campName: fillTemplate(base.campNameTemplate, vars),
      adsetSpecs: base.adsets.map((a, j) => ({ ...a, name: a.name ? fillTemplate(a.name, { ...vars, route: a.route, lang: a.lang, n: j + 1 }) : '' }))
    });
  }
  return { date: today, plans, skipped };
}

function finderIsFresh(d) {
  const f = d.finder;
  const w = finderWindow(d.settings);
  if (!f || !f.window || f.window.since !== w.since || f.window.until !== w.until) return false;
  return !!(f.scannedAt && (Date.now() - f.scannedAt) < (d.settings.finderMaxAgeHours || 12) * 3600000 && Array.isArray(f.ads));
}

function attachAds(plan, d) {
  const s = d.settings;
  const ads = (d.finder && d.finder.ads) || [];
  for (const p of plan.plans) {
    p.adsets = p.adsetSpecs.map((spec, j) => {
      const want = spec.adsCount || s.adsPerAdset;
      const pick = pickAds(ads, { state: s.topAdsScope === 'state' ? p.state : '', lang: spec.lang, route: spec.route, product: p.product, want, minGood: Math.min(s.minGoodAds, want), goodCpt: s.goodCpt });
      const proven = pick.ads.length;
      const drive = Math.max(0, want - proven);
      return {
        route: spec.route,
        lang: spec.lang,
        want,
        asName: spec.name || computeAdsetName(p.product, spec.route, spec.lang, j + 1),
        rows: pick.ads,
        proven,
        drive,
        source: pick.source.kind === 'top_set' ? `Top set ${proven}${drive ? ` + Drive ${drive}` : ''}` : (proven ? `Real-sale ${proven}${drive ? ` + Drive ${drive}` : ''}` : `Drive ${drive}`)
      };
    });
  }
  return plan;
}

// Dry run only: check each route's Drive folder really has creatives for that language
async function checkDriveForPlan(plan) {
  const need = new Map();
  for (const p of plan.plans) {
    for (const a of p.adsets || []) {
      if (a.drive > 0) need.set(`${p.product}|${a.route}|${a.lang}`, { product: p.product, offer: a.route, lang: a.lang });
    }
  }
  const found = new Map();
  await Promise.all(Array.from(need.entries()).map(async ([k, spec]) => {
    try {
      const m = await resolveAdSetMediaGroups({ ...spec, mediaSource: 'drive', driveStartNum: 1, adsCount: 50 });
      found.set(k, (m.groups || []).length);
    } catch {
      found.set(k, 0);
    }
  }));
  for (const p of plan.plans) {
    for (const a of p.adsets || []) {
      if (!(a.drive > 0)) continue;
      const n = found.get(`${p.product}|${a.route}|${a.lang}`) || 0;
      const usable = Math.min(n, a.drive);
      a.driveFound = n;
      if (usable < a.drive) {
        a.source = a.proven
          ? `${a.source.replace(/ \+ Drive \d+$/, '')} + Drive ${usable}${n ? '' : ' ⚠ no Drive files'}`
          : (n ? `Drive ${usable} (only ${n} in folder)` : '⚠ Drive folder empty — ad set will be skipped');
      }
    }
  }
}

function planToQueueItems(plan, d) {
  const s = d.settings;
  const stamp = Date.now().toString(36);
  return plan.plans.map((p, i) => {
    const roas = p.goal === 'ROAS';
    return {
      uid: `pinq_${stamp}_${i}`,
      source: 'pin',
      pinPairingId: p.pairingId,
      accountName: p.account,
      product: p.product,
      state: p.location,
      stateLabel: `${p.state} · ${p.location} (${p.pins} pins)`,
      excludeState: p.excludeState || '',
      budgetMode: 'ABO',
      ig: p.ig || 'Broad (No IG)',
      campName: p.campName,
      budget: p.budget,
      bidStrategy: roas ? 'Lowest Cost' : p.bidStrategy,
      bid: roas ? 0 : p.bid,
      goal: p.goal,
      minRoas: s.minRoas,
      advAudience: 'OFF (Recommended)',
      ageMin: s.ageMin,
      ageMax: s.ageMax,
      gender: s.gender,
      placements: s.placements,
      partnership: s.partnership,
      valueRule: 'None',
      attribution: p.attribution,
      adsCount: s.adsPerAdset,
      status: 'staged',
      statusText: 'Pin batch',
      createdAt: new Date().toISOString(),
      adsets: p.adsets.map(as => ({
        product: p.product,
        offer: as.route,
        lang: as.lang,
        budget: p.budget,
        bidStrategy: roas ? 'Lowest Cost' : p.bidStrategy,
        bid: roas ? 0 : p.bid,
        adsCount: as.want,
        mediaSource: 'mixed',
        topAdRows: as.rows,
        asName: as.asName
      }))
    };
  });
}

function planSummary(plan, extra = {}) {
  return {
    at: new Date().toISOString(),
    date: plan.date,
    skipped: plan.skipped,
    campaigns: plan.plans.map(p => ({
      pairingId: p.pairingId, location: p.location, pins: p.pins, base: p.baseName, state: p.state, account: p.account,
      ig: p.ig || 'Broad', step: p.step, steps: p.steps, round: p.round, goal: p.goal, attribution: p.attribution, campName: p.campName,
      adsets: (p.adsets || []).map(a => ({ route: a.route, lang: a.lang, asName: a.asName, source: a.source, proven: a.proven, drive: a.drive }))
    })),
    ...extra
  };
}

// Launch every pairing that is due today (or just the picked ones). dryRun = plan only.
async function runLaunch({ dryRun = true, source = 'manual', pairingIds = null, session = null } = {}) {
  if (running.launch) return { ok: false, error: 'A pin launch is already running.' };
  running.launch = true;
  const label = dryRun ? 'DRY RUN' : 'LIVE';
  try {
    let d = loadPin();
    const s = d.settings;
    if (!d.pairings.length) return { ok: false, error: 'No pairings yet — connect a Set with a Base first.' };
    const onlyIds = Array.isArray(pairingIds) && pairingIds.length ? new Set(pairingIds) : null;

    let plan = planBatch(d, { onlyIds });
    if (!plan.plans.length) {
      const summary = planSummary(plan, { dryRun, source, note: 'Nothing due today.' });
      d.lastPlan = summary;
      savePin(d);
      logLine('pin_launch', `ℹ️ ${label}: no pairing is due today.`);
      return { ok: true, dryRun, plan: summary, launched: 0 };
    }
    if (!finderIsFresh(d)) {
      logLine('pin_launch', `ℹ️ Top Ad Set data is older than ${s.finderMaxAgeHours}h — refreshing before ${label.toLowerCase()} launch...`);
      const f = await runFinder({ accounts: ['ALL'] });
      if (!f.ok) logLine('pin_launch', `⚠️ Finder failed (${f.error}); ad sets will use Drive creatives only.`, 'error');
      d = loadPin();
      plan = planBatch(d, { onlyIds });
    }
    attachAds(plan, d);
    for (const sk of plan.skipped) logLine('pin_launch', `⏭ ${sk.location}: ${sk.reason}`);

    if (dryRun) {
      await checkDriveForPlan(plan);
      const summary = planSummary(plan, { dryRun: true, source });
      d.lastPlan = summary;
      savePin(d);
      logLine('pin_launch', `🧪 DRY RUN: ${plan.plans.length} campaign(s) would launch.`);
      appendActivityBatch(plan.plans.map(p => ({
        cat: 'pin_launch', kind: 'event', dryRun: true, source, account: p.account, campaign: p.campName, action: 'WOULD LAUNCH',
        detail: `${p.location} + ${p.baseName} · ${p.pins} pins · step ${p.step}/${p.steps} · ${p.ig || 'Broad'} · ${p.goal} ${p.attribution} · ads: ${(p.adsets || []).map(a => `${a.route}/${a.lang}=${a.source}`).join('; ')}`
      })));
      flushActivityNow();
      return { ok: true, dryRun: true, plan: summary, launched: 0 };
    }

    if (!launcherFn) return { ok: false, error: 'Launcher not ready.' };
    const items = planToQueueItems(plan, d);
    const st = loadStore();
    st.stagedQueue = Array.isArray(st.stagedQueue) ? st.stagedQueue : [];
    st.stagedQueue.push(...items);
    saveStore(st);

    // Move each pairing forward now so a crash mid-launch never relaunches the same step
    const nowIso = new Date().toISOString();
    const prevState = new Map();
    for (const p of plan.plans) {
      const pr = d.pairings.find(x => x.id === p.pairingId);
      if (!pr) continue;
      prevState.set(pr.id, { step: pr.step, round: pr.round, nextDate: pr.nextDate });
      Object.assign(pr, advancePairing(pr, s, plan.date));
    }
    d.lastPlan = planSummary(plan, { dryRun: false, source, startedAt: nowIso });
    savePin(d);
    logLine('pin_launch', `🚀 Launching ${items.length} pin campaign(s) across ${new Set(items.map(x => x.accountName)).size} account(s)...`);

    const out = await launcherFn(items, s.launchStatus === 'PAUSED' ? 'PAUSED' : 'ACTIVE', session);
    const results = (out && out.results) || [];
    const byUid = new Map(results.map(r => [r.uid, r]));

    d = loadPin();
    let okCount = 0;
    const events = [];
    for (const item of items) {
      const r = byUid.get(item.uid) || { ok: false, error: 'No result' };
      const p = plan.plans.find(x => x.pairingId === item.pinPairingId);
      const pr = d.pairings.find(x => x.id === item.pinPairingId);
      if (r.ok) {
        okCount++;
        const rec = {
          campaignId: String(r.campaignId || ''),
          campaignName: item.campName,
          account: item.accountName,
          pairingId: p.pairingId,
          location: p.location,
          base: p.baseName,
          state: p.state,
          ig: p.ig,
          step: p.step,
          round: p.round,
          routes: p.adsets.map(a => a.route),
          goal: p.goal,
          attribution: p.attribution,
          launchedAt: nowIso,
          launchDate: plan.date,
          adsets: (r.adsets || []).map(a => ({ id: String(a.id || a.adsetId || ''), name: a.name || a.asName || '' })).filter(a => a.id),
          status: 'ACTIVE',
          dayResults: []
        };
        d.launched.push(rec);
        if (pr) pr.history = [...(pr.history || []), { date: plan.date, step: p.step, round: p.round, campaignId: rec.campaignId, campaignName: rec.campaignName, goal: p.goal, attribution: p.attribution, ig: p.ig, account: rec.account }].slice(-40);
        events.push({ cat: 'pin_launch', kind: 'event', source, account: item.accountName, campaign: item.campName, targetId: rec.campaignId, action: 'LAUNCHED', detail: `${p.location} + ${p.baseName} · step ${p.step}/${p.steps} · ${rec.adsets.length} ad set(s) · ${p.goal} ${p.attribution}` });
      } else {
        // Failed: put the pairing back on the same step so it launches again
        if (pr && !r.partial && prevState.has(pr.id)) Object.assign(pr, prevState.get(pr.id));
        events.push({ cat: 'pin_launch', kind: 'event', source, ok: false, status: 'FAILED', account: item.accountName, campaign: item.campName, action: 'LAUNCH', error: r.error || 'Failed' });
      }
    }
    d.lastPlan = { ...(d.lastPlan || {}), finishedAt: new Date().toISOString(), launchedOk: okCount, failed: items.length - okCount };
    savePin(d);
    appendActivityBatch(events);
    flushActivityNow();

    const st2 = loadStore();
    const okUids = new Set(items.filter(it => (byUid.get(it.uid) || {}).ok).map(it => it.uid));
    st2.stagedQueue = (st2.stagedQueue || []).filter(q => !okUids.has(q.uid));
    saveStore(st2);

    logLine('pin_launch', `${okCount === items.length ? '✅' : '⚠️'} Pin launch finished: ${okCount}/${items.length} campaign(s) launched.`, okCount === items.length ? 'success' : 'error');
    return { ok: true, dryRun: false, launched: okCount, failed: items.length - okCount, plan: d.lastPlan };
  } catch (e) {
    logLine('pin_launch', `❌ Pin launch error: ${e.message}`, 'error');
    return { ok: false, error: e.message };
  } finally {
    running.launch = false;
  }
}

// ---------- day-wise rules ----------
const PANEL_PURCHASE_TYPES = ['omni_purchase', 'purchase', 'offsite_conversion.fb_pixel_purchase'];
function panelPurchases(actions) {
  let best = 0;
  for (const t of PANEL_PURCHASE_TYPES) {
    const a = (actions || []).find(x => x.action_type === t);
    if (a) best = Math.max(best, num(a.value));
  }
  return best;
}

function computeMetrics(ins, realConvs) {
  const spend = num(ins.spend);
  const impr = num(ins.impressions);
  const clicks = num(ins.inline_link_clicks);
  const real = sumRealActions(ins.actions, realConvs);
  const panel = panelPurchases(ins.actions);
  return {
    spend: Math.round(spend),
    impressions: impr,
    clicks,
    real,
    panel,
    cpc: clicks ? spend / clicks : (spend > 0 ? Infinity : 0),
    ctr: impr ? (clicks / impr) * 100 : 0,
    cvr_real: clicks ? (real / clicks) * 100 : 0,
    cvr_panel: clicks ? (panel / clicks) * 100 : 0,
    cpt_real: real ? spend / real : (spend > 0 ? Infinity : 0),
    cpt_panel: panel ? spend / panel : (spend > 0 ? Infinity : 0)
  };
}

function fmtMetric(m, v) {
  if (v === Infinity) return '∞ (0 so far)';
  if (/^ctr|^cvr/.test(m)) return `${v.toFixed(2)}%`;
  return `₹${Math.round(v)}`;
}

function judge(metrics, ruleSet) {
  if (!ruleSet || !(ruleSet.rules || []).length) return { decision: 'KEEP', reasons: ['No rules for this day'], fails: [] };
  if (metrics.spend < (ruleSet.minSpend || 0)) return { decision: 'KEEP', reasons: [`Spend ₹${metrics.spend} < ₹${ruleSet.minSpend} — not enough data yet`], fails: [] };
  const fails = [];
  const passes = [];
  for (const r of ruleSet.rules) {
    const v = metrics[r.metric];
    const bad = (r.max !== undefined && v > r.max) || (r.min !== undefined && v < r.min);
    const want = [r.min !== undefined ? `≥ ${r.min}` : '', r.max !== undefined ? `≤ ${r.max}` : ''].filter(Boolean).join(' & ');
    const txt = `${METRIC_LABELS[r.metric]} ${fmtMetric(r.metric, v)} (want ${want})`;
    (bad ? fails : passes).push(txt);
  }
  const pause = ruleSet.mode === 'all' ? fails.length === ruleSet.rules.length : fails.length > 0;
  return { decision: pause ? 'PAUSE' : 'KEEP', reasons: pause ? fails : (fails.length ? [`Only ${fails.length}/${ruleSet.rules.length} failed (mode: all)`, ...fails] : passes), fails };
}

async function runDayRules({ dryRun = true, source = 'manual' } = {}) {
  if (running.rules) return { ok: false, error: 'Pin day rules are already running.' };
  running.rules = true;
  const label = dryRun ? 'DRY RUN' : 'LIVE';
  try {
    const d = loadPin();
    const s = d.settings;
    const st = loadStore();
    const today = istParts().dateStr;
    const excludedIds = new Set(require('./rules').getExcludedCampaignIds('autoApply')); // same list as Auto Pause
    const live = d.launched.filter(c => c.status === 'ACTIVE' && c.campaignId && !excludedIds.has(String(c.campaignId)));
    if (!live.length) {
      d.lastRules = { at: new Date().toISOString(), dryRun, source, checked: 0, results: [], note: 'No live pin campaigns.' };
      savePin(d);
      logLine('pin_rules', `ℹ️ ${label}: no live pin campaigns to check.`);
      return { ok: true, dryRun, results: [], checked: 0 };
    }
    logLine('pin_rules', `${dryRun ? '🧪' : '⚖️'} ${label} day rules on ${live.length} pin campaign(s)...`);
    const byAcct = new Map();
    for (const c of live) {
      if (!byAcct.has(c.account)) byAcct.set(c.account, []);
      byAcct.get(c.account).push(c);
    }
    const results = [];
    const errors = [];
    await Promise.all(Array.from(byAcct.entries()).map(async ([acctName, camps]) => {
      const acctRaw = st.accounts[acctName];
      if (!acctRaw || !acctRaw.token) { errors.push(`${acctName}: account not configured`); return; }
      const acct = { ...acctRaw, name: acctName };
      try {
        const realConvs = await resolveRealConversionsForAccount(acct);
        const ids = camps.map(c => c.campaignId);
        const statusById = new Map();
        for (let i = 0; i < ids.length; i += 40) {
          const chunk = ids.slice(i, i + 40);
          const url = `/${acct.id}/adsets?fields=id,name,effective_status,campaign_id&filtering=${encodeURIComponent(JSON.stringify([{ field: 'campaign.id', operator: 'IN', value: chunk }]))}&limit=200`;
          await fetchAllMeta(url, acct.token, as => statusById.set(String(as.id), as), { accountName: acctName, maxPages: 10 });
        }
        const insById = new Map();
        for (let i = 0; i < ids.length; i += 40) {
          const chunk = ids.slice(i, i + 40);
          const url = `/${acct.id}/insights?level=adset&date_preset=maximum&fields=adset_id,adset_name,campaign_id,spend,impressions,inline_link_clicks,actions&filtering=${encodeURIComponent(JSON.stringify([{ field: 'campaign.id', operator: 'IN', value: chunk }]))}&limit=200`;
          await fetchAllMeta(url, acct.token, r => insById.set(String(r.adset_id), r), { accountName: acctName, maxPages: 10 });
        }
        for (const c of camps) {
          const dayNo = Math.max(1, daysBetween(c.launchDate || istDate(c.launchedAt), today) + 1);
          const ruleKey = dayNo >= 4 ? 'day4' : `day${dayNo}`;
          const ruleSet = s.rules[ruleKey];
          const adsets = Array.from(statusById.values()).filter(a => String(a.campaign_id) === c.campaignId);
          const activeSets = adsets.filter(a => String(a.effective_status).toUpperCase() === 'ACTIVE');
          const campRes = { campaignId: c.campaignId, campaignName: c.campaignName, account: acctName, state: c.state, setNo: c.setNo, day: dayNo, ruleKey, adsets: [], pausedNow: 0, activeLeft: 0 };
          for (const a of activeSets) {
            const m = computeMetrics(insById.get(String(a.id)) || {}, realConvs);
            // an excluded ad set is never paused (and therefore keeps its campaign on too)
            const j = excludedIds.has(String(a.id)) ? { decision: 'KEEP', reasons: ['Excluded from Auto Pause'] } : judge(m, ruleSet);
            campRes.adsets.push({ id: String(a.id), name: a.name, decision: j.decision, reasons: j.reasons, spend: m.spend, real: m.real, panel: m.panel, clicks: m.clicks, impressions: m.impressions });
          }
          const toPause = campRes.adsets.filter(x => x.decision === 'PAUSE');
          campRes.activeLeft = activeSets.length - toPause.length;
          campRes.pauseCampaign = activeSets.length > 0 && campRes.activeLeft === 0;
          if (!activeSets.length && adsets.length) campRes.note = 'All ad sets already paused/off';
          if (!dryRun) {
            for (const x of toPause) {
              const res = await metaRequest(`/${x.id}`, 'POST', { status: 'PAUSED' }, acct.token, 2, { accountName: acctName, entityType: 'adset', entityId: x.id }).catch(e => ({ error: { message: e.message } }));
              if (res && res.error) { x.result = `FAIL: ${res.error.message}`; errors.push(`${acctName} ${x.name}: ${res.error.message}`); } else { x.result = 'PAUSED'; campRes.pausedNow++; }
            }
            if (campRes.pauseCampaign && campRes.pausedNow === toPause.length) {
              const res = await metaRequest(`/${c.campaignId}`, 'POST', { status: 'PAUSED' }, acct.token, 2, { accountName: acctName, entityType: 'campaign', entityId: c.campaignId }).catch(e => ({ error: { message: e.message } }));
              campRes.campaignResult = res && res.error ? `FAIL: ${res.error.message}` : 'PAUSED';
            }
          }
          results.push(campRes);
        }
      } catch (e) {
        errors.push(`${acctName}: ${e.message}`);
      }
    }));

    const fresh = loadPin();
    if (!dryRun) {
      for (const r of results) {
        const rec = fresh.launched.find(c => c.campaignId === r.campaignId);
        if (!rec) continue;
        rec.dayResults = [...(rec.dayResults || []), { date: today, day: r.day, paused: r.pausedNow, left: r.activeLeft }].slice(-10);
        if (r.campaignResult === 'PAUSED' || r.note) rec.status = 'PAUSED_BY_RULES';
      }
    }
    const totalPause = results.reduce((a, r) => a + r.adsets.filter(x => x.decision === 'PAUSE').length, 0);
    const totalSets = results.reduce((a, r) => a + r.adsets.length, 0);
    fresh.lastRules = { at: new Date().toISOString(), dryRun, source, checked: results.length, adsetsChecked: totalSets, toPause: totalPause, results, errors };
    savePin(fresh);

    const events = [];
    for (const r of results) {
      for (const x of r.adsets) {
        events.push({
          cat: 'pin_rules', kind: 'event', dryRun, source, account: r.account, campaign: r.campaignName, adset: x.name, targetId: x.id,
          action: x.decision === 'PAUSE' ? (dryRun ? 'WOULD PAUSE' : 'PAUSE') : 'KEEP',
          ok: !(x.result || '').startsWith('FAIL'), error: (x.result || '').startsWith('FAIL') ? x.result : '',
          detail: `Day ${r.day} · spend ₹${x.spend} · real ${x.real} · panel ${x.panel} · ${x.reasons.join('; ')}`
        });
      }
    }
    for (const e of errors) events.push({ cat: 'pin_rules', kind: 'event', ok: false, status: 'FAILED', source, dryRun, action: 'CHECK', error: e });
    appendActivityBatch(events);
    flushActivityNow();
    logLine('pin_rules', `${errors.length ? '⚠️' : '✅'} ${label} day rules: ${results.length} campaign(s), ${totalSets} active ad set(s) checked, ${totalPause} ${dryRun ? 'would be paused' : 'paused'}${errors.length ? `, ${errors.length} error(s)` : ''}.`, errors.length ? 'error' : 'success');
    return { ok: true, dryRun, checked: results.length, adsetsChecked: totalSets, toPause: totalPause, results, errors };
  } catch (e) {
    logLine('pin_rules', `❌ Day rules error: ${e.message}`, 'error');
    return { ok: false, error: e.message };
  } finally {
    running.rules = false;
  }
}

// ---------- scheduler ----------
function dueToday(sched, now) {
  if (!sched || !sched.enabled) return false;
  if (sched.lastRunDate === now.dateStr) return false;
  const days = Array.isArray(sched.days) && sched.days.length ? sched.days : [0, 1, 2, 3, 4, 5, 6];
  if (!days.includes(now.weekday)) return false;
  const [hh, mm] = String(sched.time || '').split(':').map(x => int(x));
  return now.hour > hh || (now.hour === hh && now.minute >= mm);
}

async function schedulerTick() {
  const d = loadPin();
  const s = d.settings;
  if (!s.master) return;
  const now = istParts();
  if (!running.launch && dueToday(s.autoLaunch, now)) {
    s.autoLaunch.lastRunDate = now.dateStr;
    savePin(d);
    logLine('pin_launch', `⏰ Scheduled pin launch (${s.autoLaunch.time} IST) starting...`);
    await runLaunch({ dryRun: false, source: 'scheduler', session: { username: 'pin-scheduler', displayName: 'Pin Scheduler' } });
    return;
  }
  if (!running.rules && dueToday(s.dayRules, now)) {
    const d2 = loadPin();
    d2.settings.dayRules.lastRunDate = now.dateStr;
    savePin(d2);
    logLine('pin_rules', `⏰ Scheduled pin day rules (${s.dayRules.time} IST) starting...`);
    await runDayRules({ dryRun: false, source: 'scheduler' });
  }
}

function startPinScheduler({ launcher, broadcast } = {}) {
  if (typeof launcher === 'function') launcherFn = launcher;
  if (typeof broadcast === 'function') broadcastFn = broadcast;
  if (schedTimer) clearInterval(schedTimer);
  schedTimer = setInterval(() => { schedulerTick().catch(e => logLine('pin_launch', `⚠️ Pin scheduler error: ${e.message}`, 'error')); }, 30000);
}
module.exports = {
  getPinState,
  updateSettings,
  saveBase,
  deleteBase,
  addPairings,
  updatePairings,
  deletePairings,
  exportCsv,
  runFinder,
  runLaunch,
  runDayRules,
  startPinScheduler,
  // for tests
  _internal: { planBatch, attachAds, pickAds, judge, computeMetrics, locationInfo, finderWindow, nextRunIso, dueToday, loadPin, savePin, planToQueueItems, istParts, advancePairing, cyclePreview, fillTemplate }
};
