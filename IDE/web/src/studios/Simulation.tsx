// Simulation studio: test suites of activity / workflow / script runs with expected results, and load tests
// that measure throughput and latency of the ECU. Every run is a real execution on Eagle Engine.
import { useEffect, useRef, useState } from 'react';
import { get, runAndWait, Execution, Activity, errorText } from '../api';
import { useWs, useLoad } from '../store';
import { Btn, Select, Field, Input, Empty, JsonBox, Badge, Tabs, fmtDur, uid } from '../ui';
import { Icon } from '@shared/icons';
import { BarChart } from '../lib/charts';
import { DesignerProps } from './index';

interface Case { id: string; name: string; type: string; target: string; input: any; expect: any; expectStatus: string }
interface CaseResult { status: 'passed' | 'failed' | 'running'; exec?: Execution; diffs?: string[]; ms?: number; error?: string }

// Every key of `expected` must be present in `actual` with an equal value (objects compared recursively).
export function partialMatch(expected: any, actual: any, path?: string): string[] {
  const p = path || 'output';
  if (expected === null || typeof expected !== 'object') {
    // eslint-disable-next-line eqeqeq
    return expected === actual || (typeof expected === 'number' && typeof actual === 'number' && Math.abs(expected - actual) < 1e-9) ? [] : [p + ': expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual)];
  }
  if (actual === null || typeof actual !== 'object') return [p + ': expected an ' + (Array.isArray(expected) ? 'array' : 'object') + ', got ' + JSON.stringify(actual)];
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return [p + ': expected an array'];
    if (expected.length !== actual.length) return [p + ': expected ' + expected.length + ' item(s), got ' + actual.length];
    return expected.reduce((acc: string[], v, i) => acc.concat(partialMatch(v, actual[i], p + '[' + i + ']')), []);
  }
  return Object.keys(expected).reduce((acc: string[], k) => acc.concat(partialMatch(expected[k], actual[k], p + '.' + k)), []);
}

export function percentile(sorted: number[], q: number) { if (!sorted.length) return 0; const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1)); return sorted[i]; }

export default function TestSuiteEditor({ res, content, setContent, readOnly, register, active }: DesignerProps) {
  const ws = useWs();
  const [tab, setTab] = useState('cases');
  const cases: Case[] = content.cases || [];
  const [sel, setSel] = useState(0);
  const [results, setResults] = useState<Record<string, CaseResult>>({});
  const [running, setRunning] = useState(false);
  const targets = useLoad(async () => {
    const [a, w, s] = await Promise.all([get<{ items: Activity[] }>('/activities'), get<{ items: any[] }>('/workflows'), get<{ items: any[] }>('/scripts')]);
    return { activity: a.items.map((x) => x.code), workflow: w.items.map((x) => x.code), script: s.items.map((x) => x.code) } as Record<string, string[]>;
  }, []);
  const setCases = (c: Case[]) => setContent(Object.assign({}, content, { cases: c }));
  const patch = (p: Partial<Case>) => setCases(cases.map((c, i) => (i === sel ? Object.assign({}, c, p) : c)));
  const c = cases[sel];

  const runCase = async (tc: Case) => {
    setResults((r) => Object.assign({}, r, { [tc.id]: { status: 'running' } }));
    const t0 = Date.now();
    try {
      const e = await runAndWait(tc.type, tc.target, tc.input || {}, undefined, 120000);
      const diffs: string[] = [];
      if ((tc.expectStatus || 'completed') !== e.status) diffs.push('status: expected ' + (tc.expectStatus || 'completed') + ', got ' + e.status + (e.error ? ' (' + e.error + ')' : ''));
      if (e.status === 'completed' && tc.expect && Object.keys(tc.expect).length) diffs.push(...partialMatch(tc.expect, e.output));
      const r: CaseResult = { status: diffs.length ? 'failed' : 'passed', exec: e, diffs, ms: Date.now() - t0 };
      setResults((x) => Object.assign({}, x, { [tc.id]: r }));
      ws.log(r.status === 'passed' ? 'success' : 'error', res.code, tc.name + ': ' + r.status + (diffs.length ? ': ' + diffs.join('; ') : ''));
      return r;
    } catch (e: any) {
      const r: CaseResult = { status: 'failed', error: errorText(e), ms: Date.now() - t0 };
      setResults((x) => Object.assign({}, x, { [tc.id]: r }));
      ws.log('error', res.code, tc.name + ': ' + r.error);
      return r;
    }
  };
  const runAll = async () => {
    if (!cases.length) return;
    setRunning(true); setResults({});
    let passed = 0;
    for (const tc of cases) { const r = await runCase(tc); if (r.status === 'passed') passed++; }
    setRunning(false);
    ws.toast(passed + ' of ' + cases.length + ' test case(s) passed', passed === cases.length ? 'success' : 'error');
  };
  useEffect(() => { register({ test: runAll, run: runAll }); });
  const passed = cases.filter((x) => results[x.id] && results[x.id].status === 'passed').length;
  const failed = cases.filter((x) => results[x.id] && results[x.id].status === 'failed').length;
  useEffect(() => { if (active) ws.setStatus({ Cases: String(cases.length), Passed: String(passed), Failed: String(failed) }); }, [active, cases.length, passed, failed]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="sim">
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'cases', label: 'Test Cases', icon: 'test' }, { id: 'load', label: 'Load Simulation', icon: 'bolt' }]}
        right={tab === 'cases' ? <><span className="dim small">{passed} passed · {failed} failed</span><Btn small kind="primary" icon="play" busy={running} disabled={!cases.length || !ws.can('executions.run')} onClick={runAll}>Run all</Btn></> : null} />
      {tab === 'cases' ? (
        <div className="split-2">
          <div className="side-list">
            <div className="side-head"><b>Cases</b><span className="grow" />
              <Btn small icon="plus" disabled={readOnly} onClick={() => { setCases(cases.concat([{ id: uid('t'), name: 'Case ' + (cases.length + 1), type: 'activity', target: '', input: {}, expect: {}, expectStatus: 'completed' }])); setSel(cases.length); }}>Case</Btn></div>
            {cases.map((x, i) => {
              const r = results[x.id];
              return (
                <div key={x.id} className={'list-item' + (i === sel ? ' active' : '')} onClick={() => setSel(i)}>
                  <Icon name={!r ? 'dot' : r.status === 'running' ? 'refresh' : r.status === 'passed' ? 'check' : 'x'} size={13} className={!r ? 'dim' : r.status === 'passed' ? 'c-green' : r.status === 'failed' ? 'c-red' : 'spin'} />
                  <div className="grow"><div className="ellipsis">{x.name}</div><div className="dim small">{x.type} · {x.target || '?'}</div></div>
                  {r && r.ms !== undefined ? <span className="dim small">{fmtDur(r.ms)}</span> : null}
                </div>
              );
            })}
            {!cases.length ? <Empty icon="test">No test cases</Empty> : null}
          </div>
          <div className="pad scroll grow">
            {!c ? <Empty icon="test">Add a test case: a target, its input and the output you expect.</Empty> : (
              <>
                <div className="form-grid">
                  <Field label="Name"><Input value={c.name} onValue={(v) => patch({ name: v })} disabled={readOnly} /></Field>
                  <Field label="Expected status"><Select value={c.expectStatus || 'completed'} onValue={(v) => patch({ expectStatus: v })} options={['completed', 'failed']} disabled={readOnly} /></Field>
                  <Field label="Type"><Select value={c.type} onValue={(v) => patch({ type: v, target: '' })} options={['activity', 'workflow', 'script']} disabled={readOnly} /></Field>
                  <Field label="Target"><Select value={c.target} onValue={(v) => patch({ target: v })} placeholder="(choose)" options={targets.data ? targets.data[c.type] || [] : []} disabled={readOnly} /></Field>
                </div>
                <div className="row gap top">
                  <div className="grow"><div className="dim small">Input</div><JsonBox value={c.input || {}} onValue={(v) => patch({ input: v })} rows={10} readOnly={readOnly} /></div>
                  <div className="grow"><div className="dim small">Expected output (partial: only these keys are compared)</div><JsonBox value={c.expect || {}} onValue={(v) => patch({ expect: v })} rows={10} readOnly={readOnly} /></div>
                </div>
                <div className="row gap">
                  <Btn kind="primary" icon="play" disabled={!c.target || !ws.can('executions.run')} busy={results[c.id] && results[c.id].status === 'running'} onClick={() => runCase(c)}>Run case</Btn>
                  {results[c.id] && results[c.id].exec && results[c.id].exec!.status === 'completed' && !readOnly ? <Btn icon="copy" onClick={() => patch({ expect: results[c.id].exec!.output || {} })}>Use actual output as expected</Btn> : null}
                  <span className="grow" />
                  {!readOnly ? <Btn kind="danger" small icon="trash" onClick={() => { setCases(cases.filter((_, i) => i !== sel)); setSel(Math.max(0, sel - 1)); }}>Delete case</Btn> : null}
                </div>
                {results[c.id] ? <ResultView r={results[c.id]} /> : null}
              </>
            )}
          </div>
        </div>
      ) : <LoadTest content={content} setContent={setContent} readOnly={readOnly} targets={targets.data} source={res.code} />}
    </div>
  );
}

function ResultView({ r }: { r: CaseResult }) {
  const ws = useWs();
  if (r.status === 'running') return <div className="dim mt"><span className="spin" /> Running…</div>;
  return (
    <div className={'result-box ' + r.status}>
      <div className="row gap"><Badge status={r.status === 'passed' ? 'completed' : 'failed'}>{r.status}</Badge>{r.ms !== undefined ? <span className="dim small">{fmtDur(r.ms)}</span> : null}
        {r.exec ? <a className="link small" onClick={() => ws.open('debug', r.exec!.id, 'Execution #' + r.exec!.id, 'bug')}>Execution #{r.exec.id}</a> : null}</div>
      {r.error ? <div className="error-text">{r.error}</div> : null}
      {(r.diffs || []).map((d) => <div key={d} className="problem"><Icon name="x" size={12} />{d}</div>)}
      {r.exec ? <pre className="json-view">{JSON.stringify(r.exec.output, null, 2)}</pre> : null}
    </div>
  );
}

function LoadTest({ content, setContent, readOnly, targets, source }: { content: any; setContent(c: any): void; readOnly: boolean; targets: Record<string, string[]> | null; source: string }) {
  const ws = useWs();
  const load = content.load || { target: '', type: 'activity', input: {}, count: 20, concurrency: 4 };
  const setLoad = (p: any) => setContent(Object.assign({}, content, { load: Object.assign({}, load, p) }));
  const [stats, setStats] = useState<{ done: number; ok: number; failed: number; durations: number[]; started: number; finished?: number; errors: Record<string, number> } | null>(null);
  const stop = useRef(false);
  const [running, setRunning] = useState(false);
  const start = async () => {
    const count = Math.max(1, Math.min(1000, Number(load.count) || 1)); const conc = Math.max(1, Math.min(32, Number(load.concurrency) || 1));
    if (!window.confirm('Start ' + count + ' real executions of ' + load.type + ' ' + load.target + ' on Eagle Engine (' + conc + ' at a time)?')) return;
    stop.current = false; setRunning(true);
    const st = { done: 0, ok: 0, failed: 0, durations: [] as number[], started: Date.now(), errors: {} as Record<string, number> };
    setStats(Object.assign({}, st));
    let next = 0;
    const worker = async () => {
      while (!stop.current && next < count) {
        next++;
        const t0 = Date.now();
        try {
          const e = await runAndWait(load.type, load.target, load.input || {}, undefined, 300000);
          if (e.status === 'completed') st.ok++; else { st.failed++; const k = e.error || e.status; st.errors[k] = (st.errors[k] || 0) + 1; }
          st.durations.push(e.durationMs !== null && e.durationMs !== undefined ? e.durationMs : Date.now() - t0);
        } catch (err: any) { st.failed++; const k = errorText(err); st.errors[k] = (st.errors[k] || 0) + 1; st.durations.push(Date.now() - t0); }
        st.done++; setStats(Object.assign({}, st, { durations: st.durations.slice() }));
      }
    };
    await Promise.all(Array.from({ length: conc }, worker));
    setStats(Object.assign({}, st, { finished: Date.now() }));
    setRunning(false);
    const sorted = st.durations.slice().sort((a, b) => a - b);
    ws.log(st.failed ? 'warn' : 'success', source, 'Load test: ' + st.done + ' run(s), ' + st.ok + ' ok, ' + st.failed + ' failed, p50 ' + fmtDur(percentile(sorted, 0.5)) + ', p95 ' + fmtDur(percentile(sorted, 0.95)));
  };
  const sorted = stats ? stats.durations.slice().sort((a, b) => a - b) : [];
  const elapsed = stats ? ((stats.finished || Date.now()) - stats.started) / 1000 : 0;
  const buckets = (() => {
    if (!sorted.length) return [];
    const max = sorted[sorted.length - 1]; const n = 10; const w = Math.max(1, Math.ceil((max + 1) / n));
    const out = Array.from({ length: n }, (_, i) => ({ label: fmtDur(i * w) + '+', value: 0 }));
    sorted.forEach((d) => { out[Math.min(n - 1, Math.floor(d / w))].value++; });
    return out;
  })();
  return (
    <div className="pad scroll">
      <p className="dim">Runs the target many times in parallel and measures the ECU's throughput and latency. These are real executions: choose a target that is safe to repeat (no equipment commands).</p>
      <div className="form-grid">
        <Field label="Type"><Select value={load.type} onValue={(v) => setLoad({ type: v, target: '' })} options={['activity', 'workflow', 'script']} disabled={readOnly || running} /></Field>
        <Field label="Target"><Select value={load.target} onValue={(v) => setLoad({ target: v })} placeholder="(choose)" options={targets ? targets[load.type] || [] : []} disabled={readOnly || running} /></Field>
        <Field label="Executions (max 1000)"><Input type="number" value={load.count} onValue={(v) => setLoad({ count: Number(v) })} disabled={readOnly || running} /></Field>
        <Field label="Concurrency (max 32)"><Input type="number" value={load.concurrency} onValue={(v) => setLoad({ concurrency: Number(v) })} disabled={readOnly || running} /></Field>
      </div>
      <div className="dim small">Input</div>
      <JsonBox value={load.input || {}} onValue={(v) => setLoad({ input: v })} rows={5} readOnly={readOnly || running} />
      <div className="row gap mt">
        {running ? <Btn kind="danger" icon="stop" onClick={() => { stop.current = true; }}>Stop</Btn> : <Btn kind="primary" icon="bolt" disabled={!load.target || !ws.can('executions.run')} onClick={start}>Start load test</Btn>}
      </div>
      {stats ? (
        <>
          <div className="kpis mt">
            <div className="kpi"><small>Completed</small><b>{stats.done} / {Math.max(1, Math.min(1000, Number(load.count) || 1))}</b></div>
            <div className="kpi"><small>Succeeded</small><b className="c-green">{stats.ok}</b></div>
            <div className="kpi"><small>Failed</small><b className={stats.failed ? 'c-red' : ''}>{stats.failed}</b></div>
            <div className="kpi"><small>Throughput</small><b>{elapsed ? (stats.done / elapsed).toFixed(2) : '0'}/s</b></div>
            <div className="kpi"><small>p50</small><b>{fmtDur(percentile(sorted, 0.5))}</b></div>
            <div className="kpi"><small>p95</small><b>{fmtDur(percentile(sorted, 0.95))}</b></div>
            <div className="kpi"><small>Max</small><b>{fmtDur(sorted[sorted.length - 1] || 0)}</b></div>
          </div>
          <div className="progress"><div style={{ width: (stats.done / Math.max(1, Number(load.count) || 1)) * 100 + '%' }} /></div>
          <h4>Latency distribution</h4>
          <BarChart type="bar" data={buckets} height={220} />
          {Object.keys(stats.errors).length ? <><h4>Errors</h4>{Object.keys(stats.errors).map((k) => <div key={k} className="problem"><Icon name="alert" size={12} />{stats.errors[k]} × {k}</div>)}</> : null}
        </>
      ) : null}
    </div>
  );
}
