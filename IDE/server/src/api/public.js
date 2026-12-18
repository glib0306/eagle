'use strict';
// Unauthenticated endpoints: health check, minimal identity, first-run administrator setup.
const express = require('express');
const db = require('../core/db');
const config = require('../core/config');
const netutil = require('../core/netutil');
const passwords = require('../security/passwords');
const audit = require('../security/audit');
const auth = require('../security/auth');
const { wrap, HttpError } = require('../core/errors');
const SERVER_VERSION = require('../../package.json').version;

const r = express.Router();
const startedAt = new Date();

r.get('/health', wrap(async (req, res) => {
  const p = await db.ping();
  res.status(p.ok ? 200 : 503).json({ status: p.ok ? 'ok' : 'degraded', server: 'Eagle Engine', version: SERVER_VERSION, uptimeSec: Math.round(process.uptime()), database: p });
}));

r.get('/system/identity', wrap(async (req, res) => {
  const g = config.get().general;
  const users = db.isConnected() ? await db.one('SELECT COUNT(*) AS n FROM users') : { n: 1 };
  res.json({
    serverName: g.serverName, serverId: g.serverId, version: SERVER_VERSION, language: g.language, timeZone: g.timeZone, wsPort: g.wsPort,
    apiVersions: [1], startedAt, setupRequired: Number(users.n) === 0, setupAllowed: Number(users.n) === 0 && netutil.isLoopback(req.socket.remoteAddress),
    brand: brand()
  });
}));
// Name and company of a branded (provisioned) server, for the sign-in pages; null for a plain Eagle Engine.
function brand() { const p = require('../core/provision').info(); return p && !p.error && p.name ? { name: p.name, company: p.company } : null; }

// First-run setup: creates the first System Administrator. Only allowed from this computer and only while no users exist.
// client 'ide' (the Eagle IIMS IDE's first-run form): the session is returned as a token, like a sign-in of the IDE;
// otherwise a browser cookie session.
r.post('/auth/setup', wrap(async (req, res) => {
  if (!netutil.isLoopback(req.socket.remoteAddress)) throw new HttpError(403, 'Initial setup is only allowed on the Eagle Engine computer');
  const b = req.body || {};
  if (b.client !== undefined && b.client !== 'ide' && b.client !== 'console') throw new HttpError(400, 'Unknown client: ' + String(b.client).slice(0, 40));
  const client = b.client || 'console';
  const username = String(b.username || '').trim();
  if (!/^[A-Za-z0-9_.-]{3,64}$/.test(username)) throw new HttpError(400, 'Username must be 3-64 characters: letters, digits, _ . -');
  const errs = passwords.checkPolicy(b.password, config.get().security, username);
  if (errs.length) throw new HttpError(400, errs.join('. '), errs);
  const hash = await passwords.hash(b.password);
  const created = await db.transaction(async (tx) => {
    const n = await tx.one('SELECT COUNT(*) AS n FROM users FOR UPDATE');
    if (Number(n.n) > 0) throw new HttpError(409, 'Setup has already been completed');
    const ins = await tx.query('INSERT INTO users (username, display_name, email, password_hash, password_changed_at) VALUES (?, ?, ?, ?, UTC_TIMESTAMP(3))',
      [username, String(b.displayName || 'System Administrator').slice(0, 128), b.email ? String(b.email).trim().slice(0, 191) : null, hash]);
    const role = await tx.one("SELECT id FROM roles WHERE code = 'system_admin'");
    await tx.query('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)', [ins.insertId, role.id]);
    return ins.insertId;
  });
  await audit.change(req, 'auth.setup', { user: { id: created, username }, resourceType: 'user', resourceId: created, details: 'Initial System Administrator created' });
  const token = await auth.createSession(created, req, client);
  if (client === 'console') auth.setCookie(res, token, req);
  res.status(201).json({ user: await auth.loadUser(created), token: client === 'console' ? undefined : token, expiresInMin: config.get().security.sessionTimeoutMin });
}));

module.exports = r;
