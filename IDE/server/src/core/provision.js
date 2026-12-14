'use strict';
// Provisioning of a branded Eagle Engine built by the IDE (Packages › Build server): the folder provision/ next to src/ holds
//   provision.json  { format: 'eagle-provision', formatVersion: 1, name, company, built,
//                     config: { general: { serverName, serverId, consolePort, apiPort, wsPort }, database: { port } },
//                     packages: [{ file, name, version, checksum }] }
//   packages/*.epkg the business packages of the solution (ERP, MES, CPS applications and their data models)
// config is applied once, when Eagle Engine creates its configuration (first start); a configuration that exists is
// never changed. The packages are registered and installed at every start when they are not installed yet, or when
// the installed version is older (a newer distribution was copied over), so a server upgrades its solution itself.
// EAGLE_PROVISION selects another folder (tests).
const fs = require('fs');
const path = require('path');
const paths = require('./paths');

// The installer of provisioned packages: the distribution was assembled by a developer with the IDE and copied
// onto this computer by an administrator, so it is installed with full rights (like a package installed in the IDE).
const PROVISIONER = { id: null, username: 'provision', displayName: 'Server provisioning', isSystemAdmin: true, permissions: [] };
const CONFIG_KEYS = { general: ['serverName', 'serverId', 'consolePort', 'apiPort', 'wsPort'], database: ['port', 'database'] };

function dir() { return process.env.EAGLE_PROVISION ? paths.resolve(process.env.EAGLE_PROVISION) : path.join(paths.ROOT, 'provision'); }

let cached;
function read() {
  if (cached !== undefined) return cached;
  cached = null;
  const f = path.join(dir(), 'provision.json');
  if (!fs.existsSync(f)) return null;
  const p = JSON.parse(fs.readFileSync(f, 'utf8'));
  if (!p || p.format !== 'eagle-provision') throw new Error(f + ' is not an Eagle provisioning file');
  cached = p;
  return p;
}

// Settings for a configuration created now: only identity, ports and the database location.
function configDefaults() {
  let p = null;
  try { p = read(); } catch (e) { return {}; }
  if (!p || !p.config) return {};
  const out = {};
  Object.keys(CONFIG_KEYS).forEach((section) => {
    const src = p.config[section] || {};
    CONFIG_KEYS[section].forEach((k) => { if (src[k] !== undefined) { out[section] = out[section] || {}; out[section][k] = src[k]; } });
  });
  return out;
}

// Registers and installs the provisioned packages. Returns a report; problems are reported, never fatal: the server
// still starts and the administrator sees them in the log and in the IDE's Packages & Updates.
async function apply(log) {
  const p = read();
  if (!p || !Array.isArray(p.packages) || !p.packages.length) return null;
  const db = require('./db');
  const packages = require('../packages/manager');
  const semver = require('../packages/semver');
  const report = { installed: [], kept: [], failed: [] };
  for (const entry of p.packages) {
    const label = entry.name + ' ' + entry.version;
    try {
      const file = path.join(dir(), 'packages', path.basename(String(entry.file || '')));
      const text = fs.readFileSync(file, 'utf8');
      const current = await db.one("SELECT version FROM business_packages WHERE name = ? AND status = 'installed'", [entry.name]);
      if (current && semver.compare(current.version, entry.version) >= 0) { report.kept.push(label + (current.version !== entry.version ? ' (' + current.version + ' installed)' : '')); continue; }
      const reg = await packages.importFile(text, PROVISIONER);
      if (entry.checksum && reg.checksum !== entry.checksum) throw new Error('checksum differs from provision.json');
      await packages.install(reg.id, PROVISIONER);
      report.installed.push(label);
      if (log) log.info('Provisioned package ' + label + (current ? ' (upgraded from ' + current.version + ')' : ''));
    } catch (e) {
      const why = e.message + (Array.isArray(e.details) ? ': ' + e.details.join('; ') : '');
      report.failed.push(label + ': ' + why);
      if (log) log.error('Provisioning ' + label + ' failed: ' + why);
    }
  }
  last = Object.assign({ at: new Date().toISOString() }, report);
  return report;
}
let last = null;

// What this server was provisioned with, and the result of the last start (GET /api/provision).
function info() {
  let p = null;
  try { p = read(); } catch (e) { return { error: e.message }; }
  return p ? { name: p.name || null, company: p.company || null, built: p.built || null, packages: (p.packages || []).map((x) => x.name + ' ' + x.version), last } : null;
}

module.exports = { read, configDefaults, apply, info, dir, PROVISIONER, reset: () => { cached = undefined; } };
