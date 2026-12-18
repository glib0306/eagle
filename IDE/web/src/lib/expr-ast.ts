// The expression grammar of Eagle Engine (server/src/ecu/expression.js) as blocks: the visual expression builder edits
// the tree compile() returns and prints it back as text, so what is stored and run stays the same expression. Every
// expression the grammar accepts can be shown and changed as blocks (nothing needs typing).
import { compile } from '@expression';

export type Node =
  | { k: 'lit'; v: number | string | boolean | null }
  | { k: 'var'; name: string }
  | { k: 'get'; obj: Node; key: Node }
  | { k: 'call'; fn: string; args: Node[] }
  | { k: 'not'; e: Node }
  | { k: 'neg'; e: Node }
  | { k: 'and'; l: Node; r: Node }
  | { k: 'or'; l: Node; r: Node }
  | { k: 'cond'; c: Node; a: Node; b: Node }
  | { k: 'bin'; op: string; l: Node; r: Node };

// A name the expression may use: a column, a workflow variable, a payload field ... (path such as vars.total).
export interface ExprField { path: string; label?: string; type?: 'number' | 'text' | 'date' | 'bool' | 'any' }

export const COMPARE = ['==', '!=', '<', '<=', '>', '>=', '===', '!=='];
export const ARITH = ['+', '-', '*', '/', '%'];
export const OP_LABEL: Record<string, string> = {
  '==': '=', '!=': '≠', '<': '<', '<=': '≤', '>': '>', '>=': '≥', '===': '= (same type)', '!==': '≠ (same type)',
  '+': '+', '-': '−', '*': '×', '/': '÷', '%': 'remainder'
};
const OP_WORDS: Record<string, string> = {
  '==': 'equals', '!=': 'is not', '<': 'is less than', '<=': 'is at most', '>': 'is greater than', '>=': 'is at least',
  '===': 'is exactly', '!==': 'is not exactly', '+': 'plus', '-': 'minus', '*': 'times', '/': 'divided by', '%': 'remainder after dividing by'
};

// Functions of the grammar, with what their arguments mean (variadic: any number, at least `args.length`).
export interface FuncInfo { fn: string; label: string; args: string[]; variadic?: boolean; group: 'Numbers' | 'Text' | 'Dates' | 'Values' }
export const FUNCS: FuncInfo[] = [
  { fn: 'round', label: 'round', args: ['number', 'decimals'], group: 'Numbers' },
  { fn: 'floor', label: 'round down', args: ['number'], group: 'Numbers' },
  { fn: 'ceil', label: 'round up', args: ['number'], group: 'Numbers' },
  { fn: 'abs', label: 'absolute value', args: ['number'], group: 'Numbers' },
  { fn: 'min', label: 'smaller of', args: ['a', 'b'], group: 'Numbers' },
  { fn: 'max', label: 'larger of', args: ['a', 'b'], group: 'Numbers' },
  { fn: 'number', label: 'as number', args: ['value'], group: 'Numbers' },
  { fn: 'len', label: 'length of', args: ['value'], group: 'Text' },
  { fn: 'lower', label: 'lower case', args: ['text'], group: 'Text' },
  { fn: 'upper', label: 'upper case', args: ['text'], group: 'Text' },
  { fn: 'contains', label: 'contains', args: ['text or list', 'what'], group: 'Text' },
  { fn: 'concat', label: 'join texts', args: ['first', 'second'], variadic: true, group: 'Text' },
  { fn: 'text', label: 'as text', args: ['value'], group: 'Text' },
  { fn: 'today', label: 'today', args: [], group: 'Dates' },
  { fn: 'now', label: 'now (milliseconds)', args: [], group: 'Dates' },
  { fn: 'days', label: 'days between', args: ['from', 'to'], group: 'Dates' },
  { fn: 'addDays', label: 'add days', args: ['date', 'days'], group: 'Dates' },
  { fn: 'addMonths', label: 'add months', args: ['date', 'months'], group: 'Dates' },
  { fn: 'year', label: 'year of', args: ['date'], group: 'Dates' },
  { fn: 'month', label: 'month of', args: ['date'], group: 'Dates' },
  { fn: 'day', label: 'day of month', args: ['date'], group: 'Dates' },
  { fn: 'weekday', label: 'weekday (1 = Monday)', args: ['date'], group: 'Dates' },
  { fn: 'isWeekend', label: 'is a weekend', args: ['date'], group: 'Dates' },
  { fn: 'startOfMonth', label: 'first day of month', args: ['date'], group: 'Dates' },
  { fn: 'endOfMonth', label: 'last day of month', args: ['date'], group: 'Dates' },
  { fn: 'exists', label: 'has a value', args: ['value'], group: 'Values' },
  { fn: 'coalesce', label: 'first value of', args: ['first', 'otherwise'], variadic: true, group: 'Values' },
  { fn: 'kpi', label: 'ISO 22400 KPI', args: ['indicator', 'inputs'], group: 'Values' }
];
export const funcInfo = (fn: string): FuncInfo => FUNCS.find((f) => f.fn === fn) || { fn, label: fn, args: [], variadic: true, group: 'Values' };

export function parse(src: string): { ast: Node | null; error: string | null } {
  if (!src || !src.trim()) return { ast: null, error: null };
  try { return { ast: compile(src) as Node, error: null }; } catch (e: any) { return { ast: null, error: e.message }; }
}

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const RESERVED = ['true', 'false', 'null'];
function prec(n: Node): number {
  switch (n.k) {
    case 'cond': return 0;
    case 'or': return 1;
    case 'and': return 2;
    case 'bin': return ['==', '!=', '===', '!=='].indexOf(n.op) >= 0 ? 3 : ['<', '<=', '>', '>='].indexOf(n.op) >= 0 ? 4 : ['+', '-'].indexOf(n.op) >= 0 ? 5 : 6;
    case 'not': case 'neg': return 7;
    case 'lit': return typeof n.v === 'number' && (n.v < 0 || Object.is(n.v, -0)) ? 7 : 8;
    default: return 8;
  }
}
function quote(s: string) { return "'" + s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\t/g, '\\t') + "'"; }
function lit(v: any): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return isFinite(v) ? String(v) : '0';
  return quote(String(v));
}
// Text of a tree; brackets only where the grammar needs them.
export function print(n: Node, min = 0): string {
  const p = prec(n);
  let s: string;
  switch (n.k) {
    case 'lit': s = lit(n.v); break;
    case 'var': s = n.name; break;
    case 'get': s = print(n.obj, 8) + (n.key.k === 'lit' && typeof n.key.v === 'string' && IDENT.test(n.key.v) && RESERVED.indexOf(n.key.v) < 0 ? '.' + n.key.v : '[' + print(n.key) + ']'); break;
    case 'call': s = n.fn + '(' + n.args.map((a) => print(a)).join(', ') + ')'; break;
    case 'not': s = '!' + print(n.e, 7); break;
    case 'neg': s = '-' + print(n.e, 7); break;
    case 'and': s = print(n.l, 2) + ' && ' + print(n.r, 3); break;
    case 'or': s = print(n.l, 1) + ' || ' + print(n.r, 2); break;
    case 'cond': s = print(n.c, 1) + ' ? ' + print(n.a) + ' : ' + print(n.b); break;
    case 'bin': s = print(n.l, p) + ' ' + n.op + ' ' + print(n.r, p + 1); break;
    default: s = 'null';
  }
  return p < min ? '(' + s + ')' : s;
}

// a.b.c of a name chain (var / get with name keys); null for anything else.
export function pathOf(n: Node): string | null {
  if (n.k === 'var') return n.name;
  if (n.k === 'get' && n.key.k === 'lit' && typeof n.key.v === 'string' && IDENT.test(n.key.v)) { const o = pathOf(n.obj); return o === null ? null : o + '.' + n.key.v; }
  return null;
}
export function fromPath(path: string): Node {
  const parts = path.split('.').filter(Boolean);
  let n: Node = { k: 'var', name: parts[0] || 'value' };
  parts.slice(1).forEach((p) => { n = { k: 'get', obj: n, key: { k: 'lit', v: p } }; });
  return n;
}

// The members of an and / or chain, flattened (a && b && c -> [a, b, c]).
export function chain(n: Node, k: 'and' | 'or'): Node[] { return n.k === k ? chain(n.l, k).concat(chain(n.r, k)) : [n]; }
export function join(items: Node[], k: 'and' | 'or'): Node { return items.slice(1).reduce((acc, x) => ({ k, l: acc, r: x }) as Node, items[0]); }

export const isCondition = (n: Node | null) => !!n && (n.k === 'and' || n.k === 'or' || n.k === 'not' || (n.k === 'bin' && COMPARE.indexOf(n.op) >= 0) || (n.k === 'lit' && typeof n.v === 'boolean') || (n.k === 'call' && (n.fn === 'contains' || n.fn === 'exists')));

// A starting value for a field of this type (what a new comparison compares with).
export function emptyFor(t?: string): Node {
  if (t === 'number') return { k: 'lit', v: 0 };
  if (t === 'bool') return { k: 'lit', v: true };
  if (t === 'date') return { k: 'call', fn: 'today', args: [] };
  return { k: 'lit', v: '' };
}

// The expression in words (shown under the blocks), e.g. "qty is greater than 0 and status equals 'open'".
export function describe(n: Node | null, fields?: ExprField[]): string {
  if (!n) return '';
  const name = (p: string) => { const f = (fields || []).find((x) => x.path === p); return f && f.label ? f.label : p; };
  const d = (x: Node): string => {
    const path = pathOf(x);
    if (path !== null) return name(path);
    switch (x.k) {
      case 'lit': return x.v === null ? 'empty' : typeof x.v === 'boolean' ? (x.v ? 'yes' : 'no') : typeof x.v === 'string' ? '"' + x.v + '"' : String(x.v);
      case 'get': return d(x.obj) + '[' + d(x.key) + ']';
      case 'call': { const f = funcInfo(x.fn); return x.args.length ? f.label + ' (' + x.args.map(d).join(', ') + ')' : f.label; }
      case 'not': return 'not (' + d(x.e) + ')';
      case 'neg': return 'minus ' + d(x.e);
      case 'and': return chain(x, 'and').map((y) => (y.k === 'or' ? '(' + d(y) + ')' : d(y))).join(' and ');
      case 'or': return chain(x, 'or').map((y) => (y.k === 'and' ? '(' + d(y) + ')' : d(y))).join(' or ');
      case 'cond': return 'if ' + d(x.c) + ' then ' + d(x.a) + ' else ' + d(x.b);
      case 'bin': return d(x.l) + ' ' + (OP_WORDS[x.op] || x.op) + ' ' + d(x.r);
      default: return '?';
    }
  };
  return d(n);
}

// The names an expression reads (first part of each name chain).
export function namesOf(n: Node | null, out: Set<string> = new Set()): Set<string> {
  if (!n) return out;
  switch (n.k) {
    case 'var': out.add(n.name); break;
    case 'get': namesOf(n.obj, out); if (n.key.k !== 'lit') namesOf(n.key, out); break;
    case 'call': n.args.forEach((a) => namesOf(a, out)); break;
    case 'not': case 'neg': namesOf(n.e, out); break;
    case 'and': case 'or': case 'bin': namesOf(n.l, out); namesOf(n.r, out); break;
    case 'cond': namesOf(n.c, out); namesOf(n.a, out); namesOf(n.b, out); break;
    default: break;
  }
  return out;
}

// A text with {{ expression }} parts (message titles and texts) as pieces.
export type TemplatePart = { text: string } | { expr: string };
export function templateParts(s: string): TemplatePart[] {
  const out: TemplatePart[] = []; const re = /\{\{([^}]*)\}\}/g; let last = 0; let m: RegExpExecArray | null;
  while ((m = re.exec(s))) { if (m.index > last) out.push({ text: s.slice(last, m.index) }); out.push({ expr: m[1].trim() }); last = m.index + m[0].length; }
  if (last < s.length) out.push({ text: s.slice(last) });
  return out;
}
export const templateText = (parts: TemplatePart[]) => parts.map((p) => ('expr' in p ? '{{ ' + p.expr + ' }}' : p.text)).join('');
