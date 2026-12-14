'use strict';
// Execution Control: ECU state, executions, queue, scheduler, triggers and events.
const express = require('express');
const db = require('../core/db');
const ecu = require('../ecu/ecu');
const events = require('../ecu/events');
const scheduler = require('../ecu/scheduler');
const cron = require('../ecu/cron');
const expr = require('../ecu/expression');
const catalog = require('../ecu/catalog');
const auth = require('../security/auth');
const audit = require('../security/audit');
const { wrap, HttpError, badRequest, notFound } = require('../core/errors');

const r = express.Router();
const P = auth.requirePerm;

const page = (req) => db.page(req.query, 50, 500);

// ---- ECU state ----
r.get('/ecu', P('executions.view'), wrap(async (req, res) => {
  res.json(Object.assign(ecu.status(), await ecu.stats(), { scheduler: scheduler.list() }));
}));

r.post('/ecu/:action(start|stop|pause|resume|restart)', P('server.control'), wrap(async (req, res) => {
  const a = req.params.action;
  let st;
  if (a === 'start' || a === 'resume') st = await ecu.start();
  else if (a === 'pause') st = ecu.pauseDispatch();
  else if (a === 'stop') st = await ecu.stop({ cancelRunning: !!(req.body && req.body.cancelRunning) });
  else { await ecu.stop(); st = await ecu.start(); }
  await audit.record(req, 'ecu.' + a, { resourceType: 'ecu' });
  res.json(st);
}));

// ---- executions ----
r.get('/executions', P('executions.view'), wrap(async (req, res) => {
  const { limit, offset } = page(req);
  const where = []; const args = [];
  if (req.query.status) { where.push('status IN (?)'); args.push(String(req.query.status).split(',')); }
  if (req.query.type) { where.push('exec_type = ?'); args.push(req.query.type); }
  if (req.query.domain) { where.push('domain = ?'); args.push(req.query.domain); }
  if (req.query.q) { where.push('(target_code LIKE ? OR target_name LIKE ? OR username LIKE ?)'); const q = '%' + req.query.q + '%'; args.push(q, q, q); }
  if (req.query.from) { where.push('queued_at >= ?'); args.push(new Date(req.query.from)); }
  if (req.query.to) { where.push('queued_at <= ?'); args.push(new Date(req.query.to)); }
  const w = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const rows = await db.query('SELECT * FROM executions' + w + ' ORDER BY id DESC LIMIT ? OFFSET ?', args.concat([limit, offset]));
  const total = await db.one('SELECT COUNT(*) AS n FROM executions' + w, args);
  res.json({ items: rows.map(ecu.present), total: Number(total.n) });
}));

r.get('/executions/:id(\\d+)', P('executions.view'), wrap(async (req, res) => {
  const e = await ecu.get(req.params.id);
  if (!e) throw notFound('Execution');
  const logs = await db.query('SELECT created_at AS ts, level, step, message FROM execution_logs WHERE execution_id = ? ORDER BY id LIMIT 2000', [req.params.id]);
  const st = await db.one('SELECT state FROM executions WHERE id = ?', [req.params.id]);
  res.json(Object.assign(e, { logs, state: db.parse(st.state) }));
}));

r.post('/executions', P('executions.run'), wrap(async (req, res) => {
  const b = req.body || {};
  if (['activity', 'workflow', 'script'].indexOf(b.type) < 0) throw badRequest('type must be activity, workflow or script');
  if (!b.target) throw badRequest('target (code or id) is required');
  const exec = await ecu.submit({ type: b.type, target: b.target, input: b.input || {}, priority: Number(b.priority) || 0, triggerType: req.user && req.headers['x-eagle-client'] ? 'api' : 'manual', idempotencyKey: b.idempotencyKey || null, correlationId: b.correlationId || null }, req.user);
  await audit.record(req, 'execution.start', { resourceType: b.type, resourceId: exec.targetCode, details: { executionId: exec.id, duplicate: !!exec.duplicate } });
  res.status(exec.duplicate ? 200 : 201).json(exec);
}));

r.post('/executions/:id(\\d+)/:action(cancel|pause|resume|retry)', P('executions.view'), wrap(async (req, res) => {
  const a = req.params.action;
  const out = await ecu[a](Number(req.params.id), req.user);
  await audit.record(req, 'execution.' + a, { resourceType: 'execution', resourceId: req.params.id });
  res.json(out);
}));

// Cancel several executions at once (Stop Execution quick action).
r.post('/executions/cancel', P('executions.view'), wrap(async (req, res) => {
  const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.map(Number).filter(Boolean).slice(0, 200) : [];
  const results = [];
  for (const id of ids) {
    try { results.push({ id, ok: true, execution: await ecu.cancel(id, req.user) }); }
    catch (e) { results.push({ id, ok: false, error: e.message }); }
  }
  await audit.record(req, 'execution.cancel', { resourceType: 'execution', details: { ids } });
  res.json({ results });
}));

r.get('/queue', P('executions.view'), wrap(async (req, res) => {
  const rows = await db.query("SELECT * FROM executions WHERE status IN ('queued','paused') ORDER BY status = 'paused', priority DESC, id ASC LIMIT 500");
  res.json({ items: rows.map(ecu.present), ecu: ecu.status() });
}));

r.get('/executions/stats', P('executions.view'), wrap(async (req, res) => {
  const hours = Math.max(1, Math.min(Number(req.query.hours) || 24, 24 * 31));
  const rows = await db.query(`SELECT DATE_FORMAT(queued_at, '%Y-%m-%dT%H:00:00Z') AS bucket, exec_type AS type, COUNT(*) AS n, SUM(status = 'failed') AS failed
    FROM executions WHERE queued_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? HOUR) GROUP BY bucket, exec_type ORDER BY bucket`, [hours]);
  res.json({ hours, buckets: rows.map((x) => ({ bucket: x.bucket, type: x.type, count: Number(x.n), failed: Number(x.failed) })) });
}));

// ---- triggers (schedules and event subscriptions) ----
async function validateTrigger(b) {
  const t = {
    name: String(b.name || '').trim().slice(0, 191),
    kind: b.kind,
    schedule_expr: b.kind === 'schedule' ? String(b.scheduleExpr || '').trim() : null,
    event_code: b.kind === 'event' ? String(b.eventCode || '').trim() : null,
    filter_expr: b.kind === 'event' && b.filterExpr ? String(b.filterExpr).trim() : null,
    target_type: b.targetType,
    target_code: String(b.targetCode || '').trim(),
    input: JSON.stringify(b.input && typeof b.input === 'object' ? b.input : {}),
    is_enabled: b.enabled === false ? 0 : 1
  };
  if (!t.name) throw badRequest('Name is required');
  if (['schedule', 'event'].indexOf(t.kind) < 0) throw badRequest('kind must be schedule or event');
  if (t.kind === 'schedule' && !cron.isValid(t.schedule_expr)) throw badRequest('Invalid schedule. Use cron "m h dom mon dow" or "@every 30s"');
  if (t.kind === 'event') {
    if (!(await db.one('SELECT id FROM business_events WHERE code = ?', [t.event_code]))) throw badRequest('Unknown event ' + t.event_code);
    if (t.filter_expr) { const e = expr.validate(t.filter_expr); if (e) throw badRequest('Filter: ' + e); }
  }
  if (['activity', 'workflow', 'script'].indexOf(t.target_type) < 0) throw badRequest('targetType must be activity, workflow or script');
  const target = await catalog.find(t.target_type, t.target_code);
  if (!target) throw badRequest(t.target_type + ' ' + t.target_code + ' not found');
  t.target_code = target.code;
  return t;
}

function presentTrigger(t) {
  return { id: t.id, name: t.name, kind: t.kind, scheduleExpr: t.schedule_expr, eventCode: t.event_code, filterExpr: t.filter_expr, targetType: t.target_type, targetCode: t.target_code,
    input: db.parse(t.input, {}), enabled: !!t.is_enabled, owner: t.owner, lastFiredAt: t.last_fired_at, nextFireAt: t.next_fire_at, fireCount: t.fire_count, lastError: t.last_error, createdAt: t.created_at };
}

async function afterTriggerChange() { await scheduler.reload(); await events.refreshSubscriptions(); }

r.get('/triggers', P('executions.view'), wrap(async (req, res) => {
  const rows = await db.query('SELECT t.*, u.username AS owner FROM ecu_triggers t JOIN users u ON u.id = t.owner_user_id ORDER BY t.kind, t.name');
  res.json({ items: rows.map(presentTrigger), systemJobs: scheduler.list().systemJobs });
}));

r.post('/triggers', P('triggers.manage'), wrap(async (req, res) => {
  const t = await validateTrigger(req.body || {});
  const ins = await db.query('INSERT INTO ecu_triggers (name, kind, schedule_expr, event_code, filter_expr, target_type, target_code, input, is_enabled, owner_user_id) VALUES (?,?,?,?,?,?,?,?,?,?)',
    [t.name, t.kind, t.schedule_expr, t.event_code, t.filter_expr, t.target_type, t.target_code, t.input, t.is_enabled, req.user.id]);
  await afterTriggerChange();
  await audit.change(req, 'trigger.create', { resourceType: 'trigger', resourceId: ins.insertId, details: { name: t.name, kind: t.kind } });
  res.status(201).json(presentTrigger(await db.one('SELECT t.*, u.username AS owner FROM ecu_triggers t JOIN users u ON u.id = t.owner_user_id WHERE t.id = ?', [ins.insertId])));
}));

r.put('/triggers/:id(\\d+)', P('triggers.manage'), wrap(async (req, res) => {
  const ex = await db.one('SELECT id FROM ecu_triggers WHERE id = ?', [req.params.id]);
  if (!ex) throw notFound('Trigger');
  const t = await validateTrigger(req.body || {});
  // The editor becomes the owner: the trigger then runs with the editor's permissions.
  await db.query('UPDATE ecu_triggers SET name=?, kind=?, schedule_expr=?, event_code=?, filter_expr=?, target_type=?, target_code=?, input=?, is_enabled=?, owner_user_id=?, last_error=NULL WHERE id = ?',
    [t.name, t.kind, t.schedule_expr, t.event_code, t.filter_expr, t.target_type, t.target_code, t.input, t.is_enabled, req.user.id, req.params.id]);
  await afterTriggerChange();
  await audit.change(req, 'trigger.update', { resourceType: 'trigger', resourceId: req.params.id });
  res.json(presentTrigger(await db.one('SELECT t.*, u.username AS owner FROM ecu_triggers t JOIN users u ON u.id = t.owner_user_id WHERE t.id = ?', [req.params.id])));
}));

r.delete('/triggers/:id(\\d+)', P('triggers.manage'), wrap(async (req, res) => {
  const d = await db.query('DELETE FROM ecu_triggers WHERE id = ?', [req.params.id]);
  if (!d.affectedRows) throw notFound('Trigger');
  await afterTriggerChange();
  await audit.change(req, 'trigger.delete', { resourceType: 'trigger', resourceId: req.params.id });
  res.json({ ok: true });
}));

r.post('/triggers/:id(\\d+)/fire', P('executions.run'), wrap(async (req, res) => {
  const exec = await scheduler.fireTrigger(Number(req.params.id), req.user);
  await audit.record(req, 'trigger.fire', { resourceType: 'trigger', resourceId: req.params.id, details: { executionId: exec && exec.id } });
  res.json(exec);
}));

r.post('/scheduler/jobs/:name/run', P('server.control'), wrap(async (req, res) => {
  const out = await scheduler.runJobNow(req.params.name);
  await audit.record(req, 'scheduler.job.run', { resourceType: 'job', resourceId: req.params.name });
  res.json(out);
}));

// ---- events ----
r.get('/events/log', P('executions.view'), wrap(async (req, res) => {
  const { limit, offset } = page(req);
  const where = []; const args = [];
  if (req.query.code) { where.push('event_code = ?'); args.push(req.query.code); }
  if (req.query.q) { where.push('(event_code LIKE ? OR source LIKE ? OR payload LIKE ?)'); const q = '%' + req.query.q + '%'; args.push(q, q, q); }
  const w = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const rows = await db.query('SELECT * FROM event_log' + w + ' ORDER BY id DESC LIMIT ? OFFSET ?', args.concat([limit, offset]));
  const total = await db.one('SELECT COUNT(*) AS n FROM event_log' + w, args);
  res.json({ items: rows.map((e) => ({ id: e.id, uid: e.event_uid, code: e.event_code, source: e.source, correlationId: e.correlation_id, payload: db.parse(e.payload), triggered: e.triggered_count, createdAt: e.created_at })), total: Number(total.n) });
}));

r.post('/events/publish', P('events.publish'), wrap(async (req, res) => {
  const b = req.body || {};
  if (!b.code) throw badRequest('Event code is required');
  const out = await events.publish(String(b.code), b.payload || {}, { source: 'user:' + req.user.username, user: req.user, depth: 1, eventUid: b.eventUid, correlationId: b.correlationId });
  await audit.record(req, 'event.publish', { resourceType: 'event', resourceId: b.code, details: { uid: out.uid, duplicate: out.duplicate } });
  res.status(out.duplicate ? 200 : 201).json(out);
}));

module.exports = r;
module.exports.HttpError = HttpError;
// Shared with package setup (src/packages/setup.js), so packaged items pass the same checks.
module.exports.validateTrigger = validateTrigger;
module.exports.afterTriggerChange = afterTriggerChange;
