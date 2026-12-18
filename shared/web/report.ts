// Reports as designed in the IDE's Report Designer: the query a report runs and the printable HTML it produces.
// The IDE's preview / PDF and the Eagle App Runtime use the same functions, so a report prints the same everywhere.
import { chartSvg } from './charts';
import { fmtValue } from './form';
import { pivotOf, pivotLabel } from './pivot';

export interface RCol { field: string; label: string; format?: string; align?: string }
export interface Filter { column: string; op: string; value: string }
export interface Param { name: string; label: string; type: string; default: string }
export interface Bands { pageHeader: { visible: boolean; text: string }; reportHeader: { visible: boolean; lines: string[] }; detail: { striped: boolean }; reportFooter: { visible: boolean; lines: string[]; showTotals: boolean; showChart: boolean }; pageFooter: { visible: boolean; text: string; pageNumbers: boolean } }
export type BandId = keyof Bands;

export const SIZES = ['A4', 'A3', 'A5', 'Letter', 'Legal'];
export const PAGE_W: Record<string, number> = { A4: 794, A3: 1123, A5: 559, Letter: 816, Legal: 816 };

const esc = (s: unknown) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function fmt(v: any, f?: string) {
  if (v === null || v === undefined) return '';
  if (f === 'number' && v !== '') return Number(v).toLocaleString();
  if (f === 'money' && v !== '') return Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (f === 'percent' && v !== '') return (Number(v) * 100).toFixed(1) + '%';
  if (f === 'date' && v) return String(v).slice(0, 10);
  if (f === 'datetime' && v) return new Date(v).toLocaleString();
  return fmtValue(v);
}

// Bands with defaults filled in (older reports have none).
export function bandsOf(content: any): Bands {
  const b = content.bands || {};
  return {
    pageHeader: Object.assign({ visible: false, text: '' }, b.pageHeader),
    reportHeader: Object.assign({ visible: true, lines: [] }, b.reportHeader),
    detail: Object.assign({ striped: true }, b.detail),
    reportFooter: Object.assign({ visible: true, lines: [], showTotals: true, showChart: !!(content.chart && content.chart.type && content.chart.type !== 'none') }, b.reportFooter),
    pageFooter: Object.assign({ visible: !!content.footer, text: content.footer || '', pageNumbers: false }, b.pageFooter)
  };
}

export const isSummary = (content: any) => { const src = content.source || {}; return (src.groupBy || []).length > 0 || (src.aggregates || []).length > 0; };

// Parameter values: the values entered, else the defaults.
export function paramValue(content: any, pv: Record<string, string>, name: string): string {
  const p0 = ((content.params || []) as Param[]).find((x) => x.name === name);
  return pv[name] !== undefined ? pv[name] : p0 ? p0.default : '';
}

// {{date}}, {{time}}, {{rows}}, {{title}} and {{parameter}} in filters, header and footer lines.
export function subst(content: any, title: string, pv: Record<string, string>, t: string, rows?: number): string {
  return String(t || '').replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, k) => (k === 'date' ? new Date().toLocaleDateString() : k === 'time' ? new Date().toLocaleTimeString() : k === 'rows' ? String(rows === undefined ? '' : rows) : k === 'title' ? content.title || title : paramValue(content, pv, k)));
}

// The query of the report (Eagle Engine /data/query form), or null when no table is chosen.
export function reportQuery(content: any, title: string, pv: Record<string, string>): any | null {
  const src = content.source || {};
  if (!src.table) return null;
  const summary = isSummary(content);
  const filters = (src.filters || []).filter((f: Filter) => f.column).map((f: Filter) => { const v = subst(content, title, pv, f.value); return { column: f.column, op: f.op, value: f.op === 'like' ? '%' + v + '%' : f.op === 'in' ? v.split(',').map((x) => x.trim()) : v }; });
  return { table: src.table, fields: summary ? src.groupBy : src.fields, groupBy: src.groupBy || [], aggregates: src.aggregates || [], filters, orderBy: src.orderBy || undefined, desc: !!src.desc, limit: src.limit || 1000 };
}

// Field names the data source returns (cols: the table's columns, for detail reports without chosen fields).
export function availableFields(content: any, cols: { name: string }[]): string[] {
  const src = content.source || {};
  return isSummary(content) ? (src.groupBy || []).concat((src.aggregates || []).map((a: any) => a.as || a.fn + '_' + (a.column === '*' ? 'all' : a.column))) : (src.fields && src.fields.length ? src.fields : cols.map((c) => c.name));
}

export function reportColumns(content: any, cols: { name: string }[]): RCol[] {
  return content.columns && content.columns.length ? content.columns : availableFields(content, cols).map((f: string) => ({ field: f, label: f }));
}

export function chartDataOf(content: any, data: any[] | null) {
  const chart = content.chart || { type: 'none' };
  return data && chart.type !== 'none' && chart.x && chart.y ? data.map((r) => ({ label: fmtValue(r[chart.x]), value: Number(r[chart.y]) || 0 })) : [];
}

// The printable report. light: for PDF (no page margin, page header / footer drawn by the printer).
export function reportHtml(res: { code: string; name: string; domain: string }, content: any, data: any[] | null, pv: Record<string, string>, cols: { name: string }[], light: boolean, brand?: string): string {
  const src = content.source || {};
  const params: Param[] = content.params || [];
  const bands = bandsOf(content);
  const page = Object.assign({ size: 'A4' }, content.page);
  const group = content.group || { field: '', subtotals: true };
  const columns = reportColumns(content, cols);
  const totals: string[] = content.totals || [];
  const chart = content.chart || { type: 'none' };
  const chartData = chartDataOf(content, data);
  const sub = (t: string, rows?: number) => subst(content, res.name, pv, t, rows);
  const rows = (data || []).slice();
  const al = (c: RCol) => ' style="text-align:' + (c.align || 'left') + '"';
  const sum = (rs: any[], c: RCol) => fmt(rs.reduce((s, r) => s + (Number(r[c.field]) || 0), 0), c.format);
  const totalRow = (rs: any[], label: string, cls: string) => '<tr class="' + cls + '">' + columns.map((c, i) => '<td' + al(c) + '>' + (totals.indexOf(c.field) >= 0 ? esc(sum(rs, c)) : i === 0 ? esc(label) : '') + '</td>').join('') + '</tr>';
  const rowHtml = (r: any) => '<tr>' + columns.map((c) => '<td' + al(c) + '>' + esc(fmt(r[c.field], c.format)) + '</td>').join('') + '</tr>';
  let body = '';
  if (group.field) {
    // Group header, its rows and (optionally) a subtotal row per distinct value, in first-seen order.
    const keys: string[] = []; const by: Record<string, any[]> = {};
    rows.forEach((r) => { const k = fmtValue(r[group.field]); if (!by[k]) { by[k] = []; keys.push(k); } by[k].push(r); });
    keys.forEach((k) => { body += '<tr class="grp"><td colspan="' + columns.length + '">' + esc(group.field + ': ' + k) + ' (' + by[k].length + ')</td></tr>' + by[k].map(rowHtml).join('') + (group.subtotals && totals.length ? totalRow(by[k], 'Subtotal', 'sub') : ''); });
  } else body = rows.map(rowHtml).join('');
  // Pivot table: rows x columns of one value (content.pivot); with "only" it replaces the detail table.
  const pt = pivotOf(content, data);
  let pivot = '';
  if (pt) {
    const vf = (columns.find((c) => c.field === pt.valueField) || {} as RCol).format;
    const pf = (v: number | null) => (v === null ? '' : esc(fmt(pt.fn === 'avg' && !vf ? Math.round(v * 100) / 100 : v, pt.fn === 'count' ? 'number' : vf || 'number')));
    const both = !!pt.colField && pt.totals;
    pivot = '<table class="pivot"><thead><tr><th>' + esc(pt.rowField + (pt.colField ? ' / ' + pt.colField : '')) + '</th>' +
      pt.colKeys.map((k) => '<th style="text-align:right">' + esc(pt.colField ? k || '(empty)' : pivotLabel(pt)) + '</th>').join('') + (both ? '<th style="text-align:right">Total</th>' : '') + '</tr></thead><tbody>' +
      pt.rowKeys.map((r) => '<tr><td>' + esc(r || '(empty)') + '</td>' + pt.colKeys.map((c) => '<td style="text-align:right">' + pf(pt.cell(r, c)) + '</td>').join('') + (both ? '<td style="text-align:right"><b>' + pf(pt.rowTotal(r)) + '</b></td>' : '') + '</tr>').join('') +
      (pt.totals ? '<tr class="tot"><td>Total</td>' + pt.colKeys.map((c) => '<td style="text-align:right">' + pf(pt.colTotal(c)) + '</td>').join('') + (both ? '<td style="text-align:right">' + pf(pt.grand) + '</td>' : '') + '</tr>' : '') + '</tbody></table>';
  }
  const pivotOnly = !!(pt && content.pivot && content.pivot.only);
  const head = '<tr>' + columns.map((c) => '<th' + al(c) + '>' + esc(c.label) + '</th>').join('') + '</tr>';
  const tot = bands.reportFooter.visible && bands.reportFooter.showTotals && totals.length ? totalRow(rows, 'Total', 'tot') : '';
  const ch = chartData.length ? '<div class="chart">' + chartSvg(chart.type, chartData, chart.color, 760, 260, light) + '</div>' : '';
  const lines = (ls: string[]) => ls.filter(Boolean).map((l) => '<div class="line">' + esc(sub(l, rows.length)) + '</div>').join('');
  const pg = '@page{size:' + (SIZES.indexOf(page.size) >= 0 ? page.size : 'A4') + (content.landscape ? ' landscape' : '') + '}';
  return '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + esc(content.title || res.name) + '</title><style>' + pg +
    'body{font-family:"Segoe UI","Microsoft YaHei",Arial,sans-serif;color:#1a2233;margin:' + (light ? '0' : '28px') + '}.rh{display:flex;align-items:center;justify-content:space-between;background:linear-gradient(90deg,#0b3d91,#2f8cff);color:#fff;padding:12px 16px;border-radius:6px}.rh .brand{font-size:11px;opacity:.85}.rh h1{margin:0;font-size:20px}' +
    'h2{margin:10px 0 4px;font-size:13px;color:#445;font-weight:normal}.line{font-size:11.5px;color:#334;margin:2px 0}.meta{font-size:10.5px;color:#889;margin:6px 0 10px}table{width:100%;border-collapse:collapse;font-size:11.5px}th{background:#0b3d91;color:#fff;padding:6px 8px}td{padding:5px 8px;border-bottom:1px solid #e3e8f0}' +
    (bands.detail.striped ? 'tr:nth-child(even) td{background:#f6f8fc}' : '') + 'tr.grp td{background:#dfe8f7;font-weight:600;color:#0b3d91}tr.sub td{font-style:italic;background:#f1f4fa}tr.tot td{font-weight:bold;border-top:2px solid #0b3d91;background:#eef3fb}.chart{margin:12px 0;height:260px}.chart svg{width:100%;height:100%}.rf{margin-top:12px}.ph,.pf{font-size:10px;color:#889;display:flex;justify-content:space-between}.ph{border-bottom:1px solid #dde;margin-bottom:8px;padding-bottom:4px}.pf{border-top:1px solid #dde;margin-top:16px;padding-top:4px}</style></head><body>' +
    (!light && bands.pageHeader.visible && bands.pageHeader.text ? '<div class="ph"><span>' + esc(sub(bands.pageHeader.text)) + '</span></div>' : '') +
    (bands.reportHeader.visible ? '<div class="rh"><div><div class="brand">' + esc(brand || 'Eagle IIMS 2.0') + ' · ' + esc(String(res.domain || 'common').toUpperCase()) + '</div><h1>' + esc(content.title || res.name) + '</h1></div></div>' + (content.subtitle ? '<h2>' + esc(sub(content.subtitle)) + '</h2>' : '') + lines(bands.reportHeader.lines) +
      '<div class="meta">' + esc(res.code) + ' · ' + new Date().toLocaleString() + ' · ' + (data || []).length + ' row(s) · source app_' + esc(src.table || '') + (params.length ? ' · ' + params.map((p0) => esc(p0.label || p0.name) + ': ' + esc(paramValue(content, pv, p0.name))).join(', ') : '') + '</div>' : '') +
    (pivotOnly ? '' : '<table><thead>' + head + '</thead><tbody>' + body + tot + '</tbody></table>') + (pivot ? (pivotOnly ? '' : '<h2>Pivot: ' + esc(pivotLabel(pt as any)) + '</h2>') + pivot : '') +
    (bands.reportFooter.visible ? '<div class="rf">' + (bands.reportFooter.showChart ? ch : '') + lines(bands.reportFooter.lines) + '</div>' : '') +
    (!light && bands.pageFooter.visible ? '<div class="pf"><span>' + esc(sub(bands.pageFooter.text)) + '</span><span>' + (bands.pageFooter.pageNumbers ? 'Page 1 of 1' : '') + '</span></div>' : '') +
    '</body></html>';
}
