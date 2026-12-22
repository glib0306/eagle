// Models Studio: prediction models trained on business data by Eagle Engine's local Python 3.7 (no internet).
// A model learns from a BizDB table (feature columns -> target column); each training is a numbered version with its
// evaluation on held-out rows; the deployed version answers the API, the App Runtime and the model.predict activity.
import { useEffect, useMemo, useState } from 'react';
import { get, post, put, del, errorText } from '../api';
import { useWs, useLoad } from '../store';
import { Btn, Modal, Field, Input, Select, Loading, ErrorBox, Empty, Badge, fmtTime, useRun, JsonBox } from '../ui';
import { Icon } from '@shared/icons';

interface Spec { table: string; features: string[]; target?: string | null; filters?: any[]; limit?: number; testShare?: number; params?: Record<string, any> }
interface Model { code: string; name: string; description: string | null; algorithm: string; spec: Spec; deployedVersion: number | null; deployedAt: string | null; deployedBy: string | null; predictCount: number; lastPredictedAt: string | null; createdBy: string; updatedAt: string }
interface Version { version: number; status: 'training' | 'trained' | 'failed'; algorithm: string; spec: Spec; metrics: any; trainRows: number | null; testRows: number | null; skippedRows: number | null; error: string | null; python: string | null; trainedBy: string; startedAt: string; finishedAt: string | null }
interface Plugin { name: string; version?: string; task?: string; description?: string; error?: string }
interface Runtime { found: boolean; executable: string | null; version: string | null; pluginDir: string; plugins: Plugin[]; algorithms: string[]; error?: string }

const ALGORITHMS: { value: string; label: string; task: string; hint: string }[] = [
  { value: 'linear', label: 'Linear regression', task: 'regression', hint: 'Predicts a number (e.g. pressure, yield, energy) from numeric features' },
  { value: 'logistic', label: 'Logistic classification', task: 'classification', hint: 'Predicts one of two labels (e.g. pass / fail) with its probability' },
  { value: 'tree', label: 'Decision tree (classification)', task: 'classification', hint: 'Predicts one of two or more labels and shows the rule behind each answer' },
  { value: 'regtree', label: 'Decision tree (regression)', task: 'regression', hint: 'Predicts a number and shows the rule behind each answer' },
  { value: 'zscore', label: 'Anomaly detection (z-score)', task: 'anomaly', hint: 'Flags rows far from normal; a label column (optional) measures how well it finds real faults' }
];
const algLabel = (a: string) => (ALGORITHMS.find((x) => x.value === a) || { label: a.indexOf('plugin:') === 0 ? 'Plugin ' + a.slice(7) : a }).label;

export function metricsText(m: any): string {
  if (!m) return '';
  const base = metricsBase(m);
  if (!m.importance) return base;
  const imp = Object.keys(m.importance).sort((a, b) => m.importance[b] - m.importance[a]).filter((k) => m.importance[k] > 0).map((k) => k + ' ' + pct(m.importance[k]));
  return base + (m.leaves ? ' · ' + m.leaves + ' leaves' : '') + (imp.length ? ' · importance: ' + imp.join(', ') : '');
}
function metricsBase(m: any): string {
  if (m.task === 'regression' || m.r2 !== undefined) return 'R² ' + fmt(m.r2) + ' · MAE ' + fmt(m.mae) + ' · RMSE ' + fmt(m.rmse);
  if (m.task === 'classification' || m.accuracy !== undefined) return 'accuracy ' + pct(m.accuracy) + ' · precision ' + pct(m.precision) + ' · recall ' + pct(m.recall) + ' · F1 ' + fmt(m.f1);
  if (m.anomalyRate !== undefined) return m.anomalies + ' anomalies (' + pct(m.anomalyRate) + ')' + (m.labelled !== undefined ? ' · ' + m.labelled + ' labelled · precision ' + pct(m.precision) + ' · recall ' + pct(m.recall) + ' · F1 ' + fmt(m.f1) : '');
  return '';
}
const fmt = (v: any) => (v === null || v === undefined ? '-' : Math.abs(v) >= 100 ? Number(v).toFixed(1) : Number(v).toFixed(3));
const pct = (v: any) => (v === null || v === undefined ? '-' : (v * 100).toFixed(1) + '%');

export function ModelsStudio() {
  const ws = useWs();
  const list = useLoad(() => get<{ items: Model[] }>('/models'), []);
  const runtime = useLoad(() => get<Runtime>('/models/runtime'), []);
  const [sel, setSel] = useState<string | null>(null);
  const [dialog, setDialog] = useState<null | { model?: Model }>(null);
  const [plugins, setPlugins] = useState(false);
  const models = list.data ? list.data.items : [];
  useEffect(() => { if (!sel && models.length) setSel(models[0].code); }, [models.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const manage = ws.can('models.manage');
  const rt = runtime.data;
  const current = models.find((m) => m.code === sel) || null;
  return (
    <div className="models-studio">
      <div className={'models-runtime' + (rt && !rt.found ? ' bad' : '')}>
        <Icon name={rt && rt.found ? 'checkCircle' : 'alert'} size={16} />
        {runtime.loading && !rt ? <span>Looking for Python…</span> : rt && rt.found
          ? <span>Python {rt.version} on Eagle Engine · <span className="mono small">{rt.executable}</span> · {rt.plugins.length} plugin(s)</span>
          : <span>Python 3.7 was not found on Eagle Engine. Install it on the server, or set its path in Administration › System (models.python). {runtime.error || (rt && rt.error) || ''}</span>}
        <span className="grow" />
        <Btn small icon="layers" onClick={() => setPlugins(true)}>Model plugins</Btn>
        <Btn small icon="refresh" onClick={() => { runtime.reload(); list.reload(); }}>Refresh</Btn>
      </div>
      <div className="split-2">
        <div className="side-list">
          <div className="side-head"><b>Models</b><span className="dim small">{models.length}</span><span className="grow" />
            <Btn small icon="plus" disabled={!manage} title={manage ? '' : 'Needs models.manage'} onClick={() => setDialog({})}>New model</Btn></div>
          {list.error ? <ErrorBox error={list.error} /> : null}
          {list.loading && !list.data ? <Loading /> : null}
          {models.map((m) => (
            <div key={m.code} className={'list-item' + (m.code === sel ? ' active' : '')} onClick={() => setSel(m.code)}>
              <Icon name="flask" size={14} className="c-purple" />
              <div className="grow"><div>{m.code}</div><div className="dim small">{m.name} · {algLabel(m.algorithm)}</div></div>
              {m.deployedVersion ? <Badge status="ok">v{m.deployedVersion}</Badge> : <Badge status="disabled">not deployed</Badge>}
            </div>
          ))}
          {list.data && !models.length ? <Empty icon="flask">No models yet. A model learns from a business data table.</Empty> : null}
        </div>
        {current ? <ModelDetail key={current.code} model={current} onEdit={() => setDialog({ model: current })} onChanged={list.reload} onDeleted={() => { setSel(null); list.reload(); }} />
          : <Empty icon="flask">Select or create a model</Empty>}
      </div>
      {dialog ? <ModelDialog model={dialog.model} plugins={rt ? rt.plugins.filter((p) => !p.error) : []} onClose={() => setDialog(null)} onSaved={(m) => { setDialog(null); list.reload(); setSel(m.code); }} /> : null}
      {plugins ? <PluginsDialog onClose={() => { setPlugins(false); runtime.reload(); }} /> : null}
    </div>
  );
}

function ModelDetail({ model, onEdit, onChanged, onDeleted }: { model: Model; onEdit(): void; onChanged(): void; onDeleted(): void }) {
  const ws = useWs();
  const vers = useLoad(() => get<{ items: Version[] }>('/models/' + model.code + '/versions'), [model.code]);
  const { run, busy } = useRun('Models');
  const [evalOf, setEvalOf] = useState<{ version: number; result?: any; error?: string } | null>(null);
  const items = vers.data ? vers.data.items : [];
  const training = items.some((v) => v.status === 'training');
  // While a version trains, its status is polled.
  useEffect(() => {
    if (!training) return undefined;
    const t = setInterval(() => { vers.reload(); }, 1500);
    return () => clearInterval(t);
  }, [training]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!training && vers.data) onChanged(); }, [training]); // eslint-disable-line react-hooks/exhaustive-deps
  const manage = ws.can('models.manage');
  const s = model.spec;
  return (
    <div className="model-detail pad scroll grow">
      <div className="row gap">
        <Icon name="flask" size={22} className="c-purple" />
        <div className="grow"><h3 className="m0">{model.code} <span className="dim">· {model.name}</span></h3>
          <div className="dim small">{algLabel(model.algorithm)} · learns from <b>{s.table}</b> · {s.features.join(', ')}{s.target ? ' → ' + s.target : ''}</div></div>
        {model.deployedVersion ? <Badge status="ok">deployed v{model.deployedVersion}</Badge> : <Badge status="disabled">not deployed</Badge>}
        <Btn small icon="play" kind="primary" disabled={!manage || training} busy={busy === 'train'}
          onClick={() => run('train', async () => { const v = await post<Version>('/models/' + model.code + '/train?wait=0'); ws.log('info', 'Models', model.code + ' v' + v.version + ': training started'); vers.reload(); })}>Train new version</Btn>
        <Btn small icon="edit" disabled={!manage} onClick={onEdit}>Edit</Btn>
        <Btn small kind="danger" icon="trash" disabled={!manage} onClick={() => { if (window.confirm('Delete model ' + model.code + ' and all its versions? Activities that use it stop working.')) run('delete', async () => { await del('/models/' + model.code); onDeleted(); }); }}>Delete</Btn>
      </div>
      {model.description ? <p className="dim">{model.description}</p> : null}
      <div className="dim small">{model.predictCount} prediction(s){model.lastPredictedAt ? ', last ' + fmtTime(model.lastPredictedAt) : ''}{model.deployedAt ? ' · deployed by ' + model.deployedBy + ' ' + fmtTime(model.deployedAt) : ''}</div>

      <div className="side-head mt"><b>Versions</b><span className="dim small">{items.length}</span>{training ? <><span className="spin" /><span className="dim small">training…</span></> : null}</div>
      {vers.error ? <ErrorBox error={vers.error} /> : null}
      <table className="grid-table">
        <thead><tr><th>Version</th><th>Status</th><th>Quality (held-out rows)</th><th className="num">Rows</th><th>Trained</th><th /></tr></thead>
        <tbody>{items.map((v) => (
          <tr key={v.version} className="model-version">
            <td><b>v{v.version}</b>{model.deployedVersion === v.version ? <> <Badge status="ok">deployed</Badge></> : null}</td>
            <td><Badge status={v.status === 'trained' ? 'ok' : v.status === 'failed' ? 'failed' : 'pending'}>{v.status}</Badge></td>
            <td className="small">{v.status === 'failed' ? <span className="c-red">{v.error}</span> : metricsText(v.metrics)}{v.metrics && v.metrics.on && v.metrics.on !== 'held-out rows' ? <div className="dim">on {v.metrics.on}</div> : null}</td>
            <td className="num small">{v.trainRows !== null ? v.trainRows + ' + ' + v.testRows : ''}{v.skippedRows ? <div className="dim">{v.skippedRows} skipped</div> : null}</td>
            <td className="dim small">{v.trainedBy} · {fmtTime(v.finishedAt || v.startedAt)}{v.python ? <div>Python {v.python}</div> : null}</td>
            <td className="nowrap">
              <Btn small icon="chart" disabled={v.status !== 'trained'} onClick={() => { setEvalOf({ version: v.version }); post('/models/' + model.code + '/versions/' + v.version + '/evaluate', {}).then((r) => setEvalOf({ version: v.version, result: r }), (e) => setEvalOf({ version: v.version, error: errorText(e) })); }}>Evaluate</Btn>
              <Btn small icon="rocket" disabled={!manage || v.status !== 'trained' || model.deployedVersion === v.version} busy={busy === 'deploy' + v.version}
                onClick={() => run('deploy' + v.version, async () => { await post('/models/' + model.code + '/versions/' + v.version + '/deploy'); ws.log('success', 'Models', model.code + ' v' + v.version + ' deployed'); onChanged(); })}>Deploy</Btn>
            </td>
          </tr>
        ))}
        {vers.data && !items.length ? <tr><td colSpan={6}><Empty icon="flask">Not trained yet. Train a version to see how well it predicts.</Empty></td></tr> : null}
        </tbody>
      </table>
      {model.deployedVersion ? <TryModel model={model} /> : null}
      <div className="dim small mt">Use the deployed version in an activity with the handler <span className="mono">model.predict</span> (configuration <span className="mono">{'{ "model": "' + model.code + '" }'}</span>, input <span className="mono">row</span> or <span className="mono">rows</span>), or over the API: <span className="mono">POST /api/models/{model.code}/predict</span>.</div>
      {evalOf ? (
        <Modal title={'Evaluate ' + model.code + ' v' + evalOf.version} icon="chart" onClose={() => setEvalOf(null)} footer={<Btn onClick={() => setEvalOf(null)}>Close</Btn>}>
          {evalOf.error ? <ErrorBox error={evalOf.error} /> : !evalOf.result ? <Loading /> : (
            <div className="model-eval">
              <p>On today's data of <b>{s.table}</b>: {evalOf.result.rows} row(s){evalOf.result.skipped ? ', ' + evalOf.result.skipped + ' without a prediction' : ''}.</p>
              <p className="big">{metricsText(evalOf.result.metrics) || 'No rows to compare'}</p>
            </div>
          )}
        </Modal>
      ) : null}
    </div>
  );
}

function TryModel({ model }: { model: Model }) {
  const [row, setRow] = useState<Record<string, string>>({});
  const [out, setOut] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true); setErr(null);
    try {
      const r: Record<string, number | string> = {};
      model.spec.features.forEach((f) => { const v = row[f]; if (v !== undefined && v !== '') r[f] = isNaN(Number(v)) ? v : Number(v); });
      setOut(await post('/models/' + model.code + '/predict', { row: r }));
    } catch (e) { setErr(errorText(e)); setOut(null); } finally { setBusy(false); }
  };
  const p = out ? out.prediction : undefined;
  return (
    <div className="model-try mt">
      <div className="side-head"><b>Try the deployed version</b></div>
      <div className="row gap wrap">
        {model.spec.features.map((f) => <Field key={f} label={f}><Input value={row[f] || ''} onValue={(v) => setRow(Object.assign({}, row, { [f]: v }))} /></Field>)}
        <Btn kind="primary" icon="play" busy={busy} onClick={go}>Predict</Btn>
      </div>
      {err ? <ErrorBox error={err} /> : null}
      {out ? (
        <div className="model-answer">
          {p === null ? 'No prediction: give every feature a number' : typeof p === 'number' ? <><b>{model.spec.target || 'value'}</b> = <b className="big">{fmt(p)}</b></>
            : p.label !== undefined ? <><b>{model.spec.target}</b> = <b className="big">{String(p.label)}</b> ({pct(p.probability)} sure){p.rule ? <div className="dim small">because {p.rule}</div> : null}</>
              : p.anomaly !== undefined ? <><b className="big">{p.anomaly ? 'Anomaly' : 'Normal'}</b> (largest z-score {fmt(p.score)})</>
                : p.value !== undefined ? <><b>{model.spec.target || 'value'}</b> = <b className="big">{fmt(p.value)}</b>{p.rule ? <div className="dim small">because {p.rule}</div> : null}</> : <span className="mono">{JSON.stringify(p)}</span>}
          <span className="dim small"> · v{out.version}</span>
        </div>
      ) : null}
    </div>
  );
}

function ModelDialog({ model, plugins, onClose, onSaved }: { model?: Model; plugins: Plugin[]; onClose(): void; onSaved(m: Model): void }) {
  const tables = useLoad(() => get<{ items: { name: string; view?: boolean }[] }>('/data/tables'), []);
  const [code, setCode] = useState(model ? model.code : 'M_');
  const [name, setName] = useState(model ? model.name : '');
  const [description, setDescription] = useState(model && model.description ? model.description : '');
  const [algorithm, setAlgorithm] = useState(model ? model.algorithm : 'linear');
  const [table, setTable] = useState(model ? model.spec.table : '');
  const [features, setFeatures] = useState<string[]>(model ? model.spec.features : []);
  const [target, setTarget] = useState(model && model.spec.target ? model.spec.target : '');
  const [testShare, setTestShare] = useState(String(model && model.spec.testShare !== undefined ? model.spec.testShare : 0.2));
  const [limit, setLimit] = useState(model && model.spec.limit ? String(model.spec.limit) : '');
  const [params, setParams] = useState<any>(model && model.spec.params ? model.spec.params : {});
  const [filters, setFilters] = useState<any>(model && model.spec.filters ? model.spec.filters : []);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const cols = useLoad(() => (table ? get<{ columns: { name: string; type: string; primary: boolean }[] }>('/data/tables/' + table) : Promise.resolve({ columns: [] as { name: string; type: string; primary: boolean }[] })), [table]);
  const columns = cols.data ? cols.data.columns : [];
  const task = useMemo(() => { const a = ALGORITHMS.find((x) => x.value === algorithm); if (a) return a.task; const p = plugins.find((x) => 'plugin:' + x.name === algorithm); return p ? p.task : ''; }, [algorithm, plugins]);
  const numeric = (t: string) => /int|decimal|float|double|real|bit|bool/i.test(t);
  const save = async () => {
    setBusy(true); setErr(null);
    const spec: Spec = { table, features, target: target || null, testShare: Number(testShare) };
    if (limit) spec.limit = Number(limit);
    if (params && Object.keys(params).length) spec.params = params;
    if (Array.isArray(filters) && filters.length) spec.filters = filters;
    try {
      const m = model ? await put<Model>('/models/' + model.code, { name, description, algorithm, spec }) : await post<Model>('/models', { code, name, description, algorithm, spec });
      onSaved(m);
    } catch (e: any) { setErr(errorText(e) + (Array.isArray(e.details) && e.details.length > 1 ? ' · ' + e.details.slice(1).join(' · ') : '')); } finally { setBusy(false); }
  };
  const algOptions = ALGORITHMS.map((a) => ({ value: a.value, label: a.label })).concat(plugins.map((p) => ({ value: 'plugin:' + p.name, label: 'Plugin: ' + p.name + (p.task ? ' (' + p.task + ')' : '') })));
  return (
    <Modal title={model ? 'Edit model ' + model.code : 'New prediction model'} icon="flask" wide onClose={onClose}
      footer={<><span className="grow" /><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} onClick={save}>{model ? 'Save' : 'Create'}</Btn></>}>
      {err ? <ErrorBox error={err} /> : null}
      <div className="form-grid">
        <Field label="Code"><Input value={code} onValue={setCode} disabled={!!model} /></Field>
        <Field label="Name"><Input value={name} onValue={setName} /></Field>
        <Field label="Algorithm" hint={(ALGORITHMS.find((a) => a.value === algorithm) || { hint: task ? 'Plugin model: ' + task : '' }).hint}><Select value={algorithm} onValue={setAlgorithm} options={algOptions} /></Field>
        <Field label="Learn from table"><Select value={table} onValue={(v) => { setTable(v); setFeatures([]); setTarget(''); }} placeholder="(choose a table)" options={(tables.data ? tables.data.items : []).map((t) => t.name)} /></Field>
        <div className="field wide"><span>Features (what the model looks at)</span>
          <div className="model-cols">
            {columns.filter((c) => c.name !== target).map((c) => (
              <label key={c.name} className={'chk' + (numeric(c.type) ? '' : ' dim')} title={numeric(c.type) ? c.type : c.type + ': features must be numbers'}>
                <input type="checkbox" checked={features.indexOf(c.name) >= 0} onChange={(e) => setFeatures(e.target.checked ? features.concat([c.name]) : features.filter((f) => f !== c.name))} /> {c.name} <small>{c.type}</small>
              </label>
            ))}
            {table && cols.data && !columns.length ? <span className="dim">No columns</span> : null}
            {!table ? <span className="dim">Choose a table first</span> : null}
          </div>
        </div>
        {task !== 'anomaly' ? <Field label="Target (what it predicts)"><Select value={target} onValue={(v) => { setTarget(v); setFeatures(features.filter((f) => f !== v)); }} placeholder="(choose a column)" options={columns.map((c) => c.name)} /></Field> : <Field label="Label column (optional)" hint="Marks real faults (1 / yes) to measure precision and recall"><Select value={target} onValue={(v) => { setTarget(v); setFeatures(features.filter((f) => f !== v)); }} placeholder="(none)" options={[''].concat(columns.map((c) => c.name))} /></Field>}
        <Field label="Held-out share" hint="Rows kept aside to measure quality (0-0.5)"><Input value={testShare} onValue={setTestShare} /></Field>
        <Field label="Row limit" hint="Most rows to learn from (blank: 50000)"><Input value={limit} onValue={setLimit} /></Field>
        <Field label="Description"><Input value={description} onValue={setDescription} /></Field>
        <Field label="Filters (which rows to learn from)" wide hint="Only rows that match every line are used"><ModelFilters value={Array.isArray(filters) ? filters : []} columns={columns.map((c) => c.name)} onValue={setFilters} /></Field>
        {ALG_PARAMS[algorithm] ? <div className="field wide"><span>Settings</span>
          <div className="model-params">{ALG_PARAMS[algorithm].map((x) => <label key={x.key} title={x.hint}>{x.label} <input type="number" step="any" value={params[x.key] === undefined ? '' : String(params[x.key])} placeholder={String(x.def)} onChange={(e) => { const n = Object.assign({}, params); if (e.target.value === '') delete n[x.key]; else n[x.key] = Number(e.target.value); setParams(n); }} /></label>)}</div>
        </div> : <Field label="Parameters" wide hint="Passed to the plugin"><JsonBox value={params} onValue={setParams} rows={3} /></Field>}
      </div>
    </Modal>
  );
}

// Model plugins: a folder with plugin.json, its entry module and its own libraries, installed on Eagle Engine.
function PluginsDialog({ onClose }: { onClose(): void }) {
  const ws = useWs();
  const list = useLoad(() => get<{ dir: string; items: Plugin[]; python: string | null; error?: string }>('/models-plugins'), []);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const can = ws.can('models.manage') && ws.can('settings.manage');
  const install = async (fileList: FileList | null) => {
    if (!fileList || !fileList.length) return;
    setBusy(true); setErr(null);
    try {
      const all = Array.from(fileList);
      const rel = (f: File) => String((f as any).webkitRelativePath || f.name).replace(/\\/g, '/');
      const root = rel(all[0]).split('/')[0];
      const files = await Promise.all(all.filter((f) => !/(^|\/)(__pycache__|\.git)(\/|$)/.test(rel(f))).map(async (f) => ({ path: rel(f).split('/').slice(1).join('/') || f.name, data: await toBase64(f) })));
      const manifest = files.find((f) => f.path === 'plugin.json');
      let name = root;
      if (manifest) { try { const j = JSON.parse(atob(manifest.data)); if (j && typeof j.name === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(j.name)) name = j.name; } catch (e) { /* the server reports it */ } }
      await post('/models-plugins', { name, files });
      ws.log('success', 'Models', 'Plugin ' + name + ' installed (' + files.length + ' files)');
      list.reload();
    } catch (e) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title="Model plugins" icon="layers" wide onClose={onClose} footer={<><span className="grow" /><Btn onClick={onClose}>Close</Btn></>}>
      <p className="dim">A plugin is a folder with <span className="mono">plugin.json</span> (name, version, task, entry, libs), an entry module with <span className="mono">train()</span> and <span className="mono">predict()</span>, and the Python libraries it needs in its own folders: nothing is downloaded. Installing runs its code on Eagle Engine, so it needs models.manage and settings.manage.</p>
      {list.error ? <ErrorBox error={list.error} /> : null}
      {err ? <ErrorBox error={err} /> : null}
      <table className="grid-table">
        <thead><tr><th>Plugin</th><th>Version</th><th>Task</th><th>Description</th><th /></tr></thead>
        <tbody>
          {(list.data ? list.data.items : []).map((p) => (
            <tr key={p.name}><td className="mono">{p.name}</td><td>{p.version || ''}</td><td>{p.error ? <span className="c-red">{p.error}</span> : p.task}</td><td className="dim">{p.description || ''}</td>
              <td><Btn small kind="danger" icon="trash" disabled={!can} onClick={async () => { if (!window.confirm('Remove plugin ' + p.name + '? Models that use it stop working.')) return; try { await del('/models-plugins/' + p.name); list.reload(); } catch (e) { setErr(errorText(e)); } }}>Remove</Btn></td></tr>
          ))}
          {list.data && !list.data.items.length ? <tr><td colSpan={5}><Empty icon="layers">No plugins installed. The built-in algorithms need none.</Empty></td></tr> : null}
        </tbody>
      </table>
      <div className="row gap mt">
        <label className={'btn plain' + (can && !busy ? '' : ' disabled')} title={can ? 'Choose the plugin folder' : 'Needs models.manage and settings.manage'}>
          {busy ? <span className="spin" /> : <Icon name="upload" size={14} />} Install plugin folder…
          <input type="file" style={{ display: 'none' }} disabled={!can || busy} {...({ webkitdirectory: '', directory: '' } as any)} multiple onChange={(e) => { install(e.target.files); e.target.value = ''; }} />
        </label>
        {list.data ? <span className="dim small">Installed in {list.data.dir}</span> : null}
      </div>
    </Modal>
  );
}

function toBase64(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => { const s = String(r.result || ''); resolve(s.slice(s.indexOf(',') + 1)); };
    r.onerror = () => reject(r.error);
    r.readAsDataURL(f);
  });
}

// The built-in algorithms' settings; blank keeps the default.
const ALG_PARAMS: Record<string, { key: string; label: string; def: number; hint: string }[]> = {
  linear: [{ key: 'lambda', label: 'Smoothing', def: 0.001, hint: 'Keeps the weights small (lambda)' }],
  logistic: [{ key: 'lambda', label: 'Smoothing', def: 0.01, hint: 'Keeps the weights small (lambda)' }, { key: 'iterations', label: 'Learning rounds', def: 50, hint: '1-200' }, { key: 'threshold', label: 'Yes above', def: 0.5, hint: 'Probability from which the answer is yes' }],
  tree: [{ key: 'maxDepth', label: 'Most questions deep', def: 5, hint: '1-12' }, { key: 'minLeaf', label: 'Fewest rows per answer', def: 5, hint: 'Rows in a leaf' }, { key: 'bins', label: 'Value steps', def: 32, hint: '2-256' }],
  regtree: [{ key: 'maxDepth', label: 'Most questions deep', def: 5, hint: '1-12' }, { key: 'minLeaf', label: 'Fewest rows per answer', def: 5, hint: 'Rows in a leaf' }, { key: 'bins', label: 'Value steps', def: 32, hint: '2-256' }],
  zscore: [{ key: 'threshold', label: 'Unusual from (standard deviations)', def: 3, hint: 'How far from normal a value must be' }],
};

const FILTER_OPS = [{ value: 'eq', label: 'is' }, { value: 'ne', label: 'is not' }, { value: 'gt', label: '>' }, { value: 'gte', label: '≥' }, { value: 'lt', label: '<' }, { value: 'lte', label: '≤' }, { value: 'like', label: 'contains' }, { value: 'in', label: 'one of' }, { value: 'null', label: 'is empty' }, { value: 'notnull', label: 'is not empty' }];

// Filter lines: column, comparison, value.
function ModelFilters({ value, columns, onValue }: { value: any[]; columns: string[]; onValue(v: any[]): void }) {
  const set = (i: number, p: any) => onValue(value.map((x, j) => (j === i ? Object.assign({}, x, p) : x)));
  return (
    <div className="model-filters">
      {value.map((f, i) => <div key={i} className="row gap">
        <Select value={f.column || ''} onValue={(v) => set(i, { column: v })} placeholder="(column)" options={columns} />
        <Select value={f.op || 'eq'} onValue={(v) => set(i, { op: v, value: v === 'null' || v === 'notnull' ? undefined : v === 'like' ? (f.value ? '%' + String(f.value).replace(/^%|%$/g, '') + '%' : '') : f.op === 'like' ? String(f.value || '').replace(/^%|%$/g, '') : f.value })} options={FILTER_OPS} />
        {f.op === 'null' || f.op === 'notnull' ? <span className="grow" /> : <Input value={Array.isArray(f.value) ? f.value.join(', ') : f.value === undefined ? '' : f.op === 'like' ? String(f.value).replace(/^%|%$/g, '') : String(f.value)} placeholder={f.op === 'in' ? 'a, b, c' : 'value'} onValue={(x) => set(i, { value: f.op === 'in' ? x.split(',').map((s) => s.trim()).filter(Boolean) : f.op === 'like' && x ? '%' + x + '%' : x })} />}
        <Btn small icon="x" title="Remove" onClick={() => onValue(value.filter((_, j) => j !== i))} />
      </div>)}
      <Btn small icon="plus" disabled={!columns.length} onClick={() => onValue(value.concat([{ column: columns[0], op: 'eq', value: '' }]))}>Add filter</Btn>
    </div>
  );
}
