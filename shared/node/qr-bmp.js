'use strict';
// QR code pictures as Windows bitmaps (.bmp): writes a license code as a black-and-white QR code and reads QR codes
// back from bitmaps (1, 4, 8, 24 and 32 bits per pixel, as Paint and scanners save them).
// Writing needs the "qrcode" module (QR Generator only); reading needs "jsqr".
const fs = require('fs');

// ---- writing ----
// 24-bit bitmap, black modules on white, `scale` pixels per module and a quiet zone of `margin` modules.
function qrBmp(text, opts) {
  const o = opts || {};
  const QR = require('qrcode/lib/core/qrcode');
  const qr = QR.create(String(text), { errorCorrectionLevel: o.ecc || 'M' });
  const n = qr.modules.size;
  const scale = Math.max(1, Math.min(32, o.scale || 8));
  const margin = o.margin === undefined ? 4 : o.margin;
  const size = (n + 2 * margin) * scale;
  const rowBytes = (size * 3 + 3) & ~3;
  const data = Buffer.alloc(rowBytes * size, 0xff);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (!qr.modules.get(y, x)) continue;
      for (let dy = 0; dy < scale; dy++) {
        const row = size - 1 - ((y + margin) * scale + dy); // bitmaps are stored bottom-up
        const start = row * rowBytes + (x + margin) * scale * 3;
        data.fill(0, start, start + scale * 3);
      }
    }
  }
  const head = Buffer.alloc(54);
  head.write('BM', 0, 'ascii');
  head.writeUInt32LE(54 + data.length, 2);
  head.writeUInt32LE(54, 10);
  head.writeUInt32LE(40, 14);
  head.writeInt32LE(size, 18);
  head.writeInt32LE(size, 22);
  head.writeUInt16LE(1, 26);
  head.writeUInt16LE(24, 28);
  head.writeUInt32LE(0, 30);
  head.writeUInt32LE(data.length, 34);
  head.writeInt32LE(3780, 38); // 96 dpi
  head.writeInt32LE(3780, 42);
  return { bmp: Buffer.concat([head, data]), modules: n, version: qr.version, pixels: size };
}

// ---- reading ----
function bmpToRgba(buf) {
  if (buf.length < 54 || buf.toString('ascii', 0, 2) !== 'BM') throw new Error('Not a Windows bitmap (.bmp) file');
  const offset = buf.readUInt32LE(10);
  const hsize = buf.readUInt32LE(14);
  let width; let height; let bpp; let compression = 0; let colors = 0;
  if (hsize === 12) { width = buf.readUInt16LE(18); height = buf.readInt16LE(20); bpp = buf.readUInt16LE(24); }
  else { width = buf.readInt32LE(18); height = buf.readInt32LE(22); bpp = buf.readUInt16LE(28); compression = buf.readUInt32LE(30); colors = buf.readUInt32LE(46); }
  const topDown = height < 0; height = Math.abs(height);
  if (width <= 0 || height <= 0 || width > 8000 || height > 8000) throw new Error('Unsupported bitmap size ' + width + ' x ' + height);
  if ([1, 4, 8, 24, 32].indexOf(bpp) < 0) throw new Error('Unsupported bitmap: ' + bpp + ' bits per pixel');
  if (!(compression === 0 || (compression === 3 && bpp === 32))) throw new Error('Compressed bitmaps are not supported; save the picture as an uncompressed .bmp');
  let masks = null;
  if (compression === 3) {
    const at = hsize === 40 ? 54 : 14 + 40;
    masks = [buf.readUInt32LE(at), buf.readUInt32LE(at + 4), buf.readUInt32LE(at + 8)];
  }
  const palette = [];
  if (bpp <= 8) {
    const count = colors || (1 << bpp);
    const at = 14 + hsize; const entry = hsize === 12 ? 3 : 4;
    for (let i = 0; i < count; i++) palette.push([buf[at + i * entry + 2], buf[at + i * entry + 1], buf[at + i * entry]]);
  }
  const rowBytes = ((width * bpp + 31) >> 5) << 2;
  if (offset + rowBytes * height > buf.length) throw new Error('The bitmap file is incomplete');
  const out = new Uint8ClampedArray(width * height * 4);
  const shift = (m) => { let s = 0; while (m && !(m & 1)) { m >>>= 1; s++; } return s; };
  for (let y = 0; y < height; y++) {
    const src = offset + (topDown ? y : height - 1 - y) * rowBytes;
    for (let x = 0; x < width; x++) {
      let r; let g; let b;
      if (bpp === 24) { b = buf[src + x * 3]; g = buf[src + x * 3 + 1]; r = buf[src + x * 3 + 2]; }
      else if (bpp === 32 && masks) { const v = buf.readUInt32LE(src + x * 4); r = (v & masks[0]) >>> shift(masks[0]); g = (v & masks[1]) >>> shift(masks[1]); b = (v & masks[2]) >>> shift(masks[2]); }
      else if (bpp === 32) { b = buf[src + x * 4]; g = buf[src + x * 4 + 1]; r = buf[src + x * 4 + 2]; }
      else {
        const bit = x * bpp; const byte = buf[src + (bit >> 3)];
        const idx = (byte >> (8 - bpp - (bit & 7))) & ((1 << bpp) - 1);
        const c = palette[idx] || [0, 0, 0]; r = c[0]; g = c[1]; b = c[2];
      }
      const o = (y * width + x) * 4;
      out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = 255;
    }
  }
  return { data: out, width, height };
}

// Text of the QR code in a bitmap; throws when there is none.
function readQrBmp(buf) {
  const img = bmpToRgba(buf);
  const jsQR = require('jsqr');
  const r = jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' });
  if (!r || !r.data) throw new Error('No QR code was found in the picture');
  return r.data;
}

function writeQrFile(file, text, opts) { const r = qrBmp(text, opts); fs.writeFileSync(file, r.bmp); return r; }
function readQrFile(file) { return readQrBmp(fs.readFileSync(file)); }

module.exports = { qrBmp, bmpToRgba, readQrBmp, writeQrFile, readQrFile };
