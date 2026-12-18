'use strict';
// Sign-in of the Eagle IIMS IDE on the computer Eagle Engine runs on, without a password.
// Only a program that can read this installation's secrets (config/secrets.json, readable only by the Windows user
// that installed it) knows the key; it answers a one-time challenge with HMAC(key, nonce). The request must come
// from this computer (the socket address, never a header). The account is the one chosen in the security policy
// (security.ideLocalUser; empty: the first active system administrator). Roles, the license and the audit log
// apply exactly as for a password sign-in.
const crypto = require('crypto');
const db = require('../core/db');
const config = require('../core/config');
const audit = require('./audit');
const { HttpError } = require('../core/errors');

const CONTEXT = 'eagle-ide-local-signin-v1';
const TTL_MS = 60000;
const challenges = new Map(); // nonce -> expiry

function key() {
  const s = config.loadSecrets();
  if (!s || !s.masterKey) return null;
  return crypto.createHmac('sha256', s.masterKey).update(CONTEXT).digest();
}
function proofOf(k, nonce) { return crypto.createHmac('sha256', k).update(String(nonce)).digest('hex'); }

function fromThisComputer(req) {
  const ip = audit.clientIp(req);
  return ip === '127.0.0.1' || ip === '::1' || /^127\./.test(String(ip || ''));
}
function enabled() { return config.get().security.ideLocalSignIn !== false; }

// GET: whether local sign-in is offered to this caller, with a fresh one-time challenge.
function challenge(req) {
  if (!enabled() || !fromThisComputer(req) || !key()) return { enabled: false };
  const now = Date.now();
  challenges.forEach((exp, n) => { if (exp < now) challenges.delete(n); });
  if (challenges.size > 50) challenges.delete(challenges.keys().next().value);
  const nonce = crypto.randomBytes(24).toString('hex');
  challenges.set(nonce, now + TTL_MS);
  return { enabled: true, nonce };
}

async function account() {
  const name = String(config.get().security.ideLocalUser || '').trim();
  if (name) return db.one('SELECT id, username, is_active, locked_until > UTC_TIMESTAMP(3) AS locked FROM users WHERE username = ?', [name]);
  return db.one("SELECT u.id, u.username, u.is_active, u.locked_until > UTC_TIMESTAMP(3) AS locked FROM users u JOIN " + require('./roles-sql').EFFECTIVE_ROLES + " ur ON ur.user_id = u.id " +
    "JOIN roles r ON r.id = ur.role_id AND r.is_active = 1 AND r.code = 'system_admin' WHERE u.is_active = 1 ORDER BY u.id LIMIT 1");
}

// POST { nonce, proof }: a session for the chosen account (client 'ide').
async function signIn(req, nonce, proof) {
  const auth = require('./auth');
  const refuse = async (status, reason, message) => {
    await audit.violation(req, 'auth.login.local', { details: reason });
    throw new HttpError(status, message);
  };
  if (!enabled()) throw new HttpError(403, 'Sign-in on this computer is turned off in the security policy. Sign in with a password.');
  if (!fromThisComputer(req)) return refuse(403, 'not from this computer', 'Sign-in without a password works only on the computer Eagle Engine runs on.');
  const k = key();
  const exp = challenges.get(String(nonce || ''));
  challenges.delete(String(nonce || ''));
  if (!k || !exp || exp < Date.now()) return refuse(401, 'unknown or expired challenge', 'The sign-in challenge expired. Try again.');
  const want = Buffer.from(proofOf(k, nonce)); const got = Buffer.from(String(proof || ''));
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return refuse(401, 'wrong proof', 'This program cannot sign in without a password.');
  const u = await account();
  const chosen = String(config.get().security.ideLocalUser || '').trim();
  if (!u) throw new HttpError(403, chosen ? 'The account "' + chosen + '" chosen for sign-in on this computer does not exist. Sign in with a password.' : 'No active system administrator account exists yet. Sign in with a password.');
  if (!u.is_active) throw new HttpError(403, 'The account "' + u.username + '" is deactivated. Sign in with a password.');
  if (u.locked) throw new HttpError(403, 'The account "' + u.username + '" is locked. Try again later or sign in as another user.');
  const ip = audit.clientIp(req);
  await db.query('UPDATE users SET last_login_at = UTC_TIMESTAMP(3), last_login_ip = ? WHERE id = ?', [ip, u.id]);
  await db.query('INSERT INTO login_attempts (username, ip, success) VALUES (?, ?, 1)', [u.username, ip]);
  const token = await auth.createSession(u.id, req, 'ide');
  const user = await auth.loadUser(u.id);
  await audit.record(req, 'auth.login', { user, category: 'login', details: { client: 'ide', method: 'this computer (no password)' } });
  return { token, user };
}

module.exports = { challenge, signIn, proofOf, CONTEXT };
