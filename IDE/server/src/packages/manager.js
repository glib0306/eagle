'use strict';
// Business Package manager: build, validate, import, export, install, upgrade, roll back and uninstall.
// Package file (.epkg) = JSON { format, formatVersion, manifest, contents, checksum }.
// checksum = SHA-256 of the canonical JSON of { manifest, contents }; signature = Ed25519 signature of the checksum by the
// building installation (packages/signing.js), checked on import.
const crypto = require('crypto');
const db = require('../core/db');
const log = require('../core/logger').child('Packages');
const semver = require('./semver');
const argsLib = require('../ecu/args');
const workflowEngine = require('../ecu/workflow-engine');
const scriptRunner = require('../ecu/script-runner');
const handlers = require('../ecu/handlers');
const signing = require('./signing');
const grantsLib = require('../ecu/grants');
const setupLib = require('./setup');
const resourceKinds = require('../resources/kinds');
const extend = require('./extend');

const SERVER_VERSION = require('../../package.json').version;
const FORMAT = 'eagle-package';
const CODE_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/;
const NAME_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/;
const DOMAINS = ['common', 'erp', 'mes', 'cps'];

let events = null;

function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  return JSON.stringify(v === undefined ? null : v);
}
function checksum(manifest, contents) { return crypto.createHash('sha256').update(canonical({ manifest, contents })).digest('hex'); }

const { httpError: err, badRequest } = require('../core/errors');

// Throws 400 when a project id is given but does not exist.
async function checkProject(id) {
  if (!id) return;
  const p = await db.one('SELECT id, code, status FROM business_projects WHERE id = ?', [id]);
  if (!p) throw badRequest('Project not found');
  // An archived project is put away: restore it before anything is saved into it.
  if (p.status === 'archived') throw Object.assign(new Error('Project ' + p.code + ' is archived; restore it first'), { status: 409, expose: true });
}

// ---- validation ----
function validateDoc(doc, opts) {
  const errors = [];
  if (!doc || doc.format !== FORMAT) return ['Not an Eagle Business Package (format must be "' + FORMAT + '")'];
  if (doc.formatVersion !== 1 && doc.formatVersion !== 2) errors.push('Unsupported package format version ' + doc.formatVersion);
  else if (doc.contents && doc.contents.setup !== undefined && doc.formatVersion !== 2) errors.push('A package with a setup section must use format version 2');
  else if (doc.contents && doc.contents.extensions !== undefined && doc.formatVersion !== 2) errors.push('A package with extensions must use format version 2');
  const m = doc.manifest || {};
  const c = doc.contents || {};
  if (!NAME_RE.test(m.name || '')) errors.push('Package name is missing or invalid');
  if (!semver.valid(m.version)) errors.push('Package version must be MAJOR.MINOR.PATCH');
  if (!m.project || !CODE_RE.test(m.project.code || '')) errors.push('Manifest project code is missing or invalid');
  // requires.eagleEngine; packages built before name it with the engine's former name (the one other eagle… key).
  const rq = m.requires || {}; const legacy = Object.keys(rq).find((k) => /^eagle[A-Z]\w*$/.test(k) && k !== 'eagleEngine');
  const req = rq.eagleEngine || (legacy ? rq[legacy] : '') || '*';
  if (!semver.validRange(req)) errors.push('Invalid Eagle Engine version range');
  else if (!semver.satisfies(SERVER_VERSION, req)) errors.push('Package requires Eagle Engine ' + req + ' (this server is ' + SERVER_VERSION + ')');
  Object.keys(m.dependencies || {}).forEach((k) => {
    if (!NAME_RE.test(k)) errors.push('Invalid dependency name ' + k);
    if (!semver.validRange(m.dependencies[k])) errors.push('Invalid version range for dependency ' + k);
    if (k === m.name) errors.push('Package cannot depend on itself');
  });
  ['scripts', 'workflows', 'activities', 'events', 'resources', 'extensions'].forEach((k) => { if (c[k] !== undefined && !Array.isArray(c[k])) errors.push('contents.' + k + ' must be a list'); });
  // Module store details (optional): what the package is for, shown in the IDE's module store.
  [['category', 64], ['summary', 255], ['author', 100], ['icon', 32], ['website', 255]].forEach(([k, n]) => {
    if (m[k] !== undefined && (typeof m[k] !== 'string' || m[k].length > n)) errors.push('Manifest ' + k + ' must be text of at most ' + n + ' characters');
  });
  if (errors.length) return errors;

  const codes = {};
  const seen = (kind, code) => {
    if (!CODE_RE.test(code || '')) { errors.push(kind + ' code "' + code + '" is invalid'); return; }
    const key = kind + ':' + code;
    if (codes[key]) errors.push('Duplicate ' + kind + ' ' + code);
    codes[key] = true;
  };
  const dom = (kind, o) => { if (o.domain && DOMAINS.indexOf(o.domain) < 0) errors.push(kind + ' ' + o.code + ' has invalid domain ' + o.domain); };
  (c.scripts || []).forEach((s) => {
    seen('script', s.code); dom('Script', s);
    if (s.language && s.language !== 'javascript') errors.push('Script ' + s.code + ': only javascript is supported');
    const v = scriptRunner.validate(s.source);
    if (!v.ok) errors.push('Script ' + s.code + ': ' + v.error);
  });
  (c.workflows || []).forEach((w) => {
    seen('workflow', w.code); dom('Workflow', w);
    workflowEngine.validate(w.definition).forEach((e) => errors.push('Workflow ' + w.code + ': ' + e));
  });
  (c.events || []).forEach((e) => { seen('event', e.code); dom('Event', e); });
  (c.resources || []).forEach((x) => {
    seen((x && x.kind) + ' resource', x && x.code); dom('Resource', x || {});
    if (!x || !x.name) errors.push('Resource ' + (x && x.code) + ' has no name');
    resourceKinds.validateContent(x && x.kind, x && x.content, x && x.code).forEach((e) => errors.push('Resource ' + (x && x.code) + ': ' + (typeof e === 'string' ? e : JSON.stringify(e))));
  });
  const scriptCodes = new Set((c.scripts || []).map((s) => s.code));
  const wfCodes = new Set((c.workflows || []).map((w) => w.code));
  (c.activities || []).forEach((a) => {
    seen('activity', a.code); dom('Activity', a);
    if (['simple', 'scripting', 'process'].indexOf(a.type) < 0) errors.push('Activity ' + a.code + ' has invalid type ' + a.type);
    if (a.type === 'simple' && !handlers.get(a.handler)) errors.push('Activity ' + a.code + ' uses unknown handler ' + a.handler);
    if (a.type === 'scripting' && !scriptCodes.has(a.script) && !(opts && opts.externalScripts && opts.externalScripts.has(a.script))) errors.push('Activity ' + a.code + ' references script ' + a.script + ' that is not in the package');
    if (a.type === 'process' && !wfCodes.has(a.workflow) && !(opts && opts.externalWorkflows && opts.externalWorkflows.has(a.workflow))) errors.push('Activity ' + a.code + ' references workflow ' + a.workflow + ' that is not in the package');
    try { argsLib.normalizeDefs(a.inputArgs); argsLib.normalizeDefs(a.outputArgs); } catch (e) { errors.push('Activity ' + a.code + ': ' + e.message); }
    grantsLib.parse(a.grants).errors.forEach((e) => errors.push('Activity ' + a.code + ': ' + e));
  });
  const extended = {};
  (c.extensions || []).forEach((x) => {
    extend.validateEntry(x, resourceKinds.KINDS).forEach((e) => errors.push(e));
    const key = x && x.kind + ':' + x.code;
    if (extended[key]) errors.push('Duplicate extension of ' + x.kind + ' ' + x.code + ' (put all its steps in one extension)');
    extended[key] = true;
    if ((c.resources || []).some((r) => r && r.kind === x.kind && r.code === x.code)) errors.push('Extension of ' + x.kind + ' ' + x.code + ': the package contains this resource itself; change it directly');
  });
  if ((c.extensions || []).length && !Object.keys(m.dependencies || {}).length) errors.push('A package with extensions must depend on the packages whose resources it extends');
  setupLib.validate(c.setup).forEach((e) => errors.push('Setup: ' + e));
  if (doc.checksum !== checksum(m, c)) errors.push('Checksum mismatch: the package content was modified or corrupted');
  return errors;
}

function parseFile(text) {
  let doc;
  try { doc = JSON.parse(text); } catch (e) { throw err(400, 'Package file is not valid JSON'); }
  return doc;
}

function present(r, withContent) {
  const o = {
    id: r.id, name: r.name, version: r.version, description: r.description, projectCode: r.project_code, status: r.status,
    checksum: r.checksum, dependencies: db.parse(r.dependencies, {}), sizeBytes: r.size_bytes, source: r.source,
    createdBy: r.created_by, createdAt: r.created_at, installedAt: r.installed_at, installedBy: r.installed_by,
    signed: !!r.signature, signer: r.signer_key ? { keyId: r.signer_key, name: r.signer_name, trusted: !!r.signer_trusted } : null
  };
  if (withContent) {
    const c = db.parse(r.content, {});
    o.manifest = db.parse(r.manifest, {});
    o.summary = { scripts: (c.scripts || []).length, workflows: (c.workflows || []).length, activities: (c.activities || []).length, events: (c.events || []).length, resources: (c.resources || []).length, extensions: (c.extensions || []).length };
    ['category', 'summary', 'author', 'icon', 'website'].forEach((k) => { if (o.manifest[k]) o[k === 'summary' ? 'tagline' : k] = o.manifest[k]; });
    o.contents = {
      scripts: (c.scripts || []).map((x) => ({ code: x.code, name: x.name })),
      workflows: (c.workflows || []).map((x) => ({ code: x.code, name: x.name })),
      activities: (c.activities || []).map((x) => ({ code: x.code, name: x.name, type: x.type })),
      events: (c.events || []).map((x) => ({ code: x.code, name: x.name })),
      resources: (c.resources || []).map((x) => ({ kind: x.kind, code: x.code, name: x.name })),
      extensions: (c.extensions || []).map((x) => ({ kind: x.kind, code: x.code, description: x.description || '', steps: (x.ops || []).length }))
    };
    if (c.setup) {
      o.setup = { applyDataModels: !!c.setup.applyDataModels, deploy: !!c.setup.deploy, permissions: (c.setup.permissions || []).map((x) => x.code), roles: (c.setup.roles || []).map((x) => x.code), business: (c.setup.business || []).map((x) => x.code),
        devices: (c.setup.devices || []).map((x) => x.code), triggers: (c.setup.triggers || []).map((x) => x.name), seed: (c.setup.seed || []).map((x) => ({ table: x.table, rows: (x.rows || []).length })) };
    }
  }
  return o;
}

async function store(doc, source, username, signer) {
  const m = doc.manifest;
  const sg = signer || {};
  const contentText = JSON.stringify(doc.contents);
  const existing = await db.one('SELECT * FROM business_packages WHERE name = ? AND version = ?', [m.name, m.version]);
  if (existing) {
    if (existing.checksum === doc.checksum) return Object.assign(present(existing, true), { alreadyRegistered: true });
    throw err(409, 'Package ' + m.name + ' ' + m.version + ' is already registered with different content. Increase the version.');
  }
  const res = await db.query(`INSERT INTO business_packages (name, version, description, project_code, status, checksum, dependencies, manifest, content, size_bytes, source, created_by, signature, signer_key, signer_name, signer_trusted)
    VALUES (?, ?, ?, ?, 'available', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  [m.name, m.version, m.description || null, m.project.code, doc.checksum, JSON.stringify(m.dependencies || {}), JSON.stringify(m), contentText, Buffer.byteLength(contentText), source, username,
    doc.signature ? JSON.stringify(doc.signature) : null, sg.keyId || null, sg.publisher ? String(sg.publisher).slice(0, 100) : null, sg.trusted ? 1 : 0]);
  await history(res.insertId, source === 'build' ? 'build' : 'import', null, m.version, username);
  log.info('Package ' + m.name + ' ' + m.version + ' registered (' + source + ')');
  return present(await db.one('SELECT * FROM business_packages WHERE id = ?', [res.insertId]), true);
}

function history(packageId, action, from, to, username, details, tx) {
  return (tx || db).query('INSERT INTO package_history (package_id, action, from_version, to_version, username, details) VALUES (?, ?, ?, ?, ?, ?)',
    [packageId, action, from, to, username || null, details ? JSON.stringify(details) : null]);
}

// ---- build from a project ----
async function build(projectId, opts, user) {
  const p = await db.one('SELECT * FROM business_projects WHERE id = ?', [projectId]);
  if (!p) throw err(404, 'Project not found');
  const name = opts.name || p.code;
  const version = opts.version || p.version;
  if (!NAME_RE.test(name)) throw err(400, 'Invalid package name');
  if (!semver.valid(version)) throw err(400, 'Version must be MAJOR.MINOR.PATCH');
  const latest = await db.query('SELECT version FROM business_packages WHERE name = ?', [name]);
  if (latest.some((r) => semver.compare(r.version, version) >= 0)) throw err(409, 'Version ' + version + ' must be higher than every existing version of ' + name);
  const scripts = await db.query('SELECT * FROM business_scripts WHERE project_id = ? ORDER BY code', [p.id]);
  const workflows = await db.query('SELECT * FROM business_workflows WHERE project_id = ? ORDER BY code', [p.id]);
  const activities = await db.query('SELECT a.*, s.code AS script_code, w.code AS workflow_code FROM business_activities a LEFT JOIN business_scripts s ON s.id = a.script_id LEFT JOIN business_workflows w ON w.id = a.workflow_id WHERE a.project_id = ? ORDER BY a.code', [p.id]);
  const evs = await db.query('SELECT * FROM business_events WHERE project_id = ? AND is_system = 0 ORDER BY code', [p.id]);
  const res = await db.query('SELECT * FROM business_resources WHERE project_id = ? ORDER BY kind, code', [p.id]);
  if (!scripts.length && !workflows.length && !activities.length && !evs.length && !res.length) throw err(409, 'Project ' + p.code + ' has no resources to package');
  const contents = {
    scripts: scripts.map((s) => ({ code: s.code, name: s.name, description: s.description || '', domain: s.domain, language: s.language, source: s.source, timeoutMs: s.timeout_ms || null })),
    workflows: workflows.map((w) => ({ code: w.code, name: w.name, description: w.description || '', domain: w.domain, definition: db.parse(w.definition), timeoutMs: w.timeout_ms || null })),
    activities: activities.map((a) => Object.assign({ code: a.code, name: a.name, description: a.description || '', type: a.activity_type, domain: a.domain, handler: a.handler || null,
      script: a.script_code || null, workflow: a.workflow_code || null, inputArgs: db.parse(a.input_args, []), outputArgs: db.parse(a.output_args, []), config: db.parse(a.config, {}),
      requiredPermission: a.required_permission || null, timeoutMs: a.timeout_ms || null, enabled: !!a.is_enabled }, a.module ? { module: a.module } : {},
      a.grants && db.parse(a.grants, []).length ? { grants: db.parse(a.grants, []) } : {}, a.lock_config ? { lockConfig: true } : {})),
    events: evs.map((e) => ({ code: e.code, name: e.name, description: e.description || '', domain: e.domain, payloadSchema: db.parse(e.payload_schema) })),
    resources: res.map((x) => ({ kind: x.kind, code: x.code, name: x.name, description: x.description || '', domain: x.domain, content: db.parse(x.content, {}) }))
  };
  // The setup section the IDE authors (permissions, roles, access, seed rows, ...): the package becomes format 2.
  if (opts.setup) contents.setup = opts.setup;
  if (Array.isArray(opts.extensions) && opts.extensions.length) contents.extensions = opts.extensions;
  const manifest = {
    name, version, description: opts.description || p.description || '',
    project: { code: p.code, name: p.name, domain: p.domain },
    requires: { eagleEngine: '>=' + SERVER_VERSION.split('.')[0] + '.0.0' },
    dependencies: opts.dependencies || {},
    createdAt: new Date().toISOString(),
    createdBy: user.username
  };
  ['category', 'summary', 'author', 'icon', 'website'].forEach((k) => { if (opts[k]) manifest[k] = String(opts[k]); });
  const doc = { format: FORMAT, formatVersion: contents.setup || contents.extensions ? 2 : 1, manifest, contents, checksum: checksum(manifest, contents) };
  const errors = validateDoc(doc);
  if (errors.length) throw err(400, 'Package validation failed', errors);
  doc.signature = signing.sign(doc.checksum);
  return store(doc, 'build', user.username, await signing.check(doc.signature, doc.checksum));
}

async function importFile(text, user) {
  const doc = parseFile(text);
  const errors = validateDoc(doc);
  if (errors.length) throw err(400, 'Package validation failed', errors);
  const signer = await signing.enforce(doc); // a changed signed package, or (when required) an untrusted one, is refused
  return store(doc, 'import', user.username, signer);
}

async function exportDoc(id) {
  const r = await db.one('SELECT * FROM business_packages WHERE id = ?', [id]);
  if (!r) throw err(404, 'Package not found');
  const manifest = db.parse(r.manifest); const contents = db.parse(r.content);
  return { fileName: r.name + '-' + r.version + '.epkg', doc: { format: FORMAT, formatVersion: contents && (contents.setup || contents.extensions) ? 2 : 1, manifest, contents, checksum: r.checksum, signature: db.parse(r.signature, undefined) || undefined } };
}

// ---- install / upgrade / rollback / uninstall ----
async function checkDependencies(manifest) {
  const problems = [];
  for (const dep of Object.keys(manifest.dependencies || {})) {
    const inst = await db.one("SELECT version FROM business_packages WHERE name = ? AND status = 'installed'", [dep]);
    if (!inst) problems.push('Requires package ' + dep + ' ' + manifest.dependencies[dep] + ' (not installed)');
    else if (!semver.satisfies(inst.version, manifest.dependencies[dep])) problems.push('Requires ' + dep + ' ' + manifest.dependencies[dep] + ' but ' + inst.version + ' is installed');
  }
  return problems;
}

async function install(id, user, action) {
  const t0 = Date.now();
  const pkg = await db.one('SELECT * FROM business_packages WHERE id = ?', [id]);
  if (!pkg) throw err(404, 'Package not found');
  if (pkg.status === 'installed') throw err(409, pkg.name + ' ' + pkg.version + ' is already installed');
  const manifest = db.parse(pkg.manifest); const contents = db.parse(pkg.content);
  const doc = { format: FORMAT, formatVersion: contents.setup || contents.extensions ? 2 : 1, manifest, contents, checksum: pkg.checksum };
  const verrors = validateDoc(doc);
  if (verrors.length) throw err(400, 'Package validation failed', verrors);
  const deps = await checkDependencies(manifest);
  if (deps.length) throw err(409, 'Dependency check failed', deps);

  const current = await db.one("SELECT * FROM business_packages WHERE name = ? AND status = 'installed'", [pkg.name]);
  const familyIds = (await db.query('SELECT id FROM business_packages WHERE name = ?', [pkg.name])).map((r) => r.id);

  // Conflicts: an object with the same code that belongs to another package, or to another project.
  const conflicts = [];
  const tables = { scripts: 'business_scripts', workflows: 'business_workflows', activities: 'business_activities', events: 'business_events' };
  for (const kind of Object.keys(tables)) {
    for (const o of contents[kind] || []) {
      const ex = await db.one('SELECT t.package_id, p.code AS project_code' + (kind === 'events' ? ', t.is_system' : '') + ' FROM ' + tables[kind] + ' t LEFT JOIN business_projects p ON p.id = t.project_id WHERE t.code = ?', [o.code]);
      if (!ex) continue;
      if (ex.is_system) { conflicts.push(kind.slice(0, -1) + ' ' + o.code + ' is a system resource'); continue; }
      const ownPackage = ex.package_id && familyIds.indexOf(ex.package_id) >= 0;
      const ownProject = !ex.package_id && ex.project_code === manifest.project.code;
      if (!ownPackage && !ownProject) conflicts.push(kind.slice(0, -1) + ' ' + o.code + ' already exists in ' + (ex.package_id ? 'another package' : 'project ' + (ex.project_code || '(none)')));
    }
  }
  for (const o of contents.resources || []) {
    const ex = await db.one('SELECT t.package_id, p.code AS project_code FROM business_resources t LEFT JOIN business_projects p ON p.id = t.project_id WHERE t.kind = ? AND t.code = ?', [o.kind, o.code]);
    if (!ex) continue;
    const ownPackage = ex.package_id && familyIds.indexOf(ex.package_id) >= 0;
    const ownProject = !ex.package_id && ex.project_code === manifest.project.code;
    if (!ownPackage && !ownProject) conflicts.push(o.kind + ' ' + o.code + ' already exists in ' + (ex.package_id ? 'another package' : 'project ' + (ex.project_code || '(none)')));
  }
  // Extensions: each changes a resource owned by a package this one depends on (directly or through others).
  const reach = await dependencyClosure(manifest.dependencies || {});
  for (const x of contents.extensions || []) {
    const t = await db.one('SELECT r.id, k.name AS package_name FROM business_resources r LEFT JOIN business_packages k ON k.id = r.package_id WHERE r.kind = ? AND r.code = ?', [x.kind, x.code]);
    if (!t) conflicts.push('Extension of ' + x.kind + ' ' + x.code + ': the resource is not installed');
    else if (!t.package_name || !reach.has(t.package_name)) conflicts.push('Extension of ' + x.kind + ' ' + x.code + ': it belongs to ' + (t.package_name ? 'package ' + t.package_name : 'a project') + ', which this package does not depend on');
  }
  // A new version must keep the resources other packages extend.
  if (current) {
    const keepRes = new Set((contents.resources || []).map((o) => o.kind + ':' + o.code));
    const extendedHere = await db.query('SELECT e.kind, e.code, e.package_name FROM business_resource_extensions e JOIN business_resources r ON r.kind = e.kind AND r.code = e.code WHERE r.package_id = ?', [current.id]);
    extendedHere.filter((e) => !keepRes.has(e.kind + ':' + e.code)).forEach((e) => conflicts.push(e.kind + ' ' + e.code + ' is extended by package ' + e.package_name + '; this version no longer contains it'));
  }
  if (conflicts.length) throw err(409, 'Package conflicts with existing resources', conflicts);
  // Activity grants: the installing user approves them and must hold every permission the package lends.
  const grantedOf = (a) => grantsLib.parse(a.grants).grants;
  const lent = {};
  (contents.activities || []).forEach((a) => grantedOf(a).forEach((g) => { (lent[g.perm] = lent[g.perm] || []).push(a.code); }));
  const auth = require('../security/auth'); // loaded here: validateDoc stays usable offline
  const notHeld = Object.keys(lent).filter((perm) => !auth.can(user, perm));
  // Setup items (roles, devices, triggers, data) need the installer's own permissions as well. All are reported together.
  const appNeeds = [];
  (contents.resources || []).filter((x) => x.kind === 'app').forEach((x) => require('../resources/apps').requiredPermissions(x.content).forEach((p) => { if (appNeeds.indexOf(p) < 0) appNeeds.push(p); }));
  if ((contents.extensions || []).some((x) => x.kind === 'datamodel')) appNeeds.push('database.manage');
  const setupMissing = setupLib.requiredPermissions(contents.setup).concat(appNeeds).filter((perm, i, all) => all.indexOf(perm) === i && !auth.can(user, perm) && !lent[perm]);
  if (notHeld.length || setupMissing.length) {
    throw err(403, 'Installing this package needs permissions you do not have',
      notHeld.map((perm) => perm + ' (granted to ' + lent[perm].join(', ') + ')').concat(setupMissing.map((perm) => perm + ' (package setup)')));
  }

  const act = action || (current ? (semver.compare(pkg.version, current.version) > 0 ? 'upgrade' : 'downgrade') : 'install');
  const extensionReport = [];
  await db.transaction(async (tx) => {
    let project = await tx.one('SELECT * FROM business_projects WHERE code = ?', [manifest.project.code]);
    if (!project) {
      const r = await tx.query("INSERT INTO business_projects (code, name, description, domain, version, status, created_by) VALUES (?, ?, ?, ?, ?, 'stopped', ?)",
        [manifest.project.code, manifest.project.name || manifest.project.code, manifest.description || null, DOMAINS.indexOf(manifest.project.domain) >= 0 ? manifest.project.domain : 'common', manifest.version, user.username]);
      project = await tx.one('SELECT * FROM business_projects WHERE id = ?', [r.insertId]);
    } else {
      await tx.query('UPDATE business_projects SET version = ? WHERE id = ?', [manifest.version, project.id]);
    }
    const upsert = async (table, code, fields) => {
      const ex = await tx.one('SELECT id FROM ' + table + ' WHERE code = ?', [code]);
      const cols = Object.keys(fields);
      if (ex) {
        await tx.query('UPDATE ' + table + ' SET ' + cols.map((c) => c + ' = ?').join(', ') + (table === 'business_events' ? '' : ', version = version + 1') + ' WHERE id = ?', cols.map((c) => fields[c]).concat([ex.id]));
        return ex.id;
      }
      const r = await tx.query('INSERT INTO ' + table + ' (code, ' + cols.join(', ') + ') VALUES (?, ' + cols.map(() => '?').join(', ') + ')', [code].concat(cols.map((c) => fields[c])));
      return r.insertId;
    };
    const base = { project_id: project.id, package_id: pkg.id };
    const scriptIds = {}; const wfIds = {};
    for (const s of contents.scripts || []) {
      scriptIds[s.code] = await upsert('business_scripts', s.code, Object.assign({ name: s.name, description: s.description || null, domain: s.domain || 'common', language: 'javascript', source: s.source, timeout_ms: s.timeoutMs || null, created_by: user.username }, base));
    }
    for (const w of contents.workflows || []) {
      wfIds[w.code] = await upsert('business_workflows', w.code, Object.assign({ name: w.name, description: w.description || null, domain: w.domain || 'common', definition: JSON.stringify(w.definition), timeout_ms: w.timeoutMs || null, created_by: user.username }, base));
    }
    for (const e of contents.events || []) {
      await upsert('business_events', e.code, Object.assign({ name: e.name, description: e.description || null, domain: e.domain || 'common', payload_schema: e.payloadSchema ? JSON.stringify(e.payloadSchema) : null }, base));
    }
    for (const a of contents.activities || []) {
      let scriptId = null; let wfId = null;
      if (a.type === 'scripting') scriptId = scriptIds[a.script] || ((await tx.one('SELECT id FROM business_scripts WHERE code = ?', [a.script])) || {}).id;
      if (a.type === 'process') wfId = wfIds[a.workflow] || ((await tx.one('SELECT id FROM business_workflows WHERE code = ?', [a.workflow])) || {}).id;
      if (a.type === 'scripting' && !scriptId) throw err(409, 'Script ' + a.script + ' for activity ' + a.code + ' is not installed');
      if (a.type === 'process' && !wfId) throw err(409, 'Workflow ' + a.workflow + ' for activity ' + a.code + ' is not installed');
      await upsert('business_activities', a.code, Object.assign({
        name: a.name, description: a.description || null, activity_type: a.type, domain: a.domain || 'common', module: a.module ? String(a.module).slice(0, 64) : null, handler: a.type === 'simple' ? a.handler : null,
        script_id: scriptId, workflow_id: wfId, input_args: JSON.stringify(a.inputArgs || []), output_args: JSON.stringify(a.outputArgs || []),
        config: JSON.stringify(a.config || {}), required_permission: a.requiredPermission || null, timeout_ms: a.timeoutMs || null, is_enabled: a.enabled === false ? 0 : 1, created_by: user.username,
        grants: grantedOf(a).length ? JSON.stringify(grantsLib.toStrings(grantedOf(a))) : null, lock_config: a.lockConfig || grantedOf(a).length ? 1 : 0
      }, base));
    }
    for (const o of contents.resources || []) {
      const text = JSON.stringify(o.content || {});
      const ex = await tx.one('SELECT id, version, COALESCE(base_content, content) AS content FROM business_resources WHERE kind = ? AND code = ?', [o.kind, o.code]);
      if (ex) {
        const changed = ex.content !== text;
        await tx.query('UPDATE business_resources SET name = ?, description = ?, domain = ?, project_id = ?, package_id = ?, content = ?, base_content = NULL, version = version + ?, updated_by = ? WHERE id = ?',
          [o.name, o.description || null, o.domain || 'common', project.id, pkg.id, text, changed ? 1 : 0, user.username, ex.id]);
        if (changed) await tx.query('INSERT INTO business_resource_versions (resource_id, version, content, changed_by) VALUES (?, ?, ?, ?)', [ex.id, ex.version + 1, text, user.username]);
      } else {
        const ins = await tx.query('INSERT INTO business_resources (kind, code, name, description, domain, project_id, package_id, content, version, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)',
          [o.kind, o.code, o.name, o.description || null, o.domain || 'common', project.id, pkg.id, text, user.username, user.username]);
        await tx.query('INSERT INTO business_resource_versions (resource_id, version, content, changed_by) VALUES (?, 1, ?, ?)', [ins.insertId, text, user.username]);
      }
    }
    // Resources of the previous version that the new version no longer contains are removed.
    if (current) {
      const keep = (kind) => (contents[kind] || []).map((o) => o.code);
      const removeMissing = async (table, kind) => {
        const codes = keep(kind);
        await tx.query('DELETE FROM ' + table + ' WHERE package_id = ?' + (codes.length ? ' AND code NOT IN (?)' : ''), codes.length ? [current.id, codes] : [current.id]);
      };
      await removeMissing('business_activities', 'activities');
      await removeMissing('business_workflows', 'workflows');
      await removeMissing('business_scripts', 'scripts');
      await removeMissing('business_events', 'events');
      const keepRes = (contents.resources || []).map((o) => o.kind + ':' + o.code);
      await tx.query('DELETE FROM business_resources WHERE package_id = ?' + (keepRes.length ? " AND CONCAT(kind, ':', code) NOT IN (?)" : ''), keepRes.length ? [current.id, keepRes] : [current.id]);
      await tx.query("UPDATE business_packages SET status = 'superseded' WHERE id = ?", [current.id]);
    }
    // Extensions: this package's previous ones are replaced by the new version's; every resource they touch, and every
    // resource of this package that others extend, is rebuilt from its own content.
    const touched = new Map();
    const touch = (kind, code) => touched.set(kind + ':' + code, { kind, code });
    (await tx.query('SELECT kind, code FROM business_resource_extensions WHERE package_name = ?', [pkg.name])).forEach((e) => touch(e.kind, e.code));
    await tx.query('DELETE FROM business_resource_extensions WHERE package_name = ?', [pkg.name]);
    for (const x of contents.extensions || []) {
      await tx.query('INSERT INTO business_resource_extensions (kind, code, package_id, package_name, description, ops) VALUES (?, ?, ?, ?, ?, ?)',
        [x.kind, x.code, pkg.id, pkg.name, x.description ? String(x.description).slice(0, 255) : null, JSON.stringify(x.ops)]);
      touch(x.kind, x.code);
    }
    (await tx.query('SELECT DISTINCT e.kind, e.code FROM business_resource_extensions e JOIN business_resources r ON r.kind = e.kind AND r.code = e.code WHERE r.package_id = ?', [pkg.id])).forEach((e) => touch(e.kind, e.code));
    const order = await installOrder(tx, { name: pkg.name, dependencies: manifest.dependencies || {} });
    for (const t of touched.values()) {
      const changed = await rebuild(tx, t.kind, t.code, { order, username: user.username, check: (kind, content) => checkAppRights(kind, content, user) });
      if (changed) extensionReport.push(changed);
    }
    await tx.query("UPDATE business_packages SET status = 'installed', installed_at = UTC_TIMESTAMP(3), installed_by = ? WHERE id = ?", [user.username, pkg.id]);
    await history(pkg.id, act, current ? current.version : null, pkg.version, user.username, null, tx);
  });
  log.info('Package ' + pkg.name + ' ' + act + (current ? ' ' + current.version + ' ->' : '') + ' ' + pkg.version + ' by ' + user.username);
  // Data models that extensions changed are applied again when they are in use (or when the package applies its own),
  // before the setup: its seed rows may go to the tables an extension adds.
  const reapplied = await reapplyDataModels(extensionReport, user, !!(contents.setup && contents.setup.applyDataModels));
  await require('../resources/plugins').reload(); // the package's plugins serve its setup and activities
  const setupReport = contents.setup ? await setupLib.run(contents.setup, { pkg, user, projectCode: manifest.project.code }) : null;
  if (setupReport) await history(pkg.id, 'setup', null, pkg.version, user.username, { created: setupReport.created.length, kept: setupReport.existing.length, error: setupReport.error });
  if (events) events.publish('package.installed', { name: pkg.name, version: pkg.version, action: act }, { source: 'packages', system: true }).catch(() => {});
  const out = present(await db.one('SELECT * FROM business_packages WHERE id = ?', [pkg.id]), true);
  if (setupReport) out.setupResult = setupReport;
  if (extensionReport.length) out.extensionResult = { rebuilt: extensionReport, dataModels: reapplied };
  // Deployment time (SRS 6.2: a standard application in under 2 minutes), shown under Performance.
  await require('../core/perf').sample('deployment', pkg.name + ' ' + pkg.version, Date.now() - t0, user.username).catch(() => {});
  out.durationMs = Date.now() - t0;
  return out;
}

// Names of the installed packages a dependency map reaches, directly or through their own dependencies.
async function dependencyClosure(deps) {
  const installed = new Map((await db.query("SELECT name, dependencies FROM business_packages WHERE status = 'installed'")).map((r) => [r.name, db.parse(r.dependencies, {})]));
  const out = new Set(); const todo = Object.keys(deps || {});
  while (todo.length) {
    const n = todo.pop();
    if (out.has(n)) continue;
    out.add(n);
    Object.keys(installed.get(n) || {}).forEach((d) => todo.push(d));
  }
  return out;
}

// Package names in the order their extensions apply (the package being installed takes its new dependencies).
async function installOrder(tx, self) {
  const rows = (await tx.query("SELECT name, dependencies FROM business_packages WHERE status = 'installed'")).map((r) => ({ name: r.name, dependencies: db.parse(r.dependencies, {}) }));
  const list = rows.filter((r) => !self || r.name !== self.name);
  if (self) list.push(self);
  return extend.dependencyOrder(list);
}

// Recomputes a resource from its own content and the extensions that apply to it. Returns what changed, or null.
async function rebuild(tx, kind, code, o) {
  const r = await tx.one('SELECT id, kind, code, content, base_content, version, applied_version FROM business_resources WHERE kind = ? AND code = ? FOR UPDATE', [kind, code]);
  if (!r) return null;
  const base = r.base_content !== null && r.base_content !== undefined ? r.base_content : r.content;
  const exts = await tx.query('SELECT package_name, ops FROM business_resource_extensions WHERE kind = ? AND code = ?', [kind, code]);
  const rank = new Map((o.order || []).map((n, i) => [n, i]));
  exts.sort((a, b) => (rank.has(a.package_name) ? rank.get(a.package_name) : 1e6) - (rank.has(b.package_name) ? rank.get(b.package_name) : 1e6) || (a.package_name < b.package_name ? -1 : 1));
  let text = base; let baseCol = null;
  if (exts.length) {
    let merged;
    try { merged = extend.applyAll(db.parse(base, {}), exts.map((e) => ({ packageName: e.package_name, ops: db.parse(e.ops, []) }))); }
    catch (e) { throw err(409, 'Extensions do not fit ' + kind + ' ' + code, [e.message]); }
    const errors = resourceKinds.validateContent(kind, merged);
    if (errors.length) throw err(409, kind + ' ' + code + ' is not valid with its extensions', errors.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))));
    if (o.check) o.check(kind, merged);
    text = JSON.stringify(merged); baseCol = base;
  }
  if (text === r.content && baseCol === r.base_content) return null;
  await tx.query('UPDATE business_resources SET content = ?, base_content = ?, version = version + ?, updated_by = ? WHERE id = ?', [text, baseCol, text === r.content ? 0 : 1, o.username || null, r.id]);
  return { kind, code, extensions: exts.map((e) => e.package_name), applied: r.applied_version !== null && r.applied_version !== undefined };
}

// Installing needs the rights an application with its extensions gives its users (no escalation through a package).
function checkAppRights(kind, content, user) {
  if (kind !== 'app') return;
  const auth = require('../security/auth');
  const missing = require('../resources/apps').requiredPermissions(content).filter((p) => !auth.can(user, p));
  if (missing.length) throw err(403, 'With its extensions the application ' + (content.title || '') + ' gives rights the installer does not have', missing);
}

async function reapplyDataModels(report, user, always) {
  const out = [];
  for (const x of report.filter((r) => r.kind === 'datamodel' && (r.applied || always))) {
    const row = await db.one("SELECT id, code, version, content FROM business_resources WHERE kind = 'datamodel' AND code = ?", [x.code]);
    const datamodel = require('../resources/datamodel');
    const res = await datamodel.apply(db.parse(row.content, {}), { model: row.code, owner: user.id, backup: () => require('../core/backup').create('pre-migration', user.username) });
    if (!res.errors.length && !res.failed) await db.query('UPDATE business_resources SET applied_version = ?, applied_at = UTC_TIMESTAMP(3) WHERE id = ?', [row.version, row.id]);
    out.push({ code: row.code, statements: res.applied, warnings: res.warnings.length, errors: res.errors.length ? res.errors : undefined, failed: res.failed ? res.failed.error : undefined });
  }
  return out;
}

async function rollback(name, user) {
  const current = await db.one("SELECT * FROM business_packages WHERE name = ? AND status = 'installed'", [name]);
  if (!current) throw err(409, 'Package ' + name + ' is not installed');
  // The version that was installed immediately before the current one.
  const prev = await db.one(`SELECT h.from_version FROM package_history h WHERE h.package_id = ? AND h.action IN ('install','upgrade','downgrade','rollback') ORDER BY h.id DESC LIMIT 1`, [current.id]);
  if (!prev || !prev.from_version) throw err(409, 'There is no previous version of ' + name + ' to roll back to');
  const target = await db.one('SELECT id FROM business_packages WHERE name = ? AND version = ?', [name, prev.from_version]);
  if (!target) throw err(409, 'Previous version ' + prev.from_version + ' is no longer registered');
  return install(target.id, user, 'rollback');
}

async function uninstall(id, user) {
  const pkg = await db.one('SELECT * FROM business_packages WHERE id = ?', [id]);
  if (!pkg) throw err(404, 'Package not found');
  if (pkg.status !== 'installed') throw err(409, 'Package is not installed');
  const dependents = (await db.query("SELECT name, version, dependencies FROM business_packages WHERE status = 'installed' AND id <> ?", [id]))
    .filter((p) => Object.prototype.hasOwnProperty.call(db.parse(p.dependencies, {}), pkg.name));
  if (dependents.length) throw err(409, 'Installed packages depend on ' + pkg.name, dependents.map((d) => d.name + ' ' + d.version));
  const running = await db.one("SELECT COUNT(*) AS n FROM executions e JOIN business_activities a ON e.exec_type = 'activity' AND a.id = e.target_id WHERE a.package_id = ? AND e.status IN ('running','queued','paused')", [id]);
  if (Number(running.n)) throw err(409, Number(running.n) + ' execution(s) of this package are still active');
  const rebuilt = [];
  await db.transaction(async (tx) => {
    const targets = await tx.query('SELECT kind, code FROM business_resource_extensions WHERE package_name = ?', [pkg.name]);
    await tx.query('DELETE FROM business_resource_extensions WHERE package_name = ?', [pkg.name]);
    const order = await installOrder(tx, null);
    for (const t of targets) { const c = await rebuild(tx, t.kind, t.code, { order, username: user.username }); if (c) rebuilt.push(c); }
    await tx.query('DELETE FROM business_activities WHERE package_id = ?', [id]);
    await tx.query('DELETE FROM business_workflows WHERE package_id = ?', [id]);
    await tx.query('DELETE FROM business_scripts WHERE package_id = ?', [id]);
    await tx.query('DELETE FROM business_events WHERE package_id = ?', [id]);
    await tx.query('DELETE FROM business_resources WHERE package_id = ?', [id]);
    await tx.query("UPDATE business_packages SET status = 'uninstalled' WHERE id = ?", [id]);
    await history(id, 'uninstall', pkg.version, null, user.username, null, tx);
  });
  log.info('Package ' + pkg.name + ' ' + pkg.version + ' uninstalled by ' + user.username);
  await require('../resources/plugins').reload();
  const out = present(await db.one('SELECT * FROM business_packages WHERE id = ?', [id]), true);
  if (rebuilt.length) out.extensionResult = { rebuilt, note: rebuilt.some((x) => x.kind === 'datamodel') ? 'Tables and columns the extensions added stay in BizDB with their data' : undefined };
  return out;
}

async function remove(id) {
  const pkg = await db.one('SELECT * FROM business_packages WHERE id = ?', [id]);
  if (!pkg) throw err(404, 'Package not found');
  if (pkg.status === 'installed') throw err(409, 'Uninstall the package before deleting it');
  const used = await db.one('SELECT (SELECT COUNT(*) FROM business_scripts WHERE package_id = ?) + (SELECT COUNT(*) FROM business_activities WHERE package_id = ?) + (SELECT COUNT(*) FROM business_resources WHERE package_id = ?) AS n', [id, id, id]);
  if (Number(used.n)) throw err(409, 'Resources still reference this package version');
  await db.query('DELETE FROM business_packages WHERE id = ?', [id]);
  return { deleted: true };
}

module.exports = { CODE_RE, DOMAINS, checkProject, build, rebuild, installOrder, importFile, exportDoc, install, rollback, uninstall, remove, validateDoc, present, checksum, canonical, SERVER_VERSION, setEvents: (e) => { events = e; } };
