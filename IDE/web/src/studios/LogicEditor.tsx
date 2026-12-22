// Visual logic editor: the steps of a Business Script as blocks. Drag blocks from the palette (or click them) into the
// flow, drag blocks to move them, and fill each block's sentence; values are built with the value editor (no code).
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { get } from '../api';
import { useLoad } from '../store';
import { loadChoices } from '../lib/choices';
import { Icon } from '@shared/icons';
import {
  Logic, Step, StepType, Expr, Field, Filter, STEP_TYPES, check, stepInfo, newStep, cloneStep, childLists, walk, OPS, FNS, FILTER_OPS, USER_FIELDS, exprText, txt
} from '../lib/logic';

export interface LogicLists { tables: string[]; activities: { code: string; name: string }[]; events: string[]; transitions?: Record<string, string[]> }
interface Ctx {
  readOnly: boolean; expert: boolean; problems: Record<string, string>; current: string | null; selected: string | null;
  lists: LogicLists; names: string[]; columns(table: string): string[];
  select(id: string | null): void; update(id: string, patch: any): void; remove(id: string): void; duplicate(id: string): void;
  move(id: string, dir: -1 | 1): void; drop(target: { list: Step[]; index: number }, data: string): void;
  collapsed: Record<string, boolean>; toggle(id: string): void;
}
const LogicCtx = React.createContext<Ctx | null>(null);
const useCtx = () => React.useContext(LogicCtx)!;

// ---------------------------------------------------------------- tree helpers (immutable updates)
function mapSteps(steps: Step[], fn: (s: Step) => Step | null): Step[] {
  const out: Step[] = [];
  steps.forEach((s) => {
    const r = fn(s);
    if (!r) return;
    out.push(mapChildren(r, (l) => mapSteps(l, fn)));
  });
  return out;
}
function mapChildren(s: Step, fn: (l: Step[]) => Step[]): Step {
  switch (s.t) {
    case 'if': return Object.assign({}, s, { branches: s.branches.map((b) => ({ cond: b.cond, steps: fn(b.steps) })), otherwise: s.otherwise ? fn(s.otherwise) : null });
    case 'each': case 'repeat': case 'while': return Object.assign({}, s, { steps: fn(s.steps) });
    case 'try': return Object.assign({}, s, { steps: fn(s.steps), onError: fn(s.onError) });
    default: return s;
  }
}
function findStep(steps: Step[], id: string): Step | null {
  let hit: Step | null = null;
  walk(steps, (s) => { if (s.id === id) hit = s; });
  return hit;
}

export default function LogicEditor({ logic, onChange, readOnly, expert, current, onProblems }: {
  logic: Logic; onChange(l: Logic): void; readOnly: boolean; expert: boolean; current: string | null; onProblems?(p: Record<string, string>): void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [filter, setFilter] = useState('');
  const tables = useLoad(() => get<{ items: { name: string }[] }>('/data/tables').then((r) => r.items.map((t) => t.name)).catch(() => [] as string[]), []);
  const acts = useLoad(() => get<{ items: { code: string; name: string }[] }>('/activities').then((r) => r.items.map((a) => ({ code: a.code, name: a.name }))).catch(() => []), []);
  const events = useLoad(() => get<{ items: { code: string }[] }>('/events').then((r) => r.items.map((e) => e.code)).catch(() => [] as string[]), []);
  const transitions = useLoad(() => loadChoices().then((c) => c.transitions), []);
  const [cols, setCols] = useState<Record<string, string[]>>({});
  const asked = useRef<Record<string, boolean>>({});
  const columns = (t: string) => {
    if (!t) return [];
    if (!asked.current[t]) { asked.current[t] = true; get<any>('/data/tables/' + encodeURIComponent(t)).then((d) => setCols((c) => Object.assign({}, c, { [t]: (d.columns || []).map((x: any) => x.name) }))).catch(() => undefined); }
    return cols[t] || [];
  };
  const names = useMemo(() => {
    const n: string[] = [];
    walk(logic.steps, (s) => { const x = (s as any).name; if (x && ['set', 'query', 'sequence', 'config', 'insert', 'call', 'each', 'repeat', 'try'].indexOf(s.t) >= 0 && n.indexOf(x) < 0) n.push(x); });
    return n;
  }, [logic]);

  const problems = useMemo(() => check(logic, { tables: tables.data || [], activities: (acts.data || []).map((a) => a.code) }), [logic, tables.data, acts.data]);
  const problemKey = JSON.stringify(problems);
  useEffect(() => { if (onProblems) onProblems(problems); }, [problemKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // The block being run by the debugger is scrolled into view.
  useEffect(() => { if (current) { const el = document.querySelector('.logic-block[data-step="' + current + '"]'); if (el) el.scrollIntoView({ block: 'nearest' }); } }, [current]);
  const set = (steps: Step[]) => onChange(Object.assign({}, logic, { steps }));
  const ctx: Ctx = {
    readOnly, expert, problems, current, selected, lists: { tables: tables.data || [], activities: acts.data || [], events: events.data || [], transitions: transitions.data || {} }, names, columns,
    select: setSelected,
    update: (id, patch) => set(mapSteps(logic.steps, (s) => (s.id === id ? Object.assign({}, s, patch) : s))),
    remove: (id) => { set(mapSteps(logic.steps, (s) => (s.id === id ? null : s))); if (selected === id) setSelected(null); },
    duplicate: (id) => {
      const insertAfter = (steps: Step[]): Step[] => { const i = steps.findIndex((s) => s.id === id); if (i >= 0) { const c = steps.slice(); c.splice(i + 1, 0, cloneStep(steps[i])); return c; } return steps.map((s) => mapChildren(s, insertAfter)); };
      set(insertAfter(logic.steps));
    },
    move: (id, dir) => {
      const mv = (steps: Step[]): Step[] => { const i = steps.findIndex((s) => s.id === id); if (i >= 0) { const j = i + dir; if (j < 0 || j >= steps.length) return steps; const c = steps.slice(); const [x] = c.splice(i, 1); c.splice(j, 0, x); return c; } return steps.map((s) => mapChildren(s, mv)); };
      set(mv(logic.steps));
    },
    // data: "new:<type>" (palette) or "move:<id>" (an existing block). The target list is matched by identity.
    drop: (target, data) => {
      let m: Step | null = null;
      if (data.indexOf('new:') === 0) m = newStep(data.slice(4) as StepType);
      else if (data.indexOf('move:') === 0) {
        const src = findStep(logic.steps, data.slice(5));
        if (!src) return;
        let inside = false;
        walk([src], (x) => { childLists(x).forEach((l) => { if (l === target.list) inside = true; }); });
        if (inside) return; // a block cannot go inside itself
        m = src;
      }
      if (!m) return;
      set(placeInto(logic.steps, target.list, target.index, m));
      setSelected(m.id);
    },    collapsed, toggle: (id) => setCollapsed((c) => Object.assign({}, c, { [id]: !c[id] }))
  };

  const groups = STEP_TYPES.filter((s) => (expert || !s.expert) && (!filter || (s.label + ' ' + s.hint).toLowerCase().indexOf(filter.toLowerCase()) >= 0))
    .reduce((g: Record<string, typeof STEP_TYPES>, s) => { (g[s.group] = g[s.group] || []).push(s); return g; }, {});
  const addAtEnd = (t: StepType) => {
    if (readOnly) return;
    const s = newStep(t);
    // After the selected block (in its own list); else at the end, before a final "Finish with result".
    if (selected && findStep(logic.steps, selected)) { set(insertAfter(logic.steps, selected, s)); setSelected(s.id); return; }
    const steps = logic.steps.slice();
    const last = steps.length && steps[steps.length - 1].t === 'return' ? steps.length - 1 : steps.length;
    steps.splice(last, 0, s);
    set(steps); setSelected(s.id);
  };
  return (
    <LogicCtx.Provider value={ctx}>
      <div className="logic">
        {!readOnly ? (
          <aside className="logic-palette">
            <div className="logic-search"><Icon name="search" size={13} /><input placeholder="Find a block" value={filter} onChange={(e) => setFilter(e.target.value)} /></div>
            {Object.keys(groups).map((g) => (
              <div key={g} className="logic-pgroup">
                <div className="logic-pgroup-label">{g}</div>
                {groups[g].map((s) => (
                  <button key={s.t} className={'logic-pitem c-' + s.color} draggable onDragStart={(e) => { e.dataTransfer.setData('text/eagle-logic', 'new:' + s.t); e.dataTransfer.effectAllowed = 'copyMove'; }}
                    onClick={() => addAtEnd(s.t)} title={s.hint + ' — drag into the flow, or click to add it after the selected block'}>
                    <Icon name={s.icon} size={15} /><span>{s.label}</span>
                  </button>
                ))}
              </div>
            ))}
          </aside>
        ) : null}
        <div className="logic-canvas" onClick={() => setSelected(null)}>
          <div className="logic-start"><Icon name="play" size={14} />Start · the activity's input is <b>input</b></div>
          <StepList steps={logic.steps} />
          <div className="logic-end"><Icon name="checkCircle" size={14} />End</div>
          <datalist id="logic-names">{names.map((n) => <option key={n} value={n} />)}</datalist>
          <datalist id="logic-tables">{(tables.data || []).map((n) => <option key={n} value={n} />)}</datalist>
          <datalist id="logic-activities">{(acts.data || []).map((a) => <option key={a.code} value={a.code}>{a.name}</option>)}</datalist>
          <datalist id="logic-events">{(events.data || []).map((n) => <option key={n} value={n} />)}</datalist>
        </div>
      </div>
    </LogicCtx.Provider>
  );
}

// Inserts step m at index of the list that is `target` (by identity), removing it from where it was.
function placeInto(root: Step[], target: Step[], index: number, m: Step): Step[] {
  const go = (steps: Step[]): Step[] => {
    const isTarget = steps === target;
    let list = steps;
    if (isTarget) {
      const before = list.slice(0, index).filter((s) => s.id === m.id).length;
      list = list.filter((s) => s.id !== m.id);
      list.splice(index - before, 0, m);
      return list.map((s) => (s === m ? s : mapChildrenSame(s, go)));
    }
    list = list.filter((s) => s.id !== m.id);
    return list.map((s) => mapChildrenSame(s, go));
  };
  return go(root);
}
// Like mapChildren, but hands the original child arrays to fn (so identity checks work) and keeps them when unchanged.
function mapChildrenSame(s: Step, fn: (l: Step[]) => Step[]): Step {
  const ls = childLists(s);
  if (!ls.length) return s;
  return mapChildren(s, (l) => fn(l));
}
function insertAfter(root: Step[], afterId: string, s: Step): Step[] {
  const go = (steps: Step[]): Step[] => {
    const i = steps.findIndex((x) => x.id === afterId);
    if (i >= 0) { const c = steps.slice(); c.splice(i + 1, 0, s); return c; }
    return steps.map((x) => mapChildren(x, go));
  };
  return go(root);
}

// ---------------------------------------------------------------- lists and blocks
function DropZone({ list, index, last }: { list: Step[]; index: number; last?: boolean }) {
  const c = useCtx();
  const [over, setOver] = useState(false);
  if (c.readOnly) return null;
  return (
    <div className={'logic-drop' + (over ? ' over' : '') + (last ? ' last' : '')}
      onDragOver={(e) => { if (e.dataTransfer.types.indexOf('text/eagle-logic') >= 0) { e.preventDefault(); setOver(true); } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); e.stopPropagation(); setOver(false); const d = e.dataTransfer.getData('text/eagle-logic'); if (d) c.drop({ list, index }, d); }}>
      {last && !list.length ? <span>Drop blocks here</span> : null}
    </div>
  );
}

function StepList({ steps }: { steps: Step[] }) {
  return (
    <div className="logic-list">
      <DropZone list={steps} index={0} last={!steps.length} />
      {steps.map((s, i) => <React.Fragment key={s.id}><Block step={s} /><DropZone list={steps} index={i + 1} /></React.Fragment>)}
    </div>
  );
}

function Block({ step }: { step: Step }) {
  const c = useCtx();
  const info = stepInfo(step.t);
  const problem = c.problems[step.id];
  const folded = !!c.collapsed[step.id];
  const u = (patch: any) => c.update(step.id, patch);
  return (
    <div className={'logic-block b-' + info.color + (c.selected === step.id ? ' sel' : '') + (c.current === step.id ? ' current' : '') + (problem ? ' bad' : '')} data-step={step.id}
      onClick={(e) => { e.stopPropagation(); c.select(step.id); }}>
      <div className="logic-head" draggable={!c.readOnly} onDragStart={(e) => { e.stopPropagation(); e.dataTransfer.setData('text/eagle-logic', 'move:' + step.id); e.dataTransfer.effectAllowed = 'move'; }}>
        <span className="grip" title="Drag to move"><Icon name="move" size={13} /></span>
        <Icon name={info.icon} size={15} className={'c-' + info.color} />
        <b>{info.label}</b>
        {folded ? <span className="logic-sum">{summary(step)}</span> : null}
        <span className="grow" />
        {problem ? <span className="logic-problem" title={problem}><Icon name="alert" size={13} />{problem}</span> : null}
        {childLists(step).length ? <button className="x" title={folded ? 'Expand' : 'Collapse'} onClick={(e) => { e.stopPropagation(); c.toggle(step.id); }}><Icon name={folded ? 'chevronRight' : 'chevronDown'} size={13} /></button> : null}
        {!c.readOnly ? <>
          <button className="x" title="Move up" onClick={(e) => { e.stopPropagation(); c.move(step.id, -1); }}><Icon name="chevronLeft" className="rot90" size={13} /></button>
          <button className="x" title="Move down" onClick={(e) => { e.stopPropagation(); c.move(step.id, 1); }}><Icon name="chevronRight" className="rot90" size={13} /></button>
          <button className="x" title="Duplicate" onClick={(e) => { e.stopPropagation(); c.duplicate(step.id); }}><Icon name="copy" size={13} /></button>
          <button className="x danger" title="Delete" onClick={(e) => { e.stopPropagation(); c.remove(step.id); }}><Icon name="trash" size={13} /></button>
        </> : null}
      </div>
      {!folded ? <div className="logic-body"><StepBody step={step} u={u} /></div> : null}
    </div>
  );
}

function summary(s: Step): string {
  switch (s.t) {
    case 'if': return 'if ' + exprText(s.branches[0] && s.branches[0].cond);
    case 'each': return s.name + ' in ' + exprText(s.list);
    case 'repeat': return exprText(s.times) + ' times';
    case 'while': return 'while ' + exprText(s.cond);
    case 'try': return s.steps.length + ' step(s)';
    default: return '';
  }
}

// ---------------------------------------------------------------- block sentences
function W({ children }: { children: React.ReactNode }) { return <span className="logic-word">{children}</span>; }
function NameIn({ value, onValue, placeholder }: { value: string; onValue(v: string): void; placeholder?: string }) {
  const c = useCtx();
  return <input className="logic-name" list="logic-names" disabled={c.readOnly} value={value} placeholder={placeholder || 'name'} onChange={(e) => onValue(e.target.value.replace(/\s+/g, '_'))} />;
}
function TextIn({ value, onValue, list, placeholder, wide }: { value: string; onValue(v: string): void; list?: string; placeholder?: string; wide?: boolean }) {
  const c = useCtx();
  return <input className={'logic-text' + (wide ? ' wide' : '')} list={list} disabled={c.readOnly} value={value} placeholder={placeholder} onChange={(e) => onValue(e.target.value)} />;
}
function Pick({ value, onValue, options, placeholder }: { value: string; onValue(v: string): void; options: { value: string; label: string }[]; placeholder?: string }) {
  const c = useCtx();
  return (
    <select className="logic-pick" disabled={c.readOnly} value={value} onChange={(e) => onValue(e.target.value)}>
      {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
      {options.some((o) => o.value === value) || !value ? null : <option value={value}>{value}</option>}
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}
function TablePick({ value, onValue }: { value: string; onValue(v: string): void }) {
  const c = useCtx();
  return <Pick value={value} onValue={onValue} placeholder="choose a table" options={c.lists.tables.map((t) => ({ value: t, label: t }))} />;
}

// The transitions the table's States declare; a table without states (or not in a data model) keeps a typed name.
function TransitionPick({ table, value, onValue }: { table: string; value: string; onValue(v: string): void }) {
  const c = useCtx();
  const list = (c.lists.transitions || {})[table] || [];
  if (!list.length) return <TextIn value={value} onValue={onValue} placeholder="transition (approve, ship…)" />;
  return <Pick value={value} onValue={onValue} placeholder="choose a transition" options={list.map((t) => ({ value: t, label: t }))} />;
}

function StepBody({ step: s, u }: { step: Step; u(p: any): void }) {
  const c = useCtx();
  switch (s.t) {
    case 'set': return <div className="logic-line"><W>Keep</W><ExprIn value={s.v} onValue={(v) => u({ v })} /><W>as</W><NameIn value={s.name} onValue={(name) => u({ name })} /></div>;
    case 'setField': return <div className="logic-line"><W>Set field</W><TextIn value={s.field} onValue={(field) => u({ field })} placeholder="field" /><W>of</W><NameIn value={s.name} onValue={(name) => u({ name })} /><W>to</W><ExprIn value={s.v} onValue={(v) => u({ v })} /></div>;
    case 'append': return <div className="logic-line"><W>Add</W><ExprIn value={s.v} onValue={(v) => u({ v })} /><W>to the list</W><NameIn value={s.name} onValue={(name) => u({ name })} /></div>;
    case 'if': return (
      <>
        {s.branches.map((b, i) => (
          <div key={i} className="logic-branch">
            <div className="logic-line">
              <W>{i ? 'Else, if' : 'If'}</W><ExprIn value={b.cond} onValue={(cond) => u({ branches: s.branches.map((x, k) => (k === i ? { cond, steps: x.steps } : x)) })} /><W>then</W>
              {i && !c.readOnly ? <button className="x" title="Remove this case" onClick={() => u({ branches: s.branches.filter((_, k) => k !== i) })}><Icon name="x" size={12} /></button> : null}
            </div>
            <div className="logic-nest"><StepList steps={b.steps} /></div>
          </div>
        ))}
        {s.otherwise ? <div className="logic-branch"><div className="logic-line"><W>Otherwise</W>{!c.readOnly ? <button className="x" title="Remove otherwise" onClick={() => u({ otherwise: null })}><Icon name="x" size={12} /></button> : null}</div><div className="logic-nest"><StepList steps={s.otherwise} /></div></div> : null}
        {!c.readOnly ? <div className="logic-line">
          <button className="logic-add" onClick={() => u({ branches: s.branches.concat([{ cond: { k: 'bool', v: true }, steps: [] }]) })}><Icon name="plus" size={12} />else if</button>
          {!s.otherwise ? <button className="logic-add" onClick={() => u({ otherwise: [] })}><Icon name="plus" size={12} />otherwise</button> : null}
        </div> : null}
      </>
    );
    case 'each': return <><div className="logic-line"><W>For each</W><NameIn value={s.name} onValue={(name) => u({ name })} /><W>in</W><ExprIn value={s.list} onValue={(list) => u({ list })} /></div><div className="logic-nest"><StepList steps={s.steps} /></div></>;
    case 'repeat': return <><div className="logic-line"><W>Repeat</W><ExprIn value={s.times} onValue={(times) => u({ times })} /><W>times, counting with</W><NameIn value={s.name} onValue={(name) => u({ name })} /></div><div className="logic-nest"><StepList steps={s.steps} /></div></>;
    case 'while': return <><div className="logic-line"><W>Repeat while</W><ExprIn value={s.cond} onValue={(cond) => u({ cond })} /><W>at most</W><input type="number" className="logic-num" disabled={c.readOnly} value={s.max} onChange={(e) => u({ max: Number(e.target.value) || 1000 })} /><W>times</W></div><div className="logic-nest"><StepList steps={s.steps} /></div></>;
    case 'stop': return <div className="logic-line dim"><W>Leave the loop this block is in</W></div>;
    case 'try': return <><div className="logic-line"><W>Try these steps</W></div><div className="logic-nest"><StepList steps={s.steps} /></div><div className="logic-line"><W>If one fails, keep the message as</W><NameIn value={s.name} onValue={(name) => u({ name })} /><W>and do</W></div><div className="logic-nest"><StepList steps={s.onError} /></div></>;
    case 'query': {
      const cols = c.columns(s.table);
      return (
        <>
          <div className="logic-line"><W>Find</W><Pick value={s.one ? 'one' : 'all'} onValue={(v) => u({ one: v === 'one' })} options={[{ value: 'all', label: 'rows' }, { value: 'one', label: 'the first row' }]} /><W>of</W><TablePick value={s.table} onValue={(table) => u({ table, filters: [], orderBy: '' })} /><W>and keep them as</W><NameIn value={s.name} onValue={(name) => u({ name })} /></div>
          {s.filters.map((f, i) => <FilterLine key={i} f={f} cols={cols} first={!i} onValue={(nf) => u({ filters: nf ? s.filters.map((x, k) => (k === i ? nf : x)) : s.filters.filter((_, k) => k !== i) })} />)}
          <div className="logic-line">
            {!c.readOnly ? <button className="logic-add" onClick={() => u({ filters: s.filters.concat([{ column: cols[0] || '', op: 'eq', v: txt('') }]) })}><Icon name="plus" size={12} />condition</button> : null}
            <W>ordered by</W><Pick value={s.orderBy} onValue={(orderBy) => u({ orderBy })} placeholder="(any order)" options={cols.map((x) => ({ value: x, label: x }))} />
            {s.orderBy ? <Pick value={s.desc ? 'desc' : 'asc'} onValue={(v) => u({ desc: v === 'desc' })} options={[{ value: 'asc', label: 'lowest first' }, { value: 'desc', label: 'highest first' }]} /> : null}
            {!s.one ? <><W>at most</W><input type="number" className="logic-num" disabled={c.readOnly} value={s.limit} onChange={(e) => u({ limit: Number(e.target.value) || 100 })} /><W>rows</W></> : null}
          </div>
        </>
      );
    }
    case 'insert': return <><div className="logic-line"><W>Add a row to</W><TablePick value={s.table} onValue={(table) => u({ table })} /><W>and keep the answer as</W><NameIn value={s.name} onValue={(name) => u({ name })} placeholder="(optional)" /></div><FieldsIn fields={s.values} cols={c.columns(s.table)} onValue={(values) => u({ values })} label="with" /></>;
    case 'update': return <><div className="logic-line"><W>Change the row of</W><TablePick value={s.table} onValue={(table) => u({ table })} /><W>with key</W><ExprIn value={s.key} onValue={(key) => u({ key })} /></div><FieldsIn fields={s.values} cols={c.columns(s.table)} onValue={(values) => u({ values })} label="set" /></>;
    case 'delete': return <div className="logic-line"><W>Delete the row of</W><TablePick value={s.table} onValue={(table) => u({ table })} /><W>with key</W><ExprIn value={s.key} onValue={(key) => u({ key })} /></div>;
    case 'transition': return <div className="logic-line"><W>Move the row of</W><TablePick value={s.table} onValue={(table) => u({ table })} /><W>with key</W><ExprIn value={s.key} onValue={(key) => u({ key })} /><W>through</W><TransitionPick table={s.table} value={s.transition} onValue={(transition) => u({ transition })} /><W>note</W><ExprIn value={s.note} onValue={(note) => u({ note })} /></div>;
    case 'sequence': return <div className="logic-line"><W>Take the next number of sequence</W><TextIn value={s.sequence} onValue={(sequence) => u({ sequence })} placeholder="e.g. sales_order" /><W>as</W><NameIn value={s.name} onValue={(name) => u({ name })} /></div>;
    case 'call': return <><div className="logic-line"><W>Run activity</W><TextIn value={s.activity} onValue={(activity) => u({ activity })} list="logic-activities" placeholder="activity code" /><W>and keep its result as</W><NameIn value={s.name} onValue={(name) => u({ name })} placeholder="(optional)" /></div><FieldsIn fields={s.args} onValue={(args) => u({ args })} label="with input" /></>;
    case 'publish': return <><div className="logic-line"><W>Publish event</W><TextIn value={s.event} onValue={(event) => u({ event })} list="logic-events" placeholder="e.g. order.created" /></div><FieldsIn fields={s.payload} onValue={(payload) => u({ payload })} label="with data" /></>;
    case 'config': return <div className="logic-line"><W>Read the</W><Pick value={s.domain} onValue={(domain) => u({ domain })} options={[{ value: 'erp', label: 'ERP' }, { value: 'mes', label: 'MES' }]} /><W>settings</W><TextIn value={s.section} onValue={(section) => u({ section })} placeholder="section (optional)" /><W>as</W><NameIn value={s.name} onValue={(name) => u({ name })} /></div>;
    case 'log': return <div className="logic-line"><W>Write</W><Pick value={s.level} onValue={(level) => u({ level })} options={[{ value: 'info', label: 'information' }, { value: 'warn', label: 'a warning' }, { value: 'error', label: 'an error' }]} /><ExprIn value={s.v} onValue={(v) => u({ v })} /><W>to the log</W></div>;
    case 'progress': return <div className="logic-line"><W>Report progress</W><ExprIn value={s.v} onValue={(v) => u({ v })} /><W>%</W></div>;
    case 'wait': return <div className="logic-line"><W>Wait</W><ExprIn value={s.ms} onValue={(ms) => u({ ms })} /><W>milliseconds</W></div>;
    case 'fail': return <div className="logic-line"><W>Stop with the error</W><ExprIn value={s.v} onValue={(v) => u({ v })} /></div>;
    case 'return': return <div className="logic-line"><W>Finish with the result</W><ExprIn value={s.v} onValue={(v) => u({ v })} /></div>;
    case 'note': return <textarea className="logic-note" disabled={c.readOnly} value={s.text} placeholder="What these steps are for" onChange={(e) => u({ text: e.target.value })} />;
    case 'code': return <textarea className="logic-code" disabled={c.readOnly || !c.expert} value={s.src} placeholder="JavaScript (expert)" spellCheck={false} onChange={(e) => u({ src: e.target.value })} />;
    default: return null;
  }
}

function FilterLine({ f, cols, first, onValue }: { f: Filter; cols: string[]; first: boolean; onValue(f: Filter | null): void }) {
  const c = useCtx();
  const noValue = FILTER_OPS.some((o) => o.op === f.op && o.noValue);
  return (
    <div className="logic-line logic-sub">
      <W>{first ? 'where' : 'and'}</W>
      <Pick value={f.column} onValue={(column) => onValue(Object.assign({}, f, { column }))} placeholder="column" options={cols.map((x) => ({ value: x, label: x }))} />
      <Pick value={f.op} onValue={(op) => onValue(Object.assign({}, f, { op }))} options={FILTER_OPS.map((o) => ({ value: o.op, label: o.label }))} />
      {!noValue ? <ExprIn value={f.v} onValue={(v) => onValue(Object.assign({}, f, { v }))} /> : null}
      {!c.readOnly ? <button className="x" title="Remove condition" onClick={() => onValue(null)}><Icon name="x" size={12} /></button> : null}
    </div>
  );
}

function FieldsIn({ fields, cols, onValue, label }: { fields: Field[]; cols?: string[]; onValue(f: Field[]): void; label: string }) {
  const c = useCtx();
  const free = (cols || []).filter((x) => !fields.some((f) => f.key === x));
  return (
    <>
      {fields.map((f, i) => (
        <div key={i} className="logic-line logic-sub">
          <W>{i ? 'and' : label}</W>
          {cols && cols.length ? <Pick value={f.key} onValue={(key) => onValue(fields.map((x, k) => (k === i ? { key, v: x.v } : x)))} options={cols.map((x) => ({ value: x, label: x }))} />
            : <TextIn value={f.key} onValue={(key) => onValue(fields.map((x, k) => (k === i ? { key, v: x.v } : x)))} placeholder="field" />}
          <W>=</W><ExprIn value={f.v} onValue={(v) => onValue(fields.map((x, k) => (k === i ? { key: x.key, v } : x)))} />
          {!c.readOnly ? <button className="x" title="Remove" onClick={() => onValue(fields.filter((_, k) => k !== i))}><Icon name="x" size={12} /></button> : null}
        </div>
      ))}
      {!c.readOnly ? <div className="logic-line logic-sub"><button className="logic-add" onClick={() => onValue(fields.concat([{ key: free[0] || (cols && cols.length ? '' : 'field'), v: txt('') }]))}><Icon name="plus" size={12} />{fields.length ? 'field' : label + ' a field'}</button></div> : null}
    </>
  );
}

// ---------------------------------------------------------------- values
const KINDS: { k: Expr['k']; label: string; icon: string; expert?: boolean }[] = [
  { k: 'text', label: 'Text', icon: 'type' }, { k: 'num', label: 'Number', icon: 'hash' }, { k: 'bool', label: 'Yes / no', icon: 'check' }, { k: 'empty', label: 'Empty', icon: 'x' },
  { k: 'input', label: 'Input field', icon: 'download' }, { k: 'var', label: 'Kept value', icon: 'pin' }, { k: 'user', label: 'Current user', icon: 'user' },
  { k: 'op', label: 'Calculate / compare', icon: 'sigma' }, { k: 'not', label: 'Not', icon: 'x' }, { k: 'fn', label: 'Function', icon: 'wand' },
  { k: 'obj', label: 'Record', icon: 'braces' }, { k: 'list', label: 'List', icon: 'list' }, { k: 'code', label: 'JavaScript', icon: 'code', expert: true }
];
function blank(k: Expr['k'], prev: Expr): Expr {
  switch (k) {
    case 'text': return { k, v: prev.k === 'num' ? String(prev.v) : '' };
    case 'num': return { k, v: prev.k === 'text' && isFinite(Number(prev.v)) ? Number(prev.v) : 0 };
    case 'bool': return { k, v: true };
    case 'empty': return { k };
    case 'input': return { k, path: '' };
    case 'var': return { k, name: '' };
    case 'user': return { k, field: 'username' };
    case 'op': return { k, op: '==', a: prev, b: txt('') };
    case 'not': return { k, a: prev };
    case 'fn': return { k, fn: 'round', args: [prev, { k: 'num', v: 2 }] };
    case 'obj': return { k, fields: [] };
    case 'list': return { k, items: [] };
    default: return { k: 'code', src: '' };
  }
}

export function ExprIn({ value, onValue }: { value: Expr; onValue(e: Expr): void }) {
  const c = useCtx();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const v = value || txt('');
  // Simple values are typed in place; the rest open the value editor.
  const inline = v.k === 'text' || v.k === 'num';
  return (
    <span className="logic-expr" ref={ref} onClick={(e) => e.stopPropagation()}>
      {inline ? (
        <span className={'logic-chip k-' + v.k}>
          <button className="logic-kind" title="Change the kind of value" disabled={c.readOnly} onClick={() => setOpen(!open)}><Icon name={v.k === 'num' ? 'hash' : 'type'} size={11} /></button>
          <input className={v.k === 'num' ? 'logic-num' : 'logic-val'} type={v.k === 'num' ? 'number' : 'text'} disabled={c.readOnly} value={v.k === 'num' ? String(v.v) : v.v}
            size={Math.max(4, Math.min(40, String(v.k === 'num' ? v.v : v.v).length + 1))}
            onChange={(e) => onValue(v.k === 'num' ? { k: 'num', v: Number(e.target.value) } : { k: 'text', v: e.target.value })} />
        </span>
      ) : <button className={'logic-chip k-' + v.k} disabled={c.readOnly && false} onClick={() => setOpen(!open)} title={exprText(v)}>{exprText(v)}</button>}
      {open ? <div className="logic-pop"><ExprEditor value={v} onValue={onValue} /></div> : null}
    </span>
  );
}

function ExprEditor({ value: v, onValue }: { value: Expr; onValue(e: Expr): void }) {
  const c = useCtx();
  return (
    <div className="logic-exed">
      <div className="logic-kinds">
        {KINDS.filter((k) => c.expert || !k.expert).map((k) => <button key={k.k} className={v.k === k.k ? 'on' : ''} disabled={c.readOnly} onClick={() => onValue(blank(k.k, v))}><Icon name={k.icon} size={12} />{k.label}</button>)}
      </div>
      <div className="logic-exbody">
        {v.k === 'text' ? <textarea className="logic-val" disabled={c.readOnly} value={v.v} onChange={(e) => onValue({ k: 'text', v: e.target.value })} /> : null}
        {v.k === 'num' ? <input type="number" className="logic-num" disabled={c.readOnly} value={v.v} onChange={(e) => onValue({ k: 'num', v: Number(e.target.value) })} /> : null}
        {v.k === 'bool' ? <Pick value={v.v ? 'yes' : 'no'} onValue={(x) => onValue({ k: 'bool', v: x === 'yes' })} options={[{ value: 'yes', label: 'yes (true)' }, { value: 'no', label: 'no (false)' }]} /> : null}
        {v.k === 'empty' ? <span className="dim">No value (null)</span> : null}
        {v.k === 'input' ? <div className="logic-line"><W>field of the input</W><TextIn value={v.path} onValue={(path) => onValue({ k: 'input', path })} placeholder="e.g. qty or order.customer (empty: whole input)" wide /></div> : null}
        {v.k === 'var' ? <div className="logic-line"><W>value</W><NameIn value={v.name} onValue={(name) => onValue({ k: 'var', name, path: v.path })} /><W>field</W><TextIn value={v.path || ''} onValue={(path) => onValue({ k: 'var', name: v.name, path: path || undefined })} placeholder="(optional) e.g. qty" /></div> : null}
        {v.k === 'user' ? <Pick value={v.field} onValue={(field) => onValue({ k: 'user', field })} options={USER_FIELDS} /> : null}
        {v.k === 'op' ? <div className="logic-line"><ExprIn value={v.a} onValue={(a) => onValue({ k: 'op', op: v.op, a, b: v.b })} /><Pick value={v.op} onValue={(op) => onValue({ k: 'op', op, a: v.a, b: v.b })} options={OPS.map((o) => ({ value: o.op, label: o.label }))} /><ExprIn value={v.b} onValue={(b) => onValue({ k: 'op', op: v.op, a: v.a, b })} /></div> : null}
        {v.k === 'not' ? <div className="logic-line"><W>not</W><ExprIn value={v.a} onValue={(a) => onValue({ k: 'not', a })} /></div> : null}
        {v.k === 'fn' ? (() => { const f = FNS.find((x) => x.fn === v.fn) || FNS[0]; return (
          <div className="logic-line"><Pick value={v.fn} onValue={(fn) => { const nf = FNS.find((x) => x.fn === fn) || FNS[0]; onValue({ k: 'fn', fn, args: nf.args.map((_, i) => v.args[i] || txt('')) }); }} options={FNS.map((x) => ({ value: x.fn, label: x.label }))} />
            {f.args.map((a, i) => <React.Fragment key={i}><W>{a}</W><ExprIn value={v.args[i] || txt('')} onValue={(x) => onValue({ k: 'fn', fn: v.fn, args: f.args.map((_, j) => (j === i ? x : v.args[j] || txt(''))) })} /></React.Fragment>)}
          </div>); })() : null}
        {v.k === 'obj' ? <FieldsIn fields={v.fields} onValue={(fields) => onValue({ k: 'obj', fields })} label="field" /> : null}
        {v.k === 'list' ? <div className="logic-line">{v.items.map((x, i) => <span key={i} className="logic-item"><ExprIn value={x} onValue={(n) => onValue({ k: 'list', items: v.items.map((y, j) => (j === i ? n : y)) })} />{!c.readOnly ? <button className="x" onClick={() => onValue({ k: 'list', items: v.items.filter((_, j) => j !== i) })}><Icon name="x" size={11} /></button> : null}</span>)}
          {!c.readOnly ? <button className="logic-add" onClick={() => onValue({ k: 'list', items: v.items.concat([txt('')]) })}><Icon name="plus" size={12} />item</button> : null}</div> : null}
        {v.k === 'code' ? <input className="logic-text wide mono" disabled={c.readOnly || !c.expert} value={v.src} onChange={(e) => onValue({ k: 'code', src: e.target.value })} placeholder="JavaScript expression" /> : null}
      </div>
      <div className="logic-exprev dim small">{exprText(v)}</div>
    </div>
  );
}
