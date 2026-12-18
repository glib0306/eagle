// Organization & Departments (mockup 49): organization tree of the current enterprise, organization chart,
// departments, positions and statistics. Units are organizations, companies, business units, divisions, departments,
// teams, branches, locations, warehouses and projects.
import React, { useEffect, useMemo, useState } from 'react';
import { del, get, OrgUnit, Position, post, put } from '../api';
import { Icon } from '@shared/icons';
import { useSession } from '../store';
import { Badge, Btn, ConfirmDialog, Empty, ErrorBox, FieldDef, FormDialog, InfoRows, label, Loading, PageHead, Panel, Tabs, useLoad } from '@shared/ui';
import { consumeArg } from './Dashboard';

const UNIT_TYPES = ['organization', 'company', 'business_unit', 'division', 'department', 'team', 'branch', 'location', 'warehouse', 'project'];
const UNIT_ICONS: Record<string, string> = { organization: 'building', company: 'building', business_unit: 'layers', division: 'factory', team: 'users', branch: 'sitemap', location: 'map', warehouse: 'boxes', project: 'folder' };
const unitIcon = (t: string) => UNIT_ICONS[t] || 'folder';
const plural = (t: string) => { const l = label(t); return /y$/.test(l) ? l.slice(0, -1) + 'ies' : /(ch|sh|s)$/.test(l) ? l + 'es' : l + 's'; };

export default function Organization() {
  const s = useSession();
  const ent = s.enterprise;
  const org = useLoad(() => (ent ? get<{ enterprise: any; units: OrgUnit[]; positions: Position[] }>('/enterprises/' + ent.id + '/org') : Promise.resolve(null)), [ent ? ent.id : 0]);
  const [selId, setSelId] = useState<number | null>(null);
  const [open, setOpen] = useState<Record<number, boolean>>({});
  const [tab, setTab] = useState('chart');
  const [dlg, setDlg] = useState<React.ReactNode>(null);
  const canManage = s.can('enterprise.manage');
  const units = org.data ? org.data.units : [];
  const positions = org.data ? org.data.positions : [];
  const sel = units.find((u) => u.id === selId) || null;
  const kids = useMemo(() => { const m = new Map<number | null, OrgUnit[]>(); units.forEach((u) => { const k = u.parent_id; if (!m.has(k)) m.set(k, []); m.get(k)!.push(u); }); return m; }, [units]);
  const childrenOf = (id: number | null) => kids.get(id) || [];
  const isOpen = (id: number) => open[id] !== false;
  const descendants = (id: number): number[] => childrenOf(id).reduce((a: number[], c) => a.concat([c.id], descendants(c.id)), []);
  const reload = async () => { await org.reload(); await s.reloadEnterprises(); };

  const unitFields = (creating: boolean, selfId?: number): FieldDef[] => {
    const banned = selfId ? [selfId].concat(descendants(selfId)) : [];
    return [
      { key: 'code', label: 'Unit code', required: true, disabled: !creating, hint: 'Letters, digits, _ . - ; unique in the enterprise' },
      { key: 'name', label: 'Name', required: true },
      { key: 'type', label: 'Unit type', type: 'select', options: UNIT_TYPES.map((t) => ({ value: t, label: label(t) })) },
      { key: 'parentId', label: 'Parent unit', type: 'select', placeholder: '(top level)', options: units.filter((u) => banned.indexOf(u.id) < 0).map((u) => ({ value: u.id, label: u.name + ' (' + u.code + ')' })) },
      { key: 'manager', label: 'Manager' },
      { key: 'sortOrder', label: 'Sort order', type: 'number' },
      { key: 'status', label: 'Status', type: 'select', options: ['active', 'inactive'] },
      { key: 'description', label: 'Description', type: 'textarea' }
    ];
  };
  const addUnit = (type: string) => ent && setDlg(<FormDialog title={type === 'organization' ? 'Add Organization' : 'Add Department'} icon="sitemap" wide fields={unitFields(true)}
    initial={{ type, parentId: type === 'organization' ? '' : sel ? sel.id : '', status: 'active', sortOrder: 0 }} onClose={() => setDlg(null)} submitLabel="Add"
    onSubmit={async (v) => { const r = await post<{ id: number }>('/org-units', Object.assign({}, v, { enterpriseId: ent.id })); s.toast(v.name + ' added', 'success'); await reload(); setSelId(r.id); }} />);
  useEffect(() => { consumeArg(s.arg, 'newOrg', () => { if (canManage && ent) addUnit('organization'); }); }, [s.arg, ent]); // eslint-disable-line react-hooks/exhaustive-deps
  const body = (u: OrgUnit) => ({ name: u.name, type: u.unit_type, parentId: u.parent_id === null ? '' : u.parent_id, manager: u.manager, sortOrder: u.sort_order, status: u.status, description: u.description, code: u.code });
  const editUnit = () => sel && setDlg(<FormDialog title={'Edit ' + sel.name} icon="edit" wide fields={unitFields(false, sel.id)} initial={body(sel)} onClose={() => setDlg(null)}
    onSubmit={async (v) => { await put('/org-units/' + sel.id, v); s.toast(sel.name + ' updated', 'success'); await reload(); }} />);
  const moveUnit = () => sel && setDlg(<FormDialog title={'Move ' + sel.name} icon="move" fields={[unitFields(false, sel.id)[3]]} initial={{ parentId: sel.parent_id === null ? '' : sel.parent_id }} onClose={() => setDlg(null)} submitLabel="Move"
    onSubmit={async (v) => { await put('/org-units/' + sel.id, Object.assign(body(sel), { parentId: v.parentId })); s.toast(sel.name + ' moved', 'success'); await reload(); }} />);
  const deleteUnit = () => sel && setDlg(<ConfirmDialog title={'Delete ' + sel.name} danger confirmLabel="Delete" message={<>Delete <b>{sel.name}</b> ({sel.code})? Units that still have sub-units or personnel cannot be deleted; positions of the unit become unassigned.</>}
    onClose={() => setDlg(null)} onConfirm={async () => { await del('/org-units/' + sel.id); s.toast(sel.name + ' deleted', 'success'); setSelId(null); await reload(); }} />);

  const posFields = (creating: boolean): FieldDef[] => [
    { key: 'code', label: 'Position code', required: true, disabled: !creating }, { key: 'name', label: 'Position name', required: true },
    { key: 'unitId', label: 'Department', type: 'select', placeholder: '(any department)', options: units.map((u) => ({ value: u.id, label: u.name })) },
    { key: 'description', label: 'Description', type: 'textarea' }
  ];
  const addPos = () => ent && setDlg(<FormDialog title="Add Position" icon="idcard" fields={posFields(true)} initial={{ unitId: sel ? sel.id : '' }} onClose={() => setDlg(null)} submitLabel="Add"
    onSubmit={async (v) => { await post('/positions', Object.assign({}, v, { enterpriseId: ent.id })); s.toast('Position ' + v.name + ' added', 'success'); await reload(); }} />);
  const editPos = (p: Position) => setDlg(<FormDialog title={'Edit position ' + p.name} icon="edit" fields={posFields(false)} initial={{ code: p.code, name: p.name, unitId: p.org_unit_id === null ? '' : p.org_unit_id, description: p.description }} onClose={() => setDlg(null)}
    onSubmit={async (v) => { await put('/positions/' + p.id, v); s.toast('Position updated', 'success'); await reload(); }} />);
  const delPos = (p: Position) => setDlg(<ConfirmDialog title={'Delete position ' + p.name} danger confirmLabel="Delete" message={'Positions held by personnel cannot be deleted. ' + p.people + ' person(s) hold this position.'}
    onClose={() => setDlg(null)} onConfirm={async () => { await del('/positions/' + p.id); s.toast('Position deleted', 'success'); await reload(); }} />);

  if (!ent) return (
    <div className="page"><PageHead icon="sitemap" title="Organization & Departments" subtitle="Maintain enterprise structure, departments, and hierarchy" />
      <Panel><Empty icon="building">No enterprise is registered yet. <button className="link" onClick={() => s.go('enterprise', { action: 'new' })}>Register an enterprise</button> first.</Empty></Panel></div>
  );

  const tree = (parent: number | null, depth: number): React.ReactNode => childrenOf(parent).map((u) => {
    const c = childrenOf(u.id);
    return (
      <React.Fragment key={u.id}>
        <div className={'tree-row' + (selId === u.id ? ' on' : '')} style={{ paddingLeft: 10 + depth * 24 }} onClick={() => setSelId(u.id)}>
          <span className="tw" onClick={(e) => { e.stopPropagation(); setOpen(Object.assign({}, open, { [u.id]: !isOpen(u.id) })); }}>{c.length ? <Icon name={isOpen(u.id) ? 'chevronDown' : 'chevronRight'} size={14} /> : null}</span>
          <Icon name={unitIcon(u.unit_type)} size={20} /><span className="grow ellipsis">{u.name}</span>{u.status !== 'active' ? <Badge status="inactive" /> : null}
        </div>
        {c.length && isOpen(u.id) ? tree(u.id, depth + 1) : null}
      </React.Fragment>
    );
  });
  const chart = (u: OrgUnit): React.ReactNode => {
    const c = childrenOf(u.id);
    return (
      <div className="oc-node">
        <div className={'oc-box ' + u.unit_type + (selId === u.id ? ' on' : '')} onClick={() => setSelId(u.id)}><Icon name={unitIcon(u.unit_type)} size={18} />{u.name}</div>
        {c.length ? <div className="oc-children">{c.map((x) => <div key={x.id} className="oc-child">{chart(x)}</div>)}</div> : null}
      </div>
    );
  };
  const depts = units.filter((u) => u.unit_type === 'department' || u.unit_type === 'team');
  const totalPeople = units.reduce((a, u) => a + Number(u.people), 0);
  const parentName = (id: number | null) => { const p = units.find((u) => u.id === id); return p ? p.name : '-'; };

  return (
    <div className="page">
      <PageHead icon="sitemap" title="Organization & Departments" subtitle="Maintain enterprise structure, departments, and hierarchy">
        <Btn kind="primary" icon="plus" disabled={!canManage} onClick={() => addUnit('organization')}>Add Organization</Btn>
        <Btn kind="primary" icon="plus" disabled={!canManage} onClick={() => addUnit('department')}>Add Department</Btn>
        <Btn icon="edit" disabled={!canManage || !sel} onClick={editUnit}>Edit</Btn>
        <Btn icon="move" disabled={!canManage || !sel} onClick={moveUnit}>Move</Btn>
        <Btn icon="trash" disabled={!canManage || !sel} onClick={deleteUnit}>Delete</Btn>
      </PageHead>
      {org.error ? <ErrorBox error={org.error} /> : null}
      <div className="split" style={{ gridTemplateColumns: '360px minmax(0, 1fr)' }}>
        <Panel>
          <label className="field" style={{ marginBottom: 10 }}>
            <select value={ent.id} onChange={(e) => { s.setEnterprise(Number(e.target.value)); setSelId(null); }}>{s.enterprises.map((e) => <option key={e.id} value={e.id}>Enterprise : {e.name}</option>)}</select>
          </label>
          <div className={'tree-row' + (selId === null ? ' on' : '')} onClick={() => setSelId(null)}><Icon name="building" size={20} /><b className="grow">{ent.name}</b><Icon name="chevronDown" size={14} /></div>
          <div className="tree scroll" style={{ flex: 1 }}>{org.loading && !org.data ? <Loading /> : units.length ? tree(null, 0) : <Empty icon="sitemap">No organization units yet.</Empty>}</div>
        </Panel>
        <div className="col">
          <Panel className="flush">
            <div className="hero">
              <div className="hero-img"><Icon name={sel ? unitIcon(sel.unit_type) : 'building'} size={60} /></div>
              <div className="grow" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20 }}>
                <div>
                  <h2 style={{ marginBottom: 10 }}>{sel ? sel.name : ent.name}<Badge status={sel ? sel.status : ent.status} /></h2>
                  <InfoRows rows={sel ? [['Code', sel.code], ['Type', label(sel.unit_type)], ['Parent', parentName(sel.parent_id)], ['Manager', sel.manager]] : [['Code', ent.code], ['Type', label(ent.type)], ['Parent', '-']]} />
                </div>
                <InfoRows rows={sel ? [['Sub-units', childrenOf(sel.id).length], ['Positions', sel.pos], ['Personnel', sel.people]] : [['Total Departments', depts.length], ['Total Positions', positions.length], ['Total Personnel', totalPeople]]} />
              </div>
            </div>
          </Panel>
          <Tabs value={tab} onChange={setTab} tabs={[{ id: 'chart', label: 'Organization Chart', icon: 'sitemap' }, { id: 'departments', label: 'Departments', icon: 'folder' }, { id: 'positions', label: 'Positions', icon: 'layers' }, { id: 'statistics', label: 'Statistics', icon: 'chart' }]} />
          <Panel style={{ flex: 1 }}>
            {tab === 'chart' ? (
              <div className="org-chart">
                <div className="oc-node">
                  <div className={'oc-box root' + (selId === null ? ' on' : '')} onClick={() => setSelId(null)}><Icon name="building" size={22} />{ent.name} ({ent.code})</div>
                  {childrenOf(null).length ? <div className="oc-children">{childrenOf(null).map((u) => <div key={u.id} className="oc-child">{chart(u)}</div>)}</div> : null}
                </div>
              </div>
            ) : tab === 'departments' ? (
              <table className="table">
                <thead><tr><th>Code</th><th>Name</th><th>Type</th><th>Parent</th><th>Manager</th><th className="num">Positions</th><th className="num">Personnel</th><th>Status</th></tr></thead>
                <tbody>{units.map((u) => <tr key={u.id} className={'clickable' + (selId === u.id ? ' on' : '')} onClick={() => setSelId(u.id)}><td>{u.code}</td><td>{u.name}</td><td>{label(u.unit_type)}</td><td>{parentName(u.parent_id)}</td><td>{u.manager || '-'}</td><td className="num">{u.pos}</td><td className="num">{u.people}</td><td><Badge status={u.status} /></td></tr>)}
                  {!units.length ? <tr><td colSpan={8} className="dim">No units.</td></tr> : null}</tbody>
              </table>
            ) : tab === 'positions' ? (
              <>
                <div className="row gap" style={{ marginBottom: 8 }}><span className="grow dim">Positions of {ent.name}{sel ? '; selected department: ' + sel.name : ''}</span><Btn small kind="primary" icon="plus" disabled={!canManage} onClick={addPos}>Add Position</Btn></div>
                <table className="table">
                  <thead><tr><th>Code</th><th>Position</th><th>Department</th><th className="num">Personnel</th><th>Description</th><th /></tr></thead>
                  <tbody>{positions.filter((p) => !sel || p.org_unit_id === sel.id).map((p) => (
                    <tr key={p.id}><td>{p.code}</td><td>{p.name}</td><td>{parentName(p.org_unit_id)}</td><td className="num">{p.people}</td><td className="dim">{p.description || ''}</td>
                      <td className="actions">{canManage ? <><Btn small icon="edit" onClick={() => editPos(p)} title="Edit" /><Btn small icon="trash" onClick={() => delPos(p)} title="Delete" /></> : null}</td></tr>
                  ))}{!positions.length ? <tr><td colSpan={6} className="dim">No positions yet.</td></tr> : null}</tbody>
                </table>
              </>
            ) : (
              <div className="grid2">
                <InfoRows rows={UNIT_TYPES.map((t) => [plural(t), units.filter((u) => u.unit_type === t).length] as [string, any]).concat([['Positions', positions.length], ['Personnel', totalPeople], ['Inactive units', units.filter((u) => u.status !== 'active').length]])} />
                <div>
                  <b>Personnel by unit</b>
                  {units.filter((u) => Number(u.people) > 0).sort((a, b) => b.people - a.people).slice(0, 10).map((u) => (
                    <div key={u.id} className="row gap mt"><span style={{ width: 170 }} className="ellipsis">{u.name}</span><div className="bar-track grow"><i style={{ width: (totalPeople ? (u.people / totalPeople) * 100 : 0) + '%', background: 'linear-gradient(90deg,#1e8bff,#22d3ee)' }} /></div><b style={{ width: 40 }} className="num">{u.people}</b></div>
                  ))}
                  {!totalPeople ? <div className="dim mt">No personnel assigned yet (Users & Personnel).</div> : null}
                </div>
              </div>
            )}
          </Panel>
        </div>
      </div>
      {dlg}
    </div>
  );
}
