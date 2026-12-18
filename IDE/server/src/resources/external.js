'use strict';
// External local databases (NocoBase / Mendix "external data source"): MySQL or MariaDB servers of the site, read
// through Eagle Engine. Their tables are named ext:<source>.<table>; appdata.query (reports, dashboards, data.query,
// eagle.data in scripts) reads them with the same filters, groups and aggregates as BizDB tables, under the same
// permission (database.view). Access is read-only: Eagle never writes to another system's database.
// A source lists the tables it allows (empty: every table of the database). Passwords are stored encrypted with a
// key derived from the installation master key (config/secrets.json) and never returned to clients.
// Kinds: mysql (MySQL / MariaDB server) and sqlite (a SQLite file of this computer, read through sqlitesrc.js; its
// path is kept in database_name).
const crypto = require('crypto');
const mysql = require('mysql2/promise');
const db = require('../core/db');
const config = require('../core/config');
const sqlite = require('./sqlitesrc');
const KINDS = ['mysql', 'sqlite'];

const CODE_RE = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const IDENT_RE = /^[A-Za-z0-9_$]{1,64}$/;
const EXT_RE = /^ext:([A-Za-z][A-Za-z0-9_]{0,31})\.([A-Za-z0-9_$]{1,64})$/;
const CACHE_MS = 60000;

function err(status, message, details) { return Object.assign(new Error(message), { status, details }); }

// ---- password encryption (AES-256-GCM, key = HMAC(masterKey, context)) ----
function key() {
  const s = config.ensureSecrets();
  return crypto.createHmac('sha256', String(s.masterKey)).update('eagle-external-db-v1').digest();
}
function seal(text) {
  if (text === undefined || text === null || text === '') return null;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return 'v1:' + iv.toString('base64') + ':' + c.getAuthTag().toString('base64') + ':' + enc.toString('base64');
}
function open(sealed) {
  if (!sealed) return '';
  const p = String(sealed).split(':');
  if (p[0] !== 'v1' || p.length !== 4) throw err(500, 'Stored password has an unknown format');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(p[1], 'base64'));
  d.setAuthTag(Buffer.from(p[2], 'base64'));
  return Buffer.concat([d.update(Buffer.from(p[3], 'base64')), d.final()]).toString('utf8');
}

function present(r) {
  return { id: r.id, code: r.code, name: r.name, kind: r.kind, host: r.host, port: r.port, database: r.database_name, username: r.username,
    hasPassword: !!r.password_enc, tables: db.parse(r.tables_allowed, []), enabled: !!r.is_enabled, createdBy: r.created_by, updatedBy: r.updated_by, updatedAt: r.updated_at };
}

function validate(b, creating) {
  const errors = [];
  if (creating && !CODE_RE.test(b.code || '')) errors.push('Code must start with a letter: letters, digits, _ (up to 32)');
  if (!String(b.name || '').trim()) errors.push('Name is required');
  if (KINDS.indexOf(b.kind || 'mysql') < 0) errors.push('Kind must be mysql or sqlite');
  if (b.tables !== undefined && (!Array.isArray(b.tables) || b.tables.some((t) => !IDENT_RE.test(t)))) errors.push('Tables must be a list of table names');
  if (b.kind === 'sqlite') { const bad = sqlite.checkPath(b.database); if (bad) errors.push(bad); return errors; }
  if (!/^[A-Za-z0-9.-]{1,191}$/.test(b.host || '')) errors.push('Host must be a host name or an IP address');
  if (!(Number(b.port) >= 1 && Number(b.port) <= 65535)) errors.push('Port must be 1 .. 65535');
  if (!IDENT_RE.test(b.database || '')) errors.push('Database must be a database name');
  if (!/^[^\s'"]{1,64}$/.test(b.username || '')) errors.push('User name is required');
  return errors;
}

// ---- connections ----
const pools = new Map(); // code -> { pool, row }
const sources = new Map(); // code -> { at, row }: the source rows, read again after a minute or a change
function closePool(code) {
  const p = pools.get(code);
  if (p) { pools.delete(code); p.pool.end().catch(() => {}); }
  schemaCache.delete(code);
  sources.delete(code);
  sqlite.close(code);
}
function connOptions(r, password) {
  return { host: r.host, port: Number(r.port), database: r.database_name, user: r.username, password, connectTimeout: 5000, dateStrings: true,
    supportBigNumbers: true, bigNumberStrings: false, multipleStatements: false, charset: 'utf8mb4' };
}
async function load(code) {
  const r = await db.one('SELECT * FROM external_sources WHERE code = ?', [String(code || '')]);
  if (!r) throw err(404, 'External source ' + code + ' not found');
  if (!r.is_enabled) throw err(409, 'External source ' + code + ' is disabled');
  return r;
}
async function pool(code) {
  const p = pools.get(code);
  if (p) return p.pool;
  const r = await load(code);
  const created = mysql.createPool(Object.assign(connOptions(r, open(r.password_enc)), { connectionLimit: 3, waitForConnections: true, queueLimit: 50 }));
  pools.set(code, { pool: created });
  return created;
}
async function source(code) {
  const hit = sources.get(code);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.row;
  const r = await load(code);
  sources.set(code, { at: Date.now(), row: r });
  return r;
}
async function run(code, sql, params) {
  const s = await source(code);
  if (s.kind === 'sqlite') return sqlite.run(code, s.database_name, sql, params);
  const p = await pool(code);
  let c;
  try {
    c = await p.getConnection();
    // Read-only for every statement of this connection (MySQL 5.6.5+ / MariaDB 10.0+).
    await c.query('SET SESSION TRANSACTION READ ONLY');
    const [rows] = await c.query({ sql, values: params, timeout: 30000 });
    return rows;
  } catch (e) {
    if (e.status) throw e;
    throw err(502, 'External source ' + code + ': ' + e.message);
  } finally { if (c) c.release(); }
}

// Tables and columns of a source (cached for a minute), limited to the allowed tables.
const schemaCache = new Map();
async function schema(code, fresh) {
  const hit = schemaCache.get(code);
  if (hit && !fresh && Date.now() - hit.at < CACHE_MS) return hit.tables;
  const r = await load(code);
  const allowed = db.parse(r.tables_allowed, []);
  if (r.kind === 'sqlite') {
    const st = await sqlite.schema(code, r.database_name, allowed);
    schemaCache.set(code, { at: Date.now(), tables: st });
    return st;
  }
  const cols = await run(code, `SELECT c.TABLE_NAME AS t, c.COLUMN_NAME AS name, c.DATA_TYPE AS type, c.COLUMN_TYPE AS columnType, c.IS_NULLABLE AS nullable,
    c.COLUMN_KEY AS ckey, c.COLUMN_COMMENT AS label, tb.TABLE_TYPE AS tt FROM information_schema.COLUMNS c JOIN information_schema.TABLES tb
    ON tb.TABLE_SCHEMA = c.TABLE_SCHEMA AND tb.TABLE_NAME = c.TABLE_NAME WHERE c.TABLE_SCHEMA = DATABASE() ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION`, []);
  const tables = new Map();
  cols.forEach((c) => {
    if (allowed.length && allowed.indexOf(c.t) < 0) return;
    if (!IDENT_RE.test(c.t) || !IDENT_RE.test(c.name)) return; // names Eagle cannot quote safely are left out
    let t = tables.get(c.t);
    if (!t) { t = { name: 'ext:' + code + '.' + c.t, table: c.t, view: c.tt === 'VIEW', external: code, columns: [], primaryKey: [], foreignKeys: [], indexes: [] }; tables.set(c.t, t); }
    t.columns.push({ name: c.name, type: c.type, columnType: c.columnType, nullable: c.nullable === 'YES', primary: c.ckey === 'PRI', unique: c.ckey === 'UNI', autoIncrement: false, default: null, label: c.label || '', extra: '' });
    if (c.ckey === 'PRI') t.primaryKey.push(c.name);
  });
  schemaCache.set(code, { at: Date.now(), tables });
  return tables;
}

function parse(name) { const m = EXT_RE.exec(String(name || '')); return m ? { code: m[1], table: m[2] } : null; }
function isExternal(name) { return /^ext:/.test(String(name || '')); }

// The same description appdata.describe gives for a BizDB table.
async function describe(name) {
  const p = parse(name);
  if (!p) throw err(400, 'External tables are named ext:<source>.<table>');
  const t = (await schema(p.code)).get(p.table);
  if (!t) throw err(404, 'Table ' + p.table + ' is not available in external source ' + p.code);
  return t;
}

// Tries a connection (saved source, or the values of a form) -> { ok, version, tables: [name] }
async function test(spec) {
  if (spec.kind === 'sqlite') {
    const bad = sqlite.checkPath(spec.database);
    return bad ? { ok: false, error: bad } : sqlite.test(spec.database);
  }
  let c;
  try {
    c = await mysql.createConnection(connOptions({ host: spec.host, port: spec.port, database_name: spec.database, username: spec.username }, spec.password || ''));
    const [[v]] = await c.query('SELECT VERSION() AS v');
    const [ts] = await c.query('SELECT TABLE_NAME AS t, TABLE_TYPE AS k, TABLE_ROWS AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME');
    return { ok: true, version: v.v, tables: ts.map((t) => ({ name: t.t, view: t.k === 'VIEW', rows: t.n === null ? null : Number(t.n) })) };
  } catch (e) {
    return { ok: false, error: e.message };
  } finally { if (c) c.end().catch(() => {}); }
}

// ---- administration ----
async function list() { return (await db.query('SELECT * FROM external_sources ORDER BY code')).map(present); }
async function get(code) { const r = await db.one('SELECT * FROM external_sources WHERE code = ?', [code]); if (!r) throw err(404, 'External source ' + code + ' not found'); return r; }
async function create(b, user) {
  const errors = validate(b, true);
  if (errors.length) throw err(400, 'The external source is not valid', errors);
  const lite = b.kind === 'sqlite';
  try {
    await db.query('INSERT INTO external_sources (code, name, kind, host, port, database_name, username, password_enc, tables_allowed, is_enabled, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [b.code, String(b.name).trim().slice(0, 191), lite ? 'sqlite' : 'mysql', lite ? '' : b.host, lite ? 0 : Number(b.port), b.database, lite ? '' : b.username, lite ? null : seal(b.password),
        JSON.stringify(b.tables || []), b.enabled === false ? 0 : 1, user, user]);
  } catch (e) { if (e.code === 'ER_DUP_ENTRY') throw err(409, 'An external source with code ' + b.code + ' already exists'); throw e; }
  return present(await get(b.code));
}
// password: undefined keeps the stored one, '' removes it.
async function update(code, b, user) {
  const r = await get(code);
  const merged = Object.assign({ name: r.name, host: r.host, port: r.port, database: r.database_name, username: r.username, tables: db.parse(r.tables_allowed, []), enabled: !!r.is_enabled }, b, { kind: r.kind });
  const errors = validate(merged, false);
  if (errors.length) throw err(400, 'The external source is not valid', errors);
  await db.query('UPDATE external_sources SET name = ?, host = ?, port = ?, database_name = ?, username = ?, password_enc = ?, tables_allowed = ?, is_enabled = ?, updated_by = ? WHERE id = ?',
    r.kind === 'sqlite' ? [String(merged.name).trim().slice(0, 191), '', 0, merged.database, '', null, JSON.stringify(merged.tables || []), merged.enabled ? 1 : 0, user, r.id] :
    [String(merged.name).trim().slice(0, 191), merged.host, Number(merged.port), merged.database, merged.username, b.password === undefined ? r.password_enc : seal(b.password),
      JSON.stringify(merged.tables || []), merged.enabled ? 1 : 0, user, r.id]);
  closePool(code);
  return present(await get(code));
}
async function remove(code) { const r = await get(code); await db.query('DELETE FROM external_sources WHERE id = ?', [r.id]); closePool(code); }
async function testSaved(code, b) {
  const r = await get(code);
  return test({ kind: r.kind, host: r.host, port: r.port, database: r.database_name, username: r.username, password: b && b.password !== undefined ? b.password : open(r.password_enc) });
}

module.exports = { parse, isExternal, describe, run, schema, test, testSaved, list, get, create, update, remove, present, closePool, seal, open };
