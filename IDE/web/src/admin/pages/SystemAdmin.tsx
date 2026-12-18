// System Administration: Eagle Engine configuration (general, parameters, services, environment, network,
// time and region, language, maintenance), system information, services, quick maintenance,
// restart / shutdown, and the administration tools.
import React, { useEffect, useState } from 'react';
import { get, post, put } from '../api';
import { Icon } from '@shared/icons';
import { PageId, useSession, useTopic } from '../store';
import { Badge, Btn, ConfirmDialog, Empty, ErrorBox, fmtTime, fmtUptime, FormDialog, InfoRows, label, Loading, Modal, NoAccess, PageHead, Panel, Select, SideMenu, Toggle, useAction, useLoad } from '@shared/ui';
import { LogsDialog, ServiceControl, SystemCheckDialog } from './Monitoring';
import { RestoreConfig } from './Backup';
import { describeSchedule } from '../../lib/ScheduleBuilder';

type Cfg = Record<string, any>;
// The security policy is edited on Users & Roles › Sessions & Security (Security Policy tab).
const SECURITY_POLICY = 'server:security/policy' as PageId;
interface FieldSpec { sec: string; key: string; label: string; type: 'text' | 'number' | 'select' | 'toggle' | 'lines'; options?: { value: string; label: string }[]; min?: number; max?: number; hint?: string; readOnly?: boolean }

const MENU = [
  { id: 'general', label: 'General Settings', icon: 'sliders' },
  { id: 'parameters', label: 'System Parameters', icon: 'table' },
  { id: 'services', label: 'Service Management', icon: 'db' },
  { id: 'environment', label: 'Environment & Folders', icon: 'folder' },
  { id: 'database', label: 'Database', icon: 'db' },
  { id: 'network', label: 'Network Configuration', icon: 'network' },
  { id: 'time', label: 'Time & Region', icon: 'clock' },
  { id: 'language', label: 'Language', icon: 'language' },
  { id: 'maintenance', label: 'Maintenance', icon: 'wrench' }
];
const LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'].map((x) => ({ value: x, label: label(x) }));
// Config sections each menu page edits (saved together with Save).
const SECTIONS: Record<string, string[]> = { general: ['general', 'options'], parameters: ['execution', 'integration', 'models', 'ai'], services: ['services'], environment: ['paths'], database: ['database'], network: ['general', 'network'], time: ['general'], language: ['general'], maintenance: ['options', 'logging'] };

// local: the Eagle Engine on this computer is controlled by the bar above (studios/index.tsx): no Restart / Shutdown here.
export default function SystemAdmin({ local }: { local?: boolean }) {
  const s = useSession();
  const { run, busy } = useAction();
  const [sec, setSec] = useState('general');
  const [draft, setDraft] = useState<Cfg | null>(null);
  const [dlg, setDlg] = useState<React.ReactNode>(null);
  const cfg = useLoad(() => get<any>('/settings'), []);
  const st = useLoad(() => get<any>('/system/status'), []);
  const svc = useLoad(() => (s.can('services.view') ? get<any>('/services') : Promise.resolve(null)), []);
  const rt = useLoad(() => get<any>('/settings/runtime'), []);
  const dbs = useLoad(() => get<any>('/settings/database/status'), []);
  useEffect(() => { if (cfg.data) setDraft(JSON.parse(JSON.stringify(cfg.data.config))); }, [cfg.data]);
  useTopic('services', () => svc.reload(), []);
  if (!s.can('settings.view')) return <div className="page"><NoAccess perm="settings.view" /></div>;

  const canEdit = s.can('settings.manage');
  const canControl = s.can('server.control');
  const orig: Cfg | null = cfg.data ? cfg.data.config : null;
  const dirty = orig && draft ? Object.keys(orig).filter((k) => JSON.stringify(orig[k]) !== JSON.stringify(draft[k])) : [];
  const setVal = (secName: string, key: string, v: any) => setDraft((d) => (d ? Object.assign({}, d, { [secName]: Object.assign({}, d[secName], { [key]: v }) }) : d));
  const save = () => draft && run('Save', async () => {
    const body: Cfg = {}; dirty.forEach((k) => { body[k] = draft[k]; });
    const r = await put<{ restartRequired: boolean }>('/settings', body);
    await cfg.reload(); st.reload();
    return r;
  }).then((r) => { if (r) s.toast(r.restartRequired ? 'Settings saved; restart Eagle Engine to apply the port, address or path changes' : 'Settings saved', r.restartRequired ? 'info' : 'success'); });
  const restart = () => setDlg(<ConfirmDialog title="Restart Eagle Engine" message="Eagle Engine restarts all services. Running executions are stopped, connected clients reconnect automatically within a few seconds." confirmLabel="Restart" danger onClose={() => setDlg(null)}
    onConfirm={async () => { const r = await post<any>('/server/restart'); s.toast(r.message, 'info'); }} />);
  const shutdown = () => setDlg(<ConfirmDialog title="Shut Down Eagle Engine" danger typeToConfirm="SHUTDOWN" confirmLabel="Shut Down" onClose={() => setDlg(null)}
    message={<>Eagle Engine and the MySQL it manages stop gracefully. <b>Every workbench and device connection is lost</b> until Eagle Engine is started again on the server computer ({st.data ? st.data.lan : 'server'}).</>}
    onConfirm={async () => { const r = await post<any>('/server/shutdown', { confirm: 'SHUTDOWN' }); s.toast(r.message, 'info'); }} />);

  const services: any[] = svc.data ? svc.data.services : [];
  const env: any[] = rt.data ? rt.data.items || [] : [];
  const envVer = (id: string) => { const x = env.find((e) => e.id === id); return x ? x.name + ' ' + x.version : '-'; };

  const field = (f: FieldSpec) => {
    if (!draft) return null;
    const v = draft[f.sec] ? draft[f.sec][f.key] : undefined;
    const dis = !canEdit || f.readOnly;
    let input: React.ReactNode;
    if (f.type === 'toggle') input = <Toggle value={!!v} disabled={dis} onValue={(x) => setVal(f.sec, f.key, x)} />;
    else if (f.type === 'select') input = <Select value={v} disabled={dis} onValue={(x) => setVal(f.sec, f.key, x)} options={f.options || []} />;
    else if (f.type === 'lines') input = <textarea rows={4} disabled={dis} value={(v || []).join('\n')} onChange={(e) => setVal(f.sec, f.key, e.target.value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean))} />;
    else if (f.type === 'number') input = <input type="number" min={f.min} max={f.max} disabled={dis} value={v === undefined || v === null ? '' : v} onChange={(e) => setVal(f.sec, f.key, e.target.value === '' ? '' : Number(e.target.value))} />;
    else input = <input disabled={dis} value={v || ''} onChange={(e) => setVal(f.sec, f.key, e.target.value)} />;
    const changed = orig && JSON.stringify(orig[f.sec] && orig[f.sec][f.key]) !== JSON.stringify(v);
    return <label key={f.sec + '.' + f.key} className="field"><span>{f.label}{changed ? <b className="c-yellow"> *</b> : null}</span>{input}{f.hint ? <small>{f.hint}</small> : null}</label>;
  };
  const form = (title: string, icon: string, fields: FieldSpec[], extra?: React.ReactNode) => (
    <Panel title={title} icon={icon} actions={SECTIONS[sec] ? <Btn small icon="undo" disabled={!SECTIONS[sec].some((k) => dirty.indexOf(k) >= 0)} onClick={() => setDraft((d) => { if (!d || !orig) return d; const n = Object.assign({}, d); SECTIONS[sec].forEach((k) => { n[k] = JSON.parse(JSON.stringify(orig[k])); }); return n; })}>Undo</Btn> : null}>
      {!canEdit ? <div className="note-box"><Icon name="lock" size={16} /> Read only: changing settings needs settings.manage.</div> : null}
      <div className="form-grid">{fields.map(field)}</div>
      {extra}
    </Panel>
  );
  const tz = cfg.data ? (cfg.data.timeZones as string[]).map((x) => ({ value: x, label: x })) : [];

  let body: React.ReactNode;
  if (!draft || !cfg.data) body = cfg.error ? <ErrorBox error={cfg.error} /> : <Loading />;
  else if (sec === 'general') body = form('General Settings', 'sliders', [
    { sec: 'general', key: 'serverName', label: 'Server name', type: 'text' },
    { sec: 'general', key: 'serverId', label: 'Server ID', type: 'text', readOnly: true, hint: 'Fixed at installation' },
    { sec: 'general', key: 'logLevel', label: 'Log level', type: 'select', options: LEVELS },
    { sec: 'options', key: 'autoStart', label: 'Start with Windows (at logon)', type: 'toggle' },
    { sec: 'options', key: 'autoRecovery', label: 'Auto recovery (restart after a crash)', type: 'toggle' },
    { sec: 'options', key: 'notifications', label: 'Notifications to workbenches', type: 'toggle' },
    { sec: 'options', key: 'performanceMonitoring', label: 'Performance monitoring', type: 'toggle' }
  ]);
  else if (sec === 'parameters') body = (
    <div className="col">
      {form('Execution (ECU)', 'zap', [
        { sec: 'execution', key: 'maxConcurrent', label: 'Concurrent executions', type: 'number', min: 1, max: 64 },
        { sec: 'execution', key: 'defaultTimeoutMs', label: 'Default timeout (ms)', type: 'number', min: 1000 },
        { sec: 'execution', key: 'scriptMemoryMb', label: 'Script memory limit (MB)', type: 'number', min: 8 },
        { sec: 'execution', key: 'historyRetentionDays', label: 'Execution history (days)', type: 'number', min: 1 }
      ])}
      {form('Device Integration (CPS)', 'plug', [
        { sec: 'integration', key: 'pollIntervalMs', label: 'Poll interval (ms)', type: 'number', min: 100 },
        { sec: 'integration', key: 'commandTimeoutMs', label: 'Command timeout (ms)', type: 'number', min: 500 },
        { sec: 'integration', key: 'reconnectMs', label: 'Reconnect delay (ms)', type: 'number', min: 500 },
        { sec: 'integration', key: 'measurementLogIntervalMs', label: 'Measurement log interval (ms)', type: 'number', min: 1000 },
        { sec: 'integration', key: 'measurementRetentionDays', label: 'Measurement retention (days)', type: 'number', min: 1 }
      ])}
      {form('Prediction Models (local Python 3.7)', 'cpu', [
        { sec: 'models', key: 'python', label: 'Python interpreter', type: 'text', hint: 'Full path of python.exe; empty: found automatically (python\\runtime, then the usual install folders)' },
        { sec: 'models', key: 'predictTimeoutMs', label: 'Prediction timeout (ms)', type: 'number', min: 1000, max: 600000 },
        { sec: 'models', key: 'trainTimeoutMin', label: 'Training time limit (min)', type: 'number', min: 1, max: 1440 }
      ])}
      {form('AI Gateway (local model server)', 'cpu', [
        { sec: 'ai', key: 'enabled', label: 'Use a local AI model', type: 'toggle' },
        { sec: 'ai', key: 'endpoint', label: 'Model server address', type: 'text', hint: 'An OpenAI-compatible server on this computer or the local network (by IP), e.g. llama.cpp server http://127.0.0.1:8080; nothing is sent to the internet' },
        { sec: 'ai', key: 'model', label: 'Model name', type: 'text', hint: 'As the model server names it; empty: its default' },
        { sec: 'ai', key: 'timeoutMs', label: 'Answer time limit (ms)', type: 'number', min: 1000, max: 600000 },
        { sec: 'ai', key: 'maxTokens', label: 'Longest answer (tokens)', type: 'number', min: 16, max: 4000 },
        { sec: 'ai', key: 'logText', label: 'Keep the questions and answers in the inference log', type: 'toggle' },
        { sec: 'ai', key: 'logRetentionDays', label: 'Inference log kept (days)', type: 'number', min: 1, max: 3650 }
      ])}
    </div>
  );
  else if (sec === 'services') body = (
    <div className="col">
      {form('Services Started with Eagle Engine', 'db', [
        { sec: 'services', key: 'erp', label: 'ERP Service Engine', type: 'toggle' },
        { sec: 'services', key: 'mes', label: 'MES Service Engine', type: 'toggle' },
        { sec: 'services', key: 'cps', label: 'CPS Service Engine', type: 'toggle' }
      ])}
      <ServicesPanel services={services} canControl={s.can('services.control')} onManage={() => setDlg(<ServiceControl canControl={s.can('services.control')} services={services} onClose={() => setDlg(null)} onChanged={svc.reload} />)} />
    </div>
  );
  else if (sec === 'environment') body = (
    <div className="col">
      <Panel title="Runtime Environment" icon="folder" actions={<Btn small icon="refresh" busy={rt.loading} onClick={() => get<any>('/settings/runtime?refresh=1').then((r) => rt.setData(r)).catch(() => null)}>Detect Again</Btn>}>
        {!rt.data ? <Loading /> : (
          <table className="table compact"><thead><tr><th>Component</th><th>Version</th><th>Required</th><th>Note</th><th>Status</th></tr></thead>
            <tbody>{env.map((x) => <tr key={x.id}><td>{x.name}</td><td>{x.version}</td><td>{x.required}</td><td className="dim">{x.note}</td><td><Badge status={x.ok ? 'ok' : 'warning'} /></td></tr>)}</tbody></table>
        )}
      </Panel>
      {form('Working Folders', 'folderOpen', (['projects', 'packages', 'data', 'logs', 'backups'] as const).map((k) => ({ sec: 'paths', key: k, label: label(k) + ' folder', type: 'text', hint: cfg.data.resolvedPaths[k] || '' } as FieldSpec)), <div className="dim small mt">Relative folders start at the Eagle Engine folder ({cfg.data.root}). Changes apply after Eagle Engine restarts.</div>)}
    </div>
  );
  else if (sec === 'database') body = form('Database Connection (BizDB)', 'db', [
    { sec: 'database', key: 'managed', label: 'Managed MySQL 5.6 (Eagle Engine starts its own instance)', type: 'toggle' },
    { sec: 'database', key: 'host', label: 'Host', type: 'text', hint: 'Restart required' },
    { sec: 'database', key: 'port', label: 'Port', type: 'number', min: 1, max: 65535, hint: 'Restart required' },
    { sec: 'database', key: 'database', label: 'Database', type: 'text' },
    { sec: 'database', key: 'user', label: 'User', type: 'text', hint: 'The password is kept in the protected secrets file' },
    { sec: 'database', key: 'poolSize', label: 'Connection pool size', type: 'number', min: 1, max: 200 }
  ], <>
    {!dbs.data ? (dbs.error ? <ErrorBox error={dbs.error} /> : <Loading />) : !dbs.data.ok ? <ErrorBox error={dbs.data.error || 'BizDB is not reachable'} /> : (
      <InfoRows rows={[['Server', 'MySQL ' + dbs.data.version], ['Address', dbs.data.host + ':' + dbs.data.port], ['Database', dbs.data.database + ' · ' + dbs.data.tables + ' tables'], ['Latency', dbs.data.latencyMs + ' ms']]} />
    )}
    <div className="row mt"><Btn icon="zap" disabled={!canEdit} busy={busy === 'Test connection'} onClick={() => run('Test connection', () => post<any>('/settings/database/test', { host: draft.database.host, port: draft.database.port, database: draft.database.database, user: draft.database.user })).then((t) => { if (t) s.toast(t.ok ? 'Connection OK: MySQL ' + t.version + ', ' + t.latencyMs + ' ms' : 'Connection failed: ' + t.error, t.ok ? 'success' : 'error'); })}>Test Connection</Btn></div>
  </>);
  else if (sec === 'network') body = form('Network Configuration', 'network', [
    { sec: 'general', key: 'consolePort', label: 'Console port', type: 'number', min: 1, max: 65535, hint: 'Restart required' },
    { sec: 'general', key: 'apiPort', label: 'API port', type: 'number', min: 1, max: 65535, hint: 'Restart required; workbenches connect to this port' },
    { sec: 'general', key: 'wsPort', label: 'WebSocket port', type: 'number', min: 1, max: 65535, hint: 'Restart required' },
    { sec: 'network', key: 'bindAddress', label: 'Bind address', type: 'text', hint: '0.0.0.0 = all network cards; restart required' },
    { sec: 'network', key: 'allowedNetworks', label: 'Allowed networks (CIDR, one per line)', type: 'lines', hint: 'Requests from other addresses are refused; 127.0.0.0/8 is always kept' },
    { sec: 'network', key: 'corsOrigins', label: 'Allowed browser origins (one per line)', type: 'lines' }
  ], <InfoRows rows={[['LAN addresses of the server', (cfg.data.lanAddresses || []).join(', ') || '-']]} />);
  else if (sec === 'time') body = form('Time & Region', 'clock', [
    { sec: 'general', key: 'timeZone', label: 'Time zone', type: 'select', options: tz, hint: 'Used for schedules and reports' }
  ], <InfoRows rows={[['Server time zone now', st.data ? st.data.timeZone : '-'], ['This workstation', Intl.DateTimeFormat().resolvedOptions().timeZone + ' — ' + fmtTime(new Date())], ['Backup schedule', cfg.data.config.backup.schedule]]} />);
  else if (sec === 'language') body = form('Language', 'language', [
    { sec: 'general', key: 'language', label: 'Eagle Engine console language', type: 'select', options: [{ value: 'en', label: 'English' }, { value: 'zh', label: '中文 (Chinese)' }] }
  ]);
  else body = (
    <div className="col">
      {form('Maintenance', 'wrench', [
        { sec: 'options', key: 'autoRecovery', label: 'Auto recovery', type: 'toggle' },
        { sec: 'logging', key: 'retentionDays', label: 'System log retention (days)', type: 'number', min: 1, max: 3650 }
      ])}
      <Panel title="Maintenance Operations" icon="wrench">
        <div className="tiles" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
          <button className="tile" disabled={!s.can('logs.manage')} onClick={() => setDlg(<FormDialog title="Archive System Logs" icon="archive" onClose={() => setDlg(null)} initial={{ days: 30 }} submitLabel="Archive"
            fields={[{ key: 'days', label: 'Archive log records older than (days)', type: 'number', min: 0, max: 3650 }]}
            onSubmit={async (v) => { const r = await post<any>('/logs/archive', { olderThanDays: Number(v.days) }); s.toast(r.archived ? r.archived + ' records archived to ' + r.file : 'Nothing to archive', 'success'); }} />)}><Icon name="archive" size={26} />Archive Logs</button>
          <button className="tile" disabled={!canEdit} onClick={() => setDlg(<RestoreConfig onClose={() => setDlg(null)} />)}><Icon name="save" size={26} />Export / Restore Settings</button>
          <button className="tile t-yellow" disabled={!canEdit} onClick={() => setDlg(<ConfirmDialog title="Restore Default Settings" danger typeToConfirm="DEFAULTS" confirmLabel="Restore Defaults" onClose={() => setDlg(null)}
            message="All Eagle Engine settings return to their defaults (server ID is kept). Business data in BizDB is not touched. A restart may be needed for ports and paths."
            onConfirm={async () => { const r = await post<any>('/settings/restore-defaults'); await cfg.reload(); s.toast(r.restartRequired ? 'Defaults restored; restart Eagle Engine' : 'Defaults restored', 'success'); }} />)}><Icon name="undo" size={26} />Restore Defaults</button>
        </div>
      </Panel>
    </div>
  );

  const tools: { n: string; i: string; go(): void; ok?: boolean }[] = [
    { n: 'User & Role Admin', i: 'sitemap', go: () => s.go('roles') },
    { n: 'Access Control', i: 'shield', go: () => s.go(SECURITY_POLICY) },
    { n: 'License Management', i: 'crown', go: () => s.go('license') },
    { n: 'Module Management', i: 'grid', go: () => s.go('business') },
    { n: 'Log Management', i: 'logs', go: () => setDlg(<LogsDialog onClose={() => setDlg(null)} />), ok: s.can('logs.view') },
    { n: 'Job Scheduler', i: 'calendar', go: () => setDlg(<Jobs onClose={() => setDlg(null)} />), ok: s.can('executions.view') },
    { n: 'System Tools', i: 'wrench', go: () => setSec('maintenance') },
    { n: 'About', i: 'info', go: () => setDlg(<About st={st.data} env={env} onClose={() => setDlg(null)} />) }
  ];

  return (
    <div className="page">
      <PageHead icon="server" title="Eagle Engine" subtitle={st.data ? st.data.serverName + ' · v' + st.data.version + ' · up ' + fmtUptime(st.data.uptimeSec) + ' · ' + (st.data.database.connected ? 'database connected' : 'database not connected') : 'Settings, database, folders, services and maintenance'}>
        <Btn kind="primary" icon="save" disabled={!canEdit || !dirty.length} busy={busy === 'Save'} onClick={save}>{dirty.length ? 'Save (' + dirty.length + ')' : 'Save'}</Btn>
        {!local ? <Btn icon="refresh" disabled={!canControl} onClick={restart}>Restart</Btn> : null}
        {!local ? <Btn icon="power" disabled={!canControl} onClick={shutdown}>Shutdown</Btn> : null}
        <Btn icon="wrench" onClick={() => document.getElementById('admin-tools')?.scrollIntoView({ behavior: 'smooth' })}>Admin Tools</Btn>
      </PageHead>
      {st.error ? <ErrorBox error={st.error} /> : null}
      <div className="split" style={{ gridTemplateColumns: '270px minmax(0, 1fr)' }}>
        <SideMenu title="System Configuration" icon="gear" items={MENU.map((m) => ({ id: m.id, icon: m.icon, label: m.label + ((SECTIONS[m.id] || []).some((k) => dirty.indexOf(k) >= 0) ? ' *' : '') }))} value={sec} onChange={setSec} />
        <div className="col scroll">
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.3fr) minmax(0, 1fr)', gap: 14 }}>
            <Panel title="System Information" icon="info">
              {!st.data ? <Loading /> : <InfoRows rows={[
                ['System Name', st.data.serverName + ' (' + st.data.serverId + ')'], ['Version', 'v' + st.data.version + ' — started ' + fmtTime(st.data.startedAt)],
                ['Platform', envVer('node') + ' / ' + envVer('python')], ['Database', 'MySQL ' + (st.data.database.version || '?') + ' (' + (st.data.database.database || 'BizDB') + ')'],
                ['Deploy Mode', 'Local / LAN (Offline) — ' + st.data.lan + ':' + (st.data.ports.api || 46101)]
              ]} />}
            </Panel>
            <ServicesPanel services={services} canControl={s.can('services.control')} onManage={() => setDlg(<ServiceControl canControl={s.can('services.control')} services={services} onClose={() => setDlg(null)} onChanged={svc.reload} />)} compact />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 14 }}>
            <Panel title="Quick Maintenance" icon="rocket">
              <div className="tiles" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' }}>
                <button className="tile" style={{ minHeight: 56, flexDirection: 'row' }} disabled={!canControl} onClick={() => run('Clear cache', () => post('/system/maintenance/clear-cache'), 'User and permission cache cleared')}><Icon name="broom" size={20} />Clear Cache</button>
                <button className="tile" style={{ minHeight: 56, flexDirection: 'row' }} disabled={!canControl || busy === 'Rebuild index'} onClick={() => run('Rebuild index', () => post<any>('/system/maintenance/analyze')).then((r) => { if (r) setDlg(<AnalyzeResult r={r} onClose={() => setDlg(null)} />); })}>{busy === 'Rebuild index' ? <span className="spin" /> : <Icon name="db" size={20} />}Rebuild Index</button>
                <button className="tile" style={{ minHeight: 56, flexDirection: 'row' }} onClick={() => setDlg(<SystemCheckDialog onClose={() => setDlg(null)} />)}><Icon name="heart" size={20} />Check Health</button>
                <button className="tile" style={{ minHeight: 56, flexDirection: 'row' }} onClick={() => setDlg(<Diagnose onClose={() => setDlg(null)} />)}><Icon name="search" size={20} />System Diagnose</button>
              </div>
            </Panel>
          </div>
          {body}
          <div id="admin-tools">
            <Panel title="Administration Tools" icon="wrench">
              <div className="tiles" style={{ gridTemplateColumns: 'repeat(8, minmax(0, 1fr))' }}>
                {tools.map((t) => <button key={t.n} className="tile" disabled={t.ok === false} onClick={t.go}><Icon name={t.i} size={30} />{t.n}</button>)}
              </div>
            </Panel>
          </div>
        </div>
      </div>
      {dlg}
    </div>
  );
}

function ServicesPanel({ services, canControl, onManage, compact }: { services: any[]; canControl: boolean; onManage(): void; compact?: boolean }) {
  return (
    <Panel title="Service Management" icon="db" actions={<Btn small icon="gear" disabled={!services.length} onClick={onManage}>{canControl ? 'Manage' : 'Details'}</Btn>}>
      {!services.length ? <Empty icon="db">Service status needs the services.view permission.</Empty> : services.map((x) => (
        <div key={x.id} className="service-row"><Icon name="play" size={16} className={x.status === 'running' ? 'c-green' : 'c-red'} /><span className="grow">{x.name}</span>{!compact && x.startedAt ? <span className="dim small">since {fmtTime(x.startedAt)}</span> : null}<Badge status={x.status} /></div>
      ))}
    </Panel>
  );
}

function AnalyzeResult({ r, onClose }: { r: { tables: number; durationMs: number; results: { table: string; status: string }[] }; onClose(): void }) {
  return (
    <Modal title="Rebuild Index Statistics" icon="db" onClose={onClose} footer={<Btn onClick={onClose}>Close</Btn>}>
      <div className="confirm-text">Index statistics of {r.tables} BizDB tables were refreshed in {r.durationMs} ms (ANALYZE TABLE; no data is changed).</div>
      <div className="scroll mt" style={{ maxHeight: 300 }}><table className="table compact"><tbody>{r.results.map((x) => <tr key={x.table}><td className="mono small">{x.table}</td><td><Badge status={/ok|up to date/i.test(x.status) ? 'ok' : 'warning'}>{x.status}</Badge></td></tr>)}</tbody></table></div>
    </Modal>
  );
}

function Diagnose({ onClose }: { onClose(): void }) {
  const s = useSession();
  const db = useLoad(() => get<any>('/settings/database/status'), []);
  const rt = useLoad(() => get<any>('/settings/runtime?refresh=1'), []);
  const chk = useLoad(() => get<any>('/system/check'), []);
  const [test, setTest] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title="System Diagnose" icon="search" wide onClose={onClose} footer={<><Btn icon="db" busy={busy} disabled={!s.can('settings.manage')} onClick={async () => { setBusy(true); try { setTest(await post('/settings/database/test')); } catch (e: any) { setTest({ ok: false, error: e.message }); } finally { setBusy(false); } }}>Test Database Connection</Btn><Btn onClick={onClose}>Close</Btn></>}>
      <div className="grid2">
        <Panel title="Checks" icon="shield">{!chk.data ? <Loading /> : chk.data.checks.map((c: any) => <div key={c.id} className="service-row"><Icon name={c.status === 'ok' ? 'checkCircle' : 'alert'} size={16} className={c.status === 'ok' ? 'c-green' : c.status === 'warn' ? 'c-yellow' : 'c-red'} /><span className="grow">{c.name}</span><span className="dim small">{c.detail}</span></div>)}</Panel>
        <div className="col">
          <Panel title="Database" icon="db">{!db.data ? (db.error ? <ErrorBox error={db.error} /> : <Loading />) : <InfoRows rows={Object.keys(db.data).filter((k) => typeof db.data[k] !== 'object').slice(0, 8).map((k) => [label(k), String(db.data[k])] as [string, React.ReactNode])} />}
            {test ? <div className={test.ok ? 'note-box mt' : 'error-box'}>{test.ok ? 'Connection OK: MySQL ' + test.version + ', ' + test.latencyMs + ' ms' : test.error}</div> : null}</Panel>
          <Panel title="Runtime" icon="cpu">{!rt.data ? <Loading /> : (rt.data.items || []).map((x: any) => <div key={x.id} className="service-row"><Icon name={x.ok ? 'checkCircle' : 'alert'} size={16} className={x.ok ? 'c-green' : 'c-yellow'} /><span className="grow">{x.name}</span><span className="dim small">{x.version}</span></div>)}</Panel>
        </div>
      </div>
    </Modal>
  );
}

function Jobs({ onClose }: { onClose(): void }) {
  const s = useSession();
  const { run, busy } = useAction();
  const j = useLoad(() => get<any>('/triggers'), []);
  return (
    <Modal title="Job Scheduler" icon="calendar" wide onClose={onClose} footer={<><Btn icon="refresh" onClick={j.reload}>Refresh</Btn><Btn onClick={onClose}>Close</Btn></>}>
      {!j.data ? (j.error ? <ErrorBox error={j.error} /> : <Loading />) : (
        <>
          <h4>System jobs</h4>
          <table className="table compact"><thead><tr><th>Job</th><th>Schedule</th><th>Next run</th><th>Last run</th><th>Result</th><th /></tr></thead>
            <tbody>{j.data.systemJobs.map((x: any) => <tr key={x.name}><td>{x.name}</td><td className="mono small">{x.schedule}</td><td>{fmtTime(x.next)}</td><td>{x.lastRun ? fmtTime(x.lastRun) : '-'}</td><td>{x.running ? <Badge status="running" /> : x.lastError ? <Badge status="error">{x.lastError.slice(0, 40)}</Badge> : x.lastRun ? <Badge status="ok" /> : '-'}</td>
              <td><Btn small icon="play" disabled={!s.can('server.control') || x.running} busy={busy === x.name} onClick={() => run(x.name, () => post('/scheduler/jobs/' + encodeURIComponent(x.name) + '/run'), 'Job ' + x.name + ' finished').then(j.reload)}>Run Now</Btn></td></tr>)}</tbody></table>
          <h4 className="mt">Business triggers ({j.data.items.length})</h4>
          {j.data.items.length === 0 ? <div className="dim">No triggers are defined; business triggers are designed in the IDE.</div> : (
            <table className="table compact"><thead><tr><th>Name</th><th>Kind</th><th>Schedule / Event</th><th>Status</th></tr></thead>
              <tbody>{j.data.items.map((t: any) => <tr key={t.id}><td>{t.name}</td><td>{label(t.kind)}</td><td className="small">{t.scheduleExpr ? describeSchedule(t.scheduleExpr) : t.eventCode || '-'}</td><td><Badge status={t.enabled ? 'enabled' : 'disabled'} /></td></tr>)}</tbody></table>
          )}
        </>
      )}
    </Modal>
  );
}

function About({ st, env, onClose }: { st: any; env: any[]; onClose(): void }) {
  return (
    <Modal title="About Eagle IIMS IDE Administration" icon="info" onClose={onClose} footer={<Btn onClick={onClose}>Close</Btn>}>
      <InfoRows rows={([
        ['Product', 'Eagle IIMS IDE — Administration'], ['Purpose', 'Administration of Eagle Engine, BizDB, enterprises, users, roles, business applications and devices'],
        ['Eagle Engine', st ? 'v' + st.version + ' on ' + st.lan : '-'], ['Workstation', navigator.userAgent.replace(/.*(Electron\/[\d.]+).*/, '$1')]
      ] as [string, React.ReactNode][]).concat(env.map((x) => [x.name, x.version] as [string, React.ReactNode]))} />
    </Modal>
  );
}
