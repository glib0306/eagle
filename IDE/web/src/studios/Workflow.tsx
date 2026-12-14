// Workflow / Process designer. Saves exactly the definition Eagle Engine's workflow engine executes:
// { nodes: [{ id, type, name, ref, input, output, duration, retries, onError, assign, x, y }], flows: [{ id, from, to, condition, isDefault }] }
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { get, put, post, Workflow, WfDef, WfNode, WfFlow, Activity, Script, Project, Execution, runAndWait, errorText } from '../api';
import { Tab, useWs, useLoad, tabId } from '../store';
import { Btn, Field, Input, Select, Badge, Tabs, Loading, ErrorBox, JsonBox, fmtDur, fmtTime, useRun, useSaveKey, DOMAINS, Empty, PropSection, PropRow, HeroCard, useToolbox } from '../ui';
import { Icon } from '@shared/icons';
import { useCommands } from '../kinds';
import { VersionsDialog } from './index';
import { ExecutionView } from './Activity';
import * as expr from '@expression';
import ExprBuilder, { MapBuilder, ExprField } from '../lib/ExprBuilder';

export const NODE_TYPES: { type: string; label: string; icon: string; color: string; desc: string }[] = [
  { type: 'start', label: 'Start', icon: 'play', color: '#22d36b', desc: 'Where the workflow begins (exactly one)' },
  { type: 'activity', label: 'Activity', icon: 'zap', color: '#2f8cff', desc: 'Runs a Business Activity' },
  { type: 'script', label: 'Script', icon: 'code', color: '#22c3a6', desc: 'Runs a Business Script' },
  { type: 'exclusive', label: 'Decision', icon: 'diamond', color: '#f5c518', desc: 'Exclusive gateway: first true condition' },
  { type: 'parallel', label: 'Parallel', icon: 'plus', color: '#ff8a2b', desc: 'Split into branches / join them' },
  { type: 'assign', label: 'Assign', icon: 'edit', color: '#a065ff', desc: 'Sets workflow variables from expressions' },
  { type: 'timer', label: 'Timer', icon: 'clock', color: '#2ad4e6', desc: 'Waits for a duration' },
  { type: 'event', label: 'Event', icon: 'bell', color: '#ff6fb5', desc: 'Publishes a Business Event' },
  { type: 'end', label: 'End', icon: 'check', color: '#22d36b', desc: 'Finishes the workflow' }
];
const typeInfo = (t: string) => NODE_TYPES.find((x) => x.type === t) || NODE_TYPES[1];
// Workflow Tools palette (mockup names) and the engine step each one creates.
const TOOLS: { label: string; icon: string; type: string; name: string; title: string }[] = [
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
  { label: 'Data', icon: 'db', type: 'assign', name: 'Set Data', title: 'Sets workflow variables from expressions' }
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

function size(n: WfNode) { return n.type === 'start' || n.type === 'end' ? { w: 52, h: 52 } : n.type === 'exclusive' || n.type === 'parallel' ? { w: 60, h: 60 } : { w: 160, h: 58 }; }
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
        if (n.type === 'exclusive') {
          const flows = out(id);
          const hit = flows.find((f) => f.condition && !f.isDefault && expr.evaluate(String(f.condition), scope));
          const chosen = hit || flows.find((f) => f.isDefault) || flows.find((f) => !f.condition);
          if (!chosen) throw new Error('Decision ' + label + ': no condition matched and there is no default flow');
          log.push('Decision ' + label + ' → ' + chosen.to + (chosen.condition && hit ? ' (' + chosen.condition + ')' : ' (default)'));
          next.push(chosen.to); continue;
        }
        if (n.type === 'assign') Object.keys(n.assign || {}).forEach((k) => { vars[k] = expr.evaluate(String(n.assign![k]), scope); log.push(label + ': ' + k + ' = ' + JSON.stringify(vars[k])); });
        if (n.type === 'activity' || n.type === 'script') {
          const inp = n.input && Object.keys(n.input).length ? Object.keys(n.input).reduce((o: any, k) => { o[k] = expr.evaluate(String(n.input![k]), scope); return o; }, {}) : Object.assign({}, vars);
          const r = mocks[n.id] !== undefined ? mocks[n.id] : {};
          log.push((n.type === 'activity' ? 'Activity ' : 'Script ') + (n.ref || '?') + ' input ' + JSON.stringify(inp) + ' → mock ' + JSON.stringify(r));
          if (n.output) vars[n.output] = r; else if (r && typeof r === 'object' && !Array.isArray(r)) Object.assign(vars, r);
        }
        if (n.type === 'timer') log.push('Timer ' + label + ' waits ' + n.duration + ' ms (skipped in simulation)');
        if (n.type === 'event') log.push('Event ' + n.ref + ' would be published');
        out(id).forEach((f) => next.push(f.to));
      }
      tokens = next;
    }
  } catch (e: any) { return { path, vars, log, error: e.message }; }
  return { path, vars, log };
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
    setDefState((prev) => { if (prev && !noUndo) { undo.current.push(prev); if (undo.current.length > 100) undo.current.shift(); redo.current = []; } return d; });
    touch();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const doUndo = () => { const p = undo.current.pop(); if (p && def) { redo.current.push(def); setDefState(p); touch(); } };
  const doRedo = () => { const p = redo.current.pop(); if (p && def) { undo.current.push(def); setDefState(p); touch(); } };

  const localCheck = useCallback((d: WfDef) => {
    const errs: string[] = [];
    if (d.nodes.filter((n) => n.type === 'start').length !== 1) errs.push('Workflow needs exactly one start event');
    if (!d.nodes.some((n) => n.type === 'end')) errs.push('Workflow needs at least one end event');
    d.nodes.forEach((n) => {
      if ((n.type === 'activity' || n.type === 'script' || n.type === 'event') && !n.ref) errs.push((n.name || n.id) + ': choose the ' + n.type + ' it runs');
      if (n.type !== 'end' && !d.flows.some((f) => f.from === n.id)) errs.push((n.name || n.id) + ' has no outgoing flow');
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
  useToolbox(() => ({ title: 'Workflow Tools', groups: [{ items: TOOLS.map((t) => ({ icon: t.icon, label: t.label, title: t.title, disabled: !canEditWf, run: () => addToolRef.current(t) })) }] }), [canEditWf]);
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
    setDef({ nodes: def.nodes.concat([n]), flows: def.flows });
    setSel({ kind: 'node', id: n.id });
    return n;
  };
  addToolRef.current = (t) => { if (sub !== 'design') setSub('design'); const n = addNode(t.type); if (n && t.name) { const cnt = def.nodes.filter((x) => (x.name || '').indexOf(t.name) === 0).length; const nm = t.type === 'start' || t.type === 'end' ? t.name : t.name + (cnt ? ' ' + (cnt + 1) : ''); setDefState((d) => (d ? { nodes: d.nodes.map((x) => (x.id === n.id ? Object.assign({}, x, { name: nm }) : x)), flows: d.flows } : d)); } };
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
  const stepKind = (n: WfNode) => (n.type === 'activity' ? ((actOf(n.ref) || { type: '' }).type === 'process' ? 'Sub Process' : 'Service Task') : n.type === 'script' ? 'Script Task' : n.type === 'exclusive' ? 'Decision' : n.type === 'parallel' ? 'Parallel' : n.type === 'assign' ? 'Data' : n.type === 'timer' ? 'Timer' : n.type === 'event' ? 'Event' : n.type === 'start' ? 'Start' : 'End');
  const stepOk = (n: WfNode) => !problems.some((pr) => pr.indexOf(n.name || n.id) === 0) && ((n.type !== 'activity' && n.type !== 'script' && n.type !== 'event') || !!n.ref);
  const vars = workflowVars(def);
  // The names conditions and mappings may use: the workflow's variables (written by steps, results of activities,
  // the run input) and the user who started it.
  const wfFields: ExprField[] = (() => {
    const names: string[] = [];
    const add = (n?: string) => { if (n && names.indexOf(n) < 0) names.push(n); };
    vars.forEach((v) => add(v.name));
    Object.keys(input && typeof input === 'object' ? input : {}).forEach(add);
    def.nodes.forEach((n) => { if (n.type === 'activity' && !n.output) { const a = (activities.data ? activities.data.items : []).find((x) => x.code === n.ref); if (a) (a.outputArgs || []).forEach((x) => add(x.name)); } });
    return names.map((n): ExprField => ({ path: 'vars.' + n, label: n, type: 'any' })).concat([{ path: 'currentUser', label: 'user who started it', type: 'text' }]);
  })();
  const unconfigured = def.nodes.filter((n) => (n.type === 'activity' || n.type === 'script' || n.type === 'event') && !n.ref).length;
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
      return (
        <>
          <div className="props-title"><Icon name={typeInfo(selNode.type).icon} size={18} style={{ color: typeInfo(selNode.type).color }} /><b>{stepKind(selNode)}: {selNode.name || selNode.id}</b><span className="grow" />{!readOnly ? <button className="x" title="Delete step" onClick={del}><Icon name="trash" size={14} /></button> : null}</div>
          <PropSection title="General">
            <PropRow label="Step ID"><Input value={selNode.id} disabled /></PropRow>
            <PropRow label="Name"><Input value={selNode.name || ''} disabled={readOnly} onValue={(v) => updNode({ name: v })} /></PropRow>
            <PropRow label="Type"><Select value={selNode.type} disabled={readOnly} onValue={(v) => updNode({ type: v })} options={NODE_TYPES.map((t) => ({ value: t.type, label: t.label }))} /></PropRow>
            {selNode.type === 'activity' ? <PropRow label="Activity"><Select value={selNode.ref || ''} disabled={readOnly} placeholder="(choose)" onValue={(v) => updNode({ ref: v })} options={(activities.data ? activities.data.items : []).map((x) => ({ value: x.code, label: x.code + ' · ' + x.name }))} /></PropRow> : null}
            {a0 ? <PropRow label="System"><Input value={a0.domain.toUpperCase() + ' · ' + a0.type} disabled /></PropRow> : null}
            {selNode.type === 'script' ? <PropRow label="Script"><Select value={selNode.ref || ''} disabled={readOnly} placeholder="(choose)" onValue={(v) => updNode({ ref: v })} options={(scripts.data ? scripts.data.items : []).map((x) => ({ value: x.code, label: x.code + ' · ' + x.name }))} /></PropRow> : null}
            {selNode.type === 'event' ? <PropRow label="Event"><Input list={'ev' + id} value={selNode.ref || ''} disabled={readOnly} onValue={(v) => updNode({ ref: v })} /><datalist id={'ev' + id}>{(events.data ? events.data.items : []).map((e: any) => <option key={e.code} value={e.code}>{e.name}</option>)}</datalist></PropRow> : null}
            {selNode.type === 'timer' ? <PropRow label="Duration (ms)"><Input value={String(selNode.duration || 0)} disabled={readOnly} onValue={(v) => updNode({ duration: Number(v.replace(/[^0-9]/g, '')) || 0 })} /></PropRow> : null}
            {a0 && a0.description ? <PropRow label="Description"><span className="dim small">{a0.description}</span></PropRow> : null}
          </PropSection>
          {selNode.type === 'activity' || selNode.type === 'script' || selNode.type === 'event' ? (
            <PropSection title="Input / Output Mapping">
              <p className="dim small">What the step receives, built from the workflow's variables. Nothing set: all variables are passed.</p>
              <MapBuilder value={selNode.input} disabled={readOnly} fields={wfFields} addLabel="input" targets={a0 && a0.inputArgs && a0.inputArgs.length ? a0.inputArgs.map((x) => x.name) : undefined} onValue={(v) => updNode({ input: v })} />
              {selNode.type !== 'event' ? <PropRow label="Result variable"><Input value={selNode.output || ''} placeholder="(merge into variables)" disabled={readOnly} onValue={(v) => updNode({ output: v || undefined })} /></PropRow> : null}
            </PropSection>
          ) : null}
          {selNode.type === 'assign' ? <PropSection title="Assignments"><MapBuilder value={selNode.assign} disabled={readOnly} fields={wfFields} addLabel="variable" onValue={(v) => updNode({ assign: v || {} })} /></PropSection> : null}
          {selNode.type === 'activity' || selNode.type === 'script' ? (
            <PropSection title="Execution">
              <PropRow label="Retries (0-10)"><Input value={String(selNode.retries || 0)} disabled={readOnly} onValue={(v) => updNode({ retries: Math.min(10, Number(v.replace(/[^0-9]/g, '')) || 0) })} /></PropRow>
              <PropRow label="On error"><Select value={selNode.onError || 'fail'} disabled={readOnly} onValue={(v) => updNode({ onError: v === 'fail' ? undefined : v })} options={[{ value: 'fail', label: 'Fail the workflow' }, { value: 'continue', label: 'Continue (sets lastError)' }]} /></PropRow>
            </PropSection>
          ) : null}
          {selNode.type === 'activity' || selNode.type === 'script' ? <PropSection title="Simulation result (mock)" open={false}><JsonBox rows={4} value={mocks[selNode.id] || {}} onValue={(v) => setMocks(Object.assign({}, mocks, { [selNode.id]: v }))} /></PropSection> : null}
          {a0 ? <Btn small icon="zap" onClick={() => ws.open('activity', a0.id, a0.code, 'zap')}>Open activity</Btn> : null}
        </>
      );
    }
    if (selFlow) {
      return (
        <>
          <div className="props-title"><Icon name="route" size={18} className="c-blue" /><b>Sequence Flow</b><span className="grow" />{!readOnly ? <button className="x" title="Delete flow" onClick={del}><Icon name="trash" size={14} /></button> : null}</div>
          <PropSection title="General">
            <PropRow label="From"><Input value={selFlow.from} disabled /></PropRow>
            <PropRow label="To"><Input value={selFlow.to} disabled /></PropRow>
            <Field label="Condition" hint="After a Decision step: this path is taken when the condition holds"><ExprBuilder kind="condition" fields={wfFields} value={selFlow.condition || ''} disabled={readOnly || !!selFlow.isDefault} placeholder={selFlow.isDefault ? 'default path' : 'none'} onValue={(v) => updFlow({ condition: v || undefined })} /></Field>
            {selFlow.condition && expr.validate(selFlow.condition) ? <ErrorBox error={expr.validate(selFlow.condition) as string} /> : null}
            <label className="check"><input type="checkbox" checked={!!selFlow.isDefault} disabled={readOnly} onChange={(e) => updFlow({ isDefault: e.target.checked || undefined, condition: e.target.checked ? undefined : selFlow.condition })} />Default flow (taken when no condition matches)</label>
          </PropSection>
        </>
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
                const label = f.isDefault ? 'default' : f.condition ? (f.condition.length > 28 ? f.condition.slice(0, 26) + '…' : f.condition) : '';
                return (
                  <g key={f.id} className={'wf-flow' + (isSel ? ' sel' : '') + (on ? ' on' : '') + (f.isDefault ? ' def' : '')} onMouseDown={(e) => { e.stopPropagation(); setSel({ kind: 'flow', id: f.id }); }}>
                    <path d={pth.d} className="hit" />
                    <path d={pth.d} className="line" markerEnd={'url(#' + (on ? 'arrowOn' : 'arrow') + id + ')'} />
                    {label ? <text x={pth.lx} y={pth.ly} className={'flow-label' + (f.isDefault ? ' def' : '')} textAnchor="middle">{label}</text> : null}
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
                    {n.type === 'start' || n.type === 'end' ? <circle cx={sz.w / 2} cy={sz.h / 2} r={sz.w / 2} className="shape" style={fill} strokeWidth={n.type === 'end' ? 4 : 2.5} filter={'url(#glow' + id + ')'} />
                      : n.type === 'exclusive' || n.type === 'parallel' ? <rect x={sz.w / 2 - 21} y={sz.h / 2 - 21} width={42} height={42} transform={'rotate(45 ' + sz.w / 2 + ' ' + sz.h / 2 + ')'} className="shape" style={fill} strokeWidth={2.5} rx={4} filter={'url(#glow' + id + ')'} />
                        : <rect width={sz.w} height={sz.h} rx={10} className="shape" style={fill} strokeWidth={2} filter={'url(#glow' + id + ')'} />}
                    {n.type === 'start' || n.type === 'end' || n.type === 'exclusive' || n.type === 'parallel' ? (
                      <>
                        <foreignObject x={sz.w / 2 - 10} y={sz.h / 2 - 10} width={20} height={20}><div className="ico" style={{ color: info.color }}><Icon name={n.type === 'parallel' ? 'plus' : n.type === 'exclusive' ? 'x' : info.icon} size={18} /></div></foreignObject>
                        <text x={sz.w / 2} y={sz.h + 16} textAnchor="middle" className="node-label">{n.name || n.id}</text>
                      </>
                    ) : (
                      <>
                        <foreignObject x={10} y={sz.h / 2 - 11} width={22} height={22}><div className="ico" style={{ color: '#fff' }}><Icon name={info.icon} size={20} /></div></foreignObject>
                        <text x={40} y={sz.h / 2 - 3} className="node-title">{(n.name || n.id).length > 17 ? (n.name || n.id).slice(0, 16) + '…' : (n.name || n.id)}</text>
                        <text x={40} y={sz.h / 2 + 13} className="node-sub">{n.type === 'timer' ? (n.duration || 0) + ' ms' : n.type === 'assign' ? Object.keys(n.assign || {}).length + ' assignment(s)' : n.ref || '(not set)'}</text>
                      </>
                    )}
                    {n.type !== 'end' && !readOnly ? <circle className="port" cx={sz.w + 2} cy={sz.h / 2} r={6} onMouseDown={(e) => onDown(e, n.id, true)} /> : null}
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
