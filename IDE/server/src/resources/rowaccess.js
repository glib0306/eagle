'use strict';
// Row access (user permissions): a user can be limited to the rows of business tables whose column has one of the
// allowed values, e.g. company = ACME or warehouse in (WH-A, WH-B). Restrictions only ever narrow what a user's roles
// already allow:
//   - several values of one column are alternatives (OR), different columns must all match (AND);
//   - a restriction applies to every table with that column, or only to the tables it names;
//   - the table the column names (table warehouse for column warehouse or warehouse_id) is limited on its primary key, so
//     lists of warehouses offer only the allowed ones;
//   - rows where the column is empty are hidden too (strict), so a row cannot escape by leaving it blank.
// A user without restrictions sees every row. They apply to what a user reads and changes directly (data browser,
// applications, reports and dashboards, offline sync) and to what activities read for that user.
// Access policies (security/abac.js) add restrictions by an attribute of the user (enterprise, unit, ...) the same way.
const db = require('../core/db');
const { httpError: err } = require('../core/errors');

const COL_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const TTL = 30000;
const cache = new Map(); // username -> { at, list }

function clear(username) { if (username) cache.delete(username); else cache.clear(); if (!username) require('../security/abac').clear(); }

function present(r) {
  return { id: r.id, column: r.column_name, value: r.value, tables: r.tables ? String(r.tables).split(',').filter(Boolean) : [] };
}

async function list(username) {
  const rows = await db.query('SELECT id, column_name, value, tables FROM user_row_access WHERE username = ? ORDER BY column_name, value', [username]);
  return rows.map(present);
}

async function forUser(username) {
  if (!username) return [];
  const hit = cache.get(username);
  if (hit && Date.now() - hit.at < TTL) return hit.list;
  const items = await list(username);
  cache.set(username, { at: Date.now(), list: items });
  return items;
}

// The restrictions that apply to a described table: [{column, values}] (column is the primary key for the master table).
async function applicable(t, username) {
  const all = await forUser(username);
  const policies = await require('../security/abac').restrictions(username);
  if (!all.length && !policies.length) return [];
  const cols = new Set(t.columns.map((c) => c.name));
  const colOf = (column, tables) => {
    if (tables.length && tables.indexOf(t.name) < 0) return null;
    if (cols.has(column)) return column;
    if ((t.name === column || t.name + '_id' === column) && t.primaryKey && t.primaryKey.length === 1) return t.primaryKey[0];
    return null;
  };
  const by = new Map();
  for (const a of all) {
    const col = colOf(a.column, a.tables);
    if (!col) continue;
    if (!by.has(col)) by.set(col, []);
    by.get(col).push(a.value);
  }
  const out = Array.from(by, ([column, values]) => ({ column, values }));
  // Each access policy is a restriction of its own (AND with the others and with the user's row access).
  for (const p of policies) { const col = colOf(p.column, p.tables); if (col) out.push({ column: col, values: p.values, policy: p.policy }); }
  return out;
}

// Extra filters (appdata filter format) that keep a user's reads inside the allowed rows.
async function filters(t, username) {
  const out = [];
  // No allowed value (the user lacks the attribute a policy needs): no row matches.
  (await applicable(t, username)).forEach((r) => { if (r.values.length) out.push({ column: r.column, op: 'in', value: r.values }); else out.push({ column: r.column, op: 'null' }, { column: r.column, op: 'notnull' }); });
  return out;
}

function allowedValue(values, v) {
  if (v === undefined || v === null || String(v) === '') return false;
  return values.some((x) => String(x) === String(v));
}

// A row (existing or about to be written) must keep every restricted column inside the allowed values.
async function check(t, row, username, what) {
  for (const r of await applicable(t, username)) {
    if (!allowedValue(r.values, row ? row[r.column] : undefined)) {
      throw err(403, (what || 'This row') + ' is outside your ' + (r.policy ? 'access policy ' + r.policy : 'row access') + ': ' + r.column + ' must be ' + (!r.values.length ? 'a value you do not have (no ' + r.column + ' is given for you)' : r.values.length === 1 ? r.values[0] : 'one of ' + r.values.join(', ')));
    }
  }
}

// Replace all restrictions of a user. items: [{column, value, tables?: [table]}]
async function replace(username, items) {
  if (!Array.isArray(items)) throw err(400, 'items must be a list');
  if (items.length > 500) throw err(400, 'At most 500 restrictions per user');
  const seen = new Set();
  const clean = items.map((x, i) => {
    const column = String((x && x.column) || '').trim();
    const value = x && x.value !== undefined && x.value !== null ? String(x.value).trim() : '';
    if (!COL_RE.test(column)) throw err(400, 'Restriction ' + (i + 1) + ': column must start with a letter: letters, digits, _');
    if (!value || value.length > 191) throw err(400, 'Restriction ' + (i + 1) + ': give a value (up to 191 characters)');
    const tables = Array.isArray(x.tables) ? x.tables.map((n) => String(n).trim()).filter(Boolean) : [];
    tables.forEach((n) => { if (!COL_RE.test(n)) throw err(400, 'Restriction ' + (i + 1) + ': invalid table ' + n); });
    const k = column + '\u0000' + value;
    if (seen.has(k)) throw err(400, 'Restriction ' + (i + 1) + ': ' + column + ' = ' + value + ' is given twice');
    seen.add(k);
    return { column, value, tables: tables.join(',') || null };
  });
  await db.transaction(async (tx) => {
    await tx.query('DELETE FROM user_row_access WHERE username = ?', [username]);
    for (const c of clean) await tx.query('INSERT INTO user_row_access (username, column_name, value, tables) VALUES (?, ?, ?, ?)', [username, c.column, c.value, c.tables]);
  });
  clear(username);
  return list(username);
}

module.exports = { forUser, list, applicable, filters, check, replace, clear };
