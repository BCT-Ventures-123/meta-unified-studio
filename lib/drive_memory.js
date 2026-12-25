'use strict';

/**
 * Permanent Drive Memory & Direction Selector
 * Tracks which Drive creative numbers have been pushed into each Ad Set
 * (keyed per product + offer + lang), supports Top->Bottom (asc) and Bottom->Top (desc)
 * per account with cycle wrap-around, and 50/50 AT+MT dual-product splitting.
 */
const fs = require('fs');
const path = require('path');
const { DATA_DIR, ensureDirs, atomicWriteJson } = require('./store');

const MEMORY_PATH = path.join(DATA_DIR, 'drive-memory.json');

let cachedMem = null;
let flushTimer = null;
let dirty = false;

function normalizeDriveOrder(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (/^(desc|bottom|bottom_to_top|bottom-to-top|reverse|down|b2t)$/.test(s)) return 'desc';
  return 'asc';
}

function makeEntryKey(product, offer, lang) {
  const p = String(product || 'AT').trim().toUpperCase();
  const o = String(offer || '').trim().toLowerCase();
  const l = String(lang || '').trim().toLowerCase();
  return `${p}::${o}::${l}`;
}

function loadDriveMemory() {
  ensureDirs();
  if (cachedMem) return cachedMem;
  if (fs.existsSync(MEMORY_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(MEMORY_PATH, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        cachedMem = {
          adsets: (parsed.adsets && typeof parsed.adsets === 'object') ? parsed.adsets : {}
        };
        return cachedMem;
      }
    } catch {}
  }
  cachedMem = { adsets: {} };
  return cachedMem;
}

function flushDriveMemorySync() {
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
  if (!dirty || !cachedMem) return;
  dirty = false;
  try { atomicWriteJson(MEMORY_PATH, cachedMem, { compact: true }); } catch {}
}

function scheduleDriveMemoryFlush() {
  dirty = true;
  if (flushTimer) return;
  flushTimer = setTimeout(flushDriveMemorySync, 500);
  if (flushTimer.unref) flushTimer.unref();
}

for (const sig of ['SIGINT', 'SIGTERM', 'beforeExit']) {
  try { process.on(sig, () => { try { flushDriveMemorySync(); } catch {} }); } catch {}
}

function getAdsetDriveEntry(adsetId, product, offer, lang) {
  const id = String(adsetId || '').trim();
  if (!id) return { usedNums: [], cycle: 1, updatedAt: '' };
  const mem = loadDriveMemory();
  const asObj = mem.adsets[id];
  if (!asObj || !asObj.entries) return { usedNums: [], cycle: 1, updatedAt: '' };
  const key = makeEntryKey(product, offer, lang);
  const ent = asObj.entries[key];
  if (ent) {
    return {
      usedNums: Array.isArray(ent.usedNums) ? ent.usedNums.map(Number).filter(n => n > 0) : [],
      cycle: Number(ent.cycle) || 1,
      updatedAt: ent.updatedAt || ''
    };
  }
  // Also allow lookup by same product ignoring small folder name normalization differences
  const pPrefix = `${String(product || 'AT').trim().toUpperCase()}::`;
  for (const [k, v] of Object.entries(asObj.entries)) {
    if (k.startsWith(pPrefix) && v && Array.isArray(v.usedNums) && v.usedNums.length) {
      return {
        usedNums: v.usedNums.map(Number).filter(n => n > 0),
        cycle: Number(v.cycle) || 1,
        updatedAt: v.updatedAt || ''
      };
    }
  }
  return { usedNums: [], cycle: 1, updatedAt: '' };
}

function ensureAdsetEntrySlot(adsetId, { account = '', product = 'AT', offer = '', lang = '' } = {}) {
  const id = String(adsetId || '').trim();
  const mem = loadDriveMemory();
  if (!mem.adsets[id]) {
    mem.adsets[id] = { account: String(account || '').toUpperCase(), entries: {} };
  } else if (account && !mem.adsets[id].account) {
    mem.adsets[id].account = String(account || '').toUpperCase();
  }
  const key = makeEntryKey(product, offer, lang);
  if (!mem.adsets[id].entries[key]) {
    mem.adsets[id].entries[key] = { usedNums: [], cycle: 1, updatedAt: '' };
  }
  return mem.adsets[id].entries[key];
}

function resetAdsetDriveCycle(adsetId, { account = '', product = 'AT', offer = '', lang = '', keepLiveNums = [] } = {}) {
  const id = String(adsetId || '').trim();
  if (!id) return;
  const ent = ensureAdsetEntrySlot(id, { account, product, offer, lang });
  const keep = Array.from(new Set((keepLiveNums || []).map(Number).filter(n => n > 0)));
  ent.usedNums = keep;
  ent.cycle = (Number(ent.cycle) || 1) + 1;
  ent.updatedAt = new Date().toISOString();
  scheduleDriveMemoryFlush();
}

function recordAdsetDrivePushed(adsetId, { account = '', product = 'AT', offer = '', lang = '', nums = [] } = {}) {
  const id = String(adsetId || '').trim();
  const cleanNums = (nums || []).map(Number).filter(n => n > 0);
  if (!id || !cleanNums.length) return;
  const ent = ensureAdsetEntrySlot(id, { account, product, offer, lang });
  const set = new Set((ent.usedNums || []).map(Number).filter(n => n > 0));
  for (const n of cleanNums) set.add(n);
  ent.usedNums = Array.from(set);
  ent.updatedAt = new Date().toISOString();
  scheduleDriveMemoryFlush();
}

function clearAdsetDriveMemory(adsetId = '') {
  const mem = loadDriveMemory();
  if (adsetId) {
    delete mem.adsets[String(adsetId).trim()];
  } else {
    mem.adsets = {};
  }
  scheduleDriveMemoryFlush();
  flushDriveMemorySync();
}

function getDriveMemoryStats() {
  const mem = loadDriveMemory();
  const ids = Object.keys(mem.adsets || {});
  let entries = 0;
  let totalNums = 0;
  for (const id of ids) {
    const ents = (mem.adsets[id] && mem.adsets[id].entries) || {};
    for (const k of Object.keys(ents)) {
      entries++;
      totalNums += Array.isArray(ents[k].usedNums) ? ents[k].usedNums.length : 0;
    }
  }
  return { adsets: ids.length, entries, totalNums };
}

/**
 * Picks the next ordered media groups for one product + ad set using direction (asc/desc),
 * Drive Memory (skipping previously used numbers even if newly higher numbers appear like 110),
 * and automatic wrap-around when reaching the end (1 or max).
 */
function selectNextDriveGroups({
  adsetId = '',
  acct = null,
  product = 'AT',
  offer = '',
  lang = '',
  availableGroups = [],
  existingLiveNums = [],
  existingAnyNums = [],
  count = 6,
  explicitAdNumbers = [],
  driveStartNum = 1,
  directionOverride = ''
} = {}) {
  const direction = normalizeDriveOrder(directionOverride || (acct && acct.driveOrder) || 'asc');
  const want = Math.max(0, parseInt(count, 10) || 0);
  const avail = Array.isArray(availableGroups) ? availableGroups : [];

  const byNum = new Map();
  for (const g of avail) {
    const n = Number(g && g.num);
    if (n > 0 && !byNum.has(n)) byNum.set(n, g);
  }

  const explicit = (Array.isArray(explicitAdNumbers) ? explicitAdNumbers : [])
    .map(Number)
    .filter(n => n > 0);
  if (explicit.length) {
    const chosen = explicit.map(n => byNum.get(n)).filter(Boolean).map(g => ({ ...g, _product: product }));
    return { chosen, direction, wrapped: false, keepLiveNums: [], usedMemoryCount: 0, availableCount: avail.length };
  }
  if (!avail.length || want === 0) {
    return { chosen: [], direction, wrapped: false, keepLiveNums: [], usedMemoryCount: 0, availableCount: avail.length };
  }

  let orderedGroups = direction === 'desc'
    ? avail.slice().sort((a, b) => Number(b.num) - Number(a.num))
    : avail.slice().sort((a, b) => Number(a.num) - Number(b.num));

  // For brand-new launches in asc mode where user explicitly picked a Start # > 1, start from >= Start # and wrap
  const startNum = parseInt(driveStartNum, 10) || 1;
  if (!adsetId && direction === 'asc' && startNum > 1) {
    const head = orderedGroups.filter(g => Number(g.num) >= startNum);
    const tail = orderedGroups.filter(g => Number(g.num) < startNum);
    orderedGroups = [...head, ...tail];
  } else if (!adsetId && direction === 'desc' && startNum > 1) {
    // Wait: only rotate desc if user explicitly passed a ceiling; default startNum=1 starts cleanly from top max
  }

  const memEntry = adsetId ? getAdsetDriveEntry(adsetId, product, offer, lang) : { usedNums: [], cycle: 1 };
  const liveSet = new Set((existingLiveNums || []).map(Number).filter(n => n > 0));
  const usedSet = new Set([
    ...(memEntry.usedNums || []).map(Number).filter(n => n > 0),
    ...(existingAnyNums || []).map(Number).filter(n => n > 0)
  ]);

  const unused = orderedGroups.filter(g => !usedSet.has(Number(g.num)));
  if (unused.length >= want) {
    const chosen = unused.slice(0, want).map(g => ({ ...g, _product: product }));
    return {
      chosen,
      direction,
      wrapped: false,
      keepLiveNums: Array.from(liveSet),
      usedMemoryCount: usedSet.size,
      availableCount: unused.length
    };
  }

  // Reached end (1 in desc or max in asc): take remaining unused, then wrap around skipping only currently LIVE ads
  const chosen = unused.map(g => ({ ...g, _product: product }));
  const pickedNums = new Set(chosen.map(g => Number(g.num)));
  const remainingNeeded = want - chosen.length;
  const recycledPool = orderedGroups.filter(g => !liveSet.has(Number(g.num)) && !pickedNums.has(Number(g.num)));
  for (const g of recycledPool.slice(0, remainingNeeded)) {
    chosen.push({ ...g, _product: product });
  }

  return {
    chosen,
    direction,
    wrapped: true,
    keepLiveNums: Array.from(liveSet),
    usedMemoryCount: usedSet.size,
    availableCount: unused.length + recycledPool.length
  };
}

/**
 * Resolves media groups for AT, MT, or BOTH (50/50 split, prioritizing AT over MT),
 * honoring account drive direction, Drive Memory, and wrap-around.
 */
async function resolveDualProductDrivePlan({
  product = 'AT',
  offer = '',
  lang = '',
  adsCount = 6,
  driveStartNum = 1,
  explicitAdNumbers = [],
  acct = null,
  adsetId = '',
  directionOverride = '',
  fetchProductGroups, // async (prod, offer, lang) => { files, offerName, langFolderName, reason }
  existingLiveByProd = null, // { AT: number[], MT: number[], ANY: number[] }
  existingAnyByProd = null,  // { AT: number[], MT: number[], ANY: number[] }
  targetTotal = null         // Used in Top-Up mode to keep AT & MT balanced (AT prioritized on odd counts)
} = {}) {
  const cleanProd = String(product || 'AT').trim().toUpperCase();
  const totalWant = Math.max(1, parseInt(adsCount, 10) || 6);
  const direction = normalizeDriveOrder(directionOverride || (acct && acct.driveOrder) || 'asc');

  if (cleanProd !== 'BOTH') {
    const prod = cleanProd === 'MT' ? 'MT' : 'AT';
    const drv = await fetchProductGroups(prod, offer, lang);
    const liveNums = existingLiveByProd ? [...(existingLiveByProd[prod] || []), ...(existingLiveByProd.ANY || [])] : [];
    const anyNums = existingAnyByProd ? [...(existingAnyByProd[prod] || []), ...(existingAnyByProd.ANY || [])] : [];
    const sel = selectNextDriveGroups({
      adsetId,
      acct,
      product: prod,
      offer: drv.offerName || offer,
      lang: drv.langFolderName || lang,
      availableGroups: drv.files || [],
      existingLiveNums: liveNums,
      existingAnyNums: anyNums,
      count: totalWant,
      explicitAdNumbers,
      driveStartNum,
      directionOverride: direction
    });
    return {
      product: prod,
      direction,
      groups: sel.chosen,
      offerName: drv.offerName || offer,
      langFolderName: drv.langFolderName || lang,
      reason: sel.chosen.length ? 'OK' : (drv.reason || `No media found in ${prod}/${offer}/${lang}`),
      usedMemoryCount: sel.usedMemoryCount,
      availableCount: sel.availableCount,
      wrapResets: sel.wrapped ? [{ product: prod, offer: drv.offerName || offer, lang: drv.langFolderName || lang, keepLiveNums: sel.keepLiveNums }] : []
    };
  }

  // BOTH (AT + MT 50/50 split, prioritizing AT over MT)
  const [atDrv, mtDrv] = await Promise.all([
    fetchProductGroups('AT', offer, lang).catch(e => ({ files: [], reason: e.message })),
    fetchProductGroups('MT', offer, lang).catch(e => ({ files: [], reason: e.message }))
  ]);

  const liveAT = existingLiveByProd ? (existingLiveByProd.AT || []) : [];
  const liveMT = existingLiveByProd ? (existingLiveByProd.MT || []) : [];
  const anyAT = existingAnyByProd ? [...(existingAnyByProd.AT || []), ...(existingAnyByProd.ANY || [])] : [];
  const anyMT = existingAnyByProd ? [...(existingAnyByProd.MT || []), ...(existingAnyByProd.ANY || [])] : [];

  let atWant;
  let mtWant;
  if (targetTotal && targetTotal > 0 && (liveAT.length > 0 || liveMT.length > 0)) {
    const atTarget = Math.ceil(targetTotal / 2);
    const mtTarget = Math.floor(targetTotal / 2);
    let needAT = Math.max(0, atTarget - liveAT.length);
    let needMT = Math.max(0, mtTarget - liveMT.length);
    // Prioritize AT first if total shortfall differs
    if (needAT + needMT > totalWant) {
      needAT = Math.min(needAT, totalWant);
      needMT = Math.max(0, totalWant - needAT);
    } else if (needAT + needMT < totalWant) {
      const extra = totalWant - (needAT + needMT);
      const exAt = Math.ceil(extra / 2);
      needAT += exAt;
      needMT += (extra - exAt);
    }
    atWant = needAT;
    mtWant = needMT;
  } else {
    atWant = Math.ceil(totalWant / 2);
    mtWant = Math.floor(totalWant / 2);
  }

  const atFirst = selectNextDriveGroups({
    adsetId,
    acct,
    product: 'AT',
    offer: atDrv.offerName || offer,
    lang: atDrv.langFolderName || lang,
    availableGroups: atDrv.files || [],
    existingLiveNums: liveAT,
    existingAnyNums: anyAT,
    count: atWant,
    explicitAdNumbers,
    driveStartNum,
    directionOverride: direction
  });
  const mtFirst = selectNextDriveGroups({
    adsetId,
    acct,
    product: 'MT',
    offer: mtDrv.offerName || offer,
    lang: mtDrv.langFolderName || lang,
    availableGroups: mtDrv.files || [],
    existingLiveNums: liveMT,
    existingAnyNums: anyMT,
    count: mtWant,
    explicitAdNumbers,
    driveStartNum,
    directionOverride: direction
  });

  // If one product folder had fewer creatives than its half, fill remaining slots from the other (AT prioritized)
  let atGroups = atFirst.chosen;
  let mtGroups = mtFirst.chosen;
  if (atGroups.length + mtGroups.length < totalWant) {
    const deficit = totalWant - (atGroups.length + mtGroups.length);
    if (mtGroups.length < mtWant && (atDrv.files || []).length > atGroups.length) {
      const extraAt = selectNextDriveGroups({
        adsetId,
        acct,
        product: 'AT',
        offer: atDrv.offerName || offer,
        lang: atDrv.langFolderName || lang,
        availableGroups: atDrv.files || [],
        existingLiveNums: [...liveAT, ...atGroups.map(g => g.num)],
        existingAnyNums: [...anyAT, ...atGroups.map(g => g.num)],
        count: deficit,
        explicitAdNumbers,
        driveStartNum,
        directionOverride: direction
      });
      atGroups = [...atGroups, ...extraAt.chosen];
    } else if (atGroups.length < atWant && (mtDrv.files || []).length > mtGroups.length) {
      const extraMt = selectNextDriveGroups({
        adsetId,
        acct,
        product: 'MT',
        offer: mtDrv.offerName || offer,
        lang: mtDrv.langFolderName || lang,
        availableGroups: mtDrv.files || [],
        existingLiveNums: [...liveMT, ...mtGroups.map(g => g.num)],
        existingAnyNums: [...anyMT, ...mtGroups.map(g => g.num)],
        count: deficit,
        explicitAdNumbers,
        driveStartNum,
        directionOverride: direction
      });
      mtGroups = [...mtGroups, ...extraMt.chosen];
    }
  }

  // Interleave AT and MT (AT first on every pair)
  const merged = [];
  const maxLen = Math.max(atGroups.length, mtGroups.length);
  for (let i = 0; i < maxLen; i++) {
    if (i < atGroups.length) merged.push(atGroups[i]);
    if (i < mtGroups.length) merged.push(mtGroups[i]);
  }

  const wrapResets = [];
  if (atFirst.wrapped && atGroups.length) {
    wrapResets.push({ product: 'AT', offer: atDrv.offerName || offer, lang: atDrv.langFolderName || lang, keepLiveNums: atFirst.keepLiveNums });
  }
  if (mtFirst.wrapped && mtGroups.length) {
    wrapResets.push({ product: 'MT', offer: mtDrv.offerName || offer, lang: mtDrv.langFolderName || lang, keepLiveNums: mtFirst.keepLiveNums });
  }

  const reasons = [];
  if (!atGroups.length && atWant > 0) reasons.push(`AT: ${atDrv.reason || 'no files'}`);
  if (!mtGroups.length && mtWant > 0) reasons.push(`MT: ${mtDrv.reason || 'no files'}`);

  return {
    product: 'BOTH',
    direction,
    groups: merged.slice(0, totalWant),
    atCount: atGroups.length,
    mtCount: mtGroups.length,
    offerName: atDrv.offerName || mtDrv.offerName || offer,
    langFolderName: atDrv.langFolderName || mtDrv.langFolderName || lang,
    reason: merged.length ? (reasons.length ? reasons.join(' | ') : 'OK') : (reasons.join(' | ') || `No media found in AT or MT for ${offer}/${lang}`),
    usedMemoryCount: (atFirst.usedMemoryCount || 0) + (mtFirst.usedMemoryCount || 0),
    availableCount: (atFirst.availableCount || 0) + (mtFirst.availableCount || 0),
    wrapResets
  };
}

function commitDriveMemorySelection(adsetId, account, wrapResets = [], pushedGroups = [], fallbackMeta = {}) {
  const id = String(adsetId || '').trim();
  if (!id || !Array.isArray(pushedGroups) || !pushedGroups.length) return;
  for (const wr of (Array.isArray(wrapResets) ? wrapResets : [])) {
    if (wr && wr.product) {
      resetAdsetDriveCycle(id, {
        account,
        product: wr.product,
        offer: wr.offer || fallbackMeta.offer || '',
        lang: wr.lang || fallbackMeta.lang || '',
        keepLiveNums: wr.keepLiveNums || []
      });
    }
  }
  const byProd = new Map();
  for (const g of pushedGroups) {
    if (!g) continue;
    const p = String(g._product || fallbackMeta.product || 'AT').toUpperCase();
    const n = Number(g.num);
    if (!(n > 0)) continue;
    if (!byProd.has(p)) byProd.set(p, []);
    byProd.get(p).push(n);
  }
  for (const [prod, nums] of byProd.entries()) {
    recordAdsetDrivePushed(id, {
      account,
      product: prod,
      offer: fallbackMeta.offer || '',
      lang: fallbackMeta.lang || '',
      nums
    });
  }
}

module.exports = {
  normalizeDriveOrder,
  loadDriveMemory,
  flushDriveMemorySync,
  getAdsetDriveEntry,
  resetAdsetDriveCycle,
  recordAdsetDrivePushed,
  commitDriveMemorySelection,
  clearAdsetDriveMemory,
  getDriveMemoryStats,
  selectNextDriveGroups,
  resolveDualProductDrivePlan
};
