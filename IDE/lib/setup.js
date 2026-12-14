'use strict';
// Setup of the Eagle IIMS IDE from its installation image (ISO / disc, built by scripts/iso.js) and its removal.
// The image holds the IDE's folder with eagle-setup.json next to EagleIDE.exe: started from there (or with --install)
// the IDE installs itself instead of running. "EagleIDE.exe --uninstall" removes an installation (Windows' Apps list).
//
// Install: per user, no administrator rights (default %LOCALAPPDATA%\Programs\Eagle IIMS IDE), offline. Copies the
// program; an existing installation is upgraded in place: its Eagle Engine is stopped first and the engine's own data
// (resources/server: config, data, logs, provision) is kept. Start menu and desktop shortcuts, and an entry in
// "Apps & features" (HKCU ...\Uninstall\EagleIIMSIDE).
// Uninstall: stops the IDE and its engine, removes shortcuts and the entry, then the folder (after this process
// ends); the engine's data is kept unless asked otherwise.
//
// Without a window (tests, IT roll-out): --install --silent [--target=DIR] [--no-shortcuts] [--no-registry]
// [--no-launch] [--result=FILE]; --uninstall --silent [--remove-data] [--result=FILE].
const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { control } = require('./local-server');

const MARKER = 'eagle-setup.json';
const INSTALLED = 'eagle-install.json';
const EXE = 'EagleIDE.exe';
const PRODUCT = 'Eagle IIMS IDE';
const REG_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\EagleIIMSIDE';
const LIVE = ['config', 'data', 'logs', 'provision']; // the engine's own state in resources/server

const arg = (argv, name) => { const a = argv.find((x) => x.indexOf('--' + name + '=') === 0); return a ? a.slice(name.length + 3) : null; };
const has = (argv, name) => argv.indexOf('--' + name) >= 0;

// 'install' | 'uninstall' | null for this start of the program.
function mode(argv, exeDir) {
  if (has(argv, 'uninstall')) return 'uninstall';
  if (has(argv, 'install') || fs.existsSync(path.join(exeDir, MARKER))) return 'install';
  return null;
}
function manifest(dir) { try { return JSON.parse(fs.readFileSync(path.join(dir, MARKER), 'utf8')); } catch (e) { return {}; } }
const defaultTarget = () => path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Programs', PRODUCT);
const startMenuDir = () => path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Eagle IIMS');
const desktopLink = () => path.join(app.getPath('desktop'), PRODUCT + '.lnk');
const isLive = (rel) => { const p = rel.split(/[\\/]/); return p[0] === 'resources' && p[1] === 'server' && LIVE.indexOf(p[2]) >= 0; };
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const inside = (child, parent) => { const r = path.relative(path.resolve(parent), path.resolve(child)); return !!r && r.split(path.sep)[0] !== '..' && !path.isAbsolute(r); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function run(file, args, timeout) {
  return new Promise((resolve) => execFile(file, args, { windowsHide: true, timeout: timeout || 30000 }, (e, out, err) => resolve({ ok: !e, out: String(out || ''), err: String(err || (e && e.message) || '') })));
}

// Files of a folder (relative paths) and their total size.
function listFiles(root) {
  const files = []; let bytes = 0;
  (function walk(rel) {
    fs.readdirSync(path.join(root, rel)).forEach((n) => {
      const r = rel ? path.join(rel, n) : n;
      const st = fs.lstatSync(path.join(root, r));
      if (st.isDirectory()) walk(r); else { files.push({ rel: r, size: st.size }); bytes += st.size; }
    });
  })('');
  return { files, bytes };
}

// Stops the Eagle Engine of an installation (and an IDE running from it) cleanly, as "EagleIDE.exe --stop" does.
async function stopInstalled(dir) {
  const server = path.join(dir, 'resources', 'server');
  const exe = path.join(dir, EXE);
  if (fs.existsSync(exe) && (await control(server, 'status', 1500))) await run(exe, ['--stop'], 150000);
  const until = Date.now() + 60000;
  while (Date.now() < until && (await control(server, 'status', 1000))) await wait(500);
  if (await control(server, 'status', 1000)) throw new Error('The Eagle Engine of ' + dir + ' does not stop. Close the Eagle IIMS IDE there and try again.');
}

// Removes what an older version left in an installation, keeping the engine's own data.
function clearProgram(dir) {
  const walk = (rel) => {
    fs.readdirSync(path.join(dir, rel)).forEach((n) => {
      const r = rel ? path.join(rel, n) : n;
      if (isLive(r)) return;
      const p = path.join(dir, r);
      if (fs.lstatSync(p).isDirectory()) {
        if (r === 'resources' || r === path.join('resources', 'server')) walk(r);
        else fs.rmdirSync(p, { recursive: true });
      } else fs.unlinkSync(p);
    });
  };
  walk('');
}

async function install(o, progress) {
  const source = o.source; const target = path.resolve(o.target);
  const say = (step, done, total) => progress && progress({ step, done: done || 0, total: total || 0 });
  if (!fs.existsSync(path.join(source, EXE))) throw new Error('The installation files are not complete (' + EXE + ' is missing)');
  if (same(source, target) || inside(target, source) || inside(source, target)) throw new Error('Choose a folder outside the installation image');
  const upgrade = fs.existsSync(path.join(target, EXE));
  if (!upgrade && fs.existsSync(target) && fs.readdirSync(target).length) throw new Error('The folder ' + target + ' is not empty. Choose an empty folder or a new one.');
  if (upgrade) { say('Stopping the installed Eagle Engine'); await stopInstalled(target); say('Removing the previous version (the engine\'s data is kept)'); clearProgram(target); }
  const { files, bytes } = listFiles(source);
  const todo = files.filter((f) => f.rel !== MARKER && !isLive(f.rel));
  const total = todo.reduce((s, f) => s + f.size, 0) || bytes;
  let done = 0; let last = 0;
  for (const f of todo) {
    const to = path.join(target, f.rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(source, f.rel), to);
    done += f.size;
    if (Date.now() - last > 120) { last = Date.now(); say('Copying files', done, total); await new Promise((r) => setImmediate(r)); }
  }
  say('Copying files', total, total);
  const m = manifest(source);
  const exe = path.join(target, EXE);
  const info = { product: PRODUCT, version: m.version || app.getVersion(), installedAt: new Date().toISOString(), dir: target, shortcuts: [], registry: false };
  if (o.shortcuts !== false) {
    say('Creating shortcuts');
    fs.mkdirSync(startMenuDir(), { recursive: true });
    const links = [[path.join(startMenuDir(), PRODUCT + '.lnk'), []]].concat(o.desktop === false ? [] : [[desktopLink(), []]]);
    links.forEach(([lnk, args]) => {
      if (shell.writeShortcutLink(lnk, 'create', { target: exe, cwd: target, icon: exe, iconIndex: 0, description: 'Eagle IIMS IDE: no-code development of industrial information systems', args: args.join(' '), appUserModelId: 'EagleIIMS.IDE' })) info.shortcuts.push(lnk);
    });
    const un = path.join(startMenuDir(), 'Uninstall ' + PRODUCT + '.lnk');
    if (shell.writeShortcutLink(un, 'create', { target: exe, args: '--uninstall', cwd: target, icon: exe, iconIndex: 0, description: 'Removes the Eagle IIMS IDE' })) info.shortcuts.push(un);
  }
  if (o.registry !== false) {
    say('Registering in Apps & features');
    const kb = Math.round(total / 1024);
    const values = [['DisplayName', 'REG_SZ', PRODUCT], ['DisplayVersion', 'REG_SZ', info.version], ['Publisher', 'REG_SZ', 'Eagle IIMS'],
      ['InstallLocation', 'REG_SZ', target], ['DisplayIcon', 'REG_SZ', exe + ',0'], ['UninstallString', 'REG_SZ', '"' + exe + '" --uninstall'],
      ['QuietUninstallString', 'REG_SZ', '"' + exe + '" --uninstall --silent'], ['NoModify', 'REG_DWORD', '1'], ['NoRepair', 'REG_DWORD', '1'], ['EstimatedSize', 'REG_DWORD', String(kb)]];
    let ok = true;
    for (const [name, type, data] of values) { const r = await run('reg.exe', ['add', REG_KEY, '/v', name, '/t', type, '/d', data, '/f']); ok = ok && r.ok; }
    info.registry = ok;
  }
  fs.writeFileSync(path.join(target, INSTALLED), JSON.stringify(info, null, 2));
  say('Done', total, total);
  return { target, exe, upgrade, files: todo.length, bytes: total, version: info.version, shortcuts: info.shortcuts, registry: info.registry };
}

// Uninstall: everything but the folder now; the folder (all of it, or all but the engine's data) once this process ends.
async function uninstall(o) {
  const dir = path.resolve(o.dir);
  if (!fs.existsSync(path.join(dir, EXE))) throw new Error('No Eagle IIMS IDE installation in ' + dir);
  let info = {}; try { info = JSON.parse(fs.readFileSync(path.join(dir, INSTALLED), 'utf8')); } catch (e) { /* older or copied installation */ }
  await stopInstalled(dir);
  (info.shortcuts || [path.join(startMenuDir(), PRODUCT + '.lnk'), path.join(startMenuDir(), 'Uninstall ' + PRODUCT + '.lnk'), desktopLink()]).forEach((l) => { try { fs.unlinkSync(l); } catch (e) { /* already gone */ } });
  try { if (!fs.readdirSync(startMenuDir()).length) fs.rmdirSync(startMenuDir()); } catch (e) { /* not there */ }
  if (info.registry !== false) await run('reg.exe', ['delete', REG_KEY, '/f']);
  // The program's own files are in use until it ends: a PowerShell (Windows 7: version 2) removes them afterwards.
  const keep = !o.removeData;
  const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
  const script = [
    '$ErrorActionPreference = "SilentlyContinue"',
    '$p = ' + process.pid + '; $t = (Get-Date).AddMinutes(2)',
    'while ((Get-Process -Id $p -ErrorAction SilentlyContinue) -and (Get-Date) -lt $t) { Start-Sleep -Milliseconds 300 }',
    'Start-Sleep -Milliseconds 800',
    '$dir = ' + q(dir),
    keep
      ? ['$keep = @(' + LIVE.map(q).join(', ') + ')',
        'Get-ChildItem -LiteralPath $dir -Force | Where-Object { $_.Name -ne "resources" } | ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force }',
        'Get-ChildItem -LiteralPath (Join-Path $dir "resources") -Force | Where-Object { $_.Name -ne "server" } | ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force }',
        'Get-ChildItem -LiteralPath (Join-Path $dir "resources\\server") -Force | Where-Object { $keep -notcontains $_.Name } | ForEach-Object { Remove-Item -LiteralPath $_.FullName -Recurse -Force }',
        'Set-Content -LiteralPath (Join-Path $dir "Eagle IIMS IDE data (kept).txt") -Value "The Eagle IIMS IDE was removed. Its Eagle Engine data (database, settings, logs) is kept in resources\\server. Installing the IDE into this folder again uses it; delete this folder to remove it."'].join('\r\n')
      : 'for ($i = 0; $i -lt 10 -and (Test-Path -LiteralPath $dir); $i++) { Remove-Item -LiteralPath $dir -Recurse -Force; if (Test-Path -LiteralPath $dir) { Start-Sleep -Seconds 1 } }',
    o.resultFile ? 'Set-Content -LiteralPath ' + q(o.resultFile + '.done') + ' -Value "done"' : ''
  ].join('\r\n');
  const ps1 = path.join(os.tmpdir(), 'eagle-ide-uninstall-' + process.pid + '.ps1');
  fs.writeFileSync(ps1, script);
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const powershell = path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  spawn(fs.existsSync(powershell) ? powershell : 'powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', ps1], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  return { dir, keptData: keep };
}

// ---------------------------------------------------------------- the setup window and the silent runs
const isZh = () => /^zh/i.test(app.getLocale() || ''); // Windows display language (known once the app is ready)

function silent(kind, argv, exeDir) {
  const result = arg(argv, 'result');
  const write = (o) => { if (result) fs.writeFileSync(result, JSON.stringify(o)); };
  const go = kind === 'install'
    ? install({ source: exeDir, target: arg(argv, 'target') || defaultTarget(), shortcuts: !has(argv, 'no-shortcuts'), registry: !has(argv, 'no-registry') }, null)
      .then((r) => { if (!has(argv, 'no-launch')) spawn(r.exe, [], { detached: true, stdio: 'ignore', cwd: r.target }).unref(); return r; })
    : uninstall({ dir: exeDir, removeData: has(argv, 'remove-data'), resultFile: result });
  return go.then((r) => { write(Object.assign({ ok: true }, r)); app.exit(0); }, (e) => { write({ ok: false, error: e.message }); app.exit(1); });
}

function startSetup(kind, argv) {
  const exeDir = path.dirname(process.execPath);
  app.setPath('userData', path.join(os.tmpdir(), 'eagle-ide-setup-' + process.pid)); // never the IDE's own profile
  app.whenReady().then(async () => {
    if (has(argv, 'silent')) return silent(kind, argv, exeDir);
    const ZH = isZh();
    if (kind === 'uninstall') {
      const r = await dialog.showMessageBox({
        type: 'question', title: ZH ? '卸载 Eagle IIMS IDE' : 'Uninstall Eagle IIMS IDE', noLink: true, cancelId: 2, defaultId: 0,
        message: ZH ? '要从此计算机删除 Eagle IIMS IDE 吗？' : 'Remove the Eagle IIMS IDE from this computer?',
        detail: (ZH ? '文件夹：' : 'Folder: ') + exeDir + '\n\n' + (ZH ? 'Eagle 引擎的数据（数据库、设置、日志）可以保留，以便重新安装后继续使用。' : 'The Eagle Engine\'s data (database, settings, logs) can be kept, so a new installation in this folder continues with it.'),
        buttons: ZH ? ['卸载，保留数据', '卸载并删除所有数据', '取消'] : ['Uninstall, keep the data', 'Uninstall and delete all data', 'Cancel']
      });
      if (r.response === 2) { app.exit(0); return; }
      try { await uninstall({ dir: exeDir, removeData: r.response === 1 }); await dialog.showMessageBox({ type: 'info', title: 'Eagle IIMS IDE', message: ZH ? 'Eagle IIMS IDE 已卸载。' : 'The Eagle IIMS IDE has been removed.' }); }
      catch (e) { dialog.showErrorBox('Eagle IIMS IDE', e.message); }
      app.exit(0); return;
    }
    const m = manifest(exeDir);
    const win = new BrowserWindow({ width: 680, height: 500, resizable: false, maximizable: false, title: (ZH ? '安装 ' : 'Setup - ') + PRODUCT, backgroundColor: '#050b1d', autoHideMenuBar: true,
      icon: path.join(__dirname, '..', 'assets', 'ide.png'), webPreferences: { preload: path.join(__dirname, 'setup-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false } });
    win.setMenu(null);
    let busy = false;
    ipcMain.handle('setup:info', () => ({ product: PRODUCT, version: m.version || app.getVersion(), target: defaultTarget(), zh: ZH, sizeMb: Math.round(listFiles(exeDir).bytes / 1048576) }));
    ipcMain.handle('setup:choose', async (e, cur) => { const r = await dialog.showOpenDialog(win, { defaultPath: cur, properties: ['openDirectory', 'createDirectory'] }); return r.canceled || !r.filePaths[0] ? null : path.join(r.filePaths[0], fs.existsSync(path.join(r.filePaths[0], EXE)) || !fs.existsSync(r.filePaths[0]) || !fs.readdirSync(r.filePaths[0]).length ? '' : PRODUCT); });
    ipcMain.handle('setup:install', async (e, o) => {
      busy = true;
      try { return Object.assign({ ok: true }, await install({ source: exeDir, target: o.target, shortcuts: o.shortcuts, desktop: o.desktop, registry: true }, (p) => { if (!win.isDestroyed()) win.webContents.send('setup:progress', p); })); }
      catch (x) { return { ok: false, error: x.message }; } finally { busy = false; }
    });
    ipcMain.handle('setup:launch', (e, exe) => { spawn(exe, [], { detached: true, stdio: 'ignore', cwd: path.dirname(exe) }).unref(); app.exit(0); });
    ipcMain.handle('setup:close', () => app.exit(0));
    win.on('close', (e) => { if (busy) e.preventDefault(); });
    win.loadFile(path.join(__dirname, '..', 'assets', 'setup.html'));
  });
  app.on('window-all-closed', () => app.exit(0));
}

module.exports = { mode, startSetup, install, uninstall, defaultTarget, MARKER, INSTALLED, LIVE };
