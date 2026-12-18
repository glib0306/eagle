'use strict';
// Siemens S7 client adapter (S7-300/400/1200/1500, no external dependencies): S7 communication over ISO-on-TCP
// (RFC 1006 TPKT + ISO 8073 COTP, port 102). Settings: host, port (102), config.rack (0) and config.slot (1 for
// S7-1200/1500, 2 for S7-300). On S7-1200/1500 the data blocks must allow PUT/GET access and be non-optimized.
// Channel address (STEP 7 style): DB1.DBX0.0, DB1.DBB1, DB1.DBW2, DB1.DBD4; M10.0, MB10, MW10, MD10; I0.0, IB0, IW0,
// ID0 (inputs, read-only); Q0.0, QB0, QW0, QD0 (outputs). D = 4 bytes (float, int32, uint32), W = 2, B = 1, X = bit.
const net = require('net');

const AREAS = { I: 0x81, E: 0x81, Q: 0x82, A: 0x82, M: 0x83, DB: 0x84 };

function parseAddress(addr) {
  const s = String(addr || '').trim().toUpperCase();
  let m = /^DB(\d{1,5})\.DB([XBWD])(\d{1,6})(?:\.([0-7]))?$/.exec(s);
  let area; let db = 0; let size; let byte; let bit = 0;
  if (m) { area = 'DB'; db = Number(m[1]); size = m[2]; byte = Number(m[3]); bit = m[4] === undefined ? -1 : Number(m[4]); }
  else {
    m = /^([IEQAM])([BWD]?)(\d{1,6})(?:\.([0-7]))?$/.exec(s);
    if (!m) throw new Error('Invalid S7 address "' + addr + '" (use DB1.DBD0, DB1.DBX0.0, MW10, M0.1, IW64, Q0.0 ...)');
    area = m[1]; size = m[2] || 'X'; byte = Number(m[3]); bit = m[4] === undefined ? -1 : Number(m[4]);
  }
  if (size === 'X' && bit < 0) throw new Error('S7 bit address needs the bit number, such as ' + (area === 'DB' ? 'DB1.DBX0.0' : area + '0.0'));
  if (size !== 'X' && bit >= 0) throw new Error('Only bit addresses (X) have a bit number: ' + addr);
  if (area === 'DB' && (db < 1 || db > 65535)) throw new Error('S7 data block number must be 1-65535');
  return { area, code: AREAS[area], db, size, byte, bit: Math.max(0, bit), bytes: { X: 1, B: 1, W: 2, D: 4 }[size], readOnly: area === 'I' || area === 'E' };
}

function tpkt(payload) { const h = Buffer.from([3, 0, 0, 0]); h.writeUInt16BE(payload.length + 4, 2); return Buffer.concat([h, payload]); }
const COTP_DT = Buffer.from([0x02, 0xf0, 0x80]);
function s7Job(seq, params, data) {
  const h = Buffer.alloc(10);
  h[0] = 0x32; h[1] = 0x01; h.writeUInt16BE(0, 2); h.writeUInt16BE(seq, 4); h.writeUInt16BE(params.length, 6); h.writeUInt16BE(data ? data.length : 0, 8);
  return tpkt(Buffer.concat([COTP_DT, h, params].concat(data ? [data] : [])));
}
function item(a, count) {
  const b = Buffer.alloc(12);
  b[0] = 0x12; b[1] = 0x0a; b[2] = 0x10; b[3] = a.size === 'X' ? 0x01 : 0x02; b.writeUInt16BE(count, 4); b.writeUInt16BE(a.db, 6); b[8] = a.code;
  const addr = a.byte * 8 + (a.size === 'X' ? a.bit : 0);
  b[9] = (addr >> 16) & 0xff; b[10] = (addr >> 8) & 0xff; b[11] = addr & 0xff;
  return b;
}
const RETURN = { 0x01: 'hardware fault', 0x03: 'access to the object not allowed (allow PUT/GET, non-optimized block)', 0x05: 'address out of range', 0x06: 'data type not supported', 0x07: 'data type inconsistent', 0x0a: 'object does not exist' };

class S7Adapter {
  constructor(device, opts) {
    this.device = device;
    const cfg = device.config || {};
    this.host = device.host; this.port = device.port || 102;
    this.rack = Number(cfg.rack) || 0; this.slot = cfg.slot === undefined || cfg.slot === '' ? 1 : Number(cfg.slot);
    this.timeoutMs = (opts && opts.timeoutMs) || 3000;
    this.socket = null; this.buffer = Buffer.alloc(0); this.seq = 0; this.current = null; this.queue = Promise.resolve();
    this.pduSize = 240;
  }
  isOpen() { return !!this.socket; }
  frame(buf) {
    // Complete TPKT frames: the COTP part (DT or CC) and the S7 part after it.
    const out = [];
    this.buffer = Buffer.concat([this.buffer, buf]);
    while (this.buffer.length >= 4) {
      const len = this.buffer.readUInt16BE(2);
      if (len < 7 || this.buffer[0] !== 3) { this.buffer = Buffer.alloc(0); break; }
      if (this.buffer.length < len) break;
      out.push(this.buffer.slice(4, len)); this.buffer = this.buffer.slice(len);
    }
    return out;
  }
  onData(d) {
    this.frame(d).forEach((f) => {
      const p = this.current; if (!p) return;
      this.current = null; clearTimeout(p.timer);
      p.resolve(f);
    });
  }
  exchange(bytes) {
    const job = this.queue.then(() => new Promise((resolve, reject) => {
      if (!this.socket) { reject(new Error('Not connected')); return; }
      const timer = setTimeout(() => { this.current = null; reject(new Error('S7 request timed out')); }, this.timeoutMs);
      this.current = { resolve, reject, timer };
      this.socket.write(bytes);
    }));
    this.queue = job.catch(() => {});
    return job;
  }
  fail(e) { const p = this.current; if (p) { this.current = null; clearTimeout(p.timer); p.reject(e); } }
  connect() {
    if (!this.host) return Promise.reject(new Error('Device has no host address'));
    return new Promise((resolve, reject) => {
      const s = net.createConnection({ host: this.host, port: this.port });
      const t = setTimeout(() => { s.destroy(); reject(new Error('Connection timed out')); }, this.timeoutMs);
      s.once('connect', () => { clearTimeout(t); s.setNoDelay(true); this.socket = s; resolve(); });
      s.once('error', (e) => { clearTimeout(t); reject(e); });
      s.on('data', (d) => this.onData(d));
      s.on('close', () => { this.socket = null; this.fail(new Error('Connection closed')); });
      s.on('error', () => { /* surfaced through the pending request / close */ });
    }).then(() => this.handshake());
  }
  async handshake() {
    // COTP connection request: TSAP of this client 0x0100, of the CPU 0x01 (rack * 32 + slot), TPDU size 1024.
    const cr = Buffer.from([0x11, 0xe0, 0, 0, 0, 1, 0, 0xc1, 2, 0x01, 0x00, 0xc2, 2, 0x01, (this.rack * 32 + this.slot) & 0xff, 0xc0, 1, 0x0a]);
    let cc;
    try { cc = await this.exchange(tpkt(cr)); } catch (e) {
      this.close();
      throw new Error(/closed/.test(e.message) ? 'The PLC closed the connection: no CPU answers at rack ' + this.rack + ', slot ' + this.slot : e.message);
    }
    if (cc[1] !== 0xd0) { this.close(); throw new Error('The PLC refused the ISO connection (check rack ' + this.rack + ' and slot ' + this.slot + ')'); }
    const params = Buffer.from([0xf0, 0, 0, 1, 0, 1, 0x03, 0xc0]);
    const r = this.answer(await this.exchange(s7Job(++this.seq & 0xffff, params)));
    this.pduSize = r.params.length >= 8 ? r.params.readUInt16BE(6) : 240;
  }
  // The S7 part of a reply: header checks, then { params, data }.
  answer(f) {
    if (f[0] !== 2 || f[1] !== 0xf0) throw new Error('Unexpected reply from the PLC');
    const s = f.slice(3);
    if (s[0] !== 0x32 || (s[1] !== 0x03 && s[1] !== 0x02)) throw new Error('Unexpected S7 reply');
    const pl = s.readUInt16BE(6); const dl = s.readUInt16BE(8);
    const head = s[1] === 0x03 ? 12 : 10;
    if (s[1] === 0x03 && (s[10] || s[11])) throw new Error('The PLC answered with error ' + s[10] + '/' + s[11]);
    return { params: s.slice(head, head + pl), data: s.slice(head + pl, head + pl + dl) };
  }
  async readRaw(ch) {
    const a = parseAddress(ch.address);
    const r = this.answer(await this.exchange(s7Job(++this.seq & 0xffff, Buffer.concat([Buffer.from([0x04, 1]), item(a, a.bytes)]))));
    const d = r.data;
    if (d[0] !== 0xff) throw new Error('S7 read ' + ch.address + ': ' + (RETURN[d[0]] || 'error ' + d[0]));
    const v = d.slice(4, 4 + a.bytes);
    if (a.size === 'X') return v[0] & 1;
    switch (ch.dataType) {
      case 'float': if (a.bytes !== 4) throw new Error('A float needs a D address (4 bytes)'); return v.readFloatBE(0);
      case 'int32': if (a.bytes !== 4) throw new Error('An int32 needs a D address (4 bytes)'); return v.readInt32BE(0);
      case 'uint32': if (a.bytes !== 4) throw new Error('A uint32 needs a D address (4 bytes)'); return v.readUInt32BE(0);
      case 'int16': return a.bytes === 1 ? v.readInt8(0) : v.readInt16BE(0);
      case 'bool': return v.readUIntBE(0, a.bytes) ? 1 : 0;
      default: return v.readUIntBE(0, a.bytes);
    }
  }
  async read(channels) {
    const out = [];
    for (const ch of channels) {
      try {
        const raw = await this.readRaw(ch);
        out.push({ channelId: ch.id, value: raw * ch.scale + ch.offset, quality: 'good' });
      } catch (e) {
        if (/Not connected|closed|timed out/i.test(e.message)) throw e;
        out.push({ channelId: ch.id, value: null, quality: 'bad', error: e.message });
      }
    }
    return out;
  }
  async write(ch, value) {
    const a = parseAddress(ch.address);
    if (a.readOnly) throw new Error('Address ' + ch.address + ' is an input: read-only');
    const raw = (value - ch.offset) / ch.scale;
    let data; let ts;
    if (a.size === 'X') { data = Buffer.from([raw ? 1 : 0]); ts = 0x03; }
    else {
      data = Buffer.alloc(a.bytes); ts = 0x04;
      if (a.bytes === 4) { if (ch.dataType === 'float') data.writeFloatBE(raw, 0); else if (ch.dataType === 'int32') data.writeInt32BE(Math.round(raw), 0); else data.writeUInt32BE(Math.round(raw) >>> 0, 0); }
      else if (a.bytes === 2) { if (ch.dataType === 'int16') data.writeInt16BE(Math.round(raw), 0); else data.writeUInt16BE(Math.round(raw) & 0xffff, 0); }
      else data[0] = Math.round(raw) & 0xff;
    }
    const dh = Buffer.alloc(4); dh[0] = 0; dh[1] = ts; dh.writeUInt16BE(a.size === 'X' ? 1 : data.length * 8, 2);
    const r = this.answer(await this.exchange(s7Job(++this.seq & 0xffff, Buffer.concat([Buffer.from([0x05, 1]), item(a, a.bytes)]), Buffer.concat([dh, data]))));
    if (r.data[0] !== 0xff) throw new Error('S7 write ' + ch.address + ': ' + (RETURN[r.data[0]] || 'error ' + r.data[0]));
  }
  close() { if (this.socket) { this.socket.destroy(); this.socket = null; } }
}

module.exports = { S7Adapter, parseAddress, tpkt };
