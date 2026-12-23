'use strict';

/**
 * Central Dashboard Click & Change Audit Store.
 * Stores every UI click, UI input/filter/tab change, and API mutation in ONE place:
 *   - <DATA_DIR>/audit-clicks/events.jsonl  (append-only permanent NDJSON with seq cursor)
 *   - <DATA_DIR>/audit-clicks/monthly/dashboard-clicks-YYYY-MM.csv
 *   - Exposes paginated /export & /skip feeds + optional live Google Sheet Web App sync.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA_DIR, ensureDirs, atomicWriteJson } = require('./store');

const AUDIT_DIR = path.join(DATA_DIR, 'audit-clicks');
const MONTHLY_DIR = path.join(AUDIT_DIR, 'monthly');
const EVENTS_PATH = path.join(AUDIT_DIR, 'events.jsonl');
const CONFIG_PATH = path.join(AUDIT_DIR, 'audit-config.json');

const DEFAULT_SHEET_ID = '196EGJ7g2-rl835Sv075GNjc-t5NVhFOB6xHC1_vzrYQ';
const DEFAULT_SHEET_URL = `https://docs.google.com/spreadsheets/d/${DEFAULT_SHEET_ID}/edit`;

const SENSITIVE_KEY_RE = /pass(word)?|secret|token|pin|cookie|auth|credential/i;

const SHEET_HEADERS = [
  'Timestamp (IST)',
  'Source',
  'Event Type',
  'User',
  'Role',
  'Tab / Mode',
  'Element / Action',
  'Target / Account',
  'Before / From',
  'After / To',
  'Status',
  'Path / Route',
  'Details',
  'Event ID'
];

let cachedConfig = null;
let lastSeq = null;
let writeQueue = [];
let flushTimer = null;
let webhookPending = [];
let webhookTimer = null;
let webhookInFlight = false;

function ensureAuditDirs() {
  ensureDirs();
  if (!fs.existsSync(AUDIT_DIR)) fs.mkdirSync(AUDIT_DIR, { recursive: true });
  if (!fs.existsSync(MONTHLY_DIR)) fs.mkdirSync(MONTHLY_DIR, { recursive: true });
}

function loadAuditConfig() {
  if (cachedConfig) return cachedConfig;
  ensureAuditDirs();
  let cfg = {};
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) || {};
    } catch {}
  }
  const secret = String(
    cfg.exportSecret ||
    process.env.AUDIT_EXPORT_SECRET ||
    crypto.randomBytes(18).toString('hex')
  ).trim();

  cachedConfig = {
    enabled: cfg.enabled !== false,
    sheetId: String(cfg.sheetId || process.env.AUDIT_SHEET_ID || DEFAULT_SHEET_ID).trim(),
    sheetUrl: String(cfg.sheetUrl || DEFAULT_SHEET_URL).trim(),
    tabName: String(cfg.tabName || 'Dashboard Clicks').trim(),
    webhookUrl: String(cfg.webhookUrl || process.env.AUDIT_SHEET_WEBHOOK_URL || '').trim(),
    exportSecret: secret,
    updatedAt: cfg.updatedAt || new Date().toISOString()
  };
  if (!fs.existsSync(CONFIG_PATH) || !cfg.exportSecret) {
    try { atomicWriteJson(CONFIG_PATH, cachedConfig); } catch {}
  }
  return cachedConfig;
}

function saveAuditConfig(patch = {}) {
  const cur = loadAuditConfig();
  const next = {
    ...cur,
    enabled: patch.enabled !== undefined ? !!patch.enabled : cur.enabled,
    sheetId: patch.sheetId !== undefined ? String(patch.sheetId || '').trim() : cur.sheetId,
    sheetUrl: patch.sheetUrl !== undefined ? String(patch.sheetUrl || '').trim() : cur.sheetUrl,
    tabName: patch.tabName !== undefined ? (String(patch.tabName || '').trim() || 'Dashboard Clicks') : cur.tabName,
    webhookUrl: patch.webhookUrl !== undefined ? String(patch.webhookUrl || '').trim() : cur.webhookUrl,
    exportSecret: patch.exportSecret && String(patch.exportSecret).trim().length >= 8
      ? String(patch.exportSecret).trim()
      : cur.exportSecret,
    updatedAt: new Date().toISOString()
  };
  cachedConfig = next;
  atomicWriteJson(CONFIG_PATH, next);
  return next;
}

function getAuditConfigPublic() {
  const c = loadAuditConfig();
  return {
    enabled: c.enabled,
    sheetId: c.sheetId,
    sheetUrl: c.sheetUrl,
    tabName: c.tabName,
    hasWebhookUrl: !!c.webhookUrl,
    webhookUrl: c.webhookUrl,
    exportSecret: c.exportSecret,
    updatedAt: c.updatedAt
  };
}

function initLastSeq() {
  if (lastSeq !== null) return lastSeq;
  ensureAuditDirs();
  lastSeq = 0;
  try {
    if (fs.existsSync(EVENTS_PATH)) {
      const stat = fs.statSync(EVENTS_PATH);
      if (stat.size > 0) {
        const tailBytes = Math.min(stat.size, 65536);
        const fd = fs.openSync(EVENTS_PATH, 'r');
        const buf = Buffer.alloc(tailBytes);
        fs.readSync(fd, buf, 0, tailBytes, stat.size - tailBytes);
        fs.closeSync(fd);
        const lines = buf.toString('utf8').trim().split(/\r?\n/).filter(Boolean);
        for (let i = lines.length - 1; i >= 0; i--) {
          try {
            const obj = JSON.parse(lines[i]);
            if (obj && Number.isFinite(Number(obj.seq))) {
              lastSeq = Number(obj.seq);
              break;
            }
          } catch {}
        }
        if (lastSeq === 0) {
          const allLines = fs.readFileSync(EVENTS_PATH, 'utf8').split(/\r?\n/).filter(Boolean);
          lastSeq = allLines.length;
        }
      }
    }
  } catch {
    lastSeq = 0;
  }
  return lastSeq;
}

function formatIstTimestamp(date = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    }).formatToParts(date);
    const map = {};
    for (const p of parts) map[p.type] = p.value;
    return `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute}:${map.second} IST`;
  } catch {
    return date.toISOString();
  }
}

function istMonthKey(date = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit' }).format(date);
  } catch {
    return new Date().toISOString().slice(0, 7);
  }
}

function str(v, maxLen = 500) {
  if (v == null) return '';
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > maxLen ? `${s.slice(0, maxLen - 3)}...` : s;
}

function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function sanitizeDataForLog(obj, depth = 0) {
  if (obj == null) return obj;
  if (depth > 3) return '[...]';
  if (typeof obj === 'string') return obj.length > 260 ? `${obj.slice(0, 257)}...` : obj;
  if (typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) {
    return obj.slice(0, 12).map(item => sanitizeDataForLog(item, depth + 1));
  }
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = v ? '[REDACTED]' : '';
    } else {
      out[k] = sanitizeDataForLog(v, depth + 1);
    }
  }
  return out;
}

function eventToRow(rec) {
  return [
    rec.timestampIst || '',
    rec.source || '',
    rec.eventType || '',
    rec.user || '',
    rec.role || '',
    rec.tabMode || '',
    rec.elementOrAction || '',
    rec.targetOrAccount || '',
    rec.beforeVal || '',
    rec.afterVal || '',
    rec.status || '',
    rec.pathRoute || '',
    rec.details || '',
    rec.id || ''
  ];
}

function flushDiskWrites() {
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  if (!writeQueue.length) return;
  const batch = writeQueue.splice(0, writeQueue.length);
  try {
    ensureAuditDirs();
    const jsonlChunk = batch.map(r => JSON.stringify(r)).join('\n') + '\n';
    fs.appendFileSync(EVENTS_PATH, jsonlChunk, 'utf8');

    // Group into monthly CSV files by IST month
    const byMonth = new Map();
    for (const r of batch) {
      const mk = istMonthKey(new Date(r.tsMs || Date.now()));
      if (!byMonth.has(mk)) byMonth.set(mk, []);
      byMonth.get(mk).push(r);
    }
    for (const [mk, list] of byMonth.entries()) {
      const csvPath = path.join(MONTHLY_DIR, `dashboard-clicks-${mk}.csv`);
      let csvChunk = '';
      if (!fs.existsSync(csvPath)) {
        csvChunk += '\ufeff' + SHEET_HEADERS.map(csvCell).join(',') + '\r\n';
      }
      csvChunk += list.map(r => eventToRow(r).map(csvCell).join(',')).join('\r\n') + '\r\n';
      fs.appendFileSync(csvPath, csvChunk, 'utf8');
    }
  } catch {}
}

function scheduleDiskFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(flushDiskWrites, 600);
  if (flushTimer.unref) flushTimer.unref();
}

async function flushWebhookQueue() {
  if (webhookTimer) { clearTimeout(webhookTimer); webhookTimer = null; }
  if (webhookInFlight || !webhookPending.length) return;
  const cfg = loadAuditConfig();
  if (!cfg.enabled || !cfg.webhookUrl) {
    webhookPending.length = 0;
    return;
  }
  const batch = webhookPending.splice(0, 40);
  webhookInFlight = true;
  try {
    await fetch(cfg.webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        secret: cfg.exportSecret,
        sheetId: cfg.sheetId,
        tabName: cfg.tabName,
        headers: SHEET_HEADERS,
        rows: batch.map(eventToRow),
        records: batch
      }),
      signal: AbortSignal.timeout(12000)
    });
  } catch {
    // Do not drop or spam on transient sheet webhook hiccup; /export cursor always retains complete history.
  } finally {
    webhookInFlight = false;
    if (webhookPending.length) scheduleWebhookFlush();
  }
}

function scheduleWebhookFlush() {
  if (webhookTimer) return;
  webhookTimer = setTimeout(() => { flushWebhookQueue().catch(() => {}); }, 5000);
  if (webhookTimer.unref) webhookTimer.unref();
}

process.once('exit', flushDiskWrites);

function recordAuditEvent(entry = {}) {
  const cfg = loadAuditConfig();
  if (!cfg.enabled) return null;

  const seq = initLastSeq() + 1;
  lastSeq = seq;

  const now = entry.tsMs ? new Date(Number(entry.tsMs)) : new Date();
  const rec = {
    id: `clk_${seq.toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
    seq,
    tsMs: now.getTime(),
    timestampIst: formatIstTimestamp(now),
    receivedAt: now.toISOString(),
    source: str(entry.source || 'UI', 40),
    eventType: str(entry.eventType || 'ui_click', 50),
    user: str(entry.user || 'Unknown', 80),
    username: str(entry.username || '', 80),
    role: str(entry.role || '', 30),
    tabMode: str(entry.tabMode || '', 60),
    elementOrAction: str(entry.elementOrAction || '', 220),
    targetOrAccount: str(entry.targetOrAccount || '', 180),
    beforeVal: str(entry.beforeVal || '', 220),
    afterVal: str(entry.afterVal || '', 220),
    status: str(entry.status || 'OK', 40),
    pathRoute: str(entry.pathRoute || '', 180),
    details: str(entry.details || '', 500),
    ip: str(entry.ip || '', 64)
  };

  writeQueue.push(rec);
  if (writeQueue.length >= 20) flushDiskWrites();
  else scheduleDiskFlush();

  if (cfg.webhookUrl) {
    webhookPending.push(rec);
    if (webhookPending.length >= 25) flushWebhookQueue().catch(() => {});
    else scheduleWebhookFlush();
  }
  return rec;
}

function summarizeApiMutation({ method, pathname, body, session, statusCode, durationMs, ip }) {
  const cleanBody = sanitizeDataForLog(body && typeof body === 'object' ? body : {});
  const acct =
    cleanBody.account ||
    (Array.isArray(cleanBody.accounts) ? cleanBody.accounts.join(',') : '') ||
    (Array.isArray(cleanBody.targets) && cleanBody.targets[0] && (cleanBody.targets[0].account || cleanBody.targets[0].accountName)) ||
    '';
  const target =
    cleanBody.id ||
    cleanBody.campaignId ||
    cleanBody.adsetId ||
    cleanBody.adId ||
    cleanBody.targetId ||
    cleanBody.username ||
    cleanBody.email ||
    cleanBody.name ||
    '';
  const targetStr = [acct, target].filter(Boolean).join(' · ') || '';

  let beforeVal = '';
  let afterVal = '';
  if (Array.isArray(cleanBody.updates) && cleanBody.updates.length) {
    const u0 = cleanBody.updates[0];
    beforeVal = str(u0.oldValue ?? u0.oldName ?? u0.from ?? '', 120);
    afterVal = str(u0.newValue ?? u0.newName ?? u0.to ?? u0.value ?? u0.status ?? '', 120);
    if (cleanBody.updates.length > 1) afterVal = `${afterVal} (+${cleanBody.updates.length - 1} more)`;
  } else {
    beforeVal = str(cleanBody.from ?? cleanBody.oldName ?? '', 120);
    afterVal = str(cleanBody.to ?? cleanBody.newName ?? cleanBody.status ?? cleanBody.budget ?? cleanBody.bid ?? cleanBody.action ?? '', 120);
  }

  return recordAuditEvent({
    source: 'API Change',
    eventType: 'api_change',
    user: (session && (session.displayName || session.username)) || 'Anonymous',
    username: (session && session.username) || '',
    role: (session && session.role) || '',
    tabMode: inferTabFromRoute(pathname),
    elementOrAction: `${method} ${pathname}`,
    targetOrAccount: targetStr,
    beforeVal,
    afterVal,
    status: statusCode >= 400 ? `HTTP ${statusCode}` : `HTTP ${statusCode || 200}`,
    pathRoute: `${method} ${pathname}`,
    details: `${durationMs ? `${durationMs}ms · ` : ''}${str(cleanBody, 380)}`,
    ip
  });
}

function inferTabFromRoute(pathname = '') {
  const p = String(pathname || '').toLowerCase();
  if (p.includes('/panel')) return 'panel';
  if (p.includes('/top-ads') || p.includes('/top-adsets')) return 'top_ads';
  if (p.includes('/launch') || p.includes('/adsets/launch') || p.includes('/sheet-launch')) return 'launch';
  if (p.includes('/analyzer')) return 'analyzer';
  if (p.includes('/rules')) return 'rules';
  if (p.includes('/pin')) return 'pins';
  if (p.includes('/cleanup')) return 'cleanup';
  if (p.includes('/auth')) return 'auth';
  if (p.includes('/shopify') || p.includes('/settings') || p.includes('/accounts') || p.includes('/locations') || p.includes('/ig-presets') || p.includes('/ad-copies')) return 'settings';
  return 'api';
}

function readAllEventsFromDisk() {
  flushDiskWrites();
  if (!fs.existsSync(EVENTS_PATH)) return [];
  const lines = fs.readFileSync(EVENTS_PATH, 'utf8').split(/\r?\n/).filter(Boolean);
  const out = [];
  for (const line of lines) {
    try {
      const obj = JSON.parse(line);
      if (obj) out.push(obj);
    } catch {}
  }
  return out;
}

function exportEventsSince({ cursor = 0, limit = 100 } = {}) {
  const afterSeq = Math.max(0, parseInt(cursor, 10) || 0);
  const cap = Math.max(1, Math.min(500, parseInt(limit, 10) || 100));
  const all = readAllEventsFromDisk();
  const filtered = afterSeq > 0 ? all.filter(r => (Number(r.seq) || 0) > afterSeq) : all;
  const slice = filtered.slice(0, cap);
  const lastRec = slice.length ? slice[slice.length - 1] : null;
  const nextCursor = lastRec ? String(lastRec.seq) : String(afterSeq);
  return {
    records: slice,
    rows: slice.map(eventToRow),
    headers: SHEET_HEADERS,
    hasMore: filtered.length > slice.length,
    nextCursor,
    totalCount: all.length
  };
}

function skipEventsUntil({ since = '' } = {}) {
  const all = readAllEventsFromDisk();
  let sinceMs = 0;
  if (since) {
    const n = Number(since);
    sinceMs = Number.isFinite(n) && n > 1e10 ? n : (Date.parse(since) || 0);
  }
  if (!sinceMs) {
    const last = all.length ? all[all.length - 1] : null;
    return {
      skipped: all.length,
      lastTimestamp: last ? last.tsMs : 0,
      lastDate: last ? last.receivedAt : null,
      nextCursor: last ? String(last.seq) : '0',
      hasMore: false
    };
  }
  const idx = all.findIndex(r => (r.tsMs || 0) >= sinceMs);
  if (idx < 0) {
    const last = all.length ? all[all.length - 1] : null;
    return {
      skipped: all.length,
      lastTimestamp: last ? last.tsMs : 0,
      lastDate: last ? last.receivedAt : null,
      nextCursor: last ? String(last.seq) : '0',
      hasMore: false
    };
  }
  const prev = idx > 0 ? all[idx - 1] : null;
  return {
    skipped: idx,
    lastTimestamp: all[idx].tsMs,
    lastDate: all[idx].receivedAt,
    nextCursor: prev ? String(prev.seq) : '0',
    hasMore: true
  };
}

function queryRecentAuditEvents({ limit = 200, eventType = '', user = '', search = '' } = {}) {
  const cap = Math.max(1, Math.min(2000, parseInt(limit, 10) || 200));
  const all = readAllEventsFromDisk();
  const et = String(eventType || '').trim().toLowerCase();
  const us = String(user || '').trim().toLowerCase();
  const q = String(search || '').trim().toLowerCase();
  const out = [];
  for (let i = all.length - 1; i >= 0 && out.length < cap; i--) {
    const r = all[i];
    if (et && String(r.eventType || '').toLowerCase() !== et) continue;
    if (us && !String(r.user || '').toLowerCase().includes(us) && !String(r.username || '').toLowerCase().includes(us)) continue;
    if (q) {
      const hay = `${r.elementOrAction} ${r.targetOrAccount} ${r.beforeVal} ${r.afterVal} ${r.details} ${r.pathRoute} ${r.tabMode}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }
    out.push(r);
  }
  return { totalStored: all.length, records: out };
}

function buildAuditCsvAll(limit = 5000) {
  const { records } = queryRecentAuditEvents({ limit });
  const lines = ['\ufeff' + SHEET_HEADERS.map(csvCell).join(',')];
  for (const r of records) {
    lines.push(eventToRow(r).map(csvCell).join(','));
  }
  return lines.join('\r\n');
}

module.exports = {
  SHEET_HEADERS,
  DEFAULT_SHEET_ID,
  DEFAULT_SHEET_URL,
  loadAuditConfig,
  saveAuditConfig,
  getAuditConfigPublic,
  recordAuditEvent,
  summarizeApiMutation,
  exportEventsSince,
  skipEventsUntil,
  queryRecentAuditEvents,
  buildAuditCsvAll,
  flushDiskWrites,
  flushWebhookQueue
};
