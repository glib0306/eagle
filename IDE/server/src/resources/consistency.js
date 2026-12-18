'use strict';
// Project consistency check (Mendix-style error list): every item of a project is validated on its own and against
// what it refers to (activities, scripts, workflows, decision tables, events, forms, views, data model tables, roles
// and users), so a broken reference is found in the IDE before a user meets it at run time.
// -> { problems: [{ severity: error|warning, kind, code, id, message }], checked: { kind: count } }
const db = require('../core/db');
const workflowEngine = require('../ecu/workflow-engine');
const scriptRunner = require('../ecu/script-runner');
const handlers = require('../ecu/handlers');
const { validateContent } = require('./kinds');
const visuals = require('./visuals');

const RES_VIEWS = ['dashboard', 'report', 'map', 'spreadsheet', 'scene'];
const isObj = (o) => o && typeof o === 'object' && !Array.isArray(o);

async function check(projectId) {
  const problems = [];
  const add = (severity, kind, code, id, message) => problems.push({ severity, kind, code, id, message });
  const pid = Number(projectId);

  // What exists anywhere on this Eagle Engine (references may cross projects and installed packages).
  const codes = async (sql) => new Set((await db.query(sql)).map((r) => r.code));
  const activities = new Map((await db.query('SELECT code, is_enabled FROM business_activities')).map((r) => [r.code, r]));
  const scripts = await codes('SELECT code FROM business_scripts');
  const workflowsAll = await codes('SELECT code FROM business_workflows');
  const events = await codes('SELECT code FROM business_events').catch(() => new Set());
  const roles = await codes('SELECT code FROM roles');
  const users = new Set((await db.query('SELECT username FROM users')).map((r) => r.username));
  const resources = await db.query('SELECT id, kind, code, name, project_id, content, version, applied_version FROM business_resources');
  const resOf = (kind) => new Set(resources.filter((r) => r.kind === kind).map((r) => r.code));
  const tables = new Set();
  resources.filter((r) => r.kind === 'datamodel').forEach((r) => {
    const c = db.parse(r.content, {});
    (Array.isArray(c.tables) ? c.tables : []).forEach((t) => t && t.name && tables.add(t.name));
    (Array.isArray(c.views) ? c.views : []).forEach((v) => v && v.name && tables.add(v.name));
  });
  const appliedTables = new Set();
  resources.filter((r) => r.kind === 'datamodel' && r.applied_version).forEach((r) => {
    const c = db.parse(r.content, {});
    (Array.isArray(c.tables) ? c.tables : []).forEach((t) => t && t.name && appliedTables.add(t.name));
    (Array.isArray(c.views) ? c.views : []).forEach((v) => v && v.name && appliedTables.add(v.name));
  });
  const needTable = (kind, code, id, t, where) => {
    if (!t) return;
    if (!tables.has(t)) add('error', kind, code, id, where + ': table ' + t + ' is not in any data model');
    else if (!appliedTables.has(t)) add('warning', kind, code, id, where + ': table ' + t + ' is not applied to BizDB yet');
  };
  const needActivity = (kind, code, id, a, where) => {
    if (!a) return;
    const x = activities.get(a);
    if (!x) add('error', kind, code, id, where + ': activity ' + a + ' does not exist');
    else if (!x.is_enabled) add('warning', kind, code, id, where + ': activity ' + a + ' is disabled');
  };
  const needAssignee = (kind, code, id, spec, where) => {
    const s = String(spec || '');
    if (/^role:/.test(s)) { if (!roles.has(s.slice(5))) add('error', kind, code, id, where + ': role ' + s.slice(5) + ' does not exist'); }
    else if (s && !users.has(s.replace(/^user:/, ''))) add('error', kind, code, id, where + ': user ' + s.replace(/^user:/, '') + ' does not exist');
  };
  const checked = {};
  const count = (k) => { checked[k] = (checked[k] || 0) + 1; };

  // Activities
  for (const a of await db.query('SELECT a.id, a.code, a.activity_type, a.handler, a.script_id, a.workflow_id, s.code AS script_code, w.code AS workflow_code FROM business_activities a LEFT JOIN business_scripts s ON s.id = a.script_id LEFT JOIN business_workflows w ON w.id = a.workflow_id WHERE a.project_id = ?', [pid])) {
    count('activity');
    if (a.activity_type === 'simple' && !handlers.get(a.handler)) add('error', 'activity', a.code, a.id, 'Handler ' + (a.handler || '(none)') + ' is not available');
    if (a.activity_type === 'scripting' && !a.script_code) add('error', 'activity', a.code, a.id, 'Choose the Business Script it runs');
    if (a.activity_type === 'process' && !a.workflow_code) add('error', 'activity', a.code, a.id, 'Choose the workflow it runs');
  }
  // Scripts
  for (const s of await db.query('SELECT id, code, source FROM business_scripts WHERE project_id = ?', [pid])) {
    count('script');
    const v = scriptRunner.validate(s.source);
    if (!v.ok) add('error', 'script', s.code, s.id, v.error);
  }
  // Workflows: the engine's own checks, then every reference.
  for (const w of await db.query('SELECT id, code, definition FROM business_workflows WHERE project_id = ?', [pid])) {
    count('workflow');
    workflowEngine.validate(w.definition).forEach((e) => add('error', 'workflow', w.code, w.id, e));
    const d = db.parse(w.definition, { nodes: [] });
    const decisions = resOf('decision');
    (Array.isArray(d.nodes) ? d.nodes : []).forEach((n) => {
      if (!n) return;
      const where = 'Step ' + (n.name || n.id);
      if (n.type === 'activity') needActivity('workflow', w.code, w.id, n.ref, where);
      if (n.type === 'script' && n.ref && !scripts.has(n.ref)) add('error', 'workflow', w.code, w.id, where + ': script ' + n.ref + ' does not exist');
      if (n.type === 'decision' && n.ref && !decisions.has(n.ref)) add('error', 'workflow', w.code, w.id, where + ': decision table ' + n.ref + ' does not exist');
      if (n.type === 'event' && n.ref && !events.has(n.ref)) add('warning', 'workflow', w.code, w.id, where + ': event ' + n.ref + ' is not defined (nothing reacts to it yet)');
      if (n.type === 'task') {
        if ((n.kind || 'approval') === 'activity') needActivity('workflow', w.code, w.id, n.ref, where);
        needAssignee('workflow', w.code, w.id, n.assignee, where);
        if (n.escalateTo) needAssignee('workflow', w.code, w.id, n.escalateTo, where + ' (escalation)');
      }
    });
  }
  // Resources: their own validation, then references.
  const forms = resOf('form');
  const byKind = {}; RES_VIEWS.forEach((k) => { byKind[k] = resOf(k); });
  for (const r of resources.filter((x) => x.project_id === pid)) {
    count(r.kind);
    const c = db.parse(r.content, {});
    validateContent(r.kind, c, r.code).forEach((e) => add('error', r.kind, r.code, r.id, e));
    if (r.kind === 'datamodel' && (!r.applied_version || r.applied_version < r.version)) add('warning', r.kind, r.code, r.id, r.applied_version ? 'Version ' + r.version + ' is not applied to BizDB (applied: ' + r.applied_version + ')' : 'Not applied to BizDB yet');
    if (r.kind === 'form' && isObj(c)) {
      if (isObj(c.submit)) needActivity('form', r.code, r.id, c.submit.activity, 'Submit');
      (Array.isArray(c.controls) ? c.controls : []).forEach((x) => { if (isObj(x) && x.activity) needActivity('form', r.code, r.id, x.activity, 'Control ' + (x.label || x.id || x.type)); });
    }
    if (r.kind === 'api') (Array.isArray(c.endpoints) ? c.endpoints : []).forEach((e) => { if (isObj(e) && e.enabled !== false) needActivity('api', r.code, r.id, e.activity, e.method + ' ' + e.path); });
    if (r.kind === 'report' || r.kind === 'dashboard' || r.kind === 'map') visuals.tablesOfView(r.kind, c).forEach((t) => needTable(r.kind, r.code, r.id, t, 'Data'));
    if (r.kind === 'scene') visuals.tablesOfScene(c).forEach((t) => needTable(r.kind, r.code, r.id, t, 'Object binding'));
    if (r.kind === 'app' && isObj(c)) {
      (Array.isArray(c.screens) ? c.screens : []).forEach((s) => {
        if (!isObj(s)) return;
        const where = 'Screen ' + (s.title || s.id);
        if (s.type === 'table') needTable('app', r.code, r.id, s.table, where);
        if (s.type === 'activity') needActivity('app', r.code, r.id, s.activity, where);
        if (s.type === 'form' && s.form && !forms.has(s.form)) add('error', 'app', r.code, r.id, where + ': form ' + s.form + ' does not exist');
        if (RES_VIEWS.indexOf(s.type) >= 0 && s.resource && !byKind[s.type].has(s.resource)) add('error', 'app', r.code, r.id, where + ': ' + s.type + ' ' + s.resource + ' does not exist');
      });
      if (isObj(c.offline)) {
        (Array.isArray(c.offline.tables) ? c.offline.tables : []).forEach((t) => needTable('app', r.code, r.id, isObj(t) ? t.table : t, 'Offline'));
        (Array.isArray(c.offline.activities) ? c.offline.activities : []).forEach((a) => needActivity('app', r.code, r.id, a, 'Offline'));
      }
      (Array.isArray(c.read) ? c.read : []).forEach((t) => needTable('app', r.code, r.id, t, 'Reads'));
    }
  }
  void workflowsAll;
  const order = { error: 0, warning: 1 };
  problems.sort((a, b) => order[a.severity] - order[b.severity] || a.kind.localeCompare(b.kind) || a.code.localeCompare(b.code));
  return { problems, checked, errors: problems.filter((p) => p.severity === 'error').length, warnings: problems.filter((p) => p.severity === 'warning').length };
}

module.exports = { check };
