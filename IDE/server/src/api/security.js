'use strict';
// System & Security: users, roles, permissions, security policy, license information.
// Privilege escalation rules: a user can only grant roles whose permissions they hold themselves,
// cannot change their own roles, and the last active System Administrator cannot be removed.
const express = require('express');
const fs = require('fs');
const db = require('../core/db');
const config = require('../core/config');
const paths = require('../core/paths');
const netutil = require('../core/netutil');
const metrics = require('../core/metrics');
const runtimeEnv = require('../core/runtime-env');
const auth = require('../security/auth');
const audit = require('../security/audit');
const passwords = require('../security/passwords');
const history = require('../security/password-history');
const { wrap, badRequest, notFound, conflict, HttpError } = require('../core/errors');
const SERVER_VERSION = require('../../package.json').version;

const r = express.Router();
const P = auth.requirePerm;

async function rolePerms(roleIds) {
  if (!roleIds.length) return [];
  return (await db.query('SELECT DISTINCT permission_code AS c FROM role_permissions WHERE role_id IN (?)', [roleIds])).map((x) => x.c);
}

async function assertCanGrant(user, roleIds) {
  if (user.isSystemAdmin) return;
  const roles = roleIds.length ? await db.query('SELECT code FROM roles WHERE id IN (?)', [roleIds]) : [];
  if (roles.some((x) => x.code === 'system_admin')) throw new HttpError(403, 'Only a System Administrator can grant the System Administrator role');
  const missing = (await rolePerms(roleIds)).filter((p) => user.permissions.indexOf(p) < 0);
  if (missing.length) throw new HttpError(403, 'You cannot grant permissions you do not have: ' + missing.join(', '));
}

async function hasAdminRole(id) {
  return (await db.query("SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ? AND r.code = 'system_admin'", [id])).length > 0;
}

async function activeAdminCount(excludeUserId) {
  const row = await db.one(`SELECT COUNT(DISTINCT u.id) AS n FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
    WHERE r.code = 'system_admin' AND u.is_active = 1 AND u.id <> ?`, [excludeUserId || 0]);
  return Number(row.n);
}

// ---- overview ----
r.get('/security/overview', P('server.view'), wrap(async (req, res) => {
  const c = await db.one(`SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM users WHERE is_active = 1) AS activeUsers,
    (SELECT COUNT(*) FROM roles) AS roles, (SELECT COUNT(*) FROM permissions) AS permissions,
    (SELECT COUNT(*) FROM users WHERE locked_until > UTC_TIMESTAMP(3)) AS locked,
    (SELECT COUNT(*) FROM audit_log WHERE created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 24 HOUR)) AS audit24h,
    (SELECT COUNT(*) FROM audit_log WHERE category = 'violation' AND created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 24 HOUR)) AS violations24h`);
  const env = await runtimeEnv.detect();
  const secretsOk = fs.existsSync(paths.SECRETS_FILE) && !!(config.loadSecrets() || {}).masterKey;
  const nets = config.get().network.allowedNetworks;
  const lanOnly = nets.every(netutil.isPrivateNetwork);
  res.json({
    system: { eagleEngine: 'v' + SERVER_VERSION, env: env.items },
    counts: { users: Number(c.users), activeUsers: Number(c.activeUsers), roles: Number(c.roles), permissions: Number(c.permissions), lockedUsers: Number(c.locked) },
    status: [
      { id: 'auth', name: 'User Authentication', active: true, detail: 'Session timeout ' + config.get().security.sessionTimeoutMin + ' min, lockout after ' + config.get().security.maxLoginAttempts + ' failures' },
      { id: 'rbac', name: 'Access Control (RBAC)', active: Number(c.permissions) > 0, detail: c.roles + ' roles, ' + c.permissions + ' permissions' },
      { id: 'encryption', name: 'Data Encryption', active: secretsOk, detail: 'Passwords hashed with scrypt; secrets stored in a protected file outside BizDB' },
      { id: 'audit', name: 'Audit Logging', active: true, detail: c.audit24h + ' records in 24 h (append-only)' },
      { id: 'protection', name: 'System Protection', active: lanOnly, detail: lanOnly ? 'Only local/LAN networks are allowed' : 'Non-private networks are allowed: ' + nets.join(', ') }
    ],
    violations24h: Number(c.violations24h),
    resources: metrics.current()
  });
}));

// ---- users ----
function presentUser(u, roles) {
  return { id: u.id, username: u.username, displayName: u.display_name, email: u.email, active: !!u.is_active, locked: !!u.locked, lockedUntil: u.locked_until,
    mustChangePassword: !!u.must_change_password, lastLoginAt: u.last_login_at, lastLoginIp: u.last_login_ip, createdAt: u.created_at, roles: roles || [], online: !!u.online };
}

r.get('/users', P('users.view'), wrap(async (req, res) => {
  const users = await db.query(`SELECT u.*, u.locked_until > UTC_TIMESTAMP(3) AS locked,
    EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = u.id AND s.expires_at > UTC_TIMESTAMP(3)) AS online FROM users u ORDER BY u.username`);
  const roles = await db.query('SELECT ur.user_id, r.id, r.code, r.name FROM user_roles ur JOIN roles r ON r.id = ur.role_id');
  res.json({ items: users.map((u) => presentUser(u, roles.filter((x) => x.user_id === u.id).map((x) => ({ id: x.id, code: x.code, name: x.name })))) });
}));

function userFields(b, creating) {
  const o = { username: String(b.username || '').trim(), display_name: String(b.displayName || '').trim().slice(0, 128), email: b.email ? String(b.email).trim().slice(0, 191) : null };
  if (creating && !/^[A-Za-z0-9_.-]{3,64}$/.test(o.username)) throw badRequest('Username must be 3-64 characters: letters, digits, _ . -');
  if (!o.display_name) throw badRequest('Display name is required');
  if (o.email && !/^[^@\s]+@[^@\s]+$/.test(o.email)) throw badRequest('Invalid email address');
  const roleIds = Array.isArray(b.roleIds) ? b.roleIds.map(Number).filter(Boolean) : [];
  return { o, roleIds };
}

r.post('/users', P('users.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const { o, roleIds } = userFields(b, true);
  await assertCanGrant(req.user, roleIds);
  const errs = passwords.checkPolicy(b.password, config.get().security, o.username);
  if (errs.length) throw badRequest(errs.join('. '), errs);
  const hash = await passwords.hash(b.password);
  const id = await db.transaction(async (tx) => {
    let ins;
    try { ins = await tx.query('INSERT INTO users (username, display_name, email, password_hash, must_change_password, password_changed_at) VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(3))', [o.username, o.display_name, o.email, hash, b.mustChangePassword === false ? 0 : 1]); }
    catch (e) { if (e.code === 'ER_DUP_ENTRY') throw conflict('User ' + o.username + ' already exists'); throw e; }
    for (const rid of roleIds) await tx.query('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)', [ins.insertId, rid]);
    return ins.insertId;
  });
  await audit.change(req, 'user.create', { resourceType: 'user', resourceId: o.username, details: { roleIds } });
  res.status(201).json({ id });
}));

r.put('/users/:id(\\d+)', P('users.manage'), wrap(async (req, res) => {
  const id = Number(req.params.id);
  const u = await db.one('SELECT * FROM users WHERE id = ?', [id]);
  if (!u) throw notFound('User');
  const { o, roleIds } = userFields(req.body || {}, false);
  const current = (await db.query('SELECT role_id FROM user_roles WHERE user_id = ?', [id])).map((x) => x.role_id).sort();
  const rolesChanged = JSON.stringify(current) !== JSON.stringify(roleIds.slice().sort());
  if (rolesChanged) {
    if (id === req.user.id) throw new HttpError(403, 'You cannot change your own roles');
    await assertCanGrant(req.user, roleIds.filter((x) => current.indexOf(x) < 0));
    const targetIsAdmin = await hasAdminRole(id);
    if (targetIsAdmin && !req.user.isSystemAdmin) throw new HttpError(403, 'Only a System Administrator can change another administrator');
    const adminRole = await db.one("SELECT id FROM roles WHERE code = 'system_admin'");
    if (targetIsAdmin && roleIds.indexOf(adminRole.id) < 0 && u.is_active && (await activeAdminCount(id)) === 0) throw conflict('The last active System Administrator must keep that role');
  }
  await db.transaction(async (tx) => {
    await tx.query('UPDATE users SET display_name = ?, email = ? WHERE id = ?', [o.display_name, o.email, id]);
    if (rolesChanged) {
      await tx.query('DELETE FROM user_roles WHERE user_id = ?', [id]);
      for (const rid of roleIds) await tx.query('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)', [id, rid]);
    }
  });
  auth.invalidateUser(id);
  await audit.change(req, 'user.update', { resourceType: 'user', resourceId: u.username, details: rolesChanged ? { roleIds } : undefined });
  res.json({ ok: true });
}));

r.post('/users/:id(\\d+)/:action(activate|deactivate|unlock|reset-password)', P('users.manage'), wrap(async (req, res) => {
  const id = Number(req.params.id);
  const u = await db.one('SELECT * FROM users WHERE id = ?', [id]);
  if (!u) throw notFound('User');
  const a = req.params.action;
  const targetIsAdmin = await hasAdminRole(id);
  if (targetIsAdmin && !req.user.isSystemAdmin) throw new HttpError(403, 'Only a System Administrator can manage another administrator');
  if (a === 'deactivate') {
    if (id === req.user.id) throw conflict('You cannot deactivate your own account');
    if (targetIsAdmin && (await activeAdminCount(id)) === 0) throw conflict('The last active System Administrator cannot be deactivated');
    await db.query('UPDATE users SET is_active = 0 WHERE id = ?', [id]);
    await auth.destroyUserSessions(id);
  } else if (a === 'activate') {
    await db.query('UPDATE users SET is_active = 1 WHERE id = ?', [id]);
  } else if (a === 'unlock') {
    await db.query('UPDATE users SET locked_until = NULL, failed_logins = 0 WHERE id = ?', [id]);
  } else {
    const pw = (req.body || {}).password;
    const errs = passwords.checkPolicy(pw, config.get().security, u.username);
    if (!errs.length && await history.reused(id, pw, config.get().security)) errs.push('This password was used recently by the user; choose another');
    if (errs.length) throw badRequest(errs.join('. '), errs);
    await history.remember(id, u.password_hash, config.get().security);
    await db.query('UPDATE users SET password_hash = ?, must_change_password = 1, password_changed_at = UTC_TIMESTAMP(3), locked_until = NULL, failed_logins = 0 WHERE id = ?', [await passwords.hash(pw), id]);
    await auth.destroyUserSessions(id);
  }
  auth.invalidateUser(id);
  await audit.change(req, 'user.' + a, { resourceType: 'user', resourceId: u.username });
  res.json({ ok: true });
}));

// ---- roles & permissions ----
r.get('/permissions', P('users.view'), wrap(async (req, res) => {
  res.json({ items: await db.query('SELECT code, module, description, package_name AS packageName FROM permissions ORDER BY package_name IS NOT NULL, module, code') });
}));

r.get('/roles', P('users.view'), wrap(async (req, res) => {
  const roles = await db.query('SELECT r.*, (SELECT COUNT(*) FROM user_roles ur WHERE ur.role_id = r.id) AS users FROM roles r ORDER BY r.is_system DESC, r.name');
  const perms = await db.query('SELECT role_id, permission_code FROM role_permissions');
  res.json({ items: roles.map((x) => ({ id: x.id, code: x.code, name: x.name, description: x.description, system: !!x.is_system, active: x.is_active === undefined ? true : !!x.is_active, users: Number(x.users), createdAt: x.created_at, updatedAt: x.updated_at, permissions: perms.filter((p) => p.role_id === x.id).map((p) => p.permission_code) })) });
}));

async function roleFields(b, req) {
  const o = { name: String(b.name || '').trim().slice(0, 128), description: b.description ? String(b.description).slice(0, 255) : null };
  if (!o.name) throw badRequest('Role name is required');
  const perms = Array.isArray(b.permissions) ? b.permissions.map(String) : [];
  const known = (await db.query('SELECT code FROM permissions')).map((x) => x.code);
  const unknown = perms.filter((p) => known.indexOf(p) < 0);
  if (unknown.length) throw badRequest('Unknown permissions: ' + unknown.join(', '));
  if (!req.user.isSystemAdmin) {
    const missing = perms.filter((p) => req.user.permissions.indexOf(p) < 0);
    if (missing.length) throw new HttpError(403, 'You cannot assign permissions you do not have: ' + missing.join(', '));
  }
  return { o, perms };
}

r.post('/roles', P('roles.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const code = String(b.code || '').trim();
  if (!/^[a-z][a-z0-9_]{1,63}$/.test(code)) throw badRequest('Role code must be lowercase letters, digits and _');
  const { o, perms } = await roleFields(b, req);
  const id = await db.transaction(async (tx) => {
    let ins;
    try { ins = await tx.query('INSERT INTO roles (code, name, description, is_system) VALUES (?, ?, ?, 0)', [code, o.name, o.description]); }
    catch (e) { if (e.code === 'ER_DUP_ENTRY') throw conflict('Role ' + code + ' already exists'); throw e; }
    for (const p of perms) await tx.query('INSERT INTO role_permissions (role_id, permission_code) VALUES (?, ?)', [ins.insertId, p]);
    return ins.insertId;
  });
  await audit.change(req, 'role.create', { resourceType: 'role', resourceId: code, details: { permissions: perms } });
  res.status(201).json({ id });
}));

r.put('/roles/:id(\\d+)', P('roles.manage'), wrap(async (req, res) => {
  const role = await db.one('SELECT * FROM roles WHERE id = ?', [req.params.id]);
  if (!role) throw notFound('Role');
  if (role.code === 'system_admin') throw conflict('The System Administrator role always has every permission');
  const { o, perms } = await roleFields(req.body || {}, req);
  const mine = req.user.roles.some((x) => x.id === role.id);
  if (mine && !req.user.isSystemAdmin) throw new HttpError(403, 'You cannot change a role you hold');
  await db.transaction(async (tx) => {
    await tx.query('UPDATE roles SET name = ?, description = ? WHERE id = ?', [o.name, o.description, role.id]);
    await tx.query('DELETE FROM role_permissions WHERE role_id = ?', [role.id]);
    for (const p of perms) await tx.query('INSERT INTO role_permissions (role_id, permission_code) VALUES (?, ?)', [role.id, p]);
  });
  auth.invalidateUser();
  await audit.change(req, 'role.update', { resourceType: 'role', resourceId: role.code, details: { permissions: perms } });
  res.json({ ok: true });
}));

// A disabled role stays assigned but grants nothing until it is enabled again.
r.post('/roles/:id(\\d+)/:action(enable|disable)', P('roles.manage'), wrap(async (req, res) => {
  const role = await db.one('SELECT * FROM roles WHERE id = ?', [req.params.id]);
  if (!role) throw notFound('Role');
  const on = req.params.action === 'enable';
  if (!on && role.code === 'system_admin') throw conflict('The System Administrator role cannot be disabled');
  if (!on && req.user.roles.some((x) => x.id === role.id)) throw new HttpError(403, 'You cannot disable a role you hold');
  await db.query('UPDATE roles SET is_active = ? WHERE id = ?', [on ? 1 : 0, role.id]);
  auth.invalidateUser();
  await audit.change(req, 'role.' + req.params.action, { resourceType: 'role', resourceId: role.code });
  res.json({ ok: true, active: on });
}));

r.delete('/roles/:id(\\d+)', P('roles.manage'), wrap(async (req, res) => {
  const role = await db.one('SELECT r.*, (SELECT COUNT(*) FROM user_roles ur WHERE ur.role_id = r.id) AS users FROM roles r WHERE r.id = ?', [req.params.id]);
  if (!role) throw notFound('Role');
  if (role.is_system) throw conflict('Default roles cannot be deleted');
  if (Number(role.users)) throw conflict('Role is assigned to ' + role.users + ' user(s)');
  await db.query('DELETE FROM roles WHERE id = ?', [role.id]);
  await audit.change(req, 'role.delete', { resourceType: 'role', resourceId: role.code });
  res.json({ ok: true });
}));

// ---- security policy ----
r.get('/security/policy', P('settings.view'), (req, res) => res.json({ security: config.get().security, network: config.get().network }));

r.put('/security/policy', P('security.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const c = config.get();
  const patch = { security: Object.assign({}, c.security, b.security || {}) };
  if (b.network) patch.network = Object.assign({}, c.network, b.network);
  // Never let a policy change lock out the computer Eagle Engine runs on.
  if (patch.network && !patch.network.allowedNetworks.some((n) => netutil.ipInCidr('127.0.0.1', n))) patch.network.allowedNetworks.unshift('127.0.0.0/8');
  const out = config.update(patch);
  await audit.change(req, 'security.policy', { details: patch });
  res.json({ security: out.config.security, network: out.config.network, restartRequired: out.restartRequired });
}));

// ---- sessions ----
r.get('/sessions', P('users.view'), wrap(async (req, res) => {
  const rows = await db.query('SELECT s.id, u.username, s.client, s.ip, s.created_at AS createdAt, s.last_seen_at AS lastSeenAt, s.expires_at AS expiresAt FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.expires_at > UTC_TIMESTAMP(3) ORDER BY s.last_seen_at DESC');
  res.json({ items: rows });
}));

r.delete('/sessions/:id(\\d+)', P('users.manage'), wrap(async (req, res) => {
  const s = await db.one('SELECT s.id, u.username FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?', [req.params.id]);
  if (!s) throw notFound('Session');
  await db.query('DELETE FROM sessions WHERE id = ?', [s.id]);
  await audit.change(req, 'session.revoke', { resourceType: 'session', resourceId: s.id, details: { username: s.username } });
  res.json({ ok: true });
}));

// ---- installation ----
// The solution this server was provisioned with (IDE Administration › Packages › Build server) and what the last start installed.
r.get('/provision', P('server.view'), wrap(async (req, res) => { res.json({ provision: require('../core/provision').info() }); }));

// This installation: product, identifiers, usage and the QR code license in force (the license itself: /license).
r.get('/installation', P('server.view'), wrap(async (req, res) => {
  const s = config.loadSecrets() || {};
  const lic = (await require('../security/license').status()).license;
  const users = await db.one('SELECT COUNT(*) AS n FROM users WHERE is_active = 1');
  const devices = await db.one('SELECT COUNT(*) AS n FROM cps_devices');
  res.json({
    product: 'Eagle IIMS 2.0 - Eagle Engine', version: SERVER_VERSION,
    serverId: config.get().general.serverId, installationId: s.installationId || null, installedAt: s.createdAt || null, host: config.hostname,
    license: lic ? lic.roleLabel + ' role' + (lic.licensee ? ' · ' + lic.licensee : '') + (lic.expires ? ' · until ' + lic.expires : '') : 'Not licensed',
    usage: { activeUsers: Number(users.n), devices: Number(devices.n) },
    thirdParty: ['MySQL Community Server 5.6.51 (GPLv2, see mysql/LICENSE)', 'Node.js', 'Express', 'ws', 'mysql2', 'React']
  });
}));

module.exports = r;
