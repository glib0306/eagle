'use strict';
// The IDE's built-in engine (database, executions, devices, the applications it serves): started with the IDE, restarted
// and stopped cleanly by it. The engine runs in its own Node.js 12 process with its own MySQL 5.6, detached so that a
// closed or crashed window never interrupts running work; the IDE stops it when it exits, and an IDE started again
// takes it over through the engine's control channel (a named pipe per engine folder, src/core/control.js).
const path = require('path');
const fs = require('fs');
const net = require('net');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isServerRoot(dir) {
  return !!dir && fs.existsSync(path.join(dir, 'bin', 'eagle-engine.js')) && fs.existsSync(path.join(dir, 'src', 'core', 'control.js'));
}

// Same pipe name as Eagle Engine's own control client (src/core/control.js pipeName).
function pipeName(root) {
  const id = crypto.createHash('sha1').update(path.resolve(root).toLowerCase()).digest('hex').slice(0, 16);
  return process.platform === 'win32' ? '\\\\.\\pipe\\eagle-engine-' + id : path.join(require('os').tmpdir(), 'eagle-engine-' + id + '.sock');
}

// One command on the control channel: the supervisor's reply, or null when no Eagle Engine runs from that folder.
function control(root, cmd, timeoutMs) {
  return new Promise((resolve) => {
    let buf = ''; let done = false;
    const sock = net.connect(pipeName(root));
    const finish = (v) => { if (!done) { done = true; clearTimeout(timer); sock.destroy(); resolve(v); } };
    const timer = setTimeout(() => finish(null), timeoutMs || 3000);
    sock.on('connect', () => sock.write(JSON.stringify({ cmd }) + '\n'));
    sock.on('data', (d) => { buf += d; const i = buf.indexOf('\n'); if (i >= 0) { try { finish(JSON.parse(buf.slice(0, i))); } catch (e) { finish(null); } } });
    sock.on('error', () => finish(null));
    sock.on('close', () => finish(null));
  });
}

function httpOk(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 2000 }, (res) => { res.resume(); resolve(res.statusCode === 200); });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

// An engine folder that has run before has its database and secrets (data/, config/secrets.json): the one with the
// applications and their data. A fresh copy (the engine of a newly installed IDE) has neither yet.
function isSetUp(root) { return fs.existsSync(path.join(root, 'data')) || fs.existsSync(path.join(root, 'config', 'secrets.json')); }

// The IDE's own engine: resources/server of the installed IDE. When the IDE runs from source (sourceRoot = eagle_IIMS)
// it is the installed IDE's engine or the development copy (IDE/server): the one running now, else the one with data.
// Nothing else on the computer is searched: the engine belongs to this IDE.
async function engineRoot(o) {
  if (o.resourcesPath) { const r = path.resolve(o.resourcesPath, 'server'); return isServerRoot(r) ? r : null; }
  if (!o.sourceRoot) return null;
  const list = [path.join(o.sourceRoot, 'IDE', 'dist', 'EagleIDE-win32-x64', 'resources', 'server'), path.join(o.sourceRoot, 'IDE', 'server')].map((p) => path.resolve(p)).filter(isServerRoot);
  for (const r of list) if (await control(r, 'status', 800)) return r;
  return list.filter(isSetUp)[0] || list[list.length - 1] || null;
}

function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } }

class LocalServer {
  constructor(root) {
    this.root = root;
    // A packaged Eagle Engine brings its Node.js 12 (runtime/node.exe); the source tree uses the system Node.js 12.
    const own = path.join(root, 'runtime', 'node.exe');
    this.node = fs.existsSync(own) ? own : (process.env.EAGLE_NODE || 'node');
    this.starting = null;
  }
  config() { return readJson(path.join(this.root, 'config', 'server.json')) || {}; }
  ports() {
    const g = this.config().general || {};
    return { console: g.consolePort || 46100, api: g.apiPort || 46101, ws: g.wsPort || 46102 };
  }
  version() { const p = readJson(path.join(this.root, 'package.json')); return p ? p.version : null; }
  brand() { const p = readJson(path.join(this.root, 'provision', 'provision.json')); return p && p.format === 'eagle-provision' ? p.name : null; }

  async status() {
    const st = await control(this.root, 'status', 1500);
    const ports = Object.assign(this.ports(), st && st.ports ? st.ports : {});
    return {
      root: this.root, installed: true, version: this.version(), brand: this.brand(), node: this.node,
      running: !!st, state: st ? st.state : this.starting ? 'starting' : 'stopped', pid: st ? st.pid : null, serverPid: st ? st.serverPid : null,
      startedAt: st ? st.startedAt : null, ports
    };
  }

  // Last lines of today's log (Eagle Engine writes JSON lines; times are UTC).
  logTail(n) {
    try {
      const c = this.config();
      const file = path.join(path.resolve(this.root, (c.paths && c.paths.logs) || 'logs'), 'eagle-engine-' + new Date().toISOString().slice(0, 10) + '.log');
      const st = fs.statSync(file); const len = Math.min(st.size, 32768);
      const fd = fs.openSync(file, 'r'); const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, st.size - len); fs.closeSync(fd);
      return buf.toString('utf8').split(/\r?\n/).filter(Boolean).slice(-(n || 40)).map((l) => {
        try { const r = JSON.parse(l); return { ts: r.ts, level: r.level, module: r.module, message: r.message }; } catch (e) { return null; }
      }).filter(Boolean);
    } catch (e) { return []; }
  }

  // Starts Eagle Engine if it is not running and waits until its API answers (at most 3 minutes).
  start(onProgress) {
    if (this.starting) return this.starting;
    const say = onProgress || (() => undefined);
    this.starting = (async () => {
      let st = await control(this.root, 'status', 1500);
      let child = null; let exited = null;
      if (!st) {
        say('Starting Eagle Engine and its MySQL 5.6 database…');
        // Detached: Eagle Engine keeps running when the IDE closes; a later IDE attaches through the control channel.
        child = spawn(this.node, [path.join(this.root, 'bin', 'eagle-engine.js')], { cwd: this.root, windowsHide: true, detached: true, stdio: 'ignore' });
        child.on('error', (e) => { exited = 'Cannot start Eagle Engine: ' + e.message; });
        child.on('exit', (code) => { exited = 'Eagle Engine stopped during startup (' + code + ')'; });
        child.unref();
      }
      const until = Date.now() + 180000;
      while (Date.now() < until) {
        st = await control(this.root, 'status', 1500);
        if (st && st.state === 'running') {
          const api = (st.ports && st.ports.api) || this.ports().api;
          if (await httpOk('http://127.0.0.1:' + api + '/api/health')) { say('Eagle Engine is running'); return this.status(); }
        }
        if (st) say(st.state === 'starting' ? 'Starting Eagle Engine services…' : 'Eagle Engine is ' + st.state + '…');
        if (!st && exited) {
          const tail = this.logTail(12);
          const fatal = tail.filter((l) => l.level === 'fatal' || l.level === 'error').pop();
          throw new Error((fatal ? fatal.message : exited) + (tail.length ? '\n\n' + tail.map((l) => l.ts.slice(11, 19) + ' ' + l.level.toUpperCase() + ' [' + l.module + '] ' + l.message).join('\n') : ''));
        }
        await sleep(700);
      }
      throw new Error('Eagle Engine did not become ready within 3 minutes.');
    })();
    const p = this.starting;
    p.then(() => { this.starting = null; }, () => { this.starting = null; });
    return p;
  }

  // Stops Eagle Engine and its MySQL cleanly (running executions are saved for recovery), like "EagleIDE.exe --stop".
  async stop() {
    if (!(await control(this.root, 'stop', 3000))) return this.status();
    const until = Date.now() + 120000;
    while (Date.now() < until) { await sleep(500); if (!(await control(this.root, 'status', 1000))) break; }
    return this.status();
  }

  async restart() {
    const r = await control(this.root, 'restart', 3000);
    if (!r) return this.start();
    await sleep(1500);
    const until = Date.now() + 180000;
    while (Date.now() < until) {
      const st = await control(this.root, 'status', 1500);
      if (st && st.state === 'running' && await httpOk('http://127.0.0.1:' + ((st.ports && st.ports.api) || this.ports().api) + '/api/health')) break;
      await sleep(700);
    }
    return this.status();
  }
}

module.exports = { LocalServer, engineRoot, isServerRoot, isSetUp, control, pipeName };
