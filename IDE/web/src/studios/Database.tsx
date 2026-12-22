// Database studio: ERD data modeler (tables, columns, keys, relations), table behaviour (formulas, checks, states,
// ledgers, rules), MySQL 5.6 DDL preview, non-destructive apply to BizDB (app_ tables), and the business data browser.
import React, { useEffect, useRef, useState } from 'react';
import { get, post, put, del, errorText } from '../api';
import { useWs, useLoad } from '../store';
import { Btn, Field, Input, Select, Toggle, Panel, Tabs, Empty, ErrorBox, Modal, fmtValue, useRun, download, PropSection, PropRow, useToolbox } from '../ui';
import { Icon } from '@shared/icons';
import { copyText } from '@shared/clipboard';
import { DesignerProps } from './index';
import { csvCell } from '../lib/text';
import ExprBuilder, { MapBuilder, TemplateBuilder, ExprField } from '../lib/ExprBuilder';
import { documentHtml, effectiveLayout, PrintLayout, PRINT_SIZES } from '@shared/docprint';

interface Col { name: string; label?: string; renamedFrom?: string; type: string; values?: string[]; length?: number; precision?: number; scale?: number; nullable?: boolean; primary?: boolean; autoIncrement?: boolean; unique?: boolean; encrypted?: boolean; default?: any; unsigned?: boolean; formula?: string; defaultExpr?: string; rollup?: Rollup; sequence?: { prefix?: string; pad?: number; period?: string }; fetchFrom?: { column: string; field: string } }
interface Rollup { table: string; fn: 'sum' | 'count' | 'min' | 'max' | 'avg'; column?: string }
interface ChildOf { table: string; column: string; label?: string }
interface StateTransition { name: string; label?: string; from: string[]; to: string; permission?: string; guard?: string; message?: string; set?: Record<string, string> }
interface States { column: string; initial: string; states: { name: string; label?: string; locked?: boolean }[]; transitions: StateTransition[]; amend?: { from: string[]; column?: string; label?: string; permission?: string } }
interface Ledger { amount: string; balance: { table: string; column: string; keys: { from: string; to: string }[] }; nonNegative?: boolean }
interface Action { type: 'insert' | 'update' | 'event' | 'activity' | 'notify'; table?: string; each?: string | { table: string; match: Record<string, string> }; fetch?: Record<string, { table: string; key: Record<string, string> }>; key?: Record<string, string>; values?: Record<string, string>; code?: string; payload?: Record<string, string>; input?: Record<string, string>; to?: string[]; title?: string; text?: string }
interface Rule { name: string; on: 'insert' | 'update' | 'delete' | 'transition'; transition?: string; when?: string; actions: Action[] }
interface Tbl { name: string; label?: string; renamedFrom?: string; category?: string; junction?: boolean; x?: number; y?: number; columns: Col[]; indexes?: { name: string; columns: string[]; unique?: boolean }[]; checks?: { expr: string; message?: string }[]; retention?: { column: string; days: number }; states?: States; ledger?: Ledger; rules?: Rule[]; childOf?: ChildOf; print?: PrintLayout }
interface Rel { id: string; from: { table: string; column: string }; to: { table: string; column: string }; kind?: 'many-to-one' | 'one-to-one'; onDelete?: 'restrict' | 'cascade' }
interface VJoin { table: string; as?: string; type?: 'inner' | 'left'; on: { left: string; right: string }[] }
interface VCol { name: string; source?: string; fn?: string }
interface VFilter { source: string; op?: string; value?: any }
interface View { name: string; label?: string; from: string; as?: string; joins?: VJoin[]; columns: VCol[]; filters?: VFilter[]; key?: string[] }
interface Model { tables: Tbl[]; relations: Rel[]; views?: View[] }

const TYPES = ['int', 'bigint', 'decimal', 'float', 'varchar', 'text', 'longtext', 'date', 'datetime', 'time', 'boolean', 'json', 'enum', 'uuid', 'binary', 'geopoint', 'file', 'signature'];
const TYPE_HINT: Record<string, string> = { file: 'a document from Documents (its number)', signature: 'a signature drawn in the App Runtime (PNG image)', enum: 'choice list: type the choices, separated by commas', uuid: 'a new row gets a new UUID', binary: 'files or pictures up to 2 MB (base64 in the API)', geopoint: 'latitude, longitude', time: 'time of day or duration (HH:MM:SS)' };
const CATS: Record<string, string> = { master: '#2f8cff', transaction: '#a065ff', reference: '#22d36b', log: '#ff8a2b' };
const TW = 230; const ROW = 22; const HEAD = 34;

function typeLabel(c: Col) { return c.type === 'varchar' ? 'VARCHAR(' + (c.length || 255) + ')' : c.type === 'decimal' ? 'DECIMAL(' + (c.precision || 18) + ',' + (c.scale === undefined ? 2 : c.scale) + ')' : c.type === 'enum' ? 'ENUM(' + (c.values || []).length + ')' : c.type === 'geopoint' ? 'GEO POINT' : c.type.toUpperCase(); }
const enumValues = (ct: string) => { const m = /^enum\((.*)\)$/i.exec(ct || ''); return m ? m[1].split(/,(?=')/).map((s) => s.replace(/^'|'$/g, '').replace(/''/g, "'")) : []; };

// Model type of a MySQL column type from information_schema (reverse engineering).
function fromColumnType(ct: string, semantic?: string): Partial<Col> {
  if (semantic === 'uuid' || semantic === 'geopoint' || semantic === 'file' || semantic === 'signature') return { type: semantic };
  if (/^enum\(/i.test(ct || '')) return { type: 'enum', values: enumValues(ct) };
  const t = String(ct || '').toLowerCase();
  const m = /^(\w+)(?:\((\d+)(?:,(\d+))?\))?/.exec(t) || ['', t];
  const base = m[1]; const unsigned = /unsigned/.test(t) || undefined;
  if (base === 'tinyint' && m[2] === '1') return { type: 'boolean' };
  if (base === 'int' || base === 'mediumint' || base === 'smallint' || base === 'tinyint') return { type: 'int', unsigned };
  if (base === 'bigint') return { type: 'bigint', unsigned };
  if (base === 'decimal' || base === 'numeric') return { type: 'decimal', precision: Number(m[2]) || 18, scale: m[3] === undefined ? 0 : Number(m[3]) };
  if (base === 'float' || base === 'double' || base === 'real') return { type: 'float' };
  if (base === 'varchar' || base === 'char') return { type: 'varchar', length: Number(m[2]) || 255 };
  if (base === 'longtext' || base === 'mediumtext') return { type: 'longtext' };
  if (base === 'text' || base === 'tinytext') return { type: 'text' };
  if (base === 'date') return { type: 'date' };
  if (base === 'datetime' || base === 'timestamp') return { type: 'datetime' };
  if (base === 'time') return { type: 'time' };
  if (/blob$/.test(base) || base === 'binary' || base === 'varbinary') return { type: 'binary' };
  if (base === 'json') return { type: 'json' };
  return { type: 'text' };
}

// Checks done in the IDE before Eagle Engine generates SQL.
function validateModel(model: Model): { level: 'error' | 'warn'; text: string }[] {
  const out: { level: 'error' | 'warn'; text: string }[] = [];
  const names = new Set<string>();
  model.tables.forEach((t) => {
    if (!/^[a-z][a-z0-9_]{0,50}$/.test(t.name)) out.push({ level: 'error', text: 'Table name "' + t.name + '" must start with a letter: a-z, 0-9, _' });
    if (names.has(t.name)) out.push({ level: 'error', text: 'Duplicate table ' + t.name });
    names.add(t.name);
    if (!t.columns.some((c) => c.primary)) out.push({ level: 'error', text: t.name + ' has no primary key' });
    const cn = new Set<string>();
    t.columns.forEach((c) => {
      if (c.type === 'enum') { const v = c.values || []; if (!v.length || v.some((x) => !x.trim())) out.push({ level: 'error', text: t.name + '.' + c.name + ': type the choices of the list, separated by commas (no empty choice)' }); else if (new Set(v.map((x) => x.toLowerCase())).size !== v.length) out.push({ level: 'error', text: t.name + '.' + c.name + ': the choices must be different' }); }
      if (cn.has(c.name)) out.push({ level: 'error', text: t.name + ': duplicate column ' + c.name }); cn.add(c.name); if (!/^[a-z][a-z0-9_]*$/.test(c.name)) out.push({ level: 'error', text: t.name + '.' + c.name + ': invalid column name' }); });
    (t.indexes || []).forEach((ix) => ix.columns.forEach((c) => { if (!cn.has(c)) out.push({ level: 'error', text: t.name + ': index ' + ix.name + ' uses missing column ' + c }); }));
  });
  model.relations.forEach((r) => {
    const a = model.tables.find((t) => t.name === r.from.table); const b = model.tables.find((t) => t.name === r.to.table);
    const ac = a && a.columns.find((c) => c.name === r.from.column); const bc = b && b.columns.find((c) => c.name === r.to.column);
    const label = r.from.table + '.' + r.from.column + ' → ' + r.to.table + '.' + r.to.column;
    if (!ac || !bc) { out.push({ level: 'error', text: 'Relation ' + label + ' refers to a missing table or column' }); return; }
    if (ac.type !== bc.type || !!ac.unsigned !== !!bc.unsigned || (ac.type === 'varchar' && (ac.length || 255) !== (bc.length || 255))) out.push({ level: 'error', text: 'Relation ' + label + ': column types differ (' + typeLabel(ac) + ' / ' + typeLabel(bc) + ')' });
    if (!bc.primary && !bc.unique) out.push({ level: 'warn', text: 'Relation ' + label + ': target is not a primary or unique key' });
  });
  return out;
}

// Every apply of this data model (DB-001.5): when, by whom, what ran, the backup taken first, the outcome. "Back to
// version n" puts that version of the model into the editor; saved and applied, BizDB follows it as far as it can
// without losing data (columns and tables that came later are kept, and listed in the plan's warnings).
interface Migration { id: number; version: number; status: 'applied' | 'failed' | 'unchanged'; statements: string[]; changes: { table?: string; column?: string; view?: string; change: string }[]; warnings: string[]; error: string | null; backup: string | null; username: string | null; durationMs: number; at: string }
function MigrationHistory({ res, readOnly, onRestore }: { res: { id: number; code: string; version: number }; readOnly: boolean; onRestore(content: any): void }) {
  const hist = useLoad(() => get<{ items: Migration[] }>('/resources/' + res.id + '/migrations').then((r) => r.items), [res.id, res.version]);
  const [open, setOpen] = useState<number | null>(null);
  const back = async (m: Migration) => {
    if (!window.confirm('Put version ' + m.version + ' of ' + res.code + ' (applied ' + new Date(m.at).toLocaleString() + ') into the editor?\n\nSave and apply it to go back. Nothing is dropped from BizDB: tables and columns added later stay.')) return;
    const v = await get<{ content: any }>('/resources/' + res.id + '/versions/' + m.version);
    onRestore(typeof v.content === 'string' ? JSON.parse(v.content) : v.content);
  };
  const items = hist.data || [];
  const lastApplied = items.find((m) => m.status === 'applied');
  return (
    <Panel title={'Migration history (' + items.length + ')'} icon="history" className="mb">
      {hist.error ? <ErrorBox error={hist.error} /> : !items.length ? <div className="dim small">Not applied yet.</div> : (
        <table className="grid-table migration-history"><thead><tr><th>When</th><th>Version</th><th>By</th><th>Result</th><th>Statements</th><th>Backup first</th><th /></tr></thead>
          <tbody>{items.map((m) => (
            <React.Fragment key={m.id}>
              <tr className="clickable" onClick={() => setOpen(open === m.id ? null : m.id)}>
                <td>{new Date(m.at).toLocaleString()}</td><td>v{m.version}</td><td>{m.username || '-'}</td>
                <td className={m.status === 'failed' ? 'c-red' : m.status === 'applied' ? 'c-green' : 'dim'}>{m.status === 'failed' ? 'Stopped: ' + (m.error || '') : m.status === 'applied' ? 'Applied' : 'Nothing to change'}</td>
                <td>{m.statements.length}</td><td className="mono small">{m.backup || '-'}</td>
                <td>{!readOnly && m.status === 'applied' && lastApplied && m.id !== lastApplied.id && m.version !== res.version ? <Btn small icon="undo" onClick={(e) => { e.stopPropagation(); back(m).catch((x) => alert(errorText(x))); }}>Back to v{m.version}</Btn> : null}</td>
              </tr>
              {open === m.id ? <tr><td colSpan={7}>{m.changes.length ? <ul className="small">{m.changes.map((c, i) => <li key={i}><span className="mono">{c.view ? 'view ' + c.view : (c.table || '') + (c.column ? '.' + c.column : '')}</span> {c.change}</li>)}</ul> : null}
                {m.statements.length ? <pre className="code-view">{m.statements.join('\n\n')}</pre> : <div className="dim small">No statement ran.</div>}</td></tr> : null}
            </React.Fragment>
          ))}</tbody></table>
      )}
    </Panel>
  );
}

const ZW = 0.1;
export default function DataModeler({ res, content, setContent, readOnly, register, save }: DesignerProps) {
  const ws = useWs();
  const model: Model = { tables: content.tables || [], relations: content.relations || [], views: content.views || [] };
  const [tab, setTab] = useState('diagram');
  const [sel, setSel] = useState<string | null>(null);
  const [sql, setSql] = useState<{ sql: string; errors: string[] } | null>(null);
  const [plan, setPlan] = useState<{ statements: string[]; warnings: string[]; errors: string[]; changes?: { table?: string; view?: string; column?: string; change: string; checked?: string[] }[]; backupNeeded?: boolean; backup?: { file_name: string }; applied?: number; failed?: any } | null>(null);
  const [view, setView] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [bottom, setBottom] = useState(true);
  const [reverse, setReverse] = useState(false);
  const drag = useRef<null | { t?: string; sx: number; sy: number; ox: number; oy: number }>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const { run, busy } = useRun('Data Model');
  const setModel = (m: Model) => setContent(Object.assign({}, content, m));
  const selT = model.tables.find((t) => t.name === sel) || null;
  const updT = (patch: Partial<Tbl>, oldName?: string) => {
    const name = oldName || (selT && selT.name);
    const tables = model.tables.map((t) => (t.name === name ? Object.assign({}, t, patch) : t));
    let relations = model.relations;
    let views = model.views || [];
    if (patch.name && patch.name !== name) {
      relations = relations.map((r) => ({ id: r.id, from: r.from.table === name ? { table: patch.name!, column: r.from.column } : r.from, to: r.to.table === name ? { table: patch.name!, column: r.to.column } : r.to }));
      views = views.map((v) => renameInView(v, name!, patch.name!));
      // BizDB keeps the rows: applying renames the table instead of creating an empty one.
      const t0 = model.tables.find((t) => t.name === name);
      const was = t0 && t0.renamedFrom ? t0.renamedFrom : name || undefined;
      const i = tables.findIndex((t) => t.name === patch.name);
      if (i >= 0) { const nt = Object.assign({}, tables[i]); if (was === patch.name) delete nt.renamedFrom; else nt.renamedFrom = was; tables[i] = nt; }
      setSel(patch.name);
    }
    setModel({ tables, relations, views });
  };

  const loadSql = () => run('SQL', async () => setSql(await post('/datamodels/sql', { content: model })));
  const loadPlan = () => run('Plan', async () => setPlan(await post('/datamodels/plan', { content: model })));
  useEffect(() => { if (tab === 'sql') loadSql(); if (tab === 'apply') loadPlan(); }, [tab]); // eslint-disable-line react-hooks/exhaustive-deps
  // Generated SQL panel follows the model while designing (debounced).
  const modelKey = JSON.stringify(model);
  useEffect(() => {
    if (tab !== 'diagram' || !bottom || !model.tables.length) return undefined;
    const t = setTimeout(() => { post<{ sql: string; errors: string[] }>('/datamodels/sql', { content: model }).then(setSql).catch(() => undefined); }, 600);
    return () => clearTimeout(t);
  }, [modelKey, tab, bottom]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { register({ validate: () => { setTab('sql'); loadSql(); }, run: () => setTab('apply') }); }, [register]); // eslint-disable-line react-hooks/exhaustive-deps
  const issues = validateModel(model).concat(sql ? sql.errors.map((e) => ({ level: 'error' as const, text: e })) : []);
  const nCols = model.tables.reduce((n, t) => n + t.columns.length, 0);
  const nIdx = model.tables.reduce((n, t) => n + (t.indexes || []).length, 0);
  useEffect(() => { ws.setStatus({ 'Data Model': res.code, Tables: String(model.tables.length), Relations: String(model.relations.length), Database: 'MySQL 5.6 (InnoDB)' }); }, [model.tables.length, model.relations.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const apply = () => run('Apply', async () => {
    if (!window.confirm('Apply the saved version ' + res.version + ' of ' + res.code + ' to BizDB?\n\nNothing is dropped. Columns are changed only where no value is lost (checked against the rows), and a backup of BizDB is taken first when existing rows change.')) return;
    try {
      const r = await post<any>('/resources/' + res.id + '/apply');
      setPlan(Object.assign({}, r, { statements: [], warnings: r.warnings }));
      if (r.backup) ws.log('info', res.code, 'Backup before the change: ' + r.backup.file_name);
      ws.log('success', res.code, 'Applied to BizDB: ' + r.applied + ' statement(s)');
      (r.warnings || []).forEach((w: string) => ws.log('warn', res.code, w));
      ws.toast('Data model applied: ' + r.applied + ' change(s)', 'success');
      ws.refresh();
    } catch (e: any) { ws.log('error', res.code, errorText(e)); throw e; }
  });

  const addTable = () => {
    let i = model.tables.length + 1; while (model.tables.some((t) => t.name === 'table' + i)) i++;
    const t: Tbl = { name: 'table' + i, label: 'Table ' + i, category: 'master', x: 40 + (model.tables.length % 4) * 270 - view.x / zoom, y: 40 + Math.floor(model.tables.length / 4) * 260 - view.y / zoom, columns: [{ name: 'id', type: 'int', primary: true, autoIncrement: true }, { name: 'name', type: 'varchar', length: 100 }, { name: 'created_at', type: 'datetime', default: 'CURRENT_TIMESTAMP' }] };
    setModel({ tables: model.tables.concat([t]), relations: model.relations }); setSel(t.name);
  };
  const delTable = (name: string) => { setModel({ tables: model.tables.filter((t) => t.name !== name), relations: model.relations.filter((r) => r.from.table !== name && r.to.table !== name) }); setSel(null); };
  const autoLayout = () => {
    // Referenced (master) tables first, then the tables that point at them; 4 per row.
    const score = (t: Tbl) => model.relations.filter((r) => r.to.table === t.name).length - model.relations.filter((r) => r.from.table === t.name).length;
    const sorted = model.tables.slice().sort((a, b) => score(b) - score(a));
    const rowH: number[] = [];
    sorted.forEach((t, i) => { const r = Math.floor(i / 4); rowH[r] = Math.max(rowH[r] || 0, HEAD + t.columns.length * ROW + 40); });
    const y0 = (r: number) => rowH.slice(0, r).reduce((s, h) => s + h, 40);
    setModel({ tables: model.tables.map((t) => { const i = sorted.indexOf(t); return Object.assign({}, t, { x: 40 + (i % 4) * (TW + 60), y: y0(Math.floor(i / 4)) }); }), relations: model.relations });
    setView({ x: 0, y: 0 });
  };
  const fit = () => {
    const el = canvasRef.current; if (!el || !model.tables.length) { setView({ x: 0, y: 0 }); setZoom(1); return; }
    const minX = Math.min(...model.tables.map((t) => t.x || 0)); const minY = Math.min(...model.tables.map((t) => t.y || 0));
    const maxX = Math.max(...model.tables.map((t) => (t.x || 0) + TW)); const maxY = Math.max(...model.tables.map((t) => (t.y || 0) + HEAD + t.columns.length * ROW));
    const k = Math.max(0.3, Math.min(1.4, Math.min((el.clientWidth - 40) / (maxX - minX), (el.clientHeight - 40) / (maxY - minY))));
    setZoom(k); setView({ x: 20 - minX * k, y: 20 - minY * k });
  };
  const addIndex = () => { if (!selT) return; const c = selT.columns.find((x) => !x.primary) || selT.columns[0]; if (!c) return; updT({ indexes: (selT.indexes || []).concat([{ name: 'ix_' + selT.name + '_' + c.name, columns: [c.name], unique: false }]) }); setTab('indexes'); };

  useToolbox(() => ({ title: 'Model Toolbox', groups: [
    { label: 'Entities', items: [
      { icon: 'table', label: 'Table', disabled: readOnly, run: addTable },
      { icon: 'plus', label: 'Column', disabled: readOnly || !selT, title: 'Add a column to the selected table', run: () => selT && updT({ columns: selT.columns.concat([{ name: 'column' + (selT.columns.length + 1), type: 'varchar', length: 100, nullable: true }]) }) },
      { icon: 'key', label: 'Index', disabled: readOnly || !selT, title: 'Add an index to the selected table', run: addIndex },
      { icon: 'link', label: 'Relation', disabled: readOnly || model.tables.length < 2, title: 'Add a foreign key from the selected table', run: () => setTab('relations') }
    ] },
    { label: 'Model', items: [
      { icon: 'grid', label: 'Auto Layout', disabled: readOnly || !model.tables.length, run: autoLayout },
      { icon: 'download', label: 'Reverse', disabled: readOnly, title: 'Import existing app_ tables from BizDB', run: () => setReverse(true) },
      { icon: 'check', label: 'Validate', run: () => { setBottom(true); setTab('diagram'); } },
      { icon: 'code', label: 'SQL', run: () => setTab('sql') },
      { icon: 'upload', label: 'Migrate', title: 'Apply to BizDB', run: () => setTab('apply') }
    ] }
  ] }), [readOnly, sel, model.tables.length, modelKey]);

  const pos = (t: Tbl) => ({ x: t.x || 0, y: t.y || 0 });
  const colY = (t: Tbl, col: string) => pos(t).y + HEAD + Math.max(0, t.columns.findIndex((c) => c.name === col)) * ROW + ROW / 2;
  const tf = 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + zoom + ')';
  // SQL of the selected table (or all) from the generated script.
  const tableSql = sql ? (selT ? (sql.sql.split(/\n(?=CREATE TABLE|ALTER TABLE)/).filter((b) => b.indexOf('`app_' + selT.name + '`') >= 0).join('\n') || sql.sql) : sql.sql) : '';

  return (
    <div className="designer-body">
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'diagram', label: 'Design', icon: 'db' }, { id: 'tables', label: 'Tables (' + model.tables.length + ')', icon: 'table' }, { id: 'relations', label: 'Relationships (' + model.relations.length + ')', icon: 'link' }, { id: 'indexes', label: 'Indexes (' + nIdx + ')', icon: 'key' }, { id: 'views', label: 'Views (' + (model.views || []).length + ')', icon: 'eye' }, { id: 'behaviour', label: 'Behaviour', icon: 'bolt' }, { id: 'apply', label: 'Migrations', icon: 'upload' }, { id: 'sql', label: 'SQL Preview', icon: 'code' }, { id: 'data', label: 'Data', icon: 'table' }]}
        right={tab === 'diagram' ? <><Btn small icon="download" disabled={readOnly} onClick={() => setReverse(true)}>Reverse</Btn><Btn small icon="plus" disabled={readOnly} onClick={addTable}>Add table</Btn></> : null} />
      {tab === 'diagram' ? (
        <div className="erd-wrap">
          <div className="erd-layout">
            <div ref={canvasRef} className="erd-canvas" onMouseDown={(e) => { setSel(null); drag.current = { sx: e.clientX, sy: e.clientY, ox: view.x, oy: view.y }; }}
              onWheel={(e) => { if (!e.ctrlKey) return; const k = Math.max(0.3, Math.min(2, zoom * (e.deltaY < 0 ? 1 + ZW : 1 - ZW))); setZoom(k); }}
              onMouseMove={(e) => {
                const d = drag.current; if (!d) return;
                if (d.t) { const nx = Math.round((d.ox + (e.clientX - d.sx) / zoom) / 10) * 10; const ny = Math.round((d.oy + (e.clientY - d.sy) / zoom) / 10) * 10; setModel({ tables: model.tables.map((t) => (t.name === d.t ? Object.assign({}, t, { x: nx, y: ny }) : t)), relations: model.relations }); }
                else setView({ x: d.ox + e.clientX - d.sx, y: d.oy + e.clientY - d.sy });
              }} onMouseUp={() => { drag.current = null; }} onMouseLeave={() => { drag.current = null; }}>
              <svg className="erd-lines" style={{ transform: tf, transformOrigin: '0 0' }}>
                {model.relations.map((r) => {
                  const a = model.tables.find((t) => t.name === r.from.table); const b = model.tables.find((t) => t.name === r.to.table);
                  if (!a || !b) return null;
                  const ay = colY(a, r.from.column); const by = colY(b, r.to.column);
                  const aRight = pos(a).x < pos(b).x; const ax = aRight ? pos(a).x + TW : pos(a).x; const bx = aRight ? pos(b).x : pos(b).x + TW;
                  const dx = aRight ? 50 : -50;
                  return <g key={r.id}><path d={'M' + ax + ',' + ay + ' C' + (ax + dx) + ',' + ay + ' ' + (bx - dx) + ',' + by + ' ' + bx + ',' + by} className="erd-rel" /><circle cx={bx} cy={by} r={4} className="erd-one" /><text x={ax + (aRight ? 6 : -14)} y={ay - 5} className="erd-card">N</text><text x={bx + (aRight ? -12 : 6)} y={by - 5} className="erd-card">1</text></g>;
                })}
              </svg>
              <div className="erd-tables" style={{ transform: tf, transformOrigin: '0 0' }}>
                {model.tables.map((t) => (
                  <div key={t.name} className={'erd-table' + (sel === t.name ? ' sel' : '')} style={{ left: pos(t).x, top: pos(t).y, width: TW, borderColor: CATS[t.category || 'master'] }}
                    onMouseDown={(e) => { e.stopPropagation(); setSel(t.name); if (!readOnly) drag.current = { t: t.name, sx: e.clientX, sy: e.clientY, ox: pos(t).x, oy: pos(t).y }; }}>
                    <header style={{ background: CATS[t.category || 'master'] }}><Icon name="table" size={14} /><b>{t.name}</b><small>{t.label}</small></header>
                    {t.columns.map((c) => {
                      const fk = model.relations.some((r) => r.from.table === t.name && r.from.column === c.name);
                      return <div key={c.name} className="erd-col" style={{ height: ROW }}>{c.primary ? <Icon name="key" size={12} className="c-yellow" /> : fk ? <Icon name="link" size={12} className="c-cyan" /> : <i />}<span className={c.primary ? 'pk' : ''}>{c.name}</span><small>{typeLabel(c)}{c.nullable ? '' : ' NN'}</small></div>;
                    })}
                  </div>
                ))}
              </div>
              {!model.tables.length ? <div className="canvas-hint"><Empty icon="db">Add a table, or Reverse existing app_ tables from BizDB. Tables are created in BizDB as app_&lt;name&gt;.</Empty></div> : null}
              <div className="erd-legend">{Object.keys(CATS).map((k) => <span key={k}><i style={{ background: CATS[k] }} />{k}</span>)}</div>
              <div className="zoom-bar" onMouseDown={(e) => e.stopPropagation()}>
                <button title="Fit" onClick={fit}><Icon name="fullscreen" size={14} /></button>
                <button title="Zoom out" onClick={() => setZoom(Math.max(0.3, zoom - ZW))}><Icon name="zoomOut" size={14} /></button>
                <span>{Math.round(zoom * 100)}%</span>
                <button title="Zoom in" onClick={() => setZoom(Math.min(2, zoom + ZW))}><Icon name="zoomIn" size={14} /></button>
                <button title={bottom ? 'Hide panels' : 'Show SQL, validation and summary'} onClick={() => setBottom(!bottom)}><Icon name="chevronDown" size={14} style={bottom ? undefined : { transform: 'rotate(180deg)' }} /></button>
              </div>
            </div>
            <aside className="props-panel wide">
              {selT ? <TableProps t={selT} model={model} readOnly={readOnly} upd={updT} setModel={setModel} onDelete={() => delTable(selT.name)} /> : (
                <>
                  <div className="props-title"><Icon name="db" size={18} className="c-green" /><b>Model Properties</b></div>
                  <PropSection title="General">
                    <PropRow label="Model"><span className="mono">{res.code}</span></PropRow>
                    <PropRow label="Database"><span>BizDB · MySQL 5.6</span></PropRow>
                    <PropRow label="Engine"><span>InnoDB · utf8mb4</span></PropRow>
                    <PropRow label="Table prefix"><span className="mono">app_</span></PropRow>
                    <PropRow label="Version"><span>saved v{res.version}{res.appliedVersion ? ' · applied v' + res.appliedVersion : ' · not applied'}</span></PropRow>
                  </PropSection>
                  <PropSection title="Tables" count={model.tables.length}>
                    {model.tables.map((t) => <div key={t.name} className="list-row clickable" onClick={() => setSel(t.name)}><Icon name="table" size={14} style={{ color: CATS[t.category || 'master'] }} />{t.name}<span className="dim grow">{t.label}</span><small>{t.columns.length} cols</small></div>)}
                    <Btn small icon="plus" disabled={readOnly} onClick={addTable}>Add table</Btn>
                  </PropSection>
                </>
              )}
            </aside>
          </div>
          {bottom ? (
            <div className="erd-bottom">
              <section><header><b>Generated SQL (MySQL 5.6)</b><small className="dim">{selT ? 'app_' + selT.name : 'all tables'}</small><span className="grow" /><button className="x" title="Copy" onClick={() => { copyText(tableSql).then((ok) => ws.toast(ok ? 'Copied' : 'Copy failed')); }}><Icon name="copy" size={13} /></button></header><pre className="code-view">{tableSql || (model.tables.length ? '…' : '')}</pre></section>
              <section><header><b>Model Validation</b><span className="grow" />{issues.length ? <small className="c-yellow">{issues.length} issue(s)</small> : <small className="c-green">OK</small>}</header>
                <div className="valid-list">
                  {!issues.length ? <>
                    <div><Icon name="checkCircle" size={15} className="c-green" />All tables have primary keys</div>
                    <div><Icon name="checkCircle" size={15} className="c-green" />All foreign keys are valid</div>
                    <div><Icon name="checkCircle" size={15} className="c-green" />No naming conflicts</div>
                  </> : issues.map((x, i) => <div key={i}><Icon name="alert" size={15} className={x.level === 'error' ? 'c-red' : 'c-yellow'} />{x.text}</div>)}
                </div></section>
              <section><header><b>Model Summary</b></header>
                <div className="info-grid">
                  <span><Icon name="table" size={14} />Tables</span><b>{model.tables.length}</b>
                  <span><Icon name="link" size={14} />Relationships</span><b>{model.relations.length}</b>
                  <span><Icon name="list" size={14} />Columns</span><b>{nCols}</b>
                  <span><Icon name="key" size={14} />Indexes</span><b>{nIdx}</b>
                  {Object.keys(CATS).map((k) => <React.Fragment key={k}><span><i className="cat-dot" style={{ background: CATS[k] }} />{k}</span><b>{model.tables.filter((t) => (t.category || 'master') === k).length}</b></React.Fragment>)}
                </div></section>
            </div>
          ) : null}
        </div>
      ) : null}
      {tab === 'tables' ? (
        <div className="pad scroll">
          <table className="grid-table hover"><thead><tr><th>Table</th><th>BizDB name</th><th>Label</th><th>Category</th><th>Columns</th><th>Primary key</th><th>Relations</th><th>Indexes</th></tr></thead>
            <tbody>{model.tables.map((t) => <tr key={t.name} className="clickable" onClick={() => { setSel(t.name); setTab('diagram'); }}><td><Icon name="table" size={13} style={{ color: CATS[t.category || 'master'] }} /> {t.name}</td><td className="mono">app_{t.name}</td><td>{t.label}</td><td>{t.category || 'master'}</td><td>{t.columns.length}</td><td className="mono">{t.columns.filter((c) => c.primary).map((c) => c.name).join(', ') || '-'}</td><td>{model.relations.filter((r) => r.from.table === t.name || r.to.table === t.name).length}</td><td>{(t.indexes || []).length}</td></tr>)}
              {!model.tables.length ? <tr><td colSpan={8} className="dim">No tables.</td></tr> : null}</tbody></table>
        </div>
      ) : null}
      {tab === 'behaviour' ? <BehaviourTab model={model} readOnly={readOnly} setModel={setModel} /> : null}
      {tab === 'views' ? <ViewsTab model={model} readOnly={readOnly} setModel={setModel} /> : null}
      {tab === 'relations' ? <RelationsTab model={model} readOnly={readOnly} setModel={setModel} initialFrom={sel} /> : null}
      {tab === 'indexes' ? (
        <div className="pad scroll">
          {model.tables.map((t) => (
            <Panel key={t.name} title={'app_' + t.name} icon="table" actions={!readOnly ? <Btn small icon="plus" onClick={() => updT({ indexes: (t.indexes || []).concat([{ name: 'ix_' + t.name + '_' + ((t.indexes || []).length + 1), columns: [t.columns.filter((c) => !c.primary).map((c) => c.name)[0] || t.columns[0].name], unique: false }]) }, t.name)}>Add index</Btn> : null}>
              <table className="grid-table edit"><thead><tr><th>Name</th><th>Columns</th><th>Unique</th><th /></tr></thead>
                <tbody>{(t.indexes || []).map((ix, i) => <tr key={i}>
                  <td><input value={ix.name} disabled={readOnly} onChange={(e) => updT({ indexes: (t.indexes || []).map((x, j) => (j === i ? Object.assign({}, x, { name: e.target.value.replace(/[^A-Za-z0-9_]/g, '') }) : x)) }, t.name)} /></td>
                  <td><div className="chips">{t.columns.map((c) => <label key={c.name} className={'chip-check' + (ix.columns.indexOf(c.name) >= 0 ? ' on' : '')}><input type="checkbox" disabled={readOnly} checked={ix.columns.indexOf(c.name) >= 0} onChange={(e) => updT({ indexes: (t.indexes || []).map((x, j) => (j === i ? Object.assign({}, x, { columns: e.target.checked ? x.columns.concat([c.name]) : x.columns.filter((y) => y !== c.name) }) : x)) }, t.name)} />{c.name}</label>)}</div></td>
                  <td><input type="checkbox" disabled={readOnly} checked={!!ix.unique} onChange={(e) => updT({ indexes: (t.indexes || []).map((x, j) => (j === i ? Object.assign({}, x, { unique: e.target.checked }) : x)) }, t.name)} /></td>
                  <td><button className="x" disabled={readOnly} onClick={() => updT({ indexes: (t.indexes || []).filter((_, j) => j !== i) }, t.name)}><Icon name="trash" size={12} /></button></td></tr>)}
                  {!(t.indexes || []).length ? <tr><td colSpan={4} className="dim">No secondary indexes (primary key and unique columns are indexed automatically).</td></tr> : null}</tbody></table>
            </Panel>
          ))}
          {!model.tables.length ? <Empty icon="key">No tables.</Empty> : null}
        </div>
      ) : null}
      {tab === 'sql' ? (
        <div className="pad scroll">
          <div className="row gap"><Btn small icon="refresh" busy={busy === 'SQL'} onClick={loadSql}>Regenerate</Btn>{sql && sql.sql ? <Btn small icon="download" onClick={() => download(res.code + '.sql', sql.sql, [{ name: 'SQL', extensions: ['sql'] }])}>Export .sql</Btn> : null}</div>
          {sql && sql.errors.length ? sql.errors.map((e, i) => <ErrorBox key={i} error={e} />) : null}
          <pre className="code-view">{sql ? sql.sql : ''}</pre>
        </div>
      ) : null}
      {tab === 'apply' ? (
        <div className="pad scroll">
          <MigrationHistory res={res} readOnly={readOnly} onRestore={(c) => { setContent(c); setTab('diagram'); ws.log('info', res.code, 'An earlier version of the model is in the editor: save it, then apply it'); }} />
          <Panel title="Migration to BizDB" icon="upload" actions={<><Btn small icon="refresh" busy={busy === 'Plan'} onClick={loadPlan}>Check again</Btn><Btn small kind="primary" icon="upload" busy={busy === 'Apply'} disabled={!ws.can('database.manage')} onClick={async () => { if (res.version && (content !== undefined)) { await apply(); } }}>Apply saved version {res.version}</Btn></>}>
            <p className="dim">Applying creates missing <b>app_</b> tables, columns, indexes, relations and views, renames tables and columns you renamed, and changes column types, sizes, defaults and required/optional. A change that could lose values (shorter text, fewer digits, text to number or date, optional to required) is checked against the rows in BizDB first and made only when no value would change; otherwise it is listed below with the reason. Nothing is dropped, and a backup of BizDB is taken before existing rows are changed. {ws.can('database.manage') ? '' : 'You need the database.manage permission to apply.'}</p>
            <p className="dim small">The plan below compares the model in the editor with BizDB; Apply uses the last saved version. Save first if you have unsaved changes.</p>
            <Btn small icon="save" disabled={readOnly} onClick={() => save().then(loadPlan).catch(() => undefined)}>Save, then check</Btn>
            {plan && plan.errors && plan.errors.length ? plan.errors.map((e, i) => <ErrorBox key={i} error={e} />) : null}
            {plan ? <>
              {plan.applied !== undefined ? <div className="note"><Icon name="check" size={14} className="c-green" /> Applied {plan.applied} statement(s).{plan.backup ? ' Backup taken first: ' + plan.backup.file_name : ''}</div> : null}
              {plan.applied === undefined && plan.backupNeeded ? <div className="note"><Icon name="info" size={14} className="c-cyan" /> Existing rows change: applying takes a backup of BizDB first.</div> : null}
              {plan.changes && plan.changes.length && plan.applied === undefined ? <>
                <h4>Changes ({plan.changes.length})</h4>
                <table className="grid-table"><tbody>{plan.changes.map((c, i) => <tr key={i}><td className="mono">{c.view ? 'view ' + c.view : c.table + (c.column ? '.' + c.column : '')}</td><td>{c.change}</td><td className="dim small">{(c.checked || []).join('; ')}</td></tr>)}</tbody></table>
              </> : null}
              <h4>Statements to run ({plan.statements.length})</h4>
              {plan.statements.length ? <pre className="code-view">{plan.statements.join('\n\n')}</pre> : <div className="dim">BizDB already matches the model.</div>}
              <h4>Warnings ({(plan.warnings || []).length})</h4>
              {(plan.warnings || []).map((w, i) => <div key={i} className="log-line warn"><span className="lv warn">!</span><span className="msg">{w}</span></div>)}
            </> : null}
          </Panel>
        </div>
      ) : null}
      {tab === 'data' ? <DataBrowser tables={model.tables.map((t) => t.name).concat((model.views || []).map((v) => v.name))} /> : null}
      {reverse ? <ReverseDialog model={model} onClose={() => setReverse(false)} onImport={(tables, relations) => { setModel({ tables: model.tables.concat(tables), relations: model.relations.concat(relations) }); setReverse(false); setTimeout(fit, 50); ws.log('success', res.code, 'Reverse engineered ' + tables.length + ' table(s) and ' + relations.length + ' relation(s) from BizDB'); }} /> : null}
    </div>
  );
}

// Imports existing BizDB app_ tables (columns, keys, indexes, foreign keys) into the model.
function ReverseDialog({ model, onClose, onImport }: { model: Model; onClose(): void; onImport(t: Tbl[], r: Rel[]): void }) {
  const list = useLoad(() => get<{ items: { name: string; label: string; approxRows: number }[] }>('/data/tables'), []);
  const [pick, setPick] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const have = new Set(model.tables.map((t) => t.name));
  const go = async () => {
    setBusy(true); setErr(null);
    try {
      const tables: Tbl[] = []; const rels: Rel[] = [];
      for (let i = 0; i < pick.length; i++) {
        const d = await get<any>('/data/tables/' + encodeURIComponent(pick[i]));
        const fkCols = new Set((d.foreignKeys || []).map((f: any) => f.column));
        const columns: Col[] = d.columns.map((c: any) => {
          const col: Col = Object.assign({ name: c.name, type: 'text' }, fromColumnType(c.columnType, c.semantic)) as Col;
          if (c.primary) col.primary = true; if (c.autoIncrement) col.autoIncrement = true; if (c.nullable && !c.primary) col.nullable = true; if (c.unique) col.unique = true;
          if (c.default !== null && c.default !== undefined) col.default = c.default; if (c.label) col.label = c.label;
          return col;
        });
        // Skip indexes MySQL created for unique columns and foreign keys; keep the rest.
        const indexes = (d.indexes || []).filter((ix: any) => !(ix.columns.length === 1 && (fkCols.has(ix.columns[0]) || columns.some((c) => c.name === ix.columns[0] && c.unique))));
        const n = tables.length + model.tables.length;
        tables.push({ name: d.name, label: (list.data && (list.data.items.find((x) => x.name === d.name) || { label: '' }).label) || d.name, category: 'master', x: 40 + (n % 4) * 290, y: 40 + Math.floor(n / 4) * 300, columns, indexes });
        (d.foreignKeys || []).forEach((f: any) => rels.push({ id: 'r' + Date.now().toString(36) + rels.length, from: { table: d.name, column: f.column }, to: { table: f.table, column: f.refColumn } }));
      }
      onImport(tables, rels.filter((r) => tables.some((t) => t.name === r.to.table) || have.has(r.to.table)));
    } catch (e: any) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  const items = list.data ? list.data.items : [];
  return (
    <Modal title="Reverse engineer from BizDB" icon="download" onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} disabled={!pick.length} onClick={go}>Import {pick.length || ''} table(s)</Btn></>}>
      <p className="dim small">Reads the structure of existing app_ tables (columns, keys, indexes, foreign keys). Nothing in BizDB is changed. Tables already in the model are not listed.</p>
      {list.error ? <ErrorBox error={list.error} /> : null}
      {err ? <ErrorBox error={err} /> : null}
      <div className="row gap"><Btn small onClick={() => setPick(items.filter((t) => !have.has(t.name)).map((t) => t.name))}>Select all</Btn><Btn small onClick={() => setPick([])}>None</Btn></div>
      <div className="pick-list">
        {items.filter((t) => !have.has(t.name)).map((t) => <label key={t.name} className="list-row clickable"><input type="checkbox" checked={pick.indexOf(t.name) >= 0} onChange={(e) => setPick(e.target.checked ? pick.concat([t.name]) : pick.filter((x) => x !== t.name))} /><span className="mono">app_{t.name}</span><span className="dim grow">{t.label}</span><small className="dim">~{t.approxRows} rows</small></label>)}
        {list.data && !items.filter((t) => !have.has(t.name)).length ? <div className="dim pad">No other app_ tables in BizDB.</div> : null}
      </div>
    </Modal>
  );
}

// SRS DB-001.3: many-to-one (a foreign key), one-to-one (a unique foreign key), many-to-many (a link table whose
// primary key is a foreign key to each side) and self-referencing (a table pointing at itself, e.g. a manager).
type RelMode = 'many-to-one' | 'one-to-one' | 'many-to-many';
const REL_MODES: { value: RelMode; label: string }[] = [{ value: 'many-to-one', label: 'Many to one' }, { value: 'one-to-one', label: 'One to one' }, { value: 'many-to-many', label: 'Many to many' }];

// The link table of a many-to-many relationship between a and b, with a foreign key to each primary key.
export function linkTable(model: Model, a: Tbl, b: Tbl): { table: Tbl; relations: Rel[] } | string {
  const pa = a.columns.filter((c) => c.primary); const pb = b.columns.filter((c) => c.primary);
  if (pa.length !== 1 || pb.length !== 1) return 'Both tables need a primary key of one column';
  let name = a.name + '_' + b.name; let n = 2;
  while (model.tables.some((t) => t.name === name) || (model.views || []).some((v) => v.name === name)) name = a.name + '_' + b.name + n++;
  const ca = a.name + '_' + pa[0].name; let cb = b.name + '_' + pb[0].name;
  if (cb === ca) cb = 'related_' + pb[0].name;
  const keyCol = (nm: string, k: Col): Col => ({ name: nm, type: k.type, length: k.length, unsigned: k.unsigned, primary: true });
  const last = model.tables[model.tables.length - 1];
  const table: Tbl = { name, label: (a.label || a.name) + ' – ' + (b.label || b.name), category: 'reference', junction: true, x: last && last.x !== undefined ? last.x + 40 : 40, y: last && last.y !== undefined ? last.y + 40 : 40, columns: [keyCol(ca, pa[0]), keyCol(cb, pb[0])] };
  const id = Date.now().toString(36);
  return { table, relations: [
    { id: 'r' + id + 'a', onDelete: 'cascade', from: { table: name, column: ca }, to: { table: a.name, column: pa[0].name } },
    { id: 'r' + id + 'b', onDelete: 'cascade', from: { table: name, column: cb }, to: { table: b.name, column: pb[0].name } }
  ] };
}

function RelationsTab({ model, readOnly, setModel, initialFrom }: { model: Model; readOnly: boolean; setModel(m: Model): void; initialFrom: string | null }) {
  const [r, setR] = useState({ mode: 'many-to-one' as RelMode, table: initialFrom || '', column: '', to: '', target: '' });
  const [err, setErr] = useState('');
  const from = model.tables.find((t) => t.name === r.table); const to = model.tables.find((t) => t.name === r.to);
  const m2m = r.mode === 'many-to-many';
  const cardinality = (x: Rel) => {
    const link = model.tables.find((t) => t.name === x.from.table && t.junction);
    if (link) { const other = model.relations.find((y) => y.from.table === link.name && y.id !== x.id); return 'N : M' + (other ? ' (' + x.to.table + ' – ' + other.to.table + ')' : ''); }
    return (x.kind === 'one-to-one' ? '1 : 1' : 'N : 1') + (x.from.table === x.to.table ? ' (self)' : '');
  };
  const add = () => {
    setErr('');
    if (m2m) {
      if (!from || !to) return;
      const l = linkTable(model, from, to);
      if (typeof l === 'string') { setErr(l); return; }
      setModel(Object.assign({}, model, { tables: model.tables.concat([l.table]), relations: model.relations.concat(l.relations) }));
    } else {
      const rel: Rel = { id: 'r' + Date.now().toString(36), from: { table: r.table, column: r.column }, to: { table: r.to, column: r.target } };
      let tables = model.tables;
      if (r.mode === 'one-to-one') {
        rel.kind = 'one-to-one';
        // One to one: the foreign key column becomes unique.
        tables = tables.map((t) => (t.name !== r.table ? t : Object.assign({}, t, { columns: t.columns.map((c) => (c.name === r.column && !c.primary ? Object.assign({}, c, { unique: true }) : c)) })));
      }
      setModel(Object.assign({}, model, { tables, relations: model.relations.concat([rel]) }));
    }
    setR({ mode: r.mode, table: r.table, column: '', to: '', target: '' });
  };
  const setOnDelete = (x: Rel, v: string) => setModel(Object.assign({}, model, { relations: model.relations.map((y) => (y.id !== x.id ? y : Object.assign({}, y, { onDelete: v === 'cascade' ? 'cascade' : undefined }))) }));
  return (
    <div className="pad scroll">
      <table className="grid-table"><thead><tr><th>#</th><th>From (foreign key)</th><th>To (key)</th><th>Cardinality</th><th>When the row it points to is deleted</th><th>Types</th><th /></tr></thead>
        <tbody>{model.relations.map((x, i) => {
          const a = model.tables.find((t) => t.name === x.from.table); const b = model.tables.find((t) => t.name === x.to.table);
          const ac = a && a.columns.find((c) => c.name === x.from.column); const bc = b && b.columns.find((c) => c.name === x.to.column);
          return <tr key={x.id} className="rel-row"><td className="dim">{i + 1}</td><td className="mono">{x.from.table}.{x.from.column}</td><td className="mono">{x.to.table}.{x.to.column}</td><td className="rel-card">{cardinality(x)}</td>
            <td><Select value={x.onDelete || 'restrict'} disabled={readOnly} onValue={(v) => setOnDelete(x, v)} options={[{ value: 'restrict', label: 'Refuse the delete' }, { value: 'cascade', label: 'Delete this row too' }]} /></td>
            <td className="mono dim">{ac ? typeLabel(ac) : '?'} → {bc ? typeLabel(bc) : '?'}</td><td>{!readOnly ? <button className="x" onClick={() => setModel(Object.assign({}, model, { relations: model.relations.filter((y) => y.id !== x.id) }))}><Icon name="trash" size={12} /></button> : null}</td></tr>;
        })}
          {!model.relations.length ? <tr><td colSpan={7} className="dim">No relationships.</td></tr> : null}</tbody></table>
      {!readOnly ? (
        <div className="rel-add rel-types mt">
          <Select value={r.mode} onValue={(v) => setR({ mode: v as RelMode, table: r.table, column: '', to: '', target: '' })} options={REL_MODES} />
          <Select value={r.table} onValue={(v) => setR(Object.assign({}, r, { table: v, column: '' }))} placeholder="table" options={model.tables.filter((t) => !t.junction).map((t) => t.name)} />
          {!m2m ? <Select value={r.column} onValue={(v) => setR(Object.assign({}, r, { column: v }))} placeholder="column" options={(from ? from.columns : []).map((c) => c.name)} /> : null}
          <span>{m2m ? '↔' : '→'}</span>
          <Select value={r.to} onValue={(v) => setR(Object.assign({}, r, { to: v, target: '' }))} placeholder="table" options={model.tables.filter((t) => !t.junction && (!m2m || t.name !== r.table)).map((t) => t.name)} />
          {!m2m ? <Select value={r.target} onValue={(v) => setR(Object.assign({}, r, { target: v }))} placeholder="key" options={(to ? to.columns.filter((c) => c.primary || c.unique) : []).map((c) => c.name)} /> : null}
          <Btn small icon="plus" disabled={!r.table || !r.to || (!m2m && (!r.column || !r.target))} onClick={add}>Add relationship</Btn>
        </div>
      ) : null}
      {!readOnly ? <div className="dim small mt">{m2m ? 'Many to many adds a link table with a key to each table; deleting a row also deletes its links.' : r.mode === 'one-to-one' ? 'One to one makes the foreign key column unique: each row is pointed at once at most.' : 'Pick the same table on both sides for a self-referencing relationship (for example the manager of an employee).'}</div> : null}
      {err ? <div className="err-text mt">{err}</div> : null}
    </div>
  );
}

// ---------------------------------------------------------------- views (joins and totals, read-only in BizDB)
// A table renamed in the model: the view follows (its from/join tables and the default aliases in column references).
function renameInView(v: View, from: string, to: string): View {
  const renamedAlias = new Set<string>();
  if (v.from === from && !v.as) renamedAlias.add(from);
  (v.joins || []).forEach((j) => { if (j.table === from && !j.as) renamedAlias.add(from); });
  const ref = (s?: string) => { if (!s) return s; const [a, c] = s.split('.'); return renamedAlias.has(a) ? to + '.' + c : s; };
  return Object.assign({}, v, {
    from: v.from === from ? to : v.from,
    joins: (v.joins || []).map((j) => Object.assign({}, j, { table: j.table === from ? to : j.table, on: j.on.map((o) => ({ left: ref(o.left)!, right: ref(o.right)! })) })),
    columns: v.columns.map((c) => Object.assign({}, c, { source: c.source === '*' ? c.source : ref(c.source) })),
    filters: (v.filters || []).map((f) => Object.assign({}, f, { source: ref(f.source)! }))
  });
}

const VIEW_FNS = ['', 'count', 'sum', 'avg', 'min', 'max'];
const VIEW_OPS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'like', 'in', 'null', 'notnull'];

function ViewsTab({ model, readOnly, setModel }: { model: Model; readOnly: boolean; setModel(m: Model): void }) {
  const views = model.views || [];
  const [sel, setSel] = useState<number>(0);
  const v = views[sel] || null;
  const put = (nv: View | null, i = sel) => {
    const list = views.slice();
    if (nv) list[i] = nv; else list.splice(i, 1);
    setModel({ tables: model.tables, relations: model.relations, views: list });
  };
  const add = () => {
    const t = model.tables[0]; if (!t) return;
    let n = views.length + 1; while (views.some((x) => x.name === 'view' + n) || model.tables.some((x) => x.name === 'view' + n)) n++;
    const pk = t.columns.find((c) => c.primary) || t.columns[0];
    const nv: View = { name: 'view' + n, from: t.name, columns: [{ name: pk.name, source: t.name + '.' + pk.name }] };
    setModel({ tables: model.tables, relations: model.relations, views: views.concat([nv]) }); setSel(views.length);
  };
  if (!v) return <div className="pad"><Empty icon="eye">No views. A view joins tables and adds totals; applications, reports and dashboards read it like a table (read-only).<br />{!readOnly ? <Btn small icon="plus" disabled={!model.tables.length} onClick={add}>Add view</Btn> : null}</Empty></div>;
  // Tables in the view, by alias, and every column reference they offer.
  const aliases: { alias: string; table: Tbl }[] = [];
  const addA = (table: string, as?: string) => { const t = model.tables.find((x) => x.name === table); if (t) aliases.push({ alias: as || table, table: t }); };
  addA(v.from, v.as); (v.joins || []).forEach((j) => addA(j.table, j.as));
  const refs = aliases.reduce((acc: string[], a) => acc.concat(a.table.columns.map((c) => a.alias + '.' + c.name)), []);
  const setJ = (i: number, p: Partial<VJoin>) => put(Object.assign({}, v, { joins: (v.joins || []).map((j, k) => (k === i ? Object.assign({}, j, p) : j)) }));
  const setC = (i: number, p: Partial<VCol>) => put(Object.assign({}, v, { columns: v.columns.map((c, k) => (k === i ? Object.assign({}, c, p) : c)) }));
  const setF = (i: number, p: Partial<VFilter>) => put(Object.assign({}, v, { filters: (v.filters || []).map((f, k) => (k === i ? Object.assign({}, f, p) : f)) }));
  const relOn = (table: string): { left: string; right: string }[] => {
    // A relation between a table already in the view and the joined table gives the join condition.
    for (const a of aliases) {
      const r = model.relations.find((x) => (x.from.table === a.table.name && x.to.table === table) || (x.to.table === a.table.name && x.from.table === table));
      if (r) return r.from.table === table ? [{ left: a.alias + '.' + r.to.column, right: table + '.' + r.from.column }] : [{ left: a.alias + '.' + r.from.column, right: table + '.' + r.to.column }];
    }
    return [{ left: '', right: '' }];
  };
  return (
    <div className="split-h views-tab">
      <div className="list-pane">
        {views.map((x, i) => <div key={i} className={'list-row click' + (i === sel ? ' sel' : '')} onClick={() => setSel(i)}><Icon name="eye" size={13} /><span className="mono">{x.name}</span><span className="grow" /><small className="dim">{1 + (x.joins || []).length} table(s)</small></div>)}
        {!readOnly ? <Btn small icon="plus" onClick={add}>Add view</Btn> : null}
      </div>
      <Panel title={'View ' + v.name} icon="eye" actions={!readOnly ? <button className="x" title="Remove the view from the model (BizDB keeps it until removed by hand)" onClick={() => { put(null); setSel(0); }}><Icon name="trash" size={14} /></button> : null}>
        <div className="form-grid">
          <Field label="Name" hint={'BizDB view app_' + v.name}><Input value={v.name} disabled={readOnly} onValue={(x) => put(Object.assign({}, v, { name: x.toLowerCase().replace(/[^a-z0-9_]/g, '') }))} /></Field>
          <Field label="Label"><Input value={v.label || ''} disabled={readOnly} onValue={(x) => put(Object.assign({}, v, { label: x }))} /></Field>
          <Field label="From table"><Select value={v.from} disabled={readOnly} onValue={(x) => put(Object.assign({}, v, { from: x }))} options={model.tables.map((t) => t.name)} /></Field>
          <Field label="Alias" hint="Optional short name"><Input value={v.as || ''} disabled={readOnly} onValue={(x) => put(Object.assign({}, v, { as: x.toLowerCase().replace(/[^a-z0-9_]/g, '') || undefined }))} /></Field>
        </div>
        <h4>Joins</h4>
        <table className="grid-table">
          <thead><tr><th>Type</th><th>Table</th><th>Alias</th><th>On</th><th /></tr></thead>
          <tbody>{(v.joins || []).map((j, i) => (
            <tr key={i}>
              <td><Select value={j.type || 'inner'} disabled={readOnly} onValue={(x) => setJ(i, { type: x as any })} options={[{ value: 'inner', label: 'matching rows' }, { value: 'left', label: 'keep all (left)' }]} /></td>
              <td><Select value={j.table} disabled={readOnly} onValue={(x) => setJ(i, { table: x, on: relOn(x) })} options={model.tables.map((t) => t.name)} /></td>
              <td><Input value={j.as || ''} disabled={readOnly} onValue={(x) => setJ(i, { as: x.toLowerCase().replace(/[^a-z0-9_]/g, '') || undefined })} /></td>
              <td>{j.on.map((o, k) => <div key={k} className="row-inline"><Select value={o.left} disabled={readOnly} placeholder="column" onValue={(x) => setJ(i, { on: j.on.map((y, m) => (m === k ? { left: x, right: y.right } : y)) })} options={refs} /> = <Select value={o.right} disabled={readOnly} placeholder="column" onValue={(x) => setJ(i, { on: j.on.map((y, m) => (m === k ? { left: y.left, right: x } : y)) })} options={refs} /></div>)}</td>
              <td>{!readOnly ? <button className="x" onClick={() => put(Object.assign({}, v, { joins: (v.joins || []).filter((_, k) => k !== i) }))}><Icon name="trash" size={12} /></button> : null}</td>
            </tr>))}
            {!(v.joins || []).length ? <tr><td colSpan={5} className="dim">One table only.</td></tr> : null}</tbody>
        </table>
        {!readOnly ? <Btn small icon="plus" onClick={() => { const t = model.tables.find((x) => !aliases.some((a) => a.table.name === x.name)) || model.tables[0]; put(Object.assign({}, v, { joins: (v.joins || []).concat([{ table: t.name, type: 'inner', on: relOn(t.name) }]) })); }}>Add join</Btn> : null}
        <h4>Columns</h4>
        <table className="grid-table">
          <thead><tr><th>Name</th><th>Total</th><th>Source</th><th title="Identifies a row (detail screens)">Key</th><th /></tr></thead>
          <tbody>{v.columns.map((c, i) => (
            <tr key={i}>
              <td><Input value={c.name} disabled={readOnly} onValue={(x) => setC(i, { name: x.toLowerCase().replace(/[^a-z0-9_]/g, '') })} /></td>
              <td><Select value={c.fn || ''} disabled={readOnly} onValue={(x) => setC(i, { fn: x || undefined, source: x === 'count' && !c.source ? '*' : c.source })} options={VIEW_FNS.map((f) => ({ value: f, label: f || '(value)' }))} /></td>
              <td><Select value={c.source || ''} disabled={readOnly} placeholder="column" onValue={(x) => setC(i, { source: x })} options={(c.fn === 'count' ? ['*'] : []).concat(refs)} /></td>
              <td><input type="checkbox" disabled={readOnly || !!c.fn} checked={(v.key || []).indexOf(c.name) >= 0} onChange={(e) => { const k = (v.key || []).filter((x) => x !== c.name).concat(e.target.checked ? [c.name] : []); put(Object.assign({}, v, { key: k.length ? k : undefined })); }} /></td>
              <td>{!readOnly ? <button className="x" onClick={() => put(Object.assign({}, v, { columns: v.columns.filter((_, k) => k !== i) }))}><Icon name="trash" size={12} /></button> : null}</td>
            </tr>))}</tbody>
        </table>
        {!readOnly ? <Btn small icon="plus" onClick={() => { const r = refs.find((x) => !v.columns.some((c) => c.source === x)) || refs[0] || ''; put(Object.assign({}, v, { columns: v.columns.concat([{ name: (r.split('.')[1] || 'col') + (v.columns.some((c) => c.name === r.split('.')[1]) ? '_' + (v.columns.length + 1) : ''), source: r }]) })); }}>Add column</Btn> : null}
        <p className="dim small">With a total (count, sum, ...) the other columns group the rows, e.g. warehouse + sum of quantity.</p>
        <h4>Filters</h4>
        <table className="grid-table">
          <tbody>{(v.filters || []).map((f, i) => (
            <tr key={i}>
              <td><Select value={f.source} disabled={readOnly} placeholder="column" onValue={(x) => setF(i, { source: x })} options={refs} /></td>
              <td><Select value={f.op || 'eq'} disabled={readOnly} onValue={(x) => setF(i, { op: x, value: x === 'in' ? [] : f.value })} options={VIEW_OPS} /></td>
              <td>{f.op === 'null' || f.op === 'notnull' ? null : <Input value={Array.isArray(f.value) ? f.value.join(', ') : f.value === undefined ? '' : String(f.value)} disabled={readOnly} onValue={(x) => setF(i, { value: f.op === 'in' ? x.split(',').map((s) => s.trim()).filter(Boolean) : x })} />}</td>
              <td>{!readOnly ? <button className="x" onClick={() => put(Object.assign({}, v, { filters: (v.filters || []).filter((_, k) => k !== i) }))}><Icon name="trash" size={12} /></button> : null}</td>
            </tr>))}
            {!(v.filters || []).length ? <tr><td className="dim">All rows.</td></tr> : null}</tbody>
        </table>
        {!readOnly ? <Btn small icon="filter" onClick={() => put(Object.assign({}, v, { filters: (v.filters || []).concat([{ source: refs[0] || '', op: 'eq', value: '' }]) }))}>Add filter</Btn> : null}
      </Panel>
    </div>
  );
}

function TableProps({ t, model, readOnly, upd, setModel, onDelete }: { t: Tbl; model: Model; readOnly: boolean; upd(p: Partial<Tbl>, old?: string): void; setModel(m: Model): void; onDelete(): void }) {
  const [rel, setRel] = useState<{ column: string; table: string; target: string }>({ column: '', table: '', target: '' });
  const setCol = (i: number, patch: Partial<Col>) => upd({ columns: t.columns.map((c, j) => (j === i ? Object.assign({}, c, patch) : c)) });
  // Renaming keeps the first name as renamedFrom, so applying renames the BizDB column and keeps its values.
  const renameCol = (i: number, name: string) => {
    const c = t.columns[i]; const was = c.renamedFrom || c.name;
    const nc: Col = Object.assign({}, c, { name }); if (was === name) delete nc.renamedFrom; else nc.renamedFrom = was;
    upd({ columns: t.columns.map((x, j) => (j === i ? nc : x)) });
  };
  const moveCol = (i: number, d: number) => { const cs = t.columns.slice(); const j = i + d; if (j < 0 || j >= cs.length) return; const x = cs[i]; cs[i] = cs[j]; cs[j] = x; upd({ columns: cs }); };
  const target = model.tables.find((x) => x.name === rel.table);
  return (
    <Panel title={'Table ' + t.name} icon="table" actions={!readOnly ? <button className="x" title="Delete table" onClick={() => { if (window.confirm('Remove table ' + t.name + ' from the model? (An existing BizDB table is not dropped.)')) onDelete(); }}><Icon name="trash" size={14} /></button> : null}>
      <div className="form-grid">
        <Field label="Name" hint={'BizDB table app_' + t.name + (t.renamedFrom ? ' (renamed from app_' + t.renamedFrom + ', rows kept)' : '')}><Input value={t.name} disabled={readOnly} onValue={(v) => upd({ name: v.toLowerCase().replace(/[^a-z0-9_]/g, '') }, t.name)} /></Field>
        <Field label="Label"><Input value={t.label || ''} disabled={readOnly} onValue={(v) => upd({ label: v })} /></Field>
        <Field label="Category"><Select value={t.category || 'master'} disabled={readOnly} onValue={(v) => upd({ category: v })} options={Object.keys(CATS)} /></Field>
        <Field label="Keep rows for" hint="Data retention: every night Eagle Engine deletes the rows whose date is older than this (through the table's rules)">
          <div className="row gap retention">
            <Select value={t.retention ? t.retention.column : ''} disabled={readOnly} placeholder="always (no retention)" options={t.columns.filter((c) => c.type === 'date' || c.type === 'datetime').map((c) => c.name)}
              onValue={(v) => upd({ retention: v ? { column: v, days: t.retention ? t.retention.days : 365 } : undefined })} />
            {t.retention ? <><Input value={String(t.retention.days)} disabled={readOnly} onValue={(v) => upd({ retention: { column: t.retention!.column, days: Math.max(1, Math.floor(Number(v) || 0)) } })} /><span className="dim">days</span></> : null}
          </div>
        </Field>
      </div>
      <h4>Columns</h4>
      <table className="grid-table cols">
        <thead><tr><th>Name</th><th>Type</th><th>Size</th><th title="Primary key">PK</th><th title="Auto increment">AI</th><th title="Nullable">Null</th><th title="Unique">Uq</th><th title="Encrypted at rest (text columns; cannot be searched or sorted)">Enc</th><th>Default</th><th /></tr></thead>
        <tbody>
          {t.columns.map((c, i) => (
            <tr key={i}>
              <td><Input value={c.name} disabled={readOnly} onValue={(v) => renameCol(i, v.toLowerCase().replace(/[^a-z0-9_]/g, ''))} />{c.renamedFrom ? <small className="dim renamed" title="Applying renames the BizDB column; its values are kept">was {c.renamedFrom}{!readOnly ? <button className="x" title="Not a rename: add a new column instead" onClick={() => { const nc = Object.assign({}, c); delete nc.renamedFrom; upd({ columns: t.columns.map((x, j) => (j === i ? nc : x)) }); }}>×</button> : null}</small> : null}</td>
              <td title={TYPE_HINT[c.type] || undefined}><Select value={c.type} disabled={readOnly} onValue={(v) => setCol(i, { type: v, values: v === 'enum' ? (c.values || []) : undefined })} options={TYPES} /></td>
              <td>{c.type === 'enum' ? <Input className="col-choices" placeholder="choices: a, b, c" title="Choices, separated by commas" value={(c.values || []).join(', ')} disabled={readOnly} onValue={(v) => setCol(i, { values: v.split(',').map((x) => x.trim()) })} /> : c.type === 'varchar' ? <Input value={c.length || 255} disabled={readOnly} onValue={(v) => setCol(i, { length: Number(v) || undefined })} /> : c.type === 'decimal' ? <Input value={(c.precision || 18) + ',' + (c.scale === undefined ? 2 : c.scale)} disabled={readOnly} onValue={(v) => { const [p, s] = v.split(','); setCol(i, { precision: Number(p) || undefined, scale: s === undefined || s === '' ? undefined : Number(s) }); }} /> : null}</td>
              <td><input type="checkbox" checked={!!c.primary} disabled={readOnly} onChange={(e) => setCol(i, { primary: e.target.checked, nullable: e.target.checked ? false : c.nullable })} /></td>
              <td><input type="checkbox" checked={!!c.autoIncrement} disabled={readOnly || !c.primary} onChange={(e) => setCol(i, { autoIncrement: e.target.checked })} /></td>
              <td><input type="checkbox" checked={!!c.nullable} disabled={readOnly || !!c.primary} onChange={(e) => setCol(i, { nullable: e.target.checked })} /></td>
              <td><input type="checkbox" checked={!!c.unique} disabled={readOnly || !!c.encrypted} onChange={(e) => setCol(i, { unique: e.target.checked })} /></td>
              <td className="col-enc"><input type="checkbox" checked={!!c.encrypted} disabled={readOnly || ['varchar', 'text', 'longtext'].indexOf(c.type) < 0 || !!c.primary || !!c.unique} title="Stored encrypted (AES-256-GCM, keys in Administer › Sessions & Security)" onChange={(e) => setCol(i, { encrypted: e.target.checked || undefined, default: e.target.checked ? undefined : c.default })} /></td>
              <td><DefaultCell type={c.type} value={c.default} disabled={readOnly} onValue={(v) => setCol(i, { default: v })} /></td>
              <td className="nowrap">{!readOnly ? <><button className="x" onClick={() => moveCol(i, -1)}>↑</button><button className="x" onClick={() => moveCol(i, 1)}>↓</button><button className="x" onClick={() => upd({ columns: t.columns.filter((_, j) => j !== i) })}><Icon name="trash" size={12} /></button></> : null}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!readOnly ? <Btn small icon="plus" onClick={() => upd({ columns: t.columns.concat([{ name: 'column' + (t.columns.length + 1), type: 'varchar', length: 100, nullable: true }]) })}>Add column</Btn> : null}
      <h4>Relations (foreign keys)</h4>
      {model.relations.filter((r) => r.from.table === t.name || r.to.table === t.name).map((r) => (
        <div key={r.id} className="list-row"><Icon name="link" size={13} className="c-cyan" /><span className="mono">{r.from.table}.{r.from.column} → {r.to.table}.{r.to.column}</span><span className="grow" />{!readOnly ? <button className="x" onClick={() => setModel(Object.assign({}, model, { relations: model.relations.filter((x) => x.id !== r.id) }))}><Icon name="trash" size={12} /></button> : null}</div>
      ))}
      {!readOnly ? (
        <div className="rel-add">
          <Select value={rel.column} onValue={(v) => setRel(Object.assign({}, rel, { column: v }))} placeholder="column" options={t.columns.map((c) => c.name)} />
          <span>→</span>
          <Select value={rel.table} onValue={(v) => setRel({ column: rel.column, table: v, target: '' })} placeholder="table" options={model.tables.filter((x) => x.name !== t.name).map((x) => x.name)} />
          <Select value={rel.target} onValue={(v) => setRel(Object.assign({}, rel, { target: v }))} placeholder="key" options={(target ? target.columns.filter((c) => c.primary || c.unique) : []).map((c) => c.name)} />
          <Btn small icon="plus" disabled={!rel.column || !rel.table || !rel.target} onClick={() => { setModel(Object.assign({}, model, { relations: model.relations.concat([{ id: 'r' + Date.now().toString(36), from: { table: t.name, column: rel.column }, to: { table: rel.table, column: rel.target } }]) })); setRel({ column: '', table: '', target: '' }); }}>Add</Btn>
        </div>
      ) : null}
      <p className="dim small">A relation column must have the same type as the key it refers to (e.g. int unsigned → int unsigned).</p>
    </Panel>
  );
}

// ---------------------------------------------------------------- behaviour (formulas, checks, states, ledger, rules)
// Declared in the model, saved with it and enforced by Eagle Engine on every write once the model is applied.
const ON = ['insert', 'update', 'delete', 'transition'];
const ACTIONS = ['insert', 'update', 'event', 'activity', 'notify'];
const NUMERIC = ['int', 'bigint', 'decimal', 'float'];

function ExprInput({ value, onValue, disabled, placeholder, fields, condition }: { value?: string; onValue(v: string): void; disabled?: boolean; placeholder?: string; fields: ExprField[]; condition?: boolean }) {
  return <ExprBuilder value={value} onValue={onValue} disabled={disabled} placeholder={placeholder} fields={fields} kind={condition ? 'condition' : 'value'} />;
}
const fieldType = (c: Col): ExprField['type'] => (NUMERIC.indexOf(c.type) >= 0 ? 'number' : c.type === 'date' || c.type === 'datetime' ? 'date' : c.type === 'boolean' ? 'bool' : 'text');
// Who may receive a message: roles, users, or the user named in a column of the row.
function Recipients({ value, onValue, disabled, cols, roles, users }: { value: string[]; onValue(v: string[]): void; disabled?: boolean; cols: string[]; roles: string[]; users: string[] }) {
  const opts = roles.map((r) => 'role:' + r).concat(users.map((u) => 'user:' + u), cols.map((c) => 'column:' + c)).filter((o) => value.indexOf(o) < 0);
  const label = (o: string) => { const i = o.indexOf(':'); const k = o.slice(0, i); return (k === 'role' ? 'role ' : k === 'user' ? 'user ' : 'user in column ') + o.slice(i + 1); };
  return <span className="xb-tpl">
    {value.map((o) => <span key={o} className="xb-chip">{label(o)}{!disabled ? <button className="x" onClick={() => onValue(value.filter((x) => x !== o))}><Icon name="x" size={10} /></button> : null}</span>)}
    {!disabled ? <select className="xb-in xb-add" value="" onChange={(e) => { if (e.target.value) onValue(value.concat([e.target.value])); }}><option value="">+ recipient</option>
      {roles.length ? <optgroup label="Roles">{opts.filter((o) => o.indexOf('role:') === 0).map((o) => <option key={o} value={o}>{o.slice(5)}</option>)}</optgroup> : null}
      {users.length ? <optgroup label="Users">{opts.filter((o) => o.indexOf('user:') === 0).map((o) => <option key={o} value={o}>{o.slice(5)}</option>)}</optgroup> : null}
      <optgroup label="The user in a column">{opts.filter((o) => o.indexOf('column:') === 0).map((o) => <option key={o} value={o}>{o.slice(7)}</option>)}</optgroup>
    </select> : null}
  </span>;
}
const without = <T extends object>(o: T, k: keyof T): T => { const x = Object.assign({}, o); delete x[k]; return x; };

function BehaviourTab({ model, readOnly, setModel }: { model: Model; readOnly: boolean; setModel(m: Model): void }) {
  const [sel, setSel] = useState<string>(model.tables[0] ? model.tables[0].name : '');
  const t = model.tables.find((x) => x.name === sel) || model.tables[0];
  if (!t) return <div className="pad"><Empty icon="table">Add tables first.</Empty></div>;
  const ro = readOnly;
  const upd = (p: Partial<Tbl>) => setModel(Object.assign({}, model, { tables: model.tables.map((x) => (x.name === t.name ? Object.assign({}, x, p) : x)) }));
  const drop = (k: keyof Tbl) => setModel(Object.assign({}, model, { tables: model.tables.map((x) => (x.name === t.name ? without(x, k) : x)) }));
  const setCol = (name: string, p: Partial<Col>) => upd({ columns: t.columns.map((c) => { if (c.name !== name) return c; const n: any = Object.assign({}, c, p); Object.keys(p).forEach((k) => { if (n[k] === '' || n[k] === undefined) delete n[k]; }); return n; }) });
  const cols = t.columns.map((c) => c.name);
  const S = t.states; const L = t.ledger; const R = t.rules || [];
  const stateNames = S ? S.states.map((s) => s.name) : [];
  const updS = (p: Partial<States>) => upd({ states: Object.assign({}, S as States, p) });
  const updL = (p: Partial<Ledger>) => upd({ ledger: Object.assign({}, L as Ledger, p) });
  const updR = (i: number, p: Partial<Rule>) => upd({ rules: R.map((r, j) => (j === i ? Object.assign({}, r, p) : r)) });
  const updA = (i: number, k: number, p: Partial<Action>) => updR(i, { actions: R[i].actions.map((a, j) => (j === k ? Object.assign({}, a, p) : a)) });
  const bal = L ? model.tables.find((x) => x.name === L.balance.table) : null;
  const events = useLoad(() => get<{ items: { code: string; name: string }[] }>('/events').then((r) => r.items).catch(() => []), []);
  const acts = useLoad(() => get<{ items: { code: string; name: string; inputArgs?: { name: string }[] }[] }>('/activities').then((r) => r.items).catch(() => []), []);
  const perms = useLoad(() => get<{ items: { code: string; description?: string }[] }>('/permissions').then((r) => r.items).catch(() => []), []);
  const roles = useLoad(() => get<{ items: { code: string }[] }>('/roles').then((r) => r.items.map((x) => x.code)).catch(() => [] as string[]), []);
  const users = useLoad(() => get<{ items: { username: string }[] }>('/users').then((r) => r.items.map((x) => x.username)).catch(() => [] as string[]), []);
  const rowFields: ExprField[] = t.columns.map((c) => ({ path: c.name, label: c.name, type: fieldType(c) }));
  const userField: ExprField = { path: 'user', label: 'user (who makes the change)', type: 'text' };
  const valueFields = rowFields.concat([userField]);
  const ruleFields = valueFields.concat(t.columns.map((c) => ({ path: 'old.' + c.name, label: c.name + ' before the change', type: fieldType(c) })), S ? [{ path: 'transition', label: 'transition', type: 'text' }] : []);
  // Lines of this table (a rule action can run once per line: line.<column>) and the rows an action reads first.
  const lineTables = model.tables.filter((x) => x.childOf && x.childOf.table === t.name);
  const actionFields = (a: Action): ExprField[] => {
    const en = typeof a.each === 'object' ? a.each.table : a.each;
    const lt = en ? model.tables.find((x) => x.name === en) : undefined;
    const lf = lt ? lt.columns.map((c) => ({ path: 'line.' + c.name, label: 'line ' + c.name, type: fieldType(c) })) : [];
    const ff = Object.keys(a.fetch || {}).reduce((out: ExprField[], n) => { const ft = model.tables.find((x) => x.name === a.fetch![n].table); return out.concat(ft ? ft.columns.map((c) => ({ path: n + '.' + c.name, label: n + ' ' + c.name, type: fieldType(c) })) : []); }, []);
    return ruleFields.concat(lf, ff);
  };
  const colsOf = (name?: string) => { const x = model.tables.find((y) => y.name === name); return x ? x.columns.map((c) => c.name) : []; };
  const argsOf = (code?: string) => { const a = (acts.data || []).find((x) => x.code === code); return a && a.inputArgs && a.inputArgs.length ? a.inputArgs.map((x) => x.name) : undefined; };
  const pick = (list: { code: string; name?: string }[], cur?: string) => (cur && !list.some((x) => x.code === cur) ? [{ value: cur, label: cur }] : []).concat(list.map((x) => ({ value: x.code, label: x.name && x.name !== x.code ? x.code + ' · ' + x.name : x.code })));
  const count = (x: Tbl) => x.columns.filter((c) => c.formula !== undefined || c.defaultExpr !== undefined || !!c.rollup).length + (x.childOf ? 1 : 0) + (x.checks || []).length + (x.states ? 1 : 0) + (x.ledger ? 1 : 0) + (x.rules || []).length;
  return (
    <div className="behaviour">
      <aside className="behaviour-list">
        {model.tables.map((x) => <div key={x.name} className={'list-row clickable' + (x.name === t.name ? ' sel' : '')} onClick={() => setSel(x.name)}><Icon name="table" size={13} />{x.name}<span className="grow" />{count(x) ? <small className="badge">{count(x)}</small> : null}</div>)}
      </aside>
      <div className="pad scroll grow">
        <p className="dim small">Eagle Engine enforces what you declare here on every change to <b>app_{t.name}</b>, from applications, offline devices, scripts, activities and the data browser, once the model is applied. Build values and conditions from blocks: the table's columns, the user, numbers, texts, calculations and functions such as round, today, days between and add days (⋯ on a block changes it).</p>
        <Panel title="Computed values" icon="code">
          <table className="grid-table edit"><thead><tr><th>Column</th><th>Formula (computed on every save; read-only)</th><th>Default when empty (on insert)</th><th>Number or copy (on insert)</th></tr></thead>
            <tbody>{t.columns.filter((c) => !c.primary).map((c) => <tr key={c.name}><td className="mono">{c.name}</td>
              <td><ExprInput fields={valueFields} value={c.formula} disabled={ro || !!S && S.column === c.name || !!c.rollup} placeholder={c.rollup ? 'total from lines' : 'none'} onValue={(v) => setCol(c.name, { formula: v || undefined, defaultExpr: v ? undefined : c.defaultExpr })} /></td>
              <td><ExprInput fields={valueFields} value={c.defaultExpr} disabled={ro || c.formula !== undefined || !!c.rollup} placeholder={c.rollup ? 'total from lines' : 'none'} onValue={(v) => setCol(c.name, { defaultExpr: v || undefined })} /></td>
              <td><ValueSource c={c} t={t} model={model} ro={ro} setCol={setCol} /></td></tr>)}</tbody></table>
        </Panel>
        <LinesPanel model={model} t={t} ro={ro} setModel={setModel} upd={upd} drop={drop} setCol={setCol} />
        <Panel title={'Checks (' + (t.checks || []).length + ')'} icon="checkCircle" actions={!ro ? <Btn small icon="plus" onClick={() => upd({ checks: (t.checks || []).concat([{ expr: '', message: '' }]) })}>Add check</Btn> : null}>
          <table className="grid-table edit"><thead><tr><th>Every saved row must pass</th><th>Message when it does not</th><th /></tr></thead>
            <tbody>{(t.checks || []).map((k, i) => <tr key={i}>
              <td><ExprInput fields={valueFields} condition value={k.expr} disabled={ro} placeholder="not set" onValue={(v) => upd({ checks: (t.checks || []).map((x, j) => (j === i ? Object.assign({}, x, { expr: v }) : x)) })} /></td>
              <td><Input value={k.message || ''} disabled={ro} onValue={(v) => upd({ checks: (t.checks || []).map((x, j) => (j === i ? Object.assign({}, x, { message: v }) : x)) })} /></td>
              <td>{!ro ? <button className="x" onClick={() => { const c = (t.checks || []).filter((_, j) => j !== i); if (c.length) upd({ checks: c }); else drop('checks'); }}><Icon name="trash" size={12} /></button> : null}</td></tr>)}
              {!(t.checks || []).length ? <tr><td colSpan={3} className="dim">No checks.</td></tr> : null}</tbody></table>
        </Panel>
        <Panel title="States" icon="flow" actions={<Toggle value={!!S} disabled={ro || !!L} onValue={(v) => { if (!v) drop('states'); else { const c = t.columns.find((x) => x.type === 'varchar' && !x.primary); upd({ states: { column: c ? c.name : '', initial: 'draft', states: [{ name: 'draft', label: 'Draft' }, { name: 'done', label: 'Done', locked: true }], transitions: [{ name: 'finish', label: 'Finish', from: ['draft'], to: 'done' }] } }); } }} />}>
          {S ? <>
            <div className="form-grid">
              <Field label="State column" hint="a text (varchar) column; it changes only through transitions"><Select value={S.column} disabled={ro} onValue={(v) => updS({ column: v })} options={t.columns.filter((c) => c.type === 'varchar' && !c.primary).map((c) => c.name)} /></Field>
              <Field label="A new row starts in"><Select value={S.initial} disabled={ro} onValue={(v) => updS({ initial: v })} options={stateNames} /></Field>
            </div>
            <table className="grid-table edit"><thead><tr><th>State</th><th>Label</th><th title="No more changes or deletes in this state">Locked</th><th /></tr></thead>
              <tbody>{S.states.map((s, i) => <tr key={i}>
                <td><Input className="mono" value={s.name} disabled={ro} onValue={(v) => updS({ states: S.states.map((x, j) => (j === i ? Object.assign({}, x, { name: v.toLowerCase().replace(/[^a-z0-9_]/g, '') }) : x)) })} /></td>
                <td><Input value={s.label || ''} disabled={ro} onValue={(v) => updS({ states: S.states.map((x, j) => (j === i ? Object.assign({}, x, { label: v }) : x)) })} /></td>
                <td><input type="checkbox" checked={!!s.locked} disabled={ro} onChange={(e) => updS({ states: S.states.map((x, j) => (j === i ? Object.assign({}, x, { locked: e.target.checked }) : x)) })} /></td>
                <td>{!ro ? <button className="x" onClick={() => updS({ states: S.states.filter((_, j) => j !== i) })}><Icon name="trash" size={12} /></button> : null}</td></tr>)}</tbody></table>
            {!ro ? <Btn small icon="plus" onClick={() => updS({ states: S.states.concat([{ name: 'state' + (S.states.length + 1) }]) })}>Add state</Btn> : null}
            <h4>Transitions</h4>
            <table className="grid-table edit"><thead><tr><th>Name</th><th>Button label</th><th>From</th><th>To</th><th>Permission</th><th>Allowed when</th><th>Sets</th><th /></tr></thead>
              <tbody>{S.transitions.map((x, i) => { const set = (p: Partial<StateTransition>) => updS({ transitions: S.transitions.map((y, j) => (j === i ? Object.assign({}, y, p) : y)) }); return <tr key={i}>
                <td><Input className="mono" value={x.name} disabled={ro} onValue={(v) => set({ name: v.toLowerCase().replace(/[^a-z0-9_]/g, '') })} /></td>
                <td><Input value={x.label || ''} disabled={ro} onValue={(v) => set({ label: v })} /></td>
                <td><div className="chips">{['*'].concat(stateNames).map((n) => <label key={n} className={'chip-check' + (x.from.indexOf(n) >= 0 ? ' on' : '')}><input type="checkbox" disabled={ro} checked={x.from.indexOf(n) >= 0} onChange={(e) => set({ from: e.target.checked ? x.from.concat([n]) : x.from.filter((y) => y !== n) })} />{n === '*' ? 'any' : n}</label>)}</div></td>
                <td><Select value={x.to} disabled={ro} onValue={(v) => set({ to: v })} options={stateNames} /></td>
                <td><Select value={x.permission || ''} disabled={ro} onValue={(v) => set({ permission: v || undefined })} options={[{ value: '', label: '(anyone who may edit)' }].concat(pick(perms.data || [], x.permission))} /></td>
                <td><ExprInput fields={valueFields} condition value={x.guard} disabled={ro} placeholder="always" onValue={(v) => set({ guard: v || undefined })} />{x.guard ? <Input value={x.message || ''} disabled={ro} placeholder="message when not allowed" onValue={(v) => set({ message: v || undefined })} /> : null}</td>
                <td><MapBuilder value={x.set} disabled={ro} fields={valueFields} targets={t.columns.filter((c) => !c.primary && c.name !== S.column).map((c) => c.name)} addLabel="set a column" onValue={(v) => set({ set: v })} /></td>
                <td>{!ro ? <button className="x" onClick={() => updS({ transitions: S.transitions.filter((_, j) => j !== i) })}><Icon name="trash" size={12} /></button> : null}</td></tr>; })}</tbody></table>
            {!ro ? <Btn small icon="plus" onClick={() => updS({ transitions: S.transitions.concat([{ name: 'move' + (S.transitions.length + 1), from: [S.initial], to: S.initial }]) })}>Add transition</Btn> : null}
            <h4 className="amend-head">Amend <Toggle value={!!S.amend} disabled={ro} onValue={(v) => { if (!v) updS({ amend: undefined }); else { const c = stateNames.find((n) => /cancel/.test(n)) || stateNames.filter((n) => n !== S.initial).slice(-1)[0] || S.initial; const ac = t.columns.find((x) => /amended_from|amend/.test(x.name)); updS({ amend: { from: [c], column: ac ? ac.name : undefined } }); } }} /></h4>
            {S.amend ? <div className="amend-cfg">
              <p className="dim small">A document in these states gets an Amend button: Eagle Engine copies it, with its lines, into a new row in the state {S.initial}. A text key gets the next free suffix (SO-7 → SO-7-1).</p>
              <div className="form-grid">
                <Field label="Can be amended in"><div className="chips">{stateNames.map((n) => <label key={n} className={'chip-check' + (S.amend!.from.indexOf(n) >= 0 ? ' on' : '')}><input type="checkbox" disabled={ro} checked={S.amend!.from.indexOf(n) >= 0} onChange={(e) => updS({ amend: Object.assign({}, S.amend!, { from: e.target.checked ? S.amend!.from.concat([n]) : S.amend!.from.filter((y) => y !== n) }) })} />{n}</label>)}</div></Field>
                <Field label="Column that names the original" hint="optional"><Select value={S.amend.column || ''} disabled={ro} onValue={(v) => updS({ amend: Object.assign({}, S.amend!, { column: v || undefined }) })} options={[{ value: '', label: '(none)' }].concat(t.columns.filter((c) => !c.primary && c.formula === undefined && !c.rollup && c.name !== S.column).map((c) => ({ value: c.name, label: c.name })))} /></Field>
                <Field label="Button label"><Input value={S.amend.label || ''} disabled={ro} placeholder="Amend" onValue={(v) => updS({ amend: Object.assign({}, S.amend!, { label: v || undefined }) })} /></Field>
                <Field label="Permission"><Select value={S.amend.permission || ''} disabled={ro} onValue={(v) => updS({ amend: Object.assign({}, S.amend!, { permission: v || undefined }) })} options={[{ value: '', label: '(anyone who may create)' }].concat(pick(perms.data || [], S.amend.permission))} /></Field>
              </div>
            </div> : null}
          </> : <div className="dim">The rows of this table have no life cycle.{L ? ' (A ledger cannot have states.)' : ''}</div>}
        </Panel>
        <PrintPanel model={model} t={t} ro={ro} upd={upd} drop={drop} />
        <Panel title="Ledger" icon="list" actions={<Toggle value={!!L} disabled={ro || !!S} onValue={(v) => { if (!v) drop('ledger'); else { const a = t.columns.find((c) => NUMERIC.indexOf(c.type) >= 0 && !c.primary); upd({ ledger: { amount: a ? a.name : '', balance: { table: '', column: '', keys: [] }, nonNegative: false } }); } }} />}>
          {L ? <>
            <p className="dim small">Each row is a posting: it is never changed or deleted (a correction is another posting), and its amount is added to the balance row of its keys in the same transaction. The balance column can only change through postings.</p>
            <div className="form-grid">
              <Field label="Amount column"><Select value={L.amount} disabled={ro} onValue={(v) => updL({ amount: v })} options={t.columns.filter((c) => NUMERIC.indexOf(c.type) >= 0).map((c) => c.name)} /></Field>
              <Field label="Balance table"><Select value={L.balance.table} disabled={ro} onValue={(v) => updL({ balance: { table: v, column: '', keys: [] } })} options={model.tables.filter((x) => x.name !== t.name).map((x) => x.name)} /></Field>
              <Field label="Balance column"><Select value={L.balance.column} disabled={ro || !bal} onValue={(v) => updL({ balance: Object.assign({}, L.balance, { column: v }) })} options={(bal ? bal.columns.filter((c) => NUMERIC.indexOf(c.type) >= 0) : []).map((c) => c.name)} /></Field>
              <Field label="Refuse a balance below zero"><Toggle value={!!L.nonNegative} disabled={ro} onValue={(v) => updL({ nonNegative: v })} /></Field>
            </div>
            <h4>Keys (posting column → balance column; a primary key or unique index of {L.balance.table || 'the balance table'})</h4>
            {L.balance.keys.map((k, i) => <div key={i} className="rel-add">
              <Select value={k.from} disabled={ro} onValue={(v) => updL({ balance: Object.assign({}, L.balance, { keys: L.balance.keys.map((y, j) => (j === i ? { from: v, to: y.to } : y)) }) })} options={cols} />
              <span>→</span>
              <Select value={k.to} disabled={ro || !bal} onValue={(v) => updL({ balance: Object.assign({}, L.balance, { keys: L.balance.keys.map((y, j) => (j === i ? { from: y.from, to: v } : y)) }) })} options={bal ? bal.columns.map((c) => c.name) : []} />
              {!ro ? <button className="x" onClick={() => updL({ balance: Object.assign({}, L.balance, { keys: L.balance.keys.filter((_, j) => j !== i) }) })}><Icon name="trash" size={12} /></button> : null}
            </div>)}
            {!ro ? <Btn small icon="plus" disabled={!bal} onClick={() => updL({ balance: Object.assign({}, L.balance, { keys: L.balance.keys.concat([{ from: '', to: '' }]) }) })}>Add key</Btn> : null}
          </> : <div className="dim">Not a ledger.</div>}
        </Panel>
        <Panel title={'Rules (' + R.length + ')'} icon="bolt" actions={!ro ? <Btn small icon="plus" onClick={() => upd({ rules: R.concat([{ name: 'Rule ' + (R.length + 1), on: 'insert', actions: [{ type: 'notify', to: [], title: '' }] }]) })}>Add rule</Btn> : null}>
          <p className="dim small">Insert and update actions run in the same transaction as the change (all or nothing). Events, activities and messages follow once the change is saved; activities run as the user who applies the model. Values are built from the row's columns, the row before the change and the user; message texts can include values of the row.</p>
          {R.map((r, i) => <div key={i} className="rule-card">
            <div className="rel-add">
              <Input value={r.name} disabled={ro} onValue={(v) => updR(i, { name: v })} />
              <span>on</span><Select value={r.on} disabled={ro} onValue={(v) => updR(i, { on: v as Rule['on'] })} options={S ? ON : ON.filter((x) => x !== 'transition')} />
              {r.on === 'transition' && S ? <Select value={r.transition || ''} disabled={ro} placeholder="any transition" onValue={(v) => updR(i, { transition: v || undefined })} options={[{ value: '', label: 'any transition' }].concat(S.transitions.map((x) => ({ value: x.name, label: x.name })))} /> : null}
              <span>when</span><ExprInput fields={ruleFields} condition value={r.when} disabled={ro} placeholder="always" onValue={(v) => updR(i, { when: v || undefined })} />
              <span className="grow" />{!ro ? <button className="x" onClick={() => { const n = R.filter((_, j) => j !== i); if (n.length) upd({ rules: n }); else drop('rules'); }}><Icon name="trash" size={12} /></button> : null}
            </div>
            {r.actions.map((a, k) => <div key={k} className="rule-action">
              <Select value={a.type} disabled={ro} onValue={(v) => updA(i, k, { type: v as Action['type'] })} options={ACTIONS} />
              {a.type === 'insert' || a.type === 'update' ? <><Select value={a.table || ''} disabled={ro} placeholder="table" onValue={(v) => updA(i, k, { table: v })} options={model.tables.map((x) => x.name)} />
                <Select value={typeof a.each === 'object' ? '@' + a.each.table : a.each || ''} disabled={ro} onValue={(v) => updA(i, k, { each: !v ? undefined : v.charAt(0) === '@' ? { table: v.slice(1), match: {} } : v })}
                  options={[{ value: '', label: 'once' }].concat(lineTables.map((x) => ({ value: x.name, label: 'for each line of ' + x.name })), model.tables.filter((x) => x.name !== t.name).map((x) => ({ value: '@' + x.name, label: 'for each row of ' + x.name })))} />
                {typeof a.each === 'object' ? <><small className="dim">where</small><MapBuilder value={a.each.match} disabled={ro} fields={ruleFields} targets={colsOf(a.each.table)} addLabel="column"
                  onValue={(v) => updA(i, k, { each: { table: (a.each as { table: string }).table, match: v || {} } })} /></> : null}
                <FetchBuilder value={a.fetch} model={model} disabled={ro} fields={actionFields(a)} onValue={(v) => updA(i, k, { fetch: v })} />
                {a.type === 'update' ? <><small className="dim">the row whose</small><MapBuilder value={a.key} disabled={ro} fields={actionFields(a)} targets={colsOf(a.table)} addLabel="key column" onValue={(v) => updA(i, k, { key: v })} /></> : null}
                <small className="dim">{a.type === 'update' ? 'gets' : 'with'}</small><MapBuilder value={a.values} disabled={ro} fields={actionFields(a)} targets={colsOf(a.table)} addLabel="column" onValue={(v) => updA(i, k, { values: v })} /></> : null}
              {a.type === 'event' ? <><Select value={a.code || ''} disabled={ro} placeholder="business event" onValue={(v) => updA(i, k, { code: v })} options={pick(events.data || [], a.code)} /><MapBuilder value={a.payload} disabled={ro} fields={ruleFields} addLabel="payload field" onValue={(v) => updA(i, k, { payload: v })} /></> : null}
              {a.type === 'activity' ? <><Select value={a.code || ''} disabled={ro} placeholder="activity" onValue={(v) => updA(i, k, { code: v })} options={pick(acts.data || [], a.code)} /><MapBuilder value={a.input} disabled={ro} fields={ruleFields} targets={argsOf(a.code)} addLabel="input" onValue={(v) => updA(i, k, { input: v })} /></> : null}
              {a.type === 'notify' ? <><Recipients value={a.to || []} disabled={ro} cols={cols} roles={roles.data || []} users={users.data || []} onValue={(v) => updA(i, k, { to: v })} /><TemplateBuilder value={a.title || ''} disabled={ro} fields={ruleFields} placeholder="title" onValue={(v) => updA(i, k, { title: v })} /><TemplateBuilder value={a.text || ''} disabled={ro} fields={ruleFields} placeholder="text" onValue={(v) => updA(i, k, { text: v || undefined })} /></> : null}
              {!ro ? <button className="x" onClick={() => updR(i, { actions: r.actions.filter((_, j) => j !== k) })}><Icon name="trash" size={12} /></button> : null}
            </div>)}
            {!ro && r.actions.length < 10 ? <Btn small icon="plus" onClick={() => updR(i, { actions: r.actions.concat([{ type: 'notify', to: [], title: '' }]) })}>Add action</Btn> : null}
          </div>)}
          {!R.length ? <div className="dim">No rules.</div> : null}
        </Panel>
      </div>
    </div>
  );
}
// ---------------------------------------------------------------- documents with lines (ERP child tables) and totals
// A lines table belongs to one document row (an order and its order lines). Eagle Engine saves a document and its lines
// together, keeps totals of the lines on the document, locks the lines with the document and deletes them with it.
const FNS = [{ value: 'sum', label: 'sum of' }, { value: 'count', label: 'number of lines' }, { value: 'min', label: 'smallest' }, { value: 'max', label: 'largest' }, { value: 'avg', label: 'average of' }];
function LinesPanel({ model, t, ro, setModel, upd, drop, setCol }: { model: Model; t: Tbl; ro: boolean; setModel(m: Model): void; upd(p: Partial<Tbl>): void; drop(k: keyof Tbl): void; setCol(name: string, p: Partial<Col>): void }) {
  const P = t.childOf;
  const parent = P ? model.tables.find((x) => x.name === P.table) : undefined;
  const pk = parent ? parent.columns.filter((c) => c.primary) : [];
  const hasRel = !!(P && parent && pk.length === 1 && model.relations.some((r) => r.from.table === t.name && r.from.column === P.column && r.to.table === parent.name && r.to.column === pk[0].name));
  const children = model.tables.filter((x) => x.childOf && x.childOf.table === t.name);
  const candidates = model.tables.filter((x) => x.name !== t.name && !x.childOf && x.columns.filter((c) => c.primary).length === 1);
  const linkCols = t.columns.filter((c) => !c.primary && c.formula === undefined);
  // The link column: the one a relation to the document already uses, else a column named after the document.
  const guessLink = (doc: Tbl) => { const r = model.relations.find((x) => x.from.table === t.name && x.to.table === doc.name); return r ? r.from.column : (linkCols.find((c) => c.name === doc.name + '_id' || c.name === doc.name) || linkCols[0] || { name: '' }).name; };
  const updP = (p: Partial<ChildOf>) => upd({ childOf: Object.assign({}, P as ChildOf, p) });
  const addRelation = () => {
    if (!P || !parent || pk.length !== 1) return;
    const rel: Rel = { id: 'r' + Date.now().toString(36), from: { table: t.name, column: P.column }, to: { table: parent.name, column: pk[0].name } };
    // Give the link column the document key's type so the relation is valid.
    const k = pk[0];
    const tables = model.tables.map((x) => (x.name !== t.name ? x : Object.assign({}, x, { columns: x.columns.map((c) => (c.name !== P.column ? c : Object.assign({}, c, { type: k.type, length: k.length, unsigned: k.unsigned }))) })));
    setModel(Object.assign({}, model, { tables, relations: model.relations.concat([rel]) }));
  };
  const rollCols = t.columns.filter((c) => !!c.rollup);
  const freeNum = t.columns.filter((c) => !c.primary && !c.rollup && c.formula === undefined && c.defaultExpr === undefined && NUMERIC.indexOf(c.type) >= 0);
  // Columns of a lines table a total can use: not its key and not the column that names the document.
  const colsOfT = (name: string) => { const x = model.tables.find((y) => y.name === name); return x ? x.columns.filter((c) => !c.primary && !(x.childOf && x.childOf.column === c.name)) : []; };
  return <Panel title="Document lines" icon="list" actions={<Toggle value={!!P} disabled={ro || !!t.ledger || !!children.length || !candidates.length} onValue={(v) => { if (!v) drop('childOf'); else { const d = candidates[0]; upd({ childOf: { table: d.name, column: guessLink(d), label: 'Lines' } }); } }} />}>
    {P ? <>
      <p className="dim small">Each row of <b>{t.name}</b> is a line of one <b>{P.table || '…'}</b> document. The document's form edits its lines in a grid and saves them with it in one transaction; when the document is in a locked state its lines are locked too, and deleting the document deletes its lines.</p>
      <div className="form-grid">
        <Field label="Lines of the document table"><Select value={P.table} disabled={ro} onValue={(v) => { const d = model.tables.find((x) => x.name === v); updP({ table: v, column: d ? guessLink(d) : P.column }); }} options={candidates.map((x) => x.name)} /></Field>
        <Field label="Column that names the document" hint={parent && pk.length === 1 ? parent.name + '.' + pk[0].name : undefined}><Select value={P.column} disabled={ro} onValue={(v) => updP({ column: v })} options={linkCols.map((c) => c.name)} /></Field>
        <Field label="Title of the lines on the form"><Input value={P.label || ''} disabled={ro} placeholder="Lines" onValue={(v) => updP({ label: v || undefined })} /></Field>
      </div>
      {parent && P.column && !hasRel ? <div className="warn-box"><Icon name="alert" size={13} /> The lines need the relation {t.name}.{P.column} → {parent.name}.{pk[0] ? pk[0].name : '?'}.{!ro ? <Btn small icon="link" onClick={addRelation}>Add the relation</Btn> : null}</div> : null}
    </> : <div className="dim">{children.length ? <>This table is a document: <b>{children.map((x) => x.name).join(', ')}</b> hold its lines.</> : t.ledger ? 'A ledger cannot be the lines of a document.' : 'Not the lines of a document. Turn on to make this table hold the lines of another table (an order and its order lines).'}</div>}
    {children.length ? <>
      <h4>Totals from the lines (kept by Eagle Engine; read-only on the form)</h4>
      <table className="grid-table edit"><thead><tr><th>Column</th><th>Is the</th><th>Lines</th><th>Line column</th><th /></tr></thead>
        <tbody>{rollCols.map((c) => { const R = c.rollup as Rollup; const set = (p: Partial<Rollup>) => { const n: any = Object.assign({}, R, p); if (n.fn === 'count') delete n.column; setCol(c.name, { rollup: n }); }; return <tr key={c.name}>
          <td className="mono">{c.name}</td>
          <td><Select value={R.fn} disabled={ro} onValue={(v) => set({ fn: v as Rollup['fn'], column: v === 'count' ? undefined : R.column || (colsOfT(R.table).find((x) => NUMERIC.indexOf(x.type) >= 0) || { name: '' }).name })} options={FNS} /></td>
          <td><Select value={R.table} disabled={ro} onValue={(v) => set({ table: v, column: R.fn === 'count' ? undefined : '' })} options={children.map((x) => x.name)} /></td>
          <td>{R.fn === 'count' ? <span className="dim">—</span> : <Select value={R.column || ''} disabled={ro} placeholder="column" onValue={(v) => set({ column: v })} options={colsOfT(R.table).filter((x) => R.fn === 'min' || R.fn === 'max' || NUMERIC.indexOf(x.type) >= 0).map((x) => x.name)} />}</td>
          <td>{!ro ? <button className="x" title="No longer a total" onClick={() => setCol(c.name, { rollup: undefined })}><Icon name="trash" size={12} /></button> : null}</td></tr>; })}
          {!rollCols.length ? <tr><td colSpan={5} className="dim">No totals.</td></tr> : null}</tbody></table>
      {!ro ? <div className="rel-add"><Select value="" disabled={!freeNum.length} placeholder={freeNum.length ? '+ total in column…' : 'add a number column for a total'} onValue={(v) => { if (!v) return; const lt = children[0]; const src = colsOfT(lt.name).find((x) => NUMERIC.indexOf(x.type) >= 0); setCol(v, { rollup: src ? { table: lt.name, fn: 'sum', column: src.name } : { table: lt.name, fn: 'count' } }); }} options={[{ value: '', label: freeNum.length ? '+ total in column…' : 'add a number column for a total' }].concat(freeNum.map((c) => ({ value: c.name, label: c.name })))} /></div> : null}
    </> : null}
  </Panel>;
}
// ---------------------------------------------------------------- numbers and fetched values of a column
// A new row gets the next number of the column's sequence (SO-00001), or a value copied from the row a reference
// column points to (ERPNext fetch from: a line's rate from its item's price).
function ValueSource({ c, t, model, ro, setCol }: { c: Col; t: Tbl; model: Model; ro: boolean; setCol(name: string, p: Partial<Col>): void }) {
  const refs = model.relations.filter((r) => r.from.table === t.name && r.from.column !== c.name);
  const mode = c.sequence ? 'sequence' : c.fetchFrom ? 'fetch' : '';
  const blocked = c.primary || c.formula !== undefined || !!c.rollup;
  const opts = [{ value: '', label: 'as entered' }].concat(c.type === 'varchar' && c.defaultExpr === undefined ? [{ value: 'sequence', label: 'next number' }] : [], refs.length ? [{ value: 'fetch', label: 'copied from' }] : []);
  const target = (via?: string) => { const r = refs.find((x) => x.from.column === via); return r ? model.tables.find((x) => x.name === r.to.table) : undefined; };
  const Q = c.sequence || {}; const F = c.fetchFrom;
  return <span className="value-source">
    <Select value={mode} disabled={ro || blocked} onValue={(v) => setCol(c.name, v === 'sequence' ? { sequence: { prefix: c.name.slice(0, 3).toUpperCase() + '-', pad: 5 }, fetchFrom: undefined } : v === 'fetch' ? { fetchFrom: { column: refs[0].from.column, field: '' }, sequence: undefined } : { sequence: undefined, fetchFrom: undefined })} options={opts} />
    {mode === 'sequence' ? <><Input value={Q.prefix || ''} disabled={ro} placeholder="prefix" onValue={(v) => setCol(c.name, { sequence: Object.assign({}, Q, { prefix: v || undefined }) })} />
      <Select value={String(Q.pad || 0)} disabled={ro} onValue={(v) => setCol(c.name, { sequence: Object.assign({}, Q, { pad: Number(v) || undefined }) })} options={['0', '3', '4', '5', '6'].map((n) => ({ value: n, label: n === '0' ? 'no zeros' : n + ' digits' }))} />
      <Select value={Q.period || ''} disabled={ro} onValue={(v) => setCol(c.name, { sequence: Object.assign({}, Q, { period: v || undefined }) })} options={[{ value: '', label: 'never restarts' }, { value: 'year', label: 'per year' }, { value: 'month', label: 'per month' }, { value: 'day', label: 'per day' }]} />
      <small className="dim mono">{(Q.prefix || '') + (Q.period === 'year' ? '2026-' : Q.period === 'month' ? '202612-' : Q.period === 'day' ? '20261214-' : '') + (Q.pad ? new Array(Q.pad).join('0') + '1' : '1')}</small></> : null}
    {mode === 'fetch' && F ? <><Select value={F.column} disabled={ro} onValue={(v) => setCol(c.name, { fetchFrom: { column: v, field: '' } })} options={refs.map((r) => ({ value: r.from.column, label: r.from.column + ' → ' + r.to.table }))} />
      <Select value={F.field} disabled={ro} placeholder="column" onValue={(v) => setCol(c.name, { fetchFrom: { column: F.column, field: v } })} options={(target(F.column) || { columns: [] as Col[] }).columns.map((x) => x.name)} /></> : null}
  </span>;
}
// Rows a rule action reads before it runs: name -> { table, key }, used as name.<column> in its values.
function FetchBuilder({ value, model, disabled, fields, onValue }: { value?: Record<string, { table: string; key: Record<string, string> }>; model: Model; disabled?: boolean; fields: ExprField[]; onValue(v: Record<string, { table: string; key: Record<string, string> }> | undefined): void }) {
  const names = Object.keys(value || {});
  const put = (n: string, x: { table: string; key: Record<string, string> } | null, rename?: string) => {
    const o: Record<string, { table: string; key: Record<string, string> }> = {};
    names.forEach((k) => { if (k === n) { if (x) o[rename || k] = x; } else o[k] = value![k]; });
    if (!names.length || names.indexOf(n) < 0) { if (x) o[n] = x; }
    onValue(Object.keys(o).length ? o : undefined);
  };
  const keysOf = (table: string) => { const x = model.tables.find((y) => y.name === table); return x ? x.columns.map((c) => c.name) : []; };
  return <span className="xb-tpl fetch-builder">
    {names.map((n) => { const F = value![n]; return <span key={n} className="fetch-row"><small className="dim">read</small>
      <Input className="mono" value={n} disabled={disabled} onValue={(v) => { const nn = v.toLowerCase().replace(/[^a-z0-9_]/g, ''); if (nn && nn !== n && names.indexOf(nn) < 0) put(n, F, nn); }} />
      <small className="dim">from</small><Select value={F.table} disabled={disabled} onValue={(v) => put(n, { table: v, key: {} })} options={model.tables.map((x) => x.name)} />
      <small className="dim">where</small><MapBuilder value={F.key} disabled={disabled} fields={fields} targets={keysOf(F.table)} addLabel="key column" onValue={(v) => put(n, { table: F.table, key: v || {} })} />
      {!disabled ? <button className="x" onClick={() => put(n, null)}><Icon name="trash" size={12} /></button> : null}</span>; })}
    {!disabled && names.length < 3 ? <button className="xb-add-btn" onClick={() => { let i = 1; while (names.indexOf('row' + i) >= 0) i++; put('row' + i, { table: model.tables[0] ? model.tables[0].name : '', key: {} }); }}>+ read a row</button> : null}
  </span>;
}

// The print layout keeps {column} in its texts; the builder shows them as value blocks ({{ column }} in its own text).
const toTpl = (t: string) => t.replace(/\{([a-z][a-z0-9_]*)\}/g, '{{ $1 }}');
const fromTpl = (t: string) => t.replace(/\{\{\s*([a-z][a-z0-9_]*)\s*\}\}/g, '{$1}');

// ---------------------------------------------------------------- print layout of a document (ERPNext print format)
// Which fields head the page, which columns of each lines table are printed, the totals, a title and a note; the
// preview uses sample values. Without a layout a document prints with one made from its columns.
function Chips({ all, value, disabled, onValue }: { all: string[]; value: string[]; disabled?: boolean; onValue(v: string[]): void }) {
  return <div className="chips">{all.map((n) => <label key={n} className={'chip-check' + (value.indexOf(n) >= 0 ? ' on' : '')}><input type="checkbox" disabled={disabled} checked={value.indexOf(n) >= 0}
    onChange={(e) => onValue(all.filter((x) => (x === n ? e.target.checked : value.indexOf(x) >= 0)))} />{n}</label>)}</div>;
}
const sampleOf = (c: Col, i: number) => (c.type === 'enum' ? ((c.values || [])[i % Math.max(1, (c.values || []).length)] || '') : c.type === 'time' ? '08:30:00' : c.type === 'uuid' ? '6f1c2a9e-4b7d-4c3e-9a51-0d2e8f7b3c1' + i : c.type === 'geopoint' ? '31.2304,121.4737' : c.type === 'binary' || c.type === 'file' || c.type === 'signature' ? '' : NUMERIC.indexOf(c.type) >= 0 ? (c.type === 'decimal' ? (12.5 * (i + 1)).toFixed(c.scale === undefined ? 2 : c.scale) : (i + 1) * 3) : c.type === 'date' ? '2026-12-14' : c.type === 'datetime' ? '2026-12-14T09:30:00' : c.type === 'boolean' ? 1 : c.name.toUpperCase() + (i ? '-' + (i + 1) : ''));
const sampleRow = (cols: Col[], i: number) => cols.reduce((r: any, c) => { r[c.name] = sampleOf(c, i); return r; }, {});
function PrintPanel({ model, t, ro, upd, drop }: { model: Model; t: Tbl; ro: boolean; upd(p: Partial<Tbl>): void; drop(k: keyof Tbl): void }) {
  const P = t.print;
  const children = model.tables.filter((x) => x.childOf && x.childOf.table === t.name);
  const asPrint = (c: Col) => ({ name: c.name, type: c.type, label: c.label, primary: c.primary, autoIncrement: c.autoIncrement, columnType: c.type === 'decimal' ? 'decimal(' + (c.precision || 18) + ',' + (c.scale === undefined ? 2 : c.scale) + ')' : undefined });
  const input = { layout: P || null, table: t.name, tableLabel: t.label, columns: t.columns.map(asPrint), row: sampleRow(t.columns, 0), totals: t.columns.filter((c) => !!c.rollup).map((c) => c.name),
    lines: children.map((x) => ({ table: x.name, column: x.childOf!.column, label: x.childOf!.label, columns: x.columns.map(asPrint), rows: [sampleRow(x.columns, 0), sampleRow(x.columns, 1)] })),
    state: t.states ? { label: (t.states.states.find((s) => s.name === t.states!.initial) || { label: t.states.initial }).label || t.states.initial } : null, brand: 'Company', printedBy: 'user' };
  const eff = effectiveLayout(input);
  const docFields: ExprField[] = t.columns.map((c) => ({ path: c.name, label: c.label || c.name, type: 'any' } as ExprField));
  const updP = (p: Partial<PrintLayout>) => { const n: any = Object.assign({}, P || {}, p); Object.keys(n).forEach((k) => { if (n[k] === undefined || n[k] === '') delete n[k]; }); upd({ print: n }); };
  const [show, setShow] = useState(false);
  if (!children.length && !P) return <Panel title="Print layout" icon="report" actions={<Toggle value={false} disabled={ro} onValue={() => upd({ print: { title: eff.title } })} />}><div className="dim">Documents with lines print with a layout made from their columns. Turn on to design how rows of this table print.</div></Panel>;
  return <Panel title="Print layout" icon="report" actions={<><Btn small icon="eye" onClick={() => setShow(!show)}>{show ? 'Hide preview' : 'Preview'}</Btn><Toggle value={!!P} disabled={ro} onValue={(v) => { if (!v) drop('print'); else upd({ print: { title: eff.title } }); }} /></>}>
    {!P ? <p className="dim small">Printed with a layout made from the columns: every field on top, the lines with their columns, the totals kept from the lines. Turn on to choose.</p> : <>
      <div className="form-grid">
        <Field label="Title" hint="+ value prints the document's value"><TemplateBuilder value={toTpl(P.title || '')} fields={docFields} disabled={ro} placeholder={eff.title} onValue={(v) => updP({ title: fromTpl(v) })} /></Field>
        <Field label="Page size"><Select value={P.size || 'A4'} disabled={ro} onValue={(v) => updP({ size: v === 'A4' ? undefined : v })} options={PRINT_SIZES} /></Field>
      </div>
      <h4>Fields at the top</h4>
      <Chips all={t.columns.map((c) => c.name)} value={P.fields || eff.fields} disabled={ro} onValue={(v) => updP({ fields: v })} />
      {children.map((x) => <React.Fragment key={x.name}><h4>Columns of {x.childOf!.label || x.name}</h4>
        <Chips all={x.columns.filter((c) => c.name !== x.childOf!.column).map((c) => c.name)} value={(P.columns && P.columns[x.name]) || eff.columns[x.name] || []} disabled={ro}
          onValue={(v) => updP({ columns: Object.assign({}, P.columns || {}, { [x.name]: v }) })} /></React.Fragment>)}
      <h4>Totals</h4>
      <Chips all={t.columns.filter((c) => NUMERIC.indexOf(c.type) >= 0 && !c.primary).map((c) => c.name)} value={P.totals || eff.totals} disabled={ro} onValue={(v) => updP({ totals: v })} />
      <Field label="Note at the bottom" hint="+ value prints the document's value"><TemplateBuilder value={toTpl(P.note || '')} fields={docFields} disabled={ro} onValue={(v) => updP({ note: fromTpl(v) })} /></Field>
    </>}
    {show ? <iframe className="print-preview" title="Print preview" srcDoc={documentHtml(input)} /> : null}
  </Panel>;
}
interface TableInfo { name: string; table: string; label: string; approxRows: number }
interface Described { name: string; columns: { name: string; type: string; columnType: string; nullable: boolean; primary: boolean; autoIncrement: boolean; label: string; semantic?: string }[]; primaryKey: string[] }
const isBlob = (c: { type: string }) => /blob$|binary$/.test(c.type);
const b64Size = (v: any) => (typeof v === 'string' && v ? Math.floor(v.replace(/=+$/, '').length * 3 / 4) : 0);
const byteText = (n: number) => (n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB');

export function DataBrowser({ tables, initialTable }: { tables?: string[]; initialTable?: string }) {
  const ws = useWs();
  const list = useLoad(() => get<{ items: TableInfo[] }>('/data/tables'), []);
  const [table, setTable] = useState<string>(initialTable || '');
  const [desc, setDesc] = useState<Described | null>(null);
  const [rows, setRows] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [order, setOrder] = useState<{ by: string; desc: boolean } | null>(null);
  const [filter, setFilter] = useState<{ column: string; op: string; value: string }>({ column: '', op: 'eq', value: '' });
  const [edit, setEdit] = useState<null | { row: any | null }>(null);
  const [err, setErr] = useState<string | null>(null);
  const [n, setN] = useState(0);
  const size = 50;
  const items = (list.data ? list.data.items : []).filter((t) => !tables || tables.indexOf(t.name) >= 0);
  useEffect(() => { if (!table && items.length) setTable(items[0].name); }, [items.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (table) get<Described>('/data/tables/' + table).then(setDesc).catch((e) => setErr(e.message)); }, [table]);
  useEffect(() => {
    if (!table) return;
    const q = ['limit=' + size, 'offset=' + page * size];
    if (order) q.push('orderBy=' + encodeURIComponent(order.by), 'desc=' + (order.desc ? '1' : '0'));
    if (filter.column && (filter.value !== '' || filter.op === 'null' || filter.op === 'notnull')) q.push('filters=' + encodeURIComponent(JSON.stringify([{ column: filter.column, op: filter.op, value: filter.op === 'like' ? '%' + filter.value + '%' : filter.value }])));
    get<any>('/data/tables/' + table + '/rows?' + q.join('&')).then((r) => { setRows(r.items); setTotal(r.total); setErr(null); }).catch((e) => setErr(e.message));
  }, [table, page, order, n]); // eslint-disable-line react-hooks/exhaustive-deps
  const manage = ws.can('database.manage');
  const keyOf = (r: any) => { const k: any = {}; (desc ? desc.primaryKey : []).forEach((c) => { k[c] = r[c]; }); return k; };
  const exportCsv = () => {
    if (!desc) return;
    const cols = desc.columns.map((c) => c.name);
    const q = (v: any) => csvCell(fmtValue(v));
    download(table + '.csv', cols.join(',') + '\n' + rows.map((r) => cols.map((c) => q(r[c])).join(',')).join('\n'), [{ name: 'CSV', extensions: ['csv'] }]);
  };
  if (list.error) return <div className="pad"><ErrorBox error={list.error} /></div>;
  return (
    <div className="data-browser">
      <aside className="table-list">
        <h5>BizDB tables</h5>
        {items.map((t) => <button key={t.name} className={t.name === table ? 'on' : ''} onClick={() => { setTable(t.name); setPage(0); setOrder(null); setFilter({ column: '', op: 'eq', value: '' }); }}><Icon name="table" size={14} />{t.name}<small>~{t.approxRows}</small></button>)}
        {list.data && !items.length ? <div className="dim small pad">No business tables yet. Apply a data model to create them.</div> : null}
      </aside>
      <div className="table-view">
        {table ? (
          <>
            <div className="row gap toolbar-row">
              <b>app_{table}</b><span className="dim">{total} row(s)</span><span className="grow" />
              <Select value={filter.column} onValue={(v) => setFilter(Object.assign({}, filter, { column: v }))} placeholder="filter column" options={(desc ? desc.columns : []).map((c) => c.name)} />
              <Select value={filter.op} onValue={(v) => setFilter(Object.assign({}, filter, { op: v }))} options={[{ value: 'eq', label: '=' }, { value: 'ne', label: '≠' }, { value: 'gt', label: '>' }, { value: 'lt', label: '<' }, { value: 'like', label: 'contains' }, { value: 'null', label: 'is empty' }, { value: 'notnull', label: 'is not empty' }]} />
              <Input value={filter.value} onValue={(v) => setFilter(Object.assign({}, filter, { value: v }))} placeholder="value" onKeyDown={(e) => { if (e.key === 'Enter') { setPage(0); setN(n + 1); } }} />
              <Btn small icon="filter" onClick={() => { setPage(0); setN(n + 1); }}>Apply</Btn>
              <Btn small icon="refresh" onClick={() => setN(n + 1)} />
              <Btn small icon="download" onClick={exportCsv}>CSV</Btn>
              <Btn small kind="primary" icon="plus" disabled={!manage} onClick={() => setEdit({ row: null })}>New row</Btn>
            </div>
            {err ? <ErrorBox error={err} /> : null}
            <div className="tbl-scroll">
              <table className="grid-table hover data">
                <thead><tr>{(desc ? desc.columns : []).map((c) => <th key={c.name} className="clickable" onClick={() => setOrder({ by: c.name, desc: order && order.by === c.name ? !order.desc : false })}>{c.primary ? <Icon name="key" size={11} className="c-yellow" /> : null}{c.name}{order && order.by === c.name ? (order.desc ? ' ↓' : ' ↑') : ''}<small>{c.columnType}</small></th>)}<th /></tr></thead>
                <tbody>{rows.map((r, i) => (
                  <tr key={i} onDoubleClick={() => manage && setEdit({ row: r })}>{(desc ? desc.columns : []).map((c) => <td key={c.name} className={r[c.name] === null ? 'null' : ''}>{r[c.name] === null ? 'NULL' : isBlob(c) ? byteText(b64Size(r[c.name])) : fmtValue(r[c.name])}</td>)}
                    <td className="nowrap">{manage ? <><button className="x" title="Edit" onClick={() => setEdit({ row: r })}><Icon name="edit" size={12} /></button><button className="x" title="Delete" onClick={async () => {
                      if (!window.confirm('Delete this row from app_' + table + '?')) return;
                      try { await del('/data/tables/' + table + '/rows', { key: keyOf(r) }); ws.log('success', 'Data', 'Row deleted from ' + table); setN(n + 1); } catch (e: any) { ws.toast(errorText(e), 'error'); }
                    }}><Icon name="trash" size={12} /></button></> : null}</td></tr>
                ))}</tbody>
              </table>
            </div>
            <div className="pager"><button disabled={page === 0} onClick={() => setPage(page - 1)}>‹</button><span>{total ? page * size + 1 : 0}-{Math.min(total, (page + 1) * size)} of {total}</span><button disabled={(page + 1) * size >= total} onClick={() => setPage(page + 1)}>›</button></div>
          </>
        ) : <Empty icon="table">Choose a table.</Empty>}
      </div>
      {edit && desc ? <RowEditor desc={desc} row={edit.row} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); setN(n + 1); }} /> : null}
    </div>
  );
}

function RowEditor({ desc, row, onClose, onSaved }: { desc: Described; row: any | null; onClose(): void; onSaved(): void }) {
  const ws = useWs();
  const [v, setV] = useState<any>(() => { const o: any = {}; desc.columns.forEach((c) => { o[c.name] = row ? (row[c.name] === null ? '' : typeof row[c.name] === 'object' ? JSON.stringify(row[c.name]) : String(row[c.name])) : ''; }); return o; });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      const values: any = {};
      desc.columns.forEach((c) => {
        if (row && c.primary) return;
        if (!row && (c.autoIncrement || c.semantic === 'uuid') && v[c.name] === '') return;
        let x: any = v[c.name];
        if (x === '' && c.nullable) x = null;
        else if (['int', 'bigint', 'decimal', 'double', 'float', 'tinyint', 'smallint'].indexOf(c.type) >= 0 && x !== '') x = Number(x);
        if (row && String(row[c.name] === null ? '' : row[c.name]) === v[c.name]) return;
        values[c.name] = x;
      });
      if (row) { const key: any = {}; desc.primaryKey.forEach((k) => { key[k] = row[k]; }); if (Object.keys(values).length) await put('/data/tables/' + desc.name + '/rows', { key, values }); }
      else await post('/data/tables/' + desc.name + '/rows', { values });
      ws.log('success', 'Data', (row ? 'Row updated in ' : 'Row added to ') + desc.name);
      onSaved();
    } catch (e: any) { setErr(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={(row ? 'Edit row in ' : 'New row in ') + 'app_' + desc.name} icon="edit" onClose={onClose} footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" busy={busy} onClick={submit}>Save</Btn></>}>
      <div className="form-grid">
        {desc.columns.map((c) => (
          <Field key={c.name} label={c.name + (c.primary ? ' (key)' : '') + (c.nullable ? '' : ' *')} hint={(c.semantic || c.columnType) + (c.autoIncrement ? ' · automatic' : '') + (c.label ? ' · ' + c.label : '')}>
            {enumValues(c.columnType).length ? <Select value={v[c.name]} onValue={(x) => setV(Object.assign({}, v, { [c.name]: x }))} options={(c.nullable ? [{ value: '', label: '(empty)' }] : []).concat(enumValues(c.columnType).map((x) => ({ value: x, label: x })))} />
              : isBlob(c) ? <span className="row gap"><span className="dim">{byteText(b64Size(v[c.name]))}</span><input type="file" onChange={(e) => { const f = e.target.files && e.target.files[0]; if (!f) return; if (f.size > 2 * 1048576) { setErr('The file is larger than 2 MB'); return; } const rd = new FileReader(); rd.onload = () => { const t = String(rd.result || ''); setV(Object.assign({}, v, { [c.name]: t.slice(t.indexOf(',') + 1) })); }; rd.readAsDataURL(f); }} /></span>
              : c.type === 'tinyint' && /tinyint\(1\)/.test(c.columnType) ? <Toggle value={v[c.name] === '1' || v[c.name] === 'true'} onValue={(b) => setV(Object.assign({}, v, { [c.name]: b ? '1' : '0' }))} disabled={!!row && c.primary} />
              : <Input type={c.type === 'date' ? 'date' : c.type === 'time' ? 'time' : 'text'} step={c.type === 'time' ? 1 : undefined} value={c.type === 'date' && v[c.name] ? String(v[c.name]).slice(0, 10) : v[c.name]} disabled={(!!row && c.primary) || (!row && c.autoIncrement)} placeholder={!row && (c.autoIncrement || c.semantic === 'uuid') ? 'automatic' : c.semantic === 'geopoint' ? 'latitude, longitude' : c.nullable ? 'empty = NULL' : ''} onValue={(x) => setV(Object.assign({}, v, { [c.name]: x }))} />}
          </Field>
        ))}
      </div>
      {err ? <ErrorBox error={err} /> : null}
    </Modal>
  );
}

// A column's default: a value, or for dates and times "when the row is created" (CURRENT_TIMESTAMP).
function DefaultCell({ type, value, onValue, disabled }: { type: string; value: any; onValue(v: any): void; disabled?: boolean }) {
  const v = value === undefined || value === null ? '' : String(value);
  const timed = ['datetime', 'timestamp', 'date'].indexOf(type) >= 0;
  const now = /^CURRENT_TIMESTAMP(\(\))?$/i.test(v);
  const [fixed, setFixed] = useState(!!v && !now);
  if (!timed) return <Input value={v} disabled={disabled} onValue={(x) => onValue(x === '' ? undefined : x)} />;
  const mode = now ? 'now' : fixed || v ? 'value' : '';
  return (
    <span className="row gap">
      <select value={mode} disabled={disabled} onChange={(e) => { const m = e.target.value; setFixed(m === 'value'); onValue(m === 'now' ? 'CURRENT_TIMESTAMP' : undefined); }}>
        <option value="">(none)</option><option value="now">when the row is created</option><option value="value">{type === 'date' ? 'a fixed date' : 'a fixed time'}</option>
      </select>
      {mode === 'value' ? <input type={type === 'date' ? 'date' : 'datetime-local'} disabled={disabled} value={v.replace(' ', 'T').slice(0, type === 'date' ? 10 : 16)} onChange={(e) => onValue(e.target.value ? (type === 'date' ? e.target.value : e.target.value.replace('T', ' ') + ':00') : undefined)} /> : null}
    </span>
  );
}
