'use strict';
// Read-only Modbus TCP probe for the Hardware Integration studio: checks that a PLC or I/O module answers and
// reads coils, discrete inputs, holding and input registers (function codes 1-4) while a channel map is designed.
// It deliberately has no write function codes: commands to equipment go only through Eagle Engine's verified
// command path (permission devices.command, limits, audit), never directly from a development tool.
const net = require('net');

const AREAS = { CO: 1, DI: 2, HR: 3, IR: 4 };

function parseAddress(addr) {
  const m = /^(HR|IR|CO|DI):(\d{1,5})$/i.exec(String(addr || '').trim());
  if (!m) throw new Error('Address must look like HR:0, IR:10, CO:3 or DI:7');
  const offset = Number(m[2]);
  if (offset > 65535) throw new Error('Modbus address out of range');
  return { area: m[1].toUpperCase(), fc: AREAS[m[1].toUpperCase()], offset };
}

function readRequest(tid, unit, fc, offset, count) {
  const b = Buffer.alloc(12);
  b.writeUInt16BE(tid, 0); b.writeUInt16BE(0, 2); b.writeUInt16BE(6, 4); b.writeUInt8(unit, 6);
  b.writeUInt8(fc, 7); b.writeUInt16BE(offset, 8); b.writeUInt16BE(count, 10);
  return b;
}

const EXCEPTIONS = { 1: 'illegal function', 2: 'illegal data address', 3: 'illegal data value', 4: 'server device failure', 6: 'server device busy', 10: 'gateway path unavailable', 11: 'gateway target did not respond' };

function parseResponse(buf, fc, count) {
  const rfc = buf.readUInt8(7);
  if (rfc === (fc | 0x80)) throw new Error('Device answered with exception ' + buf.readUInt8(8) + ' (' + (EXCEPTIONS[buf.readUInt8(8)] || 'unknown') + ')');
  if (rfc !== fc) throw new Error('Unexpected function code ' + rfc);
  const n = buf.readUInt8(8);
  const data = buf.slice(9, 9 + n);
  const values = [];
  if (fc === 1 || fc === 2) for (let i = 0; i < count; i++) values.push((data[i >> 3] >> (i & 7)) & 1);
  else for (let i = 0; i < count; i++) values.push(data.readUInt16BE(i * 2));
  return values;
}

// read({ host, port, unitId, address: 'HR:0', count, timeoutMs }) -> { values, ms }
async function read(opts) {
  const { fc, offset, area } = parseAddress(opts.address);
  const count = Math.max(1, Math.min(Number(opts.count) || 1, fc <= 2 ? 2000 : 125));
  const unit = opts.unitId === undefined || opts.unitId === null || opts.unitId === '' ? 1 : Number(opts.unitId);
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: opts.host, port: Number(opts.port) || 502 });
    let buf = Buffer.alloc(0);
    let done = false;
    const finish = (e, v) => { if (done) return; done = true; clearTimeout(t); sock.destroy(); if (e) reject(e); else resolve(v); };
    const t = setTimeout(() => finish(new Error('No answer from ' + opts.host + ':' + (opts.port || 502) + ' within ' + (opts.timeoutMs || 3000) + ' ms')), opts.timeoutMs || 3000);
    sock.on('connect', () => sock.write(readRequest(1, unit, fc, offset, count)));
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (buf.length < 7) return;
      const len = buf.readUInt16BE(4);
      if (buf.length < 6 + len) return;
      try { finish(null, { area, offset, values: parseResponse(buf, fc, count), ms: Date.now() - started }); } catch (e) { finish(e); }
    });
    sock.on('error', (e) => finish(new Error(e.code === 'ECONNREFUSED' ? 'Connection refused by ' + opts.host + ':' + (opts.port || 502) : e.message)));
  });
}

module.exports = { read, parseAddress };
