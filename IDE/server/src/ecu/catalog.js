'use strict';
// Lookup of executable Business resources (activities, scripts, workflows) with deployment checks.
const db = require('../core/db');

const TABLES = { activity: 'business_activities', script: 'business_scripts', workflow: 'business_workflows' };

async function find(type, ref) {
  const table = TABLES[type];
  if (!table) throw Object.assign(new Error('Unknown target type ' + type), { status: 400 });
  const byId = typeof ref === 'number' || /^\d+$/.test(String(ref));
  const row = await db.one('SELECT t.*, p.code AS project_code, p.status AS project_status FROM ' + table + ' t LEFT JOIN business_projects p ON p.id = t.project_id WHERE ' + (byId ? 't.id = ?' : 't.code = ?'), [byId ? Number(ref) : String(ref)]);
  return row;
}

async function require_(type, ref) {
  const row = await find(type, ref);
  if (!row) throw Object.assign(new Error(type.charAt(0).toUpperCase() + type.slice(1) + ' ' + ref + ' not found'), { status: 404 });
  return row;
}

// Resources that belong to a project can only run while the project is deployed.
function checkRunnable(type, row) {
  if (type === 'activity' && !row.is_enabled) throw Object.assign(new Error('Activity ' + row.code + ' is disabled'), { status: 409 });
  if (row.project_id && row.project_status !== 'deployed') {
    throw Object.assign(new Error('Project ' + row.project_code + ' is not deployed; deploy it before running ' + row.code), { status: 409 });
  }
}

module.exports = { find, require: require_, checkRunnable, TABLES };
