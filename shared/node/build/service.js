'use strict';
// Application and server builds for the desktop programs (Electron main process), as IPC handlers:
//  mode 'release' (Eagle IIMS IDE): the editions users install (Windows exe, web, Android APK when o.android() gives the
//      IDE's APK engine). The developer chooses the server
//      address and the version (from the application's package); the Windows edition can be published on Eagle Engine
//      for the local network (/get/). The branded Server output (Eagle Engine with the solution's packages) is built here too.
//  mode 'preview' (test builds): always pointed at the development server, marked as a test build and installed beside,
//      never over, the released application (see app-build.js).
const fs = require('fs');
const path = require('path');
const os = require('os');
const appBuild = require('./app-build');
const androidApp = require('./android-app');
const serverBuild = require('./server-build');
const zip = require('./zip');

const CODE_RE = appBuild.CODE_RE;
const EDITIONS = ['web', 'windows', 'android'];
const checkCode = (code) => { if (!CODE_RE.test(String(code || ''))) throw new Error('Invalid application code'); return String(code); };

module.exports = function buildService(o) {
  // o: { mode, app, dialog, shell, win(), send(channel, data), settings(), save(), client(), android() }
  const preview = o.mode === 'preview';
  const editions = () => EDITIONS.filter((e) => e !== 'android' || (o.android && o.android()));
  const s = () => o.settings();
  const port = () => Number(s().server.apiPort) || 46101;
  const dirKey = preview ? 'testBuildDir' : 'buildDir';
  const outDir = () => s()[dirKey] || path.join(o.app.getPath('documents'), 'Eagle Apps', preview ? 'Test builds' : '');
  const progress = (code, text) => o.send('app:progress', { code, text });

  // Addresses of the connected Eagle Engine: its network address first (other PCs cannot reach 127.0.0.1).
  function servers() {
    const lan = Object.values(os.networkInterfaces()).reduce((x, y) => x.concat(y || []), []).filter((n) => n.family === 'IPv4' && !n.internal).map((n) => n.address);
    const local = /^(127\.|localhost$)/.test(s().server.host);
    const list = (local ? lan : [s().server.host]).map((h) => 'http://' + h + ':' + port()).concat(['http://127.0.0.1:' + port()]);
    return list.filter((x, i) => list.indexOf(x) === i);
  }
  const iconsOf = (a) => {
    const icons = {};
    Object.keys(a.icons || {}).forEach((k) => { if (/^\d{2,3}$/.test(k) && typeof a.icons[k] === 'string') icons[k] = Buffer.from(a.icons[k].replace(/^data:image\/png;base64,/, ''), 'base64'); });
    return icons;
  };

  // Publishes a built Windows edition on Eagle Engine (/get/ on the local network), as a zip of its folder.
  async function publish(code, title, version, r) {
    progress(code, 'Packing the Windows edition for download');
    const file = path.join(path.dirname(r.path), code + '-' + version + '-windows.zip');
    zip.writeDir(r.path, file, path.basename(r.path));
    progress(code, 'Publishing the Windows edition on Eagle Engine');
    const q = '?version=' + encodeURIComponent(version) + '&title=' + encodeURIComponent(title);
    const res = await o.client().upload('PUT', '/api/app-downloads/' + encodeURIComponent(code) + '/windows' + q, file, 'application/octet-stream');
    if (res.status !== 201) throw new Error('Publishing the Windows edition failed: ' + ((res.body && res.body.error) || res.text || 'HTTP ' + res.status));
    return Object.assign({}, res.body, { zip: file });
  }

  const h = {};
  h['app:buildInfo'] = () => {
    const list = servers();
    return { mode: o.mode, server: list[0], servers: list, outDir: outDir(), editions: editions(), canPublish: !preview };
  };
  h['app:chooseDir'] = async () => {
    const r = await o.dialog.showOpenDialog(o.win(), { title: preview ? 'Folder for test builds' : 'Folder for application builds', defaultPath: outDir(), properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths.length) return { chosen: false };
    s()[dirKey] = r.filePaths[0]; o.save();
    return { chosen: true, path: r.filePaths[0] };
  };
  h['app:build'] = async (a) => {
    const targets = (Array.isArray(a.targets) ? a.targets : []).filter((t) => editions().indexOf(t) >= 0);
    if (!targets.length) throw new Error('Choose at least one edition: Windows exe, web or Android APK');
    const code = checkCode(a.code);
    const server = String(a.server || '').replace(/\/+$/, '');
    // A test build always talks to the development server (any of its addresses).
    if (preview && servers().indexOf(server) < 0) throw new Error('A test build connects to the development server: ' + servers().join(' or '));
    const out = outDir();
    fs.mkdirSync(out, { recursive: true });
    progress(code, 'Fetching the Eagle App Runtime from Eagle Engine');
    const runtime = await appBuild.fetchRuntime('http://' + s().server.host + ':' + port());
    const b = { code, title: String(a.title || code).slice(0, 80), version: String(a.version || '1.0.0'), server, color: /^#[0-9a-fA-F]{6}$/.test(a.color || '') ? a.color : undefined,
      company: String(a.company || '').slice(0, 80) || undefined, locked: a.locked !== false, icons: iconsOf(a), runtime, out, test: preview };
    const results = [];
    for (const t of targets) {
      progress(code, 'Building the ' + (t === 'windows' ? 'Windows' : t === 'android' ? 'Android' : 'web') + ' edition');
      results.push(t === 'web' ? appBuild.buildWeb(b) : t === 'android' ? await androidApp.buildAndroid(b, o.android(), (x) => progress(code, x)) : await appBuild.buildWindows(b));
    }
    if (a.publish && !preview) {
      for (const r of results) if (r.edition === 'windows') r.published = await publish(code, b.title, b.version, r);
    }
    progress(code, '');
    return { runtime: runtime.version, out, results, test: preview };
  };
  h['app:showBuild'] = (a) => { const p = String(a.path || ''); if (p && fs.existsSync(p)) o.shell.showItemInFolder(p); return true; };

  if (!preview) {
    // Server output: a branded Eagle Engine with the solution's packages, installed at its first start.
    h['server:buildInfo'] = () => {
      const dist = serverBuild.findDist(s().serverDist);
      const chosen = s().serverDist ? serverBuild.checkDist(s().serverDist) : null;
      return { dist, chosenProblem: chosen && !chosen.ok ? chosen.reason : null, runtime: dist ? serverBuild.checkDist(dist).runtime : false, outDir: outDir() };
    };
    h['server:chooseDist'] = async () => {
      const r = await o.dialog.showOpenDialog(o.win(), { title: 'Eagle Engine folder (with bin/eagle-engine.js and runtime/node.exe)', properties: ['openDirectory'] });
      if (r.canceled || !r.filePaths.length) return { chosen: false };
      const chk = serverBuild.checkDist(r.filePaths[0]);
      if (!chk.ok) throw new Error(chk.reason);
      s().serverDist = r.filePaths[0]; o.save();
      return { chosen: true, path: r.filePaths[0] };
    };
    h['server:build'] = async (a) => {
      const ids = (Array.isArray(a.packageIds) ? a.packageIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
      const code = String(a.code || '');
      const packages = [];
      for (const id of ids) {
        progress(code, 'Exporting package ' + id);
        const r = await o.client().request('GET', '/api/packages/' + id + '/export');
        if (r.status !== 200 || !r.body || !r.body.manifest) throw new Error('Package ' + id + ' could not be exported (HTTP ' + r.status + ')');
        packages.push({ doc: r.body });
      }
      progress(code, 'Copying Eagle Engine (this takes a minute)');
      const out = outDir();
      fs.mkdirSync(out, { recursive: true });
      const r = await serverBuild.buildServer({ code, name: a.name, company: a.company, serverId: a.serverId, version: a.version, color: a.color,
        ports: a.ports || {}, dbPort: a.dbPort, packages, icons: iconsOf(a), distDir: serverBuild.findDist(s().serverDist), out });
      progress(code, '');
      return r;
    };
  }
  return h;
};
module.exports.EDITIONS = EDITIONS;
