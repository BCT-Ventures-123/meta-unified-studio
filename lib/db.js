'use strict';

const { Pool } = require('pg');
const QueryStream = require('pg-query-stream');

const MAX_POOL_CONNS = 4; // PDF spec limit: DB VM connection limit is 5, keep pool at <= 4
const STATEMENT_TIMEOUT_MS = 30000;
const IDLE_TIMEOUT_MS = 30000;
const MAX_RANGE_DAYS = 90;
const GST_MULTIPLIER = 1.18;

const GRAIN_TO_VIEW = Object.freeze({
  campaign_hourly: { view: 'shared.v_campaign_hourly', covName: 'v_campaign_hourly', maxDays: 20, label: 'Campaign Hourly' },
  campaign_daily: { view: 'shared.v_campaign_daily', covName: 'v_campaign_daily', maxDays: 90, label: 'Campaign Daily' },
  adset_daily: { view: 'shared.v_adset_daily', covName: 'v_adset_daily', maxDays: 90, label: 'Ad Set Daily' },
  ad_daily: { view: 'shared.v_ad_daily', covName: 'v_ad_daily', maxDays: 90, label: 'Ad Daily' },
  orders: { view: 'shared.v_orders', covName: 'v_orders', maxDays: 95, label: 'Shopify Orders' }
});

let roPool = null;
let rwPool = null;

function getDbConfig(mode = 'ro') {
  const host = String(process.env.STUDIO_DB_HOST || '').trim();
  const port = Number(process.env.STUDIO_DB_PORT || 5432) || 5432;
  const database = String(process.env.STUDIO_DB_NAME || 'metaads').trim();
  const isRw = mode === 'rw';
  const user = String((isRw ? process.env.STUDIO_DB_RW_USER : process.env.STUDIO_DB_RO_USER) || process.env.STUDIO_DB_USER || '').trim();
  const password = String((isRw ? process.env.STUDIO_DB_RW_PASSWORD : process.env.STUDIO_DB_RO_PASSWORD) || process.env.STUDIO_DB_PASSWORD || '');
  return { host, port, database, user, password };
}

function isDbConfigured(mode = 'ro') {
  const cfg = getDbConfig(mode);
  if (!cfg.host || !cfg.database || !cfg.user || !cfg.password) {
    return {
      ok: false,
      reason: 'Database credentials are not loaded (missing STUDIO_DB_HOST / STUDIO_DB_RO_USER / STUDIO_DB_RO_PASSWORD from /etc/meta-studio/db.env).'
    };
  }
  return { ok: true, host: cfg.host, port: cfg.port, database: cfg.database, user: cfg.user };
}

function buildPool(mode = 'ro') {
  const status = isDbConfigured(mode);
  if (!status.ok) {
    const err = new Error(status.reason);
    err.statusCode = 503;
    throw err;
  }
  const cfg = getDbConfig(mode);
  const pool = new Pool({
    host: cfg.host,
    port: cfg.port,
    database: cfg.database,
    user: cfg.user,
    password: cfg.password,
    max: MAX_POOL_CONNS,
    idleTimeoutMillis: IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: 8000,
    statement_timeout: STATEMENT_TIMEOUT_MS,
    application_name: mode === 'rw' ? 'meta-studio-rw' : 'meta-studio-ro'
  });
  pool.on('error', err => {
    console.warn(`[DB:${mode}] idle client error: ${err.message}`);
  });
  return pool;
}

function getRoPool() {
  if (!roPool) roPool = buildPool('ro');
  return roPool;
}

function getRwPool() {
  // Reserve studio_rw strictly for write paths into the studio schema
  if (!rwPool) rwPool = buildPool('rw');
  return rwPool;
}

async function closeDbPools() {
  const closing = [];
  if (roPool) { const p = roPool; roPool = null; closing.push(p.end().catch(() => {})); }
  if (rwPool) { const p = rwPool; rwPool = null; closing.push(p.end().catch(() => {})); }
  await Promise.all(closing);
}

function todayIstYmd() {
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

function shiftYmd(ymd, deltaDays) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function parseYmd(val) {
  const s = String(val || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const dt = new Date(`${s}T00:00:00Z`);
  if (!Number.isFinite(dt.getTime()) || dt.toISOString().slice(0, 10) !== s) return null;
  return s;
}

function diffDaysInclusive(fromYmd, toYmd) {
  const a = new Date(`${fromYmd}T00:00:00Z`).getTime();
  const b = new Date(`${toYmd}T00:00:00Z`).getTime();
  return Math.floor((b - a) / 86400000) + 1;
}

function normalizeDateRange(rawFrom, rawTo, maxDays = MAX_RANGE_DAYS) {
  const yest = shiftYmd(todayIstYmd(), -1);
  const from = parseYmd(rawFrom || yest);
  const to = parseYmd(rawTo || from || yest);
  if (!from || !to) {
    const err = new Error('Invalid date format. Use YYYY-MM-DD for from and to.');
    err.statusCode = 400;
    throw err;
  }
  if (from > to) {
    const err = new Error(`Invalid date range: "from" (${from}) cannot be after "to" (${to}).`);
    err.statusCode = 400;
    throw err;
  }
  const days = diffDaysInclusive(from, to);
  if (days > maxDays) {
    const err = new Error(`Requested range is ${days} days, exceeding the ${maxDays}-day cap. Narrow your date range and try again.`);
    err.statusCode = 400;
    throw err;
  }
  return { from, to, days };
}

function parseAccountsFilter(rawAccounts) {
  if (!rawAccounts) return null;
  const list = Array.isArray(rawAccounts)
    ? rawAccounts
    : String(rawAccounts).split(',').map(s => s.trim()).filter(Boolean);
  const clean = list.map(s => String(s || '').trim().toUpperCase()).filter(Boolean);
  if (!clean.length || clean.includes('ALL')) return null;
  return Array.from(new Set(clean));
}

function isoDateVal(v) {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v).trim();
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : s;
}

async function getCoverage() {
  const pool = getRoPool();
  const { rows } = await pool.query(
    'SELECT grain, earliest_date, latest_date, days_present FROM shared.v_coverage ORDER BY grain'
  );
  const items = rows.map(r => ({
    grain: String(r.grain || '').trim(),
    earliest_date: isoDateVal(r.earliest_date),
    latest_date: isoDateVal(r.latest_date),
    days_present: Number(r.days_present || 0)
  }));
  const byGrain = {};
  for (const it of items) {
    byGrain[it.grain] = it;
    const short = it.grain.replace(/^shared\./, '').replace(/^v_/, '');
    if (!byGrain[short]) byGrain[short] = it;
  }
  return { items, byGrain };
}

function findGrainCoverage(cov, spec) {
  const short = spec.covName.replace(/^v_/, '');
  const coarse = spec.covName === 'v_orders'
    ? 'orders'
    : (spec.covName.endsWith('_hourly') ? 'hourly' : (spec.covName.endsWith('_daily') ? 'daily' : null));
  return cov.byGrain[spec.covName]
    || cov.byGrain[spec.view]
    || cov.byGrain[short]
    || (coarse ? cov.byGrain[coarse] : null)
    || cov.items.find(x => x.grain.includes(short) || (coarse && x.grain.toLowerCase().includes(coarse)))
    || null;
}

function evaluateRangeAgainstCoverage(range, covEntry, label) {
  const warnings = [];
  if (!covEntry || !covEntry.earliest_date || !covEntry.latest_date || covEntry.days_present <= 0) {
    return {
      hasData: false,
      completelyMissing: true,
      partiallyMissing: true,
      effectiveFrom: null,
      effectiveTo: null,
      warnings: [`No data currently exists in Postgres for ${label}.`]
    };
  }
  const earliest = covEntry.earliest_date;
  const latest = covEntry.latest_date;
  const completelyMissing = range.to < earliest || range.from > latest;
  const missingBefore = range.from < earliest;
  const missingAfter = range.to > latest;
  const partiallyMissing = !completelyMissing && (missingBefore || missingAfter);
  if (completelyMissing) {
    warnings.push(`${label} coverage is ${earliest} to ${latest} (${covEntry.days_present} days present). No rows exist for ${range.from} to ${range.to}.`);
  } else if (partiallyMissing) {
    const parts = [];
    if (missingBefore) parts.push(`before ${earliest}`);
    if (missingAfter) parts.push(`after ${latest}`);
    warnings.push(`${label} coverage is ${earliest} to ${latest} (${covEntry.days_present} days present) — requested dates ${parts.join(' and ')} have no data.`);
  }
  const effectiveFrom = range.from < earliest ? earliest : range.from;
  const effectiveTo = range.to > latest ? latest : range.to;
  return {
    hasData: !completelyMissing && effectiveFrom <= effectiveTo,
    completelyMissing,
    partiallyMissing,
    earliest,
    latest,
    daysPresent: covEntry.days_present,
    effectiveFrom: completelyMissing ? null : effectiveFrom,
    effectiveTo: completelyMissing ? null : effectiveTo,
    warnings
  };
}

function isProvisionalRange(toYmd) {
  const provisionalCutoff = shiftYmd(todayIstYmd(), -9);
  return {
    provisional: Boolean(toYmd && toYmd >= provisionalCutoff),
    provisionalCutoff
  };
}

async function queryPerformanceSummary({
  level = 'account',
  from,
  to,
  accounts = null,
  search = ''
} = {}) {
  const lvl = String(level || 'account').trim().toLowerCase();
  const validLevels = ['account', 'campaign', 'adset', 'ad'];
  if (!validLevels.includes(lvl)) {
    const err = new Error(`Unsupported level "${level}". Use one of: ${validLevels.join(', ')}.`);
    err.statusCode = 400;
    throw err;
  }

  const range = normalizeDateRange(from, to, MAX_RANGE_DAYS);
  const acctFilter = parseAccountsFilter(accounts);
  const searchTrim = String(search || '').trim();
  const cov = await getCoverage();

  const perfGrainKey = lvl === 'ad' ? 'ad_daily' : (lvl === 'adset' ? 'adset_daily' : 'campaign_daily');
  const perfSpec = GRAIN_TO_VIEW[perfGrainKey];
  const perfCov = findGrainCoverage(cov, perfSpec);
  const ordersCov = findGrainCoverage(cov, GRAIN_TO_VIEW.orders);

  const rangeCheck = evaluateRangeAgainstCoverage(range, perfCov, perfSpec.label);
  const warnings = [...rangeCheck.warnings];
  const prov = isProvisionalRange(range.to);
  if (prov.provisional) {
    warnings.push(`Includes dates inside the trailing 10-day window (since ${prov.provisionalCutoff}) — Meta rewrites daily attribution nightly, so numbers are provisional.`);
  }
  if (ordersCov && (range.to < ordersCov.earliest_date || range.from > ordersCov.latest_date || range.from < ordersCov.earliest_date)) {
    warnings.push(`Shopify orders view covers ${ordersCov.earliest_date} to ${ordersCov.latest_date}; orders outside that window will read 0.`);
  }

  if (!rangeCheck.hasData) {
    return {
      ok: true,
      level: lvl,
      range,
      provisional: prov.provisional,
      provisionalCutoff: prov.provisionalCutoff,
      coverage: { perf: perfCov, orders: ordersCov, all: cov.items },
      warnings,
      totals: {
        row_count: 0,
        spend_ex_gst: 0,
        spend_gst: 0,
        impressions: 0,
        clicks: 0,
        link_clicks: 0,
        meta_purchases: 0,
        real_purchases: 0,
        real_orders: 0,
        units: 0,
        revenue: 0,
        cost_per_order: null,
        cost_per_unit: null
      },
      rows: []
    };
  }

  const params = [range.from, range.to];
  let acctSql = '';
  if (acctFilter && acctFilter.length) {
    params.push(acctFilter);
    acctSql = ` AND upper(d.account) = ANY($${params.length}::text[])`;
  }
  let searchSql = '';
  if (searchTrim) {
    params.push(`%${searchTrim}%`);
    const pIdx = `$${params.length}`;
    if (lvl === 'account') {
      searchSql = ` AND (d.account ILIKE ${pIdx} OR d.campaign_name ILIKE ${pIdx} OR d.campaign_id ILIKE ${pIdx})`;
    } else if (lvl === 'campaign') {
      searchSql = ` AND (d.account ILIKE ${pIdx} OR d.campaign_name ILIKE ${pIdx} OR d.campaign_id ILIKE ${pIdx})`;
    } else if (lvl === 'adset') {
      searchSql = ` AND (d.account ILIKE ${pIdx} OR d.campaign_name ILIKE ${pIdx} OR d.adset_name ILIKE ${pIdx} OR d.campaign_id ILIKE ${pIdx} OR d.adset_id ILIKE ${pIdx})`;
    } else {
      searchSql = ` AND (d.account ILIKE ${pIdx} OR d.campaign_name ILIKE ${pIdx} OR d.adset_name ILIKE ${pIdx} OR d.ad_name ILIKE ${pIdx} OR d.ad_id ILIKE ${pIdx} OR d.adset_id ILIKE ${pIdx} OR d.campaign_id ILIKE ${pIdx})`;
    }
  }

  let sql = '';
  if (lvl === 'account') {
    sql = `
      WITH perf_camp AS (
        SELECT
          d.account,
          d.campaign_id,
          coalesce(sum(d.spend), 0) AS spend_ex_gst,
          coalesce(sum(d.impressions), 0) AS impressions,
          coalesce(sum(d.clicks), 0) AS clicks,
          coalesce(sum(d.link_clicks), 0) AS link_clicks,
          coalesce(sum(d.purchases), 0) AS meta_purchases,
          coalesce(sum(d.real_purchases), 0) AS real_purchases,
          count(DISTINCT d.campaign_id) AS campaign_count
        FROM shared.v_campaign_daily d
        WHERE d.date BETWEEN $1 AND $2${acctSql}${searchSql}
        GROUP BY d.account, d.campaign_id
      ),
      ord_camp AS (
        SELECT
          o.campaign_id,
          count(o.order_id) AS real_orders,
          coalesce(sum(o.units), 0) AS units,
          coalesce(sum(o.total_price), 0) AS revenue
        FROM shared.v_orders o
        WHERE o.is_test = false
          AND o.date BETWEEN $1 AND $2
          AND o.campaign_id IS NOT NULL
        GROUP BY o.campaign_id
      )
      SELECT
        p.account,
        count(DISTINCT p.campaign_id)::int AS campaigns_count,
        round(coalesce(sum(p.spend_ex_gst), 0)::numeric, 2) AS spend_ex_gst,
        round((coalesce(sum(p.spend_ex_gst), 0) * ${GST_MULTIPLIER})::numeric, 2) AS spend_gst,
        coalesce(sum(p.impressions), 0)::bigint AS impressions,
        coalesce(sum(p.clicks), 0)::bigint AS clicks,
        coalesce(sum(p.link_clicks), 0)::bigint AS link_clicks,
        coalesce(sum(p.meta_purchases), 0)::bigint AS meta_purchases,
        coalesce(sum(p.real_purchases), 0)::bigint AS real_purchases,
        coalesce(sum(oc.real_orders), 0)::bigint AS real_orders,
        coalesce(sum(oc.units), 0)::bigint AS units,
        round(coalesce(sum(oc.revenue), 0)::numeric, 2) AS revenue,
        CASE WHEN coalesce(sum(oc.real_orders), 0) > 0
          THEN round(((coalesce(sum(p.spend_ex_gst), 0) * ${GST_MULTIPLIER}) / sum(oc.real_orders))::numeric, 2)
          ELSE NULL END AS cost_per_order,
        CASE WHEN coalesce(sum(oc.units), 0) > 0
          THEN round(((coalesce(sum(p.spend_ex_gst), 0) * ${GST_MULTIPLIER}) / sum(oc.units))::numeric, 2)
          ELSE NULL END AS cost_per_unit
      FROM perf_camp p
      LEFT JOIN ord_camp oc ON oc.campaign_id = p.campaign_id
      GROUP BY p.account
      ORDER BY spend_gst DESC, p.account ASC
    `;
  } else if (lvl === 'campaign') {
    sql = `
      WITH perf AS (
        SELECT
          d.account,
          d.campaign_id,
          max(d.campaign_name) AS campaign_name,
          max(d.objective) AS objective,
          max(d.delivery) AS delivery,
          coalesce(sum(d.spend), 0) AS spend_ex_gst,
          coalesce(sum(d.impressions), 0) AS impressions,
          coalesce(sum(d.clicks), 0) AS clicks,
          coalesce(sum(d.link_clicks), 0) AS link_clicks,
          coalesce(sum(d.purchases), 0) AS meta_purchases,
          coalesce(sum(d.real_purchases), 0) AS real_purchases
        FROM shared.v_campaign_daily d
        WHERE d.date BETWEEN $1 AND $2${acctSql}${searchSql}
        GROUP BY d.account, d.campaign_id
      ),
      ord AS (
        SELECT
          o.campaign_id,
          count(o.order_id) AS real_orders,
          coalesce(sum(o.units), 0) AS units,
          coalesce(sum(o.total_price), 0) AS revenue
        FROM shared.v_orders o
        WHERE o.is_test = false
          AND o.date BETWEEN $1 AND $2
          AND o.campaign_id IS NOT NULL
        GROUP BY o.campaign_id
      )
      SELECT
        p.account,
        p.campaign_id,
        p.campaign_name,
        p.objective,
        p.delivery,
        round(p.spend_ex_gst::numeric, 2) AS spend_ex_gst,
        round((p.spend_ex_gst * ${GST_MULTIPLIER})::numeric, 2) AS spend_gst,
        p.impressions::bigint AS impressions,
        p.clicks::bigint AS clicks,
        p.link_clicks::bigint AS link_clicks,
        p.meta_purchases::bigint AS meta_purchases,
        p.real_purchases::bigint AS real_purchases,
        coalesce(o.real_orders, 0)::bigint AS real_orders,
        coalesce(o.units, 0)::bigint AS units,
        round(coalesce(o.revenue, 0)::numeric, 2) AS revenue,
        CASE WHEN coalesce(o.real_orders, 0) > 0
          THEN round(((p.spend_ex_gst * ${GST_MULTIPLIER}) / o.real_orders)::numeric, 2)
          ELSE NULL END AS cost_per_order,
        CASE WHEN coalesce(o.units, 0) > 0
          THEN round(((p.spend_ex_gst * ${GST_MULTIPLIER}) / o.units)::numeric, 2)
          ELSE NULL END AS cost_per_unit
      FROM perf p
      LEFT JOIN ord o ON o.campaign_id = p.campaign_id
      ORDER BY spend_gst DESC, p.account ASC, p.campaign_name ASC
      LIMIT 1500
    `;
  } else if (lvl === 'adset') {
    sql = `
      WITH perf AS (
        SELECT
          d.account,
          d.campaign_id,
          max(d.campaign_name) AS campaign_name,
          d.adset_id,
          max(d.adset_name) AS adset_name,
          max(d.delivery) AS delivery,
          max(d.budget) AS budget,
          max(d.bid) AS bid,
          max(d.troas) AS troas,
          coalesce(sum(d.spend), 0) AS spend_ex_gst,
          coalesce(sum(d.impressions), 0) AS impressions,
          coalesce(sum(d.clicks), 0) AS clicks,
          coalesce(sum(d.link_clicks), 0) AS link_clicks,
          coalesce(sum(d.purchases), 0) AS meta_purchases,
          coalesce(sum(d.real_purchases), 0) AS real_purchases
        FROM shared.v_adset_daily d
        WHERE d.date BETWEEN $1 AND $2${acctSql}${searchSql}
        GROUP BY d.account, d.campaign_id, d.adset_id
      ),
      ord AS (
        SELECT
          o.adset_id,
          count(o.order_id) AS real_orders,
          coalesce(sum(o.units), 0) AS units,
          coalesce(sum(o.total_price), 0) AS revenue
        FROM shared.v_orders o
        WHERE o.is_test = false
          AND o.date BETWEEN $1 AND $2
          AND o.adset_id IS NOT NULL
        GROUP BY o.adset_id
      )
      SELECT
        p.account,
        p.campaign_id,
        p.campaign_name,
        p.adset_id,
        p.adset_name,
        p.delivery,
        p.budget,
        p.bid,
        p.troas,
        round(p.spend_ex_gst::numeric, 2) AS spend_ex_gst,
        round((p.spend_ex_gst * ${GST_MULTIPLIER})::numeric, 2) AS spend_gst,
        p.impressions::bigint AS impressions,
        p.clicks::bigint AS clicks,
        p.link_clicks::bigint AS link_clicks,
        p.meta_purchases::bigint AS meta_purchases,
        p.real_purchases::bigint AS real_purchases,
        coalesce(o.real_orders, 0)::bigint AS real_orders,
        coalesce(o.units, 0)::bigint AS units,
        round(coalesce(o.revenue, 0)::numeric, 2) AS revenue,
        CASE WHEN coalesce(o.real_orders, 0) > 0
          THEN round(((p.spend_ex_gst * ${GST_MULTIPLIER}) / o.real_orders)::numeric, 2)
          ELSE NULL END AS cost_per_order,
        CASE WHEN coalesce(o.units, 0) > 0
          THEN round(((p.spend_ex_gst * ${GST_MULTIPLIER}) / o.units)::numeric, 2)
          ELSE NULL END AS cost_per_unit
      FROM perf p
      LEFT JOIN ord o ON o.adset_id = p.adset_id
      ORDER BY spend_gst DESC, p.account ASC, p.adset_name ASC
      LIMIT 2500
    `;
  } else {
    sql = `
      WITH perf AS (
        SELECT
          d.account,
          d.campaign_id,
          max(d.campaign_name) AS campaign_name,
          d.adset_id,
          max(d.adset_name) AS adset_name,
          d.ad_id,
          max(d.ad_name) AS ad_name,
          max(d.delivery) AS delivery,
          coalesce(sum(d.spend), 0) AS spend_ex_gst,
          coalesce(sum(d.impressions), 0) AS impressions,
          coalesce(sum(d.clicks), 0) AS clicks,
          coalesce(sum(d.link_clicks), 0) AS link_clicks,
          coalesce(sum(d.purchases), 0) AS meta_purchases,
          coalesce(sum(d.real_purchases), 0) AS real_purchases
        FROM shared.v_ad_daily d
        WHERE d.date BETWEEN $1 AND $2${acctSql}${searchSql}
        GROUP BY d.account, d.campaign_id, d.adset_id, d.ad_id
      ),
      ord AS (
        SELECT
          o.ad_id,
          count(o.order_id) AS real_orders,
          coalesce(sum(o.units), 0) AS units,
          coalesce(sum(o.total_price), 0) AS revenue
        FROM shared.v_orders o
        WHERE o.is_test = false
          AND o.date BETWEEN $1 AND $2
          AND o.ad_id IS NOT NULL
        GROUP BY o.ad_id
      )
      SELECT
        p.account,
        p.campaign_id,
        p.campaign_name,
        p.adset_id,
        p.adset_name,
        p.ad_id,
        p.ad_name,
        p.delivery,
        round(p.spend_ex_gst::numeric, 2) AS spend_ex_gst,
        round((p.spend_ex_gst * ${GST_MULTIPLIER})::numeric, 2) AS spend_gst,
        p.impressions::bigint AS impressions,
        p.clicks::bigint AS clicks,
        p.link_clicks::bigint AS link_clicks,
        p.meta_purchases::bigint AS meta_purchases,
        p.real_purchases::bigint AS real_purchases,
        coalesce(o.real_orders, 0)::bigint AS real_orders,
        coalesce(o.units, 0)::bigint AS units,
        round(coalesce(o.revenue, 0)::numeric, 2) AS revenue,
        CASE WHEN coalesce(o.real_orders, 0) > 0
          THEN round(((p.spend_ex_gst * ${GST_MULTIPLIER}) / o.real_orders)::numeric, 2)
          ELSE NULL END AS cost_per_order,
        CASE WHEN coalesce(o.units, 0) > 0
          THEN round(((p.spend_ex_gst * ${GST_MULTIPLIER}) / o.units)::numeric, 2)
          ELSE NULL END AS cost_per_unit
      FROM perf p
      LEFT JOIN ord o ON o.ad_id = p.ad_id
      ORDER BY spend_gst DESC, p.account ASC, p.ad_name ASC
      LIMIT 3000
    `;
  }

  const pool = getRoPool();
  const { rows } = await pool.query(sql, params);

  const normalized = rows.map(r => ({
    account: r.account || '',
    campaign_id: r.campaign_id || '',
    campaign_name: r.campaign_name || '',
    adset_id: r.adset_id || '',
    adset_name: r.adset_name || '',
    ad_id: r.ad_id || '',
    ad_name: r.ad_name || '',
    objective: r.objective || '',
    delivery: r.delivery || '',
    budget: r.budget || '',
    bid: r.bid || '',
    troas: r.troas || '',
    campaigns_count: r.campaigns_count !== undefined ? Number(r.campaigns_count) : undefined,
    spend_ex_gst: Number(r.spend_ex_gst || 0),
    spend_gst: Number(r.spend_gst || 0),
    impressions: Number(r.impressions || 0),
    clicks: Number(r.clicks || 0),
    link_clicks: Number(r.link_clicks || 0),
    meta_purchases: Number(r.meta_purchases || 0),
    real_purchases: Number(r.real_purchases || 0),
    real_orders: Number(r.real_orders || 0),
    units: Number(r.units || 0),
    revenue: Number(r.revenue || 0),
    cost_per_order: r.cost_per_order === null || r.cost_per_order === undefined ? null : Number(r.cost_per_order),
    cost_per_unit: r.cost_per_unit === null || r.cost_per_unit === undefined ? null : Number(r.cost_per_unit)
  }));

  const totals = normalized.reduce((acc, r) => {
    acc.spend_ex_gst += r.spend_ex_gst;
    acc.spend_gst += r.spend_gst;
    acc.impressions += r.impressions;
    acc.clicks += r.clicks;
    acc.link_clicks += r.link_clicks;
    acc.meta_purchases += r.meta_purchases;
    acc.real_purchases += r.real_purchases;
    acc.real_orders += r.real_orders;
    acc.units += r.units;
    acc.revenue += r.revenue;
    return acc;
  }, {
    row_count: normalized.length,
    spend_ex_gst: 0,
    spend_gst: 0,
    impressions: 0,
    clicks: 0,
    link_clicks: 0,
    meta_purchases: 0,
    real_purchases: 0,
    real_orders: 0,
    units: 0,
    revenue: 0,
    cost_per_order: null,
    cost_per_unit: null
  });
  totals.spend_ex_gst = Number(totals.spend_ex_gst.toFixed(2));
  totals.spend_gst = Number(totals.spend_gst.toFixed(2));
  totals.revenue = Number(totals.revenue.toFixed(2));
  totals.cost_per_order = totals.real_orders > 0 ? Number((totals.spend_gst / totals.real_orders).toFixed(2)) : null;
  totals.cost_per_unit = totals.units > 0 ? Number((totals.spend_gst / totals.units).toFixed(2)) : null;

  return {
    ok: true,
    level: lvl,
    range,
    provisional: prov.provisional,
    provisionalCutoff: prov.provisionalCutoff,
    coverage: { perf: perfCov, orders: ordersCov, all: cov.items },
    warnings,
    totals,
    rows: normalized
  };
}

function csvEscape(v) {
  if (v === null || v === undefined) return '';
  const s = v instanceof Date ? v.toISOString() : String(v);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function buildExportSpec({ grain = 'adset_daily', from, to, accounts = null }) {
  const g = String(grain || 'adset_daily').trim().toLowerCase();
  const spec = GRAIN_TO_VIEW[g];
  if (!spec) {
    const err = new Error(`Unknown export grain "${grain}". Valid options: ${Object.keys(GRAIN_TO_VIEW).join(', ')}.`);
    err.statusCode = 400;
    throw err;
  }
  const range = normalizeDateRange(from, to, spec.maxDays);
  const acctFilter = parseAccountsFilter(accounts);
  return { grainKey: g, spec, range, acctFilter };
}

async function prepareCsvExport({ grain = 'adset_daily', from, to, accounts = null } = {}) {
  const { grainKey, spec, range, acctFilter } = buildExportSpec({ grain, from, to, accounts });
  const cov = await getCoverage();
  const grainCov = findGrainCoverage(cov, spec);
  const rangeCheck = evaluateRangeAgainstCoverage(range, grainCov, spec.label);

  // Reject when data does not exist (instead of streaming an empty or incomplete file silently)
  if (rangeCheck.completelyMissing || rangeCheck.partiallyMissing) {
    const msg = rangeCheck.warnings.join(' ');
    const err = new Error(msg || `${spec.label} does not cover ${range.from} to ${range.to}.`);
    err.statusCode = 400;
    err.coverage = grainCov;
    throw err;
  }

  const params = [range.from, range.to];
  let acctSql = '';
  if (acctFilter && acctFilter.length && grainKey !== 'orders') {
    params.push(acctFilter);
    acctSql = ` AND upper(d.account) = ANY($${params.length}::text[])`;
  }

  let cols = [];
  let sql = '';

  if (grainKey === 'campaign_hourly') {
    cols = [
      'date', 'hour', 'account', 'campaign_id', 'campaign_name',
      'objective', 'delivery', 'budget', 'bid',
      'spend_ex_gst', 'spend_gst', 'impressions', 'clicks', 'link_clicks', 'ctr', 'cpc', 'cpm',
      'purchases', 'purchase_value', 'real_purchases', 'add_to_cart', 'checkouts', 'purchase_roas', 'troas'
    ];
    sql = `
      SELECT
        to_char(d.date, 'YYYY-MM-DD') AS date,
        d.hour,
        d.account,
        d.campaign_id,
        d.campaign_name,
        d.objective,
        d.delivery,
        d.budget,
        d.bid,
        round(coalesce(d.spend, 0)::numeric, 2) AS spend_ex_gst,
        round((coalesce(d.spend, 0) * ${GST_MULTIPLIER})::numeric, 2) AS spend_gst,
        d.impressions,
        d.clicks,
        d.link_clicks,
        d.ctr,
        d.cpc,
        d.cpm,
        d.purchases,
        d.purchase_value,
        d.real_purchases,
        d.add_to_cart,
        d.checkouts,
        d.purchase_roas,
        d.troas
      FROM shared.v_campaign_hourly d
      WHERE d.date BETWEEN $1 AND $2${acctSql}
      ORDER BY d.date DESC, d.hour ASC, d.account ASC, d.campaign_name ASC
    `;
  } else if (grainKey === 'campaign_daily') {
    cols = [
      'date', 'account', 'campaign_id', 'campaign_name',
      'objective', 'delivery', 'budget', 'bid',
      'spend_ex_gst', 'spend_gst', 'impressions', 'reach', 'frequency',
      'clicks', 'link_clicks', 'ctr', 'cpc', 'cpm',
      'purchases', 'purchase_value', 'real_purchases', 'add_to_cart', 'checkouts', 'purchase_roas', 'troas',
      'real_orders', 'units', 'revenue', 'cost_per_order', 'cost_per_unit'
    ];
    sql = `
      WITH ord AS (
        SELECT
          o.date,
          o.campaign_id,
          count(o.order_id) AS real_orders,
          coalesce(sum(o.units), 0) AS units,
          coalesce(sum(o.total_price), 0) AS revenue
        FROM shared.v_orders o
        WHERE o.is_test = false
          AND o.date BETWEEN $1 AND $2
          AND o.campaign_id IS NOT NULL
        GROUP BY o.date, o.campaign_id
      )
      SELECT
        to_char(d.date, 'YYYY-MM-DD') AS date,
        d.account,
        d.campaign_id,
        d.campaign_name,
        d.objective,
        d.delivery,
        d.budget,
        d.bid,
        round(coalesce(d.spend, 0)::numeric, 2) AS spend_ex_gst,
        round((coalesce(d.spend, 0) * ${GST_MULTIPLIER})::numeric, 2) AS spend_gst,
        d.impressions,
        d.reach,
        d.frequency,
        d.clicks,
        d.link_clicks,
        d.ctr,
        d.cpc,
        d.cpm,
        d.purchases,
        d.purchase_value,
        d.real_purchases,
        d.add_to_cart,
        d.checkouts,
        d.purchase_roas,
        d.troas,
        coalesce(o.real_orders, 0) AS real_orders,
        coalesce(o.units, 0) AS units,
        round(coalesce(o.revenue, 0)::numeric, 2) AS revenue,
        CASE WHEN coalesce(o.real_orders, 0) > 0
          THEN round(((coalesce(d.spend, 0) * ${GST_MULTIPLIER}) / o.real_orders)::numeric, 2)
          ELSE NULL END AS cost_per_order,
        CASE WHEN coalesce(o.units, 0) > 0
          THEN round(((coalesce(d.spend, 0) * ${GST_MULTIPLIER}) / o.units)::numeric, 2)
          ELSE NULL END AS cost_per_unit
      FROM shared.v_campaign_daily d
      LEFT JOIN ord o ON o.date = d.date AND o.campaign_id = d.campaign_id
      WHERE d.date BETWEEN $1 AND $2${acctSql}
      ORDER BY d.date DESC, d.account ASC, d.campaign_name ASC
    `;
  } else if (grainKey === 'adset_daily') {
    cols = [
      'date', 'account', 'campaign_id', 'campaign_name', 'adset_id', 'adset_name',
      'objective', 'delivery', 'budget', 'bid',
      'spend_ex_gst', 'spend_gst', 'impressions', 'reach', 'frequency',
      'clicks', 'link_clicks', 'ctr', 'cpc', 'cpm',
      'purchases', 'purchase_value', 'real_purchases', 'add_to_cart', 'checkouts', 'purchase_roas', 'troas',
      'real_orders', 'units', 'revenue', 'cost_per_order', 'cost_per_unit'
    ];
    sql = `
      WITH ord AS (
        SELECT
          o.date,
          o.adset_id,
          count(o.order_id) AS real_orders,
          coalesce(sum(o.units), 0) AS units,
          coalesce(sum(o.total_price), 0) AS revenue
        FROM shared.v_orders o
        WHERE o.is_test = false
          AND o.date BETWEEN $1 AND $2
          AND o.adset_id IS NOT NULL
        GROUP BY o.date, o.adset_id
      )
      SELECT
        to_char(d.date, 'YYYY-MM-DD') AS date,
        d.account,
        d.campaign_id,
        d.campaign_name,
        d.adset_id,
        d.adset_name,
        d.objective,
        d.delivery,
        d.budget,
        d.bid,
        round(coalesce(d.spend, 0)::numeric, 2) AS spend_ex_gst,
        round((coalesce(d.spend, 0) * ${GST_MULTIPLIER})::numeric, 2) AS spend_gst,
        d.impressions,
        d.reach,
        d.frequency,
        d.clicks,
        d.link_clicks,
        d.ctr,
        d.cpc,
        d.cpm,
        d.purchases,
        d.purchase_value,
        d.real_purchases,
        d.add_to_cart,
        d.checkouts,
        d.purchase_roas,
        d.troas,
        coalesce(o.real_orders, 0) AS real_orders,
        coalesce(o.units, 0) AS units,
        round(coalesce(o.revenue, 0)::numeric, 2) AS revenue,
        CASE WHEN coalesce(o.real_orders, 0) > 0
          THEN round(((coalesce(d.spend, 0) * ${GST_MULTIPLIER}) / o.real_orders)::numeric, 2)
          ELSE NULL END AS cost_per_order,
        CASE WHEN coalesce(o.units, 0) > 0
          THEN round(((coalesce(d.spend, 0) * ${GST_MULTIPLIER}) / o.units)::numeric, 2)
          ELSE NULL END AS cost_per_unit
      FROM shared.v_adset_daily d
      LEFT JOIN ord o ON o.date = d.date AND o.adset_id = d.adset_id
      WHERE d.date BETWEEN $1 AND $2${acctSql}
      ORDER BY d.date DESC, d.account ASC, d.adset_name ASC
    `;
  } else if (grainKey === 'ad_daily') {
    cols = [
      'date', 'account', 'campaign_id', 'campaign_name', 'adset_id', 'adset_name', 'ad_id', 'ad_name',
      'objective', 'delivery', 'budget', 'bid',
      'spend_ex_gst', 'spend_gst', 'impressions', 'reach', 'frequency',
      'clicks', 'link_clicks', 'ctr', 'cpc', 'cpm',
      'purchases', 'purchase_value', 'real_purchases', 'add_to_cart', 'checkouts', 'purchase_roas', 'troas',
      'real_orders', 'units', 'revenue', 'cost_per_order', 'cost_per_unit'
    ];
    sql = `
      WITH ord AS (
        SELECT
          o.date,
          o.ad_id,
          count(o.order_id) AS real_orders,
          coalesce(sum(o.units), 0) AS units,
          coalesce(sum(o.total_price), 0) AS revenue
        FROM shared.v_orders o
        WHERE o.is_test = false
          AND o.date BETWEEN $1 AND $2
          AND o.ad_id IS NOT NULL
        GROUP BY o.date, o.ad_id
      )
      SELECT
        to_char(d.date, 'YYYY-MM-DD') AS date,
        d.account,
        d.campaign_id,
        d.campaign_name,
        d.adset_id,
        d.adset_name,
        d.ad_id,
        d.ad_name,
        d.objective,
        d.delivery,
        d.budget,
        d.bid,
        round(coalesce(d.spend, 0)::numeric, 2) AS spend_ex_gst,
        round((coalesce(d.spend, 0) * ${GST_MULTIPLIER})::numeric, 2) AS spend_gst,
        d.impressions,
        d.reach,
        d.frequency,
        d.clicks,
        d.link_clicks,
        d.ctr,
        d.cpc,
        d.cpm,
        d.purchases,
        d.purchase_value,
        d.real_purchases,
        d.add_to_cart,
        d.checkouts,
        d.purchase_roas,
        d.troas,
        coalesce(o.real_orders, 0) AS real_orders,
        coalesce(o.units, 0) AS units,
        round(coalesce(o.revenue, 0)::numeric, 2) AS revenue,
        CASE WHEN coalesce(o.real_orders, 0) > 0
          THEN round(((coalesce(d.spend, 0) * ${GST_MULTIPLIER}) / o.real_orders)::numeric, 2)
          ELSE NULL END AS cost_per_order,
        CASE WHEN coalesce(o.units, 0) > 0
          THEN round(((coalesce(d.spend, 0) * ${GST_MULTIPLIER}) / o.units)::numeric, 2)
          ELSE NULL END AS cost_per_unit
      FROM shared.v_ad_daily d
      LEFT JOIN ord o ON o.date = d.date AND o.ad_id = d.ad_id
      WHERE d.date BETWEEN $1 AND $2${acctSql}
      ORDER BY d.date DESC, d.account ASC, d.ad_name ASC
    `;
  } else {
    cols = [
      'date', 'hour', 'created_at', 'order_id', 'order_name',
      'campaign_id', 'adset_id', 'ad_id', 'total_price', 'units',
      'product_kind', 'has_valid_product', 'city', 'province'
    ];
    sql = `
      SELECT
        to_char(o.date, 'YYYY-MM-DD') AS date,
        o.hour,
        o.created_at,
        o.order_id,
        o.order_name,
        o.campaign_id,
        o.adset_id,
        o.ad_id,
        o.total_price,
        o.units,
        o.product_kind,
        o.has_valid_product,
        o.city,
        o.province
      FROM shared.v_orders o
      WHERE o.is_test = false
        AND o.date BETWEEN $1 AND $2
      ORDER BY o.date DESC, o.created_at DESC
    `;
  }

  return {
    grainKey,
    filename: `meta-db-${grainKey}-${range.from}_to_${range.to}.csv`,
    cols,
    sql,
    params,
    coverage: grainCov
  };
}

async function streamCsvExport(res, opts = {}) {
  const { filename, cols, sql, params } = await prepareCsvExport(opts);
  const pool = getRoPool();
  const client = await pool.connect();
  let released = false;
  const releaseOnce = () => {
    if (!released) {
      released = true;
      try { client.release(); } catch {}
    }
  };

  try {
    const queryStream = new QueryStream(sql, params, { batchSize: 1000 });
    const stream = client.query(queryStream);

    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    });
    res.write(`${cols.join(',')}\n`);

    const onClose = () => {
      try { stream.destroy(); } catch {}
      releaseOnce();
    };
    res.on('close', onClose);

    for await (const row of stream) {
      const line = cols.map(c => csvEscape(row[c])).join(',');
      if (!res.write(`${line}\n`)) {
        await new Promise(resolve => res.once('drain', resolve));
      }
    }
    res.removeListener('close', onClose);
    releaseOnce();
    if (!res.writableEnded) res.end();
  } catch (err) {
    releaseOnce();
    throw err;
  }
}

module.exports = {
  isDbConfigured,
  getRoPool,
  getRwPool,
  closeDbPools,
  getCoverage,
  queryPerformanceSummary,
  prepareCsvExport,
  streamCsvExport,
  GRAIN_TO_VIEW,
  MAX_RANGE_DAYS,
  GST_MULTIPLIER
};
