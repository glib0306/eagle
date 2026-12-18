// AI Models (Administer › Eagle Engine › AI Models, SRS 10.1 and 10.4): the local AI models of this site with their
// versions, the local model server that runs each, an imported model file (kept by its SHA-256), a test question,
// enable / disable and the default the AI gateway uses; their usage, and the local inference log.
import { useState } from 'react';
import { get, post, put, del } from '../api';
import { Icon } from '@shared/icons';
import { useSession } from '../store';
import { Badge, Btn, ConfirmDialog, Empty, ErrorBox, FieldDef, FormDialog, fmtBytes, fmtTime, Loading, PageHead, Panel, Tabs, useAction, useLoad } from '@shared/ui';

interface Model {
  id: number; code: string; version: string; name: string; purpose: string; endpoint: string; serverModel: string;
  file: { name: string; size: number; sha256: string } | null; params: { temperature?: number; maxTokens?: number; timeoutMs?: number };
  notes: string; enabled: boolean; isDefault: boolean; lastTest: { at: string; ok: boolean; ms: number; error: string | null } | null; createdBy: string | null; createdAt: string;
}
interface Usage { days: number; items: { modelId: number | null; model: string; calls: number; failed: number; avgMs: number; maxMs: number; promptChars: number; answerChars: number; promptTokens: number | null; answerTokens: number | null; lastAt: string }[]; storage: { bytes: number; files: number; folder: string } }
interface LogRow { id: number; createdAt: string; model: string; username: string | null; purpose: string; ok: boolean; error: string | null; ms: number; promptChars: number; answerChars: number; promptTokens: number | null; answerTokens: number | null; promptText: string | null; answerText: string | null }

const PURPOSES = [{ value: 'chat', label: 'Chat (assistant, workflows, Generate App)' }, { value: 'generation', label: 'Text generation' }, { value: 'embedding', label: 'Embeddings' }];

function fields(isNew: boolean): FieldDef[] {
  return [
    { key: 'code', label: 'Code', required: true, disabled: !isNew, placeholder: 'e.g. qwen2-7b', hint: 'Versions of one model share the code' },
    { key: 'version', label: 'Version', required: true, disabled: !isNew, placeholder: 'e.g. 1 or q4_k_m-2024-06' },
    { key: 'name', label: 'Name', required: true, wide: true },
    { key: 'purpose', label: 'Purpose', type: 'select', options: PURPOSES },
    { key: 'endpoint', label: 'Local model server', wide: true, placeholder: 'http://127.0.0.1:8080', hint: 'The OpenAI-compatible server on this computer or the local network (by IP) that runs this model' },
    { key: 'serverModel', label: 'Model name at the server', placeholder: 'empty: the server\'s default' },
    { key: 'temperature', label: 'Temperature', type: 'number', min: 0, max: 2 },
    { key: 'maxTokens', label: 'Longest answer (tokens)', type: 'number', min: 16, max: 4000 },
    { key: 'timeoutMs', label: 'Answer time limit (ms)', type: 'number', min: 1000, max: 600000 },
    { key: 'notes', label: 'Notes', type: 'textarea', wide: true }
  ];
}
const body = (v: Record<string, any>) => ({
  code: v.code, version: v.version, name: v.name, purpose: v.purpose || 'chat', endpoint: v.endpoint || '', serverModel: v.serverModel || '', notes: v.notes || '',
  params: { temperature: v.temperature === '' ? undefined : v.temperature, maxTokens: v.maxTokens === '' ? undefined : v.maxTokens, timeoutMs: v.timeoutMs === '' ? undefined : v.timeoutMs }
});

export default function AiModels() {
  const s = useSession();
  const { run, busy } = useAction();
  const [tab, setTab] = useState('models');
  const models = useLoad(() => get<{ items: Model[] }>('/ai/models'), []);
  const usage = useLoad(() => get<Usage>('/ai/usage?days=30'), []);
  const [failedOnly, setFailedOnly] = useState(false);
  const logs = useLoad(() => get<{ items: LogRow[]; settings: { logText: boolean; retentionDays: number } }>('/ai/log?limit=200' + (failedOnly ? '&failed=1' : '')), [failedOnly]);
  const [dlg, setDlg] = useState<React.ReactNode>(null);
  const [selId, setSelId] = useState<number | null>(null);
  const [test, setTest] = useState<{ id: number; ok: boolean; answer?: string; error?: string; ms: number } | null>(null);
  const can = s.can('ai.manage');
  const list = models.data ? models.data.items : [];
  const sel = list.find((m) => m.id === selId) || list[0] || null;
  const reload = () => { models.reload(); usage.reload(); logs.reload(); };

  const add = () => setDlg(<FormDialog title="Register a local AI model" icon="ai" fields={fields(true)} initial={{ purpose: 'chat', version: '1' }} submitLabel="Register" onClose={() => setDlg(null)}
    onSubmit={async (v) => { const m = await post<Model>('/ai/models', body(v)); setSelId(m.id); reload(); }} />);
  const newVersion = (m: Model) => setDlg(<FormDialog title={'New version of ' + m.code} icon="ai" fields={fields(true)} submitLabel="Register version" onClose={() => setDlg(null)}
    initial={{ code: m.code, version: '', name: m.name, purpose: m.purpose, endpoint: m.endpoint, serverModel: m.serverModel, temperature: m.params.temperature, maxTokens: m.params.maxTokens, timeoutMs: m.params.timeoutMs }}
    onSubmit={async (v) => { const n = await post<Model>('/ai/models', body(Object.assign({}, v, { code: m.code }))); setSelId(n.id); reload(); }} />);
  const edit = (m: Model) => setDlg(<FormDialog title={'Configure ' + m.code + ' ' + m.version} icon="edit" fields={fields(false)} submitLabel="Save" onClose={() => setDlg(null)}
    initial={{ code: m.code, version: m.version, name: m.name, purpose: m.purpose, endpoint: m.endpoint, serverModel: m.serverModel, notes: m.notes, temperature: m.params.temperature, maxTokens: m.params.maxTokens, timeoutMs: m.params.timeoutMs }}
    onSubmit={async (v) => { const b: any = body(v); delete b.code; delete b.version; await put('/ai/models/' + m.id, b); reload(); }} />);
  const importFile = (m: Model) => setDlg(<FormDialog title={'Import the model file of ' + m.code + ' ' + m.version} icon="upload" submitLabel="Import" onClose={() => setDlg(null)}
    intro={<p className="dim small">The file (GGUF, ONNX, safetensors, ...) is copied from the Eagle Engine computer into its local model storage and kept by its SHA-256, so this site always knows the exact version it runs. Large files take a while.</p>}
    fields={[{ key: 'path', label: 'Full path of the file on the Eagle Engine computer', required: true, wide: true, placeholder: 'D:\\models\\qwen2-7b-q4_k_m.gguf' }]}
    onSubmit={async (v) => { await post('/ai/models/' + m.id + '/import', { path: v.path }); reload(); }} />);
  const remove = (m: Model) => setDlg(<ConfirmDialog title={'Remove ' + m.code + ' ' + m.version} danger confirmLabel="Remove" onClose={() => setDlg(null)}
    message="The model is removed from the list; its imported file is deleted when no other version uses it. The inference log keeps its entries."
    onConfirm={async () => { await del('/ai/models/' + m.id); setSelId(null); reload(); }} />);
  const act = (m: Model, what: 'enable' | 'disable' | 'default') => run(what, () => post('/ai/models/' + m.id + '/' + what), what === 'default' ? m.code + ' ' + m.version + ' is the default model' : 'Model ' + what + 'd').then(reload);
  const runTest = (m: Model) => run('test', () => post<{ ok: boolean; answer?: string; error?: string; ms: number }>('/ai/models/' + m.id + '/test', {})).then((r) => { if (r) setTest(Object.assign({ id: m.id }, r)); reload(); });
  const verify = (m: Model) => run('verify', () => post<{ ok: boolean; error?: string }>('/ai/models/' + m.id + '/verify')).then((r) => { if (r) s.toast(r.ok ? 'The stored file matches its SHA-256' : r.error || 'The stored file does not match its SHA-256', r.ok ? 'success' : 'error'); });

  return (
    <div className="page ai-models">
      <PageHead icon="ai" title="AI Models" subtitle="Local AI models: versions, model server, imported files, tests, usage and the inference log. Nothing is sent to the internet.">
        {can ? <Btn kind="primary" icon="plus" onClick={add}>Register a model</Btn> : null}
      </PageHead>
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'models', label: 'Models', icon: 'ai' }, { id: 'usage', label: 'Usage', icon: 'chart' }, { id: 'log', label: 'Inference log', icon: 'logs' }]} />
      {tab === 'models' ? (models.error ? <ErrorBox error={models.error} /> : !models.data ? <Loading /> : !list.length ? (
        <Panel><Empty icon="ai">No model registered yet. Register the models your local model server runs (llama.cpp server, LocalAI, Ollama); the default one answers the AI assistant, workflow AI steps and Generate App. Without any, the server under Settings › AI Gateway is used.</Empty></Panel>
      ) : (
        <div className="grid2 ai-grid">
          <Panel title="Models" icon="ai">
            <table className="table compact clickable ai-model-list"><thead><tr><th>Model</th><th>Version</th><th>Purpose</th><th>State</th><th>Last test</th></tr></thead>
              <tbody>{list.map((m) => (
                <tr key={m.id} data-model={m.code + '@' + m.version} className={sel && sel.id === m.id ? 'selected' : ''} onClick={() => setSelId(m.id)}>
                  <td><b>{m.name}</b><div className="dim small mono">{m.code}</div></td><td className="mono">{m.version}</td><td>{m.purpose}</td>
                  <td>{m.isDefault ? <Badge status="success">Default</Badge> : m.enabled ? <Badge status="info">Enabled</Badge> : <Badge status="neutral">Disabled</Badge>}</td>
                  <td>{m.lastTest ? <span className={m.lastTest.ok ? 'c-green' : 'c-red'}><Icon name={m.lastTest.ok ? 'check' : 'alert'} size={13} /> {m.lastTest.ok ? m.lastTest.ms + ' ms' : 'failed'}</span> : <span className="dim">never</span>}</td>
                </tr>
              ))}</tbody></table>
          </Panel>
          {sel ? (
            <Panel title={sel.name + ' · ' + sel.version} icon="cpu" className="ai-model-detail" actions={can ? <>
              <Btn small icon="play" busy={busy === 'test'} disabled={!sel.endpoint} onClick={() => runTest(sel)} title={sel.endpoint ? 'Ask a short question' : 'Give the model server first'}>Test</Btn>
              <Btn small icon="edit" onClick={() => edit(sel)}>Configure</Btn>
            </> : null}>
              <div className="info-rows">
                <span>Code</span><span className="mono">{sel.code}</span>
                <span>Model server</span><span className="mono">{sel.endpoint || <span className="dim">not set</span>}</span>
                <span>Model name at the server</span><span className="mono">{sel.serverModel || <span className="dim">its default</span>}</span>
                <span>Settings</span><span>{['temperature', 'maxTokens', 'timeoutMs'].filter((k) => (sel.params as any)[k] !== undefined).map((k) => k + ' ' + (sel.params as any)[k]).join(' · ') || <span className="dim">the AI gateway's</span>}</span>
                <span>Model file</span><span>{sel.file ? <><b>{sel.file.name}</b> · {fmtBytes(sel.file.size)}<div className="mono small dim" style={{ wordBreak: 'break-all' }}>SHA-256 {sel.file.sha256}</div></> : <span className="dim">not imported</span>}</span>
                <span>Registered</span><span>{fmtTime(sel.createdAt)}{sel.createdBy ? ' by ' + sel.createdBy : ''}</span>
                {sel.lastTest ? <><span>Last test</span><span>{fmtTime(sel.lastTest.at)} · {sel.lastTest.ok ? 'answered in ' + sel.lastTest.ms + ' ms' : sel.lastTest.error}</span></> : null}
                {sel.notes ? <><span>Notes</span><span>{sel.notes}</span></> : null}
              </div>
              {test && test.id === sel.id ? <div className={'ai-test ' + (test.ok ? 'ok' : 'bad')}><Icon name={test.ok ? 'check' : 'alert'} size={14} /> {test.ok ? 'Answered in ' + test.ms + ' ms: ' + (test.answer || '').slice(0, 300) : test.error}</div> : null}
              {can ? <div className="row gap wrap mt">
                {sel.enabled ? <Btn small icon="pause" onClick={() => act(sel, 'disable')}>Disable</Btn> : <Btn small icon="play" onClick={() => act(sel, 'enable')}>Enable</Btn>}
                <Btn small icon="star" disabled={sel.isDefault || !sel.enabled || sel.purpose !== 'chat' || !sel.endpoint} onClick={() => act(sel, 'default')}>Make default</Btn>
                <Btn small icon="layers" onClick={() => newVersion(sel)}>New version</Btn>
                <Btn small icon="upload" onClick={() => importFile(sel)}>Import model file</Btn>
                {sel.file ? <Btn small icon="check" busy={busy === 'verify'} onClick={() => verify(sel)}>Verify file</Btn> : null}
                <Btn small icon="trash" kind="danger" disabled={sel.isDefault} onClick={() => remove(sel)}>Remove</Btn>
              </div> : null}
            </Panel>
          ) : null}
        </div>
      )) : null}
      {tab === 'usage' ? (usage.error ? <ErrorBox error={usage.error} /> : !usage.data ? <Loading /> : (
        <Panel title="Last 30 days" icon="chart" actions={<span className="dim small">Model storage: {fmtBytes(usage.data.storage.bytes)} in {usage.data.storage.files} file(s)</span>}>
          {!usage.data.items.length ? <Empty icon="chart">No inference in the last 30 days.</Empty> : (
            <table className="table compact ai-usage"><thead><tr><th>Model</th><th>Calls</th><th>Failed</th><th>Average</th><th>Slowest</th><th>Text in / out</th><th>Tokens in / out</th><th>Last</th></tr></thead>
              <tbody>{usage.data.items.map((u) => (
                <tr key={String(u.modelId) + u.model}><td><b>{u.model}</b></td><td>{u.calls}</td><td className={u.failed ? 'c-red' : ''}>{u.failed}</td><td className="mono">{u.avgMs} ms</td><td className="mono">{u.maxMs} ms</td>
                  <td className="mono">{u.promptChars} / {u.answerChars}</td><td className="mono">{u.promptTokens == null ? '–' : u.promptTokens} / {u.answerTokens == null ? '–' : u.answerTokens}</td><td>{fmtTime(u.lastAt)}</td></tr>
              ))}</tbody></table>
          )}
        </Panel>
      )) : null}
      {tab === 'log' ? (logs.error ? <ErrorBox error={logs.error} /> : !logs.data ? <Loading /> : (
        <Panel title="Inference log" icon="logs" actions={<label className="check small"><input type="checkbox" checked={failedOnly} onChange={(e) => setFailedOnly(e.target.checked)} /> Failed only</label>}>
          <p className="dim small">Kept {logs.data.settings.retentionDays} days{logs.data.settings.logText ? '; with the questions and answers' : '; without the questions and answers (Settings › AI Gateway keeps them when asked)'}.</p>
          {!logs.data.items.length ? <Empty icon="logs">No inference yet.</Empty> : (
            <table className="table compact ai-log"><thead><tr><th>Time</th><th>Model</th><th>User</th><th>For</th><th>Result</th><th>Time taken</th><th>Text in / out</th></tr></thead>
              <tbody>{logs.data.items.map((l) => (
                <tr key={l.id} title={l.promptText ? l.promptText.slice(0, 500) : undefined}><td>{fmtTime(l.createdAt)}</td><td>{l.model}</td><td>{l.username || '–'}</td><td>{l.purpose}</td>
                  <td>{l.ok ? <span className="c-green">answered</span> : <span className="c-red">{l.error || 'failed'}</span>}</td><td className="mono">{l.ms} ms</td><td className="mono">{l.promptChars} / {l.answerChars}</td></tr>
              ))}</tbody></table>
          )}
        </Panel>
      )) : null}
      {dlg}
    </div>
  );
}
