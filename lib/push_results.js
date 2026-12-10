'use strict';

// Push result tracking: every new ad set made by Relaunch, New Root, Top Ads (new ad set) and
// Top Ad Sets is recorded here. Later we read its spend and real sales from Meta, so you can see
// which pushes actually worked (24h / 72h / 7d after the push).

const fs = require('fs');
const path = require('path');
const { DATA_DIR, atomicWriteJson, loadStore } = require('./store');
const { metaRequest, resolveRealConversionsForAccount, sumRealActions } = require('./meta');
const { mapAccountsBounded } = require('./gateway');

const PUSH_LOG_PATH = path.join(DATA_DIR, 'push-results.json');
const MAX_ENTRIES = 5000;
const KEEP_DAYS = 45;

function readLog() {
  try {
    const d = JSON.parse(fs.readFileSync(PUSH_LOG_PATH, 'utf8'));
    return Array.isArray(d.entries) ? d : { entries: [] };
  } catch {
    return { entries: [] };
  }
}

function writeLog(d) {
  try { atomicWriteJson(PUSH_LOG_PATH, d); } catch {}
}

/**
 * Record one new ad set made by a push.
 * entry: { adsetId, account, name, kind, product, offer, lang, campaignName, source, user }
 */
function recordPush(entry = {}) {
  if (!entry.adsetId || !entry.account) return;
  const d = readLog();
  const cutoff = Date.now() - KEEP_DAYS * 86400000;
  d.entries = d.entries.filter(e => e && Date.parse(e.at) > cutoff && String(e.adsetId) !== String(entry.adsetId));
  d.entries.unshift({
    adsetId: String(entry.adsetId),
    account: String(entry.account).toUpperCase(),
    name: entry.name || '',
    kind: entry.kind || 'Push',
    product: entry.product || '',
    offer: entry.offer || '',
    lang: entry.lang || '',
    campaignName: entry.campaignName || '',
    source: entry.source || '',
    user: entry.user || '',
    at: new Date().toISOString()
  });
  if (d.entries.length > MAX_ENTRIES) d.entries.length = MAX_ENTRIES;
  writeLog(d);
}

function safeRecordPush(entry) {
  try { recordPush(entry); } catch {}
}

const istDay = ms => new Date(ms).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

/**
 * Read spend / real sales / CPT for the ad sets pushed in the last `days` days.
 * Returns { rows, summary } — one row per pushed ad set.
 */
async function getPushResults({ days = 7, kinds = [] } = {}) {
  const st = loadStore();
  const since = Date.now() - Math.max(1, Math.min(KEEP_DAYS, Number(days) || 7)) * 86400000;
  let entries = readLog().entries.filter(e => Date.parse(e.at) >= since);
  if (kinds.length) entries = entries.filter(e => kinds.includes(e.kind));

  const byAcct = new Map();
  for (const e of entries) {
    if (!st.accounts[e.account]) continue;
    if (!byAcct.has(e.account)) byAcct.set(e.account, []);
    byAcct.get(e.account).push(e);
  }

  const stats = new Map(); // adsetId -> { spend, sales, status, error }
  const accts = Array.from(byAcct.keys()).map(k => st.accounts[k]);
  await mapAccountsBounded(accts, async acct => {
    const list = byAcct.get(acct.name) || [];
    let realConvs = [];
    try { realConvs = await resolveRealConversionsForAccount(acct); } catch {}
    const oldest = Math.min(...list.map(e => Date.parse(e.at)));
    const timeRange = encodeURIComponent(JSON.stringify({ since: istDay(oldest), until: istDay(Date.now()) }));
    for (let i = 0; i < list.length; i += 50) {
      const chunk = list.slice(i, i + 50);
      const ids = chunk.map(e => e.adsetId);
      const flt = encodeURIComponent(JSON.stringify([{ field: 'adset.id', operator: 'IN', value: ids }]));
      try {
        const [ins, sts] = await Promise.all([
          metaRequest(`/${acct.id}/insights?level=adset&filtering=${flt}&time_range=${timeRange}&fields=adset_id,spend,actions&limit=100`, 'GET', null, acct.token, 1, { accountName: acct.name, failFastOnCooldown: true }),
          metaRequest(`/?ids=${ids.join(',')}&fields=effective_status`, 'GET', null, acct.token, 1, { accountName: acct.name, failFastOnCooldown: true })
        ]);
        for (const r of (ins && ins.data) || []) {
          stats.set(String(r.adset_id), {
            spend: parseFloat(r.spend || 0) || 0,
            sales: sumRealActions(r.actions, realConvs)
          });
        }
        for (const id of ids) {
          const cur = stats.get(id) || { spend: 0, sales: 0 };
          const s = sts && !sts.error ? sts[id] : null;
          cur.status = s ? (s.effective_status || '') : (sts && sts.error ? '' : 'DELETED');
          if (ins && ins.error) cur.error = String(ins.error.message || 'insights error').slice(0, 120);
          stats.set(id, cur);
        }
      } catch (e) {
        for (const id of ids) stats.set(id, { spend: 0, sales: 0, status: '', error: String(e.message || e).slice(0, 120) });
      }
    }
  }, 3);

  const now = Date.now();
  const rows = entries.map(e => {
    const s = stats.get(e.adsetId) || {};
    const spend = Math.round(s.spend || 0);
    const sales = s.sales || 0;
    return {
      ...e,
      hours: Math.round((now - Date.parse(e.at)) / 3600000),
      spend,
      sales,
      cpt: sales > 0 ? Math.round(spend / sales) : null,
      status: s.status || '',
      error: s.error || ''
    };
  });

  // Per push type: how many ad sets, spend, sales, CPT, and how many got at least one sale
  const summary = {};
  for (const r of rows) {
    const k = r.kind;
    if (!summary[k]) summary[k] = { kind: k, sets: 0, spend: 0, sales: 0, withSale: 0 };
    summary[k].sets++;
    summary[k].spend += r.spend;
    summary[k].sales += r.sales;
    if (r.sales > 0) summary[k].withSale++;
  }
  for (const v of Object.values(summary)) v.cpt = v.sales > 0 ? Math.round(v.spend / v.sales) : null;

  return { rows, summary: Object.values(summary), days: Number(days) || 7, checkedAt: new Date().toISOString() };
}

module.exports = {
  recordPush: safeRecordPush,
  getPushResults
};
