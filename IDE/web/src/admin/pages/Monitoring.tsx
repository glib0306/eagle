// System Monitoring (mockup 39): host resources (live over WebSocket, 30 min or 24 h history), Eagle Engine services,
// domain applications, CPS devices, recent device alarms and events, the execution engine (ECU) with its active
// executions, service health and quick actions (services, logs, checks, restart). The one Health page of the IDE.
import React, { useEffect, useState } from 'react';
import { bridge, get, post } from '../api';
import { Icon } from '@shared/icons';
import { PageId, useSession, useTopic } from '../store';
import { AreaChart, Badge, Btn, ConfirmDialog, Donut, ErrorBox, fmtBytes, fmtTime, Kpis, label, Legend, Loading, Modal, PageHead, Panel, useLoad } from '@shared/ui';

// Executions (Operate) is a server page: go() opens it with a 'server:' link.
const EXECUTIONS = 'server:execution' as PageId;

export default function Monitoring() {
  const s = useSession();
  const mon = useLoad(() => get<any>('/monitoring'), []);
  const svc = useLoad(() => (s.can('services.view') ? get<any>('/services') : Promise.resolve(null)), []);
  const events = useLoad(() => (s.can('devices.view') ? get<{ items: any[] }>('/cps/events?limit=6').then((r) => r.items) : Promise.resolve([])), []);
  const integ = useLoad(() => (s.can('devices.view') ? get<{ items: any[] }>('/integrations').then((r) => r.items).catch(() => []) : Promise.resolve([])), []);
  const dash = useLoad(() => (s.can('server.view') ? get<any>('/dashboard') : Promise.resolve(null)), []);
  const [live, setLive] = useState(true);
  const [range, setRange] = useState<'30m' | '24h'>('30m');
  const [cur, setCur] = useState<any>(null);
  const [hist, setHist] = useState<any[]>([]);
  const [dlg, setDlg] = useState<React.ReactNode>(null);
  useEffect(() => { if (mon.data) { setCur(mon.data.resources); setHist(mon.data.history || []); } }, [mon.data]);
  useTopic('metrics', (m) => { if (!live) return; setCur(m); setHist((h) => h.concat([{ ts: m.ts, cpu: m.cpu, memory: m.memory, disk: m.disk }]).slice(-360)); }, [live]);
  useTopic(['services', 'deviceEvent', 'device'], () => { if (live) { svc.reload(); events.reload(); mon.reload(); } }, [live]);
  useTopic(['ecu', 'execution'], () => { if (live) dash.reload(); }, [live]);
  useEffect(() => { if (!live) return undefined; const t = setInterval(() => { mon.reload(); svc.reload(); }, 30000); return () => clearInterval(t); }, [live]); // eslint-disable-line react-hooks/exhaustive-deps

  const m = mon.data;
  const points = range === '24h' && m ? m.history24h || [] : hist;
  const labels = points.map((p: any) => { const d = new Date(p.ts); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); });
  const services: any[] = svc.data ? svc.data.services : [];
  const running = services.filter((x) => x.status === 'running').length;
  const health = !cur ? '-' : cur.cpu > 90 || cur.memory > 95 || (cur.disk || 0) > 95 || (services.length && running < services.length) ? 'Warning' : 'Good';
  const thr = m ? m.throughput.measurements.reduce((a: number, x: any) => a + x.n, 0) : 0;
  const dev = m ? m.devices : null;
  const perDomain = (d: string) => (svc.data ? svc.data.perDomain.find((x: any) => x.domain === d) : null);
  const serviceControl = (pick?: boolean) => setDlg(<ServiceControl canControl={s.can('services.control')} services={services} restartOnly={pick} onClose={() => setDlg(null)} onChanged={svc.reload} />);
  const viewLogs = () => setDlg(<LogsDialog onClose={() => setDlg(null)} />);
  const check = () => setDlg(<SystemCheckDialog onClose={() => setDlg(null)} />);
  const allServices = (action: 'start' | 'stop') => setDlg(<ConfirmDialog title={action === 'start' ? 'Start All Services' : 'Stop All Services'} danger={action === 'stop'} confirmLabel={action === 'start' ? 'Start' : 'Stop'}
    message={action === 'start' ? 'Start the ECU and the ERP, MES and CPS service engines?' : 'Stop the ERP, MES and CPS service engines and the ECU? Running executions are stopped and new ones are refused until the services start again.'}
    onClose={() => setDlg(null)} onConfirm={async () => { await post('/services/all/' + action); s.toast(action === 'start' ? 'Services started' : 'Services stopped', 'success'); svc.reload(); dash.reload(); }} />);
  const restartServer = () => setDlg(<ConfirmDialog title="Restart Eagle Engine" danger typeToConfirm="RESTART" confirmLabel="Restart" onClose={() => setDlg(null)}
    message="Eagle Engine restarts. Connected clients reconnect automatically; running executions are recovered after the restart."
    onConfirm={async () => { const r = await post<any>('/server/restart'); s.toast(r.message || 'Eagle Engine is restarting', 'info'); }} />);
  const ecu = dash.data ? dash.data.ecu : m ? m.ecu : null;
  const toggleFull = () => { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen().catch(() => bridge.window('maximize')); };
  return (
    <div className="page">
      <PageHead icon="desktop" title="System Monitoring" subtitle="Real-Time Monitoring of Server, Applications, Services, Devices and Operations">
        <Btn kind={live ? 'primary' : 'plain'} icon="refresh" onClick={() => { setLive(!live); if (!live) { mon.reload(); svc.reload(); events.reload(); } }} title={live ? 'Live updates on; click to pause' : 'Paused; click to resume'}>{live ? 'Real-Time' : 'Paused'}</Btn>
        <select value={range} onChange={(e) => setRange(e.target.value as any)} style={{ padding: '9px 12px', fontSize: 15 }}><option value="30m">Last 30 Minutes</option><option value="24h">Last 24 Hours</option></select>
        <Btn icon="fullscreen" onClick={toggleFull} title="Full screen" />
      </PageHead>
      {mon.error ? <ErrorBox error={mon.error} /> : null}
      <Kpis items={[
        { icon: 'cpu', label: 'CPU', value: cur ? Math.round(cur.cpu) + '%' : '-', color: 'green', spark: hist.slice(-30).map((x) => x.cpu) },
        { icon: 'chip', label: 'Memory', value: cur ? Math.round(cur.memory) + '%' : '-', color: 'blue', spark: hist.slice(-30).map((x) => x.memory), sub: cur ? fmtBytes(cur.memoryTotal - cur.memoryFree) + ' of ' + fmtBytes(cur.memoryTotal) : undefined },
        { icon: 'db', label: 'Disk', value: cur && cur.disk !== null ? Math.round(cur.disk) + '%' : '-', color: 'purple', spark: hist.slice(-30).map((x) => x.disk || 0) },
        { icon: 'sort', label: 'Data Throughput', value: thr + ' /h', color: 'slate', sub: 'measurements stored' },
        { icon: 'heart', label: 'System Health', value: health, color: health === 'Good' ? 'green' : 'yellow' }
      ]} />
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 0.95fr) minmax(0, 2.05fr)', gap: 14 }}>
        <Panel title="System Overview" icon="db">
          {!svc.data ? <Loading /> : services.map((x) => (
            <div key={x.id} className="service-row"><Icon name={x.status === 'running' ? 'checkCircle' : 'alert'} size={18} className={x.status === 'running' ? 'c-green' : 'c-red'} /><span className="grow">{x.name}</span><Badge status={x.status} /></div>
          ))}
        </Panel>
        <Panel title={'Resource Usage (' + (range === '24h' ? 'Last 24 Hours' : 'Last 30 Minutes') + ')'} icon="chart">
          <div className="row gap-l">
            <div className="grow">{points.length > 1 ? <AreaChart unit="%" max={100} labels={labels} series={[{ name: 'CPU', color: '#1e8bff', values: points.map((p: any) => p.cpu) }, { name: 'Memory', color: '#22d36b', values: points.map((p: any) => p.memory) }, { name: 'Disk', color: '#f5c518', values: points.map((p: any) => p.disk) }]} /> : <div className="dim">Collecting samples (every 5 s)...</div>}</div>
            <Legend items={[{ name: 'CPU', color: '#1e8bff' }, { name: 'Memory', color: '#22d36b' }, { name: 'Disk', color: '#f5c518' }]} />
          </div>
        </Panel>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 0.95fr) minmax(0, 1fr) minmax(0, 1.05fr)', gap: 14 }}>
        <Panel title="Application Monitoring" icon="layers">
          {['erp', 'mes', 'cps'].map((d) => {
            const x = services.find((y) => y.id === d); const p = perDomain(d);
            return (
              <div key={d} className="platform-row">
                <Icon name="layers" size={20} /><b style={{ width: 50 }}>{d.toUpperCase()}</b><i className={'dot ' + (x && x.status === 'running' ? 'green' : 'red')} />
                <Badge status={x ? x.status : 'unknown'}>{x && x.status === 'running' ? 'Online' : label(x ? x.status : 'unknown')}</Badge><span className="grow" />
                <span className="dim small" title="Executions today (failed)">{p ? p.executions + ' runs' + (p.failed ? ', ' + p.failed + ' failed' : '') : '0 runs'}</span><Icon name="chart" size={18} className="c-blue" />
              </div>
            );
          })}
        </Panel>
        <Panel title="Device Monitoring" icon="network">
          {!dev ? <Loading /> : (
            <div className="row gap-l">
              <Donut center={dev.total} sub="Devices" segments={[{ value: dev.online, color: '#22d36b' }, { value: dev.offline, color: '#6b7c99' }, { value: dev.warning, color: '#f5c518' }, { value: dev.disabled + dev.unsupported, color: '#9b6bff' }]} />
              <div className="grow"><Legend items={[{ name: 'Online', color: '#22d36b', value: dev.online }, { name: 'Offline', color: '#6b7c99', value: dev.offline }, { name: 'Alarm / warning', color: '#f5c518', value: dev.warning }, { name: 'Disabled', color: '#9b6bff', value: dev.disabled + dev.unsupported }]} /></div>
            </div>
          )}
        </Panel>
        <Panel title="Alarms & Events (Recent)" icon="bell" actions={<button className="link" onClick={() => s.go('devices')}>View All <Icon name="chevronRight" size={12} /></button>}>
          {(events.data || []).map((e: any) => (
            <div key={e.id} className="service-row"><Icon name={e.severity === 'info' ? 'info' : 'alert'} size={18} className={e.severity === 'error' ? 'c-red' : e.severity === 'warning' ? 'c-yellow' : 'c-blue'} /><span className="grow ellipsis">{e.message} ({e.deviceCode})</span><span className="dim small">{fmtTime(e.createdAt).slice(11)}</span></div>
          ))}
          {events.data && !events.data.length ? <div className="dim">No device events.</div> : null}
        </Panel>
      </div>
      <div>
        <Panel title="Execution Engine (ECU)" icon="ecu" actions={<button className="link" onClick={() => s.go(EXECUTIONS)}>Executions <Icon name="chevronRight" size={12} /></button>}>
          {!ecu ? <Loading /> : (
            <>
              <div className="row gap"><Badge status={ecu.status === 'running' ? 'running' : ecu.status === 'paused' ? 'warning' : 'stopped'}>{label(ecu.status || 'unknown')}</Badge><span className="dim small">Slots in use:</span> <b>{(ecu.running || 0) + ' / ' + (ecu.maxConcurrent || 0)}</b><span className="dim small">Queued:</span> <b>{ecu.queued || 0}</b></div>
              <div className="svc-tiles mt" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
                {[{ n: 'Running', v: ecu.running, c: 'c-blue' }, { n: 'Completed today', v: ecu.completedToday, c: 'c-green' }, { n: 'Errors today', v: ecu.failedToday, c: 'c-red' }].map((x) => <div key={x.n} className="tile" style={{ cursor: 'default' }}><b className={x.c} style={{ fontSize: 22 }}>{x.v || 0}</b>{x.n}</div>)}
              </div>
              {dash.data ? (
                <table className="table compact mt"><thead><tr><th>ID</th><th>Target</th><th>Status</th><th>Progress</th><th>User</th></tr></thead>
                  <tbody>{dash.data.executions.map((e: any) => <tr key={e.id} className="clickable" onClick={() => s.go(EXECUTIONS)}><td>{e.id}</td><td>{e.targetName || e.targetCode} <span className="dim small">{e.type}</span></td><td><Badge status={e.status} /></td><td>{e.progress === null || e.progress === undefined ? '-' : Math.round(e.progress) + '%'}</td><td>{e.username || '-'}</td></tr>)}
                    {!dash.data.executions.length ? <tr><td colSpan={5} className="dim">No running or queued executions</td></tr> : null}</tbody></table>
              ) : null}
            </>
          )}
        </Panel>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.9fr) minmax(0, 1fr)', gap: 14 }}>
        <Panel title="Service Health" icon="gear">
          <div className="svc-tiles">
            {[
              { n: 'Services', i: 'services', ok: services.length > 0 && running === services.length, t: running + ' / ' + services.length },
              { n: 'API', i: 'code', ok: !!services.find((x) => x.id === 'api' && x.status === 'running'), t: 'Normal' },
              { n: 'WebSocket', i: 'network', ok: s.conn.ws === 'open', t: s.conn.ws === 'open' ? 'Normal' : label(s.conn.ws) },
              { n: 'Database', i: 'db', ok: !!services.find((x) => x.id === 'data' && x.status === 'running'), t: 'Normal' },
              { n: 'Integration', i: 'refresh', ok: !(integ.data || []).some((x: any) => x.enabled && x.status === 'error'), t: (integ.data || []).length + ' configured' }
            ].map((x) => <div key={x.n} className={'tile ' + (x.ok ? 't-green' : '')} style={{ cursor: 'default' }}><Icon name={x.i} size={30} />{x.n}<Badge status={x.ok ? 'ok' : 'warning'}><Icon name={x.ok ? 'checkCircle' : 'alert'} size={12} />{x.ok ? x.t : x.t === 'Normal' ? 'Problem' : x.t}</Badge></div>)}
          </div>
        </Panel>
        <Panel title="Quick Actions" icon="rocket">
          <div className="tiles" style={{ gridTemplateColumns: '1fr 1fr' }}>
            <Btn icon="play" onClick={() => serviceControl()} disabled={!s.can('services.view')}>Service Control</Btn>
            <Btn icon="file" onClick={viewLogs} disabled={!s.can('logs.view')}>View Logs</Btn>
            <Btn icon="refresh" onClick={() => serviceControl(true)} disabled={!s.can('services.control')}>Restart Service</Btn>
            <Btn icon="shield" onClick={check}>System Check</Btn>
            <Btn icon="play" onClick={() => allServices('start')} disabled={!s.can('services.control') || !s.can('server.control')}>Start All Services</Btn>
            <Btn icon="stop" onClick={() => allServices('stop')} disabled={!s.can('services.control') || !s.can('server.control')}>Stop All Services</Btn>
            <Btn icon="restart" kind="danger" onClick={restartServer} disabled={!s.can('server.control')}>Restart Eagle Engine</Btn>
          </div>
          {!s.can('services.control') ? <div className="dim small mt">Starting and stopping services needs services.control.</div> : null}
          <span className="grow" />
        </Panel>
      </div>
      {dlg}
    </div>
  );
}

export function ServiceControl({ canControl, services, restartOnly, onClose, onChanged }: { canControl: boolean; services: any[]; restartOnly?: boolean; onClose(): void; onChanged(): Promise<void> }) {
  const s = useSession();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<React.ReactNode>(null);
  const act = (x: any, a: string) => setConfirm(<ConfirmDialog title={label(a) + ' ' + x.name} danger={a !== 'start'} confirmLabel={label(a)}
    message={a === 'stop' ? 'Activities of this service are refused while it is stopped.' : a === 'restart' ? 'The service stops and starts again; running executions of it finish first or fail.' : 'The service starts.'}
    onClose={() => setConfirm(null)} onConfirm={async () => { setBusy(x.id); try { await post('/services/' + x.id + '/' + a); s.toast(x.name + ': ' + a + ' done', 'success'); await onChanged(); } finally { setBusy(null); } }} />);
  return (
    <Modal title={restartOnly ? 'Restart Service' : 'Service Control'} icon="services" onClose={onClose} wide footer={<Btn onClick={onClose}>Close</Btn>}>
      <table className="table">
        <thead><tr><th>Service</th><th>Status</th><th>Since</th><th /></tr></thead>
        <tbody>{services.map((x) => (
          <tr key={x.id}><td>{x.name}</td><td><Badge status={x.status} /></td><td>{fmtTime(x.startedAt)}</td>
            <td className="actions">{x.controllable && canControl ? (busy === x.id ? <span className="spin" /> : <>
              {!restartOnly && x.status !== 'running' ? <Btn small icon="play" onClick={() => act(x, 'start')}>Start</Btn> : null}
              {!restartOnly && x.status === 'running' ? <Btn small icon="stop" onClick={() => act(x, 'stop')}>Stop</Btn> : null}
              <Btn small icon="restart" onClick={() => act(x, 'restart')}>Restart</Btn></>) : <span className="dim small">{x.controllable ? 'needs services.control' : 'always on'}</span>}</td></tr>
        ))}</tbody>
      </table>
      {confirm}
    </Modal>
  );
}

export function LogsDialog({ onClose }: { onClose(): void }) {
  const [level, setLevel] = useState('all');
  const l = useLoad(() => get<{ items: any[] }>('/logs/system?limit=200&level=' + level).then((r) => r.items), [level]);
  return (
    <Modal title="System Logs" icon="file" onClose={onClose} wide footer={<><select value={level} onChange={(e) => setLevel(e.target.value)}>{['all', 'info', 'warn', 'error'].map((x) => <option key={x} value={x}>{label(x)}</option>)}</select><span className="grow" /><Btn icon="refresh" onClick={l.reload}>Refresh</Btn><Btn onClick={onClose}>Close</Btn></>}>
      {l.error ? <ErrorBox error={l.error} /> : !l.data ? <Loading /> : (
        <div className="scroll" style={{ maxHeight: 480 }}>
          <table className="table compact"><thead><tr><th>Time</th><th>Level</th><th>Module</th><th>Message</th></tr></thead>
            <tbody>{l.data.map((x: any) => <tr key={x.id}><td className="nowrap">{fmtTime(x.ts)}</td><td><Badge status={x.level === 'error' ? 'error' : x.level === 'warn' ? 'warning' : 'blue'}>{x.level}</Badge></td><td>{x.module}</td><td>{x.message}</td></tr>)}</tbody></table>
        </div>
      )}
    </Modal>
  );
}

export function SystemCheckDialog({ onClose }: { onClose(): void }) {
  const c = useLoad(() => get<any>('/system/check'), []);
  return (
    <Modal title="System Check" icon="shield" onClose={onClose} footer={<><Btn icon="refresh" onClick={c.reload} busy={c.loading}>Check again</Btn><Btn onClick={onClose}>Close</Btn></>}>
      {c.error ? <ErrorBox error={c.error} /> : !c.data ? <Loading /> : (
        <>
          <div className={'status-chip ' + (c.data.ok ? '' : 'warning')} style={{ marginBottom: 12 }}><Icon name={c.data.ok ? 'checkCircle' : 'alert'} size={16} />{c.data.ok ? 'All checks passed' : c.data.checks.filter((x: any) => x.status !== 'ok').length + ' item(s) need attention'}</div>
          {c.data.checks.map((x: any) => (
            <div key={x.id} className="platform-row"><Icon name={x.status === 'ok' ? 'checkCircle' : 'alert'} size={18} className={x.status === 'ok' ? 'c-green' : x.status === 'warn' ? 'c-yellow' : 'c-red'} /><b style={{ width: 200 }}>{x.name}</b><span className="grow dim">{x.detail}</span></div>
          ))}
        </>
      )}
    </Modal>
  );
}
