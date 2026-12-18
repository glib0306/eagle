'use strict';
// Two-step sign-in with time-based one-time codes (TOTP, RFC 6238: HMAC-SHA1, 30-second steps, 6 digits), the kind
// every authenticator app shows (Google/Microsoft Authenticator, FreeOTP, KeePassXC). Works fully offline: the phone and
// Eagle Engine only share a secret and the time. Recovery codes (10, each usable once) get a user in when the phone is lost.
const crypto = require('crypto');
const db = require('../core/db');
const config = require('../core/config');

const STEP = 30;
const WINDOW = 1;          // accept the step before and after (clock drift up to ~30 s)
const RECOVERY_COUNT = 10;
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function err(status, message) { return Object.assign(new Error(message), { status }); }

// ---- base32 (RFC 4648, no padding) ----
function b32encode(buf) {
  let bits = 0, value = 0, out = '';
  for (let i = 0; i < buf.length; i++) {
    value = (value << 8) | buf[i]; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function b32decode(s) {
  const clean = String(s || '').toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0, value = 0;
  const out = [];
  for (let i = 0; i < clean.length; i++) {
    const v = B32.indexOf(clean[i]);
    if (v < 0) throw err(400, 'The secret is not base32');
    value = (value << 5) | v; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

// ---- codes ----
function hotp(secret, counter) {
  const msg = Buffer.alloc(8);
  msg.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  msg.writeUInt32BE(counter >>> 0, 4);
  const h = crypto.createHmac('sha1', secret).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1000000).padStart(6, '0');
}
const stepAt = (ms) => Math.floor((ms === undefined ? Date.now() : ms) / 1000 / STEP);
function totp(secretB32, ms) { return hotp(b32decode(secretB32), stepAt(ms)); }

// The step a code belongs to (within the window), or -1. Constant-time compare of each candidate.
function matchStep(secretB32, code, ms) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return -1;
  const key = b32decode(secretB32);
  const now = stepAt(ms);
  let found = -1;
  for (let d = -WINDOW; d <= WINDOW; d++) {
    if (crypto.timingSafeEqual(Buffer.from(hotp(key, now + d)), Buffer.from(c)) && found < 0) found = now + d;
  }
  return found;
}

// ---- sealing the secret (AES-256-GCM with a key derived from the installation's master key) ----
function key() {
  const s = config.ensureSecrets();
  return crypto.createHmac('sha256', String(s.masterKey)).update('eagle-mfa-totp-v1').digest();
}
function seal(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return 'v1:' + iv.toString('base64') + ':' + c.getAuthTag().toString('base64') + ':' + enc.toString('base64');
}
function open(sealed) {
  const p = String(sealed || '').split(':');
  if (p[0] !== 'v1' || p.length !== 4) throw err(500, 'Stored two-step secret has an unknown format');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(p[1], 'base64'));
  d.setAuthTag(Buffer.from(p[2], 'base64'));
  return Buffer.concat([d.update(Buffer.from(p[3], 'base64')), d.final()]).toString('utf8');
}

const hash = (s) => crypto.createHash('sha256').update(String(s).toLowerCase().replace(/[^a-z0-9]/g, '')).digest('hex');
function recoveryCodes() {
  const out = [];
  for (let i = 0; i < RECOVERY_COUNT; i++) {
    const s = b32encode(crypto.randomBytes(5)).toLowerCase(); // 8 characters
    out.push(s.slice(0, 4) + '-' + s.slice(4, 8));
  }
  return out;
}
const parseList = (t) => { try { const a = JSON.parse(t || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } };

// ---- per-user state ----
async function status(userId) {
  const u = await db.one('SELECT mfa_enabled, mfa_recovery, mfa_enabled_at FROM users WHERE id = ?', [userId]);
  if (!u) throw err(404, 'User not found');
  return { enabled: !!u.mfa_enabled, enabledAt: u.mfa_enabled_at || null, recoveryLeft: u.mfa_enabled ? parseList(u.mfa_recovery).length : 0 };
}

// A new secret, kept pending until a code from it proves the app has it (enable()).
async function begin(userId, username) {
  const u = await db.one('SELECT mfa_enabled FROM users WHERE id = ?', [userId]);
  if (!u) throw err(404, 'User not found');
  if (u.mfa_enabled) throw err(409, 'Two-step sign-in is already on. Turn it off first to use a new phone.');
  const secret = b32encode(crypto.randomBytes(20));
  await db.query('UPDATE users SET mfa_pending_enc = ? WHERE id = ?', [seal(secret), userId]);
  const issuer = String(config.get().general.serverName || 'Eagle Engine');
  const label = encodeURIComponent(issuer) + ':' + encodeURIComponent(username);
  const uri = 'otpauth://totp/' + label + '?secret=' + secret + '&issuer=' + encodeURIComponent(issuer) + '&algorithm=SHA1&digits=6&period=' + STEP;
  return { secret, uri, issuer, account: username, digits: 6, period: STEP };
}

async function enable(userId, code) {
  const u = await db.one('SELECT mfa_enabled, mfa_pending_enc FROM users WHERE id = ?', [userId]);
  if (!u) throw err(404, 'User not found');
  if (u.mfa_enabled) throw err(409, 'Two-step sign-in is already on');
  if (!u.mfa_pending_enc) throw err(400, 'Start the set-up first: scan the QR code, then enter the code the app shows');
  const secret = open(u.mfa_pending_enc);
  const step = matchStep(secret, code);
  if (step < 0) throw err(400, 'The code is not right. Check the phone\'s clock and enter the code shown now.');
  const codes = recoveryCodes();
  await db.query('UPDATE users SET mfa_enabled = 1, mfa_secret_enc = ?, mfa_pending_enc = NULL, mfa_last_step = ?, mfa_recovery = ?, mfa_enabled_at = UTC_TIMESTAMP(3) WHERE id = ?',
    [u.mfa_pending_enc, step, JSON.stringify(codes.map(hash)), userId]);
  return { enabled: true, recoveryCodes: codes };
}

async function disable(userId) {
  await db.query('UPDATE users SET mfa_enabled = 0, mfa_secret_enc = NULL, mfa_pending_enc = NULL, mfa_last_step = 0, mfa_recovery = NULL, mfa_enabled_at = NULL WHERE id = ?', [userId]);
}

async function newRecoveryCodes(userId) {
  const u = await db.one('SELECT mfa_enabled FROM users WHERE id = ?', [userId]);
  if (!u || !u.mfa_enabled) throw err(400, 'Two-step sign-in is off');
  const codes = recoveryCodes();
  await db.query('UPDATE users SET mfa_recovery = ? WHERE id = ?', [JSON.stringify(codes.map(hash)), userId]);
  return codes;
}

// Checks a sign-in code (6 digits from the app, or a recovery code). Returns 'totp', 'recovery' or null.
// A TOTP code is refused when its step is not newer than the last one used (no replay), and a recovery code is spent.
async function verify(userId, code) {
  const u = await db.one('SELECT mfa_enabled, mfa_secret_enc, mfa_last_step, mfa_recovery FROM users WHERE id = ?', [userId]);
  if (!u || !u.mfa_enabled || !u.mfa_secret_enc) return null;
  const c = String(code || '').trim();
  if (/^\d{3}\s?\d{3}$/.test(c)) {
    const step = matchStep(open(u.mfa_secret_enc), c.replace(/\s/g, ''));
    if (step < 0 || step <= Number(u.mfa_last_step)) return null;
    // Conditional update: two requests with the same code cannot both pass.
    const r = await db.query('UPDATE users SET mfa_last_step = ? WHERE id = ? AND mfa_last_step < ?', [step, userId, step]);
    return r.affectedRows === 1 ? 'totp' : null;
  }
  const list = parseList(u.mfa_recovery);
  const h = hash(c);
  const i = list.indexOf(h);
  if (!c || i < 0) return null;
  const left = list.slice(0, i).concat(list.slice(i + 1));
  const r = await db.query('UPDATE users SET mfa_recovery = ? WHERE id = ? AND mfa_recovery = ?', [JSON.stringify(left), userId, u.mfa_recovery]);
  return r.affectedRows === 1 ? 'recovery' : null;
}

// ---- sign-in challenges: the password was right, the code is still to come (5 minutes, 5 tries) ----
const challenges = new Map(); // sha256(token) -> { userId, client, exp, tries }
const CHALLENGE_MS = 5 * 60000;
const MAX_TRIES = 5;
function sweep() { const now = Date.now(); challenges.forEach((c, k) => { if (c.exp < now) challenges.delete(k); }); }
function challenge(userId, client) {
  sweep();
  const token = crypto.randomBytes(24).toString('base64').replace(/[+/=]/g, (ch) => ({ '+': '-', '/': '_', '=': '' })[ch]);
  challenges.set(crypto.createHash('sha256').update(token).digest('hex'), { userId, client, exp: Date.now() + CHALLENGE_MS, tries: 0 });
  return token;
}
function pending(token) {
  sweep();
  const k = crypto.createHash('sha256').update(String(token || '')).digest('hex');
  const c = challenges.get(k);
  if (!c) return null;
  return {
    userId: c.userId, client: c.client,
    fail() { c.tries++; if (c.tries >= MAX_TRIES) challenges.delete(k); return MAX_TRIES - c.tries; },
    done() { challenges.delete(k); }
  };
}

module.exports = { totp, hotp, b32encode, b32decode, matchStep, status, begin, enable, disable, newRecoveryCodes, verify, challenge, pending, STEP };
