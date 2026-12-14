'use strict';
// Server output: a branded Eagle Engine for a customer's solution: the Eagle IIMS IDE's own Electron (renamed and
// re-iconed) with the server's window and tray (shells/server) and the IDE's Eagle Engine (Node.js 12, MySQL 5.6,
// console and App Runtime) WITHOUT any configuration, data or logs, with resources/server/provision/: provision.json (name, identity, ports) and the solution's business
// packages. On its first start the server creates its own configuration and database, then installs the packages;
// a later distribution copied over an installed one upgrades the packages (see Eagle Engine src/core/provision.js).
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const build = require('./app-build');

const CODE_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/;
// Live state of an Eagle Engine: never part of a distribution.
const NEVER = ['config', 'data', 'logs', 'provision', path.join('mysql', 'data')];

// The Eagle Engine a branded server is made of: the one the Eagle IIMS IDE carries (packaged: resources/server; source
// tree: the staged copy IDE/build/server, made by IDE/scripts/stage-server.js), with real files for MySQL and Node.js.
function findServer(chosen) {
  const root = path.join(__dirname, '..', '..', '..');
  const candidates = [chosen, process.resourcesPath && path.join(process.resourcesPath, 'server'), path.join(root, 'IDE', 'build', 'server')];
  return candidates.find((d) => d && checkServer(d).ok) || null;
}
function checkServer(dir) {
  const has = (...p) => fs.existsSync(path.join(dir, ...p));
  if (!dir || !has('bin', 'eagle-engine.js') || !has('runtime', 'node.exe') || !has('src', 'core', 'provision.js')) return { ok: false, reason: 'No Eagle Engine with its Node.js runtime here (bin/eagle-engine.js, runtime/node.exe): in the source tree, stage it first (IDE: npm run stage)' };
  return { ok: true, runtime: has('runtime', 'dist', 'index.html') };
}
// The server's window and tray (shared/shells/server; packaged: resources/shells/server).
function serverShell() {
  const rp = process.resourcesPath ? path.join(process.resourcesPath, 'shells', 'server') : '';
  return rp && fs.existsSync(path.join(rp, 'main.js')) ? rp : path.join(__dirname, '..', '..', 'shells', 'server');
}
// Former names (Build & Publish once asked for "the packaged Eagle Engine").
const findDist = findServer; const checkDist = checkServer;

// Packages in dependency order (a package after those it depends on).
function ordered(pkgs) {
  const byName = {}; pkgs.forEach((p) => { byName[p.doc.manifest.name] = p; });
  const out = []; const seen = {};
  const visit = (p, stack) => {
    const n = p.doc.manifest.name;
    if (seen[n]) return;
    if (stack.indexOf(n) >= 0) throw new Error('Packages depend on each other in a circle: ' + stack.concat([n]).join(' -> '));
    Object.keys(p.doc.manifest.dependencies || {}).forEach((d) => { if (byName[d]) visit(byName[d], stack.concat([n])); });
    seen[n] = true; out.push(p);
  };
  pkgs.forEach((p) => visit(p, []));
  return out;
}

// o: { code, name, company, serverId, ports: { console, api, ws }, dbPort, packages: [{ doc }], icons, distDir, out, version }
async function buildServer(o) {
  if (!CODE_RE.test(String(o.code || ''))) throw new Error('Invalid code');
  if (!o.out || !path.isAbsolute(o.out)) throw new Error('No output folder');
  const name = String(o.name || o.code).trim().slice(0, 60);
  const serverId = String(o.serverId || o.code).replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 32);
  const ports = o.ports || {};
  const portList = [ports.console, ports.api, ports.ws, o.dbPort].filter((p) => p !== undefined && p !== null && p !== '');
  if (portList.some((p) => !(Number.isInteger(Number(p)) && Number(p) >= 1024 && Number(p) <= 65535))) throw new Error('Ports must be 1024-65535');
  if (new Set(portList.map(Number)).size !== portList.length) throw new Error('Every port must be different');
  const server = o.serverDir || o.distDir || findServer();
  const chk = checkServer(server);
  if (!chk.ok) throw new Error(chk.reason + (server ? ' (' + server + ')' : ''));
  const shell = serverShell();
  if (!fs.existsSync(path.join(shell, 'main.js'))) throw new Error('The server window (shells/server) is missing: ' + shell);
  const el = build.electronDir();
  if (!fs.existsSync(path.join(el.dir, el.exe))) throw new Error('Electron not found in ' + el.dir);
  const pkgs = ordered((o.packages || []).filter((p) => p && p.doc && p.doc.manifest));
  const exeName = build.safeName(name + ' Server', o.code + ' Server');
  const dir = path.join(o.out, o.code + '-server');
  build.freshDir(dir);
  // Electron (the IDE's own, without its application and with the executable renamed), the server's window and tray
  // as resources/app, and the IDE's Eagle Engine as resources/server without any live state.
  build.copyElectron(el, dir, exeName);
  const appDir = path.join(dir, 'resources', 'app');
  build.copyTree(shell, appDir, (r) => r === 'package.json' || r === path.join('assets', 'source') || r === 'scripts');
  fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ name: 'eagle-server-' + o.code.toLowerCase().replace(/[^a-z0-9-]/g, '-'), productName: name + ' Server', version: (String(o.version || '1.0.0') + '.0.0').split('.').slice(0, 3).join('.'), main: 'main.js', private: true }, null, 1));
  build.copyTree(server, path.join(dir, 'resources', 'server'), (r) => NEVER.indexOf(r) >= 0 || /\.(log|pid|tmp)$/i.test(r));
  // provisioning
  const prov = path.join(dir, 'resources', 'server', 'provision');
  fs.mkdirSync(path.join(prov, 'packages'), { recursive: true });
  const entries = pkgs.map((p) => {
    const m = p.doc.manifest;
    const file = m.name + '-' + m.version + '.epkg';
    fs.writeFileSync(path.join(prov, 'packages', file), JSON.stringify(p.doc));
    return { file, name: m.name, version: m.version, checksum: p.doc.checksum, project: m.project && m.project.code };
  });
  const general = { serverName: name, serverId };
  if (ports.console) general.consolePort = Number(ports.console);
  if (ports.api) general.apiPort = Number(ports.api);
  if (ports.ws) general.wsPort = Number(ports.ws);
  const config = { general };
  if (o.dbPort) config.database = { port: Number(o.dbPort) };
  const provision = { format: 'eagle-provision', formatVersion: 1, id: o.code, name, company: o.company || null, version: o.version || '1.0.0', built: new Date().toISOString(), config, packages: entries };
  fs.writeFileSync(path.join(prov, 'provision.json'), JSON.stringify(provision, null, 1));
  const icons = build.iconSet(o.icons, o.color, [16, 24, 32, 48, 64, 128, 256]);
  const ico = path.join(prov, 'icon.ico');
  fs.writeFileSync(ico, build.ico(icons));
  const rc = build.rceditExe();
  let branded = false;
  if (rc && fs.existsSync(rc)) {
    const v4 = (String(o.version || '1.0.0') + '.0.0.0').split('.').slice(0, 4).join('.');
    await new Promise((resolve, reject) => execFile(rc, [path.join(dir, exeName + '.exe'), '--set-icon', ico, '--set-file-version', v4, '--set-product-version', v4,
      '--set-version-string', 'FileDescription', name + ' Server', '--set-version-string', 'ProductName', name + ' Server',
      '--set-version-string', 'CompanyName', o.company || 'Eagle IIMS', '--set-version-string', 'InternalName', o.code + '-server',
      '--set-version-string', 'OriginalFilename', exeName + '.exe'], { windowsHide: true }, (e, so, se) => (e ? reject(new Error('rcedit: ' + (String(se || so).trim() || e.message))) : resolve())));
    branded = true;
  }
  fs.writeFileSync(path.join(dir, build.MARK), JSON.stringify({ app: o.code, edition: 'server', version: o.version || '1.0.0', built: provision.built, packages: entries.map((e) => e.name + ' ' + e.version) }, null, 1));
  return { edition: 'server', path: dir, exe: path.join(dir, exeName + '.exe'), packages: entries, branded, runtime: chk.runtime };
}

module.exports = { buildServer, findServer, checkServer, serverShell, findDist, checkDist, ordered, NEVER };
