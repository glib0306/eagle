'use strict';
// Builds the icons and logos of an Eagle IIMS desktop program from its artwork with Electron's own renderer (works
// offline). Each program's scripts/make-icons.js calls this with its settings; run it with: electron scripts/make-icons.js
//  o.root      program folder (artwork in assets/source, icons written to assets/)
//  o.web       folder of the page's public files (favicon.png, logo.png, logo-mark.png)
//  o.icon      { source: 'IDE.png', name: 'ide' } -> assets/<name>.ico (16-256 px) and assets/<name>.png
//              region: { x, y, w, h } of the artwork to use (default: all of it; it should be square)
//  o.logo      { source, tile: region|null, tileSize: [w, h], mark: region, markSize: [w, h] } (source defaults to the icon's)
//  o.tray      also write assets/tray.png (32 px); o.assetsMark: also write assets/logo-mark.png
const { app, BrowserWindow, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');

const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];

// Draws region r of the image at url into a w x h PNG, halving step by step so small sizes stay sharp.
async function render(win, url, r, w, h) {
  const dataUrl = await win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const r = ${JSON.stringify(r || null)} || { x: 0, y: 0, w: img.naturalWidth, h: img.naturalHeight };
      let c = document.createElement('canvas'); c.width = r.w; c.height = r.h;
      c.getContext('2d').drawImage(img, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
      while (c.width / 2 >= ${w} && c.height / 2 >= ${h}) {
        const n = document.createElement('canvas'); n.width = Math.round(c.width / 2); n.height = Math.round(c.height / 2);
        const g = n.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, n.width, n.height); c = n;
      }
      const o = document.createElement('canvas'); o.width = ${w}; o.height = ${h};
      const g = o.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(c, 0, 0, ${w}, ${h});
      resolve(o.toDataURL('image/png'));
    };
    img.onerror = () => reject(new Error('cannot load image'));
    img.src = ${JSON.stringify(url)};
  })`);
  return Buffer.from(dataUrl.split(',')[1], 'base64');
}

function dataUrl(file) { return 'data:image/png;base64,' + fs.readFileSync(file).toString('base64'); }

// Classic 32-bit icon bitmap (BITMAPINFOHEADER + bottom-up BGRA rows + AND mask) for one size.
// Windows reads PNG frames only reliably at 256 px; smaller frames must be bitmaps.
function dib(png, size) {
  const bgra = nativeImage.createFromBuffer(png).toBitmap(); // BGRA on Windows
  const head = Buffer.alloc(40);
  head.writeUInt32LE(40, 0); head.writeInt32LE(size, 4); head.writeInt32LE(size * 2, 8);
  head.writeUInt16LE(1, 12); head.writeUInt16LE(32, 14); head.writeUInt32LE(size * size * 4, 20);
  const px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) bgra.copy(px, (size - 1 - y) * size * 4, y * size * 4, (y + 1) * size * 4);
  const mask = Buffer.alloc(Math.ceil(size / 32) * 4 * size); // all 0: transparency comes from alpha
  return Buffer.concat([head, px, mask]);
}

// ICO container: bitmap frames up to 128 px, PNG frame at 256 px (works on Windows 7 and later).
function ico(images) {
  images = images.map((im) => ({ size: im.size, png: im.size >= 256 ? im.png : dib(im.png, im.size) }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(images.length, 4);
  const dir = Buffer.alloc(16 * images.length);
  let offset = 6 + dir.length;
  images.forEach((im, i) => {
    const o = i * 16;
    dir.writeUInt8(im.size >= 256 ? 0 : im.size, o);
    dir.writeUInt8(im.size >= 256 ? 0 : im.size, o + 1);
    dir.writeUInt8(0, o + 2); dir.writeUInt8(0, o + 3);
    dir.writeUInt16LE(1, o + 4); dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(im.png.length, o + 8); dir.writeUInt32LE(offset, o + 12);
    offset += im.png.length;
  });
  return Buffer.concat([header, dir].concat(images.map((im) => im.png)));
}

module.exports = function makeIcons(o) {
  const OUT = path.join(o.root, 'assets');
  const iconSrc = path.join(OUT, 'source', o.icon.source);
  const logoSrc = path.join(OUT, 'source', (o.logo && o.logo.source) || o.icon.source);
  app.whenReady().then(async () => {
    [iconSrc, logoSrc].forEach((f) => { if (!fs.existsSync(f)) throw new Error('Missing artwork: ' + f); });
    const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
    await win.loadURL('data:text/html,<html><body></body></html>');
    fs.mkdirSync(o.web, { recursive: true });
    const icon = dataUrl(iconSrc);
    const images = [];
    for (const size of SIZES) images.push({ size, png: await render(win, icon, o.icon.region || null, size, size) });
    fs.writeFileSync(path.join(OUT, o.icon.name + '.ico'), ico(images));
    fs.writeFileSync(path.join(OUT, o.icon.name + '.png'), images.find((x) => x.size === 256).png);
    if (o.tray) fs.writeFileSync(path.join(OUT, 'tray.png'), images.find((x) => x.size === 32).png);
    fs.writeFileSync(path.join(o.web, 'favicon.png'), images.find((x) => x.size === 64).png);
    const logo = dataUrl(logoSrc);
    const ts = o.logo.tileSize || [256, 256]; const ms = o.logo.markSize || [156, 122];
    fs.writeFileSync(path.join(o.web, 'logo.png'), await render(win, logo, o.logo.tile || null, ts[0], ts[1]));
    const mark = await render(win, logo, o.logo.mark, ms[0], ms[1]);
    fs.writeFileSync(path.join(o.web, 'logo-mark.png'), mark);
    if (o.assetsMark) fs.writeFileSync(path.join(OUT, 'logo-mark.png'), mark);
    console.log('Icons written to ' + OUT + ' (' + SIZES.join(', ') + ' px); logos written to ' + o.web);
    app.exit(0);
  }).catch((e) => { console.error(e); app.exit(1); });
};
