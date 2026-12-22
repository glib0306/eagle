// Workflow / Process designer. Saves exactly the definition Eagle Engine's workflow engine executes:
// { nodes: [{ id, type, name, ref, input, output, duration, retries, onError, assign, x, y }], flows: [{ id, from, to, condition, isDefault, isError }] }
// Notify, Loop and Error End steps; a step with on error "path" takes its error flow when it fails.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { get, put, post, bridge, Workflow, WfDef, WfNode, WfFlow, Activity, Script, Project, Resource, Execution, runAndWait, errorText } from '../api';
import { Tab, useWs, useLoad, tabId } from '../store';
import { Btn, Field, Input, Select, Badge, Tabs, Loading, ErrorBox, JsonBox, fmtDur, fmtTime, useRun, useSaveKey, DOMAINS, Empty, PropSection, PropRow, HeroCard, useToolbox, download } from '../ui';
import { Icon } from '@shared/icons';
import { useCommands } from '../kinds';
import { VersionsDialog } from './index';
import { ExecutionView } from './Activity';
import * as expr from '@expression';
import ExprBuilder, { MapBuilder, TemplateBuilder, ExprField } from '../lib/ExprBuilder';

export const NODE_TYPES: { type: string; label: string; icon: string; color: string; desc: string }[] = [
  { type: 'start', label: 'Start', icon: 'play', color: '#22d36b', desc: 'Where the workflow begins (exactly one)' },
  { type: 'activity', label: 'Activity', icon: 'zap', color: '#2f8cff', desc: 'Runs a Business Activity' },
  { type: 'script', label: 'Script', icon: 'code', color: '#22c3a6', desc: 'Runs a Business Script' },
  { type: 'exclusive', label: 'Decision', icon: 'diamond', color: '#f5c518', desc: 'Exclusive gateway: first true condition' },
  { type: 'parallel', label: 'Parallel', icon: 'plus', color: '#ff8a2b', desc: 'Split into branches / join them' },
  { type: 'assign', label: 'Assign', icon: 'edit', color: '#a065ff', desc: 'Sets workflow variables from expressions' },
  { type: 'timer', label: 'Timer', icon: 'clock', color: '#2ad4e6', desc: 'Waits for a duration' },
  { type: 'event', label: 'Event', icon: 'bell', color: '#ff6fb5', desc: 'Publishes a Business Event' },
  { type: 'task', label: 'User Task', icon: 'userTask', color: '#4fc3f7', desc: 'Assigns a task to a user or role and waits until it is done' },
  { type: 'decision', label: 'Business Rule', icon: 'table', color: '#e0b400', desc: 'Evaluates a decision table (DMN)' },
  { type: 'notify', label: 'Notify', icon: 'message', color: '#ff9f43', desc: 'Sends an inbox message to users or roles' },
  { type: 'loop', label: 'Loop', icon: 'refresh', color: '#7d8cff', desc: 'Repeats its body path for each item of a list or while a condition holds' },
  { type: 'error', label: 'Error End', icon: 'alert', color: '#ff4d4f', desc: 'Ends the workflow as failed with a message' },
  { type: 'http', label: 'HTTP Call', icon: 'globe', color: '#00b4d8', desc: 'Calls a service on this computer or the local network' },
  { type: 'ai', label: 'AI Task', icon: 'cpu', color: '#b37feb', desc: 'Asks the local AI model and keeps the answer' },
  { type: 'data', label: 'Data', icon: 'db', color: '#52c41a', desc: 'Adds, changes, deletes or finds rows of a table' },
  { type: 'wait', label: 'Wait for Event', icon: 'hourglass', color: '#faad14', desc: 'Waits for a Business Event (e.g. a device alarm)' },
  { type: 'end', label: 'End', icon: 'check', color: '#22d36b', desc: 'Finishes the workflow' }
];
const typeInfo = (t: string) => NODE_TYPES.find((x) => x.type === t) || NODE_TYPES[1];
// Workflow Tools palette (mockup names) and the engine step each one creates.
const TOOLS: { label: string; icon: string; type: string; name: string; title: string; kind?: string }[] = [
  { label: 'Start', icon: 'play', type: 'start', name: 'Start', title: 'Start event' },
  { label: 'End', icon: 'checkCircle', type: 'end', name: 'End', title: 'End event' },
  { label: 'Service Task', icon: 'gear', type: 'activity', name: 'Service Task', title: 'Runs a Business Activity on the ECU' },
  { label: 'Script Task', icon: 'code', type: 'script', name: 'Script Task', title: 'Runs a Business Script' },
  { label: 'Sub Process', icon: 'subprocess', type: 'activity', name: 'Sub Process', title: 'Runs a process activity (another workflow)' },
  { label: 'Decision', icon: 'diamond', type: 'exclusive', name: 'Decision?', title: 'Exclusive gateway: first true condition' },
  { label: 'Parallel', icon: 'plus', type: 'parallel', name: 'Parallel', title: 'Split into parallel branches' },
  { label: 'Merge', icon: 'merge', type: 'parallel', name: 'Merge', title: 'Join parallel branches' },
  { label: 'Timer', icon: 'clock', type: 'timer', name: 'Timer', title: 'Waits for a duration' },
  { label: 'Event', icon: 'bell', type: 'event', name: 'Event', title: 'Publishes a Business Event' },
  { label: 'Message', icon: 'message', type: 'event', name: 'Message', title: 'Publishes a Business Event as a message' },
  { label: 'Data', icon: 'db', type: 'assign', name: 'Set Data', title: 'Sets workflow variables from expressions' },
  { label: 'User Task', icon: 'userTask', type: 'task', name: 'User Task', title: 'A person does it: manual work or a Business Activity; the workflow waits', kind: 'manual' },
  { label: 'Approval', icon: 'approve', type: 'task', name: 'Approval', title: 'A person approves or rejects; route on task.decision' },
  { label: 'Business Rule', icon: 'table', type: 'decision', name: 'Business Rule', title: 'Evaluates a decision table (DMN) and keeps its result' },
  { label: 'Notify', icon: 'message', type: 'notify', name: 'Notify', title: 'Sends an inbox message to users or roles; {{variable}} in the text' },
  { label: 'Loop', icon: 'refresh', type: 'loop', name: 'Loop', title: 'For each item of a list, or while a condition holds: the body path comes back to the loop, the default flow leaves it' },
  { label: 'Error End', icon: 'alert', type: 'error', name: 'Error End', title: 'Ends the workflow as failed with a message' },
  { label: 'HTTP Call', icon: 'globe', type: 'http', name: 'HTTP Call', title: 'Calls a service on this computer or the local network (by IP)' },
  { label: 'AI Task', icon: 'cpu', type: 'ai', name: 'AI Task', title: 'Asks the local AI model; {{variable}} in the request' },
  { label: 'Data', icon: 'db', type: 'data', name: 'Data', title: 'Adds, changes, deletes or finds rows without an activity' },
  { label: 'Wait for Event', icon: 'hourglass', type: 'wait', name: 'Wait', title: 'Waits for a Business Event such as a device alarm, with a time limit' }
];
// Steps in the order a run reaches them (breadth first from the start).
function orderedSteps(def: WfDef): WfNode[] {
  const start = def.nodes.find((n) => n.type === 'start');
  const seen: string[] = []; const q = start ? [start.id] : [];
  while (q.length) { const id = q.shift()!; if (seen.indexOf(id) >= 0) continue; seen.push(id); def.flows.filter((f) => f.from === id).forEach((f) => q.push(f.to)); }
  def.nodes.forEach((n) => { if (seen.indexOf(n.id) < 0) seen.push(n.id); });
  return seen.map((id) => def.nodes.find((n) => n.id === id)!).filter(Boolean);
}
// Variables a workflow reads or writes: input mappings, outputs, assignments and names used in conditions.
function workflowVars(def: WfDef): { name: string; how: string; where: string }[] {
  const out: { name: string; how: string; where: string }[] = [];
  const add = (name: string, how: string, where: string) => { if (name && !out.some((v) => v.name === name && v.how === how)) out.push({ name, how, where }); };
  const scan = (e: string, where: string) => { (String(e).match(/vars\.([A-Za-z_][A-Za-z0-9_]*)/g) || []).forEach((m) => add(m.slice(5), 'read', where)); };
  def.nodes.forEach((n) => {
    const w = n.name || n.id;
    if (n.output) add(n.output, 'write', w + ' (result)');
    Object.keys(n.assign || {}).forEach((k) => { add(k, 'write', w + ' (assign)'); scan(n.assign![k], w); });
    Object.keys(n.input || {}).forEach((k) => scan(n.input![k], w));
  });
  def.flows.forEach((f) => { if (f.condition) scan(f.condition, 'flow ' + f.from + ' → ' + f.to); });
  return out;
}

function size(n: WfNode) { return n.type === 'start' || n.type === 'end' || n.type === 'error' ? { w: 52, h: 52 } : n.type === 'exclusive' || n.type === 'parallel' ? { w: 60, h: 60 } : { w: 160, h: 58 }; }
function center(n: WfNode) { const s = size(n); return { x: (n.x || 0) + s.w / 2, y: (n.y || 0) + s.h / 2 }; }

// Places nodes in columns by their distance from the start (used for definitions without positions).
export function autoLayout(def: WfDef): WfDef {
  const start = def.nodes.find((n) => n.type === 'start');
  const level: Record<string, number> = {};
  if (start) {
    const q = [start.id]; level[start.id] = 0;
    while (q.length) {
      const id = q.shift()!;
      def.flows.filter((f) => f.from === id).forEach((f) => { if (level[f.to] === undefined) { level[f.to] = level[id] + 1; q.push(f.to); } });
    }
  }
  let maxL = Math.max(0, ...Object.keys(level).map((k) => level[k]));
  def.nodes.forEach((n) => { if (level[n.id] === undefined) level[n.id] = ++maxL; });
  const cols: Record<number, WfNode[]> = {};
  def.nodes.forEach((n) => { (cols[level[n.id]] = cols[level[n.id]] || []).push(n); });
  const nodes = def.nodes.map((n) => {
    const col = cols[level[n.id]]; const i = col.indexOf(n); const s = size(n);
    return Object.assign({}, n, { x: 60 + level[n.id] * 210 + (160 - s.w) / 2, y: 220 + (i - (col.length - 1) / 2) * 120 - s.h / 2 });
  });
  return { nodes, flows: def.flows };
}

function newId(def: WfDef, prefix: string) { let i = 1; while (def.nodes.some((n) => n.id === prefix + i) || def.flows.some((f) => f.id === prefix + i)) i++; return prefix + i; }

// Client-side dry run with mocked step results: checks routing (conditions, defaults, joins) without running anything.
export function simulate(def: WfDef, input: any, mocks: Record<string, any>, maxSteps?: number): { path: string[]; vars: any; log: string[]; error?: string } {
  const vars: any = Object.assign({}, input || {});
  const log: string[] = []; const path: string[] = [];
  const out = (id: string) => def.flows.filter((f) => f.from === id);
  const inCount = (id: string) => def.flows.filter((f) => f.to === id).length;
  const arrivals: Record<string, number> = {};
  const loops: Record<string, { i: number; items?: any[] }> = {};
  const tpl = (t: string | undefined, sc: any) => String(t || '').replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m0, k) => { const x = k.split('.').reduce((o: any, p: string) => (o == null ? undefined : o[p]), sc); return x === undefined || x === null ? '' : typeof x === 'object' ? JSON.stringify(x) : String(x); });
  const start = def.nodes.find((n) => n.type === 'start');
  if (!start) return { path, vars, log, error: 'No start event' };
  let tokens = [start.id]; let steps = 0;
  try {
    while (tokens.length) {
      if (++steps > (maxSteps || 1000)) throw new Error('More than ' + (maxSteps || 1000) + ' steps: the workflow probably loops');
      const next: string[] = [];
      for (const id of tokens) {
        const n = def.nodes.find((x) => x.id === id);
        if (!n) throw new Error('Unknown node ' + id);
        const scope = Object.assign({}, vars, { vars, input: vars });
        const label = n.name || n.id;
        if (n.type === 'parallel' && inCount(id) > 1) { arrivals[id] = (arrivals[id] || 0) + 1; if (arrivals[id] < inCount(id)) continue; arrivals[id] = 0; log.push('Join ' + label); }
        path.push(id);
        if (n.type === 'end') { log.push('End ' + label); continue; }
        if (n.type === 'error') throw new Error('Error end ' + label + ': ' + tpl(n.message, scope));
        if (n.type === 'loop') {
          const flows = out(id); const body = flows.find((f) => !f.isDefault && !f.isError); const done = flows.find((f) => f.isDefault);
          let L = loops[id]; const as = n.as || 'item'; const max = Math.min(Number(n.max) || 1000, 10000);
          if (!L) {
            L = { i: 0 };
            if ((n.mode || 'each') === 'each') { const items = expr.evaluate(String(n.items || ''), scope); if (!Array.isArray(items)) throw new Error('Loop ' + label + ': ' + n.items + ' is not a list'); L.items = items; }
            loops[id] = L;
          }
          const more = L.items ? L.i < L.items.length : !!expr.evaluate(String(n.condition || 'false'), scope);
          if (more && !L.items && L.i >= max) throw new Error('Loop ' + label + ' repeated ' + max + ' times and its condition still holds');
          if (more && body) { if (L.items) vars[as] = L.items[L.i]; vars[as + 'Index'] = L.i; L.i++; log.push('Loop ' + label + ' round ' + L.i + (L.items ? ': ' + as + ' = ' + JSON.stringify(vars[as]) : '')); next.push(body.to); continue; }
          delete loops[id]; log.push('Loop ' + label + ' done after ' + L.i + ' round(s)'); if (done) next.push(done.to); continue;
        }
        if (n.type === 'notify') log.push('Notify ' + (n.recipients || []).map((r) => tpl(r, scope)).join(', ') + ': ' + tpl(n.title, scope));
        if (n.type === 'http' || n.type === 'ai' || n.type === 'data' || n.type === 'wait') {
          const r = mocks[n.id] !== undefined ? mocks[n.id] : n.type === 'http' ? { status: 200, body: {} } : n.type === 'ai' ? 'answer' : n.type === 'data' ? (n.op === 'query' ? [] : { key: 1 }) : {};
          if (r && typeof r === 'object' && typeof (r as any).$error === 'string') {
            vars.lastError = (r as any).$error; const ef = out(id).find((f) => f.isError);
            if (n.onError === 'path' && ef) { log.push(label + ' fails (mock): ' + vars.lastError + ' → error path'); next.push(ef.to); continue; }
            if (n.onError !== 'continue') throw new Error(label + ': ' + vars.lastError);
          } else {
            const what = n.type === 'http' ? (n.method || 'GET') + ' ' + tpl(n.url, scope) : n.type === 'ai' ? 'AI: ' + tpl(n.prompt, scope) : n.type === 'data' ? 'Data ' + n.op + ' ' + n.table : 'Wait for ' + n.event;
            const outName = n.output || (n.type === 'http' ? 'http' : n.type === 'ai' ? 'answer' : n.type === 'wait' ? 'event' : '');
            if (outName) vars[outName] = r;
            log.push(what + ' → mock ' + JSON.stringify(r));
          }
        }
        if (n.type === 'exclusive') {
          const flows = out(id);
          const hit = flows.find((f) => f.condition && !f.isDefault && expr.evaluate(String(f.condition), scope));
          const chosen = hit || flows.find((f) => f.isDefault) || flows.find((f) => !f.condition);
          if (!chosen) throw new Error('Decision ' + label + ': no condition matched and there is no default flow');
          log.push('Decision ' + label + ' → ' + chosen.to + (chosen.condition && hit ? ' (' + chosen.condition + ')' : ' (default)'));
          next.push(chosen.to); continue;
        }
        if (n.type === 'assign') Object.keys(n.assign || {}).forEach((k) => { vars[k] = expr.evaluate(String(n.assign![k]), scope); log.push(label + ': ' + k + ' = ' + JSON.stringify(vars[k])); });
        if (n.type === 'activity' || n.type === 'script' || n.type === 'decision') {
          const inp = n.input && Object.keys(n.input).length ? Object.keys(n.input).reduce((o: any, k) => { o[k] = expr.evaluate(String(n.input![k]), scope); return o; }, {}) : Object.assign({}, vars);
          const r = mocks[n.id] !== undefined ? mocks[n.id] : {};
          if (r && typeof r === 'object' && typeof r.$error === 'string') {
            vars.lastError = r.$error;
            const ef = out(id).find((f) => f.isError);
            if (n.onError === 'path' && ef) { log.push(label + ' fails (mock): ' + r.$error + ' → error path'); next.push(ef.to); continue; }
            if (n.onError === 'continue') { log.push(label + ' fails (mock) and is skipped: ' + r.$error); out(id).filter((f) => !f.isError).forEach((f) => next.push(f.to)); continue; }
            throw new Error(label + ': ' + r.$error);
          }
          log.push((n.type === 'activity' ? 'Activity ' : n.type === 'decision' ? 'Decision table ' : 'Script ') + (n.ref || '?') + ' input ' + JSON.stringify(inp) + ' → mock ' + JSON.stringify(r));
          if (n.output) vars[n.output] = r; else if (r && typeof r === 'object' && !Array.isArray(r)) Object.assign(vars, r);
        }
        if (n.type === 'task') {
          const r = mocks[n.id] !== undefined ? mocks[n.id] : { status: 'completed', decision: (n.kind || 'approval') === 'approval' ? 'approved' : null };
          log.push('Task ' + label + ' for ' + (n.assignee || '?') + ' → mock ' + JSON.stringify(r));
          if (n.output) vars[n.output] = r; else vars.task = r;
        }
        if (n.type === 'timer') log.push('Timer ' + label + ' waits ' + n.duration + ' ms (skipped in simulation)');
        if (n.type === 'event') log.push('Event ' + n.ref + ' would be published');
        out(id).filter((f) => !f.isError).forEach((f) => next.push(f.to));
      }
      tokens = next;
    }
  } catch (e: any) { return { path, vars, log, error: e.message }; }
  return { path, vars, log };
}

// Who is told by a Notify step: users and roles (role:<code> / user:<name>, or user:{{variable}}).
function Recipients({ value, onValue, disabled, roles, users }: { value: string[]; onValue(v: string[]): void; disabled?: boolean; roles: { code: string; name: string }[]; users: { code: string; name: string }[] }) {
  const [pick, setPick] = useState('role:');
  return (
    <div className="wf-recipients">
      {value.map((r) => <span key={r} className="chip">{r}{!disabled ? <button className="x" title="Remove" onClick={() => onValue(value.filter((x) => x !== r))}><Icon name="x" size={10} /></button> : null}</span>)}
      {!disabled ? <div className="row gap"><Assignee value={pick} roles={roles} users={users} onValue={setPick} /><Btn small icon="plus" disabled={!/^(role|user):\S+$/.test(pick) || value.indexOf(pick) >= 0} onClick={() => { onValue(value.concat([pick])); setPick(pick.split(':')[0] + ':'); }}>Add</Btn></div> : null}
    </div>
  );
}

// Who does a task: a role (every user with it) or one user, saved as role:<code> / user:<name>.
function Assignee({ value, onValue, disabled, roles, users }: { value: string; onValue(v: string): void; disabled?: boolean; roles: { code: string; name: string }[]; users: { code: string; name: string }[] }) {
  const m = /^(role|user):(.*)$/.exec(value || '');
  const kind = m ? m[1] : 'role'; const who = m ? m[2] : '';
  const list = kind === 'role' ? roles : users;
  return (
    <div className="wf-assignee">
      <Select value={kind} disabled={disabled} onValue={(k) => onValue(k + ':')} options={[{ value: 'role', label: 'Role' }, { value: 'user', label: 'User' }]} />
      <Select value={who} disabled={disabled} placeholder="(choose)" onValue={(v) => onValue(kind + ':' + v)} options={list.map((x) => ({ value: x.code, label: x.code + (x.name && x.name !== x.code ? ' · ' + x.name : '') }))} />
    </div>
  );
}

export default function WorkflowEditor({ id, tab, active }: { id: number; tab: Tab; active: boolean }) {
  const ws = useWs();
  const key = tabId('workflow', id);
  const [wf, setWf] = useState<Workflow | null>(null);
  const [def, setDefState] = useState<WfDef | null>(null);
  const [meta, setMetaState] = useState<{ name: string; description: string; domain: string; projectId: number | null; timeoutMs: string } | null>(null);
  const [dirty, setDirtyState] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<{ kind: 'node' | 'flow'; id: string } | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [bottom, setBottom] = useState('problems');
  const [input, setInput] = useState<any>({});
  const [exec, setExec] = useState<Execution | null>(null);
  const [sim, setSim] = useState<ReturnType<typeof simulate> | null>(null);
  const [mocks, setMocks] = useState<Record<string, any>>({});
  const [versions, setVersions] = useState(false);
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const undo = useRef<WfDef[]>([]); const redo = useRef<WfDef[]>([]);
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<null | { mode: 'node' | 'pan' | 'link'; id?: string; sx: number; sy: number; ox: number; oy: number; moved?: boolean }>(null);
  const [link, setLink] = useState<null | { from: string; x: number; y: number }>(null);
  const { run, busy } = useRun('Workflow');
  const activities = useLoad(() => get<{ items: Activity[] }>('/activities'), []);
  const scripts = useLoad(() => get<{ items: Script[] }>('/scripts'), []);
  const events = useLoad(() => get<{ items: any[] }>('/events').catch(() => ({ items: [] })), []);
  const people = useLoad(async () => ({
    roles: await get<{ items: { code: string; name: string }[] }>('/roles').then((r) => r.items.map((x) => ({ code: x.code, name: x.name }))).catch(() => [] as { code: string; name: string }[]),
    users: await get<{ items: { username: string; displayName?: string }[] }>('/users').then((r) => r.items.map((x) => ({ code: x.username, name: x.displayName || x.username }))).catch(() => [] as { code: string; name: string }[])
  }), []);
  const decisions = useLoad(() => get<{ items: Resource[] }>('/resources?kind=decision').catch(() => ({ items: [] as Resource[] })), []);
  const dataTables = useLoad(() => get<{ items: { name: string }[] }>('/data/tables').then((r) => r.items).catch(() => [] as { name: string }[]), []);
  const projects = useLoad(() => get<{ items: Project[] }>('/projects'), []);
  const [sub, setSub] = useState('design');
  const runs = useLoad(() => (wf ? get<{ items: Execution[] }>('/executions?type=workflow&limit=30&q=' + encodeURIComponent(wf.code)).then((r) => r.items).catch(() => [] as Execution[]) : Promise.resolve([] as Execution[])), [wf ? wf.code : '', exec ? exec.status : '']);

  const load = useCallback(() => get<Workflow>('/workflows/' + id).then((w) => {
    let d = w.definition || { nodes: [], flows: [] };
    if (d.nodes.some((n) => n.x === undefined || n.y === undefined)) d = autoLayout(d);
    setWf(w); setDefState(d); setMetaState({ name: w.name, description: w.description || '', domain: w.domain, projectId: w.projectId, timeoutMs: w.timeoutMs ? String(w.timeoutMs) : '' });
    setDirtyState(false); ws.setDirty(key, false); undo.current = []; redo.current = [];
  }).catch((e) => setError(e.message)), [id, key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);

  const touch = () => { setDirtyState(true); ws.setDirty(key, true); };
  const setDef = useCallback((d: WfDef, noUndo?: boolean) => {
    setDefState((prev) => { if (prev && !noUndo) { undo.current.push(prev); if (undo.current.length > 100) undo.current.shift(); redo.current = []; } return prev && prev.output && d.output === undefined ? Object.assign({}, d, { output: prev.output }) : d; });
    touch();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const doUndo = () => { const p = undo.current.pop(); if (p && def) { redo.current.push(def); setDefState(p); touch(); } };
  const doRedo = () => { const p = redo.current.pop(); if (p && def) { undo.current.push(def); setDefState(p); touch(); } };

  const localCheck = useCallback((d: WfDef) => {
    const errs: string[] = [];
    if (d.nodes.filter((n) => n.type === 'start').length !== 1) errs.push('Workflow needs exactly one start event');
    if (!d.nodes.some((n) => n.type === 'end' || n.type === 'error')) errs.push('Workflow needs at least one end event');
    d.nodes.forEach((n) => {
      if ((n.type === 'activity' || n.type === 'script' || n.type === 'event' || n.type === 'decision') && !n.ref) errs.push((n.name || n.id) + (n.type === 'decision' ? ': choose the decision table it evaluates' : ': choose the ' + n.type + ' it runs'));
      if (n.type === 'task' && !/^(role|user):\S+$/.test(n.assignee || '')) errs.push((n.name || n.id) + ': choose who does the task (a role or a user)');
      if (n.type === 'task' && (n.kind || 'approval') === 'activity' && !n.ref) errs.push((n.name || n.id) + ': choose the activity the task executes');
      if (n.type === 'task' && n.escalateMinutes && n.dueMinutes && n.escalateMinutes >= n.dueMinutes) errs.push((n.name || n.id) + ' must escalate before it is due');
      if (n.type !== 'end' && n.type !== 'error' && !d.flows.some((f) => f.from === n.id)) errs.push((n.name || n.id) + ' has no outgoing flow');
      if (n.type === 'notify' && !(n.recipients || []).length) errs.push((n.name || n.id) + ': choose who is told (users or roles)');
      if (n.type === 'notify' && !String(n.title || '').trim()) errs.push((n.name || n.id) + ': give the message a title');
      if (n.type === 'loop') {
        const outs = d.flows.filter((f) => f.from === n.id);
        if ((n.mode || 'each') === 'each' ? !n.items : !n.condition) errs.push((n.name || n.id) + ((n.mode || 'each') === 'each' ? ': choose the list to go through' : ': give the condition to repeat while'));
        if (outs.filter((f) => f.isDefault).length !== 1 || outs.filter((f) => !f.isDefault && !f.isError).length !== 1) errs.push((n.name || n.id) + ': a loop needs one body flow and one default flow that leaves it');
      }
      if (n.type === 'error' && !String(n.message || '').trim()) errs.push((n.name || n.id) + ': give the error message');
      if (n.type === 'http' && !/^https?:\/\//.test(n.url || '')) errs.push((n.name || n.id) + ': give the address (http://…)');
      if (n.type === 'ai' && !String(n.prompt || '').trim()) errs.push((n.name || n.id) + ': write the request to the AI model');
      if (n.type === 'data' && (!n.table || !n.op)) errs.push((n.name || n.id) + ': choose the table and what to do');
      if (n.type === 'data' && (n.op === 'update' || n.op === 'delete') && !n.key) errs.push((n.name || n.id) + ': give the key of the row');
      if (n.type === 'wait' && !n.event) errs.push((n.name || n.id) + ': choose the event to wait for');
      if (n.onError === 'path' && d.flows.filter((f) => f.from === n.id && f.isError).length !== 1) errs.push((n.name || n.id) + ': on error "path" needs one error flow (mark a flow as the error flow)');
      if (n.type !== 'start' && !d.flows.some((f) => f.to === n.id)) errs.push((n.name || n.id) + ' is never reached (no incoming flow)');
      Object.keys(n.input || {}).forEach((k) => { const e = expr.validate(String(n.input![k])); if (e) errs.push((n.name || n.id) + ' input ' + k + ': ' + e); });
      Object.keys(n.assign || {}).forEach((k) => { const e = expr.validate(String(n.assign![k])); if (e) errs.push((n.name || n.id) + ' assign ' + k + ': ' + e); });
      if (n.type === 'exclusive') {
        const outs = d.flows.filter((f) => f.from === n.id);
        if (outs.length > 1 && !outs.some((f) => f.isDefault || !f.condition)) errs.push('Decision ' + (n.name || n.id) + ' has no default flow (it fails when no condition matches)');
      }
    });
    d.flows.forEach((f) => { if (f.condition) { const e = expr.validate(String(f.condition)); if (e) errs.push('Flow ' + f.id + ' condition: ' + e); } });
    return errs;
  }, []);

  const validate = useCallback(async () => {
    if (!def) return false;
    const local = localCheck(def);
    let server: string[] = [];
    try { const r = await post<{ ok: boolean; errors: string[] }>('/workflows/validate', { definition: def }); server = r.errors; } catch (e: any) { server = [errorText(e)]; }
    const all = Array.from(new Set(server.concat(local)));
    setProblems(all); setBottom('problems');
    if (all.length) all.forEach((p) => ws.log('warn', wf ? wf.code : 'Workflow', p));
    else ws.log('success', wf ? wf.code : 'Workflow', 'Validation passed');
    return !server.length;
  }, [def, wf, localCheck]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useCallback(async () => {
    if (!def || !meta || !wf) return;
    await run('Save', async () => {
      const w = await put<Workflow>('/workflows/' + id, { code: wf.code, name: meta.name, description: meta.description, domain: meta.domain, projectId: meta.projectId, timeoutMs: meta.timeoutMs ? Number(meta.timeoutMs) : null, definition: def });
      setWf(w); setDirtyState(false); ws.setDirty(key, false); ws.refresh(); setProblems(localCheck(def));
      ws.log('success', 'Workflow', w.code + ' saved (version ' + w.version + ')');
    });
  }, [def, meta, wf, id, key, localCheck]); // eslint-disable-line react-hooks/exhaustive-deps

  const runServer = useCallback(async () => {
    if (!wf) return;
    if (dirty) { ws.toast('Save the workflow first: Eagle Engine runs the saved version', 'error'); return; }
    setBottom('run'); setExec(null); setSim(null);
    await run('Run', async () => {
      ws.log('info', 'Workflow', 'Running ' + wf.code + ' on Eagle Engine');
      const e = await runAndWait('workflow', wf.code, input, setExec);
      setExec(e);
      ws.log(e.status === 'completed' ? 'success' : 'error', 'Workflow', wf.code + ' ' + e.status + ' in ' + fmtDur(e.durationMs) + (e.error ? ': ' + e.error : ''));
    });
  }, [wf, dirty, input]); // eslint-disable-line react-hooks/exhaustive-deps

  const runSim = useCallback(() => { if (!def) return; setExec(null); const r = simulate(def, input, mocks); setSim(r); setBottom('sim'); }, [def, input, mocks]);

  const del = useCallback(() => {
    if (!def || !sel) return;
    if (sel.kind === 'node') setDef({ nodes: def.nodes.filter((n) => n.id !== sel.id), flows: def.flows.filter((f) => f.from !== sel.id && f.to !== sel.id) });
    else setDef({ nodes: def.nodes, flows: def.flows.filter((f) => f.id !== sel.id) });
    setSel(null);
  }, [def, sel, setDef]);

  useSaveKey(active, save);
  useCommands(key, { save, validate: () => { validate(); }, run: runServer, test: runSim, debug: runSim });
  useEffect(() => {
    if (!active) return undefined;
    const k = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); del(); }
      if (e.ctrlKey && e.key.toLowerCase() === 'z') { e.preventDefault(); doUndo(); }
      if (e.ctrlKey && e.key.toLowerCase() === 'y') { e.preventDefault(); doRedo(); }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  // Live highlighting: visited and current nodes of the selected run (server) or simulation.
  const state = exec && exec.state ? exec.state : null;
  const visited = useMemo(() => new Set<string>(sim ? sim.path : state && state.visited ? state.visited : []), [sim, state]);
  const current = useMemo(() => new Set<string>(state && state.tokens && exec && exec.status === 'running' ? state.tokens : []), [state, exec]);
  const failedNode = useMemo(() => { if (!exec || exec.status !== 'failed' || !exec.logs) return null; const l = exec.logs.slice().reverse().find((x) => x.step); return l ? l.step : null; }, [exec]);

  const canEditWf = !!wf && !wf.packageName && ws.can('workflows.manage');
  const addToolRef = useRef<(t: typeof TOOLS[0]) => void>(() => undefined);
  const bpmnRef = useRef<{ imp(): void; exp(): void }>({ imp: () => undefined, exp: () => undefined });
  useToolbox(() => ({ title: 'Workflow Tools', groups: [{ items: TOOLS.map((t) => ({ icon: t.icon, label: t.label, title: t.title, disabled: !canEditWf, run: () => addToolRef.current(t) })) },
    { label: 'BPMN 2.0', items: [{ icon: 'upload', label: 'Import BPMN', title: 'Replace this diagram with a .bpmn file (Camunda, Axelor, bpmn.io)', disabled: !canEditWf, run: () => bpmnRef.current.imp() },
      { icon: 'download', label: 'Export BPMN', title: 'Save this diagram as a .bpmn file', run: () => bpmnRef.current.exp() }] }] }), [canEditWf]);
  useEffect(() => { if (wf) ws.setStatus({ Workflow: wf.code, Type: 'Business Process', Version: 'v' + wf.version, Steps: String(def ? def.nodes.length : 0) }); }, [wf, def ? def.nodes.length : 0]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <div className="pad"><ErrorBox error={error} /></div>;
  if (!wf || !def || !meta) return <Loading />;
  const readOnly = !!wf.packageName || !ws.can('workflows.manage');

  const toCanvas = (cx: number, cy: number) => { const r = svg.current!.getBoundingClientRect(); return { x: (cx - r.left - view.x) / view.k, y: (cy - r.top - view.y) / view.k }; };
  const addNode = (type: string, at?: { x: number; y: number }) => {
    if (readOnly) return;
    const info = typeInfo(type);
    const n: WfNode = { id: newId(def, type === 'exclusive' ? 'gw' : type), type, name: info.label + (type === 'start' || type === 'end' ? '' : ' ' + (def.nodes.filter((x) => x.type === type).length + 1)) };
    const s = size(n);
    const p = at || toCanvas(svg.current!.getBoundingClientRect().left + svg.current!.clientWidth / 2, svg.current!.getBoundingClientRect().top + svg.current!.clientHeight / 2);
    n.x = Math.round((p.x - s.w / 2) / 10) * 10; n.y = Math.round((p.y - s.h / 2) / 10) * 10;
    if (type === 'timer') n.duration = 1000;
    if (type === 'task') { n.kind = 'approval'; n.assignee = ''; }
    if (type === 'notify') { n.recipients = []; n.title = ''; }
    if (type === 'loop') { n.mode = 'each'; n.items = ''; n.as = 'item'; }
    if (type === 'error') n.message = 'Failed: {{ vars.lastError }}';
    if (type === 'http') { n.method = 'GET'; n.url = 'http://127.0.0.1/'; n.output = 'response'; }
    if (type === 'ai') { n.prompt = ''; n.output = 'answer'; }
    if (type === 'data') { n.op = 'insert'; n.table = ''; n.values = {}; }
    if (type === 'wait') { n.event = ''; n.timeoutSec = 300; n.output = 'event'; }
    setDef({ nodes: def.nodes.concat([n]), flows: def.flows });
    setSel({ kind: 'node', id: n.id });
    return n;
  };
  addToolRef.current = (t) => { if (sub !== 'design') setSub('design'); const n = addNode(t.type); if (n && t.name) { const cnt = def.nodes.filter((x) => (x.name || '').indexOf(t.name) === 0).length; const nm = t.type === 'start' || t.type === 'end' ? t.name : t.name + (cnt ? ' ' + (cnt + 1) : ''); setDefState((d) => (d ? Object.assign({}, d, { nodes: d.nodes.map((x) => (x.id === n.id ? Object.assign({}, x, { name: nm }, t.kind ? { kind: t.kind } : {}) : x)) }) : d)); } };
  bpmnRef.current = {
    imp: async () => {
      const f = await bridge.openFile({ filters: [{ name: 'BPMN', extensions: ['bpmn', 'xml'] }] });
      if (!f.opened || !f.content) return;
      try {
        const r = await post<{ definition: WfDef; name: string; processId: string; warnings: string[]; errors: string[] }>('/workflows/from-bpmn', { xml: f.content });
        let d = r.definition;
        if (d.nodes.some((n) => n.x === undefined || n.y === undefined)) d = autoLayout(d);
        if (sub !== 'design') setSub('design');
        setDef(d); setSel(null); setProblems(r.warnings.concat(r.errors));
        r.warnings.concat(r.errors).forEach((w) => ws.log('warn', wf.code, w));
        ws.toast('Imported ' + (r.name || r.processId || f.name) + ': ' + d.nodes.length + ' step(s); save to keep it', 'success');
      } catch (e: any) { ws.toast(errorText(e), 'error'); }
    },
    exp: async () => {
      try { const r = await post<{ xml: string }>('/workflows/to-bpmn', { definition: def, code: wf.code, name: meta.name }); await download(wf.code + '.bpmn', r.xml, [{ name: 'BPMN', extensions: ['bpmn'] }]); }
      catch (e: any) { ws.toast(errorText(e), 'error'); }
    }
  };
  const zoom = (f: number) => { if (!svg.current) return; const w = svg.current.clientWidth / 2; const h = svg.current.clientHeight / 2; const k = Math.max(0.3, Math.min(2.5, view.k * f)); setView({ k, x: w - (w - view.x) * (k / view.k), y: h - (h - view.y) * (k / view.k) }); };
  const onDown = (e: React.MouseEvent, nodeId?: string, port?: boolean) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    if (port && nodeId && !readOnly) { const p = toCanvas(e.clientX, e.clientY); drag.current = { mode: 'link', id: nodeId, sx: e.clientX, sy: e.clientY, ox: 0, oy: 0 }; setLink({ from: nodeId, x: p.x, y: p.y }); return; }
    if (nodeId) {
      const n = def.nodes.find((x) => x.id === nodeId)!;
      setSel({ kind: 'node', id: nodeId });
      if (!readOnly) drag.current = { mode: 'node', id: nodeId, sx: e.clientX, sy: e.clientY, ox: n.x || 0, oy: n.y || 0 };
      return;
    }
    setSel(null);
    drag.current = { mode: 'pan', sx: e.clientX, sy: e.clientY, ox: view.x, oy: view.y };
  };
  const onMove = (e: React.MouseEvent) => {
    const d = drag.current; if (!d) return;
    if (d.mode === 'pan') setView({ x: d.ox + e.clientX - d.sx, y: d.oy + e.clientY - d.sy, k: view.k });
    else if (d.mode === 'node') {
      const nx = Math.round((d.ox + (e.clientX - d.sx) / view.k) / 10) * 10; const ny = Math.round((d.oy + (e.clientY - d.sy) / view.k) / 10) * 10;
      if (!d.moved) { undo.current.push(def); redo.current = []; d.moved = true; }
      setDefState({ nodes: def.nodes.map((n) => (n.id === d.id ? Object.assign({}, n, { x: nx, y: ny }) : n)), flows: def.flows }); touch();
    } else if (d.mode === 'link') { const p = toCanvas(e.clientX, e.clientY); setLink({ from: d.id!, x: p.x, y: p.y }); }
  };
  const onUp = (e: React.MouseEvent, targetId?: string) => {
    const d = drag.current; drag.current = null;
    if (d && d.mode === 'link') {
      setLink(null);
      const to = targetId || (() => { const p = toCanvas(e.clientX, e.clientY); const hit = def.nodes.find((n) => { const s = size(n); return p.x >= (n.x || 0) && p.x <= (n.x || 0) + s.w && p.y >= (n.y || 0) && p.y <= (n.y || 0) + s.h; }); return hit && hit.id; })();
      if (to && to !== d.id && !def.flows.some((f) => f.from === d.id && f.to === to)) {
        const f: WfFlow = { id: newId(def, 'f'), from: d.id!, to };
        setDef({ nodes: def.nodes, flows: def.flows.concat([f]) });
        setSel({ kind: 'flow', id: f.id });
      }
    }
  };
  const onWheel = (e: React.WheelEvent) => {
    const r = svg.current!.getBoundingClientRect();
    const k = Math.max(0.3, Math.min(2.5, view.k * (e.deltaY < 0 ? 1.1 : 0.9)));
    const mx = e.clientX - r.left; const my = e.clientY - r.top;
    setView({ k, x: mx - (mx - view.x) * (k / view.k), y: my - (my - view.y) * (k / view.k) });
  };
  const fit = () => {
    if (!def.nodes.length || !svg.current) return;
    const xs = def.nodes.map((n) => n.x || 0); const ys = def.nodes.map((n) => n.y || 0);
    const minX = Math.min(...xs) - 40; const minY = Math.min(...ys) - 60; const maxX = Math.max(...def.nodes.map((n) => (n.x || 0) + size(n).w)) + 40; const maxY = Math.max(...def.nodes.map((n) => (n.y || 0) + size(n).h)) + 60;
    const k = Math.max(0.3, Math.min(1.4, Math.min(svg.current.clientWidth / (maxX - minX), svg.current.clientHeight / (maxY - minY))));
    setView({ k, x: -minX * k + (svg.current.clientWidth - (maxX - minX) * k) / 2, y: -minY * k + (svg.current.clientHeight - (maxY - minY) * k) / 2 });
  };

  const selNode = sel && sel.kind === 'node' ? def.nodes.find((n) => n.id === sel.id) : null;
  const selFlow = sel && sel.kind === 'flow' ? def.flows.find((f) => f.id === sel.id) : null;
  const updNode = (patch: Partial<WfNode>) => selNode && setDef({ nodes: def.nodes.map((n) => (n.id === selNode.id ? Object.assign({}, n, patch) : n)), flows: def.flows });
  const updFlow = (patch: Partial<WfFlow>) => selFlow && setDef({ nodes: def.nodes, flows: def.flows.map((f) => (f.id === selFlow.id ? Object.assign({}, f, patch) : (patch.isDefault && f.from === selFlow.from ? Object.assign({}, f, { isDefault: false }) : f))) });

  const flowPath = (f: WfFlow) => {
    const a = def.nodes.find((n) => n.id === f.from); const b = def.nodes.find((n) => n.id === f.to);
    if (!a || !b) return null;
    const sa = size(a); const sb = size(b);
    const ax = (a.x || 0) + sa.w; const ay = (a.y || 0) + sa.h / 2;
    let bx = b.x || 0; let by = (b.y || 0) + sb.h / 2;
    let d: string;
    if (bx > ax + 20) { const mx = (ax + bx) / 2; d = 'M' + ax + ',' + ay + ' C' + mx + ',' + ay + ' ' + mx + ',' + by + ' ' + bx + ',' + by; }
    else { // backwards (loop): route above
      bx = (b.x || 0) + sb.w / 2; by = b.y || 0;
      const top = Math.min(a.y || 0, b.y || 0) - 50;
      d = 'M' + (ax - sa.w / 2) + ',' + (a.y || 0) + ' C' + (ax - sa.w / 2) + ',' + top + ' ' + bx + ',' + top + ' ' + bx + ',' + by;
    }
    return { d, lx: (ax + bx) / 2, ly: (ay + by) / 2 - 8 };
  };

  const steps = orderedSteps(def);
  const chain = steps.filter((n) => ['start', 'end', 'exclusive', 'parallel'].indexOf(n.type) < 0).map((n) => n.name || n.id);
  const counts = { tasks: def.nodes.filter((n) => ['activity', 'script', 'assign', 'timer', 'event'].indexOf(n.type) >= 0).length, gateways: def.nodes.filter((n) => n.type === 'exclusive' || n.type === 'parallel').length, events: def.nodes.filter((n) => n.type === 'start' || n.type === 'end' || n.type === 'event').length, flows: def.flows.length };
  const actOf = (code?: string) => (code && activities.data ? activities.data.items.find((x) => x.code === code) : undefined);
  const stepKind = (n: WfNode) => (n.type === 'activity' ? ((actOf(n.ref) || { type: '' }).type === 'process' ? 'Sub Process' : 'Service Task') : n.type === 'script' ? 'Script Task' : n.type === 'exclusive' ? 'Decision' : n.type === 'parallel' ? 'Parallel' : n.type === 'assign' ? 'Data' : n.type === 'timer' ? 'Timer' : n.type === 'event' ? 'Event' : n.type === 'decision' ? 'Business Rule' : n.type === 'task' ? ((n.kind || 'approval') === 'approval' ? 'Approval' : 'User Task') : n.type === 'start' ? 'Start' : 'End');
  const stepOk = (n: WfNode) => !problems.some((pr) => pr.indexOf(n.name || n.id) === 0) && ((n.type !== 'activity' && n.type !== 'script' && n.type !== 'event' && n.type !== 'decision') || !!n.ref) && (n.type !== 'task' || /^(role|user):\S+$/.test(n.assignee || ''));
  const vars = workflowVars(def);
  // The names conditions and mappings may use: the workflow's variables (written by steps, results of activities,
  // the run input) and the user who started it.
  const wfFields: ExprField[] = (() => {
    const names: string[] = [];
    const add = (n?: string) => { if (n && names.indexOf(n) < 0) names.push(n); };
    vars.forEach((v) => add(v.name));
    Object.keys(input && typeof input === 'object' ? input : {}).forEach(add);
    def.nodes.forEach((n) => { if (n.type === 'activity' && !n.output) { const a = (activities.data ? activities.data.items : []).find((x) => x.code === n.ref); if (a) (a.outputArgs || []).forEach((x) => add(x.name)); } });
    const out = names.map((n): ExprField => ({ path: 'vars.' + n, label: n, type: 'any' }));
    // A user task's answer: its output variable (or task) holds decision (approved / rejected), comment and by.
    def.nodes.filter((n) => n.type === 'task').forEach((n) => {
      const base = 'vars.' + (n.output || 'task'); const who = n.name || n.id;
      out.push({ path: base + '.decision', label: 'answer to ' + who + ' (approved / rejected)', type: 'text' }, { path: base + '.comment', label: 'comment on ' + who, type: 'text' }, { path: base + '.by', label: 'who answered ' + who, type: 'text' });
    });
    return out.concat([{ path: 'currentUser', label: 'user who started it', type: 'text' }]);
  })();
  const unconfigured = def.nodes.filter((n) => (n.type === 'activity' || n.type === 'script' || n.type === 'event' || n.type === 'decision') && !n.ref).length;
  const badConditions = def.flows.filter((f) => f.condition && expr.validate(String(f.condition))).length;
  // Mini map: all steps scaled into a small box; a click moves the view there.
  const mm = (() => {
    if (!def.nodes.length) return null;
    const minX = Math.min(...def.nodes.map((n) => n.x || 0)) - 20; const minY = Math.min(...def.nodes.map((n) => n.y || 0)) - 20;
    const maxX = Math.max(...def.nodes.map((n) => (n.x || 0) + size(n).w)) + 20; const maxY = Math.max(...def.nodes.map((n) => (n.y || 0) + size(n).h)) + 20;
    const W = 200; const H = 110; const k = Math.min(W / (maxX - minX), H / (maxY - minY));
    return { minX, minY, k, W, H };
  })();

  const renderProps = () => {
    if (selNode) {
      const a0 = selNode.type === 'activity' ? actOf(selNode.ref) : undefined;
      const d0 = selNode.type === 'decision' && decisions.data ? decisions.data.items.find((x) => x.code === selNode.ref) : undefined;
      return (
        <React.Fragment key={'step:' + selNode.id}>
          <div className="props-title"><Icon name={typeInfo(selNode.type).icon} size={18} style={{ color: typeInfo(selNode.type).color }} /><b>{stepKind(selNode)}: {selNode.name || selNode.id}</b><span className="grow" />{!readOnly ? <button className="x" title="Delete step" onClick={del}><Icon name="trash" size={14} /></button> : null}</div>
          <PropSection title="General">
            <PropRow label="Step ID"><Input value={selNode.id} disabled /></PropRow>
            <PropRow label="Name"><Input value={selNode.name || ''} disabled={readOnly} onValue={(v) => updNode({ name: v })} /></PropRow>
            <PropRow label="Type"><Select value={selNode.type} disabled={readOnly} onValue={(v) => updNode({ type: v })} options={NODE_TYPES.map((t) => ({ value: t.type, label: t.label }))} /></PropRow>
            {selNode.type === 'activity' ? <PropRow label="Activity"><Select value={selNode.ref || ''} disabled={readOnly} placeholder="(choose)" onValue={(v) => updNode({ ref: v })} options={(activities.data ? activities.data.items : []).map((x) => ({ value: x.code, label: x.code + ' · ' + x.name }))} /></PropRow> : null}
            {a0 ? <PropRow label="System"><Input value={a0.domain.toUpperCase() + ' · ' + a0.type} disabled /></PropRow> : null}
            {selNode.type === 'script' ? <PropRow label="Script"><Select value={selNode.ref || ''} disabled={readOnly} placeholder="(choose)" onValue={(v) => updNode({ ref: v })} options={(scripts.data ? scripts.data.items : []).map((x) => ({ value: x.code, label: x.code + ' · ' + x.name }))} /></PropRow> : null}
            {selNode.type === 'event' ? <PropRow label="Event"><Input list={'ev' + id} value={selNode.ref || ''} disabled={readOnly} onValue={(v) => updNode({ ref: v })} /><datalist id={'ev' + id}>{(events.data ? events.data.items : []).map((e: any) => <option key={e.code} value={e.code}>{e.name}</option>)}</datalist></PropRow> : null}
            {selNode.type === 'decision' ? <PropRow label="Decision table"><Select value={selNode.ref || ''} disabled={readOnly} placeholder="(choose)" onValue={(v) => updNode({ ref: v })} options={(decisions.data ? decisions.data.items : []).map((x) => ({ value: x.code, label: x.code + ' · ' + x.name }))} /></PropRow> : null}
            {selNode.type === 'task' ? <>
              <PropRow label="Task kind"><Select value={selNode.kind || 'approval'} disabled={readOnly} onValue={(v) => updNode({ kind: v, ref: v === 'activity' ? selNode.ref : undefined })} options={[{ value: 'approval', label: 'Approval (approve / reject)' }, { value: 'manual', label: 'Manual work (confirm done)' }, { value: 'activity', label: 'Execute a Business Activity' }]} /></PropRow>
              {selNode.kind === 'activity' ? <PropRow label="Activity"><Select value={selNode.ref || ''} disabled={readOnly} placeholder="(choose)" onValue={(v) => updNode({ ref: v })} options={(activities.data ? activities.data.items : []).map((x) => ({ value: x.code, label: x.code + ' · ' + x.name }))} /></PropRow> : null}
              <PropRow label="Assignee"><Assignee value={selNode.assignee || ''} disabled={readOnly} roles={people.data ? people.data.roles : []} users={people.data ? people.data.users : []} onValue={(v) => updNode({ assignee: v })} /></PropRow>
              <PropRow label="Task title"><Input value={selNode.title || ''} disabled={readOnly} placeholder={selNode.name || 'Task'} onValue={(v) => updNode({ title: v || undefined })} /></PropRow>
              <PropRow label="Priority"><Select value={selNode.priority || 'normal'} disabled={readOnly} onValue={(v) => updNode({ priority: v === 'normal' ? undefined : v })} options={[{ value: 'low', label: 'Low' }, { value: 'normal', label: 'Normal' }, { value: 'high', label: 'High' }]} /></PropRow>
            </> : null}
            {selNode.type === 'timer' ? <PropRow label="Duration (ms)"><Input value={String(selNode.duration || 0)} disabled={readOnly} onValue={(v) => updNode({ duration: Number(v.replace(/[^0-9]/g, '')) || 0 })} /></PropRow> : null}
            {a0 && a0.description ? <PropRow label="Description"><span className="dim small">{a0.description}</span></PropRow> : null}
          </PropSection>
          {selNode.type === 'activity' || selNode.type === 'script' || selNode.type === 'event' || selNode.type === 'decision' ? (
            <PropSection title="Input / Output Mapping">
              <p className="dim small">What the step receives, built from the workflow's variables. Nothing set: all variables are passed.</p>
              <MapBuilder value={selNode.input} disabled={readOnly} fields={wfFields} addLabel="input" targets={a0 && a0.inputArgs && a0.inputArgs.length ? a0.inputArgs.map((x) => x.name) : undefined} onValue={(v) => updNode({ input: v })} />
              {selNode.type !== 'event' ? <PropRow label="Result variable"><Input value={selNode.output || ''} placeholder="(merge into variables)" disabled={readOnly} onValue={(v) => updNode({ output: v || undefined })} /></PropRow> : null}
            </PropSection>
          ) : null}
          {selNode.type === 'task' ? (
            <PropSection title="Deadline and escalation (SLA)">
              <p className="dim small">Escalation gives the task, with high priority, to someone else when it is not done in time; at the due time it expires and the workflow goes on (task.status is "expired").</p>
              <PropRow label="Escalate after (min)"><Input value={selNode.escalateMinutes ? String(selNode.escalateMinutes) : ''} placeholder="no escalation" disabled={readOnly} onValue={(v) => updNode({ escalateMinutes: Number(v.replace(/[^0-9]/g, '')) || undefined, escalateTo: Number(v.replace(/[^0-9]/g, '')) ? selNode.escalateTo : undefined })} /></PropRow>
              {selNode.escalateMinutes ? <PropRow label="Escalate to"><Assignee value={selNode.escalateTo || ''} disabled={readOnly} roles={people.data ? people.data.roles : []} users={people.data ? people.data.users : []} onValue={(v) => updNode({ escalateTo: v || undefined })} /></PropRow> : null}
              <PropRow label="Due after (min)"><Input value={selNode.dueMinutes ? String(selNode.dueMinutes) : ''} placeholder="no deadline" disabled={readOnly} onValue={(v) => updNode({ dueMinutes: Number(v.replace(/[^0-9]/g, '')) || undefined })} /></PropRow>
              <PropRow label="Result variable"><Input value={selNode.output || ''} placeholder="task" disabled={readOnly} onValue={(v) => updNode({ output: v || undefined })} /></PropRow>
            </PropSection>
          ) : null}
          {selNode.type === 'assign' ? <PropSection title="Assignments"><MapBuilder value={selNode.assign} disabled={readOnly} fields={wfFields} addLabel="variable" onValue={(v) => updNode({ assign: v || {} })} /></PropSection> : null}
          {selNode.type === 'notify' ? (
            <PropSection title="Message">
              <p className="dim small">An inbox message in the App Runtime and the IDE. Use + value to put a workflow variable into the title or the text.</p>
              <PropRow label="Recipients"><Recipients value={selNode.recipients || []} disabled={readOnly} roles={people.data ? people.data.roles : []} users={people.data ? people.data.users : []} onValue={(v) => updNode({ recipients: v })} /></PropRow>
              <Field label="Title"><TemplateBuilder value={selNode.title || ''} fields={wfFields} disabled={readOnly} placeholder="Order approved" onValue={(v) => updNode({ title: v })} /></Field>
              <Field label="Text"><TemplateBuilder value={typeof selNode.body === 'string' ? selNode.body : ''} fields={wfFields} disabled={readOnly} placeholder="message text" onValue={(v) => updNode({ body: v || undefined })} /></Field>
              <PropRow label="Result variable"><Input value={selNode.output || ''} placeholder="(none: number of users told)" disabled={readOnly} onValue={(v) => updNode({ output: v || undefined })} /></PropRow>
            </PropSection>
          ) : null}
          {selNode.type === 'loop' ? (
            <PropSection title="Loop">
              <p className="dim small">The body flow runs the steps of one round and comes back to the loop; the default flow (done) leaves it.</p>
              <PropRow label="Repeat"><Select value={selNode.mode || 'each'} disabled={readOnly} onValue={(v) => updNode({ mode: v })} options={[{ value: 'each', label: 'For each item of a list' }, { value: 'while', label: 'While a condition holds' }]} /></PropRow>
              {(selNode.mode || 'each') === 'each' ? <>
                <Field label="List" hint="An expression giving a list, e.g. vars.lines"><ExprBuilder kind="value" fields={wfFields} value={selNode.items || ''} disabled={readOnly} onValue={(v) => updNode({ items: v })} /></Field>
                <PropRow label="Item variable"><Input value={selNode.as || ''} placeholder="item" disabled={readOnly} onValue={(v) => updNode({ as: v.replace(/[^A-Za-z0-9_]/g, '') || undefined })} /></PropRow>
              </> : <Field label="Condition"><ExprBuilder kind="condition" fields={wfFields} value={selNode.condition || ''} disabled={readOnly} onValue={(v) => updNode({ condition: v })} /></Field>}
              <PropRow label="At most (rounds)"><Input value={selNode.max ? String(selNode.max) : ''} placeholder="1000" disabled={readOnly} onValue={(v) => updNode({ max: Math.min(10000, Number(v.replace(/[^0-9]/g, '')) || 0) || undefined })} /></PropRow>
            </PropSection>
          ) : null}
          {selNode.type === 'http' ? (
            <PropSection title="HTTP Call">
              <p className="dim small">Only this computer or the allowed networks, by IP address. The answer is kept as {'{ status, body }'}; an error status fails the step unless allowed.</p>
              <PropRow label="Method"><Select value={selNode.method || 'GET'} disabled={readOnly} onValue={(v) => updNode({ method: v })} options={['GET', 'POST', 'PUT', 'DELETE']} /></PropRow>
              <Field label="Address" hint="e.g. http://192.168.1.20/api/lots/ then + value for the lot"><TemplateBuilder value={selNode.url || ''} fields={wfFields} disabled={readOnly} placeholder="http://" onValue={(v) => updNode({ url: v })} /></Field>
              {selNode.method && selNode.method !== 'GET' ? <><div className="dim small">Body (JSON fields from expressions)</div><MapBuilder value={selNode.body as any} disabled={readOnly} fields={wfFields} addLabel="field" onValue={(v) => updNode({ body: v })} /></> : null}
              <PropRow label="Result variable"><Input value={selNode.output || ''} placeholder="http" disabled={readOnly} onValue={(v) => updNode({ output: v || undefined })} /></PropRow>
              <label className="check"><input type="checkbox" checked={!!selNode.acceptErrors} disabled={readOnly} onChange={(e) => updNode({ acceptErrors: e.target.checked || undefined })} />Go on when the service answers with an error status</label>
            </PropSection>
          ) : null}
          {selNode.type === 'ai' ? (
            <PropSection title="AI Task">
              <p className="dim small">Asked of the local AI model (Settings › Parameters › AI Gateway); the user the workflow runs for needs ai.use.</p>
              <Field label="Request"><TemplateBuilder value={selNode.prompt || ''} fields={wfFields} disabled={readOnly} placeholder="Summarise this order in one sentence:" onValue={(v) => updNode({ prompt: v })} /></Field>
              <Field label="Instructions (optional)"><Input value={selNode.system || ''} disabled={readOnly} placeholder="Answer briefly." onValue={(v) => updNode({ system: v || undefined })} /></Field>
              <PropRow label="Result variable"><Input value={selNode.output || ''} placeholder="answer" disabled={readOnly} onValue={(v) => updNode({ output: v || undefined })} /></PropRow>
            </PropSection>
          ) : null}
          {selNode.type === 'data' ? (
            <PropSection title="Data">
              <p className="dim small">Works on a business table directly, with the permissions of the user the workflow runs for.</p>
              <PropRow label="Do"><Select value={selNode.op || 'insert'} disabled={readOnly} onValue={(v) => updNode({ op: v })} options={[{ value: 'insert', label: 'Add a row' }, { value: 'update', label: 'Change a row' }, { value: 'delete', label: 'Delete a row' }, { value: 'query', label: 'Find rows' }]} /></PropRow>
              <PropRow label="Table"><Select value={selNode.table || ''} disabled={readOnly} placeholder="(choose)" onValue={(v) => updNode({ table: v })} options={(dataTables.data || []).map((t) => t.name)} /></PropRow>
              {selNode.op === 'update' || selNode.op === 'delete' ? <Field label="Key of the row" hint="An expression, e.g. vars.order.id"><ExprBuilder kind="value" fields={wfFields} value={selNode.key || ''} disabled={readOnly} onValue={(v) => updNode({ key: v })} /></Field> : null}
              {selNode.op === 'insert' || selNode.op === 'update' || !selNode.op ? <><div className="dim small">Values</div><MapBuilder value={selNode.values} disabled={readOnly} fields={wfFields} addLabel="column" onValue={(v) => updNode({ values: v || {} })} /></> : null}
              {selNode.op === 'query' ? <><div className="dim small">Rows where the column equals</div><MapBuilder value={(selNode.filters || []).reduce((o: Record<string, string>, f) => { o[f.column] = f.value; return o; }, {})} disabled={readOnly} fields={wfFields} addLabel="column" onValue={(v) => updNode({ filters: Object.keys(v || {}).map((k) => ({ column: k, value: (v as any)[k] })) })} />
                <PropRow label="At most"><Input value={selNode.limit ? String(selNode.limit) : ''} placeholder="100" disabled={readOnly} onValue={(v) => updNode({ limit: Number(v.replace(/[^0-9]/g, '')) || undefined })} /></PropRow></> : null}
              <PropRow label="Result variable"><Input value={selNode.output || ''} placeholder="(none)" disabled={readOnly} onValue={(v) => updNode({ output: v || undefined })} /></PropRow>
            </PropSection>
          ) : null}
          {selNode.type === 'wait' ? (
            <PropSection title="Wait for Event">
              <p className="dim small">The workflow waits here until the event arrives (and the condition holds) or the time is up; then the error flow or on error applies.</p>
              <PropRow label="Event"><Input list={'evw' + id} value={selNode.event || ''} disabled={readOnly} onValue={(v) => updNode({ event: v })} /><datalist id={'evw' + id}>{(events.data ? events.data.items : []).map((e: any) => <option key={e.code} value={e.code}>{e.name}</option>)}</datalist></PropRow>
              <Field label="Condition (optional)" hint="Wait only for the events that meet it"><ExprBuilder kind="condition" fields={wfFields} value={selNode.condition || ''} disabled={readOnly} onValue={(v) => updNode({ condition: v || undefined })} /></Field>
              <PropRow label="At most (seconds)"><Input value={String(selNode.timeoutSec || 300)} disabled={readOnly} onValue={(v) => updNode({ timeoutSec: Math.min(86400, Math.max(1, Number(v.replace(/[^0-9]/g, '')) || 300)) })} /></PropRow>
              <PropRow label="Result variable"><Input value={selNode.output || ''} placeholder="event" disabled={readOnly} onValue={(v) => updNode({ output: v || undefined })} /></PropRow>
            </PropSection>
          ) : null}
          {selNode.type === 'error' ? (
            <PropSection title="Error End">
              <p className="dim small">The run ends as failed with this message; + value can put in the error of the step before.</p>
              <Field label="Message"><TemplateBuilder value={selNode.message || ''} fields={wfFields.concat([{ path: 'vars.lastError', label: 'error of the step before', type: 'text' }])} disabled={readOnly} onValue={(v) => updNode({ message: v })} /></Field>
            </PropSection>
          ) : null}
          {selNode.type === 'activity' || selNode.type === 'script' || selNode.type === 'decision' || selNode.type === 'notify' || selNode.type === 'http' || selNode.type === 'ai' || selNode.type === 'data' || selNode.type === 'wait' ? (
            <PropSection title="Execution">
              {selNode.type === 'activity' || selNode.type === 'script' ? <PropRow label="Retries (0-10)"><Input value={String(selNode.retries || 0)} disabled={readOnly} onValue={(v) => updNode({ retries: Math.min(10, Number(v.replace(/[^0-9]/g, '')) || 0) })} /></PropRow> : null}
              <PropRow label="On error"><Select value={selNode.onError || 'fail'} disabled={readOnly} onValue={(v) => updNode({ onError: v === 'fail' ? undefined : v })} options={[{ value: 'fail', label: 'Fail the workflow' }, { value: 'continue', label: 'Continue (sets lastError)' }, { value: 'path', label: 'Take the error flow (sets lastError)' }]} /></PropRow>
            </PropSection>
          ) : null}
          {['activity', 'script', 'decision', 'task', 'http', 'ai', 'data', 'wait'].indexOf(selNode.type) >= 0 ? <PropSection title="Simulation result (mock)" open={false}><JsonBox rows={4} value={mocks[selNode.id] || {}} onValue={(v) => setMocks(Object.assign({}, mocks, { [selNode.id]: v }))} /></PropSection> : null}
          {a0 ? <Btn small icon="zap" onClick={() => ws.open('activity', a0.id, a0.code, 'zap')}>Open activity</Btn> : null}
          {d0 ? <Btn small icon="table" onClick={() => ws.open('resource', d0.id, d0.code, 'table')}>Open decision table</Btn> : null}
        </React.Fragment>
      );
    }
    if (selFlow) {
      return (
        <React.Fragment key="workflow">
          <div className="props-title"><Icon name="route" size={18} className="c-blue" /><b>Sequence Flow</b><span className="grow" />{!readOnly ? <button className="x" title="Delete flow" onClick={del}><Icon name="trash" size={14} /></button> : null}</div>
          <PropSection title="General">
            <PropRow label="From"><Input value={selFlow.from} disabled /></PropRow>
            <PropRow label="To"><Input value={selFlow.to} disabled /></PropRow>
            <Field label="Condition" hint="After a Decision step: this path is taken when the condition holds"><ExprBuilder kind="condition" fields={wfFields} value={selFlow.condition || ''} disabled={readOnly || !!selFlow.isDefault} placeholder={selFlow.isDefault ? 'default path' : 'none'} onValue={(v) => updFlow({ condition: v || undefined })} /></Field>
            {selFlow.condition && expr.validate(selFlow.condition) ? <ErrorBox error={expr.validate(selFlow.condition) as string} /> : null}
            <label className="check"><input type="checkbox" checked={!!selFlow.isDefault} disabled={readOnly} onChange={(e) => updFlow({ isDefault: e.target.checked || undefined, condition: e.target.checked ? undefined : selFlow.condition })} />Default flow (taken when no condition matches; after a loop: leaves the loop)</label>
            <label className="check"><input type="checkbox" checked={!!selFlow.isError} disabled={readOnly} onChange={(e) => updFlow({ isError: e.target.checked || undefined, isDefault: e.target.checked ? undefined : selFlow.isDefault, condition: e.target.checked ? undefined : selFlow.condition })} />Error flow (taken when the step fails and its on error is "path")</label>
          </PropSection>
        </React.Fragment>
      );
    }
    return (
      <>
        <div className="props-title"><Icon name="workflow" size={18} className="c-orange" /><b>Process Properties</b></div>
        <PropSection title="Basic Information">
          <PropRow label="Name"><Input value={meta.name} disabled={readOnly} onValue={(v) => { setMetaState(Object.assign({}, meta, { name: v })); touch(); }} /></PropRow>
          <PropRow label="Code"><Input value={wf.code} disabled /></PropRow>
          <PropRow label="Category"><Select value={meta.domain} disabled={readOnly} onValue={(v) => { setMetaState(Object.assign({}, meta, { domain: v })); touch(); }} options={DOMAINS.map((d) => ({ value: d, label: d.toUpperCase() }))} /></PropRow>
          <PropRow label="Project"><Select value={meta.projectId || ''} disabled={readOnly} placeholder="(none)" onValue={(v) => { setMetaState(Object.assign({}, meta, { projectId: Number(v) || null })); touch(); }} options={(projects.data ? projects.data.items : []).map((pp) => ({ value: String(pp.id), label: pp.code }))} /></PropRow>
          <PropRow label="Version"><Input value={'v' + wf.version} disabled /></PropRow>
          <PropRow label="Status"><Badge status={wf.projectStatus === 'deployed' ? 'deployed' : 'pending'}>{wf.projectStatus === 'deployed' ? 'Active' : 'In Development'}</Badge></PropRow>
        </PropSection>
        <PropSection title="Execution">
          <PropRow label="Execution Mode"><Input value="Asynchronous (ECU)" disabled /></PropRow>
          <PropRow label="Timeout (ms)"><Input value={meta.timeoutMs} disabled={readOnly} placeholder="server default" onValue={(v) => { setMetaState(Object.assign({}, meta, { timeoutMs: v.replace(/[^0-9]/g, '') })); touch(); }} /></PropRow>
        </PropSection>
        <PropSection title="Variables" count={vars.length} open={false}>{vars.map((v) => <div key={v.name + v.how} className="list-row"><b>{v.name}</b><span className={v.how === 'write' ? 'c-green' : 'c-blue'}>{v.how}</span><span className="dim ellipsis">{v.where}</span></div>)}{!vars.length ? <div className="dim small">No variables used yet.</div> : null}</PropSection>
        <PropSection title="Description" open={false}><textarea rows={3} value={meta.description} disabled={readOnly} onChange={(e) => { setMetaState(Object.assign({}, meta, { description: e.target.value })); touch(); }} /></PropSection>
      </>
    );
  };

  const designTab = (
    <div className="wf-design">
      <HeroCard icon="workflow" color="orange" title={meta.name + ' (' + wf.code + ')'} subtitle={chain.length ? chain.slice(0, 7).join(' → ') + (chain.length > 7 ? ' → …' : '') : meta.description || 'Add steps from Workflow Tools'} domain={meta.domain} />
      <div className="wf-layout">
        <div className="canvas-wrap" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { const t = e.dataTransfer.getData('text/wf-node'); if (t) addNode(t, toCanvas(e.clientX, e.clientY)); }}>
          <svg ref={svg} className="wf-canvas" onMouseDown={(e) => onDown(e)} onMouseMove={onMove} onMouseUp={(e) => onUp(e)} onMouseLeave={() => { drag.current = null; setLink(null); }} onWheel={onWheel}>
            <defs>
              <pattern id={'grid' + id} width={20 * view.k} height={20 * view.k} patternUnits="userSpaceOnUse" x={view.x} y={view.y}><circle cx="1" cy="1" r="1" fill="#1b3a66" /></pattern>
              <marker id={'arrow' + id} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#3ad6ff" /></marker>
              <marker id={'arrowOn' + id} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#22d36b" /></marker>
              <filter id={'glow' + id} x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="3" result="b" /><feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge></filter>
            </defs>
            <rect width="100%" height="100%" fill={'url(#grid' + id + ')'} />
            <g transform={'translate(' + view.x + ',' + view.y + ') scale(' + view.k + ')'}>
              {def.flows.map((f) => {
                const pth = flowPath(f); if (!pth) return null;
                const on = visited.has(f.from) && visited.has(f.to);
                const isSel = sel && sel.kind === 'flow' && sel.id === f.id;
                const label = f.isError ? 'error' : f.isDefault ? ((def.nodes.find((x) => x.id === f.from) || { type: '' }).type === 'loop' ? 'done' : 'default') : f.condition ? (f.condition.length > 28 ? f.condition.slice(0, 26) + '…' : f.condition) : '';
                return (
                  <g key={f.id} className={'wf-flow' + (isSel ? ' sel' : '') + (on ? ' on' : '') + (f.isDefault ? ' def' : '') + (f.isError ? ' err' : '')} onMouseDown={(e) => { e.stopPropagation(); setSel({ kind: 'flow', id: f.id }); }}>
                    <path d={pth.d} className="hit" />
                    <path d={pth.d} className="line" markerEnd={'url(#' + (on ? 'arrowOn' : 'arrow') + id + ')'} />
                    {label ? <text x={pth.lx} y={pth.ly} className={'flow-label' + (f.isDefault ? ' def' : '') + (f.isError ? ' err' : '')} textAnchor="middle">{label}</text> : null}
                  </g>
                );
              })}
              {link ? (() => { const a0 = def.nodes.find((n) => n.id === link.from)!; const c = center(a0); return <line x1={c.x + size(a0).w / 2} y1={c.y} x2={link.x} y2={link.y} className="link-preview" />; })() : null}
              {def.nodes.map((n) => {
                const info = typeInfo(n.type); const sz = size(n);
                const cls = 'wf-node t-' + n.type + (sel && sel.kind === 'node' && sel.id === n.id ? ' sel' : '') + (visited.has(n.id) ? ' visited' : '') + (current.has(n.id) ? ' current' : '') + (failedNode === n.id ? ' failed' : '');
                const fill = { fill: info.color + '30', stroke: info.color };
                return (
                  <g key={n.id} className={cls} transform={'translate(' + (n.x || 0) + ',' + (n.y || 0) + ')'} onMouseDown={(e) => onDown(e, n.id)} onMouseUp={(e) => { e.stopPropagation(); onUp(e, n.id); }}>
                    {n.type === 'start' || n.type === 'end' || n.type === 'error' ? <circle cx={sz.w / 2} cy={sz.h / 2} r={sz.w / 2} className="shape" style={fill} strokeWidth={n.type === 'end' || n.type === 'error' ? 4 : 2.5} filter={'url(#glow' + id + ')'} />
                      : n.type === 'exclusive' || n.type === 'parallel' ? <rect x={sz.w / 2 - 21} y={sz.h / 2 - 21} width={42} height={42} transform={'rotate(45 ' + sz.w / 2 + ' ' + sz.h / 2 + ')'} className="shape" style={fill} strokeWidth={2.5} rx={4} filter={'url(#glow' + id + ')'} />
                        : <rect width={sz.w} height={sz.h} rx={10} className="shape" style={fill} strokeWidth={2} filter={'url(#glow' + id + ')'} />}
                    {n.type === 'start' || n.type === 'end' || n.type === 'error' || n.type === 'exclusive' || n.type === 'parallel' ? (
                      <>
                        <foreignObject x={sz.w / 2 - 10} y={sz.h / 2 - 10} width={20} height={20}><div className="ico" style={{ color: info.color }}><Icon name={n.type === 'parallel' ? 'plus' : n.type === 'exclusive' ? 'x' : info.icon} size={18} /></div></foreignObject>
                        <text x={sz.w / 2} y={sz.h + 16} textAnchor="middle" className="node-label">{n.name || n.id}</text>
                      </>
                    ) : (
                      <>
                        <foreignObject x={10} y={sz.h / 2 - 11} width={22} height={22}><div className="ico" style={{ color: '#fff' }}><Icon name={info.icon} size={20} /></div></foreignObject>
                        <text x={40} y={sz.h / 2 - 3} className="node-title">{(n.name || n.id).length > 17 ? (n.name || n.id).slice(0, 16) + '…' : (n.name || n.id)}</text>
                        <text x={40} y={sz.h / 2 + 13} className="node-sub">{n.type === 'timer' ? (n.duration || 0) + ' ms' : n.type === 'assign' ? Object.keys(n.assign || {}).length + ' assignment(s)' : n.type === 'task' ? n.assignee || '(not set)' : n.ref || '(not set)'}</text>
                      </>
                    )}
                    {n.type !== 'end' && n.type !== 'error' && !readOnly ? <circle className="port" cx={sz.w + 2} cy={sz.h / 2} r={6} onMouseDown={(e) => onDown(e, n.id, true)} /> : null}
                  </g>
                );
              })}
            </g>
          </svg>
          <div className="zoom-bar">
            <button title="Fit" onClick={fit}><Icon name="fullscreen" size={14} /></button>
            <button title="Zoom out" onClick={() => zoom(0.85)}><Icon name="zoomOut" size={14} /></button>
            <span>{Math.round(view.k * 100)}%</span>
            <button title="Zoom in" onClick={() => zoom(1.18)}><Icon name="zoomIn" size={14} /></button>
          </div>
          {!def.nodes.length ? <div className="canvas-empty"><Empty icon="workflow">Add a Start step from Workflow Tools to begin.</Empty></div> : null}
        </div>
        <aside className="props-panel">{renderProps()}</aside>
      </div>
      <div className="wf-bottom-row">
        <div className="wf-bottom">
          <Tabs value={bottom} onChange={setBottom} tabs={[{ id: 'problems', label: 'Process Validation' + (problems.length ? ' (' + problems.length + ')' : '') }, { id: 'sim', label: 'Simulation Log' }, { id: 'run', label: 'Execution Log' }, { id: 'input', label: 'Run Input' }]} />
          <div className="bottom-body">
            {bottom === 'problems' ? (
              <div className="console">
                {problems.map((pr, i) => <div key={i} className="log-line warn"><span className="lv warn">!</span><span className="msg">{pr}</span></div>)}
                {!problems.length ? (
                  <div className="valid-list">
                    <div><Icon name="checkCircle" size={15} className="c-green" />Process structure: run Validate to check it with Eagle Engine.</div>
                    <div><Icon name={unconfigured ? 'alert' : 'checkCircle'} size={15} className={unconfigured ? 'c-yellow' : 'c-green'} />{unconfigured ? unconfigured + ' task(s) are not configured.' : 'All tasks are configured.'}</div>
                    <div><Icon name={badConditions ? 'alert' : 'checkCircle'} size={15} className={badConditions ? 'c-yellow' : 'c-green'} />{badConditions ? badConditions + ' gateway condition(s) are invalid.' : 'All gateway conditions are valid.'}</div>
                  </div>
                ) : null}
              </div>
            ) : null}
            {bottom === 'input' ? <div className="pad"><p className="dim small">Initial workflow variables for Run and Simulate.</p><JsonBox rows={5} value={input} onValue={setInput} /></div> : null}
            {bottom === 'run' ? <ExecutionView exec={exec} title="Eagle Engine run" /> : null}
            {bottom === 'sim' ? (sim ? (
              <div className="console">
                {sim.error ? <div className="log-line error"><span className="lv error">Error</span><span className="msg">{sim.error}</span></div> : <div className="log-line success"><span className="lv success">OK</span><span className="msg">Path: {sim.path.join(' → ')}</span></div>}
                {sim.log.map((l, i) => <div key={i} className="log-line"><span className="lv info">{i + 1}</span><span className="msg">{l}</span></div>)}
                <div className="log-line"><span className="lv info">vars</span><span className="msg mono">{JSON.stringify(sim.vars)}</span></div>
              </div>
            ) : <div className="dim pad">Simulate walks the workflow here without running anything: activity and script steps return the mock result set in their properties.</div>) : null}
          </div>
        </div>
        <section className="wf-steps">
          <header><b>Process Steps</b><span className="grow" /><small className="dim">{steps.length}</small></header>
          <div className="var-body">
            <table className="grid-table hover">
              <thead><tr><th>#</th><th>Step Name</th><th>Type</th><th>Activity / Target</th><th>Status</th></tr></thead>
              <tbody>{steps.map((n, i) => <tr key={n.id} className={'clickable' + (sel && sel.id === n.id ? ' on' : '')} onClick={() => setSel({ kind: 'node', id: n.id })}><td className="dim">{i + 1}</td><td>{n.name || n.id}</td><td className="dim">{stepKind(n)}</td><td className="mono">{n.ref || (n.type === 'exclusive' ? def.flows.filter((f) => f.from === n.id && f.condition).length + ' condition(s)' : '-')}</td><td>{visited.has(n.id) ? <Icon name="checkCircle" size={15} className="c-green" /> : stepOk(n) ? <Icon name="check" size={15} className="c-blue" /> : <Icon name="alert" size={15} className="c-yellow" />}</td></tr>)}</tbody>
            </table>
          </div>
        </section>
        <section className="wf-info">
          <header><b>Process Information</b></header>
          <div className="info-grid">
            <span><Icon name="gear" size={14} />Tasks</span><b>{counts.tasks}</b>
            <span><Icon name="diamond" size={14} />Gateways</span><b>{counts.gateways}</b>
            <span><Icon name="bell" size={14} />Events</span><b>{counts.events}</b>
            <span><Icon name="route" size={14} />Sequence Flows</span><b>{counts.flows}</b>
          </div>
          {mm ? (
            <svg className="minimap" width={mm.W} height={mm.H} onClick={(e) => { if (!svg.current) return; const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect(); const cx = (e.clientX - r.left) / mm.k + mm.minX; const cy = (e.clientY - r.top) / mm.k + mm.minY; setView({ k: view.k, x: svg.current.clientWidth / 2 - cx * view.k, y: svg.current.clientHeight / 2 - cy * view.k }); }}>
              {def.flows.map((f) => { const a0 = def.nodes.find((n) => n.id === f.from); const b0 = def.nodes.find((n) => n.id === f.to); if (!a0 || !b0) return null; const ca = center(a0); const cb = center(b0); return <line key={f.id} x1={(ca.x - mm.minX) * mm.k} y1={(ca.y - mm.minY) * mm.k} x2={(cb.x - mm.minX) * mm.k} y2={(cb.y - mm.minY) * mm.k} stroke="#2f6fb8" strokeWidth={1} />; })}
              {def.nodes.map((n) => { const sz = size(n); return <rect key={n.id} x={((n.x || 0) - mm.minX) * mm.k} y={((n.y || 0) - mm.minY) * mm.k} width={Math.max(3, sz.w * mm.k)} height={Math.max(3, sz.h * mm.k)} rx={2} fill={typeInfo(n.type).color} opacity={visited.has(n.id) ? 1 : 0.75} />; })}
              {svg.current ? <rect className="mm-view" x={(-view.x / view.k - mm.minX) * mm.k} y={(-view.y / view.k - mm.minY) * mm.k} width={svg.current.clientWidth / view.k * mm.k} height={svg.current.clientHeight / view.k * mm.k} /> : null}
            </svg>
          ) : null}
        </section>
      </div>
    </div>
  );

  return (
    <div className="designer">
      <div className="designer-head">
        <Icon name="workflow" size={22} className="c-orange" />
        <div className="title"><b>Workflow: {meta.name} ({wf.code})</b><small>{def.nodes.length} steps · {def.flows.length} flows · v{wf.version}{wf.projectCode ? ' · ' + wf.projectCode + ' (' + wf.projectStatus + ')' : ''}{wf.packageName ? ' · package ' + wf.packageName : ''}</small></div>
        {readOnly ? <Badge status="disabled">Read-only</Badge> : null}
        {dirty ? <Badge status="pending">Unsaved</Badge> : null}
        <span className="grow" />
        <Btn small icon="undo" disabled={readOnly || !undo.current.length} onClick={doUndo} title="Undo (Ctrl+Z)" />
        <Btn small icon="redo" disabled={readOnly || !redo.current.length} onClick={doRedo} title="Redo (Ctrl+Y)" />
        <Btn small icon="grid" disabled={readOnly} onClick={() => { setDef(autoLayout(def)); setTimeout(fit, 50); }}>Auto layout</Btn>
        <Btn small icon="expand" onClick={fit}>Fit</Btn>
        <Btn small icon="check" onClick={() => validate()}>Validate</Btn>
        <Btn small icon="test" onClick={runSim} title="Dry run with mocked step results">Simulate</Btn>
        <Btn small icon="play" kind="success" busy={busy === 'Run'} onClick={runServer}>Run</Btn>
        <Btn small icon="history" onClick={() => setVersions(true)}>Versions</Btn>
        <Btn small icon="save" kind="primary" busy={busy === 'Save'} disabled={readOnly || !dirty} onClick={save}>Save</Btn>
      </div>
      <div className="sub-tabs"><Tabs value={sub} onChange={setSub} tabs={[{ id: 'design', label: 'Design' }, { id: 'vars', label: 'Variables' }, { id: 'acts', label: 'Activities' }, { id: 'events', label: 'Events' }, { id: 'log', label: 'Log' }]} /></div>
      {sub === 'design' ? designTab : null}
      {sub === 'vars' ? (
        <div className="pad scroll">
          <table className="grid-table"><thead><tr><th>Variable</th><th>Use</th><th>Where</th></tr></thead><tbody>{vars.map((v) => <tr key={v.name + v.how + v.where}><td className="mono">{v.name}</td><td>{v.how}</td><td className="dim">{v.where}</td></tr>)}{!vars.length ? <tr><td colSpan={3} className="dim">Variables come from the run input, step results and assignments.</td></tr> : null}</tbody></table>
          <h4>Run input</h4><JsonBox rows={6} value={input} onValue={setInput} />
        </div>
      ) : null}
      {sub === 'acts' ? (
        <div className="pad scroll"><table className="grid-table hover"><thead><tr><th>Step</th><th>Business Activity</th><th>Type</th><th>Domain</th><th>Project</th></tr></thead>
          <tbody>{def.nodes.filter((n) => n.type === 'activity' || n.type === 'script').map((n) => { const a1 = n.type === 'activity' ? actOf(n.ref) : undefined; return <tr key={n.id} className="clickable" onClick={() => { if (a1) ws.open('activity', a1.id, a1.code, 'zap'); else { setSub('design'); setSel({ kind: 'node', id: n.id }); } }}><td>{n.name || n.id}</td><td className="mono">{n.ref || '(not set)'}</td><td>{a1 ? a1.type : n.type === 'script' ? 'script' : '-'}</td><td>{a1 ? a1.domain.toUpperCase() : '-'}</td><td>{a1 ? a1.projectCode || '-' : '-'}</td></tr>; })}</tbody></table></div>
      ) : null}
      {sub === 'events' ? (
        <div className="pad scroll"><table className="grid-table"><thead><tr><th>Step</th><th>Business Event</th><th>Payload mapping</th></tr></thead>
          <tbody>{def.nodes.filter((n) => n.type === 'event').map((n) => <tr key={n.id}><td>{n.name || n.id}</td><td className="mono">{n.ref || '(not set)'}</td><td className="mono dim">{JSON.stringify(n.input || {})}</td></tr>)}{!def.nodes.some((n) => n.type === 'event') ? <tr><td colSpan={3} className="dim">This workflow publishes no events. Add an Event step from Workflow Tools.</td></tr> : null}</tbody></table></div>
      ) : null}
      {sub === 'log' ? (
        <div className="pad scroll"><table className="grid-table hover"><thead><tr><th>#</th><th>Status</th><th>User</th><th>Started</th><th>Duration</th><th>Error</th></tr></thead>
          <tbody>{(runs.data || []).map((e) => <tr key={e.id} className="clickable" onClick={() => ws.open('debug', e.id, 'Execution #' + e.id, 'bug')}><td>{e.id}</td><td><Badge status={e.status} /></td><td>{e.username}</td><td>{fmtTime(e.startedAt || e.queuedAt)}</td><td>{fmtDur(e.durationMs)}</td><td className="dim">{e.error || ''}</td></tr>)}
            {runs.data && !runs.data.length ? <tr><td colSpan={6} className="dim">No runs yet.</td></tr> : null}</tbody></table></div>
      ) : null}
      {versions ? <VersionsDialog path={'/workflows/' + id} current={wf.version} readOnly={readOnly} onClose={() => setVersions(false)}
        render={(c) => <pre className="code-view">{JSON.stringify(c.definition, null, 2)}</pre>} onRestore={(c) => { if (c.definition) { setDef(c.definition.nodes.some((n: WfNode) => n.x === undefined) ? autoLayout(c.definition) : c.definition); } setVersions(false); }} /> : null}
    </div>
  );
  void tab;
}
