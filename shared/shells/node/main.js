'use strict';
// Windows program built by the Eagle IIMS IDE from a Node project (shared/node/build/node-build.js), on Electron 22.
// eagle-node.json says what it is:
//   mode  desktop  a window showing the project's web interface
//         server   no window: the project's server keeps running, with an icon in the notification area
//   kind  server   the project's own server (its start script or main file)
//         next     a Next.js production server
//         static   a built website (served by this program)
// The project runs in a child process (run.js, Electron as Node.js 16), which reports the port it listens on.
const { app, BrowserWindow, Tray, Menu, shell, dialog, nativeImage } = require('electron');
const { fork } = require('child_process');
const path = require('path');
const fs = require('fs');

const conf = JSON.parse(fs.readFileSync(path.join(__dirname, 'eagle-node.json'), 'utf8'));
const SMOKE = process.env.EAGLE_NODE_SMOKE || ''; // tests: a file to write what started, then quit
let child = null; let win = null; let tray = null; let port = 0; let quitting = false;

if (!SMOKE && !app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } else if (port) shell.openExternal(url()); });

// Folder for logs and settings the user may change (port of a server program): next to the exe when writable.
function dataDir() {
  const exeDir = path.dirname(process.execPath);
  try { fs.accessSync(exeDir, fs.constants.W_OK); return exeDir; } catch (e) { return app.getPath('userData'); }
}
const host = () => (conf.mode === 'server' ? 'localhost' : '127.0.0.1');
const url = () => 'http://' + host() + ':' + port + (conf.path || '/');

function settings() {
  const f = path.join(dataDir(), 'server-settings.json');
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) {
    const s = { port: conf.port || 0, comment: 'port: 0 = the project\'s own port (or a free one); restart the program after a change' };
    if (conf.mode === 'server') { try { fs.writeFileSync(f, JSON.stringify(s, null, 1)); } catch (x) { /* read-only folder */ } }
    return s;
  }
}

function startProject() {
  return new Promise((resolve, reject) => {
    const logDir = path.join(dataDir(), 'logs'); fs.mkdirSync(logDir, { recursive: true });
    const log = fs.openSync(path.join(logDir, 'app.log'), 'a');
    const s = settings();
    const env = Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1', NODE_ENV: 'production', EAGLE_NODE_CONF: JSON.stringify(Object.assign({}, conf, { bind: conf.mode === 'server' ? '0.0.0.0' : '127.0.0.1' })) });
    if (s.port) env.PORT = String(s.port); else if (conf.mode === 'desktop' && !env.PORT) env.PORT = '0';
    child = fork(path.join(__dirname, 'run.js'), [], { cwd: path.join(__dirname, 'project'), env, execPath: process.execPath, stdio: ['ignore', log, log, 'ipc'], windowsHide: true });
    const timer = setTimeout(() => reject(new Error('The program did not start listening within 60 seconds (see ' + path.join(logDir, 'app.log') + ')')), 60000);
    child.on('message', (m) => { if (m && m.listening && !port) { port = m.listening; clearTimeout(timer); resolve(port); } if (m && m.error) { clearTimeout(timer); reject(new Error(m.error)); } });
    child.on('exit', (code) => { clearTimeout(timer); if (!port) reject(new Error('The program stopped (exit code ' + code + '); see ' + path.join(logDir, 'app.log'))); else if (!quitting) { quitting = true; app.quit(); } });
  });
}

function icon() { const f = path.join(__dirname, 'icon.png'); return fs.existsSync(f) ? nativeImage.createFromPath(f) : nativeImage.createEmpty(); }

function openWindow() {
  win = new BrowserWindow({ width: conf.width || 1280, height: conf.height || 800, title: conf.title, icon: icon(), autoHideMenuBar: true, show: !SMOKE,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  win.setMenuBarVisibility(false);
  // Links to other sites open in the browser.
  win.webContents.setWindowOpenHandler(({ url: u }) => { if (!u.startsWith('http://127.0.0.1:' + port)) { shell.openExternal(u); return { action: 'deny' }; } return { action: 'allow' }; });
  win.on('closed', () => { win = null; });
  return win.loadURL(url());
}

function openTray() {
  tray = new Tray(icon().resize({ width: 16, height: 16 }));
  tray.setToolTip(conf.title + ' · ' + url());
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open ' + url(), click: () => shell.openExternal(url()) },
    { label: 'Open logs folder', click: () => shell.openPath(path.join(dataDir(), 'logs')) },
    { type: 'separator' },
    { label: 'Exit (stops ' + conf.title + ')', click: () => { quitting = true; app.quit(); } }
  ]));
  tray.on('double-click', () => shell.openExternal(url()));
}

async function smoke() {
  const out = { mode: conf.mode, kind: conf.kind, port };
  try {
    if (win) {
      out.title = await win.webContents.executeJavaScript('document.title');
      out.text = await win.webContents.executeJavaScript('new Promise((r) => setTimeout(() => r(document.body ? document.body.innerText.slice(0, 2000) : ""), 1500))');
      out.canvas = await win.webContents.executeJavaScript('document.querySelectorAll("canvas").length');
    } else {
      const http = require('http');
      out.response = await new Promise((resolve) => http.get(url() + (conf.smokePath || ''), (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode, body: b.slice(0, 2000) })); }).on('error', (e) => resolve({ error: e.message })));
    }
  } catch (e) { out.error = e.message; }
  fs.writeFileSync(SMOKE, JSON.stringify(out, null, 1));
  quitting = true; app.quit();
}

app.on('window-all-closed', () => { if (conf.mode === 'desktop' && !quitting) { quitting = true; app.quit(); } });
app.on('will-quit', () => { if (child && !child.killed) { try { child.kill(); } catch (e) { /* already gone */ } } });

app.whenReady().then(async () => {
  try {
    await startProject();
    if (conf.mode === 'desktop') await openWindow(); else openTray();
    if (SMOKE) await smoke();
  } catch (e) {
    if (SMOKE) { fs.writeFileSync(SMOKE, JSON.stringify({ error: e.message })); app.exit(1); return; }
    dialog.showErrorBox(conf.title, e.message); quitting = true; app.quit();
  }
});
