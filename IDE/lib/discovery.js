'use strict';
// Finds Eagle Engine servers on the local network (their side: server/src/core/discovery.js). One UDP request to
// every local IPv4 network's broadcast address and to this computer; the servers that allow this computer answer
// with their name, server id, version and ports. Nothing leaves the local networks.
const dgram = require('dgram');
const os = require('os');
const crypto = require('crypto');

function broadcastAddresses() {
  const out = ['255.255.255.255', '127.0.0.1'];
  const ifs = os.networkInterfaces();
  Object.keys(ifs).forEach((k) => (ifs[k] || []).forEach((a) => {
    if (a.family !== 'IPv4' && a.family !== 4) return;
    if (a.internal) return;
    const ip = a.address.split('.').map(Number);
    const mask = a.netmask.split('.').map(Number);
    const b = ip.map((x, i) => (x & mask[i]) | (~mask[i] & 255)).join('.');
    if (out.indexOf(b) < 0) out.push(b);
  }));
  return out;
}

// [{ name, serverId, host, address, version, apiPort, consolePort, httpsPort }], sorted by name.
function find(opts) {
  const o = Object.assign({ port: 46109, timeoutMs: 1500, targets: null }, opts || {});
  const nonce = crypto.randomBytes(8).toString('hex');
  const found = new Map();
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    const done = () => { try { sock.close(); } catch (e) { /* closed */ } resolve(Array.from(found.values()).sort((a, b) => String(a.name).localeCompare(String(b.name)))); };
    sock.on('error', done);
    sock.on('message', (buf, rinfo) => {
      let m;
      try { m = JSON.parse(buf.toString('utf8')); } catch (e) { return; }
      if (!m || m.t !== 'eagle-engine' || m.v !== 1 || m.nonce !== nonce) return;
      const s = (v, n) => String(v == null ? '' : v).slice(0, n);
      const port = (v) => (Number.isInteger(v) && v > 0 && v < 65536 ? v : null);
      const key = s(m.serverId, 64) + '@' + s(m.host, 128);
      // Answers from the same server over several networks: this computer's own address is preferred, then the first.
      const prev = found.get(key);
      if (prev && prev.address !== '127.0.0.1' && rinfo.address !== '127.0.0.1') return;
      if (prev && prev.address === '127.0.0.1') return;
      found.set(key, { name: s(m.name, 128), serverId: s(m.serverId, 64), host: s(m.host, 128), address: rinfo.address, version: s(m.version, 32), apiPort: port(m.apiPort), consolePort: port(m.consolePort), httpsPort: port(m.httpsPort) });
    });
    sock.bind(0, () => {
      sock.setBroadcast(true);
      const msg = Buffer.from(JSON.stringify({ t: 'eagle-discover', v: 1, nonce }));
      (o.targets || broadcastAddresses()).forEach((addr) => sock.send(msg, o.port, addr, () => undefined));
      setTimeout(done, o.timeoutMs);
    });
  });
}

module.exports = { find, broadcastAddresses };
