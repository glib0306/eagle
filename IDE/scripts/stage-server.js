'use strict';
// Assembles a clean, self-contained Eagle Engine for the Eagle IIMS IDE package in IDE/build/server (resources/server
// of EagleIDE.exe, and the server of every branded server the IDE builds):
// program files, built console, production node_modules, Eagle Engine's MySQL 5.6 and the Node.js 12
// runtime that runs it (runtime/node.exe). Configuration, secrets, databases and logs of this
// development copy (IDE/server) are NOT included: an installed server creates its own on first start.
// Run with the system Node.js 12 (from IDE): npm run stage
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const SRC = path.resolve(__dirname, '..', 'server');
const OUT = path.resolve(__dirname, '..', 'build', 'server');

if (!/^v12\./.test(process.version)) { console.error('Stage with Node.js 12 (found ' + process.version + '): runtime/node.exe is copied from the running Node.'); process.exit(1); }
if (!fs.existsSync(path.join(SRC, 'runtime', 'dist', 'index.html'))) { console.error('Build the App Runtime first: npm run build:server (in IDE)'); process.exit(1); }
if (!fs.existsSync(path.join(SRC, 'mysql', 'bin', 'mysqld.exe'))) { console.error('IDE/server/mysql is missing'); process.exit(1); }

function copy(rel, filter) {
  const from = path.join(SRC, rel);
  const to = path.join(OUT, rel);
  const walk = (a, b) => {
    const st = fs.statSync(a);
    if (st.isDirectory()) {
      fs.mkdirSync(b, { recursive: true });
      fs.readdirSync(a).forEach((n) => { const r = path.relative(SRC, path.join(a, n)); if (!filter || filter(r)) walk(path.join(a, n), path.join(b, n)); });
    } else {
      fs.copyFileSync(a, b);
    }
  };
  walk(from, to);
}

console.log('Staging Eagle Engine into ' + OUT);
fs.rmSync ? fs.rmSync(OUT, { recursive: true, force: true }) : fs.rmdirSync(OUT, { recursive: true });
fs.mkdirSync(OUT, { recursive: true });

// Production manifest and lock only: the staged server installs its runtime modules and nothing else (the build
// tools of the console and the App Runtime are devDependencies of the source tree).
const pkg = JSON.parse(fs.readFileSync(path.join(SRC, 'package.json'), 'utf8'));
delete pkg.devDependencies;
fs.writeFileSync(path.join(OUT, 'package.json'), JSON.stringify(pkg, null, 2));
const lock = JSON.parse(fs.readFileSync(path.join(SRC, 'package-lock.json'), 'utf8'));
Object.keys(lock.dependencies || {}).forEach((k) => { if (lock.dependencies[k].dev) delete lock.dependencies[k]; });
fs.writeFileSync(path.join(OUT, 'package-lock.json'), JSON.stringify(lock, null, 2));
copy('bin');
copy('src');
copy('tools');
// Eagle App Runtime (/run/): the web edition of the applications, and the files the Eagle IIMS IDE builds the exe and web editions from.
if (!fs.existsSync(path.join(SRC, 'runtime', 'dist', 'files.json'))) { console.error('Build the App Runtime first: npm run build:server (in IDE)'); process.exit(1); }
copy(path.join('runtime', 'dist'));
copy('mysql', (r) => !/^mysql[\\/](data)([\\/]|$)/.test(r)); // never a live data folder, only data-template
// Licensing shared by the Eagle IIMS programs (eagle_IIMS/shared/node), found by src/security/license.js in shared/.
fs.mkdirSync(path.join(OUT, 'shared'), { recursive: true });
['license.js', 'qr-bmp.js'].forEach((f) => fs.copyFileSync(path.join(SRC, '..', '..', 'shared', 'node', f), path.join(OUT, 'shared', f)));

// Prediction models: the model worker, and a copy of Python 3.7 in python/runtime (trimmed: no docs, headers, Tcl/Tk,
// test suites, pip or installed packages; model plugins bring their own libraries).
copy('python', (r) => !/^python[\\/]runtime([\\/]|$)/.test(r) && !/__pycache__/.test(r));
const PY = process.env.EAGLE_BUNDLE_PYTHON || path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Python', 'Python37');
if (!fs.existsSync(path.join(PY, 'python.exe'))) { console.error('Python 3.7 to bundle not found in ' + PY + ' (set EAGLE_BUNDLE_PYTHON to its folder)'); process.exit(1); }
const pyVersion = execFileSync(path.join(PY, 'python.exe'), ['-I', '-c', 'import sys; print("%d.%d.%d" % sys.version_info[:3])']).toString().trim();
if (!/^3\.7\./.test(pyVersion)) { console.error('Bundle Python 3.7 (the last version for Windows 7); ' + PY + ' is ' + pyVersion); process.exit(1); }
const PY_SKIP = /^(Doc|include|libs|Scripts|tcl|Tools|NEWS\.txt|pythonw\.exe|Lib[\\/](site-packages[\\/].+|test|idlelib|tkinter|turtledemo|turtle\.py|ensurepip|venv|pydoc_data|lib2to3[\\/]tests|distutils[\\/]tests|unittest[\\/]test|ctypes[\\/]test|sqlite3[\\/]test|tkinter)|DLLs[\\/](_tkinter\.pyd|tcl86t\.dll|tk86t\.dll))([\\/]|$)|__pycache__/;
(function copyPy(a, b) {
  fs.mkdirSync(b, { recursive: true });
  fs.readdirSync(a).forEach((n) => {
    const from = path.join(a, n); const rel = path.relative(PY, from);
    if (PY_SKIP.test(rel)) return;
    if (fs.statSync(from).isDirectory()) copyPy(from, path.join(b, n)); else fs.copyFileSync(from, path.join(b, n));
  });
})(PY, path.join(OUT, 'python', 'runtime'));
const hello = execFileSync(path.join(OUT, 'python', 'runtime', 'python.exe'), ['-I', '-u', path.join(OUT, 'python', 'eagle_models.py')], { input: '{"id":1,"op":"hello"}\n' }).toString();
if (!/"ok": ?true/.test(hello)) { console.error('The bundled Python could not run the model worker: ' + hello); process.exit(1); }
console.log('  python/runtime = Python ' + pyVersion + ' (model worker answers)');

// APK engine of the IDE (shared/node/build/android-build.js): JDK 8, Gradle 5.4.1, Android SDK (build-tools 28.0.3,
// android-28) and the offline library repository (scripts/android-repo.js). Sources of the Android platform, its
// emulator skins and project templates are not needed to build.
const ANDROID_SKIP = /^android[\\/](sdk[\\/]platforms[\\/][^\\/]+[\\/](android-stubs-src\.jar|skins|templates)|jdk[\\/](src\.zip|sample|demo|man))([\\/]|$)/;
['jdk/bin/javac.exe', 'gradle/bin/gradle.bat', 'sdk/build-tools/28.0.3/aapt2.exe', 'sdk/platforms/android-30/android.jar', 'repo/index.json'].forEach((f) => {
  if (!fs.existsSync(path.join(SRC, 'android', f))) { console.error('The Android toolchain is incomplete: IDE/server/android/' + f + ' is missing'); process.exit(1); }
});
copy('android', (r) => !ANDROID_SKIP.test(r));
console.log('  android = JDK 8, Gradle 5.4.1, Android SDK 30, ' + Object.keys(JSON.parse(fs.readFileSync(path.join(SRC, 'android', 'repo', 'index.json'), 'utf8'))).length + ' offline libraries');

// Node build engine of the IDE (shared/node/build/node-build.js): the packages it carries offline (scripts/node-store.js).
if (!fs.existsSync(path.join(SRC, 'node-store', 'index.json'))) { console.error('The Node package store is missing: run "node scripts/node-store.js" (online) once'); process.exit(1); }
copy('node-store', () => true);
console.log('  node-store = ' + Object.keys(JSON.parse(fs.readFileSync(path.join(SRC, 'node-store', 'index.json'), 'utf8'))).length + ' offline Node packages');

fs.mkdirSync(path.join(OUT, 'runtime'), { recursive: true });
fs.copyFileSync(process.execPath, path.join(OUT, 'runtime', 'node.exe'));
console.log('  runtime/node.exe = Node.js ' + process.version);

console.log('  installing production dependencies (express, mysql2, ws)…');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
execFileSync(npm, ['ci', '--only=production', '--no-audit', '--no-fund', '--ignore-scripts'], { cwd: OUT, stdio: 'inherit' });

// Package documentation is not needed at runtime (and the project ships no .md files).
(function strip(dir) {
  fs.readdirSync(dir).forEach((n) => {
    const p = path.join(dir, n);
    if (fs.statSync(p).isDirectory()) strip(p);
    else if (/\.(md|markdown)$/i.test(n)) fs.unlinkSync(p);
  });
})(path.join(OUT, 'node_modules'));

// Sanity check: the staged server's modules load on the bundled runtime.
execFileSync(path.join(OUT, 'runtime', 'node.exe'), ['-e', "require('express');require('mysql2');require('ws');require('jsqr');require('./src/core/config');require('./src/core/control');require('./src/security/license');console.log('  modules load on bundled Node ' + process.version)"], { cwd: OUT, stdio: 'inherit' });

let bytes = 0; let files = 0;
(function size(p) { const st = fs.statSync(p); if (st.isDirectory()) fs.readdirSync(p).forEach((n) => size(path.join(p, n))); else { bytes += st.size; files++; } })(OUT);
console.log('Staged ' + files + ' files, ' + Math.round(bytes / 1048576) + ' MB');
