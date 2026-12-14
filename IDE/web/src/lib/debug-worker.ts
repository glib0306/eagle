// Runs one instrumented Business Script for the debugger, in a Web Worker: no access to the page, the
// IDE bridge or Node.js. eagle.call / eagle.publish are forwarded to the page, which sends them to
// Eagle Engine under the signed-in user's own permissions (exactly what the script could do on the server).
const ctx: any = self;

let mode: 'run' | 'step' = 'run';
let bps = new Set<number>();
let stopped = false;
let resume: (() => void) | null = null;
let steps = 0;
let seq = 0;
let lastLine = 0;
const pending = new Map<number, { ok(v: any): void; fail(e: Error): void }>();
const MAX_STEPS = 500000;

function preview(v: any, depth: number): any {
  if (v === undefined) return { __undef: true };
  if (v === null || typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') return typeof v === 'string' && v.length > 2000 ? v.slice(0, 2000) + '…' : v;
  if (typeof v === 'function') return { __fn: v.name || 'anonymous' };
  if (typeof v === 'bigint') return String(v) + 'n';
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Error) return { __error: v.message };
  if (depth > 3) return Array.isArray(v) ? '[Array(' + v.length + ')]' : '[Object]';
  if (Array.isArray(v)) return v.slice(0, 100).map((x) => preview(x, depth + 1));
  const o: any = {};
  Object.keys(v).slice(0, 100).forEach((k) => { o[k] = preview(v[k], depth + 1); });
  return o;
}

ctx.__v = (f: () => any) => {
  try { return preview(f(), 0); } catch (e) { return { __unavailable: true }; }
};

ctx.__dbg = async (line: number, vars: () => any) => {
  if (stopped) throw new Error('__DEBUG_STOPPED__');
  lastLine = line;
  if (++steps > MAX_STEPS) throw new Error('Stopped after ' + MAX_STEPS + ' steps (endless loop?)');
  if (mode === 'step' || bps.has(line)) {
    ctx.postMessage({ type: 'paused', line, vars: vars(), steps });
    await new Promise<void>((r) => { resume = r; });
    if (stopped) throw new Error('__DEBUG_STOPPED__');
  } else if (steps % 2000 === 0) {
    await new Promise((r) => setTimeout(r, 0)); // lets Stop and breakpoint changes arrive during long loops
  }
};

function text(args: any[]) { return args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '); }
function log(level: string, args: any[]) { ctx.postMessage({ type: 'log', level, text: text(args), line: lastLine }); }
function remote(kind: 'call' | 'publish', target: string, payload: any): Promise<any> {
  const id = ++seq;
  return new Promise((ok, fail) => { pending.set(id, { ok, fail }); ctx.postMessage({ type: kind, id, target, payload, line: lastLine }); });
}

const eagle = {
  log: (...a: any[]) => log('info', a),
  warn: (...a: any[]) => log('warn', a),
  error: (...a: any[]) => log('error', a),
  progress: (n: number) => ctx.postMessage({ type: 'progress', value: n }),
  sleep: (ms: number) => new Promise((r) => setTimeout(r, Math.max(0, Math.min(Number(ms) || 0, 600000)))),
  call: (code: string, input?: any) => remote('call', code, input || {}),
  publish: (code: string, payload?: any) => remote('publish', code, payload || {})
};
const consoleProxy = { log: (...a: any[]) => log('info', a), info: (...a: any[]) => log('info', a), warn: (...a: any[]) => log('warn', a), error: (...a: any[]) => log('error', a), debug: (...a: any[]) => log('info', a) };

ctx.onmessage = async (e: MessageEvent) => {
  const m = e.data;
  if (m.type === 'start') {
    bps = new Set(m.breakpoints || []);
    mode = m.stepFirst ? 'step' : 'run';
    const url = URL.createObjectURL(new Blob([m.code], { type: 'text/javascript' }));
    try { ctx.importScripts(url); } catch (x: any) { ctx.postMessage({ type: 'error', message: 'Cannot load script: ' + x.message, line: 0 }); return; } finally { URL.revokeObjectURL(url); }
    const started = Date.now();
    try {
      const result = await ctx.__main(m.input || {}, eagle, consoleProxy);
      ctx.postMessage({ type: 'done', result: preview(result, 0), raw: (() => { try { return JSON.parse(JSON.stringify(result === undefined ? null : result)); } catch (x) { return null; } })(), ms: Date.now() - started, steps });
    } catch (x: any) {
      if (x && x.message === '__DEBUG_STOPPED__') ctx.postMessage({ type: 'stopped', line: lastLine });
      else ctx.postMessage({ type: 'error', message: (x && x.message) || String(x), line: lastLine, ms: Date.now() - started });
    }
  } else if (m.type === 'continue' || m.type === 'step') {
    mode = m.type === 'step' ? 'step' : 'run';
    const r = resume; resume = null; if (r) r();
  } else if (m.type === 'stop') {
    stopped = true;
    const r = resume; resume = null; if (r) r();
    pending.forEach((p) => p.fail(new Error('__DEBUG_STOPPED__'))); pending.clear();
  } else if (m.type === 'breakpoints') {
    bps = new Set(m.lines || []);
  } else if (m.type === 'reply') {
    const p = pending.get(m.id); pending.delete(m.id);
    if (p) { if (m.ok) p.ok(m.value); else p.fail(new Error(m.error)); }
  }
};
export {};
