'use strict';
// Node build engine of the Eagle IIMS IDE: imports a Node project's source (a folder, or a .zip such as GitHub's
// "Download ZIP") and builds it on this computer without the internet, without Node.js, npm or Python installed:
//   web      the built website (Vite, webpack, Next.js export, three.js, ...) as a folder for any web server
//   desktop  a Windows exe (Electron 22, Windows 7 and later) showing the project in a window, with its server inside
//   server   a Windows exe that keeps the project's server (Express, Next.js, ...) running, with a notification icon
// Packages come from offline stores (node-store.js): the project's own pack (.eagle-offline/, made by "Prepare
// offline" on a computer with internet), the packs imported into this IDE, and the store the IDE carries
// (resources/server/node-store). Build tools run with the Node.js 16 inside the IDE's Electron (ELECTRON_RUN_AS_NODE).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const store = require('./node-store');
const appBuild = require('./app-build');
const zip = require('./zip');

const SKIP_DIRS = ['node_modules', '.git', '.svn', '.next', '.nuxt', '.turbo', '.cache', '.parcel-cache', '.vercel', 'coverage', '.idea', '.vscode'];
const PACK = '.eagle-offline';
const OUTPUTS = ['web', 'desktop', 'server'];

const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { return null; } };
const exists = (f) => fs.existsSync(f);
const rmrf = store.rmrf;
function copyDir(from, to, skip) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name); const b = path.join(to, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) { if (!(skip || SKIP_DIRS).includes(e.name)) copyDir(a, b, skip); } else fs.copyFileSync(a, b);
  }
}
function findRoot(dir, depth) {
  if (exists(path.join(dir, 'package.json'))) return dir;
  if ((depth || 0) >= 2) return null;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory() && !SKIP_DIRS.includes(e.name) && e.name !== '__MACOSX') { const r = findRoot(path.join(dir, e.name), (depth || 0) + 1); if (r) return r; }
  }
  return null;
}

// ---------------------------------------------------------------- what a project is
function analyze(root) {
  const pj = JSON.parse(read(path.join(root, 'package.json')) || '{}');
  const deps = Object.assign({}, pj.devDependencies || {}, pj.dependencies || {});
  const has = (n) => !!deps[n];
  const scripts = pj.scripts || {};
  const report = [];
  const fw = [];
  if (has('next')) fw.push('Next.js ' + deps.next);
  if (has('vite')) fw.push('Vite ' + deps.vite);
  if (has('webpack')) fw.push('webpack ' + deps.webpack);
  if (has('react-scripts')) fw.push('Create React App ' + deps['react-scripts']);
  if (has('react')) fw.push('React ' + deps.react);
  if (has('vue')) fw.push('Vue ' + deps.vue);
  if (has('three')) fw.push('three.js ' + deps.three);
  if (has('express')) fw.push('Express ' + deps.express);
  if (has('fastify')) fw.push('Fastify ' + deps.fastify);
  if (has('koa')) fw.push('Koa ' + deps.koa);
  if (has('typescript')) fw.push('TypeScript ' + deps.typescript);
  if (has('electron')) report.push({ level: 'warn', text: 'The project is an Electron app itself: the IDE builds its web part and server, not its own Electron main process' });
  // The project's server: the start script's file, else main, else a usual server file.
  let entry = null;
  const start = scripts.start || '';
  const m = start.match(/(?:^|&&\s*|\s)(?:node|nodemon|ts-node|tsx)\s+(?:--?[\w-]+(?:=\S+)?\s+)*([^\s&|;]+\.(?:c|m)?js)\b/);
  if (m) entry = m[1];
  if (!entry && pj.main && exists(path.join(root, pj.main)) && /\b(listen|createServer)\b/.test(read(path.join(root, pj.main)) || '')) entry = pj.main;
  if (!entry) entry = ['server.js', 'app.js', 'index.js', 'server/index.js', 'src/server.js', 'src/index.js'].find((f) => exists(path.join(root, f)) && /\b(listen|createServer)\s*\(/.test(read(path.join(root, f)) || '')) || null;
  if (!entry && m) entry = m[1]; // built by the build script (e.g. dist/server.js from TypeScript)
  // The built website's folder.
  let web = null;
  const nextConf = ['next.config.js', 'next.config.mjs', 'next.config.ts'].map((f) => read(path.join(root, f))).find(Boolean) || '';
  const nextExport = /output\s*:\s*['"]export['"]/.test(nextConf) || /next\s+export/.test(scripts.build || '');
  if (has('next')) web = nextExport ? 'out' : null;
  else if (has('react-scripts')) web = 'build';
  else if (has('vite') || has('webpack') || has('parcel')) {
    const vc = ['vite.config.js', 'vite.config.ts', 'vite.config.mjs', 'webpack.config.js'].map((f) => read(path.join(root, f))).find(Boolean) || '';
    const od = vc.match(/outDir\s*:\s*['"]([^'"]+)['"]/) || vc.match(/path\s*:\s*path\.resolve\(\s*__dirname\s*,\s*['"]([^'"]+)['"]/);
    web = od ? od[1] : 'dist';
  } else if (!entry && exists(path.join(root, 'index.html'))) web = '.';
  else if (!entry && exists(path.join(root, 'public', 'index.html'))) web = 'public';
  const kind = has('next') && !nextExport ? 'next' : entry ? 'server' : web ? 'static' : null;
  const outputs = [];
  if (web) outputs.push('web');
  if (kind) outputs.push('desktop');
  if (kind === 'next' || kind === 'server') outputs.push('server');
  if (!kind) report.push({ level: 'block', text: 'Nothing to run found: no web build (Vite, webpack, Next.js, index.html) and no server file (start script, main, server.js)' });
  if (pj.workspaces) report.push({ level: 'warn', text: 'npm workspaces are not supported: only the top package is built' });
  if (!exists(path.join(root, 'package-lock.json'))) report.push({ level: 'warn', text: exists(path.join(root, 'yarn.lock')) || exists(path.join(root, 'pnpm-lock.yaml'))
    ? 'Only yarn.lock / pnpm-lock.yaml: package versions are chosen from package.json\'s ranges (npm install once makes package-lock.json for exact versions)'
    : 'No package-lock.json: package versions are chosen from package.json\'s ranges' });
  const eng = pj.engines && pj.engines.node;
  if (eng && !store.satisfies('16.17.1', eng)) report.push({ level: 'warn', text: 'The project asks for Node.js ' + eng + '; the IDE builds and runs it with Node.js 16.17' });
  return { name: pj.name || path.basename(root), version: pj.version || '1.0.0', description: pj.description || '', frameworks: fw, scripts: Object.keys(scripts),
    build: scripts.build || null, start: start || null, entry, web, kind, outputs, nextExport, report };
}

// ---------------------------------------------------------------- the service
// o: { roots: folders that may hold node-store/ (resources/server, IDE/server), workspace, home (IDE state: imported
//      packs in home/node-store, the build tools in home/node-tools), electron (optional { dir, exe }), log(id, line),
//      progress(id, text) }
module.exports = function nodeBuild(o) {
  const ws = () => { fs.mkdirSync(o.workspace, { recursive: true }); return o.workspace; };
  const listFile = () => path.join(ws(), 'projects.json');
  const load = () => { try { return JSON.parse(fs.readFileSync(listFile(), 'utf8')); } catch (e) { return []; } };
  const save = (l) => fs.writeFileSync(listFile(), JSON.stringify(l, null, 1));
  const byId = (id) => { const p = load().find((x) => x.id === id); if (!p) throw new Error('Node project not found: ' + id); return p; };
  const userStore = () => path.join(o.home, 'node-store');
  const builtIn = () => o.roots.filter(Boolean).map((r) => path.join(r, 'node-store')).find((d) => exists(path.join(d, 'index.json'))) || null;
  const storesFor = (p) => [p ? path.join(p.dir, PACK) : null, userStore(), builtIn()].filter((d) => d && exists(path.join(d, 'index.json')));
  const electron = () => o.electron || appBuild.electronDir();
  const running = {};

  function toolchain() {
    const el = electron(); const bi = builtIn();
    const ok = exists(path.join(el.dir, el.exe)) && exists(shellDir());
    return { ok, reason: ok ? null : 'Electron 22 or the program shell (shells/node) is missing', node: '16.17 (Electron 22)', electron: '22',
      builtIn: bi ? store.openStores([bi]).count() : 0, imported: exists(path.join(userStore(), 'index.json')) ? store.openStores([userStore()]).count() : 0, workspace: o.workspace };
  }
  function shellDir() {
    // packaged: resources/shells/node (resources/app.asar/lib/build is this file's folder); source tree: shared/shells/node
    const c = [process.resourcesPath ? path.join(process.resourcesPath, 'shells', 'node') : null, path.join(__dirname, '..', '..', '..', 'shells', 'node'), path.join(__dirname, '..', '..', 'shells', 'node')];
    return c.find((d) => d && exists(path.join(d, 'main.js'))) || c[2];
  }

  // A folder or .zip: the IDE works on its own copy; the project's offline pack is added to this IDE's packs.
  async function importProject(from, name) {
    if (!from || !exists(from)) throw new Error('Choose a Node project folder (with package.json) or a .zip of one');
    const id = crypto.randomBytes(5).toString('hex');
    const dir = path.join(ws(), id); const src = path.join(dir, 'project');
    fs.mkdirSync(dir, { recursive: true });
    try {
      if (fs.statSync(from).isDirectory()) {
        const root = findRoot(from); if (!root) throw new Error('No Node project here: no package.json');
        copyDir(root, src);
      } else if (/\.zip$/i.test(from)) {
        const tmp = path.join(dir, 'unzipped');
        zip.read(fs.readFileSync(from)).forEach((e) => {
          const rel = e.name.replace(/\\/g, '/'); if (/(^|\/)\.\.(\/|$)/.test(rel) || /^\/|^[a-zA-Z]:/.test(rel)) return;
          const out = path.join(tmp, rel);
          if (/\/$/.test(rel)) { fs.mkdirSync(out, { recursive: true }); return; }
          fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, e.data);
        });
        const root = findRoot(tmp); if (!root) throw new Error('No Node project in this .zip: no package.json');
        copyDir(root, src); rmrf(tmp);
      } else throw new Error('Choose a Node project folder (with package.json) or a .zip of one');
      const a = analyze(src);
      const entry = { id, name: name || a.name, source: from, dir: src, importedAt: new Date().toISOString(), analysis: a, builds: [] };
      entry.report = a.report.concat(coverage(entry));
      const l = load(); l.unshift(entry); save(l);
      return entry;
    } catch (e) { rmrf(dir); throw e; }
  }
  // Whether the stores hold the project's packages (an install that writes nothing).
  function coverage(p) {
    const out = [];
    if (exists(path.join(p.dir, PACK, 'index.json'))) out.push({ level: 'ok', text: 'Offline pack of the project: ' + store.openStores([path.join(p.dir, PACK)]).count() + ' packages' });
    const r = store.install(p.dir, storesFor(p), { dryRun: true });
    if (r.mode === 'lock') out.push({ level: 'ok', text: r.installed + ' packages, exactly as package-lock.json says' });
    else {
      if (r.lockMissing) out.push({ level: 'warn', text: r.lockMissing.length + ' locked package versions are not carried offline (' + r.lockMissing.slice(0, 6).join(', ') + (r.lockMissing.length > 6 ? ', …' : '') + '): versions are chosen from package.json. Run "Prepare offline" on a computer with internet for exact versions.' });
      out.push({ level: 'ok', text: r.installed + ' packages from the offline stores' });
      r.chosen.forEach((c) => out.push({ level: 'fix', text: c }));
    }
    r.missing.forEach((m) => out.push({ level: 'block', text: 'Package not available offline: ' + m + ' (Prepare offline on a computer with internet, then import its pack)' }));
    return out;
  }

  // ---- the build tools: node, npm and npx for the project's scripts, all the IDE's Electron as Node.js 16
  function tools() {
    const dir = path.join(o.home, 'node-tools'); fs.mkdirSync(dir, { recursive: true });
    const el = path.join(electron().dir, electron().exe);
    fs.writeFileSync(path.join(dir, 'node.cmd'), '@"' + el + '" %*\r\n');
    fs.writeFileSync(path.join(dir, 'eagle-npm.js'), NPM_JS);
    fs.writeFileSync(path.join(dir, 'npm.cmd'), '@"' + el + '" "%~dp0eagle-npm.js" %*\r\n');
    fs.writeFileSync(path.join(dir, 'npx.cmd'), '@"' + el + '" "%~dp0eagle-npm.js" exec %*\r\n');
    return dir;
  }
  function env(projectDir, extra) {
    const sys = process.env.SystemRoot || 'C:\\Windows';
    const e = { SystemRoot: sys, windir: sys, ComSpec: process.env.ComSpec || path.join(sys, 'System32', 'cmd.exe'), TEMP: process.env.TEMP, TMP: process.env.TMP,
      USERPROFILE: process.env.USERPROFILE, APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA, HOMEDRIVE: process.env.HOMEDRIVE, HOMEPATH: process.env.HOMEPATH,
      PATHEXT: '.COM;.EXE;.BAT;.CMD', NUMBER_OF_PROCESSORS: process.env.NUMBER_OF_PROCESSORS, PROCESSOR_ARCHITECTURE: process.env.PROCESSOR_ARCHITECTURE,
      ELECTRON_RUN_AS_NODE: '1', NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', CI: '1', BROWSERSLIST_IGNORE_OLD_DATA: '1', NO_UPDATE_NOTIFIER: '1',
      npm_config_offline: 'true', npm_config_audit: 'false', npm_config_fund: 'false', FORCE_COLOR: '0' };
    // Only this project's commands, the IDE's node/npm/npx and Windows: nothing installed on this computer is used.
    e.PATH = [path.join(projectDir, 'node_modules', '.bin'), tools(), path.join(sys, 'System32'), sys, path.join(sys, 'System32', 'Wbem')].join(';');
    return Object.assign(e, extra || {});
  }
  function run(cmdline, cwd, e, onLine) {
    return new Promise((resolve) => {
      const c = spawn(e.ComSpec, ['/d', '/s', '/c', '"' + cmdline + '"'], { cwd, env: e, windowsHide: true, windowsVerbatimArguments: true });
      let buf = ''; const lines = [];
      const take = (d) => { buf += d.toString(); let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).replace(/\r$/, '').replace(/\x1b\[[0-9;]*m/g, ''); buf = buf.slice(i + 1); lines.push(l); if (onLine) onLine(l); } };
      c.stdout.on('data', take); c.stderr.on('data', take);
      c.on('error', (err) => { lines.push(err.message); resolve({ code: -1, lines }); });
      c.on('close', (code) => { if (buf) { lines.push(buf); if (onLine) onLine(buf); } resolve({ code, lines }); });
    });
  }
  // npm run <script>: its pre and post scripts too, with npm's variables.
  async function runScript(dir, pj, name, log) {
    const e = env(dir, { npm_lifecycle_event: name, npm_package_name: pj.name || '', npm_package_version: pj.version || '', npm_node_execpath: path.join(electron().dir, electron().exe) });
    for (const n of ['pre' + name, name, 'post' + name]) {
      if (!pj.scripts || !pj.scripts[n]) continue;
      log('> ' + n + ': ' + pj.scripts[n]);
      const r = await run(pj.scripts[n], dir, Object.assign({}, e, { npm_lifecycle_event: n }), log);
      if (r.code !== 0) return r;
    }
    return { code: 0, lines: [] };
  }

  function explain(lines) {
    const text = lines.join('\n'); const out = [];
    const errs = lines.filter((l) => /(error|Error:|ERR!|failed|Cannot find module|Module not found)/.test(l)).slice(0, 15);
    if (errs.length) out.push(errs.join('\n'));
    const hints = [];
    if (/fonts\.googleapis|next\/font\/google|Failed to fetch font/i.test(text)) hints.push('next/font/google downloads fonts while building: use next/font/local with the font files in the project.');
    if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED .*:443|getaddrinfo/i.test(text)) hints.push('The build tried to use the internet; offline builds need everything in the project and its packages.');
    if (/Cannot find module|Module not found|ERR_MODULE_NOT_FOUND/.test(text)) hints.push('A package is missing: Prepare offline on a computer with internet (it packs every package of package-lock.json), then import the pack.');
    if (/was compiled against a different Node\.js version|NODE_MODULE_VERSION|\.node is not a valid Win32/i.test(text)) hints.push('A native package was built for another Node.js: it needs a build for Electron 22 (Node.js 16).');
    if (/Unsupported engine|requires Node|SyntaxError: Unexpected token/i.test(text)) hints.push('A package needs a newer Node.js than 16: use an older version of it.');
    return (out.join('\n') + (hints.length ? '\n\n' + hints.join('\n') : '')).trim() || lines.slice(-20).join('\n');
  }

  // Builds the chosen outputs (web, desktop, server). o2: { outputs, title, version, port, color }.
  async function build(id, o2) {
    const p = byId(id); o2 = o2 || {};
    const outputs = (o2.outputs || p.analysis.outputs).filter((x) => OUTPUTS.includes(x) && p.analysis.outputs.includes(x));
    if (!outputs.length) throw new Error(p.analysis.outputs.length ? 'Choose what to build: ' + p.analysis.outputs.join(', ') : 'Nothing can be built from this project');
    if (running[id]) throw new Error('This project is being built');
    running[id] = true;
    const started = Date.now(); const lines = [];
    const log = (l) => { lines.push(l); if (o.log) o.log(id, l); };
    const prog = (t) => { log('== ' + t); if (o.progress) o.progress(id, t); };
    const stores = storesFor(p);
    try {
      const pj = JSON.parse(read(path.join(p.dir, 'package.json')));
      prog('Installing packages from the offline stores');
      const inst = store.install(p.dir, stores, {});
      log(inst.installed + ' packages installed (' + (inst.mode === 'lock' ? 'as package-lock.json says' : 'versions chosen from package.json') + ')');
      inst.chosen.forEach((c) => log('  version: ' + c));
      if (inst.scripts.length) log('Install scripts not run (offline): ' + inst.scripts.join('; '));
      if (inst.missing.length) throw new Error('Packages not available offline: ' + inst.missing.join(', ') + '\nPrepare offline on a computer with internet, then import the pack.');
      if (p.analysis.build) {
        prog('Building: npm run build (' + p.analysis.build + ')');
        const r = await runScript(p.dir, pj, 'build', log);
        if (r.code !== 0) throw new Error('npm run build failed.\n' + explain(lines));
      }
      const a = analyze(p.dir); // the build may have written the server file or the website
      const outDir = path.join(path.dirname(p.dir), 'out'); fs.mkdirSync(outDir, { recursive: true });
      const title = o2.title || p.name; const folder = appBuild.safeName(title, 'App');
      const version = o2.version || a.version;
      const results = [];
      if (outputs.includes('web')) {
        prog('Writing the website folder');
        const from = path.join(p.dir, a.web);
        if (!a.web || !exists(path.join(from, 'index.html'))) throw new Error('The build did not write a website (' + (a.web || '?') + '/index.html not found)');
        const to = path.join(outDir, folder + '-web'); rmrf(to); copyDir(from, to, a.web === '.' ? SKIP_DIRS.concat([PACK]) : []);
        results.push({ output: 'web', path: to, files: countFiles(to) });
      }
      for (const mode of ['desktop', 'server'].filter((x) => outputs.includes(x))) {
        prog('Making the ' + (mode === 'desktop' ? 'desktop' : 'server') + ' program (Electron 22)');
        results.push(await makeExe(p, a, mode, { title, folder, version, port: o2.port, color: o2.color }, stores, outDir, log));
      }
      const entry = { ok: true, at: new Date().toISOString(), seconds: Math.round((Date.now() - started) / 1000), outputs: results, install: { mode: inst.mode, packages: inst.installed, chosen: inst.chosen, scripts: inst.scripts, native: inst.native } };
      record(id, entry); return entry;
    } catch (e) {
      const entry = { ok: false, at: new Date().toISOString(), seconds: Math.round((Date.now() - started) / 1000), error: e.message };
      record(id, entry); throw e;
    } finally { delete running[id]; }
  }

  // The exe: Electron 22 with the program shell and the project (only what runs: production packages).
  async function makeExe(p, a, mode, o3, stores, outDir, log) {
    const el = electron();
    const dir = path.join(outDir, o3.folder + '-' + mode); rmrf(dir);
    const exeName = o3.folder + (mode === 'server' ? ' Server' : '');
    appBuild.copyElectron(el, dir, exeName);
    const appDir = path.join(dir, 'resources', 'app');
    appBuild.copyTree(shellDir(), appDir);
    const projDir = path.join(appDir, 'project');
    const kind = a.kind;
    if (kind === 'static') {
      copyDir(path.join(p.dir, a.web), path.join(projDir, 'www'), a.web === '.' ? SKIP_DIRS.concat([PACK]) : []);
    } else {
      copyDir(p.dir, projDir, SKIP_DIRS.filter((d) => d !== '.next').concat([PACK]));
      log('Installing the packages the program needs to run (no devDependencies)');
      const inst = store.install(projDir, stores, { production: true });
      if (inst.missing.length) throw new Error('Packages not available offline: ' + inst.missing.join(', '));
      // Next.js's compiler (SWC, ~120 MB) builds; the production server runs without it.
      const nx = path.join(projDir, 'node_modules', '@next');
      if (kind === 'next' && exists(nx)) fs.readdirSync(nx).filter((n) => /^swc-/.test(n)).forEach((n) => rmrf(path.join(nx, n)));
      rmrf(path.join(projDir, '.next', 'cache'));
    }
    const ver = String(o3.version || '1.0.0');
    const conf = { title: o3.title, mode, kind, entry: kind === 'server' ? a.entry : undefined, www: kind === 'static' ? 'www' : undefined, port: Number(o3.port) || 0, version: ver };
    fs.writeFileSync(path.join(appDir, 'eagle-node.json'), JSON.stringify(conf, null, 1));
    fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ name: 'eagle-node-' + o3.folder.toLowerCase().replace(/[^a-z0-9-]/g, '-'), productName: o3.title, version: (ver + '.0.0').split('.').slice(0, 3).join('.'), main: 'main.js', private: true }, null, 1));
    const icons = appBuild.iconSet({}, o3.color || (mode === 'server' ? '#2e7d32' : '#1565c0'), [16, 24, 32, 48, 64, 128, 256]);
    fs.writeFileSync(path.join(appDir, 'icon.png'), icons[256]);
    const icoFile = path.join(appDir, 'icon.ico'); fs.writeFileSync(icoFile, appBuild.ico(icons));
    const rc = appBuild.rceditExe(); let branded = false;
    if (rc && exists(rc)) {
      const v4 = (ver.replace(/[^\d.]/g, '') + '.0.0.0').split('.').filter((x) => x !== '').slice(0, 4).join('.');
      await new Promise((resolve) => { const c = spawn(rc, [path.join(dir, exeName + '.exe'), '--set-icon', icoFile, '--set-file-version', v4, '--set-product-version', v4,
        '--set-version-string', 'FileDescription', o3.title, '--set-version-string', 'ProductName', o3.title, '--set-version-string', 'OriginalFilename', exeName + '.exe'], { windowsHide: true }); c.on('close', (code) => { branded = code === 0; resolve(); }); c.on('error', () => resolve()); });
    }
    fs.writeFileSync(path.join(dir, appBuild.MARK), JSON.stringify({ app: p.name, edition: 'node-' + mode, version: ver, built: new Date().toISOString(), exe: exeName + '.exe' }, null, 1));
    return { output: mode, path: dir, exe: path.join(dir, exeName + '.exe'), kind, branded, size: dirSize(dir) };
  }
  function record(id, entry) { const l = load(); const p = l.find((x) => x.id === id); if (!p) return; p.builds = [entry].concat(p.builds || []).slice(0, 10); save(l); }

  // Prepare offline (on a computer with internet): the project's packages into its pack (.eagle-offline/), which is
  // carried with the project (GitHub, USB) or exported as a .zip.
  async function prepareOffline(folder, progressFn) {
    const root = findRoot(folder); if (!root) throw new Error('No package.json in ' + folder);
    const r = await store.prepare(root, path.join(root, PACK), progressFn);
    return Object.assign({ pack: path.join(root, PACK), packages: store.openStores([path.join(root, PACK)]).count() }, r);
  }
  // A pack (a folder with index.json, or a .zip of one) into this IDE's packs.
  function importPack(from) {
    let dir = from; let tmp = null;
    if (/\.zip$/i.test(from)) {
      tmp = path.join(o.home, 'pack-import-' + Date.now()); dir = tmp;
      zip.read(fs.readFileSync(from)).forEach((e) => { const rel = e.name.replace(/\\/g, '/'); if (/(^|\/)\.\.(\/|$)/.test(rel) || /^\/|^[a-zA-Z]:/.test(rel) || /\/$/.test(rel)) return; const out = path.join(tmp, rel); fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, e.data); });
    }
    const idx = (function find(d, depth) { if (exists(path.join(d, 'index.json'))) return d; if (depth > 2) return null; for (const e of fs.readdirSync(d, { withFileTypes: true })) if (e.isDirectory()) { const r = find(path.join(d, e.name), depth + 1); if (r) return r; } return null; })(dir, 0);
    try {
      if (!idx) throw new Error('Not an offline pack: no index.json');
      const added = store.mergeStore(idx, userStore());
      return { added, total: store.openStores([userStore()]).count() };
    } finally { if (tmp) rmrf(tmp); }
  }

  return {
    toolchain, list: () => load(), get: byId, importProject, build, prepareOffline, importPack,
    remove: (id) => { const l = load(); const p = l.find((x) => x.id === id); if (!p) return false; rmrf(path.dirname(p.dir)); save(l.filter((x) => x.id !== id)); return true; },
    refresh: (id) => { const l = load(); const p = l.find((x) => x.id === id); if (!p) throw new Error('Node project not found'); p.analysis = analyze(p.dir); p.report = p.analysis.report.concat(coverage(p)); save(l); return p; }
  };
};
function countFiles(d) { let n = 0; (function w(x) { for (const e of fs.readdirSync(x, { withFileTypes: true })) { if (e.isDirectory()) w(path.join(x, e.name)); else n++; } })(d); return n; }
function dirSize(d) { let n = 0; (function w(x) { for (const e of fs.readdirSync(x, { withFileTypes: true })) { const p = path.join(x, e.name); if (e.isDirectory()) w(p); else n += fs.statSync(p).size; } })(d); return n; }

// npm for the project's scripts: "npm run <script>" (and run-script, exec / npx). Packages come from the IDE.
const NPM_JS = `'use strict';
// npm of the Eagle IIMS IDE's Node build engine: runs the project's scripts; packages come from the IDE's offline stores.
const { spawnSync } = require('child_process'); const fs = require('fs'); const path = require('path');
const args = process.argv.slice(2); const cmd = args[0];
const pj = (() => { try { return JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')); } catch (e) { return {}; } })();
const sh = (line) => spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '"' + line + '"'], { stdio: 'inherit', windowsVerbatimArguments: true }).status;
if (cmd === '--version' || cmd === '-v') { console.log('8.19.2'); process.exit(0); }
if (cmd === 'run' || cmd === 'run-script' || cmd === 'start' || cmd === 'test') {
  const name = cmd === 'start' || cmd === 'test' ? cmd : args[1];
  const extra = args.slice(cmd === 'start' || cmd === 'test' ? 1 : 2).filter((a, i, l) => !(a === '--' && i === l.indexOf('--')));
  if (!name || !pj.scripts || !pj.scripts[name]) { console.error('npm: no script "' + name + '" in package.json'); process.exit(1); }
  for (const n of ['pre' + name, name, 'post' + name]) {
    if (!pj.scripts[n]) continue;
    const code = sh(pj.scripts[n] + (n === name && extra.length ? ' ' + extra.join(' ') : ''));
    if (code) process.exit(code);
  }
  process.exit(0);
}
if (cmd === 'exec' || cmd === 'x') { const rest = args.slice(1).filter((a) => a !== '--' && !/^--(yes|no)$/.test(a) && a !== '-y'); process.exit(sh(rest.join(' ')) || 0); }
if (cmd === 'install' || cmd === 'i' || cmd === 'ci') { console.log('npm: packages are installed by the Eagle IIMS IDE from its offline stores'); process.exit(0); }
console.error('npm ' + cmd + ': not available offline in the Eagle IIMS IDE'); process.exit(1);
`;
module.exports.analyze = analyze;
module.exports.OUTPUTS = OUTPUTS;
