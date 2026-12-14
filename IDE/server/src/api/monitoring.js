'use strict';
const express = require('express');
const db = require('../core/db');
const metrics = require('../core/metrics');
const cps = require('../cps/manager');
const ecu = require('../ecu/ecu');
const auth = require('../security/auth');
const { wrap } = require('../core/errors');

const r = express.Router();
const P = auth.requirePerm;

r.get('/monitoring', P('monitoring.view'), wrap(async (req, res) => {
  const st = await db.query('SELECT status, COUNT(*) AS n FROM cps_devices GROUP BY status');
  const devices = { online: 0, warning: 0, offline: 0, disabled: 0, unsupported: 0 };
  st.forEach((s) => { devices[s.status] = Number(s.n); });
  const total = Object.keys(devices).reduce((a, k) => a + devices[k], 0);
  const sev = await db.query('SELECT severity, COUNT(*) AS n FROM cps_device_events WHERE created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 24 HOUR) GROUP BY severity');
  const events = { info: 0, warning: 0, error: 0 };
  sev.forEach((s) => { events[s.severity] = Number(s.n); });
  // Measurements stored per minute over the last hour (data acquisition throughput).
  const meas = await db.query(`SELECT DATE_FORMAT(ts, '%Y-%m-%dT%H:%i:00Z') AS bucket, COUNT(*) AS n FROM cps_measurements
    WHERE ts >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 60 MINUTE) GROUP BY bucket ORDER BY bucket`);
  const execs = await db.query(`SELECT DATE_FORMAT(queued_at, '%Y-%m-%dT%H:%i:00Z') AS bucket, COUNT(*) AS n FROM executions
    WHERE queued_at >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 60 MINUTE) GROUP BY bucket ORDER BY bucket`);
  res.json({
    resources: metrics.current(),
    history: metrics.history(),
    history24h: metrics.dayHistory(),
    monitoringEnabled: metrics.isRunning(),
    devices: Object.assign(devices, { total }),
    availabilityPct: total ? Math.round(((devices.online + devices.warning) / Math.max(1, total - devices.disabled)) * 1000) / 10 : null,
    deviceEvents24h: events,
    cps: cps.status(),
    ecu: Object.assign(ecu.status(), await ecu.stats()),
    throughput: { measurements: meas.map((m) => ({ bucket: m.bucket, n: Number(m.n) })), executions: execs.map((m) => ({ bucket: m.bucket, n: Number(m.n) })) }
  });
}));

r.get('/monitoring/database', P('monitoring.view'), wrap(async (req, res) => {
  res.json(await db.status());
}));

module.exports = r;
