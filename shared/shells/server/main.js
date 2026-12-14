'use strict';
// Eagle Engine desktop application (Electron 22, the last release supporting Windows 7).
// Electron only provides the window, tray icon and lifecycle. Eagle Engine itself runs in its own
// Node.js 12 runtime (runtime/node.exe in the packaged app) with its own MySQL 5.6, exactly as when
// started from the command line; this shell starts it, shows its pages and stops it cleanly.
const { app, BrowserWindow, Tray, Menu, ipcMain, shell, dialog, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const { spawn } = require('child_process');

// Built server: resources/server next to this shell; source tree: the IDE's Eagle Engine (eagle_IIMS/IDE/server).
const SERVER_ROOT = app.isPackaged ? path.join(process.resourcesPath, 'server') : path.resolve(__dirname, '..', '..', '..', 'IDE', 'server');
const NODE_EXE = app.isPackaged ? path.join(SERVER_ROOT, 'runtime', 'node.exe') : 'node';
const ASSETS = path.join(__dirname, 'assets');
const SMOKE = (process.argv.find((a) => a.indexOf('--smoke-test=') === 0) || '').slice('--smoke-test='.length);
// "<Name> Server.exe --stop": stops Eagle Engine and its MySQL cleanly and closes the open window, then exits.
const STOP = process.argv.indexOf('--stop') >= 0;

// A branded server (built by the Eagle IIMS IDE, Build & Publish) names itself after its solution and keeps its own window profile, so
// it runs beside other Eagle servers on the same computer.
const BRAND = (() => {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(SERVER_ROOT, 'provision', 'provision.json'), 'utf8'));
    if (p && p.format === 'eagle-provision' && p.name) {
      const icon = path.join(SERVER_ROOT, 'provision', 'icon.ico');
      return { name: String(p.name).slice(0, 60), id: String(p.id || p.name).replace(/[^A-Za-z0-9_.-]/g, '_'), icon: fs.existsSync(icon) ? icon : null };
    }
  } catch (e) { /* plain Eagle Engine */ }
  return null;
})();
const TITLE = BRAND ? BRAND.name + ' Server' : 'Eagle Engine';
const ICON_FILE = BRAND && BRAND.icon ? BRAND.icon : path.join(ASSETS, 'eagle.ico');
if (BRAND) app.setPath('userData', path.join(app.getPath('appData'), 'Eagle Servers', BRAND.id));

let win = null;
let splash = null;
let tray = null;
let supervisor = null;      // child process when this app started Eagle Engine
let consoleUrl = null;
let quitting = false;
let trayHintShown = false;
let startedByUs = false;

// ---- control channel: Eagle Engine's own client (src/core/control.js), addressed to SERVER_ROOT ----
const controlClient = require(path.join(SERVER_ROOT, 'src', 'core', 'control'));
function control(cmd, timeoutMs) { return controlClient.request(cmd, { root: SERVER_ROOT, timeoutMs: timeoutMs || 3000 }); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function httpOk(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 2000 }, (res) => { res.resume(); resolve(res.statusCode === 200); });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

function readConfig() {
  try { return JSON.parse(fs.readFileSync(path.join(SERVER_ROOT, 'config', 'server.json'), 'utf8')); } catch (e) { return {}; }
}
function configuredPort() { const c = readConfig(); return (c.general && c.general.consolePort) || 46100; }

// Last lines of today's Eagle Engine log file (the server writes JSON lines; times are UTC).
function readLogTail(n) {
  try {
    const c = readConfig();
    const dir = path.resolve(SERVER_ROOT, (c.paths && c.paths.logs) || 'logs');
    const file = path.join(dir, 'eagle-engine-' + new Date().toISOString().slice(0, 10) + '.log');
    const st = fs.statSync(file);
    const len = Math.min(st.size, 16384);
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, st.size - len);
    fs.closeSync(fd);
    return buf.toString('utf8').split(/\r?\n/).filter(Boolean).slice(-n).map((l) => {
      try { const r = JSON.parse(l); return r.ts.slice(11, 19) + ' ' + r.level.toUpperCase() + ' [' + r.module + '] ' + r.message; } catch (e) { return null; }
    }).filter(Boolean);
  } catch (e) { return []; }
}

// ---- splash / progress ----
let lastStatus = '';
function status(text) {
  if (text) lastStatus = text;
  if (splash && !splash.isDestroyed()) splash.webContents.send('status', { text: lastStatus, log: readLogTail(8) });
}

function createSplash() {
  splash = new BrowserWindow({
    width: 560, height: 360, frame: false, resizable: false, show: false, backgroundColor: '#050f22', icon: ICON_FILE,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false }
  });
  splash.loadFile(path.join(__dirname, 'splash.html'));
  splash.once('ready-to-show', () => { if (!SMOKE) splash.show(); });
}

// ---- server lifecycle ----
async function ensureServer() {
  let st = await control('status');
  if (st) {
    status('Eagle Engine is already running (pid ' + st.pid + '); connecting…');
  } else {
    if (!fs.existsSync(path.join(SERVER_ROOT, 'bin', 'eagle-engine.js'))) throw new Error('Eagle Engine files are missing: ' + SERVER_ROOT);
    status('Starting Eagle Engine and its MySQL 5.6 database…');
    // Detached: the server keeps running (and keeps its own log files) independent of this window process;
    // a later start of the app attaches to it through the control channel.
    supervisor = spawn(NODE_EXE, [path.join(SERVER_ROOT, 'bin', 'eagle-engine.js')], { cwd: SERVER_ROOT, windowsHide: true, detached: true, stdio: 'ignore' });
    startedByUs = true;
    supervisor.on('error', (e) => { lastStatus = 'Cannot start Eagle Engine: ' + e.message; supervisor = null; });
    supervisor.on('exit', (code) => {
      supervisor = null;
      if (!quitting) onServerGone(code);
    });
    supervisor.unref();
  }
  const until = Date.now() + 180000;
  while (Date.now() < until) {
    st = await control('status', 1500);
    if (st && st.state === 'running') {
      const port = (st.ports && st.ports.console) || configuredPort();
      const url = 'http://127.0.0.1:' + port + '/';
      if (await httpOk(url + 'api/health')) return url;
    }
    if (st) status(st.state === 'starting' ? 'Starting Eagle Engine services…' : 'Eagle Engine is ' + st.state + '…');
    else status(null);
    if (!st && startedByUs && supervisor === null) {
      const tail = readLogTail(12);
      const fatal = tail.filter((l) => / (FATAL|ERROR) \[/.test(l)).pop();
      throw new Error((fatal ? fatal.replace(/^\S+ \S+ \[[^\]]+\] /, '') : 'Eagle Engine stopped during startup.') + '\n\n' + tail.join('\n'));
    }
    await sleep(700);
  }
  throw new Error('Eagle Engine did not become ready within 3 minutes.\n\n' + readLogTail(12).join('\n'));
}

let goneShown = false;
function onServerGone(code) {
  if (win && !win.isDestroyed() && !goneShown) {
    goneShown = true;
    show();
    dialog.showMessageBox(win, { type: 'error', title: 'Eagle Engine', message: 'Eagle Engine has stopped (' + code + ').', detail: readLogTail(12).join('\n'), buttons: ['Close'] })
      .then(() => quit(false));
  }
}

// Notices when the server is stopped from elsewhere (eagle-engine --stop, crash give-up) while the window is open.
function watchServer() {
  let misses = 0;
  setInterval(async () => {
    if (quitting) return;
    const st = await control('status', 2000);
    misses = st ? 0 : misses + 1;
    if (misses === 3) onServerGone('not running');
  }, 5000);
}

async function stopServer() {
  const st = await control('stop', 3000);
  if (!st) return;
  const until = Date.now() + 90000;
  while (Date.now() < until) {
    await sleep(500);
    if (!(await control('status', 1000))) return;
  }
}

// ---- main window & tray ----
function createWindow() {
  win = new BrowserWindow({
    width: 1600, height: 960, minWidth: 1100, minHeight: 700, show: false, frame: false, backgroundColor: '#050f22',
    title: TITLE + ' - Eagle IIMS 2.0', icon: ICON_FILE,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false }
  });
  const origin = new URL(consoleUrl).origin;
  // The window only shows the local server's pages (its applications); anything else opens in the system browser.
  win.webContents.on('will-navigate', (e, url) => { if (new URL(url).origin !== origin) { e.preventDefault(); shell.openExternal(url); } });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.session.setPermissionRequestHandler((wc, perm, cb) => cb(false));
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
    if (tray && !trayHintShown) { trayHintShown = true; tray.displayBalloon({ iconType: 'info', title: 'Eagle Engine is still running', content: 'Eagle Engine keeps serving clients. Use the tray icon to open its window or exit.' }); }
  });
  win.once('ready-to-show', () => {
    if (splash && !splash.isDestroyed()) splash.destroy();
    if (SMOKE) win.show(); else { win.maximize(); win.show(); }
  });
  win.loadURL(consoleUrl);
}

function show() { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } }

function createTray() {
  tray = new Tray(BRAND && BRAND.icon ? nativeImage.createFromPath(BRAND.icon).resize({ width: 16, height: 16 }) : nativeImage.createFromPath(path.join(ASSETS, 'tray.png')));
  tray.setToolTip(TITLE + ' - Eagle IIMS 2.0');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open ' + TITLE, click: show },
    { label: 'Open in Web Browser', click: () => shell.openExternal(consoleUrl) },
    { type: 'separator' },
    { label: 'Restart Eagle Engine', click: async () => { await control('restart'); if (win) setTimeout(() => win.reload(), 6000); } },
    { label: 'Open Server Folder', click: () => shell.openPath(SERVER_ROOT) },
    { label: 'Open Logs Folder', click: () => shell.openPath(path.join(SERVER_ROOT, 'logs')) },
    { type: 'separator' },
    { label: 'Exit (stop Eagle Engine)', click: () => quit(true) }
  ]));
  tray.on('double-click', show);
}

async function quit(confirm) {
  if (quitting) return;
  if (confirm) {
    const r = await dialog.showMessageBox(win && win.isVisible() ? win : null, {
      type: 'question', title: 'Exit Eagle Engine', buttons: ['Stop Eagle Engine and exit', 'Cancel'], defaultId: 1, cancelId: 1,
      message: 'Stop Eagle Engine?', detail: 'Clients (the Eagle IIMS IDE and the web and Windows applications) are disconnected, running executions are saved for recovery and the MySQL database is shut down cleanly.'
    });
    if (r.response !== 0) return;
  }
  quitting = true;
  if (win && !win.isDestroyed()) win.hide();
  if (tray) tray.setToolTip(TITLE + ' - stopping…');
  await stopServer();
  if (tray) tray.destroy();
  app.exit(0);
}

// ---- IPC from the console window (title bar buttons) and splash ----
ipcMain.on('window', (e, action) => {
  const w = BrowserWindow.fromWebContents(e.sender);
  if (!w) return;
  if (action === 'minimize') w.minimize();
  if (action === 'maximize') { if (w.isMaximized()) w.unmaximize(); else w.maximize(); }
  if (action === 'close') w.close();
});

// ---- self test: start, capture the console, stop (used to verify a build) ----
async function smokeTest() {
  await new Promise((r) => { if (win.webContents.isLoading()) win.webContents.once('did-finish-load', r); else r(); });
  await sleep(2500);
  const img = await win.webContents.capturePage();
  fs.writeFileSync(SMOKE, img.toPNG());
  const title = await win.webContents.executeJavaScript('document.title');
  process.stdout.write('SMOKE OK ' + consoleUrl + ' title="' + title + '" screenshot=' + SMOKE + '\n');
  quitting = true;
  await stopServer();
  app.exit(0);
}

// ---- startup ----
// Own taskbar identity, so Windows shows Eagle Engine's icon (assets/eagle.ico) and not Electron's.
if (process.platform === 'win32') app.setAppUserModelId(BRAND ? 'EagleIIMS.Server.' + BRAND.id : 'EagleIIMS.EagleEngine');
// Waits until no Eagle Engine answers on the control channel (at most 2 minutes).
async function waitStopped() {
  const until = Date.now() + 120000;
  while (Date.now() < until && (await control('status', 1000))) await sleep(500);
}

if (!app.requestSingleInstanceLock()) {
  // Another window is open: it receives our arguments ("second-instance"). With --stop it stops the server
  // and exits; this process waits for that, so "<Name> Server.exe --stop" returns only when all is stopped.
  if (STOP) waitStopped().then(() => app.exit(0), () => app.exit(1));
  else app.quit();
} else if (STOP) {
  // No window is open: stop a server that runs on its own (started by a closed window or the command line).
  quitting = true;
  stopServer().then(() => app.exit(0), () => app.exit(1));
} else {
  app.on('second-instance', (e, argv) => { if (argv.indexOf('--stop') >= 0) quit(false); else show(); });
  app.on('window-all-closed', (e) => e.preventDefault());
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    createSplash();
    try {
      consoleUrl = await ensureServer();
    } catch (e) {
      if (splash && !splash.isDestroyed()) splash.hide();
      if (SMOKE) { process.stdout.write('SMOKE FAIL ' + e.message + '\n'); quitting = true; await stopServer(); app.exit(1); return; }
      await dialog.showMessageBox({ type: 'error', title: 'Eagle Engine', message: 'Eagle Engine could not be started', detail: e.message, buttons: ['Close'] });
      quitting = true;
      await stopServer();
      app.exit(1);
      return;
    }
    createTray();
    createWindow();
    watchServer();
    if (SMOKE) smokeTest().catch((e) => { process.stdout.write('SMOKE FAIL ' + e.message + '\n'); app.exit(1); });
  });
  // Windows shutdown / logoff: stop the server cleanly as well.
  app.on('before-quit', (e) => { if (!quitting) { e.preventDefault(); quit(false); } });
}
