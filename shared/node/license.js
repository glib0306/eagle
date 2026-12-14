'use strict';
// Eagle IIMS licensing, shared by Eagle Engine, the Eagle IIMS IDE and QR Generator.
// A license is issued by QR Generator for one computer (its machine ID) and carries the developer role (beginner,
// medium, advanced) that decides which IDE functions may be used. It does not limit the number of users: any number
// may work with the Eagle Engine at the same time, on this computer and on the network. It is a signed text code, handed over as a QR code picture (.bmp):
//   EGL1-<base64url(JSON payload)>.<base64url(Ed25519 signature of "EGL1.<payload part>")>
// Only QR Generator holds the private key; the programs check the signature with the public key below, so a code cannot
// be changed or made up. Codes issued before carry a number of users ("users"); it is no longer used.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const PUBLIC_KEY = '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAADzVW6YbI+jDoMMKwUobuXUnuW4g3/itoZ4xjQUbrV8=\n-----END PUBLIC KEY-----\n';
const PREFIX = 'EGL1';

// ---- roles and the IDE functions each one opens ----
const ROLES = ['beginner', 'medium', 'advanced'];
const ROLE_LABELS = { beginner: 'Beginner', medium: 'Medium', advanced: 'Advanced' };
const ROLE_TEXT = {
  beginner: 'Business projects, simple activities, forms, pages, dashboards, reports, spreadsheets and debugging',
  medium: 'Beginner functions plus business scripts, workflows, scripting and process activities, data models, API designer, simulation, maps and 3D scenes',
  advanced: 'All IDE functions, including hardware integration (devices, I/O configurations, CPS programs), prediction models and building and importing packages'
};
// Function -> lowest role that may use it. Studio ids are the IDE's; "kind:" entries are resource kinds and
// "activity:" entries activity types (checked by Eagle Engine on every change, whichever program sends it).
const FEATURES = {
  project: 'beginner', apps: 'beginner', activity: 'beginner', interface: 'beginner', report: 'beginner', spreadsheet: 'beginner', debug: 'beginner',
  script: 'medium', workflow: 'medium', database: 'medium', api: 'medium', simulation: 'medium', geo: 'medium', scene: 'medium',
  hardware: 'advanced', packages: 'advanced', models: 'advanced',
  'activity:simple': 'beginner', 'activity:scripting': 'medium', 'activity:process': 'medium',
  'kind:form': 'beginner', 'kind:page': 'beginner', 'kind:dashboard': 'beginner', 'kind:report': 'beginner', 'kind:spreadsheet': 'beginner',
  'kind:datamodel': 'medium', 'kind:api': 'medium', 'kind:map': 'medium', 'kind:scene': 'medium', 'kind:testsuite': 'medium',
  'kind:ioconfig': 'advanced', 'kind:cpsconfig': 'advanced', 'kind:app': 'beginner'
};
const FEATURE_LABELS = {
  project: 'Business projects', activity: 'Business activities', interface: 'Business interfaces', report: 'Reports', spreadsheet: 'Spreadsheets',
  apps: 'Applications (web, Windows)', debug: 'Debugging', script: 'Business scripts', workflow: 'Workflows and event subscriptions', database: 'Data models',
  api: 'API designer', simulation: 'Simulation and test suites', geo: 'Maps', scene: '3D scenes', hardware: 'Hardware integration', packages: 'Package building and import', models: 'Prediction models and model plugins',
  'activity:simple': 'Simple activities', 'activity:scripting': 'Scripting activities', 'activity:process': 'Process activities',
  'kind:form': 'Forms', 'kind:page': 'UI pages', 'kind:dashboard': 'Dashboards', 'kind:report': 'Reports', 'kind:spreadsheet': 'Spreadsheets',
  'kind:datamodel': 'Data models', 'kind:api': 'API definitions', 'kind:map': 'Maps', 'kind:scene': '3D scenes', 'kind:testsuite': 'Test suites', 'kind:ioconfig': 'I/O configurations', 'kind:cpsconfig': 'CPS programs', 'kind:app': 'Applications'
};

function roleRank(role) { return ROLES.indexOf(role); }
function allows(role, feature) {
  const need = FEATURES[feature];
  if (!need) return true; // functions not listed are not limited by the role
  return roleRank(role) >= 0 && roleRank(role) >= roleRank(need);
}
function allowedFeatures(role) { return Object.keys(FEATURES).filter((f) => allows(role, f)); }
function deniedText(role, feature) {
  return (FEATURE_LABELS[feature] || feature) + ': requires the ' + ROLE_LABELS[FEATURES[feature]] + ' license role or higher (this installation is licensed for ' +
    (ROLE_LABELS[role] || 'no role') + ')';
}

// ---- machine ID ----
// 20 characters (Crockford base32) derived from the Windows installation's MachineGuid, shown as XXXXX-XXXXX-XXXXX-XXXXX.
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
function base32(buf, chars) {
  let bits = 0; let value = 0; let out = '';
  for (let i = 0; i < buf.length && out.length < chars; i++) {
    value = (value << 8) | buf[i]; bits += 8;
    while (bits >= 5 && out.length < chars) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  return out;
}
function formatMachineId(raw) { return raw.match(/.{1,5}/g).join('-'); }
function normalizeMachineId(s) {
  const c = String(s || '').toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return /^[0-9A-HJKMNP-TV-Z]{20}$/.test(c) ? formatMachineId(c) : null;
}
function machineIdFrom(seed) { return formatMachineId(base32(crypto.createHash('sha256').update('EagleIIMS-machine|' + String(seed).trim().toLowerCase()).digest(), 20)); }

let cachedId = null;
function machineSeed() {
  if (process.platform === 'win32') {
    const out = execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid', '/reg:64'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
    const m = /MachineGuid\s+REG_SZ\s+([0-9a-fA-F-]{36})/.exec(out);
    if (m) return m[1];
    throw new Error('MachineGuid not found in the Windows registry');
  }
  for (const f of ['/etc/machine-id', '/var/lib/dbus/machine-id']) { try { const v = fs.readFileSync(f, 'utf8').trim(); if (v) return v; } catch (e) { /* next */ } }
  throw new Error('This computer has no machine identifier');
}
function machineId() {
  if (!cachedId) cachedId = machineIdFrom(machineSeed());
  return cachedId;
}

// ---- codes ----
function b64u(buf) { return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function unb64u(s) { return Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64'); }

// Checks and completes the fields of a license to issue; throws with a readable message.
function checkFields(f) {
  const mid = normalizeMachineId(f.machineId || f.mid);
  if (!mid) throw new Error('Machine ID must be 20 characters (XXXXX-XXXXX-XXXXX-XXXXX), as the program shows it');
  if (ROLES.indexOf(f.role) < 0) throw new Error('Role must be beginner, medium or advanced');
  const name = String(f.licensee || f.name || '').trim().slice(0, 80);
  let exp = null;
  if (f.expires || f.exp) {
    const d = new Date(String(f.expires || f.exp).slice(0, 10) + 'T23:59:59Z');
    if (isNaN(d.getTime())) throw new Error('Expiry date must be YYYY-MM-DD');
    exp = d.toISOString().slice(0, 10);
  }
  return { mid, role: f.role, name, exp };
}

function sign(fields, privateKey) {
  const f = checkFields(fields);
  const payload = { v: 1, id: crypto.randomBytes(6).toString('hex').toUpperCase(), mid: f.mid, role: f.role, name: f.name, iat: new Date().toISOString().slice(0, 10), exp: f.exp };
  const body = b64u(JSON.stringify(payload));
  const sig = crypto.sign(null, Buffer.from(PREFIX + '.' + body), privateKey);
  return { code: PREFIX + '-' + body + '.' + b64u(sig), license: payload };
}

// Reads a code without trusting it: { license } or { problem }.
function parse(code, publicKey) {
  const c = String(code || '').replace(/\s+/g, '');
  const m = /^EGL1-([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(c);
  if (!m) return { problem: 'format', message: 'This is not an Eagle IIMS license code' };
  let ok = false;
  try { ok = crypto.verify(null, Buffer.from(PREFIX + '.' + m[1]), publicKey || PUBLIC_KEY, unb64u(m[2])); } catch (e) { ok = false; }
  if (!ok) return { problem: 'signature', message: 'The license code is damaged or was not issued by Eagle IIMS QR Generator' };
  let p;
  try { p = JSON.parse(unb64u(m[1]).toString('utf8')); } catch (e) { return { problem: 'format', message: 'The license code cannot be read' }; }
  try { checkFields(p); } catch (e) { return { problem: 'format', message: 'The license code is invalid: ' + e.message }; }
  return { code: c, license: p };
}

// Full check for use on this computer: signature, machine and expiry. Returns
// { ok, code, license, machineId, problem?, message? }.
function verify(code, opts) {
  const o = opts || {};
  const here = o.machineId || machineId();
  const r = parse(code, o.publicKey);
  if (!r.license) return Object.assign({ ok: false, machineId: here }, r);
  const out = { ok: true, code: r.code, license: r.license, machineId: here };
  if (r.license.mid !== here) return Object.assign(out, { ok: false, problem: 'machine', message: 'This license is for computer ' + r.license.mid + ', not for this computer (' + here + ')' });
  const now = o.now ? new Date(o.now) : new Date();
  if (r.license.exp && now.toISOString().slice(0, 10) > r.license.exp) return Object.assign(out, { ok: false, problem: 'expired', message: 'This license expired on ' + r.license.exp });
  return out;
}

// Summary sent to the programs' pages.
function describe(v) {
  const l = v && v.license;
  return {
    licensed: !!(v && v.ok), problem: v ? v.problem || null : 'missing', message: v ? v.message || null : 'No license is installed',
    machineId: v ? v.machineId : null,
    license: l ? { id: l.id, machineId: l.mid, role: l.role, roleLabel: ROLE_LABELS[l.role], roleText: ROLE_TEXT[l.role], licensee: l.name, issued: l.iat, expires: l.exp } : null
  };
}

// ---- license file ----
function readFile(file) { try { return fs.readFileSync(file, 'utf8').trim() || null; } catch (e) { return null; } }
function writeFile(file, code) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, String(code).trim() + '\n');
  fs.renameSync(tmp, file);
}
function removeFile(file) { try { fs.unlinkSync(file); } catch (e) { /* not installed */ } }

// Hosts that are this computer, as seen by a client connecting to Eagle Engine.
function isLoopbackHost(h) {
  const s = String(h || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  return s === 'localhost' || s === '::1' || /^127\.\d+\.\d+\.\d+$/.test(s) || s === '::ffff:127.0.0.1';
}

module.exports = {
  PUBLIC_KEY, ROLES, ROLE_LABELS, ROLE_TEXT, FEATURES, FEATURE_LABELS,
  roleRank, allows, allowedFeatures, deniedText,
  machineId, machineIdFrom, normalizeMachineId, checkFields, sign, parse, verify, describe,
  readFile, writeFile, removeFile, isLoopbackHost
};
