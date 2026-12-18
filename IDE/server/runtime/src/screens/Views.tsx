// Designed screens: forms, UI pages and dashboards (shared interface renderer), reports (shared report generator),
// spreadsheets (shared formula engine), maps (Leaflet on the offline world map, with data layers) and 3D scenes (shared
// WebGL renderer). All read through the application.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { feature } from 'topojson-client';
import world from 'world-atlas/countries-110m.json';
import { InterfaceRuntime } from '@shared/interface';
import { reportQuery, reportHtml, Param } from '@shared/report';
import { computeAll, display, colName } from '@shared/formula';
import { AppSource, Screen } from '../source';
import { SceneView, SceneContent, SceneValues, loadSceneValues, valueText, SCENE_CSS } from '@shared/scene3d';
import { RecordForm } from './Table';
import { Btn, ErrorBox, Empty, Field, fmtCell, saveText, saveBase64 } from '../ui';
import { isOnline, post } from '../conn';

// SRS 6.2: how long a form or dashboard screen takes until its data is shown (no request open for 200 ms after the
// first paint). Reported once per opening to Eagle Engine, where Administer › Performance compares it with the target.
type ISource = ReturnType<AppSource['interfaceSource']>;
function useScreenTiming(kind: string, ref: string, base: ISource): ISource {
  const st = useRef({ t0: 0, pending: 0, calls: 0, last: 0, painted: 0, sent: false });
  const source = useMemo<ISource>(() => {
    const s = st.current;
    const wrap = <T,>(p: Promise<T>): Promise<T> => { if (s.sent) return p; s.pending++; s.calls++; const done = () => { s.pending--; s.last = performance.now(); }; return p.then((v) => { done(); return v; }, (e) => { done(); throw e; }); };
    return { query: (spec) => wrap(base.query(spec)), rows: (t, o) => wrap(base.rows(t, o)), run: (c, i) => wrap(base.run(c, i)) };
  }, [base]);
  useEffect(() => {
    const s = st.current;
    // The requests in flight are not reset: the screen's parts start theirs before this effect runs.
    s.t0 = performance.now(); s.calls = 0; s.last = s.t0; s.painted = 0; s.sent = false;
    const raf = requestAnimationFrame(() => { s.painted = performance.now(); });
    const timer = setInterval(() => {
      const now = performance.now();
      if (s.sent) return;
      // A hidden window may not run animation frames: the first tick after the commit counts as the first paint.
      if (!s.painted) { s.painted = now; return; }
      if (now - s.t0 > 60000) { s.sent = true; clearInterval(timer); return; }
      if (s.pending === 0 && now - Math.max(s.last, s.painted) >= 200) {
        s.sent = true; clearInterval(timer);
        const ms = Math.round(Math.max(s.last, s.painted) - s.t0);
        if (isOnline() && (kind === 'form' || kind === 'dashboard')) post('/performance/samples', { kind, ref, ms }).catch(() => { /* not reported */ });
        (window as any).__eagleScreenTiming = { kind, ref, ms, requests: s.calls };
      }
    }, 50);
    return () => { cancelAnimationFrame(raf); clearInterval(timer); };
  }, [kind, ref]);
  return source;
}

// Fits the designed width to the screen (phones) without changing the design.
function useFit(width: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const el = ref.current; if (!el) return undefined;
    const fit = () => setScale(Math.min(1, (el.clientWidth - 8) / (width || 800)));
    fit();
    const ro = new ResizeObserver(fit); ro.observe(el);
    return () => ro.disconnect();
  }, [width]);
  return { ref, scale };
}

export function InterfaceScreen({ src, screen, version }: { src: AppSource; screen: Screen; version: number }) {
  const res = screen.resource;
  const content = res ? res.content : null;
  const { ref, scale } = useFit(content ? content.width || 800 : 800);
  const base = useMemo(() => src.interfaceSource(), [src]);
  const source = useScreenTiming(screen.type, src.def.code + '/' + (res ? res.code : screen.id), base);
  if (!content) return <Empty icon="form">This screen is not available</Empty>;
  // A responsive page reflows itself to the screen; a fixed page is scaled down to fit.
  if (content.responsive) return <div className="screen" ref={ref}><InterfaceRuntime key={version} content={content} kind={screen.type} source={source} /></div>;
  return (
    <div className="screen fit" ref={ref}>
      <div className="fit-inner" style={{ transform: scale < 1 ? 'scale(' + scale + ')' : undefined, height: scale < 1 ? (content.height || 500) * scale + 60 : undefined }}>
        <InterfaceRuntime key={version} content={content} kind={screen.type} source={source} />
      </div>
    </div>
  );
}

export function ReportScreen({ src, screen, version, brand }: { src: AppSource; screen: Screen; version: number; brand: string }) {
  const res = screen.resource;
  const content = res ? res.content : {};
  const params: Param[] = content.params || [];
  const [pv, setPv] = useState<Record<string, string>>({});
  const [data, setData] = useState<any[] | null>(null);
  const [err, setErr] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const name = res ? res.name : screen.title || '';
  const table = (content.source || {}).table;
  const cols = useMemo(() => { const m = table ? src.meta(table) : null; return m ? m.columns : data && data[0] ? Object.keys(data[0]).map((n) => ({ name: n })) : []; }, [table, data, src]);
  const run = async () => {
    const spec = reportQuery(content, name, pv);
    if (!spec) { setErr('The report has no data source'); return; }
    setBusy(true); setErr(null);
    try { setData((await src.query(spec)).items); } catch (e) { setErr(e); setData(null); } finally { setBusy(false); }
  };
  useEffect(() => { run(); }, [version]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!res) return <Empty icon="report">This report is not available</Empty>;
  const meta = { code: res.code, name, domain: src.def.domain };
  const html = data ? reportHtml(meta, content, data, pv, cols, false, brand) : '';
  const print = () => {
    if (window.eagleShell && window.eagleShell.print) { window.eagleShell.print(reportHtml(meta, content, data, pv, cols, true, brand)); return; }
    const w = frame.current && frame.current.contentWindow; if (w) { w.focus(); w.print(); }
  };
  const excel = async () => {
    setBusy(true); setErr(null);
    try { const r = await src.exportReport({ content, title: name, params: pv, format: 'xlsx' }); await saveBase64(r.name, r.base64, r.mime); }
    catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const csv = () => {
    const rows = data || [];
    const keys = rows[0] ? Object.keys(rows[0]) : [];
    const cell = (v: any) => { const s = fmtCell(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    saveText(res.code + '.csv', '﻿' + keys.map(cell).join(',') + '\n' + rows.map((r) => keys.map((k) => cell(r[k])).join(',')).join('\n'), 'text/csv');
  };
  return (
    <div className="screen report-screen">
      {params.length ? (
        <div className="card params">
          <div className="form-grid">{params.map((p) => (
            <Field key={p.name} label={p.label || p.name}><input type={p.type === 'number' ? 'number' : p.type === 'date' ? 'date' : 'text'} value={pv[p.name] !== undefined ? pv[p.name] : p.default || ''} onChange={(e) => setPv(Object.assign({}, pv, { [p.name]: e.target.value }))} /></Field>
          ))}</div>
        </div>
      ) : null}
      <div className="toolbar">
        <Btn kind="primary" icon="refresh" busy={busy} onClick={run}>Run</Btn>
        <span className="grow" />
        <span className="dim small">{data ? data.length + ' row(s)' : ''}</span>
        <Btn icon="download" disabled={!data} onClick={csv}>CSV</Btn>
        <Btn icon="table" disabled={!data || busy || !isOnline()} title={isOnline() ? undefined : 'Excel files are made by Eagle Engine: connect first'} onClick={excel}>Excel</Btn>
        <Btn icon="file" disabled={!data} onClick={print}>Print</Btn>
      </div>
      <ErrorBox error={err} />
      {data ? <iframe ref={frame} className="report-frame" title={name} sandbox="allow-same-origin allow-modals" srcDoc={html} /> : null}
    </div>
  );
}

// Spreadsheets: the designed sheet with its formulas computed; cells can be changed to try values (not saved).
export function SheetScreen({ screen }: { screen: Screen }) {
  const content = screen.resource ? screen.resource.content : null;
  const [cells, setCells] = useState<Record<string, string>>(() => Object.assign({}, content ? content.cells || {} : {}));
  const [edit, setEdit] = useState<string | null>(null);
  const values = useMemo(() => computeAll(cells), [cells]);
  if (!content) return <Empty icon="grid">This spreadsheet is not available</Empty>;
  const used = Object.keys(cells);
  const maxC = Math.max(content.cols || 0, ...used.map((r) => { const m = /^([A-Z]+)/.exec(r); return m ? m[1].split('').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) : 0; })) || 8;
  const maxR = Math.max(content.rows || 0, ...used.map((r) => Number((/(\d+)$/.exec(r) || [0, 0])[1]))) || 20;
  const widths = content.widths || {};
  return (
    <div className="screen">
      <div className="note info">Changes here are for trying values; they are not saved.</div>
      <div className="tbl-wrap sheet">
        <table className="grid sheet-grid">
          <thead><tr><th />{Array.from({ length: maxC }, (_, c) => <th key={c} style={{ minWidth: widths[colName(c)] || 90 }}>{colName(c)}</th>)}</tr></thead>
          <tbody>{Array.from({ length: maxR }, (_, r) => (
            <tr key={r}><th>{r + 1}</th>{Array.from({ length: maxC }, (_, c) => {
              const ref = colName(c) + (r + 1); const v = values[ref];
              return <td key={c} className={typeof v === 'number' ? 'num' : ''} onClick={() => setEdit(ref)}>
                {edit === ref ? <input autoFocus defaultValue={cells[ref] || ''} onBlur={(e) => { setCells(Object.assign({}, cells, { [ref]: e.target.value })); setEdit(null); }} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setEdit(null); }} /> : display(v === undefined ? null : v)}
              </td>;
            })}</tr>
          ))}</tbody>
        </table>
      </div>
    </div>
  );
}

let worldGeo: any = null;
interface Feature { id: string; type: 'marker' | 'route' | 'zone'; name: string; coords: [number, number][]; color?: string; notes?: string }
interface Layer { id: string; name: string; visible: boolean; color?: string; features: Feature[] }
// A layer of rows with a position (resources/visuals.js): coloured by a column's value, with a popup and the record.
export interface DataLayer { id: string; name?: string; table: string; lat: string; lng: string; label?: string; filters?: any[]; color?: string; colorBy?: string; colors?: Record<string, string>; popup?: string[]; limit?: number }
const PALETTE = ['#1f6fb2', '#e8590c', '#2b8a3e', '#c2255c', '#7048e8', '#e0a800', '#0c8599', '#5c677d'];

// The data layers of a map (designed: content.dataLayers, or the older content.dataSource; user maps: content.layers).
export function dataLayersOf(content: any): DataLayer[] {
  if (Array.isArray(content.dataLayers)) return content.dataLayers;
  if (Array.isArray(content.layers) && content.layers.some((l: any) => l && l.table)) return content.layers;
  const ds = content.dataSource;
  return ds && ds.table && ds.lat && ds.lng ? [{ id: 'data', name: ds.table, table: ds.table, lat: ds.lat, lng: ds.lng, label: ds.name, color: '#e8590c' }] : [];
}

function RecordDialog({ src, table, row, onClose }: { src: AppSource; table: string; row: any; onClose(): void }) {
  const meta = src.meta(table);
  if (!meta) return null;
  return <RecordForm src={src} table={table} meta={meta} row={row} lookups={{}} title={table} onClose={onClose} onSaved={onClose} />;
}

export function MapScreen({ src, screen, version }: { src: AppSource; screen: Screen; version: number }) {
  const content = screen.resource ? screen.resource.content : null;
  return content ? <DataMap src={src} content={content} version={version} /> : <Empty icon="map">This map is not available</Empty>;
}

export function DataMap({ src, content, version }: { src: AppSource; content: any; version: number }) {
  const host = useRef<HTMLDivElement>(null);
  const [err, setErr] = useState<any>(null);
  const [legend, setLegend] = useState<{ layer: string; items: { label: string; color: string; count: number }[] }[]>([]);
  const [open, setOpen] = useState<{ table: string; row: any } | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!content.refreshSec) return undefined;
    const t = setInterval(() => setTick((x) => x + 1), Math.max(5, content.refreshSec) * 1000);
    return () => clearInterval(t);
  }, [content.refreshSec]);
  useEffect(() => {
    if (!host.current) return undefined;
    const m = L.map(host.current, { center: content.center || [31.23, 121.47], zoom: content.zoom || 4, minZoom: content.minZoom || 2, maxZoom: content.maxZoom || 19, worldCopyJump: true, attributionControl: false });
    if (!worldGeo) worldGeo = feature(world as any, (world as any).objects.countries);
    m.getContainer().style.background = '#cfe3f3';
    L.geoJSON(worldGeo, { style: { color: '#9bb3cc', weight: 0.8, fillColor: '#f4f1ea', fillOpacity: 1 }, interactive: false }).addTo(m);
    L.control.scale({ imperial: false }).addTo(m);
    ((content.layers || []) as Layer[]).filter((l) => l && Array.isArray(l.features) && l.visible !== false).forEach((l) => l.features.forEach((f) => {
      const color = f.color || l.color || '#1f6fb2';
      if (!f.coords || !f.coords.length) return;
      const lay = f.type === 'marker' ? L.circleMarker(f.coords[0], { radius: 8, color: '#fff', weight: 2, fillColor: color, fillOpacity: 1 })
        : f.type === 'route' ? L.polyline(f.coords, { color, weight: 3 }) : L.polygon(f.coords, { color, weight: 1.5, fillOpacity: 0.2 });
      lay.bindTooltip(f.name + (f.notes ? ' · ' + f.notes : ''));
      lay.addTo(m);
    }));
    const layers = dataLayersOf(content);
    const overlays: Record<string, L.LayerGroup> = {};
    let alive = true;
    const bounds: L.LatLng[] = [];
    Promise.all(layers.map(async (dl, li) => {
      const meta = src.meta(dl.table);
      const pk = meta ? meta.primaryKey : [];
      const fields = Array.from(new Set([dl.lat, dl.lng].concat(dl.label ? [dl.label] : [], dl.colorBy ? [dl.colorBy] : [], dl.popup || [], meta ? meta.columns.map((c) => c.name) : [])));
      const r = await src.query({ table: dl.table, fields, filters: dl.filters || [], limit: dl.limit || 1000 });
      const group = L.layerGroup();
      const auto: Record<string, string> = {}; const counts: Record<string, number> = {};
      const colourOf = (row: any) => {
        if (!dl.colorBy) return dl.color || PALETTE[li % PALETTE.length];
        const k = String(row[dl.colorBy] === null || row[dl.colorBy] === undefined ? '' : row[dl.colorBy]);
        counts[k] = (counts[k] || 0) + 1;
        if (dl.colors && dl.colors[k]) return dl.colors[k];
        if (!auto[k]) auto[k] = PALETTE[Object.keys(auto).length % PALETTE.length];
        return auto[k];
      };
      r.items.filter((x: any) => x[dl.lat] !== null && x[dl.lng] !== null && isFinite(Number(x[dl.lat])) && isFinite(Number(x[dl.lng]))).forEach((x: any) => {
        const ll = L.latLng(Number(x[dl.lat]), Number(x[dl.lng])); bounds.push(ll);
        const mk = L.circleMarker(ll, { radius: 7, color: '#fff', weight: 2, fillColor: colourOf(x), fillOpacity: 1, className: 'data-marker' });
        const title = dl.label ? fmtCell(x[dl.label]) : dl.name || dl.table;
        mk.bindTooltip(title);
        const box = document.createElement('div'); box.className = 'map-pop';
        const h = document.createElement('b'); h.textContent = title; box.appendChild(h);
        (dl.popup || []).forEach((c) => { const d = document.createElement('div'); d.textContent = c + ': ' + fmtCell(x[c]); box.appendChild(d); });
        if (meta && pk.length && pk.every((k) => x[k] !== undefined)) {
          const b = document.createElement('button'); b.className = 'btn plain map-open'; b.textContent = 'Open';
          b.onclick = () => { m.closePopup(); setOpen({ table: dl.table, row: x }); };
          box.appendChild(b);
        }
        mk.bindPopup(box);
        mk.addTo(group);
      });
      group.addTo(m);
      overlays[(dl.name || dl.table) + ' (' + group.getLayers().length + ')'] = group;
      return { layer: dl.name || dl.table, items: dl.colorBy ? Object.keys(counts).map((k) => ({ label: k || '(empty)', color: (dl.colors && dl.colors[k]) || auto[k], count: counts[k] })) : [{ label: dl.name || dl.table, color: dl.color || PALETTE[li % PALETTE.length], count: group.getLayers().length }] };
    })).then((lg) => {
      if (!alive) return;
      setLegend(lg); setErr(null);
      if (layers.length > 1) L.control.layers(undefined, overlays, { collapsed: false }).addTo(m);
      if (!content.center && bounds.length) m.fitBounds(L.latLngBounds(bounds).pad(0.2), { maxZoom: 14 });
    }).catch((e) => { if (alive) setErr(e); });
    const ro = new ResizeObserver(() => m.invalidateSize()); ro.observe(host.current);
    return () => { alive = false; ro.disconnect(); m.remove(); };
  }, [content, version, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="screen map-screen">
      <ErrorBox error={err} />
      <div ref={host} className="map-host" />
      {legend.some((g) => g.items.length) ? <div className="map-legend">{legend.map((g) => <div key={g.layer}>{legend.length > 1 ? <b>{g.layer}</b> : null}{g.items.map((i) => <span key={i.label}><i style={{ background: i.color }} />{i.label} ({i.count})</span>)}</div>)}</div> : null}
      {open ? <RecordDialog src={src} table={open.table} row={open.row} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

// 3D scenes: the designed objects, coloured and labelled from the data they are bound to; tap an object for its value.
export function SceneScreen({ src, screen, version }: { src: AppSource; screen: Screen; version: number }) {
  const content: SceneContent | null = screen.resource ? screen.resource.content : null;
  const canvas = useRef<HTMLCanvasElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const view = useRef<SceneView | null>(null);
  const [values, setValues] = useState<SceneValues>({});
  const [picked, setPicked] = useState<string | null>(null);
  const [err, setErr] = useState<any>(null);
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState<{ table: string; row: any } | null>(null);
  useEffect(() => {
    if (!content || !canvas.current || !overlay.current) return undefined;
    const v = new SceneView(canvas.current, overlay.current, { onPick: setPicked });
    view.current = v;
    if (v.error) setErr(v.error);
    v.setContent(content);
    if (!content.camera) v.fit();
    return () => { v.dispose(); view.current = null; };
  }, [content]);
  useEffect(() => {
    if (!content) return;
    loadSceneValues(content, (spec) => src.query(spec)).then((r) => { setValues(r); if (view.current) view.current.setValues(r); }).catch(setErr);
  }, [content, version, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!content || !content.refreshSec) return undefined;
    const t = setInterval(() => setTick((x) => x + 1), Math.max(2, content.refreshSec) * 1000);
    return () => clearInterval(t);
  }, [content]);
  if (!content) return <Empty icon="cube">This scene is not available</Empty>;
  const o = picked ? content.objects.find((x) => x.id === picked) : null;
  const v = o ? values[o.id] : undefined;
  const canOpen = !!(o && o.bind && o.bind.key && !o.bind.agg && src.meta(o.bind.table));
  const openRow = async () => {
    if (!o || !o.bind || !o.bind.key) return;
    try {
      const b = o.bind;
      const r = await src.rows(b.table, { filters: Object.keys(b.key!).map((k) => ({ column: k, value: (b.key as any)[k] })), limit: 1 });
      if (r.items[0]) setOpen({ table: b.table, row: r.items[0] }); else setErr('The row is not there any more');
    } catch (e) { setErr(e); }
  };
  return (
    <div className="screen scene-screen">
      <style>{SCENE_CSS}</style>
      <div className="toolbar">
        <Btn icon="fullscreen" onClick={() => view.current && view.current.fit()}>Fit</Btn>
        <Btn icon="refresh" title="Refresh" onClick={() => setTick((x) => x + 1)} />
        <span className="grow" />
        <span className="dim small">Drag to turn · right-drag or Shift to move · wheel or pinch to zoom · tap an object</span>
      </div>
      <ErrorBox error={err} />
      <div className="scene-wrap">
        <div className="scene-host"><canvas ref={canvas} /><div ref={overlay} className="scene-overlay" /></div>
        {o ? (
          <aside className="card scene-info">
            <b>{o.name || o.id}</b>
            {o.bind ? <div className="scene-value" style={{ color: (v && v.color) || undefined }}>{valueText(o, v) || '–'}</div> : null}
            {o.bind ? <div className="dim small">{o.bind.label || (o.bind.agg ? o.bind.agg + '(' + o.bind.column + ')' : o.bind.column)} · {o.bind.table}</div> : <div className="dim small">{o.type}</div>}
            {v && v.error ? <div className="c-red small">{v.error}</div> : null}
            {canOpen ? <Btn icon="file" onClick={openRow}>Open</Btn> : null}
            <Btn kind="ghost" onClick={() => { setPicked(null); if (view.current) view.current.setSelected(null); }}>Close</Btn>
          </aside>
        ) : null}
      </div>
      {open ? <RecordDialog src={src} table={open.table} row={open.row} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}
export default React.memo(InterfaceScreen);
