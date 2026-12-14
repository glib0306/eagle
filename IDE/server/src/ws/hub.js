'use strict';
// WebSocket server: authenticated, permission-filtered live updates for the Eagle applications.
// Authentication: the console's session cookie, or ?token=<session token> for other clients.
const url = require('url');
const WebSocket = require('ws');
const bus = require('../core/bus');
const config = require('../core/config');
const netutil = require('../core/netutil');
const auth = require('../security/auth');
const license = require('../security/license');
const log = require('../core/logger').child('WebSocket');

const TOPICS = {
  execution: 'executions.view', executionProgress: 'executions.view', ecu: 'executions.view', event: 'executions.view',
  device: 'devices.view', channels: 'devices.view', deviceEvent: 'devices.view', command: 'devices.view', cpsAlarm: 'devices.view', cpsControl: 'devices.view',
  metrics: 'server.view', services: 'services.view', audit: 'audit.view', log: 'logs.view', notification: 'server.view', appconfig: 'appconfig.view'
};

let wss = null;
const clients = new Set();
const handlers = [];

function send(c, msg) {
  if (c.ws.readyState === WebSocket.OPEN) c.ws.send(msg);
}

function broadcast(topic, data, filter) {
  const perm = TOPICS[topic];
  const msg = JSON.stringify({ topic, data, ts: Date.now() });
  clients.forEach((c) => { if ((!perm || auth.can(c.user, perm)) && (!filter || filter(c))) send(c, msg); });
}

function notify(level, title, message) {
  if (!config.get().options.notifications) return;
  broadcast('notification', { level, title, message });
}

// A flapping alarm (value oscillating around a limit) must not flood every console: at most one
// notification per device, channel and event type per minute; repeats are counted into the next one.
const NOTIFY_WINDOW_MS = 60000;
const recent = new Map();
function notifyThrottled(key, level, title, message) {
  const now = Date.now();
  const r = recent.get(key);
  if (r && now - r.at < NOTIFY_WINDOW_MS) { r.suppressed++; return; }
  const extra = r && r.suppressed ? ' (' + r.suppressed + ' similar in the last minute)' : '';
  recent.set(key, { at: now, suppressed: 0 });
  if (recent.size > 5000) recent.forEach((v, k) => { if (now - v.at > NOTIFY_WINDOW_MS) recent.delete(k); });
  notify(level, title, message + extra);
}

function start(server) {
  wss = new WebSocket.Server({
    server,
    maxPayload: 64 * 1024,
    verifyClient: (info, cb) => {
      const req = info.req;
      const ip = req.socket.remoteAddress;
      const nets = config.get().network.allowedNetworks;
      if (!netutil.isLoopback(ip) && !nets.some((n) => netutil.ipInCidr(ip, n))) return cb(false, 403, 'Forbidden');
      if (!license.valid()) return cb(false, 403, 'Forbidden');
      const q = url.parse(req.url, true).query;
      const token = q.token || auth.parseCookies(req.headers.cookie)[auth.COOKIE];
      if (!token) return cb(false, 401, 'Unauthorized');
      auth.resolveSession(String(token)).then((s) => {
        if (!s) return cb(false, 401, 'Unauthorized');
        req.eagleSession = s; req.eagleToken = String(token);
        cb(true);
      }).catch(() => cb(false, 500, 'Error'));
    }
  });

  wss.on('connection', (ws, req) => {
    const c = { ws, user: req.eagleSession.user, token: req.eagleToken, alive: true, executions: new Set() };
    clients.add(c);
    ws.on('pong', () => { c.alive = true; });
    ws.on('message', (raw) => {
      let m; try { m = JSON.parse(raw); } catch (e) { return; }
      if (m && m.type === 'watchExecution' && Number(m.id)) c.executions.add(Number(m.id));
      if (m && m.type === 'unwatchExecution') c.executions.delete(Number(m.id));
    });
    ws.on('close', () => clients.delete(c));
    ws.on('error', () => clients.delete(c));
    send(c, JSON.stringify({ topic: 'hello', data: { user: c.user.username }, ts: Date.now() }));
  });

  // Heartbeat and session re-validation (deactivated users or expired sessions are disconnected).
  const timer = setInterval(() => {
    clients.forEach((c) => {
      if (!c.alive) { c.ws.terminate(); clients.delete(c); return; }
      c.alive = false;
      try { c.ws.ping(); } catch (e) { /* ignore */ }
      auth.resolveSession(c.token).then((s) => { if (!s) { c.ws.close(4001, 'Session expired'); clients.delete(c); } else c.user = s.user; }).catch(() => {});
    });
  }, 30000);
  wss.on('close', () => clearInterval(timer));

  const on = (topic, fn) => { bus.on(topic, fn); handlers.push([topic, fn]); };
  Object.keys(TOPICS).filter((t) => t !== 'notification' && t !== 'log').forEach((t) => on(t, (d) => broadcast(t, d)));
  // Per-user delivery (operators' tasks and messages): only the recipients' connections get it.
  on('inbox', (d) => broadcast(d.topic, d.data, (c) => c.user && d.userIds.indexOf(c.user.id) >= 0));
  on('executionLog', (d) => broadcast('executionLog', d, (c) => c.executions.has(d.executionId) && auth.can(c.user, 'executions.view')));
  on('log', (rec) => { if (rec.level !== 'trace' && rec.level !== 'debug') broadcast('log', rec); });
  on('execution', (e) => { if (e.status === 'failed') notify('error', 'Execution failed', e.targetCode + ' (#' + e.id + '): ' + (e.error || '')); });
  on('deviceEvent', (e) => {
    if (e.severity === 'info') return;
    notifyThrottled([e.deviceCode, e.channelCode || '', e.eventType, e.severity].join('|'), e.severity === 'error' ? 'error' : 'warning', 'Device ' + e.deviceCode, e.message);
  });
  log.info('WebSocket server ready');
  return wss;
}

function stop() {
  handlers.forEach(([t, fn]) => bus.removeListener(t, fn));
  handlers.length = 0;
  clients.forEach((c) => { try { c.ws.close(1001, 'Server shutting down'); } catch (e) { /* ignore */ } });
  clients.clear();
  if (wss) wss.close();
  wss = null;
}

module.exports = { start, stop, broadcast, count: () => clients.size };
