'use strict';

/**
 * Drive origin index — remembers which Drive creative is AT or MT (plus root, language, number),
 * and links every video / image this app uploaded to Meta back to its Drive file.
 *   Drive tree: <AT | MT root> / <Root (offer)> / <Language> / files
 * Used by Top Ads so an AT creative never goes into an MT ad set (or the other way round),
 * even when the ad or ad set name doesn't say which product it is.
 */
const fs = require('fs');
const path = require('path');
const { DATA_DIR, atomicWriteJson } = require('./store');
const { getOfferIndex, listDriveEntries, getFileType, parseFileNumVar } = require('./drive');
const { listCachedAssets } = require('./media_cache');
const { canonLang } = require('./presets');

const INDEX_PATH = path.join(DATA_DIR, 'drive-index.json');
const REBUILD_EVERY_MS = 12 * 3600 * 1000;

let index = null;          // { builtAt, files: { fileId: { p, o, l, n, name } }, counts }
let building = null;       // Promise while a rebuild runs
let reverse = null;        // { at, video: Map, image: Map }

function load() {
  if (index) return index;
  try {
    const j = JSON.parse(fs.readFileSync(INDEX_PATH, 'utf8'));
    if (j && j.files) { index = j; return index; }
  } catch {}
  index = { builtAt: '', files: {}, counts: {} };
  return index;
}

async function mapLimit(items, limit, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const it = items[i++]; await fn(it); }
  });
  await Promise.all(workers);
}

async function rebuildDriveIndex({ force = true } = {}) {
  if (building) return building;
  building = (async () => {
    const files = {};
    const counts = { AT: 0, MT: 0, folders: 0, errors: 0 };
    for (const product of ['AT', 'MT']) {
      let offers = {};
      try { offers = await getOfferIndex(product, force); } catch { counts.errors++; continue; }
      const langJobs = [];
      await mapLimit(Object.entries(offers), 4, async ([offerName, offerEntry]) => {
        try {
          const langs = await listDriveEntries(offerEntry.id, force);
          counts.folders++;
          for (const le of langs) {
            if (le.isFolder === false || getFileType(le)) continue;
            langJobs.push({ offerName, langName: le.name, id: le.id });
          }
        } catch { counts.errors++; }
      });
      await mapLimit(langJobs, 4, async job => {
        try {
          const entries = await listDriveEntries(job.id, force);
          counts.folders++;
          for (const f of entries) {
            if (f.isFolder || !getFileType(f)) continue;
            const nv = parseFileNumVar(f.name);
            files[f.id] = { p: product, o: job.offerName, l: canonLang(job.langName) || job.langName, n: nv ? nv.base : 0, name: f.name };
            counts[product]++;
          }
        } catch { counts.errors++; }
      });
    }
    // Keep the old index if Drive could not be read at all this time
    if (!counts.AT && !counts.MT && index && Object.keys(index.files || {}).length) return index;
    index = { builtAt: new Date().toISOString(), files, counts };
    reverse = null;
    try { atomicWriteJson(INDEX_PATH, index); } catch {}
    return index;
  })().finally(() => { building = null; });
  return building;
}

function driveFileOrigin(fileId) {
  const f = load().files[String(fileId || '').trim()];
  return f ? { product: f.p, offer: f.o, lang: f.l, num: f.n, name: f.name, fileId: String(fileId) } : null;
}

// Meta video id / image hash → Drive file (from the upload memory), refreshed every minute
function reverseMaps() {
  if (reverse && Date.now() - reverse.at < 60000) return reverse;
  const video = new Map();
  const image = new Map();
  const assets = listCachedAssets();
  for (const a of assets) {
    if (a.kind === 'vid' && a.videoId) { const o = driveFileOrigin(a.fileId); if (o) video.set(String(a.videoId), o); }
    if (a.kind === 'img' && a.imageHash) { const o = driveFileOrigin(a.fileId); if (o) image.set(String(a.imageHash), o); }
  }
  // Top Ads copies: "<srcAccount>:<srcVideoId>" → new video in another account inherits the source's origin
  for (let pass = 0; pass < 3; pass++) {
    for (const a of assets) {
      if (a.kind === 'xvid' && a.videoId && !video.has(String(a.videoId))) {
        const src = String(a.fileId || '').split(':').pop();
        if (video.has(src)) video.set(String(a.videoId), video.get(src));
      }
      if (a.kind === 'ximg' && a.imageHash && !image.has(String(a.imageHash))) {
        const src = String(a.fileId || '').split(':').pop();
        if (image.has(src)) image.set(String(a.imageHash), image.get(src));
      }
    }
  }
  reverse = { at: Date.now(), video, image };
  return reverse;
}

/** Drive origin of an ad's creative ({ product, offer, lang, num } or null). */
function creativeOrigin({ videoId = '', imageHash = '' } = {}) {
  const r = reverseMaps();
  return (videoId && r.video.get(String(videoId))) || (imageHash && r.image.get(String(imageHash))) || null;
}

function driveIndexStatus() {
  const ix = load();
  const r = reverseMaps();
  return {
    builtAt: ix.builtAt || '',
    building: !!building,
    files: Object.keys(ix.files || {}).length,
    counts: ix.counts || {},
    linkedVideos: r.video.size,
    linkedImages: r.image.size
  };
}

let timer = null;
function startDriveIndexScheduler() {
  const due = () => { const b = Date.parse(load().builtAt || 0) || 0; return Date.now() - b > REBUILD_EVERY_MS; };
  setTimeout(() => { if (due()) rebuildDriveIndex().catch(() => {}); }, 20000);
  if (timer) clearInterval(timer);
  timer = setInterval(() => { if (due()) rebuildDriveIndex().catch(() => {}); }, 3600 * 1000);
}

module.exports = { rebuildDriveIndex, driveFileOrigin, creativeOrigin, driveIndexStatus, startDriveIndexScheduler };
