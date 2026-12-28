'use strict';

const {
  API_VERSION,
  DEFAULT_SPONSOR_PAGE,
  DEFAULT_LINK,
  LOCATION_EXPANSIONS,
  IN_REGION_KEYS,
  IN_CITY_KEYS,
  norm,
  alnum,
  canonLang,
  META_LOCALE_BY_LANG,
  DEFAULT_DESC_BY_LANG,
  getAllowedLangsForState,
  extractNumericId,
  lev,
  computeCampName,
  computeAdsetName,
  normalizeKeywordsList,
  keywordsToString,
  buildIGLookupMap,
  productOfName
} = require('./presets');
const { loadStore, saveStore } = require('./store');
const {
  listFilesInDriveFolder,
  parseAdNumbersList,
  getLanguagesForOffer,
  groupLocalFiles,
  downloadMediaBuffer
} = require('./drive');
const {
  resolveDualProductDrivePlan,
  commitDriveMemorySelection
} = require('./drive_memory');
const {
  getCachedAccountAsset,
  setCachedAccountAsset,
  invalidateCachedAccountAsset
} = require('./media_cache');
const { callMeta, uploadMultipart, mapAccountsBounded } = require('./gateway');
const { isShopifyConfigured } = require('./shopify');
const DEFAULT_SHOPIFY_URL_TAGS = 'utm_source=facebook&utm_medium=paid&utm_campaign={{campaign.id}}&utm_term={{adset.id}}&utm_content={{ad.id}}&campaign_id={{campaign.id}}&utm_id={{campaign.id}}&ad_id={{ad.id}}';

function normalizeActId(id) {
  const s = String(id || '').trim();
  return s.startsWith('act_') ? s : `act_${s}`;
}

function parseMetaError(res) {
  if (!res) return 'Unknown Meta API error';
  if (res.error) {
    let msg = String(res.error.message || 'Unknown Meta API error');
    if (/<!doctype|<html/i.test(msg)) {
      const t = msg.match(/<title[^>]*>([^<]+)<\/title>/i);
      const h = msg.match(/<h1[^>]*>([^<]+)<\/h1>/i);
      msg = `${t ? t[1].trim() : 'Facebook Error'}${h ? ': ' + h[1].trim() : ''}`;
    }
    return `${msg}${res.error.error_user_msg ? ` (${res.error.error_user_msg})` : ''}${res.error.error_subcode ? ` [${res.error.error_subcode}]` : ''}`;
  }
  return JSON.stringify(res);
}

async function metaRequest(pathOrUrl, method = 'GET', bodyObj = null, token = '', retries = 2, opts = {}) {
  return callMeta({
    accountName: opts.accountName || '',
    pathOrUrl,
    method,
    bodyObj,
    token,
    retries,
    shouldStop: opts.shouldStop || (() => false),
    throwOnError: !!opts.throwOnError,
    failFastOnCooldown: !!opts.failFastOnCooldown,
    entityType: opts.entityType || '',
    entityId: opts.entityId || '',
    rollback: !!opts.rollback
  });
}

// Global bounded upload gates across all accounts so low-RAM servers never pin dozens of video Buffers in memory
const MAX_CONCURRENT_MULTIPART_UPLOADS = 4;
let activeUploadCount = 0;
const uploadWaitQueue = [];

async function withUploadSlot(fn) {
  if (activeUploadCount >= MAX_CONCURRENT_MULTIPART_UPLOADS) {
    await new Promise(resolve => uploadWaitQueue.push(resolve));
  }
  activeUploadCount++;
  try {
    return await fn();
  } finally {
    activeUploadCount--;
    const next = uploadWaitQueue.shift();
    if (next) next();
  }
}

const MAX_CONCURRENT_VIDEO_UPLOADS = 2;
let activeVideoUploadCount = 0;
const videoUploadWaitQueue = [];

async function withVideoUploadSlot(fn) {
  if (activeVideoUploadCount >= MAX_CONCURRENT_VIDEO_UPLOADS) {
    await new Promise(resolve => videoUploadWaitQueue.push(resolve));
  }
  activeVideoUploadCount++;
  try {
    return await fn();
  } finally {
    activeVideoUploadCount--;
    const next = videoUploadWaitQueue.shift();
    if (next) next();
  }
}

async function metaUploadMultipart(endpointPath, token, fieldName, buffer, fileName, mimeType, opts = {}) {
  return withUploadSlot(() => uploadMultipart({
    accountName: opts.accountName || '',
    endpointPath,
    token,
    fieldName,
    buffer,
    fileName,
    mimeType,
    shouldStop: opts.shouldStop || (() => false)
  }));
}

async function fetchAllMeta(pathOrUrl, token, onItem, opts = {}) {
  let nextUrl = pathOrUrl;
  let pages = 0;
  while (nextUrl && pages < (opts.maxPages || 60)) {
    if (opts.shouldStop && opts.shouldStop()) throw new Error('STOPPED: Cancelled by user.');
    pages++;
    const res = await metaRequest(nextUrl, 'GET', null, token, 2, opts);
    if (res && res.error) throw new Error(parseMetaError(res));
    const list = (res && res.data) || [];
    if (!list.length) break;
    for (const row of list) onItem(row);
    nextUrl = (res.paging && res.paging.next) ? res.paging.next : null;
  }
}

function matchCopyInMap(copiesObj, langToken) {
  const map = {};
  Object.values(copiesObj || {}).forEach(c => {
    if (!c) return;
    const k = norm(canonLang(c.lang) || c.lang);
    if (k) map[k] = c;
  });
  const want = norm(canonLang(langToken) || langToken);
  if (!want) return null;
  if (map[want]) return map[want];
  for (const k of Object.keys(map)) {
    if (k.includes(want) || want.includes(k)) return map[k];
  }
  return null;
}

function getAdCopyForLang(langToken, product = 'AT') {
  const st = loadStore();
  const baseAt = matchCopyInMap(st.adCopies, langToken)
    || matchCopyInMap(st.adCopies, 'hindi')
    || matchCopyInMap(st.adCopies, 'english')
    || Object.values(st.adCopies || {})[0]
    || {
      lang: 'English',
      primaryText: 'Discover our featured product today. Limited-time offer available now!',
      headline: 'Special Offer | Order Now',
      description: 'Quality guaranteed. Fast delivery.',
      cta: 'ORDER_NOW'
    };

  if (String(product || 'AT').trim().toUpperCase() === 'MT') {
    const mt = matchCopyInMap(st.mtAdCopies, langToken);
    if (mt) {
      return {
        lang: mt.lang || baseAt.lang,
        primaryText: String(mt.primaryText || '').trim() || baseAt.primaryText,
        headline: String(mt.headline || '').trim() || baseAt.headline,
        description: String(mt.description || '').trim() || baseAt.description,
        cta: String(mt.cta || '').trim() || baseAt.cta
      };
    }
  }
  return baseAt;
}

async function verifyAccountHealth(acctName) {
  const st = loadStore();
  const name = String(acctName || '').trim().toUpperCase();
  const acct = st.accounts[name];
  if (!acct || !acct.id || !acct.token) {
    return { ok: false, name, status: 'MISSING', message: 'Account ID or Token missing.' };
  }

  const actId = String(acct.id).startsWith('act_') ? acct.id : `act_${acct.id}`;
  const reqOpts = { accountName: name, failFastOnCooldown: true };

  try {
    const info = await metaRequest(`/${actId}?fields=name,currency,account_status`, 'GET', null, acct.token, 1, reqOpts);
    if (!info || info.error) {
      const fail = { ok: false, name, status: 'ERROR', message: parseMetaError(info), checkedAt: new Date().toISOString() };
      st.healthByAccount[name] = fail;
      saveStore(st);
      return fail;
    }

    // Discover Pixels
    const pxOptions = [];
    try {
      const pxRes = await metaRequest(`/${actId}/adspixels?fields=id,name,is_unavailable`, 'GET', null, acct.token, 1, reqOpts);
      if (pxRes && pxRes.data && pxRes.data.length) {
        pxRes.data.forEach(p => pxOptions.push(`${p.id}${p.name ? ` - ${p.name}` : ''}`));
        st.pixelsByAccount[name] = pxOptions;
        if (!acct.pixel) {
          const activePx = pxRes.data.find(p => !p.is_unavailable) || pxRes.data[0];
          acct.pixel = String(activePx.id);
        }
      }
    } catch { }

    // Discover Page & IG if blank
    if (!acct.page || !acct.ig) {
      try {
        const pgRes = await metaRequest(`/${actId}/promote_pages?fields=id,name,instagram_business_account{id}&limit=5`, 'GET', null, acct.token, 1, reqOpts);
        if (pgRes && pgRes.data && pgRes.data.length) {
          if (!acct.page && pgRes.data[0].id) acct.page = String(pgRes.data[0].id);
          if (!acct.ig && pgRes.data[0].instagram_business_account && pgRes.data[0].instagram_business_account.id) {
            acct.ig = String(pgRes.data[0].instagram_business_account.id);
          }
        }
      } catch { }
    }

    // Discover Value Rule Sets
    try {
      const vrRes = await metaRequest(`/${actId}/value_rule_set?fields=id,name`, 'GET', null, acct.token, 1, reqOpts);
      const vrMap = {};
      if (vrRes && vrRes.data) {
        vrRes.data.forEach(vr => { vrMap[vr.name] = String(vr.id); });
        st.valueRulesByAccount[name] = vrMap;
      }
    } catch { }

    const health = {
      ok: true,
      name,
      metaName: info.name || name,
      currency: info.currency || 'INR',
      accountStatus: info.account_status === 1 ? 'ACTIVE' : `STATUS_${info.account_status}`,
      pixelCount: pxOptions.length || (st.pixelsByAccount[name] || []).length,
      valueRuleCount: Object.keys(st.valueRulesByAccount[name] || {}).length,
      checkedAt: new Date().toISOString()
    };

    st.healthByAccount[name] = health;
    saveStore(st);
    return health;
  } catch (err) {
    const fail = {
      ok: false,
      name,
      status: err.isApiLimit ? 'COOLDOWN' : 'ERROR',
      message: err.message || 'Verification failed',
      checkedAt: new Date().toISOString()
    };
    st.healthByAccount[name] = fail;
    saveStore(st);
    return fail;
  }
}

const geoSearchMemo = new Map(); // `${cc}::${qLow}` -> { ts, results }
const GEO_SEARCH_MEMO_TTL = 3 * 60 * 1000;

async function searchLocationsInMeta(query, accountName, countryCode = 'IN') {
  const q = String(query || '').trim();
  if (!q) return [];
  const cc = String(countryCode || 'IN').toUpperCase();
  const memoKey = `${cc}::${q.toLowerCase()}`;
  const memo = geoSearchMemo.get(memoKey);
  if (memo && (Date.now() - memo.ts) < GEO_SEARCH_MEMO_TTL) {
    return memo.results;
  }

  const st = loadStore();
  const reqAcct = accountName ? st.accounts[String(accountName).trim().toUpperCase()] : null;
  const fallbackAcct = Object.values(st.accounts).find(a => a && a.token);
  const token = (reqAcct && reqAcct.token) || (fallbackAcct && fallbackAcct.token) || '';
  if (!token) throw new Error('No Meta Access Token available for geolocation search.');

  const ccParam = cc && cc !== 'ALL' ? `&country_code=${encodeURIComponent(cc)}` : '';
  const mapRow = item => ({
    key: String(item.key || ''),
    name: item.name || '',
    type: item.type || 'city',
    region: item.region || '',
    country_code: item.country_code || '',
    country_name: item.country_name || '',
    supports_city: !!item.supports_city,
    supports_region: !!item.supports_region
  });

  const primaryTypes = encodeURIComponent(JSON.stringify(['city', 'region', 'subcity', 'zip', 'country']));
  const res = await metaRequest(`/search?type=adgeolocation&location_types=${primaryTypes}${ccParam}&q=${encodeURIComponent(q)}&limit=25`, 'GET', null, token);
  if (res && res.error) throw new Error(parseMetaError(res));

  const merged = [];
  const seen = new Set();
  for (const raw of (res && res.data) || []) {
    const it = mapRow(raw);
    if (!it.key) continue;
    const dk = `${it.type}:${it.key}`;
    if (!seen.has(dk)) { seen.add(dk); merged.push(it); }
  }

  // When a short/city query yields few broad results (e.g. "HY" / "Hyderabad"), also include neighborhood areas
  if (q.length >= 2 && merged.length < 6) {
    try {
      const nbTypes = encodeURIComponent(JSON.stringify(['neighborhood']));
      const nbRes = await metaRequest(`/search?type=adgeolocation&location_types=${nbTypes}${ccParam}&q=${encodeURIComponent(q)}&limit=10`, 'GET', null, token);
      for (const raw of (nbRes && nbRes.data) || []) {
        const it = mapRow(raw);
        if (!it.key) continue;
        const dk = `${it.type}:${it.key}`;
        if (!seen.has(dk)) { seen.add(dk); merged.push(it); }
      }
    } catch {}
  }

  const qLow = q.toLowerCase();
  const typeRank = { region: 0, city: 1, subcity: 2, zip: 3, neighborhood: 4, country: 5 };
  merged.sort((a, b) => {
    const an = String(a.name || '').toLowerCase();
    const bn = String(b.name || '').toLowerCase();
    const aExact = an === qLow ? 0 : (an.startsWith(qLow) ? 1 : 2);
    const bExact = bn === qLow ? 0 : (bn.startsWith(qLow) ? 1 : 2);
    if (aExact !== bExact) return aExact - bExact;
    const tr = (typeRank[a.type] ?? 9) - (typeRank[b.type] ?? 9);
    if (tr !== 0) return tr;
    return an.localeCompare(bn);
  });

  const finalList = merged.slice(0, 25);
  geoSearchMemo.set(memoKey, { ts: Date.now(), results: finalList });
  return finalList;
}

/**
 * Look up many Indian pin codes in Meta at once. Returns Meta "zip" geo items (key like "IN:110001").
 */
// Saved pin code answers from Meta, so re-pasting the same list is instant
const PIN_CACHE_PATH = require('path').join(require('./store').DATA_DIR, 'pin-code-cache.json');
const PIN_CACHE_TTL = 30 * 24 * 3600 * 1000;
let pinCache = null;
function loadPinCache() {
  if (pinCache) return pinCache;
  try { pinCache = JSON.parse(require('fs').readFileSync(PIN_CACHE_PATH, 'utf8')) || {}; } catch { pinCache = {}; }
  return pinCache;
}
function savePinCache() {
  try { require('./store').atomicWriteJson(PIN_CACHE_PATH, pinCache || {}); } catch { }
}
function zipItem(pin, hit) {
  return {
    key: String(hit.key || `IN:${pin}`),
    name: pin,
    type: 'zip',
    region: hit.region || '',
    primary_city: hit.primary_city || '',
    country_code: hit.country_code || 'IN',
    country_name: hit.country_name || 'India'
  };
}

// Pin codes pasted in any format (one per line, commas, spaces, tabs, mixed with text).
// 1) saved answers  2) Meta bulk check, 200 pins per call  3) one-by-one search only for the few left over
async function lookupPinCodesInMeta(rawPins, accountName = '', onProgress = null) {
  const pins = Array.from(new Set(String(Array.isArray(rawPins) ? rawPins.join(',') : rawPins || '')
    .split(/[^0-9]+/).map(x => x.trim()).filter(Boolean)));
  const invalid = pins.filter(p => !/^[1-9]\d{5}$/.test(p));
  const valid = pins.filter(p => /^[1-9]\d{5}$/.test(p));
  if (valid.length > 10000) throw new Error(`Too many pin codes (${valid.length}). Add at most 10,000 at a time.`);
  const st = loadStore();
  const reqAcct = accountName ? st.accounts[String(accountName).trim().toUpperCase()] : null;
  const fallbackAcct = Object.values(st.accounts).find(a => a && a.token);
  const token = (reqAcct && reqAcct.token) || (fallbackAcct && fallbackAcct.token) || '';
  if (!token) throw new Error('No Meta Access Token available for pin code search.');

  const t0 = Date.now();
  const cache = loadPinCache();
  const now = Date.now();
  const result = new Map(); // pin -> item | null
  let fromCache = 0;
  for (const p of valid) {
    const c = cache[p];
    if (c && (now - (c.ts || 0)) < PIN_CACHE_TTL) { result.set(p, c.hit ? zipItem(p, c.hit) : null); fromCache++; }
  }
  const errors = [];
  let todo = valid.filter(p => !result.has(p));

  // bulk check
  const CHUNK = 200;
  const chunks = [];
  for (let i = 0; i < todo.length; i += CHUNK) chunks.push(todo.slice(i, i + CHUNK));
  let done = 0;
  const bulkFailed = [];
  let ci = 0;
  const bulkWorker = async () => {
    while (ci < chunks.length) {
      const chunk = chunks[ci++];
      try {
        const res = await metaRequest(`/search?type=adgeolocationmeta&zips=${encodeURIComponent(JSON.stringify(chunk.map(p => `IN:${p}`)))}`, 'GET', null, token, 1);
        if (res && res.error) throw new Error(parseMetaError(res));
        const zips = (res && res.data && res.data.zips) || {};
        for (const p of chunk) {
          const hit = zips[`IN:${p}`];
          result.set(p, hit ? zipItem(p, hit) : null);
          cache[p] = { ts: Date.now(), hit: hit ? { key: hit.key, region: hit.region, primary_city: hit.primary_city, country_code: hit.country_code, country_name: hit.country_name } : null };
        }
      } catch (e) {
        bulkFailed.push(...chunk);
        errors.push(`Bulk check failed for ${chunk.length} pins: ${e.message}`);
      }
      done += chunk.length;
      if (onProgress) onProgress({ done: fromCache + done, total: valid.length });
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, chunks.length || 1) }, bulkWorker));

  // one-by-one search: pins a bulk call could not check
  const single = bulkFailed.slice(0, 300);
  let si = 0;
  const singleWorker = async () => {
    const zipTypes = encodeURIComponent(JSON.stringify(['zip']));
    while (si < single.length) {
      const pin = single[si++];
      try {
        const res = await metaRequest(`/search?type=adgeolocation&location_types=${zipTypes}&country_code=IN&q=${pin}&limit=5`, 'GET', null, token);
        if (res && res.error) throw new Error(parseMetaError(res));
        const hit = (res && res.data ? res.data : []).find(it => String(it.name || '').trim() === pin && String(it.type || '') === 'zip');
        result.set(pin, hit ? zipItem(pin, hit) : null);
        cache[pin] = { ts: Date.now(), hit: hit ? { key: hit.key, region: hit.region, primary_city: hit.primary_city, country_code: hit.country_code, country_name: hit.country_name } : null };
      } catch (e) {
        errors.push(`${pin}: ${e.message}`);
      }
    }
  };
  if (single.length) await Promise.all(Array.from({ length: Math.min(6, single.length) }, singleWorker));
  savePinCache();

  const found = [];
  const notFound = [...invalid];
  const unchecked = [];
  for (const p of valid) {
    if (!result.has(p)) unchecked.push(p);
    else if (result.get(p)) found.push(result.get(p));
    else notFound.push(p);
  }
  if (unchecked.length) errors.push(`${unchecked.length} pin code(s) could not be checked — try again: ${unchecked.slice(0, 20).join(', ')}${unchecked.length > 20 ? '…' : ''}`);
  return {
    found,
    notFound: [...notFound, ...unchecked],
    errors,
    requested: pins.length,
    duplicatesRemoved: Math.max(0, String(Array.isArray(rawPins) ? rawPins.join(',') : rawPins || '').split(/[^0-9]+/).filter(Boolean).length - pins.length),
    fromCache,
    ms: Date.now() - t0
  };
}

const geoMemoCache = new Map(); // stateUpper -> { ts, promise }
const GEO_IG_MEMO_TTL = 60 * 60 * 1000;

function clearGeoCache() {
  geoMemoCache.clear();
}

async function resolveGeo(stateRaw, token, opts = {}) {
  const forExclude = !!(opts && opts.forExclude);
  const clean = String(stateRaw || (forExclude ? '' : 'PAN India')).trim();
  if (!clean) return null;
  const key = `${forExclude ? 'EXCL:' : ''}${clean.toUpperCase()}`;
  const cached = geoMemoCache.get(key);
  if (cached && (Date.now() - cached.ts) < GEO_IG_MEMO_TTL) {
    return cached.promise;
  }
  const promise = resolveGeoUncached(clean, token, { forExclude }).catch(err => {
    geoMemoCache.delete(key);
    throw err;
  });
  geoMemoCache.set(key, { ts: Date.now(), promise });
  return promise;
}

// Exclusions = what the user typed/picked + the exclusions saved on each included saved location
async function resolveExcludeGeo(excludeRaw, token, includeRaw = '') {
  const clean = String(excludeRaw || '').trim();
  const typed = clean ? await resolveGeo(clean, token, { forExclude: true }) : null;
  const saved = savedExcludeGeoFor(includeRaw);
  const merged = mergeGeoSpecs([typed, saved]);
  return merged && Object.keys(merged).length ? merged : null;
}

// ---- composite location strings ----
// "Saved Name||GEO:[{key,type,name}]||PINS:110001,..." — every part is resolved and merged
function splitGeoParts(raw) {
  return String(raw || '').split('||').map(x => x.trim()).filter(Boolean);
}
function parseInlineGeoItems(part) {
  try {
    const arr = JSON.parse(part.slice(4));
    return Array.isArray(arr) ? arr.filter(x => x && x.key) : [];
  } catch {
    return [];
  }
}
function buildGeoFromItems(items, { forExclude = false, radiusKm = 40 } = {}) {
  const countries = new Set();
  const regions = [];
  const cities = [];
  const subcities = [];
  const neighborhoods = [];
  const zips = [];
  const seen = new Set();
  for (const item of items || []) {
    const k = String(item.key || '').trim();
    const t = String(item.type || 'city').toLowerCase();
    if (!k || seen.has(`${t}:${k}`)) continue;
    seen.add(`${t}:${k}`);
    if (t === 'country') countries.add((item.country_code || k).toUpperCase());
    else if (t === 'region') regions.push({ key: k });
    else if (t === 'zip') zips.push({ key: k });
    else if (t === 'subcity') subcities.push({ key: k });
    else if (t === 'neighborhood') neighborhoods.push({ key: k });
    else {
      const rad = Math.max(17, Math.min(80, Number(item.radius || radiusKm || 40)));
      cities.push(forExclude ? { key: k } : { key: k, radius: rad, distance_unit: 'kilometer' });
    }
  }
  const geo = {};
  if (countries.size) geo.countries = [...countries];
  if (regions.length) geo.regions = regions;
  if (cities.length) geo.cities = cities;
  if (subcities.length) geo.subcities = subcities;
  if (neighborhoods.length) geo.neighborhoods = neighborhoods;
  if (zips.length) geo.zips = zips;
  return geo;
}
function mergeGeoSpecs(list) {
  const out = {};
  for (const g of list || []) {
    if (!g || typeof g !== 'object') continue;
    for (const [k, v] of Object.entries(g)) {
      if (!Array.isArray(v)) continue;
      out[k] = out[k] || [];
      for (const it of v) {
        const id = typeof it === 'object' ? String(it.key) : String(it);
        if (!out[k].some(x => (typeof x === 'object' ? String(x.key) : String(x)) === id)) out[k].push(it);
      }
    }
  }
  return out;
}
function savedExcludeGeoFor(includeRaw) {
  const parts = splitGeoParts(includeRaw);
  if (!parts.length) return null;
  const st = loadStore();
  const items = [];
  for (const p of parts) {
    const loc = (st.locations || []).find(l => String(l.name || '').trim().toUpperCase() === p.toUpperCase());
    if (loc && Array.isArray(loc.excludeGeoItems)) items.push(...loc.excludeGeoItems);
  }
  return items.length ? buildGeoFromItems(items, { forExclude: true }) : null;
}

async function resolveGeoUncached(stateRaw, token, opts = {}) {
  const forExclude = !!(opts && opts.forExclude);
  const st = loadStore();
  const s = String(stateRaw || (forExclude ? '' : 'PAN India')).trim();
  if (!s) return null;
  // Composite: several parts joined with "||" (saved location + picked places + pin codes)
  if (s.includes('||')) {
    const geos = [];
    for (const part of splitGeoParts(s)) geos.push(await resolveGeoUncached(part, token, opts));
    const merged = mergeGeoSpecs(geos);
    if (!forExclude && merged.countries && (merged.regions || merged.cities || merged.zips)) delete merged.countries;
    return Object.keys(merged).length ? merged : null;
  }
  // Places picked from Meta search in the launch form: "GEO:[{key,type,name},...]"
  if (/^GEO:/i.test(s)) {
    const geo = buildGeoFromItems(parseInlineGeoItems(s), { forExclude });
    if (!Object.keys(geo).length) throw new Error('Picked places list is empty.');
    return geo;
  }
  // Pin code set from the Pin Campaigns panel: "PINS:110001,110002,..."
  if (/^PINS:/i.test(s)) {
    const pins = Array.from(new Set(s.slice(5).split(/[^0-9]+/).filter(p => /^[1-9]\d{5}$/.test(p))));
    if (!pins.length) throw new Error('Pin code set has no valid 6-digit pin codes.');
    return { zips: pins.map(p => ({ key: `IN:${p}` })) };
  }
  const up = s.toUpperCase();
  const savedLoc = (st.locations || []).find(l => String(l.name || '').trim().toUpperCase() === up);

  // If custom/saved location already carries verified Meta geolocation keys, use them directly
  if (savedLoc && Array.isArray(savedLoc.geoItems) && savedLoc.geoItems.length > 0) {
    const geo = buildGeoFromItems(savedLoc.geoItems, { forExclude, radiusKm: savedLoc.radiusKm || 40 });
    if (Object.keys(geo).length) return geo;
  }

  const expanded = (savedLoc && savedLoc.placesText) || LOCATION_EXPANSIONS[up] || s;
  const radiusKm = Math.max(17, Math.min(80, Number((savedLoc && savedLoc.radiusKm) || 40)));

  if (!Array.isArray(expanded) && (up === 'PAN INDIA' || up === 'INDIA' || up === 'ALL INDIA' || String(expanded || '').trim().toUpperCase() === 'INDIA')) {
    return forExclude ? null : { countries: ['IN'] };
  }

  const tokens = Array.isArray(expanded)
    ? expanded.map(x => String(x || '').trim()).filter(Boolean)
    : String(expanded || '').split(/[,;\n]+/).map(x => x.trim()).filter(Boolean);
  const regions = [];
  const cities = [];
  const isCityMode = (savedLoc && savedLoc.kind === 'city') || up.includes('CITIES') || up.includes('TIER 1');

  for (const tk of tokens) {
    const tu = tk.toUpperCase();
    if (isCityMode && IN_CITY_KEYS[tu]) {
      cities.push(forExclude ? { key: IN_CITY_KEYS[tu] } : { key: IN_CITY_KEYS[tu], radius: radiusKm, distance_unit: 'kilometer' });
    } else if (!isCityMode && IN_REGION_KEYS[tu]) {
      regions.push({ key: IN_REGION_KEYS[tu] });
    } else if (IN_CITY_KEYS[tu]) {
      cities.push(forExclude ? { key: IN_CITY_KEYS[tu] } : { key: IN_CITY_KEYS[tu], radius: radiusKm, distance_unit: 'kilometer' });
    } else if (IN_REGION_KEYS[tu]) {
      regions.push({ key: IN_REGION_KEYS[tu] });
    } else if (isCityMode) {
      const cSearch = await metaRequest(`/search?type=adgeolocation&location_types=${encodeURIComponent('["city"]')}&country_code=IN&q=${encodeURIComponent(tk)}`, 'GET', null, token);
      if (cSearch && cSearch.data && cSearch.data.length) {
        const hitC = cSearch.data.find(x => x.country_code === 'IN') || cSearch.data[0];
        cities.push(forExclude ? { key: String(hitC.key) } : { key: String(hitC.key), radius: radiusKm, distance_unit: 'kilometer' });
      } else {
        const rSearch = await metaRequest(`/search?type=adgeolocation&location_types=${encodeURIComponent('["region"]')}&country_code=IN&q=${encodeURIComponent(tk)}`, 'GET', null, token);
        if (rSearch && rSearch.data && rSearch.data.length) {
          const hit = rSearch.data.find(x => x.country_code === 'IN') || rSearch.data[0];
          regions.push({ key: String(hit.key) });
        }
      }
    } else {
      const rSearch = await metaRequest(`/search?type=adgeolocation&location_types=${encodeURIComponent('["region"]')}&country_code=IN&q=${encodeURIComponent(tk)}`, 'GET', null, token);
      if (rSearch && rSearch.data && rSearch.data.length) {
        const hit = rSearch.data.find(x => x.country_code === 'IN') || rSearch.data[0];
        regions.push({ key: String(hit.key) });
      } else {
        const cSearch = await metaRequest(`/search?type=adgeolocation&location_types=${encodeURIComponent('["city"]')}&country_code=IN&q=${encodeURIComponent(tk)}`, 'GET', null, token);
        if (cSearch && cSearch.data && cSearch.data.length) {
          const hitC = cSearch.data.find(x => x.country_code === 'IN') || cSearch.data[0];
          cities.push(forExclude ? { key: String(hitC.key) } : { key: String(hitC.key), radius: radiusKm, distance_unit: 'kilometer' });
        }
      }
    }
  }

  const uniqR = [];
  const seenR = new Set();
  regions.forEach(r => { if (!seenR.has(r.key)) { seenR.add(r.key); uniqR.push(r); } });

  const uniqC = [];
  const seenC = new Set();
  cities.forEach(c => { if (!seenC.has(c.key)) { seenC.add(c.key); uniqC.push(c); } });

  const geo = {};
  if (uniqR.length) geo.regions = uniqR;
  if (uniqC.length) geo.cities = uniqC;
  if (!uniqR.length && !uniqC.length) {
    return forExclude ? null : { countries: ['IN'] };
  }
  return geo;
}

const VALID_TARGETING_BUCKETS = new Set([
  'interests', 'behaviors', 'life_events', 'industries',
  'work_positions', 'education_statuses', 'family_statuses'
]);

async function searchBestTargeting(term, token, acctId) {
  const cleanTerm = String(term || '').replace(/^(?:Behaviours?|Behaviors?|Interests?|Industries?)\s*:\s*/i, '').trim();
  if (!cleanTerm) return null;

  const st = loadStore();
  const cacheKey = alnum(cleanTerm);
  if (st.igTargetingCache[cacheKey] && st.igTargetingCache[cacheKey].id) {
    return st.igTargetingCache[cacheKey];
  }

  const queries = [cleanTerm];
  const noParens = cleanTerm.replace(/\([^)]*\)/g, '').trim();
  if (noParens && noParens !== cleanTerm) queries.push(noParens);
  const words = noParens.split(/\s+/).filter(Boolean);
  if (words.length >= 3) queries.push(words.slice(0, 2).join(' '));

  const candidates = [];
  for (const q of queries) {
    if (acctId) {
      const rT = await metaRequest(`/${acctId}/targetingsearch?limit=12&q=${encodeURIComponent(q)}`, 'GET', null, token);
      if (rT && rT.data) {
        for (const td of rT.data) {
          const tp = String(td.type || 'interests').toLowerCase();
          if (VALID_TARGETING_BUCKETS.has(tp)) {
            candidates.push({
              id: String(td.id),
              name: td.name || '',
              bucket: tp,
              size: parseInt(td.audience_size_upper_bound || td.audience_size || 0, 10)
            });
          }
        }
      }
    }

    const rI = await metaRequest(`/search?type=adinterest&locale=en_US&limit=10&q=${encodeURIComponent(q)}`, 'GET', null, token);
    if (rI && rI.data) {
      for (const idItem of rI.data) {
        candidates.push({
          id: String(idItem.id),
          name: idItem.name || '',
          bucket: 'interests',
          size: parseInt(idItem.audience_size_upper_bound || idItem.audience_size || 0, 10)
        });
      }
    }

    if (candidates.length > 0) break;
  }

  if (!candidates.length) return null;

  const qn = alnum(noParens || cleanTerm);
  for (const c of candidates) {
    const cNoParen = alnum(c.name.replace(/\([^)]*\)/g, ''));
    if (alnum(c.name) === qn || cNoParen === qn) {
      const exact = { id: c.id, name: c.name, bucket: c.bucket };
      st.igTargetingCache[cacheKey] = exact;
      saveStore(st);
      return exact;
    }
  }

  let best = candidates[0];
  let bestScore = -999;
  candidates.forEach((c, idx) => {
    const cn = alnum(c.name.replace(/\([^)]*\)/g, ''));
    const sim = 1 - (lev(qn, cn) / Math.max(qn.length, cn.length, 1));
    const containsBonus = (cn.includes(qn) || qn.includes(cn)) ? 0.35 : 0;
    const rankBonus = Math.max(0, (12 - idx) * 0.02);
    const sizeBonus = c.size > 100000 ? 0.08 : (c.size > 0 ? 0.03 : 0);
    const score = sim + containsBonus + rankBonus + sizeBonus;
    if (score > bestScore) { bestScore = score; best = c; }
  });

  const out = { id: best.id, name: best.name, bucket: best.bucket };
  st.igTargetingCache[cacheKey] = out;
  saveStore(st);
  return out;
}

const igMemoCache = new Map(); // keywordsUpper -> { ts, promise }

async function verifyLocationDetails({ name, geoItems = [], placesText = '', radiusKm = 40 } = {}) {
  const st = loadStore();
  const fallbackAcct = Object.values(st.accounts).find(a => a && a.token);
  const token = (fallbackAcct && fallbackAcct.token) || '';
  const cleanName = String(name || '').trim();
  const rad = Math.max(17, Math.min(80, parseInt(radiusKm, 10) || 40));

  if (Array.isArray(geoItems) && geoItems.length > 0) {
    const valid = geoItems.filter(g => g && String(g.key || '').trim());
    if (!valid.length) throw new Error('Picked location items are missing Meta geolocation keys.');
    return {
      ok: true,
      geoItems: valid.map(g => ({ ...g, key: String(g.key).trim(), radius: g.type === 'city' ? rad : g.radius })),
      placesText: String(placesText || '').trim() || valid.map(g => g.name).filter(Boolean).join(', '),
      verifiedCount: valid.length,
      summary: valid.map(g => `${g.name} (${g.type})`).join(', ')
    };
  }

  const rawText = String(placesText || cleanName || '').trim();
  if (!rawText) throw new Error('Enter at least one city/state or pick from Meta Search.');
  const up = rawText.toUpperCase();
  if (up === 'PAN INDIA' || up === 'INDIA' || up === 'ALL INDIA') {
    return {
      ok: true,
      geoItems: [{ key: 'IN', name: 'India', type: 'country', country_code: 'IN', country_name: 'India' }],
      placesText: 'India',
      verifiedCount: 1,
      summary: 'India (country)'
    };
  }

  const tokens = rawText.split(/[,;\n]+/).map(x => x.trim()).filter(Boolean);
  const resolvedItems = [];
  const unresolved = [];
  const seenKeys = new Set();

  for (const tk of tokens) {
    const tu = tk.toUpperCase();
    if (IN_REGION_KEYS[tu]) {
      const k = IN_REGION_KEYS[tu];
      if (!seenKeys.has(`region:${k}`)) {
        seenKeys.add(`region:${k}`);
        resolvedItems.push({ key: k, name: tk, type: 'region', country_code: 'IN', country_name: 'India' });
      }
      continue;
    }
    if (IN_CITY_KEYS[tu]) {
      const k = IN_CITY_KEYS[tu];
      if (!seenKeys.has(`city:${k}`)) {
        seenKeys.add(`city:${k}`);
        resolvedItems.push({ key: k, name: tk, type: 'city', country_code: 'IN', country_name: 'India', radius: rad });
      }
      continue;
    }
    if (!token) {
      unresolved.push(tk);
      continue;
    }
    const matches = await searchLocationsInMeta(tk, fallbackAcct && fallbackAcct.name, 'IN').catch(() => []);
    const hit = (matches || []).find(m => m.country_code === 'IN') || (matches && matches[0]);
    if (hit && hit.key) {
      const dedupKey = `${hit.type}:${hit.key}`;
      if (!seenKeys.has(dedupKey)) {
        seenKeys.add(dedupKey);
        resolvedItems.push({ ...hit, radius: hit.type === 'city' ? rad : undefined });
      }
    } else {
      unresolved.push(tk);
    }
  }

  if (!resolvedItems.length || unresolved.length) {
    throw new Error(`Could not verify location(s) in Meta: ${unresolved.join(', ') || rawText}. Use Search to pick exact Meta places.`);
  }

  return {
    ok: true,
    geoItems: resolvedItems,
    placesText: resolvedItems.map(x => x.name).join(', '),
    verifiedCount: resolvedItems.length,
    summary: resolvedItems.map(g => `${g.name} (${g.type})`).join(', ')
  };
}

async function verifyIGKeywords(keywords) {
  const st = loadStore();
  const acct = Object.values(st.accounts).find(a => a && a.token && a.id);
  const list = normalizeKeywordsList(keywords);
  if (!list.length || !acct) return { ok: true, total: list.length, matched: [], unmatched: [] };
  const hits = await Promise.all(list.map(async kw => {
    const h = await searchBestTargeting(kw, acct.token, acct.id).catch(() => null);
    return { kw, hit: h };
  }));
  const matched = hits.filter(x => x.hit && x.hit.id).map(x => ({ kw: x.kw, metaName: x.hit.name, id: x.hit.id }));
  const unmatched = hits.filter(x => !x.hit || !x.hit.id).map(x => x.kw);
  return { ok: true, total: list.length, matched, unmatched };
}

async function resolveIGTargeting(rawIG, token, acctId) {
  const s = String(rawIG || '').trim();
  if (!s || /^broad/i.test(s)) return null;

  const st = loadStore();
  const igMap = buildIGLookupMap(st.igPresets);
  const up = s.toUpperCase();
  const noIg = up.replace(/^IG\s*/, '');
  let keywordsVal = igMap[up];
  if (keywordsVal === undefined) keywordsVal = igMap[noIg];
  if (keywordsVal === undefined && s.includes('+')) {
    const merged = [];
    for (const part of s.split('+').map(x => x.trim()).filter(Boolean)) {
      const pu = part.toUpperCase();
      const pNoIg = pu.replace(/^IG\s*/, '');
      const found = igMap[pu] !== undefined ? igMap[pu] : (igMap[pNoIg] !== undefined ? igMap[pNoIg] : part);
      merged.push(...normalizeKeywordsList(found));
    }
    keywordsVal = merged;
  }
  if (keywordsVal === undefined) keywordsVal = s;

  const keywords = normalizeKeywordsList(keywordsVal);
  if (!keywords.length) return null;

  const cacheKey = keywords.map(k => k.toLowerCase()).join('|');
  const cached = igMemoCache.get(cacheKey);
  if (cached && (Date.now() - cached.ts) < GEO_IG_MEMO_TTL) {
    return cached.promise;
  }

  const promise = (async () => {
    const hits = await Promise.all(keywords.map(kw => searchBestTargeting(kw, token, acctId)));
    const specObj = {};
    const seen = new Set();
    let count = 0;

    for (const hit of hits) {
      if (hit && hit.id) {
        const bucket = hit.bucket || 'interests';
        const k = `${bucket}::${hit.id}`;
        if (!seen.has(k)) {
          seen.add(k);
          if (!specObj[bucket]) specObj[bucket] = [];
          specObj[bucket].push({ id: String(hit.id), name: hit.name });
          count++;
        }
      }
    }

    return count > 0 ? [specObj] : null;
  })().catch(err => {
    igMemoCache.delete(cacheKey);
    throw err;
  });

  igMemoCache.set(cacheKey, { ts: Date.now(), promise });
  return promise;
}

function applyPlacements(targeting, preset) {
  const p = String(preset || '');
  if (p.includes('Feed + Story + Reels') || !p) {
    targeting.publisher_platforms = ['facebook', 'instagram'];
    targeting.facebook_positions = ['feed', 'story', 'facebook_reels', 'profile_feed'];
    targeting.instagram_positions = ['stream', 'story', 'reels', 'profile_feed'];
  } else if (p.includes('Feed + Reels')) {
    targeting.publisher_platforms = ['facebook', 'instagram'];
    targeting.facebook_positions = ['feed', 'facebook_reels', 'profile_feed'];
    targeting.instagram_positions = ['stream', 'reels', 'profile_feed'];
  } else if (p.includes('Feed Only')) {
    targeting.publisher_platforms = ['facebook', 'instagram'];
    targeting.facebook_positions = ['feed', 'profile_feed'];
    targeting.instagram_positions = ['stream', 'profile_feed'];
  }
}

function resolveValueRuleSetId(acct, ruleName) {
  if (!ruleName || ruleName === 'None') return null;
  const want = norm(ruleName);
  const st = loadStore();
  const acctRules = st.valueRulesByAccount[acct.name] || {};
  for (const k of Object.keys(acctRules)) {
    if (norm(k) === want || norm(k).replace(/s$/, '') === want.replace(/s$/, '')) {
      return acctRules[k];
    }
  }
  return null;
}

// TEAM RULE: Partnership ON/OFF comes ONLY from Settings → Accounts & Quota (per account), for every
// launch / push / relaunch / top ads. Per-row dropdowns can no longer override it.
function resolvePartnershipSponsor(acct, _dropdownVal) {
  if (getAccountPartnerState(acct) !== 'on') return null;
  return (acct && acct.partnerSponsor) || DEFAULT_SPONSOR_PAGE || null;
}

// TEAM RULE: Destination URL comes from Settings → Accounts & Quota whenever the account has one;
// MT uses acct.mtDestUrl when configured (falling back to acct.destUrl); AT uses acct.destUrl.
function accountDestUrl(acct, product = 'AT') {
  const isMt = String(product || 'AT').trim().toUpperCase() === 'MT';
  if (isMt) {
    const mu = String((acct && acct.mtDestUrl) || '').trim();
    if (/^https?:\/\/\S+\.\S+/i.test(mu)) return mu;
  }
  const u = String((acct && acct.destUrl) || '').trim();
  return /^https?:\/\/\S+\.\S+/i.test(u) ? u : '';
}
function effectiveDestUrl(acct, fallback = '', product = 'AT') {
  return accountDestUrl(acct, product) || String(fallback || '').trim() || DEFAULT_LINK;
}
function normalizeUrlForCompare(u) {
  return String(u || '').trim().replace(/\/+$/, '').toLowerCase();
}

// Force one link into a creative story (video CTA, link ad link + CTA)
function applyDestUrlToStory(story, url) {
  if (!story || !url) return;
  if (story.video_data) {
    story.video_data.call_to_action = story.video_data.call_to_action || { type: 'ORDER_NOW' };
    story.video_data.call_to_action.value = { ...(story.video_data.call_to_action.value || {}), link: url };
  }
  if (story.link_data) {
    story.link_data.link = url;
    if (story.link_data.call_to_action) story.link_data.call_to_action.value = { ...(story.link_data.call_to_action.value || {}), link: url };
  }
}
function storyDestUrl(story, afs) {
  const v = (story && story.video_data) || {};
  const l = (story && story.link_data) || {};
  return (v.call_to_action && v.call_to_action.value && v.call_to_action.value.link)
    || (l.call_to_action && l.call_to_action.value && l.call_to_action.value.link)
    || l.link
    || (afs && afs.link_urls && afs.link_urls[0] && afs.link_urls[0].website_url)
    || '';
}

/**
 * Returns publishing state strictly from Account Config:
 * - 'on': Partnership Ad ON (branded_content_sponsor_page_id attached)
 * - 'off': Partnership Ad OFF (Direct Own Page only)
 */
function getAccountPartnerState(acct) {
  if (!acct) return 'off';
  if (acct.partner === true || /^(always_on|on|true|1)$/i.test(String(acct.partner || '').trim())) return 'on';
  return 'off';
}

function resolveAccountPolicyPasses(acct) {
  const state = getAccountPartnerState(acct);
  const sponsor = (acct && acct.partnerSponsor) || DEFAULT_SPONSOR_PAGE;

  if (state === 'on' && sponsor) {
    return [{ sponsorPageId: sponsor, suffix: '', label: 'Partnership' }];
  }
  return [{ sponsorPageId: null, suffix: '', label: 'Own Page' }];
}

function resolvePartnershipModes(acct, dropdownVal) {
  const sponsor = resolvePartnershipSponsor(acct, dropdownVal);
  return [{ sponsorPageId: sponsor, suffix: '', label: sponsor ? 'Partnership' : 'Own Page' }];
}

const quotaFreeInFlight = new Map();
async function freeAccountQuotaWithLock(acct, targetCount = 10) {
  const key = `ads:${String((acct && acct.name) || (acct && acct.id) || 'GLOBAL').toUpperCase()}`;
  if (quotaFreeInFlight.has(key)) return quotaFreeInFlight.get(key);
  const p = freeAccountQuota(acct, targetCount).finally(() => quotaFreeInFlight.delete(key));
  quotaFreeInFlight.set(key, p);
  return p;
}

async function freeAccountAdSetQuotaWithLock(acct, targetCount = 20) {
  const key = `adsets:${String((acct && acct.name) || (acct && acct.id) || 'GLOBAL').toUpperCase()}`;
  if (quotaFreeInFlight.has(key)) return quotaFreeInFlight.get(key);
  const p = freeAccountAdSetQuota(acct, targetCount).finally(() => quotaFreeInFlight.delete(key));
  quotaFreeInFlight.set(key, p);
  return p;
}

async function freePausedObjectsQuota(acct, edge = 'ads', targetCount = 10) {
  const objEdge = edge === 'adsets' ? 'adsets' : 'ads';
  const cap = Math.max(1, Math.min(5000, parseInt(targetCount, 10) || 10));
  const actId = normalizeActId(acct.id);

  // Fast path: fetch paused objects directly and strictly require campaign.effective_status === 'PAUSED'
  const fastCandidates = [];
  await fetchAllMeta(
    `/${actId}/${objEdge}?fields=id,effective_status,created_time,campaign{id,effective_status,created_time}&effective_status=${encodeURIComponent('["CAMPAIGN_PAUSED","PAUSED"]')}&limit=250`,
    acct.token,
    obj => {
      if (
        obj && obj.id &&
        obj.effective_status !== 'ACTIVE' &&
        obj.campaign && obj.campaign.effective_status === 'PAUSED'
      ) {
        fastCandidates.push(obj);
      }
    },
    { maxPages: Math.max(2, Math.ceil(cap / 100) + 2), accountName: acct.name }
  );

  let deleted = 0;
  if (fastCandidates.length) {
    fastCandidates.sort((a, b) =>
      new Date((a.campaign && a.campaign.created_time) || a.created_time || 0) -
      new Date((b.campaign && b.campaign.created_time) || b.created_time || 0)
    );
    const batch = fastCandidates.slice(0, cap).map(a => a.id);
    await runBoundedPool(batch, 8, async objId => {
      const del = await metaRequest(`/${objId}`, 'DELETE', null, acct.token, 1, { accountName: acct.name });
      if (del && del.success) deleted++;
    });
    if (deleted >= cap) return deleted;
  }

  // Fallback: walk oldest strictly PAUSED campaigns if fast path didn't find enough (never delete campaigns!)
  const paused = [];
  await fetchAllMeta(
    `/${actId}/campaigns?fields=id,name,effective_status,created_time&effective_status=${encodeURIComponent('["PAUSED"]')}&limit=100`,
    acct.token,
    c => {
      if (c && c.id && c.effective_status === 'PAUSED') paused.push(c);
    },
    { maxPages: 15, accountName: acct.name }
  );
  if (!paused.length) return deleted;

  paused.sort((a, b) => new Date(a.created_time || 0) - new Date(b.created_time || 0));

  for (const camp of paused) {
    if (deleted >= cap) break;
    const objIds = [];
    await fetchAllMeta(
      `/${camp.id}/${objEdge}?fields=id,effective_status&limit=100`,
      acct.token,
      obj => {
        if (obj && obj.id && obj.effective_status !== 'ACTIVE') objIds.push(obj.id);
      },
      { maxPages: 10, accountName: acct.name }
    );
    if (!objIds.length) continue;
    const batch = objIds.slice(0, cap - deleted);
    await runBoundedPool(batch, 6, async objId => {
      const del = await metaRequest(`/${objId}`, 'DELETE', null, acct.token, 1, { accountName: acct.name });
      if (del && del.success) deleted++;
    });
  }
  return deleted;
}

async function freeAccountQuota(acct, targetCount = 10) {
  return freePausedObjectsQuota(acct, 'ads', targetCount);
}

async function freeAccountAdSetQuota(acct, targetCount = 20) {
  return freePausedObjectsQuota(acct, 'adsets', targetCount);
}

async function freeQuotaForMetaError(acct, errMsg, targetCount = 20) {
  const m = String(errMsg || '');
  if (/1359133|maximum number of ad sets|too many adsets/i.test(m)) {
    const freed = await freeAccountAdSetQuotaWithLock(acct, targetCount);
    return freed > 0 ? 'adsets' : 'adsets_empty';
  }
  if (/1359036|too many adgroups/i.test(m)) {
    const freed = await freeAccountQuotaWithLock(acct, Math.min(20, targetCount));
    return freed > 0 ? 'ads' : 'ads_empty';
  }
  return '';
}

async function rollbackEmptyCampaign(acct, campId) {
  try {
    await metaRequest(`/${campId}`, 'DELETE', null, acct.token, 1, { accountName: acct?.name, rollback: true, entityType: 'campaign', entityId: campId });
  } catch (e) { }
}

/**
 * Deletes a partial Meta campaign (< 3 ad sets published) cleanly including its child ad sets/ads.
 */
async function deleteCampaignCompletely(acct, campId) {
  if (!campId) return false;
  const reqOpts = { accountName: acct.name, rollback: true, entityType: 'campaign', entityId: campId };
  try {
    const res = await metaRequest(`/${campId}`, 'DELETE', null, acct.token, 1, reqOpts);
    if (res && res.success) return true;
  } catch {}
  try {
    const state = await fetchCampaignResumeState(acct, campId);
    if (state.exists && state.adsets.length) {
      await runBoundedPool(state.adsets, 3, as => deleteAdSetCompletely(acct, as.id, as.adsList.map(a => a.id)));
    }
    const retry = await metaRequest(`/${campId}`, 'DELETE', null, acct.token, 1, reqOpts);
    return !!(retry && retry.success);
  } catch {
    return false;
  }
}

async function rollbackEmptyAdSet(acct, adsetId) {
  try {
    await metaRequest(`/${adsetId}`, 'DELETE', null, acct.token, 1, { accountName: acct?.name, rollback: true, entityType: 'adset', entityId: adsetId });
  } catch (e) { }
}

/**
 * Deletes an ad set completely (including removing child ads first if Meta requires it),
 * used when resetting a partially created ad set before resuming a launch.
 */
async function deleteAdSetCompletely(acct, adsetId, knownAdIds = []) {
  if (!adsetId) return false;
  const reqOpts = { accountName: acct.name };
  const asDelOpts = { accountName: acct.name, rollback: true, entityType: 'adset', entityId: adsetId };
  try {
    const res = await metaRequest(`/${adsetId}`, 'DELETE', null, acct.token, 1, asDelOpts);
    if (res && res.success) return true;
  } catch (e) { }

  // Fallback: fetch/delete child ads first, then delete the ad set
  let adIds = Array.isArray(knownAdIds) ? knownAdIds.filter(Boolean) : [];
  if (!adIds.length) {
    try {
      await fetchAllMeta(
        `/${adsetId}/ads?fields=id&limit=100`,
        acct.token,
        a => { if (a && a.id) adIds.push(String(a.id)); },
        { maxPages: 3, accountName: acct.name }
      );
    } catch (e) { }
  }
  if (adIds.length) {
    await runBoundedPool(adIds, 4, async id => {
      try { await metaRequest(`/${id}`, 'DELETE', null, acct.token, 1, reqOpts); } catch (e) { }
    });
  }
  try {
    const retryRes = await metaRequest(`/${adsetId}`, 'DELETE', null, acct.token, 1, asDelOpts);
    return !!(retryRes && retryRes.success);
  } catch (e) {
    return false;
  }
}

/**
 * Inspects an existing Meta campaign and its ad sets + ads so an interrupted
 * launch can cleanly verify completed ad sets and delete any partial mid-way ad set.
 */
async function fetchCampaignResumeState(acct, campId) {
  if (!campId) return { exists: false, campaign: null, adsets: [] };
  const reqOpts = { accountName: acct.name };
  const camp = await metaRequest(`/${campId}?fields=id,name,effective_status,created_time`, 'GET', null, acct.token, 1, reqOpts);
  if (!camp || !camp.id || camp.error || camp.effective_status === 'DELETED' || camp.effective_status === 'ARCHIVED') {
    return { exists: false, campaign: null, adsets: [] };
  }
  const adsets = [];
  await fetchAllMeta(
    `/${campId}/adsets?fields=id,name,status,effective_status,created_time,ads.limit(100){id,name,effective_status}&limit=100`,
    acct.token,
    as => {
      if (as && as.id && as.effective_status !== 'DELETED' && as.effective_status !== 'ARCHIVED') {
        const adsList = (as.ads && Array.isArray(as.ads.data))
          ? as.ads.data.filter(a => a && a.id && a.effective_status !== 'DELETED')
          : [];
        adsets.push({
          id: String(as.id),
          name: String(as.name || ''),
          status: String(as.status || ''),
          effective_status: String(as.effective_status || ''),
          created_time: as.created_time || '',
          adsList
        });
      }
    },
    { maxPages: 10, accountName: acct.name }
  );
  return { exists: true, campaign: camp, adsets };
}

async function resolveAccountPageId(acct, shouldStop = () => false) {
  if (acct && acct.page) return String(acct.page).trim();
  const actId = normalizeActId(acct.id);
  const pgRes = await metaRequest(`/${actId}/promote_pages?fields=id,name&limit=5`, 'GET', null, acct.token, 1, { accountName: acct.name, shouldStop });
  if (pgRes && pgRes.data && pgRes.data.length && pgRes.data[0].id) {
    acct.page = String(pgRes.data[0].id);
    return acct.page;
  }
  throw new Error(`Missing Facebook Page ID for account ${acct.name || actId}`);
}

async function runBoundedPool(items, concurrency, workerFn) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return [];
  const results = new Array(list.length);
  let nextIdx = 0;
  const slots = Math.min(Math.max(1, concurrency || 1), list.length);
  await Promise.all(Array.from({ length: slots }, async () => {
    while (true) {
      const i = nextIdx++;
      if (i >= list.length) break;
      results[i] = await workerFn(list[i], i);
    }
  }));
  return results;
}

async function getAccountFallbackImageHash(acct) {
  const actId = normalizeActId(acct.id);
  const res = await metaRequest(`/${actId}/adimages?fields=hash&limit=1`, 'GET', null, acct.token, 2, { accountName: acct.name });
  if (res && res.data && res.data[0] && res.data[0].hash) return res.data[0].hash;
  return null;
}

function extractImageHashFromAdImagesRes(res) {
  if (!res || !res.images) return null;
  const keys = Object.keys(res.images);
  if (keys.length && res.images[keys[0]] && res.images[keys[0]].hash) {
    return res.images[keys[0]].hash;
  }
  return null;
}

async function uploadImageToMeta(acct, fileObj, shouldStop = () => false, opts = {}) {
  const bypassHashCache = !!(opts && opts.bypassHashCache);
  const stableFileId = (fileObj && fileObj.source !== 'local' && fileObj.source !== 'url' && fileObj.id) ? String(fileObj.id) : '';
  if (!bypassHashCache && stableFileId && acct && acct.name) {
    const cached = getCachedAccountAsset(acct.name, 'img', stableFileId);
    if (cached && cached.imageHash) {
      return cached.imageHash;
    }
  }

  const actId = normalizeActId(acct.id);
  const reqOpts = { accountName: acct.name, shouldStop };

  // Acquire upload slot BEFORE reading/downloading into a Buffer so waiting tasks pin 0 bytes in RAM
  const { hash, cleanName } = await withUploadSlot(async () => {
    const { buffer, name, mimeType } = await downloadMediaBuffer(fileObj);
    const res = await uploadMultipart({
      accountName: acct.name,
      endpointPath: `/${actId}/adimages`,
      token: acct.token,
      fieldName: 'filename',
      buffer,
      fileName: name,
      mimeType,
      shouldStop
    });
    let h = extractImageHashFromAdImagesRes(res);
    if (!h) {
      // Fallback to base64 bytes upload if multipart hits a Meta edge/HTML error
      const bytesRes = await metaRequest(`/${actId}/adimages`, 'POST', { bytes: buffer.toString('base64') }, acct.token, 2, reqOpts);
      h = extractImageHashFromAdImagesRes(bytesRes);
      if (!h) {
        throw new Error(`Image upload failed (${name}): ${parseMetaError(bytesRes && bytesRes.error ? bytesRes : res)}`);
      }
    }
    return { hash: h, cleanName: name };
  });

  if (stableFileId && acct && acct.name) {
    setCachedAccountAsset(acct.name, 'img', stableFileId, { imageHash: hash, name: fileObj.name || cleanName });
  }
  return hash;
}

async function uploadThumbnailUrlToHash(acct, thumbUrl, videoName = 'video', shouldStop = () => false) {
  if (!thumbUrl) return null;
  try {
    const actId = normalizeActId(acct.id);
    const resp = await fetch(thumbUrl, { signal: AbortSignal.timeout(15000) });
    if (!resp.ok) return null;
    const buf = Buffer.from(await resp.arrayBuffer());
    if (!buf.length) return null;
    const up = await metaUploadMultipart(
      `/${actId}/adimages`,
      acct.token,
      'filename',
      buf,
      `${String(videoName || 'thumb').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40)}_thumb.jpg`,
      'image/jpeg',
      { accountName: acct.name, shouldStop }
    );
    return extractImageHashFromAdImagesRes(up);
  } catch {
    return null;
  }
}

async function resolveVideoThumbnail(acct, videoId, forceWait = false, shouldStop = () => false, videoName = 'video') {
  const reqOpts = { accountName: acct.name, shouldStop };
  const tries = forceWait ? 3 : 2;
  const waitMs = forceWait ? 1200 : 800;
  let thumbUrl = '';

  if (videoId) {
    for (let t = 0; t < tries; t++) {
      if (shouldStop()) throw new Error('Launch stopped by Emergency Stop.');
      await new Promise(r => setTimeout(r, waitMs));
      const vInfo = await metaRequest(`/${videoId}?fields=status,thumbnails{uri,is_preferred},picture`, 'GET', null, acct.token, 1, reqOpts);
      if (vInfo && vInfo.thumbnails && vInfo.thumbnails.data && vInfo.thumbnails.data.length) {
        const pref = vInfo.thumbnails.data.find(x => x.is_preferred) || vInfo.thumbnails.data[0];
        if (pref && pref.uri) thumbUrl = pref.uri;
      }
      if (!thumbUrl && vInfo && vInfo.picture) thumbUrl = vInfo.picture;
      if (!thumbUrl) {
        const thEdge = await metaRequest(`/${videoId}/thumbnails?fields=uri,is_preferred`, 'GET', null, acct.token, 1, reqOpts);
        if (thEdge && thEdge.data && thEdge.data.length) {
          const pref = thEdge.data.find(x => x.is_preferred) || thEdge.data[0];
          if (pref && pref.uri) thumbUrl = pref.uri;
        }
      }
      if (thumbUrl && ((vInfo && vInfo.status && vInfo.status.video_status === 'ready') || t >= 1)) break;
    }
  }

  // Convert ephemeral fbcdn thumbUrl to a permanent account thumbHash so cached video hashes never expire
  let thumbHash = thumbUrl ? await uploadThumbnailUrlToHash(acct, thumbUrl, videoName, shouldStop) : null;
  if (!thumbHash && !thumbUrl) thumbHash = await getAccountFallbackImageHash(acct);
  return { thumbUrl: thumbHash ? '' : thumbUrl, thumbHash };
}

async function uploadVideoToMeta(acct, fileObj, shouldStop = () => false, opts = {}) {
  const bypassHashCache = !!(opts && opts.bypassHashCache);
  const stableFileId = (fileObj && fileObj.source !== 'local' && fileObj.source !== 'url' && fileObj.id) ? String(fileObj.id) : '';
  if (!bypassHashCache && stableFileId && acct && acct.name) {
    const cached = getCachedAccountAsset(acct.name, 'vid', stableFileId);
    if (cached && cached.videoId && (cached.thumbHash || cached.thumbUrl)) {
      return { videoId: cached.videoId, thumbHash: cached.thumbHash || null, thumbUrl: cached.thumbUrl || '' };
    }
  }

  const actId = normalizeActId(acct.id);
  // Known thumbnail (e.g. the source video's own one): upload it alongside the video, no waiting for Meta
  const knownThumbP = (opts && opts.knownThumbUrl)
    ? uploadThumbnailUrlToHash(acct, opts.knownThumbUrl, (fileObj && fileObj.name) || 'video', shouldStop).catch(() => null)
    : null;
  const reqOpts = { accountName: acct.name, shouldStop };

  // Acquire bounded video slot BEFORE reading/downloading into a RAM Buffer; release buffer immediately after upload finishes
  const { videoId, cleanName } = await withVideoUploadSlot(async () => {
    const { buffer, name, mimeType } = await downloadMediaBuffer(fileObj);
    const cName = /\.[a-z0-9]{2,5}$/i.test(String(name || '')) ? String(name).trim() : `${String(name || 'video').trim()}.mp4`;
    const videoMime = mimeType && mimeType.startsWith('video/') ? mimeType : 'video/mp4';

    let res = null;
    const useFileUrlDirectly = buffer.length > 45 * 1024 * 1024 && fileObj.source === 'drive' && fileObj.id;
    if (useFileUrlDirectly) {
      const driveDlUrl = `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileObj.id)}`;
      res = await metaRequest(`/${actId}/advideos`, 'POST', { file_url: driveDlUrl, title: cName }, acct.token, 2, reqOpts);
    } else {
      res = await uploadMultipart({
        accountName: acct.name,
        endpointPath: `/${actId}/advideos`,
        token: acct.token,
        fieldName: 'source',
        buffer,
        fileName: cName,
        mimeType: videoMime,
        shouldStop
      });
      if ((!res || !res.id) && fileObj.source === 'drive' && fileObj.id) {
        const driveDlUrl = `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileObj.id)}`;
        const fallbackRes = await metaRequest(`/${actId}/advideos`, 'POST', { file_url: driveDlUrl, title: cName }, acct.token, 2, reqOpts);
        if (fallbackRes && fallbackRes.id) res = fallbackRes;
      }
    }

    if (!res || !res.id) {
      throw new Error(`Video upload failed (${cName}): ${parseMetaError(res)}`);
    }
    return { videoId: String(res.id), cleanName: cName };
  });

  const knownThumbHash = knownThumbP ? await knownThumbP : null;
  const { thumbUrl, thumbHash } = knownThumbHash
    ? { thumbUrl: '', thumbHash: knownThumbHash }
    : await resolveVideoThumbnail(acct, videoId, false, shouldStop, cleanName);
  if (stableFileId && acct && acct.name) {
    setCachedAccountAsset(acct.name, 'vid', stableFileId, {
      videoId,
      thumbHash: thumbHash || null,
      thumbUrl: thumbHash ? '' : (thumbUrl || ''),
      name: fileObj.name || cleanName
    });
  }
  return { videoId, thumbUrl, thumbHash };
}

function buildAdvantagePlusCreativeSpec(mediaKind = 'image') {
  const isVideo = mediaKind === 'video' || mediaKind === 'pac_video';
  const spec = {
    // 5 Hardcoded Advantage+ Creative Optimizations Always ON:
    reveal_details_over_time: { enroll_status: 'OPT_IN' }, // Add details to ad layout
    enhance_cta: { enroll_status: 'OPT_IN' },              // Enhance CTA
    inline_comment: { enroll_status: 'OPT_IN' },           // Relevant comments
    // Keep unwanted Advantage+ optimizations OFF:
    image_brightness_and_contrast: { enroll_status: 'OPT_OUT' },
    product_tags: { enroll_status: 'OPT_OUT' },
    product_extensions: { enroll_status: 'OPT_OUT' },
    catalog_feed_tag: { enroll_status: 'OPT_OUT' },
    text_optimizations: { enroll_status: 'OPT_OUT' },
    ig_video_native_subtitle: { enroll_status: 'OPT_OUT' },
    image_templates: { enroll_status: 'OPT_OUT' },
    add_text_overlay: { enroll_status: 'OPT_OUT' },
    image_uncrop: { enroll_status: 'OPT_OUT' }
  };
  if (isVideo) {
    spec.audio = { enroll_status: 'OPT_IN' };              // Add music to reels
  } else {
    spec.image_animation = { enroll_status: 'OPT_IN' };    // Add animation
    spec.audio = { enroll_status: 'OPT_IN' };              // Add music to reels / animated image reels
  }
  return { creative_features_spec: spec };
}

async function createCreativeWithFallback(acct, payload) {
  let activePayload = { ...payload };
  if (!activePayload.url_tags && isShopifyConfigured()) {
    activePayload.url_tags = DEFAULT_SHOPIFY_URL_TAGS;
  }
  let res = await metaRequest(`/${acct.id}/adcreatives`, 'POST', activePayload, acct.token);
  if (res && res.error && activePayload.url_tags && /url_tags/i.test(parseMetaError(res))) {
    delete activePayload.url_tags;
    res = await metaRequest(`/${acct.id}/adcreatives`, 'POST', activePayload, acct.token);
  }
  if (res && res.error && activePayload.branded_content_sponsor_page_id && (
    [4289001, 3867026, 3867011, 3858749].includes(res.error.error_subcode) ||
    [4289001, 3867026, 3867011, 3858749].includes(res.error.code) ||
    /permission to run partnership|branded_content|partnership ads/i.test(res.error.message || '')
  )) {
    delete activePayload.branded_content_sponsor_page_id;
    res = await metaRequest(`/${acct.id}/adcreatives`, 'POST', activePayload, acct.token);
  }
  if (res && res.error && activePayload.degrees_of_freedom_spec && /degrees_of_freedom_spec|creative_features_spec|feature|enhancement|audio|image_animation|reveal_details/i.test(parseMetaError(res))) {
    // First fallback: keep cross-format core optimizations (enhance_cta, inline_comment, reveal_details_over_time)
    try {
      const parsed = JSON.parse(activePayload.degrees_of_freedom_spec);
      const cfs = (parsed && parsed.creative_features_spec) || {};
      const pruned = {
        creative_features_spec: {
          reveal_details_over_time: cfs.reveal_details_over_time || { enroll_status: 'OPT_IN' },
          enhance_cta: cfs.enhance_cta || { enroll_status: 'OPT_IN' },
          inline_comment: cfs.inline_comment || { enroll_status: 'OPT_IN' },
          product_tags: { enroll_status: 'OPT_OUT' },
          product_extensions: { enroll_status: 'OPT_OUT' },
          catalog_feed_tag: { enroll_status: 'OPT_OUT' }
        }
      };
      activePayload.degrees_of_freedom_spec = JSON.stringify(pruned);
      res = await metaRequest(`/${acct.id}/adcreatives`, 'POST', activePayload, acct.token);
    } catch {}
    if (res && res.error && activePayload.degrees_of_freedom_spec && /degrees_of_freedom_spec|creative_features_spec|feature|enhancement/i.test(parseMetaError(res))) {
      delete activePayload.degrees_of_freedom_spec;
      res = await metaRequest(`/${acct.id}/adcreatives`, 'POST', activePayload, acct.token);
    }
  }
  if (!res || !res.id) throw new Error(`Creative failed: ${parseMetaError(res)}`);
  return res.id;
}

async function createSingleCreative(acct, opts) {
  const copy = opts.copy;
  const ctaType = copy.cta || 'ORDER_NOW';
  const storySpec = {
    page_id: opts.pageId,
    link_data: {
      image_hash: opts.imageHash,
      link: opts.destUrl,
      message: copy.primaryText,
      name: copy.headline,
      description: copy.description || '',
      call_to_action: { type: ctaType, value: { link: opts.destUrl } }
    }
  };
  const payload = {
    name: opts.name,
    object_story_spec: JSON.stringify(storySpec),
    contextual_multi_ads: JSON.stringify({ enroll_status: 'OPT_OUT' }),
    degrees_of_freedom_spec: JSON.stringify(buildAdvantagePlusCreativeSpec('image'))
  };
  if (opts.sponsorPageId) payload.branded_content_sponsor_page_id = opts.sponsorPageId;
  try {
    return await createCreativeWithFallback(acct, payload);
  } catch (err) {
    if (/1443226|thumbnail|image_hash or image_url/i.test(err.message || '')) {
      const recovered = await resolveVideoThumbnail(acct, opts.videoId, true);
      if (recovered.thumbUrl) {
        videoData.image_url = recovered.thumbUrl;
        delete videoData.image_hash;
      } else if (recovered.thumbHash) {
        videoData.image_hash = recovered.thumbHash;
        delete videoData.image_url;
      }
      payload.object_story_spec = JSON.stringify({ page_id: opts.pageId, video_data: videoData });
      return createCreativeWithFallback(acct, payload);
    }
    throw err;
  }
}

async function createVideoCreative(acct, opts) {
  const copy = opts.copy;
  const ctaType = copy.cta || 'ORDER_NOW';
  const videoData = {
    video_id: opts.videoId,
    message: copy.primaryText,
    title: copy.headline,
    link_description: copy.description || '',
    call_to_action: { type: ctaType, value: { link: opts.destUrl } }
  };
  if (opts.thumbUrl) videoData.image_url = opts.thumbUrl;
  else if (opts.thumbHash) videoData.image_hash = opts.thumbHash;

  const payload = {
    name: opts.name,
    object_story_spec: JSON.stringify({ page_id: opts.pageId, video_data: videoData }),
    contextual_multi_ads: JSON.stringify({ enroll_status: 'OPT_OUT' }),
    degrees_of_freedom_spec: JSON.stringify(buildAdvantagePlusCreativeSpec('video'))
  };
  if (opts.sponsorPageId) payload.branded_content_sponsor_page_id = opts.sponsorPageId;
  try {
    return await createCreativeWithFallback(acct, payload);
  } catch (err) {
    if (/1443226|thumbnail|image_hash or image_url/i.test(err.message || '')) {
      const recovered = await resolveVideoThumbnail(acct, opts.videoId, true);
      if (recovered.thumbUrl) {
        videoData.image_url = recovered.thumbUrl;
        delete videoData.image_hash;
      } else if (recovered.thumbHash) {
        videoData.image_hash = recovered.thumbHash;
        delete videoData.image_url;
      }
      payload.object_story_spec = JSON.stringify({ page_id: opts.pageId, video_data: videoData });
      return createCreativeWithFallback(acct, payload);
    }
    throw err;
  }
}

// 4:5 + 9:16 pair as ONE ad with one media (Meta "placement customisation"):
// 9:16 goes to Stories/Reels, 4:5 to every other placement.
function placementPairRules(labelKey) {
  return [
    {
      customization_spec: {
        publisher_platforms: ['facebook', 'instagram', 'messenger'],
        facebook_positions: ['story', 'facebook_reels'],
        instagram_positions: ['story', 'reels'],
        messenger_positions: ['story']
      },
      [labelKey]: { name: 'vert916' },
      priority: 1
    },
    { customization_spec: {}, [labelKey]: { name: 'feed45' }, is_default: true, priority: 2 }
  ];
}

function placementPairStory(acct, opts) {
  const story = { page_id: opts.pageId };
  const igId = opts.igId || (String(opts.pageId) === String(acct.page) ? acct.ig : '');
  if (igId) story.instagram_user_id = igId;
  return story;
}

async function createPACCreative(acct, opts) {
  const copy = opts.copy;
  const ctaType = copy.cta || 'ORDER_NOW';
  const assetFeedSpec = {
    images: [
      { hash: opts.fbHash, adlabels: [{ name: 'feed45' }] },
      { hash: opts.igHash, adlabels: [{ name: 'vert916' }] }
    ],
    bodies: [{ text: copy.primaryText }],
    titles: [{ text: copy.headline }],
    call_to_action_types: [ctaType],
    link_urls: [{ website_url: opts.destUrl }],
    ad_formats: ['SINGLE_IMAGE'],
    optimization_type: 'PLACEMENT',
    asset_customization_rules: placementPairRules('image_label')
  };
  if (copy.description) assetFeedSpec.descriptions = [{ text: copy.description }];
  const payload = {
    name: opts.name,
    object_story_spec: JSON.stringify(placementPairStory(acct, opts)),
    asset_feed_spec: JSON.stringify(assetFeedSpec),
    contextual_multi_ads: JSON.stringify({ enroll_status: 'OPT_OUT' }),
    degrees_of_freedom_spec: JSON.stringify(buildAdvantagePlusCreativeSpec('pac_image'))
  };
  if (opts.sponsorPageId) payload.branded_content_sponsor_page_id = opts.sponsorPageId;
  return createCreativeWithFallback(acct, payload);
}

async function createVideoPACCreative(acct, opts) {
  const copy = opts.copy;
  const ctaType = copy.cta || 'ORDER_NOW';
  const mkV = (v, label) => {
    const o = { video_id: v.videoId, adlabels: [{ name: label }] };
    if (v.thumbUrl) o.thumbnail_url = v.thumbUrl;
    else if (v.thumbHash) o.thumbnail_hash = v.thumbHash;
    return o;
  };
  const assetFeedSpec = {
    videos: [mkV(opts.fbVid, 'feed45'), mkV(opts.igVid, 'vert916')],
    bodies: [{ text: copy.primaryText }],
    titles: [{ text: copy.headline }],
    call_to_action_types: [ctaType],
    link_urls: [{ website_url: opts.destUrl }],
    ad_formats: ['SINGLE_VIDEO'],
    optimization_type: 'PLACEMENT',
    asset_customization_rules: placementPairRules('video_label')
  };
  if (copy.description) assetFeedSpec.descriptions = [{ text: copy.description }];
  const payload = {
    name: opts.name,
    object_story_spec: JSON.stringify(placementPairStory(acct, opts)),
    asset_feed_spec: JSON.stringify(assetFeedSpec),
    contextual_multi_ads: JSON.stringify({ enroll_status: 'OPT_OUT' }),
    degrees_of_freedom_spec: JSON.stringify(buildAdvantagePlusCreativeSpec('pac_video'))
  };
  if (opts.sponsorPageId) payload.branded_content_sponsor_page_id = opts.sponsorPageId;
  try {
    return await createCreativeWithFallback(acct, payload);
  } catch {
    return createVideoCreative(acct, {
      name: `${opts.name} Single`,
      pageId: opts.pageId,
      sponsorPageId: opts.sponsorPageId,
      videoId: opts.fbVid.videoId,
      thumbUrl: opts.fbVid.thumbUrl,
      thumbHash: opts.fbVid.thumbHash,
      destUrl: opts.destUrl,
      copy
    });
  }
}

function shortLangCode(langName) {
  const map = {
    english: 'EN', hindi: 'HI', marathi: 'MR', telugu: 'TE', tamil: 'TA',
    kannada: 'KN', malayalam: 'ML', bengali: 'BN', gujarati: 'GU', punjabi: 'PA',
    urdu: 'UR', bhojpuri: 'BH', odia: 'OD', assamese: 'AS', marwari: 'MW', haryanvi: 'HR'
  };
  const low = String(canonLang(langName) || langName || '').trim().toLowerCase();
  return map[low] || low.slice(0, 2).toUpperCase() || 'LN';
}

function getLocalizedCopyForLang(langName, usedDescriptions = null) {
  const c = canonLang(langName) || String(langName || 'English').trim();
  const low = c.toLowerCase();
  const base = getAdCopyForLang(c);
  const enDesc = String(getAdCopyForLang('English').description || '').trim();
  let desc = String(base.description || '').trim();
  // Meta asset_feed_spec rejects duplicate descriptions ([1815629]), and non-English saved copies often hold English descriptions
  if (low !== 'english' && DEFAULT_DESC_BY_LANG[low] && (!desc || desc === enDesc || !/[^\x00-\x7F]/.test(desc))) {
    desc = DEFAULT_DESC_BY_LANG[low];
  } else if (usedDescriptions && (!desc || usedDescriptions.has(desc))) {
    const localized = DEFAULT_DESC_BY_LANG[low];
    if (localized && !usedDescriptions.has(localized)) desc = localized;
  }
  if (!desc) desc = DEFAULT_DESC_BY_LANG[low] || DEFAULT_DESC_BY_LANG.english || 'Order now.';
  if (usedDescriptions) usedDescriptions.add(desc);
  return { ...base, lang: c, description: desc };
}

function dedupLabeledAssets(entries, keyFn, buildEntry) {
  const map = new Map();
  for (const item of entries) {
    const k = keyFn(item);
    let rec = map.get(k);
    if (!rec) {
      rec = { obj: buildEntry(item), labels: new Set() };
      map.set(k, rec);
    }
    rec.labels.add(item.label);
  }
  return Array.from(map.values()).map(({ obj, labels }) => ({
    ...obj,
    adlabels: Array.from(labels).map(name => ({ name }))
  }));
}

async function createMultiLangCreative(acct, opts) {
  const entries = opts.langEntries || [];
  if (entries.length < 2) throw new Error('Multi-language creative requires at least 2 languages.');

  const isVideo = opts.kind === 'video';
  const usedDescs = new Set();
  const prepared = entries.map(ent => {
    const label = `lang_${shortLangCode(ent.lang).toLowerCase()}`;
    const copy = getLocalizedCopyForLang(ent.lang, usedDescs);
    return { ...ent, label, copy };
  });

  const mediaBlock = isVideo
    ? {
        videos: dedupLabeledAssets(
          prepared,
          p => String(p.videoId),
          p => {
            const v = { video_id: p.videoId };
            if (p.thumbUrl) v.thumbnail_url = p.thumbUrl;
            else if (p.thumbHash) v.thumbnail_hash = p.thumbHash;
            return v;
          }
        )
      }
    : {
        images: dedupLabeledAssets(
          prepared,
          p => String(p.imageHash),
          p => ({ hash: p.imageHash })
        )
      };

  const bodies = dedupLabeledAssets(prepared, p => String(p.copy.primaryText || '').trim(), p => ({ text: p.copy.primaryText }));
  const titles = dedupLabeledAssets(prepared, p => String(p.copy.headline || '').trim(), p => ({ text: p.copy.headline }));
  const descriptions = dedupLabeledAssets(prepared, p => String(p.copy.description || '').trim(), p => ({ text: p.copy.description }));

  // Put English (1001) as the default fallback rule (last, highest priority number), others first
  const nonDefault = prepared.filter(p => p.localeId !== 1001);
  const enEntry = prepared.find(p => p.localeId === 1001);
  const ordered = enEntry ? [...nonDefault, enEntry] : prepared;

  const mediaLabelKey = isVideo ? 'video_label' : 'image_label';
  const rules = ordered.map((p, idx) => {
    const isLast = idx === ordered.length - 1;
    const rule = {
      customization_spec: { locales: [p.localeId] },
      [mediaLabelKey]: { name: p.label },
      body_label: { name: p.label },
      title_label: { name: p.label },
      description_label: { name: p.label },
      priority: idx + 1
    };
    if (isLast) rule.is_default = true;
    return rule;
  });

  const assetFeedSpec = {
    ...mediaBlock,
    bodies,
    titles,
    descriptions,
    call_to_action_types: [prepared[0].copy.cta || 'ORDER_NOW'],
    link_urls: [{ website_url: opts.destUrl }],
    ad_formats: [isVideo ? 'SINGLE_VIDEO' : 'SINGLE_IMAGE'],
    optimization_type: 'LANGUAGE',
    asset_customization_rules: rules
  };

  const payload = {
    name: opts.name,
    object_story_spec: JSON.stringify(placementPairStory(acct, opts)),
    asset_feed_spec: JSON.stringify(assetFeedSpec)
  };
  if (opts.sponsorPageId) payload.branded_content_sponsor_page_id = opts.sponsorPageId;
  return createCreativeWithFallback(acct, payload);
}

async function createCampaignShell(acct, spec) {
  const payload = {
    name: spec.campName,
    objective: 'OUTCOME_SALES',
    status: spec.launchStatus || 'ACTIVE',
    special_ad_categories: '[]'
  };
  if (spec.budgetMode === 'CBO') {
    payload.daily_budget = String(Math.round(spec.budget * 100));
    const isRoas = spec.bidStrategy === 'ROAS' || String(spec.goal || '').toUpperCase() === 'ROAS';
    // ROAS (CBO): Minimum ROAS is a campaign-level bid strategy; each ad set carries the ROAS floor
    if (isRoas) payload.bid_strategy = (parseFloat(spec.minRoas) || 0) > 0 ? 'LOWEST_COST_WITH_MIN_ROAS' : 'LOWEST_COST_WITHOUT_CAP';
    else if (spec.bidStrategy === 'Cost Cap') payload.bid_strategy = 'COST_CAP';
    else if (spec.bidStrategy === 'Bid Cap') payload.bid_strategy = 'LOWEST_COST_WITH_BID_CAP';
    else payload.bid_strategy = 'LOWEST_COST_WITHOUT_CAP';
  } else {
    payload.is_adset_budget_sharing_enabled = 'false';
  }

  let res = await metaRequest(`/${acct.id}/campaigns`, 'POST', payload, acct.token);
  if (res && res.error && /is_adset_budget_sharing_enabled/i.test(res.error.message)) {
    delete payload.is_adset_budget_sharing_enabled;
    res = await metaRequest(`/${acct.id}/campaigns`, 'POST', payload, acct.token);
  }
  if (!res || !res.id) throw new Error(`Failed to create campaign: ${parseMetaError(res)}`);
  return String(res.id);
}

function adSetHasVideoMedia(items) {
  if (!Array.isArray(items) || !items.length) return false;
  return items.some(item => {
    if (!item) return false;
    if (item.videoId) return true;
    if (String(item.type || '').toLowerCase() === 'video') return true;
    if (item.single && String(item.single.type || '').toLowerCase() === 'video') return true;
    if (item.fb && String(item.fb.type || '').toLowerCase() === 'video') return true;
    if (item.ig && String(item.ig.type || '').toLowerCase() === 'video') return true;
    if (item.isMultiLang && Array.isArray(item.items)) {
      return adSetHasVideoMedia(item.items.map(sub => sub && (sub.group || sub)));
    }
    return false;
  });
}

async function createAdSet(acct, spec, campId) {
  let targeting;
  if (spec._customTargeting && typeof spec._customTargeting === 'object') {
    targeting = sanitizeTargetingAdvantageOff(spec._customTargeting);
    if (spec.placements && spec.placements !== 'Inherit') {
      applyPlacements(targeting, spec.placements);
    }
    // Inherited targeting: a picked include location replaces the copied one; exclusions are added on top
    if (spec._overrideGeo && Object.keys(spec._overrideGeo).length) targeting.geo_locations = spec._overrideGeo;
    if (spec._preResolvedExcludeGeo && Object.keys(spec._preResolvedExcludeGeo).length) {
      targeting.excluded_geo_locations = mergeGeoSpecs([targeting.excluded_geo_locations, spec._preResolvedExcludeGeo]);
    }
  } else {
    targeting = {
      geo_locations: spec._preResolvedGeo || await resolveGeo(spec.state, acct.token)
    };
    const exclGeo = spec._preResolvedExcludeGeo || await resolveExcludeGeo(spec.excludeState, acct.token, spec.state).catch(() => null);
    if (exclGeo && Object.keys(exclGeo).length) {
      targeting.excluded_geo_locations = exclGeo;
    }
    if (String(spec.advAudience || 'OFF').includes('OFF')) {
      targeting.targeting_automation = { advantage_audience: 0, individual_setting: { geo: 0 } };
      targeting.age_min = spec.ageMin || 24;
      targeting.age_max = spec.ageMax || 64;
    } else {
      targeting.age_range = [spec.ageMin || 24, spec.ageMax || 64];
    }
    if (spec.gender === 'MALE') targeting.genders = [1];
    else if (spec.gender === 'FEMALE') targeting.genders = [2];

    if (spec.ig && !/broad|inherit/i.test(spec.ig)) {
      const flex = spec._preResolvedIG !== undefined
        ? spec._preResolvedIG
        : await resolveIGTargeting(spec.ig, acct.token, acct.id);
      if (flex && flex.length) targeting.flexible_spec = flex;
    }

    applyPlacements(targeting, spec.placements);
  }

  const payload = {
    name: spec.asName || spec.campName,
    campaign_id: campId,
    status: spec.launchStatus || 'ACTIVE',
    billing_event: spec._customBillingEvent || 'IMPRESSIONS',
    optimization_goal: spec._customOptimizationGoal || 'OFFSITE_CONVERSIONS',
    targeting: JSON.stringify(targeting)
  };
  if (spec._customPromotedObject && typeof spec._customPromotedObject === 'object') {
    payload.promoted_object = JSON.stringify(spec._customPromotedObject);
  } else if (acct.pixel) {
    payload.promoted_object = JSON.stringify({ pixel_id: acct.pixel, custom_event_type: 'PURCHASE' });
  }

  if (Array.isArray(spec._customAttributionSpec) && spec._customAttributionSpec.length) {
    payload.attribution_spec = JSON.stringify(spec._customAttributionSpec);
  } else if (spec.attribution && spec.attribution.includes('1-1-1')) {
    payload.attribution_spec = JSON.stringify([
      { event_type: 'CLICK_THROUGH', window_days: 1 },
      { event_type: 'VIEW_THROUGH', window_days: 1 },
      { event_type: 'ENGAGED_VIDEO_VIEW', window_days: 1 }
    ]);
  } else {
    payload.attribution_spec = JSON.stringify([
      { event_type: 'CLICK_THROUGH', window_days: 7 },
      { event_type: 'VIEW_THROUGH', window_days: 1 },
      { event_type: 'ENGAGED_VIDEO_VIEW', window_days: 1 }
    ]);
  }

  const hasVideoAds = !!(spec._hasVideo || adSetHasVideoMedia(spec._preResolvedGroups) || adSetHasVideoMedia(spec.topAdsList));
  if (!hasVideoAds && spec.valueRule && spec.valueRule !== 'None') {
    const ruleSetId = resolveValueRuleSetId(acct, spec.valueRule);
    if (ruleSetId) payload.value_rule_set_id = ruleSetId;
  }

  if (spec.budgetMode === 'ABO') {
    payload.daily_budget = String(Math.round(spec.budget * 100));
    if (spec.bidStrategy === 'Cost Cap' && spec.bid > 0) {
      payload.bid_strategy = 'COST_CAP';
      payload.bid_amount = String(Math.round(spec.bid * 100));
    } else if (spec.bidStrategy === 'Bid Cap' && spec.bid > 0) {
      payload.bid_strategy = 'LOWEST_COST_WITH_BID_CAP';
      payload.bid_amount = String(Math.round(spec.bid * 100));
    } else {
      payload.bid_strategy = 'LOWEST_COST_WITHOUT_CAP';
    }
  } else if ((spec.bidStrategy === 'Cost Cap' || spec.bidStrategy === 'Bid Cap') && spec.bid > 0) {
    payload.bid_amount = String(Math.round(spec.bid * 100));
  }

  // Goal = ROAS: optimise for purchase value (highest value, or min-ROAS floor when given).
  // CBO: the campaign holds the bid strategy, so the ad set only gets the ROAS floor.
  if (String(spec.goal || '').toUpperCase() === 'ROAS' || spec.bidStrategy === 'ROAS') {
    payload.optimization_goal = 'VALUE';
    delete payload.bid_amount;
    delete payload.value_rule_set_id;
    const floor = parseFloat(spec.minRoas) || 0;
    if (spec.budgetMode === 'ABO') payload.bid_strategy = floor > 0 ? 'LOWEST_COST_WITH_MIN_ROAS' : 'LOWEST_COST_WITHOUT_CAP';
    else delete payload.bid_strategy;
    if (floor > 0) payload.bid_constraints = JSON.stringify({ roas_average_floor: Math.round(floor * 10000) });
  }

  // Health checks: ask Meta to validate the ad set without creating it
  if (spec._validateOnly) {
    payload.execution_options = JSON.stringify(['validate_only']);
    return metaRequest(`/${acct.id}/adsets`, 'POST', payload, acct.token);
  }

  let res = await metaRequest(`/${acct.id}/adsets`, 'POST', payload, acct.token);
  if (res && res.error && targeting.targeting_automation && targeting.targeting_automation.individual_setting && /individual_setting|targeting_automation/i.test(parseMetaError(res))) {
    targeting.targeting_automation = { advantage_audience: 0 };
    payload.targeting = JSON.stringify(targeting);
    res = await metaRequest(`/${acct.id}/adsets`, 'POST', payload, acct.token);
  }
  if (res && res.error && payload.value_rule_set_id && /value_rule/i.test(res.error.message)) {
    delete payload.value_rule_set_id;
    res = await metaRequest(`/${acct.id}/adsets`, 'POST', payload, acct.token);
  }
  if (res && res.error && payload.daily_budget && /budget|cbo|campaign.*budget|1885252/i.test(parseMetaError(res))) {
    delete payload.daily_budget;
    delete payload.bid_amount;
    delete payload.bid_strategy;
    res = await metaRequest(`/${acct.id}/adsets`, 'POST', payload, acct.token);
  }
  if (res && res.error && /2490392|explore_home|instagram explore|placement|positions/i.test(parseMetaError(res))) {
    const fallbackTgt = JSON.parse(JSON.stringify(targeting));
    if (Array.isArray(fallbackTgt.instagram_positions)) {
      fallbackTgt.instagram_positions = fallbackTgt.instagram_positions.filter(p => p !== 'explore_home');
      if (!fallbackTgt.instagram_positions.includes('stream')) fallbackTgt.instagram_positions.unshift('stream');
    }
    res = await metaRequest(`/${acct.id}/adsets`, 'POST', { ...payload, targeting: JSON.stringify(fallbackTgt) }, acct.token);
    if (res && res.error && /2490392|placement|positions/i.test(parseMetaError(res))) {
      applyPlacements(fallbackTgt, 'Feed + Story + Reels');
      res = await metaRequest(`/${acct.id}/adsets`, 'POST', { ...payload, targeting: JSON.stringify(fallbackTgt) }, acct.token);
    }
  }
  if (res && res.error && await freeQuotaForMetaError(acct, parseMetaError(res), 20)) {
    await new Promise(r => setTimeout(r, 1200));
    res = await metaRequest(`/${acct.id}/adsets`, 'POST', payload, acct.token);
  }
  if (!res || !res.id) throw new Error(`Failed to create AdSet: ${parseMetaError(res)}`);
  return String(res.id);
}

async function resolveMultiLangMediaGroups(spec) {
  const cleanOffer = String(spec.offer || '').trim();
  const prod = String(spec.product || 'AT').toUpperCase();
  if (!cleanOffer) {
    return { groups: [], activeLangs: [], skippedNoLocale: [], reason: `No Drive Root folder specified for ${prod}` };
  }

  const allAllowed = getAllowedLangsForState(spec.state, { onlyMetaLocales: false });
  const subLangs = await getLanguagesForOffer(prod, cleanOffer);
  if (!subLangs.length) {
    return { groups: [], activeLangs: [], skippedNoLocale: [], reason: `No language subfolders found under "${cleanOffer}" in ${prod} Drive` };
  }

  const folderByCanon = new Map();
  for (const folder of subLangs) {
    const c = (canonLang(folder) || folder).trim();
    const low = c.toLowerCase();
    if (!folderByCanon.has(low)) folderByCanon.set(low, { lang: c, folderName: folder });
  }

  const activeLangs = [];
  const skippedNoLocale = [];
  for (const l of allAllowed) {
    const low = l.toLowerCase();
    const match = folderByCanon.get(low);
    if (!match) continue;
    const localeId = META_LOCALE_BY_LANG[low];
    if (!localeId) {
      skippedNoLocale.push(match.lang);
      continue;
    }
    activeLangs.push({ ...match, localeId });
  }

  if (!activeLangs.length) {
    return {
      groups: [],
      activeLangs: [],
      skippedNoLocale,
      reason: `No Meta-supported language folders matching ${spec.state || 'State'} under "${cleanOffer}" (Available: ${subLangs.join(', ')})`
    };
  }

  const wantedNums = parseAdNumbersList(spec.driveAdNumbers);
  const startNum = wantedNums.length ? 1 : (parseInt(spec.driveStartNum, 10) || 1);
  const adsCount = wantedNums.length ? wantedNums.length : Math.max(1, parseInt(spec.adsCount, 10) || 3);
  const perLang = await Promise.all(activeLangs.map(async entry => {
    const res = await listFilesInDriveFolder(prod, cleanOffer, entry.folderName, startNum);
    return { ...entry, files: res.files || [] };
  }));

  const withFiles = perLang.filter(x => x.files.length > 0);
  if (!withFiles.length) {
    return {
      groups: [],
      activeLangs: [],
      skippedNoLocale,
      reason: wantedNums.length
        ? `No files matching #(${wantedNums.join(', ')}) in ${activeLangs.map(x => x.lang).join(', ')} under "${cleanOffer}"`
        : `No numbered files >= #${startNum} in ${activeLangs.map(x => x.lang).join(', ')} under "${cleanOffer}"`
    };
  }

  const fileTypeOf = g => (g.type === 'video' || (g.isPair && (g.fb.type === 'video' || g.ig.type === 'video'))) ? 'video' : 'image';
  const buildGroupObj = (items, num, modeTag) => {
    const lead = items[0].group;
    const primaryType = fileTypeOf(lead);
    const sameTypeItems = items.filter(it => fileTypeOf(it.group) === primaryType);
    const langsTag = sameTypeItems.map(it => shortLangCode(it.lang)).join('+');
    return {
      isMultiLang: true,
      num,
      type: primaryType,
      isPair: false,
      matchMode: modeTag,
      name: `#${num} (${sameTypeItems.map(it => `${shortLangCode(it.lang)}:${it.group.name}`).join(' | ')})`,
      langsTag,
      items: sameTypeItems
    };
  };

  // 1) Exact same-number matches across all languages that have files
  const numMaps = withFiles.map(l => {
    const m = new Map();
    for (const g of l.files) m.set(g.num, g);
    return m;
  });
  const wantedSet = wantedNums.length ? new Set(wantedNums) : null;
  const commonNums = wantedNums.length
    ? wantedNums.filter(n => numMaps.every(m => m.has(n)))
    : withFiles[0].files
      .map(g => g.num)
      .filter(n => numMaps.every(m => m.has(n)))
      .sort((a, b) => a - b);

  const strictOnly = spec.multiLangMode === 'strict_num';
  const picked = [];
  const usedNumsPerLang = withFiles.map(() => new Set());

  for (const n of commonNums) {
    if (picked.length >= adsCount) break;
    const items = withFiles.map((l, idx) => ({ lang: l.lang, folderName: l.folderName, localeId: l.localeId, group: numMaps[idx].get(n) }));
    const grp = buildGroupObj(items, n, 'same_num');
    // Require matching type across all languages for exact-number match; otherwise fall through cleanly
    if (grp.items.length === withFiles.length || withFiles.length === 1) {
      picked.push(grp);
      withFiles.forEach((_, idx) => usedNumsPerLang[idx].add(n));
    }
  }

  // 2) Order fallback (like SWAP EN 123+ & TE 10+ or 10SEC video EN 1..3 + TE 10..12) when not strict_num
  if (!strictOnly && picked.length < adsCount) {
    const remainQueues = withFiles.map((l, idx) => l.files.filter(g => !usedNumsPerLang[idx].has(g.num) && (!wantedSet || wantedSet.has(g.num))));
    while (picked.length < adsCount && remainQueues.every(q => q.length > 0)) {
      const lead = remainQueues[0].shift();
      const leadType = fileTypeOf(lead);
      const items = [{ lang: withFiles[0].lang, folderName: withFiles[0].folderName, localeId: withFiles[0].localeId, group: lead }];
      let okAll = true;
      for (let li = 1; li < withFiles.length; li++) {
        const matchIdx = remainQueues[li].findIndex(g => fileTypeOf(g) === leadType);
        if (matchIdx < 0) { okAll = false; break; }
        const matched = remainQueues[li].splice(matchIdx, 1)[0];
        items.push({ lang: withFiles[li].lang, folderName: withFiles[li].folderName, localeId: withFiles[li].localeId, group: matched });
      }
      if (!okAll) break;
      picked.push(buildGroupObj(items, lead.num, 'order'));
    }
  }

  const usedLangNames = withFiles.map(x => x.lang);
  const modeSummary = picked.some(g => g.matchMode === 'order')
    ? (picked.some(g => g.matchMode === 'same_num') ? 'Same-# + Order fallback' : 'Top-N order')
    : 'Exact # match';
  const skipNote = skippedNoLocale.length ? ` · Skipped (no Meta locale): ${skippedNoLocale.join(', ')}` : '';
  return {
    groups: picked,
    activeLangs: usedLangNames,
    skippedNoLocale,
    reason: picked.length
      ? `${picked.length} multi-lang ad(s) [${usedLangNames.join(' + ')}] · ${modeSummary}${skipNote}`
      : `No matching ${strictOnly ? 'same-number ' : ''}creatives >= #${startNum} across ${usedLangNames.join(' + ')} under "${cleanOffer}"${skipNote}`
  };
}

async function resolveAdSetMediaGroups(spec, opts = {}) {
  if (spec.mediaSource === 'local' && spec.localFiles && spec.localFiles.length) {
    const groups = groupLocalFiles(spec.localFiles);
    return {
      groups,
      wrapResets: [],
      reason: groups.length ? 'OK' : `No valid local files for ${spec.asName || spec.offer}`
    };
  }
  if (spec.mediaSource === 'multi_lang') {
    const ml = await resolveMultiLangMediaGroups(spec);
    const dir = String((opts && opts.directionOverride) || spec.driveOrder || (opts && opts.acct && opts.acct.driveOrder) || 'asc').toLowerCase();
    if (dir === 'desc' && Array.isArray(ml.groups) && ml.groups.length > 1) {
      ml.groups = ml.groups.slice().reverse();
    }
    return ml;
  }

  const wantedNums = parseAdNumbersList(spec.driveAdNumbers);
  const plan = await resolveDualProductDrivePlan({
    product: spec.product || 'AT',
    offer: spec.offer,
    lang: spec.lang,
    adsCount: wantedNums.length ? wantedNums.length : (parseInt(spec.adsCount, 10) || 6),
    driveStartNum: parseInt(spec.driveStartNum, 10) || 1,
    explicitAdNumbers: wantedNums,
    acct: (opts && opts.acct) || null,
    adsetId: (opts && opts.adsetId) || spec.adsetId || '',
    directionOverride: (opts && opts.directionOverride) || spec.driveOrder || '',
    fetchProductGroups: (prod, offer, lang) => listFilesInDriveFolder(prod, offer, lang, 1)
  });

  if (spec && typeof spec === 'object') {
    spec._wrapResets = plan.wrapResets || [];
  }
  return {
    groups: plan.groups || [],
    wrapResets: plan.wrapResets || [],
    direction: plan.direction,
    reason: plan.reason || `No media files found for ${spec.product} / ${spec.offer} / ${spec.lang}`
  };
}

async function createAdsForAdSet(acct, spec, adsetId, emitProgress = () => { }, shouldStop = () => false, uploadCache = null) {
  let groups = Array.isArray(spec._preResolvedGroups) ? spec._preResolvedGroups : null;
  if (!groups) {
    const mediaRes = await resolveAdSetMediaGroups(spec, { acct, adsetId });
    groups = mediaRes.groups || [];
    if (!groups.length) {
      throw new Error(mediaRes.reason || `No media files found for ${spec.product} / ${spec.offer} / ${spec.lang}`);
    }
  }

  const pageId = await resolveAccountPageId(acct, shouldStop);
  const wantedNums = parseAdNumbersList(spec.driveAdNumbers);
  const toCreate = (wantedNums.length && spec.mediaSource !== 'top_ads') ? groups : groups.slice(0, spec.adsCount || 6);
  const partnerModes = resolvePartnershipModes(acct, spec.partnership);
  const cache = uploadCache instanceof Map ? uploadCache : new Map();
  const acctAtUrl = accountDestUrl(acct, 'AT');
  const acctMtUrl = accountDestUrl(acct, 'MT');
  const explicitCustomUrl = spec._explicitDestUrl ? String(spec._explicitDestUrl).trim() : '';

  // In-flight Promise cache avoids duplicate uploads when parallel ad sets/ads reference same file
  const uploadImgCached = (fileObj, bypassHashCache = false) => {
    const ck = `img:${acct.name}:${fileObj.id || fileObj.localPath || fileObj.name}`;
    if (!bypassHashCache && cache.has(ck)) return cache.get(ck);
    const p = uploadImageToMeta(acct, fileObj, shouldStop, { bypassHashCache }).catch(err => {
      cache.delete(ck);
      throw err;
    });
    cache.set(ck, p);
    return p;
  };
  const uploadVidCached = (fileObj, bypassHashCache = false) => {
    const ck = `vid:${acct.name}:${fileObj.id || fileObj.localPath || fileObj.name}`;
    if (!bypassHashCache && cache.has(ck)) return cache.get(ck);
    const p = uploadVideoToMeta(acct, fileObj, shouldStop, { bypassHashCache }).catch(err => {
      cache.delete(ck);
      throw err;
    });
    cache.set(ck, p);
    return p;
  };

  let doneCount = 0;
  const adFailures = [];
  const publishedGroups = [];
  const adSlots = await runBoundedPool(toCreate, 4, async (g, i) => {
    if (shouldStop()) throw new Error('Launch stopped by Emergency Stop.');
    const gProd = String(g._product || (String(spec.product || '').toUpperCase() === 'MT' ? 'MT' : 'AT')).toUpperCase();
    const baseAdName = g.isMultiLang
      ? `${gProd}_${spec.offer}_${g.langsTag || 'MultiLang'}_${g.num || (i + 1)}`
      : `${gProd}_${spec.offer}_${spec.lang}_${g.num}`;
    const slotIds = [];
    const groupAdCopy = getAdCopyForLang(spec.lang, gProd);
    const explicitNorm = normalizeUrlForCompare(explicitCustomUrl);
    const atNorm = normalizeUrlForCompare(acctAtUrl);
    const mtNorm = normalizeUrlForCompare(acctMtUrl);
    const defaultNorm = normalizeUrlForCompare(DEFAULT_LINK);
    const isCustomOverride = !!explicitCustomUrl
      && explicitNorm !== defaultNorm
      && !(gProd === 'MT' && acctMtUrl && explicitNorm === atNorm)
      && !(gProd === 'AT' && acctAtUrl && explicitNorm === mtNorm);
    const groupDestUrl = (isCustomOverride ? explicitCustomUrl : '')
      || (gProd === 'MT' ? (acctMtUrl || acctAtUrl || spec.destUrl) : (acctAtUrl || spec.destUrl))
      || DEFAULT_LINK;

    const resolveSingleItemSpec = async (sg, bypassCache = false, copyOverride = null) => {
      if (sg.isPair && sg.fb.type === 'image' && sg.ig.type === 'image') {
        const [fbHash, igHash] = await Promise.all([uploadImgCached(sg.fb, bypassCache), uploadImgCached(sg.ig, bypassCache)]);
        return { kind: 'pac_img', fbHash, igHash, copyOverride };
      }
      if (sg.isPair && sg.fb.type === 'video' && sg.ig.type === 'video') {
        const [fbVid, igVid] = await Promise.all([uploadVidCached(sg.fb, bypassCache), uploadVidCached(sg.ig, bypassCache)]);
        return { kind: 'pac_vid', fbVid, igVid, copyOverride };
      }
      if (sg.type === 'video' || (sg.isPair && (sg.fb.type === 'video' || sg.ig.type === 'video'))) {
        const vidTarget = (sg.isPair && (sg.fb.type === 'video' || sg.ig.type === 'video'))
          ? (sg.fb.type === 'video' ? sg.fb : sg.ig)
          : sg.primaryFile;
        const vidData = await uploadVidCached(vidTarget, bypassCache);
        return { kind: 'single_vid', vidData, copyOverride };
      }
      const imageHash = await uploadImgCached(sg.primaryFile, bypassCache);
      return { kind: 'single_img', imageHash, copyOverride };
    };

    const resolveGroupMediaSpec = async (bypassCache = false) => {
      if (g.isMultiLang && Array.isArray(g.items) && g.items.length) {
        if (g.items.length === 1) {
          const only = g.items[0];
          return resolveSingleItemSpec(only.group, bypassCache, getLocalizedCopyForLang(only.lang));
        }
        const isVid = g.type === 'video';
        const langEntries = await runBoundedPool(g.items, 2, async it => {
          const sg = it.group;
          if (isVid) {
            const vidTarget = (sg.isPair && (sg.fb.type === 'video' || sg.ig.type === 'video'))
              ? (sg.fb.type === 'video' ? sg.fb : sg.ig)
              : sg.primaryFile;
            const vidData = await uploadVidCached(vidTarget, bypassCache);
            return { lang: it.lang, localeId: it.localeId, videoId: vidData.videoId, thumbUrl: vidData.thumbUrl, thumbHash: vidData.thumbHash };
          }
          const imgTarget = sg.primaryFile || sg.fb || sg.ig;
          const imageHash = await uploadImgCached(imgTarget, bypassCache);
          return { lang: it.lang, localeId: it.localeId, imageHash };
        });
        return { kind: isVid ? 'multi_lang_vid' : 'multi_lang_img', langEntries };
      }
      return resolveSingleItemSpec(g, bypassCache);
    };

    const publishSingleAdPass = async (pm, mediaSpec) => {
      const adName = `${baseAdName}${pm.suffix}`;
      const effCopy = mediaSpec.copyOverride || groupAdCopy;
      let creativeId;
      if (mediaSpec.kind === 'multi_lang_img' || mediaSpec.kind === 'multi_lang_vid') {
        creativeId = await createMultiLangCreative(acct, {
          name: `${adName} Lang Creative`,
          pageId,
          sponsorPageId: pm.sponsorPageId,
          kind: mediaSpec.kind === 'multi_lang_vid' ? 'video' : 'image',
          langEntries: mediaSpec.langEntries,
          destUrl: groupDestUrl
        });
      } else if (mediaSpec.kind === 'pac_img') {
        creativeId = await createPACCreative(acct, {
          name: `${adName} PAC Creative`,
          pageId,
          sponsorPageId: pm.sponsorPageId,
          fbHash: mediaSpec.fbHash,
          igHash: mediaSpec.igHash,
          destUrl: groupDestUrl,
          copy: effCopy
        });
      } else if (mediaSpec.kind === 'pac_vid') {
        creativeId = await createVideoPACCreative(acct, {
          name: `${adName} Video PAC Creative`,
          pageId,
          sponsorPageId: pm.sponsorPageId,
          fbVid: mediaSpec.fbVid,
          igVid: mediaSpec.igVid,
          destUrl: groupDestUrl,
          copy: effCopy
        });
      } else if (mediaSpec.kind === 'single_vid') {
        creativeId = await createVideoCreative(acct, {
          name: `${adName} Video Creative`,
          pageId,
          sponsorPageId: pm.sponsorPageId,
          videoId: mediaSpec.vidData.videoId,
          thumbUrl: mediaSpec.vidData.thumbUrl,
          thumbHash: mediaSpec.vidData.thumbHash,
          destUrl: groupDestUrl,
          copy: effCopy
        });
      } else {
        creativeId = await createSingleCreative(acct, {
          name: `${adName} Creative`,
          pageId,
          sponsorPageId: pm.sponsorPageId,
          imageHash: mediaSpec.imageHash,
          destUrl: groupDestUrl,
          copy: effCopy
        });
      }

      const adPayload = {
        name: adName,
        adset_id: adsetId,
        creative: JSON.stringify({ creative_id: creativeId }),
        status: spec.launchStatus || 'ACTIVE'
      };
      let adRes = await metaRequest(`/${acct.id}/ads`, 'POST', adPayload, acct.token, 2, { accountName: acct.name, shouldStop });
      if (!adRes || !adRes.id) {
        const errMsg = parseMetaError(adRes);
        if (/1359036|too many adgroups/i.test(errMsg)) {
          emitProgress(`Quota cap hit (51,000). Auto-freeing 10 oldest paused ads on ${acct.name}...`);
          await freeAccountQuotaWithLock(acct, 10);
          await new Promise(r => setTimeout(r, 1500));
          adRes = await metaRequest(`/${acct.id}/ads`, 'POST', adPayload, acct.token, 2, { accountName: acct.name, shouldStop });
        }
        if (!adRes || !adRes.id) {
          throw new Error(`Failed to create ad ${i + 1} (${pm.label}): ${parseMetaError(adRes)}`);
        }
      }
      return String(adRes.id);
    };

    try {
      let mediaSpec = await resolveGroupMediaSpec(false);
      for (const pm of partnerModes) {
        if (shouldStop()) throw new Error('Launch stopped by Emergency Stop.');
        try {
          slotIds.push(await publishSingleAdPass(pm, mediaSpec));
        } catch (firstErr) {
          const em = firstErr.message || String(firstErr);
          if (/Emergency Stop|STOPPED/i.test(em)) throw firstErr;
          if (/1363041|1443226|invalid.*hash|image.*not.*found|video.*not.*found|does not exist|thumbnail/i.test(em)) {
            const subFiles = [g.fb, g.ig, g.primaryFile];
            if (g.isMultiLang && Array.isArray(g.items)) {
              g.items.forEach(it => { if (it && it.group) subFiles.push(it.group.fb, it.group.ig, it.group.primaryFile); });
            }
            subFiles.filter(Boolean).forEach(f => {
              if (f.id) {
                invalidateCachedAccountAsset(acct.name, 'img', f.id);
                invalidateCachedAccountAsset(acct.name, 'vid', f.id);
              }
            });
            mediaSpec = await resolveGroupMediaSpec(true);
            slotIds.push(await publishSingleAdPass(pm, mediaSpec));
          } else {
            throw firstErr;
          }
        }
      }
      doneCount++;
      if (slotIds.length) publishedGroups.push(g);
      emitProgress(`Uploaded ${doneCount}/${toCreate.length}: ${g.name}`);
      return slotIds;
    } catch (e) {
      if (/Emergency Stop|STOPPED/i.test(e.message || '')) throw e;
      if (slotIds.length) {
        adFailures.push(`${g.name} partial: ${e.message}`);
        return slotIds;
      }
      adFailures.push(`${g.name}: ${e.message}`);
      emitProgress(`⚠️ Skipped creative "${g.name}": ${e.message}`);
      return [];
    }
  });

  const createdAdIds = adSlots.flat().filter(Boolean);
  if (!createdAdIds.length) {
    throw new Error(adFailures[0] || `Failed to create any ads in "${spec.asName}"`);
  }
  if (spec.mediaSource !== 'local' && adsetId) {
    commitDriveMemorySelection(adsetId, acct.name, spec._wrapResets || [], publishedGroups, {
      product: spec.product === 'BOTH' ? 'AT' : (spec.product || 'AT'),
      offer: spec.offer,
      lang: spec.lang
    });
  }
  return createdAdIds;
}

/**
 * Pause extra ACTIVE ads in an ad set above maxActive (default 6),
 * prioritizing keeping preferredNums (in order) and newest ads active.
 */
async function trimAdsetActiveAdsToCap(acct, adsetId, maxActive = 6, preferredNums = [], shouldStop = () => false) {
  const cap = Math.max(1, parseInt(maxActive, 10) || 6);
  const actAcct = { ...acct, id: normalizeActId(acct.id) };
  const ads = [];
  await fetchAllMeta(
    `/${adsetId}/ads?fields=id,name,status,created_time&limit=200`,
    actAcct.token,
    row => ads.push(row),
    { accountName: actAcct.name, shouldStop }
  );
  const activeAds = ads.filter(a => a.status === 'ACTIVE');
  if (activeAds.length <= cap) {
    return { activeCount: activeAds.length, pausedCount: 0, pausedNames: [], keptNames: activeAds.map(a => a.name) };
  }

  const prefOrder = new Map();
  (Array.isArray(preferredNums) ? preferredNums : []).forEach((n, idx) => {
    const num = Number(n);
    if (Number.isFinite(num) && num > 0 && !prefOrder.has(num)) prefOrder.set(num, idx);
  });

  const extractNum = name => {
    const s = String(name || '').trim();
    const m = s.match(/(?:^|[_\s#-])(\d{1,5})(?:\s*\([^)]*\))?\s*$/) || s.match(/#(\d{1,5})\b/);
    return m ? parseInt(m[1], 10) : null;
  };

  const scored = activeAds.map(ad => {
    const num = extractNum(ad.name);
    const prefIdx = (num != null && prefOrder.has(num)) ? prefOrder.get(num) : 999999;
    return { ad, prefIdx, createdMs: new Date(ad.created_time || 0).getTime() };
  });
  scored.sort((a, b) => a.prefIdx - b.prefIdx || b.createdMs - a.createdMs);

  const toKeep = scored.slice(0, cap);
  const toPause = scored.slice(cap);
  const pausedNames = [];
  await runBoundedPool(toPause, 4, async ({ ad }) => {
    const res = await metaRequest(`/${ad.id}`, 'POST', { status: 'PAUSED' }, actAcct.token, 2, { accountName: actAcct.name, shouldStop, entityType: 'ad', entityId: ad.id });
    if (res && res.success) pausedNames.push(ad.name);
  });
  return {
    activeCount: activeAds.length - pausedNames.length,
    pausedCount: pausedNames.length,
    pausedNames,
    keptNames: toKeep.map(x => x.ad.name)
  };
}

// ─── SHARED HELPERS FOR PANEL CONTROL, ANALYZER & AD PUSHER ─────────────────

const convResolutionCache = new Map(); // acctName -> { ts, list }

async function resolveRealConversionsForAccount(acct, fallbackTerms = ['real purchase', 'real order']) {
  const cached = convResolutionCache.get(acct.name);
  if (cached && (Date.now() - cached.ts) < 6 * 3600 * 1000) return cached.list;

  const baseTerms = String(acct.realConv || fallbackTerms.join(','))
    .split(/[,;]+/)
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
  const out = baseTerms.slice();

  try {
    const res = await metaRequest(`/${acct.id}/customconversions?fields=id,name&limit=200`, 'GET', null, acct.token, 2, { accountName: acct.name });
    for (const c of (res && res.data) || []) {
      const nm = String(c.name || '').toLowerCase();
      if (baseTerms.some(t => nm.includes(t))) {
        out.push(`offsite_conversion.custom.${c.id}`);
      }
    }
    convResolutionCache.set(acct.name, { ts: Date.now(), list: out });
  } catch { }
  return out;
}

function sumRealActions(actions, matchList) {
  if (!Array.isArray(actions) || !actions.length || !Array.isArray(matchList) || !matchList.length) return 0;
  let total = 0;
  for (const a of actions) {
    const at = String(a.action_type || '').toLowerCase();
    if (matchList.some(m => at === m || at.includes(m))) {
      total += parseFloat(a.value || 0) || 0;
    }
  }
  return Math.round(total * 100) / 100;
}

function sanitizeTargetingAdvantageOff(tgtObj) {
  const tgt = tgtObj ? JSON.parse(JSON.stringify(tgtObj)) : {};
  if (Array.isArray(tgt.age_range) && tgt.age_range.length >= 2) {
    if (!tgt.age_min) tgt.age_min = tgt.age_range[0];
    if (!tgt.age_max) tgt.age_max = tgt.age_range[1];
  }
  delete tgt.age_range;
  delete tgt.exclusions;
  delete tgt.targeting_relaxation_types;
  delete tgt.targeting_optimization;
  delete tgt.audience_expansion;

  // Meta [2490392]: 'explore_home' in instagram_positions requires 'explore' to also be selected
  if (Array.isArray(tgt.instagram_positions)) {
    if (tgt.instagram_positions.includes('explore_home') && !tgt.instagram_positions.includes('explore')) {
      tgt.instagram_positions = [...tgt.instagram_positions, 'explore'];
    }
  }
  if (Array.isArray(tgt.facebook_positions)) {
    if (tgt.facebook_positions.includes('facebook_reels_overlay') && !tgt.facebook_positions.includes('facebook_reels')) {
      tgt.facebook_positions = [...tgt.facebook_positions, 'facebook_reels'];
    }
  }

  tgt.targeting_automation = { advantage_audience: 0, individual_setting: { geo: 0 } };
  return tgt;
}

// TEAM RULE: Pixel comes from Settings → Accounts & Quota. A copied ad set that carries a
// different pixel is switched to the account pixel (event type kept).
async function enforceAccountPixel(acct, adsetId, srcPromoted, shouldStop = () => false) {
  const want = String((acct && acct.pixel) || '').trim();
  if (!want || !adsetId) return { ok: true, changed: false };
  let po = srcPromoted;
  if (po === undefined || po === null) {
    const r = await metaRequest(`/${adsetId}?fields=promoted_object`, 'GET', null, acct.token, 1, { accountName: acct.name, shouldStop }).catch(() => null);
    po = r && r.promoted_object;
  }
  if (typeof po === 'string') { try { po = JSON.parse(po); } catch { po = null; } }
  if (!po || !po.pixel_id || String(po.pixel_id) === want) return { ok: true, changed: false };
  const fixed = { ...po, pixel_id: want };
  const r = await metaRequest(`/${adsetId}`, 'POST', { promoted_object: JSON.stringify(fixed) }, acct.token, 1, { accountName: acct.name, shouldStop });
  if (r && r.error) {
    console.warn(`[pixel] ${acct.name} ad set ${adsetId}: could not switch pixel ${po.pixel_id} → ${want}: ${parseMetaError(r)}`);
    return { ok: false, changed: false, error: parseMetaError(r) };
  }
  return { ok: true, changed: true, from: String(po.pixel_id) };
}

async function copyEmptyAdset(acct, origAdsetId, newName, desiredBudgetRs = null, shouldStop = () => false, opts = {}) {
  const bgtPaise = (desiredBudgetRs && desiredBudgetRs > 0) ? Math.round(Number(desiredBudgetRs) * 100) : null;
  const bidPaise = (opts && opts.bidRs && Number(opts.bidRs) > 0) ? Math.round(Number(opts.bidRs) * 100) : null;

  // Attempt native /copies first; read the source targeting at the same time (the copy has the same
  // targeting), so name + budget + bid + targeting fix go out as ONE update afterwards (2 steps, not 4)
  const srcTgtP = metaRequest(`/${origAdsetId}?fields=targeting,promoted_object`, 'GET', null, acct.token, 1, { accountName: acct.name, shouldStop }).catch(() => null);
  let copyRes = await metaRequest(`/${origAdsetId}/copies`, 'POST', { deep_copy: 'false', status_option: 'PAUSED' }, acct.token, 2, { accountName: acct.name, shouldStop });
  if (copyRes && copyRes.error && await freeQuotaForMetaError(acct, parseMetaError(copyRes), 20)) {
    await new Promise(r => setTimeout(r, 1200));
    copyRes = await metaRequest(`/${origAdsetId}/copies`, 'POST', { deep_copy: 'false', status_option: 'PAUSED' }, acct.token, 2, { accountName: acct.name, shouldStop });
  }
  const copiedId = copyRes && (copyRes.copied_adset_id || copyRes.id);
  if (copiedId) {
    const patch = { name: newName };
    if (bgtPaise) patch.daily_budget = String(bgtPaise);
    const roasVal = (opts && opts.roas && Number(opts.roas) > 0) ? Number(opts.roas) : null;
    // keep the ad set's own capped strategy (Cost Cap stays Cost Cap; uncapped defaults to Cost Cap)
    const cappedStrategy = /^(COST_CAP|LOWEST_COST_WITH_BID_CAP)$/.test(String((opts && opts.bidStrategy) || '')) ? opts.bidStrategy : 'COST_CAP';
    if (roasVal) {
      patch.optimization_goal = 'VALUE';
      patch.bid_strategy = 'LOWEST_COST_WITH_MIN_ROAS';
      patch.bid_constraints = JSON.stringify({ roas_average_floor: Math.round(roasVal * 10000) });
    } else if (bidPaise) {
      patch.bid_strategy = cappedStrategy;
      patch.bid_amount = String(bidPaise);
    }
    // Enforce individual_setting.geo = 0 & strip deprecated exclusions, in the same update
    const srcTgt = await srcTgtP;
    let tgtFixed = false;
    if (srcTgt && srcTgt.targeting) {
      const t = srcTgt.targeting;
      const geoFlag = t.targeting_automation && t.targeting_automation.individual_setting && t.targeting_automation.individual_setting.geo;
      if (geoFlag !== 0 || t.exclusions !== undefined || t.age_range !== undefined) {
        patch.targeting = JSON.stringify(sanitizeTargetingAdvantageOff(t));
      } else {
        tgtFixed = true; // already clean
      }
    }
    let upd = await metaRequest(`/${copiedId}`, 'POST', patch, acct.token, 1, { accountName: acct.name, shouldStop });
    if (patch.targeting) {
      if (upd && upd.error) {
        // combined update refused: send it without targeting; targeting is fixed separately below
        delete patch.targeting;
        upd = await metaRequest(`/${copiedId}`, 'POST', patch, acct.token, 1, { accountName: acct.name, shouldStop });
      } else {
        tgtFixed = true;
      }
    }
    if (upd && upd.error && (bgtPaise || bidPaise)) {
      const retryPatch = { name: newName };
      if (bidPaise && !/daily_budget/i.test(parseMetaError(upd))) {
        retryPatch.bid_strategy = cappedStrategy;
        retryPatch.bid_amount = String(bidPaise);
      } else if (bgtPaise && !/bid/i.test(parseMetaError(upd))) {
        retryPatch.daily_budget = String(bgtPaise);
      }
      const upd2 = await metaRequest(`/${copiedId}`, 'POST', retryPatch, acct.token, 1, { accountName: acct.name, shouldStop });
      if (upd2 && upd2.error) {
        await metaRequest(`/${copiedId}`, 'POST', { name: newName }, acct.token, 1, { accountName: acct.name, shouldStop });
      }
    }
    // Pixel always from Settings → Accounts & Quota: fix the copy if the source used another pixel
    await enforceAccountPixel(acct, copiedId, srcTgt && srcTgt.promoted_object, shouldStop);
    // Fallback (source targeting unreadable or combined update refused): old separate check
    if (!tgtFixed) try {
      const cTgt = await metaRequest(`/${copiedId}?fields=targeting`, 'GET', null, acct.token, 1, { accountName: acct.name, shouldStop });
      if (cTgt && cTgt.targeting) {
        const curGeoFlag = cTgt.targeting.targeting_automation && cTgt.targeting.targeting_automation.individual_setting && cTgt.targeting.targeting_automation.individual_setting.geo;
        const hasExcl = cTgt.targeting.exclusions !== undefined;
        if (curGeoFlag !== 0 || hasExcl) {
          await metaRequest(`/${copiedId}`, 'POST', { targeting: JSON.stringify(sanitizeTargetingAdvantageOff(cTgt.targeting)) }, acct.token, 1, { accountName: acct.name, shouldStop });
        }
      }
    } catch {}
    return String(copiedId);
  }

  // Fallback: manual clone from source ad set fields
  const src = await metaRequest(
    `/${origAdsetId}?fields=campaign_id,billing_event,optimization_goal,bid_amount,bid_strategy,bid_constraints,daily_budget,lifetime_budget,targeting,promoted_object,destination_type,attribution_spec,pacing_type`,
    'GET',
    null,
    acct.token,
    2,
    { accountName: acct.name, shouldStop }
  );
  if (!src || !src.campaign_id) {
    const fallbackErr = (src && src.error) ? ` | Fallback read: ${parseMetaError(src)}` : '';
    throw new Error(`Failed copying ad set: ${parseMetaError(copyRes || src)}${fallbackErr}`);
  }

  const payload = {
    name: newName,
    campaign_id: src.campaign_id,
    billing_event: src.billing_event || 'IMPRESSIONS',
    optimization_goal: src.optimization_goal || 'OFFSITE_CONVERSIONS',
    status: 'PAUSED'
  };
  if (bgtPaise && (src.daily_budget || !src.lifetime_budget)) payload.daily_budget = String(bgtPaise);
  else if (src.daily_budget) payload.daily_budget = src.daily_budget;
  else if (src.lifetime_budget) payload.lifetime_budget = src.lifetime_budget;

  const srcGoalUpper = String(src.optimization_goal || '').toUpperCase();
  const srcStratUpper = String(src.bid_strategy || '').toUpperCase();
  const isSrcRoas = srcGoalUpper === 'VALUE' || srcGoalUpper === 'ADVERTISER_SILOED_VALUE' || srcStratUpper === 'LOWEST_COST_WITH_MIN_ROAS';
  if (isSrcRoas) {
    payload.optimization_goal = srcGoalUpper === 'ADVERTISER_SILOED_VALUE' ? 'ADVERTISER_SILOED_VALUE' : 'VALUE';
    delete payload.bid_amount;
    if (src.bid_constraints) {
      payload.bid_constraints = typeof src.bid_constraints === 'string' ? src.bid_constraints : JSON.stringify(src.bid_constraints);
      if (src.daily_budget || payload.daily_budget) payload.bid_strategy = 'LOWEST_COST_WITH_MIN_ROAS';
    } else if (src.daily_budget || payload.daily_budget) {
      payload.bid_strategy = 'LOWEST_COST_WITHOUT_CAP';
    }
  } else if (bidPaise) {
    payload.bid_strategy = /^(COST_CAP|LOWEST_COST_WITH_BID_CAP)$/.test(String(src.bid_strategy || (opts && opts.bidStrategy) || '')) ? (src.bid_strategy || opts.bidStrategy) : 'COST_CAP';
    payload.bid_amount = String(bidPaise);
  } else {
    if (src.bid_amount) payload.bid_amount = src.bid_amount;
    if (src.bid_strategy && (!/^(COST_CAP|LOWEST_COST_WITH_BID_CAP)$/.test(srcStratUpper) || src.bid_amount)) {
      payload.bid_strategy = src.bid_strategy;
    } else if (srcStratUpper && /^(COST_CAP|LOWEST_COST_WITH_BID_CAP)$/.test(srcStratUpper) && !src.bid_amount) {
      payload.bid_strategy = 'LOWEST_COST_WITHOUT_CAP';
    }
  }
  if (src.destination_type && src.destination_type !== 'UNDEFINED') payload.destination_type = src.destination_type;
  if (src.promoted_object) {
    const po = typeof src.promoted_object === 'string' ? JSON.parse(src.promoted_object) : { ...src.promoted_object };
    if (acct.pixel && po.pixel_id) po.pixel_id = String(acct.pixel); // account pixel wins
    payload.promoted_object = JSON.stringify(po);
  }
  if (src.attribution_spec) payload.attribution_spec = typeof src.attribution_spec === 'string' ? src.attribution_spec : JSON.stringify(src.attribution_spec);
  if (src.pacing_type) payload.pacing_type = typeof src.pacing_type === 'string' ? src.pacing_type : JSON.stringify(src.pacing_type);
  let sanitizedTgt = null;
  if (src.targeting) {
    const rawTgt = typeof src.targeting === 'string' ? JSON.parse(src.targeting) : src.targeting;
    sanitizedTgt = sanitizeTargetingAdvantageOff(rawTgt);
    payload.targeting = JSON.stringify(sanitizedTgt);
  }

  let created = await metaRequest(`/${acct.id}/adsets`, 'POST', payload, acct.token, 2, { accountName: acct.name, shouldStop });
  if (created && created.error && await freeQuotaForMetaError(acct, parseMetaError(created), 20)) {
    await new Promise(r => setTimeout(r, 1200));
    created = await metaRequest(`/${acct.id}/adsets`, 'POST', payload, acct.token, 1, { accountName: acct.name, shouldStop });
  }
  if (created && created.error && payload.daily_budget && /budget|cbo|campaign.*budget|1885252/i.test(parseMetaError(created))) {
    delete payload.daily_budget;
    delete payload.lifetime_budget;
    created = await metaRequest(`/${acct.id}/adsets`, 'POST', payload, acct.token, 1, { accountName: acct.name, shouldStop });
  }
  if (created && created.error && sanitizedTgt && /3858492|exclusions/i.test(parseMetaError(created))) {
    const cleanTgt = sanitizeTargetingAdvantageOff(sanitizedTgt);
    delete cleanTgt.exclusions;
    created = await metaRequest(
      `/${acct.id}/adsets`,
      'POST',
      { ...payload, targeting: JSON.stringify(cleanTgt) },
      acct.token,
      1,
      { accountName: acct.name, shouldStop }
    );
  }
  if (created && created.error && sanitizedTgt && /2490392|explore_home|instagram explore|placement|positions/i.test(parseMetaError(created))) {
    const fallbackTgt = JSON.parse(JSON.stringify(sanitizedTgt));
    if (Array.isArray(fallbackTgt.instagram_positions)) {
      fallbackTgt.instagram_positions = fallbackTgt.instagram_positions.filter(p => p !== 'explore_home');
      if (!fallbackTgt.instagram_positions.includes('stream')) fallbackTgt.instagram_positions.unshift('stream');
    }
    created = await metaRequest(
      `/${acct.id}/adsets`,
      'POST',
      { ...payload, targeting: JSON.stringify(fallbackTgt) },
      acct.token,
      1,
      { accountName: acct.name, shouldStop }
    );
    if (created && created.error && /2490392|placement|positions/i.test(parseMetaError(created))) {
      applyPlacements(fallbackTgt, 'Feed + Story + Reels');
      created = await metaRequest(
        `/${acct.id}/adsets`,
        'POST',
        { ...payload, targeting: JSON.stringify(fallbackTgt) },
        acct.token,
        1,
        { accountName: acct.name, shouldStop }
      );
    }
  }
  if (!created || !created.id) throw new Error(`Failed copying ad set: ${parseMetaError(created)}`);
  return String(created.id);
}

function stripShoppingTagsFromStory(story) {
  if (!story || typeof story !== 'object') return;
  delete story.product_tags;
  if (story.link_data) {
    delete story.link_data.product_tags;
    delete story.link_data.tagged_products;
    delete story.link_data.retailer_item_ids;
  }
  if (story.video_data) {
    delete story.video_data.product_tags;
    delete story.video_data.tagged_products;
  }
}

async function sanitizeAndRecreateCreative(acct, crId, adName, shouldStop = () => false, opts = {}) {
  try {
    const cr = await metaRequest(`/${crId}?fields=name,object_story_spec,asset_feed_spec,branded_content_sponsor_page_id`, 'GET', null, acct.token, 2, { accountName: acct.name, shouldStop });
    if (!cr || !cr.object_story_spec) return null;

    const story = JSON.parse(JSON.stringify(cr.object_story_spec));
    story.page_id = await resolveAccountPageId(acct, shouldStop);
    if (acct.ig) story.instagram_user_id = acct.ig;

    const crProd = String((opts && opts.product) || productOfName(adName) || 'AT').toUpperCase();
    const crFallbackUrl = accountDestUrl(acct, crProd) || DEFAULT_LINK;
    if (story.video_data) {
      delete story.video_data.page_welcome_message;
      delete story.video_data.message_extensions;
      if (story.video_data.image_url && story.video_data.image_hash) delete story.video_data.image_hash;
      if (!story.video_data.image_url && !story.video_data.image_hash && story.video_data.video_id) {
        const thRes = await metaRequest(`/${story.video_data.video_id}/thumbnails?fields=uri,is_preferred`, 'GET', null, acct.token, 1, { accountName: acct.name, shouldStop });
        if (thRes && thRes.data && thRes.data.length) {
          story.video_data.image_url = (thRes.data.find(x => x.is_preferred) || thRes.data[0]).uri || '';
        }
        if (!story.video_data.image_url) {
          const fbHash = await getAccountFallbackImageHash(acct);
          if (fbHash) story.video_data.image_hash = fbHash;
        }
      }
      if (story.video_data.call_to_action) {
        if (story.video_data.call_to_action.type === 'WHATSAPP_MESSAGE') story.video_data.call_to_action.type = 'ORDER_NOW';
        if (!story.video_data.call_to_action.value || !story.video_data.call_to_action.value.link) {
          story.video_data.call_to_action.value = { link: crFallbackUrl };
        }
      }
    }

    if (story.link_data) {
      delete story.link_data.page_welcome_message;
      delete story.link_data.message_extensions;
      if (story.link_data.call_to_action) {
        if (story.link_data.call_to_action.type === 'WHATSAPP_MESSAGE') story.link_data.call_to_action.type = 'ORDER_NOW';
        if (!story.link_data.call_to_action.value || !story.link_data.call_to_action.value.link) {
          story.link_data.call_to_action.value = { link: story.link_data.link || crFallbackUrl };
        }
      }
    }

    // Account link wins (Settings → Accounts & Quota; MT uses mtDestUrl when set)
    const forcedUrl = effectiveDestUrl(acct, (opts && opts.destUrl) || storyDestUrl(story, cr.asset_feed_spec), crProd);
    applyDestUrlToStory(story, forcedUrl);

    stripShoppingTagsFromStory(story);
    const mediaKind = (story.video_data || (cr.asset_feed_spec && Array.isArray(cr.asset_feed_spec.videos) && cr.asset_feed_spec.videos.length)) ? 'video' : 'image';
    const payload = {
      name: `${adName} (Clean)`,
      object_story_spec: JSON.stringify(story),
      contextual_multi_ads: JSON.stringify({ enroll_status: 'OPT_OUT' }),
      degrees_of_freedom_spec: JSON.stringify(buildAdvantagePlusCreativeSpec(mediaKind))
    };
    if (opts && opts.overrideSponsorPageId !== undefined) {
      if (opts.overrideSponsorPageId) payload.branded_content_sponsor_page_id = String(opts.overrideSponsorPageId);
    } else if (getAccountPartnerState(acct) === 'on') {
      const sp = resolvePartnershipSponsor(acct);
      if (sp) payload.branded_content_sponsor_page_id = String(sp);
    }
    if (cr.asset_feed_spec && typeof cr.asset_feed_spec === 'object') {
      const afs = JSON.parse(JSON.stringify(cr.asset_feed_spec));
      delete afs.message_extensions;
      delete afs.page_welcome_message;
      delete afs.product_tags;
      if (Array.isArray(afs.call_to_action_types)) {
        afs.call_to_action_types = afs.call_to_action_types.map(t => (t === 'WHATSAPP_MESSAGE' ? 'ORDER_NOW' : t));
      }
      if (Array.isArray(afs.link_urls) && afs.link_urls.length) afs.link_urls = afs.link_urls.map(x => ({ ...x, website_url: forcedUrl }));
      if (Object.keys(afs).length > 0) {
        payload.asset_feed_spec = JSON.stringify(afs);
      }
    }
    let newCr = await createCreativeWithFallback(acct, payload).catch(() => null);
    if (!newCr && story.instagram_user_id) {
      const storyNoIg = JSON.parse(JSON.stringify(story));
      delete storyNoIg.instagram_user_id;
      newCr = await createCreativeWithFallback(acct, { ...payload, object_story_spec: JSON.stringify(storyNoIg) }).catch(() => null);
    }
    return newCr ? String(newCr) : null;
  } catch {
    return null;
  }
}

// Reuse a creative only when BOTH its partnership and its link already match the account settings;
// otherwise make a fresh copy with the account's sponsor + Destination URL.
async function ensureCreativePartnership(acct, crId, adName, wantSponsorPageId = null, shouldStop = () => false, knownSponsor = undefined, product = '') {
  if (!crId) return '';
  const crProd = String(product || productOfName(adName) || 'AT').toUpperCase();
  const wantUrl = accountDestUrl(acct, crProd);
  let curSponsor = knownSponsor;
  let curUrl = null;
  if (curSponsor === undefined || wantUrl) {
    const cr = await metaRequest(`/${crId}?fields=branded_content_sponsor_page_id,object_story_spec,asset_feed_spec{link_urls}`, 'GET', null, acct.token, 1, { accountName: acct.name, shouldStop }).catch(() => null);
    if (cr && !cr.error) {
      curSponsor = cr.branded_content_sponsor_page_id ? String(cr.branded_content_sponsor_page_id) : '';
      curUrl = storyDestUrl(cr.object_story_spec || {}, cr.asset_feed_spec);
    } else if (curSponsor === undefined) {
      curSponsor = '';
    }
  }
  const want = wantSponsorPageId ? String(wantSponsorPageId) : '';
  const urlOk = !wantUrl || curUrl === null || curUrl === '' || normalizeUrlForCompare(curUrl) === normalizeUrlForCompare(wantUrl);
  if (String(curSponsor || '') === want && urlOk) {
    return String(crId);
  }
  const cleanCr = await sanitizeAndRecreateCreative(acct, crId, adName, shouldStop, { overrideSponsorPageId: want || null, product: crProd });
  return cleanCr ? String(cleanCr) : String(crId);
}

async function updateAdStatusWithCreativeFallback(acct, adId, nextStatus, adName = '', shouldStop = () => false, entityType = 'ad') {
  const res = await metaRequest(`/${adId}`, 'POST', { status: nextStatus }, acct.token, 2, { accountName: acct.name, shouldStop, entityType, entityId: adId });
  if (res && !res.error) return { ok: true, cleaned: false };
  const errMsg = parseMetaError(res);
  if (/2446880|whatsapp|page_welcome_message|message_extensions|1487790/i.test(errMsg)) {
    const adInfo = await metaRequest(`/${adId}?fields=creative{id}`, 'GET', null, acct.token, 1, { accountName: acct.name, shouldStop });
    const crId = adInfo && adInfo.creative && adInfo.creative.id;
    const cleanCr = crId ? await sanitizeAndRecreateCreative(acct, crId, adName || `Ad ${adId}`, shouldStop) : null;
    if (cleanCr) {
      const retry = await metaRequest(
        `/${adId}`,
        'POST',
        { status: nextStatus, creative: JSON.stringify({ creative_id: cleanCr }) },
        acct.token,
        1,
        { accountName: acct.name, shouldStop, entityType, entityId: adId }
      );
      if (retry && !retry.error) return { ok: true, cleaned: true };
      throw new Error(parseMetaError(retry));
    }
  }
  throw new Error(errMsg);
}

async function resolveTemplateIdentity(acct, adsetId, langHint = 'English', shouldStop = () => false, product = '') {
  let adsRes = await metaRequest(`/${adsetId}/ads?fields=id,status,effective_status,creative{id,object_story_spec,asset_feed_spec,branded_content_sponsor_page_id}&limit=10`, 'GET', null, acct.token, 2, { accountName: acct.name, shouldStop });
  let ads = (adsRes && adsRes.data) || [];

  // Graceful fallback if copied ad set has 0 ads: check parent campaign, then recent active account ads
  if (!ads.length) {
    const asInfo = await metaRequest(`/${adsetId}?fields=campaign_id`, 'GET', null, acct.token, 1, { accountName: acct.name, shouldStop });
    if (asInfo && asInfo.campaign_id) {
      const cAds = await metaRequest(`/${asInfo.campaign_id}/ads?fields=id,status,effective_status,creative{id,object_story_spec,asset_feed_spec,branded_content_sponsor_page_id}&limit=10`, 'GET', null, acct.token, 1, { accountName: acct.name, shouldStop });
      ads = (cAds && cAds.data) || [];
    }
  }
  if (!ads.length) {
    const acctAds = await metaRequest(`/${acct.id}/ads?fields=id,status,effective_status,creative{id,object_story_spec,asset_feed_spec,branded_content_sponsor_page_id}&effective_status=${encodeURIComponent('["ACTIVE"]')}&limit=5`, 'GET', null, acct.token, 1, { accountName: acct.name, shouldStop });
    ads = (acctAds && acctAds.data) || [];
  }

  const pick = ads.find(a => a.effective_status === 'ACTIVE') || ads[0];
  const cr = (pick && pick.creative) || {};
  const story = cr.object_story_spec || {};
  const afs = cr.asset_feed_spec || {};
  const linkData = story.link_data || {};
  const videoData = story.video_data || {};

  const fallbackCopy = getAdCopyForLang(langHint, product || 'AT');
  const primaryText = linkData.message || videoData.message || (afs.bodies && afs.bodies[0] && afs.bodies[0].text) || fallbackCopy.primaryText;
  const headline = linkData.name || videoData.title || (afs.titles && afs.titles[0] && afs.titles[0].text) || fallbackCopy.headline;
  const description = linkData.description || videoData.link_description || (afs.descriptions && afs.descriptions[0] && afs.descriptions[0].text) || fallbackCopy.description || '';
  const ctaObj = linkData.call_to_action || videoData.call_to_action || {};
  const cta = (ctaObj.type && ctaObj.type !== 'WHATSAPP_MESSAGE') ? ctaObj.type : ((afs.call_to_action_types && afs.call_to_action_types[0]) || fallbackCopy.cta || 'ORDER_NOW');
  const destUrl = effectiveDestUrl(acct, (ctaObj.value && ctaObj.value.link) || linkData.link || (afs.link_urls && afs.link_urls[0] && afs.link_urls[0].website_url), product || 'AT');

  const hasSponsorInTemplate = !!(cr.branded_content_sponsor_page_id || (story.page_id && story.page_id === DEFAULT_SPONSOR_PAGE && acct.page !== DEFAULT_SPONSOR_PAGE));
  const sponsorPageId = resolvePartnershipSponsor(acct);

  return {
    pageId: acct.page || story.page_id || await resolveAccountPageId(acct, shouldStop),
    igId: acct.ig || story.instagram_user_id || '',
    sponsorPageId,
    hasSponsorInTemplate,
    destUrl,
    copy: { primaryText, headline, description, cta }
  };
}

async function auditCatalogAdSets() {
  const st = loadStore();
  const rows = [];
  let scanned = 0;

  const accts = Object.values(st.accounts).filter(a => a && a.token && a.id);
  await mapAccountsBounded(accts, async acct => {
    const url = `/${acct.id}/adsets?fields=id,name,effective_status,campaign_id,campaign{name},promoted_object&effective_status=${encodeURIComponent('["ACTIVE","PAUSED"]')}&limit=100`;
    const res = await metaRequest(url, 'GET', null, acct.token, 2, { accountName: acct.name });
    if (res && res.data) {
      scanned += res.data.length;
      res.data.forEach(as => {
        const po = as.promoted_object || {};
        if (po.product_catalog_id || po.product_set_id) {
          rows.push({
            account: acct.name,
            campaignName: (as.campaign && as.campaign.name) || '',
            adsetName: as.name || '',
            adsetId: String(as.id),
            status: as.effective_status || '',
            catalogId: po.product_catalog_id || '',
            productSetId: po.product_set_id || ''
          });
        }
      });
    }
  }, 3);

  return { ok: true, totalScanned: scanned, catalogAdsets: rows };
}

module.exports = {
  parseMetaError,
  normalizeActId,
  trimAdsetActiveAdsToCap,
  metaRequest,
  metaUploadMultipart,
  fetchAllMeta,
  verifyAccountHealth,
  searchLocationsInMeta,
  lookupPinCodesInMeta,
  clearGeoCache,
  verifyLocationDetails,
  verifyIGKeywords,
  resolveGeo,
  resolveExcludeGeo,
  buildGeoFromItems,
  mergeGeoSpecs,
  resolveIGTargeting,
  freeAccountQuota,
  freeAccountAdSetQuota,
  freeAccountAdSetQuotaWithLock,
  freeQuotaForMetaError,
  rollbackEmptyCampaign,
  deleteCampaignCompletely,
  rollbackEmptyAdSet,
  deleteAdSetCompletely,
  fetchCampaignResumeState,
  resolveAccountPageId,
  resolveAdSetMediaGroups,
  resolveMultiLangMediaGroups,
  createMultiLangCreative,
  runBoundedPool,
  createCampaignShell,
  createAdSet,
  createAdsForAdSet,
  auditCatalogAdSets,
  resolveRealConversionsForAccount,
  sumRealActions,
  sanitizeTargetingAdvantageOff,
  copyEmptyAdset,
  sanitizeAndRecreateCreative,
  ensureCreativePartnership,
  updateAdStatusWithCreativeFallback,
  resolveTemplateIdentity,
  getAccountFallbackImageHash,
  uploadImageToMeta,
  uploadVideoToMeta,
  createCreativeWithFallback,
  createSingleCreative,
  createVideoCreative,
  createPACCreative,
  createVideoPACCreative,
  resolvePartnershipSponsor,
  resolvePartnershipModes,
  getAccountPartnerState,
  resolveAccountPolicyPasses,
  freeAccountQuotaWithLock,
  getAdCopyForLang,
  computeCampName,
  computeAdsetName,
  extractNumericId,
  applyPlacements,
  resolveValueRuleSetId,
  buildAdvantagePlusCreativeSpec,
  adSetHasVideoMedia,
  DEFAULT_LINK,
  accountDestUrl,
  effectiveDestUrl,
  enforceAccountPixel
};
