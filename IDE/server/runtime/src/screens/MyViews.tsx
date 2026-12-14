// Views users make themselves (when the application allows it): dashboards of KPI, chart and table tiles, reports
// (columns, filters, grouping with totals, a chart) and maps of rows with a position. They read only the tables the user
// may read in the application; Eagle Engine checks that again when a view is saved and every time it reads.
import { useEffect, useMemo, useState } from 'react';
import { Icon } from '@shared/icons';
import { BarChart } from '@shared/charts';
import { AppSource, ColInfo, Screen, UserView } from '../source';
import { isOnline } from '../conn';
import { Btn, ErrorBox, Empty, Field, Modal, fmtCell, toast } from '../ui';
import { ReportScreen, DataMap } from './Views';

const NUM = ['int', 'tinyint', 'smallint', 'mediumint', 'bigint', 'decimal', 'float', 'double'];
const AGGS = ['count', 'sum', 'avg', 'min', 'max'];
const OPS: [string, string][] = [['eq', '='], ['ne', '≠'], ['gt', '>'], ['gte', '≥'], ['lt', '<'], ['lte', '≤'], ['like', 'contains'], ['null', 'is empty'], ['notnull', 'is not empty']];
const KIND_ICON: Record<string, string> = { dashboard: 'chart', report: 'report', map: 'map' };
const KIND_LABEL: Record<string, string> = { dashboard: 'Dashboard', report: 'Report', map: 'Map' };
let seq = 0;
const newId = (p: string) => p + Date.now().toString(36) + (seq++);

function useColumns(src: AppSource, table: string) {
  const [cols, setCols] = useState<ColInfo[]>([]);
  useEffect(() => { if (!table) { setCols([]); return; } src.columns(table).then(setCols).catch(() => setCols([])); }, [src, table]);
  return cols;
}

// ---------------------------------------------------------------- the list
export function MyViewsScreen({ src, views, onChanged, onOpen }: { src: AppSource; views: UserView[] | null; onChanged(): void; onOpen(id: number): void }) {
  const [edit, setEdit] = useState<UserView | { kind: string } | null>(null);
  if (!isOnline()) return <Empty icon="wifi">Your own views need a connection to Eagle Engine.</Empty>;
  const mine = (views || []).filter((v) => v.mine);
  const shared = (views || []).filter((v) => !v.mine);
  const row = (v: UserView) => (
    <tr key={v.id} className="clickable" onClick={() => onOpen(v.id)}>
      <td><Icon name={KIND_ICON[v.kind]} size={16} /> {v.name}</td><td>{KIND_LABEL[v.kind]}</td><td>{v.mine ? (v.shared ? 'shared' : 'only me') : 'by ' + v.owner}</td>
    </tr>
  );
  return (
    <div className="screen my-views">
      <div className="toolbar">
        {['dashboard', 'report', 'map'].map((k) => <Btn key={k} kind={k === 'dashboard' ? 'primary' : 'plain'} icon="plus" onClick={() => setEdit({ kind: k })}>{'New ' + KIND_LABEL[k].toLowerCase()}</Btn>)}
      </div>
      {views === null ? <div className="empty"><span className="spin big" /></div> : null}
      {views && !views.length ? <Empty icon="chart">Make your own dashboards, reports and maps from the data of this application.</Empty> : null}
      {mine.length ? <><h3>My views</h3><table className="grid rows"><tbody>{mine.map(row)}</tbody></table></> : null}
      {shared.length ? <><h3>Shared with me</h3><table className="grid rows"><tbody>{shared.map(row)}</tbody></table></> : null}
      {edit ? <ViewEditor src={src} view={edit} onClose={() => setEdit(null)} onSaved={(v) => { setEdit(null); onChanged(); onOpen(v.id); }} /> : null}
    </div>
  );
}

// ---------------------------------------------------------------- showing a view
export function ViewPage({ src, view, version, onChanged, onDeleted }: { src: AppSource; view: UserView; version: number; onChanged(): void; onDeleted(): void }) {
  const [edit, setEdit] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const remove = async () => { try { await src.deleteView(view.id); toast('Deleted', 'ok'); onDeleted(); } catch (e: any) { toast(e.message, 'error'); } };
  const screen: Screen = { id: 'view-' + view.id, type: view.kind, title: view.name, resource: { code: 'VIEW-' + view.id, name: view.name, version: 1, content: view.content } };
  return (
    <div className="screen view-page">
      <div className="toolbar view-bar">
        <span className="dim small">{KIND_LABEL[view.kind]} · {view.mine ? (view.shared ? 'shared with the application\'s users' : 'only you see it') : 'shared by ' + view.owner}</span>
        <span className="grow" />
        {view.mine ? <Btn icon="edit" onClick={() => setEdit(true)}>Edit</Btn> : null}
        {view.mine ? (confirm ? <><Btn kind="danger" icon="trash" onClick={remove}>Delete</Btn><Btn onClick={() => setConfirm(false)}>Keep</Btn></> : <Btn kind="ghost" icon="trash" onClick={() => setConfirm(true)}>Delete</Btn>) : null}
      </div>
      {view.kind === 'report' ? <ReportScreen key={view.updatedAt} src={src} screen={screen} version={version} brand={src.def.branding.company || src.def.title} /> : null}
      {view.kind === 'map' ? <DataMap key={view.updatedAt} src={src} content={view.content} version={version} /> : null}
      {view.kind === 'dashboard' ? <TileDashboard key={view.updatedAt} src={src} content={view.content} version={version} /> : null}
      {edit ? <ViewEditor src={src} view={view} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); onChanged(); }} /> : null}
    </div>
  );
}

// A grid of tiles; each reads one aggregate (KPI), one grouped aggregate (chart) or the first rows (table).
export function TileDashboard({ src, content, version }: { src: AppSource; content: any; version: number }) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!content.refreshSec) return undefined;
    const t = setInterval(() => setTick((x) => x + 1), Math.max(5, content.refreshSec) * 1000);
    return () => clearInterval(t);
  }, [content.refreshSec]);
  return (
    <div className="tile-grid">
      {(content.tiles || []).map((t: any) => <div key={t.id} className={'card tile span-' + (t.span || (t.type === 'kpi' ? 1 : 2))}><Tile src={src} t={t} tick={tick + version} /></div>)}
    </div>
  );
}
function Tile({ src, t, tick }: { src: AppSource; t: any; tick: number }) {
  const [data, setData] = useState<any[] | null>(null);
  const [err, setErr] = useState<any>(null);
  useEffect(() => {
    const agg = t.agg || 'count';
    const spec = t.type === 'table' ? { table: t.table, fields: t.columns && t.columns.length ? t.columns : undefined, filters: t.filters || [], orderBy: t.orderBy || undefined, desc: !!t.desc, limit: t.limit || 10 }
      : { table: t.table, groupBy: t.type === 'chart' ? [t.xField] : [], fields: t.type === 'chart' ? [t.xField] : [], aggregates: [{ fn: agg, column: agg === 'count' ? '*' : t.yField, as: 'value' }], filters: t.filters || [], orderBy: t.type === 'chart' ? t.xField : undefined, limit: 200 };
    src.query(spec).then((r) => { setData(r.items); setErr(null); }).catch(setErr);
  }, [src, JSON.stringify(t), tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const what = (t.agg || 'count') + (t.yField && t.agg !== 'count' ? '(' + t.yField + ')' : '') + ' · ' + t.table;
  return (
    <>
      <div className="tile-title">{t.title || what}</div>
      {err ? <ErrorBox error={err} /> : !data ? <span className="spin" /> : t.type === 'kpi' ? (
        <div className="tile-kpi" style={{ color: t.color || undefined }}>{data[0] ? Number(data[0].value || 0).toLocaleString(undefined, { maximumFractionDigits: 2 }) : '0'}<small className="dim">{t.title ? what : ''}</small></div>
      ) : t.type === 'chart' ? (
        <div className="tile-chart"><BarChart type={t.chart || 'bar'} data={data.map((r) => ({ label: fmtCell(r[t.xField]), value: Number(r.value) || 0 }))} color={t.color} /></div>
      ) : (
        <div className="tbl-wrap"><table className="grid"><thead><tr>{Object.keys(data[0] || {}).map((k) => <th key={k}>{k}</th>)}</tr></thead><tbody>{data.map((r, i) => <tr key={i}>{Object.keys(r).map((k) => <td key={k}>{fmtCell(r[k])}</td>)}</tr>)}</tbody></table></div>
      )}
    </>
  );
}

// ---------------------------------------------------------------- making a view
function TableSelect({ src, value, onValue }: { src: AppSource; value: string; onValue(v: string): void }) {
  return <select value={value} onChange={(e) => onValue(e.target.value)}><option value="">(choose a table)</option>{src.readable().map((t) => <option key={t} value={t}>{t}</option>)}</select>;
}
function ColSelect({ cols, value, onValue, empty, numeric }: { cols: ColInfo[]; value: string; onValue(v: string): void; empty?: string; numeric?: boolean }) {
  return <select value={value || ''} onChange={(e) => onValue(e.target.value)}><option value="">{empty || '(choose)'}</option>{cols.filter((c) => !numeric || NUM.indexOf(c.type) >= 0).map((c) => <option key={c.name} value={c.name}>{c.label || c.name}</option>)}</select>;
}
function Filters({ cols, value, onValue }: { cols: ColInfo[]; value: any[]; onValue(v: any[]): void }) {
  const set = (i: number, p: any) => onValue(value.map((f, j) => (j === i ? Object.assign({}, f, p) : f)));
  return (
    <div className="filters">
      {value.map((f, i) => (
        <div key={i} className="filter-row">
          <ColSelect cols={cols} value={f.column} onValue={(v) => set(i, { column: v })} />
          <select value={f.op || 'eq'} onChange={(e) => set(i, { op: e.target.value })}>{OPS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          {f.op === 'null' || f.op === 'notnull' ? null : <input value={f.value === undefined ? '' : f.value} onChange={(e) => set(i, { value: e.target.value })} placeholder="value" />}
          <button className="icon-btn" aria-label="Remove filter" onClick={() => onValue(value.filter((_, j) => j !== i))}><Icon name="x" size={16} /></button>
        </div>
      ))}
      <Btn kind="ghost" icon="plus" onClick={() => onValue(value.concat([{ column: cols[0] ? cols[0].name : '', op: 'eq', value: '' }]))}>Add filter</Btn>
    </div>
  );
}
const cleanFilters = (f: any[]) => (f || []).filter((x) => x.column).map((x) => (x.op === 'like' ? Object.assign({}, x, { value: String(x.value || '').replace(/^%?/, '%').replace(/%?$/, '%') }) : x));

function emptyContent(kind: string): any {
  if (kind === 'dashboard') return { refreshSec: 60, tiles: [{ id: newId('t'), type: 'kpi', title: '', table: '', agg: 'count', span: 1 }] };
  if (kind === 'map') return { layers: [{ id: newId('l'), name: '', table: '', lat: '', lng: '', popup: [] }] };
  return { source: { table: '', fields: [], filters: [], groupBy: [], aggregates: [], limit: 1000 }, chart: { type: 'none' }, totals: [] };
}

export function ViewEditor({ src, view, onClose, onSaved }: { src: AppSource; view: UserView | { kind: string }; onClose(): void; onSaved(v: UserView): void }) {
  const existing = (view as UserView).id ? view as UserView : null;
  const kind = view.kind;
  const [name, setName] = useState(existing ? existing.name : '');
  const [shared, setShared] = useState(existing ? existing.shared : false);
  const [content, setContent] = useState<any>(() => (existing ? JSON.parse(JSON.stringify(existing.content)) : emptyContent(kind)));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<any>(null);
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      if (!name.trim()) throw new Error('Give the view a name');
      const c = JSON.parse(JSON.stringify(content));
      c.title = name.trim();
      if (kind === 'report') { c.source.filters = cleanFilters(c.source.filters); if (!c.source.groupBy.length) c.source.aggregates = []; }
      if (kind === 'dashboard') c.tiles.forEach((t: any) => { t.filters = cleanFilters(t.filters); });
      if (kind === 'map') c.layers.forEach((l: any) => { l.filters = cleanFilters(l.filters); });
      const v = await src.saveView({ id: existing ? existing.id : undefined, kind, name: name.trim(), content: c, shared });
      toast('Saved', 'ok'); onSaved(v);
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Modal title={(existing ? 'Edit ' : 'New ') + KIND_LABEL[kind].toLowerCase()} onClose={onClose} wide footer={<><span className="grow" /><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" icon="save" busy={busy} onClick={save}>Save</Btn></>}>
      <ErrorBox error={err} />
      <div className="form-grid">
        <Field label="Name"><input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} /></Field>
        {src.def.selfService && src.def.selfService.share ? <Field label="Share with the application's users"><span className="check"><input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} /></span></Field> : null}
      </div>
      {kind === 'report' ? <ReportEditor src={src} c={content} set={setContent} /> : null}
      {kind === 'dashboard' ? <DashboardEditor src={src} c={content} set={setContent} /> : null}
      {kind === 'map' ? <MapEditor src={src} c={content} set={setContent} /> : null}
    </Modal>
  );
}

function ReportEditor({ src, c, set }: { src: AppSource; c: any; set(c: any): void }) {
  const s = c.source;
  const cols = useColumns(src, s.table);
  const upd = (p: any) => set(Object.assign({}, c, { source: Object.assign({}, s, p) }));
  const grouped = s.groupBy && s.groupBy.length > 0;
  const agg = (s.aggregates || [])[0] || { fn: 'count', column: '*', as: 'count_all' };
  const setAgg = (a: any) => { const fn = a.fn; const column = fn === 'count' ? '*' : a.column || ''; upd({ aggregates: [{ fn, column, as: fn + '_' + (column === '*' ? 'all' : column) }] }); };
  const fields: string[] = grouped ? s.groupBy.concat([agg.as]) : s.fields && s.fields.length ? s.fields : cols.map((x) => x.name);
  const numeric = fields.filter((f) => grouped ? f === agg.as : NUM.indexOf((cols.find((x) => x.name === f) || { type: '' }).type) >= 0);
  return (
    <div className="view-editor">
      <div className="form-grid">
        <Field label="Table"><TableSelect src={src} value={s.table} onValue={(v) => set(Object.assign({}, emptyContent('report'), { source: Object.assign({}, emptyContent('report').source, { table: v }) }))} /></Field>
        <Field label="Sort by"><ColSelect cols={cols} value={s.orderBy || ''} onValue={(v) => upd({ orderBy: v || undefined })} empty="(as stored)" /></Field>
        <Field label="Descending"><span className="check"><input type="checkbox" checked={!!s.desc} onChange={(e) => upd({ desc: e.target.checked })} /></span></Field>
      </div>
      {s.table ? <>
        <h4>Group</h4>
        <div className="form-grid">
          <Field label="Group by"><ColSelect cols={cols} value={(s.groupBy || [])[0] || ''} onValue={(v) => { upd({ groupBy: v ? [v] : [], aggregates: v ? [agg] : [] }); }} empty="(no grouping: list the rows)" /></Field>
          {grouped ? <Field label="Value"><select value={agg.fn} onChange={(e) => setAgg({ fn: e.target.value, column: agg.column === '*' ? '' : agg.column })}>{AGGS.map((a) => <option key={a} value={a}>{a}</option>)}</select></Field> : null}
          {grouped && agg.fn !== 'count' ? <Field label="Of"><ColSelect cols={cols} numeric value={agg.column === '*' ? '' : agg.column} onValue={(v) => setAgg({ fn: agg.fn, column: v })} /></Field> : null}
        </div>
        {!grouped ? <>
          <h4>Columns</h4>
          <div className="chips">{cols.map((x) => { const on = (s.fields || []).indexOf(x.name) >= 0; return <label key={x.name} className={'chip' + (on ? ' on' : '')}><input type="checkbox" checked={on} onChange={(e) => upd({ fields: e.target.checked ? (s.fields || []).concat([x.name]) : (s.fields || []).filter((f: string) => f !== x.name) })} />{x.label || x.name}</label>; })}</div>
          <p className="dim small">None chosen: every column.</p>
        </> : null}
        <h4>Filters</h4>
        <Filters cols={cols} value={s.filters || []} onValue={(f) => upd({ filters: f })} />
        <h4>Totals and chart</h4>
        <div className="form-grid">
          <Field label="Totals of"><div className="chips">{numeric.map((f) => { const on = (c.totals || []).indexOf(f) >= 0; return <label key={f} className={'chip' + (on ? ' on' : '')}><input type="checkbox" checked={on} onChange={(e) => set(Object.assign({}, c, { totals: e.target.checked ? (c.totals || []).concat([f]) : (c.totals || []).filter((x: string) => x !== f) }))} />{f}</label>; })}{!numeric.length ? <span className="dim small">no number columns</span> : null}</div></Field>
          <Field label="Chart"><select value={(c.chart || {}).type || 'none'} onChange={(e) => set(Object.assign({}, c, { chart: e.target.value === 'none' ? { type: 'none' } : { type: e.target.value, x: grouped ? s.groupBy[0] : fields[0], y: grouped ? agg.as : numeric[0] } }))}><option value="none">none</option><option value="bar">bar</option><option value="line">line</option><option value="pie">pie</option></select></Field>
        </div>
      </> : null}
    </div>
  );
}

function DashboardEditor({ src, c, set }: { src: AppSource; c: any; set(c: any): void }) {
  const tiles: any[] = c.tiles || [];
  const setTile = (i: number, p: any) => set(Object.assign({}, c, { tiles: tiles.map((t, j) => (j === i ? Object.assign({}, t, p) : t)) }));
  return (
    <div className="view-editor">
      <div className="form-grid">
        <Field label="Refresh every (seconds)"><input type="number" min={5} max={3600} value={c.refreshSec || ''} onChange={(e) => set(Object.assign({}, c, { refreshSec: e.target.value ? Math.max(5, Number(e.target.value)) : undefined }))} /></Field>
      </div>
      {tiles.map((t, i) => <TileEditor key={t.id} src={src} t={t} set={(p) => setTile(i, p)} remove={tiles.length > 1 ? () => set(Object.assign({}, c, { tiles: tiles.filter((_, j) => j !== i) })) : undefined} />)}
      <Btn icon="plus" onClick={() => set(Object.assign({}, c, { tiles: tiles.concat([{ id: newId('t'), type: 'chart', title: '', table: tiles.length ? tiles[tiles.length - 1].table : '', agg: 'count', span: 2 }]) }))}>Add tile</Btn>
    </div>
  );
}
function TileEditor({ src, t, set, remove }: { src: AppSource; t: any; set(p: any): void; remove?(): void }) {
  const cols = useColumns(src, t.table);
  return (
    <fieldset className="tile-editor">
      <legend>{t.title || 'Tile'}{remove ? <button className="icon-btn" aria-label="Remove tile" onClick={remove}><Icon name="trash" size={15} /></button> : null}</legend>
      <div className="form-grid">
        <Field label="Shows"><select value={t.type} onChange={(e) => set({ type: e.target.value, span: e.target.value === 'kpi' ? 1 : 2 })}><option value="kpi">a number (KPI)</option><option value="chart">a chart</option><option value="table">rows</option></select></Field>
        <Field label="Title"><input value={t.title || ''} onChange={(e) => set({ title: e.target.value })} /></Field>
        <Field label="Table"><TableSelect src={src} value={t.table} onValue={(v) => set({ table: v, xField: '', yField: '', filters: [], columns: undefined })} /></Field>
        {t.type !== 'table' ? <Field label="Value"><select value={t.agg || 'count'} onChange={(e) => set({ agg: e.target.value })}>{AGGS.map((a) => <option key={a} value={a}>{a}</option>)}</select></Field> : null}
        {t.type !== 'table' && (t.agg || 'count') !== 'count' ? <Field label="Of"><ColSelect cols={cols} numeric value={t.yField} onValue={(v) => set({ yField: v })} /></Field> : null}
        {t.type === 'chart' ? <Field label="By"><ColSelect cols={cols} value={t.xField} onValue={(v) => set({ xField: v })} /></Field> : null}
        {t.type === 'chart' ? <Field label="Chart"><select value={t.chart || 'bar'} onChange={(e) => set({ chart: e.target.value })}><option value="bar">bar</option><option value="line">line</option><option value="pie">pie</option></select></Field> : null}
        <Field label="Width"><select value={t.span || 1} onChange={(e) => set({ span: Number(e.target.value) })}>{[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n} / 4</option>)}</select></Field>
        <Field label="Colour"><input type="color" value={t.color || '#1f6fb2'} onChange={(e) => set({ color: e.target.value })} /></Field>
      </div>
      <Filters cols={cols} value={t.filters || []} onValue={(f) => set({ filters: f })} />
    </fieldset>
  );
}

function MapEditor({ src, c, set }: { src: AppSource; c: any; set(c: any): void }) {
  const layers: any[] = c.layers || [];
  const setLayer = (i: number, p: any) => set(Object.assign({}, c, { layers: layers.map((l, j) => (j === i ? Object.assign({}, l, p) : l)) }));
  return (
    <div className="view-editor">
      {layers.map((l, i) => <LayerEditor key={l.id} src={src} l={l} set={(p) => setLayer(i, p)} remove={layers.length > 1 ? () => set(Object.assign({}, c, { layers: layers.filter((_, j) => j !== i) })) : undefined} />)}
      <Btn icon="plus" onClick={() => set(Object.assign({}, c, { layers: layers.concat([{ id: newId('l'), name: '', table: '', lat: '', lng: '', popup: [] }]) }))}>Add layer</Btn>
    </div>
  );
}
function LayerEditor({ src, l, set, remove }: { src: AppSource; l: any; set(p: any): void; remove?(): void }) {
  const cols = useColumns(src, l.table);
  const guess = (re: RegExp) => { const c = cols.find((x) => re.test(x.name)); return c ? c.name : ''; };
  useEffect(() => { if (l.table && cols.length && !l.lat && !l.lng) set({ lat: guess(/^(lat|latitude)$/i) || guess(/lat/i), lng: guess(/^(lng|lon|long|longitude)$/i) || guess(/lon|lng/i) }); }, [cols]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <fieldset className="tile-editor">
      <legend>{l.name || l.table || 'Layer'}{remove ? <button className="icon-btn" aria-label="Remove layer" onClick={remove}><Icon name="trash" size={15} /></button> : null}</legend>
      <div className="form-grid">
        <Field label="Name"><input value={l.name || ''} onChange={(e) => set({ name: e.target.value })} /></Field>
        <Field label="Table"><TableSelect src={src} value={l.table} onValue={(v) => set({ table: v, lat: '', lng: '', label: '', colorBy: '', popup: [], filters: [] })} /></Field>
        <Field label="Latitude"><ColSelect cols={cols} numeric value={l.lat} onValue={(v) => set({ lat: v })} /></Field>
        <Field label="Longitude"><ColSelect cols={cols} numeric value={l.lng} onValue={(v) => set({ lng: v })} /></Field>
        <Field label="Name of a point"><ColSelect cols={cols} value={l.label || ''} onValue={(v) => set({ label: v || undefined })} empty="(none)" /></Field>
        <Field label="Colour by"><ColSelect cols={cols} value={l.colorBy || ''} onValue={(v) => set({ colorBy: v || undefined })} empty="(one colour)" /></Field>
        {!l.colorBy ? <Field label="Colour"><input type="color" value={l.color || '#1f6fb2'} onChange={(e) => set({ color: e.target.value })} /></Field> : null}
      </div>
      <div className="chips">{cols.map((x) => { const on = (l.popup || []).indexOf(x.name) >= 0; return <label key={x.name} className={'chip' + (on ? ' on' : '')}><input type="checkbox" checked={on} onChange={(e) => set({ popup: e.target.checked ? (l.popup || []).concat([x.name]) : (l.popup || []).filter((f: string) => f !== x.name) })} />{x.label || x.name}</label>; })}</div>
      <p className="dim small">Ticked columns show when a point is tapped.</p>
      <Filters cols={cols} value={l.filters || []} onValue={(f) => set({ filters: f })} />
    </fieldset>
  );
}

export function useViews(src: AppSource | null) {
  const [views, setViews] = useState<UserView[] | null>(null);
  const [n, setN] = useState(0);
  const enabled = !!(src && src.def.selfService && src.def.selfService.enabled);
  useEffect(() => { if (!src || !enabled || !isOnline()) return; src.views().then(setViews).catch(() => setViews([])); }, [src, enabled, n]);
  return useMemo(() => ({ views, enabled, reload: () => setN((x) => x + 1) }), [views, enabled]);
}
