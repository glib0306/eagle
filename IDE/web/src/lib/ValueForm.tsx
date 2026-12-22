// Visual data editor: inputs, payloads, configurations and expected results as a form (named fields with a kind:
// text, number, yes/no, date, empty, list or group), instead of JSON typed by hand. With declared arguments the
// fields are named and typed already. Expert mode adds a JSON switch to type the value instead.
import { useEffect, useState } from 'react';
import { Icon } from '@shared/icons';
import { useExpert } from './expert';

export interface FormArg { name: string; type?: string; required?: boolean; description?: string; default?: any; choices?: string[] }
type Kind = 'text' | 'number' | 'bool' | 'date' | 'empty' | 'list' | 'group';
const KINDS: { k: Kind; label: string }[] = [
  { k: 'text', label: 'Text' }, { k: 'number', label: 'Number' }, { k: 'bool', label: 'Yes / no' }, { k: 'date', label: 'Date' },
  { k: 'empty', label: 'Empty' }, { k: 'list', label: 'List' }, { k: 'group', label: 'Group of fields' }
];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export function kindOf(v: any, argType?: string): Kind {
  if (v === null || v === undefined) return argType ? kindOfArg(argType) : 'empty';
  if (Array.isArray(v)) return 'list';
  if (typeof v === 'object') return 'group';
  if (typeof v === 'number') return 'number';
  if (typeof v === 'boolean') return 'bool';
  return argType === 'date' || DATE.test(String(v)) ? 'date' : 'text';
}
function kindOfArg(t: string): Kind { return t === 'number' || t === 'integer' ? 'number' : t === 'boolean' ? 'bool' : t === 'date' ? 'date' : t === 'object' ? 'group' : t === 'array' ? 'list' : 'text'; }
export function blank(k: Kind): any {
  switch (k) { case 'number': return 0; case 'bool': return false; case 'date': return new Date().toISOString().slice(0, 10); case 'empty': return null; case 'list': return []; case 'group': return {}; default: return ''; }
}
// The value kept when its kind changes (a number typed as text stays that number, and so on).
function convert(v: any, k: Kind): any {
  if (k === 'text') return v === null || v === undefined || typeof v === 'object' ? '' : String(v);
  if (k === 'number') { const n = Number(v); return typeof v !== 'object' && v !== '' && isFinite(n) ? n : 0; }
  if (k === 'bool') return v === true || v === 'true' || v === 1;
  if (k === 'date') return typeof v === 'string' && DATE.test(v) ? v : blank('date');
  if (k === 'list') return Array.isArray(v) ? v : v === null || v === undefined || v === '' ? [] : [v];
  if (k === 'group') return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  return null;
}

function NumberIn({ value, onValue, disabled }: { value: number; onValue(v: number): void; disabled?: boolean }) {
  const [t, setT] = useState(String(value));
  useEffect(() => { if (Number(t) !== value) setT(String(value)); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  return <input className="vf-in vf-num" type="number" disabled={disabled} value={t} onChange={(e) => { setT(e.target.value); const n = Number(e.target.value); if (e.target.value.trim() !== '' && isFinite(n)) onValue(n); }} />;
}

function Scalar({ k, value, onValue, disabled }: { k: Kind; value: any; onValue(v: any): void; disabled?: boolean }) {
  switch (k) {
    case 'number': return <NumberIn value={typeof value === 'number' ? value : 0} onValue={onValue} disabled={disabled} />;
    case 'bool': return <select className="vf-in" disabled={disabled} value={value ? '1' : ''} onChange={(e) => onValue(!!e.target.value)}><option value="1">yes</option><option value="">no</option></select>;
    case 'date': return <input className="vf-in" type="date" disabled={disabled} value={value || ''} onChange={(e) => onValue(e.target.value)} />;
    case 'empty': return <span className="dim small">empty</span>;
    default: return <input className="vf-in vf-text" disabled={disabled} value={value === null || value === undefined ? '' : String(value)} onChange={(e) => onValue(e.target.value)} />;
  }
}

function KindPick({ k, onKind, disabled, fixed }: { k: Kind; onKind(k: Kind): void; disabled?: boolean; fixed?: boolean }) {
  if (fixed) return <span className="vf-kind dim small">{(KINDS.find((x) => x.k === k) || KINDS[0]).label}</span>;
  return <select className="vf-in vf-kind" disabled={disabled} value={k} title="Kind of value" onChange={(e) => onKind(e.target.value as Kind)}>{KINDS.map((x) => <option key={x.k} value={x.k}>{x.label}</option>)}</select>;
}

// One value of any kind; lists and groups open below it.
export function ValueEditor({ value, onValue, disabled, argType, depth = 0 }: { value: any; onValue(v: any): void; disabled?: boolean; argType?: string; depth?: number }) {
  const k = kindOf(value, argType);
  if (k === 'group') return <GroupEditor value={value || {}} onValue={onValue} disabled={disabled} depth={depth + 1} />;
  if (k === 'list') {
    const list: any[] = Array.isArray(value) ? value : [];
    return <div className="vf-list">
      {list.map((x, i) => { const xk = kindOf(x); return <div key={i} className="vf-row">
        <span className="vf-name dim">{i + 1}</span>
        <KindPick k={xk} disabled={disabled} onKind={(nk) => onValue(list.map((y, j) => (j === i ? convert(y, nk) : y)))} />
        <span className="vf-val">{xk === 'group' || xk === 'list' ? null : <Scalar k={xk} value={x} disabled={disabled} onValue={(v) => onValue(list.map((y, j) => (j === i ? v : y)))} />}</span>
        {!disabled ? <button className="x" title="Remove" onClick={() => onValue(list.filter((_, j) => j !== i))}><Icon name="trash" size={11} /></button> : null}
        {xk === 'group' || xk === 'list' ? <div className="vf-sub"><ValueEditor value={x} disabled={disabled} depth={depth + 1} onValue={(v) => onValue(list.map((y, j) => (j === i ? v : y)))} /></div> : null}
      </div>; })}
      {!disabled ? <button className="xb-add" onClick={() => onValue(list.concat([list.length ? blank(kindOf(list[list.length - 1])) : '']))}><Icon name="plus" size={11} /> item</button> : null}
    </div>;
  }
  return <Scalar k={k} value={value} onValue={onValue} disabled={disabled} />;
}

// A field's name; the change is kept when the field is left (or Enter), so typing does not move the row.
function NameIn({ name, onName, taken, disabled }: { name: string; onName(n: string): void; taken(n: string): boolean; disabled?: boolean }) {
  const [t, setT] = useState(name);
  useEffect(() => setT(name), [name]);
  const done = () => { const x = t.trim(); if (x && x !== name && !taken(x)) onName(x); else setT(name); };
  return <input className="vf-in vf-name mono" disabled={disabled} value={t} onChange={(e) => setT(e.target.value.replace(/\s/g, '_'))} onBlur={done} onKeyDown={(e) => { if (e.key === 'Enter') done(); }} />;
}

function GroupEditor({ value, onValue, disabled, args, depth }: { value: Record<string, any>; onValue(v: Record<string, any>): void; disabled?: boolean; args?: FormArg[]; depth: number }) {
  const [draft, setDraft] = useState('');
  const declared = (args || []).map((a) => a.name);
  const names = declared.concat(Object.keys(value).filter((n) => declared.indexOf(n) < 0));
  const setKey = (n: string, v: any) => { const o = Object.assign({}, value); if (v === undefined) delete o[n]; else o[n] = v; onValue(o); };
  const rename = (from: string, to: string) => { const o: Record<string, any> = {}; Object.keys(value).forEach((x) => { o[x === from ? to : x] = value[x]; }); onValue(o); };
  return <div className={'vf-group' + (depth > 1 ? ' vf-nested' : '')}>
    {names.map((n) => {
      const a = (args || []).find((x) => x.name === n);
      const has = Object.prototype.hasOwnProperty.call(value, n);
      const v = value[n];
      const k = has ? kindOf(v, a && a.type) : a && a.type ? kindOfArg(a.type) : 'text';
      const fixed = !!(a && a.type && a.type !== 'any');
      return <div key={n} className={'vf-row' + (a && !has ? ' vf-unset' : '')}>
        {a ? <span className="vf-name" title={a.description || undefined}>{n}{a.required ? <b className="c-red"> *</b> : null}</span>
          : <NameIn name={n} disabled={disabled} taken={(t) => Object.prototype.hasOwnProperty.call(value, t)} onName={(t) => rename(n, t)} />}
        <KindPick k={k} fixed={fixed} disabled={disabled} onKind={(nk) => setKey(n, convert(v, nk))} />
        <span className="vf-val">{k === 'group' || k === 'list' ? (!has && !disabled ? <button className="xb-add" onClick={() => setKey(n, blank(k))}>set</button> : null)
          : a && a.choices && k === 'text' ? <select className="vf-in" disabled={disabled} value={has ? String(v) : ''} onChange={(e) => setKey(n, e.target.value || undefined)}><option value="">(choose)</option>{(has && a.choices.indexOf(String(v)) < 0 ? [String(v)] : []).concat(a.choices).map((o) => <option key={o} value={o}>{o}</option>)}</select>
          : <Scalar k={k} value={has ? v : a && a.default !== undefined ? a.default : blank(k)} disabled={disabled} onValue={(x) => setKey(n, x)} />}
          {a && a.description ? <small className="dim vf-hint">{a.description}</small> : null}</span>
        {!disabled && has ? <button className="x" title={a ? 'Leave out' : 'Remove'} onClick={() => setKey(n, undefined)}><Icon name={a ? 'x' : 'trash'} size={11} /></button> : null}
        {has && (k === 'group' || k === 'list') ? <div className="vf-sub"><ValueEditor value={v} disabled={disabled} depth={depth} onValue={(x) => setKey(n, x)} /></div> : null}
      </div>;
    })}
    {!names.length ? <div className="dim small">No fields.</div> : null}
    {!disabled ? <div className="vf-row vf-new">
      <input className="vf-in vf-name mono" value={draft} placeholder="new field" onChange={(e) => setDraft(e.target.value.replace(/\s/g, '_'))} onKeyDown={(e) => { if (e.key === 'Enter' && draft && names.indexOf(draft) < 0) { setKey(draft, ''); setDraft(''); } }} />
      <button className="xb-add" disabled={!draft || names.indexOf(draft) >= 0} onClick={() => { setKey(draft, ''); setDraft(''); }}><Icon name="plus" size={11} /> field</button>
    </div> : null}
  </div>;
}

// The form for a whole value (usually a group of fields). value: the data; onValue: called with the changed data.
export default function ValueForm({ value, onValue, readOnly, args, rows }: { value: any; onValue?: (v: any) => void; readOnly?: boolean; args?: FormArg[]; rows?: number }) {
  const expert = useExpert();
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const v = value === undefined ? {} : value;
  const dis = readOnly || !onValue;
  const set = (x: any) => { if (onValue) onValue(x); };
  const isGroup = v && typeof v === 'object' && !Array.isArray(v);
  return (
    <div className="vf">
      {expert && !dis ? <div className="vf-bar"><span className="grow" /><button className={'xb-mode' + (text !== null ? ' on' : '')} title="Type the value as JSON (expert)" onClick={() => { setErr(null); setText(text === null ? JSON.stringify(v, null, 2) : null); }}>JSON</button></div> : null}
      {text !== null ? <div className="jsonbox"><textarea spellCheck={false} rows={rows || 6} value={text} onChange={(e) => {
        setText(e.target.value);
        try { const x = e.target.value.trim() ? JSON.parse(e.target.value) : {}; setErr(null); set(x); } catch (x: any) { setErr(x.message); }
      }} />{err ? <small className="err">{err}</small> : null}</div>
        : isGroup || args ? <GroupEditor value={isGroup ? v : {}} onValue={set} disabled={dis} args={args} depth={1} />
          : <div className="vf-row"><KindPick k={kindOf(v)} disabled={dis} onKind={(k) => set(convert(v, k))} /><span className="vf-val"><ValueEditor value={v} onValue={set} disabled={dis} /></span></div>}
    </div>
  );
}
