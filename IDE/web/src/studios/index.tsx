// Routes each editor tab to its studio, and hosts the resource designers (forms, reports, models, ...)
// with the save / versions / properties / delete handling they share.
import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { get, put, del, Resource, Project, errorText, ApiError, bridge } from '../api';
import { Tab, useWs, useLoad, tabId } from '../store';
import { Btn, Modal, Field, Input, Select, Loading, ErrorBox, useSaveKey, fmtTime, Badge, Empty, DOMAINS } from '../ui';
import { Icon } from '@shared/icons';
import '@shared/license.css';
import { RES_KINDS, STUDIOS, kindInfo, useCommands, setCommands, Commands } from '../kinds';
import { NewDialog } from '../App';
import { hubById, hubViews, hubShown, showInHub, onHubShown } from '../pages';
import Dashboard from './Dashboard';
import DataSources from './DataSources';
// The Start Page is part of the window. The other editors are separate modules: the window starts without parsing
// them, and preloadEditors() loads them in the background once it is shown, so opening a studio stays instant.
const LOAD = {
  project: () => import('./Project'), activity: () => import('./Activity'), script: () => import('./Script'),
  workflow: () => import('./Workflow'), iface: () => import('./Interface'), database: () => import('./Database'),
  report: () => import('./Report'), sheet: () => import('./Spreadsheet'), api: () => import('./ApiDesigner'),
  hardware: () => import('./Hardware'), cps: () => import('./CpsProgram'), models: () => import('./Models'),
  simulation: () => import('./Simulation'), packages: () => import('./Packages'), debug: () => import('./Debugger'),
  app: () => import('./AppDesigner'), admin: () => import('../admin/AdminHost'),
  server: () => import('../server/ServerHost'), map: () => import('./Map'), scene: () => import('./Scene'), decision: () => import('./Decision'), plugin: () => import('./Plugin')
};
let preloading = false;
export function preloadEditors() {
  if (preloading) return;
  preloading = true;
  const all = Object.values(LOAD);
  // one module at a time, so the window stays responsive; the administration and Server hosts then load their pages
  const next = (i: number): void => {
    if (i >= all.length) { LOAD.admin().then((m) => m.preloadPages()).then(() => LOAD.server()).then((m) => m.preloadPages()).catch(() => { /* loaded when opened */ }); return; }
    all[i]().catch(() => { /* loaded again when opened */ }).then(() => setTimeout(() => next(i + 1), 30));
  };
  next(0);
}
// A lazily loaded component: the module's default export, or one of its named exports.
function from<M, K extends keyof M>(load: () => Promise<M>, name: K) {
  return lazy(() => load().then((m) => ({ default: m[name] as M[K] & React.ComponentType<any> })));
}
const ProjectEditor = lazy(LOAD.project);
const ActivityEditor = lazy(LOAD.activity);
const ScriptEditor = lazy(LOAD.script);
const WorkflowEditor = lazy(LOAD.workflow);
const InterfaceDesigner = lazy(LOAD.iface);
const DataModeler = lazy(LOAD.database);
const DataBrowser = from(LOAD.database, 'DataBrowser');
const ReportDesigner = lazy(LOAD.report);
const SpreadsheetEditor = lazy(LOAD.sheet);
const ApiDesigner = lazy(LOAD.api);
const HardwareStudio = from(LOAD.hardware, 'HardwareStudio');
const IoConfigEditor = from(LOAD.hardware, 'IoConfigEditor');
const CpsProgramEditor = from(LOAD.cps, 'CpsProgramEditor');
const ModelsStudio = from(LOAD.models, 'ModelsStudio');
const TestSuiteEditor = lazy(LOAD.simulation);
const PackageManager = lazy(LOAD.packages);
const Debugger = lazy(LOAD.debug);
const AppDesigner = lazy(LOAD.app);
const DecisionDesigner = lazy(LOAD.decision);
const PluginDesigner = lazy(LOAD.plugin);
const AdminHost = lazy(LOAD.admin) as React.ComponentType<{ page: string; local?: boolean }>;
const ServerHost = lazy(LOAD.server);
const LocalEngineBar = lazy(() => import('../server/ServerHost').then((m) => ({ default: m.LocalEngineBar })));

export interface EditorProps { tab: Tab; active: boolean }

// License function of an editor tab (studio id, or the studio of a catalog item / tool tab).
export function tabFeature(tab: Tab): string | null {
  if (tab.kind === 'studio') return tab.ref;
  // The Package Manager is not locked as a whole: its license function (building and importing) is checked by its buttons.
  if (['activity', 'script', 'workflow', 'debug'].indexOf(tab.kind) >= 0) return tab.kind;
  if (tab.kind === 'data') return 'database';
  return null;
}

// Shown instead of a studio the license role does not open.
export function Locked({ feature }: { feature: string }) {
  const ws = useWs();
  const s = STUDIOS.find((x) => x.id === feature);
  const need = ws.needs(feature);
  const role = ws.license && ws.license.license ? ws.license.license.roleLabel : 'none';
  return (
    <div className="studio-home">
      <div className="lic-locked">
        <Icon name="lock" size={44} />
        <b>{s ? s.label + ' Studio' : kindInfo(feature).label} is locked by the license</b>
        <span>It needs the {need ? need.charAt(0).toUpperCase() + need.slice(1) : 'higher'} license role or higher. This Eagle Engine is licensed for the {role} role.</span>
        <span>Ask your Eagle IIMS administrator for a license QR code with a higher role (QR Generator), then install it in Administration › License.</span>
      </div>
    </div>
  );
}

export function Editor({ tab, active }: EditorProps) {
  const ws = useWs();
  const f = tabFeature(tab);
  if (f && !ws.allows(f)) return <Locked feature={f} />;
  return <Suspense fallback={<Loading />}><EditorOf tab={tab} active={active} /></Suspense>;
}
function EditorOf({ tab, active }: EditorProps) {
  switch (tab.kind) {
    case 'dashboard': return <Dashboard active={active} />;
    case 'studio': return <StudioHome studio={tab.ref} active={active} />;
    case 'project': return <ProjectEditor id={Number(tab.ref)} tab={tab} active={active} />;
    case 'activity': return <ActivityEditor id={Number(tab.ref)} tab={tab} active={active} />;
    case 'script': return <ScriptEditor id={Number(tab.ref)} tab={tab} active={active} />;
    case 'workflow': return <WorkflowEditor id={Number(tab.ref)} tab={tab} active={active} />;
    case 'resource': return <ResourceHost id={Number(tab.ref)} tab={tab} active={active} />;
    case 'packages': return <PackageManager active={active} />;
    case 'debug': return <Debugger executionId={tab.ref === 'all' ? null : Number(tab.ref)} active={active} />;
    case 'data': return <DataBrowser initialTable={tab.ref === 'all' ? '' : tab.ref} />;
    case 'admin': return <AdminHost page={tab.ref} />;
    case 'server': return <ServerHost page={tab.ref} />;
    case 'hub': return <HubHost id={tab.ref} />;
    default: return <Empty>Unknown editor {tab.kind}</Empty>;
  }
}

// ---------------------------------------------------------------- operation and administration jobs
// One rail entry of Operate / Administer: the pages of the job as tabs (pages.ts); Administer shows them as a grouped
// section menu on the left (the same .tabs buttons, so every page is reached the same way).
function HubHost({ id }: { id: string }) {
  const ws = useWs();
  const [, setN] = useState(0);
  useEffect(() => onHubShown(() => setN((n) => n + 1)), []);
  const hub = hubById(id);
  if (!hub) return <Empty>Unknown page {id}</Empty>;
  const views = hubViews(hub, ws.can);
  if (!views.length) return <Empty icon="lock">Your roles do not open {hub.label}.</Empty>;
  const view = views.find((v) => v.key === hubShown(id)) || views[0];
  const body = view.kind === 'admin' && view.ref === 'system' ? <EngineView key={view.key} />
    : view.kind === 'admin' ? <AdminHost key={view.key} page={view.ref} /> : view.kind === 'packages' ? <PackageManager key={view.key} active /> : <ServerHost key={view.key} page={view.ref} />;
  const button = (v: typeof view) => <button key={v.key} className={v === view ? 'on' : ''} onClick={() => showInHub(id, v.key)}><Icon name={v.icon} size={14} />{v.label}</button>;
  if (hub.sections) {
    const groups: string[] = [];
    views.forEach((v) => { if (groups.indexOf(v.group || '') < 0) groups.push(v.group || ''); });
    return (
      <div className="hub sectioned">
        <div className="tabs vertical">
          {groups.map((g) => <React.Fragment key={g || '-'}>{g ? <div className="hub-group">{g}</div> : null}{views.filter((v) => (v.group || '') === g).map(button)}</React.Fragment>)}
        </div>
        <div className="hub-body"><Suspense fallback={<Loading />}>{body}</Suspense></div>
      </div>
    );
  }
  return (
    <div className="hub">
      {views.length > 1 ? <div className="tabs">{views.map(button)}</div> : null}
      <Suspense fallback={<Loading />}>{body}</Suspense>
    </div>
  );
}

// The Eagle Engine section: when the IDE works with the Eagle Engine on this computer, its start / restart / stop and
// folders on top (lib/local-server.js), then its settings, database, services and maintenance (one page, no repeats).
function EngineView() {
  const [local, setLocal] = useState<boolean | null>(null);
  useEffect(() => {
    const b: any = bridge;
    if (!b.localServer) { setLocal(false); return; }
    b.localServer().then((s: any) => setLocal(!!(s && s.found && s.connected))).catch(() => setLocal(false));
  }, []);
  if (local === null) return <Loading />;
  return <div className="engine-view">{local ? <LocalEngineBar /> : null}<AdminHost page="system" local={local} /></div>;
}

// ---------------------------------------------------------------- resource designers
export interface DesignerProps {
  res: Resource;
  content: any;
  setContent(c: any): void;
  active: boolean;
  tabKey: string;
  save(): Promise<void>;
  readOnly: boolean;
  register(c: Commands): void;
}

// Leaflet and the offline world atlas load only when a map is opened.
const MapDesigner = lazy(LOAD.map);
const SceneDesigner = lazy(LOAD.scene);

const DESIGNERS: Record<string, React.ComponentType<DesignerProps>> = {
  form: InterfaceDesigner, page: InterfaceDesigner, dashboard: InterfaceDesigner, component: InterfaceDesigner,
  datamodel: DataModeler, report: ReportDesigner, spreadsheet: SpreadsheetEditor, api: ApiDesigner,
  map: MapDesigner, scene: SceneDesigner, ioconfig: IoConfigEditor, cpsconfig: CpsProgramEditor, testsuite: TestSuiteEditor, app: AppDesigner, decision: DecisionDesigner, plugin: PluginDesigner
};

function ResourceHost({ id, active }: { id: number; tab: Tab; active: boolean }) {
  const ws = useWs();
  const [res, setRes] = useState<Resource | null>(null);
  const [content, setContentState] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirtyState] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<null | 'props' | 'versions'>(null);
  // Commands the designer adds (run, test, ...). Kept outside React state: designers register them after every render.
  const extra = useRef<Commands>({});
  const key = tabId('resource', id);

  const load = useCallback(async () => {
    try { const r = await get<Resource>('/resources/' + id); setRes(r); setContentState(r.content); setDirtyState(false); ws.setDirty(key, false); setError(null); }
    catch (e: any) { setError(e.message); }
  }, [id, key, ws.setDirty]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);

  const setContent = useCallback((c: any) => { setContentState(c); setDirtyState(true); ws.setDirty(key, true); }, [key, ws.setDirty]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveWith = useCallback(async (patch: any) => {
    if (!res) return;
    setBusy(true);
    try {
      const r = await put<Resource>('/resources/' + res.id, Object.assign({ baseVersion: res.version, content }, patch));
      setRes(r); setContentState(r.content); setDirtyState(false); ws.setDirty(key, false);
      ws.log('success', kindInfo(r.kind).label, r.code + ' saved (version ' + r.version + ')');
      ws.rename(key, r.code);
      ws.refresh();
    } catch (e: any) {
      ws.log('error', kindInfo(res.kind).label, res.code + ': ' + errorText(e));
      if (Array.isArray(e.details)) e.details.forEach((d: string) => ws.log('error', res.code, typeof d === 'string' ? d : JSON.stringify(d)));
      ws.toast(e instanceof ApiError && e.status === 409 ? e.message : 'Save failed: ' + errorText(e), 'error');
      throw e;
    } finally { setBusy(false); }
  }, [res, content, key, ws]);
  const save = useCallback(() => saveWith({}).catch(() => undefined), [saveWith]);
  useSaveKey(active, save);
  const saveRef = useRef(save); saveRef.current = save;
  useCommands(key, Object.assign({ save }, extra.current));
  const register = useCallback((c: Commands) => { extra.current = c; setCommands(key, Object.assign({ save: () => saveRef.current() }, c)); }, [key]);

  if (error) return <div className="pad"><ErrorBox error={error} /></div>;
  if (!res || content === null) return <Loading />;
  const D = DESIGNERS[res.kind];
  const info = kindInfo(res.kind);
  const licensed = ws.allows('kind:' + res.kind);
  const readOnly = !!res.packageId || !ws.can('projects.manage') || !licensed;
  return (
    <div className="designer">
      <div className="designer-head">
        <Icon name={info.icon} size={20} className={'c-' + info.color} />
        <div className="title"><b>{info.label}: {res.name}</b><small>{res.code} · v{res.version}{res.projectCode ? ' · ' + res.projectCode : ''} · {res.domain.toUpperCase()}{res.updatedBy ? ' · saved by ' + res.updatedBy + ' ' + fmtTime(res.updatedAt) : ''}</small></div>
        {readOnly ? <Badge status="disabled">{res.packageId ? 'From package (read-only)' : !licensed ? 'Read-only: needs the ' + ws.needs('kind:' + res.kind) + ' license role' : 'Read-only'}</Badge> : null}
        {dirty ? <Badge status="pending">Unsaved</Badge> : null}
        <span className="grow" />
        <Btn small icon="sliders" onClick={() => setDialog('props')}>Properties</Btn>
        <Btn small icon="history" onClick={() => setDialog('versions')}>Versions</Btn>
        <Btn small icon="refresh" onClick={() => { if (!dirty || window.confirm('Discard unsaved changes?')) load(); }}>Reload</Btn>
        <Btn small kind="primary" icon="save" busy={busy} disabled={readOnly || !dirty} onClick={save}>Save</Btn>
      </div>
      {D ? <Suspense fallback={<Loading />}><D res={res} content={content} setContent={readOnly ? () => ws.toast('This ' + info.label + ' is read-only') : setContent} active={active} tabKey={key} save={() => saveWith({})} readOnly={readOnly} register={register} /></Suspense> : <Empty>No designer for {res.kind}</Empty>}
      {dialog === 'props' ? <ResourceProps res={res} readOnly={readOnly} onClose={() => setDialog(null)} onSave={(p) => saveWith(p)} onDeleted={() => { ws.close(key); ws.refresh(); }} /> : null}
      {dialog === 'versions' ? <VersionsDialog path={'/resources/' + res.id} current={res.version} onClose={() => setDialog(null)} onRestore={(c) => { setContent(c); setDialog(null); ws.toast('Earlier version loaded into the editor; save to keep it'); }} readOnly={readOnly} /> : null}
    </div>
  );
}

function ResourceProps({ res, readOnly, onClose, onSave, onDeleted }: { res: Resource; readOnly: boolean; onClose(): void; onSave(p: any): Promise<void>; onDeleted(): void }) {
  const ws = useWs();
  const [name, setName] = useState(res.name);
  const [description, setDescription] = useState(res.description || '');
  const [domain, setDomain] = useState<string>(res.domain);
  const [projectId, setProjectId] = useState<number | null>(res.projectId);
  const { data } = useLoad(() => get<{ items: Project[] }>('/projects'), []);
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={'Properties: ' + res.code} icon="sliders" onClose={onClose} footer={<>
      {!readOnly ? <Btn kind="danger" icon="trash" onClick={async () => {
        if (!window.confirm('Delete ' + kindInfo(res.kind).label + ' ' + res.code + '?' + (res.kind === 'datamodel' ? ' Tables already created in BizDB are kept.' : ''))) return;
        try { await del('/resources/' + res.id); ws.log('success', 'Explorer', res.code + ' deleted'); onClose(); onDeleted(); } catch (e: any) { ws.toast(errorText(e), 'error'); }
      }}>Delete</Btn> : null}
      <span className="grow" /><Btn onClick={onClose}>Close</Btn>
      <Btn kind="primary" busy={busy} disabled={readOnly} onClick={async () => { setBusy(true); try { await onSave({ name, description, domain, projectId }); onClose(); } catch (e) { /* reported */ } finally { setBusy(false); } }}>Apply</Btn></>}>
      <div className="form-grid">
        <Field label="Code"><Input value={res.code} disabled /></Field>
        <Field label="Kind"><Input value={kindInfo(res.kind).label} disabled /></Field>
        <Field label="Name"><Input value={name} onValue={setName} disabled={readOnly} /></Field>
        <Field label="Domain"><Select value={domain} onValue={setDomain} options={DOMAINS} disabled={readOnly} /></Field>
        <Field label="Project" wide><Select value={projectId || ''} onValue={(v) => setProjectId(Number(v) || null)} placeholder="(none)" disabled={readOnly} options={(data ? data.items : []).map((p) => ({ value: String(p.id), label: p.code + ' · ' + p.name }))} /></Field>
        <Field label="Description" wide><textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} disabled={readOnly} /></Field>
      </div>
    </Modal>
  );
}

// Version history of a resource or catalog item (path = /resources/1, /scripts/3, ...).
export function VersionsDialog({ path, current, onClose, onRestore, readOnly, render }: { path: string; current: number; onClose(): void; onRestore(content: any): void; readOnly?: boolean; render?: (content: any) => React.ReactNode }) {
  const { data, error } = useLoad(() => get<{ items: { version: number; changedBy: string; createdAt: string; size: number }[] }>(path + '/versions'), [path]);
  const [sel, setSel] = useState<{ version: number; content: any } | null>(null);
  return (
    <Modal title="Version history" icon="history" wide onClose={onClose} footer={<><Btn onClick={onClose}>Close</Btn>{sel && !readOnly ? <Btn kind="primary" icon="restart" onClick={() => onRestore(sel.content)}>Load version {sel.version} into editor</Btn> : null}</>}>
      {error ? <ErrorBox error={error} /> : null}
      <div className="versions">
        <div className="list">
          {(data ? data.items : []).map((v) => (
            <button key={v.version} className={sel && sel.version === v.version ? 'on' : ''} onClick={() => get<{ content: any }>(path + '/versions/' + v.version).then((r) => setSel({ version: v.version, content: r.content }))}>
              <b>v{v.version}</b>{v.version === current ? <Badge status="ok">current</Badge> : null}<small>{v.changedBy} · {fmtTime(v.createdAt)} · {v.size} B</small>
            </button>
          ))}
          {data && !data.items.length ? <div className="dim pad">No saved versions yet.</div> : null}
        </div>
        <div className="preview">{sel ? (render ? render(sel.content) : <pre className="code-view">{JSON.stringify(sel.content, null, 2)}</pre>) : <Empty icon="history">Choose a version to see its content.</Empty>}</div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- studio home pages
function StudioHome({ studio, active }: { studio: string; active: boolean }) {
  const ws = useWs();
  const s = STUDIOS.find((x) => x.id === studio)!;
  const [creating, setCreating] = useState<string | null>(null);
  const kinds = s.kinds || [];
  const catalog = kinds.filter((k) => k === 'activity' || k === 'script' || k === 'workflow');
  const res = kinds.filter((k) => RES_KINDS[k]);
  const { data, error, reload } = useLoad(async () => {
    const out: { kind: string; id: number; code: string; name: string; projectCode: string | null; version: number; updatedAt: string; extra?: string }[] = [];
    for (const k of catalog) {
      const r = await get<{ items: any[] }>('/' + (k === 'activity' ? 'activities' : k + 's'));
      r.items.forEach((x) => out.push({ kind: k, id: x.id, code: x.code, name: x.name, projectCode: x.projectCode, version: x.version, updatedAt: x.updatedAt, extra: x.type || (x.lines ? x.lines + ' lines' : x.nodeCount !== undefined ? x.nodeCount + ' steps' : '') }));
    }
    if (res.length) {
      const r = await get<{ items: Resource[] }>('/resources?kind=' + res.join(','));
      r.items.forEach((x) => out.push({ kind: x.kind, id: x.id, code: x.code, name: x.name, projectCode: x.projectCode, version: x.version, updatedAt: x.updatedAt }));
    }
    return out;
  }, [studio]);
  void active;
  if (studio === 'project') return <ProjectsHome />;

  const items = data || [];
  return (
    <div className="studio-home">
      <div className="studio-hero">
        <Icon name={s.icon} size={36} className={'c-' + s.color} />
        <div><h2>{s.label} Studio</h2><p>{s.desc}</p></div>
        <span className="grow" />
        {kinds.map((k) => <Btn key={k} kind="primary" icon="plus" onClick={() => setCreating(k)}>New {kindInfo(k).label}</Btn>)}
        <Btn icon="refresh" onClick={reload}>Refresh</Btn>
      </div>
      {studio === 'hardware' ? <HardwareStudio /> : null}
      {studio === 'models' ? <ModelsStudio /> : null}
      {studio === 'database' ? <div className="studio-extra"><Btn icon="table" onClick={() => ws.open('data', 'all', 'Business Data', 'table')}>Browse business data (BizDB app_ tables)</Btn></div> : null}
      {studio === 'database' ? <DataSources /> : null}
      {kinds.length ? (
        <div className="panel">
          <header><b>{kinds.map((k) => kindInfo(k).plural).join(', ')}</b><span className="grow" /><small>{items.length} item(s)</small></header>
          {error ? <ErrorBox error={error} /> : null}
          <table className="grid-table hover">
            <thead><tr><th>Kind</th><th>Code</th><th>Name</th><th>Project</th><th>Version</th><th>Details</th><th>Updated</th></tr></thead>
            <tbody>
              {items.map((x) => {
                const info = kindInfo(x.kind);
                return (
                  <tr key={x.kind + x.id} className="clickable" onClick={() => ws.open(RES_KINDS[x.kind] ? 'resource' : x.kind, x.id, x.code, info.icon)}>
                    <td><Icon name={info.icon} size={14} className={'c-' + info.color} /> {info.label}</td><td className="mono">{x.code}</td><td>{x.name}</td><td>{x.projectCode || '-'}</td><td>v{x.version}</td><td className="dim">{x.extra || ''}</td><td className="dim">{fmtTime(x.updatedAt)}</td>
                  </tr>
                );
              })}
              {data && !items.length ? <tr><td colSpan={7}><Empty icon={s.icon}>Nothing here yet. Create the first {kindInfo(kinds[0]).label}.</Empty></td></tr> : null}
            </tbody>
          </table>
        </div>
      ) : null}
      {creating ? <NewDialog initialKind={creating} onClose={() => { setCreating(null); reload(); }} /> : null}
    </div>
  );
}

function ProjectsHome() {
  const ws = useWs();
  const { data, error } = useLoad(() => get<{ items: Project[] }>('/projects'), []);
  return (
    <div className="studio-home">
      <div className="studio-hero"><Icon name="folder" size={36} className="c-blue" /><div><h2>Business Projects</h2><p>Projects group the activities, scripts, workflows, interfaces, reports and data models of one business application.</p></div></div>
      {error ? <ErrorBox error={error} /> : null}
      <div className="cards">
        {(data ? data.items : []).map((p) => (
          <button key={p.id} className={'project-card' + (p.id === ws.projectId ? ' current' : '')} onClick={() => { ws.setProjectId(p.id); ws.open('project', p.id, p.code, 'folder'); }}>
            <div className="row"><Icon name="folder" size={22} className="c-yellow" /><b>{p.code}</b><span className="grow" /><Badge status={p.status}>{p.status}</Badge></div>
            <div>{p.name}</div>
            <small className="dim">{p.domain.toUpperCase()} · v{p.version} · {p.counts.activities} activities · {p.counts.scripts} scripts · {p.counts.workflows} workflows</small>
            <small className="dim">Updated {fmtTime(p.updatedAt)}{p.packageName ? ' · package ' + p.packageName : ''}</small>
          </button>
        ))}
      </div>
    </div>
  );
}

