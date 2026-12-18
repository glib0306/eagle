'use strict';
// Authentication (sessions, login throttling) and authorization (permission checks, network filter).
const crypto = require('crypto');
const db = require('../core/db');
const config = require('../core/config');
const netutil = require('../core/netutil');
const passwords = require('./passwords');
const audit = require('./audit');
const { HttpError } = require('../core/errors');

const COOKIE = 'eagle_session';
const userCache = new Map(); // userId -> { user, at }
const sessionTouch = new Map(); // tokenHash -> last touch ms

function sha256(s) { return crypto.createHash('sha256').update(s).digest('hex'); }

function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

function tokenFrom(req) {
  const h = req.headers.authorization;
  if (h && /^Bearer\s+/i.test(h)) return { token: h.replace(/^Bearer\s+/i, '').trim(), viaCookie: false };
  const c = parseCookies(req.headers.cookie)[COOKIE];
  if (c) return { token: c, viaCookie: true };
  if (req.wsToken) return { token: req.wsToken, viaCookie: false };
  return null;
}

const { EFFECTIVE_ROLES: ER } = require('./roles-sql');

async function loadUser(userId) {
  const hit = userCache.get(userId);
  if (hit && Date.now() - hit.at < 15000) return hit.user;
  const u = await db.one('SELECT id, username, display_name, email, is_active, must_change_password, mfa_enabled, auth_source FROM users WHERE id = ?', [userId]);
  if (!u) return null;
  const roles = await db.query('SELECT r.id, r.code, r.name FROM ' + ER + ' ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ? AND r.is_active = 1 ORDER BY r.id', [userId]);
  const perms = await db.query('SELECT DISTINCT rp.permission_code AS code FROM ' + ER + ' ur JOIN roles r ON r.id = ur.role_id AND r.is_active = 1 JOIN role_permissions rp ON rp.role_id = ur.role_id WHERE ur.user_id = ?', [userId]);
  const user = {
    id: u.id,
    username: u.username,
    displayName: u.display_name,
    email: u.email,
    active: !!u.is_active,
    mustChangePassword: !!u.must_change_password,
    mfaEnabled: !!u.mfa_enabled,
    authSource: u.auth_source || 'local',
    roles: roles.map((r) => ({ id: r.id, code: r.code, name: r.name })),
    permissions: perms.map((p) => p.code)
  };
  user.isSystemAdmin = user.roles.some((r) => r.code === 'system_admin');
  userCache.set(userId, { user, at: Date.now() });
  return user;
}

function invalidateUser(userId) { if (userId === undefined) userCache.clear(); else userCache.delete(userId); }

function can(user, perm) {
  if (!user) return false;
  return user.isSystemAdmin || user.permissions.indexOf(perm) >= 0;
}

async function createSession(userId, req, client) {
  const token = crypto.randomBytes(32).toString('hex');
  const minutes = config.get().security.sessionTimeoutMin;
  await db.query('INSERT INTO sessions (token_hash, user_id, client, ip, user_agent, expires_at) VALUES (?, ?, ?, ?, ?, DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? MINUTE))',
    [sha256(token), userId, client || 'console', audit.clientIp(req), String(req.headers['user-agent'] || '').slice(0, 255), minutes]);
  return token;
}

async function resolveSession(token) {
  const th = sha256(token);
  const s = await db.one('SELECT id, user_id, client, expires_at FROM sessions WHERE token_hash = ? AND expires_at > UTC_TIMESTAMP(3)', [th]);
  if (!s) return null;
  const last = sessionTouch.get(th) || 0;
  if (Date.now() - last > 30000) { // sliding expiry, written at most every 30 s
    sessionTouch.set(th, Date.now());
    const minutes = config.get().security.sessionTimeoutMin;
    await db.query('UPDATE sessions SET last_seen_at = UTC_TIMESTAMP(3), expires_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? MINUTE) WHERE id = ?', [minutes, s.id]);
  }
  const user = await loadUser(s.user_id);
  if (!user || !user.active) return null;
  return { sessionId: s.id, tokenHash: th, client: s.client, user };
}

async function destroySession(token) {
  const th = sha256(token);
  sessionTouch.delete(th);
  await db.query('DELETE FROM sessions WHERE token_hash = ?', [th]);
}

async function destroyUserSessions(userId, exceptHash) {
  if (exceptHash) await db.query('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', [userId, exceptHash]);
  else await db.query('DELETE FROM sessions WHERE user_id = ?', [userId]);
}

// ---- login with throttling ----
async function login(req, username, password, client) {
  const sec = config.get().security;
  const ip = audit.clientIp(req);
  const uname = String(username || '').trim().slice(0, 64);
  const ipFails = await db.one('SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ? AND success = 0 AND created_at > DATE_SUB(UTC_TIMESTAMP(3), INTERVAL ? MINUTE)', [ip, sec.lockoutMinutes]);
  if (Number(ipFails.n) >= sec.maxLoginAttempts * 4) {
    await audit.violation(req, 'auth.login.throttled', { username: uname, details: 'Too many failed logins from this address' });
    throw new HttpError(429, 'Too many failed login attempts from this address. Try again later.');
  }
  const u = await db.one('SELECT id, username, password_hash, auth_source, is_active, mfa_enabled, locked_until, locked_until > UTC_TIMESTAMP(3) AS locked FROM users WHERE username = ?', [uname]);
  const fail = async (reason, message) => {
    await db.query('INSERT INTO login_attempts (username, ip, success) VALUES (?, ?, 0)', [uname, ip]);
    await audit.record(req, 'auth.login', { username: uname, category: 'violation', outcome: 'failure', details: reason });
    throw new HttpError(401, message || 'Invalid username or password');
  };
  const countFailure = async (id) => {
    const res = await db.one('SELECT failed_logins + 1 AS n FROM users WHERE id = ?', [id]);
    if (Number(res.n) >= sec.maxLoginAttempts) {
      await db.query('UPDATE users SET failed_logins = 0, locked_until = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? MINUTE) WHERE id = ?', [sec.lockoutMinutes, id]);
      await audit.violation(req, 'auth.account.locked', { username: uname, resourceType: 'user', resourceId: id });
    } else {
      await db.query('UPDATE users SET failed_logins = failed_logins + 1 WHERE id = ?', [id]);
    }
  };
  // Accounts from the local directory (and unknown names, when directory sign-in is on) are checked there.
  const directory = require('./directory');
  if (directory.settings().enabled && (!u || u.auth_source === 'directory')) {
    if (u && u.locked) return fail('account locked', 'Account is locked after too many failed attempts. Try again later or ask an administrator to unlock it.');
    let info;
    try { info = await directory.verify(uname, String(password || '')); } catch (e) {
      if (u && /password refused/.test(e.message)) await countFailure(u.id);
      if (!u) await passwords.dummyVerify(password);
      return fail('directory: ' + e.message, /reach|answer|closed|service account|address|allowed networks/.test(e.message) ? 'The directory server could not check the password. Try again later or ask your administrator.' : undefined);
    }
    const du = await directory.provision(uname, info);
    if (!du) return fail('directory user without an account', 'Your directory account has no Eagle IIMS account yet. Ask your administrator.');
    if (du.created) await audit.record(req, 'auth.directory.user_created', { username: uname, category: 'change', resourceType: 'user', resourceId: du.id, details: { dn: info.dn, roles: du.roles || [] } });
    if (!du.is_active) return fail('inactive account', 'Account is deactivated');
    if (du.mfa_enabled) {
      await audit.record(req, 'auth.login.mfa_challenge', { username: uname, resourceType: 'user', resourceId: du.id, details: { client: client || 'console', directory: true } });
      return { mfaRequired: true, mfaToken: require('./mfa').challenge(du.id, client || 'console') };
    }
    return finishLogin(req, { id: du.id, username: uname, auth_source: 'directory' }, client);
  }
  if (!u) { await passwords.dummyVerify(password); return fail('unknown user'); }
  if (u.locked) return fail('account locked', 'Account is locked after too many failed attempts. Try again later or ask an administrator to unlock it.');
  const ok = await passwords.verify(password, u.password_hash);
  if (!ok) {
    await countFailure(u.id);
    return fail('bad password');
  }
  if (!u.is_active) return fail('inactive account', 'Account is deactivated');
  // Two-step sign-in: the password was right; the session comes once the code from the user's app is right too.
  if (u.mfa_enabled) {
    await audit.record(req, 'auth.login.mfa_challenge', { username: uname, resourceType: 'user', resourceId: u.id, details: { client: client || 'console' } });
    return { mfaRequired: true, mfaToken: require('./mfa').challenge(u.id, client || 'console') };
  }
  return finishLogin(req, u, client);
}

// Second step: the code from the authenticator app (or a recovery code) for a challenge from login(). Wrong codes count
// like wrong passwords (the account locks after the same number of failures).
async function loginMfa(req, mfaToken, code) {
  const mfa = require('./mfa');
  const sec = config.get().security;
  const ip = audit.clientIp(req);
  const c = mfa.pending(mfaToken);
  if (!c) throw new HttpError(401, 'The sign-in has expired. Enter the user name and password again.');
  const u = await db.one('SELECT id, username, is_active, locked_until > UTC_TIMESTAMP(3) AS locked FROM users WHERE id = ?', [c.userId]);
  if (!u || !u.is_active || u.locked) { c.done(); throw new HttpError(401, u && u.locked ? 'Account is locked after too many failed attempts. Try again later or ask an administrator to unlock it.' : 'Account is deactivated'); }
  const how = await mfa.verify(u.id, code);
  if (!how) {
    const left = c.fail();
    await db.query('INSERT INTO login_attempts (username, ip, success) VALUES (?, ?, 0)', [u.username, ip]);
    const res = await db.one('SELECT failed_logins + 1 AS n FROM users WHERE id = ?', [u.id]);
    if (Number(res.n) >= sec.maxLoginAttempts) {
      await db.query('UPDATE users SET failed_logins = 0, locked_until = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? MINUTE) WHERE id = ?', [sec.lockoutMinutes, u.id]);
      await audit.violation(req, 'auth.account.locked', { username: u.username, resourceType: 'user', resourceId: u.id });
      c.done();
    } else {
      await db.query('UPDATE users SET failed_logins = failed_logins + 1 WHERE id = ?', [u.id]);
    }
    await audit.record(req, 'auth.login', { username: u.username, category: 'violation', outcome: 'failure', details: 'wrong two-step code' });
    throw new HttpError(401, left > 0 ? 'The code is not right. Enter the 6-digit code the app shows now, or a recovery code.' : 'Too many wrong codes. Enter the user name and password again.');
  }
  c.done();
  if (how === 'recovery') await audit.record(req, 'auth.mfa.recovery_used', { username: u.username, resourceType: 'user', resourceId: u.id });
  return finishLogin(req, u, c.client, how);
}

async function finishLogin(req, u, client, mfaMethod) {
  const sec = config.get().security;
  const ip = audit.clientIp(req);
  const uname = u.username;
  await db.query('UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = UTC_TIMESTAMP(3), last_login_ip = ? WHERE id = ?', [ip, u.id]);
  await db.query('INSERT INTO login_attempts (username, ip, success) VALUES (?, ?, 1)', [uname, ip]);
  if (u.auth_source !== 'directory' && await require('./password-history').expireIfOld(u.id, sec)) { invalidateUser(u.id); await audit.record(req, 'auth.password.expired', { username: uname, resourceType: 'user', resourceId: u.id }); }
  const token = await createSession(u.id, req, client);
  const user = await loadUser(u.id);
  await audit.record(req, 'auth.login', { user, category: 'login', details: mfaMethod ? { client: client || 'console', mfa: mfaMethod } : { client: client || 'console' } });
  return { token, user, client: client || 'console' };
}

// ---- middleware ----
function networkFilter(req, res, next) {
  const ip = req.socket.remoteAddress;
  const nets = config.get().network.allowedNetworks;
  if (netutil.isLoopback(ip) || nets.some((c) => netutil.ipInCidr(ip, c))) return next();
  res.status(403).json({ error: 'Address ' + netutil.normalizeIp(ip) + ' is not allowed to access Eagle Engine' });
}

function authenticate(req, res, next) {
  const t = tokenFrom(req);
  if (!t) return next(new HttpError(401, 'Authentication required'));
  // Cookie sessions must send the custom header on state-changing requests (CSRF protection).
  if (t.viaCookie && ['GET', 'HEAD', 'OPTIONS'].indexOf(req.method) < 0 && req.headers['x-requested-with'] !== 'EagleIIMS') {
    return next(new HttpError(403, 'Missing request header'));
  }
  resolveSession(t.token).then((s) => {
    if (!s) return next(new HttpError(401, 'Session expired. Please sign in again.'));
    req.user = s.user;
    req.session = s;
    req.token = t.token;
    next();
  }).catch(next);
}

function requirePerm() {
  const perms = Array.prototype.slice.call(arguments);
  const check = function (req, res, next) {
    if (perms.every((p) => can(req.user, p))) return next();
    audit.violation(req, 'auth.permission.denied', { details: { method: req.method, path: req.originalUrl, required: perms } });
    next(new HttpError(403, 'You do not have permission: ' + perms.join(', ')));
  };
  check.perms = perms; // read by the API reference (api/docs.js)
  return check;
}

function setCookie(res, token, req) {
  const parts = [COOKIE + '=' + (token || ''), 'Path=/', 'HttpOnly', 'SameSite=Strict'];
  if (!token) parts.push('Max-Age=0');
  if (req && req.secure) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

async function purgeExpired() {
  await db.query('DELETE FROM sessions WHERE expires_at < UTC_TIMESTAMP(3)');
  await db.query('DELETE FROM login_attempts WHERE created_at < DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 30 DAY)');
}

async function onlineUsers() {
  const r = await db.one('SELECT COUNT(DISTINCT user_id) AS n FROM sessions WHERE expires_at > UTC_TIMESTAMP(3)');
  return Number(r.n);
}

module.exports = {
  COOKIE, sha256, parseCookies, tokenFrom, loadUser, invalidateUser, can, createSession, resolveSession, destroySession,
  destroyUserSessions, login, loginMfa, networkFilter, authenticate, requirePerm, setCookie, purgeExpired, onlineUsers
};
