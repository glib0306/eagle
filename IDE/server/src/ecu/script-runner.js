'use strict';
// Runs Business Scripts in isolated worker processes with timeout, memory limit and cancellation.
const path = require('path');
const os = require('os');
const vm = require('vm');
const { fork } = require('child_process');
const config = require('../core/config');
const domainConfig = require('../admin/domain-config');

const WORKER = path.join(__dirname, 'script-worker.js');

function validate(source) {
  if (typeof source !== 'string' || !source.trim()) return { ok: false, error: 'Script source is empty' };
  if (source.length > 512 * 1024) return { ok: false, error: 'Script source is larger than 512 KB' };
  try {
    // Compiling (not running) checks syntax exactly as the worker will wrap it.
    new vm.Script('(async function (input, eagle, console) {\n' + source + '\n})', { filename: 'script.js', lineOffset: -1 });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message, stack: String(e.stack || '').split('\n').slice(0, 3).join('\n') };
  }
}

// What a script may know about the user it runs for (eagle.user): no session, password or e-mail data.
function userInfo(ctx) {
  const u = ctx && ctx.user;
  if (!u) return null;
  return {
    id: u.id, username: u.username, displayName: u.displayName || u.username,
    roles: (u.roles || []).map((r) => r.code), permissions: u.isSystemAdmin ? ['*'] : (u.permissions || []).slice()
  };
}

// ctx: { log(level,msg), progress(n), call(code,input) -> Promise, publish(code,payload) -> Promise, data(method,args) -> Promise,
//        onCancel(fn), user, grants }
function run(opts, ctx) {
  const exec = config.get().execution;
  const timeoutMs = opts.timeoutMs || exec.defaultTimeoutMs;
  return new Promise((resolve, reject) => {
    let finished = false;
    const child = fork(WORKER, [], {
      cwd: os.tmpdir(),
      env: { SystemRoot: process.env.SystemRoot || 'C:\\Windows' },
      execArgv: ['--max-old-space-size=' + exec.scriptMemoryMb, '--disallow-code-generation-from-strings'],
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      windowsHide: true
    });
    let stderr = '';
    child.stderr.on('data', (d) => { if (stderr.length < 8000) stderr += d.toString(); });

    const done = (err, value) => {
      if (finished) return; finished = true;
      clearTimeout(timer);
      try { child.kill(); } catch (e) { /* already gone */ }
      if (err) reject(err); else resolve(value);
    };
    const timer = setTimeout(() => {
      const e = new Error('Script timed out after ' + timeoutMs + ' ms'); e.code = 'TIMEOUT'; done(e);
    }, timeoutMs);
    if (ctx.onCancel) ctx.onCancel(() => { const e = new Error('Cancelled'); e.code = 'CANCELLED'; done(e); });

    const settle = (id, p) => {
      p.then(
        (v) => { if (!finished && child.connected) child.send({ type: 'settle', id, ok: true, value: v === undefined ? null : JSON.stringify(v) }); },
        (e) => { if (!finished && child.connected) child.send({ type: 'settle', id, ok: false, value: e.message }); });
    };

    child.on('message', (m) => {
      if (!m || finished) return;
      switch (m.type) {
        case 'ready': child.send({ type: 'run', source: opts.source, input: opts.input, name: opts.name, timeoutMs, user: userInfo(ctx), grants: ctx.grants || [] }); break;
        case 'log': ctx.log(['info', 'warn', 'error'].indexOf(m.level) >= 0 ? m.level : 'info', m.message); break;
        case 'progress': if (Number.isFinite(m.value)) ctx.progress(m.value); break;
        case 'call': settle(m.id, Promise.resolve().then(() => ctx.call(m.code, JSON.parse(m.input)))); break;
        case 'publish': settle(m.id, Promise.resolve().then(() => ctx.publish(m.code, JSON.parse(m.input)))); break;
        case 'config': settle(m.id, Promise.resolve().then(() => domainConfig.read(m.code, m.input))); break; // ERP / MES settings, read-only
        case 'data': settle(m.id, Promise.resolve().then(() => {
          if (!ctx.data) throw new Error('Business data is not available here');
          return ctx.data(m.code, JSON.parse(m.input));
        })); break;
        case 'result':
          if (m.ok) done(null, m.value === null ? null : JSON.parse(m.value));
          else { const e = new Error(String(m.value).split('\n')[0]); e.stack = m.value; e.code = 'SCRIPT_ERROR'; done(e); }
          break;
        default: break;
      }
    });
    child.on('exit', (code, signal) => {
      if (finished) return;
      const oom = /heap out of memory|Allocation failed/i.test(stderr);
      const e = new Error(oom ? 'Script exceeded the memory limit of ' + exec.scriptMemoryMb + ' MB' : 'Script worker exited unexpectedly (' + (signal || code) + ')');
      e.code = oom ? 'MEMORY_LIMIT' : 'WORKER_EXIT';
      done(e);
    });
    child.on('error', (e) => done(e));
  });
}

module.exports = { run, validate };
