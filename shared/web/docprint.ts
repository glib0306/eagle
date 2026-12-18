// Print layouts of documents (ERPNext print formats): one row of a data model table with its lines, printed as a page
// with a title, the header fields, a table per lines table, totals and a note. The layout is declared on the table in
// the data model (table.print); without one every document still prints with a layout made from its columns.
// The IDE's preview and the Eagle App Runtime use the same function, so a document prints the same everywhere.
import { fmtValue } from './form';

export interface PrintCol { name: string; type: string; label?: string; primary?: boolean; autoIncrement?: boolean; columnType?: string }
export interface PrintLines { table: string; column: string; label?: string; columns: PrintCol[]; rows: any[] }
export interface PrintLayout { title?: string; fields?: string[]; columns?: Record<string, string[]>; totals?: string[]; note?: string; size?: string }
export interface PrintInput {
  layout?: PrintLayout | null; table: string; tableLabel?: string; columns: PrintCol[]; row: any; lines: PrintLines[];
  totals?: string[]; state?: { label: string; locked?: boolean } | null; brand?: string; printedBy?: string; at?: Date;
}

export const PRINT_SIZES = ['A4', 'A5', 'Letter'];
const AUDIT = ['created_by', 'updated_by', 'created_at', 'updated_at'];
const NUM = ['int', 'bigint', 'decimal', 'float', 'double', 'smallint', 'tinyint', 'mediumint'];
const esc = (s: unknown) => String(s === null || s === undefined ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const titleOfCol = (c: PrintCol) => c.label || c.name.replace(/_/g, ' ').replace(/^./, (m) => m.toUpperCase());

function cell(c: PrintCol | undefined, v: any): string {
  if (v === null || v === undefined || v === '') return '';
  if (c && (c.type === 'date')) return String(v instanceof Date ? v.toISOString() : v).slice(0, 10);
  if (c && (c.type === 'datetime' || c.type === 'timestamp')) { const d = new Date(v); return isNaN(d.getTime()) ? String(v) : d.toLocaleString(); }
  if (c && c.type === 'decimal' && isFinite(Number(v))) {
    // The column's scale (decimal(12,2) prints 17.00), else the digits the value has.
    const m = /decimal\(\d+,(\d+)\)/.exec(c.columnType || ''); const t = String(v);
    const dp = m ? Number(m[1]) : t.indexOf('.') >= 0 ? t.length - t.indexOf('.') - 1 : 0; return Number(v).toLocaleString(undefined, { minimumFractionDigits: dp, maximumFractionDigits: dp }); }
  if (c && NUM.indexOf(c.type) >= 0 && isFinite(Number(v))) return Number(v).toLocaleString();
  return fmtValue(v);
}

// {column} in a title or note is replaced by the document's value.
export function fill(tpl: string, row: any, cols: PrintCol[]): string {
  return String(tpl || '').replace(/\{([a-z][a-z0-9_]*)\}/g, (m, n) => (row && Object.prototype.hasOwnProperty.call(row, n) ? cell(cols.find((c) => c.name === n), row[n]) : m));
}

// The layout used: the declared one with defaults for what it leaves out.
export function effectiveLayout(p: PrintInput): Required<PrintLayout> {
  const L = p.layout || {};
  const totals = L.totals || p.totals || [];
  const key = p.columns.filter((c) => c.primary);
  const fields = L.fields || p.columns.filter((c) => AUDIT.indexOf(c.name) < 0 && totals.indexOf(c.name) < 0 && !(c.primary && c.autoIncrement)).map((c) => c.name);
  const columns: Record<string, string[]> = {};
  p.lines.forEach((l) => { columns[l.table] = (L.columns && L.columns[l.table]) || l.columns.filter((c) => !c.primary && c.name !== l.column && AUDIT.indexOf(c.name) < 0).map((c) => c.name); });
  const name = key.length === 1 && !key[0].autoIncrement ? '{' + key[0].name + '}' : '';
  return { title: L.title || ((p.tableLabel || titleOfCol({ name: p.table, type: '' })) + (name ? ' ' + name : '')), fields, columns, totals, note: L.note || '', size: L.size || 'A4' };
}

export function documentHtml(p: PrintInput): string {
  const L = effectiveLayout(p);
  const col = (n: string) => p.columns.find((c) => c.name === n);
  const width = L.size === 'A5' ? '148mm' : L.size === 'Letter' ? '8.5in' : '210mm';
  const head = L.fields.filter((n) => col(n)).map((n) => '<div class="f"><span>' + esc(titleOfCol(col(n)!)) + '</span><b>' + esc(cell(col(n), p.row[n])) + '</b></div>').join('');
  const lines = p.lines.map((l) => {
    const cols = (L.columns[l.table] || []).map((n) => l.columns.find((c) => c.name === n)).filter(Boolean) as PrintCol[];
    const num = (c: PrintCol) => NUM.indexOf(c.type) >= 0;
    return '<h3>' + esc(l.label || titleOfCol({ name: l.table, type: '' })) + '</h3><table class="lines"><thead><tr><th class="n">#</th>' + cols.map((c) => '<th' + (num(c) ? ' class="num"' : '') + '>' + esc(titleOfCol(c)) + '</th>').join('') + '</tr></thead><tbody>' +
      (l.rows.length ? l.rows.map((r, i) => '<tr><td class="n">' + (i + 1) + '</td>' + cols.map((c) => '<td' + (num(c) ? ' class="num"' : '') + '>' + esc(cell(c, r[c.name])) + '</td>').join('') + '</tr>').join('') : '<tr><td colspan="' + (cols.length + 1) + '" class="none">No lines</td></tr>') + '</tbody></table>';
  }).join('');
  const totals = L.totals.filter((n) => col(n)).map((n) => '<tr><td>' + esc(titleOfCol(col(n)!)) + '</td><td class="num">' + esc(cell(col(n), p.row[n])) + '</td></tr>').join('');
  const at = p.at || new Date();
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + esc(fill(L.title, p.row, p.columns)) + '</title><style>' +
    '@page{size:' + (L.size === 'Letter' ? 'letter' : L.size) + ';margin:14mm}*{box-sizing:border-box}body{font:12px/1.45 "Segoe UI",Arial,sans-serif;color:#111;margin:0}' +
    '.doc{max-width:' + width + ';margin:0 auto;padding:10mm 0}header{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:2px solid #222;padding-bottom:8px;margin-bottom:14px}' +
    '.brand{font-size:15px;font-weight:600}h1{font-size:20px;margin:0;text-align:right}.state{display:inline-block;margin-top:4px;padding:1px 8px;border:1px solid #888;border-radius:10px;font-size:11px}.state.locked{border-color:#222;font-weight:600}' +
    '.head{display:grid;grid-template-columns:1fr 1fr;gap:6px 24px;margin-bottom:12px}.f{display:flex;gap:8px;border-bottom:1px dotted #bbb;padding:2px 0}.f span{color:#555;min-width:38%}.f b{font-weight:600}' +
    'h3{font-size:13px;margin:14px 0 4px}table.lines{width:100%;border-collapse:collapse}table.lines th,table.lines td{border:1px solid #999;padding:3px 6px;text-align:left}table.lines th{background:#eee}' +
    '.num{text-align:right!important}.n{width:28px;text-align:right!important;color:#555}.none{text-align:center!important;color:#777}' +
    'table.totals{margin:10px 0 0 auto;border-collapse:collapse;min-width:40%}table.totals td{padding:3px 6px;border-bottom:1px solid #ccc}table.totals tr:last-child td{font-weight:700;border-bottom:2px solid #222}' +
    '.note{margin-top:16px;white-space:pre-wrap}footer{margin-top:22px;color:#666;font-size:10px;border-top:1px solid #ccc;padding-top:4px}' +
    '</style></head><body><div class="doc"><header><div class="brand">' + esc(p.brand || '') + '</div><div><h1>' + esc(fill(L.title, p.row, p.columns)) + '</h1>' +
    (p.state ? '<div style="text-align:right"><span class="state' + (p.state.locked ? ' locked' : '') + '">' + esc(p.state.label) + '</span></div>' : '') + '</div></header>' +
    '<section class="head">' + head + '</section>' + lines + (totals ? '<table class="totals">' + totals + '</table>' : '') +
    (L.note ? '<div class="note">' + esc(fill(L.note, p.row, p.columns)) + '</div>' : '') +
    '<footer>Printed ' + esc(at.toLocaleString()) + (p.printedBy ? ' by ' + esc(p.printedBy) : '') + '</footer></div></body></html>';
}
