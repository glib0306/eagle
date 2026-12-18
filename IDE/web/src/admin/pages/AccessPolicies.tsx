// Access policies (attribute-based access, organisation isolation): rows of business tables limited by an attribute of
// the user, such as their enterprise or unit. Eagle Engine applies them everywhere data is read or changed.
import React, { useState } from 'react';
import { del, get, post, put } from '../api';
import { Icon } from '@shared/icons';
import { useSession } from '../store';
import { Badge, Btn, ConfirmDialog, Empty, ErrorBox, FieldDef, FormDialog, InfoRows, NoAccess, PageHead, Panel, useLoad } from '@shared/ui';

interface Policy { id: number; name: string; description: string; roles: string[]; tables: string[]; column: string; attribute: string; enabled: boolean; updatedBy: string | null; updatedAt: string }
interface Explain { username: string; roles: string[]; exempt: boolean; attributes: Record<string, any>; restrictions: { policy: string; column: string; values: string[]; tables: string[] }[] }

const ATTR_LABEL: Record<string, string> = {
  username: 'User name', enterprise: 'Enterprise (code)', enterprise_id: 'Enterprise (number)', org_unit: 'Unit (code)',
  org_unit_tree: 'Unit and the units below it', position: 'Position (code)', employee_no: 'Employee number'
};

export default function AccessPolicies() {
  const s = useSession();
  const [dlg, setDlg] = useState<React.ReactNode>(null);
  const [who, setWho] = useState('');
  const [ex, setEx] = useState<Explain | null>(null);
  const [exErr, setExErr] = useState<string | null>(null);
  const list = useLoad(() => get<{ items: Policy[]; attributes: string[] }>('/access-policies'), []);
  const roles = useLoad(() => get<{ items: { code: string; name: string }[] }>('/roles').then((r) => r.items), []);
  const users = useLoad(() => get<{ items: { username: string; active: boolean }[] }>('/users').then((r) => r.items.filter((u) => u.active).map((u) => u.username)), []);
  if (!s.can('users.view')) return <div className="page"><NoAccess perm="users.view" /></div>;
  const canEdit = s.can('security.manage');
  const attrs = list.data ? list.data.attributes : Object.keys(ATTR_LABEL);

  const edit = (p: Policy | null, preset?: Partial<Policy>) => {
    const init = p || Object.assign({ name: '', description: '', roles: [], tables: [], column: '', attribute: 'enterprise', enabled: true }, preset || {});
    const fields: FieldDef[] = [
      { key: 'name', label: 'Name', required: true },
      { key: 'column', label: 'Column of the rows', required: true, hint: 'e.g. enterprise, unit, created_by' },
      { key: 'attribute', label: 'Must equal the user\'s', type: 'select', options: attrs.map((a) => ({ value: a, label: ATTR_LABEL[a] || a })) },
      { key: 'roles', label: 'For users with the roles', type: 'multi', options: (roles.data || []).map((r) => ({ value: r.code, label: r.name })), hint: 'None chosen: every user (system administrators are never limited)' },
      { key: 'tables', label: 'Tables', placeholder: 'every table with the column', hint: 'Business tables, separated by commas' },
      { key: 'description', label: 'Description', type: 'textarea', wide: true },
      { key: 'enabled', label: 'Enabled', type: 'checkbox' }
    ];
    setDlg(
      <FormDialog title={p ? 'Edit Access Policy' : 'New Access Policy'} icon="lock" wide onClose={() => setDlg(null)} submitLabel={p ? 'Save' : 'Create'}
        initial={{ name: init.name, column: init.column, attribute: init.attribute, roles: init.roles, tables: (init.tables || []).join(', '), description: init.description, enabled: init.enabled !== false }}
        intro={<div className="note-box" style={{ marginBottom: 12 }}><Icon name="info" size={14} /> Rows whose column does not equal the user's attribute are hidden and cannot be written. A user without the attribute (no Personnel record or unit) sees none of the rows the policy covers.</div>}
        fields={fields}
        onSubmit={async (v) => {
          const body = { name: String(v.name || '').trim(), column: String(v.column || '').trim(), attribute: v.attribute, roles: v.roles || [], tables: String(v.tables || '').split(',').map((x) => x.trim()).filter(Boolean), description: v.description || '', enabled: !!v.enabled };
          if (p) await put('/access-policies/' + p.id, body); else await post('/access-policies', body);
          s.toast('Access policy ' + body.name + ' saved', 'success'); list.reload(); setEx(null);
        }} />);
  };
  const remove = (p: Policy) => setDlg(
    <ConfirmDialog title="Delete Access Policy" danger confirmLabel="Delete" onClose={() => setDlg(null)} message={<>The policy <b>{p.name}</b> is deleted; its rows are visible again to the users it limited.</>}
      onConfirm={async () => { await del('/access-policies/' + p.id); s.toast('Access policy deleted', 'success'); list.reload(); setEx(null); }} />);
  const explain = async () => {
    setExErr(null); setEx(null);
    try { setEx(await get<Explain>('/access-policies/explain?username=' + encodeURIComponent(who))); } catch (e: any) { setExErr(e.message || String(e)); }
  };

  const items = list.data ? list.data.items : [];
  return (
    <div className="page">
      <PageHead icon="lock" title="Access Policies" subtitle="Attribute-based access and organisation isolation for business data">
        <Btn kind="primary" icon="plus" disabled={!canEdit} onClick={() => edit(null)}>New Policy</Btn>
        <Btn icon="layers" disabled={!canEdit || items.some((x) => x.column === 'enterprise' && x.attribute === 'enterprise')} title="Each user sees only the rows of their own enterprise (column enterprise)"
          onClick={() => edit(null, { name: 'Enterprise isolation', column: 'enterprise', attribute: 'enterprise', description: 'Each user sees and changes only the rows of their own enterprise.' })}>Isolate Enterprises</Btn>
      </PageHead>
      <Panel title="Policies" icon="lock">
        {list.error ? <ErrorBox error={list.error} /> : !list.data ? null : !items.length ? <Empty icon="lock">No access policies. Users see the rows their roles and row access allow.</Empty> : (
          <table className="table compact">
            <thead><tr><th>Name</th><th>Rule</th><th>Users</th><th>Tables</th><th>Status</th><th /></tr></thead>
            <tbody>{items.map((p) => (
              <tr key={p.id}>
                <td><b>{p.name}</b>{p.description ? <div className="dim small">{p.description}</div> : null}</td>
                <td><span className="mono">{p.column}</span> = {ATTR_LABEL[p.attribute] || p.attribute}</td>
                <td>{p.roles.length ? p.roles.join(', ') : 'Everyone'}</td>
                <td>{p.tables.length ? p.tables.join(', ') : 'Every table with the column'}</td>
                <td><Badge status={p.enabled ? 'success' : 'disabled'}>{p.enabled ? 'Enabled' : 'Off'}</Badge></td>
                <td className="row gap">
                  <Btn small icon="edit" title="Edit" disabled={!canEdit} onClick={() => edit(p)} />
                  <Btn small icon="trash" kind="danger" title="Delete" disabled={!canEdit} onClick={() => remove(p)} />
                </td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </Panel>
      <Panel title="What a User Sees" icon="user">
        <div className="row gap">
          <select value={who} onChange={(e) => setWho(e.target.value)} style={{ maxWidth: 260 }}><option value="">(choose a user)</option>{(users.data || []).map((u) => <option key={u} value={u}>{u}</option>)}</select>
          <Btn icon="search" disabled={!who} onClick={explain}>Show</Btn>
        </div>
        {exErr ? <ErrorBox error={exErr} /> : null}
        {ex ? (
          <div className="mt">
            <InfoRows rows={[
              ['Roles', ex.roles.join(', ') || '-'],
              ['Enterprise', ex.attributes.enterprise || <span className="dim">none (no Personnel record)</span>],
              ['Unit', ex.attributes.org_unit || <span className="dim">none</span>],
              ['Units below', (ex.attributes.org_unit_tree || []).join(', ') || '-'],
              ['Limited by', ex.exempt ? 'Nothing: system administrators are not limited by policies' : ex.restrictions.length ? ex.restrictions.map((r) => r.policy + ': ' + r.column + ' in (' + (r.values.join(', ') || 'no value: no rows') + ')').join('; ') : 'No policy applies']
            ]} />
          </div>
        ) : null}
      </Panel>
      {dlg}
    </div>
  );
}
