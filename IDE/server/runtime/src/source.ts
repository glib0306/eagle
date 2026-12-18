// Where an application's screens read and write: tables kept on the device are read and changed locally (and synced),
// every other table goes to Eagle Engine through the application's own API (/api/apps/<code>/...), which allows only
// what the application declares. Activities run on Eagle Engine; offline, the ones the application allows are queued.
import type { InterfaceSource } from '@shared/interface';
import { get, post, put, del, isOnline, ApiError } from './conn';
import { LocalDb, TableMeta, SyncReport } from './local';
import { toast } from './ui';

export interface Screen {
  id: string; title?: string; icon?: string; type: string;
  table?: string; columns?: string[]; filters?: any[]; orderBy?: string; desc?: boolean; create?: boolean; edit?: boolean; delete?: boolean; pageSize?: number;
  board?: { column: string; title?: string }; calendar?: { column: string; title?: string };
  form?: string; activity?: string; program?: string; model?: string;
  modelMeta?: { code: string; name: string; description?: string | null; algorithm: string; version: number; task: string | null; target: string | null; features: { name: string; label: string; type: string }[] };
  meta?: TableMeta; resource?: { code: string; name: string; version: number; content: any }; activityMeta?: { code: string; name: string; description?: string; inputArgs: any[]; outputArgs: any[] };
}
export interface AppDef {
  code: string; name: string; title: string; description: string; domain: string; version: number; project: string | null; color: string | null; logo: string | null;
  home: string | null; branding: { color?: string; logo?: string; company?: string }; menu: { label: string; icon?: string; screens: string[] }[]; screens: Screen[];
  rights: { read: string[]; create: string[]; edit: string[]; delete: string[] };
  offline: { enabled: boolean; tables?: { table: string; filters?: any[]; edit?: boolean }[]; activities?: string[] };
  user: { username: string; displayName: string; roles: string[] }; problems: string[];
  selfService?: { enabled: boolean; share: boolean };
}
// A view the user made (or one shared with the application's users).
export interface UserView { id: number; kind: 'report' | 'dashboard' | 'map'; name: string; content: any; shared: boolean; owner: string; mine: boolean; updatedAt?: string }
export interface ColInfo { name: string; type: string; label?: string; primary?: boolean }
export interface AppSummary { code: string; name: string; title: string; description: string; domain: string; version: number; project: string | null; color: string | null; logo: string | null; offline: boolean }
export interface RowsOpts { filters?: any[]; q?: string; orderBy?: string; desc?: boolean; limit?: number; offset?: number }

// Statuses after which there is nothing more to wait for here (waiting: a person must act, see Tasks).
const DONE = ['completed', 'failed', 'cancelled', 'waiting', 'paused'];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class AppSource {
  def: AppDef;
  local: LocalDb | null;
  constructor(def: AppDef, local: LocalDb | null) { this.def = def; this.local = local; }

  private base() { return '/apps/' + encodeURIComponent(this.def.code); }
  isLocal(table: string) { return !!this.local && this.local.has(table); }
  can(right: 'create' | 'edit' | 'delete', table: string) {
    if (this.isLocal(table)) return !!(this.local!.table(table) as any)[right];
    return this.def.rights[right].indexOf(table) >= 0;
  }

  // Column information: from the device copy, or from the definition's table screens.
  meta(table: string): TableMeta | null {
    if (this.isLocal(table)) return this.local!.table(table);
    const s = this.def.screens.find((x) => x.type === 'table' && x.table === table && x.meta);
    return s && s.meta ? s.meta : null;
  }

  async rows(table: string, o: RowsOpts): Promise<{ items: any[]; total: number; local?: boolean }> {
    if (this.isLocal(table)) return this.local!.rows(table, o);
    const p: string[] = [];
    if (o.filters && o.filters.length) p.push('filters=' + encodeURIComponent(JSON.stringify(o.filters)));
    if (o.q) p.push('q=' + encodeURIComponent(o.q));
    if (o.orderBy) p.push('orderBy=' + encodeURIComponent(o.orderBy) + (o.desc ? '&desc=1' : ''));
    p.push('limit=' + (o.limit || 50)); if (o.offset) p.push('offset=' + o.offset);
    return get(this.base() + '/data/' + encodeURIComponent(table) + '?' + p.join('&'));
  }
  async query(spec: any): Promise<{ items: any[] }> {
    if (spec && this.isLocal(spec.table)) return this.local!.query(spec);
    return post(this.base() + '/query', spec);
  }

  // The report as an Excel workbook or CSV file, made by Eagle Engine (groups, totals, pivot sheet).
  exportReport(body: { content: any; title: string; params: Record<string, string>; format: 'xlsx' | 'csv' }) {
    return post<{ name: string; mime: string; base64: string; rows: number; more: boolean }>(this.base() + '/reports/export', body);
  }
  async insert(table: string, values: any) {
    if (this.isLocal(table)) { const r = this.local!.insert(table, values); this.kick(); return r; }
    return post(this.base() + '/data/' + encodeURIComponent(table), { values });
  }
  async update(table: string, key: any, values: any) {
    if (this.isLocal(table)) { const r = this.local!.update(table, key, values); this.kick(); return r; }
    return put(this.base() + '/data/' + encodeURIComponent(table), { key, values });
  }
  async remove(table: string, key: any) {
    if (this.isLocal(table)) { const r = this.local!.remove(table, key); this.kick(); return r; }
    return del(this.base() + '/data/' + encodeURIComponent(table), { key });
  }

  // ---- views users make themselves (online) ----
  async views(): Promise<UserView[]> { return (await get<{ items: UserView[] }>(this.base() + '/views')).items; }
  async saveView(v: { id?: number; kind: string; name: string; content: any; shared: boolean }): Promise<UserView> {
    return v.id ? put(this.base() + '/views/' + v.id, { name: v.name, content: v.content, shared: v.shared }) : post(this.base() + '/views', v);
  }
  async deleteView(id: number) { return del(this.base() + '/views/' + id); }
  // Columns of a table the user may read here: from the device copy or a screen, else asked from Eagle Engine.
  private colCache: Record<string, Promise<ColInfo[]>> = {};
  columns(table: string): Promise<ColInfo[]> {
    const m = this.meta(table);
    if (m) return Promise.resolve(m.columns.map((c) => ({ name: c.name, type: c.type, label: c.label, primary: c.primary })));
    if (!this.colCache[table]) this.colCache[table] = get<{ columns: ColInfo[] }>(this.base() + '/data/' + encodeURIComponent(table) + '/columns').then((r) => r.columns).catch((e) => { delete this.colCache[table]; throw e; });
    return this.colCache[table];
  }
  // Tables the user may read in this application (their own views use these).
  readable(): string[] { return Array.from(new Set(this.def.rights.read.concat(this.local ? Object.keys((this.local as any).meta.tables || {}) : []))).sort(); }

  // State changes go to Eagle Engine (it checks the permission and guard and logs them): they need a connection.
  // A document and its lines saved together on Eagle Engine (online only: the lines and their totals are one change).
  async saveDocument(table: string, key: any, values: any, lines: Record<string, { insert?: any[]; update?: { key: any; values: any }[]; delete?: any[] }>) {
    if (this.isLocal(table)) throw new ApiError(409, 'A document with lines is saved on Eagle Engine: connect to save it');
    return post<{ key: any }>(this.base() + '/doc/' + encodeURIComponent(table), { key, values, lines });
  }
  // Amend a cancelled document: Eagle Engine copies it with its lines into a new draft (online only).
  async amend(table: string, key: any): Promise<{ key: any; from: any }> {
    if (!isOnline()) throw new Error('Amending needs a connection to Eagle Engine');
    return post<{ key: any; from: any }>(this.base() + '/data/' + encodeURIComponent(table) + '/amend', { key });
  }
  async transition(table: string, key: any, name: string, note?: string) {
    if (!isOnline()) throw new Error('Changing the state needs a connection to Eagle Engine');
    const r = await post(this.base() + '/data/' + encodeURIComponent(table) + '/transition', { key, transition: name, note });
    if (this.isLocal(table) && r && r.row) { this.local!.serverRow(table, r.row); this.kick(); }
    return r;
  }
  async history(table: string, key: any): Promise<{ items: { transition: string; from: string | null; to: string; user: string | null; note: string | null; at: string }[] }> {
    return get(this.base() + '/data/' + encodeURIComponent(table) + '/history?key=' + encodeURIComponent(typeof key === 'object' ? JSON.stringify(key) : String(key)));
  }
  // Sends what the device has queued, if the server can be reached.
  kick() { if (this.local && isOnline()) this.local.sync(this.def.code).then(announce).catch(() => undefined); }

  canQueue(code: string) { return !!this.local && !!this.def.offline.enabled && (this.def.offline.activities || []).indexOf(code) >= 0; }

  // Offline answer of a read-only query activity from the rows kept on this device (null: it must go to the server).
  answerLocally(code: string, input: any): any | null {
    const meta = this.local ? this.local.meta.activities.find((a) => a.code === code) : null;
    if (!meta || !meta.local || meta.local.handler !== 'data.query') return null;
    const cfg = meta.local.config || {};
    const spec = meta.local.locked ? Object.assign({}, input || {}, cfg) : Object.assign({}, cfg, input || {});
    if (!spec.table || !this.isLocal(spec.table)) return null;
    const r = this.local!.query(spec);
    const synced = this.local!.meta.lastSync;
    return { status: 'completed', local: true, output: { table: spec.table, items: r.items, count: r.items.length },
      note: 'Answered on this device from the data synced ' + (synced ? new Date(synced).toLocaleString() : 'last') + '; changes not yet synced by others are not included.' };
  }

  // Runs a Business Activity on Eagle Engine and waits for its result (offline: queued when the application allows it).
  async run(code: string, input: any, onUpdate?: (e: any) => void): Promise<any> {
    const queue = () => { const id = this.local!.queueRun(code, input); return { status: 'queued-offline', id }; };
    const offline = () => this.answerLocally(code, input) || queue();
    if (!isOnline() && this.canQueue(code)) return offline();
    let ex: any;
    try { ex = await post('/executions', { type: 'activity', target: code, input: input || {} }); } catch (e) {
      if (e instanceof ApiError && e.offline && this.canQueue(code)) return offline();
      throw e;
    }
    if (onUpdate) onUpdate(ex);
    const until = Date.now() + 300000;
    let wait = 250;
    while (DONE.indexOf(ex.status) < 0 && Date.now() < until) {
      await sleep(wait); wait = Math.min(2000, wait * 1.5);
      try { ex = await get('/executions/' + ex.id); } catch (e) {
        if (e instanceof ApiError && e.status === 403) return Object.assign({}, ex, { status: ex.status, note: 'Started; your roles do not show execution results' });
        if (!(e instanceof ApiError && e.offline)) throw e;
      }
      if (onUpdate) onUpdate(ex);
    }
    return ex;
  }

  interfaceSource(): InterfaceSource {
    return { query: (spec) => this.query(spec), rows: (t, o) => this.rows(t, o), run: (c, i) => this.run(c, i) };
  }
}

// A readable label for rows of a lookup table (name, title, code ... or the first text column).
export function labelColumn(meta: TableMeta | null): string | null {
  if (!meta) return null;
  const names = meta.columns.map((c) => c.name);
  for (const n of ['name', 'title', 'label', 'description', 'code']) if (names.indexOf(n) >= 0) return n;
  const t = meta.columns.find((c) => ['varchar', 'char', 'text'].indexOf(c.type) >= 0 && !c.primary);
  return t ? t.name : null;
}

// What a synchronization did, told to the user whichever way it started (the app, a save, the Sync screen): the
// same message is not shown twice at once.
export function announce(rep: SyncReport) {
  if (rep.conflicts) toast(rep.conflicts + ' change(s) conflict with the server: see Sync', 'error');
  else if (rep.rejected) toast(rep.rejected + ' change(s) refused by the server: see Sync', 'error');
  else if (rep.applied || rep.runs) toast('Sent ' + (rep.applied + rep.runs) + ' change(s) to the server', 'ok');
}
