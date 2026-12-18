'use strict';
// Encryption at rest and key management (SRS SEC-001 Data protection).
//   Data keys: random AES-256 keys in encryption_keys, each sealed (AES-256-GCM) with a key derived from the
//   installation's master key (secrets file outside BizDB). One key is active; retired keys stay to read older values.
//   Business data: columns marked encrypted in a data model hold 'ENC1:<key id>:<base64 iv|tag|ciphertext>'.
//   Documents: with security.encryptDocuments on, each stored chunk is 'EAGLEDC1' + key id + iv + tag + ciphertext.
//   Rotation makes a new active key; re-encryption rewrites every value and chunk with it (and encrypts plain ones).
const crypto = require('crypto');
const db = require('../core/db');
const config = require('../core/config');
const { httpError: err } = require('../core/errors');

const PREFIX = 'ENC1:';
const DOC_MAGIC = Buffer.from('EAGLEDC1');
let keys = null; // id -> { key: Buffer, status }
let activeId = null;

function masterKey() {
  const s = config.ensureSecrets();
  return crypto.createHmac('sha256', String(s.masterKey)).update('eagle-data-keys-v1').digest();
}
function sealKey(raw) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', masterKey(), iv);
  const enc = Buffer.concat([c.update(raw), c.final()]);
  return 'k1:' + iv.toString('base64') + ':' + c.getAuthTag().toString('base64') + ':' + enc.toString('base64');
}
function openKey(sealed) {
  const p = String(sealed || '').split(':');
  if (p[0] !== 'k1' || p.length !== 4) throw new Error('unknown key format');
  const d = crypto.createDecipheriv('aes-256-gcm', masterKey(), Buffer.from(p[1], 'base64'));
  d.setAuthTag(Buffer.from(p[2], 'base64'));
  return Buffer.concat([d.update(Buffer.from(p[3], 'base64')), d.final()]);
}
const fingerprint = (raw) => crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);

async function load() {
  const rows = await db.query('SELECT id, key_sealed, status FROM encryption_keys ORDER BY id');
  const m = new Map();
  rows.forEach((r) => {
    let key = null;
    try { key = openKey(r.key_sealed); } catch (e) { key = null; } // sealed by another installation's master key
    m.set(r.id, { key, status: r.status });
  });
  keys = m;
  const a = rows.filter((r) => r.status === 'active').pop();
  activeId = a ? a.id : null;
}
async function ready() { if (!keys) await load(); }

async function createKey(username) {
  const raw = crypto.randomBytes(32);
  await db.transaction(async (tx) => {
    await tx.query("UPDATE encryption_keys SET status = 'retired', retired_at = UTC_TIMESTAMP(3) WHERE status = 'active'");
    await tx.query("INSERT INTO encryption_keys (purpose, key_sealed, fingerprint, status, created_by) VALUES ('data', ?, ?, 'active', ?)", [sealKey(raw), fingerprint(raw), username || null]);
  });
  await load();
  return activeId;
}
async function active() {
  await ready();
  if (!activeId || !keys.get(activeId) || !keys.get(activeId).key) await createKey('system');
  return { id: activeId, key: keys.get(activeId).key };
}
async function keyById(id) {
  await ready();
  if (!keys.has(id)) await load();
  const k = keys.get(id);
  if (!k || !k.key) throw err(500, 'Encrypted data uses key ' + id + ', which this installation cannot open (restore its secrets file)');
  return k.key;
}

// ---- values (business data) ----
const isSealed = (v) => typeof v === 'string' && v.indexOf(PREFIX) === 0;
async function encryptValue(v) {
  if (v === null || v === undefined || isSealed(v)) return v;
  const a = await active();
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', a.key, iv);
  const enc = Buffer.concat([c.update(Buffer.isBuffer(v) ? v : Buffer.from(String(v), 'utf8')), c.final()]);
  return PREFIX + a.id + ':' + Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}
async function decryptValue(v) {
  if (!isSealed(v)) return v;
  const rest = v.slice(PREFIX.length); const i = rest.indexOf(':');
  const id = Number(rest.slice(0, i));
  const buf = Buffer.from(rest.slice(i + 1), 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', await keyById(id), buf.slice(0, 12));
  d.setAuthTag(buf.slice(12, 28));
  try { return Buffer.concat([d.update(buf.slice(28)), d.final()]).toString('utf8'); }
  catch (e) { throw err(500, 'An encrypted value was changed outside Eagle Engine and cannot be read'); }
}
const keyOfValue = (v) => (isSealed(v) ? Number(v.slice(PREFIX.length, v.indexOf(':', PREFIX.length))) : null);

// ---- document chunks ----
async function encryptChunk(buf) {
  const a = await active();
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', a.key, iv);
  const enc = Buffer.concat([c.update(buf), c.final()]);
  const id = Buffer.alloc(4); id.writeUInt32BE(a.id, 0);
  return Buffer.concat([DOC_MAGIC, id, iv, c.getAuthTag(), enc]);
}
const chunkSealed = (buf) => Buffer.isBuffer(buf) && buf.length >= 36 && buf.slice(0, 8).equals(DOC_MAGIC);
const keyOfChunk = (buf) => (chunkSealed(buf) ? buf.readUInt32BE(8) : null);
async function decryptChunk(buf) {
  if (!chunkSealed(buf)) return buf;
  const d = crypto.createDecipheriv('aes-256-gcm', await keyById(buf.readUInt32BE(8)), buf.slice(12, 24));
  d.setAuthTag(buf.slice(24, 40));
  return Buffer.concat([d.update(buf.slice(40)), d.final()]);
}
const documentsEncrypted = () => !!config.get().security.encryptDocuments;

// ---- encrypted columns of business tables ----
async function encryptedColumns() {
  return (await db.query("SELECT table_name AS t, column_name AS c FROM datamodel_columns WHERE semantic = 'encrypted' ORDER BY table_name, column_name"))
    .map((r) => ({ table: r.t, column: r.c }));
}
const q = (id) => '`' + String(id).replace(/`/g, '') + '`';
async function pkOf(table) {
  return (await db.query("SELECT COLUMN_NAME AS c FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = 'PRIMARY' ORDER BY ORDINAL_POSITION", [table])).map((r) => r.c);
}

// Every encrypted value and (when documents are encrypted) every chunk is written again with the active key;
// plain values in encrypted columns are encrypted. tables: only these physical tables (default all).
async function reencrypt(opts) {
  const o = opts || {};
  const a = await active();
  const out = { key: a.id, values: 0, chunks: 0, columns: 0 };
  for (const col of await encryptedColumns()) {
    if (o.tables && o.tables.indexOf(col.table) < 0) continue;
    const pk = await pkOf(col.table);
    if (!pk.length) continue;
    out.columns++;
    for (;;) {
      const rows = await db.query('SELECT ' + pk.map(q).join(', ') + ', ' + q(col.column) + ' AS v FROM ' + q(col.table) + ' WHERE ' + q(col.column) +
        ' IS NOT NULL AND (' + q(col.column) + ' NOT LIKE ? ) LIMIT 200', [PREFIX + a.id + ':%']);
      if (!rows.length) break;
      for (const r of rows) {
        const plain = await decryptValue(r.v);
        await db.query('UPDATE ' + q(col.table) + ' SET ' + q(col.column) + ' = ? WHERE ' + pk.map((c) => q(c) + ' = ?').join(' AND '), [await encryptValue(plain)].concat(pk.map((c) => r[c])));
        out.values++;
      }
    }
  }
  if (documentsEncrypted() || o.chunks) {
    let last = { sha256: '', seq: -1 };
    for (;;) {
      const rows = await db.query('SELECT sha256, seq, data FROM doc_chunks WHERE (sha256 > ? OR (sha256 = ? AND seq > ?)) ORDER BY sha256, seq LIMIT 50', [last.sha256, last.sha256, last.seq]);
      if (!rows.length) break;
      for (const r of rows) {
        if (keyOfChunk(r.data) !== a.id) {
          const data = documentsEncrypted() ? await encryptChunk(await decryptChunk(r.data)) : await decryptChunk(r.data);
          await db.query('UPDATE doc_chunks SET data = ? WHERE sha256 = ? AND seq = ?', [data, r.sha256, r.seq]);
          out.chunks++;
        }
        last = r;
      }
    }
  }
  return out;
}

// What is encrypted with which key.
async function status() {
  await ready();
  const rows = await db.query('SELECT id, fingerprint, status, created_by, created_at, retired_at FROM encryption_keys ORDER BY id DESC');
  const columns = [];
  for (const col of await encryptedColumns()) {
    const r = await db.one('SELECT COUNT(*) AS n, SUM(' + q(col.column) + ' LIKE ?) AS enc FROM ' + q(col.table) + ' WHERE ' + q(col.column) + ' IS NOT NULL', [PREFIX + '%']).catch(() => null);
    if (r) columns.push({ table: col.table.replace(/^app_/, ''), column: col.column, values: Number(r.n), encrypted: Number(r.enc || 0) });
  }
  const byKey = {};
  for (const col of await encryptedColumns()) {
    (await db.query('SELECT SUBSTRING_INDEX(SUBSTRING(' + q(col.column) + ', ' + (PREFIX.length + 1) + '), \':\', 1) AS k, COUNT(*) AS n FROM ' + q(col.table) +
      ' WHERE ' + q(col.column) + ' LIKE ? GROUP BY k', [PREFIX + '%']).catch(() => [])).forEach((x) => { byKey[x.k] = (byKey[x.k] || 0) + Number(x.n); });
  }
  const chunks = await db.one('SELECT COUNT(*) AS n, SUM(SUBSTRING(data, 1, 8) = ?) AS enc FROM doc_chunks', [DOC_MAGIC]);
  return {
    keys: rows.map((k) => ({ id: k.id, fingerprint: k.fingerprint, status: k.status, createdBy: k.created_by, createdAt: k.created_at, retiredAt: k.retired_at,
      readable: !!(keys.get(k.id) && keys.get(k.id).key), values: byKey[String(k.id)] || 0 })),
    columns, documents: { encrypt: documentsEncrypted(), chunks: Number(chunks.n), encrypted: Number(chunks.enc || 0) }
  };
}

module.exports = { PREFIX, ready, active, createKey, encryptValue, decryptValue, keyOfValue, isSealed, encryptChunk, decryptChunk, chunkSealed, documentsEncrypted, reencrypt, status, reset: () => { keys = null; activeId = null; } };
