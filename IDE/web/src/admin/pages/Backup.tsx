// Backup & Recovery: BizDB backups made by Eagle Engine (mysqldump, gzip, SHA-256), schedule and retention,
// checksum verification, download, restore with typed confirmation, and the backup audit trail.
import React, { useState } from 'react';
import { bridge, get, post, put, AuditRow } from '../api';
import { Icon } from '@shared/icons';
import { useSession, useTopic } from '../store';
import { AreaChart, Badge, Btn, ConfirmDialog, Empty, ErrorBox, fmtBytes, fmtTime, FormDialog, InfoRows, Kpis, label, Legend, Loading, Modal, NoAccess, PageHead, Panel, Select, SideMenu, Toggle, useAction, useLoad } from '@shared/ui';
import ScheduleBuilder, { describeSchedule } from '../../lib/ScheduleBuilder';

interface Recovery { id: number; kind: string; fileName: string; applied: string[]; status: string; details: any; error: string | null; username: string | null; startedAt: string; durationMs: number | null }
interface BackupRow { id: number; fileName: string; sizeBytes: number; sha256: string | null; status: string; trigger: string; createdBy: string | null; error: string | null; startedAt: string; finishedAt: string | null; available: boolean; kind?: string; encrypted?: boolean; baseId?: number | null; parentId?: number | null; changed?: { tables: number; dropped: number } | null }
interface BackupList { items: BackupRow[]; running: boolean; schedule: { enabled: boolean; schedule: string; keep: number; incrementalSchedule?: string; encrypt?: boolean }; encryption?: { encrypt: boolean; passphrase: boolean; passphraseSetAt: string | null }; nextRun: string | null; directory: string; disk: { drive: string; total: number; free: number; usedPct: number } | null }

const SCHEDULES = [
  { value: '0 2 * * *', label: 'Every day at 02:00' },
  { value: '0 1 * * *', label: 'Every day at 01:00' },
  { value: '0 23 * * *', label: 'Every day at 23:00' },
  { value: '0 */12 * * *', label: 'Every 12 hours' },
  { value: '0 */6 * * *', label: 'Every 6 hours' },
  { value: '0 2 * * 0', label: 'Every Sunday at 02:00' },
  { value: '0 2 1 * *', label: 'First day of the month at 02:00' }
];
function scheduleText(expr: string): string { const s = SCHEDULES.find((x) => x.value === expr); return s ? s.label : describeSchedule(expr); }

const MENU = [
  { id: 'overview', label: 'Backup Overview', icon: 'chart' },
  { id: 'tasks', label: 'Backup Tasks', icon: 'db' },
  { id: 'schedule', label: 'Backup Schedule', icon: 'calendar' },
  { id: 'storage', label: 'Backup Storage', icon: 'disk' },
  { id: 'restore', label: 'Restore & Recovery', icon: 'refresh' },
  { id: 'protection', label: 'Data Protection', icon: 'shield' },
  { id: 'retention', label: 'Retention Policy', icon: 'hourglass' },
  { id: 'logs', label: 'Backup Logs', icon: 'logs' },
  { id: 'dr', label: 'DR (Disaster Recovery)', icon: 'desktop' }
];

export default function Backup() {
  const s = useSession();
  const { run, busy } = useAction();
  const [sec, setSec] = useState('overview');
  const [days, setDays] = useState(7);
  const [dlg, setDlg] = useState<React.ReactNode>(null);
  const list = useLoad(() => get<BackupList>('/backups'), []);
  const recov = useLoad(() => get<{ items: Recovery[] }>('/backup-recoveries?limit=50').then((r) => r.items).catch(() => [] as Recovery[]), []);
  const logs = useLoad(() => (s.can('audit.view') ? get<{ items: AuditRow[] }>('/logs/audit?resourceType=backup&limit=200').then((r) => r.items) : Promise.resolve([] as AuditRow[])), []);
  useTopic('audit', (a) => { if (a && /^backup\./.test(String(a.action || ''))) { list.reload(); logs.reload(); } }, []);
  if (!s.can('settings.view')) return <div className="page"><NoAccess perm="settings.view" /></div>;

  const d = list.data;
  const items = d ? d.items : [];
  const done = items.filter((b) => b.status === 'completed');
  const last = done[0] || null;
  const stored = done.filter((b) => b.available);
  const storedBytes = stored.reduce((a, b) => a + b.sizeBytes, 0);
  const ageH = last && last.finishedAt ? (Date.now() - new Date(last.finishedAt).getTime()) / 3600e3 : null;
  const lastVerify = (logs.data || []).find((x) => x.action === 'backup.verify') || null;
  const status = d && d.running ? 'Running' : ageH === null ? 'No Backup' : ageH <= 48 && d && d.schedule.enabled ? 'Protected' : 'At Risk';
  const canManage = s.can('backup.manage');
  const canRestore = s.can('backup.restore');
  const canSettings = s.can('settings.manage');

  const reload = () => { list.reload(); logs.reload(); };
  const backupNow = () => run('Backup', () => post<any>('/backups'), 'Backup created').then((r) => { if (r) reload(); });
  const backupChanges = () => run('Backup changes', () => post<any>('/backups', { kind: 'incremental' })).then((r) => {
    if (!r) return;
    if (r.unchanged) s.toast('Nothing changed since the last backup; no incremental backup was needed', 'info');
    else s.toast(r.kind === 'incremental' ? 'Incremental backup created' : 'Full backup created (there was none to continue)', 'success');
    reload();
  });
  const setPassphrase = (remove: boolean) => setDlg(
    <FormDialog title={remove ? 'Remove Backup Passphrase' : 'Backup Passphrase'} icon="key" onClose={() => setDlg(null)} submitLabel={remove ? 'Remove' : 'Set Passphrase'}
      intro={<div className="note-box" style={{ marginBottom: 12 }}>{remove ? 'Later encrypted backups use this installation\'s own key and open only on this computer. Backups already made with the passphrase still need it.' : 'Later encrypted backups use a key from this passphrase, so they also open on another Eagle Engine with the same passphrase. Keep it safe: without it those backups cannot be restored.'}</div>}
      fields={remove ? [{ key: 'password', label: 'Your password', type: 'password', required: true }] : [
        { key: 'passphrase', label: 'Passphrase', type: 'password', required: true, hint: 'At least 12 characters' },
        { key: 'repeat', label: 'Repeat passphrase', type: 'password', required: true },
        { key: 'password', label: 'Your password', type: 'password', required: true }
      ]}
      onSubmit={async (v) => {
        if (!remove && v.passphrase !== v.repeat) throw new Error('The passphrases do not match');
        await put('/backups/passphrase', { passphrase: remove ? '' : v.passphrase, password: v.password });
        s.toast(remove ? 'Backup passphrase removed' : 'Backup passphrase set', 'success'); list.reload(); logs.reload();
      }} />);
  // Restores the backup (and those it builds on) into a scratch database and compares every table; BizDB is not touched.
  const testRestore = (b: BackupRow) => run('Test restore', () => post<{ ok: boolean; checked: number; rows: number; missing: string[]; mismatched: string[]; durationMs: number }>('/backups/' + encodeURIComponent(b.fileName) + '/test-restore')).then((r) => {
    if (!r) return;
    if (r.ok) s.toast(b.fileName + ': test restore passed (' + r.checked + ' tables, ' + r.rows + ' rows checked)', 'success');
    else s.toast(b.fileName + ': restored data differs (' + r.missing.concat(r.mismatched).slice(0, 5).join(', ') + ')', 'error');
    recov.reload(); logs.reload();
  });
  const restoreSettings = (b: BackupRow) => setDlg(
    <ConfirmDialog title="Restore Settings" confirmLabel="Restore Settings" onClose={() => setDlg(null)}
      message={<>The settings of Eagle Engine saved with <b>{b.fileName}</b> replace the current ones. Database, folders and network settings stay as they are; the data is not changed.</>}
      onConfirm={async () => { const r = await post<{ sections: string[]; restartRequired: boolean }>('/backups/' + encodeURIComponent(b.fileName) + '/restore-settings'); s.toast('Settings restored' + (r.restartRequired ? ': restart Eagle Engine' : ''), 'success'); logs.reload(); }} />);
  const verify = (b: BackupRow) => run('Verify', () => post<{ ok: boolean; error?: string; sha256?: string }>('/backups/' + encodeURIComponent(b.fileName) + '/verify')).then((r) => {
    if (!r) return;
    if (r.ok) s.toast(b.fileName + ': checksum verified', 'success'); else s.toast(b.fileName + ': ' + (r.error || 'checksum does not match, the file is damaged'), 'error');
    logs.reload();
  });
  const download = (b: BackupRow) => run('Download', () => bridge.download({ path: '/api/backups/' + encodeURIComponent(b.fileName) + '/download', defaultName: b.fileName, filters: [{ name: 'BizDB backup', extensions: ['gz'] }] })).then((r) => {
    if (r && r.saved) { s.toast('Saved ' + fmtBytes(r.bytes || 0) + ' to ' + r.path, 'success'); logs.reload(); }
  });
  const restore = (b: BackupRow) => setDlg(
    <ConfirmDialog title="Restore BizDB" danger typeToConfirm={b.fileName} confirmLabel="Restore" onClose={() => setDlg(null)}
      message={<>BizDB is replaced by the backup <b>{b.fileName}</b> from {fmtTime(b.finishedAt)}. Eagle Engine first makes a safety backup of the current data, keeps the audit trail, and then restarts so every module reloads. Sessions continue after the restart.</>}
      onConfirm={async () => { const r = await post<any>('/backups/' + encodeURIComponent(b.fileName) + '/restore', { confirm: b.fileName }); s.toast(r.message || 'Restore completed', 'success'); setTimeout(reload, 4000); }} />);
  const editSchedule = () => d && setDlg(
    <FormDialog title="Backup Schedule" icon="calendar" onClose={() => setDlg(null)} initial={{ enabled: d.schedule.enabled, schedule: d.schedule.schedule, keep: d.schedule.keep, incremental: !!d.schedule.incrementalSchedule, incrementalSchedule: d.schedule.incrementalSchedule || '0 */4 * * *', encrypt: !!d.schedule.encrypt }}
      fields={[
        { key: 'enabled', label: 'Scheduled backups', type: 'checkbox' },
        { key: 'schedule', label: 'Run', wide: true, render: (x, set) => <ScheduleBuilder value={x || ''} onValue={set} allowSeconds={false} /> },
        { key: 'incremental', label: 'Incremental backups in between', type: 'checkbox' },
        { key: 'incrementalSchedule', label: 'Run incremental', wide: true, render: (x, set) => <ScheduleBuilder value={x || ''} onValue={set} allowSeconds={false} /> },
        { key: 'encrypt', label: 'Encrypt backup files (AES-256-GCM)', type: 'checkbox' },
        { key: 'keep', label: 'Full backups to keep', type: 'number', min: 1, max: 1000, hint: 'Older full backups and their incremental backups are deleted after each new backup' }
      ]}
      onSubmit={async (v) => { await put('/settings', { backup: { enabled: !!v.enabled, schedule: String(v.schedule || '').trim(), keep: Number(v.keep), incrementalSchedule: v.incremental ? String(v.incrementalSchedule || '').trim() : '', encrypt: !!v.encrypt } }); s.toast('Backup schedule saved', 'success'); list.reload(); }} />);

  const recent = done.filter((b) => b.finishedAt && Date.now() - new Date(b.finishedAt).getTime() <= days * 86400e3).slice().reverse();
  const disk = d ? d.disk : null;
  const other = disk ? Math.max(0, disk.total - disk.free - storedBytes) : 0;

  const jobsTable = (rows: BackupRow[], full: boolean) => rows.length === 0 ? <Empty icon="db">No backups yet. Use Backup Now to create the first one.</Empty> : (
    <table className="table compact">
      <thead><tr><th>Time</th><th>Type</th><th>{full ? 'File' : 'Trigger'}</th><th className="num">Size</th><th>Status</th>{full ? <th>By</th> : null}{full ? <th /> : null}</tr></thead>
      <tbody>{rows.map((b) => (
        <tr key={b.id}>
          <td>{fmtTime(b.finishedAt || b.startedAt)}</td><td>{b.kind === 'incremental' ? <span title={b.changed ? b.changed.tables + ' changed table(s)' + (b.changed.dropped ? ', ' + b.changed.dropped + ' dropped' : '') : ''}>Incremental{b.changed ? ' (' + b.changed.tables + ')' : ''}</span> : 'Full'}{b.encrypted ? <span className="dim small" title="Encrypted (AES-256-GCM)"> <Icon name="lock" size={12} /> encrypted</span> : null}</td>
          <td className={full ? 'mono small' : ''}>{full ? b.fileName : label(b.trigger)}</td>
          <td className="num">{b.status === 'completed' ? fmtBytes(b.sizeBytes) : '-'}</td>
          <td><Badge status={b.status === 'completed' ? 'success' : b.status} />{b.status === 'completed' && !b.available ? <span className="dim small"> (file removed)</span> : null}{b.error ? <span className="c-red small" title={b.error}> {b.error.slice(0, 40)}</span> : null}</td>
          {full ? <td>{b.createdBy || 'scheduler'}</td> : null}
          {full ? <td className="row gap">
            <Btn small icon="shield" title="Verify checksum" disabled={!canManage || !b.available} busy={busy === 'Verify'} onClick={() => verify(b)} />
            <Btn small icon="download" title="Download" disabled={!canManage || !b.available} onClick={() => download(b)} />
            <Btn small icon="check" title="Test restore into a scratch database" disabled={!canManage || !b.available || b.status !== 'completed'} busy={busy === 'Test restore'} onClick={() => testRestore(b)} />
            <Btn small icon="gear" title="Restore the settings saved with this backup" disabled={!canSettings || !b.available || b.status !== 'completed'} onClick={() => restoreSettings(b)} />
            <Btn small icon="refresh" title="Restore" kind="danger" disabled={!canRestore || !b.available || b.status !== 'completed'} onClick={() => restore(b)} />
          </td> : null}
        </tr>
      ))}</tbody>
    </table>
  );

  let body: React.ReactNode = null;
  if (!d) body = list.error ? <ErrorBox error={list.error} /> : <Loading />;
  else if (sec === 'overview') body = (
    <div className="col">
      <Panel title="Backup Overview" icon="chart" actions={<Select value={days} onValue={(v) => setDays(Number(v))} options={[{ value: 7, label: 'Last 7 Days' }, { value: 30, label: 'Last 30 Days' }]} />}>
        {recent.length < 2 ? <Empty icon="chart">The chart shows backup sizes once there are at least two backups in this period ({recent.length} now).</Empty> : (
          <div className="row gap-l">
            <div className="grow"><AreaChart height={170} unit=" MB" labels={recent.map((b) => fmtTime(b.finishedAt).slice(5, 16))} series={[{ name: 'Full', color: '#1e8bff', values: recent.map((b) => Math.round(b.sizeBytes / 10485.76) / 100) }]} /></div>
            <Legend items={[{ name: 'Full (BizDB, gzip)', color: '#1e8bff' }]} />
          </div>
        )}
      </Panel>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.25fr) minmax(0, 1fr)', gap: 14 }}>
        <Panel title="Recent Backup Jobs" icon="db" actions={<button className="link" onClick={() => setSec('tasks')}>View All ›</button>}>{jobsTable(items.slice(0, 5), false)}</Panel>
        <div className="col">
          <Panel title="Recovery Options" icon="refresh">
            <div className="tiles" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
              <button className="tile t-green" disabled={!canRestore} onClick={() => setSec('restore')}><Icon name="folder" size={28} />Restore Data</button>
              <button className="tile" disabled={!canSettings} onClick={() => setDlg(<RestoreConfig onClose={() => setDlg(null)} />)}><Icon name="desktop" size={28} />Restore System Settings</button>
              <button className="tile" disabled={!canRestore} onClick={() => setDlg(<PointInTime items={stored} onClose={() => setDlg(null)} onPick={(b) => { setDlg(null); restore(b); }} />)}><Icon name="layers" size={28} />Point-in-Time Recovery</button>
            </div>
          </Panel>
          <DrPanel last={last} lastVerify={lastVerify} directory={d.directory} />
        </div>
      </div>
      <StoragePanel disk={disk} storedBytes={storedBytes} other={other} />
    </div>
  );
  else if (sec === 'tasks') body = <Panel title={'Backup Tasks (' + items.length + ')'} icon="db" actions={<Btn small icon="refresh" onClick={reload}>Refresh</Btn>}>{jobsTable(items, true)}</Panel>;
  else if (sec === 'schedule') body = (
    <Panel title="Backup Schedule" icon="calendar" actions={<Btn kind="primary" small icon="edit" disabled={!canSettings} onClick={editSchedule}>Edit Schedule</Btn>}>
      <InfoRows rows={[
        ['Scheduled backups', <Toggle value={d.schedule.enabled} disabled={!canSettings} onValue={(v) => run('Schedule', () => put('/settings', { backup: Object.assign({}, d.schedule, { enabled: v }) }), v ? 'Scheduled backups on' : 'Scheduled backups off').then(list.reload)} />],
        ['Runs', scheduleText(d.schedule.schedule)],
        ['Cron expression', <span className="mono">{d.schedule.schedule}</span>],
        ['Next backup', d.nextRun ? fmtTime(d.nextRun) : 'Not scheduled'],
        ['Backups kept', d.schedule.keep],
        ['Incremental backups', d.schedule.incrementalSchedule ? scheduleText(d.schedule.incrementalSchedule) : 'Off'],
        ['Encryption', d.schedule.encrypt ? 'On (AES-256-GCM)' : 'Off'],
        ['Method', 'mysqldump --single-transaction (consistent InnoDB snapshot), gzip, SHA-256 checksum; an incremental backup holds only the tables changed since the backup before it']
      ]} />
    </Panel>
  );
  else if (sec === 'storage') body = (
    <div className="col">
      <StoragePanel disk={disk} storedBytes={storedBytes} other={other} />
      <Panel title="Storage Location" icon="folder"><InfoRows rows={[['Backup folder', <span className="mono">{d.directory}</span>], ['Drive', disk ? disk.drive : 'Not measured yet'], ['Backup files', stored.length], ['Backup data', fmtBytes(storedBytes)], ['Largest backup', fmtBytes(stored.reduce((a, b) => Math.max(a, b.sizeBytes), 0))]]} /></Panel>
    </div>
  );
  else if (sec === 'restore') body = (
    <div className="col">
    <Panel title="Restore & Recovery" icon="refresh">
      <div className="note-box"><Icon name="info" size={16} /> Restoring replaces BizDB with the chosen backup. A safety backup of the current data is made first, the audit trail is kept, and Eagle Engine restarts. You must type the file name to confirm.</div>
      {!canRestore ? <NoAccess perm="backup.restore" /> : jobsTable(stored, true)}
    </Panel>
    <Panel title="Recovery History" icon="history">
      {!recov.data ? <Loading /> : recov.data.length === 0 ? <Empty icon="history">No restore or test restore yet. Test a backup with ✓ to know it can be restored.</Empty> : (
        <table className="table compact">
          <thead><tr><th>Time</th><th>What</th><th>Backup</th><th>Result</th><th>By</th><th className="num">Duration</th></tr></thead>
          <tbody>{recov.data.map((h) => (
            <tr key={h.id}>
              <td>{fmtTime(h.startedAt)}</td>
              <td>{h.kind === 'test' ? 'Test restore' : 'Restore'}</td>
              <td className="mono small">{h.fileName}{h.applied.length > 1 ? <span className="dim"> (+{h.applied.length - 1} earlier)</span> : null}</td>
              <td><Badge status={h.status === 'completed' ? 'success' : h.status === 'running' ? 'running' : 'failed'} />{h.kind === 'test' && h.details && h.details.checked ? <span className="dim small"> {h.details.checked} tables, {h.details.rows} rows</span> : null}{h.error ? <span className="c-red small" title={h.error}> {h.error.slice(0, 60)}</span> : null}</td>
              <td>{h.username || 'system'}</td>
              <td className="num">{h.durationMs !== null ? (h.durationMs / 1000).toFixed(1) + ' s' : '-'}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </Panel>
    </div>
  );
  else if (sec === 'protection') body = (
    <Panel title="Data Protection" icon="shield" actions={<Btn small icon="shield" disabled={!canManage || !stored.length} busy={busy === 'Verify all'} onClick={() => run('Verify all', async () => {
      let bad = 0; for (const b of stored) { const r = await post<{ ok: boolean }>('/backups/' + encodeURIComponent(b.fileName) + '/verify'); if (!r.ok) bad++; } return bad;
    }).then((bad) => { if (bad === undefined) return; s.toast(bad ? bad + ' backup(s) failed verification' : 'All ' + stored.length + ' backups verified', bad ? 'error' : 'success'); logs.reload(); })}>Verify All</Btn>}>
      <InfoRows rows={[
        ['Integrity', 'Each backup stores the SHA-256 checksum of its file; Verify recalculates it from the file on disk and compares'],
        ['Last verification', lastVerify ? fmtTime(lastVerify.ts) + ' — ' + lastVerify.resourceId + ' (' + lastVerify.outcome + ')' : 'Not verified yet'],
        ['Restore safety', 'A safety backup is created before every restore; a damaged backup is refused'],
        ['Encryption', d.encryption && d.encryption.encrypt ? 'New backups are encrypted (AES-256-GCM)' : 'Off: new backups are not encrypted'],
        ['Backup key', d.encryption && d.encryption.passphrase ? 'Backup passphrase, set ' + fmtTime(d.encryption.passphraseSetAt) : 'This installation\'s own key (encrypted backups open only here)'],
        ['Access', 'Creating, verifying and downloading need backup.manage; restoring needs backup.restore'],
        ['Audit', 'Every backup action is recorded in the audit history']
      ]} />
      <div className="row gap mt">
        <Btn icon="key" disabled={!canManage} onClick={() => setPassphrase(false)}>{d.encryption && d.encryption.passphrase ? 'Change Passphrase' : 'Set Passphrase'}</Btn>
        {d.encryption && d.encryption.passphrase ? <Btn icon="trash" disabled={!canManage} onClick={() => setPassphrase(true)}>Remove Passphrase</Btn> : null}
      </div>
    </Panel>
  );
  else if (sec === 'retention') body = (
    <Panel title="Retention Policy" icon="hourglass" actions={<Btn small icon="edit" kind="primary" disabled={!canSettings} onClick={editSchedule}>Change</Btn>}>
      <InfoRows rows={[['Completed backups kept', d.schedule.keep], ['Currently stored', stored.length], ['Pruning', 'After each successful backup the oldest completed backups beyond this number are deleted from disk'], ['Records', 'The backup history in BizDB is kept; deleted files show "file removed"']]} />
    </Panel>
  );
  else if (sec === 'logs') body = (
    <Panel title="Backup Logs" icon="logs">
      {!s.can('audit.view') ? <NoAccess perm="audit.view" /> : !logs.data ? <Loading /> : logs.data.length === 0 ? <Empty icon="logs">No backup actions recorded yet.</Empty> : (
        <table className="table compact"><thead><tr><th>Time</th><th>User</th><th>Action</th><th>Backup</th><th>Result</th></tr></thead>
          <tbody>{logs.data.map((x) => <tr key={x.id}><td>{fmtTime(x.ts)}</td><td>{x.username || 'system'}</td><td>{x.action}</td><td className="mono small">{x.resourceId}</td><td><Badge status={x.outcome} /></td></tr>)}</tbody></table>
      )}
    </Panel>
  );
  else if (sec === 'dr') body = (
    <div className="col">
      <DrPanel last={last} lastVerify={lastVerify} directory={d.directory} />
      <Panel title="Off-site Copy" icon="download">
        <div className="confirm-text">Eagle IIMS runs without internet. For disaster recovery keep a copy of the latest backup on another machine or removable media. Download writes the backup file to a location you choose.</div>
        <div className="row gap mt"><Btn kind="primary" icon="download" disabled={!canManage || !last || !last.available} onClick={() => last && download(last)}>Download Latest Backup</Btn><Btn icon="shield" disabled={!canManage || !last || !last.available} onClick={() => last && verify(last)}>Verify Latest</Btn></div>
      </Panel>
    </div>
  );

  return (
    <div className="page">
      <PageHead icon="db" title="Backup & Recovery" subtitle="Data Backup, Restore, Protection and Disaster Recovery Management">
        <Btn kind="primary" icon="db" disabled={!canManage || !!(d && d.running)} busy={busy === 'Backup'} onClick={backupNow}>Backup Now</Btn>
        <Btn icon="db" disabled={!canManage || !!(d && d.running)} busy={busy === 'Backup changes'} onClick={backupChanges}>Back Up Changes</Btn>
        <Btn icon="refresh" disabled={!canRestore} onClick={() => setSec('restore')}>Restore</Btn>
        <Btn icon="calendar" disabled={!canSettings} onClick={editSchedule}>Schedule</Btn>
        <Btn icon="gear" onClick={() => setSec('retention')}>Settings</Btn>
      </PageHead>
      <Kpis items={[
        { icon: 'db', label: 'Last Backup', value: last ? <span style={{ fontSize: 21 }}>{fmtTime(last.finishedAt).slice(0, 16)}</span> : 'Never', color: 'green' },
        { icon: 'calendar', label: 'Next Backup', value: d ? (d.nextRun ? <span style={{ fontSize: 21 }}>{fmtTime(d.nextRun).slice(0, 16)}</span> : 'Not scheduled') : '-', color: 'blue' },
        { icon: 'disk', label: 'Backup Size', value: last ? fmtBytes(last.sizeBytes) : '-', color: 'purple', sub: 'latest backup' },
        { icon: 'boxes', label: 'Total Backups', value: stored.length, color: 'yellow', sub: fmtBytes(storedBytes) + ' stored' },
        { icon: 'shield', label: 'Status', value: status, color: status === 'Protected' ? 'cyan' : status === 'Running' ? 'blue' : 'red' }
      ]} />
      <div className="split" style={{ gridTemplateColumns: '250px minmax(0, 1fr)' }}>
        <SideMenu title="Backup Jobs" icon="db" items={MENU} value={sec} onChange={setSec} />
        <div className="col scroll">{body}</div>
      </div>
      {dlg}
    </div>
  );
}

function StoragePanel({ disk, storedBytes, other }: { disk: BackupList['disk']; storedBytes: number; other: number }) {
  const pct = (n: number) => (disk && disk.total ? (n / disk.total) * 100 : 0);
  return (
    <Panel title="Backup Storage" icon="disk" actions={disk ? <span className="dim">Used: {fmtBytes(disk.total - disk.free)} / {fmtBytes(disk.total)} ({disk.usedPct}%)</span> : null}>
      {!disk ? <Empty icon="disk">Disk usage is measured by Eagle Engine every 30 seconds; backup data uses {fmtBytes(storedBytes)}.</Empty> : (
        <>
          <div className="bar-track"><i style={{ width: Math.max(pct(storedBytes), storedBytes ? 0.5 : 0) + '%', background: 'linear-gradient(90deg,#1e8bff,#22d3ee)' }} /><i style={{ width: pct(other) + '%', background: '#55657f' }} /></div>
          <div className="storage-legend">
            <span><i style={{ background: '#1e8bff' }} />Backup Data ({fmtBytes(storedBytes)})</span>
            <span><i style={{ background: '#55657f' }} />Other Data ({fmtBytes(other)})</span>
            <span><i style={{ background: '#22324d', border: '1px solid #3a5075' }} />Free Space ({fmtBytes(disk.free)})</span>
          </div>
        </>
      )}
    </Panel>
  );
}

function DrPanel({ last, lastVerify, directory }: { last: BackupRow | null; lastVerify: AuditRow | null; directory: string }) {
  const ready = !!(last && last.available);
  return (
    <Panel title="Disaster Recovery (DR)" icon="shield">
      <InfoRows rows={[
        ['DR Status', <Badge status={ready ? 'ok' : 'warning'}>{ready ? 'Ready' : 'No restorable backup'}</Badge>],
        ['Latest restore point', last ? fmtTime(last.finishedAt) : '-'],
        ['Last verification', lastVerify ? fmtTime(lastVerify.ts) + ' (' + lastVerify.outcome + ')' : 'Not verified yet'],
        ['Backup folder', <span className="mono small">{directory}</span>]
      ]} />
    </Panel>
  );
}

// Restore point picker: the backups closest to (at or before) a chosen time.
function PointInTime({ items, onClose, onPick }: { items: BackupRow[]; onClose(): void; onPick(b: BackupRow): void }) {
  const [at, setAt] = useState(() => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16));
  const t = new Date(at).getTime();
  const before = items.filter((b) => b.finishedAt && new Date(b.finishedAt).getTime() <= t);
  return (
    <Modal title="Point-in-Time Recovery" icon="layers" onClose={onClose} footer={<Btn onClick={onClose}>Close</Btn>}>
      <div className="confirm-text">Recovery uses full backups: choose the time to go back to and restore the latest backup made before it.</div>
      <label className="field mt"><span>Recover data as of</span><input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></label>
      {before.length === 0 ? <Empty icon="db">No backup was made before this time.</Empty> : (
        <table className="table compact mt"><thead><tr><th>Backup time</th><th>File</th><th className="num">Size</th><th /></tr></thead>
          <tbody>{before.slice(0, 8).map((b, i) => <tr key={b.id}><td>{fmtTime(b.finishedAt)}{i === 0 ? <Badge status="ok">Closest</Badge> : null}</td><td className="mono small">{b.fileName}</td><td className="num">{fmtBytes(b.sizeBytes)}</td><td><Btn small kind="danger" icon="refresh" onClick={() => onPick(b)}>Restore</Btn></td></tr>)}</tbody></table>
      )}
    </Modal>
  );
}

// Restores Eagle Engine settings from a configuration export (machine-specific database settings are kept).
export function RestoreConfig({ onClose }: { onClose(): void }) {
  const s = useSession();
  const { run, busy } = useAction();
  const exportCfg = () => run('Export settings', async () => {
    const r = await bridge.api('GET', '/api/settings/export');
    if (r.status !== 200) throw new Error((r.body && r.body.error) || 'HTTP ' + r.status);
    return bridge.saveFile({ defaultName: 'eagle-engine-config.json', content: r.text || JSON.stringify(r.body, null, 2), filters: [{ name: 'JSON', extensions: ['json'] }] });
  }).then((r) => { if (r && r.saved) s.toast('Settings saved to ' + r.path, 'success'); });
  const importCfg = () => run('Restore settings', async () => {
    const f = await bridge.openFile({ filters: [{ name: 'Eagle Engine configuration', extensions: ['json'] }] });
    if (!f.opened) return null;
    return post<{ restartRequired: boolean }>('/settings/import', JSON.parse(f.content || '{}'));
  }).then((r) => { if (r) { s.toast('Settings restored' + (r.restartRequired ? '; restart Eagle Engine to apply them' : ''), 'success'); onClose(); } });
  return (
    <Modal title="Restore System Settings" icon="desktop" onClose={onClose} footer={<Btn onClick={onClose}>Close</Btn>}>
      <div className="confirm-text">System settings (ports, paths, security policy, schedules) are kept outside BizDB. Export them to a file, or restore them from an earlier export. Database location and server ID are never overwritten.</div>
      <div className="row gap mt"><Btn icon="download" busy={busy === 'Export settings'} onClick={exportCfg}>Export Settings</Btn><Btn kind="primary" icon="upload" busy={busy === 'Restore settings'} onClick={importCfg}>Restore from File</Btn></div>
    </Modal>
  );
}
