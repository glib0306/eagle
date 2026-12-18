'use strict';
// Business resource catalogue: activities, scripts, workflows and event definitions.
// Resources installed from a package are read-only here; change them by upgrading the package.
const express = require('express');
const db = require('../core/db');
const argsLib = require('../ecu/args');
const handlers = require('../ecu/handlers');
const scriptRunner = require('../ecu/script-runner');
const workflowEngine = require('../ecu/workflow-engine');
const bpmn = require('../ecu/bpmn');
const grantsLib = require('../ecu/grants');
const auth = require('../security/auth');
const audit = require('../security/audit');
const { wrap, badRequest, notFound, conflict } = require('../core/errors');

const r = express.Router();
const P = auth.requirePerm;
const { CODE_RE, DOMAINS, checkProject } = require('../packages/manager');

function common(b) {
  const o = {
    code: String(b.code || '').trim(),
    name: String(b.name || '').trim().slice(0, 191),
    description: b.description ? String(b.description).slice(0, 5000) : null,
    domain: b.domain || 'common',
    project_id: b.projectId ? Number(b.projectId) : null,
    timeout_ms: b.timeoutMs ? Number(b.timeoutMs) : null
  };
  if (!CODE_RE.test(o.code)) throw badRequest('Code must start with a letter and contain only letters, digits, _ . -');
  if (!o.name) throw badRequest('Name is required');
  if (DOMAINS.indexOf(o.domain) < 0) throw badRequest('Domain must be one of ' + DOMAINS.join(', '));
  if (o.timeout_ms !== null && (!Number.isInteger(o.timeout_ms) || o.timeout_ms < 100 || o.timeout_ms > 86400000)) throw badRequest('Timeout must be 100 ms to 24 h');
  return o;
}

async function ensureEditable(table, id) {
  const row = await db.one('SELECT t.*, p.name AS package_name FROM ' + table + ' t LEFT JOIN business_packages p ON p.id = t.package_id WHERE t.id = ?', [id]);
  if (!row) throw notFound('Resource');
  if (row.package_id) throw conflict('This resource belongs to package ' + (row.package_name || row.package_id) + '; upgrade the package to change it');
  return row;
}

const projectJoin = ' LEFT JOIN business_projects p ON p.id = t.project_id LEFT JOIN business_packages k ON k.id = t.package_id ';
const projectCols = ', p.code AS project_code, p.status AS project_status, k.name AS package_name, k.version AS package_version ';

function base(t) {
  return { id: t.id, code: t.code, name: t.name, description: t.description, domain: t.domain, version: t.version, timeoutMs: t.timeout_ms,
    projectId: t.project_id, projectCode: t.project_code, projectStatus: t.project_status, packageName: t.package_name || null, packageVersion: t.package_version || null,
    createdBy: t.created_by, createdAt: t.created_at, updatedAt: t.updated_at };
}

// ---- version history ----
// Keeps the saved form of an activity, script or workflow for every version (see catalog_versions).
const VERSIONED = { activities: 'activity', scripts: 'script', workflows: 'workflow' };
const KEEP = ['name', 'description', 'domain', 'module', 'timeoutMs', 'type', 'handler', 'scriptCode', 'workflowCode', 'inputArgs', 'outputArgs', 'config', 'requiredPermission', 'grants', 'lockConfig', 'enabled', 'language', 'source', 'definition'];
async function snapshot(kind, o, req) {
  const content = {};
  KEEP.forEach((k) => { if (o[k] !== undefined) content[k] = o[k]; });
  await db.query('INSERT IGNORE INTO catalog_versions (kind, item_id, code, version, content, changed_by) VALUES (?, ?, ?, ?, ?, ?)',
    [kind, o.id, o.code, o.version, JSON.stringify(content), req.user.username]);
  return o;
}

r.get('/:kind(activities|scripts|workflows)/:id(\\d+)/versions', (req, res, next) => P(req.params.kind + '.view')(req, res, next), wrap(async (req, res) => {
  const rows = await db.query('SELECT version, changed_by AS changedBy, created_at AS createdAt, LENGTH(content) AS size FROM catalog_versions WHERE kind = ? AND item_id = ? ORDER BY version DESC', [VERSIONED[req.params.kind], req.params.id]);
  res.json({ items: rows });
}));

r.get('/:kind(activities|scripts|workflows)/:id(\\d+)/versions/:v(\\d+)', (req, res, next) => P(req.params.kind + '.view')(req, res, next), wrap(async (req, res) => {
  const v = await db.one('SELECT * FROM catalog_versions WHERE kind = ? AND item_id = ? AND version = ?', [VERSIONED[req.params.kind], req.params.id, req.params.v]);
  if (!v) throw notFound('Version');
  res.json({ version: v.version, changedBy: v.changed_by, createdAt: v.created_at, content: db.parse(v.content, {}) });
}));

// ---- handlers ----
r.get('/handlers', P('activities.view'), (req, res) => res.json({ items: handlers.list() }));

// ---- activities ----
function presentActivity(t) {
  return Object.assign(base(t), { type: t.activity_type, handler: t.handler, scriptId: t.script_id, scriptCode: t.script_code || null, workflowId: t.workflow_id, workflowCode: t.workflow_code || null,
    inputArgs: db.parse(t.input_args, []), outputArgs: db.parse(t.output_args, []), config: db.parse(t.config, {}), requiredPermission: t.required_permission, enabled: !!t.is_enabled,
    module: t.module || null, grants: db.parse(t.grants, []), lockConfig: !!t.lock_config || !!db.parse(t.grants, []).length });
}
const activitySelect = 'SELECT t.*, s.code AS script_code, w.code AS workflow_code' + projectCols + 'FROM business_activities t' + projectJoin +
  ' LEFT JOIN business_scripts s ON s.id = t.script_id LEFT JOIN business_workflows w ON w.id = t.workflow_id';

r.get('/activities', P('activities.view'), wrap(async (req, res) => {
  const where = []; const args = [];
  if (req.query.domain) { where.push('t.domain = ?'); args.push(req.query.domain); }
  if (req.query.projectId) { where.push('t.project_id = ?'); args.push(Number(req.query.projectId)); }
  if (req.query.q) { where.push('(t.code LIKE ? OR t.name LIKE ?)'); args.push('%' + req.query.q + '%', '%' + req.query.q + '%'); }
  const rows = await db.query(activitySelect + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY t.domain, t.code', args);
  res.json({ items: rows.map(presentActivity) });
}));

r.get('/activities/:id(\\d+)', P('activities.view'), wrap(async (req, res) => {
  const t = await db.one(activitySelect + ' WHERE t.id = ?', [req.params.id]);
  if (!t) throw notFound('Activity');
  res.json(presentActivity(t));
}));

async function activityFields(b, user) {
  const o = common(b);
  await checkProject(o.project_id);
  o.module = b.module ? String(b.module).trim().slice(0, 64) || null : null;
  if (o.module && !/^[A-Za-z][\w .&-]*$/.test(o.module)) throw badRequest('Module must start with a letter (letters, digits, spaces, _ . & -)');
  o.activity_type = b.type;
  if (['simple', 'scripting', 'process'].indexOf(o.activity_type) < 0) throw badRequest('Type must be simple, scripting or process');
  o.handler = null; o.script_id = null; o.workflow_id = null;
  if (o.activity_type === 'simple') {
    if (!handlers.get(b.handler)) throw badRequest('Unknown handler ' + b.handler);
    o.handler = b.handler;
  } else if (o.activity_type === 'scripting') {
    const s = await db.one('SELECT id FROM business_scripts WHERE code = ? OR id = ?', [String(b.script || ''), Number(b.script) || 0]);
    if (!s) throw badRequest('Script ' + b.script + ' not found');
    o.script_id = s.id;
  } else {
    const w = await db.one('SELECT id FROM business_workflows WHERE code = ? OR id = ?', [String(b.workflow || ''), Number(b.workflow) || 0]);
    if (!w) throw badRequest('Workflow ' + b.workflow + ' not found');
    o.workflow_id = w.id;
  }
  try { o.input_args = JSON.stringify(argsLib.normalizeDefs(b.inputArgs || [])); o.output_args = JSON.stringify(argsLib.normalizeDefs(b.outputArgs || [])); }
  catch (e) { throw badRequest(e.message); }
  o.config = JSON.stringify(b.config && typeof b.config === 'object' ? b.config : {});
  o.required_permission = b.requiredPermission || null;
  if (o.required_permission && !(await db.one('SELECT code FROM permissions WHERE code = ?', [o.required_permission]))) throw badRequest('Unknown permission ' + o.required_permission);
  o.is_enabled = b.enabled === false ? 0 : 1;
  // Grants lend permissions to the activity's work; only a user who holds a permission can lend it.
  const g = grantsLib.parse(b.grants);
  if (g.errors.length) throw badRequest(g.errors.join('; '));
  const missing = g.grants.filter((x) => !auth.can(user, x.perm)).map((x) => x.perm);
  if (missing.length) throw Object.assign(badRequest('You cannot grant permissions you do not have: ' + missing.join(', ')), { status: 403 });
  o.grants = g.grants.length ? JSON.stringify(grantsLib.toStrings(g.grants)) : null;
  o.lock_config = b.lockConfig || g.grants.length ? 1 : 0;
  return o;
}

r.post('/activities', P('activities.manage'), wrap(async (req, res) => {
  const o = await activityFields(req.body || {}, req.user);
  o.created_by = req.user.username;
  const cols = Object.keys(o);
  let ins;
  try { ins = await db.query('INSERT INTO business_activities (' + cols.join(',') + ') VALUES (' + cols.map(() => '?').join(',') + ')', cols.map((c) => o[c])); }
  catch (e) { if (e.code === 'ER_DUP_ENTRY') throw conflict('Activity code ' + o.code + ' already exists'); throw e; }
  await audit.change(req, 'activity.create', { resourceType: 'activity', resourceId: o.code });
  res.status(201).json(await snapshot('activity', presentActivity(await db.one(activitySelect + ' WHERE t.id = ?', [ins.insertId])), req));
}));

r.put('/activities/:id(\\d+)', P('activities.manage'), wrap(async (req, res) => {
  const ex = await ensureEditable('business_activities', req.params.id);
  const o = await activityFields(Object.assign({}, req.body, { code: ex.code }), req.user);
  const cols = Object.keys(o).filter((c) => c !== 'code');
  await db.query('UPDATE business_activities SET ' + cols.map((c) => c + ' = ?').join(', ') + ', version = version + 1 WHERE id = ?', cols.map((c) => o[c]).concat([ex.id]));
  await audit.change(req, 'activity.update', { resourceType: 'activity', resourceId: ex.code, details: { version: ex.version + 1 } });
  res.json(await snapshot('activity', presentActivity(await db.one(activitySelect + ' WHERE t.id = ?', [ex.id])), req));
}));

async function references(code) {
  const refs = [];
  (await db.query('SELECT name FROM ecu_triggers WHERE target_code = ?', [code])).forEach((t) => refs.push('trigger "' + t.name + '"'));
  (await db.query('SELECT code FROM business_workflows WHERE definition LIKE ?', ['%"ref":"' + code + '"%'])).forEach((w) => refs.push('workflow ' + w.code));
  return refs;
}

r.delete('/activities/:id(\\d+)', P('activities.manage'), wrap(async (req, res) => {
  const ex = await ensureEditable('business_activities', req.params.id);
  const refs = await references(ex.code);
  const active = await db.one("SELECT COUNT(*) AS n FROM executions WHERE exec_type = 'activity' AND target_id = ? AND status IN ('queued','running','paused')", [ex.id]);
  if (Number(active.n)) refs.push(active.n + ' active execution(s)');
  if (refs.length) throw conflict('Activity ' + ex.code + ' is in use', refs);
  await db.query('DELETE FROM business_activities WHERE id = ?', [ex.id]);
  await audit.change(req, 'activity.delete', { resourceType: 'activity', resourceId: ex.code });
  res.json({ ok: true });
}));

// ---- scripts ----
function presentScript(t, full) {
  const o = Object.assign(base(t), { language: t.language, lines: String(t.source || '').split('\n').length });
  if (full) o.source = t.source;
  return o;
}
const scriptSelect = 'SELECT t.*' + projectCols + 'FROM business_scripts t' + projectJoin;

r.get('/scripts', P('scripts.view'), wrap(async (req, res) => {
  const rows = await db.query(scriptSelect + (req.query.domain ? ' WHERE t.domain = ?' : '') + ' ORDER BY t.code', req.query.domain ? [req.query.domain] : []);
  res.json({ items: rows.map((x) => presentScript(x, false)) });
}));

r.get('/scripts/:id(\\d+)', P('scripts.view'), wrap(async (req, res) => {
  const t = await db.one(scriptSelect + ' WHERE t.id = ?', [req.params.id]);
  if (!t) throw notFound('Script');
  res.json(presentScript(t, true));
}));

r.post('/scripts/validate', P('scripts.view'), (req, res) => res.json(scriptRunner.validate((req.body || {}).source)));

async function scriptFields(b) {
  const o = common(b);
  await checkProject(o.project_id);
  const v = scriptRunner.validate(b.source);
  if (!v.ok) throw badRequest('Script has errors: ' + v.error, [v.error]);
  o.source = b.source; o.language = 'javascript';
  return o;
}

r.post('/scripts', P('scripts.manage'), wrap(async (req, res) => {
  const o = await scriptFields(req.body || {});
  o.created_by = req.user.username;
  const cols = Object.keys(o);
  let ins;
  try { ins = await db.query('INSERT INTO business_scripts (' + cols.join(',') + ') VALUES (' + cols.map(() => '?').join(',') + ')', cols.map((c) => o[c])); }
  catch (e) { if (e.code === 'ER_DUP_ENTRY') throw conflict('Script code ' + o.code + ' already exists'); throw e; }
  await audit.change(req, 'script.create', { resourceType: 'script', resourceId: o.code });
  res.status(201).json(await snapshot('script', presentScript(await db.one(scriptSelect + ' WHERE t.id = ?', [ins.insertId]), true), req));
}));

r.put('/scripts/:id(\\d+)', P('scripts.manage'), wrap(async (req, res) => {
  const ex = await ensureEditable('business_scripts', req.params.id);
  const o = await scriptFields(Object.assign({}, req.body, { code: ex.code }));
  const cols = Object.keys(o).filter((c) => c !== 'code');
  await db.query('UPDATE business_scripts SET ' + cols.map((c) => c + ' = ?').join(', ') + ', version = version + 1 WHERE id = ?', cols.map((c) => o[c]).concat([ex.id]));
  await audit.change(req, 'script.update', { resourceType: 'script', resourceId: ex.code, details: { version: ex.version + 1 } });
  res.json(await snapshot('script', presentScript(await db.one(scriptSelect + ' WHERE t.id = ?', [ex.id]), true), req));
}));

r.delete('/scripts/:id(\\d+)', P('scripts.manage'), wrap(async (req, res) => {
  const ex = await ensureEditable('business_scripts', req.params.id);
  const refs = await references(ex.code);
  (await db.query('SELECT code FROM business_activities WHERE script_id = ?', [ex.id])).forEach((a) => refs.push('activity ' + a.code));
  if (refs.length) throw conflict('Script ' + ex.code + ' is in use', refs);
  await db.query('DELETE FROM business_scripts WHERE id = ?', [ex.id]);
  await audit.change(req, 'script.delete', { resourceType: 'script', resourceId: ex.code });
  res.json({ ok: true });
}));

// ---- workflows ----
function presentWorkflow(t, full) {
  const o = base(t);
  const d = db.parse(t.definition, { nodes: [], flows: [] });
  o.nodeCount = (d.nodes || []).length;
  if (full) o.definition = d;
  return o;
}
const wfSelect = 'SELECT t.*' + projectCols + 'FROM business_workflows t' + projectJoin;

r.get('/workflows', P('workflows.view'), wrap(async (req, res) => {
  const rows = await db.query(wfSelect + ' ORDER BY t.code');
  res.json({ items: rows.map((x) => presentWorkflow(x, false)) });
}));

r.get('/workflows/:id(\\d+)', P('workflows.view'), wrap(async (req, res) => {
  const t = await db.one(wfSelect + ' WHERE t.id = ?', [req.params.id]);
  if (!t) throw notFound('Workflow');
  res.json(presentWorkflow(t, true));
}));

r.post('/workflows/validate', P('workflows.view'), (req, res) => {
  const errors = workflowEngine.validate((req.body || {}).definition);
  res.json({ ok: !errors.length, errors });
});

// BPMN 2.0 interchange (Camunda / Axelor / bpmn.io modelers): a .bpmn file becomes a definition the designer opens
// (saved as usual), and a workflow is written as .bpmn with its diagram.
r.post('/workflows/from-bpmn', P('workflows.view'), (req, res) => {
  const text = (req.body || {}).xml;
  if (typeof text !== 'string' || !text.trim()) throw badRequest('Send the BPMN file as xml');
  let out;
  try { out = bpmn.importBpmn(text); } catch (e) { throw badRequest('Not a BPMN file: ' + e.message); }
  res.json(Object.assign(out, { errors: workflowEngine.validate(out.definition) }));
});

r.post('/workflows/to-bpmn', P('workflows.view'), (req, res) => {
  const b = req.body || {};
  const errors = workflowEngine.validate(b.definition);
  if (errors.length) throw badRequest('Workflow definition has errors', errors);
  res.json({ xml: bpmn.exportBpmn(b.definition, { processId: b.code || 'Process_1', name: b.name || b.code || '' }) });
});

r.get('/workflows/:id(\\d+)/bpmn', P('workflows.view'), wrap(async (req, res) => {
  const t = await db.one(wfSelect + ' WHERE t.id = ?', [req.params.id]);
  if (!t) throw notFound('Workflow');
  res.type('application/xml').set('Content-Disposition', 'attachment; filename="' + t.code + '.bpmn"')
    .send(bpmn.exportBpmn(db.parse(t.definition, { nodes: [], flows: [] }), { processId: t.code, name: t.name }));
}));

async function wfFields(b) {
  const o = common(b);
  await checkProject(o.project_id);
  const errors = workflowEngine.validate(b.definition);
  if (errors.length) throw badRequest('Workflow definition has errors', errors);
  o.definition = JSON.stringify(b.definition);
  return o;
}

r.post('/workflows', P('workflows.manage'), wrap(async (req, res) => {
  const o = await wfFields(req.body || {});
  o.created_by = req.user.username;
  const cols = Object.keys(o);
  let ins;
  try { ins = await db.query('INSERT INTO business_workflows (' + cols.join(',') + ') VALUES (' + cols.map(() => '?').join(',') + ')', cols.map((c) => o[c])); }
  catch (e) { if (e.code === 'ER_DUP_ENTRY') throw conflict('Workflow code ' + o.code + ' already exists'); throw e; }
  await audit.change(req, 'workflow.create', { resourceType: 'workflow', resourceId: o.code });
  res.status(201).json(await snapshot('workflow', presentWorkflow(await db.one(wfSelect + ' WHERE t.id = ?', [ins.insertId]), true), req));
}));

r.put('/workflows/:id(\\d+)', P('workflows.manage'), wrap(async (req, res) => {
  const ex = await ensureEditable('business_workflows', req.params.id);
  const o = await wfFields(Object.assign({}, req.body, { code: ex.code }));
  const cols = Object.keys(o).filter((c) => c !== 'code');
  await db.query('UPDATE business_workflows SET ' + cols.map((c) => c + ' = ?').join(', ') + ', version = version + 1 WHERE id = ?', cols.map((c) => o[c]).concat([ex.id]));
  await audit.change(req, 'workflow.update', { resourceType: 'workflow', resourceId: ex.code, details: { version: ex.version + 1 } });
  res.json(await snapshot('workflow', presentWorkflow(await db.one(wfSelect + ' WHERE t.id = ?', [ex.id]), true), req));
}));

r.delete('/workflows/:id(\\d+)', P('workflows.manage'), wrap(async (req, res) => {
  const ex = await ensureEditable('business_workflows', req.params.id);
  const refs = await references(ex.code);
  (await db.query('SELECT code FROM business_activities WHERE workflow_id = ?', [ex.id])).forEach((a) => refs.push('activity ' + a.code));
  const active = await db.one("SELECT COUNT(*) AS n FROM executions WHERE exec_type = 'workflow' AND target_id = ? AND status IN ('queued','running','paused')", [ex.id]);
  if (Number(active.n)) refs.push(active.n + ' active execution(s)');
  if (refs.length) throw conflict('Workflow ' + ex.code + ' is in use', refs);
  await db.query('DELETE FROM business_workflows WHERE id = ?', [ex.id]);
  await audit.change(req, 'workflow.delete', { resourceType: 'workflow', resourceId: ex.code });
  res.json({ ok: true });
}));

// ---- event definitions ----
r.get('/events', P('executions.view'), wrap(async (req, res) => {
  const rows = await db.query(`SELECT t.*, p.code AS project_code, k.name AS package_name,
      (SELECT COUNT(*) FROM ecu_triggers g WHERE g.kind = 'event' AND g.event_code = t.code) AS subscribers,
      (SELECT COUNT(*) FROM event_log l WHERE l.event_code = t.code AND l.created_at >= UTC_DATE()) AS today
    FROM business_events t LEFT JOIN business_projects p ON p.id = t.project_id LEFT JOIN business_packages k ON k.id = t.package_id ORDER BY t.is_system DESC, t.code`);
  res.json({ items: rows.map((e) => ({ id: e.id, code: e.code, name: e.name, description: e.description, domain: e.domain, system: !!e.is_system, projectCode: e.project_code, packageName: e.package_name, payloadSchema: db.parse(e.payload_schema, null), subscribers: Number(e.subscribers), today: Number(e.today) })) });
}));

r.post('/events', P('workflows.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const o = common(b);
  await checkProject(o.project_id);
  try { await db.query('INSERT INTO business_events (code, name, description, domain, project_id) VALUES (?, ?, ?, ?, ?)', [o.code, o.name, o.description, o.domain, o.project_id]); }
  catch (e) { if (e.code === 'ER_DUP_ENTRY') throw conflict('Event ' + o.code + ' already exists'); throw e; }
  await audit.change(req, 'event.define', { resourceType: 'event', resourceId: o.code });
  res.status(201).json({ ok: true });
}));

r.delete('/events/:id(\\d+)', P('workflows.manage'), wrap(async (req, res) => {
  const e = await db.one('SELECT * FROM business_events WHERE id = ?', [req.params.id]);
  if (!e) throw notFound('Event');
  if (e.is_system) throw conflict('System events cannot be deleted');
  if (e.package_id) throw conflict('This event belongs to a package');
  const subs = await db.one("SELECT COUNT(*) AS n FROM ecu_triggers WHERE kind = 'event' AND event_code = ?", [e.code]);
  if (Number(subs.n)) throw conflict('Event ' + e.code + ' has ' + subs.n + ' subscriber(s)');
  await db.query('DELETE FROM business_events WHERE id = ?', [e.id]);
  await audit.change(req, 'event.delete', { resourceType: 'event', resourceId: e.code });
  res.json({ ok: true });
}));

module.exports = r;
