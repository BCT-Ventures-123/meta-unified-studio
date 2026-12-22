'use strict';

const fs = require('fs');
const path = require('path');
const { DATA_DIR, ensureDirs, atomicWriteJson } = require('./store');

// Tier 1: Short-lived temp disk store for downloaded Google Drive files (avoids keeping video Buffers in RAM)
const MEDIA_TEMP_DIR = path.join(DATA_DIR, 'media-cache');
const TIER1_MAX_BYTES = 350 * 1024 * 1024; // 350 MB max disk footprint
const TIER1_TTL_MS = 3 * 3600 * 1000;      // 3 hours

// Tier 2: Evergreen per-account Meta Asset Hash Cache (imageHash or videoId + thumbHash)
const MEDIA_HASH_PATH = path.join(DATA_DIR, 'media-asset-cache.json');
const TIER2_MAX_ENTRIES = 20000;
const TIER2_MAX_BYTES = 5 * 1024 * 1024;   // 5 MB JSON safety ceiling
const TIER2_IDLE_PRUNE_MS = 21 * 24 * 3600 * 1000; // 3 weeks unused eviction when near cap

let hashStoreCache = null;
let flushTimer = null;

function ensureTempDir() {
  ensureDirs();
  if (!fs.existsSync(MEDIA_TEMP_DIR)) fs.mkdirSync(MEDIA_TEMP_DIR, { recursive: true });
}

function safeTempBaseName(fileId) {
  return String(fileId || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
}

function enforceTier1Cap() {
  try {
    ensureTempDir();
    const files = fs.readdirSync(MEDIA_TEMP_DIR);
    const now = Date.now();
    const stats = [];
    let totalBytes = 0;

    for (const f of files) {
      if (!f.endsWith('.bin')) continue;
      const full = path.join(MEDIA_TEMP_DIR, f);
      const st = fs.statSync(full);
      if (now - st.mtimeMs > TIER1_TTL_MS) {
        try { fs.unlinkSync(full); } catch {}
        try { fs.unlinkSync(full.replace(/\.bin$/, '.meta.json')); } catch {}
        continue;
      }
      totalBytes += st.size;
      stats.push({ full, mtimeMs: st.mtimeMs, size: st.size });
    }

    if (totalBytes <= TIER1_MAX_BYTES) return;
    stats.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const entry of stats) {
      if (totalBytes <= TIER1_MAX_BYTES * 0.8) break;
      try { fs.unlinkSync(entry.full); } catch {}
      try { fs.unlinkSync(entry.full.replace(/\.bin$/, '.meta.json')); } catch {}
      totalBytes -= entry.size;
    }
  } catch {}
}

function hasDriveTempFile(fileId) {
  if (!fileId) return false;
  try {
    ensureTempDir();
    const key = safeTempBaseName(fileId);
    const binPath = path.join(MEDIA_TEMP_DIR, `${key}.bin`);
    const metaPath = path.join(MEDIA_TEMP_DIR, `${key}.meta.json`);
    if (!fs.existsSync(binPath) || !fs.existsSync(metaPath)) return false;
    const st = fs.statSync(binPath);
    if (st.size <= 0 || (Date.now() - st.mtimeMs) > TIER1_TTL_MS) return false;
    return true;
  } catch {
    return false;
  }
}

function getDriveTempFile(fileId) {
  if (!fileId) return null;
  try {
    ensureTempDir();
    const key = safeTempBaseName(fileId);
    const binPath = path.join(MEDIA_TEMP_DIR, `${key}.bin`);
    const metaPath = path.join(MEDIA_TEMP_DIR, `${key}.meta.json`);
    if (!fs.existsSync(binPath) || !fs.existsSync(metaPath)) return null;
    const st = fs.statSync(binPath);
    if (Date.now() - st.mtimeMs > TIER1_TTL_MS) {
      try { fs.unlinkSync(binPath); } catch {}
      try { fs.unlinkSync(metaPath); } catch {}
      return null;
    }
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    const buffer = fs.readFileSync(binPath);
    if (!buffer.length) return null;
    const nowSec = new Date();
    try { fs.utimesSync(binPath, nowSec, nowSec); } catch {}
    return { buffer, name: meta.name || 'media', mimeType: meta.mimeType || 'application/octet-stream' };
  } catch {
    return null;
  }
}

function setDriveTempFile(fileId, buffer, name, mimeType) {
  if (!fileId || !buffer || !buffer.length) return;
  if (buffer.length > 180 * 1024 * 1024) return; // Skip storing unusually huge files in Tier 1
  try {
    ensureTempDir();
    const key = safeTempBaseName(fileId);
    const binPath = path.join(MEDIA_TEMP_DIR, `${key}.bin`);
    const metaPath = path.join(MEDIA_TEMP_DIR, `${key}.meta.json`);
    fs.writeFileSync(binPath, buffer);
    fs.writeFileSync(metaPath, JSON.stringify({ name, mimeType, size: buffer.length, savedAt: Date.now() }), 'utf8');
    enforceTier1Cap();
  } catch {}
}

function loadHashStore() {
  ensureDirs();
  if (hashStoreCache) return hashStoreCache;
  if (fs.existsSync(MEDIA_HASH_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(MEDIA_HASH_PATH, 'utf8'));
      if (parsed && parsed.entries && typeof parsed.entries === 'object') {
        hashStoreCache = { version: 1, entries: parsed.entries };
        return hashStoreCache;
      }
    } catch {}
  }
  hashStoreCache = { version: 1, entries: {} };
  return hashStoreCache;
}

function scheduleHashFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    try {
      const hs = loadHashStore();
      pruneHashStoreIfNeeded(hs);
      atomicWriteJson(MEDIA_HASH_PATH, hs);
    } catch {}
  }, 600);
  if (flushTimer.unref) flushTimer.unref();
}

function pruneHashStoreIfNeeded(hs) {
  const keys = Object.keys(hs.entries || {});
  if (keys.length < Math.floor(TIER2_MAX_ENTRIES * 0.9)) {
    // Only check byte ceiling periodically on larger stores
    if (keys.length < 3000) return;
    const estBytes = Buffer.byteLength(JSON.stringify(hs), 'utf8');
    if (estBytes < TIER2_MAX_BYTES * 0.9) return;
  }

  const now = Date.now();
  // Step 1: Evict hashes unused for > 21 days (3 weeks)
  for (const k of Object.keys(hs.entries)) {
    const rec = hs.entries[k];
    const last = (rec && (rec.lastUsedAt || rec.createdAt)) || 0;
    if (now - last > TIER2_IDLE_PRUNE_MS) {
      delete hs.entries[k];
    }
  }

  // Step 2: If still above cap, trim least-recently-used until under 80% ceiling
  let remKeys = Object.keys(hs.entries);
  if (remKeys.length > TIER2_MAX_ENTRIES || Buffer.byteLength(JSON.stringify(hs), 'utf8') > TIER2_MAX_BYTES) {
    remKeys.sort((a, b) => {
      const ta = (hs.entries[a] && (hs.entries[a].lastUsedAt || hs.entries[a].createdAt)) || 0;
      const tb = (hs.entries[b] && (hs.entries[b].lastUsedAt || hs.entries[b].createdAt)) || 0;
      return ta - tb;
    });
    const targetCount = Math.floor(TIER2_MAX_ENTRIES * 0.8);
    for (const k of remKeys) {
      delete hs.entries[k];
      if (Object.keys(hs.entries).length <= targetCount && Buffer.byteLength(JSON.stringify(hs), 'utf8') <= TIER2_MAX_BYTES * 0.8) {
        break;
      }
    }
  }
}

function buildAssetKey(accountName, kind, fileId) {
  return `${String(kind || 'img').toLowerCase()}:${String(accountName || '').trim().toUpperCase()}:${String(fileId || '').trim()}`;
}

function getCachedAccountAsset(accountName, kind, fileId) {
  if (!accountName || !fileId) return null;
  const hs = loadHashStore();
  const key = buildAssetKey(accountName, kind, fileId);
  const rec = hs.entries[key];
  if (!rec) return null;
  rec.lastUsedAt = Date.now();
  scheduleHashFlush();
  return rec;
}

function setCachedAccountAsset(accountName, kind, fileId, payload) {
  if (!accountName || !fileId || !payload) return null;
  const hs = loadHashStore();
  const key = buildAssetKey(accountName, kind, fileId);
  const now = Date.now();
  hs.entries[key] = {
    kind: String(kind),
    account: String(accountName).trim().toUpperCase(),
    fileId: String(fileId),
    ...payload,
    createdAt: (hs.entries[key] && hs.entries[key].createdAt) || now,
    lastUsedAt: now
  };
  scheduleHashFlush();
  return hs.entries[key];
}

function invalidateCachedAccountAsset(accountName, kind, fileId) {
  if (!accountName || !fileId) return false;
  const hs = loadHashStore();
  const key = buildAssetKey(accountName, kind, fileId);
  if (!hs.entries[key]) return false;
  delete hs.entries[key];
  scheduleHashFlush();
  return true;
}

function getMediaCacheStats() {
  ensureTempDir();
  let tier1Files = 0;
  let tier1Bytes = 0;
  try {
    for (const f of fs.readdirSync(MEDIA_TEMP_DIR)) {
      if (!f.endsWith('.bin')) continue;
      tier1Files++;
      tier1Bytes += fs.statSync(path.join(MEDIA_TEMP_DIR, f)).size;
    }
  } catch {}
  const hs = loadHashStore();
  const vals = Object.values(hs.entries || {});
  let tier2Bytes = 0;
  try {
    if (fs.existsSync(MEDIA_HASH_PATH)) tier2Bytes = fs.statSync(MEDIA_HASH_PATH).size;
    else tier2Bytes = Buffer.byteLength(JSON.stringify(hs), 'utf8');
  } catch {}
  return {
    tier1Files,
    tier1Mb: Math.round((tier1Bytes / (1024 * 1024)) * 10) / 10,
    tier1MaxMb: Math.round(TIER1_MAX_BYTES / (1024 * 1024)),
    tier1TtlHours: Math.round(TIER1_TTL_MS / 3600000),
    tier2Total: vals.length,
    tier2Entries: vals.length,
    tier2MaxEntries: TIER2_MAX_ENTRIES,
    tier2Images: vals.filter(v => v.kind === 'img').length,
    tier2Videos: vals.filter(v => v.kind === 'vid').length,
    tier2Kb: Math.round((tier2Bytes / 1024) * 10) / 10,
    tier2IdleDays: Math.round(TIER2_IDLE_PRUNE_MS / (24 * 3600 * 1000)),
    tier2UnusedDays: Math.round(TIER2_IDLE_PRUNE_MS / (24 * 3600 * 1000))
  };
}

function clearAllMediaCaches() {
  const before = getMediaCacheStats();
  ensureTempDir();
  try {
    for (const f of fs.readdirSync(MEDIA_TEMP_DIR)) {
      try { fs.unlinkSync(path.join(MEDIA_TEMP_DIR, f)); } catch {}
    }
  } catch {}
  hashStoreCache = { version: 1, entries: {} };
  try { atomicWriteJson(MEDIA_HASH_PATH, hashStoreCache); } catch {}
  const after = getMediaCacheStats();
  return {
    ...after,
    tempFiles: before.tier1Files || 0,
    assetEntries: before.tier2Total || 0
  };
}

/** All remembered Drive-file → Meta asset links (read-only copy, for the Drive origin index). */
function listCachedAssets() {
  return Object.values(loadHashStore().entries || {});
}

module.exports = {
  listCachedAssets,
  hasDriveTempFile,
  getDriveTempFile,
  setDriveTempFile,
  getCachedAccountAsset,
  setCachedAccountAsset,
  invalidateCachedAccountAsset,
  getMediaCacheStats,
  clearAllMediaCaches
};
