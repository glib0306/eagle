'use strict';
// Structured logger: console + daily JSON-lines file + pluggable sinks (BizDB, WebSocket).
const fs = require('fs');
const path = require('path');

const LEVELS = { trace: 10, debug: 20, info: 30, warn: 40, error: 50, fatal: 60 };
const NAMES = Object.keys(LEVELS);

const state = {
  level: LEVELS.info,
  dir: null,
  stream: null,
  streamDay: null,
  sinks: [],
  pending: [] // records kept until a DB sink is attached (bounded)
};

function day(d) { return d.toISOString().slice(0, 10); }

function fileStream(now) {
  if (!state.dir) return null;
  const d = day(now);
  if (state.stream && state.streamDay === d) return state.stream;
  if (state.stream) state.stream.end();
  state.streamDay = d;
  state.stream = fs.createWriteStream(path.join(state.dir, 'eagle-engine-' + d + '.log'), { flags: 'a' });
  state.stream.on('error', () => { state.stream = null; });
  return state.stream;
}

function errText(e) {
  if (!e) return undefined;
  if (e instanceof Error) return e.stack || e.message;
  return String(e);
}

function write(level, module, message, meta) {
  const lv = LEVELS[level];
  if (lv < state.level) return;
  const now = new Date();
  const rec = { ts: now.toISOString(), level, module, message: String(message) };
  if (meta !== undefined) {
    if (meta instanceof Error) rec.error = errText(meta);
    else if (meta && meta.err) { rec.error = errText(meta.err); const m = Object.assign({}, meta); delete m.err; if (Object.keys(m).length) rec.meta = m; }
    else rec.meta = meta;
  }
  const line = rec.ts.replace('T', ' ').slice(0, 19) + ' ' + level.toUpperCase().padEnd(5) + ' [' + module + '] ' + rec.message + (rec.error ? '\n' + rec.error : '');
  if (lv >= LEVELS.error) process.stderr.write(line + '\n'); else process.stdout.write(line + '\n');
  const s = fileStream(now);
  if (s) s.write(JSON.stringify(rec) + '\n');
  if (state.sinks.length) state.sinks.forEach((fn) => { try { fn(rec); } catch (e) { /* sink failure must not recurse */ } });
  else if (state.pending.length < 1000) state.pending.push(rec);
}

function child(module) {
  const l = {};
  NAMES.forEach((n) => { l[n] = (msg, meta) => write(n, module, msg, meta); });
  return l;
}

function setLevel(name) { if (LEVELS[name]) state.level = LEVELS[name]; }
function setDir(dir) { fs.mkdirSync(dir, { recursive: true }); state.dir = dir; }
function addSink(fn) {
  state.sinks.push(fn);
  const p = state.pending; state.pending = [];
  p.forEach((r) => { try { fn(r); } catch (e) { /* ignore */ } });
}
function close() { if (state.stream) state.stream.end(); state.stream = null; }

module.exports = { child, setLevel, setDir, addSink, close, LEVELS };
