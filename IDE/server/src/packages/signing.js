'use strict';
// Package signatures (SRS DEP-001 / SEC: signed packages and extensions). Every Eagle Engine installation is a
// publisher with an Ed25519 key pair (made on first use, kept in the secrets file). A package it builds carries
// { signature: { algorithm, keyId, publisher, publicKey, value } } where value signs the package checksum (the SHA-256
// of its canonical manifest and contents). On import:
//   - a signature that does not verify refuses the package (it was changed after it was signed);
//   - the signer is trusted when it is this installation or in the trusted publishers (trusted_publishers);
//   - with config packages.requireTrusted, unsigned packages and packages of untrusted publishers are refused.
// keyId = the first 16 hex digits of the SHA-256 of the public key (DER), shown as the publisher's fingerprint.
const crypto = require('crypto');
const db = require('../core/db');
const config = require('../core/config');
const { httpError: err } = require('../core/errors');

function keyIdOf(publicPem) {
  const der = crypto.createPublicKey(publicPem).export({ type: 'spki', format: 'der' });
  return crypto.createHash('sha256').update(der).digest('hex').slice(0, 16).toUpperCase();
}

// This installation's publisher key (made once).
function ownKey() {
  const s = config.ensureSecrets();
  if (!s.publisherKey || !s.publisherKey.privateKey) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const pub = publicKey.export({ type: 'spki', format: 'pem' });
    s.publisherKey = { privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }), publicKey: pub, keyId: keyIdOf(pub), createdAt: new Date().toISOString() };
    config.writeSecrets(s);
  }
  return s.publisherKey;
}
function publisherName() { return config.get().general.serverName || config.get().general.serverId || 'Eagle Engine'; }
function own() { const k = ownKey(); return { keyId: k.keyId, publicKey: k.publicKey, publisher: publisherName(), createdAt: k.createdAt }; }

// The signature of a checksum by this installation.
function sign(checksumHex) {
  const k = ownKey();
  const value = crypto.sign(null, Buffer.from(String(checksumHex), 'utf8'), crypto.createPrivateKey(k.privateKey)).toString('base64');
  return { algorithm: 'ed25519', keyId: k.keyId, publisher: publisherName(), publicKey: k.publicKey, value };
}

// Checks a signature: { valid, keyId, publisher, trusted, own, error }. valid false: refuse.
async function check(sig, checksumHex) {
  if (!sig) return { signed: false, valid: true, trusted: false };
  try {
    if (sig.algorithm !== 'ed25519' || typeof sig.publicKey !== 'string' || typeof sig.value !== 'string') throw new Error('unknown signature form');
    const keyId = keyIdOf(sig.publicKey);
    if (sig.keyId && sig.keyId !== keyId) throw new Error('the key id does not belong to the public key');
    const ok = crypto.verify(null, Buffer.from(String(checksumHex), 'utf8'), crypto.createPublicKey(sig.publicKey), Buffer.from(sig.value, 'base64'));
    if (!ok) return { signed: true, valid: false, keyId, publisher: sig.publisher || null, error: 'The signature does not match the package: it was changed after it was signed' };
    const isOwn = keyId === ownKey().keyId;
    const t = isOwn ? null : await db.one('SELECT name FROM trusted_publishers WHERE key_id = ?', [keyId]);
    return { signed: true, valid: true, keyId, publisher: (t && t.name) || sig.publisher || null, trusted: isOwn || !!t, own: isOwn };
  } catch (e) {
    return { signed: true, valid: false, error: 'The package signature cannot be checked: ' + e.message };
  }
}

// Throws when the package may not be registered here; returns the check result.
async function enforce(doc) {
  const c = await check(doc.signature, doc.checksum);
  if (!c.valid) throw err(400, c.error);
  const requireTrusted = !!(config.get().packages || {}).requireTrusted;
  if (requireTrusted && !c.signed) throw err(403, 'Only signed packages of trusted publishers may be installed here; this package is not signed');
  if (requireTrusted && !c.trusted) throw err(403, 'Only packages of trusted publishers may be installed here; ' + (c.publisher || 'the publisher') + ' (' + c.keyId + ') is not trusted');
  return c;
}

// ---- trusted publishers ----
async function publishers() {
  const rows = await db.query('SELECT key_id, name, public_key, added_by, added_at FROM trusted_publishers ORDER BY name');
  return rows.map((r) => ({ keyId: r.key_id, name: r.name, publicKey: r.public_key, addedBy: r.added_by, addedAt: r.added_at }));
}
async function trust(b, actor) {
  const pem = String((b && b.publicKey) || '').trim();
  let keyId;
  try { const k = crypto.createPublicKey(pem); if (k.asymmetricKeyType !== 'ed25519') throw new Error('not an Ed25519 key'); keyId = keyIdOf(pem); }
  catch (e) { throw err(400, 'Paste the publisher\'s public key (PEM, Ed25519): ' + e.message); }
  if (keyId === ownKey().keyId) throw err(400, 'This is the key of this installation: its packages are always trusted');
  const name = String((b && b.name) || '').trim().slice(0, 100);
  if (!name) throw err(400, 'Give the publisher a name');
  if (await db.one('SELECT key_id FROM trusted_publishers WHERE key_id = ?', [keyId])) throw err(409, 'This publisher (' + keyId + ') is already trusted');
  await db.query('INSERT INTO trusted_publishers (key_id, name, public_key, added_by) VALUES (?, ?, ?, ?)', [keyId, name, pem, actor]);
  return { keyId, name };
}
async function untrust(keyId) {
  const r = await db.query('DELETE FROM trusted_publishers WHERE key_id = ?', [String(keyId || '')]);
  if (!r.affectedRows) throw err(404, 'Publisher ' + keyId + ' is not in the list');
}

module.exports = { own, sign, check, enforce, publishers, trust, untrust, keyIdOf };
