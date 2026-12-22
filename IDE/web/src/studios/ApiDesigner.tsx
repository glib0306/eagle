// API Designer: publishes Business Activities as REST endpoints of a project
// (Eagle Engine serves them at /api/app/<project>/<path> under the caller's own permissions),
// with a test console and an OpenAPI export.
import { useEffect, useState } from 'react';
import { bridge, get, Activity, Execution } from '../api';
import { useWs, useLoad } from '../store';
import { Btn, Select, Field, Input, Empty, ErrorBox, JsonBox, Badge, download, fmtDur, fmtTime, Toggle, Tabs, PropSection, PropRow, useToolbox } from '../ui';
import { Icon } from '@shared/icons';
import { DesignerProps } from './index';

interface Endpoint { id?: string; method: string; path: string; activity: string; description?: string; summary?: string; enabled?: boolean }
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const SEG_RE = /^(:[A-Za-z_][A-Za-z0-9_]*|[A-Za-z0-9_.-]+)$/;

export function validateEndpoints(list: Endpoint[]): string[] {
  const errors: string[] = []; const seen = new Set<string>();
  list.forEach((e, i) => {
    const w = 'Endpoint #' + (i + 1);
    if (METHODS.indexOf(e.method) < 0) errors.push(w + ': unknown method');
    if (e.path[0] !== '/' || e.path.split('/').slice(1).some((s) => !SEG_RE.test(s))) errors.push(w + ': path must look like /orders or /orders/:id');
    if (!e.activity) errors.push(w + ': choose the Business Activity it runs');
    const key = e.method + ' ' + e.path.replace(/:[^/]+/g, ':');
    if (seen.has(key)) errors.push(w + ': duplicate ' + e.method + ' ' + e.path);
    seen.add(key);
  });
  return errors;
}

function openApi(projectCode: string, title: string, list: Endpoint[], acts: Activity[]) {
  const paths: any = {};
  list.forEach((e) => {
    const p = e.path.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, '{$1}');
    const a = acts.find((x) => x.code === e.activity);
    const params = (e.path.match(/:([A-Za-z_][A-Za-z0-9_]*)/g) || []).map((n) => ({ name: n.slice(1), in: 'path', required: true, schema: { type: 'string' } }));
    const props: any = {};
    (a ? a.inputArgs : []).forEach((x) => { props[x.name] = { type: x.type === 'integer' ? 'integer' : ['number', 'boolean', 'object', 'array', 'string'].indexOf(x.type) >= 0 ? x.type : 'string', description: x.description }; });
    const outProps: any = {};
    (a ? a.outputArgs : []).forEach((x) => { outProps[x.name] = { type: ['number', 'integer', 'boolean', 'object', 'array', 'string'].indexOf(x.type) >= 0 ? x.type : 'string', description: x.description }; });
    const op: any = {
      summary: e.summary || e.description || (a ? a.name : e.activity), description: e.description || undefined, operationId: e.method.toLowerCase() + '_' + e.path.replace(/[^A-Za-z0-9]+/g, '_'),
      parameters: params, 'x-eagle-activity': e.activity,
      responses: { 200: { description: 'Activity output', content: { 'application/json': { schema: { type: 'object', properties: outProps } } } }, 202: { description: 'Still running' }, 422: { description: 'Activity failed' } }
    };
    if (e.method === 'GET' || e.method === 'DELETE') op.parameters = op.parameters.concat(Object.keys(props).filter((k) => !params.some((p: any) => p.name === k)).map((k) => ({ name: k, in: 'query', schema: props[k] })));
    else op.requestBody = { content: { 'application/json': { schema: { type: 'object', properties: props } } } };
    paths[p] = paths[p] || {}; paths[p][e.method.toLowerCase()] = op;
  });
  return { openapi: '3.0.3', info: { title, version: '1.0.0' }, servers: [{ url: '/api/app/' + projectCode }], paths, components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } }, security: [{ bearer: [] }] };
}

export default function ApiDesigner({ res, content, setContent, readOnly, register, active }: DesignerProps) {
  const ws = useWs();
  const list: Endpoint[] = content.endpoints || [];
  const info = Object.assign({ version: '1.0.0', category: res.domain.toUpperCase(), status: 'active' }, content.info);
  const [sel, setSel] = useState(0);
  const [sub, setSub] = useState('params');
  const [resTab, setResTab] = useState('body');
  const acts = useLoad(() => get<{ items: Activity[] }>('/activities'), []);
  const activities = acts.data ? acts.data.items : [];
  const ep = list[sel];
  const [testInput, setTestInput] = useState<any>({});
  const [params, setParams] = useState<Record<string, string>>({});
  const [result, setResult] = useState<{ status: number; body: any; ms: number; size: number; headers: Record<string, string>; exec?: string; url: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const errors = validateEndpoints(list);
  const setList = (l: Endpoint[]) => setContent(Object.assign({}, content, { endpoints: l.map((x) => { const o: any = { method: x.method, path: x.path, activity: x.activity, description: x.description || '' }; if (x.summary) o.summary = x.summary; if (x.enabled === false) o.enabled = false; return o; }) }));
  const patch = (p: Partial<Endpoint>) => setList(list.map((x, i) => (i === sel ? Object.assign({}, x, p) : x)));
  const setInfo = (p: any) => setContent(Object.assign({}, content, { info: Object.assign({}, info, p) }));
  const act = ep ? activities.find((a) => a.code === ep.activity) : undefined;
  const pathParams = ep ? (ep.path.match(/:([A-Za-z_][A-Za-z0-9_]*)/g) || []).map((s) => s.slice(1)) : [];
  const bodyIn = !!ep && ep.method !== 'GET' && ep.method !== 'DELETE';
  const calls = useLoad(() => (act ? get<{ items: Execution[] }>('/executions?type=activity&limit=20&q=' + encodeURIComponent(act.code)).then((r) => r.items.filter((e: any) => e.targetCode === act.code)).catch(() => [] as Execution[]) : Promise.resolve([] as Execution[])), [act ? act.code : '', result ? result.ms : 0]);

  useEffect(() => {
    if (!act) return;
    const o: any = {};
    act.inputArgs.filter((a) => pathParams.indexOf(a.name) < 0).forEach((a) => { o[a.name] = a.default !== undefined && a.default !== null ? a.default : a.type === 'number' || a.type === 'integer' ? 0 : a.type === 'boolean' ? false : ''; });
    setTestInput(o); setResult(null);
  }, [act && act.code, ep && ep.path]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = async () => {
    if (!ep) return;
    if (!res.projectCode) { ws.toast('Assign this API definition to a project (Properties) and save it first', 'error'); return; }
    let path = ep.path;
    for (const p of pathParams) { if (!params[p]) { ws.toast('Fill the path parameter ' + p, 'error'); return; } path = path.replace(':' + p, encodeURIComponent(params[p])); }
    let url = '/api/app/' + res.projectCode + path; let body: any;
    if (!bodyIn) { const q = Object.keys(testInput).filter((k) => testInput[k] !== '' && testInput[k] !== null).map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(typeof testInput[k] === 'object' ? JSON.stringify(testInput[k]) : testInput[k])).join('&'); if (q) url += '?' + q; }
    else body = testInput;
    setBusy(true); const t0 = Date.now();
    try {
      const r = await bridge.api(ep.method, url, body);
      const b = r.body !== null && r.body !== undefined ? r.body : r.text;
      setResult({ status: r.status, body: b, ms: Date.now() - t0, size: (typeof b === 'string' ? b : JSON.stringify(b) || '').length, headers: (r.headers || {}) as Record<string, string>, exec: r.headers['x-execution-id'], url });
      ws.log(r.status < 300 ? 'success' : 'error', 'API ' + res.code, ep.method + ' ' + url + ' → ' + r.status);
    } catch (e: any) { setResult({ status: 0, body: e.message, ms: Date.now() - t0, size: 0, headers: {}, url }); }
    finally { setBusy(false); }
  };
  const addEndpoint = (method: string) => { setList(list.concat([{ method, path: '/items' + (method === 'GET' || method === 'POST' ? '' : '/:id'), activity: '' }])); setSel(list.length); };
  const exportOpenApi = () => download(res.code + '.openapi.json', JSON.stringify(openApi(res.projectCode || 'project', res.name, list.filter((e) => e.enabled !== false), activities), null, 2), [{ name: 'OpenAPI', extensions: ['json'] }]);
  useEffect(() => { register({ test: send, validate: () => { if (errors.length) errors.forEach((e) => ws.log('error', res.code, e)); else ws.log('success', res.code, 'API definition is valid (' + list.length + ' endpoint(s))'); } }); });
  useEffect(() => { ws.setStatus({ API: res.code, Endpoints: String(list.length), 'Base Path': '/api/app/' + (res.projectCode || '?'), Version: info.version }); }, [list.length, res.projectCode, info.version]); // eslint-disable-line react-hooks/exhaustive-deps
  useToolbox(() => ({ title: 'API Components', groups: [
    { label: 'Endpoints', items: METHODS.map((m) => ({ icon: m === 'GET' ? 'download' : m === 'DELETE' ? 'trash' : m === 'POST' ? 'plus' : 'edit', label: m, disabled: readOnly, title: 'Add a ' + m + ' endpoint', run: () => addEndpoint(m) })) },
    { label: 'Tools', items: [
      { icon: 'play', label: 'Test', disabled: !ep, run: send },
      { icon: 'check', label: 'Validate', run: () => { if (errors.length) errors.forEach((e) => ws.log('error', res.code, e)); else ws.toast('API definition is valid', 'success'); } },
      { icon: 'file', label: 'OpenAPI', run: exportOpenApi },
      { icon: 'zap', label: 'Activity', disabled: !act, title: 'Open the Business Activity', run: () => act && ws.open('activity', act.id, act.code, 'zap') }
    ] }
  ] }), [readOnly, sel, list.length, act ? act.code : '', errors.length]);

  const example = (args: { name: string; type: string; default?: any }[]) => { const o: any = {}; args.forEach((a) => { o[a.name] = a.default !== undefined && a.default !== null ? a.default : a.type === 'number' || a.type === 'integer' ? 0 : a.type === 'boolean' ? false : a.type === 'array' ? [] : a.type === 'object' ? {} : ''; }); return o; };
  const paramRows = act ? pathParams.map((p) => ({ name: p, where: 'path', type: (act.inputArgs.find((a) => a.name === p) || { type: 'string' }).type, required: true, def: '', desc: (act.inputArgs.find((a) => a.name === p) || { description: '' }).description || '' }))
    .concat(act.inputArgs.filter((a) => pathParams.indexOf(a.name) < 0).map((a) => ({ name: a.name, where: bodyIn ? 'body' : 'query', type: a.type, required: !!a.required, def: a.default === undefined ? '' : JSON.stringify(a.default), desc: a.description || '' }))) : [];

  return (
    <div className="api-layout">
      <div className="side-list">
        <div className="side-head"><b>Endpoints</b><span className="grow" />
          <Btn small icon="plus" kind="success" disabled={readOnly} onClick={() => addEndpoint('GET')}>Add</Btn></div>
        {list.length === 0 ? <Empty icon="api">No endpoints yet</Empty> : null}
        {list.map((e, i) => (
          <div key={i} className={'list-item' + (i === sel ? ' active' : '') + (e.enabled === false ? ' muted' : '')} onClick={() => setSel(i)}>
            <span className={'method m-' + e.method.toLowerCase()}>{e.method}</span><span className="mono grow ellipsis">{e.path}</span>
            {!readOnly ? <button className="icon-btn" title="Remove" onClick={(ev) => { ev.stopPropagation(); setList(list.filter((_, j) => j !== i)); setSel(Math.max(0, sel - (i <= sel ? 1 : 0))); }}><Icon name="x" size={13} /></button> : null}
          </div>
        ))}
        <div className="side-foot">
          <div className="dim small">Base URL</div>
          <div className="mono small">/api/app/{res.projectCode || '<project>'}</div>
          <Btn small icon="download" onClick={exportOpenApi}>OpenAPI export</Btn>
        </div>
      </div>
      <div className="api-main">
        {errors.length ? <div className="problems">{errors.map((e) => <div key={e} className="problem"><Icon name="alert" size={13} />{e}</div>)}</div> : null}
        {acts.error ? <ErrorBox error={acts.error} /> : null}
        {!ep ? <Empty icon="api">Add an endpoint to publish a Business Activity as REST.</Empty> : (
          <>
            <section className="panel api-config">
              <header><b>Endpoint Configuration</b><span className="grow" /><label className="check">Enabled <Toggle value={ep.enabled !== false} disabled={readOnly} onValue={(v) => patch({ enabled: v ? undefined : false })} /></label></header>
              <div className="api-config-grid">
                <Field label="Method"><Select value={ep.method} onValue={(v) => patch({ method: v })} options={METHODS} disabled={readOnly} /></Field>
                <Field label="Path" hint="Words, and values taken from the address (parameters)"><PathBuilder value={ep.path} params={act ? (act.inputArgs || []).map((x: any) => x.name) : []} disabled={readOnly} onValue={(v) => patch({ path: v })} /></Field>
                <Field label="Business Activity"><Select value={ep.activity} onValue={(v) => patch({ activity: v })} placeholder="(choose)" disabled={readOnly} options={activities.map((a) => ({ value: a.code, label: a.code + ' · ' + a.name + (a.enabled ? '' : ' (disabled)') }))} /></Field>
                <Field label="Summary"><Input value={ep.summary || ''} placeholder={act ? act.name : ''} onValue={(v) => patch({ summary: v })} disabled={readOnly} /></Field>
                <Field label="Description" wide><Input value={ep.description || ''} onValue={(v) => patch({ description: v })} disabled={readOnly} /></Field>
              </div>
              <Tabs value={sub} onChange={setSub} tabs={[{ id: 'params', label: 'Parameters (' + paramRows.length + ')' }, { id: 'request', label: 'Request' }, { id: 'response', label: 'Response' }, { id: 'security', label: 'Security' }, { id: 'events', label: 'Events' }]} />
              <div className="api-sub">
                {!act ? <div className="dim pad">Choose the Business Activity this endpoint runs: its arguments become the parameters.</div> : null}
                {act && sub === 'params' ? (
                  <table className="grid-table"><thead><tr><th>Name</th><th>In</th><th>Type</th><th>Required</th><th>Default</th><th>Description</th></tr></thead>
                    <tbody>{paramRows.map((p) => <tr key={p.where + p.name}><td className="mono">{p.name}</td><td><span className={'chip ' + (p.where === 'path' ? 'purple' : p.where === 'body' ? 'blue' : 'green')}>{p.where}</span></td><td>{p.type}</td><td>{p.required ? <Icon name="check" size={13} className="c-green" /> : ''}</td><td className="mono dim">{p.def}</td><td className="dim">{p.desc}</td></tr>)}
                      {!paramRows.length ? <tr><td colSpan={6} className="dim">{act.code} declares no input arguments: any {bodyIn ? 'body' : 'query'} is passed through.</td></tr> : null}</tbody></table>
                ) : null}
                {pathParams.filter((p) => act && !act.inputArgs.some((a) => a.name === p)).map((p) => <div key={p} className="warn small"><Icon name="alert" size={12} /> Path parameter {p} is not an input of {act!.code}</div>)}
                {act && sub === 'request' ? (
                  <div className="row gap wrap top">
                    <div className="grow"><div className="dim small">Content-Type: {bodyIn ? 'application/json' : '(none: arguments go in the query string)'} · Authorization: Bearer &lt;Eagle Engine session token&gt;</div>
                      <pre className="json-view">{ep.method + ' /api/app/' + (res.projectCode || '<project>') + ep.path + (bodyIn ? '\n\n' + JSON.stringify(example(act.inputArgs.filter((a) => pathParams.indexOf(a.name) < 0)), null, 2) : '?' + act.inputArgs.filter((a) => pathParams.indexOf(a.name) < 0).map((a) => a.name + '=…').join('&'))}</pre></div>
                  </div>
                ) : null}
                {act && sub === 'response' ? (
                  <table className="grid-table"><thead><tr><th>Status</th><th>When</th><th>Body</th></tr></thead><tbody>
                    <tr><td><span className="chip green">200</span></td><td>Activity completed</td><td className="mono dim">activity output ({act.outputArgs.map((a) => a.name).join(', ') || 'any'})</td></tr>
                    <tr><td><span className="chip yellow">202</span></td><td>Still running after 120 s</td><td className="mono dim">{'{ executionId, status }'}</td></tr>
                    <tr><td><span className="chip red">401 / 403</span></td><td>No session / missing permission</td><td className="mono dim">{'{ error }'}</td></tr>
                    <tr><td><span className="chip red">404</span></td><td>Endpoint not found or disabled</td><td className="mono dim">{'{ error }'}</td></tr>
                    <tr><td><span className="chip red">409</span></td><td>Execution cancelled</td><td className="mono dim">{'{ error, executionId }'}</td></tr>
                    <tr><td><span className="chip red">422</span></td><td>Activity failed</td><td className="mono dim">{'{ error, executionId }'}</td></tr>
                  </tbody></table>
                ) : null}
                {act && sub === 'security' ? (
                  <div className="valid-list">
                    <div><Icon name="lock" size={15} className="c-blue" />Authentication: Eagle Engine session (Bearer token); anonymous calls are refused.</div>
                    <div><Icon name="key" size={15} className="c-yellow" />Permissions: executions.run{act.requiredPermission ? ' and ' + act.requiredPermission : ''} (enforced by the ECU for each call).</div>
                    <div><Icon name="checkCircle" size={15} className="c-green" />Runs under the caller's own account: an endpoint can never do more than its caller may.</div>
                    <div><Icon name="list" size={15} className="c-cyan" />Every call is an audited execution (trigger type api).</div>
                  </div>
                ) : null}
                {act && sub === 'events' ? (
                  <table className="grid-table hover"><thead><tr><th>#</th><th>Status</th><th>User</th><th>Queued</th><th>Duration</th></tr></thead>
                    <tbody>{(calls.data || []).map((e) => <tr key={e.id} className="clickable" onClick={() => ws.open('debug', e.id, 'Execution #' + e.id, 'bug')}><td>{e.id}</td><td><Badge status={e.status} /></td><td>{e.username}</td><td className="dim">{fmtTime(e.queuedAt)}</td><td>{fmtDur(e.durationMs)}</td></tr>)}
                      {calls.data && !calls.data.length ? <tr><td colSpan={5} className="dim">No executions of {act.code} yet.</td></tr> : null}</tbody></table>
                ) : null}
              </div>
            </section>
            <div className="api-bottom">
              <section className="panel">
                <header><b>Response Schema (200 OK)</b></header>
                {act ? <pre className="json-view">{JSON.stringify(act.outputArgs.length ? example(act.outputArgs) : { '(any)': 'activity output' }, null, 2)}</pre> : <div className="dim pad">-</div>}
              </section>
              <section className="panel api-test">
                <header><b>Test Endpoint</b></header>
                <div className="row gap"><span className={'method m-' + ep.method.toLowerCase()}>{ep.method}</span><span className="mono small grow ellipsis">/api/app/{res.projectCode || '?'}{ep.path}</span><Btn small kind="primary" icon="play" busy={busy} onClick={send}>Send</Btn></div>
                {pathParams.map((p) => <Field key={p} label={':' + p}><Input value={params[p] || ''} onValue={(v) => setParams(Object.assign({}, params, { [p]: v }))} /></Field>)}
                <div className="dim small">{bodyIn ? 'Body' : 'Query'}</div>
                <JsonBox value={testInput} onValue={setTestInput} rows={4} args={act ? act.inputArgs : undefined} />
                {result ? (
                  <div className="api-result">
                    <div className="row gap"><Badge status={result.status >= 200 && result.status < 300 ? 'completed' : result.status === 202 ? 'running' : 'failed'}>{result.status || 'error'}</Badge><span className="dim small">Time: {fmtDur(result.ms)}</span><span className="dim small">Size: {(result.size / 1024).toFixed(2)} KB</span><span className="grow" />
                      {result.exec ? <a className="link small" onClick={() => ws.open('debug', result.exec!, 'Execution #' + result.exec, 'bug')}>Execution #{result.exec}</a> : null}</div>
                    <div className="mini-tabs">{['body', 'headers'].map((t) => <button key={t} className={resTab === t ? 'on' : ''} onClick={() => setResTab(t)}>{t === 'body' ? 'Response' : 'Headers'}</button>)}</div>
                    <pre className="json-view">{resTab === 'headers' ? Object.keys(result.headers).map((k) => k + ': ' + result.headers[k]).join('\n') : typeof result.body === 'string' ? result.body : JSON.stringify(result.body, null, 2)}</pre>
                  </div>
                ) : <p className="dim small">Save first: the server serves the saved definition. The request runs with your own session and permissions.</p>}
              </section>
            </div>
          </>
        )}
      </div>
      <aside className="props-panel">
        <div className="props-title"><Icon name="api" size={18} className="c-cyan" /><b>API Properties</b></div>
        <PropSection title="General">
          <PropRow label="API Name"><span>{res.name}</span></PropRow>
          <PropRow label="Base Path"><span className="mono">/api/app/{res.projectCode || '?'}</span></PropRow>
          <PropRow label="Version"><Input value={info.version} disabled={readOnly} onValue={(v) => setInfo({ version: v })} /></PropRow>
          <PropRow label="Category"><Input value={info.category} disabled={readOnly} onValue={(v) => setInfo({ category: v })} /></PropRow>
          <PropRow label="Endpoints"><span>{list.filter((e) => e.enabled !== false).length} enabled / {list.length}</span></PropRow>
        </PropSection>
        <PropSection title="Authentication">
          <PropRow label="Type"><span>Eagle Engine session (Bearer)</span></PropRow>
          <PropRow label="Permission"><span className="mono">executions.run</span></PropRow>
        </PropSection>
        <PropSection title="CORS" open={false}><p className="dim small">Eagle Engine serves the API to the Eagle IIMS IDE, the App Runtime and local clients only; cross-origin browser access is not enabled.</p></PropSection>
        <PropSection title="Logging" open={false}><p className="dim small">Each call is stored as an execution with its input, output, log and duration (Execution Control).</p></PropSection>
        <PropSection title="Validation" count={errors.length} open={!!errors.length}>{errors.length ? errors.map((e) => <div key={e} className="small c-yellow">{e}</div>) : <div className="small c-green">Definition is valid.</div>}</PropSection>
        <PropSection title="Documentation" open={false}><p className="dim small">OpenAPI 3.0 with request and response schemas from the activities' arguments.</p><Btn small icon="download" onClick={exportOpenApi}>Export OpenAPI</Btn></PropSection>
      </aside>
    </div>
  );
}

// The path as pieces: fixed words and parameters (":name", a value taken from the address and passed to the activity).
function PathBuilder({ value, onValue, params, disabled }: { value: string; onValue(v: string): void; params: string[]; disabled?: boolean }) {
  const [word, setWord] = useState('');
  const segs = (value || '').split('/').filter(Boolean);
  const put = (list: string[]) => onValue('/' + list.join('/'));
  const free = params.filter((p) => segs.indexOf(':' + p) < 0);
  const addWord = () => { const w = word.trim().toLowerCase().replace(/[^a-z0-9_-]/g, ''); if (w) { put(segs.concat([w])); setWord(''); } };
  return (
    <span className="xb-tpl api-path">
      <span className="dim mono">/</span>
      {segs.map((s, i) => <span key={i} className={'xb-chip' + (s[0] === ':' ? ' xb-f' : '')} title={s[0] === ':' ? 'Parameter: the value in this place of the address' : 'A fixed word'}>
        {s[0] === ':' ? '{' + s.slice(1) + '}' : s}
        {!disabled ? <button className="x" title="Remove" onClick={() => put(segs.filter((_, j) => j !== i))}><Icon name="x" size={10} /></button> : null}
      </span>)}
      {!disabled ? <>
        <input className="xb-in" value={word} placeholder="word" size={8} onChange={(e) => setWord(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === '/') { e.preventDefault(); addWord(); } }} onBlur={addWord} />
        <select className="xb-in xb-add" value="" title="A value taken from this place of the address" onChange={(e) => { if (e.target.value) put(segs.concat([':' + e.target.value])); }}>
          <option value="">+ parameter</option>{free.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
      </> : null}
    </span>
  );
}
