// Applications: the ERP, MES and CPS applications designed in the IDE, the devices that keep their data offline and the
// changes those devices sent. Their editions (Windows exe, web) are built in Build.
import { useMemo, useState } from 'react';
import { get, post, put } from '../api';
import { Icon } from '@shared/icons';
import { useSession } from '../store';
import { AppRes } from './AppBuild';
import { Badge, Btn, Empty, ErrorBox, fmtTime, Kpis, Loading, NoAccess, PageHead, Panel, Tabs, Toggle, useAction, useLoad } from '@shared/ui';

interface Device { deviceId: string; app: string; username: string; platform: string; runtimeVersion: string | null; appVersion: number | null; lastSnapshotAt: string | null; lastPushAt: string | null; applied: number; conflicts: number; rejected: number; firstSeenAt: string; status?: 'active' | 'pending' | 'revoked'; statusBy?: string | null }
interface Change { changeId: string; app: string; deviceId: string; username: string; table: string; op: string; status: string; key: any; reason: string | null; at: string }

const PLATFORM_ICON: Record<string, string> = { web: 'globe', windows: 'desktop' };
const lastSeen = (d: Device) => Math.max(d.lastSnapshotAt ? Date.parse(d.lastSnapshotAt) : 0, d.lastPushAt ? Date.parse(d.lastPushAt) : 0);

export default function Applications() {
  const s = useSession();
  const [tab, setTab] = useState('apps');
  const [app, setApp] = useState('');
  const [status, setStatus] = useState('');
  const apps = useLoad(() => get<{ items: AppRes[] }>('/resources?kind=app').then((r) => r.items).catch(() => [] as AppRes[]), []);
  const devList = useLoad(() => get<{ items: Device[]; approval: boolean }>('/app-devices'), []);
  const devices = { data: devList.data ? devList.data.items : null, reload: devList.reload, error: devList.error };
  const approval = !!(devList.data && devList.data.approval);
  const { run: act, busy: acting } = useAction();
  const setDevice = (d: Device, action: 'approve' | 'revoke' | 'restore') => {
    if (action === 'revoke' && !window.confirm('Block device ' + d.deviceId.slice(0, 12) + '… for every application and user? Its offline copy is removed at its next sync.')) return;
    act('Device', () => post('/app-devices/' + encodeURIComponent(d.deviceId) + '/' + action), action === 'approve' ? 'Device approved' : action === 'revoke' ? 'Device blocked' : 'Device allowed again').then(() => devList.reload());
  };
  const setApproval = (v: boolean) => act('Device approval', () => put('/settings', { security: { deviceApproval: v } }), v ? 'New devices now wait for approval' : 'New devices are accepted at once').then(() => devList.reload());
  const changes = useLoad(() => get<{ items: Change[] }>('/app-sync-changes?limit=500' + (app ? '&app=' + encodeURIComponent(app) : '') + (status ? '&status=' + status : '')).then((r) => r.items), [app, status]);
  const D = devices.data || [];
  const A = apps.data || [];
  const byApp = useMemo(() => {
    const m: Record<string, Device[]> = {};
    D.forEach((d) => { (m[d.app] = m[d.app] || []).push(d); });
    return m;
  }, [D]);
  if (!s.can('monitoring.view')) return <div className="page"><NoAccess perm="monitoring.view" /></div>;
  const day = Date.now() - 24 * 3600 * 1000;
  const shown = D.filter((d) => !app || d.app === app);
  const reload = () => { apps.reload(); devices.reload(); changes.reload(); };
  return (
    <div className="page">
      <PageHead icon="phone" title="Devices & Sync" subtitle="The workstations, browsers and phones running the ERP, MES and CPS applications, and their offline synchronisation">
        <Btn icon="refresh" onClick={reload}>Refresh</Btn>
      </PageHead>
      <Kpis items={[
        { icon: 'phone', label: 'Applications', value: A.length, color: 'blue' },
        { icon: 'desktop', label: 'Devices', value: D.length, color: 'cyan', sub: D.filter((d) => d.platform === 'windows').length + ' Windows · ' + D.filter((d) => d.platform === 'web').length + ' web' },
        { icon: 'refresh', label: 'Synced in 24 h', value: D.filter((d) => lastSeen(d) >= day).length, color: 'green' },
        { icon: 'alert', label: 'Conflicts / rejected', value: D.reduce((n, d) => n + d.conflicts, 0) + ' / ' + D.reduce((n, d) => n + d.rejected, 0), color: D.some((d) => d.conflicts || d.rejected) ? 'yellow' : 'slate' }
      ]} />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'apps', label: 'Applications', icon: 'phone' }, { id: 'devices', label: 'Devices (' + shown.length + ')', icon: 'desktop' }, { id: 'changes', label: 'Sync log', icon: 'history' }]} />
      {devices.error ? <ErrorBox error={devices.error} /> : null}
      {tab === 'apps' ? (
        <Panel title="Applications" icon="phone">
          {apps.loading && !apps.data ? <Loading /> : A.length ? (
            <table className="grid-table">
              <thead><tr><th>Code</th><th>Name</th><th>Domain</th><th>Project</th><th>Version</th><th>Devices</th><th>Last sync</th><th>Updated</th><th /></tr></thead>
              <tbody>{A.map((a) => {
                const ds = byApp[a.code] || [];
                const last = ds.reduce((m, d) => Math.max(m, lastSeen(d)), 0);
                return (
                  <tr key={a.id}><td className="mono">{a.code}</td><td>{a.name}</td><td>{a.domain.toUpperCase()}</td><td>{a.projectCode || '-'}</td><td>v{a.version}{a.packageId ? ' (package)' : ''}</td>
                    <td>{ds.length}</td><td>{last ? fmtTime(new Date(last).toISOString()) : '-'}</td><td>{fmtTime(a.updatedAt)}</td>
                    <td className="row gap"><Btn small icon="desktop" onClick={() => { setApp(a.code); setTab('devices'); }}>Devices</Btn>{s.can('packages.deploy') ? <Btn small icon="rocket" onClick={() => s.go('build', { app: a.code })}>Build</Btn> : null}</td></tr>
                );
              })}</tbody>
            </table>
          ) : <Empty icon="phone">No applications yet. Design them in Develop › Applications.</Empty>}
        </Panel>
      ) : null}
      {tab === 'devices' ? (
        <Panel title="Devices with an offline copy" icon="desktop" actions={<div className="row gap">
          {s.can('settings.manage') ? <label className="row gap small" title="When on, a device that has never synchronised waits until an administrator approves it"><Toggle value={approval} onValue={setApproval} disabled={!!acting} />New devices need approval</label> : null}
          <AppFilter apps={A} value={app} onChange={setApp} /></div>}>
          {shown.length ? (
            <table className="grid-table">
              <thead><tr><th>Application</th><th>User</th><th>Platform</th><th>Device</th><th>Runtime</th><th>Last copy</th><th>Last upload</th><th>Applied</th><th>Conflicts</th><th>Rejected</th><th>First seen</th><th>Status</th><th /></tr></thead>
              <tbody>{shown.map((d) => (
                <tr key={d.deviceId + d.app + d.username}><td className="mono">{d.app}</td><td>{d.username}</td>
                  <td><Icon name={PLATFORM_ICON[d.platform] || 'cube'} size={13} /> {d.platform}</td><td className="mono dim">{d.deviceId.slice(0, 12)}…</td><td>{d.runtimeVersion || '-'}</td>
                  <td>{fmtTime(d.lastSnapshotAt)}</td><td>{fmtTime(d.lastPushAt)}</td><td>{d.applied}</td>
                  <td>{d.conflicts ? <Badge status="warning">{d.conflicts}</Badge> : 0}</td><td>{d.rejected ? <Badge status="error">{d.rejected}</Badge> : 0}</td><td>{fmtTime(d.firstSeenAt)}</td>
                  <td><Badge status={d.status === 'revoked' ? 'error' : d.status === 'pending' ? 'warning' : 'success'}>{d.status === 'revoked' ? 'Blocked' : d.status === 'pending' ? 'Waiting for approval' : 'Allowed'}</Badge>{d.statusBy ? <div className="dim small">{d.statusBy}</div> : null}</td>
                  <td className="row gap">{s.can('users.manage') ? (d.status === 'pending' ? <><Btn small kind="success" icon="check" onClick={() => setDevice(d, 'approve')}>Approve</Btn><Btn small icon="lock" onClick={() => setDevice(d, 'revoke')}>Block</Btn></>
                    : d.status === 'revoked' ? <Btn small icon="undo" onClick={() => setDevice(d, 'restore')}>Allow again</Btn> : <Btn small icon="lock" onClick={() => setDevice(d, 'revoke')}>Block</Btn>) : null}</td></tr>))}</tbody>
            </table>
          ) : <Empty icon="desktop">No device has synchronised {app ? app : 'an application'} yet.</Empty>}
        </Panel>
      ) : null}
      {tab === 'changes' ? (
        <Panel title="Changes sent by devices" icon="history" actions={<div className="row gap">
          <AppFilter apps={A} value={app} onChange={setApp} />
          <select value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All results</option><option value="applied">Applied</option><option value="rejected">Rejected</option></select>
        </div>}>
          {changes.error ? <ErrorBox error={changes.error} /> : null}
          {changes.data && changes.data.length ? (
            <table className="grid-table">
              <thead><tr><th>Time</th><th>Application</th><th>User</th><th>Table</th><th>Change</th><th>Row</th><th>Result</th><th>Reason</th></tr></thead>
              <tbody>{changes.data.map((c) => (
                <tr key={c.changeId}><td>{fmtTime(c.at)}</td><td className="mono">{c.app}</td><td>{c.username}</td><td className="mono">{c.table}</td><td>{c.op}</td>
                  <td className="mono">{c.key === null || c.key === undefined ? '-' : String(c.key)}</td>
                  <td><Badge status={c.status === 'applied' ? 'ok' : c.status === 'conflict' ? 'warning' : 'error'}>{c.status}</Badge></td><td className="dim">{c.reason || ''}</td></tr>))}</tbody>
            </table>
          ) : <Empty icon="history">No changes{status ? ' with this result' : ''} yet. Conflicting changes are counted per device and stay on it until its user keeps theirs or takes the server's; they appear here once resent.</Empty>}
        </Panel>
      ) : null}
    </div>
  );
}

function AppFilter({ apps, value, onChange }: { apps: AppRes[]; value: string; onChange(v: string): void }) {
  return <select value={value} onChange={(e) => onChange(e.target.value)}><option value="">All applications</option>{apps.map((a) => <option key={a.code} value={a.code}>{a.code} · {a.name}</option>)}</select>;
}
