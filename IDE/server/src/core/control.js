'use strict';
// Local control channel of the Eagle Engine supervisor: a named pipe (Windows) or a Unix socket that only
// processes on this computer can open. Used by "eagle-engine --status/--stop/--restart" and the desktop shell
// to stop Eagle Engine and its MySQL cleanly (Windows console processes cannot be sent SIGINT from outside).
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const paths = require('./paths');

// One pipe per installation folder, so several Eagle Engine copies never control each other.
function pipeName(root) {
  const id = crypto.createHash('sha1').update(path.resolve(root || paths.ROOT).toLowerCase()).digest('hex').slice(0, 16);
  return process.platform === 'win32' ? '\\\\.\\pipe\\eagle-engine-' + id : path.join(require('os').tmpdir(), 'eagle-engine-' + id + '.sock');
}

// Sends one command; resolves with the reply object, or null when no supervisor is listening.
function request(cmd, opts) {
  const o = opts || {};
  return new Promise((resolve) => {
    let buf = '';
    let done = false;
    const finish = (v) => { if (!done) { done = true; clearTimeout(timer); sock.destroy(); resolve(v); } };
    const sock = net.connect(pipeName(o.root));
    const timer = setTimeout(() => finish(null), o.timeoutMs || 5000);
    sock.on('connect', () => sock.write(JSON.stringify({ cmd }) + '\n'));
    sock.on('data', (d) => {
      buf += d;
      const i = buf.indexOf('\n');
      if (i >= 0) { try { finish(JSON.parse(buf.slice(0, i))); } catch (e) { finish(null); } }
    });
    sock.on('error', () => finish(null));
    sock.on('close', () => finish(null));
  });
}

// Starts the control server. handler(cmd) returns (a promise of) the reply object.
function listen(handler) {
  return new Promise((resolve, reject) => {
    const server = net.createServer((sock) => {
      let buf = '';
      sock.setEncoding('utf8');
      sock.on('data', (d) => {
        buf += d;
        if (buf.length > 4096) return sock.destroy();
        const i = buf.indexOf('\n');
        if (i < 0) return undefined;
        let msg;
        try { msg = JSON.parse(buf.slice(0, i)); } catch (e) { return sock.end(JSON.stringify({ ok: false, error: 'Bad request' }) + '\n'); }
        return Promise.resolve().then(() => handler(String(msg.cmd || '')))
          .then((r) => sock.end(JSON.stringify(r) + '\n'), (e) => sock.end(JSON.stringify({ ok: false, error: e.message }) + '\n'));
      });
      sock.on('error', () => {});
    });
    server.once('error', reject);
    server.listen(pipeName(), () => resolve(server));
  });
}

module.exports = { pipeName, request, listen };
