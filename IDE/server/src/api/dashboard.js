'use strict';
const express = require('express');
const db = require('../core/db');
const config = require('../core/config');
const metrics = require('../core/metrics');
const netutil = require('../core/netutil');
const runtimeEnv = require('../core/runtime-env');
const runtime = require('../core/runtime');
const ecu = require('../ecu/ecu');
const services = require('../services/registry');
const auth = require('../security/auth');
const audit = require('../security/audit');
const { wrap, badRequest } = require('../core/errors');
const SERVER_VERSION = require('../../package.json').version;

const r = express.Router();
const P = auth.requirePerm;

async function counts() {
  const row = await db.one(`SELECT
    (SELECT COUNT(*) FROM business_projects) AS projects,
    (SELECT COUNT(*) FROM business_packages WHERE status = 'installed') AS packages,
    (SELECT COUNT(*) FROM business_activities) AS activities,
    (SELECT COUNT(*) FROM business_workflows) AS workflows,
    (SELECT COUNT(*) FROM business_scripts) AS scripts,
    (SELECT COUNT(*) FROM cps_devices) AS devices`);
  Object.keys(row).forEach((k) => { row[k] = Number(row[k]); });
  return row;
}

r.get('/dashboard', P('server.view'), wrap(async (req, res) => {
  const [c, st, svc] = await Promise.all([counts(), ecu.stats(), services.list()]);
  const running = await db.query("SELECT * FROM executions WHERE status IN ('running','queued','paused') ORDER BY FIELD(status,'running','paused','queued'), id DESC LIMIT 10");
  res.json({
    counts: c,
    ecu: Object.assign(ecu.status(), st),
    health: metrics.current(),
    services: svc,
    allServicesRunning: svc.filter((s) => s.kind === 'domain' || s.id === 'ecu' || s.id === 'data').every((s) => s.status === 'running'),
    executions: running.map(ecu.present)
  });
}));

r.get('/system/status', P('server.view'), wrap(async (req, res) => {
  const env = await runtimeEnv.detect();
  const g = config.get().general;
  res.json({
    serverName: g.serverName, serverId: g.serverId, version: SERVER_VERSION, startedAt: runtime.startedAt, uptimeSec: Math.round(process.uptime()),
    supervised: runtime.supervised, lan: netutil.primaryLanAddress(), bindAddress: config.get().network.bindAddress,
    localOnly: config.get().network.allowedNetworks.every(netutil.isPrivateNetwork),
    ports: runtime.ports, env: env.items, database: db.getInfo(), timeZone: g.timeZone, language: g.language
  });
}));

r.post('/server/restart', P('server.control'), wrap(async (req, res) => {
  await audit.record(req, 'server.restart', { category: 'operation' });
  runtime.requestRestart('requested by ' + req.user.username);
  res.json({ ok: true, message: 'Eagle Engine is restarting' });
}));

// Stops Eagle Engine (and the MySQL it manages) gracefully. The caller must type SHUTDOWN.
r.post('/server/shutdown', P('server.control'), wrap(async (req, res) => {
  if ((req.body || {}).confirm !== 'SHUTDOWN') throw badRequest('Type SHUTDOWN to confirm stopping Eagle Engine');
  await audit.record(req, 'server.shutdown', { category: 'operation' });
  runtime.requestShutdown('requested by ' + req.user.username);
  res.json({ ok: true, message: 'Eagle Engine is shutting down; start it again on the server computer' });
}));

module.exports = r;
