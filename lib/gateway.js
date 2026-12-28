'use strict';

const fs = require('fs');
const path = require('path');
const { API_VERSION } = require('./presets');
const { DATA_DIR, atomicWriteJson, loadStore } = require('./store');

const API_STATS_PATH = path.join(DATA_DIR, 'api-stats.json');
const HOUR_MS = 60 * 60 * 1000;
const LOCK_TTL_MS = 15 * 60 * 1000;

let broadcastFn = () => {};
function setGatewayBroadcaster(fn) {
  broadcastFn = typeof fn === 'function' ? fn : () => {};
}

let metaMutationHook = null;
function setMetaMutationHook(fn) {
  metaMutationHook = typeof fn === 'function' ? fn : null;
}

function getIstDateStr(date = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  return fmt.format(date);
}

const DEFAULT_API_LIMITS = {
  hourlyCallCap: 4000,    // High safety ceiling for 100-200 campaign batches; Meta usage headers govern real pacing
  softWarnPct: 80,        // Slow down pacing at >= 80%
  hardStopPct: 92,        // Trigger cooldown/stop at >= 92%
  resumeAtPct: 50,        // Wait for API reset down to <= this % before resuming a paused/rate-limited channel
  cooldownMinutes: 2,     // Check / initial pause minutes
  cooldownMode: 'auto_resume', // 'auto_resume' | 'hard_stop'
  throttleDelayMs: 350    // Delay added when account is in soft-warn zone
};

// In-memory state
const accountStats = new Map(); // acctName -> { callsToday, dateStr, timestamps: number[], metaPct, bucPct, acctUtilPct, appPct, cooldownUntil, waitingReset, lastReason, lastCallAt, lastError }
const accountLocks = new Map(); // acctName -> { acctName, holder, task, detail, jobId, acquiredAt, updatedAt }
const activeJobs = new Map();   // jobId -> { jobId, owner, task, accounts, stopRequested, startedAt }
const activeQueueSnapshots = new Map(); // jobId -> queue_status payload (live or recently finished)
let apiLimitsConfig = { ...DEFAULT_API_LIMITS };
let statsDirty = false;
let broadcastTimer = null;

function loadApiStatsFromDisk() {
  try {
    if (fs.existsSync(API_STATS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(API_STATS_PATH, 'utf8'));
      if (parsed && parsed.limits) {
        apiLimitsConfig = { ...DEFAULT_API_LIMITS, ...parsed.limits };
      }
      const today = getIstDateStr();
      const cutoff = Date.now() - HOUR_MS;
      if (parsed && parsed.accounts) {
        for (const [name, row] of Object.entries(parsed.accounts)) {
          const sameDay = row.dateStr === today;
          const ts = Array.isArray(row.timestamps) ? row.timestamps.filter(t => t > cutoff) : [];
          accountStats.set(name, {
            callsToday: sameDay ? (Number(row.callsToday) || 0) : 0,
            dateStr: today,
            timestamps: ts,
            metaPct: Number(row.metaPct) || 0,
            bucPct: Number(row.bucPct) || 0,
            acctUtilPct: Number(row.acctUtilPct) || 0,
            appPct: Number(row.appPct) || 0,
            cooldownUntil: (Number(row.cooldownUntil) || 0) > Date.now() ? Number(row.cooldownUntil) : 0,
            waitingReset: !!row.waitingReset,
            lastReason: row.lastReason || '',
            lastCallAt: row.lastCallAt || null,
            lastError: row.lastError || ''
          });
        }
      }
    }
  } catch {}
}

function persistApiStats() {
  statsDirty = false;
  const out = { limits: apiLimitsConfig, accounts: {} };
  for (const [name, s] of accountStats.entries()) {
    out.accounts[name] = s;
  }
  try {
    atomicWriteJson(API_STATS_PATH, out);
  } catch {}
}

setInterval(() => {
  if (statsDirty) persistApiStats();
}, 4000).unref();

loadApiStatsFromDisk();

function ensureAcctStat(acctName) {
  const key = String(acctName || 'UNKNOWN').toUpperCase();
  const today = getIstDateStr();
  let s = accountStats.get(key);
  if (!s) {
    s = {
      callsToday: 0,
      dateStr: today,
      timestamps: [],
      metaPct: 0,
      bucPct: 0,
      acctUtilPct: 0,
      appPct: 0,
      cooldownUntil: 0,
      waitingReset: false,
      lastReason: '',
      lastCallAt: null,
      lastError: ''
    };
    accountStats.set(key, s);
  }
  if (s.dateStr !== today) {
    s.callsToday = 0;
    s.dateStr = today;
  }
  const cutoff = Date.now() - HOUR_MS;
  if (s.timestamps.length && s.timestamps[0] < cutoff) {
    s.timestamps = s.timestamps.filter(t => t >= cutoff);
  }
  if (s.cooldownUntil && Date.now() >= s.cooldownUntil) {
    s.cooldownUntil = 0;
    if (!s.waitingReset) {
      s.lastReason = '';
      s.metaPct = 0;
      s.bucPct = 0;
      s.acctUtilPct = 0;
      s.appPct = 0;
    }
  }
  // If an account was parked waitingReset with no active cooldownUntil and has been idle >15m, clear stale percentages so it probes fresh
  if (s.waitingReset && !s.cooldownUntil && s.lastCallAt) {
    const lastMs = Date.parse(s.lastCallAt);
    if (Number.isFinite(lastMs) && (Date.now() - lastMs) > 15 * 60 * 1000) {
      s.waitingReset = false;
      s.lastReason = '';
      s.metaPct = 0;
      s.bucPct = 0;
      s.acctUtilPct = 0;
      s.appPct = 0;
    }
  }
  return s;
}

function scheduleStatusBroadcast() {
  if (broadcastTimer) return;
  // Coalesce frequent Meta API counter updates to once/sec so background jobs don't flood browser tabs
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    broadcastFn('team_status', getTeamStatusPayload());
  }, 1000);
}

function getApiLimitsConfig() {
  return { ...apiLimitsConfig };
}

function updateApiLimitsConfig(patch = {}) {
  apiLimitsConfig = {
    ...apiLimitsConfig,
    hourlyCallCap: Math.max(20, Math.min(20000, parseInt(patch.hourlyCallCap ?? apiLimitsConfig.hourlyCallCap, 10) || 4000)),
    softWarnPct: Math.max(20, Math.min(95, parseInt(patch.softWarnPct ?? apiLimitsConfig.softWarnPct, 10) || 80)),
    hardStopPct: Math.max(30, Math.min(99, parseInt(patch.hardStopPct ?? apiLimitsConfig.hardStopPct, 10) || 92)),
    resumeAtPct: Math.max(10, Math.min(85, parseInt(patch.resumeAtPct ?? apiLimitsConfig.resumeAtPct, 10) || 50)),
    cooldownMinutes: Math.max(1, Math.min(30, parseInt(patch.cooldownMinutes ?? apiLimitsConfig.cooldownMinutes, 10) || 2)),
    cooldownMode: patch.cooldownMode === 'hard_stop' ? 'hard_stop' : 'auto_resume',
    throttleDelayMs: Math.max(0, Math.min(5000, parseInt(patch.throttleDelayMs ?? apiLimitsConfig.throttleDelayMs, 10) || 350))
  };
  if (apiLimitsConfig.softWarnPct >= apiLimitsConfig.hardStopPct) {
    apiLimitsConfig.softWarnPct = Math.max(20, apiLimitsConfig.hardStopPct - 10);
  }
  if (apiLimitsConfig.resumeAtPct >= apiLimitsConfig.hardStopPct) {
    apiLimitsConfig.resumeAtPct = Math.max(10, apiLimitsConfig.hardStopPct - 15);
  }
  persistApiStats();
  scheduleStatusBroadcast();
  return getApiLimitsConfig();
}

function parseMetaUsageHeaders(headers, acctId = '') {
  if (!headers || typeof headers.get !== 'function') return { bucPct: 0, acctUtilPct: 0, appPct: 0, regainMin: 0 };
  let bucPct = 0;
  let acctUtilPct = 0;
  let appPct = 0;
  let regainMin = 0;

  try {
    const bucRaw = headers.get('x-business-use-case-usage');
    if (bucRaw) {
      const parsed = JSON.parse(bucRaw);
      const cleanId = String(acctId || '').replace(/^act_/i, '');
      const entries = [];
      for (const [k, arr] of Object.entries(parsed)) {
        if (!cleanId || k.includes(cleanId) || Object.keys(parsed).length === 1) {
          if (Array.isArray(arr)) entries.push(...arr);
        }
      }
      for (const e of entries) {
        bucPct = Math.max(bucPct, Number(e.call_count) || 0, Number(e.total_cputime) || 0, Number(e.total_time) || 0);
        if (Number(e.estimated_time_to_regain_access) > 0) {
          regainMin = Math.max(regainMin, Number(e.estimated_time_to_regain_access));
        }
      }
    }
  } catch {}

  try {
    const acctRaw = headers.get('x-ad-account-usage');
    if (acctRaw) {
      const parsed = JSON.parse(acctRaw);
      acctUtilPct = Number(parsed.acc_id_util_pct) || 0;
    }
  } catch {}

  try {
    const appRaw = headers.get('x-app-usage');
    if (appRaw) {
      const parsed = JSON.parse(appRaw);
      appPct = Math.max(Number(parsed.call_count) || 0, Number(parsed.total_cputime) || 0, Number(parsed.total_time) || 0);
    }
  } catch {}

  return { bucPct, acctUtilPct, appPct, regainMin };
}

function getSharedTokenAccounts(acctName) {
  const st = loadStore();
  const target = st.accounts[acctName];
  if (!target || !target.token) return [acctName];
  return Object.keys(st.accounts).filter(k => st.accounts[k] && st.accounts[k].token === target.token);
}

function resolveAccountByTokenOrId(token = '', url = '') {
  const st = loadStore();
  const actMatch = String(url).match(/\/(?:act_)?(\d{8,})(?:\/|\?|$)/i);
  if (actMatch) {
    const numId = actMatch[1];
    for (const [name, a] of Object.entries(st.accounts)) {
      if (String(a.id || '').replace(/^act_/i, '') === numId) return name;
    }
  }
  if (token) {
    for (const [name, a] of Object.entries(st.accounts)) {
      if (a.token === token) return name;
    }
  }
  return 'GLOBAL';
}

function summarizeMetaBodyError(txt, httpCode) {
  const raw = String(txt || '').trim();
  if (!raw) return `HTTP ${httpCode || 500}`;
  if (/<!doctype|<html/i.test(raw)) {
    const titleM = raw.match(/<title[^>]*>([^<]+)<\/title>/i);
    const h1M = raw.match(/<h1[^>]*>([^<]+)<\/h1>/i);
    const title = titleM ? titleM[1].replace(/\s+/g, ' ').trim() : 'Facebook Error';
    const h1 = h1M ? h1M[1].replace(/\s+/g, ' ').trim() : '';
    const detail = h1 && h1.toLowerCase() !== title.toLowerCase() ? `${title}: ${h1}` : title;
    return `${detail} (HTTP ${httpCode || 502})`;
  }
  return raw.replace(/\s+/g, ' ').slice(0, 240);
}

function isRateLimitError(errCode, errMsg, httpCode) {
  if (httpCode === 429 || (httpCode >= 500 && httpCode <= 504)) return true;
  const code = Number(errCode);
  if ([1, 2, 4, 17, 32, 613, 80000, 80001, 80002, 80003, 80004, 80005, 80006, 80008].includes(code)) return true;
  const msg = String(errMsg || '').toLowerCase();
  return (
    msg.includes('rate limit') ||
    msg.includes('request limit') ||
    msg.includes('too many calls') ||
    msg.includes('user request limit reached') ||
    msg.includes('temporarily') ||
    msg.includes('reduce the amount of data') ||
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('socket') ||
    msg.includes('fetch failed') ||
    msg.includes('terminated') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('aborted') ||
    msg.includes('sorry, something went wrong') ||
    msg.includes('<!doctype')
  );
}

function isStrictRateLimitCode(errCode, errMsg, httpCode) {
  if (httpCode === 429) return true;
  const code = Number(errCode);
  if ([4, 17, 32, 613, 80000, 80001, 80002, 80003, 80004, 80005, 80006, 80008].includes(code)) return true;
  const msg = String(errMsg || '').toLowerCase();
  return msg.includes('rate limit') || msg.includes('request limit') || msg.includes('too many calls');
}

function triggerAccountCooldown(acctName, reason, minutes = apiLimitsConfig.cooldownMinutes) {
  const s = ensureAcctStat(acctName);
  const until = Date.now() + Math.max(1, minutes) * 60 * 1000;
  s.waitingReset = true;
  if (until > s.cooldownUntil) {
    s.cooldownUntil = until;
    s.lastReason = reason || 'API limit threshold reached';
  }
  statsDirty = true;
  scheduleStatusBroadcast();
}

function resetAccountCooldown(acctName, clearCounter = false) {
  const key = String(acctName || '').toUpperCase();
  const s = ensureAcctStat(key);
  s.cooldownUntil = 0;
  s.waitingReset = false;
  s.lastReason = '';
  s.lastError = '';
  s.metaPct = 0;
  s.bucPct = 0;
  s.acctUtilPct = 0;
  s.appPct = 0;
  if (clearCounter) {
    s.timestamps = [];
  }
  statsDirty = true;
  persistApiStats();
  scheduleStatusBroadcast();
  return getAccountApiSnapshot(key);
}

const activeProbePromises = new Map();
async function probeAccountMetaUsage(acctName) {
  const key = String(acctName || '').toUpperCase();
  if (!key || key === 'GLOBAL') return getAccountApiSnapshot(key);
  if (activeProbePromises.has(key)) return activeProbePromises.get(key);

  const p = (async () => {
    const st = loadStore();
    const acct = st.accounts && st.accounts[key];
    const s = ensureAcctStat(key);
    if (!acct || !acct.token || !acct.id) return getAccountApiSnapshot(key);
    const actId = String(acct.id).startsWith('act_') ? acct.id : `act_${acct.id}`;
    try {
      const url = `https://graph.facebook.com/${API_VERSION}/${actId}?fields=id&access_token=${encodeURIComponent(acct.token)}`;
      const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(15000) });
      const txt = await res.text();
      let parsed = null;
      try { parsed = JSON.parse(txt); } catch {}
      const usage = parseMetaUsageHeaders(res.headers, acct.id);
      if (usage.bucPct > 0 || usage.acctUtilPct > 0 || usage.appPct > 0) {
        s.bucPct = usage.bucPct;
        s.acctUtilPct = usage.acctUtilPct;
        s.appPct = usage.appPct;
        s.metaPct = Math.max(s.bucPct, s.acctUtilPct, s.appPct);
      } else if (res.ok && !(parsed && parsed.error)) {
        // Healthy response with no usage headers → usage has reset
        s.bucPct = 0;
        s.acctUtilPct = 0;
        s.appPct = 0;
        s.metaPct = 0;
      }
      if (parsed && parsed.error && isStrictRateLimitCode(parsed.error.code, parsed.error.message, res.status)) {
        s.metaPct = Math.max(s.metaPct, 95);
        s.waitingReset = true;
        s.cooldownUntil = Math.max(s.cooldownUntil, Date.now() + 30000);
      } else if (usage.regainMin > 0) {
        s.waitingReset = true;
        s.cooldownUntil = Math.max(s.cooldownUntil, Date.now() + usage.regainMin * 60000);
      }
      if (s.waitingReset && Math.max(s.metaPct, Math.round((s.timestamps.length / Math.max(1, apiLimitsConfig.hourlyCallCap)) * 100)) <= apiLimitsConfig.resumeAtPct && Date.now() >= s.cooldownUntil) {
        s.waitingReset = false;
        s.cooldownUntil = 0;
        s.lastReason = '';
      }
      statsDirty = true;
      scheduleStatusBroadcast();
    } catch {}
    return getAccountApiSnapshot(key);
  })().finally(() => activeProbePromises.delete(key));

  activeProbePromises.set(key, p);
  return p;
}

function getAccountApiSnapshot(acctName) {
  const s = ensureAcctStat(acctName);
  const calls1h = s.timestamps.length;
  const localPct = Math.min(100, Math.round((calls1h / Math.max(1, apiLimitsConfig.hourlyCallCap)) * 100));
  const metaPct = Math.max(s.metaPct, s.bucPct, s.acctUtilPct, s.appPct);
  const effectivePct = Math.min(100, Math.max(localPct, Math.round(metaPct)));
  const now = Date.now();
  const inCooldown = (s.cooldownUntil > now) || (!!s.waitingReset && effectivePct > apiLimitsConfig.resumeAtPct);
  const cooldownSecLeft = s.cooldownUntil > now ? Math.ceil((s.cooldownUntil - now) / 1000) : (inCooldown ? 30 : 0);

  let status = 'healthy';
  if (inCooldown || effectivePct >= apiLimitsConfig.hardStopPct) status = 'cooldown';
  else if (effectivePct >= apiLimitsConfig.softWarnPct) status = 'warning';

  const lock = getActiveLock(acctName);

  return {
    name: acctName,
    calls1h,
    callsToday: s.callsToday,
    hourlyCallCap: apiLimitsConfig.hourlyCallCap,
    localPct,
    metaPct: Math.round(metaPct),
    effectivePct,
    resumeAtPct: apiLimitsConfig.resumeAtPct,
    waitingReset: !!s.waitingReset,
    status,
    inCooldown,
    cooldownUntil: s.cooldownUntil || null,
    cooldownSecLeft,
    lastReason: s.lastReason || '',
    lastCallAt: s.lastCallAt,
    lastError: s.lastError || '',
    lock
  };
}

function getActiveLock(acctName) {
  const key = String(acctName || '').toUpperCase();
  const lk = accountLocks.get(key);
  if (!lk) return null;
  if (Date.now() - lk.updatedAt > LOCK_TTL_MS) {
    accountLocks.delete(key);
    return null;
  }
  return lk;
}

function acquireAccountLock(acctName, { holder = 'Team', task = 'Working', detail = '', jobId = '' } = {}) {
  const key = String(acctName || '').toUpperCase();
  const existing = getActiveLock(key);
  if (existing && existing.jobId !== jobId) {
    return {
      ok: false,
      lock: existing,
      error: `${key} is currently locked by ${existing.holder} (${existing.task}${existing.detail ? ': ' + existing.detail : ''}).`
    };
  }
  const now = Date.now();
  const lockObj = {
    acctName: key,
    holder,
    task,
    detail,
    jobId: jobId || `lock_${now.toString(36)}`,
    acquiredAt: existing ? existing.acquiredAt : new Date(now).toISOString(),
    updatedAt: now
  };
  accountLocks.set(key, lockObj);
  scheduleStatusBroadcast();
  return { ok: true, lock: lockObj };
}

/**
 * Wait (instead of failing) until the account lock is free, then take it.
 * Polls every 5s; calls onWait(lock, waitedSec) about once a minute. Gives up after maxWaitMs.
 */
async function waitForAccountLock(acctName, lockOpts = {}, { shouldStop = () => false, onWait = null, maxWaitMs = 45 * 60 * 1000 } = {}) {
  const started = Date.now();
  let lastNotice = 0;
  while (true) {
    const lk = acquireAccountLock(acctName, lockOpts);
    if (lk.ok) return lk;
    if (shouldStop()) return { ok: false, lock: lk.lock, error: 'Stopped while waiting for account lock.' };
    const waited = Date.now() - started;
    if (waited >= maxWaitMs) {
      return { ok: false, lock: lk.lock, error: `${lk.error} Waited ${Math.round(waited / 60000)} min — giving up.` };
    }
    if (onWait && (lastNotice === 0 || Date.now() - lastNotice >= 60000)) {
      lastNotice = Date.now();
      try { onWait(lk.lock, Math.round(waited / 1000)); } catch {}
    }
    await new Promise(r => setTimeout(r, 5000));
  }
}

/** Simple counting semaphore keyed by name (used to let shared-token accounts take turns). */
const semaphores = new Map();
async function withSemaphore(key, size, fn) {
  let sem = semaphores.get(key);
  if (!sem) { sem = { active: 0, waiters: [] }; semaphores.set(key, sem); }
  if (sem.active >= size) await new Promise(r => sem.waiters.push(r));
  sem.active++;
  try {
    return await fn();
  } finally {
    sem.active--;
    const next = sem.waiters.shift();
    if (next) next();
    else if (!sem.active) semaphores.delete(key);
  }
}

function updateAccountLock(acctName, detail) {
  const key = String(acctName || '').toUpperCase();
  const lk = accountLocks.get(key);
  if (!lk) return;
  lk.detail = detail;
  lk.updatedAt = Date.now();
  scheduleStatusBroadcast();
}

function releaseAccountLock(acctName, jobId = null) {
  const key = String(acctName || '').toUpperCase();
  const lk = accountLocks.get(key);
  if (!lk) return;
  if (!jobId || lk.jobId === jobId) {
    accountLocks.delete(key);
    scheduleStatusBroadcast();
  }
}

function forceUnlockAccount(acctName) {
  const key = String(acctName || '').toUpperCase();
  const lk = accountLocks.get(key);
  if (lk && lk.jobId && activeJobs.has(lk.jobId)) {
    activeJobs.get(lk.jobId).stopRequested = true;
  }
  accountLocks.delete(key);
  scheduleStatusBroadcast();
  return true;
}

function registerJob({ owner = 'Team', task = 'Job', accounts = [] } = {}) {
  const jobId = `job_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const job = {
    jobId,
    owner,
    task,
    accounts,
    stopRequested: false,
    startedAt: new Date().toISOString()
  };
  activeJobs.set(jobId, job);
  scheduleStatusBroadcast();
  return job;
}

function cancelJob(jobId) {
  const job = activeJobs.get(jobId);
  if (job) {
    job.stopRequested = true;
    scheduleStatusBroadcast();
    return true;
  }
  return false;
}

function cancelJobsForOwner(owner) {
  let count = 0;
  for (const job of activeJobs.values()) {
    if (!owner || job.owner === owner) {
      job.stopRequested = true;
      count++;
    }
  }
  scheduleStatusBroadcast();
  return count;
}

function finishJob(jobId) {
  activeJobs.delete(jobId);
  for (const [acct, lk] of accountLocks.entries()) {
    if (lk.jobId === jobId) accountLocks.delete(acct);
  }
  scheduleStatusBroadcast();
}

function getJobInfo(jobId) {
  return activeJobs.get(jobId) || null;
}

function isJobStopped(jobId) {
  const job = activeJobs.get(jobId);
  return !!(job && job.stopRequested);
}

function getQueuesSnapshot() {
  const now = Date.now();
  for (const [jid, q] of activeQueueSnapshots.entries()) {
    if (q && q.finished && q.finishedAt && (now - q.finishedAt > 5 * 60 * 1000)) {
      activeQueueSnapshots.delete(jid);
    }
  }
  return Array.from(activeQueueSnapshots.values());
}

function getTeamStatusPayload() {
  const st = loadStore();
  const accounts = {};
  for (const name of Object.keys(st.accounts)) {
    accounts[name] = getAccountApiSnapshot(name);
  }
  return {
    limits: getApiLimitsConfig(),
    accounts,
    activeJobs: Array.from(activeJobs.values()),
    queues: getQueuesSnapshot()
  };
}

function preFlightCheckAccounts(accountNames = [], estimatedCalls = 1, { allowBusyQueue = false } = {}) {
  const blocked = [];
  const warnings = [];
  for (const raw of accountNames) {
    const name = String(raw || '').toUpperCase();
    const snap = getAccountApiSnapshot(name);
    if (snap.lock) {
      const msg = `${name}: Busy (${snap.lock.holder} · ${snap.lock.task}) — queued to wait/run unblocked accounts first`;
      if (allowBusyQueue) warnings.push(msg);
      else blocked.push(`${name}: Locked by ${snap.lock.holder} (${snap.lock.task})`);
      continue;
    }
    if (snap.inCooldown) {
      const msg = `${name}: API cooldown (${snap.cooldownSecLeft}s left) — parked until cooldown ends`;
      if (allowBusyQueue) warnings.push(msg);
      else blocked.push(`${name}: API cooldown (${snap.cooldownSecLeft}s left) — ${snap.lastReason}`);
      continue;
    }
    if (snap.effectivePct >= apiLimitsConfig.hardStopPct || snap.calls1h >= apiLimitsConfig.hourlyCallCap) {
      const msg = `${name}: API usage ${snap.effectivePct}% (${snap.calls1h}/${snap.hourlyCallCap} calls/hr) reached limit`;
      if (allowBusyQueue && snap.calls1h < apiLimitsConfig.hourlyCallCap) warnings.push(`${msg} — parked until reset`);
      else blocked.push(msg);
      continue;
    }
    if (snap.effectivePct >= apiLimitsConfig.softWarnPct || (snap.calls1h + estimatedCalls) >= apiLimitsConfig.hourlyCallCap) {
      warnings.push(`${name}: ${snap.effectivePct}% used (${snap.calls1h}/${snap.hourlyCallCap} calls/hr)`);
    }
  }
  return { ok: blocked.length === 0, blocked, warnings };
}

async function sleepWithStop(ms, shouldStop = () => false) {
  const step = 500;
  let left = ms;
  while (left > 0) {
    if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
    const chunk = Math.min(step, left);
    await new Promise(r => setTimeout(r, chunk));
    left -= chunk;
  }
}

/**
 * Enforces API call cap & Meta rate-limit cooldown BEFORE executing an API request.
 * When failFastOnCooldown is true (e.g. read/scan operations), throws immediately
 * with account + cooldown details so other accounts can finish without waiting.
 */
async function waitForApiGate(acctName, shouldStop = () => false, { failFastOnCooldown = false } = {}) {
  const key = String(acctName || 'GLOBAL').toUpperCase();
  if (key === 'GLOBAL') return;

  while (true) {
    if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
    const snap = getAccountApiSnapshot(key);

    // Check if account is at hard limit, already in cooldown, or waiting to reset down to resumeAtPct (default 50%)
    if (snap.inCooldown || (snap.waitingReset && snap.effectivePct > apiLimitsConfig.resumeAtPct) || snap.effectivePct >= apiLimitsConfig.hardStopPct || snap.calls1h >= apiLimitsConfig.hourlyCallCap) {
      if (!snap.inCooldown && !snap.waitingReset) {
        const why = snap.calls1h >= apiLimitsConfig.hourlyCallCap
          ? `Hourly cap reached (${snap.calls1h}/${apiLimitsConfig.hourlyCallCap})`
          : `API usage ${snap.effectivePct}% >= ${apiLimitsConfig.hardStopPct}%`;
        triggerAccountCooldown(key, why, apiLimitsConfig.cooldownMinutes);
      }
      const updated = getAccountApiSnapshot(key);
      if (failFastOnCooldown || apiLimitsConfig.cooldownMode === 'hard_stop' || queueParkAccounts.has(key)) {
        const err = new Error(`API_LIMIT_REACHED [${key}]: ${updated.lastReason || 'Usage limit reached'} (${updated.effectivePct}% → target ≤ ${apiLimitsConfig.resumeAtPct}%).`);
        err.isApiLimit = true;
        err.account = key;
        err.cooldownSecLeft = updated.cooldownSecLeft || 30;
        err.reason = updated.lastReason || `API usage ${updated.effectivePct}%`;
        throw err;
      }
      // Auto-pause and probe live Meta headers: if cooldownUntil already expired, probe immediately before sleeping
      const targetPct = apiLimitsConfig.resumeAtPct || 50;
      if (!updated.cooldownUntil || updated.cooldownUntil <= Date.now()) {
        const immediateProbe = await probeAccountMetaUsage(key);
        if (immediateProbe.effectivePct <= targetPct && !immediateProbe.inCooldown) {
          const stObj = ensureAcctStat(key);
          stObj.waitingReset = false;
          stObj.cooldownUntil = 0;
          stObj.lastReason = '';
          statsDirty = true;
          scheduleStatusBroadcast();
          broadcastFn('log', { type: 'success', msg: `✅ [${key}] API reset to ${immediateProbe.effectivePct}% (≤ ${targetPct}%) — auto-resuming!` });
          continue;
        }
      }
      const waitMs = Math.min(Math.max(20000, (updated.cooldownSecLeft || 30) * 1000), 45000);
      broadcastFn('log', { type: 'warn', msg: `⏳ [${key}] API at ${updated.effectivePct}% — waiting to reset down to ≤ ${apiLimitsConfig.resumeAtPct}% (rechecking in ${Math.ceil(waitMs / 1000)}s)...` });
      await sleepWithStop(waitMs, shouldStop);
      const probed = await probeAccountMetaUsage(key);
      if (probed.effectivePct <= targetPct && !probed.inCooldown) {
        const stObj = ensureAcctStat(key);
        stObj.waitingReset = false;
        stObj.cooldownUntil = 0;
        stObj.lastReason = '';
        statsDirty = true;
        scheduleStatusBroadcast();
        broadcastFn('log', { type: 'success', msg: `✅ [${key}] API reset to ${probed.effectivePct}% (≤ ${targetPct}%) — auto-resuming!` });
      }
      continue;
    }

    // Soft warning zone: gentle pacing delay
    if (snap.effectivePct >= apiLimitsConfig.softWarnPct && apiLimitsConfig.throttleDelayMs > 0) {
      await sleepWithStop(apiLimitsConfig.throttleDelayMs, shouldStop);
    }
    break;
  }
}

function recordApiCall(acctName, headers, errInfo = null) {
  const key = String(acctName || 'GLOBAL').toUpperCase();
  if (key === 'GLOBAL') return;
  const st = loadStore();
  const acct = st.accounts[key];
  const s = ensureAcctStat(key);
  const now = Date.now();

  s.callsToday += 1;
  s.timestamps.push(now);
  s.lastCallAt = new Date(now).toISOString();

  const usage = parseMetaUsageHeaders(headers, acct ? acct.id : '');
  if (usage.bucPct > 0) s.bucPct = usage.bucPct;
  if (usage.acctUtilPct > 0) s.acctUtilPct = usage.acctUtilPct;
  if (usage.appPct > 0) s.appPct = usage.appPct;
  s.metaPct = Math.max(s.bucPct, s.acctUtilPct, s.appPct);

  // If shared token (e.g. MA1 & MA4), mirror app/BUC pct to sibling account sharing the token
  if (usage.appPct > 0 || usage.bucPct > 0) {
    for (const sib of getSharedTokenAccounts(key)) {
      if (sib !== key) {
        const ss = ensureAcctStat(sib);
        if (usage.appPct > 0) ss.appPct = usage.appPct;
        if (usage.bucPct > 0) ss.bucPct = usage.bucPct;
        ss.metaPct = Math.max(ss.bucPct, ss.acctUtilPct, ss.appPct);
      }
    }
  }

  if (usage.regainMin > 0) {
    triggerAccountCooldown(key, `Meta requested ${usage.regainMin}m cooldown`, usage.regainMin);
  }

  if (errInfo) {
    s.lastError = String(errInfo.message || '');
    if (isStrictRateLimitCode(errInfo.code, errInfo.message, errInfo.httpCode)) {
      triggerAccountCooldown(key, `Meta rate limit [${errInfo.code || errInfo.httpCode}]`, apiLimitsConfig.cooldownMinutes);
    }
  }

  statsDirty = true;
  scheduleStatusBroadcast();
}

// Big requests (e.g. 1,000+ pin codes) go through https with a large header limit:
// Meta repeats long error text in a response header, which Node's fetch rejects as "fetch failed".
const BIG_REQUEST_BYTES = 6000;
function bigRequest(url, opts) {
  const https = require('https');
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const body = opts.body || '';
    const req = https.request({
      host: u.hostname,
      path: u.pathname + u.search,
      method: opts.method || 'GET',
      maxHeaderSize: 4 * 1024 * 1024,
      timeout: 90000,
      headers: { ...(opts.headers || {}), ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}) }
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (k === 'www-authenticate') continue; // carries the same long error text as the body
          try { headers.set(k, Array.isArray(v) ? v.join(', ') : String(v)); } catch { }
        }
        resolve({ status: res.statusCode, headers, text: async () => text });
      });
    });
    req.on('timeout', () => req.destroy(new Error('Meta request timed out')));
    req.on('error', reject);
    req.end(body || undefined);
  });
}

/**
 * Central Graph API caller with automatic counting, header inspection, cooldown gate, and retry.
 */
async function callMeta({
  accountName = '',
  pathOrUrl,
  method = 'GET',
  bodyObj = null,
  token = '',
  retries = 2,
  shouldStop = () => false,
  throwOnError = false,
  failFastOnCooldown = false,
  entityType = '',
  entityId = '',
  rollback = false
}) {
  const isFull = String(pathOrUrl).startsWith('http');
  const baseUrl = isFull ? String(pathOrUrl) : `https://graph.facebook.com/${API_VERSION}${pathOrUrl}`;
  const hasAccessToken = /[?&]access_token=/i.test(baseUrl);
  const sep = baseUrl.includes('?') ? '&' : '?';
  const rawUrl = (token && !hasAccessToken)
    ? `${baseUrl}${sep}access_token=${encodeURIComponent(token)}`
    : baseUrl;
  const url = rawUrl.replace(/\{/g, '%7B').replace(/\}/g, '%7D').replace(/\[/g, '%5B').replace(/\]/g, '%5D').replace(/"/g, '%22');

  const acctKey = accountName ? String(accountName).toUpperCase() : resolveAccountByTokenOrId(token, url);

  let waitMs = 2000;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
    await waitForApiGate(acctKey, shouldStop, { failFastOnCooldown });

    const opts = { method, signal: AbortSignal.timeout(45000) };
    let reqUrl = url;
    if (bodyObj) {
      const form = new URLSearchParams();
      for (const [k, v] of Object.entries(bodyObj)) {
        if (v !== undefined && v !== null) form.append(k, String(v));
      }
      opts.headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
      opts.body = form.toString();
    } else if (String(method).toUpperCase() === 'GET' && url.length > BIG_REQUEST_BYTES) {
      // Too long for a URL: send the same read as POST with method=GET (Graph API supports this)
      const q = url.indexOf('?');
      const form = new URLSearchParams(url.slice(q + 1));
      form.set('method', 'GET');
      reqUrl = url.slice(0, q);
      opts.method = 'POST';
      opts.headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
      opts.body = form.toString();
    }

    try {
      const big = reqUrl.length + (opts.body ? opts.body.length : 0) > BIG_REQUEST_BYTES;
      const res = big ? await bigRequest(reqUrl, opts) : await fetch(reqUrl, opts);
      const txt = await res.text();
      let parsed;
      try {
        parsed = JSON.parse(txt);
      } catch {
        parsed = { error: { message: summarizeMetaBodyError(txt, res.status), code: res.status } };
      }

      if (parsed && parsed.error) {
        const errCode = parsed.error.code;
        const errMsg = parsed.error.error_user_msg
          ? `${parsed.error.error_user_title ? parsed.error.error_user_title + ': ' : ''}${parsed.error.error_user_msg}`
          : (parsed.error.message || `HTTP ${res.status}`);
        recordApiCall(acctKey, res.headers, { code: errCode, message: errMsg, httpCode: res.status });

        if (isRateLimitError(errCode, errMsg, res.status) && attempt < retries) {
          const queuePark = queueParkAccounts.has(acctKey) && isStrictRateLimitCode(errCode, errMsg, res.status);
          if (queuePark && !getAccountApiSnapshot(acctKey).inCooldown) triggerAccountCooldown(acctKey, errMsg.slice(0, 120), apiLimitsConfig.cooldownMinutes);
          if (failFastOnCooldown || queuePark || (apiLimitsConfig.cooldownMode === 'hard_stop' && isStrictRateLimitCode(errCode, errMsg, res.status))) {
            const snap = getAccountApiSnapshot(acctKey);
            const e = new Error(`[${errCode || res.status}] ${errMsg}`);
            e.isApiLimit = isStrictRateLimitCode(errCode, errMsg, res.status);
            e.account = acctKey;
            e.cooldownSecLeft = snap.cooldownSecLeft || (apiLimitsConfig.cooldownMinutes * 60);
            e.reason = snap.lastReason || errMsg;
            if (throwOnError || failFastOnCooldown || queuePark) throw e;
            return parsed;
          }
          await sleepWithStop(waitMs, shouldStop);
          waitMs = Math.min(waitMs * 2, 25000);
          continue;
        }
        if (throwOnError) {
          throw new Error(`[${errCode || res.status}${parsed.error.error_subcode ? '/' + parsed.error.error_subcode : ''}] ${errMsg}`);
        }
        return parsed;
      }

      if (res.status >= 400) {
        recordApiCall(acctKey, res.headers, { code: res.status, message: txt.slice(0, 180), httpCode: res.status });
        if (isRateLimitError(res.status, txt, res.status) && attempt < retries) {
          await sleepWithStop(waitMs, shouldStop);
          waitMs = Math.min(waitMs * 2, 25000);
          continue;
        }
        if (throwOnError) throw new Error(`HTTP ${res.status}: ${txt.slice(0, 180)}`);
        return parsed;
      }

      recordApiCall(acctKey, res.headers, null);
      if (metaMutationHook) {
        try {
          metaMutationHook({ account: acctKey, pathOrUrl: endpointPath, method: 'POST', bodyObj: null, res: parsed, entityType: '', entityId: '', rollback: false });
        } catch {}
      }
      return parsed;
    } catch (err) {
      const em = err.message || String(err);
      if (err.isApiLimit || em.startsWith('STOPPED:') || em.startsWith('API_LIMIT_REACHED')) throw err;
      if (attempt < retries && isRateLimitError(0, em, 0)) {
        await sleepWithStop(waitMs, shouldStop);
        waitMs = Math.min(waitMs * 2, 25000);
        continue;
      }
      if (throwOnError) throw err;
      return { error: { message: em } };
    }
  }
}

async function uploadMultipart({ accountName = '', endpointPath, token, fieldName, buffer, fileName, mimeType, retries = 3, shouldStop = () => false }) {
  const acctKey = accountName ? String(accountName).toUpperCase() : resolveAccountByTokenOrId(token, endpointPath);
  const url = `https://graph.facebook.com/${API_VERSION}${endpointPath}?access_token=${encodeURIComponent(token)}`;

  let waitMs = 1500;
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
    await waitForApiGate(acctKey, shouldStop);

    const form = new FormData();
    const blob = new Blob([buffer], { type: mimeType || 'application/octet-stream' });
    form.append(fieldName, blob, fileName);

    try {
      const res = await fetch(url, { method: 'POST', body: form, signal: AbortSignal.timeout(120000) });
      const txt = await res.text();
      let parsed;
      try {
        parsed = JSON.parse(txt);
      } catch {
        parsed = { error: { message: summarizeMetaBodyError(txt, res.status), code: res.status } };
      }

      if (parsed && parsed.error) {
        const errCode = parsed.error.code || res.status;
        const errMsg = parsed.error.error_user_msg
          ? `${parsed.error.error_user_title ? parsed.error.error_user_title + ': ' : ''}${parsed.error.error_user_msg}`
          : (parsed.error.message || summarizeMetaBodyError(txt, res.status));
        recordApiCall(acctKey, res.headers, { code: errCode, message: errMsg, httpCode: res.status });
        if (attempt < retries && isRateLimitError(errCode, errMsg, res.status)) {
          await sleepWithStop(waitMs, shouldStop);
          waitMs = Math.min(waitMs * 2, 20000);
          continue;
        }
        return parsed;
      }

      if (res.status >= 400) {
        const errMsg = summarizeMetaBodyError(txt, res.status);
        recordApiCall(acctKey, res.headers, { code: res.status, message: errMsg, httpCode: res.status });
        if (attempt < retries && isRateLimitError(res.status, errMsg, res.status)) {
          await sleepWithStop(waitMs, shouldStop);
          waitMs = Math.min(waitMs * 2, 20000);
          continue;
        }
        return { error: { message: errMsg, code: res.status } };
      }

      recordApiCall(acctKey, res.headers, null);
      if (metaMutationHook) {
        try {
          metaMutationHook({ account: acctKey, pathOrUrl: endpointPath, method: 'POST', bodyObj: null, res: parsed, entityType: '', entityId: '', rollback: false });
        } catch {}
      }
      return parsed;
    } catch (err) {
      const em = err.message || String(err);
      if (err.isApiLimit || em.startsWith('STOPPED:') || em.startsWith('API_LIMIT_REACHED')) throw err;
      if (attempt < retries && isRateLimitError(0, em, 0)) {
        await sleepWithStop(waitMs, shouldStop);
        waitMs = Math.min(waitMs * 2, 20000);
        continue;
      }
      return { error: { message: em } };
    }
  }
}

/**
 * Runs work across multiple accounts in bounded parallel (default 3 lanes),
 * while automatically serializing accounts that share the exact same Meta token (e.g. MA1 & MA4).
 */
async function mapAccountsBounded(accounts, workerFn, concurrency = 6) {
  const list = Array.isArray(accounts) ? accounts : [];
  if (!list.length) return [];

  // Group into token lanes so shared-token accounts never race against each other
  const laneMap = new Map();
  list.forEach((acct, idx) => {
    const tokKey = acct.token || `no_tok_${acct.name || idx}`;
    if (!laneMap.has(tokKey)) laneMap.set(tokKey, []);
    laneMap.get(tokKey).push({ acct, idx });
  });

  const lanes = Array.from(laneMap.values());
  const results = new Array(list.length);
  let nextLane = 0;

  const runnerCount = Math.min(Math.max(1, concurrency), lanes.length);
  await Promise.all(Array.from({ length: runnerCount }, async () => {
    while (true) {
      const i = nextLane++;
      if (i >= lanes.length) break;
      const lane = lanes[i];
      for (const item of lane) {
        results[item.idx] = await workerFn(item.acct, item.idx);
      }
    }
  }));

  return results;
}

// ── Account queue with "park and come back" ─────────────────────────────────────────────
// Runs accounts one at a time in a fixed order. Only the account being worked on is locked.
// If the account hits its API limit, or another job has it locked, it is PARKED: the queue
// moves on to the next account and comes back to the parked one once its cooldown is over
// (earlier accounts in the order are always tried first). Items already done are not redone.
const queueParkAccounts = new Set(); // accounts whose API-limit waits should fail fast (so the queue can park them)
const QUEUE_ORDER = ['MA1', 'MA2', 'MA3', 'MA4', 'FA1', 'FA2', 'FA3', 'FA5'];

function isApiLimitError(err) {
  const m = String((err && err.message) || err || '');
  return !!(err && err.isApiLimit) || /API_LIMIT_REACHED|request limit reached|too many calls|\(#(4|17|32|613|80004)\)|\[(2446079|1487742)\]/i.test(m);
}

async function runAccountQueue({
  accts = [],
  itemsByAcct = new Map(),
  jobId = '',
  concurrency = 1,
  lockInfo = (acct, n) => ({ holder: 'Team', task: 'Working', detail: `${n} item(s)` }),
  shouldStop = () => false,
  say = () => {},
  onGiveUp = () => {},
  maxBlockedMs = 8 * 60 * 60 * 1000
} = {}, work) {
  const rank = a => { const i = QUEUE_ORDER.indexOf(String(a.name || '').toUpperCase()); return i < 0 ? 99 : i; };
  const queue = accts.slice().sort((a, b) => rank(a) - rank(b)).map(acct => ({
    acct, items: (itemsByAcct.get(acct.name) || []).slice(), retryAt: 0, blockedSince: 0, why: '', rounds: 0, spentMs: 0, inFlight: false
  })).filter(e => e.items.length);
  const total = queue.length;
  const maxSlots = Math.min(Math.max(1, parseInt(concurrency, 10) || 1), Math.max(1, total));
  let lastWaitSay = 0;
  let startedCount = 0;
  const activeTokens = new Set();
  const sleepers = new Set();
  const wakeAll = () => {
    for (const fn of Array.from(sleepers)) { sleepers.delete(fn); try { fn(); } catch {} }
  };
  const sleepWakeable = (ms) => new Promise(resolve => {
    let done = false;
    const finish = () => { if (done) return; done = true; clearTimeout(t); clearInterval(iv); sleepers.delete(finish); resolve(); };
    sleepers.add(finish);
    const t = setTimeout(finish, ms);
    const iv = setInterval(() => { if (shouldStop()) finish(); }, 400);
  });

  // Live queue status for the UI panel: one row per account
  const firstLock = queue.length ? lockInfo(queue[0].acct, queue[0].items.length) : {};
  const qStatus = {
    jobId,
    task: firstLock.task || 'Queue',
    holder: firstLock.holder || '',
    startedAt: Date.now(),
    finished: false,
    finishedAt: 0,
    resumeAtPct: apiLimitsConfig.resumeAtPct,
    accounts: queue.map(e => ({ name: e.acct.name, total: e.items.length, done: 0, state: 'queued', note: '', retryAt: 0, apiPct: getAccountApiSnapshot(e.acct.name).effectivePct }))
  };
  const qRow = name => qStatus.accounts.find(r => r.name === name);
  const emitQ = () => {
    const snap = {
      ...qStatus,
      resumeAtPct: apiLimitsConfig.resumeAtPct,
      accounts: qStatus.accounts.map(r => ({ ...r, apiPct: getAccountApiSnapshot(r.name).effectivePct }))
    };
    if (jobId) activeQueueSnapshots.set(jobId, snap);
    try { broadcastFn('queue_status', snap); } catch {}
  };
  const setQ = (name, patch) => { const r = qRow(name); if (r) Object.assign(r, patch); emitQ(); };
  emitQ();

  let fatalErr = null;
  const pickNextEntry = async () => {
    const now = Date.now();
    const targetPct = apiLimitsConfig.resumeAtPct || 50;
    for (const e of queue) {
      if (e.inFlight) continue;
      if (e.acct.token && activeTokens.has(e.acct.token)) continue; // shared token (e.g. MA1 & MA4) waits cleanly
      if (e.retryAt > now) continue;
      let cool = getAccountApiSnapshot(e.acct.name);
      if (cool.waitingReset && now >= (cool.cooldownUntil || 0)) {
        cool = await probeAccountMetaUsage(e.acct.name);
      }
      if (cool.inCooldown || (cool.waitingReset && cool.effectivePct > targetPct)) {
        e.retryAt = now + 30000;
        e.why = `API ${cool.effectivePct}% (waiting ≤ ${targetPct}%)`;
        e.blockedSince = e.blockedSince || now;
        const r = qRow(e.acct.name);
        if (r && (r.state !== 'parked' || r.note !== e.why)) setQ(e.acct.name, { state: 'parked', note: e.why, retryAt: e.retryAt, apiPct: cool.effectivePct });
        continue;
      }
      const lk = getActiveLock(e.acct.name);
      if (lk && lk.jobId !== jobId) {
        e.retryAt = now + 2500; e.why = `busy with ${lk.holder} (${lk.task})`; e.blockedSince = e.blockedSince || now;
        const r = qRow(e.acct.name);
        if (r && (r.state !== 'waiting' || r.note !== e.why)) setQ(e.acct.name, { state: 'waiting', note: e.why, retryAt: 0 });
        continue;
      }
      const acq = acquireAccountLock(e.acct.name, { ...lockInfo(e.acct, e.items.length), jobId });
      if (!acq.ok) {
        e.retryAt = now + 2500; e.why = 'busy'; e.blockedSince = e.blockedSince || now;
        continue;
      }
      e.inFlight = true;
      e.blockedSince = 0;
      e.why = '';
      if (e.acct.token) activeTokens.add(e.acct.token);
      return e;
    }
    return null;
  };

  try {
    await Promise.all(Array.from({ length: maxSlots }, async () => {
      while (queue.length && !fatalErr) {
        if (shouldStop()) break;
        const entry = await pickNextEntry();
        if (!entry) {
          const now = Date.now();
          for (const e of queue.slice()) {
            if (e.inFlight) continue;
            if (e.blockedSince && now - e.blockedSince > maxBlockedMs) {
              queue.splice(queue.indexOf(e), 1);
              const reason = `${e.acct.name} still ${e.why || 'blocked'} after ${Math.round(maxBlockedMs / 60000)} min — gave up on ${e.items.length} item(s).`;
              say(`✗ ${reason}`);
              setQ(e.acct.name, { state: 'gaveup', note: reason, retryAt: 0 });
              try { onGiveUp(e.acct, e.items, reason); } catch {}
              wakeAll();
            }
          }
          if (!queue.length || queue.every(e => e.inFlight)) break;
          if (now - lastWaitSay > 30000 && !queue.some(e => e.inFlight)) {
            lastWaitSay = now;
            say(`⏸ Waiting — ${queue.map(e => `${e.acct.name}: ${e.why || 'queued'}${e.retryAt > now ? ` (retry in ${Math.ceil((e.retryAt - now) / 1000)}s)` : ''}`).join(' · ')}`);
          }
          await sleepWakeable(2500);
          continue;
        }

        const acct = entry.acct;
        const othersWaiting = queue.length > 1;
        const done = new Set();
        let parked = false;
        const ctx = {
          shouldPark: () => {
            if (parked) return true;
            if (othersWaiting && getAccountApiSnapshot(acct.name).inCooldown) parked = true;
            return parked;
          },
          parkOnLimitError: err => {
            if (!othersWaiting || !isApiLimitError(err)) return false;
            parked = true;
            return true;
          },
          markDone: item => {
            if (done.has(item)) return;
            done.add(item);
            const r = qRow(acct.name);
            if (r) { r.done++; emitQ(); }
          },
          round: entry.rounds + 1
        };
        if (othersWaiting) queueParkAccounts.add(acct.name);
        setQ(acct.name, { state: 'working', note: entry.rounds ? 'back again' : '', retryAt: 0 });
        if (!entry.rounds) startedCount++;
        const rest = queue.filter(e => e !== entry).map(e => e.acct.name);
        say(`▶ ${acct.name}${entry.rounds ? ` (back again — ${entry.items.length} left)` : ` (${startedCount}/${total})`}${rest.length ? ` · queued: ${rest.join(', ')}` : ''}`);
        const t0 = Date.now();
        let stopErr = null;
        let runErr = null;
        try {
          await work(acct, entry.items, ctx);
        } catch (e) {
          if (String((e && e.message) || '').startsWith('STOPPED')) stopErr = e;
          else if (!ctx.parkOnLimitError(e)) runErr = e;
        } finally {
          queueParkAccounts.delete(acct.name);
          releaseAccountLock(acct.name, jobId);
          if (acct.token) activeTokens.delete(acct.token);
          entry.inFlight = false;
        }
        entry.rounds++;
        entry.spentMs += Date.now() - t0;
        if (stopErr) { fatalErr = stopErr; wakeAll(); break; }
        if (runErr) { fatalErr = runErr; wakeAll(); break; }

        const remaining = entry.items.filter(i => !done.has(i));
        if (remaining.length && parked && !shouldStop()) {
          const stObj = ensureAcctStat(acct.name);
          stObj.waitingReset = true;
          const snap = getAccountApiSnapshot(acct.name);
          const targetPct = apiLimitsConfig.resumeAtPct || 50;
          const waitSec = Math.max(30, snap.cooldownSecLeft || 30);
          entry.items = remaining;
          entry.retryAt = Date.now() + waitSec * 1000;
          entry.why = `API ${snap.effectivePct}% (waiting ≤ ${targetPct}%)`;
          entry.blockedSince = Date.now();
          setQ(acct.name, { state: 'parked', note: entry.why, retryAt: entry.retryAt, apiPct: snap.effectivePct });
          const next = queue.filter(e => e !== entry && !e.inFlight).map(e => e.acct.name);
          say(`⏸ ${acct.name} API ${snap.effectivePct}% — parked with ${remaining.length} left until ≤ ${targetPct}% (check in ${waitSec}s)${next.length ? ` · doing ${next[0]} meanwhile` : ''}`);
          wakeAll();
          continue;
        }
        const qIdx = queue.indexOf(entry);
        if (qIdx >= 0) queue.splice(qIdx, 1);
        setQ(acct.name, { state: 'done', note: `${Math.round(entry.spentMs / 1000)}s`, retryAt: 0 });
        say(`✓ ${acct.name} done in ${Math.round(entry.spentMs / 1000)}s${entry.rounds > 1 ? ` (${entry.rounds} rounds)` : ''}`);
        wakeAll();
      }
    }));
    if (fatalErr) throw fatalErr;
  } finally {
    qStatus.finished = true;
    qStatus.finishedAt = Date.now();
    for (const r of qStatus.accounts) {
      if (r.state !== 'done' && r.state !== 'gaveup') { r.state = r.done >= r.total ? 'done' : 'stopped'; r.retryAt = 0; }
    }
    emitQ();
  }
}

module.exports = {
  runAccountQueue,
  isApiLimitError,
  DEFAULT_API_LIMITS,
  setGatewayBroadcaster,
  setMetaMutationHook,
  getApiLimitsConfig,
  updateApiLimitsConfig,
  getAccountApiSnapshot,
  probeAccountMetaUsage,
  getQueuesSnapshot,
  resetAccountCooldown,
  triggerAccountCooldown,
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
  isJobStopped,
  callMeta,
  uploadMultipart,
  mapAccountsBounded
};
