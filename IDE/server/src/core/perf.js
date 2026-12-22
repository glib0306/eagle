'use strict';
// SRS 6.2 performance targets, checked on this installation with its own hardware and data:
//   Local API response < 500 ms, standard database query < 500 ms   measured now (requests and queries are repeated)
//   Simple workflow execution < 2 s                                   from the workflow runs of the last 30 days that ran by
//                                                                     themselves (no human task, timer, event wait, HTTP, AI or activity)
//   Form opening < 1.5 s, dashboard rendering < 3 s                  from the App Runtime: every form and dashboard
//                                                                     screen reports how long it took until its data was shown
//   Standard application deployment < 2 min                          from package installs (timed by the package manager)
// Each check is saved with the hardware and the workload it ran on (perf_runs), so results can be compared over time.
const os = require('os');
const http = require('http');
const db = require('./db');
const config = require('./config');

const TARGETS = [
  { id: 'api', label: 'Local API response', target: 500 },
  { id: 'query', label: 'Standard database query', target: 500 },
  { id: 'workflow', label: 'Simple workflow execution', target: 2000 },
  { id: 'form', label: 'Form opening', target: 1500 },
  { id: 'dashboard', label: 'Standard dashboard rendering', target: 3000 },
  { id: 'deployment', label: 'Standard application deployment', target: 120000 }
];
const SAMPLE_KINDS = ['form', 'dashboard', 'deployment'];

function pct(values, p) {
  if (!values.length) return null;
  const s = values.slice().sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]);
}
const stats = (values) => ({ n: values.length, p50: pct(values, 50), p95: pct(values, 95), max: values.length ? Math.round(Math.max.apply(null, values)) : null });

// A timing reported by the App Runtime or the package manager; old ones are dropped (90 days).
async function sample(kind, ref, ms, username) {
  if (SAMPLE_KINDS.indexOf(kind) < 0 || !(ms >= 0) || ms > 3600000) return false;
  await db.query('INSERT INTO perf_samples (kind, ref, ms, username) VALUES (?, ?, ?, ?)', [kind, String(ref || '').slice(0, 191), Math.round(ms), username || null]);
  if (Math.random() < 0.02) db.query('DELETE FROM perf_samples WHERE created_at < UTC_TIMESTAMP() - INTERVAL 90 DAY').catch(() => {});
  return true;
}

async function hardware() {
  const cpus = os.cpus() || [];
  const v = await db.one('SELECT VERSION() AS v').catch(() => null);
  return {
    cpu: cpus.length ? cpus[0].model.replace(/\s+/g, ' ').trim() : 'unknown', cores: cpus.length, memoryGb: Math.round(os.totalmem() / 1073741824 * 10) / 10,
    freeMemoryGb: Math.round(os.freemem() / 1073741824 * 10) / 10, os: os.type() + ' ' + os.release() + ' (' + os.arch() + ')', node: process.version, mysql: v ? v.v : null
  };
}

async function workload() {
  const size = await db.one('SELECT COALESCE(SUM(DATA_LENGTH + INDEX_LENGTH), 0) AS b, COUNT(*) AS t FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()');
  const biz = await db.one("SELECT COUNT(*) AS t, COALESCE(SUM(TABLE_ROWS), 0) AS r FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'app\\_%' AND TABLE_TYPE = 'BASE TABLE'");
  const ex = await db.one('SELECT COUNT(*) AS n FROM executions WHERE queued_at > UTC_TIMESTAMP() - INTERVAL 1 DAY');
  const users = await db.one('SELECT COUNT(*) AS n FROM users WHERE is_active = 1');
  return { databaseMb: Math.round(Number(size.b) / 1048576 * 10) / 10, tables: Number(size.t), businessTables: Number(biz.t), businessRows: Number(biz.r), executionsLastDay: Number(ex.n), activeUsers: Number(users.n) };
}

// Requests to this Eagle Engine's own API over the network stack, with the caller's sign-in.
function timedGet(port, path, headers) {
  return new Promise((resolve, reject) => {
    const t = process.hrtime();
    const req = http.request({ host: '127.0.0.1', port, path, method: 'GET', headers }, (res) => {
      res.on('data', () => {}); res.on('end', () => { const d = process.hrtime(t); resolve({ status: res.statusCode, ms: d[0] * 1000 + d[1] / 1e6 }); });
    });
    req.on('error', reject); req.setTimeout(10000, () => req.destroy(new Error('timeout')));
    req.end();
  });
}
async function timed(fn) { const t = process.hrtime(); await fn(); const d = process.hrtime(t); return d[0] * 1000 + d[1] / 1e6; }

async function checkApi(headers) {
  const port = config.get().general.apiPort;
  const values = []; const paths = ['/api/health', '/api/projects', '/api/resources?limit=50'];
  for (let i = 0; i < 30; i++) {
    const r = await timedGet(port, paths[i % paths.length], headers);
    if (r.status >= 400) throw new Error('GET ' + paths[i % paths.length] + ' answered ' + r.status);
    values.push(r.ms);
  }
  return Object.assign(stats(values), { how: '30 requests to /api/health, /api/projects and /api/resources' });
}

async function checkQuery() {
  // The largest business table (the data the applications use); else the execution log.
  const t = await db.one("SELECT TABLE_NAME AS t, TABLE_ROWS AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'app\\_%' AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_ROWS DESC LIMIT 1");
  const table = t && Number(t.n) > 0 ? t.t : 'executions';
  const q = '`' + table.replace(/`/g, '``') + '`';
  const values = [];
  for (let i = 0; i < 10; i++) values.push(await timed(() => db.query('SELECT * FROM ' + q + ' ORDER BY 1 DESC LIMIT 100')));
  for (let i = 0; i < 10; i++) values.push(await timed(() => db.query('SELECT COUNT(*) AS n FROM ' + q)));
  const rows = await db.one('SELECT COUNT(*) AS n FROM ' + q);
  return Object.assign(stats(values), { how: '20 queries on ' + table + ' (' + rows.n + ' rows): the latest 100 rows, and a count' });
}

const NOT_SIMPLE = ['task', 'timer', 'wait', 'http', 'ai', 'activity'];
function isSimple(definition) {
  const d = db.parse(definition, null);
  const nodes = d && Array.isArray(d.nodes) ? d.nodes : null;
  return !!nodes && !nodes.some((n) => n && NOT_SIMPLE.indexOf(n.type) >= 0);
}
async function checkWorkflow() {
  const rows = await db.query(`SELECT e.duration_ms AS ms, e.target_id AS wf FROM executions e WHERE e.exec_type = 'workflow' AND e.status = 'completed' AND e.trigger_type <> 'loadtest'
    AND e.duration_ms IS NOT NULL AND e.finished_at > UTC_TIMESTAMP() - INTERVAL 30 DAY ORDER BY e.id DESC LIMIT 2000`);
  const ids = Array.from(new Set(rows.map((r) => r.wf)));
  const simple = new Set();
  if (ids.length) (await db.query('SELECT id, definition FROM business_workflows WHERE id IN (?)', [ids])).forEach((w) => { if (isSimple(w.definition)) simple.add(w.id); });
  const kept = rows.filter((r) => simple.has(r.wf));
  return Object.assign(stats(kept.map((r) => Number(r.ms))), { how: 'completed runs of the last 30 days of workflows that run by themselves (' + kept.length + ' of ' + rows.length + ' runs; no human task, timer, event wait, HTTP, AI or activity step)' });
}

async function fromSamples(kind, days, how) {
  const rows = await db.query('SELECT ms FROM perf_samples WHERE kind = ? AND created_at > UTC_TIMESTAMP() - INTERVAL ? DAY ORDER BY id DESC LIMIT 2000', [kind, days]);
  return Object.assign(stats(rows.map((r) => Number(r.ms))), { how });
}

// Runs every check; headers: the caller's sign-in for the API requests. Saved in perf_runs.
async function check(headers, username) {
  const started = new Date().toISOString();
  const run = {
    api: () => checkApi(headers), query: checkQuery, workflow: checkWorkflow,
    form: () => fromSamples('form', 30, 'form screens opened in the App Runtime in the last 30 days (until their data was shown)'),
    dashboard: () => fromSamples('dashboard', 30, 'dashboard screens opened in the App Runtime in the last 30 days (until their data was shown)'),
    deployment: () => fromSamples('deployment', 90, 'package installs of the last 90 days')
  };
  const results = [];
  for (const t of TARGETS) {
    let r;
    try { r = await run[t.id](); } catch (e) { r = { n: 0, p50: null, p95: null, max: null, how: 'not measured: ' + e.message }; }
    results.push(Object.assign({ id: t.id, label: t.label, target: t.target, ok: r.p95 === null ? null : r.p95 <= t.target }, r));
  }
  const out = { startedAt: started, hardware: await hardware(), workload: await workload(), results };
  out.ok = results.every((r) => r.ok !== false);
  const ins = await db.query('INSERT INTO perf_runs (username, ok, hardware_json, workload_json, results_json) VALUES (?, ?, ?, ?, ?)',
    [username || null, out.ok ? 1 : 0, JSON.stringify(out.hardware), JSON.stringify(out.workload), JSON.stringify(results)]);
  out.id = ins.insertId;
  return out;
}

async function runs(limit) {
  const rows = await db.query('SELECT * FROM perf_runs ORDER BY id DESC LIMIT ?', [Math.max(1, Math.min(Number(limit) || 20, 200))]);
  return rows.map((r) => ({ id: r.id, at: r.created_at, username: r.username, ok: !!r.ok, hardware: db.parse(r.hardware_json, {}), workload: db.parse(r.workload_json, {}), results: db.parse(r.results_json, []) }));
}

module.exports = { TARGETS, SAMPLE_KINDS, sample, check, runs, hardware, workload, stats, isSimple };
