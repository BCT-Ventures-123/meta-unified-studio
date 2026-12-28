'use strict';

/**
 * Central Activity Log — one persistent, downloadable log per category.
 * Every launch line, push, panel edit, automation run (apply + dry run) and error
 * is stored here under data/activity-logs/<category>.json (newest first, capped).
 */
const fs = require('fs');
const path = require('path');
const { DATA_DIR, atomicWriteJson } = require('./store');

const LOG_DIR = path.join(DATA_DIR, 'activity-logs');
const MAX_PER_CATEGORY = 1500;

const CATEGORIES = [
  { key: 'launch', label: 'Launch (Campaign Studio / Multi-Account)' },
  { key: 'sheet_launch', label: 'Sheet Launch / Sync' },
  { key: 'push_manual', label: 'Manual Push (Top Ads / Ad Pusher)' },
  { key: 'push_auto', label: 'Auto-Push Timer' },
  { key: 'panel_edit', label: 'Panel Edits (Budget / Bid / Status)' },
  { key: 'rules_auto', label: 'Auto Pause / Unpause' },
  { key: 'budget_auto', label: 'Budget Auto-Raise' },
  { key: 'hourly_cpt_scale', label: 'Hourly CPT Scale (+10-15%)' },
  { key: 'nightly_cut', label: 'Nightly Spend Cut' },
  { key: 'high_spend_cut', label: '2AM High-Spend Cut' },
  { key: 'sales_cut', label: '3AM Sales Budget Cut' },
  { key: 'analyzer', label: 'Adset Analyzer' },
  { key: 'pin_launch', label: 'Pin Campaigns — Launch' },
  { key: 'pin_rules', label: 'Pin Campaigns — Day Rules' },
  { key: 'tools', label: 'Duplicate / Geo / Tools' },
  { key: 'errors', label: 'All Errors' },
  { key: 'other', label: 'Other' }
];
const CATEGORY_KEYS = new Set(CATEGORIES.map(c => c.key));

// Automation module name (rules.js / analyzer_pusher.js) -> category
const MODULE_TO_CATEGORY = {
  sheet_launch: 'sheet_launch',
  rules_auto: 'rules_auto',
  rules_selected: 'rules_auto',
  budget_auto: 'budget_auto',
  hourly_cpt_scale: 'hourly_cpt_scale',
  nightly_cut: 'nightly_cut',
  high_spend_cut: 'high_spend_cut',
  sales_cut: 'sales_cut',
  analyzer: 'analyzer',
  pusher_auto: 'push_auto',
  pusher_manual: 'push_manual',
  pin_launch: 'pin_launch',
  pin_rules: 'pin_rules',
  tools: 'tools'
};

// Job task name (registerJob) -> category
function categoryForTask(task) {
  const t = String(task || '').toLowerCase();
  if (!t) return 'other';
  if (t.includes('sheet')) return 'sheet_launch';
  if (t.includes('pin launch')) return 'pin_launch';
  if (t.includes('pin rule')) return 'pin_rules';
  if (t.includes('auto-push') || t.includes('auto push')) return 'push_auto';
  if (t.includes('duplicate') || t.includes('geo') || t.includes('clone') || t.includes('cleanup') || t.includes('trim') || t.includes('similar')) return 'tools';
  if (t.includes('panel')) return 'panel_edit';
  if (t.includes('top ad') || t.includes('pusher') || t.includes('push')) return 'push_manual';
  if (t.includes('analyzer')) return 'analyzer';
  if (t.includes('launch') || t.includes('resum')) return 'launch';
  return 'other';
}

function categoryForModule(mod) {
  return MODULE_TO_CATEGORY[String(mod || '')] || 'other';
}

const cache = new Map();   // cat -> array (newest first)
const dirty = new Set();
let flushTimer = null;

function filePath(cat) {
  return path.join(LOG_DIR, `${cat}.json`);
}

function ensureDir() {
  if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
}

function load(cat) {
  if (cache.has(cat)) return cache.get(cat);
  let arr = [];
  try {
    ensureDir();
    const p = filePath(cat);
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (Array.isArray(parsed)) {
        if (parsed.length > MAX_PER_CATEGORY) {
          arr = parsed.slice(0, MAX_PER_CATEGORY);
          dirty.add(cat);
          scheduleFlush();
        } else {
          arr = parsed;
        }
      }
    }
  } catch {}
  cache.set(cat, arr);
  return arr;
}

function flushNow() {
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  if (!dirty.size) return;
  try { ensureDir(); } catch {}
  for (const cat of Array.from(dirty)) {
    try { atomicWriteJson(filePath(cat), cache.get(cat) || []); } catch {}
    dirty.delete(cat);
  }
}

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(flushNow, 5000);
  if (flushTimer.unref) flushTimer.unref();
}

for (const sig of ['SIGINT', 'SIGTERM', 'exit']) {
  try { process.once(sig, flushNow); } catch {}
}

let broadcaster = null;
function setActivityBroadcaster(fn) { broadcaster = typeof fn === 'function' ? fn : null; }

function str(v) { return v == null ? '' : String(v); }

/**
 * Append one entry. Fields (all optional): cat, kind ('event'|'line'), at, runId, jobId, user, source,
 * dryRun, account, campaign, adset, target, targetId, action, from, to, change, status, detail, error, msg, type.
 */
function appendActivity(entry = {}) {
  const cat = CATEGORY_KEYS.has(entry.cat) ? entry.cat : 'other';
  const status = str(entry.status || (entry.ok === false ? 'FAILED' : (entry.dryRun ? 'DRY RUN' : 'SUCCESS'))).toUpperCase();
  const item = {
    id: `alog_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    at: entry.at || new Date().toISOString(),
    cat,
    kind: entry.kind === 'line' ? 'line' : 'event',
    runId: str(entry.runId),
    jobId: str(entry.jobId),
    user: str(entry.user),
    source: str(entry.source),
    dryRun: !!entry.dryRun,
    account: str(entry.account).toUpperCase(),
    campaign: str(entry.campaign),
    adset: str(entry.adset),
    target: str(entry.target),
    targetId: str(entry.targetId),
    action: str(entry.action),
    from: str(entry.from),
    to: str(entry.to),
    change: str(entry.change),
    status,
    detail: str(entry.detail),
    error: str(entry.error),
    msg: str(entry.msg),
    type: str(entry.type || (status === 'FAILED' ? 'error' : 'info'))
  };
  const arr = load(cat);
  arr.unshift(item);
  if (arr.length > MAX_PER_CATEGORY) arr.length = MAX_PER_CATEGORY;
  dirty.add(cat);

  // Mirror every failure into the shared Errors log
  if (cat !== 'errors' && (status === 'FAILED' || item.type === 'error')) {
    const errArr = load('errors');
    errArr.unshift({ ...item, id: `${item.id}_e`, cat: 'errors', origin: cat });
    if (errArr.length > MAX_PER_CATEGORY) errArr.length = MAX_PER_CATEGORY;
    dirty.add('errors');
  }
  scheduleFlush();
  appendPermanentCsv(item);
  if (broadcaster) {
    try { broadcaster('activity_log', { cat, item }); } catch {}
  }
  return item;
}

// ── Permanent CSV: every log entry is appended here and NEVER trimmed or cleared ─────────────
// One file per month: <data>/activity-logs/permanent/logs-YYYY-MM.csv (IST month).
// "Clear logs" and the 5000-per-log cap do not touch these files.
const PERM_DIR = path.join(LOG_DIR, 'permanent');
const PERM_COLUMNS = () => [['at', 'Time (UTC ISO)']].concat(EXPORT_COLUMNS);

function csvCell(v) {
  const s = str(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function monthKey(iso) {
  try { return new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 7); } catch { return 'unknown'; }
}

function appendPermanentCsv(item) {
  try {
    if (!fs.existsSync(PERM_DIR)) fs.mkdirSync(PERM_DIR, { recursive: true });
    const file = path.join(PERM_DIR, `logs-${monthKey(item.at)}.csv`);
    const cols = PERM_COLUMNS();
    const row = exportRows([item])[0];
    let out = '';
    if (!fs.existsSync(file)) out += '\ufeff' + cols.map(c => csvCell(c[1])).join(',') + '\r\n';
    out += cols.map(c => csvCell(row[c[0]])).join(',') + '\r\n';
    fs.appendFileSync(file, out, 'utf8');
  } catch {}
}

function listPermanentCsv() {
  try {
    return fs.readdirSync(PERM_DIR).filter(f => /^logs-\d{4}-\d{2}\.csv$/.test(f)).sort().reverse().map(f => {
      const st = fs.statSync(path.join(PERM_DIR, f));
      return { month: f.slice(5, 12), file: f, bytes: st.size, updatedAt: st.mtime.toISOString() };
    });
  } catch { return []; }
}

/** Whole permanent log (month = 'YYYY-MM' or 'all') as one CSV string. */
function readPermanentCsv(month = 'all') {
  const files = listPermanentCsv().map(f => f.file).sort();
  const pick = month === 'all' ? files : files.filter(f => f === `logs-${month}.csv`);
  let out = '';
  pick.forEach((f, i) => {
    let txt = fs.readFileSync(path.join(PERM_DIR, f), 'utf8');
    if (i > 0) txt = txt.replace(/^\ufeff?[^\r\n]*\r?\n/, ''); // keep only the first header
    out += txt;
  });
  return out || ('\ufeff' + PERM_COLUMNS().map(c => csvCell(c[1])).join(',') + '\r\n');
}

function appendActivityBatch(entries = []) {
  return (entries || []).map(e => appendActivity(e));
}

/** Free-text stream line (e.g. every launch progress message). */
function appendActivityLine({ cat, jobId = '', user = '', msg = '', type = 'info', account = '' } = {}) {
  const text = str(msg).trim();
  if (!text) return null;
  const m = text.match(/\b(MA\d+|FA\d+)\b/i);
  return appendActivity({
    cat,
    kind: 'line',
    jobId,
    user,
    msg: text,
    type,
    account: account || (m ? m[1] : ''),
    status: type === 'error' ? 'FAILED' : (type === 'success' ? 'SUCCESS' : 'INFO')
  });
}

function matches(item, { account, accountList, status, q, since, until, dryRun, kind }) {
  if (kind && kind !== 'all' && item.kind !== kind) return false;
  if (accountList && accountList.length && !accountList.includes(String(item.account || '').toUpperCase())) return false;
  else if (!accountList && account && account !== 'ALL' && item.account !== account) return false;
  if (status && status !== 'ALL' && item.status !== status) return false;
  if (dryRun === 'only' && !item.dryRun) return false;
  if (dryRun === 'exclude' && item.dryRun) return false;
  if (since && item.at < since) return false;
  if (until && item.at > until) return false;
  if (q) {
    const hay = `${item.msg} ${item.campaign} ${item.adset} ${item.target} ${item.targetId} ${item.action} ${item.change} ${item.detail} ${item.error} ${item.user}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

function normalizeFilters(f = {}) {
  const day = s => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '');
  // Dates are IST calendar days; convert to UTC ISO bounds
  const sinceDay = day(f.since);
  const untilDay = day(f.until);
  const acctRaw = str(f.account).toUpperCase();
  const acctParts = acctRaw.split(/[,;\s+]+/).filter(Boolean);
  const accountList = (acctParts.length && !acctParts.includes('ALL')) ? acctParts : null;
  return {
    account: acctRaw,
    accountList,
    status: str(f.status).toUpperCase(),
    q: str(f.q).trim().toLowerCase(),
    dryRun: str(f.dryRun),
    kind: str(f.kind),
    since: sinceDay ? new Date(`${sinceDay}T00:00:00+05:30`).toISOString() : '',
    until: untilDay ? new Date(`${untilDay}T23:59:59.999+05:30`).toISOString() : ''
  };
}

function queryActivity({ cat = 'launch', limit = 500, offset = 0, ...filters } = {}) {
  const f = normalizeFilters(filters);
  const cats = cat === 'all' ? CATEGORIES.map(c => c.key).filter(k => k !== 'errors') : [CATEGORY_KEYS.has(cat) ? cat : 'other'];
  let rows = [];
  for (const c of cats) rows = rows.concat(load(c).filter(it => matches(it, f)));
  if (cats.length > 1) rows.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const total = rows.length;
  const lim = Math.max(1, Math.min(MAX_PER_CATEGORY * CATEGORIES.length, Number(limit) || 500));
  return { total, items: rows.slice(Number(offset) || 0, (Number(offset) || 0) + lim) };
}

function getActivitySummary() {
  return CATEGORIES.map(c => {
    const arr = load(c.key);
    return {
      key: c.key,
      label: c.label,
      count: arr.length,
      failed: arr.filter(x => x.status === 'FAILED').length,
      lastAt: arr[0] ? arr[0].at : null
    };
  });
}

function clearActivity(cat) {
  const cats = cat === 'all' ? CATEGORIES.map(c => c.key) : [cat];
  for (const c of cats) {
    if (!CATEGORY_KEYS.has(c)) continue;
    cache.set(c, []);
    dirty.add(c);
  }
  flushNow();
}

const EXPORT_COLUMNS = [
  ['at_ist', 'Time (IST)'], ['category', 'Log'], ['status', 'Status'], ['dryRun', 'Dry Run'], ['user', 'User'],
  ['source', 'Source'], ['account', 'Account'], ['campaign', 'Campaign'], ['adset', 'Ad Set'], ['target', 'Target'],
  ['targetId', 'Target ID'], ['action', 'Action'], ['from', 'Old'], ['to', 'New'], ['change', 'Change'],
  ['detail', 'Detail / Reason'], ['msg', 'Message'], ['error', 'Error'], ['jobId', 'Job ID'], ['runId', 'Run ID']
];

function toIst(iso) {
  try {
    return new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false });
  } catch { return iso; }
}

function exportRows(items) {
  const labelOf = Object.fromEntries(CATEGORIES.map(c => [c.key, c.label]));
  return items.map(it => ({
    ...it,
    at_ist: toIst(it.at),
    category: labelOf[it.origin || it.cat] || it.cat,
    dryRun: it.dryRun ? 'YES' : ''
  }));
}

function toCsv(items) {
  const esc = v => {
    const s = str(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [EXPORT_COLUMNS.map(c => esc(c[1])).join(',')];
  for (const r of exportRows(items)) lines.push(EXPORT_COLUMNS.map(c => esc(r[c[0]])).join(','));
  return '﻿' + lines.join('\r\n');
}

function toExcelXml(items, sheetName = 'Logs') {
  const x = v => str(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    // strip characters not allowed in XML 1.0
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  const head = EXPORT_COLUMNS.map(c => `<Cell ss:StyleID="h"><Data ss:Type="String">${x(c[1])}</Data></Cell>`).join('');
  const body = exportRows(items).map(r =>
    `<Row>${EXPORT_COLUMNS.map(c => `<Cell><Data ss:Type="String">${x(r[c[0]])}</Data></Cell>`).join('')}</Row>`
  ).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
<Styles><Style ss:ID="h"><Font ss:Bold="1"/></Style></Styles>
<Worksheet ss:Name="${x(sheetName).slice(0, 31)}"><Table>
<Row>${head}</Row>
${body}
</Table></Worksheet></Workbook>`;
}

module.exports = {
  ACTIVITY_CATEGORIES: CATEGORIES,
  categoryForTask,
  categoryForModule,
  appendActivity,
  appendActivityBatch,
  appendActivityLine,
  queryActivity,
  getActivitySummary,
  clearActivity,
  flushActivityNow: flushNow,
  setActivityBroadcaster,
  activityToCsv: toCsv,
  listPermanentCsv,
  readPermanentCsv,
  activityToExcelXml: toExcelXml
};
