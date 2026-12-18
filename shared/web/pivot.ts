// Pivot (cross tab) of report rows: rows x columns of one value, summed / counted / averaged / min / max, with totals.
// The Eagle Engine makes the same table for Excel files and scheduled reports (server/src/reports/report.js).
// content.pivot = { rows: field, cols: field ('' = one column), value: field ('' = count rows), fn, totals, only }
import { fmtValue } from './form';

export const PIVOT_FNS = ['sum', 'count', 'avg', 'min', 'max'];
export interface PivotDef { rows: string; cols?: string; value?: string; fn?: string; totals?: boolean; only?: boolean }
export interface Pivot {
  rowField: string; colField: string; valueField: string; fn: string; totals: boolean;
  rowKeys: string[]; colKeys: string[];
  cell(r: string, c: string): number | null; rowTotal(r: string): number | null; colTotal(c: string): number | null; grand: number | null;
}

interface Acc { n: number; sum: number; min: number | null; max: number | null }
const keyText = (v: any) => (v === null || v === undefined || v === '' ? '' : fmtValue(v));

export function pivotOf(content: any, data: any[] | null): Pivot | null {
  const p: PivotDef = content.pivot || {};
  if (!p.rows) return null;
  const fn = PIVOT_FNS.indexOf(p.fn || '') >= 0 ? (p.fn as string) : 'sum';
  const acc = (): Acc => ({ n: 0, sum: 0, min: null, max: null });
  const add = (a: Acc, r: any) => {
    const raw = p.value ? r[p.value] : 1;
    if (fn !== 'count' && p.value && (raw === null || raw === undefined || raw === '' || !isFinite(Number(raw)))) return;
    const v = p.value ? Number(raw) : 1;
    a.n++; a.sum += v; a.min = a.min === null ? v : Math.min(a.min, v); a.max = a.max === null ? v : Math.max(a.max, v);
  };
  const out = (a?: Acc): number | null => (!a || !a.n ? null : fn === 'count' ? a.n : fn === 'sum' ? a.sum : fn === 'avg' ? a.sum / a.n : fn === 'min' ? a.min : a.max);
  const rowKeys: string[] = []; const colKeys: string[] = [];
  const cells: Record<string, Acc> = {}; const rowT: Record<string, Acc> = {}; const colT: Record<string, Acc> = {}; const all = acc();
  (data || []).forEach((r) => {
    const rk = keyText(r[p.rows]); const ck = p.cols ? keyText(r[p.cols]) : '';
    if (!(rk in rowT)) { rowKeys.push(rk); rowT[rk] = acc(); }
    if (!(ck in colT)) { colKeys.push(ck); colT[ck] = acc(); }
    const id = rk + '\u0000' + ck;
    if (!cells[id]) cells[id] = acc();
    add(cells[id], r); add(rowT[rk], r); add(colT[ck], r); add(all, r);
  });
  const sortKeys = (ks: string[]) => ks.slice().sort((a, b) => (a !== '' && b !== '' && isFinite(Number(a)) && isFinite(Number(b)) ? Number(a) - Number(b) : a.localeCompare(b)));
  return {
    rowField: p.rows, colField: p.cols || '', valueField: p.value || '', fn, totals: p.totals !== false,
    rowKeys: sortKeys(rowKeys), colKeys: sortKeys(colKeys),
    cell: (r, c) => out(cells[r + '\u0000' + c]), rowTotal: (r) => out(rowT[r]), colTotal: (c) => out(colT[c]), grand: out(all)
  };
}

export const pivotLabel = (pv: Pivot) => pv.fn + ' of ' + (pv.valueField || 'rows');
