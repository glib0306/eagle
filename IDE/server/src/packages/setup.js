'use strict';
// Package setup (package format 2, contents.setup): what a business application needs besides its activities,
// scripts and workflows, so installing the package is the whole deployment.
//   applyDataModels  apply the package's data models to BizDB (adds tables and columns, never drops)
//   deploy           deploy the project after installing it
//   permissions      [{ code, description }]  the package's own permissions (e.g. farm.harvest), for its roles, activities and
//                    application screens; the namespace (before the dot) cannot be a system one, and a code belongs to one package
//   roles            [{ code, name, description, permissions }]
//   business         [{ code, name, category, accessRoles, modules, settings, projectCode }]
//   devices          [{ code, name, type, protocol, host, port, unitId, location, description, config, enabled, channels: [...] }]
//   seed             [{ table, key: 'code' | ['col', ...], rows: [{...}] }]   "@table:value" refers to the id of a seeded row
//   triggers         [{ name, kind, scheduleExpr | eventCode, filterExpr, targetType, targetCode, input, enabled }]
//   cpsPrograms      ['CODE', ...]  CPS programs (kind cpsconfig) of the package to activate; one an administrator
//                    deactivated stays off, an active one moves to the installed version. Control loops need devices.command.
// Setup only creates what is missing. Existing roles, registrations, devices, triggers and rows are never changed,
// so installing again, upgrading or rolling back keeps what administrators and users changed. The installing user
// needs every permission the setup uses, and every permission a packaged role contains.
const db = require('../core/db');
const log = require('../core/logger').child('Packages');

const KEYS = ['applyDataModels', 'deploy', 'permissions', 'roles', 'business', 'devices', 'seed', 'triggers', 'cpsPrograms'];
const ROLE_RE = /^[a-z][a-z0-9_]{1,63}$/;
const TABLE_RE = /^[a-z][a-z0-9_]{0,59}$/;
const MAX_ROWS = 20000;
const PERM_RE = /^[a-z][a-z0-9_]{1,31}\.[a-z][a-z0-9_.]{1,31}$/;
// Namespaces of Eagle Engine's own permissions: a package cannot declare a permission in them.
function systemNamespaces() { return new Set(require('../db/seed').PERMISSIONS.map((p) => p[0].split('.')[0])); }

function validate(setup) {
  const errors = [];
  if (setup === undefined) return errors;
  if (!setup || typeof setup !== 'object' || Array.isArray(setup)) return ['contents.setup must be an object'];
  Object.keys(setup).forEach((k) => { if (KEYS.indexOf(k) < 0) errors.push('Unknown setup section ' + k); });
  ['permissions', 'roles', 'business', 'devices', 'seed', 'triggers', 'cpsPrograms'].forEach((k) => { if (setup[k] !== undefined && !Array.isArray(setup[k])) errors.push('setup.' + k + ' must be a list'); });
  if (errors.length) return errors;
  const system = systemNamespaces();
  const declared = new Set();
  (setup.permissions || []).forEach((p) => {
    if (!p || !PERM_RE.test(p.code || '')) { errors.push('Permission "' + (p && p.code) + '" must look like namespace.action (lowercase letters, digits, _)'); return; }
    if (system.has(p.code.split('.')[0])) errors.push('Permission ' + p.code + ': ' + p.code.split('.')[0] + '.* belongs to Eagle Engine; choose another namespace');
    if (declared.has(p.code)) errors.push('Permission ' + p.code + ' is declared twice');
    if (!p.description || typeof p.description !== 'string') errors.push('Permission ' + p.code + ' needs a description');
    declared.add(p.code);
  });
  (setup.roles || []).forEach((r) => {
    if (!r || !ROLE_RE.test(r.code || '')) errors.push('Role code "' + (r && r.code) + '" must be lowercase letters, digits and _');
    else if (!r.name) errors.push('Role ' + r.code + ' has no name');
    if (r && r.permissions !== undefined && (!Array.isArray(r.permissions) || r.permissions.some((p) => typeof p !== 'string'))) errors.push('Role ' + r.code + ': permissions must be a list of codes');
  });
  (setup.business || []).forEach((b) => { if (!b || !b.code || !b.name) errors.push('Business registration needs a code and a name'); });
  (setup.devices || []).forEach((d) => {
    if (!d || !d.code || !d.name || !d.protocol || !d.type) errors.push('Device ' + (d && d.code) + ' needs code, name, type and protocol');
    if (d && d.channels !== undefined && !Array.isArray(d.channels)) errors.push('Device ' + d.code + ': channels must be a list');
  });
  let rows = 0;
  (setup.seed || []).forEach((s) => {
    if (!s || !TABLE_RE.test(s.table || '')) { errors.push('Seed table "' + (s && s.table) + '" is invalid'); return; }
    if (!Array.isArray(s.rows)) { errors.push('Seed ' + s.table + ': rows must be a list'); return; }
    if (s.key !== undefined && !(typeof s.key === 'string' || (Array.isArray(s.key) && s.key.length && s.key.every((k) => typeof k === 'string')))) errors.push('Seed ' + s.table + ': key must be a column or a list of columns');
    rows += s.rows.length;
    if (s.rows.some((r) => !r || typeof r !== 'object' || Array.isArray(r))) errors.push('Seed ' + s.table + ': every row must be an object');
  });
  if (rows > MAX_ROWS) errors.push('Setup seeds ' + rows + ' rows; at most ' + MAX_ROWS);
  (setup.triggers || []).forEach((t) => {
    if (!t || !t.name) errors.push('Every trigger needs a name');
    else if (['schedule', 'event'].indexOf(t.kind) < 0) errors.push('Trigger ' + t.name + ': kind must be schedule or event');
    else if (!t.targetType || !t.targetCode) errors.push('Trigger ' + t.name + ' needs targetType and targetCode');
  });
  (setup.cpsPrograms || []).forEach((c) => { if (typeof c !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(c)) errors.push('setup.cpsPrograms: "' + c + '" is not a resource code'); });
  return errors;
}

// Permissions the installing user needs for this setup.
function requiredPermissions(setup) {
  if (!setup) return [];
  const need = new Set();
  if (setup.applyDataModels || (setup.seed || []).length) need.add('database.manage');
  if (setup.deploy) need.add('projects.manage');
  // A permission the package itself declares is new: granting it to a packaged role escalates nothing.
  const own = new Set((setup.permissions || []).map((p) => p && p.code));
  if ((setup.permissions || []).length) need.add('roles.manage');
  if ((setup.roles || []).length) {
    need.add('roles.manage');
    setup.roles.forEach((r) => (r.permissions || []).forEach((p) => { if (!own.has(p)) need.add(p); }));
  }
  if ((setup.business || []).length) need.add('business.manage');
  if ((setup.devices || []).length) need.add('devices.manage');
  if ((setup.triggers || []).length) need.add('triggers.manage');
  if ((setup.cpsPrograms || []).length) need.add('devices.manage');
  return Array.from(need);
}

async function applyDataModels(pkg, user, report) {
  const datamodel = require('../resources/datamodel');
  const rows = await db.query("SELECT id, code, version, content FROM business_resources WHERE kind = 'datamodel' AND package_id = ? ORDER BY id", [pkg.id]);
  for (const r of rows) {
    const out = await datamodel.apply(db.parse(r.content, {}), { model: r.code, owner: user.id, backup: () => require('../core/backup').create('pre-migration', user.username) });
    if (out.errors.length) throw new Error('Data model ' + r.code + ' is not valid: ' + out.errors.map((e) => (typeof e === 'string' ? e : JSON.stringify(e))).join('; '));
    if (out.failed) throw new Error('Data model ' + r.code + ': BizDB rejected a statement: ' + out.failed.error);
    await db.query('UPDATE business_resources SET applied_version = ?, applied_at = UTC_TIMESTAMP(3) WHERE id = ?', [r.version, r.id]);
    report.dataModels.push({ code: r.code, statements: out.applied, warnings: out.warnings.length, backup: out.backup ? out.backup.file_name : undefined });
  }
}

async function deployProject(projectCode, report) {
  const workflowEngine = require('../ecu/workflow-engine');
  const scriptRunner = require('../ecu/script-runner');
  const p = await db.one('SELECT * FROM business_projects WHERE code = ?', [projectCode]);
  const errors = [];
  (await db.query('SELECT code, definition FROM business_workflows WHERE project_id = ?', [p.id])).forEach((w) => workflowEngine.validate(w.definition).forEach((e) => errors.push(w.code + ': ' + e)));
  (await db.query('SELECT code, source FROM business_scripts WHERE project_id = ?', [p.id])).forEach((s) => { const v = scriptRunner.validate(s.source); if (!v.ok) errors.push(s.code + ': ' + v.error); });
  if (errors.length) throw new Error('Project ' + projectCode + ' cannot be deployed: ' + errors.join('; '));
  if (p.status !== 'deployed') await db.query("UPDATE business_projects SET status = 'deployed', deployed_at = UTC_TIMESTAMP(3) WHERE id = ?", [p.id]);
  report.deployed = true;
}

// The package's permissions: created, or their description updated; a code another package (or Eagle Engine) owns is
// refused. Permissions are never removed, since roles may hold them after the package is gone.
async function permissions(list, pkg, report) {
  for (const p of list) {
    const ex = await db.one('SELECT code, package_name FROM permissions WHERE code = ?', [p.code]);
    if (ex && ex.package_name !== pkg.name) throw new Error('Permission ' + p.code + ' already belongs to ' + (ex.package_name ? 'package ' + ex.package_name : 'Eagle Engine'));
    const module = String(pkg.name).slice(0, 64);
    if (ex) { await db.query('UPDATE permissions SET description = ?, module = ? WHERE code = ?', [String(p.description).slice(0, 255), module, p.code]); report.existing.push('permission ' + p.code); }
    else { await db.query('INSERT INTO permissions (code, module, description, package_name) VALUES (?, ?, ?, ?)', [p.code, module, String(p.description).slice(0, 255), pkg.name]); report.created.push('permission ' + p.code); }
  }
}

async function roles(list, user, report) {
  const known = (await db.query('SELECT code FROM permissions')).map((x) => x.code);
  for (const r of list) {
    if (await db.one('SELECT id FROM roles WHERE code = ?', [r.code])) { report.existing.push('role ' + r.code); continue; }
    const perms = (r.permissions || []).map(String);
    const unknown = perms.filter((p) => known.indexOf(p) < 0);
    if (unknown.length) throw new Error('Role ' + r.code + ': unknown permissions ' + unknown.join(', '));
    await db.transaction(async (tx) => {
      const ins = await tx.query('INSERT INTO roles (code, name, description, is_system) VALUES (?, ?, ?, 0)', [r.code, String(r.name).slice(0, 128), r.description ? String(r.description).slice(0, 255) : null]);
      for (const p of perms) await tx.query('INSERT INTO role_permissions (role_id, permission_code) VALUES (?, ?)', [ins.insertId, p]);
    });
    report.created.push('role ' + r.code);
  }
}

async function business(list, projectCode, user, report) {
  const admin = require('../api/admin');
  for (const b of list) {
    const code = admin.businessCode(b.code, 'Business code');
    if (await db.one('SELECT id FROM business_registrations WHERE code = ?', [code])) { report.existing.push('business ' + code); continue; }
    const o = await admin.registrationFields(Object.assign({ projectCode }, b));
    await db.query('INSERT INTO business_registrations SET ?', [Object.assign({ code, status: 'active', created_by: user.username }, o)]);
    report.created.push('business ' + code);
  }
  if (list.length) require('../terminal/access').invalidate();
}

async function devices(list, report) {
  const api = require('../api/devices');
  let changed = false;
  for (const d of list) {
    let dev = await db.one('SELECT * FROM cps_devices WHERE code = ?', [d.code]);
    if (!dev) {
      const o = await api.deviceFields(d);
      const cols = Object.keys(o);
      const ins = await db.query('INSERT INTO cps_devices (' + cols.join(',') + ', status) VALUES (' + cols.map(() => '?').join(',') + ", 'offline')", cols.map((c) => o[c]));
      dev = await db.one('SELECT * FROM cps_devices WHERE id = ?', [ins.insertId]);
      report.created.push('device ' + d.code); changed = true;
    } else report.existing.push('device ' + d.code);
    for (const c of d.channels || []) {
      if (await db.one('SELECT id FROM cps_channels WHERE device_id = ? AND code = ?', [dev.id, c.code])) continue;
      const o = await api.channelFields(c, dev);
      const cols = Object.keys(o);
      await db.query('INSERT INTO cps_channels (device_id, ' + cols.join(',') + ') VALUES (?, ' + cols.map(() => '?').join(',') + ')', [dev.id].concat(cols.map((k) => o[k])));
      report.created.push('channel ' + d.code + '/' + c.code); changed = true;
    }
  }
  if (changed) { try { await require('../cps/manager').reload(); } catch (e) { log.warn('CPS reload after package setup: ' + e.message); } }
}

// "@table:value" -> id of the row of table whose seed key equals value ("@@" escapes a literal @).
async function seed(list, user, report) {
  const appdata = require('../resources/appdata');
  const keyOf = {};
  list.forEach((s) => { keyOf[s.table] = [].concat(s.key || 'code'); });
  const cache = {};
  const resolve = async (v) => {
    if (typeof v !== 'string' || v[0] !== '@') return v;
    if (v[1] === '@') return v.slice(1);
    const m = /^@([a-z][a-z0-9_]*):(.+)$/.exec(v);
    if (!m) return v;
    const ck = m[1] + ':' + m[2];
    if (cache[ck] !== undefined) return cache[ck];
    const t = await appdata.describe(m[1]);
    const col = (keyOf[m[1]] || ['code'])[0];
    const hit = await appdata.rows(m[1], { filters: [{ column: col, value: m[2] }], limit: 1 });
    if (!hit.items.length) throw new Error('Seed reference ' + v + ' not found');
    cache[ck] = hit.items[0][t.primaryKey[0]];
    return cache[ck];
  };
  for (const s of list) {
    const key = s.key ? [].concat(s.key) : null;
    if (!key) {
      const n = await appdata.query({ table: s.table, aggregates: [{ fn: 'count', column: '*', as: 'n' }] });
      if (Number(n.items[0].n) > 0) { report.existing.push('seed ' + s.table + ' (table already has rows)'); continue; }
    }
    let added = 0;
    for (const row of s.rows) {
      const values = {};
      for (const k of Object.keys(row)) values[k] = await resolve(row[k]);
      if (key) {
        if (key.some((k) => values[k] === undefined || values[k] === null)) throw new Error('Seed ' + s.table + ': a row has no value for key ' + key.join(', '));
        const ex = await appdata.rows(s.table, { filters: key.map((k) => ({ column: k, value: values[k] })), limit: 1 });
        if (ex.items.length) continue;
      }
      await appdata.insert(s.table, values, { actor: user.username });
      added++;
    }
    report.seeded[s.table] = added;
  }
}

async function triggers(list, user, report) {
  const api = require('../api/ecu');
  let changed = false;
  for (const t of list) {
    if (await db.one('SELECT id FROM ecu_triggers WHERE name = ?', [String(t.name).trim()])) { report.existing.push('trigger ' + t.name); continue; }
    const o = await api.validateTrigger(t);
    await db.query('INSERT INTO ecu_triggers (name, kind, schedule_expr, event_code, filter_expr, target_type, target_code, input, is_enabled, owner_user_id) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [o.name, o.kind, o.schedule_expr, o.event_code, o.filter_expr, o.target_type, o.target_code, o.input, o.is_enabled, user.id]);
    report.created.push('trigger ' + t.name); changed = true;
  }
  if (changed) await api.afterTriggerChange();
}

async function cpsPrograms(list, user, report) {
  const programs = require('../cps/programs');
  for (const code of list) {
    const ex = await db.one('SELECT is_active, version FROM cps_programs WHERE code = ?', [code]);
    const res = await db.one("SELECT version FROM business_resources WHERE kind = 'cpsconfig' AND code = ?", [code]);
    if (!res) throw new Error('CPS program ' + code + ' is not in the package');
    if (ex && !ex.is_active) { report.existing.push('CPS program ' + code + ' (kept stopped)'); continue; }
    if (ex && Number(ex.version) === Number(res.version)) { report.existing.push('CPS program ' + code); continue; }
    await programs.activate(code, user);
    report.created.push('CPS program ' + code + ' v' + res.version + (ex ? ' (was v' + ex.version + ')' : ''));
  }
}

// Runs after the package's resources are installed. Each step is idempotent; a failing step stops setup and is
// reported (the package stays installed; fix the cause and install again or run setup again).
async function run(setup, ctx) {
  const report = { dataModels: [], deployed: false, created: [], existing: [], seeded: {}, error: null };
  if (!setup) return report;
  const steps = [
    ['permissions', () => permissions(setup.permissions || [], ctx.pkg, report)],
    ['data models', () => (setup.applyDataModels ? applyDataModels(ctx.pkg, ctx.user, report) : null)],
    ['roles', () => roles(setup.roles || [], ctx.user, report)],
    ['business registrations', () => business(setup.business || [], ctx.projectCode, ctx.user, report)],
    ['deploy', () => (setup.deploy ? deployProject(ctx.projectCode, report) : null)],
    ['seed data', () => seed(setup.seed || [], ctx.user, report)],
    ['devices', () => devices(setup.devices || [], report)],
    ['triggers', () => triggers(setup.triggers || [], ctx.user, report)],
    ['CPS programs', () => cpsPrograms(setup.cpsPrograms || [], ctx.user, report)]
  ];
  for (const [name, fn] of steps) {
    try { await fn(); }
    catch (e) { report.error = 'Setup step "' + name + '" failed: ' + e.message; log.warn('Package ' + ctx.pkg.name + ' ' + report.error); break; }
  }
  log.info('Package ' + ctx.pkg.name + ' setup: ' + report.created.length + ' created, ' + report.existing.length + ' kept' + (report.error ? '; ' + report.error : ''));
  return report;
}

module.exports = { validate, requiredPermissions, run, KEYS, PERM_RE };
