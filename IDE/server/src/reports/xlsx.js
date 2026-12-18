'use strict';
// Excel workbooks (.xlsx, Office Open XML SpreadsheetML) written without other packages: the XML parts in a zip made
// here (deflate from zlib, CRC-32). Excel, LibreOffice and WPS open them.
// build([{ name, columns: [{ label, format, width }], rows: [[value]], styles?: [[style]], freeze? }]) -> Buffer
// Cell styles: 'head', 'group', 'total'; formats: number, money, percent, date, datetime (else text or general).
const zlib = require('zlib');

// ---- zip ----
const CRC = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; }
  return t;
})();
function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function dosTime(d) {
  return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2), date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() };
}
// files: [{ name, data: Buffer|string }] -> zip Buffer (deflated entries)
function zip(files) {
  const parts = []; const central = []; let offset = 0;
  const { time, date } = dosTime(new Date());
  for (const f of files) {
    const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(String(f.data), 'utf8');
    const comp = zlib.deflateRawSync(data, { level: 6 });
    const name = Buffer.from(f.name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt16LE(time, 10); local.writeUInt16LE(date, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8); cen.writeUInt16LE(8, 10);
    cen.writeUInt16LE(time, 12); cen.writeUInt16LE(date, 14); cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(comp.length, 20); cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(name.length, 28); cen.writeUInt32LE(offset, 42);
    parts.push(local, name, comp);
    central.push(cen, name);
    offset += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat(parts.concat([cd, end]));
}

// ---- workbook ----
const xmlEsc = (s) => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function colName(i) { let s = ''; i += 1; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }
// Sheet names: at most 31 characters, none of []:*?/\ and unique in the workbook.
function sheetNames(sheets) {
  const used = new Set();
  return sheets.map((s, i) => {
    let base = String(s.name || 'Sheet' + (i + 1)).replace(/[[\]:*?/\\]/g, ' ').trim().slice(0, 31) || 'Sheet' + (i + 1);
    let n = base; let k = 2;
    while (used.has(n.toLowerCase())) { const suf = ' (' + k++ + ')'; n = base.slice(0, 31 - suf.length) + suf; }
    used.add(n.toLowerCase());
    return n;
  });
}

// Style index: font (0 normal, 1 bold, 2 bold white) x fill (0 none, 2 header blue, 3 group, 4 total) x number format.
const NUMFMT = { number: 3, money: 4, percent: 10, date: 164, datetime: 165, general: 0, text: 49 };
const KINDS = ['', 'head', 'group', 'total'];
const FORMATS = ['general', 'number', 'money', 'percent', 'date', 'datetime', 'text'];
function styleIndex(kind, format) { return KINDS.indexOf(kind || '') * FORMATS.length + Math.max(0, FORMATS.indexOf(format || 'general')); }
function stylesXml() {
  const xfs = [];
  KINDS.forEach((k) => FORMATS.forEach((f) => {
    const font = k === 'head' ? 2 : k ? 1 : 0;
    const fill = k === 'head' ? 2 : k === 'group' ? 3 : k === 'total' ? 4 : 0;
    const border = k === 'total' ? 1 : 0;
    xfs.push('<xf numFmtId="' + NUMFMT[f] + '" fontId="' + font + '" fillId="' + fill + '" borderId="' + border + '" xfId="0"' + (NUMFMT[f] ? ' applyNumberFormat="1"' : '') + (font ? ' applyFont="1"' : '') + (fill ? ' applyFill="1"' : '') + (border ? ' applyBorder="1"' : '') + '/>');
  }));
  const fill = (rgb) => '<fill><patternFill patternType="solid"><fgColor rgb="FF' + rgb + '"/><bgColor indexed="64"/></patternFill></fill>';
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/><numFmt numFmtId="165" formatCode="yyyy-mm-dd hh:mm:ss"/></numFmts>' +
    '<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>' +
    '<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' + fill('0B3D91') + fill('DFE8F7') + fill('EEF3FB') + '</fills>' +
    '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top style="medium"><color rgb="FF0B3D91"/></top><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="' + xfs.length + '">' + xfs.join('') + '</cellXfs>' +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
}

// Excel serial date (days since 1899-12-30) of a date or date-time value, or null. BizDB DATE values arrive as UTC
// midnight (the pool's timezone is Z), so a date keeps its UTC day; a date-time with a zone is shown in local time.
function serialOf(v, format) {
  if (v instanceof Date) {
    if (isNaN(v.getTime())) return null;
    return (format === 'date' ? Math.floor(v.getTime() / 86400000) * 86400000 : v.getTime() - v.getTimezoneOffset() * 60000) / 86400000 + 25569;
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(String(v));
  if (!m) return null;
  if (m[7]) return serialOf(new Date(String(v)), format === 'date' ? 'local-date' : format);
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) / 86400000 + 25569;
}

function cellXml(ref, v, kind, format) {
  if (v === null || v === undefined || v === '') return kind ? '<c r="' + ref + '" s="' + styleIndex(kind, 'general') + '"/>' : '';
  if ((format === 'date' || format === 'datetime') && serialOf(v, format) !== null) return '<c r="' + ref + '" s="' + styleIndex(kind, format) + '"><v>' + serialOf(v, format) + '</v></c>';
  const numeric = typeof v === 'number' || (typeof v !== 'boolean' && format && ['number', 'money', 'percent'].indexOf(format) >= 0 && String(v).trim() !== '' && isFinite(Number(v)));
  if (numeric && isFinite(Number(v))) return '<c r="' + ref + '" s="' + styleIndex(kind, ['number', 'money', 'percent'].indexOf(format) >= 0 ? format : 'general') + '"><v>' + Number(v) + '</v></c>';
  if (typeof v === 'boolean') return '<c r="' + ref + '" s="' + styleIndex(kind, 'general') + '" t="b"><v>' + (v ? 1 : 0) + '</v></c>';
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return '<c r="' + ref + '" s="' + styleIndex(kind, 'general') + '" t="inlineStr"><is><t xml:space="preserve">' + xmlEsc(s.slice(0, 32767)) + '</t></is></c>';
}

function sheetXml(sheet) {
  const cols = sheet.columns || [];
  const rows = sheet.rows || [];
  const widths = cols.map((c, i) => c.width || Math.min(60, Math.max(8, String(c.label || '').length + 2, ...rows.slice(0, 200).map((r) => String(r[i] === null || r[i] === undefined ? '' : r[i]).length + 2))));
  let x = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">';
  if (sheet.freeze !== false && cols.length) x += '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>';
  if (widths.length) x += '<cols>' + widths.map((w, i) => '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>').join('') + '</cols>';
  x += '<sheetData>';
  let rn = 1;
  if (cols.length) { x += '<row r="1">' + cols.map((c, i) => cellXml(colName(i) + '1', c.label, 'head', 'text')).join('') + '</row>'; rn = 2; }
  rows.forEach((r, ri) => {
    const st = sheet.styles ? sheet.styles[ri] : null;
    x += '<row r="' + rn + '">' + r.map((v, i) => cellXml(colName(i) + rn, v, st || '', cols[i] ? cols[i].format : undefined)).join('') + '</row>';
    rn++;
  });
  x += '</sheetData>';
  if (cols.length && rows.length && sheet.autoFilter !== false) x += '<autoFilter ref="A1:' + colName(cols.length - 1) + (rows.length + 1) + '"/>';
  return x + '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>';
}

function build(sheets, meta) {
  if (!sheets || !sheets.length) sheets = [{ name: 'Sheet1', columns: [], rows: [] }];
  const names = sheetNames(sheets);
  const m = meta || {};
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const files = [
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      sheets.map((s, i) => '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join('') +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>' },
    { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>' },
    { name: 'docProps/core.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>' + xmlEsc(m.title || '') + '</dc:title><dc:creator>' + xmlEsc(m.creator || 'Eagle IIMS') + '</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">' + now + '</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">' + now + '</dcterms:modified></cp:coreProperties>' },
    { name: 'docProps/app.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Eagle IIMS</Application></Properties>' },
    { name: 'xl/workbook.xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>' +
      names.map((n, i) => '<sheet name="' + xmlEsc(n) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join('') + '</sheets>' +
      (sheets.some((s) => s.columns && s.columns.length && s.rows && s.rows.length && s.autoFilter !== false) ? '<definedNames>' + sheets.map((s, i) => s.columns && s.columns.length && s.rows && s.rows.length && s.autoFilter !== false ? '<definedName name="_xlnm._FilterDatabase" localSheetId="' + i + '" hidden="1">\'' + xmlEsc(names[i].replace(/'/g, "''")) + '\'!$A$1:$' + colName(s.columns.length - 1) + '$' + (s.rows.length + 1) + '</definedName>' : '').join('') + '</definedNames>' : '') +
      '</workbook>' },
    { name: 'xl/_rels/workbook.xml.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheets.map((s, i) => '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>').join('') +
      '<Relationship Id="rId' + (sheets.length + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' },
    { name: 'xl/styles.xml', data: stylesXml() }
  ];
  sheets.forEach((s, i) => files.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', data: sheetXml(s) }));
  return zip(files);
}

const MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
module.exports = { build, zip, crc32, colName, serialOf, MIME };
