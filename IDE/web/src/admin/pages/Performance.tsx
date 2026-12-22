// Performance (Administer › Eagle Engine › Performance): the SRS 6.2 targets checked on this installation, with the
// hardware and the workload each check ran on. API and database are measured when the check runs; workflows from their
// runs, forms and dashboards from the App Runtime (each screen reports when its data was shown), deployment from
// package installs. Every check is kept, so a slower computer or a grown database shows up over time.
import { useEffect, useState } from 'react';
import { get, post } from '../api';
import { Icon } from '@shared/icons';
import { useSession } from '../store';
import { Badge, Btn, Empty, ErrorBox, fmtTime, Loading, PageHead, Panel, useAction, useLoad } from '@shared/ui';

interface Result { id: string; label: string; target: number; ok: boolean | null; n: number; p50: number | null; p95: number | null; max: number | null; how: string }
interface Run { id: number; at: string; username: string | null; ok: boolean; hardware: Record<string, any>; workload: Record<string, any>; results: Result[] }

interface LoadLevel { id: string; label: string; users: number; dbWorkers: number; seconds: number; requests: number; errors: number; limited: number; requestsPerSecond: number; p50: number | null; p95: number | null; max: number | null;
  transactions: number; transactionErrors: number; transactionsPerSecond: number; transactionP95: number | null; cpuEngine: number; cpuClients?: number; cpuComputer: number;
  workflowWorkers?: number; workflows?: number; workflowErrors?: number; workflowsPerMinute?: number | null; workflowP50?: number | null; workflowP95?: number | null; memoryPeakMb: number; heapPeakMb: number; databaseMb: number; databaseGrowthKb: number; baselineMs: number | null; recoveryMs: number | null }
interface LoadRun { id: number; at: string; username: string | null; seconds: number; hardware: Record<string, any>; levels: LoadLevel[]; extra: Record<string, any> }
interface LoadInfo { levels: { id: string; label: string; users: number }[]; status: { running: boolean; level: string | null; progress: number; error: string | null; lastId: number | null }; runs: LoadRun[] }

// Load test (SRS 15.3): concurrent users at the three levels, in the background; the page follows it.
function LoadTest() {
  const s = useSession();
  const { run, busy } = useAction();
  const info = useLoad(() => get<LoadInfo>('/performance/load'), []);
  const [seconds, setSeconds] = useState(10);
  const [workflow, setWorkflow] = useState('');
  const wfs = useLoad(() => (s.can('workflows.view') ? get<{ items: { code: string; name: string }[] }>('/workflows') : Promise.resolve({ items: [] })), []);
  const running = !!(info.data && info.data.status.running);
  useEffect(() => { if (!running) return; const t = setInterval(() => info.reload(), 1500); return () => clearInterval(t); }, [running]); // eslint-disable-line react-hooks/exhaustive-deps
  const start = () => run('Load test', () => post('/performance/load', workflow.trim() ? { seconds, workflow: workflow.trim() } : { seconds })).then(() => info.reload());
  const last = info.data && info.data.runs.length ? info.data.runs[0] : null;
  const num = (v: number | null | undefined, unit?: string) => (v === null || v === undefined ? '–' : v + (unit || ''));
  return (
    <Panel title="Load test" icon="users" className="load-test" actions={s.can('server.control') ? <>
      <span className="dim small">Workflow under load</span>
      <input className="load-workflow" list="load-workflows" placeholder="none" value={workflow} onChange={(e) => setWorkflow(e.target.value)} style={{ width: 140 }} disabled={running} title="The code of a workflow that runs by itself; it is run again and again during the load" />
      <datalist id="load-workflows">{(wfs.data ? wfs.data.items : []).map((w) => <option key={w.code} value={w.code}>{w.name}</option>)}</datalist>
      <span className="dim small">Seconds per level</span>
      <input type="number" min={2} max={120} value={seconds} onChange={(e) => setSeconds(Number(e.target.value) || 10)} style={{ width: 64 }} disabled={running} />
      <Btn kind="primary" icon="play" busy={busy === 'Load test' || running} onClick={start}>{running ? 'Running…' : 'Run load test'}</Btn>
    </> : null}>
      <p className="dim small">Concurrent users send signed-in API requests without pause, from a process of their own so their work is not counted as Eagle Engine's, while database workers run write transactions and, when you choose one, workflow workers run a workflow again and again, at three levels: {info.data ? info.data.levels.map((l) => l.label + ' (' + l.users + ' users)').join(', ') : ''}. It loads this Eagle Engine: run it when nobody works on it.</p>
      {info.error ? <ErrorBox error={info.error} /> : null}
      {info.data && info.data.status.running ? <div className="load-running"><span className="spin" /> Level {info.data.status.level} ({Math.round(info.data.status.progress * 100)} %)</div> : null}
      {info.data && info.data.status.error ? <ErrorBox error={'The last load test stopped: ' + info.data.status.error} /> : null}
      {last ? <>
        <div className="dim small">Test of {fmtTime(last.at)}{last.username ? ' by ' + last.username : ''} · {last.seconds} s per level · {last.hardware.cpu}, {last.hardware.cores} cores, {last.hardware.memoryGb} GB</div>
        <table className="table compact load-table"><thead><tr><th>Level</th><th>Users</th><th>Requests / s</th><th>95% within</th><th>Errors</th><th>Transactions / s</th>{last.extra.workflow ? <th>Workflows / min</th> : null}<th>CPU Eagle Engine</th><th>CPU computer</th><th>Memory peak</th><th>BizDB</th><th>Recovery</th></tr></thead>
          <tbody>{last.levels.map((l) => (
            <tr key={l.id} className={'load-' + l.id}><td><b>{l.label}</b></td><td>{l.users}</td><td className="mono">{l.requestsPerSecond}</td><td className="mono">{ms(l.p95)}</td>
              <td className={l.errors ? 'c-red' : ''}>{l.errors}{l.limited ? ' (+' + l.limited + ' limited)' : ''}</td><td className="mono">{l.transactionsPerSecond}</td>
              {last.extra.workflow ? <td className="mono" title={'95% within ' + ms(l.workflowP95 === undefined ? null : l.workflowP95)}>{num(l.workflowsPerMinute)}{l.workflowErrors ? ' (' + l.workflowErrors + ' failed)' : ''}</td> : null}
              <td className="mono" title={l.cpuClients !== undefined ? 'Virtual users: ' + l.cpuClients + ' %' : 'Virtual users ran inside Eagle Engine in this test'}>{l.cpuEngine} %</td><td className="mono">{l.cpuComputer} %</td><td className="mono">{l.memoryPeakMb} MB</td><td className="mono">{l.databaseMb} MB</td><td className="mono">{num(l.recoveryMs, ' ms')}</td></tr>
          ))}</tbody></table>
        <div className="info-rows mt">
          {last.extra.workflow ? <><span>Workflow under load</span><span>{last.extra.workflow}: {last.levels.map((l) => l.label + ' ' + num(l.workflowsPerMinute) + ' / min, 95% within ' + ms(l.workflowP95 === undefined ? null : l.workflowP95)).join(' · ')}</span></> : null}
          <span>Workflow throughput</span><span>in daily use, busiest minute of the last 7 days: {last.extra.workflowsPerMinutePeak} completed workflows ({last.extra.workflowsLast7Days} in 7 days)</span>
          <span>AI inference</span><span>{last.extra.aiInferences ? last.extra.aiInferences + ' answers in 30 days, ' + last.extra.aiAvgMs + ' ms on average' : 'no AI answers in the last 30 days'}</span>
          <span>Restore time</span><span>{last.extra.restores ? last.extra.restores + ' restores or test restores, ' + ms(last.extra.restoreAvgMs) + ' on average' : 'no restore yet (Backup › Test restore)'}</span>
        </div>
      </> : !running ? <Empty icon="users">No load test yet.</Empty> : null}
    </Panel>
  );
}

const ms = (v: number | null) => (v === null || v === undefined ? '–' : v >= 10000 ? (v / 1000).toFixed(0) + ' s' : v >= 1000 ? (v / 1000).toFixed(1) + ' s' : v + ' ms');

export default function Performance() {
  const s = useSession();
  const { run, busy } = useAction();
  const data = useLoad(() => get<{ targets: { id: string; label: string; target: number }[]; runs: Run[] }>('/performance'), []);
  const [shown, setShown] = useState<number | null>(null);
  const runs = data.data ? data.data.runs : [];
  const cur = runs.find((r) => r.id === shown) || runs[0] || null;
  const check = () => run('Performance check', () => post<Run>('/performance/check'), 'Performance checked').then((r) => { if (r) { setShown(null); data.reload(); } });

  return (
    <div className="page">
      <PageHead icon="gauge" title="Performance" subtitle="The SRS performance targets on this computer, with its hardware and data">
        <Btn kind="primary" icon="play" busy={busy === 'Performance check'} onClick={check}>Check now</Btn>
      </PageHead>
      {data.error ? <ErrorBox error={data.error} /> : !data.data ? <Loading /> : !cur ? (
        <Panel title="Targets" icon="gauge">
          <table className="table compact"><thead><tr><th>Operation</th><th>Target</th></tr></thead>
            <tbody>{data.data.targets.map((t) => <tr key={t.id}><td>{t.label}</td><td>under {ms(t.target)}</td></tr>)}</tbody></table>
          <Empty icon="gauge">No check yet: Check now measures the API and the database and reads the timings of workflows, screens and deployments.</Empty>
        </Panel>
      ) : <>
        <Panel title={'Check of ' + fmtTime(cur.at) + (cur.username ? ' by ' + cur.username : '')} icon="gauge" className="perf-panel"
          actions={<Badge status={cur.ok ? 'success' : 'warning'}>{cur.ok ? 'All targets met' : 'Targets missed'}</Badge>}>
          <table className="table compact perf-table">
            <thead><tr><th>Operation</th><th>Target</th><th>95% within</th><th>Median</th><th>Slowest</th><th>Samples</th><th>Result</th><th>Measured from</th></tr></thead>
            <tbody>{cur.results.map((r) => (
              <tr key={r.id} className={'perf-' + r.id}>
                <td><b>{r.label}</b></td><td>under {ms(r.target)}</td><td className="mono">{ms(r.p95)}</td><td className="mono">{ms(r.p50)}</td><td className="mono">{ms(r.max)}</td><td>{r.n}</td>
                <td>{r.ok === null ? <span className="dim">no data yet</span> : <span className={'perf-ok ' + (r.ok ? 'c-green' : 'c-red')}><Icon name={r.ok ? 'check' : 'alert'} size={13} /> {r.ok ? 'Met' : 'Missed'}</span>}</td>
                <td className="small dim">{r.how}</td>
              </tr>
            ))}</tbody>
          </table>
        </Panel>
        <div className="grid2">
          <Panel title="Hardware" icon="cpu">
            <div className="info-rows">
              <span>Processor</span><span>{cur.hardware.cpu} · {cur.hardware.cores} cores</span>
              <span>Memory</span><span>{cur.hardware.memoryGb} GB ({cur.hardware.freeMemoryGb} GB free)</span>
              <span>Operating system</span><span>{cur.hardware.os}</span>
              <span>Software</span><span>Node.js {cur.hardware.node} · MySQL {cur.hardware.mysql}</span>
            </div>
          </Panel>
          <Panel title="Workload" icon="db">
            <div className="info-rows">
              <span>BizDB</span><span>{cur.workload.databaseMb} MB in {cur.workload.tables} tables</span>
              <span>Business data</span><span>{cur.workload.businessTables} tables, about {cur.workload.businessRows} rows</span>
              <span>Executions</span><span>{cur.workload.executionsLastDay} in the last 24 hours</span>
              <span>Active users</span><span>{cur.workload.activeUsers}</span>
            </div>
          </Panel>
        </div>
        <Panel title="Earlier checks" icon="clock">
          <table className="table compact"><thead><tr><th>When</th><th>By</th><th>Result</th>{data.data.targets.map((t) => <th key={t.id}>{t.label}</th>)}</tr></thead>
            <tbody>{runs.map((r) => (
              <tr key={r.id} className={'clickable' + (cur && r.id === cur.id ? ' on' : '')} onClick={() => setShown(r.id)}>
                <td>{fmtTime(r.at)}</td><td>{r.username || '-'}</td><td><Badge status={r.ok ? 'success' : 'warning'}>{r.ok ? 'Met' : 'Missed'}</Badge></td>
                {data.data!.targets.map((t) => { const x = r.results.find((y) => y.id === t.id); return <td key={t.id} className={'mono ' + (x && x.ok === false ? 'c-red' : '')}>{x ? ms(x.p95) : '–'}</td>; })}
              </tr>
            ))}</tbody></table>
        </Panel>
      </>}
      <LoadTest />
      {!s.can('monitoring.view') ? null : <div className="dim small mt">Forms and dashboards are timed in the App Runtime from opening the screen until its data is shown; open some application screens to collect samples.</div>}
    </div>
  );
}
