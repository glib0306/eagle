// Business Project studio: overview (actions, information, modules, timeline, status), properties,
// contents, packages and executions; deploy / stop and package build.
import { useCallback, useEffect, useState } from 'react';
import { get, put, post, del, Project, Resource, Execution, errorText } from '../api';
import { Tab, useWs, useLoad, tabId } from '../store';
import { Btn, Field, Input, Select, Badge, Panel, Loading, ErrorBox, fmtTime, fmtDur, useRun, useSaveKey, DOMAINS, PromptDialog, Tabs, HeroCard, useToolbox } from '../ui';
import { Icon } from '@shared/icons';
import { RES_KINDS, kindInfo, useCommands } from '../kinds';
import { NewDialog, openStudio } from '../App';
import { ActionCards, ModuleTiles, Timeline, ProgressRows, QuickActions, span } from '../overview';
import GenerateAppDialog from './GenerateApp';

interface Item { id: number; code: string; name: string; type?: string; version?: number; createdAt?: string; updatedAt?: string }
interface ProjectDetail extends Project { activities: Item[]; scripts: Item[]; workflows: Item[]; packages: any[] }

const TILE_COLORS: Record<string, string> = { activity: 'blue', script: 'cyan', workflow: 'orange', form: 'purple', page: 'purple', dashboard_res: 'green', report: 'yellow', datamodel: 'green', api: 'cyan', map: 'green', spreadsheet: 'green', ioconfig: 'red', cpsconfig: 'orange', testsuite: 'yellow' };

interface Problem { severity: 'error' | 'warning'; kind: string; code: string; id: number; message: string }
interface CheckResult { problems: Problem[]; checked: Record<string, number>; errors: number; warnings: number }

export default function ProjectEditor({ id, tab, active }: { id: number; tab: Tab; active: boolean }) {
  const ws = useWs();
  const key = tabId('project', id);
  const { data, error, reload, setData } = useLoad(() => get<ProjectDetail>('/projects/' + id), [id]);
  const res = useLoad(() => get<{ items: Resource[] }>('/resources?projectId=' + id), [id]);
  const all = useLoad(() => get<{ items: Project[] }>('/projects'), [id]);
  const execs = useLoad(() => get<{ items: Execution[] }>('/executions?limit=200').then((r) => r.items).catch(() => [] as Execution[]), [id]);
  const [form, setForm] = useState<{ name: string; description: string; domain: string; version: string; industry: string } | null>(null);
  const users = useLoad(() => get<{ items: { username: string; active: boolean }[] }>('/users').then((r) => r.items.filter((u) => u.active).map((u) => u.username)).catch(() => [] as string[]), []);
  const [creating, setCreating] = useState<string | null>(null);
  const [building, setBuilding] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [dup, setDup] = useState(false);
  const [sub, setSub] = useState('overview');
  const [check, setCheck] = useState<CheckResult | null>(null);
  const { run, busy } = useRun('Project');
  useEffect(() => { if (data) setForm({ name: data.name, description: data.description || '', domain: data.domain, version: data.version, industry: data.industry || '' }); }, [data]);
  const dirty = !!(data && form && (form.name !== data.name || form.description !== (data.description || '') || form.domain !== data.domain || form.version !== data.version));
  useEffect(() => { ws.setDirty(key, dirty); }, [dirty, key]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useCallback(() => { if (form && dirty) run('Save project', async () => { const p = await put<Project>('/projects/' + id, form); setData(Object.assign({}, data, p)); ws.refresh(); }, 'Project saved'); }, [form, dirty, id, data]); // eslint-disable-line react-hooks/exhaustive-deps
  const action = (a: 'deploy' | 'stop') => run(a === 'deploy' ? 'Deploy' : 'Stop', async () => {
    const p = await post<Project>('/projects/' + id + '/' + a);
    ws.log('success', 'Project', p.code + (a === 'deploy' ? ' deployed: its activities, scripts and workflows can now run on Eagle Engine' : ' stopped'));
    reload(); ws.refresh();
  }).then(() => undefined);
  // Consistency check of every item and its references (missing activities, tables, roles, ...).
  const runCheck = () => run('Check', async () => {
    const r = await get<CheckResult>('/projects/' + id + '/check');
    setCheck(r); setSub('check');
    r.problems.forEach((p) => ws.log(p.severity === 'error' ? 'error' : 'warn', p.code, p.message));
    ws.log(r.errors ? 'error' : 'success', 'Project', 'Check: ' + r.errors + ' error(s), ' + r.warnings + ' warning(s)');
  }).then(() => undefined);
  useSaveKey(active, save);
  useCommands(key, { save, deploy: () => action('deploy'), validate: runCheck });

  const manage = ws.can('projects.manage');
  const canPkg = ws.can('packages.manage');
  const newItem = (kind: string) => { if (!manage) return; ws.setProjectId(id); setCreating(kind); };
  useToolbox(() => ({
    title: 'Project Tools',
    groups: [{
      items: [
        { icon: 'zap', label: 'New Activity', disabled: !manage, run: () => newItem('activity') },
        { icon: 'code', label: 'New Script', disabled: !manage, run: () => newItem('script') },
        { icon: 'workflow', label: 'New Workflow', disabled: !manage, run: () => newItem('workflow') },
        { icon: 'form', label: 'New Form', disabled: !manage, run: () => newItem('form') },
        { icon: 'db', label: 'Data Model', disabled: !manage, run: () => newItem('datamodel') },
        { icon: 'report', label: 'New Report', disabled: !manage, run: () => newItem('report') },
        { icon: 'check', label: 'Check', title: 'Checks every item of the project and what it refers to', run: runCheck },
        { icon: 'rocket', label: 'Deploy', disabled: !manage, run: () => action('deploy') },
        { icon: 'stop', label: 'Stop', disabled: !manage, run: () => action('stop') },
        { icon: 'package', label: 'Build Package', disabled: !canPkg, run: () => setBuilding(true) },
        { icon: 'test', label: 'Test', run: () => openStudio(ws, 'simulation') }
      ]
    }]
  }), [manage, canPkg, id]);
  useEffect(() => {
    if (!data) return;
    const n = data.activities.length + data.scripts.length + data.workflows.length + (res.data ? res.data.items.length : 0);
    ws.setStatus({ Project: data.code, Type: 'Business Project', Modules: String(n), Version: data.version });
  }, [data, res.data]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <div className="pad"><ErrorBox error={error} /></div>;
  if (!data || !form) return <Loading />;
  const resources = res.data ? res.data.items : [];
  const groups: { kind: string; items: { id: number; code: string; name: string; tab: string; extra?: string; createdAt?: string; updatedAt?: string }[] }[] = [
    { kind: 'activity', items: data.activities.map((a) => ({ id: a.id, code: a.code, name: a.name, tab: 'activity', extra: a.type, createdAt: a.createdAt, updatedAt: a.updatedAt })) },
    { kind: 'script', items: data.scripts.map((a) => ({ id: a.id, code: a.code, name: a.name, tab: 'script', createdAt: a.createdAt, updatedAt: a.updatedAt })) },
    { kind: 'workflow', items: data.workflows.map((a) => ({ id: a.id, code: a.code, name: a.name, tab: 'workflow', createdAt: a.createdAt, updatedAt: a.updatedAt })) }
  ].concat(Object.keys(RES_KINDS).map((k) => ({ kind: k, items: resources.filter((r) => r.kind === k).map((r) => ({ id: r.id, code: r.code, name: r.name, tab: 'resource', extra: 'v' + r.version, createdAt: (r as any).createdAt as string | undefined, updatedAt: r.updatedAt })) })));
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  const codes = new Set(groups.slice(0, 3).reduce((a, g) => a.concat(g.items.map((i) => i.code)), [] as string[]));
  const projectRuns = (execs.data || []).filter((e) => codes.has(e.targetCode));
  const okRuns = projectRuns.filter((e) => e.status === 'completed').length;
  const latestPkg = data.packages[0];
  const deployed = data.status === 'deployed';
  const openProblem = (p: Problem) => ws.open(['activity', 'script', 'workflow'].indexOf(p.kind) >= 0 ? p.kind : 'resource', p.id, p.code, kindInfo(p.kind).icon);
  const openGroup = (kind: string) => { const g = groups.find((x) => x.kind === kind); if (g && g.items.length === 1) ws.open(g.items[0].tab, g.items[0].id, g.items[0].code, kindInfo(kind).icon); else setSub('contents'); };

  // Timeline rows: one per kind of design (first created → last changed), then deployment and packages.
  const timeline = groups.filter((g) => g.items.length).map((g) => {
    const s = span(g.items.map((i) => i.createdAt).concat(g.items.map((i) => i.updatedAt)));
    return { label: kindInfo(g.kind).plural, start: s.start, end: s.end, color: 'var(--' + (TILE_COLORS[g.kind] || 'blue') + ')', detail: g.items.length + ' item(s)' };
  });
  timeline.unshift({ label: 'Project', start: data.createdAt || null, end: data.updatedAt, color: 'var(--purple)', detail: 'created → last change' });
  if (data.packages.length) { const s = span(data.packages.map((k: any) => k.createdAt)); timeline.push({ label: 'Packages', start: s.start, end: s.end, color: 'var(--yellow)', detail: data.packages.length + ' build(s)' }); }
  if (data.deployedAt) timeline.push({ label: 'Deployment', start: data.deployedAt, end: data.deployedAt, color: 'var(--green)', detail: data.status });

  const head = (
    <div className="designer-head">
      <Icon name="folder" size={22} className="c-yellow" />
      <div className="title"><b>Business Project: {data.code}</b><small>{data.name} · {data.domain.toUpperCase()} · v{data.version} · {data.deployedAt ? 'deployed ' + fmtTime(data.deployedAt) : 'never deployed'}</small></div>
      <Badge status={data.status}>{data.status}</Badge>
      <span className="grow" />
      <Btn small icon="check" onClick={() => ws.setProjectId(id)} disabled={ws.projectId === id}>{ws.projectId === id ? 'Current project' : 'Make current'}</Btn>
      <Btn small kind="success" icon="rocket" busy={busy === 'Deploy'} disabled={!manage} onClick={() => action('deploy')}>Deploy</Btn>
      <Btn small icon="stop" busy={busy === 'Stop'} disabled={!manage || !deployed} onClick={() => action('stop')}>Stop</Btn>
      <Btn small icon="zap" disabled={!manage} title="A data model and an application from a short description" onClick={() => setGenerating(true)}>Generate App</Btn>
      <Btn small icon="package" disabled={!canPkg} onClick={() => setBuilding(true)}>Build package</Btn>
      <Btn small kind="primary" icon="save" disabled={!dirty || !manage} busy={busy === 'Save project'} onClick={save}>Save</Btn>
    </div>
  );

  const overview = (
    <div className="overview">
      <HeroCard icon="folder" color="yellow" title={data.name + ' (' + data.code + ')'} subtitle={data.description || 'Business project: activities, scripts, workflows and designs deployed together to Eagle Engine.'} domain={data.domain} />
      <ActionCards cards={[
        { icon: 'zap', color: 'blue', title: 'Design Activity', sub: 'New Business Activity', disabled: !manage, hint: 'Needs projects.manage', run: () => newItem('activity') },
        { icon: 'workflow', color: 'orange', title: 'Design Process', sub: 'New workflow', disabled: !manage, hint: 'Needs projects.manage', run: () => newItem('workflow') },
        { icon: 'form', color: 'purple', title: 'Design Interface', sub: 'Form, page or dashboard', disabled: !manage, hint: 'Needs projects.manage', run: () => newItem('form') },
        { icon: 'rocket', color: 'green', title: 'Validate & Deploy', sub: deployed ? 'Redeploy to Eagle Engine' : 'Deploy to Eagle Engine', disabled: !manage, hint: 'Needs projects.manage', run: () => action('deploy') },
        { icon: 'package', color: 'yellow', title: 'Build Package', sub: latestPkg ? 'Last: ' + latestPkg.name + ' ' + latestPkg.version : 'Package for distribution', disabled: !canPkg, hint: 'Needs packages.manage', run: () => setBuilding(true) }
      ]} />
      <div className="overview-grid">
        <Panel title="Project Information" icon="info">
          <table className="info-table"><tbody>
            <tr><th>Project Code</th><td className="mono">{data.code}</td></tr>
            <tr><th>Project Name</th><td>{data.name}</td></tr>
            <tr><th>Project Type</th><td>Business Project · {data.domain === 'common' ? 'ERP + MES + CPS' : data.domain.toUpperCase()}</td></tr>
            <tr><th>Version</th><td>{data.version}</td></tr>
            <tr><th>Created</th><td>{fmtTime(data.createdAt)}{data.createdBy ? ' by ' + data.createdBy : ''}</td></tr>
            <tr><th>Status</th><td><Badge status={data.status}>{deployed ? 'Deployed' : data.status === 'stopped' ? 'Stopped' : 'In Development'}</Badge></td></tr>
          </tbody></table>
        </Panel>
        <Panel title="Business Modules" icon="layers" actions={manage ? <Btn small kind="success" icon="plus" onClick={() => newItem('activity')}>Add</Btn> : null}>
          <ModuleTiles tiles={groups.filter((g, i) => i < 3 || g.items.length).slice(0, 8).map((g) => ({ icon: kindInfo(g.kind).icon, color: TILE_COLORS[g.kind] || 'blue', label: kindInfo(g.kind).plural, count: g.items.length, run: () => (g.items.length ? openGroup(g.kind) : newItem(g.kind)) }))} />
        </Panel>
        <Panel title="Project Status" icon="gauge">
          <ProgressRows rows={[
            { label: 'Design', value: Math.min(100, (groups.filter((g) => g.items.length).length / 3) * 100), color: 'var(--blue)', text: total + ' item(s)' },
            { label: 'Deployment', value: deployed ? 100 : 0, color: 'var(--green)', text: deployed ? 'Deployed' : 'Not deployed' },
            { label: 'Test runs', value: projectRuns.length ? (okRuns / projectRuns.length) * 100 : 0, color: 'var(--cyan)', text: projectRuns.length ? okRuns + '/' + projectRuns.length + ' ok' : 'none' },
            { label: 'Packaging', value: latestPkg ? (latestPkg.version === data.version ? 100 : 50) : 0, color: 'var(--yellow)', text: latestPkg ? latestPkg.version : 'none' }
          ]} />
        </Panel>
        <Panel title="Recent Projects" icon="folder">
          <table className="grid-table hover">
            <thead><tr><th>#</th><th>Project</th><th>Type</th><th>Modified</th><th>Status</th></tr></thead>
            <tbody>{(all.data ? all.data.items.slice().sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, 5) : []).map((p, i) => (
              <tr key={p.id} className={'clickable' + (p.id === id ? ' on' : '')} onClick={() => ws.open('project', p.id, p.code, 'folder')}><td className="dim">{i + 1}</td><td className="c-blue">{p.code}</td><td>{p.domain === 'common' ? 'ERP + MES + CPS' : p.domain.toUpperCase()}</td><td className="dim">{fmtTime(p.updatedAt)}</td><td><Badge status={p.status}>{p.status === 'deployed' ? 'Deployed' : p.status === 'stopped' ? 'Stopped' : 'In Development'}</Badge></td></tr>
            ))}</tbody>
          </table>
        </Panel>
        <Panel title="Project Timeline" icon="gantt" className="span-2"><Timeline rows={timeline} /></Panel>
        <Panel title="Quick Actions" icon="zap">
          <QuickActions actions={[
            { icon: 'check', label: 'Validate', disabled: !manage, run: () => action('deploy') },
            { icon: 'test', label: 'Test', run: () => openStudio(ws, 'simulation') },
            { icon: 'rocket', label: 'Deploy', disabled: !manage, run: () => action('deploy') },
            { icon: 'package', label: 'Export', disabled: !canPkg, run: () => setBuilding(true) },
            { icon: 'download', label: 'Install', run: () => openStudio(ws, 'packages') },
            { icon: 'stop', label: 'Stop', disabled: !manage || !deployed, run: () => action('stop') }
          ]} />
        </Panel>
      </div>
    </div>
  );

  return (
    <div className="designer">
      {head}
      <div className="sub-tabs"><Tabs value={sub} onChange={setSub} tabs={[{ id: 'overview', label: 'Overview' }, { id: 'props', label: 'Properties' }, { id: 'contents', label: 'Contents (' + total + ')' }, { id: 'packages', label: 'Packages (' + data.packages.length + ')' }, { id: 'check', label: check ? 'Check (' + (check.errors + check.warnings) + ')' : 'Check' }, { id: 'log', label: 'Log' }]} /></div>
      <div className="scroll grow-1">
        {sub === 'overview' ? overview : null}
        {sub === 'props' ? (
          <div className="pad">
            <Panel title="Project properties" icon="sliders">
              <div className="form-grid">
                <Field label="Code"><Input value={data.code} disabled /></Field>
                <Field label="Name"><Input value={form.name} disabled={!manage} onValue={(v) => setForm(Object.assign({}, form, { name: v }))} /></Field>
                <Field label="Domain"><Select value={form.domain} disabled={!manage} onValue={(v) => setForm(Object.assign({}, form, { domain: v }))} options={DOMAINS} /></Field>
                <Field label="Version" hint="MAJOR.MINOR.PATCH; packages are built with this version"><Input value={form.version} disabled={!manage} onValue={(v) => setForm(Object.assign({}, form, { version: v }))} /></Field>
                <Field label="Industry"><Input value={form.industry} disabled={!manage} placeholder="e.g. Manufacturing" onValue={(v) => setForm(Object.assign({}, form, { industry: v }))} /></Field>
                <Field label="Owner" hint="Responsible for the application; changed at once">
                  <Select value={data.owner || ''} disabled={!manage} onValue={(v) => run('Owner', async () => { const p = await put<Project>('/projects/' + id + '/owner', { owner: v }); setData(Object.assign({}, data, p)); }, 'Owner changed')} options={(users.data || []).concat(data.owner && (users.data || []).indexOf(data.owner) < 0 ? [data.owner] : [])} />
                </Field>
                <Field label="Description" wide><textarea rows={3} value={form.description} disabled={!manage} onChange={(e) => setForm(Object.assign({}, form, { description: e.target.value }))} /></Field>
              </div>
              <div className="row gap">
                <Btn small icon="copy" disabled={!manage} onClick={() => setDup(true)}>Duplicate</Btn>
                {data.status === 'archived'
                  ? <Btn small icon="undo" disabled={!manage} onClick={() => run('Restore', async () => { const p = await post<Project>('/projects/' + id + '/restore'); setData(Object.assign({}, data, p)); ws.refresh(); }, 'Project restored')}>Restore</Btn>
                  : <Btn small icon="archive" disabled={!manage || data.status === 'deployed'} title={data.status === 'deployed' ? 'Stop the project first' : 'Put the project away: hidden from lists, nothing can be changed or deployed until restored'} onClick={() => {
                      if (!window.confirm('Archive project ' + data.code + '? It is hidden from the lists and cannot be changed or deployed until it is restored.')) return;
                      run('Archive', async () => { const p = await post<Project>('/projects/' + id + '/archive'); setData(Object.assign({}, data, p)); ws.refresh(); }, 'Project archived');
                    }}>Archive</Btn>}
                <Btn small kind="danger" icon="trash" disabled={!manage} onClick={() => {
                  if (!window.confirm('Delete project ' + data.code + '? Only empty, stopped projects can be deleted.')) return;
                  run('Delete project', async () => { await del('/projects/' + id); ws.close(key); ws.refresh(); if (ws.projectId === id) ws.setProjectId(null); }, 'Project deleted');
                }}>Delete project</Btn>
              </div>
            </Panel>
          </div>
        ) : null}
        {sub === 'contents' ? (
          <div className="pad">
            <div className="contents-grid">
              {groups.map((g) => {
                const info = kindInfo(g.kind);
                return (
                  <div key={g.kind} className="contents-group">
                    <header><Icon name={info.icon} size={15} className={'c-' + info.color} /><b>{info.plural}</b><small>{g.items.length}</small><span className="grow" />
                      {manage ? <button className="x" title={'New ' + info.label} onClick={() => newItem(g.kind)}><Icon name="plus" size={13} /></button> : null}</header>
                    {g.items.map((it) => <div key={it.id} className="list-row clickable" onClick={() => ws.open(it.tab, it.id, it.code, info.icon)}><span className="mono">{it.code}</span><span className="dim grow">{it.name}</span><small className="dim">{it.extra || ''}</small></div>)}
                    {!g.items.length ? <div className="dim small">none</div> : null}
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}
        {sub === 'packages' ? (
          <div className="pad">
            <table className="grid-table hover">
              <thead><tr><th>Package</th><th>Version</th><th>Status</th><th>Built</th></tr></thead>
              <tbody>
                {data.packages.map((k: any) => <tr key={k.id} className="clickable" onClick={() => ws.open('packages', 'all', 'Package Manager', 'package')}><td>{k.name}</td><td>{k.version}</td><td><Badge status={k.status} /></td><td className="dim">{fmtTime(k.createdAt)}</td></tr>)}
                {!data.packages.length ? <tr><td colSpan={4} className="dim">No packages yet.</td></tr> : null}
              </tbody>
            </table>
          </div>
        ) : null}
        {sub === 'check' ? (
          <div className="pad">
            <div className="project-check-bar"><Btn small kind="primary" icon="check" busy={busy === 'Check'} onClick={runCheck}>Check project</Btn>
              {check ? <span className={check.errors ? 'c-red' : check.warnings ? 'c-yellow' : 'c-green'}>{check.errors + ' error(s), ' + check.warnings + ' warning(s)'}</span> : <span className="dim">Checks every item of the project and what it refers to: activities, scripts, workflows, decision tables, forms, views, data model tables, roles and users.</span>}</div>
            {check ? (
              <table className="grid-table hover project-check">
                <thead><tr><th /><th>Kind</th><th>Item</th><th>Problem</th></tr></thead>
                <tbody>
                  {check.problems.map((p, i) => <tr key={i} className="clickable" onClick={() => openProblem(p)}><td><Icon name={p.severity === 'error' ? 'alert' : 'info'} size={14} className={p.severity === 'error' ? 'c-red' : 'c-yellow'} /></td><td>{kindInfo(p.kind).label}</td><td className="mono c-blue">{p.code}</td><td>{p.message}</td></tr>)}
                  {!check.problems.length ? <tr><td colSpan={4} className="c-green"><Icon name="checkCircle" size={14} /> No problems found</td></tr> : null}
                </tbody>
              </table>
            ) : null}
          </div>
        ) : null}
        {sub === 'log' ? (
          <div className="pad">
            <table className="grid-table hover">
              <thead><tr><th>#</th><th>Type</th><th>Target</th><th>Status</th><th>User</th><th>Queued</th><th>Duration</th></tr></thead>
              <tbody>
                {projectRuns.map((e) => <tr key={e.id} className="clickable" onClick={() => ws.open('debug', e.id, 'Execution #' + e.id, 'bug')}><td>{e.id}</td><td>{e.type}</td><td className="mono">{e.targetCode}</td><td><Badge status={e.status} /></td><td>{e.username}</td><td className="dim">{fmtTime(e.queuedAt)}</td><td>{fmtDur(e.durationMs)}</td></tr>)}
                {!projectRuns.length ? <tr><td colSpan={7} className="dim">No executions of this project's activities, scripts or workflows in the last 200 runs.</td></tr> : null}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
      {creating ? <NewDialog initialKind={creating} onClose={() => { setCreating(null); reload(); res.reload(); }} /> : null}
      {dup ? <PromptDialog title={'Duplicate ' + data.code} submitLabel="Duplicate" onClose={() => setDup(false)}
        fields={[{ name: 'code', label: 'Code of the copy', value: data.code + '_COPY' }, { name: 'name', label: 'Name', value: data.name + ' (copy)' }, { name: 'suffix', label: 'Suffix of the copied items', value: 'COPY', hint: 'BA_Order becomes BA_Order_COPY; references between the items are renamed too. Data models are shared: the copy uses the same tables.' }]}
        onSubmit={(v) => run('Duplicate', async () => { const r = await post<{ project: Project; copied: any }>('/projects/' + id + '/duplicate', v); ws.refresh(); ws.open('project', r.project.id, r.project.code, 'folder'); }, 'Project duplicated')} /> : null}
      {generating ? <GenerateAppDialog projectId={id} onClose={() => setGenerating(false)} onDone={() => { res.reload(); reload(); }} /> : null}
      {building ? <PromptDialog title={'Build package from ' + data.code} submitLabel="Build" onClose={() => setBuilding(false)}
        fields={[{ name: 'name', label: 'Package name', value: data.code }, { name: 'version', label: 'Version', value: data.version, hint: 'Must be higher than every existing version of this package' }, { name: 'deps', label: 'Dependencies (name@range, comma separated)', value: '' }, { name: 'description', label: 'Description', value: data.description || '' }]}
        onSubmit={async (v) => {
          const dependencies: Record<string, string> = {};
          v.deps.split(',').map((s) => s.trim()).filter(Boolean).forEach((s) => { const i = s.lastIndexOf('@'); if (i > 0) dependencies[s.slice(0, i)] = s.slice(i + 1); else dependencies[s] = '*'; });
          try {
            const k = await post<any>('/packages/build', { projectId: id, name: v.name, version: v.version, description: v.description, dependencies });
            ws.log('success', 'Package', 'Built ' + k.name + ' ' + k.version + ' (' + Object.keys(k.summary).map((x) => k.summary[x] + ' ' + x).join(', ') + ')');
            reload(); ws.refresh();
          } catch (e: any) { ws.log('error', 'Package', errorText(e)); throw e; }
        }} />
        : null}
    </div>
  );
  void tab;
}
