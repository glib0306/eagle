'use strict';
// APK engine of the Eagle IIMS IDE: imports an Android Studio project and builds its APK on this computer, offline,
// with the Android toolchain the IDE carries next to Eagle Engine (resources/server/android, source: IDE/server/android):
//   jdk/      JDK 8                       gradle/  Gradle 5.4.1            sdk/  build-tools 28.0.3, platform android-30
//   repo/     offline Maven repository (Android Gradle Plugin 3.4.0, AndroidX, support library, ...)
//   repo/index.json       every group:artifact of repo/ with its versions
//   repo/resources.json   the attribute and style names the carried libraries declare (scripts/android-repo.js)
// Android Studio is not needed and nothing is downloaded: every repository of the project is pointed at repo/ (init
// script below), versions the repository does not carry are replaced by the nearest one it carries, and project files
// written for newer Android Studio versions are converted on the IDE's own copy of the project (the original is never
// changed). The IDE builds Java projects: Kotlin sources are refused at import. Projects compile against Android 11 (API 30), the newest platform Android Gradle Plugin 3.4 and the carried
// AndroidX libraries work with; the APK runs on Android 6.0 (API 23) and later when the project's minSdkVersion allows it.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const zip = require('./zip');

const AGP = '3.4.0';
const BUILD_TOOLS = '28.0.3';
const PLATFORM = 30;
const PLATFORM_NAME = 'Android 11 (API 30)';
const ANDROID_6 = 23;
// Copied from a project at import: never its build output, IDE state or this computer's settings.
const SKIP_DIRS = ['build', '.gradle', '.idea', '.cxx', '.externalNativeBuild', 'captures', '.git', '.svn', 'node_modules'];
const SKIP_FILES = /^(local\.properties|.*\.iml|\.DS_Store|Thumbs\.db)$/i;

// ---------------------------------------------------------------- the toolchain
// roots: folders that may hold android/ (the packaged IDE's resources/server, the source tree's IDE/server).
function toolchain(roots) {
  for (const r of roots.filter(Boolean)) {
    const dir = path.join(r, 'android');
    const t = {
      dir, jdk: path.join(dir, 'jdk'), gradle: path.join(dir, 'gradle', 'bin', process.platform === 'win32' ? 'gradle.bat' : 'gradle'),
      sdk: path.join(dir, 'sdk'), repo: path.join(dir, 'repo'), index: path.join(dir, 'repo', 'index.json'),
      buildTools: path.join(dir, 'sdk', 'build-tools', BUILD_TOOLS), platform: path.join(dir, 'sdk', 'platforms', 'android-' + PLATFORM)
    };
    const missing = [['JDK 8', path.join(t.jdk, 'bin', 'javac' + (process.platform === 'win32' ? '.exe' : ''))], ['Gradle 5.4.1', t.gradle],
      ['build-tools ' + BUILD_TOOLS, path.join(t.buildTools, 'aapt2' + (process.platform === 'win32' ? '.exe' : ''))], [PLATFORM_NAME + ' platform', path.join(t.platform, 'android.jar')],
      ['offline library repository', t.index]].filter((x) => !fs.existsSync(x[1])).map((x) => x[0]);
    if (missing.length && missing.length < 5) return Object.assign(t, { ok: false, reason: 'The Android toolchain in ' + dir + ' is incomplete: ' + missing.join(', ') + ' missing' });
    if (!missing.length) {
      let libraries = 0;
      try { libraries = Object.keys(JSON.parse(fs.readFileSync(t.index, 'utf8'))).length; } catch (e) { /* counted below */ }
      return Object.assign(t, { ok: true, versions: { jdk: '8', gradle: '5.4.1', androidGradlePlugin: AGP, buildTools: BUILD_TOOLS, platform: PLATFORM_NAME, minAndroid: 'Android 6.0 (API ' + ANDROID_6 + ')' }, libraries });
    }
  }
  return { ok: false, reason: 'The Android toolchain (android/ with JDK 8, Gradle 5.4.1 and the Android SDK) is not installed with Eagle Engine' };
}

// ---------------------------------------------------------------- versions
const parts = (v) => String(v).split(/[.\-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
function cmp(a, b) {
  const x = parts(a); const y = parts(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const p = x[i]; const q = y[i];
    if (p === undefined) return typeof q === 'number' ? -1 : 1; // 1.0 < 1.0.1, 1.0 > 1.0-beta
    if (q === undefined) return typeof p === 'number' ? 1 : -1;
    if (p === q) continue;
    if (typeof p === 'number' && typeof q === 'number') return p - q;
    if (typeof p === 'number') return 1;
    if (typeof q === 'number') return -1;
    return p < q ? -1 : 1;
  }
  return 0;
}
// The version used for a requested one: itself when carried, else the highest carried one not above it, else the lowest.
function nearest(available, requested) {
  if (!available || !available.length) return null;
  const sorted = available.slice().sort(cmp);
  if (requested && sorted.indexOf(requested) >= 0) return requested;
  const dyn = !requested || /[+\[\]()]|latest/.test(requested);
  if (dyn) return sorted[sorted.length - 1];
  // Like Gradle, upward first: the lowest carried version above the requested one; else the highest carried (older).
  const above = sorted.filter((v) => cmp(v, requested) > 0);
  return above.length ? above[0] : sorted[sorted.length - 1];
}

// ---------------------------------------------------------------- reading a project
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (e) { return null; } };
const exists = (f) => fs.existsSync(f);
const buildFile = (dir) => ['build.gradle', 'build.gradle.kts'].map((f) => path.join(dir, f)).find(exists) || null;
const settingsFile = (dir) => ['settings.gradle', 'settings.gradle.kts'].map((f) => path.join(dir, f)).find(exists) || null;

// The root of an Android Studio project inside a folder (itself, or the one folder holding settings.gradle).
function findRoot(dir, depth) {
  if (settingsFile(dir) || (buildFile(dir) && /com\.android\.(application|tools\.build)/.test(read(buildFile(dir)) || ''))) return dir;
  if ((depth || 0) >= 3) return null;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory() || SKIP_DIRS.indexOf(e.name) >= 0 || e.name === '__MACOSX') continue;
    const r = findRoot(path.join(dir, e.name), (depth || 0) + 1);
    if (r) return r;
  }
  return null;
}

// Modules named in settings.gradle(.kts): include ':app', ':lib' / include(":app") (with projectDir when given).
function modulesOf(root) {
  const s = read(settingsFile(root) || '') || '';
  const names = [];
  const re = /include\s*\(?\s*((?:['"][^'"]+['"]\s*,?\s*)+)\)?/g; let m;
  while ((m = re.exec(s))) (m[1].match(/['"][^'"]+['"]/g) || []).forEach((q) => names.push(q.slice(1, -1).replace(/^:/, '')));
  const dirs = {};
  const pd = /project\s*\(\s*['"]:?([^'"]+)['"]\s*\)\s*\.projectDir\s*=\s*(?:new\s+)?(?:File|file)\s*\(\s*(?:rootDir\s*,\s*|settingsDir\s*,\s*)?['"]([^'"]+)['"]/g;
  while ((m = pd.exec(s))) dirs[m[1]] = m[2];
  if (!names.length && buildFile(root) && /com\.android\.application/.test(read(buildFile(root)))) return [{ name: '', dir: root }];
  return names.filter((n, i) => names.indexOf(n) === i).map((n) => ({ name: n, dir: path.resolve(root, dirs[n] || n.replace(/:/g, '/')) })).filter((x) => buildFile(x.dir));
}

const num = (s, re) => { const m = s.match(re); return m ? Number(m[1]) : null; };
function moduleInfo(mod) {
  const f = buildFile(mod.dir); const s = read(f) || '';
  const app = /com\.android\.application|android\.application\)?|alias\(libs\.plugins\.android\.application\)/.test(s);
  const lib = /com\.android\.library|android\.library\)?|alias\(libs\.plugins\.android\.library\)/.test(s);
  return {
    name: mod.name || '(root)', dir: mod.dir, file: path.basename(f), kts: /\.kts$/.test(f), app, lib,
    kotlin: /kotlin-android|org\.jetbrains\.kotlin\.android|kotlin\("android"\)|plugins\.kotlin\.android/.test(s),
    compileSdk: num(s, /compileSdk(?:Version)?\s*[=(]?\s*(\d+)/), targetSdk: num(s, /targetSdk(?:Version)?\s*[=(]?\s*(\d+)/), minSdk: num(s, /minSdk(?:Version)?\s*[=(]?\s*(\d+)/),
    applicationId: (s.match(/applicationId\s*[=(]?\s*["']([^"']+)["']/) || [])[1] || null, namespace: (s.match(/namespace\s*[=(]?\s*["']([^"']+)["']/) || [])[1] || null,
    native: /externalNativeBuild|ndkBuild|cmake\s*\{/.test(s), viewBinding: /viewBinding\s*(?:=\s*)?true|viewBinding\s*\{\s*enabled\s*=?\s*true/.test(s), compose: /compose\s*(?:=\s*)?true/.test(s)
  };
}

// Dependencies written as coordinates ("group:name:version") in the project's build files and version catalog.
function declaredDependencies(root, mods) {
  const out = [];
  const add = (c) => { const p = c.split(':'); if (p.length >= 3 && /^[\w.\-]+$/.test(p[0]) && /^[\w.\-]+$/.test(p[1])) out.push({ group: p[0], name: p[1], version: p[2].replace(/@.*$/, '') }); };
  [buildFile(root)].concat(mods.map((m) => buildFile(m.dir))).filter(Boolean).forEach((f) => {
    const s = read(f) || ''; const vars = {};
    (s.match(/(?:ext\.|def\s+|val\s+)?(\w+)\s*=\s*["']([\d.]+[\w.\-]*)["']/g) || []).forEach((x) => { const m = x.match(/(\w+)\s*=\s*["']([^"']+)["']/); vars[m[1]] = m[2]; });
    (s.match(/["']([\w.\-]+:[\w.\-]+:[^"'\s]+)["']/g) || []).forEach((q) => add(q.slice(1, -1).replace(/\$\{?(\w+)\}?/g, (m, v) => vars[v] || m)));
  });
  return out;
}

// ---------------------------------------------------------------- version catalog (gradle/libs.versions.toml)
// Gradle 5.4.1 has no version catalogs: libs.x.y references are replaced by their coordinates.
function parseToml(text) {
  const out = {}; let sec = null;
  const value = (v) => {
    v = v.trim();
    if (/^["']/.test(v)) return v.slice(1, v.lastIndexOf(v[0]));
    if (/^\{/.test(v)) { const o = {}; v.slice(1, v.lastIndexOf('}')).split(/,(?![^{]*\})/).forEach((kv) => { const i = kv.indexOf('='); if (i > 0) o[kv.slice(0, i).trim()] = value(kv.slice(i + 1)); }); return o; }
    if (/^\[/.test(v)) return (v.match(/["'][^"']+["']/g) || []).map((x) => x.slice(1, -1));
    return v;
  };
  text.split(/\r?\n/).forEach((line) => {
    const l = line.replace(/\s+#.*$/, '').trim(); if (!l || l[0] === '#') return;
    const s = l.match(/^\[([\w.\-]+)\]$/); if (s) { sec = s[1]; out[sec] = out[sec] || {}; return; }
    const i = l.indexOf('='); if (i < 0 || !sec) return;
    out[sec][l.slice(0, i).trim().replace(/^["']|["']$/g, '')] = value(l.slice(i + 1));
  });
  return out;
}
function catalogOf(root) {
  const t = read(path.join(root, 'gradle', 'libs.versions.toml')); if (!t) return null;
  const c = parseToml(t); const vers = c.versions || {};
  const ver = (v) => (v && typeof v === 'object' ? (v.ref ? vers[v.ref] : v.require || v.strictly || v.prefer) : v);
  const libs = {}; const plugins = {}; const bundles = {};
  Object.keys(c.libraries || {}).forEach((k) => {
    const v = c.libraries[k]; let coord;
    if (typeof v === 'string') coord = v;
    else { const mod = v.module || (v.group + ':' + v.name); const vv = ver(v.version) || (v['version.ref'] ? vers[v['version.ref']] : null); coord = mod + (vv ? ':' + vv : ''); }
    libs[k] = coord;
  });
  Object.keys(c.plugins || {}).forEach((k) => { const v = c.plugins[k]; plugins[k] = typeof v === 'string' ? { id: v.split(':')[0], version: v.split(':')[1] } : { id: v.id, version: ver(v.version) || (v['version.ref'] ? vers[v['version.ref']] : null) }; });
  Object.keys(c.bundles || {}).forEach((k) => { bundles[k] = (c.bundles[k] || []).map((x) => libs[x]).filter(Boolean); });
  const accessor = (k) => k.replace(/[-_.]/g, '.');
  return { libs, plugins, bundles, accessor, versions: vers };
}

// ---------------------------------------------------------------- converting the project copy
// Every change is reported. Applied to the IDE's copy only.
function convert(root, report) {
  const fix = (text) => report.push({ level: 'fix', text });
  const block = (text) => report.push({ level: 'block', text });
  const mods = modulesOf(root);
  const cat = catalogOf(root);
  const files = [settingsFile(root), buildFile(root)].concat(mods.map((m) => buildFile(m.dir))).filter(Boolean).filter((f, i, a) => a.indexOf(f) === i);
  // Android SDK of this IDE.
  fs.writeFileSync(path.join(root, 'local.properties'), '# Written by the Eagle IIMS IDE: its own Android SDK\nsdk.dir=' + toolchainSdk.replace(/\\/g, '/').replace(/:/g, '\\:') + '\n');
  // gradle.properties: AndroidX projects need these switches with Android Gradle Plugin 3.4.
  const gpf = path.join(root, 'gradle.properties'); let gp = read(gpf) || '';
  const usesAndroidX = files.some((f) => /androidx\./.test(read(f) || '')) || (cat && Object.values(cat.libs).some((c) => /^androidx\./.test(c)));
  if (usesAndroidX && !/android\.useAndroidX\s*=\s*true/.test(gp)) { gp += '\nandroid.useAndroidX=true\nandroid.enableJetifier=true\n'; fix('gradle.properties: AndroidX switched on (android.useAndroidX)'); }
  gp = gp.replace(/^\s*(android\.(nonTransitiveRClass|nonFinalResIds|defaults\.buildfeatures\.\w+|experimental\.[\w.]+))\s*=.*$/gm, (m) => { fix('gradle.properties: ' + m.trim() + ' removed (newer Android Gradle Plugin only)'); return ''; });
  gp = gp.replace(/^\s*org\.gradle\.(configuration-cache|unsafe\.configuration-cache|caching\.debug)\s*=.*$/gm, '');
  fs.writeFileSync(gpf, gp);

  files.forEach((f) => {
    const before = read(f); let s = before; const kts = /\.kts$/.test(f); const rel = path.relative(root, f).replace(/\\/g, '/');
    // Version catalog references (libs.androidx.appcompat, libs.bundles.x, alias(libs.plugins.x)).
    if (cat) {
      s = s.replace(/alias\s*\(\s*libs\.plugins\.([\w.]+)\s*\)([ \t]*apply[ \t]*\(?[ \t]*false[ \t]*\)?)?/g, (m, k, ap) => {
        const p = Object.keys(cat.plugins).find((x) => cat.accessor(x) === k); if (!p) return m;
        return 'id' + (kts ? '("' + cat.plugins[p].id + '")' : " '" + cat.plugins[p].id + "'") + (ap ? ' apply false' : '');
      });
      s = s.replace(/libs\.bundles\.([\w.]+)/g, (m, k) => { const b = Object.keys(cat.bundles).find((x) => cat.accessor(x) === k); return b ? '[' + cat.bundles[b].map((c) => '"' + c + '"').join(', ') + ']' : m; });
      s = s.replace(/(implementation|api|compileOnly|runtimeOnly|testImplementation|androidTestImplementation|debugImplementation|releaseImplementation|annotationProcessor|kapt|ksp)\s*\(\s*\[([^\]]*)\]\s*\)/g, (m, conf, list) => list.split(',').map((x) => conf + '(' + x.trim() + ')').join('\n    '));
      s = s.replace(/libs\.((?!versions\.|plugins\.|bundles\.)[\w.]+)/g, (m, k) => { const l = Object.keys(cat.libs).find((x) => cat.accessor(x) === k); return l ? '"' + cat.libs[l] + '"' : m; });
      s = s.replace(/libs\.versions\.([\w.]+)\.get\(\)(\.toInt\(\))?/g, (m, k, toInt) => {
        const v = Object.keys(cat.versions).find((x) => cat.accessor(x) === k); if (!v) return m;
        return toInt || /^\d+$/.test(cat.versions[v]) ? cat.versions[v] : '"' + cat.versions[v] + '"';
      });
    }
    if (kts) {
      // Kotlin DSL of Gradle 5.4.1 (Kotlin 1.3): no trailing commas, build types by name.
      s = s.replace(/,(\s*[)\]])/g, '$1');
      s = s.replace(/^(\s*)(release|debug)\s*\{/gm, '$1getByName("$2") {');
    }
    if (/settings\.gradle/.test(f)) {
      // dependencyResolutionManagement (Gradle 6.8+): the repositories move to the init script; the block goes.
      s = removeBlock(s, 'dependencyResolutionManagement', () => fix(rel + ': dependencyResolutionManagement removed (Gradle 5.4.1 has none; repositories come from the IDE)'));
      s = s.replace(/^\s*enableFeaturePreview\(["']TYPESAFE_PROJECT_ACCESSORS["']\)\s*$/gm, '');
      s = s.replace(/^\s*plugins\s*\{[^}]*foojay[^}]*\}\s*$/gm, '');
    }
    // Kotlin in a project without Kotlin sources (checked at import): its plugin, options and libraries are removed.
    const kotlinRemoved = [];
    s = s.replace(/^[ \t]*(?:apply[ \t]+plugin[ \t]*:[ \t]*["']kotlin-[\w\-]+["']|apply[ \t]*\([ \t]*plugin[ \t]*=[ \t]*["']kotlin-[\w\-]+["'][ \t]*\)|id[ \t]*\(?[ \t]*["'](?:org\.jetbrains\.kotlin\.[\w.\-]+|kotlin-[\w\-]+)["'][ \t]*\)?.*|kotlin[ \t]*\([ \t]*["'][\w\-]+["'][ \t]*\).*|classpath[ \t]*\(?[ \t]*["']org\.jetbrains\.kotlin:[^"']*["'][ \t]*\)?|(?:implementation|api|compileOnly|testImplementation|androidTestImplementation)[ \t]*\(?[ \t]*(?:["']org\.jetbrains\.kotlin[x]?:[^"']*["']|kotlin[ \t]*\([^)]*\))[ \t]*\)?|kapt[ \t]*[("'].*)[ \t]*\r?\n/gm, (m) => { kotlinRemoved.push(m.trim()); return ''; });
    s = removeBlock(s, 'kotlinOptions', () => kotlinRemoved.push('kotlinOptions { }'));
    s = removeBlock(s, 'kotlin', () => kotlinRemoved.push('kotlin { }'));
    s = removeBlock(s, 'kapt', () => kotlinRemoved.push('kapt { }'));
    if (kotlinRemoved.length) fix(rel + ': Kotlin removed (the project has no Kotlin sources): ' + kotlinRemoved.join('; '));
    // Android plugin ids written with a version: the IDE chooses the version.
    s = s.replace(/(id\s*\(?\s*["']com\.android\.(?:application|library|test|dynamic-feature)["']\s*\)?)\s*version\s*\(?\s*["'][^"']*["']\s*\)?/g, '$1');
    // Plugins Android Gradle Plugin 3.4 does not have.
    s = s.replace(/^\s*(?:id\s*\(?\s*["'](?:com\.google\.devtools\.ksp|org\.jetbrains\.kotlin\.plugin\.compose|org\.jetbrains\.kotlin\.plugin\.serialization|com\.google\.dagger\.hilt\.android|com\.google\.gms\.google-services|com\.google\.firebase\.[\w.\-]+)["']\s*\)?.*|alias\s*\(\s*libs\.plugins\.[\w.]+\s*\).*)$/gm, (m) => { block(rel + ': plugin not available offline: ' + m.trim()); return '// ' + m.trim() + ' (not available in the Eagle IIMS IDE)'; });
    // android { ... } written for newer Android Gradle Plugins.
    // Only the value on its own line: the line break after it stays (else "compileSdkVersion 30defaultConfig {").
    s = s.replace(/\bcompileSdk(?:Version)?(?:[ \t]*=[ \t]*|[ \t]*\([ \t]*|[ \t]+)(\d+)(?:[ \t]*\))?/g, (m, n) => { if (Number(n) !== PLATFORM) fix(rel + ': compileSdk ' + n + ' → ' + PLATFORM + ' (the ' + PLATFORM_NAME + ' SDK the IDE carries)'); return kts ? 'compileSdkVersion(' + PLATFORM + ')' : 'compileSdkVersion ' + PLATFORM; });
    s = s.replace(/\bcompileSdkPreview\s*=?\s*["'][^"']+["']/g, kts ? 'compileSdkVersion(' + PLATFORM + ')' : 'compileSdkVersion ' + PLATFORM);
    s = s.replace(/\btargetSdk(?:Version)?(?:[ \t]*=[ \t]*|[ \t]*\([ \t]*|[ \t]+)(\d+)(?:[ \t]*\))?/g, (m, n) => { const v = Math.min(Number(n), PLATFORM); if (v !== Number(n)) fix(rel + ': targetSdk ' + n + ' → ' + v); return kts ? 'targetSdkVersion(' + v + ')' : 'targetSdkVersion ' + v; });
    s = s.replace(/\bminSdk(?:Version)?(?:[ \t]*=[ \t]*|[ \t]*\([ \t]*|[ \t]+)(\d+)(?:[ \t]*\))?/g, (m, n) => (kts ? 'minSdkVersion(' + n + ')' : 'minSdkVersion ' + n));
    s = s.replace(/^\s*buildToolsVersion\s*[=(]?\s*["'][^"']+["']\s*\)?\s*$/gm, () => { fix(rel + ': buildToolsVersion removed (build-tools ' + BUILD_TOOLS + ' is used)'); return ''; });
    s = s.replace(/^\s*namespace\s*=?\s*["']([^"']+)["']\s*$/gm, (m, ns) => { nsOf[path.dirname(f)] = ns; fix(rel + ': namespace ' + ns + ' moved into AndroidManifest.xml (package)'); return ''; });
    s = s.replace(/JavaVersion\.VERSION_(\d+)(?:_(\d+))?/g, (m, a, b) => ((Number(a) > 1 || (Number(a) === 1 && Number(b) > 8)) ? (fix(rel + ': Java ' + (b ? a + '.' + b : a) + ' → Java 8 (JDK 8)'), 'JavaVersion.VERSION_1_8') : m));
    s = s.replace(/^\s*(?:java\s*\{\s*)?toolchain\s*\{[^}]*languageVersion[^}]*\}\s*\}?\s*$/gm, () => { fix(rel + ': Java toolchain removed (JDK 8)'); return ''; });
    // No Java version given: Java 8 (Android Studio 3.5+ compiles lambdas without it; Android Gradle Plugin 3.4 uses Java 7).
    if (/^\s*android\s*\{/m.test(s) && !/\bcompileOptions\b|sourceCompatibility/.test(s)) {
      s = s.replace(/^([ \t]*)android\s*\{/m, (m, ind) => m + '\n' + ind + '    compileOptions {\n' + ind + '        ' + (kts ? 'sourceCompatibility = JavaVersion.VERSION_1_8' : 'sourceCompatibility JavaVersion.VERSION_1_8')
        + '\n' + ind + '        ' + (kts ? 'targetCompatibility = JavaVersion.VERSION_1_8' : 'targetCompatibility JavaVersion.VERSION_1_8') + '\n' + ind + '    }');
      fix(rel + ': Java 8 set (compileOptions), for lambdas and other Java 8 code');
    }
    s = s.replace(/\bpackaging\s*\{/g, () => { fix(rel + ': packaging { } → packagingOptions { }'); return 'packagingOptions {'; });
    s = s.replace(/\bresources\s*\{\s*excludes\s*\+=\s*["']([^"']+)["']\s*\}/g, kts ? 'exclude("$1")' : "exclude '$1'");
    s = s.replace(/^\s*vectorDrawables\s*\{\s*useSupportLibrary\s*=\s*true\s*\}\s*$/gm, kts ? '        vectorDrawables.useSupportLibrary = true' : '        vectorDrawables.useSupportLibrary = true');
    s = s.replace(/isMinifyEnabled\s*=/g, 'minifyEnabled =').replace(/isShrinkResources\s*=/g, 'shrinkResources =');
    if (kts) s = s.replace(/\bminifyEnabled\s*=/g, 'isMinifyEnabled =').replace(/\bshrinkResources\s*=/g, 'isShrinkResources =');
    // buildFeatures (Android Gradle Plugin 4.0+): dataBinding has its own block in 3.4; viewBinding and compose do not exist.
    s = s.replace(/buildFeatures\s*\{([^}]*)\}/g, (m, body) => {
      const out = [];
      if (/dataBinding\s*=?\s*true/.test(body)) out.push(kts ? 'dataBinding.isEnabled = true' : 'dataBinding { enabled = true }');
      if (/viewBinding\s*=?\s*true/.test(body)) block(rel + ': View Binding needs Android Gradle Plugin 3.6 or later');
      if (/compose\s*=?\s*true/.test(body)) block(rel + ': Jetpack Compose (Kotlin) is not supported: the IDE builds Java projects');
      fix(rel + ': buildFeatures { } converted');
      return out.join('\n        ');
    });
    s = removeBlock(s, 'composeOptions', () => fix(rel + ': composeOptions removed'));
    s = s.replace(/^\s*(testInstrumentationRunnerArguments\s*\+=.*|testOptions\s*\{\s*\}|lint\s*\{[^}]*\})\s*$/gm, '');
    s = s.replace(/\blint\s*\{/g, 'lintOptions {');
    // Dependencies of Compose / KSP are of no use without them.
    s = s.replace(/^\s*(?:implementation|debugImplementation|androidTestImplementation)\s*\(?\s*(?:platform\s*\()?["']androidx\.compose[^"']*["']\)?\s*\)?\s*$/gm, '');
    s = s.replace(/^\s*ksp\s*\(?\s*["'][^"']+["']\s*\)?\s*$/gm, (m) => { block(rel + ': KSP processor not available: ' + m.trim()); return ''; });
    s = s.replace(/^\s*(implementation|api)\s*\(?\s*platform\s*\(\s*["'][^"']+["']\s*\)\s*\)?\s*$/gm, (m) => { fix(rel + ': BOM removed: ' + m.trim()); return ''; });
    if (s !== before) fs.writeFileSync(f, s);
  });
  // Resource and attribute names the project declares itself (every module: libraries of the project count too).
  const own = { attrs: new Set(), styles: new Set() };
  mods.forEach((m) => {
    const res = path.join(m.dir, 'src', 'main', 'res'); if (!exists(res)) return;
    walk(res).filter((f) => /[\\/]values[^\\/]*[\\/][^\\/]+\.xml$/.test(f)).forEach((f) => {
      const r = read(f) || '';
      (r.match(/<attr\s+name="(\w+)"/g) || []).forEach((x) => own.attrs.add(x.match(/"(\w+)"/)[1]));
      (r.match(/<style\s+name="([\w.]+)"/g) || []).forEach((x) => own.styles.add(norm(x.match(/"([\w.]+)"/)[1])));
    });
  });
  const publicAttrs = androidAttrs();
  const lib = libraryResources();
  mods.forEach((m) => {
    const rp = (f) => path.relative(root, f).replace(/\\/g, '/');
    // Manifest: the package from namespace; attributes the carried platform does not know are removed.
    const mf = path.join(m.dir, 'src', 'main', 'AndroidManifest.xml'); let x = read(mf);
    if (x !== null) {
      const before = x;
      const ns = nsOf[m.dir];
      if (ns && !/<manifest[^>]*\spackage=/.test(x)) x = x.replace(/<manifest\b/, '<manifest package="' + ns + '"');
      x = stripUnknownAttrs(x, publicAttrs, (a) => fix(rp(mf) + ': android:' + a + ' removed (newer than ' + PLATFORM_NAME + ')'));
      if (x !== before) fs.writeFileSync(mf, x);
    }
    const res = path.join(m.dir, 'src', 'main', 'res');
    if (exists(res)) {
      // Folders for Android versions newer than the platform (values-v31, ...): aapt2 does not know their attributes.
      fs.readdirSync(res).filter((d) => { const v = d.match(/-v(\d+)$/); return v && Number(v[1]) > PLATFORM; })
        .forEach((d) => { rmrf(path.join(res, d)); fix(rp(path.join(res, d)) + ' removed (for Android versions newer than ' + PLATFORM_NAME + ')'); });
      walk(res).filter((f) => /\.xml$/.test(f)).forEach((f) => {
        let r = read(f); const b = r; const dropped = [];
        r = material3(r, lib, own);
        r = stripUnknownAttrs(r, publicAttrs, null);
        if (lib) r = stripLibraryAttrs(r, lib, own, (a) => dropped.push(a));
        if (r !== b) { fs.writeFileSync(f, r); fix(rp(f) + ': Material 3 or newer attributes replaced' + (dropped.length ? ' (removed: ' + dropped.filter((a, i) => dropped.indexOf(a) === i).join(', ') + ')' : '')); }
      });
    }
    // Source compatibility: edge-to-edge (androidx.activity 1.8) for the carried activity library.
    const srcDir = path.join(m.dir, 'src', 'main');
    const code = exists(srcDir) ? walk(srcDir).filter((f) => /\.(java|kt)$/.test(f)) : [];
    if (code.some((f) => /\bEdgeToEdge\.enable\s*\(/.test(read(f) || ''))) {
      const dir = path.join(srcDir, 'java', 'androidx', 'activity'); fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'EdgeToEdge.java'), EDGE_TO_EDGE_JAVA);
      fix((m.name || '(root)') + ': EdgeToEdge.enable() provided by the IDE (androidx.activity 1.8 needs the Android 14 SDK)');
    }
  });
  return mods;
}
const norm = (style) => style.replace(/\./g, '_');

// Material 3 (Material Components 1.5+) mapped onto the carried Material Components: themes, widget and text styles.
const M3_TEXT = { DisplayLarge: 'Headline1', DisplayMedium: 'Headline2', DisplaySmall: 'Headline3', HeadlineLarge: 'Headline4', HeadlineMedium: 'Headline5', HeadlineSmall: 'Headline6',
  TitleLarge: 'Headline6', TitleMedium: 'Subtitle1', TitleSmall: 'Subtitle2', BodyLarge: 'Body1', BodyMedium: 'Body2', BodySmall: 'Caption', LabelLarge: 'Button', LabelMedium: 'Caption', LabelSmall: 'Overline' };
function material3(r, lib, own) {
  r = r.replace(/\b(Theme|ThemeOverlay)\.Material3((?:\.\w+)*)/g, (m, kind, rest) => kind + '.MaterialComponents' + rest.replace('.DynamicColors', '').replace(/^\.Dark\b/, ''));
  r = r.replace(/\bTextAppearance\.Material3\.(\w+)/g, (m, k) => 'TextAppearance.MaterialComponents.' + (M3_TEXT[k] || 'Body1'));
  r = r.replace(/\b(Widget|ShapeAppearance|ShapeAppearanceOverlay)\.Material3\./g, '$1.MaterialComponents.');
  if (!lib) return r;
  // A style the carried libraries do not have: its nearest parent by name that they have.
  const has = (s) => lib.styles.has(norm(s)) || own.styles.has(norm(s));
  return r.replace(/(parent="|@style\/)((?:Theme|ThemeOverlay|Widget|TextAppearance|ShapeAppearance|ShapeAppearanceOverlay)\.MaterialComponents(?:\.\w+)*)/g, (m, pre, st) => {
    let s = st; while (!has(s) && s.split('.').length > 2) s = s.slice(0, s.lastIndexOf('.'));
    return pre + (has(s) ? s : st);
  });
}
// Theme items (<item name="colorPrimaryContainer">) and app: attributes the carried libraries and the project do not declare.
function stripLibraryAttrs(r, lib, own, onRemove) {
  const known = (a) => lib.attrs.has(a) || own.attrs.has(a);
  r = r.replace(/[ \t]*<item\s+name="(\w+)"\s*>[^<]*<\/item>[ \t]*\r?\n?/g, (m, a) => { if (known(a)) return m; onRemove(a); return ''; });
  const auto = (r.match(/xmlns:(\w+)="http:\/\/schemas\.android\.com\/apk\/res-auto"/g) || []).map((x) => x.match(/xmlns:(\w+)/)[1]);
  auto.forEach((p) => { r = r.replace(new RegExp('\\s+' + p + ':(\\w+)="[^"]*"', 'g'), (m, a) => { if (known(a)) return m; onRemove(p + ':' + a); return ''; }); });
  return r;
}
const EDGE_TO_EDGE_JAVA = `// Written by the Eagle IIMS IDE: EdgeToEdge.enable of androidx.activity 1.8 for the carried androidx.activity.
package androidx.activity;

import android.app.Activity;
import android.graphics.Color;
import android.os.Build;
import android.view.View;
import android.view.Window;

public final class EdgeToEdge {
    private EdgeToEdge() { }

    public static void enable(Activity activity) {
        if (Build.VERSION.SDK_INT < 21) return;
        Window window = activity.getWindow();
        window.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);
    }
}
`;
let libResCache = null;
function libraryResources() {
  if (libResCache) return libResCache;
  try { const j = JSON.parse(fs.readFileSync(path.join(toolchainRepo, 'resources.json'), 'utf8')); libResCache = { attrs: new Set(j.attrs), styles: new Set(j.styles) }; } catch (e) { return null; }
  return libResCache;
}
let toolchainRepo = '';
let toolchainSdk = '';
const nsOf = {};
function removeBlock(s, head, onRemove) {
  const re = new RegExp('(^|\\n)[ \\t]*' + head + '\\s*\\{', 'g'); let m; let out = s; let guard = 0;
  while ((m = re.exec(out)) && guard++ < 20) {
    let i = m.index + m[0].length; let depth = 1;
    while (i < out.length && depth) { if (out[i] === '{') depth++; else if (out[i] === '}') depth--; i++; }
    out = out.slice(0, m.index) + m[1] + out.slice(i); re.lastIndex = m.index;
    if (onRemove) onRemove();
  }
  return out;
}
function walk(dir) { const out = []; for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) out.push.apply(out, walk(p)); else out.push(p); } return out; }
function rmrf(p) { if (!exists(p)) return; if (fs.rmSync) fs.rmSync(p, { recursive: true, force: true }); else { if (fs.lstatSync(p).isDirectory()) { fs.readdirSync(p).forEach((n) => rmrf(path.join(p, n))); fs.rmdirSync(p); } else fs.unlinkSync(p); } }
function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name); const b = path.join(to, e.name);
    if (e.isDirectory()) { if (SKIP_DIRS.indexOf(e.name) < 0) copyDir(a, b); } else if (!SKIP_FILES.test(e.name)) fs.copyFileSync(a, b);
  }
}
// android: attributes of the Android 9 platform (public.xml of android-28).
let attrCache = null;
function androidAttrs() {
  if (attrCache) return attrCache;
  attrCache = new Set();
  const pub = read(path.join(toolchainSdk, 'platforms', 'android-' + PLATFORM, 'data', 'res', 'values', 'public.xml')) || '';
  (pub.match(/<public type="attr" name="([^"]+)"/g) || []).forEach((x) => attrCache.add(x.match(/name="([^"]+)"/)[1]));
  return attrCache;
}
function stripUnknownAttrs(x, known, onRemove) {
  if (!known.size) return x;
  x = x.replace(/\s+(?:tools:targetApi="[^"]*")/g, (m) => m);
  return x.replace(/\s+android:([\w]+)="[^"]*"/g, (m, a) => { if (known.has(a)) return m; if (onRemove) onRemove(a); return ''; })
    .replace(/(<item\s+name=")android:([\w]+)("[^>]*>[^<]*<\/item>)/g, (m, a, b) => (known.has(b) ? m : ''));
}

// ---------------------------------------------------------------- the init script: offline, the carried versions
function initScript() {
  return `// Written by the Eagle IIMS IDE for every Android build: offline, with the libraries the IDE carries.
import groovy.json.JsonSlurper
def repoUri = new File(System.getenv('EAGLE_ANDROID_REPO')).toURI()
def index = new JsonSlurper().parse(new File(System.getenv('EAGLE_ANDROID_INDEX')))
def parts = { String v -> v.tokenize('.-').collect { it.isInteger() ? it.toInteger() : it } }
def cmp = { String a, String b ->
    def x = parts(a); def y = parts(b)
    for (int i = 0; i < Math.max(x.size(), y.size()); i++) {
        def p = i < x.size() ? x[i] : null; def q = i < y.size() ? y[i] : null
        if (p == null) return (q instanceof Integer) ? -1 : 1
        if (q == null) return (p instanceof Integer) ? 1 : -1
        if (p == q) continue
        if (p instanceof Integer && q instanceof Integer) return p <=> q
        if (p instanceof Integer) return 1
        if (q instanceof Integer) return -1
        return p.toString() <=> q.toString()
    }
    return 0
}
def FORCED = ['com.android.tools.build:gradle': '${AGP}']
def pick = { String g, String n, String v ->
    def key = g + ':' + n
    if (FORCED[key]) return FORCED[key]
    def avail = index[key]
    if (!avail) return null
    if (v != null && avail.contains(v)) return null
    def sorted = avail.sort(false, cmp)
    if (v == null || v ==~ /.*([+\\[\\]()]|latest).*/) return sorted[-1]
    def above = sorted.findAll { cmp(it, v) > 0 }
    return above ? above[0] : sorted[-1]
}
def isLocal = { r -> try { r.url != null && r.url.scheme == 'file' } catch (e) { false } }
def redirect = { RepositoryHandler h ->
    h.all { r -> if ((r instanceof MavenArtifactRepository || r instanceof IvyArtifactRepository) && !isLocal(r)) r.url = repoUri }
}
// report: the project's own libraries are listed to the user; the build tools' (buildscript) are not.
def substitute = { ConfigurationContainer cs, boolean report ->
    cs.all { c -> c.resolutionStrategy.eachDependency { DependencyResolveDetails d ->
        def v = pick(d.requested.group, d.requested.name, d.requested.version)
        if (v != null && v != d.requested.version) {
            d.useVersion(v)
            if (report) println 'EAGLE-VERSION ' + d.requested.group + ':' + d.requested.name + ':' + d.requested.version + ' -> ' + v
        }
    } }
}
settingsEvaluated { s ->
    s.pluginManagement.repositories.maven { url repoUri }
    redirect(s.pluginManagement.repositories)
    s.pluginManagement.resolutionStrategy.eachPlugin {
        def id = requested.id.id
        if (id.startsWith('com.android.')) useModule('com.android.tools.build:gradle:${AGP}')
    }
}
allprojects { p ->
    redirect(p.buildscript.repositories)
    redirect(p.repositories)
    p.buildscript.repositories.maven { url repoUri }
    p.repositories.maven { url repoUri }
    substitute(p.buildscript.configurations, false)
    substitute(p.configurations, true)
    // lintVital (release builds): a lint check, not part of the APK; offline it fails on test-only libraries.
    p.tasks.whenTaskAdded { t -> if (t.name.startsWith('lintVital')) t.enabled = false }
}
`;
}

// ---------------------------------------------------------------- the service
// o: { roots: [folders holding android/], workspace: folder of imported projects, home: folder for Gradle's and the
//      debug keystore's state, log(id, line), progress(id, text) }
module.exports = function androidBuild(o) {
  const ws = () => { fs.mkdirSync(o.workspace, { recursive: true }); return o.workspace; };
  const listFile = () => path.join(ws(), 'projects.json');
  const load = () => { try { return JSON.parse(fs.readFileSync(listFile(), 'utf8')); } catch (e) { return []; } };
  const save = (l) => fs.writeFileSync(listFile(), JSON.stringify(l, null, 1));
  const tc = () => { const t = toolchain(o.roots); if (t.ok) { toolchainSdk = t.sdk; toolchainRepo = t.repo; } return t; };
  const byId = (id) => { const p = load().find((x) => x.id === id); if (!p) throw new Error('Android project not found: ' + id); return p; };
  const running = {};

  // Imports a folder or a .zip: the IDE works on its own copy, converted for its toolchain.
  async function importProject(from, name) {
    const t = tc(); if (!t.ok) throw new Error(t.reason);
    if (!from || !exists(from)) throw new Error('Choose an Android Studio project folder or a .zip of one');
    const id = crypto.randomBytes(5).toString('hex');
    const dir = path.join(ws(), id); const src = path.join(dir, 'project');
    fs.mkdirSync(dir, { recursive: true });
    try {
      if (fs.statSync(from).isDirectory()) {
        const root = findRoot(from);
        if (!root) throw new Error('No Android Studio project here: no settings.gradle or build.gradle with an Android application');
        copyDir(root, src);
      } else if (/\.zip$/i.test(from)) {
        const tmp = path.join(dir, 'unzipped');
        zip.read(fs.readFileSync(from)).forEach((e) => {
          const rel = e.name.replace(/\\/g, '/'); if (/(^|\/)\.\.(\/|$)/.test(rel) || /^\//.test(rel)) return; // never outside the folder
          const out = path.join(tmp, rel);
          if (/\/$/.test(rel)) { fs.mkdirSync(out, { recursive: true }); return; }
          fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, e.data);
        });
        const root = findRoot(tmp);
        if (!root) throw new Error('No Android Studio project in this .zip');
        copyDir(root, src); rmrf(tmp);
      } else throw new Error('Choose an Android Studio project folder or a .zip of one');
      const report = [];
      // Java projects only: Kotlin sources (.kt) are refused, with where they are.
      const kt = walk(src).filter((f) => /\.kt$/i.test(f) && !/[\\/](test|androidTest)[\\/]/.test(path.relative(src, f)));
      if (kt.length) {
        throw new Error('This is a Kotlin project: the Eagle IIMS IDE builds Android projects written in Java. Kotlin sources: '
          + kt.slice(0, 5).map((f) => path.relative(src, f).replace(/\\/g, '/')).join(', ') + (kt.length > 5 ? ' and ' + (kt.length - 5) + ' more' : ''));
      }
      // Kotlin unit tests of a Java app are not part of the APK: left out of the IDE's copy.
      walk(src).filter((f) => /\.kt$/i.test(f)).forEach((f) => { fs.unlinkSync(f); });
      const mods = convert(src, report);
      const infos = mods.map(moduleInfo);
      const apps = infos.filter((m) => m.app);
      if (!apps.length) throw new Error('The project has no Android application module (com.android.application)');
      infos.forEach((m) => {
        if (m.native) report.push({ level: 'block', text: m.name + ': native C/C++ code (NDK) is not part of the IDE\'s toolchain' });
        if (m.minSdk && m.minSdk > ANDROID_6) report.push({ level: 'warn', text: m.name + ': minSdkVersion ' + m.minSdk + ': the APK will not install on Android 6.0 (API 23)' });
      });
      const index = JSON.parse(fs.readFileSync(t.index, 'utf8'));
      const deps = declaredDependencies(src, mods); const seen = {};
      deps.forEach((d) => {
        const k = d.group + ':' + d.name; if (seen[k + d.version]) return; seen[k + d.version] = 1;
        if (k === 'com.android.tools.build:gradle') { if (d.version !== AGP) report.push({ level: 'fix', text: 'Android Gradle Plugin ' + d.version + ' → ' + AGP }); return; }
        if (!index[k]) { report.push({ level: 'block', text: 'Library not available offline: ' + k + ':' + d.version }); return; }
        const v = nearest(index[k], /\$/.test(d.version) ? null : d.version);
        if (v !== d.version && !/\$/.test(d.version)) report.push({ level: 'fix', text: k + ' ' + d.version + ' → ' + v + ' (carried offline)' });
      });
      const app = apps[0];
      const entry = { id, name: name || path.basename(from).replace(/\.zip$/i, ''), source: from, dir: src, importedAt: new Date().toISOString(),
        modules: infos.map((m) => ({ name: m.name, app: m.app, lib: m.lib, minSdk: m.minSdk, targetSdk: m.targetSdk, applicationId: m.applicationId || nsOf[m.dir] || null })),
        appModule: app.name === '(root)' ? '' : app.name, report, builds: [] };
      const l = load(); l.unshift(entry); save(l);
      return entry;
    } catch (e) { rmrf(dir); throw e; }
  }

  function env(t) {
    const home = o.home; fs.mkdirSync(home, { recursive: true });
    const e = Object.assign({}, process.env, {
      JAVA_HOME: t.jdk, ANDROID_HOME: t.sdk, ANDROID_SDK_ROOT: t.sdk, ANDROID_SDK_HOME: path.join(home, 'android-home'),
      GRADLE_USER_HOME: path.join(home, 'gradle-home'), EAGLE_ANDROID_REPO: t.repo, EAGLE_ANDROID_INDEX: t.index,
      // Never the network: any attempt fails at once instead of waiting.
      GRADLE_OPTS: '-Dhttp.proxyHost=127.0.0.1 -Dhttp.proxyPort=9 -Dhttps.proxyHost=127.0.0.1 -Dhttps.proxyPort=9 -Dfile.encoding=UTF-8'
    });
    delete e.JDK_HOME; delete e.CLASSPATH; delete e._JAVA_OPTIONS; delete e.JAVA_TOOL_OPTIONS;
    e.PATH = path.join(t.jdk, 'bin') + path.delimiter + (process.env.PATH || process.env.Path || '');
    fs.mkdirSync(e.ANDROID_SDK_HOME, { recursive: true });
    return e;
  }

  function run(cmd, args, opts, onLine) {
    return new Promise((resolve) => {
      const c = spawn(cmd, args, Object.assign({ windowsHide: true, shell: /\.(bat|cmd)$/i.test(cmd) }, opts));
      let buf = ''; const lines = [];
      const take = (d) => { buf += d.toString(); let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1); lines.push(l); if (onLine) onLine(l); } };
      c.stdout.on('data', take); c.stderr.on('data', take);
      c.on('error', (e) => { lines.push(String(e.message)); resolve({ code: -1, lines }); });
      c.on('close', (code) => { if (buf) { lines.push(buf); if (onLine) onLine(buf); } resolve({ code, lines }); });
    });
  }
  const tool = (t, name) => path.join(t.buildTools, name + (process.platform === 'win32' ? '.exe' : ''));
  // apksigner of build-tools 28 run from its jar with the IDE's JDK: its apksigner.bat loses the arguments on Windows
  // and exits with 0 without signing or verifying anything.
  const apksigner = (t, args) => run(path.join(t.jdk, 'bin', 'java' + (process.platform === 'win32' ? '.exe' : '')), ['-jar', path.join(t.buildTools, 'lib', 'apksigner.jar')].concat(args), { env: env(t) });

  // The release keystore of this IDE (made once with the JDK's keytool); the password is kept beside it.
  async function releaseKey(t) {
    const dir = path.join(o.home, 'keystore'); fs.mkdirSync(dir, { recursive: true });
    const ks = path.join(dir, 'eagle-release.jks'); const meta = path.join(dir, 'eagle-release.json');
    if (exists(ks) && exists(meta)) return Object.assign({ file: ks }, JSON.parse(fs.readFileSync(meta, 'utf8')));
    const pass = crypto.randomBytes(12).toString('hex');
    const r = await run(path.join(t.jdk, 'bin', 'keytool' + (process.platform === 'win32' ? '.exe' : '')), ['-genkeypair', '-keystore', ks, '-storepass', pass, '-keypass', pass, '-alias', 'eagle',
      '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000', '-dname', 'CN=Eagle IIMS, O=Eagle IIMS, C=CN'], { env: env(t) });
    if (r.code !== 0) throw new Error('The release key could not be made: ' + r.lines.join(' ').slice(0, 300));
    const m = { alias: 'eagle', password: pass, createdAt: new Date().toISOString() };
    fs.writeFileSync(meta, JSON.stringify(m, null, 1));
    return Object.assign({ file: ks }, m);
  }

  // What the APK is: package, version, minimum and target Android (aapt of build-tools 28).
  async function inspectApk(t, apk) {
    const r = await run(tool(t, 'aapt'), ['dump', 'badging', apk], {});
    const s = r.lines.join('\n');
    const g = (re) => (s.match(re) || [])[1] || null;
    return { package: g(/package: name='([^']+)'/), versionCode: g(/versionCode='([^']*)'/), versionName: g(/versionName='([^']*)'/), minSdk: Number(g(/sdkVersion:'(\d+)'/)) || null,
      targetSdk: Number(g(/targetSdkVersion:'(\d+)'/)) || null, label: g(/application-label:'([^']*)'/), launchable: g(/launchable-activity: name='([^']+)'/) };
  }

  // Explains Gradle's failure in a few lines.
  function explain(lines) {
    const text = lines.join('\n'); const out = [];
    const what = text.match(/\* What went wrong:\n([\s\S]*?)\n\* (Try|Get more help)/); if (what) out.push(what[1].trim().split('\n').slice(0, 8).join('\n'));
    const errs = lines.filter((l) => /(error:|: error |^e: |AAPT: error|resource .* not found|Could not resolve|cannot find symbol)/i.test(l)).slice(0, 12);
    if (errs.length) out.push(errs.join('\n'));
    const hints = [];
    if (/Could not resolve|No cached version|offline mode/i.test(text)) hints.push('A library the project needs is not carried by the IDE (see the list above); remove it from the project or use one of the carried versions.');
    if (/android:attr\/lStar|resource android:attr\/\w+ not found/.test(text)) hints.push('A library needs a newer Android SDK than ' + PLATFORM_NAME + ': use an older version of it.');
    if (/cannot find symbol|unresolved reference/i.test(text)) hints.push('The code uses an API that the carried library versions or ' + PLATFORM_NAME + ' do not have.');
    if (/class file has wrong version|Unsupported class file major version/i.test(text)) hints.push('A library was compiled for a newer Java than Java 8.');
    return (out.join('\n\n') + (hints.length ? '\n\n' + hints.join('\n') : '')).trim() || lines.slice(-15).join('\n');
  }

  // Builds the app module: variant 'debug' (debug key) or 'release' (the project's signing, else the IDE's release key).
  async function build(id, variant) {
    const t = tc(); if (!t.ok) throw new Error(t.reason);
    const p = byId(id); variant = variant === 'release' ? 'release' : 'debug';
    if (running[id]) throw new Error('This project is being built');
    running[id] = true;
    const started = Date.now(); const log = (l) => { if (o.log) o.log(id, l); };
    try {
      const init = path.join(o.home, 'eagle-offline.gradle'); fs.mkdirSync(o.home, { recursive: true }); fs.writeFileSync(init, initScript());
      fs.writeFileSync(path.join(p.dir, 'local.properties'), 'sdk.dir=' + t.sdk.replace(/\\/g, '/').replace(/:/g, '\\:') + '\n');
      const task = (p.appModule ? ':' + p.appModule + ':' : '') + 'assemble' + variant[0].toUpperCase() + variant.slice(1);
      if (o.progress) o.progress(id, 'Building ' + p.name + ' (' + variant + ') with Gradle 5.4.1, offline');
      const outDir = path.join(p.dir, p.appModule || '.', 'build', 'outputs', 'apk');
      rmrf(outDir);
      const r = await run(t.gradle, ['--offline', '--no-daemon', '--console=plain', '--init-script', init, '-p', p.dir, '-Dorg.gradle.jvmargs=-Xmx1536m', task], { cwd: p.dir, env: env(t) }, log);
      const versions = r.lines.filter((l) => /^EAGLE-VERSION /.test(l)).map((l) => l.slice(14)).filter((x, i, a) => a.indexOf(x) === i);
      if (r.code !== 0) {
        const entry = { variant, ok: false, at: new Date().toISOString(), seconds: Math.round((Date.now() - started) / 1000), error: explain(r.lines), versions };
        record(id, entry);
        const err = new Error('The APK could not be built.\n' + entry.error); err.build = entry; throw err;
      }
      let apks = exists(outDir) ? walk(outDir).filter((f) => /\.apk$/i.test(f)) : [];
      if (!apks.length) throw new Error('Gradle finished but no APK was written in ' + outDir);
      const results = [];
      for (let apk of apks) {
        // Unsigned release output: aligned and signed with the IDE's release key.
        if (/-unsigned\.apk$/i.test(apk)) {
          const key = await releaseKey(t);
          const aligned = apk.replace(/-unsigned\.apk$/i, '-aligned.apk'); const signed = apk.replace(/-unsigned\.apk$/i, '.apk');
          let z = await run(tool(t, 'zipalign'), ['-f', '-p', '4', apk, aligned], {});
          if (z.code !== 0) throw new Error('zipalign failed: ' + z.lines.join(' ').slice(0, 300));
          z = await apksigner(t, ['sign', '--ks', key.file, '--ks-key-alias', key.alias, '--ks-pass', 'pass:' + key.password, '--key-pass', 'pass:' + key.password, '--out', signed, aligned]);
          if (z.code !== 0 || !exists(signed)) throw new Error('apksigner failed: ' + z.lines.join(' ').slice(0, 300));
          fs.unlinkSync(aligned); apk = signed; log('Signed with the release key of this IDE: ' + key.file);
        }
        const v = await apksigner(t, ['verify', '--min-sdk-version', String(ANDROID_6), apk]);
        const info = await inspectApk(t, apk);
        const outName = [p.name.replace(/[^\w.\-]+/g, '_'), variant, info.versionName || ''].filter(Boolean).join('-') + (apks.length > 1 ? '-' + path.basename(path.dirname(apk)) : '') + '.apk';
        const final = path.join(path.dirname(p.dir), 'apk', outName);
        fs.mkdirSync(path.dirname(final), { recursive: true }); fs.copyFileSync(apk, final);
        results.push(Object.assign({ file: final, size: fs.statSync(final).size, verified: v.code === 0, verifyMessage: v.code === 0 ? null : v.lines.join(' ').slice(0, 300) }, info,
          { android6: info.minSdk === null || info.minSdk <= ANDROID_6 }));
      }
      const entry = { variant, ok: true, at: new Date().toISOString(), seconds: Math.round((Date.now() - started) / 1000), apks: results, versions };
      record(id, entry);
      return entry;
    } finally { delete running[id]; }
  }
  function record(id, entry) { const l = load(); const p = l.find((x) => x.id === id); if (!p) return; p.builds = [entry].concat(p.builds || []).slice(0, 10); save(l); }

  return {
    toolchain: () => { const t = tc(); return { ok: t.ok, reason: t.reason || null, dir: t.dir || null, versions: t.versions || null, libraries: t.libraries || 0, workspace: o.workspace }; },
    list: () => load(),
    get: (id) => byId(id),
    importProject,
    build,
    remove: (id) => { const l = load(); const p = l.find((x) => x.id === id); if (!p) return false; rmrf(path.dirname(p.dir)); save(l.filter((x) => x.id !== id)); return true; },
    releaseKeyInfo: () => { const f = path.join(o.home, 'keystore', 'eagle-release.jks'); return exists(f) ? { file: f } : null; }
  };
};
module.exports.toolchain = toolchain;
module.exports.nearest = nearest;
module.exports.parseToml = parseToml;
module.exports.initScript = initScript;
module.exports.AGP = AGP;
