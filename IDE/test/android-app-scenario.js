'use strict';
// Android edition of an application (shared/node/build/android-app.js), end to end and offline: the Eagle App Runtime
// (server/runtime/dist) built into an APK by the IDE's APK engine through the same build service the IDE uses
// (app:build with target 'android'), then the APK checked: signed and verified for Android 6.0, its package, versions,
// launcher icon, the runtime and eagle-app.json in its assets, and the WebView shell's code. Also: a test build installs
// beside the released one (its own package), 127.0.0.1 is refused, package names stay valid Java.
// Run: node IDE/test/android-app-scenario.js (KEEP=1 keeps the work folder).
const fs = require('fs');
const os = require('os');
const path = require('path');
const androidBuild = require('../../shared/node/build/android-build');
const androidApp = require('../../shared/node/build/android-app');
const zip = require('../../shared/node/build/zip');

const W = fs.mkdtempSync(path.join(os.tmpdir(), 'eagle-apkapp-'));
const SERVER = path.join(__dirname, '..', 'server');
let failed = 0;
const ok = (cond, what, extra) => { console.log((cond ? '  ok   ' : '  FAIL ') + what + (cond || !extra ? '' : '\n         ' + String(extra).split('\n').join('\n         '))); if (!cond) failed++; };

function runtimeFiles() {
  const root = path.join(SERVER, 'runtime', 'dist'); const files = [];
  (function walk(d, rel) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const r = rel + e.name; if (e.isDirectory()) walk(path.join(d, e.name), r + '/'); else files.push({ path: r, data: fs.readFileSync(path.join(d, e.name)) }); } })(root, '');
  return { version: 'test', files };
}

(async () => {
  console.log('work', W);
  ok(androidApp.packageName('SmartFarm') === 'com.eagle.apps.smartfarm', 'package name: SmartFarm → com.eagle.apps.smartfarm');
  ok(androidApp.packageName('my-app.new.2go', true) === 'com.eagle.apps.my_app.new_app.a2go.test', 'package name stays valid Java: ' + androidApp.packageName('my-app.new.2go', true));
  ok(androidApp.versionCode('2.3.4') === 20304 && androidApp.versionCode('1') === 10000, 'version 2.3.4 → versionCode 20304');

  const android = androidBuild({ roots: [SERVER], workspace: path.join(W, 'android-ws'), home: path.join(W, 'android-home') });
  ok(android.toolchain().ok, 'APK engine ready');
  const runtime = runtimeFiles();
  const base = { code: 'FieldOps', title: 'Field Ops & "Co"', version: '2.3.4', server: 'http://192.168.0.10:46101', color: '#2e7d32', locked: true, icons: {}, runtime, out: path.join(W, 'out') };

  let refused = null; try { await androidApp.buildAndroid(Object.assign({}, base, { server: 'http://127.0.0.1:46101' }), android); } catch (e) { refused = e.message; }
  ok(refused && /network address/.test(refused), '127.0.0.1 refused (phones cannot reach it)');

  // Through the build service, as the IDE's Build › Applications page does.
  const svc = require('../../shared/node/build/service')({ mode: 'release', app: { getPath: () => W }, dialog: null, shell: null, win: () => null, send: (c, d) => { if (d && d.text) console.log('    ' + d.text); },
    settings: () => ({ server: { host: '127.0.0.1', apiPort: 46101 }, buildDir: base.out }), save: () => {}, client: () => null, android: () => android });
  ok(svc['app:buildInfo']().editions.indexOf('android') >= 0, 'the build page offers the Android edition');
  const appBuild = require('../../shared/node/build/app-build');
  const fetchRuntime = appBuild.fetchRuntime; appBuild.fetchRuntime = async () => runtime; // the runtime from disk instead of a running Eagle Engine
  const t0 = Date.now();
  let r;
  try { r = await svc['app:build']({ code: base.code, title: base.title, version: base.version, server: base.server, color: base.color, targets: ['android', 'web'], icons: {} }); }
  catch (e) { ok(false, 'Android edition built', e.message); }
  finally { appBuild.fetchRuntime = fetchRuntime; }
  if (r) {
    const a = r.results.find((x) => x.edition === 'android');
    ok(a && fs.existsSync(a.apk), 'Android edition built in ' + Math.round((Date.now() - t0) / 1000) + ' s: ' + (a && path.basename(a.apk)) + ' (' + (a && Math.round(a.bytes / 1024)) + ' KB)');
    ok(r.results.some((x) => x.edition === 'web'), 'web edition built in the same run');
    ok(a.verified && a.minSdk === 21 && a.targetSdk === 30, 'signed and verified for Android 6.0; min API ' + a.minSdk + ', target ' + a.targetSdk);
    ok(a.package === 'com.eagle.apps.fieldops', 'package ' + a.package);
    const entries = zip.read(fs.readFileSync(a.apk)); const names = entries.map((e) => e.name);
    const get = (n) => { const e = entries.find((x) => x.name === n); return e ? e.data : null; };
    ok(names.indexOf('assets/www/index.html') >= 0 && names.filter((n) => /^assets\/www\/assets\//.test(n)).length >= 3, 'runtime in the APK assets (' + names.filter((n) => /^assets\/www\//.test(n)).length + ' files)');
    const boot = JSON.parse(get('assets/www/eagle-app.json').toString());
    ok(boot.app === 'FieldOps' && boot.server === 'http://192.168.0.10:46101' && boot.edition === 'android' && boot.locked === true, 'eagle-app.json: app, server, edition android');
    ok(names.indexOf('classes.dex') >= 0 && /app\.eagle\.local/.test(get('classes.dex').toString('latin1')), 'WebView shell compiled (serves http://app.eagle.local/)');
    const guard = get('assets/www/eagle-android.js'); ok(guard && /could not start/.test(guard.toString()) && /noModule/.test(guard.toString()), 'white-page guard in the APK (eagle-android.js: old WebView or startup errors shown)');
    try { new Function(guard.toString()); ok(true, 'guard script parses'); } catch (e) { ok(false, 'guard script parses', e.message); }
    ok(['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi'].every((d) => names.some((n) => new RegExp('res/mipmap-' + d + '[^/]*/ic_launcher\\.png').test(n))), 'launcher icon in every density');
    ok(names.indexOf('META-INF/CERT.RSA') >= 0 || names.some((n) => /^META-INF\/.*\.(RSA|EC)$/.test(n)), 'v1 signature present');
    ok(android.list().length === 0, 'the APK engine keeps no leftover project');
    ok(fs.existsSync(path.join(a.path, appBuild.MARK)), 'output folder marked as an Eagle build (replaced by the next build)');
    // A second build replaces the folder (same package, signed with the same key: installs as an update).
    const again = await androidApp.buildAndroid(Object.assign({}, base, { version: '2.3.5' }), android);
    ok(fs.readdirSync(again.path).filter((f) => /\.apk$/.test(f)).length === 1 && /2\.3\.5\.apk$/.test(again.apk), 'next version replaces the previous build: ' + path.basename(again.apk));
    const test = await androidApp.buildAndroid(Object.assign({}, base, { test: true }), android);
    ok(test.package === 'com.eagle.apps.fieldops.test' && test.path !== again.path, 'test build: its own package and folder (' + test.package + ')');
  }
  if (!process.env.KEEP) fs.rmSync ? fs.rmSync(W, { recursive: true, force: true }) : fs.rmdirSync(W, { recursive: true }); else console.log('kept', W);
  console.log(failed ? '\n' + failed + ' FAILED' : '\nALL PASSED');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
