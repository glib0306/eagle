'use strict';
// Builds the Windows application of an Eagle IIMS desktop program: dist/<Name>-win32-x64/<Name>.exe (Electron 22, runs
// on Windows 7 SP1 x64 and later). Each program's scripts/package.js calls this with its own settings.
//  o.root           the program folder
//  o.name           product and executable name (e.g. 'EagleIDE')
//  o.icon           icon file in assets/ (e.g. 'ide.ico')
//  o.description    Windows file description
//  o.keep           regular expression of the program's files that go into app.asar (paths like /main.js)
//  o.runtimeModules node modules copied in from the shared node_modules: [{ name, files? }]
//  o.copy           files from eagle_IIMS/shared copied in: [[from (relative to shared), to (relative to the app)]]
//  o.buildEngine    true: the application build engine (shared/node/build -> lib/build), the Windows shell and rcedit
//                   (plain files next to app.asar: resources/shells, resources/rcedit) for the Eagle IIMS IDE
//  o.afterCopy      further steps (buildPath) => void
//  o.asar, o.extraResource, o.requires   passed on / checked before building
//  o.out            output folder (default <root>/dist)
const path = require('path');
const fs = require('fs');
const packager = require('electron-packager');

const SHARED = path.join(__dirname, '..');

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  fs.readdirSync(src).forEach((n) => {
    if (n === 'node_modules' || /\.(md|markdown)$/i.test(n)) return;
    const s = path.join(src, n); const d = path.join(dst, n);
    if (fs.statSync(s).isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d);
  });
}

function copyBuildEngine(buildPath) {
  const lib = path.join(buildPath, 'lib', 'build');
  fs.mkdirSync(lib, { recursive: true });
  fs.readdirSync(path.join(SHARED, 'node', 'build')).filter((n) => /\.js$/.test(n)).forEach((n) => fs.copyFileSync(path.join(SHARED, 'node', 'build', n), path.join(lib, n)));
  const resources = path.join(buildPath, '..');
  const copy = (src, dst) => {
    fs.mkdirSync(dst, { recursive: true });
    fs.readdirSync(src).forEach((n) => {
      if (n === 'src' || n === 'build-template.js') return; // template sources stay in the source tree
      const s = path.join(src, n); const d = path.join(dst, n);
      if (fs.statSync(s).isDirectory()) copy(s, d); else fs.copyFileSync(s, d);
    });
  };
  copy(path.join(SHARED, 'shells'), path.join(resources, 'shells'));
  const rcedit = path.join(path.dirname(require.resolve('rcedit/package.json')), 'bin', 'rcedit-x64.exe');
  fs.mkdirSync(path.join(resources, 'rcedit'), { recursive: true });
  fs.copyFileSync(rcedit, path.join(resources, 'rcedit', 'rcedit-x64.exe'));
}

// The Eagle IIMS programs speak English and Chinese only: Chromium's other user-interface languages (locales/*.pak,
// about 27 MB) are left out. Chromium falls back to en-US where the Windows language has no file. Returns bytes freed.
const LOCALES = ['en-US.pak', 'zh-CN.pak'];
function pruneLocales(dir) {
  const loc = path.join(dir, 'locales');
  if (!fs.existsSync(loc)) return 0;
  let freed = 0;
  fs.readdirSync(loc).filter((n) => /\.pak$/.test(n) && LOCALES.indexOf(n) < 0).forEach((n) => { const f = path.join(loc, n); freed += fs.statSync(f).size; fs.unlinkSync(f); });
  return freed;
}

module.exports = function packageApp(o) {
  const pkg = require(path.join(o.root, 'package.json'));
  const missing = [path.join('assets', o.icon)].concat(o.requires || []).filter((f) => !fs.existsSync(path.join(o.root, f)));
  if (missing.length) { console.error('Missing ' + missing.join(', ') + ': run "npm run build" and "npm run icons" first'); process.exit(1); }
  // Runtime modules come from the node_modules folder shared by the Eagle IIMS projects, not from a pruned local one.
  const afterCopy = (buildPath, electronVersion, platform, arch, done) => {
    try {
      (o.runtimeModules || []).forEach((m) => {
        const from = path.dirname(require.resolve(m.name + '/package.json', { paths: [o.root] }));
        (m.files || ['']).forEach((f) => {
          const src = path.join(from, f); const dst = path.join(buildPath, 'node_modules', m.name, f);
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          if (fs.statSync(src).isDirectory()) copyDir(src, dst); else fs.copyFileSync(src, dst);
        });
      });
      (o.copy || []).forEach(([from, to]) => {
        const dst = path.join(buildPath, to);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(path.join(SHARED, from), dst);
      });
      if (o.buildEngine) copyBuildEngine(buildPath);
      if (o.afterCopy) o.afterCopy(buildPath);
      done();
    } catch (e) { done(e); }
  };
  return packager({
    dir: o.root,
    out: o.out || path.join(o.root, 'dist'), // o.out: another output folder (e.g. the setup image's)
    overwrite: true,
    platform: 'win32',
    arch: 'x64',
    electronVersion: pkg.devDependencies.electron,
    name: o.name,
    executableName: o.name,
    appVersion: pkg.version,
    buildVersion: pkg.version,
    appCopyright: 'Eagle IIMS 2.0',
    icon: path.join(o.root, 'assets', o.icon),
    asar: o.asar === undefined ? true : o.asar,
    prune: false,
    ignore: (p) => p !== '' && !o.keep.test(p),
    extraResource: o.extraResource,
    afterCopy: [afterCopy],
    win32metadata: { CompanyName: 'Eagle IIMS', FileDescription: o.description, ProductName: o.productName || 'Eagle IIMS ' + o.name, InternalName: o.name, OriginalFilename: o.name + '.exe' }
  }).then((dirs) => {
    dirs.forEach((d) => { const freed = pruneLocales(d); console.log('Built ' + path.join(d, o.name + '.exe') + (freed ? ' (' + Math.round(freed / 1048576) + ' MB of unused Chromium languages left out)' : '')); });
  }).catch((e) => { console.error(e); process.exit(1); });
};
