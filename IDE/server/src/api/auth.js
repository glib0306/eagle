'use strict';
const express = require('express');
const db = require('../core/db');
const config = require('../core/config');
const auth = require('../security/auth');
const audit = require('../security/audit');
const passwords = require('../security/passwords');
const history = require('../security/password-history');
const { wrap, HttpError } = require('../core/errors');

const r = express.Router();

// POST /api/auth/login { username, password, client? } -> sets HttpOnly cookie; returns token for non-browser clients.
r.post('/login', wrap(async (req, res) => {
  const b = req.body || {};
  if (!b.username || !b.password) throw new HttpError(400, 'Username and password are required');
  // Clients: the Eagle IIMS IDE, the App Runtime, API callers, and browsers (cookie session, the default). Any other
  // program name is refused, so a retired program cannot sign in at all.
  const clients = ['console', 'ide', 'runtime', 'api'];
  if (b.client !== undefined && clients.indexOf(b.client) < 0) throw new HttpError(400, 'Unknown client: ' + String(b.client).slice(0, 40));
  const client = b.client || 'console';
  const result = await auth.login(req, b.username, b.password, client);
  if (result.mfaRequired) { res.json({ mfaRequired: true, mfaToken: result.mfaToken }); return; }
  if (client === 'console') auth.setCookie(res, result.token, req);
  res.json({ user: result.user, token: client === 'console' ? undefined : result.token, expiresInMin: config.get().security.sessionTimeoutMin });
}));

// Second sign-in step when two-step sign-in is on: { mfaToken (from /login), code (6 digits or a recovery code) }.
r.post('/mfa', wrap(async (req, res) => {
  const b = req.body || {};
  if (!b.mfaToken || !b.code) throw new HttpError(400, 'The code is required');
  const result = await auth.loginMfa(req, String(b.mfaToken), String(b.code));
  if (result.client === 'console') auth.setCookie(res, result.token, req);
  res.json({ user: result.user, token: result.client === 'console' ? undefined : result.token, expiresInMin: config.get().security.sessionTimeoutMin });
}));

// Two-step sign-in of the signed-in user: status, set-up (secret + otpauth URI for the QR code), turning it on with a
// code from the app (returns the recovery codes once), new recovery codes, and turning it off (needs the password).
const mfa = () => require('../security/mfa');
async function checkPassword(req, password) {
  const u = await db.one('SELECT password_hash, auth_source FROM users WHERE id = ?', [req.user.id]);
  // A directory account proves its password to the directory.
  let good = false;
  if (u.auth_source === 'directory') { try { await require('../security/directory').verify(req.user.username, String(password || '')); good = true; } catch (e) { good = false; } }
  else good = await passwords.verify(String(password || ''), u.password_hash);
  if (!good) {
    await audit.violation(req, 'auth.mfa.change', { details: 'Wrong current password' });
    throw new HttpError(400, 'Current password is incorrect');
  }
}
r.get('/mfa', auth.authenticate, wrap(async (req, res) => res.json(await mfa().status(req.user.id))));
r.post('/mfa/setup', auth.authenticate, wrap(async (req, res) => {
  await checkPassword(req, (req.body || {}).password);
  res.json(await mfa().begin(req.user.id, req.user.username));
}));
r.post('/mfa/enable', auth.authenticate, wrap(async (req, res) => {
  const out = await mfa().enable(req.user.id, (req.body || {}).code);
  auth.invalidateUser(req.user.id);
  await audit.change(req, 'auth.mfa.enable', { resourceType: 'user', resourceId: req.user.id });
  res.json(out);
}));
r.post('/mfa/recovery', auth.authenticate, wrap(async (req, res) => {
  await checkPassword(req, (req.body || {}).password);
  const codes = await mfa().newRecoveryCodes(req.user.id);
  await audit.change(req, 'auth.mfa.recovery_codes', { resourceType: 'user', resourceId: req.user.id });
  res.json({ recoveryCodes: codes });
}));
r.post('/mfa/disable', auth.authenticate, wrap(async (req, res) => {
  await checkPassword(req, (req.body || {}).password);
  await mfa().disable(req.user.id);
  auth.invalidateUser(req.user.id);
  await audit.change(req, 'auth.mfa.disable', { resourceType: 'user', resourceId: req.user.id });
  res.json({ enabled: false });
}));

// The Eagle IIMS IDE on the computer Eagle Engine runs on: a one-time challenge, answered with the installation's key
// (security/local-signin.js); no password. GET says whether it is offered to the caller.
r.get('/local', (req, res) => res.json(require('../security/local-signin').challenge(req)));
r.post('/local', wrap(async (req, res) => {
  const b = req.body || {};
  const result = await require('../security/local-signin').signIn(req, b.nonce, b.proof);
  res.json({ user: result.user, token: result.token, expiresInMin: config.get().security.sessionTimeoutMin });
}));

r.post('/logout', auth.authenticate, wrap(async (req, res) => {
  await auth.destroySession(req.token);
  auth.setCookie(res, null, req);
  await audit.record(req, 'auth.logout', { category: 'login' });
  res.json({ ok: true });
}));

r.get('/me', auth.authenticate, (req, res) => res.json({ user: req.user, policy: { sessionTimeoutMin: config.get().security.sessionTimeoutMin } }));

r.post('/password', auth.authenticate, wrap(async (req, res) => {
  const b = req.body || {};
  const u = await db.one('SELECT password_hash, auth_source FROM users WHERE id = ?', [req.user.id]);
  if (u && u.auth_source === 'directory') throw new HttpError(409, 'Your password is kept in the directory: change it there');
  if (!(await passwords.verify(b.currentPassword || '', u.password_hash))) {
    await audit.violation(req, 'auth.password.change', { details: 'Wrong current password' });
    throw new HttpError(400, 'Current password is incorrect');
  }
  const errs = passwords.checkPolicy(b.newPassword, config.get().security, req.user.username);
  if (b.newPassword === b.currentPassword) errs.push('New password must be different from the current password');
  else if (!errs.length && await history.reused(req.user.id, b.newPassword, config.get().security)) errs.push('Choose a password you have not used recently (the last ' + config.get().security.passwordHistory + ' cannot be reused)');
  if (errs.length) throw new HttpError(400, errs.join('. '), errs);
  await history.remember(req.user.id, u.password_hash, config.get().security);
  await db.query('UPDATE users SET password_hash = ?, must_change_password = 0, password_changed_at = UTC_TIMESTAMP(3) WHERE id = ?', [await passwords.hash(b.newPassword), req.user.id]);
  await auth.destroyUserSessions(req.user.id, req.session.tokenHash);
  auth.invalidateUser(req.user.id);
  await audit.change(req, 'auth.password.change', { resourceType: 'user', resourceId: req.user.id });
  res.json({ ok: true });
}));

module.exports = r;
