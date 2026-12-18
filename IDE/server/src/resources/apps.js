'use strict';
// Applications (resource kind "app"): what the Eagle App Runtime shows to end users. One definition is run
// unchanged as a web application served by Eagle Engine, and as a Windows exe (the same runtime).
//
// content: {
//   title, domain: erp|mes|cps|common, description, home: <screen id>, branding: { color, logo (data URL), company },
//   screens: [{ id, title, icon, type, ... }]
//     table      { table, columns?: [col], filters?: [...], orderBy?, desc?, create?, edit?, delete?, pageSize?,
//                  board?: { column, title? } (cards in a column per value; dragging a card changes the value),
//                  calendar?: { column (a date or date-time), title? } (a month of rows by that date) }
//                list, search, detail and edit screens generated from the data model
//     form       { form: <form resource code> }         dashboard | report | map | spreadsheet | scene { resource: <code> }
//     activity   { activity: <code> }                   tasks | messages   (the user's task inbox / messages)
//     catalog    every Business Activity the user may run  history  the user's own runs (cancel, run again)
//   menu: [{ label, icon, screens: [screen id] }]        (default: one group per screen type)
//   offline: { enabled, conflict, tables: [{ table, filters?, edit?, conflict? }], activities: [code] }
//     conflict (SRS CLI-001 resolution policy, the application's and per table): ask (default: the user decides on the
//     Sync screen), server (the server's row is kept), device (the device's change is applied), merge (the device's
//     values are applied except for columns changed on the server meanwhile).
//   read: [table]                                         (more tables its dashboards, reports and forms read)
//   selfService: { enabled, share?, permission? }        users make their own dashboards, reports and maps from the
//                tables they may read (share: they may also share them with the application's users)
// }
// Any screen (and offline table) can name a permission: users without it get neither the screen nor the rights it
// gives. Packages declare their own permissions (contents.setup.permissions) for this and for activities.
// The tables a definition lets its users read or change are the app's rights: users need only the app's access
// role, never database permissions. Whoever saves or installs the definition must hold those rights (no escalation).
const db = require('../core/db');

const DOMAINS = ['erp', 'mes', 'cps', 'common'];
const TYPES = ['table', 'form', 'dashboard', 'report', 'map', 'spreadsheet', 'scene', 'activity', 'tasks', 'messages', 'catalog', 'history', 'alarms', 'controls', 'predict'];
const RESOURCE_TYPES = ['dashboard', 'report', 'map', 'spreadsheet', 'scene'];
const ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const TABLE_RE = /^[a-z][a-z0-9_]{0,59}$/;
const CONFLICT_POLICIES = ['ask', 'server', 'device', 'merge'];
const CODE_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const PERM_RE = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_.]*$/;

function validate(c) {
  const errors = [];
  if (!c.title || typeof c.title !== 'string') errors.push('The application needs a title');
  if (c.domain !== undefined && DOMAINS.indexOf(c.domain) < 0) errors.push('Domain must be one of ' + DOMAINS.join(', '));
  if (c.branding !== undefined) {
    const b = c.branding;
    if (!b || typeof b !== 'object') errors.push('branding must be an object');
    else {
      if (b.color !== undefined && !COLOR_RE.test(b.color)) errors.push('Brand color must look like #1f6fb2');
      if (b.logo !== undefined && !(typeof b.logo === 'string' && /^data:image\/(png|jpeg|svg\+xml);base64,/.test(b.logo) && b.logo.length < 300000)) errors.push('Logo must be a PNG, JPEG or SVG data URL under 220 KB');
    }
  }
  if (!Array.isArray(c.screens) || !c.screens.length) { errors.push('The application needs at least one screen'); return errors; }
  const ids = new Set();
  c.screens.forEach((s, i) => {
    const w = 'Screen #' + (i + 1);
    if (!s || !ID_RE.test(s.id || '')) { errors.push(w + ': id must start with a letter (letters, digits, _ -)'); return; }
    if (ids.has(s.id)) errors.push(w + ': duplicate id ' + s.id);
    ids.add(s.id);
    if (TYPES.indexOf(s.type) < 0) { errors.push(s.id + ': type must be one of ' + TYPES.join(', ')); return; }
    if (s.type === 'table') {
      if (!TABLE_RE.test(s.table || '')) errors.push(s.id + ': choose a data model table');
      if (s.columns !== undefined && !(Array.isArray(s.columns) && s.columns.every((x) => typeof x === 'string'))) errors.push(s.id + ': columns must be a list of column names');
      if (s.filters !== undefined && !Array.isArray(s.filters)) errors.push(s.id + ': filters must be a list');
      if (s.pageSize !== undefined && !(Number.isInteger(s.pageSize) && s.pageSize >= 5 && s.pageSize <= 500)) errors.push(s.id + ': page size must be 5-500');
      [['board', 'Board'], ['calendar', 'Calendar']].forEach(([k, what]) => {
        const v = s[k];
        if (v === undefined || v === null) return;
        if (typeof v !== 'object' || Array.isArray(v)) { errors.push(s.id + ': ' + k + ' must be an object'); return; }
        if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(v.column || '')) errors.push(s.id + ': ' + what + ' needs the column it is ' + (k === 'board' ? 'grouped' : 'placed') + ' by');
        if (v.title !== undefined && v.title !== '' && !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(v.title)) errors.push(s.id + ': ' + what + ' title must be a column');
      });
    }
    if (s.type === 'form' && !CODE_RE.test(s.form || '')) errors.push(s.id + ': choose a form');
    if (RESOURCE_TYPES.indexOf(s.type) >= 0 && !CODE_RE.test(s.resource || '')) errors.push(s.id + ': choose a ' + s.type);
    if (s.type === 'activity' && !CODE_RE.test(s.activity || '')) errors.push(s.id + ': choose a Business Activity');
    if ((s.type === 'alarms' || s.type === 'controls') && s.program !== undefined && s.program !== '' && !CODE_RE.test(String(s.program))) errors.push(s.id + ': program must be a CPS program code');
    if (s.type === 'predict' && !/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(String(s.model || ''))) errors.push(s.id + ': choose a prediction model');
    if (s.permission !== undefined && s.permission !== '' && !PERM_RE.test(String(s.permission))) errors.push(s.id + ': permission must be a permission code such as farm.harvest');
  });
  if (c.home !== undefined && !ids.has(c.home)) errors.push('Home screen ' + c.home + ' does not exist');
  if (c.menu !== undefined) {
    if (!Array.isArray(c.menu)) errors.push('menu must be a list of groups');
    else c.menu.forEach((g, i) => {
      if (!g || !g.label) errors.push('Menu group #' + (i + 1) + ' needs a label');
      (g && Array.isArray(g.screens) ? g.screens : []).forEach((id) => { if (!ids.has(id)) errors.push('Menu group ' + (g.label || i + 1) + ': unknown screen ' + id); });
    });
  }
  if (c.selfService !== undefined) {
    const s = c.selfService;
    if (!s || typeof s !== 'object' || Array.isArray(s)) errors.push('selfService must be an object');
    else if (s.permission !== undefined && s.permission !== '' && !PERM_RE.test(String(s.permission))) errors.push('Self-service permission must be a permission code');
  }
  if (c.read !== undefined && !(Array.isArray(c.read) && c.read.every((t) => TABLE_RE.test(t || '')))) errors.push('read must be a list of data model tables');
  if (c.offline !== undefined) {
    const o = c.offline;
    if (!o || typeof o !== 'object') errors.push('offline must be an object');
    else {
      if (o.conflict !== undefined && CONFLICT_POLICIES.indexOf(o.conflict) < 0) errors.push('offline.conflict must be ' + CONFLICT_POLICIES.join(', '));
      (Array.isArray(o.tables) ? o.tables : []).forEach((t) => {
        if (t && t.conflict !== undefined && CONFLICT_POLICIES.indexOf(t.conflict) < 0) errors.push('Offline table ' + t.table + ': conflict must be ' + CONFLICT_POLICIES.join(', '));
        if (!t || !TABLE_RE.test(t.table || '')) errors.push('Offline table ' + (t && t.table) + ' is invalid');
        else if (t.permission !== undefined && t.permission !== '' && !PERM_RE.test(String(t.permission))) errors.push('Offline table ' + t.table + ': permission is not a permission code');
      });
      (Array.isArray(o.activities) ? o.activities : []).forEach((a) => { if (!CODE_RE.test(a || '')) errors.push('Offline activity ' + a + ' is invalid'); });
    }
  }
  return errors;
}

// Whether a user may use a screen or offline table (can: the user's permission check; omitted = everyone).
function permitted(x, can) { return !x || !x.permission || !can || can(String(x.permission)); }

// Tables the application reads and changes, from its table screens and offline tables, for a user when `can` is given.
function rights(c, can) {
  const read = new Set(); const create = new Set(); const edit = new Set(); const del = new Set();
  (c.screens || []).filter((s) => s && s.type === 'table' && permitted(s, can)).forEach((s) => {
    read.add(s.table);
    if (s.create) create.add(s.table);
    if (s.edit) edit.add(s.table);
    if (s.delete) del.add(s.table);
  });
  (Array.isArray(c.read) ? c.read : []).forEach((t) => read.add(t));
  const off = c.offline && c.offline.enabled ? c.offline.tables || [] : [];
  off.filter((t) => permitted(t, can)).forEach((t) => { read.add(t.table); if (t.edit) { create.add(t.table); edit.add(t.table); } });
  return { read: Array.from(read), create: Array.from(create), edit: Array.from(edit), delete: Array.from(del) };
}

// Permissions needed to save or install the definition.
function requiredPermissions(c) {
  const r = rights(c || {});
  const need = [];
  if (r.read.length) need.push('database.view');
  if (r.create.length || r.edit.length || r.delete.length) need.push('database.manage');
  return need;
}

async function find(code) {
  return db.one("SELECT r.*, p.code AS project_code, p.status AS project_status FROM business_resources r LEFT JOIN business_projects p ON p.id = r.project_id WHERE r.kind = 'app' AND r.code = ?", [code]);
}

module.exports = { TYPES, DOMAINS, CONFLICT_POLICIES, validate, rights, permitted, requiredPermissions, find };
