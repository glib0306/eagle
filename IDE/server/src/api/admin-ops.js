'use strict';
// Administration API, operations (IDE administration): ERP / MES configuration, audit statistics, the local update
// repository (offline package updates) and maintenance checks.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const db = require('../core/db');
const bus = require('../core/bus');
const config = require('../core/config');
const paths = require('../core/paths');
const metrics = require('../core/metrics');
const migrate = require('../core/migrate');
const backup = require('../core/backup');
const auth = require('../security/auth');
const audit = require('../security/audit');
const packages = require('../packages/manager');
const semver = require('../packages/semver');
const domainConfig = require('../admin/domain-config');
const { wrap, badRequest, HttpError } = require('../core/errors');

const r = express.Router();
const P = auth.requirePerm;

// ---------------------------------------------------------------- ERP / MES configuration
async function domainStats(domain) {
  const v = (await domainConfig.values(domain)).values;
  const mods = v.modules || {};
  const enabled = Object.keys(mods).filter((k) => mods[k]).length;
  const wf = Number((await db.one('SELECT COUNT(*) AS n FROM business_workflows WHERE domain = ?', [domain])).n);
  const regs = await db.query('SELECT code, name, status FROM business_registrations WHERE category = ?', [domain]);
  const params = domainConfig.SCHEMAS[domain].sections.reduce((a, s) => a + s.fields.reduce((b, f) => b + (f.type === 'table' ? (v[s.id][f.key] || []).length : 1), 0), 0);
  const out = { modulesEnabled: enabled, modulesTotal: Object.keys(mods).length, workflows: wf, parameters: params, registrations: regs, status: v.general.status };
  if (domain === 'erp') out.masterData = (v.masterData.units || []).length + Number((await db.one("SELECT COUNT(*) AS n FROM business_resources WHERE kind = 'datamodel'")).n);
  if (domain === 'mes') {
    out.workCenters = (v.workCenters.items || []).length; out.productionLines = (v.productionLines.items || []).length; out.operations = (v.operations.items || []).length;
    out.equipment = Number((await db.one('SELECT COUNT(*) AS n FROM cps_devices')).n);
  }
  return out;
}

r.get('/appconfig/:domain(erp|mes)', P('appconfig.view'), wrap(async (req, res) => {
  const d = req.params.domain;
  const [schema, vals, stats] = await Promise.all([domainConfig.describe(d), domainConfig.values(d), domainStats(d)]);
  res.json({ domain: d, schema, values: vals.values, lastChange: vals.lastChange, customised: vals.customised, stats });
}));

async function saveDomain(req, d, patch, action) {
  const { errors, clean } = await domainConfig.validate(d, patch);
  if (errors.length) throw badRequest(errors.length + ' setting(s) are not valid', errors);
  await domainConfig.save(d, clean, req.user.username);
  await audit.change(req, action, { resourceType: 'appconfig', resourceId: d, details: { sections: Object.keys(clean) } });
}

r.put('/appconfig/:domain(erp|mes)', P('appconfig.manage'), wrap(async (req, res) => {
  await saveDomain(req, req.params.domain, (req.body || {}).values, 'appconfig.save');
  res.json({ ok: true, stats: await domainStats(req.params.domain) });
}));

// Apply: announces the saved configuration to running services and connected clients.
r.post('/appconfig/:domain(erp|mes)/apply', P('appconfig.manage'), wrap(async (req, res) => {
  const d = req.params.domain;
  const vals = await domainConfig.values(d);
  bus.emit('appconfig', { domain: d, by: req.user.username });
  await audit.change(req, 'appconfig.apply', { resourceType: 'appconfig', resourceId: d });
  res.json({ ok: true, appliedAt: new Date().toISOString(), customised: vals.customised });
}));

r.post('/appconfig/:domain(erp|mes)/reset', P('appconfig.manage'), wrap(async (req, res) => {
  const d = req.params.domain; const s = (req.body || {}).section || null;
  if (s && !domainConfig.section(d, s)) throw badRequest('Unknown section ' + s);
  await domainConfig.reset(d, s);
  await audit.change(req, 'appconfig.reset', { resourceType: 'appconfig', resourceId: d, details: { section: s || 'all' } });
  res.json({ ok: true });
}));

r.get('/appconfig/:domain(erp|mes)/export', P('appconfig.view'), wrap(async (req, res) => {
  const d = req.params.domain;
  const vals = await domainConfig.values(d);
  await audit.record(req, 'appconfig.export', { resourceType: 'appconfig', resourceId: d });
  res.json({ format: 'eagle-appconfig', formatVersion: 1, domain: d, exportedAt: new Date().toISOString(), values: vals.values });
}));

r.post('/appconfig/:domain(erp|mes)/import', P('appconfig.manage'), wrap(async (req, res) => {
  const doc = req.body || {};
  if (doc.format !== 'eagle-appconfig' || doc.domain !== req.params.domain) throw badRequest('Not an ' + req.params.domain.toUpperCase() + ' configuration export');
  await saveDomain(req, req.params.domain, doc.values, 'appconfig.import');
  res.json({ ok: true });
}));

// ---------------------------------------------------------------- audit statistics
r.get('/audit/stats', P('audit.view'), wrap(async (req, res) => {
  const days = Math.max(1, Math.min(Number(req.query.days) || 7, 90));
  const total = await db.one(`SELECT COUNT(*) AS n, SUM(category = 'login') AS login, SUM(category = 'operation') AS operation, SUM(category = 'change') AS changes,
    SUM(category = 'violation') AS violation, SUM(outcome <> 'success') AS failed FROM audit_log`);
  const perDay = await db.query(`SELECT DATE(created_at) AS day, category, COUNT(*) AS n FROM audit_log WHERE created_at >= DATE_SUB(UTC_DATE(), INTERVAL ? DAY)
    GROUP BY day, category ORDER BY day`, [days - 1]);
  const since = 'created_at >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL ' + days + ' DAY)';
  const topUsers = await db.query('SELECT username, COUNT(*) AS n FROM audit_log WHERE ' + since + ' AND username IS NOT NULL GROUP BY username ORDER BY n DESC LIMIT 5');
  const topResources = await db.query('SELECT resource_type AS type, COUNT(*) AS n FROM audit_log WHERE ' + since + ' AND resource_type IS NOT NULL GROUP BY resource_type ORDER BY n DESC LIMIT 5');
  const period = await db.one('SELECT SUM(category = \'violation\') AS violations, SUM(category = \'change\') AS changes, COUNT(*) AS n FROM audit_log WHERE ' + since);
  const users = await db.query('SELECT DISTINCT username FROM audit_log WHERE username IS NOT NULL ORDER BY username LIMIT 500');
  const types = await db.query('SELECT DISTINCT resource_type AS t FROM audit_log WHERE resource_type IS NOT NULL ORDER BY t');
  const num = (v) => Number(v || 0);
  res.json({
    days,
    totals: { all: num(total.n), login: num(total.login), operation: num(total.operation), change: num(total.changes), violation: num(total.violation), failed: num(total.failed) },
    period: { all: num(period.n), violations: num(period.violations), changes: num(period.changes) },
    perDay: perDay.map((x) => ({ day: x.day instanceof Date ? x.day.toISOString().slice(0, 10) : String(x.day).slice(0, 10), category: x.category, count: Number(x.n) })),
    topUsers: topUsers.map((x) => ({ username: x.username, count: Number(x.n) })),
    topResources: topResources.map((x) => ({ type: x.type, count: Number(x.n) })),
    filters: { users: users.map((x) => x.username), resourceTypes: types.map((x) => x.t) },
    retention: { audit: 'Kept permanently (append-only, no delete API)', systemLogDays: config.get().logging.retentionDays }
  });
}));

// ---------------------------------------------------------------- updates (local / offline repository)
let lastCheck = null;
function repoDir() { return paths.ensureDir(paths.resolve(config.get().paths.updates)); }
const UPDATE_FILE_RE = /^[A-Za-z0-9_.@-]{1,180}\.(epkg|json)$/;
const SYSTEM_FILE_RE = /^EagleEngine[A-Za-z0-9_.-]*\.(zip|exe)$/i;
function sha256File(p) { return new Promise((resolve, reject) => { const h = crypto.createHash('sha256'); fs.createReadStream(p).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject); }); }

async function scan() {
  const dir = repoDir();
  const installed = await db.query("SELECT name, version FROM business_packages WHERE status = 'installed'");
  const registered = await db.query('SELECT name, version, status FROM business_packages');
  const items = [];
  for (const f of fs.readdirSync(dir).sort()) {
    const p = path.join(dir, f); const st = fs.statSync(p);
    if (!st.isFile()) continue;
    if (UPDATE_FILE_RE.test(f)) {
      const it = { type: 'package', file: f, sizeBytes: st.size, modifiedAt: st.mtime };
      try {
        if (st.size > 50 * 1024 * 1024) throw new Error('larger than 50 MB');
        const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
        const errors = packages.validateDoc(doc);
        const m = doc.manifest || {};
        it.name = m.name; it.version = m.version; it.description = m.description || ''; it.domain = m.domain || null;
        if (errors.length) { it.status = 'invalid'; it.errors = errors.slice(0, 5); }
        else {
          it.checksumOk = true;
          const cur = installed.find((x) => x.name === m.name);
          it.currentVersion = cur ? cur.version : null;
          const reg = registered.find((x) => x.name === m.name && x.version === m.version);
          it.registered = !!reg;
          if (!cur) it.status = 'new';
          else { const c = semver.compare(m.version, cur.version); it.status = c > 0 ? 'update' : c === 0 ? 'installed' : 'older'; }
        }
      } catch (e) { it.status = 'invalid'; it.errors = [e.message]; }
      items.push(it);
    } else if (SYSTEM_FILE_RE.test(f)) {
      // Eagle Engine runtime updates are verified here and installed with the Eagle Engine installer, not over the API.
      const it = { type: 'system', file: f, sizeBytes: st.size, modifiedAt: st.mtime, name: 'Eagle Engine runtime', currentVersion: packages.SERVER_VERSION };
      const vm = /(\d+\.\d+\.\d+)/.exec(f); it.version = vm ? vm[1] : null;
      const side = p + '.sha256';
      if (fs.existsSync(side)) {
        const expected = String(fs.readFileSync(side, 'utf8')).trim().split(/\s+/)[0].toLowerCase();
        it.checksumOk = expected === (await sha256File(p));
      } else it.checksumOk = null;
      it.status = it.checksumOk === false ? 'invalid' : it.version && semver.valid(it.version) && semver.compare(it.version, packages.SERVER_VERSION) > 0 ? 'manual' : 'installed';
      items.push(it);
    }
  }
  lastCheck = new Date().toISOString();
  return items;
}

r.get('/updates', P('packages.view'), wrap(async (req, res) => {
  const items = await scan();
  const installedCount = Number((await db.one("SELECT COUNT(*) AS n FROM business_packages WHERE status = 'installed'")).n);
  res.json({
    serverVersion: packages.SERVER_VERSION, installedPackages: installedCount, lastCheck, items,
    available: items.filter((i) => i.status === 'update' || i.status === 'new').length,
    info: { mode: 'Local / Offline', repository: repoDir(), autoUpdate: false, verification: 'SHA-256 checksum (packages: content checksum; runtime: .sha256 file)' }
  });
}));

r.get('/updates/history', P('packages.view'), wrap(async (req, res) => {
  const rows = await db.query(`SELECT h.id, h.created_at AS ts, h.action, h.from_version AS fromVersion, h.to_version AS toVersion, h.username, h.details, p.name
    FROM package_history h JOIN business_packages p ON p.id = h.package_id ORDER BY h.id DESC LIMIT 100`);
  res.json({ items: rows.map((x) => Object.assign(x, { details: db.parse(x.details, null) })) });
}));

// Copies an update file into the repository ("Import from file").
r.post('/updates/upload', P('updates.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const name = String(b.fileName || '');
  if (!UPDATE_FILE_RE.test(name)) throw badRequest('Only package files (.epkg or .json) can be added');
  let doc; try { doc = JSON.parse(String(b.content || '')); } catch (e) { throw badRequest('The file is not a valid package'); }
  const errors = packages.validateDoc(doc);
  if (errors.length) throw badRequest('Package validation failed', errors);
  fs.writeFileSync(path.join(repoDir(), name), String(b.content));
  await audit.change(req, 'update.upload', { resourceType: 'update', resourceId: name });
  res.status(201).json({ ok: true, file: name });
}));

// Installs package updates from the repository: each file is imported (checksum verified) and installed.
r.post('/updates/install', P('updates.manage'), wrap(async (req, res) => {
  if (!auth.can(req.user, 'packages.deploy')) throw new HttpError(403, 'Installing packages needs the packages.deploy permission');
  const files = Array.isArray((req.body || {}).files) ? req.body.files.map(String) : [];
  if (!files.length) throw badRequest('Choose the updates to install');
  const results = [];
  for (const f of files) {
    if (!UPDATE_FILE_RE.test(f)) { results.push({ file: f, ok: false, error: 'Not a package update' }); continue; }
    const p = path.join(repoDir(), f);
    try {
      if (!fs.existsSync(p)) throw new Error('File not found in the repository');
      const pkg = await packages.importFile(fs.readFileSync(p, 'utf8'), req.user);
      if (pkg.status === 'installed') { results.push({ file: f, ok: true, name: pkg.name, version: pkg.version, skipped: 'already installed' }); continue; }
      const out = await packages.install(pkg.id, req.user);
      results.push({ file: f, ok: true, name: out.name, version: out.version });
      await audit.change(req, 'update.install', { resourceType: 'package', resourceId: out.name + '@' + out.version, details: { file: f } });
    } catch (e) {
      results.push({ file: f, ok: false, error: e.message, details: e.details });
      await audit.change(req, 'update.install', { resourceType: 'update', resourceId: f, outcome: 'failure', details: { error: e.message } });
    }
  }
  res.json({ results });
}));

// ---------------------------------------------------------------- maintenance
r.get('/system/check', P('server.view'), wrap(async (req, res) => {
  const checks = [];
  const add = (id, name, status, detail) => checks.push({ id, name, status, detail });
  const ping = await db.ping();
  add('database', 'BizDB connection', ping.ok ? 'ok' : 'error', ping.ok ? 'Responds in ' + ping.latencyMs + ' ms' : ping.error);
  const files = migrate.listMigrations(); const applied = await db.one('SELECT MAX(version) AS v, COUNT(*) AS n FROM schema_migrations');
  add('schema', 'Database schema', Number(applied.n) === files.length ? 'ok' : 'error', 'Version ' + applied.v + ' (' + applied.n + ' of ' + files.length + ' migrations applied)');
  const m = metrics.current();
  add('disk', 'Disk space', m.disk === null || m.disk === undefined ? 'warn' : m.disk > 90 ? 'error' : m.disk > 80 ? 'warn' : 'ok', m.disk === null || m.disk === undefined ? 'Not measured yet' : m.disk + '% used');
  add('memory', 'Memory', m.memory > 90 ? 'warn' : 'ok', m.memory + '% used');
  const last = await db.one("SELECT finished_at FROM backups WHERE status = 'completed' ORDER BY id DESC LIMIT 1");
  const ageH = last ? (Date.now() - new Date(last.finished_at).getTime()) / 3600e3 : null;
  add('backup', 'Recent backup', ageH === null ? 'warn' : ageH > 48 ? 'warn' : 'ok', ageH === null ? 'No completed backup yet' : 'Last backup ' + Math.round(ageH) + ' h ago' + (config.get().backup.enabled ? '' : ' (scheduled backups are off)'));
  const failed = Number((await db.one("SELECT COUNT(*) AS n FROM executions WHERE status = 'failed' AND queued_at >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 24 HOUR)")).n);
  add('executions', 'Executions (24 h)', failed ? 'warn' : 'ok', failed + ' failed');
  const viol = Number((await db.one("SELECT COUNT(*) AS n FROM audit_log WHERE category = 'violation' AND created_at >= DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 24 HOUR)")).n);
  add('security', 'Security violations (24 h)', viol ? 'warn' : 'ok', viol + ' denied request(s)');
  const locked = Number((await db.one('SELECT COUNT(*) AS n FROM users WHERE locked_until > UTC_TIMESTAMP(3)')).n);
  add('accounts', 'Locked accounts', locked ? 'warn' : 'ok', locked + ' locked');
  const offline = Number((await db.one("SELECT COUNT(*) AS n FROM cps_devices WHERE is_enabled = 1 AND status = 'offline'")).n);
  add('devices', 'CPS devices', offline ? 'warn' : 'ok', offline + ' enabled device(s) offline');
  await audit.record(req, 'system.check', { details: { problems: checks.filter((c) => c.status !== 'ok').length } });
  res.json({ checks, ok: checks.every((c) => c.status === 'ok'), at: new Date().toISOString(), backupRunning: backup.isRunning() });
}));

// Refreshes MySQL index statistics of every BizDB table (ANALYZE TABLE: reads only, changes no data).
r.post('/system/maintenance/analyze', P('server.control'), wrap(async (req, res) => {
  const tables = await db.query('SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = \'BASE TABLE\'');
  const t0 = Date.now(); const results = [];
  for (const x of tables) {
    const rows = await db.query('ANALYZE TABLE `' + String(x.t).replace(/`/g, '') + '`');
    const last = rows[rows.length - 1] || {};
    results.push({ table: x.t, status: last.Msg_text || 'OK' });
  }
  await audit.record(req, 'system.maintenance.analyze', { details: { tables: results.length } });
  res.json({ tables: results.length, durationMs: Date.now() - t0, results });
}));

// Drops the cached user and permission data so changes made directly in BizDB take effect at once.
r.post('/system/maintenance/clear-cache', P('server.control'), wrap(async (req, res) => {
  auth.invalidateUser();
  await audit.record(req, 'system.maintenance.clear-cache');
  res.json({ ok: true });
}));

module.exports = r;
