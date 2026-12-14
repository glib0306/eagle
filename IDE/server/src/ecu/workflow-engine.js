'use strict';
// Workflow engine. Executes a workflow definition token by token, persisting state after every step
// so a workflow can be paused, resumed and recovered after a server restart.
//
// Definition: {
//   nodes: [{ id, type, name, ref, input: { key: expr }, output, duration, retries, onError, assign: { var: expr } }],
//   flows: [{ id, from, to, condition, isDefault }]
// }
// Node types: start, end, activity (ref = activity code), script (ref = script code),
//             exclusive (gateway: first true condition, else default flow), parallel (split / join),
//             timer (duration ms), event (ref = event code, input = payload mapping), assign,
//             task (a human task in the App Runtime's work list: kind activity|approval|manual, assignee "role:x" / "user:x",
//                   title, description, ref = activity code for kind activity, input mapping, priority,
//                   dueMinutes, output = variable for the result). The workflow pauses until the task is done.
const expr = require('./expression');

const NODE_TYPES = ['start', 'end', 'activity', 'script', 'exclusive', 'parallel', 'timer', 'event', 'assign', 'task'];
const TASK_KINDS = ['activity', 'approval', 'manual'];

function parseDefinition(def) {
  const d = typeof def === 'string' ? JSON.parse(def) : def;
  if (!d || !Array.isArray(d.nodes) || !Array.isArray(d.flows)) throw new Error('Workflow definition needs nodes and flows');
  return d;
}

function validate(def) {
  const errors = [];
  let d;
  try { d = parseDefinition(def); } catch (e) { return [e.message]; }
  const ids = new Set();
  d.nodes.forEach((n, i) => {
    if (!n || typeof n.id !== 'string' || !n.id) { errors.push('Node #' + (i + 1) + ' has no id'); return; }
    if (ids.has(n.id)) errors.push('Duplicate node id ' + n.id);
    ids.add(n.id);
    if (NODE_TYPES.indexOf(n.type) < 0) errors.push('Node ' + n.id + ' has unknown type ' + n.type);
    if ((n.type === 'activity' || n.type === 'script' || n.type === 'event') && !n.ref) errors.push('Node ' + n.id + ' needs a reference (ref)');
    if (n.type === 'task') {
      if (TASK_KINDS.indexOf(n.kind || 'approval') < 0) errors.push('Task ' + n.id + ' has unknown kind ' + n.kind);
      if (!n.assignee) errors.push('Task ' + n.id + ' needs an assignee (role:code or user:name)');
      if ((n.kind || 'approval') === 'activity' && !n.ref) errors.push('Task ' + n.id + ' needs the activity to execute (ref)');
    }
    if (n.type === 'timer' && !(Number(n.duration) >= 0)) errors.push('Timer ' + n.id + ' needs a duration in ms');
    Object.keys(n.input || {}).forEach((k) => { const e = expr.validate(String(n.input[k])); if (e) errors.push('Node ' + n.id + ' input ' + k + ': ' + e); });
    Object.keys(n.assign || {}).forEach((k) => { const e = expr.validate(String(n.assign[k])); if (e) errors.push('Node ' + n.id + ' assign ' + k + ': ' + e); });
  });
  const starts = d.nodes.filter((n) => n.type === 'start');
  if (starts.length !== 1) errors.push('Workflow needs exactly one start event');
  if (!d.nodes.some((n) => n.type === 'end')) errors.push('Workflow needs at least one end event');
  d.flows.forEach((f, i) => {
    if (!ids.has(f.from)) errors.push('Flow #' + (i + 1) + ' starts at unknown node ' + f.from);
    if (!ids.has(f.to)) errors.push('Flow #' + (i + 1) + ' ends at unknown node ' + f.to);
    if (f.condition) { const e = expr.validate(String(f.condition)); if (e) errors.push('Flow ' + (f.id || '#' + (i + 1)) + ' condition: ' + e); }
  });
  d.nodes.forEach((n) => {
    const out = d.flows.filter((f) => f.from === n.id).length;
    if (n.type !== 'end' && out === 0) errors.push('Node ' + n.id + ' has no outgoing flow');
    if (n.type === 'exclusive' && out < 1) errors.push('Gateway ' + n.id + ' needs outgoing flows');
  });
  return errors;
}

function mapInput(mapping, scope) {
  if (!mapping || !Object.keys(mapping).length) return Object.assign({}, scope.vars);
  const out = {};
  Object.keys(mapping).forEach((k) => { out[k] = expr.evaluate(String(mapping[k]), scope); });
  return out;
}

function initialState(def, input) {
  const d = parseDefinition(def);
  const start = d.nodes.find((n) => n.type === 'start');
  return { vars: Object.assign({}, input || {}), tokens: [start.id], arrivals: {}, visited: [], steps: 0, history: [] };
}

// ctx: { log, progress, sleep, runActivity, runScript, publish, saveState, isCancelled, isPauseRequested,
//        createTask, taskResult }
async function run(def, state, ctx) {
  const d = parseDefinition(def);
  const nodes = new Map(d.nodes.map((n) => [n.id, n]));
  const outgoing = (id) => d.flows.filter((f) => f.from === id);
  const incomingCount = (id) => d.flows.filter((f) => f.to === id).length;
  const visited = new Set(state.visited);
  const total = d.nodes.length;
  if (!state.waiting) state.waiting = {};
  const waitingNow = new Set();
  const who = ctx.user ? { username: ctx.user.username, displayName: ctx.user.displayName || ctx.user.username, roles: (ctx.user.roles || []).map((r) => r.code) } : null;

  async function execNode(id) {
    const n = nodes.get(id);
    if (!n) throw new Error('Unknown node ' + id);
    const label = n.name || n.id;
    // Workflow variables are visible by name, and also as vars.* / input.*; currentUser is the user the workflow runs for.
    const scope = () => Object.assign({ currentUser: who }, state.vars, { vars: state.vars, input: state.vars });
    const next = () => outgoing(id).map((f) => f.to);
    switch (n.type) {
      case 'start': return next();
      case 'end': ctx.log('info', 'Reached end event ' + label, n.id); return [];
      case 'parallel': {
        const inc = incomingCount(id);
        if (inc > 1) {
          state.arrivals[id] = (state.arrivals[id] || 0) + 1;
          if (state.arrivals[id] < inc) return [];
          state.arrivals[id] = 0;
          ctx.log('info', 'Parallel join ' + label + ' complete', n.id);
        }
        return next();
      }
      case 'exclusive': {
        const flows = outgoing(id);
        const hit = flows.find((f) => f.condition && !f.isDefault && expr.evaluate(String(f.condition), scope()));
        const chosen = hit || flows.find((f) => f.isDefault) || flows.find((f) => !f.condition);
        if (!chosen) throw new Error('Gateway ' + label + ': no condition matched and no default flow');
        ctx.log('info', 'Gateway ' + label + ' -> ' + (nodes.get(chosen.to).name || chosen.to), n.id);
        return [chosen.to];
      }
      case 'timer': await ctx.sleep(Number(n.duration)); return next();
      case 'assign':
        Object.keys(n.assign || {}).forEach((k) => { state.vars[k] = expr.evaluate(String(n.assign[k]), scope()); });
        return next();
      case 'event':
        await ctx.publish(n.ref, mapInput(n.input, scope()));
        ctx.log('info', 'Published event ' + n.ref, n.id);
        return next();
      case 'activity':
      case 'script': {
        const retries = Math.max(0, Math.min(Number(n.retries) || 0, 10));
        let attempt = 0;
        for (;;) {
          try {
            const input = mapInput(n.input, scope());
            ctx.log('info', (n.type === 'activity' ? 'Activity ' : 'Script ') + n.ref + ' started' + (attempt ? ' (retry ' + attempt + ')' : ''), n.id);
            const result = n.type === 'activity' ? await ctx.runActivity(n.ref, input) : await ctx.runScript(n.ref, input);
            if (n.output) state.vars[n.output] = result;
            else if (result && typeof result === 'object' && !Array.isArray(result)) Object.assign(state.vars, result);
            ctx.log('info', (n.type === 'activity' ? 'Activity ' : 'Script ') + n.ref + ' completed', n.id);
            return next();
          } catch (e) {
            if (e.code === 'CANCELLED') throw e;
            if (attempt < retries) { attempt++; ctx.log('warn', label + ' failed: ' + e.message + '; retrying', n.id); continue; }
            if (n.onError === 'continue') { ctx.log('warn', label + ' failed and was skipped: ' + e.message, n.id); state.vars.lastError = e.message; return next(); }
            e.message = label + ': ' + e.message;
            throw e;
          }
        }
      }
      case 'task': {
        if (!ctx.createTask) throw new Error('Task ' + label + ': human tasks are not available here');
        const tid = state.waiting[id];
        if (tid) {
          const t = await ctx.taskResult(tid);
          if (!t || t.done) {
            delete state.waiting[id];
            const res = t ? { status: t.status, decision: t.decision, output: t.output, comment: t.comment, by: t.completedBy, taskNo: t.taskNo } : { status: 'missing' };
            if (n.output) state.vars[n.output] = res;
            else {
              state.vars.task = res;
              if (res.output && typeof res.output === 'object' && !Array.isArray(res.output)) Object.assign(state.vars, res.output);
            }
            ctx.log('info', 'Task ' + label + ' finished: ' + (res.decision || res.status), n.id);
            return next();
          }
          waitingNow.add(id);
          return [id];
        }
        const sc = scope();
        const tpl = (v) => (v === undefined || v === null ? v : String(v).replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, k) => { const x = k.split('.').reduce((o, p) => (o == null ? undefined : o[p]), sc); return x === undefined || x === null ? '' : String(x); }));
        const t = await ctx.createTask({
          kind: n.kind || 'approval', title: tpl(n.title || label), description: tpl(n.description), activityCode: n.ref || null,
          input: n.input && Object.keys(n.input).length ? mapInput(n.input, sc) : null, priority: n.priority, assignee: n.assignee,
          dueMinutes: n.dueMinutes, node: id,
        });
        state.waiting[id] = t.id;
        ctx.log('info', 'Task ' + t.taskNo + ' (' + (n.kind || 'approval') + ') assigned to ' + n.assignee + '; waiting', n.id);
        waitingNow.add(id);
        return [id];
      }
      default: throw new Error('Unsupported node type ' + n.type);
    }
  }

  while (state.tokens.length) {
    if (ctx.isCancelled()) { const e = new Error('Cancelled'); e.code = 'CANCELLED'; throw e; }
    if (ctx.isPauseRequested()) { await ctx.saveState(state); return { paused: true, state }; }
    if (state.steps++ > 10000) throw new Error('Workflow exceeded 10000 steps (possible loop)');
    const current = state.tokens;
    state.tokens = [];
    waitingNow.clear();
    const results = await Promise.all(current.map((id) => execNode(id).then((nx) => { if (!waitingNow.has(id)) { visited.add(id); state.history.push({ node: id, at: new Date().toISOString() }); } return nx; })));
    if (state.history.length > 200) state.history = state.history.slice(-200);
    state.tokens = [].concat.apply([], results);
    state.visited = Array.from(visited);
    ctx.progress(Math.min(99, Math.round((visited.size / total) * 100)));
    await ctx.saveState(state);
    // Every remaining token waits for a human task: release the worker; finishing the task resumes the run.
    if (state.tokens.length && state.tokens.every((t) => waitingNow.has(t))) { state.steps--; return { paused: true, waiting: true, state }; }
  }
  ctx.progress(100);
  const outVars = Array.isArray(d.output) && d.output.length ? d.output.reduce((o, k) => { o[k] = state.vars[k]; return o; }, {}) : state.vars;
  return { paused: false, output: outVars, state };
}

module.exports = { NODE_TYPES, validate, initialState, run, parseDefinition };
