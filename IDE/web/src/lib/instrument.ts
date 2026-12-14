// Prepares a Business Script for step debugging: wraps it exactly like Eagle Engine does
// (async function (input, eagle, console) { ... }) and inserts `await __dbg(line, () => ({ vars }))`
// before every statement of every async function, so the debugger can pause there and show variables.
import { parse } from 'acorn';

export interface Instrumented { code: string; lines: number[] }
export class ScriptSyntaxError extends Error { line: number; column: number; constructor(m: string, line: number, column: number) { super(m); this.line = line; this.column = column; } }

const HEADER = 'self.__main = async function (input, eagle, console) {\n';
const SKIP_NAMES = new Set(['arguments', '__dbg', '__v', 'eagle', 'console']); // eagle and console are the runtime API, not data

type Node = any;

function patternNames(p: Node, out: Set<string>) {
  if (!p) return;
  switch (p.type) {
    case 'Identifier': out.add(p.name); break;
    case 'ObjectPattern': p.properties.forEach((x: Node) => patternNames(x.type === 'RestElement' ? x.argument : x.value, out)); break;
    case 'ArrayPattern': p.elements.forEach((x: Node) => patternNames(x, out)); break;
    case 'AssignmentPattern': patternNames(p.left, out); break;
    case 'RestElement': patternNames(p.argument, out); break;
    default: break;
  }
}

// Names declared directly in a function (params, var/let/const, function and class declarations), not in nested functions.
function declaredIn(fn: Node): Set<string> {
  const names = new Set<string>();
  (fn.params || []).forEach((p: Node) => patternNames(p, names));
  const walk = (n: Node) => {
    if (!n || typeof n.type !== 'string') return;
    if (n.type === 'VariableDeclaration') n.declarations.forEach((d: Node) => patternNames(d.id, names));
    if ((n.type === 'FunctionDeclaration' || n.type === 'ClassDeclaration') && n.id) names.add(n.id.name);
    if (n.type === 'CatchClause' && n.param) patternNames(n.param, names);
    if (n !== fn.body && /Function/.test(n.type)) return; // nested function: its own scope
    for (const k of Object.keys(n)) {
      if (k === 'loc' || k === 'start' || k === 'end') continue;
      const v = n[k];
      if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v.type === 'string') walk(v);
    }
  };
  walk(fn.body);
  return names;
}

export function instrument(source: string): Instrumented {
  const wrapped = HEADER + source + '\n};\n';
  let ast: Node;
  try {
    ast = parse(wrapped, { ecmaVersion: 2020, sourceType: 'script', locations: true, allowReturnOutsideFunction: false });
  } catch (e: any) {
    const line = e.loc ? e.loc.line - 1 : 0;
    throw new ScriptSyntaxError(String(e.message).replace(/\s*\(\d+:\d+\)$/, '') + ' (line ' + line + ')', line, e.loc ? e.loc.column + 1 : 0);
  }
  const inserts: { pos: number; text: string }[] = [];
  const lines = new Set<number>();
  const fnStack: { async: boolean; names: Set<string> }[] = [];

  const visible = () => {
    const all = new Set<string>();
    fnStack.forEach((f) => f.names.forEach((n) => { if (!SKIP_NAMES.has(n)) all.add(n); }));
    return Array.from(all);
  };
  const probe = (stmt: Node) => {
    const line = stmt.loc.start.line - 1;
    lines.add(line);
    const vars = visible().map((n) => JSON.stringify(n) + ': __v(() => ' + n + ')').join(', ');
    return 'await __dbg(' + line + ', () => ({' + vars + '}));';
  };
  const inAsync = () => fnStack.length > 0 && fnStack[fnStack.length - 1].async;

  const stmtList = (list: Node[]) => {
    list.forEach((s) => {
      if (inAsync() && s.type !== 'FunctionDeclaration' && s.type !== 'EmptyStatement') inserts.push({ pos: s.start, text: probe(s) + ' ' });
      walk(s);
    });
  };
  // A single statement used as a body (if (x) y; / for (...) y;) becomes a block with the probe.
  const single = (s: Node) => {
    if (!s) return;
    if (s.type === 'BlockStatement') { walk(s); return; }
    if (inAsync() && s.type !== 'EmptyStatement') {
      inserts.push({ pos: s.start, text: '{ ' + probe(s) + ' ' });
      inserts.push({ pos: s.end, text: ' }' });
    }
    walk(s);
  };

  function walk(n: Node): void {
    if (!n || typeof n.type !== 'string') return;
    if (/Function/.test(n.type)) {
      const isMain = fnStack.length === 0 && n.type === 'FunctionExpression' && n.async;
      fnStack.push({ async: !!n.async, names: declaredIn(n) });
      if (isMain) fnStack[0].names.add('input');
      if (n.body.type === 'BlockStatement') stmtList(n.body.body); else walk(n.body);
      fnStack.pop();
      return;
    }
    switch (n.type) {
      case 'Program': n.body.forEach(walk); return;
      case 'BlockStatement': stmtList(n.body); return;
      case 'SwitchCase': if (n.test) walk(n.test); stmtList(n.consequent); return;
      case 'IfStatement': walk(n.test); single(n.consequent); if (n.alternate) { if (n.alternate.type === 'IfStatement') walk(n.alternate); else single(n.alternate); } return;
      case 'ForStatement': walk(n.init); walk(n.test); walk(n.update); single(n.body); return;
      case 'ForInStatement': case 'ForOfStatement': walk(n.left); walk(n.right); single(n.body); return;
      case 'WhileStatement': walk(n.test); single(n.body); return;
      case 'DoWhileStatement': single(n.body); walk(n.test); return;
      case 'LabeledStatement': single(n.body); return;
      default: break;
    }
    for (const k of Object.keys(n)) {
      if (k === 'loc' || k === 'start' || k === 'end') continue;
      const v = n[k];
      if (Array.isArray(v)) v.forEach((x) => walk(x)); else if (v && typeof v.type === 'string') walk(v);
    }
  }
  walk(ast);

  inserts.sort((a, b) => b.pos - a.pos);
  let code = wrapped;
  inserts.forEach((i) => { code = code.slice(0, i.pos) + i.text + code.slice(i.pos); });
  return { code, lines: Array.from(lines).sort((a, b) => a - b) };
}

// Syntax check only (same wrapper as Eagle Engine); returns null when the script compiles.
export function checkSyntax(source: string): { line: number; column: number; message: string } | null {
  try { parse(HEADER + source + '\n};\n', { ecmaVersion: 2020, sourceType: 'script', locations: true }); return null; }
  catch (e: any) { return { line: e.loc ? e.loc.line - 1 : 0, column: e.loc ? e.loc.column + 1 : 0, message: String(e.message).replace(/\s*\(\d+:\d+\)$/, '') }; }
}
