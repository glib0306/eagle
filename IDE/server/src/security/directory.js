'use strict';
// Sign-in through a local directory (LDAP / Active Directory on the local network), optional (security.directory).
// A user whose account comes from the directory (users.auth_source = 'directory') signs in with the directory
// password; Eagle IIMS never stores it. A user not known yet is created at the first sign-in when autoCreate is on.
// Roles: directory groups mapped to roles (groupRoles) replace the user's own roles at each sign-in; with no mapping
// the roles are managed in Eagle IIMS. Local accounts (the administrators) keep signing in with their own passwords.
const crypto = require('crypto');
const config = require('../core/config');
const db = require('../core/db');
const netutil = require('../core/netutil');
const ldap = require('./ldap');

const NAME_RE = /^[A-Za-z0-9_.-]{3,64}$/;

function settings() { return Object.assign({ enabled: false }, (config.get().security || {}).directory || {}); }

// The directory must be on this computer or in the allowed networks: nothing is sent to the internet.
function checkUrl(url) {
  let u;
  try { u = new URL(String(url || '')); } catch (e) { return 'The directory address must look like ldap://192.168.1.10:389'; }
  if (u.protocol !== 'ldap:' && u.protocol !== 'ldaps:') return 'The directory address must start with ldap:// or ldaps://';
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || netutil.isLoopback(host)) return null;
  if (!/^[0-9.]+$/.test(host) && host.indexOf(':') < 0) return 'Give the directory server by its IP address (a name could lead outside the local network)';
  const nets = config.get().network.allowedNetworks.filter((n) => !/^0\.0\.0\.0\/0$|^::\/0$/.test(n));
  if (nets.some((n) => netutil.ipInCidr(host, n))) return null;
  return 'The directory server ' + host + ' is not on this computer or in the allowed networks';
}

function status() {
  const s = settings();
  return {
    enabled: !!s.enabled, url: s.url || '', baseDn: s.baseDn || '', bindDn: s.bindDn || '', userAttribute: s.userAttribute || 'uid',
    autoCreate: !!s.autoCreate, groupRoles: s.groupRoles || [], verifyTls: s.verifyTls !== false,
    bindPassword: !!(config.loadSecrets() || {}).directoryPassword, problem: s.enabled ? checkUrl(s.url) : null
  };
}

// Checks the password of username in the directory: { dn, name, email, groups } or an Error with a reason.
async function verify(username, password) {
  const s = settings();
  const bad = checkUrl(s.url);
  if (bad) throw new Error(bad);
  // An empty password would be an unauthenticated bind, which directories accept: never a sign-in.
  if (!password) throw new Error('no password');
  if (!NAME_RE.test(username)) throw new Error('invalid username');
  const c = await ldap.connect(s.url, { timeoutMs: s.timeoutMs || 5000, verifyTls: s.verifyTls !== false });
  try {
    const secret = (config.loadSecrets() || {}).directoryPassword || '';
    if (s.bindDn) {
      const b = await c.bind(s.bindDn, secret);
      if (b.code !== 0) throw new Error('the service account was refused (' + b.text + ')');
    }
    const nameAttr = s.nameAttribute || 'cn'; const mailAttr = s.emailAttribute || 'mail'; const groupAttr = s.groupAttribute || 'memberOf';
    const found = await c.search(s.baseDn || '', s.userAttribute || 'uid', username, [nameAttr, mailAttr, groupAttr], 2);
    if (found.length !== 1) throw new Error(found.length ? 'the name matches several directory entries' : 'not in the directory');
    const e = found[0];
    const b = await c.bind(e.dn, password);
    if (b.code !== 0) throw new Error('directory password refused (' + b.text + ')');
    const one = (a) => (e.attrs[a.toLowerCase()] || [])[0] || '';
    return { dn: e.dn, name: one(nameAttr) || username, email: one(mailAttr) || null, groups: e.attrs[groupAttr.toLowerCase()] || [] };
  } finally { c.close(); }
}

// Role codes for the user's groups (case-insensitive DNs); null when no mapping is set (roles kept in Eagle IIMS).
function rolesFor(groups) {
  const map = settings().groupRoles || [];
  if (!map.length) return null;
  const g = groups.map((x) => String(x).toLowerCase().replace(/\s*,\s*/g, ','));
  const out = [];
  map.forEach((m) => { if (g.indexOf(String(m.group).toLowerCase().replace(/\s*,\s*/g, ',')) >= 0 && out.indexOf(m.role) < 0) out.push(m.role); });
  return out;
}

// After a good directory sign-in: the user row (created when allowed), its name, e-mail and mapped roles kept current.
async function provision(username, info) {
  let u = await db.one('SELECT id, username, password_hash, is_active, mfa_enabled, auth_source FROM users WHERE username = ?', [username]);
  if (!u) {
    if (!settings().autoCreate) return null;
    // The password lives in the directory: the local hash is of a random secret nobody knows.
    const hash = await require('./passwords').hash(crypto.randomBytes(32).toString('hex') + 'Aa1!');
    const ins = await db.query("INSERT INTO users (username, display_name, email, password_hash, auth_source, directory_dn, password_changed_at) VALUES (?, ?, ?, ?, 'directory', ?, UTC_TIMESTAMP(3))",
      [username, String(info.name).slice(0, 128), info.email ? String(info.email).slice(0, 191) : null, hash, String(info.dn).slice(0, 512)]);
    u = { id: ins.insertId, username, is_active: 1, mfa_enabled: 0, auth_source: 'directory', created: true };
  } else {
    if (u.auth_source !== 'directory') return null;
    await db.query('UPDATE users SET display_name = ?, email = COALESCE(?, email), directory_dn = ? WHERE id = ?', [String(info.name).slice(0, 128), info.email ? String(info.email).slice(0, 191) : null, String(info.dn).slice(0, 512), u.id]);
  }
  const roles = rolesFor(info.groups);
  if (roles) {
    // Directory groups never give System Administrator: that stays a local decision.
    const rows = roles.length ? await db.query("SELECT id FROM roles WHERE code IN (?) AND code <> 'system_admin'", [roles]) : [];
    await db.transaction(async (tx) => {
      await tx.query('DELETE FROM user_roles WHERE user_id = ?', [u.id]);
      for (const r of rows) await tx.query('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)', [u.id, r.id]);
    });
    u.roles = roles;
  }
  require('./auth').invalidateUser(u.id);
  return u;
}

module.exports = { settings, status, checkUrl, verify, rolesFor, provision };
