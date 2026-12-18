'use strict';
// Eagle Engine process: initialises configuration, BizDB, security, the ECU, services and the
// HTTP/WebSocket servers, and shuts everything down cleanly.
const http = require('http');
const config = require('./core/config');
const paths = require('./core/paths');
const logger = require('./core/logger');
const db = require('./core/db');
const bus = require('./core/bus');
const migrate = require('./core/migrate');
const metrics = require('./core/metrics');
const runtime = require('./core/runtime');
const backup = require('./core/backup');
const seed = require('./db/seed');
const auth = require('./security/auth');
const audit = require('./security/audit');
const ecu = require('./ecu/ecu');
const events = require('./ecu/events');
const scheduler = require('./ecu/scheduler');
const cps = require('./cps/manager');
const packages = require('./packages/manager');
const services = require('./services/registry');
const app = require('./api/app');
const hub = require('./ws/hub');
const tasks = require('./terminal/tasks');

const log = logger.child('Server');
const SERVER_VERSION = require('../package.json').version;
const servers = [];
let stopping = false;

// System logs are stored in BizDB in batches (in addition to the daily log files).
function attachDbLogSink() {
  let buf = [];
  let timer = null;
  const flush = async () => {
    timer = null;
    if (!buf.length || !db.isConnected()) return;
    const rows = buf; buf = [];
    try { await db.query('INSERT INTO system_logs (created_at, level, module, message, details) VALUES ?', [rows]); }
    catch (e) { process.stderr.write('Could not store logs in BizDB: ' + e.message + '\n'); }
  };
  logger.addSink((rec) => {
    bus.emit('log', rec);
    const details = rec.error || (rec.meta ? JSON.stringify(rec.meta) : null);
    buf.push([new Date(rec.ts), rec.level, rec.module.slice(0, 64), rec.message.slice(0, 10000), details ? String(details).slice(0, 20000) : null]);
    if (buf.length > 500) flush();
    else if (!timer) timer = setTimeout(flush, 1000);
  });
  return flush;
}

async function connectDb() {
  const cfg = config.get().database;
  const secrets = config.loadSecrets();
  if (!secrets || !secrets.dbPassword) throw new Error('config/secrets.json is missing; start Eagle Engine with "npm start" to initialise the database');
  const until = Date.now() + 60000;
  for (;;) {
    try { return await db.connect(cfg, secrets.dbPassword); }
    catch (e) {
      if (Date.now() > until) throw e;
      log.warn('Waiting for BizDB (' + e.code + ' ' + e.message + ')');
      await db.close().catch(() => {});
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

function listen(server, port, host, name) {
  return new Promise((resolve, reject) => {
    server.once('error', (e) => reject(new Error(name + ' could not listen on ' + host + ':' + port + ' (' + e.code + ')')));
    server.listen(port, host, () => { log.info(name + ' listening on http://' + host + ':' + port); resolve(); });
  });
}

let flushLogs = null;

async function start() {
  const cfg = config.load();
  logger.setLevel(cfg.general.logLevel);
  logger.setDir(paths.resolve(cfg.paths.logs));
  Object.keys(cfg.paths).forEach((k) => paths.ensureDir(paths.resolve(cfg.paths[k])));
  log.info('Starting Eagle Engine ' + SERVER_VERSION + ' (' + cfg.general.serverId + ') on Node ' + process.version);

  await connectDb();
  await migrate.run();
  await seed.run();
  require('./security/license').load();
  flushLogs = attachDbLogSink();
  audit.setBroadcast((row) => bus.emit('audit', row));

  // Wire engines together.
  ecu.setDomainCheck(services.isDomainRunning);
  ecu.setEvents(events);
  events.setEcu(ecu);
  scheduler.setEcu(ecu);
  cps.setEvents(events);
  cps.programs().setEvents(events);
  packages.setEvents(events);
  await events.refreshSubscriptions();
  // Business packages of a branded server (provision/): installed now if missing or older.
  await require('./core/provision').apply(logger.child('Provision'));

  // HTTP and WebSocket servers.
  const host = cfg.network.bindAddress;
  const consoleServer = http.createServer(app.create('console'));
  const apiServer = http.createServer(app.create('api'));
  const wsServer = http.createServer((req, res) => { res.writeHead(426, { 'Content-Type': 'text/plain' }); res.end('WebSocket endpoint'); });
  await listen(consoleServer, cfg.general.consolePort, host, 'Console');
  await listen(apiServer, cfg.general.apiPort, host, 'REST API');
  await listen(wsServer, cfg.general.wsPort, host, 'WebSocket');
  servers.push(consoleServer, apiServer, wsServer);
  // HTTPS (core/tls.js): the REST API, the App Runtime and downloads, encrypted, on a port of its own.
  const tlsCfg = require('./core/tls');
  if (tlsCfg.settings().enabled) {
    try {
      const cred = tlsCfg.credentials();
      const httpsServer = require('https').createServer({ key: cred.key, cert: cred.cert, minVersion: 'TLSv1.2' }, app.create('api'));
      await new Promise((resolve, reject) => { httpsServer.once('error', reject); httpsServer.listen(tlsCfg.settings().port, host, resolve); });
      servers.push(httpsServer);
      tlsCfg.setCurrent({ cert: cred.cert, source: cred.source, listening: true });
      log.info('HTTPS listening on https://' + host + ':' + tlsCfg.settings().port + ' (' + cred.source + ' certificate ' + tlsCfg.fingerprint(cred.cert) + ')');
    } catch (e) {
      tlsCfg.setCurrent({ listening: false, error: e.message });
      log.error('HTTPS could not start: ' + e.message);
    }
  }
  hub.start(wsServer);
  await require('./core/discovery').start(SERVER_VERSION);
  runtime.ports = { console: cfg.general.consolePort, api: cfg.general.apiPort, ws: cfg.general.wsPort };
  services.setApiInfo({ status: 'running', ports: runtime.ports });

  // Execution, services and scheduled system jobs.
  await ecu.start();
  tasks.start();
  await require('./resources/plugins').reload().then((n) => { if (n) log.info(n + ' plugin handler(s) registered'); }).catch((e) => log.warn('Plugins not loaded: ' + e.message));
  scheduler.registerSystemJob('SessionCleanup', '@every 10m', () => auth.purgeExpired());
  scheduler.registerSystemJob('TaskExpiry', '@every 1m', async () => { await tasks.escalateDue(); return tasks.expireDue(); });
  scheduler.registerSystemJob('DataRetention', '30 3 * * *', retention);
  // Dependency and code scan (security/depscan.js), every Sunday; the result shows under Security.
  scheduler.registerSystemJob('SecurityScan', '15 4 * * 0', async () => {
    const out = await require('./security/depscan').scanAll('schedule');
    const high = (out.dependencies.items.concat(out.code.items)).filter((f) => f.severity === 'critical' || f.severity === 'high').length;
    if (high) log.warn('Security scan: ' + high + ' critical or high finding(s); see Security › Scans');
  });
  scheduler.registerSystemJob('ReportSchedules', '@every 20s', () => require('./reports/schedules').runDue());
  scheduler.registerSystemJob('DataBackup', cfg.backup.schedule, async () => { if (config.get().backup.enabled) await backup.create('schedule', 'system'); });
  // Incremental backups between the full ones (off while its schedule is empty).
  scheduler.registerSystemJob('DataBackupIncremental', cfg.backup.incrementalSchedule || cfg.backup.schedule, async () => {
    const b = config.get().backup;
    if (b.enabled && b.incrementalSchedule && !backup.isRunning()) await backup.create('schedule', 'system', { kind: 'incremental' });
  });
  await scheduler.start();
  await services.startConfigured();
  if (cfg.options.performanceMonitoring) metrics.start();

  config.onChange((next, before) => {
    if (next.general.logLevel !== before.general.logLevel) { logger.setLevel(next.general.logLevel); log.info('Log level set to ' + next.general.logLevel); }
    if (next.options.performanceMonitoring !== before.options.performanceMonitoring) { if (next.options.performanceMonitoring) metrics.start(); else metrics.stop(); }
    if (next.backup.schedule !== before.backup.schedule) scheduler.updateSystemJob('DataBackup', next.backup.schedule);
    if (next.backup.incrementalSchedule !== before.backup.incrementalSchedule || next.backup.schedule !== before.backup.schedule) scheduler.updateSystemJob('DataBackupIncremental', next.backup.incrementalSchedule || next.backup.schedule);
    if (JSON.stringify(next.integration) !== JSON.stringify(before.integration)) cps.reload().catch(() => {});
  });

  events.publish('server.started', { version: SERVER_VERSION, serverId: cfg.general.serverId }, { source: 'server', system: true }).catch(() => {});
  log.info('Eagle Engine is running. Console: http://127.0.0.1:' + cfg.general.consolePort + '/');
  if (runtime.supervised) process.send({ type: 'ready', ports: runtime.ports });
}

// Deletes data older than the configured retention periods.
async function retention() {
  const c = config.get();
  const logs = await db.query('DELETE FROM system_logs WHERE created_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY) LIMIT 200000', [c.logging.retentionDays]);
  const execs = await db.query("DELETE FROM executions WHERE status IN ('completed','failed','cancelled') AND finished_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY) LIMIT 100000", [c.execution.historyRetentionDays]);
  const meas = await db.query('DELETE FROM cps_measurements WHERE ts < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY) LIMIT 500000', [c.integration.measurementRetentionDays]);
  const evl = await db.query('DELETE FROM event_log WHERE created_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY) LIMIT 200000', [c.execution.historyRetentionDays]);
  log.info('Retention removed ' + logs.affectedRows + ' log(s), ' + execs.affectedRows + ' execution(s), ' + meas.affectedRows + ' measurement(s), ' + evl.affectedRows + ' event(s)');
  const ai = await require('./ai/models').purge();
  if (ai) log.info('AI inference log retention removed ' + ai + ' row(s)');
  const biz = await require('./resources/retention').run();
  if (biz.deleted || biz.kept) log.info('Business data retention removed ' + biz.deleted + ' row(s)' + (biz.kept ? ', ' + biz.kept + ' kept (still referred to or locked)' : ''));
}

async function shutdown(reason) {
  if (stopping) return;
  stopping = true;
  log.info('Shutting down (' + reason + ')');
  const force = setTimeout(() => { process.stderr.write('Forced exit after shutdown timeout\n'); process.exit(1); }, 30000);
  try {
    hub.stop();
    require('./core/discovery').stop();
    servers.forEach((s) => s.close());
    scheduler.stop();
    metrics.stop();
    await ecu.stop();
    const left = await ecu.drain(10000);
    if (left) log.warn(left + ' execution(s) still running at shutdown; they will be recovered on next start');
    await cps.stop();
    require('./models/python').stop();
    if (flushLogs) await flushLogs();
    log.info('Eagle Engine stopped');
    if (flushLogs) await flushLogs();
    await db.close();
  } catch (e) {
    process.stderr.write('Shutdown error: ' + e.stack + '\n');
  }
  clearTimeout(force);
  logger.close();
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('message', (m) => { if (m && m.type === 'shutdown') shutdown('supervisor'); });
// Started by a supervisor that has gone away: stop cleanly instead of running on unsupervised.
process.on('disconnect', () => shutdown('supervisor disconnected'));
process.on('unhandledRejection', (e) => log.error('Unhandled rejection', e));
process.on('uncaughtException', (e) => { log.fatal('Uncaught exception', e); shutdown('uncaught exception'); });

start().catch((e) => {
  log.fatal('Eagle Engine failed to start: ' + e.message, e);
  setTimeout(() => process.exit(1), 300);
});
