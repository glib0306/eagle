'use strict';
// Eagle IIMS 2.0 QR Generator (Electron 22, runs on Windows 7 SP1 x64 and later).
// The administrator's tool that issues licenses: machine ID of the licensed computer and the developer role (beginner,
// medium, advanced) that opens the Eagle IIMS IDE's functions; any number of users may work with its Eagle Engine. The license is signed with the Eagle IIMS signing key (Ed25519)
// and handed over as a QR code picture (.bmp). Whoever can run QR Generator can issue licenses: keep it on the
// administrator's computer only.
// The page (React, web/dist) reaches signing and files only through the bridge in preload.js; the key never leaves
// this process.
const { app, BrowserWindow, ipcMain, dialog, session, Menu, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const issuer = require('./lib/issuer');

const L = issuer.L;
const WEB_INDEX = path.join(__dirname, 'web', 'dist', 'index.html');
const ICON = path.join(__dirname, 'assets', 'qrgenerator.ico');
const SMOKE = (process.argv.find((a) => a.indexOf('--smoke-test=') === 0) || '').slice('--smoke-test='.length);

let win = null;

// ---- signing key ----
// The Eagle IIMS signing key shipped with QR Generator (keys/license-signing.pem), opened the first time a license is
// issued and kept in this process only.
let key = null;
function signingKey() { if (!key) key = issuer.openKey(); return key; }

// ---- issued licenses (history, per Windows user) ----
function historyFile() { return path.join(app.getPath('userData'), 'issued-licenses.json'); }
// Read once, then kept in memory: QR Generator runs once per Windows user (single-instance lock), so this process is the
// file's only writer. Callers get a copy of the list; saveHistory writes the file, then keeps the list it wrote.
let history = null;
function loadHistory() {
  if (!history) { try { history = JSON.parse(fs.readFileSync(historyFile(), 'utf8')); } catch (e) { history = []; } }
  return history.slice();
}
function saveHistory(list) {
  fs.mkdirSync(path.dirname(historyFile()), { recursive: true });
  fs.writeFileSync(historyFile() + '.tmp', JSON.stringify(list, null, 2));
  fs.renameSync(historyFile() + '.tmp', historyFile());
  history = list.slice();
}

function fileName(l) {
  const who = String(l.name || 'license').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'license';
  return 'EagleLicense_' + who + '_' + l.mid.replace(/-/g, '').slice(0, 10) + '_' + l.role + '.bmp';
}
function present(h) { return { id: h.id, code: h.code, license: h.license, issuedAt: h.issuedAt, savedTo: h.savedTo || null, describe: L.describe({ ok: true, license: h.license, machineId: h.license.mid }).license }; }

function send(channel, data) { if (win && !win.isDestroyed()) win.webContents.send(channel, data); }
function handle(name, fn) {
  ipcMain.handle(name, async (e, arg) => {
    if (!win || e.sender !== win.webContents) throw new Error('Not allowed');
    return fn(arg || {});
  });
}

function registerIpc() {
  handle('app:info', () => ({ version: app.getVersion(), electron: process.versions.electron, host: os.hostname(), machineId: (() => { try { return L.machineId(); } catch (e) { return null; } })(),
    roles: L.ROLES.map((r) => ({ id: r, label: L.ROLE_LABELS[r], text: L.ROLE_TEXT[r], features: L.allowedFeatures(r).filter((f) => f.indexOf(':') < 0).map((f) => L.FEATURE_LABELS[f]) })),
    fingerprint: issuer.fingerprint() }));

  // Issues a license: checks the fields, signs, draws the QR code and records it in the history.
  handle('license:issue', (a) => {
    const r = issuer.issue({ machineId: a.machineId, role: a.role, licensee: a.licensee, expires: a.expires || null }, signingKey());
    const back = issuer.QR.readQrBmp(r.bmp); // the picture must read back to the same code
    if (back !== r.code) throw new Error('The QR code picture could not be read back');
    const h = { id: r.license.id, code: r.code, license: r.license, issuedAt: new Date().toISOString(), savedTo: null };
    const list = loadHistory(); list.unshift(h); saveHistory(list.slice(0, 2000));
    return Object.assign(present(h), { bmp: r.bmp.toString('base64'), qr: r.qr, fileName: fileName(r.license) });
  });
  // Picture of an issued license (preview or saving again).
  handle('license:picture', (a) => {
    const h = loadHistory().find((x) => x.id === a.id);
    if (!h) throw new Error('License ' + a.id + ' is not in the history');
    const q = issuer.QR.qrBmp(h.code);
    return { bmp: q.bmp.toString('base64'), qr: { version: q.version, modules: q.modules, pixels: q.pixels }, fileName: fileName(h.license) };
  });
  handle('license:save', async (a) => {
    const list = loadHistory();
    const h = list.find((x) => x.id === a.id);
    if (!h) throw new Error('License ' + a.id + ' is not in the history');
    let file = null;
    if (SMOKE && process.env.QRGEN_SMOKE_SAVE_DIR) file = path.join(process.env.QRGEN_SMOKE_SAVE_DIR, fileName(h.license));
    else {
      const r = await dialog.showSaveDialog(win, { title: 'Save license QR code', defaultPath: path.join(app.getPath('documents'), fileName(h.license)), filters: [{ name: 'Bitmap picture', extensions: ['bmp'] }] });
      if (r.canceled || !r.filePath) return { saved: false };
      file = r.filePath;
    }
    issuer.QR.writeQrFile(file, h.code);
    if (issuer.QR.readQrFile(file) !== h.code) throw new Error('The saved picture does not read back; choose another folder');
    saveHistory(list.map((x) => (x.id === h.id ? Object.assign({}, x, { savedTo: file }) : x)));
    return { saved: true, path: file };
  });
  handle('history:list', () => ({ items: loadHistory().map(present) }));
  handle('history:remove', (a) => { saveHistory(loadHistory().filter((x) => x.id !== a.id)); return { ok: true }; });
  handle('history:export', async () => {
    const r = await dialog.showSaveDialog(win, { title: 'Export issued licenses', defaultPath: 'issued-licenses.csv', filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (r.canceled || !r.filePath) return { saved: false };
    const q = (v) => '"' + String(v === null || v === undefined ? '' : v).replace(/"/g, '""') + '"';
    const rows = [['License', 'Issued', 'Licensee', 'Machine ID', 'Role', 'Expires', 'Code']].concat(loadHistory().map((h) => [h.id, h.issuedAt, h.license.name, h.license.mid, h.license.role, h.license.exp || '', h.code]));
    fs.writeFileSync(r.filePath, '﻿' + rows.map((x) => x.map(q).join(',')).join('\r\n'));
    return { saved: true, path: r.filePath };
  });
  handle('clipboard:write', (a) => { clipboard.writeText(String(a.text || '')); return true; });

  ipcMain.on('window', (e, cmd) => {
    if (!win || e.sender !== win.webContents) return;
    if (cmd === 'minimize') win.minimize();
    else if (cmd === 'maximize') { if (win.isMaximized()) win.unmaximize(); else win.maximize(); }
    else if (cmd === 'close') win.close();
    else if (cmd === 'devtools') win.webContents.toggleDevTools();
  });
}

// Right-click on a text field or a selection: Cut, Copy, Paste, Select all (the window has no Edit menu).
function editMenu(w, label) {
  w.webContents.on('context-menu', (e, p) => {
    if (!p.isEditable && !(p.selectionText || '').trim()) return;
    const f = p.editFlags || {};
    const items = p.isEditable
      ? [{ role: 'cut', label: label('Cut'), enabled: !!f.canCut }, { role: 'copy', label: label('Copy'), enabled: !!f.canCopy }, { role: 'paste', label: label('Paste'), enabled: !!f.canPaste }, { type: 'separator' }, { role: 'selectAll', label: label('Select all'), enabled: !!f.canSelectAll }]
      : [{ role: 'copy', label: label('Copy'), enabled: !!f.canCopy }];
    Menu.buildFromTemplate(items).popup({ window: w });
  });
}

function setupSession() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, cb) => cb(false));
  // Nothing from the network is loaded: QR Generator works offline.
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(file|data|blob|devtools|chrome-extension):/.test(d.url) }));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400, height: 900, minWidth: 1100, minHeight: 700, frame: false, backgroundColor: '#061024', show: false,
    icon: fs.existsSync(ICON) ? ICON : undefined, title: 'Eagle IIMS 2.0 QR Generator',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false }
  });
  editMenu(win, (s) => s);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('maximize', () => send('window:state', { maximized: true }));
  win.on('unmaximize', () => send('window:state', { maximized: false }));
  win.once('ready-to-show', () => { if (!SMOKE) win.show(); });
  win.on('closed', () => { win = null; });
  if (!fs.existsSync(WEB_INDEX)) win.loadURL('data:text/html,<body style="background:#061024;color:#cfe;font:14px Segoe UI;padding:40px">QR Generator is not built. Run: npm run build</body>');
  else win.loadFile(WEB_INDEX);
  if (SMOKE) runSmoke();
}

// ---- smoke test (test/run.js) ----
// The page must load and reach the bridge; with QRGEN_SMOKE_SCRIPT it runs interaction scenarios in the window, and with
// QRGEN_SMOKE_SHOTS it saves a screenshot of every page.
function runSmoke() {
  const out = (o) => { fs.writeFileSync(SMOKE, JSON.stringify(o)); app.exit(o.ok ? 0 : 1); };
  const t = setTimeout(() => out({ ok: false, error: 'timeout' }), 180000);
  const pageErrors = [];
  win.webContents.on('console-message', (e, level, message, line, source) => { if (level >= 3) pageErrors.push(message + ' (' + path.basename(source || '') + ':' + line + ')'); });
  win.webContents.on('render-process-gone', (e, d) => pageErrors.push('Renderer gone: ' + d.reason));
  win.webContents.once('did-finish-load', async () => {
    try {
      await new Promise((r) => setTimeout(r, 1200));
      win.setContentSize(1400, 900); win.showInactive();
      const r = await win.webContents.executeJavaScript('({ title: document.title, root: !!document.querySelector(".app"), bridge: typeof window.qrgen === "object", text: document.body.innerText.slice(0, 200) })');
      let scenarios = null;
      if (process.env.QRGEN_SMOKE_SCRIPT) scenarios = await win.webContents.executeJavaScript(fs.readFileSync(process.env.QRGEN_SMOKE_SCRIPT, 'utf8'));
      if (process.env.QRGEN_SMOKE_SHOTS) await screenshots(process.env.QRGEN_SMOKE_SHOTS);
      clearTimeout(t);
      out({ ok: r.root && r.bridge && pageErrors.length === 0 && (!scenarios || scenarios.failed === 0), page: r, scenarios, pageErrors, electron: process.versions.electron });
    } catch (e) { clearTimeout(t); out({ ok: false, error: e.message, pageErrors }); }
  });
}
async function screenshots(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const shot = async (name) => {
    let img = null;
    for (let i = 0; i < 8 && (!img || img.isEmpty()); i++) { if (i) { win.webContents.invalidate(); await wait(400); } img = await win.webContents.capturePage(); }
    fs.writeFileSync(path.join(dir, name + '.png'), img.toPNG());
  };
  const n = await win.webContents.executeJavaScript('document.querySelectorAll(".side-nav button[data-page]").length');
  for (let i = 0; i < n; i++) {
    const label = await win.webContents.executeJavaScript('(() => { const b = document.querySelectorAll(".side-nav button[data-page]")[' + i + ']; b.click(); return b.getAttribute("data-page"); })()');
    await wait(1200); await shot(String(i).padStart(2, '0') + '-' + label);
  }
}

// In smoke mode QR Generator uses a throw-away profile (history, changed key), so the administrator's data is never touched.
if (SMOKE) app.setPath('userData', process.env.QRGEN_SMOKE_PROFILE || path.join(os.tmpdir(), 'qrgen-smoke-' + process.pid));

if (!app.requestSingleInstanceLock() && !SMOKE) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.setAppUserModelId('EagleIIMS.QRGenerator');
  Menu.setApplicationMenu(null);
  app.whenReady().then(() => { registerIpc(); setupSession(); createWindow(); });
  app.on('window-all-closed', () => app.quit());
}
