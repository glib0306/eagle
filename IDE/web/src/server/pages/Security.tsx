// System & Security: overview, users and roles, permission matrix, sessions, security policy and license.
import { useEffect, useState } from 'react';
import { del, post, put, useData } from '../api';
import { ago, dt, num } from '../format';
import { Icon } from '@shared/icons';
import { ResourceGauges } from '../charts';
import { Badge, Button, Field, Modal, PageHeader, Panel, StatCard, StatusBadge, StatusPill, Table, Tabs, Toggle, useUi } from '../ui';
import { useSession, hashTab } from '../session';

const TABS = [
  { id: 'overview', label: 'Overview', icon: 'home' },
  { id: 'users', label: 'Users & Roles', icon: 'users' },
  { id: 'permissions', label: 'Permissions', icon: 'key' },
  { id: 'sessions', label: 'Sessions', icon: 'network' },
  { id: 'policy', label: 'Security Policy', icon: 'lock' },
  { id: 'license', label: 'License', icon: 'file' }
];

export function Security() {
  const s = useSession();
  // Inside the IDE, users, roles, permissions and the license have their own pages: those tabs open there.
  const away = (id: string) => (s.elsewhere ? s.elsewhere['security/' + id] : undefined);
  const tabs = TABS.filter((t) => !away(t.id));
  const [tab, setTabState] = useState(() => { const t = hashTab('overview'); return away(t) || !TABS.some((x) => x.id === t) ? 'overview' : t; });
  const setTab = (t: string) => { const link = away(t); if (link) s.navigate(link); else setTabState(t); };
  const ov = useData<any>('/security/overview', { interval: 30000 });
  const ok = ov.data ? ov.data.status.every((x: any) => x.active) : false;
  return (
    <div>
      <PageHeader icon="shield" title="System & Security" subtitle="Users, roles and permissions, sessions, security policy and system protection"
        status={ov.data ? <StatusPill tone={ok ? 'green' : 'yellow'}>{ok ? 'System Secure' : 'Review Security'}</StatusPill> : null} />
      <Tabs tabs={tabs} active={tab} onChange={setTab} />
      {tab === 'overview' && <Overview d={ov.data} goto={setTab} />}
      {tab === 'users' && <Users />}
      {tab === 'permissions' && <Permissions />}
      {tab === 'sessions' && <Sessions />}
      {tab === 'policy' && <Policy />}
      {tab === 'license' && <License />}
    </div>
  );
}

function Overview({ d, goto }: { d: any; goto: (t: string) => void }) {
  if (!d) return <Panel><div className="empty">Loading…</div></Panel>;
  const r = d.resources || {};
  return (
    <>
      <div className="grid g4 mb">
        <StatCard icon="users" label="Users" value={num(d.counts.users)} sub={num(d.counts.activeUsers) + ' active'} tone="blue" onClick={() => goto('users')} />
        <StatCard icon="shield" label="Roles" value={num(d.counts.roles)} tone="purple" onClick={() => goto('users')} />
        <StatCard icon="key" label="Permissions" value={num(d.counts.permissions)} tone="green" onClick={() => goto('permissions')} />
        <StatCard icon="lock" label="Locked accounts" value={num(d.counts.lockedUsers)} sub={num(d.violations24h) + ' violations in 24 h'} tone={d.counts.lockedUsers || d.violations24h ? 'red' : 'cyan'} />
      </div>
      <div className="grid g3">
        <Panel title="System Information" icon="server">
          <table className="info-table" style={{ width: '100%' }}><tbody>
            <tr><td>Eagle Engine</td><td>{d.system.eagleEngine}</td><td className="ok"><Icon name="checkCircle" size={18} /></td></tr>
            {d.system.env.map((e: any) => <tr key={e.id}><td>{e.id === 'os' ? 'Operating system' : e.name}</td><td>{e.id === 'os' ? e.name : e.version}</td><td className={e.ok ? 'ok' : 'bad'}><Icon name={e.ok ? 'checkCircle' : 'alert'} size={18} /></td></tr>)}
          </tbody></table>
        </Panel>
        <Panel title="Security Status" icon="shield">
          {d.status.map((x: any) => (
            <div key={x.id} className="sec-row" title={x.detail}>
              <span>{x.name}<div className="dim small">{x.detail}</div></span>
              <StatusBadge status={x.active ? 'active' : 'warning'} />
            </div>
          ))}
        </Panel>
        <Panel title="System Resources" icon="cpu">
          <ResourceGauges res={r} size={110} />
        </Panel>
      </div>
    </>
  );
}

function Users() {
  const ui = useUi();
  const s = useSession();
  const users = useData<any>('/users');
  const roles = useData<any>('/roles');
  const [edit, setEdit] = useState<any>(null);
  const [roleEdit, setRoleEdit] = useState<any>(null);
  const [reset, setReset] = useState<any>(null);
  const um = s.can('users.manage');
  const act = async (u: any, a: string) => {
    if (a === 'deactivate' && !(await ui.confirm({ title: 'Deactivate user', message: 'Deactivate ' + u.username + '? Their sessions end immediately.', danger: true, confirmLabel: 'Deactivate' }))) return;
    try { await ui.run(() => post('/users/' + u.id + '/' + a), u.username + ': ' + a + ' done'); } catch (e) { /* shown */ }
    users.reload();
  };
  const removeRole = async (r: any) => {
    if (!(await ui.confirm({ title: 'Delete role', message: 'Delete role ' + r.name + '?', danger: true, confirmLabel: 'Delete' }))) return;
    try { await ui.run(() => del('/roles/' + r.id), 'Role deleted'); } catch (e) { /* shown */ }
    roles.reload();
  };
  return (
    <>
      <Panel title="Users" icon="users" className="mb" actions={<Button icon="userPlus" kind="primary" disabled={!um} onClick={() => setEdit({ roleIds: [], mustChangePassword: true })}>Add User</Button>}>
        <Table rows={users.data ? users.data.items : null}
          columns={[
            { key: 'username', label: 'Username', render: (u: any) => <span><strong>{u.username}</strong>{u.id === s.user.id && <span className="dim small"> (you)</span>}<div className="dim small">{u.email}</div></span> },
            { key: 'displayName', label: 'Name' },
            { key: 'roles', label: 'Roles', render: (u: any) => <div className="row">{u.roles.map((r: any) => <Badge key={r.id} tone={r.code === 'system_admin' ? 'red' : 'blue'}>{r.name}</Badge>)}{!u.roles.length && <span className="dim">none</span>}</div> },
            { key: 'status', label: 'Status', render: (u: any) => <div className="row"><StatusBadge status={!u.active ? 'disabled' : u.locked ? 'locked' : 'active'} />{u.online && <Badge tone="cyan">online</Badge>}{u.mustChangePassword && <Badge tone="yellow">must change password</Badge>}</div> },
            { key: 'last', label: 'Last login', render: (u: any) => u.lastLoginAt ? <span className="small">{ago(u.lastLoginAt)}<div className="dim">{u.lastLoginIp}</div></span> : 'never' },
            { key: 'a', label: '', render: (u: any) => um ? <div className="row">
              <button className="icon-btn" title="Edit" onClick={() => setEdit(Object.assign({}, u, { roleIds: u.roles.map((r: any) => r.id) }))}><Icon name="edit" size={18} /></button>
              <button className="icon-btn" title="Reset password" onClick={() => setReset(u)}><Icon name="key" size={18} /></button>
              {u.locked && <button className="icon-btn" title="Unlock" onClick={() => act(u, 'unlock')}><Icon name="lock" size={18} /></button>}
              {u.active ? <button className="icon-btn" title="Deactivate" disabled={u.id === s.user.id} onClick={() => act(u, 'deactivate')}><Icon name="power" size={18} /></button>
                : <button className="icon-btn" title="Activate" onClick={() => act(u, 'activate')}><Icon name="check" size={18} /></button>}
            </div> : null }
          ]} />
      </Panel>
      <Panel title="Roles" icon="shield" actions={<Button icon="plus" disabled={!s.can('roles.manage')} onClick={() => setRoleEdit({ code: '', name: '', description: '', permissions: [] })}>Add Role</Button>}>
        <Table rows={roles.data ? roles.data.items : null}
          columns={[
            { key: 'name', label: 'Role', render: (r: any) => <span><strong>{r.name}</strong> <span className="mono dim small">{r.code}</span><div className="dim small">{r.description}</div></span> },
            { key: 'type', label: 'Type', render: (r: any) => r.system ? <Badge tone="gray">default</Badge> : <Badge tone="purple">custom</Badge> },
            { key: 'permissions', label: 'Permissions', render: (r: any) => r.code === 'system_admin' ? 'All' : r.permissions.length },
            { key: 'users', label: 'Users', align: 'right' },
            { key: 'a', label: '', render: (r: any) => s.can('roles.manage') && r.code !== 'system_admin' ? <div className="row">
              <button className="icon-btn" title="Edit" onClick={() => setRoleEdit(r)}><Icon name="edit" size={18} /></button>
              {!r.system && <button className="icon-btn" title="Delete" onClick={() => removeRole(r)}><Icon name="trash" size={18} /></button>}
            </div> : null }
          ]} />
      </Panel>
      {edit && <UserEditor user={edit} roles={roles.data ? roles.data.items : []} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); users.reload(); roles.reload(); }} />}
      {roleEdit && <RoleEditor role={roleEdit} onClose={() => setRoleEdit(null)} onSaved={() => { setRoleEdit(null); roles.reload(); }} />}
      {reset && <ResetPassword user={reset} onClose={() => { setReset(null); users.reload(); }} />}
    </>
  );
}

function UserEditor({ user, roles, onClose, onSaved }: { user: any; roles: any[]; onClose: () => void; onSaved: () => void }) {
  const ui = useUi();
  const s = useSession();
  const [f, setF] = useState<any>(Object.assign({ username: '', displayName: '', email: '', password: '' }, user));
  const set = (k: string, v: any) => setF(Object.assign({}, f, { [k]: v }));
  const toggleRole = (id: number) => set('roleIds', f.roleIds.indexOf(id) >= 0 ? f.roleIds.filter((x: number) => x !== id) : f.roleIds.concat([id]));
  const save = async () => {
    try { await ui.run(() => (f.id ? put('/users/' + f.id, f) : post('/users', f)), 'User saved'); onSaved(); } catch (e) { /* shown */ }
  };
  const self = f.id === s.user.id;
  return (
    <Modal title={f.id ? 'Edit User ' + f.username : 'Add User'} icon="user" onClose={onClose} width={640}
      footer={<><Button kind="ghost" onClick={onClose}>Cancel</Button><Button kind="primary" onClick={save}>Save</Button></>}>
      <Field label="Username"><input disabled={!!f.id} value={f.username} onChange={(e) => set('username', e.target.value)} /></Field>
      <Field label="Display name"><input value={f.displayName} onChange={(e) => set('displayName', e.target.value)} /></Field>
      <Field label="Email"><input value={f.email || ''} onChange={(e) => set('email', e.target.value)} /></Field>
      {!f.id && <>
        <Field label="Initial password" hint="The user must change it at first sign-in."><input type="password" autoComplete="new-password" value={f.password} onChange={(e) => set('password', e.target.value)} /></Field>
        <Field label="Must change password"><Toggle checked={f.mustChangePassword !== false} onChange={(v) => set('mustChangePassword', v)} /></Field>
      </>}
      <div className="field-label" style={{ margin: '6px 0' }}>Roles {self && <span className="dim small">(you cannot change your own roles)</span>}</div>
      <div className="check-grid">
        {roles.map((r) => (
          <label key={r.id} title={r.description || ''}>
            <input type="checkbox" disabled={self || (r.code === 'system_admin' && !s.user.isSystemAdmin)} checked={f.roleIds.indexOf(r.id) >= 0} onChange={() => toggleRole(r.id)} />{r.name}
          </label>
        ))}
      </div>
      <p className="hint">You can only grant roles whose permissions you hold yourself. Only a System Administrator can grant the System Administrator role.</p>
    </Modal>
  );
}

function ResetPassword({ user, onClose }: { user: any; onClose: () => void }) {
  const ui = useUi();
  const [pw, setPw] = useState('');
  const save = async () => { try { await ui.run(() => post('/users/' + user.id + '/reset-password', { password: pw }), 'Password reset for ' + user.username); onClose(); } catch (e) { /* shown */ } };
  return (
    <Modal title={'Reset password: ' + user.username} icon="key" onClose={onClose} width={500}
      footer={<><Button kind="ghost" onClick={onClose}>Cancel</Button><Button kind="danger" disabled={!pw} onClick={save}>Reset</Button></>}>
      <p className="muted">The user's sessions end, the account is unlocked, and they must choose a new password at the next sign-in.</p>
      <Field label="Temporary password"><input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
    </Modal>
  );
}

function RoleEditor({ role, onClose, onSaved }: { role: any; onClose: () => void; onSaved: () => void }) {
  const ui = useUi();
  const s = useSession();
  const perms = useData<any>('/permissions');
  const [f, setF] = useState<any>(Object.assign({}, role, { permissions: role.permissions.slice() }));
  const toggle = (c: string) => setF(Object.assign({}, f, { permissions: f.permissions.indexOf(c) >= 0 ? f.permissions.filter((x: string) => x !== c) : f.permissions.concat([c]) }));
  const save = async () => { try { await ui.run(() => (f.id ? put('/roles/' + f.id, f) : post('/roles', f)), 'Role saved'); onSaved(); } catch (e) { /* shown */ } };
  const groups: Record<string, any[]> = {};
  ((perms.data && perms.data.items) || []).forEach((p: any) => { (groups[p.module] = groups[p.module] || []).push(p); });
  return (
    <Modal title={f.id ? 'Edit Role ' + f.name : 'Add Role'} icon="shield" onClose={onClose} width={760}
      footer={<><Button kind="ghost" onClick={onClose}>Cancel</Button><Button kind="primary" onClick={save}>Save</Button></>}>
      <Field label="Code" hint="lowercase letters, digits, _"><input className="mono" disabled={!!f.id} value={f.code} onChange={(e) => setF(Object.assign({}, f, { code: e.target.value }))} /></Field>
      <Field label="Name"><input value={f.name} onChange={(e) => setF(Object.assign({}, f, { name: e.target.value }))} /></Field>
      <Field label="Description"><input value={f.description || ''} onChange={(e) => setF(Object.assign({}, f, { description: e.target.value }))} /></Field>
      {Object.keys(groups).map((m) => (
        <div key={m}>
          <div className="perm-module">{m}</div>
          <div className="check-grid">
            {groups[m].map((p) => {
              const cannot = !s.user.isSystemAdmin && s.user.permissions.indexOf(p.code) < 0;
              return <label key={p.code} title={p.description}><input type="checkbox" disabled={cannot} checked={f.permissions.indexOf(p.code) >= 0} onChange={() => toggle(p.code)} /><span className="mono">{p.code}</span></label>;
            })}
          </div>
        </div>
      ))}
    </Modal>
  );
}

function Permissions() {
  const perms = useData<any>('/permissions');
  const roles = useData<any>('/roles');
  const rs: any[] = roles.data ? roles.data.items : [];
  return (
    <Panel title="Permission Matrix" icon="key">
      <Table compact maxHeight={640} rows={perms.data ? perms.data.items : null} rowKey={(p: any) => p.code}
        columns={[
          { key: 'code', label: 'Permission', render: (p: any) => <span><span className="mono">{p.code}</span><div className="dim small">{p.description}</div></span> }
        ].concat(rs.map((r) => ({ key: 'r' + r.id, label: r.name, align: 'center' as const, render: (p: any) => (r.code === 'system_admin' || r.permissions.indexOf(p.code) >= 0) ? <span className="ok" style={{ color: 'var(--green)' }}><Icon name="check" size={16} /></span> : <span className="dim">·</span> }))) as any} />
    </Panel>
  );
}

function Sessions() {
  const ui = useUi();
  const s = useSession();
  const list = useData<any>('/sessions', { interval: 30000 });
  const revoke = async (x: any) => {
    if (!(await ui.confirm({ title: 'End session', message: 'Sign out ' + x.username + ' (' + x.client + ' from ' + x.ip + ')?', danger: true, confirmLabel: 'End session' }))) return;
    await ui.run(() => del('/sessions/' + x.id), 'Session ended'); list.reload();
  };
  return (
    <Panel title="Active Sessions" icon="network">
      <Table rows={list.data ? list.data.items : null} empty="No active sessions"
        columns={[
          { key: 'username', label: 'User', render: (x: any) => <strong>{x.username}</strong> },
          { key: 'client', label: 'Client', render: (x: any) => <Badge tone="blue">{x.client}</Badge> },
          { key: 'ip', label: 'IP address', render: (x: any) => <span className="mono">{x.ip}</span> },
          { key: 'createdAt', label: 'Signed in', render: (x: any) => dt(x.createdAt) },
          { key: 'lastSeenAt', label: 'Last activity', render: (x: any) => ago(x.lastSeenAt) },
          { key: 'expiresAt', label: 'Expires', render: (x: any) => dt(x.expiresAt) },
          { key: 'a', label: '', render: (x: any) => s.can('users.manage') ? <Button small icon="logout" kind="danger" onClick={() => revoke(x)}>End</Button> : null }
        ]} />
    </Panel>
  );
}

function Policy() {
  const ui = useUi();
  const s = useSession();
  const d = useData<any>('/security/policy');
  const users = useData<any>('/users');
  const [sec, setSec] = useState<any>(null);
  const [nets, setNets] = useState('');
  useEffect(() => { if (d.data) { setSec(Object.assign({}, d.data.security)); setNets(d.data.network.allowedNetworks.join('\n')); } }, [d.data]);
  if (!sec) return <Panel><div className="empty">{d.error || 'Loading…'}</div></Panel>;
  const ro = !s.can('security.manage');
  const set = (k: string, v: any) => setSec(Object.assign({}, sec, { [k]: v }));
  const save = async () => {
    const body = {
      security: { sessionTimeoutMin: Number(sec.sessionTimeoutMin), maxLoginAttempts: Number(sec.maxLoginAttempts), lockoutMinutes: Number(sec.lockoutMinutes), passwordMinLength: Number(sec.passwordMinLength), ideLocalSignIn: !!sec.ideLocalSignIn, ideLocalUser: String(sec.ideLocalUser || ''), requireComplexPasswords: !!sec.requireComplexPasswords },
      network: { allowedNetworks: nets.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean) }
    };
    try { const r = await ui.run(() => put('/security/policy', body), 'Security policy saved'); if (r.restartRequired) ui.toast('yellow', 'Restart required'); d.reload(); } catch (e) { /* shown */ }
  };
  return (
    <div className="grid g2">
      <Panel title="Authentication Policy" icon="lock" actions={<Button kind="primary" icon="check" disabled={ro} onClick={save}>Save Policy</Button>}>
        <Field label="Session timeout (min)" hint="Idle sessions expire after this time."><input type="number" disabled={ro} value={sec.sessionTimeoutMin} onChange={(e) => set('sessionTimeoutMin', e.target.value)} /></Field>
        <Field label="Max login attempts" hint="Failed sign-ins before the account is locked."><input type="number" disabled={ro} value={sec.maxLoginAttempts} onChange={(e) => set('maxLoginAttempts', e.target.value)} /></Field>
        <Field label="Lockout (min)"><input type="number" disabled={ro} value={sec.lockoutMinutes} onChange={(e) => set('lockoutMinutes', e.target.value)} /></Field>
        <Field label="Password min length"><input type="number" disabled={ro} value={sec.passwordMinLength} onChange={(e) => set('passwordMinLength', e.target.value)} /></Field>
        <div className="option-row"><span>Require complex passwords (upper, lower, digit, symbol)</span><Toggle checked={!!sec.requireComplexPasswords} disabled={ro} onChange={(v) => set('requireComplexPasswords', v)} /></div>
        <div className="option-row"><span>Eagle IIMS IDE on this computer signs in without a password</span><Toggle checked={sec.ideLocalSignIn !== false} disabled={ro} onChange={(v) => set('ideLocalSignIn', v)} /></div>
        {sec.ideLocalSignIn !== false ? <Field label="Account for sign-in on this computer" hint="Its roles decide what the IDE may do. Other computers always sign in with a password.">
          <select disabled={ro} value={sec.ideLocalUser || ''} onChange={(e) => set('ideLocalUser', e.target.value)}>
            <option value="">First active system administrator</option>
            {(users.data ? users.data.items : []).filter((u: any) => u.active || u.username === sec.ideLocalUser).map((u: any) => <option key={u.id} value={u.username}>{u.username + (u.displayName ? ' · ' + u.displayName : '')}</option>)}
            {sec.ideLocalUser && !(users.data && users.data.items.some((u: any) => u.username === sec.ideLocalUser)) ? <option value={sec.ideLocalUser}>{sec.ideLocalUser}</option> : null}
          </select>
        </Field> : null}
      </Panel>
      <Panel title="Network Access" icon="network">
        <Field label="Allowed networks" wide hint="One CIDR per line. Requests from other addresses are refused. 127.0.0.0/8 is always kept so this computer cannot be locked out.">
          <textarea className="code" rows={8} disabled={ro} value={nets} onChange={(e) => setNets(e.target.value)} />
        </Field>
        <div className="kv small"><div>Bind address</div><div>{d.data.network.bindAddress}</div><div>CORS origins</div><div>{d.data.network.corsOrigins.join(', ')}</div></div>
      </Panel>
    </div>
  );
}

function License() {
  const d = useData<any>('/installation');
  const l = d.data;
  return (
    <Panel title="License & Installation" icon="file">
      {!l ? <div className="empty">{d.error || 'Loading…'}</div> : <>
        <div className="kv mb">
          <div>Product</div><div><strong>{l.product}</strong></div>
          <div>Version</div><div>{l.version}</div>
          <div>Server ID</div><div>{l.serverId}</div>
          <div>Installation ID</div><div className="mono">{l.installationId || '—'}</div>
          <div>Installed</div><div>{dt(l.installedAt)}</div>
          <div>Host</div><div>{l.host}</div>
          <div>Usage</div><div>{num(l.usage.activeUsers)} active users · {num(l.usage.devices)} devices</div>
          <div>License</div><div>{l.license}</div>
        </div>
        <div className="field-label">Third-party components</div>
        <ul>{l.thirdParty.map((t: string) => <li key={t}>{t}</li>)}</ul>
      </>}
    </Panel>
  );
}


