'use strict';
// Business Package manager: build, validate, import, export, install, upgrade, roll back and uninstall.
// Package file (.epkg) = JSON { format, formatVersion, manifest, contents, checksum }.
// checksum = SHA-256 of the canonical JSON of { manifest, contents }.
const crypto = require('crypto');
const db = require('../core/db');
const log = require('../core/logger').child('Packages');
const semver = require('./semver');
const argsLib = require('../ecu/args');
const workflowEngine = require('../ecu/workflow-engine');
const scriptRunner = require('../ecu/script-runner');
const handlers = require('../ecu/handlers');
const grantsLib = require('../ecu/grants');
const setupLib = require('./setup');
const resourceKinds = require('../resources/kinds');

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
  if (id && !(await db.one('SELECT id FROM business_projects WHERE id = ?', [id]))) throw badRequest('Project not found');
}

// ---- validation ----
function validateDoc(doc, opts) {
  const errors = [];
  if (!doc || doc.format !== FORMAT) return ['Not an Eagle Business Package (format must be "' + FORMAT + '")'];
  if (doc.formatVersion !== 1 && doc.formatVersion !== 2) errors.push('Unsupported package format version ' + doc.formatVersion);
  else if (doc.contents && doc.contents.setup !== undefined && doc.formatVersion !== 2) errors.push('A package with a setup section must use format version 2');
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
  ['scripts', 'workflows', 'activities', 'events', 'resources'].forEach((k) => { if (c[k] !== undefined && !Array.isArray(c[k])) errors.push('contents.' + k + ' must be a list'); });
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
    resourceKinds.validateContent(x && x.kind, x && x.content).forEach((e) => errors.push('Resource ' + (x && x.code) + ': ' + (typeof e === 'string' ? e : JSON.stringify(e))));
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
    createdBy: r.created_by, createdAt: r.created_at, installedAt: r.installed_at, installedBy: r.installed_by
  };
  if (withContent) {
    const c = db.parse(r.content, {});
    o.manifest = db.parse(r.manifest, {});
    o.summary = { scripts: (c.scripts || []).length, workflows: (c.workflows || []).length, activities: (c.activities || []).length, events: (c.events || []).length, resources: (c.resources || []).length };
    o.contents = {
      scripts: (c.scripts || []).map((x) => ({ code: x.code, name: x.name })),
      workflows: (c.workflows || []).map((x) => ({ code: x.code, name: x.name })),
      activities: (c.activities || []).map((x) => ({ code: x.code, name: x.name, type: x.type })),
      events: (c.events || []).map((x) => ({ code: x.code, name: x.name })),
      resources: (c.resources || []).map((x) => ({ kind: x.kind, code: x.code, name: x.name }))
    };
    if (c.setup) {
      o.setup = { applyDataModels: !!c.setup.applyDataModels, deploy: !!c.setup.deploy, permissions: (c.setup.permissions || []).map((x) => x.code), roles: (c.setup.roles || []).map((x) => x.code), business: (c.setup.business || []).map((x) => x.code),
        devices: (c.setup.devices || []).map((x) => x.code), triggers: (c.setup.triggers || []).map((x) => x.name), seed: (c.setup.seed || []).map((x) => ({ table: x.table, rows: (x.rows || []).length })) };
    }
  }
  return o;
}

async function store(doc, source, username) {
  const m = doc.manifest;
  const contentText = JSON.stringify(doc.contents);
  const existing = await db.one('SELECT * FROM business_packages WHERE name = ? AND version = ?', [m.name, m.version]);
  if (existing) {
    if (existing.checksum === doc.checksum) return Object.assign(present(existing, true), { alreadyRegistered: true });
    throw err(409, 'Package ' + m.name + ' ' + m.version + ' is already registered with different content. Increase the version.');
  }
  const res = await db.query(`INSERT INTO business_packages (name, version, description, project_code, status, checksum, dependencies, manifest, content, size_bytes, source, created_by)
    VALUES (?, ?, ?, ?, 'available', ?, ?, ?, ?, ?, ?, ?)`,
  [m.name, m.version, m.description || null, m.project.code, doc.checksum, JSON.stringify(m.dependencies || {}), JSON.stringify(m), contentText, Buffer.byteLength(contentText), source, username]);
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
  const manifest = {
    name, version, description: opts.description || p.description || '',
    project: { code: p.code, name: p.name, domain: p.domain },
    requires: { eagleEngine: '>=' + SERVER_VERSION.split('.')[0] + '.0.0' },
    dependencies: opts.dependencies || {},
    createdAt: new Date().toISOString(),
    createdBy: user.username
  };
  const doc = { format: FORMAT, formatVersion: contents.setup ? 2 : 1, manifest, contents, checksum: checksum(manifest, contents) };
  const errors = validateDoc(doc);
  if (errors.length) throw err(400, 'Package validation failed', errors);
  return store(doc, 'build', user.username);
}

async function importFile(text, user) {
  const doc = parseFile(text);
  const errors = validateDoc(doc);
  if (errors.length) throw err(400, 'Package validation failed', errors);
  return store(doc, 'import', user.username);
}

async function exportDoc(id) {
  const r = await db.one('SELECT * FROM business_packages WHERE id = ?', [id]);
  if (!r) throw err(404, 'Package not found');
  const manifest = db.parse(r.manifest); const contents = db.parse(r.content);
  return { fileName: r.name + '-' + r.version + '.epkg', doc: { format: FORMAT, formatVersion: contents && contents.setup ? 2 : 1, manifest, contents, checksum: r.checksum } };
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
  const pkg = await db.one('SELECT * FROM business_packages WHERE id = ?', [id]);
  if (!pkg) throw err(404, 'Package not found');
  if (pkg.status === 'installed') throw err(409, pkg.name + ' ' + pkg.version + ' is already installed');
  const manifest = db.parse(pkg.manifest); const contents = db.parse(pkg.content);
  const doc = { format: FORMAT, formatVersion: contents.setup ? 2 : 1, manifest, contents, checksum: pkg.checksum };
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
  const setupMissing = setupLib.requiredPermissions(contents.setup).concat(appNeeds).filter((perm, i, all) => all.indexOf(perm) === i && !auth.can(user, perm) && !lent[perm]);
  if (notHeld.length || setupMissing.length) {
    throw err(403, 'Installing this package needs permissions you do not have',
      notHeld.map((perm) => perm + ' (granted to ' + lent[perm].join(', ') + ')').concat(setupMissing.map((perm) => perm + ' (package setup)')));
  }

  const act = action || (current ? (semver.compare(pkg.version, current.version) > 0 ? 'upgrade' : 'downgrade') : 'install');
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
      const ex = await tx.one('SELECT id, version, content FROM business_resources WHERE kind = ? AND code = ?', [o.kind, o.code]);
      if (ex) {
        const changed = ex.content !== text;
        await tx.query('UPDATE business_resources SET name = ?, description = ?, domain = ?, project_id = ?, package_id = ?, content = ?, version = version + ?, updated_by = ? WHERE id = ?',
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
    await tx.query("UPDATE business_packages SET status = 'installed', installed_at = UTC_TIMESTAMP(3), installed_by = ? WHERE id = ?", [user.username, pkg.id]);
    await history(pkg.id, act, current ? current.version : null, pkg.version, user.username, null, tx);
  });
  log.info('Package ' + pkg.name + ' ' + act + (current ? ' ' + current.version + ' ->' : '') + ' ' + pkg.version + ' by ' + user.username);
  const setupReport = contents.setup ? await setupLib.run(contents.setup, { pkg, user, projectCode: manifest.project.code }) : null;
  if (setupReport) await history(pkg.id, 'setup', null, pkg.version, user.username, { created: setupReport.created.length, kept: setupReport.existing.length, error: setupReport.error });
  if (events) events.publish('package.installed', { name: pkg.name, version: pkg.version, action: act }, { source: 'packages', system: true }).catch(() => {});
  const out = present(await db.one('SELECT * FROM business_packages WHERE id = ?', [pkg.id]), true);
  if (setupReport) out.setupResult = setupReport;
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
  await db.transaction(async (tx) => {
    await tx.query('DELETE FROM business_activities WHERE package_id = ?', [id]);
    await tx.query('DELETE FROM business_workflows WHERE package_id = ?', [id]);
    await tx.query('DELETE FROM business_scripts WHERE package_id = ?', [id]);
    await tx.query('DELETE FROM business_events WHERE package_id = ?', [id]);
    await tx.query('DELETE FROM business_resources WHERE package_id = ?', [id]);
    await tx.query("UPDATE business_packages SET status = 'uninstalled' WHERE id = ?", [id]);
    await history(id, 'uninstall', pkg.version, null, user.username, null, tx);
  });
  log.info('Package ' + pkg.name + ' ' + pkg.version + ' uninstalled by ' + user.username);
  return present(await db.one('SELECT * FROM business_packages WHERE id = ?', [id]), true);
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

module.exports = { CODE_RE, DOMAINS, checkProject, build, importFile, exportDoc, install, rollback, uninstall, remove, validateDoc, present, checksum, canonical, SERVER_VERSION, setEvents: (e) => { events = e; } };
