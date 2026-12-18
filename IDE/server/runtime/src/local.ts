// Offline engine: the application's offline tables in an SQLite database on the device (sql.js), kept in IndexedDB.
// Changes made on the device are applied locally at once and queued in an outbox; sync sends them to Eagle Engine
// (parents before the children that point to them), then takes a fresh snapshot and re-applies what is still queued.
// Business Activities started offline are queued too and sent with an idempotency key when the server is reachable.
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url';
import { kvGet, kvSet, kvDel } from './store';
import { get, post, deviceId, platform, newId, RUNTIME_VERSION, ApiError } from './conn';

import type { PrintLayout } from '@shared/docprint';
export interface Col { name: string; type: string; nullable?: boolean; primary?: boolean; autoIncrement?: boolean; label?: string; columnType?: string; default?: any; semantic?: string }
export interface FK { column: string; table: string; refColumn: string }
// What the data model makes the server enforce on a table (resources/rules.js publicView): computed and ledger-kept
// columns are read-only, a ledger's rows are never changed, the state column changes only through transitions.
export interface Transition { name: string; label?: string; from: string[]; to: string; allowed: boolean }
export interface Behaviour { formulas: string[]; protected: string[]; ledger: boolean; totals?: string[]; print?: PrintLayout | null; states?: { column: string; initial: string; states: { name: string; label?: string; locked?: boolean }[]; transitions: Transition[]; amend?: { from: string[]; column: string | null; label?: string; allowed: boolean } } }
export interface LinesMeta { table: string; column: string; label: string; meta: TableMeta }
export interface TableMeta { columns: Col[]; primaryKey: string[]; foreignKeys: FK[]; complete?: boolean; lookup?: boolean; create?: boolean; edit?: boolean; delete?: boolean; behaviour?: Behaviour | null; lines?: LinesMeta[] }
export interface ActMeta { code: string; name: string; description?: string; inputArgs: any[]; outputArgs: any[]; local?: { handler: 'data.query'; config: any; locked: boolean } }
export interface Snapshot { app: string; version: number; serverTime: string; tables: Record<string, TableMeta & { rows: any[] }>; activities: ActMeta[] }
export interface OutItem { seq: number; id: string; kind: 'data' | 'run'; table: string; op: string; key: any; base: any; values: any; status: 'pending' | 'conflict' | 'rejected' | 'done'; info: string | null; result: any; created: string }
interface Meta { tables: Record<string, TableMeta>; activities: ActMeta[]; appVersion: number | null; lastSync: string | null; serverTime: string | null; nextTemp: number }
export interface SyncReport { applied: number; conflicts: number; rejected: number; runs: number; tables: number; resolved?: number }

const NUMERIC = ['int', 'tinyint', 'smallint', 'mediumint', 'bigint', 'decimal', 'float', 'double', 'numeric', 'year', 'bit'];
const TEXTUAL = ['varchar', 'char', 'text', 'tinytext', 'mediumtext', 'longtext', 'enum', 'set'];
const OPS: Record<string, string> = { eq: '=', ne: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=', like: 'LIKE', in: 'IN', nin: 'NOT IN', between: 'BETWEEN', null: 'IS NULL', notnull: 'IS NOT NULL' };
const AGGS = ['count', 'sum', 'avg', 'min', 'max'];
const NAME_RE = /^[a-z][a-z0-9_]{0,59}$/;

const q = (n: string) => '"' + String(n).replace(/"/g, '""') + '"';
const tn = (table: string) => { if (!NAME_RE.test(table)) throw new Error('Invalid table name ' + table); return q('t_' + table); };
const enc = (v: any) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v !== null && typeof v === 'object' ? JSON.stringify(v) : v);
const js = (v: any) => (v === undefined ? null : JSON.stringify(v));
const pj = (s: any) => { try { return s === null || s === undefined ? null : JSON.parse(s); } catch (e) { return null; } };

let SQL: any = null;
async function sqljs(): Promise<any> {
  if (SQL) return SQL;
  try {
    const init = (await import('sql.js')).default as any;
    SQL = await init({ locateFile: () => wasmUrl });
  } catch (e) {
    // Engines that cannot run WebAssembly: the pure JavaScript build of SQLite.
    const initAsm = (await import('sql.js/dist/sql-asm.js' as any)).default as any;
    SQL = await initAsm();
  }
  return SQL;
}

export class LocalDb {
  meta: Meta;
  private db: any;
  private key: string;
  private saveTimer: any = null;
  private syncing: Promise<SyncReport> | null = null;
  private listeners = new Set<() => void>();

  private constructor(db: any, key: string, meta: Meta) { this.db = db; this.key = key; this.meta = meta; }

  // One database per server, application and user.
  static async open(server: string, app: string, username: string): Promise<LocalDb> {
    const S = await sqljs();
    const key = 'db|' + server + '|' + app + '|' + username;
    const bytes = await kvGet<Uint8Array>(key);
    let db: any;
    try { db = bytes ? new S.Database(bytes) : new S.Database(); } catch (e) { db = new S.Database(); }
    db.run('CREATE TABLE IF NOT EXISTS _meta (k TEXT PRIMARY KEY, v TEXT)');
    db.run('CREATE TABLE IF NOT EXISTS _outbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE, kind TEXT, tbl TEXT, op TEXT, k TEXT, base TEXT, vals TEXT, status TEXT, info TEXT, result TEXT, created TEXT)');
    const l = new LocalDb(db, key, { tables: {}, activities: [], appVersion: null, lastSync: null, serverTime: null, nextTemp: -1 });
    const m = l.all("SELECT v FROM _meta WHERE k = 'meta'")[0];
    if (m) l.meta = Object.assign(l.meta, pj(m.v) || {});
    return l;
  }

  static async forget(server: string, app: string, username: string) { await kvDel('db|' + server + '|' + app + '|' + username); }

  onChange(fn: () => void): () => void { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  private changed() { this.listeners.forEach((fn) => { try { fn(); } catch (e) { /* ignore */ } }); }

  private all(sql: string, params?: any[]): any[] {
    const st = this.db.prepare(sql);
    try {
      if (params && params.length) st.bind(params.map(enc));
      const out: any[] = [];
      while (st.step()) out.push(st.getAsObject());
      return out;
    } finally { st.free(); }
  }
  private run(sql: string, params?: any[]) { this.db.run(sql, params ? params.map(enc) : undefined); }
  private saveMeta() { this.run("INSERT OR REPLACE INTO _meta (k, v) VALUES ('meta', ?)", [JSON.stringify(this.meta)]); }

  // Written to the device shortly after each change (and at once with flush()).
  private persist() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.flush().catch(() => undefined); }, 250);
    this.changed();
  }
  async flush() { if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; } await kvSet(this.key, this.db.export()); }

  has(table: string) { return !!this.meta.tables[table]; }
  table(table: string): TableMeta {
    const m = this.meta.tables[table];
    if (!m) throw new Error('Table ' + table + ' is not kept on this device');
    return m;
  }
  get ready() { return !!this.meta.lastSync; }

  // ---- reading ----
  private colOf(m: TableMeta, name: string): Col {
    const c = m.columns.find((x) => x.name === name);
    if (!c) throw new Error('Unknown column ' + name);
    return c;
  }
  private where(m: TableMeta, filters: any[] | undefined, params: any[]): string {
    const cond = (f: any, depth: number): string => {
      if (f && (Array.isArray(f.or) || Array.isArray(f.and))) {
        if (depth > 4) throw new Error('Filter groups can be nested at most 4 levels');
        const list = f.or || f.and;
        if (!list.length) throw new Error('A filter group needs at least one filter');
        return '(' + list.map((x: any) => cond(x, depth + 1)).join(f.or ? ' OR ' : ' AND ') + ')';
      }
      this.colOf(m, f && f.column);
      const op = OPS[(f && f.op) || 'eq'];
      if (!op) throw new Error('Unknown operator ' + f.op);
      if (op === 'IS NULL' || op === 'IS NOT NULL') return q(f.column) + ' ' + op;
      if (op === 'IN' || op === 'NOT IN') {
        const vals = Array.isArray(f.value) ? f.value : String(f.value).split(',');
        params.push(...vals);
        return q(f.column) + ' ' + op + ' (' + vals.map(() => '?').join(', ') + ')';
      }
      if (op === 'BETWEEN') { params.push(f.value[0], f.value[1]); return q(f.column) + ' BETWEEN ? AND ?'; }
      params.push(f.value);
      return q(f.column) + ' ' + op + ' ?';
    };
    const parts = (filters || []).map((f) => cond(f, 1));
    return parts.length ? ' WHERE ' + parts.join(' AND ') : '';
  }

  rows(table: string, o: { filters?: any[]; q?: string; orderBy?: string; desc?: boolean; limit?: number; offset?: number }) {
    const m = this.table(table);
    const filters = (o.filters || []).slice();
    if (o.q) {
      const text = m.columns.filter((c) => TEXTUAL.indexOf(c.type) >= 0).map((c) => c.name).slice(0, 10);
      if (text.length) filters.push({ or: text.map((c) => ({ column: c, op: 'like', value: '%' + String(o.q).slice(0, 100) + '%' })) });
    }
    const params: any[] = [];
    const w = this.where(m, filters, params);
    const order = o.orderBy ? ' ORDER BY ' + q(this.colOf(m, o.orderBy).name) + (o.desc ? ' DESC' : ' ASC') : m.primaryKey.length ? ' ORDER BY ' + m.primaryKey.map(q).join(', ') + ' DESC' : '';
    const limit = Math.max(1, Math.min(Number(o.limit) || 100, 5000));
    const offset = Math.max(0, Number(o.offset) || 0);
    const items = this.all('SELECT * FROM ' + tn(table) + w + order + ' LIMIT ' + limit + ' OFFSET ' + offset, params);
    const total = Number(this.all('SELECT COUNT(*) AS n FROM ' + tn(table) + w, params)[0].n);
    return { items, total, limit, offset, local: true };
  }

  // Aggregates, as Eagle Engine's /data/query.
  query(spec: any) {
    const m = this.table(spec.table);
    const groupBy: string[] = Array.isArray(spec.groupBy) ? spec.groupBy : [];
    const aggregates: any[] = Array.isArray(spec.aggregates) ? spec.aggregates : [];
    const fields: string[] = Array.isArray(spec.fields) && spec.fields.length ? spec.fields : (groupBy.length || aggregates.length ? groupBy : m.columns.map((c) => c.name));
    const sel = fields.map((f) => q(this.colOf(m, f).name));
    aggregates.forEach((a) => {
      if (AGGS.indexOf(a.fn) < 0) throw new Error('Aggregate must be one of ' + AGGS.join(', '));
      if (a.column !== '*') this.colOf(m, a.column);
      const as = a.as || (a.fn + '_' + (a.column === '*' ? 'all' : a.column));
      sel.push(a.fn.toUpperCase() + '(' + (a.column === '*' ? '*' : q(a.column)) + ') AS ' + q(as));
    });
    const params: any[] = [];
    const w = this.where(m, spec.filters, params);
    const gb = groupBy.length ? ' GROUP BY ' + groupBy.map((g) => q(this.colOf(m, g).name)).join(', ') : '';
    const names = new Set(fields.concat(aggregates.map((a) => a.as || (a.fn + '_' + (a.column === '*' ? 'all' : a.column)))));
    const ob = spec.orderBy && names.has(spec.orderBy) ? ' ORDER BY ' + q(spec.orderBy) + (spec.desc ? ' DESC' : '') : '';
    const limit = Math.max(1, Math.min(Number(spec.limit) || 1000, 5000));
    return { items: this.all('SELECT ' + (sel.join(', ') || '*') + ' FROM ' + tn(spec.table) + w + gb + ob + ' LIMIT ' + limit, params) };
  }

  private keyOf(m: TableMeta, row: any): any { const k: any = {}; m.primaryKey.forEach((c) => { k[c] = row[c]; }); return k; }
  private keyWhere(m: TableMeta, key: any, params: any[]): string {
    if (!m.primaryKey.length) throw new Error('The table has no primary key');
    const k = key && typeof key === 'object' ? key : { [m.primaryKey[0]]: key };
    return ' WHERE ' + m.primaryKey.map((c) => { params.push(k[c]); return q(c) + ' = ?'; }).join(' AND ');
  }
  getRow(table: string, key: any): any | null {
    const m = this.table(table);
    const params: any[] = [];
    return this.all('SELECT * FROM ' + tn(table) + this.keyWhere(m, key, params), params)[0] || null;
  }
  private normKey(m: TableMeta, key: any) { return key && typeof key === 'object' ? this.keyOf(m, key) : { [m.primaryKey[0]]: key }; }

  // ---- local changes (no permission is given here that the server would not give: sync re-checks everything) ----
  private clean(m: TableMeta, values: any): any {
    const out: any = {};
    Object.keys(values || {}).forEach((k) => {
      const c = m.columns.find((x) => x.name === k);
      if (!c) throw new Error('Unknown column ' + k);
      let v = values[k];
      if (v === '' && c.nullable && TEXTUAL.indexOf(c.type) < 0) v = null;
      out[k] = v;
    });
    return out;
  }
  private writeRow(table: string, m: TableMeta, row: any) {
    const cols = m.columns.map((c) => c.name).filter((c) => row[c] !== undefined);
    this.run('INSERT OR REPLACE INTO ' + tn(table) + ' (' + cols.map(q).join(', ') + ') VALUES (' + cols.map(() => '?').join(', ') + ')', cols.map((c) => row[c]));
  }
  // A row as the server saved it (after a transition): kept in the device copy.
  serverRow(table: string, row: any) {
    const m = this.meta.tables[table];
    if (!m || !row) return;
    this.writeRow(table, m, row);
    this.persist();
  }
  private applyLocal(table: string, op: string, key: any, values: any) {
    const m = this.meta.tables[table];
    if (!m) return;
    if (op === 'insert') { this.writeRow(table, m, Object.assign({}, values, key)); return; }
    const params: any[] = [];
    if (op === 'delete') { const w = this.keyWhere(m, key, params); this.run('DELETE FROM ' + tn(table) + w, params); return; }
    const cols = Object.keys(values || {}).filter((c) => m.primaryKey.indexOf(c) < 0 && m.columns.some((x) => x.name === c));
    if (!cols.length) return;
    const vals = cols.map((c) => values[c]);
    const w = this.keyWhere(m, key, params);
    this.run('UPDATE ' + tn(table) + ' SET ' + cols.map((c) => q(c) + ' = ?').join(', ') + w, vals.concat(params));
  }
  private outbox(where: string, params?: any[]): OutItem[] {
    return this.all('SELECT * FROM _outbox' + (where ? ' WHERE ' + where : '') + ' ORDER BY seq', params).map((r) => ({
      seq: r.seq, id: r.id, kind: r.kind, table: r.tbl, op: r.op, key: pj(r.k), base: pj(r.base), values: pj(r.vals), status: r.status, info: r.info, result: pj(r.result), created: r.created
    }));
  }
  private addOut(o: Partial<OutItem>) {
    this.run('INSERT INTO _outbox (id, kind, tbl, op, k, base, vals, status, info, result, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)',
      [o.id || newId('chg'), o.kind || 'data', o.table || '', o.op || '', js(o.key), js(o.base), js(o.values), 'pending', new Date().toISOString()]);
  }
  private setOut(seq: number, p: { values?: any; base?: any; status?: string; info?: string | null; result?: any; key?: any }) {
    const sets: string[] = []; const params: any[] = [];
    if (p.values !== undefined) { sets.push('vals = ?'); params.push(js(p.values)); }
    if (p.base !== undefined) { sets.push('base = ?'); params.push(js(p.base)); }
    if (p.key !== undefined) { sets.push('k = ?'); params.push(js(p.key)); }
    if (p.status !== undefined) { sets.push('status = ?'); params.push(p.status); }
    if (p.info !== undefined) { sets.push('info = ?'); params.push(p.info); }
    if (p.result !== undefined) { sets.push('result = ?'); params.push(js(p.result)); }
    if (sets.length) this.run('UPDATE _outbox SET ' + sets.join(', ') + ' WHERE seq = ?', params.concat([seq]));
  }
  private dropOut(seq: number) { this.run('DELETE FROM _outbox WHERE seq = ?', [seq]); }
  private pendingFor(table: string, key: any, op: string): OutItem | undefined {
    const k = JSON.stringify(key);
    return this.outbox("kind = 'data' AND status = 'pending' AND tbl = ? AND op = ?", [table, op]).find((x) => JSON.stringify(x.key) === k);
  }

  insert(table: string, values: any): any {
    const m = this.table(table);
    if (!m.create) throw new Error('This application does not add rows to ' + table + ' on this device');
    const v = this.clean(m, values);
    const auto = m.primaryKey.length === 1 && m.columns.some((c) => c.name === m.primaryKey[0] && c.autoIncrement);
    if (auto && (v[m.primaryKey[0]] === undefined || v[m.primaryKey[0]] === null || v[m.primaryKey[0]] === '')) {
      // A temporary negative key until the server gives the real one.
      v[m.primaryKey[0]] = this.meta.nextTemp; this.meta.nextTemp -= 1; this.saveMeta();
    }
    const key = this.keyOf(m, v);
    if (m.primaryKey.some((c) => key[c] === undefined || key[c] === null || key[c] === '')) throw new Error('Enter ' + m.primaryKey.join(', '));
    if (this.getRow(table, key)) throw new Error('A row with this key already exists');
    const sent = Object.assign({}, v);
    if (auto) delete sent[m.primaryKey[0]];
    this.applyLocal(table, 'insert', key, v);
    this.addOut({ table, op: 'insert', key, values: sent });
    this.persist();
    return { key, row: this.getRow(table, key), queued: true };
  }

  update(table: string, keyIn: any, values: any): any {
    const m = this.table(table);
    if (!m.edit) throw new Error('This application does not change ' + table + ' on this device');
    const key = this.normKey(m, keyIn);
    const row = this.getRow(table, key);
    if (!row) throw new Error('Row not found');
    const v = this.clean(m, values);
    m.primaryKey.forEach((c) => { delete v[c]; });
    const ins = this.pendingFor(table, key, 'insert');
    const upd = ins ? null : this.pendingFor(table, key, 'update');
    if (ins) this.setOut(ins.seq, { values: Object.assign({}, ins.values, v) });
    else if (upd) this.setOut(upd.seq, { values: Object.assign({}, upd.values, v) });
    else this.addOut({ table, op: 'update', key, base: row, values: v });
    this.applyLocal(table, 'update', key, v);
    this.persist();
    return { key, row: this.getRow(table, key), queued: true };
  }

  remove(table: string, keyIn: any): any {
    const m = this.table(table);
    if (!m.delete) throw new Error('This application does not delete rows of ' + table + ' on this device');
    const key = this.normKey(m, keyIn);
    const row = this.getRow(table, key);
    if (!row) throw new Error('Row not found');
    const ins = this.pendingFor(table, key, 'insert');
    if (ins) this.dropOut(ins.seq);
    else {
      const upd = this.pendingFor(table, key, 'update');
      if (upd) this.dropOut(upd.seq);
      this.addOut({ table, op: 'delete', key, base: upd ? upd.base : row });
    }
    this.applyLocal(table, 'delete', key, null);
    this.persist();
    return { key, queued: true };
  }

  queueRun(activity: string, input: any): string {
    const id = newId('run');
    this.addOut({ id, kind: 'run', table: '', op: 'run', values: { activity, input } });
    this.persist();
    return id;
  }

  items(): OutItem[] { return this.outbox("status <> 'done'"); }
  recentRuns(): OutItem[] { return this.outbox("kind = 'run' AND status = 'done'").slice(-20).reverse(); }
  counts() {
    const c = { pending: 0, conflict: 0, rejected: 0 };
    this.all("SELECT status, COUNT(*) AS n FROM _outbox WHERE status <> 'done' GROUP BY status").forEach((r) => { (c as any)[r.status] = Number(r.n); });
    return c;
  }

  // ---- what the user decides about conflicts and refused changes ----
  keepMine(seq: number) {
    const it = this.outbox('seq = ?', [seq])[0];
    if (!it || it.status !== 'conflict') return;
    if (it.result) this.setOut(seq, { status: 'pending', info: null, base: it.result });
    else if (it.op === 'update') {
      // Deleted on the server: send the device's row again as a new row.
      const m = this.table(it.table);
      const row = this.getRow(it.table, it.key) || Object.assign({}, it.base, it.values);
      const vals = Object.assign({}, row);
      if (m.primaryKey.length === 1 && m.columns.some((c) => c.name === m.primaryKey[0] && c.autoIncrement)) delete vals[m.primaryKey[0]];
      this.setOut(seq, { status: 'pending', info: null, base: null, values: vals });
      this.run("UPDATE _outbox SET op = 'insert' WHERE seq = ?", [seq]);
    }
    this.persist();
  }
  // Assisted resolution: send the merged values (conflict.ts) against the server's row as the new base, and show the
  // merged row on the device at once. When nothing of the device's change is left, the server's row simply wins.
  resolve(seq: number, values: Record<string, any>, differs: boolean) {
    const it = this.outbox('seq = ?', [seq])[0];
    if (!it || it.status !== 'conflict' || it.kind !== 'data' || it.op !== 'update' || !it.result) return;
    if (!differs || !Object.keys(values).length) { this.useServer(seq); return; }
    const m = this.meta.tables[it.table];
    if (m) this.writeRow(it.table, m, Object.assign({}, it.result, values));
    this.setOut(seq, { status: 'pending', info: null, base: it.result, values });
    this.persist();
  }
  useServer(seq: number) {
    const it = this.outbox('seq = ?', [seq])[0];
    if (!it) return;
    const m = this.meta.tables[it.table];
    if (m && it.kind === 'data') {
      if (it.result) this.writeRow(it.table, m, it.result);
      else if (it.op !== 'insert') this.applyLocal(it.table, 'delete', it.key, null);
    }
    this.discard(seq);
  }
  discard(seq: number) {
    const it = this.outbox('seq = ?', [seq])[0];
    if (!it) return;
    if (it.kind === 'data' && it.op === 'insert' && this.meta.tables[it.table]) this.applyLocal(it.table, 'delete', it.key, null);
    this.dropOut(seq);
    this.persist();
  }

  // ---- snapshot ----
  applySnapshot(snap: Snapshot) {
    this.run('BEGIN');
    try {
      Object.keys(this.meta.tables).forEach((t) => { if (!snap.tables[t]) this.run('DROP TABLE IF EXISTS ' + tn(t)); });
      const tables: Record<string, TableMeta> = {};
      Object.keys(snap.tables).forEach((name) => {
        const t = snap.tables[name];
        tables[name] = { columns: t.columns, primaryKey: t.primaryKey, foreignKeys: t.foreignKeys, complete: t.complete, lookup: t.lookup, create: t.create, edit: t.edit, delete: t.delete, behaviour: t.behaviour || null };
        this.run('DROP TABLE IF EXISTS ' + tn(name));
        this.run('CREATE TABLE ' + tn(name) + ' (' + t.columns.map((c) => q(c.name) + (NUMERIC.indexOf(c.type) >= 0 ? ' NUMERIC' : TEXTUAL.indexOf(c.type) >= 0 ? ' TEXT' : '')).join(', ') +
          (t.primaryKey.length ? ', PRIMARY KEY (' + t.primaryKey.map(q).join(', ') + ')' : '') + ')');
        const cols = t.columns.map((c) => c.name);
        const st = this.db.prepare('INSERT OR REPLACE INTO ' + tn(name) + ' (' + cols.map(q).join(', ') + ') VALUES (' + cols.map(() => '?').join(', ') + ')');
        try { t.rows.forEach((r) => { st.run(cols.map((c) => enc(r[c]))); }); } finally { st.free(); }
      });
      this.meta = Object.assign({}, this.meta, { tables, activities: snap.activities || [], appVersion: snap.version, serverTime: snap.serverTime, lastSync: new Date().toISOString() });
      // What the device changed and the server has not taken yet stays visible.
      this.outbox("kind = 'data' AND status IN ('pending', 'conflict', 'rejected')").forEach((it) => {
        if (it.status !== 'pending') return;
        try { this.applyLocal(it.table, it.op, it.key, it.op === 'insert' ? Object.assign({}, it.values, it.key) : it.values); } catch (e) { /* the row is gone: sync will tell */ }
      });
      this.saveMeta();
      this.run('COMMIT');
    } catch (e) { this.run('ROLLBACK'); throw e; }
    this.persist();
  }

  // ---- sync with Eagle Engine ----
  sync(app: string): Promise<SyncReport> {
    if (!this.syncing) this.syncing = this.doSync(app).finally(() => { this.syncing = null; this.changed(); });
    return this.syncing;
  }
  get busy() { return !!this.syncing; }

  // A pending change that points (by a foreign key) to a row the device created and the server has not numbered yet.
  private waitsForParent(it: OutItem, sent: OutItem[]): boolean {
    const m = this.meta.tables[it.table];
    if (!m || !it.values) return false;
    return m.foreignKeys.some((f) => {
      const v = it.values[f.column];
      return typeof v === 'number' && v < 0 && sent.some((p) => p.op === 'insert' && p.table === f.table && p.key && p.key[f.refColumn] === v);
    });
  }

  // The server numbered a row created on the device: use its key here and in everything that points to it.
  private replaceTemp(table: string, tempKey: any, row: any) {
    const m = this.meta.tables[table];
    if (!m) return;
    this.applyLocal(table, 'delete', tempKey, null);
    if (row) this.writeRow(table, m, row);
    if (!row || m.primaryKey.length !== 1) return;
    const pk = m.primaryKey[0]; const oldV = tempKey[pk]; const newV = row[pk];
    if (oldV === newV) return;
    Object.keys(this.meta.tables).forEach((t) => {
      this.meta.tables[t].foreignKeys.filter((f) => f.table === table && f.refColumn === pk).forEach((f) => {
        this.run('UPDATE ' + tn(t) + ' SET ' + q(f.column) + ' = ? WHERE ' + q(f.column) + ' = ?', [newV, oldV]);
        this.outbox("kind = 'data' AND status <> 'done' AND tbl = ?", [t]).forEach((it) => {
          if (it.values && it.values[f.column] === oldV) this.setOut(it.seq, { values: Object.assign({}, it.values, { [f.column]: newV }) });
        });
      });
    });
  }

  private async doSync(app: string): Promise<SyncReport> {
    const report: SyncReport = { applied: 0, conflicts: 0, rejected: 0, runs: 0, tables: 0 };
    const ident = { deviceId: deviceId(), platform: platform(), runtimeVersion: RUNTIME_VERSION };
    for (let round = 0; round < 200; round++) {
      const items = this.outbox("kind = 'data' AND status = 'pending'");
      if (!items.length) break;
      const batch: OutItem[] = [];
      for (const it of items) {
        if (batch.length >= 200 || this.waitsForParent(it, batch)) break;
        batch.push(it);
      }
      const r = await post<{ results: any[] }>('/apps/' + encodeURIComponent(app) + '/sync/push', Object.assign({}, ident, {
        changes: batch.map((it) => ({ id: it.id, table: it.table, op: it.op, key: it.op === 'insert' ? undefined : it.key, base: it.base || undefined, values: it.values || undefined }))
      }));
      this.run('BEGIN');
      try {
        (r.results || []).forEach((res) => {
          const it = batch.find((x) => x.id === res.id);
          if (!it) return;
          if (res.status === 'applied') {
            report.applied++;
            if (it.op === 'insert') this.replaceTemp(it.table, it.key, res.row);
            // Resolved by the application's conflict policy: the row as the server now has it (also a delete the server refused).
            else if ((it.op === 'update' || it.op === 'delete') && res.row && this.meta.tables[it.table]) this.writeRow(it.table, this.meta.tables[it.table], res.row);
            if (res.resolved) report.resolved = (report.resolved || 0) + 1;
            this.dropOut(it.seq);
          } else if (res.status === 'conflict') {
            report.conflicts++; this.setOut(it.seq, { status: 'conflict', info: res.reason || 'Changed on the server', result: res.row || null });
          } else {
            report.rejected++; this.setOut(it.seq, { status: 'rejected', info: res.error || 'Refused by the server' });
          }
        });
        this.run('COMMIT');
      } catch (e) { this.run('ROLLBACK'); throw e; }
      this.persist();
    }
    for (const it of this.outbox("kind = 'run' AND status = 'pending'")) {
      try {
        const ex = await post<any>('/executions', { type: 'activity', target: it.values.activity, input: it.values.input || {}, idempotencyKey: it.id });
        this.setOut(it.seq, { status: 'done', result: { executionId: ex.id, status: ex.status } });
        report.runs++;
      } catch (e) {
        if (e instanceof ApiError && (e.offline || e.status >= 500 || e.status === 401)) throw e;
        this.setOut(it.seq, { status: 'rejected', info: (e as Error).message });
        report.rejected++;
      }
      this.persist();
    }
    const qs = '?deviceId=' + encodeURIComponent(ident.deviceId) + '&platform=' + ident.platform + '&runtimeVersion=' + ident.runtimeVersion;
    const snap = await get<Snapshot>('/apps/' + encodeURIComponent(app) + '/sync/snapshot' + qs);
    this.applySnapshot(snap);
    report.tables = Object.keys(snap.tables).length;
    await this.flush();
    return report;
  }
}
