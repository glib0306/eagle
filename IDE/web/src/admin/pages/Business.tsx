// Business Registration (mockup 38): register enterprise business applications (ERP, MES, CPS, common) with their modules,
// configuration, access roles and the business project / packages that implement them. Suspending or disabling a
// registration stops its deployed project, so Eagle Engine no longer runs its activities.
import React, { useEffect, useState } from 'react';
import { del, get, post, put, Registration, Role } from '../api';
import { Icon } from '@shared/icons';
import { useSession } from '../store';
import { Badge, Btn, ConfirmDialog, Empty, ErrorBox, FieldDef, fmtTime, FormDialog, InfoRows, Kpis, label, ListPanel, Loading, PageHead, Panel, Tabs, Toggle, useAction, useLoad } from '@shared/ui';
import { consumeArg } from './Dashboard';

const CATEGORIES = ['erp', 'mes', 'cps', 'common'];
export const catIcon = (c: string) => (c === 'erp' ? 'cube' : c === 'mes' ? 'factory' : c === 'cps' ? 'network' : 'layers');
export function moduleIcon(code: string, name: string): string {
  const t = (code + ' ' + name).toLowerCase();
  const map: [RegExp, string][] = [[/financ|account|cost/, 'db'], [/procure|purchas/, 'cart'], [/inventor|stock|warehouse/, 'cube'], [/product|work ?order/, 'factory'], [/sale|distribut/, 'chart'],
    [/human|hr|person/, 'users'], [/asset/, 'desktop'], [/mainten|equip/, 'wrench'], [/report|analy/, 'chart'], [/quality|inspect/, 'shield'], [/schedul|dispatch|plan/, 'calendar'], [/trace|lot|serial/, 'barcode'],
    [/oee|perform/, 'gauge'], [/alarm|alert|event/, 'bell'], [/sop|instruct|document/, 'file'], [/collect|shop/, 'monitor'], [/device|sensor|plc/, 'chip'], [/project/, 'folder']];
  const m = map.find(([re]) => re.test(t));
  return m ? m[1] : 'grid';
}
const tileColor = (i: number) => ['', '', 't-yellow', '', 't-yellow', 't-green', '', 't-green', ''][i % 9];

export default function Business() {
  const s = useSession();
  const { run, busy } = useAction();
  const list = useLoad(() => get<{ items: Registration[] }>('/business').then((r) => r.items), []);
  const roles = useLoad(() => (s.can('users.view') ? get<{ items: Role[] }>('/roles').then((r) => r.items) : Promise.resolve([] as Role[])), []);
  const projects = useLoad(() => (s.can('projects.view') ? get<{ items: any[] }>('/projects').then((r) => r.items).catch(() => []) : Promise.resolve([])), []);
  const [selId, setSelId] = useState<number | null>(null);
  const [tab, setTab] = useState('general');
  const [dlg, setDlg] = useState<React.ReactNode>(null);
  const [cat, setCat] = useState('');
  const B = list.data || [];
  const sel = B.find((b) => b.id === selId) || B[0] || null;
  const detail = useLoad(() => (sel ? get<any>('/business/' + sel.id) : Promise.resolve(null)), [sel ? sel.id : 0, sel ? sel.updatedAt + sel.status : '']);
  const canManage = s.can('business.manage');
  useEffect(() => { if (s.arg && s.arg.select) setSelId(s.arg.select); }, [s.arg]);

  const fields = (creating: boolean): FieldDef[] => [
    { key: 'code', label: 'Business code', required: true, disabled: !creating, hint: 'e.g. B001' }, { key: 'name', label: 'Business name', required: true },
    { key: 'category', label: 'Business category', type: 'select', options: CATEGORIES.map((c) => ({ value: c, label: c.toUpperCase() })) },
    { key: 'version', label: 'Version', placeholder: '1.0.0' },
    { key: 'enterpriseId', label: 'Enterprise', type: 'select', placeholder: '(all enterprises)', options: s.enterprises.map((e) => ({ value: e.id, label: e.name + ' (' + e.code + ')' })) },
    { key: 'projectCode', label: 'Business project', type: 'select', placeholder: '(none)', options: (projects.data || []).map((p: any) => ({ value: p.code, label: p.name + ' (' + p.code + ')' })), hint: 'The project whose activities implement this business' },
    { key: 'description', label: 'Description', type: 'textarea' }
  ];
  const body = (b: Registration, patch?: Partial<Registration>) => Object.assign({ name: b.name, category: b.category, version: b.version, description: b.description, enterpriseId: b.enterpriseId === null ? '' : b.enterpriseId,
    projectCode: b.projectCode || '', modules: b.modules, settings: b.settings, accessRoles: b.accessRoles }, patch || {});
  const reload = async (id?: number) => { await list.reload(); if (id) setSelId(id); };
  const register = () => setDlg(<FormDialog title="Register Business" icon="report" wide fields={fields(true)} initial={{ category: 'erp', version: '1.0.0', enterpriseId: s.enterprise ? s.enterprise.id : '' }} onClose={() => setDlg(null)} submitLabel="Register"
    onSubmit={async (v) => { const r = await post<Registration>('/business', Object.assign({}, v, { modules: [], settings: {}, accessRoles: [] })); s.toast('Business ' + r.code + ' registered', 'success'); await reload(r.id); setTab('modules'); }} />);
  useEffect(() => { consumeArg(s.arg, 'new', () => { if (canManage) register(); }); }, [s.arg, projects.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const edit = () => sel && setDlg(<FormDialog title={'Edit ' + sel.name} icon="edit" wide fields={fields(false)} initial={Object.assign({ code: sel.code }, body(sel))} onClose={() => setDlg(null)}
    onSubmit={async (v) => { await put('/business/' + sel.id, body(sel, v as any)); s.toast(sel.code + ' updated', 'success'); await reload(); }} />);
  const setStatus = (action: 'activate' | 'suspend' | 'disable') => sel && setDlg(<ConfirmDialog title={label(action) + ' ' + sel.name} danger={action !== 'activate'} confirmLabel={label(action)}
    message={action === 'activate' ? 'The business becomes active. Deploy its project again in the IDE or Packages if it was stopped.' : <>The business is marked {action === 'suspend' ? 'suspended' : 'disabled'}.{sel.projectCode ? <> Its project <b>{sel.projectCode}</b> is stopped, so Eagle Engine refuses to run its activities until it is deployed again.</> : null}</>}
    onClose={() => setDlg(null)} onConfirm={async () => { const r = await post<any>('/business/' + sel.id + '/' + action); s.toast(sel.code + ' ' + r.status + (r.projectStopped ? '; project ' + sel.projectCode + ' stopped' : ''), 'success'); await reload(); }} />);
  const remove = () => sel && setDlg(<ConfirmDialog title={'Delete ' + sel.name} danger confirmLabel="Delete" typeToConfirm={sel.code} message="Only disabled registrations can be deleted. The business project and packages are not touched."
    onClose={() => setDlg(null)} onConfirm={async () => { await del('/business/' + sel.id); s.toast(sel.code + ' deleted', 'success'); setSelId(null); await reload(); }} />);
  const save = (patch: Partial<Registration>, what: string) => sel && run('Save ' + what, async () => { await put('/business/' + sel.id, body(sel, patch)); await reload(); }, what + ' of ' + sel.code + ' saved');

  const items = cat ? B.filter((b) => b.category === cat) : B;
  const d = detail.data;
  return (
    <div className="page">
      <PageHead icon="layers" title="Business Registration" subtitle="Register, manage and configure enterprise business applications and services">
        <Btn kind="primary" icon="plus" disabled={!canManage} onClick={register}>Register Business</Btn>
        <Btn icon="edit" disabled={!canManage || !sel} onClick={edit}>Edit</Btn>
        {sel && sel.status === 'disabled' ? <Btn icon="play" disabled={!canManage} onClick={() => setStatus('activate')}>Activate</Btn> : <Btn icon="power" disabled={!canManage || !sel} onClick={() => setStatus('disable')}>Disable</Btn>}
        <Btn icon="trash" disabled={!canManage || !sel} onClick={remove}>Delete</Btn>
      </PageHead>
      {list.error ? <ErrorBox error={list.error} /> : null}
      <Kpis items={[
        { icon: 'grid', label: 'Total Businesses', value: B.length, color: 'blue' }, { icon: 'checkCircle', label: 'Active', value: B.filter((b) => b.status === 'active').length, color: 'green' },
        { icon: 'pause', label: 'Suspended', value: B.filter((b) => b.status === 'suspended').length, color: 'slate' }, { icon: 'x', label: 'Disabled', value: B.filter((b) => b.status === 'disabled').length, color: 'red' },
        { icon: 'layers', label: 'Categories', value: new Set(B.map((b) => b.category)).size, color: 'slate' }
      ]} />
      <div className="split" style={{ gridTemplateColumns: '380px minmax(0, 1fr)' }}>
        <ListPanel title="Business List" items={items} placeholder="Search business (code, name)..." selectedId={sel ? sel.id : null} idOf={(b) => b.id} onSelect={(b) => setSelId(b.id)} pageSize={6}
          match={(b, q) => (b.code + ' ' + b.name + ' ' + b.category).toLowerCase().indexOf(q) >= 0}
          filters={<select value={cat} onChange={(e) => setCat(e.target.value)}><option value="">All categories</option>{CATEGORIES.map((c) => <option key={c} value={c}>{c.toUpperCase()}</option>)}</select>}
          render={(b) => <><Icon name={catIcon(b.category)} size={30} /><div className="li-text"><b>{b.name}</b><span>{b.code}</span></div><div className="li-right"><span /><Badge status={b.status} /></div></>} />
        {!sel ? <Panel><Empty icon="report">{list.loading ? 'Loading...' : 'No business is registered yet. Use Register Business.'}</Empty></Panel> : (
          <div className="col">
            <Panel className="flush">
              <div className="hero">
                <div className="hero-img"><Icon name="building" size={60} /></div>
                <div className="grow"><h2 style={{ marginBottom: 10 }}>{sel.name}<Badge status={sel.status} /></h2><InfoRows rows={[['Business Code', sel.code], ['Business Category', sel.category.toUpperCase()]]} /></div>
                <div className="hero-icon"><Icon name={catIcon(sel.category)} size={44} />{sel.category.toUpperCase()}</div>
              </div>
            </Panel>
            <Tabs value={tab} onChange={setTab} tabs={[{ id: 'general', label: 'General Info', icon: 'info' }, { id: 'modules', label: 'Modules', icon: 'grid' }, { id: 'config', label: 'Configuration', icon: 'sliders' }, { id: 'access', label: 'Access Control', icon: 'shield' }, { id: 'packages', label: 'Packages', icon: 'cube' }]} />
            {tab === 'general' ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.15fr) minmax(0, 1fr)', gap: 14, flex: 1 }}>
                <Panel title="Business Information" icon="file" actions={canManage ? (sel.status === 'active' ? <Btn small icon="pause" onClick={() => setStatus('suspend')}>Suspend</Btn> : sel.status === 'suspended' ? <Btn small icon="play" onClick={() => setStatus('activate')}>Activate</Btn> : null) : null}>
                  <InfoRows rows={[['Business Name', sel.name], ['Business Code', sel.code], ['Category', sel.category.toUpperCase()], ['Version', 'v' + sel.version], ['Status', <Badge key="s" status={sel.status} />], ['Enterprise', sel.enterpriseCode || 'All enterprises'], ['Project', sel.projectCode], ['Description', sel.description], ['Registered', fmtTime(sel.createdAt) + ' by ' + sel.createdBy]]} />
                </Panel>
                <Panel title="Business Modules" icon="layers">
                  {sel.modules.length ? (
                    <div className="tiles" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
                      {sel.modules.map((m, i) => <button key={m.code} className={'tile ' + tileColor(i) + (m.enabled ? '' : ' off')} onClick={() => setTab('modules')} title={m.enabled ? 'Enabled' : 'Disabled'}><Icon name={m.icon || moduleIcon(m.code, m.name)} size={30} />{m.name}</button>)}
                    </div>
                  ) : <Empty icon="grid">No modules registered. {canManage ? <button className="link" onClick={() => setTab('modules')}>Add modules</button> : null}</Empty>}
                </Panel>
              </div>
            ) : tab === 'modules' ? <ModulesEditor key={sel.id + sel.updatedAt} reg={sel} canEdit={canManage} busy={busy !== null} onSave={(m) => save({ modules: m }, 'Modules')} />
              : tab === 'config' ? <SettingsEditor key={sel.id + sel.updatedAt} reg={sel} canEdit={canManage} busy={busy !== null} onSave={(v) => save({ settings: v }, 'Configuration')} />
              : tab === 'access' ? <AccessEditor key={sel.id + sel.updatedAt} reg={sel} roles={roles.data || []} canEdit={canManage} busy={busy !== null} onSave={(v) => save({ accessRoles: v }, 'Access control')} />
              : (
                <div className="grid2" style={{ flex: 1 }}>
                  <Panel title="Business Project" icon="folder">
                    {!d ? <Loading /> : d.project ? <InfoRows rows={[['Project', d.project.name + ' (' + d.project.code + ')'], ['Domain', String(d.project.domain).toUpperCase()], ['Version', d.project.version], ['Status', <Badge key="p" status={d.project.status} />], ['Deployed', fmtTime(d.project.deployedAt)]]} />
                      : <Empty icon="folder">No business project is linked. Edit the registration to link the project built in the IDE.</Empty>}
                  </Panel>
                  <Panel title="Packages" icon="cube" actions={<Btn small icon="cube" onClick={() => s.go('packages')}>Packages</Btn>}>
                    {!d ? <Loading /> : d.packages.length ? (
                      <table className="table"><thead><tr><th>Package</th><th>Version</th><th>Status</th><th>Installed</th></tr></thead>
                        <tbody>{d.packages.map((p: any) => <tr key={p.id}><td>{p.name}</td><td>v{p.version}</td><td><Badge status={p.status} /></td><td>{fmtTime(p.installedAt)}</td></tr>)}</tbody></table>
                    ) : <Empty icon="cube">No package was built from this business project.</Empty>}
                  </Panel>
                </div>
              )}
          </div>
        )}
      </div>
      {dlg}
    </div>
  );
}

function ModulesEditor({ reg, canEdit, busy, onSave }: { reg: Registration; canEdit: boolean; busy: boolean; onSave(m: Registration['modules']): void }) {
  const [m, setM] = useState(reg.modules);
  const [code, setCode] = useState(''); const [name, setName] = useState('');
  const dirty = JSON.stringify(m) !== JSON.stringify(reg.modules);
  const set = (i: number, patch: any) => setM(m.map((x, j) => (j === i ? Object.assign({}, x, patch) : x)));
  return (
    <Panel title={'Business Modules (' + m.length + ')'} icon="grid" style={{ flex: 1 }} actions={canEdit ? <><Btn small kind="primary" icon="save" disabled={!dirty} busy={busy} onClick={() => onSave(m)}>Save Modules</Btn>{dirty ? <Btn small onClick={() => setM(reg.modules)}>Undo</Btn> : null}</> : null}>
      <table className="table">
        <thead><tr><th style={{ width: 40 }} /><th>Code</th><th>Module name</th><th>Enabled</th><th /></tr></thead>
        <tbody>
          {m.map((x, i) => (
            <tr key={x.code}><td><Icon name={x.icon || moduleIcon(x.code, x.name)} size={20} /></td><td className="mono">{x.code}</td>
              <td>{canEdit ? <input value={x.name} onChange={(e) => set(i, { name: e.target.value })} style={{ width: '100%' }} /> : x.name}</td>
              <td><Toggle value={x.enabled} disabled={!canEdit} onValue={(v) => set(i, { enabled: v })} /></td>
              <td className="actions">{canEdit ? <Btn small icon="trash" onClick={() => setM(m.filter((_, j) => j !== i))} title="Remove" /> : null}</td></tr>
          ))}
          {canEdit ? (
            <tr><td /><td><input placeholder="CODE" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} /></td><td><input placeholder="Module name" value={name} onChange={(e) => setName(e.target.value)} style={{ width: '100%' }} /></td>
              <td colSpan={2}><Btn small icon="plus" disabled={!code || !name || m.some((x) => x.code === code)} onClick={() => { setM(m.concat([{ code, name, enabled: true }])); setCode(''); setName(''); }}>Add Module</Btn></td></tr>
          ) : null}
          {!m.length && !canEdit ? <tr><td colSpan={5} className="dim">No modules.</td></tr> : null}
        </tbody>
      </table>
    </Panel>
  );
}

function SettingsEditor({ reg, canEdit, busy, onSave }: { reg: Registration; canEdit: boolean; busy: boolean; onSave(v: Record<string, any>): void }) {
  const [rows, setRows] = useState<[string, string][]>(Object.keys(reg.settings).map((k) => [k, typeof reg.settings[k] === 'string' ? reg.settings[k] : JSON.stringify(reg.settings[k])]));
  const toObj = () => { const o: Record<string, any> = {}; rows.forEach(([k, v]) => { if (k.trim()) { try { o[k.trim()] = JSON.parse(v); } catch (e) { o[k.trim()] = v; } } }); return o; };
  const dirty = JSON.stringify(toObj()) !== JSON.stringify(reg.settings);
  return (
    <Panel title="Business Configuration" icon="sliders" style={{ flex: 1 }} actions={canEdit ? <Btn small kind="primary" icon="save" disabled={!dirty} busy={busy} onClick={() => onSave(toObj())}>Save Configuration</Btn> : null}>
      <div className="dim" style={{ marginBottom: 8 }}>Parameters of this business application. Values are text, numbers, true/false or JSON. Business scripts read their domain settings with eagle.config(); the ERP and MES pages hold the domain-wide configuration.</div>
      <table className="cfg-table">
        <thead><tr><th>Parameter</th><th>Value</th><th /></tr></thead>
        <tbody>
          {rows.map(([k, v], i) => (
            <tr key={i}><td><input value={k} disabled={!canEdit} onChange={(e) => setRows(rows.map((r, j) => (j === i ? [e.target.value, r[1]] : r)))} /></td>
              <td><input value={v} disabled={!canEdit} className="mono" onChange={(e) => setRows(rows.map((r, j) => (j === i ? [r[0], e.target.value] : r)))} /></td>
              <td>{canEdit ? <Btn small icon="trash" onClick={() => setRows(rows.filter((_, j) => j !== i))} /> : null}</td></tr>
          ))}
          {!rows.length ? <tr><td colSpan={3} className="dim">No parameters.</td></tr> : null}
        </tbody>
      </table>
      {canEdit ? <div className="mt"><Btn small icon="plus" onClick={() => setRows(rows.concat([['', '']]))}>Add Parameter</Btn></div> : null}
    </Panel>
  );
}

function AccessEditor({ reg, roles, canEdit, busy, onSave }: { reg: Registration; roles: Role[]; canEdit: boolean; busy: boolean; onSave(v: string[]): void }) {
  const [v, setV] = useState<string[]>(reg.accessRoles);
  const dirty = JSON.stringify(v.slice().sort()) !== JSON.stringify(reg.accessRoles.slice().sort());
  return (
    <Panel title="Access Control" icon="shield" style={{ flex: 1 }} actions={canEdit ? <Btn small kind="primary" icon="save" disabled={!dirty} busy={busy} onClick={() => onSave(v)}>Save Access</Btn> : null}>
      <div className="dim" style={{ marginBottom: 8 }}>Roles that work with this business. What each role may do is set by its permissions (Roles & Permissions).</div>
      {!roles.length ? <div className="dim">Listing roles needs users.view.</div> : (
        <table className="table"><thead><tr><th style={{ width: 40 }} /><th>Role</th><th>Users</th><th>Permissions</th><th>Status</th></tr></thead>
          <tbody>{roles.map((r) => (
            <tr key={r.id}><td><input type="checkbox" checked={v.indexOf(r.code) >= 0} disabled={!canEdit} onChange={(e) => setV(e.target.checked ? v.concat([r.code]) : v.filter((x) => x !== r.code))} /></td>
              <td>{r.name}</td><td>{r.users}</td><td>{r.permissions.length}</td><td><Badge status={r.active ? 'active' : 'disabled'} /></td></tr>
          ))}</tbody></table>
      )}
    </Panel>
  );
}
