'use strict';
// BizDB access layer. All SQL goes through parameterized queries (mysql2 escaping of `?` values).
const mysql = require('mysql2/promise');
const log = require('./logger').child('Database');

let pool = null;
let info = { connected: false, version: null, host: null, port: null, database: null };

async function connect(cfg, password) {
  pool = mysql.createPool({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password,
    database: cfg.database,
    connectionLimit: cfg.poolSize,
    waitForConnections: true,
    queueLimit: 0,
    charset: 'utf8mb4_general_ci',
    timezone: 'Z',
    dateStrings: false,
    supportBigNumbers: true,
    decimalNumbers: true,
    connectTimeout: 10000,
    multipleStatements: false
  });
  pool.pool.on('connection', (c) => { c.query("SET time_zone = '+00:00'"); });
  const rows = await query('SELECT VERSION() AS v');
  info = { connected: true, version: rows[0].v, host: cfg.host, port: cfg.port, database: cfg.database };
  log.info('Connected to BizDB ' + cfg.database + ' on ' + cfg.host + ':' + cfg.port + ' (MySQL ' + info.version + ')');
  return info;
}

function getPool() {
  if (!pool) throw new Error('Database is not connected');
  return pool;
}

async function query(sql, params) {
  const [rows] = await getPool().query(sql, params || []);
  return rows;
}

async function one(sql, params) {
  const rows = await query(sql, params);
  return rows[0] || null;
}

// Runs fn(tx) inside a transaction; tx.query / tx.one mirror the pool helpers.
async function transaction(fn) {
  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();
    const tx = {
      query: async (sql, params) => { const [rows] = await conn.query(sql, params || []); return rows; },
      one: async (sql, params) => { const [rows] = await conn.query(sql, params || []); return rows[0] || null; }
    };
    const result = await fn(tx);
    await conn.commit();
    return result;
  } catch (e) {
    try { await conn.rollback(); } catch (re) { log.error('Rollback failed', re); }
    throw e;
  } finally {
    conn.release();
  }
}

async function ping() {
  const t = Date.now();
  try { await query('SELECT 1'); info.connected = true; return { ok: true, latencyMs: Date.now() - t }; }
  catch (e) { info.connected = false; return { ok: false, error: e.message }; }
}

async function status() {
  const p = await ping();
  if (!p.ok) return Object.assign({}, info, p);
  const rows = await query("SHOW GLOBAL STATUS WHERE Variable_name IN ('Uptime','Threads_connected','Threads_running','Questions','Slow_queries','Bytes_received','Bytes_sent','Aborted_connects','Innodb_buffer_pool_pages_total','Innodb_buffer_pool_pages_free')");
  const st = {}; rows.forEach((r) => { st[r.Variable_name] = Number(r.Value); });
  const size = await one('SELECT COALESCE(SUM(data_length + index_length),0) AS bytes, COUNT(*) AS tables FROM information_schema.tables WHERE table_schema = ?', [info.database]);
  return Object.assign({}, info, p, { status: st, sizeBytes: Number(size.bytes), tables: Number(size.tables), pool: { limit: getPool().pool.config.connectionLimit } });
}

async function close() {
  if (pool) { const p = pool; pool = null; info.connected = false; await p.end(); }
}

function json(v) { return v === undefined || v === null ? null : JSON.stringify(v); }
function parse(v, dflt) {
  if (v === null || v === undefined || v === '') return dflt === undefined ? null : dflt;
  try { return JSON.parse(v); } catch (e) { return dflt === undefined ? null : dflt; }
}

// limit/offset from a query string, clamped to 1..maxLimit (defaultLimit when absent or 0).
function page(q, defaultLimit, maxLimit) {
  return { limit: Math.max(1, Math.min(Number(q.limit) || defaultLimit, maxLimit)), offset: Math.max(0, Number(q.offset) || 0) };
}

module.exports = { page, connect, query, one, transaction, ping, status, close, getInfo: () => info, json, parse, isConnected: () => !!pool };
