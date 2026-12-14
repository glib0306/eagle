'use strict';
// Tamper-evident audit trail (ISO/IEC 27001:2022 Annex A 8.15 Logging, protection of log information).
// Every audit record carries prev_hash (the previous record's row_hash) and row_hash = HMAC-SHA256 over prev_hash and
// the record's fields, keyed with a key derived from the installation's master key (config/secrets.json). Changing,
// removing or inserting a record anywhere in the trail breaks the chain at that point, and a chain cannot be recomputed
// without the master key. Records are chained one at a time in this process (the engine is the only writer).
const crypto = require('crypto');
const db = require('../core/db');
const config = require('../core/config');

const GENESIS = '0'.repeat(64);
const COLS = 'id, created_at, user_id, username, ip, action, category, resource_type, resource_id, outcome, details, prev_hash, row_hash';
let chainKey = null;

function key() {
  if (!chainKey) {
    const s = config.loadSecrets() || {};
    if (!s.masterKey) throw new Error('The installation master key is missing (config/secrets.json)');
    chainKey = crypto.createHmac('sha256', String(s.masterKey)).update('eagle-audit-chain-v1').digest();
  }
  return chainKey;
}

function stamp(d) { return (d instanceof Date ? d : new Date(d)).toISOString().replace('T', ' ').replace('Z', ''); }

function hashOf(prev, r) {
  const fields = [stamp(r.created_at), r.user_id === null || r.user_id === undefined ? null : Number(r.user_id), r.username || null, r.ip || null,
    r.action, r.category, r.resource_type || null, r.resource_id === null || r.resource_id === undefined ? null : String(r.resource_id), r.outcome, r.details === undefined ? null : r.details];
  return crypto.createHmac('sha256', key()).update(prev + '\n' + JSON.stringify(fields)).digest('hex');
}

// Chains records written without a hash (those from before the chain existed) onto the end of the chain.
async function sealTail() {
  const last = await db.one('SELECT id, row_hash FROM audit_log WHERE row_hash IS NOT NULL ORDER BY id DESC LIMIT 1');
  let prev = last ? last.row_hash : GENESIS;
  let from = last ? last.id : 0;
  let sealed = 0;
  for (;;) {
    const rows = await db.query('SELECT ' + COLS + ' FROM audit_log WHERE id > ? ORDER BY id LIMIT 1000', [from]);
    if (!rows.length) break;
    for (const r of rows) {
      const h = hashOf(prev, r);
      await db.query('UPDATE audit_log SET prev_hash = ?, row_hash = ? WHERE id = ? AND row_hash IS NULL', [prev, h, r.id]);
      prev = h; from = r.id; sealed++;
    }
  }
  return { sealed, head: prev };
}

let queue = Promise.resolve();
let sealedAtStart = false;

// Appends one record (fields as in audit_log) to the chain. Serialised: each record links to the one before it.
function append(row) {
  const job = queue.then(async () => {
    if (!sealedAtStart) {
      sealedAtStart = true;
      const s = await sealTail();
      if (s.sealed) await insert({ user_id: null, username: null, ip: null, action: 'audit.chain.sealed', category: 'operation', resource_type: 'audit', resource_id: null, outcome: 'success', details: JSON.stringify({ records: s.sealed }) });
    }
    return insert(row);
  });
  queue = job.catch(() => undefined);
  return job;
}

async function insert(row) {
  const last = await db.one('SELECT row_hash FROM audit_log WHERE row_hash IS NOT NULL ORDER BY id DESC LIMIT 1');
  const prev = last ? last.row_hash : GENESIS;
  const r = Object.assign({}, row, { created_at: new Date() });
  const h = hashOf(prev, r);
  await db.query('INSERT INTO audit_log (created_at, user_id, username, ip, action, category, resource_type, resource_id, outcome, details, prev_hash, row_hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    [r.created_at, r.user_id, r.username, r.ip, r.action, r.category, r.resource_type, r.resource_id, r.outcome, r.details, prev, h]);
  return h;
}

// Checks the whole trail. A record is intact when its prev_hash is the row_hash of the record before it and its
// row_hash matches its content. Records not yet chained may only follow the last chained one (they are sealed next).
async function verify() {
  const t = Date.now();
  let prev = GENESIS; let from = 0; let checked = 0; let unsealed = 0; let first = null; let head = null; const breaks = [];
  await queue;
  for (;;) {
    const rows = await db.query('SELECT ' + COLS + ' FROM audit_log WHERE id > ? ORDER BY id LIMIT 5000', [from]);
    if (!rows.length) break;
    for (const r of rows) {
      from = r.id;
      if (!r.row_hash) { unsealed++; continue; }
      if (unsealed) { breaks.push({ id: r.id, reason: unsealed + ' record(s) before this one are not chained' }); unsealed = 0; }
      if (first === null) first = r.id;
      if (r.prev_hash !== prev) breaks.push({ id: r.id, reason: 'The link to the previous record is broken (a record was removed, inserted or changed)' });
      else if (hashOf(prev, r) !== r.row_hash) breaks.push({ id: r.id, reason: 'The content of this record was changed' });
      prev = r.row_hash; head = { id: r.id, hash: r.row_hash, at: r.created_at };
      checked++;
      if (breaks.length >= 50) break;
    }
    if (breaks.length >= 50) break;
  }
  return { ok: breaks.length === 0, checked, unsealed, firstChained: first, head, breaks, ms: Date.now() - t, algorithm: 'HMAC-SHA256 chain' };
}

module.exports = { append, verify, sealTail, hashOf, GENESIS };
