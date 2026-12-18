'use strict';
// Built-in handlers for Simple Business Activities. Each handler declares its domain and the
// permission it needs; permissions are checked against the user who started the execution,
// so workflows and scripts cannot reach a handler their user could not run directly.
const db = require('../core/db');

const registry = new Map();

function register(name, def) { registry.set(name, Object.assign({ name }, def)); }

register('common.echo', {
  domain: 'common',
  description: 'Returns its input unchanged',
  inputs: [],
  run: async (input) => input
});

register('common.delay', {
  domain: 'common',
  description: 'Waits for ms milliseconds, reporting progress in steps',
  inputs: [{ name: 'ms', type: 'integer', required: true }, { name: 'steps', type: 'integer', default: 10 }],
  run: async (input, ctx) => {
    const steps = Math.max(1, Math.min(100, input.steps || 10));
    const ms = Math.max(0, Math.min(input.ms, 3600000));
    for (let i = 1; i <= steps; i++) {
      await ctx.sleep(ms / steps);
      ctx.progress(Math.round((i / steps) * 100));
    }
    return { waitedMs: ms };
  }
});

register('common.log', {
  domain: 'common',
  description: 'Writes a message to the execution log',
  inputs: [{ name: 'message', type: 'string', required: true }, { name: 'level', type: 'string', default: 'info' }],
  run: async (input, ctx) => {
    ctx.log(['info', 'warn', 'error'].indexOf(input.level) >= 0 ? input.level : 'info', input.message);
    return { logged: true };
  }
});

register('common.publishEvent', {
  domain: 'common',
  description: 'Publishes a Business Event',
  permission: 'events.publish',
  inputs: [{ name: 'eventCode', type: 'string', required: true }, { name: 'payload', type: 'object', default: {} }],
  run: async (input, ctx) => ctx.publish(input.eventCode, input.payload || {})
});

// Assigns a task in the operators' work list (Eagle App Runtime › My work: activity to execute, approval or manual task) to a user or to every user of a role.
// Typical use: an activity triggered by a Business Event asks an operator to act on it.
register('common.assignTask', {
  domain: 'common',
  description: 'Assigns a Business Activity, an approval or a manual task to a user (user:<name>) or a role (role:<code>)',
  permission: 'tasks.assign',
  inputs: [
    { name: 'assignee', type: 'string', required: true },
    { name: 'kind', type: 'string', default: 'activity' },
    { name: 'title', type: 'string', default: '' },
    { name: 'description', type: 'string', default: '' },
    { name: 'activityCode', type: 'string', default: '' },
    { name: 'input', type: 'object', default: {} },
    { name: 'priority', type: 'string', default: 'normal' },
    { name: 'dueMinutes', type: 'number', default: 0 },
    { name: 'escalateMinutes', type: 'number', default: 0 },
    { name: 'escalateTo', type: 'string', default: '' }
  ],
  run: async (input, ctx) => {
    const t = await require('../terminal/tasks').create({
      kind: input.kind, title: input.title || undefined, description: input.description || undefined, activityCode: input.activityCode || null,
      input: input.input, priority: input.priority, assignee: input.assignee, dueMinutes: input.dueMinutes, escalateMinutes: input.escalateMinutes, escalateTo: input.escalateTo || null, vars: input.input,
      sourceType: ctx.triggerType === 'event' ? 'event' : 'process', sourceRef: 'execution#' + ctx.executionId, createdBy: ctx.user && ctx.user.username
    });
    ctx.log('info', 'Task ' + t.taskNo + ' assigned to ' + input.assignee);
    return { taskId: t.id, taskNo: t.taskNo };
  }
});

async function findChannel(deviceCode, channelCode) {
  const ch = await db.one(`SELECT c.*, d.code AS device_code, d.status AS device_status, d.id AS device_id FROM cps_channels c
    JOIN cps_devices d ON d.id = c.device_id WHERE d.code = ? AND c.code = ?`, [deviceCode, channelCode]);
  if (!ch) throw new Error('Channel ' + deviceCode + '/' + channelCode + ' not found');
  return ch;
}

register('cps.readChannel', {
  domain: 'cps',
  description: 'Reads the latest value of a device I/O channel',
  permission: 'devices.view',
  inputs: [{ name: 'device', type: 'string', required: true }, { name: 'channel', type: 'string', required: true }],
  run: async (input) => {
    const ch = await findChannel(input.device, input.channel);
    return { device: ch.device_code, channel: ch.code, value: ch.last_value, unit: ch.unit, quality: ch.last_quality, timestamp: ch.last_ts, deviceStatus: ch.device_status };
  }
});

register('cps.deviceStatus', {
  domain: 'cps',
  description: 'Returns the status of a device',
  permission: 'devices.view',
  inputs: [{ name: 'device', type: 'string', required: true }],
  run: async (input) => {
    const d = await db.one('SELECT code, name, status, status_message, last_seen_at FROM cps_devices WHERE code = ?', [input.device]);
    if (!d) throw new Error('Device ' + input.device + ' not found');
    return { device: d.code, name: d.name, status: d.status, message: d.status_message, lastSeen: d.last_seen_at, available: d.status === 'online' };
  }
});

register('cps.writeChannel', {
  domain: 'cps',
  description: 'Sends a verified write command to an output channel (requires equipment command permission)',
  permission: 'devices.command',
  inputs: [{ name: 'device', type: 'string', required: true }, { name: 'channel', type: 'string', required: true },
    { name: 'value', type: 'number', required: true }, { name: 'reason', type: 'string', default: '' }],
  run: async (input, ctx) => {
    const ch = await findChannel(input.device, input.channel);
    const cps = require('../cps/manager');
    const cmd = await cps.sendCommand({ channelId: ch.id, value: input.value, reason: input.reason || ('Execution #' + ctx.executionId), user: ctx.user, executionId: ctx.executionId });
    if (cmd.status !== 'verified') throw new Error('Command ' + cmd.id + ' ' + cmd.status + (cmd.error ? ': ' + cmd.error : ''));
    return { commandId: cmd.id, status: cmd.status, value: cmd.verified_value };
  }
});

// Business data (app_ tables from the IDE's data models).
const appdata = require('../resources/appdata');

// tables(input) names the tables a data handler works on, so an activity grant limited to tables can cover it.
// The user whose execution does the work is written to created_by / updated_by.
const actor = (ctx) => (ctx && ctx.user ? ctx.user.username : null);
// Transition permissions are the executing user's.
const canOf = (ctx) => (p) => !!(ctx && ctx.user) && require('../security/auth').can(ctx.user, p);

register('data.query', {
  domain: 'common',
  description: 'Reads business data: rows of a data model table with filters (also {or:[...]} groups), grouping, aggregates and paging',
  permission: 'database.view',
  tables: (input) => [input.table],
  inputs: [{ name: 'table', type: 'string', required: true }, { name: 'fields', type: 'array', default: [] }, { name: 'filters', type: 'array', default: [] },
    { name: 'groupBy', type: 'array', default: [] }, { name: 'aggregates', type: 'array', default: [] }, { name: 'orderBy', type: 'string', default: '' },
    { name: 'desc', type: 'boolean', default: false }, { name: 'limit', type: 'integer', default: 1000 }, { name: 'offset', type: 'integer', default: 0 }],
  run: async (input, ctx) => appdata.query(Object.assign({}, input, { orderBy: input.orderBy || undefined }), { rowUser: actor(ctx) })
});

register('decision.evaluate', {
  domain: 'common',
  description: 'Runs a decision table (DMN) on a context and returns its result and the matched rules',
  inputs: [{ name: 'decision', type: 'string', required: true }, { name: 'context', type: 'object', default: {} }],
  run: async (input) => require('../resources/decisions').evaluate(input.decision, input.context)
});

register('data.insert', {
  domain: 'common',
  description: 'Inserts a row into a data model table',
  permission: 'database.manage',
  tables: (input) => [input.table],
  inputs: [{ name: 'table', type: 'string', required: true }, { name: 'values', type: 'object', required: true }],
  run: async (input, ctx) => appdata.insert(input.table, input.values, { actor: actor(ctx) })
});

register('data.update', {
  domain: 'common',
  description: 'Updates a row of a data model table by its primary key',
  permission: 'database.manage',
  tables: (input) => [input.table],
  inputs: [{ name: 'table', type: 'string', required: true }, { name: 'key', type: 'any', required: true }, { name: 'values', type: 'object', required: true }],
  run: async (input, ctx) => appdata.update(input.table, input.key, input.values, { actor: actor(ctx) })
});

register('data.delete', {
  domain: 'common',
  description: 'Deletes a row of a data model table by its primary key',
  permission: 'database.manage',
  tables: (input) => [input.table],
  inputs: [{ name: 'table', type: 'string', required: true }, { name: 'key', type: 'any', required: true }],
  run: async (input, ctx) => appdata.remove(input.table, input.key, { actor: actor(ctx) })
});

register('data.batch', {
  domain: 'common',
  description: 'Saves several inserts, updates, deletes and sequence numbers as one transaction (all or nothing); "$0.insertId" refers to an earlier result',
  permission: 'database.manage',
  tables: (input) => appdata.tablesOf(input.ops),
  inputs: [{ name: 'ops', type: 'array', required: true }],
  run: async (input, ctx) => appdata.batch(input.ops, { actor: actor(ctx), can: canOf(ctx) })
});

register('data.transition', {
  domain: 'common',
  description: 'Changes the state of a row through a transition its data model declares (from-state, permission and guard checked, logged)',
  permission: 'database.manage',
  tables: (input) => [input.table],
  inputs: [{ name: 'table', type: 'string', required: true }, { name: 'key', type: 'any', required: true }, { name: 'transition', type: 'string', required: true },
    { name: 'note', type: 'string', default: '' }],
  run: async (input, ctx) => appdata.transition(input.table, input.key, input.transition, { actor: actor(ctx), can: canOf(ctx), note: input.note || null })
});

register('data.sequence', {
  domain: 'common',
  description: 'Next number of a named counter (atomic, optionally per year/month/day), e.g. PLN-2026-0007',
  inputs: [{ name: 'name', type: 'string', required: true }, { name: 'prefix', type: 'string', default: '' }, { name: 'pad', type: 'integer', default: 4 },
    { name: 'period', type: 'string', default: '' }],
  run: async (input) => appdata.nextSequence(input.name, input)
});

// Prediction models (the IDE's Models studio): the deployed version of a model answers for one row or many.
register('model.predict', {
  domain: 'common',
  description: 'Predicts with a deployed model: give row ({feature: value}) for one answer or rows for many',
  permission: 'models.run',
  inputs: [{ name: 'model', type: 'string', required: true }, { name: 'row', type: 'object', default: null }, { name: 'rows', type: 'array', default: [] },
    { name: 'version', type: 'integer', default: 0 }],
  run: async (input, ctx) => {
    const single = input.row && typeof input.row === 'object' && !(input.rows && input.rows.length);
    const rows = single ? [input.row] : input.rows;
    if (!rows || !rows.length) throw new Error('Give row or rows of feature values');
    const out = await require('../models/registry').predict(input.model, rows, { version: input.version || undefined });
    ctx.log('info', 'Model ' + out.model + ' v' + out.version + ' predicted ' + rows.length + ' row' + (rows.length === 1 ? '' : 's'));
    return single ? { model: out.model, version: out.version, prediction: out.predictions[0] } : out;
  }
});

function get(name) { return registry.get(name) || null; }
function unregister(name) { return registry.delete(name); }

function list() {
  return Array.from(registry.values()).map((h) => ({ name: h.name, domain: h.domain, description: h.description, permission: h.permission || null, inputs: h.inputs, plugin: h.plugin || null }));
}

module.exports = { register, unregister, get, list };
