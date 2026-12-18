// The Eagle IIMS IDE's access to Eagle Engine: every call goes through Electron's main process (window.eagleide.api).
// An editor tab moved to a window of its own.
export interface PopoutTab { id: string; kind: string; ref: string; title: string; icon: string }
// An Eagle Engine that answered on the local network.
export interface FoundServer { name: string; serverId: string; host: string; address: string; version: string; apiPort: number | null; consolePort: number | null; httpsPort: number | null }
export interface Bridge {
  discover(port?: number): Promise<FoundServer[]>;
  getSettings(): Promise<Settings>;
  setSettings(patch: Partial<Settings>): Promise<Settings>;
  identity(): Promise<any>;
  // { mfaRequired, mfaToken } when the user has two-step sign-in on: loginMfa with the code from the app comes next.
  login(username: string, password: string): Promise<{ user: User; expiresInMin: number; mfaRequired?: undefined } | { mfaRequired: true; mfaToken: string; user?: undefined }>;
  loginMfa(mfaToken: string, code: string): Promise<{ user: User; expiresInMin: number }>;
  // Sign-in on the computer Eagle Engine runs on, without a password; null when not offered.
  localLogin(): Promise<{ user: User; expiresInMin: number } | null>;
  // First-run setup on the computer Eagle Engine runs on: the first System Administrator, then signed in as that user.
  setup(o: { username: string; password: string; displayName?: string; email?: string }): Promise<{ user: User; expiresInMin: number }>;
  logout(): Promise<void>;
  authState(): Promise<{ loggedIn: boolean; user: User | null; ws: string; server: Settings['server'] }>;
  license(): Promise<ServerLicense>;
  api(method: string, path: string, body?: any, contentType?: string): Promise<{ status: number; body: any; text?: string; headers: Record<string, string | undefined> }>;
  saveFile(o: { defaultName?: string; content: string; base64?: boolean; filters?: { name: string; extensions: string[] }[] }): Promise<{ saved: boolean; path?: string }>;
  openFile(o?: { filters?: { name: string; extensions: string[] }[] }): Promise<{ opened: boolean; path?: string; name?: string; content?: string }>;
  savePdf(o: { html: string; fileName?: string; landscape?: boolean; pageSize?: string; margins?: { top?: number; bottom?: number; left?: number; right?: number }; pageHeader?: string; pageFooter?: string; pageNumbers?: boolean }): Promise<{ saved: boolean; path?: string }>;
  modbusRead(o: { host: string; port?: number; unitId?: number; address: string; count?: number; timeoutMs?: number }): Promise<{ area: string; offset: number; values: number[]; ms: number }>;
  download(o: { path: string; defaultName?: string; filters?: { name: string; extensions: string[] }[] }): Promise<{ saved: boolean; path?: string; bytes?: number }>;
  // Build › Applications (Windows exe, web) and Build › Server (shared/node/build/service.js).
  appBuildInfo(code: string): Promise<BuildInfo>;
  appChooseDir(): Promise<{ chosen: boolean; path?: string }>;
  appBuild(o: { code: string; title: string; version: string; server: string; color?: string; company?: string; locked: boolean; targets: string[]; icons: Record<string, string>; publish?: boolean }): Promise<{ runtime: string; out: string; results: BuildResult[]; test: boolean }>;
  appShowBuild(path: string): Promise<boolean>;
  onAppProgress(fn: (p: { code: string; text: string }) => void): () => void;
  serverBuildInfo(): Promise<{ dist: string | null; chosenProblem: string | null; runtime: boolean; outDir: string }>;
  serverChooseDist(): Promise<{ chosen: boolean; path?: string }>;
  serverBuild(o: { code: string; name: string; company?: string; serverId?: string; version?: string; color?: string; ports?: { console?: number; api?: number; ws?: number }; dbPort?: number; packageIds: number[]; icons?: Record<string, string> }): Promise<{ path: string; exe: string; packages: { file: string; name: string; version: string }[]; branded: boolean; runtime: boolean }>;
  openServerConsole(): Promise<void>;
  // Electron's clipboard (the window's own clipboard permission is refused).
  copyText(text: string): Promise<boolean>;
  readText(): Promise<string>;
  // Build › Android APK (shared/node/build/android-build.js).
  androidToolchain(): Promise<AndroidToolchain>;
  androidList(): Promise<AndroidProject[]>;
  androidImport(kind: 'folder' | 'zip', path?: string): Promise<AndroidProject | null>;
  androidBuild(id: string, variant: 'debug' | 'release'): Promise<AndroidBuild>;
  androidRemove(id: string): Promise<boolean>;
  androidShow(path: string): Promise<boolean>;
  androidSaveApk(path: string): Promise<string | null>;
  onAndroidLog(fn: (m: { id: string; lines: string[] }) => void): () => void;
  onAndroidProgress(fn: (m: { id: string; text: string }) => void): () => void;
  // Build › Node app (shared/node/build/node-build.js).
  nodeToolchain(): Promise<NodeToolchain>;
  nodeList(): Promise<NodeProject[]>;
  nodeImport(kind: 'folder' | 'zip', path?: string): Promise<NodeProject | null>;
  nodeRefresh(id: string): Promise<NodeProject>;
  nodeBuild(id: string, o: { outputs: NodeOutput[]; title?: string; version?: string; port?: number }): Promise<NodeBuild>;
  nodePrepare(): Promise<NodePrepared | null>;
  nodeImportPack(kind: 'folder' | 'zip'): Promise<{ added: number; total: number } | null>;
  nodeRemove(id: string): Promise<boolean>;
  nodeShow(path: string): Promise<boolean>;
  nodeOpen(path: string): Promise<boolean>;
  onNodeLog(fn: (m: { id: string; lines: string[] }) => void): () => void;
  onNodeProgress(fn: (m: { id: string; text: string }) => void): () => void;
  watchExecution(id: number, on: boolean): Promise<boolean>;
  pickSerial(portId: string): void;
  window(cmd: 'minimize' | 'maximize' | 'close' | 'devtools' | 'reload' | 'fullscreen'): void;
  popoutOpen(tab: PopoutTab): Promise<{ id: string; existing: boolean }>;
  popoutList(): Promise<string[]>;
  popoutFocus(id: string): Promise<boolean>;
  popoutDock(): Promise<boolean>;
  popoutOpenInMain(tab: PopoutTab): Promise<boolean>;
  popoutProbe(o?: { id: string; click: string }): Promise<any>;
  onPopoutDocked(fn: (m: { tab: PopoutTab; focus: boolean }) => void): () => void;
  onPopoutOpen(fn: (m: { tab: PopoutTab }) => void): () => void;
  onWsMessage(fn: (m: { topic: string; data: any; ts: number }) => void): () => void;
  onConnState(fn: (s: { ws?: string; session?: string }) => void): () => void;
  onSerialPorts(fn: (ports: SerialPortInfo[]) => void): () => void;
  onWindowState(fn: (s: { maximized: boolean }) => void): () => void;
}

export interface BuildInfo { mode: string; server: string; servers: string[]; outDir: string; editions: string[]; canPublish: boolean }
export interface Download { code: string; title: string; edition: string; version: string; file: string; bytes: number; sha256: string; publishedAt: string; publishedBy: string; unsupported?: boolean }
export interface BuildResult { edition: string; path: string; exe?: string; apk?: string; package?: string; bytes?: number; branded?: boolean; published?: Download & { zip?: string } }

export interface AndroidToolchain { ok: boolean; reason: string | null; dir: string | null; libraries: number; workspace: string; versions: Record<string, string> | null }
export interface AndroidReportItem { level: 'ok' | 'fix' | 'warn' | 'block'; text: string }
export interface AndroidApk { file: string; size: number; verified: boolean; verifyMessage: string | null; package: string | null; versionCode: string | null; versionName: string | null; minSdk: number | null; targetSdk: number | null; label: string | null; launchable: string | null; android6: boolean }
export interface AndroidBuild { variant: string; ok: boolean; at: string; seconds: number; apks?: AndroidApk[]; error?: string; versions: string[] }
export interface AndroidProject { id: string; name: string; source: string; dir: string; importedAt: string; appModule: string; report: AndroidReportItem[]; builds: AndroidBuild[];
  modules: { name: string; app: boolean; lib: boolean; minSdk: number | null; targetSdk: number | null; applicationId: string | null }[] }

export type NodeOutput = 'web' | 'desktop' | 'server';
export interface NodeToolchain { ok: boolean; reason: string | null; node: string; electron: string; builtIn: number; imported: number; workspace: string }
export interface NodeAnalysis { name: string; version: string; description: string; frameworks: string[]; scripts: string[]; build: string | null; start: string | null;
  entry: string | null; web: string | null; kind: 'next' | 'server' | 'static' | null; outputs: NodeOutput[]; nextExport: boolean; report: AndroidReportItem[] }
export interface NodeBuiltOutput { output: NodeOutput; path: string; exe?: string; files?: number; size?: number; kind?: string; branded?: boolean }
export interface NodeBuild { ok: boolean; at: string; seconds: number; outputs?: NodeBuiltOutput[]; error?: string;
  install?: { mode: 'lock' | 'resolved'; packages: number; chosen: string[]; scripts: string[]; native: string[] } }
export interface NodeProject { id: string; name: string; source: string; dir: string; importedAt: string; analysis: NodeAnalysis; report: AndroidReportItem[]; builds: NodeBuild[] }
export interface NodePrepared { pack: string; packages: number; added: number; present: number; skipped: string[]; failed: string[] }

export interface SerialPortInfo { portId: string; portName: string; displayName: string; vendorId?: string; productId?: string; serialNumber?: string }

export interface Settings {
  server: { host: string; apiPort: number };
  lastUser: string;
  map: { tileUrl: string; center: [number, number]; zoom: number };
  editor: { fontSize: number; tabSize: number };
  recent: { kind: string; ref: string; title: string }[];
  // Administration: the enterprise being administered; this workstation's network address and name.
  enterpriseId: number | null; lan?: string; host?: string;
}

// Eagle Engine's QR code license as checked by the IDE's main process; features = functions the license role opens.
export type ServerLicense = import('@shared/license').LicenseInfo & { usable: boolean; reason: string | null; clientMachineId: string | null; featureRoles: Record<string, string>; featureLabels: Record<string, string> };
export interface User { id: number; username: string; displayName: string; permissions: string[]; isSystemAdmin: boolean; roles?: any[] }

declare global { interface Window { eagleide: Bridge } }

export const bridge: Bridge = window.eagleide;

export class ApiError extends Error {
  status: number; details: any;
  constructor(status: number, message: string, details?: any) { super(message); this.status = status; this.details = details; }
}

export async function api<T = any>(method: string, path: string, body?: any, contentType?: string): Promise<T> {
  if (!bridge) throw new ApiError(0, 'The Eagle IIMS IDE must run as its desktop application');
  const r = await bridge.api(method, '/api' + path, body, contentType);
  if (r.status >= 400) {
    const msg = (r.body && r.body.error) || r.text || 'HTTP ' + r.status;
    throw new ApiError(r.status, msg, r.body && r.body.details);
  }
  return (r.body !== null && r.body !== undefined ? r.body : r.text) as T;
}

export const get = <T = any>(p: string) => api<T>('GET', p);
export const post = <T = any>(p: string, b?: any) => api<T>('POST', p, b === undefined ? {} : b);
export const put = <T = any>(p: string, b?: any) => api<T>('PUT', p, b);
export const del = <T = any>(p: string, b?: any) => api<T>('DELETE', p, b);

// Live Eagle Engine messages: one listener on the bridge, handed out by topic to every subscriber (the studios, the
// administration pages and the Server pages). Returns the unsubscribe function.
type TopicListener = (data: any) => void;
const topics = new Map<string, Set<TopicListener>>();
let listening = false;
export function onTopic(topic: string | string[], fn: TopicListener): () => void {
  if (!listening && bridge && bridge.onWsMessage) {
    listening = true;
    bridge.onWsMessage((m) => {
      const set = topics.get(m.topic);
      if (set) Array.from(set).forEach((f) => { try { f(m.data); } catch (e) { console.warn(e); } });
    });
  }
  const list = Array.isArray(topic) ? topic : [topic];
  list.forEach((t) => { if (!topics.has(t)) topics.set(t, new Set()); topics.get(t)!.add(fn); });
  return () => list.forEach((t) => { const set = topics.get(t); if (set) set.delete(fn); });
}

// Error text with the server's detail list (validation errors) appended.
export function errorText(e: any): string {
  if (!e) return 'Unknown error';
  const d = e.details;
  if (Array.isArray(d) && d.length) return e.message + ': ' + d.map((x: any) => (typeof x === 'string' ? x : JSON.stringify(x))).join('; ');
  return e.message || String(e);
}

// Query string of the set values: qs({ q: 'x', page: 2 }) = '?q=x&page=2'.
export function qs(o: Record<string, any>): string {
  const parts = Object.keys(o).filter((k) => o[k] !== undefined && o[k] !== null && o[k] !== '').map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(String(o[k])));
  return parts.length ? '?' + parts.join('&') : '';
}

// ---- Eagle Engine resource types ----
export type Domain = 'common' | 'erp' | 'mes' | 'cps';
export interface Project { id: number; code: string; name: string; description: string | null; domain: Domain; version: string; status: string; deployedAt: string | null; counts: { activities: number; scripts: number; workflows: number }; packageName: string | null; updatedAt: string; createdAt?: string; createdBy?: string | null; owner?: string | null; industry?: string | null; archivedAt?: string | null }
export interface ArgDef { name: string; type: string; required?: boolean; default?: any; description?: string }
export interface CatalogBase { id: number; code: string; name: string; description: string | null; domain: Domain; version: number; timeoutMs: number | null; projectId: number | null; projectCode: string | null; projectStatus: string | null; packageName: string | null; updatedAt: string }
export interface Activity extends CatalogBase { type: 'simple' | 'scripting' | 'process'; handler: string | null; scriptCode: string | null; workflowCode: string | null; inputArgs: ArgDef[]; outputArgs: ArgDef[]; config: any; requiredPermission: string | null; enabled: boolean; grants?: string[]; lockConfig?: boolean }
export interface Script extends CatalogBase { language: string; source?: string; lines: number }
export interface WfNode { id: string; type: string; name?: string; ref?: string; input?: Record<string, string>; output?: string; duration?: number; retries?: number; onError?: string; assign?: Record<string, string>; x?: number; y?: number;
  kind?: string; assignee?: string; title?: string; description?: string; priority?: string; dueMinutes?: number; escalateMinutes?: number; escalateTo?: string;
  recipients?: string[]; body?: string | Record<string, string>; mode?: string; items?: string; as?: string; condition?: string; max?: number; message?: string;
  method?: string; url?: string; acceptErrors?: boolean; prompt?: string; system?: string; op?: string; table?: string; values?: Record<string, string>; key?: string;
  filters?: { column: string; op?: string; value: string }[]; limit?: number; event?: string; timeoutSec?: number }
export interface WfFlow { id: string; from: string; to: string; condition?: string; isDefault?: boolean; isError?: boolean }
export interface WfDef { nodes: WfNode[]; flows: WfFlow[]; output?: string[] }
export interface Workflow extends CatalogBase { definition?: WfDef; nodeCount: number }
export interface Resource { id: number; kind: string; code: string; name: string; description: string; domain: Domain; projectId: number | null; projectCode: string | null; packageId: number | null; version: number; appliedVersion: number | null; content?: any; updatedAt: string; updatedBy: string | null }
export interface Execution { id: number; type: string; targetCode: string; targetName: string; domain: string; status: string; progress: number; input: any; output: any; error: string | null; username: string; queuedAt: string; startedAt: string | null; finishedAt: string | null; durationMs: number | null; attempt?: number; triggerType?: string; triggerId?: number | null; correlationId?: string | null; parentId?: number | null; timeoutMs?: number | null; targetVersion?: string; logs?: { ts: string; level: string; step: string | null; message: string }[]; state?: any }

export const TERMINAL = ['completed', 'failed', 'cancelled'];

// Starts an execution and waits for it to end (or until timeoutMs); onUpdate sees each poll.
export async function runAndWait(type: string, target: string | number, input: any, onUpdate?: (e: Execution) => void, timeoutMs?: number): Promise<Execution> {
  const ex = await post<Execution>('/executions', { type, target, input });
  const until = Date.now() + (timeoutMs || 300000);
  let last = ex;
  while (TERMINAL.indexOf(last.status) < 0 && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 250));
    last = await get<Execution>('/executions/' + ex.id);
    if (onUpdate) onUpdate(last);
  }
  return last;
}
