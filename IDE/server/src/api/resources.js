'use strict';
// Business resources designed in the IDE (forms, pages, reports, data models, API definitions, maps,
// spreadsheets, dashboards, I/O configurations) with version history; data models applied to BizDB;
// business data in the app_ tables; and the application API (/api/app/<project>/...) that runs the
// Business Activity bound to an endpoint of an API definition.
const express = require('express');
const db = require('../core/db');
const auth = require('../security/auth');
const audit = require('../security/audit');
const ecu = require('../ecu/ecu');
const datamodel = require('../resources/datamodel');
const appdata = require('../resources/appdata');
const apps = require('../resources/apps');
const decisions = require('../resources/decisions');
const dmn = require('../ecu/dmn');
const plugins = require('../resources/plugins');

// Plugins run code on Eagle Engine: saving one needs the right to write Business Scripts too, and a prefix is one plugin's.
async function checkPlugin(kind, content, code, user) {
  if (kind !== 'plugin') return;
  if (!auth.can(user, 'scripts.manage')) throw new HttpError(403, 'Plugins run code: saving one needs permission scripts.manage');
  const other = content && content.prefix ? await plugins.prefixOwner(content.prefix, code) : null;
  if (other) throw conflict('Prefix ' + content.prefix + ' belongs to plugin ' + other);
}
const { KINDS, validateContent } = require('../resources/kinds');
const { CODE_RE, DOMAINS, checkProject, rebuild, installOrder } = require('../packages/manager');
const { wrap, badRequest, notFound, conflict, HttpError } = require('../core/errors');

const r = express.Router();
const P = auth.requirePerm;

const MAX_CONTENT = 4 * 1024 * 1024;
const APP_WAIT_MS = 120000;

function present(row, withContent) {
  const o = {
    id: row.id, kind: row.kind, code: row.code, name: row.name, description: row.description || '', domain: row.domain,
    projectId: row.project_id, projectCode: row.project_code || null, packageId: row.package_id, version: row.version,
    appliedVersion: row.applied_version, appliedAt: row.applied_at, createdBy: row.created_by, updatedBy: row.updated_by,
    createdAt: row.created_at, updatedAt: row.updated_at
  };
  if (withContent) o.content = db.parse(row.content, {});
  if (row.base_content !== null && row.base_content !== undefined) o.extended = true;
  return o;
}

// One resource for editing: its own content. When packages extend it, also the result they make and who they are.
async function presentForEdit(row) {
  const o = present(row, true);
  if (!o.extended) return o;
  o.content = db.parse(row.base_content, {});
  o.effectiveContent = db.parse(row.content, {});
  o.extensions = (await db.query('SELECT package_name AS packageName, description, ops FROM business_resource_extensions WHERE kind = ? AND code = ? ORDER BY package_name', [row.kind, row.code]))
    .map((e) => ({ packageName: e.packageName, description: e.description || '', steps: db.parse(e.ops, []).length }));
  return o;
}

const SELECT = 'SELECT r.*, p.code AS project_code FROM business_resources r LEFT JOIN business_projects p ON p.id = r.project_id';

async function load(id) {
  const row = await db.one(SELECT + ' WHERE r.id = ?', [id]);
  if (!row) throw notFound('Resource');
  return row;
}

function fields(b, kind, code) {
  const o = {
    name: String(b.name || '').trim().slice(0, 191),
    description: b.description ? String(b.description).slice(0, 5000) : null,
    domain: b.domain || 'common',
    projectId: b.projectId ? Number(b.projectId) : null
  };
  if (!o.name) throw badRequest('Name is required');
  if (DOMAINS.indexOf(o.domain) < 0) throw badRequest('Invalid domain');
  const errors = validateContent(kind, b.content, code);
  if (errors.length) throw badRequest('The ' + kind + ' is not valid', errors);
  o.content = JSON.stringify(b.content);
  if (o.content.length > MAX_CONTENT) throw badRequest('Content is larger than 4 MB');
  return o;
}

// An application definition lends its users the right to read and change the tables of its screens,
// so only a user who holds those rights can save it.
function checkAppRights(kind, content, user) {
  if (kind !== 'app') return;
  const missing = apps.requiredPermissions(content).filter((p) => !auth.can(user, p));
  if (missing.length) throw new HttpError(403, 'This application lets its users read or change data; saving it needs ' + missing.join(' and '));
}

// ---- resources ----
r.get('/resources', P('projects.view'), wrap(async (req, res) => {
  const where = []; const params = [];
  if (req.query.kind) { where.push('r.kind IN (?)'); params.push(String(req.query.kind).split(',')); }
  if (req.query.projectId) { where.push('r.project_id = ?'); params.push(Number(req.query.projectId)); }
  const rows = await db.query(SELECT + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY r.kind, r.code', params);
  res.json({ items: rows.map((x) => present(x, req.query.content === '1')), kinds: KINDS });
}));

r.get('/resources/:id(\\d+)', P('projects.view'), wrap(async (req, res) => {
  res.json(await presentForEdit(await load(req.params.id)));
}));

// Decision tables (kind "decision"): run one on a context, and DMN 1.3 interchange (Camunda / Axelor modelers).
r.post('/decisions/:code/evaluate', P('projects.view'), wrap(async (req, res) => {
  const context = (req.body || {}).context || {};
  if (typeof context !== 'object' || Array.isArray(context)) throw badRequest('context must be an object');
  try { res.json(await decisions.evaluate(req.params.code, context)); }
  catch (e) { if (e.status === 404) throw notFound('Decision table ' + req.params.code); throw badRequest(e.message); }
}));

r.post('/decisions/evaluate', P('projects.view'), (req, res) => {
  const b = req.body || {};
  try { res.json(dmn.evaluate(b.content, b.context || {})); } catch (e) { throw badRequest(e.message); }
});

r.post('/decisions/from-dmn', P('projects.view'), (req, res) => {
  const text = (req.body || {}).xml;
  if (typeof text !== 'string' || !text.trim()) throw badRequest('Send the DMN file as xml');
  let out;
  try { out = dmn.importDmn(text); } catch (e) { throw badRequest('Not a DMN file: ' + e.message); }
  res.json(Object.assign(out, { errors: dmn.validate(out.content) }));
});

r.post('/decisions/to-dmn', P('projects.view'), (req, res) => {
  const b = req.body || {};
  const errors = dmn.validate(b.content);
  if (errors.length) throw badRequest('The decision table has errors', errors);
  res.json({ xml: dmn.exportDmn(b.content, { decisionId: b.code || 'Decision_1', name: b.name || b.code || '' }) });
});

r.get('/resources/:id(\\d+)/dmn', P('projects.view'), wrap(async (req, res) => {
  const row = await load(req.params.id);
  if (row.kind !== 'decision') throw badRequest(row.code + ' is not a decision table');
  res.type('application/xml').set('Content-Disposition', 'attachment; filename="' + row.code + '.dmn"')
    .send(dmn.exportDmn(db.parse(row.content, {}), { decisionId: row.code, name: row.name || row.code }));
}));

r.post('/resources', P('projects.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const kind = String(b.kind || '');
  if (KINDS.indexOf(kind) < 0) throw badRequest('Kind must be one of ' + KINDS.join(', '));
  const code = String(b.code || '').trim();
  if (!CODE_RE.test(code)) throw badRequest('Code must start with a letter and contain only letters, digits, _ . -');
  const o = fields(b, kind, b.code);
  checkAppRights(kind, b.content, req.user);
  await checkPlugin(kind, b.content, code, req.user);
  await checkProject(o.projectId);
  let id;
  try {
    await db.transaction(async (tx) => {
      const ins = await tx.query('INSERT INTO business_resources (kind, code, name, description, domain, project_id, content, version, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)',
        [kind, code, o.name, o.description, o.domain, o.projectId, o.content, req.user.username, req.user.username]);
      id = ins.insertId;
      await tx.query('INSERT INTO business_resource_versions (resource_id, version, content, changed_by) VALUES (?, 1, ?, ?)', [id, o.content, req.user.username]);
    });
  } catch (e) { if (e.code === 'ER_DUP_ENTRY') throw conflict('A ' + kind + ' with code ' + code + ' already exists'); throw e; }
  await audit.change(req, 'resource.create', { resourceType: kind, resourceId: code });
  if (kind === 'plugin') await plugins.reload();
  res.status(201).json(present(await load(id), true));
}));

r.put('/resources/:id(\\d+)', P('projects.manage'), wrap(async (req, res) => {
  const row = await load(req.params.id);
  const b = req.body || {};
  if (b.baseVersion !== undefined && Number(b.baseVersion) !== row.version) throw conflict(row.code + ' was changed by ' + (row.updated_by || 'someone else') + ' (version ' + row.version + '); reload it before saving');
  // A resource that packages extend is edited as its own content; the extensions are applied again on save.
  const extended = row.base_content !== null && row.base_content !== undefined;
  const own = extended ? row.base_content : row.content;
  const o = fields(Object.assign({ name: row.name, description: row.description, domain: row.domain, projectId: row.project_id, content: db.parse(own, {}) }, b), row.kind, row.code);
  checkAppRights(row.kind, b.content !== undefined ? b.content : db.parse(own, {}), req.user);
  await checkPlugin(row.kind, b.content !== undefined ? b.content : db.parse(own, {}), row.code, req.user);
  await checkProject(o.projectId);
  const changed = o.content !== own;
  await db.transaction(async (tx) => {
    await tx.query('UPDATE business_resources SET name = ?, description = ?, domain = ?, project_id = ?, ' + (extended ? 'base_content' : 'content') + ' = ?, version = version + ?, updated_by = ? WHERE id = ?',
      [o.name, o.description, o.domain, o.projectId, o.content, changed ? 1 : 0, req.user.username, row.id]);
    if (changed) await tx.query('INSERT INTO business_resource_versions (resource_id, version, content, changed_by) VALUES (?, ?, ?, ?)', [row.id, row.version + 1, o.content, req.user.username]);
    if (changed && extended) await rebuild(tx, row.kind, row.code, { order: await installOrder(tx, null), username: req.user.username, check: (kind, content) => checkAppRights(kind, content, req.user) });
  });
  await audit.change(req, 'resource.update', { resourceType: row.kind, resourceId: row.code, details: { version: row.version + (changed ? 1 : 0) } });
  if (row.kind === 'plugin') await plugins.reload();
  res.json(await presentForEdit(await load(row.id)));
}));

r.delete('/resources/:id(\\d+)', P('projects.manage'), wrap(async (req, res) => {
  const row = await load(req.params.id);
  if (row.package_id) throw conflict(row.code + ' belongs to an installed package; uninstall the package instead');
  await db.query('DELETE FROM business_resources WHERE id = ?', [row.id]);
  await audit.change(req, 'resource.delete', { resourceType: row.kind, resourceId: row.code });
  if (row.kind === 'plugin') await plugins.reload();
  res.json({ ok: true, note: row.kind === 'datamodel' && row.applied_version ? 'Tables created from this data model are kept in BizDB' : undefined });
}));

// Data retention of business tables: the policies, and a run now (otherwise every night at 03:30).
r.get('/data/retention', P('database.view'), wrap(async (req, res) => { res.json({ items: await require('../resources/retention').policies() }); }));
r.post('/data/retention/run', P('database.manage'), wrap(async (req, res) => {
  const out = await require('../resources/retention').run({ table: (req.body || {}).table || undefined });
  await audit.change(req, 'data.retention.run', { resourceType: 'table', resourceId: (req.body || {}).table || '*', details: { deleted: out.deleted, kept: out.kept } });
  res.json(out);
}));

// Every apply of a data model, newest first (DB-001.5 migration history).
r.get('/resources/:id(\\d+)/migrations', P('database.view'), wrap(async (req, res) => {
  const rows = await db.query('SELECT * FROM datamodel_migrations WHERE resource_id = ? ORDER BY id DESC LIMIT 200', [req.params.id]);
  res.json({ items: rows.map((m) => ({ id: m.id, version: m.version, status: m.status, statements: db.parse(m.statements, []), changes: db.parse(m.changes, []), warnings: db.parse(m.warnings, []),
    error: m.error, backup: m.backup_file, username: m.username, durationMs: m.duration_ms, at: m.created_at })) });
}));

r.get('/resources/:id(\\d+)/versions', P('projects.view'), wrap(async (req, res) => {
  await load(req.params.id);
  const rows = await db.query('SELECT version, changed_by AS changedBy, created_at AS createdAt, LENGTH(content) AS size FROM business_resource_versions WHERE resource_id = ? ORDER BY version DESC', [req.params.id]);
  res.json({ items: rows });
}));

r.get('/resources/:id(\\d+)/versions/:v(\\d+)', P('projects.view'), wrap(async (req, res) => {
  const v = await db.one('SELECT * FROM business_resource_versions WHERE resource_id = ? AND version = ?', [req.params.id, req.params.v]);
  if (!v) throw notFound('Version');
  res.json({ version: v.version, changedBy: v.changed_by, createdAt: v.created_at, content: db.parse(v.content, {}) });
}));

// ---- data models ----
r.post('/datamodels/sql', P('projects.view'), wrap(async (req, res) => {
  res.json(datamodel.ddl((req.body || {}).content));
}));

r.post('/datamodels/plan', P('database.view'), wrap(async (req, res) => {
  res.json(await datamodel.plan((req.body || {}).content));
}));

// Applies the saved version of a data model: creates tables, columns, indexes, relations and views, renames what the
// model marks as renamed and changes columns where no value is lost (see resources/datamodel.js). When existing rows
// are rewritten, a "pre-migration" backup of BizDB is taken first; if it fails, nothing is changed.
r.post('/resources/:id(\\d+)/apply', P('database.manage'), wrap(async (req, res) => {
  const row = await load(req.params.id);
  if (row.kind !== 'datamodel') throw badRequest('Only data models can be applied');
  const t0 = Date.now();
  const out = await datamodel.apply(db.parse(row.content, {}), { model: row.code, owner: req.user.id, backup: () => require('../core/backup').create('pre-migration', req.user.username) });
  if (out.errors.length) throw badRequest('The data model is not valid', out.errors);
  if (!out.failed && (out.semantics || []).some((x) => x.semantic === 'encrypted')) {
    out.encrypted = await require('../security/keyring').reencrypt({ tables: out.semantics.filter((x) => x.semantic === 'encrypted').map((x) => x.table) });
  }
  // Migration history (DB-001.5): what ran, the backup taken first and the outcome.
  await db.query('INSERT INTO datamodel_migrations (resource_id, model_code, version, status, statements, changes, warnings, error, backup_file, username, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [row.id, row.code, row.version, out.failed ? 'failed' : out.applied || (out.rules && out.rules.length) || out.semanticsChanged ? 'applied' : 'unchanged',
      JSON.stringify((out.statements || []).slice(0, out.failed ? out.applied + 1 : undefined)), JSON.stringify(out.changes || []), JSON.stringify(out.warnings || []),
      out.failed ? out.failed.error : null, out.backup ? out.backup.file_name : null, req.user.username, Date.now() - t0]).catch(() => {});
  if (!out.failed) await db.query('UPDATE business_resources SET applied_version = ?, applied_at = UTC_TIMESTAMP(3) WHERE id = ?', [row.version, row.id]);
  await audit.change(req, 'datamodel.apply', { resourceType: 'datamodel', resourceId: row.code, outcome: out.failed ? 'failure' : 'success',
    details: { version: row.version, applied: out.applied, changes: out.changes, backup: out.backup ? out.backup.file_name : undefined, failed: out.failed } });
  if (out.failed) throw new HttpError(409, 'Applying stopped at a statement that BizDB rejected: ' + out.failed.error, out);
  res.json(Object.assign(out, { version: row.version }));
}));

// ---- business data ----
r.get('/data/tables', P('database.view'), wrap(async (req, res) => { res.json({ items: await appdata.tables() }); }));
r.get('/data/tables/:name', P('database.view'), wrap(async (req, res) => { res.json(await appdata.describe(req.params.name)); }));

r.get('/data/tables/:name/rows', P('database.view'), wrap(async (req, res) => {
  let filters = [];
  if (req.query.filters) { try { filters = JSON.parse(req.query.filters); } catch (e) { throw badRequest('filters must be JSON'); } }
  res.json(await appdata.rows(req.params.name, { rowUser: req.user.username, filters, orderBy: req.query.orderBy, desc: req.query.desc === '1', limit: req.query.limit, offset: req.query.offset }));
}));

r.post('/data/tables/:name/rows', P('database.manage'), wrap(async (req, res) => {
  const out = await appdata.insert(req.params.name, (req.body || {}).values || {}, { actor: req.user.username, rowUser: req.user.username });
  await audit.change(req, 'data.insert', { resourceType: 'table', resourceId: req.params.name, details: out.key });
  res.status(201).json(out);
}));

// Amend a cancelled document: a new draft copy with its lines (see appdata.amend).
r.post('/data/tables/:name/amend', P('database.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const out = await appdata.amend(req.params.name, b.key, { actor: req.user.username, rowUser: req.user.username, can: (p) => auth.can(req.user, p) });
  await audit.change(req, 'data.amend', { resourceType: 'table', resourceId: req.params.name, details: out });
  res.status(201).json(out);
}));

// A document and its lines in one transaction (see appdata.saveDocument).
r.post('/data/tables/:name/document', P('database.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const out = await appdata.saveDocument(req.params.name, b.key || null, b.values || {}, b.lines || {}, { actor: req.user.username, rowUser: req.user.username });
  await audit.change(req, 'data.document', { resourceType: 'table', resourceId: req.params.name, details: out.key });
  res.status(b.key ? 200 : 201).json(out);
}));

r.put('/data/tables/:name/rows', P('database.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const out = await appdata.update(req.params.name, b.key, b.values || {}, { actor: req.user.username, rowUser: req.user.username });
  await audit.change(req, 'data.update', { resourceType: 'table', resourceId: req.params.name, details: b.key });
  res.json(out);
}));

r.delete('/data/tables/:name/rows', P('database.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const out = await appdata.remove(req.params.name, b.key, { actor: req.user.username, rowUser: req.user.username });
  await audit.change(req, 'data.delete', { resourceType: 'table', resourceId: req.params.name, details: b.key });
  res.json(out);
}));

r.post('/data/tables/:name/transition', P('database.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  if (!b.transition) throw badRequest('transition is required');
  const out = await appdata.transition(req.params.name, b.key, String(b.transition), { actor: req.user.username, rowUser: req.user.username, can: (p) => auth.can(req.user, p), note: b.note });
  await audit.change(req, 'data.transition', { resourceType: 'table', resourceId: req.params.name, details: { key: out.key, transition: out.transition, from: out.from, to: out.to } });
  res.json(out);
}));

r.get('/data/tables/:name/history', P('database.view'), wrap(async (req, res) => {
  let key = req.query.key;
  if (typeof key === 'string' && key.charAt(0) === '{') { try { key = JSON.parse(key); } catch (e) { throw badRequest('key must be a value or a JSON object'); } }
  if (key === undefined || key === '') throw badRequest('key is required');
  res.json({ items: await appdata.history(req.params.name, key) });
}));

// What the data models' rules did after changes were saved (events, activities, messages).
r.get('/data/rule-runs', P('database.view'), wrap(async (req, res) => {
  const where = []; const args = [];
  if (req.query.table) { where.push('table_name = ?'); args.push(appdata.PREFIX + String(req.query.table)); }
  if (req.query.status) { where.push('status = ?'); args.push(String(req.query.status)); }
  const limit = Math.max(1, Math.min(Number(req.query.limit) || 100, 1000));
  const rows = await db.query('SELECT id, table_name, rule_name, action, row_key, status, detail, created_at FROM datamodel_rule_runs' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY id DESC LIMIT ' + limit, args);
  res.json({ items: rows.map((x) => ({ id: x.id, table: x.table_name.slice(appdata.PREFIX.length), rule: x.rule_name, action: x.action, key: db.parse(x.row_key, x.row_key), status: x.status, detail: x.detail, at: x.created_at })) });
}));

r.post('/data/query', P('database.view'), wrap(async (req, res) => { res.json(await appdata.query(req.body || {}, { rowUser: req.user.username })); }));

// ---- application API ----
function match(pattern, path) {
  const a = pattern.split('/').filter(Boolean); const b = path.split('/').filter(Boolean);
  if (a.length !== b.length) return null;
  const params = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i][0] === ':') params[a[i].slice(1)] = decodeURIComponent(b[i]);
    else if (a[i] !== b[i]) return null;
  }
  return params;
}

async function waitFor(id, ms) {
  const until = Date.now() + ms;
  for (;;) {
    const e = await ecu.get(id);
    if (ecu.TERMINAL.indexOf(e.status) >= 0 || Date.now() > until) return e;
    await new Promise((f) => setTimeout(f, 100));
  }
}

// Endpoints published by the API definitions of a project: METHOD /api/app/<project>/<path>.
// The caller's own permissions apply: the ECU checks executions.run and the activity's required permission.
r.all('/app/:project/*', wrap(async (req, res) => {
  const path = '/' + (req.params[0] || '');
  const apis = await db.query("SELECT r.code, r.content FROM business_resources r JOIN business_projects p ON p.id = r.project_id WHERE r.kind = 'api' AND p.code = ?", [req.params.project]);
  let hit = null;
  for (const a of apis) {
    for (const e of db.parse(a.content, {}).endpoints || []) {
      if (e.method !== req.method || e.enabled === false) continue;
      const params = match(e.path, path);
      if (params) { hit = { api: a.code, endpoint: e, params }; break; }
    }
    if (hit) break;
  }
  if (!hit) throw notFound('Endpoint ' + req.method + ' ' + path + ' of project ' + req.params.project);
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const input = Object.assign({}, req.query, body, hit.params);
  const exec = await ecu.submit({ type: 'activity', target: hit.endpoint.activity, input, triggerType: 'api', correlationId: req.get('X-Correlation-Id') || null }, req.user);
  const done = await waitFor(exec.id, APP_WAIT_MS);
  res.setHeader('X-Execution-Id', String(done.id));
  if (done.status === 'completed') return res.json(done.output === null || done.output === undefined ? {} : done.output);
  if (ecu.TERMINAL.indexOf(done.status) < 0) return res.status(202).json({ executionId: done.id, status: done.status });
  res.status(done.status === 'cancelled' ? 409 : 422).json({ error: done.error || ('Execution ' + done.status), executionId: done.id });
}));

module.exports = r;
