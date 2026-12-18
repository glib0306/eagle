'use strict';
// Operator API (App Runtime catalog, history, tasks and messages screens): the business operator environment. Operators find and run the Business Activities they are
// allowed to run, follow their executions, work on the tasks assigned to them, read their messages and keep
// favorites. Every business operation is executed by the ECU (permission, business access roles, argument
// validation, service state), never by this API directly.
const express = require('express');
const db = require('../core/db');
const ecu = require('../ecu/ecu');
const auth = require('../security/auth');
const audit = require('../security/audit');
const services = require('../services/registry');
const handlers = require('../ecu/handlers');
const access = require('../terminal/access');
const tasks = require('../terminal/tasks');
const messages = require('../terminal/messages');
const { wrap, HttpError, badRequest, notFound } = require('../core/errors');

const r = express.Router();
const P = auth.requirePerm;

// Workspaces of the operator environment. An activity belongs to a workspace area by its domain and module.
const WORKSPACES = [
  { domain: 'erp', name: 'ERP', modules: ['Finance', 'Procurement', 'Sales', 'Inventory', 'Warehouse', 'HR'] },
  { domain: 'mes', name: 'MES', modules: ['Production', 'Quality', 'Work Orders', 'Material', 'Maintenance'] },
  { domain: 'cps', name: 'CPS', modules: ['Equipment', 'Sensors', 'Machine Status', 'Alarms', 'Operations'] },
  { domain: 'common', name: 'Common', modules: [] }
];

const isController = (u) => u.isSystemAdmin || auth.can(u, 'executions.control');

// ---- activities ----
const ACT_SELECT = `SELECT a.*, p.code AS project_code, p.status AS project_status, p.name AS project_name FROM business_activities a
  LEFT JOIN business_projects p ON p.id = a.project_id`;

// Forms designed in the IDE whose submit runs the activity: code -> form code.
async function formsByActivity() {
  const rows = await db.query("SELECT code, content FROM business_resources WHERE kind = 'form'");
  const map = {};
  rows.forEach((x) => {
    const c = db.parse(x.content, {});
    const code = c && c.submit && c.submit.activity;
    if (code && !map[code]) map[code] = x.code;
  });
  return map;
}

// Why the user cannot run an activity now, or null.
async function blockedReason(user, a) {
  if (!a.is_enabled) return 'Activity is disabled';
  if (a.project_id && a.project_status !== 'deployed') return 'Project ' + a.project_code + ' is not deployed';
  if (!auth.can(user, 'executions.run')) return 'Permission executions.run is required';
  if (a.required_permission && !auth.can(user, a.required_permission)) return 'Requires permission ' + a.required_permission;
  const h = a.activity_type === 'simple' ? handlers.get(a.handler) : null;
  if (h && h.permission && !auth.can(user, h.permission)) return 'Requires permission ' + h.permission;
  if (!(await access.canRun(user, a))) return 'Restricted to the roles of business application ' + a.project_code;
  return null;
}

function presentActivity(a, extra) {
  return Object.assign({
    id: a.id, code: a.code, name: a.name, description: a.description, domain: a.domain, module: a.module || null, type: a.activity_type,
    version: a.version, projectCode: a.project_code || null, projectName: a.project_name || null,
    inputArgs: db.parse(a.input_args, []), outputArgs: db.parse(a.output_args, []), requiredPermission: a.required_permission || null,
    updatedAt: a.updated_at, serviceRunning: services.isDomainRunning(a.domain)
  }, extra || {});
}

// The activities the user may run (an operator never sees what they cannot run). all=1 also lists blocked ones
// with the reason, for users who manage activities.
r.get('/terminal/activities', P('executions.view'), wrap(async (req, res) => {
  const where = ['1 = 1']; const args = [];
  if (req.query.domain) { where.push('a.domain = ?'); args.push(req.query.domain); }
  if (req.query.module) { where.push('a.module = ?'); args.push(req.query.module); }
  if (req.query.q) { where.push('(a.code LIKE ? OR a.name LIKE ? OR a.description LIKE ?)'); const s = '%' + req.query.q + '%'; args.push(s, s, s); }
  const rows = await db.query(ACT_SELECT + ' WHERE ' + where.join(' AND ') + ' ORDER BY a.domain, a.module, a.name', args);
  const favs = new Set((await db.query('SELECT activity_code FROM user_favorites WHERE user_id = ?', [req.user.id])).map((x) => x.activity_code));
  const usage = {};
  (await db.query("SELECT target_code, COUNT(*) AS n, MAX(queued_at) AS last FROM executions WHERE user_id = ? AND exec_type = 'activity' GROUP BY target_code", [req.user.id]))
    .forEach((x) => { usage[x.target_code] = { runs: Number(x.n), lastRunAt: x.last }; });
  const forms = await formsByActivity();
  const showAll = req.query.all === '1' && auth.can(req.user, 'activities.view');
  const items = [];
  for (const a of rows) {
    const reason = await blockedReason(req.user, a);
    if (reason && !showAll) continue;
    if (req.query.favorites === '1' && !favs.has(a.code)) continue;
    const u = usage[a.code] || { runs: 0, lastRunAt: null };
    items.push(presentActivity(a, { favorite: favs.has(a.code), runs: u.runs, lastRunAt: u.lastRunAt, form: forms[a.code] || null, runnable: !reason, blockedReason: reason }));
  }
  res.json({ items, workspaces: WORKSPACES });
}));

r.get('/terminal/activities/:code', P('executions.view'), wrap(async (req, res) => {
  const a = await db.one(ACT_SELECT + ' WHERE a.code = ?', [req.params.code]);
  if (!a) throw notFound('Activity');
  const reason = await blockedReason(req.user, a);
  if (reason && !auth.can(req.user, 'activities.view')) throw notFound('Activity');
  const fav = await db.one('SELECT 1 AS x FROM user_favorites WHERE user_id = ? AND activity_code = ?', [req.user.id, a.code]);
  const recent = await db.query("SELECT * FROM executions WHERE user_id = ? AND exec_type = 'activity' AND target_code = ? ORDER BY id DESC LIMIT 10", [req.user.id, a.code]);
  const formCode = (await formsByActivity())[a.code] || null;
  const form = formCode ? await db.one("SELECT code, name, content FROM business_resources WHERE kind = 'form' AND code = ?", [formCode]) : null;
  const stats = await db.one("SELECT COUNT(*) AS n, SUM(status = 'completed') AS ok, SUM(status = 'failed') AS failed, AVG(CASE WHEN status = 'completed' THEN duration_ms END) AS avgMs FROM executions WHERE exec_type = 'activity' AND target_code = ? AND user_id = ?", [a.code, req.user.id]);
  res.json(presentActivity(a, {
    favorite: !!fav, runnable: !reason, blockedReason: reason,
    form: form ? { code: form.code, name: form.name, content: db.parse(form.content, {}) } : null,
    recent: recent.map(ecu.present),
    stats: { runs: Number(stats.n || 0), completed: Number(stats.ok || 0), failed: Number(stats.failed || 0), avgMs: stats.avgMs === null ? null : Math.round(Number(stats.avgMs)) }
  }));
}));

// Runs a Business Activity on Eagle Engine for the signed-in user.
r.post('/terminal/execute', P('executions.run'), wrap(async (req, res) => {
  const b = req.body || {};
  if (!b.activity) throw badRequest('Choose the Business Activity to execute');
  if (b.input !== undefined && (typeof b.input !== 'object' || Array.isArray(b.input) || b.input === null)) throw badRequest('Input must be a JSON object');
  const exec = await ecu.submit({ type: 'activity', target: String(b.activity), input: b.input || {}, priority: Math.max(-9, Math.min(9, Number(b.priority) || 0)), triggerType: 'terminal', idempotencyKey: b.idempotencyKey || null }, req.user);
  await audit.record(req, 'execution.start', { resourceType: 'activity', resourceId: exec.targetCode, details: { executionId: exec.id, client: 'runtime' } });
  res.status(exec.duplicate ? 200 : 201).json(exec);
}));

// ---- executions of the user (Running / Queued / History) ----
const EXEC_SELECT = 'SELECT e.*, a.module FROM executions e LEFT JOIN business_activities a ON e.exec_type = \'activity\' AND a.id = e.target_id';
function presentExec(row) { return Object.assign(ecu.present(row), { module: row.module || null }); }

function execFilter(req) {
  const where = []; const args = [];
  if (req.query.scope === 'all' && isController(req.user)) { /* every user */ }
  else { where.push('e.user_id = ?'); args.push(req.user.id); }
  if (req.query.status) { where.push('e.status IN (?)'); args.push(String(req.query.status).split(',')); }
  if (req.query.domain) { where.push('e.domain = ?'); args.push(req.query.domain); }
  if (req.query.module) { where.push('a.module = ?'); args.push(req.query.module); }
  if (req.query.activity) { where.push('e.target_code = ?'); args.push(req.query.activity); }
  if (req.query.q) { where.push('(e.target_code LIKE ? OR e.target_name LIKE ? OR e.username LIKE ? OR e.id = ?)'); const s = '%' + req.query.q + '%'; args.push(s, s, s, Number(req.query.q) || 0); }
  if (req.query.from) { const d = new Date(req.query.from); if (isNaN(d.getTime())) throw badRequest('from is not a valid date'); where.push('e.queued_at >= ?'); args.push(d); }
  if (req.query.to) { const d = new Date(req.query.to); if (isNaN(d.getTime())) throw badRequest('to is not a valid date'); where.push('e.queued_at <= ?'); args.push(d); }
  return { w: where.length ? ' WHERE ' + where.join(' AND ') : '', args };
}

r.get('/terminal/executions', P('executions.view'), wrap(async (req, res) => {
  const { limit, offset } = db.page(req.query, 50, 1000);
  const { w, args } = execFilter(req);
  const order = req.query.status === 'queued' ? ' ORDER BY e.priority DESC, e.id ASC' : ' ORDER BY e.id DESC';
  const rows = await db.query(EXEC_SELECT + w + order + ' LIMIT ? OFFSET ?', args.concat([limit, offset]));
  const total = await db.one('SELECT COUNT(*) AS n FROM executions e LEFT JOIN business_activities a ON e.exec_type = \'activity\' AND a.id = e.target_id' + w, args);
  const st = await db.query('SELECT e.status, COUNT(*) AS n, AVG(e.duration_ms) AS avgMs FROM executions e LEFT JOIN business_activities a ON e.exec_type = \'activity\' AND a.id = e.target_id' + w + ' GROUP BY e.status', args);
  const counts = { queued: 0, running: 0, paused: 0, completed: 0, failed: 0, cancelled: 0 };
  let avg = null;
  st.forEach((x) => { counts[x.status] = Number(x.n); if (x.status === 'completed' && x.avgMs !== null) avg = Math.round(Number(x.avgMs)); });
  // Position in the ECU queue for queued executions.
  let positions = {};
  if (rows.some((x) => x.status === 'queued')) {
    const q = await db.query("SELECT id FROM executions WHERE status = 'queued' ORDER BY priority DESC, id ASC LIMIT 2000");
    q.forEach((x, i) => { positions[x.id] = i + 1; });
  }
  res.json({ items: rows.map((x) => Object.assign(presentExec(x), x.status === 'queued' ? { queuePosition: positions[x.id] || null } : {})), total: Number(total.n), counts, avgDurationMs: avg, scope: req.query.scope === 'all' && isController(req.user) ? 'all' : 'mine', ecu: ecu.status() });
}));

async function ownExecution(req) {
  const row = await db.one(EXEC_SELECT + ' WHERE e.id = ?', [req.params.id]);
  if (!row || (row.user_id !== req.user.id && !isController(req.user))) throw notFound('Execution');
  return row;
}

r.get('/terminal/executions/:id(\\d+)', P('executions.view'), wrap(async (req, res) => {
  const row = await ownExecution(req);
  const logs = await db.query('SELECT created_at AS ts, level, step, message FROM execution_logs WHERE execution_id = ? ORDER BY id LIMIT 2000', [row.id]);
  const task = await db.one('SELECT id, task_no, title FROM work_tasks WHERE run_execution_id = ? OR wait_execution_id = ? ORDER BY id DESC LIMIT 1', [row.id, row.id]);
  res.json(Object.assign(presentExec(row), { logs, task: task ? { id: task.id, taskNo: task.task_no, title: task.title } : null }));
}));

// cancel / pause / resume are checked by the ECU (owner or executions.control); rerun submits the same input again.
r.post('/terminal/executions/:id(\\d+)/:action(cancel|pause|resume|rerun)', P('executions.view'), wrap(async (req, res) => {
  const row = await ownExecution(req);
  const a = req.params.action;
  let out;
  if (a === 'rerun') {
    if (row.exec_type !== 'activity') throw badRequest('Only Business Activities can be run again');
    out = await ecu.submit({ type: 'activity', target: row.target_code, input: db.parse(row.input, {}), priority: row.priority, triggerType: 'terminal', parentId: row.id, correlationId: row.correlation_id }, req.user);
    await audit.record(req, 'execution.start', { resourceType: 'activity', resourceId: row.target_code, details: { executionId: out.id, rerunOf: row.id, client: 'runtime' } });
  } else {
    out = await ecu[a](row.id, req.user);
    await audit.record(req, 'execution.' + a, { resourceType: 'execution', resourceId: String(row.id) });
  }
  res.json(out);
}));

// ---- dashboard ----
r.get('/terminal/summary', P('executions.view'), wrap(async (req, res) => {
  const u = req.user;
  const live = await db.one("SELECT SUM(status = 'running') AS running, SUM(status = 'queued') AS queued, SUM(status = 'paused') AS paused FROM executions WHERE user_id = ? AND status IN ('running','queued','paused')", [u.id]);
  const today = await db.one("SELECT COUNT(*) AS total, SUM(status = 'completed') AS completed, SUM(status = 'failed') AS failed, SUM(status = 'cancelled') AS cancelled FROM executions WHERE user_id = ? AND queued_at >= UTC_DATE()", [u.id]);
  const days = Math.max(1, Math.min(Number(req.query.days) || 7, 31));
  const trend = await db.query(`SELECT DATE_FORMAT(queued_at, '%Y-%m-%d') AS day, COUNT(*) AS total, SUM(status = 'completed') AS completed, SUM(status = 'failed') AS failed
    FROM executions WHERE user_id = ? AND queued_at >= DATE_SUB(UTC_DATE(), INTERVAL ? DAY) GROUP BY day ORDER BY day`, [u.id, days - 1]);
  const byDomain = await db.query("SELECT domain, COUNT(*) AS n FROM executions WHERE user_id = ? AND queued_at >= DATE_SUB(UTC_DATE(), INTERVAL ? DAY) GROUP BY domain", [u.id, days - 1]);
  const recent = await db.query(EXEC_SELECT + ' WHERE e.user_id = ? ORDER BY e.id DESC LIMIT 8', [u.id]);
  const t = await tasks.list(u, { status: 'pending,in_progress', limit: 6 });
  const mc = await messages.counts(u);
  const latest = await db.query('SELECT * FROM user_messages WHERE user_id = ? AND is_deleted = 0 ORDER BY id DESC LIMIT 5', [u.id]);
  const favs = await db.query(`SELECT f.activity_code AS code, a.name, a.domain, a.module FROM user_favorites f LEFT JOIN business_activities a ON a.code = f.activity_code
    WHERE f.user_id = ? ORDER BY f.created_at DESC LIMIT 8`, [u.id]);
  const svc = {};
  ['erp', 'mes', 'cps'].forEach((d) => { svc[d] = services.isDomainRunning(d); });
  res.json({
    user: { username: u.username, displayName: u.displayName, roles: (u.roles || []).map((x) => x.name) },
    live: { running: Number(live.running || 0), queued: Number(live.queued || 0), paused: Number(live.paused || 0) },
    today: { total: Number(today.total || 0), completed: Number(today.completed || 0), failed: Number(today.failed || 0), cancelled: Number(today.cancelled || 0) },
    trend: trend.map((x) => ({ day: x.day, total: Number(x.total), completed: Number(x.completed), failed: Number(x.failed) })),
    byDomain: byDomain.map((x) => ({ domain: x.domain, count: Number(x.n) })),
    recent: recent.map(presentExec),
    tasks: { items: t.items, counts: t.counts },
    messages: { counts: mc, latest: latest.map(messages.present) },
    favorites: favs.map((f) => ({ code: f.code, name: f.name || f.code, domain: f.domain || null, module: f.module || null, missing: !f.name })),
    services: svc, ecu: ecu.status(), serverTime: new Date().toISOString(), days
  });
}));

// ---- favorites ----
r.get('/terminal/favorites', P('executions.view'), wrap(async (req, res) => {
  const rows = await db.query(`SELECT f.activity_code AS code, f.created_at AS addedAt, a.name, a.description, a.domain, a.module, a.activity_type AS type
    FROM user_favorites f LEFT JOIN business_activities a ON a.code = f.activity_code WHERE f.user_id = ? ORDER BY f.created_at DESC`, [req.user.id]);
  res.json({ items: rows.map((x) => ({ code: x.code, name: x.name || x.code, description: x.description || null, domain: x.domain || null, module: x.module || null, type: x.type || null, addedAt: x.addedAt, missing: !x.name })) });
}));

r.put('/terminal/favorites/:code', P('executions.view'), wrap(async (req, res) => {
  const a = await db.one(ACT_SELECT + ' WHERE a.code = ?', [req.params.code]);
  if (!a || (await blockedReason(req.user, a) && !auth.can(req.user, 'activities.view'))) throw notFound('Activity');
  const n = await db.one('SELECT COUNT(*) AS n FROM user_favorites WHERE user_id = ?', [req.user.id]);
  if (Number(n.n) >= 200) throw badRequest('At most 200 favorites');
  await db.query('INSERT IGNORE INTO user_favorites (user_id, activity_code) VALUES (?, ?)', [req.user.id, a.code]);
  res.json({ ok: true, favorite: true });
}));

r.delete('/terminal/favorites/:code', P('executions.view'), wrap(async (req, res) => {
  await db.query('DELETE FROM user_favorites WHERE user_id = ? AND activity_code = ?', [req.user.id, req.params.code]);
  res.json({ ok: true, favorite: false });
}));

// ---- directory (recipients for messages and task assignment) ----
r.get('/terminal/directory', wrap(async (req, res) => {
  const s = '%' + String(req.query.q || '') + '%';
  const users = await db.query('SELECT username, display_name AS displayName FROM users WHERE is_active = 1 AND (username LIKE ? OR display_name LIKE ?) ORDER BY display_name LIMIT 100', [s, s]);
  const roles = await db.query('SELECT code, name FROM roles WHERE is_active = 1 ORDER BY name');
  res.json({ users, roles });
}));

// ---- tasks ----
r.get('/tasks', wrap(async (req, res) => { res.json(await tasks.list(req.user, req.query)); }));

r.get('/tasks/:id(\\d+)', wrap(async (req, res) => {
  const t = await tasks.get(Number(req.params.id));
  const row = t && await db.one('SELECT * FROM work_tasks WHERE id = ?', [t.id]);
  const mine = row && (tasks.isAssignee(req.user, row) || row.created_by === req.user.username || row.claimed_by === req.user.username || isController(req.user));
  if (!mine) throw notFound('Task');
  let activity = null;
  if (t.activityCode) {
    const a = await db.one(ACT_SELECT + ' WHERE a.code = ?', [t.activityCode]);
    if (a) {
      const formCode = (await formsByActivity())[a.code] || null;
      const form = formCode ? await db.one("SELECT code, name, content FROM business_resources WHERE kind = 'form' AND code = ?", [formCode]) : null;
      activity = presentActivity(a, { runnable: !(await blockedReason(req.user, a)), form: form ? { code: form.code, name: form.name, content: db.parse(form.content, {}) } : null });
    }
  }
  res.json(Object.assign(t, { activity, canAct: tasks.isAssignee(req.user, row) || row.claimed_by === req.user.username }));
}));

r.post('/tasks', P('tasks.assign'), wrap(async (req, res) => {
  const b = req.body || {};
  if (b.kind === 'activity' && b.activityCode) {
    const a = await db.one(ACT_SELECT + ' WHERE a.code = ?', [b.activityCode]);
    if (!a) throw badRequest('Activity ' + b.activityCode + ' not found');
  }
  const t = await tasks.create({
    kind: b.kind, title: b.title, description: b.description, activityCode: b.activityCode || null, input: b.input, priority: b.priority,
    assignee: b.assignee, dueAt: b.dueAt || null, dueMinutes: b.dueMinutes, escalateMinutes: b.escalateMinutes, escalateTo: b.escalateTo || null, sourceType: 'user', sourceRef: 'Eagle App Runtime', createdBy: req.user.username
  });
  await audit.change(req, 'task.assign', { resourceType: 'task', resourceId: t.taskNo, details: { kind: t.kind, activity: t.activityCode, assignee: b.assignee } });
  res.status(201).json(t);
}));

r.post('/tasks/:id(\\d+)/execute', P('executions.run'), wrap(async (req, res) => {
  const out = await tasks.execute(req.user, Number(req.params.id), (req.body || {}).input);
  await audit.record(req, 'task.execute', { resourceType: 'task', resourceId: out.task.taskNo, details: { executionId: out.execution.id } });
  res.json(out);
}));

r.post('/tasks/:id(\\d+)/complete', wrap(async (req, res) => {
  const t = await tasks.complete(req.user, Number(req.params.id), req.body || {});
  await audit.change(req, 'task.' + (t.decision === 'approved' ? 'approve' : t.decision === 'rejected' ? 'reject' : 'complete'), { resourceType: 'task', resourceId: t.taskNo });
  res.json(t);
}));

r.post('/tasks/:id(\\d+)/cancel', wrap(async (req, res) => {
  const t = await tasks.cancel(req.user, Number(req.params.id), (req.body || {}).reason);
  await audit.change(req, 'task.cancel', { resourceType: 'task', resourceId: t.taskNo });
  res.json(t);
}));

// ---- messages ----
r.get('/messages', wrap(async (req, res) => { res.json(await messages.list(req.user, req.query)); }));
r.get('/messages/counts', wrap(async (req, res) => { res.json(await messages.counts(req.user)); }));

r.post('/messages/read-all', wrap(async (req, res) => {
  const where = ['user_id = ?', 'is_deleted = 0', 'is_read = 0']; const args = [req.user.id];
  const cat = (req.body || {}).category;
  if (cat && messages.CATEGORIES.indexOf(cat) >= 0) { where.push('category = ?'); args.push(cat); }
  const r2 = await db.query('UPDATE user_messages SET is_read = 1 WHERE ' + where.join(' AND '), args);
  res.json({ ok: true, updated: r2.affectedRows, counts: await messages.counts(req.user) });
}));

r.post('/messages/:id(\\d+)/:action(read|unread|star|unstar)', wrap(async (req, res) => {
  const m = await messages.own(req.user, Number(req.params.id));
  const a = req.params.action;
  const set = a === 'read' || a === 'unread' ? ['is_read', a === 'read' ? 1 : 0] : ['is_starred', a === 'star' ? 1 : 0];
  await db.query('UPDATE user_messages SET ' + set[0] + ' = ? WHERE id = ?', [set[1], m.id]);
  res.json(messages.present(await db.one('SELECT * FROM user_messages WHERE id = ?', [m.id])));
}));

r.delete('/messages/:id(\\d+)', wrap(async (req, res) => {
  const m = await messages.own(req.user, Number(req.params.id));
  await db.query('UPDATE user_messages SET is_deleted = 1 WHERE id = ?', [m.id]);
  res.json({ ok: true });
}));

// Sends a message to users (to: ["name", ...]) or, with messages.broadcast, to every user of a role (role: code).
r.post('/messages', wrap(async (req, res) => {
  const b = req.body || {};
  const title = String(b.title || '').trim();
  if (!title) throw badRequest('The message needs a subject');
  let ids = [];
  if (b.role) {
    if (!auth.can(req.user, 'messages.broadcast')) throw new HttpError(403, 'Permission messages.broadcast is required to message a role');
    if (!(await db.one('SELECT id FROM roles WHERE code = ?', [b.role]))) throw badRequest('Unknown role ' + b.role);
    ids = await messages.usersWithRole(b.role);
  } else if (b.group) {
    if (!auth.can(req.user, 'messages.broadcast')) throw new HttpError(403, 'Permission messages.broadcast is required to message a user group');
    if (!(await db.one('SELECT id FROM user_groups WHERE code = ?', [b.group]))) throw badRequest('Unknown user group ' + b.group);
    ids = await messages.usersInGroup(b.group);
  } else {
    const to = (Array.isArray(b.to) ? b.to : String(b.to || '').split(/[,;\s]+/)).map((x) => String(x).trim()).filter(Boolean).slice(0, 50);
    if (!to.length) throw badRequest('Choose at least one recipient');
    const rows = await db.query('SELECT id, username FROM users WHERE is_active = 1 AND username IN (?)', [to]);
    const missing = to.filter((n) => !rows.some((x) => x.username === n));
    if (missing.length) throw badRequest('Unknown or inactive user(s): ' + missing.join(', '));
    ids = rows.map((x) => x.id);
  }
  const n = await messages.send(ids, { category: 'notice', title, body: b.body || '', sender: req.user.username, data: b.replyTo ? { replyTo: Number(b.replyTo) } : null });
  await audit.record(req, 'message.send', { resourceType: 'message', details: { to: b.role ? 'role:' + b.role : b.group ? 'group:' + b.group : b.to, count: n } });
  res.status(201).json({ ok: true, sent: n });
}));

// ---- profile ----
r.put('/terminal/profile', wrap(async (req, res) => {
  const b = req.body || {};
  const name = String(b.displayName === undefined ? req.user.displayName : b.displayName).trim();
  if (!name) throw badRequest('Display name is required');
  if (name.length > 128) throw badRequest('Display name is too long');
  const email = b.email === undefined ? req.user.email : (String(b.email || '').trim() || null);
  if (email && (email.length > 191 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))) throw badRequest('Email address is not valid');
  await db.query('UPDATE users SET display_name = ?, email = ? WHERE id = ?', [name, email, req.user.id]);
  auth.invalidateUser(req.user.id);
  await audit.change(req, 'user.profile', { resourceType: 'user', resourceId: req.user.username });
  res.json({ user: await auth.loadUser(req.user.id) });
}));

module.exports = r;
module.exports.WORKSPACES = WORKSPACES;
