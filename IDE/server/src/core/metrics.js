'use strict';
// Host resource metrics (CPU, memory, disk) with a rolling in-memory history.
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const bus = require('./bus');
const paths = require('./paths');

const HISTORY = 360; // 30 min at 5 s
const DAY_BUCKET_MS = 5 * 60 * 1000; const DAY_POINTS = 288; // 24 h at 5 min (averages)
const state = { timer: null, prevCpu: null, history: [], day: [], bucket: null, disk: null, diskAt: 0, current: null, process: null };

function cpuTimes() {
  return os.cpus().reduce((acc, c) => {
    const t = c.times;
    acc.idle += t.idle; acc.total += t.user + t.nice + t.sys + t.idle + t.irq;
    return acc;
  }, { idle: 0, total: 0 });
}

function sampleCpu() {
  const now = cpuTimes();
  let pct = 0;
  if (state.prevCpu) {
    const dt = now.total - state.prevCpu.total;
    pct = dt > 0 ? Math.round((1 - (now.idle - state.prevCpu.idle) / dt) * 1000) / 10 : 0;
  }
  state.prevCpu = now;
  return Math.max(0, Math.min(100, pct));
}

// Disk usage for the drive holding the data folder. Get-WmiObject works on Windows 7 (PowerShell 2) and later.
function refreshDisk() {
  if (Date.now() - state.diskAt < 30000) return;
  state.diskAt = Date.now();
  const target = paths.resolve('data');
  if (process.platform !== 'win32') return;
  const drive = path.parse(target).root.replace(/\\$/, '');
  const cmd = "$d = Get-WmiObject Win32_LogicalDisk -Filter \"DeviceID='" + drive + "'\"; if ($d) { Write-Output ($d.Size.ToString() + ' ' + $d.FreeSpace.ToString()) }";
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, timeout: 15000 }, (err, out) => {
    if (err) return;
    const m = String(out).trim().split(/\s+/).map(Number);
    if (m.length === 2 && m[0] > 0) state.disk = { drive, total: m[0], free: m[1], usedPct: Math.round((1 - m[1] / m[0]) * 1000) / 10 };
  });
}

function sample() {
  const total = os.totalmem(); const free = os.freemem();
  const mu = process.memoryUsage();
  refreshDisk();
  state.current = {
    ts: new Date().toISOString(),
    cpu: sampleCpu(),
    memory: Math.round((1 - free / total) * 1000) / 10,
    memoryTotal: total,
    memoryFree: free,
    disk: state.disk ? state.disk.usedPct : null,
    diskInfo: state.disk,
    processRss: mu.rss,
    heapUsed: mu.heapUsed,
    load: os.loadavg()[0]
  };
  state.history.push({ ts: state.current.ts, cpu: state.current.cpu, memory: state.current.memory, disk: state.current.disk });
  if (state.history.length > HISTORY) state.history.shift();
  addToDay(state.current);
  bus.emit('metrics', state.current);
}

function start() {
  if (state.timer) return;
  state.prevCpu = cpuTimes();
  setTimeout(sample, 500);
  state.timer = setInterval(sample, 5000);
}

function stop() { if (state.timer) clearInterval(state.timer); state.timer = null; }

// 24-hour history: the samples of each 5-minute interval are averaged into one point.
function addToDay(c) {
  const start = Math.floor(Date.parse(c.ts) / DAY_BUCKET_MS) * DAY_BUCKET_MS;
  const b = state.bucket;
  if (b && b.start !== start) flushBucket();
  if (!state.bucket) state.bucket = { start, n: 0, cpu: 0, memory: 0, disk: 0, diskN: 0 };
  const x = state.bucket;
  x.n++; x.cpu += c.cpu || 0; x.memory += c.memory || 0;
  if (c.disk !== null && c.disk !== undefined) { x.disk += c.disk; x.diskN++; }
}
function flushBucket() {
  const x = state.bucket; state.bucket = null;
  if (!x || !x.n) return;
  const r = (v) => Math.round(v * 10) / 10;
  state.day.push({ ts: new Date(x.start).toISOString(), cpu: r(x.cpu / x.n), memory: r(x.memory / x.n), disk: x.diskN ? r(x.disk / x.diskN) : null });
  if (state.day.length > DAY_POINTS) state.day.shift();
}
function dayHistory() {
  const out = state.day.slice();
  const x = state.bucket;
  if (x && x.n) out.push({ ts: new Date(x.start).toISOString(), cpu: Math.round((x.cpu / x.n) * 10) / 10, memory: Math.round((x.memory / x.n) * 10) / 10, disk: x.diskN ? Math.round((x.disk / x.diskN) * 10) / 10 : null, partial: true });
  return out;
}

function current() {
  if (!state.current) {
    const total = os.totalmem(); const free = os.freemem();
    return { ts: new Date().toISOString(), cpu: 0, memory: Math.round((1 - free / total) * 1000) / 10, memoryTotal: total, memoryFree: free, disk: state.disk ? state.disk.usedPct : null, diskInfo: state.disk };
  }
  return state.current;
}

module.exports = { start, stop, current, history: () => state.history.slice(), dayHistory, isRunning: () => !!state.timer, refreshDisk };
