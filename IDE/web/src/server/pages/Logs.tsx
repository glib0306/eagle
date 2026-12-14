// Logs & Audit: system, execution, audit and error logs with filters, paging, CSV export, archive and clear.
import React, { useState } from 'react';
import { download, post, put, useData } from '../api';
import { bytes, dt, json, num, DOMAINS } from '../format';
import { Icon } from '@shared/icons';
import { Badge, Button, Field, JsonBox, MiniStat, Modal, PageHeader, Pager, Panel, Select, StatusBadge, StatusPill, Table, Tabs, useUi } from '../ui';
import { useSession } from '../session';

const TABS = [
  { id: 'system', label: 'System Logs', icon: 'logs' },
  { id: 'execution', label: 'Execution Logs', icon: 'play' },
  { id: 'audit', label: 'Audit Logs', icon: 'shield' },
  { id: 'errors', label: 'Error Logs', icon: 'alert' }
];
const RANGES = [{ value: 'hour', label: 'Last hour' }, { value: 'today', label: 'Today' }, { value: '24h', label: 'Last 24 hours' }, { value: '7d', label: 'Last 7 days' }, { value: '30d', label: 'Last 30 days' }, { value: 'all', label: 'All time' }];
const LIMIT = 100;

export function Logs() {
  const s = useSession();
  const ui = useUi();
  const [tab, setTab] = useState('system');
  const [f, setF] = useState({ range: 'today', level: 'all', module: 'all', category: 'all', outcome: 'all', q: '' });
  const [text, setText] = useState('');
  const [offset, setOffset] = useState(0);
  const [view, setView] = useState<any>(null);
  const [settings, setSettings] = useState(false);
  const [archives, setArchives] = useState(false);
  const summary = useData<any>('/logs/summary', { interval: 60000 });
  const modules = useData<any>('/logs/modules');
  const tabs = TABS.filter((t) => t.id !== 'audit' || s.can('audit.view'));
  const query = (extra?: string) => 'range=' + f.range + (tab === 'audit' ? '&category=' + f.category + '&outcome=' + f.outcome : '&level=' + f.level + '&module=' + encodeURIComponent(f.module)) + (f.q ? '&q=' + encodeURIComponent(f.q) : '') + (extra || '');
  const list = useData<any>('/logs/' + tab + '?' + query('&limit=' + LIMIT + '&offset=' + offset), { topics: tab === 'audit' ? ['audit'] : [] });
  const upd = (k: string, v: string) => { setF(Object.assign({}, f, { [k]: v })); setOffset(0); };
  const sm = summary.data || { levelsToday: {} };

  const exportCsv = () => ui.run(() => download('/logs/export?kind=' + tab + '&' + query()), 'Export downloaded');
  const clear = async () => {
    const kind = tab === 'execution' ? 'execution' : 'system';
    const ok = await ui.confirm({ title: 'Clear ' + kind + ' logs', message: kind === 'execution' ? 'Delete the log lines of all finished executions? Execution records themselves are kept.' : 'Delete every system log record from BizDB? Consider archiving first. Audit records are never deleted.', danger: true, confirmLabel: 'Clear', requireText: 'CLEAR' });
    if (!ok) return;
    const r = await ui.run(() => post('/logs/clear', { kind, confirm: 'CLEAR' }));
    ui.toast('green', num(r.deleted) + ' record(s) deleted'); list.reload(); summary.reload();
  };
  const archive = async () => {
    const ok = await ui.confirm({ title: 'Archive system logs', message: 'Move system log records older than 7 days into a compressed archive file in the logs folder, then remove them from BizDB?', confirmLabel: 'Archive' });
    if (!ok) return;
    const r = await ui.run(() => post('/logs/archive', { olderThanDays: 7 }));
    ui.toast('green', r.archived ? num(r.archived) + ' record(s) archived' : 'Nothing older than 7 days', r.file || undefined); list.reload();
  };

  const levelCol = { key: 'level', label: 'Level', width: 90, render: (x: any) => <StatusBadge status={x.level} /> };
  const timeCol = { key: 'ts', label: 'Time', width: 180, render: (x: any) => <span className="nowrap">{dt(x.ts)}</span> };
  const cols: any[] = tab === 'audit' ? [
    timeCol,
    { key: 'username', label: 'User', render: (x: any) => x.username || '—' },
    { key: 'ip', label: 'IP', render: (x: any) => <span className="mono small">{x.ip || '—'}</span> },
    { key: 'action', label: 'Action', render: (x: any) => <span className="mono">{x.action}</span> },
    { key: 'category', label: 'Category', render: (x: any) => <Badge tone={x.category === 'violation' ? 'red' : x.category === 'change' ? 'purple' : x.category === 'login' ? 'cyan' : 'blue'}>{x.category}</Badge> },
    { key: 'resource', label: 'Resource', render: (x: any) => x.resourceType ? x.resourceType + (x.resourceId ? ' ' + x.resourceId : '') : '—' },
    { key: 'outcome', label: 'Outcome', render: (x: any) => <StatusBadge status={x.outcome} /> }
  ] : tab === 'execution' ? [
    timeCol, levelCol,
    { key: 'module', label: 'Domain', render: (x: any) => String(x.module || '').toUpperCase() },
    { key: 'executionId', label: 'Execution', render: (x: any) => '#' + x.executionId + ' ' + (x.target || '') },
    { key: 'step', label: 'Step', render: (x: any) => x.step || '—' },
    { key: 'message', label: 'Message', render: (x: any) => <span className="log-msg">{x.message}</span> }
  ] : [
    timeCol, levelCol,
    { key: 'module', label: 'Module' },
    { key: 'message', label: 'Message', render: (x: any) => <span className="log-msg">{x.message}</span> }
  ];

  return (
    <div>
      <PageHeader icon="logs" title="Logs & Audit" subtitle="System, execution, audit and error records stored in BizDB"
        status={summary.data ? <StatusPill tone={sm.violations ? 'red' : 'green'}>{sm.violations ? sm.violations + ' Violations Today' : 'No Violations Today'}</StatusPill> : null} />
      <Tabs tabs={tabs} active={tab} onChange={(t) => { setTab(t); setOffset(0); }} />
      <div className="grid g-8-4">
        <Panel title={tabs.find((t) => t.id === tab)!.label} icon="list" actions={<>
          <Button icon="download" onClick={exportCsv}>Export CSV</Button>
          {tab !== 'audit' && <Button icon="broom" kind="danger" disabled={!s.can('logs.manage')} onClick={clear}>Clear</Button>}
        </>}>
          <div className="filters">
            <Field label="Time range"><Select value={f.range} onChange={(v) => upd('range', v)} options={RANGES} /></Field>
            {tab === 'audit' ? <>
              <Field label="Category"><Select value={f.category} onChange={(v) => upd('category', v)} options={[{ value: 'all', label: 'All' }, 'login', 'operation', 'change', 'violation']} /></Field>
              <Field label="Outcome"><Select value={f.outcome} onChange={(v) => upd('outcome', v)} options={[{ value: 'all', label: 'All' }, 'success', 'failure', 'denied']} /></Field>
            </> : <>
              <Field label="Level"><Select value={tab === 'errors' ? 'error' : f.level} disabled={tab === 'errors'} onChange={(v) => upd('level', v)} options={[{ value: 'all', label: 'All levels' }].concat(['trace', 'debug', 'info', 'warn', 'error', 'fatal'].map((x) => ({ value: x, label: x })))} /></Field>
              <Field label={tab === 'execution' ? 'Domain' : 'Module'}><Select value={f.module} onChange={(v) => upd('module', v)} options={[{ value: 'all', label: 'All' }].concat((tab === 'execution' ? DOMAINS : ((modules.data && modules.data.items) || [])).map((x: string) => ({ value: x, label: x })))} /></Field>
            </>}
            <Field label="Search"><div className="search-row"><input placeholder="Search messages" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') upd('q', text); }} /><Button icon="search" onClick={() => upd('q', text)}>Search</Button></div></Field>
          </div>
          <Table compact rows={list.data ? list.data.items : null} columns={cols} onRowClick={setView} empty="No records match the filter" maxHeight={560} />
          {list.data && <Pager total={list.data.total} limit={LIMIT} offset={offset} onChange={setOffset} />}
        </Panel>
        <div>
          <Panel title="Audit Summary (today)" icon="shield" className="mb">
            <div className="grid g2">
              <MiniStat icon="user" value={num(sm.logins)} label="Logins" tone="blue" />
              <MiniStat icon="zap" value={num(sm.operations)} label="Operations" tone="green" />
              <MiniStat icon="edit" value={num(sm.changes)} label="Changes" tone="purple" />
              <MiniStat icon="alert" value={num(sm.violations)} label="Violations" tone="red" />
            </div>
          </Panel>
          <Panel title="Log Levels (today)" icon="chart" className="mb">
            {['fatal', 'error', 'warn', 'info', 'debug'].map((l) => <div key={l} className="svc-row" style={{ fontSize: 16 }}><StatusBadge status={l} /><span /><strong>{num(sm.levelsToday[l] || 0)}</strong></div>)}
          </Panel>
          <Panel title="Log Management" icon="archive">
            <div className="kv mb"><div>Log level</div><div>{sm.logLevel}</div><div>Retention</div><div>{sm.retentionDays} days</div></div>
            <div className="row">
              <Button icon="archive" disabled={!s.can('logs.manage')} onClick={archive}>Archive</Button>
              <Button icon="folderOpen" kind="ghost" onClick={() => setArchives(true)}>Archives</Button>
              <Button icon="gear" kind="ghost" onClick={() => setSettings(true)}>Settings</Button>
            </div>
          </Panel>
        </div>
      </div>
      {view && (
        <Modal title="Log record" icon="file" onClose={() => setView(null)} width={760}>
          <div className="kv mb">{Object.keys(view).filter((k) => k !== 'details' && k !== 'message').map((k) => <React.Fragment key={k}><div>{k}</div><div>{k === 'ts' ? dt(view[k]) : String(view[k] === null ? '—' : view[k])}</div></React.Fragment>)}</div>
          {view.message && <div className="logbox mb"><div>{view.message}</div></div>}
          {view.details && <JsonBox readOnly rows={10} value={typeof view.details === 'string' ? (() => { try { return json(JSON.parse(view.details)); } catch (e) { return view.details; } })() : json(view.details)} />}
        </Modal>
      )}
      {settings && <LogSettings onClose={() => { setSettings(false); summary.reload(); }} />}
      {archives && <Archives onClose={() => setArchives(false)} />}
    </div>
  );
}

function LogSettings({ onClose }: { onClose: () => void }) {
  const ui = useUi();
  const s = useSession();
  const d = useData<any>('/logs/settings');
  const [f, setF] = useState<any>(null);
  const v = f || (d.data ? { logLevel: d.data.logLevel, retentionDays: d.data.retentionDays } : null);
  const save = async () => { try { await ui.run(() => put('/logs/settings', v), 'Log settings saved'); onClose(); } catch (e) { /* shown */ } };
  const ro = !s.can('settings.manage');
  return (
    <Modal title="Log Settings" icon="gear" onClose={onClose} width={520}
      footer={<><Button kind="ghost" onClick={onClose}>Cancel</Button><Button kind="primary" disabled={ro || !v} onClick={save}>Save</Button></>}>
      {!v ? <div className="empty">Loading…</div> : <>
        <Field label="Log level" hint="Records below this level are not written."><Select value={v.logLevel} disabled={ro} onChange={(x) => setF(Object.assign({}, v, { logLevel: x }))} options={(d.data && d.data.levels) || []} /></Field>
        <Field label="Retention (days)" hint="System logs older than this are removed by the DataRetention job."><input type="number" disabled={ro} value={v.retentionDays} onChange={(e) => setF(Object.assign({}, v, { retentionDays: e.target.value }))} /></Field>
      </>}
    </Modal>
  );
}

function Archives({ onClose }: { onClose: () => void }) {
  const a = useData<any>('/logs/archives');
  return (
    <Modal title="Log Archives" icon="archive" onClose={onClose} width={720}>
      <p className="muted small">Archives are gzip-compressed JSON-lines files in the Eagle Engine logs/archive folder.</p>
      <Table compact rows={a.data ? a.data.items : null} rowKey={(x: any) => x.file} empty="No archives yet"
        columns={[{ key: 'file', label: 'File', render: (x: any) => <span className="mono small"><Icon name="archive" size={14} /> {x.file}</span> }, { key: 'size', label: 'Size', render: (x: any) => bytes(x.size) }, { key: 'createdAt', label: 'Created', render: (x: any) => dt(x.createdAt) }]} />
    </Modal>
  );
}
