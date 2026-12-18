'use strict';
// Minimal Siemens S7 PLC for testing the S7 adapter without hardware: ISO-on-TCP (TPKT + COTP), S7 setup
// communication, read and write variable (one item per request, as the adapter sends them).
// Usage: node tools/s7-sim.js [port=1102] [slot=1]
// Memory: DB1 (64 bytes): DBD0 = temperature (float, slowly varying), DBW4 = setpoint (int16, 300), DBX6.0 = pump;
// M (64 bytes), Q (16 bytes) writable; I (16 bytes) read-only with I0.0 = 1. Other data blocks do not exist.
const net = require('net');

const port = Number(process.argv[2]) || 1102;
const slot = process.argv[3] === undefined ? 1 : Number(process.argv[3]);
const mem = { 0x84: Buffer.alloc(64), 0x83: Buffer.alloc(64), 0x82: Buffer.alloc(16), 0x81: Buffer.alloc(16) };
mem[0x84].writeFloatBE(21.5, 0); mem[0x84].writeInt16BE(300, 4); mem[0x81][0] = 1;
let tick = 0;
setInterval(() => { tick++; mem[0x84].writeFloatBE(21.5 + Math.sin(tick / 10), 0); }, 500).unref();

function tpkt(p) { const h = Buffer.from([3, 0, 0, 0]); h.writeUInt16BE(p.length + 4, 2); return Buffer.concat([h, p]); }
function ack(seq, params, data) {
  const h = Buffer.alloc(12); h[0] = 0x32; h[1] = 0x03; h.writeUInt16BE(seq, 4); h.writeUInt16BE(params.length, 6); h.writeUInt16BE(data.length, 8);
  return tpkt(Buffer.concat([Buffer.from([2, 0xf0, 0x80]), h, params, data]));
}

const server = net.createServer((sock) => {
  let buf = Buffer.alloc(0);
  sock.on('error', () => undefined);
  sock.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 4 && buf.length >= buf.readUInt16BE(2)) {
      const f = buf.slice(4, buf.readUInt16BE(2)); buf = buf.slice(buf.readUInt16BE(2));
      if (f[1] === 0xe0) { // connection request: answer only for this CPU's rack 0 / slot
        const i = f.indexOf(0xc2, 7);
        const tsap = i > 0 ? f[i + 3] : -1;
        if (tsap !== slot) { sock.destroy(); return; }
        sock.write(tpkt(Buffer.from([0x11, 0xd0, 0, 1, 0, 1, 0, 0xc0, 1, 0x0a, 0xc1, 2, 1, 0, 0xc2, 2, 1, tsap])));
        continue;
      }
      if (f[1] !== 0xf0) continue;
      const s = f.slice(3); const seq = s.readUInt16BE(4); const pl = s.readUInt16BE(6);
      const p = s.slice(10, 10 + pl); const data = s.slice(10 + pl);
      if (p[0] === 0xf0) { sock.write(ack(seq, Buffer.from([0xf0, 0, 0, 1, 0, 1, 0, 240]), Buffer.alloc(0))); continue; }
      const it = p.slice(2, 14);
      const count = it.readUInt16BE(4); const db = it.readUInt16BE(6); const area = it[8]; const addr = (it[9] << 16) | (it[10] << 8) | it[11];
      const bitMode = it[3] === 0x01; const byte = addr >> 3; const bit = addr & 7;
      const m = area === 0x84 ? (db === 1 ? mem[0x84] : null) : mem[area];
      const bad = !m ? 0x0a : byte + (bitMode ? 1 : count) > m.length ? 0x05 : 0;
      if (p[0] === 0x04) {
        if (bad) { sock.write(ack(seq, Buffer.from([0x04, 1]), Buffer.from([bad, 0, 0, 0]))); continue; }
        const v = bitMode ? Buffer.from([(m[byte] >> bit) & 1]) : m.slice(byte, byte + count);
        const h = Buffer.from([0xff, bitMode ? 0x03 : 0x04, 0, 0]); h.writeUInt16BE(bitMode ? 1 : count * 8, 2);
        sock.write(ack(seq, Buffer.from([0x04, 1]), Buffer.concat([h, v])));
      } else if (p[0] === 0x05) {
        let rc = bad || (area === 0x81 ? 0x03 : 0xff);
        if (rc === 0xff) {
          const v = data.slice(4);
          if (bitMode) m[byte] = v[0] & 1 ? m[byte] | (1 << bit) : m[byte] & ~(1 << bit);
          else v.copy(m, byte, 0, count);
        }
        sock.write(ack(seq, Buffer.from([0x05, 1]), Buffer.from([rc])));
      }
    }
  });
});
server.listen(port, '127.0.0.1', () => { console.log('S7 PLC simulator (rack 0, slot ' + slot + ') listening on 127.0.0.1:' + port); if (process.send) process.send('ready'); });
