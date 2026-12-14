'use strict';
// ECU scheduler: schedule triggers stored in BizDB plus internal system jobs (backup, retention).
const db = require('../core/db');
const bus = require('../core/bus');
const log = require('../core/logger').child('Scheduler');
const auth = require('../security/auth');
const cron = require('./cron');

let ecu = null;
let timer = null;
const triggers = new Map(); // id -> { row, next: Date }
const systemJobs = new Map(); // name -> { expr, fn, next, running, lastRun, lastError }

async function reload() {
  const rows = await db.query("SELECT * FROM ecu_triggers WHERE kind = 'schedule' AND is_enabled = 1");
  triggers.clear();
  for (const r of rows) {
    try {
      const next = cron.next(r.schedule_expr);
      triggers.set(r.id, { row: r, next });
      await db.query('UPDATE ecu_triggers SET next_fire_at = ? WHERE id = ?', [next, r.id]);
    } catch (e) {
      await db.query('UPDATE ecu_triggers SET last_error = ?, next_fire_at = NULL WHERE id = ?', [e.message, r.id]);
    }
  }
}

async function fireTrigger(id, manualUser) {
  const r = manualUser ? await db.one('SELECT * FROM ecu_triggers WHERE id = ?', [id]) : (triggers.get(id) || {}).row;
  if (!r) throw Object.assign(new Error('Trigger not found'), { status: 404 });
  const owner = await auth.loadUser(r.owner_user_id);
  try {
    if (!owner || !owner.active) throw new Error('Trigger owner is inactive');
    const runAs = manualUser || owner;
    const exec = await ecu.submit({ type: r.target_type, target: r.target_code, input: db.parse(r.input, {}), triggerType: manualUser ? 'manual' : 'schedule', triggerId: r.id }, runAs);
    await db.query('UPDATE ecu_triggers SET last_fired_at = UTC_TIMESTAMP(3), fire_count = fire_count + 1, last_error = NULL WHERE id = ?', [r.id]);
    return exec;
  } catch (e) {
    await db.query('UPDATE ecu_triggers SET last_error = ? WHERE id = ?', [e.message.slice(0, 1000), r.id]);
    if (manualUser) throw e;
    log.warn('Scheduled trigger "' + r.name + '" failed: ' + e.message);
    return null;
  }
}

function registerSystemJob(name, expr, fn) {
  systemJobs.set(name, { name, expr, fn, next: cron.next(expr), running: false, lastRun: null, lastError: null });
}

function updateSystemJob(name, expr) {
  const j = systemJobs.get(name);
  if (j) { j.expr = expr; j.next = cron.next(expr); }
}

async function runSystemJob(j) {
  if (j.running) return;
  j.running = true;
  log.info('Scheduled job [' + j.name + '] started');
  try { await j.fn(); j.lastError = null; log.info('Scheduled job [' + j.name + '] finished'); }
  catch (e) { j.lastError = e.message; log.error('Scheduled job [' + j.name + '] failed: ' + e.message); }
  finally { j.running = false; j.lastRun = new Date(); }
}

function tick() {
  const now = Date.now();
  triggers.forEach((t, id) => {
    if (t.next && t.next.getTime() <= now) {
      t.next = cron.next(t.row.schedule_expr, new Date(now));
      db.query('UPDATE ecu_triggers SET next_fire_at = ? WHERE id = ?', [t.next, id]).catch(() => {});
      fireTrigger(id).catch((e) => log.error('Trigger fire failed', e));
    }
  });
  systemJobs.forEach((j) => {
    if (j.next.getTime() <= now) {
      j.next = cron.next(j.expr, new Date(now));
      runSystemJob(j);
    }
  });
}

async function start() {
  await reload();
  if (!timer) timer = setInterval(tick, 1000);
  bus.emit('scheduler', { running: true });
}

function stop() { if (timer) clearInterval(timer); timer = null; }

function list() {
  return {
    triggers: Array.from(triggers.values()).map((t) => ({ id: t.row.id, name: t.row.name, next: t.next })),
    systemJobs: Array.from(systemJobs.values()).map((j) => ({ name: j.name, schedule: j.expr, next: j.next, running: j.running, lastRun: j.lastRun, lastError: j.lastError }))
  };
}

async function runJobNow(name) {
  const j = systemJobs.get(name);
  if (!j) throw Object.assign(new Error('Job not found'), { status: 404 });
  await runSystemJob(j);
  return { name: j.name, lastRun: j.lastRun, lastError: j.lastError };
}

module.exports = { start, stop, reload, fireTrigger, registerSystemJob, updateSystemJob, list, runJobNow, setEcu: (e) => { ecu = e; }, isRunning: () => !!timer };
