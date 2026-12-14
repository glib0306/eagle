// Business Activity studio: type and implementation, arguments, handler configuration, test runs, log, versions.
import { useCallback, useEffect, useState } from 'react';
import { get, put, del, Activity, Script, Workflow, Execution, Project, runAndWait, errorText, ArgDef } from '../api';
import { Tab, useWs, useLoad, tabId } from '../store';
import { Btn, Field, Input, Select, Toggle, Badge, Panel, Tabs, Loading, ErrorBox, JsonBox, ArgsEditor, fmtTime, fmtDur, useRun, useSaveKey, DOMAINS, Empty, HeroCard, useToolbox } from '../ui';
import { Icon } from '@shared/icons';
import { useCommands } from '../kinds';
import { VersionsDialog } from './index';
import { NewDialog } from '../App';

interface Handler { name: string; domain: string; description: string; permission: string | null; inputs: ArgDef[] }
type Form = { name: string; description: string; domain: string; projectId: number | null; timeoutMs: string; type: string; handler: string; script: string; workflow: string; inputArgs: ArgDef[]; outputArgs: ArgDef[]; config: any; requiredPermission: string; enabled: boolean; grants: string; lockConfig: boolean };

function toForm(a: Activity): Form {
  return { name: a.name, description: a.description || '', domain: a.domain, projectId: a.projectId, timeoutMs: a.timeoutMs ? String(a.timeoutMs) : '', type: a.type, handler: a.handler || '',
    script: a.scriptCode || '', workflow: a.workflowCode || '', inputArgs: a.inputArgs || [], outputArgs: a.outputArgs || [], config: a.config || {}, requiredPermission: a.requiredPermission || '', enabled: a.enabled,
    grants: (a.grants || []).join('; '), lockConfig: !!a.lockConfig };
}

export default function ActivityEditor({ id, tab, active }: { id: number; tab: Tab; active: boolean }) {
  const ws = useWs();
  const key = tabId('activity', id);
  const [act, setAct] = useState<Activity | null>(null);
  const [form, setFormState] = useState<Form | null>(null);
  const [dirty, setDirtyState] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState('design');
  const [versions, setVersions] = useState(false);
  const [testInput, setTestInput] = useState<any>({});
  const [test, setTest] = useState<Execution | null>(null);
  const [creating, setCreating] = useState<string | null>(null);
  const { run, busy } = useRun('Activity');
  const handlers = useLoad(() => get<{ items: Handler[] }>('/handlers'), []);
  const scripts = useLoad(() => get<{ items: Script[] }>('/scripts'), []);
  const workflows = useLoad(() => get<{ items: Workflow[] }>('/workflows'), []);
  const projects = useLoad(() => get<{ items: Project[] }>('/projects'), []);
  const history = useLoad(() => get<{ items: Execution[] }>('/executions?limit=30&type=activity&q=' + encodeURIComponent(act ? act.code : '')).catch(() => ({ items: [] as Execution[] })), [act && act.code]);

  const load = useCallback(() => get<Activity>('/activities/' + id).then((a) => { setAct(a); setFormState(toForm(a)); setDirtyState(false); ws.setDirty(key, false); }).catch((e) => setError(e.message)), [id, key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [load]);
  const setForm = (f: Form) => { setFormState(f); setDirtyState(true); ws.setDirty(key, true); };
  const upd = (patch: Partial<Form>) => form && setForm(Object.assign({}, form, patch));

  const save = useCallback(async () => {
    if (!form || !act) return;
    await run('Save', async () => {
      const body = Object.assign({}, form, { timeoutMs: form.timeoutMs ? Number(form.timeoutMs) : null, requiredPermission: form.requiredPermission || null,
        grants: form.grants.split(/\s*;\s*|\n/).map((g) => g.trim()).filter(Boolean) });
      const a = await put<Activity>('/activities/' + id, body);
      setAct(a); setFormState(toForm(a)); setDirtyState(false); ws.setDirty(key, false); ws.refresh();
      ws.log('success', 'Activity', a.code + ' saved (version ' + a.version + ')');
    });
  }, [form, act, id, key]); // eslint-disable-line react-hooks/exhaustive-deps

  const runTest = useCallback(async () => {
    if (!act) return;
    if (dirty) { ws.toast('Save the activity before testing it: tests run the saved version on Eagle Engine', 'error'); return; }
    setView('test'); setTest(null);
    await run('Run', async () => {
      ws.log('info', 'Activity', 'Running ' + act.code + ' with ' + JSON.stringify(testInput));
      const e = await runAndWait('activity', act.code, testInput, setTest);
      setTest(e);
      ws.log(e.status === 'completed' ? 'success' : 'error', 'Activity', act.code + ' ' + e.status + ' in ' + fmtDur(e.durationMs) + (e.error ? ': ' + e.error : ''));
      history.reload();
    });
  }, [act, dirty, testInput]); // eslint-disable-line react-hooks/exhaustive-deps

  useSaveKey(active, save);
  useCommands(key, { save, run: runTest, test: runTest, validate: save });
  const canEdit = !!act && !act.packageName && ws.can('activities.manage');
  const openImpl = () => {
    if (!form) return;
    if (form.type === 'scripting') { const s0 = scripts.data && scripts.data.items.find((x) => x.code === form.script); if (s0) ws.open('script', s0.id, s0.code, 'code'); }
    if (form.type === 'process') { const w0 = workflows.data && workflows.data.items.find((x) => x.code === form.workflow); if (w0) ws.open('workflow', w0.id, w0.code, 'workflow'); }
  };
  useToolbox(() => ({ title: 'Activity Tools', groups: [{ items: [
    { icon: 'plus', label: 'New Activity', disabled: !ws.can('activities.manage'), run: () => setCreating('activity') },
    { icon: 'code', label: 'New Script', disabled: !ws.can('scripts.manage'), run: () => setCreating('script') },
    { icon: 'workflow', label: 'New Workflow', disabled: !ws.can('workflows.manage'), run: () => setCreating('workflow') },
    { icon: 'list', label: 'Arguments', run: () => setView('args') },
    { icon: 'sliders', label: 'Config', run: () => setView('config') },
    { icon: 'expand', label: 'Open Impl.', title: 'Open the script or workflow this activity runs', run: openImpl },
    { icon: 'play', label: 'Run Test', run: () => { setView('test'); } },
    { icon: 'logs', label: 'Log', run: () => setView('log') },
    { icon: 'history', label: 'Versions', run: () => setVersions(true) }
  ] }] }), [canEdit, form ? form.type + form.script + form.workflow : '', scripts.data, workflows.data]);
  useEffect(() => { if (act && form) ws.setStatus({ Activity: act.code, Type: form.type === 'simple' ? 'Simple (handler)' : form.type === 'scripting' ? 'Scripting' : 'Process', Version: 'v' + act.version, Inputs: String(form.inputArgs.length), Outputs: String(form.outputArgs.length) }); }, [act, form]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <div className="pad"><ErrorBox error={error} /></div>;
  if (!act || !form) return <Loading />;
  const readOnly = !canEdit;
  const h = handlers.data ? handlers.data.items.find((x) => x.name === form.handler) : null;
  const implName = form.type === 'simple' ? form.handler : form.type === 'scripting' ? form.script : form.workflow;
  const handlerMissing = form.type === 'simple' && h ? h.inputs.filter((i) => i.required && !form.inputArgs.some((x) => x.name === i.name) && !(form.config && form.config[i.name] !== undefined)).map((i) => i.name) : [];
  const flow: { icon: string; label: string; sub: string; color: string; run?(): void }[] = [
    { icon: 'play', label: 'Start', sub: 'activity input', color: 'green' },
    { icon: 'download', label: 'Validate Input', sub: form.inputArgs.length + ' argument(s)', color: 'blue', run: () => setView('args') }
  ];
  if (form.requiredPermission) flow.push({ icon: 'lock', label: 'Check Permission', sub: form.requiredPermission, color: 'yellow' });
  if (form.grants.trim()) flow.push({ icon: 'key', label: 'Grants', sub: form.grants, color: 'yellow' });
  flow.push({ icon: form.type === 'simple' ? 'zap' : form.type === 'scripting' ? 'code' : 'workflow', label: form.type === 'simple' ? 'Handler' : form.type === 'scripting' ? 'Business Script' : 'Workflow', sub: implName || '(not set)', color: form.type === 'simple' ? 'purple' : form.type === 'scripting' ? 'cyan' : 'orange', run: form.type === 'simple' ? undefined : openImpl });
  flow.push({ icon: 'upload', label: 'Validate Output', sub: form.outputArgs.length + ' argument(s)', color: 'blue', run: () => setView('args') });
  flow.push({ icon: 'checkCircle', label: 'End', sub: 'result', color: 'green' });
  const rules: { ok: boolean; text: string }[] = [
    { ok: !!implName, text: form.type === 'simple' ? 'A handler is selected' : form.type === 'scripting' ? 'A Business Script is selected' : 'A workflow is selected' },
    { ok: !handlerMissing.length, text: handlerMissing.length ? 'Handler inputs not covered by arguments or configuration: ' + handlerMissing.join(', ') : 'Handler inputs are covered' },
    { ok: form.inputArgs.every((x) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(x.name)) && form.outputArgs.every((x) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(x.name)), text: 'Argument names are valid identifiers' },
    { ok: new Set(form.inputArgs.map((x) => x.name)).size === form.inputArgs.length, text: 'Input argument names are unique' },
    { ok: !form.timeoutMs || Number(form.timeoutMs) >= 100, text: form.timeoutMs ? 'Timeout ' + form.timeoutMs + ' ms' : 'Timeout: server default' },
    { ok: form.enabled, text: form.enabled ? 'Activity is enabled' : 'Activity is disabled: runs are refused' },
    { ok: !!act.projectCode && act.projectStatus === 'deployed', text: act.projectCode ? 'Project ' + act.projectCode + ' is ' + act.projectStatus : 'Not in a project' }
  ];
  const varRows = form.inputArgs.map((x) => ({ dir: 'IN', a: x })).concat(form.outputArgs.map((x) => ({ dir: 'OUT', a: x })));
  const typeInfo: Record<string, string> = { simple: 'Runs a built-in Eagle Engine handler', scripting: 'Runs a Business Script', process: 'Runs a workflow (process)' };

  return (
    <div className="designer">
      <div className="designer-head">
        <Icon name="zap" size={22} className="c-purple" />
        <div className="title"><b>Business Activity: {form.name} ({act.code})</b><small>{typeInfo[form.type]} · v{act.version}{act.projectCode ? ' · ' + act.projectCode + ' (' + act.projectStatus + ')' : ''}{act.packageName ? ' · package ' + act.packageName : ''}</small></div>
        <span className={'chip ' + (form.domain === 'erp' ? 'blue' : form.domain === 'mes' ? 'purple' : form.domain === 'cps' ? 'green' : 'gray')}>{form.domain.toUpperCase()}</span>
        {readOnly ? <Badge status="disabled">Read-only</Badge> : null}
        {dirty ? <Badge status="pending">Unsaved</Badge> : null}
        <span className="grow" />
        <Btn small icon="history" onClick={() => setVersions(true)}>Versions</Btn>
        <Btn small icon="play" kind="success" busy={busy === 'Run'} onClick={runTest}>Run test</Btn>
        <Btn small icon="save" kind="primary" busy={busy === 'Save'} disabled={readOnly || !dirty} onClick={save}>Save</Btn>
      </div>
      <Tabs value={view} onChange={setView} tabs={[{ id: 'design', label: 'Design', icon: 'workflow' }, { id: 'args', label: 'Arguments', icon: 'list' }, { id: 'config', label: 'Configuration', icon: 'sliders' }, { id: 'test', label: 'Test', icon: 'test' }, { id: 'log', label: 'Log', icon: 'logs' }]} />
      <div className="designer-body scroll">
        {view === 'design' ? (
          <div className="overview">
            <HeroCard icon="zap" color="purple" title={form.name + ' (' + act.code + ')'} subtitle={form.description || typeInfo[form.type]} domain={form.domain} />
            <div className="act-flow">
              {flow.map((f, i) => (
                <div key={i} className="act-flow-item">
                  {i ? <span className="act-arrow"><Icon name="chevronRight" size={18} /></span> : null}
                  <button className={'act-node ' + f.color + (f.run ? ' link' : '')} disabled={!f.run} onClick={f.run} title={f.run ? 'Open' : undefined}>
                    <Icon name={f.icon} size={20} /><span><b>{f.label}</b><small className="mono">{f.sub}</small></span>
                  </button>
                </div>
              ))}
            </div>
            <div className="act-grid">
              <Panel title="Business Activity Details" icon="info">
                <div className="form-grid">
                  <Field label="Activity ID"><Input value={act.code} disabled /></Field>
                  <Field label="Name"><Input value={form.name} disabled={readOnly} onValue={(v) => upd({ name: v })} /></Field>
                  <Field label="Domain"><Select value={form.domain} disabled={readOnly} onValue={(v) => upd({ domain: v })} options={DOMAINS} /></Field>
                  <Field label="Project"><Select value={form.projectId || ''} disabled={readOnly} placeholder="(none)" onValue={(v) => upd({ projectId: Number(v) || null })} options={(projects.data ? projects.data.items : []).map((p) => ({ value: String(p.id), label: p.code }))} /></Field>
                  <Field label="Timeout (ms)" hint="Empty = server default"><Input value={form.timeoutMs} disabled={readOnly} onValue={(v) => upd({ timeoutMs: v.replace(/[^0-9]/g, '') })} /></Field>
                  <Field label="Required permission" hint="Users without it cannot run this activity"><Input value={form.requiredPermission} disabled={readOnly} list="perm-list" onValue={(v) => upd({ requiredPermission: v })} /></Field>
                  <Field label="Grants" wide hint="Permissions this activity lends to its own work, separated by ; e.g. database.manage:erp_*; tasks.assign. Users then need no table rights of their own; they change data only through this activity.">
                    <Input value={form.grants} disabled={readOnly} list="grant-list" onValue={(v) => upd({ grants: v })} /></Field>
                  <Field label="Lock configuration" hint="Callers cannot override the configuration (always on with grants)"><Toggle value={form.lockConfig || !!form.grants.trim()} disabled={readOnly || !!form.grants.trim()} onValue={(v) => upd({ lockConfig: v })} /></Field>
                  <Field label="Enabled"><Toggle value={form.enabled} disabled={readOnly} onValue={(v) => upd({ enabled: v })} /></Field>
                  <Field label="Description" wide><textarea rows={2} value={form.description} disabled={readOnly} onChange={(e) => upd({ description: e.target.value })} /></Field>
                </div>
                <datalist id="grant-list">{['database.view', 'database.manage', 'database.manage:' + (form.domain === 'common' ? 'app' : form.domain) + '_*', 'tasks.assign', 'events.publish', 'devices.view', 'messages.broadcast'].map((p) => <option key={p} value={p} />)}</datalist>
                <datalist id="perm-list">{['executions.run', 'devices.command', 'database.view', 'database.manage', 'events.publish', 'executions.control'].map((p) => <option key={p} value={p} />)}</datalist>
              </Panel>
              <Panel title="Implementation" icon="code">
                <div className="type-pick">
                  {(['simple', 'scripting', 'process'] as const).map((t) => (
                    <button key={t} className={form.type === t ? 'on' : ''} disabled={readOnly} onClick={() => upd({ type: t })}>
                      <Icon name={t === 'simple' ? 'zap' : t === 'scripting' ? 'code' : 'workflow'} size={22} /><b>{t === 'simple' ? 'Simple' : t === 'scripting' ? 'Scripting' : 'Process'}</b><small>{typeInfo[t]}</small>
                    </button>
                  ))}
                </div>
                {form.type === 'simple' ? (
                  <>
                    <Field label="Handler" wide><Select value={form.handler} disabled={readOnly} onValue={(v) => upd({ handler: v })} options={(handlers.data ? handlers.data.items : []).map((x) => ({ value: x.name, label: x.name + ' (' + x.domain + ')' }))} /></Field>
                    {h ? <div className="note"><b>{h.name}</b>: {h.description}{h.permission ? <> · requires <code>{h.permission}</code></> : null}<br />Inputs: {h.inputs.length ? h.inputs.map((i) => i.name + (i.required ? '*' : '') + ':' + i.type).join(', ') : 'any'}. Values in Configuration are fixed; the activity input fills the rest.</div> : null}
                  </>
                ) : null}
                {form.type === 'scripting' ? (
                  <div className="row gap">
                    <Field label="Business Script" wide><Select value={form.script} disabled={readOnly} placeholder="(choose)" onValue={(v) => upd({ script: v })} options={(scripts.data ? scripts.data.items : []).map((s) => ({ value: s.code, label: s.code + ' · ' + s.name }))} /></Field>
                    {form.script ? <Btn small icon="code" onClick={openImpl}>Open script</Btn> : null}
                  </div>
                ) : null}
                {form.type === 'process' ? (
                  <div className="row gap">
                    <Field label="Workflow" wide><Select value={form.workflow} disabled={readOnly} placeholder="(choose)" onValue={(v) => upd({ workflow: v })} options={(workflows.data ? workflows.data.items : []).map((s) => ({ value: s.code, label: s.code + ' · ' + s.name + ' (' + s.nodeCount + ' steps)' }))} /></Field>
                    {form.workflow ? <Btn small icon="workflow" onClick={openImpl}>Open designer</Btn> : null}
                  </div>
                ) : null}
              </Panel>
            </div>
            <div className="act-bottom">
              <Panel title="Activity Variables" icon="list" actions={<Btn small icon="edit" onClick={() => setView('args')}>Edit</Btn>}>
                <table className="grid-table">
                  <thead><tr><th>#</th><th>Direction</th><th>Name</th><th>Type</th><th>Required</th><th>Default</th><th>Description</th></tr></thead>
                  <tbody>
                    {varRows.map((r, i) => <tr key={r.dir + r.a.name + i}><td className="dim">{i + 1}</td><td><span className={'chip ' + (r.dir === 'IN' ? 'blue' : 'green')}>{r.dir}</span></td><td className="mono">{r.a.name}</td><td>{r.a.type}</td><td>{r.a.required ? <Icon name="check" size={14} className="c-green" /> : ''}</td><td className="mono dim">{r.a.default === undefined ? '' : JSON.stringify(r.a.default)}</td><td className="dim">{r.a.description || ''}</td></tr>)}
                    {!varRows.length ? <tr><td colSpan={7} className="dim">No arguments declared: the activity accepts any input.</td></tr> : null}
                  </tbody>
                </table>
              </Panel>
              <Panel title="Activity Steps" icon="workflow">
                <table className="grid-table">
                  <thead><tr><th>#</th><th>Step</th><th>Detail</th></tr></thead>
                  <tbody>{flow.map((f, i) => <tr key={i}><td className="dim">{i + 1}</td><td><Icon name={f.icon} size={13} className={'c-' + f.color} /> {f.label}</td><td className="mono dim">{f.sub}</td></tr>)}</tbody>
                </table>
              </Panel>
              <Panel title="Validation Rules" icon="check">
                <div className="valid-list">
                  {rules.map((r, i) => <div key={i}><Icon name={r.ok ? 'checkCircle' : 'alert'} size={15} className={r.ok ? 'c-green' : 'c-yellow'} />{r.text}</div>)}
                </div>
              </Panel>
            </div>
          </div>
        ) : null}
        {view === 'args' ? (
          <>
            <Panel title="Input arguments" icon="download"><ArgsEditor direction="IN" value={form.inputArgs} readOnly={readOnly} onValue={(v) => upd({ inputArgs: v })} /></Panel>
            <Panel title="Output arguments" icon="upload"><ArgsEditor direction="OUT" value={form.outputArgs} readOnly={readOnly} onValue={(v) => upd({ outputArgs: v })} /></Panel>
          </>
        ) : null}
        {view === 'config' ? (
          <Panel title="Handler configuration" icon="sliders">
            <p className="dim">Fixed values merged under the activity input before the handler runs{h ? ' (handler ' + h.name + ' accepts: ' + h.inputs.map((i) => i.name).join(', ') + ')' : ''}. Example for data.query: {'{ "table": "customer", "orderBy": "id" }'}.</p>
            <JsonBox rows={14} value={form.config} readOnly={readOnly} onValue={(v) => upd({ config: v })} />
          </Panel>
        ) : null}
        {view === 'test' ? (
          <div className="split-2">
            <Panel title="Test input" icon="download" actions={<Btn small kind="success" icon="play" busy={busy === 'Run'} onClick={runTest}>Run on Eagle Engine</Btn>}>
              <p className="dim small">Runs the saved activity on Eagle Engine as {ws.user.username}. Inputs: {form.inputArgs.map((a) => a.name + (a.required ? '*' : '')).join(', ') || 'none declared'}.</p>
              <JsonBox rows={14} value={testInput} onValue={setTestInput} args={form.inputArgs} />
              <Btn small icon="wand" onClick={() => { const o: any = {}; form.inputArgs.forEach((a) => { o[a.name] = a.default !== undefined ? a.default : a.type === 'number' || a.type === 'integer' ? 0 : a.type === 'boolean' ? false : a.type === 'object' ? {} : a.type === 'array' ? [] : ''; }); setTestInput(o); }}>Fill from arguments</Btn>
            </Panel>
            <ExecutionView exec={test} />
          </div>
        ) : null}
        {view === 'log' ? (
          <Panel title={'Executions of ' + act.code} icon="logs" actions={<Btn small icon="refresh" onClick={history.reload}>Refresh</Btn>}>
            <table className="grid-table hover">
              <thead><tr><th>#</th><th>Status</th><th>User</th><th>Queued</th><th>Duration</th><th>Error</th></tr></thead>
              <tbody>{(history.data ? history.data.items.filter((e) => e.targetCode === act.code) : []).map((e) => (
                <tr key={e.id} className="clickable" onClick={() => ws.open('debug', e.id, 'Execution #' + e.id, 'bug')}><td>{e.id}</td><td><Badge status={e.status} /></td><td>{e.username}</td><td>{fmtTime(e.queuedAt)}</td><td>{fmtDur(e.durationMs)}</td><td className="dim">{e.error || ''}</td></tr>
              ))}</tbody>
            </table>
          </Panel>
        ) : null}
      </div>
      {creating ? <NewDialog initialKind={creating} onClose={() => setCreating(null)} /> : null}
      {versions ? <VersionsDialog path={'/activities/' + id} current={act.version} readOnly={readOnly} onClose={() => setVersions(false)}
        onRestore={(c) => { setForm(Object.assign({}, form, { name: c.name, description: c.description || '', domain: c.domain, timeoutMs: c.timeoutMs ? String(c.timeoutMs) : '', type: c.type, handler: c.handler || '', script: c.scriptCode || '', workflow: c.workflowCode || '', inputArgs: c.inputArgs || [], outputArgs: c.outputArgs || [], config: c.config || {}, requiredPermission: c.requiredPermission || '', enabled: c.enabled !== false, grants: (c.grants || []).join('; '), lockConfig: !!c.lockConfig })); setVersions(false); }} /> : null}
    </div>
  );
  void tab; void del; void errorText;
}

// Result of one execution: status, output, error and step log.
export function ExecutionView({ exec, title }: { exec: Execution | null; title?: string }) {
  const ws = useWs();
  if (!exec) return <Panel title={title || 'Result'} icon="upload"><Empty icon="play">Run to see the output, the error and the execution log here.</Empty></Panel>;
  return (
    <Panel title={(title || 'Result') + ' · execution #' + exec.id} icon="upload" actions={<Btn small icon="bug" onClick={() => ws.open('debug', exec.id, 'Execution #' + exec.id, 'bug')}>Trace</Btn>}>
      <div className="row gap"><Badge status={exec.status} /><span className="dim">{fmtDur(exec.durationMs)} · progress {exec.progress}%</span></div>
      {exec.error ? <ErrorBox error={exec.error} /> : null}
      <h4>Output</h4>
      <pre className="code-view">{exec.output === null || exec.output === undefined ? '(none)' : JSON.stringify(exec.output, null, 2)}</pre>
      <h4>Log</h4>
      <div className="exec-log">{(exec.logs || []).map((l, i) => <div key={i} className={'log-line ' + l.level}><span className="ts">{fmtTime(l.ts)}</span><span className={'lv ' + l.level}>{l.step || l.level}</span><span className="msg">{l.message}</span></div>)}</div>
    </Panel>
  );
}
