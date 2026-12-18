// Board and calendar views of a table screen (SRS kanban / calendar components).
// Board: a column of cards per value of a column (its choices, the data model's states, else the values found);
// dragging a card to another column changes that value, or runs the transition between the two states.
// Calendar: a month of rows placed on a date column; a click opens the row.
import { useMemo, useState } from 'react';
import { AppSource, Screen, labelColumn } from '../source';
import type { Col, TableMeta } from '../local';
import { Btn, ErrorBox, Empty, useLoad, fmtCell, toast } from '../ui';

const enumChoices = (c: Col | undefined) => { const m = c ? /^(enum|set)\((.*)\)$/i.exec(c.columnType || '') : null; return m ? m[2].split(/,(?=')/).map((s) => s.replace(/^'|'$/g, '').replace(/''/g, "'")) : null; };
const keyOf = (meta: TableMeta, r: any) => meta.primaryKey.reduce((k: any, c) => { k[c] = r[c]; return k; }, {});
const sameKey = (meta: TableMeta, a: any, b: any) => meta.primaryKey.every((c) => String(a[c]) === String(b[c]));
// Up to three other columns shown on a card (short ones, not the board column or the title).
function cardCols(meta: TableMeta, skip: string[]): Col[] {
  return meta.columns.filter((c) => skip.indexOf(c.name) < 0 && !c.primary && !/blob|binary|text$|json/.test(c.type) && c.semantic !== 'signature' && ['created_at', 'updated_at', 'created_by', 'updated_by'].indexOf(c.name) < 0).slice(0, 3);
}
const titleOf = (c: Col) => c.label || c.name;

export function BoardView({ src, screen, meta, query, version, onOpen }: { src: AppSource; screen: Screen; meta: TableMeta; query: string; version: number; onOpen(r: any): void }) {
  const table = screen.table!;
  const col = (screen.board && screen.board.column) || '';
  const c = meta.columns.find((x) => x.name === col);
  const states = meta.behaviour && meta.behaviour.states && meta.behaviour.states.column === col ? meta.behaviour.states : null;
  const title = (screen.board && screen.board.title) || labelColumn(meta) || meta.primaryKey[0];
  const [tick, setTick] = useState(0);
  const [drag, setDrag] = useState<any>(null);
  const [over, setOver] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const data = useLoad(() => src.rows(table, { filters: screen.filters, q: query, limit: 1000 }), [src, table, query, version, tick]);
  const rows: any[] = data.data ? data.data.items : [];
  const lanes = useMemo(() => {
    const fixed = states ? states.states.map((s) => ({ value: s.name, label: s.label || s.name })) : (enumChoices(c) || []).map((v) => ({ value: v, label: v }));
    const out = fixed.slice();
    rows.forEach((r) => { const v = r[col] === null || r[col] === undefined ? '' : String(r[col]); if (!out.some((l) => l.value === v)) out.push({ value: v, label: v || '(none)' }); });
    return out;
  }, [rows, col, states, c]);
  if (!c) return <Empty icon="table">The board column {col} is not in {table}</Empty>;
  const others = cardCols(meta, [col, title]);
  const canMove = src.can('edit', table);

  const move = async (r: any, to: string) => {
    const from = r[col] === null || r[col] === undefined ? '' : String(r[col]);
    if (from === to) return;
    setBusy(true);
    try {
      if (states) {
        const t = states.transitions.find((x) => x.to === to && x.from.indexOf(from) >= 0);
        if (!t) throw new Error('No step leads from ' + (from || '(none)') + ' to ' + to);
        if (!t.allowed) throw new Error('You may not ' + (t.label || t.name));
        await src.transition(table, keyOf(meta, r), t.name);
      } else await src.update(table, keyOf(meta, r), { [col]: to === '' ? null : to });
      toast((r[title] !== undefined ? fmtCell(r[title]) : 'Row') + ' moved to ' + (to || '(none)'), 'ok');
      setTick(tick + 1);
    } catch (e: any) { toast(e.message || String(e), 'error'); } finally { setBusy(false); setDrag(null); setOver(null); }
  };

  return (
    <div className={'board' + (busy ? ' busy' : '')}>
      <ErrorBox error={data.error} />
      {lanes.map((l) => {
        const cards = rows.filter((r) => (r[col] === null || r[col] === undefined ? '' : String(r[col])) === l.value);
        return (
          <div key={l.value} className={'lane' + (over === l.value ? ' over' : '')} data-lane={l.value}
            onDragOver={(e) => { if (drag && canMove) { e.preventDefault(); setOver(l.value); } }} onDragLeave={() => setOver(null)}
            onDrop={(e) => { e.preventDefault(); if (drag) move(drag, l.value); }}>
            <div className="lane-head"><b>{l.label}</b><span className="count">{cards.length}</span></div>
            <div className="lane-cards">
              {cards.map((r) => (
                <div key={JSON.stringify(keyOf(meta, r))} className={'bcard' + (drag && sameKey(meta, drag, r) ? ' dragging' : '')} draggable={canMove}
                  onDragStart={(e) => { setDrag(r); e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', JSON.stringify(keyOf(meta, r))); } catch (x) { /* some browsers need data */ } }}
                  onDragEnd={() => { setDrag(null); setOver(null); }} onClick={() => onOpen(r)}>
                  <b>{fmtCell(r[title]) || '#' + meta.primaryKey.map((k) => r[k]).join('/')}</b>
                  {others.map((oc) => (r[oc.name] === null || r[oc.name] === undefined || r[oc.name] === '' ? null : <small key={oc.name}><span className="dim">{titleOf(oc)}</span> {fmtCell(r[oc.name])}</small>))}
                </div>
              ))}
              {!cards.length ? <div className="lane-empty">-</div> : null}
            </div>
          </div>
        );
      })}
      {data.data && data.data.total > rows.length ? <div className="dim small">Showing the first {rows.length} of {data.data.total} rows</div> : null}
    </div>
  );
}

const pad = (n: number) => ('0' + n).slice(-2);
const dayKey = (d: Date) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
// The local day of a date or date-time value.
function dayOf(v: any, c: Col): string | null {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v);
  if (c.type === 'date') { if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s; const d = new Date(s); return isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10); }
  const d = new Date(s); return isNaN(d.getTime()) ? null : dayKey(d);
}

export function CalendarView({ src, screen, meta, query, version, onOpen }: { src: AppSource; screen: Screen; meta: TableMeta; query: string; version: number; onOpen(r: any): void }) {
  const table = screen.table!;
  const col = (screen.calendar && screen.calendar.column) || '';
  const c = meta.columns.find((x) => x.name === col);
  const title = (screen.calendar && screen.calendar.title) || labelColumn(meta) || meta.primaryKey[0];
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const data = useLoad(() => src.rows(table, { filters: screen.filters, q: query, limit: 5000, orderBy: col }), [src, table, query, version, col]);
  if (!c) return <Empty icon="calendar">The calendar column {col} is not in {table}</Empty>;
  const byDay: Record<string, any[]> = {};
  (data.data ? data.data.items : []).forEach((r: any) => { const k = dayOf(r[col], c); if (k) (byDay[k] = byDay[k] || []).push(r); });
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const startOffset = (first.getDay() + 6) % 7; // weeks start on Monday (ISO 8601)
  const days: Date[] = [];
  for (let i = 0; i < 42; i++) days.push(new Date(first.getFullYear(), first.getMonth(), 1 - startOffset + i));
  const today = dayKey(new Date());
  const inMonth = Object.keys(byDay).filter((k) => k.slice(0, 7) === dayKey(first).slice(0, 7)).reduce((n, k) => n + byDay[k].length, 0);
  return (
    <div className="calendar">
      <div className="cal-head">
        <Btn icon="chevronLeft" title="Previous month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))} />
        <b className="cal-title">{month.toLocaleDateString(undefined, { year: 'numeric', month: 'long' })}</b>
        <Btn icon="chevronRight" title="Next month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))} />
        <Btn onClick={() => { const d = new Date(); setMonth(new Date(d.getFullYear(), d.getMonth(), 1)); }}>Today</Btn>
        <span className="grow" /><span className="dim small">{inMonth} row(s) this month</span>
      </div>
      <ErrorBox error={data.error} />
      <div className="cal-grid">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d} className="cal-dow">{d}</div>)}
        {days.map((d) => {
          const k = dayKey(d); const items = byDay[k] || [];
          return (
            <div key={k} className={'cal-day' + (d.getMonth() !== month.getMonth() ? ' out' : '') + (k === today ? ' today' : '')} data-day={k}>
              <span className="cal-num">{d.getDate()}</span>
              {items.slice(0, 4).map((r, i) => <button key={i} className="cal-item" title={fmtCell(r[title])} onClick={() => onOpen(r)}>{c.type !== 'date' ? <span className="dim">{new Date(r[col]).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })} </span> : null}{fmtCell(r[title]) || '#' + r[meta.primaryKey[0]]}</button>)}
              {items.length > 4 ? <span className="cal-more">+{items.length - 4}</span> : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
