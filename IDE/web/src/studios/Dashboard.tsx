// IDE start page: studios, quick tools, Eagle Engine status, resource use, recent projects and executions.
import { useState } from 'react';
import { bridge, get, Project, Execution } from '../api';
import { useWs, useLoad, useTopic } from '../store';
import { Icon, EagleLogo } from '@shared/icons';
import { Badge, fmtTime, fmtDur, ErrorBox } from '../ui';
import { STUDIOS } from '../kinds';
import { openStudio, NewDialog } from '../App';

const QUICK: { label: string; icon: string; kind?: string; studio?: string; tab?: [string, string, string, string] }[] = [
  { label: 'Form Designer', icon: 'form', kind: 'form' },
  { label: 'Report Designer', icon: 'report', kind: 'report' },
  { label: 'UI Builder', icon: 'grid', kind: 'page' },
  { label: 'Process Designer', icon: 'workflow', kind: 'workflow' },
  { label: 'API Designer', icon: 'api', kind: 'api' },
  { label: 'Data Modeler', icon: 'db', kind: 'datamodel' },
  { label: 'Map (Leaflet)', icon: 'map', kind: 'map' },
  { label: 'Hardware I/O', icon: 'chip', studio: 'hardware' },
  { label: 'Serial (USB)', icon: 'usb', studio: 'hardware' },
  { label: 'Camera', icon: 'camera', studio: 'hardware' },
  { label: 'Device Adapter', icon: 'plug', kind: 'ioconfig' }
];

export default function Dashboard({ active }: { active: boolean }) {
  const ws = useWs();
  const [creating, setCreating] = useState<string | null>(null);
  const dash = useLoad(() => get<any>('/dashboard'), []);
  const projects = useLoad(() => get<{ items: Project[] }>('/projects'), []);
  const recent = useLoad(() => get<{ items: Execution[] }>('/executions?limit=8').catch(() => ({ items: [] as Execution[] })), []);
  const [metrics, setMetrics] = useState<any>(null);
  useTopic('metrics', (m) => { if (active) setMetrics(m); });
  useTopic('execution', (e: Execution) => { if (recent.data) recent.setData({ items: [e].concat(recent.data.items.filter((x) => x.id !== e.id)).slice(0, 8) }); });
  const d = dash.data;
  const h = metrics || (d && d.health) || {};
  const svc: any[] = d ? d.services : [];
  const bar = (label: string, v: number | null | undefined, color: string) => (
    <div className="meter"><span>{label}</span><div className="track"><i style={{ width: Math.max(0, Math.min(100, v || 0)) + '%', background: color }} /></div><b>{v === null || v === undefined ? '-' : Math.round(v) + '%'}</b></div>
  );
  return (
    <div className="dashboard">
      <div className="hero">
        <EagleLogo size={120} />
        <div><h1>Eagle IIMS IDE</h1><h3>Develop · Administer · Build</h3></div>
        <div className="hero-tag"><span className="chip purple">Development Environment</span><p>Design · Develop · Integrate · Test · Deploy</p><p>ERP | MES | CPS Business Applications</p></div>
        <span className="grow" />
        <div className="hero-domains"><span className="chip blue">ERP</span><span className="chip purple">MES</span><span className="chip green">CPS</span></div>
      </div>

      <div className="studio-cards">
        {STUDIOS.slice(0, 4).concat(STUDIOS.filter((s) => s.id === 'packages')).map((s) => (
          <button key={s.id} className={'studio-card ' + s.color} onClick={() => openStudio(ws, s.id)}><Icon name={s.icon} size={30} /><div><b>{s.label}</b><small>{s.desc}</small></div></button>
        ))}
        <button className="studio-card cyan" onClick={() => ws.open('debug', 'all', 'Execution Control', 'bug')}><Icon name="play" size={30} /><div><b>Execution Control</b><small>Run, monitor and trace executions</small></div></button>
      </div>

      <div className="dash-grid">
        <section className="panel">
          <header><b>Quick Tools</b></header>
          <div className="quick-tools">
            {QUICK.map((q) => (
              <button key={q.label} onClick={() => (q.kind ? (ws.can('projects.manage') ? setCreating(q.kind) : ws.toast('You need permission projects.manage to create designs', 'error')) : openStudio(ws, q.studio!))}>
                <Icon name={q.icon} size={26} /><span>{q.label}</span>
              </button>
            ))}
          </div>
        </section>

        <section className="panel">
          <header><b>System Status</b><span className="grow" /><button className="x" onClick={dash.reload}><Icon name="refresh" size={14} /></button></header>
          {dash.error ? <ErrorBox error={dash.error} /> : null}
          <div className="status-list">
            <div><Icon name="check" size={15} className="c-green" />Eagle Engine<span className="grow" /><b className="c-green">{ws.ws === 'open' ? 'Online' : 'Reachable'}</b></div>
            {svc.map((s) => <div key={s.id}><Icon name={s.status === 'running' ? 'check' : 'alert'} size={15} className={s.status === 'running' ? 'c-green' : 'c-yellow'} />{s.name}<span className="grow" /><Badge status={s.status} /></div>)}
          </div>
        </section>

        <section className="panel">
          <header><b>Resource Monitor</b></header>
          {bar('CPU', h.cpu, 'var(--cyan)')}
          {bar('Memory', h.memory, 'var(--blue)')}
          {bar('Disk', h.disk, 'var(--purple)')}
          {d ? <div className="counts">
            <span><b>{d.counts.projects}</b>Projects</span><span><b>{d.counts.activities}</b>Activities</span><span><b>{d.counts.scripts}</b>Scripts</span>
            <span><b>{d.counts.workflows}</b>Workflows</span><span><b>{d.counts.packages}</b>Packages</span><span><b>{d.counts.devices}</b>Devices</span>
          </div> : null}
          {d ? <div className="dim small">ECU {d.ecu.status} · {d.ecu.running} running · {d.ecu.queued || 0} queued</div> : null}
        </section>

        <section className="panel">
          <header><b>Recent Projects</b><span className="grow" /><button className="x" onClick={() => openStudio(ws, 'project')}><Icon name="list" size={14} /></button></header>
          {(projects.data ? projects.data.items.slice(0, 6) : []).map((p) => (
            <div key={p.id} className="list-row clickable" onClick={() => { ws.setProjectId(p.id); ws.open('project', p.id, p.code, 'folder'); }}>
              <Icon name="folder" size={16} className="c-yellow" /><b>{p.code}</b><span className="dim">{p.name}</span><span className="grow" /><Badge status={p.status} /><small className="dim">{fmtTime(p.updatedAt)}</small>
            </div>
          ))}
          {projects.data && !projects.data.items.length ? <div className="dim pad">No projects yet. Use File › New Business Project.</div> : null}
        </section>

        <section className="panel">
          <header><b>Recent Executions</b><span className="grow" /><button className="x" onClick={() => ws.open('debug', 'all', 'Debugging', 'bug')}><Icon name="list" size={14} /></button></header>
          {(recent.data ? recent.data.items : []).map((e) => (
            <div key={e.id} className="list-row clickable" onClick={() => ws.open('debug', e.id, 'Execution #' + e.id, 'bug')}>
              <Icon name={e.status === 'completed' ? 'check' : e.status === 'failed' ? 'alert' : 'clock'} size={15} className={e.status === 'completed' ? 'c-green' : e.status === 'failed' ? 'c-red' : 'c-yellow'} />
              <span>{e.type} <b>{e.targetCode}</b></span><span className="grow" /><Badge status={e.status} /><small className="dim">{fmtDur(e.durationMs)} · {fmtTime(e.queuedAt)}</small>
            </div>
          ))}
          {recent.data && !recent.data.items.length ? <div className="dim pad">No executions yet.</div> : null}
        </section>

        <section className="panel">
          <header><b>Quick Links</b></header>
          <div className="quick-tools small">
            <button onClick={() => bridge.openServerConsole()}><Icon name="server" size={22} /><span>Eagle Engine</span></button>
            <button onClick={() => ws.open('data', 'all', 'Business Data', 'table')}><Icon name="db" size={22} /><span>BizDB</span></button>
            <button onClick={() => openStudio(ws, 'packages')}><Icon name="package" size={22} /><span>Packages</span></button>
            <button onClick={() => openStudio(ws, 'hardware')}><Icon name="chip" size={22} /><span>CPS Devices</span></button>
            <button onClick={() => openStudio(ws, 'simulation')}><Icon name="test" size={22} /><span>Tests</span></button>
            <button onClick={() => openStudio(ws, 'geo')}><Icon name="map" size={22} /><span>Maps</span></button>
          </div>
        </section>
      </div>
      {creating ? <NewDialog initialKind={creating} onClose={() => setCreating(null)} /> : null}
    </div>
  );
}
