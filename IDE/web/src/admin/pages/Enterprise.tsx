// Enterprise Management (mockup 44): register enterprises, their profile, license, enabled domains and history.
import React, { useEffect, useState } from 'react';
import { del, Enterprise, get, post, put } from '../api';
import { Icon } from '@shared/icons';
import { useSession } from '../store';
import { Badge, Btn, ConfirmDialog, Empty, ErrorBox, FieldDef, fmtDate, fmtTime, FormDialog, InfoRows, label, ListPanel, Loading, PageHead, Panel, Tabs, today, Toggle, useAction, useLoad } from '@shared/ui';
import { actionLabel, consumeArg } from './Dashboard';
import { COUNTRIES } from '@isoformats';

export const ENTERPRISE_TYPES = ['general', 'manufacturing', 'agriculture', 'food', 'logistics', 'energy', 'services'];

export const enterpriseFields = (creating: boolean): FieldDef[] => [
  { key: 'code', label: 'Enterprise code', required: true, disabled: !creating, hint: 'Letters, digits, _ . - (e.g. EA001)' },
  { key: 'name', label: 'Enterprise name', required: true },
  { key: 'shortName', label: 'Short name' },
  { key: 'type', label: 'Enterprise type', type: 'select', options: ENTERPRISE_TYPES },
  { key: 'industry', label: 'Industry' },
  { key: 'registeredOn', label: 'Registration date', type: 'date' },
  { key: 'contactPerson', label: 'Contact person' },
  { key: 'phone', label: 'Phone' },
  { key: 'email', label: 'Email' },
  { key: 'address', label: 'Address' },
  { key: 'country', label: 'Country (ISO 3166-1)', type: 'select', options: [{ value: '', label: '(none)' }].concat(COUNTRIES.map((c) => ({ value: c.code, label: c.code + ' · ' + c.name }))) },
  { key: 'licenseNo', label: 'License no.' },
  { key: 'userCapacity', label: 'User capacity', type: 'number', min: 0 },
  { key: 'licenseFrom', label: 'License valid from', type: 'date' },
  { key: 'licenseTo', label: 'License valid to', type: 'date' },
  { key: 'erp', label: 'ERP enabled', type: 'checkbox' },
  { key: 'mes', label: 'MES enabled', type: 'checkbox' },
  { key: 'cps', label: 'CPS enabled', type: 'checkbox' },
  { key: 'description', label: 'Description', type: 'textarea' }
];

export function enterpriseBody(e: Partial<Enterprise>): any {
  return { code: e.code, name: e.name, shortName: e.shortName, type: e.type, industry: e.industry, contactPerson: e.contactPerson, phone: e.phone, email: e.email, address: e.address, country: e.country || '',
    description: e.description, registeredOn: e.registeredOn, licenseNo: e.licenseNo, licenseFrom: e.licenseFrom, licenseTo: e.licenseTo, userCapacity: e.userCapacity, erp: e.erp, mes: e.mes, cps: e.cps };
}

export default function EnterprisePage() {
  const s = useSession();
  const { run } = useAction();
  const list = useLoad(() => get<{ items: Enterprise[] }>('/enterprises').then((r) => r.items), []);
  const [selId, setSelId] = useState<number | null>(null);
  const [tab, setTab] = useState('general');
  const [dlg, setDlg] = useState<React.ReactNode>(null);
  const [statusFilter, setStatusFilter] = useState('');
  const items = (list.data || []).filter((e) => !statusFilter || e.status === statusFilter);
  const sel = (list.data || []).find((e) => e.id === selId) || (list.data || [])[0] || null;
  const detail = useLoad(() => (sel ? get<any>('/enterprises/' + sel.id) : Promise.resolve(null)), [sel ? sel.id : 0, sel ? sel.updatedAt : '']);
  const canManage = s.can('enterprise.manage');
  const refresh = async (id?: number) => { await list.reload(); await s.reloadEnterprises(); if (id) setSelId(id); };

  const openNew = () => setDlg(<FormDialog title="Register Enterprise" icon="building" wide fields={enterpriseFields(true)} initial={{ type: 'general', registeredOn: today(), erp: true, mes: true, cps: true }}
    onClose={() => setDlg(null)} submitLabel="Register" onSubmit={async (v) => { const e = await post<Enterprise>('/enterprises', v); s.toast('Enterprise ' + e.code + ' registered', 'success'); await refresh(e.id); if (!s.enterprise) s.setEnterprise(e.id); }} />);
  useEffect(() => { consumeArg(s.arg, 'new', () => { if (canManage) openNew(); }); }, [s.arg]); // eslint-disable-line react-hooks/exhaustive-deps

  const openEdit = () => sel && setDlg(<FormDialog title={'Edit ' + sel.name} icon="edit" wide fields={enterpriseFields(false)} initial={enterpriseBody(sel)}
    onClose={() => setDlg(null)} onSubmit={async (v) => { await put('/enterprises/' + sel.id, v); s.toast('Enterprise ' + sel.code + ' updated', 'success'); await refresh(); }} />);
  const toggleStatus = () => sel && setDlg(<ConfirmDialog title={(sel.status === 'active' ? 'Disable ' : 'Enable ') + sel.name} danger={sel.status === 'active'} confirmLabel={sel.status === 'active' ? 'Disable' : 'Enable'}
    message={sel.status === 'active' ? 'The enterprise is marked disabled. Its structure, personnel and registrations are kept.' : 'The enterprise becomes active again.'}
    onClose={() => setDlg(null)} onConfirm={async () => { await post('/enterprises/' + sel.id + '/' + (sel.status === 'active' ? 'disable' : 'enable')); await refresh(); }} />);
  const remove = () => sel && setDlg(<ConfirmDialog title={'Delete ' + sel.name} danger confirmLabel="Delete" typeToConfirm={sel.code}
    message={<>The registration of <b>{sel.name}</b> is deleted. Eagle Engine refuses this while organization units, personnel or business registrations still belong to it.</>}
    onClose={() => setDlg(null)} onConfirm={async () => { await del('/enterprises/' + sel.id); s.toast('Enterprise ' + sel.code + ' deleted', 'success'); setSelId(null); await refresh(); }} />);
  const setDomain = (k: 'erp' | 'mes' | 'cps', v: boolean) => sel && run('Update ' + k.toUpperCase(), async () => { await put('/enterprises/' + sel.id, Object.assign(enterpriseBody(sel), { [k]: v })); await refresh(); }, k.toUpperCase() + (v ? ' enabled' : ' disabled') + ' for ' + sel.code);

  const d = detail.data;
  return (
    <div className="page">
      <PageHead icon="building" title="Enterprise Management" subtitle="Register and manage enterprises, profiles, licenses and operational status">
        <Btn kind="primary" icon="plus" disabled={!canManage} onClick={openNew}>Register Enterprise</Btn>
        <Btn icon="edit" disabled={!canManage || !sel} onClick={openEdit}>Edit</Btn>
        <Btn icon="power" disabled={!canManage || !sel} onClick={toggleStatus}>{sel && sel.status !== 'active' ? 'Enable' : 'Disable'}</Btn>
        <Btn icon="trash" disabled={!canManage || !sel} onClick={remove}>Delete</Btn>
      </PageHead>
      {list.error ? <ErrorBox error={list.error} /> : null}
      <div className="split narrow" style={{ gridTemplateColumns: '340px minmax(0, 1fr)' }}>
        <ListPanel items={items} placeholder="Search enterprise..." selectedId={sel ? sel.id : null} idOf={(e) => e.id} onSelect={(e) => setSelId(e.id)} pageSize={6}
          match={(e, q) => (e.code + ' ' + e.name + ' ' + (e.industry || '')).toLowerCase().indexOf(q) >= 0}
          filters={<select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}><option value="">All statuses</option><option value="active">Active</option><option value="disabled">Disabled</option></select>}
          render={(e) => <><Icon name="building" size={34} /><div className="li-text"><b>{e.name}</b><span>{e.code}</span></div><div className="li-right"><span /><Badge status={e.status} /></div></>} />
        {!sel ? <Panel><Empty icon="building">{list.loading ? 'Loading...' : 'No enterprise is registered yet. Use Register Enterprise to add the first one.'}</Empty></Panel> : (
          <div className="col">
            <Panel className="flush">
              <div className="hero">
                <div className="hero-img"><Icon name="building" size={64} /></div>
                <div className="grow">
                  <h2>{sel.name}<Badge status={sel.status} />{s.enterprise && s.enterprise.id === sel.id ? <span className="badge blue">Current enterprise</span> : <Btn small icon="pin" onClick={() => { s.setEnterprise(sel.id); s.toast(sel.code + ' is now the current enterprise', 'success'); }}>Set as current</Btn>}</h2>
                  <div className="hero-facts">
                    <span>Enterprise Code</span><span>Enterprise Type</span><span>Registration Date</span><span>Status</span>
                    <b>{sel.code}</b><b>{label(sel.type)}</b><b>{fmtDate(sel.registeredOn)}</b><b>{label(sel.status)}</b>
                  </div>
                </div>
              </div>
            </Panel>
            <Tabs value={tab} onChange={setTab} tabs={[{ id: 'general', label: 'General info', icon: 'info' }, { id: 'organization', label: 'Organization', icon: 'sitemap' }, { id: 'licenses', label: 'Licenses', icon: 'idcard' }, { id: 'packages', label: 'Packages', icon: 'cube' }, { id: 'statistics', label: 'Statistics', icon: 'chart' }, { id: 'history', label: 'History', icon: 'history' }]} />
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.55fr) minmax(0, 1fr)', gap: 14, flex: 1 }}>
              {tab === 'general' ? (
                <Panel title="Basic Information" icon="file">
                  <InfoRows rows={[['Enterprise Name', sel.name], ['Short Name', sel.shortName], ['Industry', sel.industry], ['Contact Person', sel.contactPerson], ['Phone', sel.phone], ['Email', sel.email], ['Address', sel.address], ['Country', sel.country ? sel.country + ' · ' + ((COUNTRIES.find((c) => c.code === sel.country) || { name: '' }).name) : null], ['Description', sel.description]]} />
                </Panel>
              ) : tab === 'organization' ? (
                <Panel title="Organization Structure" icon="sitemap" actions={<Btn small icon="sitemap" onClick={() => { s.setEnterprise(sel.id); s.go('organization'); }}>Open Organization</Btn>}>
                  {!d ? <Loading /> : (
                    <InfoRows rows={[['Organization units', sel.units], ...((d.stats.byType || []).map((x: any) => [label(x.type) + 's', x.count]) as [string, any][]), ['Positions', d.stats.positions], ['Personnel', sel.personnel], ['Linked user accounts', sel.linkedUsers]]} />
                  )}
                </Panel>
              ) : tab === 'licenses' ? (
                <Panel title="License & Capacity" icon="idcard">
                  <InfoRows rows={[['License No.', sel.licenseNo], ['Valid From', fmtDate(sel.licenseFrom)], ['Valid To', fmtDate(sel.licenseTo)], ['License status', licenseState(sel)], ['User capacity', sel.userCapacity === null ? 'Not limited' : sel.userCapacity + ' users'], ['Linked user accounts', sel.linkedUsers + (sel.userCapacity ? ' of ' + sel.userCapacity : '')]]} />
                  <div className="note-box mt">The enterprise license is recorded here for administration. Eagle Engine itself needs no license key (see System Administration, License Management).</div>
                </Panel>
              ) : tab === 'packages' ? (
                <Panel title="Business Registrations" icon="cube" actions={<Btn small icon="report" onClick={() => s.go('business')}>Business Registration</Btn>}>
                  {!d ? <Loading /> : d.registrationsList.length ? (
                    <table className="table"><thead><tr><th>Code</th><th>Business</th><th>Category</th><th>Version</th><th>Status</th></tr></thead>
                      <tbody>{d.registrationsList.map((r: any) => <tr key={r.id} className="clickable" onClick={() => s.go('business', { select: r.id })}><td>{r.code}</td><td>{r.name}</td><td>{r.category.toUpperCase()}</td><td>v{r.version}</td><td><Badge status={r.status} /></td></tr>)}</tbody></table>
                  ) : <Empty icon="cube">No business is registered for this enterprise.</Empty>}
                </Panel>
              ) : tab === 'statistics' ? (
                <Panel title="Statistics" icon="chart">
                  {!d ? <Loading /> : (
                    <InfoRows rows={[
                      ['Organization units', sel.units], ['Positions', d.stats.positions], ['Personnel', sel.personnel],
                      ...((d.stats.byStatus || []).map((x: any) => ['Personnel ' + x.status, x.count]) as [string, any][]),
                      ...((d.stats.byEmployment || []).map((x: any) => [label(x.type), x.count]) as [string, any][]),
                      ['Business registrations', sel.registrations], ['Registered', fmtTime(sel.createdAt)], ['Last change', fmtTime(sel.updatedAt)]
                    ]} />
                  )}
                </Panel>
              ) : (
                <Panel title="Change History" icon="history">
                  {!d ? <Loading /> : (
                    <table className="table"><thead><tr><th>Time</th><th>Administrator</th><th>Action</th><th>Result</th></tr></thead>
                      <tbody>{d.history.map((h: any) => <tr key={h.id}><td>{fmtTime(h.ts)}</td><td>{h.username}</td><td>{actionLabel(h.action)}</td><td><Badge status={h.outcome} /></td></tr>)}
                        {!d.history.length ? <tr><td colSpan={4} className="dim">No recorded changes.</td></tr> : null}</tbody></table>
                  )}
                </Panel>
              )}
              <div className="col">
                <Panel title="System Usage" icon="layers">
                  {(['erp', 'mes', 'cps'] as const).map((k) => (
                    <div key={k} className="platform-row">
                      <span className={'tile ' + (k === 'mes' ? 't-green' : k === 'cps' ? 't-yellow' : '')} style={{ minHeight: 0, padding: 6 }}><Icon name={k === 'erp' ? 'cube' : k === 'mes' ? 'factory' : 'robot'} size={20} /></span>
                      <b className="grow">{k.toUpperCase()}</b>
                      <Badge status={sel[k] ? 'enabled' : 'disabled'} />
                      <Toggle value={sel[k]} disabled={!canManage} onValue={(v) => setDomain(k, v)} title={canManage ? 'Enable or disable ' + k.toUpperCase() : ''} />
                    </div>
                  ))}
                </Panel>
                <Panel title="License Information" icon="idcard" actions={<Badge status={licenseState(sel) === 'Valid' ? 'ok' : licenseState(sel) === 'Not recorded' ? 'unknown' : 'warning'}>{licenseState(sel)}</Badge>}>
                  <InfoRows rows={[['License No.', sel.licenseNo], ['Valid From', fmtDate(sel.licenseFrom)], ['Valid To', fmtDate(sel.licenseTo)], ['Capacity', sel.userCapacity === null ? 'Not limited' : sel.userCapacity + ' Users']]} />
                </Panel>
              </div>
            </div>
          </div>
        )}
      </div>
      {dlg}
    </div>
  );
}

function licenseState(e: Enterprise): string {
  if (!e.licenseTo && !e.licenseNo) return 'Not recorded';
  const t = today();
  if (e.licenseFrom && e.licenseFrom > t) return 'Not yet valid';
  if (e.licenseTo && e.licenseTo < t) return 'Expired';
  return 'Valid';
}
