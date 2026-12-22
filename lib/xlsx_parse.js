'use strict';

const zlib = require('zlib');

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)));
}

function readZipEntries(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    throw new Error('Invalid or empty Excel file buffer.');
  }
  // Locate End of Central Directory (EOCD) signature 0x06054b50
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('File is not a valid .xlsx (ZIP) archive.');
  }
  const cdCount = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const entries = new Map();
  let ptr = cdOffset;
  for (let i = 0; i < cdCount && ptr + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(ptr) !== 0x02014b50) break;
    const method = buf.readUInt16LE(ptr + 10);
    const compSize = buf.readUInt32LE(ptr + 20);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localHeaderOff = buf.readUInt32LE(ptr + 42);
    const fileName = buf.toString('utf8', ptr + 46, ptr + 46 + nameLen).replace(/\\/g, '/');
    ptr += 46 + nameLen + extraLen + commentLen;

    if (localHeaderOff + 30 > buf.length || buf.readUInt32LE(localHeaderOff) !== 0x04034b50) continue;
    const lNameLen = buf.readUInt16LE(localHeaderOff + 26);
    const lExtraLen = buf.readUInt16LE(localHeaderOff + 28);
    const dataStart = localHeaderOff + 30 + lNameLen + lExtraLen;
    const slice = buf.subarray(dataStart, dataStart + compSize);
    let data;
    if (method === 0) data = slice;
    else if (method === 8) data = zlib.inflateRawSync(slice);
    else continue;
    entries.set(fileName, data);
  }
  return entries;
}

function colLettersToIdx(letters) {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function parseXmlAttrs(attrStr) {
  const out = {};
  const re = /([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(attrStr))) {
    out[m[1]] = decodeXmlEntities(m[2]);
  }
  return out;
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  const list = [];
  const siRe = /<(?:\w+:)?si\b[^>]*>([\s\S]*?)<\/(?:\w+:)?si>/g;
  let m;
  while ((m = siRe.exec(xml))) {
    const inner = m[1];
    // Preserve multi-run <t> text inside <si> while skipping phonetic <rPh>
    const cleaned = inner.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, '');
    const parts = [];
    const tRe = /<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g;
    let tm;
    while ((tm = tRe.exec(cleaned))) {
      parts.push(decodeXmlEntities(tm[1]));
    }
    list.push(parts.join(''));
  }
  return list;
}

function parseWorksheetXml(xml, sharedStrings) {
  const rowsMap = new Map();
  let maxCol = 0;
  let maxRow = -1;

  const rowRe = /<(?:\w+:)?row\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?row>/g;
  let rm;
  let seqRow = 0;
  while ((rm = rowRe.exec(xml))) {
    const rowAttrs = parseXmlAttrs(rm[1]);
    const rIdx = rowAttrs.r ? Math.max(0, parseInt(rowAttrs.r, 10) - 1) : seqRow;
    seqRow = rIdx + 1;
    const rowBody = rm[2];
    const rowCells = rowsMap.get(rIdx) || [];

    const cellRe = /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g;
    let cm;
    let seqCol = 0;
    while ((cm = cellRe.exec(rowBody))) {
      const attrs = parseXmlAttrs(cm[1]);
      const inner = cm[2] || '';
      const refM = attrs.r ? String(attrs.r).match(/^([A-Z]+)(\d+)$/i) : null;
      const cIdx = refM ? colLettersToIdx(refM[1].toUpperCase()) : seqCol;
      seqCol = cIdx + 1;

      const t = attrs.t || '';
      let val = '';
      if (t === 'inlineStr') {
        const parts = [];
        const tRe = /<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g;
        let tm;
        while ((tm = tRe.exec(inner))) parts.push(decodeXmlEntities(tm[1]));
        val = parts.join('');
      } else {
        const vM = inner.match(/<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/);
        const fM = inner.match(/<(?:\w+:)?f\b[^>]*>([\s\S]*?)<\/(?:\w+:)?f>/);
        if (vM) {
          const rawV = decodeXmlEntities(vM[1]);
          if (t === 's') {
            const sIdx = parseInt(rawV, 10);
            val = (Number.isFinite(sIdx) && sIdx >= 0 && sIdx < sharedStrings.length) ? sharedStrings[sIdx] : rawV;
          } else if (t === 'b') {
            val = rawV === '1' ? 'TRUE' : 'FALSE';
          } else if (t === 'e') {
            val = '';
          } else if (t === 'str') {
            val = rawV;
          } else {
            // Numeric cell (keep high-precision integer strings intact, parse normal numbers)
            if (/^\d{13,}$/.test(rawV)) val = rawV;
            else {
              const num = Number(rawV);
              val = Number.isFinite(num) ? num : rawV;
            }
          }
        } else if (fM) {
          val = '=' + decodeXmlEntities(fM[1]);
        }
      }

      rowCells[cIdx] = val;
      if (cIdx > maxCol) maxCol = cIdx;
    }

    rowsMap.set(rIdx, rowCells);
    if (rIdx > maxRow) maxRow = rIdx;
  }

  if (maxRow < 0) return [];
  const out = [];
  for (let r = 0; r <= maxRow; r++) {
    const src = rowsMap.get(r) || [];
    const arr = new Array(maxCol + 1);
    for (let c = 0; c <= maxCol; c++) {
      arr[c] = src[c] === undefined ? '' : src[c];
    }
    out.push(arr);
  }
  return out;
}

function parseXlsxBuffer(buf) {
  const entries = readZipEntries(buf);
  const sstXml = entries.has('xl/sharedStrings.xml') ? entries.get('xl/sharedStrings.xml').toString('utf8') : '';
  const sharedStrings = parseSharedStrings(sstXml);

  const relsXml = entries.has('xl/_rels/workbook.xml.rels') ? entries.get('xl/_rels/workbook.xml.rels').toString('utf8') : '';
  const relMap = new Map();
  const relRe = /<Relationship\b([^>]*?)\/?>/g;
  let relM;
  while ((relM = relRe.exec(relsXml))) {
    const attrs = parseXmlAttrs(relM[1]);
    if (attrs.Id && attrs.Target) {
      const target = attrs.Target.replace(/^\/+/, '');
      relMap.set(attrs.Id, target.startsWith('xl/') ? target : `xl/${target}`);
    }
  }

  const wbXml = entries.has('xl/workbook.xml') ? entries.get('xl/workbook.xml').toString('utf8') : '';
  const sheets = [];
  const shRe = /<(?:\w+:)?sheet\b([^>]*?)\/?>/g;
  let shM;
  while ((shM = shRe.exec(wbXml))) {
    const attrs = parseXmlAttrs(shM[1]);
    const rId = attrs['r:id'] || attrs.id || '';
    const sheetPath = relMap.get(rId);
    if (!sheetPath || !entries.has(sheetPath)) continue;
    const sheetXml = entries.get(sheetPath).toString('utf8');
    const rows = parseWorksheetXml(sheetXml, sharedStrings);
    sheets.push({ name: attrs.name || `Sheet${sheets.length + 1}`, rows });
  }

  if (!sheets.length) {
    // Fallback if workbook.xml didn't map targets
    for (const [k, data] of entries.entries()) {
      if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(k)) {
        sheets.push({ name: k.split('/').pop().replace(/\.xml$/i, ''), rows: parseWorksheetXml(data.toString('utf8'), sharedStrings) });
      }
    }
  }

  return sheets;
}

module.exports = {
  parseXlsxBuffer
};
