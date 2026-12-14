'use strict';
const express = require('express');
const db = require('../core/db');
const services = require('../services/registry');
const auth = require('../security/auth');
const audit = require('../security/audit');
const ecu = require('../ecu/ecu');
const { wrap, badRequest } = require('../core/errors');

const r = express.Router();
const P = auth.requirePerm;
const CONTROLLABLE = ['erp', 'mes', 'cps', 'ecu'];

r.get('/services', P('services.view'), wrap(async (req, res) => {
  const list = await services.list();
  const today = await db.one(`SELECT COUNT(*) AS transactions, SUM(exec_type = 'workflow') AS processes FROM executions WHERE queued_at >= UTC_DATE()`);
  const tables = await db.one('SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE()');
  const perDomain = await db.query(`SELECT domain, COUNT(*) AS n, SUM(status = 'failed') AS failed FROM executions WHERE queued_at >= UTC_DATE() GROUP BY domain`);
  res.json({
    services: list,
    allRunning: list.every((s) => s.status === 'running'),
    stats: {
      transactions: Number(today.transactions || 0),
      processes: Number(today.processes || 0) + Number((await ecu.stats()).running),
      onlineUsers: await auth.onlineUsers(),
      dataServices: Number(tables.n)
    },
    perDomain: perDomain.map((d) => ({ domain: d.domain, executions: Number(d.n), failed: Number(d.failed) }))
  });
}));

// Activities and scripts hosted by one domain service.
r.get('/services/:id(erp|mes|cps|common)/resources', P('services.view'), wrap(async (req, res) => {
  const d = req.params.id;
  const activities = await db.query(`SELECT a.code, a.name, a.activity_type AS type, a.version, a.is_enabled AS enabled, p.code AS project, p.status AS projectStatus,
      (SELECT COUNT(*) FROM executions e WHERE e.exec_type = 'activity' AND e.target_id = a.id AND e.queued_at >= UTC_DATE()) AS today
    FROM business_activities a LEFT JOIN business_projects p ON p.id = a.project_id WHERE a.domain = ? ORDER BY a.code`, [d]);
  const scripts = await db.query('SELECT code, name, version FROM business_scripts WHERE domain = ? ORDER BY code', [d]);
  const workflows = await db.query('SELECT code, name, version FROM business_workflows WHERE domain = ? ORDER BY code', [d]);
  res.json({ domain: d, activities: activities.map((a) => Object.assign(a, { enabled: !!a.enabled, today: Number(a.today) })), scripts, workflows });
}));

// REST endpoints registered on the API service.
r.get('/services/api/routes', P('services.view'), (req, res) => {
  const out = [];
  const app = req.app;
  const walk = (stack, prefix) => {
    stack.forEach((l) => {
      if (l.route) {
        Object.keys(l.route.methods).forEach((m) => out.push({ method: m.toUpperCase(), path: prefix + l.route.path }));
      } else if (l.name === 'router' && l.handle.stack) {
        const src = l.regexp.source.replace('^\\', '').replace('\\/?(?=\\/|$)', '').replace(/\\\//g, '/');
        walk(l.handle.stack, prefix + (src === '/?$' ? '' : src));
      }
    });
  };
  walk(app._router.stack, '');
  res.json({ items: out.filter((x) => x.path.indexOf('/api') === 0) });
});

// BizDB tables available as data services.
r.get('/services/data/tables', P('services.view'), wrap(async (req, res) => {
  const rows = await db.query(`SELECT table_name AS name, engine, table_rows AS rowsEstimate, data_length + index_length AS bytes, create_time AS createdAt
    FROM information_schema.tables WHERE table_schema = DATABASE() ORDER BY table_name`);
  res.json({ items: rows.map((t) => ({ name: t.name || t.NAME, engine: t.engine || t.ENGINE, rows: Number(t.rowsEstimate || 0), bytes: Number(t.bytes || 0), createdAt: t.createdAt })) });
}));

r.post('/services/:id/:action(start|stop|restart)', P('services.control'), wrap(async (req, res) => {
  const id = req.params.id; const a = req.params.action;
  const targets = id === 'all' ? ['ecu', 'erp', 'mes', 'cps'] : [id];
  if (targets.some((t) => CONTROLLABLE.indexOf(t) < 0)) throw badRequest('Service ' + id + ' cannot be controlled');
  if ((targets.indexOf('ecu') >= 0) && !auth.can(req.user, 'server.control')) {
    await audit.violation(req, 'auth.permission.denied', { details: 'ECU control requires server.control' });
    return res.status(403).json({ error: 'Controlling the Execution Control Unit requires server.control' });
  }
  for (const t of (a === 'stop' ? targets.slice().reverse() : targets)) {
    if (a === 'stop' || a === 'restart') await services.stopService(t);
    if (a === 'start' || a === 'restart') await services.startService(t);
  }
  await audit.record(req, 'service.' + a, { resourceType: 'service', resourceId: id });
  res.json({ services: await services.list() });
}));

module.exports = r;
