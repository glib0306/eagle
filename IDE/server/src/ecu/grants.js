'use strict';
// Activity grants: permissions an activity lends to the work it does.
// A grant is "permission" or "permission:pattern[,pattern]" where a pattern is a data model table name,
// optionally ending in * ("database.manage:erp_*,mes_order"). A table-scoped grant only covers handlers
// that work on a matching table. Equipment commands and administration can never be granted, so an
// activity cannot let an ordinary user control equipment or change security.
const GRANTABLE = ['database.view', 'database.manage', 'tasks.assign', 'events.publish', 'devices.view', 'messages.broadcast'];
const TABLE_SCOPED = ['database.view', 'database.manage'];
const PATTERN_RE = /^[a-z][a-z0-9_]{0,62}\*?$|^\*$/;

// Returns { grants: [{perm, tables|null}], errors: [] } from a list of grant strings.
function parse(list) {
  const errors = [];
  const out = [];
  if (list === null || list === undefined || list === '') return { grants: out, errors };
  let src = list;
  if (typeof src === 'string') { try { src = JSON.parse(src); } catch (e) { src = String(list).split(/\s*;\s*|\s*\n\s*/); } }
  if (!Array.isArray(src)) return { grants: out, errors: ['Grants must be a list'] };
  if (src.length > 20) errors.push('An activity can have at most 20 grants');
  src.forEach((g) => {
    if (typeof g !== 'string' || !g.trim()) { errors.push('Grant must be a text like database.manage:erp_*'); return; }
    const i = g.indexOf(':');
    const perm = (i < 0 ? g : g.slice(0, i)).trim();
    const scope = i < 0 ? null : g.slice(i + 1).split(',').map((s) => s.trim()).filter(Boolean);
    if (GRANTABLE.indexOf(perm) < 0) { errors.push('Permission ' + perm + ' cannot be granted by an activity (grantable: ' + GRANTABLE.join(', ') + ')'); return; }
    if (scope) {
      if (TABLE_SCOPED.indexOf(perm) < 0) { errors.push('Only ' + TABLE_SCOPED.join(' and ') + ' can be limited to tables'); return; }
      const bad = scope.filter((p) => !PATTERN_RE.test(p));
      if (bad.length || !scope.length) { errors.push('Invalid table pattern in grant ' + g); return; }
    }
    out.push({ perm, tables: scope && scope.indexOf('*') < 0 ? scope : null });
  });
  return { grants: out, errors };
}

function toStrings(grants) { return (grants || []).map((g) => g.perm + (g.tables ? ':' + g.tables.join(',') : '')); }

function tableMatches(pattern, table) {
  return pattern.slice(-1) === '*' ? String(table).indexOf(pattern.slice(0, -1)) === 0 : pattern === table;
}

// True when one of the grants covers perm (and every table in tables, when the permission is table scoped).
function covers(grants, perm, tables) {
  if (!grants || !grants.length) return false;
  const list = tables === undefined || tables === null ? null : [].concat(tables);
  return grants.some((g) => {
    if (g.perm !== perm) return false;
    if (!g.tables) return true;
    if (!list || !list.length) return false; // a table-scoped grant never covers work on unknown tables
    return list.every((t) => g.tables.some((p) => tableMatches(p, t)));
  });
}

function merge(a, b) { return (a || []).concat(b || []); }

module.exports = { GRANTABLE, parse, toStrings, covers, merge };
