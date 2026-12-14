'use strict';
// Minimal MQTT 3.1.1 broker for testing the MQTT adapter offline: CONNECT (optional user / password), SUBSCRIBE with
// + and # wildcards, PUBLISH at QoS 0 and 1 (delivered at QoS 0), retained messages, PINGREQ, DISCONNECT.
// Usage: node tools/mqtt-broker.js [port=1883] [user:password]
// With "--device", it also plays a device: it publishes farm/sim/temp (JSON {"t": ...}) and farm/sim/hum every
// second and answers commands on farm/sim/fan/set by publishing the new state on farm/sim/fan (retained).
const net = require('net');

const port = Number(process.argv[2]) || 1883;
const auth = process.argv[3] && process.argv[3].indexOf(':') > 0 && process.argv[3][0] !== '-' ? process.argv[3] : null;
const device = process.argv.indexOf('--device') > 0;
const clients = new Set();
const retained = new Map();

function str(s) { const b = Buffer.from(String(s), 'utf8'); const l = Buffer.alloc(2); l.writeUInt16BE(b.length, 0); return Buffer.concat([l, b]); }
function remLen(n) { const out = []; do { let d = n % 128; n = Math.floor(n / 128); if (n > 0) d |= 0x80; out.push(d); } while (n > 0); return Buffer.from(out); }
function packet(first, body) { return Buffer.concat([Buffer.from([first]), remLen(body.length), body]); }
function matches(filter, topic) {
  const f = filter.split('/'); const t = topic.split('/');
  for (let i = 0; i < f.length; i++) {
    if (f[i] === '#') return true;
    if (i >= t.length || (f[i] !== '+' && f[i] !== t[i])) return false;
  }
  return f.length === t.length;
}
function publish(topic, payload, retain) {
  if (retain) { if (payload.length) retained.set(topic, payload); else retained.delete(topic); }
  const p = packet(0x30, Buffer.concat([str(topic), payload]));
  clients.forEach((c) => { if (c.ok && c.subs.some((f) => matches(f, topic))) c.sock.write(p); });
  if (device && topic === 'farm/sim/fan/set') { const v = Number(String(payload)); if (isFinite(v)) setTimeout(() => publish('farm/sim/fan', Buffer.from(String(v)), true), 50); }
}

function readStr(b, off) { const l = b.readUInt16BE(off); return [b.slice(off + 2, off + 2 + l).toString('utf8'), off + 2 + l]; }

const server = net.createServer((sock) => {
  const c = { sock, ok: false, subs: [], buf: Buffer.alloc(0) };
  clients.add(c);
  sock.on('data', (d) => {
    c.buf = Buffer.concat([c.buf, d]);
    for (;;) {
      if (c.buf.length < 2) return;
      let len = 0; let mul = 1; let i = 1; let b;
      do { if (i >= c.buf.length) return; b = c.buf[i++]; len += (b & 127) * mul; mul *= 128; } while (b & 128);
      if (c.buf.length < i + len) return;
      const first = c.buf[0]; const body = c.buf.slice(i, i + len); c.buf = c.buf.slice(i + len);
      const type = first >> 4;
      if (type === 1) {
        let [proto, off] = readStr(body, 0);
        const level = body[off]; const flags = body[off + 1]; off += 4;
        let id; [id, off] = readStr(body, off);
        let user = null; let pass = null;
        if (flags & 0x80) [user, off] = readStr(body, off);
        if (flags & 0x40) [pass, off] = readStr(body, off);
        let code = 0;
        if (proto !== 'MQTT' || level !== 4) code = 1;
        else if (auth && auth !== user + ':' + pass) code = 4;
        sock.write(packet(0x20, Buffer.from([0, code])));
        if (code) { sock.end(); return; }
        c.ok = true; c.id = id;
      } else if (!c.ok) { sock.destroy(); return; } else if (type === 8) {
        const pid = body.readUInt16BE(0); let off = 2; const codes = [];
        while (off < body.length) { let f; [f, off] = readStr(body, off); off++; c.subs.push(f); codes.push(0); }
        const h = Buffer.alloc(2); h.writeUInt16BE(pid, 0);
        sock.write(packet(0x90, Buffer.concat([h, Buffer.from(codes)])));
        retained.forEach((p, t) => { if (c.subs.some((f) => matches(f, t))) sock.write(packet(0x31, Buffer.concat([str(t), p]))); });
      } else if (type === 3) {
        const qos = (first >> 1) & 3; let [topic, off] = readStr(body, 0);
        if (qos) { const h = body.slice(off, off + 2); off += 2; sock.write(packet(0x40, h)); }
        publish(topic, body.slice(off), !!(first & 1));
      } else if (type === 12) sock.write(Buffer.from([0xd0, 0]));
      else if (type === 14) sock.end();
    }
  });
  sock.on('close', () => clients.delete(c));
  sock.on('error', () => clients.delete(c));
});

if (device) {
  publish('farm/sim/fan', Buffer.from('0'), true);
  setInterval(() => {
    publish('farm/sim/temp', Buffer.from(JSON.stringify({ t: Math.round((22 + 3 * Math.sin(Date.now() / 20000)) * 10) / 10, unit: 'C' })), false);
    publish('farm/sim/hum', Buffer.from(String(Math.round(60 + 10 * Math.sin(Date.now() / 30000)))), false);
  }, 1000);
}
server.listen(port, '127.0.0.1', () => { console.log('MQTT broker listening on 127.0.0.1:' + port + (device ? ' (with a simulated device)' : '')); if (process.send) process.send('ready'); });
