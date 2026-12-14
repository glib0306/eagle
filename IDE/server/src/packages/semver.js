'use strict';
// Minimal semantic versioning: MAJOR.MINOR.PATCH, ranges: *, x.y.z, =, >, >=, <, <=, ^x.y.z, ~x.y.z, space-separated AND.
function parse(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(v || '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
function valid(v) { return !!parse(v); }
function compare(a, b) {
  const x = parse(a); const y = parse(b);
  if (!x || !y) throw new Error('Invalid version');
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}
function satisfiesOne(v, r) {
  if (r === '*' || r === '') return true;
  let m = /^(>=|<=|>|<|=|\^|~)?\s*(\d+\.\d+\.\d+)$/.exec(r);
  if (!m) throw new Error('Invalid version range "' + r + '"');
  const op = m[1] || '='; const t = m[2]; const c = compare(v, t); const tv = parse(t); const vv = parse(v);
  switch (op) {
    case '=': return c === 0;
    case '>': return c > 0;
    case '>=': return c >= 0;
    case '<': return c < 0;
    case '<=': return c <= 0;
    case '^': return c >= 0 && (tv[0] > 0 ? vv[0] === tv[0] : (tv[1] > 0 ? vv[0] === 0 && vv[1] === tv[1] : vv[0] === 0 && vv[1] === 0 && vv[2] === tv[2]));
    case '~': return c >= 0 && vv[0] === tv[0] && vv[1] === tv[1];
    default: return false;
  }
}
function satisfies(v, range) {
  return String(range || '*').trim().split(/\s+/).every((r) => satisfiesOne(v, r));
}
function validRange(range) { try { satisfies('1.0.0', range); return true; } catch (e) { return false; } }

module.exports = { parse, valid, compare, satisfies, validRange };
