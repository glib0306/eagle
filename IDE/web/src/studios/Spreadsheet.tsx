// Spreadsheet studio: formula grid (see lib/formula.ts), formula bar, copy / paste, import from business data,
// CSV export, and charts of a range.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { copyText, readText } from '@shared/clipboard';
import { get } from '../api';
import { useWs, useLoad } from '../store';
import { Btn, Select, Modal, Field, ErrorBox, download, useRun } from '../ui';
import { DesignerProps } from './index';
import { computeAll, colName, refName, parseRef, display, isError, shiftFormula, FUNCTIONS } from '../lib/formula';
import { BarChart } from '../lib/charts';
import { csvCell } from '../lib/text';
import { FormulaWizard } from '../lib/FormulaWizard';

export default function SpreadsheetEditor({ res, content, setContent, readOnly, active, register }: DesignerProps) {
  const ws = useWs();
  const cells: Record<string, string> = content.cells || {};
  const cols = Math.max(8, content.cols || 12); const rows = Math.max(10, content.rows || 40);
  const widths: Record<string, number> = content.widths || {};
  const [sel, setSel] = useState({ c: 0, r: 0 });
  const [anchor, setAnchor] = useState<{ c: number; r: number } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [clip, setClip] = useState<{ c: number; r: number; data: string[][] } | null>(null);
  const [importing, setImporting] = useState(false);
  const [chart, setChart] = useState<string | null>(null);
  const [wizard, setWizard] = useState<string | null>(null); // the cell the function goes into
  const values = useMemo(() => computeAll(cells), [cells]);
  const grid = useRef<HTMLDivElement>(null);
  const selRef = refName(sel.c, sel.r);
  const range = anchor ? { c1: Math.min(anchor.c, sel.c), r1: Math.min(anchor.r, sel.r), c2: Math.max(anchor.c, sel.c), r2: Math.max(anchor.r, sel.r) } : { c1: sel.c, r1: sel.r, c2: sel.c, r2: sel.r };
  const rangeName = refName(range.c1, range.r1) + (range.c1 !== range.c2 || range.r1 !== range.r2 ? ':' + refName(range.c2, range.r2) : '');
  const inRange = (c: number, r: number) => c >= range.c1 && c <= range.c2 && r >= range.r1 && r <= range.r2;

  const setCells = (patch: Record<string, string>) => {
    const next = Object.assign({}, cells);
    Object.keys(patch).forEach((k) => { if (patch[k] === '' || patch[k] === undefined) delete next[k]; else next[k] = patch[k]; });
    setContent(Object.assign({}, content, { cells: next }));
  };
  const commit = (v: string) => { if (!readOnly) setCells({ [selRef]: v }); setEditing(null); };
  const move = (dc: number, dr: number, extend?: boolean) => {
    if (extend) { if (!anchor) setAnchor(sel); } else setAnchor(null);
    setSel({ c: Math.max(0, Math.min(cols - 1, sel.c + dc)), r: Math.max(0, Math.min(rows - 1, sel.r + dr)) });
  };
  useEffect(() => { register({ test: () => setChart(rangeName) }); }, [register, rangeName]);
  useEffect(() => { if (active) ws.setStatus({ Cell: selRef, Range: rangeName }); }, [active, selRef, rangeName]); // eslint-disable-line react-hooks/exhaustive-deps

  const copy = () => { const data: string[][] = []; for (let r = range.r1; r <= range.r2; r++) { const row: string[] = []; for (let c = range.c1; c <= range.c2; c++) row.push(cells[refName(c, r)] || ''); data.push(row); } setClip({ c: range.c1, r: range.r1, data }); copyText(data.map((r) => r.map((v, i) => display(values[refName(range.c1 + i, range.r1)] === undefined ? v : (v[0] === '=' ? display(values[refName(range.c1 + i, range.r1)]) : v))).join('\t')).join('\n')).catch(() => undefined); };
  const paste = async () => {
    if (readOnly) return;
    const patch: Record<string, string> = {};
    let text = '';
    text = (await readText()) || '';
    const own = clip && clip.data.map((r) => r.join('\t')).join('\n');
    if (clip && (!text || text.replace(/\r/g, '') === clip.data.map((r) => r.map((v) => (v[0] === '=' ? '' : v)).join('\t')).join('\n') || own === text)) {
      clip.data.forEach((row, i) => row.forEach((v, j) => { patch[refName(sel.c + j, sel.r + i)] = shiftFormula(v, sel.c - clip.c, sel.r - clip.r); }));
    } else if (text) {
      text.replace(/\r/g, '').replace(/\n$/, '').split('\n').forEach((line, i) => line.split('\t').forEach((v, j) => { patch[refName(sel.c + j, sel.r + i)] = v; }));
    }
    if (Object.keys(patch).length) setCells(patch);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (editing !== null) return;
    if (e.ctrlKey && e.key.toLowerCase() === 'c') { e.preventDefault(); copy(); return; }
    if (e.ctrlKey && e.key.toLowerCase() === 'v') { e.preventDefault(); paste(); return; }
    if (e.ctrlKey && e.key.toLowerCase() === 'x') { e.preventDefault(); copy(); const p: Record<string, string> = {}; for (let r = range.r1; r <= range.r2; r++) for (let c = range.c1; c <= range.c2; c++) p[refName(c, r)] = ''; setCells(p); return; }
    const arrows: Record<string, [number, number]> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
    if (arrows[e.key]) { e.preventDefault(); move(arrows[e.key][0], arrows[e.key][1], e.shiftKey); return; }
    if (e.key === 'Enter') { e.preventDefault(); if (e.shiftKey) move(0, -1); else setEditing(cells[selRef] || ''); return; }
    if (e.key === 'Tab') { e.preventDefault(); move(e.shiftKey ? -1 : 1, 0); return; }
    if (e.key === 'F2') { e.preventDefault(); setEditing(cells[selRef] || ''); return; }
    if ((e.key === 'Delete' || e.key === 'Backspace') && !readOnly) { e.preventDefault(); const p: Record<string, string> = {}; for (let r = range.r1; r <= range.r2; r++) for (let c = range.c1; c <= range.c2; c++) p[refName(c, r)] = ''; setCells(p); return; }
    if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !readOnly) { e.preventDefault(); setEditing(e.key); }
  };
  const autoSum = () => {
    if (readOnly) return;
    let r = sel.r - 1; while (r >= 0 && typeof values[refName(sel.c, r)] === 'number') r--;
    if (r < sel.r - 1) setCells({ [selRef]: '=SUM(' + refName(sel.c, r + 1) + ':' + refName(sel.c, sel.r - 1) + ')' });
    else setCells({ [selRef]: '=SUM()' });
  };
  const exportCsv = () => {
    let maxR = 0; let maxC = 0;
    Object.keys(cells).forEach((k) => { const p = parseRef(k); if (p) { maxR = Math.max(maxR, p.r); maxC = Math.max(maxC, p.c); } });
    const lines: string[] = [];
    for (let r = 0; r <= maxR; r++) { const row: string[] = []; for (let c = 0; c <= maxC; c++) row.push(csvCell(display(values[refName(c, r)] === undefined ? null : values[refName(c, r)]))); lines.push(row.join(',')); }
    download(res.code + '.csv', lines.join('\n'), [{ name: 'CSV', extensions: ['csv'] }]);
  };
  const chartData = useMemo(() => {
    if (!chart) return [];
    const [a, b] = chart.split(':'); const p = parseRef(a); const q = parseRef(b || a); if (!p || !q) return [];
    const out: { label: string; value: number }[] = [];
    for (let r = Math.min(p.r, q.r); r <= Math.max(p.r, q.r); r++) {
      const c1 = Math.min(p.c, q.c); const c2 = Math.max(p.c, q.c);
      const label = c2 > c1 ? display(values[refName(c1, r)] === undefined ? null : values[refName(c1, r)]) : refName(c1, r);
      const v = values[refName(c2, r)];
      if (typeof v === 'number') out.push({ label, value: v });
    }
    return out;
  }, [chart, values]);

  const raw = cells[selRef] || '';
  return (
    <div className="sheet-layout" onKeyDown={onKey} tabIndex={0} ref={grid}>
      <div className="row gap toolbar-row">
        <span className="cell-name">{rangeName}</span>
        <span className="fx">fx</span>
        <input className="formula-bar mono" value={editing !== null ? editing : raw} disabled={readOnly} onFocus={() => { if (editing === null) setEditing(raw); }} onChange={(e) => setEditing(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { commit(editing || ''); move(0, 1); grid.current && grid.current.focus(); } if (e.key === 'Escape') { setEditing(null); grid.current && grid.current.focus(); } }} list="sheet-fns" />
        <datalist id="sheet-fns">{FUNCTIONS.map((f) => <option key={f} value={'=' + f + '('} />)}</datalist>
        <Btn small icon="sigma" disabled={readOnly} onClick={() => setWizard(selRef)} title="Choose a function and its cells instead of typing a formula">Function</Btn>
        <Btn small icon="sigma" disabled={readOnly} onClick={autoSum} title="AutoSum the numbers above">Sum</Btn>
        <Btn small icon="chart" onClick={() => setChart(rangeName)} title="Chart the selected range (label column + value column)">Chart</Btn>
        <Btn small icon="db" disabled={readOnly} onClick={() => setImporting(true)}>Import data</Btn>
        <Btn small icon="download" onClick={exportCsv}>CSV</Btn>
        <Btn small icon="plus" disabled={readOnly} onClick={() => setContent(Object.assign({}, content, { rows: rows + 20 }))}>Rows</Btn>
        <Btn small icon="plus" disabled={readOnly} onClick={() => setContent(Object.assign({}, content, { cols: cols + 4 }))}>Columns</Btn>
      </div>
      <div className="sheet-body">
      <div className="sheet-scroll">
        <table className="sheet">
          <thead><tr><th className="corner" />{Array.from({ length: cols }, (_, c) => (
            <th key={c} style={{ width: widths[colName(c)] || 100 }} className={c >= range.c1 && c <= range.c2 ? 'hl' : ''}>
              {colName(c)}<span className="col-resize" onMouseDown={(e) => {
                e.preventDefault(); const sx = e.clientX; const w0 = widths[colName(c)] || 100;
                const mv = (ev: MouseEvent) => setContent(Object.assign({}, content, { widths: Object.assign({}, widths, { [colName(c)]: Math.max(40, w0 + ev.clientX - sx) }) }));
                const up = () => { window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', up); };
                window.addEventListener('mousemove', mv); window.addEventListener('mouseup', up);
              }} />
            </th>
          ))}</tr></thead>
          <tbody>{Array.from({ length: rows }, (_, r) => (
            <tr key={r}><th className={r >= range.r1 && r <= range.r2 ? 'hl' : ''}>{r + 1}</th>
              {Array.from({ length: cols }, (_, c) => {
                const ref = refName(c, r); const v = values[ref]; const isSel = sel.c === c && sel.r === r;
                return (
                  <td key={c} className={(isSel ? 'sel ' : '') + (inRange(c, r) ? 'in ' : '') + (typeof v === 'number' ? 'num ' : '') + (isError(v) ? 'err ' : '') + (cells[ref] && cells[ref][0] === '=' ? 'f' : '')}
                    onMouseDown={(e) => { if (e.shiftKey) { if (!anchor) setAnchor(sel); } else setAnchor(null); setSel({ c, r }); setEditing(null); }}
                    onMouseEnter={(e) => { if (e.buttons === 1) { if (!anchor) setAnchor(sel); setSel({ c, r }); } }}
                    onDoubleClick={() => !readOnly && setEditing(cells[ref] || '')} title={cells[ref] && cells[ref][0] === '=' ? cells[ref] : undefined}>
                    {isSel && editing !== null ? <input autoFocus className="cell-input" value={editing} onChange={(e) => setEditing(e.target.value)}
                      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') { commit(editing); move(0, 1); grid.current && grid.current.focus(); } else if (e.key === 'Tab') { e.preventDefault(); commit(editing); move(1, 0); grid.current && grid.current.focus(); } else if (e.key === 'Escape') { setEditing(null); grid.current && grid.current.focus(); } }}
                      onBlur={() => editing !== null && commit(editing)} /> : display(v === undefined ? null : v)}
                  </td>
                );
              })}
            </tr>
          ))}</tbody>
        </table>
      </div>
      {wizard && !readOnly ? <div className="fw-wrap" onKeyDown={(e) => e.stopPropagation()}><FormulaWizard selection={rangeName} target={wizard} cells={cells} onClose={() => setWizard(null)}
        onInsert={(f) => { setCells({ [wizard]: f }); ws.log('success', res.code, wizard + ' = ' + f); setWizard(null); }} /></div> : null}
      </div>
      {importing ? <ImportDialog onClose={() => setImporting(false)} onRows={(head, data) => {
        const p: Record<string, string> = {};
        head.forEach((h, j) => { p[refName(sel.c + j, sel.r)] = h; });
        data.forEach((row, i) => row.forEach((v, j) => { p[refName(sel.c + j, sel.r + 1 + i)] = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); }));
        const need = sel.r + data.length + 2;
        setContent(Object.assign({}, content, { cells: Object.assign({}, cells, p), rows: Math.max(rows, need), cols: Math.max(cols, sel.c + head.length) }));
        ws.log('success', res.code, 'Imported ' + data.length + ' row(s) at ' + selRef);
      }} /> : null}
      {chart ? <Modal title={'Chart of ' + chart} icon="chart" wide onClose={() => setChart(null)}>
        <p className="dim small">Select two columns (labels, values) or one column of values, then press Chart.</p>
        <BarChart type="bar" data={chartData} /><BarChart type="pie" data={chartData} height={220} />
      </Modal> : null}
    </div>
  );
}

function ImportDialog({ onClose, onRows }: { onClose(): void; onRows(head: string[], rows: any[][]): void }) {
  const tables = useLoad(() => get<{ items: { name: string }[] }>('/data/tables'), []);
  const [t, setT] = useState('');
  const [limit, setLimit] = useState('200');
  const { run, busy } = useRun('Spreadsheet');
  return (
    <Modal title="Import business data" icon="db" onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" disabled={!t} busy={!!busy} onClick={() => run('Import', async () => {
      const r = await get<any>('/data/tables/' + t + '/rows?limit=' + (Number(limit) || 200));
      const head = r.columns.map((c: any) => c.name);
      onRows(head, r.items.map((row: any) => head.map((h: string) => row[h])));
      onClose();
    })}>Import at selected cell</Btn></>}>
      {tables.error ? <ErrorBox error={tables.error} /> : null}
      <Field label="Table"><Select value={t} onValue={setT} placeholder="(choose)" options={(tables.data ? tables.data.items : []).map((x) => x.name)} /></Field>
      <Field label="Rows (max)"><input value={limit} onChange={(e) => setLimit(e.target.value)} /></Field>
      <p className="dim small">Copies the current values (a snapshot). Re-import to refresh.</p>
    </Modal>
  );
}

