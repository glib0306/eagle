// Decision table cells without typing tests: a condition cell is a choice (any, =, ≠, <, ≤, >, ≥, between, one of,
// not one of, empty) with values for the input's type; a result cell is a value, a calculation built with blocks, or
// nothing. They read and write the DMN text Eagle Engine runs (ecu/dmn.js: "-", "< 10", "[1..10]", "\"a\",\"b\"",
// "not(...)", "null"); a cell written by hand that has no visual form is shown as its text (expert mode edits it).
import { useState } from 'react';
import ExprBuilder, { ExprField } from './ExprBuilder';
import { useExpert } from './expert';

export type DmnType = '' | 'number' | 'string' | 'boolean' | 'date' | undefined;
type Kind = 'any' | '=' | '!=' | '<' | '<=' | '>' | '>=' | 'between' | 'oneof' | 'notoneof' | 'null';
interface Test { kind: Kind; values: string[]; lo?: boolean; hi?: boolean }

const KINDS: { k: Kind; label: string; num?: boolean }[] = [
  { k: 'any', label: 'any value' }, { k: '=', label: '=' }, { k: '!=', label: '≠' },
  { k: '<', label: '<', num: true }, { k: '<=', label: '≤', num: true }, { k: '>', label: '>', num: true }, { k: '>=', label: '≥', num: true },
  { k: 'between', label: 'between', num: true }, { k: 'oneof', label: 'one of' }, { k: 'notoneof', label: 'not one of' }, { k: 'null', label: 'empty' }
];

const STR = /^"((?:[^"\\]|\\.)*)"$/;
const NUM = /^-?\d+(\.\d+)?$/;
// A literal of the cell text -> its value as shown (text without quotes), or null when it is not a literal.
function lit(s: string): string | null {
  const t = s.trim();
  const m = STR.exec(t);
  if (m) return m[1].replace(/\\(.)/g, '$1');
  if (NUM.test(t) || t === 'true' || t === 'false') return t;
  return null;
}
// A value as shown -> a literal for the column type (numbers and yes/no bare, everything else quoted).
function toLit(v: string, type: DmnType): string {
  const t = v.trim();
  if (type === 'number' || (!type && NUM.test(t))) return NUM.test(t) ? t : '0';
  if (type === 'boolean' || (!type && (t === 'true' || t === 'false'))) return t === 'true' ? 'true' : 'false';
  return '"' + t.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}
function splitTop(s: string): string[] {
  const out: string[] = []; let cur = ''; let q = false;
  for (let i = 0; i < s.length; i++) { const c = s[i]; if (c === '"' && s[i - 1] !== '\\') q = !q; if (!q && c === ',') { out.push(cur.trim()); cur = ''; continue; } cur += c; }
  out.push(cur.trim());
  return out;
}
const RANGE = /^([[(\]])\s*(.+?)\s*\.\.\s*(.+?)\s*([\])[])$/;
const CMP = /^(<=|>=|!=|<|>|=)\s*(.+)$/;

export function parseTest(src: string): Test | null {
  const s = (src || '').trim();
  if (s === '' || s === '-') return { kind: 'any', values: [] };
  if (s === 'null') return { kind: 'null', values: [] };
  const not = /^not\s*\(([\s\S]*)\)$/.exec(s);
  if (not) { const vs = splitTop(not[1]).map(lit); return vs.every((v) => v !== null) ? { kind: 'notoneof', values: vs as string[] } : null; }
  const r = RANGE.exec(s);
  if (r) { const a = lit(r[2]); const b = lit(r[3]); return a !== null && b !== null ? { kind: 'between', values: [a, b], lo: r[1] === '[', hi: r[4] === ']' } : null; }
  const parts = splitTop(s);
  if (parts.length > 1) { const vs = parts.map(lit); return vs.every((v) => v !== null) ? { kind: 'oneof', values: vs as string[] } : null; }
  const c = CMP.exec(s);
  if (c) { const v = lit(c[2]); return v !== null ? { kind: (c[1] === '=' ? '=' : c[1]) as Kind, values: [v] } : null; }
  const v = lit(s);
  return v !== null ? { kind: '=', values: [v] } : null;
}

export function printTest(t: Test, type: DmnType): string {
  const v = (i: number) => toLit(t.values[i] || '', type);
  switch (t.kind) {
    case 'any': return '-';
    case 'null': return 'null';
    case '=': return v(0);
    case 'between': return (t.lo === false ? '(' : '[') + v(0) + '..' + v(1) + (t.hi === false ? ')' : ']');
    case 'oneof': return t.values.length ? t.values.map((_, i) => v(i)).join(',') : '-';
    case 'notoneof': return t.values.length ? 'not(' + t.values.map((_, i) => v(i)).join(',') + ')' : '-';
    default: return t.kind + ' ' + v(0);
  }
}

// A value typed into a cell: kept as typed while the field has the focus, saved when it is left (or on Enter), so a
// half-typed number or list is never turned into something else.
function ValueIn({ value, type, onValue, disabled, list }: { value: string; type: DmnType; onValue(v: string): void; disabled?: boolean; list?: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  if (!list && type === 'boolean') return <select className="dt-v" value={value === 'true' ? 'true' : 'false'} disabled={disabled} onChange={(e) => onValue(e.target.value)}><option value="true">yes</option><option value="false">no</option></select>;
  const commit = () => { if (draft !== null && draft !== value) onValue(draft); setDraft(null); };
  return <input className="dt-v" type={list ? 'text' : type === 'number' ? 'number' : type === 'date' ? 'date' : 'text'} value={draft === null ? value : draft} disabled={disabled}
    placeholder={list ? 'a, b, c' : undefined} title={list ? 'Values separated by commas' : undefined}
    onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit(); }} />;
}

// A condition cell.
export function TestCell({ value, type, onValue, disabled }: { value: string; type: DmnType; onValue(v: string): void; disabled?: boolean }) {
  const expert = useExpert();
  const [text, setText] = useState(false);
  const t = parseTest(value);
  if (!t || (expert && text)) {
    return <span className="dt-cellbox">
      <input className="dt-cell mono" value={value} disabled={disabled || !expert} title={!t ? 'Written by hand: turn on expert mode to change it, or choose a test' : undefined} onChange={(e) => onValue(e.target.value)} />
      {!disabled ? <select className="dt-k" value="" title="Choose a test instead" onChange={(e) => { if (e.target.value) { setText(false); onValue(printTest({ kind: e.target.value as Kind, values: [''] }, type)); } }}><option value="">…</option>{KINDS.map((k) => <option key={k.k} value={k.k}>{k.label}</option>)}</select> : null}
    </span>;
  }
  const set = (p: Partial<Test>) => onValue(printTest(Object.assign({}, t, p), type));
  const kinds = KINDS.filter((k) => !k.num || type !== 'boolean');
  return (
    <span className="dt-cellbox">
      <select className="dt-k" value={t.kind} disabled={disabled} onChange={(e) => {
        const k = e.target.value as Kind;
        const values = k === 'between' ? [t.values[0] || '', t.values[1] || ''] : k === 'any' || k === 'null' ? [] : k === 'oneof' || k === 'notoneof' ? t.values.slice() : [t.values[0] || ''];
        set({ kind: k, values });
      }}>{kinds.map((k) => <option key={k.k} value={k.k}>{k.label}</option>)}</select>
      {t.kind === 'between' ? <><ValueIn value={t.values[0] || ''} type={type} disabled={disabled} onValue={(v) => set({ values: [v, t.values[1] || ''] })} /><span className="dim small">and</span><ValueIn value={t.values[1] || ''} type={type} disabled={disabled} onValue={(v) => set({ values: [t.values[0] || '', v] })} /></>
        : t.kind === 'oneof' || t.kind === 'notoneof' ? <ValueIn list value={t.values.join(', ')} type={type} disabled={disabled} onValue={(v) => set({ values: v.split(',').map((x) => x.trim()).filter((x) => x !== '') })} />
          : t.kind === 'any' || t.kind === 'null' ? null
            : <ValueIn value={t.values[0] || ''} type={type} disabled={disabled} onValue={(v) => set({ values: [v] })} />}
      {expert && !disabled ? <button className="xb-mode" title="Type the test (expert)" onClick={() => setText(true)}>{'{ }'}</button> : null}
    </span>
  );
}

// A result cell: nothing, a value, or a calculation from the inputs.
export function ResultCell({ value, type, fields, onValue, disabled }: { value: string; type: DmnType; fields: ExprField[]; onValue(v: string): void; disabled?: boolean }) {
  const v = (value || '').trim();
  const l = v === '' ? null : lit(v);
  const kind = v === '' ? 'empty' : l !== null ? 'value' : 'calc';
  return (
    <span className="dt-cellbox">
      <select className="dt-k" value={kind} disabled={disabled} onChange={(e) => {
        const k = e.target.value;
        onValue(k === 'empty' ? '' : k === 'value' ? toLit(type === 'number' ? '0' : type === 'boolean' ? 'true' : '', type) : fields.length ? fields[0].path : '0');
      }}><option value="value">value</option><option value="calc">calculated</option><option value="empty">nothing</option></select>
      {kind === 'value' ? <ValueIn value={l || ''} type={type} disabled={disabled} onValue={(x) => onValue(toLit(x, type))} />
        : kind === 'calc' ? <ExprBuilder value={v} fields={fields} disabled={disabled} onValue={onValue} /> : null}
    </span>
  );
}
