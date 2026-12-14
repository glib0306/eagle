#!/usr/bin/env node
'use strict';
// Eagle Engine supervisor: starts Eagle Engine's own MySQL 5.6, runs the server process,
// restarts it on request or after a crash (auto recovery), and stops both cleanly.
// Usage: eagle-engine            start (refused when this installation is already running)
//        eagle-engine --status   print the state of the running supervisor
//        eagle-engine --stop     stop Eagle Engine and its MySQL cleanly
//        eagle-engine --restart  restart the server process (MySQL keeps running)
//        eagle-engine --machine-id | --license <QR picture.bmp | code> | --license-status
const path = require('path');
const { fork } = require('child_process');
const config = require('../src/core/config');
const paths = require('../src/core/paths');
const logger = require('../src/core/logger');
const mysqlInstance = require('../src/core/mysql-instance');
const control = require('../src/core/control');

const log = logger.child('Supervisor');
const MAIN = path.join(__dirname, '..', 'src', 'main.js');

let server = null;
let stopping = false;
let restartRequested = false;
let state = 'starting';
let mysqlOwned = false; // only a MySQL this supervisor started or verified as its own is stopped on shutdown
let readyPorts = null;
const startedAt = new Date();
const crashes = [];

function requestRestart(reason) {
  if (!server || stopping) return false;
  log.info('Restarting Eagle Engine: ' + (reason || ''));
  restartRequested = true;
  state = 'restarting';
  readyPorts = null;
  try { server.send({ type: 'shutdown' }); } catch (e) { server.kill(); }
  return true;
}

function startServer() {
  restartRequested = false;
  state = 'starting';
  // windowsHide: when the supervisor runs without a console (started hidden by EagleIDE.exe or as a service),
  // Windows would otherwise open an empty console window for the server process.
  server = fork(MAIN, [], { stdio: 'inherit', windowsHide: true, env: Object.assign({}, process.env, { EAGLE_SUPERVISED: '1' }) });
  server.on('message', (m) => {
    if (m && m.type === 'restart') requestRestart(m.reason);
    if (m && m.type === 'shutdown') { log.info('Stopping Eagle Engine: ' + (m.reason || '')); shutdown(0); }
    if (m && m.type === 'ready') { state = 'running'; readyPorts = m.ports || null; }
  });
  server.on('exit', (code, signal) => {
    server = null;
    if (stopping) return;
    if (restartRequested) { startServer(); return; }
    const now = Date.now();
    crashes.push(now);
    while (crashes.length && now - crashes[0] > 120000) crashes.shift();
    const cfg = config.load();
    if (!cfg.options.autoRecovery) { log.error('Eagle Engine exited (' + (signal || code) + '); auto recovery is disabled'); shutdown(1); return; }
    if (crashes.length > 5) { log.fatal('Eagle Engine crashed ' + crashes.length + ' times in 2 minutes; giving up'); shutdown(1); return; }
    const delay = 1000 * crashes.length;
    log.error('Eagle Engine exited (' + (signal || code) + '); auto recovery restarts it in ' + delay + ' ms');
    setTimeout(() => { if (!stopping) startServer(); }, delay);
  });
}

async function shutdown(code) {
  if (stopping) return;
  stopping = true;
  state = 'stopping';
  log.info('Stopping Eagle Engine');
  if (server) {
    await new Promise((resolve) => {
      const t = setTimeout(() => { try { server.kill(); } catch (e) { /* ignore */ } resolve(); }, 40000);
      server.once('exit', () => { clearTimeout(t); resolve(); });
      try { server.send({ type: 'shutdown' }); } catch (e) { clearTimeout(t); resolve(); }
    });
  }
  const cfg = config.get();
  if (mysqlOwned) await mysqlInstance.stop();
  logger.close();
  process.exit(code || 0);
}

// Replies to local control requests (status / stop / restart).
function onControl(cmd) {
  const status = () => ({ ok: true, state, pid: process.pid, serverPid: server ? server.pid : null, startedAt, root: paths.ROOT, ports: readyPorts || { console: config.get().general.consolePort } });
  if (cmd === 'status') return status();
  if (cmd === 'stop') { setTimeout(() => shutdown(0), 50); return Object.assign(status(), { state: 'stopping' }); }
  if (cmd === 'restart') { requestRestart('requested through the control channel'); return status(); }
  return { ok: false, error: 'Unknown command ' + cmd };
}

async function cli(arg) {
  const r = await control.request(arg === '--stop' ? 'stop' : arg === '--restart' ? 'restart' : 'status');
  if (!r) { console.log('Eagle Engine is not running (' + paths.ROOT + ')'); process.exit(arg === '--status' ? 3 : 0); }
  if (arg === '--stop') {
    process.stdout.write('Stopping Eagle Engine (supervisor pid ' + r.pid + ')');
    const t = Date.now();
    while (Date.now() - t < 90000) {
      await new Promise((res) => setTimeout(res, 1000));
      process.stdout.write('.');
      if (!(await control.request('status', { timeoutMs: 1500 }))) { console.log(' stopped'); process.exit(0); }
    }
    console.log(' still running after 90 s'); process.exit(1);
  }
  console.log(JSON.stringify(r, null, 2));
  process.exit(0);
}

async function main() {
  const existing = await control.request('status', { timeoutMs: 2000 });
  if (existing) {
    console.error('Eagle Engine is already running from ' + existing.root + ' (supervisor pid ' + existing.pid + ', state ' + existing.state + ')');
    process.exit(2);
  }
  const cfg = config.load();
  logger.setLevel(cfg.general.logLevel);
  logger.setDir(paths.resolve(cfg.paths.logs));
  config.ensureSecrets();
  log.info('Eagle IIMS 2.0 Eagle Engine supervisor (pid ' + process.pid + ')');
  await control.listen(onControl);
  if (cfg.database.managed) {
    if (!mysqlInstance.isInstalled()) throw new Error('Managed database selected but the mysql folder of Eagle Engine is missing');
    await mysqlInstance.start();
    mysqlOwned = true;
  }
  startServer();
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
process.on('SIGBREAK', () => shutdown(0));

// License of this computer: --machine-id prints the ID to give to the administrator; --license installs the code from a
// QR code picture (.bmp) or given as text (a running Eagle Engine picks it up within seconds).
function licenseCli(arg, value) {
  config.load();
  logger.setLevel('error'); // the answer on stdout is JSON only
  const license = require('../src/security/license');
  if (arg === '--machine-id') { console.log(license.L.machineId()); process.exit(0); }
  if (arg === '--license') {
    if (!value) { console.error('Usage: eagle-engine --license <QR code picture .bmp | license code>'); process.exit(1); }
    let code = value;
    if (require('fs').existsSync(value)) {
      const qr = require(require('fs').existsSync(path.join(paths.ROOT, 'shared', 'qr-bmp.js')) ? path.join(paths.ROOT, 'shared', 'qr-bmp.js') : path.join(paths.ROOT, '..', '..', 'shared', 'node', 'qr-bmp.js'));
      try { code = qr.readQrFile(value); } catch (e) { console.error(e.message); process.exit(1); }
    }
    try { license.install(code); } catch (e) { console.error(e.message); process.exit(1); }
  }
  const s = license.L.describe(license.current());
  console.log(JSON.stringify(Object.assign({ file: license.file() }, s), null, 2));
  process.exit(s.licensed ? 0 : 4);
}

const arg = process.argv[2];
if (arg === '--status' || arg === '--stop' || arg === '--restart') cli(arg);
else if (arg === '--machine-id' || arg === '--license' || arg === '--license-status') licenseCli(arg, process.argv[3]);
else if (arg) { console.error('Unknown option ' + arg + '. Use --status, --stop, --restart, --machine-id, --license <file> or --license-status.'); process.exit(1); }
else main().catch((e) => { log.fatal(e.message, e); shutdown(1); });
