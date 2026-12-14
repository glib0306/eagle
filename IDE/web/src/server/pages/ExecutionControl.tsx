// Execution Control: the ECU, executions, queue, schedules/event triggers, business events and execution settings.
import { useEffect, useMemo, useState } from 'react';
import { post, put, del, live, useData, useLive } from '../api';
import { dt, dur, json, num, parseJsonBox, time, ago, DOMAINS } from '../format';
import { Icon } from '@shared/icons';
import { LineChart, ChartLegend } from '../charts';
import { Button, Field, JsonBox, MiniStat, Modal, PageHeader, Pager, Panel, Progress, QuickAction, Select, StatusBadge, StatusPill, Table, Tabs, Toggle, Badge, ErrorText, useUi } from '../ui';
import { hashTab, useSession } from '../session';
import ExprBuilder, { ExprField } from '../../lib/ExprBuilder';
import ScheduleBuilder, { describeSchedule } from '../../lib/ScheduleBuilder';
import { describe, parse } from '../../lib/expr-ast';

const TABS = [
  { id: 'overview', label: 'Overview', icon: 'home' },
  { id: 'executions', label: 'Executions', icon: 'list' },
  { id: 'queue', label: 'Queue', icon: 'layers' },
  { id: 'triggers', label: 'Scheduler & Triggers', icon: 'calendar' },
  { id: 'events', label: 'Events', icon: 'bell' },
  { id: 'settings', label: 'Settings', icon: 'sliders' }
];
const ACTIVE = ['running', 'queued', 'paused'];

export function ExecutionControl() {
  const s = useSession();
  const [tab, setTab] = useState(() => hashTab('overview'));
  const [open, setOpenState] = useState<number | null>(null);
  // One execution view: inside the IDE an execution opens in its trace (Debugger); the console shows its own dialog.
  const setOpen = (id: number | null) => { if (id !== null && s.openExecution) s.openExecution(id); else setOpenState(id); };
  const [starting, setStarting] = useState<any>(null);
  const ecu = useData<any>('/ecu', { interval: 10000, topics: ['ecu', 'execution'] });
  const st = ecu.data || {};
  const tone = st.status === 'running' ? 'green' : st.status === 'paused' ? 'yellow' : 'red';
  return (
    <div>
      <PageHeader icon="ecu" title="Execution Control Unit" subtitle="Dispatches Business Activities, Workflows and Business Scripts from triggers, schedules and events"
        status={ecu.data ? <StatusPill tone={tone}>ECU {st.status ? st.status.charAt(0).toUpperCase() + st.status.slice(1) : ''}</StatusPill> : null} />
      <Tabs tabs={TABS} active={tab} onChange={setTab} />
      {tab === 'overview' && <Overview st={st} reload={ecu.reload} onOpen={setOpen} onStart={() => setStarting({})} />}
      {tab === 'executions' && <Executions onOpen={setOpen} onStart={() => setStarting({})} />}
      {tab === 'queue' && <Queue onOpen={setOpen} />}
      {tab === 'triggers' && <Triggers />}
      {tab === 'events' && <Events />}
      {tab === 'settings' && <ExecSettings />}
      {open !== null && <ExecutionDetail id={open} onClose={() => setOpen(null)} />}
      {starting && <StartExecution initial={starting} onClose={() => setStarting(null)} onStarted={(id) => { setStarting(null); setOpen(id); }} />}
    </div>
  );
}

function Overview({ st, reload, onOpen, onStart }: { st: any; reload: () => void; onOpen: (id: number) => void; onStart: () => void }) {
  const ui = useUi();
  const s = useSession();
  const recent = useData<any>('/executions?limit=10', { topics: ['execution'] });
  const stats = useData<any>('/executions/stats?hours=24', { interval: 60000, topics: ['execution'] });
  const ctl = async (action: string) => {
    if (action === 'stop' || action === 'restart') {
      const ok = await ui.confirm({ title: (action === 'stop' ? 'Stop' : 'Restart') + ' the ECU', message: action === 'stop' ? 'New executions stay queued until the ECU starts again. Running executions finish first.' : 'The ECU stops dispatching, waits for running executions, then starts again.', danger: true, confirmLabel: action === 'stop' ? 'Stop ECU' : 'Restart ECU' });
      if (!ok) return;
    }
    await ui.run(() => post('/ecu/' + action), 'ECU ' + action + ' done');
    reload();
  };
  const series = useMemo(() => {
    const b = (stats.data && stats.data.buckets) || [];
    const byHour: Record<string, { total: number; failed: number }> = {};
    b.forEach((x: any) => { const k = x.bucket; byHour[k] = byHour[k] || { total: 0, failed: 0 }; byHour[k].total += x.count; byHour[k].failed += x.failed; });
    const now = Date.now(); const pts: Array<{ x: number; total: number; failed: number }> = [];
    for (let i = 23; i >= 0; i--) {
      const d = new Date(now - i * 3600e3); d.setUTCMinutes(0, 0, 0);
      const k = d.toISOString().slice(0, 13) + ':00:00Z';
      pts.push({ x: d.getTime(), total: (byHour[k] || { total: 0 }).total, failed: (byHour[k] || { failed: 0 }).failed });
    }
    return [{ name: 'Executions', tone: 'blue', points: pts.map((p) => ({ x: p.x, y: p.total })) }, { name: 'Failed', tone: 'red', points: pts.map((p) => ({ x: p.x, y: p.failed })) }];
  }, [stats.data]);
  const sc = s.can('server.control');
  return (
    <>
      <div className="grid g6 mb">
        <MiniStat icon="play" value={num(st.running)} label="Running" tone="blue" />
        <MiniStat icon="layers" value={num(st.queued)} label="Queued" tone="cyan" />
        <MiniStat icon="pause" value={num(st.paused)} label="Paused" tone="yellow" />
        <MiniStat icon="checkCircle" value={num(st.completedToday)} label="Completed today" tone="green" />
        <MiniStat icon="alert" value={num(st.failedToday)} label="Failed today" tone="red" />
        <MiniStat icon="cpu" value={(st.running || 0) + ' / ' + (st.maxConcurrent || 0)} label="Slots in use" tone="purple" />
      </div>
      <div className="grid g-8-4 mb">
        <Panel title="Executions, last 24 hours" icon="chart" actions={<ChartLegend items={[{ label: 'Executions', tone: 'blue' }, { label: 'Failed', tone: 'red' }]} />}>
          <LineChart series={series} area height={240} xLabel={(x) => time(x).slice(0, 5)} />
        </Panel>
        <Panel title="ECU Control" icon="sliders">
          <div className="quick-grid">
            <QuickAction icon="plus" label="Start Execution" disabled={!s.can('executions.run')} onClick={onStart} />
            {st.status === 'paused' || st.status === 'stopped'
              ? <QuickAction icon="play" label={st.status === 'paused' ? 'Resume ECU' : 'Start ECU'} tone="green" disabled={!sc} onClick={() => ctl(st.status === 'paused' ? 'resume' : 'start')} />
              : <QuickAction icon="pause" label="Pause ECU" disabled={!sc} onClick={() => ctl('pause')} />}
            <QuickAction icon="stop" label="Stop ECU" tone="red" disabled={!sc || st.status === 'stopped'} onClick={() => ctl('stop')} />
            <QuickAction icon="restart" label="Restart ECU" disabled={!sc} onClick={() => ctl('restart')} />
          </div>
          <div className="kv" style={{ marginTop: 16 }}>
            <div>State</div><div><StatusBadge status={st.status || 'unknown'} /></div>
            <div>Started</div><div>{dt(st.startedAt)}</div>
            <div>Max concurrent</div><div>{st.maxConcurrent}</div>
            <div>Total today</div><div>{num(st.totalToday)} ({num(st.workflowsToday)} workflows)</div>
          </div>
        </Panel>
      </div>
      <Panel title="Recent Executions" icon="history">
        <ExecTable rows={recent.data ? recent.data.items : null} onOpen={onOpen} />
      </Panel>
    </>
  );
}

function ExecTable({ rows, onOpen, selected, onSelect }: { rows: any[] | null; onOpen: (id: number) => void; selected?: number[]; onSelect?: (ids: number[]) => void }) {
  const cols: any[] = [];
  if (onSelect && selected) {
    cols.push({ key: 'sel', label: '', width: 30, render: (e: any) => ACTIVE.indexOf(e.status) >= 0 ? <input type="checkbox" checked={selected.indexOf(e.id) >= 0} onClick={(ev) => ev.stopPropagation()} onChange={(ev) => onSelect(ev.target.checked ? selected.concat([e.id]) : selected.filter((x) => x !== e.id))} /> : null });
  }
  cols.push(
    { key: 'id', label: 'ID', width: 70 },
    { key: 'type', label: 'Type', render: (e: any) => <Badge tone={e.type === 'workflow' ? 'purple' : e.type === 'script' ? 'cyan' : 'blue'}>{e.type}</Badge> },
    { key: 'target', label: 'Target', render: (e: any) => <span>{e.targetName || e.targetCode}<div className="dim small mono">{e.targetCode}{e.targetVersion ? ' v' + e.targetVersion : ''}</div></span> },
    { key: 'domain', label: 'Domain', render: (e: any) => (e.domain || '').toUpperCase() },
    { key: 'status', label: 'Status', render: (e: any) => <StatusBadge status={e.status} /> },
    { key: 'progress', label: 'Progress', render: (e: any) => <Progress value={e.progress} tone={e.status === 'failed' ? 'red' : 'blue'} /> },
    { key: 'trigger', label: 'Trigger', render: (e: any) => e.triggerType },
    { key: 'user', label: 'User', render: (e: any) => e.username || '—' },
    { key: 'queued', label: 'Queued', render: (e: any) => <span className="nowrap">{dt(e.queuedAt)}</span> },
    { key: 'dur', label: 'Duration', render: (e: any) => e.durationMs !== null && e.durationMs !== undefined ? dur(e.durationMs) : e.startedAt ? dur(Date.now() - new Date(e.startedAt).getTime()) : '—' }
  );
  return <Table compact rows={rows} columns={cols} onRowClick={(e: any) => onOpen(e.id)} empty="No executions" />;
}

function Executions({ onOpen, onStart }: { onOpen: (id: number) => void; onStart: () => void }) {
  const ui = useUi();
  const s = useSession();
  const [f, setF] = useState({ status: '', type: '', domain: '', q: '' });
  const [q, setQ] = useState('');
  const [offset, setOffset] = useState(0);
  const [sel, setSel] = useState<number[]>([]);
  const limit = 50;
  const qs = '/executions?limit=' + limit + '&offset=' + offset + (f.status ? '&status=' + f.status : '') + (f.type ? '&type=' + f.type : '') + (f.domain ? '&domain=' + f.domain : '') + (f.q ? '&q=' + encodeURIComponent(f.q) : '');
  const list = useData<any>(qs, { topics: ['execution'] });
  const upd = (k: string, v: string) => { setF(Object.assign({}, f, { [k]: v })); setOffset(0); };
  const cancelSel = async () => {
    const ok = await ui.confirm({ title: 'Stop executions', message: 'Cancel ' + sel.length + ' selected execution(s)? Workflows stop at the current step; scripts are terminated.', danger: true, confirmLabel: 'Cancel executions' });
    if (!ok) return;
    const r = await ui.run(() => post('/executions/cancel', { ids: sel }));
    const failed = r.results.filter((x: any) => !x.ok);
    if (failed.length) ui.toast('yellow', failed.length + ' could not be cancelled', failed.map((x: any) => '#' + x.id + ': ' + x.error).join('\n'));
    else ui.toast('green', sel.length + ' execution(s) cancelled');
    setSel([]); list.reload();
  };
  return (
    <Panel title="Executions" icon="list" actions={<>
      <Button icon="stop" kind="danger" disabled={!sel.length} onClick={cancelSel}>Stop Selected ({sel.length})</Button>
      <Button icon="plus" kind="primary" disabled={!s.can('executions.run')} onClick={onStart}>Start Execution</Button>
    </>}>
      <div className="filters">
        <Field label="Status"><Select value={f.status} onChange={(v) => upd('status', v)} options={[{ value: '', label: 'All' }, { value: 'running,queued,paused', label: 'Active' }].concat(['running', 'queued', 'paused', 'completed', 'failed', 'cancelled', 'timeout'].map((x) => ({ value: x, label: x })))} /></Field>
        <Field label="Type"><Select value={f.type} onChange={(v) => upd('type', v)} options={[{ value: '', label: 'All' }, { value: 'activity', label: 'Activity' }, { value: 'workflow', label: 'Workflow' }, { value: 'script', label: 'Script' }]} /></Field>
        <Field label="Domain"><Select value={f.domain} onChange={(v) => upd('domain', v)} options={[{ value: '', label: 'All' }, 'common', 'erp', 'mes', 'cps']} /></Field>
        <Field label="Search"><div className="search-row"><input placeholder="Code, name or user" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') upd('q', q); }} /><Button icon="search" onClick={() => upd('q', q)}>Search</Button></div></Field>
      </div>
      <ExecTable rows={list.data ? list.data.items : null} onOpen={onOpen} selected={sel} onSelect={setSel} />
      {list.data && <Pager total={list.data.total} limit={limit} offset={offset} onChange={setOffset} />}
    </Panel>
  );
}

function Queue({ onOpen }: { onOpen: (id: number) => void }) {
  const q = useData<any>('/queue', { topics: ['execution', 'ecu'], interval: 10000 });
  const st = q.data ? q.data.ecu : null;
  return (
    <Panel title="Execution Queue" icon="layers" actions={st && <span className="muted">ECU {st.status} · {st.running}/{st.maxConcurrent} slots in use</span>}>
      <p className="muted small">Queued work is dispatched in priority order (highest first), then by arrival. Paused executions keep their workflow state until resumed.</p>
      <ExecTable rows={q.data ? q.data.items : null} onOpen={onOpen} />
    </Panel>
  );
}

// ---- start execution ----
function StartExecution({ initial, onClose, onStarted }: { initial: any; onClose: () => void; onStarted: (id: number) => void }) {
  const ui = useUi();
  const [type, setType] = useState(initial.type || 'activity');
  const [target, setTarget] = useState(initial.target || '');
  const [input, setInput] = useState('{}');
  const [priority, setPriority] = useState('0');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const cat = useData<any>(type === 'activity' ? '/activities' : type === 'workflow' ? '/workflows' : '/scripts');
  const items = (cat.data && cat.data.items) || [];
  const chosen = items.find((x: any) => x.code === target);
  useEffect(() => {
    if (chosen && type === 'activity' && chosen.inputArgs && chosen.inputArgs.length && input === '{}') {
      const o: any = {};
      chosen.inputArgs.forEach((a: any) => { o[a.name] = a.default !== undefined ? a.default : a.type === 'number' ? 0 : a.type === 'boolean' ? false : ''; });
      setInput(JSON.stringify(o, null, 2));
    }
  }, [target]); // eslint-disable-line
  const start = async () => {
    const parsed = parseJsonBox(input);
    if (parsed === undefined) { ui.toast('red', 'Input is not valid JSON'); return; }
    setBusy(true);
    try {
      const r = await ui.run(() => post('/executions', { type, target, input: parsed, priority: Number(priority) || 0, idempotencyKey: key || undefined }));
      ui.toast('green', r.duplicate ? 'Already submitted (idempotency key)' : 'Execution #' + r.id + ' queued');
      onStarted(r.id);
    } catch (e) { /* shown */ } finally { setBusy(false); }
  };
  return (
    <Modal title="Start Execution" icon="play" onClose={onClose} width={680}
      footer={<><Button kind="ghost" onClick={onClose}>Cancel</Button><Button kind="primary" icon="play" disabled={!target || busy} onClick={start}>Start</Button></>}>
      <Field label="Type"><Select value={type} onChange={(v) => { setType(v); setTarget(''); setInput('{}'); }} options={[{ value: 'activity', label: 'Business Activity' }, { value: 'workflow', label: 'Workflow' }, { value: 'script', label: 'Business Script' }]} /></Field>
      <Field label="Target"><Select value={target} onChange={setTarget} options={[{ value: '', label: items.length ? 'Choose…' : 'Nothing available' }].concat(items.map((x: any) => ({ value: x.code, label: x.code + ' - ' + x.name + (x.enabled === false ? ' (disabled)' : '') + (x.projectStatus && x.projectStatus !== 'deployed' ? ' (project not deployed)' : '') })))} /></Field>
      {chosen && <div className="hint" style={{ margin: '-6px 0 10px 204px' }}>{chosen.description || ''} {chosen.type ? '· ' + chosen.type + ' activity' : ''} {chosen.inputArgs && chosen.inputArgs.length ? '· inputs: ' + chosen.inputArgs.map((a: any) => a.name + (a.required ? '*' : '') + ':' + a.type).join(', ') : ''}</div>}
      <Field label="Input"><JsonBox value={input} onChange={setInput} rows={8} args={type === 'activity' && chosen && chosen.inputArgs && chosen.inputArgs.length ? chosen.inputArgs : undefined} /></Field>
      <Field label="Priority" hint="Higher numbers are dispatched first (-100 to 100)."><input type="number" value={priority} onChange={(e) => setPriority(e.target.value)} /></Field>
      <Field label="Idempotency key" hint="Optional. Submitting the same key again returns the existing execution."><input value={key} onChange={(e) => setKey(e.target.value)} /></Field>
    </Modal>
  );
}

// ---- execution detail with live log ----
function ExecutionDetail({ id, onClose }: { id: number; onClose: () => void }) {
  const ui = useUi();
  const d = useData<any>('/executions/' + id);
  const [logs, setLogs] = useState<any[]>([]);
  const e = d.data;
  useEffect(() => { if (e) setLogs(e.logs || []); }, [e]);
  useEffect(() => live.watchExecution(id), [id]);
  useLive('executionLog', (l: any) => { if (l.executionId === id) setLogs((x) => x.concat([l]).slice(-2000)); });
  useLive('execution', (x: any) => { if (x && x.id === id) d.reload(); });
  useLive('executionProgress', (p: any) => { if (p.id === id && d.data) d.setData(Object.assign({}, d.data, { progress: p.progress })); });
  const act = async (a: string) => { await ui.run(() => post('/executions/' + id + '/' + a), 'Execution ' + a + ' requested'); d.reload(); };
  const active = e && ACTIVE.indexOf(e.status) >= 0;
  return (
    <Modal title={'Execution #' + id} icon="list" onClose={onClose} width={980}
      footer={e && <>
        {e.status === 'running' && (e.type === 'workflow' || e.type === 'activity') && <Button icon="pause" onClick={() => act('pause')}>Pause</Button>}
        {e.status === 'paused' && <Button icon="play" kind="success" onClick={() => act('resume')}>Resume</Button>}
        {active && <Button icon="stop" kind="danger" onClick={() => act('cancel')}>Cancel</Button>}
        {['failed', 'cancelled', 'timeout'].indexOf(e.status) >= 0 && <Button icon="restart" kind="primary" onClick={() => act('retry')}>Retry</Button>}
        <Button kind="ghost" onClick={onClose}>Close</Button>
      </>}>
      {!e ? <div className="empty">{d.error || 'Loading…'}</div> : <>
        <div className="grid g2 mb">
          <div className="kv">
            <div>Target</div><div><strong>{e.targetName}</strong> <span className="mono dim">{e.targetCode} v{e.targetVersion}</span></div>
            <div>Type / domain</div><div>{e.type} · {(e.domain || '').toUpperCase()}</div>
            <div>Status</div><div><StatusBadge status={e.status} /> {e.attempt > 1 ? <span className="dim">attempt {e.attempt}</span> : null}</div>
            <div>Progress</div><div><Progress value={e.progress} /></div>
            <div>Trigger</div><div>{e.triggerType}{e.triggerId ? ' #' + e.triggerId : ''} · {e.username || 'system'}</div>
          </div>
          <div className="kv">
            <div>Queued</div><div>{dt(e.queuedAt)}</div>
            <div>Started</div><div>{dt(e.startedAt)}</div>
            <div>Finished</div><div>{dt(e.finishedAt)}</div>
            <div>Duration</div><div>{dur(e.durationMs)}</div>
            <div>Timeout</div><div>{dur(e.timeoutMs)}</div>
            {e.correlationId && <><div>Correlation</div><div className="mono">{e.correlationId}</div></>}
            {e.parentId && <><div>Parent</div><div>#{e.parentId}</div></>}
          </div>
        </div>
        {e.error && <div className="banner red"><Icon name="alert" /><span className="log-msg">{e.error}</span></div>}
        <div className="grid g2 mb">
          <Field label="Input" wide><JsonBox readOnly value={json(e.input)} rows={6} /></Field>
          <Field label="Output" wide><JsonBox readOnly value={json(e.output)} rows={6} /></Field>
        </div>
        {e.state && e.type === 'workflow' && <Field label="Workflow state" wide><JsonBox readOnly value={json({ tokens: e.state.tokens, vars: e.state.vars, steps: e.state.steps })} rows={5} /></Field>}
        <div className="field-label" style={{ margin: '8px 0 6px' }}>Execution log {active && <span className="dim small">(live)</span>}</div>
        <div className="logbox">
          {logs.length ? logs.map((l, i) => <div key={i} className={'lv-' + l.level}>{time(l.ts)} [{String(l.level).toUpperCase()}]{l.step ? ' (' + l.step + ')' : ''} {l.message}</div>) : <div className="dim">No log entries</div>}
        </div>
      </>}
    </Modal>
  );
}

// ---- triggers & scheduler ----
function Triggers() {
  const ui = useUi();
  const s = useSession();
  const t = useData<any>('/triggers', { topics: ['ecu'] });
  const [edit, setEdit] = useState<any>(null);
  const manage = s.can('triggers.manage');
  const remove = async (x: any) => {
    if (!(await ui.confirm({ title: 'Delete trigger', message: 'Delete trigger "' + x.name + '"?', danger: true, confirmLabel: 'Delete' }))) return;
    await ui.run(() => del('/triggers/' + x.id), 'Trigger deleted'); t.reload();
  };
  const toggle = async (x: any) => {
    await ui.run(() => put('/triggers/' + x.id, Object.assign({}, x, { enabled: !x.enabled })), x.enabled ? 'Trigger disabled' : 'Trigger enabled'); t.reload();
  };
  const fire = async (x: any) => { const r = await ui.run(() => post('/triggers/' + x.id + '/fire')); ui.toast('green', 'Trigger fired', r && r.id ? 'Execution #' + r.id : undefined); t.reload(); };
  const runJob = async (j: any) => { const r = await ui.run(() => post('/scheduler/jobs/' + encodeURIComponent(j.name) + '/run')); ui.toast(r.lastError ? 'red' : 'green', j.name + (r.lastError ? ' failed' : ' completed'), r.lastError || undefined); t.reload(); };
  return (
    <>
      <Panel title="Triggers" icon="zap" className="mb" actions={<Button icon="plus" kind="primary" disabled={!manage} onClick={() => setEdit({ kind: 'schedule', targetType: 'activity', enabled: true, input: {} })}>New Trigger</Button>}>
        <p className="muted small">A trigger runs with the permissions of the user who last saved it. Schedules repeat at intervals or at set times; event triggers start their target when a business event happens.</p>
        <Table compact rows={t.data ? t.data.items : null} empty="No triggers defined"
          columns={[
            { key: 'name', label: 'Name', render: (x: any) => <strong>{x.name}</strong> },
            { key: 'kind', label: 'Kind', render: (x: any) => <Badge tone={x.kind === 'schedule' ? 'blue' : 'purple'}>{x.kind}</Badge> },
            { key: 'when', label: 'When', render: (x: any) => <span>{x.kind === 'schedule' ? describeSchedule(x.scheduleExpr) : x.eventCode + (x.filterExpr ? ', when ' + describe(parse(x.filterExpr).ast) : '')}</span> },
            { key: 'target', label: 'Target', render: (x: any) => x.targetType + ' ' + x.targetCode },
            { key: 'owner', label: 'Runs as' },
            { key: 'next', label: 'Next / last', render: (x: any) => <span className="small">{x.kind === 'schedule' && x.enabled ? 'next ' + dt(x.nextFireAt) : ''}<div className="dim">{x.lastFiredAt ? 'last ' + ago(x.lastFiredAt) + ' · ' + x.fireCount + '×' : 'never fired'}</div>{x.lastError && <div className="bad small">{x.lastError}</div>}</span> },
            { key: 'en', label: 'Enabled', render: (x: any) => <Toggle checked={x.enabled} disabled={!manage} onChange={() => toggle(x)} /> },
            { key: 'a', label: '', render: (x: any) => <div className="row">
              <button className="icon-btn" title="Fire now" disabled={!s.can('executions.run')} onClick={() => fire(x)}><Icon name="play" size={18} /></button>
              {manage && <button className="icon-btn" title="Edit" onClick={() => setEdit(x)}><Icon name="edit" size={18} /></button>}
              {manage && <button className="icon-btn" title="Delete" onClick={() => remove(x)}><Icon name="trash" size={18} /></button>}
            </div> }
          ]} />
      </Panel>
      <Panel title="System Jobs" icon="clock">
        <Table compact rows={t.data ? t.data.systemJobs : null} rowKey={(j: any) => j.name}
          columns={[
            { key: 'name', label: 'Job', render: (j: any) => <strong>{j.name}</strong> },
            { key: 'schedule', label: 'Schedule', render: (j: any) => <span className="mono">{j.schedule}</span> },
            { key: 'next', label: 'Next run', render: (j: any) => dt(j.next) },
            { key: 'last', label: 'Last run', render: (j: any) => j.lastRun ? dt(j.lastRun) : 'never' },
            { key: 'state', label: 'State', render: (j: any) => j.running ? <StatusBadge status="running" /> : j.lastError ? <span className="bad small">{j.lastError}</span> : <StatusBadge status="ok" /> },
            { key: 'a', label: '', render: (j: any) => <Button small icon="play" disabled={!s.can('server.control') || j.running} onClick={() => runJob(j)}>Run now</Button> }
          ]} />
      </Panel>
      {edit && <TriggerEditor trigger={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); t.reload(); }} />}
    </>
  );
}

// The fields of an event's data (its declared payload schema, { field: 'type' }), for conditions on it.
function payloadFields(ev: any): ExprField[] {
  const sc: any = ev && ev.payloadSchema && typeof ev.payloadSchema === 'object' ? ev.payloadSchema : {};
  const ty = (t: any): ExprField['type'] => { const x = String(t || '').replace('!', ''); return x === 'number' || x === 'integer' ? 'number' : x === 'boolean' ? 'bool' : x === 'date' ? 'date' : x === 'string' ? 'text' : 'any'; };
  const defs: { name: string; type: any }[] = Array.isArray(sc) ? sc.filter((d: any) => d && d.name) : Object.keys(sc).map((k) => ({ name: k, type: sc[k] }));
  const list: ExprField[] = defs.map((d) => ({ path: 'payload.' + d.name, label: d.name, type: ty(d.type) }));
  return list.length ? list : [{ path: 'payload.value', label: 'value', type: 'any' }];
}

function TriggerEditor({ trigger, onClose, onSaved }: { trigger: any; onClose: () => void; onSaved: () => void }) {
  const ui = useUi();
  const [f, setF] = useState<any>(Object.assign({ name: '', scheduleExpr: '@every 1m', eventCode: '', filterExpr: '', targetCode: '' }, trigger));
  const [input, setInput] = useState(json(trigger.input || {}));
  const events = useData<any>('/events');
  const cat = useData<any>(f.targetType === 'activity' ? '/activities' : f.targetType === 'workflow' ? '/workflows' : '/scripts');
  const set = (k: string, v: any) => setF(Object.assign({}, f, { [k]: v }));
  const save = async () => {
    const parsed = parseJsonBox(input);
    if (parsed === undefined) { ui.toast('red', 'Input is not valid JSON'); return; }
    const body = Object.assign({}, f, { input: parsed });
    try { await ui.run(() => (f.id ? put('/triggers/' + f.id, body) : post('/triggers', body)), 'Trigger saved'); onSaved(); } catch (e) { /* shown */ }
  };
  return (
    <Modal title={f.id ? 'Edit Trigger' : 'New Trigger'} icon="zap" onClose={onClose} width={700}
      footer={<><Button kind="ghost" onClick={onClose}>Cancel</Button><Button kind="primary" onClick={save}>Save</Button></>}>
      <Field label="Name"><input value={f.name} onChange={(e) => set('name', e.target.value)} /></Field>
      <Field label="Kind"><Select value={f.kind} onChange={(v) => set('kind', v)} options={[{ value: 'schedule', label: 'Schedule (cron / interval)' }, { value: 'event', label: 'Business event' }]} /></Field>
      {f.kind === 'schedule' && <Field label="Schedule"><ScheduleBuilder value={f.scheduleExpr || ''} onValue={(v) => set('scheduleExpr', v)} /></Field>}
      {f.kind === 'event' && <>
        <Field label="Event"><Select value={f.eventCode || ''} onChange={(v) => set('eventCode', v)} options={[{ value: '', label: 'Choose…' }].concat(((events.data && events.data.items) || []).map((e: any) => ({ value: e.code, label: e.code + ' - ' + e.name })))} /></Field>
        <Field label="Only when" hint="Optional condition on the event's data; nothing set: every event of this kind starts the target"><ExprBuilder kind="condition" fields={payloadFields(((events.data && events.data.items) || []).find((e: any) => e.code === f.eventCode))} value={f.filterExpr || ''} placeholder="every event" onValue={(v) => set('filterExpr', v)} /></Field>
      </>}
      <Field label="Target type"><Select value={f.targetType} onChange={(v) => setF(Object.assign({}, f, { targetType: v, targetCode: '' }))} options={['activity', 'workflow', 'script']} /></Field>
      <Field label="Target"><Select value={f.targetCode || ''} onChange={(v) => set('targetCode', v)} options={[{ value: '', label: 'Choose…' }].concat(((cat.data && cat.data.items) || []).map((x: any) => ({ value: x.code, label: x.code + ' - ' + x.name })))} /></Field>
      <Field label="Input" hint={f.kind === 'event' ? 'The event payload is passed as input.event.' : undefined}><JsonBox value={input} onChange={setInput} rows={5} /></Field>
      <Field label="Enabled"><Toggle checked={f.enabled !== false} onChange={(v) => set('enabled', v)} /></Field>
    </Modal>
  );
}

// ---- events ----
function Events() {
  const ui = useUi();
  const s = useSession();
  const catalog = useData<any>('/events', { topics: ['event'] });
  const [q, setQ] = useState('');
  const [code, setCode] = useState('');
  const [offset, setOffset] = useState(0);
  const log = useData<any>('/events/log?limit=50&offset=' + offset + (code ? '&code=' + encodeURIComponent(code) : '') + (q ? '&q=' + encodeURIComponent(q) : ''), { topics: ['event'] });
  const [pub, setPub] = useState<any>(null);
  const [newEv, setNewEv] = useState<any>(null);
  const [view, setView] = useState<any>(null);
  const publish = async () => {
    const payload = parseJsonBox(pub.payload);
    if (payload === undefined) { ui.toast('red', 'Payload is not valid JSON'); return; }
    try {
      const r = await ui.run(() => post('/events/publish', { code: pub.code, payload, eventUid: pub.uid || undefined }));
      ui.toast(r.duplicate ? 'yellow' : 'green', r.duplicate ? 'Duplicate event ignored' : 'Event published', r.duplicate ? undefined : (r.triggered || 0) + ' trigger(s) started');
      setPub(null); log.reload(); catalog.reload();
    } catch (e) { /* shown */ }
  };
  const createEvent = async () => {
    try { await ui.run(() => post('/events', newEv), 'Event defined'); setNewEv(null); catalog.reload(); } catch (e) { /* shown */ }
  };
  const removeEvent = async (e: any) => {
    if (!(await ui.confirm({ title: 'Delete event', message: 'Delete event definition ' + e.code + '?', danger: true, confirmLabel: 'Delete' }))) return;
    await ui.run(() => del('/events/' + e.id), 'Event deleted'); catalog.reload();
  };
  return (
    <>
      <Panel title="Business Events" icon="bell" className="mb" actions={<>
        <Button icon="plus" disabled={!s.can('workflows.manage')} onClick={() => setNewEv({ code: '', name: '', domain: 'common', description: '' })}>Define Event</Button>
        <Button icon="send" kind="primary" disabled={!s.can('events.publish')} onClick={() => setPub({ code: '', payload: '{}', uid: '' })}>Publish Event</Button>
      </>}>
        <Table compact rows={catalog.data ? catalog.data.items : null} empty="No events defined"
          columns={[
            { key: 'code', label: 'Code', render: (e: any) => <span className="mono">{e.code}</span> },
            { key: 'name', label: 'Name' },
            { key: 'domain', label: 'Domain', render: (e: any) => e.domain.toUpperCase() },
            { key: 'src', label: 'Source', render: (e: any) => e.system ? <Badge tone="gray">system</Badge> : e.packageName ? <Badge tone="green">{e.packageName}</Badge> : e.projectCode || 'user' },
            { key: 'subscribers', label: 'Triggers', align: 'right' },
            { key: 'today', label: 'Today', align: 'right' },
            { key: 'a', label: '', render: (e: any) => <div className="row">
              <button className="icon-btn" title="Show in log" onClick={() => { setCode(e.code); setOffset(0); }}><Icon name="search" size={17} /></button>
              {s.can('events.publish') && <button className="icon-btn" title="Publish" onClick={() => setPub({ code: e.code, payload: '{}', uid: '' })}><Icon name="send" size={17} /></button>}
              {!e.system && !e.packageName && s.can('workflows.manage') && <button className="icon-btn" title="Delete" onClick={() => removeEvent(e)}><Icon name="trash" size={17} /></button>}
            </div> }
          ]} />
      </Panel>
      <Panel title="Event Log" icon="history" actions={<div className="row">
        {code && <Button small kind="ghost" icon="x" onClick={() => setCode('')}>{code}</Button>}
        <input placeholder="Search payload / source" style={{ width: 240 }} onKeyDown={(e) => { if (e.key === 'Enter') { setQ((e.target as HTMLInputElement).value); setOffset(0); } }} />
      </div>}>
        <Table compact rows={log.data ? log.data.items : null} onRowClick={setView} empty="No events published yet"
          columns={[
            { key: 'createdAt', label: 'Time', render: (e: any) => <span className="nowrap">{dt(e.createdAt)}</span> },
            { key: 'code', label: 'Event', render: (e: any) => <span className="mono">{e.code}</span> },
            { key: 'source', label: 'Source' },
            { key: 'triggered', label: 'Triggered', align: 'right' },
            { key: 'payload', label: 'Payload', render: (e: any) => <span className="mono small dim">{JSON.stringify(e.payload).slice(0, 90)}</span> }
          ]} />
        {log.data && <Pager total={log.data.total} limit={50} offset={offset} onChange={setOffset} />}
      </Panel>
      {pub && (
        <Modal title="Publish Business Event" icon="send" onClose={() => setPub(null)} width={640}
          footer={<><Button kind="ghost" onClick={() => setPub(null)}>Cancel</Button><Button kind="primary" icon="send" disabled={!pub.code} onClick={publish}>Publish</Button></>}>
          <Field label="Event"><Select value={pub.code} onChange={(v) => setPub(Object.assign({}, pub, { code: v }))} options={[{ value: '', label: 'Choose…' }].concat(((catalog.data && catalog.data.items) || []).map((e: any) => ({ value: e.code, label: e.code + ' - ' + e.name })))} /></Field>
          <Field label="Payload"><JsonBox value={pub.payload} onChange={(v) => setPub(Object.assign({}, pub, { payload: v }))} rows={8} /></Field>
          <Field label="Event UID" hint="Optional. An event with a UID that was already published is ignored (duplicate protection)."><input value={pub.uid} onChange={(e) => setPub(Object.assign({}, pub, { uid: e.target.value }))} /></Field>
        </Modal>
      )}
      {newEv && (
        <Modal title="Define Business Event" icon="bell" onClose={() => setNewEv(null)} width={600}
          footer={<><Button kind="ghost" onClick={() => setNewEv(null)}>Cancel</Button><Button kind="primary" onClick={createEvent}>Create</Button></>}>
          <Field label="Code" hint="e.g. mes.order.completed"><input className="mono" value={newEv.code} onChange={(e) => setNewEv(Object.assign({}, newEv, { code: e.target.value }))} /></Field>
          <Field label="Name"><input value={newEv.name} onChange={(e) => setNewEv(Object.assign({}, newEv, { name: e.target.value }))} /></Field>
          <Field label="Domain"><Select value={newEv.domain} onChange={(v) => setNewEv(Object.assign({}, newEv, { domain: v }))} options={DOMAINS} /></Field>
          <Field label="Description"><input value={newEv.description} onChange={(e) => setNewEv(Object.assign({}, newEv, { description: e.target.value }))} /></Field>
        </Modal>
      )}
      {view && (
        <Modal title={'Event ' + view.code} icon="bell" onClose={() => setView(null)} width={680}>
          <div className="kv mb"><div>UID</div><div className="mono">{view.uid}</div><div>Time</div><div>{dt(view.createdAt)}</div><div>Source</div><div>{view.source}</div><div>Correlation</div><div className="mono">{view.correlationId || '—'}</div><div>Triggered</div><div>{view.triggered}</div></div>
          <JsonBox readOnly value={json(view.payload)} rows={10} />
        </Modal>
      )}
    </>
  );
}

// ---- execution settings ----
function ExecSettings() {
  const ui = useUi();
  const s = useSession();
  const cfg = useData<any>('/settings');
  const [f, setF] = useState<any>(null);
  useEffect(() => { if (cfg.data) setF(Object.assign({}, cfg.data.config.execution)); }, [cfg.data]);
  if (!s.can('settings.view')) return <Panel><div className="empty">Viewing execution settings requires settings.view</div></Panel>;
  if (!f) return <Panel><div className="empty">{cfg.error || 'Loading…'}</div></Panel>;
  const set = (k: string, v: any) => setF(Object.assign({}, f, { [k]: v }));
  const save = async () => {
    const body = { execution: { maxConcurrent: Number(f.maxConcurrent), defaultTimeoutMs: Number(f.defaultTimeoutMs), scriptMemoryMb: Number(f.scriptMemoryMb), historyRetentionDays: Number(f.historyRetentionDays) } };
    try { const r = await ui.run(() => put('/settings', body), 'Execution settings saved'); if (r.restartRequired) ui.toast('yellow', 'Restart required', 'Some changes take effect after Eagle Engine restarts.'); cfg.reload(); } catch (e) { /* shown */ }
  };
  const ro = !s.can('settings.manage');
  return (
    <Panel title="Execution Settings" icon="sliders" actions={<Button kind="primary" icon="check" disabled={ro} onClick={save}>Save</Button>}>
      <div className="form-grid">
        <Field label="Max concurrent" hint="Executions the ECU runs at the same time (1-64)."><input type="number" disabled={ro} value={f.maxConcurrent} onChange={(e) => set('maxConcurrent', e.target.value)} /></Field>
        <Field label="Default timeout (ms)" hint="Used when an activity or script has no own timeout."><input type="number" disabled={ro} value={f.defaultTimeoutMs} onChange={(e) => set('defaultTimeoutMs', e.target.value)} /></Field>
        <Field label="Script memory (MB)" hint="Heap limit of each Business Script worker."><input type="number" disabled={ro} value={f.scriptMemoryMb} onChange={(e) => set('scriptMemoryMb', e.target.value)} /></Field>
        <Field label="History retention (days)" hint="Finished executions older than this are removed by DataRetention."><input type="number" disabled={ro} value={f.historyRetentionDays} onChange={(e) => set('historyRetentionDays', e.target.value)} /></Field>
      </div>
      <ErrorText>{ro ? 'Read only: changing settings requires settings.manage' : null}</ErrorText>
    </Panel>
  );
}
