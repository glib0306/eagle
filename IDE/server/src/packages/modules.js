'use strict';
// Modules (Odoo-style): the local module store and installing a package together with the packages it needs.
// The store is a folder on the server (config paths.packages, default data/packages) holding .epkg files, plus the
// standard modules that ship with Eagle Engine (packages/standard: ERP foundation, accounting, stock, selling, buying);
// nothing is downloaded. Installing a module first installs what it depends on, from the registered packages or from the store,
// in dependency order (a dependency before the packages that need it).
const fs = require('fs');
const path = require('path');
const db = require('../core/db');
const config = require('../core/config');
const paths = require('../core/paths');
const semver = require('./semver');
const manager = require('./manager');
const standard = require('./standard');
const { httpError: err } = require('../core/errors');

const MAX_FILE = 32 * 1024 * 1024;

function storeDir() { return paths.ensureDir(paths.resolve((config.get().paths || {}).packages || 'data/packages')); }

// Every .epkg file in the store, checked; with what is registered and installed of the same package.
async function scanStore() {
  const dir = storeDir();
  const files = fs.readdirSync(dir).filter((f) => /\.epkg$/i.test(f)).sort();
  const registered = await db.query('SELECT id, name, version, status, checksum FROM business_packages');
  const installed = new Map(registered.filter((r) => r.status === 'installed').map((r) => [r.name, r.version]));
  const items = [];
  const entries = [];
  for (const file of files) {
    const full = path.join(dir, file);
    const st = fs.statSync(full);
    const o = { file, sizeBytes: st.size, modifiedAt: st.mtime.toISOString() };
    if (st.size > MAX_FILE) { items.push(Object.assign(o, { valid: false, errors: ['The file is larger than 32 MB'] })); continue; }
    let doc;
    try { doc = JSON.parse(fs.readFileSync(full, 'utf8')); } catch (e) { items.push(Object.assign(o, { valid: false, errors: ['Not valid JSON'] })); continue; }
    entries.push({ o, doc });
  }
  // The standard modules, unless the folder has a file of the same name.
  standard.documents().filter((d) => files.indexOf(d.file) < 0).forEach((d) => entries.push({ o: { file: d.file, sizeBytes: JSON.stringify(d.doc).length, modifiedAt: null, standard: true }, doc: d.doc }));
  for (const { o, doc } of entries) {
    const m = (doc && doc.manifest) || {};
    const errors = manager.validateDoc(doc);
    const reg = registered.find((r) => r.name === m.name && r.version === m.version);
    const c = (doc && doc.contents) || {};
    items.push(Object.assign(o, {
      name: m.name || null, version: m.version || null, description: m.description || '', category: m.category || '', tagline: m.summary || '', author: m.author || '', icon: m.icon || '',
      project: m.project || null, dependencies: m.dependencies || {}, valid: !errors.length, errors: errors.length ? errors : undefined,
      contents: { resources: (c.resources || []).length, activities: (c.activities || []).length, workflows: (c.workflows || []).length, extensions: (c.extensions || []).length, setup: !!c.setup },
      registered: reg ? { id: reg.id, status: reg.status, same: reg.checksum === doc.checksum } : null,
      installedVersion: installed.get(m.name) || null
    }));
  }
  return { folder: dir, items };
}

function readStoreFile(file) {
  const name = path.basename(String(file || ''));
  if (!name || name !== file || !/\.epkg$/i.test(name)) throw err(400, 'Name a .epkg file of the module store');
  const full = path.join(storeDir(), name);
  if (!fs.existsSync(full)) {
    const doc = standard.find(name);
    if (doc) return JSON.stringify(doc);
    throw err(404, 'The module store has no file ' + name);
  }
  if (fs.statSync(full).size > MAX_FILE) throw err(400, 'The file is larger than 32 MB');
  return fs.readFileSync(full, 'utf8');
}

async function importFromStore(file, user) { return manager.importFile(readStoreFile(file), user); }

// What installing package `id` takes: [{ name, version, id | file, reason }] in install order, and the problems.
async function plan(id) {
  const root = await db.one('SELECT id, name, version, manifest, status FROM business_packages WHERE id = ?', [id]);
  if (!root) throw err(404, 'Package not found');
  const registered = await db.query('SELECT id, name, version, status, dependencies FROM business_packages');
  let store = null;
  const storeItems = async () => { if (!store) store = (await scanStore()).items.filter((x) => x.valid); return store; };
  const steps = []; const problems = []; const visiting = new Set(); const chosen = new Map();
  const installedOf = (name) => registered.find((r) => r.name === name && r.status === 'installed');

  async function need(name, range, by) {
    if (chosen.has(name)) {
      const c = chosen.get(name);
      if (!semver.satisfies(c.version, range)) problems.push(by + ' needs ' + name + ' ' + range + ', but ' + c.version + ' is planned');
      return;
    }
    const inst = installedOf(name);
    if (inst && semver.satisfies(inst.version, range)) { chosen.set(name, { version: inst.version }); return; }
    // The highest version that fits: registered first, then the store.
    const cands = registered.filter((r) => r.name === name && semver.satisfies(r.version, range)).map((r) => ({ id: r.id, version: r.version, deps: JSON.parse(r.dependencies || '{}') }))
      .concat((await storeItems()).filter((x) => x.name === name && semver.satisfies(x.version, range) && !registered.some((r) => r.name === name && r.version === x.version))
        .map((x) => ({ file: x.file, version: x.version, deps: x.dependencies })));
    if (!cands.length) { problems.push(by + ' needs ' + name + ' ' + range + (inst ? ' (' + inst.version + ' is installed)' : '') + ', which is neither registered nor in the module store'); return; }
    cands.sort((a, b) => semver.compare(b.version, a.version));
    const pick = cands[0];
    chosen.set(name, { version: pick.version });
    await visit(name, pick, by);
  }
  async function visit(name, pick, by) {
    if (visiting.has(name)) { problems.push('Dependency cycle through ' + name); return; }
    visiting.add(name);
    for (const d of Object.keys(pick.deps || {}).sort()) await need(d, pick.deps[d], name + ' ' + pick.version);
    visiting.delete(name);
    const inst = installedOf(name);
    steps.push({ name, version: pick.version, id: pick.id || null, file: pick.file || null,
      action: inst ? (semver.compare(pick.version, inst.version) > 0 ? 'upgrade' : 'downgrade') : 'install', reason: by ? 'needed by ' + by : 'selected' });
  }
  const manifest = JSON.parse(root.manifest || '{}');
  chosen.set(root.name, { version: root.version });
  if (root.status === 'installed') problems.push(root.name + ' ' + root.version + ' is already installed');
  else await visit(root.name, { id: root.id, version: root.version, deps: manifest.dependencies || {} }, null);
  return { steps, problems };
}

// Installs package `id` and, first, what it needs. Stops at the first failure: what was installed before it stays
// installed (each package installs in its own transaction) and is reported.
async function installWithDependencies(id, user) {
  const p = await plan(id);
  if (p.problems.length) throw err(409, 'The module cannot be installed', p.problems);
  const done = [];
  for (const s of p.steps) {
    let pkgId = s.id;
    try {
      if (!pkgId) pkgId = (await importFromStore(s.file, user)).id;
      const out = await manager.install(pkgId, user);
      done.push({ name: out.name, version: out.version, action: s.action, setupResult: out.setupResult, extensionResult: out.extensionResult });
    } catch (e) {
      const x = err(e.status || 500, 'Installing ' + s.name + ' ' + s.version + ' failed: ' + e.message, (e.details || []).concat(done.length ? ['Already installed: ' + done.map((d) => d.name + ' ' + d.version).join(', ')] : []));
      throw x;
    }
  }
  return { installed: done };
}

module.exports = { storeDir, scanStore, importFromStore, plan, installWithDependencies };
