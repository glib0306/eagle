'use strict';
// CPS service: supervises the device worker process, stores readings, raises alarms and
// executes verified equipment commands. Commands only write configured output channels within
// their configured limits; local PLC safety systems and interlocks remain in charge of the machine.
const path = require('path');
const crypto = require('crypto');
const { fork } = require('child_process');
const db = require('../core/db');
const bus = require('../core/bus');
const config = require('../core/config');
const log = require('../core/logger').child('Device');
const auth = require('../security/auth');
const programs = require('./programs');

const WORKER = path.join(__dirname, 'worker.js');

const state = {
  running: false,
  worker: null,
  startedAt: null,
  restarts: 0,
  restartTimer: null,
  channels: new Map(), // channelId -> { id, deviceId, deviceCode, code, low, high, alarm, lastLogged, value, quality, ts, dirty }
  devices: new Map(), // deviceId -> { id, code, name, status }
  pendingWrites: new Map(),
  measureBuf: [],
  flushTimer: null,
  readingsPerMin: [],
  snapshots: new Map(), // deviceId -> { jpeg: Buffer, at } latest camera picture
  events: null
};

function setEvents(e) { state.events = e; }

async function loadConfig() {
  const devices = await db.query("SELECT * FROM cps_devices WHERE is_enabled = 1");
  const channels = await db.query('SELECT c.* FROM cps_channels c JOIN cps_devices d ON d.id = c.device_id WHERE d.is_enabled = 1 ORDER BY c.id');
  state.channels.clear();
  state.devices.clear();
  state.snapshots.clear();
  devices.forEach((d) => state.devices.set(d.id, { id: d.id, code: d.code, name: d.name, status: d.status, alarmCount: 0 }));
  channels.forEach((c) => {
    const d = state.devices.get(c.device_id);
    if (c.alarm_state !== 'normal') d.alarmCount++;
    state.channels.set(c.id, { id: c.id, deviceId: c.device_id, deviceCode: d.code, code: c.code, name: c.name, unit: c.unit, low: c.low_limit, high: c.high_limit,
      alarm: c.alarm_state, lastLogged: 0, value: c.last_value, quality: c.last_quality, ts: c.last_ts, dirty: false });
  });
  const cfg = config.get().integration;
  return {
    settings: { pollIntervalMs: cfg.pollIntervalMs, reconnectMs: cfg.reconnectMs, commandTimeoutMs: cfg.commandTimeoutMs },
    devices: devices.map((d) => ({
      id: d.id, code: d.code, protocol: d.protocol, host: d.host, port: d.port, unitId: d.unit_id, config: db.parse(d.config, {}),
      pollIntervalMs: (db.parse(d.config, {}) || {}).pollIntervalMs,
      channels: channels.filter((c) => c.device_id === d.id).map((c) => ({ id: c.id, code: c.code, direction: c.direction, dataType: c.data_type, address: c.address,
        scale: c.scale, offset: c.offset_value, min: c.min_value, max: c.max_value }))
    }))
  };
}

async function deviceEvent(deviceId, deviceCode, severity, type, message, extra) {
  const e = extra || {};
  const res = await db.query('INSERT INTO cps_device_events (device_id, device_code, channel_code, severity, event_type, message, value) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [deviceId, deviceCode, e.channel || null, severity, type, message.slice(0, 500), e.value === undefined ? null : e.value]);
  const evt = { id: res.insertId, deviceId, deviceCode, channelCode: e.channel || null, severity, eventType: type, message, value: e.value === undefined ? null : e.value, createdAt: new Date().toISOString() };
  bus.emit('deviceEvent', evt);
  const lvl = severity === 'error' ? 'error' : severity === 'warning' ? 'warn' : 'info';
  log[lvl]('Device [' + deviceCode + '] ' + message);
  return evt;
}

function publish(code, payload) {
  if (!state.events) return;
  state.events.publish(code, payload, { source: 'cps', user: null, system: true, depth: 1 }).catch((e) => log.warn('Event ' + code + ' failed: ' + e.message));
}

async function setDeviceStatus(deviceId, status, message) {
  const d = state.devices.get(deviceId);
  if (!d) return;
  const prev = d.status;
  const effective = status === 'online' && d.alarmCount > 0 ? 'warning' : status;
  if (prev === effective && d.message === message) return;
  d.status = effective; d.message = message;
  await db.query('UPDATE cps_devices SET status = ?, status_message = ?, last_seen_at = IF(? IN (\'online\',\'warning\'), UTC_TIMESTAMP(3), last_seen_at) WHERE id = ?', [effective, message ? message.slice(0, 255) : null, effective, deviceId]);
  bus.emit('device', { id: deviceId, code: d.code, status: effective, message: message || null });
  const wasUp = prev === 'online' || prev === 'warning';
  const isUp = effective === 'online' || effective === 'warning';
  if (!wasUp && isUp) {
    await deviceEvent(deviceId, d.code, 'info', 'connected', 'Connected');
    publish('device.connected', { device: d.code });
  } else if (wasUp && !isUp) {
    await deviceEvent(deviceId, d.code, 'error', 'disconnected', 'Disconnected' + (message ? ': ' + message : ''));
    publish('device.disconnected', { device: d.code, reason: message || null });
  } else if (effective === 'unsupported' && prev !== 'unsupported') {
    await deviceEvent(deviceId, d.code, 'warning', 'unsupported', message || 'Protocol not supported');
  }
}

async function onReadings(m) {
  const cfg = config.get().integration;
  const now = Date.now();
  state.readingsPerMin.push({ t: now, n: m.items.length });
  for (const it of m.items) {
    const c = state.channels.get(it.channelId);
    if (!c) continue;
    c.value = it.value; c.quality = it.quality; c.ts = m.ts; c.dirty = true;
    if (now - c.lastLogged >= cfg.measurementLogIntervalMs) {
      c.lastLogged = now;
      state.measureBuf.push([c.id, new Date(m.ts), it.value, it.quality]);
    }
    if (it.quality !== 'good' || it.value === null) continue;
    await programs.onReading(c.id, it.value, m.ts).catch((e) => log.error('CPS program failed on a reading', e));
    let alarm = 'normal';
    if (c.high !== null && it.value > c.high) alarm = 'high';
    else if (c.low !== null && it.value < c.low) alarm = 'low';
    if (alarm !== c.alarm) {
      const d = state.devices.get(c.deviceId);
      const prev = c.alarm;
      c.alarm = alarm;
      await db.query('UPDATE cps_channels SET alarm_state = ? WHERE id = ?', [alarm, c.id]);
      if (alarm !== 'normal') {
        if (prev === 'normal' && d) d.alarmCount++;
        await deviceEvent(c.deviceId, c.deviceCode, 'warning', 'alarm', 'Value warning (' + (alarm === 'high' ? 'High' : 'Low') + '): ' + c.code + ' = ' + it.value + (c.unit ? ' ' + c.unit : '') +
          ' (limit ' + (alarm === 'high' ? c.high : c.low) + ')', { channel: c.code, value: it.value });
        publish('device.alarm', { device: c.deviceCode, channel: c.code, value: it.value, limit: alarm === 'high' ? c.high : c.low, direction: alarm });
      } else {
        if (d && d.alarmCount > 0) d.alarmCount--;
        await deviceEvent(c.deviceId, c.deviceCode, 'info', 'alarm_cleared', 'Value back to normal: ' + c.code + ' = ' + it.value, { channel: c.code, value: it.value });
        publish('device.alarm.cleared', { device: c.deviceCode, channel: c.code, value: it.value });
      }
      if (d) await setDeviceStatus(d.id, d.alarmCount > 0 ? 'warning' : 'online', d.message);
    }
    if (state.events && state.events.hasSubscribers('device.measurement')) {
      publish('device.measurement', { device: c.deviceCode, channel: c.code, value: it.value, unit: c.unit, ts: m.ts });
    }
  }
}

async function flush() {
  const dirty = [];
  state.channels.forEach((c) => { if (c.dirty) { c.dirty = false; dirty.push(c); } });
  try {
    for (const c of dirty) {
      await db.query('UPDATE cps_channels SET last_value = ?, last_quality = ?, last_ts = ? WHERE id = ?', [c.value, c.quality, c.ts ? new Date(c.ts) : null, c.id]);
    }
    if (state.measureBuf.length) {
      const rows = state.measureBuf; state.measureBuf = [];
      await db.query('INSERT INTO cps_measurements (channel_id, ts, value, quality) VALUES ?', [rows]);
    }
  } catch (e) {
    log.error('Failed to store readings', e);
  }
  if (dirty.length) bus.emit('channels', dirty.map((c) => ({ id: c.id, deviceId: c.deviceId, value: c.value, quality: c.quality, ts: c.ts, alarm: c.alarm })));
  const cutoff = Date.now() - 60000;
  state.readingsPerMin = state.readingsPerMin.filter((r) => r.t >= cutoff);
}

function onMessage(m) {
  if (!m) return;
  switch (m.type) {
    case 'ready': break;
    case 'status': setDeviceStatus(m.deviceId, m.status, m.message).catch((e) => log.error('Status update failed', e)); break;
    case 'readings': onReadings(m).catch((e) => log.error('Readings failed', e)); break;
    case 'snapshot': if (state.devices.has(m.deviceId)) state.snapshots.set(m.deviceId, { jpeg: Buffer.from(m.jpeg, 'base64'), at: m.at }); break;
    case 'writeResult': {
      const p = state.pendingWrites.get(m.requestId);
      if (p) { state.pendingWrites.delete(m.requestId); p(m); }
      break;
    }
    case 'scans': {
      // Codes read by RFID, barcode and QR scanners: a device event each and the business event device.scan.
      const d = state.devices.get(m.deviceId);
      if (!d) break;
      (m.items || []).slice(0, 100).forEach((it) => {
        const code = String(it.code || '').slice(0, 128);
        if (!code) return;
        deviceEvent(m.deviceId, d.code, 'info', 'scan', 'Scanned ' + code).catch((e) => log.error('Scan event failed', e));
        publish('device.scan', { device: d.code, code, at: it.at });
      });
      break;
    }
    case 'workerError': log.error('CPS worker error: ' + m.error); break;
    default: break;
  }
}

function spawnWorker() {
  const w = fork(WORKER, [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'], windowsHide: true });
  state.worker = w;
  w.on('message', onMessage);
  w.on('exit', (code, signal) => {
    if (state.worker !== w) return;
    state.worker = null;
    state.pendingWrites.forEach((p) => p({ ok: false, error: 'CPS worker stopped' }));
    state.pendingWrites.clear();
    if (!state.running) return;
    state.restarts++;
    log.error('CPS worker exited (' + (signal || code) + '); restarting in ' + config.get().integration.reconnectMs + ' ms');
    markAllOffline('CPS worker restarting').catch(() => {});
    state.restartTimer = setTimeout(() => { if (state.running) { spawnWorker(); reload().catch((e) => log.error('Reload failed', e)); } }, config.get().integration.reconnectMs);
  });
  return w;
}

async function markAllOffline(message) {
  await db.query("UPDATE cps_devices SET status = 'offline', status_message = ? WHERE is_enabled = 1 AND status <> 'offline'", [message]);
  await db.query("UPDATE cps_devices SET status = 'disabled', status_message = NULL WHERE is_enabled = 0");
  state.devices.forEach((d) => { d.status = 'offline'; d.alarmCount = 0; });
  bus.emit('device', { all: true, status: 'offline' });
}

async function reload() {
  if (!state.running || !state.worker) return;
  const cfg = await loadConfig();
  state.worker.send({ type: 'configure', settings: cfg.settings, devices: cfg.devices });
  await programs.reload();
}

async function start() {
  if (state.running) return status();
  state.running = true;
  state.startedAt = new Date();
  await markAllOffline('Connecting');
  spawnWorker();
  await reload();
  if (!state.flushTimer) state.flushTimer = setInterval(() => { flush(); }, 1000);
  await programs.start();
  log.info('CPS device runtime started (' + state.devices.size + ' device(s))');
  return status();
}

async function stop() {
  state.running = false;
  state.startedAt = null;
  await programs.stop();
  clearTimeout(state.restartTimer);
  const w = state.worker; state.worker = null;
  if (w) { try { w.send({ type: 'shutdown' }); } catch (e) { /* ignore */ } setTimeout(() => { try { w.kill(); } catch (e) { /* ignore */ } }, 1000); }
  if (state.flushTimer) { clearInterval(state.flushTimer); state.flushTimer = null; }
  await flush();
  if (db.isConnected()) await markAllOffline('CPS service stopped');
  log.info('CPS device runtime stopped');
  return status();
}

function status() {
  const perMin = state.readingsPerMin.reduce((a, r) => a + r.n, 0);
  return { running: state.running, startedAt: state.startedAt, workerPid: state.worker ? state.worker.pid : null, restarts: state.restarts, devices: state.devices.size, channels: state.channels.size, readingsPerMinute: perMin };
}

// Latest reading of a channel as the CPS service holds it.
function reading(channelId) {
  const c = state.channels.get(channelId);
  return c ? { value: c.value, quality: c.quality, ts: c.ts } : null;
}

// ---- commands ----
async function sendCommand(opts) {
  const user = opts.user;
  if (!auth.can(user, 'devices.command')) throw Object.assign(new Error('Permission devices.command is required to control equipment'), { status: 403 });
  const ch = await db.one('SELECT c.*, d.code AS device_code, d.is_enabled, d.status AS device_status FROM cps_channels c JOIN cps_devices d ON d.id = c.device_id WHERE c.id = ?', [opts.channelId]);
  if (!ch) throw Object.assign(new Error('Channel not found'), { status: 404 });
  const value = Number(opts.value);
  const reject = async (msg) => {
    await db.query("INSERT INTO cps_commands (device_id, channel_id, requested_value, status, reason, error, user_id, username, execution_id, completed_at) VALUES (?, ?, ?, 'rejected', ?, ?, ?, ?, ?, UTC_TIMESTAMP(3))",
      [ch.device_id, ch.id, Number.isFinite(value) ? value : 0, opts.reason || null, msg, user.id, user.username, opts.executionId || null]);
    throw Object.assign(new Error(msg), { status: 409 });
  };
  if (!Number.isFinite(value)) return reject('Command value must be a number');
  if (ch.direction === 'in') return reject('Channel ' + ch.code + ' is an input; only output channels accept commands');
  if (ch.min_value !== null && value < ch.min_value) return reject('Value ' + value + ' is below the channel minimum ' + ch.min_value);
  if (ch.max_value !== null && value > ch.max_value) return reject('Value ' + value + ' is above the channel maximum ' + ch.max_value);
  if (!ch.is_enabled) return reject('Device ' + ch.device_code + ' is disabled');
  if (!state.running || !state.worker) return reject('CPS service is not running');
  if (['online', 'warning'].indexOf(ch.device_status) < 0) return reject('Device ' + ch.device_code + ' is ' + ch.device_status);

  const ins = await db.query("INSERT INTO cps_commands (device_id, channel_id, requested_value, status, reason, user_id, username, execution_id) VALUES (?, ?, ?, 'sent', ?, ?, ?, ?)",
    [ch.device_id, ch.id, value, opts.reason || null, user.id, user.username, opts.executionId || null]);
  const id = ins.insertId;
  bus.emit('command', { id, deviceCode: ch.device_code, channel: ch.code, value, status: 'sent' });
  const requestId = crypto.randomBytes(8).toString('hex');
  const timeoutMs = config.get().integration.commandTimeoutMs;
  const result = await new Promise((resolve) => {
    const t = setTimeout(() => { state.pendingWrites.delete(requestId); resolve({ ok: false, timeout: true, error: 'No acknowledgement within ' + timeoutMs + ' ms' }); }, timeoutMs);
    state.pendingWrites.set(requestId, (m) => { clearTimeout(t); resolve(m); });
    state.worker.send({ type: 'write', requestId, deviceId: ch.device_id, channelId: ch.id, value });
  });
  let status; let verified = null; let error = null;
  if (result.ok) {
    verified = result.reading ? result.reading.value : null;
    const tol = Math.max(1e-6, Math.abs(value) * 1e-4, ch.data_type === 'float' ? 1e-3 : 0.5 * Math.abs(ch.scale || 1));
    if (verified !== null && Math.abs(verified - value) <= tol) status = 'verified';
    else { status = 'failed'; error = 'Read-back value ' + verified + ' does not match requested ' + value; }
  } else {
    status = result.timeout ? 'timeout' : 'failed';
    error = result.error;
  }
  await db.query('UPDATE cps_commands SET status = ?, verified_value = ?, error = ?, completed_at = UTC_TIMESTAMP(3) WHERE id = ?', [status, verified, error, id]);
  await deviceEvent(ch.device_id, ch.device_code, status === 'verified' ? 'info' : 'error', 'command',
    'Command #' + id + ' ' + ch.code + ' := ' + value + ' by ' + user.username + ' ' + status + (error ? ' (' + error + ')' : ''), { channel: ch.code, value });
  publish(status === 'verified' ? 'device.command.acknowledged' : 'device.command.failed', { commandId: id, device: ch.device_code, channel: ch.code, value, status, error });
  const row = await db.one('SELECT * FROM cps_commands WHERE id = ?', [id]);
  bus.emit('command', { id, deviceCode: ch.device_code, channel: ch.code, value, status });
  return row;
}

module.exports = { start, stop, reload, status, sendCommand, setEvents, deviceEvent, reading, snapshot: (deviceId) => state.snapshots.get(deviceId) || null, programs: () => programs, isRunning: () => state.running };
