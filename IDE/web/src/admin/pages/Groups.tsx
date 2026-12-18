// User Groups: a group gives its roles to each of its members (in addition to the roles given to the user), and
// messages can be sent to all its members. Eagle Engine applies the rules of giving roles: only roles whose
// permissions you hold, never your own roles, and a group giving System Administrator only by a System Administrator.
import React, { useMemo, useState } from 'react';
import { del, get, post, put, Role, UserRow } from '../api';
import { Icon } from '@shared/icons';
import { useSession } from '../store';
import { Badge, Btn, ConfirmDialog, Empty, ErrorBox, FormDialog, Kpis, ListPanel, PageHead, Panel, useAction, useLoad } from '@shared/ui';

export interface UserGroup {
  id: number; code: string; name: string; description: string; createdBy: string | null; createdAt: string; updatedAt: string;
  roles: { id: number; code: string; name: string }[]; members: { id: number; username: string; displayName: string; active: boolean }[];
}

export default function Groups() {
  const s = useSession();
  const { run, busy } = useAction();
  const groups = useLoad(() => get<{ items: UserGroup[] }>('/user-groups').then((r) => r.items), []);
  const roles = useLoad(() => get<{ items: Role[] }>('/roles').then((r) => r.items), []);
  const users = useLoad(() => get<{ items: UserRow[] }>('/users').then((r) => r.items), []);
  const [selId, setSelId] = useState<number | null>(null);
  const [dlg, setDlg] = useState<React.ReactNode>(null);
  const [draft, setDraft] = useState<{ id: number; roleIds: number[]; memberIds: number[] } | null>(null);
  const [userQ, setUserQ] = useState('');
  const G = groups.data || []; const R = roles.data || []; const U = users.data || [];
  const sel = G.find((g) => g.id === selId) || G[0] || null;
  const canManage = s.can('users.manage');
  const cur = sel ? (draft && draft.id === sel.id ? draft : { id: sel.id, roleIds: sel.roles.map((r) => r.id), memberIds: sel.members.map((m) => m.id) }) : null;
  const dirty = !!sel && !!draft && draft.id === sel.id &&
    (JSON.stringify(draft.roleIds.slice().sort()) !== JSON.stringify(sel.roles.map((r) => r.id).sort()) || JSON.stringify(draft.memberIds.slice().sort()) !== JSON.stringify(sel.members.map((m) => m.id).sort()));
  const perms = useMemo(() => { const set = new Set<string>(); if (cur) R.filter((r) => cur.roleIds.indexOf(r.id) >= 0 && r.active).forEach((r) => r.permissions.forEach((p) => set.add(p))); return Array.from(set).sort(); }, [cur && cur.roleIds.join(','), R]);
  const toggle = (key: 'roleIds' | 'memberIds', id: number, on: boolean) => cur && setDraft(Object.assign({}, cur, { [key]: on ? cur[key].concat([id]) : cur[key].filter((x) => x !== id) }));
  const reload = async () => { await groups.reload(); setDraft(null); };

  const fields = (creating: boolean) => [
    { key: 'code', label: 'Group code', required: true, disabled: !creating, hint: 'letters, digits and _ . - (messages: group:<code>)' }, { key: 'name', label: 'Group name', required: true },
    { key: 'description', label: 'Description', type: 'textarea' as const }
  ];
  const add = () => setDlg(<FormDialog title="Add User Group" icon="users" fields={fields(true)} initial={{}} onClose={() => setDlg(null)} submitLabel="Add Group"
    onSubmit={async (v) => { const r = await post<{ id: number }>('/user-groups', Object.assign({}, v, { roleIds: [], memberIds: [] })); s.toast('User group ' + v.name + ' created', 'success'); await reload(); setSelId(r.id); }} />);
  const edit = () => sel && setDlg(<FormDialog title={'Edit ' + sel.name} icon="edit" fields={fields(false)} initial={{ code: sel.code, name: sel.name, description: sel.description }} onClose={() => setDlg(null)}
    onSubmit={async (v) => { await put('/user-groups/' + sel.id, { name: v.name, description: v.description, roleIds: sel.roles.map((r) => r.id), memberIds: sel.members.map((m) => m.id) }); s.toast('User group updated', 'success'); await reload(); }} />);
  const remove = () => sel && setDlg(<ConfirmDialog title={'Delete user group ' + sel.name} danger confirmLabel="Delete"
    message={<>Delete <b>{sel.name}</b>? Its {sel.members.length} member(s) lose the roles they hold only through this group.</>}
    onClose={() => setDlg(null)} onConfirm={async () => { await del('/user-groups/' + sel.id); s.toast('User group deleted', 'success'); setSelId(null); await reload(); }} />);
  const save = () => sel && cur && run('Save group', async () => { await put('/user-groups/' + sel.id, { name: sel.name, description: sel.description, roleIds: cur.roleIds, memberIds: cur.memberIds }); await reload(); await users.reload(); }, 'Roles and members of ' + sel.name + ' saved');
  const shownUsers = U.filter((u) => !userQ || (u.username + ' ' + u.displayName).toLowerCase().indexOf(userQ.toLowerCase()) >= 0);

  return (
    <div className="page groups-page">
      <PageHead icon="users" title="User Groups" subtitle="Give roles to many users at once; send messages to a whole group">
        <Btn kind="primary" icon="plus" disabled={!canManage} onClick={add}>Add Group</Btn>
        <Btn icon="edit" disabled={!canManage || !sel} onClick={edit}>Edit</Btn>
        <Btn icon="trash" disabled={!canManage || !sel} onClick={remove}>Delete</Btn>
      </PageHead>
      {groups.error ? <ErrorBox error={groups.error} /> : null}
      <Kpis items={[
        { icon: 'users', label: 'Groups', value: G.length, color: 'blue' },
        { icon: 'user', label: 'Users in groups', value: new Set(G.reduce((a: number[], g) => a.concat(g.members.map((m) => m.id)), [])).size, color: 'green' },
        { icon: 'shield', label: 'Roles given by groups', value: new Set(G.reduce((a: number[], g) => a.concat(g.roles.map((r) => r.id)), [])).size, color: 'purple' }
      ]} />
      <div className="split" style={{ gridTemplateColumns: '360px minmax(0, 1fr)' }}>
        <ListPanel title="Groups" icon="users" items={G} placeholder="Search group..." selectedId={sel ? sel.id : null} idOf={(g) => g.id} onSelect={(g) => setSelId(g.id)} pageSize={10}
          match={(g, q) => (g.code + ' ' + g.name).toLowerCase().indexOf(q) >= 0}
          render={(g) => <><Icon name="users" size={26} /><div className="li-text"><b>{g.name}</b><span className="dim small mono">{g.code}</span></div><span className="dim small">{g.members.length} members</span></>} />
        {!sel || !cur ? <Panel><Empty icon="users">{groups.loading ? 'Loading...' : 'No user groups. A group gives its roles to each of its members.'}</Empty></Panel> : (
          <div className="col">
            {sel.description ? <div className="note-box">{sel.description}</div> : null}
            {cur.memberIds.indexOf(s.user.id) >= 0 && cur.roleIds.length ? <div className="note-box">You are a member: you cannot change the roles or the members of this group.</div> : null}
            <div className="grid2">
              <Panel title={'Roles of the group (' + cur.roleIds.length + ')'} icon="shield" actions={canManage ? <Btn kind="primary" icon="save" disabled={!dirty} busy={busy !== null} onClick={save}>Save</Btn> : null}>
                <div className="tree scroll group-roles" style={{ maxHeight: 280 }}>
                  {R.map((r) => (
                    <label key={r.id} className="tree-row">
                      <input type="checkbox" checked={cur.roleIds.indexOf(r.id) >= 0} disabled={!canManage} onChange={(e) => toggle('roleIds', r.id, e.target.checked)} />
                      <span className="grow">{r.name}</span>{!r.active ? <Badge status="disabled" /> : null}<span className="cnt">{r.permissions.length} permissions</span>
                    </label>
                  ))}
                </div>
                <div className="dim small mt">Members get {perms.length} permissions from this group.</div>
              </Panel>
              <Panel title={'Members (' + cur.memberIds.length + ')'} icon="user">
                <div className="search" style={{ marginBottom: 6 }}><Icon name="search" size={15} /><input placeholder="Search user..." value={userQ} onChange={(e) => setUserQ(e.target.value)} /></div>
                <div className="tree scroll group-members" style={{ maxHeight: 280 }}>
                  {shownUsers.map((u) => (
                    <label key={u.id} className="tree-row">
                      <input type="checkbox" checked={cur.memberIds.indexOf(u.id) >= 0} disabled={!canManage} onChange={(e) => toggle('memberIds', u.id, e.target.checked)} />
                      <span className="grow">{u.displayName} <span className="dim mono small">{u.username}</span></span>{!u.active ? <Badge status="disabled" /> : null}
                    </label>
                  ))}
                </div>
              </Panel>
            </div>
          </div>
        )}
      </div>
      {dlg}
    </div>
  );
}
