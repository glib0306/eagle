'use strict';
// Runs the active CPS programs (cps/program-config.js) inside the CPS service: stores readings into business tables,
// raises, escalates and clears alarms, and drives on/off control loops. A control only ever writes through the CPS
// service's equipment commands (output channels, within their command limits, read back and verified) and only while
// the user who activated it still holds devices.command; on any doubt (emergency stop, interlock, no fresh input,
// outside its schedule, program stopped) it drives its output to the safe value. The PLC's own safety stays in charge.
const db = require('../core/db');
const bus = require('../core/bus');
const log = require('../core/logger').child('CPS program');
const auth = require('../security/auth');
const cfg = require('./program-config');

const SEVERITY_OF = { HH: 'critical', LL: 'critical', H: 'major', L: 'major' };
const STALE_MS = 30000;

const state = {
  running: false,
  programs: new Map(), // code -> program
  estop: null,         // { by, reason, at }
  timer: null,
  escTimer: null,
  ticking: false,
  events: null
};

const manager = () => require('./manager');
function setEvents(e) { state.events = e; }
function publish(code, payload) {
  if (state.events) state.events.publish(code, payload, { source: 'cps', user: null, system: true, depth: 1 }).catch((e) => log.warn('Event ' + code + ' failed: ' + e.message));
}

async function channelsByRef() {
  const rows = await db.query('SELECT c.id, c.code, c.direction, c.min_value, c.max_value, c.unit, d.id AS device_id, d.code AS device_code, d.is_enabled FROM cps_channels c JOIN cps_devices d ON d.id = c.device_id');
  const m = new Map();
  rows.forEach((r) => m.set(r.device_code + '/' + r.code, { id: r.id, code: r.code, deviceId: r.device_id, deviceCode: r.device_code, direction: r.direction, min: r.min_value, max: r.max_value, unit: r.unit, enabled: !!r.is_enabled }));
  return m;
}

// Problems that keep a program from being activated (beyond its own validation).
async function check(content) {
  const errors = cfg.validate(content);
  if (errors.length) return errors;
  if (!(content.history || []).length && !(content.alarms || []).length && !(content.controls || []).length) return ['A CPS program needs at least one history rule, alarm or control loop before it can be activated'];
  const chans = await channelsByRef();
  const refs = cfg.references(content);
  refs.inputs.concat(refs.outputs).forEach((r) => { if (!chans.has(r)) errors.push('Channel ' + r + ' does not exist'); });
  refs.outputs.forEach((r) => {
    const c = chans.get(r);
    if (!c) return;
    if (c.direction === 'in') errors.push('Channel ' + r + ' is an input; a control needs an output channel');
    else if (c.min === null || c.max === null) errors.push('Output ' + r + ' needs a command minimum and maximum before a control may drive it');
  });
  (content.controls || []).forEach((k) => {
    const c = chans.get(k.output);
    if (!c || c.min === null || c.max === null) return;
    [['onValue', k.onValue === undefined ? 1 : k.onValue], ['offValue', k.offValue === undefined ? 0 : k.offValue], ['safeValue', safeOf(k)]].forEach(([n, v]) => {
      if (v < c.min || v > c.max) errors.push('Control ' + k.name + ': ' + n + ' ' + v + ' is outside the command limits of ' + k.output + ' (' + c.min + '-' + c.max + ')');
    });
  });
  const appdata = require('../resources/appdata');
  for (const h of content.history || []) {
    const t = await appdata.describe(h.table).catch(() => null);
    if (!t) { errors.push('History rule ' + h.id + ': table ' + h.table + ' does not exist in BizDB (apply its data model first)'); continue; }
    if (t.view) { errors.push('History rule ' + h.id + ': ' + h.table + ' is a view'); continue; }
    const cols = new Set(t.columns.map((x) => x.name));
    ['valueColumn', 'timeColumn', 'deviceColumn', 'channelColumn'].forEach((k) => { if (h[k] && !cols.has(h[k])) errors.push('History rule ' + h.id + ': ' + h.table + ' has no column ' + h[k]); });
  }
  return errors;
}
const safeOf = (k) => (k.safeValue !== undefined ? k.safeValue : k.offValue !== undefined ? k.offValue : 0);

// ---------------------------------------------------------------- loading
async function load() {
  const rows = await db.query('SELECT * FROM cps_programs WHERE is_active = 1 ORDER BY code');
  const chans = await channelsByRef();
  const old = state.programs;
  state.programs = new Map();
  for (const r of rows) {
    const content = db.parse(r.content, {});
    const prev = old.get(r.code);
    const p = { code: r.code, version: r.version, content, byId: r.activated_by_id, by: r.activated_by, activatedAt: r.activated_at, chans, problems: [],
      history: {}, alarms: {}, controls: {} };
    cfg.references(content).inputs.concat(cfg.references(content).outputs).forEach((ref) => { if (!chans.has(ref)) p.problems.push('Channel ' + ref + ' no longer exists'); });
    (content.history || []).forEach((h) => { p.history[h.id] = prev && prev.version === r.version && prev.history[h.id] ? prev.history[h.id] : { stored: 0, last: null, lastAt: 0, error: null }; });
    (content.alarms || []).forEach((a) => { p.alarms[a.id] = { level: null, pending: null, pendingSince: 0, alarmId: null, peak: null }; });
    (content.controls || []).forEach((k) => { p.controls[k.id] = prev && prev.controls[k.id] ? prev.controls[k.id] : { state: 'starting', out: null, on: false, lastSwitch: 0, lastWrite: 0, busy: false, message: null, retryAt: 0 }; });
    const open = await db.query("SELECT * FROM cps_alarms WHERE program_code = ? AND state = 'active'", [r.code]);
    open.forEach((x) => { const a = p.alarms[x.rule_id]; if (a) { a.level = x.level; a.alarmId = x.id; a.peak = x.peak_value; } });
    const ov = await db.query('SELECT * FROM cps_control_state WHERE program_code = ?', [r.code]);
    ov.forEach((x) => { const c = p.controls[x.control_id]; if (c && x.override_value !== null) c.override = { value: x.override_value, until: new Date(x.override_until).getTime(), by: x.override_by, reason: x.override_reason }; });
    state.programs.set(r.code, p);
  }
  const es = await db.one("SELECT * FROM cps_control_state WHERE program_code = '*' AND control_id = 'estop'");
  state.estop = es ? { by: es.override_by, reason: es.override_reason, at: es.updated_at } : null;
}

async function start() {
  if (state.running) return;
  state.running = true;
  await load();
  state.timer = setInterval(() => { tick().catch((e) => log.error('Control cycle failed', e)); }, 1000);
  state.escTimer = setInterval(() => { escalate().catch((e) => log.error('Alarm escalation failed', e)); }, 5000);
  if (state.programs.size) log.info(state.programs.size + ' CPS program(s) running');
}
async function stop() {
  state.running = false;
  clearInterval(state.timer); clearInterval(state.escTimer);
  state.timer = null; state.escTimer = null;
}
async function reload() { if (state.running) await load(); }

// ---------------------------------------------------------------- readings: history and alarms
async function onReading(channelId, value, ts) {
  if (!state.programs.size) return;
  const now = Date.now();
  for (const p of state.programs.values()) {
    for (const h of p.content.history || []) {
      const ch = p.chans.get(h.channel);
      if (!ch || ch.id !== channelId) continue;
      const s = p.history[h.id];
      if (s.lastAt && now - s.lastAt < (h.everySec || 60) * 1000) continue;
      if (s.last !== null && Math.abs(value - s.last) < (h.minChange || 0)) continue;
      s.lastAt = now;
      const vals = { [h.valueColumn]: value };
      if (h.timeColumn) vals[h.timeColumn] = new Date(ts).toISOString();
      if (h.deviceColumn) vals[h.deviceColumn] = ch.deviceCode;
      if (h.channelColumn) vals[h.channelColumn] = ch.code;
      try {
        await require('../resources/appdata').insert(h.table, vals, { actor: 'cps:' + p.code });
        s.last = value; s.stored++; s.error = null;
      } catch (e) {
        if (s.error !== e.message) log.warn(p.code + ' history ' + h.id + ': ' + e.message);
        s.error = e.message;
      }
    }
    for (const a of p.content.alarms || []) {
      const ch = p.chans.get(a.channel);
      if (ch && ch.id === channelId) await evaluateAlarm(p, a, ch, value, now);
    }
  }
}

async function evaluateAlarm(p, a, ch, value, now) {
  const s = p.alarms[a.id];
  const target = cfg.levelFor(a, value, s.level);
  if (s.alarmId && (s.peak === null || (s.level[0] === 'H' ? value > s.peak : value < s.peak))) s.peak = value;
  if (target === s.level) { s.pending = null; return; }
  const limitOf = (lv) => (a.levels.find((l) => l.level === lv) || {}).value;
  const sevOf = (lv) => (a.levels.find((l) => l.level === lv) || {}).severity || SEVERITY_OF[lv];
  if (target === null) {
    s.pending = null;
    if (s.alarmId) {
      await db.query("UPDATE cps_alarms SET state = 'cleared', cleared_at = UTC_TIMESTAMP(3), value = ?, peak_value = ? WHERE id = ?", [value, s.peak, s.alarmId]);
      await manager().deviceEvent(ch.deviceId, ch.deviceCode, 'info', 'alarm_cleared', a.name + ' cleared: ' + ch.code + ' = ' + value, { channel: ch.code, value }).catch(() => undefined);
      publish('cps.alarm.cleared', { id: s.alarmId, program: p.code, alarm: a.id, name: a.name, device: ch.deviceCode, channel: ch.code, value });
      bus.emit('cpsAlarm', { id: s.alarmId, state: 'cleared' });
      if (a.requireAck === false) await db.query('UPDATE cps_alarms SET acked_by = ?, acked_at = UTC_TIMESTAMP(3), ack_note = ? WHERE id = ?', ['system', 'no acknowledgement needed', s.alarmId]);
    }
    s.level = null; s.alarmId = null; s.peak = null;
    return;
  }
  // Raising or worsening waits delaySec; easing (HH -> H) does not.
  const worse = !s.level || s.level[0] !== target[0] || target.length > s.level.length;
  if (worse && a.delaySec) {
    if (s.pending !== target) { s.pending = target; s.pendingSince = now; return; }
    if (now - s.pendingSince < a.delaySec * 1000) return;
  }
  s.pending = null;
  const prevLevel = s.level;
  s.level = target;
  const msg = a.name + ' ' + target + ': ' + ch.code + ' = ' + value + (ch.unit ? ' ' + ch.unit : '') + ' (limit ' + limitOf(target) + ')';
  if (s.alarmId) {
    await db.query('UPDATE cps_alarms SET level = ?, severity = ?, limit_value = ?, value = ?, peak_value = ? WHERE id = ?', [target, sevOf(target), limitOf(target), value, s.peak, s.alarmId]);
  } else {
    const r = await db.query('INSERT INTO cps_alarms (program_code, rule_id, name, device_code, channel_code, level, severity, value, limit_value, peak_value, state, require_ack, raised_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3))',
      [p.code, a.id, a.name.slice(0, 191), ch.deviceCode, ch.code, target, sevOf(target), value, limitOf(target), value, 'active', a.requireAck === false ? 0 : 1]);
    s.alarmId = r.insertId; s.peak = value;
  }
  await manager().deviceEvent(ch.deviceId, ch.deviceCode, sevOf(target) === 'minor' ? 'info' : 'warning', 'alarm', msg, { channel: ch.code, value }).catch(() => undefined);
  publish('cps.alarm.raised', { id: s.alarmId, program: p.code, alarm: a.id, name: a.name, level: target, from: prevLevel, severity: sevOf(target), device: ch.deviceCode, channel: ch.code, value, limit: limitOf(target) });
  bus.emit('cpsAlarm', { id: s.alarmId, state: 'active', level: target });
  if (a.notify) await notify(a.notify, { title: 'Alarm ' + a.name + ' ' + target, body: msg, data: { alarm: s.alarmId, program: p.code } });
}

async function recipientIds(list) {
  const msgs = require('../terminal/messages');
  const ids = new Set();
  for (const x of list || []) {
    const m = /^(user|role):(.+)$/.exec(String(x));
    if (!m) continue;
    if (m[1] === 'role') (await msgs.usersWithRole(m[2])).forEach((id) => ids.add(id));
    else { const u = await db.one('SELECT id FROM users WHERE username = ? AND is_active = 1', [m[2]]); if (u) ids.add(u.id); }
  }
  return Array.from(ids);
}
async function notify(list, m) {
  try { await require('../terminal/messages').send(await recipientIds(list), { category: 'system', title: m.title, body: m.body, data: m.data, sender: 'CPS' }); }
  catch (e) { log.warn('Alarm notification failed: ' + e.message); }
}

// Unacknowledged alarms move up their escalation steps as time passes.
async function escalate() {
  if (!state.programs.size) return;
  const open = await db.query("SELECT id, program_code, rule_id, name, level, value, escalation_step, TIMESTAMPDIFF(MICROSECOND, raised_at, UTC_TIMESTAMP(3)) / 60000000 AS mins FROM cps_alarms WHERE acked_at IS NULL AND require_ack = 1");
  for (const x of open) {
    const p = state.programs.get(x.program_code);
    const a = p && (p.content.alarms || []).find((r) => r.id === x.rule_id);
    const steps = (a && a.escalation) || [];
    let step = Number(x.escalation_step);
    while (step < steps.length && Number(x.mins) >= steps[step].afterMin) {
      await notify(steps[step].to, { title: 'Unacknowledged alarm ' + x.name + ' ' + x.level + ' (step ' + (step + 1) + ')', body: 'Not acknowledged for ' + Math.round(Number(x.mins) * 10) / 10 + ' min; last value ' + x.value, data: { alarm: x.id, program: x.program_code, step: step + 1 } });
      step++;
      await db.query('UPDATE cps_alarms SET escalation_step = ? WHERE id = ?', [step, x.id]);
      bus.emit('cpsAlarm', { id: x.id, escalated: step });
    }
  }
}

async function acknowledge(id, user, note) {
  const a = await db.one('SELECT * FROM cps_alarms WHERE id = ?', [id]);
  if (!a) throw Object.assign(new Error('Alarm not found'), { status: 404 });
  if (a.acked_at) throw Object.assign(new Error('Alarm #' + id + ' was already acknowledged by ' + a.acked_by), { status: 409 });
  await db.query('UPDATE cps_alarms SET acked_by = ?, acked_at = UTC_TIMESTAMP(3), ack_note = ? WHERE id = ?', [user.username, note ? String(note).slice(0, 500) : null, id]);
  publish('cps.alarm.acknowledged', { id, program: a.program_code, alarm: a.rule_id, name: a.name, by: user.username });
  bus.emit('cpsAlarm', { id, acked: true });
  return presentAlarm(await db.one('SELECT * FROM cps_alarms WHERE id = ?', [id]));
}

function presentAlarm(a) {
  return { id: a.id, program: a.program_code, rule: a.rule_id, name: a.name, device: a.device_code, channel: a.channel_code, level: a.level, severity: a.severity,
    value: a.value, limit: a.limit_value, peak: a.peak_value, state: a.state, requireAck: !!a.require_ack, raisedAt: a.raised_at, clearedAt: a.cleared_at,
    ackedBy: a.acked_by, ackedAt: a.acked_at, ackNote: a.ack_note, escalationStep: a.escalation_step, open: a.state === 'active' || (!!a.require_ack && !a.acked_at) };
}

// ---------------------------------------------------------------- controls
async function controlLog(p, k, action, value, message, username, commandId) {
  await db.query('INSERT INTO cps_control_log (program_code, control_id, action, value, message, username, command_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [p.code, k.id, action, value === undefined ? null : value, message ? String(message).slice(0, 500) : null, username || null, commandId || null]);
}

function reading(ch) { return ch ? manager().reading(ch.id) : null; }
function fresh(r) { return r && r.quality === 'good' && r.value !== null && r.value !== undefined && r.ts && Date.now() - new Date(r.ts).getTime() <= STALE_MS; }

// What the output should be now, and why.
function decide(p, k, c) {
  const on = k.onValue === undefined ? 1 : k.onValue; const off = k.offValue === undefined ? 0 : k.offValue; const safe = safeOf(k);
  if (state.estop) return { value: safe, state: 'stopped', message: 'Emergency stop by ' + state.estop.by + (state.estop.reason ? ': ' + state.estop.reason : ''), safety: true };
  for (const x of k.interlocks || []) {
    const r = reading(p.chans.get(x.channel));
    if (!fresh(r)) return { value: safe, state: 'interlocked', message: 'No fresh reading of ' + x.channel + ' for its interlock', safety: true };
    if (cfg.compare(Number(r.value), x.op, x.value)) return { value: safe, state: 'interlocked', message: x.message || x.channel + ' ' + x.op + ' ' + x.value, safety: true };
  }
  if (c.override) {
    if (c.override.until > Date.now()) return { value: c.override.value, state: 'manual', message: 'Manual override by ' + c.override.by + (c.override.reason ? ': ' + c.override.reason : ''), safety: true };
  }
  if (!cfg.inSchedule(k.schedule, new Date())) return { value: safe, state: 'off-schedule', message: 'Outside its schedule', safety: true };
  const r = reading(p.chans.get(k.input));
  if (!fresh(r)) return { value: safe, state: 'no-input', message: 'No fresh reading of ' + k.input, safety: true };
  const v = Number(r.value); const hi = k.setpoint + k.deadband / 2; const lo = k.setpoint - k.deadband / 2;
  let want = c.state === 'auto' ? c.on : false;
  if (k.mode === 'above') { if (v > hi) want = true; else if (v < lo) want = false; } else if (v < lo) want = true; else if (v > hi) want = false;
  return { value: want ? on : off, on: want, state: 'auto', message: k.input + ' = ' + v + ' (setpoint ' + k.setpoint + ' ± ' + k.deadband / 2 + ')' };
}

async function tick() {
  if (state.ticking || !state.programs.size) return;
  state.ticking = true;
  try {
    for (const p of state.programs.values()) {
      for (const k of p.content.controls || []) {
        if (k.enabled === false) continue;
        await runControl(p, k, p.controls[k.id]).catch((e) => log.error(p.code + '/' + k.id + ': ' + e.message));
      }
    }
  } finally { state.ticking = false; }
}

async function runControl(p, k, c) {
  if (c.busy) return;
  const now = Date.now();
  if (c.override && c.override.until <= now) {
    const o = c.override; c.override = null;
    await db.query('DELETE FROM cps_control_state WHERE program_code = ? AND control_id = ?', [p.code, k.id]);
    await controlLog(p, k, 'release', o.value, 'Manual override expired', 'system');
  }
  if (p.problems.length) { await setState(p, k, c, 'fault', p.problems[0]); return; }
  const d = decide(p, k, c);
  if (d.state !== c.state || d.message !== c.message && d.state !== 'auto') await setState(p, k, c, d.state, d.message);
  if (d.state === 'auto') { c.message = d.message; c.on = d.on; }
  // A device that restarted or was changed locally no longer holds what was commanded: write it again.
  const outR = reading(p.chans.get(k.output));
  const drifted = c.out === d.value && fresh(outR) && new Date(outR.ts).getTime() > c.lastWrite + 3000 && Math.abs(Number(outR.value) - d.value) > 1e-6;
  if (c.out === d.value && !drifted) return;
  // Automatic switching keeps a minimum time between switches; going safe never waits.
  if (!d.safety && !drifted && c.lastSwitch && now - c.lastSwitch < (k.minSwitchSec || 10) * 1000) return;
  if (c.retryAt > now) return;
  c.busy = true;
  try {
    const user = p.byId ? await auth.loadUser(p.byId) : null;
    if (!user || !user.active || !auth.can(user, 'devices.command')) {
      await setState(p, k, c, 'fault', 'The user who activated this program (' + (p.by || '?') + ') may no longer command equipment');
      c.retryAt = now + 10000;
      return;
    }
    const out = p.chans.get(k.output);
    const row = await manager().sendCommand({ user, channelId: out.id, value: d.value, reason: 'Control ' + k.name + ' (' + p.code + '): ' + d.state + ' — ' + (d.message || '') });
    if (row.status !== 'verified') throw new Error('command #' + row.id + ' ' + row.status + (row.error ? ': ' + row.error : ''));
    if (!drifted) c.lastSwitch = now;
    c.out = d.value; c.lastWrite = Date.now(); c.retryAt = 0;
    await controlLog(p, k, 'write', d.value, (drifted ? 'output read ' + outR.value + ', written again; ' : '') + d.state + ': ' + (d.message || ''), user.username, row.id);
    bus.emit('cpsControl', { program: p.code, control: k.id, state: c.state, out: c.out });
  } catch (e) {
    c.retryAt = now + Math.max(5000, (k.minSwitchSec || 10) * 1000);
    if (c.state !== 'fault' || c.message !== e.message) await setState(p, k, c, 'fault', 'Writing ' + d.value + ' to ' + k.output + ' failed: ' + e.message);
  } finally { c.busy = false; }
}

async function setState(p, k, c, s, message) {
  if (c.state === s && c.message === message) return;
  c.state = s; c.message = message;
  await controlLog(p, k, 'state', null, s + (message ? ': ' + message : ''), null);
  bus.emit('cpsControl', { program: p.code, control: k.id, state: s, message });
}

function findControl(code, id) {
  const p = state.programs.get(code);
  const k = p && (p.content.controls || []).find((x) => x.id === id);
  if (!k) throw Object.assign(new Error('Control ' + code + '/' + id + ' is not running'), { status: 404 });
  return { p, k, c: p.controls[id] };
}

async function override(code, id, body, user) {
  const { p, k, c } = findControl(code, id);
  const value = Number(body.value);
  const minutes = Number(body.minutes || 60);
  const reason = String(body.reason || '').trim();
  if (!isFinite(value)) throw Object.assign(new Error('value must be a number'), { status: 400 });
  if (!(minutes >= 1 && minutes <= 1440)) throw Object.assign(new Error('minutes must be 1-1440'), { status: 400 });
  if (!reason) throw Object.assign(new Error('Give a reason for the manual override (it is kept in the control log)'), { status: 400 });
  const out = p.chans.get(k.output);
  if (out && ((out.min !== null && value < out.min) || (out.max !== null && value > out.max))) throw Object.assign(new Error('Value ' + value + ' is outside the command limits of ' + k.output + ' (' + out.min + '-' + out.max + ')'), { status: 409 });
  const until = new Date(Date.now() + minutes * 60000);
  await db.query('INSERT INTO cps_control_state (program_code, control_id, override_value, override_until, override_by, override_reason) VALUES (?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE override_value = VALUES(override_value), override_until = VALUES(override_until), override_by = VALUES(override_by), override_reason = VALUES(override_reason)',
    [p.code, k.id, value, until, user.username, reason.slice(0, 500)]);
  c.override = { value, until: until.getTime(), by: user.username, reason };
  await controlLog(p, k, 'override', value, reason + ' (for ' + minutes + ' min)', user.username);
  await tick();
  return controlView(p, k);
}
async function release(code, id, user) {
  const { p, k, c } = findControl(code, id);
  if (!c.override) throw Object.assign(new Error('Control ' + k.name + ' is not under manual override'), { status: 409 });
  c.override = null;
  await db.query('DELETE FROM cps_control_state WHERE program_code = ? AND control_id = ?', [p.code, k.id]);
  await controlLog(p, k, 'release', null, 'Back to automatic', user.username);
  c.lastSwitch = 0;
  await tick();
  return controlView(p, k);
}

async function emergencyStop(user, reason) {
  await db.query("INSERT INTO cps_control_state (program_code, control_id, override_by, override_reason) VALUES ('*', 'estop', ?, ?) ON DUPLICATE KEY UPDATE override_by = VALUES(override_by), override_reason = VALUES(override_reason)",
    [user.username, reason ? String(reason).slice(0, 500) : null]);
  state.estop = { by: user.username, reason: reason || null, at: new Date() };
  for (const p of state.programs.values()) for (const k of p.content.controls || []) await controlLog(p, k, 'estop', safeOf(k), reason || null, user.username);
  publish('cps.estop', { active: true, by: user.username, reason: reason || null });
  bus.emit('cpsControl', { estop: true });
  await tick();
  return status();
}
async function resetStop(user) {
  if (!state.estop) throw Object.assign(new Error('The emergency stop is not active'), { status: 409 });
  await db.query("DELETE FROM cps_control_state WHERE program_code = '*' AND control_id = 'estop'");
  state.estop = null;
  for (const p of state.programs.values()) for (const k of p.content.controls || []) { await controlLog(p, k, 'reset', null, 'Emergency stop reset', user.username); p.controls[k.id].lastSwitch = 0; }
  publish('cps.estop', { active: false, by: user.username });
  bus.emit('cpsControl', { estop: false });
  await tick();
  return status();
}

// Makes the current version of a CPS program resource active on this server (or updates the active one).
async function activate(code, user) {
  const row = await db.one("SELECT code, name, content, version FROM business_resources WHERE kind = 'cpsconfig' AND code = ?", [code]);
  if (!row) throw Object.assign(new Error('CPS program ' + code + ' not found'), { status: 404 });
  const content = db.parse(row.content, null);
  const errors = await check(content);
  if (errors.length) throw Object.assign(new Error('CPS program ' + code + ' cannot be activated: ' + errors[0]), { status: 400, details: errors });
  if ((content.controls || []).length && !auth.can(user, 'devices.command')) {
    throw Object.assign(new Error('Activating control loops needs permission devices.command; they will command equipment in your name'), { status: 403 });
  }
  await db.query('INSERT INTO cps_programs (code, version, content, is_active, activated_by_id, activated_by, activated_at) VALUES (?, ?, ?, 1, ?, ?, UTC_TIMESTAMP(3)) ' +
    'ON DUPLICATE KEY UPDATE version = VALUES(version), content = VALUES(content), is_active = 1, activated_by_id = VALUES(activated_by_id), activated_by = VALUES(activated_by), activated_at = VALUES(activated_at)',
    [row.code, row.version, JSON.stringify(content), user.id, user.username]);
  // Clear overrides of controls the new version no longer has.
  const ids = (content.controls || []).map((k) => k.id);
  await db.query('DELETE FROM cps_control_state WHERE program_code = ?' + (ids.length ? ' AND control_id NOT IN (?)' : ''), ids.length ? [row.code, ids] : [row.code]);
  await reload();
  return { code: row.code, version: row.version, running: state.running && state.programs.has(row.code) };
}

// Deactivating drives every output the program wrote to its safe value first.
async function deactivate(code, user) {
  const p = state.programs.get(code);
  if (p) {
    for (const k of p.content.controls || []) {
      const c = p.controls[k.id];
      if (c.out === null || c.out === safeOf(k)) continue;
      try {
        const out = p.chans.get(k.output);
        const row = await manager().sendCommand({ user, channelId: out.id, value: safeOf(k), reason: 'Program ' + code + ' stopped: ' + k.name + ' to its safe value' });
        await controlLog(p, k, 'write', safeOf(k), 'program stopped', user.username, row.id);
      } catch (e) { await controlLog(p, k, 'state', null, 'fault: could not drive the safe value when stopping: ' + e.message, user.username); }
    }
  }
  const r = await db.query('UPDATE cps_programs SET is_active = 0 WHERE code = ? AND is_active = 1', [code]);
  if (!r.affectedRows) throw Object.assign(new Error('CPS program ' + code + ' is not active'), { status: 409 });
  // Its alarms can no longer clear by themselves; they stay to be acknowledged.
  await db.query("UPDATE cps_alarms SET state = 'cleared', cleared_at = UTC_TIMESTAMP(3), ack_note = IFNULL(ack_note, 'program stopped') WHERE program_code = ? AND state = 'active'", [code]);
  await reload();
}

function controlView(p, k) {
  const c = p.controls[k.id];
  const inR = reading(p.chans.get(k.input)); const outR = reading(p.chans.get(k.output));
  return { program: p.code, id: k.id, name: k.name, input: k.input, output: k.output, mode: k.mode, setpoint: k.setpoint, deadband: k.deadband, enabled: k.enabled !== false,
    state: k.enabled === false ? 'disabled' : c.state, message: c.message, commanded: c.out, inputValue: inR ? inR.value : null, outputValue: outR ? outR.value : null,
    safeValue: safeOf(k), onValue: k.onValue === undefined ? 1 : k.onValue, offValue: k.offValue === undefined ? 0 : k.offValue,
    override: c.override && c.override.until > Date.now() ? { value: c.override.value, until: new Date(c.override.until).toISOString(), by: c.override.by, reason: c.override.reason } : null };
}

function status() {
  const programs = [];
  for (const p of state.programs.values()) {
    programs.push({ code: p.code, version: p.version, activatedBy: p.by, activatedAt: p.activatedAt, problems: p.problems,
      history: (p.content.history || []).map((h) => ({ id: h.id, channel: h.channel, table: h.table, stored: p.history[h.id].stored, last: p.history[h.id].last, error: p.history[h.id].error })),
      alarms: (p.content.alarms || []).map((a) => ({ id: a.id, name: a.name, channel: a.channel, level: p.alarms[a.id].level, alarmId: p.alarms[a.id].alarmId })),
      controls: (p.content.controls || []).map((k) => controlView(p, k)) });
  }
  return { running: state.running, estop: state.estop, programs };
}

module.exports = { setEvents, check, start, stop, reload, onReading, acknowledge, presentAlarm, override, release, emergencyStop, resetStop, activate, deactivate, status, tick, escalate, safeOf };
