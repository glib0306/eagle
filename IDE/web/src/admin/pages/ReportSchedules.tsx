// Scheduled reports: a report runs by itself on a schedule as its owner (that user's row access); the Excel or CSV
// file is saved in Documents and the recipients get an inbox message. Run Now makes the file at once.
import React, { useState } from 'react';
import { del, get, post, put } from '../api';
import { Icon } from '@shared/icons';
import { useSession } from '../store';
import { Badge, Btn, ConfirmDialog, Empty, ErrorBox, fmtTime, FieldDef, FormDialog, NoAccess, PageHead, Panel, useAction, useLoad } from '@shared/ui';
import ScheduleBuilder, { describeSchedule } from '../../lib/ScheduleBuilder';

interface ReportParam { name: string; label: string; type: string; default: string }
interface ReportRef { id: number; code: string; name: string; project: string | null; title: string; params: ReportParam[]; table: string | null }
interface Schedule {
  id: number; name: string; reportId: number; report: string; reportName: string; project: string | null; schedule: string; format: 'xlsx' | 'csv'; params: Record<string, string>;
  folderId: number | null; recipients: string[]; runAs: string; enabled: boolean; nextRun: string | null; lastRun: string | null; lastStatus: string | null; lastError: string | null;
  lastDocumentId: number | null; lastRows: number | null; runs: number
}

export default function ReportSchedules() {
  const s = useSession();
  const { run, busy } = useAction();
  const [dlg, setDlg] = useState<React.ReactNode>(null);
  const list = useLoad(() => get<{ items: Schedule[] }>('/report-schedules').then((r) => r.items), []);
  const reports = useLoad(() => get<{ items: ReportRef[] }>('/report-schedules/reports').then((r) => r.items), []);
  const folders = useLoad(() => (s.can('documents.view') ? get<{ items: { id: number; name: string; parentId: number | null }[] }>('/doc-folders').then((r) => r.items) : Promise.resolve([])), []);
  const users = useLoad(() => (s.can('users.view') ? get<{ items: { username: string; active: boolean }[] }>('/users').then((r) => r.items.filter((u) => u.active).map((u) => u.username)) : Promise.resolve([] as string[])), []);
  const roles = useLoad(() => (s.can('users.view') ? get<{ items: { code: string; name: string }[] }>('/roles').then((r) => r.items) : Promise.resolve([] as { code: string; name: string }[])), []);
  if (!s.can('reports.manage')) return <div className="page"><NoAccess perm="reports.manage" /></div>;

  const recipientOptions = (users.data || []).map((u) => ({ value: 'user:' + u, label: u })).concat((roles.data || []).map((r) => ({ value: 'role:' + r.code, label: r.name + ' (role)' })));
  const folderOptions = [{ value: '', label: 'Reports (made when needed)' }].concat((folders.data || []).map((f) => ({ value: String(f.id), label: f.name })));

  const edit = (sch: Schedule | null, rep: ReportRef) => {
    const params = rep.params || [];
    const initial: Record<string, any> = sch
      ? { name: sch.name, schedule: sch.schedule, format: sch.format, folderId: sch.folderId ? String(sch.folderId) : '', recipients: sch.recipients, enabled: sch.enabled }
      : { name: rep.title, schedule: '0 6 * * *', format: 'xlsx', folderId: '', recipients: [], enabled: true };
    const fields: FieldDef[] = [
      { key: 'name', label: 'Name', required: true },
      { key: 'format', label: 'File', type: 'select', options: [{ value: 'xlsx', label: 'Excel workbook (.xlsx)' }, { value: 'csv', label: 'CSV (.csv)' }] },
      { key: 'schedule', label: 'Run', wide: true, render: (x, set) => <ScheduleBuilder value={x || ''} onValue={set} allowSeconds={false} /> },
      { key: 'folderId', label: 'Save in folder', type: 'select', options: folderOptions },
      { key: 'recipients', label: 'Tell', type: 'multi', options: recipientOptions, hint: 'Users and roles that get an inbox message with the file' },
      { key: 'enabled', label: 'Enabled', type: 'checkbox' }
    ];
    params.forEach((p) => fields.push({ key: 'p_' + p.name, label: (p.label || p.name) + ' (parameter)', type: p.type === 'number' ? 'number' : p.type === 'date' ? 'date' : 'text', hint: 'Text may use {{date}}' }));
    params.forEach((p) => { initial['p_' + p.name] = sch && sch.params[p.name] !== undefined ? sch.params[p.name] : p.default || ''; });
    setDlg(
      <FormDialog title={(sch ? 'Edit Report Schedule' : 'New Report Schedule') + ': ' + rep.title} icon="calendar" wide onClose={() => setDlg(null)} initial={initial} submitLabel={sch ? 'Save' : 'Create'}
        intro={<div className="note-box" style={{ marginBottom: 12 }}><Icon name="info" size={14} /> The report runs as you, with your row access. Each run saves a new file in Documents and tells the recipients.</div>}
        fields={fields}
        onSubmit={async (v) => {
          const body = { name: String(v.name || '').trim(), reportId: rep.id, schedule: String(v.schedule || '').trim(), format: v.format, folderId: v.folderId ? Number(v.folderId) : null,
            recipients: v.recipients || [], enabled: !!v.enabled, params: params.reduce((o: Record<string, string>, p) => { o[p.name] = String(v['p_' + p.name] === undefined || v['p_' + p.name] === null ? '' : v['p_' + p.name]); return o; }, {}) };
          if (sch) await put('/report-schedules/' + sch.id, body); else await post('/report-schedules', body);
          s.toast('Report schedule ' + body.name + ' saved', 'success'); list.reload();
        }} />);
  };
  const create = () => {
    const rs = reports.data || [];
    if (!rs.length) { s.toast('There is no report with a data source yet: design one in a project first', 'error'); return; }
    setDlg(
      <FormDialog title="New Report Schedule" icon="calendar" onClose={() => setDlg(null)} initial={{ report: String(rs[0].id) }} submitLabel="Next"
        fields={[{ key: 'report', label: 'Report', type: 'select', options: rs.map((r) => ({ value: String(r.id), label: r.title + ' (' + (r.project ? r.project + ' / ' : '') + r.code + ')' })) }]}
        onSubmit={async (v) => { const rep = rs.find((r) => String(r.id) === String(v.report)); if (rep) setTimeout(() => edit(null, rep), 0); }} />);
  };
  const editOf = (sch: Schedule) => {
    const rep = (reports.data || []).find((r) => r.id === sch.reportId) || { id: sch.reportId, code: sch.report, name: sch.reportName, project: sch.project, title: sch.reportName, params: [], table: null };
    edit(sch, rep);
  };
  const runNow = (sch: Schedule) => run('Run ' + sch.id, () => post<{ status: string; name?: string; rows?: number; error?: string }>('/report-schedules/' + sch.id + '/run')).then((r) => {
    if (!r) return;
    if (r.status === 'completed') s.toast(r.name + ' saved in Documents (' + r.rows + ' row(s))', 'success'); else s.toast(sch.name + ': ' + (r.error || 'failed'), 'error');
    list.reload();
  });
  const toggle = (sch: Schedule) => run('Toggle ' + sch.id, () => put('/report-schedules/' + sch.id, { enabled: !sch.enabled }), sch.enabled ? 'Schedule turned off' : 'Schedule turned on').then(() => list.reload());
  const remove = (sch: Schedule) => setDlg(
    <ConfirmDialog title="Delete Report Schedule" danger confirmLabel="Delete" onClose={() => setDlg(null)} message={<>The schedule <b>{sch.name}</b> is deleted. Files it made stay in Documents.</>}
      onConfirm={async () => { await del('/report-schedules/' + sch.id); s.toast('Report schedule deleted', 'success'); list.reload(); }} />);

  const items = list.data || [];
  return (
    <div className="page">
      <PageHead icon="calendar" title="Report Schedules" subtitle="Reports that run by themselves and save their Excel or CSV file in Documents">
        <Btn kind="primary" icon="plus" onClick={create} disabled={!reports.data}>New Schedule</Btn>
        <Btn icon="refresh" onClick={() => list.reload()}>Refresh</Btn>
      </PageHead>
      <Panel title="Schedules" icon="calendar">
        {list.error ? <ErrorBox error={list.error} /> : !list.data ? null : items.length === 0 ? <Empty icon="calendar">No report schedules yet. Use New Schedule to run a report every day, week or month.</Empty> : (
          <table className="table compact">
            <thead><tr><th>Name</th><th>Report</th><th>Runs</th><th>File</th><th>Next run</th><th>Last run</th><th>Owner</th><th /></tr></thead>
            <tbody>{items.map((x) => (
              <tr key={x.id} className={x.enabled ? '' : 'dim'}>
                <td><b>{x.name}</b>{x.recipients.length ? <div className="dim small">{x.recipients.join(', ')}</div> : null}</td>
                <td>{x.reportName}<div className="dim small mono">{(x.project ? x.project + ' / ' : '') + x.report}</div></td>
                <td title={x.schedule}>{describeSchedule(x.schedule)}</td>
                <td>{x.format === 'xlsx' ? 'Excel' : 'CSV'}</td>
                <td>{x.enabled ? (x.nextRun ? fmtTime(x.nextRun) : '-') : <span className="dim">Off</span>}</td>
                <td>{x.lastRun ? <>{fmtTime(x.lastRun)} <Badge status={x.lastStatus === 'completed' ? 'success' : 'failed'} />{x.lastStatus === 'completed' && x.lastRows !== null ? <span className="dim small"> {x.lastRows} row(s)</span> : null}{x.lastError ? <div className="c-red small" title={x.lastError}>{x.lastError.slice(0, 80)}</div> : null}</> : <span className="dim">Never</span>}</td>
                <td>{x.runAs}</td>
                <td className="row gap">
                  <Btn small icon="play" title="Run now" busy={busy === 'Run ' + x.id} onClick={() => runNow(x)} />
                  <Btn small icon={x.enabled ? 'pause' : 'play'} title={x.enabled ? 'Turn off' : 'Turn on'} busy={busy === 'Toggle ' + x.id} onClick={() => toggle(x)} />
                  <Btn small icon="edit" title="Edit" onClick={() => editOf(x)} />
                  <Btn small icon="trash" kind="danger" title="Delete" onClick={() => remove(x)} />
                </td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </Panel>
      {dlg}
    </div>
  );
}
