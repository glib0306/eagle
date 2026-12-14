'use strict';
// Business application access. A Business Activity whose project is registered as a business application
// (the IDE's Business Registration) with access roles can only be run by users holding one of those roles.
// System administrators are always allowed. The check is made by the ECU for every activity run (also nested
// runs from scripts and workflows), so no client and no Business Script can bypass it.
const db = require('../core/db');

let cache = null;
let cacheAt = 0;
const TTL = 5000;

async function rolesByProject() {
  if (cache && Date.now() - cacheAt < TTL) return cache;
  const rows = await db.query("SELECT project_code, access_roles FROM business_registrations WHERE project_code IS NOT NULL AND status <> 'disabled'");
  const map = new Map();
  rows.forEach((r) => {
    const roles = db.parse(r.access_roles, []);
    if (!Array.isArray(roles) || !roles.length) return;
    const cur = map.get(r.project_code) || new Set();
    roles.forEach((x) => cur.add(String(x)));
    map.set(r.project_code, cur);
  });
  cache = map; cacheAt = Date.now();
  return map;
}

function invalidate() { cache = null; }

// The roles allowed to run activities of a project, or null when the project is not restricted.
async function projectRoles(projectCode) {
  if (!projectCode) return null;
  const set = (await rolesByProject()).get(projectCode);
  return set && set.size ? Array.from(set) : null;
}

function allowedBy(user, roles) {
  if (!roles) return true;
  if (!user) return false;
  if (user.isSystemAdmin) return true;
  return (user.roles || []).some((r) => roles.indexOf(r.code) >= 0);
}

// act: a business_activities row joined with project_code (catalog.find returns it).
async function canRun(user, act) {
  return allowedBy(user, await projectRoles(act.project_code));
}

async function check(user, act) {
  const roles = await projectRoles(act.project_code);
  if (!allowedBy(user, roles)) {
    throw Object.assign(new Error('Activity ' + act.code + ' belongs to business application ' + act.project_code + ', which is restricted to the roles ' + roles.join(', ')), { status: 403, code: 'FORBIDDEN' });
  }
}

module.exports = { canRun, check, projectRoles, allowedBy, invalidate, rolesByProject };
