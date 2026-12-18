'use strict';
// Business Projects and Business Packages.
const express = require('express');
const db = require('../core/db');
const packages = require('../packages/manager');
const modules = require('../packages/modules');
const semver = require('../packages/semver');
const workflowEngine = require('../ecu/workflow-engine');
const scriptRunner = require('../ecu/script-runner');
const auth = require('../security/auth');
const audit = require('../security/audit');
const { wrap, badRequest, notFound, conflict } = require('../core/errors');

const r = express.Router();
const P = auth.requirePerm;

function presentProject(p) {
  return { id: p.id, code: p.code, name: p.name, description: p.description, domain: p.domain, version: p.version, status: p.status, deployedAt: p.deployed_at,
    createdBy: p.created_by, createdAt: p.created_at, updatedAt: p.updated_at, owner: p.owner || p.created_by || null, industry: p.industry || null, archivedAt: p.archived_at || null,
    counts: { activities: Number(p.activities || 0), scripts: Number(p.scripts || 0), workflows: Number(p.workflows || 0) }, packageName: p.package_name || null };
}

const projectSelect = `SELECT p.*,
  (SELECT COUNT(*) FROM business_activities a WHERE a.project_id = p.id) AS activities,
  (SELECT COUNT(*) FROM business_scripts s WHERE s.project_id = p.id) AS scripts,
  (SELECT COUNT(*) FROM business_workflows w WHERE w.project_id = p.id) AS workflows,
  (SELECT k.name FROM business_packages k WHERE k.project_code = p.code AND k.status = 'installed' LIMIT 1) AS package_name
  FROM business_projects p`;

r.get('/projects/summary', P('projects.view'), wrap(async (req, res) => {
  const row = await db.one(`SELECT (SELECT COUNT(*) FROM business_projects) AS projects,
    (SELECT COUNT(*) FROM business_packages WHERE status <> 'uninstalled') AS packages,
    (SELECT COUNT(*) FROM business_projects WHERE status = 'deployed') AS deployed`);
  // Updates: installed packages that have a newer registered version.
  const installed = await db.query("SELECT name, version FROM business_packages WHERE status = 'installed'");
  const all = await db.query("SELECT name, version FROM business_packages WHERE status IN ('available','superseded','uninstalled')");
  const updates = installed.filter((i) => all.some((a) => a.name === i.name && semver.compare(a.version, i.version) > 0)).length;
  res.json({ projects: Number(row.projects), packages: Number(row.packages), deployed: Number(row.deployed), updates });
}));

r.get('/projects', P('projects.view'), wrap(async (req, res) => {
  // Archived projects are listed only when asked for (?archived=1: only those, ?archived=all: every project).
  const a = String(req.query.archived || '');
  const rows = await db.query(projectSelect + (a === 'all' ? '' : a === '1' ? " WHERE p.status = 'archived'" : " WHERE p.status <> 'archived'") + ' ORDER BY p.updated_at DESC');
  res.json({ items: rows.map(presentProject) });
}));

r.get('/projects/:id(\\d+)', P('projects.view'), wrap(async (req, res) => {
  const p = await db.one(projectSelect + ' WHERE p.id = ?', [req.params.id]);
  if (!p) throw notFound('Project');
  const out = presentProject(p);
  out.activities = await db.query('SELECT id, code, name, activity_type AS type, domain, version, created_at AS createdAt, updated_at AS updatedAt FROM business_activities WHERE project_id = ? ORDER BY code', [p.id]);
  out.scripts = await db.query('SELECT id, code, name, domain, version, created_at AS createdAt, updated_at AS updatedAt FROM business_scripts WHERE project_id = ? ORDER BY code', [p.id]);
  out.workflows = await db.query('SELECT id, code, name, domain, version, created_at AS createdAt, updated_at AS updatedAt FROM business_workflows WHERE project_id = ? ORDER BY code', [p.id]);
  out.packages = (await db.query('SELECT * FROM business_packages WHERE project_code = ? ORDER BY id DESC', [p.code])).map((k) => packages.present(k));
  res.json(out);
}));

// Consistency check of every item of the project and what it refers to (the IDE's error list).
r.get('/projects/:id(\\d+)/check', P('projects.view'), wrap(async (req, res) => {
  const p = await db.one('SELECT id FROM business_projects WHERE id = ?', [req.params.id]);
  if (!p) throw notFound('Project');
  res.json(await require('../resources/consistency').check(p.id));
}));

function projectFields(b) {
  const o = { code: String(b.code || '').trim(), name: String(b.name || '').trim().slice(0, 191), description: b.description ? String(b.description).slice(0, 5000) : null, domain: b.domain || 'common', version: b.version || '1.0.0' };
  if (!packages.CODE_RE.test(o.code)) throw badRequest('Code must start with a letter and contain only letters, digits, _ . -');
  if (!o.name) throw badRequest('Name is required');
  if (packages.DOMAINS.indexOf(o.domain) < 0) throw badRequest('Invalid domain');
  if (!semver.valid(o.version)) throw badRequest('Version must be MAJOR.MINOR.PATCH');
  o.industry = b.industry ? String(b.industry).trim().slice(0, 64) || null : null;
  return o;
}

r.post('/projects', P('projects.manage'), wrap(async (req, res) => {
  const o = projectFields(req.body || {});
  let ins;
  try { ins = await db.query("INSERT INTO business_projects (code, name, description, domain, version, status, created_by, owner, industry) VALUES (?, ?, ?, ?, ?, 'stopped', ?, ?, ?)", [o.code, o.name, o.description, o.domain, o.version, req.user.username, req.user.username, o.industry]); }
  catch (e) { if (e.code === 'ER_DUP_ENTRY') throw conflict('Project ' + o.code + ' already exists'); throw e; }
  await audit.change(req, 'project.create', { resourceType: 'project', resourceId: o.code });
  res.status(201).json(presentProject(await db.one(projectSelect + ' WHERE p.id = ?', [ins.insertId])));
}));

r.put('/projects/:id(\\d+)', P('projects.manage'), wrap(async (req, res) => {
  const p = await db.one('SELECT * FROM business_projects WHERE id = ?', [req.params.id]);
  if (!p) throw notFound('Project');
  const o = projectFields(Object.assign({}, req.body, { code: p.code }));
  if (p.status === 'archived') throw conflict('Project ' + p.code + ' is archived; restore it first');
  await db.query('UPDATE business_projects SET name = ?, description = ?, domain = ?, version = ?, industry = ? WHERE id = ?', [o.name, o.description, o.domain, o.version, o.industry, p.id]);
  await audit.change(req, 'project.update', { resourceType: 'project', resourceId: p.code });
  res.json(presentProject(await db.one(projectSelect + ' WHERE p.id = ?', [p.id])));
}));

r.delete('/projects/:id(\\d+)', P('projects.manage'), wrap(async (req, res) => {
  const p = await db.one(projectSelect + ' WHERE p.id = ?', [req.params.id]);
  if (!p) throw notFound('Project');
  if (p.status === 'deployed') throw conflict('Stop the project before deleting it');
  if (Number(p.activities) + Number(p.scripts) + Number(p.workflows) > 0) throw conflict('Project still contains resources; delete them or uninstall its package first');
  await db.query('DELETE FROM business_projects WHERE id = ?', [p.id]);
  await audit.change(req, 'project.delete', { resourceType: 'project', resourceId: p.code });
  res.json({ ok: true });
}));

// Lifecycle (packages/lifecycle.js): duplicate, archive / restore, owner.
r.post('/projects/:id(\\d+)/duplicate', P('projects.manage'), wrap(async (req, res) => {
  const out = await require('../packages/lifecycle').duplicate(req.params.id, req.body || {}, req.user.username);
  await audit.change(req, 'project.duplicate', { resourceType: 'project', resourceId: out.code, details: { from: Number(req.params.id), copied: out.copied } });
  res.status(201).json(Object.assign({ project: presentProject(await db.one(projectSelect + ' WHERE p.id = ?', [out.id])) }, out));
}));
r.post('/projects/:id(\\d+)/:action(archive|restore)', P('projects.manage'), wrap(async (req, res) => {
  const code = await require('../packages/lifecycle').archive(req.params.id, req.params.action === 'archive', req.user.username);
  await audit.change(req, 'project.' + req.params.action, { resourceType: 'project', resourceId: code });
  res.json(presentProject(await db.one(projectSelect + ' WHERE p.id = ?', [req.params.id])));
}));
r.put('/projects/:id(\\d+)/owner', P('projects.manage'), wrap(async (req, res) => {
  const o = await require('../packages/lifecycle').setOwner(req.params.id, (req.body || {}).owner);
  await audit.change(req, 'project.owner', { resourceType: 'project', resourceId: o.code, details: { from: o.from, to: o.to } });
  res.json(presentProject(await db.one(projectSelect + ' WHERE p.id = ?', [req.params.id])));
}));

// Deploy validates every workflow and script of the project, then allows its resources to execute.
r.post('/projects/:id(\\d+)/:action(deploy|stop)', P('projects.manage'), wrap(async (req, res) => {
  const p = await db.one('SELECT * FROM business_projects WHERE id = ?', [req.params.id]);
  if (!p) throw notFound('Project');
  if (req.params.action === 'deploy') {
    if (p.status === 'archived') throw conflict('Project ' + p.code + ' is archived; restore it before deploying');
    const errors = [];
    (await db.query('SELECT code, definition FROM business_workflows WHERE project_id = ?', [p.id])).forEach((w) => workflowEngine.validate(w.definition).forEach((e) => errors.push(w.code + ': ' + e)));
    (await db.query('SELECT code, source FROM business_scripts WHERE project_id = ?', [p.id])).forEach((s) => { const v = scriptRunner.validate(s.source); if (!v.ok) errors.push(s.code + ': ' + v.error); });
    if (errors.length) throw badRequest('Project validation failed', errors);
    await db.query("UPDATE business_projects SET status = 'deployed', deployed_at = UTC_TIMESTAMP(3) WHERE id = ?", [p.id]);
  } else {
    await db.query("UPDATE business_projects SET status = 'stopped' WHERE id = ?", [p.id]);
  }
  await audit.record(req, 'project.' + req.params.action, { resourceType: 'project', resourceId: p.code });
  res.json(presentProject(await db.one(projectSelect + ' WHERE p.id = ?', [p.id])));
}));

// ---- packages ----
r.get('/packages', P('packages.view'), wrap(async (req, res) => {
  const where = req.query.status ? ' WHERE status IN (?)' : '';
  const rows = await db.query('SELECT * FROM business_packages' + where + ' ORDER BY name, id DESC', req.query.status ? [String(req.query.status).split(',')] : []);
  res.json({ items: rows.map((k) => packages.present(k, true)) });
}));

r.get('/packages/:id(\\d+)', P('packages.view'), wrap(async (req, res) => {
  const k = await db.one('SELECT * FROM business_packages WHERE id = ?', [req.params.id]);
  if (!k) throw notFound('Package');
  const out = packages.present(k, true);
  out.history = await db.query('SELECT action, from_version AS fromVersion, to_version AS toVersion, username, created_at AS createdAt FROM package_history WHERE package_id = ? ORDER BY id DESC', [k.id]);
  out.versions = (await db.query('SELECT * FROM business_packages WHERE name = ? ORDER BY id DESC', [k.name])).map((x) => packages.present(x));
  res.json(out);
}));

// ---- modules: the local module store, install plans and extensions ----
r.get('/packages/store', P('packages.view'), wrap(async (req, res) => {
  res.json(await modules.scanStore());
}));

r.post('/packages/store/import', P('packages.manage'), wrap(async (req, res) => {
  const pkg = await modules.importFromStore(String((req.body || {}).file || ''), req.user);
  await audit.change(req, 'package.import', { resourceType: 'package', resourceId: pkg.name + '@' + pkg.version, details: { from: 'module store', checksum: pkg.checksum, alreadyRegistered: !!pkg.alreadyRegistered } });
  res.status(pkg.alreadyRegistered ? 200 : 201).json(pkg);
}));

r.get('/packages/:id(\\d+)/plan', P('packages.view'), wrap(async (req, res) => {
  res.json(await modules.plan(Number(req.params.id)));
}));

// Installs the package and, first, the packages it needs (registered ones, or files of the module store).
r.post('/packages/:id(\\d+)/install-all', P('packages.deploy'), wrap(async (req, res) => {
  const p = await modules.plan(Number(req.params.id));
  if (p.steps.some((s) => s.file) && !auth.can(req.user, 'packages.manage')) throw new (require('../core/errors').HttpError)(403, 'Taking packages from the module store needs packages.manage');
  let out;
  try { out = await modules.installWithDependencies(Number(req.params.id), req.user); }
  catch (e) { await audit.change(req, 'package.install', { resourceType: 'package', resourceId: req.params.id, outcome: 'failure', details: { error: e.message, details: e.details } }); throw e; }
  for (const d of out.installed) await audit.change(req, 'package.install', { resourceType: 'package', resourceId: d.name + '@' + d.version, details: { action: d.action, withDependencies: true } });
  res.json(out);
}));

// Every installed extension: which package changes which resource, and how many steps it has.
r.get('/packages/extensions', P('packages.view'), wrap(async (req, res) => {
  const rows = await db.query('SELECT e.kind, e.code, e.package_name, e.description, e.ops, r.name AS resource_name, k.name AS owner FROM business_resource_extensions e LEFT JOIN business_resources r ON r.kind = e.kind AND r.code = e.code LEFT JOIN business_packages k ON k.id = r.package_id ORDER BY e.kind, e.code, e.package_name');
  res.json({ items: rows.map((x) => ({ kind: x.kind, code: x.code, resourceName: x.resource_name, owner: x.owner, packageName: x.package_name, description: x.description || '', ops: db.parse(x.ops, []) })) });
}));

r.get('/packages/history', P('packages.view'), wrap(async (req, res) => {
  const rows = await db.query(`SELECT h.*, k.name FROM package_history h JOIN business_packages k ON k.id = h.package_id ORDER BY h.id DESC LIMIT 200`);
  res.json({ items: rows.map((h) => ({ id: h.id, name: h.name, action: h.action, fromVersion: h.from_version, toVersion: h.to_version, username: h.username, createdAt: h.created_at })) });
}));

// Package signatures: this installation's publisher key (to give to other installations) and the publishers trusted here.
r.get('/packages/publishers', P('packages.view'), wrap(async (req, res) => {
  const signing = require('../packages/signing');
  res.json({ own: signing.own(), trusted: await signing.publishers(), requireTrusted: !!(require('../core/config').get().packages || {}).requireTrusted });
}));
r.post('/packages/publishers', P('packages.manage'), wrap(async (req, res) => {
  const t = await require('../packages/signing').trust(req.body || {}, req.user.username);
  await audit.change(req, 'package.publisher.trust', { resourceType: 'publisher', resourceId: t.keyId, details: { name: t.name } });
  res.status(201).json(t);
}));
r.delete('/packages/publishers/:keyId', P('packages.manage'), wrap(async (req, res) => {
  await require('../packages/signing').untrust(req.params.keyId);
  await audit.change(req, 'package.publisher.untrust', { resourceType: 'publisher', resourceId: req.params.keyId });
  res.json({ deleted: true });
}));

r.post('/packages/build', P('packages.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  if (!b.projectId) throw badRequest('projectId is required');
  const deps = b.dependencies && typeof b.dependencies === 'object' ? b.dependencies : {};
  const setup = b.setup && typeof b.setup === 'object' && Object.keys(b.setup).length ? b.setup : undefined;
  const extensions = Array.isArray(b.extensions) && b.extensions.length ? b.extensions : undefined;
  const pkg = await packages.build(Number(b.projectId), { name: b.name, version: b.version, description: b.description, dependencies: deps, setup, extensions,
    category: b.category, summary: b.summary, author: b.author, icon: b.icon }, req.user);
  await audit.change(req, 'package.build', { resourceType: 'package', resourceId: pkg.name + '@' + pkg.version });
  res.status(201).json(pkg);
}));

r.post('/packages/import', P('packages.manage'), wrap(async (req, res) => {
  const text = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
  const pkg = await packages.importFile(text, req.user);
  await audit.change(req, 'package.import', { resourceType: 'package', resourceId: pkg.name + '@' + pkg.version, details: { checksum: pkg.checksum, alreadyRegistered: !!pkg.alreadyRegistered } });
  res.status(pkg.alreadyRegistered ? 200 : 201).json(pkg);
}));

r.get('/packages/:id(\\d+)/export', P('packages.view'), wrap(async (req, res) => {
  const out = await packages.exportDoc(req.params.id);
  await audit.record(req, 'package.export', { resourceType: 'package', resourceId: out.fileName });
  res.setHeader('Content-Disposition', 'attachment; filename="' + out.fileName + '"');
  res.type('application/json').send(JSON.stringify(out.doc, null, 2));
}));

r.post('/packages/:id(\\d+)/:action(install|uninstall)', P('packages.deploy'), wrap(async (req, res) => {
  const a = req.params.action;
  let out;
  try { out = a === 'install' ? await packages.install(Number(req.params.id), req.user) : await packages.uninstall(Number(req.params.id), req.user); }
  catch (e) { await audit.change(req, 'package.' + a, { resourceType: 'package', resourceId: req.params.id, outcome: 'failure', details: { error: e.message, details: e.details } }); throw e; }
  await audit.change(req, 'package.' + a, { resourceType: 'package', resourceId: out.name + '@' + out.version });
  res.json(out);
}));

r.post('/packages/rollback', P('packages.deploy'), wrap(async (req, res) => {
  const name = String((req.body || {}).name || '');
  if (!name) throw badRequest('Package name is required');
  const out = await packages.rollback(name, req.user);
  await audit.change(req, 'package.rollback', { resourceType: 'package', resourceId: out.name + '@' + out.version });
  res.json(out);
}));

r.delete('/packages/:id(\\d+)', P('packages.manage'), wrap(async (req, res) => {
  const out = await packages.remove(Number(req.params.id));
  await audit.change(req, 'package.delete', { resourceType: 'package', resourceId: req.params.id });
  res.json(out);
}));

module.exports = r;
