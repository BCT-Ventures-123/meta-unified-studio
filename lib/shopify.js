'use strict';

const fs = require('fs');
const path = require('path');
const { DATA_DIR, ensureDirs, atomicWriteJson } = require('./store');

const SHOPIFY_CONFIG_PATH = path.join(DATA_DIR, 'shopify-config.json');
const SHOPIFY_API_VERSION = process.env.SHOPIFY_API_VERSION || '2026-01';
const ORDER_CACHE_TTL_MS = 90 * 1000;

const tokenCache = new Map(); // cacheKey -> { accessToken, expiresAt, scope }
const statsCache = new Map(); // rangeKey -> { ts, data }
const inFlightStats = new Map(); // rangeKey -> Promise

function normalizeShopDomain(raw) {
  let s = String(raw || '').trim().toLowerCase();
  s = s.replace(/^https?:\/\//, '').replace(/\/.*$/, '').trim();
  if (s && !s.includes('.')) s = `${s}.myshopify.com`;
  return s;
}

function loadShopifyConfig() {
  ensureDirs();
  let fileCfg = {};
  if (fs.existsSync(SHOPIFY_CONFIG_PATH)) {
    try {
      fileCfg = JSON.parse(fs.readFileSync(SHOPIFY_CONFIG_PATH, 'utf8')) || {};
    } catch {}
  }
  const shopDomain = normalizeShopDomain(fileCfg.shopDomain || process.env.SHOPIFY_DOMAIN || '');
  const clientId = String(fileCfg.clientId || process.env.SHOPIFY_CLIENT_ID || '').trim();
  const clientSecret = String(fileCfg.clientSecret || process.env.SHOPIFY_CLIENT_SECRET || '').trim();
  const staticToken = String(fileCfg.staticToken || process.env.SHOPIFY_ACCESS_TOKEN || '').trim();
  const enabled = fileCfg.enabled !== false;
  return {
    enabled,
    shopDomain,
    clientId,
    clientSecret,
    staticToken,
    excludeCancelled: fileCfg.excludeCancelled !== false,
    updatedAt: fileCfg.updatedAt || null
  };
}

function saveShopifyConfig(patch = {}) {
  const cur = loadShopifyConfig();
  const next = {
    enabled: patch.enabled !== undefined ? !!patch.enabled : cur.enabled,
    shopDomain: patch.shopDomain !== undefined ? normalizeShopDomain(patch.shopDomain) : cur.shopDomain,
    clientId: patch.clientId !== undefined ? String(patch.clientId || '').trim() : cur.clientId,
    clientSecret: (patch.clientSecret && !/\*/.test(patch.clientSecret))
      ? String(patch.clientSecret).trim()
      : cur.clientSecret,
    staticToken: (patch.staticToken && !/\*/.test(patch.staticToken))
      ? String(patch.staticToken).trim()
      : (patch.staticToken === '' ? '' : cur.staticToken),
    excludeCancelled: patch.excludeCancelled !== undefined ? !!patch.excludeCancelled : cur.excludeCancelled,
    updatedAt: new Date().toISOString()
  };
  atomicWriteJson(SHOPIFY_CONFIG_PATH, next);
  tokenCache.clear();
  statsCache.clear();
  return next;
}

function isShopifyConfigured() {
  const cfg = loadShopifyConfig();
  if (!cfg.enabled || !cfg.shopDomain) return false;
  return !!(cfg.staticToken || (cfg.clientId && cfg.clientSecret));
}

function maskSecret(s) {
  const str = String(s || '');
  if (!str) return '';
  if (str.length <= 10) return '****';
  return `${str.slice(0, 6)}****${str.slice(-4)}`;
}

function getPublicShopifyConfig() {
  const cfg = loadShopifyConfig();
  return {
    configured: isShopifyConfigured(),
    enabled: cfg.enabled,
    shopDomain: cfg.shopDomain,
    clientId: cfg.clientId,
    hasClientSecret: !!cfg.clientSecret,
    clientSecretMasked: maskSecret(cfg.clientSecret),
    hasStaticToken: !!cfg.staticToken,
    staticTokenMasked: maskSecret(cfg.staticToken),
    excludeCancelled: cfg.excludeCancelled,
    updatedAt: cfg.updatedAt
  };
}

async function getShopifyAccessToken(cfg = loadShopifyConfig()) {
  if (!cfg.shopDomain) throw new Error('Shopify store domain is not configured.');
  if (cfg.staticToken) return cfg.staticToken;
  if (!cfg.clientId || !cfg.clientSecret) {
    throw new Error('Shopify Client ID and Client Secret are required.');
  }

  const key = `${cfg.shopDomain}::${cfg.clientId}`;
  const cached = tokenCache.get(key);
  if (cached && cached.accessToken && cached.expiresAt > Date.now() + 5 * 60 * 1000) {
    return cached.accessToken;
  }

  const res = await fetch(`https://${cfg.shopDomain}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      grant_type: 'client_credentials'
    }),
    signal: AbortSignal.timeout(15000)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `Shopify token exchange failed (HTTP ${res.status})`);
  }
  const ttlSec = Math.max(300, Number(data.expires_in) || 86400);
  tokenCache.set(key, {
    accessToken: data.access_token,
    scope: data.scope || '',
    expiresAt: Date.now() + ttlSec * 1000
  });
  return data.access_token;
}

function getIstYmd(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date);
}

function shiftYmd(ymd, deltaDays) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function istBoundaryIso(ymd, endOfDay = false) {
  return new Date(`${ymd}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}+05:30`).toISOString();
}

/**
 * Matches Meta Insights date presets in Asia/Kolkata (+05:30).
 */
function resolveIstWindow({ datePreset = 'today', since = '', until = '' } = {}) {
  const s = String(since || '').trim();
  const u = String(until || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s) && /^\d{4}-\d{2}-\d{2}$/.test(u)) {
    return {
      key: `custom:${s}:${u}`,
      sinceYmd: s,
      untilYmd: u,
      sinceIso: istBoundaryIso(s, false),
      untilIso: istBoundaryIso(u, true)
    };
  }
  const dp = String(datePreset || 'today').trim().toLowerCase();
  const today = getIstYmd(new Date());
  const yesterday = shiftYmd(today, -1);

  let sinceYmd = today;
  let untilYmd = today;
  if (dp === 'today') {
    sinceYmd = today;
    untilYmd = today;
  } else if (dp === 'yesterday') {
    sinceYmd = yesterday;
    untilYmd = yesterday;
  } else if (dp === 'last_3d') {
    sinceYmd = shiftYmd(today, -3);
    untilYmd = yesterday;
  } else if (dp === 'last_7d') {
    sinceYmd = shiftYmd(today, -7);
    untilYmd = yesterday;
  } else if (dp === 'last_14d') {
    sinceYmd = shiftYmd(today, -14);
    untilYmd = yesterday;
  } else if (dp === 'last_30d') {
    sinceYmd = shiftYmd(today, -30);
    untilYmd = yesterday;
  } else if (dp === 'this_month') {
    sinceYmd = `${today.slice(0, 7)}-01`;
    untilYmd = today;
  } else if (dp === 'last_month') {
    const [yy, mm] = today.split('-').map(Number);
    const firstPrev = new Date(Date.UTC(yy, mm - 2, 1));
    const lastPrev = new Date(Date.UTC(yy, mm - 1, 0));
    sinceYmd = `${firstPrev.getUTCFullYear()}-${String(firstPrev.getUTCMonth() + 1).padStart(2, '0')}-01`;
    untilYmd = `${lastPrev.getUTCFullYear()}-${String(lastPrev.getUTCMonth() + 1).padStart(2, '0')}-${String(lastPrev.getUTCDate()).padStart(2, '0')}`;
  } else if (dp === 'maximum') {
    sinceYmd = shiftYmd(today, -90);
    untilYmd = today;
  }

  return {
    key: `preset:${dp}:${sinceYmd}:${untilYmd}`,
    sinceYmd,
    untilYmd,
    sinceIso: istBoundaryIso(sinceYmd, false),
    untilIso: istBoundaryIso(untilYmd, true)
  };
}

function extractUrlParams(rawUrl) {
  const out = {};
  const str = String(rawUrl || '').trim();
  if (!str) return out;
  const qIdx = str.indexOf('?');
  const qs = qIdx >= 0 ? str.slice(qIdx + 1) : (str.includes('=') ? str : '');
  if (!qs) return out;
  try {
    const sp = new URLSearchParams(qs);
    for (const [k, v] of sp.entries()) {
      const kl = k.toLowerCase();
      if (!out[kl] && v) out[kl] = v.trim();
    }
  } catch {}
  return out;
}

function pickIdLike(values) {
  let textFallback = '';
  for (const raw of values) {
    const s = String(raw || '').trim();
    if (!s || /^\{\{.*\}\}$/.test(s)) continue;
    if (/^\d{8,}$/.test(s)) return s;
    if (!textFallback) textFallback = s;
  }
  return textFallback;
}

function extractOrderAttribution(order) {
  const attrs = {};
  for (const a of (order.customAttributes || [])) {
    if (a && a.key) attrs[String(a.key).trim().toLowerCase()] = String(a.value || '').trim();
  }
  const lpParams = extractUrlParams(attrs.landing_page_url || order.landingPageUrl || '');
  const refParams = extractUrlParams(order.referrerUrl || '');
  const firstUtm = (order.customerJourneySummary && order.customerJourneySummary.firstVisit && order.customerJourneySummary.firstVisit.utmParameters) || {};
  const lastUtm = (order.customerJourneySummary && order.customerJourneySummary.lastVisit && order.customerJourneySummary.lastVisit.utmParameters) || {};
  const firstLp = extractUrlParams(order.customerJourneySummary && order.customerJourneySummary.firstVisit && order.customerJourneySummary.firstVisit.landingPage);
  const lastLp = extractUrlParams(order.customerJourneySummary && order.customerJourneySummary.lastVisit && order.customerJourneySummary.lastVisit.landingPage);

  const campaignKey = pickIdLike([
    attrs.utm_campaign, attrs.campaign_id, attrs.utm_id,
    lpParams.campaign_id, lpParams.utm_campaign, lpParams.utm_id,
    lastUtm.campaign, lastLp.campaign_id, lastLp.utm_campaign,
    firstUtm.campaign, firstLp.campaign_id, firstLp.utm_campaign,
    refParams.utm_campaign
  ]);
  const adsetKey = pickIdLike([
    attrs.utm_term, attrs.adset_id, attrs.ad_set_id,
    lpParams.adset_id, lpParams.ad_set_id, lpParams.utm_term,
    lastUtm.term, lastLp.utm_term, lastLp.adset_id,
    firstUtm.term, firstLp.utm_term, firstLp.adset_id,
    refParams.utm_term
  ]);
  const adKey = pickIdLike([
    attrs.utm_content, attrs.ad_id,
    lpParams.ad_id, lpParams.utm_content,
    lastUtm.content, lastLp.ad_id, lastLp.utm_content,
    firstUtm.content, firstLp.ad_id, firstLp.utm_content,
    refParams.utm_content
  ]);

  return { campaignKey, adsetKey, adKey };
}

function addBucket(map, key, units, revenue) {
  if (!key) return;
  const k = String(key).trim();
  if (!k) return;
  const cur = map.get(k) || { units: 0, orders: 0, revenue: 0 };
  cur.units += units;
  cur.orders += 1;
  cur.revenue += revenue;
  map.set(k, cur);
}

async function fetchShopifyAttribution(dateOpts = {}, { force = false } = {}) {
  const cfg = loadShopifyConfig();
  if (!cfg.enabled || !cfg.shopDomain || (!cfg.staticToken && (!cfg.clientId || !cfg.clientSecret))) {
    return { configured: false, totalOrders: 0, totalUnits: 0, totalRevenue: 0, byCampaign: new Map(), byAdset: new Map(), byAd: new Map(), byCampaignLower: new Map() };
  }

  const win = resolveIstWindow(dateOpts);
  const cacheKey = `${cfg.shopDomain}::${win.key}::${cfg.excludeCancelled ? '1' : '0'}`;
  const cached = statsCache.get(cacheKey);
  if (!force && cached && (Date.now() - cached.ts) < ORDER_CACHE_TTL_MS) {
    return cached.data;
  }
  if (!force && inFlightStats.has(cacheKey)) {
    return inFlightStats.get(cacheKey);
  }

  const run = (async () => {
    const token = await getShopifyAccessToken(cfg);
    const searchQ = `created_at:>='${win.sinceIso}' created_at:<='${win.untilIso}'`;
    const gql = `query($cursor: String, $q: String!) {
      orders(first: 250, after: $cursor, query: $q, sortKey: CREATED_AT, reverse: true) {
        pageInfo { hasNextPage endCursor }
        edges {
          node {
            id
            name
            createdAt
            cancelledAt
            displayFinancialStatus
            landingPageUrl
            referrerUrl
            customAttributes { key value }
            totalPriceSet { shopMoney { amount } }
            lineItems(first: 30) {
              edges {
                node { quantity currentQuantity }
              }
            }
            customerJourneySummary {
              firstVisit {
                landingPage
                utmParameters { campaign term content }
              }
              lastVisit {
                landingPage
                utmParameters { campaign term content }
              }
            }
          }
        }
      }
    }`;

    const byCampaign = new Map();
    const byCampaignLower = new Map();
    const byAdset = new Map();
    const byAd = new Map();
    const orderEvents = [];
    let totalOrders = 0;
    let totalUnits = 0;
    let totalRevenue = 0;
    let latestOrderName = '';
    let cursor = null;
    let pages = 0;

    while (pages < 60) {
      pages++;
      const res = await fetch(`https://${cfg.shopDomain}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Shopify-Access-Token': token
        },
        body: JSON.stringify({ query: gql, variables: { cursor, q: searchQ } }),
        signal: AbortSignal.timeout(25000)
      });
      const json = await res.json();
      if (!res.ok || (json.errors && json.errors.length)) {
        const msg = (json.errors && json.errors[0] && json.errors[0].message) || `Shopify API HTTP ${res.status}`;
        if (res.status === 401) tokenCache.delete(`${cfg.shopDomain}::${cfg.clientId}`);
        throw new Error(msg);
      }

      const ordersConn = json && json.data && json.data.orders;
      const edges = (ordersConn && ordersConn.edges) || [];
      for (const edge of edges) {
        const o = edge && edge.node;
        if (!o) continue;
        if (!latestOrderName) latestOrderName = o.name || '';
        if (cfg.excludeCancelled && o.cancelledAt) continue;

        let units = 0;
        for (const liEdge of ((o.lineItems && o.lineItems.edges) || [])) {
          const li = liEdge && liEdge.node;
          if (!li) continue;
          const q = li.currentQuantity !== undefined && li.currentQuantity !== null
            ? Number(li.currentQuantity)
            : Number(li.quantity || 0);
          if (Number.isFinite(q) && q > 0) units += q;
        }
        if (cfg.excludeCancelled && units <= 0) continue;

        const revenue = parseFloat((o.totalPriceSet && o.totalPriceSet.shopMoney && o.totalPriceSet.shopMoney.amount) || 0) || 0;
        totalOrders += 1;
        totalUnits += units;
        totalRevenue += revenue;

        const { campaignKey, adsetKey, adKey } = extractOrderAttribution(o);
        if (campaignKey) {
          addBucket(byCampaign, campaignKey, units, revenue);
          addBucket(byCampaignLower, campaignKey.toLowerCase(), units, revenue);
        }
        if (adsetKey) addBucket(byAdset, adsetKey, units, revenue);
        if (adKey) addBucket(byAd, adKey, units, revenue);

        if (o.createdAt) {
          const dt = new Date(o.createdAt);
          if (!Number.isNaN(dt.getTime())) {
            const parts = new Intl.DateTimeFormat('en-GB', {
              timeZone: 'Asia/Kolkata',
              year: 'numeric',
              month: '2-digit',
              day: '2-digit',
              hour: '2-digit',
              minute: '2-digit',
              hour12: false
            }).formatToParts(dt);
            const pm = Object.fromEntries(parts.map(p => [p.type, p.value]));
            const hNum = parseInt(pm.hour, 10) % 24;
            orderEvents.push({
              istDate: `${pm.year}-${pm.month}-${pm.day}`,
              istHour: Number.isFinite(hNum) ? hNum : 0,
              istMin: parseInt(pm.minute, 10) || 0,
              campaignKey: campaignKey || '',
              campaignLower: campaignKey ? campaignKey.toLowerCase() : '',
              adsetKey: adsetKey || '',
              adKey: adKey || '',
              units,
              revenue
            });
          }
        }
      }

      const pi = ordersConn && ordersConn.pageInfo;
      if (!pi || !pi.hasNextPage || !pi.endCursor) break;
      cursor = pi.endCursor;
    }

    const out = {
      configured: true,
      shopDomain: cfg.shopDomain,
      window: win,
      totalOrders,
      totalUnits,
      totalRevenue: Math.round(totalRevenue * 100) / 100,
      latestOrderName,
      byCampaign,
      byCampaignLower,
      byAdset,
      byAd,
      orderEvents
    };
    statsCache.set(cacheKey, { ts: Date.now(), data: out });
    return out;
  })().finally(() => {
    inFlightStats.delete(cacheKey);
  });

  inFlightStats.set(cacheKey, run);
  return run;
}

function applyShopifyMetricsToRow(r, bucket, spendExact) {
  const units = bucket ? Math.round((Number(bucket.units) || 0) * 100) / 100 : 0;
  const orders = bucket ? (Number(bucket.orders) || 0) : 0;
  const rev = bucket ? Math.round((Number(bucket.revenue) || 0) * 100) / 100 : 0;
  r.shopifyUnits = units;
  r.shopifyOrders = orders;
  r.shopifyRevenue = rev;
  r.shopifyCpt = (units > 0 && spendExact > 0) ? Math.round(spendExact / units) : (units > 0 ? 0 : null);
  r.shopifyRoas = (rev > 0 && spendExact > 0) ? Math.round((rev / spendExact) * 100) / 100 : 0;
}

function attachShopifyToPanelRows(rows, view, shopifyData, accountCampaignIdsByAcct = null) {
  if (!shopifyData || !shopifyData.configured || !Array.isArray(rows)) return;
  for (const r of rows) {
    const spendExact = Number(r.spendExact != null ? r.spendExact : (r.spendToday || 0));
    let bucket = null;
    if (view === 'campaigns') {
      bucket = shopifyData.byCampaign.get(String(r.id))
        || (r.name ? shopifyData.byCampaignLower.get(String(r.name).trim().toLowerCase()) : null);
    } else if (view === 'adsets') {
      bucket = shopifyData.byAdset.get(String(r.id));
    } else if (view === 'ads') {
      bucket = shopifyData.byAd.get(String(r.id));
    } else if (view === 'accounts' && accountCampaignIdsByAcct) {
      const campIds = accountCampaignIdsByAcct.get(String(r.account || '').toUpperCase());
      if (campIds && campIds.length) {
        let u = 0, o = 0, rev = 0;
        for (const cid of campIds) {
          const b = shopifyData.byCampaign.get(String(cid));
          if (b) { u += b.units; o += b.orders; rev += b.revenue; }
        }
        bucket = { units: u, orders: o, revenue: rev };
      }
    }
    applyShopifyMetricsToRow(r, bucket, spendExact);
  }
}

async function fetchRecentShopifyOrders({ sinceIso = '', untilIso = '', maxPages = 10 } = {}) {
  const cfg = loadShopifyConfig();
  if (!cfg.enabled || !cfg.shopDomain || (!cfg.staticToken && (!cfg.clientId || !cfg.clientSecret))) {
    return { configured: false, orders: [] };
  }
  const win = resolveIstWindow({ datePreset: 'today' });
  const fromIso = sinceIso || win.sinceIso;
  const toIso = untilIso || win.untilIso;
  const token = await getShopifyAccessToken(cfg);
  const searchQ = `created_at:>='${fromIso}' created_at:<='${toIso}'`;
  const gql = `query($cursor: String, $q: String!) {
    orders(first: 100, after: $cursor, query: $q, sortKey: CREATED_AT, reverse: false) {
      pageInfo { hasNextPage endCursor }
      edges {
        node {
          id
          name
          createdAt
          cancelledAt
          displayFinancialStatus
          landingPageUrl
          referrerUrl
          customAttributes { key value }
          totalPriceSet { shopMoney { amount } }
          lineItems(first: 20) {
            edges {
              node { quantity currentQuantity }
            }
          }
          customerJourneySummary {
            firstVisit {
              landingPage
              utmParameters { campaign term content }
            }
            lastVisit {
              landingPage
              utmParameters { campaign term content }
            }
          }
        }
      }
    }
  }`;

  const orders = [];
  let cursor = null;
  let pages = 0;
  while (pages < maxPages) {
    pages++;
    const res = await fetch(`https://${cfg.shopDomain}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Shopify-Access-Token': token
      },
      body: JSON.stringify({ query: gql, variables: { cursor, q: searchQ } }),
      signal: AbortSignal.timeout(25000)
    });
    const json = await res.json();
    if (!res.ok || (json.errors && json.errors.length)) {
      const msg = (json.errors && json.errors[0] && json.errors[0].message) || `Shopify API HTTP ${res.status}`;
      if (res.status === 401) tokenCache.delete(`${cfg.shopDomain}::${cfg.clientId}`);
      throw new Error(msg);
    }
    const ordersConn = json && json.data && json.data.orders;
    const edges = (ordersConn && ordersConn.edges) || [];
    for (const edge of edges) {
      const o = edge && edge.node;
      if (!o || !o.id) continue;
      if (cfg.excludeCancelled && o.cancelledAt) continue;
      let units = 0;
      for (const liEdge of ((o.lineItems && o.lineItems.edges) || [])) {
        const li = liEdge && liEdge.node;
        if (!li) continue;
        const q = li.currentQuantity !== undefined && li.currentQuantity !== null
          ? Number(li.currentQuantity)
          : Number(li.quantity || 0);
        if (Number.isFinite(q) && q > 0) units += q;
      }
      if (cfg.excludeCancelled && units <= 0) continue;
      const revenue = parseFloat((o.totalPriceSet && o.totalPriceSet.shopMoney && o.totalPriceSet.shopMoney.amount) || 0) || 0;
      const { campaignKey, adsetKey, adKey } = extractOrderAttribution(o);
      orders.push({
        id: String(o.id),
        name: String(o.name || o.id),
        createdAt: o.createdAt || '',
        createdMs: o.createdAt ? new Date(o.createdAt).getTime() : 0,
        units,
        revenue,
        campaignKey: campaignKey || '',
        adsetKey: adsetKey || '',
        adKey: adKey || ''
      });
    }
    const pi = ordersConn && ordersConn.pageInfo;
    if (!pi || !pi.hasNextPage || !pi.endCursor) break;
    cursor = pi.endCursor;
  }

  orders.sort((a, b) => (a.createdMs || 0) - (b.createdMs || 0));
  return { configured: true, shopDomain: cfg.shopDomain, orders };
}

async function testShopifyConnection() {
  const data = await fetchShopifyAttribution({ datePreset: 'today' }, { force: true });
  return {
    ok: true,
    configured: data.configured,
    shopDomain: data.shopDomain,
    window: data.window,
    totalOrdersToday: data.totalOrders,
    totalUnitsToday: data.totalUnits,
    totalRevenueToday: data.totalRevenue,
    latestOrderName: data.latestOrderName
  };
}

module.exports = {
  loadShopifyConfig,
  saveShopifyConfig,
  isShopifyConfigured,
  getPublicShopifyConfig,
  getShopifyAccessToken,
  fetchShopifyAttribution,
  attachShopifyToPanelRows,
  applyShopifyMetricsToRow,
  testShopifyConnection,
  fetchRecentShopifyOrders,
  extractOrderAttribution,
  resolveIstWindow
};
