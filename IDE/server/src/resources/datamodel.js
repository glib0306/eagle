'use strict';
// Data models designed in the IDE: validation, MySQL 5.6 DDL generation and migration of BizDB to the model.
// Model tables become BizDB tables named app_<name>, so they can never collide with system tables.
//
// Applying never loses data. It creates missing tables, columns, indexes, foreign keys and views, renames tables and
// columns the model marks as renamed, and changes existing columns (type, length, nullability, default, label):
//   - a change that keeps every possible value (wider type, longer text, NOT NULL -> NULL, new default or label)
//     is planned directly;
//   - a change that could lose values (shorter text, smaller number range, fewer decimals, text -> number/date,
//     NULL -> NOT NULL) is first checked against the rows in BizDB: it is planned only when no row would change,
//     otherwise it is reported with the number of rows in the way;
//   - anything else (dropping, primary keys, auto increment, columns used by relations) is reported for a manual step.
// Statements run in strict SQL mode, so MySQL refuses instead of truncating. When a change alters a table that holds
// rows, the caller's backup function runs first (Eagle Engine takes a "pre-migration" backup).
//
// Content: { tables: [{ name, label, category, x, y, renamedFrom, columns: [{ name, label, type, length, precision,
//   scale, unsigned, nullable, primary, autoIncrement, unique, default, renamedFrom }], indexes: [{ name, columns: [],
//   unique }] }],
//   relations: [{ id, from: { table, column }, to: { table, column }, kind, onDelete }],   (from = child/FK side, to = parent)
//     kind: 'many-to-one' (default) or 'one-to-one' (the foreign key column is unique); from and to may be the same
//     table (self-referencing, e.g. a manager of an employee). onDelete: 'restrict' (default) or 'cascade'.
//   Many-to-many: a link table marked junction: true whose primary key is its two foreign keys, one to each side.
//   views: [{ name, label, from: <table>, as, joins: [{ table, as, type: inner|left, on: [{ left: 'a.col', right: 'b.col' }] }],
//     columns: [{ name, source: 'alias.col', fn: count|sum|avg|min|max }], filters: [{ source, op, value }], key: [col] }] }
// A view becomes the read-only BizDB view app_<name>: applications, reports and dashboards read it like a table.
// Behaviour of a table (column formula / defaultExpr, checks, states, ledger, rules) is checked and stored by
// resources/rules.js and enforced by resources/appdata.js on every write.
const crypto = require('crypto');
const mysql = require('mysql2');
const db = require('../core/db');
const rules = require('./rules');

const PREFIX = 'app_';
const NAME_RE = /^[a-z][a-z0-9_]{0,39}$/;
const COL_RE = /^[a-z][a-z0-9_]{0,63}$/;
const TYPES = ['int', 'bigint', 'decimal', 'float', 'varchar', 'text', 'longtext', 'date', 'datetime', 'time', 'boolean', 'json', 'enum', 'uuid', 'binary', 'geopoint', 'file', 'signature'];
// Types MySQL cannot tell apart from plain text: kept in datamodel_columns, so data access and screens know them.
const SEMANTIC = ['uuid', 'geopoint', 'file', 'signature'];
const NO_DEFAULT = ['uuid', 'binary', 'geopoint', 'file', 'signature'];
const VIEW_FNS = ['count', 'sum', 'avg', 'min', 'max'];
const VIEW_OPS = { eq: '=', ne: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=', like: 'LIKE', in: 'IN', null: 'IS NULL', notnull: 'IS NOT NULL' };
const TEXTISH = ['text', 'longtext', 'json', 'binary'];

function physical(name) { return PREFIX + name; }
function q(id) { return '`' + id + '`'; }

// Encrypted text is stored as ENC1:<key>:<base64>, longer than the text: a TEXT column (MEDIUMTEXT for long text).
const ENCRYPTABLE = ['varchar', 'text', 'longtext'];
function sqlType(c) {
  if (c.encrypted && ENCRYPTABLE.indexOf(c.type) >= 0) return c.type === 'longtext' ? 'MEDIUMTEXT' : 'TEXT';
  switch (c.type) {
    case 'int': return 'INT(11)';
    case 'bigint': return 'BIGINT(20)';
    case 'decimal': return 'DECIMAL(' + (c.precision || 18) + ',' + (c.scale === undefined || c.scale === null ? 2 : c.scale) + ')';
    case 'float': return 'DOUBLE';
    case 'varchar': return 'VARCHAR(' + (c.length || 255) + ')';
    case 'text': return 'TEXT';
    case 'longtext': return 'MEDIUMTEXT';
    case 'date': return 'DATE';
    case 'datetime': return 'DATETIME';
    case 'boolean': return 'TINYINT(1)';
    case 'json': return 'TEXT';
    case 'time': return 'TIME';
    case 'enum': return 'ENUM(' + (Array.isArray(c.values) ? c.values : []).map((v) => mysql.escape(String(v))).join(',') + ')';
    case 'uuid': return 'CHAR(36)';
    case 'binary': return 'MEDIUMBLOB';
    case 'geopoint': return 'VARCHAR(40)';
    case 'file': return 'INT(10) UNSIGNED';
    case 'signature': return 'MEDIUMBLOB';
    default: throw new Error('Unknown type ' + c.type);
  }
}

function hasDefault(c) { return c.default !== undefined && c.default !== null && c.default !== '' && TEXTISH.indexOf(c.type) < 0; }
function defaultValue(c) { return c.type === 'boolean' ? (c.default === true || c.default === 'true' || c.default === 1 || c.default === '1' ? 1 : 0) : c.default; }
function isNowDefault(c) { return c.type === 'datetime' && String(c.default).toUpperCase() === 'CURRENT_TIMESTAMP'; }

function columnSql(c) {
  let s = q(c.name) + ' ' + sqlType(c);
  if (c.type === 'int' || c.type === 'bigint') s += c.unsigned ? ' UNSIGNED' : '';
  s += c.nullable && !c.primary ? ' NULL' : ' NOT NULL';
  if (c.autoIncrement) s += ' AUTO_INCREMENT';
  else if (hasDefault(c)) s += isNowDefault(c) ? ' DEFAULT CURRENT_TIMESTAMP' : ' DEFAULT ' + mysql.escape(defaultValue(c));
  if (c.label) s += ' COMMENT ' + mysql.escape(String(c.label).slice(0, 255));
  return s;
}

function renamesOf(x) { return x && x.renamedFrom ? [].concat(x.renamedFrom).filter((n) => typeof n === 'string') : []; }

// ---- validation ----
function validateViews(m, tables, errors) {
  if (m.views === undefined) return;
  if (!Array.isArray(m.views)) { errors.push('views must be a list'); return; }
  const names = new Set(m.tables.filter((t) => t && t.name).map((t) => t.name));
  m.views.forEach((v, i) => {
    const where = 'View ' + (v && v.name ? v.name : '#' + (i + 1));
    if (!v || !NAME_RE.test(v.name || '')) { errors.push(where + ': name must start with a lower-case letter and contain a-z, 0-9, _ (max 40)'); return; }
    if (names.has(v.name)) errors.push(where + ': a table or view with this name already exists in the model');
    names.add(v.name);
    const alias = {};
    const addAlias = (table, as) => {
      const t = tables.get(table);
      if (!t) { errors.push(where + ': unknown table ' + table); return; }
      const a = as || table;
      if (!NAME_RE.test(a)) { errors.push(where + ': alias ' + a + ' is invalid'); return; }
      if (alias[a]) { errors.push(where + ': ' + a + ' is used twice; give one of the tables another alias'); return; }
      alias[a] = t;
    };
    addAlias(v.from, v.as);
    (Array.isArray(v.joins) ? v.joins : []).forEach((j, k) => {
      if (!j) { errors.push(where + ': join #' + (k + 1) + ' is empty'); return; }
      addAlias(j.table, j.as);
      if (j.type !== undefined && ['inner', 'left'].indexOf(j.type) < 0) errors.push(where + ': join type must be inner or left');
      if (!Array.isArray(j.on) || !j.on.length) errors.push(where + ': join ' + (j.as || j.table) + ' needs at least one condition');
    });
    if (v.joins !== undefined && !Array.isArray(v.joins)) errors.push(where + ': joins must be a list');
    const col = (ref, what) => {
      const m2 = /^([a-z][a-z0-9_]*)\.([a-z][a-z0-9_]*)$/.exec(String(ref || ''));
      if (!m2 || !alias[m2[1]]) { errors.push(where + ': ' + what + ' ' + ref + ' must be <table or alias>.<column>'); return null; }
      const c = (alias[m2[1]].columns || []).find((x) => x.name === m2[2]);
      if (!c) { errors.push(where + ': ' + ref + ' is not a column'); return null; }
      return c;
    };
    (Array.isArray(v.joins) ? v.joins : []).forEach((j) => (Array.isArray(j && j.on) ? j.on : []).forEach((o) => { col(o && o.left, 'join column'); col(o && o.right, 'join column'); }));
    if (!Array.isArray(v.columns) || !v.columns.length) errors.push(where + ' needs at least one column');
    const out = new Set();
    (Array.isArray(v.columns) ? v.columns : []).forEach((c) => {
      if (!c || !COL_RE.test(c.name || '')) { errors.push(where + ': column name ' + (c && c.name) + ' is invalid'); return; }
      if (out.has(c.name)) errors.push(where + ': duplicate column ' + c.name);
      out.add(c.name);
      if (c.fn !== undefined && VIEW_FNS.indexOf(c.fn) < 0) errors.push(where + ': ' + c.name + ' function must be one of ' + VIEW_FNS.join(', '));
      if (c.fn === 'count' && (c.source === '*' || !c.source)) return;
      col(c.source, 'column');
    });
    (v.filters === undefined ? [] : Array.isArray(v.filters) ? v.filters : (errors.push(where + ': filters must be a list'), [])).forEach((f) => {
      if (!f || !VIEW_OPS[f.op || 'eq']) { errors.push(where + ': filter operator must be one of ' + Object.keys(VIEW_OPS).join(', ')); return; }
      col(f.source, 'filter column');
      if (f.op === 'in' && !Array.isArray(f.value)) errors.push(where + ': filter ' + f.source + ' in needs a list of values');
    });
    if (v.key !== undefined && !(Array.isArray(v.key) && v.key.length && v.key.every((k) => out.has(k)))) errors.push(where + ': key must list columns of the view');
  });
}

function validate(content) {
  const errors = [];
  const m = content || {};
  if (!Array.isArray(m.tables)) return ['Data model needs a list of tables'];
  const names = new Set();
  m.tables.forEach((t, i) => {
    const where = 'Table ' + (t && t.name ? t.name : '#' + (i + 1));
    if (!t || !NAME_RE.test(t.name || '')) { errors.push(where + ': name must start with a lower-case letter and contain a-z, 0-9, _ (max 40)'); return; }
    if (names.has(t.name)) errors.push('Duplicate table ' + t.name);
    names.add(t.name);
    renamesOf(t).forEach((o) => { if (!NAME_RE.test(o) || o === t.name) errors.push(where + ': renamed from ' + o + ' is not a valid earlier name'); });
    const cols = Array.isArray(t.columns) ? t.columns : [];
    if (!cols.length) errors.push(where + ' has no columns');
    const cn = new Set();
    let pk = 0;
    cols.forEach((c, j) => {
      const cw = where + ' column ' + (c && c.name ? c.name : '#' + (j + 1));
      if (!c || !COL_RE.test(c.name || '')) { errors.push(cw + ': name must start with a lower-case letter and contain a-z, 0-9, _'); return; }
      if (cn.has(c.name)) errors.push(where + ': duplicate column ' + c.name);
      cn.add(c.name);
      if (TYPES.indexOf(c.type) < 0) errors.push(cw + ': type must be one of ' + TYPES.join(', '));
      if (c.type === 'varchar' && c.length !== undefined && !(Number.isInteger(c.length) && c.length >= 1 && c.length <= 4000)) errors.push(cw + ': length must be 1-4000');
      if (c.type === 'decimal' && c.precision !== undefined && !(Number.isInteger(c.precision) && c.precision >= 1 && c.precision <= 65)) errors.push(cw + ': precision must be 1-65');
      if (c.type === 'decimal' && c.scale !== undefined && !(Number.isInteger(c.scale) && c.scale >= 0 && c.scale <= 30 && c.scale <= (c.precision || 18))) errors.push(cw + ': scale must be 0-30 and not above precision');
      if (c.primary) pk++;
      if (c.autoIncrement && (['int', 'bigint'].indexOf(c.type) < 0 || !c.primary)) errors.push(cw + ': auto increment needs an int/bigint primary key');
      if (c.primary && TEXTISH.indexOf(c.type) >= 0) errors.push(cw + ': text columns cannot be primary keys');
      if (c.type === 'enum') {
        const vals = Array.isArray(c.values) ? c.values : [];
        if (!vals.length || vals.length > 100) errors.push(cw + ': a choice list needs 1 to 100 values');
        if (vals.some((v) => typeof v !== 'string' || !v.trim() || v.length > 64 || v !== v.trim())) errors.push(cw + ': each choice is a text of 1 to 64 characters without spaces at the ends');
        if (new Set(vals.map((v) => String(v).toLowerCase())).size !== vals.length) errors.push(cw + ': the choices must be different');
        if (hasDefault(c) && vals.indexOf(String(c.default)) < 0) errors.push(cw + ': the default must be one of the choices');
      }
      if (NO_DEFAULT.indexOf(c.type) >= 0 && c.default !== undefined && c.default !== null && c.default !== '') errors.push(cw + ': a ' + c.type + ' column has no default' + (c.type === 'uuid' ? ' (a new row gets a new UUID)' : ''));
      if (c.type === 'time' && hasDefault(c) && !/^-?\d{1,3}:[0-5]\d(:[0-5]\d)?$/.test(String(c.default))) errors.push(cw + ': the default time is HH:MM or HH:MM:SS');
      if (c.encrypted) {
        if (ENCRYPTABLE.indexOf(c.type) < 0) errors.push(cw + ': only text columns (varchar, text, long text) can be encrypted');
        else if (c.primary || c.unique) errors.push(cw + ': an encrypted column cannot be a key or unique (its stored values differ each time)');
        else if (hasDefault(c)) errors.push(cw + ': an encrypted column has no default');
        else if ((t.indexes || []).some((ix) => ix && Array.isArray(ix.columns) && ix.columns.indexOf(c.name) >= 0)) errors.push(cw + ': an encrypted column cannot be in an index');
      }
      renamesOf(c).forEach((o) => { if (!COL_RE.test(o) || o === c.name) errors.push(cw + ': renamed from ' + o + ' is not a valid earlier name'); });
    });
    cols.forEach((c) => renamesOf(c).forEach((o) => { if (cn.has(o)) errors.push(where + ': column ' + c.name + ' is renamed from ' + o + ', which is still in the model'); }));
    if (cols.length && !pk) errors.push(where + ' needs a primary key');
    if (cols.filter((c) => c && c.autoIncrement).length > 1) errors.push(where + ' can have only one auto increment column');
    (t.indexes || []).forEach((ix) => {
      if (!ix || !COL_RE.test(ix.name || '')) errors.push(where + ': index name is invalid');
      else if (!Array.isArray(ix.columns) || !ix.columns.length || ix.columns.some((c) => !cn.has(c))) errors.push(where + ': index ' + ix.name + ' refers to unknown columns');
    });
  });
  m.tables.forEach((t) => renamesOf(t).forEach((o) => { if (names.has(o)) errors.push('Table ' + t.name + ' is renamed from ' + o + ', which is still in the model'); }));
  const tables = new Map(m.tables.filter((t) => t && t.name).map((t) => [t.name, t]));
  (m.relations || []).forEach((r, i) => {
    const w = 'Relation #' + (i + 1);
    const ft = r && r.from && tables.get(r.from.table); const tt = r && r.to && tables.get(r.to.table);
    if (!ft || !tt) { errors.push(w + ' refers to an unknown table'); return; }
    const fc = (ft.columns || []).find((c) => c.name === r.from.column); const tc = (tt.columns || []).find((c) => c.name === r.to.column);
    if (!fc || !tc) { errors.push(w + ' refers to an unknown column'); return; }
    if (!tc.primary && !tc.unique) errors.push(w + ': ' + tt.name + '.' + tc.name + ' must be a primary key or unique');
    if (r.kind !== undefined && REL_KINDS.indexOf(r.kind) < 0) errors.push(w + ': the relationship type must be ' + REL_KINDS.join(' or '));
    if (r.onDelete !== undefined && ON_DELETE.indexOf(r.onDelete) < 0) errors.push(w + ': on delete must be ' + ON_DELETE.join(' or '));
    if (r.kind === 'one-to-one' && !fc.primary && !fc.unique) errors.push(w + ': one-to-one needs ' + ft.name + '.' + fc.name + ' to be unique');
    if (TYPES.indexOf(fc.type) >= 0 && TYPES.indexOf(tc.type) >= 0 && (sqlType(fc) !== sqlType(tc) || !!fc.unsigned !== !!tc.unsigned)) errors.push(w + ': ' + ft.name + '.' + fc.name + ' and ' + tt.name + '.' + tc.name + ' must have the same type');
  });
  // A link table of a many-to-many relationship: two relationships out of it, their columns its whole primary key.
  m.tables.filter((t) => t && t.junction).forEach((t) => {
    const pk = (t.columns || []).filter((c) => c.primary).map((c) => c.name);
    const out = (m.relations || []).filter((r) => r && r.from && r.from.table === t.name);
    if (out.length !== 2 || pk.length !== 2 || out.some((r) => pk.indexOf(r.from.column) < 0) || out[0].from.column === out[1].from.column) {
      errors.push('Table ' + t.name + ' links two tables (many-to-many): it needs two relationships, one to each table, whose columns are its primary key');
    }
  });
  if (!errors.length) validateViews(m, tables, errors);
  if (!errors.length) rules.validate(m, tables, errors);
  return errors;
}

const REL_KINDS = ['many-to-one', 'one-to-one'];
const ON_DELETE = ['restrict', 'cascade'];
function fkName(r) { return ('fk_' + r.from.table + '_' + r.from.column).slice(0, 64); }
function uqName(c) { return ('uq_' + c.name).slice(0, 64); }

function createTableSql(t) {
  const cols = t.columns.map((c) => '  ' + columnSql(c));
  const pk = t.columns.filter((c) => c.primary).map((c) => q(c.name));
  cols.push('  PRIMARY KEY (' + pk.join(', ') + ')');
  t.columns.filter((c) => c.unique && !c.primary).forEach((c) => cols.push('  UNIQUE KEY ' + q(uqName(c)) + ' (' + q(c.name) + ')'));
  (t.indexes || []).forEach((ix) => cols.push('  ' + (ix.unique ? 'UNIQUE KEY ' : 'KEY ') + q(ix.name) + ' (' + ix.columns.map(q).join(', ') + ')'));
  return 'CREATE TABLE IF NOT EXISTS ' + q(physical(t.name)) + ' (\n' + cols.join(',\n') + '\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4' + (t.label ? ' COMMENT=' + mysql.escape(String(t.label).slice(0, 255)) : '') + ';';
}

function relationSql(r) {
  return 'ALTER TABLE ' + q(physical(r.from.table)) + ' ADD CONSTRAINT ' + q(fkName(r)) + ' FOREIGN KEY (' + q(r.from.column) + ') REFERENCES ' +
    q(physical(r.to.table)) + ' (' + q(r.to.column) + ') ON DELETE ' + (r.onDelete === 'cascade' ? 'CASCADE' : 'RESTRICT') + ' ON UPDATE CASCADE;';
}

// SELECT of a view. Every name was validated against the model; values are escaped.
function viewSelect(v) {
  const ref = (s) => { const p = s.split('.'); return q(p[0]) + '.' + q(p[1]); };
  const cols = v.columns.map((c) => (c.fn ? c.fn.toUpperCase() + '(' + (c.fn === 'count' && (!c.source || c.source === '*') ? '*' : ref(c.source)) + ')' : ref(c.source)) + ' AS ' + q(c.name));
  let sql = 'SELECT ' + cols.join(', ') + ' FROM ' + q(physical(v.from)) + ' ' + q(v.as || v.from);
  (v.joins || []).forEach((j) => {
    sql += (j.type === 'left' ? ' LEFT JOIN ' : ' JOIN ') + q(physical(j.table)) + ' ' + q(j.as || j.table) + ' ON ' + j.on.map((o) => ref(o.left) + ' = ' + ref(o.right)).join(' AND ');
  });
  const w = (v.filters || []).map((f) => {
    const op = VIEW_OPS[f.op || 'eq'];
    if (op === 'IS NULL' || op === 'IS NOT NULL') return ref(f.source) + ' ' + op;
    if (op === 'IN') return ref(f.source) + ' IN (' + f.value.map((x) => mysql.escape(x)).join(', ') + ')';
    return ref(f.source) + ' ' + op + ' ' + mysql.escape(f.value);
  });
  if (w.length) sql += ' WHERE ' + w.join(' AND ');
  const plain = v.columns.filter((c) => !c.fn);
  if (plain.length < v.columns.length && plain.length) sql += ' GROUP BY ' + plain.map((c) => ref(c.source)).join(', ');
  return sql;
}

function viewSql(v) { return 'CREATE OR REPLACE SQL SECURITY INVOKER VIEW ' + q(physical(v.name)) + ' AS ' + viewSelect(v) + ';'; }
function viewSha(v) { return crypto.createHash('sha256').update(viewSql(v)).digest('hex'); }
function viewTables(v) { return [v.from].concat((v.joins || []).map((j) => j.table)); }

// Full DDL of the model (what a fresh database would get).
function ddl(content) {
  const errors = validate(content);
  if (errors.length) return { errors, sql: '' };
  const parts = content.tables.map(createTableSql).concat((content.relations || []).map(relationSql)).concat((content.views || []).map(viewSql));
  return { errors: [], sql: '-- Generated by Eagle Engine for MySQL 5.6 (tables and views are created as app_<name>)\n\n' + parts.join('\n\n') + '\n' };
}

// ---- what BizDB has ----
async function existingObjects() {
  const rows = await db.query("SELECT TABLE_NAME AS t, TABLE_TYPE AS k FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'app\\_%'");
  const tables = new Set(); const views = new Set();
  rows.forEach((r) => (r.k === 'VIEW' ? views : tables).add(r.t));
  return { tables, views };
}

async function existingColumns(table) {
  const rows = await db.query(`SELECT COLUMN_NAME AS c, COLUMN_TYPE AS t, IS_NULLABLE AS n, COLUMN_DEFAULT AS d, COLUMN_COMMENT AS m, EXTRA AS x, COLUMN_KEY AS k
    FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION`, [table]);
  return new Map(rows.map((r) => [r.c, { type: String(r.t).toLowerCase(), nullable: r.n === 'YES', default: r.d, comment: r.m || '', autoIncrement: /auto_increment/i.test(r.x || ''), primary: r.k === 'PRI' }]));
}

async function existingIndexes(table) {
  const rows = await db.query('SELECT INDEX_NAME AS i, COLUMN_NAME AS c, NON_UNIQUE AS u FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? ORDER BY INDEX_NAME, SEQ_IN_INDEX', [table]);
  const out = new Map();
  rows.forEach((r) => { const ix = out.get(r.i) || { columns: [], unique: Number(r.u) === 0 }; ix.columns.push(r.c); out.set(r.i, ix); });
  return out;
}

async function existingRelations() {
  const rows = await db.query(`SELECT TABLE_NAME AS t, COLUMN_NAME AS c, REFERENCED_TABLE_NAME AS rt, REFERENCED_COLUMN_NAME AS rc FROM information_schema.KEY_COLUMN_USAGE
    WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL AND TABLE_NAME LIKE 'app\\_%'`);
  return rows;
}

// ---- column changes ----
// Parsed MySQL column type: { base, len, p, s, unsigned }
function parseType(t) {
  const e = /^enum\((.*)\)$/i.exec(String(t));
  if (e) return { base: 'enum', vals: e[1].split(/,(?=')/).map((x) => x.replace(/^'|'$/g, '').replace(/''/g, "'").toLowerCase()) };
  const m = /^([a-z]+)(?:\((\d+)(?:,(\d+))?\))?( unsigned)?/.exec(String(t).toLowerCase());
  if (!m) return { base: String(t) };
  return { base: m[1], len: m[2] ? Number(m[2]) : null, p: m[2] ? Number(m[2]) : null, s: m[3] ? Number(m[3]) : 0, unsigned: !!m[4] };
}
function modelType(c) { return parseType(sqlType(c).toLowerCase() + (c.unsigned && (c.type === 'int' || c.type === 'bigint') ? ' unsigned' : '')); }

const INTS = { tinyint: [[-128, 127], [0, 255], 3], int: [[-2147483648, 2147483647], [0, 4294967295], 10], bigint: [['-9223372036854775808', '9223372036854775807'], [0, '18446744073709551615'], 19] };
const STRINGS = { varchar: 1, char: 1, text: 2, mediumtext: 3 };
function isInt(t) { return !!INTS[t.base]; }
function isBool(t) { return t.base === 'tinyint' && t.len === 1; }
function intRange(t) { return INTS[t.base][t.unsigned ? 1 : 0]; }
function bytesMax(t) { return t.base === 'text' ? 65535 : t.base === 'mediumtext' ? 16777215 : null; }
function sameType(a, b) {
  if (isInt(a) && isInt(b)) return a.base === b.base && a.unsigned === b.unsigned && isBool(a) === isBool(b);
  if (a.base === 'enum' && b.base === 'enum') return a.vals.join('\u0001') === b.vals.join('\u0001');
  return a.base === b.base && (a.base === 'varchar' || a.base === 'char' ? a.len === b.len : a.base === 'decimal' ? a.p === b.p && a.s === b.s : true);
}
const sqlList = (vals) => vals.map((v) => mysql.escape(v)).join(', ');

// How to change a column of type `from` to `to`: { safe: true } | { check: <SQL condition of rows that would change>, what }
// | { manual: reason }. The condition uses {c} for the column.
function typeChange(from, to) {
  if (sameType(from, to)) return { safe: true };
  const C = '{c}';
  if (isInt(to)) {
    if (isInt(from) || from.base === 'decimal' || from.base === 'double') {
      if (isBool(to)) return { check: C + ' NOT IN (0, 1)', what: 'values other than 0 and 1' };
      const r = intRange(to);
      const range = C + ' < ' + r[0] + ' OR ' + C + ' > ' + r[1];
      if (isInt(from)) {
        const f = intRange(from);
        const fits = (x, lo, hi) => BigInt(x) >= BigInt(lo) && BigInt(x) <= BigInt(hi);
        if (fits(f[0], r[0], r[1]) && fits(f[1], r[0], r[1])) return { safe: true };
        return { check: range, what: 'values outside ' + r[0] + '..' + r[1] };
      }
      return { check: range + ' OR ' + C + ' <> ROUND(' + C + ')', what: 'values with decimals or outside ' + r[0] + '..' + r[1] };
    }
    if (STRINGS[from.base]) return { check: "TRIM(" + C + ") NOT REGEXP '^-?[0-9]{1,19}$' OR CAST(" + C + ' AS DECIMAL(30,0)) < ' + intRange(to)[0] + ' OR CAST(' + C + ' AS DECIMAL(30,0)) > ' + intRange(to)[1], what: 'texts that are not whole numbers in range' };
    return { manual: 'a ' + from.base + ' column cannot become a number automatically' };
  }
  if (to.base === 'decimal') {
    const limit = '1' + new Array(to.p - to.s + 1).join('0');
    const fits = 'ABS(' + C + ') >= ' + limit + (to.s < 30 ? ' OR ' + C + ' <> ROUND(' + C + ', ' + to.s + ')' : '');
    if (isInt(from)) return INTS[from.base][2] <= to.p - to.s ? { safe: true } : { check: 'ABS(' + C + ') >= ' + limit, what: 'values with more than ' + (to.p - to.s) + ' digits' };
    if (from.base === 'decimal') return to.p - to.s >= from.p - from.s && to.s >= from.s ? { safe: true } : { check: fits, what: 'values that do not fit DECIMAL(' + to.p + ',' + to.s + ')' };
    if (from.base === 'double') return { check: fits, what: 'values that do not fit DECIMAL(' + to.p + ',' + to.s + ')' };
    if (STRINGS[from.base]) return { check: "TRIM(" + C + ") NOT REGEXP '^-?[0-9]{1,30}(\\\\.[0-9]{1,30})?$' OR " + fits.split(C).join('CAST(' + C + ' AS DECIMAL(65,30))'), what: 'texts that are not numbers that fit DECIMAL(' + to.p + ',' + to.s + ')' };
    return { manual: 'a ' + from.base + ' column cannot become a number automatically' };
  }
  if (to.base === 'double') {
    if (isInt(from) && from.base !== 'bigint') return { safe: true };
    if (isInt(from) || from.base === 'decimal') return { check: 'CAST(CAST(' + C + ' AS CHAR) + 0e0 AS DECIMAL(65,30)) <> ' + C, what: 'values a floating point number cannot hold exactly' };
    return { manual: 'a ' + from.base + ' column cannot become a floating point number automatically' };
  }
  if (to.base === 'enum') {
    if (from.base === 'enum' && from.vals.every((v) => to.vals.indexOf(v) >= 0)) return { safe: true };
    if (STRINGS[from.base] || from.base === 'enum') return { check: C + ' NOT IN (' + sqlList(to.vals) + ')', what: 'values that are not one of the choices (' + to.vals.join(', ') + ')' };
    return { manual: 'a ' + from.base + ' column cannot become a choice list automatically' };
  }
  if (to.base === 'time') {
    if (STRINGS[from.base]) return { check: "TRIM(" + C + ") NOT REGEXP '^-?[0-9]{1,3}:[0-5][0-9](:[0-5][0-9])?$'", what: 'texts that are not times (HH:MM:SS)' };
    return { manual: 'a ' + from.base + ' column cannot become a time automatically' };
  }
  if (to.base === 'mediumblob') {
    if (STRINGS[from.base]) return { safe: true };
    return { manual: 'a ' + from.base + ' column cannot become binary data automatically' };
  }
  if (STRINGS[to.base] && from.base === 'enum') {
    const longest = Math.max.apply(null, from.vals.map((v) => v.length));
    return to.base === 'varchar' || to.base === 'char' ? (longest <= to.len ? { safe: true } : { check: 'CHAR_LENGTH(' + C + ') > ' + to.len, what: 'values longer than ' + to.len + ' characters' }) : { safe: true };
  }
  if (STRINGS[to.base]) {
    if ((to.base === 'varchar' || to.base === 'char') && (from.base === 'varchar' || from.base === 'char') && from.len <= to.len) return { safe: true };
    if (to.base === 'varchar' || to.base === 'char') return { check: 'CHAR_LENGTH(' + C + ') > ' + to.len, what: 'values longer than ' + to.len + ' characters' };
    if (STRINGS[from.base] && bytesMax(from) !== null && bytesMax(from) > bytesMax(to)) return { check: 'LENGTH(' + C + ') > ' + bytesMax(to), what: 'values larger than ' + bytesMax(to) + ' bytes' };
    return { safe: true };
  }
  if (to.base === 'date') {
    if (from.base === 'datetime') return { check: "TIME(" + C + ") <> '00:00:00'", what: 'values with a time of day' };
    if (STRINGS[from.base]) return { check: "TRIM(" + C + ") NOT REGEXP '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' OR DATE(TRIM(" + C + ')) IS NULL', what: 'texts that are not dates (YYYY-MM-DD)' };
    return { manual: 'a ' + from.base + ' column cannot become a date automatically' };
  }
  if (to.base === 'datetime') {
    if (from.base === 'date') return { safe: true };
    if (STRINGS[from.base]) return { check: "TRIM(" + C + ") NOT REGEXP '^[0-9]{4}-[0-9]{2}-[0-9]{2}( [0-9]{2}:[0-9]{2}(:[0-9]{2})?)?$' OR TIMESTAMP(TRIM(" + C + ')) IS NULL', what: 'texts that are not date-times (YYYY-MM-DD HH:MM:SS)' };
    return { manual: 'a ' + from.base + ' column cannot become a date-time automatically' };
  }
  return { manual: 'changing ' + from.base + ' to ' + to.base + ' is not automatic' };
}

function sameDefault(have, c) {
  const want = hasDefault(c) ? (isNowDefault(c) ? 'CURRENT_TIMESTAMP' : String(defaultValue(c))) : null;
  if (have === null || have === undefined) return want === null;
  if (want === null) return false;
  if (String(have) === want) return true;
  const a = Number(have); const b = Number(want);
  return ['int', 'bigint', 'decimal', 'float', 'boolean'].indexOf(c.type) >= 0 && isFinite(a) && isFinite(b) && a === b;
}

async function countRows(table, cond, col) {
  const where = '(' + cond.split('{c}').join(q(col)) + ')';
  const r = await db.one('SELECT COUNT(*) AS n FROM ' + q(table) + ' WHERE ' + q(col) + ' IS NOT NULL AND ' + where);
  return Number(r.n);
}

// ---- plan ----
// Statements that bring BizDB up to the model; nothing is dropped. Returns { errors, statements, warnings, changes,
// views, backupNeeded }: changes describe each altered column for the preview.
async function plan(content) {
  const errors = validate(content);
  if (errors.length) return { errors, statements: [], warnings: [], changes: [], views: [], rules: [], backupNeeded: false };
  const have = await existingObjects();
  const statements = []; const warnings = []; const changes = []; const views = [];
  const altered = new Set();   // model tables whose existing rows a statement changes
  const touched = new Set();   // model tables whose structure changes (views on them are rebuilt)
  const renamedTables = {};    // old physical -> new physical
  const nullFill = [];
  const fkCols = new Set((await existingRelations()).reduce((acc, r) => acc.concat([r.t + '.' + r.c, r.rt + '.' + r.rc]), []));

  for (const t of content.tables) {
    const name = physical(t.name);
    let src = name;
    if (!have.tables.has(name)) {
      if (have.views.has(name)) { warnings.push(name + ' is a view in BizDB; the table ' + t.name + ' cannot be created until that view is removed from the model'); continue; }
      const old = renamesOf(t).map(physical).find((o) => have.tables.has(o) && !content.tables.some((x) => physical(x.name) === o));
      if (!old) { statements.push(createTableSql(t)); touched.add(t.name); continue; }
      statements.push('RENAME TABLE ' + q(old) + ' TO ' + q(name) + ';');
      changes.push({ table: t.name, change: 'renamed from ' + old.slice(PREFIX.length) });
      renamedTables[old] = name; src = old; altered.add(t.name); touched.add(t.name);
    }
    const cols = await existingColumns(src);
    const idx = await existingIndexes(src);
    let after = null;
    for (const c of t.columns) {
      let from = c.name;
      let cur = cols.get(c.name);
      if (!cur) {
        from = renamesOf(c).find((o) => cols.has(o) && !t.columns.some((x) => x.name === o));
        cur = from ? cols.get(from) : null;
      }
      if (!cur) {
        if (c.primary || c.autoIncrement) warnings.push(name + '.' + c.name + ': primary key columns cannot be added to an existing table');
        else {
          statements.push('ALTER TABLE ' + q(name) + ' ADD COLUMN ' + columnSql(Object.assign({}, c, { nullable: c.nullable || !hasDefault(c) ? true : c.nullable })) + (after ? ' AFTER ' + q(after) : ' FIRST') + ';');
          if (!c.nullable && !hasDefault(c)) warnings.push(name + '.' + c.name + ' is added as optional: existing rows have no value for it (give it a default to make it required)');
          touched.add(t.name);
        }
        after = c.name;
        continue;
      }
      const label = name + '.' + c.name;
      const rename = from !== c.name;
      const fromT = parseType(cur.type); const toT = modelType(c);
      const typeSame = sameType(fromT, toT) || (c.type === 'json' && fromT.base === 'text');
      const wantNull = !!(c.nullable && !c.primary);
      const what = [];
      if (rename) what.push('renamed from ' + from);
      if (!typeSame) what.push(cur.type + ' -> ' + toT.base + (toT.base === 'varchar' ? '(' + toT.len + ')' : toT.base === 'decimal' ? '(' + toT.p + ',' + toT.s + ')' : '') + (toT.unsigned ? ' unsigned' : ''));
      if (cur.nullable !== wantNull) what.push(wantNull ? 'optional' : 'required');
      if (!c.autoIncrement && !sameDefault(cur.default, c)) what.push('default ' + (hasDefault(c) ? String(defaultValue(c)) : 'none'));
      if ((cur.comment || '') !== String(c.label || '').slice(0, 255)) what.push('label');
      after = from; // the column keeps its old name unless the change below is made
      if (!what.length) { after = c.name; continue; }
      if (!!cur.autoIncrement !== !!c.autoIncrement || cur.primary !== !!c.primary) { warnings.push(label + ': primary key and auto increment are not changed automatically (' + what.join(', ') + ')'); continue; }
      if ((!typeSame || cur.nullable !== wantNull) && fkCols.has(src + '.' + from)) { warnings.push(label + ' is used by a relation; change it on both sides manually (' + what.join(', ') + ')'); continue; }
      let blocked = null; const checks = [];
      if (!typeSame) {
        const how = typeChange(fromT, toT);
        if (how.manual) blocked = how.manual;
        else if (how.check) {
          const n = await countRows(src, how.check, from);
          if (n) blocked = n + ' row(s) have ' + how.what;
          else checks.push('no row has ' + how.what);
        }
      }
      let fill = null;
      if (!blocked && cur.nullable && !wantNull) {
        const n = Number((await db.one('SELECT COUNT(*) AS n FROM ' + q(src) + ' WHERE ' + q(from) + ' IS NULL')).n);
        if (n && !hasDefault(c)) blocked = n + ' row(s) have no value (give the column a default to fill them)';
        else if (n && isNowDefault(c)) fill = { sql: 'UPDATE ' + q(name) + ' SET ' + q(from) + ' = UTC_TIMESTAMP() WHERE ' + q(from) + ' IS NULL;', n };
        else if (n) fill = { sql: 'UPDATE ' + q(name) + ' SET ' + q(from) + ' = ' + mysql.escape(defaultValue(c)) + ' WHERE ' + q(from) + ' IS NULL;', n };
        else checks.push('no row is empty');
      }
      if (blocked) { warnings.push(label + ' is not changed (' + what.join(', ') + '): ' + blocked); if (rename) warnings.push(label + ' keeps its old name ' + from + ' until the change can be made'); continue; }
      if (fill) { nullFill.push(fill.sql); checks.push(fill.n + ' empty row(s) get the default'); }
      after = c.name;
      statements.push('ALTER TABLE ' + q(name) + (rename ? ' CHANGE COLUMN ' + q(from) + ' ' : ' MODIFY COLUMN ') + columnSql(c) + ';');
      changes.push({ table: t.name, column: c.name, change: what.join(', '), checked: checks });
      if (!typeSame || rename || (cur.nullable && !wantNull)) altered.add(t.name);
      touched.add(t.name);
    }
    // A fill must run before the MODIFY that makes the column required.
    nullFill.splice(0).forEach((s) => {
      const col = /SET `([^`]+)`/.exec(s)[1];
      const at = statements.findIndex((x) => x.indexOf('ALTER TABLE ' + q(name) + ' ') === 0 && (x.indexOf(' MODIFY COLUMN ' + q(col) + ' ') > 0 || x.indexOf(' CHANGE COLUMN ' + q(col) + ' ') > 0));
      statements.splice(at < 0 ? statements.length : at, 0, s);
    });
    cols.forEach((v, k) => {
      if (!t.columns.some((c) => c.name === k || renamesOf(c).indexOf(k) >= 0)) warnings.push(name + '.' + k + ' exists in BizDB but not in the model; it is kept');
    });
    // Unique columns and indexes the model adds (never dropped). A unique key is added only when no values repeat.
    const wantIx = t.columns.filter((c) => c.unique && !c.primary).map((c) => ({ name: uqName(c), columns: [c.name], unique: true })).concat(t.indexes || []);
    for (const ix of wantIx) {
      const same = Array.from(idx.values()).some((x) => x.columns.join(',') === ix.columns.join(',') && (x.unique || !ix.unique));
      if (same) continue;
      if (idx.has(ix.name)) { warnings.push(name + ': index ' + ix.name + ' exists with other columns; it is kept'); continue; }
      if (ix.unique && cols.size) {
        const present = ix.columns.map((c) => { const mc = t.columns.find((x) => x.name === c); return cols.has(c) ? c : (renamesOf(mc).find((o) => cols.has(o)) || null); });
        if (present.every(Boolean)) {
          const d = await db.one('SELECT COUNT(*) AS n FROM (SELECT 1 FROM ' + q(src) + ' WHERE ' + present.map((c) => q(c) + ' IS NOT NULL').join(' AND ') + ' GROUP BY ' + present.map(q).join(', ') + ' HAVING COUNT(*) > 1) d');
          if (Number(d.n)) { warnings.push(name + ': unique index ' + ix.name + ' is not added: ' + d.n + ' value(s) repeat'); continue; }
        }
      }
      statements.push('ALTER TABLE ' + q(name) + ' ADD ' + (ix.unique ? 'UNIQUE KEY ' : 'KEY ') + q(ix.name) + ' (' + ix.columns.map(q).join(', ') + ');');
      changes.push({ table: t.name, change: 'index ' + ix.name + ' added' });
    }
  }
  // Relations: compared by columns (a renamed table keeps its constraints).
  const rels = (await existingRelations()).map((r) => [renamedTables[r.t] || r.t, r.c, renamedTables[r.rt] || r.rt, r.rc].join('|'));
  (content.relations || []).forEach((r) => {
    const fromT = content.tables.find((x) => x.name === r.from.table);
    const toT = content.tables.find((x) => x.name === r.to.table);
    const names = (t, col) => [col].concat(renamesOf((t.columns || []).find((c) => c.name === col)));
    const exists = names(fromT, r.from.column).some((fc) => names(toT, r.to.column).some((tc) => rels.indexOf([physical(r.from.table), fc, physical(r.to.table), tc].join('|')) >= 0));
    if (!exists) statements.push(relationSql(r));
  });
  // Views: (re)created when new, changed, or built on a table that changes.
  const known = new Map((await db.query('SELECT view_name, sha256 FROM datamodel_views')).map((r) => [r.view_name, r.sha256]));
  for (const v of content.views || []) {
    const name = physical(v.name);
    if (have.tables.has(name)) { warnings.push(name + ' is a table in BizDB; the view ' + v.name + ' is not created'); continue; }
    const sha = viewSha(v);
    if (have.views.has(name) && known.get(name) === sha && !viewTables(v).some((t) => touched.has(t))) continue;
    statements.push(viewSql(v));
    views.push({ name, label: v.label ? String(v.label).slice(0, 255) : null, key: Array.isArray(v.key) ? v.key.join(',') : null, sha });
    changes.push({ view: v.name, change: have.views.has(name) ? 'view rebuilt' : 'view created' });
  }
  have.views.forEach((n) => { if (!(content.views || []).some((v) => physical(v.name) === n) && known.has(n)) warnings.push(n + ' is a view in BizDB but not in this model; it is kept'); });
  // A backup is needed when existing rows are rewritten (type change, rename, fill).
  let backupNeeded = false;
  for (const tn of altered) {
    const t = content.tables.find((x) => x.name === tn);
    const old = renamesOf(t).map(physical).find((o) => renamedTables[o] === physical(tn));
    if (await db.one('SELECT 1 AS x FROM ' + q(old || physical(tn)) + ' LIMIT 1')) { backupNeeded = true; break; }
  }
  const ruled = await rules.plan(content);
  ruled.forEach((x) => changes.push({ table: x.table.slice(PREFIX.length), change: x.change }));
  // uuid and geopoint columns: recorded in datamodel_columns (rewritten for every table of the model).
  const semantics = [];
  content.tables.forEach((t) => (t.columns || []).forEach((c) => {
    if (SEMANTIC.indexOf(c.type) >= 0) semantics.push({ table: physical(t.name), column: c.name, semantic: c.type });
    else if (c.encrypted && ENCRYPTABLE.indexOf(c.type) >= 0) semantics.push({ table: physical(t.name), column: c.name, semantic: 'encrypted' });
  }));
  const tableNames = content.tables.map((t) => physical(t.name));
  const knownSem = tableNames.length ? await db.query('SELECT table_name AS t, column_name AS c, semantic AS s FROM datamodel_columns WHERE table_name IN (?)', [tableNames]) : [];
  const key = (x) => x.table + '.' + x.column + '=' + x.semantic;
  const semanticsChanged = knownSem.map((r) => key({ table: r.t, column: r.c, semantic: r.s })).sort().join('|') !== semantics.map(key).sort().join('|');
  return { errors: [], statements, warnings, changes, views, rules: ruled, backupNeeded, semantics, semanticTables: tableNames, semanticsChanged };
}

// opts: { backup: async () => {} called before the first statement when existing rows change, model: resource code,
//   owner: id of the user applying (rule-started activities run as this user) }
async function apply(content, opts) {
  const o = opts || {};
  const p = await plan(content);
  if (p.errors.length) return Object.assign(p, { applied: 0 });
  if (!p.statements.length && !p.rules.length && !p.semanticsChanged) return Object.assign(p, { applied: 0 });
  if (p.backupNeeded && o.backup) {
    try { p.backup = await o.backup(); } catch (e) { return Object.assign(p, { applied: 0, failed: { statement: '(backup before changing existing rows)', error: e.message } }); }
  }
  let applied = 0;
  let failed = null;
  await db.transaction(async (tx) => {
    // Strict mode for these statements only: MySQL refuses a change that would truncate a value instead of warning.
    const before = (await tx.one('SELECT @@SESSION.sql_mode AS m')).m;
    await tx.query("SET SESSION sql_mode = 'STRICT_ALL_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION'");
    try {
      for (const s of p.statements) {
        try { await tx.query(s); applied++; } catch (e) { failed = { statement: s, error: e.message }; break; }
      }
      for (const v of p.views) {
        if (failed) break;
        await tx.query('INSERT INTO datamodel_views (view_name, label, key_columns, sha256, model_code, applied_at) VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(3)) ' +
          'ON DUPLICATE KEY UPDATE label = VALUES(label), key_columns = VALUES(key_columns), sha256 = VALUES(sha256), model_code = VALUES(model_code), applied_at = VALUES(applied_at)',
        [v.name, v.label, v.key, v.sha, o.model || null]);
      }
      if (!failed) await rules.save(p.rules, { model: o.model, owner: o.owner }, tx);
      if (!failed && p.semanticTables.length) {
        await tx.query('DELETE FROM datamodel_columns WHERE table_name IN (?)', [p.semanticTables]);
        for (const x of p.semantics) await tx.query('INSERT INTO datamodel_columns (table_name, column_name, semantic) VALUES (?, ?, ?)', [x.table, x.column, x.semantic]);
      }
    } finally { await tx.query('SET SESSION sql_mode = ?', [before]); }
  });
  rules.invalidate();
  return Object.assign(p, { applied }, failed ? { failed } : {});
}

module.exports = { PREFIX, NAME_RE, COL_RE, TYPES, validate, ddl, plan, apply, physical, typeChange, parseType, viewSelect };
