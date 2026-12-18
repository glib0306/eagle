'use strict';
// Business Execution Control Unit (ECU).
// Every Business Activity, Workflow and Business Script execution is queued in BizDB, dispatched
// with a concurrency limit, logged, timed out, cancellable, and recovered after a restart.
const db = require('../core/db');
const bus = require('../core/bus');
const config = require('../core/config');
const log = require('../core/logger').child('ECU');
const auth = require('../security/auth');
const catalog = require('./catalog');
const argsLib = require('./args');
const handlers = require('./handlers');
const scriptRunner = require('./script-runner');
const workflowEngine = require('./workflow-engine');
const access = require('../terminal/access');
const grantsLib = require('./grants');
const appdata = require('../resources/appdata');
const decisions = require('../resources/decisions');
const tasks = () => require('../terminal/tasks');

const MAX_DEPTH = 5;
const TERMINAL = ['completed', 'failed', 'cancelled'];

const state = {
  status: 'stopped', // running | paused | stopped
  startedAt: null,
  active: new Map(), // executionId -> runtime handle
  dispatching: false,
  domainCheck: () => true,
  events: null
};

function setDomainCheck(fn) { state.domainCheck = fn; }
function setEvents(ev) { state.events = ev; }

function emit(exec) { bus.emit('execution', exec); }
function emitStatus() { bus.emit('ecu', status()); }

function status() {
  return { status: state.status, startedAt: state.startedAt, running: state.active.size, maxConcurrent: config.get().execution.maxConcurrent };
}

// ---- execution log (batched) ----
let logBuf = [];
let logTimer = null;
function execLog(executionId, level, message, step) {
  logBuf.push([executionId, new Date(), level, step || null, String(message).slice(0, 4000)]);
  bus.emit('executionLog', { executionId, level, message: String(message), step: step || null, ts: new Date().toISOString() });
  if (!logTimer) logTimer = setTimeout(flushLogs, 300);
}
// Flushes run one after another: a flush awaited when an execution ends also waits for a timer flush whose insert is
// still in progress, so an execution is never reported finished before its log lines are stored.
let logWrites = Promise.resolve();
function flushLogs() {
  if (logTimer) { clearTimeout(logTimer); logTimer = null; }
  logWrites = logWrites.then(async () => {
    if (!logBuf.length) return;
    const rows = logBuf; logBuf = [];
    try { await db.query('INSERT INTO execution_logs (execution_id, created_at, level, step, message) VALUES ?', [rows]); }
    catch (e) { log.error('Failed to write execution logs', e); }
  });
  return logWrites;
}

function hasPerm(user, perm) { return auth.can(user, perm); }

function permError(msg) { return Object.assign(new Error(msg), { status: 403, code: 'FORBIDDEN' }); }

// The user's own permission, or a grant of an activity this work runs inside (see grants.js).
function allowed(ctx, perm, tables) { return hasPerm(ctx.user, perm) || grantsLib.covers(ctx.grants, perm, tables); }
function need(ctx, perm, tables, what) {
  if (!allowed(ctx, perm, tables)) throw permError((what || 'This step') + ' requires permission ' + perm + (tables && tables.length ? ' for ' + tables.join(', ') : ''));
}

// ---- submission ----
// spec: { type, target (code or id), input, priority, triggerType, triggerId, depth, idempotencyKey, correlationId, parentId, attempt }
async function submit(spec, user) {
  if (state.status === 'stopped') throw Object.assign(new Error('The Execution Control Unit is stopped'), { status: 503 });
  if (!user || !hasPerm(user, 'executions.run')) throw permError('Permission executions.run is required to start executions');
  const type = spec.type;
  const target = await catalog.require(type, spec.target);
  catalog.checkRunnable(type, target);
  if (!state.domainCheck(target.domain)) throw Object.assign(new Error('The ' + target.domain.toUpperCase() + ' service is stopped'), { status: 503 });
  if (type === 'activity' && target.required_permission && !hasPerm(user, target.required_permission)) {
    throw permError('Activity ' + target.code + ' requires permission ' + target.required_permission);
  }
  if (type === 'activity') await access.check(user, target);
  const depth = spec.depth || 0;
  if (depth > MAX_DEPTH) throw new Error('Trigger chain is deeper than ' + MAX_DEPTH + ' levels');
  let input = spec.input === undefined || spec.input === null ? {} : spec.input;
  if (typeof input !== 'object' || Array.isArray(input)) throw Object.assign(new Error('Input must be a JSON object'), { status: 400 });
  if (type === 'activity') {
    const v = argsLib.validate(target.input_args, input, 'input');
    if (v.errors.length) throw Object.assign(new Error(v.errors.join('; ')), { status: 400 });
    input = v.values;
  }
  const timeout = target.timeout_ms || config.get().execution.defaultTimeoutMs;
  if (spec.idempotencyKey) {
    const dup = await db.one('SELECT id, status FROM executions WHERE idempotency_key = ?', [spec.idempotencyKey]);
    if (dup) return Object.assign(await get(dup.id), { duplicate: true });
  }
  let res;
  try {
    res = await db.query(`INSERT INTO executions (exec_type, target_id, target_code, target_name, target_version, domain, status, priority, input,
      trigger_type, trigger_id, trigger_depth, idempotency_key, correlation_id, parent_id, attempt, timeout_ms, user_id, username)
      VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [type, target.id, target.code, target.name, target.version || 1, target.domain, Math.max(-9, Math.min(9, spec.priority || 0)), JSON.stringify(input),
      spec.triggerType || 'manual', spec.triggerId || null, depth, spec.idempotencyKey || null, spec.correlationId || null,
      spec.parentId || null, spec.attempt || 1, timeout, user.id, user.username]);
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY' && spec.idempotencyKey) {
      const dup = await db.one('SELECT id FROM executions WHERE idempotency_key = ?', [spec.idempotencyKey]);
      return Object.assign(await get(dup.id), { duplicate: true });
    }
    throw e;
  }
  const exec = await get(res.insertId);
  emit(exec);
  setImmediate(dispatch);
  return exec;
}

async function get(id) {
  const r = await db.one('SELECT * FROM executions WHERE id = ?', [id]);
  return r ? present(r) : null;
}

function present(r) {
  return {
    id: r.id, type: r.exec_type, targetId: r.target_id, targetCode: r.target_code, targetName: r.target_name, targetVersion: r.target_version,
    domain: r.domain, status: r.status, progress: r.progress, priority: r.priority,
    input: db.parse(r.input), output: db.parse(r.output), error: r.error, triggerType: r.trigger_type, triggerId: r.trigger_id,
    correlationId: r.correlation_id, parentId: r.parent_id, attempt: r.attempt, timeoutMs: r.timeout_ms, username: r.username,
    queuedAt: r.queued_at, startedAt: r.started_at, finishedAt: r.finished_at, durationMs: r.duration_ms,
    hasState: !!r.state
  };
}

// ---- dispatch ----
// A call while a dispatch is under way is not lost: it is remembered and the queue is read again afterwards (else an
// execution queued just after the last read waits for the next one).
async function dispatch() {
  if (state.dispatching) { state.dispatchAgain = true; return; }
  state.dispatching = true;
  state.dispatchAgain = false;
  try {
    while (state.status === 'running' && state.active.size < config.get().execution.maxConcurrent) {
      const next = await db.one("SELECT id FROM executions WHERE status = 'queued' ORDER BY priority DESC, id ASC LIMIT 1");
      if (!next) break;
      const claimed = await db.query("UPDATE executions SET status = 'running', started_at = COALESCE(started_at, UTC_TIMESTAMP(3)) WHERE id = ? AND status = 'queued'", [next.id]);
      if (!claimed.affectedRows) continue;
      const row = await db.one('SELECT * FROM executions WHERE id = ?', [next.id]);
      startRun(row);
    }
  } catch (e) {
    log.error('Dispatch failed', e);
  } finally {
    state.dispatching = false;
    if (state.dispatchAgain) setImmediate(dispatch);
  }
}

function startRun(row) {
  const handle = { id: row.id, cancelled: false, pauseRequested: false, cancelFns: [], progress: row.progress, lastProgressWrite: 0 };
  state.active.set(row.id, handle);
  emit(present(row));
  emitStatus();
  run(row, handle).catch((e) => log.error('Execution #' + row.id + ' crashed', e)).then(() => {
    state.active.delete(row.id);
    emitStatus();
    setImmediate(dispatch);
  });
}

function makeContext(row, handle, user, depth) {
  const ctx = {
    executionId: row.id,
    user,
    depth,
    correlationId: row.correlation_id || String(row.id),
    triggerType: row.trigger_type,
    log: (level, msg, step) => execLog(row.id, level, msg, step),
    progress: (p) => {
      const v = Math.max(0, Math.min(100, Math.round(Number(p) || 0)));
      if (v === handle.progress) return;
      handle.progress = v;
      bus.emit('executionProgress', { id: row.id, progress: v });
      const now = Date.now();
      if (now - handle.lastProgressWrite > 500 || v === 100) {
        handle.lastProgressWrite = now;
        db.query('UPDATE executions SET progress = ? WHERE id = ?', [v, row.id]).catch(() => {});
      }
    },
    onCancel: (fn) => { handle.cancelFns.push(fn); },
    isCancelled: () => handle.cancelled,
    isPauseRequested: () => handle.pauseRequested,
    sleep: (ms) => new Promise((resolve, reject) => {
      if (handle.cancelled) { reject(Object.assign(new Error('Cancelled'), { code: 'CANCELLED' })); return; }
      const t = setTimeout(resolve, Math.max(0, ms));
      handle.cancelFns.push(() => { clearTimeout(t); reject(Object.assign(new Error('Cancelled'), { code: 'CANCELLED' })); });
    }),
    grants: [],
    publishRaw: (code, payload) => state.events.publish(code, payload, { source: 'execution:' + row.id, user, depth: (row.trigger_depth || 0) + 1, correlationId: ctx.correlationId }),
    saveState: (st) => db.query('UPDATE executions SET state = ? WHERE id = ?', [JSON.stringify(st), row.id]),
    // Human tasks (workflow 'task' node): the workflow waits in status paused until the task is done.
    createTask: (spec) => tasks().create(Object.assign({}, spec, {
      sourceType: 'process', sourceRef: row.exec_type + ':' + row.target_code + '#' + row.id, waitExecutionId: row.id, waitNode: spec.node,
      createdBy: user.username
    })),
    taskResult: async (tid) => {
      const t = await tasks().get(tid);
      if (!t) return null;
      return { done: tasks().DONE.indexOf(t.status) >= 0, status: t.status, decision: t.decision, output: t.output, comment: t.comment, completedBy: t.completedBy, taskNo: t.taskNo };
    }
  };
  return bind(ctx);
}

// Functions that act for the context are bound to the context object itself, so a derived context
// (nested run, activity with grants) checks its own depth and grants instead of its parent's.
function bind(c) {
  c.can = (perm, tables) => allowed(c, perm, tables);
  c.publish = (code, payload) => { need(c, 'events.publish', null, 'Publishing events'); return c.publishRaw(code, payload); };
  c.runActivity = (code, input) => runNestedActivity(code, input, c);
  c.runScript = (code, input) => runNestedScript(code, input, c);
  c.call = c.runActivity;
  c.runDecision = (code, input) => decisions.evaluate(code, input);
  // Workflow http steps (ecu/http-call.js: this computer and the allowed networks only).
  c.http = (o) => require('./http-call').call(o);
  // Workflow ai steps: the local AI gateway, for users with ai.use.
  c.ai = (messages) => {
    if (!c.user || !hasPerm(c.user, 'ai.use')) throw permError('AI steps need the permission ai.use');
    return require('../ai/gateway').chat(messages, { purpose: 'workflow', username: c.user.username });
  };
  // Workflow wait steps: the next Business Event with the code (and condition), or null after ms.
  c.waitEvent = (code, cond, ms) => new Promise((resolve, reject) => {
    const bus = require('../core/bus');
    let done = false;
    const finish = (v, e) => { if (done) return; done = true; bus.removeListener('event', on); clearTimeout(t); if (e) reject(e); else resolve(v); };
    const on = (evt) => { try { if (evt && evt.code === code && (!cond || cond(evt))) finish(evt); } catch (e) { /* a condition that fails does not match */ } };
    const t = setTimeout(() => finish(null), Math.max(1000, Math.min(Number(ms) || 60000, 86400000)));
    bus.on('event', on);
    if (c.onCancel) c.onCancel(() => finish(null, Object.assign(new Error('Cancelled'), { code: 'CANCELLED' })));
  });
  // Workflow notify steps: an inbox message (category process) to the active users among the recipients.
  c.notify = async (recipients, msg) => {
    const m = require('../terminal/messages');
    const ids = await m.recipientIds(recipients);
    if (!ids.length) throw new Error('No active user among the recipients ' + (recipients || []).join(', '));
    await m.send(ids, { category: 'process', title: msg.title, body: msg.body, data: msg.data, sender: (c.user && c.user.username) || 'workflow' });
    return ids.length;
  };
  c.data = (method, a) => dataOp(c, method, a || {});
  return c;
}

function derive(ctx, extra) { return bind(Object.assign({}, ctx, extra)); }

function childCtx(ctx) {
  if (ctx.depth + 1 > MAX_DEPTH) throw new Error('Nested execution depth exceeds ' + MAX_DEPTH);
  // Nested runs share the parent's saved state, so only the top-level workflow can wait for human tasks.
  return derive(ctx, { depth: ctx.depth + 1, progress: () => {}, createTask: null, taskResult: null });
}

// Business data for scripts (eagle.data): the same checks as the data.* handlers, with the context's grants.
async function dataOp(ctx, method, a) {
  const actor = ctx.user ? ctx.user.username : null;
  switch (method) {
    case 'query': need(ctx, 'database.view', [a.table], 'Reading ' + a.table); return appdata.query(a, { rowUser: actor });
    case 'insert': need(ctx, 'database.manage', [a.table], 'Changing ' + a.table); return appdata.insert(a.table, a.values, { actor });
    case 'update': need(ctx, 'database.manage', [a.table], 'Changing ' + a.table); return appdata.update(a.table, a.key, a.values, { actor });
    case 'delete': need(ctx, 'database.manage', [a.table], 'Changing ' + a.table); return appdata.remove(a.table, a.key, { actor });
    case 'transition': need(ctx, 'database.manage', [a.table], 'Changing ' + a.table); return appdata.transition(a.table, a.key, a.transition, { actor, can: (p) => !!ctx.user && hasPerm(ctx.user, p), note: a.note });
    case 'batch': { const t = appdata.tablesOf(a.ops); need(ctx, 'database.manage', t, 'Changing ' + t.join(', ')); return appdata.batch(a.ops, { actor, can: (p) => !!ctx.user && hasPerm(ctx.user, p) }); }
    case 'sequence': return appdata.nextSequence(a.name, a);
    default: throw new Error('Unknown data operation ' + method);
  }
}

async function runNestedActivity(code, input, ctx) {
  const act = await catalog.require('activity', code);
  catalog.checkRunnable('activity', act);
  return runActivity(act, input, childCtx(ctx));
}

async function runNestedScript(code, input, ctx) {
  const sc = await catalog.require('script', code);
  catalog.checkRunnable('script', sc);
  return runScript(sc, input, childCtx(ctx));
}

function runScript(sc, input, ctx) {
  return scriptRunner.run({ source: sc.source, input, name: sc.code, timeoutMs: sc.timeout_ms || undefined }, ctx);
}

// Runs one Business Activity (simple / scripting / process) with argument validation and permission checks.
async function runActivity(act, input, ctxIn, wfState) {
  if (!state.domainCheck(act.domain)) throw new Error('The ' + act.domain.toUpperCase() + ' service is stopped');
  if (act.required_permission && !hasPerm(ctxIn.user, act.required_permission)) throw permError('Activity ' + act.code + ' requires permission ' + act.required_permission);
  await access.check(ctxIn.user, act);
  // The activity's grants apply to its own work and everything it calls; they never satisfy the activity's own gate above.
  const own = grantsLib.parse(act.grants).grants;
  const ctx = own.length ? derive(ctxIn, { grants: grantsLib.merge(ctxIn.grants, own) }) : ctxIn;
  const vin = argsLib.validate(act.input_args, input, 'input');
  if (vin.errors.length) throw new Error(vin.errors.join('; '));
  let result;
  if (act.activity_type === 'simple') {
    const h = handlers.get(act.handler);
    if (!h) throw new Error('Handler ' + act.handler + ' is not available');
    if (!state.domainCheck(h.domain)) throw new Error('The ' + h.domain.toUpperCase() + ' service is stopped');
    const cfg = db.parse(act.config, {});
    // Locked configuration (always with grants): the caller's input cannot replace what the developer configured.
    const locked = !!act.lock_config || own.length > 0;
    const hin = argsLib.validate(h.inputs, locked ? Object.assign({}, vin.values, cfg) : Object.assign({}, cfg, vin.values), 'input');
    if (hin.errors.length) throw new Error(hin.errors.join('; '));
    if (h.permission && !allowed(ctx, h.permission, h.tables ? h.tables(hin.values) : null)) throw permError('Handler ' + h.name + ' requires permission ' + h.permission);
    result = await h.run(hin.values, ctx);
  } else if (act.activity_type === 'scripting') {
    const sc = await catalog.require('script', act.script_id);
    result = await runScript(sc, vin.values, ctx);
  } else if (act.activity_type === 'process') {
    const wf = await catalog.require('workflow', act.workflow_id);
    const st = wfState || workflowEngine.initialState(wf.definition, vin.values, wf.version);
    const r = await workflowEngine.run(wf.definition, st, ctx);
    if (r.paused) return { __paused: true, __waiting: !!r.waiting };
    result = r.output;
  } else {
    throw new Error('Unknown activity type ' + act.activity_type);
  }
  const vout = argsLib.validate(act.output_args, result && typeof result === 'object' && !Array.isArray(result) ? result : { result }, 'output');
  if (vout.errors.length) throw new Error(vout.errors.join('; '));
  return vout.values;
}

async function run(row, handle) {
  const started = Date.now();
  const user = row.user_id ? await auth.loadUser(row.user_id) : null;
  let finalStatus = 'completed';
  let output = null;
  let error = null;
  let waiting = false;
  try {
    if (!user || !user.active) throw permError('The user who started this execution is no longer active');
    const ctx = makeContext(row, handle, user, row.trigger_depth || 0);
    const input = db.parse(row.input, {});
    const savedState = db.parse(row.state);
    execLog(row.id, 'info', (savedState ? 'Resumed ' : 'Started ') + row.exec_type + ' ' + row.target_code + ' by ' + row.username, null);
    const timeoutMs = row.timeout_ms;
    let timer;
    const timeout = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        handle.cancelled = true;
        handle.cancelFns.forEach((fn) => { try { fn(); } catch (e) { /* ignore */ } });
        reject(Object.assign(new Error('Execution timed out after ' + timeoutMs + ' ms'), { code: 'TIMEOUT' }));
      }, timeoutMs);
    });
    const work = (async () => {
      const target = await catalog.require(row.exec_type, row.target_id);
      if (row.exec_type === 'script') return runScript(target, input, ctx);
      if (row.exec_type === 'workflow') {
        const st = savedState || workflowEngine.initialState(target.definition, input, target.version);
        const r = await workflowEngine.run(target.definition, st, ctx);
        return r.paused ? { __paused: true, __waiting: !!r.waiting } : r.output;
      }
      return runActivity(target, input, ctx, savedState);
    })();
    try { output = await Promise.race([work, timeout]); } finally { clearTimeout(timer); }
    if (output && output.__paused) { finalStatus = 'paused'; waiting = !!output.__waiting; output = null; }
  } catch (e) {
    if (e.code === 'CANCELLED' || handle.cancelled && e.code !== 'TIMEOUT') { finalStatus = 'cancelled'; error = 'Cancelled by ' + (handle.cancelledBy || 'user'); }
    else { finalStatus = 'failed'; error = e.message; }
    execLog(row.id, finalStatus === 'cancelled' ? 'warn' : 'error', error + (e.stack && e.code === 'SCRIPT_ERROR' ? '\n' + e.stack : ''), null);
  }
  const duration = Date.now() - started;
  if (finalStatus === 'paused') {
    await db.query("UPDATE executions SET status = 'paused', progress = ? WHERE id = ?", [handle.progress, row.id]);
    execLog(row.id, 'info', waiting ? 'Waiting for a human task' : 'Paused', null);
  } else {
    if (finalStatus === 'completed') execLog(row.id, 'info', 'Completed in ' + duration + ' ms', null);
    await db.query('UPDATE executions SET status = ?, progress = ?, output = ?, error = ?, finished_at = UTC_TIMESTAMP(3), duration_ms = TIMESTAMPDIFF(MICROSECOND, started_at, UTC_TIMESTAMP(3)) DIV 1000 WHERE id = ?',
      [finalStatus, finalStatus === 'completed' ? 100 : handle.progress, output === null || output === undefined ? null : JSON.stringify(output), error, row.id]);
  }
  await flushLogs();
  const exec = await get(row.id);
  emit(exec);
  if (finalStatus === 'completed' || finalStatus === 'failed') {
    const lv = finalStatus === 'failed' ? 'warn' : 'info';
    log[lv]('Execution #' + row.id + ' ' + row.exec_type + ' ' + row.target_code + ' ' + finalStatus + (error ? ': ' + error : ' in ' + duration + ' ms'));
    if (state.events && user) {
      state.events.publish('execution.' + finalStatus, { executionId: row.id, type: row.exec_type, target: row.target_code, domain: row.domain, status: finalStatus, error, output },
        { source: 'ecu', user, depth: (row.trigger_depth || 0) + 1, correlationId: row.correlation_id || String(row.id), system: true }).catch((e) => log.warn('Could not publish execution event: ' + e.message));
    }
  }
}

// ---- control ----
async function cancel(id, user) {
  const row = await db.one('SELECT id, status, user_id FROM executions WHERE id = ?', [id]);
  if (!row) throw Object.assign(new Error('Execution not found'), { status: 404 });
  if (row.user_id !== user.id && !hasPerm(user, 'executions.control')) throw permError('Only the owner or a user with executions.control can cancel this execution');
  if (TERMINAL.indexOf(row.status) >= 0) throw Object.assign(new Error('Execution already ' + row.status), { status: 409 });
  const h = state.active.get(Number(id));
  if (h) {
    h.cancelled = true; h.cancelledBy = user.username;
    h.cancelFns.forEach((fn) => { try { fn(); } catch (e) { /* ignore */ } });
  } else {
    await db.query("UPDATE executions SET status = 'cancelled', error = ?, finished_at = UTC_TIMESTAMP(3) WHERE id = ? AND status IN ('queued','paused')", ['Cancelled by ' + user.username, id]);
    execLog(Number(id), 'warn', 'Cancelled by ' + user.username);
    await flushLogs();
    emit(await get(id));
  }
  return get(id);
}

async function pause(id, user) {
  const row = await db.one('SELECT id, status, exec_type, user_id FROM executions WHERE id = ?', [id]);
  if (!row) throw Object.assign(new Error('Execution not found'), { status: 404 });
  if (row.user_id !== user.id && !hasPerm(user, 'executions.control')) throw permError('Only the owner or a user with executions.control can pause this execution');
  if (row.status === 'queued') {
    await db.query("UPDATE executions SET status = 'paused' WHERE id = ? AND status = 'queued'", [id]);
  } else if (row.status === 'running') {
    const h = state.active.get(Number(id));
    const pausable = row.exec_type === 'workflow' || (row.exec_type === 'activity' && (await db.one("SELECT activity_type FROM business_activities a JOIN executions e ON e.target_id = a.id WHERE e.id = ?", [id]) || {}).activity_type === 'process');
    if (!pausable) throw Object.assign(new Error('Only workflows and process activities can be paused while running'), { status: 409 });
    if (h) h.pauseRequested = true;
    execLog(Number(id), 'info', 'Pause requested by ' + user.username);
  } else {
    throw Object.assign(new Error('Execution is ' + row.status), { status: 409 });
  }
  const e = await get(id); emit(e); return e;
}

async function resume(id, user) {
  const row = await db.one('SELECT id, status, user_id FROM executions WHERE id = ?', [id]);
  if (!row) throw Object.assign(new Error('Execution not found'), { status: 404 });
  if (row.user_id !== user.id && !hasPerm(user, 'executions.control')) throw permError('Only the owner or a user with executions.control can resume this execution');
  if (row.status !== 'paused') throw Object.assign(new Error('Execution is not paused'), { status: 409 });
  await db.query("UPDATE executions SET status = 'queued' WHERE id = ? AND status = 'paused'", [id]);
  execLog(Number(id), 'info', 'Resumed by ' + user.username);
  const e = await get(id); emit(e);
  setImmediate(dispatch);
  return e;
}

// Resumes a paused execution without a user (a human task it waits for is done).
async function resumeSystem(id, reason) {
  const r = await db.query("UPDATE executions SET status = 'queued' WHERE id = ? AND status = 'paused'", [id]);
  if (!r.affectedRows) return null;
  execLog(Number(id), 'info', 'Resumed: ' + (reason || 'system'));
  const e = await get(id); emit(e);
  setImmediate(dispatch);
  return e;
}

async function retry(id, user) {
  const row = await db.one('SELECT * FROM executions WHERE id = ?', [id]);
  if (!row) throw Object.assign(new Error('Execution not found'), { status: 404 });
  if (['failed', 'cancelled'].indexOf(row.status) < 0) throw Object.assign(new Error('Only failed or cancelled executions can be retried'), { status: 409 });
  return submit({ type: row.exec_type, target: row.target_id, input: db.parse(row.input, {}), priority: row.priority, triggerType: 'retry', parentId: row.id, attempt: row.attempt + 1, correlationId: row.correlation_id }, user);
}

// ---- lifecycle ----
async function recover() {
  // Workflows and process activities resume from their persisted state; other interrupted work is marked failed.
  const rows = await db.query("SELECT id, exec_type, state FROM executions WHERE status = 'running'");
  for (const r of rows) {
    if (r.state) {
      await db.query("UPDATE executions SET status = 'queued' WHERE id = ?", [r.id]);
      execLog(r.id, 'warn', 'Server restarted; resuming from the last saved step');
    } else {
      await db.query("UPDATE executions SET status = 'failed', error = 'Interrupted by server shutdown; retry to run again', finished_at = UTC_TIMESTAMP(3) WHERE id = ?", [r.id]);
      execLog(r.id, 'error', 'Interrupted by server shutdown');
    }
  }
  await flushLogs();
  if (rows.length) log.warn('Recovered ' + rows.length + ' interrupted execution(s)');
  return rows.length;
}

async function start() {
  if (state.status === 'running') return status();
  if (state.status === 'stopped') await recover();
  state.status = 'running';
  state.startedAt = state.startedAt || new Date();
  log.info('Execution Control Unit running');
  emitStatus();
  setImmediate(dispatch);
  return status();
}

function pauseDispatch() {
  if (state.status !== 'running') return status();
  state.status = 'paused';
  log.info('Execution Control Unit paused: queued executions wait until it resumes');
  emitStatus();
  return status();
}

async function stop(opts) {
  state.status = 'stopped';
  state.startedAt = null;
  if (opts && opts.cancelRunning) {
    state.active.forEach((h) => { h.cancelled = true; h.cancelledBy = 'ECU stop'; h.cancelFns.forEach((fn) => { try { fn(); } catch (e) { /* ignore */ } }); });
  }
  log.info('Execution Control Unit stopped');
  emitStatus();
  return status();
}

// Wait for running executions to finish (used at shutdown).
async function drain(ms) {
  const until = Date.now() + ms;
  while (state.active.size && Date.now() < until) await new Promise((r) => setTimeout(r, 200));
  await flushLogs();
  return state.active.size;
}

async function stats() {
  const today = await db.one(`SELECT
      SUM(status = 'completed') AS completed, SUM(status = 'failed') AS failed, SUM(status = 'cancelled') AS cancelled, COUNT(*) AS total,
      SUM(exec_type = 'workflow') AS workflows
    FROM executions WHERE queued_at >= UTC_DATE()`);
  const live = await db.one("SELECT SUM(status = 'running') AS running, SUM(status = 'queued') AS queued, SUM(status = 'paused') AS paused FROM executions WHERE status IN ('running','queued','paused')");
  return {
    running: Number(live.running || 0), queued: Number(live.queued || 0), paused: Number(live.paused || 0),
    completedToday: Number(today.completed || 0), failedToday: Number(today.failed || 0), cancelledToday: Number(today.cancelled || 0),
    totalToday: Number(today.total || 0), workflowsToday: Number(today.workflows || 0)
  };
}

module.exports = {
  submit, get, present, cancel, pause, resume, resumeSystem, retry, start, stop, pauseDispatch, drain, recover, status, stats,
  setDomainCheck, setEvents, flushLogs, dispatch, TERMINAL, runActivity
};
