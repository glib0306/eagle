'use strict';
// Business Event engine: publication with duplicate detection (event UID), event history,
// filtered subscriptions (event triggers) that start executions as the trigger owner.
const crypto = require('crypto');
const db = require('../core/db');
const bus = require('../core/bus');
const log = require('../core/logger').child('Events');
const auth = require('../security/auth');
const expr = require('./expression');
const argsLib = require('./args');

// Payload schema of an event definition: a list of argument definitions ([{name, type, required}]) or a map
// {field: 'type'} where 'type!' marks a required field. Listed fields must have their type; others pass.
function schemaDefs(schema) {
  if (!schema) return null;
  if (Array.isArray(schema)) return schema;
  if (typeof schema !== 'object') return null;
  return Object.keys(schema).map((name) => {
    const t = String(schema[name] || 'any');
    const type = t.replace(/!$/, '');
    return { name, type: argsLib.TYPES.indexOf(type) >= 0 ? type : 'any', required: /!$/.test(t) };
  });
}
function checkPayload(code, schema, body) {
  const defs = schemaDefs(schema);
  if (!defs || !defs.length || Array.isArray(body)) return body;
  let v;
  try { v = argsLib.validate(defs, body, 'input'); } catch (e) { return body; } // an unusable schema does not block events
  if (v.errors.length) throw Object.assign(new Error('Event ' + code + ' payload: ' + v.errors.join('; ').replace(/Input /g, '')), { status: 400 });
  return v.values;
}

let ecu = null;
let subscribed = new Set();

async function refreshSubscriptions() {
  const rows = await db.query("SELECT DISTINCT event_code FROM ecu_triggers WHERE kind = 'event' AND is_enabled = 1");
  subscribed = new Set(rows.map((r) => r.event_code));
}

function hasSubscribers(code) { return subscribed.has(code); }

// opts: { source, user, depth, correlationId, eventUid, system }
async function publish(code, payload, opts) {
  const o = opts || {};
  const def = await db.one('SELECT code, is_system, payload_schema FROM business_events WHERE code = ?', [code]);
  if (!def) throw Object.assign(new Error('Business Event ' + code + ' is not registered'), { status: 404 });
  if (def.is_system && !o.system) throw Object.assign(new Error('System event ' + code + ' can only be published by Eagle Engine'), { status: 403 });
  const uid = o.eventUid ? String(o.eventUid).slice(0, 100) : crypto.randomBytes(12).toString('hex');
  const body = checkPayload(code, db.parse(def.payload_schema), payload && typeof payload === 'object' ? payload : { value: payload });
  let res;
  try {
    res = await db.query('INSERT INTO event_log (event_uid, event_code, source, correlation_id, payload) VALUES (?, ?, ?, ?, ?)',
      [uid, code, String(o.source || 'api').slice(0, 64), o.correlationId || null, JSON.stringify(body).slice(0, 60000)]);
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') return { duplicate: true, uid, triggered: 0 };
    throw e;
  }
  const evt = { id: res.insertId, uid, code, source: o.source || 'api', payload: body, correlationId: o.correlationId || null, ts: new Date().toISOString() };
  bus.emit('event', evt);
  let triggered = 0;
  if (subscribed.has(code)) triggered = await dispatchToTriggers(evt, o);
  if (triggered) await db.query('UPDATE event_log SET triggered_count = ? WHERE id = ?', [triggered, evt.id]);
  return { id: evt.id, uid, duplicate: false, triggered };
}

async function dispatchToTriggers(evt, o) {
  const triggers = await db.query("SELECT * FROM ecu_triggers WHERE kind = 'event' AND is_enabled = 1 AND event_code = ?", [evt.code]);
  let n = 0;
  for (const t of triggers) {
    try {
      if (t.filter_expr && !expr.evaluate(t.filter_expr, { event: evt.payload, payload: evt.payload })) continue;
      const owner = await auth.loadUser(t.owner_user_id);
      if (!owner || !owner.active) throw new Error('Trigger owner is inactive');
      await ecu.submit({
        type: t.target_type, target: t.target_code,
        input: Object.assign({}, db.parse(t.input, {}), { event: Object.assign({ code: evt.code, uid: evt.uid }, evt.payload) }),
        triggerType: 'event', triggerId: t.id, depth: o.depth || 1, correlationId: evt.correlationId || evt.uid,
        idempotencyKey: 'evt:' + evt.uid + ':trg:' + t.id
      }, owner);
      await db.query('UPDATE ecu_triggers SET last_fired_at = UTC_TIMESTAMP(3), fire_count = fire_count + 1, last_error = NULL WHERE id = ?', [t.id]);
      n++;
    } catch (e) {
      log.warn('Trigger "' + t.name + '" failed for event ' + evt.code + ': ' + e.message);
      await db.query('UPDATE ecu_triggers SET last_error = ? WHERE id = ?', [e.message.slice(0, 1000), t.id]);
    }
  }
  return n;
}

module.exports = { publish, refreshSubscriptions, hasSubscribers, setEcu: (e) => { ecu = e; } };
