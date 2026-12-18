'use strict';
// Windows shell of an Eagle application (released or test-built by the Eagle IIMS IDE): an Electron window that runs
// the Eagle App Runtime from resources/app/www (eagle-app://app/), so the application starts and works without the
// network. Its data (the offline copy, the session) is kept per application in %APPDATA%\Eagle Apps\<code> (a test build
// in <code>-test, apart from the released one). The runtime talks to Eagle Engine itself.
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, protocol, shell, dialog, ipcMain, Menu } = require('electron');

const WWW = path.join(__dirname, 'www');
const boot = (() => { try { return JSON.parse(fs.readFileSync(path.join(WWW, 'eagle-app.json'), 'utf8')); } catch (e) { return {}; } })();
const code = String(boot.app || 'app').replace(/[^A-Za-z0-9_.-]/g, '_') + (boot.test ? '-test' : '');

// Self-test of a built application (the IDE's test suite): EAGLE_APP_SMOKE=<result file>, and with
// EAGLE_APP_SMOKE_USER / EAGLE_APP_SMOKE_PASS it signs in and waits for the application's first screen.
const SMOKE = process.env.EAGLE_APP_SMOKE || '';
app.setPath('userData', SMOKE ? path.join(require('os').tmpdir(), 'eagle-app-smoke-' + process.pid) : path.join(app.getPath('appData'), 'Eagle Apps', code));
// Standard (not secure) scheme: storage works, and requests to Eagle Engine over http on the LAN are not mixed content.
protocol.registerSchemesAsPrivileged([{ scheme: 'eagle-app', privileges: { standard: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);

if (!app.requestSingleInstanceLock()) app.quit();
let win = null;
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 360, minHeight: 480, title: boot.title || 'Eagle Application', backgroundColor: '#f3f5f9', show: false,
    icon: fs.existsSync(path.join(__dirname, 'icon.png')) ? path.join(__dirname, 'icon.png') : undefined,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, spellcheck: false }
  });
  win.once('ready-to-show', () => { if (!SMOKE) win.show(); });
  if (SMOKE) smoke();
  // Links to other sites open in the user's browser; the window stays on the application.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (url.indexOf('eagle-app://app/') !== 0) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); } });
  win.on('page-title-updated', (e) => { e.preventDefault(); });
  win.loadURL('eagle-app://app/index.html');
  win.on('closed', () => { win = null; });
}

const SMOKE_PAGE = `(async (user, pass) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (fn, ms, what) => { const end = Date.now() + ms; for (;;) { let v = null; try { v = fn(); } catch (e) { v = null; } if (v) return v; if (Date.now() > end) throw new Error('Timed out waiting for ' + what); await sleep(150); } };
  const setValue = (el, value) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); };
  const field = (label) => Array.from(document.querySelectorAll('.field')).find((x) => x.querySelector('span') && x.querySelector('span').innerText.trim().indexOf(label) === 0).querySelector('input');
  const card = await waitFor(() => document.querySelector('.login-card'), 15000, 'sign-in form');
  const r = { origin: location.origin, shell: window.eagleShell && window.eagleShell.platform, login: card.innerText.replace(/\\s+/g, ' ').trim(), asksServer: /Server address/.test(card.innerText) };
  if (user) {
    setValue(field('User name'), user); setValue(field('Password'), pass);
    Array.from(document.querySelectorAll('button')).find((b) => b.innerText.trim().indexOf('Sign in') === 0).click();
    await waitFor(() => document.querySelector('.screen-title'), 25000, 'the first screen');
    await sleep(1500);
    r.title = document.querySelector('.topbar .title') && document.querySelector('.topbar .title').innerText.trim();
    r.screen = document.querySelector('.screen-title').innerText.trim();
    r.hash = location.hash;
    r.brand = getComputedStyle(document.documentElement).getPropertyValue('--brand').trim();
    r.rows = document.querySelectorAll('tr.clickable').length;
    r.testMark = !!document.querySelector('.topbar .test-mark');
  }
  return r;
})`;
function smoke() {
  const out = (o) => { try { fs.writeFileSync(SMOKE, JSON.stringify(o)); } catch (e) { /* nothing to report to */ } app.exit(o.ok ? 0 : 1); };
  const errors = [];
  const t = setTimeout(() => out({ ok: false, error: 'timeout', errors }), 60000);
  win.webContents.on('console-message', (e, level, message) => { if (level >= 3) errors.push(message); });
  win.webContents.once('did-finish-load', async () => {
    try {
      const r = await win.webContents.executeJavaScript(SMOKE_PAGE + '(' + JSON.stringify(process.env.EAGLE_APP_SMOKE_USER || '') + ', ' + JSON.stringify(process.env.EAGLE_APP_SMOKE_PASS || '') + ')');
      clearTimeout(t); out(Object.assign({ ok: true, errors, electron: process.versions.electron }, r));
    } catch (e) { clearTimeout(t); out({ ok: false, error: e.message, errors }); }
  });
}

app.whenReady().then(() => {
  protocol.registerFileProtocol('eagle-app', (req, cb) => {
    let p = '/';
    try { p = decodeURIComponent(new URL(req.url).pathname); } catch (e) { /* bad URL */ }
    if (p === '/' || p === '') p = '/index.html';
    const f = path.normalize(path.join(WWW, p));
    if (f.indexOf(WWW) !== 0 || !fs.existsSync(f)) return cb({ error: -6 });
    cb({ path: f });
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Application', submenu: [{ role: 'reload' }, { role: 'togglefullscreen' }, { type: 'separator' }, { role: 'toggleDevTools', accelerator: 'Ctrl+Shift+I' }, { type: 'separator' }, { role: 'quit' }] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [{ role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }] }
  ]));
  createWindow();
});
app.on('window-all-closed', () => app.quit());

// Printing a report: its HTML in a hidden window, printed with the system dialog.
ipcMain.handle('shell:print', async (e, html) => {
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
  await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(String(html || '')));
  await new Promise((resolve) => w.webContents.print({ printBackground: true }, () => resolve()));
  w.destroy();
  return true;
});
ipcMain.handle('shell:saveFile', async (e, a) => {
  const name = path.basename(String((a && a.name) || 'export.txt'));
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), name) });
  if (r.canceled || !r.filePath) return false;
  // base64: a binary file such as an Excel workbook; else text.
  if (a && a.base64) fs.writeFileSync(r.filePath, Buffer.from(String(a.content || ''), 'base64'));
  else fs.writeFileSync(r.filePath, String((a && a.content) || ''), 'utf8');
  return true;
});
