'use strict';
// Minimal Modbus slave for testing the Modbus adapters without hardware.
// Usage: node tools/modbus-sim.js [port=1502] [tcp|rtu] [unit=1]
// tcp: Modbus TCP (MBAP). rtu: Modbus RTU frames with CRC over TCP, as behind a serial device server; like a slave on
// an RS-485 line it answers only its own unit and ignores frames with a bad CRC.
// Holding registers 0-99 and coils 0-99 are writable. Input registers: IR:0 = slowly varying
// temperature x10 (int16), IR:1 = counter. Supports FC 1, 2, 3, 4, 5, 6, 16.
const net = require('net');

const port = Number(process.argv[2]) || 1502;
const mode = process.argv[3] === 'rtu' ? 'rtu' : 'tcp';
const unit = Number(process.argv[4]) || 1;
function crc16(buf) { let crc = 0xffff; for (let i = 0; i < buf.length; i++) { crc ^= buf[i]; for (let b = 0; b < 8; b++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1; } return crc; }
// Length of an RTU request from its function code (0 = need more bytes).
function rtuRequestLength(buf) {
  if (buf.length < 2) return 0;
  const fc = buf[1];
  if (fc >= 1 && fc <= 6) return 8;
  if (fc === 15 || fc === 16) return buf.length < 7 ? 0 : 9 + buf[6];
  return -1;
}
const hr = new Uint16Array(100);
const coils = new Uint8Array(100);
let counter = 0;

function ir(i) {
  if (i === 0) return Math.round((25 + 5 * Math.sin(Date.now() / 10000)) * 10);
  if (i === 1) return (counter++) & 0xffff;
  return 0;
}

function exception(fc, code) { return Buffer.from([fc | 0x80, code]); }

function handle(pdu) {
  const fc = pdu[0];
  const addr = pdu.readUInt16BE(1);
  switch (fc) {
    case 1: case 2: {
      const qty = pdu.readUInt16BE(3);
      if (addr + qty > 100) return exception(fc, 2);
      const bytes = Math.ceil(qty / 8); const out = Buffer.alloc(2 + bytes); out[0] = fc; out[1] = bytes;
      for (let i = 0; i < qty; i++) if (coils[addr + i]) out[2 + (i >> 3)] |= 1 << (i & 7);
      return out;
    }
    case 3: case 4: {
      const qty = pdu.readUInt16BE(3);
      if (addr + qty > 100) return exception(fc, 2);
      const out = Buffer.alloc(2 + qty * 2); out[0] = fc; out[1] = qty * 2;
      for (let i = 0; i < qty; i++) out.writeUInt16BE(fc === 3 ? hr[addr + i] : ir(addr + i), 2 + i * 2);
      return out;
    }
    case 5: if (addr >= 100) return exception(fc, 2); coils[addr] = pdu.readUInt16BE(3) === 0xff00 ? 1 : 0; return pdu.slice(0, 5);
    case 6: if (addr >= 100) return exception(fc, 2); hr[addr] = pdu.readUInt16BE(3); return pdu.slice(0, 5);
    case 16: {
      const qty = pdu.readUInt16BE(3);
      if (addr + qty > 100) return exception(fc, 2);
      for (let i = 0; i < qty; i++) hr[addr + i] = pdu.readUInt16BE(6 + i * 2);
      return pdu.slice(0, 5);
    }
    default: return exception(fc, 1);
  }
}

const server = net.createServer((sock) => {
  let buf = Buffer.alloc(0);
  sock.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    if (mode === 'rtu') {
      for (;;) {
        const len = rtuRequestLength(buf);
        if (len < 0) { buf = Buffer.alloc(0); return; }
        if (len === 0 || buf.length < len) return;
        const frame = buf.slice(0, len); buf = buf.slice(len);
        if (frame.readUInt16LE(len - 2) !== crc16(frame.slice(0, len - 2)) || frame[0] !== unit) continue;
        const res = Buffer.concat([Buffer.from([unit]), handle(frame.slice(1, len - 2))]);
        const crc = Buffer.alloc(2); crc.writeUInt16LE(crc16(res), 0);
        sock.write(Buffer.concat([res, crc]));
      }
    }
    while (buf.length >= 7) {
      const len = buf.readUInt16BE(4);
      if (buf.length < 6 + len) return;
      const frame = buf.slice(0, 6 + len); buf = buf.slice(6 + len);
      const res = handle(frame.slice(7));
      const head = Buffer.alloc(7); frame.copy(head, 0, 0, 4); head.writeUInt16BE(res.length + 1, 4); head[6] = frame[6];
      sock.write(Buffer.concat([head, res]));
    }
  });
  sock.on('error', () => {});
});
server.listen(port, '127.0.0.1', () => { console.log('Modbus ' + mode.toUpperCase() + ' simulator (unit ' + unit + ') listening on 127.0.0.1:' + port); if (process.send) process.send('ready'); });
