'use strict';
// SQLite files as external sources: the local databases machines, HMIs, test benches and older programs of the site
// keep (.db, .sqlite, .sqlite3, .db3). Eagle Engine reads the file into memory with sql.js (SQLite compiled to
// WebAssembly, no native module, works offline) and answers queries from that copy, so the file is never written and
// never locked; a changed file (time or size) is read again. Only SELECT statements are run.
const fs = require('fs');
const path = require('path');

const FILE_RE = /\.(db|sqlite|sqlite3|db3)$/i;
const HEADER = 'SQLite format 3\u0000';
const MAX_BYTES = 256 * 1024 * 1024;
const IDENT_RE = /^[A-Za-z0-9_$]{1,64}$/;

function err(status, message) { return Object.assign(new Error(message), { status }); }

let engine = null;
function sqljs() {
  if (!engine) engine = require('sql.js')();
  return engine;
}

function checkPath(file) {
  const f = String(file || '');
  if (!f || f.length > 1024 || !path.isAbsolute(f)) return 'File must be the full path of a SQLite file, e.g. D:\\data\\machine.db';
  if (!FILE_RE.test(f)) return 'File must end with .db, .sqlite, .sqlite3 or .db3';
  return null;
}

const open = new Map(); // code (or '' for a try) -> { file, mtimeMs, size, db }
function close(code) { const o = open.get(code); if (o) { open.delete(code); try { o.db.close(); } catch (e) { /* closed */ } } }

async function database(code, file) {
  const bad = checkPath(file);
  if (bad) throw err(400, bad);
  let st;
  try { st = fs.statSync(file); } catch (e) { throw err(502, 'SQLite file ' + file + ' cannot be read: ' + (e.code === 'ENOENT' ? 'it does not exist' : e.message)); }
  if (!st.isFile()) throw err(502, 'SQLite file ' + file + ' is not a file');
  if (st.size > MAX_BYTES) throw err(413, 'SQLite file ' + file + ' is larger than ' + (MAX_BYTES / 1048576) + ' MB');
  const o = open.get(code);
  if (o && o.file === file && o.mtimeMs === st.mtimeMs && o.size === st.size) return o.db;
  const bytes = fs.readFileSync(file);
  if (bytes.length < 100 || bytes.slice(0, 16).toString('latin1') !== HEADER) throw err(502, 'File ' + file + ' is not a SQLite 3 database');
  const SQL = await sqljs();
  let d;
  try { d = new SQL.Database(new Uint8Array(bytes)); d.exec('SELECT count(*) FROM sqlite_master'); }
  catch (e) { throw err(502, 'SQLite file ' + file + ': ' + e.message); }
  close(code);
  open.set(code, { file, mtimeMs: st.mtimeMs, size: st.size, db: d });
  return d;
}

// The query form of appdata (MySQL style): `quoted` names and ? values work in SQLite too; a list value of IN (?) is
// expanded to (?, ?, ...) as mysql2 does.
function expand(sql, params) {
  const out = [];
  let i = 0;
  const text = sql.replace(/\?/g, () => {
    const v = params[i++];
    if (Array.isArray(v)) { v.forEach((x) => out.push(norm(x))); return v.map(() => '?').join(', '); }
    out.push(norm(v)); return '?';
  });
  return { text, values: out };
}
function norm(v) {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof Date) return v.toISOString();
  return v;
}

async function run(code, file, sql, params) {
  if (!/^\s*SELECT\b/i.test(sql)) throw err(400, 'Only reading (SELECT) is allowed on an external source');
  const d = await database(code, file);
  const q = expand(sql, params || []);
  let st;
  try {
    st = d.prepare(q.text);
    st.bind(q.values);
    const rows = [];
    while (st.step()) rows.push(st.getAsObject());
    return rows;
  } catch (e) {
    throw err(502, 'External source ' + code + ': ' + e.message);
  } finally { if (st) st.free(); }
}

function baseType(t) {
  const m = /^\s*([A-Za-z]+)/.exec(String(t || ''));
  return m ? m[1].toLowerCase() : 'text';
}

// Tables and views with their columns, in the shape external.schema gives for MySQL.
async function schema(code, file, allowed) {
  const d = await database(code, file);
  const list = d.exec("SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name");
  const tables = new Map();
  for (const [name, type] of (list[0] ? list[0].values : [])) {
    if (!IDENT_RE.test(name) || (allowed.length && allowed.indexOf(name) < 0)) continue;
    const info = d.exec('PRAGMA table_info(`' + name + '`)');
    const t = { name: 'ext:' + code + '.' + name, table: name, view: type === 'view', external: code, columns: [], primaryKey: [], foreignKeys: [], indexes: [] };
    for (const [, col, ctype, notnull, , pk] of (info[0] ? info[0].values : [])) {
      if (!IDENT_RE.test(col)) continue;
      t.columns.push({ name: col, type: baseType(ctype), columnType: String(ctype || '').toLowerCase(), nullable: !notnull && !pk, primary: pk > 0, unique: false, autoIncrement: false, default: null, label: '', extra: '' });
      if (pk > 0) t.primaryKey.push(col);
    }
    tables.set(name, t);
  }
  return tables;
}

// Tries a file -> { ok, version, tables: [{ name, view, rows }] }; nothing is kept open.
async function test(file) {
  try {
    const d = await database('\u0000try', file);
    const v = d.exec('SELECT sqlite_version()')[0].values[0][0];
    const list = d.exec("SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name");
    const tables = (list[0] ? list[0].values : []).map(([name, type]) => {
      let rows = null;
      if (type === 'table' && IDENT_RE.test(name)) { try { rows = d.exec('SELECT count(*) FROM `' + name + '`')[0].values[0][0]; } catch (e) { rows = null; } }
      return { name, view: type === 'view', rows };
    });
    return { ok: true, version: 'SQLite ' + v, tables };
  } catch (e) {
    return { ok: false, error: e.message };
  } finally { close('\u0000try'); }
}

module.exports = { checkPath, run, schema, test, close, expand };
