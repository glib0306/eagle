// Kinds of things the IDE edits, with their studio, icon and the content a new one starts with.
import { useEffect } from 'react';

export interface KindInfo { label: string; plural: string; icon: string; studio: string; color: string }

export const RES_KINDS: Record<string, KindInfo> = {
  form: { label: 'Form', plural: 'Forms', icon: 'form', studio: 'interface', color: 'blue' },
  page: { label: 'UI Page', plural: 'UI Pages', icon: 'grid', studio: 'interface', color: 'blue' },
  dashboard: { label: 'Dashboard', plural: 'Dashboards', icon: 'chart', studio: 'interface', color: 'cyan' },
  component: { label: 'Component', plural: 'Components', icon: 'layers', studio: 'interface', color: 'blue' },
  report: { label: 'Report', plural: 'Reports', icon: 'report', studio: 'report', color: 'orange' },
  datamodel: { label: 'Data Model', plural: 'Data Models', icon: 'db', studio: 'database', color: 'green' },
  api: { label: 'API Definition', plural: 'APIs', icon: 'api', studio: 'api', color: 'purple' },
  map: { label: 'Map', plural: 'Maps', icon: 'map', studio: 'geo', color: 'green' },
  scene: { label: '3D Scene', plural: '3D Scenes', icon: 'cube', studio: 'scene', color: 'cyan' },
  spreadsheet: { label: 'Spreadsheet', plural: 'Spreadsheets', icon: 'sheet', studio: 'spreadsheet', color: 'green' },
  ioconfig: { label: 'I/O Configuration', plural: 'I/O Configurations', icon: 'chip', studio: 'hardware', color: 'orange' },
  cpsconfig: { label: 'CPS Program', plural: 'CPS Programs', icon: 'cpu', studio: 'hardware', color: 'red' },
  testsuite: { label: 'Test Suite', plural: 'Test Suites', icon: 'test', studio: 'simulation', color: 'yellow' },
  app: { label: 'Application', plural: 'Applications', icon: 'phone', studio: 'apps', color: 'cyan' },
  decision: { label: 'Decision Table', plural: 'Decision Tables', icon: 'table', studio: 'workflow', color: 'yellow' },
  plugin: { label: 'Plugin', plural: 'Plugins', icon: 'plug', studio: 'script', color: 'green' }
};

export const CATALOG_KINDS: Record<string, KindInfo> = {
  activity: { label: 'Business Activity', plural: 'Business Activities', icon: 'zap', studio: 'activity', color: 'purple' },
  script: { label: 'Business Script', plural: 'Business Scripts', icon: 'code', studio: 'script', color: 'green' },
  workflow: { label: 'Workflow', plural: 'Workflows', icon: 'workflow', studio: 'workflow', color: 'orange' }
};

export function kindInfo(kind: string): KindInfo {
  return RES_KINDS[kind] || CATALOG_KINDS[kind] || { label: kind, plural: kind, icon: 'file', studio: kind, color: 'blue' };
}

export const STUDIOS: { id: string; area: string; label: string; icon: string; color: string; desc: string; kinds?: string[] }[] = [
  { id: 'project', area: 'Visual Application', label: 'Business Project', icon: 'folder', color: 'blue', desc: 'Manage and deploy business projects' },
  { id: 'apps', area: 'Visual Application', label: 'Applications', icon: 'desktop', color: 'cyan', desc: 'ERP, MES and CPS applications for web and Windows, with offline work', kinds: ['app'] },
  { id: 'interface', area: 'Visual Application', label: 'Business Interface', icon: 'form', color: 'blue', desc: 'Forms, UI pages, dashboards and reusable components', kinds: ['form', 'page', 'dashboard', 'component'] },
  { id: 'activity', area: 'Workflow & Logic', label: 'Business Activity', icon: 'zap', color: 'purple', desc: 'Design and test business activities', kinds: ['activity'] },
  { id: 'workflow', area: 'Workflow & Logic', label: 'Workflow', icon: 'workflow', color: 'orange', desc: 'Visual workflow and process design, decision tables (BPMN / DMN)', kinds: ['workflow', 'decision'] },
  { id: 'script', area: 'Workflow & Logic', label: 'Business Script', icon: 'code', color: 'green', desc: 'Write, debug and version scripts; plugins that add handlers', kinds: ['script', 'plugin'] },
  { id: 'api', area: 'Workflow & Logic', label: 'API Designer', icon: 'api', color: 'purple', desc: 'Publish activities as REST endpoints', kinds: ['api'] },
  { id: 'database', area: 'Data & Reports', label: 'Database', icon: 'db', color: 'green', desc: 'Data models and business data in BizDB', kinds: ['datamodel'] },
  { id: 'spreadsheet', area: 'Data & Reports', label: 'Spreadsheet', icon: 'sheet', color: 'green', desc: 'Formula sheets bound to business data', kinds: ['spreadsheet'] },
  { id: 'report', area: 'Data & Reports', label: 'Report', icon: 'report', color: 'orange', desc: 'Reports with charts, PDF and CSV output', kinds: ['report'] },
  { id: 'hardware', area: 'CPS & Hardware', label: 'Hardware Integration', icon: 'chip', color: 'orange', desc: 'Devices, I/O, alarms, control loops, serial, camera', kinds: ['ioconfig', 'cpsconfig'] },
  { id: 'models', area: 'AI & Analytics', label: 'Models', icon: 'flask', color: 'purple', desc: 'Prediction models trained on business data by local Python: versions, evaluation, deployment, plugins' },
  { id: 'scene', area: 'Digital Twin & Geospatial', label: '3D Scene', icon: 'cube', color: 'cyan', desc: '3D plants, lines and yards coloured live from business data', kinds: ['scene'] },
  { id: 'geo', area: 'Digital Twin & Geospatial', label: 'Geospatial', icon: 'map', color: 'green', desc: 'Maps of sites, routes and zones, with data layers', kinds: ['map'] },
  { id: 'simulation', area: 'Digital Twin & Geospatial', label: 'Simulation', icon: 'test', color: 'yellow', desc: 'Test suites and load simulation', kinds: ['testsuite'] },
  { id: 'debug', area: 'Quality & Deployment', label: 'Debugging', icon: 'bug', color: 'red', desc: 'Trace executions step by step' },
  { id: 'packages', area: 'Quality & Deployment', label: 'Package Manager', icon: 'package', color: 'purple', desc: 'Build, install and version packages' }
];

export function defaultContent(kind: string, name: string): any {
  switch (kind) {
    case 'form': return { title: name, width: 720, height: 480, controls: [], submit: { activity: '', resultTo: '' } };
    case 'page': return { title: name, width: 1000, height: 640, controls: [] };
    case 'dashboard': return { title: name, width: 1100, height: 640, refreshSec: 30, controls: [] };
    case 'component': return { title: name, width: 400, height: 200, controls: [] };
    case 'report': return { title: name, subtitle: '', source: { table: '', fields: [], filters: [], groupBy: [], aggregates: [], orderBy: '', desc: false, limit: 1000 }, columns: [], chart: { type: 'none', x: '', y: '' }, totals: [], landscape: false, footer: 'Generated by Eagle IIMS' };
    case 'datamodel': return { tables: [], relations: [] };
    case 'api': return { basePath: '', endpoints: [] };
    case 'map': return { center: [31.23, 121.47], zoom: 5, layers: [{ id: 'l1', name: 'Sites', visible: true, features: [] }] };
    case 'scene': return { title: name, grid: { size: 60, step: 2 }, objects: [{ id: 'floor1', type: 'floor', name: 'Floor', x: 0, y: 0, z: 0, w: 30, d: 20 }] };
    case 'spreadsheet': return { cells: {}, cols: 12, rows: 40, widths: {} };
    case 'ioconfig': return { device: '', points: [] };
    case 'cpsconfig': return { history: [], alarms: [], controls: [] };
    case 'app': return { title: name, domain: 'common', branding: { color: '#1f6fb2' }, screens: [{ id: 'tasks', type: 'tasks', title: 'My tasks', icon: 'userTask' }, { id: 'messages', type: 'messages', title: 'Messages', icon: 'message' }], home: 'tasks', offline: { enabled: false, tables: [] } };
    case 'plugin': return { prefix: 'my', description: name, handlers: [{ name: 'my.hello', description: 'Says hello', domain: 'common', inputs: [{ name: 'name', type: 'string' }], source: "eagle.log('Hello from ' + eagle.user.username);\nreturn { text: 'Hello ' + (input.name || 'world') };\n" }] };
    case 'decision': return { hitPolicy: 'FIRST', inputs: [{ label: 'Amount', expression: 'amount', type: 'number' }], outputs: [{ name: 'result', type: 'string' }], rules: [{ inputEntries: ['>= 1000'], outputEntries: ['"high"'] }, { inputEntries: ['-'], outputEntries: ['"normal"'] }] };
    case 'testsuite': return { cases: [], load: { target: '', type: 'activity', input: {}, count: 20, concurrency: 4 } };
    default: return {};
  }
}

// Toolbar commands (Save, Run, Validate, Debug, ...) registered by the active editor tab.
export type Commands = Partial<Record<'save' | 'run' | 'validate' | 'debug' | 'format' | 'deploy' | 'test' | 'undo' | 'redo' | 'preview', () => void>>;
const registry = new Map<string, Commands>();
export function useCommands(tabIdValue: string, cmds: Commands) {
  registry.set(tabIdValue, cmds);
  useEffect(() => () => { registry.delete(tabIdValue); }, [tabIdValue]);
}
export function setCommands(tabIdValue: string, cmds: Commands) { registry.set(tabIdValue, cmds); }
export function commandsFor(tabIdValue: string): Commands { return registry.get(tabIdValue) || {}; }

// Title-bar subtitle of each designer, as in the designer mockups.
export const DESIGNER_TITLES: Record<string, string> = {
  dashboard: 'Start – develop, administer and build ERP · MES · CPS applications', project: 'Business Project – Integrated Project Management',
  activity: 'Business Activity Designer – Low-Code Business Logic', script: 'Business Script Designer – JavaScript',
  workflow: 'Workflow Diagram Designer – Business Process & Automation', form: 'Form Designer', page: 'UI Builder', dashboard_res: 'Dashboard Builder',
  report: 'Report Designer', plugin: 'Plugin Designer – Handlers for Business Activities', decision: 'Decision Table Designer – Business Rules (DMN)', datamodel: 'Data Modeler', api: 'API Designer', map: 'Map Designer (Leaflet)', scene: '3D Scene Designer – Live Plant & Yard Views', spreadsheet: 'Spreadsheet Designer',
  ioconfig: 'Hardware I/O – Hardware & Geospatial Integration Studio', cpsconfig: 'CPS Program – History, Alarms & Control Loops', app: 'Application Designer – Web & Windows', apps: 'Applications – Web & Windows', testsuite: 'Simulation & Test Designer', packages: 'Business Package Designer',
  debug: 'Debugging – Execution Trace', data: 'Business Data – BizDB'
};
