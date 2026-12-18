'use strict';
// Eagle IIMS IDE (Electron 22, the last release supporting Windows 7): one program to develop a project package by
// package (Develop), to administer its users, roles, organisation and server (Administration) and to build it as a
// Windows exe or a web application (Build).
// The page (React, web/dist) reaches Eagle Engine, files and local hardware only through the narrow bridge in
// preload.js; every call is handled here. Business logic, data and permissions stay in Eagle Engine.
const { app, BrowserWindow, ipcMain, dialog, shell, session, Menu, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
// The Eagle Engine client shared by the desktop programs: eagle_IIMS/shared/node in the source tree, lib/ in the package.
const { EagleClient } = require(fs.existsSync(path.join(__dirname, 'lib', 'eagle-client.js')) ? './lib/eagle-client' : '../shared/node/eagle-client');
const modbus = require('./lib/modbus-probe');
// Application and server builds (eagle_IIMS/shared/node/build in the source tree, lib/build/ in the package).
const buildService = require(fs.existsSync(path.join(__dirname, 'lib', 'build', 'service.js')) ? './lib/build/service' : '../shared/node/build/service');
const nodeBuild = require(fs.existsSync(path.join(__dirname, 'lib', 'build', 'node-build.js')) ? './lib/build/node-build' : '../shared/node/build/node-build');
const androidBuild = require(fs.existsSync(path.join(__dirname, 'lib', 'build', 'android-build.js')) ? './lib/build/android-build' : '../shared/node/build/android-build');
const localServerLib = require('./lib/local-server');

const WEB_INDEX = path.join(__dirname, 'web', 'dist', 'index.html');
const ICON = path.join(__dirname, 'assets', 'ide.ico');
const SMOKE = (process.argv.find((a) => a.indexOf('--smoke-test=') === 0) || '').slice('--smoke-test='.length);
const API_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

let win = null;

// ---- settings (stored per Windows user) ----
const DEFAULTS = {
  server: { host: '127.0.0.1', apiPort: 46101 },
  lastUser: '',
  enterpriseId: null,
  map: { tileUrl: '', center: [31.23, 121.47], zoom: 4 },
  editor: { fontSize: 13, tabSize: 2 },
  recent: [],
  // Interface language: 'en' (English) or 'zh' (Chinese), chosen in the window (File › Settings, View, sign-in).
  language: 'en',
};
function settingsFile() { return path.join(app.getPath('userData'), 'ide-settings.json'); }
function loadSettings() {
  try {
    const s = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    const out = Object.assign({}, DEFAULTS, s, { server: Object.assign({}, DEFAULTS.server, s.server), map: Object.assign({}, DEFAULTS.map, s.map), editor: Object.assign({}, DEFAULTS.editor, s.editor) });
    delete out.ai; // the former AI Assistant's settings
    return out;
  } catch (e) { return JSON.parse(JSON.stringify(DEFAULTS)); }
}
let settings = null;
function saveSettings() { fs.mkdirSync(path.dirname(settingsFile()), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2)); }

// Local network address of this workstation (status bar "LAN").
function lanAddress() {
  const nets = os.networkInterfaces();
  for (const k of Object.keys(nets)) for (const n of nets[k] || []) if (n.family === 'IPv4' && !n.internal) return n.address;
  return '127.0.0.1';
}
// ---- the main process's own texts (tray, dialogs, messages to the window) in the interface language ----
const MAIN_ZH = {
  'Stop Eagle Engine': '停止 Eagle Engine', 'Cancel': '取消', 'Stop Eagle Engine on this computer?': '停止本机上的 Eagle Engine？',
  'Every client is disconnected (this IDE, the Windows and web applications, devices and integrations). Running executions are saved for recovery and MySQL is shut down cleanly.': '所有客户端都会断开连接（本 IDE、Windows 和 Web 应用程序、设备和集成）。正在运行的执行会被保存以便恢复，MySQL 会正常关闭。',
  'Stopping Eagle Engine…': '正在停止 Eagle Engine…', 'Restarting Eagle Engine…': '正在重启 Eagle Engine…', 'Eagle Engine is running': 'Eagle Engine 正在运行',
  'Starting Eagle Engine and its MySQL 5.6 database…': '正在启动 Eagle Engine 及其 MySQL 5.6 数据库…', 'Starting Eagle Engine services…': '正在启动 Eagle Engine 服务…',
  'No Eagle Engine installation was found on this computer': '在本机上未找到 Eagle Engine 安装',
  'Eagle Engine could not be started: ': 'Eagle Engine 无法启动：',
  'Eagle Engine did not become ready within 3 minutes.': 'Eagle Engine 未能在 3 分钟内就绪。',
  'Open Eagle IIMS IDE': '打开 Eagle IIMS IDE', 'Restart Eagle Engine': '重启 Eagle Engine', 'Open Server Folder': '打开服务器文件夹', 'Open Logs Folder': '打开日志文件夹',
  'Exit (stops Eagle Engine)': '退出（停止 Eagle Engine）', 'Stop Eagle Engine and exit': '停止 Eagle Engine 并退出', 'Stop Eagle Engine and exit?': '停止 Eagle Engine 并退出？',
  'Every client is disconnected; running executions are saved for recovery and MySQL is shut down cleanly.': '所有客户端都会断开连接；正在运行的执行会被保存以便恢复，MySQL 会正常关闭。',
  'Eagle Engine is still running': 'Eagle Engine 仍在运行', 'The Eagle IIMS IDE stays in the tray and keeps serving. Use its menu to open the IDE, or exit to stop Eagle Engine.': 'Eagle IIMS IDE 保留在通知区域并继续提供服务。可用其菜单打开 IDE，或退出以停止 Eagle Engine。',
  'Eagle Engine: running': 'Eagle Engine：运行中', 'Eagle Engine: stopped': 'Eagle Engine：已停止', 'File is larger than 50 MB': '文件大于 50 MB',
  'Import an Android Studio project (.zip)': '导入 Android Studio 项目（.zip）', 'Import an Android Studio project folder': '导入 Android Studio 项目文件夹',
  'Remove Android project': '删除 Android 项目', 'Remove': '删除', 'Remove the IDE\'s copy of this project and its APKs?': '删除 IDE 中此项目的副本及其 APK？',
  'The original project is not changed.': '原项目不会被更改。', 'Save the APK': '保存 APK', 'APK not found': '未找到 APK',
  'Import a Node project (.zip)': '导入 Node 项目（.zip）', 'Import a Node project folder': '导入 Node 项目文件夹',
  'Prepare offline: choose the project folder (with package-lock.json)': '离线准备：选择项目文件夹（含 package-lock.json）',
  'Import an offline pack (.zip)': '导入离线包（.zip）', 'Import an offline pack folder (.eagle-offline)': '导入离线包文件夹（.eagle-offline）',
  'Remove Node project': '删除 Node 项目', 'Remove the IDE\'s copy of this project and what was built from it?': '删除 IDE 中此项目的副本及其构建结果？',
  'Program not found': '未找到程序', 'Cut': '剪切', 'Copy': '复制', 'Paste': '粘贴', 'Select all': '全选',
  'Create the first administrator on the computer Eagle Engine runs on': '请在运行 Eagle Engine 的计算机上创建第一个管理员',
  'Close anyway': '仍然关闭', 'Keep editing': '继续编辑', 'This editor has unsaved changes. Close it anyway?': '此编辑器有未保存的更改。仍然关闭吗？'
};
const STATE_ZH = { starting: '启动中', running: '运行中', stopping: '停止中', restarting: '重启中', stopped: '已停止', paused: '已暂停' };
function T(en) {
  if (!settings || settings.language !== 'zh') return en;
  if (Object.prototype.hasOwnProperty.call(MAIN_ZH, en)) return MAIN_ZH[en];
  const m = /^Eagle Engine is (\w+)…$/.exec(en); if (m && STATE_ZH[m[1]]) return 'Eagle Engine ' + STATE_ZH[m[1]] + '…';
  const p = Object.keys(MAIN_ZH).find((k) => /[:：] $/.test(k) && en.indexOf(k) === 0); if (p) return MAIN_ZH[p] + en.slice(p.length);
  return en;
}

function publicSettings() { return Object.assign({}, settings, { lan: lanAddress(), host: os.hostname() }); }

// ---- Eagle Engine connection ----
let client = null;
function send(channel, data) { if (win && !win.isDestroyed()) win.webContents.send(channel, data); }
// Live messages reach the main window and every editor moved to a window of its own.
function sendAll(channel, data) { send(channel, data); popouts.forEach((w) => { if (!w.isDestroyed()) w.webContents.send(channel, data); }); }
function makeClient() {
  if (client) client.closeWs();
  client = new EagleClient({
    client: 'ide',
    host: settings.server.host, apiPort: Number(settings.server.apiPort) || 46101,
    onMessage: (m) => sendAll('ws:message', m),
    onState: (s) => sendAll('conn:state', s)
  });
}

// Calls come from the main window or from an editor window it opened (signing in and out only from the main window).
const MAIN_ONLY = ['auth:login', 'auth:mfa', 'auth:local', 'auth:setup', 'auth:logout', 'popout:open'];
function popoutOf(sender) { let found = null; popouts.forEach((w, id) => { if (!w.isDestroyed() && w.webContents === sender) found = id; }); return found; }
function handle(name, fn) {
  ipcMain.handle(name, async (e, arg) => {
    const fromMain = !!win && e.sender === win.webContents;
    if (!fromMain && (MAIN_ONLY.indexOf(name) >= 0 || popoutOf(e.sender) === null)) throw new Error('Not allowed');
    return fn(arg || {}, e.sender);
  });
}

// ---- Editors in windows of their own (View › Move editor to a new window) ----
// One window per tab, kept by tab id. Closing it (or "Back to the main window") returns the tab to the main window.
const popouts = new Map();
const MAX_POPOUTS = 8;
function cleanTab(t) {
  const s = (v, n) => String(v == null ? '' : v).slice(0, n);
  const tab = { id: s(t && t.id, 300), kind: s(t && t.kind, 60), ref: s(t && t.ref, 240), title: s(t && t.title, 200), icon: s(t && t.icon, 40) || 'file' };
  if (!tab.kind || tab.id !== tab.kind + ':' + tab.ref) throw new Error('Not an editor tab');
  return tab;
}
function openPopout(t) {
  const tab = cleanTab(t);
  const had = popouts.get(tab.id);
  if (had && !had.isDestroyed()) { if (had.isMinimized()) had.restore(); had.focus(); return { id: tab.id, existing: true }; }
  if (popouts.size >= MAX_POPOUTS) throw new Error('At most ' + MAX_POPOUTS + ' editor windows are open at a time');
  const b = win && !win.isDestroyed() ? win.getBounds() : { x: 80, y: 80, width: 1600, height: 960 };
  const w = new BrowserWindow({
    width: Math.min(1200, b.width), height: Math.min(820, b.height), x: b.x + 60 + popouts.size * 30, y: b.y + 60 + popouts.size * 30,
    minWidth: 640, minHeight: 420, backgroundColor: '#07101f', show: false, autoHideMenuBar: true,
    icon: fs.existsSync(ICON) ? ICON : undefined, title: tab.title + ' - Eagle IIMS IDE',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false }
  });
  w.setMenu(null);
  editMenu(w, T);
  w.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  w.on('page-title-updated', (e) => e.preventDefault());
  // Unsaved changes: the page asks to stay (beforeunload); the person decides.
  w.webContents.on('will-prevent-unload', (e) => {
    const c = dialog.showMessageBoxSync(w, { type: 'question', buttons: [T('Close anyway'), T('Keep editing')], defaultId: 1, cancelId: 1, title: tab.title, message: T('This editor has unsaved changes. Close it anyway?') });
    if (c === 0) e.preventDefault();
  });
  let focusMain = false;
  w.on('closed', () => {
    popouts.delete(tab.id);
    send('popout:docked', { tab, focus: focusMain });
    if (focusMain && win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
  });
  w.eagleDock = () => { focusMain = true; w.close(); };
  popouts.set(tab.id, w);
  w.once('ready-to-show', () => { if (SMOKE) w.showInactive(); else w.show(); });
  if (fs.existsSync(WEB_INDEX)) w.loadFile(WEB_INDEX, { hash: 'popout=' + encodeURIComponent(JSON.stringify(tab)) });
  return { id: tab.id, existing: false };
}
function closePopouts() { popouts.forEach((w) => { if (!w.isDestroyed()) w.destroy(); }); popouts.clear(); }

function registerIpc() {
  handle('settings:get', () => publicSettings());
  handle('settings:set', (patch) => {
    const serverChanged = patch.server && (patch.server.host !== settings.server.host || Number(patch.server.apiPort) !== Number(settings.server.apiPort));
    if (patch.server) settings.server = { host: String(patch.server.host || '127.0.0.1').slice(0, 191), apiPort: Number(patch.server.apiPort) || 46101 };
    ['map', 'editor'].forEach((k) => { if (patch[k]) settings[k] = Object.assign({}, settings[k], patch[k]); });
    if (patch.lastUser !== undefined) settings.lastUser = String(patch.lastUser).slice(0, 64);
    if (patch.enterpriseId !== undefined) settings.enterpriseId = patch.enterpriseId === null ? null : Number(patch.enterpriseId);
    if (Array.isArray(patch.recent)) settings.recent = patch.recent.slice(0, 12);
    if (patch.language !== undefined) { settings.language = patch.language === 'zh' ? 'zh' : 'en'; updateTray(); }
    saveSettings();
    if (serverChanged) makeClient();
    return publicSettings();
  });

  handle('server:identity', () => client.identity());
  // Eagle Engine servers on the local network that allow this computer (lib/discovery.js; off until a server turns it on).
  handle('server:discover', (a) => require('./lib/discovery').find({ port: Number(a.port) > 0 && Number(a.port) < 65536 ? Number(a.port) : 46109, timeoutMs: 1500 }));
  handle('auth:login', async (a) => {
    const r = await client.login(String(a.username || ''), String(a.password || ''));
    if (r.mfaRequired) return r;
    settings.lastUser = r.user.username; saveSettings();
    return r;
  });
  handle('auth:mfa', async (a) => {
    const r = await client.loginMfa(String(a.mfaToken || ''), String(a.code || ''));
    settings.lastUser = r.user.username; saveSettings();
    return r;
  });
  // Without a password when Eagle Engine runs on this computer: its key is read from that installation's secrets.
  // null: not offered (another computer, a different engine on this port, or turned off in the security policy).
  handle('auth:local', async () => {
    if (!isLocalHost(settings.server.host) || !(await locateLocal())) return null;
    if (Number(local.ports().api) !== Number(settings.server.apiPort)) return null;
    let secrets = null;
    try { secrets = JSON.parse(fs.readFileSync(path.join(local.root, 'config', 'secrets.json'), 'utf8')); } catch (e) { return null; }
    if (!secrets || !secrets.masterKey) return null;
    const r = await client.localLogin(secrets.masterKey);
    if (r) { settings.lastUser = r.user.username; saveSettings(); }
    return r;
  });
  // First-run setup (no users yet): only for Eagle Engine on this computer, which accepts it only from here.
  handle('auth:setup', async (a) => {
    if (!isLocalHost(settings.server.host)) throw new Error(T('Create the first administrator on the computer Eagle Engine runs on'));
    const r = await client.setup({ username: a.username, password: a.password, displayName: a.displayName, email: a.email });
    settings.lastUser = r.user.username; saveSettings();
    return r;
  });
  handle('auth:logout', () => { closePopouts(); return client.logout(); });
  handle('popout:open', (a) => openPopout(a.tab));
  handle('popout:list', () => Array.from(popouts.keys()));
  handle('popout:focus', (a) => { const w = popouts.get(String(a.id || '')); if (!w || w.isDestroyed()) return false; if (w.isMinimized()) w.restore(); w.focus(); return true; });
  // From an editor window: back to the main window, or an item it links to opened there.
  handle('popout:dock', (a, sender) => { const id = popoutOf(sender); if (id === null) return false; popouts.get(id).eagleDock(); return true; });
  handle('popout:openInMain', (a) => {
    const tab = cleanTab(a.tab);
    send('popout:open', { tab });
    if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
    return true;
  });
  // Test runs only: what each editor window shows; with click, a button of that window (by its text) is pressed first.
  if (SMOKE) handle('popout:probe', async (a) => {
    const w = a.click && popouts.get(String(a.id || ''));
    // The click runs after this call returns: it may close the window, and a closing window never answers.
    if (w) return w.webContents.executeJavaScript('(() => { const b = Array.from(document.querySelectorAll("button")).find((x) => x.innerText.trim() === ' + JSON.stringify(String(a.click)) + '); if (b) setTimeout(() => b.click(), 50); return !!b; })()');
    const read = (p) => Promise.race([p.webContents.executeJavaScript('document.body.innerText.slice(0, 2000)'), new Promise((r) => setTimeout(() => r(''), 3000))]).catch(() => '');
    return Promise.all(Array.from(popouts.entries()).filter(([, p]) => !p.isDestroyed()).map(async ([id, p]) => ({ id, title: p.getTitle(), text: await read(p) })));
  });
  // Test runs only: a screenshot of the main window into IDE_SMOKE_SHOTDIR (documentation pictures; tutorial).
  if (SMOKE) handle('smoke:shot', async (a) => {
    const dir = process.env.IDE_SMOKE_SHOTDIR; const name = String((a && a.name) || '').replace(/[^\w.-]+/g, '_');
    if (!dir || !name) return false;
    fs.mkdirSync(dir, { recursive: true });
    win.webContents.invalidate(); await new Promise((r) => setTimeout(r, 300));
    const img = await win.webContents.capturePage(); let png = img.isEmpty() ? null : img.toPNG();
    if (!png) { const dbg = win.webContents.debugger; if (!dbg.isAttached()) dbg.attach('1.3'); png = Buffer.from((await dbg.sendCommand('Page.captureScreenshot', { format: 'png', fromSurface: true })).data, 'base64'); }
    fs.writeFileSync(path.join(dir, name + '.png'), png);
    return true;
  });
  handle('auth:state', () => ({ loggedIn: !!client.token, user: client.user, ws: client.wsState, server: settings.server }));
  // Eagle Engine's QR code license, checked here (signature); its role
  // decides which studios the IDE opens.
  handle('license:status', () => client.checkLicense());

  // REST call to Eagle Engine: only /api/... paths and the usual methods.
  handle('api', async (a) => {
    const method = String(a.method || 'GET').toUpperCase();
    const p = String(a.path || '');
    if (API_METHODS.indexOf(method) < 0 || !/^\/api\/[^\s]*$/.test(p) || p.indexOf('..') >= 0) throw new Error('Invalid API call');
    return client.request(method, p, a.body, { contentType: a.contentType });
  });

  // Files chosen by the user in a dialog (export / import of packages, scripts, models, reports, backups).
  handle('file:save', async (a) => {
    const r = await dialog.showSaveDialog(win, { defaultPath: a.defaultName || 'export.json', filters: a.filters || [{ name: 'All files', extensions: ['*'] }] });
    if (r.canceled || !r.filePath) return { saved: false };
    fs.writeFileSync(r.filePath, a.base64 ? Buffer.from(a.content, 'base64') : String(a.content));
    return { saved: true, path: r.filePath };
  });
  // Binary download from Eagle Engine (backups) straight into a file the user chose.
  handle('file:download', async (a) => {
    const p = String(a.path || '');
    if (!/^\/api\/[^\s]*$/.test(p) || p.indexOf('..') >= 0) throw new Error('Invalid API call');
    const r = await dialog.showSaveDialog(win, { defaultPath: a.defaultName || 'download', filters: a.filters || [{ name: 'All files', extensions: ['*'] }] });
    if (r.canceled || !r.filePath) return { saved: false };
    const out = await client.download(p, r.filePath);
    return { saved: true, path: r.filePath, bytes: out.bytes };
  });
  handle('file:open', async (a) => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: a.filters || [{ name: 'All files', extensions: ['*'] }] });
    if (r.canceled || !r.filePaths.length) return { opened: false };
    const st = fs.statSync(r.filePaths[0]);
    if (st.size > 50 * 1024 * 1024) throw new Error(T('File is larger than 50 MB'));
    return { opened: true, path: r.filePaths[0], name: path.basename(r.filePaths[0]), content: fs.readFileSync(r.filePaths[0], 'utf8') };
  });

  // Report output: renders the given HTML in a hidden window and saves it as PDF.
  handle('pdf:save', async (a) => {
    const r = await dialog.showSaveDialog(win, { defaultPath: (a.fileName || 'report') + '.pdf', filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (r.canceled || !r.filePath) return { saved: false };
    const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, javascript: false } });
    try {
      await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(String(a.html || '')));
      // Page header / footer bands repeat on every page; they are plain text, escaped here.
      const esc = (s) => String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      const band = (left, right) => '<div style="font-size:8px;font-family:Segoe UI,Arial,sans-serif;color:#667;width:100%;padding:0 12mm;display:flex;justify-content:space-between"><span>' + left + '</span><span>' + right + '</span></div>';
      const head = a.pageHeader ? band(esc(a.pageHeader), '') : '';
      const foot = a.pageFooter || a.pageNumbers ? band(esc(a.pageFooter), a.pageNumbers ? 'Page <span class="pageNumber"></span> of <span class="totalPages"></span>' : '') : '';
      const mm = (v, d) => { const n = Number(v); return (isFinite(n) && n >= 0 && n <= 60 ? n : d) / 25.4; };
      const m = a.margins || {};
      const pdf = await w.webContents.printToPDF({
        printBackground: true, landscape: !!a.landscape,
        pageSize: ['A3', 'A4', 'A5', 'Letter', 'Legal'].indexOf(a.pageSize) >= 0 ? a.pageSize : 'A4',
        margins: { top: mm(m.top, head ? 18 : 12), bottom: mm(m.bottom, foot ? 18 : 12), left: mm(m.left, 12), right: mm(m.right, 12) },
        displayHeaderFooter: !!(head || foot), headerTemplate: head || '<span></span>', footerTemplate: foot || '<span></span>'
      });
      fs.writeFileSync(r.filePath, pdf);
      return { saved: true, path: r.filePath, bytes: pdf.length };
    } finally { w.destroy(); }
  });

  handle('modbus:read', (a) => modbus.read(a));


  // ---- Build: the Windows exe and web editions of an application, publishing on the local network, and the branded
  // Eagle Engine output with the project's packages.
  const builds = buildService({ mode: 'release', app, dialog, shell, win: () => win, send, settings: () => settings, save: saveSettings, client: () => client, android: () => android });
  Object.keys(builds).forEach((n) => handle(n, builds[n]));

  // ---- Android APK: Android Studio projects imported and built offline with the toolchain carried next to Eagle Engine
  // (resources/server/android; IDE/server/android in the source tree). Imported copies and APKs: Documents\Eagle Apps\Android.
  const apkLines = {}; let apkFlush = null;
  const android = androidBuild({
    roots: [app.isPackaged ? path.join(process.resourcesPath, 'server') : null, path.join(__dirname, 'server')],
    workspace: path.join(app.getPath('documents'), 'Eagle Apps', 'Android'), home: path.join(app.getPath('userData'), 'android'),
    // Gradle writes thousands of lines: sent to the page in batches.
    log: (id, line) => { (apkLines[id] = apkLines[id] || []).push(line); if (!apkFlush) apkFlush = setTimeout(() => { apkFlush = null; Object.keys(apkLines).forEach((k) => { send('android:log', { id: k, lines: apkLines[k] }); delete apkLines[k]; }); }, 150); },
    progress: (id, text) => send('android:progress', { id, text })
  });
  handle('android:toolchain', () => android.toolchain());
  handle('android:list', () => android.list());
  handle('android:import', async (a) => {
    let from = a.path || null;
    if (!from) {
      const zipped = a.kind === 'zip';
      const r = await dialog.showOpenDialog(win, zipped
        ? { title: T('Import an Android Studio project (.zip)'), properties: ['openFile'], filters: [{ name: 'Zip', extensions: ['zip'] }] }
        : { title: T('Import an Android Studio project folder'), properties: ['openDirectory'] });
      if (r.canceled || !r.filePaths.length) return null;
      from = r.filePaths[0];
    }
    return android.importProject(from, a.name);
  });
  handle('android:build', (a) => android.build(String(a.id), a.variant));
  handle('android:remove', async (a) => {
    const p = android.get(String(a.id));
    const r = await dialog.showMessageBox(win, { type: 'warning', title: T('Remove Android project'), buttons: [T('Remove'), T('Cancel')], defaultId: 1, cancelId: 1,
      message: T('Remove the IDE\'s copy of this project and its APKs?'), detail: p.name + '\n' + T('The original project is not changed.') });
    if (r.response !== 0) return false;
    return android.remove(p.id);
  });
  handle('android:show', (a) => { const f = String(a.path || ''); const known = android.list().some((p) => path.resolve(f).indexOf(path.dirname(p.dir) + path.sep) === 0); if (known && fs.existsSync(f)) shell.showItemInFolder(f); return known; });
  handle('android:saveApk', async (a) => {
    const f = String(a.path || ''); if (!android.list().some((p) => path.resolve(f).indexOf(path.dirname(p.dir) + path.sep) === 0) || !fs.existsSync(f)) throw new Error(T('APK not found'));
    const r = await dialog.showSaveDialog(win, { title: T('Save the APK'), defaultPath: path.join(app.getPath('documents'), path.basename(f)), filters: [{ name: 'Android APK', extensions: ['apk'] }] });
    if (r.canceled || !r.filePath) return null;
    fs.copyFileSync(f, r.filePath); return r.filePath;
  });

  // ---- Node app: Node.js projects (Express, Next.js, Vite, three.js, ...) imported and built offline into a website folder,
  // a desktop exe or a server exe, with packages from offline stores (the IDE's resources/server/node-store, packs).
  const nodeLines = {}; let nodeFlush = null;
  const nodeb = nodeBuild({
    roots: [app.isPackaged ? path.join(process.resourcesPath, 'server') : null, path.join(__dirname, 'server')],
    workspace: path.join(app.getPath('documents'), 'Eagle Apps', 'Node'), home: path.join(app.getPath('userData'), 'node'),
    log: (id, line) => { (nodeLines[id] = nodeLines[id] || []).push(line); if (!nodeFlush) nodeFlush = setTimeout(() => { nodeFlush = null; Object.keys(nodeLines).forEach((k) => { send('node:log', { id: k, lines: nodeLines[k] }); delete nodeLines[k]; }); }, 150); },
    progress: (id, text) => send('node:progress', { id, text })
  });
  const nodeKnown = (f) => nodeb.list().some((p) => path.resolve(f).indexOf(path.dirname(p.dir) + path.sep) === 0);
  handle('node:toolchain', () => nodeb.toolchain());
  handle('node:list', () => nodeb.list());
  handle('node:import', async (a) => {
    let from = a.path || null;
    if (!from) {
      const r = await dialog.showOpenDialog(win, a.kind === 'zip'
        ? { title: T('Import a Node project (.zip)'), properties: ['openFile'], filters: [{ name: 'Zip', extensions: ['zip'] }] }
        : { title: T('Import a Node project folder'), properties: ['openDirectory'] });
      if (r.canceled || !r.filePaths.length) return null;
      from = r.filePaths[0];
    }
    return nodeb.importProject(from, a.name);
  });
  handle('node:refresh', (a) => nodeb.refresh(String(a.id)));
  handle('node:build', (a) => nodeb.build(String(a.id), { outputs: Array.isArray(a.outputs) ? a.outputs.map(String) : null, title: a.title ? String(a.title) : null, version: a.version ? String(a.version) : null, port: Number(a.port) || 0 }));
  handle('node:prepare', async () => {
    const r = await dialog.showOpenDialog(win, { title: T('Prepare offline: choose the project folder (with package-lock.json)'), properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths.length) return null;
    return nodeb.prepareOffline(r.filePaths[0], (t) => send('node:progress', { id: 'prepare', text: t }));
  });
  handle('node:importPack', async (a) => {
    const r = await dialog.showOpenDialog(win, a.kind === 'zip'
      ? { title: T('Import an offline pack (.zip)'), properties: ['openFile'], filters: [{ name: 'Zip', extensions: ['zip'] }] }
      : { title: T('Import an offline pack folder (.eagle-offline)'), properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths.length) return null;
    return nodeb.importPack(r.filePaths[0]);
  });
  handle('node:remove', async (a) => {
    const p = nodeb.get(String(a.id));
    const r = await dialog.showMessageBox(win, { type: 'warning', title: T('Remove Node project'), buttons: [T('Remove'), T('Cancel')], defaultId: 1, cancelId: 1,
      message: T('Remove the IDE\'s copy of this project and what was built from it?'), detail: p.name + '\n' + T('The original project is not changed.') });
    if (r.response !== 0) return false;
    return nodeb.remove(p.id);
  });
  handle('node:show', (a) => { const f = String(a.path || ''); const known = nodeKnown(f); if (known && fs.existsSync(f)) shell.showItemInFolder(f); return known; });
  handle('node:open', (a) => { const f = String(a.path || ''); if (!nodeKnown(f) || !/\.exe$/i.test(f) || !fs.existsSync(f)) throw new Error(T('Program not found')); require('child_process').spawn(f, [], { cwd: path.dirname(f), detached: true, stdio: 'ignore' }).unref(); return true; });

  // Clipboard through Electron (the window's own clipboard permission is refused): Copy buttons, spreadsheet paste.
  handle('clipboard:write', (a) => { clipboard.writeText(String((a && a.text) || '')); return true; });
  handle('clipboard:read', () => clipboard.readText());
  handle('shell:openServer', () => shell.openExternal('http://' + settings.server.host + ':' + ((Number(settings.server.apiPort) || 46101) - 1) + '/'));

  // ---- the Eagle Engine of this computer (Server section) ----
  handle('local:status', async () => {
    await locateLocal();
    const base = { found: !!local, progress: localProgress };
    if (!local) return base;
    const st = await local.status();
    // Whether the IDE is connected to this server (its API port on this computer).
    const h = String(settings.server.host || '').toLowerCase();
    st.connected = (h === '127.0.0.1' || h === 'localhost' || h === os.hostname().toLowerCase()) && Number(settings.server.apiPort) === Number(st.ports.api);
    return Object.assign(base, st);
  });
  handle('local:start', async () => { await locateLocal(); if (!local) throw new Error(T('No Eagle Engine installation was found on this computer')); const st = await local.start(progressOf); updateTray(); return st; });
  handle('local:stop', async () => {
    await locateLocal(); if (!local) throw new Error(T('No Eagle Engine installation was found on this computer'));
    const r = await dialog.showMessageBox(win, { type: 'warning', title: T('Stop Eagle Engine'), buttons: [T('Stop Eagle Engine'), T('Cancel')], defaultId: 1, cancelId: 1, message: T('Stop Eagle Engine on this computer?'), detail: T('Every client is disconnected (this IDE, the Windows and web applications, devices and integrations). Running executions are saved for recovery and MySQL is shut down cleanly.') });
    if (r.response !== 0) return local.status();
    progressOf('Stopping Eagle Engine…');
    const st = await local.stop(); progressOf(st.running ? T('Eagle Engine is still running') : 'Eagle Engine stopped'); updateTray(); return st;
  });
  handle('local:restart', async () => { await locateLocal(); if (!local) throw new Error(T('No Eagle Engine installation was found on this computer')); progressOf('Restarting Eagle Engine…'); const st = await local.restart(); progressOf('Eagle Engine is running'); return st; });
  handle('local:log', async (a) => { await locateLocal(); return local ? local.logTail(Math.min(500, Number(a.n) || 60)) : []; });
  handle('local:open', async (a) => {
    await locateLocal(); if (!local) return false;
    const c = local.config();
    const dir = a.what === 'logs' ? path.resolve(local.root, (c.paths && c.paths.logs) || 'logs') : local.root;
    await shell.openPath(dir); return true;
  });
  handle('exec:watch', (a) => { if (client && client.watchExecution) client.watchExecution(Number(a.id), !!a.on); return true; });

  ipcMain.on('window', (e, cmd) => {
    const pid = popoutOf(e.sender);
    if (pid !== null) { const w = popouts.get(pid); if (cmd === 'close') w.close(); else if (cmd === 'minimize') w.minimize(); else if (cmd === 'devtools') w.webContents.toggleDevTools(); return; }
    if (!win || e.sender !== win.webContents) return;
    if (cmd === 'minimize') win.minimize();
    else if (cmd === 'maximize') { if (win.isMaximized()) win.unmaximize(); else win.maximize(); }
    else if (cmd === 'close') win.close();
    else if (cmd === 'devtools') win.webContents.toggleDevTools();
    else if (cmd === 'reload') win.webContents.reload();
    else if (cmd === 'fullscreen') win.setFullScreen(!win.isFullScreen());
  });
  // Web Serial: the page shows its own port list, then answers with the chosen port id.
  ipcMain.on('serial:pick', (e, portId) => { if (pendingSerial) { const cb = pendingSerial; pendingSerial = null; cb(portId || ''); } });
}

let pendingSerial = null;

function setupSession() {
  const ses = session.defaultSession;
  const own = (url) => /^file:/.test(url || '');
  // Camera (getUserMedia) and serial ports are allowed for the IDE's own page only.
  ses.setPermissionRequestHandler((wc, permission, cb, details) => cb(own(details.requestingUrl || wc.getURL()) && ['media', 'serial'].indexOf(permission) >= 0));
  ses.setPermissionCheckHandler((wc, permission, origin) => ['media', 'serial'].indexOf(permission) >= 0 && (origin === 'file:///' || own(origin) || origin === 'null' || !origin));
  ses.setDevicePermissionHandler((d) => d.deviceType === 'serial');
  ses.on('select-serial-port', (event, ports, wc, callback) => {
    event.preventDefault();
    if (pendingSerial) pendingSerial('');
    pendingSerial = callback;
    send('serial:ports', ports.map((p) => ({ portId: p.portId, portName: p.portName, displayName: p.displayName || p.portName, vendorId: p.vendorId, productId: p.productId, serialNumber: p.serialNumber })));
  });
  // Nothing from the network is loaded into the IDE itself.
  ses.webRequest.onBeforeRequest((d, cb) => {
    const u = d.url;
    const allowed = /^(file|data|blob|devtools|chrome-extension):/.test(u) || (settings.map.tileUrl && d.resourceType === 'image' && /^https?:/.test(u));
    cb({ cancel: !allowed });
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

// ---- the Eagle Engine of this computer ----
// The IDE's own engine (lib/local-server.js engineRoot): started with the IDE when the IDE works on this computer, kept
// running while the IDE is open or in the tray, stopped when the IDE exits.
let local = null; let localProgress = '';
let tray = null; let quitting = false; let trayHint = false;
async function locateLocal() {
  if (local) return local;
  const root = await localServerLib.engineRoot({ resourcesPath: app.isPackaged ? process.resourcesPath : null, sourceRoot: app.isPackaged ? null : path.resolve(__dirname, '..') });
  local = root ? new localServerLib.LocalServer(root) : null;
  return local;
}
function progressOf(text) { text = T(text); localProgress = text; send('local:progress', { text, ts: Date.now() }); }
// Working against this computer: use the API port its Eagle Engine is configured with.
function followLocalPort() {
  const api = Number(local.ports().api);
  if (!api || api === Number(settings.server.apiPort)) return;
  settings.server = Object.assign({}, settings.server, { apiPort: api });
  saveSettings(); makeClient();
}
function isLocalHost(h) { const x = String(h || '').toLowerCase(); return x === '127.0.0.1' || x === 'localhost' || x === os.hostname().toLowerCase(); }
async function apiAnswers() {
  return new Promise((resolve) => {
    const req = require('http').get({ host: settings.server.host, port: Number(settings.server.apiPort) || 46101, path: '/api/health', timeout: 2000 }, (res) => { res.resume(); resolve(res.statusCode === 200); });
    req.on('error', () => resolve(false)); req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}
// At start: the IDE works against Eagle Engine on this computer and nothing answers there: start it.
async function autoStartLocal() {
  if (SMOKE || !isLocalHost(settings.server.host)) return;
  if (await locateLocal()) followLocalPort();
  if (await apiAnswers()) return;
  if (!local) return;
  try { await local.start(progressOf); updateTray(); } catch (e) { progressOf('Eagle Engine could not be started: ' + e.message.split('\n')[0]); }
}
// Tray icon while the engine runs; when the window is closed the IDE stays in the tray and keeps serving, until Exit.
function updateTray() {
  if (SMOKE || !local) return;
  const { Tray, nativeImage } = require('electron');
  if (!tray) {
    const png = path.join(__dirname, 'assets', 'ide.png');
    tray = new Tray(nativeImage.createFromPath(fs.existsSync(png) ? png : ICON).resize({ width: 16, height: 16 }));
    tray.on('double-click', showWindow);
  }
  tray.setToolTip('Eagle IIMS IDE · Eagle Engine on this computer');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: T('Open Eagle IIMS IDE'), click: showWindow },
    { type: 'separator' },
    { label: T('Restart Eagle Engine'), click: () => { if (local) local.restart().catch(() => undefined); } },
    { label: T('Open Server Folder'), click: () => local && shell.openPath(local.root) },
    { label: T('Open Logs Folder'), click: () => local && shell.openPath(path.join(local.root, 'logs')) },
    { type: 'separator' },
    { label: T('Exit (stops Eagle Engine)'), click: () => quitIde(true) }
  ]));
}
function showWindow() { if (!win) createWindow(); else { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } }
async function quitIde(stopServer, noAsk) {
  if (quitting) return;
  if (stopServer && local && !noAsk) {
    const r = await dialog.showMessageBox(win && win.isVisible() ? win : null, { type: 'warning', title: T('Stop Eagle Engine'), buttons: [T('Stop Eagle Engine and exit'), T('Cancel')], defaultId: 1, cancelId: 1, message: T('Stop Eagle Engine and exit?'), detail: T('Every client is disconnected; running executions are saved for recovery and MySQL is shut down cleanly.') });
    if (r.response !== 0) return;
  }
  quitting = true;
  if (win && !win.isDestroyed()) win.hide();
  if (stopServer && local) { if (tray) tray.setToolTip('Eagle IIMS IDE · stopping Eagle Engine…'); await local.stop(); }
  if (tray) tray.destroy();
  if (client) await client.logout().catch(() => undefined);
  app.exit(0);
}

// Splash screen while the IDE window loads (not in the smoke test); closed when the window is shown.
let splash = null;
function showSplash() {
  const file = path.join(__dirname, 'assets', 'splash.html');
  if (SMOKE || !fs.existsSync(file)) return;
  splash = new BrowserWindow({ width: 780, height: 310, frame: false, resizable: false, movable: true, skipTaskbar: true, alwaysOnTop: true, center: true, show: false,
    backgroundColor: '#111d2e', icon: fs.existsSync(ICON) ? ICON : undefined, webPreferences: { sandbox: true, contextIsolation: true, javascript: false } });
  splash.once('ready-to-show', () => { if (splash) splash.show(); });
  splash.on('closed', () => { splash = null; });
  splash.loadFile(file);
  setTimeout(closeSplash, 20000); // never outlive a window that failed to load
}
function closeSplash() { if (splash && !splash.isDestroyed()) splash.destroy(); splash = null; }

function createWindow() {
  const shownAt = Date.now() + 1500; // the splash stays at least this long
  win = new BrowserWindow({
    width: 1600, height: 960, minWidth: 1100, minHeight: 680, frame: false, backgroundColor: '#07101f', show: false,
    icon: fs.existsSync(ICON) ? ICON : undefined, title: 'Eagle IIMS IDE',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false }
  });
  editMenu(win, T);
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('maximize', () => send('window:state', { maximized: true }));
  win.on('unmaximize', () => send('window:state', { maximized: false }));
  win.once('ready-to-show', () => {
    if (SMOKE) return;
    setTimeout(() => { if (!win) return; win.maximize(); win.show(); closeSplash(); }, splash ? Math.max(0, shownAt - Date.now()) : 0);
  });
  win.on('close', (e) => {
    if (quitting || SMOKE || !tray || !local) return;
    // Eagle Engine runs on this computer: keep the IDE in the tray (the server serves clients either way).
    e.preventDefault(); win.hide();
    if (!trayHint) { trayHint = true; tray.displayBalloon({ iconType: 'info', title: T('Eagle Engine is still running'), content: T('The Eagle IIMS IDE stays in the tray and keeps serving. Use its menu to open the IDE, or exit to stop Eagle Engine.') }); }
  });
  win.on('closed', () => { win = null; closePopouts(); });
  if (!fs.existsSync(WEB_INDEX)) {
    win.loadURL('data:text/html,<body style="background:#07101f;color:#cfe;font:14px Segoe UI;padding:40px">Eagle IIMS IDE is not built. Run: npm run build</body>');
  } else win.loadFile(WEB_INDEX);
  if (SMOKE) runSmoke();
}

// Smoke test of the packaged app: the page must load, render the shell and reach the bridge.
// With IDE_SMOKE_USER / IDE_SMOKE_PASS it also signs in and walks through every studio, administration page and
// build page, and every item they list, reporting error boxes and page errors (used by test/run.js against an
// isolated Eagle Engine).
const WALK = `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const visible = () => Array.from(document.querySelectorAll('.editor-pane')).find((p) => p.style.display !== 'none');
  const closeModals = () => document.querySelectorAll('.modal-head .x').forEach((b) => b.click());
  const report = { studios: [], sub: [], tabs: [], errors: [] };
  const check = (where) => {
    const p = visible(); if (!p) { report.errors.push(where + ': no visible editor'); return; }
    p.querySelectorAll('.error-box, .adm .error, .srv .error-text').forEach((e) => { if (e.offsetParent) report.errors.push(where + ': ' + e.innerText.trim()); });
    if (!p.innerText.trim()) report.errors.push(where + ': empty page ' + p.innerHTML.replace(/\\s+/g, ' ').slice(0, 400));
  };
  for (let wait = 0; !document.querySelector('.studio-nav') && wait < 50; wait++) await sleep(200);
  const nav = Array.from(document.querySelectorAll('.studio-nav button'));
  for (const b of nav) {
    const name = b.textContent.trim() || b.title;
    console.log('[walk] ' + name);
    b.click(); await sleep(1500);
    check('page ' + name); report.studios.push(name);
    const subTabs = Array.from(visible().querySelectorAll('.hardware > .tabs button, .hub > .tabs button'));
    for (const t of subTabs.slice(1)) { t.click(); await sleep(900); check('page ' + name + ' / ' + t.textContent.trim()); report.sub.push(name + ' / ' + t.textContent.trim()); }
    if (subTabs.length) { subTabs[0].click(); await sleep(300); }
    if (b.dataset.group !== 'develop') continue;
    const rows = Array.from(visible().querySelectorAll('tr.clickable'));
    for (const r of rows) { r.click(); await sleep(1800); for (let w = 0; w < 30; w++) { const p = visible(); if (p && p.innerText.trim()) break; await sleep(200); } check('item ' + r.innerText.replace(/\\s+/g, ' ').slice(0, 60)); report.tabs.push(r.innerText.replace(/\\s+/g, ' ').slice(0, 60)); closeModals(); b.click(); await sleep(300); }
  }
  return report;
})()`;

function runSmoke() {
  const out = (o) => { fs.writeFileSync(SMOKE, JSON.stringify(o)); app.exit(o.ok ? 0 : 1); };
  const walk = !!process.env.IDE_SMOKE_USER;
  const t = setTimeout(() => out({ ok: false, error: 'timeout' }), walk ? 1800000 : process.env.IDE_SMOKE_SCRIPT ? (Number(process.env.IDE_SMOKE_TIMEOUT) || 180000) : 30000);
  const pageErrors = [];
  win.webContents.on('console-message', (e, level, message, line, source) => {
    if (level >= 3) pageErrors.push(message + ' (' + path.basename(source || '') + ':' + line + ')');
    // IDE_SMOKE_TRACE=<file>: every console line of the page, with the time (where a walk stops, and why).
    if (process.env.IDE_SMOKE_TRACE) fs.appendFileSync(process.env.IDE_SMOKE_TRACE, new Date().toISOString().slice(11, 19) + ' L' + level + ' ' + message + '\n');
  });
  win.webContents.on('render-process-gone', (e, d) => { pageErrors.push('Renderer gone: ' + d.reason); if (process.env.IDE_SMOKE_TRACE) fs.appendFileSync(process.env.IDE_SMOKE_TRACE, 'RENDERER GONE ' + d.reason + '\n'); });
  win.webContents.on('unresponsive', () => { if (process.env.IDE_SMOKE_TRACE) fs.appendFileSync(process.env.IDE_SMOKE_TRACE, new Date().toISOString().slice(11, 19) + ' PAGE UNRESPONSIVE\n'); });
  win.webContents.once('did-finish-load', async () => {
    try {
      await new Promise((r) => setTimeout(r, 1500));
      const r = await win.webContents.executeJavaScript('({ title: document.title, root: !!document.querySelector(".app, .login"), bridge: typeof window.eagleide === "object", text: document.body.innerText.slice(0, 200) })');
      let walkReport = null;
      if (walk && process.env.IDE_SMOKE_SHOTS) await screenshots(process.env.IDE_SMOKE_SHOTS);
      if (walk && process.env.IDE_SMOKE_LOOKS) await lookShots(process.env.IDE_SMOKE_LOOKS);
      if (walk) walkReport = await win.webContents.executeJavaScript(WALK);
      let scenarios = null;
      // Without IDE_SMOKE_USER the script runs on the sign-in page (test/first-run-scenario.js).
      if (process.env.IDE_SMOKE_SCRIPT) {
        win.setSize(1600, 960); win.showInactive(); // real layout, so pointer coordinates and sizes are meaningful
        if (walk) await win.webContents.executeJavaScript('document.querySelector(".etab .x") && Array.from(document.querySelectorAll(".etab .x")).forEach((b) => b.click())');
        // Test runs only: steps that need the signed-in user's password (e.g. My account) read it here.
        if (process.env.IDE_SMOKE_PASS) await win.webContents.executeJavaScript('window.__smokePass = ' + JSON.stringify(process.env.IDE_SMOKE_PASS));
        scenarios = await win.webContents.executeJavaScript(fs.readFileSync(process.env.IDE_SMOKE_SCRIPT, 'utf8'));
      }
      clearTimeout(t);
      const ok = r.root && r.bridge && (!walk || (walkReport.errors.length === 0 && pageErrors.length === 0 && walkReport.studios.length > 20)) && (!scenarios || scenarios.failed === 0);
      out({ ok, page: r, walk: walkReport, scenarios, pageErrors, electron: process.versions.electron, chrome: process.versions.chrome });
    } catch (e) { clearTimeout(t); out({ ok: false, error: e.message, pageErrors }); }
  });
}

// Screenshot of every page of the rail and of the first item of each Develop studio (visual review of a build).
async function screenshots(dir) {
  fs.mkdirSync(dir, { recursive: true });
  win.setSize(1600, 960); win.showInactive();
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // An inactive window may not have painted yet: force a repaint and retry while the capture is empty.
  const shot = async (name) => {
    let img = null;
    for (let i = 0; i < 4 && (!img || img.isEmpty()); i++) { if (i) { win.webContents.invalidate(); await wait(400); } img = await win.webContents.capturePage(); }
    let png = img.isEmpty() ? null : img.toPNG();
    // A covered window (or a locked screen) does not paint: ask the renderer itself through the DevTools protocol.
    if (!png) {
      try {
        const dbg = win.webContents.debugger;
        if (!dbg.isAttached()) dbg.attach('1.3');
        const r = await dbg.sendCommand('Page.captureScreenshot', { format: 'png', fromSurface: true });
        png = Buffer.from(r.data, 'base64');
      } catch (e) { png = Buffer.alloc(0); }
    }
    if (process.env.IDE_SMOKE_TRACE) fs.appendFileSync(process.env.IDE_SMOKE_TRACE, new Date().toISOString().slice(11, 19) + ' shot ' + name + (img.isEmpty() ? ' (devtools ' + png.length + ' bytes)' : '') + '\n');
    fs.writeFileSync(path.join(dir, name + '.png'), png);
  };
  await wait(1500); await shot('00-start');
  const n = await win.webContents.executeJavaScript('document.querySelectorAll(".studio-nav button").length');
  for (let i = 0; i < n; i++) {
    const info = await win.webContents.executeJavaScript('(() => { const b = document.querySelectorAll(".studio-nav button")[' + i + ']; b.click(); return { label: b.textContent.trim() || b.title, group: b.dataset.group }; })()');
    const label = String(i + 1).padStart(2, '0') + '-' + info.group + '-' + info.label.replace(/[^A-Za-z]+/g, '_');
    await wait(1500); await shot(label);
    if (info.group !== 'develop') continue;
    const opened = await win.webContents.executeJavaScript('(() => { const p = Array.from(document.querySelectorAll(".editor-pane")).find((x) => x.style.display !== "none"); const r = p && p.querySelector("tr.clickable"); if (r) { r.click(); return true; } return false; })()');
    if (opened) { await wait(2500); await shot(label + '-item'); }
  }
}

// IDE_SMOKE_LOOKS=<folder>: a few pages in every colour theme and layout (visual review of File › Settings › Appearance).
async function lookShots(dir) {
  fs.mkdirSync(dir, { recursive: true });
  win.setSize(1600, 960); win.showInactive();
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const js = (code) => win.webContents.executeJavaScript(code);
  // A covered window does not paint: then the renderer itself is asked through the DevTools protocol.
  const shot = async (name) => {
    win.webContents.invalidate(); await wait(300);
    const img = await win.webContents.capturePage(); let png = img.isEmpty() ? null : img.toPNG();
    if (!png) {
      try { const dbg = win.webContents.debugger; if (!dbg.isAttached()) dbg.attach('1.3'); png = Buffer.from((await dbg.sendCommand('Page.captureScreenshot', { format: 'png', fromSurface: true })).data, 'base64'); } catch (e) { png = Buffer.alloc(0); }
    }
    fs.writeFileSync(path.join(dir, name + '.png'), png);
  };
  const look = (attrs) => js('(() => { const el = document.documentElement; ["data-theme","data-density","data-size","data-side","data-corners","data-tabs"].forEach((a) => el.removeAttribute(a)); ' + JSON.stringify(attrs) + '.forEach(([a, v]) => el.setAttribute(a, v)); })()');
  const rail = (label) => js('(() => { const b = Array.from(document.querySelectorAll(".studio-nav button")).find((x) => x.textContent.trim() === ' + JSON.stringify(label) + '); if (b) b.click(); return !!b; })()');
  const item = () => js('(() => { const p = Array.from(document.querySelectorAll(".editor-pane")).find((x) => x.style.display !== "none"); const r = p && p.querySelector("tr.clickable"); if (r) r.click(); return !!r; })()');
  const looks = [['eagle'], ['midnight'], ['graphite'], ['forest'], ['ocean'], ['light'], ['paper'], ['contrast']].map(([t]) => ({ name: t, attrs: t === 'eagle' ? [] : [['data-theme', t]] }))
    .concat([{ name: 'layout-right-compact-square-boxed', attrs: [['data-side', 'right'], ['data-density', 'compact'], ['data-corners', 'square'], ['data-tabs', 'boxed']] },
      { name: 'layout-light-comfortable-16-round', attrs: [['data-theme', 'light'], ['data-density', 'comfortable'], ['data-size', '16'], ['data-corners', 'round'], ['data-tabs', 'boxed']] }]);
  for (const l of looks) {
    await look(l.attrs);
    await rail('Start Page'); await wait(1200); await shot(l.name + '-1-start');
    await rail('Workflow'); await wait(1200); if (await item()) await wait(2200); await shot(l.name + '-2-workflow');
    await rail('Administer'); await wait(1800); await shot(l.name + '-3-administer');
    await rail('Health'); await wait(1800); await shot(l.name + '-4-health');
    await rail('Business Script'); await wait(1200); if (await item()) await wait(2200); await shot(l.name + '-5-script');
  }
  await look([]);
}

// In smoke mode the IDE uses a throw-away profile, so the user's settings are never touched.
if (SMOKE) app.setPath('userData', path.join(os.tmpdir(), 'eagle-ide-smoke-' + process.pid));

// "EagleIDE.exe --stop": stops the Eagle Engine of this computer cleanly (and an open IDE), then exits.
const STOP = process.argv.indexOf('--stop') >= 0;
// Started from the installation image (eagle-setup.json next to the exe) or with --install: installs the IDE;
// with --uninstall: removes this installation (lib/setup.js). Neither runs the IDE nor takes its single-instance lock.
const SETUP = SMOKE || STOP ? null : require('./lib/setup').mode(process.argv, path.dirname(process.execPath));

if (SETUP) {
  require('./lib/setup').startSetup(SETUP, process.argv);
} else if (!app.requestSingleInstanceLock() && !SMOKE) {
  // The open IDE receives our arguments; with --stop it stops Eagle Engine and exits, and this process returns when
  // Eagle Engine has stopped.
  if (STOP) {
    app.whenReady().then(async () => {
      settings = loadSettings();
      if (await locateLocal()) { const until = Date.now() + 120000; while (Date.now() < until && (await local.status()).running) await new Promise((r) => setTimeout(r, 500)); }
      app.exit(0);
    });
  } else app.quit();
} else if (STOP) {
  app.whenReady().then(async () => { settings = loadSettings(); quitting = true; if (await locateLocal()) await local.stop(); app.exit(0); });
} else {
  app.on('second-instance', (e, argv) => { if (argv.indexOf('--stop') >= 0) { quitIde(true, true); return; } showWindow(); });
  app.setAppUserModelId('EagleIIMS.IDE');
  Menu.setApplicationMenu(null);
  app.whenReady().then(async () => {
    settings = loadSettings();
    if (SMOKE && process.env.IDE_SMOKE_SERVER) { const [h, p] = process.env.IDE_SMOKE_SERVER.split(':'); settings.server = { host: h, apiPort: Number(p) }; }
    makeClient();
    if (SMOKE && process.env.IDE_SMOKE_USER) {
      try { await client.identity(); await client.login(process.env.IDE_SMOKE_USER, process.env.IDE_SMOKE_PASS || ''); }
      catch (e) { fs.writeFileSync(SMOKE, JSON.stringify({ ok: false, error: 'Login failed: ' + e.message })); app.exit(1); return; }
    }
    showSplash();
    registerIpc();
    setupSession();
    createWindow();
    if (!SMOKE) autoStartLocal().then(async () => { if (await locateLocal() && (await local.status()).running) updateTray(); }).catch(() => undefined);
  });
  app.on('window-all-closed', () => { if (client) client.logout().finally(() => app.quit()); else app.quit(); });
}
