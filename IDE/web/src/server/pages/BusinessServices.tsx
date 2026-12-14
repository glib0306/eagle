// Business Services: ERP / MES / CPS service engines, ECU, API and Data services.
import { useState } from 'react';
import { post, useData } from '../api';
import { bytes, dt, dur, num } from '../format';
import { Icon } from '@shared/icons';
import { Badge, Button, MiniStat, PageHeader, Panel, StatusBadge, StatusPill, Table, Tabs, useUi } from '../ui';
import { useSession } from '../session';

const TABS = [
  { id: 'overview', label: 'Overview', icon: 'home' },
  { id: 'erp', label: 'ERP Service', icon: 'layers' },
  { id: 'mes', label: 'MES Service', icon: 'gear' },
  { id: 'cps', label: 'CPS Service', icon: 'chip' },
  { id: 'common', label: 'Common', icon: 'puzzle' },
  { id: 'api', label: 'API Service', icon: 'globe' },
  { id: 'data', label: 'Data Service', icon: 'db' }
];

export function BusinessServices() {
  const [tab, setTab] = useState('overview');
  const svc = useData<any>('/services', { interval: 15000, topics: ['services', 'execution'] });
  const all = svc.data ? svc.data.allRunning : false;
  return (
    <div>
      <PageHeader icon="services" title="Business Services" subtitle="ERP, MES and CPS service engines hosting Business Activities, Workflows and Business Scripts"
        status={svc.data ? <StatusPill tone={all ? 'green' : 'yellow'}>{all ? 'All Services Running' : 'Some Services Stopped'}</StatusPill> : null} />
      <Tabs tabs={TABS} active={tab} onChange={setTab} />
      {tab === 'overview' && <Overview data={svc.data} reload={svc.reload} />}
      {(tab === 'erp' || tab === 'mes' || tab === 'cps' || tab === 'common') && <Resources domain={tab} services={svc.data ? svc.data.services : []} reload={svc.reload} />}
      {tab === 'api' && <ApiRoutes />}
      {tab === 'data' && <DataTables />}
    </div>
  );
}

function useControl(reload: () => void) {
  const ui = useUi();
  return async (id: string, action: string) => {
    if (action !== 'start') {
      const ok = await ui.confirm({ title: (action === 'stop' ? 'Stop ' : 'Restart ') + (id === 'all' ? 'all services' : id.toUpperCase()), message: id === 'ecu' || id === 'all' ? 'Stopping the ECU stops dispatching new executions. Running executions complete first.' : 'Activities of this domain cannot run while its service is stopped.', danger: action === 'stop', confirmLabel: action === 'stop' ? 'Stop' : 'Restart' });
      if (!ok) return;
    }
    await ui.run(() => post('/services/' + id + '/' + action), (id === 'all' ? 'Services' : id.toUpperCase()) + ' ' + action + ' done');
    reload();
  };
}

function Overview({ data, reload }: { data: any; reload: () => void }) {
  const s = useSession();
  const control = useControl(reload);
  const list: any[] = data ? data.services : [];
  const by = (id: string) => list.find((x) => x.id === id) || {};
  const st = data ? data.stats : {};
  const canCtl = s.can('services.control');
  const tile = (id: string, label: string, cls: string, icon: string, sub: string) => {
    const x = by(id);
    return (
      <div className={'svc-tile ' + cls + (x.status === 'running' ? '' : ' off')}>
        <Icon name={icon} size={46} />
        <h3>{label}</h3>
        <div className="muted">{sub}</div>
        <StatusBadge status={x.status || 'unknown'} />
        <div className="small muted">{num(x.activities)} activities{x.devices !== undefined ? ' · ' + x.devices + ' devices' : ''}</div>
      </div>
    );
  };
  return (
    <>
      <div className="grid g-7-5 mb">
        <Panel title="Domain Service Engines" icon="services">
          <div className="svc-tiles">
            {tile('erp', 'ERP', 'blue', 'layers', 'Enterprise Resource Planning')}
            {tile('mes', 'MES', 'purple', 'gear', 'Manufacturing Execution')}
            {tile('cps', 'CPS', 'green', 'chip', 'Cyber-Physical Systems')}
          </div>
        </Panel>
        <Panel title="Service Statistics (today)" icon="chart">
          <div className="grid g2">
            <MiniStat icon="zap" value={num(st.transactions)} label="Transactions" tone="blue" />
            <MiniStat icon="workflow" value={num(st.processes)} label="Processes" tone="purple" />
            <MiniStat icon="users" value={num(st.onlineUsers)} label="Online users" tone="green" />
            <MiniStat icon="db" value={num(st.dataServices)} label="Data services" tone="cyan" />
          </div>
        </Panel>
      </div>
      <div className="grid g-7-5">
        <Panel title="Service Status" icon="list" actions={<>
          <Button icon="play" kind="success" disabled={!canCtl || !s.can('server.control')} onClick={() => control('all', 'start')}>Start All</Button>
          <Button icon="stop" kind="danger" disabled={!canCtl || !s.can('server.control')} onClick={() => control('all', 'stop')}>Stop All</Button>
          <Button icon="restart" disabled={!canCtl || !s.can('server.control')} onClick={() => control('all', 'restart')}>Restart</Button>
        </>}>
          {list.map((x) => (
            <div key={x.id} className="svc-row">
              <Icon name={x.id === 'data' ? 'db' : x.id === 'api' ? 'globe' : x.id === 'ecu' ? 'ecu' : x.id === 'cps' ? 'chip' : 'services'} />
              <span>{x.name}<div className="dim small">{x.startedAt ? 'up ' + dur(Date.now() - new Date(x.startedAt).getTime()) : ''}{x.ports ? 'ports ' + [x.ports.console, x.ports.api, x.ports.ws].join(' / ') : ''}{x.version ? 'MySQL ' + x.version + ' · ' + x.database : ''}{x.workerPid ? ' · worker pid ' + x.workerPid : ''}</div></span>
              <StatusBadge status={x.status} />
              {x.controllable && <div className="row">
                {x.status !== 'running'
                  ? <Button small icon="play" disabled={!canCtl || (x.id === 'ecu' && !s.can('server.control'))} onClick={() => control(x.id, 'start')}>Start</Button>
                  : <Button small icon="stop" disabled={!canCtl || (x.id === 'ecu' && !s.can('server.control'))} onClick={() => control(x.id, 'stop')}>Stop</Button>}
                <Button small icon="restart" kind="ghost" disabled={!canCtl || (x.id === 'ecu' && !s.can('server.control'))} onClick={() => control(x.id, 'restart')}>Restart</Button>
              </div>}
            </div>
          ))}
        </Panel>
        <Panel title="Executions by Domain (today)" icon="chart">
          <Table compact rows={data ? data.perDomain : null} rowKey={(d: any) => d.domain} empty="No executions today"
            columns={[
              { key: 'domain', label: 'Domain', render: (d: any) => String(d.domain).toUpperCase() },
              { key: 'executions', label: 'Executions', align: 'right' },
              { key: 'failed', label: 'Failed', align: 'right', render: (d: any) => <span className={d.failed ? 'bad' : ''}>{d.failed}</span> }
            ]} />
        </Panel>
      </div>
    </>
  );
}

function Resources({ domain, services, reload }: { domain: string; services: any[]; reload: () => void }) {
  const s = useSession();
  const control = useControl(reload);
  const r = useData<any>('/services/' + domain + '/resources', { topics: ['execution'] });
  const svc = services.find((x) => x.id === domain);
  return (
    <>
      {svc && (
        <Panel className="mb" title={svc.name} icon="services" actions={<>
          <StatusBadge status={svc.status} />
          {svc.status !== 'running'
            ? <Button icon="play" kind="success" disabled={!s.can('services.control')} onClick={() => control(domain, 'start')}>Start</Button>
            : <Button icon="stop" kind="danger" disabled={!s.can('services.control')} onClick={() => control(domain, 'stop')}>Stop</Button>}
        </>}>
          <div className="muted">Started {dt(svc.startedAt)} · {num(svc.activities)} Business Activities registered in this domain. Activities only run while the service is running and their project is deployed.</div>
        </Panel>
      )}
      <Panel title="Business Activities" icon="zap" className="mb">
        <Table compact rows={r.data ? r.data.activities : null} rowKey={(a: any) => a.code} empty="No activities in this domain"
          columns={[
            { key: 'code', label: 'Code', render: (a: any) => <span className="mono">{a.code}</span> },
            { key: 'name', label: 'Name' },
            { key: 'type', label: 'Type', render: (a: any) => <Badge tone={a.type === 'process' ? 'purple' : a.type === 'scripting' ? 'cyan' : 'blue'}>{a.type}</Badge> },
            { key: 'version', label: 'Version' },
            { key: 'project', label: 'Project', render: (a: any) => a.project ? <span>{a.project} <StatusBadge status={a.projectStatus} /></span> : '—' },
            { key: 'enabled', label: 'Enabled', render: (a: any) => a.enabled ? <StatusBadge status="active" /> : <StatusBadge status="disabled" /> },
            { key: 'today', label: 'Runs today', align: 'right' }
          ]} />
      </Panel>
      <div className="grid g2">
        <Panel title="Workflows" icon="workflow">
          <Table compact rows={r.data ? r.data.workflows : null} rowKey={(a: any) => a.code} empty="No workflows" columns={[{ key: 'code', label: 'Code', render: (a: any) => <span className="mono">{a.code}</span> }, { key: 'name', label: 'Name' }, { key: 'version', label: 'Version' }]} />
        </Panel>
        <Panel title="Business Scripts" icon="code">
          <Table compact rows={r.data ? r.data.scripts : null} rowKey={(a: any) => a.code} empty="No scripts" columns={[{ key: 'code', label: 'Code', render: (a: any) => <span className="mono">{a.code}</span> }, { key: 'name', label: 'Name' }, { key: 'version', label: 'Version' }]} />
        </Panel>
      </div>
    </>
  );
}

function ApiRoutes() {
  const r = useData<any>('/services/api/routes');
  const [q, setQ] = useState('');
  const items = ((r.data && r.data.items) || []).filter((x: any) => !q || x.path.indexOf(q) >= 0);
  return (
    <Panel title={'REST API (' + items.length + ' endpoints)'} icon="globe" actions={<input placeholder="Filter path" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 240 }} />}>
      <p className="muted small">The same API is served on the console port (same-origin) and on the API port for the Eagle IIMS IDE and the App Runtime (web and Windows applications). Clients authenticate with POST /api/auth/login and send <span className="mono">Authorization: Bearer &lt;token&gt;</span>.</p>
      <Table compact maxHeight={560} rows={r.data ? items : null} rowKey={(x: any) => x.method + x.path}
        columns={[
          { key: 'method', label: 'Method', width: 90, render: (x: any) => <Badge tone={x.method === 'GET' ? 'blue' : x.method === 'DELETE' ? 'red' : x.method === 'PUT' ? 'yellow' : 'green'}>{x.method}</Badge> },
          { key: 'path', label: 'Path', render: (x: any) => <span className="mono">{x.path}</span> }
        ]} />
    </Panel>
  );
}

function DataTables() {
  const r = useData<any>('/services/data/tables');
  const items = (r.data && r.data.items) || [];
  const total = items.reduce((a: number, t: any) => a + t.bytes, 0);
  return (
    <Panel title="BizDB Tables" icon="db" actions={<span className="muted">{items.length} tables · {bytes(total)}</span>}>
      <Table compact maxHeight={600} rows={r.data ? items : null} rowKey={(t: any) => t.name}
        columns={[
          { key: 'name', label: 'Table', render: (t: any) => <span className="mono">{t.name}</span> },
          { key: 'engine', label: 'Engine' },
          { key: 'rows', label: 'Rows (approx.)', align: 'right', render: (t: any) => num(t.rows) },
          { key: 'bytes', label: 'Size', align: 'right', render: (t: any) => bytes(t.bytes) },
          { key: 'createdAt', label: 'Created', render: (t: any) => dt(t.createdAt) }
        ]} />
    </Panel>
  );
}
