'use strict';

const {
  canonLang,
  computeCampName,
  computeAdsetName,
  isDualProductName,
  isLangAllowedForState,
  langOrHindi
} = require('./presets');
const { parseAdNumbersList } = require('./drive');
const { parseXlsxBuffer } = require('./xlsx_parse');
const { splitAccountTokens } = require('./account_resolver');

const STATE_ALIASES = {
  mh: 'Maharashtra',
  up: 'Uttar Pradesh',
  wb: 'West Bengal',
  gj: 'Gujarat',
  rj: 'Rajasthan',
  mp: 'Madhya Pradesh',
  br: 'Bihar',
  jh: 'Jharkhand',
  cg: 'Chhattisgarh',
  od: 'Odisha',
  orissa: 'Odisha',
  pb: 'Punjab',
  hr: 'Haryana',
  uk: 'Uttarakhand',
  hp: 'Himachal Pradesh',
  jk: 'Jammu & Kashmir',
  ka: 'Karnataka',
  tn: 'Tamil Nadu',
  kl: 'Kerala',
  ap: 'APTS',
  ts: 'APTS',
  apts: 'APTS',
  'ap/ts': 'APTS',
  'andhra pradesh': 'APTS',
  telangana: 'APTS',
  dl: 'Delhi Main',
  delhi: 'Delhi Main',
  'delhi ncr': 'Delhi Main',
  'delhi haryana': 'Delhi HR',
  'delhi hr': 'Delhi HR',
  'delhi (hr)': 'Delhi HR',
  'delhi (up)': 'Delhi UP',
  'delhi hr up': 'Delhi HR||Delhi UP',
  'delhi(hr+up)': 'Delhi HR||Delhi UP',
  pan: 'PAN India',
  'pan india': 'PAN India',
  india: 'PAN India'
};

function parseTabularText(rawText) {
  const text = String(rawText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!text) return [];
  const lines = text.split('\n').filter(l => l.trim());
  const first = lines[0] || '';
  const delim = (first.split('\t').length > first.split(',').length) ? '\t' : ',';
  const parseLine = line => {
    if (delim === '\t') return line.split('\t').map(c => c.trim());
    const out = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
        else inQ = !inQ;
      } else if (ch === ',' && !inQ) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };
  return lines.map(parseLine).filter(r => r.some(c => c !== ''));
}

function matchOfferFolderName(rawOffer, knownOffers = []) {
  const want = String(rawOffer || '').trim();
  if (!want) return '';
  const stripped = want.replace(/^(?:AT|MT)[_\s-]+/i, '').trim();
  const list = Array.isArray(knownOffers) ? knownOffers : [];
  if (!list.length) return stripped || want;
  const exact = list.find(o => o.toLowerCase() === want.toLowerCase() || o.toLowerCase() === stripped.toLowerCase());
  if (exact) return exact;
  const normKey = s => String(s || '').toLowerCase().replace(/^(?:at|mt)[_\s-]+/i, '').replace(/[^a-z0-9]/g, '');
  const wantKeys = [normKey(want), normKey(stripped)].filter(Boolean);
  for (const cand of list) {
    if (wantKeys.includes(normKey(cand))) return cand;
  }
  const wc = normKey(stripped || want);
  const fuzzy = wc ? list.find(o => normKey(o).includes(wc) || wc.includes(normKey(o))) : null;
  return fuzzy || stripped || want;
}

function resolveStateInput(rawState, locations = []) {
  const s = String(rawState || '').trim();
  if (!s) return 'PAN India';
  const list = Array.isArray(locations) ? locations : [];
  const low = s.toLowerCase();
  const aliased = STATE_ALIASES[low] || s;
  const alLow = aliased.toLowerCase();
  const exact = list.find(l => l && String(l.name || '').toLowerCase() === alLow);
  if (exact) return exact.name;
  const bySlug = list.find(l => l && (String(l.slug || '').toLowerCase() === low || String(l.name || '').toLowerCase() === low));
  if (bySlug) return bySlug.name;
  // Support multi-state separated by || or +
  if (/\|\||(?:\s*\+\s*)/.test(aliased)) {
    const parts = aliased.split(/\|\||\+/).map(p => resolveStateInput(p.trim(), list)).filter(Boolean);
    if (parts.length) return parts.join('||');
  }
  return aliased;
}

function resolveIgPresetValue(rawIg, igPresets = []) {
  const clean = String(rawIg || '').trim();
  if (!clean) return 'Broad (No IG)';
  const list = Array.isArray(igPresets) ? igPresets : [];
  if (/^broad/i.test(clean)) {
    const b = list.find(p => /broad/i.test(p.name));
    return b ? b.name : 'Broad (No IG)';
  }
  const norm = s => String(s || '').toLowerCase().replace(/^ig\s*[-_]?\s*/i, '').replace(/\s+/g, '');
  const exact = list.find(p => norm(p.name) === norm(clean));
  if (exact) return exact.name;
  const parts = clean.split('+').map(p => {
    const hit = list.find(x => norm(x.name) === norm(p));
    return hit ? hit.name : p.trim();
  }).filter(Boolean);
  return parts.join('+') || clean;
}

function normalizeAttribution(rawAttr, campName = '') {
  const raw = String(rawAttr || '').trim();
  const s = raw.replace(/[^0-9]/g, '');
  if (s === '111') return '1-1-1';
  if (/^0?1[-/\s.]0?1[-/\s.](?:1|01|2001)$/i.test(raw) || /(?:^|\D)2001[-/]0?1[-/]0?1(?:\D|$)/.test(raw)) {
    return '1-1-1';
  }
  if (/^0?7[-/\s.]0?1[-/\s.](?:1|01|2001)$/i.test(raw) || /(?:^|\D)2001[-/]0?1[-/]0?7(?:\D|$)/.test(raw)) {
    return '7-1-1';
  }
  if (!raw && /\b111\b|\(1-1-1\)|1-1-1/i.test(String(campName || ''))) return '1-1-1';
  return '7-1-1';
}

function normalizeBidStrategy(rawStrat, bidRaw, campName = '') {
  const s = String(rawStrat || '').trim().toLowerCase();
  if (/roas/.test(s)) return 'ROAS';
  if (/highest|no\s*cap|lowest\s*cost\s*without/.test(s)) return 'Highest Volume';
  if (/bid\s*cap/.test(s)) return 'Bid Cap';
  if (/cost\s*cap|cpt/.test(s)) return 'Cost Cap';
  if (!s) {
    if (/\broas\b/i.test(campName)) return 'ROAS';
    if (Number(bidRaw) > 0) return 'Cost Cap';
    return 'Highest Volume';
  }
  return 'Cost Cap';
}

function parseAgePair(rawAge, rawMin, rawMax) {
  const rangeM = String(rawAge || '').match(/(\d{2})\s*[-–to]+\s*(\d{2})/i);
  const ageMin = Math.max(18, Math.min(65, parseInt(rawMin || (rangeM && rangeM[1]) || 24, 10) || 24));
  const ageMax = Math.max(ageMin, Math.min(65, parseInt(rawMax || (rangeM && rangeM[2]) || 64, 10) || 64));
  return { ageMin, ageMax };
}

function stateDisplayLabel(stateVal) {
  return String(stateVal || 'PAN India').split('||').map(s => s.trim()).filter(Boolean).join(' + ');
}

function isConfigPartnerOn(acct) {
  return !!(acct && (acct.partner === true || acct.partner === 'always_on' || String(acct.partner || '').toLowerCase() === 'on'));
}

async function fetchSheetTextPublicFallback(sheetUrl) {
  const m = String(sheetUrl || '').match(/\/d\/([a-zA-Z0-9_-]+)/) || String(sheetUrl || '').match(/^([a-zA-Z0-9_-]{10,80})$/);
  if (!m) throw new Error('Invalid Google Sheet URL or Spreadsheet ID.');
  const sheetId = m[1];
  const gidM = String(sheetUrl || '').match(/[?#&]gid=(\d+)/);
  const gid = gidM ? gidM[1] : '0';
  const csvUrl = `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&gid=${gid}`;
  const resp = await fetch(csvUrl, { redirect: 'follow', signal: AbortSignal.timeout(15000) });
  const body = await resp.text();
  if (!resp.ok || /^\s*<!doctype\s+html/i.test(body)) {
    throw new Error('Could not read Google Sheet directly — set Share access to "Anyone with link can view", or copy & paste rows below.');
  }
  return { rows: parseTabularText(body), sheetTitle: `gid:${gid}` };
}

async function readLaunchSheetRows({ sheetUrl = '', pastedText = '', sheets = null, xlsxBase64 = '', selectedTab = '', runGsheetsCli = null } = {}) {
  const pickTargetSheet = (list, want) => {
    if (want && want !== '__ALL__') {
      const hit = list.find(s => String(s.name || '') === want);
      if (hit) return hit;
    }
    const launchLike = list.find(s => Array.isArray(s.rows) && s.rows.slice(0, 10).some(r =>
      Array.isArray(r) && r.some(c => /^(root|root\s*x\s*language)$/i.test(String(c || '').trim()))
    ));
    return launchLike || list[0];
  };
  if (Array.isArray(sheets) && sheets.length) {
    const want = String(selectedTab || '').trim();
    const tabs = sheets.map(s => String(s.name || ''));
    if (want === '__ALL__') {
      return { rows: [], workbookSheets: sheets, sheetTitle: `All Launch Tabs (${sheets.length})`, tabs };
    }
    const target = pickTargetSheet(sheets, want);
    return {
      rows: Array.isArray(target.rows) ? target.rows : [],
      sheetTitle: String(target.name || 'Excel Sheet'),
      tabs
    };
  }
  const b64 = String(xlsxBase64 || '').trim();
  if (b64) {
    const rawB64 = b64.includes(',') ? b64.split(',').pop() : b64;
    const wbSheets = parseXlsxBuffer(Buffer.from(rawB64, 'base64'));
    if (!wbSheets.length) throw new Error('Uploaded Excel workbook has no readable sheets.');
    const want = String(selectedTab || '').trim();
    const tabs = wbSheets.map(s => String(s.name || ''));
    if (want === '__ALL__') {
      return { rows: [], workbookSheets: wbSheets, sheetTitle: `All Launch Tabs (${wbSheets.length})`, tabs };
    }
    const target = pickTargetSheet(wbSheets, want);
    return {
      rows: Array.isArray(target.rows) ? target.rows : [],
      sheetTitle: String(target.name || 'Excel Sheet'),
      tabs
    };
  }
  const pasted = String(pastedText || '').trim();
  if (pasted) {
    return { rows: parseTabularText(pasted), sheetTitle: 'Pasted Table' };
  }
  const urlOrId = String(sheetUrl || '').trim();
  if (!urlOrId) throw new Error('Upload an Excel / CSV file, paste a Google Sheet URL, or copy-paste spreadsheet rows.');
  const idMatch = urlOrId.match(/\/spreadsheets\/d\/([A-Za-z0-9_-]{10,80})/) || urlOrId.match(/^([A-Za-z0-9_-]{10,80})$/);
  if (!idMatch) throw new Error('Invalid Google Sheet URL (expected docs.google.com/spreadsheets/d/<ID>).');
  const spreadsheetId = idMatch[1];
  const gidMatch = urlOrId.match(/[?&#]gid=(\d+)/);
  const wantGid = gidMatch ? gidMatch[1] : '';

  if (typeof runGsheetsCli === 'function') {
    try {
      const meta = await runGsheetsCli(['readonly', 'list-sheets', spreadsheetId, '--json']);
      const sheets = Array.isArray(meta.sheets) ? meta.sheets : (Array.isArray(meta) ? meta : []);
      const target = (wantGid && sheets.find(s => String(s.sheetId) === wantGid || String(s.id) === wantGid))
        || sheets[0]
        || { title: 'Sheet1' };
      const tabTitle = String(target.title || 'Sheet1').replace(/'/g, '');
      const sheetData = await runGsheetsCli(['readonly', 'read', spreadsheetId, `${tabTitle}!A1:Z2000`, '--json']);
      const values = Array.isArray(sheetData.values) ? sheetData.values : (Array.isArray(sheetData) ? sheetData : []);
      if (values.length) return { rows: values, sheetTitle: tabTitle };
    } catch {
      // Fallback transparently to public CSV export if gsheets CLI isn't signed in
    }
  }
  return fetchSheetTextPublicFallback(urlOrId);
}

function parseLaunchSheetRows(rows, { store = {}, offersByProduct = {}, queryCachedTopAds = null, mode = 'campaign' } = {}) {
  if (!Array.isArray(rows) || rows.length < 2) {
    return { campaigns: [], rowErrors: ['Sheet must have a header row plus at least 1 data row.'], warnings: [], totalRows: 0 };
  }
  const accountsMap = store.accounts || {};
  const locations = Array.isArray(store.locations) ? store.locations : [];
  const igPresets = Array.isArray(store.igPresets) ? store.igPresets : [];

  // Auto-detect header row within first 10 rows (supports title/note rows above header)
  let headerRowIdx = 0;
  for (let i = 0; i < Math.min(rows.length, 10); i++) {
    const cells = Array.isArray(rows[i]) ? rows[i].map(c => String(c || '').trim().toLowerCase()) : [];
    const hits = cells.filter(c => ['account', 'root', 'root x language', 'offer', 'language', 'campaign name', 'state'].includes(c)).length;
    if (hits >= 2) { headerRowIdx = i; break; }
  }
  const dataStartIdx = headerRowIdx + 1;
  const head = (rows[headerRowIdx] || []).map(c => String(c || '').trim().toLowerCase());
  const col = (...pats) => {
    const exact = head.findIndex(h => pats.some(p => h === p));
    if (exact >= 0) return exact;
    return head.findIndex(h => pats.some(p => h.includes(p)));
  };
  const colStrict = (pats, rejectPats = []) => {
    const exact = head.findIndex(h => pats.some(p => h === p));
    if (exact >= 0) return exact;
    return head.findIndex(h => pats.some(p => h.includes(p)) && !rejectPats.some(rp => h.includes(rp)));
  };

  const idx = {
    account: col('account', 'ad account', 'acct', 'acc'),
    campName: colStrict(['campaign name', 'camp name', 'campaign'], ['id', 'why', 'reason', 'flag', 'note', 'comment', 'remark']),
    state: colStrict(['state', 'location', 'state / cluster', 'region'], ['exclude', 'why', 'reason', 'flag', 'note']),
    excludeState: col('exclude', 'exclude state', 'exclude location'),
    product: col('product', 'prod', 'brand'),
    ig: colStrict(['ig', 'ig group', 'ig preset', 'targeting', 'interest'], ['campaign', 'flag', 'why', 'note', 'reason', 'comment', 'remark']),
    budgetMode: col('budget mode', 'abo/cbo', 'mode'),
    budget: colStrict(['budget', 'daily budget', 'budget rs', 'amount'], ['mode', 'why', 'reason', 'flag', 'note']),
    bidStrategy: col('bid strategy', 'strategy', 'goal'),
    bid: colStrict(['bid / roas', 'bid/roas', 'roas', 'bid', 'cost cap', 'bid cap', 'min roas'], ['strategy', 'why', 'reason', 'flag', 'note']),
    attribution: col('attribution', 'attr', 'window'),
    partnership: col('partnership', 'partner'),
    valueRule: col('value rule', 'vr'),
    placements: col('placements', 'placement'),
    gender: col('gender'),
    age: col('age', 'age range'),
    ageMin: col('age min', 'min age'),
    ageMax: col('age max', 'max age'),
    destUrl: col('url', 'dest url', 'destination url', 'link'),
    status: colStrict(['launch status', 'initial status', 'status'], ['why', 'reason', 'flag', 'note', 'comment', 'remark']),
    launchTime: colStrict(['launch time', 'schedule time', 'launch at', 'timer', 'schedule', 'time'], ['start', 'attribution']),
    source: col('source', 'media source', 'ad source'),
    combo: col('root x language', 'combo'),
    offer: colStrict(['root', 'offer', 'folder', 'adset', 'ad set'], ['replacement', 'active ad', 'top-up', 'ad sets', 'adsets', 'why', 'reason', 'flag', 'note', 'comment', 'remark']),
    lang: col('language', 'lang'),
    adNumbers: col('ad numbers', 'ad number', 'ad nos', 'ad no', 'ad #', 'ad#', 'ad ids', 'ads #', 'ad nums', 'ad num'),
    adsCount: colStrict(['ads', 'ads count', 'ad count', 'max ads', 'limit'], ['ad numbers', 'ad number', 'ad nos', 'ad no', 'ad #', 'ad#', 'ad ids', 'ads #', 'ad nums', 'ad num']),
    startNum: col('start #', 'start', 'start num', 'drive #'),
    maxCpt: col('max cpt', 'cpt cap'),
    customAsName: colStrict(['custom name', 'adset name', 'ad set name', 'as name'], ['id', 'why', 'reason', 'flag', 'note', 'comment', 'remark']),
    adsetId: colStrict(['ad set id', 'adset id', 'adset_id'], ['campaign', 'why', 'reason', 'flag', 'note']),
    campaignId: colStrict(['campaign id', 'camp id'], ['adset', 'ad', 'why', 'reason', 'flag', 'note']),
    multiLangMode: col('multi lang mode', 'ml mode')
  };

  if (idx.offer < 0 && idx.combo < 0) {
    return { campaigns: [], rowErrors: ['Missing "Root" (or "Root x Language") column in header row.'], warnings: [], totalRows: 0 };
  }

  const rowErrors = [];
  const warnings = [];
  const campMap = new Map();
  let lastCtx = null;
  let autoCampSeq = 1;
  let totalRows = 0;

  for (let rIdx = dataStartIdx; rIdx < rows.length; rIdx++) {
    const row = rows[rIdx];
    if (!Array.isArray(row) || !row.some(c => String(c || '').trim())) continue;
    totalRows++;
    const rowNum = rIdx + 1;
    const cell = k => (idx[k] >= 0 && idx[k] < row.length) ? String(row[idx[k]] || '').trim() : '';

    let rawAccts = cell('account');
    let rawCampName = cell('campName');
    const rowHasExplicitCampId = /^\d{6,}$/.test(String(cell('campaignId') || '').trim().replace(/^'+/, ''));
    const isCarryForward = !rawAccts && !rawCampName && !rowHasExplicitCampId && !cell('state') && !cell('ig') && !!lastCtx;
    if (!rawAccts && lastCtx) rawAccts = lastCtx.rawAccts;
    if (!rawCampName && isCarryForward) rawCampName = lastCtx.resolvedCampName || lastCtx.rawCampName || '';

    const acctTokens = splitAccountTokens(rawAccts, store);
    if (!acctTokens.length) {
      rowErrors.push(`Row ${rowNum}: Missing Account (e.g. MA1).`);
      continue;
    }

    const stateExplicitCell = cell('state');
    if (mode === 'campaign' && !stateExplicitCell && !isCarryForward) {
      rowErrors.push(`Row ${rowNum}: Missing State / Location.`);
      continue;
    }
    const stateBlank = mode === 'adset' ? true : (isCarryForward ? !!lastCtx.stateBlank : !stateExplicitCell);
    const rawState = mode === 'adset'
      ? (stateExplicitCell || (isCarryForward ? lastCtx.rawState : 'PAN India'))
      : (stateExplicitCell || (isCarryForward ? lastCtx.rawState : ''));
    const resolvedState = resolveStateInput(rawState, locations);
    const excludeRaw = cell('excludeState') || (isCarryForward ? lastCtx.excludeState : '');
    const excludeState = excludeRaw ? resolveStateInput(excludeRaw, locations) : '';
    const customAsName = cell('customAsName');
    const prodExplicitCell = cell('product');
    let prodRaw = prodExplicitCell;
    if (!prodRaw) {
      if (isDualProductName(customAsName) || isDualProductName(rawCampName)) prodRaw = 'BOTH';
      else if (/\b(?:MT|Milk\s*Tea|Milktea)\b/i.test(customAsName)) prodRaw = 'MT';
      else if (/\b(?:AT|Arjuna\s*Tea|Arjun\s*Tea)\b/i.test(customAsName)) prodRaw = 'AT';
      else if (/\b(?:MT|Milk\s*Tea|Milktea)\b/i.test(rawCampName)) prodRaw = 'MT';
      else prodRaw = isCarryForward ? lastCtx.product : 'AT';
    }
    const prodUp = String(prodRaw || '').trim().toUpperCase();
    const product = /^(?:BOTH|AT\s*[+&\/-]\s*MT|MT\s*[+&\/-]\s*AT)$/i.test(prodUp) ? 'BOTH' : (prodUp === 'MT' ? 'MT' : 'AT');

    const igExplicitCell = cell('ig');
    if (mode !== 'ads' && !igExplicitCell && !isCarryForward) {
      rowErrors.push(`Row ${rowNum}: Missing IG.`);
      continue;
    }
    const igBlank = false;
    const rawIg = igExplicitCell || (isCarryForward ? lastCtx.rawIg : 'Broad (No IG)');
    const ig = resolveIgPresetValue(rawIg, igPresets);

    const rawBudgetMode = cell('budgetMode') || (/\bcbo\b/i.test(rawCampName) ? 'CBO' : (isCarryForward ? lastCtx.budgetMode : 'ABO'));
    const budgetMode = String(rawBudgetMode).toUpperCase() === 'CBO' ? 'CBO' : 'ABO';
    const budgetCellRaw = cell('budget');
    const budgetVal = parseFloat((budgetCellRaw || '').replace(/[₹,\s]/g, ''));
    if (mode !== 'ads' && (!budgetCellRaw || !Number.isFinite(budgetVal) || budgetVal <= 0) && !isCarryForward) {
      rowErrors.push(`Row ${rowNum}: Missing or invalid Budget.`);
      continue;
    }
    const budget = mode === 'ads'
      ? 0
      : ((Number.isFinite(budgetVal) && budgetVal > 0) ? Math.round(budgetVal) : (isCarryForward ? lastCtx.budget : 500));

    const bidStratRaw = cell('bidStrategy');
    if (mode !== 'ads' && !bidStratRaw && !isCarryForward) {
      rowErrors.push(`Row ${rowNum}: Missing Bid Strategy.`);
      continue;
    }
    const bidCellRaw = cell('bid');
    const rawBidNum = parseFloat((bidCellRaw || '').replace(/[₹x,\s]/g, ''));
    const bidStrat = normalizeBidStrategy(bidStratRaw || (isCarryForward ? lastCtx.bidStrategy : ''), rawBidNum, rawCampName);
    if (mode !== 'ads' && bidStrat !== 'Highest Volume' && (!bidCellRaw || !Number.isFinite(rawBidNum) || rawBidNum <= 0) && !isCarryForward) {
      rowErrors.push(`Row ${rowNum}: Missing or invalid Bid / ROAS for ${bidStrat}.`);
      continue;
    }
    const bidNum = mode === 'ads'
      ? 0
      : (Number.isFinite(rawBidNum) && rawBidNum > 0 ? rawBidNum : (isCarryForward ? lastCtx.rawBidNum : 0));

    const attrExplicitCell = cell('attribution');
    if (mode !== 'ads' && !attrExplicitCell && !isCarryForward) {
      rowErrors.push(`Row ${rowNum}: Missing Attribution.`);
      continue;
    }
    const attrBlank = false;
    const attribution = normalizeAttribution(attrExplicitCell || (isCarryForward ? lastCtx.attribution : '7-1-1'), rawCampName);
    const rawPartner = cell('partnership') || (isCarryForward ? lastCtx.rawPartner : 'Auto');
    const valueRule = cell('valueRule') || (isCarryForward ? lastCtx.valueRule : 'None');
    const placementsExplicitCell = cell('placements');
    const placementsBlank = false;
    const placements = placementsExplicitCell || (isCarryForward ? lastCtx.placements : 'Feed + Story + Reels (Dominant)');
    const gender = String(cell('gender') || (isCarryForward ? lastCtx.gender : 'ALL')).toUpperCase();
    const { ageMin, ageMax } = (cell('age') || cell('ageMin') || cell('ageMax'))
      ? parseAgePair(cell('age'), cell('ageMin'), cell('ageMax'))
      : (isCarryForward ? { ageMin: lastCtx.ageMin, ageMax: lastCtx.ageMax } : { ageMin: 24, ageMax: 64 });
    const rawDestUrl = cell('destUrl') || (isCarryForward ? lastCtx.rawDestUrl : '');
    const rawStatus = String(cell('status') || (isCarryForward ? lastCtx.launchStatus : 'ACTIVE')).trim().toUpperCase();
    const launchStatus = rawStatus === 'PAUSED' ? 'PAUSED' : 'ACTIVE';
    const rawLaunchTime = cell('launchTime');
    const parsedTime = rawLaunchTime ? parseScheduledLaunchTime(rawLaunchTime) : null;
    if (parsedTime && parsedTime.error) {
      warnings.push(`Row ${rowNum}: ${parsedTime.error}`);
    }

    // Ad Set fields
    const srcRaw = String(cell('source') || 'drive').trim().toLowerCase();
    const mediaSource = ['drive', 'top_ads', 'multi_lang'].includes(srcRaw)
      ? srcRaw
      : (/multi/.test(srcRaw) ? 'multi_lang' : (/top|best/.test(srcRaw) ? 'top_ads' : 'drive'));

    let offerRaw = cell('offer');
    let langRaw = cell('lang');
    if ((!offerRaw || !langRaw) && cell('combo')) {
      const parts = cell('combo').split(/\s+x\s+/i);
      if (!offerRaw) offerRaw = (parts[0] || '').trim();
      if (!langRaw && parts[1]) langRaw = parts.slice(1).join(' ').trim();
    }
    if (!offerRaw) {
      rowErrors.push(`Row ${rowNum}: Missing Root folder name.`);
      continue;
    }
    const offerPool = product === 'BOTH'
      ? Array.from(new Set([...(offersByProduct.AT || []), ...(offersByProduct.MT || [])]))
      : (offersByProduct[product] || []);
    const offer = matchOfferFolderName(offerRaw, offerPool);
    if (mediaSource !== 'multi_lang' && mode !== 'ads' && !langRaw) {
      rowErrors.push(`Row ${rowNum}: Missing Language.`);
      continue;
    }
    const lang = mediaSource === 'multi_lang' ? '' : langOrHindi(canonLang(langRaw) || langRaw || 'Hindi');
    if (mediaSource !== 'multi_lang' && mode !== 'ads' && !(mode === 'adset' && stateBlank) && !isLangAllowedForState({ lang, state: resolvedState, campaignName: rawCampName })) {
      warnings.push(`Row ${rowNum}: Language "${lang}" is normally restricted in ${stateDisplayLabel(resolvedState)} — review before launch.`);
    }

    const rawAdNumsCell = cell('adNumbers');
    const rawStartCell = cell('startNum');
    let driveAdNumbers = parseAdNumbersList(rawAdNumsCell);
    if (!driveAdNumbers.length && /[,;|\s-]/.test(rawStartCell)) {
      driveAdNumbers = parseAdNumbersList(rawStartCell);
    }
    const driveAdNumbersText = driveAdNumbers.join(', ');
    const adsCount = driveAdNumbers.length
      ? Math.min(50, driveAdNumbers.length)
      : Math.max(1, Math.min(50, parseInt(cell('adsCount'), 10) || (mediaSource === 'multi_lang' ? 3 : 6)));
    const driveStartNum = driveAdNumbers.length
      ? driveAdNumbers[0]
      : Math.max(1, parseInt(rawStartCell, 10) || 1);
    const maxCpt = Math.max(10, parseInt(cell('maxCpt'), 10) || 250);
    const rawAsId = String(cell('adsetId') || '').trim().replace(/^'+/, '');
    const adsetId = /^\d{6,}$/.test(rawAsId) ? rawAsId : '';
    const rawCampId = String(cell('campaignId') || '').trim().replace(/^'+/, '');
    const campaignId = /^\d{6,}$/.test(rawCampId) ? rawCampId : '';
    const multiLangMode = /strict/i.test(cell('multiLangMode')) ? 'strict_num' : 'auto';

    let topAdIds = [];
    if (mediaSource === 'top_ads' && typeof queryCachedTopAds === 'function') {
      let matches = queryCachedTopAds({ product, offer, lang, maxCpt, includeBackups: true });
      if (driveAdNumbers.length) {
        const wantSet = new Set(driveAdNumbers);
        const byNum = matches.filter(x => wantSet.has(Number(x.num || 0)));
        if (byNum.length) matches = byNum;
      }
      topAdIds = matches.slice(0, adsCount).map(x => String(x.uid));
      if (!topAdIds.length) {
        warnings.push(`Row ${rowNum}: No cached Top Ads found for ${product}/${offer}/${lang} ≤ ₹${maxCpt} (run Refresh Top Ads or switch source to drive).`);
      }
    }

    const assignedSeq = rawCampName ? null : autoCampSeq++;
    const resolvedAutoOrExplicitCampName = rawCampName
      || (campaignId ? `Existing Campaign ${campaignId}` : (adsetId ? `Existing Ad Set ${adsetId}` : computeCampName(product, stateDisplayLabel(resolvedState), ig, budgetMode, `Camp ${assignedSeq}`, attribution, bidStrat)));

    lastCtx = {
      rawAccts,
      rawCampName,
      resolvedCampName: resolvedAutoOrExplicitCampName,
      rawState,
      stateBlank,
      excludeState,
      product,
      rawIg,
      igBlank,
      budgetMode,
      budget,
      bidStrategy: bidStrat,
      rawBidNum: bidNum,
      attribution,
      attrBlank,
      rawPartner,
      valueRule,
      placements,
      placementsBlank,
      gender: ['MALE', 'FEMALE', 'ALL'].includes(gender) ? gender : 'ALL',
      ageMin,
      ageMax,
      rawDestUrl,
      launchStatus
    };

    for (const acctName of acctTokens) {
      const acctObj = accountsMap[acctName];
      if (!acctObj || !acctObj.id || !acctObj.token) {
        rowErrors.push(`Row ${rowNum}: Account "${acctName}" is not configured in Settings.`);
        continue;
      }
      const campName = resolvedAutoOrExplicitCampName;
      const normCamp = campName.replace(/\s+/g, ' ').trim().toLowerCase();
      const groupKey = mode === 'ads'
        ? `${acctName}::${adsetId || campaignId || normCamp}`
        : `${acctName}::${campaignId || normCamp}`;

      if (!campMap.has(groupKey)) {
        const partnerChoice = /^(ON|OFF)$/i.test(rawPartner)
          ? (isConfigPartnerOn(acctObj) ? rawPartner.toUpperCase() : 'OFF')
          : (isConfigPartnerOn(acctObj) ? 'ON' : 'OFF');
        campMap.set(groupKey, {
          uid: `q_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          selected: true,
          status: 'draft',
          statusText: (parsedTime && !parsedTime.error) ? `Scheduled ⏰ ${parsedTime.scheduledDisplay}` : 'Draft (Sheet)',
          scheduledAt: (parsedTime && !parsedTime.error) ? parsedTime.scheduledAt : null,
          scheduledDateIst: (parsedTime && !parsedTime.error) ? parsedTime.scheduledDateIst : '',
          scheduledTimeIst: (parsedTime && !parsedTime.error) ? parsedTime.scheduledTimeIst : '',
          scheduledDisplay: (parsedTime && !parsedTime.error) ? parsedTime.scheduledDisplay : '',
          accountName: acctName,
          product,
          state: resolvedState,
          stateBlank,
          excludeState,
          ig,
          igBlank,
          attrBlank,
          placementsBlank,
          budgetMode,
          campNum: `Camp ${assignedSeq || campMap.size + 1}`,
          campName,
          campaignId: campaignId || undefined,
          adsetId: adsetId || undefined,
          budget,
          bidStrategy: bidStrat,
          bid: (bidStrat === 'Highest Volume' || bidStrat === 'ROAS') ? 0 : bidNum,
          goal: bidStrat === 'ROAS' ? 'ROAS' : 'CPT',
          minRoas: bidStrat === 'ROAS' ? (bidNum > 0 ? bidNum : 0) : 0,
          attribution,
          valueRule,
          partnership: partnerChoice,
          placements,
          gender: ['MALE', 'FEMALE', 'ALL'].includes(gender) ? gender : 'ALL',
          ageMin,
          ageMax,
          destUrl: rawDestUrl || (product === 'MT' ? (acctObj.mtDestUrl || acctObj.destUrl) : acctObj.destUrl) || '',
          launchStatus,
          adsets: []
        });
      }

      const camp = campMap.get(groupKey);
      if (campaignId && !camp.campaignId) camp.campaignId = campaignId;
      if (adsetId && !camp.adsetId) camp.adsetId = adsetId;
      if (parsedTime && !parsedTime.error && !camp.scheduledAt) {
        camp.scheduledAt = parsedTime.scheduledAt;
        camp.scheduledDateIst = parsedTime.scheduledDateIst;
        camp.scheduledTimeIst = parsedTime.scheduledTimeIst;
        camp.scheduledDisplay = parsedTime.scheduledDisplay;
        camp.statusText = `Scheduled ⏰ ${parsedTime.scheduledDisplay}`;
      }
      const setIdx = camp.adsets.length + 1;
      camp.adsets.push({
        product,
        offer,
        lang,
        ig,
        igBlank,
        state: resolvedState,
        stateBlank,
        attrBlank,
        placementsBlank,
        budget,
        bidStrategy: bidStrat,
        bid: (bidStrat === 'Highest Volume' || bidStrat === 'ROAS') ? 0 : bidNum,
        goal: bidStrat === 'ROAS' ? 'ROAS' : 'CPT',
        minRoas: bidStrat === 'ROAS' ? (bidNum > 0 ? bidNum : 0) : 0,
        adsCount,
        driveStartNum,
        driveAdNumbers,
        driveAdNumbersText,
        mediaSource,
        multiLangMode,
        maxCpt,
        backupCpt: 350,
        backupMinSales: 1,
        topAdIds,
        adsetId: adsetId || undefined,
        campaignId: campaignId || undefined,
        asName: customAsName || computeAdsetName(product, offer, lang || 'MultiLang', setIdx)
      });
    }
  }

  return {
    campaigns: Array.from(campMap.values()),
    rowErrors,
    warnings,
    totalRows
  };
}

function getIstDateStrNow(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(d);
}

function addDaysIstStr(dateStr, delta) {
  const base = new Date(`${dateStr}T12:00:00+05:30`);
  base.setUTCDate(base.getUTCDate() + delta);
  return getIstDateStrNow(base);
}

/**
 * Parses 24-hour Launch Time in IST (e.g. "14:30", "09:00", "2026-12-23 14:30", or "9:30 AM").
 * If only HH:MM is provided and that time already passed today in IST, schedules for tomorrow IST.
 */
function parseScheduledLaunchTime(rawTime, rawDate = '') {
  const txt = String(rawTime || '').trim();
  if (!txt) return null;

  let datePart = String(rawDate || '').trim();
  let timePart = txt;

  const dtMatch = txt.match(/^(\d{4}-\d{2}-\d{2})[\sT]+(.+)$/);
  if (dtMatch) {
    datePart = dtMatch[1];
    timePart = dtMatch[2].trim();
  }

  let hh = null;
  let mm = 0;
  const cleanTime = timePart.replace(/\s+/g, ' ').trim();
  const ampmM = cleanTime.match(/^(\d{1,2})[:.](\d{2})(?::\d{2})?\s*(AM|PM)$/i);
  const h24M = cleanTime.match(/^(\d{1,2})[:.](\d{2})(?::\d{2})?$/);
  const compactM = cleanTime.match(/^(\d{2})(\d{2})$/);

  if (ampmM) {
    hh = parseInt(ampmM[1], 10);
    mm = parseInt(ampmM[2], 10);
    const ap = ampmM[3].toUpperCase();
    if (hh < 1 || hh > 12 || mm > 59) return { error: `Invalid time "${txt}" (use 24h HH:MM like 14:30).` };
    if (ap === 'AM' && hh === 12) hh = 0;
    else if (ap === 'PM' && hh < 12) hh += 12;
  } else if (h24M) {
    hh = parseInt(h24M[1], 10);
    mm = parseInt(h24M[2], 10);
  } else if (compactM) {
    hh = parseInt(compactM[1], 10);
    mm = parseInt(compactM[2], 10);
  } else {
    return { error: `Invalid Launch Time "${txt}" — expected 24h HH:MM (e.g. 14:30 or 2026-12-23 09:00).` };
  }

  if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return { error: `Invalid 24h Launch Time "${txt}" (hour 00-23, min 00-59).` };
  }

  const todayIst = getIstDateStrNow();
  let targetDate = /^\d{4}-\d{2}-\d{2}$/.test(datePart) ? datePart : todayIst;
  const hhStr = String(hh).padStart(2, '0');
  const mmStr = String(mm).padStart(2, '0');
  let targetMs = Date.parse(`${targetDate}T${hhStr}:${mmStr}:00+05:30`);

  if (!datePart && targetMs <= Date.now() - 60000) {
    targetDate = addDaysIstStr(todayIst, 1);
    targetMs = Date.parse(`${targetDate}T${hhStr}:${mmStr}:00+05:30`);
  }

  const dtObj = new Date(targetMs);
  const dayLabel = dtObj.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' });
  return {
    scheduledAt: dtObj.toISOString(),
    scheduledDateIst: targetDate,
    scheduledTimeIst: `${hhStr}:${mmStr}`,
    scheduledDisplay: `${dayLabel} ${hhStr}:${mmStr} IST`
  };
}

function parseLaunchWorkbookAllTabs(wbSheets, opts = {}) {
  const list = Array.isArray(wbSheets) ? wbSheets : [];
  const campaigns = [];
  const rowErrors = [];
  const warnings = [];
  let totalRows = 0;
  for (const sh of list) {
    const name = String((sh && sh.name) || 'Sheet');
    const parsed = parseLaunchSheetRows((sh && sh.rows) || [], opts);
    const isNonLaunchTab = !parsed.campaigns.length && parsed.rowErrors.length === 1 && /Missing "Root"|header row/i.test(parsed.rowErrors[0]);
    if (isNonLaunchTab) continue;
    const onlyUnconfiguredAcct = !parsed.campaigns.length && parsed.rowErrors.length > 0 && parsed.rowErrors.every(e => /is not configured in Settings/i.test(e));
    if (onlyUnconfiguredAcct) {
      warnings.push(`Skipped tab "${name}": Account is not configured in Settings.`);
      continue;
    }
    totalRows += parsed.totalRows || 0;
    for (const c of parsed.campaigns) campaigns.push(c);
    for (const e of parsed.rowErrors) rowErrors.push(`[${name}] ${e}`);
    for (const w of parsed.warnings) warnings.push(`[${name}] ${w}`);
  }
  return { campaigns, rowErrors, warnings, totalRows };
}

module.exports = {
  parseTabularText,
  matchOfferFolderName,
  readLaunchSheetRows,
  parseLaunchSheetRows,
  parseLaunchWorkbookAllTabs,
  parseScheduledLaunchTime
};
