// Audit History: the append-only audit trail of Eagle Engine (logins, operations, configuration changes,
// denied requests) with filters, paging, statistics, CSV export and the log retention settings.
import React, { useState } from 'react';
import { bridge, get, put, qs, AuditRow } from '../api';
import { Icon } from '@shared/icons';
import { useSession, useTopic } from '../store';
import { Badge, Btn, Empty, ErrorBox, fmtTime, FormDialog, InfoRows, Kpis, label, Legend, Loading, Modal, NoAccess, PageHead, Pager, Panel, Select, StackedBars, today, toCsv, saveText, useAction, useLoad } from '@shared/ui';

interface Stats {
  days: number; totals: { all: number; login: number; operation: number; change: number; violation: number; failed: number };
  period: { all: number; violations: number; changes: number };
  perDay: { day: string; category: string; count: number }[];
  topUsers: { username: string; count: number }[]; topResources: { type: string; count: number }[];
  filters: { users: string[]; resourceTypes: string[] }; retention: { audit: string; systemLogDays: number };
}
interface Filter { range: string; from: string; to: string; user: string; category: string; resourceType: string; outcome: string; q: string }

const CATS = [
  { id: 'operation', name: 'Operation', color: '#1e8bff', icon: 'user' },
  { id: 'change', name: 'Configuration', color: '#22c55e', icon: 'gear' },
  { id: 'violation', name: 'Security', color: '#8b5cf6', icon: 'shield' },
  { id: 'login', name: 'Login', color: '#facc15', icon: 'key' }
];
const RANGES = [{ value: 'all', label: 'All time' }, { value: 'today', label: 'Today' }, { value: '24h', label: 'Last 24 hours' }, { value: '7d', label: 'Last 7 days' }, { value: '30d', label: 'Last 30 days' }, { value: 'custom', label: 'Custom range' }];
const EMPTY: Filter = { range: '7d', from: '', to: '', user: 'all', category: 'all', resourceType: 'all', outcome: 'all', q: '' };

function catBadge(c: string) {
  const x = CATS.find((k) => k.id === c);
  return <span className="badge" style={{ background: x ? x.color + '33' : undefined, borderColor: x ? x.color : undefined, color: '#eaf3ff' }}>{x ? <Icon name={x.icon} size={12} /> : null}{x ? x.name : label(c)}</span>;
}

export default function Audit() {
  const s = useSession();
  const { run, busy } = useAction();
  const [draft, setDraft] = useState<Filter>(EMPTY);
  const [f, setF] = useState<Filter>(EMPTY);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [dlg, setDlg] = useState<React.ReactNode>(null);
  const [live, setLive] = useState(0);
  const query = (x: Filter) => {
    const o: Record<string, any> = { range: x.range === 'all' ? '' : x.range, user: x.user, category: x.category, resourceType: x.resourceType, outcome: x.outcome, q: x.q.trim() };
    if (x.range === 'custom') { o.from = x.from ? x.from + 'T00:00:00' : ''; o.to = x.to ? x.to + 'T23:59:59.999' : ''; }
    return o;
  };
  const stats = useLoad(() => get<Stats>('/audit/stats?days=7'), [live]);
  const logs = useLoad(() => get<{ items: AuditRow[]; total: number }>('/logs/audit' + qs(Object.assign(query(f), { limit: size, offset: (page - 1) * size }))), [f, page, size, live]);
  useTopic('audit', () => { if (page === 1) setLive((n) => n + 1); }, [page]);
  if (!s.can('audit.view')) return <div className="page"><NoAccess perm="audit.view" /></div>;

  const st = stats.data;
  const set = (k: keyof Filter, v: string) => setDraft(Object.assign({}, draft, { [k]: v }));
  const apply = (x: Filter) => { setF(x); setPage(1); };
  const pages = logs.data ? Math.max(1, Math.ceil(logs.data.total / size)) : 1;
  const days: string[] = [];
  for (let i = 6; i >= 0; i--) { const d = new Date(Date.now() - i * 86400e3); days.push(d.toISOString().slice(0, 10)); }
  const count = (day: string, c: string) => (st ? st.perDay.filter((x) => x.day === day && x.category === c).reduce((a, x) => a + x.count, 0) : 0);

  const exportCsv = () => run('Export', async () => {
    const r = await bridge.api('GET', '/api/logs/export' + qs(Object.assign(query(f), { kind: 'audit' })));
    if (r.status !== 200) throw new Error((r.body && r.body.error) || 'HTTP ' + r.status);
    return saveText('eagle-audit-' + today() + '.csv', r.text || '', 'csv');
  }).then((r) => { if (r && r.saved) s.toast('Audit log exported to ' + r.path, 'success'); });
  const report = () => st && run('Report', () => {
    const rows: Record<string, any>[] = days.map((d) => Object.assign({ day: d }, ...CATS.map((c) => ({ [c.id]: count(d, c.id) }))));
    const lines = [
      'Eagle IIMS audit report,' + new Date().toISOString(),
      '', 'Totals', 'all,login,operation,change,violation,failed',
      [st.totals.all, st.totals.login, st.totals.operation, st.totals.change, st.totals.violation, st.totals.failed].join(','),
      '', 'Last 7 days per category', toCsv(rows, ['day'].concat(CATS.map((c) => c.id))).replace(/^﻿/, ''),
      '', 'Most active users (7 days)', toCsv(st.topUsers, ['username', 'count']).replace(/^﻿/, ''),
      '', 'Most changed resources (7 days)', toCsv(st.topResources, ['type', 'count']).replace(/^﻿/, '')
    ];
    return saveText('eagle-audit-report-' + today() + '.csv', '﻿' + lines.join('\r\n'), 'csv');
  }).then((r) => { if (r && r.saved) s.toast('Report saved to ' + r.path, 'success'); });
  const settings = () => setDlg(<LogSettings onClose={() => setDlg(null)} onSaved={stats.reload} />);
  const detail = (x: AuditRow) => setDlg(
    <Modal title={'Audit Record #' + x.id} icon="logs" onClose={() => setDlg(null)} footer={<Btn onClick={() => setDlg(null)}>Close</Btn>} wide>
      <InfoRows rows={[['Time', fmtTime(x.ts)], ['User', x.username || 'system'], ['Client address', x.ip || '-'], ['Event type', catBadge(x.category)], ['Action', <span className="mono">{x.action}</span>], ['Object', (x.resourceType || '-') + (x.resourceId ? ' / ' + x.resourceId : '')], ['Result', <Badge status={x.outcome} />]]} />
      <div className="code-box mt">{x.details ? JSON.stringify(typeof x.details === 'string' ? safeJson(x.details) : x.details, null, 2) : 'No details'}</div>
    </Modal>);

  return (
    <div className="page">
      <PageHead icon="logs" title="Audit History" subtitle="System Operation, Security, and Configuration Change Audit Logs">
        <Btn icon="download" busy={busy === 'Export'} disabled={!s.can('logs.view')} title={s.can('logs.view') ? 'Export the filtered records as CSV' : 'Needs logs.view'} onClick={exportCsv}>Export</Btn>
        <Btn icon="chart" busy={busy === 'Report'} disabled={!st} onClick={report}>Report</Btn>
        <Btn icon="db" onClick={() => setDlg(<Retention st={st} onClose={() => setDlg(null)} onSettings={settings} />)}>Retention</Btn>
        <Btn icon="gear" onClick={settings}>Settings</Btn>
      </PageHead>
      <Kpis items={[
        { icon: 'list', label: 'Total Logs', value: st ? st.totals.all.toLocaleString() : '-', color: 'blue', onClick: () => { setDraft(Object.assign({}, EMPTY, { range: 'all' })); apply(Object.assign({}, EMPTY, { range: 'all' })); } },
        { icon: 'user', label: 'User Actions', value: st ? st.totals.operation.toLocaleString() : '-', color: 'green', onClick: () => { const x = Object.assign({}, EMPTY, { range: 'all', category: 'operation' }); setDraft(x); apply(x); } },
        { icon: 'shield', label: 'Security Events', value: st ? st.totals.violation.toLocaleString() : '-', color: 'purple', sub: st ? st.totals.failed + ' failed / denied' : undefined, onClick: () => { const x = Object.assign({}, EMPTY, { range: 'all', category: 'violation' }); setDraft(x); apply(x); } },
        { icon: 'gear', label: 'Configuration Changes', value: st ? st.totals.change.toLocaleString() : '-', color: 'yellow', onClick: () => { const x = Object.assign({}, EMPTY, { range: 'all', category: 'change' }); setDraft(x); apply(x); } },
        { icon: 'desktop', label: 'Logins', value: st ? st.totals.login.toLocaleString() : '-', color: 'cyan', onClick: () => { const x = Object.assign({}, EMPTY, { range: 'all', category: 'login' }); setDraft(x); apply(x); } }
      ]} />
      {stats.error ? <ErrorBox error={stats.error} /> : null}
      <div className="split" style={{ gridTemplateColumns: '270px minmax(0, 1fr)' }}>
        <Panel title="Audit Filter" icon="filter">
          <form className="cfg-fields" onSubmit={(e) => { e.preventDefault(); apply(draft); }} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <label className="field"><span>Time Range</span><Select value={draft.range} onValue={(v) => set('range', v)} options={RANGES} /></label>
            {draft.range === 'custom' ? <div className="row gap"><input type="date" value={draft.from} onChange={(e) => set('from', e.target.value)} /><input type="date" value={draft.to} onChange={(e) => set('to', e.target.value)} /></div> : null}
            <label className="field"><span>User</span><Select value={draft.user} onValue={(v) => set('user', v)} options={[{ value: 'all', label: 'All Users' }].concat((st ? st.filters.users : []).map((u) => ({ value: u, label: u })))} /></label>
            <label className="field"><span>Event Type</span><Select value={draft.category} onValue={(v) => set('category', v)} options={[{ value: 'all', label: 'All Types' }].concat(CATS.map((c) => ({ value: c.id, label: c.name })))} /></label>
            <label className="field"><span>Module / Object</span><Select value={draft.resourceType} onValue={(v) => set('resourceType', v)} options={[{ value: 'all', label: 'All Modules' }].concat((st ? st.filters.resourceTypes : []).map((t) => ({ value: t, label: label(t) })))} /></label>
            <label className="field"><span>Result</span><Select value={draft.outcome} onValue={(v) => set('outcome', v)} options={[{ value: 'all', label: 'All Results' }, { value: 'success', label: 'Success' }, { value: 'failure', label: 'Failure' }, { value: 'denied', label: 'Denied' }]} /></label>
            <div className="row gap"><Btn kind="primary" icon="search" type="submit" className="grow">Search</Btn><Btn icon="refresh" onClick={() => { setDraft(EMPTY); apply(EMPTY); }}>Reset</Btn></div>
          </form>
        </Panel>
        <Panel title={'Audit Logs (' + (logs.data ? logs.data.total.toLocaleString() : '…') + ' records)'} icon="logs" actions={
          <div className="search" style={{ width: 330 }}><Icon name="search" size={15} /><input placeholder="Search by keyword (user, action, object…)" value={draft.q} onChange={(e) => set('q', e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') apply(draft); }} /></div>}>
          {logs.error ? <ErrorBox error={logs.error} /> : !logs.data ? <Loading /> : logs.data.items.length === 0 ? <Empty icon="logs">No audit records match the filter.</Empty> : (
            <table className="table compact">
              <thead><tr><th>Time</th><th>User</th><th>Event Type</th><th>Module</th><th>Action</th><th>Object</th><th>Result</th></tr></thead>
              <tbody>{logs.data.items.map((x) => (
                <tr key={x.id} className="clickable" onClick={() => detail(x)} style={{ cursor: 'pointer' }}>
                  <td>{fmtTime(x.ts)}</td><td>{x.username || 'system'}</td><td>{catBadge(x.category)}</td><td>{x.resourceType ? label(x.resourceType) : '-'}</td>
                  <td className="mono small">{x.action}</td><td className="ellipsis" style={{ maxWidth: 200 }}>{x.resourceId || x.ip || '-'}</td><td><Badge status={x.outcome} /></td>
                </tr>
              ))}</tbody>
            </table>
          )}
          <div className="row gap mt">
            <div className="grow"><Pager page={page} pages={pages} onPage={setPage} /></div>
            <span className="dim">Show:</span><Select value={size} onValue={(v) => { setSize(Number(v)); setPage(1); }} options={[{ value: 20, label: '20' }, { value: 50, label: '50' }, { value: 100, label: '100' }]} />
            <span className="dim">Total: {logs.data ? logs.data.total.toLocaleString() : '-'}</span>
          </div>
        </Panel>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.4fr) minmax(0, 1fr)', gap: 14 }}>
        <Panel title="Event Statistics (Last 7 Days)" icon="chart">
          {!st ? <Loading /> : (
            <div className="row gap-l"><div className="grow"><StackedBars height={170} labels={days.map((d) => d.slice(5))} series={CATS.map((c) => ({ name: c.name, color: c.color, values: days.map((d) => count(d, c.id)) }))} /></div>
              <Legend items={CATS.map((c) => ({ name: c.name, color: c.color }))} /></div>
          )}
        </Panel>
        <Panel title="Audit Summary" icon="shield">
          {!st ? <Loading /> : <InfoRows rows={[
            ['Most Active User', st.topUsers[0] ? st.topUsers[0].username + ' (' + st.topUsers[0].count + ' logs)' : '-'],
            ['Most Changed Module', st.topResources[0] ? label(st.topResources[0].type) + ' (' + st.topResources[0].count + ' logs)' : '-'],
            ['Security Events (7 Days)', st.period.violations],
            ['Configuration Changes (7 Days)', st.period.changes],
            ['Log Retention', 'Audit: permanent · System logs: ' + st.retention.systemLogDays + ' days']
          ]} />}
        </Panel>
      </div>
      {dlg}
    </div>
  );
}

function safeJson(t: string): any { try { return JSON.parse(t); } catch (e) { return t; } }

function Retention({ st, onClose, onSettings }: { st: Stats | null; onClose(): void; onSettings(): void }) {
  const archives = useLoad(() => get<{ items: { file: string; size: number; createdAt: string }[] }>('/logs/archives').then((r) => r.items).catch(() => []), []);
  return (
    <Modal title="Log Retention" icon="db" onClose={onClose} footer={<><Btn onClick={onClose}>Close</Btn><Btn kind="primary" icon="gear" onClick={() => { onClose(); onSettings(); }}>Change Retention</Btn></>}>
      <InfoRows rows={[
        ['Audit trail', st ? st.retention.audit : 'Kept permanently'],
        ['System logs', st ? 'Kept ' + st.retention.systemLogDays + ' days, then removed by Eagle Engine' : '-'],
        ['Archives', archives.data ? archives.data.length + ' archive file(s) in the logs folder' : '…']
      ]} />
      <div className="note-box mt"><Icon name="lock" size={16} /> Audit records cannot be edited or deleted through Eagle Engine; a BizDB restore keeps them.</div>
    </Modal>
  );
}

function LogSettings({ onClose, onSaved }: { onClose(): void; onSaved(): void }) {
  const s = useSession();
  const cur = useLoad(() => get<{ logLevel: string; retentionDays: number; levels: string[] }>('/logs/settings'), []);
  if (!cur.data) return <Modal title="Log Settings" icon="gear" onClose={onClose}>{cur.error ? <ErrorBox error={cur.error} /> : <Loading />}</Modal>;
  return (
    <FormDialog title="Log Settings" icon="gear" onClose={onClose} initial={cur.data}
      intro={!s.can('settings.manage') ? <div className="note-box"><Icon name="lock" size={16} /> Saving needs the settings.manage permission.</div> : null}
      fields={[
        { key: 'logLevel', label: 'System log level', type: 'select', options: cur.data.levels, disabled: !s.can('settings.manage') },
        { key: 'retentionDays', label: 'System log retention (days)', type: 'number', min: 1, max: 3650, disabled: !s.can('settings.manage'), hint: 'The audit trail itself is always kept' }
      ]}
      onSubmit={async (v) => { await put('/logs/settings', { logLevel: v.logLevel, retentionDays: Number(v.retentionDays) }); s.toast('Log settings saved', 'success'); onSaved(); }} />
  );
}
