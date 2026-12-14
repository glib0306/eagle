'use strict';
// Builds an Eagle application for its two editions from the Eagle App Runtime that Eagle Engine serves (/run/):
//  web      a folder for any web server (or a shared folder): the runtime with eagle-app.json
//  windows  a folder with <Name>.exe: the calling program's own Electron with the Windows shell (shells/windows) and the runtime
// Each edition starts with the application it was built for, keeps an offline copy of its data where the
// application allows it, and talks to the Eagle Engine named in eagle-app.json. Nothing here needs the internet.
// Used by the Eagle IIMS IDE. A test build (o.test) is marked on screen and has its own title, folders and Windows data
// folder, so it never replaces a released one.
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const zlib = require('zlib');
const { execFile } = require('child_process');
const zip = require('./zip');

const CODE_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/;
const MARK = 'eagle-build.json'; // written into every folder this builds; only such folders are replaced

// ---------------------------------------------------------------- where things are
// In the packaged Eagle IIMS IDE the shells and rcedit are extra resources (outside app.asar); in the source tree
// they are in eagle_IIMS/shared/shells and the shared node_modules.
function resource(name, dev) {
  const rp = process.resourcesPath ? path.join(process.resourcesPath, name) : '';
  if (rp && fs.existsSync(rp)) return rp;
  return dev;
}
const SHELLS = () => resource('shells', path.join(__dirname, '..', '..', 'shells'));
function rceditExe() {
  const p = resource(path.join('rcedit', 'rcedit-x64.exe'), '');
  if (p && fs.existsSync(p)) return p;
  try { return path.join(path.dirname(require.resolve('rcedit/package.json')), 'bin', 'rcedit-x64.exe'); } catch (e) { return null; }
}
// The Electron that runs the calling program (packaged: EagleIDE.exe and its files; source tree:
// node_modules/electron/dist).
function electronDir() {
  if (process.versions.electron) return { dir: path.dirname(process.execPath), exe: path.basename(process.execPath) };
  const d = path.join(path.dirname(require.resolve('electron/package.json')), 'dist');
  return { dir: d, exe: 'electron.exe' };
}

// ---------------------------------------------------------------- the runtime from Eagle Engine
function fetchBuf(url, timeout) {
  return new Promise((resolve, reject) => {
    const mod = /^https:/.test(url) ? https : http;
    const req = mod.get(url, { timeout: timeout || 30000, rejectUnauthorized: false }, (res) => {
      if (res.statusCode !== 200) { res.resume(); reject(new Error('Eagle Engine answered ' + res.statusCode + ' for ' + url)); return; }
      const parts = []; res.on('data', (c) => parts.push(c)); res.on('end', () => resolve(Buffer.concat(parts))); res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('No answer from ' + url)));
    req.on('error', reject);
  });
}

// base: e.g. http://127.0.0.1:46101 → [{ path, data }] of /run/ (checked against files.json), and its version.
async function fetchRuntime(base) {
  const root = String(base).replace(/\/+$/, '') + '/run/';
  let list;
  try { list = JSON.parse((await fetchBuf(root + 'files.json')).toString('utf8')); }
  catch (e) { throw new Error('The Eagle App Runtime is not available from Eagle Engine (' + e.message + '). Build it there: npm run build:runtime'); }
  const files = [];
  for (const f of list.files || []) {
    if (!/^[A-Za-z0-9_][A-Za-z0-9_./-]*$/.test(f.path) || f.path.indexOf('..') >= 0) throw new Error('Bad runtime file name ' + f.path);
    if (f.path === 'eagle-app.json') continue;
    const data = await fetchBuf(root + f.path.split('/').map(encodeURIComponent).join('/'));
    if (crypto.createHash('sha256').update(data).digest('hex') !== f.sha256) throw new Error('Runtime file ' + f.path + ' changed while it was fetched: try again');
    files.push({ path: f.path, data });
  }
  if (!files.some((f) => f.path === 'index.html')) throw new Error('The runtime has no index.html');
  return { version: list.runtime || '', built: list.built || '', files };
}

// ---------------------------------------------------------------- icons
// A plain round icon in the brand color (when the application has no logo).
function roundPng(size, hex) {
  const rgb = [1, 3, 5].map((i) => parseInt(String(hex || '#1f6fb2').slice(i, i + 2), 16) || 0);
  const rows = [];
  const r = size / 2; const r2 = (r * 0.92) * (r * 0.92);
  for (let y = 0; y < size; y++) {
    const line = Buffer.alloc(1 + size * 4);
    for (let x = 0; x < size; x++) {
      const dx = x - r + 0.5; const dy = y - r + 0.5; const d = dx * dx + dy * dy;
      const inner = d <= (r * 0.42) * (r * 0.42);
      line[1 + x * 4] = inner ? 255 : rgb[0]; line[2 + x * 4] = inner ? 255 : rgb[1]; line[3 + x * 4] = inner ? 255 : rgb[2]; line[4 + x * 4] = d <= r2 ? 255 : 0;
    }
    rows.push(line);
  }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(zip.crc32(td)); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}
const isPng = (b) => Buffer.isBuffer(b) && b.length > 24 && b.readUInt32BE(0) === 0x89504e47;
const pngSize = (b) => b.readUInt32BE(16);
// icons: { <size>: png } drawn from the logo by the calling page; missing sizes are filled with the plain icon.
function iconSet(icons, color, sizes) {
  const out = {};
  sizes.forEach((s) => { const b = icons && icons[s]; out[s] = isPng(b) && pngSize(b) === s ? b : roundPng(s, color); });
  return out;
}
// Windows icon file with PNG images (Windows Vista and later read them).
function ico(pngs) {
  const sizes = Object.keys(pngs).map(Number).sort((a, b) => a - b);
  const head = Buffer.alloc(6); head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
  const dir = Buffer.alloc(16 * sizes.length);
  let off = 6 + dir.length;
  sizes.forEach((s, i) => {
    const b = pngs[s]; const p = i * 16;
    dir[p] = s >= 256 ? 0 : s; dir[p + 1] = s >= 256 ? 0 : s; dir.writeUInt16LE(1, p + 4); dir.writeUInt16LE(32, p + 6);
    dir.writeUInt32LE(b.length, p + 8); dir.writeUInt32LE(off, p + 12); off += b.length;
  });
  return Buffer.concat([head, dir].concat(sizes.map((s) => pngs[s])));
}

// ---------------------------------------------------------------- common
// A test build: its own title and folders (see the top of this file).
const TEST_SUFFIX = ' (test)';
function variant(o, edition) {
  o = Object.assign({}, o, { edition, test: !!o.test });
  if (o.test) o.title = (o.title || o.code) + TEST_SUFFIX;
  o.folder = o.code + (o.test ? '-test' : '');
  return o;
}
function checkOptions(o) {
  if (!CODE_RE.test(String(o.code || ''))) throw new Error('Invalid application code');
  if (!/^https?:\/\/[^\s/]+(:\d+)?\/?$/.test(String(o.server || ''))) throw new Error('The server address must look like http://192.168.0.10:46101');
  if (!/^\d+(\.\d+){0,3}$/.test(String(o.version || '1.0.0'))) throw new Error('The version must look like 1.0.0');
  if (!o.out || !path.isAbsolute(o.out)) throw new Error('No output folder');
}
const hasLogo = (o) => !!(o.icons && isPng(o.icons[192]));
// eagle-app.json and the logo the sign-in page shows.
function wwwExtra(o) { const f = [{ path: 'eagle-app.json', data: bootJson(o) }]; if (hasLogo(o)) f.push({ path: 'app-logo.png', data: o.icons[192] }); return f; }
function bootJson(o) {
  return Buffer.from(JSON.stringify({ app: o.code, server: String(o.server).replace(/\/+$/, ''), title: o.title || o.code, color: o.color || undefined, logo: hasLogo(o) ? 'app-logo.png' : undefined, locked: !!o.locked, edition: o.edition, version: o.version || '1.0.0', test: o.test || undefined, built: new Date().toISOString() }, null, 1));
}
// A folder of an earlier build is replaced; any other existing folder is left alone.
function freshDir(dir) {
  if (fs.existsSync(dir)) {
    if (!fs.existsSync(path.join(dir, MARK))) throw new Error(dir + ' already exists and is not an Eagle application build: choose another folder');
    fs.rmdirSync(dir, { recursive: true });
  }
  fs.mkdirSync(dir, { recursive: true });
}
function writeFiles(dir, files) {
  files.forEach((f) => { const p = path.join(dir, f.path); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, f.data); });
}
// Copies a folder; skip(relative path) leaves a file or folder out. Links are not followed.
function copyTree(src, dst, skip, rel) {
  fs.mkdirSync(dst, { recursive: true });
  fs.readdirSync(src).forEach((n) => {
    const r = rel ? path.join(rel, n) : n;
    if (skip && skip(r)) return;
    const s = path.join(src, n); const d = path.join(dst, n);
    const st = fs.lstatSync(s);
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) copyTree(s, d, skip, r); else fs.copyFileSync(s, d);
  });
}
// Electron for a built program: its files without its own application (resources/), notes and logs, and Chromium's
// languages other than English and Chinese, with the executable renamed to exeName.exe.
const LOCALES = ['en-US.pak', 'zh-CN.pak'];
function copyElectron(el, dir, exeName) {
  copyTree(el.dir, dir, (r) => r === 'resources' || r === el.exe || r === MARK || /\.(md|log)$/i.test(r) ||
    (path.dirname(r) === 'locales' && /\.pak$/.test(r) && LOCALES.indexOf(path.basename(r)) < 0));
  fs.copyFileSync(path.join(el.dir, el.exe), path.join(dir, exeName + '.exe'));
}
function safeName(s, fallback) { const n = String(s || '').replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, ''); return n.slice(0, 60) || fallback; }
function mark(dir, o, extra) { fs.writeFileSync(path.join(dir, MARK), JSON.stringify(Object.assign({ app: o.code, edition: o.edition, version: o.version || '1.0.0', server: o.server, test: o.test || undefined, built: new Date().toISOString() }, extra || {}), null, 1)); }

// ---------------------------------------------------------------- editions
// o: { code, title, version, server, color, locked, icons, runtime: { files }, out, test }
function buildWeb(o) {
  o = variant(o, 'web'); checkOptions(o);
  const dir = path.join(o.out, o.folder + '-web');
  freshDir(dir);
  writeFiles(dir, o.runtime.files.concat(wwwExtra(o)));
  const icons = iconSet(o.icons, o.color, [32, 192]);
  fs.writeFileSync(path.join(dir, 'favicon.png'), icons[32]);
  fs.writeFileSync(path.join(dir, 'logo.png'), icons[192]);
  mark(dir, o);
  return { edition: 'web', path: dir, test: o.test };
}

function run(file, args) {
  return new Promise((resolve, reject) => execFile(file, args, { windowsHide: true }, (e, so, se) => (e ? reject(new Error(path.basename(file) + ': ' + (String(se || so).trim() || e.message))) : resolve())));
}

async function buildWindows(o) {
  o = variant(o, 'windows'); checkOptions(o);
  const exeName = safeName(o.title, o.folder);
  const dir = path.join(o.out, o.folder + '-windows');
  const el = electronDir();
  if (!fs.existsSync(path.join(el.dir, el.exe))) throw new Error('Electron not found in ' + el.dir);
  freshDir(dir);
  copyElectron(el, dir, exeName);
  const appDir = path.join(dir, 'resources', 'app');
  copyTree(path.join(SHELLS(), 'windows'), appDir);
  const ver = String(o.version || '1.0.0');
  fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ name: 'eagle-app-' + o.folder.toLowerCase().replace(/[^a-z0-9-]/g, '-'), productName: o.title || o.code, version: (ver + '.0.0').split('.').slice(0, 3).join('.'), main: 'main.js', private: true }, null, 1));
  writeFiles(path.join(appDir, 'www'), o.runtime.files.concat(wwwExtra(o)));
  const icons = iconSet(o.icons, o.color, [16, 24, 32, 48, 64, 128, 256]);
  fs.writeFileSync(path.join(appDir, 'icon.png'), icons[256]);
  fs.writeFileSync(path.join(appDir, 'www', 'favicon.png'), icons[32]);
  const icoFile = path.join(appDir, 'icon.ico');
  fs.writeFileSync(icoFile, ico(icons));
  const rc = rceditExe();
  let branded = false;
  if (rc && fs.existsSync(rc)) {
    const v4 = (ver + '.0.0.0').split('.').slice(0, 4).join('.');
    await run(rc, [path.join(dir, exeName + '.exe'), '--set-icon', icoFile, '--set-file-version', v4, '--set-product-version', v4,
      '--set-version-string', 'FileDescription', o.title || o.code, '--set-version-string', 'ProductName', o.title || o.code,
      '--set-version-string', 'CompanyName', o.company || 'Eagle IIMS', '--set-version-string', 'InternalName', o.code,
      '--set-version-string', 'OriginalFilename', exeName + '.exe', '--set-version-string', 'LegalCopyright', o.company || 'Eagle IIMS']);
    branded = true;
  }
  mark(dir, o, { exe: exeName + '.exe' });
  return { edition: 'windows', path: dir, exe: path.join(dir, exeName + '.exe'), branded, test: o.test };
}

module.exports = { variant, checkOptions, wwwExtra, mark, writeFiles, fetchRuntime, buildWeb, buildWindows, ico, roundPng, iconSet, electronDir, copyElectron, copyTree, rceditExe, freshDir, safeName, MARK, TEST_SUFFIX, CODE_RE };
