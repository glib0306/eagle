'use strict';
// The text of a document, for search and preview (SRS DOC-001 indexing): plain text files as they are; Office Open
// XML (docx, xlsx, pptx) and OpenDocument (odt, ods, odp) from their XML parts; PDF from its text drawing commands
// (FlateDecode streams; best effort: text drawn with embedded CID fonts cannot be read without the font's tables).
// Everything runs locally with zlib; nothing is sent anywhere.
const zlib = require('zlib');

const MAX = 200000;

// Entries of a zip file: { name: Buffer } (stored or deflated).
function unzip(buf, want) {
  const out = {};
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) return out;
  const n = buf.readUInt16LE(e + 10);
  let p = buf.readUInt32LE(e + 16);
  for (let i = 0; i < n && p + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10); const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28); const xlen = buf.readUInt16LE(p + 30); const clen = buf.readUInt16LE(p + 32); const off = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nlen).toString('utf8');
    p += 46 + nlen + xlen + clen;
    if (want && !want(name)) continue;
    try {
      const start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
      const raw = buf.slice(start, start + csize);
      out[name] = method === 8 ? zlib.inflateRawSync(raw) : method === 0 ? raw : null;
    } catch (x) { /* a damaged entry is left out */ }
  }
  return out;
}

const entities = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (m, d) => String.fromCharCode(Number(d))).replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCharCode(parseInt(h, 16))).replace(/&amp;/g, '&');
// Text of an XML part: paragraph and cell ends become line breaks, tags are dropped.
function xmlText(xml, breaks) {
  let s = String(xml);
  s = s.replace(new RegExp('</(' + breaks.join('|') + ')>', 'g'), '\n').replace(/<(w:tab|text:tab)\/>/g, '\t').replace(/<(w:br|text:line-break)\/>/g, '\n');
  return entities(s.replace(/<[^>]+>/g, '')).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function office(buf, name) {
  const ext = (/\.([a-z0-9]+)$/i.exec(name || '') || [])[1] ? (/\.([a-z0-9]+)$/i.exec(name)[1]).toLowerCase() : '';
  const parts = unzip(buf, (n) => /^word\/(document|header\d*|footer\d*)\.xml$|^xl\/sharedStrings\.xml$|^xl\/worksheets\/sheet\d+\.xml$|^ppt\/slides\/slide\d+\.xml$|^content\.xml$/.test(n));
  const names = Object.keys(parts).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (!names.length) return null;
  const texts = [];
  names.forEach((n) => {
    const x = parts[n] ? parts[n].toString('utf8') : '';
    if (/^word\//.test(n)) texts.push(xmlText(x, ['w:p']));
    else if (n === 'xl/sharedStrings.xml') texts.push(xmlText(x, ['si']));
    else if (/^xl\/worksheets\//.test(n)) { const inl = (x.match(/<is>[\s\S]*?<\/is>/g) || []).map((s) => xmlText(s, [])); if (inl.length) texts.push(inl.join('\n')); }
    else if (/^ppt\/slides\//.test(n)) texts.push(xmlText(x, ['a:p']));
    else if (n === 'content.xml') texts.push(xmlText(x, ['text:p', 'text:h', 'table:table-cell']));
  });
  void ext;
  return texts.filter(Boolean).join('\n\n');
}

// PDF: the strings of Tj / TJ / ' / " operators in each content stream (inflated when FlateDecode).
function pdfString(s) {
  let out = ''; let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') {
      const nx = s[i + 1];
      const map = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\' };
      if (map[nx] !== undefined) { out += map[nx]; i += 2; continue; }
      const oct = /^[0-7]{1,3}/.exec(s.slice(i + 1));
      if (oct) { out += String.fromCharCode(parseInt(oct[0], 8)); i += 1 + oct[0].length; continue; }
      i += 2; continue;
    }
    out += c; i++;
  }
  return out;
}
function pdfStreamText(content) {
  const lines = [];
  let cur = '';
  // ( ... ) strings with nesting, [ ... ] TJ arrays, and the operators that end a line.
  const re = /\((?:\\.|[^\\()]|\((?:\\.|[^\\()])*\))*\)|\[(?:[^\]\\]|\\.)*\]\s*TJ|T\*|Td|TD|ET|'|"/g;
  let m;
  while ((m = re.exec(content)) !== null) {
    const t = m[0];
    if (t[0] === '(') { const after = content.slice(re.lastIndex, re.lastIndex + 4); if (/^\s*(Tj|'|")/.test(after)) cur += pdfString(t.slice(1, -1)); }
    else if (t[0] === '[') { const parts = t.match(/\((?:\\.|[^\\()])*\)|-?\d+(\.\d+)?/g) || []; parts.forEach((p) => { if (p[0] === '(') cur += pdfString(p.slice(1, -1)); else if (Number(p) < -180) cur += ' '; }); }
    else { if (cur.trim()) lines.push(cur); cur = ''; }
  }
  if (cur.trim()) lines.push(cur);
  return lines.join('\n');
}
function pdf(buf) {
  const s = buf.toString('latin1');
  if (s.slice(0, 5) !== '%PDF-') return null;
  const texts = [];
  const re = /<<([\s\S]*?)>>\s*stream\r?\n/g;
  let m;
  while ((m = re.exec(s)) !== null && texts.join('').length < MAX) {
    const dict = m[1]; const start = re.lastIndex;
    const end = s.indexOf('endstream', start);
    if (end < 0) break;
    if (/\/Subtype\s*\/Image|\/Type\s*\/XObject/.test(dict) && !/\/Form/.test(dict)) continue;
    let data = buf.slice(start, end);
    if (/\/FlateDecode/.test(dict)) { try { data = zlib.inflateSync(data); } catch (e) { try { data = zlib.inflateSync(data.slice(0, data.length - 1)); } catch (x) { continue; } } }
    else if (/\/Filter/.test(dict)) continue;
    const text = pdfStreamText(data.toString('latin1'));
    if (text.trim()) texts.push(text);
  }
  const all = texts.join('\n');
  // Text drawn with font tables we cannot read comes out as control characters: keep only readable text.
  const printable = all.replace(/[^\x20-\x7e -￿\n\t]/g, '');
  return printable.length >= all.length * 0.8 ? printable : printable.replace(/[^\x20-\x7e\n]/g, '');
}

function extract(buf, mime, name) {
  try {
    if (!buf || !buf.length) return null;
    const m = String(mime || '');
    let t = null;
    if (/^text\/|\/json$|\/xml$|\+xml$/.test(m)) t = buf.toString('utf8');
    else if (/officedocument|opendocument/.test(m) || /\.(docx|xlsx|pptx|odt|ods|odp)$/i.test(name || '')) t = office(buf, name);
    else if (m === 'application/pdf' || /\.pdf$/i.test(name || '')) t = pdf(buf);
    if (t === null || t === undefined) return null;
    t = String(t).replace(/\u0000/g, '').trim();
    return t ? t.slice(0, MAX) : null;
  } catch (e) { return null; }
}

module.exports = { extract, unzip, MAX };
