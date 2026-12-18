'use strict';
// DMN decision tables (resource kind "decision"; Axelor / Camunda DMN 1.3). A table maps input values to output values
// by rules; the workflow node "decision" and POST /api/decisions/:code/evaluate run it.
//
// content: {
//   hitPolicy: UNIQUE | FIRST | ANY | RULE ORDER | COLLECT,  aggregation: SUM | MIN | MAX | COUNT (COLLECT only),
//   inputs:  [{ id, label, expression, type: number|string|boolean|date }]   expression: an Eagle expression over the context
//   outputs: [{ id, label, name, type }]
//   rules:   [{ id, inputEntries: [unary test], outputEntries: [expression], description }]
// }
// Unary tests (the FEEL subset decision tables use): - (any value), a value (10, "gold", true), a comparison (< 10,
// >= 2.5, != "x"), a range ([1..10], (1..10], ]1..10[), a list of these ("gold", "silver"), not(...) and null. Values and
// outputs are Eagle expressions, so they can use the context (< limit, amount * 0.1).
const expr = require('./expression');
const xml = require('./xml');

const HIT = ['UNIQUE', 'FIRST', 'ANY', 'RULE ORDER', 'COLLECT'];
const AGG = ['SUM', 'MIN', 'MAX', 'COUNT'];
const TYPES = ['number', 'string', 'boolean', 'date'];
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

// FEEL to Eagle expression: and / or / not( ... ) and = (equality) as the expression grammar writes them.
function feel(src) {
  return String(src).replace(/("(?:[^"\\]|\\.)*")|\band\b|\bor\b|([^<>!=])=(?!=)/g, (m, str, pre) => (str ? str : m === 'and' ? '&&' : m === 'or' ? '||' : pre + '=='));
}

// Splits a list of tests at commas outside strings, parentheses and ranges ([1..5], (0..1]).
function splitList(s) {
  const out = []; let cur = ''; let q = false; let paren = 0; let range = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"' && s[i - 1] !== '\\') q = !q;
    if (!q) {
      if (!range && cur.trim() === '' && '[(]'.indexOf(c) >= 0) range = true;
      else if (range && /\.\./.test(cur) && '])['.indexOf(c) >= 0) { range = false; cur += c; continue; }
      else if (!range && c === '(') paren++;
      else if (!range && c === ')') paren--;
      else if (!range && paren === 0 && c === ',') { out.push(cur.trim()); cur = ''; continue; }
    }
    cur += c;
  }
  out.push(cur.trim());
  return out;
}

const RANGE_RE = /^([[(\]])\s*(.+?)\s*\.\.\s*(.+?)\s*([\])[])$/;
const CMP_RE = /^(<=|>=|!=|<|>|=)\s*(.+)$/;
// One unary test -> a checker (value, scope) => boolean; throws when it cannot be read.
function compileTest(src) {
  const s = String(src === undefined || src === null ? '' : src).trim();
  if (s === '' || s === '-') return () => true;
  const not = /^not\s*\(([\s\S]*)\)$/.exec(s);
  if (not) { const inner = compileTest(not[1]); return (v, sc) => !inner(v, sc); }
  const parts = splitList(s);
  if (parts.length > 1) { const tests = parts.map(compileTest); return (v, sc) => tests.some((t) => t(v, sc)); }
  if (s === 'null') return (v) => v === null || v === undefined;
  const r = RANGE_RE.exec(s);
  if (r) {
    const lo = feel(r[2]); const hi = feel(r[3]); expr.compile(lo); expr.compile(hi);
    const loIn = r[1] === '['; const hiIn = r[4] === ']';
    return (v, sc) => {
      if (v === null || v === undefined) return false;
      const a = expr.evaluate(lo, sc); const b = expr.evaluate(hi, sc);
      return (loIn ? v >= a : v > a) && (hiIn ? v <= b : v < b);
    };
  }
  const c = CMP_RE.exec(s);
  const op = c ? c[1] : '='; const e = feel(c ? c[2] : s); expr.compile(e);
  return (v, sc) => {
    const x = expr.evaluate(e, sc);
    if (op === '=') return v === x || (v !== null && x !== null && v !== undefined && String(v) === String(x));
    if (op === '!=') return !(v === x || (v !== null && x !== null && v !== undefined && String(v) === String(x)));
    if (v === null || v === undefined) return false;
    return op === '<' ? v < x : op === '<=' ? v <= x : op === '>' ? v > x : v >= x;
  };
}

function validate(c) {
  const errors = [];
  if (!c || typeof c !== 'object') return ['A decision table is an object'];
  if (HIT.indexOf(c.hitPolicy || 'UNIQUE') < 0) errors.push('Hit policy must be one of ' + HIT.join(', '));
  if (c.aggregation !== undefined && c.aggregation !== null && c.aggregation !== '') {
    if (c.hitPolicy !== 'COLLECT') errors.push('Only the COLLECT hit policy aggregates');
    else if (AGG.indexOf(c.aggregation) < 0) errors.push('Aggregation must be one of ' + AGG.join(', '));
  }
  const inputs = Array.isArray(c.inputs) ? c.inputs : []; const outputs = Array.isArray(c.outputs) ? c.outputs : []; const rules = Array.isArray(c.rules) ? c.rules : [];
  if (!Array.isArray(c.inputs) || !Array.isArray(c.outputs) || !Array.isArray(c.rules)) errors.push('A decision table has inputs, outputs and rules (lists)');
  if (!outputs.length) errors.push('A decision table needs at least one output');
  if (c.aggregation && outputs.length > 1) errors.push('An aggregating table has one output');
  if (inputs.length > 30 || outputs.length > 30 || rules.length > 2000) errors.push('At most 30 inputs, 30 outputs and 2000 rules');
  inputs.forEach((x, i) => {
    const w = 'Input ' + (i + 1) + (x && x.label ? ' (' + x.label + ')' : '');
    if (!x || typeof x.expression !== 'string' || !x.expression.trim()) { errors.push(w + ' needs an expression (the value it tests)'); return; }
    try { expr.compile(feel(x.expression)); } catch (e) { errors.push(w + ': ' + e.message); }
    if (x.type !== undefined && TYPES.indexOf(x.type) < 0) errors.push(w + ': type must be ' + TYPES.join(', '));
  });
  const names = new Set();
  outputs.forEach((x, i) => {
    const w = 'Output ' + (i + 1);
    if (!x || !NAME_RE.test(x.name || '')) errors.push(w + ' needs a name (letters, digits, _)');
    else if (names.has(x.name)) errors.push(w + ': duplicate name ' + x.name); else names.add(x.name);
    if (x && x.type !== undefined && TYPES.indexOf(x.type) < 0) errors.push(w + ': type must be ' + TYPES.join(', '));
  });
  rules.forEach((r, i) => {
    const w = 'Rule ' + (i + 1);
    if (!r || !Array.isArray(r.inputEntries) || !Array.isArray(r.outputEntries)) { errors.push(w + ' needs inputEntries and outputEntries'); return; }
    if (r.inputEntries.length !== inputs.length) errors.push(w + ' has ' + r.inputEntries.length + ' input entries for ' + inputs.length + ' inputs');
    if (r.outputEntries.length !== outputs.length) errors.push(w + ' has ' + r.outputEntries.length + ' output entries for ' + outputs.length + ' outputs');
    r.inputEntries.forEach((t, j) => { try { compileTest(t); } catch (e) { errors.push(w + ', input ' + (j + 1) + ' "' + t + '": ' + e.message); } });
    r.outputEntries.forEach((t, j) => { if (String(t || '').trim() === '') return; try { expr.compile(feel(t)); } catch (e) { errors.push(w + ', output ' + (j + 1) + ' "' + t + '": ' + e.message); } });
  });
  return errors;
}

// Runs the table on a context ({ name: value }). -> { result, matched: [rule numbers], ... }
// result: UNIQUE / FIRST / ANY: one object of outputs (or null); RULE ORDER / COLLECT: a list; COLLECT with an
// aggregation: { output: number }.
function evaluate(c, context) {
  const errs = validate(c);
  if (errs.length) throw new Error('The decision table is not valid: ' + errs.join('; '));
  const sc = Object.assign({}, context || {});
  const hit = c.hitPolicy || 'UNIQUE';
  const values = c.inputs.map((x) => { const v = expr.evaluate(feel(x.expression), sc); return x.type === 'number' && v !== null && v !== undefined && v !== '' ? Number(v) : v; });
  const matched = [];
  c.rules.forEach((r, i) => { if (r.inputEntries.every((t, j) => compileTest(t)(values[j], sc))) matched.push(i); });
  const outOf = (i) => { const o = {}; c.outputs.forEach((x, j) => { const t = c.rules[i].outputEntries[j]; o[x.name] = String(t || '').trim() === '' ? null : expr.evaluate(feel(t), sc); }); return o; };
  const rows = (hit === 'FIRST' ? matched.slice(0, 1) : matched).map(outOf);
  let result;
  if (hit === 'UNIQUE') {
    if (matched.length > 1) throw new Error('Hit policy UNIQUE: rules ' + matched.map((i) => i + 1).join(', ') + ' all match');
    result = rows[0] || null;
  } else if (hit === 'FIRST') result = rows[0] || null;
  else if (hit === 'ANY') {
    if (rows.some((r) => JSON.stringify(r) !== JSON.stringify(rows[0]))) throw new Error('Hit policy ANY: the matching rules ' + matched.map((i) => i + 1).join(', ') + ' give different outputs');
    result = rows[0] || null;
  } else if (c.aggregation) {
    const name = c.outputs[0].name; const nums = rows.map((r) => Number(r[name])).filter((n) => isFinite(n));
    const v = c.aggregation === 'COUNT' ? rows.length : !nums.length ? null : c.aggregation === 'SUM' ? nums.reduce((a, b) => a + b, 0) : c.aggregation === 'MIN' ? Math.min.apply(null, nums) : Math.max.apply(null, nums);
    result = { [name]: v };
  } else result = rows;
  // FIRST reports the rule it applied; the other policies every rule that matched.
  return { result, matched: (hit === 'FIRST' ? matched.slice(0, 1) : matched).map((i) => i + 1), inputs: values };
}

// ---------------------------------------------------------------- DMN 1.3 XML
const DMN_NS = 'https://www.omg.org/spec/DMN/20191111/MODEL/';
const textOf = (el, name) => { const k = xml.kid(el, name); const t = k && xml.kid(k, 'text'); return t ? t.text.trim() : ''; };
const typeFrom = (t) => { const s = String(t || '').toLowerCase(); return /int|long|double|number|decimal/.test(s) ? 'number' : /bool/.test(s) ? 'boolean' : /date/.test(s) ? 'date' : s ? 'string' : undefined; };
const typeTo = (t) => ({ number: 'number', string: 'string', boolean: 'boolean', date: 'date' })[t] || undefined;

// -> { content, name, decisionId, warnings }
function importDmn(text) {
  const doc = xml.parse(text);
  if (xml.local(doc.name) !== 'definitions') throw new Error('Not a DMN file: the root element is ' + doc.name);
  const decisions = xml.kids(doc, 'decision').filter((d) => xml.kid(d, 'decisionTable'));
  if (!decisions.length) throw new Error('The DMN file has no decision table');
  const warnings = [];
  if (decisions.length > 1) warnings.push('The file has ' + decisions.length + ' decision tables; ' + (xml.attr(decisions[0], 'name') || xml.attr(decisions[0], 'id')) + ' was imported');
  const d = decisions[0]; const t = xml.kid(d, 'decisionTable');
  const hit = (xml.attr(t, 'hitPolicy') || 'UNIQUE').replace('_', ' ');
  const content = { hitPolicy: HIT.indexOf(hit) >= 0 ? hit : 'UNIQUE', inputs: [], outputs: [], rules: [] };
  if (HIT.indexOf(hit) < 0) warnings.push('Hit policy ' + hit + ' is not supported: UNIQUE is used');
  const agg = xml.attr(t, 'aggregation'); if (agg && content.hitPolicy === 'COLLECT') content.aggregation = agg;
  xml.kids(t, 'input').forEach((i, n) => {
    const ie = xml.kid(i, 'inputExpression');
    content.inputs.push({ id: xml.attr(i, 'id') || 'in' + (n + 1), label: xml.attr(i, 'label') || undefined, expression: textOf(i, 'inputExpression'), type: typeFrom(ie && xml.attr(ie, 'typeRef')) });
  });
  xml.kids(t, 'output').forEach((o, n) => content.outputs.push({ id: xml.attr(o, 'id') || 'out' + (n + 1), label: xml.attr(o, 'label') || undefined, name: xml.attr(o, 'name') || 'output' + (n + 1), type: typeFrom(xml.attr(o, 'typeRef')) }));
  xml.kids(t, 'rule').forEach((r, n) => {
    const desc = xml.kid(r, 'description');
    content.rules.push({ id: xml.attr(r, 'id') || 'r' + (n + 1), inputEntries: xml.kids(r, 'inputEntry').map((e) => (xml.kid(e, 'text') || { text: '' }).text.trim()),
      outputEntries: xml.kids(r, 'outputEntry').map((e) => (xml.kid(e, 'text') || { text: '' }).text.trim()), description: desc ? desc.text.trim() : undefined });
  });
  content.inputs.forEach((x) => { if (x.type === undefined) delete x.type; });
  content.outputs.forEach((x) => { if (x.type === undefined) delete x.type; });
  content.rules.forEach((x) => { if (!x.description) delete x.description; });
  validate(content).forEach((e) => warnings.push(e));
  return { content, name: xml.attr(d, 'name') || '', decisionId: xml.attr(d, 'id') || '', warnings };
}

function exportDmn(c, opts) {
  const o = opts || {}; const E = xml.E; const id = o.decisionId || 'Decision_1';
  const tx = (s) => E('text', {}, [], s);
  const inputs = (c.inputs || []).map((x, i) => {
    const iid = x.id || 'in' + (i + 1);
    return E('input', { id: iid, label: x.label || undefined }, [E('inputExpression', { id: iid + '_e', typeRef: typeTo(x.type) }, [tx(x.expression)])]);
  });
  const outputs = (c.outputs || []).map((x, i) => E('output', { id: x.id || 'out' + (i + 1), label: x.label || undefined, name: x.name, typeRef: typeTo(x.type) }));
  const rules = (c.rules || []).map((r, i) => {
    const rid = r.id || 'r' + (i + 1);
    const ch = r.description ? [E('description', {}, [], r.description)] : [];
    r.inputEntries.forEach((t, j) => ch.push(E('inputEntry', { id: rid + '_i' + (j + 1) }, [tx(t === '' ? '-' : t)])));
    r.outputEntries.forEach((t, j) => ch.push(E('outputEntry', { id: rid + '_o' + (j + 1) }, [tx(t)])));
    return E('rule', { id: rid }, ch);
  });
  const table = E('decisionTable', { id: 'DecisionTable_' + id, hitPolicy: c.hitPolicy || 'UNIQUE', aggregation: c.hitPolicy === 'COLLECT' && c.aggregation ? c.aggregation : undefined },
    inputs.concat(outputs, rules));
  const root = E('definitions', { xmlns: DMN_NS, id: 'Definitions_' + id, name: o.name || id, namespace: 'http://eagle-iims.local/decisions', exporter: 'Eagle IIMS' },
    [E('decision', { id, name: o.name || id }, [table])]);
  return '<?xml version="1.0" encoding="UTF-8"?>\n' + xml.write(root) + '\n';
}

module.exports = { validate, evaluate, compileTest, importDmn, exportDmn, feel, HIT, AGG };
