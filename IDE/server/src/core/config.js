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
    corsOrigins: ['http://localhost', 'http://127.0.0.1'],
    // Encrypted connections (core/tls.js): an HTTPS listener on port; certFile / keyFile (PEM) or, empty, a certificate
    // Eagle Engine makes for this computer; requireForRemote refuses plain HTTP from other computers.
    tls: { enabled: false, port: 46443, certFile: '', keyFile: '', requireForRemote: false },
    // Local network discovery (core/discovery.js): clients on the allowed networks find Eagle Engine by UDP. Off until
    // the administrator turns it on.
    discovery: { enabled: false, port: 46109 }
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
    ideLocalUser: '', // its account; empty: the first active system administrator
    // Devices that keep applications offline: when on, a new device waits until an administrator approves it.
    deviceApproval: false,
    // Encryption at rest of document content (business data: columns marked encrypted in the data model).
    encryptDocuments: false,
    // Sign-in through a local directory (security/directory.js): LDAP / Active Directory on this computer or the
    // allowed networks. The service account's password is kept in the secrets file (directoryPassword).
    directory: { enabled: false, url: '', baseDn: '', bindDn: '', userAttribute: 'uid', nameAttribute: 'cn', emailAttribute: 'mail', groupAttribute: 'memberOf',
      autoCreate: false, verifyTls: true, timeoutMs: 5000, groupRoles: [] },
    // API rate limits (core/ratelimit.js): requests a minute per client address, per signed-in user and for sign-in per
    // address; burst: requests allowed at once. This computer (loopback) is not limited while exemptLocal is on.
    rateLimit: { enabled: true, perIpPerMinute: 1200, perUserPerMinute: 600, authPerMinute: 20, burst: 200, exemptLocal: true }
  },
  logging: { retentionDays: 30 },
  // Prediction models: the Python 3.7 interpreter (empty: found automatically) and time limits.
  models: { python: '', predictTimeoutMs: 30000, trainTimeoutMin: 30 },
  // Local AI gateway (ai/gateway.js): an OpenAI-compatible model server on this computer or the local network.
  // logText: the inference log keeps the questions and answers too (off: only who, which model, time and sizes);
  // logRetentionDays: how long the inference log is kept (SRS 10.4).
  ai: { enabled: false, endpoint: '', model: '', timeoutMs: 60000, maxTokens: 800, temperature: 0.2, logText: false, logRetentionDays: 90 },
  backup: { enabled: true, schedule: '0 2 * * *', keep: 14, incrementalSchedule: '', encrypt: false },
  // Packages (packages/signing.js): requireTrusted refuses unsigned packages and those of publishers not trusted here.
  packages: { requireTrusted: false }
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
  const optStr = (v, name, max) => { if (typeof v !== 'string' || v.length > (max || 255)) errors.push(name + ' must be text of at most ' + (max || 255) + ' characters'); };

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
  const tl = n.tls || {};
  bool(tl.enabled, 'Encrypted connections');
  intRange(tl.port, 1, 65535, 'HTTPS port');
  if ([c.general.consolePort, c.general.apiPort, c.general.wsPort].indexOf(tl.port) >= 0) errors.push('The HTTPS port must differ from the other ports');
  optStr(tl.certFile, 'Certificate file', 260); optStr(tl.keyFile, 'Key file', 260);
  if (!!tl.certFile !== !!tl.keyFile) errors.push('Give both the certificate file and the key file, or neither (a certificate is then made)');
  bool(tl.requireForRemote, 'Encrypted connections only from other computers');
  const dc = n.discovery || {};
  bool(dc.enabled, 'Network discovery');
  intRange(dc.port, 1, 65535, 'Discovery port');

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
  bool(s.deviceApproval, 'Device approval');
  bool(s.encryptDocuments, 'Document encryption');
  const dir = s.directory || {};
  bool(dir.enabled, 'Directory sign-in');
  optStr(dir.url, 'Directory address', 300); optStr(dir.baseDn, 'Directory base DN', 500); optStr(dir.bindDn, 'Directory service account', 500);
  ['userAttribute', 'nameAttribute', 'emailAttribute', 'groupAttribute'].forEach((k) => { if (typeof dir[k] !== 'string' || !/^[A-Za-z][A-Za-z0-9-]{0,63}$/.test(dir[k])) errors.push('Directory ' + k + ' must be an attribute name'); });
  bool(dir.autoCreate, 'Create directory users at their first sign-in'); bool(dir.verifyTls, 'Check the directory certificate');
  intRange(dir.timeoutMs, 500, 60000, 'Directory time limit');
  if (!Array.isArray(dir.groupRoles) || dir.groupRoles.length > 200 || dir.groupRoles.some((m) => !m || typeof m.group !== 'string' || !m.group.trim() || m.group.length > 500 || typeof m.role !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(m.role))) errors.push('Directory group roles must be a list of a group DN and a role code');
  if (dir.enabled && !/^ldaps?:\/\//.test(dir.url || '')) errors.push('Directory sign-in needs the address of the directory server (ldap:// or ldaps://)');
  const rl = s.rateLimit || {};
  bool(rl.enabled, 'Rate limiting');
  intRange(rl.perIpPerMinute, 10, 1000000, 'Requests a minute per address');
  intRange(rl.perUserPerMinute, 10, 1000000, 'Requests a minute per user');
  intRange(rl.authPerMinute, 1, 10000, 'Sign-in requests a minute per address');
  intRange(rl.burst, 1, 100000, 'Burst');
  bool(rl.exemptLocal, 'No limits for this computer');

  intRange(c.logging.retentionDays, 1, 3650, 'Log retention');
  if (typeof c.models.python !== 'string' || c.models.python.length > 260) errors.push('Python path must be text (empty: found automatically)');
  bool((c.packages || {}).requireTrusted, 'Only packages of trusted publishers');
  const ai = c.ai || {};
  bool(ai.enabled, 'AI gateway');
  optStr(ai.endpoint, 'AI server address', 300); optStr(ai.model, 'AI model', 120);
  intRange(ai.timeoutMs, 1000, 600000, 'AI time limit');
  intRange(ai.maxTokens, 16, 4000, 'AI answer length');
  if (typeof ai.temperature !== 'number' || ai.temperature < 0 || ai.temperature > 2) errors.push('AI temperature must be 0 to 2');
  // The server may be empty when the models are registered under AI Models.
  if (ai.enabled && ai.endpoint) { const bad = require('../ai/gateway').checkEndpoint(ai.endpoint); if (bad) errors.push(bad); }
  bool(ai.logText, 'Keep the AI questions and answers in the log');
  intRange(ai.logRetentionDays, 1, 3650, 'AI log retention (days)');
  intRange(c.models.predictTimeoutMs, 1000, 600000, 'Prediction timeout');
  intRange(c.models.trainTimeoutMin, 1, 1440, 'Training time limit');
  bool(c.backup.enabled, 'Backup enabled');
  if (!require('../ecu/cron').isValid(c.backup.schedule)) errors.push('Backup schedule is not a valid cron expression');
  intRange(c.backup.keep, 1, 1000, 'Backups to keep');
  bool(c.backup.encrypt, 'Encrypt backups');
  if (typeof c.backup.incrementalSchedule !== 'string' || (c.backup.incrementalSchedule && !require('../ecu/cron').isValid(c.backup.incrementalSchedule))) errors.push('Incremental backup schedule is not a valid cron expression');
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
    JSON.stringify(before.network.tls) !== JSON.stringify(next.network.tls) ||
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

// Writes the secrets file (e.g. the backup passphrase key), readable only by this user.
function writeSecrets(s) {
  paths.ensureDir(paths.CONFIG_DIR);
  writeAtomic(paths.SECRETS_FILE, JSON.stringify(s, null, 2));
  restrictFileAccess(paths.SECRETS_FILE);
}

module.exports = { DEFAULTS, LOG_LEVELS, configFile, load, get, update, restoreDefaults, onChange, validate, merge, ensureSecrets, loadSecrets, writeSecrets, restrictFileAccess, hostname: os.hostname() };
