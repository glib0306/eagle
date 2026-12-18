// A document's lines (a lines table of the data model) are edited in a grid inside its form and saved with it.
// Table screens generated from the data model: search, sort, page, and a record form (new / edit / delete) whose
// inputs follow the column types; foreign keys become drop-downs of the referenced table. What the data model declares
// (meta.behaviour) is shown as the server enforces it: computed and ledger-kept columns are read-only, ledger rows are
// never changed, rows in a locked state cannot be edited, and the state changes through the transition buttons.
import React, { useEffect, useMemo, useState } from 'react';
import { Icon } from '@shared/icons';
import { AppSource, Screen, labelColumn } from '../source';
import type { Col, TableMeta, Behaviour, LinesMeta } from '../local';
import { isOnline, get as apiGet, post as apiPost } from '../conn';
import { Btn, ErrorBox, Empty, Field, Modal, useLoad, fmtCell, toast, saveText } from '../ui';
import { documentHtml } from '@shared/docprint';
import { BoardView, CalendarView } from './Board';

const AUDIT = ['created_by', 'updated_by', 'created_at', 'updated_at'];
const NUM = ['int', 'tinyint', 'smallint', 'mediumint', 'bigint', 'decimal', 'float', 'double', 'year'];
const isBool = (c: Col) => c.type === 'tinyint' && /^tinyint\(1\)/.test(c.columnType || '');
const titleOf = (c: Col) => c.label || c.name.replace(/_/g, ' ').replace(/^./, (m) => m.toUpperCase());

// Values of a lookup table, for foreign key columns: { key -> label }.
function useLookups(src: AppSource, meta: TableMeta | null) {
  const [maps, setMaps] = useState<Record<string, { value: any; label: string }[]>>({});
  useEffect(() => {
    if (!meta) return;
    meta.foreignKeys.forEach((f) => {
      src.rows(f.table, { limit: 500 }).then((r) => {
        const lc = labelColumn(src.meta(f.table)) || (r.items[0] ? Object.keys(r.items[0]).find((k) => typeof r.items[0][k] === 'string') : null);
        setMaps((m) => Object.assign({}, m, { [f.column]: r.items.map((x: any) => ({ value: x[f.refColumn], label: lc && x[lc] !== undefined && x[lc] !== null ? String(x[lc]) + (lc !== 'code' && x.code !== undefined ? ' (' + x.code + ')' : '') : String(x[f.refColumn]) })) }));
      }).catch(() => undefined);
    });
  }, [src, meta]);
  return maps;
}

export function TableScreen({ src, screen, version }: { src: AppSource; screen: Screen; version: number }) {
  const table = screen.table!;
  const meta = src.meta(table);
  const size = screen.pageSize || 25;
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [sort, setSort] = useState<{ col: string; desc: boolean } | null>(screen.orderBy ? { col: screen.orderBy, desc: !!screen.desc } : null);
  const [open, setOpen] = useState<any | 'new' | null>(null);
  // Table, board or calendar (the last one used is kept on this device for the screen).
  const viewKey = 'eagle.view.' + screen.id;
  const views = ['table'].concat(screen.board && screen.board.column ? ['board'] : [], screen.calendar && screen.calendar.column ? ['calendar'] : []);
  const [view, setViewState] = useState<string>(() => { try { const v = localStorage.getItem(viewKey) || 'table'; return views.indexOf(v) >= 0 ? v : 'table'; } catch (e) { return 'table'; } });
  const setView = (v: string) => { setViewState(v); try { localStorage.setItem(viewKey, v); } catch (e) { /* private mode */ } };
  const [tick, setTick] = useState(0);
  useEffect(() => { const t = setTimeout(() => { setQuery(q); setPage(0); }, 300); return () => clearTimeout(t); }, [q]);
  const data = useLoad(() => src.rows(table, { filters: screen.filters, q: query, orderBy: sort ? sort.col : undefined, desc: sort ? sort.desc : false, limit: size, offset: page * size }), [src, table, query, page, sort && sort.col, sort && sort.desc, version]);
  const lookups = useLookups(src, meta);
  const cols: Col[] = useMemo(() => {
    if (!meta) return [];
    const chosen = screen.columns && screen.columns.length ? screen.columns.map((n) => meta.columns.find((c) => c.name === n)).filter(Boolean) as Col[] : meta.columns.filter((c) => AUDIT.indexOf(c.name) < 0 && c.type !== 'text' && c.type !== 'longtext' && BLOBS.indexOf(c.type) < 0 && c.semantic !== 'uuid' && !(c.autoIncrement && c.primary)).slice(0, 8);
    return chosen;
  }, [meta, screen.columns]);
  if (!meta) return <Empty icon="table">The table {table} is not available</Empty>;
  const total = data.data ? data.data.total : 0;
  const pages = Math.max(1, Math.ceil(total / size));
  const show = (c: Col, v: any) => {
    const l = lookups[c.name];
    if (l && v !== null && v !== undefined) { const f = l.find((x) => String(x.value) === String(v)); if (f) return f.label; }
    if (isBool(c)) return Number(v) ? '✓' : '';
    if (c.semantic === 'signature') return v ? <img className="sig-thumb" src={'data:image/png;base64,' + v} alt="signature" /> : '';
    if (BLOBS.indexOf(c.type) >= 0) return b64size(v) ? sizeText(b64size(v)) : '';
    if (c.semantic === 'geopoint' && v) return <a href={'geo:' + v} onClick={(e) => e.stopPropagation()}>{String(v).replace(',', ', ')}</a>;
    if (meta.behaviour && meta.behaviour.states && c.name === meta.behaviour.states.column) return <span className={'state-chip' + (stateOf(meta.behaviour, v).locked ? ' locked' : '')}>{stateOf(meta.behaviour, v).label || v}</span>;
    return fmtCell(v);
  };
  const exportCsv = async () => {
    const all = await src.rows(table, { filters: screen.filters, q: query, limit: 5000 });
    const cell = (v: any) => { const s = fmtCell(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    await saveText(table + '.csv', '﻿' + meta.columns.map((c) => cell(c.name)).join(',') + '\n' + all.items.map((r: any) => meta.columns.map((c) => cell(r[c.name])).join(',')).join('\n'), 'text/csv');
  };
  return (
    <div className="screen table-screen">
      <div className="toolbar">
        <div className="search"><Icon name="search" size={18} /><input value={q} placeholder="Search" onChange={(e) => setQ(e.target.value)} />{q ? <button className="x" onClick={() => setQ('')} aria-label="Clear"><Icon name="x" size={16} /></button> : null}</div>
        <span className="grow" />
        {views.length > 1 ? <div className="seg view-switch">{views.map((v) => <button key={v} className={view === v ? 'on' : ''} title={v === 'table' ? 'Table' : v === 'board' ? 'Board' : 'Calendar'} onClick={() => setView(v)}><Icon name={v === 'table' ? 'list' : v === 'board' ? 'grid' : 'calendar'} size={16} /> {v === 'table' ? 'Table' : v === 'board' ? 'Board' : 'Calendar'}</button>)}</div> : null}
        <span className="dim small">{total} row{total === 1 ? '' : 's'}{data.data && data.data.local ? ' · on this device' : ''}</span>
        <Btn icon="download" title="Export CSV" onClick={() => exportCsv().catch((e) => toast(e.message, 'error'))} />
        <Btn icon="refresh" title="Refresh" onClick={() => { data.reload(); setTick(tick + 1); }} />
        {src.can('create', table) ? <Btn kind="primary" icon="plus" onClick={() => setOpen('new')}>New</Btn> : null}
      </div>
      <ErrorBox error={data.error} />
      {view === 'board' ? <BoardView src={src} screen={screen} meta={meta} query={query} version={version + tick} onOpen={(r) => setOpen(r)} /> : null}
      {view === 'calendar' ? <CalendarView src={src} screen={screen} meta={meta} query={query} version={version + tick} onOpen={(r) => setOpen(r)} /> : null}
      {view === 'table' ? <>
      <div className="tbl-wrap">
        <table className="grid rows">
          <thead><tr>{cols.map((c) => <th key={c.name} onClick={() => setSort(sort && sort.col === c.name ? (sort.desc ? null : { col: c.name, desc: true }) : { col: c.name, desc: false })} className={NUM.indexOf(c.type) >= 0 ? 'num' : ''}>
            {titleOf(c)}{sort && sort.col === c.name ? (sort.desc ? ' ▼' : ' ▲') : ''}</th>)}</tr></thead>
          <tbody>
            {(data.data ? data.data.items : []).map((r: any, i: number) => (
              <tr key={i} onClick={() => setOpen(r)} className="clickable">
                {cols.map((c) => <td key={c.name} data-label={titleOf(c)} className={NUM.indexOf(c.type) >= 0 ? 'num' : ''}>{show(c, r[c.name])}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
        {data.data && !data.data.items.length ? <Empty icon="table">{query ? 'Nothing matches "' + query + '"' : 'No rows yet'}</Empty> : null}
        {data.loading && !data.data ? <div className="empty"><span className="spin big" /></div> : null}
      </div>
      {pages > 1 ? (
        <div className="pager">
          <button disabled={page === 0} onClick={() => setPage(page - 1)} aria-label="Previous page">‹</button>
          <span>{page + 1} / {pages}</span>
          <button disabled={page + 1 >= pages} onClick={() => setPage(page + 1)} aria-label="Next page">›</button>
        </div>
      ) : null}
      </> : null}
      {open ? <RecordForm src={src} table={table} meta={meta} row={open === 'new' ? null : open} lookups={lookups} title={screen.title || table}
        onClose={() => setOpen(null)} onSaved={() => { setOpen(null); data.reload(); setTick(tick + 1); }} /> : null}
    </div>
  );
}

function toInput(c: Col, v: any): any {
  if (v === null || v === undefined) return '';
  if ((c.type === 'datetime' || c.type === 'timestamp') && v) { const d = new Date(v); if (!isNaN(d.getTime())) { const p = (n: number) => ('0' + n).slice(-2); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes()); } }
  if (c.type === 'date' && v) { const s = String(v); if (/T/.test(s)) { const d = new Date(s); const p = (n: number) => ('0' + n).slice(-2); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); } return s.slice(0, 10); }
  return v;
}
function fromInput(c: Col, v: any): any {
  if (isBool(c)) return v ? 1 : 0;
  if (v === '' || v === undefined) return c.nullable ? null : NUM.indexOf(c.type) >= 0 ? null : '';
  if (NUM.indexOf(c.type) >= 0) return Number(v);
  if ((c.type === 'datetime' || c.type === 'timestamp') && v) return new Date(v).toISOString();
  return v;
}
const enumOptions = (c: Col) => { const m = /^(enum|set)\((.*)\)$/i.exec(c.columnType || ''); return m ? m[2].split(/,(?=')/).map((s) => s.replace(/^'|'$/g, '').replace(/''/g, "'")) : null; };
const maxLen = (c: Col) => { const m = /^(var)?char\((\d+)\)/.exec(c.columnType || ''); return m ? Number(m[2]) : undefined; };

const stateOf = (b: Behaviour, v: any) => (b.states && b.states.states.find((s) => s.name === v)) || { name: String(v || ''), label: '', locked: false };
const fmtWhen = (s: string) => { const d = new Date(s); return isNaN(d.getTime()) ? s : d.toLocaleString(); };

const BLOBS = ['tinyblob', 'blob', 'mediumblob', 'longblob', 'binary', 'varbinary'];
const b64size = (v: any) => (typeof v === 'string' && v ? Math.floor(v.replace(/=+$/, '').length * 3 / 4) : 0);
const sizeText = (n: number) => (n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB');
// Binary data (a file or picture, 2 MB at most): chosen on the device, kept as base64; opened as a download.
function BinaryInput({ c, v, set, ro }: { c: Col; v: any; set: (x: any) => void; ro: boolean }) {
  const n = b64size(v);
  const pick = (f: File | undefined) => {
    if (!f) return;
    if (f.size > 2 * 1048576) { window.alert('The file is larger than 2 MB'); return; }
    const r = new FileReader();
    r.onload = () => { const s = String(r.result || ''); set(s.slice(s.indexOf(',') + 1)); };
    r.readAsDataURL(f);
  };
  return (
    <span className="bin-input">
      {n ? <a href={'data:application/octet-stream;base64,' + v} download={c.name + '.bin'}>{sizeText(n)}</a> : <span className="muted">(empty)</span>}
      {!ro ? <input type="file" onChange={(e) => pick(e.target.files ? e.target.files[0] : undefined)} /> : null}
      {!ro && n ? <button type="button" className="link" onClick={() => set(c.nullable ? null : '')}>Remove</button> : null}
    </span>
  );
}
// A document from Documents (a "file" column holds its number): its name, open it, or upload another one.
function FileInput({ v, set, ro }: { v: any; set: (x: any) => void; ro: boolean }) {
  const [name, setName] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => { setName(''); if (v && isOnline()) apiGet<any>('/documents/' + v).then((d) => setName(d.title || d.name)).catch(() => setName('#' + v)); }, [v]);
  const open = async () => {
    try {
      const d = await apiGet<any>('/documents/' + v + '/content?format=base64');
      const a = document.createElement('a'); a.href = 'data:' + d.mime + ';base64,' + d.data; a.download = d.name; document.body.appendChild(a); a.click(); a.remove();
    } catch (e: any) { window.alert(e.message); }
  };
  const pick = (f: File | undefined) => {
    if (!f) return;
    if (f.size > 25 * 1048576) { window.alert('The file is larger than 25 MB'); return; }
    const r = new FileReader();
    r.onload = async () => {
      const s = String(r.result || ''); setBusy(true);
      try { const d = await apiPost<any>('/documents', { name: f.name, mime: f.type, data: s.slice(s.indexOf(',') + 1) }); set(d.id); } catch (e: any) { window.alert(e.message); } finally { setBusy(false); }
    };
    r.readAsDataURL(f);
  };
  return (
    <span className="bin-input">
      {v ? <button type="button" className="link" disabled={!isOnline()} onClick={open}>{name || '#' + v}</button> : <span className="muted">(none)</span>}
      {!ro && isOnline() ? <input type="file" disabled={busy} onChange={(e) => pick(e.target.files ? e.target.files[0] : undefined)} /> : null}
      {!ro && v ? <button type="button" className="link" onClick={() => set(null)}>Remove</button> : null}
    </span>
  );
}
// A place: latitude, longitude; on a phone or tablet the device's position can be taken (GPS works without network).
function GeoInput({ v, set, ro }: { v: any; set: (x: any) => void; ro: boolean }) {
  const [busy, setBusy] = React.useState(false);
  const here = () => {
    if (!navigator.geolocation) { window.alert('This device cannot tell its position'); return; }
    setBusy(true);
    navigator.geolocation.getCurrentPosition((p) => { setBusy(false); set(p.coords.latitude.toFixed(7) + ',' + p.coords.longitude.toFixed(7)); },
      (e) => { setBusy(false); window.alert('No position: ' + e.message); }, { enableHighAccuracy: true, timeout: 20000 });
  };
  return (
    <span className="geo-input">
      <input value={v === null || v === undefined ? '' : v} placeholder="latitude, longitude" disabled={ro} onChange={(e) => set(e.target.value)} />
      {!ro ? <button type="button" className="link" disabled={busy} onClick={here}>{busy ? 'Locating…' : 'Use my position'}</button> : null}
    </span>
  );
}

// One column's input, following its type; foreign keys and enums are drop-downs.
// A signature drawn with a finger, pen or mouse; kept as a PNG image (base64).
function SignatureInput({ v, set, ro }: { v: any; set: (x: any) => void; ro: boolean }) {
  const ref = React.useRef<HTMLCanvasElement>(null);
  const [drawing, setDrawing] = useState(!v);
  const last = React.useRef<{ x: number; y: number } | null>(null);
  const inked = React.useRef(false);
  const pos = (e: React.PointerEvent) => { const r = ref.current!.getBoundingClientRect(); return { x: (e.clientX - r.left) * (ref.current!.width / r.width), y: (e.clientY - r.top) * (ref.current!.height / r.height) }; };
  const down = (e: React.PointerEvent) => { if (ro) return; e.preventDefault(); try { ref.current!.setPointerCapture(e.pointerId); } catch (x) { /* old browsers */ } last.current = pos(e); };
  const moveTo = (e: React.PointerEvent) => {
    if (!last.current || ro) return;
    const ctx = ref.current!.getContext('2d')!; const p = pos(e);
    ctx.strokeStyle = '#0b2a66'; ctx.lineWidth = 2.5; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(last.current.x, last.current.y); ctx.lineTo(p.x, p.y); ctx.stroke();
    last.current = p; inked.current = true;
  };
  const up = () => { if (!last.current) return; last.current = null; if (inked.current) { const url = ref.current!.toDataURL('image/png'); set(url.slice(url.indexOf(',') + 1)); } };
  const clear = () => { const ctx = ref.current && ref.current.getContext('2d'); if (ctx) ctx.clearRect(0, 0, ref.current!.width, ref.current!.height); inked.current = false; set(''); };
  if (v && !drawing) return <div className="sig"><img className="sig-img" src={'data:image/png;base64,' + v} alt="signature" />{!ro ? <Btn icon="edit" onClick={() => { set(''); setDrawing(true); }}>Sign again</Btn> : null}</div>;
  if (ro) return <span className="dim">Not signed</span>;
  return <div className="sig"><canvas ref={ref} className="sig-pad" width={480} height={160} onPointerDown={down} onPointerMove={moveTo} onPointerUp={up} onPointerLeave={up} /><div className="row gap"><span className="dim small">Sign in the box</span><span className="grow" /><Btn icon="x" onClick={clear}>Clear</Btn></div></div>;
}

function colInput(c: Col, v: any, set: (x: any) => void, ro: boolean, lookups: Record<string, { value: any; label: string }[]>) {
  const lk = lookups[c.name]; const en = enumOptions(c);
  if (lk) return <select value={v === null ? '' : String(v)} disabled={ro} onChange={(e) => set(e.target.value)}><option value="">(choose)</option>{lk.map((o) => <option key={String(o.value)} value={String(o.value)}>{o.label}</option>)}</select>;
  if (en) return <select value={v || ''} disabled={ro} onChange={(e) => set(e.target.value)}><option value="">(choose)</option>{en.map((o) => <option key={o} value={o}>{o}</option>)}</select>;
  if (isBool(c)) return <span className="check"><input type="checkbox" checked={!!Number(v)} disabled={ro} onChange={(e) => set(e.target.checked ? 1 : 0)} /></span>;
  if (NUM.indexOf(c.type) >= 0) return <input type="number" inputMode="decimal" step="any" value={v} disabled={ro} onChange={(e) => set(e.target.value)} />;
  if (c.semantic === 'uuid') return <input className="mono" value={v === null || v === undefined ? '' : v} placeholder="(given when saved)" disabled={ro} onChange={(e) => set(e.target.value)} />;
  if (c.semantic === 'geopoint') return <GeoInput v={v} set={set} ro={ro} />;
  if (c.semantic === 'file') return <FileInput v={v} set={set} ro={ro} />;
  if (c.semantic === 'signature') return <SignatureInput v={v} set={set} ro={ro} />;
  if (BLOBS.indexOf(c.type) >= 0) return <BinaryInput c={c} v={v} set={set} ro={ro} />;
  if (c.type === 'time') return <input type="time" step={1} value={v || ''} disabled={ro} onChange={(e) => set(e.target.value)} />;
  if (c.type === 'date') return <input type="date" value={v || ''} disabled={ro} onChange={(e) => set(e.target.value)} />;
  if (c.type === 'datetime' || c.type === 'timestamp') return <input type="datetime-local" value={v || ''} disabled={ro} onChange={(e) => set(e.target.value)} />;
  if (/text$/.test(c.type)) return <textarea rows={3} value={v || ''} disabled={ro} onChange={(e) => set(e.target.value)} />;
  return <input value={v === null ? '' : v} maxLength={maxLen(c)} disabled={ro} onChange={(e) => set(e.target.value)} />;
}

// ---------------------------------------------------------------- document lines
interface LineRow { key: any | null; orig: any | null; vals: Record<string, any>; deleted?: boolean }
const lineCols = (l: LinesMeta) => l.meta.columns.filter((c) => c.name !== l.column && AUDIT.indexOf(c.name) < 0 && !(c.autoIncrement && c.primary));
const lineKept = (l: LinesMeta, c: Col) => { const b = l.meta.behaviour; return !!(b && (b.formulas.indexOf(c.name) >= 0 || b.protected.indexOf(c.name) >= 0)); };

// What saving changes in the lines: inserts, updates (changed values only) and deletes.
function lineOps(l: LinesMeta, rows: LineRow[]) {
  const cols = lineCols(l).filter((c) => !lineKept(l, c));
  const ops: { insert: any[]; update: { key: any; values: any }[]; delete: any[] } = { insert: [], update: [], delete: [] };
  rows.forEach((r, i) => {
    if (r.deleted) { if (r.key) ops.delete.push(r.key); return; }
    const missing = cols.filter((c) => !c.nullable && !isBool(c) && (r.vals[c.name] === '' || r.vals[c.name] === null) && (c.default === null || c.default === undefined));
    if (missing.length) throw new Error((l.label || l.table) + ' line ' + (i + 1) + ': enter ' + missing.map(titleOf).join(', '));
    const out: any = {};
    cols.forEach((c) => {
      const v = fromInput(c, r.vals[c.name]);
      if (!r.key ? v !== null && v !== '' : String(toInput(c, r.orig[c.name])) !== String(r.vals[c.name])) out[c.name] = v;
    });
    if (!r.key) ops.insert.push(out); else if (Object.keys(out).length) ops.update.push({ key: r.key, values: out });
  });
  return ops;
}

function LinesEditor({ src, line, parentId, editable, rows, onRows }: { src: AppSource; line: LinesMeta; parentId: any; editable: boolean; rows: LineRow[] | undefined; onRows(r: LineRow[]): void }) {
  const lookups = useLookups(src, line.meta);
  const cols = lineCols(line);
  useEffect(() => {
    if (rows) return;
    if (parentId === null || parentId === undefined) { onRows([]); return; }
    src.rows(line.table, { filters: [{ column: line.column, value: parentId }], limit: 500, orderBy: line.meta.primaryKey[0] }).then((r) => onRows(r.items.map((x: any) => ({
      key: line.meta.primaryKey.reduce((k: any, c) => { k[c] = x[c]; return k; }, {}), orig: x, vals: cols.reduce((v: any, c) => { v[c.name] = toInput(c, x[c.name]); return v; }, {}) }))))
      .catch(() => onRows([]));
  }, [parentId]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = rows || [];
  const set = (i: number, c: Col, x: any) => onRows(list.map((r, j) => (j === i ? Object.assign({}, r, { vals: Object.assign({}, r.vals, { [c.name]: x }) }) : r)));
  const add = () => onRows(list.concat([{ key: null, orig: null, vals: cols.reduce((v: any, c) => { v[c.name] = isBool(c) ? 0 : ''; return v; }, {}) }]));
  const shown = list.map((r, i) => ({ r, i })).filter((x) => !x.r.deleted);
  return (
    <div className="doc-lines">
      <div className="doc-lines-head"><b>{line.label || line.table}</b><span className="dim small">{shown.length} line{shown.length === 1 ? '' : 's'}</span><span className="grow" />
        {editable ? <Btn icon="plus" onClick={add}>Add line</Btn> : null}</div>
      {!rows ? <div className="dim small">Loading…</div> : (
        <div className="tbl-wrap">
          <table className="grid lines">
            <thead><tr><th>#</th>{cols.map((c) => <th key={c.name} className={NUM.indexOf(c.type) >= 0 ? 'num' : ''}>{titleOf(c)}</th>)}{editable ? <th /> : null}</tr></thead>
            <tbody>{shown.map(({ r, i }, n) => (
              <tr key={i}>
                <td className="dim">{n + 1}</td>
                {cols.map((c) => <td key={c.name} data-label={titleOf(c)} className={NUM.indexOf(c.type) >= 0 ? 'num' : ''}>
                  {editable && !lineKept(line, c) ? colInput(c, r.vals[c.name], (x) => set(i, c, x), false, lookups) : fmtCell(r.orig ? r.orig[c.name] : '')}</td>)}
                {editable ? <td><button className="x" aria-label="Delete line" onClick={() => onRows(list.map((x, j) => (j === i ? Object.assign({}, x, { deleted: true }) : x)))}><Icon name="trash" size={16} /></button></td> : null}
              </tr>))}
            </tbody>
          </table>
          {!shown.length ? <div className="dim small pad">No lines yet{editable ? ': add the first one' : ''}</div> : null}
        </div>
      )}
    </div>
  );
}

export function RecordForm({ src, table, meta, row, lookups, title, onClose, onSaved }: { src: AppSource; table: string; meta: TableMeta; row: any | null; lookups: Record<string, { value: any; label: string }[]>; title: string; onClose(): void; onSaved(): void }) {
  const isNew = !row;
  const b: Behaviour = meta.behaviour || { formulas: [], protected: [], ledger: false };
  const S = b.states;
  const state = S && row ? row[S.column] : null;
  const locked = !!(S && row && stateOf(b, state).locked);
  // A ledger's rows are postings: never changed or deleted. A row in a locked state stays as it is.
  const canEdit = isNew ? src.can('create', table) : src.can('edit', table) && !b.ledger && !locked;
  const canDelete = !isNew && src.can('delete', table) && !b.ledger && !locked;
  const moves = S && row && src.can('edit', table) ? S.transitions.filter((x) => x.allowed && (x.from.indexOf('*') >= 0 || x.from.indexOf(state) >= 0)) : [];
  // ERPNext amend: a cancelled document becomes a new draft copy (lines included) that names the original.
  const canAmend = !!(S && row && S.amend && S.amend.allowed && S.amend.from.indexOf(state) >= 0 && src.can('create', table));
  const [hist, setHist] = useState<any[] | null>(null);
  useEffect(() => { if (S && row && isOnline()) src.history(table, key).then((h) => setHist(h.items)).catch(() => setHist(null)); }, []);
  const [vals, setVals] = useState<Record<string, any>>(() => { const v: any = {}; meta.columns.forEach((c) => { v[c.name] = row ? toInput(c, row[c.name]) : isBool(c) ? 0 : ''; }); return v; });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<any>(null);
  const [confirmDel, setConfirmDel] = useState(false);
  const key = row ? meta.primaryKey.reduce((k: any, c) => { k[c] = row[c]; return k; }, {}) : null;
  const kept = (c: Col) => b.formulas.indexOf(c.name) >= 0 || b.protected.indexOf(c.name) >= 0 || !!(S && S.column === c.name);
  const shown = meta.columns.filter((c) => !(isNew && c.autoIncrement) && !(isNew && AUDIT.indexOf(c.name) >= 0) && !(isNew && kept(c)));
  const readOnly = (c: Col) => !canEdit || AUDIT.indexOf(c.name) >= 0 || c.autoIncrement || (!isNew && meta.primaryKey.indexOf(c.name) >= 0) || kept(c);
  const move = async (name: string) => {
    setBusy(true); setErr(null);
    try { const r = await src.transition(table, key, name); toast((S!.transitions.find((x) => x.name === name) || { label: name }).label + ': ' + (stateOf(b, r.to).label || r.to), 'ok'); onSaved(); }
    catch (e) { setErr(e); setBusy(false); }
  };
  // Print layout of the document (declared on the table in the data model, else made from its columns), lines read fresh.
  const [printHtml, setPrintHtml] = useState<string | null>(null);
  const doPrint = async () => {
    setErr(null);
    try {
      const id = row[meta.primaryKey[0]];
      const lineData = await Promise.all((meta.lines || []).map((l) => src.rows(l.table, { filters: [{ column: l.column, value: id }], limit: 500, orderBy: l.meta.primaryKey[0] })
        .then((r) => ({ table: l.table, column: l.column, label: l.label, columns: l.meta.columns, rows: r.items }))));
      setPrintHtml(documentHtml({ layout: b.print || null, table, tableLabel: title, columns: meta.columns, row, lines: lineData, totals: b.totals,
        state: S ? { label: stateOf(b, state).label || state, locked } : null, brand: src.def.branding.company || src.def.title, printedBy: src.def.user.displayName || src.def.user.username }));
    } catch (e) { setErr(e); }
  };
  const doAmend = async () => {
    setBusy(true); setErr(null);
    try { const r = await src.amend(table, key); toast('Amended as ' + Object.keys(r.key).map((k) => r.key[k]).join(' / ') + ': a new draft', 'ok'); onSaved(); }
    catch (e) { setErr(e); setBusy(false); }
  };
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const missing = shown.filter((c) => !readOnly(c) && !c.nullable && !isBool(c) && (vals[c.name] === '' || vals[c.name] === null) && (c.default === null || c.default === undefined) && !c.autoIncrement);
      if (missing.length) throw new Error('Enter ' + missing.map(titleOf).join(', '));
      const out: any = {};
      shown.filter((c) => !readOnly(c)).forEach((c) => {
        const v = fromInput(c, vals[c.name]);
        if (isNew ? v !== null && v !== '' : String(toInput(c, row[c.name])) !== String(vals[c.name])) out[c.name] = v;
      });
      if (docLines.length) {
        const ops: Record<string, any> = {};
        docLines.forEach((l) => { const rs = lines[l.table]; if (rs) { const o = lineOps(l, rs); if (o.insert.length || o.update.length || o.delete.length) ops[l.table] = o; } });
        if (!isNew && !Object.keys(out).length && !Object.keys(ops).length) { onClose(); return; }
        await src.saveDocument(table, key, out, ops);
        toast('Saved', 'ok'); onSaved(); return;
      }
      if (!isNew && !Object.keys(out).length) { onClose(); return; }
      const r = isNew ? await src.insert(table, out) : await src.update(table, key, out);
      toast(r && r.queued ? 'Saved on this device; it will be sent to the server' : 'Saved', 'ok');
      onSaved();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const remove = async () => {
    setBusy(true); setErr(null);
    try { const r = await src.remove(table, key); toast(r && r.queued ? 'Deleted on this device; it will be sent to the server' : 'Deleted', 'ok'); onSaved(); } catch (e) { setErr(e); setBusy(false); }
  };
  const [lines, setLines] = useState<Record<string, LineRow[]>>({});
  const docLines = (meta.lines || []);
  const input = (c: Col) => colInput(c, vals[c.name], (x: any) => setVals(Object.assign({}, vals, { [c.name]: x })), readOnly(c), lookups);
  return (<>
    <Modal title={(isNew ? 'New · ' : '') + title} onClose={onClose} footer={<>
      {canDelete ? (confirmDel ? <><span className="dim">Delete this row?</span><Btn kind="danger" icon="trash" busy={busy} onClick={remove}>Delete</Btn><Btn onClick={() => setConfirmDel(false)}>Keep</Btn></> : <Btn kind="ghost" icon="trash" onClick={() => setConfirmDel(true)}>Delete</Btn>) : null}
      {moves.map((x) => <Btn key={x.name} icon="play" busy={busy} disabled={!isOnline()} title={isOnline() ? undefined : 'Needs a connection to Eagle Engine'} onClick={() => move(x.name)}>{x.label || x.name}</Btn>)}
      {canAmend ? <Btn icon="copy" busy={busy} disabled={!isOnline()} title={isOnline() ? 'A new draft copy of this document and its lines' : 'Needs a connection to Eagle Engine'} onClick={doAmend}>{S!.amend!.label || 'Amend'}</Btn> : null}
      {row && (docLines.length || b.print) ? <Btn icon="report" onClick={doPrint}>Print</Btn> : null}
      <span className="grow" />
      <Btn onClick={onClose}>{canEdit ? 'Cancel' : 'Close'}</Btn>
      {canEdit ? <Btn kind="primary" icon="save" busy={busy} onClick={save}>Save</Btn> : null}
    </>}>
      <ErrorBox error={err} />
      {S && row ? <div className="state-line"><span className={'state-chip' + (locked ? ' locked' : '')}>{stateOf(b, state).label || state}</span>{locked ? <span className="dim small">locked: no more changes</span> : null}</div> : null}
      {b.ledger && row ? <div className="dim small">A posting is never changed or deleted: enter a correcting posting instead.</div> : null}
      <form className="form-grid" onSubmit={(e) => { e.preventDefault(); save(); }}>
        {shown.map((c) => <Field key={c.name} label={titleOf(c)} required={!readOnly(c) && !c.nullable && !isBool(c) && (c.default === null || c.default === undefined)} wide={/text$/.test(c.type)}>{input(c)}</Field>)}
        <button type="submit" hidden />
      </form>
      {docLines.map((l) => <LinesEditor key={l.table} src={src} line={l} parentId={row ? row[meta.primaryKey[0]] : null} editable={canEdit && src.can(isNew ? 'create' : 'edit', l.table)}
        rows={lines[l.table]} onRows={(r) => setLines((cur) => Object.assign({}, cur, { [l.table]: r }))} />)}
      {hist && hist.length ? <div className="state-history"><div className="dim small">History</div>{hist.map((h, i) => <div key={i} className="small">{fmtWhen(h.at)} · {h.user || ''} · {h.transition === 'amend' ? (S!.amend && S!.amend.label) || 'Amend' : (S!.transitions.find((x) => x.name === h.transition) || { label: h.transition }).label || h.transition}: {h.from || '—'} → {h.to}{h.note ? ' (' + h.note + ')' : ''}</div>)}</div> : null}
    </Modal>
    {printHtml !== null ? <PrintPreview html={printHtml} onClose={() => setPrintHtml(null)} /> : null}
  </>);
}

// The printed page as it will come out; Print opens the browser's print dialog (a printer or a PDF file).
function PrintPreview({ html, onClose }: { html: string; onClose(): void }) {
  const ref = React.useRef<HTMLIFrameElement>(null);
  return <Modal title="Print" wide onClose={onClose} footer={<><span className="grow" /><Btn onClick={onClose}>Close</Btn>
    <Btn kind="primary" icon="report" onClick={() => { const w = ref.current && ref.current.contentWindow; if (w) { w.focus(); w.print(); } }}>Print</Btn></>}>
    <iframe ref={ref} className="print-frame" title="Print preview" srcDoc={html} />
  </Modal>;
}

export default React.memo(TableScreen);
