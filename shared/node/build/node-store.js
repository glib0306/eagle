'use strict';
// Offline npm packages for the Eagle IIMS IDE's Node build engine (node-build.js): a package store and an installer
// that fills a project's node_modules from it without npm and without the internet.
//
// A store is a folder:  index.json                   { "<name>": { "<version>": { integrity, dependencies, ... } } }
//                       <name>/<version>.tgz         the package as the npm registry serves it (@scope/name/1.0.0.tgz)
// Stores the engine reads: the project's own pack (.eagle-offline/, made by prepare() on a computer with internet),
// the packs imported into this IDE, and the store the IDE carries (resources/server/node-store).
//
// install() lays packages out exactly as package-lock.json (v1, v2, v3) says when every locked version is in the
// stores; otherwise it resolves package.json's version ranges against the stores (the highest matching version, like
// npm) and reports every version it had to choose. Install scripts are not run (nothing is compiled offline); the
// packages that have them are reported.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const https = require('https');
const http = require('http');

// ---------------------------------------------------------------- semver (what npm's ranges need)
function parseV(v) {
  const m = String(v).trim().replace(/^[=v]+/, '').match(/^(\d+)\.(\d+)\.(\d+)(?:-([\w.-]+))?(?:\+[\w.-]+)?$/);
  return m ? { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ? m[4].split('.') : [] } : null;
}
function cmpV(a, b) {
  const x = typeof a === 'string' ? parseV(a) : a; const y = typeof b === 'string' ? parseV(b) : b;
  if (!x || !y) return String(a).localeCompare(String(b));
  for (const k of ['major', 'minor', 'patch']) if (x[k] !== y[k]) return x[k] - y[k];
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length; // 1.0.0 > 1.0.0-beta
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i]; const q = y.pre[i];
    if (p === undefined) return -1; if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p); const qn = /^\d+$/.test(q);
    if (pn && qn) return +p - +q; if (pn) return -1; if (qn) return 1;
    return p < q ? -1 : 1;
  }
  return 0;
}
// A partial version (1, 1.2, 1.x, *) as [lowest, highest-exclusive].
function partial(s) {
  const p = s.replace(/^[=v]+/, '').split(/[-+]/)[0].split('.');
  const n = p.map((x) => (/^[xX*]$/.test(x) || x === '' ? null : +x));
  return { major: n[0] === undefined ? null : n[0], minor: n[1] === undefined ? null : n[1], patch: n[2] === undefined ? null : n[2], full: parseV(s) };
}
function comparators(range) {
  const out = [];
  const r = range.trim();
  const hy = r.match(/^(\S+)\s+-\s+(\S+)$/);
  if (hy) { const a = partial(hy[1]); const b = partial(hy[2]); out.push(['>=', lo(a)]); out.push(b.patch !== null ? ['<=', b.full || lo(b)] : ['<', hi(b)]); return out; }
  r.replace(/(\^|~>?|>=|<=|>|<|=)\s+/g, '$1').split(/\s+/).filter(Boolean).forEach((t) => { // ">= 1.2 < 3" too
    const m = t.match(/^(\^|~>?|>=|<=|>|<|=)?(.*)$/); const op = m[1] || ''; const v = partial(m[2] || '*');
    if (v.major === null) return; // * / x: anything
    if (op === '^') {
      const l = lo(v); let h;
      if (v.major > 0 || v.minor === null) h = { major: v.major + 1, minor: 0, patch: 0, pre: [] };
      else if (v.minor > 0 || v.patch === null) h = { major: 0, minor: v.minor + 1, patch: 0, pre: [] };
      else h = { major: 0, minor: 0, patch: v.patch + 1, pre: [] };
      out.push(['>=', l]); out.push(['<', h]);
    } else if (op === '~' || op === '~>') {
      out.push(['>=', lo(v)]); out.push(['<', v.minor === null ? { major: v.major + 1, minor: 0, patch: 0, pre: [] } : { major: v.major, minor: v.minor + 1, patch: 0, pre: [] }]);
    } else if (op === '' || op === '=') {
      if (v.patch !== null && v.full) out.push(['=', v.full]); else { out.push(['>=', lo(v)]); out.push(['<', hi(v)]); }
    } else if (op === '>') out.push(v.patch !== null ? ['>', v.full || lo(v)] : ['>=', hi(v)]);
    else if (op === '>=') out.push(['>=', v.full || lo(v)]);
    else if (op === '<') out.push(['<', v.full || lo(v)]);
    else if (op === '<=') out.push(v.patch !== null ? ['<=', v.full || lo(v)] : ['<', hi(v)]);
  });
  return out;
}
function lo(v) { return { major: v.major || 0, minor: v.minor || 0, patch: v.patch || 0, pre: v.full ? v.full.pre : [] }; }
function hi(v) { return v.minor === null ? { major: v.major + 1, minor: 0, patch: 0, pre: [] } : { major: v.major, minor: v.minor + 1, patch: 0, pre: [] }; }
function satisfies(version, range) {
  const v = parseV(version); if (!v) return false;
  range = String(range || '*').trim(); if (range === '' || range === '*' || range === 'latest' || range === 'x') return !v.pre.length;
  return range.split('||').some((set) => {
    const cs = comparators(set);
    // A prerelease only matches a comparator with a prerelease of the same major.minor.patch (npm's rule).
    if (v.pre.length && !cs.some(([, c]) => c.pre && c.pre.length && c.major === v.major && c.minor === v.minor && c.patch === v.patch)) return false;
    return cs.every(([op, c]) => { const d = cmpV(v, c); return op === '=' ? d === 0 : op === '>=' ? d >= 0 : op === '>' ? d > 0 : op === '<' ? d < 0 : d <= 0; });
  });
}
function maxSatisfying(versions, range) { return versions.filter((v) => satisfies(v, range)).sort(cmpV).pop() || null; }

// ---------------------------------------------------------------- tar.gz (npm tarballs)
// Entries of a .tgz: [{ path, data }] for files, the first folder ("package/") removed. Never outside the folder.
function untgz(buf) {
  const t = zlib.gunzipSync(buf); const out = []; let i = 0; let longName = null; let pax = null;
  const str = (b, s, n) => b.toString('utf8', s, s + n).replace(/\0[\s\S]*$/, '');
  while (i + 512 <= t.length) {
    const h = t.slice(i, i + 512); if (h.every((x) => x === 0)) break;
    let name = str(h, 0, 100); const prefix = str(h, 345, 155); if (prefix) name = prefix + '/' + name;
    const size = parseInt(str(h, 124, 12).trim() || '0', 8); const type = String.fromCharCode(h[156] || 48);
    const data = t.slice(i + 512, i + 512 + size); i += 512 + Math.ceil(size / 512) * 512;
    if (type === 'L') { longName = data.toString('utf8').replace(/\0+$/, ''); continue; }
    if (type === 'x') { const m = data.toString('utf8').match(/\d+ path=([^\n]+)\n/); pax = m ? m[1] : null; continue; }
    if (type === 'g') continue;
    if (longName) { name = longName; longName = null; } if (pax) { name = pax; pax = null; }
    if (type !== '0' && type !== '\0' && type !== '7') continue; // files only: folders are made as needed, links ignored
    const rel = name.replace(/\\/g, '/').split('/').slice(1).join('/');
    if (!rel || rel.split('/').some((p) => p === '..' || p === '') || /^[a-zA-Z]:/.test(rel)) continue;
    out.push({ path: rel, data });
  }
  return out;
}
const pkgJsonOf = (tgz) => { const e = untgz(tgz).find((x) => x.path === 'package.json'); return e ? JSON.parse(e.data.toString('utf8')) : null; };

// ---------------------------------------------------------------- stores
const tgzPath = (store, name, version) => path.join(store, ...name.split('/'), version + '.tgz');
function readIndex(store) { try { return JSON.parse(fs.readFileSync(path.join(store, 'index.json'), 'utf8')); } catch (e) { return {}; } }
// The stores as one: versions(name), meta(name, version), file(name, version).
function openStores(dirs) {
  const list = dirs.filter((d) => d && fs.existsSync(path.join(d, 'index.json'))).map((d) => ({ dir: d, index: readIndex(d) }));
  return {
    dirs: list.map((s) => s.dir),
    versions: (name) => { const s = new Set(); list.forEach((x) => Object.keys(x.index[name] || {}).forEach((v) => s.add(v))); return Array.from(s).sort(cmpV); },
    meta: (name, version) => { for (const x of list) if (x.index[name] && x.index[name][version]) return x.index[name][version]; return null; },
    file: (name, version) => { for (const x of list) if (x.index[name] && x.index[name][version] && fs.existsSync(tgzPath(x.dir, name, version))) return tgzPath(x.dir, name, version); return null; },
    count: () => { const s = new Set(); list.forEach((x) => Object.keys(x.index).forEach((n) => Object.keys(x.index[n]).forEach((v) => s.add(n + '@' + v)))); return s.size; }
  };
}
const META_KEYS = ['dependencies', 'optionalDependencies', 'peerDependencies', 'peerDependenciesMeta', 'bin', 'os', 'cpu', 'engines', 'gypfile'];
function metaOf(pj, integrity) {
  const m = { integrity };
  META_KEYS.forEach((k) => { if (pj[k] && (typeof pj[k] !== 'object' || Object.keys(pj[k]).length)) m[k] = pj[k]; });
  if (pj.scripts && (pj.scripts.install || pj.scripts.preinstall || pj.scripts.postinstall)) m.installScript = pj.scripts.install || pj.scripts.preinstall || pj.scripts.postinstall;
  if (typeof m.bin === 'string') { m.bin = { [pj.name.split('/').pop()]: m.bin }; }
  if (pj.directories && pj.directories.bin && !m.bin) m.binDir = pj.directories.bin;
  return m;
}
// Adds a downloaded tarball to a store (its index is rewritten once by the caller: flush()).
function storeWriter(store) {
  fs.mkdirSync(store, { recursive: true });
  const index = readIndex(store);
  return {
    has: (name, version) => !!(index[name] && index[name][version] && fs.existsSync(tgzPath(store, name, version))),
    add(name, version, tgz, integrity) {
      const pj = pkgJsonOf(tgz) || { name };
      const f = tgzPath(store, name, version); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, tgz);
      (index[name] = index[name] || {})[version] = metaOf(pj, integrity || 'sha512-' + crypto.createHash('sha512').update(tgz).digest('base64'));
      return index[name][version];
    },
    flush: () => fs.writeFileSync(path.join(store, 'index.json'), JSON.stringify(index)),
    index
  };
}
// Copies every package of one store into another (importing a pack into the IDE).
function mergeStore(from, into) {
  const w = storeWriter(into); const src = readIndex(from); let n = 0;
  Object.keys(src).forEach((name) => Object.keys(src[name]).forEach((v) => {
    if (w.has(name, v)) return;
    const f = tgzPath(from, name, v); if (!fs.existsSync(f)) return;
    const d = tgzPath(into, name, v); fs.mkdirSync(path.dirname(d), { recursive: true }); fs.copyFileSync(f, d);
    (w.index[name] = w.index[name] || {})[v] = src[name][v]; n++;
  }));
  w.flush(); return n;
}

// ---------------------------------------------------------------- platforms
// Packages built for another computer than Windows x64 (esbuild, Next.js SWC, rollup and the like ship one per platform).
function foreign(meta) {
  if (!meta) return false;
  const bad = (list, me) => Array.isArray(list) && list.length && (list.every((x) => x[0] === '!') ? list.indexOf('!' + me) >= 0 : list.indexOf(me) < 0);
  return bad(meta.os, 'win32') || bad(meta.cpu, 'x64');
}
const FOREIGN_NAME = /(darwin|linux|android|freebsd|openbsd|netbsd|sunos|aix|wasm32|-arm64|-arm\b|-ia32|-s390x|-ppc64|-mips|-loong|-riscv|musl|gnu\b)/;
const foreignName = (name) => FOREIGN_NAME.test(name) && !/win32-x64/.test(name);

// ---------------------------------------------------------------- package-lock.json
// Every locked package: { path (node_modules/...), name, version, resolved, integrity, dev, optional, os, cpu }.
function lockEntries(lock) {
  const out = [];
  if (lock.packages && (lock.lockfileVersion || 0) >= 2) {
    Object.keys(lock.packages).forEach((k) => {
      if (!k || k.indexOf('node_modules/') < 0) return; const e = lock.packages[k];
      const name = e.name || k.slice(k.lastIndexOf('node_modules/') + 13);
      out.push({ path: k, name, version: e.version, resolved: e.resolved, integrity: e.integrity, dev: !!e.dev, optional: !!(e.optional || e.devOptional && !e.dev), os: e.os, cpu: e.cpu, link: !!e.link, inBundle: !!e.inBundle });
    });
  } else {
    (function walk(deps, base) {
      Object.keys(deps || {}).forEach((n) => {
        const e = deps[n]; let name = n; let version = e.version;
        const alias = String(version).match(/^npm:(.+)@([^@]+)$/); if (alias) { name = alias[1]; version = alias[2]; }
        const p = base + 'node_modules/' + n;
        out.push({ path: p, name, version, resolved: e.resolved, integrity: e.integrity, dev: !!e.dev, optional: !!e.optional, bundled: !!e.bundled });
        walk(e.dependencies, p + '/');
      });
    })(lock.dependencies, '');
  }
  return out;
}
const registryUrl = (name, version) => 'https://registry.npmjs.org/' + name + '/-/' + name.split('/').pop() + '-' + version + '.tgz';

function download(url, redirects) {
  return new Promise((resolve, reject) => {
    const mod = /^https:/.test(url) ? https : http;
    const req = mod.get(url, { headers: { 'User-Agent': 'eagle-iims-ide', Accept: '*/*' }, timeout: 60000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && (redirects || 0) < 5) { res.resume(); resolve(download(new URL(res.headers.location, url).toString(), (redirects || 0) + 1)); return; }
      if (res.statusCode !== 200) { res.resume(); reject(new Error('HTTP ' + res.statusCode + ' for ' + url)); return; }
      const parts = []; res.on('data', (d) => parts.push(d)); res.on('end', () => resolve(Buffer.concat(parts))); res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timed out: ' + url))); req.on('error', reject);
  });
}
function checkIntegrity(buf, integrity) {
  if (!integrity) return true;
  return String(integrity).split(/\s+/).some((s) => {
    const m = s.match(/^(sha512|sha384|sha256|sha1)-(.+)$/); if (!m) return false;
    return crypto.createHash(m[1]).update(buf).digest('base64') === m[2];
  });
}

// Prepare offline (needs the internet): every package of the project's package-lock.json, for Windows x64, into a
// store folder (normally <project>/.eagle-offline). progress(text). Returns { added, present, skipped, failed }.
async function prepare(projectDir, store, progress) {
  const lockFile = path.join(projectDir, 'package-lock.json');
  if (!fs.existsSync(lockFile)) throw new Error('package-lock.json not found in ' + projectDir + ': run "npm install" once in the project (with the internet) so its exact package versions are known');
  const lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
  const w = storeWriter(store);
  const seen = new Set(); const r = { added: 0, present: 0, skipped: [], failed: [] };
  const todo = lockEntries(lock).filter((e) => !e.link && !e.inBundle && !e.bundled);
  let done = 0;
  for (const e of todo) {
    done++;
    const key = e.name + '@' + e.version; if (seen.has(key)) continue; seen.add(key);
    if (!e.version || !/^\d/.test(e.version)) { r.skipped.push(key + ' (not from the npm registry: ' + (e.resolved || e.version) + ')'); continue; }
    if (foreign({ os: e.os, cpu: e.cpu }) || (e.optional && !e.os && foreignName(e.name))) { r.skipped.push(key + ' (for another platform)'); continue; }
    if (w.has(e.name, e.version)) { r.present++; continue; }
    const url = e.resolved && /^https?:/.test(e.resolved) ? e.resolved : registryUrl(e.name, e.version);
    if (progress) progress('Downloading ' + key + ' (' + done + ' of ' + todo.length + ')');
    try {
      const buf = await download(url);
      if (!checkIntegrity(buf, e.integrity)) throw new Error('integrity check failed');
      const meta = w.add(e.name, e.version, buf, e.integrity);
      if (foreign(meta)) { delete w.index[e.name][e.version]; fs.unlinkSync(tgzPath(store, e.name, e.version)); r.skipped.push(key + ' (for another platform)'); continue; }
      r.added++;
    } catch (err) { r.failed.push(key + ': ' + err.message); }
    if (r.added % 50 === 0) w.flush();
  }
  w.flush();
  return r;
}

// ---------------------------------------------------------------- install
const rmrf = (p) => { if (fs.existsSync(p)) (fs.rmSync || fs.rmdirSync)(p, { recursive: true, force: true }); };
function extractTo(file, dir) {
  rmrf(dir);
  untgz(fs.readFileSync(file)).forEach((e) => { const p = path.join(dir, ...e.path.split('/')); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, e.data); });
}
// node_modules/.bin/<command>.cmd for every command a package declares (run with the node of the build: node.cmd).
function linkBins(pkgDir, meta) {
  let bins = meta && meta.bin;
  if (!bins) { try { const pj = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')); bins = typeof pj.bin === 'string' ? { [pj.name.split('/').pop()]: pj.bin } : pj.bin; } catch (e) { return; } }
  if (!bins) return;
  let nm = path.dirname(pkgDir); if (path.basename(nm).startsWith('@')) nm = path.dirname(nm);
  const binDir = path.join(nm, '.bin'); fs.mkdirSync(binDir, { recursive: true });
  Object.keys(bins).forEach((cmd) => {
    const target = path.relative(binDir, path.join(pkgDir, bins[cmd])).replace(/\//g, '\\');
    fs.writeFileSync(path.join(binDir, cmd.replace(/^@[^/]+\//, '') + '.cmd'), '@ECHO off\r\nnode "%~dp0\\' + target + '" %*\r\n');
  });
}

// Fills projectDir/node_modules from the stores. o: { production: only what runs (no devDependencies), dryRun: only
// tell what would be installed (result.plan) }.
// Returns { mode: 'lock'|'resolved', installed, chosen: [..], missing: [..], scripts: [..], native: [..] }.
function install(projectDir, stores, o) {
  o = o || {};
  const st = openStores(stores);
  const pj = JSON.parse(fs.readFileSync(path.join(projectDir, 'package.json'), 'utf8'));
  const nm = path.join(projectDir, 'node_modules');
  const lockFile = path.join(projectDir, 'package-lock.json');
  const result = { mode: 'lock', installed: 0, chosen: [], missing: [], scripts: [], native: [] };
  let plan = null;
  if (fs.existsSync(lockFile)) {
    const entries = lockEntries(JSON.parse(fs.readFileSync(lockFile, 'utf8'))).filter((e) => !e.link && !e.inBundle && !e.bundled && !(o.production && e.dev));
    const usable = entries.filter((e) => !(foreign({ os: e.os, cpu: e.cpu }) || foreign(st.meta(e.name, e.version)) || (e.optional && !st.file(e.name, e.version) && foreignName(e.name))));
    const missing = usable.filter((e) => !st.file(e.name, e.version) && !e.optional);
    if (!missing.length) plan = usable.filter((e) => st.file(e.name, e.version)).map((e) => ({ path: e.path, name: e.name, version: e.version }));
    else result.lockMissing = missing.map((e) => e.name + '@' + e.version);
  }
  if (!plan) { result.mode = 'resolved'; plan = resolvePlan(pj, st, o, result); }
  if (o.dryRun) { result.installed = plan.length; result.plan = plan; return result; }
  rmrf(nm);
  plan.forEach((p) => {
    const dir = path.join(projectDir, ...p.path.split('/'));
    extractTo(st.file(p.name, p.version), dir);
    const meta = st.meta(p.name, p.version) || {};
    linkBins(dir, meta);
    if (meta.installScript) result.scripts.push(p.name + '@' + p.version + ': ' + meta.installScript);
    if (meta.gypfile || fs.existsSync(path.join(dir, 'binding.gyp'))) result.native.push(p.name + '@' + p.version);
    result.installed++;
  });
  return result;
}

// package.json's ranges against the stores, laid out like npm: at the top when free, else under the package needing it.
function resolvePlan(pj, st, o, result) {
  const placed = {}; // 'node_modules/a/node_modules/b' -> version
  const plan = [];
  const queue = [];
  const deps = Object.assign({}, pj.optionalDependencies || {}, pj.dependencies || {}, o.production ? {} : pj.devDependencies || {});
  Object.keys(deps).forEach((n) => queue.push({ name: n, range: deps[n], from: '', optional: !!(pj.optionalDependencies || {})[n] }));
  const choose = (name, range) => {
    const alias = String(range).match(/^npm:(.+)@([^@]+)$/); const real = alias ? alias[1] : name; const rng = alias ? alias[2] : range;
    const vs = st.versions(real).filter((v) => !foreign(st.meta(real, v)));
    if (!vs.length) return null;
    let v = /^(file|link|git|github|https?):|\//.test(rng) && !alias ? null : maxSatisfying(vs, rng);
    if (!v) { v = vs.filter((x) => !parseV(x).pre.length).pop() || vs[vs.length - 1]; result.chosen.push(name + ' ' + rng + ' → ' + v + ' (the version carried offline)'); }
    return { real, version: v };
  };
  // Where a package required from `from` (a package path, '' = the project) is found, like Node's resolution.
  const lookup = (from, name) => {
    let base = from;
    for (;;) {
      const p = (base ? base + '/' : '') + 'node_modules/' + name;
      if (placed[p] !== undefined) return { path: p, version: placed[p] };
      if (!base) return null;
      const i = base.lastIndexOf('/node_modules/'); base = i < 0 ? '' : base.slice(0, i);
    }
  };
  let guard = 0;
  while (queue.length && guard++ < 200000) {
    const q = queue.shift();
    const found = lookup(q.from, q.name);
    if (found && found.version.real && satisfies(found.version.version, q.range.replace(/^npm:.+@/, ''))) continue;
    const c = choose(q.name, q.range);
    if (!c) { if (!q.optional) result.missing.push(q.name + '@' + q.range + (q.from ? ' (for ' + q.from.replace(/node_modules\//g, '').replace(/\//g, ' > ') + ')' : '')); continue; }
    if (found && found.version.version === c.version) continue;
    const p = !found && !placed['node_modules/' + q.name] ? 'node_modules/' + q.name : (q.from ? q.from + '/' : '') + 'node_modules/' + q.name;
    if (placed[p] !== undefined) continue;
    placed[p] = c; plan.push({ path: p, name: c.real, version: c.version });
    const meta = st.meta(c.real, c.version) || {};
    Object.keys(meta.dependencies || {}).forEach((n) => queue.push({ name: n, range: meta.dependencies[n], from: p }));
    Object.keys(meta.optionalDependencies || {}).forEach((n) => queue.push({ name: n, range: meta.optionalDependencies[n], from: p, optional: true }));
    Object.keys(meta.peerDependencies || {}).forEach((n) => {
      if ((meta.peerDependenciesMeta || {})[n] && meta.peerDependenciesMeta[n].optional) return;
      queue.push({ name: n, range: meta.peerDependencies[n], from: '', optional: true });
    });
  }
  return plan;
}

module.exports = { satisfies, maxSatisfying, cmpV, parseV, untgz, openStores, storeWriter, mergeStore, prepare, install, lockEntries, foreign, checkIntegrity, download, rmrf };
