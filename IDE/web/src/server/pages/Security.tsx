// System & Security: overview, users and roles, permission matrix, sessions, security policy and license.
import { useEffect, useState } from 'react';
import { api, del, download, post, put, useData } from '../api';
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
  { id: 'scans', label: 'Security Scans', icon: 'search' },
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
      {tab === 'scans' && <Scans />}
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
  const rl = useData<any>('/security/rate-limits');
  const tlsSt = useData<any>('/security/tls');
  const [tl, setTl] = useState<any>(null);
  const [sec, setSec] = useState<any>(null);
  const [nets, setNets] = useState('');
  const [disc, setDisc] = useState<any>({ enabled: false, port: 46109 });
  const discSt = useData<any>('/security/discovery');
  useEffect(() => { if (d.data) { setSec(Object.assign({}, d.data.security)); setNets(d.data.network.allowedNetworks.join('\n')); setDisc(Object.assign({ enabled: false, port: 46109 }, d.data.network.discovery || {})); setTl(Object.assign({ enabled: false, port: 46443, certFile: '', keyFile: '', requireForRemote: false }, d.data.network.tls || {})); } }, [d.data]);
  if (!sec) return <Panel><div className="empty">{d.error || 'Loading…'}</div></Panel>;
  const ro = !s.can('security.manage');
  const set = (k: string, v: any) => setSec(Object.assign({}, sec, { [k]: v }));
  const lim = Object.assign({ enabled: true, perIpPerMinute: 1200, perUserPerMinute: 600, authPerMinute: 20, burst: 200, exemptLocal: true }, sec.rateLimit || {});
  const setLim = (k: string, v: any) => set('rateLimit', Object.assign({}, lim, { [k]: v }));
  const save = async () => {
    const body = {
      security: { sessionTimeoutMin: Number(sec.sessionTimeoutMin), maxLoginAttempts: Number(sec.maxLoginAttempts), lockoutMinutes: Number(sec.lockoutMinutes), passwordMinLength: Number(sec.passwordMinLength), ideLocalSignIn: !!sec.ideLocalSignIn, ideLocalUser: String(sec.ideLocalUser || ''), requireComplexPasswords: !!sec.requireComplexPasswords,
        rateLimit: { enabled: !!lim.enabled, exemptLocal: !!lim.exemptLocal, perIpPerMinute: Number(lim.perIpPerMinute), perUserPerMinute: Number(lim.perUserPerMinute), authPerMinute: Number(lim.authPerMinute), burst: Number(lim.burst) } },
      network: { allowedNetworks: nets.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean), discovery: { enabled: !!disc.enabled, port: Number(disc.port) }, tls: tl ? { enabled: !!tl.enabled, port: Number(tl.port), certFile: String(tl.certFile || '').trim(), keyFile: String(tl.keyFile || '').trim(), requireForRemote: !!tl.requireForRemote } : undefined }
    };
    try { const r = await ui.run(() => put('/security/policy', body), 'Security policy saved'); if (r.restartRequired) ui.toast('yellow', 'Restart required'); d.reload(); rl.reload(); setTimeout(discSt.reload, 500); } catch (e) { /* shown */ }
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
        <div className="option-row discovery-row"><span>Network discovery: IDEs on the allowed networks find Eagle Engine without typing its address (they learn its name, version and ports, nothing else)</span><Toggle checked={!!disc.enabled} disabled={ro} onChange={(v) => setDisc(Object.assign({}, disc, { enabled: v }))} /></div>
        {disc.enabled ? <Field label="Discovery port (UDP)" hint="The IDE asks on 46109; change it only when another program uses that port"><input type="number" min={1} max={65535} disabled={ro} value={disc.port} onChange={(e) => setDisc(Object.assign({}, disc, { port: e.target.value }))} /></Field> : null}
        {discSt.data ? <div className="dim small discovery-status">{discSt.data.listening ? 'Answering on UDP port ' + discSt.data.port + ' · ' + discSt.data.answered + ' answer(s) given' : discSt.data.error ? 'Not running: ' + discSt.data.error : discSt.data.enabled ? 'On, but Eagle Engine listens on this computer only' : 'Off'}</div> : null}
        <Button kind="primary" icon="check" disabled={ro} onClick={save}>Save Policy</Button>
        <div className="kv small"><div>Bind address</div><div>{d.data.network.bindAddress}</div><div>CORS origins</div><div>{d.data.network.corsOrigins.join(', ')}</div></div>
      </Panel>
      {tl ? <Panel title="Encrypted Connections (TLS)" icon="lock" actions={<Button kind="primary" icon="check" disabled={ro} onClick={save}>Save Policy</Button>}>
        <div className="option-row"><span>HTTPS for the REST API, the App Runtime and downloads (restart Eagle Engine after a change)</span><Toggle checked={!!tl.enabled} disabled={ro} onChange={(v) => setTl(Object.assign({}, tl, { enabled: v }))} /></div>
        <Field label="HTTPS port"><input type="number" min={1} max={65535} disabled={ro} value={tl.port} onChange={(e) => setTl(Object.assign({}, tl, { port: e.target.value }))} /></Field>
        <Field label="Certificate file (PEM)" hint="Empty: Eagle Engine makes a certificate for this computer's names and addresses"><input disabled={ro} value={tl.certFile} placeholder="(made by Eagle Engine)" onChange={(e) => setTl(Object.assign({}, tl, { certFile: e.target.value }))} /></Field>
        <Field label="Key file (PEM)"><input disabled={ro} value={tl.keyFile} placeholder="(made by Eagle Engine)" onChange={(e) => setTl(Object.assign({}, tl, { keyFile: e.target.value }))} /></Field>
        <div className="option-row"><span>Other computers must use HTTPS (plain HTTP only on this computer)</span><Toggle checked={!!tl.requireForRemote} disabled={ro || !tl.enabled} onChange={(v) => setTl(Object.assign({}, tl, { requireForRemote: v }))} /></div>
        {tlsSt.data ? (
          <div className="kv small mt">
            <div>Status</div><div>{tlsSt.data.listening ? 'Listening on port ' + tlsSt.data.port : tlsSt.data.error ? 'Not running: ' + tlsSt.data.error : tlsSt.data.enabled ? 'Enabled: restart Eagle Engine to start HTTPS' : 'Off'}</div>
            {tlsSt.data.fingerprint ? <><div>Certificate</div><div>{tlsSt.data.source === 'self-signed' ? 'Made by Eagle Engine' : 'From the files'}{tlsSt.data.validUntil ? ', valid until ' + dt(tlsSt.data.validUntil) : ''}</div></> : null}
            {tlsSt.data.names ? <><div>Names</div><div>{tlsSt.data.names.concat(tlsSt.data.addresses || []).join(', ')}</div></> : null}
            {tlsSt.data.fingerprint ? <><div>SHA-256 fingerprint</div><div className="mono" style={{ wordBreak: 'break-all' }}>{tlsSt.data.fingerprint}</div></> : null}
          </div>
        ) : null}
        {tlsSt.data && tlsSt.data.listening ? <Button icon="download" onClick={() => download('/security/tls/certificate')}>Download Certificate</Button> : null}
      </Panel> : null}
      <Panel title="API Rate Limits" icon="gauge" actions={<Button kind="primary" icon="check" disabled={ro} onClick={save}>Save Policy</Button>}>
        <div className="option-row"><span>Limit API requests (over the limit: HTTP 429 with Retry-After)</span><Toggle checked={!!lim.enabled} disabled={ro} onChange={(v) => setLim('enabled', v)} /></div>
        <div className="option-row"><span>No limits for this computer (the IDE and local services)</span><Toggle checked={!!lim.exemptLocal} disabled={ro || !lim.enabled} onChange={(v) => setLim('exemptLocal', v)} /></div>
        <Field label="Requests a minute per user" hint="Signed-in requests; each user has a limit of their own."><input type="number" min={10} disabled={ro || !lim.enabled} value={lim.perUserPerMinute} onChange={(e) => setLim('perUserPerMinute', e.target.value)} /></Field>
        <Field label="Requests a minute per address" hint="Every request from one computer, signed in or not."><input type="number" min={10} disabled={ro || !lim.enabled} value={lim.perIpPerMinute} onChange={(e) => setLim('perIpPerMinute', e.target.value)} /></Field>
        <Field label="Sign-in requests a minute per address" hint="Sign-in, two-step codes and first setup."><input type="number" min={1} disabled={ro || !lim.enabled} value={lim.authPerMinute} onChange={(e) => setLim('authPerMinute', e.target.value)} /></Field>
        <Field label="Burst" hint="Requests allowed at once before the per-minute rate applies."><input type="number" min={1} disabled={ro || !lim.enabled} value={lim.burst} onChange={(e) => setLim('burst', e.target.value)} /></Field>
        {rl.data ? (
          <>
            <div className="kv small"><div>Refused since start</div><div>{rl.data.refused}</div><div>Since</div><div>{new Date(rl.data.since).toLocaleString()}</div><div>Clients tracked</div><div>{rl.data.clients}</div></div>
            {rl.data.throttled.length ? (
              <table className="table compact mt"><thead><tr><th>Client</th><th className="num">Refused</th><th className="num">Per minute</th><th>Last request</th></tr></thead>
                <tbody>{rl.data.throttled.map((x: any) => <tr key={x.key}><td className="mono">{x.key}</td><td className="num">{x.refused}</td><td className="num">{x.perMinute}</td><td>{new Date(x.lastAt).toLocaleTimeString()}</td></tr>)}</tbody></table>
            ) : <div className="dim small mt">No client was refused in the last 10 minutes.</div>}
            <Button icon="refresh" onClick={() => rl.reload()}>Refresh</Button>
          </>
        ) : rl.error ? <div className="dim small">{rl.error}</div> : null}
      </Panel>
      <EncryptionPanel ro={ro} />
      <DirectoryPanel ro={ro} />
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

// Sign-in through a local directory (LDAP / Active Directory): address, where users are found, the service account,
// directory groups mapped to roles, and a check of a name and password.
function DirectoryPanel({ ro }: { ro: boolean }) {
  const ui = useUi();
  const s = useSession();
  const st = useData<any>('/security/directory');
  const roles = useData<any>('/roles');
  const [f, setF] = useState<any>(null);
  const [pw, setPw] = useState('');
  const [tu, setTu] = useState(''); const [tp, setTp] = useState('');
  const [test, setTest] = useState<any>(null);
  useEffect(() => { if (st.data && !f) setF(Object.assign({}, st.data, { groupRoles: (st.data.groupRoles || []).slice() })); }, [st.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const can = !ro && s.can('settings.manage');
  const set = (k: string, v: any) => setF(Object.assign({}, f, { [k]: v }));
  const save = async () => {
    const body = { enabled: !!f.enabled, url: String(f.url || '').trim(), baseDn: String(f.baseDn || '').trim(), bindDn: String(f.bindDn || '').trim(), userAttribute: String(f.userAttribute || 'uid').trim(),
      autoCreate: !!f.autoCreate, verifyTls: !!f.verifyTls, groupRoles: (f.groupRoles || []).filter((m: any) => String(m.group || '').trim() && m.role).map((m: any) => ({ group: String(m.group).trim(), role: m.role })) };
    try { await ui.run(() => put('/settings', { security: { directory: body } }), 'Directory sign-in saved'); setF(null); st.reload(); } catch (e) { /* shown */ }
  };
  const savePw = async () => { try { await ui.run(() => put('/security/directory/password', { password: pw }), pw ? 'Service account password saved' : 'Service account password removed'); setPw(''); st.reload(); } catch (e) { /* shown */ } };
  const runTest = async () => { try { setTest(await ui.run(() => post('/security/directory/test', { username: tu, password: tp }))); } catch (e) { /* shown */ } };
  const roleList: any[] = roles.data ? roles.data.items.filter((r: any) => r.code !== 'system_admin') : [];
  return (
    <Panel title="Directory Sign-in (LDAP)" icon="users" actions={f ? <Button kind="primary" icon="save" disabled={!can} onClick={save}>Save</Button> : null}>
      <div className="dim small">Users of a directory on this computer or the local network (OpenLDAP, Active Directory) sign in with their directory password, which Eagle IIMS never stores. Local accounts, such as the administrators, keep their own passwords.</div>
      {f ? <div className="dir-form">
        <div className="option-row"><span>Sign in through the directory</span><Toggle checked={!!f.enabled} disabled={!can} onChange={(v) => set('enabled', v)} /></div>
        {st.data && st.data.problem ? <div className="note-box small warn">{st.data.problem}</div> : null}
        <div className="form-grid">
          <Field label="Directory address" hint="ldap://192.168.1.10:389 or ldaps://...:636"><input className="dir-url" disabled={!can} value={f.url || ''} onChange={(e) => set('url', e.target.value)} /></Field>
          <Field label="Users below (base DN)" hint="e.g. ou=people,dc=plant,dc=local"><input className="dir-base" disabled={!can} value={f.baseDn || ''} onChange={(e) => set('baseDn', e.target.value)} /></Field>
          <Field label="Name attribute" hint="uid (OpenLDAP) or sAMAccountName (Active Directory)"><input className="dir-attr" disabled={!can} value={f.userAttribute || ''} onChange={(e) => set('userAttribute', e.target.value)} /></Field>
          <Field label="Service account (bind DN)" hint="Empty: the directory is searched without signing in"><input className="dir-bind" disabled={!can} value={f.bindDn || ''} onChange={(e) => set('bindDn', e.target.value)} /></Field>
        </div>
        <div className="row gap"><Field label={'Service account password' + (st.data && st.data.bindPassword ? ' (saved)' : '')}><input type="password" className="dir-pw" disabled={!can} value={pw} onChange={(e) => setPw(e.target.value)} /></Field><Button icon="key" disabled={!can} onClick={savePw}>{pw ? 'Save password' : 'Remove password'}</Button></div>
        <div className="option-row"><span>Create the account of a directory user at the first sign-in</span><Toggle checked={!!f.autoCreate} disabled={!can} onChange={(v) => set('autoCreate', v)} /></div>
        <div className="option-row"><span>Check the certificate of the directory (ldaps)</span><Toggle checked={!!f.verifyTls} disabled={!can} onChange={(v) => set('verifyTls', v)} /></div>
        <h4>Directory groups and roles</h4>
        <div className="dim small">At each sign-in the roles of a directory user become the roles of their groups. With no rows here, their roles are set in Administer › Users. A group never gives System Administrator.</div>
        <table className="table compact mt dir-groups"><thead><tr><th>Group (DN)</th><th>Role</th><th /></tr></thead><tbody>
          {(f.groupRoles || []).map((m: any, i: number) => (
            <tr key={i}><td><input disabled={!can} value={m.group} onChange={(e) => set('groupRoles', f.groupRoles.map((x: any, j: number) => (j === i ? Object.assign({}, x, { group: e.target.value }) : x)))} /></td>
              <td><select disabled={!can} value={m.role} onChange={(e) => set('groupRoles', f.groupRoles.map((x: any, j: number) => (j === i ? Object.assign({}, x, { role: e.target.value }) : x)))}><option value="">(choose)</option>{roleList.map((r: any) => <option key={r.code} value={r.code}>{r.name}</option>)}</select></td>
              <td><Button small icon="trash" kind="ghost" disabled={!can} onClick={() => set('groupRoles', f.groupRoles.filter((_: any, j: number) => j !== i))} /></td></tr>))}
          {!(f.groupRoles || []).length ? <tr><td colSpan={3} className="dim">No group mapped.</td></tr> : null}
        </tbody></table>
        <Button small icon="plus" disabled={!can} onClick={() => set('groupRoles', (f.groupRoles || []).concat([{ group: '', role: '' }]))}>Add group</Button>
        <h4>Check a user</h4>
        <div className="row gap dir-test"><Field label="Name"><input className="dir-test-user" value={tu} onChange={(e) => setTu(e.target.value)} /></Field><Field label="Password"><input type="password" className="dir-test-pw" value={tp} onChange={(e) => setTp(e.target.value)} /></Field><Button icon="check" disabled={!can || !tu || !tp} onClick={runTest}>Check</Button></div>
        {test ? (test.ok ? <div className="note-box small dir-result ok"><b>{test.name}</b> · {test.dn}{test.email ? ' · ' + test.email : ''}<br />Groups: {test.groups.length ? test.groups.join('; ') : '(none)'}<br />Roles: {test.roles === null ? 'set in Eagle IIMS' : test.roles.length ? test.roles.join(', ') : '(none)'}</div>
          : <div className="note-box small warn dir-result">{test.error}</div>) : null}
      </div> : <div className="dim small">{st.error || 'Loading…'}</div>}
    </Panel>
  );
}

// Encryption at rest and key management: data keys sealed with this installation's master key, rotation, encrypting
// existing values again, and the content of documents.
// Security scans (SRS 12.4): installed packages against an imported advisory database, and the code people wrote.
const SEV_TONE: Record<string, string> = { critical: 'red', high: 'red', moderate: 'yellow', medium: 'yellow', low: 'gray', info: 'gray' };
function Scans() {
  const ui = useUi();
  const s = useSession();
  const d = useData<any>('/security/scan');
  const ro = !s.can('security.manage');
  const [busy, setBusy] = useState(false);
  const last = d.data ? d.data.last : null;
  const runScan = async () => { setBusy(true); try { await ui.run(() => post('/security/scan', {}), 'Scan finished'); d.reload(); } catch (e) { /* shown */ } finally { setBusy(false); } };
  const importFile = (f: File | null) => {
    if (!f) return;
    const rd = new FileReader();
    rd.onload = async () => { try { const r = await ui.run(() => api<any>('PUT', '/security/advisories?source=' + encodeURIComponent(f.name), String(rd.result || ''), { text: true }), 'Advisory database imported'); ui.toast('green', r.count + ' advisories'); d.reload(); } catch (e) { /* shown */ } };
    rd.readAsText(f);
  };
  const sev = (x: string) => <Badge tone={(SEV_TONE[x] || 'gray') as any}>{x}</Badge>;
  return (
    <div className="grid g1 scans">
      <Panel title="Dependency and Code Scan" icon="search" actions={<>
        <label className={'btn' + (ro ? ' disabled' : '')} title="An npm bulk advisory file, or a list of { package, vulnerable, severity, id, title }">
          <Icon name="upload" size={15} /> Import Advisory Database<input type="file" accept=".json,application/json" style={{ display: 'none' }} disabled={ro} onChange={(e) => { importFile(e.target.files ? e.target.files[0] : null); e.target.value = ''; }} />
        </label>
        <Button kind="primary" icon="play" disabled={ro || busy} onClick={runScan}>{busy ? 'Scanning…' : 'Scan Now'}</Button></>}>
        <div className="dim small">Without the internet: the Node.js packages Eagle Engine runs on are matched against an advisory database imported from a file (e.g. exported where the internet is allowed), and every Business Script and plugin handler is checked for risky code. It also runs by itself every Sunday.</div>
        {d.data ? <div className="kv small mt">
          <div>Advisory database</div><div>{d.data.advisories.count ? num(d.data.advisories.count) + ' advisories · imported ' + dt(d.data.advisories.importedAt) + (d.data.advisories.source ? ' from ' + d.data.advisories.source : '') : 'none imported yet: the dependency scan lists the packages only'}</div>
          <div>Last scan</div><div>{last ? dt(last.at) + ' by ' + last.by + ' · ' + num(last.dependencies.packages) + ' packages, ' + num(last.code.checked.scripts) + ' scripts, ' + num(last.code.checked.plugins) + ' plugins' : 'never'}</div>
        </div> : null}
      </Panel>
      {last ? <Panel title={'Vulnerable packages (' + last.dependencies.items.length + ')'} icon="package">
        {!last.dependencies.items.length ? <div className="dim small">{last.dependencies.advisories.count ? 'No installed package matches an advisory.' : 'Import an advisory database to check the packages.'}</div> : (
          <table className="table compact dep-findings"><thead><tr><th>Package</th><th>Installed</th><th>Severity</th><th>Advisory</th><th>Vulnerable</th><th>Fixed in</th></tr></thead>
            <tbody>{last.dependencies.items.map((f: any, i: number) => <tr key={i}><td className="mono">{f.package}</td><td className="mono">{f.version}</td><td>{sev(f.severity)}</td><td>{f.id ? <b>{f.id} </b> : null}{f.title}</td><td className="mono small">{f.vulnerable}</td><td className="mono small">{f.fixed || '–'}</td></tr>)}</tbody></table>
        )}
      </Panel> : null}
      {last ? <Panel title={'Code findings (' + last.code.items.length + ')'} icon="code">
        {!last.code.items.length ? <div className="dim small">No risky code found in the scripts and plugins.</div> : (
          <table className="table compact code-findings"><thead><tr><th>Where</th><th>Line</th><th>Severity</th><th>Finding</th><th>Code</th></tr></thead>
            <tbody>{last.code.items.map((f: any, i: number) => <tr key={i}><td>{f.kind === 'script' ? 'Script ' : 'Plugin '}<b className="mono">{f.ref}</b></td><td className="num">{f.line || '–'}</td><td>{sev(f.severity)}</td><td>{f.text}</td><td className="mono small">{f.snippet}</td></tr>)}</tbody></table>
        )}
      </Panel> : null}
    </div>
  );
}

function EncryptionPanel({ ro }: { ro: boolean }) {
  const ui = useUi();
  const s = useSession();
  const st = useData<any>('/security/encryption');
  const x = st.data;
  const rotate = async () => { try { await ui.run(() => post('/security/encryption/rotate', {}), 'New data key made; older values stay readable'); st.reload(); } catch (e) { /* shown */ } };
  const reencrypt = async () => { try { const r = await ui.run(() => post('/security/encryption/reencrypt', {}), 'Data encrypted with the active key'); ui.toast('green', r.values + ' values, ' + r.chunks + ' document chunks'); st.reload(); } catch (e) { /* shown */ } };
  const setDocs = async (v: boolean) => { try { await ui.run(() => put('/settings', { security: { encryptDocuments: v } }), v ? 'New documents are stored encrypted' : 'New documents are stored plain'); st.reload(); } catch (e) { /* shown */ } };
  return (
    <Panel title="Encryption at Rest" icon="key" actions={<><Button icon="refresh" disabled={ro} onClick={rotate}>Rotate Key</Button><Button kind="primary" icon="lock" disabled={ro} onClick={reencrypt}>Encrypt Again</Button></>}>
      <div className="dim small">Text columns marked Encrypted in a data model, and documents when turned on below, are stored with AES-256-GCM. The data keys are sealed with this installation's master key (in its secrets file, outside BizDB): keep that file with the backups.</div>
      {x ? <>
        <div className="option-row"><span>Store the content of documents encrypted</span><Toggle checked={!!x.documents.encrypt} disabled={ro || !s.can('settings.manage')} onChange={setDocs} /></div>
        <div className="kv small"><div>Documents</div><div>{num(x.documents.encrypted)} of {num(x.documents.chunks)} stored parts encrypted</div></div>
        <table className="table compact mt enc-keys"><thead><tr><th>Key</th><th>Status</th><th>Fingerprint</th><th className="num">Values</th><th>Made</th></tr></thead>
          <tbody>{x.keys.map((k: any) => <tr key={k.id}><td>#{k.id}</td><td>{k.status === 'active' ? <Badge tone="green">active</Badge> : <Badge tone="gray">retired</Badge>}{!k.readable ? <Badge tone="red">cannot be opened</Badge> : null}</td><td className="mono">{k.fingerprint}</td><td className="num">{num(k.values)}</td><td>{dt(k.createdAt)}{k.createdBy ? ' · ' + k.createdBy : ''}</td></tr>)}
            {!x.keys.length ? <tr><td colSpan={5} className="dim">No key yet: one is made when the first value is encrypted.</td></tr> : null}</tbody></table>
        <table className="table compact mt enc-columns"><thead><tr><th>Encrypted column</th><th className="num">Values</th><th className="num">Encrypted</th></tr></thead>
          <tbody>{x.columns.map((c: any) => <tr key={c.table + '.' + c.column}><td className="mono">{c.table}.{c.column}</td><td className="num">{num(c.values)}</td><td className="num">{num(c.encrypted)}</td></tr>)}
            {!x.columns.length ? <tr><td colSpan={3} className="dim">No column is encrypted. Mark text columns Encrypted in Develop › Database.</td></tr> : null}</tbody></table>
      </> : <div className="dim small">{st.error || 'Loading…'}</div>}
    </Panel>
  );
}
