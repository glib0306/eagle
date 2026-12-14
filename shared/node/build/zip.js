'use strict';
// Minimal ZIP reader / writer for building Android apks and application folders (no external tools, offline).
// Reads stored and deflated entries; writes them with 4-byte alignment of stored data (like zipalign) when asked.
const zlib = require('zlib');

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; }
  return t;
})();
function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

// Entries of a zip: [{ name, data (uncompressed Buffer) }] in central directory order.
function read(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Not a zip file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Bad zip central directory');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28); const xlen = buf.readUInt16LE(p + 30); const clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nlen).toString('utf8');
    const lnlen = buf.readUInt16LE(local + 26); const lxlen = buf.readUInt16LE(local + 28);
    const start = local + 30 + lnlen + lxlen;
    const raw = buf.slice(start, start + csize);
    const data = method === 0 ? Buffer.from(raw) : method === 8 ? zlib.inflateRawSync(raw) : null;
    if (!data) throw new Error('Unsupported compression in ' + name);
    out.push({ name, data });
    p += 46 + nlen + xlen + clen;
  }
  return out;
}

// entries: [{ name, data, store? }]; o.align: 4-byte alignment of stored data. Returns { buf, cdOffset }.
function write(entries, o) {
  const opts = o || {};
  const parts = []; const central = [];
  let offset = 0;
  const dosTime = 0; const dosDate = (2026 - 1980) << 9 | 1 << 5 | 1; // fixed date: reproducible output
  entries.forEach((e) => {
    const name = Buffer.from(e.name, 'utf8');
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data);
    const crc = crc32(data);
    const store = !!e.store || data.length === 0;
    const comp = store ? data : zlib.deflateRawSync(data, { level: 9 });
    const method = store ? 0 : 8;
    let extra = Buffer.alloc(0);
    if (store && opts.align) {
      const pad = (opts.align - ((offset + 30 + name.length) % opts.align)) % opts.align;
      extra = Buffer.alloc(pad);
    }
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(method, 8);
    h.writeUInt16LE(dosTime, 10); h.writeUInt16LE(dosDate, 12); h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(name.length, 26); h.writeUInt16LE(extra.length, 28);
    parts.push(h, name, extra, comp);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(method, 10);
    c.writeUInt16LE(dosTime, 12); c.writeUInt16LE(dosDate, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(name.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += 30 + name.length + extra.length + comp.length;
  });
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return { buf: Buffer.concat(parts.concat([cd, end])), cdOffset: offset, cdSize: cd.length };
}

// A whole folder into a zip file on disk, one file at a time (a Windows edition is ~200 MB: never held in memory).
// Entries are named <root>/<relative path>. Returns { file, bytes, entries }.
function writeDir(dir, outFile, root) {
  const fs = require('fs'); const path = require('path');
  const files = [];
  (function walk(d, rel) {
    fs.readdirSync(d).sort().forEach((n) => {
      const p = path.join(d, n); const r = rel ? rel + '/' + n : n;
      if (fs.statSync(p).isDirectory()) walk(p, r); else files.push({ p, r });
    });
  })(dir, '');
  const fd = fs.openSync(outFile, 'w');
  const central = []; let offset = 0;
  const dosDate = (2026 - 1980) << 9 | 1 << 5 | 1;
  try {
    files.forEach((f) => {
      const name = Buffer.from((root ? root + '/' : '') + f.r, 'utf8');
      const data = fs.readFileSync(f.p);
      const crc = crc32(data);
      const comp = data.length ? zlib.deflateRawSync(data, { level: 6 }) : data;
      const method = data.length ? 8 : 0;
      const h = Buffer.alloc(30);
      h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(method, 8);
      h.writeUInt16LE(dosDate, 12); h.writeUInt32LE(crc, 14); h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(name.length, 26);
      fs.writeSync(fd, h); fs.writeSync(fd, name); fs.writeSync(fd, comp);
      const c = Buffer.alloc(46);
      c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(method, 10);
      c.writeUInt16LE(dosDate, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(data.length, 24);
      c.writeUInt16LE(name.length, 28); c.writeUInt32LE(offset, 42);
      central.push(c, name);
      offset += 30 + name.length + comp.length;
      if (offset > 0xffffffff) throw new Error('The folder is too large for a zip file');
    });
    const cd = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
    fs.writeSync(fd, cd); fs.writeSync(fd, end);
  } finally { fs.closeSync(fd); }
  return { file: outFile, bytes: offset + central.reduce((n, b) => n + b.length, 0) + 22, entries: files.length };
}

module.exports = { read, write, writeDir, crc32 };
