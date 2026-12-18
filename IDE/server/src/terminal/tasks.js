'use strict';
// Work tasks: Business Activities and approvals assigned to a user or to every user of a role.
// Sources: a workflow 'task' node (the workflow waits until the task is done, then resumes with its result),
// a Business Event (handler common.assignTask in a triggered activity) or a manager (POST /tasks).
// Kinds: activity (the operator executes the Business Activity on Eagle Engine; the task completes when that
// execution completes), approval (approve / reject with a comment), manual (the operator confirms completion).
const db = require('../core/db');
const bus = require('../core/bus');
const log = require('../core/logger').child('Tasks');
const messages = require('./messages');
const access = require('./access');

const KINDS = ['activity', 'approval', 'manual'];
const PRIORITIES = ['low', 'normal', 'high'];
const OPEN = ['pending', 'in_progress'];
const DONE = ['completed', 'cancelled', 'expired'];

const ecu = () => require('../ecu/ecu');
const catalog = () => require('../ecu/catalog');

function err(status, message, details) { return Object.assign(new Error(message), { status, details }); }

function present(t) {
  return {
    id: t.id, taskNo: t.task_no, kind: t.kind, title: t.title, description: t.description, activityCode: t.activity_code, activityName: t.activity_name || null,
    domain: t.domain, module: t.module || null, input: db.parse(t.input, {}), priority: t.priority, assigneeUser: t.assignee_username || null, assigneeRole: t.assignee_role,
    sourceType: t.source_type, sourceRef: t.source_ref, waitExecutionId: t.wait_execution_id, runExecutionId: t.run_execution_id,
    status: t.status, decision: t.decision, comment: t.comment, output: db.parse(t.output, null), dueAt: t.due_at,
    escalateAt: t.escalate_at || null, escalateTo: t.escalate_to || null, escalatedAt: t.escalated_at || null,
    createdBy: t.created_by, claimedBy: t.claimed_by, completedBy: t.completed_by, createdAt: t.created_at, startedAt: t.started_at, completedAt: t.completed_at
  };
}

const SELECT = `SELECT t.*, u.username AS assignee_username, a.name AS activity_name, a.module FROM work_tasks t
  LEFT JOIN users u ON u.id = t.assignee_user_id LEFT JOIN business_activities a ON a.code = t.activity_code`;

async function getRow(id) { return db.one(SELECT + ' WHERE t.id = ?', [id]); }
async function get(id) { const t = await getRow(id); return t ? present(t) : null; }

// "user:name", "role:code", or a plain user name.
async function resolveAssignee(spec) {
  const s = String(spec || '').trim();
  if (!s) throw err(400, 'The task needs an assignee (user:<name> or role:<code>)');
  if (/^role:/.test(s)) {
    const code = s.slice(5);
    if (!(await db.one('SELECT id FROM roles WHERE code = ?', [code]))) throw err(400, 'Unknown role ' + code);
    return { userId: null, role: code };
  }
  const name = s.replace(/^user:/, '');
  const u = await db.one('SELECT id, is_active FROM users WHERE username = ?', [name]);
  if (!u) throw err(400, 'Unknown user ' + name);
  if (!u.is_active) throw err(400, 'User ' + name + ' is deactivated');
  return { userId: u.id, role: null };
}

async function recipients(t) {
  if (t.assignee_user_id) return [t.assignee_user_id];
  if (t.assignee_role) return messages.usersWithRole(t.assignee_role);
  return [];
}

function template(text, vars) {
  return String(text || '').replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, p) => {
    const v = p.split('.').reduce((o, k) => (o === null || o === undefined ? undefined : o[k]), vars || {});
    return v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  });
}

async function emitTask(t, ids) {
  const userIds = ids || await recipients(t);
  const p = present(t);
  bus.emit('inbox', { userIds, topic: 'task', data: p });
  bus.emit('task', p);
}

// spec: { kind, title, description, activityCode, input, priority, assignee, dueMinutes | dueAt, escalateMinutes, escalateTo,
//         sourceType, sourceRef, waitExecutionId, waitNode, createdBy, vars }
async function create(spec) {
  const kind = KINDS.indexOf(spec.kind) >= 0 ? spec.kind : (spec.activityCode ? 'activity' : 'manual');
  let domain = 'common';
  if (kind === 'activity') {
    if (!spec.activityCode) throw err(400, 'An activity task needs the Business Activity to execute');
    const act = await catalog().find('activity', spec.activityCode);
    if (!act) throw err(400, 'Activity ' + spec.activityCode + ' not found');
    domain = act.domain;
  }
  const who = await resolveAssignee(spec.assignee);
  const title = template(spec.title || (spec.activityCode ? 'Execute ' + spec.activityCode : 'Task'), spec.vars).slice(0, 191);
  const input = spec.input && typeof spec.input === 'object' && !Array.isArray(spec.input) ? spec.input : {};
  let due = null;
  if (spec.dueAt) { due = new Date(spec.dueAt); if (isNaN(due.getTime())) throw err(400, 'Due time is not a valid date'); }
  else if (Number(spec.dueMinutes) > 0) due = new Date(Date.now() + Number(spec.dueMinutes) * 60000);
  // SLA: escalated after escalateMinutes (before the due time, when there is one), to escalateTo or the same assignee.
  let escAt = null; let escTo = null;
  if (Number(spec.escalateMinutes) > 0) {
    escAt = new Date(Date.now() + Number(spec.escalateMinutes) * 60000);
    if (due && escAt >= due) throw err(400, 'The task must escalate before it is due');
    if (spec.escalateTo) { await resolveAssignee(spec.escalateTo); escTo = String(spec.escalateTo).trim().slice(0, 100); }
  } else if (spec.escalateTo) throw err(400, 'Give the minutes after which the task escalates');
  const r = await db.query(`INSERT INTO work_tasks (task_no, kind, title, description, activity_code, domain, input, priority, assignee_user_id, assignee_role,
      source_type, source_ref, wait_execution_id, wait_node, due_at, escalate_at, escalate_to, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ['TMP-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8), kind, title, spec.description ? template(spec.description, spec.vars).slice(0, 4000) : null,
    spec.activityCode || null, domain, JSON.stringify(input), PRIORITIES.indexOf(spec.priority) >= 0 ? spec.priority : 'normal', who.userId, who.role,
    ['process', 'event', 'user', 'system'].indexOf(spec.sourceType) >= 0 ? spec.sourceType : 'user', spec.sourceRef ? String(spec.sourceRef).slice(0, 191) : null,
    spec.waitExecutionId || null, spec.waitNode || null, due, escAt, escTo, spec.createdBy || null]);
  const d = new Date();
  const no = 'TK-' + d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, '0') + String(d.getUTCDate()).padStart(2, '0') + '-' + String(r.insertId).padStart(5, '0');
  await db.query('UPDATE work_tasks SET task_no = ? WHERE id = ?', [no, r.insertId]);
  const t = await getRow(r.insertId);
  const ids = await recipients(t);
  const src = t.source_type === 'process' ? 'Process: ' + t.source_ref : t.source_type === 'event' ? 'Event: ' + t.source_ref : 'Assigned by ' + (t.created_by || 'Eagle Engine');
  await messages.send(ids, {
    category: kind === 'approval' ? 'process' : 'activity',
    title: kind === 'approval' ? 'Approval Requested' : 'New Activity Assigned',
    body: t.title + (t.description ? '\n' + t.description : ''),
    sender: t.created_by,
    data: { taskId: t.id, taskNo: no, kind, activity: t.activity_code, priority: t.priority, dueAt: due ? due.toISOString() : null, source: src, input }
  });
  await emitTask(t, ids);
  log.info('Task ' + no + ' (' + kind + (t.activity_code ? ' ' + t.activity_code : '') + ') assigned to ' + (t.assignee_role ? 'role ' + t.assignee_role : spec.assignee));
  return present(t);
}

function isAssignee(user, t) {
  if (t.assignee_user_id === user.id) return true;
  return !!t.assignee_role && (user.roles || []).some((r) => r.code === t.assignee_role);
}
function canSee(user, t) { return isAssignee(user, t) || t.created_by === user.username || t.claimed_by === user.username || user.isSystemAdmin || (user.permissions || []).indexOf('executions.control') >= 0; }

async function visible(user, id) {
  const t = await getRow(id);
  if (!t || !canSee(user, t)) throw err(404, 'Task not found');
  return t;
}

// Tasks of the user: assigned to them or to one of their roles. scope=created: tasks they assigned.
async function list(user, q) {
  let base; let baseArgs;
  if (q.scope === 'created') { base = 't.created_by = ?'; baseArgs = [user.username]; }
  else {
    const roles = (user.roles || []).map((r) => r.code);
    base = '(t.assignee_user_id = ?' + (roles.length ? ' OR t.assignee_role IN (?)' : '') + ' OR t.claimed_by = ?)';
    baseArgs = [user.id].concat(roles.length ? [roles] : []).concat([user.username]);
  }
  const where = [base]; const args = baseArgs.slice();
  if (q.status && q.status !== 'all') { where.push('t.status IN (?)'); args.push(String(q.status).split(',')); }
  if (q.kind) { where.push('t.kind = ?'); args.push(q.kind); }
  if (q.q) { where.push('(t.title LIKE ? OR t.task_no LIKE ? OR t.activity_code LIKE ? OR t.source_ref LIKE ?)'); const s = '%' + q.q + '%'; args.push(s, s, s, s); }
  const limit = Math.max(1, Math.min(Number(q.limit) || 200, 500));
  const rows = await db.query(SELECT + ' WHERE ' + where.join(' AND ') + " ORDER BY FIELD(t.status, 'in_progress', 'pending') DESC, FIELD(t.priority, 'high', 'normal', 'low'), t.due_at IS NULL, t.due_at, t.id DESC LIMIT ?", args.concat([limit]));
  const cnt = await db.query('SELECT t.status, COUNT(*) AS n FROM work_tasks t WHERE ' + base + ' GROUP BY t.status', baseArgs);
  const counts = { pending: 0, in_progress: 0, completed: 0, cancelled: 0, expired: 0 };
  cnt.forEach((c) => { counts[c.status] = Number(c.n); });
  return { items: rows.map(present), counts };
}

// Executes the task's Business Activity as the current user. The task is claimed so another member
// of the role cannot run it at the same time; it completes when the execution completes.
async function execute(user, id, input) {
  const t = await visible(user, id);
  if (!isAssignee(user, t) && t.claimed_by !== user.username) throw err(403, 'This task is assigned to ' + (t.assignee_role ? 'role ' + t.assignee_role : 'another user'));
  if (t.kind !== 'activity') throw err(409, 'Only activity tasks are executed; use Approve / Reject or Mark Completed');
  if (t.status === 'in_progress' && t.run_execution_id) {
    const run = await db.one('SELECT status FROM executions WHERE id = ?', [t.run_execution_id]);
    if (run && ecu().TERMINAL.indexOf(run.status) < 0) throw err(409, 'The task is already being executed (execution #' + t.run_execution_id + ')');
  }
  if (DONE.indexOf(t.status) >= 0) throw err(409, 'The task is ' + t.status);
  const claim = await db.query("UPDATE work_tasks SET status = 'in_progress', claimed_by = ?, started_at = COALESCE(started_at, UTC_TIMESTAMP(3)) WHERE id = ? AND status IN ('pending','in_progress') AND (claimed_by IS NULL OR claimed_by = ?)", [user.username, id, user.username]);
  if (!claim.affectedRows) throw err(409, 'The task was taken by ' + (await getRow(id)).claimed_by);
  let exec;
  try {
    const merged = Object.assign({}, db.parse(t.input, {}), input && typeof input === 'object' && !Array.isArray(input) ? input : {});
    exec = await ecu().submit({ type: 'activity', target: t.activity_code, input: merged, triggerType: 'task', correlationId: 'task:' + t.task_no }, user);
  } catch (e) {
    // The activity could not be submitted (permission, validation, service stopped): the task stays open.
    await db.query("UPDATE work_tasks SET status = 'pending', claimed_by = NULL, run_execution_id = NULL WHERE id = ? AND status = 'in_progress'", [id]);
    throw e;
  }
  await db.query('UPDATE work_tasks SET run_execution_id = ? WHERE id = ?', [exec.id, id]);
  await emitTask(await getRow(id));
  return { task: await get(id), execution: exec };
}

// Finishes a task (status completed / cancelled / expired), tells the people involved and resumes a waiting workflow.
async function finish(t, status, fields, by) {
  const r = await db.query(`UPDATE work_tasks SET status = ?, decision = ?, comment = ?, output = ?, completed_by = ?, completed_at = UTC_TIMESTAMP(3)
    WHERE id = ? AND status IN ('pending','in_progress')`, [status, fields.decision || null, fields.comment || null, fields.output === undefined || fields.output === null ? null : JSON.stringify(fields.output), by || null, t.id]);
  if (!r.affectedRows) throw err(409, 'The task is already ' + (await getRow(t.id)).status);
  const done = await getRow(t.id);
  const ids = await recipients(done);
  if (done.created_by && done.created_by !== by) {
    const creator = await db.one('SELECT id FROM users WHERE username = ?', [done.created_by]);
    if (creator) await messages.send([creator.id], { category: done.kind === 'approval' ? 'process' : 'activity', title: 'Task ' + label(status, done.decision), body: done.title + (fields.comment ? '\n' + fields.comment : ''), sender: by, data: { taskId: done.id, taskNo: done.task_no, status, decision: done.decision } });
  }
  await emitTask(done, ids);
  if (done.wait_execution_id) resumeWorkflow(done.wait_execution_id).catch((e) => log.warn('Could not resume execution #' + done.wait_execution_id + ' after task ' + done.task_no + ': ' + e.message));
  return present(done);
}

function label(status, decision) { return status === 'completed' ? (decision ? (decision === 'approved' ? 'Approved' : 'Rejected') : 'Completed') : status === 'expired' ? 'Expired' : 'Cancelled'; }

// Approve / reject (approval tasks) or confirm completion (manual tasks).
async function complete(user, id, b) {
  const t = await visible(user, id);
  if (!isAssignee(user, t)) throw err(403, 'Only the assignee can complete this task');
  if (DONE.indexOf(t.status) >= 0) throw err(409, 'The task is already ' + t.status);
  if (t.kind === 'activity') throw err(409, 'Activity tasks complete when their Business Activity has been executed successfully');
  let decision = null;
  if (t.kind === 'approval') {
    decision = b.decision;
    if (decision !== 'approved' && decision !== 'rejected') throw err(400, 'Choose Approve or Reject');
    if (decision === 'rejected' && !String(b.comment || '').trim()) throw err(400, 'A rejection needs a comment');
  }
  return finish(t, 'completed', { decision, comment: b.comment ? String(b.comment).slice(0, 4000) : null, output: b.output && typeof b.output === 'object' ? b.output : null }, user.username);
}

async function cancel(user, id, reason) {
  const t = await visible(user, id);
  const may = isAssignee(user, t) || t.created_by === user.username || user.isSystemAdmin || (user.permissions || []).indexOf('executions.control') >= 0;
  if (!may) throw err(403, 'You cannot cancel this task');
  if (DONE.indexOf(t.status) >= 0) throw err(409, 'The task is already ' + t.status);
  if (t.run_execution_id) {
    const run = await db.one('SELECT status FROM executions WHERE id = ?', [t.run_execution_id]);
    if (run && ecu().TERMINAL.indexOf(run.status) < 0) throw err(409, 'Stop execution #' + t.run_execution_id + ' first');
  }
  if (!String(reason || '').trim()) throw err(400, 'Give a reason for cancelling the task');
  return finish(t, 'cancelled', { comment: String(reason).slice(0, 4000) }, user.username);
}

// Tasks past their due time expire (a waiting workflow continues and can route on task.status).
async function expireDue() {
  const rows = await db.query("SELECT * FROM work_tasks WHERE status = 'pending' AND due_at IS NOT NULL AND due_at < UTC_TIMESTAMP(3) LIMIT 200");
  for (const t of rows) {
    try { await finish(t, 'expired', { comment: 'Not done before ' + new Date(t.due_at).toISOString() }, 'system'); } catch (e) { /* changed meanwhile */ }
  }
  return rows.length;
}

// SLA escalation: open tasks past escalate_at go to their escalation assignee with high priority (once); the old and
// new assignees and the creator are told.
async function escalateDue() {
  const rows = await db.query("SELECT * FROM work_tasks WHERE status IN ('pending','in_progress') AND escalate_at IS NOT NULL AND escalated_at IS NULL AND escalate_at < UTC_TIMESTAMP(3) LIMIT 200");
  for (const t of rows) {
    try {
      const before = await recipients(t);
      let to = { userId: t.assignee_user_id, role: t.assignee_role };
      if (t.escalate_to) { try { to = await resolveAssignee(t.escalate_to); } catch (e) { log.warn('Task ' + t.task_no + ': escalation assignee ' + t.escalate_to + ' is not valid (' + e.message + '); it stays with its assignee'); } }
      const r = await db.query("UPDATE work_tasks SET escalated_at = UTC_TIMESTAMP(3), priority = 'high', assignee_user_id = ?, assignee_role = ? WHERE id = ? AND escalated_at IS NULL AND status IN ('pending','in_progress')",
        [to.userId, to.role, t.id]);
      if (!r.affectedRows) continue;
      const now = await getRow(t.id);
      const after = await recipients(now);
      const creator = t.created_by ? await db.one('SELECT id FROM users WHERE username = ?', [t.created_by]) : null;
      const ids = Array.from(new Set(before.concat(after, creator ? [creator.id] : [])));
      const target = now.assignee_role ? 'role ' + now.assignee_role : now.assignee_username || '?';
      await messages.send(ids, {
        category: now.kind === 'approval' ? 'process' : 'activity', title: 'Task Escalated', sender: 'Eagle Engine',
        body: now.title + ' (' + now.task_no + ') was not done in time and now goes to ' + target + ' with high priority.',
        data: { taskId: now.id, taskNo: now.task_no, escalatedTo: target, dueAt: now.due_at }
      });
      await emitTask(now, after);
      log.info('Task ' + now.task_no + ' escalated to ' + target);
    } catch (e) { log.warn('Escalating task ' + t.task_no + ' failed: ' + e.message); }
  }
  return rows.length;
}

// Requeues a workflow execution that is paused waiting for a task (the workflow 'task' node reads the result).
async function resumeWorkflow(executionId) {
  for (let i = 0; i < 60; i++) {
    const row = await db.one('SELECT status FROM executions WHERE id = ?', [executionId]);
    if (!row || ecu().TERMINAL.indexOf(row.status) >= 0) return false;
    if (row.status === 'paused') return ecu().resumeSystem(executionId, 'task completed');
    await new Promise((r) => setTimeout(r, 500)); // still running: the workflow is saving its waiting state
  }
  return false;
}

// Activity tasks follow their execution: completed -> task completed; failed / cancelled -> back to pending.
function onExecution(e) {
  if (!e || ecu().TERMINAL.indexOf(e.status) < 0) return;
  if (e.triggerType === 'terminal' && e.status !== 'cancelled') resultMessage(e).catch((x) => log.warn('Result message for execution #' + e.id + ' failed: ' + x.message));
  // A fast execution can finish before execute() stored run_execution_id: the correlation id names the task.
  const no = /^task:/.test(e.correlationId || '') ? e.correlationId.slice(5) : null;
  db.one("SELECT * FROM work_tasks WHERE status = 'in_progress' AND (run_execution_id = ? OR (run_execution_id IS NULL AND task_no = ?))", [e.id, no]).then(async (t) => {
    if (!t) return;
    if (e.status === 'completed') { await finish(t, 'completed', { output: e.output, comment: 'Executed as #' + e.id }, t.claimed_by); return; }
    await db.query("UPDATE work_tasks SET status = 'pending', claimed_by = NULL, comment = ? WHERE id = ? AND status = 'in_progress'", ['Execution #' + e.id + ' ' + e.status + (e.error ? ': ' + String(e.error).slice(0, 500) : ''), t.id]);
    const u = t.claimed_by ? await db.one('SELECT id FROM users WHERE username = ?', [t.claimed_by]) : null;
    if (u) await messages.send([u.id], { category: 'activity', title: 'Activity ' + (e.status === 'failed' ? 'Failed' : 'Cancelled'), body: t.title + ' (' + t.task_no + ') — execution #' + e.id + ' ' + e.status + (e.error ? ': ' + e.error : '') + '. The task is open again.', data: { taskId: t.id, taskNo: t.task_no, executionId: e.id } });
    await emitTask(await getRow(t.id));
  }).catch((x) => log.warn('Task update for execution #' + e.id + ' failed: ' + x.message));
}

// Activities started from the operator screens report their result in the user's Messages.
async function resultMessage(e) {
  const u = await db.one('SELECT user_id FROM executions WHERE id = ?', [e.id]);
  if (!u || !u.user_id) return;
  const ok = e.status === 'completed';
  await messages.send([u.user_id], {
    category: 'activity', title: 'Activity ' + (ok ? 'Completed' : 'Failed'), sender: 'Eagle Engine',
    body: (e.targetName || e.targetCode) + ' (#' + e.id + ') ' + (ok ? 'completed' + (e.durationMs !== null && e.durationMs !== undefined ? ' in ' + e.durationMs + ' ms' : '') : 'failed: ' + (e.error || 'unknown error')),
    data: { executionId: e.id, activity: e.targetCode, status: e.status }
  });
}

let started = false;
function start() {
  if (started) return;
  started = true;
  bus.on('execution', onExecution);
}

module.exports = { KINDS, PRIORITIES, OPEN, DONE, create, get, list, execute, complete, cancel, expireDue, escalateDue, resumeWorkflow, present, start, access, isAssignee };
