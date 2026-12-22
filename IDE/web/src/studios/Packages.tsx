// Package Manager, the one place for packages (Administer › Packages & Updates; Develop's Package Manager opens it too):
// build packages from projects, import / export package files, install, uninstall, roll back and delete versions, and
// the installation history. Building and importing are the license function "packages" (Advanced role); installing,
// versions and rollback are administration and need only the packages.* permissions.
import React, { useEffect, useMemo, useState } from 'react';
import { bridge, api, get, post, del, Project, errorText } from '../api';
import { useWs, useLoad } from '../store';
import { Btn, Select, Field, Input, Modal, Empty, ErrorBox, Badge, Loading, Tabs, Toggle, fmtTime, useRun, HeroCard, Panel, useToolbox } from '../ui';
import { Icon } from '@shared/icons';
import { ActionCards, ModuleTiles, Timeline, QuickActions } from '../overview';
import { openStudio } from '../App';
import { ModuleStore, Extensions, InstallPlanDialog, ExtensionEditor } from './Modules';
import DependencyPicker from '../lib/DependencyPicker';

interface Pkg { id: number; name: string; version: string; description: string | null; projectCode: string | null; status: string; checksum: string; dependencies: Record<string, string>; sizeBytes: number; source: string; createdBy: string; createdAt: string; installedAt: string | null; installedBy: string | null; summary?: any; contents?: any; manifest?: any;
  signed?: boolean; signer?: { keyId: string; name: string | null; trusted: boolean } | null }

export default function PackageManager({ active }: { active: boolean }) {
  const ws = useWs();
  const list = useLoad(() => get<{ items: Pkg[] }>('/packages'), []);
  const [tab, setTab] = useState('packages');
  const [q, setQ] = useState('');
  const [status, setStatusFilter] = useState('');
  const [selId, setSelId] = useState<number | null>(null);
  const [building, setBuilding] = useState(false);
  const { run, busy } = useRun('Packages');
  const items = list.data ? list.data.items : [];
  const groups = useMemo(() => {
    const m = new Map<string, Pkg[]>();
    items.filter((p) => !status || p.status === status).filter((p) => !q || (p.name + ' ' + (p.description || '') + ' ' + (p.projectCode || '')).toLowerCase().indexOf(q.toLowerCase()) >= 0).forEach((p) => { if (!m.has(p.name)) m.set(p.name, []); m.get(p.name)!.push(p); });
    return Array.from(m.entries());
  }, [items, q, status]);
  const licensed = ws.allows('packages');
  const need = ws.needs('packages');
  const needRole = need ? need.charAt(0).toUpperCase() + need.slice(1) : '';
  const canAdd = ws.can('packages.manage') && licensed;
  const addHint = !licensed ? 'Building and importing need a higher license role' : !ws.can('packages.manage') ? 'Needs packages.manage' : '';
  useEffect(() => { if (active) ws.setStatus({ Packages: String(groups.length), Versions: String(items.length), Installed: String(items.filter((p) => p.status === 'installed').length) }); }, [active, groups.length, items.length]); // eslint-disable-line react-hooks/exhaustive-deps

  useToolbox(() => ({ title: 'Package Tools', groups: [{ items: [
    { icon: 'plus', label: 'New Package', disabled: !canAdd, title: addHint || 'Build a package from a project', run: () => setBuilding(true) },
    { icon: 'upload', label: 'Import', disabled: !canAdd, title: addHint || 'Import a package file', run: () => importFile() },
    { icon: 'refresh', label: 'Refresh', run: () => list.reload() },
    { icon: 'history', label: 'History', run: () => setTab('history') },
    { icon: 'folder', label: 'Projects', run: () => openStudio(ws, 'project') },
    { icon: 'test', label: 'Test', run: () => openStudio(ws, 'simulation') }
  ] }] }), [canAdd]); // eslint-disable-line react-hooks/exhaustive-deps

  const importFile = () => run('Import', async () => {
    const f = await bridge.openFile({ filters: [{ name: 'Eagle package', extensions: ['json', 'eaglepkg'] }] });
    if (!f.opened || !f.content) return;
    const p = await api<Pkg & { alreadyRegistered?: boolean }>('POST', '/packages/import', f.content, 'text/plain');
    ws.log('success', 'Packages', (p.alreadyRegistered ? 'Already registered: ' : 'Imported ') + p.name + '@' + p.version + ' from ' + f.name);
    list.reload(); setSelId(p.id);
  });

  return (
    <div className="packages">
      <div className="designer-head">
        <Icon name="package" size={20} className="c-purple" />
        <div className="title"><b>Package Manager</b><small>Packages carry scripts, workflows, activities, events and resources between Eagle servers</small></div>
        <span className="grow" />
        {!licensed ? <span className="lic-hint small" title={addHint}><Icon name="lock" size={12} /> {addHint}{needRole ? <b> ({needRole})</b> : null}</span> : null}
        <Btn small icon="plus" disabled={!canAdd} title={addHint} onClick={() => setBuilding(true)}>Build from project</Btn>
        <Btn small icon="upload" busy={busy === 'Import'} disabled={!canAdd} title={addHint} onClick={importFile}>Import file</Btn>
        <Btn small icon="refresh" onClick={list.reload}>Refresh</Btn>
      </div>
      <Provisioned />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'packages', label: 'Packages', icon: 'package' }, { id: 'store', label: 'Module Store', icon: 'grid' }, { id: 'extensions', label: 'Extensions', icon: 'layers' }, { id: 'history', label: 'History', icon: 'history' }, { id: 'publishers', label: 'Publishers', icon: 'shield' }]} />
      {tab === 'store' ? <ModuleStore onChanged={list.reload} onOpen={(id) => { setSelId(id); setTab('packages'); }} /> : null}
      {tab === 'extensions' ? <Extensions /> : null}
      {tab === 'publishers' ? <Publishers /> : null}
      {tab === 'history' ? <History /> : tab !== 'packages' ? null : (
        <div className="split-2">
          <div className="side-list">
            <div className="side-head pkg-filter"><Input placeholder="Search packages" value={q} onValue={setQ} />
              <select value={status} onChange={(e) => setStatusFilter(e.target.value)} title="Status"><option value="">All statuses</option>{['installed', 'available', 'uninstalled', 'superseded'].map((x) => <option key={x} value={x}>{x}</option>)}</select></div>
            {list.error ? <ErrorBox error={list.error} /> : null}
            {list.loading && !list.data ? <Loading /> : null}
            {groups.map(([name, versions]) => {
              const inst = versions.find((v) => v.status === 'installed');
              return (
                <div key={name} className="pkg-group">
                  <div className="pkg-name"><Icon name="package" size={14} /><b>{name}</b>{inst ? <Badge status="completed">{inst.version}</Badge> : <Badge status="disabled">not installed</Badge>}</div>
                  {versions.map((v) => (
                    <div key={v.id} className={'list-item sub' + (v.id === selId ? ' active' : '')} onClick={() => setSelId(v.id)}>
                      <span className="mono">{v.version}</span><span className="grow dim small">{fmtTime(v.createdAt)}</span><Badge status={v.status}>{v.status}</Badge>
                    </div>
                  ))}
                </div>
              );
            })}
            {list.data && !items.length ? <Empty icon="package">No packages. Build one from a project or import a package file.</Empty> : list.data && !groups.length ? <Empty icon="search">No packages match</Empty> : null}
          </div>
          {selId ? <PackageDetail key={selId} id={selId} onChanged={list.reload} onDeleted={() => { setSelId(null); list.reload(); }} /> : <Empty icon="package">Select a package version</Empty>}
        </div>
      )}
      {building ? <BuildDialog onClose={() => setBuilding(false)} onBuilt={(p) => { list.reload(); setSelId(p.id); }} /> : null}
    </div>
  );
}

function PackageDetail({ id, onChanged, onDeleted }: { id: number; onChanged(): void; onDeleted(): void }) {
  const ws = useWs();
  const { data, error, reload } = useLoad(() => get<Pkg & { history: any[]; versions: Pkg[] }>('/packages/' + id), [id]);
  const { run } = useRun('Packages');
  const [sub, setSub] = useState('overview');
  const [planning, setPlanning] = useState(false);
  const projects = useLoad(() => get<{ items: Project[] }>('/projects'), []);
  const all = useLoad(() => get<{ items: Pkg[] }>('/packages'), [id]);
  const allPkgs = all.data ? all.data.items : null;
  if (error) return <div className="pad"><ErrorBox error={error} /></div>;
  if (!data) return <Loading />;
  const p = data;
  const after = () => { reload(); onChanged(); ws.refresh(); };
  const deploy = ws.can('packages.deploy'); const manage = ws.can('packages.manage');
  const exportFile = () => run('Export', async () => {
    const r = await bridge.api('GET', '/api/packages/' + p.id + '/export');
    if (r.status >= 400) throw new Error((r.body && r.body.error) || 'Export failed');
    const name = /filename="([^"]+)"/.exec(r.headers['content-disposition'] || '');
    const s = await bridge.saveFile({ defaultName: name ? name[1] : p.name + '-' + p.version + '.json', content: r.body ? JSON.stringify(r.body, null, 2) : r.text || '', filters: [{ name: 'Eagle package', extensions: ['json'] }] });
    if (s.saved) ws.log('success', 'Packages', p.name + '@' + p.version + ' exported to ' + s.path);
  });
  const c = p.contents || {};
  const n = (k: string) => (c[k] ? c[k].length : 0);
  const resKinds: Record<string, number> = {};
  (c.resources || []).forEach((r: any) => { resKinds[r.kind] = (resKinds[r.kind] || 0) + 1; });
  const installed = p.status === 'installed';
  const install = () => setPlanning(true);
  const uninstall = () => { if (window.confirm('Uninstall ' + p.name + '? Its scripts, workflows, activities and resources are removed from the server (business data tables are kept).')) run('Uninstall', async () => { await post('/packages/' + p.id + '/uninstall'); after(); }, p.name + ' uninstalled'); };
  const rollback = () => { if (window.confirm('Roll ' + p.name + ' back to its previous version?')) run('Rollback', async () => { const r = await post<Pkg>('/packages/rollback', { name: p.name }); after(); return r; }, p.name + ' rolled back'); };
  const remove = () => { if (window.confirm('Delete package version ' + p.name + '@' + p.version + ' from the repository?')) run('Delete', async () => { await del('/packages/' + p.id); onDeleted(); }, 'Package version deleted'); };
  const deps = Object.keys(p.dependencies || {});
  const section = (title: string, icon: string, rows: any[], fmt: (x: any) => React.ReactNode) => rows && rows.length ? (
    <div className="pkg-section"><div className="dim small"><Icon name={icon} size={12} /> {title} ({rows.length})</div>{rows.map((x, i) => <div key={i} className="pkg-row">{fmt(x)}</div>)}</div>
  ) : null;
  const timeline = data.versions.slice().reverse().map((v) => ({ label: 'v' + v.version, start: v.createdAt, end: v.installedAt || v.createdAt, color: v.status === 'installed' ? 'var(--green)' : v.id === p.id ? 'var(--blue)' : 'var(--purple)', detail: v.status }));
  return (
    <div className="pkg-detail">
      <div className="sub-tabs"><Tabs value={sub} onChange={setSub} tabs={[{ id: 'overview', label: 'Overview' }, { id: 'props', label: 'Properties' }, { id: 'deps', label: 'Dependencies (' + deps.length + ')' }, { id: 'versions', label: 'Versions (' + data.versions.length + ')' }, { id: 'contents', label: 'Contents' }, { id: 'log', label: 'Log' }]} /></div>
      <div className="scroll grow-1">
        {sub === 'overview' ? (
          <div className="overview">
            <HeroCard icon={(p as any).icon || 'package'} color="purple" title={<>{p.name} <span className="mono dim">{p.version}</span>{(p as any).category ? <Badge status="info">{(p as any).category}</Badge> : null}</>} subtitle={(p as any).tagline || p.description || 'A reusable, deployable business package: activities, scripts, workflows, events and designs.'} />
            <ActionCards cards={[
              installed ? { icon: 'x', color: 'orange', title: 'Uninstall', sub: 'Remove its items from the server', disabled: !deploy, hint: 'Needs packages.deploy', run: uninstall }
                : { icon: 'download', color: 'green', title: 'Install Package', sub: 'Deploy to this Eagle Engine', disabled: !deploy, hint: 'Needs packages.deploy', run: install },
              { icon: 'history', color: 'blue', title: 'Rollback', sub: 'Install the previous version', disabled: !deploy || data.versions.length < 2, hint: data.versions.length < 2 ? 'Only one version' : 'Needs packages.deploy', run: rollback },
              { icon: 'upload', color: 'cyan', title: 'Export Package', sub: 'Save as a package file', run: exportFile },
              { icon: 'folder', color: 'yellow', title: 'Open Project', sub: p.projectCode ? 'Source: ' + p.projectCode : 'No source project', disabled: !p.projectCode, run: () => { const pr = (projects.data ? projects.data.items : []).find((x) => x.code === p.projectCode); if (pr) ws.open('project', pr.id, pr.code, 'folder'); } },
              { icon: 'trash', color: 'purple', title: 'Delete Version', sub: installed ? 'Uninstall it first' : 'Remove from the repository', disabled: !manage || installed, hint: installed ? 'Uninstall it first' : 'Needs packages.manage', run: remove }
            ]} />
            <div className="overview-grid">
              <Panel title="Package Information" icon="info">
                <table className="info-table"><tbody>
                  <tr><th>Package Name</th><td className="mono">{p.name}</td></tr>
                  <tr><th>Version</th><td>{p.version}</td></tr>
                  <tr><th>Source Project</th><td>{p.projectCode || '-'}</td></tr>
                  <tr><th>Built</th><td>{fmtTime(p.createdAt)} by {p.createdBy}</td></tr>
                  <tr><th>Size</th><td>{(p.sizeBytes / 1024).toFixed(1)} KB</td></tr>
                  <tr><th>Status</th><td><Badge status={p.status}>{p.status}</Badge></td></tr>
                </tbody></table>
              </Panel>
              <Panel title="Business Modules" icon="layers">
                <ModuleTiles tiles={[
                  { icon: 'zap', color: 'blue', label: 'Activities', count: n('activities'), run: () => setSub('contents') },
                  { icon: 'workflow', color: 'orange', label: 'Workflows', count: n('workflows'), run: () => setSub('contents') },
                  { icon: 'code', color: 'cyan', label: 'Scripts', count: n('scripts'), run: () => setSub('contents') },
                  { icon: 'bolt', color: 'yellow', label: 'Events', count: n('events'), run: () => setSub('contents') }
                ].concat(n('extensions') ? [{ icon: 'layers', color: 'green', label: 'Extensions', count: n('extensions'), run: () => setSub('contents') }] : []).concat(Object.keys(resKinds).slice(0, 4).map((k) => ({ icon: 'file', color: 'purple', label: k, count: resKinds[k], run: () => setSub('contents') })))} />
              </Panel>
              <Panel title="Package Properties" icon="sliders">
                <table className="info-table"><tbody>
                  <tr><th>Source</th><td>{p.source}</td></tr>
                  <tr><th>Installed</th><td>{p.installedAt ? fmtTime(p.installedAt) + ' by ' + p.installedBy : '-'}</td></tr>
                  <tr><th>Dependencies</th><td>{deps.length ? deps.map((k) => k + '@' + p.dependencies[k]).join(', ') : 'none'}</td></tr>
                  <tr><th>Checksum</th><td className="mono ellipsis" title={p.checksum}>{p.checksum.slice(0, 16)}…</td></tr>
                  <tr><th>Signature</th><td>{p.signer ? <>{p.signer.name || p.signer.keyId} <span className="mono dim small">{p.signer.keyId}</span> {p.signer.trusted ? <Badge status="success">trusted</Badge> : <Badge status="warning">not trusted</Badge>}</> : <Badge status="warning">not signed</Badge>}</td></tr>
                </tbody></table>
              </Panel>
              <Panel title="Versions" icon="history">
                <table className="grid-table hover">
                  <thead><tr><th>Version</th><th>Built</th><th>Status</th></tr></thead>
                  <tbody>{data.versions.map((v) => <tr key={v.id} className={v.id === p.id ? 'on' : ''}><td className="mono">{v.version}</td><td className="dim">{fmtTime(v.createdAt)}</td><td><Badge status={v.status}>{v.status}</Badge></td></tr>)}</tbody>
                </table>
              </Panel>
              <Panel title="Package Timeline" icon="gantt"><Timeline rows={timeline} /></Panel>
              <Panel title="Quick Actions" icon="zap">
                <QuickActions actions={[
                  { icon: 'download', label: 'Install', disabled: !deploy || installed, run: install },
                  { icon: 'x', label: 'Uninstall', disabled: !deploy || !installed, run: uninstall },
                  { icon: 'history', label: 'Rollback', disabled: !deploy || data.versions.length < 2, run: rollback },
                  { icon: 'upload', label: 'Export', run: exportFile },
                  { icon: 'refresh', label: 'Reload', run: reload },
                  { icon: 'trash', label: 'Delete', disabled: !manage || installed, run: remove }
                ]} />
              </Panel>
            </div>
          </div>
        ) : null}
        {sub === 'props' ? (
          <div className="pad"><div className="kv small">
            <span>Name</span><b>{p.name}</b><span>Version</span><b>{p.version}</b>
            <span>Project</span><b>{p.projectCode || '-'}</b><span>Source</span><b>{p.source}</b>
            <span>Built by</span><b>{p.createdBy} · {fmtTime(p.createdAt)}</b>
            <span>Installed</span><b>{p.installedAt ? fmtTime(p.installedAt) + ' by ' + p.installedBy : '-'}</b>
            <span>Size</span><b>{(p.sizeBytes / 1024).toFixed(1)} KB</b><span>Checksum</span><b className="mono ellipsis">{p.checksum}</b>
            <span>Description</span><b>{p.description || '-'}</b>
          </div></div>
        ) : null}
        {sub === 'deps' ? (
          <div className="pad"><table className="grid-table"><thead><tr><th>Package</th><th>Version range</th><th>Available</th></tr></thead>
            <tbody>{deps.map((k) => <tr key={k}><td className="mono">{k}</td><td className="mono">{p.dependencies[k]}</td><td>{(allPkgs || []).some((x) => x.name === k && x.status === 'installed') ? <Badge status="completed">installed</Badge> : (allPkgs || []).some((x) => x.name === k) ? <Badge status="pending">registered</Badge> : <Badge status="failed">missing</Badge>}</td></tr>)}
              {!deps.length ? <tr><td colSpan={3} className="dim">This package has no dependencies.</td></tr> : null}</tbody></table></div>
        ) : null}
        {sub === 'versions' ? (
          <div className="pad"><table className="grid-table"><thead><tr><th>Version</th><th>Status</th><th>Built</th><th>Built by</th><th>Installed</th></tr></thead>
            <tbody>{data.versions.map((v) => <tr key={v.id} className={v.id === p.id ? 'on' : ''}><td className="mono">{v.version}</td><td><Badge status={v.status}>{v.status}</Badge></td><td>{fmtTime(v.createdAt)}</td><td>{v.createdBy}</td><td>{v.installedAt ? fmtTime(v.installedAt) : '-'}</td></tr>)}</tbody></table></div>
        ) : null}
        {sub === 'contents' ? (
          <div className="pad">
            {section('Business Activities', 'zap', c.activities, (x) => <><span className="mono">{x.code}</span> <span className="dim">{x.name} · {x.type}</span></>)}
            {section('Business Scripts', 'code', c.scripts, (x) => <><span className="mono">{x.code}</span> <span className="dim">{x.name}</span></>)}
            {section('Workflows', 'workflow', c.workflows, (x) => <><span className="mono">{x.code}</span> <span className="dim">{x.name}</span></>)}
            {section('Events', 'bolt', c.events, (x) => <><span className="mono">{x.code}</span> <span className="dim">{x.name}</span></>)}
            {section('Resources', 'file', c.resources, (x) => <><Badge status="info">{x.kind}</Badge> <span className="mono">{x.code}</span> <span className="dim">{x.name}</span></>)}
            {section('Extensions of other packages', 'layers', c.extensions, (x) => <><Badge status="pending">{x.kind}</Badge> <span className="mono">{x.code}</span> <span className="dim">{x.description || ''} · {x.steps} step{x.steps === 1 ? '' : 's'}</span></>)}
          </div>
        ) : null}
        {sub === 'log' ? (
          <div className="pad">{data.history.length ? <table className="grid-table"><thead><tr><th>Time</th><th>Action</th><th>Version</th><th>User</th></tr></thead><tbody>{data.history.map((h, i) => <tr key={i}><td>{fmtTime(h.createdAt)}</td><td><Badge status="info">{h.action}</Badge></td><td className="mono">{h.fromVersion || '-'} → {h.toVersion || '-'}</td><td>{h.username}</td></tr>)}</tbody></table> : <div className="dim small">No installs yet</div>}</div>
        ) : null}
      </div>
      {planning ? <InstallPlanDialog pkgId={p.id} title={p.name + ' ' + p.version} onClose={() => setPlanning(false)} onDone={after} /> : null}
    </div>
  );
}

export function BuildDialog({ onClose, onBuilt, projectId: forProject }: { onClose(): void; onBuilt(p: Pkg): void; projectId?: number }) {
  const ws = useWs();
  const projects = useLoad(() => get<{ items: Project[] }>('/projects'), []);
  const [projectId, setProjectId] = useState(forProject ? String(forProject) : ws.projectId ? String(ws.projectId) : '');
  const proj = projects.data ? projects.data.items.find((p) => String(p.id) === projectId) : undefined;
  const [name, setName] = useState('');
  const [version, setVersion] = useState('');
  const [description, setDescription] = useState('');
  const [deps, setDeps] = useState<Record<string, string>>({});
  const [store, setStore] = useState<{ category: string; summary: string; author: string }>({ category: '', summary: '', author: '' });
  const [extensions, setExtensions] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [setup, setSetup] = useState<any>({});
  const [setupFrom, setSetupFrom] = useState('');
  const [setupTouched, setSetupTouched] = useState(false);
  useEffect(() => { if (proj) { setName(proj.packageName || proj.code.toLowerCase()); setVersion(proj.version || '1.0.0'); setDescription(proj.description || ''); } }, [proj && proj.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // The setup of the package's newest version is the starting point, so it travels from version to version.
  useEffect(() => {
    if (!name || setupTouched) return undefined;
    let live = true;
    const t = setTimeout(() => {
      get<{ items: Pkg[] }>('/packages').then(async (l) => {
        const mine = l.items.filter((p) => p.name === name).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0];
        if (!mine) { if (live) { setSetup({}); setSetupFrom(''); } return; }
        const doc = await get<any>('/packages/' + mine.id + '/export'); // the full document (the detail view summarises setup)
        if (live) {
          setSetup((doc.contents && doc.contents.setup) || {}); setSetupFrom(mine.version);
          setExtensions((doc.contents && doc.contents.extensions) || []);
          const m = doc.manifest || {}; setStore({ category: m.category || '', summary: m.summary || '', author: m.author || '' });
          setDeps(Object.assign({}, m.dependencies || {}));
        }
      }).catch(() => undefined);
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [name, setupTouched]); // a change by the user cancels a pending load
  return (
    <Modal title="Build package" icon="package" onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} disabled={!projectId} onClick={async () => {
      const dependencies = deps;
      setBusy(true); setErr(null);
      try { const p = await post<Pkg>('/packages/build', { projectId: Number(projectId), name, version, description, dependencies, setup: cleanSetup(setup),
        extensions: extensions.filter((x) => x.ops && x.ops.length), category: store.category, summary: store.summary, author: store.author }); ws.log('success', 'Packages', 'Built ' + p.name + '@' + p.version); onBuilt(p); onClose(); }
      catch (e: any) { setErr(errorText(e)); }
      finally { setBusy(false); }
    }}>Build</Btn></>}>
      {err ? <ErrorBox error={err} /> : null}
      <div className="form-grid">
        <Field label="Project" wide><Select value={projectId} onValue={setProjectId} placeholder="(choose)" options={(projects.data ? projects.data.items : []).map((p) => ({ value: String(p.id), label: p.code + ' · ' + p.name }))} /></Field>
        <Field label="Package name"><Input value={name} onValue={setName} /></Field>
        <Field label="Version" hint="Semantic version, e.g. 1.2.0"><Input value={version} onValue={setVersion} /></Field>
        <Field label="Description" wide><Input value={description} onValue={setDescription} /></Field>
        <Field label="Dependencies" wide hint="Packages this one needs, and the versions it accepts"><DependencyPicker value={deps} onValue={(v) => { setSetupTouched(true); setDeps(v); }} exclude={name} /></Field>
        <Field label="Category" hint="Module store group, e.g. Accounting"><Input value={store.category} onValue={(v) => setStore(Object.assign({}, store, { category: v }))} /></Field>
        <Field label="Author"><Input value={store.author} onValue={(v) => setStore(Object.assign({}, store, { author: v }))} /></Field>
        <Field label="Summary" wide hint="One line shown in the module store"><Input value={store.summary} onValue={(v) => setStore(Object.assign({}, store, { summary: v }))} /></Field>
      </div>
      {proj ? <p className="dim small">Includes the project's {proj.counts.activities} activities, {proj.counts.scripts} scripts, {proj.counts.workflows} workflows, and its resources.</p> : null}
      <SetupEditor setup={setup} onChange={(s) => { setSetupTouched(true); setSetup(s); }} from={setupFrom} />
      <ExtensionEditor value={extensions} onChange={(v) => { setSetupTouched(true); setExtensions(v); }} dependencies={Object.keys(deps)} />
    </Modal>
  );
}

// ---------------------------------------------------------------- package setup (format 2)
// What installing the package also does: apply data models, deploy, create the package's own permissions, roles and
// access registrations. Seed rows, devices and triggers of earlier versions are carried over unchanged.
function cleanSetup(s: any) {
  const out: any = Object.assign({}, s);
  ['permissions', 'roles', 'business'].forEach((k) => { if (Array.isArray(out[k])) out[k] = out[k].filter((x: any) => x && x.code); if (Array.isArray(out[k]) && !out[k].length) delete out[k]; });
  if (!out.applyDataModels) delete out.applyDataModels;
  if (!out.deploy) delete out.deploy;
  return Object.keys(out).length ? out : undefined;
}
// A list of codes picked from known ones (no typed, comma separated lists): chips with ×, and "+ <addLabel>".
function PickList({ value, options, addLabel, onValue }: { value: string[]; options: { value: string; label: string }[]; addLabel: string; onValue(v: string[]): void }) {
  const left = options.filter((o) => value.indexOf(o.value) < 0);
  return <div className="chips">
    {value.map((v) => <span key={v} className="chip-check on">{v}<button className="x" title="Remove" onClick={() => onValue(value.filter((x) => x !== v))}><Icon name="x" size={10} /></button></span>)}
    {left.length ? <Select value="" placeholder={addLabel} onValue={(v) => { if (v) onValue(value.concat([v])); }} options={left} /> : null}
  </div>;
}

function SetupEditor({ setup, onChange, from }: { setup: any; onChange(s: any): void; from: string }) {
  const s = setup || {};
  const set = (p: any) => onChange(Object.assign({}, s, p));
  const list = (k: string): any[] => (Array.isArray(s[k]) ? s[k] : []);
  const setRow = (k: string, i: number, p: any) => set({ [k]: list(k).map((x, j) => (j === i ? Object.assign({}, x, p) : x)) });
  const delRow = (k: string, i: number) => set({ [k]: list(k).filter((_, j) => j !== i) });
  const kept = ['seed', 'devices', 'triggers'].filter((k) => list(k).length).map((k) => list(k).length + ' ' + k);
  // Permissions and roles to pick from: this package's own, then those Eagle Engine already has.
  const known = useLoad(() => Promise.all([
    get<{ items: { code: string; description: string }[] }>('/permissions').then((r) => r.items).catch(() => []),
    get<{ items: { code: string; name: string }[] }>('/roles').then((r) => r.items).catch(() => [])
  ]), []);
  const permOptions = list('permissions').filter((p) => p.code).map((p) => ({ value: p.code, label: p.code + (p.description ? ' · ' + p.description : '') }))
    .concat(((known.data && known.data[0]) || []).filter((p) => !list('permissions').some((x) => x.code === p.code)).map((p) => ({ value: p.code, label: p.code + (p.description ? ' · ' + p.description : '') })));
  const roleOptions = list('roles').filter((r) => r.code).map((r) => ({ value: r.code, label: r.code + (r.name ? ' · ' + r.name : '') }))
    .concat(((known.data && known.data[1]) || []).filter((r) => !list('roles').some((x) => x.code === r.code)).map((r) => ({ value: r.code, label: r.code + (r.name ? ' · ' + r.name : '') })));
  return (
    <div className="pkg-setup">
      <h4>Setup on install {from ? <small className="dim">(from version {from})</small> : null}</h4>
      <div className="row gap wrap">
        <label className="check"><Toggle value={!!s.applyDataModels} onValue={(v) => set({ applyDataModels: v })} /> apply the data models to BizDB</label>
        <label className="check"><Toggle value={!!s.deploy} onValue={(v) => set({ deploy: v })} /> deploy the project</label>
      </div>
      <h5>Permissions of this package</h5>
      <p className="dim small">Codes like farm.harvest. Activities (required permission), application screens and the roles below can use them; administrators give them to roles in Administration.</p>
      <table className="grid-table"><tbody>
        {list('permissions').map((p, i) => <tr key={i}>
          <td><Input value={p.code || ''} placeholder="namespace.action" onValue={(v) => setRow('permissions', i, { code: v.toLowerCase().replace(/[^a-z0-9_.]/g, '') })} /></td>
          <td><Input value={p.description || ''} placeholder="What it allows" onValue={(v) => setRow('permissions', i, { description: v })} /></td>
          <td><button className="x" onClick={() => delRow('permissions', i)}><Icon name="trash" size={12} /></button></td></tr>)}
      </tbody></table>
      <Btn small icon="plus" onClick={() => set({ permissions: list('permissions').concat([{ code: '', description: '' }]) })}>Add permission</Btn>
      <h5>Roles</h5>
      <table className="grid-table"><tbody>
        {list('roles').map((r, i) => <tr key={i}>
          <td><Input value={r.code || ''} placeholder="role_code" onValue={(v) => setRow('roles', i, { code: v.toLowerCase().replace(/[^a-z0-9_]/g, '') })} /></td>
          <td><Input value={r.name || ''} placeholder="Name" onValue={(v) => setRow('roles', i, { name: v })} /></td>
          <td><PickList value={r.permissions || []} options={permOptions} addLabel="+ permission" onValue={(v) => setRow('roles', i, { permissions: v })} /></td>
          <td><button className="x" onClick={() => delRow('roles', i)}><Icon name="trash" size={12} /></button></td></tr>)}
      </tbody></table>
      <Btn small icon="plus" onClick={() => set({ roles: list('roles').concat([{ code: '', name: '', permissions: [] }]) })}>Add role</Btn>
      <h5>Access (business registration)</h5>
      <table className="grid-table"><tbody>
        {list('business').map((b, i) => <tr key={i}>
          <td><Input value={b.code || ''} placeholder="CODE" onValue={(v) => setRow('business', i, { code: v.toUpperCase().replace(/[^A-Z0-9_-]/g, '') })} /></td>
          <td><Input value={b.name || ''} placeholder="Name" onValue={(v) => setRow('business', i, { name: v })} /></td>
          <td><PickList value={b.accessRoles || []} options={roleOptions} addLabel="+ role that may open the applications" onValue={(v) => setRow('business', i, { accessRoles: v })} /></td>
          <td><button className="x" onClick={() => delRow('business', i)}><Icon name="trash" size={12} /></button></td></tr>)}
      </tbody></table>
      <Btn small icon="plus" onClick={() => set({ business: list('business').concat([{ code: '', name: '', accessRoles: [] }]) })}>Add registration</Btn>
      {kept.length ? <p className="dim small">Carried over from the previous version: {kept.join(', ')}.</p> : null}
    </div>
  );
}

// A branded server built by the IDE (Build & Publish › Server with packages) installs its solution's packages itself at every start.
function Provisioned() {
  const p = useLoad(() => get<{ provision: any }>('/provision').then((r) => r.provision).catch(() => null), []);
  const v = p.data;
  if (!v || v.error) return null;
  const last = v.last;
  return (
    <div className="pkg-provision">
      <Icon name="server" size={16} className="c-cyan" />
      <div className="grow"><b>Solution: {v.name}{v.company ? ' · ' + v.company : ''}</b>
        <div className="dim small">This server was built for this solution and installs its packages when it starts: {v.packages.join(', ') || 'none'}.</div>
        {last ? <div className="small">Last start ({fmtTime(last.at)}): {last.installed.length ? 'installed ' + last.installed.join(', ') : 'nothing new to install'}{last.kept.length ? '; already installed ' + last.kept.join(', ') : ''}</div> : null}
        {last && last.failed.length ? <ErrorBox error={'Not installed: ' + last.failed.join(' | ')} /> : null}</div>
    </div>
  );
}

// Package signatures: this installation's publisher key (for other installations to trust) and the publishers trusted here.
function Publishers() {
  const ws = useWs();
  const d = useLoad(() => get<{ own: { keyId: string; publicKey: string; publisher: string }; trusted: { keyId: string; name: string; addedBy: string | null; addedAt: string }[]; requireTrusted: boolean }>('/packages/publishers'), []);
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const add = async () => {
    setErr(null);
    try { await post('/packages/publishers', { name, publicKey: key }); setName(''); setKey(''); ws.toast('Publisher trusted', 'success'); d.reload(); } catch (e: any) { setErr(errorText(e)); }
  };
  const remove = async (keyId: string) => { try { await del('/packages/publishers/' + keyId); ws.toast('Publisher removed', 'success'); d.reload(); } catch (e: any) { setErr(errorText(e)); } };
  const setRequire = async (v: boolean) => { try { await api('PUT', '/settings', { packages: { requireTrusted: v } }); d.reload(); } catch (e: any) { setErr(errorText(e)); } };
  if (d.error) return <div className="pad"><ErrorBox error={d.error} /></div>;
  if (!d.data) return <Loading />;
  return (
    <div className="pad scroll"><div className="narrow">
      <Panel title="This Installation as Publisher" icon="shield">
        <p className="dim small">Every package built here is signed with this key (Ed25519). Give the public key to other Eagle Engine installations so they can trust packages from here.</p>
        <div className="kv small"><div>Publisher</div><div>{d.data.own.publisher}</div><div>Key id</div><div className="mono">{d.data.own.keyId}</div></div>
        <textarea className="code" rows={4} readOnly value={d.data.own.publicKey} />
        <div className="row gap mt"><Btn small icon="copy" onClick={() => { bridge.copyText(d.data!.own.publicKey); ws.toast('Public key copied', 'success'); }}>Copy Public Key</Btn></div>
      </Panel>
      <Panel title="Trusted Publishers" icon="check">
        <label className="check"><Toggle value={d.data.requireTrusted} onValue={setRequire} /> Install only packages signed by this installation or a trusted publisher</label>
        {d.data.trusted.length ? (
          <table className="table compact mt"><thead><tr><th>Publisher</th><th>Key id</th><th>Added</th><th /></tr></thead>
            <tbody>{d.data.trusted.map((p) => <tr key={p.keyId}><td>{p.name}</td><td className="mono">{p.keyId}</td><td className="small">{fmtTime(p.addedAt)}{p.addedBy ? ' · ' + p.addedBy : ''}</td><td><Btn small icon="trash" kind="danger" title="Remove" onClick={() => remove(p.keyId)} /></td></tr>)}</tbody></table>
        ) : <Empty icon="shield">No other publishers are trusted yet.</Empty>}
        <div className="form-grid mt">
          <Field label="Publisher name"><Input value={name} onValue={setName} placeholder="e.g. Plant 2" /></Field>
          <Field label="Public key (PEM)" wide><textarea className="code" rows={4} value={key} onChange={(e) => setKey(e.target.value)} placeholder="-----BEGIN PUBLIC KEY-----" /></Field>
        </div>
        {err ? <ErrorBox error={err} /> : null}
        <Btn kind="primary" icon="plus" disabled={!name.trim() || !key.trim()} onClick={add}>Trust Publisher</Btn>
      </Panel>
    </div></div>
  );
}

function History() {
  const { data, error } = useLoad(() => get<{ items: any[] }>('/packages/history'), []);
  if (error) return <div className="pad"><ErrorBox error={error} /></div>;
  if (!data) return <Loading />;
  return (
    <div className="pad scroll">
      <table className="grid-table"><thead><tr><th>Time</th><th>Package</th><th>Action</th><th>Version</th><th>User</th></tr></thead>
        <tbody>{data.items.map((h) => <tr key={h.id}><td>{fmtTime(h.createdAt)}</td><td><b>{h.name}</b></td><td><Badge status="info">{h.action}</Badge></td><td className="mono">{h.fromVersion || '-'} → {h.toVersion || '-'}</td><td>{h.username}</td></tr>)}</tbody></table>
      {!data.items.length ? <Empty icon="history">No package activity yet</Empty> : null}
    </div>
  );
}
