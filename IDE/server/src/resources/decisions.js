'use strict';
// Decision tables (resource kind "decision"): loads a table from BizDB and runs it (ecu/dmn.js). Used by the workflow
// node "decision", the handler decision.evaluate and POST /api/decisions/:code/evaluate.
const db = require('../core/db');
const dmn = require('../ecu/dmn');

async function load(code) {
  const row = await db.one("SELECT code, name, content, version FROM business_resources WHERE kind = 'decision' AND code = ?", [String(code || '')]);
  if (!row) { const e = new Error('Decision table ' + code + ' not found'); e.status = 404; throw e; }
  return { code: row.code, name: row.name, version: row.version, content: db.parse(row.content, {}) };
}

// -> { code, version, result, matched: [rule numbers], inputs: [values] }
async function evaluate(code, context) {
  const d = await load(code);
  const out = dmn.evaluate(d.content, context || {});
  return Object.assign({ code: d.code, version: d.version }, out);
}

module.exports = { load, evaluate };
