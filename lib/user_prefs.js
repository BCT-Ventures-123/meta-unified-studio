'use strict';

const fs = require('fs');
const path = require('path');
const { DATA_DIR, ensureDirs, atomicWriteJson } = require('./store');

const USER_PREFS_PATH = path.join(DATA_DIR, 'user-prefs.json');

const ALLOWED_KEYS = new Set([
  'activeMode',
  'theme',
  'mobileView',
  'queuePanelCollapsed',
  'queueScope',
  'workDockOpen',
  'workDockPos',
  'builderProduct',
  'builderAccount',
  'panelDatePreset',
  'panelDateSince',
  'panelDateUntil',
  'panelMode',
  'panelAccountFilter',
  'panelIncludePaused',
  'panelSheetUrl',
  'topAdsSubTab',
  'topAdsLever',
  'topAdsAccountFilter',
  'topAdsProductFilter',
  'topAdsOfferFilter',
  'topAdsLangFilter',
  'topAdsMainStateFilter',
  'topAdsMaxCpt',
  'topAdsDateFrom',
  'topAdsDateTo',
  'anaAccountFilter',
  'anaMinDays',
  'anaTargetCpt',
  'anaStateFilter',
  'ageDatePreset',
  'ageIncludePaused',
  'ageAcctFilter',
  'ageCohortDays',
  'ageCohortWindow',
  'ageCohortEntity',
  'ageCohortMetric'
]);

function normalizeUserKey(username) {
  return String(username || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_');
}

function loadAllUserPrefs() {
  ensureDirs();
  if (!fs.existsSync(USER_PREFS_PATH)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(USER_PREFS_PATH, 'utf8'));
    return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
  } catch {
    return {};
  }
}

function getUserPrefs(username) {
  const key = normalizeUserKey(username);
  if (!key) return {};
  const all = loadAllUserPrefs();
  const row = all[key];
  return (row && typeof row === 'object' && !Array.isArray(row)) ? { ...row } : {};
}

function saveUserPrefs(username, patch = {}) {
  const key = normalizeUserKey(username);
  if (!key) return {};
  const all = loadAllUserPrefs();
  const cur = (all[key] && typeof all[key] === 'object' && !Array.isArray(all[key])) ? all[key] : {};
  const next = { ...cur };
  for (const [k, v] of Object.entries(patch || {})) {
    if (!ALLOWED_KEYS.has(k)) continue;
    if (v === undefined) continue;
    next[k] = v;
  }
  next.updatedAt = new Date().toISOString();
  all[key] = next;
  atomicWriteJson(USER_PREFS_PATH, all);
  return { ...next };
}

module.exports = {
  USER_PREFS_PATH,
  ALLOWED_KEYS,
  normalizeUserKey,
  getUserPrefs,
  saveUserPrefs
};
