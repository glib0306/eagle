'use strict';
// Data retention of business tables (SRS SEC-001): a table's retention { column, days } in its data model deletes, every
// night (system job DataRetention), the rows whose date column is older than that many days. Each row goes through the
// table's rules like any delete; rows still referred to by other rows, or locked by their state, are kept and counted.
const db = require('../core/db');
const appdata = require('./appdata');
const audit = require('../security/audit');
const log = require('../core/logger').child('retention');

const PER_TABLE = 5000;

async function policies() {
  return (await db.query('SELECT table_name, model_code, rules FROM datamodel_rules')).map((r) => ({ table: r.table_name, model: r.model_code, b: db.parse(r.rules, {}) }))
    .filter((x) => x.b && x.b.retention && x.b.retention.column).map((x) => ({ table: x.table.replace(/^app_/, ''), physical: x.table, model: x.model, column: x.b.retention.column, days: x.b.retention.days }));
}

// Deletes what is due; returns per table how many rows were deleted and kept.
async function run(opts) {
  const o = opts || {};
  const out = { deleted: 0, kept: 0, tables: [] };
  for (const p of await policies()) {
    if (o.table && o.table !== p.table) continue;
    let t;
    try { t = await appdata.describe(p.table); } catch (e) { continue; }
    if (!t.primaryKey.length || !t.columns.some((c) => c.name === p.column)) continue;
    const q = (x) => '`' + x + '`';
    const due = await db.query('SELECT ' + t.primaryKey.map(q).join(', ') + ' FROM ' + q(t.table) + ' WHERE ' + q(p.column) + ' < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY) LIMIT ' + PER_TABLE, [p.days]);
    const r = { table: p.table, column: p.column, days: p.days, deleted: 0, kept: 0, reasons: [] };
    for (const row of due) {
      const key = t.primaryKey.length === 1 ? row[t.primaryKey[0]] : row;
      try { await appdata.remove(p.table, key, { actor: 'retention' }); r.deleted++; }
      catch (e) { r.kept++; if (r.reasons.length < 3 && r.reasons.indexOf(e.message) < 0) r.reasons.push(e.message); }
    }
    if (r.deleted || r.kept) {
      await audit.record(null, 'data.retention', { username: 'system', category: 'change', resourceType: 'table', resourceId: p.table, details: { deleted: r.deleted, kept: r.kept, olderThanDays: p.days, column: p.column } }).catch((e) => log.warn(e.message));
    }
    out.deleted += r.deleted; out.kept += r.kept; out.tables.push(r);
  }
  return out;
}

module.exports = { policies, run };
