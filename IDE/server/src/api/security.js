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
const rowaccess = require('../resources/rowaccess');
const { EFFECTIVE_ROLES: ER } = require('../security/roles-sql');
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
  return (await db.query("SELECT 1 FROM " + ER + " ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ? AND r.code = 'system_admin'", [id])).length > 0;
}

// System Administrator through a user group (kept when the role given to the user is taken away).
async function adminViaGroup(id) {
  return (await db.query("SELECT 1 FROM user_group_members gm JOIN user_group_roles gr ON gr.group_id = gm.group_id JOIN roles r ON r.id = gr.role_id WHERE gm.user_id = ? AND r.code = 'system_admin'", [id])).length > 0;
}

async function activeAdminCount(excludeUserId) {
  const row = await db.one(`SELECT COUNT(DISTINCT u.id) AS n FROM users u JOIN ${ER} ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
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
    mustChangePassword: !!u.must_change_password, mfaEnabled: !!u.mfa_enabled, lastLoginAt: u.last_login_at, lastLoginIp: u.last_login_ip, createdAt: u.created_at, roles: roles || [], online: !!u.online, groups: u.groups || [], authSource: u.auth_source || 'local', directoryDn: u.directory_dn || null };
}

r.get('/users', P('users.view'), wrap(async (req, res) => {
  const users = await db.query(`SELECT u.*, u.locked_until > UTC_TIMESTAMP(3) AS locked,
    EXISTS (SELECT 1 FROM sessions s WHERE s.user_id = u.id AND s.expires_at > UTC_TIMESTAMP(3)) AS online FROM users u ORDER BY u.username`);
  const roles = await db.query('SELECT ur.user_id, r.id, r.code, r.name FROM user_roles ur JOIN roles r ON r.id = ur.role_id');
  const groups = await db.query('SELECT gm.user_id, g.id, g.code, g.name FROM user_group_members gm JOIN user_groups g ON g.id = gm.group_id ORDER BY g.name');
  users.forEach((u) => { u.groups = groups.filter((x) => x.user_id === u.id).map((x) => ({ id: x.id, code: x.code, name: x.name })); });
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
    if (targetIsAdmin && roleIds.indexOf(adminRole.id) < 0 && !(await adminViaGroup(id)) && u.is_active && (await activeAdminCount(id)) === 0) throw conflict('The last active System Administrator must keep that role');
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

// ---- row access (user permissions): limits a user to the business rows whose column has one of the allowed values.
// Restrictions only narrow what the user's roles allow; like roles, a user cannot change their own.
r.get('/users/:id(\\d+)/row-access', P('users.view'), wrap(async (req, res) => {
  const u = await db.one('SELECT username FROM users WHERE id = ?', [Number(req.params.id)]);
  if (!u) throw notFound('User');
  res.json({ username: u.username, items: await rowaccess.list(u.username) });
}));

r.put('/users/:id(\\d+)/row-access', P('users.manage'), wrap(async (req, res) => {
  const id = Number(req.params.id);
  const u = await db.one('SELECT username FROM users WHERE id = ?', [id]);
  if (!u) throw notFound('User');
  if (id === req.user.id) throw new HttpError(403, 'You cannot change your own row access');
  if ((await hasAdminRole(id)) && !req.user.isSystemAdmin) throw new HttpError(403, 'Only a System Administrator can change another administrator');
  const items = await rowaccess.replace(u.username, (req.body || {}).items);
  await audit.change(req, 'user.row_access', { resourceType: 'user', resourceId: u.username, details: { items: items.map((x) => x.column + '=' + x.value + (x.tables.length ? ' (' + x.tables.join(',') + ')' : '')) } });
  res.json({ username: u.username, items });
}));

// Turns off a user's two-step sign-in (the phone was lost and the recovery codes too). The user sets it up again.
r.delete('/users/:id(\\d+)/mfa', P('users.manage'), wrap(async (req, res) => {
  const id = Number(req.params.id);
  const u = await db.one('SELECT username, mfa_enabled FROM users WHERE id = ?', [id]);
  if (!u) throw notFound('User');
  if (id === req.user.id) throw new HttpError(403, 'Turn off your own two-step sign-in in your account, with your password');
  if ((await hasAdminRole(id)) && !req.user.isSystemAdmin) throw new HttpError(403, 'Only a System Administrator can change another administrator');
  await require('../security/mfa').disable(id);
  auth.invalidateUser(id);
  await audit.change(req, 'user.mfa.reset', { resourceType: 'user', resourceId: u.username, details: { wasEnabled: !!u.mfa_enabled } });
  res.json({ enabled: false });
}));

// Columns of the business tables a restriction can use, and the values one of them has (from the table named like
// the column when there is one (table warehouse for column warehouse or warehouse_id), else from the tables that have it).
r.get('/row-access/columns', P('users.view'), wrap(async (req, res) => {
  const rows = await db.query("SELECT COLUMN_NAME AS col, TABLE_NAME AS tbl FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'app\\_%' ORDER BY COLUMN_NAME, TABLE_NAME");
  const by = new Map();
  rows.forEach((x) => { if (!by.has(x.col)) by.set(x.col, []); by.get(x.col).push(x.tbl.slice(4)); });
  // Useful columns: shared by several tables, or a link to a table (named like it: warehouse, warehouse_id); not keys
  // and audit columns.
  const names = new Set(rows.map((x) => x.tbl.slice(4)));
  const skip = ['id', 'created_at', 'updated_at', 'created_by', 'updated_by'];
  const link = (c) => names.has(c) || (/_id$/.test(c) && names.has(c.slice(0, -3)));
  res.json({ items: Array.from(by, ([column, tables]) => ({ column, tables })).filter((c) => skip.indexOf(c.column) < 0 && (c.tables.length > 1 || link(c.column))) });
}));

r.get('/row-access/values', P('users.view'), wrap(async (req, res) => {
  const col = String(req.query.column || '');
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(col)) throw badRequest('Give a column');
  const q = (x) => '`' + x + '`';
  let values = [];
  let master = [];
  let masterTable = null;
  for (const name of [col].concat(/_id$/.test(col) ? [col.slice(0, -3)] : [])) {
    master = await db.query("SELECT COLUMN_NAME AS col FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_KEY = 'PRI'", ['app_' + name]);
    if (master.length === 1) { masterTable = 'app_' + name; break; }
  }
  if (masterTable) values = (await db.query('SELECT ' + q(master[0].col) + ' AS v FROM ' + q(masterTable) + ' ORDER BY 1 LIMIT 500')).map((x) => x.v);
  else {
    const tabs = await db.query("SELECT TABLE_NAME AS tbl FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'app\\_%' AND COLUMN_NAME = ? LIMIT 10", [col]);
    const set = new Set();
    for (const t of tabs) (await db.query('SELECT DISTINCT ' + q(col) + ' AS v FROM ' + q(t.tbl) + ' WHERE ' + q(col) + ' IS NOT NULL LIMIT 500')).forEach((x) => set.add(x.v));
    values = Array.from(set).sort().slice(0, 500);
  }
  res.json({ column: col, values: values.filter((v) => v !== null && v !== '').map(String) });
}));

// ---- local directory (LDAP) sign-in
r.get('/security/directory', P('settings.view'), (req, res) => res.json(require('../security/directory').status()));
r.put('/security/directory/password', P('settings.manage'), wrap(async (req, res) => {
  const pw = String((req.body || {}).password || '');
  if (pw.length > 500) throw badRequest('The password is too long');
  const config = require('../core/config');
  const s = config.ensureSecrets();
  if (pw) s.directoryPassword = pw; else delete s.directoryPassword;
  config.writeSecrets(s);
  await audit.change(req, 'security.directory.password', { resourceType: 'directory', resourceId: 'service', details: { set: !!pw } });
  res.json(require('../security/directory').status());
}));
// Checks a name and password against the directory without signing in: what Eagle IIMS would receive.
r.post('/security/directory/test', P('settings.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const directory = require('../security/directory');
  try {
    const info = await directory.verify(String(b.username || '').trim(), String(b.password || ''));
    await audit.record(req, 'security.directory.test', { category: 'operation', details: { username: String(b.username || ''), ok: true } });
    res.json({ ok: true, dn: info.dn, name: info.name, email: info.email, groups: info.groups, roles: directory.rolesFor(info.groups) });
  } catch (e) {
    await audit.record(req, 'security.directory.test', { category: 'operation', outcome: 'failure', details: { username: String(b.username || ''), error: e.message } });
    res.json({ ok: false, error: e.message });
  }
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
    if (u.auth_source === 'directory') throw conflict('The password of ' + u.username + ' is kept in the directory: reset it there');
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
  const roles = await db.query('SELECT r.*, (SELECT COUNT(DISTINCT ur.user_id) FROM ' + ER + ' ur WHERE ur.role_id = r.id) AS users FROM roles r ORDER BY r.is_system DESC, r.name');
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
  const role = await db.one('SELECT r.*, (SELECT COUNT(DISTINCT ur.user_id) FROM ' + ER + ' ur WHERE ur.role_id = r.id) AS users FROM roles r WHERE r.id = ?', [req.params.id]);
  if (!role) throw notFound('Role');
  if (role.is_system) throw conflict('Default roles cannot be deleted');
  if (Number(role.users)) throw conflict('Role is assigned to ' + role.users + ' user(s)');
  await db.query('DELETE FROM roles WHERE id = ?', [role.id]);
  await audit.change(req, 'role.delete', { resourceType: 'role', resourceId: role.code });
  res.json({ ok: true });
}));

// ---- security policy ----
r.get('/security/policy', P('settings.view'), (req, res) => res.json({ security: config.get().security, network: config.get().network }));

// API rate limits: the settings, refusals since the start and the clients refused in the last 10 minutes.
r.get('/security/rate-limits', P('settings.view'), (req, res) => res.json(require('../core/ratelimit').status()));
// Encrypted connections: whether HTTPS listens, on which port, the certificate (fingerprint, names, validity).
// ---- encryption at rest and key management ----
r.get('/security/encryption', P('settings.view'), wrap(async (req, res) => { res.json(await require('../security/keyring').status()); }));
// A new active key; values written before stay readable with the retired one until they are encrypted again.
r.post('/security/encryption/rotate', P('security.manage'), wrap(async (req, res) => {
  const kr = require('../security/keyring');
  const id = await kr.createKey(req.user.username);
  await audit.change(req, 'security.key.rotate', { resourceType: 'encryption_key', resourceId: String(id) });
  res.json({ active: id });
}));
r.post('/security/encryption/reencrypt', P('security.manage'), wrap(async (req, res) => {
  const out = await require('../security/keyring').reencrypt();
  await audit.change(req, 'security.key.reencrypt', { resourceType: 'encryption_key', resourceId: String(out.key), details: out });
  res.json(out);
}));

r.get('/security/tls', P('settings.view'), (req, res) => res.json(require('../core/tls').status()));
// The certificate in use (PEM), to install on client computers.
r.get('/security/tls/certificate', P('settings.view'), (req, res) => {
  const pem = require('../core/tls').certificatePem();
  if (!pem) return res.status(404).json({ error: 'HTTPS is not running' });
  res.setHeader('Content-Type', 'application/x-pem-file');
  res.setHeader('Content-Disposition', 'attachment; filename="eagle-engine.crt"');
  res.send(pem);
});

// Security scans (SRS 12.4): the installed packages against an imported advisory database (no internet), and the
// Business Scripts and plugin handlers people wrote (static analysis). Weekly by itself, or now.
r.get('/security/scan', P('settings.view'), (req, res) => {
  const d = require('../security/depscan');
  const a = d.advisories();
  res.json({ last: d.last(), advisories: { count: a.count, importedAt: a.importedAt, source: a.source }, rules: require('../security/codescan').RULES });
});
r.post('/security/scan', P('security.manage'), wrap(async (req, res) => {
  const out = await require('../security/depscan').scanAll(req.user.username);
  await audit.record(req, 'security.scan', { resourceType: 'security', resourceId: 'scan', details: { packages: out.dependencies.packages, dependencyFindings: out.dependencies.items.length, codeFindings: out.code.items.length } });
  res.json(out);
}));
// The advisory database, as a file (JSON text body); ?source= names where it came from.
r.put('/security/advisories', P('security.manage'), wrap(async (req, res) => {
  const text = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || null);
  const out = require('../security/depscan').importAdvisories(text, req.query.source || '');
  await audit.change(req, 'security.advisories.import', { resourceType: 'security', resourceId: 'advisories', details: out });
  res.json(out);
}));

// Local network discovery: on or off, its UDP port, answers given.
r.get('/security/discovery', P('settings.view'), (req, res) => res.json(require('../core/discovery').status()));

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

// ---- user groups ----
// A group gives its roles to each of its members; messages can be sent to group:<code>. The rules of roles given to
// one user hold: only roles whose permissions the editor holds, nobody changes their own roles, only a System
// Administrator changes a group that gives the System Administrator role or a member who is an administrator, and
// an active System Administrator always stays.
const GROUP_CODE = /^[A-Za-z][A-Za-z0-9_.-]{1,63}$/;
async function groupsOf(where, args) {
  const groups = await db.query('SELECT * FROM user_groups' + (where ? ' WHERE ' + where : '') + ' ORDER BY name', args || []);
  if (!groups.length) return [];
  const ids = groups.map((g) => g.id);
  const roles = await db.query('SELECT gr.group_id, r.id, r.code, r.name FROM user_group_roles gr JOIN roles r ON r.id = gr.role_id WHERE gr.group_id IN (?) ORDER BY r.name', [ids]);
  const members = await db.query('SELECT gm.group_id, u.id, u.username, u.display_name, u.is_active FROM user_group_members gm JOIN users u ON u.id = gm.user_id WHERE gm.group_id IN (?) ORDER BY u.username', [ids]);
  return groups.map((g) => ({ id: g.id, code: g.code, name: g.name, description: g.description || '', createdBy: g.created_by, createdAt: g.created_at, updatedAt: g.updated_at,
    roles: roles.filter((x) => x.group_id === g.id).map((x) => ({ id: x.id, code: x.code, name: x.name })),
    members: members.filter((x) => x.group_id === g.id).map((x) => ({ id: x.id, username: x.username, displayName: x.display_name, active: !!x.is_active })) }));
}

r.get('/user-groups', P('users.view'), wrap(async (req, res) => { res.json({ items: await groupsOf() }); }));
r.get('/user-groups/:id(\\d+)', P('users.view'), wrap(async (req, res) => {
  const g = (await groupsOf('id = ?', [req.params.id]))[0];
  if (!g) throw notFound('User group');
  res.json(g);
}));

const uniqIds = (v) => Array.from(new Set((Array.isArray(v) ? v : []).map(Number).filter((x) => x > 0)));
const minus = (a, b) => a.filter((x) => b.indexOf(x) < 0);

// Checks a change of a group (before: its roles and members; null when new) and applies it in a transaction.
async function saveGroup(req, before, b) {
  const me = req.user.id;
  const roleIds = uniqIds(b.roleIds); const memberIds = uniqIds(b.memberIds);
  if (roleIds.length && Number((await db.one('SELECT COUNT(*) AS n FROM roles WHERE id IN (?)', [roleIds])).n) !== roleIds.length) throw badRequest('Unknown role');
  if (memberIds.length && Number((await db.one('SELECT COUNT(*) AS n FROM users WHERE id IN (?)', [memberIds])).n) !== memberIds.length) throw badRequest('Unknown user');
  const was = before || { roles: [], members: [] };
  const addedRoles = minus(roleIds, was.roles); const removedRoles = minus(was.roles, roleIds);
  const addedMembers = minus(memberIds, was.members); const removedMembers = minus(was.members, memberIds);
  const rolesChanged = addedRoles.length + removedRoles.length > 0;
  // Users whose roles change: members added or removed, and every member when the group's roles change.
  const affected = Array.from(new Set(addedMembers.concat(removedMembers, rolesChanged ? was.members.concat(memberIds) : [])));
  const givesRoles = roleIds.length > 0 || was.roles.length > 0;
  if (givesRoles && affected.indexOf(me) >= 0) throw new HttpError(403, 'You cannot change your own roles');
  const adminRole = await db.one("SELECT id FROM roles WHERE code = 'system_admin'");
  if (!req.user.isSystemAdmin) {
    if (adminRole && (roleIds.indexOf(adminRole.id) >= 0 || was.roles.indexOf(adminRole.id) >= 0)) throw new HttpError(403, 'Only a System Administrator can change a group that gives the System Administrator role');
    if (givesRoles) for (const uid of affected) if (await hasAdminRole(uid)) throw new HttpError(403, 'Only a System Administrator can change another administrator');
  }
  // Roles newly given: the new roles to every member, and all the group's roles to new members.
  const granted = Array.from(new Set(addedRoles.concat(addedMembers.length ? roleIds : [])));
  await assertCanGrant(req.user, granted);
  const id = await db.transaction(async (tx) => {
    let gid = before ? before.id : null;
    if (gid) await tx.query('UPDATE user_groups SET name = ?, description = ? WHERE id = ?', [b.name, b.description, gid]);
    else {
      try { gid = (await tx.query('INSERT INTO user_groups (code, name, description, created_by) VALUES (?, ?, ?, ?)', [b.code, b.name, b.description, req.user.username])).insertId; }
      catch (e) { if (e.code === 'ER_DUP_ENTRY') throw conflict('User group ' + b.code + ' already exists'); throw e; }
    }
    if (removedRoles.length) await tx.query('DELETE FROM user_group_roles WHERE group_id = ? AND role_id IN (?)', [gid, removedRoles]);
    for (const rid of addedRoles) await tx.query('INSERT INTO user_group_roles (group_id, role_id) VALUES (?, ?)', [gid, rid]);
    if (removedMembers.length) await tx.query('DELETE FROM user_group_members WHERE group_id = ? AND user_id IN (?)', [gid, removedMembers]);
    for (const uid of addedMembers) await tx.query('INSERT INTO user_group_members (group_id, user_id) VALUES (?, ?)', [gid, uid]);
    await assertAdminStays(tx);
    return gid;
  });
  auth.invalidateUser();
  return { id, roleIds, memberIds, addedMembers, removedMembers, addedRoles, removedRoles };
}

async function assertAdminStays(tx) {
  const row = await tx.one(`SELECT COUNT(DISTINCT u.id) AS n FROM users u JOIN ${ER} ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
    WHERE r.code = 'system_admin' AND r.is_active = 1 AND u.is_active = 1`);
  if (!Number(row.n)) throw conflict('The last active System Administrator must keep that role');
}

function groupFields(b, creating) {
  const o = { code: String(b.code || '').trim(), name: String(b.name || '').trim().slice(0, 191), description: String(b.description || '').trim().slice(0, 2000), roleIds: b.roleIds, memberIds: b.memberIds };
  if (creating && !GROUP_CODE.test(o.code)) throw badRequest('Code must be 2-64 characters: a letter, then letters, digits, _ . -');
  if (!o.name) throw badRequest('Name is required');
  return o;
}
async function groupState(id) {
  const g = await db.one('SELECT * FROM user_groups WHERE id = ?', [id]);
  if (!g) throw notFound('User group');
  return { id: g.id, code: g.code, name: g.name, description: g.description || '', roles: (await db.query('SELECT role_id FROM user_group_roles WHERE group_id = ?', [id])).map((x) => x.role_id),
    members: (await db.query('SELECT user_id FROM user_group_members WHERE group_id = ?', [id])).map((x) => x.user_id) };
}

r.post('/user-groups', P('users.manage'), wrap(async (req, res) => {
  const o = groupFields(req.body || {}, true);
  const out = await saveGroup(req, null, o);
  await audit.change(req, 'group.create', { resourceType: 'user_group', resourceId: o.code, details: { roleIds: out.roleIds, memberIds: out.memberIds } });
  res.status(201).json({ id: out.id });
}));

r.put('/user-groups/:id(\\d+)', P('users.manage'), wrap(async (req, res) => {
  const before = await groupState(Number(req.params.id));
  const o = groupFields(Object.assign({}, req.body || {}, { code: before.code }), false);
  const out = await saveGroup(req, before, o);
  await audit.change(req, 'group.update', { resourceType: 'user_group', resourceId: before.code,
    details: { addedRoles: out.addedRoles, removedRoles: out.removedRoles, addedMembers: out.addedMembers, removedMembers: out.removedMembers } });
  res.json({ ok: true });
}));

r.delete('/user-groups/:id(\\d+)', P('users.manage'), wrap(async (req, res) => {
  const before = await groupState(Number(req.params.id));
  await saveGroup(req, before, { name: before.name, description: before.description, roleIds: [], memberIds: [] });
  await db.query('DELETE FROM user_groups WHERE id = ?', [before.id]);
  auth.invalidateUser();
  await audit.change(req, 'group.delete', { resourceType: 'user_group', resourceId: before.code });
  res.json({ ok: true });
}));

module.exports = r;
