// Table screens generated from the data model: search, sort, page, and a record form (new / edit / delete) whose
// inputs follow the column types; foreign keys become drop-downs of the referenced table. What the data model declares
// (meta.behaviour) is shown as the server enforces it: computed and ledger-kept columns are read-only, ledger rows are
// never changed, rows in a locked state cannot be edited, and the state changes through the transition buttons.
import React, { useEffect, useMemo, useState } from 'react';
import { Icon } from '@shared/icons';
import { AppSource, Screen, labelColumn } from '../source';
import type { Col, TableMeta, Behaviour } from '../local';
import { isOnline } from '../conn';
import { Btn, ErrorBox, Empty, Field, Modal, useLoad, fmtCell, toast, saveText } from '../ui';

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
  useEffect(() => { const t = setTimeout(() => { setQuery(q); setPage(0); }, 300); return () => clearTimeout(t); }, [q]);
  const data = useLoad(() => src.rows(table, { filters: screen.filters, q: query, orderBy: sort ? sort.col : undefined, desc: sort ? sort.desc : false, limit: size, offset: page * size }), [src, table, query, page, sort && sort.col, sort && sort.desc, version]);
  const lookups = useLookups(src, meta);
  const cols: Col[] = useMemo(() => {
    if (!meta) return [];
    const chosen = screen.columns && screen.columns.length ? screen.columns.map((n) => meta.columns.find((c) => c.name === n)).filter(Boolean) as Col[] : meta.columns.filter((c) => AUDIT.indexOf(c.name) < 0 && c.type !== 'text' && c.type !== 'longtext' && !(c.autoIncrement && c.primary)).slice(0, 8);
    return chosen;
  }, [meta, screen.columns]);
  if (!meta) return <Empty icon="table">The table {table} is not available</Empty>;
  const total = data.data ? data.data.total : 0;
  const pages = Math.max(1, Math.ceil(total / size));
  const show = (c: Col, v: any) => {
    const l = lookups[c.name];
    if (l && v !== null && v !== undefined) { const f = l.find((x) => String(x.value) === String(v)); if (f) return f.label; }
    if (isBool(c)) return Number(v) ? '✓' : '';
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
        <span className="dim small">{total} row{total === 1 ? '' : 's'}{data.data && data.data.local ? ' · on this device' : ''}</span>
        <Btn icon="download" title="Export CSV" onClick={() => exportCsv().catch((e) => toast(e.message, 'error'))} />
        <Btn icon="refresh" title="Refresh" onClick={data.reload} />
        {src.can('create', table) ? <Btn kind="primary" icon="plus" onClick={() => setOpen('new')}>New</Btn> : null}
      </div>
      <ErrorBox error={data.error} />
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
      {open ? <RecordForm src={src} table={table} meta={meta} row={open === 'new' ? null : open} lookups={lookups} title={screen.title || table}
        onClose={() => setOpen(null)} onSaved={() => { setOpen(null); data.reload(); }} /> : null}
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
  const input = (c: Col) => {
    const v = vals[c.name]; const set = (x: any) => setVals(Object.assign({}, vals, { [c.name]: x })); const ro = readOnly(c);
    const lk = lookups[c.name]; const en = enumOptions(c);
    if (lk) return <select value={v === null ? '' : String(v)} disabled={ro} onChange={(e) => set(e.target.value)}><option value="">(choose)</option>{lk.map((o) => <option key={String(o.value)} value={String(o.value)}>{o.label}</option>)}</select>;
    if (en) return <select value={v || ''} disabled={ro} onChange={(e) => set(e.target.value)}><option value="">(choose)</option>{en.map((o) => <option key={o} value={o}>{o}</option>)}</select>;
    if (isBool(c)) return <span className="check"><input type="checkbox" checked={!!Number(v)} disabled={ro} onChange={(e) => set(e.target.checked ? 1 : 0)} /></span>;
    if (NUM.indexOf(c.type) >= 0) return <input type="number" inputMode="decimal" step="any" value={v} disabled={ro} onChange={(e) => set(e.target.value)} />;
    if (c.type === 'date') return <input type="date" value={v || ''} disabled={ro} onChange={(e) => set(e.target.value)} />;
    if (c.type === 'datetime' || c.type === 'timestamp') return <input type="datetime-local" value={v || ''} disabled={ro} onChange={(e) => set(e.target.value)} />;
    if (/text$/.test(c.type)) return <textarea rows={3} value={v || ''} disabled={ro} onChange={(e) => set(e.target.value)} />;
    return <input value={v === null ? '' : v} maxLength={maxLen(c)} disabled={ro} onChange={(e) => set(e.target.value)} />;
  };
  return (
    <Modal title={(isNew ? 'New · ' : '') + title} onClose={onClose} footer={<>
      {canDelete ? (confirmDel ? <><span className="dim">Delete this row?</span><Btn kind="danger" icon="trash" busy={busy} onClick={remove}>Delete</Btn><Btn onClick={() => setConfirmDel(false)}>Keep</Btn></> : <Btn kind="ghost" icon="trash" onClick={() => setConfirmDel(true)}>Delete</Btn>) : null}
      {moves.map((x) => <Btn key={x.name} icon="play" busy={busy} disabled={!isOnline()} title={isOnline() ? undefined : 'Needs a connection to Eagle Engine'} onClick={() => move(x.name)}>{x.label || x.name}</Btn>)}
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
      {hist && hist.length ? <div className="state-history"><div className="dim small">History</div>{hist.map((h, i) => <div key={i} className="small">{fmtWhen(h.at)} · {h.user || ''} · {(S!.transitions.find((x) => x.name === h.transition) || { label: h.transition }).label || h.transition}: {h.from || '—'} → {h.to}{h.note ? ' (' + h.note + ')' : ''}</div>)}</div> : null}
    </Modal>
  );
}

export default React.memo(TableScreen);
