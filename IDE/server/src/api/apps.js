'use strict';
// Eagle App Runtime API: the applications a user may open, their compiled definitions, and business data
// limited to what each application declares. A user needs only the application's access role (the business
// registration of its project); the application's own declaration replaces database permissions.
// Activities started from an application still go through the ECU (/api/executions) with all their checks.
const express = require('express');
const db = require('../core/db');
const auth = require('../security/auth');
const audit = require('../security/audit');
const access = require('../terminal/access');
const apps = require('../resources/apps');
const appdata = require('../resources/appdata');
const rules = require('../resources/rules');
const visuals = require('../resources/visuals');
const components = require('../resources/components');
const { wrap, badRequest, notFound, HttpError } = require('../core/errors');

const r = express.Router();

async function openApp(code, user) {
  const row = await apps.find(String(code || ''));
  if (!row) throw notFound('Application');
  if (row.project_id && row.project_status !== 'deployed') throw new HttpError(409, 'Application ' + row.code + ' belongs to project ' + row.project_code + ', which is not deployed');
  const roles = await access.projectRoles(row.project_code);
  if (!access.allowedBy(user, roles)) throw new HttpError(403, 'Application ' + row.code + ' is restricted to the roles ' + roles.join(', '));
  return { row, content: db.parse(row.content, {}) };
}

// What the application lets this user read and change: screens and offline tables with a permission the user lacks
// give nothing, and views (read-only by nature) are never changed.
async function userRights(content, user) {
  const right = apps.rights(content, (p) => auth.can(user, p));
  // A document's lines come with it: reading a document reads its lines; creating or editing it changes its lines.
  const model = await rules.load();
  right.read.slice().forEach((t) => {
    const e = model.get(appdata.PREFIX + t);
    ((e && e.children) || []).forEach((ch) => {
      if (right.read.indexOf(ch.table) < 0) right.read.push(ch.table);
      if (right.create.indexOf(t) >= 0 || right.edit.indexOf(t) >= 0) ['create', 'edit', 'delete'].forEach((k) => { if (right[k].indexOf(ch.table) < 0) right[k].push(ch.table); });
    });
  });
  const all = Array.from(new Set(right.create.concat(right.edit, right.delete)));
  if (all.length) {
    const views = new Set((await db.query("SELECT TABLE_NAME AS t FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'VIEW' AND TABLE_NAME IN (?)",
      [all.map((x) => appdata.PREFIX + x)])).map((x) => x.t.slice(appdata.PREFIX.length)));
    ['create', 'edit', 'delete'].forEach((k) => { right[k] = right[k].filter((x) => !views.has(x)); });
  }
  return right;
}

function summary(row, content) {
  const b = content.branding || {};
  return { code: row.code, name: row.name, title: content.title || row.name, description: content.description || row.description || '', domain: content.domain || row.domain,
    version: row.version, project: row.project_code || null, color: b.color || null, logo: b.logo || null, offline: !!(content.offline && content.offline.enabled), updatedAt: row.updated_at };
}

// Applications the signed-in user may open.
r.get('/apps', wrap(async (req, res) => {
  const rows = await db.query("SELECT r.*, p.code AS project_code, p.status AS project_status FROM business_resources r LEFT JOIN business_projects p ON p.id = r.project_id WHERE r.kind = 'app' ORDER BY r.name");
  const out = [];
  for (const row of rows) {
    if (row.project_id && row.project_status !== 'deployed') continue;
    if (!access.allowedBy(req.user, await access.projectRoles(row.project_code))) continue;
    out.push(summary(row, db.parse(row.content, {})));
  }
  res.json({ items: out });
}));

function defaultMenu(screens) {
  const groups = { table: 'Data', form: 'Forms', activity: 'Actions', dashboard: 'Dashboards', report: 'Reports', map: 'Maps', scene: 'Maps', spreadsheet: 'Sheets',
    tasks: 'Work', messages: 'Work', catalog: 'Work', history: 'Work', alarms: 'Plant', controls: 'Plant', predict: 'Predictions' };
  const out = [];
  screens.forEach((s) => {
    const label = groups[s.type] || 'Screens';
    let g = out.find((x) => x.label === label);
    if (!g) { g = { label, screens: [] }; out.push(g); }
    g.screens.push(s.id);
  });
  return out;
}

// What a prediction screen shows: the deployed model's features (with their column types, for the input form) and target.
async function modelMeta(code) {
  const m = await db.one('SELECT code, name, description, algorithm, spec, deployed_version FROM ml_models WHERE code = ?', [code]);
  if (!m) throw new Error('model ' + code + ' not found');
  if (!m.deployed_version) throw new Error('model ' + code + ' has no deployed version');
  const v = await db.one('SELECT metrics, spec FROM ml_model_versions WHERE model_code = ? AND version = ?', [code, m.deployed_version]);
  const spec = db.parse(v && v.spec, null) || db.parse(m.spec, {});
  const metrics = db.parse(v && v.metrics, {}) || {};
  const t = await appdata.describe(spec.table).catch(() => null);
  const col = (n) => (t ? t.columns.find((c) => c.name === n) : null);
  return { code: m.code, name: m.name, description: m.description, algorithm: m.algorithm, version: m.deployed_version, task: metrics.task || null, target: spec.target || null,
    features: spec.features.map((f) => { const c = col(f); return { name: f, label: (c && c.label) || f, type: c ? c.type : 'decimal' }; }) };
}

// The definition the runtime renders: screens with the data model, forms, dashboards and activity arguments resolved.
// Screens the user cannot use (an activity needing a permission the user lacks) are left out.
r.get('/apps/:code', wrap(async (req, res) => {
  const { row, content } = await openApp(req.params.code, req.user);
  const right = await userRights(content, req.user);
  const screens = [];
  const problems = [];
  for (const s of content.screens || []) {
    if (!apps.permitted(s, (p) => auth.can(req.user, p))) continue;
    // Plant screens (CPS program alarms and control loops) need device visibility.
    if ((s.type === 'alarms' || s.type === 'controls') && !auth.can(req.user, 'devices.view')) continue;
    // Prediction screens need permission to use models.
    if (s.type === 'predict' && !auth.can(req.user, 'models.run')) continue;
    const o = Object.assign({}, s);
    try {
      if (s.type === 'predict') o.modelMeta = await modelMeta(s.model);
      if (s.type === 'table') {
        const t = await appdata.describe(s.table);
        o.meta = { view: !!t.view, columns: t.columns.map((c) => ({ name: c.name, type: c.type, columnType: c.columnType, label: c.label, nullable: c.nullable, primary: c.primary, autoIncrement: c.autoIncrement, default: c.default, semantic: c.semantic })),
          primaryKey: t.primaryKey, foreignKeys: t.foreignKeys, behaviour: rules.publicView(await rules.of(appdata.PREFIX + t.name), (p) => auth.can(req.user, p)) };
        // The document's lines tables, edited inside the document's form.
        const ent = await rules.of(appdata.PREFIX + t.name);
        const kids = (ent && ent.children) || [];
        if (kids.length) {
          o.meta.lines = [];
          for (const ch of kids) {
            const ct = await appdata.describe(ch.table);
            o.meta.lines.push({ table: ch.table, column: ch.column, label: ch.label || ct.label || ch.table, meta: { view: false,
              columns: ct.columns.map((c) => ({ name: c.name, type: c.type, columnType: c.columnType, label: c.label, nullable: c.nullable, primary: c.primary, autoIncrement: c.autoIncrement, default: c.default, semantic: c.semantic })),
              primaryKey: ct.primaryKey, foreignKeys: ct.foreignKeys, behaviour: rules.publicView(await rules.of(appdata.PREFIX + ch.table), (p) => auth.can(req.user, p)) } });
          }
        }
      } else if (s.type === 'form' || ['dashboard', 'report', 'map', 'spreadsheet', 'scene'].indexOf(s.type) >= 0) {
        const kind = s.type === 'form' ? 'form' : s.type;
        const res0 = await db.one('SELECT code, name, content, version FROM business_resources WHERE kind = ? AND code = ?', [kind, s.type === 'form' ? s.form : s.resource]);
        if (!res0) throw new Error(kind + ' ' + (s.form || s.resource) + ' not found');
        o.resource = { code: res0.code, name: res0.name, version: res0.version, content: await components.attach(db.parse(res0.content, {})) };
      }
      if (s.type === 'activity' || (s.type === 'form' && o.resource && o.resource.content.submit && o.resource.content.submit.activity)) {
        const code = s.type === 'activity' ? s.activity : o.resource.content.submit.activity;
        const a = await db.one('SELECT code, name, description, input_args, output_args, required_permission FROM business_activities WHERE code = ?', [code]);
        if (!a) throw new Error('activity ' + code + ' not found');
        if (a.required_permission && !auth.can(req.user, a.required_permission)) continue;
        o.activityMeta = { code: a.code, name: a.name, description: a.description, inputArgs: db.parse(a.input_args, []), outputArgs: db.parse(a.output_args, []) };
      }
    } catch (e) { problems.push(s.id + ': ' + e.message); continue; }
    screens.push(o);
  }
  const ids = screens.map((s) => s.id);
  const menu = (content.menu || defaultMenu(screens)).map((g) => Object.assign({}, g, { screens: (g.screens || []).filter((id) => ids.indexOf(id) >= 0) })).filter((g) => g.screens.length);
  res.json(Object.assign(summary(row, content), {
    home: ids.indexOf(content.home) >= 0 ? content.home : ids[0] || null, branding: content.branding || {}, menu, screens, rights: right,
    offline: content.offline && content.offline.enabled ? content.offline : { enabled: false },
    user: { username: req.user.username, displayName: req.user.displayName, roles: req.user.roles.map((x) => x.code) },
    selfService: selfServiceOf(content, req.user) || { enabled: false, share: false },
    problems
  }));
}));

// ---- business data through an application ----
// Tables the application declares can be read; so can the tables they point to with a foreign key (to choose a value).
async function readable(right, table) {
  if (right.read.indexOf(table) >= 0) return true;
  for (const t of right.read) {
    const d = await appdata.describe(t).catch(() => null);
    if (d && d.foreignKeys.some((f) => f.table === table)) return true;
  }
  return false;
}

async function tableFor(req, need, tableName) {
  const { row, content } = await openApp(req.params.code, req.user);
  const right = await userRights(content, req.user);
  const table = String(tableName || req.params.table || '');
  const ok = need === 'read' ? await readable(right, table) : right[need].indexOf(table) >= 0;
  if (!ok) throw new HttpError(403, 'Application ' + row.code + ' does not ' + (need === 'read' ? 'show' : need) + ' ' + table);
  return { row, content, right, table };
}

function parseFilters(q) {
  if (!q) return [];
  try { const f = JSON.parse(q); if (!Array.isArray(f)) throw new Error(); return f; } catch (e) { throw badRequest('filters must be a JSON list'); }
}

r.get('/apps/:code/data/:table', wrap(async (req, res) => {
  const { table } = await tableFor(req, 'read');
  const filters = parseFilters(req.query.filters);
  if (req.query.q) {
    // Free-text search over the text columns.
    const d = await appdata.describe(table);
    const text = d.columns.filter((c) => ['varchar', 'char', 'text'].indexOf(c.type) >= 0).map((c) => c.name).slice(0, 10);
    if (text.length) filters.push({ or: text.map((c) => ({ column: c, op: 'like', value: '%' + String(req.query.q).slice(0, 100) + '%' })) });
  }
  res.json(await appdata.rows(table, { rowUser: req.user.username, filters, orderBy: req.query.orderBy, desc: req.query.desc === '1', limit: req.query.limit, offset: req.query.offset }));
}));

// Columns of a table the user may read here (for the views users make themselves).
r.get('/apps/:code/data/:table/columns', wrap(async (req, res) => {
  const { table } = await tableFor(req, 'read');
  const d = await appdata.describe(table);
  res.json({ table: d.name, view: !!d.view, columns: d.columns.map((c) => ({ name: c.name, type: c.type, label: c.label, primary: c.primary })), primaryKey: d.primaryKey, foreignKeys: d.foreignKeys });
}));

// Aggregates for the application's dashboards, charts and KPI cards (same query form as /data/query).
r.post('/apps/:code/query', wrap(async (req, res) => {
  const spec = req.body || {};
  await tableFor(req, 'read', spec.table);
  res.json(await appdata.query(spec, { rowUser: req.user.username }));
}));

// A report of the application as an Excel (.xlsx) or CSV file: the same read check as /query, the user's row access.
r.post('/apps/:code/reports/export', wrap(async (req, res) => {
  const b = req.body || {};
  const content = b.content && typeof b.content === 'object' ? b.content : null;
  if (!content || !content.source || !content.source.table) throw badRequest('The report has no data source table');
  await tableFor(req, 'read', content.source.table);
  const format = b.format === 'csv' ? 'csv' : 'xlsx';
  const out = await require('../reports/report').exportReport(content, String(b.title || ''), b.params || {}, format, req.user.username);
  await audit.record(req, 'report.export', { resourceType: 'report', resourceId: String(content.title || b.title || '').slice(0, 100), details: { app: req.params.code, format, rows: out.rows } });
  res.json({ name: out.name, mime: out.mime, size: out.data.length, rows: out.rows, more: out.more, base64: out.data.toString('base64') });
}));

r.post('/apps/:code/data/:table', wrap(async (req, res) => {
  const { row, table } = await tableFor(req, 'create');
  const out = await appdata.insert(table, (req.body || {}).values || {}, { actor: req.user.username, rowUser: req.user.username });
  await audit.change(req, 'app.data.insert', { resourceType: 'table', resourceId: table, details: { app: row.code, key: out.key } });
  res.status(201).json(out);
}));

r.put('/apps/:code/data/:table', wrap(async (req, res) => {
  const { row, table } = await tableFor(req, 'edit');
  const b = req.body || {};
  const out = await appdata.update(table, b.key, b.values || {}, { actor: req.user.username, rowUser: req.user.username });
  await audit.change(req, 'app.data.update', { resourceType: 'table', resourceId: table, details: { app: row.code, key: b.key } });
  res.json(out);
}));

r.delete('/apps/:code/data/:table', wrap(async (req, res) => {
  const { row, table } = await tableFor(req, 'delete');
  const b = req.body || {};
  const out = await appdata.remove(table, b.key, { actor: req.user.username, rowUser: req.user.username });
  await audit.change(req, 'app.data.delete', { resourceType: 'table', resourceId: table, details: { app: row.code, key: b.key } });
  res.json(out);
}));

// A document and its lines saved together (all or nothing). body: { key?, values, lines: { <table>: { insert, update,
// delete } } }. Needs create (new document) or edit on the document; its lines follow the document's rights.
r.post('/apps/:code/doc/:table', wrap(async (req, res) => {
  const b = req.body || {};
  const { row, table, right } = await tableFor(req, b.key ? 'edit' : 'create');
  const lines = b.lines && typeof b.lines === 'object' ? b.lines : {};
  Object.keys(lines).forEach((t) => {
    const need = [['insert', 'create'], ['update', 'edit'], ['delete', 'delete']].filter(([op]) => Array.isArray(lines[t][op]) && lines[t][op].length).map((x) => x[1]);
    need.forEach((k) => { if (right[k].indexOf(t) < 0) throw new HttpError(403, 'Application ' + row.code + ' does not ' + k + ' ' + t); });
  });
  const out = await appdata.saveDocument(table, b.key || null, b.values || {}, lines, { actor: req.user.username, rowUser: req.user.username });
  await audit.change(req, 'app.data.document', { resourceType: 'table', resourceId: table, details: { app: row.code, key: out.key, lines: Object.keys(lines) } });
  res.status(b.key ? 200 : 201).json(out);
}));

// A state change through a transition the data model declares (needs the application's edit right on the table and,
// when the transition names one, its permission).
r.post('/apps/:code/data/:table/transition', wrap(async (req, res) => {
  const { row, table } = await tableFor(req, 'edit');
  const b = req.body || {};
  if (!b.transition) throw badRequest('transition is required');
  const out = await appdata.transition(table, b.key, String(b.transition), { actor: req.user.username, rowUser: req.user.username, can: (p) => auth.can(req.user, p), note: b.note });
  await audit.change(req, 'app.data.transition', { resourceType: 'table', resourceId: table, details: { app: row.code, key: out.key, transition: out.transition, from: out.from, to: out.to } });
  res.json(out);
}));

// Amend a cancelled document into a new draft with its lines: the application must create the table and its lines.
r.post('/apps/:code/data/:table/amend', wrap(async (req, res) => {
  const { row, table, right } = await tableFor(req, 'create');
  const b = req.body || {};
  const e = await rules.of(appdata.PREFIX + table);
  ((e && e.children) || []).forEach((k) => { if (right.create.indexOf(k.table) < 0) throw new HttpError(403, 'Application ' + row.code + ' does not create ' + k.table); });
  const out = await appdata.amend(table, b.key, { actor: req.user.username, rowUser: req.user.username, can: (p) => auth.can(req.user, p) });
  await audit.change(req, 'app.data.amend', { resourceType: 'table', resourceId: table, details: { app: row.code, key: out.key, from: out.from } });
  res.status(201).json(out);
}));

r.get('/apps/:code/data/:table/history', wrap(async (req, res) => {
  const { table } = await tableFor(req, 'read');
  let key = req.query.key;
  if (typeof key === 'string' && key.charAt(0) === '{') { try { key = JSON.parse(key); } catch (e) { throw badRequest('key must be a value or a JSON object'); } }
  if (key === undefined || key === '') throw badRequest('key is required');
  res.json({ items: await appdata.history(table, key) });
}));

// ---- views users make themselves (self-service dashboards, reports and maps) ----
// The application allows them (content.selfService); they read only the tables the user may read through it.
function selfServiceOf(content, user) {
  const s = content.selfService;
  if (!s || !s.enabled || !apps.permitted(s, (p) => auth.can(user, p))) return null;
  return { enabled: true, share: !!s.share };
}
async function viewApp(req) {
  const { row, content } = await openApp(req.params.code, req.user);
  const ss = selfServiceOf(content, req.user);
  if (!ss) throw new HttpError(403, 'Application ' + row.code + ' does not let you make your own views');
  return { row, content, ss, right: await userRights(content, req.user) };
}
function presentView(v, user) {
  return { id: v.id, kind: v.kind, name: v.name, content: db.parse(v.content, {}), shared: !!v.is_shared, owner: v.username, mine: v.username === user.username, updatedAt: v.updated_at };
}
async function checkView(b, right) {
  const kind = String(b.kind || '');
  const name = String(b.name || '').trim();
  if (!name || name.length > 100) throw badRequest('The view needs a name (up to 100 characters)');
  const errors = visuals.validateView(kind, b.content);
  if (errors.length) throw badRequest('The view is not valid', errors);
  for (const t of visuals.tablesOfView(kind, b.content)) {
    if (!(await readable(right, t))) throw new HttpError(403, 'You cannot read ' + t + ' in this application');
  }
  return { kind, name, content: JSON.stringify(b.content) };
}
async function ownView(req, row) {
  const v = await db.one('SELECT * FROM rt_user_views WHERE id = ? AND app_code = ?', [Number(req.params.id) || 0, row.code]);
  if (!v || (v.username !== req.user.username && !v.is_shared)) throw notFound('View');
  if (v.username !== req.user.username) throw new HttpError(403, 'Only ' + v.username + ' can change this view');
  return v;
}

r.get('/apps/:code/views', wrap(async (req, res) => {
  const { row, right } = await viewApp(req);
  const rows = await db.query('SELECT * FROM rt_user_views WHERE app_code = ? AND (username = ? OR is_shared = 1) ORDER BY name, id', [row.code, req.user.username]);
  // Views shared by others are listed only when every table they read is readable to this user as well.
  const items = [];
  for (const v of rows.map((x) => presentView(x, req.user))) {
    let ok = true;
    if (!v.mine) for (const t of visuals.tablesOfView(v.kind, v.content)) { if (!(await readable(right, t))) { ok = false; break; } }
    if (ok) items.push(v);
  }
  res.json({ items });
}));

r.post('/apps/:code/views', wrap(async (req, res) => {
  const { row, ss, right } = await viewApp(req);
  const b = req.body || {};
  const v = await checkView(b, right);
  if (b.shared && !ss.share) throw new HttpError(403, 'Application ' + row.code + ' does not let you share views');
  const n = await db.one('SELECT COUNT(*) AS n FROM rt_user_views WHERE app_code = ? AND username = ?', [row.code, req.user.username]);
  if (Number(n.n) >= 200) throw new HttpError(409, 'You have 200 views in this application: delete some first');
  const r0 = await db.query('INSERT INTO rt_user_views (app_code, username, kind, name, content, is_shared, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))',
    [row.code, req.user.username, v.kind, v.name, v.content, b.shared ? 1 : 0]);
  await audit.change(req, 'app.view.create', { resourceType: 'app', resourceId: row.code, details: { id: r0.insertId, kind: v.kind, name: v.name, shared: !!b.shared } });
  res.status(201).json(presentView(await db.one('SELECT * FROM rt_user_views WHERE id = ?', [r0.insertId]), req.user));
}));

r.put('/apps/:code/views/:id(\\d+)', wrap(async (req, res) => {
  const { row, ss, right } = await viewApp(req);
  const cur = await ownView(req, row);
  const b = Object.assign({ kind: cur.kind, name: cur.name, content: db.parse(cur.content, {}), shared: !!cur.is_shared }, req.body || {});
  if (b.kind !== cur.kind) throw badRequest('The kind of a view does not change');
  const v = await checkView(b, right);
  if (b.shared && !cur.is_shared && !ss.share) throw new HttpError(403, 'Application ' + row.code + ' does not let you share views');
  await db.query('UPDATE rt_user_views SET name = ?, content = ?, is_shared = ?, updated_at = UTC_TIMESTAMP(3) WHERE id = ?', [v.name, v.content, b.shared ? 1 : 0, cur.id]);
  await audit.change(req, 'app.view.update', { resourceType: 'app', resourceId: row.code, details: { id: cur.id, name: v.name, shared: !!b.shared } });
  res.json(presentView(await db.one('SELECT * FROM rt_user_views WHERE id = ?', [cur.id]), req.user));
}));

r.delete('/apps/:code/views/:id(\\d+)', wrap(async (req, res) => {
  const { row } = await viewApp(req);
  const cur = await ownView(req, row);
  await db.query('DELETE FROM rt_user_views WHERE id = ?', [cur.id]);
  await audit.change(req, 'app.view.delete', { resourceType: 'app', resourceId: row.code, details: { id: cur.id, name: cur.name } });
  res.json({ deleted: 1 });
}));
// A device keeps a copy of the application's offline tables (snapshot) and sends the changes made offline (push).
// Each change carries a client id, so a change sent twice (reply lost) is applied once; it also carries the row as the
// device last saw it ("base"): if a column the device changed was changed on the server meanwhile, the change is a
// conflict and the server's row is returned for the user to decide. Activities started offline are sent later to
// /api/executions with an idempotency key, through all the ECU's checks.
const DEVICE_RE = /^[A-Za-z0-9_-]{8,64}$/;
const PLATFORMS = ['web', 'windows', 'android'];

async function touchDevice(req, code, version, field) {
  const q = Object.assign({}, req.query, req.body || {});
  const deviceId = String(q.deviceId || '');
  if (!DEVICE_RE.test(deviceId)) throw badRequest('deviceId must be 8-64 letters, digits, _ or -');
  const platform = PLATFORMS.indexOf(q.platform) >= 0 ? q.platform : 'web';
  // A revoked device is refused for every application and user; with device approval on, a new one waits.
  const blocked = await db.one("SELECT status FROM rt_devices WHERE device_id = ? AND status IN ('revoked', 'pending') ORDER BY status = 'revoked' DESC LIMIT 1", [deviceId]);
  if (blocked && blocked.status === 'revoked') throw new HttpError(403, 'This device was blocked by an administrator; its offline copy is removed', { code: 'DEVICE_REVOKED' });
  const approval = !!require('../core/config').get().security.deviceApproval;
  const known = await db.one("SELECT status FROM rt_devices WHERE device_id = ? AND status = 'active' LIMIT 1", [deviceId]);
  const status = approval && !known ? 'pending' : 'active';
  await db.query('INSERT INTO rt_devices (device_id, app_code, username, platform, status, runtime_version, app_version, ' + field + ') VALUES (?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3)) ' +
    'ON DUPLICATE KEY UPDATE platform = VALUES(platform), runtime_version = VALUES(runtime_version), app_version = VALUES(app_version), ' + field + ' = UTC_TIMESTAMP(3)',
  [deviceId, code, req.user.username, platform, status, String(q.runtimeVersion || '').slice(0, 20) || null, version]);
  const now = await db.one('SELECT status FROM rt_devices WHERE device_id = ? AND app_code = ? AND username = ?', [deviceId, code, req.user.username]);
  if (now && now.status === 'pending') throw new HttpError(403, 'This device waits for an administrator to approve it (Administer › Devices & Sync)', { code: 'DEVICE_PENDING' });
  return deviceId;
}

function offlineOf(row, content) {
  const o = content.offline;
  if (!o || !o.enabled) throw new HttpError(409, 'Application ' + row.code + ' does not work offline');
  return o;
}

r.get('/apps/:code/sync/snapshot', wrap(async (req, res) => {
  const { row, content } = await openApp(req.params.code, req.user);
  const off = offlineOf(row, content);
  const right = await userRights(content, req.user);
  await touchDevice(req, row.code, row.version, 'last_snapshot_at');
  const tables = {};
  const add = async (name, filters, lookup) => {
    if (tables[name]) return;
    const d = await appdata.describe(name);
    const out = await appdata.rows(name, { rowUser: req.user.username, filters: filters || [], limit: appdata.MAX_ROWS });
    tables[name] = {
      columns: d.columns.map((c) => ({ name: c.name, type: c.type, columnType: c.columnType, nullable: c.nullable, primary: c.primary, autoIncrement: c.autoIncrement, default: c.default, label: c.label, semantic: c.semantic })),
      primaryKey: d.primaryKey, foreignKeys: d.foreignKeys, rows: out.items, complete: out.total <= out.items.length, lookup: !!lookup,
      behaviour: rules.publicView(await rules.of(appdata.PREFIX + d.name), (p) => auth.can(req.user, p)),
      create: right.create.indexOf(name) >= 0, edit: right.edit.indexOf(name) >= 0, delete: right.delete.indexOf(name) >= 0
    };
    return d;
  };
  for (const t of (off.tables || []).filter((x) => apps.permitted(x, (p) => auth.can(req.user, p)))) {
    const d = await add(t.table, t.filters);
    // Lookup tables (foreign key targets) come along read-only, so forms can offer their values offline.
    for (const f of (d ? d.foreignKeys : [])) await add(f.table, [], true);
  }
  const activities = [];
  for (const code of off.activities || []) {
    const a = await db.one('SELECT code, name, description, input_args, output_args, required_permission, activity_type, handler, config, lock_config, grants FROM business_activities WHERE code = ?', [code]);
    if (!a || (a.required_permission && !auth.can(req.user, a.required_permission))) continue;
    const item = { code: a.code, name: a.name, description: a.description, inputArgs: db.parse(a.input_args, []), outputArgs: db.parse(a.output_args, []) };
    // A read-only query over tables the device keeps can be answered on the device while offline (same configuration
    // rules as the ECU: a locked configuration wins over the input). The user must be able to read those rows anyway.
    if (a.activity_type === 'simple' && a.handler === 'data.query' && auth.can(req.user, 'database.view')) {
      const own = require('../ecu/grants').parse(a.grants).grants;
      item.local = { handler: 'data.query', config: db.parse(a.config, {}), locked: !!a.lock_config || own.length > 0 };
    }
    activities.push(item);
  }
  res.json({ app: row.code, version: row.version, serverTime: new Date().toISOString(), tables, activities });
}));

function norm(v) {
  if (v === undefined || v === null) return null;
  if (v instanceof Date) return v.toISOString();
  if (Buffer.isBuffer(v)) return v.toString('base64');
  if (typeof v === 'boolean') return v ? '1' : '0';
  return String(v);
}
// Same value: also 12.5 and "12.50" (the device's SQLite keeps decimals as numbers).
function same(a, b) {
  const x = norm(a); const y = norm(b);
  if (x === y) return true;
  if (x === null || y === null || x.trim() === '' || y.trim() === '') return false;
  const nx = Number(x); const ny = Number(y);
  return isFinite(nx) && isFinite(ny) && nx === ny;
}

async function currentRow(table, d, key, username) {
  const k = key && typeof key === 'object' ? key : { [d.primaryKey[0]]: key };
  const filters = d.primaryKey.map((c) => ({ column: c, value: k[c] }));
  if (filters.some((f) => f.value === undefined || f.value === null || f.value === '')) throw badRequest('The change needs the full key of the row');
  return (await appdata.rows(table, { rowUser: username, filters, limit: 1 })).items[0] || null;
}

// The conflict policy of a table: its own, else the application's, else ask.
function conflictPolicy(off, table) {
  const t = (Array.isArray(off.tables) ? off.tables : []).find((x) => x && x.table === table);
  return (t && t.conflict) || off.conflict || 'ask';
}

async function applyChange(ch, right, user, off) {
  const op = ch.op;
  const need = { insert: 'create', update: 'edit', delete: 'delete' }[op];
  if (!need) return { status: 'rejected', error: 'op must be insert, update or delete' };
  const table = String(ch.table || '');
  if (right[need].indexOf(table) < 0) return { status: 'rejected', error: 'The application does not ' + need + ' ' + table };
  const d = await appdata.describe(table);
  const opts = { actor: user.username, rowUser: user.username };
  if (op === 'insert') {
    const out = await appdata.insert(table, ch.values || {}, opts);
    return { status: 'applied', key: out.key, row: await currentRow(table, d, out.key, user.username) };
  }
  const cur = await currentRow(table, d, ch.key, user.username);
  if (!cur) return op === 'delete' ? { status: 'applied', key: ch.key, row: null } : { status: 'conflict', reason: 'The row was deleted on the server', key: ch.key, row: null };
  const base = ch.base && typeof ch.base === 'object' ? ch.base : null;
  if (base) {
    const values = ch.values || {};
    const cols = op === 'update' ? Object.keys(values) : Object.keys(base);
    const changed = cols.filter((c) => c in base && !same(cur[c], base[c]) && !(op === 'update' && same(cur[c], values[c])));
    if (changed.length) {
      const policy = conflictPolicy(off || {}, table);
      const reason = 'Changed on the server meanwhile: ' + changed.join(', ');
      if (policy === 'server') return { status: 'applied', resolved: 'server', reason, columns: changed, key: ch.key, row: cur };
      if (policy === 'merge' && op === 'update') {
        const kept = {};
        Object.keys(values).forEach((c) => { if (changed.indexOf(c) < 0) kept[c] = values[c]; });
        if (Object.keys(kept).length) await appdata.update(table, ch.key, kept, opts);
        return { status: 'applied', resolved: 'merge', reason, columns: changed, key: ch.key, row: await currentRow(table, d, ch.key, user.username) };
      }
      if (policy === 'merge' && op === 'delete') return { status: 'applied', resolved: 'server', reason, columns: changed, key: ch.key, row: cur };
      if (policy !== 'device') return { status: 'conflict', reason, columns: changed, key: ch.key, row: cur };
      // device: the change is applied over the server's values (below).
      ch = Object.assign({}, ch, { resolved: 'device' });
    }
  }
  const resolved = ch.resolved ? { resolved: ch.resolved } : {};
  if (op === 'delete') { await appdata.remove(table, ch.key, opts); return Object.assign({ status: 'applied', key: ch.key, row: null }, resolved); }
  await appdata.update(table, ch.key, ch.values || {}, opts);
  return Object.assign({ status: 'applied', key: ch.key, row: await currentRow(table, d, ch.key, user.username) }, resolved);
}

r.post('/apps/:code/sync/push', wrap(async (req, res) => {
  const { row, content } = await openApp(req.params.code, req.user);
  const off = offlineOf(row, content);
  const right = await userRights(content, req.user);
  const changes = Array.isArray((req.body || {}).changes) ? req.body.changes : null;
  if (!changes) throw badRequest('changes must be a list');
  if (changes.length > 500) throw badRequest('At most 500 changes at a time');
  const deviceId = await touchDevice(req, row.code, row.version, 'last_push_at');
  const results = [];
  const count = { applied: 0, conflict: 0, rejected: 0 };
  for (const ch of changes) {
    const id = String((ch && ch.id) || '');
    if (!DEVICE_RE.test(id)) { results.push({ id, status: 'rejected', error: 'Each change needs an id (8-64 letters, digits, _ or -)' }); count.rejected++; continue; }
    const seen = await db.one('SELECT result FROM rt_sync_changes WHERE change_id = ?', [id]);
    if (seen) { results.push(Object.assign(db.parse(seen.result, {}), { id, repeated: true })); continue; }
    let out;
    try { out = await applyChange(ch, right, req.user, off); } catch (e) { out = { status: 'rejected', error: e.message }; }
    out = Object.assign({ id }, out);
    count[out.status]++;
    // A conflict is not stored: the device may resend the change after the user decided (with the server row as new base).
    if (out.status !== 'conflict') {
      await db.query('INSERT INTO rt_sync_changes (change_id, app_code, device_id, username, table_name, op, status, result) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [id, row.code, deviceId, req.user.username, String(ch.table || '').slice(0, 64), String(ch.op || '').slice(0, 10), out.status, JSON.stringify(out)]);
    }
    results.push(out);
  }
  await db.query('UPDATE rt_devices SET changes_applied = changes_applied + ?, changes_conflict = changes_conflict + ?, changes_rejected = changes_rejected + ? WHERE device_id = ? AND app_code = ? AND username = ?',
    [count.applied, count.conflict, count.rejected, deviceId, row.code, req.user.username]);
  if (changes.length) await audit.change(req, 'app.sync.push', { resourceType: 'app', resourceId: row.code, details: Object.assign({ deviceId }, count) });
  res.json({ results, counts: count, serverTime: new Date().toISOString() });
}));

// Administrators: the devices that keep applications offline and how their sync goes.
r.get('/app-devices', auth.requirePerm('monitoring.view'), wrap(async (req, res) => {
  const where = req.query.app ? ' WHERE app_code = ?' : '';
  const rows = await db.query('SELECT * FROM rt_devices' + where + ' ORDER BY GREATEST(COALESCE(last_push_at, 0), COALESCE(last_snapshot_at, 0)) DESC LIMIT 1000', req.query.app ? [String(req.query.app)] : []);
  res.json({ items: rows.map((x) => ({ deviceId: x.device_id, app: x.app_code, username: x.username, platform: x.platform, runtimeVersion: x.runtime_version, appVersion: x.app_version,
    lastSnapshotAt: x.last_snapshot_at, lastPushAt: x.last_push_at, applied: x.changes_applied, conflicts: x.changes_conflict, rejected: x.changes_rejected, firstSeenAt: x.created_at,
    status: x.status, statusBy: x.status_by, statusAt: x.status_at })), approval: !!require('../core/config').get().security.deviceApproval });
}));

// Approve a waiting device, revoke one (refused at its next sync, which removes its offline copy) or let it back.
r.post('/app-devices/:deviceId/:action(approve|revoke|restore)', auth.requirePerm('users.manage'), wrap(async (req, res) => {
  const id = String(req.params.deviceId);
  if (!DEVICE_RE.test(id)) throw badRequest('Not a device id');
  const to = req.params.action === 'revoke' ? 'revoked' : 'active';
  const out = await db.query('UPDATE rt_devices SET status = ?, status_by = ?, status_at = UTC_TIMESTAMP(3) WHERE device_id = ?', [to, req.user.username, id]);
  if (!out.affectedRows) throw notFound('Device ' + id + ' is not registered');
  await audit.change(req, 'app.device.' + req.params.action, { resourceType: 'device', resourceId: id, details: { rows: out.affectedRows } });
  res.json({ deviceId: id, status: to, rows: out.affectedRows });
}));

// Offline changes received from devices (newest first), for the administrator: what was applied, what conflicted
// (the device keeps those until its user decides) and what was rejected.
r.get('/app-sync-changes', auth.requirePerm('monitoring.view'), wrap(async (req, res) => {
  const where = []; const args = [];
  if (req.query.app) { where.push('app_code = ?'); args.push(String(req.query.app)); }
  if (req.query.device) { where.push('device_id = ?'); args.push(String(req.query.device)); }
  if (req.query.status) { where.push('status = ?'); args.push(String(req.query.status)); }
  const limit = Math.max(1, Math.min(1000, parseInt(req.query.limit, 10) || 200));
  const rows = await db.query('SELECT * FROM rt_sync_changes' + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY created_at DESC LIMIT ' + limit, args);
  res.json({ items: rows.map((x) => {
    let result = null; try { result = JSON.parse(x.result); } catch (e) { result = null; }
    return { changeId: x.change_id, app: x.app_code, deviceId: x.device_id, username: x.username, table: x.table_name, op: x.op, status: x.status, key: result ? result.key : null, reason: result ? result.error || result.reason || null : null, at: x.created_at };
  }) });
}));

module.exports = r;
module.exports.openApp = openApp;
