'use strict';
// Devices & Integration: devices, I/O channels, gateways, protocols, integrations, commands, device events.
const express = require('express');
const net = require('net');
const http = require('http');
const db = require('../core/db');
const cps = require('../cps/manager');
const protocols = require('../cps/protocols');
const { parseAddress } = require('../cps/adapters/modbus-tcp');
const { parseAddress: mqttAddress } = require('../cps/adapters/mqtt');
const { parseAddress: httpAddress } = require('../cps/adapters/http');
const { parseAddress: s7Address } = require('../cps/adapters/s7');
const { serialSettings } = require('../cps/adapters/serial');
const opcua = require('../cps/adapters/opcua');
const auth = require('../security/auth');
const audit = require('../security/audit');
const { wrap, badRequest, notFound, conflict } = require('../core/errors');

const r = express.Router();
const P = auth.requirePerm;
const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

function num(v) { return v === '' || v === null || v === undefined ? null : Number(v); }

function presentDevice(d) {
  return { id: d.id, code: d.code, name: d.name, type: d.device_type, protocol: d.protocol, host: d.host, port: d.port, unitId: d.unit_id, gatewayId: d.gateway_id, groupId: d.group_id === undefined ? null : d.group_id,
    gatewayCode: d.gateway_code || null, location: d.location, description: d.description, config: db.parse(d.config, {}), enabled: !!d.is_enabled, status: d.status,
    statusMessage: d.status_message, lastSeenAt: d.last_seen_at, channelCount: Number(d.channel_count || 0), alarmCount: Number(d.alarm_count || 0), createdAt: d.created_at };
}
function presentChannel(c) {
  return { id: c.id, deviceId: c.device_id, deviceCode: c.device_code, code: c.code, name: c.name, direction: c.direction, dataType: c.data_type, address: c.address,
    scale: c.scale, offset: c.offset_value, unit: c.unit, lowLimit: c.low_limit, highLimit: c.high_limit, minValue: c.min_value, maxValue: c.max_value,
    value: c.last_value, quality: c.last_quality, ts: c.last_ts, alarm: c.alarm_state };
}

const deviceSelect = `SELECT d.*, g.code AS gateway_code,
  (SELECT COUNT(*) FROM cps_channels c WHERE c.device_id = d.id) AS channel_count,
  (SELECT COUNT(*) FROM cps_channels c WHERE c.device_id = d.id AND c.alarm_state <> 'normal') AS alarm_count
  FROM cps_devices d LEFT JOIN cps_gateways g ON g.id = d.gateway_id`;

// ---- overview ----
r.get('/cps/overview', P('devices.view'), wrap(async (req, res) => {
  const st = await db.query('SELECT status, COUNT(*) AS n FROM cps_devices GROUP BY status');
  const status = { online: 0, warning: 0, offline: 0, disabled: 0, unsupported: 0 };
  st.forEach((s) => { status[s.status] = Number(s.n); });
  const c = await db.one(`SELECT (SELECT COUNT(*) FROM cps_devices) AS devices, (SELECT COUNT(*) FROM cps_channels) AS channels,
    (SELECT COUNT(*) FROM cps_gateways) AS gateways, (SELECT COUNT(*) FROM integrations) AS integrations,
    (SELECT COUNT(DISTINCT protocol) FROM cps_devices) AS protocolsInUse`);
  const events = await db.query('SELECT * FROM cps_device_events ORDER BY id DESC LIMIT 10');
  const bySeverity = await db.query('SELECT severity, COUNT(*) AS n FROM cps_device_events WHERE created_at >= UTC_DATE() GROUP BY severity');
  res.json({
    counts: { devices: Number(c.devices), channels: Number(c.channels), gateways: Number(c.gateways), integrations: Number(c.integrations), protocols: protocols.PROTOCOLS.filter((p) => p.available).length, protocolsInUse: Number(c.protocolsInUse) },
    status, runtime: cps.status(),
    eventsToday: bySeverity.reduce((o, s) => { o[s.severity] = Number(s.n); return o; }, {}),
    recentEvents: events.map(presentEvent)
  });
}));

function presentEvent(e) {
  return { id: e.id, deviceId: e.device_id, deviceCode: e.device_code, channelCode: e.channel_code, severity: e.severity, eventType: e.event_type, message: e.message, value: e.value, createdAt: e.created_at };
}

r.get('/cps/events', P('devices.view'), wrap(async (req, res) => {
  const limit = Math.max(1, Math.min(Number(req.query.limit) || 100, 1000));
  const where = []; const args = [];
  if (req.query.deviceId) { where.push('device_id = ?'); args.push(Number(req.query.deviceId)); }
  if (req.query.severity) { where.push('severity = ?'); args.push(req.query.severity); }
  const rows = await db.query('SELECT * FROM cps_device_events' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY id DESC LIMIT ?', args.concat([limit]));
  res.json({ items: rows.map(presentEvent) });
}));

r.post('/cps/runtime/:action(start|stop|restart)', P('services.control'), wrap(async (req, res) => {
  const a = req.params.action;
  if (a !== 'start') await cps.stop();
  if (a !== 'stop') await cps.start();
  await audit.record(req, 'cps.runtime.' + a, { resourceType: 'service', resourceId: 'cps' });
  res.json(cps.status());
}));

r.get('/cps/protocols', P('devices.view'), wrap(async (req, res) => {
  const used = await db.query('SELECT protocol, COUNT(*) AS n FROM cps_devices GROUP BY protocol');
  res.json({ items: protocols.PROTOCOLS.map((p) => Object.assign({}, p, { devices: Number((used.find((u) => u.protocol === p.code) || {}).n || 0) })), deviceTypes: protocols.DEVICE_TYPES, dataTypes: protocols.DATA_TYPES });
}));

// ---- devices ----
r.get('/devices', P('devices.view'), wrap(async (req, res) => {
  const rows = await db.query(deviceSelect + ' ORDER BY d.code');
  res.json({ items: rows.map(presentDevice) });
}));

r.get('/devices/:id(\\d+)', P('devices.view'), wrap(async (req, res) => {
  const d = await db.one(deviceSelect + ' WHERE d.id = ?', [req.params.id]);
  if (!d) throw notFound('Device');
  const out = presentDevice(d);
  out.channels = (await db.query('SELECT c.*, ? AS device_code FROM cps_channels c WHERE c.device_id = ? ORDER BY c.code', [d.code, d.id])).map(presentChannel);
  out.events = (await db.query('SELECT * FROM cps_device_events WHERE device_id = ? ORDER BY id DESC LIMIT 50', [d.id])).map(presentEvent);
  res.json(out);
}));

async function deviceFields(b) {
  const o = {
    code: String(b.code || '').trim(), name: String(b.name || '').trim().slice(0, 191), device_type: b.type, protocol: b.protocol,
    host: b.host ? String(b.host).trim().slice(0, 191) : null, port: num(b.port), unit_id: num(b.unitId), gateway_id: num(b.gatewayId),
    location: b.location ? String(b.location).slice(0, 191) : null, description: b.description ? String(b.description).slice(0, 2000) : null,
    config: JSON.stringify(b.config && typeof b.config === 'object' ? b.config : {}), is_enabled: b.enabled === false ? 0 : 1
  };
  if (!CODE_RE.test(o.code)) throw badRequest('Device code may contain letters, digits, _ . - (max 64)');
  if (!o.name) throw badRequest('Name is required');
  if (protocols.DEVICE_TYPES.indexOf(o.device_type) < 0) throw badRequest('Unknown device type');
  if (!protocols.get(o.protocol)) throw badRequest('Unknown protocol');
  if (o.port !== null && (!Number.isInteger(o.port) || o.port < 1 || o.port > 65535)) throw badRequest('Port must be 1-65535');
  if (o.unit_id !== null && (!Number.isInteger(o.unit_id) || o.unit_id < 0 || o.unit_id > 255)) throw badRequest('Unit ID must be 0-255');
  if (['modbus-tcp', 'mqtt', 'http', 'camera', 'opcua', 'plc-s7'].indexOf(o.protocol) >= 0 && !o.host) throw badRequest(protocols.get(o.protocol).name + ' devices need a host address');
  const cfg = JSON.parse(o.config);
  if (o.protocol === 'opcua') {
    if (cfg.path !== undefined && !/^[A-Za-z0-9_./-]{0,191}$/.test(String(cfg.path))) throw badRequest('OPC UA endpoint path may contain letters, digits and _ . / -');
    try { new opcua.OpcUaClient(opcua.endpointOf({ host: o.host, port: o.port, config: cfg })); } catch (e) { throw badRequest(e.message); }
  }
  if (o.protocol === 'plc-s7') {
    const rack = cfg.rack === undefined || cfg.rack === '' ? 0 : Number(cfg.rack); const slot = cfg.slot === undefined || cfg.slot === '' ? 1 : Number(cfg.slot);
    if (!Number.isInteger(rack) || rack < 0 || rack > 7 || !Number.isInteger(slot) || slot < 0 || slot > 31) throw badRequest('S7 rack must be 0-7 and slot 0-31');
  }
  if (o.protocol === 'serial' && cfg.format !== undefined && require('../cps/adapters/serial').FORMATS.indexOf(cfg.format) < 0) throw badRequest('Serial data format must be values, scale, nmea or scanner');
  if (o.protocol === 'serial' || (o.protocol === 'modbus-rtu' && !o.host)) {
    try { serialSettings(cfg); } catch (e) { throw badRequest(o.protocol === 'modbus-rtu' ? 'Modbus RTU needs a gateway host, or a serial port in its settings: ' + e.message : e.message); }
  }
  if (o.gateway_id && !(await db.one('SELECT id FROM cps_gateways WHERE id = ?', [o.gateway_id]))) throw badRequest('Gateway not found');
  return o;
}

r.post('/devices', P('devices.manage'), wrap(async (req, res) => {
  const o = await deviceFields(req.body || {});
  const cols = Object.keys(o);
  let ins;
  try { ins = await db.query('INSERT INTO cps_devices (' + cols.join(',') + ', status) VALUES (' + cols.map(() => '?').join(',') + ", 'offline')", cols.map((c) => o[c])); }
  catch (e) { if (e.code === 'ER_DUP_ENTRY') throw conflict('Device ' + o.code + ' already exists'); throw e; }
  await cps.reload();
  await audit.change(req, 'device.register', { resourceType: 'device', resourceId: o.code, details: { protocol: o.protocol, host: o.host } });
  res.status(201).json(presentDevice(await db.one(deviceSelect + ' WHERE d.id = ?', [ins.insertId])));
}));

r.put('/devices/:id(\\d+)', P('devices.manage'), wrap(async (req, res) => {
  const ex = await db.one('SELECT * FROM cps_devices WHERE id = ?', [req.params.id]);
  if (!ex) throw notFound('Device');
  const o = await deviceFields(Object.assign({}, req.body, { code: ex.code }));
  const cols = Object.keys(o).filter((c) => c !== 'code');
  await db.query('UPDATE cps_devices SET ' + cols.map((c) => c + ' = ?').join(', ') + (o.is_enabled ? '' : ", status = 'disabled'") + ' WHERE id = ?', cols.map((c) => o[c]).concat([ex.id]));
  await cps.reload();
  await audit.change(req, 'device.update', { resourceType: 'device', resourceId: ex.code });
  res.json(presentDevice(await db.one(deviceSelect + ' WHERE d.id = ?', [ex.id])));
}));

r.post('/devices/:id(\\d+)/:action(enable|disable)', P('devices.manage'), wrap(async (req, res) => {
  const ex = await db.one('SELECT * FROM cps_devices WHERE id = ?', [req.params.id]);
  if (!ex) throw notFound('Device');
  const en = req.params.action === 'enable';
  await db.query('UPDATE cps_devices SET is_enabled = ?, status = ?, status_message = NULL WHERE id = ?', [en ? 1 : 0, en ? 'offline' : 'disabled', ex.id]);
  await cps.reload();
  await audit.change(req, 'device.' + req.params.action, { resourceType: 'device', resourceId: ex.code });
  res.json(presentDevice(await db.one(deviceSelect + ' WHERE d.id = ?', [ex.id])));
}));

r.delete('/devices/:id(\\d+)', P('devices.manage'), wrap(async (req, res) => {
  const ex = await db.one('SELECT * FROM cps_devices WHERE id = ?', [req.params.id]);
  if (!ex) throw notFound('Device');
  if (ex.is_enabled) throw conflict('Disable the device before deleting it');
  await db.query('DELETE FROM cps_devices WHERE id = ?', [ex.id]);
  await cps.reload();
  await audit.change(req, 'device.delete', { resourceType: 'device', resourceId: ex.code });
  res.json({ ok: true });
}));

// OPC UA: one level of the server's address space, to pick node ids for channels (a short session, read-only).
r.get('/devices/:id(\\d+)/browse', P('devices.manage'), wrap(async (req, res) => {
  const dev = await db.one('SELECT * FROM cps_devices WHERE id = ?', [req.params.id]);
  if (!dev) throw notFound('Device');
  if (dev.protocol !== 'opcua') throw badRequest('Only OPC UA devices can be browsed');
  const node = req.query.node ? String(req.query.node) : 'i=85';
  try { opcua.parseNodeId(node); } catch (e) { throw badRequest(e.message); }
  let items;
  try { items = await opcua.browseEndpoint({ host: dev.host, port: dev.port, config: db.parse(dev.config, {}) }, node, { timeoutMs: 5000 }); }
  catch (e) { throw badRequest('Could not browse ' + dev.code + ': ' + e.message); }
  res.json({ node, items });
}));

// ---- channels ----
r.get('/channels', P('devices.view'), wrap(async (req, res) => {
  const rows = await db.query('SELECT c.*, d.code AS device_code FROM cps_channels c JOIN cps_devices d ON d.id = c.device_id' + (req.query.deviceId ? ' WHERE c.device_id = ?' : '') + ' ORDER BY d.code, c.code', req.query.deviceId ? [Number(req.query.deviceId)] : []);
  res.json({ items: rows.map(presentChannel) });
}));

async function channelFields(b, device) {
  const o = {
    code: String(b.code || '').trim(), name: String(b.name || '').trim().slice(0, 191), direction: b.direction || 'in', data_type: b.dataType || 'float',
    address: b.address ? String(b.address).trim().slice(0, 255) : null, scale: b.scale === undefined || b.scale === '' ? 1 : Number(b.scale), offset_value: b.offset === undefined || b.offset === '' ? 0 : Number(b.offset),
    unit: b.unit ? String(b.unit).slice(0, 32) : null, low_limit: num(b.lowLimit), high_limit: num(b.highLimit), min_value: num(b.minValue), max_value: num(b.maxValue)
  };
  if (!CODE_RE.test(o.code)) throw badRequest('Channel code may contain letters, digits, _ . - (max 64)');
  if (!o.name) throw badRequest('Name is required');
  if (['in', 'out', 'inout'].indexOf(o.direction) < 0) throw badRequest('Direction must be in, out or inout');
  if (protocols.DATA_TYPES.indexOf(o.data_type) < 0) throw badRequest('Unknown data type');
  if (!Number.isFinite(o.scale) || o.scale === 0) throw badRequest('Scale must be a non-zero number');
  if (!Number.isFinite(o.offset_value)) throw badRequest('Offset must be a number');
  ['low_limit', 'high_limit', 'min_value', 'max_value'].forEach((k) => { if (o[k] !== null && !Number.isFinite(o[k])) throw badRequest(k + ' must be a number'); });
  if (o.min_value !== null && o.max_value !== null && o.min_value > o.max_value) throw badRequest('Minimum must not exceed maximum');
  if (o.low_limit !== null && o.high_limit !== null && o.low_limit > o.high_limit) throw badRequest('Low limit must not exceed high limit');
  try {
    if (device.protocol === 'modbus-tcp' || device.protocol === 'modbus-rtu') parseAddress(o.address);
    else if (device.protocol === 'mqtt') mqttAddress(o.address);
    else if (device.protocol === 'http') httpAddress(o.address);
    else if (device.protocol === 'opcua') opcua.parseNodeId(o.address);
    else if (device.protocol === 'plc-s7') { const a = s7Address(o.address); if (a.readOnly && o.direction === 'out') throw new Error('S7 inputs (I) are read-only: write to outputs (Q), merkers (M) or data blocks'); if (a.bytes < 4 && ['float', 'int32', 'uint32'].indexOf(o.data_type) >= 0) throw new Error('A ' + o.data_type + ' needs a 4-byte D address such as DB1.DBD0 or MD10'); }
    else if (device.protocol === 'camera' && ['online', 'bytes', 'latency', 'changed'].indexOf(String(o.address || '').toLowerCase()) < 0) throw new Error('Camera channel address must be online, bytes, latency or changed');
    else if (device.protocol === 'serial' && !/^[A-Za-z][A-Za-z0-9_.-]{0,31}$/.test(o.address || o.code)) throw new Error('Serial channel address is the name the device prints before the value, such as TEMP');
  } catch (e) { throw badRequest(e.message); }
  if (device.protocol === 'camera' && o.direction !== 'in') throw badRequest('Camera channels are inputs');
  if (o.direction !== 'in' && (o.min_value === null || o.max_value === null)) throw badRequest('Output channels need a minimum and maximum value (command safety limits)');
  return o;
}

r.post('/devices/:id(\\d+)/channels', P('devices.manage'), wrap(async (req, res) => {
  const dev = await db.one('SELECT * FROM cps_devices WHERE id = ?', [req.params.id]);
  if (!dev) throw notFound('Device');
  const o = await channelFields(req.body || {}, dev);
  const cols = Object.keys(o);
  let ins;
  try { ins = await db.query('INSERT INTO cps_channels (device_id, ' + cols.join(',') + ') VALUES (?, ' + cols.map(() => '?').join(',') + ')', [dev.id].concat(cols.map((c) => o[c]))); }
  catch (e) { if (e.code === 'ER_DUP_ENTRY') throw conflict('Channel ' + o.code + ' already exists on ' + dev.code); throw e; }
  await cps.reload();
  await audit.change(req, 'channel.create', { resourceType: 'channel', resourceId: dev.code + '/' + o.code });
  res.status(201).json(presentChannel(await db.one('SELECT c.*, ? AS device_code FROM cps_channels c WHERE c.id = ?', [dev.code, ins.insertId])));
}));

r.put('/channels/:id(\\d+)', P('devices.manage'), wrap(async (req, res) => {
  const ch = await db.one('SELECT c.*, d.code AS device_code, d.protocol FROM cps_channels c JOIN cps_devices d ON d.id = c.device_id WHERE c.id = ?', [req.params.id]);
  if (!ch) throw notFound('Channel');
  const o = await channelFields(Object.assign({}, req.body, { code: ch.code }), { protocol: ch.protocol });
  const cols = Object.keys(o).filter((c) => c !== 'code');
  await db.query('UPDATE cps_channels SET ' + cols.map((c) => c + ' = ?').join(', ') + " , alarm_state = 'normal' WHERE id = ?", cols.map((c) => o[c]).concat([ch.id]));
  await cps.reload();
  await audit.change(req, 'channel.update', { resourceType: 'channel', resourceId: ch.device_code + '/' + ch.code });
  res.json(presentChannel(await db.one('SELECT c.*, ? AS device_code FROM cps_channels c WHERE c.id = ?', [ch.device_code, ch.id])));
}));

r.delete('/channels/:id(\\d+)', P('devices.manage'), wrap(async (req, res) => {
  const ch = await db.one('SELECT c.*, d.code AS device_code FROM cps_channels c JOIN cps_devices d ON d.id = c.device_id WHERE c.id = ?', [req.params.id]);
  if (!ch) throw notFound('Channel');
  await db.query('DELETE FROM cps_channels WHERE id = ?', [ch.id]);
  await cps.reload();
  await audit.change(req, 'channel.delete', { resourceType: 'channel', resourceId: ch.device_code + '/' + ch.code });
  res.json({ ok: true });
}));

// Latest picture of a camera device (JPEG), as the CPS service last fetched it.
r.get('/devices/:id(\\d+)/snapshot', P('devices.view'), wrap(async (req, res) => {
  const snap = cps.snapshot(Number(req.params.id));
  if (!snap) throw notFound('Picture');
  if (req.query.format === 'json') return res.json({ at: snap.at, contentType: 'image/jpeg', data: snap.jpeg.toString('base64') });
  res.set('Content-Type', 'image/jpeg'); res.set('Cache-Control', 'no-store'); res.set('X-Taken-At', snap.at);
  res.send(snap.jpeg);
}));

r.get('/channels/:id(\\d+)/measurements', P('devices.view'), wrap(async (req, res) => {
  const minutes = Math.max(1, Math.min(Number(req.query.minutes) || 60, 60 * 24 * 31));
  const rows = await db.query('SELECT ts, value, quality FROM cps_measurements WHERE channel_id = ? AND ts >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL ? MINUTE) ORDER BY ts LIMIT 5000', [req.params.id, minutes]);
  res.json({ items: rows });
}));

// Equipment command: permission-checked, range-validated, acknowledged and verified by read-back.
r.post('/channels/:id(\\d+)/command', P('devices.command'), wrap(async (req, res) => {
  const b = req.body || {};
  if (!b.reason || String(b.reason).trim().length < 3) throw badRequest('A reason is required for equipment commands');
  let cmd;
  try { cmd = await cps.sendCommand({ channelId: Number(req.params.id), value: b.value, reason: String(b.reason).slice(0, 500), user: req.user }); }
  catch (e) { await audit.record(req, 'device.command', { resourceType: 'channel', resourceId: req.params.id, outcome: 'failure', details: { value: b.value, error: e.message } }); throw e; }
  await audit.record(req, 'device.command', { resourceType: 'channel', resourceId: req.params.id, outcome: cmd.status === 'verified' ? 'success' : 'failure', details: { commandId: cmd.id, value: b.value, status: cmd.status } });
  res.json(cmd);
}));

r.get('/cps/commands', P('devices.view'), wrap(async (req, res) => {
  const rows = await db.query('SELECT m.*, d.code AS device_code, c.code AS channel_code FROM cps_commands m JOIN cps_devices d ON d.id = m.device_id JOIN cps_channels c ON c.id = m.channel_id ORDER BY m.id DESC LIMIT 200');
  res.json({ items: rows.map((m) => ({ id: m.id, deviceCode: m.device_code, channelCode: m.channel_code, requestedValue: m.requested_value, verifiedValue: m.verified_value, status: m.status, reason: m.reason, error: m.error, username: m.username, createdAt: m.created_at, completedAt: m.completed_at })) });
}));

// ---- gateways ----
r.get('/gateways', P('devices.view'), wrap(async (req, res) => {
  const rows = await db.query('SELECT g.*, (SELECT COUNT(*) FROM cps_devices d WHERE d.gateway_id = g.id) AS devices FROM cps_gateways g ORDER BY g.code');
  res.json({ items: rows.map((g) => ({ id: g.id, code: g.code, name: g.name, host: g.host, location: g.location, description: g.description, enabled: !!g.is_enabled, devices: Number(g.devices) })) });
}));

function gatewayFields(b) {
  const o = { code: String(b.code || '').trim(), name: String(b.name || '').trim().slice(0, 191), host: b.host ? String(b.host).slice(0, 191) : null, location: b.location ? String(b.location).slice(0, 191) : null, description: b.description ? String(b.description).slice(0, 2000) : null, is_enabled: b.enabled === false ? 0 : 1 };
  if (!CODE_RE.test(o.code)) throw badRequest('Invalid gateway code');
  if (!o.name) throw badRequest('Name is required');
  return o;
}

r.post('/gateways', P('devices.manage'), wrap(async (req, res) => {
  const o = gatewayFields(req.body || {});
  try { await db.query('INSERT INTO cps_gateways (code, name, host, location, description, is_enabled) VALUES (?, ?, ?, ?, ?, ?)', [o.code, o.name, o.host, o.location, o.description, o.is_enabled]); }
  catch (e) { if (e.code === 'ER_DUP_ENTRY') throw conflict('Gateway ' + o.code + ' already exists'); throw e; }
  await audit.change(req, 'gateway.create', { resourceType: 'gateway', resourceId: o.code });
  res.status(201).json({ ok: true });
}));

r.put('/gateways/:id(\\d+)', P('devices.manage'), wrap(async (req, res) => {
  const g = await db.one('SELECT * FROM cps_gateways WHERE id = ?', [req.params.id]);
  if (!g) throw notFound('Gateway');
  const o = gatewayFields(Object.assign({}, req.body, { code: g.code }));
  await db.query('UPDATE cps_gateways SET name = ?, host = ?, location = ?, description = ?, is_enabled = ? WHERE id = ?', [o.name, o.host, o.location, o.description, o.is_enabled, g.id]);
  await audit.change(req, 'gateway.update', { resourceType: 'gateway', resourceId: g.code });
  res.json({ ok: true });
}));

r.delete('/gateways/:id(\\d+)', P('devices.manage'), wrap(async (req, res) => {
  const g = await db.one('SELECT g.*, (SELECT COUNT(*) FROM cps_devices d WHERE d.gateway_id = g.id) AS devices FROM cps_gateways g WHERE g.id = ?', [req.params.id]);
  if (!g) throw notFound('Gateway');
  if (Number(g.devices)) throw conflict('Gateway has ' + g.devices + ' device(s) assigned');
  await db.query('DELETE FROM cps_gateways WHERE id = ?', [g.id]);
  await audit.change(req, 'gateway.delete', { resourceType: 'gateway', resourceId: g.code });
  res.json({ ok: true });
}));

// ---- external integrations ----
function presentIntegration(i) {
  return { id: i.id, code: i.code, name: i.name, kind: i.kind, endpoint: i.endpoint, description: i.description, enabled: !!i.is_enabled, status: i.status, lastCheckAt: i.last_check_at, lastError: i.last_error, latencyMs: i.latency_ms };
}

r.get('/integrations', P('devices.view'), wrap(async (req, res) => {
  res.json({ items: (await db.query('SELECT * FROM integrations ORDER BY code')).map(presentIntegration) });
}));

function integrationFields(b) {
  const o = { code: String(b.code || '').trim(), name: String(b.name || '').trim().slice(0, 191), kind: b.kind, endpoint: String(b.endpoint || '').trim().slice(0, 500), description: b.description ? String(b.description).slice(0, 2000) : null, is_enabled: b.enabled === false ? 0 : 1 };
  if (!CODE_RE.test(o.code)) throw badRequest('Invalid integration code');
  if (!o.name) throw badRequest('Name is required');
  if (['http', 'tcp'].indexOf(o.kind) < 0) throw badRequest('Kind must be http or tcp');
  if (o.kind === 'http' && !/^http:\/\/[^\s]+$/i.test(o.endpoint)) throw badRequest('HTTP endpoint must start with http:// (LAN)');
  if (o.kind === 'tcp' && !/^[A-Za-z0-9.-]+:\d{1,5}$/.test(o.endpoint)) throw badRequest('TCP endpoint must be host:port');
  return o;
}

r.post('/integrations', P('integrations.manage'), wrap(async (req, res) => {
  const o = integrationFields(req.body || {});
  try { await db.query('INSERT INTO integrations (code, name, kind, endpoint, description, is_enabled) VALUES (?, ?, ?, ?, ?, ?)', [o.code, o.name, o.kind, o.endpoint, o.description, o.is_enabled]); }
  catch (e) { if (e.code === 'ER_DUP_ENTRY') throw conflict('Integration ' + o.code + ' already exists'); throw e; }
  await audit.change(req, 'integration.create', { resourceType: 'integration', resourceId: o.code });
  res.status(201).json({ ok: true });
}));

r.put('/integrations/:id(\\d+)', P('integrations.manage'), wrap(async (req, res) => {
  const i = await db.one('SELECT * FROM integrations WHERE id = ?', [req.params.id]);
  if (!i) throw notFound('Integration');
  const o = integrationFields(Object.assign({}, req.body, { code: i.code }));
  await db.query('UPDATE integrations SET name = ?, kind = ?, endpoint = ?, description = ?, is_enabled = ? WHERE id = ?', [o.name, o.kind, o.endpoint, o.description, o.is_enabled, i.id]);
  await audit.change(req, 'integration.update', { resourceType: 'integration', resourceId: i.code });
  res.json({ ok: true });
}));

r.delete('/integrations/:id(\\d+)', P('integrations.manage'), wrap(async (req, res) => {
  const d = await db.query('DELETE FROM integrations WHERE id = ?', [req.params.id]);
  if (!d.affectedRows) throw notFound('Integration');
  await audit.change(req, 'integration.delete', { resourceType: 'integration', resourceId: req.params.id });
  res.json({ ok: true });
}));

function probe(kind, endpoint) {
  const t = Date.now();
  return new Promise((resolve) => {
    if (kind === 'tcp') {
      const [host, port] = endpoint.split(':');
      const s = net.createConnection({ host, port: Number(port) });
      const timer = setTimeout(() => { s.destroy(); resolve({ ok: false, error: 'Timed out' }); }, 5000);
      s.once('connect', () => { clearTimeout(timer); s.destroy(); resolve({ ok: true, latencyMs: Date.now() - t }); });
      s.once('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: e.message }); });
    } else {
      const req = http.get(endpoint, { timeout: 5000 }, (resp) => { resp.resume(); resolve({ ok: resp.statusCode < 500, latencyMs: Date.now() - t, error: resp.statusCode >= 500 ? 'HTTP ' + resp.statusCode : null }); });
      req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'Timed out' }); });
      req.on('error', (e) => resolve({ ok: false, error: e.message }));
    }
  });
}

r.post('/integrations/:id(\\d+)/test', P('devices.view'), wrap(async (req, res) => {
  const i = await db.one('SELECT * FROM integrations WHERE id = ?', [req.params.id]);
  if (!i) throw notFound('Integration');
  const p = await probe(i.kind, i.endpoint);
  await db.query('UPDATE integrations SET status = ?, last_check_at = UTC_TIMESTAMP(3), last_error = ?, latency_ms = ? WHERE id = ?', [p.ok ? 'online' : 'offline', p.error || null, p.latencyMs || null, i.id]);
  res.json(presentIntegration(await db.one('SELECT * FROM integrations WHERE id = ?', [i.id])));
}));

module.exports = r;
// Shared with package setup (src/packages/setup.js), so packaged items pass the same checks.
module.exports.deviceFields = deviceFields;
module.exports.channelFields = channelFields;
