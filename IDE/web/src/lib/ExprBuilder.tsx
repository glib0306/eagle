// Visual expression builder: conditions and formulas as blocks (fields, values, comparisons, calculations, functions,
// all-of / any-of groups, if-then-else), so nobody has to type an expression. It reads and writes the same text the
// engine runs (lib/expr-ast.ts); expert mode adds a Text switch to type the expression instead.
import { useEffect, useState } from 'react';
import { Icon } from '@shared/icons';
import { useExpert } from './expert';
import {
  Node, ExprField, COMPARE, ARITH, OP_LABEL, FUNCS, funcInfo, parse, print, pathOf, fromPath, chain, join, emptyFor, describe,
  isCondition, templateParts, templateText, TemplatePart
} from './expr-ast';

export type { ExprField } from './expr-ast';
interface Ctx { fields: ExprField[]; ro: boolean }

const fieldType = (ctx: Ctx, n: Node) => { const p = pathOf(n); const f = p === null ? null : ctx.fields.find((x) => x.path === p); return f ? f.type : undefined; };
const firstField = (ctx: Ctx): Node => (ctx.fields.length ? fromPath(ctx.fields[0].path) : { k: 'lit', v: 0 });
const compareWith = (ctx: Ctx, l: Node): Node => ({ k: 'bin', op: '==', l, r: emptyFor(fieldType(ctx, l)) });
const newCondition = (ctx: Ctx): Node => compareWith(ctx, firstField(ctx));
const childOf = (n: Node): Node | null => {
  switch (n.k) { case 'not': case 'neg': return n.e; case 'and': case 'or': case 'bin': return n.l; case 'cond': return n.a; case 'call': return n.args[0] || null; case 'get': return n.obj; default: return null; }
};

// What a block can become; the block itself is kept inside when it is wrapped (e.g. "compare it", "round it").
function change(ctx: Ctx, n: Node, what: string): Node {
  const fn = what.indexOf('fn:') === 0 ? what.slice(3) : null;
  if (fn) { const f = funcInfo(fn); const args: Node[] = f.args.map((a, i) => (i === 0 && n.k !== 'lit' ? n : a === 'decimals' ? { k: 'lit', v: 2 } : a === 'days' ? { k: 'lit', v: 1 } : i === 0 ? n : { k: 'lit', v: '' })); return { k: 'call', fn, args }; }
  if (what.indexOf('field:') === 0) return fromPath(what.slice(6));
  switch (what) {
    case 'number': return { k: 'lit', v: 0 };
    case 'text': return { k: 'lit', v: '' };
    case 'yes': return { k: 'lit', v: true };
    case 'empty': return { k: 'lit', v: null };
    case 'compare': return compareWith(ctx, n);
    case 'calc': return { k: 'bin', op: '+', l: n, r: { k: 'lit', v: 0 } };
    case 'all': return { k: 'and', l: isCondition(n) ? n : compareWith(ctx, n), r: newCondition(ctx) };
    case 'any': return { k: 'or', l: isCondition(n) ? n : compareWith(ctx, n), r: newCondition(ctx) };
    case 'not': return { k: 'not', e: n };
    case 'neg': return { k: 'neg', e: n };
    case 'if': return { k: 'cond', c: isCondition(n) ? n : compareWith(ctx, n), a: { k: 'lit', v: '' }, b: { k: 'lit', v: '' } };
    case 'unwrap': return childOf(n) || n;
    default: return n;
  }
}

function KindMenu({ ctx, n, set }: { ctx: Ctx; n: Node; set(n: Node): void }) {
  if (ctx.ro) return null;
  const groups: Record<string, string> = {};
  FUNCS.forEach((f) => { groups[f.group] = groups[f.group] || ''; });
  return (
    <select className="xb-menu" value="" title="Change this block" onChange={(e) => { if (e.target.value) set(change(ctx, n, e.target.value)); }}>
      <option value="">⋯</option>
      <optgroup label="Replace with">
        {ctx.fields.length ? ctx.fields.map((f) => <option key={f.path} value={'field:' + f.path}>{'Field: ' + (f.label || f.path)}</option>) : null}
        <option value="number">Number</option><option value="text">Text</option><option value="yes">Yes / no</option><option value="empty">Empty</option>
      </optgroup>
      <optgroup label="Use it in">
        <option value="compare">{'Comparison (= ≠ < >)'}</option><option value="calc">Calculation (+ − × ÷)</option>
        <option value="all">All of these conditions</option><option value="any">Any of these conditions</option>
        <option value="not">Not</option><option value="if">If … then … else</option><option value="neg">Minus</option>
      </optgroup>
      {Object.keys(groups).map((g) => <optgroup key={g} label={'Function: ' + g}>{FUNCS.filter((f) => f.group === g).map((f) => <option key={f.fn} value={'fn:' + f.fn}>{f.label}</option>)}</optgroup>)}
      {childOf(n) ? <optgroup label="Remove"><option value="unwrap">Keep only its first part</option></optgroup> : null}
    </select>
  );
}

function Lit({ ctx, n, set }: { ctx: Ctx; n: { k: 'lit'; v: any }; set(n: Node): void }) {
  const [txt, setTxt] = useState(typeof n.v === 'number' ? String(n.v) : '');
  useEffect(() => { if (typeof n.v === 'number' && Number(txt) !== n.v) setTxt(String(n.v)); }, [n.v]); // eslint-disable-line react-hooks/exhaustive-deps
  if (n.v === null) return <span className="xb-chip">empty</span>;
  if (typeof n.v === 'boolean') return <select className="xb-in" disabled={ctx.ro} value={n.v ? '1' : ''} onChange={(e) => set({ k: 'lit', v: !!e.target.value })}><option value="1">yes</option><option value="">no</option></select>;
  if (typeof n.v === 'number') return <input className="xb-in xb-num" type="number" disabled={ctx.ro} value={txt} onChange={(e) => { setTxt(e.target.value); const v = Number(e.target.value); if (e.target.value.trim() !== '' && isFinite(v)) set({ k: 'lit', v }); }} />;
  return <input className="xb-in xb-text" disabled={ctx.ro} value={n.v} placeholder="text" onChange={(e) => set({ k: 'lit', v: e.target.value })} />;
}

function FieldPick({ ctx, path, set }: { ctx: Ctx; path: string; set(n: Node): void }) {
  const known = ctx.fields.some((f) => f.path === path);
  return (
    <select className="xb-in xb-field" disabled={ctx.ro} value={path} onChange={(e) => set(fromPath(e.target.value))}>
      {!known ? <option value={path}>{path}</option> : null}
      {ctx.fields.map((f) => <option key={f.path} value={f.path}>{f.label || f.path}</option>)}
    </select>
  );
}

function Group({ ctx, n, set }: { ctx: Ctx; n: Node & { k: 'and' | 'or' }; set(n: Node): void }) {
  const items = chain(n, n.k);
  const put = (list: Node[]) => set(list.length === 1 ? list[0] : join(list, n.k));
  return (
    <span className={'xb-group xb-' + n.k}>
      <span className="xb-head">
        <select className="xb-in" disabled={ctx.ro} value={n.k} onChange={(e) => set(join(items, e.target.value as 'and' | 'or'))}><option value="and">All of these</option><option value="or">Any of these</option></select>
        <KindMenu ctx={ctx} n={n} set={set} />
      </span>
      {items.map((x, i) => <span key={i} className="xb-item">
        <NodeView ctx={ctx} n={x} set={(y) => put(items.map((z, j) => (j === i ? y : z)))} />
        {!ctx.ro ? <button className="x" title="Remove this condition" onClick={() => put(items.filter((_, j) => j !== i))}><Icon name="x" size={11} /></button> : null}
      </span>)}
      {!ctx.ro ? <button className="xb-add" onClick={() => put(items.concat([newCondition(ctx)]))}><Icon name="plus" size={11} /> condition</button> : null}
    </span>
  );
}

function NodeView({ ctx, n, set }: { ctx: Ctx; n: Node; set(n: Node): void }): JSX.Element {
  const path = pathOf(n);
  if (path !== null) return <span className="xb-node xb-f"><FieldPick ctx={ctx} path={path} set={set} /><KindMenu ctx={ctx} n={n} set={set} /></span>;
  switch (n.k) {
    case 'lit': return <span className="xb-node xb-v"><Lit ctx={ctx} n={n} set={set} /><KindMenu ctx={ctx} n={n} set={set} /></span>;
    case 'and': case 'or': return <Group ctx={ctx} n={n} set={set} />;
    case 'bin': {
      const ops = COMPARE.indexOf(n.op) >= 0 ? COMPARE : ARITH;
      return <span className={'xb-node ' + (ops === COMPARE ? 'xb-cmp' : 'xb-calc')}>
        <NodeView ctx={ctx} n={n.l} set={(l) => set(Object.assign({}, n, { l }))} />
        <select className="xb-in xb-op" disabled={ctx.ro} value={n.op} onChange={(e) => set(Object.assign({}, n, { op: e.target.value }))}>{ops.map((o) => <option key={o} value={o}>{OP_LABEL[o]}</option>)}</select>
        <NodeView ctx={ctx} n={n.r} set={(r) => set(Object.assign({}, n, { r }))} />
        <KindMenu ctx={ctx} n={n} set={set} />
      </span>;
    }
    case 'not': return <span className="xb-node xb-not"><b>not</b><NodeView ctx={ctx} n={n.e} set={(e) => set({ k: 'not', e })} /><KindMenu ctx={ctx} n={n} set={set} /></span>;
    case 'neg': return <span className="xb-node xb-calc"><b>−</b><NodeView ctx={ctx} n={n.e} set={(e) => set({ k: 'neg', e })} /><KindMenu ctx={ctx} n={n} set={set} /></span>;
    case 'cond': return <span className="xb-node xb-if">
      <b>if</b><NodeView ctx={ctx} n={n.c} set={(c) => set(Object.assign({}, n, { c }))} />
      <b>then</b><NodeView ctx={ctx} n={n.a} set={(a) => set(Object.assign({}, n, { a }))} />
      <b>else</b><NodeView ctx={ctx} n={n.b} set={(b) => set(Object.assign({}, n, { b }))} />
      <KindMenu ctx={ctx} n={n} set={set} />
    </span>;
    case 'call': {
      const f = funcInfo(n.fn);
      const min = f.args.length;
      return <span className="xb-node xb-fn">
        <b>{f.label}</b>
        {n.args.map((a, i) => <span key={i} className="xb-arg"><small>{f.args[i] || ''}</small>
          <NodeView ctx={ctx} n={a} set={(x) => set({ k: 'call', fn: n.fn, args: n.args.map((y, j) => (j === i ? x : y)) })} />
          {f.variadic && i >= min && !ctx.ro ? <button className="x" onClick={() => set({ k: 'call', fn: n.fn, args: n.args.filter((_, j) => j !== i) })}><Icon name="x" size={10} /></button> : null}
        </span>)}
        {f.variadic && !ctx.ro ? <button className="xb-add" onClick={() => set({ k: 'call', fn: n.fn, args: n.args.concat([{ k: 'lit', v: '' }]) })}><Icon name="plus" size={11} /></button> : null}
        <KindMenu ctx={ctx} n={n} set={set} />
      </span>;
    }
    case 'get': return <span className="xb-node xb-f"><NodeView ctx={ctx} n={n.obj} set={(obj) => set(Object.assign({}, n, { obj }))} /><b>item</b><NodeView ctx={ctx} n={n.key} set={(key) => set(Object.assign({}, n, { key }))} /><KindMenu ctx={ctx} n={n} set={set} /></span>;
    default: return <span className="xb-chip">?</span>;
  }
}

export interface ExprBuilderProps {
  value?: string; onValue(v: string): void; fields: ExprField[];
  // condition: true / false (checks, guards, filters, decisions); value: any value (formulas, defaults, mappings).
  kind?: 'condition' | 'value'; disabled?: boolean; placeholder?: string; wide?: boolean;
}

export default function ExprBuilder({ value, onValue, fields, kind = 'value', disabled, placeholder, wide }: ExprBuilderProps) {
  const expert = useExpert();
  const src = value || '';
  const parsed = parse(src);
  const [textMode, setTextMode] = useState(false);
  const ctx: Ctx = { fields, ro: !!disabled };
  const set = (n: Node | null) => onValue(n ? print(n) : '');
  const showText = parsed.error !== null || (expert && textMode);
  const start = () => set(kind === 'condition' ? newCondition(ctx) : firstField(ctx));
  return (
    <span className={'expr-input xb' + (wide ? ' wide' : '')}>
      <span className="xb-row">
        {showText
          ? <input className={'mono xb-src' + (parsed.error ? ' bad' : '')} value={src} disabled={disabled} placeholder={placeholder} title={parsed.error || undefined} onChange={(e) => onValue(e.target.value)} />
          : parsed.ast
            ? <NodeView ctx={ctx} n={parsed.ast} set={set} />
            : <>{!disabled ? <button className="xb-add xb-start" onClick={start}><Icon name="plus" size={11} /> {kind === 'condition' ? 'Add condition' : 'Set value'}</button> : null}{placeholder ? <span className="dim small">{placeholder}</span> : null}</>}
        {!disabled && src ? <button className="x" title="Clear" onClick={() => onValue('')}><Icon name="trash" size={11} /></button> : null}
        {expert && !parsed.error ? <button className={'xb-mode' + (textMode ? ' on' : '')} title="Type the expression (expert)" onClick={() => setTextMode(!textMode)}>{'{ }'}</button> : null}
      </span>
      {parsed.error ? <small className="c-red">{parsed.error}{!disabled ? <> · <a className="link" onClick={() => onValue('')}>start over with blocks</a></> : null}</small>
        : parsed.ast ? <small className="dim xb-say">{describe(parsed.ast, fields)}</small> : null}
    </span>
  );
}

// "name = expression" pairs (values a rule writes, payloads, inputs): a row per name, the value built with blocks.
export function MapBuilder({ value, onValue, fields, targets, disabled, addLabel }: { value?: Record<string, string>; onValue(v: Record<string, string> | undefined): void; fields: ExprField[]; targets?: string[]; disabled?: boolean; addLabel?: string }) {
  const rows = Object.keys(value || {}).map((k) => [k, (value as Record<string, string>)[k]] as [string, string]);
  const put = (list: [string, string][]) => { const o: Record<string, string> = {}; list.forEach(([k, v]) => { if (k) o[k] = v; }); onValue(Object.keys(o).length ? o : undefined); };
  const free = (targets || []).filter((t) => !rows.some(([k]) => k === t));
  const [draft, setDraft] = useState('');
  return (
    <span className="xb-map">
      {rows.map(([k, v], i) => <span key={k} className="xb-map-row">
        {targets ? <select className="xb-in" disabled={disabled} value={k} onChange={(e) => put(rows.map((r, j) => (j === i ? [e.target.value, r[1]] : r)))}>{[k].concat(free).map((t) => <option key={t} value={t}>{t}</option>)}</select>
          : <input className="xb-in mono" disabled={disabled} value={k} onChange={(e) => put(rows.map((r, j) => (j === i ? [e.target.value.replace(/[^A-Za-z0-9_]/g, ''), r[1]] : r)))} />}
        <span>=</span>
        <ExprBuilder value={v} fields={fields} disabled={disabled} onValue={(x) => put(rows.map((r, j) => (j === i ? [r[0], x] : r)))} />
        {!disabled ? <button className="x" title="Remove" onClick={() => put(rows.filter((_, j) => j !== i))}><Icon name="trash" size={11} /></button> : null}
      </span>)}
      {!disabled ? (targets
        ? (free.length ? <select className="xb-in xb-add" value="" onChange={(e) => { if (e.target.value) put(rows.concat([[e.target.value, fields.length ? fields[0].path : "''"]])); }}><option value="">{'+ ' + (addLabel || 'value')}</option>{free.map((t) => <option key={t} value={t}>{t}</option>)}</select> : null)
        : <span className="xb-map-row"><input className="xb-in mono" value={draft} placeholder={addLabel || 'name'} onChange={(e) => setDraft(e.target.value.replace(/[^A-Za-z0-9_]/g, ''))} /><button className="xb-add" disabled={!draft || rows.some(([k]) => k === draft)} onClick={() => { put(rows.concat([[draft, fields.length ? fields[0].path : "''"]])); setDraft(''); }}><Icon name="plus" size={11} /> add</button></span>) : null}
    </span>
  );
}

// A message text with values put in ({{ expression }} in the stored text): typed text plus inserted field chips.
export function TemplateBuilder({ value, onValue, fields, disabled, placeholder }: { value?: string; onValue(v: string): void; fields: ExprField[]; disabled?: boolean; placeholder?: string }) {
  const expert = useExpert();
  const parts = templateParts(value || '');
  const put = (list: TemplatePart[]) => onValue(templateText(list));
  if (expert) return <input className="mono" value={value || ''} disabled={disabled} placeholder={placeholder} onChange={(e) => onValue(e.target.value)} />;
  return (
    <span className="xb-tpl">
      {parts.map((p, i) => ('expr' in p
        ? <span key={i} className="xb-chip xb-f" title={p.expr}>{describe(parse(p.expr).ast, fields) || p.expr}{!disabled ? <button className="x" onClick={() => put(parts.filter((_, j) => j !== i))}><Icon name="x" size={10} /></button> : null}</span>
        : <input key={i} className="xb-in" disabled={disabled} value={p.text} size={Math.max(4, p.text.length)} onChange={(e) => put(parts.map((x, j) => (j === i ? { text: e.target.value } : x)))} />))}
      {!parts.length || 'expr' in parts[parts.length - 1] ? <input className="xb-in" disabled={disabled} value="" placeholder={!parts.length ? placeholder : 'text'} onChange={(e) => put(parts.concat([{ text: e.target.value }]))} /> : null}
      {!disabled && fields.length ? <select className="xb-in xb-add" value="" title="Put a value into the text" onChange={(e) => { if (e.target.value) put(parts.concat([{ expr: e.target.value }])); }}><option value="">+ value</option>{fields.map((f) => <option key={f.path} value={f.path}>{f.label || f.path}</option>)}</select> : null}
    </span>
  );
}
