// Roles & Permissions Management (mockup 41): roles with their permission tree, assigned users, business scope,
// details and change history. A disabled role stays assigned but grants nothing (Eagle Engine enforces it).
import React, { useEffect, useMemo, useState } from 'react';
import { del, get, Permission, post, put, qs, Registration, Role, UserRow } from '../api';
import { Icon } from '@shared/icons';
import { useSession } from '../store';
import { Badge, Btn, ConfirmDialog, Empty, ErrorBox, fmtTime, FormDialog, InfoRows, Kpis, label, ListPanel, Loading, PageHead, Panel, Tabs, Toggle, useAction, useLoad } from '@shared/ui';
import { actionLabel } from './Dashboard';

const roleIcon = (code: string) => (/system/.test(code) ? 'crown' : /enterprise/.test(code) ? 'building' : /erp/.test(code) ? 'cube' : /mes|production_manager/.test(code) ? 'factory' : /cps|device/.test(code) ? 'robot' : /operator/.test(code) ? 'user' : /quality|inspect/.test(code) ? 'shield' : /develop/.test(code) ? 'code' : 'users');

export default function Roles() {
  const s = useSession();
  const { run, busy } = useAction();
  const roles = useLoad(() => get<{ items: Role[] }>('/roles').then((r) => r.items), []);
  const perms = useLoad(() => get<{ items: Permission[] }>('/permissions').then((r) => r.items), []);
  const [selId, setSelId] = useState<number | null>(null);
  const [tab, setTab] = useState('permissions');
  const [dlg, setDlg] = useState<React.ReactNode>(null);
  const [draft, setDraft] = useState<string[] | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const R = roles.data || []; const PM = perms.data || [];
  const sel = R.find((r) => r.id === selId) || R[0] || null;
  const canManage = s.can('roles.manage');
  useEffect(() => { setDraft(null); }, [sel ? sel.id : 0, sel ? sel.updatedAt : '']);
  const granted = draft || (sel ? sel.permissions : []);
  const dirty = !!draft && !!sel && JSON.stringify(draft.slice().sort()) !== JSON.stringify(sel.permissions.slice().sort());
  const modules = useMemo(() => { const m: Record<string, Permission[]> = {}; PM.forEach((p) => { (m[p.module] = m[p.module] || []).push(p); }); return m; }, [PM]);
  const editable = canManage && !!sel && sel.code !== 'system_admin'; // Eagle Engine keeps every permission on System Administrator

  const setPerm = (codes: string[], on: boolean) => { const set = new Set(granted); codes.forEach((c) => (on ? set.add(c) : set.delete(c))); setDraft(Array.from(set)); };
  const roleFields = (creating: boolean) => [
    { key: 'code', label: 'Role code', required: true, disabled: !creating, hint: 'lowercase letters, digits and _' }, { key: 'name', label: 'Role name', required: true },
    { key: 'description', label: 'Description', type: 'textarea' as const }
  ];
  const addRole = (copyFrom?: Role) => setDlg(<FormDialog title={copyFrom ? 'Copy Role ' + copyFrom.name : 'Add Role'} icon="users" fields={roleFields(true)}
    initial={copyFrom ? { code: copyFrom.code + '_copy', name: copyFrom.name + ' (copy)', description: copyFrom.description } : {}} onClose={() => setDlg(null)} submitLabel={copyFrom ? 'Copy Role' : 'Add Role'}
    intro={copyFrom ? <div className="note-box" style={{ marginBottom: 12 }}>The new role receives the {copyFrom.permissions.length} permissions of {copyFrom.name}.</div> : null}
    onSubmit={async (v) => { const r = await post<{ id: number }>('/roles', Object.assign({}, v, { permissions: copyFrom ? copyFrom.permissions : [] })); s.toast('Role ' + v.name + ' created', 'success'); await roles.reload(); setSelId(r.id); setTab('permissions'); }} />);
  const editRole = () => sel && setDlg(<FormDialog title={'Edit ' + sel.name} icon="edit" fields={roleFields(false)} initial={{ code: sel.code, name: sel.name, description: sel.description }} onClose={() => setDlg(null)}
    onSubmit={async (v) => { await put('/roles/' + sel.id, { name: v.name, description: v.description, permissions: sel.permissions }); s.toast('Role updated', 'success'); await roles.reload(); }} />);
  const deleteRole = () => sel && setDlg(<ConfirmDialog title={'Delete role ' + sel.name} danger confirmLabel="Delete" message={sel.users ? <>{sel.users} user(s) hold this role; Eagle Engine refuses to delete a role that is still assigned.</> : <>Delete the role <b>{sel.name}</b>?</>}
    onClose={() => setDlg(null)} onConfirm={async () => { await del('/roles/' + sel.id); s.toast('Role deleted', 'success'); setSelId(null); await roles.reload(); }} />);
  const savePerms = () => sel && draft && run('Save permissions', async () => { await put('/roles/' + sel.id, { name: sel.name, description: sel.description, permissions: draft }); await roles.reload(); setDraft(null); }, 'Permissions of ' + sel.name + ' saved');
  const setActive = (on: boolean) => sel && run(on ? 'Enable role' : 'Disable role', async () => { await post('/roles/' + sel.id + '/' + (on ? 'enable' : 'disable')); await roles.reload(); }, sel.name + (on ? ' enabled' : ' disabled'));

  const fp = PM.find((p) => p.code === focus) || null;
  const focusModule = fp ? fp.module : Object.keys(modules)[0];
  return (
    <div className="page">
      <PageHead icon="users" title="Roles & Permissions Management" subtitle="Define roles, assign permissions, and control system access">
        <Btn kind="primary" icon="plus" disabled={!canManage} onClick={() => addRole()}>Add Role</Btn>
        <Btn icon="copy" disabled={!canManage || !sel} onClick={() => sel && addRole(sel)}>Copy Role</Btn>
        <Btn icon="edit" disabled={!editable} onClick={editRole} title={sel && sel.code === 'system_admin' ? 'The System Administrator role cannot be changed' : ''}>Edit</Btn>
        <Btn icon="trash" disabled={!canManage || !sel || sel.system} onClick={deleteRole} title={sel && sel.system ? 'Built-in roles cannot be deleted' : ''}>Delete</Btn>
      </PageHead>
      {roles.error ? <ErrorBox error={roles.error} /> : null}
      <Kpis items={[
        { icon: 'users', label: 'Total Roles', value: R.length, color: 'blue' }, { icon: 'key', label: 'Total Permissions', value: PM.length, color: 'green' },
        { icon: 'layers', label: 'Role Assignments', value: R.reduce((a, r) => a + r.users, 0), color: 'purple' }, { icon: 'userPlus', label: 'Active Roles', value: R.filter((r) => r.active).length, color: 'yellow' },
        { icon: 'x', label: 'Disabled Roles', value: R.filter((r) => !r.active).length, color: 'slate' }
      ]} />
      <div className="split" style={{ gridTemplateColumns: '390px minmax(0, 1fr)' }}>
        <ListPanel title="Roles" icon="users" items={R} placeholder="Search role..." selectedId={sel ? sel.id : null} idOf={(r) => r.id} onSelect={(r) => { setSelId(r.id); setFocus(null); }} pageSize={8}
          match={(r, q) => (r.code + ' ' + r.name).toLowerCase().indexOf(q) >= 0}
          render={(r) => <><Icon name={roleIcon(r.code)} size={26} /><div className="li-text"><b style={{ opacity: r.active ? 1 : 0.6 }}>{r.name}</b></div><span className="dim small">Users: {r.users}</span>{!r.active ? <Badge status="disabled" /> : null}</>} />
        {!sel ? <Panel><Empty>{roles.loading ? 'Loading...' : 'No roles.'}</Empty></Panel> : (
          <div className="col">
            <Panel className="flush">
              <div className="hero">
                <div className="hero-icon" style={{ width: 84, height: 72 }}><Icon name={roleIcon(sel.code)} size={40} /></div>
                <div className="grow"><h2>{sel.name}<Badge status={sel.active ? 'active' : 'disabled'} />{sel.system ? <span className="badge gray">Built-in</span> : null}</h2><div style={{ fontSize: 16, marginTop: 6 }}>{sel.description || sel.code}</div></div>
                <div className="kpi k-slate" style={{ minHeight: 0, padding: '10px 16px' }}><Icon name="sitemap" size={28} /><div className="kpi-text"><span style={{ fontSize: 14 }}>Users Assigned</span><b style={{ fontSize: 24 }}>{sel.users}</b></div></div>
              </div>
            </Panel>
            <Tabs value={tab} onChange={setTab} tabs={[{ id: 'permissions', label: 'Permissions', icon: 'key' }, { id: 'users', label: 'Users', icon: 'sitemap' }, { id: 'scope', label: 'Scope', icon: 'layers' }, { id: 'details', label: 'Details', icon: 'info' }, { id: 'history', label: 'History', icon: 'history' }]} />
            {tab === 'permissions' ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.1fr) minmax(0, 1fr)', gap: 14, flex: 1, minHeight: 0 }}>
                <Panel title="Permission Tree" icon="sitemap" actions={editable ? <><span className="dim small">{granted.length} of {PM.length}</span><Btn small kind="primary" icon="save" disabled={!dirty} busy={busy !== null} onClick={savePerms}>Save</Btn>{dirty ? <Btn small onClick={() => setDraft(null)}>Undo</Btn> : null}</> : sel.code === 'system_admin' ? <span className="dim small">System Administrator always has every permission</span> : null}>
                  <div className="tree scroll" style={{ maxHeight: 420 }}>
                    <TreeCheck label="Eagle IIMS Platform" depth={0} codes={PM.map((p) => p.code)} granted={granted} disabled={!editable} onSet={setPerm} open={open.__root !== false} onToggle={() => setOpen(Object.assign({}, open, { __root: open.__root === false }))} />
                    {open.__root !== false ? Object.keys(modules).map((m) => (
                      <React.Fragment key={m}>
                        <TreeCheck label={moduleLabel(m)} depth={1} codes={modules[m].map((p) => p.code)} granted={granted} disabled={!editable} onSet={setPerm} open={!!open[m]} onToggle={() => setOpen(Object.assign({}, open, { [m]: !open[m] }))} />
                        {open[m] ? modules[m].map((p) => (
                          <div key={p.code} className={'tree-row' + (focus === p.code ? ' on' : '')} style={{ paddingLeft: 76 }} onClick={() => setFocus(p.code)}>
                            <input type="checkbox" checked={granted.indexOf(p.code) >= 0} disabled={!editable} onClick={(e) => e.stopPropagation()} onChange={(e) => setPerm([p.code], e.target.checked)} />
                            <span className="grow ellipsis">{p.description || p.code}</span>
                          </div>
                        )) : null}
                      </React.Fragment>
                    )) : null}
                  </div>
                </Panel>
                <div className="col">
                  <Panel title="Permission Details" icon="file">
                    {fp ? <InfoRows rows={[['Permission Code', fp.code], ['Permission Name', fp.description], ['Category', moduleLabel(fp.module)], ['Granted', granted.indexOf(fp.code) >= 0 ? 'Yes' : 'No'], ['Roles with it', R.filter((r) => r.permissions.indexOf(fp.code) >= 0).map((r) => r.name).join(', ')]]} />
                      : <div className="dim">Select a permission in the tree to see its details.</div>}
                  </Panel>
                  <Panel title={'Permission Actions' + (focusModule ? ' - ' + moduleLabel(focusModule) : '')} icon="gear">
                    <div className="perm-actions">
                      {(modules[focusModule] || []).map((p) => (
                        <label key={p.code}><input type="checkbox" checked={granted.indexOf(p.code) >= 0} disabled={!editable} onChange={(e) => setPerm([p.code], e.target.checked)} />{actionName(p.code)}</label>
                      ))}
                    </div>
                  </Panel>
                </div>
              </div>
            ) : tab === 'users' ? <RoleUsers role={sel} /> : tab === 'scope' ? <RoleScope role={sel} /> : tab === 'details' ? (
              <Panel title="Role Details" icon="info" style={{ flex: 1 }}>
                <div className="info-rows wide" style={{ alignItems: 'center' }}>
                  <span>Role Code</span><b>{sel.code}</b><span>Role Name</span><b>{sel.name}</b><span>Description</span><b>{sel.description || '-'}</b>
                  <span>Type</span><b>{sel.system ? 'Built-in (cannot be deleted)' : 'Custom'}</b>
                  <span>Status</span><div className="row gap"><Toggle value={sel.active} disabled={!canManage || sel.code === 'system_admin'} onValue={setActive} /><span>{sel.active ? 'Active - grants its permissions' : 'Disabled - assigned users get nothing from this role'}</span></div>
                  <span>Permissions</span><b>{sel.permissions.length}</b><span>Users</span><b>{sel.users}</b>
                  <span>Created</span><b>{fmtTime(sel.createdAt)}</b><span>Last change</span><b>{fmtTime(sel.updatedAt)}</b>
                </div>
              </Panel>
            ) : <RoleHistory role={sel} />}
          </div>
        )}
      </div>
      {dlg}
    </div>
  );
}

function TreeCheck({ label: text, depth, codes, granted, disabled, onSet, open, onToggle }: { label: string; depth: number; codes: string[]; granted: string[]; disabled: boolean; onSet(c: string[], on: boolean): void; open: boolean; onToggle(): void }) {
  const n = codes.filter((c) => granted.indexOf(c) >= 0).length;
  return (
    <div className="tree-row" style={{ paddingLeft: 8 + depth * 30 }} onClick={onToggle}>
      <span className="tw"><Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} /></span>
      <input type="checkbox" checked={n === codes.length && n > 0} ref={(el) => { if (el) el.indeterminate = n > 0 && n < codes.length; }} disabled={disabled} onClick={(e) => e.stopPropagation()} onChange={(e) => onSet(codes, e.target.checked)} />
      <span className="grow">{text}</span><span className="cnt">{n}/{codes.length}</span>
    </div>
  );
}

function moduleLabel(m: string): string {
  return ({ server: 'System Administration', settings: 'System Settings', backup: 'Backup & Recovery', logs: 'Logs', audit: 'Audit History', users: 'Users & Personnel', roles: 'Roles & Permissions', security: 'Security',
    enterprise: 'Enterprise Management', personnel: 'Personnel', business: 'Business Registration', appconfig: 'Application Configuration', updates: 'Updates', packages: 'Packages', projects: 'Business Projects',
    catalog: 'Activities & Scripts', executions: 'Executions', devices: 'CPS Devices', integrations: 'Integrations', services: 'Services', monitoring: 'Monitoring', database: 'Business Data', ecu: 'Execution Control' } as Record<string, string>)[m] || label(m);
}
function actionName(code: string): string {
  const a = code.split('.').pop() || code;
  return ({ view: 'View (Read)', manage: 'Create / Edit / Delete', command: 'Execute (Command)', control: 'Execute (Control)', deploy: 'Deploy (Install)', restore: 'Restore', run: 'Execute (Run)', edit: 'Edit (Update)', approve: 'Approve (Authorize)' } as Record<string, string>)[a] || label(a);
}

function RoleUsers({ role }: { role: Role }) {
  const u = useLoad(() => get<{ items: UserRow[] }>('/users').then((r) => r.items.filter((x) => x.roles.some((y) => y.id === role.id))), [role.id, role.users]);
  const s = useSession();
  return (
    <Panel title={'Users with ' + role.name} icon="sitemap" style={{ flex: 1 }} actions={<Btn small icon="userPlus" onClick={() => s.go('users', { action: 'assign' })}>Assign in Users & Personnel</Btn>}>
      {!u.data ? <Loading /> : (
        <table className="table"><thead><tr><th>Account</th><th>Name</th><th>Email</th><th>Last sign-in</th><th>Status</th></tr></thead>
          <tbody>{u.data.map((x) => <tr key={x.id}><td>{x.username}</td><td>{x.displayName}</td><td>{x.email || '-'}</td><td>{x.lastLoginAt ? fmtTime(x.lastLoginAt) : 'Never'}</td><td><Badge status={x.active ? 'active' : 'disabled'} /></td></tr>)}
            {!u.data.length ? <tr><td colSpan={5} className="dim">No user holds this role.</td></tr> : null}</tbody></table>
      )}
    </Panel>
  );
}

function RoleScope({ role }: { role: Role }) {
  const s = useSession();
  const b = useLoad(() => (s.can('business.view') ? get<{ items: Registration[] }>('/business').then((r) => r.items) : Promise.resolve(null)), []);
  const mods = Array.from(new Set(role.permissions.map((p) => p.split('.')[0])));
  return (
    <div className="grid2" style={{ flex: 1 }}>
      <Panel title="Platform Scope" icon="layers">
        <div className="dim" style={{ marginBottom: 8 }}>Areas this role reaches through its permissions:</div>
        <div className="multi">{mods.map((m) => <span key={m} className="chip on">{moduleLabel(m)}</span>)}{!mods.length ? <span className="dim">None</span> : null}</div>
      </Panel>
      <Panel title="Business Access" icon="report">
        {!b.data ? (b.loading ? <Loading /> : <div className="dim">Needs business.view.</div>) : (
          <table className="table"><thead><tr><th>Business</th><th>Category</th><th>Status</th></tr></thead>
            <tbody>{b.data.filter((x) => x.accessRoles.indexOf(role.code) >= 0).map((x) => <tr key={x.id}><td>{x.name} ({x.code})</td><td>{x.category.toUpperCase()}</td><td><Badge status={x.status} /></td></tr>)}
              {!b.data.some((x) => x.accessRoles.indexOf(role.code) >= 0) ? <tr><td colSpan={3} className="dim">No business registration lists this role in its access control.</td></tr> : null}</tbody></table>
        )}
      </Panel>
    </div>
  );
}

function RoleHistory({ role }: { role: Role }) {
  const s = useSession();
  const h = useLoad(() => (s.can('audit.view') ? get<{ items: any[] }>('/logs/audit' + qs({ resourceType: 'role', resourceId: role.code, limit: 100 })).then((r) => r.items) : Promise.resolve(null)), [role.id, role.updatedAt]);
  return (
    <Panel title="Change History" icon="history" style={{ flex: 1 }}>
      {!h.data ? (h.loading ? <Loading /> : <div className="dim">Needs audit.view.</div>) : (
        <table className="table"><thead><tr><th>Time</th><th>Administrator</th><th>Action</th><th>Result</th></tr></thead>
          <tbody>{h.data.map((x) => <tr key={x.id}><td>{fmtTime(x.ts)}</td><td>{x.username}</td><td>{actionLabel(x.action)}</td><td><Badge status={x.outcome} /></td></tr>)}
            {!h.data.length ? <tr><td colSpan={4} className="dim">No recorded changes (built-in roles are created by Eagle Engine).</td></tr> : null}</tbody></table>
      )}
    </Panel>
  );
}
