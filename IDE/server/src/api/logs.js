'use strict';
// Logs & Audit: system logs, execution logs, audit trail, error logs; export, archive and clear.
// The audit trail itself can never be cleared through the API.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const express = require('express');
const db = require('../core/db');
const config = require('../core/config');
const paths = require('../core/paths');
const logger = require('../core/logger');
const auth = require('../security/auth');
const audit = require('../security/audit');
const { wrap, badRequest } = require('../core/errors');

const r = express.Router();
const P = auth.requirePerm;
const LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'];

function range(q) {
  const now = new Date();
  let from = null; let to = null;
  switch (q.range) {
    case 'hour': from = new Date(now - 3600e3); break;
    case 'today': { const d = new Date(); d.setHours(0, 0, 0, 0); from = d; break; }
    case '24h': from = new Date(now - 86400e3); break;
    case '7d': from = new Date(now - 7 * 86400e3); break;
    case '30d': from = new Date(now - 30 * 86400e3); break;
    case 'custom': from = q.from ? new Date(q.from) : null; to = q.to ? new Date(q.to) : null; break;
    default: break;
  }
  if (from && isNaN(from)) from = null;
  if (to && isNaN(to)) to = null;
  return { from, to };
}

const page = (q) => db.page(q, 100, 1000);

async function querySystem(q, errorsOnly, noLimit) {
  const where = []; const args = [];
  const { from, to } = range(q);
  if (from) { where.push('created_at >= ?'); args.push(from); }
  if (to) { where.push('created_at <= ?'); args.push(to); }
  if (errorsOnly) where.push("level IN ('error','fatal')");
  else if (q.level && q.level !== 'all') { where.push('level = ?'); args.push(q.level); }
  if (q.module && q.module !== 'all') { where.push('module = ?'); args.push(q.module); }
  if (q.q) { where.push('message LIKE ?'); args.push('%' + q.q + '%'); }
  const w = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const { limit, offset } = page(q);
  const rows = await db.query('SELECT id, created_at AS ts, level, module, message, details FROM system_logs' + w + ' ORDER BY id DESC' + (noLimit ? ' LIMIT 100000' : ' LIMIT ? OFFSET ?'), noLimit ? args : args.concat([limit, offset]));
  const total = noLimit ? { n: rows.length } : await db.one('SELECT COUNT(*) AS n FROM system_logs' + w, args);
  return { items: rows, total: Number(total.n) };
}

async function queryExecution(q, noLimit) {
  const where = []; const args = [];
  const { from, to } = range(q);
  if (from) { where.push('l.created_at >= ?'); args.push(from); }
  if (to) { where.push('l.created_at <= ?'); args.push(to); }
  if (q.level && q.level !== 'all') { where.push('l.level = ?'); args.push(q.level); }
  if (q.module && q.module !== 'all') { where.push('e.domain = ?'); args.push(q.module); }
  if (q.q) { where.push('(l.message LIKE ? OR e.target_code LIKE ?)'); args.push('%' + q.q + '%', '%' + q.q + '%'); }
  const w = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const { limit, offset } = page(q);
  const rows = await db.query(`SELECT l.id, l.created_at AS ts, l.level, e.domain AS module, l.message, l.step, l.execution_id AS executionId, e.target_code AS target, e.exec_type AS type
    FROM execution_logs l JOIN executions e ON e.id = l.execution_id` + w + ' ORDER BY l.id DESC' + (noLimit ? ' LIMIT 100000' : ' LIMIT ? OFFSET ?'), noLimit ? args : args.concat([limit, offset]));
  const total = noLimit ? { n: rows.length } : await db.one('SELECT COUNT(*) AS n FROM execution_logs l JOIN executions e ON e.id = l.execution_id' + w, args);
  return { items: rows, total: Number(total.n) };
}

async function queryAudit(q, noLimit) {
  const where = []; const args = [];
  const { from, to } = range(q);
  if (from) { where.push('created_at >= ?'); args.push(from); }
  if (to) { where.push('created_at <= ?'); args.push(to); }
  if (q.category && q.category !== 'all') { where.push('category = ?'); args.push(q.category); }
  if (q.outcome && q.outcome !== 'all') { where.push('outcome = ?'); args.push(q.outcome); }
  if (q.user && q.user !== 'all') { where.push('username = ?'); args.push(String(q.user)); }
  if (q.resourceType && q.resourceType !== 'all') { where.push('resource_type = ?'); args.push(String(q.resourceType)); }
  if (q.resourceId) { where.push('resource_id = ?'); args.push(String(q.resourceId)); }
  if (q.q) { where.push('(action LIKE ? OR username LIKE ? OR resource_id LIKE ? OR details LIKE ?)'); const s = '%' + q.q + '%'; args.push(s, s, s, s); }
  const w = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const { limit, offset } = page(q);
  const rows = await db.query('SELECT id, created_at AS ts, username, ip, action, category, resource_type AS resourceType, resource_id AS resourceId, outcome, details FROM audit_log' + w + ' ORDER BY id DESC' + (noLimit ? ' LIMIT 100000' : ' LIMIT ? OFFSET ?'), noLimit ? args : args.concat([limit, offset]));
  const total = noLimit ? { n: rows.length } : await db.one('SELECT COUNT(*) AS n FROM audit_log' + w, args);
  return { items: rows, total: Number(total.n) };
}

r.get('/logs/system', P('logs.view'), wrap(async (req, res) => res.json(await querySystem(req.query, false))));
r.get('/logs/errors', P('logs.view'), wrap(async (req, res) => res.json(await querySystem(req.query, true))));
r.get('/logs/execution', P('logs.view'), wrap(async (req, res) => res.json(await queryExecution(req.query))));
r.get('/logs/audit', P('audit.view'), wrap(async (req, res) => res.json(await queryAudit(req.query))));

r.get('/logs/modules', P('logs.view'), wrap(async (req, res) => {
  const rows = await db.query('SELECT DISTINCT module FROM system_logs ORDER BY module LIMIT 200');
  res.json({ items: rows.map((x) => x.module) });
}));

r.get('/logs/summary', P('logs.view'), wrap(async (req, res) => {
  const a = await db.one(`SELECT
      SUM(action = 'auth.login' AND outcome = 'success') AS logins,
      COUNT(*) AS operations,
      SUM(category = 'change') AS changes,
      SUM(category = 'violation' OR outcome IN ('denied','failure')) AS violations
    FROM audit_log WHERE created_at >= UTC_DATE()`);
  const l = await db.query('SELECT level, COUNT(*) AS n FROM system_logs WHERE created_at >= UTC_DATE() GROUP BY level');
  res.json({
    logins: Number(a.logins || 0), operations: Number(a.operations || 0), changes: Number(a.changes || 0), violations: Number(a.violations || 0),
    levelsToday: l.reduce((o, x) => { o[x.level] = Number(x.n); return o; }, {}),
    retentionDays: config.get().logging.retentionDays, logLevel: config.get().general.logLevel
  });
}));

function csvCell(v) {
  if (v === null || v === undefined) return '';
  const s = v instanceof Date ? v.toISOString() : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

r.get('/logs/export', P('logs.view'), wrap(async (req, res) => {
  const kind = req.query.kind || 'system';
  if (kind === 'audit' && !auth.can(req.user, 'audit.view')) throw badRequest('Audit export requires audit.view');
  const data = kind === 'audit' ? await queryAudit(req.query, true) : kind === 'execution' ? await queryExecution(req.query, true) : await querySystem(req.query, kind === 'errors', true);
  const cols = data.items.length ? Object.keys(data.items[0]) : ['ts', 'level', 'module', 'message'];
  const csv = '﻿' + cols.join(',') + '\r\n' + data.items.map((row) => cols.map((c) => csvCell(row[c])).join(',')).join('\r\n');
  await audit.record(req, 'logs.export', { details: { kind, rows: data.items.length } });
  res.setHeader('Content-Disposition', 'attachment; filename="eagle-' + kind + '-logs-' + new Date().toISOString().slice(0, 10) + '.csv"');
  res.type('text/csv').send(csv);
}));

// Archive: move system logs older than N days into a gzip file under the logs folder, then delete them.
async function archive(days, username) {
  const cutoff = new Date(Date.now() - days * 86400e3);
  const rows = await db.query('SELECT id, created_at, level, module, message, details FROM system_logs WHERE created_at < ? ORDER BY id LIMIT 500000', [cutoff]);
  if (!rows.length) return { archived: 0, file: null };
  const dir = paths.ensureDir(path.join(paths.resolve(config.get().paths.logs), 'archive'));
  const file = path.join(dir, 'system-logs-before-' + cutoff.toISOString().slice(0, 10) + '-' + Date.now() + '.jsonl.gz');
  fs.writeFileSync(file, zlib.gzipSync(rows.map((x) => JSON.stringify(x)).join('\n')));
  await db.query('DELETE FROM system_logs WHERE id <= ? AND created_at < ?', [rows[rows.length - 1].id, cutoff]);
  logger.child('Logs').info('Archived ' + rows.length + ' log record(s) to ' + path.basename(file) + (username ? ' by ' + username : ''));
  return { archived: rows.length, file: path.basename(file) };
}

r.post('/logs/archive', P('logs.manage'), wrap(async (req, res) => {
  const days = Math.max(0, Math.min(Number((req.body || {}).olderThanDays) || 7, 3650));
  const out = await archive(days, req.user.username);
  await audit.change(req, 'logs.archive', { details: Object.assign({ olderThanDays: days }, out) });
  res.json(out);
}));

r.get('/logs/archives', P('logs.view'), wrap(async (req, res) => {
  const dir = path.join(paths.resolve(config.get().paths.logs), 'archive');
  const items = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /\.jsonl\.gz$/.test(f)).map((f) => ({ file: f, size: fs.statSync(path.join(dir, f)).size, createdAt: fs.statSync(path.join(dir, f)).mtime })) : [];
  res.json({ items: items.sort((a, b) => b.createdAt - a.createdAt) });
}));

r.post('/logs/clear', P('logs.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  if (b.confirm !== 'CLEAR') throw badRequest('Send confirm: "CLEAR" to clear logs');
  const target = b.kind === 'execution' ? 'execution' : 'system';
  let n;
  if (target === 'execution') n = (await db.query("DELETE l FROM execution_logs l JOIN executions e ON e.id = l.execution_id WHERE e.status IN ('completed','failed','cancelled')")).affectedRows;
  else n = (await db.query('DELETE FROM system_logs')).affectedRows;
  await audit.change(req, 'logs.clear', { details: { kind: target, deleted: n } });
  logger.child('Logs').warn('Cleared ' + n + ' ' + target + ' log record(s) by ' + req.user.username);
  res.json({ deleted: n });
}));

r.get('/logs/settings', P('logs.view'), (req, res) => res.json({ logLevel: config.get().general.logLevel, retentionDays: config.get().logging.retentionDays, levels: LEVELS }));

r.put('/logs/settings', P('settings.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const c = config.get();
  const out = config.update({ general: Object.assign({}, c.general, { logLevel: b.logLevel || c.general.logLevel }), logging: { retentionDays: Number(b.retentionDays) || c.logging.retentionDays } });
  await audit.change(req, 'logs.settings', { details: b });
  res.json({ logLevel: out.config.general.logLevel, retentionDays: out.config.logging.retentionDays });
}));

module.exports = r;
module.exports.archive = archive;
