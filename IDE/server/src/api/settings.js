'use strict';
// Server Settings: configuration sections, runtime environment, database test, backups,
// configuration export/import and Windows auto start.
const fs = require('fs');
const path = require('path');
const express = require('express');
const mysql = require('mysql2/promise');
const { execFile } = require('child_process');
const db = require('../core/db');
const config = require('../core/config');
const paths = require('../core/paths');
const backup = require('../core/backup');
const runtimeEnv = require('../core/runtime-env');
const netutil = require('../core/netutil');
const auth = require('../security/auth');
const audit = require('../security/audit');
const { wrap, badRequest, HttpError } = require('../core/errors');

const r = express.Router();
const P = auth.requirePerm;
const TASK_NAME = 'Eagle IIMS Eagle Engine';

r.get('/settings', P('settings.view'), wrap(async (req, res) => {
  const c = config.get();
  const resolved = {};
  Object.keys(c.paths).forEach((k) => { resolved[k] = paths.resolve(c.paths[k]); });
  res.json({ config: c, resolvedPaths: resolved, root: paths.ROOT, lanAddresses: netutil.lanAddresses(), timeZones: timeZones() });
}));

r.put('/settings', P('settings.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const before = config.get();
  const out = config.update(b);
  if (before.options.autoStart !== out.config.options.autoStart) {
    try { await setAutoStart(out.config.options.autoStart); }
    catch (e) { config.update({ options: Object.assign({}, out.config.options, { autoStart: before.options.autoStart }) }); throw new HttpError(500, 'Could not change auto start: ' + e.message); }
  }
  await audit.change(req, 'settings.update', { details: { sections: Object.keys(b) } });
  res.json({ config: config.get(), restartRequired: out.restartRequired });
}));

r.post('/settings/restore-defaults', P('settings.manage'), wrap(async (req, res) => {
  const before = config.get();
  const out = config.restoreDefaults();
  if (before.options.autoStart && !out.config.options.autoStart) { try { await setAutoStart(false); } catch (e) { /* reported by next status read */ } }
  await audit.change(req, 'settings.restore-defaults');
  res.json({ config: out.config, restartRequired: out.restartRequired });
}));

r.get('/settings/runtime', P('settings.view'), wrap(async (req, res) => res.json(await runtimeEnv.detect(req.query.refresh === '1'))));

r.get('/settings/export', P('settings.view'), wrap(async (req, res) => {
  await audit.record(req, 'settings.export');
  res.setHeader('Content-Disposition', 'attachment; filename="eagle-engine-config-' + config.get().general.serverId + '.json"');
  res.type('application/json').send(JSON.stringify({ format: 'eagle-engine-config', version: 1, exportedAt: new Date().toISOString(), config: config.get() }, null, 2));
}));

r.post('/settings/import', P('settings.manage'), wrap(async (req, res) => {
  let doc;
  try { doc = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; } catch (e) { throw badRequest('File is not valid JSON'); }
  // Exports of earlier versions carry the engine's former format name: any "eagle…-config" format is read.
  if (!doc || !/^eagle[a-z-]*-config$/.test(String(doc.format)) || !doc.config) throw badRequest('Not an Eagle Engine configuration export');
  const keep = config.get();
  const incoming = doc.config;
  // Database location and server identity are machine-specific and are not imported.
  delete incoming.database;
  if (incoming.general) incoming.general.serverId = keep.general.serverId;
  const out = config.update(incoming);
  await audit.change(req, 'settings.import', { details: { from: doc.exportedAt } });
  res.json({ config: out.config, restartRequired: out.restartRequired });
}));

// Test a database connection with the stored application credentials (password never leaves the server).
r.post('/settings/database/test', P('settings.manage'), wrap(async (req, res) => {
  const b = Object.assign({}, config.get().database, req.body || {});
  const t = Date.now();
  let conn;
  try {
    conn = await mysql.createConnection({ host: b.host, port: Number(b.port), user: b.user, password: (config.loadSecrets() || {}).dbPassword, database: b.database, connectTimeout: 5000 });
    const [rows] = await conn.query('SELECT VERSION() AS v');
    res.json({ ok: true, version: rows[0].v, latencyMs: Date.now() - t });
  } catch (e) {
    res.json({ ok: false, error: e.message });
  } finally { if (conn) conn.end().catch(() => {}); }
}));

r.get('/settings/database/status', P('settings.view'), wrap(async (req, res) => res.json(await db.status())));

// ---- backups ----
function nextBackup() {
  const b = config.get().backup;
  if (!b.enabled) return null;
  try { return require('../ecu/cron').next(b.schedule).toISOString(); } catch (e) { return null; }
}

r.get('/backups', P('settings.view'), wrap(async (req, res) => {
  const rows = await db.query('SELECT * FROM backups ORDER BY id DESC LIMIT 100');
  const changed = (b) => { try { const c = JSON.parse(b.changed_tables || 'null'); return c ? { tables: c.dumped.length, dropped: c.dropped.length } : null; } catch (e) { return null; } };
  res.json({ items: rows.map((b) => ({ id: b.id, fileName: b.file_name, sizeBytes: Number(b.size_bytes), sha256: b.sha256, status: b.status, trigger: b.trigger_type, createdBy: b.created_by, error: b.error, startedAt: b.started_at, finishedAt: b.finished_at, available: !!backup.filePath(b.file_name),
    kind: b.kind || 'full', encrypted: !!b.encrypted, baseId: b.base_id || null, parentId: b.parent_id || null, changed: changed(b) })), running: backup.isRunning(), schedule: config.get().backup, nextRun: nextBackup(), directory: paths.resolve(config.get().paths.backups), disk: require('../core/metrics').current().diskInfo || null, encryption: backup.encryption() });
}));

// { kind: 'incremental' }: only the tables changed since the last backup (a full one when there is none to continue).
r.post('/backups', P('backup.manage'), wrap(async (req, res) => {
  const kind = (req.body || {}).kind === 'incremental' ? 'incremental' : 'full';
  const b = await backup.create('manual', req.user.username, { kind });
  if (b.unchanged) return res.json({ unchanged: true, parent: b.parent, message: 'Nothing changed since ' + b.parent + '; no incremental backup was needed' });
  await audit.record(req, 'backup.create', { resourceType: 'backup', resourceId: b.file_name, details: { kind: b.kind, encrypted: !!b.encrypted } });
  res.status(201).json({ id: b.id, fileName: b.file_name, sizeBytes: Number(b.size_bytes), sha256: b.sha256, status: b.status, kind: b.kind, encrypted: !!b.encrypted });
}));

// The backup passphrase: later backups are encrypted with a key from it, so they open on another computer with the same
// passphrase. Needs the user's own password; '' removes it (backups then use this installation's key).
r.put('/backups/passphrase', P('backup.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const u = await db.one('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);
  if (!(await require('../security/passwords').verify(String(b.password || ''), u.password_hash))) {
    await audit.violation(req, 'backup.passphrase', { details: 'Wrong current password' });
    throw new HttpError(400, 'Current password is incorrect');
  }
  const out = backup.setPassphrase(String(b.passphrase || ''));
  await audit.change(req, 'backup.passphrase', { resourceType: 'backup', resourceId: 'passphrase', details: { set: out.passphrase } });
  res.json(out);
}));

// Restores a backup (and those it builds on) into a scratch database and compares every table's checksum.
r.post('/backups/:file/test-restore', P('backup.manage'), wrap(async (req, res) => {
  const out = await backup.testRestore(req.params.file, req.user.username);
  await audit.record(req, 'backup.test_restore', { resourceType: 'backup', resourceId: req.params.file, outcome: out.ok ? 'success' : 'failure', details: { tables: out.checked, rows: out.rows, missing: out.missing.length, mismatched: out.mismatched.length } });
  res.json(out);
}));
// Puts back the settings saved with a backup (not database, paths, network).
r.post('/backups/:file/restore-settings', P('settings.manage'), wrap(async (req, res) => {
  const out = await backup.restoreSettings(req.params.file);
  await audit.change(req, 'backup.restore_settings', { resourceType: 'backup', resourceId: req.params.file, details: out });
  res.json(out);
}));
// Restores and test restores: who, when, which backups, the result.
r.get('/backup-recoveries', P('settings.view'), wrap(async (req, res) => { res.json({ items: await backup.recoveries(req.query.limit) }); }));

r.post('/backups/:file/verify', P('backup.manage'), wrap(async (req, res) => {
  const v = await backup.verify(req.params.file);
  await audit.record(req, 'backup.verify', { resourceType: 'backup', resourceId: req.params.file, outcome: v.ok ? 'success' : 'failure' });
  res.json(v);
}));

// Restore replaces BizDB with the backup (after a safety backup) and restarts Eagle Engine so every module reloads.
r.post('/backups/:file/restore', P('backup.restore'), wrap(async (req, res) => {
  const file = req.params.file;
  if ((req.body || {}).confirm !== file) throw badRequest('Type the backup file name to confirm the restore');
  const out = await backup.restore(file, req.user.username);
  await audit.change(req, 'backup.restore', { resourceType: 'backup', resourceId: file, details: out });
  let restarting = false;
  try { require('../core/runtime').requestRestart('BizDB restored by ' + req.user.username); restarting = true; } catch (e) { restarting = false; }
  res.json(Object.assign(out, { restarting, message: restarting ? 'Eagle Engine restarts to load the restored data' : 'Restart Eagle Engine to load the restored data' }));
}));

r.get('/backups/:file/download', P('backup.manage'), wrap(async (req, res) => {
  const p = backup.filePath(req.params.file);
  if (!p) throw new HttpError(404, 'Backup file not found');
  await audit.record(req, 'backup.download', { resourceType: 'backup', resourceId: req.params.file });
  res.download(p);
}));

// ---- Windows auto start (Task Scheduler, current user, at logon) ----
function schtasks(args) {
  return new Promise((resolve, reject) => execFile('schtasks.exe', args, { windowsHide: true, timeout: 15000 }, (e, out, err) => (e ? reject(new Error(String(err || e.message).trim())) : resolve(String(out)))));
}

async function setAutoStart(on) {
  if (process.platform !== 'win32') throw new Error('Auto start is only supported on Windows');
  if (on) {
    const cmd = '"' + process.execPath + '" "' + path.join(paths.ROOT, 'bin', 'eagle-engine.js') + '"';
    await schtasks(['/Create', '/F', '/SC', 'ONLOGON', '/RL', 'LIMITED', '/TN', TASK_NAME, '/TR', cmd]);
  } else {
    try { await schtasks(['/Delete', '/F', '/TN', TASK_NAME]); } catch (e) { if (!/cannot find|does not exist/i.test(e.message)) throw e; }
  }
}

r.get('/settings/autostart', P('settings.view'), wrap(async (req, res) => {
  if (process.platform !== 'win32') return res.json({ supported: false, registered: false });
  try { await schtasks(['/Query', '/TN', TASK_NAME]); res.json({ supported: true, registered: true, task: TASK_NAME }); }
  catch (e) { res.json({ supported: true, registered: false, task: TASK_NAME }); }
}));

// A list of common IANA time zones for the settings form.
function timeZones() {
  return ['UTC', 'Asia/Shanghai', 'Asia/Seoul', 'Asia/Tokyo', 'Asia/Pyongyang', 'Asia/Hong_Kong', 'Asia/Singapore', 'Asia/Kolkata', 'Asia/Dubai',
    'Europe/London', 'Europe/Berlin', 'Europe/Paris', 'Europe/Moscow', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles',
    'America/Sao_Paulo', 'Australia/Sydney', 'Africa/Cairo', 'Africa/Johannesburg'].concat([config.get().general.timeZone]).filter((v, i, a) => a.indexOf(v) === i);
}

module.exports = r;
module.exports.fs = fs;
