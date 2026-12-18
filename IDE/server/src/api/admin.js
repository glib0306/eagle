'use strict';
// Administration API (IDE administration): overview, enterprises, organization structure (organizations, divisions,
// departments, teams), positions, personnel, business registrations and CPS device groups.
// Every change is recorded in the audit trail; deletes refuse while other records still depend on the row.
const express = require('express');
const db = require('../core/db');
const auth = require('../security/auth');
const audit = require('../security/audit');
const access = require('../terminal/access');
const { wrap, badRequest, notFound, conflict, HttpError } = require('../core/errors');

const r = express.Router();
const P = auth.requirePerm;
const CODE_RE = /^[A-Za-z0-9_.-]{1,32}$/;
// ADM-001.1: organizations, companies, business units, divisions, departments, teams, branches, locations, warehouses, projects.
const UNIT_TYPES = ['organization', 'company', 'business_unit', 'division', 'department', 'team', 'branch', 'location', 'warehouse', 'project'];
const CATEGORIES = ['erp', 'mes', 'cps', 'common'];
const REG_STATUS = { activate: 'active', suspend: 'suspended', disable: 'disabled' };

const str = (v, max) => String(v === undefined || v === null ? '' : v).trim().slice(0, max);
const opt = (v, max) => { const s = str(v, max); return s ? s : null; };
const idOrNull = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
function date(v, label) {
  if (v === undefined || v === null || v === '') return null;
  const s = String(v).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(new Date(s + 'T00:00:00Z'))) throw badRequest(label + ' must be a date (YYYY-MM-DD)');
  return s;
}
// DATE columns arrive as UTC midnight (pool timezone Z).
const ymd = (d) => (d ? (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10)) : null);
const localToday = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
// ISO 3166-1 alpha-2 country code (empty: none).
function countryCode(v) {
  const s = opt(v, 8); // never truncated to two letters (CHN must not become CH)
  if (!s) return null;
  const c = require('../iso/formats').countryOf(s);
  if (!c) throw badRequest('Country must be an ISO 3166-1 alpha-2 code (e.g. CN)');
  return c.code;
}
function email(v) { const s = opt(v, 191); if (s && !/^[^@\s]+@[^@\s]+$/.test(s)) throw badRequest('Invalid email address'); return s; }
function code(v, label) { const s = str(v, 64); if (!CODE_RE.test(s)) throw badRequest((label || 'Code') + ' may contain letters, digits, _ . - (max 32)'); return s; }
async function dup(fn) { try { return await fn(); } catch (e) { if (e.code === 'ER_DUP_ENTRY') throw conflict('The code is already used'); throw e; } }

// ---------------------------------------------------------------- overview
r.get('/admin/overview', P('server.view'), wrap(async (req, res) => {
  const c = await db.one(`SELECT
    (SELECT COUNT(*) FROM enterprises) AS enterprises,
    (SELECT COUNT(*) FROM org_units WHERE unit_type IN ('organization','division')) AS organizations,
    (SELECT COUNT(*) FROM org_units WHERE unit_type IN ('department','team')) AS departments,
    (SELECT COUNT(*) FROM personnel) AS personnel,
    (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM users WHERE is_active = 1) AS activeUsers,
    (SELECT COUNT(*) FROM roles) AS roles, (SELECT COUNT(*) FROM permissions) AS permissions,
    (SELECT COUNT(*) FROM business_registrations) AS registrations, (SELECT COUNT(*) FROM business_registrations WHERE status = 'active') AS activeRegistrations,
    (SELECT COUNT(*) FROM business_packages) AS packages, (SELECT COUNT(*) FROM business_packages WHERE status = 'installed') AS installedPackages,
    (SELECT COUNT(*) FROM cps_devices) AS devices, (SELECT COUNT(*) FROM cps_devices WHERE status = 'online') AS onlineDevices`);
  const counts = {}; Object.keys(c).forEach((k) => { counts[k] = Number(c[k]); });
  const dbPing = await db.ping();
  const wf = await db.one(`SELECT (SELECT COUNT(*) FROM business_workflows) AS definitions,
    (SELECT COUNT(*) FROM executions WHERE exec_type = 'workflow' AND status IN ('running','paused','queued')) AS active,
    (SELECT COUNT(*) FROM executions WHERE exec_type = 'workflow' AND status = 'failed' AND queued_at >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 24 HOUR)) AS failed24h`);
  const ev = await db.one(`SELECT (SELECT COUNT(*) FROM event_log WHERE created_at >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 24 HOUR)) AS published24h,
    (SELECT MAX(created_at) FROM event_log) AS lastAt, (SELECT COUNT(*) FROM business_events) AS definitions`);
  const ex = await db.one(`SELECT (SELECT COUNT(*) FROM executions WHERE status IN ('running','paused')) AS running, (SELECT COUNT(*) FROM executions WHERE status = 'queued') AS queued,
    (SELECT COUNT(*) FROM executions WHERE status = 'completed' AND queued_at >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 24 HOUR)) AS completed24h,
    (SELECT COUNT(*) FROM executions WHERE status = 'failed' AND queued_at >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 24 HOUR)) AS failed24h`);
  const n = (o) => { const out = {}; Object.keys(o).forEach((k) => { out[k] = k === 'lastAt' ? o[k] : Number(o[k]); }); return out; };
  const platform = {
    database: Object.assign({ status: dbPing.ok ? 'normal' : 'error' }, dbPing),
    workflow: Object.assign({ status: Number(wf.failed24h) ? 'warning' : 'normal' }, n(wf)),
    event: Object.assign({ status: 'normal' }, n(ev)),
    execution: Object.assign({ status: Number(ex.failed24h) ? 'warning' : 'normal' }, n(ex))
  };
  const domains = (await db.query('SELECT category, status, COUNT(*) AS n FROM business_registrations GROUP BY category, status')).map((x) => ({ category: x.category, status: x.status, count: Number(x.n) }));
  const recent = auth.can(req.user, 'audit.view') ? await db.query("SELECT id, created_at AS ts, username, action, category, resource_type AS resourceType, resource_id AS resourceId, outcome FROM audit_log WHERE category IN ('change','operation') ORDER BY id DESC LIMIT 5") : null;
  res.json({ counts, platform, domains, recentAudit: recent });
}));

// ---------------------------------------------------------------- enterprises
function presentEnterprise(e) {
  return {
    id: e.id, code: e.code, name: e.name, shortName: e.short_name, type: e.enterprise_type, industry: e.industry, contactPerson: e.contact_person, phone: e.phone,
    email: e.email, address: e.address, country: e.country || null, description: e.description, status: e.status, registeredOn: ymd(e.registered_on), licenseNo: e.license_no,
    licenseFrom: ymd(e.license_from), licenseTo: ymd(e.license_to), userCapacity: e.user_capacity, erp: !!e.erp_enabled, mes: !!e.mes_enabled, cps: !!e.cps_enabled,
    createdBy: e.created_by, createdAt: e.created_at, updatedAt: e.updated_at,
    units: Number(e.units || 0), personnel: Number(e.people || 0), linkedUsers: Number(e.linked_users || 0), registrations: Number(e.regs || 0)
  };
}
const enterpriseSelect = `SELECT e.*, (SELECT COUNT(*) FROM org_units u WHERE u.enterprise_id = e.id) AS units,
  (SELECT COUNT(*) FROM personnel p WHERE p.enterprise_id = e.id) AS people,
  (SELECT COUNT(*) FROM personnel p WHERE p.enterprise_id = e.id AND p.user_id IS NOT NULL) AS linked_users,
  (SELECT COUNT(*) FROM business_registrations b WHERE b.enterprise_id = e.id) AS regs FROM enterprises e`;

function enterpriseFields(b) {
  const o = {
    name: str(b.name, 191), short_name: opt(b.shortName, 64), enterprise_type: str(b.type || 'general', 32), industry: opt(b.industry, 128), contact_person: opt(b.contactPerson, 128),
    phone: opt(b.phone, 64), email: email(b.email), address: opt(b.address, 255), country: countryCode(b.country), description: opt(b.description, 4000), registered_on: date(b.registeredOn, 'Registration date'),
    license_no: opt(b.licenseNo, 64), license_from: date(b.licenseFrom, 'License start'), license_to: date(b.licenseTo, 'License end'),
    user_capacity: b.userCapacity === '' || b.userCapacity === null || b.userCapacity === undefined ? null : Number(b.userCapacity),
    erp_enabled: b.erp === false ? 0 : 1, mes_enabled: b.mes === false ? 0 : 1, cps_enabled: b.cps === false ? 0 : 1
  };
  if (!o.name) throw badRequest('Enterprise name is required');
  if (o.user_capacity !== null && (!Number.isInteger(o.user_capacity) || o.user_capacity < 1)) throw badRequest('User capacity must be a positive whole number');
  if (o.license_from && o.license_to && o.license_from > o.license_to) throw badRequest('The license must start before it ends');
  return o;
}

r.get('/enterprises', P('enterprise.view'), wrap(async (req, res) => {
  res.json({ items: (await db.query(enterpriseSelect + ' ORDER BY e.code')).map(presentEnterprise) });
}));

r.get('/enterprises/:id(\\d+)', P('enterprise.view'), wrap(async (req, res) => {
  const e = await db.one(enterpriseSelect + ' WHERE e.id = ?', [req.params.id]);
  if (!e) throw notFound('Enterprise');
  const out = presentEnterprise(e);
  out.stats = {
    byType: (await db.query('SELECT unit_type AS type, COUNT(*) AS n FROM org_units WHERE enterprise_id = ? GROUP BY unit_type', [e.id])).map((x) => ({ type: x.type, count: Number(x.n) })),
    positions: Number((await db.one('SELECT COUNT(*) AS n FROM positions WHERE enterprise_id = ?', [e.id])).n),
    byStatus: (await db.query('SELECT status, COUNT(*) AS n FROM personnel WHERE enterprise_id = ? GROUP BY status', [e.id])).map((x) => ({ status: x.status, count: Number(x.n) })),
    byEmployment: (await db.query('SELECT employment_type AS type, COUNT(*) AS n FROM personnel WHERE enterprise_id = ? GROUP BY employment_type', [e.id])).map((x) => ({ type: x.type, count: Number(x.n) }))
  };
  out.registrationsList = (await db.query('SELECT id, code, name, category, status, version FROM business_registrations WHERE enterprise_id = ? ORDER BY code', [e.id]));
  out.history = await db.query("SELECT id, created_at AS ts, username, action, outcome, details FROM audit_log WHERE resource_type = 'enterprise' AND resource_id = ? ORDER BY id DESC LIMIT 50", [e.code]);
  res.json(out);
}));

r.post('/enterprises', P('enterprise.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const c = code(b.code, 'Enterprise code');
  const o = enterpriseFields(b);
  if (!o.registered_on) o.registered_on = localToday();
  const ins = await dup(() => db.query('INSERT INTO enterprises SET ?', [Object.assign({ code: c, created_by: req.user.username }, o)]));
  await audit.change(req, 'enterprise.create', { resourceType: 'enterprise', resourceId: c });
  res.status(201).json(presentEnterprise(await db.one(enterpriseSelect + ' WHERE e.id = ?', [ins.insertId])));
}));

r.put('/enterprises/:id(\\d+)', P('enterprise.manage'), wrap(async (req, res) => {
  const e = await db.one('SELECT * FROM enterprises WHERE id = ?', [req.params.id]);
  if (!e) throw notFound('Enterprise');
  const o = enterpriseFields(req.body || {});
  await db.query('UPDATE enterprises SET ? WHERE id = ?', [o, e.id]);
  await audit.change(req, 'enterprise.update', { resourceType: 'enterprise', resourceId: e.code });
  res.json(presentEnterprise(await db.one(enterpriseSelect + ' WHERE e.id = ?', [e.id])));
}));

r.post('/enterprises/:id(\\d+)/:action(enable|disable)', P('enterprise.manage'), wrap(async (req, res) => {
  const e = await db.one('SELECT * FROM enterprises WHERE id = ?', [req.params.id]);
  if (!e) throw notFound('Enterprise');
  await db.query('UPDATE enterprises SET status = ? WHERE id = ?', [req.params.action === 'enable' ? 'active' : 'disabled', e.id]);
  await audit.change(req, 'enterprise.' + req.params.action, { resourceType: 'enterprise', resourceId: e.code });
  res.json({ ok: true });
}));

r.delete('/enterprises/:id(\\d+)', P('enterprise.manage'), wrap(async (req, res) => {
  const e = await db.one(enterpriseSelect + ' WHERE e.id = ?', [req.params.id]);
  if (!e) throw notFound('Enterprise');
  const p = presentEnterprise(e);
  if (p.units || p.personnel || p.registrations) throw conflict('Enterprise ' + e.code + ' still has ' + p.units + ' organization unit(s), ' + p.personnel + ' person(s) and ' + p.registrations + ' business registration(s)');
  await db.transaction(async (tx) => { await tx.query('DELETE FROM positions WHERE enterprise_id = ?', [e.id]); await tx.query('DELETE FROM enterprises WHERE id = ?', [e.id]); });
  await audit.change(req, 'enterprise.delete', { resourceType: 'enterprise', resourceId: e.code });
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- organization structure
function presentUnit(u) {
  return { id: u.id, enterpriseId: u.enterprise_id, parentId: u.parent_id, code: u.code, name: u.name, type: u.unit_type, manager: u.manager, description: u.description,
    sortOrder: u.sort_order, status: u.status, personnel: Number(u.people || 0), positions: Number(u.pos || 0), createdAt: u.created_at, updatedAt: u.updated_at };
}
function presentPosition(p) { return { id: p.id, enterpriseId: p.enterprise_id, unitId: p.org_unit_id, code: p.code, name: p.name, description: p.description, personnel: Number(p.people || 0) }; }

r.get('/enterprises/:id(\\d+)/org', P('enterprise.view'), wrap(async (req, res) => {
  const e = await db.one('SELECT id, code, name FROM enterprises WHERE id = ?', [req.params.id]);
  if (!e) throw notFound('Enterprise');
  const units = await db.query(`SELECT u.*, (SELECT COUNT(*) FROM personnel p WHERE p.org_unit_id = u.id) AS people, (SELECT COUNT(*) FROM positions x WHERE x.org_unit_id = u.id) AS pos
    FROM org_units u WHERE u.enterprise_id = ? ORDER BY u.sort_order, u.name`, [e.id]);
  const positions = await db.query('SELECT p.*, (SELECT COUNT(*) FROM personnel x WHERE x.position_id = p.id) AS people FROM positions p WHERE p.enterprise_id = ? ORDER BY p.name', [e.id]);
  res.json({ enterprise: e, units: units.map(presentUnit), positions: positions.map(presentPosition) });
}));

async function unitFields(b, enterpriseId, selfId) {
  const o = { name: str(b.name, 191), unit_type: UNIT_TYPES.indexOf(b.type) >= 0 ? b.type : 'department', manager: opt(b.manager, 128), description: opt(b.description, 4000),
    sort_order: Number(b.sortOrder) || 0, status: b.status === 'inactive' ? 'inactive' : 'active', parent_id: idOrNull(b.parentId) };
  if (!o.name) throw badRequest('Name is required');
  if (b.type !== undefined && b.type !== null && b.type !== '' && UNIT_TYPES.indexOf(b.type) < 0) throw badRequest('Unknown unit type ' + b.type + ' (' + UNIT_TYPES.join(', ') + ')');
  if (o.parent_id !== null) {
    const parent = await db.one('SELECT id, enterprise_id FROM org_units WHERE id = ?', [o.parent_id]);
    if (!parent || parent.enterprise_id !== enterpriseId) throw badRequest('The parent unit belongs to another enterprise');
    // Moving a unit below itself or one of its descendants would cut the tree.
    if (selfId) {
      let cur = parent.id; const seen = new Set();
      while (cur) {
        if (cur === selfId) throw badRequest('A unit cannot be moved below itself or one of its sub-units');
        if (seen.has(cur)) break; seen.add(cur);
        const row = await db.one('SELECT parent_id FROM org_units WHERE id = ?', [cur]);
        cur = row ? row.parent_id : null;
      }
    }
  }
  return o;
}

r.post('/org-units', P('enterprise.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const e = await db.one('SELECT id, code FROM enterprises WHERE id = ?', [Number(b.enterpriseId)]);
  if (!e) throw badRequest('Choose the enterprise');
  const o = await unitFields(b, e.id, null);
  const c = code(b.code, 'Unit code');
  const ins = await dup(() => db.query('INSERT INTO org_units SET ?', [Object.assign({ enterprise_id: e.id, code: c }, o)]));
  await audit.change(req, 'org.unit.create', { resourceType: 'org_unit', resourceId: e.code + '/' + c, details: { type: o.unit_type } });
  res.status(201).json({ id: ins.insertId });
}));

r.put('/org-units/:id(\\d+)', P('enterprise.manage'), wrap(async (req, res) => {
  const u = await db.one('SELECT u.*, e.code AS ecode FROM org_units u JOIN enterprises e ON e.id = u.enterprise_id WHERE u.id = ?', [req.params.id]);
  if (!u) throw notFound('Organization unit');
  const o = await unitFields(req.body || {}, u.enterprise_id, u.id);
  await db.query('UPDATE org_units SET ? WHERE id = ?', [o, u.id]);
  await audit.change(req, u.parent_id !== o.parent_id ? 'org.unit.move' : 'org.unit.update', { resourceType: 'org_unit', resourceId: u.ecode + '/' + u.code });
  res.json({ ok: true });
}));

r.delete('/org-units/:id(\\d+)', P('enterprise.manage'), wrap(async (req, res) => {
  const u = await db.one(`SELECT u.*, e.code AS ecode, (SELECT COUNT(*) FROM org_units c WHERE c.parent_id = u.id) AS children,
    (SELECT COUNT(*) FROM personnel p WHERE p.org_unit_id = u.id) AS people FROM org_units u JOIN enterprises e ON e.id = u.enterprise_id WHERE u.id = ?`, [req.params.id]);
  if (!u) throw notFound('Organization unit');
  if (Number(u.children)) throw conflict(u.name + ' has ' + u.children + ' sub-unit(s); move or delete them first');
  if (Number(u.people)) throw conflict(u.name + ' has ' + u.people + ' person(s); move them first');
  await db.query('DELETE FROM org_units WHERE id = ?', [u.id]);
  await audit.change(req, 'org.unit.delete', { resourceType: 'org_unit', resourceId: u.ecode + '/' + u.code });
  res.json({ ok: true });
}));

async function positionFields(b, enterpriseId) {
  const o = { name: str(b.name, 191), description: opt(b.description, 4000), org_unit_id: idOrNull(b.unitId) };
  if (!o.name) throw badRequest('Name is required');
  if (o.org_unit_id !== null) { const u = await db.one('SELECT enterprise_id FROM org_units WHERE id = ?', [o.org_unit_id]); if (!u || u.enterprise_id !== enterpriseId) throw badRequest('The unit belongs to another enterprise'); }
  return o;
}

r.post('/positions', P('enterprise.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const e = await db.one('SELECT id, code FROM enterprises WHERE id = ?', [Number(b.enterpriseId)]);
  if (!e) throw badRequest('Choose the enterprise');
  const c = code(b.code, 'Position code');
  const o = await positionFields(b, e.id);
  const ins = await dup(() => db.query('INSERT INTO positions SET ?', [Object.assign({ enterprise_id: e.id, code: c }, o)]));
  await audit.change(req, 'org.position.create', { resourceType: 'position', resourceId: e.code + '/' + c });
  res.status(201).json({ id: ins.insertId });
}));

r.put('/positions/:id(\\d+)', P('enterprise.manage'), wrap(async (req, res) => {
  const p = await db.one('SELECT p.*, e.code AS ecode FROM positions p JOIN enterprises e ON e.id = p.enterprise_id WHERE p.id = ?', [req.params.id]);
  if (!p) throw notFound('Position');
  await db.query('UPDATE positions SET ? WHERE id = ?', [await positionFields(req.body || {}, p.enterprise_id), p.id]);
  await audit.change(req, 'org.position.update', { resourceType: 'position', resourceId: p.ecode + '/' + p.code });
  res.json({ ok: true });
}));

r.delete('/positions/:id(\\d+)', P('enterprise.manage'), wrap(async (req, res) => {
  const p = await db.one('SELECT p.*, e.code AS ecode, (SELECT COUNT(*) FROM personnel x WHERE x.position_id = p.id) AS people FROM positions p JOIN enterprises e ON e.id = p.enterprise_id WHERE p.id = ?', [req.params.id]);
  if (!p) throw notFound('Position');
  if (Number(p.people)) throw conflict(p.name + ' is held by ' + p.people + ' person(s)');
  await db.query('DELETE FROM positions WHERE id = ?', [p.id]);
  await audit.change(req, 'org.position.delete', { resourceType: 'position', resourceId: p.ecode + '/' + p.code });
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- personnel
const EMPLOYMENT = ['full-time', 'part-time', 'contract', 'temporary', 'intern'];
const PERSON_STATUS = ['active', 'leave', 'left'];
function presentPerson(p) {
  return { id: p.id, enterpriseId: p.enterprise_id, enterpriseCode: p.ecode, employeeNo: p.employee_no, name: p.full_name, unitId: p.org_unit_id, unitName: p.unit_name,
    positionId: p.position_id, positionName: p.position_name, userId: p.user_id, username: p.username, employmentType: p.employment_type, hireDate: ymd(p.hire_date),
    phone: p.phone, email: p.email, status: p.status, notes: p.notes, createdAt: p.created_at, updatedAt: p.updated_at };
}
const personSelect = `SELECT p.*, e.code AS ecode, u.name AS unit_name, x.name AS position_name, us.username FROM personnel p JOIN enterprises e ON e.id = p.enterprise_id
  LEFT JOIN org_units u ON u.id = p.org_unit_id LEFT JOIN positions x ON x.id = p.position_id LEFT JOIN users us ON us.id = p.user_id`;

async function personFields(b, enterpriseId, q) {
  const one = q ? q.one : db.one;
  const o = { full_name: str(b.name, 128), org_unit_id: idOrNull(b.unitId), position_id: idOrNull(b.positionId), user_id: idOrNull(b.userId),
    employment_type: EMPLOYMENT.indexOf(b.employmentType) >= 0 ? b.employmentType : 'full-time', hire_date: date(b.hireDate, 'Hire date'),
    phone: opt(b.phone, 64), email: email(b.email), status: PERSON_STATUS.indexOf(b.status) >= 0 ? b.status : 'active', notes: opt(b.notes, 4000) };
  if (!o.full_name) throw badRequest('Name is required');
  if (o.org_unit_id !== null) { const u = await one('SELECT enterprise_id FROM org_units WHERE id = ?', [o.org_unit_id]); if (!u || u.enterprise_id !== enterpriseId) throw badRequest('The department belongs to another enterprise'); }
  if (o.position_id !== null) { const x = await one('SELECT enterprise_id FROM positions WHERE id = ?', [o.position_id]); if (!x || x.enterprise_id !== enterpriseId) throw badRequest('The position belongs to another enterprise'); }
  if (o.user_id !== null && !(await one('SELECT id FROM users WHERE id = ?', [o.user_id]))) throw badRequest('User account not found');
  return o;
}
async function dupPerson(fn) {
  try { return await fn(); } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') throw conflict(/uq_personnel_user/.test(e.message) ? 'That user account is already linked to another person' : 'The employee number is already used');
    throw e;
  }
}

r.get('/personnel', P('enterprise.view'), wrap(async (req, res) => {
  const where = []; const args = [];
  if (req.query.enterpriseId) { where.push('p.enterprise_id = ?'); args.push(Number(req.query.enterpriseId)); }
  if (req.query.unitId) { where.push('p.org_unit_id = ?'); args.push(Number(req.query.unitId)); }
  if (req.query.q) { const s = '%' + req.query.q + '%'; where.push('(p.full_name LIKE ? OR p.employee_no LIKE ? OR us.username LIKE ?)'); args.push(s, s, s); }
  const rows = await db.query(personSelect + (where.length ? ' WHERE ' + where.join(' AND ') : '') + ' ORDER BY p.employee_no LIMIT 5000', args);
  res.json({ items: rows.map(presentPerson) });
}));

r.post('/personnel', P('personnel.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const e = await db.one('SELECT id, code FROM enterprises WHERE id = ?', [Number(b.enterpriseId)]);
  if (!e) throw badRequest('Choose the enterprise');
  const no = code(b.employeeNo, 'Employee number');
  const o = await personFields(b, e.id);
  const ins = await dupPerson(() => db.query('INSERT INTO personnel SET ?', [Object.assign({ enterprise_id: e.id, employee_no: no }, o)]));
  await audit.change(req, 'personnel.create', { resourceType: 'personnel', resourceId: e.code + '/' + no });
  res.status(201).json(presentPerson(await db.one(personSelect + ' WHERE p.id = ?', [ins.insertId])));
}));

r.put('/personnel/:id(\\d+)', P('personnel.manage'), wrap(async (req, res) => {
  const p = await db.one(personSelect + ' WHERE p.id = ?', [req.params.id]);
  if (!p) throw notFound('Person');
  const o = await personFields(req.body || {}, p.enterprise_id);
  await dupPerson(() => db.query('UPDATE personnel SET ? WHERE id = ?', [o, p.id]));
  await audit.change(req, 'personnel.update', { resourceType: 'personnel', resourceId: p.ecode + '/' + p.employee_no, details: p.user_id !== o.user_id ? { userId: o.user_id } : undefined });
  res.json(presentPerson(await db.one(personSelect + ' WHERE p.id = ?', [p.id])));
}));

r.delete('/personnel/:id(\\d+)', P('personnel.manage'), wrap(async (req, res) => {
  const p = await db.one(personSelect + ' WHERE p.id = ?', [req.params.id]);
  if (!p) throw notFound('Person');
  await db.query('DELETE FROM personnel WHERE id = ?', [p.id]);
  await audit.change(req, 'personnel.delete', { resourceType: 'personnel', resourceId: p.ecode + '/' + p.employee_no });
  res.json({ ok: true });
}));

// Bulk import (CSV parsed by the IDE): rows are matched by employee number; all rows succeed or none are kept.
r.post('/personnel/import', P('personnel.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const e = await db.one('SELECT id, code FROM enterprises WHERE id = ?', [Number(b.enterpriseId)]);
  if (!e) throw badRequest('Choose the enterprise');
  const rows = Array.isArray(b.rows) ? b.rows : [];
  if (!rows.length || rows.length > 5000) throw badRequest('Import 1 to 5000 rows');
  const units = await db.query('SELECT id, code, name FROM org_units WHERE enterprise_id = ?', [e.id]);
  const positions = await db.query('SELECT id, code, name FROM positions WHERE enterprise_id = ?', [e.id]);
  const users = await db.query('SELECT id, username FROM users');
  const find = (list, v, k) => { if (!v) return null; const s = String(v).trim().toLowerCase(); const x = list.find((i) => String(i.code || '').toLowerCase() === s || String(i[k] || '').toLowerCase() === s); return x ? x.id : undefined; };
  const errors = []; let created = 0; let updated = 0;
  await db.transaction(async (tx) => {
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i] || {}; const at = 'Row ' + (i + 2) + ': ';
      try {
        const unitId = find(units, row.department || row.unit, 'name'); const positionId = find(positions, row.position, 'name'); const userId = find(users, row.username, 'username');
        if (unitId === undefined) throw badRequest('unknown department ' + (row.department || row.unit));
        if (positionId === undefined) throw badRequest('unknown position ' + row.position);
        if (userId === undefined) throw badRequest('unknown user ' + row.username);
        const no = code(row.employeeNo, 'Employee number');
        const o = await personFields(Object.assign({}, row, { unitId, positionId, userId }), e.id, tx);
        const ex = await tx.one('SELECT id FROM personnel WHERE enterprise_id = ? AND employee_no = ?', [e.id, no]);
        if (ex) { await dupPerson(() => tx.query('UPDATE personnel SET ? WHERE id = ?', [o, ex.id])); updated++; }
        else { await dupPerson(() => tx.query('INSERT INTO personnel SET ?', [Object.assign({ enterprise_id: e.id, employee_no: no }, o)])); created++; }
      } catch (err) { errors.push(at + err.message); }
    }
    if (errors.length) throw new HttpError(400, errors.length + ' row(s) have errors; nothing was imported', errors.slice(0, 50));
  });
  await audit.change(req, 'personnel.import', { resourceType: 'enterprise', resourceId: e.code, details: { created, updated } });
  res.json({ created, updated });
}));

// ---------------------------------------------------------------- business registrations
function presentRegistration(x) {
  return { id: x.id, code: x.code, name: x.name, category: x.category, version: x.version, status: x.status, description: x.description, enterpriseId: x.enterprise_id,
    enterpriseCode: x.ecode || null, projectCode: x.project_code, modules: db.parse(x.modules, []), settings: db.parse(x.settings, {}), accessRoles: db.parse(x.access_roles, []),
    createdBy: x.created_by, createdAt: x.created_at, updatedAt: x.updated_at };
}
const regSelect = 'SELECT b.*, e.code AS ecode FROM business_registrations b LEFT JOIN enterprises e ON e.id = b.enterprise_id';

async function registrationFields(b) {
  const o = { name: str(b.name, 191), category: CATEGORIES.indexOf(b.category) >= 0 ? b.category : 'common', version: str(b.version || '1.0.0', 32), description: opt(b.description, 4000),
    enterprise_id: idOrNull(b.enterpriseId), project_code: opt(b.projectCode, 100) };
  if (!o.name) throw badRequest('Business name is required');
  if (!/^\d+\.\d+(\.\d+)?$/.test(o.version)) throw badRequest('Version must look like 1.0 or 1.0.0');
  if (o.enterprise_id !== null && !(await db.one('SELECT id FROM enterprises WHERE id = ?', [o.enterprise_id]))) throw badRequest('Enterprise not found');
  if (o.project_code && !(await db.one('SELECT id FROM business_projects WHERE code = ?', [o.project_code]))) throw badRequest('Business project ' + o.project_code + ' does not exist');
  const modules = Array.isArray(b.modules) ? b.modules : [];
  if (modules.length > 100) throw badRequest('At most 100 modules');
  const seen = new Set();
  o.modules = JSON.stringify(modules.map((m) => {
    const mc = code(m && m.code, 'Module code'); if (seen.has(mc)) throw badRequest('Duplicate module ' + mc); seen.add(mc);
    const name = str(m.name, 128); if (!name) throw badRequest('Module ' + mc + ' needs a name');
    return { code: mc, name, enabled: m.enabled !== false, icon: opt(m.icon, 32) };
  }));
  const settings = b.settings && typeof b.settings === 'object' && !Array.isArray(b.settings) ? b.settings : {};
  if (JSON.stringify(settings).length > 50000) throw badRequest('Settings are too large');
  o.settings = JSON.stringify(settings);
  const roles = Array.isArray(b.accessRoles) ? b.accessRoles.map(String) : [];
  const known = (await db.query('SELECT code FROM roles')).map((x) => x.code);
  const unknown = roles.filter((x) => known.indexOf(x) < 0);
  if (unknown.length) throw badRequest('Unknown roles: ' + unknown.join(', '));
  o.access_roles = JSON.stringify(roles);
  return o;
}

r.get('/business', P('business.view'), wrap(async (req, res) => {
  res.json({ items: (await db.query(regSelect + ' ORDER BY b.code')).map(presentRegistration) });
}));

r.get('/business/:id(\\d+)', P('business.view'), wrap(async (req, res) => {
  const x = await db.one(regSelect + ' WHERE b.id = ?', [req.params.id]);
  if (!x) throw notFound('Business registration');
  const out = presentRegistration(x);
  out.project = x.project_code ? await db.one('SELECT id, code, name, status, version, domain, deployed_at AS deployedAt FROM business_projects WHERE code = ?', [x.project_code]) : null;
  out.packages = x.project_code ? (await db.query('SELECT id, name, version, status, installed_at AS installedAt, created_at AS createdAt FROM business_packages WHERE project_code = ? ORDER BY id DESC', [x.project_code])) : [];
  out.roles = (await db.query('SELECT r.code, r.name, (SELECT COUNT(DISTINCT ur.user_id) FROM ' + require('../security/roles-sql').EFFECTIVE_ROLES + ' ur WHERE ur.role_id = r.id) AS users FROM roles r')).filter((r0) => out.accessRoles.indexOf(r0.code) >= 0).map((r0) => ({ code: r0.code, name: r0.name, users: Number(r0.users) }));
  out.history = await db.query("SELECT id, created_at AS ts, username, action, outcome FROM audit_log WHERE resource_type = 'business' AND resource_id = ? ORDER BY id DESC LIMIT 50", [x.code]);
  res.json(out);
}));

r.post('/business', P('business.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const c = code(b.code, 'Business code');
  const o = await registrationFields(b);
  const ins = await dup(() => db.query('INSERT INTO business_registrations SET ?', [Object.assign({ code: c, status: 'active', created_by: req.user.username }, o)]));
  access.invalidate();
  await audit.change(req, 'business.register', { resourceType: 'business', resourceId: c, details: { category: o.category } });
  res.status(201).json(presentRegistration(await db.one(regSelect + ' WHERE b.id = ?', [ins.insertId])));
}));

r.put('/business/:id(\\d+)', P('business.manage'), wrap(async (req, res) => {
  const x = await db.one('SELECT * FROM business_registrations WHERE id = ?', [req.params.id]);
  if (!x) throw notFound('Business registration');
  const o = await registrationFields(req.body || {});
  await db.query('UPDATE business_registrations SET ? WHERE id = ?', [o, x.id]);
  access.invalidate();
  await audit.change(req, 'business.update', { resourceType: 'business', resourceId: x.code });
  res.json(presentRegistration(await db.one(regSelect + ' WHERE b.id = ?', [x.id])));
}));

// Suspending or disabling a business stops its project, so the ECU refuses to run that project's activities.
r.post('/business/:id(\\d+)/:action(activate|suspend|disable)', P('business.manage'), wrap(async (req, res) => {
  const x = await db.one('SELECT * FROM business_registrations WHERE id = ?', [req.params.id]);
  if (!x) throw notFound('Business registration');
  const status = REG_STATUS[req.params.action];
  let projectStopped = false;
  if (status !== 'active' && x.project_code) {
    if (!auth.can(req.user, 'projects.manage')) throw new HttpError(403, 'Stopping project ' + x.project_code + ' needs the projects.manage permission');
    const p = await db.one('SELECT id, status FROM business_projects WHERE code = ?', [x.project_code]);
    if (p && p.status === 'deployed') {
      await db.query("UPDATE business_projects SET status = 'stopped' WHERE id = ?", [p.id]);
      await audit.record(req, 'project.stop', { resourceType: 'project', resourceId: x.project_code, details: { reason: 'business ' + x.code + ' ' + status } });
      projectStopped = true;
    }
  }
  await db.query('UPDATE business_registrations SET status = ? WHERE id = ?', [status, x.id]);
  access.invalidate();
  await audit.change(req, 'business.' + req.params.action, { resourceType: 'business', resourceId: x.code, details: projectStopped ? { projectStopped: x.project_code } : undefined });
  res.json({ ok: true, status, projectStopped });
}));

r.delete('/business/:id(\\d+)', P('business.manage'), wrap(async (req, res) => {
  const x = await db.one('SELECT * FROM business_registrations WHERE id = ?', [req.params.id]);
  if (!x) throw notFound('Business registration');
  if (x.status !== 'disabled') throw conflict('Disable the business before deleting its registration');
  await db.query('DELETE FROM business_registrations WHERE id = ?', [x.id]);
  await audit.change(req, 'business.delete', { resourceType: 'business', resourceId: x.code });
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- CPS device groups
r.get('/device-groups', P('devices.view'), wrap(async (req, res) => {
  const rows = await db.query('SELECT g.*, (SELECT COUNT(*) FROM cps_devices d WHERE d.group_id = g.id) AS devices FROM device_groups g ORDER BY g.name');
  res.json({ items: rows.map((g) => ({ id: g.id, parentId: g.parent_id, code: g.code, name: g.name, description: g.description, isa95Level: g.isa95_level || null, devices: Number(g.devices) })), isa95Levels: require('../iso/isa95').LEVELS });
}));

async function groupFields(b, selfId) {
  const o = { name: str(b.name, 191), description: opt(b.description, 255), parent_id: idOrNull(b.parentId) };
  if (!o.name) throw badRequest('Name is required');
  if (o.parent_id !== null) {
    let cur = o.parent_id; const seen = new Set();
    while (cur) {
      if (cur === selfId) throw badRequest('A group cannot be placed below itself');
      if (seen.has(cur)) break; seen.add(cur);
      const row = await db.one('SELECT parent_id FROM device_groups WHERE id = ?', [cur]);
      if (!row) throw badRequest('Parent group not found');
      cur = row.parent_id;
    }
  }
  // IEC 62264-1 equipment hierarchy level (site, area, work centre, work unit), below the level of the group above.
  if (b.isa95Level !== undefined) o.isa95_level = await require('../iso/isa95').checkLevel(b.isa95Level || null, o.parent_id, selfId);
  return o;
}

r.post('/device-groups', P('devices.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const c = code(b.code, 'Group code');
  const ins = await dup(async () => db.query('INSERT INTO device_groups SET ?', [Object.assign({ code: c }, await groupFields(b, null))]));
  await audit.change(req, 'device.group.create', { resourceType: 'device_group', resourceId: c });
  res.status(201).json({ id: ins.insertId });
}));

r.put('/device-groups/:id(\\d+)', P('devices.manage'), wrap(async (req, res) => {
  const g = await db.one('SELECT * FROM device_groups WHERE id = ?', [req.params.id]);
  if (!g) throw notFound('Device group');
  await db.query('UPDATE device_groups SET ? WHERE id = ?', [await groupFields(req.body || {}, g.id), g.id]);
  await audit.change(req, 'device.group.update', { resourceType: 'device_group', resourceId: g.code });
  res.json({ ok: true });
}));

r.delete('/device-groups/:id(\\d+)', P('devices.manage'), wrap(async (req, res) => {
  const g = await db.one('SELECT g.*, (SELECT COUNT(*) FROM device_groups c WHERE c.parent_id = g.id) AS children FROM device_groups g WHERE g.id = ?', [req.params.id]);
  if (!g) throw notFound('Device group');
  if (Number(g.children)) throw conflict('Group ' + g.code + ' has sub-groups');
  await db.query('DELETE FROM device_groups WHERE id = ?', [g.id]); // its devices become ungrouped (ON DELETE SET NULL)
  await audit.change(req, 'device.group.delete', { resourceType: 'device_group', resourceId: g.code });
  res.json({ ok: true });
}));

r.put('/devices/:id(\\d+)/group', P('devices.manage'), wrap(async (req, res) => {
  const d = await db.one('SELECT id, code FROM cps_devices WHERE id = ?', [req.params.id]);
  if (!d) throw notFound('Device');
  const gid = idOrNull((req.body || {}).groupId);
  if (gid !== null && !(await db.one('SELECT id FROM device_groups WHERE id = ?', [gid]))) throw badRequest('Device group not found');
  await db.query('UPDATE cps_devices SET group_id = ? WHERE id = ?', [gid, d.id]);
  await audit.change(req, 'device.group.assign', { resourceType: 'device', resourceId: d.code, details: { groupId: gid } });
  res.json({ ok: true });
}));

module.exports = r;
// Shared with package setup (src/packages/setup.js), so packaged items pass the same checks.
module.exports.registrationFields = registrationFields;
module.exports.businessCode = code;
