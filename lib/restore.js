'use strict';

/**
 * Restore / import that understands every export format the studio has produced:
 *  1. Full backup            { store, rules, users }            (Settings → Download Backup)
 *  2. Railway / .env JSON    { META_ACCOUNTS_JSON, CUSTOM_LOCATIONS_JSON, ... }  (values are JSON strings)
 *  3. Wrapped env export     { railwayEnv: { ...same as 2 } }
 *  4. Older bare store       { accounts, locations, ... }
 * Locations and IG presets are MERGED by name (newer wins), so nothing saved on either side is lost.
 */
const { loadStore, saveStore } = require('./store');
const { makeLocationSlug } = require('./presets');

function parseMaybeJson(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'object') return v;
  try { return JSON.parse(String(v)); } catch { return null; }
}

function normalizeLocation(l) {
  if (!l || typeof l !== 'object') return null;
  const name = String(l.name || l.label || l.title || '').trim();
  if (!name) return null;
  let placesText = l.placesText != null ? l.placesText : (l.places != null ? l.places : (l.expanded || ''));
  if (Array.isArray(placesText)) placesText = placesText.map(x => String(x || '').trim()).filter(Boolean).join(', ');
  let geoItems = Array.isArray(l.geoItems) ? l.geoItems.filter(g => g && g.key)
    : (Array.isArray(l.geo) ? l.geo.filter(g => g && g.key) : []);
  // compact env form: "pins": "600003,600005,..." (keeps big pin-code locations small)
  const pinItems = list => String(Array.isArray(list) ? list.join(',') : (list || ''))
    .split(/[^0-9]+/).filter(p => /^[1-9]\d{5}$/.test(p)).map(p => ({ key: `IN:${p}`, name: p, type: 'zip', country_code: 'IN' }));
  if (!geoItems.length && l.pins) geoItems = pinItems(l.pins);
  const excludeFromPins = l.excludePins ? pinItems(l.excludePins) : [];
  const { pins, excludePins, ...rest } = l;
  return {
    ...rest,
    id: String(l.id || `${makeLocationSlug(name)}_${Date.now().toString(36)}`),
    name,
    kind: String(l.kind || (geoItems.length === 1 ? geoItems[0].type : 'cluster') || 'cluster'),
    placesText: String(placesText || geoItems.map(g => g.name).filter(Boolean).join(', ') || name),
    radiusKm: Math.max(17, Math.min(80, parseInt(l.radiusKm || l.radius, 10) || 40)),
    geoItems,
    excludeGeoItems: [...(Array.isArray(l.excludeGeoItems) ? l.excludeGeoItems.filter(g => g && g.key) : []), ...excludeFromPins],
    builtIn: !!l.builtIn
  };
}

function ts(l) {
  const t = Date.parse(l && l.updatedAt);
  return Number.isNaN(t) ? 0 : t;
}

/** Merge two location lists by name. Incoming wins unless the existing one is newer. */
function mergeLocations(current, incoming) {
  const out = (current || []).map(normalizeLocation).filter(Boolean);
  const idx = new Map(out.map((l, i) => [l.name.toLowerCase(), i]));
  const stats = { added: 0, updated: 0, unchanged: 0 };
  for (const raw of incoming || []) {
    const inc = normalizeLocation(raw);
    if (!inc) continue;
    const key = inc.name.toLowerCase();
    if (!idx.has(key)) {
      out.push(inc);
      idx.set(key, out.length - 1);
      stats.added++;
      continue;
    }
    const cur = out[idx.get(key)];
    const same = JSON.stringify(cur.geoItems) === JSON.stringify(inc.geoItems)
      && cur.placesText === inc.placesText && cur.radiusKm === inc.radiusKm;
    if (same) { stats.unchanged++; continue; }
    if (ts(cur) > ts(inc)) { stats.unchanged++; continue; }
    out[idx.get(key)] = { ...inc, id: cur.id, builtIn: cur.builtIn && inc.builtIn };
    stats.updated++;
  }
  return { locations: out, stats };
}

function mergeByName(current, incoming, keyFn) {
  const out = Array.isArray(current) ? current.slice() : [];
  const seen = new Map(out.map((x, i) => [keyFn(x), i]));
  let added = 0;
  let updated = 0;
  for (const x of incoming || []) {
    if (!x) continue;
    const k = keyFn(x);
    if (!k) continue;
    if (seen.has(k)) { out[seen.get(k)] = { ...out[seen.get(k)], ...x }; updated++; }
    else { out.push(x); seen.set(k, out.length - 1); added++; }
  }
  return { list: out, added, updated };
}

/** CUSTOM_LOCATIONS_JSON plus CUSTOM_LOCATIONS_JSON_2 … _9 (one env variable must stay under 128 KB on Linux hosts). */
function envLocationList(env) {
  const out = [];
  for (const k of ['CUSTOM_LOCATIONS_JSON', ...[2, 3, 4, 5, 6, 7, 8, 9].map(n => `CUSTOM_LOCATIONS_JSON_${n}`)]) {
    const v = parseMaybeJson(env && env[k]);
    if (Array.isArray(v)) out.push(...v);
  }
  return out;
}

/** Turn any supported file into { store?, rules?, users?, format } */
function detectFormat(body) {
  if (!body || typeof body !== 'object') throw new Error('File is empty or not JSON.');
  if (body.store || body.rules || body.users) {
    return { format: 'Full backup', store: body.store || null, rules: body.rules || null, users: body.users || null };
  }
  const env = body.railwayEnv && typeof body.railwayEnv === 'object' ? body.railwayEnv : body;
  const envKeys = ['META_ACCOUNTS_JSON', 'CUSTOM_LOCATIONS_JSON', 'CUSTOM_IG_PRESETS_JSON', 'RULES_CONFIG_JSON', 'USERS_BOOTSTRAP_JSON', 'KNOWN_ACCOUNT_PIXELS_JSON', 'DEFAULT_AD_COPIES_JSON'];
  if (envKeys.some(k => k in env) || 'CUSTOM_LOCATIONS_JSON_2' in env) {
    const store = {};
    const accounts = parseMaybeJson(env.META_ACCOUNTS_JSON);
    if (accounts && typeof accounts === 'object') store.accounts = accounts;
    const locs = envLocationList(env);
    if (locs.length) store.locations = locs;
    const igs = parseMaybeJson(env.CUSTOM_IG_PRESETS_JSON);
    if (Array.isArray(igs)) store.igPresets = igs;
    const px = parseMaybeJson(env.KNOWN_ACCOUNT_PIXELS_JSON);
    if (px && typeof px === 'object') store.pixelsByAccount = px;
    const vr = parseMaybeJson(env.VALUE_RULE_CACHE_JSON);
    if (vr && typeof vr === 'object') store.valueRulesByAccount = vr;
    const copies = parseMaybeJson(env.DEFAULT_AD_COPIES_JSON);
    if (copies && typeof copies === 'object') store.adCopies = copies;

    const rules = {};
    const rc = parseMaybeJson(env.RULES_CONFIG_JSON);
    if (rc && typeof rc === 'object') rules.config = rc;
    const hb = parseMaybeJson(env.HOURLY_BUDGET_CONFIG_JSON);
    if (Array.isArray(hb) && hb.length === 24) rules.hourlyBudgetConfig = hb;
    const sc = parseMaybeJson(env.RULES_SCHEDULES_JSON);
    if (sc && typeof sc === 'object') rules.schedules = sc;

    const users = parseMaybeJson(env.USERS_BOOTSTRAP_JSON);
    return {
      format: body.railwayEnv ? 'Railway .env JSON' : '.env JSON',
      store,
      rulesPatch: Object.keys(rules).length ? rules : null,
      users: users && Array.isArray(users.users) ? users : null
    };
  }
  if (body.accounts || body.locations) {
    return { format: 'Older store file', store: body, rules: null, users: null };
  }
  throw new Error('Unrecognised file. Use a Studio backup, a Railway .env JSON, or a .env.json file.');
}

/**
 * Apply an import. `deps` gives the rules/users store functions (kept out of this module to avoid cycles).
 * Returns a human summary of what was loaded.
 */
function applyRestore(body, { loadRulesStore, saveRulesStore, saveUsersStore, clearGeoCache } = {}) {
  const parsed = detectFormat(body);
  const summary = { format: parsed.format, parts: [] };

  if (parsed.store && typeof parsed.store === 'object') {
    const cur = loadStore();
    const inc = parsed.store;
    const isFull = parsed.format === 'Full backup';
    // Full backup restores everything as before; env/older files only patch what they carry
    const next = isFull ? { ...cur, ...inc } : { ...cur };

    if (inc.accounts && typeof inc.accounts === 'object') {
      next.accounts = { ...cur.accounts };
      for (const [k, v] of Object.entries(inc.accounts)) next.accounts[k] = { ...(cur.accounts[k] || {}), ...v };
      summary.parts.push(`${Object.keys(inc.accounts).length} account(s)`);
    }
    for (const key of ['pixelsByAccount', 'valueRulesByAccount', 'adCopies']) {
      if (inc[key] && typeof inc[key] === 'object') next[key] = { ...(cur[key] || {}), ...inc[key] };
    }
    if (Array.isArray(inc.locations)) {
      const m = mergeLocations(cur.locations, inc.locations);
      next.locations = m.locations;
      summary.parts.push(`${inc.locations.length} location(s) — ${m.stats.added} new, ${m.stats.updated} updated, ${m.stats.unchanged} unchanged`);
      summary.locations = m.stats;
    } else {
      next.locations = cur.locations;
    }
    if (Array.isArray(inc.igPresets)) {
      const m = mergeByName(cur.igPresets, inc.igPresets, x => String(x.id || x.name || '').toLowerCase());
      next.igPresets = m.list;
      summary.parts.push(`${inc.igPresets.length} IG preset(s) — ${m.added} new`);
    } else {
      next.igPresets = cur.igPresets;
    }
    saveStore(next);
    if (clearGeoCache) clearGeoCache();
  }

  if (parsed.rules && typeof parsed.rules === 'object' && saveRulesStore) {
    saveRulesStore(parsed.rules);
    summary.parts.push('rules & schedules');
  } else if (parsed.rulesPatch && loadRulesStore && saveRulesStore) {
    const rs = loadRulesStore();
    if (parsed.rulesPatch.config) rs.config = { ...(rs.config || {}), ...parsed.rulesPatch.config };
    if (parsed.rulesPatch.hourlyBudgetConfig) rs.hourlyBudgetConfig = parsed.rulesPatch.hourlyBudgetConfig;
    if (parsed.rulesPatch.schedules) rs.schedules = { ...(rs.schedules || {}), ...parsed.rulesPatch.schedules };
    saveRulesStore(rs);
    summary.parts.push('rules & schedules');
  }

  if (parsed.users && Array.isArray(parsed.users.users) && saveUsersStore) {
    saveUsersStore(parsed.users);
    summary.parts.push(`${parsed.users.users.length} team user(s)`);
  }

  summary.text = `${summary.format}: ${summary.parts.join(', ') || 'nothing to import'}`;
  return summary;
}

/** On startup: add any missing Delhi split presets + CUSTOM_LOCATIONS_JSON locations that the saved store is missing. */
function mergeEnvLocationsOnStartup() {
  const cur = loadStore();
  const names = new Set((cur.locations || []).map(l => String(l.name || '').toLowerCase()));
  const builtInSplits = [
    { name: 'Delhi Main', placesText: 'Delhi', radiusKm: 40, kind: 'cluster', builtIn: true },
    { name: 'Delhi UP', placesText: 'Delhi, Uttar Pradesh', radiusKm: 40, kind: 'cluster', builtIn: true },
    { name: 'Delhi HR', placesText: 'Delhi, Haryana', radiusKm: 40, kind: 'cluster', builtIn: true }
  ];
  const env = envLocationList(process.env);
  const candidates = [...builtInSplits, ...env];
  const missing = candidates.map(normalizeLocation).filter(l => l && !names.has(l.name.toLowerCase()));
  if (!missing.length) return { added: 0 };
  cur.locations = [...(cur.locations || []), ...missing];
  saveStore(cur);
  return { added: missing.length, names: missing.map(l => l.name) };
}

module.exports = { applyRestore, detectFormat, mergeLocations, normalizeLocation, mergeEnvLocationsOnStartup };
