'use strict';

const fs = require('fs');
const path = require('path');
const {
  DRIVE_ROOTS,
  IMAGE_EXTS,
  VIDEO_EXTS,
  norm,
  alnum,
  canonLang,
  lev
} = require('./presets');

function isIgnoredDriveFolder(name) {
  return /^not[\s_-]*in[\s_-]*use$/i.test(String(name || '').trim());
}
const { loadStore, saveStore, UPLOADS_DIR } = require('./store');
const { getDriveTempFile, setDriveTempFile } = require('./media_cache');

const folderCache = new Map(); // folderId -> { ts, entries }
const CACHE_TTL_MS = 30 * 1000; // Short 30s TTL so new Drive root/language folders appear immediately

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

async function fetchDriveWithRetry(url, retries = 3) {
  let lastErr;
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(25000)
      });
      return res;
    } catch (e) {
      lastErr = e;
      if (i < retries - 1) await new Promise(r => setTimeout(r, 700 * (i + 1)));
    }
  }
  throw lastErr;
}

async function listDriveEntries(folderId, forceRefresh = false) {
  if (!folderId) return [];
  const cached = folderCache.get(folderId);
  if (!forceRefresh && cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return cached.entries;
  }

  // Optional official Google Drive v3 API when GOOGLE_DRIVE_API_KEY is configured (ideal for GCP)
  const apiKey = process.env.GOOGLE_DRIVE_API_KEY || '';
  if (apiKey) {
    try {
      const apiUrl = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(`'${folderId}' in parents and trashed = false`)}&fields=files(id,name,mimeType)&pageSize=500&key=${encodeURIComponent(apiKey)}`;
      const apiRes = await fetchDriveWithRetry(apiUrl, 2);
      if (apiRes.ok) {
        const json = await apiRes.json();
        if (Array.isArray(json.files)) {
          const entries = json.files.map(f => {
            const mt = String(f.mimeType || '').toLowerCase();
            const isFolder = mt === 'application/vnd.google-apps.folder';
            let mimeHint = '';
            if (!isFolder) {
              if (mt.startsWith('video/')) mimeHint = 'video';
              else if (mt.startsWith('image/')) mimeHint = 'image';
            }
            return { id: f.id, name: f.name, isFolder, mimeHint };
          });
          folderCache.set(folderId, { ts: Date.now(), entries });
          return entries;
        }
      }
    } catch {}
  }

  const url = `https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(folderId)}#list`;
  const res = await fetchDriveWithRetry(url, 3);
  const html = await res.text();

  const entries = [];
  const startRe = /id=['"]entry-([a-zA-Z0-9_-]+)['"]/gi;
  const positions = [];
  let sm;
  while ((sm = startRe.exec(html)) !== null) {
    positions.push({ id: sm[1], index: sm.index });
  }

  for (let i = 0; i < positions.length; i++) {
    const start = positions[i].index;
    const end = i + 1 < positions.length ? positions[i + 1].index : Math.min(html.length, start + 3000);
    const chunk = html.slice(start, end);
    const titleMatch = chunk.match(/<div[^>]*class=['"][^'"]*flip-entry-title[^'"]*['"][^>]*>([^<]+)<\/div>/i);
    if (!titleMatch) continue;
    const name = decodeHtmlEntities(titleMatch[1]).trim();
    const isFolder = /\/drive\/folders\/|type\/application\/vnd\.google-apps\.folder/i.test(chunk);
    let mimeHint = '';
    if (!isFolder) {
      if (/\/type\/video\/|alt=['"][^'"]*video[^'"]*['"]/i.test(chunk)) mimeHint = 'video';
      else if (/\/type\/image\/|alt=['"][^'"]*(?:image|jpeg|jpg|png|webp)[^'"]*['"]/i.test(chunk)) mimeHint = 'image';
    }
    entries.push({ id: positions[i].id, name, isFolder, mimeHint });
  }

  folderCache.set(folderId, { ts: Date.now(), entries });
  return entries;
}

function getExt(name) {
  const i = String(name || '').lastIndexOf('.');
  return i >= 0 ? name.slice(i + 1).toLowerCase() : '';
}

function getFileType(entryOrName) {
  if (entryOrName && typeof entryOrName === 'object') {
    if (entryOrName.isFolder) return '';
    const byName = getFileType(entryOrName.name);
    if (byName) return byName;
    return entryOrName.mimeHint || '';
  }
  const ext = getExt(entryOrName);
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (VIDEO_EXTS.has(ext)) return 'video';
  return '';
}

function stripMediaExt(name) {
  const s = String(name || '');
  const ext = getExt(s);
  if (ext && (IMAGE_EXTS.has(ext) || VIDEO_EXTS.has(ext) || /^[a-z][a-z0-9]{1,4}$/i.test(ext))) {
    return s.replace(/\.[^.]+$/, '');
  }
  return s;
}

function parseFileNumVar(name) {
  const stem = stripMediaExt(name).trim();
  let m = stem.match(/^(\d+)\s*\.\s*([12])$/);
  if (m) return { base: parseInt(m[1], 10), variant: parseInt(m[2], 10) };
  m = stem.match(/(\d+)\s*\.\s*([12])(?:\s*$|[^0-9])/);
  if (m) return { base: parseInt(m[1], 10), variant: parseInt(m[2], 10) };
  m = stem.match(/^(\d+)/);
  if (m) return { base: parseInt(m[1], 10), variant: 0 };
  // Support embedded/trailing numbers (e.g. "Need1Hin.mp4", "Copy of Cycle1 Ben.mp4", "Video 12.mp4")
  m = stem.match(/(\d+)(?!.*\d)/);
  if (m) return { base: parseInt(m[1], 10), variant: 0 };
  return null;
}

function parseDriveFolderId(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const m1 = s.match(/\/folders\/([A-Za-z0-9_-]{10,100})/);
  if (m1) return m1[1];
  const m2 = s.match(/[?&]id=([A-Za-z0-9_-]{10,100})/);
  if (m2) return m2[1];
  const m3 = s.match(/^([A-Za-z0-9_-]{10,100})$/);
  return m3 ? m3[1] : s;
}

function getEffectiveDriveRoot(product) {
  const key = String(product || 'AT').toUpperCase();
  try {
    const st = loadStore();
    const raw = (st && st.driveRoots && st.driveRoots[key]) || DRIVE_ROOTS[key] || '';
    return parseDriveFolderId(raw);
  } catch {
    return parseDriveFolderId(DRIVE_ROOTS[key] || '');
  }
}

async function getOfferIndex(product, forceRefresh = false) {
  const key = String(product || 'AT').toUpperCase();
  const rootId = getEffectiveDriveRoot(key);
  if (!rootId) return {};
  const entries = await listDriveEntries(rootId, forceRefresh);
  const idx = {};
  entries.forEach(e => {
    const nm = String(e.name || '').trim();
    if (nm && e.isFolder !== false && !getFileType(e) && !isIgnoredDriveFolder(nm)) {
      idx[nm] = e;
    }
  });
  return idx;
}

async function getRootsForProduct(product, forceRefresh = false) {
  const key = String(product || 'AT').toUpperCase();
  const st = loadStore();
  try {
    const idx = await getOfferIndex(key, forceRefresh);
    const names = Object.keys(idx).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    st.driveOffersCache[key] = names;
    saveStore(st);
    return names;
  } catch (e) {
    return Array.isArray(st.driveOffersCache[key])
      ? st.driveOffersCache[key].filter(n => !isIgnoredDriveFolder(n))
      : [];
  }
}

function findOfferEntry(offerIndex, offerName) {
  const keys = Object.keys(offerIndex);
  if (offerIndex[offerName]) return offerIndex[offerName];
  const want = norm(offerName);
  for (const k of keys) {
    if (norm(k) === want) return offerIndex[k];
  }
  const wa = alnum(offerName);
  let best = null;
  let bestD = 999;
  for (const k of keys) {
    const ka = alnum(k);
    if (ka === wa) return offerIndex[k];
    if (ka === wa.replace(/s$/, '') || ka.replace(/s$/, '') === wa) return offerIndex[k];
    const d = lev(wa, ka);
    if (d < bestD) { bestD = d; best = offerIndex[k]; }
  }
  return (best && bestD <= 1 && wa.length >= 4) ? best : null;
}

function matchLangEntry(entries, langToken) {
  const want = canonLang(langToken);
  const wn = norm(langToken);
  let fallback = null;
  for (const e of entries) {
    const fn = norm(e.name);
    if (fn === wn) return e;
    if (want && canonLang(e.name) === want) return e;
    if (want && fn.includes(norm(want))) return e;
    if (fn.includes(wn) || wn.includes(fn)) fallback = e;
  }
  return fallback;
}

async function getLanguagesForOffer(product, offerName, forceRefresh = false) {
  const wantOffer = String(offerName || '').trim();
  if (!wantOffer) return [];
  try {
    let offerIndex = await getOfferIndex(product, forceRefresh);
    let offerEntry = findOfferEntry(offerIndex, wantOffer);
    if (!offerEntry && !forceRefresh) {
      offerIndex = await getOfferIndex(product, true);
      offerEntry = findOfferEntry(offerIndex, wantOffer);
    }
    if (offerEntry) {
      const entries = await listDriveEntries(offerEntry.id, forceRefresh);
      const seen = new Set();
      const langs = [];
      for (const e of entries) {
        const nm = String(e.name || '').trim();
        if (!nm || e.isFolder === false || getFileType(e) || isIgnoredDriveFolder(nm)) continue;
        const low = nm.toLowerCase();
        if (!seen.has(low)) {
          seen.add(low);
          langs.push(nm);
        }
      }
      return langs.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    }
  } catch (e) {}
  return [];
}

function parseAdNumbersList(raw) {
  if (Array.isArray(raw)) {
    const seen = new Set();
    const out = [];
    for (const x of raw) {
      const n = parseInt(String(x || '').replace(/[^0-9]/g, ''), 10);
      if (Number.isFinite(n) && n > 0 && !seen.has(n)) {
        seen.add(n);
        out.push(n);
      }
    }
    return out;
  }
  const s = String(raw || '').trim();
  if (!s) return [];
  const seen = new Set();
  const out = [];
  for (const part of s.split(/[\s,;|\n]+/)) {
    const clean = part.replace(/^#+/, '').trim();
    if (!clean) continue;
    const rangeM = clean.match(/^(\d+)\s*-\s*(\d+)$/);
    if (rangeM) {
      const a = parseInt(rangeM[1], 10);
      const b = parseInt(rangeM[2], 10);
      if (a > 0 && b >= a && (b - a) <= 50) {
        for (let k = a; k <= b; k++) {
          if (!seen.has(k)) { seen.add(k); out.push(k); }
        }
        continue;
      }
    }
    const n = parseInt(clean, 10);
    if (Number.isFinite(n) && n > 0 && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

async function listFilesInDriveFolder(product, offerName, langToken, minNum = 1, { strictGreater = false, adNumbers = null } = {}) {
  const cleanOffer = String(offerName || '').trim();
  const cleanLang = String(langToken || '').trim();
  if (!cleanOffer) return { files: [], reason: `No Drive Root folder specified for ${product}` };
  if (!cleanLang) return { files: [], offerName: cleanOffer, reason: `No Language subfolder specified under "${cleanOffer}"` };

  let offerIndex = await getOfferIndex(product);
  let offerEntry = findOfferEntry(offerIndex, cleanOffer);
  if (!offerEntry) {
    offerIndex = await getOfferIndex(product, true);
    offerEntry = findOfferEntry(offerIndex, cleanOffer);
  }
  if (!offerEntry) return { files: [], reason: `Offer folder "${cleanOffer}" not found in ${product} Drive` };

  let subEntries = await listDriveEntries(offerEntry.id);
  let langEntry = matchLangEntry(subEntries, cleanLang);
  if (!langEntry) {
    subEntries = await listDriveEntries(offerEntry.id, true);
    langEntry = matchLangEntry(subEntries, cleanLang);
  }
  if (!langEntry) return { files: [], offerName: offerEntry.name, reason: `Language folder "${cleanLang}" not found under ${offerEntry.name}` };

  const rawFiles = await listDriveEntries(langEntry.id);
  const byBase = {};

  for (const f of rawFiles) {
    const type = getFileType(f);
    if (!type) continue;
    const nv = parseFileNumVar(f.name);
    if (!nv) continue;
    const fileObj = { source: 'drive', id: f.id, name: f.name, type };
    const g = byBase[nv.base] || (byBase[nv.base] = { num: nv.base, fb: null, ig: null, single: null });
    if (nv.variant === 1) { if (!g.fb) g.fb = fileObj; }
    else if (nv.variant === 2) { if (!g.ig) g.ig = fileObj; }
    else { if (!g.single) g.single = fileObj; }
  }

  const wantedNums = parseAdNumbersList(adNumbers);
  const minVal = parseInt(minNum, 10);
  const groups = wantedNums.length
    ? wantedNums.map(n => byBase[n]).filter(Boolean)
    : Object.values(byBase)
      .filter(g => strictGreater ? (g.num > (isNaN(minVal) ? 0 : minVal)) : (g.num >= (isNaN(minVal) ? 1 : minVal)))
      .sort((a, b) => a.num - b.num);
  const missingNums = wantedNums.length ? wantedNums.filter(n => !byBase[n]) : [];

  groups.forEach(g => {
    // A plain number (no .1 / .2) is the 4:5 version, so "121" + "121.2" is a pair too
    if (!g.fb && g.single && g.ig) g.fb = g.single;
    g.isPair = !!(g.fb && g.ig);
    if (g.isPair) g.single = null;
    const primary = g.single || g.fb || g.ig;
    g.id = primary.id;
    g.type = primary.type;
    g.primaryFile = primary;
    g.name = g.isPair ? `${g.fb.name} + ${g.ig.name}` : primary.name;
  });

  const reason = wantedNums.length
    ? (groups.length
      ? (missingNums.length ? `Found ${groups.length}/${wantedNums.length} in ${langEntry.name} (missing #${missingNums.join(', #')})` : 'OK')
      : `Requested ad #(${wantedNums.join(', ')}) not found in ${langEntry.name}`)
    : (groups.length ? 'OK' : `No numbered media ${strictGreater ? '>' : '>='} #${isNaN(minVal) ? 1 : minVal} in ${langEntry.name}`);

  return {
    files: groups,
    totalInFolder: Object.keys(byBase).length,
    missingNums,
    offerName: offerEntry.name,
    langFolderName: langEntry.name,
    reason
  };
}

function groupLocalFiles(uploadedFiles) {
  const byBase = {};
  (uploadedFiles || []).forEach((u, idx) => {
    const fileName = u.originalName || u.filename;
    const type = getFileType(fileName);
    if (!type) return;
    const nv = parseFileNumVar(fileName) || { base: idx + 1, variant: 0 };
    const fileObj = { source: 'local', localPath: path.join(UPLOADS_DIR, path.basename(u.storedName)), name: fileName, type };
    const g = byBase[nv.base] || (byBase[nv.base] = { num: nv.base, fb: null, ig: null, single: null });
    if (nv.variant === 1) { if (!g.fb) g.fb = fileObj; }
    else if (nv.variant === 2) { if (!g.ig) g.ig = fileObj; }
    else { if (!g.single) g.single = fileObj; }
  });
  const groups = Object.values(byBase).sort((a, b) => a.num - b.num);
  groups.forEach(g => {
    // A plain number (no .1 / .2) is the 4:5 version, so "121" + "121.2" is a pair too
    if (!g.fb && g.single && g.ig) g.fb = g.single;
    g.isPair = !!(g.fb && g.ig);
    if (g.isPair) g.single = null;
    const primary = g.single || g.fb || g.ig;
    g.type = primary.type;
    g.primaryFile = primary;
    g.name = g.isPair ? `${g.fb.name} + ${g.ig.name}` : primary.name;
  });
  return groups;
}

function detectImageMagic(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: '.jpg' };
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { mime: 'image/png', ext: '.png' };
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return { mime: 'image/gif', ext: '.gif' };
  if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return { mime: 'image/webp', ext: '.webp' };
  return null;
}

function isHtmlBuffer(buf) {
  if (!buf || buf.length < 10) return false;
  const head = buf.slice(0, 64).toString('utf8').trimStart().toLowerCase();
  return head.startsWith('<!doctype') || head.startsWith('<html');
}

const inFlightDownloads = new Map();

async function downloadMediaBuffer(fileObj) {
  if (fileObj.source === 'local' && fileObj.localPath) {
    const buf = fs.readFileSync(fileObj.localPath);
    const detected = detectImageMagic(buf);
    return { buffer: buf, name: fileObj.name, mimeType: detected ? detected.mime : inferMimeType(fileObj.name) };
  }

  // Tier 1 temp disk cache check for Drive files (avoids V8 RAM bloat across accounts/batches)
  if (fileObj.source !== 'url' && fileObj.id) {
    const cachedDisk = getDriveTempFile(fileObj.id);
    if (cachedDisk) return cachedDisk;
  }

  const remoteKey = (fileObj.source === 'url' && fileObj.url)
    ? `url:${fileObj.url}`
    : (fileObj.id ? `drive:${fileObj.id}` : '');

  if (remoteKey && inFlightDownloads.has(remoteKey)) {
    return inFlightDownloads.get(remoteKey);
  }

  const dlPromise = downloadMediaBufferUncached(fileObj).then(res => {
    if (fileObj.source !== 'url' && fileObj.id && res && res.buffer) {
      setDriveTempFile(fileObj.id, res.buffer, res.name, res.mimeType);
    }
    return res;
  }).finally(() => {
    if (remoteKey) inFlightDownloads.delete(remoteKey);
  });

  if (remoteKey) inFlightDownloads.set(remoteKey, dlPromise);
  return dlPromise;
}

async function downloadMediaBufferUncached(fileObj) {
  if (fileObj.source === 'url' && fileObj.url) {
    const res = await fetchDriveWithRetry(fileObj.url, 2);
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) throw new Error(`Downloaded 0 bytes for ${fileObj.name || 'media'}`);
    if (isHtmlBuffer(buf)) throw new Error(`Remote URL returned HTML instead of media for ${fileObj.name || 'media'}`);
    const ct = res.headers.get('content-type') || '';
    const detected = detectImageMagic(buf);
    return { buffer: buf, name: fileObj.name || 'media', mimeType: detected ? detected.mime : (ct || inferMimeType(fileObj.name)) };
  }

  const baseUrl = `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileObj.id)}`;
  let lastErr;

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      let res = await fetchDriveWithRetry(baseUrl, 2);
      let ct = res.headers.get('content-type') || '';

      // Handle Google Drive large-file confirmation HTML form if returned
      if (ct.includes('text/html')) {
        const html = await res.text();
        const confirmMatch = html.match(/confirm=([a-zA-Z0-9_-]+)/) || html.match(/name="confirm"\s+value="([^"]+)"/);
        const uuidMatch = html.match(/name="uuid"\s+value="([^"]+)"/);
        if (confirmMatch) {
          let dlUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileObj.id)}&export=download&confirm=${encodeURIComponent(confirmMatch[1])}`;
          if (uuidMatch) dlUrl += `&uuid=${encodeURIComponent(uuidMatch[1])}`;
          res = await fetchDriveWithRetry(dlUrl, 2);
          ct = res.headers.get('content-type') || '';
        } else {
          throw new Error(`Drive returned HTML instead of media for ${fileObj.name}. Ensure the file is shared.`);
        }
      }

      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.length) throw new Error(`Downloaded 0 bytes for ${fileObj.name}`);
      if (isHtmlBuffer(buf)) throw new Error(`Drive returned HTML instead of media for ${fileObj.name}. Ensure the file is shared.`);

      let cleanMime = (ct && !ct.includes('octet-stream'))
        ? ct.split(';')[0].trim().toLowerCase()
        : inferMimeType(fileObj.name, fileObj.type);

      let uploadName = fileObj.name;
      if (!getFileType(uploadName)) {
        const disp = res.headers.get('content-disposition') || '';
        const fnMatch = disp.match(/filename\*?=(?:UTF-8'')?["']?([^"';]+)["']?/i);
        if (fnMatch && getFileType(fnMatch[1])) {
          uploadName = fnMatch[1].trim();
        } else {
          const extMap = {
            'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/png': '.png', 'image/webp': '.webp',
            'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/x-m4v': '.m4v'
          };
          uploadName += extMap[cleanMime] || (fileObj.type === 'video' ? '.mp4' : '.jpg');
        }
      }

      // Align image extension & MIME with actual file header (e.g. JPEG saved as .png in Drive)
      const imgMagic = detectImageMagic(buf);
      if (imgMagic) {
        cleanMime = imgMagic.mime;
        const curExt = getExt(uploadName);
        if (curExt && `.${curExt}` !== imgMagic.ext && !(imgMagic.ext === '.jpg' && curExt === 'jpeg')) {
          uploadName = uploadName.replace(/\.[^.]+$/, imgMagic.ext);
        }
      }

      return { buffer: buf, name: uploadName, mimeType: cleanMime };
    } catch (err) {
      lastErr = err;
      const em = String(err && err.message || err);
      if (/Drive returned HTML/i.test(em) && attempt === 0) throw err;
      if (attempt < 2) await new Promise(r => setTimeout(r, 900 * (attempt + 1)));
    }
  }
  throw lastErr;
}

function inferMimeType(name, fallbackType = '') {
  const ext = getExt(name);
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'mp4') return 'video/mp4';
  if (ext === 'mov') return 'video/quicktime';
  if (ext === 'm4v') return 'video/x-m4v';
  if (fallbackType === 'video') return 'video/mp4';
  return 'image/jpeg';
}

function clearFolderCache() {
  folderCache.clear();
}

module.exports = {
  parseDriveFolderId,
  getEffectiveDriveRoot,
  getOfferIndex,
  listDriveEntries,
  parseFileNumVar,
  parseAdNumbersList,
  getRootsForProduct,
  getLanguagesForOffer,
  listFilesInDriveFolder,
  groupLocalFiles,
  downloadMediaBuffer,
  clearFolderCache,
  getFileType
};
