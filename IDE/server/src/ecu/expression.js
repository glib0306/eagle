'use strict';
// Safe expression evaluator for workflow conditions, input mappings and event filters.
// No eval / Function: a small recursive-descent parser over a fixed grammar.
//   literals: numbers, 'strings', "strings", true, false, null
//   paths:    vars.order.total, items[0].qty, event.value
//   ops:      ! - (unary)  * / %  + -  < <= > >=  == != === !==  &&  ||  ?:
//   helpers:  len(x) lower(x) upper(x) abs(x) round(x[,n]) min(a,b) max(a,b) contains(a,b) exists(x) now()
//             floor(x) ceil(x) number(x) text(x) coalesce(a,b,...) concat(a,b,...) today() days(from,to) addDays(date,n)
//             year(d) month(d) day(d) weekday(d) isWeekend(d) addMonths(d,n) startOfMonth(d) endOfMonth(d)
//             kpi(id, inputs) (ISO 22400-2: kpi('oee', vars.shift) is the OEE in percent)
//             (dates are 'YYYY-MM-DD' or ISO texts; today() is the server's local date)

const HELPERS = {
  len: (x) => (x == null ? 0 : (x.length !== undefined ? x.length : Object.keys(x).length)),
  lower: (x) => String(x == null ? '' : x).toLowerCase(),
  upper: (x) => String(x == null ? '' : x).toUpperCase(),
  abs: (x) => Math.abs(Number(x)),
  round: (x, n) => { const f = Math.pow(10, Number(n) || 0); return Math.round(Number(x) * f) / f; },
  min: (a, b) => Math.min(Number(a), Number(b)),
  max: (a, b) => Math.max(Number(a), Number(b)),
  contains: (a, b) => (Array.isArray(a) ? a.indexOf(b) >= 0 : String(a == null ? '' : a).indexOf(String(b)) >= 0),
  exists: (x) => x !== undefined && x !== null,
  now: () => Date.now(),
  floor: (x) => Math.floor(Number(x)),
  ceil: (x) => Math.ceil(Number(x)),
  number: (x) => (x === null || x === undefined || x === '' ? null : Number(x)),
  text: (x) => (x === null || x === undefined ? '' : String(x)),
  coalesce: function () { for (let i = 0; i < arguments.length; i++) { const v = arguments[i]; if (v !== null && v !== undefined && v !== '') return v; } return null; },
  concat: function () { let s = ''; for (let i = 0; i < arguments.length; i++) s += arguments[i] === null || arguments[i] === undefined ? '' : String(arguments[i]); return s; },
  today: () => { const d = new Date(); const p = (n) => (n < 10 ? '0' : '') + n; return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()); },
  days: (a, b) => { const x = dayOf(a); const y = dayOf(b); return x === null || y === null ? null : Math.round((y - x) / 86400000); },
  addDays: (a, n) => { const x = dayOf(a); return x === null ? null : new Date(x + Math.round(Number(n) || 0) * 86400000).toISOString().slice(0, 10); },
  year: (a) => { const x = dayOf(a); return x === null ? null : new Date(x).getUTCFullYear(); },
  month: (a) => { const x = dayOf(a); return x === null ? null : new Date(x).getUTCMonth() + 1; },
  day: (a) => { const x = dayOf(a); return x === null ? null : new Date(x).getUTCDate(); },
  // ISO weekday: 1 = Monday ... 7 = Sunday
  weekday: (a) => { const x = dayOf(a); return x === null ? null : (new Date(x).getUTCDay() + 6) % 7 + 1; },
  isWeekend: (a) => { const x = dayOf(a); if (x === null) return null; const w = new Date(x).getUTCDay(); return w === 0 || w === 6; },
  // Same day n months later; the last day of the month when that day does not exist (31 Jan + 1 = 28/29 Feb).
  addMonths: (a, n) => {
    const x = dayOf(a); if (x === null) return null;
    const d = new Date(x); const t = d.getUTCMonth() + Math.round(Number(n) || 0);
    const y = d.getUTCFullYear() + Math.floor(t / 12); const m = ((t % 12) + 12) % 12;
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    return new Date(Date.UTC(y, m, Math.min(d.getUTCDate(), last))).toISOString().slice(0, 10);
  },
  startOfMonth: (a) => { const x = dayOf(a); return x === null ? null : new Date(x).toISOString().slice(0, 8) + '01'; },
  endOfMonth: (a) => { const x = dayOf(a); if (x === null) return null; const d = new Date(x); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10); },
  // ISO 22400-2 KPI from an object of its inputs (e.g. kpi('oee', vars.shift)): percent for ratio KPIs, else the value.
  // Evaluated by Eagle Engine only (the IDE parses expressions; it does not evaluate them).
  kpi: (id, values) => { const r = require('../iso/kpi22400').compute(String(id), values && typeof values === 'object' ? values : {}); return r.percent !== null ? r.percent : r.value; }
};
// Midnight UTC of a date ('YYYY-MM-DD', an ISO text or a Date), as milliseconds; null when it is not a date.
function dayOf(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v instanceof Date ? v.toISOString() : String(v === null || v === undefined ? '' : v));
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

const BLOCKED = new Set(['__proto__', 'prototype', 'constructor']);

function tokenize(src) {
  const toks = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1]))) {
      const m = /^[0-9]*\.?[0-9]+(?:[eE][+-]?[0-9]+)?/.exec(src.slice(i));
      toks.push({ t: 'num', v: Number(m[0]) }); i += m[0].length; continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1; let s = '';
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\\' && j + 1 < src.length) { j++; s += ({ n: '\n', t: '\t' })[src[j]] || src[j]; } else s += src[j];
        j++;
      }
      if (j >= src.length) throw new Error('Unterminated string');
      toks.push({ t: 'str', v: s }); i = j + 1; continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      const m = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(src.slice(i));
      toks.push({ t: 'id', v: m[0] }); i += m[0].length; continue;
    }
    const three = src.substr(i, 3);
    if (three === '===' || three === '!==') { toks.push({ t: 'op', v: three }); i += 3; continue; }
    const two = src.substr(i, 2);
    if (['==', '!=', '<=', '>=', '&&', '||'].indexOf(two) >= 0) { toks.push({ t: 'op', v: two }); i += 2; continue; }
    if ('+-*/%<>!?:()[].,'.indexOf(c) >= 0) { toks.push({ t: 'op', v: c }); i++; continue; }
    throw new Error('Unexpected character "' + c + '"');
  }
  return toks;
}

function compile(src) {
  if (typeof src !== 'string' || src.length > 2000) throw new Error('Expression must be a string up to 2000 characters');
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v) => toks[p] && toks[p].t === 'op' && toks[p].v === v;
  const expect = (v) => { if (!isOp(v)) throw new Error('Expected "' + v + '"'); p++; };

  function primary() {
    const t = toks[p++];
    if (!t) throw new Error('Unexpected end of expression');
    if (t.t === 'num' || t.t === 'str') return { k: 'lit', v: t.v };
    if (t.t === 'op' && t.v === '(') { const e = ternary(); expect(')'); return e; }
    if (t.t === 'id') {
      if (t.v === 'true') return { k: 'lit', v: true };
      if (t.v === 'false') return { k: 'lit', v: false };
      if (t.v === 'null') return { k: 'lit', v: null };
      if (isOp('(')) {
        if (!Object.prototype.hasOwnProperty.call(HELPERS, t.v)) throw new Error('Unknown function ' + t.v);
        p++;
        const args = [];
        if (!isOp(')')) { do { args.push(ternary()); } while (isOp(',') && ++p); }
        expect(')');
        return { k: 'call', fn: t.v, args };
      }
      let node = { k: 'var', name: t.v };
      for (;;) {
        if (isOp('.')) { p++; const id = toks[p++]; if (!id || id.t !== 'id') throw new Error('Expected property name'); node = { k: 'get', obj: node, key: { k: 'lit', v: id.v } }; }
        else if (isOp('[')) { p++; const key = ternary(); expect(']'); node = { k: 'get', obj: node, key }; }
        else break;
      }
      return node;
    }
    throw new Error('Unexpected token ' + t.v);
  }
  function unary() {
    if (isOp('!')) { p++; return { k: 'not', e: unary() }; }
    if (isOp('-')) { p++; return { k: 'neg', e: unary() }; }
    return primary();
  }
  function bin(next, ops) {
    return function () {
      let l = next();
      while (peek() && peek().t === 'op' && ops.indexOf(peek().v) >= 0) { const op = toks[p++].v; l = { k: 'bin', op, l, r: next() }; }
      return l;
    };
  }
  const mul = bin(unary, ['*', '/', '%']);
  const add = bin(mul, ['+', '-']);
  const cmp = bin(add, ['<', '<=', '>', '>=']);
  const eq = bin(cmp, ['==', '!=', '===', '!==']);
  function and() { let l = eq(); while (isOp('&&')) { p++; l = { k: 'and', l, r: eq() }; } return l; }
  function or() { let l = and(); while (isOp('||')) { p++; l = { k: 'or', l, r: and() }; } return l; }
  function ternary() {
    const c = or();
    if (isOp('?')) { p++; const a = ternary(); expect(':'); const b = ternary(); return { k: 'cond', c, a, b }; }
    return c;
  }
  const ast = ternary();
  if (p !== toks.length) throw new Error('Unexpected token ' + toks[p].v);
  return ast;
}

function ev(n, scope) {
  switch (n.k) {
    case 'lit': return n.v;
    case 'var': return Object.prototype.hasOwnProperty.call(scope, n.name) ? scope[n.name] : undefined;
    case 'get': {
      const o = ev(n.obj, scope); const key = ev(n.key, scope);
      if (o === null || o === undefined) return undefined;
      if (BLOCKED.has(String(key))) throw new Error('Property not allowed');
      return Object.prototype.hasOwnProperty.call(Object(o), key) || (typeof o === 'string' && key === 'length') || (Array.isArray(o) && key === 'length') ? o[key] : undefined;
    }
    case 'call': return HELPERS[n.fn].apply(null, n.args.map((a) => ev(a, scope)));
    case 'not': return !ev(n.e, scope);
    case 'neg': return -ev(n.e, scope);
    case 'and': return ev(n.l, scope) && ev(n.r, scope);
    case 'or': return ev(n.l, scope) || ev(n.r, scope);
    case 'cond': return ev(n.c, scope) ? ev(n.a, scope) : ev(n.b, scope);
    case 'bin': {
      const l = ev(n.l, scope); const r = ev(n.r, scope);
      switch (n.op) {
        case '+': return l + r; case '-': return l - r; case '*': return l * r; case '/': return l / r; case '%': return l % r;
        case '<': return l < r; case '<=': return l <= r; case '>': return l > r; case '>=': return l >= r;
        // eslint-disable-next-line eqeqeq
        case '==': return l == r; case '!=': return l != r;
        case '===': return l === r; case '!==': return l !== r;
        default: throw new Error('Bad operator');
      }
    }
    default: throw new Error('Bad expression');
  }
}

const cache = new Map();
function evaluate(src, scope) {
  let ast = cache.get(src);
  if (!ast) { ast = compile(src); if (cache.size > 500) cache.clear(); cache.set(src, ast); }
  return ev(ast, scope || {});
}

function validate(src) { try { compile(src); return null; } catch (e) { return e.message; } }

// Names of the helper functions (the documentation lists them).
const HELPER_NAMES = Object.keys(HELPERS);
module.exports = { evaluate, validate, compile, HELPER_NAMES };
