'use strict';
// BizDB backups with mysqldump (consistent InnoDB snapshot via --single-transaction), gzip-compressed and checksummed.
// The password is passed through a temporary defaults file readable only by this user, never on the command line.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const readline = require('readline');
const { spawn } = require('child_process');
const db = require('./db');
const config = require('./config');
const paths = require('./paths');
const log = require('./logger').child('Backup');

let running = false;

function mysqldumpPath() {
  const bundled = path.join(paths.MYSQL_HOME, 'bin', process.platform === 'win32' ? 'mysqldump.exe' : 'mysqldump');
  return fs.existsSync(bundled) ? bundled : 'mysqldump';
}

function mysqlPath() {
  const bundled = path.join(paths.MYSQL_HOME, 'bin', process.platform === 'win32' ? 'mysql.exe' : 'mysql');
  return fs.existsSync(bundled) ? bundled : 'mysql';
}

function writeOptFile(tag) {
  const cfg = config.get().database;
  const optFile = path.join(paths.CONFIG_DIR, '.' + tag + '-' + process.pid + '.cnf');
  fs.writeFileSync(optFile, '[client]\nuser=' + cfg.user + '\npassword="' + config.loadSecrets().dbPassword + '"\nhost=' + cfg.host + '\nport=' + cfg.port + '\n');
  config.restrictFileAccess(optFile);
  return optFile;
}

function backupDir() { return paths.ensureDir(paths.resolve(config.get().paths.backups)); }

async function create(triggerType, username, opts) {
  if (running) throw Object.assign(new Error('A backup is already running'), { status: 409 });
  running = true;
  const cfg = config.get().database;
  const secrets = config.loadSecrets();
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  // A backup never replaces an existing file: two backups in the same second (e.g. the safety backup a restore makes
  // right after the backup being restored) get distinct names, so the file being restored cannot be overwritten.
  const base = cfg.database + '-' + stamp + (triggerType === 'pre-restore' ? '-pre-restore' : '');
  let fileName = base + '.sql.gz';
  for (let n = 2; fs.existsSync(path.join(backupDir(), fileName)) || (await db.one('SELECT id FROM backups WHERE file_name = ?', [fileName])); n++) fileName = base + '-' + n + '.sql.gz';
  const file = path.join(backupDir(), fileName);
  const res = await db.query("INSERT INTO backups (file_name, status, trigger_type, created_by) VALUES (?, 'running', ?, ?)", [fileName, triggerType, username || null]);
  const id = res.insertId;
  const optFile = path.join(paths.CONFIG_DIR, '.dump-' + process.pid + '.cnf');
  try {
    fs.writeFileSync(optFile, '[client]\nuser=' + cfg.user + '\npassword="' + secrets.dbPassword + '"\nhost=' + cfg.host + '\nport=' + cfg.port + '\n');
    config.restrictFileAccess(optFile);
    const hash = crypto.createHash('sha256');
    const p = spawn(mysqldumpPath(), ['--defaults-extra-file=' + optFile, '--single-transaction', '--routines', '--events', '--triggers',
      '--hex-blob', '--default-character-set=utf8mb4', '--databases', cfg.database], { windowsHide: true });
    const gz = zlib.createGzip();
    const out = fs.createWriteStream(file);
    let err = '';
    p.stderr.on('data', (d) => { err += d.toString(); });
    p.stdout.pipe(gz);
    gz.on('data', (chunk) => hash.update(chunk));
    gz.pipe(out);
    await Promise.all([
      new Promise((resolve, reject) => {
        p.on('error', reject);
        p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim() || 'mysqldump exited with ' + code))));
      }),
      new Promise((resolve, reject) => { out.on('finish', resolve); out.on('error', reject); })
    ]);
    const size = fs.statSync(file).size;
    await db.query("UPDATE backups SET status = 'completed', size_bytes = ?, sha256 = ?, finished_at = UTC_TIMESTAMP(3) WHERE id = ?", [size, hash.digest('hex'), id]);
    log.info('Backup ' + fileName + ' created (' + Math.round(size / 1024) + ' KB)');
    if (!(opts && opts.noPrune)) await prune();
    return db.one('SELECT * FROM backups WHERE id = ?', [id]);
  } catch (e) {
    try { fs.unlinkSync(file); } catch (ue) { /* ignore */ }
    await db.query("UPDATE backups SET status = 'failed', error = ?, finished_at = UTC_TIMESTAMP(3) WHERE id = ?", [e.message.slice(0, 2000), id]);
    log.error('Backup failed: ' + e.message);
    throw e;
  } finally {
    try { fs.unlinkSync(optFile); } catch (ue) { /* ignore */ }
    running = false;
  }
}

// Keep the newest N completed backups; older files are deleted.
async function prune() {
  const keep = config.get().backup.keep;
  const old = await db.query("SELECT id, file_name FROM backups WHERE status = 'completed' ORDER BY id DESC LIMIT 1000000 OFFSET ?", [keep]);
  for (const b of old) {
    try { fs.unlinkSync(path.join(backupDir(), b.file_name)); } catch (e) { /* already gone */ }
    await db.query("UPDATE backups SET status = 'pruned' WHERE id = ?", [b.id]);
  }
}

// Recomputes the SHA-256 of a backup file and compares it with the value recorded when it was made.
async function verify(fileName) {
  const p = filePath(fileName);
  const row = await db.one('SELECT * FROM backups WHERE file_name = ? ORDER BY id DESC LIMIT 1', [fileName]);
  if (!p || !row) return { ok: false, error: 'Backup file not found' };
  const actual = await new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(p).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
  return { ok: !!row.sha256 && actual === row.sha256, expected: row.sha256, actual, sizeBytes: fs.statSync(p).size };
}

// Highest schema_migrations version contained in a dump (null when the dump has none).
function dumpSchemaVersion(file) {
  return new Promise((resolve, reject) => {
    let max = null;
    const rl = readline.createInterface({ input: fs.createReadStream(file).pipe(zlib.createGunzip()), crlfDelay: Infinity });
    rl.on('line', (line) => {
      if (line.indexOf('INSERT INTO `schema_migrations`') !== 0) return;
      const re = /\((\d+),'/g; let m;
      while ((m = re.exec(line))) max = Math.max(max || 0, Number(m[1]));
    });
    rl.on('close', () => resolve(max));
    rl.on('error', reject);
  });
}

async function snapshot(sql, args) { return db.query(sql, args || []); }
// replace: overwrite rows the dump also holds (a backup row is still 'running' inside its own dump).
async function reinsert(table, rows, replace) {
  for (let i = 0; i < rows.length; i += 500) {
    const part = rows.slice(i, i + 500);
    const cols = Object.keys(part[0]);
    await db.query((replace ? 'REPLACE' : 'INSERT IGNORE') + ' INTO `' + table + '` (' + cols.map((c) => '`' + c + '`').join(', ') + ') VALUES ?', [part.map((r) => cols.map((c) => r[c]))]);
  }
}

// Restores BizDB from a completed backup. Before anything is replaced a safety backup of the current state is taken.
// The audit trail, the backup list and the sign-in sessions are kept as they are now: audit records and backups made
// after the chosen backup are written back, and sessions are exactly those that exist before the restore.
async function restore(fileName, username) {
  if (running) throw Object.assign(new Error('A backup or restore is already running'), { status: 409 });
  const p = filePath(fileName);
  const row = await db.one("SELECT * FROM backups WHERE file_name = ? AND status = 'completed' ORDER BY id DESC LIMIT 1", [fileName]);
  if (!p || !row) throw Object.assign(new Error('Backup ' + fileName + ' is not available'), { status: 404 });
  const v = await verify(fileName);
  if (!v.ok) throw Object.assign(new Error('Checksum mismatch: the backup file was changed or damaged'), { status: 409 });
  const dumpVersion = await dumpSchemaVersion(p);
  const current = Number((await db.one('SELECT MAX(version) AS v FROM schema_migrations')).v);
  if (dumpVersion !== current) throw Object.assign(new Error('The backup has schema version ' + dumpVersion + ' but BizDB is at version ' + current + '; only backups of the same version can be restored'), { status: 409 });

  const safety = await create('pre-restore', username, { noPrune: true }); // pruning could delete the file being restored
  running = true;
  const since = new Date(new Date(row.started_at).getTime() - 60000);
  const keepAudit = await snapshot('SELECT * FROM audit_log WHERE created_at >= ?', [since]);
  const keepBackups = await snapshot('SELECT * FROM backups WHERE started_at >= ?', [since]);
  const keepSessions = await snapshot('SELECT * FROM sessions');
  const optFile = writeOptFile('restore');
  const t = Date.now();
  try {
    await new Promise((resolve, reject) => {
      const proc = spawn(mysqlPath(), ['--defaults-extra-file=' + optFile, '--default-character-set=utf8mb4'], { windowsHide: true });
      let err = '';
      proc.stderr.on('data', (d) => { err += d.toString(); });
      proc.on('error', reject);
      proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim() || 'mysql exited with ' + code))));
      const src = fs.createReadStream(p).pipe(zlib.createGunzip());
      src.on('error', reject);
      src.pipe(proc.stdin);
    });
    await db.query('DELETE FROM sessions');
    if (keepSessions.length) await reinsert('sessions', keepSessions);
    if (keepAudit.length) await reinsert('audit_log', keepAudit);
    if (keepBackups.length) await reinsert('backups', keepBackups, true);
    log.warn('BizDB restored from ' + fileName + ' by ' + (username || 'system') + ' in ' + (Date.now() - t) + ' ms (safety backup ' + safety.file_name + ')');
    return { restoredFrom: fileName, safetyBackup: safety.file_name, durationMs: Date.now() - t, keptAuditRecords: keepAudit.length };
  } catch (e) {
    log.error('Restore from ' + fileName + ' failed: ' + e.message + '. The safety backup ' + safety.file_name + ' holds the state before the restore.');
    throw Object.assign(new Error('Restore failed: ' + e.message + '. Safety backup: ' + safety.file_name), { status: 500, expose: true });
  } finally {
    try { fs.unlinkSync(optFile); } catch (ue) { /* ignore */ }
    running = false;
  }
}

function filePath(fileName) {
  if (!/^[A-Za-z0-9_.-]+\.sql\.gz$/.test(fileName)) return null;
  const p = path.join(backupDir(), fileName);
  return fs.existsSync(p) ? p : null;
}

module.exports = { create, prune, filePath, verify, restore, dumpSchemaVersion, isRunning: () => running };
