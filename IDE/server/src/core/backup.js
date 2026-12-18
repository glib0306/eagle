'use strict';
// BizDB backups with mysqldump (consistent InnoDB snapshot via --single-transaction), gzip-compressed and checksummed.
// The password is passed through a temporary defaults file readable only by this user, never on the command line.
//
// Full and incremental backups (SRS BKR-001): a full backup holds every table; an incremental one only the tables whose
// MySQL table checksum changed since the previous backup of its chain (full -> incremental -> incremental ...), and the
// tables dropped since. Restoring an incremental backup restores its full backup, then each incremental one in order.
//
// Encryption (optional, backup.encrypt): AES-256-GCM over the compressed dump. The key is derived from a backup
// passphrase when the administrator set one (scrypt; the same passphrase opens the backups on another computer),
// otherwise from this installation's master key. File: "EAGLEBK1", mode ('P' passphrase / 'M' master key), salt (16),
// key check (8), IV (12), ciphertext, tag (16). The SHA-256 recorded in BizDB covers the whole file.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const readline = require('readline');
const { spawn } = require('child_process');
const { Transform } = require('stream');
const db = require('./db');
const config = require('./config');
const paths = require('./paths');
const log = require('./logger').child('Backup');
let running = false;

const MAGIC = Buffer.from('EAGLEBK1');
const HEADER = 8 + 1 + 16 + 8 + 12;
const TAG = 16;
// Kept as they are by a restore (or volatile): not a reason for an incremental backup.
const SKIP_INCREMENTAL = ['backups', 'sessions', 'login_attempts', 'backup_recoveries'];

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
function err(status, message) { return Object.assign(new Error(message), { status }); }

// ---- keys ----
const keyCheck = (key) => crypto.createHmac('sha256', key).update('eagle-backup-check').digest().slice(0, 8);
function masterKey() { return crypto.createHmac('sha256', String(config.ensureSecrets().masterKey)).update('eagle-backup-v1').digest(); }
function passphraseKey() {
  const s = config.loadSecrets() || {};
  return s.backupKey && s.backupKey.key ? { key: Buffer.from(s.backupKey.key, 'hex'), salt: Buffer.from(s.backupKey.salt, 'hex'), passphrase: s.backupKey.passphrase || null } : null;
}
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const derived = new Map(); // salt + passphrase hash -> key
function deriveKey(passphrase, salt) {
  const id = salt.toString('hex') + ':' + crypto.createHash('sha256').update(passphrase).digest('hex');
  if (!derived.has(id)) derived.set(id, crypto.scryptSync(passphrase, salt, 32, SCRYPT));
  return derived.get(id);
}
// The key a new backup is encrypted with.
function writeKey() {
  const p = passphraseKey();
  return p ? { mode: 'P', key: p.key, salt: p.salt } : { mode: 'M', key: masterKey(), salt: Buffer.alloc(16) };
}
// The key that opens a backup with this header: a passphrase backup opens with the passphrase set here now (each file
// carries its salt, so it also opens on another computer or after the same passphrase was set again).
function readKey(header) {
  if (header.slice(0, 8).compare(MAGIC) !== 0) throw err(409, 'Not an encrypted Eagle backup');
  const mode = String.fromCharCode(header[8]);
  const salt = header.slice(9, 25); const check = header.slice(25, 33);
  let key;
  if (mode === 'M') key = masterKey();
  else if (mode === 'P') {
    const p = passphraseKey();
    if (!p) throw err(409, 'This backup was encrypted with a backup passphrase: set that passphrase under Backup & Recovery first');
    if (p.salt.compare(salt) === 0) key = p.key;
    else if (p.passphrase) key = deriveKey(p.passphrase, salt);
    else throw err(409, 'This backup was encrypted with another backup passphrase: set that passphrase under Backup & Recovery first');
  } else throw err(409, 'Unknown backup encryption');
  if (keyCheck(key).compare(check) !== 0) throw err(409, mode === 'M' ? 'This backup was encrypted by another Eagle Engine installation (its key is not this one)' : 'The backup passphrase does not open this backup');
  return key;
}

// Sets (or with '' removes) the backup passphrase: later backups are encrypted with it. scrypt N=2^15.
function setPassphrase(passphrase) {
  const s = config.ensureSecrets();
  if (!passphrase) { delete s.backupKey; }
  else {
    if (String(passphrase).length < 12) throw err(400, 'The backup passphrase has at least 12 characters');
    const salt = crypto.randomBytes(16);
    const key = deriveKey(String(passphrase), salt);
    // The passphrase is kept in the secrets file (readable only by this user, like the database password) so backups
    // with another salt, e.g. from another computer with the same passphrase, can be opened.
    s.backupKey = { salt: salt.toString('hex'), key: key.toString('hex'), passphrase: String(passphrase), setAt: new Date().toISOString() };
  }
  config.writeSecrets(s);
  return encryption();
}
function encryption() {
  const s = config.loadSecrets() || {};
  return { encrypt: !!config.get().backup.encrypt, passphrase: !!(s.backupKey && s.backupKey.key), passphraseSetAt: s.backupKey ? s.backupKey.setAt || null : null };
}

// ---- table checksums (what changed since the last backup) ----
async function checksums() {
  const tables = (await db.query("SELECT TABLE_NAME AS t FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME")).map((r) => r.t);
  const out = {};
  for (let i = 0; i < tables.length; i += 100) {
    const part = tables.slice(i, i + 100);
    const rows = await db.query('CHECKSUM TABLE ' + part.map((t) => '`' + t.replace(/`/g, '``') + '`').join(', '));
    rows.forEach((r) => { out[String(r.Table).split('.').slice(1).join('.')] = r.Checksum === null ? null : String(r.Checksum); });
  }
  return out;
}
async function schemaVersion() { return Number((await db.one('SELECT MAX(version) AS v FROM schema_migrations')).v); }
const parseTables = (r) => { try { return JSON.parse(r.tables_json || '{}'); } catch (e) { return {}; } };

// The last backup a new incremental one continues: the newest completed, available backup of the current schema.
async function chainHead() {
  const v = await schemaVersion();
  const rows = await db.query("SELECT * FROM backups WHERE status = 'completed' AND tables_json IS NOT NULL ORDER BY id DESC LIMIT 20");
  for (const r of rows) {
    if (Number(r.schema_version) !== v || !filePath(r.file_name)) continue;
    const base = r.kind === 'incremental' ? await db.one("SELECT * FROM backups WHERE id = ? AND status = 'completed'", [r.base_id]) : r;
    if (base && filePath(base.file_name)) return r;
  }
  return null;
}

// ---- create ----
// opts: { noPrune, kind: 'full' | 'incremental' } -> the backups row; an incremental backup with nothing changed makes
// no file and returns { unchanged: true, parent }. Without a backup to continue, an incremental request makes a full one.
async function create(triggerType, username, opts) {
  if (running) throw err(409, 'A backup is already running');
  running = true;
  const o = opts || {};
  let id = null; let file = null; let optFile = null;
  try {
    const cfg = config.get().database;
    const sums = await checksums();
    const version = await schemaVersion();
    let kind = 'full'; let parent = null; let dump = null; let dropped = [];
    if (o.kind === 'incremental') {
      parent = await chainHead();
      if (parent) {
        const before = parseTables(parent);
        dump = Object.keys(sums).filter((t) => SKIP_INCREMENTAL.indexOf(t) < 0 && (sums[t] === null || before[t] !== sums[t]));
        dropped = Object.keys(before).filter((t) => sums[t] === undefined && SKIP_INCREMENTAL.indexOf(t) < 0);
        if (!dump.length && !dropped.length) return { unchanged: true, parent: parent.file_name };
        kind = 'incremental';
      }
    }
    const enc = config.get().backup.encrypt ? writeKey() : null;
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    // A backup never replaces an existing file: two backups in the same second (e.g. the safety backup a restore makes
    // right after the backup being restored) get distinct names, so the file being restored cannot be overwritten.
    const base = cfg.database + '-' + stamp + (triggerType === 'pre-restore' ? '-pre-restore' : '') + (kind === 'incremental' ? '-inc' : '');
    const ext = '.sql.gz' + (enc ? '.enc' : '');
    let fileName = base + ext;
    for (let n = 2; fs.existsSync(path.join(backupDir(), fileName)) || (await db.one('SELECT id FROM backups WHERE file_name = ?', [fileName])); n++) fileName = base + '-' + n + ext;
    file = path.join(backupDir(), fileName);
    const res = await db.query("INSERT INTO backups (file_name, status, trigger_type, created_by, kind, base_id, parent_id, encrypted, schema_version) VALUES (?, 'running', ?, ?, ?, ?, ?, ?, ?)",
      [fileName, triggerType, username || null, kind, kind === 'incremental' ? (parent.kind === 'incremental' ? parent.base_id : parent.id) : null, parent && kind === 'incremental' ? parent.id : null, enc ? 1 : 0, version]);
    id = res.insertId;
    optFile = writeOptFile('dump');
    const args = ['--defaults-extra-file=' + optFile, '--single-transaction', '--hex-blob', '--default-character-set=utf8mb4'];
    if (kind === 'full') args.push('--routines', '--events', '--triggers', '--databases', cfg.database);
    else args.push('--triggers', cfg.database);
    if (kind === 'incremental') dump.forEach((t) => args.push(t));
    const hash = crypto.createHash('sha256');
    const p = spawn(mysqldumpPath(), args, { windowsHide: true });
    const gz = zlib.createGzip();
    const out = fs.createWriteStream(file);
    let errText = '';
    p.stderr.on('data', (d) => { errText += d.toString(); });
    p.stdout.pipe(gz);
    let last = gz;
    if (enc) {
      const iv = crypto.randomBytes(12);
      const header = Buffer.concat([MAGIC, Buffer.from(enc.mode), enc.salt, keyCheck(enc.key), iv]);
      const cipher = crypto.createCipheriv('aes-256-gcm', enc.key, iv);
      let first = true;
      const withHeader = new Transform({
        transform(chunk, e, cb) { if (first) { first = false; this.push(header); } cb(null, cipher.update(chunk)); },
        flush(cb) { if (first) this.push(header); const fin = cipher.final(); if (fin.length) this.push(fin); this.push(cipher.getAuthTag()); cb(); }
      });
      gz.pipe(withHeader); last = withHeader;
    }
    last.on('data', (chunk) => hash.update(chunk));
    last.pipe(out);
    await Promise.all([
      new Promise((resolve, reject) => {
        p.on('error', reject);
        p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(errText.trim() || 'mysqldump exited with ' + code))));
      }),
      new Promise((resolve, reject) => { out.on('finish', resolve); out.on('error', reject); })
    ]);
    const size = fs.statSync(file).size;
    const tables = Object.assign({}, kind === 'incremental' ? parseTables(parent) : {}, sums);
    // Tables that changed while the dump ran: the dump holds their snapshot, not the checksum taken before it.
    const after = await checksums().catch(() => ({}));
    const busy = Object.keys(sums).filter((t2) => (kind !== 'incremental' || dump.indexOf(t2) >= 0) && after[t2] !== undefined && after[t2] !== sums[t2]);
    dropped.forEach((t) => { delete tables[t]; });
    await db.query("UPDATE backups SET status = 'completed', size_bytes = ?, sha256 = ?, finished_at = UTC_TIMESTAMP(3), tables_json = ?, changed_tables = ?, config_json = ?, busy_tables = ? WHERE id = ?",
      [size, hash.digest('hex'), JSON.stringify(tables), kind === 'incremental' ? JSON.stringify({ dumped: dump, dropped }) : null, JSON.stringify(config.get()), busy.length ? busy.join(',') : null, id]);
    log.info((kind === 'incremental' ? 'Incremental backup ' : 'Backup ') + fileName + ' created (' + Math.round(size / 1024) + ' KB' + (kind === 'incremental' ? ', ' + dump.length + ' table(s)' : '') + (enc ? ', encrypted' : '') + ')');
    running = false;
    if (!o.noPrune) await prune();
    return db.one('SELECT * FROM backups WHERE id = ?', [id]);
  } catch (e) {
    if (file) { try { fs.unlinkSync(file); } catch (ue) { /* ignore */ } }
    if (id) await db.query("UPDATE backups SET status = 'failed', error = ?, finished_at = UTC_TIMESTAMP(3) WHERE id = ?", [e.message.slice(0, 2000), id]);
    log.error('Backup failed: ' + e.message);
    throw e;
  } finally {
    if (optFile) { try { fs.unlinkSync(optFile); } catch (ue) { /* ignore */ } }
    running = false;
  }
}

// Keep the newest N full backups with their incremental ones; older files are deleted.
async function prune() {
  const keep = config.get().backup.keep;
  const old = await db.query("SELECT id, file_name FROM backups WHERE status = 'completed' AND (kind = 'full' OR kind IS NULL) ORDER BY id DESC LIMIT 1000000 OFFSET ?", [keep]);
  for (const b of old) {
    const incs = await db.query("SELECT id, file_name FROM backups WHERE base_id = ? AND status = 'completed'", [b.id]);
    for (const x of incs.concat([b])) {
      try { fs.unlinkSync(path.join(backupDir(), x.file_name)); } catch (e) { /* already gone */ }
      await db.query("UPDATE backups SET status = 'pruned' WHERE id = ?", [x.id]);
    }
  }
}

// ---- reading ----
// The gzip stream of a backup file: decrypted when it is encrypted (the tag is checked at the end of the stream).
function gzipStream(file) {
  const size = fs.statSync(file).size;
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(8);
  fs.readSync(fd, head, 0, 8, 0);
  if (head.compare(MAGIC) !== 0) { fs.closeSync(fd); return fs.createReadStream(file); }
  if (size < HEADER + TAG) { fs.closeSync(fd); throw err(409, 'The encrypted backup is truncated'); }
  const header = Buffer.alloc(HEADER); const tag = Buffer.alloc(TAG);
  fs.readSync(fd, header, 0, HEADER, 0); fs.readSync(fd, tag, 0, TAG, size - TAG);
  fs.closeSync(fd);
  const d = crypto.createDecipheriv('aes-256-gcm', readKey(header), header.slice(33, 45));
  d.setAuthTag(tag);
  const src = fs.createReadStream(file, { start: HEADER, end: size - TAG - 1 });
  src.on('error', (e) => d.destroy(e));
  return src.pipe(d);
}
// The SQL text of a backup.
function sqlStream(file) {
  const gz = gzipStream(file);
  const out = zlib.createGunzip();
  gz.on('error', (e) => out.destroy(e.message && /auth/i.test(e.message) ? err(409, 'The backup does not decrypt correctly (changed or damaged)') : e));
  return gz.pipe(out);
}

// Recomputes the SHA-256 of a backup file and compares it with the value recorded when it was made; an encrypted backup
// is also decrypted and decompressed completely (tag and gzip checked) without keeping the result.
async function verify(fileName) {
  const p = filePath(fileName);
  const row = await db.one('SELECT * FROM backups WHERE file_name = ? ORDER BY id DESC LIMIT 1', [fileName]);
  if (!p || !row) return { ok: false, error: 'Backup file not found' };
  const actual = await new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(p).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
  const out = { ok: !!row.sha256 && actual === row.sha256, expected: row.sha256, actual, sizeBytes: fs.statSync(p).size, encrypted: !!row.encrypted, kind: row.kind || 'full' };
  if (out.ok && row.encrypted) {
    try { await new Promise((resolve, reject) => { const s = sqlStream(p); s.on('data', () => undefined); s.on('end', resolve); s.on('error', reject); }); out.decrypted = true; }
    catch (e) { out.ok = false; out.decrypted = false; out.error = e.message; }
  }
  return out;
}

// Highest schema_migrations version contained in a dump (null when the dump has none).
function dumpSchemaVersion(file) {
  return new Promise((resolve, reject) => {
    let max = null;
    let input;
    try { input = sqlStream(file); } catch (e) { reject(e); return; }
    const rl = readline.createInterface({ input, crlfDelay: Infinity });
    input.on('error', reject);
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

// The backups a restore applies, oldest first: the full backup, then each incremental one up to the chosen backup.
async function chainOf(row) {
  const chain = [row];
  let cur = row;
  while (cur.kind === 'incremental') {
    cur = await db.one('SELECT * FROM backups WHERE id = ?', [cur.parent_id]);
    if (!cur || cur.status !== 'completed') throw err(409, 'A backup this incremental backup builds on is missing (pruned or failed)');
    chain.unshift(cur);
  }
  return chain;
}

function runMysql(file, database, optFile) {
  return new Promise((resolve, reject) => {
    const args = ['--defaults-extra-file=' + optFile, '--default-character-set=utf8mb4'];
    if (database) args.push(database);
    const proc = spawn(mysqlPath(), args, { windowsHide: true });
    let errText = '';
    proc.stderr.on('data', (d) => { errText += d.toString(); });
    proc.on('error', reject);
    proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(errText.trim() || 'mysql exited with ' + code))));
    let src;
    try { src = sqlStream(file); } catch (e) { proc.kill(); reject(e); return; }
    src.on('error', (e) => { proc.kill(); reject(e); });
    src.pipe(proc.stdin);
  });
}

// Restores BizDB from a completed backup (an incremental one: its full backup, then each incremental one in order).
// Before anything is replaced a safety backup of the current state is taken. The audit trail, the backup list and the
// sign-in sessions are kept as they are now: audit records and backups made after the chosen backup are written back,
// and sessions are exactly those that exist before the restore.
async function restore(fileName, username) {
  if (running) throw err(409, 'A backup or restore is already running');
  const p = filePath(fileName);
  const row = await db.one("SELECT * FROM backups WHERE file_name = ? AND status = 'completed' ORDER BY id DESC LIMIT 1", [fileName]);
  if (!p || !row) throw err(404, 'Backup ' + fileName + ' is not available');
  const chain = await chainOf(row);
  for (const b of chain) {
    if (!filePath(b.file_name)) throw err(409, 'Backup ' + b.file_name + ' (part of this restore) is not available');
    const v = await verify(b.file_name);
    if (!v.ok) throw err(409, 'Checksum mismatch: the backup file ' + b.file_name + ' was changed or damaged' + (v.error ? ' (' + v.error + ')' : ''));
  }
  const dumpVersion = chain[0].schema_version !== null && chain[0].schema_version !== undefined ? Number(chain[0].schema_version) : await dumpSchemaVersion(filePath(chain[0].file_name));
  const current = await schemaVersion();
  if (dumpVersion !== current) throw err(409, 'The backup has schema version ' + dumpVersion + ' but BizDB is at version ' + current + '; only backups of the same version can be restored');

  const safety = await create('pre-restore', username, { noPrune: true }); // pruning could delete the file being restored
  running = true;
  const since = new Date(new Date(row.started_at).getTime() - 60000);
  const keepAudit = await snapshot('SELECT * FROM audit_log WHERE created_at >= ?', [since]);
  const keepBackups = await snapshot('SELECT * FROM backups WHERE started_at >= ?', [new Date(new Date(chain[0].started_at).getTime() - 60000)]);
  const keepSessions = await snapshot('SELECT * FROM sessions');
  const keepRecoveries = await snapshot('SELECT * FROM backup_recoveries');
  const rec = await recovery('restore', fileName, username);
  const optFile = writeOptFile('restore');
  const t = Date.now();
  const database = config.get().database.database;
  try {
    for (const b of chain) {
      await runMysql(filePath(b.file_name), b.kind === 'incremental' ? database : null, optFile);
      if (b.kind === 'incremental') {
        let ch = {}; try { ch = JSON.parse(b.changed_tables || '{}'); } catch (e) { ch = {}; }
        for (const tname of (ch.dropped || [])) await db.query('DROP TABLE IF EXISTS `' + String(tname).replace(/`/g, '``') + '`');
      }
    }
    await db.query('DELETE FROM sessions');
    if (keepSessions.length) await reinsert('sessions', keepSessions);
    if (keepAudit.length) await reinsert('audit_log', keepAudit);
    if (keepBackups.length) await reinsert('backups', keepBackups, true);
    if (keepRecoveries.length) await reinsert('backup_recoveries', keepRecoveries, true);
    await finishRecovery(rec, 'completed', { applied: chain.map((b) => b.file_name), safetyBackup: safety.file_name, keptAuditRecords: keepAudit.length }, null);
    log.warn('BizDB restored from ' + chain.map((b) => b.file_name).join(' + ') + ' by ' + (username || 'system') + ' in ' + (Date.now() - t) + ' ms (safety backup ' + safety.file_name + ')');
    require('../security/keyring').reset(); // the key ring as it was in the backup
    return { restoredFrom: fileName, applied: chain.map((b) => b.file_name), safetyBackup: safety.file_name, durationMs: Date.now() - t, keptAuditRecords: keepAudit.length };
  } catch (e) {
    log.error('Restore from ' + fileName + ' failed: ' + e.message + '. The safety backup ' + safety.file_name + ' holds the state before the restore.');
    await finishRecovery(rec, 'failed', { safetyBackup: safety.file_name }, e.message).catch(() => undefined);
    throw Object.assign(new Error('Restore failed: ' + e.message + '. Safety backup: ' + safety.file_name), { status: 500, expose: true });
  } finally {
    try { fs.unlinkSync(optFile); } catch (ue) { /* ignore */ }
    running = false;
  }
}

// ---- recovery history ----
async function recovery(kind, fileName, username) {
  try { const r = await db.query("INSERT INTO backup_recoveries (kind, file_name, status, username) VALUES (?, ?, 'running', ?)", [kind, fileName, username || null]); return { id: r.insertId, t: Date.now(), kind, fileName, username: username || null }; }
  catch (e) { log.warn('Recovery history not written: ' + e.message); return null; }
}
// Written in full (a restore may have replaced the table, and the running row with it).
async function finishRecovery(rec, status, details, error) {
  if (!rec) return;
  await db.query('INSERT INTO backup_recoveries (id, kind, file_name, applied, status, details, error, username, started_at, finished_at, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3), ?) ' +
    'ON DUPLICATE KEY UPDATE applied = VALUES(applied), status = VALUES(status), details = VALUES(details), error = VALUES(error), finished_at = VALUES(finished_at), duration_ms = VALUES(duration_ms)',
    [rec.id, rec.kind, rec.fileName, JSON.stringify((details && details.applied) || []), status, JSON.stringify(details || {}), error ? String(error).slice(0, 2000) : null, rec.username, new Date(rec.t), Date.now() - rec.t]).catch((e) => log.warn('Recovery history not written: ' + e.message));
}
async function recoveries(limit) {
  const rows = await db.query('SELECT * FROM backup_recoveries ORDER BY id DESC LIMIT ?', [Math.max(1, Math.min(Number(limit) || 100, 1000))]);
  return rows.map((r) => ({ id: r.id, kind: r.kind, fileName: r.file_name, applied: db.parse(r.applied, []), status: r.status, details: db.parse(r.details, {}), error: r.error, username: r.username, startedAt: r.started_at, finishedAt: r.finished_at, durationMs: r.duration_ms }));
}

// ---- test restore ----
// Restores a backup (with the backups it builds on) into a scratch database and checks it: every table the backup
// recorded is there with the same checksum. BizDB itself is not touched; the scratch database is dropped afterwards.
// Needs the database Eagle Engine manages (its root account creates the scratch database).
function writeRootOptFile() {
  const cfg = config.get().database;
  const optFile = path.join(paths.CONFIG_DIR, '.restoretest-' + process.pid + '.cnf');
  fs.writeFileSync(optFile, '[client]\nuser=root\npassword="' + (config.loadSecrets() || {}).dbRootPassword + '"\nhost=' + cfg.host + '\nport=' + cfg.port + '\n');
  config.restrictFileAccess(optFile);
  return optFile;
}
// Loads a backup into another database: the full dump's CREATE DATABASE / USE lines are pointed at it.
function loadInto(file, from, to, optFile, full) {
  return new Promise((resolve, reject) => {
    const args = ['--defaults-extra-file=' + optFile, '--default-character-set=utf8mb4'];
    if (!full) args.push(to);
    const proc = spawn(mysqlPath(), args, { windowsHide: true });
    let errText = '';
    proc.stderr.on('data', (d) => { errText += d.toString(); });
    proc.on('error', reject);
    proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(errText.trim() || 'mysql exited with ' + code))));
    let src;
    try { src = sqlStream(file); } catch (e) { proc.kill(); reject(e); return; }
    src.on('error', (e) => { proc.kill(); reject(e); });
    const q = '`' + from + '`'; const r = '`' + to + '`';
    let rest = '';
    const retarget = new Transform({
      transform(chunk, enc, cb) {
        const text = rest + chunk.toString('utf8');
        const lines = text.split('\n'); rest = lines.pop();
        cb(null, lines.map((l) => (/^(CREATE DATABASE|USE |\/\*!\d+ ALTER DATABASE|ALTER DATABASE)/i.test(l) ? l.split(q).join(r) : l)).join('\n') + (lines.length ? '\n' : ''));
      },
      flush(cb) { cb(null, /^(CREATE DATABASE|USE )/i.test(rest) ? rest.split(q).join(r) : rest); }
    });
    src.pipe(retarget).pipe(proc.stdin);
  });
}
async function testRestore(fileName, username) {
  if (running) throw err(409, 'A backup or restore is running; try again when it has finished');
  const cfg = config.get().database;
  if (!cfg.managed) throw err(409, 'Test restores need the database Eagle Engine manages (its own MySQL)');
  const row = await db.one("SELECT * FROM backups WHERE file_name = ? AND status = 'completed' ORDER BY id DESC LIMIT 1", [fileName]);
  if (!row || !filePath(fileName)) throw err(404, 'Backup ' + fileName + ' is not available');
  const chain = await chainOf(row);
  for (const b of chain) {
    if (!filePath(b.file_name)) throw err(409, 'Backup ' + b.file_name + ' (part of this restore) is not available');
    const v = await verify(b.file_name);
    if (!v.ok) throw err(409, 'Checksum mismatch: the backup file ' + b.file_name + ' was changed or damaged' + (v.error ? ' (' + v.error + ')' : ''));
  }
  running = true;
  const rec = await recovery('test', fileName, username);
  const scratch = (cfg.database + '_restoretest').slice(0, 64);
  const optFile = writeRootOptFile();
  const t = Date.now();
  const conn = await require('./mysql-instance').rootConnect((config.loadSecrets() || {}).dbRootPassword);
  try {
    await conn.query('DROP DATABASE IF EXISTS `' + scratch + '`');
    await conn.query('CREATE DATABASE `' + scratch + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
    for (const b of chain) {
      await loadInto(filePath(b.file_name), cfg.database, scratch, optFile, b.kind !== 'incremental');
      if (b.kind === 'incremental') {
        let ch = {}; try { ch = JSON.parse(b.changed_tables || '{}'); } catch (e) { ch = {}; }
        for (const tname of (ch.dropped || [])) await conn.query('DROP TABLE IF EXISTS `' + scratch + '`.`' + String(tname).replace(/`/g, '``') + '`');
      }
    }
    const expected = parseTables(row);
    const [tabs] = await conn.query("SELECT TABLE_NAME AS t FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'", [scratch]);
    const have = new Set(tabs.map((x) => x.t));
    // Tables that were changing while a backup of the chain ran are restored but not compared (named in the result).
    const busy = [];
    chain.forEach((b) => String(b.busy_tables || '').split(',').filter(Boolean).forEach((n) => { if (busy.indexOf(n) < 0) busy.push(n); }));
    const names = Object.keys(expected).filter((n) => SKIP_INCREMENTAL.indexOf(n) < 0 && busy.indexOf(n) < 0);
    const missing = names.filter((n) => !have.has(n));
    const mismatched = [];
    let rowsTotal = 0;
    const present = names.filter((n) => have.has(n));
    for (let i = 0; i < present.length; i += 100) {
      const part = present.slice(i, i + 100);
      const [sums] = await conn.query('CHECKSUM TABLE ' + part.map((n) => '`' + scratch + '`.`' + n.replace(/`/g, '``') + '`').join(', '));
      sums.forEach((r) => { const n = String(r.Table).split('.').slice(1).join('.'); const exp = expected[n]; const got = r.Checksum === null ? null : String(r.Checksum); if (exp !== undefined && exp !== got) mismatched.push(n); });
    }
    for (const n of present) { const [c] = await conn.query('SELECT COUNT(*) AS n FROM `' + scratch + '`.`' + n.replace(/`/g, '``') + '`'); rowsTotal += Number(c[0].n); }
    const ok = !missing.length && !mismatched.length;
    const details = { applied: chain.map((b) => b.file_name), tables: have.size, checked: present.length, rows: rowsTotal, missing, mismatched, busy: busy.filter((n) => have.has(n)) };
    running = false;
    await finishRecovery(rec, ok ? 'completed' : 'failed', details, ok ? null : 'Restored data differs: ' + missing.concat(mismatched).slice(0, 20).join(', '));
    log.info('Test restore of ' + fileName + ': ' + (ok ? 'ok' : 'DIFFERENT') + ', ' + present.length + ' table(s), ' + rowsTotal + ' row(s) in ' + (Date.now() - t) + ' ms');
    return Object.assign({ ok, durationMs: Date.now() - t }, details);
  } catch (e) {
    running = false;
    await finishRecovery(rec, 'failed', { applied: chain.map((b) => b.file_name) }, e.message);
    throw Object.assign(new Error('Test restore failed: ' + e.message), { status: 500, expose: true });
  } finally {
    running = false;
    await conn.query('DROP DATABASE IF EXISTS `' + scratch + '`').catch(() => undefined);
    await conn.end().catch(() => undefined);
    try { fs.unlinkSync(optFile); } catch (ue) { /* ignore */ }
  }
}

// The settings saved with a backup, put back (not the database, paths and network settings, which belong to this
// computer).
async function restoreSettings(fileName) {
  const row = await db.one("SELECT config_json FROM backups WHERE file_name = ? AND status = 'completed' ORDER BY id DESC LIMIT 1", [fileName]);
  if (!row) throw err(404, 'Backup ' + fileName + ' is not available');
  const saved = db.parse(row.config_json, null);
  if (!saved) throw err(409, 'This backup was made before settings were saved with backups');
  const keep = ['database', 'paths', 'network'];
  const patchCfg = {};
  Object.keys(saved).filter((k) => keep.indexOf(k) < 0).forEach((k) => { patchCfg[k] = saved[k]; });
  const out = config.update(patchCfg);
  return { sections: Object.keys(patchCfg), restartRequired: out.restartRequired };
}

function filePath(fileName) {
  if (!/^[A-Za-z0-9_.-]+\.sql\.gz(\.enc)?$/.test(fileName)) return null;
  const p = path.join(backupDir(), fileName);
  return fs.existsSync(p) ? p : null;
}

module.exports = { create, prune, filePath, verify, restore, testRestore, restoreSettings, recoveries, dumpSchemaVersion, setPassphrase, encryption, checksums, isRunning: () => running };
