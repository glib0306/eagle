'use strict';
// Eagle Engine license (QR code license issued by QR Generator for this computer, see shared/node/license.js).
//  - Without a valid license nobody can sign in; the license status and activation endpoints stay available.
//  - it does not limit the number of users (codes issued before carry one; it is not used).
//  - role: the development functions (the IDE) allowed on this server; changes that need a higher role are refused here,
//    whichever program sends them.
// The license is kept next to the configuration file: config/server.json -> config/server.license.
const fs = require('fs');
const path = require('path');
const config = require('../core/config');
const paths = require('../core/paths');
const netutil = require('../core/netutil');
const db = require('../core/db');
const log = require('../core/logger').child('License');
const { HttpError } = require('../core/errors');

// The licensing module is shared by all Eagle IIMS programs: eagle_IIMS/shared/node in the source tree, shared/ in the
// packaged server.
const STAGED = path.join(paths.ROOT, 'shared', 'license.js');
const L = require(fs.existsSync(STAGED) ? STAGED : path.join(paths.ROOT, '..', '..', 'shared', 'node', 'license.js'));

let state = null; // result of L.verify, or null when no license file exists
let checkedOn = null;

function file() {
  const cfg = config.configFile();
  return path.join(path.dirname(cfg), path.basename(cfg, '.json') + '.license');
}

function load() {
  const code = L.readFile(file());
  let machine = null;
  try { machine = L.machineId(); } catch (e) { log.error('Machine ID cannot be read: ' + e.message); }
  if (!code) state = { ok: false, problem: 'missing', message: 'No license is installed. Open the license QR code issued for machine ID ' + (machine || '?') + '.', machineId: machine };
  else if (!machine) state = { ok: false, problem: 'machine', message: 'The machine ID of this computer cannot be read', machineId: null };
  else state = L.verify(code, { machineId: machine });
  checkedOn = new Date().toISOString().slice(0, 10);
  if (state.ok) log.info('Licensed: role ' + state.license.role + (state.license.name ? ', ' + state.license.name : '') + ' (license ' + state.license.id + ')');
  else log.warn('Not licensed: ' + state.message);
  return state;
}

// Current state: re-read when the license file changes (e.g. "eagle-engine --license" while running), and once a day (expiry).
let statAt = 0; let stamp = null;
function fileStamp() { try { const s = fs.statSync(file()); return s.mtimeMs + ':' + s.size; } catch (e) { return 'none'; } }
function current() {
  const now = Date.now();
  if (now - statAt > 5000) {
    statAt = now;
    const st = fileStamp();
    if (st !== stamp) { stamp = st; state = null; }
  }
  if (!state || checkedOn !== new Date().toISOString().slice(0, 10)) load();
  return state;
}
function valid() { const s = current(); return s.ok ? s.license : null; }

function install(code) {
  const machine = L.machineId();
  const v = L.verify(code, { machineId: machine });
  if (!v.ok) throw new HttpError(400, v.message);
  L.writeFile(file(), v.code);
  stamp = fileStamp(); load();
  return v;
}

function remove() { L.removeFile(file()); stamp = fileStamp(); load(); }

async function usersOnline() {
  if (!db.isConnected()) return 0;
  const r = await db.one('SELECT COUNT(DISTINCT user_id) AS n FROM sessions WHERE expires_at > UTC_TIMESTAMP(3)');
  return Number(r.n);
}

// Answer of GET /api/license (no secrets: the code is bound to this computer).
async function status() {
  const s = current();
  const out = L.describe(s);
  out.usersOnline = await usersOnline();
  out.code = s.ok ? s.code : undefined;
  out.features = s.ok ? L.allowedFeatures(s.license.role) : [];
  out.featureRoles = L.FEATURES;
  out.featureLabels = L.FEATURE_LABELS;
  return out;
}

// ---- enforcement ----
function unlicensedError() {
  const e = new HttpError(403, 'Eagle Engine is not licensed: ' + current().message);
  e.details = { license: 'required', machineId: current().machineId };
  return e;
}

// Requests other than the license and status endpoints need a valid license.
function requireLicense(req, res, next) {
  if (valid()) return next();
  next(unlicensedError());
}

// An administrator: a user with any administrative manage / control permission.
const ADMIN_PERMISSIONS = ['users.manage', 'roles.manage', 'personnel.manage', 'enterprise.manage', 'business.manage', 'appconfig.manage', 'backup.manage', 'backup.restore', 'settings.manage', 'security.manage', 'server.control', 'updates.manage'];
function isAdministrator(u) { return !!u && (!!u.isSystemAdmin || (u.permissions || []).some((p) => ADMIN_PERMISSIONS.indexOf(p) >= 0)); }

// Development changes that need a license role: { feature } for the request, or null.
const DEV_WRITE = ['POST', 'PUT', 'PATCH', 'DELETE'];
async function featureOf(req) {
  if (DEV_WRITE.indexOf(req.method) < 0) return null;
  const p = req.path; const b = req.body || {};
  let m;
  if (/^\/activities(\/\d+)?$/.test(p)) return req.method === 'DELETE' ? 'activity' : 'activity:' + String(b.type || 'simple');
  if (/^\/scripts(\/\d+)?$/.test(p)) return 'script';
  if (/^\/workflows(\/\d+)?$/.test(p) || /^\/events(\/\d+)?$/.test(p)) return 'workflow';
  if (p === '/resources') return 'kind:' + String(b.kind || '');
  if ((m = /^\/resources\/(\d+)$/.exec(p))) {
    const r = await db.one('SELECT kind FROM business_resources WHERE id = ?', [Number(m[1])]);
    return r ? 'kind:' + r.kind : null;
  }
  if (/^\/resources\/\d+\/apply$/.test(p)) return 'database';
  // Building models (not using a deployed one: predictions and evaluations are open to every role).
  if (/^\/models(-plugins)?(\/|$)/.test(p) && !/\/(predict|evaluate)$/.test(p)) return 'models';
  if (/^\/packages\/(build|import)$/.test(p) || (req.method === 'DELETE' && /^\/packages\/\d+$/.test(p))) return 'packages';
  // Hardware configuration while developing (the IDE's Hardware Integration studio) needs the license role;
  // administrators configure the plant's devices whatever the role.
  const client = req.session && req.session.client;
  if (client === 'ide' && !isAdministrator(req.user) && /^\/(devices|channels|gateways|integrations)(\/|$)/.test(p) && !/\/command$/.test(p)) return 'hardware';
  return null;
}

function requireRole(req, res, next) {
  const l = valid();
  if (!l) return next(unlicensedError());
  featureOf(req).then((f) => {
    if (!f || L.allows(l.role, f)) return next();
    const e = new HttpError(403, L.deniedText(l.role, f));
    e.details = { license: 'role', feature: f, required: L.FEATURES[f], role: l.role };
    next(e);
  }).catch(next);
}

module.exports = { L, file, load, current, valid, install, remove, status, usersOnline, requireLicense, requireRole, featureOf };
