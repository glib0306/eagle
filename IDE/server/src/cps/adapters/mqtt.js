'use strict';
// MQTT 3.1.1 client adapter (no external dependencies): subscribes to the channels' state topics and keeps the
// latest value of each; outputs are written by publishing to a command topic and verified when the device reports
// the new state. Device: host, port (1883); config { clientId, username, password, keepAliveSec, qos (0|1), staleSec }.
// Channel address:  state/topic             the payload is a number ("21.5", "1", "true", "on")
//                   state/topic#a.b         the payload is JSON; take the value at a.b
//                   state/topic > cmd/topic  outputs: publish commands there (default: <state topic>/set)
// Commands are published as the plain number, or as JSON {"<last key>": value} when the address has a JSON key.
const net = require('net');

const T = { CONNECT: 1, CONNACK: 2, PUBLISH: 3, PUBACK: 4, SUBSCRIBE: 8, SUBACK: 9, PINGREQ: 12, PINGRESP: 13, DISCONNECT: 14 };
const CONNACK_TEXT = ['accepted', 'unacceptable protocol version', 'client identifier rejected', 'server unavailable', 'bad user name or password', 'not authorised'];

function str(s) { const b = Buffer.from(String(s), 'utf8'); const l = Buffer.alloc(2); l.writeUInt16BE(b.length, 0); return Buffer.concat([l, b]); }
function remLen(n) { const out = []; do { let d = n % 128; n = Math.floor(n / 128); if (n > 0) d |= 0x80; out.push(d); } while (n > 0); return Buffer.from(out); }
function packet(first, body) { return Buffer.concat([Buffer.from([first]), remLen(body.length), body]); }

function parseAddress(addr) {
  const [state, cmd] = String(addr || '').split('>').map((x) => x.trim());
  const m = /^([^#\s+]+)(?:#([A-Za-z0-9_.[\]-]+))?$/.exec(state || '');
  if (!m || /[+#]/.test(m[1])) throw new Error('MQTT address must be a topic, optionally #json.key and > command/topic (no wildcards)');
  if (cmd !== undefined && (!cmd || /[\s+#]/.test(cmd))) throw new Error('MQTT command topic is invalid');
  return { topic: m[1], key: m[2] || null, command: cmd || m[1] + '/set' };
}

function valueOf(payload, key) {
  const text = payload.toString('utf8').trim();
  let v;
  if (key) {
    let o; try { o = JSON.parse(text); } catch (e) { throw new Error('payload is not JSON'); }
    v = key.replace(/\[(\d+)\]/g, '.$1').split('.').reduce((x, k) => (x === null || x === undefined ? undefined : x[k]), o);
  } else v = text;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string') { const s = v.trim().toLowerCase(); if (s === 'true' || s === 'on') return 1; if (s === 'false' || s === 'off') return 0; v = s === '' ? NaN : Number(s); }
  if (typeof v !== 'number' || !isFinite(v)) throw new Error('no number' + (key ? ' at ' + key : '') + ' in the payload');
  return v;
}

class MqttAdapter {
  constructor(device, opts) {
    this.device = device; this.cfg = device.config || {};
    this.host = device.host; this.port = device.port || 1883;
    this.timeoutMs = (opts && opts.timeoutMs) || 3000;
    this.socket = null; this.buf = Buffer.alloc(0); this.pid = 0;
    this.values = new Map(); // topic -> { payload, at }
    this.topics = new Set(); this.waiters = []; this.pending = new Map(); this.ping = null; this.lastIn = 0;
  }

  connect() {
    if (!this.host) return Promise.reject(new Error('MQTT device needs the broker host'));
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (e) => { if (settled) return; settled = true; clearTimeout(t); if (e) { if (this.socket) this.socket.destroy(); this.socket = null; reject(e); } else resolve(); };
      const s = net.createConnection({ host: this.host, port: this.port });
      const t = setTimeout(() => done(new Error('MQTT broker did not answer')), this.timeoutMs);
      this.onConnack = (code) => { if (code === 0) { this.startPing(); done(); } else done(new Error('MQTT connection refused: ' + (CONNACK_TEXT[code] || 'code ' + code))); };
      s.once('connect', () => {
        this.socket = s; s.setNoDelay(true);
        const keep = Math.min(Math.max(Number(this.cfg.keepAliveSec) || 30, 5), 600);
        let flags = 0x02; const pay = [str(this.cfg.clientId || 'eagle-' + (this.device.code || this.device.id) + '-' + process.pid)];
        if (this.cfg.username) { flags |= 0x80; pay.push(str(this.cfg.username)); }
        if (this.cfg.username && this.cfg.password) { flags |= 0x40; pay.push(str(this.cfg.password)); }
        const k = Buffer.alloc(2); k.writeUInt16BE(keep, 0);
        s.write(packet(T.CONNECT << 4, Buffer.concat([str('MQTT'), Buffer.from([4, flags]), k].concat(pay))));
      });
      s.on('data', (d) => { this.lastIn = Date.now(); this.onData(d); });
      s.on('error', (e) => done(e));
      s.on('close', () => {
        this.socket = null; clearInterval(this.ping);
        this.pending.forEach((p) => p.reject(new Error('Connection closed'))); this.pending.clear();
        done(new Error('Connection closed'));
      });
    });
  }

  startPing() {
    const keep = Math.min(Math.max(Number(this.cfg.keepAliveSec) || 30, 5), 600);
    this.ping = setInterval(() => { if (this.socket) this.socket.write(Buffer.from([T.PINGREQ << 4, 0])); }, keep * 500);
  }

  onData(d) {
    this.buf = Buffer.concat([this.buf, d]);
    for (;;) {
      if (this.buf.length < 2) return;
      let len = 0; let mul = 1; let i = 1; let b;
      do { if (i >= this.buf.length) return; b = this.buf[i++]; len += (b & 127) * mul; mul *= 128; } while (b & 128);
      if (this.buf.length < i + len) return;
      const first = this.buf[0]; const body = this.buf.slice(i, i + len);
      this.buf = this.buf.slice(i + len);
      this.handle(first >> 4, first & 15, body);
    }
  }

  handle(type, flags, body) {
    if (type === T.CONNACK) { if (this.onConnack) this.onConnack(body[1]); return; }
    if (type === T.SUBACK || type === T.PUBACK) {
      const id = body.readUInt16BE(0); const p = this.pending.get(id);
      if (p) { this.pending.delete(id); clearTimeout(p.timer); if (type === T.SUBACK && body.slice(2).some((c) => c === 0x80)) p.reject(new Error('Subscription refused by the broker')); else p.resolve(); }
      return;
    }
    if (type === T.PUBLISH) {
      const tl = body.readUInt16BE(0); const topic = body.slice(2, 2 + tl).toString('utf8');
      const qos = (flags >> 1) & 3; let off = 2 + tl;
      if (qos > 0) { const id = body.readUInt16BE(off); off += 2; const a = Buffer.alloc(2); a.writeUInt16BE(id, 0); if (this.socket) this.socket.write(packet(T.PUBACK << 4, a)); }
      this.values.set(topic, { payload: body.slice(off), at: Date.now() });
      this.waiters = this.waiters.filter((w) => !w(topic));
    }
  }

  nextId() { this.pid = (this.pid % 65535) + 1; return this.pid; }
  acked(id) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('MQTT broker did not acknowledge')); }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
    });
  }

  async subscribe(topics) {
    const fresh = topics.filter((t) => !this.topics.has(t));
    if (!fresh.length) return;
    const qos = Number(this.cfg.qos) === 1 ? 1 : 0;
    const id = this.nextId(); const h = Buffer.alloc(2); h.writeUInt16BE(id, 0);
    const wait = this.acked(id);
    this.socket.write(packet((T.SUBSCRIBE << 4) | 2, Buffer.concat([h].concat(fresh.map((t) => Buffer.concat([str(t), Buffer.from([qos])]))))));
    await wait;
    fresh.forEach((t) => this.topics.add(t));
  }

  async read(channels) {
    if (!this.socket) throw new Error('Not connected');
    const parsed = channels.map((ch) => { try { return parseAddress(ch.address); } catch (e) { return e; } });
    await this.subscribe(Array.from(new Set(parsed.filter((p) => !(p instanceof Error)).map((p) => p.topic))));
    const staleMs = (Number(this.cfg.staleSec) || 300) * 1000;
    return channels.map((ch, i) => {
      const a = parsed[i];
      if (a instanceof Error) return { channelId: ch.id, value: null, quality: 'bad', error: a.message };
      const m = this.values.get(a.topic);
      if (!m) return { channelId: ch.id, value: null, quality: 'bad', error: 'No message on ' + a.topic + ' yet' };
      let v; try { v = valueOf(m.payload, a.key); } catch (e) { return { channelId: ch.id, value: null, quality: 'bad', error: a.topic + ': ' + e.message }; }
      const value = v * ch.scale + ch.offset;
      if (Date.now() - m.at > staleMs) return { channelId: ch.id, value, quality: 'uncertain', error: 'No message on ' + a.topic + ' for ' + Math.round((Date.now() - m.at) / 1000) + ' s' };
      return { channelId: ch.id, value, quality: 'good' };
    });
  }

  async write(ch, value) {
    if (!this.socket) throw new Error('Not connected');
    const a = parseAddress(ch.address);
    await this.subscribe([a.topic]);
    const raw = (value - ch.offset) / ch.scale;
    const payload = a.key ? JSON.stringify({ [a.key.split('.').pop()]: raw }) : String(raw);
    const qos = Number(this.cfg.qos) === 1 ? 1 : 0;
    const parts = [str(a.command)]; let id = 0;
    if (qos) { id = this.nextId(); const h = Buffer.alloc(2); h.writeUInt16BE(id, 0); parts.push(h); }
    parts.push(Buffer.from(payload, 'utf8'));
    const since = Date.now();
    const confirmed = new Promise((resolve) => {
      const t = setTimeout(resolve, this.timeoutMs);
      this.waiters.push((topic) => {
        if (topic !== a.topic) return false;
        try { if (Math.abs(valueOf(this.values.get(topic).payload, a.key) - raw) < 1e-6 && this.values.get(topic).at >= since) { clearTimeout(t); resolve(); return true; } } catch (e) { /* not this one */ }
        return false;
      });
    });
    const ack = qos ? this.acked(id) : null;
    this.socket.write(packet((T.PUBLISH << 4) | (qos << 1), Buffer.concat(parts)));
    if (ack) await ack;
    await confirmed; // the worker then reads the channel back: verified only if the device reported the new state
  }

  close() {
    clearInterval(this.ping);
    if (this.socket) { try { this.socket.end(Buffer.from([T.DISCONNECT << 4, 0])); } catch (e) { /* closed */ } this.socket.destroy(); this.socket = null; }
  }
}

module.exports = { MqttAdapter, parseAddress, valueOf };
