// Scene studio: 3D scenes of plants, warehouses, lines and yards built from boxes, cylinders, spheres, floors and labels.
// Objects can be bound to business data (one column of one row, or an aggregate) and take the colour of the threshold
// their value reaches. The preview is the same WebGL renderer the Eagle App Runtime uses (@shared/scene3d), fed by
// BizDB queries; drag a selected object to move it on the floor.
import { useEffect, useRef, useState } from 'react';
import { get, post } from '../api';
import { useWs, useLoad } from '../store';
import { Btn, Field, Input, Select, Toggle, Empty, ErrorBox, uid, PropSection, PropRow, useToolbox } from '../ui';
import { Icon } from '@shared/icons';
import { SceneView, SceneObject, SceneContent, SceneValues, SceneCamera, OBJECT_TYPES, loadSceneValues, valueText, SCENE_CSS } from '@shared/scene3d';
import { DesignerProps } from './index';

const TYPE_ICON: Record<string, string> = { box: 'cube', cylinder: 'db', sphere: 'target', floor: 'grid', label: 'type' };
const TYPE_LABEL: Record<string, string> = { box: 'Box', cylinder: 'Cylinder', sphere: 'Sphere', floor: 'Floor', label: 'Label' };
const AGGS = ['', 'count', 'sum', 'avg', 'min', 'max'];
const AGG_LABEL: Record<string, string> = { '': 'the column of one row', count: 'count', sum: 'sum', avg: 'average', min: 'minimum', max: 'maximum' };
const OPS = [{ value: 'eq', label: '=' }, { value: 'ne', label: '≠' }, { value: 'gt', label: '>' }, { value: 'gte', label: '≥' }, { value: 'lt', label: '<' }, { value: 'lte', label: '≤' }, { value: 'like', label: 'contains' }, { value: 'null', label: 'is empty' }, { value: 'notnull', label: 'is not empty' }];
const SWATCHES = ['#7d8fa6', '#5f8fbf', '#2f8cff', '#22a35b', '#e08a1e', '#c9a227', '#d64545', '#8a5cd6', '#d6dbe3', '#3a4556'];
const DEG = 180 / Math.PI;

function newObject(type: SceneObject['type'], n: number, at: [number, number]): SceneObject {
  const base = { id: uid(type), name: TYPE_LABEL[type] + ' ' + n, x: at[0], y: 0, z: at[1] };
  if (type === 'floor') return Object.assign(base, { type, w: 20, d: 12 });
  if (type === 'label') return Object.assign(base, { type, y: 2, text: 'Label' });
  if (type === 'cylinder') return Object.assign(base, { type, w: 2, h: 3, d: 2 });
  if (type === 'sphere') return Object.assign(base, { type, w: 1.5, h: 1.5, d: 1.5 });
  return Object.assign(base, { type, w: 2, h: 2, d: 2 });
}

export default function SceneDesigner({ res, content, setContent, readOnly, active, register }: DesignerProps) {
  const ws = useWs();
  const scene: SceneContent = content && Array.isArray(content.objects) ? content : { objects: [] };
  const objects = scene.objects;
  const canvas = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const view = useRef<SceneView | null>(null);
  const contentRef = useRef(scene); contentRef.current = scene;
  const [sel, setSel] = useState<string | null>(null);
  const [values, setValues] = useState<SceneValues>({});
  const [err, setErr] = useState<string | null>(null);
  const [cam, setCam] = useState<SceneCamera | null>(null);
  const tables = useLoad(() => (ws.can('database.view') ? get<{ items: { name: string }[] }>('/data/tables') : Promise.resolve({ items: [] })), []);
  const tableNames = (tables.data ? tables.data.items : []).map((t) => t.name);

  const set = (p: Partial<SceneContent>) => setContent(Object.assign({}, contentRef.current, p));
  const setObjects = (o: SceneObject[]) => set({ objects: o });
  const patch = (id: string, p: Partial<SceneObject>) => setObjects(contentRef.current.objects.map((o) => (o.id === id ? Object.assign({}, o, p) : o)));

  // The renderer lives as long as the tab; content changes keep the camera.
  useEffect(() => {
    if (!canvas.current || !overlay.current) return undefined;
    const v = new SceneView(canvas.current, overlay.current, {
      onPick: (id) => setSel(id),
      onMove: readOnly ? undefined : (id, x, z) => patch(id, { x, z }),
      snap: 0.5,
      onCamera: (c) => setCam(Object.assign({}, c))
    });
    if (v.error) setErr(v.error);
    v.setContent(contentRef.current);
    if (!contentRef.current.camera && contentRef.current.objects.length) v.fit();
    view.current = v;
    return () => { v.dispose(); view.current = null; };
  }, [readOnly]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (view.current) view.current.setContent(scene, true); }, [content]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (view.current) view.current.setSelected(sel); }, [sel]);
  useEffect(() => { if (active && view.current) view.current.redraw(); }, [active]);

  // Live values of the bound objects, read from BizDB as the application would.
  const binds = JSON.stringify(objects.filter((o) => o.bind).map((o) => [o.id, o.bind, o.thresholds]));
  const refresh = () => loadSceneValues(contentRef.current, (spec) => post<any>('/data/query', spec)).then((r) => { setValues(r); if (view.current) view.current.setValues(r); }).catch((e) => setErr(e.message));
  useEffect(() => { if (active) refresh(); }, [binds, active]); // eslint-disable-line react-hooks/exhaustive-deps

  const add = (type: SceneObject['type']) => {
    if (readOnly) return;
    const c = view.current ? view.current.camera.target : [0, 0, 0];
    const o = newObject(type, objects.filter((x) => x.type === type).length + 1, [Math.round(c[0]), Math.round(c[2])]);
    setObjects(type === 'floor' ? [o].concat(objects) : objects.concat([o]));
    setSel(o.id);
  };
  const remove = (id: string) => { setObjects(objects.filter((o) => o.id !== id)); setSel(null); };
  const duplicate = (o: SceneObject) => { const c: SceneObject = JSON.parse(JSON.stringify(o)); c.id = uid(o.type); c.name = (o.name || o.type) + ' copy'; c.x = (o.x || 0) + (o.w || 2) + 0.5; setObjects(objects.concat([c])); setSel(c.id); };
  const fit = () => { if (view.current) view.current.fit(); };
  const keepCamera = () => { if (!view.current) return; const c = view.current.camera; set({ camera: { yaw: round(c.yaw, 3), pitch: round(c.pitch, 3), distance: round(c.distance, 2), target: c.target.map((x) => round(x, 2)) as any } }); ws.toast('The current view is where the scene opens'); };

  useEffect(() => { register({ test: fit, preview: refresh }); });
  useEffect(() => { ws.setStatus({ Scene: res.code, Engine: 'WebGL', Objects: String(objects.length), Bound: String(objects.filter((o) => o.bind).length), Camera: cam ? 'yaw ' + round(cam.yaw * DEG, 0) + '° · ' + round(cam.distance, 1) + ' m' : '' }); }, [objects.length, cam]); // eslint-disable-line react-hooks/exhaustive-deps
  useToolbox(() => ({ title: 'Scene Objects', groups: [
    { label: 'Add', items: OBJECT_TYPES.map((t) => ({ icon: TYPE_ICON[t], label: TYPE_LABEL[t], disabled: readOnly, run: () => add(t) })) },
    { label: 'View', items: [{ icon: 'target', label: 'Fit', run: fit }, { icon: 'pin', label: 'Keep view', disabled: readOnly, run: keepCamera }, { icon: 'refresh', label: 'Values', run: refresh }] }
  ] }), [readOnly, objects.length]);

  const o = sel ? objects.find((x) => x.id === sel) || null : null;
  return (
    <div className="split-map scene-studio">
      <style>{SCENE_CSS}</style>
      <div className="side-list">
        <div className="side-head"><b>Objects</b><span className="grow" /><span className="dim small">{objects.length}</span></div>
        {objects.map((x) => (
          <div key={x.id} className={'list-item' + (x.id === sel ? ' sel' : '')} onClick={() => setSel(x.id)}>
            <Icon name={TYPE_ICON[x.type]} size={12} /><span className="grow ellipsis">{x.name || x.id}</span>
            {x.bind ? <span className="dim small" title={x.bind.table + '.' + x.bind.column}>{valueText(x, values[x.id]) || <Icon name="db" size={11} />}</span> : null}
          </div>
        ))}
        {!objects.length ? <Empty icon="cube">Add a floor, then boxes and cylinders for machines, tanks and racks.</Empty> : null}
      </div>
      <div className="map-main">
        <div className="row gap toolbar-row">
          {OBJECT_TYPES.map((t) => <Btn key={t} small icon={TYPE_ICON[t]} disabled={readOnly} onClick={() => add(t)}>{TYPE_LABEL[t]}</Btn>)}
          <span className="grow" />
          <Btn small icon="target" onClick={fit}>Fit</Btn>
          <Btn small icon="pin" disabled={readOnly} onClick={keepCamera}>Keep view</Btn>
          <Btn small icon="refresh" onClick={refresh}>Values</Btn>
        </div>
        {err ? <ErrorBox error={err} /> : null}
        <div className="scene-host scene-canvas"><canvas ref={canvas} /><div ref={overlay} className="scene-overlay" /></div>
        <div className="map-foot dim small">Drag to turn · right-drag or Shift-drag to pan · wheel to zoom · click an object to select it{readOnly ? '' : ', then drag it to move it on the floor (0.5 m steps)'}</div>
      </div>
      <div className="side-panel">
        <div className="side-head"><Icon name="sliders" size={14} /><b>Properties</b></div>
        {o ? <ObjectProps o={o} tables={tableNames} readOnly={readOnly} value={values[o.id]} onPatch={(p) => patch(o.id, p)} onDelete={() => remove(o.id)} onDuplicate={() => duplicate(o)} />
          : (
            <>
              <PropSection title="Scene">
                <PropRow label="Background"><input type="color" value={scene.background || '#eef2f7'} disabled={readOnly} onChange={(e) => set({ background: e.target.value })} /></PropRow>
                <PropRow label="Floor grid"><Toggle value={scene.grid !== false} disabled={readOnly} onValue={(v) => set({ grid: v ? undefined : false })} /></PropRow>
                {scene.grid !== false ? <>
                  <PropRow label="Grid size (m)"><Input type="number" value={(scene.grid && scene.grid.size) || 60} disabled={readOnly} onValue={(v) => set({ grid: { size: clamp(Number(v), 4, 2000, 60), step: (scene.grid && scene.grid.step) || 2 } })} /></PropRow>
                  <PropRow label="Grid step (m)"><Input type="number" value={(scene.grid && scene.grid.step) || 2} disabled={readOnly} onValue={(v) => set({ grid: { size: (scene.grid && scene.grid.size) || 60, step: clamp(Number(v), 0.5, 100, 2) } })} /></PropRow>
                </> : null}
                <PropRow label="Refresh (s)"><Input type="number" value={scene.refreshSec || ''} placeholder="off" disabled={readOnly} onValue={(v) => set({ refreshSec: v ? clamp(Number(v), 2, 3600, 30) : undefined })} /></PropRow>
                <PropRow label="Opening view"><span className="small">{scene.camera ? 'kept' : 'fits all objects'}</span></PropRow>
                {scene.camera && !readOnly ? <Btn small onClick={() => set({ camera: undefined })}>Fit all instead</Btn> : null}
              </PropSection>
              <p className="dim small pad-s">Bind an object to a table to show a live value on it; thresholds colour it (for example green below 60 °C, orange from 60, red from 80).</p>
            </>
          )}
      </div>
    </div>
  );
}

function ObjectProps({ o, tables, readOnly, value, onPatch, onDelete, onDuplicate }: { o: SceneObject; tables: string[]; readOnly: boolean; value?: { value: any; color?: string | null; error?: string }; onPatch(p: Partial<SceneObject>): void; onDelete(): void; onDuplicate(): void }) {
  const [cols, setCols] = useState<string[]>([]);
  const b = o.bind;
  useEffect(() => { if (b && b.table) get<any>('/data/tables/' + encodeURIComponent(b.table)).then((d) => setCols(d.columns.map((c: any) => c.name))).catch(() => setCols([])); else setCols([]); }, [b && b.table]);
  const setBind = (p: any) => onPatch({ bind: Object.assign({}, b, p) });
  const keyCol = b && b.key ? Object.keys(b.key)[0] || '' : '';
  const ths = o.thresholds || [];
  const numIn = (k: keyof SceneObject, label: string, min?: number) => (
    <Field label={label}><Input type="number" step="0.5" value={(o as any)[k] === undefined ? '' : (o as any)[k]} disabled={readOnly} onValue={(v) => { const n = Number(v); onPatch({ [k]: v === '' || !isFinite(n) ? undefined : min !== undefined ? Math.max(min, n) : n } as any); }} /></Field>
  );
  return (
    <div className="pad-s scene-props">
      <div className="row gap"><Icon name={TYPE_ICON[o.type]} size={14} /><b>{TYPE_LABEL[o.type]}</b><span className="dim small mono">{o.id}</span></div>
      <Field label="Name"><Input value={o.name || ''} disabled={readOnly} onValue={(v) => onPatch({ name: v })} /></Field>
      {o.type === 'label' ? <Field label="Text"><Input value={o.text || ''} disabled={readOnly} onValue={(v) => onPatch({ text: v })} /></Field> : null}
      <div className="form-grid three">{numIn('x', 'X (m)')}{numIn('y', 'Y up (m)')}{numIn('z', 'Z (m)')}</div>
      {o.type !== 'label' ? <div className="form-grid three">{numIn('w', 'Width', 0.05)}{o.type !== 'floor' ? numIn('h', 'Height', 0.05) : null}{numIn('d', 'Depth', 0.05)}</div> : null}
      {o.type !== 'label' ? <>
        <Field label="Turn (°)"><Input type="number" step="15" value={o.rotY ? round(o.rotY * DEG, 1) : 0} disabled={readOnly} onValue={(v) => onPatch({ rotY: Number(v) ? round(Number(v) / DEG, 4) : undefined })} /></Field>
        <Field label="Colour"><div className="row gap wrap">{SWATCHES.map((c) => <span key={c} className={'swatch big' + (o.color === c ? ' on' : '')} style={{ background: c }} onClick={() => !readOnly && onPatch({ color: c })} />)}<input type="color" value={o.color || '#7d8fa6'} disabled={readOnly} onChange={(e) => onPatch({ color: e.target.value })} /></div></Field>
        <Field label="Opacity"><input type="range" min={0.1} max={1} step={0.05} value={o.opacity === undefined ? 1 : o.opacity} disabled={readOnly} onChange={(e) => onPatch({ opacity: Number(e.target.value) >= 1 ? undefined : Number(e.target.value) })} /></Field>
      </> : null}

      <PropSection title="Data binding">
        <Field label="Table"><Select value={(b && b.table) || ''} placeholder="(not bound)" disabled={readOnly} options={tables} onValue={(v) => onPatch({ bind: v ? { table: v, column: '' } : undefined, thresholds: v ? o.thresholds : undefined })} /></Field>
        {b ? <>
          <Field label="Value" hint="Of one row, or an aggregate over the matching rows"><Select value={b.agg || ''} disabled={readOnly} options={AGGS.map((a) => ({ value: a, label: AGG_LABEL[a] }))} onValue={(v) => setBind({ agg: v || undefined, key: v ? undefined : b.key })} /></Field>
          <Field label="Column"><Select value={b.column} placeholder="(column)" disabled={readOnly} options={cols} onValue={(v) => setBind({ column: v })} /></Field>
          {!b.agg ? (
            <div className="form-grid two">
              <Field label="Row where"><Select value={keyCol} placeholder="(column)" disabled={readOnly} options={cols} onValue={(v) => setBind({ key: v ? { [v]: b.key ? (b.key as any)[keyCol] : '' } : undefined })} /></Field>
              <Field label="equals"><Input value={keyCol && b.key ? String((b.key as any)[keyCol]) : ''} disabled={readOnly || !keyCol} onValue={(v) => setBind({ key: { [keyCol]: /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v } })} /></Field>
            </div>
          ) : null}
          <Field label="Filters">
            <div className="filters">
              {(b.filters || []).map((f, i) => (
                <div key={i} className="row gap">
                  <Select value={f.column} options={cols} disabled={readOnly} onValue={(v) => setBind({ filters: (b.filters || []).map((x, j) => (j === i ? Object.assign({}, x, { column: v }) : x)) })} />
                  <Select value={f.op || 'eq'} options={OPS} disabled={readOnly} onValue={(v) => setBind({ filters: (b.filters || []).map((x, j) => (j === i ? Object.assign({}, x, { op: v }) : x)) })} />
                  {f.op === 'null' || f.op === 'notnull' ? null : <Input value={f.value === undefined ? '' : f.value} disabled={readOnly} onValue={(v) => setBind({ filters: (b.filters || []).map((x, j) => (j === i ? Object.assign({}, x, { value: v }) : x)) })} />}
                  {!readOnly ? <button className="icon-btn" title="Remove filter" onClick={() => setBind({ filters: (b.filters || []).filter((_, j) => j !== i) })}><Icon name="x" size={12} /></button> : null}
                </div>
              ))}
              {!readOnly ? <Btn small icon="plus" disabled={!cols.length} onClick={() => setBind({ filters: (b.filters || []).concat([{ column: cols[0], op: 'eq', value: '' }]) })}>Filter</Btn> : null}
            </div>
          </Field>
          <div className="form-grid two">
            <Field label="Label"><Input value={b.label || ''} placeholder={b.column} disabled={readOnly} onValue={(v) => setBind({ label: v || undefined })} /></Field>
            <Field label="Unit"><Input value={b.unit || ''} placeholder="°C, kg, %" disabled={readOnly} onValue={(v) => setBind({ unit: v || undefined })} /></Field>
          </div>
          {o.type !== 'label' ? <Field label="Show the value above it"><Toggle value={o.showValue !== false} disabled={readOnly} onValue={(v) => onPatch({ showValue: v ? undefined : false })} /></Field> : null}
          <div className="scene-now">Now: <b style={{ color: (value && value.color) || undefined }}>{valueText(o, value) || '–'}</b>{value && value.error ? <span className="c-red small"> {value.error}</span> : null}</div>
        </> : <p className="dim small">Not bound: the object keeps its colour.</p>}
      </PropSection>

      {b ? (
        <PropSection title="Thresholds" count={ths.length}>
          {ths.map((t, i) => (
            <div key={i} className="row gap">
              <span className="dim small">from</span>
              <Input type="number" value={t.min} disabled={readOnly} onValue={(v) => onPatch({ thresholds: ths.map((x, j) => (j === i ? { min: Number(v) || 0, color: x.color } : x)) })} />
              <input type="color" value={t.color} disabled={readOnly} onChange={(e) => onPatch({ thresholds: ths.map((x, j) => (j === i ? { min: x.min, color: e.target.value } : x)) })} />
              {!readOnly ? <button className="icon-btn" title="Remove threshold" onClick={() => onPatch({ thresholds: ths.filter((_, j) => j !== i) })}><Icon name="x" size={12} /></button> : null}
            </div>
          ))}
          {!readOnly ? <Btn small icon="plus" onClick={() => onPatch({ thresholds: ths.concat([{ min: ths.length ? ths[ths.length - 1].min + 10 : 0, color: ['#22a35b', '#e08a1e', '#d64545'][Math.min(2, ths.length)] }]) })}>Threshold</Btn> : null}
          <p className="dim small">The object takes the colour of the highest threshold its value reaches.</p>
        </PropSection>
      ) : null}

      {!readOnly ? <div className="row gap"><Btn small icon="copy" onClick={onDuplicate}>Duplicate</Btn><Btn kind="danger" small icon="trash" onClick={onDelete}>Delete</Btn></div> : null}
    </div>
  );
}

function round(n: number, d: number) { const f = Math.pow(10, d); return Math.round(n * f) / f; }
function clamp(n: number, lo: number, hi: number, fb: number) { return isFinite(n) && n ? Math.max(lo, Math.min(hi, n)) : fb; }
