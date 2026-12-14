'use strict';
// Configuration manager: loads config/server.json merged over defaults,
// validates changes and persists them atomically.
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const paths = require('./paths');

function systemTimeZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) { return 'UTC'; }
}

const DEFAULTS = {
  general: {
    serverName: 'Eagle Engine',
    serverId: 'ES-001',
    consolePort: 46100,
    apiPort: 46101,
    wsPort: 46102,
    logLevel: 'info',
    timeZone: systemTimeZone(),
    language: 'en'
  },
  paths: {
    projects: 'data/projects',
    packages: 'data/packages',
    data: 'data',
    logs: 'logs',
    backups: 'data/backups',
    updates: 'data/updates'
  },
  options: {
    autoStart: false,
    autoRecovery: true,
    notifications: true,
    performanceMonitoring: true
  },
  network: {
    bindAddress: '0.0.0.0',
    allowedNetworks: ['127.0.0.0/8', '::1/128', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'],
    corsOrigins: ['http://localhost', 'http://127.0.0.1']
  },
  database: {
    managed: true,
    host: '127.0.0.1',
    port: 46103,
    database: 'bizdb',
    user: 'eagle',
    poolSize: 10
  },
  services: { erp: true, mes: true, cps: true },
  execution: {
    maxConcurrent: 8,
    defaultTimeoutMs: 60000,
    scriptMemoryMb: 64,
    historyRetentionDays: 90
  },
  integration: {
    pollIntervalMs: 1000,
    commandTimeoutMs: 5000,
    reconnectMs: 5000,
    measurementLogIntervalMs: 10000,
    measurementRetentionDays: 30
  },
  security: {
    sessionTimeoutMin: 30,
    maxLoginAttempts: 5,
    lockoutMinutes: 15,
    passwordMinLength: 10,
    requireComplexPasswords: true,
    passwordMaxAgeDays: 0, // 0: passwords do not expire
    passwordHistory: 5, // recent passwords that cannot be chosen again (0: off)
    ideLocalSignIn: true, // the IDE on this computer signs in without a password (security/local-signin.js)
    ideLocalUser: '' // its account; empty: the first active system administrator
  },
  logging: { retentionDays: 30 },
  // Prediction models: the Python 3.7 interpreter (empty: found automatically) and time limits.
  models: { python: '', predictTimeoutMs: 30000, trainTimeoutMin: 30 },
  backup: { enabled: true, schedule: '0 2 * * *', keep: 14 }
};

const LOG_LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'];
const LANGUAGES = ['en', 'zh']; // console languages: English, Chinese

function clone(o) { return JSON.parse(JSON.stringify(o)); }

function isObj(v) { return v && typeof v === 'object' && !Array.isArray(v); }

function merge(base, over) {
  const out = clone(base);
  if (!isObj(over)) return out;
  Object.keys(over).forEach((k) => {
    if (!(k in base)) return; // unknown keys are dropped
    if (isObj(base[k])) out[k] = merge(base[k], over[k]);
    else out[k] = clone(over[k]);
  });
  return out;
}

function validate(c) {
  const errors = [];
  const g = c.general;
  const port = (v, name) => { if (!Number.isInteger(v) || v < 1 || v > 65535) errors.push(name + ' must be a port number 1-65535'); };
  const intRange = (v, min, max, name) => { if (!Number.isInteger(v) || v < min || v > max) errors.push(name + ' must be an integer ' + min + '-' + max); };
  const str = (v, name, max) => { if (typeof v !== 'string' || !v.trim() || v.length > (max || 255)) errors.push(name + ' is required'); };
  const bool = (v, name) => { if (typeof v !== 'boolean') errors.push(name + ' must be true or false'); };

  str(g.serverName, 'Server name', 64);
  str(g.serverId, 'Server ID', 32);
  if (typeof g.serverId === 'string' && !/^[A-Za-z0-9_-]+$/.test(g.serverId)) errors.push('Server ID may contain only letters, digits, _ and -');
  port(g.consolePort, 'Node port'); port(g.apiPort, 'API port'); port(g.wsPort, 'WebSocket port');
  if (new Set([g.consolePort, g.apiPort, g.wsPort]).size !== 3) errors.push('Node, API and WebSocket ports must be different');
  if (LOG_LEVELS.indexOf(g.logLevel) < 0) errors.push('Log level must be one of ' + LOG_LEVELS.join(', '));
  str(g.timeZone, 'Time zone', 64);
  if (LANGUAGES.indexOf(g.language) < 0) errors.push('Language must be one of ' + LANGUAGES.join(', '));

  Object.keys(c.paths).forEach((k) => str(c.paths[k], 'Path ' + k, 260));
  Object.keys(c.options).forEach((k) => bool(c.options[k], 'Option ' + k));
  Object.keys(c.services).forEach((k) => bool(c.services[k], 'Service ' + k));

  const n = c.network;
  str(n.bindAddress, 'Bind address', 64);
  if (!Array.isArray(n.allowedNetworks) || !n.allowedNetworks.length) errors.push('At least one allowed network is required');
  else n.allowedNetworks.forEach((cidr) => { if (!require('./netutil').parseCidr(cidr)) errors.push('Invalid network: ' + cidr); });
  if (!Array.isArray(n.corsOrigins)) errors.push('CORS origins must be a list');

  const d = c.database;
  bool(d.managed, 'Managed database'); str(d.host, 'Database host', 128); port(d.port, 'Database port');
  str(d.database, 'Database name', 64); str(d.user, 'Database user', 32);
  if (typeof d.database === 'string' && !/^[A-Za-z0-9_]+$/.test(d.database)) errors.push('Database name may contain only letters, digits and _');
  if (typeof d.user === 'string' && !/^[A-Za-z0-9_]+$/.test(d.user)) errors.push('Database user may contain only letters, digits and _');
  intRange(d.poolSize, 1, 100, 'Pool size');

  const e = c.execution;
  intRange(e.maxConcurrent, 1, 128, 'Max concurrent executions');
  intRange(e.defaultTimeoutMs, 1000, 86400000, 'Default timeout');
  intRange(e.scriptMemoryMb, 16, 2048, 'Script memory limit');
  intRange(e.historyRetentionDays, 1, 3650, 'Execution history retention');

  const i = c.integration;
  intRange(i.pollIntervalMs, 100, 3600000, 'Poll interval');
  intRange(i.commandTimeoutMs, 500, 120000, 'Command timeout');
  intRange(i.reconnectMs, 500, 600000, 'Reconnect interval');
  intRange(i.measurementLogIntervalMs, 100, 3600000, 'Measurement log interval');
  intRange(i.measurementRetentionDays, 1, 3650, 'Measurement retention');

  const s = c.security;
  intRange(s.sessionTimeoutMin, 1, 1440, 'Session timeout');
  intRange(s.maxLoginAttempts, 1, 100, 'Max login attempts');
  intRange(s.lockoutMinutes, 1, 1440, 'Lockout duration');
  intRange(s.passwordMinLength, 8, 128, 'Password minimum length');
  bool(s.requireComplexPasswords, 'Complex passwords');
  intRange(s.passwordMaxAgeDays, 0, 3650, 'Password maximum age');
  intRange(s.passwordHistory, 0, 24, 'Password history');
  bool(s.ideLocalSignIn, 'Sign-in on this computer');
  if (typeof s.ideLocalUser !== 'string' || s.ideLocalUser.length > 64) errors.push('The account for sign-in on this computer must be a username');

  intRange(c.logging.retentionDays, 1, 3650, 'Log retention');
  if (typeof c.models.python !== 'string' || c.models.python.length > 260) errors.push('Python path must be text (empty: found automatically)');
  intRange(c.models.predictTimeoutMs, 1000, 600000, 'Prediction timeout');
  intRange(c.models.trainTimeoutMin, 1, 1440, 'Training time limit');
  bool(c.backup.enabled, 'Backup enabled');
  if (!require('../ecu/cron').isValid(c.backup.schedule)) errors.push('Backup schedule is not a valid cron expression');
  intRange(c.backup.keep, 1, 1000, 'Backups to keep');
  return errors;
}

let current = null;
const listeners = [];

function writeAtomic(file, text) {
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

// EAGLE_CONFIG selects another configuration file (used by the test profile).
function configFile() { return process.env.EAGLE_CONFIG ? paths.resolve(process.env.EAGLE_CONFIG) : paths.CONFIG_FILE; }

function load() {
  paths.ensureDir(paths.CONFIG_DIR);
  let raw = {};
  if (fs.existsSync(configFile())) {
    raw = JSON.parse(fs.readFileSync(configFile(), 'utf8'));
  }
  // A new configuration of a provisioned (branded) server starts with its identity and ports.
  current = merge(DEFAULTS, raw);
  if (!fs.existsSync(configFile())) current = merge(current, require('./provision').configDefaults());
  if (LANGUAGES.indexOf(current.general.language) < 0) current.general.language = DEFAULTS.general.language; // languages no longer offered fall back to English
  if (!fs.existsSync(configFile())) writeAtomic(configFile(), JSON.stringify(current, null, 2));
  return current;
}

function get() { return current || load(); }

// Replace whole sections; returns { config, restartRequired } or throws with .errors.
function update(patch) {
  const before = get();
  const next = merge(before, merge(before, patch));
  const errors = validate(next);
  if (errors.length) { const err = new Error('Invalid settings'); err.status = 400; err.details = errors; throw err; }
  writeAtomic(configFile(), JSON.stringify(next, null, 2));
  current = next;
  const restartRequired = ['consolePort', 'apiPort', 'wsPort'].some((k) => before.general[k] !== next.general[k]) ||
    before.network.bindAddress !== next.network.bindAddress ||
    JSON.stringify(before.database) !== JSON.stringify(next.database) ||
    JSON.stringify(before.paths) !== JSON.stringify(next.paths);
  listeners.forEach((fn) => { try { fn(next, before); } catch (e) { /* listener errors must not break saving */ } });
  return { config: next, restartRequired };
}

function restoreDefaults() {
  const keep = get();
  const d = clone(DEFAULTS);
  // Keep identity and database location so restoring defaults never disconnects BizDB data.
  d.general.serverId = keep.general.serverId;
  d.database = keep.database;
  return update(d);
}

function onChange(fn) { listeners.push(fn); }

// ---- secrets (never sent to clients) ----
function restrictFileAccess(file) {
  if (process.platform !== 'win32') { try { fs.chmodSync(file, 0o600); } catch (e) { /* ignore */ } return; }
  try {
    const user = process.env.USERDOMAIN ? process.env.USERDOMAIN + '\\' + process.env.USERNAME : process.env.USERNAME;
    execFileSync('icacls', [file, '/inheritance:r', '/grant:r', user + ':F', '/grant:r', '*S-1-5-18:F'], { stdio: 'ignore', windowsHide: true });
  } catch (e) { /* best effort; file remains in the Eagle Engine folder */ }
}

function loadSecrets() {
  if (!fs.existsSync(paths.SECRETS_FILE)) return null;
  return JSON.parse(fs.readFileSync(paths.SECRETS_FILE, 'utf8'));
}

function ensureSecrets() {
  let s = loadSecrets();
  if (s && s.masterKey && s.dbPassword && s.dbRootPassword && s.installationId) return s;
  s = Object.assign({
    installationId: crypto.randomBytes(16).toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5'),
    masterKey: crypto.randomBytes(32).toString('hex'),
    dbRootPassword: crypto.randomBytes(18).toString('hex'),
    dbPassword: crypto.randomBytes(18).toString('hex'),
    createdAt: new Date().toISOString()
  }, s || {});
  paths.ensureDir(paths.CONFIG_DIR);
  writeAtomic(paths.SECRETS_FILE, JSON.stringify(s, null, 2));
  restrictFileAccess(paths.SECRETS_FILE);
  return s;
}

module.exports = { DEFAULTS, LOG_LEVELS, configFile, load, get, update, restoreDefaults, onChange, validate, merge, ensureSecrets, loadSecrets, restrictFileAccess, hostname: os.hostname() };
