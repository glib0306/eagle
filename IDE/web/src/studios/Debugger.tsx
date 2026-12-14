// Debugging studio: live list of ECU executions, and the IDE's one execution view (Operate › Executions opens its
// executions here too): the trace of one execution with its live log by step, how it was started, input / output,
// final state (variables), and for workflows a replay of the path through the diagram.
import { useEffect, useMemo, useState } from 'react';
import { bridge, get, post, Execution, Workflow, WfDef, TERMINAL, errorText } from '../api';
import { useWs, useLoad, useTopic } from '../store';
import { Btn, Select, Input, Empty, ErrorBox, Badge, Loading, Tabs, fmtTime, fmtDur, statusClass } from '../ui';
import { Icon } from '@shared/icons';
import { VarTree } from './Script';
import { NODE_TYPES } from './Workflow';
import { openServer } from '../pages';

export default function Debugger({ executionId, active }: { executionId: number | null; active: boolean }) {
  const ws = useWs();
  const [selId, setSelId] = useState<number | null>(executionId);
  const [status, setStatus] = useState('');
  const [type, setType] = useState('');
  const [q, setQ] = useState('');
  const list = useLoad(() => get<{ items: Execution[]; total: number }>('/executions?limit=200' + (status ? '&status=' + status : '') + (type ? '&type=' + type : '') + (q ? '&q=' + encodeURIComponent(q) : '')), [status, type, q]);
  useTopic('execution', (e: Execution) => {
    if (!list.data || !e || !e.id) return;
    const items = list.data.items;
    const i = items.findIndex((x) => x.id === e.id);
    if (i >= 0) list.setData({ items: items.map((x) => (x.id === e.id ? Object.assign({}, x, e) : x)), total: list.data.total });
    else if ((!status || status.split(',').indexOf(e.status) >= 0) && (!type || e.type === type) && !q) list.setData({ items: [e].concat(items).slice(0, 200), total: list.data.total + 1 });
  });
  useTopic('executionProgress', (p: { id: number; progress: number }) => { if (list.data) list.setData({ items: list.data.items.map((x) => (x.id === p.id ? Object.assign({}, x, { progress: p.progress }) : x)), total: list.data.total }); });
  useEffect(() => { if (executionId) setSelId(executionId); }, [executionId]);
  const items = list.data ? list.data.items : [];
  const running = items.filter((x) => x.status === 'running').length;
  useEffect(() => { if (active) ws.setStatus({ Executions: String(list.data ? list.data.total : 0), Running: String(running) }); }, [active, list.data, running]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="split-2 debugger">
      <div className="side-list wide">
        <div className="side-head column">
          <div className="row gap"><Icon name="bug" size={16} className="c-red" /><b>Executions</b><span className="dim small">{list.data ? list.data.total : ''}</span><span className="grow" /><Btn small icon="ecu" title="Queue, schedules, triggers and the ECU: Operate › Executions" onClick={() => openServer(ws, 'execution')}>Control</Btn><Btn small icon="refresh" onClick={list.reload} /></div>
          <div className="row gap">
            <Select value={status} onValue={setStatus} placeholder="All statuses" options={[{ value: 'running,queued,paused', label: 'Active' }, 'completed', 'failed', 'cancelled', 'queued', 'paused', 'running']} />
            <Select value={type} onValue={setType} placeholder="All types" options={['activity', 'workflow', 'script']} />
          </div>
          <Input placeholder="Search target or user" value={q} onValue={setQ} />
        </div>
        {list.error ? <ErrorBox error={list.error} /> : null}
        {items.map((e) => (
          <div key={e.id} className={'list-item exec' + (e.id === selId ? ' active' : '')} onClick={() => setSelId(e.id)}>
            <span className={'dot ' + statusClass(e.status)} />
            <div className="grow"><div className="row gap"><span className="mono">#{e.id}</span><b className="ellipsis">{e.targetCode}</b></div>
              <div className="dim small">{e.type} · {e.username} · {fmtTime(e.queuedAt)}</div>
              {e.status === 'running' ? <div className="progress thin"><div style={{ width: e.progress + '%' }} /></div> : null}</div>
            <div className="right small"><Badge status={e.status}>{e.status}</Badge><div className="dim">{fmtDur(e.durationMs)}</div></div>
          </div>
        ))}
        {list.data && !items.length ? <Empty icon="bug">No executions</Empty> : null}
      </div>
      {selId ? <Trace key={selId} id={selId} /> : <Empty icon="bug">Select an execution to trace it</Empty>}
    </div>
  );
}

function Trace({ id }: { id: number }) {
  const ws = useWs();
  const [exec, setExec] = useState<Execution | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState('log');
  const [stepFilter, setStepFilter] = useState('');
  const [level, setLevel] = useState('');
  const [busy, setBusy] = useState('');
  // The log as stored, then each new line as Eagle Engine pushes it (watchExecution). Stored lines are written in
  // batches, so a reload while running keeps the longer list; at the end the stored log is complete.
  const load = () => get<Execution>('/executions/' + id).then((e) => {
    setExec((prev) => (prev && TERMINAL.indexOf(e.status) < 0 && (prev.logs || []).length > (e.logs || []).length ? Object.assign({}, e, { logs: prev.logs }) : e));
    setErr(null);
  }).catch((e) => setErr(errorText(e)));
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { bridge.watchExecution(id, true); return () => { bridge.watchExecution(id, false); }; }, [id]);
  useTopic('executionLog', (l: { executionId: number; ts: string; level: string; step: string | null; message: string }) => {
    if (l && l.executionId === id) setExec((x) => (x ? Object.assign({}, x, { logs: (x.logs || []).concat([{ ts: l.ts, level: l.level, step: l.step, message: l.message }]).slice(-5000) }) : x));
  });
  useTopic('execution', (e: Execution) => { if (e && e.id === id) load(); });
  useTopic('executionProgress', (p: { id: number; progress: number }) => { if (p.id === id) setExec((x) => (x ? Object.assign({}, x, { progress: p.progress }) : x)); });
  // Safety net while running (e.g. after a reconnect): reread every 10 s.
  useEffect(() => { if (!exec || TERMINAL.indexOf(exec.status) >= 0) return undefined; const t = setInterval(load, 10000); return () => clearInterval(t); }, [exec ? exec.status : '']); // eslint-disable-line react-hooks/exhaustive-deps
  if (err) return <div className="pad"><ErrorBox error={err} /></div>;
  if (!exec) return <Loading />;
  const action = async (a: string) => {
    setBusy(a);
    try { const r = await post<Execution>('/executions/' + id + '/' + a); ws.log('success', 'Debugger', a + ' #' + id + ': ' + r.status); if (a === 'retry' && r.id !== id) ws.open('debug', r.id, 'Execution #' + r.id, 'bug'); load(); }
    catch (e: any) { ws.toast(errorText(e), 'error'); }
    finally { setBusy(''); }
  };
  const logs = (exec.logs || []).filter((l) => (!stepFilter || l.step === stepFilter) && (!level || l.level === level));
  const steps = Array.from(new Set((exec.logs || []).map((l) => l.step).filter(Boolean))) as string[];
  const st = exec.status;
  return (
    <div className="trace grow">
      <div className="designer-head">
        <Icon name={exec.type === 'workflow' ? 'workflow' : exec.type === 'script' ? 'code' : 'zap'} size={20} />
        <div className="title"><b>#{exec.id} · {exec.targetCode}</b><small>{exec.type} · {exec.domain} · by {exec.username} · queued {fmtTime(exec.queuedAt)}{exec.startedAt ? ' · started ' + fmtTime(exec.startedAt) : ''}{exec.finishedAt ? ' · finished ' + fmtTime(exec.finishedAt) : ''}</small></div>
        <Badge status={st}>{st}</Badge><span className="dim small">{fmtDur(exec.durationMs)}</span>
        <span className="grow" />
        {st === 'running' || st === 'queued' ? <Btn small icon="pause" busy={busy === 'pause'} onClick={() => action('pause')}>Pause</Btn> : null}
        {st === 'paused' ? <Btn small icon="play" busy={busy === 'resume'} onClick={() => action('resume')}>Resume</Btn> : null}
        {TERMINAL.indexOf(st) < 0 ? <Btn small kind="danger" icon="stop" busy={busy === 'cancel'} onClick={() => { if (window.confirm('Cancel execution #' + id + '?')) action('cancel'); }}>Cancel</Btn> : null}
        {st === 'failed' || st === 'cancelled' ? <Btn small icon="refresh" busy={busy === 'retry'} disabled={!ws.can('executions.run')} onClick={() => action('retry')}>Retry</Btn> : null}
        <Btn small icon="refresh" onClick={load}>Reload</Btn>
      </div>
      {TERMINAL.indexOf(st) < 0 ? <div className="progress"><div style={{ width: exec.progress + '%' }} /></div> : null}
      <div className="exec-facts small">
        <span><span className="dim">Started by</span> {exec.triggerType || 'manual'}{exec.triggerId ? ' #' + exec.triggerId : ''}</span>
        {exec.targetVersion ? <span><span className="dim">Version</span> {exec.targetVersion}</span> : null}
        {exec.attempt && exec.attempt > 1 ? <span><span className="dim">Attempt</span> {exec.attempt}</span> : null}
        {exec.timeoutMs ? <span><span className="dim">Timeout</span> {fmtDur(exec.timeoutMs)}</span> : null}
        {exec.correlationId ? <span><span className="dim">Correlation</span> <span className="mono">{exec.correlationId}</span></span> : null}
        {exec.parentId ? <span><span className="dim">Parent</span> <a onClick={() => ws.open('debug', exec.parentId as number, 'Execution #' + exec.parentId, 'bug')}>#{exec.parentId}</a></span> : null}
      </div>
      {exec.error ? <div className="pad-s"><ErrorBox error={exec.error} /></div> : null}
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'log', label: 'Log (' + (exec.logs || []).length + ')', icon: 'list' }].concat(exec.type === 'workflow' ? [{ id: 'path', label: 'Workflow Path', icon: 'workflow' }] : [], [{ id: 'io', label: 'Input / Output', icon: 'braces' }, { id: 'state', label: 'State', icon: 'sliders' }])} />
      <div className="tab-body scroll">
        {tab === 'log' ? (
          <>
            <div className="row gap pad-s">
              <Select value={stepFilter} onValue={setStepFilter} placeholder="All steps" options={steps} />
              <Select value={level} onValue={setLevel} placeholder="All levels" options={['info', 'warn', 'error', 'debug']} />
              <span className="dim small">{logs.length} line(s)</span>
            </div>
            <div className="exec-log">{logs.map((l, i) => <div key={i} className={'log-line ' + l.level}><span className="ts">{fmtTime(l.ts)}</span><span className={'lv ' + l.level}>{l.step || l.level}</span><span className="msg">{l.message}</span></div>)}</div>
            {!logs.length ? <Empty>No log lines</Empty> : null}
          </>
        ) : tab === 'path' ? <WorkflowPath exec={exec} /> : tab === 'io' ? (
          <div className="row gap top pad-s">
            <div className="grow"><h4>Input</h4><VarTree value={exec.input} /></div>
            <div className="grow"><h4>Output</h4>{exec.output === null || exec.output === undefined ? <span className="dim">(none)</span> : <VarTree value={exec.output} />}</div>
          </div>
        ) : (
          <div className="pad-s">{exec.state ? <VarTree value={exec.state} /> : <Empty>No state recorded (only workflows keep a state)</Empty>}</div>
        )}
      </div>
    </div>
  );
}

// Workflow diagram with the path the execution took; the slider replays it step by step.
function WorkflowPath({ exec }: { exec: Execution }) {
  const wf = useLoad(async () => {
    const all = await get<{ items: Workflow[] }>('/workflows');
    const w = all.items.find((x) => x.code === exec.targetCode);
    return w ? get<Workflow>('/workflows/' + w.id) : null;
  }, [exec.targetCode]);
  const history: { node: string; at: string }[] = (exec.state && exec.state.history) || [];
  const [step, setStep] = useState(history.length);
  useEffect(() => setStep(history.length), [history.length]);
  const def: WfDef | null = wf.data && wf.data.definition ? wf.data.definition : null;
  const shown = history.slice(0, step);
  const visited = new Set(shown.map((h) => h.node));
  const current = shown.length ? shown[shown.length - 1].node : null;
  const failedNode = exec.status === 'failed' && step === history.length ? (exec.state && exec.state.tokens && exec.state.tokens[0]) || null : null;
  const box = useMemo(() => {
    if (!def || !def.nodes.length) return { x: 0, y: 0, w: 400, h: 200 };
    const xs = def.nodes.map((n) => n.x || 0); const ys = def.nodes.map((n) => n.y || 0);
    return { x: Math.min(...xs) - 40, y: Math.min(...ys) - 40, w: Math.max(...xs) - Math.min(...xs) + 240, h: Math.max(...ys) - Math.min(...ys) + 150 };
  }, [def]);
  if (wf.error) return <div className="pad"><ErrorBox error={wf.error} /></div>;
  if (wf.loading && !wf.data) return <Loading />;
  if (!def) return <Empty icon="workflow">The workflow {exec.targetCode} no longer exists</Empty>;
  const pos = (id: string) => { const n = def.nodes.find((x) => x.id === id); return n ? { x: (n.x || 0) + 70, y: (n.y || 0) + 28 } : { x: 0, y: 0 }; };
  const color = (t: string) => { const nt = NODE_TYPES.find((x) => x.type === t); return nt ? nt.color : '#2f8cff'; };
  return (
    <div className="pad-s">
      <div className="row gap">
        <Btn small icon="chevronLeft" disabled={step <= 0} onClick={() => setStep(step - 1)} />
        <input type="range" min={0} max={history.length} value={step} onChange={(e) => setStep(Number(e.target.value))} className="grow" />
        <Btn small icon="chevronRight" disabled={step >= history.length} onClick={() => setStep(step + 1)} />
        <span className="dim small">Step {step} / {history.length}{current ? ' · ' + current : ''}</span>
      </div>
      <svg className="wf-mini" viewBox={box.x + ' ' + box.y + ' ' + box.w + ' ' + box.h}>
        <defs><marker id="dbg-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#4d6d99" /></marker></defs>
        {def.flows.map((f) => { const a = pos(f.from); const b = pos(f.to); const on = visited.has(f.from) && visited.has(f.to); return <g key={f.id}><line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={on ? '#22d36b' : '#2b4a78'} strokeWidth={on ? 3 : 1.5} markerEnd="url(#dbg-arrow)" />{f.condition ? <text x={(a.x + b.x) / 2} y={(a.y + b.y) / 2 - 4} fill="#7d93b8" fontSize="10" textAnchor="middle">{f.condition.length > 24 ? f.condition.slice(0, 23) + '…' : f.condition}</text> : null}</g>; })}
        {def.nodes.map((n) => {
          const isCur = n.id === current; const isFail = n.id === failedNode; const v = visited.has(n.id);
          return (
            <g key={n.id} transform={'translate(' + (n.x || 0) + ',' + (n.y || 0) + ')'}>
              <rect width={140} height={56} rx={8} fill={isFail ? '#3a1220' : v ? '#0f2e22' : '#0d1f3a'} stroke={isFail ? '#ff4d5e' : isCur ? '#f5c518' : v ? '#22d36b' : color(n.type)} strokeWidth={isCur || isFail ? 3 : 1.5} />
              <text x={70} y={23} fill="#e6eefc" fontSize="12" textAnchor="middle">{(n.name || n.id).slice(0, 18)}</text>
              <text x={70} y={41} fill="#7d93b8" fontSize="10" textAnchor="middle">{n.type}{n.ref ? ' · ' + n.ref.slice(0, 14) : ''}</text>
            </g>
          );
        })}
      </svg>
      <table className="grid-table">
        <thead><tr><th>#</th><th>Node</th><th>Type</th><th>Reached</th></tr></thead>
        <tbody>{history.map((h, i) => { const n = def.nodes.find((x) => x.id === h.node); return <tr key={i} className={i === step - 1 ? 'sel' : ''} onClick={() => setStep(i + 1)}><td>{i + 1}</td><td className="mono">{n ? n.name || n.id : h.node}</td><td>{n ? n.type : '?'}</td><td>{fmtTime(h.at)}</td></tr>; })}</tbody>
      </table>
    </div>
  );
}
