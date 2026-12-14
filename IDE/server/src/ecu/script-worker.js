'use strict';
// Business Script worker process. Started by script-runner.js with:
//   --max-old-space-size (memory limit), --disallow-code-generation-from-strings,
//   an empty environment and a temp working directory.
// The script runs inside a separate V8 context that has no require, process, timers or host objects.
// The only link to this process is `bridge`, captured in a closure the script cannot reach.
const vm = require('vm');

const PRELUDE = `(function (bridge, inputJson, userJson, grantsJson) {
  'use strict';
  var pending = Object.create(null);
  function call(op, a, b) {
    try { return bridge(op, a, b); } catch (e) { throw new Error(String(e && e.message || e)); }
  }
  function fmt(v) {
    if (typeof v === 'string') return v;
    try { return JSON.stringify(v); } catch (e) { return String(v); }
  }
  function args(a) { return Array.prototype.map.call(a, fmt).join(' '); }
  function wait(op, a, b) {
    return new Promise(function (resolve, reject) {
      var id = call(op, a, b);
      pending[id] = { resolve: resolve, reject: reject };
    });
  }
  globalThis.__settle = function (id, ok, json) {
    var p = pending[id]; if (!p) return; delete pending[id];
    if (ok) p.resolve(json === undefined || json === null ? undefined : JSON.parse(json)); else p.reject(new Error(json));
  };
  function deepFreeze(o) { if (o && typeof o === 'object') { Object.keys(o).forEach(function (k) { deepFreeze(o[k]); }); Object.freeze(o); } return o; }
  // The user this script runs for (the person who started the execution, the assignee of a task,
  // or the owner of a trigger). Read-only; the server decides it, the caller cannot.
  var user = deepFreeze(userJson ? JSON.parse(userJson) : null);
  var grants = grantsJson ? JSON.parse(grantsJson) : [];
  function data(op, a) { return wait('data', op, JSON.stringify(a)); }
  var dataApi = Object.freeze({
    query: function (spec) { return data('query', spec || {}); },
    rows: function (table, filters, opts) { return data('query', Object.assign({}, opts || {}, { table: table, filters: filters || [] })).then(function (r) { return r.items; }); },
    insert: function (table, values) { return data('insert', { table: table, values: values }); },
    update: function (table, key, values) { return data('update', { table: table, key: key, values: values }); },
    'delete': function (table, key) { return data('delete', { table: table, key: key }); },
    batch: function (ops) { return data('batch', { ops: ops }); },
    transition: function (table, key, name, note) { return data('transition', { table: table, key: key, transition: name, note: note }); },
    sequence: function (name, opts) { return data('sequence', Object.assign({}, opts || {}, { name: name })); }
  });
  var eagle = Object.freeze({
    user: user,
    can: function (perm) {
      if (user && (user.permissions.indexOf('*') >= 0 || user.permissions.indexOf(String(perm)) >= 0)) return true;
      return grants.some(function (g) { return g.perm === perm && !g.tables; });
    },
    data: dataApi,
    log: function () { call('log', 'info', args(arguments)); },
    warn: function () { call('log', 'warn', args(arguments)); },
    error: function () { call('log', 'error', args(arguments)); },
    progress: function (pct) { call('progress', Number(pct)); },
    sleep: function (ms) { return wait('sleep', Number(ms)); },
    call: function (activityCode, input) { return wait('call', String(activityCode), JSON.stringify(input === undefined ? {} : input)); },
    publish: function (eventCode, payload) { return wait('publish', String(eventCode), JSON.stringify(payload === undefined ? {} : payload)); },
    config: function (domain, section) { return wait('config', String(domain), section === undefined ? '' : String(section)); }
  });
  var console = Object.freeze({ log: eagle.log, info: eagle.log, warn: eagle.warn, error: eagle.error });
  var input = inputJson === undefined ? {} : JSON.parse(inputJson);
  return { eagle: eagle, console: console, input: input };
})`;

let started = false;

function run(msg) {
  if (started) return; started = true;
  let seq = 0;
  const context = vm.createContext({}, { name: 'business-script', codeGeneration: { strings: false, wasm: false } });
  let settle = null;

  const bridge = (op, a, b) => {
    switch (op) {
      case 'log': process.send({ type: 'log', level: String(a), message: String(b).slice(0, 4000) }); return undefined;
      case 'progress': process.send({ type: 'progress', value: Number(a) }); return undefined;
      case 'sleep': {
        const id = ++seq; const ms = Math.max(0, Math.min(Number(a) || 0, 3600000));
        setTimeout(() => settle(id, true, null), ms);
        return id;
      }
      case 'call': case 'publish': case 'config': case 'data': {
        const id = ++seq;
        process.send({ type: op, id, code: String(a), input: String(b) });
        return id;
      }
      case 'done':
        process.send({ type: 'result', ok: !!a, value: b === undefined ? null : String(b) });
        return undefined;
      default: throw new Error('Unknown operation');
    }
  };

  try {
    const env = new vm.Script(PRELUDE, { filename: 'eagle-prelude.js' }).runInContext(context)(bridge, JSON.stringify(msg.input === undefined ? {} : msg.input),
      msg.user ? JSON.stringify(msg.user) : '', JSON.stringify(msg.grants || []));
    settle = (id, ok, json) => context.__settle(id, ok, json);
    process.on('message', (m) => { if (m && m.type === 'settle') settle(m.id, m.ok, m.value); });
    const wrapped = '(async function (input, eagle, console) {\n' + msg.source + '\n})';
    const fn = new vm.Script(wrapped, { filename: (msg.name || 'script') + '.js', lineOffset: -1 }).runInContext(context, { timeout: msg.timeoutMs, breakOnSigint: false });
    const runner = new vm.Script(`(function (fn, env, done) {
      Promise.resolve().then(function () { return fn(env.input, env.eagle, env.console); }).then(
        function (v) { var j; try { j = v === undefined ? null : JSON.stringify(v); } catch (e) { done(false, 'Script result is not serializable: ' + e.message); return; } done(true, j); },
        function (e) { done(false, (e && e.stack) ? String(e.stack) : String(e)); });
    })`, { filename: 'eagle-runner.js' }).runInContext(context);
    runner(fn, env, (ok, value) => bridge('done', ok, value));
  } catch (e) {
    process.send({ type: 'result', ok: false, value: String((e && e.stack) || e) });
  }
}

process.on('message', (m) => { if (m && m.type === 'run') run(m); });
process.on('disconnect', () => process.exit(0));
process.send({ type: 'ready' });
