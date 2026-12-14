'use strict';
// CPS programs (resource kind "cpsconfig"): activation, alarms and their acknowledgement, control loops with manual
// override, and the emergency stop. Every change is audited; controls write equipment only through verified commands.
const express = require('express');
const db = require('../core/db');
const programs = require('../cps/programs');
const auth = require('../security/auth');
const audit = require('../security/audit');
const { wrap, badRequest } = require('../core/errors');

const r = express.Router();
const P = auth.requirePerm;
const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

function code(v) { if (!CODE_RE.test(String(v || ''))) throw badRequest('Invalid program code'); return String(v); }

r.get('/cps/programs', P('devices.view'), wrap(async (req, res) => {
  const rows = await db.query('SELECT code, version, is_active, activated_by, activated_at FROM cps_programs ORDER BY code');
  const st = programs.status();
  res.json({ running: st.running, estop: st.estop, programs: st.programs,
    items: rows.map((x) => ({ code: x.code, version: x.version, active: !!x.is_active, activatedBy: x.activated_by, activatedAt: x.activated_at })) });
}));

r.post('/cps/programs/check', P('devices.view'), wrap(async (req, res) => {
  res.json({ errors: await programs.check((req.body || {}).content) });
}));

r.post('/cps/programs/activate', P('devices.manage'), wrap(async (req, res) => {
  const c = code((req.body || {}).code);
  let out;
  try { out = await programs.activate(c, req.user); }
  catch (e) { await audit.record(req, 'cps.program.activate', { resourceType: 'cpsconfig', resourceId: c, outcome: 'failure', details: { error: e.message } }); throw e; }
  await audit.change(req, 'cps.program.activate', { resourceType: 'cpsconfig', resourceId: c, details: { version: out.version } });
  res.json(out);
}));

r.post('/cps/programs/:code/deactivate', P('devices.manage'), wrap(async (req, res) => {
  const c = code(req.params.code);
  await programs.deactivate(c, req.user);
  await audit.change(req, 'cps.program.deactivate', { resourceType: 'cpsconfig', resourceId: c });
  res.json({ ok: true });
}));

// ---- alarms ----
r.get('/cps/alarms', P('devices.view'), wrap(async (req, res) => {
  const q = req.query || {};
  const where = []; const args = [];
  if (q.state === 'open' || !q.state) where.push("(state = 'active' OR (require_ack = 1 AND acked_at IS NULL))");
  else if (q.state === 'active') where.push("state = 'active'");
  else if (q.state === 'unacked') where.push('require_ack = 1 AND acked_at IS NULL');
  else if (q.state !== 'all') throw badRequest('state must be open, active, unacked or all');
  if (q.program) { where.push('program_code = ?'); args.push(code(q.program)); }
  const limit = Math.min(Math.max(Number(q.limit) || 200, 1), 1000);
  const rows = await db.query('SELECT * FROM cps_alarms' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY raised_at DESC, id DESC LIMIT ' + limit, args);
  res.json({ items: rows.map(programs.presentAlarm) });
}));

r.post('/cps/alarms/:id(\\d+)/ack', P('alarms.acknowledge'), wrap(async (req, res) => {
  const note = (req.body || {}).note;
  const a = await programs.acknowledge(Number(req.params.id), req.user, note);
  await audit.record(req, 'cps.alarm.acknowledge', { resourceType: 'alarm', resourceId: String(a.id), details: { name: a.name, level: a.level, note: note || null } });
  res.json(a);
}));

// ---- control loops ----
function ctl(req) {
  if (!ID_RE.test(req.params.id)) throw badRequest('Invalid control id');
  return [code(req.params.code), req.params.id];
}
r.post('/cps/controls/:code/:id/override', P('devices.command'), wrap(async (req, res) => {
  const [c, id] = ctl(req);
  const b = req.body || {};
  let v;
  try { v = await programs.override(c, id, b, req.user); }
  catch (e) { await audit.record(req, 'cps.control.override', { resourceType: 'control', resourceId: c + '/' + id, outcome: 'failure', details: { value: b.value, error: e.message } }); throw e; }
  await audit.record(req, 'cps.control.override', { resourceType: 'control', resourceId: c + '/' + id, details: { value: b.value, minutes: b.minutes || 60, reason: b.reason } });
  res.json(v);
}));
r.post('/cps/controls/:code/:id/release', P('devices.command'), wrap(async (req, res) => {
  const [c, id] = ctl(req);
  const v = await programs.release(c, id, req.user);
  await audit.record(req, 'cps.control.release', { resourceType: 'control', resourceId: c + '/' + id });
  res.json(v);
}));
r.get('/cps/control-log', P('devices.view'), wrap(async (req, res) => {
  const q = req.query || {};
  const where = []; const args = [];
  if (q.program) { where.push('program_code = ?'); args.push(code(q.program)); }
  if (q.control) { where.push('control_id = ?'); args.push(String(q.control).slice(0, 64)); }
  const limit = Math.min(Math.max(Number(q.limit) || 200, 1), 1000);
  const rows = await db.query('SELECT * FROM cps_control_log' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY id DESC LIMIT ' + limit, args);
  res.json({ items: rows.map((x) => ({ id: x.id, program: x.program_code, control: x.control_id, action: x.action, value: x.value, message: x.message, username: x.username, commandId: x.command_id, at: x.created_at })) });
}));

// ---- emergency stop: every control loop goes to its safe value until reset ----
r.post('/cps/estop', P('devices.command'), wrap(async (req, res) => {
  const reason = String((req.body || {}).reason || '').trim();
  const st = await programs.emergencyStop(req.user, reason || null);
  await audit.record(req, 'cps.estop', { resourceType: 'service', resourceId: 'cps', details: { reason: reason || null } });
  res.json({ estop: st.estop });
}));
r.post('/cps/estop/reset', P('devices.command'), wrap(async (req, res) => {
  const st = await programs.resetStop(req.user);
  await audit.record(req, 'cps.estop.reset', { resourceType: 'service', resourceId: 'cps' });
  res.json({ estop: st.estop });
}));

module.exports = r;
