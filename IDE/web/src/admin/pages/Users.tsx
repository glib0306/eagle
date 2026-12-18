// Users & Personnel Management (mockup 43): user accounts (sign-in, status, roles) and the personnel records of the
// current enterprise (employee number, department, position, employment), linked one-to-one to accounts.
import React, { useEffect, useMemo, useState } from 'react';
import { bridge, del, get, OrgUnit, Person, Position, post, put, qs, Role, UserRow } from '../api';
import { Icon } from '@shared/icons';
import { useSession } from '../store';
import { Badge, Btn, ConfirmDialog, Empty, ErrorBox, FieldDef, fmtDate, fmtTime, FormDialog, InfoRows, Kpis, label, ListPanel, Loading, PageHead, Panel, parseCsv, saveText, Tabs, toCsv, Toggle, useAction, useLoad } from '@shared/ui';
import { actionLabel, consumeArg } from './Dashboard';
import RowAccess from './RowAccess';

const EMPLOYMENT = ['full-time', 'part-time', 'contract', 'temporary', 'intern'];
const CSV_COLS = ['employeeNo', 'name', 'department', 'position', 'username', 'employmentType', 'hireDate', 'phone', 'email', 'status', 'notes'];
const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0].toUpperCase()).join('') || '?';

export default function UsersPage() {
  const s = useSession();
  const { run } = useAction();
  const ent = s.enterprise;
  const users = useLoad(() => get<{ items: UserRow[] }>('/users').then((r) => r.items), []);
  const roles = useLoad(() => get<{ items: Role[] }>('/roles').then((r) => r.items), []);
  const people = useLoad(() => (ent && s.can('enterprise.view') ? get<{ items: Person[] }>('/personnel' + qs({ enterpriseId: ent.id })).then((r) => r.items) : Promise.resolve([] as Person[])), [ent ? ent.id : 0]);
  const org = useLoad(() => (ent && s.can('enterprise.view') ? get<{ units: OrgUnit[]; positions: Position[] }>('/enterprises/' + ent.id + '/org') : Promise.resolve({ units: [], positions: [] })), [ent ? ent.id : 0]);
  const [mode, setMode] = useState<'users' | 'personnel'>('users');
  const [userId, setUserId] = useState<number | null>(null);
  const [personId, setPersonId] = useState<number | null>(null);
  const [tab, setTab] = useState('info');
  const [dlg, setDlg] = useState<React.ReactNode>(null);
  const [roleFilter, setRoleFilter] = useState('');
  const canUsers = s.can('users.manage');
  const canPeople = s.can('personnel.manage') && !!ent;
  const U = users.data || []; const PP = people.data || []; const R = roles.data || [];
  const units = org.data ? org.data.units : []; const positions = org.data ? org.data.positions : [];

  const user = mode === 'users' ? U.find((u) => u.id === userId) || U[0] || null : null;
  const personForUser = user ? PP.find((p) => p.userId === user.id) || null : null;
  const person = mode === 'personnel' ? PP.find((p) => p.id === personId) || PP[0] || null : personForUser;
  const shownUser = mode === 'users' ? user : person && person.userId ? U.find((u) => u.id === person.userId) || null : null;
  const reloadAll = async () => { await Promise.all([users.reload(), people.reload(), org.reload()]); };

  // ---- dialogs ----
  const roleOptions = R.filter((r) => r.active).map((r) => ({ value: String(r.id), label: r.name }));
  const addUser = (linkPerson?: Person) => setDlg(<FormDialog title="Add User" icon="userPlus" wide fields={[
    { key: 'username', label: 'Account (username)', required: true, hint: '3-64 characters: letters, digits, _ . -' }, { key: 'displayName', label: 'Display name', required: true },
    { key: 'email', label: 'Email' }, { key: 'password', label: 'Initial password', type: 'password', required: true, hint: 'Must meet the Eagle Engine password policy' },
    { key: 'mustChangePassword', label: 'Change password at first sign-in', type: 'checkbox' }, { key: 'roleIds', label: 'Roles', type: 'multi', options: roleOptions }
  ]} initial={{ mustChangePassword: true, roleIds: [], displayName: linkPerson ? linkPerson.name : '', email: linkPerson ? linkPerson.email : '' }} onClose={() => setDlg(null)} submitLabel="Create User"
    onSubmit={async (v) => {
      const r = await post<{ id: number }>('/users', Object.assign({}, v, { roleIds: (v.roleIds || []).map(Number) }));
      if (linkPerson) await put('/personnel/' + linkPerson.id, personBody(linkPerson, { userId: r.id }));
      s.toast('User ' + v.username + ' created', 'success'); await reloadAll(); setMode('users'); setUserId(r.id);
    }} />);
  const personFields = (creating: boolean): FieldDef[] => [
    { key: 'employeeNo', label: 'Employee no.', required: true, disabled: !creating }, { key: 'name', label: 'Full name', required: true },
    { key: 'unitId', label: 'Department', type: 'select', placeholder: '(none)', options: units.map((u) => ({ value: u.id, label: u.name })) },
    { key: 'positionId', label: 'Position', type: 'select', placeholder: '(none)', options: positions.map((p) => ({ value: p.id, label: p.name })) },
    { key: 'userId', label: 'User account', type: 'select', placeholder: '(no account)', options: U.filter((u) => !PP.some((p) => p.userId === u.id && (!person || p.id !== person.id || creating))).map((u) => ({ value: u.id, label: u.username + ' - ' + u.displayName })) },
    { key: 'employmentType', label: 'Employment type', type: 'select', options: EMPLOYMENT }, { key: 'hireDate', label: 'Hire date', type: 'date' },
    { key: 'status', label: 'Status', type: 'select', options: ['active', 'leave', 'left'] }, { key: 'phone', label: 'Contact phone' }, { key: 'email', label: 'Email' },
    { key: 'notes', label: 'Notes', type: 'textarea' }
  ];
  const addPerson = (forUser?: UserRow) => ent && setDlg(<FormDialog title="Add Personnel" icon="idcard" wide fields={personFields(true)}
    initial={{ employmentType: 'full-time', status: 'active', userId: forUser ? forUser.id : '', name: forUser ? forUser.displayName : '', email: forUser ? forUser.email : '' }} onClose={() => setDlg(null)} submitLabel="Add"
    onSubmit={async (v) => { const p = await post<Person>('/personnel', Object.assign({}, v, { enterpriseId: ent.id })); s.toast('Personnel ' + p.employeeNo + ' added', 'success'); await reloadAll(); if (!forUser) { setMode('personnel'); setPersonId(p.id); } }} />);
  const editPerson = (p: Person) => setDlg(<FormDialog title={'Edit ' + p.name} icon="edit" wide fields={personFields(false)} initial={personBody(p, {})} onClose={() => setDlg(null)}
    onSubmit={async (v) => { await put('/personnel/' + p.id, v); s.toast('Personnel record updated', 'success'); await reloadAll(); }} />);
  const deletePerson = (p: Person) => setDlg(<ConfirmDialog title={'Delete ' + p.name} danger confirmLabel="Delete" message={<>The personnel record {p.employeeNo} is deleted. A linked user account is kept.</>}
    onClose={() => setDlg(null)} onConfirm={async () => { await del('/personnel/' + p.id); s.toast('Personnel record deleted', 'success'); setPersonId(null); await reloadAll(); }} />);
  const editUser = (u: UserRow) => setDlg(<FormDialog title={'Edit ' + u.username} icon="edit" fields={[{ key: 'displayName', label: 'Display name', required: true }, { key: 'email', label: 'Email' }]}
    initial={{ displayName: u.displayName, email: u.email }} onClose={() => setDlg(null)}
    onSubmit={async (v) => { await put('/users/' + u.id, { displayName: v.displayName, email: v.email, roleIds: u.roles.map((r) => r.id) }); s.toast('User ' + u.username + ' updated', 'success'); await users.reload(); }} />);
  const changePassword = (u: UserRow) => setDlg(<FormDialog title={'Change password of ' + u.username} icon="key" fields={[{ key: 'password', label: 'New password', type: 'password', required: true }, { key: 'repeat', label: 'Repeat password', type: 'password', required: true }]}
    intro={<div className="note-box" style={{ marginBottom: 12 }}>The user's sessions end and the new password must be changed at the next sign-in.</div>}
    onClose={() => setDlg(null)} submitLabel="Change Password"
    onSubmit={async (v) => { if (v.password !== v.repeat) throw new Error('The passwords do not match'); await post('/users/' + u.id + '/reset-password', { password: v.password }); s.toast('Password of ' + u.username + ' changed', 'success'); await users.reload(); }} />);
  const setActive = (u: UserRow, on: boolean) => run(on ? 'Activate' : 'Deactivate', async () => { await post('/users/' + u.id + '/' + (on ? 'activate' : 'deactivate')); await users.reload(); }, 'User ' + u.username + (on ? ' activated' : ' deactivated'));

  useEffect(() => {
    consumeArg(s.arg, 'newUser', () => { if (canUsers) addUser(); });
    consumeArg(s.arg, 'assign', () => { setMode('users'); setTab('access'); });
  }, [s.arg, R.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const importCsv = async () => {
    if (!ent) return;
    const f = await bridge.openFile({ filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (!f.opened || !f.content) return;
    const rows = parseCsv(f.content);
    if (!rows.length) { s.toast('The file has no data rows', 'error'); return; }
    const missing = ['employeeNo', 'name'].filter((c) => !(c in rows[0]));
    if (missing.length) { s.toast('The CSV needs the columns: ' + CSV_COLS.join(', '), 'error'); return; }
    await run('Import personnel', async () => { const r = await post<{ created: number; updated: number }>('/personnel/import', { enterpriseId: ent.id, rows }); await reloadAll(); s.toast('Imported ' + f.name + ': ' + r.created + ' created, ' + r.updated + ' updated', 'success'); });
  };
  const exportCsv = () => run('Export', async () => {
    const r = await saveText('personnel-' + (ent ? ent.code : 'all') + '.csv', toCsv(PP.map((p) => ({ employeeNo: p.employeeNo, name: p.name, department: p.unitName, position: p.positionName, username: p.username, employmentType: p.employmentType, hireDate: p.hireDate, phone: p.phone, email: p.email, status: p.status, notes: p.notes })), CSV_COLS), 'csv');
    if (r.saved) s.toast('Exported ' + PP.length + ' personnel records to ' + r.path, 'success');
  });

  const deptCount = units.filter((u) => u.unit_type === 'department' || u.unit_type === 'team').length;
  const filteredUsers = roleFilter ? U.filter((u) => u.roles.some((r) => String(r.id) === roleFilter)) : U;
  return (
    <div className="page">
      <PageHead icon="users" title="Users & Personnel Management" subtitle="Manage user accounts, personnel profiles, positions and employment information">
        <Btn kind="primary" icon="plus" disabled={!canUsers} onClick={() => addUser()}>Add User</Btn>
        <Btn kind="primary" icon="plus" disabled={!canPeople} onClick={() => addPerson()} title={ent ? '' : 'Register an enterprise first'}>Add Personnel</Btn>
        <Btn icon="download" disabled={!canPeople} onClick={importCsv} title={'CSV columns: ' + CSV_COLS.join(', ')}>Import</Btn>
        <Btn icon="upload" disabled={!PP.length} onClick={exportCsv}>Export</Btn>
      </PageHead>
      {users.error ? <ErrorBox error={users.error} /> : null}
      <Kpis items={[
        { icon: 'users', label: 'Total Users', value: U.length, color: 'blue' }, { icon: 'user', label: 'Total Personnel', value: PP.length, color: 'cyan' },
        { icon: 'sitemap', label: 'Departments', value: deptCount, color: 'purple' }, { icon: 'shield', label: 'Roles', value: R.length, color: 'purple' },
        { icon: 'users', label: 'Active', value: U.filter((u) => u.active).length, color: 'green' }, { icon: 'clock', label: 'Disabled', value: U.filter((u) => !u.active).length, color: 'slate' }
      ]} />
      <div className="split" style={{ gridTemplateColumns: '390px minmax(0, 1fr)' }}>
        {mode === 'users' ? (
          <ListPanel items={filteredUsers} placeholder="Search user (ID, name, account)..." selectedId={user ? user.id : null} idOf={(u) => u.id} onSelect={(u) => setUserId(u.id)} pageSize={6}
            header={<ModeSwitch mode={mode} setMode={setMode} />}
            filters={<select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)}><option value="">All roles</option>{R.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>}
            match={(u, q) => (u.username + ' ' + u.displayName + ' ' + (u.email || '') + ' u' + u.id).toLowerCase().indexOf(q) >= 0}
            render={(u) => <><span className="avatar">{initials(u.displayName)}</span><div className="li-text"><b><span className="dim small">{'u' + String(u.id).padStart(4, '0')}</span> {u.displayName}</b><span>{u.roles.map((r) => r.name).join(', ') || 'No role'}</span></div><div className="li-right"><Badge status={!u.active ? 'disabled' : u.locked ? 'locked' : 'active'} /></div></>} />
        ) : (
          <ListPanel items={PP} placeholder="Search personnel (no., name, account)..." selectedId={person ? person.id : null} idOf={(p) => p.id} onSelect={(p) => setPersonId(p.id)} pageSize={6}
            header={<ModeSwitch mode={mode} setMode={setMode} />}
            match={(p, q) => (p.employeeNo + ' ' + p.name + ' ' + (p.username || '') + ' ' + (p.unitName || '')).toLowerCase().indexOf(q) >= 0}
            render={(p) => <><span className="avatar">{initials(p.name)}</span><div className="li-text"><b><span className="dim small">{p.employeeNo}</span> {p.name}</b><span>{p.positionName || p.unitName || '-'}</span></div><div className="li-right"><Badge status={p.status} /></div></>} />
        )}
        {mode === 'users' && !user ? <Panel><Empty>{users.loading ? 'Loading...' : 'No users.'}</Empty></Panel> : mode === 'personnel' && !person ? <Panel><Empty icon="idcard">{!ent ? 'Register an enterprise to record personnel.' : 'No personnel records yet. Use Add Personnel or Import.'}</Empty></Panel> : (
          <div className="col">
            <Tabs value={tab} onChange={setTab} tabs={[{ id: 'info', label: 'User Information', icon: 'user' }, { id: 'profile', label: 'Personnel Profile', icon: 'idcard' }, { id: 'assign', label: 'Assignments', icon: 'layers' }, { id: 'access', label: 'Access & Roles', icon: 'shield' }, { id: 'rows', label: 'Row Access', icon: 'filter' }, { id: 'activity', label: 'Activity', icon: 'history' }]} />
            <Panel className="flush">
              <div className="hero">
                <span className="avatar big">{initials(shownUser ? shownUser.displayName : person ? person.name : '?')}</span>
                <div className="grow">
                  <h2 style={{ marginBottom: 10 }}>{shownUser ? shownUser.displayName : person!.name}<Badge status={shownUser ? (!shownUser.active ? 'disabled' : shownUser.locked ? 'locked' : 'active') : person!.status} /></h2>
                  <InfoRows rows={[['User ID', shownUser ? 'u' + String(shownUser.id).padStart(4, '0') : 'No user account'], ['Account', shownUser ? shownUser.username : '-'], ['Department', person ? person.unitName : '-'], ['Position', person ? person.positionName : '-']]} />
                </div>
                {shownUser && canUsers ? <Btn kind="primary" icon="edit" onClick={() => editUser(shownUser)}>Edit</Btn> : person && canPeople ? <Btn kind="primary" icon="edit" onClick={() => editPerson(person)}>Edit</Btn> : null}
              </div>
            </Panel>
            {tab === 'info' || tab === 'profile' ? (
              <div className="grid2" style={{ flex: 1 }}>
                <Panel title="Account Settings" icon="gear">
                  {!shownUser ? <Empty icon="user">This person has no user account.{canUsers && person ? <><br /><Btn small icon="userPlus" onClick={() => addUser(person)}>Create account</Btn></> : null}</Empty> : (
                    <div className="info-rows" style={{ gridTemplateColumns: '150px 1fr', alignItems: 'center', rowGap: 16 }}>
                      <span>Account Status</span><div className="row gap"><Toggle value={shownUser.active} disabled={!canUsers || shownUser.id === s.user.id} onValue={(v) => setActive(shownUser, v)} /><span className="dim">{shownUser.active ? 'Active' : 'Disabled'}</span></div>
                      <span>Login Type</span><select disabled value="password"><option value="password">Password</option></select>
                      <span>Password</span><div><Btn icon="key" disabled={!canUsers} onClick={() => changePassword(shownUser)}>Change Password</Btn>{shownUser.mustChangePassword ? <div className="dim small mt">Must be changed at next sign-in</div> : null}</div>
                      <span>Sign-in lock</span><div className="row gap">{shownUser.locked ? <><Badge status="locked" /><Btn small icon="lock" disabled={!canUsers} onClick={() => run('Unlock', async () => { await post('/users/' + shownUser.id + '/unlock'); await users.reload(); }, shownUser.username + ' unlocked')}>Unlock</Btn></> : <span className="dim">Not locked</span>}</div>
                      <span>Two-step sign-in</span><div className="row gap">{shownUser.mfaEnabled ? <><Badge status="active">On</Badge><Btn small icon="x" disabled={!canUsers || shownUser.id === s.user.id} title={shownUser.id === s.user.id ? 'Change your own in File › My account' : undefined} onClick={() => window.confirm('Turn off two-step sign-in of ' + shownUser.username + '? Use it when the phone and the recovery codes are lost; the user sets it up again.') && run('Turn off two-step sign-in', async () => { await del('/users/' + shownUser.id + '/mfa'); await users.reload(); }, 'Two-step sign-in of ' + shownUser.username + ' turned off')}>Turn off</Btn></> : <span className="dim">Off · the user turns it on in My account</span>}</div>
                      <span>Last sign-in</span><span>{shownUser.lastLoginAt ? fmtTime(shownUser.lastLoginAt) + ' (' + (shownUser.lastLoginIp || '-') + ')' : 'Never'}{shownUser.online ? '  · online now' : ''}</span>
                    </div>
                  )}
                </Panel>
                <Panel title="Personnel Information" icon="idcard" actions={person && canPeople ? <><Btn small icon="edit" onClick={() => editPerson(person)}>Edit</Btn><Btn small icon="trash" onClick={() => deletePerson(person)} /></> : null}>
                  {!person ? <Empty icon="idcard">{shownUser ? 'No personnel record is linked to ' + shownUser.username + '.' : ''}{canPeople && shownUser ? <><br /><Btn small icon="plus" onClick={() => addPerson(shownUser)}>Add personnel record</Btn></> : !ent ? ' Register an enterprise first.' : null}</Empty> : (
                    <InfoRows rows={[['Employee No.', person.employeeNo], ['Employment Type', label(person.employmentType)], ['Hire Date', fmtDate(person.hireDate)], ['Contact Phone', person.phone], ['Email', person.email], ['Status', label(person.status)], ...(tab === 'profile' ? [['Enterprise', person.enterpriseCode], ['Notes', person.notes]] as [string, any][] : [])]} />
                  )}
                </Panel>
              </div>
            ) : tab === 'assign' ? (
              <Panel title="Assignments" icon="layers" style={{ flex: 1 }} actions={person && canPeople ? <Btn small icon="edit" onClick={() => editPerson(person)}>Change assignment</Btn> : null}>
                {!person ? <Empty>No personnel record, so no department or position is assigned.</Empty> : (
                  <InfoRows wide rows={[['Enterprise', ent ? ent.name + ' (' + ent.code + ')' : person.enterpriseCode], ['Department', person.unitName], ['Position', person.positionName], ['User account', person.username], ['Employment', label(person.employmentType)], ['Status', label(person.status)]]} />
                )}
              </Panel>
            ) : tab === 'access' ? (
              <AccessRoles user={shownUser} roles={R} canEdit={canUsers} onSaved={users.reload} />
            ) : tab === 'rows' ? (
              <RowAccess user={shownUser} canEdit={canUsers} />
            ) : (
              <Activity username={shownUser ? shownUser.username : null} />
            )}
          </div>
        )}
      </div>
      {dlg}
    </div>
  );
}

function personBody(p: Person, patch: Record<string, any>) {
  return Object.assign({ employeeNo: p.employeeNo, name: p.name, unitId: p.unitId === null ? '' : p.unitId, positionId: p.positionId === null ? '' : p.positionId, userId: p.userId === null ? '' : p.userId,
    employmentType: p.employmentType, hireDate: p.hireDate, status: p.status, phone: p.phone, email: p.email, notes: p.notes }, patch);
}

function ModeSwitch({ mode, setMode }: { mode: string; setMode(m: 'users' | 'personnel'): void }) {
  return (
    <div className="tabs" style={{ marginBottom: 12 }}>
      <button className={mode === 'users' ? 'on' : ''} onClick={() => setMode('users')}><Icon name="users" size={18} />Users</button>
      <button className={mode === 'personnel' ? 'on' : ''} onClick={() => setMode('personnel')}><Icon name="idcard" size={18} />Personnel</button>
    </div>
  );
}

function AccessRoles({ user, roles, canEdit, onSaved }: { user: UserRow | null; roles: Role[]; canEdit: boolean; onSaved(): Promise<void> }) {
  const s = useSession();
  const { run, busy } = useAction();
  const [ids, setIds] = useState<number[]>([]);
  useEffect(() => { setIds(user ? user.roles.map((r) => r.id) : []); }, [user]);
  const effective = useMemo(() => { const set = new Set<string>(); roles.filter((r) => ids.indexOf(r.id) >= 0 && r.active).forEach((r) => r.permissions.forEach((p) => set.add(p))); return Array.from(set).sort(); }, [ids, roles]);
  if (!user) return <Panel style={{ flex: 1 }}><Empty icon="shield">No user account to assign roles to.</Empty></Panel>;
  const changed = JSON.stringify(ids.slice().sort()) !== JSON.stringify(user.roles.map((r) => r.id).sort());
  const self = user.id === s.user.id;
  return (
    <div className="grid2" style={{ flex: 1 }}>
      <Panel title={'Assigned Roles (' + ids.length + ')'} icon="shield" actions={canEdit ? <Btn kind="primary" icon="save" disabled={!changed || self} busy={busy !== null} onClick={() => run('Assign roles', async () => { await put('/users/' + user.id, { displayName: user.displayName, email: user.email, roleIds: ids }); await onSaved(); }, 'Roles of ' + user.username + ' saved')}>Save Roles</Btn> : null}>
        {self ? <div className="note-box" style={{ marginBottom: 8 }}>You cannot change your own roles.</div> : null}
        {user.groups && user.groups.length ? <div className="note-box user-groups-note" style={{ marginBottom: 8 }}>Also holds the roles of the user groups: {user.groups.map((g) => g.name).join(', ')} (Administer › User Groups).</div> : null}
        <div className="tree scroll">
          {roles.map((r) => (
            <label key={r.id} className="tree-row" style={{ cursor: canEdit && !self ? 'pointer' : 'default' }}>
              <input type="checkbox" checked={ids.indexOf(r.id) >= 0} disabled={!canEdit || self} onChange={(e) => setIds(e.target.checked ? ids.concat([r.id]) : ids.filter((x) => x !== r.id))} />
              <span className="grow">{r.name}</span>{!r.active ? <Badge status="disabled" /> : null}<span className="cnt">{r.permissions.length} permissions</span>
            </label>
          ))}
        </div>
      </Panel>
      <Panel title={'Effective Permissions (' + effective.length + ')'} icon="key">
        <div className="scroll" style={{ maxHeight: 300 }}>{effective.map((p) => <div key={p} className="mono small" style={{ padding: '2px 0' }}>{p}</div>)}{!effective.length ? <span className="dim">No permissions.</span> : null}</div>
      </Panel>
    </div>
  );
}

function Activity({ username }: { username: string | null }) {
  const s = useSession();
  const a = useLoad(() => (username && s.can('audit.view') ? get<{ items: any[] }>('/logs/audit' + qs({ user: username, limit: 50 })).then((r) => r.items) : Promise.resolve(null)), [username]);
  return (
    <Panel title="Recent Activity" icon="history" style={{ flex: 1 }}>
      {!username ? <Empty>No user account.</Empty> : !s.can('audit.view') ? <Empty icon="lock">Viewing activity needs audit.view.</Empty> : !a.data ? <Loading /> : (
        <table className="table"><thead><tr><th>Time</th><th>Action</th><th>Object</th><th>IP</th><th>Result</th></tr></thead>
          <tbody>{a.data.map((x) => <tr key={x.id}><td>{fmtTime(x.ts)}</td><td>{actionLabel(x.action)}</td><td>{x.resourceId || '-'}</td><td>{x.ip || '-'}</td><td><Badge status={x.outcome} /></td></tr>)}
            {!a.data.length ? <tr><td colSpan={5} className="dim">No recorded activity.</td></tr> : null}</tbody></table>
      )}
    </Panel>
  );
}
