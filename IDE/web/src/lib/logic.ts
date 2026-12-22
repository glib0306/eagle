// Visual logic of a Business Script: steps (blocks) and expressions as plain data, and the JavaScript Eagle Engine runs.
// The script source starts with one comment line holding the logic ("// @eagle-logic {...}"), then the generated code:
// Eagle Engine runs the code unchanged, and the IDE reopens the blocks from the comment. A script without that line is
// hand-written code (expert mode).

export type Expr =
  | { k: 'text'; v: string } | { k: 'num'; v: number } | { k: 'bool'; v: boolean } | { k: 'empty' }
  | { k: 'input'; path: string } | { k: 'var'; name: string; path?: string } | { k: 'user'; field: string }
  | { k: 'op'; op: string; a: Expr; b: Expr } | { k: 'not'; a: Expr }
  | { k: 'fn'; fn: string; args: Expr[] }
  | { k: 'obj'; fields: Field[] } | { k: 'list'; items: Expr[] }
  | { k: 'code'; src: string };
export interface Field { key: string; v: Expr }
export interface Filter { column: string; op: string; v: Expr }

export type Step =
  | { id: string; t: 'set'; name: string; v: Expr }
  | { id: string; t: 'setField'; name: string; field: string; v: Expr }
  | { id: string; t: 'append'; name: string; v: Expr }
  | { id: string; t: 'if'; branches: { cond: Expr; steps: Step[] }[]; otherwise: Step[] | null }
  | { id: string; t: 'each'; name: string; list: Expr; steps: Step[] }
  | { id: string; t: 'repeat'; name: string; times: Expr; steps: Step[] }
  | { id: string; t: 'while'; cond: Expr; max: number; steps: Step[] }
  | { id: string; t: 'stop' }
  | { id: string; t: 'query'; name: string; table: string; filters: Filter[]; orderBy: string; desc: boolean; limit: number; one: boolean }
  | { id: string; t: 'insert'; table: string; values: Field[]; name: string }
  | { id: string; t: 'update'; table: string; key: Expr; values: Field[] }
  | { id: string; t: 'delete'; table: string; key: Expr }
  | { id: string; t: 'transition'; table: string; key: Expr; transition: string; note: Expr }
  | { id: string; t: 'sequence'; name: string; sequence: string }
  | { id: string; t: 'call'; activity: string; args: Field[]; name: string }
  | { id: string; t: 'publish'; event: string; payload: Field[] }
  | { id: string; t: 'config'; name: string; domain: string; section: string }
  | { id: string; t: 'log'; level: 'info' | 'warn' | 'error'; v: Expr }
  | { id: string; t: 'progress'; v: Expr }
  | { id: string; t: 'wait'; ms: Expr }
  | { id: string; t: 'try'; steps: Step[]; name: string; onError: Step[] }
  | { id: string; t: 'fail'; v: Expr }
  | { id: string; t: 'return'; v: Expr }
  | { id: string; t: 'note'; text: string }
  | { id: string; t: 'code'; src: string };
export type StepType = Step['t'];

export interface Logic { v: 1; steps: Step[] }

export const HEADER = '// @eagle-logic ';

// ---------------------------------------------------------------- catalogue
export interface StepInfo { t: StepType; label: string; icon: string; group: string; color: string; hint: string; expert?: boolean }
export const STEP_TYPES: StepInfo[] = [
  { t: 'set', label: 'Set value', icon: 'edit', group: 'Values', color: 'blue', hint: 'Keep a value under a name for the next steps' },
  { t: 'setField', label: 'Set field', icon: 'edit', group: 'Values', color: 'blue', hint: 'Set one field of a record kept under a name' },
  { t: 'append', label: 'Add to list', icon: 'plus', group: 'Values', color: 'blue', hint: 'Add a value at the end of a list kept under a name' },
  { t: 'if', label: 'If … then … else', icon: 'diamond', group: 'Flow', color: 'purple', hint: 'Do steps only when a condition holds' },
  { t: 'each', label: 'For each item', icon: 'refresh', group: 'Flow', color: 'purple', hint: 'Do steps once for every item of a list' },
  { t: 'repeat', label: 'Repeat times', icon: 'refresh', group: 'Flow', color: 'purple', hint: 'Do steps a number of times' },
  { t: 'while', label: 'Repeat while', icon: 'refresh', group: 'Flow', color: 'purple', hint: 'Do steps while a condition holds (at most a limit of rounds)' },
  { t: 'stop', label: 'Leave the loop', icon: 'stop', group: 'Flow', color: 'purple', hint: 'Stop the loop it is in' },
  { t: 'try', label: 'If something fails', icon: 'shield', group: 'Flow', color: 'purple', hint: 'Do steps; when one fails, do other steps instead of failing' },
  { t: 'query', label: 'Find rows', icon: 'search', group: 'Business data', color: 'green', hint: 'Read rows of a table, with conditions, order and a limit' },
  { t: 'insert', label: 'Add row', icon: 'plus', group: 'Business data', color: 'green', hint: 'Add a row to a table' },
  { t: 'update', label: 'Change row', icon: 'edit', group: 'Business data', color: 'green', hint: 'Change fields of the row with a key' },
  { t: 'delete', label: 'Delete row', icon: 'trash', group: 'Business data', color: 'green', hint: 'Delete the row with a key' },
  { t: 'transition', label: 'Change state', icon: 'workflow', group: 'Business data', color: 'green', hint: 'Move a row to its next state (approve, ship, close …)' },
  { t: 'sequence', label: 'Next number', icon: 'list', group: 'Business data', color: 'green', hint: 'Take the next number of a document sequence' },
  { t: 'call', label: 'Run activity', icon: 'zap', group: 'Activities & events', color: 'orange', hint: 'Run another Business Activity and keep its result' },
  { t: 'publish', label: 'Publish event', icon: 'megaphone', group: 'Activities & events', color: 'orange', hint: 'Tell triggers and screens that something happened' },
  { t: 'config', label: 'Read settings', icon: 'gear', group: 'Activities & events', color: 'orange', hint: 'Read ERP / MES configuration from Administration' },
  { t: 'log', label: 'Write to log', icon: 'logs', group: 'Result', color: 'cyan', hint: 'Write a line to the execution log' },
  { t: 'progress', label: 'Report progress', icon: 'chart', group: 'Result', color: 'cyan', hint: 'Show how far the work is (0-100 %)' },
  { t: 'wait', label: 'Wait', icon: 'clock', group: 'Result', color: 'cyan', hint: 'Pause for a number of milliseconds' },
  { t: 'fail', label: 'Stop with error', icon: 'alert', group: 'Result', color: 'red', hint: 'Stop and report an error to the user' },
  { t: 'return', label: 'Finish with result', icon: 'checkCircle', group: 'Result', color: 'cyan', hint: 'Finish and give the result back' },
  { t: 'note', label: 'Note', icon: 'message', group: 'Result', color: 'gray', hint: 'A comment for the readers of this logic' },
  { t: 'code', label: 'JavaScript', icon: 'code', group: 'Expert', color: 'gray', hint: 'A line of JavaScript (expert mode)', expert: true }
];
export const stepInfo = (t: string) => STEP_TYPES.find((s) => s.t === t) || STEP_TYPES[STEP_TYPES.length - 1];

export interface OpInfo { op: string; label: string; kind: 'math' | 'compare' | 'logic' }
export const OPS: OpInfo[] = [
  { op: '+', label: '+', kind: 'math' }, { op: '-', label: '−', kind: 'math' }, { op: '*', label: '×', kind: 'math' }, { op: '/', label: '÷', kind: 'math' }, { op: '%', label: 'mod', kind: 'math' },
  { op: '==', label: '=', kind: 'compare' }, { op: '!=', label: '≠', kind: 'compare' }, { op: '>', label: '>', kind: 'compare' }, { op: '>=', label: '≥', kind: 'compare' },
  { op: '<', label: '<', kind: 'compare' }, { op: '<=', label: '≤', kind: 'compare' }, { op: 'and', label: 'and', kind: 'logic' }, { op: 'or', label: 'or', kind: 'logic' }
];
export interface FnInfo { fn: string; label: string; args: string[] }
export const FNS: FnInfo[] = [
  { fn: 'round', label: 'round', args: ['number', 'decimals'] }, { fn: 'abs', label: 'absolute', args: ['number'] },
  { fn: 'min', label: 'smaller of', args: ['a', 'b'] }, { fn: 'max', label: 'larger of', args: ['a', 'b'] },
  { fn: 'number', label: 'as number', args: ['value'] }, { fn: 'text', label: 'as text', args: ['value'] },
  { fn: 'join', label: 'join texts', args: ['a', 'b'] }, { fn: 'upper', label: 'UPPER CASE', args: ['text'] }, { fn: 'lower', label: 'lower case', args: ['text'] }, { fn: 'trim', label: 'trim', args: ['text'] },
  { fn: 'contains', label: 'contains', args: ['text or list', 'part'] }, { fn: 'isEmpty', label: 'is empty', args: ['value'] },
  { fn: 'count', label: 'count of', args: ['list'] }, { fn: 'sum', label: 'sum of field', args: ['list', 'field'] }, { fn: 'first', label: 'first of', args: ['list'] },
  { fn: 'field', label: 'field of', args: ['record', 'field'] },
  { fn: 'now', label: 'now (date and time)', args: [] }, { fn: 'today', label: 'today (date)', args: [] }, { fn: 'addDays', label: 'add days', args: ['date', 'days'] }
];
export const FILTER_OPS: { op: string; label: string; noValue?: boolean }[] = [
  { op: 'eq', label: '=' }, { op: 'ne', label: '≠' }, { op: 'gt', label: '>' }, { op: 'gte', label: '≥' }, { op: 'lt', label: '<' }, { op: 'lte', label: '≤' },
  { op: 'like', label: 'contains' }, { op: 'in', label: 'is one of' }, { op: 'null', label: 'is empty', noValue: true }, { op: 'notnull', label: 'is not empty', noValue: true }
];
export const USER_FIELDS = [{ value: 'username', label: 'user name' }, { value: 'displayName', label: 'display name' }, { value: 'id', label: 'user id' }];

// ---------------------------------------------------------------- creating
let seq = 0;
export const newId = () => 's' + Date.now().toString(36) + (++seq).toString(36);
export const txt = (v: string): Expr => ({ k: 'text', v });
export const num = (v: number): Expr => ({ k: 'num', v });
export function newStep(t: StepType): Step {
  const id = newId();
  switch (t) {
    case 'set': return { id, t, name: 'value', v: num(0) };
    case 'setField': return { id, t, name: 'record', field: 'field', v: txt('') };
    case 'append': return { id, t, name: 'list', v: txt('') };
    case 'if': return { id, t, branches: [{ cond: { k: 'op', op: '>', a: { k: 'input', path: 'qty' }, b: num(0) }, steps: [] }], otherwise: null };
    case 'each': return { id, t, name: 'item', list: { k: 'var', name: 'rows' }, steps: [] };
    case 'repeat': return { id, t, name: 'i', times: num(3), steps: [] };
    case 'while': return { id, t, cond: { k: 'bool', v: false }, max: 1000, steps: [] };
    case 'stop': return { id, t };
    case 'query': return { id, t, name: 'rows', table: '', filters: [], orderBy: '', desc: false, limit: 100, one: false };
    case 'insert': return { id, t, table: '', values: [], name: 'added' };
    case 'update': return { id, t, table: '', key: { k: 'input', path: 'id' }, values: [] };
    case 'delete': return { id, t, table: '', key: { k: 'input', path: 'id' } };
    case 'transition': return { id, t, table: '', key: { k: 'input', path: 'id' }, transition: '', note: txt('') };
    case 'sequence': return { id, t, name: 'number', sequence: '' };
    case 'call': return { id, t, activity: '', args: [], name: 'answer' };
    case 'publish': return { id, t, event: '', payload: [] };
    case 'config': return { id, t, name: 'settings', domain: 'erp', section: '' };
    case 'log': return { id, t, level: 'info', v: txt('') };
    case 'progress': return { id, t, v: num(50) };
    case 'wait': return { id, t, ms: num(1000) };
    case 'try': return { id, t, steps: [], name: 'error', onError: [] };
    case 'fail': return { id, t, v: txt('Something is wrong') };
    case 'return': return { id, t, v: { k: 'obj', fields: [{ key: 'ok', v: { k: 'bool', v: true } }] } };
    case 'note': return { id, t, text: '' };
    default: return { id, t: 'code', src: '' };
  }
}
export function emptyLogic(title?: string): Logic {
  return { v: 1, steps: [
    { id: newId(), t: 'log', level: 'info', v: { k: 'fn', fn: 'join', args: [txt('Started ' + (title || '') + ' with '), { k: 'fn', fn: 'text', args: [{ k: 'input', path: '' }] }] } },
    { id: newId(), t: 'return', v: { k: 'obj', fields: [{ key: 'ok', v: { k: 'bool', v: true } }] } }
  ] };
}

// A first plugin handler built with blocks: says hello to the name it is given.
export function helloLogic(): Logic {
  const name: Expr = { k: 'fn', fn: 'join', args: [txt('Hello '), { k: 'input', path: 'name' }] };
  return { v: 1, steps: [
    { id: newId(), t: 'log', level: 'info', v: { k: 'fn', fn: 'join', args: [txt('Hello from '), { k: 'user', field: 'username' }] } },
    { id: newId(), t: 'return', v: { k: 'obj', fields: [{ key: 'text', v: name }] } }
  ] };
}

// Child step lists of a step (for walking, moving and deleting).
export function childLists(s: Step): Step[][] {
  switch (s.t) {
    case 'if': return s.branches.map((b) => b.steps).concat(s.otherwise ? [s.otherwise] : []);
    case 'each': case 'repeat': case 'while': return [s.steps];
    case 'try': return [s.steps, s.onError];
    default: return [];
  }
}
export function walk(steps: Step[], fn: (s: Step, depth: number) => void, depth = 0) {
  steps.forEach((s) => { fn(s, depth); childLists(s).forEach((l) => walk(l, fn, depth + 1)); });
}
// Deep copy with fresh ids (duplicate, paste).
export function cloneStep(s: Step): Step {
  const c = JSON.parse(JSON.stringify(s));
  const fresh = (x: any) => { x.id = newId(); childLists(x).forEach((l) => l.forEach(fresh)); };
  fresh(c);
  return c;
}

// ---------------------------------------------------------------- reading a script
export function parseSource(src: string): Logic | null {
  const first = String(src || '').split('\n', 1)[0];
  if (first.indexOf(HEADER) !== 0) return null;
  try {
    const l = JSON.parse(first.slice(HEADER.length));
    return l && l.v === 1 && Array.isArray(l.steps) ? l : null;
  } catch (e) { return null; }
}

// ---------------------------------------------------------------- names
const RESERVED = ('break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return ' +
  'super switch this throw true try typeof var void while with yield let static implements interface package private protected public await async eagle input console undefined NaN Infinity ' +
  'Object Array String Number Boolean Math Date JSON Promise Error globalThis __r').split(' ');
export function nameProblem(n: string): string | null {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(n || '')) return 'A name starts with a letter and has only letters, digits and _';
  if (RESERVED.indexOf(n) >= 0) return '"' + n + '" is a reserved word';
  return null;
}
const id = (n: string) => (nameProblem(n) ? '_' + String(n || 'x').replace(/[^A-Za-z0-9_]/g, '_') : n);
const pathOf = (p?: string) => String(p || '').split('.').filter(Boolean).map((x) => '[' + JSON.stringify(x) + ']').join('');

// ---------------------------------------------------------------- expressions → JavaScript
export function exprJs(e: Expr | undefined | null): string {
  if (!e) return 'null';
  switch (e.k) {
    case 'text': return JSON.stringify(String(e.v));
    case 'num': return isFinite(Number(e.v)) ? String(Number(e.v)) : '0';
    case 'bool': return e.v ? 'true' : 'false';
    case 'empty': return 'null';
    case 'input': return e.path ? '__get(input, ' + JSON.stringify(e.path) + ')' : 'input';
    case 'var': return e.path ? '__get(' + id(e.name) + ', ' + JSON.stringify(e.path) + ')' : id(e.name);
    case 'user': return '(eagle.user ? eagle.user' + pathOf(e.field) + ' : null)';
    case 'not': return '!(' + exprJs(e.a) + ')';
    case 'op': {
      const a = exprJs(e.a); const b = exprJs(e.b);
      if (e.op === 'and') return '(' + a + ' && ' + b + ')';
      if (e.op === 'or') return '(' + a + ' || ' + b + ')';
      if (e.op === '==') return '__eq(' + a + ', ' + b + ')';
      if (e.op === '!=') return '!__eq(' + a + ', ' + b + ')';
      if (['+', '-', '*', '/', '%', '>', '>=', '<', '<='].indexOf(e.op) < 0) return 'null';
      if (e.op === '+') return '__add(' + a + ', ' + b + ')';
      return '(' + a + ' ' + e.op + ' ' + b + ')';
    }
    case 'fn': {
      const f = FNS.find((x) => x.fn === e.fn);
      if (!f) return 'null';
      return '__fn.' + f.fn + '(' + (e.args || []).slice(0, f.args.length).map(exprJs).join(', ') + ')';
    }
    case 'obj': return '{ ' + (e.fields || []).map((f) => JSON.stringify(f.key) + ': ' + exprJs(f.v)).join(', ') + ' }';
    case 'list': return '[' + (e.items || []).map(exprJs).join(', ') + ']';
    case 'code': return '(' + (e.src || 'null') + ')';
    default: return 'null';
  }
}

// Helpers the generated code uses (defined at its top; plain JavaScript the sandbox allows).
const RUNTIME = [
  'const __get = (o, p) => String(p).split(\'.\').reduce((x, k) => (x === null || x === undefined ? undefined : x[k]), o);',
  'const __eq = (a, b) => (a === null || a === undefined || b === null || b === undefined ? a == b : typeof a === \'number\' || typeof b === \'number\' ? Number(a) === Number(b) : String(a) === String(b));',
  'const __add = (a, b) => (typeof a === \'number\' && typeof b === \'number\' ? a + b : (typeof a === \'number\' || typeof b === \'number\') && isFinite(Number(a)) && isFinite(Number(b)) && a !== \'\' && b !== \'\' ? Number(a) + Number(b) : String(a === null || a === undefined ? \'\' : a) + String(b === null || b === undefined ? \'\' : b));',
  'const __day = (d) => { const x = d ? new Date(d) : new Date(); return x.getFullYear() + \'-\' + String(x.getMonth() + 1).padStart(2, \'0\') + \'-\' + String(x.getDate()).padStart(2, \'0\'); };',
  'const __fn = {',
  '  round: (n, d) => { const f = Math.pow(10, Number(d) || 0); return Math.round(Number(n) * f) / f; }, abs: (n) => Math.abs(Number(n)),',
  '  min: (a, b) => Math.min(Number(a), Number(b)), max: (a, b) => Math.max(Number(a), Number(b)),',
  '  number: (v) => (v === null || v === undefined || v === \'\' ? 0 : Number(v)), text: (v) => (v === null || v === undefined ? \'\' : typeof v === \'object\' ? JSON.stringify(v) : String(v)),',
  '  join: (a, b) => __fn.text(a) + __fn.text(b), upper: (s) => __fn.text(s).toUpperCase(), lower: (s) => __fn.text(s).toLowerCase(), trim: (s) => __fn.text(s).trim(),',
  '  contains: (a, b) => (Array.isArray(a) ? a.some((x) => __eq(x, b)) : __fn.text(a).indexOf(__fn.text(b)) >= 0),',
  '  isEmpty: (v) => v === null || v === undefined || v === \'\' || (Array.isArray(v) && !v.length) || (typeof v === \'object\' && !Array.isArray(v) && !Object.keys(v).length),',
  '  count: (l) => (Array.isArray(l) ? l.length : 0), first: (l) => (Array.isArray(l) && l.length ? l[0] : null),',
  '  sum: (l, f) => (Array.isArray(l) ? l.reduce((s, x) => s + (Number(f ? __get(x, f) : x) || 0), 0) : 0), field: (o, f) => __get(o, f),',
  '  now: () => new Date().toISOString(), today: () => __day(), addDays: (d, n) => { const x = new Date(d || Date.now()); x.setDate(x.getDate() + (Number(n) || 0)); return __day(x); }',
  '};'
];

// ---------------------------------------------------------------- steps → JavaScript
export interface Compiled { code: string; lines: Record<number, string> }
export function compile(logic: Logic): Compiled {
  const out: string[] = [];
  const lines: Record<number, string> = {};
  const declared = new Set<string>(); // names already declared with let (top level and loops)
  let loop = 0;
  const emit = (depth: number, text: string, stepId?: string) => { out.push('  '.repeat(depth) + text); if (stepId) lines[out.length + 1] = stepId; };
  const assign = (depth: number, name: string, value: string, stepId: string) => {
    const n = id(name);
    if (declared.has(n)) emit(depth, n + ' = ' + value + ';', stepId);
    else { declared.add(n); emit(depth, 'let ' + n + ' = ' + value + ';', stepId); }
  };
  const obj = (fields: Field[]) => '{ ' + (fields || []).filter((f) => f.key).map((f) => JSON.stringify(f.key) + ': ' + exprJs(f.v)).join(', ') + ' }';
  const block = (steps: Step[], depth: number) => steps.forEach((s) => one(s, depth));
  // Names are declared at the top (let) so a value set inside an if or a loop is visible after it.
  const hoist = () => {
    const names: string[] = [];
    walk(logic.steps, (s) => {
      const n = s.t === 'set' || s.t === 'query' || s.t === 'sequence' || s.t === 'config' ? s.name : (s.t === 'insert' || s.t === 'call') ? s.name : '';
      if (n && names.indexOf(id(n)) < 0) names.push(id(n));
    });
    return names;
  };
  function one(s: Step, d: number) {
    switch (s.t) {
      case 'set': assign(d, s.name, exprJs(s.v), s.id); break;
      case 'setField': emit(d, 'if (' + id(s.name) + ' === null || typeof ' + id(s.name) + ' !== \'object\') ' + id(s.name) + ' = {}; ' + id(s.name) + '[' + JSON.stringify(s.field) + '] = ' + exprJs(s.v) + ';', s.id); break;
      case 'append': emit(d, 'if (!Array.isArray(' + id(s.name) + ')) ' + id(s.name) + ' = []; ' + id(s.name) + '.push(' + exprJs(s.v) + ');', s.id); break;
      case 'if':
        s.branches.forEach((b, i) => { emit(d, (i ? '} else if (' : 'if (') + exprJs(b.cond) + ') {', i ? undefined : s.id); block(b.steps, d + 1); });
        if (s.otherwise) { emit(d, '} else {'); block(s.otherwise, d + 1); }
        emit(d, '}');
        break;
      case 'each': { emit(d, 'for (const ' + id(s.name) + ' of (Array.isArray(' + exprJs(s.list) + ') ? ' + exprJs(s.list) + ' : [])) {', s.id); block(s.steps, d + 1); emit(d, '}'); break; }
      case 'repeat': emit(d, 'for (let ' + id(s.name) + ' = 1; ' + id(s.name) + ' <= Number(' + exprJs(s.times) + '); ' + id(s.name) + '++) {', s.id); block(s.steps, d + 1); emit(d, '}'); break;
      case 'while': {
        const c = '__n' + (++loop);
        emit(d, 'for (let ' + c + ' = 0; ' + exprJs(s.cond) + '; ' + c + '++) {', s.id);
        emit(d + 1, 'if (' + c + ' >= ' + Math.max(1, Math.min(Number(s.max) || 1000, 1000000)) + ') throw new Error(\'The loop ran more than ' + (Number(s.max) || 1000) + ' times\');');
        block(s.steps, d + 1); emit(d, '}');
        break;
      }
      case 'stop': emit(d, 'break;', s.id); break;
      case 'query': {
        const filters = '[' + (s.filters || []).filter((f) => f.column).map((f) => '{ column: ' + JSON.stringify(f.column) + ', op: ' + JSON.stringify(f.op || 'eq') + (FILTER_OPS.some((o) => o.op === f.op && o.noValue) ? '' : ', value: ' + exprJs(f.v)) + ' }').join(', ') + ']';
        const opts = '{ ' + [s.orderBy ? 'orderBy: ' + JSON.stringify(s.orderBy) + ', desc: ' + !!s.desc : '', 'limit: ' + (s.one ? 1 : Math.max(1, Math.min(Number(s.limit) || 100, 5000)))].filter(Boolean).join(', ') + ' }';
        const call = 'await eagle.data.rows(' + JSON.stringify(s.table) + ', ' + filters + ', ' + opts + ')';
        assign(d, s.name, s.one ? '__fn.first(' + call + ')' : call, s.id);
        break;
      }
      case 'insert': { const c = 'await eagle.data.insert(' + JSON.stringify(s.table) + ', ' + obj(s.values) + ')'; if (s.name) assign(d, s.name, c, s.id); else emit(d, c + ';', s.id); break; }
      case 'update': emit(d, 'await eagle.data.update(' + JSON.stringify(s.table) + ', ' + exprJs(s.key) + ', ' + obj(s.values) + ');', s.id); break;
      case 'delete': emit(d, 'await eagle.data.delete(' + JSON.stringify(s.table) + ', ' + exprJs(s.key) + ');', s.id); break;
      case 'transition': emit(d, 'await eagle.data.transition(' + JSON.stringify(s.table) + ', ' + exprJs(s.key) + ', ' + JSON.stringify(s.transition) + ', ' + exprJs(s.note) + ');', s.id); break;
      case 'sequence': assign(d, s.name, 'await eagle.data.sequence(' + JSON.stringify(s.sequence) + ')', s.id); break;
      case 'call': { const c = 'await eagle.call(' + JSON.stringify(s.activity) + ', ' + obj(s.args) + ')'; if (s.name) assign(d, s.name, c, s.id); else emit(d, c + ';', s.id); break; }
      case 'publish': emit(d, 'await eagle.publish(' + JSON.stringify(s.event) + ', ' + obj(s.payload) + ');', s.id); break;
      case 'config': assign(d, s.name, 'await eagle.config(' + JSON.stringify(s.domain) + (s.section ? ', ' + JSON.stringify(s.section) : '') + ')', s.id); break;
      case 'log': emit(d, 'eagle.' + (s.level === 'warn' ? 'warn' : s.level === 'error' ? 'error' : 'log') + '(' + exprJs(s.v) + ');', s.id); break;
      case 'progress': emit(d, 'eagle.progress(' + exprJs(s.v) + ');', s.id); break;
      case 'wait': emit(d, 'await eagle.sleep(' + exprJs(s.ms) + ');', s.id); break;
      case 'try': {
        emit(d, 'try {', s.id); block(s.steps, d + 1);
        emit(d, '} catch (' + id(s.name || 'error') + '__e) {');
        emit(d + 1, 'const ' + id(s.name || 'error') + ' = ' + id(s.name || 'error') + '__e && ' + id(s.name || 'error') + '__e.message ? ' + id(s.name || 'error') + '__e.message : String(' + id(s.name || 'error') + '__e);');
        block(s.onError, d + 1); emit(d, '}');
        break;
      }
      case 'fail': emit(d, 'throw new Error(__fn.text(' + exprJs(s.v) + '));', s.id); break;
      case 'return': emit(d, 'return ' + exprJs(s.v) + ';', s.id); break;
      case 'note': String(s.text || '').split('\n').forEach((l, i) => emit(d, '// ' + l, i ? undefined : s.id)); break;
      case 'code': String(s.src || '').split('\n').forEach((l, i) => emit(d, l, i ? undefined : s.id)); break;
      default: break;
    }
  }
  RUNTIME.forEach((l) => out.push(l));
  const names = hoist();
  if (names.length) { out.push('let ' + names.join(', ') + ';'); names.forEach((n) => declared.add(n)); }
  block(logic.steps, 0);
  const json = JSON.stringify(logic).replace(/[\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16));
  return { code: HEADER + json + '\n' + out.join('\n') + '\n', lines };
}

// ---------------------------------------------------------------- reading expressions back as words
export function exprText(e: Expr | undefined | null): string {
  if (!e) return '∅';
  switch (e.k) {
    case 'text': return '"' + e.v + '"';
    case 'num': return String(e.v);
    case 'bool': return e.v ? 'yes' : 'no';
    case 'empty': return 'empty';
    case 'input': return e.path ? 'input ' + e.path : 'the whole input';
    case 'var': return e.name + (e.path ? '.' + e.path : '');
    case 'user': return 'user ' + e.field;
    case 'not': return 'not ' + exprText(e.a);
    case 'op': { const o = OPS.find((x) => x.op === e.op); return '(' + exprText(e.a) + ' ' + (o ? o.label : e.op) + ' ' + exprText(e.b) + ')'; }
    case 'fn': { const f = FNS.find((x) => x.fn === e.fn); return (f ? f.label : e.fn) + '(' + (e.args || []).map(exprText).join(', ') + ')'; }
    case 'obj': return '{' + (e.fields || []).map((f) => f.key + ': ' + exprText(f.v)).join(', ') + '}';
    case 'list': return '[' + (e.items || []).map(exprText).join(', ') + ']';
    case 'code': return e.src;
    default: return '?';
  }
}

// Problems a step list has (shown on the block and in Problems), by step id.
export function check(logic: Logic, known: { tables: string[]; activities: string[] }): Record<string, string> {
  const p: Record<string, string> = {};
  const loops: string[] = [];
  const visit = (steps: Step[], inLoop: boolean) => steps.forEach((s) => {
    const n = (s as any).name;
    if (['set', 'query', 'sequence', 'config', 'each', 'repeat', 'setField', 'append'].indexOf(s.t) >= 0 || ((s.t === 'insert' || s.t === 'call') && n)) { const np = nameProblem(n); if (np) p[s.id] = np; }
    if ((s.t === 'query' || s.t === 'insert' || s.t === 'update' || s.t === 'delete' || s.t === 'transition')) {
      if (!s.table) p[s.id] = 'Choose a table';
      else if (known.tables.length && known.tables.indexOf(s.table) < 0) p[s.id] = 'Table ' + s.table + ' does not exist';
    }
    if (s.t === 'call') { if (!s.activity) p[s.id] = 'Choose an activity'; else if (known.activities.length && known.activities.indexOf(s.activity) < 0) p[s.id] = 'Activity ' + s.activity + ' does not exist'; }
    if (s.t === 'publish' && !s.event) p[s.id] = 'Give the event code';
    if (s.t === 'transition' && !s.transition) p[s.id] = 'Give the transition name';
    if (s.t === 'sequence' && !s.sequence) p[s.id] = 'Give the sequence name';
    if (s.t === 'stop' && !inLoop) p[s.id] = 'Leave the loop works only inside a loop';
    const kids = childLists(s);
    const isLoop = s.t === 'each' || s.t === 'repeat' || s.t === 'while';
    if (isLoop) loops.push(s.id);
    kids.forEach((l) => visit(l, inLoop || isLoop));
  });
  visit(logic.steps, false);
  return p;
}
