'use strict';
// Modbus client adapters (no external dependencies), sharing one request / decode path:
//   ModbusTcpAdapter      Modbus TCP (MBAP header) to a PLC or gateway
//   ModbusRtuTcpAdapter   Modbus RTU frames (unit, PDU, CRC-16) through a serial-to-Ethernet gateway in transparent mode
//   ModbusRtuSerialAdapter (adapters/modbus-rtu.js) Modbus RTU on a local RS-232 / RS-485 port
// Channel address format: HR:<n> holding register, IR:<n> input register, CO:<n> coil, DI:<n> discrete input.
// 32-bit types (float, int32, uint32) use two registers, big-endian word order.
const net = require('net');

const FC = { readCoils: 1, readDiscrete: 2, readHolding: 3, readInput: 4, writeCoil: 5, writeRegister: 6, writeRegisters: 16 };

function parseAddress(addr) {
  const m = /^(HR|IR|CO|DI):(\d{1,5})$/i.exec(String(addr || '').trim());
  if (!m) throw new Error('Invalid Modbus address "' + addr + '" (use HR:n, IR:n, CO:n or DI:n)');
  const n = Number(m[2]);
  if (n > 65535) throw new Error('Modbus address out of range');
  return { area: m[1].toUpperCase(), offset: n };
}

function words(dataType) { return ['float', 'int32', 'uint32'].indexOf(dataType) >= 0 ? 2 : 1; }

// Modbus RTU CRC-16 (polynomial 0xA001, initial 0xFFFF), sent low byte first.
function crc16(buf) {
  let crc = 0xffff;
  for (let i = 0; i < buf.length; i++) { crc ^= buf[i]; for (let b = 0; b < 8; b++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1; }
  return crc;
}
function rtuFrame(unit, pdu) {
  const body = Buffer.concat([Buffer.from([unit]), pdu]);
  const crc = Buffer.alloc(2); crc.writeUInt16LE(crc16(body), 0);
  return Buffer.concat([body, crc]);
}
// Length of the RTU response starting at buf[0] (unit) once enough bytes are there to know it, else 0.
function rtuLength(buf) {
  if (buf.length < 3) return 0;
  const fc = buf[1];
  if (fc & 0x80) return 5;
  if (fc >= 1 && fc <= 4) return 3 + buf[2] + 2;
  if (fc === 5 || fc === 6 || fc === 15 || fc === 16) return 8;
  return -1;
}

// Shared Modbus master: subclasses provide open(), send(frame) and decode incoming bytes into complete responses.
class ModbusMaster {
  constructor(device, opts) {
    this.device = device;
    this.unit = device.unitId === null || device.unitId === undefined ? 1 : device.unitId;
    this.timeoutMs = (opts && opts.timeoutMs) || 3000;
    this.queue = Promise.resolve();
    this.current = null; // { resolve, reject, timer, tid }
    this.buffer = Buffer.alloc(0);
  }

  // Requests are serialised: many simple devices (and every RS-485 line) handle one transaction at a time.
  request(pdu) {
    const job = this.queue.then(() => new Promise((resolve, reject) => {
      if (!this.isOpen()) { reject(new Error('Not connected')); return; }
      const timer = setTimeout(() => { this.current = null; this.buffer = Buffer.alloc(0); reject(new Error('Modbus request timed out')); }, this.timeoutMs);
      this.current = { resolve, reject, timer };
      this.buffer = Buffer.alloc(0);
      this.sendPdu(pdu);
    }));
    this.queue = job.catch(() => {});
    return job;
  }

  answer(pdu) {
    const p = this.current;
    if (!p) return;
    this.current = null;
    clearTimeout(p.timer);
    if (pdu[0] & 0x80) p.reject(new Error('Modbus exception ' + pdu[1] + ' for function ' + (pdu[0] & 0x7f)));
    else p.resolve(pdu);
  }
  fail(e) { const p = this.current; if (p) { this.current = null; clearTimeout(p.timer); p.reject(e); } }

  async readRaw(ch) {
    const a = parseAddress(ch.address);
    if (a.area === 'CO' || a.area === 'DI') {
      const pdu = Buffer.alloc(5); pdu[0] = a.area === 'CO' ? FC.readCoils : FC.readDiscrete; pdu.writeUInt16BE(a.offset, 1); pdu.writeUInt16BE(1, 3);
      const res = await this.request(pdu);
      return res[2] & 1;
    }
    const n = words(ch.dataType);
    const pdu = Buffer.alloc(5); pdu[0] = a.area === 'HR' ? FC.readHolding : FC.readInput; pdu.writeUInt16BE(a.offset, 1); pdu.writeUInt16BE(n, 3);
    const res = await this.request(pdu);
    const data = res.slice(2, 2 + n * 2);
    switch (ch.dataType) {
      case 'int16': return data.readInt16BE(0);
      case 'uint16': case 'bool': return data.readUInt16BE(0);
      case 'int32': return data.readInt32BE(0);
      case 'uint32': return data.readUInt32BE(0);
      case 'float': return data.readFloatBE(0);
      default: return data.readUInt16BE(0);
    }
  }

  async read(channels) {
    const out = [];
    for (const ch of channels) {
      try {
        const raw = await this.readRaw(ch);
        out.push({ channelId: ch.id, value: raw * ch.scale + ch.offset, quality: 'good' });
      } catch (e) {
        if (/Not connected|closed|timed out|port/i.test(e.message)) throw e;
        out.push({ channelId: ch.id, value: null, quality: 'bad', error: e.message });
      }
    }
    return out;
  }

  async write(ch, value) {
    const a = parseAddress(ch.address);
    if (a.area === 'IR' || a.area === 'DI') throw new Error('Address ' + ch.address + ' is read-only');
    const raw = (value - ch.offset) / ch.scale;
    if (a.area === 'CO') {
      const pdu = Buffer.alloc(5); pdu[0] = FC.writeCoil; pdu.writeUInt16BE(a.offset, 1); pdu.writeUInt16BE(raw ? 0xff00 : 0x0000, 3);
      await this.request(pdu);
      return;
    }
    const n = words(ch.dataType);
    const data = Buffer.alloc(n * 2);
    switch (ch.dataType) {
      case 'int16': data.writeInt16BE(Math.round(raw), 0); break;
      case 'int32': data.writeInt32BE(Math.round(raw), 0); break;
      case 'uint32': data.writeUInt32BE(Math.round(raw), 0); break;
      case 'float': data.writeFloatBE(raw, 0); break;
      default: data.writeUInt16BE(Math.round(raw) & 0xffff, 0);
    }
    if (n === 1) {
      const pdu = Buffer.alloc(5); pdu[0] = FC.writeRegister; pdu.writeUInt16BE(a.offset, 1); data.copy(pdu, 3);
      await this.request(pdu);
    } else {
      const pdu = Buffer.alloc(6 + data.length); pdu[0] = FC.writeRegisters; pdu.writeUInt16BE(a.offset, 1); pdu.writeUInt16BE(n, 3); pdu[5] = data.length; data.copy(pdu, 6);
      await this.request(pdu);
    }
  }

  // RTU decoding, shared by the gateway and serial transports: frames for another unit and frames with a bad CRC
  // are dropped (the request then times out, as on a real RS-485 line).
  onRtuData(d) {
    this.buffer = Buffer.concat([this.buffer, d]);
    for (;;) {
      const len = rtuLength(this.buffer);
      if (len === 0 || this.buffer.length < len) return;
      if (len < 0) { this.buffer = Buffer.alloc(0); return; }
      const frame = this.buffer.slice(0, len); this.buffer = this.buffer.slice(len);
      if (frame.readUInt16LE(len - 2) !== crc16(frame.slice(0, len - 2))) continue;
      if (frame[0] !== this.unit) continue;
      this.answer(frame.slice(1, len - 2));
    }
  }
}

// TCP socket transport used by Modbus TCP and by RTU through a gateway.
class TcpTransport extends ModbusMaster {
  constructor(device, opts) {
    super(device, opts);
    this.host = device.host;
    this.port = device.port || 502;
    this.socket = null;
  }
  isOpen() { return !!this.socket; }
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
    });
  }
  close() { if (this.socket) { this.socket.destroy(); this.socket = null; } }
}

class ModbusTcpAdapter extends TcpTransport {
  constructor(device, opts) { super(device, opts); this.tid = 0; }
  sendPdu(pdu) {
    this.tid = (this.tid + 1) & 0xffff;
    const head = Buffer.alloc(7);
    head.writeUInt16BE(this.tid, 0); head.writeUInt16BE(0, 2); head.writeUInt16BE(pdu.length + 1, 4); head.writeUInt8(this.unit, 6);
    this.socket.write(Buffer.concat([head, pdu]));
  }
  onData(d) {
    this.buffer = Buffer.concat([this.buffer, d]);
    while (this.buffer.length >= 7) {
      const len = this.buffer.readUInt16BE(4);
      if (this.buffer.length < 6 + len) return;
      const frame = this.buffer.slice(0, 6 + len);
      this.buffer = this.buffer.slice(6 + len);
      if (frame.readUInt16BE(0) !== this.tid) continue; // a late answer to a request that already timed out
      this.answer(frame.slice(7));
    }
  }
}

class ModbusRtuTcpAdapter extends TcpTransport {
  sendPdu(pdu) { this.socket.write(rtuFrame(this.unit, pdu)); }
  onData(d) { this.onRtuData(d); }
}

module.exports = { ModbusMaster, ModbusTcpAdapter, ModbusRtuTcpAdapter, parseAddress, crc16, rtuFrame, rtuLength };
