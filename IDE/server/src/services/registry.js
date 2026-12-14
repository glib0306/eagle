'use strict';
// Business Services: ERP, MES and CPS service engines plus the ECU, API and Data services.
// Stopping a domain service blocks execution of that domain's activities, scripts and workflows.
const bus = require('../core/bus');
const db = require('../core/db');
const config = require('../core/config');
const log = require('../core/logger').child('Services');
const ecu = require('../ecu/ecu');
const cps = require('../cps/manager');

const domains = {
  erp: { id: 'erp', name: 'ERP Service Engine', domain: 'erp', status: 'stopped', startedAt: null },
  mes: { id: 'mes', name: 'MES Service Engine', domain: 'mes', status: 'stopped', startedAt: null }
};

let apiInfo = { status: 'stopped', ports: {} };

async function startService(id) {
  if (domains[id]) {
    domains[id].status = 'running'; domains[id].startedAt = new Date();
  } else if (id === 'cps') {
    await cps.start();
  } else if (id === 'ecu') {
    await ecu.start();
  } else {
    throw Object.assign(new Error('Service ' + id + ' cannot be started from here'), { status: 400 });
  }
  log.info('Service ' + id.toUpperCase() + ' started');
  bus.emit('services', await list());
}

async function stopService(id) {
  if (domains[id]) {
    domains[id].status = 'stopped'; domains[id].startedAt = null;
  } else if (id === 'cps') {
    await cps.stop();
  } else if (id === 'ecu') {
    await ecu.stop();
  } else {
    throw Object.assign(new Error('Service ' + id + ' cannot be stopped from here'), { status: 400 });
  }
  log.info('Service ' + id.toUpperCase() + ' stopped');
  bus.emit('services', await list());
}

function isDomainRunning(domain) {
  if (!domain || domain === 'common') return true;
  if (domain === 'cps') return cps.isRunning();
  return domains[domain] ? domains[domain].status === 'running' : true;
}

async function startConfigured() {
  const s = config.get().services;
  if (s.erp) await startService('erp');
  if (s.mes) await startService('mes');
  if (s.cps) await startService('cps');
}

async function list() {
  const counts = {};
  if (db.isConnected()) {
    (await db.query('SELECT domain, COUNT(*) AS n FROM business_activities GROUP BY domain')).forEach((r) => { counts[r.domain] = Number(r.n); });
  }
  const c = cps.status();
  const e = ecu.status();
  const dbOk = db.getInfo().connected;
  return [
    Object.assign({}, domains.erp, { kind: 'domain', activities: counts.erp || 0, controllable: true }),
    Object.assign({}, domains.mes, { kind: 'domain', activities: counts.mes || 0, controllable: true }),
    { id: 'cps', name: 'CPS Service Engine', domain: 'cps', kind: 'domain', status: c.running ? 'running' : 'stopped', startedAt: c.startedAt, activities: counts.cps || 0, devices: c.devices, workerPid: c.workerPid, controllable: true },
    { id: 'ecu', name: 'Execution Control Unit', kind: 'core', status: e.status, startedAt: e.startedAt, running: e.running, controllable: true },
    { id: 'api', name: 'API Service (REST / WebSocket)', kind: 'core', status: apiInfo.status, ports: apiInfo.ports, controllable: false },
    { id: 'data', name: 'Data Service (MySQL / BizDB)', kind: 'core', status: dbOk ? 'running' : 'error', database: db.getInfo().database, version: db.getInfo().version, controllable: false }
  ];
}

module.exports = { startService, stopService, isDomainRunning, startConfigured, list, setApiInfo: (i) => { apiInfo = i; }, DOMAIN_IDS: ['erp', 'mes', 'cps'] };
