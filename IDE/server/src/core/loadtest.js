'use strict';
// Load test (SRS 15.3) of this installation at three levels: small organization, medium enterprise, large enterprise.
// Virtual users send a mix of signed-in API requests (with the caller's sign-in) without pause, and database workers
// run short write transactions (insert and delete in one transaction, on a scratch table), for a few seconds per
// level. Measured per level: concurrent users, requests and transactions per second, response times, errors, CPU of
// Eagle Engine and of the computer, memory, database storage, and the recovery time (until a request is answered as
// fast as before the load). Workflow throughput and AI inference times come from what this installation ran.
// One test at a time; it runs in the background and is saved with the hardware it ran on (load_runs).
const os = require('os');
const http = require('http');
const db = require('./db');
const config = require('./config');

const LEVELS = [
  { id: 'small', label: 'Small organization', users: 5, dbWorkers: 1 },
  { id: 'medium', label: 'Medium enterprise', users: 25, dbWorkers: 3 },
  { id: 'large', label: 'Large enterprise', users: 100, dbWorkers: 8 }
];
const PATHS = ['/api/health', '/api/projects', '/api/resources?limit=50', '/api/dashboard/summary', '/api/executions?limit=20'];

let state = { running: false, level: null, startedAt: null, progress: 0, error: null, lastId: null };

function pct(values, p) {
  if (!values.length) return null;
  const s = values.slice().sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] * 10) / 10;
}

function request(agent, port, path, headers) {
  return new Promise((resolve) => {
    const t = process.hrtime();
    const req = http.request({ host: '127.0.0.1', port, path, method: 'GET', headers, agent }, (res) => {
      res.on('data', () => {});
      res.on('end', () => { const d = process.hrtime(t); resolve({ status: res.statusCode, ms: d[0] * 1000 + d[1] / 1e6 }); });
    });
    req.on('error', () => { const d = process.hrtime(t); resolve({ status: 0, ms: d[0] * 1000 + d[1] / 1e6 }); });
    req.setTimeout(15000, () => req.destroy(new Error('timeout')));
    req.end();
  });
}

function cpuTimes() { return os.cpus().reduce((o, c) => { const t = c.times; o.idle += t.idle; o.total += t.user + t.nice + t.sys + t.idle + t.irq; return o; }, { idle: 0, total: 0 }); }
async function dbBytes() { const r = await db.one('SELECT COALESCE(SUM(DATA_LENGTH + INDEX_LENGTH), 0) AS b FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()'); return Number(r.b); }

// Paths this user may read (a path answering 403 or 404 is left out of the mix).
async function usablePaths(port, headers) {
  const agent = new http.Agent({ keepAlive: false });
  const ok = [];
  for (const p of PATHS) { const r = await request(agent, port, p, headers); if (r.status >= 200 && r.status < 300) ok.push(p); }
  return ok.length ? ok : ['/api/health'];
}

async function baseline(port, headers, paths) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const v = [];
  for (let i = 0; i < 10; i++) v.push((await request(agent, port, paths[i % paths.length], headers)).ms);
  agent.destroy();
  return pct(v, 50);
}

async function runLevel(level, seconds, port, headers, paths) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: level.users + 2 });
  const lat = []; let errors = 0; let limited = 0; let requests = 0; let tx = 0; let txErrors = 0; const txLat = [];
  const stopAt = Date.now() + seconds * 1000;
  const mem = { rssPeak: process.memoryUsage().rss, heapPeak: process.memoryUsage().heapUsed };
  const memTimer = setInterval(() => { const m = process.memoryUsage(); if (m.rss > mem.rssPeak) mem.rssPeak = m.rss; if (m.heapUsed > mem.heapPeak) mem.heapPeak = m.heapUsed; }, 200);
  const cpu0 = process.cpuUsage(); const sys0 = cpuTimes(); const t0 = process.hrtime();
  const bytes0 = await dbBytes();
  const user = async (n) => {
    let i = n;
    while (Date.now() < stopAt) {
      const r = await request(agent, port, paths[i++ % paths.length], headers);
      requests++;
      if (r.status === 429) limited++;
      else if (r.status < 200 || r.status >= 400) errors++;
      else lat.push(r.ms);
    }
  };
  const dbWorker = async (n) => {
    while (Date.now() < stopAt) {
      const t = process.hrtime();
      try {
        await db.transaction(async (q) => {
          const ins = await q.query('INSERT INTO load_scratch (worker, payload) VALUES (?, ?)', [n, 'load test ' + Date.now()]);
          await q.one('SELECT id, payload FROM load_scratch WHERE id = ?', [ins.insertId]);
          await q.query('DELETE FROM load_scratch WHERE id = ?', [ins.insertId]);
        });
        tx++;
        const d = process.hrtime(t); txLat.push(d[0] * 1000 + d[1] / 1e6);
      } catch (e) { txErrors++; }
    }
  };
  const users = []; for (let i = 0; i < level.users; i++) users.push(user(i));
  const workers = []; for (let i = 0; i < level.dbWorkers; i++) workers.push(dbWorker(i));
  await Promise.all(users.concat(workers));
  const d = process.hrtime(t0); const wall = d[0] + d[1] / 1e9;
  const cpu = process.cpuUsage(cpu0); const sys1 = cpuTimes();
  clearInterval(memTimer);
  agent.destroy();
  const bytes1 = await dbBytes();
  const cores = os.cpus().length || 1;
  return {
    id: level.id, label: level.label, users: level.users, dbWorkers: level.dbWorkers, seconds: Math.round(wall * 10) / 10,
    requests, errors, limited, requestsPerSecond: Math.round((requests / wall) * 10) / 10,
    p50: pct(lat, 50), p95: pct(lat, 95), max: lat.length ? Math.round(Math.max.apply(null, lat)) : null,
    transactions: tx, transactionErrors: txErrors, transactionsPerSecond: Math.round((tx / wall) * 10) / 10, transactionP95: pct(txLat, 95),
    cpuEngine: Math.round(((cpu.user + cpu.system) / 1e6 / wall / cores) * 1000) / 10,
    cpuComputer: Math.round((1 - (sys1.idle - sys0.idle) / Math.max(1, sys1.total - sys0.total)) * 1000) / 10,
    memoryPeakMb: Math.round(mem.rssPeak / 1048576), heapPeakMb: Math.round(mem.heapPeak / 1048576),
    databaseMb: Math.round(bytes1 / 1048576 * 10) / 10, databaseGrowthKb: Math.round((bytes1 - bytes0) / 1024)
  };
}

// Until a request is answered within 1.5 times the time before the load (or 20 ms), up to 30 s.
async function recovery(port, headers, paths, before) {
  const agent = new http.Agent({ keepAlive: false });
  const limit = Math.max(20, (before || 10) * 1.5);
  const t = Date.now();
  while (Date.now() - t < 30000) {
    const r = await request(agent, port, paths[0], headers);
    if (r.status >= 200 && r.status < 400 && r.ms <= limit) return Date.now() - t;
    await new Promise((res) => setTimeout(res, 50));
  }
  return null;
}

// Workflows completed per minute (busiest minute of the last 7 days) and AI inference times of the last 30 days.
async function history() {
  const wf = await db.one(`SELECT COALESCE(MAX(n), 0) AS peak, COALESCE(SUM(n), 0) AS total FROM (SELECT COUNT(*) AS n FROM executions WHERE exec_type = 'workflow' AND status = 'completed'
    AND finished_at > UTC_TIMESTAMP() - INTERVAL 7 DAY GROUP BY DATE_FORMAT(finished_at, '%Y-%m-%d %H:%i')) x`);
  const ai = await db.one('SELECT COUNT(*) AS n, ROUND(AVG(ms)) AS avgMs, MAX(ms) AS maxMs FROM ai_inference_log WHERE ok = 1 AND created_at > UTC_TIMESTAMP() - INTERVAL 30 DAY').catch(() => null);
  const restore = await db.one("SELECT COUNT(*) AS n, ROUND(AVG(duration_ms)) AS avgMs FROM backup_recoveries WHERE duration_ms IS NOT NULL AND started_at > UTC_TIMESTAMP() - INTERVAL 365 DAY").catch(() => null);
  return {
    workflowsPerMinutePeak: Number(wf.peak), workflowsLast7Days: Number(wf.total),
    aiInferences: ai ? Number(ai.n) : 0, aiAvgMs: ai && ai.avgMs !== null ? Number(ai.avgMs) : null, aiMaxMs: ai && ai.maxMs !== null ? Number(ai.maxMs) : null,
    restores: restore ? Number(restore.n) : 0, restoreAvgMs: restore && restore.avgMs !== null ? Number(restore.avgMs) : null
  };
}

function status() { return Object.assign({}, state); }

// Starts a test in the background: levels (ids), seconds per level (2-120), headers: the caller's sign-in.
function start(opts, headers, username) {
  if (state.running) { const e = new Error('A load test is running already'); e.status = 409; throw e; }
  const o = opts || {};
  const seconds = Math.max(2, Math.min(Number(o.seconds) || 10, 120));
  const levels = (Array.isArray(o.levels) && o.levels.length ? LEVELS.filter((l) => o.levels.indexOf(l.id) >= 0) : LEVELS)
    .map((l) => Object.assign({}, l, o.users && o.users[l.id] ? { users: Math.max(1, Math.min(Number(o.users[l.id]) || l.users, 500)) } : {}));
  if (!levels.length) { const e = new Error('Choose the levels: ' + LEVELS.map((l) => l.id).join(', ')); e.status = 400; throw e; }
  state = { running: true, level: levels[0].id, startedAt: new Date().toISOString(), progress: 0, error: null, lastId: state.lastId, seconds, levels: levels.map((l) => l.id) };
  (async () => {
    const port = config.get().general.apiPort;
    const results = [];
    const paths = await usablePaths(port, headers);
    for (let i = 0; i < levels.length; i++) {
      state.level = levels[i].id; state.progress = i / levels.length;
      const before = await baseline(port, headers, paths);
      const r = await runLevel(levels[i], seconds, port, headers, paths);
      r.baselineMs = before;
      r.recoveryMs = await recovery(port, headers, paths, before);
      results.push(r);
    }
    const hw = await require('./perf').hardware();
    const extra = Object.assign({ paths }, await history());
    const ins = await db.query('INSERT INTO load_runs (username, seconds, hardware_json, levels_json, extra_json) VALUES (?, ?, ?, ?, ?)', [username || null, seconds, JSON.stringify(hw), JSON.stringify(results), JSON.stringify(extra)]);
    state = { running: false, level: null, startedAt: state.startedAt, progress: 1, error: null, lastId: ins.insertId };
  })().catch((e) => { state = { running: false, level: null, startedAt: state.startedAt, progress: 0, error: e.message, lastId: state.lastId }; });
  return status();
}

async function runs(limit) {
  const rows = await db.query('SELECT * FROM load_runs ORDER BY id DESC LIMIT ?', [Math.max(1, Math.min(Number(limit) || 10, 100))]);
  return rows.map((r) => ({ id: r.id, at: r.created_at, username: r.username, seconds: r.seconds, hardware: db.parse(r.hardware_json, {}), levels: db.parse(r.levels_json, []), extra: db.parse(r.extra_json, {}) }));
}

module.exports = { LEVELS, start, status, runs };
