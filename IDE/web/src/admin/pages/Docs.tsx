// Documentation (Help › Documentation): how to build an application without programming, and references read from
// the running Eagle Engine (REST API with permissions, activity handlers, expression functions), the extension SDK
// (plugins, the client library) and the industry template library. Works offline.
import { useMemo, useState } from 'react';
import { get, post } from '../api';
import { Btn, Empty, ErrorBox, fmtTime, Loading, PageHead, Panel, SideMenu, useAction, useLoad } from '@shared/ui';

interface Route { method: string; path: string; perms: string[] }
interface Handler { name: string; domain: string; description: string; permission: string | null; inputs: { name: string; type: string; required?: boolean; description?: string }[]; plugin: string | null }
interface Fn { name: string; signature: string; description: string }
interface Template { id: string; industry: string; title: string; prefix: string; summary: string; spec: string }

const MENU = [
  { id: 'start', label: 'Getting Started', icon: 'play' }, { id: 'modules', label: 'The IDE', icon: 'layers' }, { id: 'templates', label: 'Industry Templates', icon: 'grid' },
  { id: 'api', label: 'REST API', icon: 'code' }, { id: 'handlers', label: 'Activity Handlers', icon: 'zap' }, { id: 'expr', label: 'Expressions', icon: 'sigma' }, { id: 'sdk', label: 'Extension SDK', icon: 'plug' },
  { id: 'kb', label: 'AI Knowledge Base', icon: 'ai' }, { id: 'compat', label: 'Compatibility', icon: 'check' }
];
const KB_SOURCES: Record<string, string> = { docs: 'Technical documentation', app: 'Application documentation', template: 'Industry templates', database: 'Database metadata', rule: 'Business rules', document: 'Approved documents' };
interface KbStatus { builtAt: string | null; ms?: number; items: number; terms?: number; counts: Record<string, number> | null }
interface KbHit { source: string; ref: string; title: string; text: string; score: number }

// Compatibility matrix of this release (SRS 6.6): supported, tested with, and what this installation runs.
interface Compat { release: string; items: { area: string; component: string; supported: string; tested: string; how: string; status: string }[]; installed: { release: string; os: string; node: string; mysql: string | null; sqlite: string | null; python: string | null; libraries: string[] } }
function Compatibility() {
  const d = useLoad(() => get<Compat>('/docs/compatibility'), []);
  if (d.error) return <ErrorBox error={d.error} />;
  if (!d.data) return <Loading />;
  const x = d.data; const i = x.installed;
  return (
    <>
      <Panel title={'Compatibility matrix · Eagle IIMS ' + x.release} icon="check">
        <p className="dim small">What this release supports, what its automated test suites ran on, and how each part is tested. "Not tested" is not claimed as working.</p>
        <table className="table compact compat-table"><thead><tr><th>Area</th><th>Component</th><th>Supported</th><th>Tested with</th><th>How it is tested</th></tr></thead>
          <tbody>{x.items.map((m) => (
            <tr key={m.area + m.component} className={'compat-' + m.status}><td className="dim">{m.area}</td><td><b>{m.component}</b></td><td>{m.supported}</td>
              <td>{m.status === 'tested' ? <span className="c-green">{m.tested}</span> : <span className="c-orange">{m.tested}</span>}</td><td className="small dim">{m.how}</td></tr>
          ))}</tbody></table>
      </Panel>
      <Panel title="This installation" icon="server">
        <div className="info-rows compat-installed">
          <span>Eagle IIMS</span><span>{i.release}</span>
          <span>Operating system</span><span>{i.os}</span>
          <span>Node.js</span><span>{i.node}</span>
          <span>MySQL (BizDB)</span><span>{i.mysql || '–'}</span>
          <span>SQLite (offline apps)</span><span>{i.sqlite || '–'}</span>
          <span>Python (models)</span><span>{i.python || 'not found'}</span>
          <span>Libraries</span><span className="mono small">{i.libraries.join(' · ')}</span>
        </div>
      </Panel>
    </>
  );
}

// The local AI knowledge base: what it holds, built again on request, and searched as the AI assistant searches it.
function KnowledgeBase() {
  const { run, busy } = useAction();
  const st = useLoad(() => get<KbStatus>('/ai/knowledge'), []);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<KbHit[] | null>(null);
  const search = () => run('Search', () => get<{ items: KbHit[]; status: KbStatus }>('/ai/knowledge/search?q=' + encodeURIComponent(q))).then((r) => { if (r) { setHits(r.items); st.setData(r.status); } });
  const s = st.data;
  return (
    <Panel title="AI Knowledge Base" icon="ai" actions={<Btn small icon="refresh" busy={busy === 'Rebuild'} onClick={() => run('Rebuild', () => post<KbStatus>('/ai/knowledge/reindex'), 'Knowledge base built').then((r) => { if (r) st.setData(r); })}>Rebuild</Btn>}>
      <p className="dim small">Kept on this computer and used by the AI assistant to answer with this installation's own documentation, applications, tables and rules, and the documents marked "Use for AI answers" in Documents. Each user finds only what they may open. It is built again when it is ten minutes old or a document changes.</p>
      {st.error ? <ErrorBox error={st.error} /> : !s ? <Loading /> : (
        <div className="kb-status">
          {s.builtAt ? <span className="dim small">{s.items} passages, {s.terms} words, built {fmtTime(s.builtAt)} in {s.ms} ms</span> : <span className="dim small">Not built yet: it is built at the first search.</span>}
          {s.counts ? <div className="kb-counts">{Object.keys(KB_SOURCES).map((k) => <span key={k} className="pill small">{KB_SOURCES[k]}: {s.counts![k] || 0}</span>)}</div> : null}
        </div>
      )}
      <div className="row gap mt">
        <input className="docs-filter grow" name="kb-search" placeholder="Search the knowledge base, e.g. approval workflow" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && q.trim()) search(); }} />
        <Btn small kind="primary" icon="search" disabled={!q.trim()} busy={busy === 'Search'} onClick={search}>Search</Btn>
      </div>
      {hits === null ? null : !hits.length ? <Empty icon="search">Nothing found</Empty> : (
        <div className="kb-hits">{hits.map((h) => (
          <div key={h.ref + h.title} className="kb-hit"><div><span className="pill small">{KB_SOURCES[h.source] || h.source}</span> <b>{h.title}</b> <span className="dim small">score {h.score}</span></div>
            <div className="dim small">{h.text.length > 400 ? h.text.slice(0, 400) + '…' : h.text}</div></div>
        ))}</div>
      )}
    </Panel>
  );
}

const STEPS: [string, string][] = [
  ['Create a project', 'Develop › Projects › New: a project holds everything of one application.'],
  ['Design the tables', 'Develop › Database: tables, fields, relations and behaviour (formulas, checks, states). Apply makes them in BizDB; a backup is made first.'],
  ['Design forms and pages', 'Develop › Interface: drag components onto the canvas and bind them to fields; a form submits to a Business Activity.'],
  ['Connect to the data', 'A Business Activity with a data handler (data.insert, data.update, data.query) saves and reads rows; no code is needed.'],
  ['Add business rules', 'Decision tables (Develop › Workflow › Business Rule) and checks in the data model decide what is allowed.'],
  ['Design the workflow', 'Develop › Workflow: steps, decisions, approvals by a role, notifications, loops and error paths.'],
  ['Build dashboards and reports', 'Develop › Dashboard and Report: charts, KPIs, pivot tables, Excel and PDF; reports can run on a schedule.'],
  ['Set permissions', 'Administer › Roles, Users and Access Policies: who may open the application and which rows each user sees.'],
  ['Make the application', 'Develop › App Designer: the screens end users see (tables, boards, calendars, forms, dashboards, tasks), with offline work.'],
  ['Package and deploy', 'Publish › Build: deploy the project and build the package (web, Windows, Android); users open it at /run without internet.']
];
const MODULES: [string, string][] = [
  ['Develop', 'Projects, Database, Interface (forms, pages, dashboards), Report, Workflow, Business Script, Activities, App Designer, Models (prediction), Terminal'],
  ['Operate', 'Health and monitoring, Devices (CPS), Documents, Report Schedules, Logs'],
  ['Administer', 'Enterprise and organization, Users and Personnel, Roles, Access Policies, Sessions and Security, Applications, Packages, Eagle Engine settings, Backup and Recovery, License, ISO Conformance, SRS Traceability, Audit History'],
  ['Publish', 'Build web, Windows and Android editions of an application; publish them for download on /get']
];

const PLUGIN = `{
  "prefix": "acme",
  "description": "Labels for the ACME printers",
  "handlers": [{
    "name": "acme.label",
    "description": "Makes the label text of a lot",
    "domain": "mes",
    "inputs": [{ "name": "lot", "type": "string", "required": true },
               { "name": "qty", "type": "integer", "default": 1 }],
    "source": "const row = (await eagle.data.rows('lot', [{ column: 'code', value: input.lot }]))[0];\\nreturn { text: input.lot + ' x' + input.qty, item: row ? row.item : null };"
  }]
}`;
const CLIENT = `const EagleClient = require('./eagle-client');      // shared/node/eagle-client.js
const c = new EagleClient({ client: 'my-tool', host: '127.0.0.1', apiPort: 46101 });
await c.login('user', 'password');                    // two-step sign-in: c.loginMfa(token, code)
const r = await c.request('POST', '/api/executions', { type: 'activity', target: 'BA_PrintLabel', input: { lot: 'L-17' } });
console.log(r.status, r.body);`;

export default function Docs() {
  const [sec, setSec] = useState('start');
  const [q, setQ] = useState('');
  const api = useLoad(() => (sec === 'api' ? get<{ count: number; items: Route[] }>('/docs/api') : Promise.resolve(null)), [sec]);
  const handlers = useLoad(() => (sec === 'handlers' ? get<{ items: Handler[] }>('/docs/handlers').then((r) => r.items) : Promise.resolve(null)), [sec]);
  const expr = useLoad(() => (sec === 'expr' ? get<{ operators: string[]; literals: string[]; functions: Fn[] }>('/docs/expressions') : Promise.resolve(null)), [sec]);
  const tpl = useLoad(() => (sec === 'templates' ? get<{ items: Template[] }>('/ai/templates').then((r) => r.items) : Promise.resolve(null)), [sec]);
  const routes = useMemo(() => (api.data ? api.data.items.filter((r) => !q || (r.method + ' ' + r.path + ' ' + r.perms.join(' ')).toLowerCase().indexOf(q.toLowerCase()) >= 0) : []), [api.data, q]);

  let body: React.ReactNode = null;
  if (sec === 'start') body = (
    <Panel title="Build an Application without Programming" icon="play">
      <ol className="docs-steps">{STEPS.map(([t, d]) => <li key={t}><b>{t}</b><div className="dim">{d}</div></li>)}</ol>
      <div className="note-box small">Faster: Project › Generate App makes the tables and the application from a short description or an industry template; change them afterwards in their studios.</div>
    </Panel>
  );
  else if (sec === 'modules') body = (
    <Panel title="Where Things Are" icon="layers">
      <table className="table compact"><tbody>{MODULES.map(([m, d]) => <tr key={m}><td><b>{m}</b></td><td>{d}</td></tr>)}</tbody></table>
    </Panel>
  );
  else if (sec === 'templates') body = (
    <Panel title="Industry Template Library" icon="grid">
      <p className="dim small">Each template is a description for Project › Generate App: it becomes related tables, an application with boards and calendars where they fit, and can be changed before and after generating.</p>
      {tpl.error ? <ErrorBox error={tpl.error} /> : !tpl.data ? <Loading /> : tpl.data.map((t) => (
        <div key={t.id} className="docs-tpl"><b>{t.title}</b> <span className="pill small">{t.industry}</span><div className="dim small">{t.summary}</div><pre className="docs-code">{t.spec}</pre></div>
      ))}
    </Panel>
  );
  else if (sec === 'api') body = (
    <Panel title="REST API" icon="code">
      <p className="dim small">Every route of this Eagle Engine, read from the running server, with the permissions it needs. Requests send the session token (Authorization: Bearer …); answers are JSON. Limits: see Sessions & Security › API Rate Limits.</p>
      <input className="docs-filter" placeholder="Filter: path, method or permission" value={q} onChange={(e) => setQ(e.target.value)} />
      {api.error ? <ErrorBox error={api.error} /> : !api.data ? <Loading /> : (
        <table className="table compact docs-api"><thead><tr><th>Method</th><th>Path</th><th>Permission</th></tr></thead>
          <tbody>{routes.map((r) => <tr key={r.method + r.path}><td className={'mono m-' + r.method.toLowerCase()}>{r.method}</td><td className="mono">{r.path}</td><td className="mono small">{r.perms.join(', ') || (/^\/api\/(auth|health|public)/.test(r.path) ? '-' : 'signed in')}</td></tr>)}</tbody></table>
      )}
      {api.data ? <div className="dim small">{routes.length} of {api.data.count} routes</div> : null}
    </Panel>
  );
  else if (sec === 'handlers') body = (
    <Panel title="Activity Handlers" icon="zap">
      <p className="dim small">What a Simple Business Activity can do without code. Its configuration gives fixed inputs; the caller gives the rest.</p>
      {handlers.error ? <ErrorBox error={handlers.error} /> : !handlers.data ? <Loading /> : !handlers.data.length ? <Empty>None</Empty> : (
        <table className="table compact"><thead><tr><th>Handler</th><th>What it does</th><th>Inputs</th><th>Permission</th></tr></thead>
          <tbody>{handlers.data.map((h) => <tr key={h.name}><td className="mono">{h.name}{h.plugin ? <div className="dim small">plugin {h.plugin}</div> : null}</td><td>{h.description}</td><td className="small mono">{(h.inputs || []).map((i) => i.name + (i.required ? '*' : '') + ': ' + i.type).join(', ')}</td><td className="mono small">{h.permission || '-'}</td></tr>)}</tbody></table>
      )}
    </Panel>
  );
  else if (sec === 'expr') body = (
    <Panel title="Expressions" icon="sigma">
      <p className="dim small">Conditions of workflow flows and loops, input mappings, assignments and rules use this small language; it is checked when saved and never runs code.</p>
      {expr.error ? <ErrorBox error={expr.error} /> : !expr.data ? <Loading /> : <>
        <div className="kv small"><div>Operators</div><div className="mono">{expr.data.operators.join('   ')}</div><div>Values</div><div className="mono">{expr.data.literals.join('; ')}</div></div>
        <table className="table compact mt"><thead><tr><th>Function</th><th>Gives</th></tr></thead><tbody>{expr.data.functions.map((f) => <tr key={f.name}><td className="mono">{f.signature}</td><td>{f.description}</td></tr>)}</tbody></table>
      </>}
    </Panel>
  );
  else if (sec === 'kb') body = <KnowledgeBase />;
  else if (sec === 'compat') body = <Compatibility />;
  else if (sec === 'sdk') body = (
    <div className="col">
      <Panel title="Plugins: New Activity Handlers" icon="plug">
        <p className="dim small">A plugin (Develop › Business Script › New plugin) adds handlers that activities, workflows and packages use like the built-in ones. Its JavaScript runs in the script sandbox with the rights of the user it runs for, so a plugin never gives anyone more rights. Packages carry plugins to other installations.</p>
        <pre className="docs-code">{PLUGIN}</pre>
      </Panel>
      <Panel title="Client Library" icon="code">
        <p className="dim small">Programs on this computer or the network use the REST API directly or through the Node client library (shared/node/eagle-client.js).</p>
        <pre className="docs-code">{CLIENT}</pre>
      </Panel>
      <Panel title="Extending the Data and the Screens" icon="layers">
        <p className="dim small">Packages extend the data models and screens of other packages without changing them; activity grants let an activity change only the tables it names; the App Designer's screens and the self-service views of users need no code.</p>
      </Panel>
    </div>
  );

  return (
    <div className="page">
      <PageHead icon="help" title="Documentation" subtitle="Building applications with Eagle IIMS IDE, and the references of this Eagle Engine" />
      <div className="docs-layout">
        <SideMenu title="Documentation" icon="help" items={MENU} value={sec} onChange={setSec} />
        <div className="docs-body">{body}</div>
      </div>
    </div>
  );
}
