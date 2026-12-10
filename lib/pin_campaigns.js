'use strict';
// Pin Campaigns (Beta)
// A sheet of pin code sets per state -> daily launches in order with cooldown,
// goal / attribution per relaunch, IG split, rotating routes, a stricter Top Ad Set finder
// and day-wise (Day 1 / 2 / 3 / 4+) pause rules. Every pin campaign is named "PIN | ..."
// so all other automations skip it.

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

function defaultDayRule(day) {
  // Conservative starting points — edit them in the panel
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
  product: 'AT',
  cooldownDays: 3,
  perStatePerDay: {},
  budget: 300,
  bidStrategy: 'Lowest Cost',
  bid: 0,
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
  finderDays: 7,
  finderMaxAgeHours: 12,
  routes: { AT: [], MT: [] },
  routeWindow: 5,
  igSplit: [],
  autoRotateGoal: false,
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
function parsePins(v) {
  const list = Array.isArray(v) ? v : String(v || '').split(/[^0-9]+/);
  return Array.from(new Set(list.map(x => String(x).trim()).filter(x => /^[1-9]\d{5}$/.test(x))));
}
function emit(type, payload) { if (broadcastFn) { try { broadcastFn(type, payload); } catch { } } }
function logLine(cat, msg, type = 'info', extra = {}) {
  emit('pin_log', { cat, msg, type, at: new Date().toISOString() });
  try { appendActivity({ cat, kind: 'line', msg, status: type === 'error' ? 'FAILED' : 'INFO', ...extra }); } catch { }
}

// ---------- storage ----------
function migrate(d) {
  const out = d && typeof d === 'object' ? d : {};
  const s = { ...clone(DEFAULT_SETTINGS), ...(out.settings || {}) };
  s.autoLaunch = { ...DEFAULT_SETTINGS.autoLaunch, ...((out.settings || {}).autoLaunch || {}) };
  s.dayRules = { ...DEFAULT_SETTINGS.dayRules, ...((out.settings || {}).dayRules || {}) };
  s.routes = { AT: [], MT: [], ...((out.settings || {}).routes || {}) };
  s.rules = { ...clone(DEFAULT_SETTINGS.rules), ...((out.settings || {}).rules || {}) };
  s.perStatePerDay = { ...((out.settings || {}).perStatePerDay || {}) };
  s.igSplit = Array.isArray(s.igSplit) ? s.igSplit : [];
  return {
    settings: s,
    rows: Array.isArray(out.rows) ? out.rows : [],
    cursor: out.cursor && typeof out.cursor === 'object' ? out.cursor : {},
    routeCursor: { AT: 0, MT: 0, ...(out.routeCursor || {}) },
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

// ---------- sheet ----------
function newRowId() { return `pin_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`; }

function splitLine(line, delim) {
  if (delim === '\t') return line.split('\t');
  const out = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c;
    } else if (c === '"') q = true;
    else if (c === delim) { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out;
}

const HEADER_ALIASES = {
  state: ['state', 'राज्य'],
  setNo: ['set', 'set#', 'set no', 'setno', 'set number', 'set_no', '#'],
  name: ['name', 'set name', 'setname'],
  pins: ['pins', 'pin', 'pincode', 'pincodes', 'pin codes', 'pin code', 'zip', 'zips'],
  lang: ['lang', 'language'],
  account: ['account', 'acct', 'ad account'],
  product: ['product'],
  nextGoal: ['goal', 'next goal', 'nextgoal'],
  nextAttribution: ['attribution', 'next attribution', 'window', 'attr']
};
function headerKey(h) {
  const x = String(h || '').trim().toLowerCase();
  for (const [k, al] of Object.entries(HEADER_ALIASES)) if (al.includes(x)) return k;
  return '';
}

function parseSheetText(text) {
  const lines = String(text || '').replace(/^﻿/, '').split(/\r?\n/).filter(l => l.trim());
  if (!lines.length) return { rows: [], errors: ['Nothing to import.'] };
  const delim = lines[0].includes('\t') ? '\t' : ',';
  let cols = splitLine(lines[0], delim).map(headerKey);
  let start = 1;
  if (!cols.includes('state') || !cols.includes('pins')) {
    // No header: State, Set#, Pins, Lang, Account
    cols = ['state', 'setNo', 'pins', 'lang', 'account'];
    start = 0;
  }
  const rows = [];
  const errors = [];
  for (let i = start; i < lines.length; i++) {
    const cells = splitLine(lines[i], delim);
    const r = {};
    cols.forEach((k, ci) => { if (k) r[k] = String(cells[ci] || '').trim(); });
    const pins = parsePins(r.pins);
    if (!r.state) { errors.push(`Line ${i + 1}: no state`); continue; }
    if (!pins.length) { errors.push(`Line ${i + 1}: no valid 6-digit pin codes`); continue; }
    rows.push({ ...r, pins });
  }
  return { rows, errors };
}

function makeRow(r, d) {
  const state = normState(r.state);
  const sameState = d.rows.filter(x => x.state === state);
  const setNo = int(r.setNo, 0) || (sameState.reduce((m, x) => Math.max(m, x.setNo || 0), 0) + 1);
  return {
    id: newRowId(),
    state,
    setNo,
    name: String(r.name || `${stateCode(state)} Set ${setNo}`).trim(),
    pins: parsePins(r.pins),
    lang: String(r.lang || '').trim(),
    account: ACCOUNT_NAMES.includes(String(r.account || '').toUpperCase()) ? String(r.account).toUpperCase() : '',
    product: /^MT$/i.test(r.product || '') ? 'MT' : (/^AT$/i.test(r.product || '') ? 'AT' : ''),
    nextGoal: /roas/i.test(r.nextGoal || '') ? 'ROAS' : 'CPT',
    nextAttribution: /1-1-1/.test(r.nextAttribution || '') ? '1-1-1' : '7-1-1',
    enabled: true,
    lastLaunchedAt: '',
    timesLaunched: 0,
    history: [],
    createdAt: new Date().toISOString()
  };
}

function importRows(text, mode = 'append') {
  const d = loadPin();
  const parsed = parseSheetText(text);
  if (mode === 'replace') d.rows = [];
  let added = 0;
  let updated = 0;
  for (const r of parsed.rows) {
    const state = normState(r.state);
    const setNo = int(r.setNo, 0);
    const existing = setNo ? d.rows.find(x => x.state === state && x.setNo === setNo) : null;
    if (existing) {
      existing.pins = r.pins;
      if (r.name) existing.name = r.name;
      if (r.lang) existing.lang = r.lang;
      if (r.account && ACCOUNT_NAMES.includes(r.account.toUpperCase())) existing.account = r.account.toUpperCase();
      if (r.nextGoal) existing.nextGoal = /roas/i.test(r.nextGoal) ? 'ROAS' : 'CPT';
      if (r.nextAttribution) existing.nextAttribution = /1-1-1/.test(r.nextAttribution) ? '1-1-1' : '7-1-1';
      updated++;
    } else {
      d.rows.push(makeRow(r, d));
      added++;
    }
  }
  sortRows(d);
  savePin(d);
  return { ok: true, added, updated, errors: parsed.errors, total: d.rows.length };
}

function sortRows(d) {
  d.rows.sort((a, b) => a.state.localeCompare(b.state) || (a.setNo - b.setNo));
}

function addRow(r) {
  const d = loadPin();
  if (!parsePins(r.pins).length) return { ok: false, error: 'Add at least one valid 6-digit pin code.' };
  if (!String(r.state || '').trim()) return { ok: false, error: 'State is required.' };
  const row = makeRow(r, d);
  d.rows.push(row);
  sortRows(d);
  savePin(d);
  return { ok: true, row };
}

function updateRows(ids, patch) {
  const d = loadPin();
  const set = new Set(ids || []);
  let n = 0;
  for (const r of d.rows) {
    if (!set.has(r.id)) continue;
    if (patch.nextGoal) r.nextGoal = patch.nextGoal === 'ROAS' ? 'ROAS' : 'CPT';
    if (patch.nextAttribution) r.nextAttribution = patch.nextAttribution === '1-1-1' ? '1-1-1' : '7-1-1';
    if (patch.lang !== undefined) r.lang = String(patch.lang).trim();
    if (patch.account !== undefined) r.account = ACCOUNT_NAMES.includes(String(patch.account).toUpperCase()) ? String(patch.account).toUpperCase() : '';
    if (patch.product !== undefined) r.product = /^(AT|MT)$/i.test(patch.product) ? patch.product.toUpperCase() : '';
    if (patch.enabled !== undefined) r.enabled = !!patch.enabled;
    if (patch.name !== undefined && String(patch.name).trim()) r.name = String(patch.name).trim();
    if (patch.pins !== undefined) { const p = parsePins(patch.pins); if (p.length) r.pins = p; }
    if (patch.resetCooldown) r.lastLaunchedAt = '';
    n++;
  }
  savePin(d);
  return { ok: true, updated: n };
}

function deleteRows(ids) {
  const d = loadPin();
  const set = new Set(ids || []);
  const before = d.rows.length;
  d.rows = d.rows.filter(r => !set.has(r.id));
  savePin(d);
  return { ok: true, deleted: before - d.rows.length };
}

function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function rowStatus(r, s, today) {
  if (!r.enabled) return { code: 'off', label: 'Off' };
  const last = istDate(r.lastLaunchedAt);
  if (last) {
    const since = daysBetween(last, today);
    if (since === 0) return { code: 'live', label: 'Launched today' };
    if (since <= s.cooldownDays) return { code: 'cooldown', label: `Cooldown until ${shortDate(addDays(last, s.cooldownDays + 1))}` };
  }
  return { code: 'ready', label: 'Ready' };
}
function exportCsv() {
  const d = loadPin();
  const today = istParts().dateStr;
  const head = ['State', 'Set', 'Name', 'Pins', 'Pin count', 'Language', 'Account', 'Product', 'Status', 'Last launched', 'Times launched', 'Next goal', 'Next attribution', 'Campaign IDs'];
  const lines = [head.join(',')];
  for (const r of d.rows) {
    lines.push([
      r.state, r.setNo, r.name, r.pins.join(' '), r.pins.length, r.lang, r.account || d.settings.defaultAccount, r.product || d.settings.product,
      rowStatus(r, d.settings, today).label, istDate(r.lastLaunchedAt), r.timesLaunched, r.nextGoal, r.nextAttribution,
      (r.history || []).map(h => h.campaignId).filter(Boolean).join(' ')
    ].map(csvCell).join(','));
  }
  return '﻿' + lines.join('\r\n');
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
  if (p.product && /^(AT|MT)$/i.test(p.product)) s.product = p.product.toUpperCase();
  for (const k of ['cooldownDays', 'adsPerAdset', 'minGoodAds', 'finderDays', 'routeWindow', 'ageMin', 'ageMax', 'finderMaxAgeHours']) {
    if (p[k] !== undefined && p[k] !== '') s[k] = Math.max(0, int(p[k], s[k]));
  }
  for (const k of ['budget', 'bid', 'goodCpt', 'minRoas']) {
    if (p[k] !== undefined && p[k] !== '') s[k] = Math.max(0, num(p[k], s[k]));
  }
  for (const k of ['bidStrategy', 'gender', 'placements', 'partnership', 'launchStatus']) {
    if (p[k]) s[k] = String(p[k]);
  }
  if (p.autoRotateGoal !== undefined) s.autoRotateGoal = !!p.autoRotateGoal;
  if (p.perStatePerDay && typeof p.perStatePerDay === 'object') {
    const out = {};
    for (const [st, n] of Object.entries(p.perStatePerDay)) {
      const name = normState(st);
      if (name && int(n) > 0) out[name] = int(n);
    }
    s.perStatePerDay = out;
  }
  if (p.routes && typeof p.routes === 'object') {
    for (const prod of ['AT', 'MT']) {
      if (p.routes[prod] !== undefined) {
        const list = Array.isArray(p.routes[prod]) ? p.routes[prod] : String(p.routes[prod]).split(/\r?\n|,/);
        s.routes[prod] = list.map(x => String(x).trim()).filter(Boolean);
      }
    }
  }
  if (Array.isArray(p.igSplit)) {
    s.igSplit = p.igSplit.map(x => ({ preset: String(x.preset || '').trim(), weight: Math.max(0, num(x.weight, 1)) })).filter(x => x.preset && x.weight > 0);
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

function getPinState() {
  const d = loadPin();
  const today = istParts().dateStr;
  const rows = d.rows.map(r => {
    const st = rowStatus(r, d.settings, today);
    const last = (r.history || [])[r.history.length - 1] || null;
    return { ...r, statusCode: st.code, statusLabel: st.label, lastCampaign: last };
  });
  const states = {};
  for (const r of rows) {
    const x = states[r.state] || (states[r.state] = { state: r.state, total: 0, ready: 0, cooldown: 0, perDay: d.settings.perStatePerDay[r.state] || 0, nextSet: null });
    x.total++;
    if (r.statusCode === 'ready') x.ready++;
    if (r.statusCode === 'cooldown' || r.statusCode === 'live') x.cooldown++;
  }
  const live = d.launched.filter(c => c.status !== 'PAUSED_BY_RULES');
  return {
    ok: true,
    settings: d.settings,
    rows,
    states: Object.values(states).sort((a, b) => a.state.localeCompare(b.state)),
    stateCodes: STATE_CODES,
    metrics: METRIC_LABELS,
    nextLaunch: d.settings.master ? nextRunIso(d.settings.autoLaunch) : '',
    nextRules: d.settings.master ? nextRunIso(d.settings.dayRules) : '',
    launchedCount: d.launched.length,
    liveCount: live.length,
    launched: d.launched.slice(-200).reverse(),
    finder: d.finder ? { scannedAt: d.finder.scannedAt, window: d.finder.window, grid: d.finder.grid || [], errors: d.finder.errors || [], totalAds: (d.finder.ads || []).length } : null,
    lastPlan: d.lastPlan,
    lastRules: d.lastRules,
    running
  };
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
  const keys = new Map();
  for (const a of ads) {
    if (!a.state || a.state === 'Unmapped' || !a.lang) continue;
    const k = `${a.state}|${normLang(a.lang)}`;
    if (!keys.has(k)) keys.set(k, { state: a.state, lang: a.lang });
  }
  const grid = [];
  for (const { state, lang } of keys.values()) {
    const pick = pickAds(ads, { state, lang, product: '', want: s.adsPerAdset, minGood: s.minGoodAds, goodCpt: s.goodCpt });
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

async function runFinder({ accounts = ['ALL'], days } = {}) {
  if (running.finder) return { ok: false, error: 'Finder is already running.' };
  running.finder = true;
  const d = loadPin();
  const s = d.settings;
  const nDays = Math.max(1, int(days, s.finderDays) || 7);
  try {
    const until = istParts().dateStr;
    const since = addDays(until, -(nDays - 1));
    logLine('pin_launch', `🔎 Top Ad Set finder: scanning ${Array.isArray(accounts) ? accounts.join(', ') : accounts} (${since} → ${until})...`);
    const res = await scanTopAds({ accounts, dateFrom: since, dateTo: until, maxCpt: 1000000, persist: false });
    const ads = (res.ads || []).map(slimAd);
    const grid = buildFinderGrid(ads, s);
    const fresh = loadPin();
    fresh.finder = { scannedAt: Date.now(), window: { since, until }, ads, grid, errors: res.errors || [] };
    savePin(fresh);
    logLine('pin_launch', `🔎 Finder done: ${ads.length} ad(s) with real sales; ${grid.filter(g => g.qualified).length}/${grid.length} state × language cells have a top ad set with ${s.minGoodAds}+ good ads.`, 'success');
    return { ok: true, scannedAt: fresh.finder.scannedAt, totalAds: ads.length, grid, errors: res.errors || [] };
  } catch (e) {
    logLine('pin_launch', `❌ Finder failed: ${e.message}`, 'error');
    return { ok: false, error: e.message };
  } finally {
    running.finder = false;
  }
}

// ---------- planner ----------
function igAllocation(n, split) {
  const list = (split || []).filter(x => x.preset && x.weight > 0);
  if (!list.length) return Array(n).fill('');
  const total = list.reduce((a, x) => a + x.weight, 0);
  const counts = list.map(x => Math.floor((n * x.weight) / total));
  let left = n - counts.reduce((a, x) => a + x, 0);
  const rema = list.map((x, i) => ({ i, r: (n * x.weight) / total - counts[i] })).sort((a, b) => b.r - a.r);
  for (let k = 0; left > 0; k++, left--) counts[rema[k % rema.length].i]++;
  const out = [];
  list.forEach((x, i) => { for (let k = 0; k < counts[i]; k++) out.push(x.preset); });
  return out;
}

function routeWindow(routes, start, size) {
  if (!routes.length) return [];
  const w = Math.max(1, Math.min(size || 5, routes.length));
  const out = [];
  for (let j = 0; j < w; j++) out.push(routes[(start + j) % routes.length]);
  return out;
}

function igLabel(preset, idx) {
  // Numbered by position in the IG split (IG1 = first IG set, IG2 = second, ...)
  return preset ? `IG${idx + 1}` : 'Broad';
}

// Decide which sets launch today. Pure: does not save.
function planBatch(d, { dateStr, onlyRowIds = null } = {}) {
  const s = d.settings;
  const today = dateStr || istParts().dateStr;
  const picked = [];
  const perState = [];
  const nextCursor = { ...d.cursor };
  const byState = new Map();
  for (const r of d.rows) {
    if (!byState.has(r.state)) byState.set(r.state, []);
    byState.get(r.state).push(r);
  }
  for (const [state, list] of byState.entries()) {
    list.sort((a, b) => a.setNo - b.setNo);
    const want = onlyRowIds ? list.filter(r => onlyRowIds.has(r.id)).length : (s.perStatePerDay[state] || 0);
    if (!want) continue;
    const startIdx = onlyRowIds ? 0 : (int(d.cursor[state], 0) % list.length);
    const got = [];
    let lastIdx = startIdx - 1;
    for (let k = 0; k < list.length && got.length < want; k++) {
      const idx = (startIdx + k) % list.length;
      const r = list[idx];
      if (onlyRowIds && !onlyRowIds.has(r.id)) continue;
      if (rowStatus(r, s, today).code !== 'ready') continue;
      got.push(r);
      lastIdx = idx;
    }
    if (!onlyRowIds && got.length) nextCursor[state] = (lastIdx + 1) % list.length;
    perState.push({ state, want, got: got.length, sets: got.map(r => r.setNo), short: want - got.length });
    picked.push(...got);
  }

  const igs = igAllocation(picked.length, s.igSplit);
  const routeCur = { ...d.routeCursor };
  const plans = picked.map((r, i) => {
    const product = r.product || s.product;
    const routes = s.routes[product] || [];
    const start = int(routeCur[product], 0);
    const rts = routeWindow(routes, start, s.routeWindow);
    routeCur[product] = routes.length ? (start + 1) % routes.length : 0;
    const ig = igs[i] || '';
    const igIdx = Math.max(0, (s.igSplit || []).findIndex(x => x.preset === ig));
    const goal = r.nextGoal || 'CPT';
    const attr = r.nextAttribution || '7-1-1';
    const campName = `PIN | ${stateCode(r.state)} | Set ${r.setNo} | ${igLabel(ig, igIdx)} | ${goal} ${attr} | ${shortDate(today)}`;
    return {
      rowId: r.id,
      state: r.state,
      setNo: r.setNo,
      setName: r.name,
      pins: r.pins.length,
      lang: r.lang,
      account: r.account || s.defaultAccount,
      product,
      ig,
      routes: rts,
      goal,
      attribution: attr,
      campName
    };
  });
  return { date: today, plans, perState, nextCursor, nextRouteCursor: routeCur };
}

function finderIsFresh(d) {
  const f = d.finder;
  return !!(f && f.scannedAt && (Date.now() - f.scannedAt) < (d.settings.finderMaxAgeHours || 12) * 3600000 && Array.isArray(f.ads));
}

function attachAds(plan, d) {
  const s = d.settings;
  const ads = (d.finder && d.finder.ads) || [];
  for (const p of plan.plans) {
    p.adsets = p.routes.map((route, j) => {
      const pick = pickAds(ads, { state: p.state, lang: p.lang, route, product: p.product, want: s.adsPerAdset, minGood: s.minGoodAds, goodCpt: s.goodCpt });
      const proven = pick.ads.length;
      const drive = Math.max(0, s.adsPerAdset - proven);
      return {
        route,
        asName: computeAdsetName(p.product, route, p.lang, j + 1),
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
      if (a.drive > 0) need.set(`${p.product}|${a.route}|${p.lang}`, { product: p.product, offer: a.route, lang: p.lang });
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
      const n = found.get(`${p.product}|${a.route}|${p.lang}`) || 0;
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

function planToQueueItems(plan, d, launchStatus) {
  const s = d.settings;
  const stamp = Date.now().toString(36);
  return plan.plans.map((p, i) => {
    const row = d.rows.find(r => r.id === p.rowId);
    return {
      uid: `pinq_${stamp}_${i}`,
      source: 'pin',
      pinRowId: p.rowId,
      accountName: p.account,
      product: p.product,
      state: `PINS:${(row ? row.pins : []).join(',')}`,
      stateLabel: `${p.state} · ${p.setName} (${p.pins} pins)`,
      excludeState: '',
      budgetMode: 'ABO',
      ig: p.ig || 'Broad (No IG)',
      campName: p.campName,
      budget: s.budget,
      bidStrategy: p.goal === 'ROAS' ? 'Lowest Cost' : s.bidStrategy,
      bid: p.goal === 'ROAS' ? 0 : s.bid,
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
        lang: p.lang,
        budget: s.budget,
        bidStrategy: p.goal === 'ROAS' ? 'Lowest Cost' : s.bidStrategy,
        bid: p.goal === 'ROAS' ? 0 : s.bid,
        adsCount: s.adsPerAdset,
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
    perState: plan.perState,
    campaigns: plan.plans.map(p => ({
      state: p.state, setNo: p.setNo, setName: p.setName, pins: p.pins, lang: p.lang, account: p.account, ig: p.ig || 'Broad',
      goal: p.goal, attribution: p.attribution, campName: p.campName, routes: p.routes,
      adsets: (p.adsets || []).map(a => ({ route: a.route, asName: a.asName, source: a.source, proven: a.proven, drive: a.drive }))
    })),
    ...extra
  };
}

// Run today's batch. dryRun = plan only.
async function runLaunch({ dryRun = true, source = 'manual', rowIds = null, session = null } = {}) {
  if (running.launch) return { ok: false, error: 'A pin launch is already running.' };
  running.launch = true;
  const label = dryRun ? 'DRY RUN' : 'LIVE';
  try {
    let d = loadPin();
    const s = d.settings;
    if (!d.rows.length) return { ok: false, error: 'The pin code sheet is empty — add sets first.' };
    const onlyIds = Array.isArray(rowIds) && rowIds.length ? new Set(rowIds) : null;
    if (!onlyIds && !Object.values(s.perStatePerDay).some(n => n > 0)) return { ok: false, error: 'Set "launch per day" for at least one state.' };
    const missingRoutes = ['AT', 'MT'].filter(p => d.rows.some(r => (r.product || s.product) === p) && !(s.routes[p] || []).length);
    if (missingRoutes.length) return { ok: false, error: `Add your top routes for ${missingRoutes.join(' & ')} first.` };

    if (!finderIsFresh(d)) {
      logLine('pin_launch', `ℹ️ Top Ad Set data is older than ${s.finderMaxAgeHours}h — refreshing before ${label.toLowerCase()} launch...`);
      const f = await runFinder({ accounts: ['ALL'] });
      if (!f.ok) logLine('pin_launch', `⚠️ Finder failed (${f.error}); ad sets will use Drive creatives only.`, 'error');
      d = loadPin();
    }
    const plan = attachAds(planBatch(d, { onlyRowIds: onlyIds }), d);
    if (!plan.plans.length) {
      const summary = planSummary(plan, { dryRun, source, note: 'Nothing to launch — every set is in cooldown or no state has a daily count.' });
      d.lastPlan = summary;
      savePin(d);
      logLine('pin_launch', `ℹ️ ${label}: nothing to launch today (all sets in cooldown or no daily counts).`);
      return { ok: true, dryRun, plan: summary, launched: 0 };
    }

    for (const ps of plan.perState) {
      logLine('pin_launch', `${dryRun ? '🧪' : '🚀'} ${label} ${ps.state}: ${ps.got}/${ps.want} set(s) → Set ${ps.sets.join(', ') || '—'}${ps.short > 0 ? ` (${ps.short} short: rest in cooldown)` : ''}`);
    }

    if (dryRun) {
      await checkDriveForPlan(plan);
      const summary = planSummary(plan, { dryRun: true, source });
      d.lastPlan = summary;
      savePin(d);
      appendActivityBatch(plan.plans.map(p => ({
        cat: 'pin_launch', kind: 'event', dryRun: true, source, account: p.account, campaign: p.campName, action: 'WOULD LAUNCH',
        detail: `${p.state} Set ${p.setNo} · ${p.pins} pins · ${p.lang || 'any lang'} · ${p.ig || 'Broad'} · ${p.goal} ${p.attribution} · routes: ${p.routes.join(', ')} · ads: ${(p.adsets || []).map(a => `${a.route}=${a.source}`).join('; ')}`
      })));
      flushActivityNow();
      return { ok: true, dryRun: true, plan: summary, launched: 0 };
    }

    if (!launcherFn) return { ok: false, error: 'Launcher not ready.' };
    const items = planToQueueItems(plan, d, s.launchStatus);
    // Stage into the normal Launch Queue so resume / retry / checkpoints work as usual
    const st = loadStore();
    st.stagedQueue = Array.isArray(st.stagedQueue) ? st.stagedQueue : [];
    st.stagedQueue.push(...items);
    saveStore(st);

    // Save cursors now so a crash mid-launch never relaunches the same sets
    d.cursor = plan.nextCursor;
    d.routeCursor = plan.nextRouteCursor;
    const nowIso = new Date().toISOString();
    for (const p of plan.plans) {
      const r = d.rows.find(x => x.id === p.rowId);
      if (r) r.lastLaunchedAt = nowIso;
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
      const p = plan.plans.find(x => x.rowId === item.pinRowId);
      const row = d.rows.find(x => x.id === item.pinRowId);
      if (r.ok) {
        okCount++;
        const rec = {
          campaignId: String(r.campaignId || ''),
          campaignName: item.campName,
          account: item.accountName,
          rowId: item.pinRowId,
          state: p.state,
          setNo: p.setNo,
          lang: p.lang,
          ig: p.ig,
          routes: p.routes,
          goal: p.goal,
          attribution: p.attribution,
          launchedAt: nowIso,
          launchDate: plan.date,
          adsets: (r.adsets || []).map(a => ({ id: String(a.id || a.adsetId || ''), name: a.name || a.asName || '' })).filter(a => a.id),
          status: 'ACTIVE',
          dayResults: []
        };
        d.launched.push(rec);
        if (row) {
          row.timesLaunched = (row.timesLaunched || 0) + 1;
          row.history = [...(row.history || []), { date: plan.date, campaignId: rec.campaignId, campaignName: rec.campaignName, goal: p.goal, attribution: p.attribution, ig: p.ig, account: rec.account }].slice(-30);
          if (s.autoRotateGoal) row.nextGoal = row.nextGoal === 'ROAS' ? 'CPT' : 'ROAS';
        }
        events.push({ cat: 'pin_launch', kind: 'event', source, account: item.accountName, campaign: item.campName, targetId: rec.campaignId, action: 'LAUNCHED', detail: `${p.state} Set ${p.setNo} · ${rec.adsets.length} ad set(s) · ${p.goal} ${p.attribution}` });
      } else {
        // Failed: free the set so it can launch again (it stays in the Launch Queue for resume)
        if (row && !r.partial) row.lastLaunchedAt = '';
        events.push({ cat: 'pin_launch', kind: 'event', source, ok: false, status: 'FAILED', account: item.accountName, campaign: item.campName, action: 'LAUNCH', error: r.error || 'Failed' });
      }
    }
    d.lastPlan = { ...(d.lastPlan || {}), finishedAt: new Date().toISOString(), launchedOk: okCount, failed: items.length - okCount };
    savePin(d);
    appendActivityBatch(events);
    flushActivityNow();

    // Remove successful pin items from the Launch Queue (failed ones stay so you can resume)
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
    const live = d.launched.filter(c => c.status === 'ACTIVE' && c.campaignId);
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
            const j = judge(m, ruleSet);
            campRes.adsets.push({ id: String(a.id), name: a.name, decision: j.decision, reasons: j.reasons, spend: m.spend, real: m.real, panel: m.panel, clicks: m.clicks, impressions: m.impressions });
          }
          const toPause = campRes.adsets.filter(x => x.decision === 'PAUSE');
          campRes.activeLeft = activeSets.length - toPause.length;
          campRes.pauseCampaign = activeSets.length > 0 && campRes.activeLeft === 0;
          if (!activeSets.length && adsets.length) campRes.note = 'All ad sets already paused/off';
          if (!dryRun) {
            for (const x of toPause) {
              const res = await metaRequest(`/${x.id}`, 'POST', { status: 'PAUSED' }, acct.token, 2, { accountName: acctName }).catch(e => ({ error: { message: e.message } }));
              if (res && res.error) { x.result = `FAIL: ${res.error.message}`; errors.push(`${acctName} ${x.name}: ${res.error.message}`); } else { x.result = 'PAUSED'; campRes.pausedNow++; }
            }
            if (campRes.pauseCampaign && campRes.pausedNow === toPause.length) {
              const res = await metaRequest(`/${c.campaignId}`, 'POST', { status: 'PAUSED' }, acct.token, 2, { accountName: acctName }).catch(e => ({ error: { message: e.message } }));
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
  importRows,
  addRow,
  updateRows,
  deleteRows,
  exportCsv,
  runFinder,
  runLaunch,
  runDayRules,
  startPinScheduler,
  // for tests
  _internal: { planBatch, attachAds, pickAds, igAllocation, routeWindow, judge, computeMetrics, parseSheetText, rowStatus, nextRunIso, dueToday, loadPin, savePin, planToQueueItems, istParts }
};
