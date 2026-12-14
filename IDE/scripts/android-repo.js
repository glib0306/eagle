'use strict';
// Makes the offline library repository of the IDE's APK engine (server/android/repo) from a Gradle download cache.
// While developing, a seed project resolves the libraries once (online); this turns Gradle's cache
// (<GRADLE_USER_HOME>/caches/modules-2/files-2.1/<group>/<name>/<version>/<sha1>/<file>) into a Maven repository
// (<group as folders>/<name>/<version>/<file>) and writes index.json: every group:name with its versions, which the
// engine uses to choose versions (shared/node/build/android-build.js). Several caches may be given; files merge.
// Usage: node scripts/android-repo.js <out repo folder> <files-2.1 folder> [<files-2.1 folder> ...]
// It also writes resources.json: the attribute and style names every library's R.txt declares, so the engine can tell
// which theme attributes and styles of a project the carried libraries have (Material 3 ones, for instance, they do not).
const fs = require('fs');
const path = require('path');
const zip = require('../../shared/node/build/zip');

function main() {
  const [out, ...caches] = process.argv.slice(2);
  if (!out || !caches.length) { console.error('Usage: node scripts/android-repo.js <out repo> <files-2.1> [...]'); process.exit(1); }
  let files = 0;
  for (const cache of caches) {
    for (const group of fs.readdirSync(cache)) {
      for (const name of dirs(path.join(cache, group))) {
        for (const version of dirs(path.join(cache, group, name))) {
          const target = path.join(out, ...group.split('.'), name, version);
          for (const hash of dirs(path.join(cache, group, name, version))) {
            for (const f of fs.readdirSync(path.join(cache, group, name, version, hash))) {
              if (/-sources\.jar$|-javadoc\.jar$/.test(f)) continue; // not needed to build
              fs.mkdirSync(target, { recursive: true });
              const dst = path.join(target, f);
              if (!fs.existsSync(dst)) { fs.copyFileSync(path.join(cache, group, name, version, hash, f), dst); files++; }
            }
          }
        }
      }
    }
  }
  const index = {};
  (function scan(dir, rel) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const p = path.join(dir, e.name);
      const poms = fs.readdirSync(p).filter((f) => /\.pom$/.test(f));
      if (poms.length && rel.length >= 2) {
        // <group...>/<name>/<version>/<name>-<version>.pom
        const version = e.name; const name = rel[rel.length - 1]; const group = rel.slice(0, -1).join('.');
        const key = group + ':' + name; (index[key] = index[key] || []).push(version);
      } else scan(p, rel.concat(e.name));
    }
  })(out, []);
  Object.keys(index).forEach((k) => index[k].sort());
  const sorted = {}; Object.keys(index).sort().forEach((k) => { sorted[k] = index[k]; });
  fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify(sorted, null, 1));
  const attrs = new Set(); const styles = new Set();
  (function aars(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) aars(p);
      else if (/\.aar$/.test(e.name)) {
        let entries = []; try { entries = zip.read(fs.readFileSync(p)); } catch (x) { console.warn('unreadable ' + p); }
        const r = entries.find((x) => x.name === 'R.txt'); if (!r) continue;
        String(r.data).split(/\r?\n/).forEach((l) => { const m = l.match(/^int (attr|style) (\w+) /); if (m) (m[1] === 'attr' ? attrs : styles).add(m[2]); });
      }
    }
  })(out);
  fs.writeFileSync(path.join(out, 'resources.json'), JSON.stringify({ attrs: Array.from(attrs).sort(), styles: Array.from(styles).sort() }));
  console.log('Repository ' + out + ': ' + Object.keys(sorted).length + ' libraries, ' + files + ' files copied, ' + attrs.size + ' attributes, ' + styles.size + ' styles');
}
const dirs = (d) => fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
main();
