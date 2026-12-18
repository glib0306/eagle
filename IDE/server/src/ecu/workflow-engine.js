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
//                   dueMinutes, output = variable for the result, escalateMinutes / escalateTo = SLA escalation).
//                   The workflow pauses until the task is done.
//             decision (ref = decision table code, input = context mapping, output = variable for the result; without
//                   output a single result's values become workflow variables).
//             notify (an inbox message: recipients ["user:x" / "role:y"], title, body; {{variable}} in all three).
//             loop (repeats the path of its body flow: mode "each" over the list expression items, the item in variable
//                   as (default item) and its number in <as>Index; mode "while" as long as the condition holds; at most max
//                   rounds (default 1000). The body path comes back to the loop; its default flow leaves the loop).
//             error (an error end event: the run fails with the message, {{variable}} in it).
//             http (method, url with {{variable}}, body mapping, output: { status, body }; only this computer or the allowed
//                   networks, by IP address).
//             ai (prompt and system text with {{variable}}, output = the answer of the local AI model).
//             data (op insert|update|delete|query, table, values mapping, key expression, filters [{ column, op, value
//                   expression }], limit, output; with the permissions of the user the workflow runs for).
//             wait (waits for a Business Event, e.g. device.alarm: event code, optional condition on event.* , timeout
//                   in seconds; output = the event payload; when it times out, lastError says so and the error flow or
//                   onError applies).
// Flows: { condition, isDefault, isError }. A step with onError "path" that fails takes its isError flow (lastError holds
// the message); onError "continue" goes on as if it had worked.
const expr = require('./expression');

const NODE_TYPES = ['start', 'end', 'activity', 'script', 'exclusive', 'parallel', 'timer', 'event', 'assign', 'task', 'decision', 'notify', 'loop', 'error', 'http', 'ai', 'data', 'wait'];
const HTTP_METHODS = ['GET', 'POST', 'PUT', 'DELETE'];
const DATA_OPS = ['insert', 'update', 'delete', 'query'];
const LOOP_MAX = 10000;
const RECIPIENT_RE = /^(user|role):\S+$/;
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
    if ((n.type === 'activity' || n.type === 'script' || n.type === 'event' || n.type === 'decision') && !n.ref) errors.push('Node ' + n.id + ' needs a reference (ref)');
    if (n.type === 'task') {
      if (TASK_KINDS.indexOf(n.kind || 'approval') < 0) errors.push('Task ' + n.id + ' has unknown kind ' + n.kind);
      if (!n.assignee) errors.push('Task ' + n.id + ' needs an assignee (role:code or user:name)');
      if ((n.kind || 'approval') === 'activity' && !n.ref) errors.push('Task ' + n.id + ' needs the activity to execute (ref)');
      if (n.escalateMinutes !== undefined && n.escalateMinutes !== null && !(Number(n.escalateMinutes) > 0)) errors.push('Task ' + n.id + ': escalate after a number of minutes above 0');
      if (n.escalateTo && !n.escalateMinutes) errors.push('Task ' + n.id + ': give the minutes after which it escalates');
      if (Number(n.escalateMinutes) > 0 && Number(n.dueMinutes) > 0 && Number(n.escalateMinutes) >= Number(n.dueMinutes)) errors.push('Task ' + n.id + ' must escalate before it is due');
      if (n.escalateTo && !/^(role|user):\S+$/.test(String(n.escalateTo))) errors.push('Task ' + n.id + ': escalate to role:<code> or user:<name>');
    }
    if (n.type === 'timer' && !(Number(n.duration) >= 0)) errors.push('Timer ' + n.id + ' needs a duration in ms');
    if (n.type === 'notify') {
      const rec = Array.isArray(n.recipients) ? n.recipients : [];
      if (!rec.length) errors.push('Notification ' + n.id + ' needs recipients (user:<name> or role:<code>)');
      rec.forEach((r) => { if (!RECIPIENT_RE.test(String(r))) errors.push('Notification ' + n.id + ': recipient ' + r + ' must be user:<name> or role:<code>'); });
      if (!String(n.title || '').trim()) errors.push('Notification ' + n.id + ' needs a title');
    }
    if (n.type === 'loop') {
      const mode = n.mode || 'each';
      if (mode !== 'each' && mode !== 'while') errors.push('Loop ' + n.id + ': mode must be each or while');
      const src = mode === 'each' ? n.items : n.condition;
      if (!src) errors.push('Loop ' + n.id + (mode === 'each' ? ' needs the list to go through (items)' : ' needs the condition to repeat while'));
      else { const e = expr.validate(String(src)); if (e) errors.push('Loop ' + n.id + ': ' + e); }
      if (n.as !== undefined && n.as !== '' && !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(String(n.as))) errors.push('Loop ' + n.id + ': the item variable must be a name');
      if (n.max !== undefined && n.max !== '' && !(Number(n.max) >= 1 && Number(n.max) <= LOOP_MAX)) errors.push('Loop ' + n.id + ': at most 1 to ' + LOOP_MAX + ' rounds');
    }
    if (n.type === 'error' && !String(n.message || '').trim()) errors.push('Error end ' + n.id + ' needs a message');
    if (n.type === 'http') {
      if (HTTP_METHODS.indexOf(n.method || 'GET') < 0) errors.push('HTTP call ' + n.id + ': method must be ' + HTTP_METHODS.join(', '));
      if (!/^https?:\/\//.test(String(n.url || ''))) errors.push('HTTP call ' + n.id + ' needs the address (http:// or https://)');
    }
    if (n.type === 'ai' && !String(n.prompt || '').trim()) errors.push('AI task ' + n.id + ' needs the request to the model (prompt)');
    if (n.type === 'data') {
      if (DATA_OPS.indexOf(n.op || '') < 0) errors.push('Data step ' + n.id + ': operation must be ' + DATA_OPS.join(', '));
      if (!/^[a-z][a-z0-9_]{0,59}$/.test(String(n.table || ''))) errors.push('Data step ' + n.id + ' needs a table');
      if ((n.op === 'update' || n.op === 'delete') && !n.key) errors.push('Data step ' + n.id + ' needs the key of the row (an expression)');
      if (n.key) { const e = expr.validate(String(n.key)); if (e) errors.push('Data step ' + n.id + ' key: ' + e); }
      (Array.isArray(n.filters) ? n.filters : []).forEach((f) => { if (!f || !f.column) errors.push('Data step ' + n.id + ': a filter needs a column'); else { const e = expr.validate(String(f.value === undefined ? 'null' : f.value)); if (e) errors.push('Data step ' + n.id + ' filter ' + f.column + ': ' + e); } });
      Object.keys(n.values || {}).forEach((k) => { const e = expr.validate(String(n.values[k])); if (e) errors.push('Data step ' + n.id + ' value ' + k + ': ' + e); });
    }
    if (n.type === 'wait') {
      if (!/^[A-Za-z][A-Za-z0-9_.-]{0,99}$/.test(String(n.event || ''))) errors.push('Wait ' + n.id + ' needs the event code it waits for');
      if (n.condition) { const e = expr.validate(String(n.condition)); if (e) errors.push('Wait ' + n.id + ' condition: ' + e); }
      if (!(Number(n.timeoutSec) >= 1 && Number(n.timeoutSec) <= 86400)) errors.push('Wait ' + n.id + ': timeout of 1 to 86400 seconds');
    }
    if (n.onError && ['fail', 'continue', 'path'].indexOf(n.onError) < 0) errors.push('Node ' + n.id + ': on error must be fail, continue or path');
    Object.keys(n.input || {}).forEach((k) => { const e = expr.validate(String(n.input[k])); if (e) errors.push('Node ' + n.id + ' input ' + k + ': ' + e); });
    Object.keys(n.assign || {}).forEach((k) => { const e = expr.validate(String(n.assign[k])); if (e) errors.push('Node ' + n.id + ' assign ' + k + ': ' + e); });
  });
  const starts = d.nodes.filter((n) => n.type === 'start');
  if (starts.length !== 1) errors.push('Workflow needs exactly one start event');
  if (!d.nodes.some((n) => n.type === 'end' || n.type === 'error')) errors.push('Workflow needs at least one end event');
  d.flows.forEach((f, i) => {
    if (!ids.has(f.from)) errors.push('Flow #' + (i + 1) + ' starts at unknown node ' + f.from);
    if (!ids.has(f.to)) errors.push('Flow #' + (i + 1) + ' ends at unknown node ' + f.to);
    if (f.condition) { const e = expr.validate(String(f.condition)); if (e) errors.push('Flow ' + (f.id || '#' + (i + 1)) + ' condition: ' + e); }
  });
  d.nodes.forEach((n) => {
    const out = d.flows.filter((f) => f.from === n.id).length;
    const flows = d.flows.filter((f) => f.from === n.id);
    if (n.type !== 'end' && n.type !== 'error' && out === 0) errors.push('Node ' + n.id + ' has no outgoing flow');
    if (n.type === 'error' && out > 0) errors.push('Error end ' + n.id + ' ends the run: it has no outgoing flow');
    if (n.type === 'exclusive' && out < 1) errors.push('Gateway ' + n.id + ' needs outgoing flows');
    if (n.type === 'loop' && (flows.filter((f) => f.isDefault).length !== 1 || flows.filter((f) => !f.isDefault && !f.isError).length !== 1)) errors.push('Loop ' + n.id + ' needs one body flow and one default flow that leaves the loop');
    if (n.onError === 'path' && flows.filter((f) => f.isError).length !== 1) errors.push('Node ' + n.id + ': on error "path" needs one error flow');
    if (n.onError !== 'path' && flows.some((f) => f.isError)) errors.push('Node ' + n.id + ' has an error flow: set on error to path');
  });
  return errors;
}

function mapInput(mapping, scope) {
  if (!mapping || !Object.keys(mapping).length) return Object.assign({}, scope.vars);
  const out = {};
  Object.keys(mapping).forEach((k) => { out[k] = expr.evaluate(String(mapping[k]), scope); });
  return out;
}

// Process versioning: a run keeps the definition (and version) it started with, so changing the workflow affects
// new runs only; runs that wait for a task or were paused resume on their own version.
function initialState(def, input, version) {
  const d = parseDefinition(def);
  const start = d.nodes.find((n) => n.type === 'start');
  return { vars: Object.assign({}, input || {}), tokens: [start.id], arrivals: {}, visited: [], steps: 0, history: [], version: version || null, definition: d };
}

// ctx: { log, progress, sleep, runActivity, runScript, publish, saveState, isCancelled, isPauseRequested,
//        createTask, taskResult }
async function run(def, state, ctx) {
  const d = parseDefinition(state.definition || def);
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
    const next = () => outgoing(id).filter((f) => !f.isError).map((f) => f.to);
    // A failed step: onError "path" takes the error flow, "continue" goes on; otherwise the run fails.
    const failed = (e) => {
      if (e.code === 'CANCELLED') throw e;
      state.vars.lastError = e.message;
      if (n.onError === 'path') { const ef = outgoing(id).find((f) => f.isError); if (ef) { ctx.log('warn', label + ' failed: ' + e.message + '; taking the error path', n.id); return [ef.to]; } }
      if (n.onError === 'continue') { ctx.log('warn', label + ' failed and was skipped: ' + e.message, n.id); return next(); }
      e.message = label + ': ' + e.message;
      throw e;
    };
    const tplOf = (sc) => (v) => (v === undefined || v === null ? v : String(v).replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, k) => { const x = k.split('.').reduce((o, p) => (o == null ? undefined : o[p]), sc); return x === undefined || x === null ? '' : typeof x === 'object' ? JSON.stringify(x) : String(x); }));
    switch (n.type) {
      case 'start': return next();
      case 'end': ctx.log('info', 'Reached end event ' + label, n.id); return [];
      case 'error': {
        const msg = tplOf(scope())(n.message) || label;
        ctx.log('error', 'Error end ' + label + ': ' + msg, n.id);
        throw Object.assign(new Error(msg), { code: 'WORKFLOW_ERROR', node: n.id });
      }
      case 'http': {
        try {
          if (!ctx.http) throw new Error('HTTP calls are not available here');
          const t = tplOf(scope());
          const body = n.body && Object.keys(n.body).length ? mapInput(n.body, scope()) : undefined;
          const out = await ctx.http({ method: n.method || 'GET', url: t(n.url), body, headers: n.headers || {} });
          ctx.log('info', 'HTTP ' + (n.method || 'GET') + ' ' + t(n.url) + ' answered ' + out.status, n.id);
          if (out.status >= 400 && !n.acceptErrors) throw new Error('HTTP ' + out.status + ' from ' + t(n.url));
          if (n.output) state.vars[n.output] = out; else state.vars.http = out;
          return next();
        } catch (e) { return failed(e); }
      }
      case 'ai': {
        try {
          if (!ctx.ai) throw new Error('the AI gateway is not available here');
          const t = tplOf(scope());
          const msgs = (n.system ? [{ role: 'system', content: t(n.system) }] : []).concat([{ role: 'user', content: t(n.prompt) }]);
          const out = await ctx.ai(msgs);
          state.vars[n.output || 'answer'] = out.text;
          ctx.log('info', 'AI task ' + label + ' answered (' + out.text.length + ' characters, ' + (out.model || 'local model') + ')', n.id);
          return next();
        } catch (e) { return failed(e); }
      }
      case 'data': {
        try {
          if (!ctx.data) throw new Error('data steps are not available here');
          const sc = scope();
          const values = n.values && Object.keys(n.values).length ? mapInput(n.values, sc) : undefined;
          const key = n.key ? expr.evaluate(String(n.key), sc) : undefined;
          let out;
          if (n.op === 'query') {
            const filters = (n.filters || []).map((f) => ({ column: f.column, op: f.op || 'eq', value: expr.evaluate(String(f.value === undefined ? 'null' : f.value), sc) }));
            out = (await ctx.data('query', { table: n.table, filters, limit: Math.min(Number(n.limit) || 100, 1000), orderBy: n.orderBy || undefined, desc: !!n.desc })).items;
          } else out = await ctx.data(n.op, { table: n.table, key, values });
          if (n.output) state.vars[n.output] = out;
          ctx.log('info', 'Data ' + n.op + ' ' + n.table + (n.op === 'query' ? ': ' + out.length + ' row(s)' : ''), n.id);
          return next();
        } catch (e) { return failed(e); }
      }
      case 'wait': {
        try {
          if (!ctx.waitEvent) throw new Error('waiting for events is not available here');
          const sc = scope();
          ctx.log('info', 'Waiting for ' + n.event + ' (at most ' + Number(n.timeoutSec) + ' s)', n.id);
          const evt = await ctx.waitEvent(n.event, n.condition ? (e) => !!expr.evaluate(String(n.condition), Object.assign({}, sc, { event: e.payload })) : null, Number(n.timeoutSec) * 1000);
          if (!evt) throw new Error('No ' + n.event + ' event within ' + Number(n.timeoutSec) + ' s');
          state.vars[n.output || 'event'] = evt.payload;
          ctx.log('info', 'Event ' + n.event + ' arrived', n.id);
          return next();
        } catch (e) { return failed(e); }
      }
      case 'notify': {
        try {
          if (!ctx.notify) throw new Error('notifications are not available here');
          const t = tplOf(scope());
          const sent = await ctx.notify((n.recipients || []).map((r) => t(r)), { title: t(n.title), body: t(n.body), data: { workflow: true, node: n.id } });
          ctx.log('info', 'Notification ' + label + ' sent to ' + sent + ' user(s)', n.id);
          if (n.output) state.vars[n.output] = sent;
          return next();
        } catch (e) { return failed(e); }
      }
      case 'loop': {
        if (!state.loops) state.loops = {};
        const sc = scope();
        let L = state.loops[id];
        const max = Math.min(Number(n.max) || 1000, LOOP_MAX);
        const flows = outgoing(id);
        const body = flows.find((f) => !f.isDefault && !f.isError);
        const done = flows.find((f) => f.isDefault);
        if (!L) {
          L = { i: 0 };
          if ((n.mode || 'each') === 'each') {
            const items = expr.evaluate(String(n.items), sc);
            if (!Array.isArray(items)) throw new Error('Loop ' + label + ': ' + n.items + ' is not a list');
            if (items.length > max) throw new Error('Loop ' + label + ': ' + items.length + ' items, more than ' + max + ' rounds');
            L.items = items;
          }
          state.loops[id] = L;
        }
        const as = n.as || 'item';
        let more;
        if ((n.mode || 'each') === 'each') more = L.i < L.items.length;
        else {
          more = !!expr.evaluate(String(n.condition), sc);
          if (more && L.i >= max) throw new Error('Loop ' + label + ' repeated ' + max + ' times and its condition still holds');
        }
        if (more) {
          if (L.items) state.vars[as] = L.items[L.i];
          state.vars[as + 'Index'] = L.i;
          L.i++;
          return [body.to];
        }
        delete state.loops[id];
        ctx.log('info', 'Loop ' + label + ' done after ' + L.i + ' round(s)', n.id);
        return done ? [done.to] : [];
      }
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
      case 'decision': {
        if (!ctx.runDecision) throw new Error('Decision ' + label + ': decision tables are not available here');
        let out;
        try { out = await ctx.runDecision(n.ref, mapInput(n.input, scope())); } catch (e) { return failed(e); }
        if (n.output) state.vars[n.output] = out.result;
        else if (out.result && typeof out.result === 'object' && !Array.isArray(out.result)) Object.assign(state.vars, out.result);
        ctx.log('info', 'Decision ' + n.ref + ': ' + (out.matched.length ? 'rule ' + out.matched.join(', ') : 'no rule matched'), n.id);
        return next();
      }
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
            return failed(e);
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
          dueMinutes: n.dueMinutes, escalateMinutes: n.escalateMinutes, escalateTo: n.escalateTo, node: id,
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
    if (state.steps++ > 50000) throw new Error('Workflow exceeded 50000 steps (possible endless loop)');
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
