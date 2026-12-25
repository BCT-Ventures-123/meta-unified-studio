'use strict';

const fs = require('fs');
const path = require('path');
const {
  campaignProduct,
  ownProductOfName,
  isDualProductName,
  canonLang,
  norm,
  alnum,
  lev,
  isLangAllowedForState,
  langOrHindi
} = require('./presets');
const { DATA_DIR, loadStore, appendTeamActivity, atomicWriteJson } = require('./store');
const {
  getRootsForProduct,
  listFilesInDriveFolder
} = require('./drive');
const {
  resolveDualProductDrivePlan,
  commitDriveMemorySelection
} = require('./drive_memory');
const {
  metaRequest,
  fetchAllMeta,
  parseMetaError,
  resolveRealConversionsForAccount,
  sumRealActions,
  copyEmptyAdset,
  deleteAdSetCompletely,
  updateAdStatusWithCreativeFallback,
  sanitizeAndRecreateCreative,
  ensureCreativePartnership,
  resolveTemplateIdentity,
  effectiveDestUrl,
  getAdCopyForLang,
  uploadImageToMeta,
  uploadVideoToMeta,
  createSingleCreative,
  createVideoCreative,
  createPACCreative,
  createVideoPACCreative,
  resolveAccountPolicyPasses,
  getAccountPartnerState,
  freeAccountQuota,
  freeAccountQuotaWithLock,
  runBoundedPool
} = require('./meta');
const {
  acquireAccountLock,
  waitForAccountLock,
  runAccountQueue,
  updateAccountLock,
  releaseAccountLock,
  mapAccountsBounded,
  isJobStopped,
  getAccountApiSnapshot
} = require('./gateway');
const { resolveState, recordAutomationRun, getExcludedCampaignIds } = require('./rules');
const { recordPush } = require('./push_results');
const { isShopifyConfigured, fetchShopifyAttribution } = require('./shopify');

const NOISE_PATTERNS = [
  /\bcopy(?:\s*\d+)?\b/gi,
  /\brelaunch(?:ed)?\b/gi,
  /\bre-launch\b/gi,
  /\brelunch\b/gi,
  /\bseries(?:\s*\d+)?\b/gi,
  /\bbatch(?:\s*\d+)?\b/gi,
  /\btest(?:\s*\d+)?\b/gi,
  /\bscale\b/gi,
  /\bcbo\b/gi,
  /\babo\b/gi,
  /\badv\+?\b/gi,
  /\badvantage\b/gi,
  /\bnew\b/gi,
  /\bold\b/gi,
  /\bfresh\b/gi,
  /\bdraft\b/gi
];
const LANG_TOKENS = [
  'hindi', 'telugu', 'english', 'kannada', 'tamil', 'marathi', 'bengali',
  'gujarati', 'malayalam', 'punjabi', 'odia', 'oriya', 'bhojpuri', 'assamese', 'haryanvi', 'marwari', 'marwadi', 'marvari',
  'kanada', 'kannad', 'bangla', 'oriya',
  'hin', 'tel', 'eng', 'kan', 'tam', 'mar', 'ben', 'guj', 'mal', 'pun'
];

function getIstDateOffsetStr(daysAgo = 0) {
  const d = new Date(Date.now() - daysAgo * 86400000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(d);
}

function incrementSeriesName(name) {
  const clean = String(name || '').replace(/\s*[-–|]?\s*relaunch\b/gi, '').replace(/\s+/g, ' ').trim();
  const m = clean.match(/^(.*?\bseries\s*)(\d+)(.*)$/i);
  if (m) return `${m[1]}${parseInt(m[2], 10) + 1}${m[3]}`.trim();
  return `${clean} Series 2`.trim();
}

function incrementAdName(adName, _newAdsetName, idx) {
  const raw = String(adName || '').trim();
  const numMatch = raw.match(/(\d+)(?!.*\d)/);
  const numStr = numMatch ? numMatch[1] : String(idx);
  if (/^[A-Za-z0-9_]+_\d+$/.test(raw) && !/series/i.test(raw)) {
    return raw;
  }
  return `Ad ${numStr}`;
}

function adNumberFromName(name) {
  const m = String(name || '').match(/(\d+)(?!.*\d)/);
  return m ? parseInt(m[1], 10) : 0;
}

function parseAdSetFlexible(asName, campName, offersByProduct = {}) {
  const nameStr = String(asName || '').trim();
  const campStr = String(campName || '').trim();

  let product = '';
  if (isDualProductName(nameStr)) product = 'BOTH';
  else if (/^(?:AT|Arjuna\s*Tea|Arjun\s*Tea|Arjuna)(?:[\s_\-\|]|$)/i.test(nameStr)) product = 'AT';
  else if (/^(?:MT|Milk\s*Tea|Milktea|Milti)(?:[\s_\-\|]|$)/i.test(nameStr)) product = 'MT';
  else if (/\b(?:Arjuna\s*Tea|Arjun\s*Tea|AT)\b/i.test(nameStr)) product = 'AT';
  else if (/\b(?:Milk\s*Tea|Milktea|MT)\b/i.test(nameStr)) product = 'MT';
  // Team rule: no AT/MT on the ad set → the campaign decides (MT campaigns always say MT; everything else is AT)
  else if (campStr) product = campaignProduct(campStr);

  if (!product) {
    return { valid: false, reason: 'Neither AT nor MT marker found in ad set/campaign name', product: 'UNKNOWN', offer: '', lang: '' };
  }

  let preNoise = nameStr.replace(/[-_\|\(\)\[\]\/\\~:]+/g, ' ').replace(/\s+/g, ' ').trim();
  let cleaned = nameStr;
  NOISE_PATTERNS.forEach(re => { cleaned = cleaned.replace(re, ' '); });
  cleaned = cleaned.replace(/[-_\|\(\)\[\]\/\\~:]+/g, ' ').replace(/\s+/g, ' ').trim();

  let language = '';
  const lowCleaned = ` ${cleaned.toLowerCase()} `;
  const sortedLangs = [...LANG_TOKENS].sort((a, b) => b.length - a.length);
  for (const lk of sortedLangs) {
    if (lowCleaned.includes(` ${lk} `)) {
      language = canonLang(lk) || lk;
      cleaned = cleaned.replace(new RegExp(`\\b${lk}\\b`, 'gi'), ' ');
      preNoise = preNoise.replace(new RegExp(`\\b${lk}\\b`, 'gi'), ' ');
      break;
    }
  }
  if (!language) {
    const lowCamp = ` ${campStr.toLowerCase()} `;
    for (const lk of sortedLangs) {
      if (lowCamp.includes(` ${lk} `)) {
        language = canonLang(lk) || lk;
        break;
      }
    }
  }
  if (!language) language = 'Hindi'; // team rule: no language written = Hindi (e.g. "10 Sec video series 1")

  const candidates = product === 'BOTH'
    ? Array.from(new Set([...(offersByProduct.AT || []), ...(offersByProduct.MT || [])]))
    : [...(offersByProduct[product] || [])];
  candidates.sort((a, b) => b.length - a.length);

  const prodStripRe = product === 'BOTH'
    ? /\b(?:AT\s*[+&\/]\s*MT|MT\s*[+&\/]\s*AT|AT|MT|BOTH)\b|[+&]+/gi
    : new RegExp(`\\b${product}\\b`, 'gi');
  const cleanNoProd = cleaned.replace(prodStripRe, ' ').replace(/\s+/g, ' ').trim();
  const lowNoProd = ` ${cleanNoProd.toLowerCase()} `;
  const alnumNoProd = alnum(cleanNoProd);
  const preNoProd = preNoise.replace(prodStripRe, ' ').replace(/\s+/g, ' ').trim();
  const preLowNoProd = ` ${preNoProd.toLowerCase()} `;
  const preAlnumNoProd = alnum(preNoProd);

  let offer = '';
  for (const cand of candidates) {
    const cLow = ` ${cand.toLowerCase()} `;
    const cAln = alnum(cand);
    const cSing = cAln.length >= 5 ? cAln.replace(/s$/, '') : cAln;
    if (
      lowNoProd.includes(cLow) ||
      alnumNoProd.includes(cAln) ||
      (cSing.length >= 5 && alnumNoProd.includes(cSing)) ||
      preLowNoProd.includes(cLow) ||
      preAlnumNoProd.includes(cAln)
    ) {
      offer = cand;
      break;
    }
  }
  if (!offer) {
    const tokens = cleanNoProd.split(/\s+/).filter(x => x && !/^\d+$/.test(x) && x.length >= 3);
    for (const tok of tokens) {
      for (const cand of candidates) {
        if (tok.length >= 4 && lev(alnum(tok), alnum(cand)) <= 1) {
          offer = cand;
          break;
        }
      }
      if (offer) break;
    }
  }
  if (!offer) {
    const words = cleanNoProd.split(/\s+/).filter(x => x && !/^\d+$/.test(x));
    offer = words[0] || 'ROOT';
  }

  return { valid: true, product, offer, lang: language };
}

function resolveAccounts(accountList) {
  const st = loadStore();
  const all = Object.values(st.accounts).filter(a => a && a.token && a.id);
  if (!Array.isArray(accountList) || !accountList.length || accountList.includes('ALL')) return all;
  const set = new Set(accountList.map(x => String(x).trim().toUpperCase()));
  return all.filter(a => set.has(a.name));
}

// ══════════════════════════════════════════════════════════════════════════════
// 1. ADSET ANALYZER (from ADSET ANALYSES)
// ══════════════════════════════════════════════════════════════════════════════
async function analyzeAdSets({
  accounts = ['ALL'],
  nDays = 5,
  targetCpt = 300,
  noSaleSpendLimit = 1000,
  stallDays = 2
} = {}) {
  const targetAccts = resolveAccounts(accounts);
  const days = Math.max(1, Math.min(30, parseInt(nDays, 10) || 5));
  const cptMax = Math.max(50, parseFloat(targetCpt) || 300);
  const noSaleCap = Math.max(100, parseFloat(noSaleSpendLimit) || 1000);
  const stallMin = Math.max(1, parseInt(stallDays, 10) || 2);

  const sinceStr = getIstDateOffsetStr(days - 1);
  const untilStr = getIstDateOffsetStr(0);
  const cutoffTs = Date.now() - (days - 1) * 86400000;

  // Fetch Drive roots & Shopify attribution in parallel with Meta API calls
  const offersPromise = Promise.all([
    getRootsForProduct('AT').catch(() => []),
    getRootsForProduct('MT').catch(() => [])
  ]).then(([atOffers, mtOffers]) => ({ AT: atOffers, MT: mtOffers }));

  const shopifyPromise = isShopifyConfigured()
    ? fetchShopifyAttribution({ since: sinceStr, until: untilStr }).catch(() => null)
    : Promise.resolve(null);

  const rows = [];
  const errors = [];
  const rateLimitedAccounts = [];

  await mapAccountsBounded(targetAccts, async acct => {
    const preSnap = getAccountApiSnapshot(acct.name);
    if (preSnap.inCooldown || preSnap.status === 'cooldown') {
      rateLimitedAccounts.push({
        account: acct.name,
        cooldownSecLeft: preSnap.cooldownSecLeft || 300,
        reason: preSnap.lastReason || `API usage ${preSnap.effectivePct}%`
      });
      return;
    }
    try {
      // Run conversion rules, active ad sets, and daily insights simultaneously
      const activeAdsets = [];
      const asFields = 'id,name,daily_budget,bid_amount,bid_strategy,created_time,start_time,effective_status,learning_stage_info,issues_info,campaign{id,name,effective_status,daily_budget,bid_strategy}';
      const asUrl = `/${acct.id}/adsets?fields=${encodeURIComponent(asFields)}&effective_status=${encodeURIComponent('["ACTIVE","WITH_ISSUES"]')}&limit=250`;

      const rawInsights = [];
      const insFilter = encodeURIComponent(JSON.stringify([{ field: 'adset.effective_status', operator: 'IN', value: ['ACTIVE', 'WITH_ISSUES'] }]));
      const timeRange = encodeURIComponent(JSON.stringify({ since: sinceStr, until: untilStr }));
      const insUrl = `/${acct.id}/insights?level=adset&time_range=${timeRange}&time_increment=1&filtering=${insFilter}&fields=adset_id,date_start,spend,actions&limit=500`;

      const [realConvs] = await Promise.all([
        resolveRealConversionsForAccount(acct),
        fetchAllMeta(asUrl, acct.token, as => {
          const camp = as.campaign || {};
          if (/^\s*PIN\s*\|/i.test(camp.name || '')) return; // Pin Campaigns have their own rules
          if ((camp.effective_status || '').toUpperCase() !== 'ACTIVE') return;
          const startStr = as.start_time || as.created_time;
          if (!startStr) return;
          const startMs = new Date(startStr).getTime();
          if (isNaN(startMs) || startMs > cutoffTs) return;
          const ageDays = Math.max(1, Math.floor((Date.now() - startMs) / 86400000) + 1);
          const lsInfo = as.learning_stage_info || {};
          const lsStatus = String(lsInfo.status || '').toUpperCase();
          const lsConvs = Number(lsInfo.conversions || 0);
          const issuesText = Array.isArray(as.issues_info)
            ? as.issues_info.map(x => `${x.error_summary || ''} ${x.error_message || ''} ${x.error_code || ''}`).join(' ').trim()
            : '';
          const lastEditSec = Number(lsInfo.last_sig_edit_ts || 0);
          const stuck7d = lsStatus === 'LEARNING' && lsConvs < 50 && lastEditSec > 0 && ((Date.now() / 1000) - lastEditSec) >= 7 * 86400;
          const isLearningLimited = lsStatus === 'FAIL' || /learning[\s_-]*limited/i.test(issuesText) || stuck7d;
          const deliveryStatus = isLearningLimited ? 'LEARNING_LIMITED' : (lsStatus || String(as.effective_status || 'ACTIVE').toUpperCase());
          activeAdsets.push({
            id: String(as.id),
            name: as.name || String(as.id),
            campaignId: camp.id ? String(camp.id) : '',
            campaignName: camp.name || '',
            budgetRs: as.daily_budget ? Math.round(parseInt(as.daily_budget, 10) / 100) : (camp.daily_budget ? Math.round(parseInt(camp.daily_budget, 10) / 100) : 0),
            isCbo: !!camp.daily_budget && !as.daily_budget,
            bidRs: as.bid_amount ? Math.round(parseInt(as.bid_amount, 10) / 100) : '',
            bidStrategy: as.bid_strategy || camp.bid_strategy || '',
            createdTime: as.created_time || as.start_time || '',
            ageDays,
            isLearningLimited,
            deliveryStatus,
            learningConversions: lsConvs
          });
        }, { accountName: acct.name, maxPages: 12, failFastOnCooldown: true }),
        fetchAllMeta(insUrl, acct.token, r => {
          if (r && r.adset_id) rawInsights.push(r);
        }, { accountName: acct.name, maxPages: 15, failFastOnCooldown: true })
      ]);

      if (!activeAdsets.length) return;

      const dailyByAdset = {};
      for (const r of rawInsights) {
        const asid = String(r.adset_id || '');
        if (!asid) continue;
        if (!dailyByAdset[asid]) dailyByAdset[asid] = [];
        dailyByAdset[asid].push({
          date: r.date_start || '',
          spend: parseFloat(r.spend || 0) || 0,
          sales: sumRealActions(r.actions, realConvs)
        });
      }

      const [offersByProduct, shopifyData] = await Promise.all([offersPromise, shopifyPromise]);
      const shopifyOn = !!(shopifyData && shopifyData.configured);
      const shopifyDailyByAdset = new Map();
      if (shopifyOn && Array.isArray(shopifyData.orderEvents)) {
        for (const ev of shopifyData.orderEvents) {
          if (!ev || !ev.adsetKey || !ev.istDate) continue;
          const k = `${ev.adsetKey}::${ev.istDate}`;
          let cur = shopifyDailyByAdset.get(k);
          if (!cur) { cur = { units: 0, orders: 0, revenue: 0 }; shopifyDailyByAdset.set(k, cur); }
          cur.units += Number(ev.units || 0);
          cur.orders += 1;
          cur.revenue += Number(ev.revenue || 0);
        }
      }

      for (const as of activeAdsets) {
        const daily = (dailyByAdset[as.id] || []).slice().sort((a, b) => a.date.localeCompare(b.date));
        let totalSpend = 0;
        let totalSales = 0;
        const dayParts = [];
        const shopDayParts = [];

        // Fill trailing zero-spend check across window
        let trailingZero = 0;
        for (let i = daily.length - 1; i >= 0; i--) {
          if (daily[i].spend < 5) trailingZero++;
          else break;
        }
        if (!daily.length) trailingZero = days;

        for (const d of daily) {
          totalSpend += d.spend;
          totalSales += d.sales;
          const dcpt = d.sales > 0 ? Math.round(d.spend / d.sales) : 0;
          dayParts.push(`${d.date.slice(5)}: ₹${Math.round(d.spend)}/${d.sales}s${d.sales > 0 ? `/₹${dcpt}` : ''}`);
          if (shopifyOn) {
            const sd = shopifyDailyByAdset.get(`${as.id}::${d.date}`);
            if (sd && sd.units > 0) {
              shopDayParts.push(`${d.date.slice(5)}: ${Math.round(sd.units * 100) / 100}u/${sd.orders}o/₹${Math.round(sd.revenue)}`);
            }
          }
        }

        const shopBucket = shopifyOn ? (shopifyData.byAdset && shopifyData.byAdset.get(String(as.id))) : null;
        const shopifyUnits = shopifyOn ? (shopBucket ? Math.round((Number(shopBucket.units) || 0) * 100) / 100 : 0) : null;
        const shopifyOrders = shopifyOn ? (shopBucket ? (Number(shopBucket.orders) || 0) : 0) : null;
        const shopifyRevenue = shopifyOn ? (shopBucket ? Math.round((Number(shopBucket.revenue) || 0) * 100) / 100 : 0) : null;
        const shopifyCpt = shopifyOn
          ? ((shopifyUnits > 0 && totalSpend > 0) ? Math.round(totalSpend / shopifyUnits) : (shopifyUnits > 0 ? 0 : null))
          : null;
        const shopifyRoas = shopifyOn && shopifyRevenue > 0 && totalSpend > 0
          ? Math.round((shopifyRevenue / totalSpend) * 100) / 100
          : (shopifyOn ? 0 : null);

        const overallCpt = totalSales > 0 ? Math.round(totalSpend / totalSales) : 0;
        let suggest = 'Keep';
        let reason = '';

        if (totalSpend <= 30) {
          suggest = 'Relaunch';
          reason = `Not spending (₹${Math.round(totalSpend)} over ${days}d)`;
        } else if (overallCpt > 0 && overallCpt <= cptMax && totalSales > 0 && trailingZero >= stallMin) {
          suggest = 'Relaunch';
          reason = `Great CPT ₹${overallCpt} (≤ ₹${cptMax}), stalled ₹0 spend in last ${trailingZero}d`;
        } else if (shopifyUnits > 0 && shopifyCpt > 0 && shopifyCpt <= cptMax && trailingZero >= stallMin) {
          suggest = 'Relaunch';
          reason = `Healthy on Shopify (${shopifyUnits}u / ${shopifyOrders}o · CPT ₹${shopifyCpt}), stalled ₹0 spend in last ${trailingZero}d`;
        } else if (totalSpend >= noSaleCap && totalSales === 0 && !(shopifyUnits > 0 && shopifyCpt > 0 && shopifyCpt <= cptMax)) {
          suggest = 'Stop or New Root';
          reason = shopifyOn && shopifyUnits > 0
            ? `High spend ₹${Math.round(totalSpend)}, 0 Meta sales (Shopify ${shopifyUnits}u @ ₹${shopifyCpt} CPT > ₹${cptMax})`
            : `High spend ₹${Math.round(totalSpend)} (≥ ₹${noSaleCap}) with 0 sales`;
        } else if (totalSales > 0 && overallCpt > cptMax && !(shopifyUnits > 0 && shopifyCpt > 0 && shopifyCpt <= cptMax)) {
          suggest = 'Stop or New Root';
          reason = shopifyOn && shopifyUnits > 0
            ? `High CPT ₹${overallCpt} (> ₹${cptMax}) · Shopify ${shopifyUnits}u @ ₹${shopifyCpt}`
            : `High CPT ₹${overallCpt} (> ₹${cptMax} target)`;
        } else if (totalSales > 0) {
          suggest = 'Keep';
          reason = `Healthy converting (CPT ₹${overallCpt} ≤ ₹${cptMax})`;
        } else if (shopifyUnits > 0 && shopifyCpt > 0 && shopifyCpt <= cptMax) {
          suggest = 'Keep';
          reason = `Healthy on Shopify (${shopifyUnits}u / ${shopifyOrders}o · CPT ₹${shopifyCpt} ≤ ₹${cptMax})`;
        } else {
          suggest = 'Keep';
          reason = `Testing (₹${Math.round(totalSpend)} < ₹${noSaleCap}, 0 sales)`;
        }

        if (as.isLearningLimited && suggest === 'Keep') {
          suggest = 'Relaunch';
          reason = `Learning Limited (${as.learningConversions || 0} conv) — needs fresh relaunch`;
        } else if (as.isLearningLimited && !/learning limited/i.test(reason)) {
          reason = `Learning Limited (${as.learningConversions || 0} conv) · ${reason}`;
        }

        const parsed = parseAdSetFlexible(as.name, as.campaignName, offersByProduct);

        rows.push({
          uid: `ana_${acct.name}_${as.id}`,
          account: acct.name,
          state: resolveState(as.campaignName) || 'Unmapped',
          campaignId: as.campaignId,
          campaignName: as.campaignName,
          adsetId: as.id,
          adsetName: as.name,
          createdTime: as.createdTime || '',
          ageDays: as.ageDays,
          learningLimited: !!as.isLearningLimited,
          deliveryStatus: as.deliveryStatus || 'ACTIVE',
          learningConversions: as.learningConversions || 0,
          budgetRs: as.budgetRs,
          bidRs: as.bidRs,
          bidStrategy: as.bidStrategy,
          isCbo: as.isCbo,
          totalSpend: Math.round(totalSpend),
          totalSales: Math.round(totalSales * 100) / 100,
          overallCpt,
          shopifyUnits,
          shopifyOrders,
          shopifyRevenue,
          shopifyCpt,
          shopifyRoas,
          shopifyDaywise: shopDayParts.join(' | '),
          daywise: dayParts.join(' | ') || 'No delivery data in window',
          suggest,
          reason,
          product: parsed.valid ? parsed.product : 'AT',
          offer: parsed.valid ? parsed.offer : '',
          lang: parsed.valid ? parsed.lang : ''
        });
      }
    } catch (e) {
      if (e.isApiLimit || /API_LIMIT_REACHED/i.test(e.message)) {
        const snap = getAccountApiSnapshot(acct.name);
        rateLimitedAccounts.push({
          account: acct.name,
          cooldownSecLeft: e.cooldownSecLeft || snap.cooldownSecLeft || 300,
          reason: e.reason || snap.lastReason || e.message
        });
      } else {
        errors.push(`${acct.name}: ${e.message}`);
      }
    }
  }, 5);

  // Order Relaunch -> Stop or New Root -> Keep
  const prio = { 'Relaunch': 0, 'Stop or New Root': 1, 'Keep': 2 };
  rows.sort((a, b) => (prio[a.suggest] - prio[b.suggest]) || (b.totalSpend - a.totalSpend));

  return {
    ok: true,
    window: { since: sinceStr, until: untilStr, nDays: days },
    counts: {
      total: rows.length,
      relaunch: rows.filter(r => r.suggest === 'Relaunch').length,
      stopOrNewRoot: rows.filter(r => r.suggest === 'Stop or New Root').length,
      keep: rows.filter(r => r.suggest === 'Keep').length
    },
    rows,
    errors,
    rateLimitedAccounts
  };
}

const RELAUNCH_CP_PATH = path.join(DATA_DIR, 'relaunch-checkpoint.json');

function loadRelaunchCheckpoint() {
  if (!fs.existsSync(RELAUNCH_CP_PATH)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(RELAUNCH_CP_PATH, 'utf8'));
    if (!parsed || !parsed.active || !Array.isArray(parsed.items)) return null;
    const doneSet = new Set(parsed.completedUids || []);
    const remaining = parsed.items.filter(x => x && !doneSet.has(x.uid));
    if (!remaining.length) return null;
    return { ...parsed, remainingCount: remaining.length, totalCount: parsed.items.length };
  } catch {
    return null;
  }
}

function saveRelaunchCheckpoint(cp) {
  try {
    if (!cp) return;
    atomicWriteJson(RELAUNCH_CP_PATH, { ...cp, updatedAt: new Date().toISOString() });
  } catch { }
}

function clearRelaunchCheckpoint() {
  try {
    if (fs.existsSync(RELAUNCH_CP_PATH)) fs.unlinkSync(RELAUNCH_CP_PATH);
  } catch { }
}

// Bid typed in the Analyzer row: only sent when it differs from the ad set's current bid
function relaunchBidOpts(item) {
  const want = Number(item.desiredBidRs);
  if (!Number.isFinite(want) || want <= 0) return {};
  if (Number(item.bidRs) === want) return {};
  return { bidRs: want, bidStrategy: item.bidStrategy || '' };
}

// Breaks before each retry of a failed Analyzer action (then it is reported as failed)
const RETRY_BREAKS_SEC = [60, 180];
function isTemporaryMetaError(msg) {
  // Meta usually says these in words ("(#17) User request limit reached", "An unexpected error ... retry")
  return /too many calls|request limit|rate limit|\(#(4|17|32|613|80004)\)|\[(2446079|1487742)\]|temporarily|retry your request|try again later|timeout|timed out|ETIMEDOUT|ECONNRESET|EAI_AGAIN|socket hang up|fetch failed|network error|cooldown|unexpected error|service unavailable|bad gateway|gateway time/i.test(String(msg || ''));
}

async function executeRelaunchRow(acct, item, shouldStop, onAdsetCreated = null) {
  const newAdsetName = incrementSeriesName(item.adsetName);
  const flt = encodeURIComponent(JSON.stringify([{ field: 'adset.id', operator: 'EQUAL', value: item.adsetId }]));

  // Run copy, ads listing, conversion rules, and ad insights simultaneously
  const [newAdsetId, adsRes, realConvs, insRes] = await Promise.all([
    copyEmptyAdset(acct, item.adsetId, newAdsetName, item.desiredBudgetRs || item.budgetRs, shouldStop, relaunchBidOpts(item)),
    metaRequest(`/${item.adsetId}/ads?fields=id,name,creative{id,name,branded_content_sponsor_page_id},status,effective_status&limit=100`, 'GET', null, acct.token, 2, { accountName: acct.name, shouldStop }),
    resolveRealConversionsForAccount(acct),
    metaRequest(`/${acct.id}/insights?level=ad&filtering=${flt}&date_preset=maximum&fields=ad_id,spend,impressions,clicks,cpc,ctr,actions&limit=100`, 'GET', null, acct.token, 2, { accountName: acct.name, shouldStop }).catch(() => null)
  ]);
  if (onAdsetCreated && newAdsetId) onAdsetCreated(String(newAdsetId));

  const origAds = (adsRes && adsRes.data) || [];
  if (!origAds.length) {
    await metaRequest(`/${newAdsetId}`, 'DELETE', null, acct.token, 1, { accountName: acct.name });
    throw new Error('Original ad set has 0 ads to carry forward.');
  }

  const insMap = {};
  for (const d of (insRes && insRes.data) || []) {
    insMap[d.ad_id] = {
      spend: parseFloat(d.spend || 0) || 0,
      sales: sumRealActions(d.actions, realConvs),
      ctr: parseFloat(d.ctr || 0) || 0,
      cpc: parseFloat(d.cpc || 0) || 0
    };
  }

  const brokenStatuses = new Set(['WITH_ISSUES', 'DISAPPROVED', 'DELETED', 'ARCHIVED']);
  const rankedAll = origAds
    .filter(ad => ad.creative && ad.creative.id && !['DELETED', 'ARCHIVED'].includes(String(ad.effective_status || '').toUpperCase()))
    .map(ad => {
      const ins = insMap[ad.id] || {};
      const eff = String(ad.effective_status || ad.status || '').toUpperCase();
      return {
        ...ad,
        healthy: !brokenStatuses.has(eff),
        sales: ins.sales || 0,
        ctr: ins.ctr || 0,
        cpc: ins.cpc || 9999
      };
    })
    .sort((a, b) => {
      if (b.healthy !== a.healthy) return Number(b.healthy) - Number(a.healthy);
      if (b.sales !== a.sales) return b.sales - a.sales;
      if (b.ctr !== a.ctr) return b.ctr - a.ctr;
      return a.cpc - b.cpc;
    });

  const targetCount = Math.min(6, rankedAll.length);
  let created = 0;
  const errs = [];
  const acctPartnerState = getAccountPartnerState(acct);
  const acctSponsor = acct.partnerSponsor || process.env.DEFAULT_SPONSOR_PAGE || '';
  const wantSponsor = acctPartnerState === 'on' && acctSponsor ? acctSponsor : null;

  const relaunchSrcProd = ownProductOfName(item.adsetName) || campaignProduct(item.campaignName) || '';
  const createOneRelaunchAd = async (ad, rankIdx) => {
    if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
    const crId = ad.creative && ad.creative.id;
    if (!crId) return false;
    const adName = incrementAdName(ad.name, newAdsetName, rankIdx + 1);
    const adProd = ownProductOfName(ad.name) || (relaunchSrcProd === 'MT' ? 'MT' : '');
    const curSponsor = (ad.creative && ad.creative.branded_content_sponsor_page_id) ? String(ad.creative.branded_content_sponsor_page_id) : '';

    const useCrId = await ensureCreativePartnership(acct, crId, adName, wantSponsor, shouldStop, curSponsor, adProd);
    const payload = { name: adName, adset_id: newAdsetId, creative: JSON.stringify({ creative_id: useCrId }), status: 'ACTIVE' };
    let res = await metaRequest(`/${acct.id}/ads`, 'POST', payload, acct.token, 2, { accountName: acct.name, shouldStop });
    if (res && res.error) {
      const msg = parseMetaError(res);
      if (/1359036|too many adgroups/i.test(msg)) {
        await freeAccountQuotaWithLock(acct, 10);
        res = await metaRequest(`/${acct.id}/ads`, 'POST', payload, acct.token, 1, { accountName: acct.name, shouldStop });
      }
      if (res && res.error && /1487790|promoted object|2446880|whatsapp|4289001|1443226|1443051|3858504|1885183|100/i.test(parseMetaError(res))) {
        const cleanCr = await sanitizeAndRecreateCreative(acct, crId, adName, shouldStop, { overrideSponsorPageId: wantSponsor, product: adProd });
        if (cleanCr) {
          res = await metaRequest(`/${acct.id}/ads`, 'POST', { ...payload, creative: JSON.stringify({ creative_id: cleanCr }) }, acct.token, 1, { accountName: acct.name, shouldStop });
        }
      }
    }
    if (res && res.id) {
      created++;
      return true;
    }
    errs.push(parseMetaError(res));
    return false;
  };

  // Create the top 6 ads all at once
  const primarySlice = rankedAll.slice(0, targetCount);
  try {
    await runBoundedPool(primarySlice, 6, (ad, idx) => createOneRelaunchAd(ad, idx));

    // If any failed, make the missing number from the next-ranked backups together (not one by one)
    let nextIdx = targetCount;
    while (created < targetCount && nextIdx < rankedAll.length) {
      const batch = rankedAll.slice(nextIdx, nextIdx + (targetCount - created));
      const startIdx = nextIdx;
      nextIdx += batch.length;
      await runBoundedPool(batch, 6, (ad, idx) => createOneRelaunchAd(ad, startIdx + idx));
    }
  } catch (err) {
    if (/STOPPED|Emergency Stop/i.test(err.message || '') && newAdsetId) {
      await deleteAdSetCompletely(acct, newAdsetId).catch(() => { });
    }
    throw err;
  }

  // Empty AdSet Guard
  if (created === 0) {
    await deleteAdSetCompletely(acct, newAdsetId).catch(() => { });
    throw new Error(`0 ads created for "${newAdsetName}" (${errs[0] || 'unknown'}). Original ad set kept ACTIVE.`);
  }

  await Promise.all([
    metaRequest(`/${newAdsetId}`, 'POST', { status: 'ACTIVE' }, acct.token, 1, { accountName: acct.name, shouldStop }),
    metaRequest(`/${item.adsetId}`, 'POST', { status: 'PAUSED' }, acct.token, 1, { accountName: acct.name, shouldStop, entityType: 'adset', entityId: item.adsetId })
  ]);
  const parsedSrc = parseAdSetFlexible(item.adsetName, item.campaignName);
  recordPush({ adsetId: newAdsetId, account: acct.name, name: newAdsetName, kind: 'Relaunch', product: parsedSrc.product, offer: parsedSrc.offer, lang: parsedSrc.lang, campaignName: item.campaignName, source: item.adsetName });
  const warnTxt = (created < targetCount && errs.length) ? `; ${errs.length} ad failed: ${errs[0]}` : '';
  return `Relaunched "${newAdsetName}" (${created}/${targetCount} top ads live, old paused${warnTxt})`;
}

// Make one ad per Drive group (#num) inside an ad set, the same way New Root does.
// Returns { created, errs, nums, createdGroups } — nums are the Drive numbers that became ads.
async function createAdsFromDriveGroups(acct, { adsetId, groups, product, offer, lang, idInfo, shouldStop = () => false }) {
  let created = 0;
  const errs = [];
  const nums = [];
  const createdGroups = [];
  const passes = resolveAccountPolicyPasses(acct, { mode: 'config', hasSponsorInTemplate: idInfo.hasSponsorInTemplate });
  await runBoundedPool(groups, 2, async g => {
    if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
    const gProd = String(g._product || (product === 'BOTH' ? 'AT' : product) || 'AT').toUpperCase();
    const gDestUrl = effectiveDestUrl(acct, idInfo.destUrl, gProd);
    const gCopy = gProd === 'MT' ? getAdCopyForLang(lang, 'MT') : (idInfo.copy || getAdCopyForLang(lang, 'AT'));
    const baseAdName = `${gProd}_${offer}_${lang}_${g.num}`;
    try {
      let mediaSpec;
      if (g.isPair && g.fb.type === 'image' && g.ig.type === 'image') {
        const [fbHash, igHash] = await Promise.all([uploadImageToMeta(acct, g.fb), uploadImageToMeta(acct, g.ig)]);
        mediaSpec = { kind: 'pac_img', fbHash, igHash };
      } else if (g.isPair && g.fb.type === 'video' && g.ig.type === 'video') {
        const [fbVid, igVid] = await Promise.all([uploadVideoToMeta(acct, g.fb), uploadVideoToMeta(acct, g.ig)]);
        mediaSpec = { kind: 'pac_vid', fbVid, igVid };
      } else if (g.type === 'video' || (g.isPair && (g.fb.type === 'video' || g.ig.type === 'video'))) {
        const vidTarget = (g.isPair && (g.fb.type === 'video' || g.ig.type === 'video'))
          ? (g.fb.type === 'video' ? g.fb : g.ig)
          : g.primaryFile;
        const vidData = await uploadVideoToMeta(acct, vidTarget);
        mediaSpec = { kind: 'single_vid', vidData };
      } else {
        const imageHash = await uploadImageToMeta(acct, g.primaryFile);
        mediaSpec = { kind: 'single_img', imageHash };
      }

      let anyHere = false;
      for (const pm of passes) {
        const adName = `${baseAdName}${pm.suffix}`;
        let creativeId;
        if (mediaSpec.kind === 'pac_img') {
          creativeId = await createPACCreative(acct, {
            name: `${adName} PAC Creative`,
            pageId: idInfo.pageId,
            sponsorPageId: pm.sponsorPageId,
            fbHash: mediaSpec.fbHash,
            igHash: mediaSpec.igHash,
            destUrl: gDestUrl,
            copy: gCopy
          });
        } else if (mediaSpec.kind === 'pac_vid') {
          creativeId = await createVideoPACCreative(acct, {
            name: `${adName} Video PAC Creative`,
            pageId: idInfo.pageId,
            sponsorPageId: pm.sponsorPageId,
            fbVid: mediaSpec.fbVid,
            igVid: mediaSpec.igVid,
            destUrl: gDestUrl,
            copy: gCopy
          });
        } else if (mediaSpec.kind === 'single_vid') {
          creativeId = await createVideoCreative(acct, {
            name: `${adName} Video Creative`,
            pageId: idInfo.pageId,
            sponsorPageId: pm.sponsorPageId,
            videoId: mediaSpec.vidData.videoId,
            thumbUrl: mediaSpec.vidData.thumbUrl,
            thumbHash: mediaSpec.vidData.thumbHash,
            destUrl: gDestUrl,
            copy: gCopy
          });
        } else {
          creativeId = await createSingleCreative(acct, {
            name: `${adName} Creative`,
            pageId: idInfo.pageId,
            sponsorPageId: pm.sponsorPageId,
            imageHash: mediaSpec.imageHash,
            destUrl: gDestUrl,
            copy: gCopy
          });
        }

        const adPayload = { name: adName, adset_id: adsetId, creative: JSON.stringify({ creative_id: creativeId }), status: 'ACTIVE' };
        let adRes = await metaRequest(`/${acct.id}/ads`, 'POST', adPayload, acct.token, 2, { accountName: acct.name, shouldStop });
        if (adRes && adRes.error && /1359036|too many adgroups/i.test(parseMetaError(adRes))) {
          await freeAccountQuotaWithLock(acct, 10);
          adRes = await metaRequest(`/${acct.id}/ads`, 'POST', adPayload, acct.token, 1, { accountName: acct.name, shouldStop });
        }
        if (!adRes || !adRes.id) errs.push(parseMetaError(adRes));
        else anyHere = true;
      }
      if (anyHere) { created++; nums.push(g.num); createdGroups.push(g); }
    } catch (e) {
      errs.push(e.message);
    }
  });
  return { created, errs, nums, createdGroups };
}

// Top up an ad set with Drive ads of its root/language using account drive direction & memory,
// skipping numbers it already has.
async function fillAdSetFromDrive(acct, { adsetId, product, offer, lang, count, skipNums = [], shouldStop = () => false }) {
  const want = Math.max(0, parseInt(count, 10) || 0);
  if (!want || !offer || !lang) return { created: 0, errs: [], nums: [], reason: !offer || !lang ? 'No root/language to look up in Drive' : '' };
  const prod = String(product || 'AT').toUpperCase();
  const skipArr = (skipNums || []).map(n => Number(n)).filter(n => n > 0);
  const [plan, idInfo] = await Promise.all([
    resolveDualProductDrivePlan({
      product: prod,
      offer,
      lang,
      adsCount: want,
      acct,
      adsetId,
      existingLiveByProd: { AT: skipArr, MT: skipArr, ANY: skipArr },
      existingAnyByProd: { AT: skipArr, MT: skipArr, ANY: skipArr },
      fetchProductGroups: (p, o, l) => listFilesInDriveFolder(p, o, l, 1)
    }),
    resolveTemplateIdentity(acct, adsetId, lang, shouldStop, prod === 'MT' ? 'MT' : '')
  ]);
  const groups = (plan.groups || []).slice(0, want);
  if (!groups.length) return { created: 0, errs: [], nums: [], reason: plan.reason || 'No more Drive ads for this root/language' };
  const out = await createAdsFromDriveGroups(acct, { adsetId, groups, product: prod, offer, lang, idInfo, shouldStop });
  if (out.createdGroups && out.createdGroups.length && adsetId) {
    commitDriveMemorySelection(adsetId, acct.name, plan.wrapResets, out.createdGroups, { product: prod, offer: plan.offerName || offer, lang: plan.langFolderName || lang });
  }
  return out;
}

async function executeNewRootRow(acct, item, shouldStop, onAdsetCreated = null) {
  const product = String(item.product || 'AT').toUpperCase();
  const offer = String(item.newOffer || '').trim();
  const lang = String(item.newLang || '').trim();
  if (!offer || !lang) {
    throw new Error('Select a valid Drive Root folder and Language subfolder before applying New Root.');
  }
  const nAds = Math.max(1, Math.min(10, parseInt(item.nAds, 10) || 4));
  const newAdsetName = `${product === 'BOTH' ? 'AT+MT' : product} ${offer} ${lang} Series 1`;

  // Fetch Drive files (honoring account direction & AT+MT 50/50 split), copy adset shell, and resolve template identity
  const [plan, newAdsetId, idInfo] = await Promise.all([
    resolveDualProductDrivePlan({
      product,
      offer,
      lang,
      adsCount: nAds,
      acct,
      fetchProductGroups: (p, o, l) => listFilesInDriveFolder(p, o, l, 1)
    }),
    copyEmptyAdset(acct, item.adsetId, newAdsetName, item.desiredBudgetRs || item.budgetRs, shouldStop, relaunchBidOpts(item)),
    resolveTemplateIdentity(acct, item.adsetId, lang, shouldStop, product === 'MT' ? 'MT' : '')
  ]);
  if (onAdsetCreated && newAdsetId) onAdsetCreated(String(newAdsetId));
  const groups = (plan.groups || []).slice(0, nAds);
  if (!groups.length) {
    await metaRequest(`/${newAdsetId}`, 'DELETE', null, acct.token, 1, { accountName: acct.name }).catch(() => { });
    throw new Error(plan.reason || `No media found in Drive for ${product} / ${offer} / ${lang}`);
  }

  let created = 0;
  const errs = [];
  let createdGroups = [];
  try {
    const out = await createAdsFromDriveGroups(acct, { adsetId: newAdsetId, groups, product, offer, lang, idInfo, shouldStop });
    created = out.created;
    errs.push(...out.errs);
    createdGroups = out.createdGroups || [];
  } catch (loopErr) {
    if (/STOPPED|Emergency Stop/i.test(loopErr.message || '') && newAdsetId) {
      await deleteAdSetCompletely(acct, newAdsetId).catch(() => { });
    }
    throw loopErr;
  }

  if (created === 0) {
    await metaRequest(`/${newAdsetId}`, 'DELETE', null, acct.token, 1, { accountName: acct.name });
    throw new Error(`0 ads created from Drive (${errs[0] || 'unknown'}). Original ad set kept ACTIVE.`);
  }

  if (newAdsetId && createdGroups.length) {
    commitDriveMemorySelection(newAdsetId, acct.name, plan.wrapResets, createdGroups, {
      product: product === 'BOTH' ? 'AT' : product,
      offer: plan.offerName || offer,
      lang: plan.langFolderName || lang
    });
  }

  await Promise.all([
    metaRequest(`/${newAdsetId}`, 'POST', { status: 'ACTIVE' }, acct.token, 1, { accountName: acct.name, shouldStop }),
    metaRequest(`/${item.adsetId}`, 'POST', { status: 'PAUSED' }, acct.token, 1, { accountName: acct.name, shouldStop, entityType: 'adset', entityId: item.adsetId })
  ]);
  recordPush({ adsetId: newAdsetId, account: acct.name, name: newAdsetName, kind: 'New Root', product, offer, lang, campaignName: item.campaignName, source: item.adsetName });
  return `New Root "${newAdsetName}" live (${created}/${groups.length} ads, old paused)`;
}

async function applyAnalyzerActions({ items = [], userName = 'Team', jobId = '', resume = false, onProgress = () => { } }) {
  const startedAt = Date.now();
  const st = loadStore();

  let cp = null;
  let effectiveItems = [];
  if (resume) {
    cp = loadRelaunchCheckpoint();
    if (!cp) return { ok: true, results: [], resumed: true, message: 'No pending Relaunch checkpoint found.' };
    // Clean up any partial new Ad Sets that were interrupted mid-copy before resuming
    if (cp.inProgress && typeof cp.inProgress === 'object') {
      for (const [uid, prog] of Object.entries(cp.inProgress)) {
        if (prog && prog.newAdsetId && prog.account && st.accounts[prog.account]) {
          onProgress(`Cleaning up incomplete Relaunch Ad Set (${prog.newAdsetId}) on ${prog.account}...`);
          await deleteAdSetCompletely(st.accounts[prog.account], prog.newAdsetId).catch(() => { });
        }
        delete cp.inProgress[uid];
      }
      saveRelaunchCheckpoint(cp);
    }
    const doneSet = new Set(cp.completedUids || []);
    effectiveItems = (cp.items || []).filter(i => i && i.action && i.action !== 'Keep' && !doneSet.has(i.uid));
  } else {
    effectiveItems = items.filter(i => i && i.action && i.action !== 'Keep');
    cp = {
      active: true,
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      userName,
      items: effectiveItems,
      completedUids: [],
      inProgress: {}
    };
    if (effectiveItems.length) saveRelaunchCheckpoint(cp);
  }

  const byAcct = new Map();
  let totalItems = 0;
  for (const it of effectiveItems) {
    const name = String(it.account || '').toUpperCase();
    if (!byAcct.has(name)) byAcct.set(name, []);
    byAcct.get(name).push(it);
    totalItems++;
  }

  const results = [];
  const logEntries = [];
  const accts = Array.from(byAcct.keys()).map(k => st.accounts[k]).filter(Boolean);
  let completedGlobal = 0;
  const lanesState = {
    1: { status: 'idle', label: 'Standby', done: 0 },
    2: { status: 'idle', label: 'Standby', done: 0 },
    3: { status: 'idle', label: 'Standby', done: 0 }
  };

  const emitProgress = msg => {
    onProgress(msg, {
      done: completedGlobal,
      total: totalItems,
      lanes: {
        1: { ...lanesState[1] },
        2: { ...lanesState[2] },
        3: { ...lanesState[3] }
      }
    });
  };

  // Queue: one account at a time (MA1 -> MA2 -> ... -> FA5); only the current account is locked.
  // An account that hits its API limit (or is busy with another job) is parked: the queue does the
  // next account meanwhile and comes back for the rest once the cooldown is over.
  const failItemsBlocked = (acct, list, reason) => {
    for (const it of list) {
      completedGlobal++;
      results.push({ uid: it.uid, adsetId: it.adsetId, adsetName: it.adsetName || it.adsetId, action: it.action, account: acct.name, ok: false, message: reason });
      logEntries.push({
        account: acct.name,
        state: it.state || resolveState(it.campaignName) || 'Unmapped',
        campaign: it.campaignName || '',
        adset: it.adsetName || '',
        target: it.adsetName || it.adsetId,
        targetId: it.adsetId,
        action: String(it.action || 'ACTION').toUpperCase(),
        ok: false,
        detail: it.reason || '',
        result: 'FAILED',
        error: reason
      });
    }
  };
  await runAccountQueue({
    accts,
    itemsByAcct: byAcct,
    jobId,
    lockInfo: (acct, n) => ({ holder: userName, task: 'Analyzer Apply', detail: `${n} ad set(s) · 3 lanes` }),
    shouldStop: () => isJobStopped(jobId),
    say: msg => emitProgress(msg),
    onGiveUp: failItemsBlocked
  }, async (acct, list, ctx) => {
    const shouldStop = () => isJobStopped(jobId);
    const laneCount = Math.min(3, list.length);
    let nextIdx = 0;
    let acctDone = 0;

    const runLane = async laneNum => {
      while (true) {
        if (shouldStop()) break;
        if (ctx.shouldPark()) break; // API limit: leave the rest for later, the queue moves to the next account
        // Adaptive throttle: if account API usage hits >=80%, defer lanes 2 & 3 so lane 1 completes safely
        if (laneNum > 1) {
          const snap = getAccountApiSnapshot(acct.name);
          if (snap.inCooldown || snap.status === 'cooldown') break;
          if (snap.effectivePct >= (snap.softWarnPct || 80)) {
            lanesState[laneNum].status = 'throttled';
            lanesState[laneNum].label = `${acct.name} API ${snap.effectivePct}% — yielding to Column 1`;
            emitProgress(`Column ${laneNum} yielding to Column 1 (${acct.name} API usage ${snap.effectivePct}%)`);
            await new Promise(r => setTimeout(r, 1200));
            continue;
          }
        }

        const i = nextIdx++;
        if (i >= list.length) break;
        const it = list[i];

        lanesState[laneNum].status = 'working';
        lanesState[laneNum].label = `${acct.name} · ${it.action}: ${it.adsetName || it.adsetId}`;
        updateAccountLock(acct.name, `3-Lane (${acctDone}/${list.length}) · C${laneNum}: ${it.adsetName}`);
        emitProgress(`[Col ${laneNum}] ${acct.name}: ${it.action} "${it.adsetName}" (${acctDone + 1}/${list.length})...`);

        let parkedItem = false;
        try {
          const trackCreated = (newAsId) => {
            cp.inProgress[it.uid] = { account: acct.name, newAdsetId: newAsId, action: it.action };
            saveRelaunchCheckpoint(cp);
          };
          const runOnce = async () => {
            if (it.action === 'Stop') {
              const res = await metaRequest(`/${it.adsetId}`, 'POST', { status: 'PAUSED' }, acct.token, 2, { accountName: acct.name, shouldStop, entityType: 'adset', entityId: it.adsetId });
              if (res && res.error) throw new Error(parseMetaError(res));
              return 'Paused on Meta';
            }
            if (it.action === 'Relaunch') return executeRelaunchRow(acct, it, shouldStop, trackCreated);
            if (it.action === 'New Root') return executeNewRootRow(acct, it, shouldStop, trackCreated);
            return '';
          };
          // Temporary Meta trouble (rate limit, timeout, network): clean up, take a break, try again
          let message = '';
          for (let attempt = 1; ; attempt++) {
            try {
              message = await runOnce();
              if (attempt > 1) message += ` (worked on try ${attempt})`;
              break;
            } catch (err) {
              const msg = String((err && err.message) || err || '');
              if (ctx.parkOnLimitError(err)) {
                // undo the half-made copy; the whole action is redone when the queue comes back here
                const halfId = cp.inProgress[it.uid] && cp.inProgress[it.uid].newAdsetId;
                if (halfId) await deleteAdSetCompletely(acct, halfId).catch(() => { });
                throw Object.assign(new Error('PARKED: ' + msg), { parked: true });
              }
              if (attempt >= RETRY_BREAKS_SEC.length + 1 || !isTemporaryMetaError(msg) || shouldStop()) throw err;
              const half = cp.inProgress[it.uid] && cp.inProgress[it.uid].newAdsetId;
              if (half) {
                await deleteAdSetCompletely(acct, half).catch(() => { });
                delete cp.inProgress[it.uid];
                saveRelaunchCheckpoint(cp);
              }
              const waitSec = RETRY_BREAKS_SEC[attempt - 1];
              lanesState[laneNum].status = 'throttled';
              lanesState[laneNum].label = `${acct.name}: break ${waitSec}s, then retry "${it.adsetName}"`;
              emitProgress(`☕ ${acct.name}: "${it.adsetName}" failed (${msg.slice(0, 90)}) — break ${waitSec}s, then try ${attempt + 1}/${RETRY_BREAKS_SEC.length + 1}`);
              const until = Date.now() + waitSec * 1000;
              while (Date.now() < until && !shouldStop()) await new Promise(r => setTimeout(r, 1000));
              if (shouldStop()) throw err;
              lanesState[laneNum].status = 'working';
            }
          }
          delete cp.inProgress[it.uid];
          if (!cp.completedUids.includes(it.uid)) cp.completedUids.push(it.uid);
          saveRelaunchCheckpoint(cp);

          results.push({ uid: it.uid, adsetId: it.adsetId, adsetName: it.adsetName || it.adsetId, action: it.action, account: acct.name, ok: true, message });
          logEntries.push({
            account: acct.name,
            state: it.state || resolveState(it.campaignName) || 'Unmapped',
            campaign: it.campaignName || '',
            adset: it.adsetName || '',
            target: it.adsetName || it.adsetId,
            targetId: it.adsetId,
            action: String(it.action || 'ACTION').toUpperCase(),
            ok: true,
            detail: it.reason || `Budget ₹${it.desiredBudgetRs || it.budgetRs || ''}`,
            result: message
          });
          ctx.markDone(it);
        } catch (e) {
          delete cp.inProgress[it.uid];
          saveRelaunchCheckpoint(cp);
          if (e && e.parked) {
            parkedItem = true;
          } else {
            ctx.markDone(it);
            results.push({ uid: it.uid, adsetId: it.adsetId, adsetName: it.adsetName || it.adsetId, action: it.action, account: acct.name, ok: false, message: e.message });
            logEntries.push({
              account: acct.name,
              state: it.state || resolveState(it.campaignName) || 'Unmapped',
              campaign: it.campaignName || '',
              adset: it.adsetName || '',
              target: it.adsetName || it.adsetId,
              targetId: it.adsetId,
              action: String(it.action || 'ACTION').toUpperCase(),
              ok: false,
              detail: it.reason || '',
              result: 'FAILED',
              error: e.message
            });
          }
        }
        if (parkedItem) break;
        acctDone++;
        completedGlobal++;
        lanesState[laneNum].done++;
        emitProgress(`Completed ${completedGlobal}/${totalItems} (${acct.name} ${acctDone}/${list.length})`);
      }
      lanesState[laneNum].status = 'done';
      lanesState[laneNum].label = `Finished (${lanesState[laneNum].done} done)`;
    };

    await Promise.all(Array.from({ length: laneCount }, (_, idx) => runLane(idx + 1)));

    const okCount = results.filter(r => r.account === acct.name && r.ok).length;
    appendTeamActivity({ user: userName, module: 'Adset Analyzer', account: acct.name, summary: `Applied ${okCount}/${list.length} actions (3-lane parallel)` });
  });

  const doneSet = new Set(cp.completedUids || []);
  const pendingAfter = (cp.items || []).filter(i => i && !doneSet.has(i.uid));
  const jobStopped = isJobStopped(jobId);
  if (!pendingAfter.length && !jobStopped) {
    clearRelaunchCheckpoint();
  } else {
    cp.active = pendingAfter.length > 0;
    cp.manualStopped = !!jobStopped;
    cp.updatedAt = new Date().toISOString();
    saveRelaunchCheckpoint(cp);
  }

  recordAutomationRun({
    module: 'analyzer',
    moduleLabel: 'Adset Analyzer',
    source: `manual:${userName}`,
    elapsedSec: Math.round((Date.now() - startedAt) / 1000),
    entries: logEntries
  });

  return { ok: true, results, remainingPending: pendingAfter.length };
}

// ══════════════════════════════════════════════════════════════════════════════
// 2. AUTO AD PUSHER (from ad pusher)
// ══════════════════════════════════════════════════════════════════════════════
const LIVE_AD_STATUSES = new Set(['ACTIVE', 'PENDING_REVIEW', 'IN_PROCESS']);

async function scanAdPusher({ accounts = ['ALL'], targetLiveAds = 6, skipExcluded = false } = {}) {
  // Automation runs skip the campaigns excluded from the Auto Ad Pusher (Rules & Auto-Pilot)
  const excludedIds = new Set(skipExcluded ? getExcludedCampaignIds('pusherAuto') : []);
  const targetAccts = resolveAccounts(accounts);
  const tgt = Math.max(1, Math.min(20, parseInt(targetLiveAds, 10) || 6));

  const [atOffers, mtOffers] = await Promise.all([
    getRootsForProduct('AT').catch(() => []),
    getRootsForProduct('MT').catch(() => [])
  ]);
  const offersByProduct = { AT: atOffers, MT: mtOffers };

  const rows = [];
  const errors = [];
  const rateLimitedAccounts = [];

  await mapAccountsBounded(targetAccts, async acct => {
    const preSnap = getAccountApiSnapshot(acct.name);
    if (preSnap.inCooldown || preSnap.status === 'cooldown') {
      rateLimitedAccounts.push({
        account: acct.name,
        cooldownSecLeft: preSnap.cooldownSecLeft || 300,
        reason: preSnap.lastReason || `API usage ${preSnap.effectivePct}%`
      });
      return;
    }
    try {
      // 1. Fetch active ad sets in active campaigns
      const adsets = [];
      const asUrl = `/${acct.id}/adsets?fields=id,name,effective_status,campaign{id,name,effective_status},promoted_object&effective_status=${encodeURIComponent('["ACTIVE"]')}&limit=250`;
      await fetchAllMeta(asUrl, acct.token, as => {
        const camp = as.campaign || {};
        if (/^\s*PIN\s*\|/i.test(camp.name || '')) return; // Pin Campaigns have their own rules
        if (excludedIds.has(String(camp.id || '')) || excludedIds.has(String(as.id))) return;
        if ((camp.effective_status || '').toUpperCase() !== 'ACTIVE') return;
        const po = as.promoted_object || {};
        if (po.product_catalog_id || po.product_set_id) return; // skip catalog adsets safely
        adsets.push({
          id: String(as.id),
          name: as.name || String(as.id),
          campaignName: camp.name || ''
        });
      }, { accountName: acct.name, maxPages: 12, failFastOnCooldown: true });

      if (!adsets.length) return;

      // 2. Fetch all ads for this account once and group by adset_id (saves dozens of calls)
      const adsByAdset = {};
      const adsUrl = `/${acct.id}/ads?fields=id,name,status,effective_status,adset_id&limit=500`;
      await fetchAllMeta(adsUrl, acct.token, ad => {
        const aid = String(ad.adset_id || '');
        if (!aid) return;
        if (!adsByAdset[aid]) {
          adsByAdset[aid] = {
            liveCount: 0,
            maxNum: 0,
            templateAdId: null,
            anyAdId: null,
            allByProd: { AT: [], MT: [], ANY: [] },
            liveByProd: { AT: [], MT: [], ANY: [] }
          };
        }
        const info = adsByAdset[aid];
        const st = String(ad.status || '').toUpperCase();
        const eff = String(ad.effective_status || '').toUpperCase();
        const adProd = ownProductOfName(ad.name) || 'ANY';
        if (st !== 'DELETED' && st !== 'ARCHIVED') {
          const num = adNumberFromName(ad.name);
          if (num > info.maxNum) info.maxNum = num;
          if (num > 0) (info.allByProd[adProd] || info.allByProd.ANY).push(num);
          if (!info.anyAdId) info.anyAdId = String(ad.id);
        }
        if (LIVE_AD_STATUSES.has(eff)) {
          info.liveCount++;
          const num = adNumberFromName(ad.name);
          if (num > 0) (info.liveByProd[adProd] || info.liveByProd.ANY).push(num);
        }
        if (!info.templateAdId && eff === 'ACTIVE') info.templateAdId = String(ad.id);
      }, { accountName: acct.name, maxPages: 25, failFastOnCooldown: true });

      for (const as of adsets) {
        const info = adsByAdset[as.id] || {
          liveCount: 0, maxNum: 0, templateAdId: null, anyAdId: null,
          allByProd: { AT: [], MT: [], ANY: [] },
          liveByProd: { AT: [], MT: [], ANY: [] }
        };
        const needed = Math.max(0, tgt - info.liveCount);
        if (needed === 0) continue;

        const parsed = parseAdSetFlexible(as.name, as.campaignName, offersByProduct);
        if (!parsed.valid) {
          rows.push({
            uid: `push_${acct.name}_${as.id}`,
            account: acct.name,
            state: resolveState(as.campaignName) || 'Unmapped',
            adsetId: as.id,
            adsetName: as.name,
            campaignName: as.campaignName,
            liveCount: info.liveCount,
            targetCount: tgt,
            needed,
            maxNum: info.maxNum,
            driveOrder: acct.driveOrder || 'asc',
            canPush: false,
            reason: parsed.reason,
            product: '',
            offer: '',
            lang: '',
            availableCount: 0,
            plannedFiles: []
          });
          continue;
        }

        const plan = await resolveDualProductDrivePlan({
          product: parsed.product,
          offer: parsed.offer,
          lang: parsed.lang,
          adsCount: needed,
          targetTotal: tgt,
          acct,
          adsetId: as.id,
          existingLiveByProd: info.liveByProd,
          existingAnyByProd: info.allByProd,
          fetchProductGroups: (p, o, l) => listFilesInDriveFolder(p, o, l, 1)
        });
        const avail = plan.groups || [];
        const planned = avail.slice(0, needed).map(f => {
          const fp = f._product || (parsed.product === 'BOTH' ? 'AT' : parsed.product);
          return {
            product: fp,
            num: f.num,
            name: f.name,
            type: f.isPair ? 'pair' : f.type,
            adName: `${fp}_${plan.langFolderName || parsed.lang}_${plan.offerName || parsed.offer}_${f.num}`
          };
        });

        rows.push({
          uid: `push_${acct.name}_${as.id}`,
          account: acct.name,
          state: resolveState(as.campaignName) || 'Unmapped',
          adsetId: as.id,
          adsetName: as.name,
          campaignName: as.campaignName,
          liveCount: info.liveCount,
          targetCount: tgt,
          needed,
          maxNum: info.maxNum,
          driveOrder: plan.direction || acct.driveOrder || 'asc',
          memCount: plan.usedMemoryCount || 0,
          wrapped: !!(plan.wrapResets && plan.wrapResets.length),
          existingLiveByProd: info.liveByProd,
          existingAnyByProd: info.allByProd,
          canPush: planned.length > 0,
          reason: planned.length >= needed ? 'Ready' : (planned.length > 0 ? `Partial (${planned.length}/${needed} in Drive)` : plan.reason),
          product: parsed.product,
          offer: plan.offerName || parsed.offer,
          lang: plan.langFolderName || parsed.lang,
          availableCount: plan.availableCount || avail.length,
          plannedFiles: planned
        });
      }
    } catch (e) {
      if (e.isApiLimit || /API_LIMIT_REACHED/i.test(e.message)) {
        const snap = getAccountApiSnapshot(acct.name);
        rateLimitedAccounts.push({
          account: acct.name,
          cooldownSecLeft: e.cooldownSecLeft || snap.cooldownSecLeft || 300,
          reason: e.reason || snap.lastReason || e.message
        });
      } else {
        errors.push(`${acct.name}: ${e.message}`);
      }
    }
  }, 3);

  rows.sort((a, b) => (Number(b.canPush) - Number(a.canPush)) || (b.needed - a.needed));
  return {
    ok: true,
    targetLiveAds: tgt,
    counts: {
      shortAdsets: rows.length,
      readyToPush: rows.filter(r => r.canPush).length,
      totalAdsNeeded: rows.reduce((s, r) => s + r.needed, 0),
      totalPlanned: rows.reduce((s, r) => s + r.plannedFiles.length, 0)
    },
    rows,
    errors,
    rateLimitedAccounts
  };
}

async function pushTopUpAds({ items = [], partnershipMode = 'config', userName = 'Team', jobId = '', onProgress = () => { }, recordLog = true }) {
  const startedAt = Date.now();
  const st = loadStore();
  const rawMode = String(partnershipMode || 'config').trim().toLowerCase();
  const mode = (rawMode === 'block' || rawMode === 'template') ? rawMode : 'config';
  const byAcct = new Map();
  for (const it of items) {
    const name = String(it.account || '').toUpperCase();
    if (!byAcct.has(name)) byAcct.set(name, []);
    byAcct.get(name).push(it);
  }

  const results = [];
  const logEntries = [];
  const uploadCache = new Map();
  const accts = Array.from(byAcct.keys()).map(k => st.accounts[k]).filter(Boolean);

  // 2 unblocked accounts simultaneously + skip locked/cooldown accounts first & return cleanly when unlocked
  await runAccountQueue({
    accts,
    itemsByAcct: byAcct,
    jobId,
    concurrency: 2,
    lockInfo: (acct, n) => ({ holder: userName, task: 'Ad Pusher Top-Up', detail: `${n} ad set(s)` }),
    shouldStop: () => isJobStopped(jobId),
    say: msg => { try { onProgress(msg); } catch { } },
    onGiveUp: (acct, rem, reason) => {
      for (const it of rem) {
        results.push({ uid: it.uid, adsetId: it.adsetId, adsetName: it.adsetName, campaignName: it.campaignName, state: it.state || resolveState(it.campaignName), account: acct.name, ok: false, created: 0, message: reason });
      }
    }
  }, async (acct, list, ctx) => {
    const uploadImgCached = (fileObj, shouldStop) => {
      const ck = `img:${acct.name}:${fileObj.id || fileObj.name}`;
      if (uploadCache.has(ck)) return uploadCache.get(ck);
      const p = uploadImageToMeta(acct, fileObj, shouldStop).catch(err => { uploadCache.delete(ck); throw err; });
      uploadCache.set(ck, p);
      return p;
    };
    const uploadVidCached = (fileObj, shouldStop) => {
      const ck = `vid:${acct.name}:${fileObj.id || fileObj.name}`;
      if (uploadCache.has(ck)) return uploadCache.get(ck);
      const p = uploadVideoToMeta(acct, fileObj, shouldStop).catch(err => { uploadCache.delete(ck); throw err; });
      uploadCache.set(ck, p);
      return p;
    };

    const shouldStop = () => isJobStopped(jobId);
    let totalCreatedAcct = 0;

    for (let idx = 0; idx < list.length; idx++) {
      if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
      if (ctx.shouldPark()) break;
      const it = list[idx];
      updateAccountLock(acct.name, `Top-up ${idx + 1}/${list.length}: ${it.adsetName}`);
      onProgress(`${acct.name}: Pushing to "${it.adsetName}" (${idx + 1}/${list.length})...`);

      try {
        const plan = await resolveDualProductDrivePlan({
          product: it.product || 'AT',
          offer: it.offer,
          lang: it.lang,
          adsCount: it.needed || 6,
          targetTotal: it.targetCount || null,
          acct,
          adsetId: it.adsetId,
          directionOverride: it.driveOrder || acct.driveOrder || '',
          existingLiveByProd: it.existingLiveByProd || null,
          existingAnyByProd: it.existingAnyByProd || null,
          fetchProductGroups: (p, o, l) => listFilesInDriveFolder(p, o, l, 1)
        });
        const groups = (plan.groups || []).slice(0, it.needed || 6);
        if (!groups.length) {
          const msg = plan.reason || 'No unused Drive files';
          results.push({ uid: it.uid, adsetId: it.adsetId, adsetName: it.adsetName, campaignName: it.campaignName, state: it.state || resolveState(it.campaignName), account: acct.name, ok: false, created: 0, message: msg });
          logEntries.push({
            account: acct.name,
            state: it.state || resolveState(it.campaignName) || 'Unmapped',
            campaign: it.campaignName || '',
            adset: it.adsetName || '',
            target: it.adsetName || it.adsetId,
            targetId: it.adsetId,
            action: 'TOP-UP PUSH',
            ok: false,
            detail: `${it.product || ''} ${it.offer || ''} ${it.lang || ''} (+${it.needed || 0})`.trim(),
            result: 'FAILED',
            error: msg
          });
          ctx.markDone(it);
          continue;
        }

        const idInfo = await resolveTemplateIdentity(acct, it.adsetId, it.lang, shouldStop, it.product === 'MT' ? 'MT' : '');
        const passes = resolveAccountPolicyPasses(acct);
        const passSummary = passes.map(p => p.label).join(' + ');
        const errs = [];
        const pushedGroups = [];

        const createdSlots = await runBoundedPool(groups, 3, async g => {
          if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
          const gProd = String(g._product || (it.product === 'BOTH' ? 'AT' : it.product) || 'AT').toUpperCase();
          const gDestUrl = effectiveDestUrl(acct, idInfo.destUrl, gProd);
          const gCopy = gProd === 'MT' ? getAdCopyForLang(it.lang, 'MT') : (idInfo.copy || getAdCopyForLang(it.lang, 'AT'));
          const baseAdName = `${gProd}_${plan.langFolderName || it.lang}_${plan.offerName || it.offer}_${g.num}`;
          try {
            let mediaSpec;
            if (g.isPair && g.fb.type === 'image' && g.ig.type === 'image') {
              const [fbHash, igHash] = await Promise.all([uploadImgCached(g.fb, shouldStop), uploadImgCached(g.ig, shouldStop)]);
              mediaSpec = { kind: 'pac_img', fbHash, igHash };
            } else if (g.isPair && g.fb.type === 'video' && g.ig.type === 'video') {
              const [fbVid, igVid] = await Promise.all([uploadVidCached(g.fb, shouldStop), uploadVidCached(g.ig, shouldStop)]);
              mediaSpec = { kind: 'pac_vid', fbVid, igVid };
            } else if (g.type === 'video' || (g.isPair && (g.fb.type === 'video' || g.ig.type === 'video'))) {
              const vidTarget = (g.isPair && (g.fb.type === 'video' || g.ig.type === 'video'))
                ? (g.fb.type === 'video' ? g.fb : g.ig)
                : g.primaryFile;
              const vidData = await uploadVidCached(vidTarget, shouldStop);
              mediaSpec = { kind: 'single_vid', vidData };
            } else {
              const imageHash = await uploadImgCached(g.primaryFile, shouldStop);
              mediaSpec = { kind: 'single_img', imageHash };
            }

            const slotIds = [];
            for (const pm of passes) {
              const adName = `${baseAdName}${pm.suffix}`;
              let creativeId;
              if (mediaSpec.kind === 'pac_img') {
                creativeId = await createPACCreative(acct, {
                  name: `${adName} PAC Creative`,
                  pageId: idInfo.pageId,
                  sponsorPageId: pm.sponsorPageId,
                  fbHash: mediaSpec.fbHash,
                  igHash: mediaSpec.igHash,
                  destUrl: gDestUrl,
                  copy: gCopy
                });
              } else if (mediaSpec.kind === 'pac_vid') {
                creativeId = await createVideoPACCreative(acct, {
                  name: `${adName} Video PAC Creative`,
                  pageId: idInfo.pageId,
                  sponsorPageId: pm.sponsorPageId,
                  fbVid: mediaSpec.fbVid,
                  igVid: mediaSpec.igVid,
                  destUrl: gDestUrl,
                  copy: gCopy
                });
              } else if (mediaSpec.kind === 'single_vid') {
                creativeId = await createVideoCreative(acct, {
                  name: `${adName} Video Creative`,
                  pageId: idInfo.pageId,
                  sponsorPageId: pm.sponsorPageId,
                  videoId: mediaSpec.vidData.videoId,
                  thumbUrl: mediaSpec.vidData.thumbUrl,
                  thumbHash: mediaSpec.vidData.thumbHash,
                  destUrl: gDestUrl,
                  copy: gCopy
                });
              } else {
                creativeId = await createSingleCreative(acct, {
                  name: `${adName} Creative`,
                  pageId: idInfo.pageId,
                  sponsorPageId: pm.sponsorPageId,
                  imageHash: mediaSpec.imageHash,
                  destUrl: gDestUrl,
                  copy: gCopy
                });
              }

              const adPayload = { name: adName, adset_id: it.adsetId, creative: JSON.stringify({ creative_id: creativeId }), status: 'ACTIVE' };
              let adRes = await metaRequest(`/${acct.id}/ads`, 'POST', adPayload, acct.token, 2, { accountName: acct.name, shouldStop });
              if (adRes && adRes.error && /1359036|too many adgroups/i.test(parseMetaError(adRes))) {
                await freeAccountQuotaWithLock(acct, 10);
                adRes = await metaRequest(`/${acct.id}/ads`, 'POST', adPayload, acct.token, 1, { accountName: acct.name, shouldStop });
              }
              if (!adRes || !adRes.id) errs.push(parseMetaError(adRes));
              else slotIds.push(String(adRes.id));
            }
            if (slotIds.length) pushedGroups.push(g);
            return slotIds;
          } catch (eAd) {
            errs.push(eAd.message);
            return [];
          }
        });

        const flatIds = createdSlots.flat().filter(Boolean);
        const created = flatIds.length;
        if (pushedGroups.length && it.adsetId) {
          commitDriveMemorySelection(it.adsetId, acct.name, plan.wrapResets, pushedGroups, {
            product: it.product === 'BOTH' ? 'AT' : (it.product || 'AT'),
            offer: plan.offerName || it.offer,
            lang: plan.langFolderName || it.lang
          });
        }
        totalCreatedAcct += created;
        const partialErrTxt = errs.length ? `; ${errs.length} ad failed: ${errs[0]}` : '';
        const rowMsg = created > 0
          ? `Created ${created} ad(s) [${passSummary}]${partialErrTxt}`
          : (errs[0] || 'Failed');
        const rowState = it.state || resolveState(it.campaignName) || 'Unmapped';
        results.push({
          uid: it.uid,
          adsetId: it.adsetId,
          adsetName: it.adsetName,
          campaignName: it.campaignName,
          state: rowState,
          account: acct.name,
          ok: created > 0,
          created,
          partialErrors: errs,
          message: rowMsg
        });
        logEntries.push({
          account: acct.name,
          state: rowState,
          campaign: it.campaignName || '',
          adset: it.adsetName || '',
          target: it.adsetName || it.adsetId,
          targetId: it.adsetId,
          action: 'TOP-UP PUSH',
          ok: created > 0,
          detail: `${it.product || ''} ${it.offer || ''} ${it.lang || ''} (${created} ads, ${passSummary})`.trim(),
          result: rowMsg,
          error: created > 0 ? '' : rowMsg
        });
        if (created > 0 && errs.length > 0) {
          logEntries.push({
            account: acct.name,
            state: rowState,
            campaign: it.campaignName || '',
            adset: it.adsetName || '',
            target: `${it.adsetName || it.adsetId} (Partial Ad Failure)`,
            targetId: it.adsetId,
            action: 'TOP-UP AD FAIL',
            ok: false,
            detail: `${errs.length}/${groups.length} ad upload/creation failed`,
            result: 'FAILED',
            error: errs[0]
          });
        }
        ctx.markDone(it);
      } catch (e) {
        if (ctx.parkOnLimitError(e)) return;
        const rowState = it.state || resolveState(it.campaignName) || 'Unmapped';
        results.push({ uid: it.uid, adsetId: it.adsetId, adsetName: it.adsetName, campaignName: it.campaignName, state: rowState, account: acct.name, ok: false, created: 0, message: e.message });
        logEntries.push({
          account: acct.name,
          state: rowState,
          campaign: it.campaignName || '',
          adset: it.adsetName || '',
          target: it.adsetName || it.adsetId,
          targetId: it.adsetId,
          action: 'TOP-UP PUSH',
          ok: false,
          detail: `${it.product || ''} ${it.offer || ''} ${it.lang || ''}`.trim(),
          result: 'FAILED',
          error: e.message
        });
        ctx.markDone(it);
      }
    }

    appendTeamActivity({ user: userName, module: 'Ad Pusher', account: acct.name, summary: `Pushed ${totalCreatedAcct} top-up ad(s) [${mode}]` });
  });

  if (recordLog) {
    recordAutomationRun({
      module: 'pusher_manual',
      moduleLabel: 'Ad Pusher (Top-Up)',
      source: `manual:${userName}`,
      elapsedSec: Math.round((Date.now() - startedAt) / 1000),
      entries: logEntries
    });
  }

  return { ok: true, results, logEntries, partnershipMode: mode };
}

async function runAutoPusherCycle({ accounts = ['ALL'], targetLiveAds = 6, partnershipMode = 'config', userName = 'Auto-Push Timer', jobId = '', source = 'scheduler', dryRun = false, onProgress = () => { } } = {}) {
  const startedAt = Date.now();
  const acctArr = Array.isArray(accounts)
    ? accounts
    : (String(accounts || 'ALL').split(/[,;]+/).map(s => s.trim().toUpperCase()).filter(Boolean));
  const targetAccts = acctArr.length ? acctArr : ['ALL'];
  onProgress(`⏰ Auto-Push scanning short ad sets across ${targetAccts.join(', ')} (Target ${targetLiveAds} live ads)...`);
  try {
    const scan = await scanAdPusher({ accounts: targetAccts, targetLiveAds, skipExcluded: true });
    const readyItems = (scan.rows || []).filter(r => r.canPush && (r.plannedFiles || []).length > 0);
    if (!readyItems.length) {
      const summary = `Scanned ${(scan.rows || []).length} short ad set(s) — none ready in Drive.`;
      recordAutomationRun({
        module: 'pusher_auto',
        moduleLabel: 'Auto Ad Pusher',
        source,
        elapsedSec: Math.round((Date.now() - startedAt) / 1000),
        entries: [],
        errors: scan.errors || [],
        emptyNote: summary
      });
      return {
        ok: true,
        scannedShort: (scan.rows || []).length,
        pushedSets: 0,
        pushedAds: 0,
        errors: scan.errors || [],
        rateLimitedAccounts: scan.rateLimitedAccounts || [],
        summary
      };
    }
    if (dryRun) {
      // Dry run: report exactly which ad sets would get how many ads — nothing is created on Meta
      const wouldAds = readyItems.reduce((n, r) => n + Math.min(r.needed || 0, (r.plannedFiles || []).length), 0);
      const summary = `DRY RUN — would push ${wouldAds} ad(s) into ${readyItems.length} ad set(s). Nothing was created.`;
      recordAutomationRun({
        module: 'pusher_auto',
        moduleLabel: 'Auto Ad Pusher',
        source,
        dryRun: true,
        elapsedSec: Math.round((Date.now() - startedAt) / 1000),
        entries: readyItems.map(r => ({
          account: r.account,
          state: r.state,
          campaign: r.campaignName,
          adset: r.adsetName,
          target: r.adsetName,
          targetId: r.adsetId,
          action: `WOULD PUSH ${Math.min(r.needed || 0, (r.plannedFiles || []).length)} AD(S)`,
          from: `${r.liveCount} live`,
          to: `${Math.min(r.targetCount || 0, (r.liveCount || 0) + (r.plannedFiles || []).length)} live`,
          ok: true,
          detail: `${r.product || ''} ${r.offer || ''} ${r.lang || ''} · files: ${(r.plannedFiles || []).map(f => f.name || f.fileName || f).slice(0, 6).join(', ')}`.trim(),
          result: '(dry run)'
        })),
        errors: scan.errors || [],
        emptyNote: summary
      });
      onProgress(`🧪 ${summary}`);
      return {
        ok: true,
        dryRun: true,
        scannedShort: (scan.rows || []).length,
        pushedSets: 0,
        pushedAds: 0,
        wouldPushSets: readyItems.length,
        wouldPushAds: wouldAds,
        errors: scan.errors || [],
        rateLimitedAccounts: scan.rateLimitedAccounts || [],
        summary
      };
    }
    const pushRes = await pushTopUpAds({
      items: readyItems,
      partnershipMode: 'config',
      userName,
      jobId,
      onProgress,
      recordLog: false
    });
    const okSets = (pushRes.results || []).filter(r => r.ok);
    const totalAds = okSets.reduce((s, r) => s + (r.created || 0), 0);
    const summary = `Pushed ${totalAds} top-up ad(s) across ${okSets.length}/${readyItems.length} ad set(s) (Account Config)`;
    recordAutomationRun({
      module: 'pusher_auto',
      moduleLabel: 'Auto Ad Pusher',
      source,
      elapsedSec: Math.round((Date.now() - startedAt) / 1000),
      entries: pushRes.logEntries || [],
      errors: scan.errors || [],
      emptyNote: summary
    });
    return {
      ok: true,
      scannedShort: (scan.rows || []).length,
      pushedSets: okSets.length,
      pushedAds: totalAds,
      results: pushRes.results || [],
      errors: scan.errors || [],
      rateLimitedAccounts: scan.rateLimitedAccounts || [],
      summary
    };
  } catch (err) {
    recordAutomationRun({
      module: 'pusher_auto',
      moduleLabel: 'Auto Ad Pusher',
      source,
      elapsedSec: Math.round((Date.now() - startedAt) / 1000),
      entries: [{ action: 'JOB ERROR', ok: false, target: 'Auto Ad Pusher', detail: 'Auto-Push cycle aborted', error: err.message }]
    });
    throw err;
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// 3. NON-SPENDING ADS (2-3 DAYS) -> PAUSE & REPLACE WITH SAME ROOT/LANG TOP ADS
// ══════════════════════════════════════════════════════════════════════════════
async function scanZeroSpendAds({ accounts = ['ALL'], days = 2, maxSpend = 5, maxCpt = 250, userKey = '' } = {}) {
  const winDays = Math.max(1, Math.min(14, parseInt(days, 10) || 2));
  const spendCap = Math.max(0, parseFloat(maxSpend));
  const effSpendCap = Number.isFinite(spendCap) ? spendCap : 5;
  const cptCap = Math.max(50, parseFloat(maxCpt) || 250);
  const targetAccts = resolveAccounts(accounts);

  const sinceStr = getIstDateOffsetStr(winDays);
  const untilStr = getIstDateOffsetStr(0);
  const cutoffTs = Date.now() - (Math.max(1, winDays - 0.35) * 86400000);

  const offersPromise = Promise.all([
    getRootsForProduct('AT').catch(() => []),
    getRootsForProduct('MT').catch(() => [])
  ]).then(([AT, MT]) => ({ AT, MT }));

  const topMod = require('./top_ads');
  const cachedTop = topMod.getLastTopAdsScan ? topMod.getLastTopAdsScan(userKey) : { ads: [], backupAds: [] };
  const topPoolAll = [...(cachedTop.ads || []), ...(cachedTop.backupAds || [])];

  const rows = [];
  const errors = [];
  const rateLimitedAccounts = [];

  await mapAccountsBounded(targetAccts, async acct => {
    const preSnap = getAccountApiSnapshot(acct.name);
    if (preSnap.inCooldown || preSnap.status === 'cooldown') {
      rateLimitedAccounts.push({
        account: acct.name,
        cooldownSecLeft: preSnap.cooldownSecLeft || 300,
        reason: preSnap.lastReason || `API usage ${preSnap.effectivePct}%`
      });
      return;
    }

    try {
      const adFields = 'id,name,created_time,effective_status,creative{id},adset{id,name,effective_status,campaign{id,name,effective_status}}';
      const adsUrl = `/${acct.id}/ads?fields=${encodeURIComponent(adFields)}&effective_status=${encodeURIComponent('["ACTIVE"]')}&limit=200`;

      const insFilter = encodeURIComponent(JSON.stringify([{ field: 'ad.effective_status', operator: 'IN', value: ['ACTIVE'] }]));
      const timeRange = encodeURIComponent(JSON.stringify({ since: sinceStr, until: untilStr }));
      const insUrl = `/${acct.id}/insights?level=ad&time_range=${timeRange}&filtering=${insFilter}&fields=ad_id,spend,impressions&limit=500`;

      const activeAds = [];
      const spendMap = new Map();
      const imprMap = new Map();

      await Promise.all([
        fetchAllMeta(adsUrl, acct.token, ad => {
          if (!ad || !ad.id) return;
          const as = ad.adset || {};
          const camp = as.campaign || {};
          if ((as.effective_status || '').toUpperCase() !== 'ACTIVE') return;
          if ((camp.effective_status || '').toUpperCase() !== 'ACTIVE') return;
          if (/^\s*(PIN\s*\||ZJ)/i.test(camp.name || '')) return;
          const createdMs = ad.created_time ? new Date(ad.created_time).getTime() : 0;
          if (!createdMs || isNaN(createdMs) || createdMs > cutoffTs) return;
          activeAds.push(ad);
        }, { accountName: acct.name, maxPages: 15, failFastOnCooldown: true }),
        fetchAllMeta(insUrl, acct.token, ins => {
          if (!ins || !ins.ad_id) return;
          const id = String(ins.ad_id);
          spendMap.set(id, (spendMap.get(id) || 0) + (parseFloat(ins.spend || 0) || 0));
          imprMap.set(id, (imprMap.get(id) || 0) + (parseInt(ins.impressions || 0, 10) || 0));
        }, { accountName: acct.name, maxPages: 15, failFastOnCooldown: true })
      ]);

      const offersByProduct = await offersPromise;

      for (const ad of activeAds) {
        const adId = String(ad.id);
        const spend = spendMap.get(adId) || 0;
        if (spend > effSpendCap) continue;
        const impr = imprMap.get(adId) || 0;
        const as = ad.adset || {};
        const camp = as.campaign || {};
        const campName = camp.name || '';
        const asName = as.name || '';
        const parsed = parseAdSetFlexible(asName, campName, offersByProduct);
        const state = resolveState(campName) || 'Unmapped';
        const prod = parsed.product || campaignProduct(campName);
        const offer = parsed.offer || '';
        const lang = langOrHindi(parsed.lang || 'Hindi');
        const createdMs = ad.created_time ? new Date(ad.created_time).getTime() : 0;
        const ageDays = createdMs ? Math.max(1, Math.floor((Date.now() - createdMs) / 86400000)) : winDays;
        const crId = (ad.creative && ad.creative.id) ? String(ad.creative.id) : '';

        // Match cached Top Ads of the exact same Product + Root + Language
        let rank1 = [];
        let rank2 = [];
        if (offer) {
          const wantOffer = alnum(offer);
          const wantLang = langOrHindi(lang).toLowerCase();
          const matchingPool = topPoolAll.filter(t => {
            if (!t) return false;
            if (String(t.product || '').toUpperCase() !== prod) return false;
            if (alnum(t.offer || '') !== wantOffer) return false;
            if (langOrHindi(t.lang || '').toLowerCase() !== wantLang) return false;
            if (crId && String(t.creativeId || '') === crId) return false;
            return true;
          });
          rank1 = matchingPool.filter(t => Number(t.cpt || 999999) > 0 && Number(t.cpt) <= cptCap)
            .sort((a, b) => (topMod.comparePerf ? topMod.comparePerf(a.sales, a.cpt, b.sales, b.cpt, cptCap) : (a.cpt - b.cpt)));
          rank2 = matchingPool.filter(t => Number(t.cpt || 999999) > cptCap && Number(t.cpt) <= 350 && Number(t.sales || 0) >= 1)
            .sort((a, b) => (topMod.comparePerf ? topMod.comparePerf(a.sales, a.cpt, b.sales, b.cpt, 350) : (a.cpt - b.cpt)));
        }
        const topPick = rank1[0] || rank2[0] || null;

        rows.push({
          uid: `nospend_${acct.name}_${adId}`,
          account: acct.name,
          state,
          adId,
          adName: ad.name || adId,
          creativeId: crId,
          adsetId: String(as.id || ''),
          adsetName: asName,
          campaignId: String(camp.id || ''),
          campaignName: campName,
          createdTime: ad.created_time || '',
          ageDays,
          spend: Math.round(spend * 100) / 100,
          impressions: impr,
          product: prod,
          offer,
          lang,
          valid: !!parsed.valid,
          topAdsCount: rank1.length,
          backupAdsCount: rank2.length,
          topPickName: topPick ? topPick.adName : '',
          topPickCpt: topPick ? topPick.cpt : 0
        });
      }
    } catch (e) {
      if (e.isApiLimit || /API_LIMIT_REACHED/i.test(e.message || '')) {
        const snap = getAccountApiSnapshot(acct.name);
        rateLimitedAccounts.push({
          account: acct.name,
          cooldownSecLeft: e.cooldownSecLeft || snap.cooldownSecLeft || 300,
          reason: e.reason || snap.lastReason || e.message
        });
      } else {
        errors.push(`${acct.name}: ${e.message}`);
      }
    }
  }, 4);

  rows.sort((a, b) => (a.spend - b.spend) || (b.ageDays - a.ageDays) || a.account.localeCompare(b.account));
  return { ok: true, rows, days: winDays, maxSpend: effSpendCap, window: { since: sinceStr, until: untilStr }, errors, rateLimitedAccounts };
}

async function applyZeroSpendAds({
  items = [],
  mode = 'pause_and_replace',
  maxCpt = 250,
  backupMaxCpt = 350,
  partnershipMode = 'config',
  userName = 'Team',
  userKey = '',
  jobId = '',
  onProgress = () => { }
} = {}) {
  const startedAt = Date.now();
  const st = loadStore();
  const topMod = require('./top_ads');
  const cachedTop = topMod.getLastTopAdsScan ? topMod.getLastTopAdsScan(userKey) : { ads: [], backupAds: [] };
  const topPoolAll = [...(cachedTop.ads || []), ...(cachedTop.backupAds || [])];
  const cptCap = Math.max(50, parseFloat(maxCpt) || 250);
  const bakCap = Math.max(cptCap, parseFloat(backupMaxCpt) || 350);

  const byAcct = new Map();
  for (const it of items) {
    const aName = String(it.account || '').toUpperCase();
    if (!byAcct.has(aName)) byAcct.set(aName, []);
    byAcct.get(aName).push(it);
  }
  const accts = Array.from(byAcct.keys()).map(k => st.accounts[k]).filter(Boolean);
  const results = [];
  const logEntries = [];

  await runAccountQueue({
    accounts: accts,
    itemsByAcct: byAcct,
    jobId,
    lockInfo: (acct, n) => ({ holder: userName, task: mode === 'pause_and_replace' ? 'Zero-Spend Pause & Replace' : 'Zero-Spend Pause', detail: `${n} ad(s)` }),
    shouldStop: () => isJobStopped(jobId),
    say: onProgress,
    onGiveUp: (acct, rem, reason) => {
      for (const it of rem) {
        results.push({ uid: it.uid, adId: it.adId, adsetId: it.adsetId, account: acct.name, ok: false, message: reason });
      }
    }
  }, async (acct, acctItems, ctx) => {
    const shouldStop = () => isJobStopped(jobId);
    const byAdset = new Map();
    for (const it of acctItems) {
      const k = String(it.adsetId || it.adId);
      if (!byAdset.has(k)) byAdset.set(k, []);
      byAdset.get(k).push(it);
    }

    const groups = Array.from(byAdset.values());
    const uploadCache = new Map();

    await runBoundedPool(groups, 3, async groupItems => {
      if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
      if (ctx.shouldPark()) return;

      const sample = groupItems[0];
      let pausedCount = 0;
      const pausedItems = [];

      for (const it of groupItems) {
        try {
          await updateAdStatusWithCreativeFallback(acct, it.adId, 'PAUSED', it.adName, shouldStop);
          pausedCount++;
          pausedItems.push(it);
          if (mode === 'pause_only') {
            ctx.markDone(it);
            results.push({ uid: it.uid, adId: it.adId, adsetId: it.adsetId, account: acct.name, ok: true, message: 'PAUSED (0-spend)' });
            logEntries.push({ account: acct.name, state: it.state || '', campaign: it.campaignName || '', adset: it.adsetName || '', target: it.adName || it.adId, targetId: it.adId, action: 'PAUSE ZERO-SPEND', ok: true, detail: `Spend ₹${it.spend}`, result: 'PAUSED' });
          }
        } catch (err) {
          if (/API_LIMIT|4\b|17\b|32\b|613\b|80004/i.test(String(err.message || '')) && ctx.parkOnLimitError(err)) return;
          ctx.markDone(it);
          results.push({ uid: it.uid, adId: it.adId, adsetId: it.adsetId, account: acct.name, ok: false, message: `Pause failed: ${err.message}` });
          logEntries.push({ account: acct.name, state: it.state || '', campaign: it.campaignName || '', adset: it.adsetName || '', target: it.adName || it.adId, targetId: it.adId, action: 'PAUSE ZERO-SPEND', ok: false, result: 'FAILED', error: err.message });
        }
      }

      if (mode !== 'pause_and_replace' || !pausedCount) return;

      let repSummary = '';
      let repErr = '';
      try {
        const wantOffer = alnum(sample.offer || '');
        const wantLang = langOrHindi(sample.lang || '').toLowerCase();
        const wantProd = String(sample.product || 'AT').toUpperCase();
        let topCreated = 0;
        let driveCreated = 0;

        if (wantOffer && sample.adsetId) {
          const matchingPool = topPoolAll.filter(t => {
            if (!t) return false;
            if (String(t.product || '').toUpperCase() !== wantProd) return false;
            if (alnum(t.offer || '') !== wantOffer) return false;
            if (langOrHindi(t.lang || '').toLowerCase() !== wantLang) return false;
            return true;
          });
          const rank1 = matchingPool.filter(t => Number(t.cpt || 999999) > 0 && Number(t.cpt) <= cptCap)
            .sort((a, b) => (topMod.comparePerf ? topMod.comparePerf(a.sales, a.cpt, b.sales, b.cpt, cptCap) : (a.cpt - b.cpt)));
          const rank2 = matchingPool.filter(t => Number(t.cpt || 999999) > cptCap && Number(t.cpt) <= bakCap && Number(t.sales || 0) >= 1)
            .sort((a, b) => (topMod.comparePerf ? topMod.comparePerf(a.sales, a.cpt, b.sales, b.cpt, bakCap) : (a.cpt - b.cpt)));
          const orderedPool = [...rank1, ...rank2];

          if (orderedPool.length && topMod.deployTopAdsIntoAdSet) {
            const pMode = partnershipMode === 'config' ? 'Auto' : partnershipMode;
            const out = await topMod.deployTopAdsIntoAdSet({
              tgtAcct: acct,
              targetAdsetId: sample.adsetId,
              sourceAds: orderedPool,
              allAccountsMap: st.accounts,
              partnershipMode: pMode,
              launchStatus: 'ACTIVE',
              maxAds: pausedCount,
              targetTotalMode: false,
              keepOrder: true,
              uploadCache,
              shouldStop
            });
            topCreated = out.created || 0;
          }

          const remaining = pausedCount - topCreated;
          if (remaining > 0) {
            const dOut = await fillAdSetFromDrive(acct, {
              adsetId: sample.adsetId,
              product: wantProd,
              offer: sample.offer,
              lang: langOrHindi(sample.lang || ''),
              count: remaining,
              shouldStop
            });
            driveCreated = dOut.created || 0;
          }
        }
        const totalRep = topCreated + driveCreated;
        repSummary = `Paused ${pausedCount} · Replaced +${totalRep} (${topCreated} Top Ads${driveCreated ? ` + ${driveCreated} Drive` : ''})`;
      } catch (e) {
        if (ctx.parkOnLimitError(e)) return;
        repErr = e.message;
      }

      for (const it of pausedItems) {
        ctx.markDone(it);
        const ok = !repErr;
        results.push({
          uid: it.uid,
          adId: it.adId,
          adsetId: it.adsetId,
          account: acct.name,
          ok,
          message: ok ? repSummary : `Paused, replace error: ${repErr}`
        });
      }
      logEntries.push({
        account: acct.name,
        state: sample.state || '',
        campaign: sample.campaignName || '',
        adset: sample.adsetName || '',
        target: sample.adsetName || sample.adsetId,
        targetId: sample.adsetId,
        action: 'PAUSE & REPLACE ZERO-SPEND',
        ok: !repErr,
        detail: `${pausedCount} paused (${sample.offer || '?'}/${sample.lang || '?'})`,
        result: repErr ? 'FAILED' : repSummary,
        error: repErr || ''
      });
      onProgress(`${acct.name}: ${sample.adsetName || sample.adsetId} — ${repErr || repSummary}`);
    });
    appendTeamActivity({ user: userName, module: 'Non-Spending Ads', account: acct.name, summary: `${mode === 'pause_and_replace' ? 'Paused & replaced' : 'Paused'} non-spending ads` });
  });

  recordAutomationRun({
    module: 'analyzer',
    moduleLabel: 'Non-Spending Ads',
    source: `manual:${userName}`,
    elapsedSec: Math.round((Date.now() - startedAt) / 1000),
    entries: logEntries
  });

  return { ok: true, results };
}

module.exports = {
  parseAdSetFlexible,
  adNumberFromName,
  resolveAccounts,
  incrementSeriesName,
  incrementAdName,
  analyzeAdSets,
  applyAnalyzerActions,
  scanZeroSpendAds,
  applyZeroSpendAds,
  fillAdSetFromDrive,
  loadRelaunchCheckpoint,
  clearRelaunchCheckpoint,
  scanAdPusher,
  pushTopUpAds,
  runAutoPusherCycle,
  getIstDateOffsetStr
};
