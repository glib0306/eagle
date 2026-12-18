'use strict';
// Local network discovery (config network.discovery): clients on the allowed networks find Eagle Engine without
// typing its address. A client sends a UDP datagram {t:'eagle-discover', v:1, nonce} to the discovery port
// (broadcast or unicast); Eagle Engine answers the sender with its name, server id, version and ports, never
// anything secret. Off by default: the administrator turns it on (Security › Policy › Network Access).
// Answers only addresses in the allowed networks, never when Eagle Engine listens on this computer only, and at
// most RATE answers a second.
const dgram = require('dgram');
const os = require('os');
const config = require('./config');
const netutil = require('./netutil');
const logger = require('./logger');

const log = logger.child('Discovery');
const RATE = 20;
let socket = null;
let running = null; // { port, address }
let version = '';
let burst = { at: 0, n: 0 };
let answered = 0;
let lastError = null;

function settings() { return Object.assign({ enabled: false, port: 46109 }, config.get().network.discovery || {}); }

function allowed(ip) {
  const nets = config.get().network.allowedNetworks || [];
  return nets.some((n) => netutil.ipInCidr(ip, n));
}

// The answer to a valid request, or null (bad request, sender not allowed, too many answers).
function answer(buf, ip, now) {
  if (buf.length > 512) return null;
  let m;
  try { m = JSON.parse(buf.toString('utf8')); } catch (e) { return null; }
  if (!m || m.t !== 'eagle-discover' || m.v !== 1) return null;
  if (!allowed(ip)) return null;
  const t = now || Date.now();
  if (t - burst.at >= 1000) burst = { at: t, n: 0 };
  if (++burst.n > RATE) return null;
  const c = config.get();
  const tls = c.network.tls || {};
  return {
    t: 'eagle-engine', v: 1, nonce: typeof m.nonce === 'string' ? m.nonce.slice(0, 64) : '',
    name: c.general.serverName, serverId: c.general.serverId, host: os.hostname(), version,
    apiPort: c.general.apiPort, consolePort: c.general.consolePort, httpsPort: tls.enabled ? tls.port : null
  };
}

function stop() {
  if (socket) { try { socket.close(); } catch (e) { /* closed already */ } }
  socket = null; running = null;
}

// Starts, stops or moves the responder to match the settings.
function apply() {
  const s = settings();
  const bind = config.get().network.bindAddress || '0.0.0.0';
  const want = s.enabled && !netutil.isLoopback(bind);
  if (!want) { if (socket) { stop(); log.info('Network discovery off'); } lastError = null; return Promise.resolve(false); }
  if (running && running.port === s.port && running.address === bind) return Promise.resolve(true);
  stop();
  return new Promise((resolve) => {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sock.on('message', (buf, rinfo) => {
      const a = answer(buf, rinfo.address);
      if (!a) return;
      answered++;
      sock.send(Buffer.from(JSON.stringify(a)), rinfo.port, rinfo.address, () => undefined);
    });
    sock.once('error', (e) => {
      lastError = e.message; log.warn('Network discovery could not start on UDP port ' + s.port + ': ' + e.message);
      try { sock.close(); } catch (x) { /* ignore */ }
      if (socket === sock) { socket = null; running = null; }
      resolve(false);
    });
    // Broadcasts reach only a socket bound to all addresses.
    sock.bind(s.port, bind === '0.0.0.0' ? undefined : bind, () => {
      socket = sock; running = { port: s.port, address: bind }; lastError = null;
      log.info('Network discovery answering on UDP port ' + s.port);
      resolve(true);
    });
  });
}

function start(serverVersion) {
  version = String(serverVersion || '');
  config.onChange((next, before) => {
    if (JSON.stringify(next.network.discovery) !== JSON.stringify(before.network.discovery) || next.network.bindAddress !== before.network.bindAddress) apply();
  });
  return apply();
}

function status() {
  const s = settings();
  return { enabled: s.enabled, port: s.port, listening: !!running, answered, error: lastError };
}

module.exports = { start, stop, apply, status, answer, settings };
