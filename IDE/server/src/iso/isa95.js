'use strict';
// IEC 62264-1 (ISA-95) equipment hierarchy and functional levels.
// Equipment hierarchy: Enterprise (the enterprise record) > Site > Area > Work centre > Work unit; the devices
// (controllers, sensors, actuators) are the control equipment below. Device groups carry their level; a level must lie
// below the level of the group above it. Functional hierarchy: ERP = Level 4 (business planning and logistics),
// MES = Level 3 (manufacturing operations management), CPS = Levels 2-0 (control, sensing, the process).
const db = require('../core/db');
const { HttpError } = require('../core/errors');

const LEVELS = [
  { id: 'site', name: 'Site', rank: 1 },
  { id: 'area', name: 'Area', rank: 2 },
  { id: 'work_center', name: 'Work centre', rank: 3 },
  { id: 'work_unit', name: 'Work unit', rank: 4 }
];
const rank = (l) => { const x = LEVELS.find((y) => y.id === l); return x ? x.rank : 0; };
const FUNCTIONAL = { erp: 'Level 4 · Business planning & logistics', mes: 'Level 3 · Manufacturing operations management', cps: 'Levels 2-0 · Monitoring, control and the process', common: 'Shared' };

// Checks a group's level against the group above it and the groups below it (selfId null for a new group).
async function checkLevel(level, parentId, selfId) {
  if (level === null || level === undefined || level === '') return null;
  if (!rank(level)) throw new HttpError(400, 'ISA-95 level must be one of ' + LEVELS.map((l) => l.id).join(', '));
  let cur = parentId;
  while (cur) { // the nearest classified group above
    const p = await db.one('SELECT id, parent_id, name, isa95_level FROM device_groups WHERE id = ?', [cur]);
    if (!p) break;
    if (p.isa95_level) {
      if (rank(p.isa95_level) >= rank(level)) throw new HttpError(400, 'A ' + LEVELS.find((l) => l.id === level).name + ' cannot be placed in ' + p.name + ', a ' + LEVELS.find((l) => l.id === p.isa95_level).name + ' (IEC 62264-1: each level lies below the one above it)');
      break;
    }
    cur = p.parent_id;
  }
  if (selfId) { // the nearest classified groups below (through unclassified folders)
    let layer = [selfId]; const seen = new Set(layer);
    while (layer.length) {
      const kids = await db.query('SELECT id, name, isa95_level FROM device_groups WHERE parent_id IN (?)', [layer]);
      const bad = kids.find((k) => k.isa95_level && rank(k.isa95_level) <= rank(level));
      if (bad) throw new HttpError(400, bad.name + ' below this group is a ' + LEVELS.find((l) => l.id === bad.isa95_level).name + ', which cannot lie below a ' + LEVELS.find((l) => l.id === level).name);
      layer = kids.filter((k) => !k.isa95_level && !seen.has(k.id)).map((k) => k.id);
      layer.forEach((x) => seen.add(x));
    }
  }
  return level;
}

async function checks() {
  const S = 'IEC 62264';
  const out = [];
  const c = (clause, id, title, status, detail, evidence) => out.push({ id, standard: S, clause, title, status, detail, evidence: evidence || null });
  const groups = await db.query('SELECT id, parent_id, code, name, isa95_level FROM device_groups');
  const byId = {}; groups.forEach((g) => { byId[g.id] = g; });
  const classified = groups.filter((g) => g.isa95_level);
  const counts = {}; LEVELS.forEach((l) => { counts[l.id] = classified.filter((g) => g.isa95_level === l.id).length; });
  c('IEC 62264-1 5.3', 'equipment-hierarchy', 'Equipment hierarchy model', !groups.length ? 'warn' : classified.length === groups.length ? 'pass' : 'warn',
    !groups.length ? 'No device groups yet: model sites, areas, work centres and work units as device groups in Hardware Integration'
      : classified.length + ' of ' + groups.length + ' device group(s) have their ISA-95 level: ' + LEVELS.map((l) => counts[l.id] + ' ' + l.name.toLowerCase() + (counts[l.id] === 1 ? '' : 's')).join(', '),
    { groups: groups.length, classified: classified.length, levels: counts });
  const wrong = [];
  classified.forEach((g) => {
    let p = g.parent_id ? byId[g.parent_id] : null;
    while (p && !p.isa95_level) p = p.parent_id ? byId[p.parent_id] : null;
    if (p && rank(p.isa95_level) >= rank(g.isa95_level)) wrong.push(g.code + ' in ' + p.code);
  });
  c('IEC 62264-1 5.3', 'hierarchy-order', 'Consistent hierarchy levels', wrong.length ? 'fail' : 'pass', wrong.length ? 'Levels out of order: ' + wrong.join(', ') : 'Every level lies below the level above it', wrong.length ? { outOfOrder: wrong } : null);
  const devs = await db.query('SELECT id, code, group_id FROM cps_devices');
  const placed = devs.filter((d) => {
    let g = d.group_id ? byId[d.group_id] : null;
    while (g) { if (g.isa95_level === 'work_unit' || g.isa95_level === 'work_center') return true; g = g.parent_id ? byId[g.parent_id] : null; }
    return false;
  });
  c('IEC 62264-1 5.3', 'equipment-placement', 'Control equipment placed in work centres or units', !devs.length ? 'info' : placed.length === devs.length ? 'pass' : 'warn',
    !devs.length ? 'No devices registered' : placed.length + ' of ' + devs.length + ' device(s) belong to a work centre or work unit' + (placed.length < devs.length ? '; place the rest so their data and KPIs roll up the hierarchy' : ''),
    { devices: devs.length, placed: placed.length, unplaced: devs.filter((d) => placed.indexOf(d) < 0).map((d) => d.code).slice(0, 50) });
  const dom = await db.query('SELECT domain, COUNT(*) AS n FROM business_activities GROUP BY domain');
  const fn = {}; dom.forEach((d) => { fn[d.domain] = Number(d.n); });
  c('IEC 62264-1 5.2', 'functional-levels', 'Functional hierarchy (Levels 4, 3, 2-0)', 'info',
    'Activities by level: ' + ['erp', 'mes', 'cps'].map((d) => FUNCTIONAL[d] + ': ' + (fn[d] || 0)).join('; '), { activitiesByDomain: fn });
  c('IEC 62264-3 / ISO 22400-2', 'kpi-definitions', 'Manufacturing operations KPIs', 'pass', require('./kpi22400').ids.length + ' ISO 22400-2 KPIs are defined once and used alike by Eagle Engine, expressions (kpi) and the ISO 22400 KPI control of dashboards', null);
  return out;
}

module.exports = { LEVELS, FUNCTIONAL, checkLevel, checks, rank };
