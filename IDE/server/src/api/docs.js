'use strict';
// Reference documentation read from the running Eagle Engine, so it never differs from what it does:
//   GET /docs/api          every REST route: method, path and the permissions it needs
//   GET /docs/handlers     the handlers Simple Business Activities can use (built-in and plugins): inputs, permission
//   GET /docs/expressions  the functions of the expression language (conditions, mappings, rules)
// Any signed-in user may read them (they describe the API, not data).
const express = require('express');
const { wrap } = require('../core/errors');

const r = express.Router();

// The mount path of a router layer ('/api', '/api/auth', ...) from the pattern Express keeps.
function mountOf(layer) {
  if (!layer.regexp || layer.regexp.fast_slash) return '';
  const src = layer.regexp.source;
  const m = /^\^((?:\\\/[^\\?(]+)*)\\\/\?\(\?=\\\/\|\$\)/.exec(src);
  return m ? m[1].replace(/\\\//g, '/') : '';
}
function routesOf(stack, prefix, out) {
  (stack || []).forEach((layer) => {
    if (layer.route) {
      const perms = [];
      layer.route.stack.forEach((s) => { if (s.handle && Array.isArray(s.handle.perms)) s.handle.perms.forEach((p) => { if (perms.indexOf(p) < 0) perms.push(p); }); });
      const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
      paths.forEach((p) => Object.keys(layer.route.methods).filter((m) => m !== '_all').forEach((m) => out.push({ method: m.toUpperCase(), path: prefix + String(p).replace(/\(\\\\d\+\)/g, '').replace(/\([^)]*\)/g, ''), perms })));
    } else if (layer.handle && Array.isArray(layer.handle.stack)) routesOf(layer.handle.stack, prefix + mountOf(layer), out);
  });
  return out;
}

r.get('/docs/api', (req, res) => {
  const all = routesOf(req.app._router.stack, '', []).filter((x) => x.path.indexOf('/api/') === 0);
  const seen = new Set();
  const items = all.filter((x) => { const k = x.method + ' ' + x.path; if (seen.has(k)) return false; seen.add(k); return true; })
    .sort((a, b) => (a.path === b.path ? a.method.localeCompare(b.method) : a.path.localeCompare(b.path)));
  res.json({ count: items.length, items });
});

// Compatibility matrix of this release (core/compat.js, SRS 6.6) with what this installation runs now.
r.get('/docs/compatibility', wrap(async (req, res) => { res.json(await require('../core/compat').matrix()); }));

r.get('/docs/handlers', (req, res) => {
  res.json({ items: require('../ecu/handlers').list().sort((a, b) => a.name.localeCompare(b.name)) });
});

const EXPR = {
  len: ['len(x)', 'Length of a text or list, number of fields of an object'], lower: ['lower(x)', 'Text in lower case'], upper: ['upper(x)', 'Text in upper case'],
  abs: ['abs(x)', 'Absolute value'], round: ['round(x, n)', 'Rounded to n decimals (0 when n is left out)'], min: ['min(a, b)', 'The smaller number'], max: ['max(a, b)', 'The larger number'],
  contains: ['contains(a, b)', 'Whether the list a holds b, or the text a contains b'], exists: ['exists(x)', 'Whether x has a value'], now: ['now()', 'The time now in milliseconds'],
  floor: ['floor(x)', 'Rounded down'], ceil: ['ceil(x)', 'Rounded up'], number: ['number(x)', 'x as a number (empty: null)'], text: ['text(x)', 'x as text'],
  coalesce: ['coalesce(a, b, …)', 'The first value that is not empty'], concat: ['concat(a, b, …)', 'The values joined as one text'], today: ['today()', 'Today as YYYY-MM-DD (the server\'s date)'],
  days: ['days(from, to)', 'Days from one date to another'], addDays: ['addDays(date, n)', 'The date n days later (or earlier when n is negative)'],
  year: ['year(date)', 'The year of a date'], month: ['month(date)', 'The month of a date (1 to 12)'], day: ['day(date)', 'The day of the month (1 to 31)'],
  weekday: ['weekday(date)', 'The day of the week: 1 is Monday, 7 is Sunday'], isWeekend: ['isWeekend(date)', 'Whether the date is a Saturday or Sunday'],
  addMonths: ['addMonths(date, n)', 'The same day n months later (the last day of the month when that day does not exist)'],
  startOfMonth: ['startOfMonth(date)', 'The first day of the date\'s month'], endOfMonth: ['endOfMonth(date)', 'The last day of the date\'s month'],
  kpi: ['kpi(id, inputs)', 'An ISO 22400-2 KPI (e.g. kpi(\'oee\', vars.shift)) in percent, or its value']
};
r.get('/docs/expressions', wrap(async (req, res) => {
  const names = require('../ecu/expression').HELPER_NAMES || Object.keys(EXPR);
  res.json({
    operators: ['! - (unary)', '* / %', '+ -', '< <= > >=', '== != === !==', '&&', '||', 'a ? b : c'],
    literals: ['numbers', "'text' or \"text\"", 'true / false / null', 'paths: vars.order.total, items[0].qty, event.value'],
    functions: names.map((n) => ({ name: n, signature: (EXPR[n] || [n + '(…)'])[0], description: (EXPR[n] || [null, ''])[1] }))
  });
}));

module.exports = r;
// For the AI knowledge base (ai/knowledge.js): the expression reference and the route list.
r.EXPR = EXPR;
r.routesOf = routesOf;
