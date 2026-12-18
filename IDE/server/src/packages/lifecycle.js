'use strict';
// Application (project) lifecycle (SRS APP-001.1): duplicate, archive / restore, owner.
// Duplicate copies the scripts, activities, workflows and resources of a project into a new project under new codes
// (<code>_<suffix>) and rewrites every reference between them, so the copy runs on its own. Data models are not copied:
// the copy keeps using the same business tables (copying them would define the same tables twice).
// Archive: a stopped project is put away; it is not listed unless asked for, cannot be deployed, and nothing can be
// saved into it until it is restored (packages/manager.js checkProject).
const db = require('../core/db');
const { httpError: err } = require('../core/errors');

const CODE_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Replaces whole codes in a text (a code is never part of a longer code).
function rewrite(text, map) {
  if (text === null || text === undefined) return text;
  let s = String(text);
  Object.keys(map).sort((a, b) => b.length - a.length).forEach((from) => {
    s = s.replace(new RegExp('(?<![A-Za-z0-9_.-])' + esc(from) + '(?![A-Za-z0-9_-])', 'g'), map[from]);
  });
  return s;
}

async function duplicate(id, b, actor) {
  const p = await db.one('SELECT * FROM business_projects WHERE id = ?', [Number(id) || 0]);
  if (!p) throw err(404, 'Project not found');
  const code = String((b && b.code) || '').trim();
  if (!CODE_RE.test(code)) throw err(400, 'The new project needs a code (letters, digits, _ . -)');
  if (await db.one('SELECT id FROM business_projects WHERE code = ?', [code])) throw err(409, 'Project ' + code + ' already exists');
  const suffix = String((b && b.suffix) || code).replace(/[^A-Za-z0-9_]/g, '').slice(0, 30);
  if (!suffix) throw err(400, 'Give the suffix the copied items get');
  const name = String((b && b.name) || p.name + ' (copy)').slice(0, 191);
  const scripts = await db.query('SELECT * FROM business_scripts WHERE project_id = ?', [p.id]);
  const acts = await db.query('SELECT * FROM business_activities WHERE project_id = ?', [p.id]);
  const wfs = await db.query('SELECT * FROM business_workflows WHERE project_id = ?', [p.id]);
  const res = (await db.query('SELECT * FROM business_resources WHERE project_id = ?', [p.id])).filter((r) => r.kind !== 'datamodel');
  const map = {};
  const newCode = (c) => { const n = (c + '_' + suffix).slice(0, 100); map[c] = n; return n; };
  scripts.forEach((x) => newCode(x.code)); acts.forEach((x) => newCode(x.code)); wfs.forEach((x) => newCode(x.code)); res.forEach((x) => newCode(x.code));
  // The new codes must be free.
  const clash = async (table, codes) => (codes.length ? (await db.query('SELECT code FROM ' + table + ' WHERE code IN (?)', [codes])).map((r) => r.code) : []);
  const taken = [].concat(await clash('business_scripts', scripts.map((x) => map[x.code])), await clash('business_activities', acts.map((x) => map[x.code])),
    await clash('business_workflows', wfs.map((x) => map[x.code])), await clash('business_resources', res.map((x) => map[x.code])));
  if (taken.length) throw err(409, 'These codes are already used: ' + taken.slice(0, 10).join(', ') + ' (choose another suffix)');
  let newId;
  await db.transaction(async (tx) => {
    const ins = await tx.query("INSERT INTO business_projects (code, name, description, domain, version, status, created_by, owner, industry) VALUES (?, ?, ?, ?, ?, 'stopped', ?, ?, ?)",
      [code, name, p.description, p.domain, p.version, actor, actor, p.industry || null]);
    newId = ins.insertId;
    const ids = { script: {}, workflow: {} };
    const copy = async (table, row, fields) => {
      const cols = Object.keys(row).filter((k) => ['id', 'created_at', 'updated_at'].indexOf(k) < 0);
      const val = (k) => {
        if (k === 'code') return map[row.code];
        if (k === 'project_id') return newId;
        if (k === 'package_id') return null;
        if (k === 'created_by' || k === 'updated_by') return actor;
        if (k === 'script_id') return row.script_id ? ids.script[row.script_id] || row.script_id : null;
        if (k === 'workflow_id') return row.workflow_id ? ids.workflow[row.workflow_id] || row.workflow_id : null;
        return fields.indexOf(k) >= 0 ? rewrite(row[k], map) : row[k];
      };
      const vals = cols.map(val);
      const r = await tx.query('INSERT INTO ' + table + ' (' + cols.map((c) => '`' + c + '`').join(', ') + ') VALUES (' + cols.map(() => '?').join(', ') + ')', vals);
      return r.insertId;
    };
    for (const x of scripts) ids.script[x.id] = await copy('business_scripts', x, ['source']);
    for (const x of wfs) ids.workflow[x.id] = await copy('business_workflows', x, ['definition']);
    for (const x of acts) await copy('business_activities', x, ['config', 'grants']);
    for (const x of res) {
      const rid = await copy('business_resources', Object.assign({}, x, { version: 1, applied_version: null, applied_at: null, package_id: null, base_content: null }), ['content']);
      await tx.query('INSERT INTO business_resource_versions (resource_id, version, content, changed_by) VALUES (?, 1, ?, ?)', [rid, rewrite(x.content, map), actor]);
    }
  });
  return { id: newId, code, copied: { scripts: scripts.length, activities: acts.length, workflows: wfs.length, resources: res.length }, dataModelsShared: (await db.one("SELECT COUNT(*) AS n FROM business_resources WHERE project_id = ? AND kind = 'datamodel'", [p.id])).n, map };
}

async function archive(id, on, actor) {
  const p = await db.one('SELECT * FROM business_projects WHERE id = ?', [Number(id) || 0]);
  if (!p) throw err(404, 'Project not found');
  if (on) {
    if (p.status === 'deployed') throw err(409, 'Stop the project before archiving it');
    if (p.status === 'archived') throw err(409, 'Project ' + p.code + ' is already archived');
    await db.query("UPDATE business_projects SET status = 'archived', archived_at = UTC_TIMESTAMP(3) WHERE id = ?", [p.id]);
  } else {
    if (p.status !== 'archived') throw err(409, 'Project ' + p.code + ' is not archived');
    await db.query("UPDATE business_projects SET status = 'stopped', archived_at = NULL WHERE id = ?", [p.id]);
  }
  return p.code;
}

async function setOwner(id, username) {
  const p = await db.one('SELECT id, code, owner FROM business_projects WHERE id = ?', [Number(id) || 0]);
  if (!p) throw err(404, 'Project not found');
  const u = await db.one('SELECT username FROM users WHERE username = ? AND is_active = 1', [String(username || '')]);
  if (!u) throw err(400, 'The owner must be an active user');
  await db.query('UPDATE business_projects SET owner = ? WHERE id = ?', [u.username, p.id]);
  return { code: p.code, from: p.owner || null, to: u.username };
}

module.exports = { duplicate, archive, setOwner, rewrite };
