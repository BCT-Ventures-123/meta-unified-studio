'use strict';

const KNOWN_ACCOUNT_ALIASES = {
  ma1: 'MA1', jadoodiet: 'MA1', jaadudiet: 'MA1', jadoodietofficial: 'MA1',
  ma2: 'MA2', dbc2: 'MA2', db2: 'MA2',
  ma3: 'MA3', ajp: 'MA3',
  ma4: 'MA4', drbimals: 'MA4', drbimal: 'MA4', bimals: 'MA4',
  fa1: 'FA1',
  fa2: 'FA2', rsnpd: 'FA2',
  fa3: 'FA3', flankacc3: 'FA3', flankaccount3: 'FA3',
  fa5: 'FA5', rsat2: 'FA5'
};

function normAcctKey(str) {
  return String(str || '').toLowerCase().replace(/^act_/, '').replace(/[^a-z0-9]/g, '');
}

const liveMetaNameCache = new Map();

function buildAccountLookupIndex(store = {}) {
  const accounts = store.accounts || {};
  const health = store.healthByAccount || {};
  const idx = new Map();

  const register = (key, acctObj) => {
    const k = normAcctKey(key);
    if (k && !idx.has(k)) idx.set(k, acctObj);
  };

  for (const [name, acct] of Object.entries(accounts)) {
    if (!acct || !acct.id || !acct.token) continue;
    register(name, acct);
    register(acct.name, acct);
    register(acct.id, acct);
    const metaName = (health[name] && health[name].metaName) || acct.metaName || liveMetaNameCache.get(name) || '';
    if (metaName) register(metaName, acct);
  }
  for (const [aliasNorm, canon] of Object.entries(KNOWN_ACCOUNT_ALIASES)) {
    if (accounts[canon] && accounts[canon].token && accounts[canon].id) {
      register(aliasNorm, accounts[canon]);
    }
  }
  return idx;
}

function resolveAccountMatch(rawInput, store = {}) {
  const raw = String(rawInput || '').trim();
  if (!raw) return null;
  const idx = buildAccountLookupIndex(store);
  const direct = (store.accounts || {})[raw.toUpperCase()];
  if (direct && direct.token && direct.id) return direct;
  const k = normAcctKey(raw);
  if (k && idx.has(k)) return idx.get(k);
  return null;
}

function splitAccountTokens(rawInput, store = {}) {
  const str = String(rawInput || '').trim();
  if (!str) return [];
  // First try matching the whole cell (important for names with spaces like "Dr Bimal's", "Jaadu Diet", "Flank Acc 3", "RS AT 2")
  const whole = resolveAccountMatch(str, store);
  if (whole) return [whole.name];

  // Next split only on explicit list delimiters (, ; / | +) — preserving spaces inside account names
  const parts = str.split(/[,;/|+]+/).map(s => s.trim()).filter(Boolean);
  const out = [];
  for (const part of parts) {
    const hit = resolveAccountMatch(part, store);
    if (hit) out.push(hit.name);
    else {
      // Fall back to space-splitting if someone wrote "MA1 MA2"
      const words = part.split(/\s+/).filter(Boolean);
      if (words.length > 1 && words.every(w => !!resolveAccountMatch(w, store))) {
        words.forEach(w => out.push(resolveAccountMatch(w, store).name));
      } else {
        out.push(part.toUpperCase());
      }
    }
  }
  return Array.from(new Set(out));
}

function getAccountDisplayMetaName(acctName, store = {}) {
  const upper = String(acctName || '').trim().toUpperCase();
  const health = store.healthByAccount || {};
  const acct = (store.accounts || {})[upper];
  const metaName = (health[upper] && health[upper].metaName) || (acct && acct.metaName) || liveMetaNameCache.get(upper) || '';
  if (metaName && normAcctKey(metaName) !== normAcctKey(upper)) return metaName;
  const aliasFallback = {
    MA1: 'Jadoo Diet',
    MA2: 'DBC 2',
    MA4: "Dr.Bimal's",
    FA2: 'RS NPD',
    FA3: 'Flank Acc 3',
    FA5: 'RS AT 2'
  };
  return aliasFallback[upper] || '';
}

async function ensureAccountMetaNames(store, metaRequestFn) {
  const accounts = (store && store.accounts) || {};
  const health = (store && store.healthByAccount) || {};
  const tasks = [];
  for (const [name, acct] of Object.entries(accounts)) {
    if (!acct || !acct.id || !acct.token) continue;
    const existing = (health[name] && health[name].metaName) || acct.metaName || liveMetaNameCache.get(name);
    if (existing) continue;
    tasks.push((async () => {
      try {
        const res = await metaRequestFn(`/${acct.id}?fields=name`, 'GET', null, acct.token, 0, { accountName: name, failFastOnCooldown: true });
        if (res && res.name) {
          liveMetaNameCache.set(name, String(res.name).trim());
        }
      } catch { }
    })());
  }
  if (tasks.length) await Promise.all(tasks);
}

module.exports = {
  KNOWN_ACCOUNT_ALIASES,
  normAcctKey,
  resolveAccountMatch,
  splitAccountTokens,
  getAccountDisplayMetaName,
  ensureAccountMetaNames
};
