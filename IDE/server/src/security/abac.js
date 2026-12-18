'use strict';
// Attribute-based access (ABAC) and organisation isolation: access policies that limit the rows of business tables
// by an attribute of the user. A policy applies to users holding one of its roles (no roles: every user) and says
// "the column of the row must equal the user's <attribute>":
//   username       the user's name (e.g. created_by = username: everyone sees only their own rows)
//   enterprise     code of the user's enterprise (Personnel record)          enterprise_id  its number
//   org_unit       code of the user's department / unit                       org_unit_tree  that unit and every unit below it
//   position       code of the user's position                                employee_no    the user's employee number
// Policies only ever narrow (like row access, resources/rowaccess.js): different policies must all hold (AND); a
// user without the attribute (no Personnel record, no unit) sees no rows of the tables a policy covers (strict).
// System administrators are not limited by policies (they keep the whole picture and can repair data).
// A policy covers the tables it names, or every business table with the column.
const db = require('../core/db');
const { httpError: err } = require('../core/errors');

const ATTRIBUTES = ['username', 'enterprise', 'enterprise_id', 'org_unit', 'org_unit_tree', 'position', 'employee_no'];
const COL_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const ROLE_RE = /^[a-z][a-z0-9_]{0,63}$/;
const TTL = 30000;
let policiesCache = null; // { at, list }
const userCache = new Map(); // username -> { at, groups }

function clear() { policiesCache = null; userCache.clear(); }
const csv = (v) => (v ? String(v).split(',').map((x) => x.trim()).filter(Boolean) : []);

function present(r) {
  return { id: r.id, name: r.name, description: r.description || '', roles: csv(r.roles), tables: csv(r.tables), column: r.column_name, attribute: r.attribute,
    enabled: !!r.is_enabled, createdBy: r.created_by, createdAt: r.created_at, updatedBy: r.updated_by, updatedAt: r.updated_at };
}
async function list() { return (await db.query('SELECT * FROM access_policies ORDER BY name')).map(present); }
async function enabled() {
  if (policiesCache && Date.now() - policiesCache.at < TTL) return policiesCache.list;
  const items = (await db.query('SELECT * FROM access_policies WHERE is_enabled = 1 ORDER BY id')).map(present);
  policiesCache = { at: Date.now(), list: items };
  return items;
}

function clean(b, prev) {
  const o = {};
  o.name = String(b.name === undefined ? prev.name : b.name || '').trim();
  if (!o.name || o.name.length > 100) throw err(400, 'The policy needs a name (at most 100 characters)');
  o.description = String(b.description === undefined ? prev.description || '' : b.description || '').slice(0, 1000);
  const roles = b.roles === undefined ? csv(prev.roles) : (Array.isArray(b.roles) ? b.roles : csv(b.roles)).map((x) => String(x).trim()).filter(Boolean);
  roles.forEach((r) => { if (!ROLE_RE.test(r)) throw err(400, 'Role ' + r + ' is not a role code'); });
  o.roles = roles.join(',') || null;
  const tables = b.tables === undefined ? csv(prev.tables) : (Array.isArray(b.tables) ? b.tables : csv(b.tables)).map((x) => String(x).trim()).filter(Boolean);
  tables.forEach((t) => { if (!COL_RE.test(t)) throw err(400, 'Table ' + t + ' is not a table name'); });
  o.tables = tables.join(',') || null;
  o.column_name = String(b.column === undefined ? prev.column_name : b.column || '').trim();
  if (!COL_RE.test(o.column_name)) throw err(400, 'Choose the column the rows are limited by');
  o.attribute = String(b.attribute === undefined ? prev.attribute : b.attribute || '');
  if (ATTRIBUTES.indexOf(o.attribute) < 0) throw err(400, 'The attribute must be one of ' + ATTRIBUTES.join(', '));
  o.is_enabled = (b.enabled === undefined ? (prev.is_enabled === undefined ? 1 : prev.is_enabled) : b.enabled) ? 1 : 0;
  return o;
}
async function row(id) { const r = await db.one('SELECT * FROM access_policies WHERE id = ?', [Number(id) || 0]); if (!r) throw err(404, 'Access policy ' + id + ' not found'); return r; }
async function create(b, actor) {
  const o = clean(b || {}, {});
  if (await db.one('SELECT id FROM access_policies WHERE name = ?', [o.name])) throw err(409, 'An access policy ' + o.name + ' already exists');
  const r = await db.query('INSERT INTO access_policies (name, description, roles, tables, column_name, attribute, is_enabled, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [o.name, o.description, o.roles, o.tables, o.column_name, o.attribute, o.is_enabled, actor, actor]);
  clear(); clearRowAccess();
  return present(await row(r.insertId));
}
async function update(id, b, actor) {
  const prev = await row(id);
  const o = clean(b || {}, prev);
  if (o.name !== prev.name && (await db.one('SELECT id FROM access_policies WHERE name = ? AND id <> ?', [o.name, prev.id]))) throw err(409, 'An access policy ' + o.name + ' already exists');
  await db.query('UPDATE access_policies SET name = ?, description = ?, roles = ?, tables = ?, column_name = ?, attribute = ?, is_enabled = ?, updated_by = ? WHERE id = ?',
    [o.name, o.description, o.roles, o.tables, o.column_name, o.attribute, o.is_enabled, actor, prev.id]);
  clear(); clearRowAccess();
  return present(await row(prev.id));
}
async function remove(id) { const r = await row(id); await db.query('DELETE FROM access_policies WHERE id = ?', [r.id]); clear(); clearRowAccess(); return present(r); }
function clearRowAccess() { try { require('../resources/rowaccess').clear(); } catch (e) { /* not loaded */ } }

// The attributes of a user (from the Personnel record linked to the account) and their roles.
async function attributesOf(username) {
  const u = await db.one(`SELECT u.id, u.username, e.id AS enterprise_id, e.code AS enterprise, ou.id AS unit_id, ou.code AS org_unit, pos.code AS position, p.employee_no
    FROM users u LEFT JOIN personnel p ON p.user_id = u.id LEFT JOIN enterprises e ON e.id = p.enterprise_id
    LEFT JOIN org_units ou ON ou.id = p.org_unit_id LEFT JOIN positions pos ON pos.id = p.position_id WHERE u.username = ?`, [username]);
  if (!u) return null;
  const roles = (await db.query('SELECT r.code FROM ' + require('./roles-sql').EFFECTIVE_ROLES + ' ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ? AND r.is_active = 1', [u.id])).map((x) => x.code);
  let tree = [];
  if (u.unit_id) {
    const units = await db.query('SELECT id, parent_id, code FROM org_units WHERE enterprise_id = ?', [u.enterprise_id]);
    const ids = new Set([u.unit_id]);
    for (let grew = true; grew;) { grew = false; units.forEach((x) => { if (x.parent_id && ids.has(x.parent_id) && !ids.has(x.id)) { ids.add(x.id); grew = true; } }); }
    tree = units.filter((x) => ids.has(x.id)).map((x) => x.code);
  }
  const val = (v) => (v === null || v === undefined || v === '' ? [] : [String(v)]);
  return {
    roles,
    values: { username: [u.username], enterprise: val(u.enterprise), enterprise_id: val(u.enterprise_id), org_unit: val(u.org_unit), org_unit_tree: tree, position: val(u.position), employee_no: val(u.employee_no) },
    shown: { enterprise: u.enterprise || null, org_unit: u.org_unit || null, org_unit_tree: tree, position: u.position || null, employee_no: u.employee_no || null }
  };
}

// The policy restrictions of a user: [{ policy, column, values, tables }] (values may be empty: nothing matches).
async function restrictions(username) {
  if (!username) return [];
  const hit = userCache.get(username);
  if (hit && Date.now() - hit.at < TTL) return hit.groups;
  const pols = await enabled();
  let groups = [];
  if (pols.length) {
    const a = await attributesOf(username);
    if (a && a.roles.indexOf('system_admin') < 0) {
      groups = pols.filter((p) => !p.roles.length || p.roles.some((r) => a.roles.indexOf(r) >= 0))
        .map((p) => ({ policy: p.name, column: p.column, values: a.values[p.attribute] || [], tables: p.tables }));
    }
  }
  userCache.set(username, { at: Date.now(), groups });
  return groups;
}

// What policies mean for one user (for the administrator's preview).
async function explain(username) {
  const a = await attributesOf(username);
  if (!a) throw err(404, 'User ' + username + ' not found');
  userCache.delete(username);
  return { username, roles: a.roles, attributes: a.shown, exempt: a.roles.indexOf('system_admin') >= 0, restrictions: await restrictions(username) };
}

module.exports = { ATTRIBUTES, list, create, update, remove, restrictions, explain, clear, attributesOf };
