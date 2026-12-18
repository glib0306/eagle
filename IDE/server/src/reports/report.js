'use strict';
// Reports on the server: the same query, grouping, totals and pivot as the Report Designer and the App Runtime
// (shared/web/report.ts and pivot.ts), made into an Excel workbook or a CSV file. Used by the export routes and by
// scheduled reports (reports/schedules.js), which run without a browser.
const appdata = require('../resources/appdata');
const xlsx = require('./xlsx');

const FNS = ['sum', 'count', 'avg', 'min', 'max'];

function paramValue(content, pv, name) {
  const p0 = (content.params || []).find((x) => x.name === name);
  return pv && pv[name] !== undefined ? String(pv[name]) : p0 ? String(p0.default === undefined || p0.default === null ? '' : p0.default) : '';
}
function subst(content, title, pv, t, rows) {
  return String(t || '').replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, k) => (k === 'date' ? new Date().toISOString().slice(0, 10) : k === 'time' ? new Date().toTimeString().slice(0, 8)
    : k === 'rows' ? String(rows === undefined ? '' : rows) : k === 'title' ? content.title || title : paramValue(content, pv, k)));
}
const isSummary = (content) => { const s = content.source || {}; return (s.groupBy || []).length > 0 || (s.aggregates || []).length > 0; };

function reportQuery(content, title, pv) {
  const src = content.source || {};
  if (!src.table) return null;
  const summary = isSummary(content);
  const filters = (src.filters || []).filter((f) => f && f.column).map((f) => {
    const v = subst(content, title, pv, f.value);
    return { column: f.column, op: f.op, value: f.op === 'like' ? '%' + v + '%' : f.op === 'in' ? v.split(',').map((x) => x.trim()) : v };
  });
  return { table: src.table, fields: summary ? src.groupBy : src.fields, groupBy: src.groupBy || [], aggregates: src.aggregates || [], filters, orderBy: src.orderBy || undefined, desc: !!src.desc, limit: src.limit || 1000 };
}

function columnsOf(content, fields) {
  return content.columns && content.columns.length ? content.columns : fields.map((f) => ({ field: f, label: f }));
}

// Display text of a value for keys (group and pivot headings), like fmtValue in the browser.
function keyText(v) {
  if (v === null || v === undefined || v === '') return '';
  if (v instanceof Date) return v.toISOString().slice(0, 19).replace('T', ' ');
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

// Pivot (cross tab) of the report rows: rows x columns of one value, summed / counted / averaged / min / max.
// content.pivot = { rows: field, cols: field ('' = one column), value: field ('' = count rows), fn, totals }
function pivotOf(content, data) {
  const p = content.pivot || {};
  if (!p.rows) return null;
  const fn = FNS.indexOf(p.fn) >= 0 ? p.fn : 'sum';
  const valueOf = (r) => (p.value ? Number(r[p.value]) : 1);
  const acc = () => ({ n: 0, sum: 0, min: null, max: null });
  const add = (a, r) => {
    if (fn !== 'count' && p.value && (r[p.value] === null || r[p.value] === undefined || r[p.value] === '' || !isFinite(Number(r[p.value])))) return;
    const v = valueOf(r);
    a.n++; a.sum += v; a.min = a.min === null ? v : Math.min(a.min, v); a.max = a.max === null ? v : Math.max(a.max, v);
  };
  const out = (a) => (!a || !a.n ? null : fn === 'count' ? a.n : fn === 'sum' ? a.sum : fn === 'avg' ? a.sum / a.n : fn === 'min' ? a.min : a.max);
  const rowKeys = []; const colKeys = []; const cells = {}; const rowT = {}; const colT = {}; const all = acc();
  (data || []).forEach((r) => {
    const rk = keyText(r[p.rows]); const ck = p.cols ? keyText(r[p.cols]) : '';
    if (!(rk in rowT)) { rowKeys.push(rk); rowT[rk] = acc(); }
    if (!(ck in colT)) { colKeys.push(ck); colT[ck] = acc(); }
    const id = rk + '\u0000' + ck;
    if (!cells[id]) cells[id] = acc();
    add(cells[id], r); add(rowT[rk], r); add(colT[ck], r); add(all, r);
  });
  const sortKeys = (ks) => ks.slice().sort((a, b) => (isFinite(Number(a)) && isFinite(Number(b)) && a !== '' && b !== '' ? Number(a) - Number(b) : a.localeCompare(b)));
  const rk = sortKeys(rowKeys); const ck = sortKeys(colKeys);
  return {
    rowField: p.rows, colField: p.cols || '', valueField: p.value || '', fn, totals: p.totals !== false,
    rowKeys: rk, colKeys: ck,
    cell: (r, c) => out(cells[r + '\u0000' + c]), rowTotal: (r) => out(rowT[r]), colTotal: (c) => out(colT[c]), grand: out(all)
  };
}
function pivotLabel(pv) { return pv.fn + ' of ' + (pv.valueField || 'rows'); }

// The workbook sheets of a report: the report table (with group headings, subtotals and the total row) and the pivot.
function sheetsOf(content, title, data, fields) {
  const columns = columnsOf(content, fields);
  const totals = content.totals || [];
  const group = content.group || {};
  const rows = []; const styles = [];
  const line = (r) => columns.map((c) => (r[c.field] === undefined ? null : r[c.field]));
  const sum = (rs, c) => rs.reduce((s, r) => s + (Number(r[c.field]) || 0), 0);
  const totalLine = (rs, label) => columns.map((c, i) => (totals.indexOf(c.field) >= 0 ? sum(rs, c) : i === 0 ? label : null));
  if (group.field) {
    const keys = []; const by = {};
    (data || []).forEach((r) => { const k = keyText(r[group.field]); if (!by[k]) { by[k] = []; keys.push(k); } by[k].push(r); });
    keys.forEach((k) => {
      rows.push([group.field + ': ' + k + ' (' + by[k].length + ')'].concat(columns.slice(1).map(() => null))); styles.push('group');
      by[k].forEach((r) => { rows.push(line(r)); styles.push(null); });
      if (group.subtotals !== false && totals.length) { rows.push(totalLine(by[k], 'Subtotal')); styles.push('total'); }
    });
  } else (data || []).forEach((r) => { rows.push(line(r)); styles.push(null); });
  if (totals.length) { rows.push(totalLine(data || [], 'Total')); styles.push('total'); }
  const sheets = [{ name: content.title || title || 'Report', columns: columns.map((c) => ({ label: c.label || c.field, format: c.format })), rows, styles }];
  const pv = pivotOf(content, data);
  if (pv) {
    const valFmt = (columns.find((c) => c.field === pv.valueField) || {}).format;
    const fmt = pv.fn === 'count' ? 'number' : valFmt === 'money' || valFmt === 'percent' ? valFmt : 'number';
    const head = [{ label: pv.rowField + (pv.colField ? ' / ' + pv.colField : '') }].concat(pv.colKeys.map((k) => ({ label: pv.colField ? k || '(empty)' : pivotLabel(pv), format: fmt })));
    if (pv.totals && pv.colField) head.push({ label: 'Total', format: fmt });
    const prow = []; const pst = [];
    pv.rowKeys.forEach((r) => { const l = [r || '(empty)'].concat(pv.colKeys.map((c) => pv.cell(r, c))); if (pv.totals && pv.colField) l.push(pv.rowTotal(r)); prow.push(l); pst.push(null); });
    if (pv.totals) { const l = ['Total'].concat(pv.colKeys.map((c) => pv.colTotal(c))); if (pv.colField) l.push(pv.grand); prow.push(l); pst.push('total'); }
    sheets.push({ name: 'Pivot', columns: head, rows: prow, styles: pst, autoFilter: false });
  }
  return sheets;
}

function csvOf(content, data, fields) {
  const columns = columnsOf(content, fields);
  const cell = (v) => { const s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  return '﻿' + [columns.map((c) => cell(c.label || c.field)).join(',')].concat((data || []).map((r) => columns.map((c) => cell(r[c.field])).join(','))).join('\r\n') + '\r\n';
}

function fileName(content, title, ext) {
  const base = String(content.title || title || 'report').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim().slice(0, 80) || 'report';
  const d = new Date(); const pad = (n) => String(n).padStart(2, '0');
  return base + ' ' + d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + pad(d.getMinutes()) + '.' + ext;
}

// Runs a report for a user (row access of that user) and makes the file. format: 'xlsx' | 'csv'.
async function exportReport(content, title, pv, format, rowUser) {
  const c = content || {};
  const spec = reportQuery(c, title, pv || {});
  if (!spec) throw Object.assign(new Error('The report has no data source table'), { status: 400 });
  const res = await appdata.query(spec, { rowUser });
  const fields = res.columns;
  if (format === 'csv') {
    const text = csvOf(c, res.items, fields);
    return { name: fileName(c, title, 'csv'), mime: 'text/csv', data: Buffer.from(text, 'utf8'), rows: res.items.length, more: res.more };
  }
  const buf = xlsx.build(sheetsOf(c, title, res.items, fields), { title: c.title || title, creator: rowUser || 'Eagle IIMS' });
  return { name: fileName(c, title, 'xlsx'), mime: xlsx.MIME, data: buf, rows: res.items.length, more: res.more };
}

module.exports = { reportQuery, pivotOf, sheetsOf, csvOf, exportReport, subst, FNS };
