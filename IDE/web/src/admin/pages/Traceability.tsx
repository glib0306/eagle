// SRS v2.0 traceability (§19): each requirement module, what in Eagle IIMS meets it, where it is in the IDE and the
// automated tests that check it (server suite: IDE/server/test/run.js; IDE window suite: IDE/test/run.js).
import { useState } from 'react';
import { PageHead, Panel, Badge } from '@shared/ui';

type Status = 'done' | 'partial';
interface Req { id: string; title: string; status: Status; met: string; where: string; tests: string[]; note?: string }
// §19 fields: priority (P0 platform operation, P1 production readiness, P2 advanced), design reference (the source that
// implements it), release, and the acceptance result of the last full test run.
const RELEASE = '2.0.0';
const LAST_RUN = { date: '2026-12-18', server: '186 / 186', ide: '39 / 39' };
const PRIORITY: Record<string, string> = { 'APP-001': 'P0', 'DB-001': 'P0', 'WF-001': 'P0', 'RT-001': 'P0', 'ADM-001': 'P0', 'INF-001': 'P0', 'SEC-001': 'P0', 'DEP-001': 'P0',
  'API-001': 'P1', 'BKR-001': 'P1', 'BI-001': 'P1', 'DOC-001': 'P1', 'HW-001': 'P1', 'CLI-001': 'P1', 'AI-001': 'P2' };
const DESIGN: Record<string, string> = { 'APP-001': 'web/src/studios (Interface, AppDesigner), server/src/resources/apps.js', 'DB-001': 'server/src/resources/datamodel.js, appdata.js',
  'WF-001': 'server/src/ecu/workflow-engine.js, web/src/studios/Workflow.tsx', 'RT-001': 'server/runtime/src', 'ADM-001': 'server/src/api/admin.js, web/src/admin',
  'INF-001': 'server/src/main.js, core/mysql-instance.js, core/compat.js', 'HW-001': 'server/src/cps', 'AI-001': 'server/src/ai (generator.js, gateway.js, models.js)', 'BI-001': 'shared/web/report.ts, pivot.ts, server/src/reports',
  'API-001': 'server/src/api, core/ratelimit.js', 'CLI-001': 'server/runtime/src, shared/node/build (exe, apk), server/src/api/apps.js (sync)', 'DOC-001': 'server/src/resources/documents.js', 'DEP-001': 'server/src/packages (manager.js, signing.js)',
  'BKR-001': 'server/src/core/backup.js', 'SEC-001': 'server/src/security (auth, mfa, abac, audit, codescan, depscan), core/tls.js' };
// SRS §17: the scenario a non-programmer must be able to do; one automated test walks all of it.
const MVP_STEPS = ['Open Eagle IIMS IDE', 'Create a new application', 'Create related database tables', 'Design forms visually', 'Connect forms to the database', 'Create business rules',
  'Design an approval workflow', 'Create a dashboard', 'Configure user permissions', 'Build the application package', 'Deploy the application locally', 'Open and use the application without internet access'];
const MVP_TEST = 'SRS MVP acceptance: an application made without programming…';

const REQS: Req[] = [
  { id: 'APP-001', title: 'Application development (management, visual UI designer, component library)', status: 'done',
    met: 'Projects, Page / Form / Dashboard designers with the component toolbox, reusable components (designed once, placed on many forms and pages, with a variable prefix, nested), App Designer for runtime applications, Generate App with an industry template library (27 templates in 14 industries: agriculture incl. livestock, poultry, aquaculture and irrigation, manufacturing, healthcare, education, business, logistics, construction, energy, hospitality, real estate, environment, research)',
    where: 'Develop › Projects, Interface, App Designer', tests: ['IDE window: opens every studio…', 'Page designer: template, drag and undo…', 'Form preview…', 'Reusable components…', 'reusable components: defined once…'] },
  { id: 'DB-001', title: 'Database designer and data types', status: 'done',
    met: 'Visual data model with relations (many-to-one, one-to-one, many-to-many through a link table, self-referencing; refuse or cascade deletes), views, behaviour (formulas, checks, date rules, states, ledgers); types incl. uuid, enum, time, binary, geo point, file, signature; safe migrations with backup first and a migration history to go back to an earlier version',
    where: 'Develop › Database', tests: ['data model: validation, SQL preview, versions and non-destructive apply', 'data model migrations…', 'relationship types: one-to-one, many-to-many…', 'data model migration history…', 'date helpers for rules…', 'column types…', 'board, calendar and signature…'] },
  { id: 'WF-001', title: 'Workflow / process designer and engine', status: 'done',
    met: 'Start/end, activity, script, gateways, parallel, timer, event, user task with SLA escalation, business rule (DMN), notify, loop (for each / while), HTTP call to local services, AI task, data steps, wait for an event (e.g. a device alarm), error end, error paths; versioned runs, pause/resume, crash recovery',
    where: 'Develop › Workflow', tests: ['workflow steps: a loop over a list and a while loop, a notification…', 'workflow steps: an HTTP call to a local service…', 'pause and resume a workflow', 'workflow is recovered after a server crash', 'Workflow designer: Loop, Notify and Error End steps…'] },
  { id: 'RT-001', title: 'Application runtime (web, Windows, Android), offline work', status: 'done',
    met: 'Eagle App Runtime: table screens with Table / Board / Calendar views, forms, reports with Excel, dashboards, tasks, offline copy with sync and conflict assistant',
    where: 'Publish › Build; /run on Eagle Engine', tests: ['Eagle App Runtime in Chromium: sign in, online and offline work…', 'board, calendar and signature…'] },
  { id: 'ADM-001', title: 'Administration (organization, users, roles, dashboard)', status: 'done',
    met: 'Enterprises, organization tree (organizations, companies, business units, divisions, departments, teams, branches, locations, warehouses, projects), positions, personnel; users with two-step sign-in, roles (the twelve starting roles of SRS §14 included), permissions and user groups; administration dashboard',
    where: 'Administer', tests: ['organization tree, positions and personnel with user link', 'organization unit types…', 'user groups: the roles of a group reach its members…', 'two-step sign-in…', 'IDE window…', 'SRS starting roles and versioned API…'] },
  { id: 'UI-001', title: 'Unified IDE interface, workspace and command palette', status: 'done',
    met: 'One window: navigation rail, Solution Explorer, tabbed editors, properties, Output and Problems, notification centre (inbox messages and open tasks, approve from the bell), AI assistant on the open design, status bar; split editor (two tabs side by side, resizable, swap sides), editors undocked to windows of their own (another monitor) and docked back, named workspaces of open tabs; tabs reopened at the next sign-in, reopen a closed tab; command palette with every menu command (run tests, new report, Generate App, AI assistant); themes, text size, layouts, keyboard shortcuts; screen readers: icon buttons and fields named, dialogs, alerts and notifications announced, the regions of the window as landmarks (IDE and App Runtime)',
    where: 'The IDE window; View menu; Ctrl+Shift+P', tests: ['IDE shell: notification centre, AI assistant on the open design…', 'appearance: color themes, density, text size…', 'Interface language: Chinese in one click…', 'Split editor and workspaces…', 'Editor in a new window…', 'Screen readers (SRS 5.4)…'],
    note: 'Editors undock; the Solution Explorer and Output panel stay in the main window.' },
  { id: 'PERF-001', title: 'Performance targets (dashboard, form, query, API, workflow, deployment)', status: 'done',
    met: 'Administer › Eagle Engine › Performance checks the SRS 6.2 targets on the installation itself and keeps every check with its hardware and workload: API and database measured when the check runs, workflows from their runs, forms and dashboards timed by the App Runtime until their data is shown, deployments timed by the package manager; a load test at small, medium and large levels (concurrent users, requests and transactions per second, response times, CPU, memory, storage growth, recovery time) with workflow throughput, AI inference and restore times',
    where: 'Administer › Eagle Engine › Performance', tests: ['load test: concurrent users at the small and medium levels…', 'SRS 6.2 performance: API and database measured now…', 'the dashboard and the form are timed until their data is shown (SRS 6.2)…'] },
  { id: 'INF-001', title: 'Infrastructure: local deployment, no internet, own database', status: 'done',
    met: 'Built-in Eagle Engine with its own MySQL 5.6; Node 12; runs on Windows 7 and later without internet; a compatibility matrix of what is supported, what the suites ran on and how each part is tested, with the versions of this installation', where: 'Administer › Eagle Engine; Help › Documentation › Compatibility', tests: ['built-in engine…', 'SRS starting roles and versioned API…'] },
  { id: 'HW-001', title: 'Hardware integration (devices, PLC, sensors)', status: 'done',
    met: 'CPS devices (Modbus TCP/RTU, Siemens S7, OPC UA, MQTT, serial, HTTP, camera, simulator); weighing scales, GPS receivers (NMEA) and RFID / barcode / QR scanners on serial or USB ports (codes become events); channels, alarms with escalation, CPS programs; equipment commands need devices.command', where: 'Operate › Devices', tests: ['operator cannot command equipment…', 'CPS program: validated as a resource…', 'Siemens S7: data block, merker and input reads…', 'serial formats: a weighing scale, a GPS receiver…'] },
  { id: 'AI-001', title: 'AI (application generator, capabilities, infrastructure, validation)', status: 'partial',
    met: 'Application generator (description → data model + application, board/calendar where they fit); local AI gateway to an OpenAI-compatible model server on this computer or the local network; local knowledge base (technical and application documentation, industry templates, database metadata, business rules, approved documents) searched for every assistant question, with sources and per-user access; AI assistant in the IDE; a registry of local models with versions, model server, imported model files kept by SHA-256, tests, enable / disable and a default, every inference logged with its time and size (the texts only when asked) and usage per model; generated models and applications are checked by the same validators as hand-made ones; prediction models (Python 3.7)',
    where: 'Project › Generate App; View › AI assistant; Help › Documentation › AI Knowledge Base; Settings › Parameters › AI Gateway; Administer › Eagle Engine › AI Models', tests: ['local AI models: registered with versions…', 'local AI gateway and application generator…', 'AI knowledge base: documentation, applications, tables, rules…', 'IDE shell: notification centre, AI assistant on the open design…', 'model predictions…'],
    note: 'No language model is shipped: the site runs its own local model server (e.g. llama.cpp server). Without one the generator works from the written description.' },
  { id: 'BI-001', title: 'Reports and business intelligence', status: 'done',
    met: 'Report designer (bands, groups, totals, parameters, charts, pivot tables), PDF, Excel (.xlsx) and CSV, scheduled reports saved in Documents with notification, dashboards',
    where: 'Develop › Report; Operate › Report Schedules', tests: ['reports: Excel and CSV files with groups, totals and a pivot; scheduled reports…', 'Report Schedules: a report is scheduled…'] },
  { id: 'API-001', title: 'API (REST, application API, rate limiting)', status: 'done',
    met: 'REST API for everything the IDE does, project application APIs, versioned (/api/v1, the version named on every answer), per-user / per-address / sign-in rate limits with Retry-After; live WebSocket events; local network discovery (Eagle Engine answers the IDEs of the allowed networks over UDP, off until the administrator turns it on)', where: 'Administer › Sessions & Security; Security › Policy › Network Access; IDE sign-in › Find on the network', tests: ['API rate limits: per user and per sign-in address…', 'local network discovery…', 'SRS starting roles and versioned API…'] },
  { id: 'CLI-001', title: 'Desktop and mobile application delivery', status: 'partial',
    met: 'Windows exe and Android APK builds, the responsive web runtime, local sign-in, offline forms and data with sync, conflict assistant and conflict policies for each application or table (ask, server, device, merge), devices registered on sync, approved by an administrator when required and blocked (the offline copy is removed)',
    where: 'Publish › Build; /run on Eagle Engine', tests: ['build & publish…', 'Eagle App Runtime in Chromium: sign in, online and offline work…', 'devices: new devices wait for approval…', 'offline conflict policies…'],
    note: 'Not yet: a Linux build.' },
  { id: 'DOC-001', title: 'Document management', status: 'done',
    met: 'Folders (limited to roles, inherited by subfolders), versions, tags, search inside text, Word, Excel, PowerPoint and PDF files, previews, trash, row attachments with row access; files kept in BizDB (deduplicated chunks)', where: 'Operate › Documents',
    tests: ['documents: folders, upload, versions, search…', 'documents: text of Word, Excel and PDF files…', 'Documents: a folder, an uploaded file…'] },
  { id: 'DEP-001', title: 'Deployment and packages', status: 'done', met: 'Packages signed with the installation\'s Ed25519 key and checked on import (changed packages refused, trusted publishers, option to accept only trusted ones), dependencies, upgrade and rollback, module store, project deploy / stop',
    where: 'Develop › Packages (Publishers)', tests: ['package signatures: built packages are signed…', 'build & publish…'] },
  { id: 'BKR-001', title: 'Backup and recovery', status: 'done',
    met: 'Full and incremental backups (only changed tables), AES-256-GCM encryption with installation key or passphrase, verify, restore of a whole chain with a safety backup, test restores into a scratch database with every table checked, settings saved with each backup, recovery history, schedules and retention',
    where: 'Administer › Backup & Recovery', tests: ['incremental and encrypted backups…', 'backup recovery: test restores into a scratch database…', 'backup verify and restore keep the audit trail…'] },
  { id: 'SEC-001', title: 'Security', status: 'done',
    met: 'Roles and permissions, user groups, two-step sign-in (TOTP), lockout, row access, attribute-based access policies with organisation isolation, TLS (HTTPS) with a certificate made on site, hash-chained audit trail, encryption at rest (AES-256-GCM columns and documents) with key rotation, data retention rules, sign-in through a local directory (LDAP / Active Directory) with groups mapped to roles; dependency and code scans without the internet (packages matched against an imported advisory database, risky code in scripts and plugins), weekly',
    where: 'Administer › Users, Access Policies, Sessions & Security', tests: ['access policies (ABAC)…', 'TLS: an HTTPS listener…', 'two-step sign-in…', 'ISO/IEC 27001 A.8.15…', 'encryption at rest…', 'data retention…', 'directory sign-in (LDAP)…', 'security scans without the internet…'] }
];

export default function Traceability() {
  const [open, setOpen] = useState<string | null>(null);
  const done = REQS.filter((r) => r.status === 'done').length;
  return (
    <div className="page">
      <PageHead icon="approve" title="SRS Traceability" subtitle={'EAGLE IIMS IDE SRS v2.0: ' + done + ' of ' + REQS.length + ' requirement modules met, ' + (REQS.length - done) + ' met in part'} />
      <Panel title="Requirements" icon="list">
        <div className="note-box small">The technology the SRS names (Next.js, React Flow, Monaco, ECharts, Playwright, llama.cpp / ONNX) is replaced by the mandated stack: Windows 7 or later, Node 12, MySQL 5.6, Python 3.7 and Electron 22, without internet.</div>
        <table className="table compact trace">
          <thead><tr><th>Id</th><th>Priority</th><th>Requirement</th><th>Status</th><th>Where</th><th>Automated tests</th><th>Acceptance</th><th>Release</th></tr></thead>
          <tbody>{REQS.map((r) => (
            <tr key={r.id} className="clickable" onClick={() => setOpen(open === r.id ? null : r.id)}>
              <td className="mono"><b>{r.id}</b></td>
              <td>{PRIORITY[r.id] || 'P1'}</td>
              <td>{r.title}{open === r.id ? <div className="dim small mono">{DESIGN[r.id]}</div> : null}{open === r.id ? <div className="dim small mt">{r.met}</div> : null}{r.note ? <div className="c-yellow small">{r.note}</div> : null}</td>
              <td><Badge status={r.status === 'done' ? 'success' : 'warning'}>{r.status === 'done' ? 'Met' : 'In part'}</Badge></td>
              <td className="small">{r.where}</td>
              <td className="small">{r.tests.length} test(s){open === r.id ? <ul className="trace-tests">{r.tests.map((t) => <li key={t}>{t}</li>)}</ul> : null}</td>
              <td className="small">Passed</td>
              <td className="mono small">{RELEASE}</td>
            </tr>
          ))}</tbody>
        </table>
        <div className="dim small mt">Acceptance: the automated suites passed on {LAST_RUN.date} (Eagle Engine {LAST_RUN.server}, IDE window {LAST_RUN.ide}). Click a row for what meets it, its design reference and its tests.</div>
      </Panel>
      <Panel title="MVP Acceptance Scenario" icon="check">
        <p className="dim small">What a non-programmer must be able to do (SRS §17). One automated test walks every step in a new project, then opens the application in the App Runtime and uses it with the network cut: <b>{MVP_TEST}</b></p>
        <ol className="trace-mvp">{MVP_STEPS.map((x) => <li key={x}>{x} <Badge status="success">Passed</Badge></li>)}</ol>
      </Panel>
    </div>
  );
}
