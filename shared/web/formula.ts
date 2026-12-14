// Spreadsheet formula engine: =A1+B2*2, ranges (A1:C3), functions, comparison and text operators,
// cycle and error detection. Values are numbers, strings, booleans or error strings ("#DIV/0!").
export type Value = number | string | boolean | null;
export const ERR = { ref: '#REF!', name: '#NAME?', div: '#DIV/0!', value: '#VALUE!', cycle: '#CYCLE!', na: '#N/A', parse: '#ERROR!' };
export function isError(v: any): boolean { return typeof v === 'string' && /^#[A-Z/0!?]+[!?]?$/.test(v) && Object.values(ERR).indexOf(v) >= 0; }

export function colName(i: number): string { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }
export function colIndex(s: string): number { let n = 0; for (const ch of s.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; }
export function parseRef(ref: string): { c: number; r: number } | null { const m = /^\$?([A-Z]{1,3})\$?(\d{1,5})$/i.exec(ref); return m ? { c: colIndex(m[1]), r: Number(m[2]) - 1 } : null; }
export function refName(c: number, r: number) { return colName(c) + (r + 1); }

type Tok = { t: 'num' | 'str' | 'ref' | 'range' | 'id' | 'op' | 'lp' | 'rp' | 'comma' | 'bool'; v: string };

function lex(src: string): Tok[] {
  const out: Tok[] = []; let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '"') { let j = i + 1; let s = ''; while (j < src.length) { if (src[j] === '"' && src[j + 1] === '"') { s += '"'; j += 2; continue; } if (src[j] === '"') break; s += src[j++]; } out.push({ t: 'str', v: s }); i = j + 1; continue; }
    const num = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(src.slice(i));
    if (num) { out.push({ t: 'num', v: num[0] }); i += num[0].length; continue; }
    const rng = /^\$?[A-Za-z]{1,3}\$?\d{1,5}:\$?[A-Za-z]{1,3}\$?\d{1,5}/.exec(src.slice(i));
    if (rng) { out.push({ t: 'range', v: rng[0].toUpperCase().replace(/\$/g, '') }); i += rng[0].length; continue; }
    const id = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(src.slice(i));
    if (id) {
      const w = id[0];
      if (/^\$?[A-Za-z]{1,3}\$?\d{1,5}$/.test(w) && src[i + w.length] !== '(') out.push({ t: 'ref', v: w.toUpperCase() });
      else if (/^(TRUE|FALSE)$/i.test(w)) out.push({ t: 'bool', v: w.toUpperCase() });
      else out.push({ t: 'id', v: w.toUpperCase() });
      i += w.length; continue;
    }
    if (c === '$') { i++; continue; }
    const two = src.slice(i, i + 2);
    if (two === '<=' || two === '>=' || two === '<>') { out.push({ t: 'op', v: two }); i += 2; continue; }
    if ('+-*/^&=<>%'.indexOf(c) >= 0) { out.push({ t: 'op', v: c }); i++; continue; }
    if (c === '(') { out.push({ t: 'lp', v: c }); i++; continue; }
    if (c === ')') { out.push({ t: 'rp', v: c }); i++; continue; }
    if (c === ',' || c === ';') { out.push({ t: 'comma', v: ',' }); i++; continue; }
    throw new Error('Unexpected ' + c);
  }
  return out;
}

type Node = { k: 'lit'; v: Value } | { k: 'ref'; ref: string } | { k: 'range'; a: string; b: string } | { k: 'fn'; name: string; args: Node[] } | { k: 'un'; op: string; a: Node } | { k: 'bin'; op: string; a: Node; b: Node } | { k: 'pct'; a: Node };

function parse(src: string): Node {
  const toks = lex(src); let p = 0;
  const peek = () => toks[p]; const next = () => toks[p++];
  const PREC: Record<string, number> = { '=': 1, '<>': 1, '<': 1, '>': 1, '<=': 1, '>=': 1, '&': 2, '+': 3, '-': 3, '*': 4, '/': 4, '^': 5 };
  function primary(): Node {
    const t = next();
    if (!t) throw new Error('Unexpected end');
    if (t.t === 'num') return { k: 'lit', v: Number(t.v) };
    if (t.t === 'str') return { k: 'lit', v: t.v };
    if (t.t === 'bool') return { k: 'lit', v: t.v === 'TRUE' };
    if (t.t === 'ref') return { k: 'ref', ref: t.v.replace(/\$/g, '') };
    if (t.t === 'range') { const [a, b] = t.v.split(':'); return { k: 'range', a, b }; }
    if (t.t === 'op' && (t.v === '-' || t.v === '+')) return { k: 'un', op: t.v, a: expr(5) };
    if (t.t === 'lp') { const e = expr(0); if (!next() || toks[p - 1].t !== 'rp') throw new Error('Missing )'); return e; }
    if (t.t === 'id') {
      if (!peek() || peek().t !== 'lp') throw new Error('Unknown name ' + t.v);
      next(); const args: Node[] = [];
      if (peek() && peek().t === 'rp') { next(); return { k: 'fn', name: t.v, args }; }
      for (;;) { args.push(expr(0)); const s = next(); if (!s) throw new Error('Missing )'); if (s.t === 'rp') break; if (s.t !== 'comma') throw new Error('Expected , or )'); }
      return { k: 'fn', name: t.v, args };
    }
    throw new Error('Unexpected ' + t.v);
  }
  function expr(min: number): Node {
    let a = primary();
    for (;;) {
      const t = peek();
      if (t && t.t === 'op' && t.v === '%') { next(); a = { k: 'pct', a }; continue; }
      if (!t || t.t !== 'op' || PREC[t.v] === undefined || PREC[t.v] < min) return a;
      next();
      const b = expr(t.v === '^' ? PREC[t.v] : PREC[t.v] + 1);
      a = { k: 'bin', op: t.v, a, b };
    }
  }
  const e = expr(0);
  if (p < toks.length) throw new Error('Unexpected ' + toks[p].v);
  return e;
}

class FErr extends Error { code: string; constructor(code: string) { super(code); this.code = code; } }

function num(v: any): number {
  if (isError(v)) throw new FErr(v);
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v === null || v === '') return 0;
  const n = Number(v); if (isNaN(n)) throw new FErr(ERR.value); return n;
}
function str(v: any): string { if (isError(v)) throw new FErr(v); if (v === null) return ''; if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'; return String(v); }
function bool(v: any): boolean { if (isError(v)) throw new FErr(v); if (typeof v === 'string') { if (/^true$/i.test(v)) return true; if (/^false$/i.test(v) || v === '') return false; } return !!num(v); }
function flat(args: any[]): any[] { return args.reduce((a, x) => a.concat(Array.isArray(x) ? flat(x) : [x]), []); }
function nums(args: any[]): number[] { return flat(args).filter((v) => typeof v === 'number' || (typeof v === 'string' && v !== '' && !isNaN(Number(v)) && !isError(v)) || isError(v)).map(num); }
function criteria(c: any): (v: any) => boolean {
  const s = str(c); const m = /^(<=|>=|<>|<|>|=)?(.*)$/.exec(s)!; const op = m[1] || '='; const rhs = m[2];
  const isNum = rhs !== '' && !isNaN(Number(rhs));
  return (v: any) => {
    const a = isNum ? (v === null || v === '' || isNaN(Number(v)) ? NaN : Number(v)) : str(v).toLowerCase(); const b = isNum ? Number(rhs) : rhs.toLowerCase();
    switch (op) { case '=': return a === b; case '<>': return a !== b; case '<': return a < b; case '>': return a > b; case '<=': return a <= b; default: return a >= b; }
  };
}

const FNS: Record<string, (args: any[], raw: Node[], ev: (n: Node) => any) => Value> = {
  SUM: (a) => nums(a).reduce((s, x) => s + x, 0),
  AVERAGE: (a) => { const n = nums(a); if (!n.length) throw new FErr(ERR.div); return n.reduce((s, x) => s + x, 0) / n.length; },
  MIN: (a) => { const n = nums(a); return n.length ? Math.min(...n) : 0; },
  MAX: (a) => { const n = nums(a); return n.length ? Math.max(...n) : 0; },
  COUNT: (a) => flat(a).filter((v) => typeof v === 'number').length,
  COUNTA: (a) => flat(a).filter((v) => v !== null && v !== '').length,
  ROUND: (a) => { const f = Math.pow(10, a.length > 1 ? num(a[1]) : 0); return Math.round(num(a[0]) * f) / f; },
  ABS: (a) => Math.abs(num(a[0])),
  SQRT: (a) => { const n = num(a[0]); if (n < 0) throw new FErr(ERR.value); return Math.sqrt(n); },
  POWER: (a) => Math.pow(num(a[0]), num(a[1])),
  MOD: (a) => { const d = num(a[1]); if (d === 0) throw new FErr(ERR.div); return num(a[0]) % d; },
  CONCAT: (a) => flat(a).map(str).join(''),
  CONCATENATE: (a) => flat(a).map(str).join(''),
  LEN: (a) => str(a[0]).length,
  UPPER: (a) => str(a[0]).toUpperCase(),
  LOWER: (a) => str(a[0]).toLowerCase(),
  TRIM: (a) => str(a[0]).trim(),
  LEFT: (a) => str(a[0]).slice(0, a.length > 1 ? num(a[1]) : 1),
  RIGHT: (a) => { const s = str(a[0]); const n = a.length > 1 ? num(a[1]) : 1; return n ? s.slice(-n) : ''; },
  AND: (a) => flat(a).every(bool),
  OR: (a) => flat(a).some(bool),
  NOT: (a) => !bool(a[0]),
  TODAY: () => new Date().toISOString().slice(0, 10),
  NOW: () => new Date().toISOString().replace('T', ' ').slice(0, 19),
  SUMIF: (a) => { const r = flat([a[0]]); const s = a.length > 2 ? flat([a[2]]) : r; const m = criteria(a[1]); return r.reduce((t: number, v: any, i: number) => t + (m(v) ? (Number(s[i]) || 0) : 0), 0); },
  COUNTIF: (a) => { const m = criteria(a[1]); return flat([a[0]]).filter(m).length; },
  AVERAGEIF: (a) => { const r = flat([a[0]]); const s = a.length > 2 ? flat([a[2]]) : r; const m = criteria(a[1]); const v = r.map((x: any, i: number) => (m(x) ? Number(s[i]) || 0 : null)).filter((x: any) => x !== null) as number[]; if (!v.length) throw new FErr(ERR.div); return v.reduce((t, x) => t + x, 0) / v.length; }
};
// Functions that need lazy or 2-D arguments.
const LAZY: Record<string, (raw: Node[], ev: (n: Node) => any, ev2d: (n: Node) => any[][]) => Value> = {
  IF: (raw, ev) => (bool(ev(raw[0])) ? (raw.length > 1 ? ev(raw[1]) : true) : (raw.length > 2 ? ev(raw[2]) : false)),
  IFERROR: (raw, ev) => { try { const v = ev(raw[0]); if (isError(v)) return ev(raw[1]); return v; } catch (e) { return ev(raw[1]); } },
  VLOOKUP: (raw, ev, ev2d) => {
    const key = ev(raw[0]); const table = ev2d(raw[1]); const col = num(ev(raw[2])) - 1; const exact = raw.length > 3 ? !bool(ev(raw[3])) : false;
    if (col < 0 || !table.length || col >= table[0].length) throw new FErr(ERR.ref);
    if (exact || typeof key === 'string') { const row = table.find((r) => (typeof key === 'string' ? str(r[0]).toLowerCase() === key.toLowerCase() : r[0] === key)); if (!row) throw new FErr(ERR.na); return row[col]; }
    let hit: any[] | null = null; for (const r of table) { if (typeof r[0] === 'number' && r[0] <= num(key)) hit = r; }
    if (!hit) throw new FErr(ERR.na); return hit[col];
  }
};
export const FUNCTIONS = Object.keys(FNS).concat(Object.keys(LAZY)).sort();

// Evaluates every cell. cells: raw input by reference ("A1" -> "=SUM(B1:B3)").
export function computeAll(cells: Record<string, string>): Record<string, Value> {
  const out: Record<string, Value> = {};
  const state: Record<string, 0 | 1> = {};
  const literal = (raw: string): Value => {
    if (raw === undefined || raw === null || raw === '') return null;
    const t = raw.trim();
    if (t !== '' && !isNaN(Number(t))) return Number(t);
    if (/^(true|false)$/i.test(t)) return /^true$/i.test(t);
    return raw;
  };
  const cell = (ref: string): Value => {
    if (out[ref] !== undefined) return out[ref];
    if (state[ref] === 1) throw new FErr(ERR.cycle);
    const raw = cells[ref];
    if (raw === undefined || raw === '' || raw[0] !== '=') { const v = literal(raw); out[ref] = v; return v; }
    state[ref] = 1;
    let v: Value;
    try { v = evaluate(parse(raw.slice(1))); if (typeof v === 'number' && !isFinite(v)) v = ERR.div; }
    catch (e: any) { v = e instanceof FErr ? e.code : /Unknown name|Unexpected|Missing|Expected/.test(e.message) ? (/Unknown name/.test(e.message) ? ERR.name : ERR.parse) : ERR.value; }
    state[ref] = 0;
    out[ref] = v;
    return v;
  };
  const range2d = (a: string, b: string): Value[][] => {
    const p = parseRef(a); const q = parseRef(b); if (!p || !q) throw new FErr(ERR.ref);
    const rows: Value[][] = [];
    for (let r = Math.min(p.r, q.r); r <= Math.max(p.r, q.r); r++) { const row: Value[] = []; for (let c = Math.min(p.c, q.c); c <= Math.max(p.c, q.c); c++) row.push(cell(refName(c, r))); rows.push(row); }
    return rows;
  };
  function evaluate(n: Node): any {
    switch (n.k) {
      case 'lit': return n.v;
      case 'ref': { if (!parseRef(n.ref)) throw new FErr(ERR.ref); const v = cell(n.ref); if (isError(v)) throw new FErr(v as string); return v; }
      case 'range': return range2d(n.a, n.b);
      case 'pct': return num(evaluate(n.a)) / 100;
      case 'un': return n.op === '-' ? -num(evaluate(n.a)) : num(evaluate(n.a));
      case 'fn': {
        if (LAZY[n.name]) return LAZY[n.name](n.args, evaluate, (x) => (x.k === 'range' ? range2d(x.a, x.b) : [[evaluate(x)]]));
        const f = FNS[n.name]; if (!f) throw new FErr(ERR.name);
        return f(n.args.map(evaluate), n.args, evaluate);
      }
      case 'bin': {
        const a = evaluate(n.a); const b = evaluate(n.b);
        switch (n.op) {
          case '+': return num(a) + num(b);
          case '-': return num(a) - num(b);
          case '*': return num(a) * num(b);
          case '/': { const d = num(b); if (d === 0) throw new FErr(ERR.div); return num(a) / d; }
          case '^': return Math.pow(num(a), num(b));
          case '&': return str(a) + str(b);
          default: {
            const x = typeof a === 'string' && typeof b === 'string' ? a.toLowerCase() : typeof a === 'number' || typeof b === 'number' ? num(a) : str(a);
            const y = typeof a === 'string' && typeof b === 'string' ? b.toLowerCase() : typeof a === 'number' || typeof b === 'number' ? num(b) : str(b);
            switch (n.op) { case '=': return x === y; case '<>': return x !== y; case '<': return x < y; case '>': return x > y; case '<=': return x <= y; default: return x >= y; }
          }
        }
      }
      default: return null;
    }
  }
  Object.keys(cells).forEach((k) => { try { cell(k); } catch (e: any) { out[k] = e instanceof FErr ? e.code : ERR.value; } });
  return out;
}

export function display(v: Value): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Math.round(v * 1e10) / 1e10);
  return v;
}

// Moves the relative references of a formula by (dc, dr), as when a cell is copied (A1 -> B2). $A$1 stays.
export function shiftFormula(f: string, dc: number, dr: number): string {
  if (!f || f[0] !== '=') return f;
  return '=' + f.slice(1).replace(/("[^"]*")|(\$?)([A-Z]{1,3})(\$?)(\d{1,5})(?![\w(])/gi, (m, s, dcol, col, drow, row) => {
    if (s) return s;
    const c = dcol ? colIndex(col) : colIndex(col) + dc; const r = drow ? Number(row) - 1 : Number(row) - 1 + dr;
    if (c < 0 || r < 0) return ERR.ref;
    return (dcol || '') + colName(c) + (drow || '') + (r + 1);
  });
}
