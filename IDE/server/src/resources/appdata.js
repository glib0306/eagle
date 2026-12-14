'use strict';
// Business data in BizDB: the app_<name> tables created from the IDE's data models.
// Every table and column name is checked against information_schema before it reaches SQL, and only
// app_ tables are reachable, so system tables (users, sessions, audit, ...) can never be read or changed here.
const db = require('../core/db');
const { PREFIX, NAME_RE } = require('./datamodel');
const rules = require('./rules');

const OPS = { eq: '=', ne: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=', like: 'LIKE', in: 'IN', nin: 'NOT IN', between: 'BETWEEN', null: 'IS NULL', notnull: 'IS NOT NULL' };
const MAX_FILTERS = 50;
const MAX_BATCH = 500;
const AUDIT_TEXT = ['varchar', 'char', 'text', 'tinytext', 'mediumtext'];
const TIME_TYPES = ['datetime', 'timestamp'];
const AGGS = ['count', 'sum', 'avg', 'min', 'max'];
const MAX_ROWS = 5000;

const { httpError: err } = require('../core/errors');
function q(id) { return '`' + id + '`'; }

async function tables() {
  const rows = await db.query(`SELECT t.TABLE_NAME AS t, t.TABLE_TYPE AS k, t.TABLE_ROWS AS n, t.TABLE_COMMENT AS c, t.CREATE_TIME AS created, v.label AS vlabel, v.applied_at AS vat
    FROM information_schema.TABLES t LEFT JOIN datamodel_views v ON v.view_name = t.TABLE_NAME
    WHERE t.TABLE_SCHEMA = DATABASE() AND t.TABLE_NAME LIKE 'app\\_%' ORDER BY t.TABLE_NAME`);
  return rows.map((r) => (r.k === 'VIEW'
    ? { name: r.t.slice(PREFIX.length), table: r.t, label: r.vlabel || '', approxRows: null, createdAt: r.vat || null, view: true }
    : { name: r.t.slice(PREFIX.length), table: r.t, label: r.c || '', approxRows: Number(r.n || 0), createdAt: r.created }));
}

// Columns of app_<name>; throws 404 when the table does not exist.
async function describe(name) {
  if (!NAME_RE.test(String(name || ''))) throw err(400, 'Invalid table name');
  const table = PREFIX + name;
  const cols = await db.query(`SELECT COLUMN_NAME AS name, DATA_TYPE AS dataType, COLUMN_TYPE AS columnType, IS_NULLABLE AS nullable, COLUMN_KEY AS ckey,
    EXTRA AS extra, COLUMN_DEFAULT AS dflt, COLUMN_COMMENT AS label FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION`, [table]);
  if (!cols.length) throw err(404, 'Table ' + name + ' not found');
  // A view declared in a data model is read-only; its declared key (if any) identifies rows for detail screens.
  const kind = await db.one('SELECT TABLE_TYPE AS k FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?', [table]);
  if (kind && kind.k === 'VIEW') {
    const v = await db.one('SELECT label, key_columns FROM datamodel_views WHERE view_name = ?', [table]);
    const key = v && v.key_columns ? String(v.key_columns).split(',').filter((k) => cols.some((c) => c.name === k)) : [];
    return {
      name, table, view: true, label: (v && v.label) || '',
      columns: cols.map((c) => ({ name: c.name, type: c.dataType, columnType: c.columnType, nullable: c.nullable === 'YES', primary: key.indexOf(c.name) >= 0, unique: false,
        autoIncrement: false, default: null, label: c.label || '', extra: '' })),
      primaryKey: key, foreignKeys: [], indexes: []
    };
  }
  // Foreign keys and secondary indexes, for the IDE's reverse engineering of a data model.
  const fks = await db.query(`SELECT COLUMN_NAME AS col, REFERENCED_TABLE_NAME AS rt, REFERENCED_COLUMN_NAME AS rc FROM information_schema.KEY_COLUMN_USAGE
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY ORDINAL_POSITION`, [table]);
  const stats = await db.query(`SELECT INDEX_NAME AS ix, COLUMN_NAME AS col, NON_UNIQUE AS nu FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME <> 'PRIMARY' ORDER BY INDEX_NAME, SEQ_IN_INDEX`, [table]);
  const indexes = [];
  stats.forEach((s) => { let ix = indexes.find((x) => x.name === s.ix); if (!ix) { ix = { name: s.ix, columns: [], unique: Number(s.nu) === 0 }; indexes.push(ix); } ix.columns.push(s.col); });
  return {
    name, table,
    columns: cols.map((c) => ({ name: c.name, type: c.dataType, columnType: c.columnType, nullable: c.nullable === 'YES', primary: c.ckey === 'PRI', unique: c.ckey === 'UNI',
      autoIncrement: /auto_increment/i.test(c.extra || ''), default: c.dflt, label: c.label || '', extra: c.extra || '' })),
    primaryKey: cols.filter((c) => c.ckey === 'PRI').map((c) => c.name),
    foreignKeys: fks.filter((f) => String(f.rt).indexOf(PREFIX) === 0).map((f) => ({ column: f.col, table: String(f.rt).slice(PREFIX.length), refColumn: f.rc })),
    indexes
  };
}

function colSet(t) { return new Set(t.columns.map((c) => c.name)); }
function writable(t) { if (t.view) throw err(409, t.name + ' is a view: its rows come from other tables and cannot be changed here'); return t; }

// Filters: [{column, op, value}] joined with AND; a filter can also be a group {or: [filters]} or {and: [filters]}.
function where(t, filters, params) {
  const cols = colSet(t);
  let count = 0;
  const cond = (f, depth) => {
    if (++count > MAX_FILTERS) throw err(400, 'At most ' + MAX_FILTERS + ' filters');
    if (f && (Array.isArray(f.or) || Array.isArray(f.and))) {
      if (depth > 4) throw err(400, 'Filter groups can be nested at most 4 levels');
      const list = f.or || f.and;
      if (!list.length) throw err(400, 'A filter group needs at least one filter');
      return '(' + list.map((x) => cond(x, depth + 1)).join(f.or ? ' OR ' : ' AND ') + ')';
    }
    if (!f || !cols.has(f.column)) throw err(400, 'Unknown column ' + (f && f.column));
    const op = OPS[f.op || 'eq'];
    if (!op) throw err(400, 'Unknown operator ' + f.op);
    const col = t.columns.find((c) => c.name === f.column);
    if (op === 'IS NULL' || op === 'IS NOT NULL') return q(f.column) + ' ' + op;
    if (op === 'IN' || op === 'NOT IN') {
      const vals = Array.isArray(f.value) ? f.value : String(f.value).split(',');
      if (!vals.length) throw err(400, op + ' needs at least one value');
      params.push(vals.map((v) => sqlValue(col, v))); return q(f.column) + ' ' + op + ' (?)';
    }
    if (op === 'BETWEEN') {
      if (!Array.isArray(f.value) || f.value.length !== 2) throw err(400, 'between needs [from, to]');
      params.push(sqlValue(col, f.value[0]), sqlValue(col, f.value[1])); return q(f.column) + ' BETWEEN ? AND ?';
    }
    params.push(sqlValue(col, f.value)); return q(f.column) + ' ' + op + ' ?';
  };
  const parts = (filters || []).map((f) => cond(f, 1));
  return parts.length ? ' WHERE ' + parts.join(' AND ') : '';
}

// ISO timestamps ("2026-12-09T08:30:00.000Z") and calendar dates are turned into the form MySQL 5.6
// accepts for the column: DATE gets YYYY-MM-DD, DATETIME/TIMESTAMP get "YYYY-MM-DD HH:MM:SS.mmm" in UTC
// (the connection's time zone). Other values pass unchanged.
const TIME_RE = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?)(Z|[+-]\d{2}:?\d{2})?)?$/;
function sqlValue(c, v) {
  if (!c || typeof v !== 'string' || (c.type !== 'date' && TIME_TYPES.indexOf(c.type) < 0)) return v;
  const m = TIME_RE.exec(v.trim());
  if (!m) return v;
  if (m[3]) { // with a zone: convert to UTC
    const d = new Date(v.trim());
    if (isNaN(d.getTime())) return v;
    const iso = d.toISOString();
    return c.type === 'date' ? iso.slice(0, 10) : iso.slice(0, 10) + ' ' + iso.slice(11, 23);
  }
  if (c.type === 'date') return m[1];
  return m[2] ? m[1] + ' ' + m[2] : m[1] + ' 00:00:00';
}

function pkWhere(t, key, params) {
  if (!t.primaryKey.length) throw err(409, 'Table ' + t.name + ' has no primary key');
  const k = key && typeof key === 'object' ? key : { [t.primaryKey[0]]: key };
  return ' WHERE ' + t.primaryKey.map((c) => {
    if (k[c] === undefined || k[c] === null || k[c] === '') throw err(400, 'Key column ' + c + ' is required');
    params.push(k[c]); return q(c) + ' = ?';
  }).join(' AND ');
}

function clean(t, values, forInsert) {
  const cols = colSet(t);
  const out = {};
  Object.keys(values || {}).forEach((k) => {
    if (!cols.has(k)) throw err(400, 'Unknown column ' + k);
    const c = t.columns.find((x) => x.name === k);
    if (forInsert && c.autoIncrement && (values[k] === '' || values[k] === null || values[k] === undefined)) return;
    let v = values[k];
    if (v !== null && typeof v === 'object' && !(v instanceof Date)) v = JSON.stringify(v);
    if (v === '' && c.nullable && c.type !== 'varchar' && c.type !== 'text') v = null;
    if (typeof v === 'boolean') v = v ? 1 : 0;
    out[k] = sqlValue(c, v);
  });
  return out;
}

// Audit columns are written by the server from the user who does the work, so they cannot be forged:
// created_by / updated_by (text columns) and updated_at (when MySQL does not maintain it itself).
function stamp(t, v, actor, forInsert) {
  if (!actor) return v;
  const col = (n) => t.columns.find((c) => c.name === n);
  const by = (n) => { const c = col(n); if (c && AUDIT_TEXT.indexOf(c.type) >= 0) v[n] = String(actor).slice(0, 64); };
  if (forInsert) by('created_by');
  by('updated_by');
  const ua = col('updated_at');
  if (!forInsert && ua && TIME_TYPES.indexOf(ua.type) >= 0 && v.updated_at === undefined && !/on update/i.test(ua.extra || '')) v.updated_at = new Date();
  return v;
}

// Rows of a table with filters, ordering and paging.
async function rows(name, opts) {
  const t = await describe(name);
  const o = opts || {};
  const params = [];
  const w = where(t, o.filters, params);
  const cols = colSet(t);
  let order = '';
  if (o.orderBy) {
    if (!cols.has(o.orderBy)) throw err(400, 'Unknown column ' + o.orderBy);
    order = ' ORDER BY ' + q(o.orderBy) + (o.desc ? ' DESC' : ' ASC');
  } else if (t.primaryKey.length) order = ' ORDER BY ' + t.primaryKey.map(q).join(', ') + ' DESC';
  const limit = Math.max(1, Math.min(Number(o.limit) || 100, MAX_ROWS));
  const offset = Math.max(0, Number(o.offset) || 0);
  const items = await db.query('SELECT * FROM ' + q(t.table) + w + order + ' LIMIT ' + limit + ' OFFSET ' + offset, params);
  const total = await db.one('SELECT COUNT(*) AS n FROM ' + q(t.table) + w, params);
  return { table: t.name, columns: t.columns, primaryKey: t.primaryKey, items, total: Number(total.n), limit, offset };
}

// ---------------------------------------------------------------- writes
// opts: { actor: username for the audit columns, user / can: who makes the change (transition permissions),
//   tx: transaction from db.transaction, after: list for actions that run once it is committed }
// A table with behaviour from its data model (resources/rules.js: formulas, checks, states, ledger, event rules) is
// always written in a transaction, so a change and everything its rules do are saved together or not at all.
async function insert(name, values, opts) {
  const o = opts || {};
  const t = writable(await describe(name));
  const e = await rules.of(t.table);
  if (!e) return plainInsert(t, values, o);
  return inTx(o, (x) => ruledInsert(t, e, values, x));
}
async function update(name, key, values, opts) {
  const o = opts || {};
  const t = writable(await describe(name));
  const e = await rules.of(t.table);
  if (!e) return plainUpdate(t, key, values, o);
  return inTx(o, (x) => ruledUpdate(t, e, key, values, x));
}
async function remove(name, key, opts) {
  const o = opts || {};
  const t = writable(await describe(name));
  const e = await rules.of(t.table);
  if (!e) return plainRemove(t, key, o);
  return inTx(o, (x) => ruledRemove(t, e, key, x));
}

async function plainInsert(t, values, o) {
  const v = stamp(t, clean(t, values, true), o.actor, true);
  const keys = Object.keys(v);
  if (!keys.length) throw err(400, 'No values to insert');
  let res;
  try { res = await (o.tx || db).query('INSERT INTO ' + q(t.table) + ' (' + keys.map(q).join(', ') + ') VALUES (?)', [keys.map((k) => v[k])]); }
  catch (e) { throw dbError(e); }
  const key = {};
  t.primaryKey.forEach((c) => { key[c] = v[c] !== undefined ? v[c] : res.insertId; });
  return { inserted: res.affectedRows, insertId: res.insertId || null, key };
}
async function plainUpdate(t, key, values, o) {
  const v = clean(t, values, false);
  t.primaryKey.forEach((c) => { delete v[c]; });
  if (!Object.keys(v).length) throw err(400, 'No values to update');
  stamp(t, v, o.actor, false);
  const keys = Object.keys(v);
  const params = keys.map((k) => v[k]);
  const w = pkWhere(t, key, params);
  let res;
  try { res = await (o.tx || db).query('UPDATE ' + q(t.table) + ' SET ' + keys.map((k) => q(k) + ' = ?').join(', ') + w, params); }
  catch (e) { throw dbError(e); }
  if (!res.affectedRows) throw err(404, 'Row not found');
  return { updated: res.affectedRows };
}
async function plainRemove(t, key, o) {
  const params = [];
  const w = pkWhere(t, key, params);
  let res;
  try { res = await (o.tx || db).query('DELETE FROM ' + q(t.table) + w, params); }
  catch (e) { throw dbError(e); }
  if (!res.affectedRows) throw err(404, 'Row not found');
  return { deleted: res.affectedRows };
}

// Runs fn in the caller's transaction, or in a new one whose after-commit actions run once it is committed.
async function inTx(o, fn) {
  if ((o.depth || 0) > rules.MAX_DEPTH) throw err(409, 'Rules changed rows more than ' + rules.MAX_DEPTH + ' levels deep: a rule probably triggers itself');
  if (o.tx) return fn(Object.assign({}, o, { after: o.after || [] }));
  const after = [];
  const out = await db.transaction((tx) => fn(Object.assign({}, o, { tx, after })));
  await rules.runAfter(after);
  return out;
}
async function readRow(tx, t, key, lock) {
  const params = [];
  const w = pkWhere(t, key, params);
  return tx.one('SELECT * FROM ' + q(t.table) + w + (lock ? ' FOR UPDATE' : ''), params);
}
const keyOf = (t, row) => { const k = {}; t.primaryKey.forEach((c) => { k[c] = row[c]; }); return k; };
const blank = (v) => v === undefined || v === null || v === '';
function sameValue(c, a, b) {
  const x = rules.plainValue(c, a); const y = rules.plainValue(c, b);
  if (x === y) return true;
  if (blank(x) && blank(y)) return true;
  return x !== null && y !== null && String(x) === String(y);
}
const allowed = (o, col) => !!(o.internal && o.internal.allow && o.internal.allow.indexOf(col) >= 0);
const colOf = (t, n) => t.columns.find((c) => c.name === n);

// Formulas and checks over the row as it will be saved; formula values are put into v.
function compute(t, b, row, v, o) {
  const sc = () => rules.scope(t, row, { user: o.actor || null });
  Object.keys(b.formulas || {}).forEach((c) => {
    let val = rules.evaluate(b.formulas[c], sc(), 'Formula ' + c);
    if (typeof val === 'number' && !isFinite(val)) val = null;
    if (typeof val === 'boolean') val = val ? 1 : 0;
    v[c] = sqlValue(colOf(t, c), val); row[c] = v[c];
  });
  (b.checks || []).forEach((k) => {
    if (!rules.evaluate(k.expr, sc(), 'Check ' + k.expr)) throw err(400, k.message || 'The row does not pass the check ' + k.expr);
  });
}

async function ruledInsert(t, e, values, o) {
  const b = e.b;
  const v = clean(t, values, true);
  Object.keys(b.formulas || {}).forEach((c) => { delete v[c]; });
  Object.keys(e.protect).forEach((c) => {
    if (allowed(o, c) || blank(v[c]) || Number(v[c]) === 0) return;
    throw err(400, c + ' is kept by the ledger ' + e.protect[c] + ': post to the ledger instead');
  });
  if (b.states && !allowed(o, b.states.column)) {
    const s = v[b.states.column];
    if (!blank(s) && s !== b.states.initial) throw err(400, 'A new row starts in state ' + b.states.initial + '; its state then changes through transitions');
    v[b.states.column] = b.states.initial;
  }
  Object.keys(b.defaults || {}).forEach((c) => {
    if (!blank(v[c])) return;
    let val = rules.evaluate(b.defaults[c], rules.scope(t, v, { user: o.actor || null }), 'Default of ' + c);
    if (typeof val === 'boolean') val = val ? 1 : 0;
    v[c] = sqlValue(colOf(t, c), val);
  });
  stamp(t, v, o.actor, true);
  compute(t, b, Object.assign({}, v), v, o);
  const out = await plainInsert(t, v, { tx: o.tx });
  const row = await readRow(o.tx, t, out.key);
  if (row) out.key = keyOf(t, row);
  if (b.ledger) await post(t, b, row, o);
  await fire(t, e, 'insert', row, null, o);
  return out;
}

async function ruledUpdate(t, e, key, values, o) {
  const b = e.b;
  const cur = await readRow(o.tx, t, key, true);
  if (!cur) throw err(404, 'Row not found');
  if (b.ledger && !allowed(o, '*')) throw err(409, 'Rows of ' + t.name + ' are ledger postings: they are never changed. Post a correcting entry instead');
  const sc = b.states && b.states.column;
  const state = sc ? cur[sc] : null;
  if (sc && !(o.internal && o.internal.transition) && (b.states.states.find((x) => x.name === state) || {}).locked) throw err(409, 'This row is ' + state + ': it cannot be changed');
  const v = clean(t, values, false);
  t.primaryKey.forEach((c) => { delete v[c]; });
  Object.keys(b.formulas || {}).forEach((c) => { delete v[c]; });
  Object.keys(e.protect).concat(sc ? [sc] : []).forEach((c) => {
    if (v[c] === undefined || allowed(o, c)) return;
    if (sameValue(colOf(t, c), v[c], cur[c])) { delete v[c]; return; }
    if (c === sc) {
      const can = b.states.transitions.filter((x) => x.from.indexOf('*') >= 0 || x.from.indexOf(state) >= 0).map((x) => x.name);
      throw err(400, 'The state changes only through transitions' + (can.length ? ' (from ' + state + ': ' + can.join(', ') + ')' : ''));
    }
    throw err(400, c + ' is kept by the ledger ' + e.protect[c] + ': post to the ledger instead');
  });
  if (!Object.keys(v).length && !b.formulas) return { updated: 0 };
  stamp(t, v, o.actor, false);
  const row = Object.assign({}, cur, v);
  compute(t, b, row, v, o);
  const changed = Object.keys(v).filter((c) => !sameValue(colOf(t, c), v[c], cur[c]));
  if (!changed.length) return { updated: 0 };
  const out = await plainUpdate(t, keyOf(t, cur), v, { tx: o.tx });
  if (!o.silent) await fire(t, e, 'update', await readRow(o.tx, t, keyOf(t, cur)), cur, o);
  return out;
}

async function ruledRemove(t, e, key, o) {
  const b = e.b;
  const cur = await readRow(o.tx, t, key, true);
  if (!cur) throw err(404, 'Row not found');
  if (b.ledger) throw err(409, 'Rows of ' + t.name + ' are ledger postings: they are never deleted. Post a correcting entry instead');
  if (Object.keys(e.protect).some((c) => Number(cur[c]) !== 0 && !blank(cur[c]))) throw err(409, 'This row still holds a balance kept by a ledger: it cannot be deleted');
  if (b.states && (b.states.states.find((x) => x.name === cur[b.states.column]) || {}).locked) throw err(409, 'This row is ' + cur[b.states.column] + ': it cannot be deleted');
  const out = await plainRemove(t, keyOf(t, cur), { tx: o.tx });
  await fire(t, e, 'delete', cur, cur, o);
  return out;
}

// A ledger posting: its amount goes to the balance row of its keys (created when missing).
function roundTo(c, n) {
  const m = /decimal\(\d+,(\d+)\)/.exec(c ? c.columnType : '');
  if (m) { const f = Math.pow(10, Number(m[1])); return Math.round(n * f) / f; }
  return /int/.test(c ? c.type : '') ? Math.round(n) : n;
}
async function post(t, b, row, o) {
  const L = b.ledger;
  const amount = Number(row[L.amount]);
  if (!isFinite(amount)) throw err(400, L.amount + ' must be a number');
  if (!amount) return;
  const bt = writable(await describe(L.balance.table));
  const be = await rules.of(bt.table);
  const keys = {};
  L.balance.keys.forEach((k) => { if (blank(row[k.from])) throw err(400, 'A posting to ' + t.name + ' needs ' + k.from); keys[k.to] = row[k.from]; });
  const bc = colOf(bt, L.balance.column);
  const cur = await o.tx.one('SELECT * FROM ' + q(bt.table) + ' WHERE ' + Object.keys(keys).map((k) => q(k) + ' = ?').join(' AND ') + ' FOR UPDATE', Object.keys(keys).map((k) => keys[k]));
  const have = cur ? Number(cur[L.balance.column]) || 0 : 0;
  const next = roundTo(bc, have + amount);
  const what = bt.name + ' ' + Object.keys(keys).map((k) => k + ' ' + keys[k]).join(', ');
  if (L.nonNegative && next < 0) throw err(409, 'Not enough ' + L.balance.column + ' in ' + what + ': ' + have + ' available, ' + (-amount) + ' needed');
  const sub = Object.assign({}, o, { depth: (o.depth || 0) + 1, internal: { allow: [L.balance.column] } });
  if (cur) await ruledUpdate(bt, be, keyOf(bt, cur), { [L.balance.column]: next }, sub);
  else await ruledInsert(bt, be, Object.assign({}, keys, { [L.balance.column]: next }), sub);
}

// Event rules of a change: row and table changes now (same transaction), the rest after the commit.
async function fire(t, e, op, row, old, o, transition) {
  for (const r of e.b.rules || []) {
    if (r.on !== op || (op === 'transition' && r.transition && r.transition !== transition)) continue;
    const sc = rules.scope(t, row, { old: old ? rules.scope(t, old) : null, user: o.actor || null, transition: transition || null });
    if (r.when && !rules.evaluate(r.when, sc, 'Rule ' + r.name)) continue;
    const key = row ? keyOf(t, row) : null;
    for (const a of r.actions) {
      const sub = { actor: o.actor, tx: o.tx, after: o.after, depth: (o.depth || 0) + 1 };
      if (a.type === 'insert') await insert(a.table, rules.mapValues(a.values, sc, 'Rule ' + r.name), sub);
      else if (a.type === 'update') await update(a.table, rules.mapValues(a.key, sc, 'Rule ' + r.name + ' key'), rules.mapValues(a.values, sc, 'Rule ' + r.name), sub);
      else o.after.push({ table: t.table, rule: r.name, action: a.type, key, run: rules.afterAction(e, r, a, sc, key) });
    }
  }
}

// A state change through a declared transition: from-state, permission and guard checked, its set values applied,
// logged in datamodel_transitions. opts: { actor, can(permission), note }
async function transition(name, key, transitionName, opts) {
  const o = opts || {};
  const t = writable(await describe(name));
  const e = await rules.of(t.table);
  if (!e || !e.b.states) throw err(409, 'Table ' + t.name + ' has no states');
  const S = e.b.states;
  const tr = S.transitions.find((x) => x.name === transitionName);
  if (!tr) throw err(404, 'Table ' + t.name + ' has no transition ' + transitionName);
  return inTx(o, async (x) => {
    const cur = await readRow(x.tx, t, key, true);
    if (!cur) throw err(404, 'Row not found');
    const from = cur[S.column];
    if (tr.from.indexOf('*') < 0 && tr.from.indexOf(from) < 0) throw err(409, (tr.label || tr.name) + ' is not possible from state ' + from);
    if (tr.permission && !(x.can && x.can(tr.permission))) throw err(403, (tr.label || tr.name) + ' needs permission ' + tr.permission);
    const sc = rules.scope(t, cur, { user: x.actor || null });
    if (tr.guard && !rules.evaluate(tr.guard, sc, 'Guard of ' + tr.name)) throw err(409, tr.message || (tr.label || tr.name) + ' is not allowed for this row');
    const values = Object.assign(rules.mapValues(tr.set, sc, 'Transition ' + tr.name), { [S.column]: tr.to });
    await ruledUpdate(t, e, keyOf(t, cur), values, Object.assign({}, x, { silent: true, internal: { allow: [S.column], transition: true } }));
    const rowKey = keyOf(t, cur);
    await x.tx.query('INSERT INTO datamodel_transitions (table_name, row_key, transition, from_state, to_state, username, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3))',
      [t.table, JSON.stringify(rowKey).slice(0, 255), tr.name, from === null ? null : String(from), tr.to, x.actor || null, o.note ? String(o.note).slice(0, 500) : null]);
    const row = await readRow(x.tx, t, rowKey);
    await fire(t, e, 'transition', row, cur, x, tr.name);
    return { key: rowKey, transition: tr.name, from, to: tr.to, row };
  });
}

// The transitions a row went through, newest first.
async function history(name, key) {
  const t = await describe(name);
  const k = key && typeof key === 'object' ? key : { [t.primaryKey[0]]: key };
  // The log keeps the key as the row has it: a numeric key sent as text (a query string) is a number.
  const rowKey = {}; t.primaryKey.forEach((c) => { const v = k[c]; rowKey[c] = rules.NUM_SQL.indexOf((colOf(t, c) || {}).type) >= 0 && typeof v === 'string' && v.trim() !== '' && isFinite(Number(v)) ? Number(v) : v; });
  const rows = await db.query('SELECT transition, from_state, to_state, username, note, created_at FROM datamodel_transitions WHERE table_name = ? AND row_key = ? ORDER BY id DESC LIMIT 200',
    [t.table, JSON.stringify(rowKey)]);
  return rows.map((r) => ({ transition: r.transition, from: r.from_state, to: r.to_state, user: r.username, note: r.note, at: r.created_at }));
}
// Atomic counter for document numbers. period: '' | 'year' | 'month' | 'day' starts a new count each period
// (server local date). Returns { name, value, code } with code = prefix + [period stamp + '-'] + zero-padded value.
const SEQ_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
async function nextSequence(name, opts) {
  const o = opts || {};
  if (!SEQ_RE.test(String(name || ''))) throw err(400, 'Sequence name must start with a letter (letters, digits, _ . -; up to 64)');
  const period = o.period || '';
  if (['', 'year', 'month', 'day'].indexOf(period) < 0) throw err(400, 'Sequence period must be year, month or day');
  const d = new Date();
  const p2 = (n) => (n < 10 ? '0' : '') + n;
  const st = period === 'year' ? String(d.getFullYear()) : period === 'month' ? d.getFullYear() + p2(d.getMonth() + 1) : period === 'day' ? d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) : '';
  const key = name + (st ? '@' + st : '');
  // LAST_INSERT_ID(expr) makes the new value this statement's insert id: one statement, row-locked, no race.
  const r = await (o.tx || db).query('INSERT INTO sequences (name, value) VALUES (?, LAST_INSERT_ID(1)) ON DUPLICATE KEY UPDATE value = LAST_INSERT_ID(value + 1)', [key]);
  const value = Number(r.insertId);
  const pad = Math.max(0, Math.min(Number(o.pad) || 0, 12));
  const num = String(value).length < pad ? (new Array(pad + 1).join('0') + value).slice(-pad) : String(value);
  return { name: key, value, code: String(o.prefix || '').slice(0, 32) + (st ? st + '-' : '') + num };
}

// Runs several changes as one transaction: all of them, or none when one fails.
// ops: [{ op: 'insert'|'update'|'delete'|'transition'|'sequence', table, values, key, transition, note, name, prefix, pad, period }]
// opts: { actor, can(permission) for transitions }
// A text value "$<n>.<path>" refers to the result of an earlier op, e.g. "$0.insertId" or "$1.code".
function tablesOf(ops) { return (Array.isArray(ops) ? ops : []).filter((x) => x && x.op !== 'sequence').map((x) => String(x.table || '')); }

async function batch(ops, opts) {
  const o = opts || {};
  if (!Array.isArray(ops) || !ops.length) throw err(400, 'ops must be a non-empty list');
  if (ops.length > MAX_BATCH) throw err(400, 'At most ' + MAX_BATCH + ' changes in one transaction');
  const results = [];
  const ref = (v) => {
    if (typeof v !== 'string') return v;
    const m = /^\$(\d+)\.([A-Za-z_][\w.]*)$/.exec(v);
    if (!m) return v;
    const i = Number(m[1]);
    if (i >= results.length) throw err(400, 'Reference ' + v + ' points to a later change');
    const out = m[2].split('.').reduce((acc, k) => (acc === null || acc === undefined ? undefined : acc[k]), results[i]);
    if (out === undefined) throw err(400, 'Reference ' + v + ' has no value');
    return out;
  };
  const refs = (obj) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return ref(obj);
    const out = {}; Object.keys(obj).forEach((k) => { out[k] = ref(obj[k]); }); return out;
  };
  const after = [];
  const out = await db.transaction(async (tx) => {
    for (let i = 0; i < ops.length; i++) {
      const x = ops[i] || {};
      const to = { actor: o.actor, can: o.can, tx, after };
      let r;
      try {
        if (x.op === 'insert') r = await insert(x.table, refs(x.values), to);
        else if (x.op === 'update') r = await update(x.table, refs(x.key), refs(x.values), to);
        else if (x.op === 'delete') r = await remove(x.table, refs(x.key), to);
        else if (x.op === 'transition') r = await transition(x.table, refs(x.key), x.transition, Object.assign({}, to, { note: x.note }));
        else if (x.op === 'sequence') r = await nextSequence(x.name, Object.assign({}, x, { tx }));
        else throw err(400, 'op must be insert, update, delete, transition or sequence');
      } catch (e) {
        e.message = 'Change #' + i + ' (' + (x.op || '?') + (x.table ? ' ' + x.table : '') + ') failed, nothing was saved: ' + e.message;
        throw e;
      }
      results.push(r);
    }
    return { committed: true, count: results.length, results };
  });
  await rules.runAfter(after);
  return out;
}

function dbError(e) {
  if (e.code === 'ER_DUP_ENTRY') return err(409, 'A row with the same key already exists');
  if (e.code === 'ER_ROW_IS_REFERENCED_2' || e.code === 'ER_ROW_IS_REFERENCED') return err(409, 'Other rows still reference this row');
  if (e.code === 'ER_NO_REFERENCED_ROW_2' || e.code === 'ER_NO_REFERENCED_ROW') return err(409, 'The referenced row does not exist');
  if (/^ER_(BAD_NULL|TRUNCATED|WARN_DATA|DATA_TOO_LONG|NO_DEFAULT)/.test(e.code || '')) return err(400, e.sqlMessage || e.message);
  return e;
}

// Structured query for reports and dashboards:
// { table, fields: [col], filters: [{column, op, value}], groupBy: [col], aggregates: [{fn, column, as}], orderBy, desc, limit }
async function query(spec) {
  const s = spec || {};
  const t = await describe(s.table);
  const cols = colSet(t);
  const sel = [];
  const groupBy = Array.isArray(s.groupBy) ? s.groupBy : [];
  const aggregates = Array.isArray(s.aggregates) ? s.aggregates : [];
  const fields = Array.isArray(s.fields) && s.fields.length ? s.fields : (groupBy.length || aggregates.length ? groupBy : t.columns.map((c) => c.name));
  fields.forEach((f) => { if (!cols.has(f)) throw err(400, 'Unknown column ' + f); sel.push(q(f)); });
  const alias = new Set(fields);
  aggregates.forEach((a) => {
    if (AGGS.indexOf(a.fn) < 0) throw err(400, 'Aggregate must be one of ' + AGGS.join(', '));
    if (a.column !== '*' && !cols.has(a.column)) throw err(400, 'Unknown column ' + a.column);
    if (a.column === '*' && a.fn !== 'count') throw err(400, 'Only count can use *');
    const as = a.as || (a.fn + '_' + (a.column === '*' ? 'all' : a.column));
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(as)) throw err(400, 'Invalid alias ' + as);
    alias.add(as);
    sel.push(a.fn.toUpperCase() + '(' + (a.column === '*' ? '*' : q(a.column)) + ') AS ' + q(as));
  });
  if (!sel.length) throw err(400, 'Select at least one field');
  groupBy.forEach((g) => { if (!cols.has(g)) throw err(400, 'Unknown column ' + g); });
  const params = [];
  const w = where(t, s.filters, params);
  let order = '';
  if (s.orderBy) {
    if (!alias.has(s.orderBy) && !cols.has(s.orderBy)) throw err(400, 'Unknown order column ' + s.orderBy);
    order = ' ORDER BY ' + q(s.orderBy) + (s.desc ? ' DESC' : ' ASC');
  }
  const limit = Math.max(1, Math.min(Number(s.limit) || 1000, MAX_ROWS));
  const offset = Math.max(0, Math.floor(Number(s.offset) || 0));
  // Paging: when no order is given, a stable order (primary key) keeps pages from overlapping.
  if (!order && offset && !groupBy.length && t.primaryKey.length) order = ' ORDER BY ' + t.primaryKey.map(q).join(', ');
  const sql = 'SELECT ' + sel.join(', ') + ' FROM ' + q(t.table) + w + (groupBy.length ? ' GROUP BY ' + groupBy.map(q).join(', ') : '') + order + ' LIMIT ' + limit + (offset ? ' OFFSET ' + offset : '');
  const items = await db.query(sql, params);
  return { table: t.name, columns: Array.from(alias), items, count: items.length, offset, more: items.length === limit };
}

module.exports = { PREFIX, tables, describe, rows, insert, update, remove, query, batch, transition, history, nextSequence, tablesOf, OPS, AGGS, MAX_ROWS };
