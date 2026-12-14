'use strict';
// The local Python 3.7 interpreter that trains and runs prediction models (python/eagle_models.py, standard library
// only). Predictions go to one long-running worker process; each training runs in a process of its own, so a long
// training never holds up predictions and a misbehaving model plugin cannot take Eagle Engine down. Nothing is
// downloaded: the interpreter is the one installed on the server (or bundled next to Eagle Engine in python/runtime).
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const config = require('../core/config');
const paths = require('../core/paths');
const log = require('../core/logger').child('Models');

const SCRIPT = path.join(paths.ROOT, 'python', 'eagle_models.py');
const BUNDLED = path.join(paths.ROOT, 'python', 'runtime', 'python.exe'); // packaged Eagle Engine: stage-server.js puts it there
const state = { exe: null, version: null, problem: null, checkedAt: 0, worker: null };

function pluginDir() { return path.join(paths.resolve(config.get().paths.data), 'models', 'plugins'); }

// Where Python 3 may be, in order: the setting, EAGLE_PYTHON, a copy bundled with Eagle Engine, the usual install folders.
function candidates() {
  const c = [];
  const set = (config.get().models || {}).python;
  if (set) c.push(set);
  if (process.env.EAGLE_PYTHON) c.push(process.env.EAGLE_PYTHON);
  c.push(BUNDLED);
  const la = process.env.LOCALAPPDATA; const pf = process.env.ProgramFiles; const pf86 = process.env['ProgramFiles(x86)'];
  ['Python37', 'Python37-32', 'Python38', 'Python39'].forEach((v) => {
    if (la) c.push(path.join(la, 'Programs', 'Python', v, 'python.exe'));
    c.push(path.join('C:\\', v, 'python.exe'));
    if (pf) c.push(path.join(pf, v, 'python.exe'));
    if (pf86) c.push(path.join(pf86, v, 'python.exe'));
  });
  c.push('python.exe');
  return c;
}

function probe(exe) {
  return new Promise((resolve) => {
    execFile(exe, ['-I', '-c', 'import sys; print("%d.%d.%d" % sys.version_info[:3])'], { timeout: 10000, windowsHide: true }, (err, out) => {
      const v = !err && /^(\d+)\.(\d+)\.(\d+)/.exec(String(out).trim());
      resolve(v && Number(v[1]) === 3 && Number(v[2]) >= 6 ? String(out).trim() : null);
    });
  });
}

async function find(force) {
  if (!force && state.exe && Date.now() - state.checkedAt < 300000) return state;
  state.exe = null; state.version = null; state.problem = null; state.checkedAt = Date.now();
  for (const exe of candidates()) {
    if (path.isAbsolute(exe) && !fs.existsSync(exe)) continue;
    const v = await probe(exe);
    if (v) { state.exe = exe; state.version = v; break; }
    if (exe === BUNDLED) state.problem = 'The Python bundled with Eagle Engine (' + BUNDLED + ') does not start. On Windows 7 it needs the Universal C Runtime (Windows update KB2999226).';
  }
  return state;
}

function notFoundText(s) {
  return s.problem || 'Python 3.7 was not found on this server: install it, or set its path in Settings (models.python)';
}

async function interpreter() {
  const s = await find(false);
  if (!s.exe) throw Object.assign(new Error(notFoundText(s)), { status: 503 });
  return s.exe;
}

// One worker process: JSON lines in and out.
class Worker {
  constructor(exe) {
    fs.mkdirSync(pluginDir(), { recursive: true });
    this.proc = spawn(exe, ['-I', '-u', SCRIPT], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: Object.assign({}, process.env, { EAGLE_MODEL_PLUGINS: pluginDir(), PYTHONIOENCODING: 'utf-8' }) });
    this.pending = new Map(); this.seq = 0; this.buf = ''; this.alive = true;
    this.proc.stdout.on('data', (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch (e) { continue; }
        const p = this.pending.get(m.id);
        if (!p) continue;
        this.pending.delete(m.id); clearTimeout(p.timer);
        if (m.ok) p.resolve(m.result); else p.reject(Object.assign(new Error(m.error), { status: 400 }));
      }
    });
    this.proc.stderr.on('data', (d) => { String(d).split(/\r?\n/).filter(Boolean).forEach((l) => log.debug('python: ' + l)); });
    const gone = (why) => {
      if (!this.alive) return;
      this.alive = false;
      this.pending.forEach((p) => { clearTimeout(p.timer); p.reject(new Error('The Python model worker stopped' + (why ? ': ' + why : ''))); });
      this.pending.clear();
    };
    this.proc.on('exit', (code) => gone(code ? 'exit code ' + code : ''));
    this.proc.on('error', (e) => gone(e.message));
  }
  call(op, payload, timeoutMs) {
    if (!this.alive) return Promise.reject(new Error('The Python model worker is not running'));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(Object.assign(new Error('The model did not answer within ' + Math.round(timeoutMs / 1000) + ' s'), { status: 504 })); this.kill(); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(JSON.stringify(Object.assign({ id, op }, payload)) + '\n');
    });
  }
  kill() { if (this.alive) { this.alive = false; try { this.proc.kill(); } catch (e) { /* gone */ } } }
}

// Predictions and short requests: the shared worker, started on first use and again after it stopped.
async function call(op, payload) {
  if (!state.worker || !state.worker.alive) state.worker = new Worker(await interpreter());
  return state.worker.call(op, payload || {}, (config.get().models || {}).predictTimeoutMs || 30000);
}

// Training: a process of its own, ended afterwards.
async function train(payload) {
  const w = new Worker(await interpreter());
  try { return await w.call('train', payload, ((config.get().models || {}).trainTimeoutMin || 30) * 60000); }
  finally { w.kill(); }
}

async function status() {
  const s = await find(true);
  const out = { found: !!s.exe, executable: s.exe, version: s.version, bundled: s.exe === BUNDLED, pluginDir: pluginDir(), plugins: [], algorithms: [] };
  if (!s.exe) out.error = notFoundText(s);
  if (s.exe) {
    try { const h = await call('hello'); out.plugins = h.plugins; out.algorithms = h.algorithms; } catch (e) { out.error = e.message; }
  }
  return out;
}

function stop() { if (state.worker) { state.worker.kill(); state.worker = null; } }

// A new Python path in Settings is used from the next request on.
config.onChange((next, before) => {
  if ((next.models || {}).python !== ((before && before.models) || {}).python) { state.checkedAt = 0; state.exe = null; stop(); }
});
// After plugins change, the next call starts a fresh worker (a loaded plugin module is not reloaded otherwise).
function restart() { stop(); }

module.exports = { call, train, status, stop, restart, pluginDir, find };
