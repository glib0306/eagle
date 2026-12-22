// Spreadsheet formulas without typing them: choose a function by what it does, then fill its arguments from the cells
// selected in the sheet (the panel stays open beside the grid), with a value, or with a comparison. It writes the same
// formula text the sheet computes (shared/web/formula.ts) and shows the result before it is put into the cell.
import { useState } from 'react';
import { Icon } from '@shared/icons';
import { computeAll, display } from './formula';

type ArgKind = 'range' | 'value' | 'test' | 'criteria' | 'number';
interface Arg { name: string; kind: ArgKind; optional?: boolean; hint?: string }
interface Fn { fn: string; group: string; label: string; args: Arg[] }

export const WIZARD_FUNCTIONS: Fn[] = [
  { fn: 'SUM', group: 'Totals', label: 'Total of the numbers', args: [{ name: 'Cells', kind: 'range' }] },
  { fn: 'AVERAGE', group: 'Totals', label: 'Average of the numbers', args: [{ name: 'Cells', kind: 'range' }] },
  { fn: 'MIN', group: 'Totals', label: 'Smallest number', args: [{ name: 'Cells', kind: 'range' }] },
  { fn: 'MAX', group: 'Totals', label: 'Largest number', args: [{ name: 'Cells', kind: 'range' }] },
  { fn: 'COUNT', group: 'Totals', label: 'How many numbers', args: [{ name: 'Cells', kind: 'range' }] },
  { fn: 'COUNTA', group: 'Totals', label: 'How many cells are filled', args: [{ name: 'Cells', kind: 'range' }] },
  { fn: 'SUMIF', group: 'Totals', label: 'Total of the cells that meet a condition', args: [{ name: 'Cells to test', kind: 'range' }, { name: 'Condition', kind: 'criteria' }, { name: 'Cells to add (if other)', kind: 'range', optional: true }] },
  { fn: 'COUNTIF', group: 'Totals', label: 'How many cells meet a condition', args: [{ name: 'Cells to test', kind: 'range' }, { name: 'Condition', kind: 'criteria' }] },
  { fn: 'AVERAGEIF', group: 'Totals', label: 'Average of the cells that meet a condition', args: [{ name: 'Cells to test', kind: 'range' }, { name: 'Condition', kind: 'criteria' }, { name: 'Cells to average (if other)', kind: 'range', optional: true }] },
  { fn: 'ROUND', group: 'Numbers', label: 'Round a number', args: [{ name: 'Number', kind: 'value' }, { name: 'Decimals', kind: 'number', optional: true }] },
  { fn: 'ABS', group: 'Numbers', label: 'Number without its sign', args: [{ name: 'Number', kind: 'value' }] },
  { fn: 'SQRT', group: 'Numbers', label: 'Square root', args: [{ name: 'Number', kind: 'value' }] },
  { fn: 'POWER', group: 'Numbers', label: 'Number to a power', args: [{ name: 'Number', kind: 'value' }, { name: 'Power', kind: 'value' }] },
  { fn: 'MOD', group: 'Numbers', label: 'Remainder of a division', args: [{ name: 'Number', kind: 'value' }, { name: 'Divided by', kind: 'value' }] },
  { fn: 'IF', group: 'Choices', label: 'One value or another, by a condition', args: [{ name: 'When', kind: 'test' }, { name: 'Then', kind: 'value' }, { name: 'Otherwise', kind: 'value' }] },
  { fn: 'IFERROR', group: 'Choices', label: 'A value, or another when it is an error', args: [{ name: 'Value', kind: 'value' }, { name: 'When it is an error', kind: 'value' }] },
  { fn: 'AND', group: 'Choices', label: 'Yes when both conditions hold', args: [{ name: 'Condition', kind: 'test' }, { name: 'And', kind: 'test' }] },
  { fn: 'OR', group: 'Choices', label: 'Yes when one of the conditions holds', args: [{ name: 'Condition', kind: 'test' }, { name: 'Or', kind: 'test' }] },
  { fn: 'NOT', group: 'Choices', label: 'Yes when the condition does not hold', args: [{ name: 'Condition', kind: 'test' }] },
  { fn: 'VLOOKUP', group: 'Look up', label: 'Find a row by its first column and take a value from it', args: [{ name: 'Look for', kind: 'value' }, { name: 'Table', kind: 'range' }, { name: 'Column number to take', kind: 'number' }] },
  { fn: 'CONCAT', group: 'Text', label: 'Join texts', args: [{ name: 'Text', kind: 'value' }, { name: 'And', kind: 'value' }, { name: 'And', kind: 'value', optional: true }] },
  { fn: 'LEN', group: 'Text', label: 'Length of a text', args: [{ name: 'Text', kind: 'value' }] },
  { fn: 'UPPER', group: 'Text', label: 'Text in capitals', args: [{ name: 'Text', kind: 'value' }] },
  { fn: 'LOWER', group: 'Text', label: 'Text in small letters', args: [{ name: 'Text', kind: 'value' }] },
  { fn: 'TRIM', group: 'Text', label: 'Text without extra spaces', args: [{ name: 'Text', kind: 'value' }] },
  { fn: 'LEFT', group: 'Text', label: 'First letters of a text', args: [{ name: 'Text', kind: 'value' }, { name: 'How many', kind: 'number', optional: true }] },
  { fn: 'RIGHT', group: 'Text', label: 'Last letters of a text', args: [{ name: 'Text', kind: 'value' }, { name: 'How many', kind: 'number', optional: true }] },
  { fn: 'TODAY', group: 'Dates', label: 'Today\'s date', args: [] },
  { fn: 'NOW', group: 'Dates', label: 'Date and time now', args: [] }
];

const REF = /^\$?[A-Za-z]{1,3}\$?\d+(:\$?[A-Za-z]{1,3}\$?\d+)?$/;
const NUM = /^-?\d+(\.\d+)?$/;
const OPS = [{ v: '=', l: '=' }, { v: '<>', l: '≠' }, { v: '>', l: '>' }, { v: '>=', l: '≥' }, { v: '<', l: '<' }, { v: '<=', l: '≤' }];
// A value as written: cells and numbers as they are, anything else as a text in quotes.
const operand = (v: string) => { const t = v.trim(); return t === '' ? '""' : REF.test(t) || NUM.test(t) ? t.toUpperCase() : '"' + t.replace(/"/g, '""') + '"'; };

interface Part { a: string; op: string; b: string }
type ArgVal = string | Part;
const blankArg = (k: ArgKind): ArgVal => (k === 'test' ? { a: '', op: '>', b: '' } : k === 'criteria' ? { a: '', op: '>', b: '' } : '');

function argText(arg: Arg, v: ArgVal): string {
  if (arg.kind === 'test') { const p = v as Part; return operand(p.a) + p.op + operand(p.b); }
  if (arg.kind === 'criteria') { const p = v as Part; return '"' + (p.op === '=' ? '' : p.op) + String(p.b).replace(/"/g, '""') + '"'; }
  const t = String(v).trim();
  if (arg.kind === 'range') return t.toUpperCase();
  if (arg.kind === 'number') return NUM.test(t) ? t : '0';
  return operand(t);
}

export function buildFormula(f: Fn, vals: ArgVal[]): string {
  const used = f.args.filter((a, i) => !(a.optional && (vals[i] === '' || vals[i] === undefined)));
  return '=' + f.fn + '(' + used.map((a) => argText(a, vals[f.args.indexOf(a)])).join(', ') + ')';
}

// The panel beside the grid. selection: the range selected in the sheet now ("B2:B9"); cells: the sheet, for the preview.
export function FormulaWizard({ selection, target, cells, onInsert, onClose }: { selection: string; target: string; cells: Record<string, string>; onInsert(formula: string): void; onClose(): void }) {
  const [fn, setFn] = useState<Fn | null>(null);
  const [vals, setVals] = useState<ArgVal[]>([]);
  const choose = (f: Fn) => { setFn(f); setVals(f.args.map((a, i) => (a.kind === 'range' && i === 0 && selection && selection !== target ? selection : blankArg(a.kind)))); };
  const setV = (i: number, v: ArgVal) => setVals(vals.map((x, j) => (j === i ? v : x)));
  const missing = fn ? fn.args.some((a, i) => !a.optional && (a.kind === 'test' || a.kind === 'criteria' ? (vals[i] as Part).b === '' && (a.kind === 'criteria' || (vals[i] as Part).a === '') : String(vals[i]).trim() === '')) : true;
  const formula = fn ? buildFormula(fn, vals) : '';
  let preview = '';
  if (fn && !missing) { try { preview = display(computeAll(Object.assign({}, cells, { [target]: formula }))[target]); } catch (e) { preview = '#ERROR'; } }
  const groups: string[] = [];
  WIZARD_FUNCTIONS.forEach((f) => { if (groups.indexOf(f.group) < 0) groups.push(f.group); });
  const fromSel = (i: number) => <button className="xb-add" title="Use the cells selected in the sheet" disabled={!selection} onClick={() => setV(i, selection)}><Icon name="target" size={11} /> {selection || 'select cells'}</button>;
  const field = (i: number, v: string, on: (s: string) => void, ph: string) => <span className="fw-in"><input value={v} placeholder={ph} onChange={(e) => on(e.target.value)} />{fromSel(i)}</span>;
  return (
    <aside className="formula-wizard">
      <div className="fw-head"><Icon name="sigma" size={14} /><b>{fn ? fn.label : 'Insert a function'}</b><span className="grow" />{fn ? <button className="x" title="Choose another function" onClick={() => setFn(null)}><Icon name="chevronLeft" size={13} /></button> : null}<button className="x" title="Close" onClick={onClose}><Icon name="x" size={13} /></button></div>
      {!fn ? <div className="fw-list">
        {groups.map((g) => <div key={g}><div className="dim small fw-group">{g}</div>{WIZARD_FUNCTIONS.filter((f) => f.group === g).map((f) => <button key={f.fn} className="fw-fn" onClick={() => choose(f)}><b>{f.label}</b><span className="dim small">{f.fn}</span></button>)}</div>)}
      </div> : <div className="fw-args">
        <p className="dim small">Into cell {target}. Select cells in the sheet, then press the target button to use them.</p>
        {fn.args.map((a, i) => {
          const v = vals[i];
          return <label key={i} className="fw-arg"><span>{a.name}{a.optional ? <span className="dim"> (optional)</span> : null}</span>
            {a.kind === 'test' || a.kind === 'criteria' ? <span className="fw-in">
              {a.kind === 'test' ? field(i, (v as Part).a, (s) => setV(i, Object.assign({}, v as Part, { a: s })), 'cell or value') : <span className="dim small">the cell is</span>}
              <select value={(v as Part).op} onChange={(e) => setV(i, Object.assign({}, v as Part, { op: e.target.value }))}>{OPS.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}</select>
              <input value={(v as Part).b} placeholder="value" onChange={(e) => setV(i, Object.assign({}, v as Part, { b: e.target.value }))} />
            </span>
              : a.kind === 'number' ? <input type="number" value={String(v)} onChange={(e) => setV(i, e.target.value)} />
                : field(i, String(v), (s) => setV(i, s), a.kind === 'range' ? 'cells, e.g. B2:B9' : 'a cell, a number or a text')}
          </label>;
        })}
        <div className="fw-result"><span className="dim small">Result</span><b>{missing ? '–' : preview}</b></div>
        <button className="btn primary small" disabled={missing} onClick={() => onInsert(formula)}><Icon name="check" size={12} /> Put into {target}</button>
      </div>}
    </aside>
  );
}
