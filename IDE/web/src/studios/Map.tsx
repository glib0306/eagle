// Geospatial studio: maps of sites, routes and zones on an offline world base map (or a LAN tile server),
// with layers, feature properties, device binding (live status) and GeoJSON import / export.
import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { feature } from 'topojson-client';
import world from 'world-atlas/countries-110m.json';
import { bridge, get, post } from '../api';
import { useWs, useLoad, useTopic } from '../store';
import { Btn, Select, Field, Input, Empty, Toggle, Badge, download, uid, statusClass, Tabs, PropSection, PropRow, useToolbox, fmtTime, ErrorBox } from '../ui';
import { Icon } from '@shared/icons';
import { DesignerProps } from './index';

interface Feature { id: string; type: 'marker' | 'route' | 'zone'; name: string; coords: [number, number][]; color?: string; device?: string; notes?: string }
interface Layer { id: string; name: string; visible: boolean; color?: string; features: Feature[] }
const COLORS = ['#2f8cff', '#22d36b', '#ff8a2b', '#a065ff', '#ff4d5e', '#2ad4e6', '#f5c518'];
let worldGeo: any = null;

// Great-circle distance in km.
export function haversine(a: [number, number], b: [number, number]) {
  const R = 6371; const r = Math.PI / 180;
  const dLat = (b[0] - a[0]) * r; const dLon = (b[1] - a[1]) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
export function pathLength(c: [number, number][]) { let s = 0; for (let i = 1; i < c.length; i++) s += haversine(c[i - 1], c[i]); return s; }
// Area of a small polygon in km² (equirectangular projection around its centroid).
export function polygonArea(c: [number, number][]) {
  if (c.length < 3) return 0;
  const lat0 = c.reduce((s, p) => s + p[0], 0) / c.length * Math.PI / 180;
  const pts = c.map((p) => [p[1] * 111.32 * Math.cos(lat0), p[0] * 110.574]);
  let a = 0; for (let i = 0; i < pts.length; i++) { const j = (i + 1) % pts.length; a += pts[i][0] * pts[j][1] - pts[j][0] * pts[i][1]; }
  return Math.abs(a / 2);
}

export default function MapDesigner({ res, content, setContent, readOnly, active, register }: DesignerProps) {
  const ws = useWs();
  const layers: Layer[] = content.layers || [];
  const host = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const group = useRef<L.LayerGroup | null>(null);
  const draft = useRef<L.LayerGroup | null>(null);
  const [mode, setMode] = useState<'select' | 'marker' | 'route' | 'zone'>('select');
  const [points, setPoints] = useState<[number, number][]>([]);
  const [layerId, setLayerId] = useState(layers[0] ? layers[0].id : '');
  const [selId, setSelId] = useState<string | null>(null);
  const [cursor, setCursor] = useState('');
  const devices = useLoad(() => (ws.can('devices.view') ? get<{ items: any[] }>('/devices') : Promise.resolve({ items: [] })), []);
  const [status, setStatus] = useState<Record<string, string>>({});
  useEffect(() => { if (devices.data) { const s: Record<string, string> = {}; devices.data.items.forEach((d) => { s[d.code] = d.status; }); setStatus(s); } }, [devices.data]);
  const [events, setEvents] = useState<{ ts: string; device: string; status: string; message: string }[]>([]);
  useTopic('device', (d) => {
    if (d && d.code) {
      setStatus((s) => { if (s[d.code] !== d.status) setEvents((ev) => [{ ts: new Date().toISOString(), device: d.code, status: d.status, message: d.statusMessage || '' }].concat(ev).slice(0, 200)); return Object.assign({}, s, { [d.code]: d.status }); });
    } else if (d && d.all) devices.reload();
  });
  const [bottom, setBottom] = useState('data');
  const [speed, setSpeed] = useState(40);
  const ds = content.dataSource || null;
  const [dsRows, setDsRows] = useState<any[]>([]);
  const [dsErr, setDsErr] = useState<string | null>(null);
  const dsGroup = useRef<L.LayerGroup | null>(null);
  const tables = useLoad(() => (ws.can('database.view') ? get<{ items: { name: string }[] }>('/data/tables') : Promise.resolve({ items: [] })), []);
  const [dsCols, setDsCols] = useState<string[]>([]);
  useEffect(() => { if (ds && ds.table) get<any>('/data/tables/' + encodeURIComponent(ds.table)).then((d) => setDsCols(d.columns.map((c: any) => c.name))).catch(() => setDsCols([])); else setDsCols([]); }, [ds && ds.table]);
  // Sites from a BizDB table (read-only layer; rows with valid coordinates only).
  useEffect(() => {
    if (!ds || !ds.table || !ds.lat || !ds.lng) { setDsRows([]); setDsErr(null); return; }
    post<any>('/data/query', { table: ds.table, fields: [ds.lat, ds.lng].concat(ds.name ? [ds.name] : []).concat(ds.device ? [ds.device] : []), limit: 1000 })
      .then((r) => { setDsRows(r.items.filter((x: any) => isFinite(Number(x[ds.lat])) && isFinite(Number(x[ds.lng])) && x[ds.lat] !== null && x[ds.lng] !== null)); setDsErr(null); })
      .catch((e) => { setDsErr(e.message); setDsRows([]); });
  }, [JSON.stringify(ds)]); // eslint-disable-line react-hooks/exhaustive-deps

  // Data layers: rows of business tables shown as points in the application (filters, colour by value, popups).
  const dataLayers: DataLayer[] = content.dataLayers || [];
  const [dlSel, setDlSel] = useState<string | null>(null);
  const [dlCounts, setDlCounts] = useState<Record<string, string>>({});
  const dlGroup = useRef<L.LayerGroup | null>(null);
  useEffect(() => {
    let alive = true;
    const g = dlGroup.current; if (g) g.clearLayers();
    dataLayers.forEach((dl, li) => {
      if (!dl.table || !dl.lat || !dl.lng) return;
      const fields = Array.from(new Set([dl.lat, dl.lng].concat(dl.label ? [dl.label] : [], dl.colorBy ? [dl.colorBy] : [], dl.popup || [])));
      post<any>('/data/query', { table: dl.table, fields, filters: dl.filters || [], limit: dl.limit || 1000 }).then((r) => {
        if (!alive) return;
        const auto: Record<string, string> = {};
        const rows = r.items.filter((x: any) => x[dl.lat] !== null && x[dl.lng] !== null && isFinite(Number(x[dl.lat])) && isFinite(Number(x[dl.lng])));
        rows.forEach((x: any) => {
          let fill = dl.color || COLORS[li % COLORS.length];
          if (dl.colorBy) { const k = String(x[dl.colorBy] === null || x[dl.colorBy] === undefined ? '' : x[dl.colorBy]); fill = (dl.colors && dl.colors[k]) || auto[k] || (auto[k] = COLORS[Object.keys(auto).length % COLORS.length]); }
          const mk = L.circleMarker([Number(x[dl.lat]), Number(x[dl.lng])], { radius: 6, color: '#fff', weight: 2, fillColor: fill, fillOpacity: 1 });
          mk.bindTooltip((dl.label ? String(x[dl.label]) : dl.name || dl.table) + (dl.popup || []).map((c) => ' · ' + c + ': ' + x[c]).join(''), { direction: 'top' });
          if (dlGroup.current) dlGroup.current.addLayer(mk);
        });
        setDlCounts((c) => Object.assign({}, c, { [dl.id]: rows.length + ' point(s)' }));
      }).catch((e) => { if (alive) setDlCounts((c) => Object.assign({}, c, { [dl.id]: e.message })); });
    });
    return () => { alive = false; };
  }, [JSON.stringify(dataLayers)]); // eslint-disable-line react-hooks/exhaustive-deps
  const setDataLayers = (l: DataLayer[]) => setContent(Object.assign({}, contentRef.current, { dataLayers: l.length ? l : undefined }));

  const contentRef = useRef(content); contentRef.current = content;
  const setLayers = (l: Layer[]) => setContent(Object.assign({}, contentRef.current, { layers: l }));
  const all = layers.reduce((acc: { f: Feature; l: Layer }[], l) => acc.concat(l.features.map((f) => ({ f, l }))), []);
  const selected = all.find((x) => x.f.id === selId);
  const patchFeature = (id: string, p: Partial<Feature>) => setLayers(contentRef.current.layers.map((l: Layer) => Object.assign({}, l, { features: l.features.map((f) => (f.id === id ? Object.assign({}, f, p) : f)) })));

  // Create the Leaflet map once.
  useEffect(() => {
    if (!host.current || map.current) return;
    const m = L.map(host.current, { center: content.center || [31.23, 121.47], zoom: content.zoom || 4, minZoom: content.minZoom || 2, maxZoom: content.maxZoom || 19, worldCopyJump: true, attributionControl: false, preferCanvas: false });
    const tileUrl = ws.settings.map.tileUrl;
    if (tileUrl) L.tileLayer(tileUrl, { maxZoom: 19 }).addTo(m);
    else {
      if (!worldGeo) worldGeo = feature(world as any, (world as any).objects.countries);
      m.getContainer().style.background = '#0a1a33';
      L.geoJSON(worldGeo, { style: { color: '#2b4a78', weight: 0.8, fillColor: '#12294a', fillOpacity: 1 }, interactive: false }).addTo(m);
    }
    L.control.scale({ imperial: false }).addTo(m);
    group.current = L.layerGroup().addTo(m);
    draft.current = L.layerGroup().addTo(m);
    dsGroup.current = L.layerGroup().addTo(m);
    dlGroup.current = L.layerGroup().addTo(m);
    m.on('mousemove', (e: L.LeafletMouseEvent) => setCursor(e.latlng.lat.toFixed(5) + ', ' + e.latlng.lng.toFixed(5)));
    map.current = m;
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(host.current);
    return () => { ro.disconnect(); m.remove(); map.current = null; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (active && map.current) setTimeout(() => map.current && map.current.invalidateSize(), 50); }, [active]);
  useEffect(() => { const m = map.current; if (!m) return; m.setMinZoom(content.minZoom || 2); m.setMaxZoom(content.maxZoom || 19); }, [content.minZoom, content.maxZoom]);
  useEffect(() => {
    const g = dsGroup.current; if (!g) return;
    g.clearLayers();
    if (!ds) return;
    dsRows.forEach((r) => {
      const st = ds.device && r[ds.device] ? status[String(r[ds.device])] : null;
      const mk = L.circleMarker([Number(r[ds.lat]), Number(r[ds.lng])], { radius: 6, color: '#08162c', weight: 2, fillColor: st ? (st === 'online' ? '#22d36b' : st === 'error' || st === 'alarm' ? '#ff4d5e' : '#7d8aa5') : '#3ad6ff', fillOpacity: 1 });
      mk.bindTooltip((ds.name ? String(r[ds.name]) : 'app_' + ds.table) + (ds.device && r[ds.device] ? ' · ' + r[ds.device] + ' (' + (st || 'unknown') + ')' : ''), { direction: 'top' });
      g.addLayer(mk);
    });
  }, [dsRows, status, JSON.stringify(ds)]); // eslint-disable-line react-hooks/exhaustive-deps

  // Click handling depends on the drawing mode.
  useEffect(() => {
    const m = map.current; if (!m) return;
    const click = (e: L.LeafletMouseEvent) => {
      const p: [number, number] = [Number(e.latlng.lat.toFixed(6)), Number(e.latlng.lng.toFixed(6))];
      if (mode === 'select') { setSelId(null); return; }
      if (readOnly) return;
      if (!layerId) { ws.toast('Add a layer first', 'error'); return; }
      if (mode === 'marker') { addFeature({ id: uid('f'), type: 'marker', name: 'Site ' + (all.length + 1), coords: [p] }); return; }
      setPoints((ps) => ps.concat([p]));
    };
    const dbl = (e: L.LeafletMouseEvent) => { if (mode === 'route' || mode === 'zone') { L.DomEvent.stop(e as any); finish(); } };
    m.on('click', click); m.on('dblclick', dbl);
    if (mode === 'route' || mode === 'zone') m.doubleClickZoom.disable(); else m.doubleClickZoom.enable();
    m.getContainer().style.cursor = mode === 'select' ? '' : 'crosshair';
    return () => { m.off('click', click); m.off('dblclick', dbl); };
  });

  const addFeature = (f: Feature) => {
    setLayers(contentRef.current.layers.map((l: Layer) => (l.id === layerId ? Object.assign({}, l, { features: l.features.concat([f]) }) : l)));
    setSelId(f.id); setMode('select');
  };
  const finish = () => {
    setPoints((ps) => {
      const pts = ps.filter((p, i) => i === 0 || p[0] !== ps[i - 1][0] || p[1] !== ps[i - 1][1]);
      if ((mode === 'route' && pts.length >= 2) || (mode === 'zone' && pts.length >= 3)) addFeature({ id: uid('f'), type: mode, name: (mode === 'route' ? 'Route ' : 'Zone ') + (all.length + 1), coords: pts });
      else if (pts.length) ws.toast(mode === 'route' ? 'A route needs at least 2 points' : 'A zone needs at least 3 points', 'error');
      return [];
    });
  };

  // Render features.
  useEffect(() => {
    const g = group.current; if (!g) return;
    g.clearLayers();
    layers.filter((l) => l.visible).forEach((l, li) => l.features.forEach((f) => {
      const color = f.color || l.color || COLORS[li % COLORS.length];
      const isSel = f.id === selId;
      let lay: L.Layer;
      if (f.type === 'marker') {
        const st = f.device ? status[f.device] : null;
        const fill = st ? (st === 'online' ? '#22d36b' : st === 'error' || st === 'alarm' ? '#ff4d5e' : '#7d8aa5') : color;
        const mk = L.circleMarker(f.coords[0], { radius: isSel ? 10 : 8, color: isSel ? '#fff' : '#08162c', weight: 2, fillColor: fill, fillOpacity: 1 });
        mk.bindTooltip(f.name + (f.device ? ' · ' + f.device + ' (' + (st || 'unknown') + ')' : ''), { direction: 'top', offset: [0, -8] });
        if (!readOnly) {
          mk.on('mousedown', (e: L.LeafletMouseEvent) => {
            if (mode !== 'select') return;
            L.DomEvent.stop(e as any); setSelId(f.id);
            const m = map.current!; m.dragging.disable();
            const mv = (ev: L.LeafletMouseEvent) => mk.setLatLng(ev.latlng);
            const up = (ev: L.LeafletMouseEvent) => { m.off('mousemove', mv); m.off('mouseup', up); m.dragging.enable(); patchFeature(f.id, { coords: [[Number(ev.latlng.lat.toFixed(6)), Number(ev.latlng.lng.toFixed(6))]] }); };
            m.on('mousemove', mv); m.on('mouseup', up);
          });
        }
        lay = mk;
      } else if (f.type === 'route') {
        lay = L.polyline(f.coords, { color, weight: isSel ? 5 : 3, dashArray: isSel ? undefined : '0' });
        (lay as L.Polyline).bindTooltip(f.name + ' · ' + pathLength(f.coords).toFixed(1) + ' km', { sticky: true });
      } else {
        lay = L.polygon(f.coords, { color, weight: isSel ? 3 : 1.5, fillOpacity: isSel ? 0.35 : 0.2 });
        (lay as L.Polygon).bindTooltip(f.name + ' · ' + polygonArea(f.coords).toFixed(2) + ' km²', { sticky: true });
      }
      lay.on('click', (e: any) => { if (mode === 'select') { L.DomEvent.stop(e); setSelId(f.id); } });
      g.addLayer(lay);
    }));
  }, [layers, selId, status, mode, readOnly]); // eslint-disable-line react-hooks/exhaustive-deps

  // Draft of the route / zone being drawn.
  useEffect(() => {
    const d = draft.current; if (!d) return;
    d.clearLayers();
    if (!points.length) return;
    if (mode === 'zone' && points.length >= 3) d.addLayer(L.polygon(points, { color: '#f5c518', dashArray: '4 4', fillOpacity: 0.1 }));
    else d.addLayer(L.polyline(points, { color: '#f5c518', dashArray: '4 4' }));
    points.forEach((p) => d.addLayer(L.circleMarker(p, { radius: 4, color: '#f5c518', fillOpacity: 1 })));
  }, [points, mode]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (!active) return; if (e.key === 'Escape') { setPoints([]); setMode('select'); } if (e.key === 'Enter' && points.length) finish(); };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  });

  const saveView = () => { const m = map.current; if (!m) return; const c = m.getCenter(); setContent(Object.assign({}, content, { center: [Number(c.lat.toFixed(5)), Number(c.lng.toFixed(5))], zoom: m.getZoom() })); ws.toast('Current view stored as the map\'s initial view'); };
  const fit = () => { const m = map.current; if (!m) return; const pts = all.reduce((a: [number, number][], x) => a.concat(x.f.coords), []); if (pts.length) m.fitBounds(L.latLngBounds(pts as any).pad(0.2)); };
  useEffect(() => { register({ test: fit }); });
  useEffect(() => { ws.setStatus({ Map: res.code, Engine: 'Leaflet (offline)', Features: String(all.length), Layers: String(layers.length), Cursor: cursor }); }, [all.length, layers.length, cursor]); // eslint-disable-line react-hooks/exhaustive-deps
  useToolbox(() => ({ title: 'Map Components', groups: [
    { label: 'Draw', items: [
      { icon: 'pointer', label: 'Select', run: () => { setMode('select'); setPoints([]); } },
      { icon: 'pin', label: 'Site', disabled: readOnly, title: 'Click the map to add a site (marker)', run: () => setMode('marker') },
      { icon: 'route', label: 'Route', disabled: readOnly, run: () => { setMode('route'); setPoints([]); } },
      { icon: 'zone', label: 'Zone', disabled: readOnly, run: () => { setMode('zone'); setPoints([]); } },
      { icon: 'layers', label: 'Layer', disabled: readOnly, run: () => { const l = { id: uid('l'), name: 'Layer ' + (layers.length + 1), visible: true, features: [] }; setLayers(layers.concat([l])); setLayerId(l.id); } }
    ] },
    { label: 'Data', items: [
      { icon: 'db', label: 'Data Source', run: () => { setSelId(null); setBottom('data'); } },
      { icon: 'chip', label: 'Devices', run: () => setBottom('devices') },
      { icon: 'bell', label: 'Alarms', run: () => setBottom('events') },
      { icon: 'upload', label: 'Import', disabled: readOnly, run: () => { importGeo(); } },
      { icon: 'download', label: 'GeoJSON', run: () => download(res.code + '.geojson', JSON.stringify(geojson(), null, 2), [{ name: 'GeoJSON', extensions: ['geojson'] }]) },
      { icon: 'target', label: 'Fit', run: fit }
    ] }
  ] }), [readOnly, layers.length, mode, all.length]);

  const geojson = () => ({
    type: 'FeatureCollection',
    features: all.map(({ f, l }) => ({
      type: 'Feature', id: f.id,
      properties: { name: f.name, layer: l.name, device: f.device || null, notes: f.notes || null, color: f.color || null },
      geometry: f.type === 'marker' ? { type: 'Point', coordinates: [f.coords[0][1], f.coords[0][0]] }
        : f.type === 'route' ? { type: 'LineString', coordinates: f.coords.map((p) => [p[1], p[0]]) }
          : { type: 'Polygon', coordinates: [f.coords.concat([f.coords[0]]).map((p) => [p[1], p[0]])] }
    }))
  });
  const importGeo = async () => {
    const r = await bridge.openFile({ filters: [{ name: 'GeoJSON', extensions: ['geojson', 'json'] }] });
    if (!r.opened || !r.content) return;
    let doc: any; try { doc = JSON.parse(r.content); } catch (e) { ws.toast('Not valid JSON', 'error'); return; }
    const feats: Feature[] = [];
    (doc.features || (doc.type === 'Feature' ? [doc] : [])).forEach((x: any) => {
      const g = x.geometry || {}; const name = (x.properties && (x.properties.name || x.properties.NAME)) || 'Imported ' + (feats.length + 1);
      const ll = (c: number[]) => [c[1], c[0]] as [number, number];
      if (g.type === 'Point') feats.push({ id: uid('f'), type: 'marker', name, coords: [ll(g.coordinates)] });
      else if (g.type === 'LineString') feats.push({ id: uid('f'), type: 'route', name, coords: g.coordinates.map(ll) });
      else if (g.type === 'Polygon') { const ring = g.coordinates[0].map(ll); if (ring.length > 3) ring.pop(); feats.push({ id: uid('f'), type: 'zone', name, coords: ring }); }
    });
    if (!feats.length) { ws.toast('No points, lines or polygons found', 'error'); return; }
    setLayers(layers.concat([{ id: uid('l'), name: r.name || 'Imported', visible: true, features: feats }]));
    ws.log('success', res.code, 'Imported ' + feats.length + ' feature(s) from ' + r.name);
  };

  const devs = devices.data ? devices.data.items : [];
  return (
    <div className="split-map">
      <div className="side-list">
        <div className="side-head"><b>Layers</b><span className="grow" />
          <Btn small icon="plus" disabled={readOnly} onClick={() => { const l = { id: uid('l'), name: 'Layer ' + (layers.length + 1), visible: true, features: [] }; setLayers(layers.concat([l])); setLayerId(l.id); }}>Layer</Btn></div>
        {layers.map((l, li) => (
          <div key={l.id} className={'layer' + (l.id === layerId ? ' active' : '')}>
            <div className="list-item" onClick={() => setLayerId(l.id)}>
              <input type="checkbox" checked={l.visible} onChange={(e) => setLayers(layers.map((x) => (x.id === l.id ? Object.assign({}, x, { visible: e.target.checked }) : x)))} onClick={(e) => e.stopPropagation()} />
              <span className="swatch" style={{ background: l.color || COLORS[li % COLORS.length] }} />
              <span className="grow ellipsis">{l.name}</span><span className="dim small">{l.features.length}</span>
              {!readOnly ? <button className="icon-btn" title="Delete layer" onClick={(e) => { e.stopPropagation(); if (window.confirm('Delete layer ' + l.name + ' and its ' + l.features.length + ' feature(s)?')) setLayers(layers.filter((x) => x.id !== l.id)); }}><Icon name="trash" size={12} /></button> : null}
            </div>
            {l.features.map((f) => (
              <div key={f.id} className={'list-item sub' + (f.id === selId ? ' sel' : '')} onClick={() => { setSelId(f.id); const m = map.current; if (m) { if (f.type === 'marker') m.panTo(f.coords[0]); else m.fitBounds(L.latLngBounds(f.coords as any).pad(0.3)); } }}>
                <Icon name={f.type === 'marker' ? 'pin' : f.type === 'route' ? 'route' : 'zone'} size={12} /><span className="ellipsis grow">{f.name}</span>
                {f.device ? <span className={'dot ' + statusClass(status[f.device] || 'unknown')} title={f.device} /> : null}
              </div>
            ))}
          </div>
        ))}
        {!layers.length ? <Empty icon="map">No layers</Empty> : null}
      </div>
      <div className="map-main">
        <div className="row gap toolbar-row">
          <Btn small icon="move" active={mode === 'select'} onClick={() => { setMode('select'); setPoints([]); }}>Select</Btn>
          <Btn small icon="pin" active={mode === 'marker'} disabled={readOnly} onClick={() => setMode('marker')}>Site</Btn>
          <Btn small icon="route" active={mode === 'route'} disabled={readOnly} onClick={() => { setMode('route'); setPoints([]); }}>Route</Btn>
          <Btn small icon="zone" active={mode === 'zone'} disabled={readOnly} onClick={() => { setMode('zone'); setPoints([]); }}>Zone</Btn>
          {points.length ? <><span className="dim small">{points.length} point(s){mode === 'route' ? ' · ' + pathLength(points).toFixed(1) + ' km' : ''}: double-click or Enter to finish, Esc to cancel</span><Btn small kind="primary" onClick={finish}>Finish</Btn></> : null}
          <span className="grow" />
          <Btn small icon="target" onClick={fit}>Fit</Btn>
          <Btn small icon="pin" disabled={readOnly} onClick={saveView}>Set initial view</Btn>
          <Btn small icon="upload" disabled={readOnly} onClick={importGeo}>Import</Btn>
          <Btn small icon="download" onClick={() => download(res.code + '.geojson', JSON.stringify(geojson(), null, 2), [{ name: 'GeoJSON', extensions: ['geojson'] }])}>GeoJSON</Btn>
        </div>
        <div className="map-host" ref={host} />
        <div className="map-bottom">
          <Tabs value={bottom} onChange={setBottom} tabs={[{ id: 'data', label: 'Layer Data (' + (all.length + dsRows.length) + ')' }, { id: 'devices', label: 'Device Linking' }, { id: 'events', label: 'Events & Alarms' + (devs.filter((d) => d.alarmCount).length ? ' (' + devs.filter((d) => d.alarmCount).length + ')' : '') }, { id: 'routes', label: 'Route Analysis' }]} />
          <div className="bottom-body">
            {bottom === 'data' ? (
              <table className="grid-table hover"><thead><tr><th>Type</th><th>Name</th><th>Layer</th><th>Latitude</th><th>Longitude</th><th>Linked Device</th><th>Status</th><th>Last Update</th></tr></thead>
                <tbody>{all.map(({ f, l }) => { const d = f.device ? devs.find((x) => x.code === f.device) : null; const c = f.type === 'marker' ? f.coords[0] : f.coords[0]; return (
                  <tr key={f.id} className={'clickable' + (f.id === selId ? ' on' : '')} onClick={() => { setSelId(f.id); const m = map.current; if (m) { if (f.type === 'marker') m.panTo(f.coords[0]); else m.fitBounds(L.latLngBounds(f.coords as any).pad(0.3)); } }}>
                    <td><Icon name={f.type === 'marker' ? 'pin' : f.type === 'route' ? 'route' : 'zone'} size={12} /> {f.type === 'marker' ? 'Site' : f.type}</td><td>{f.name}</td><td className="dim">{l.name}</td><td className="mono">{c[0].toFixed(5)}</td><td className="mono">{c[1].toFixed(5)}</td>
                    <td className="mono">{f.device || ''}</td><td>{f.device ? <Badge status={status[f.device] || 'unknown'}>{status[f.device] || 'unknown'}</Badge> : null}</td><td className="dim">{d && d.lastSeenAt ? fmtTime(d.lastSeenAt) : ''}</td></tr>); })}
                  {dsRows.slice(0, 300).map((r, i) => <tr key={'ds' + i}><td><Icon name="db" size={12} /> BizDB</td><td>{ds && ds.name ? String(r[ds.name]) : ''}</td><td className="dim">app_{ds && ds.table}</td><td className="mono">{Number(r[ds.lat]).toFixed(5)}</td><td className="mono">{Number(r[ds.lng]).toFixed(5)}</td><td className="mono">{ds && ds.device ? String(r[ds.device] || '') : ''}</td><td>{ds && ds.device && r[ds.device] ? <Badge status={status[String(r[ds.device])] || 'unknown'}>{status[String(r[ds.device])] || 'unknown'}</Badge> : null}</td><td /></tr>)}
                  {!all.length && !dsRows.length ? <tr><td colSpan={8} className="dim">No features. Draw sites, routes and zones, or bind a BizDB table in Map Properties.</td></tr> : null}</tbody></table>
            ) : null}
            {bottom === 'devices' ? (
              <table className="grid-table"><thead><tr><th>Device</th><th>Name</th><th>Protocol</th><th>Status</th><th>Alarms</th><th>Linked to</th><th /></tr></thead>
                <tbody>{devs.map((d) => { const linked = all.filter((x) => x.f.device === d.code); return (
                  <tr key={d.code}><td className="mono">{d.code}</td><td>{d.name}</td><td>{d.protocol}</td><td><Badge status={status[d.code] || d.status}>{status[d.code] || d.status}</Badge></td><td>{d.alarmCount ? <span className="c-red">{d.alarmCount}</span> : 0}</td>
                    <td>{linked.map((x) => x.f.name).join(', ') || <span className="dim">-</span>}</td>
                    <td>{!readOnly && selected && selected.f.type === 'marker' && selected.f.device !== d.code ? <Btn small icon="link" onClick={() => patchFeature(selected.f.id, { device: d.code })}>Link to {selected.f.name}</Btn> : null}</td></tr>); })}
                  {!devs.length ? <tr><td colSpan={7} className="dim">{ws.can('devices.view') ? 'No CPS devices registered.' : 'You need devices.view to link devices.'}</td></tr> : null}</tbody></table>
            ) : null}
            {bottom === 'events' ? (
              <table className="grid-table"><thead><tr><th>Time</th><th>Device</th><th>Site</th><th>Status</th><th>Message</th></tr></thead>
                <tbody>{events.map((e, i) => <tr key={i}><td className="dim">{fmtTime(e.ts)}</td><td className="mono">{e.device}</td><td>{all.filter((x) => x.f.device === e.device).map((x) => x.f.name).join(', ')}</td><td><Badge status={e.status}>{e.status}</Badge></td><td className="dim">{e.message}</td></tr>)}
                  {devs.filter((d) => d.alarmCount || d.status === 'error').map((d) => <tr key={'a' + d.code} className="alarm"><td className="dim">{d.lastSeenAt ? fmtTime(d.lastSeenAt) : ''}</td><td className="mono">{d.code}</td><td>{all.filter((x) => x.f.device === d.code).map((x) => x.f.name).join(', ')}</td><td><Badge status="failed">{d.alarmCount ? d.alarmCount + ' alarm(s)' : d.status}</Badge></td><td className="dim">{d.statusMessage || ''}</td></tr>)}
                  {!events.length && !devs.some((d) => d.alarmCount || d.status === 'error') ? <tr><td colSpan={5} className="dim">No alarms. Device status changes appear here live.</td></tr> : null}</tbody></table>
            ) : null}
            {bottom === 'routes' ? (
              <div>
                <div className="row gap pad-s"><span className="dim small">Average speed</span><input type="number" value={speed} min={1} max={300} style={{ width: 70 }} onChange={(e) => setSpeed(Math.max(1, Number(e.target.value) || 40))} /><span className="dim small">km/h</span></div>
                <table className="grid-table"><thead><tr><th>Route</th><th>Layer</th><th>Points</th><th>Length</th><th>Est. time</th><th>Sites within 1 km</th></tr></thead>
                  <tbody>{all.filter((x) => x.f.type === 'route').map(({ f, l }) => { const km = pathLength(f.coords); const near = all.filter((x) => x.f.type === 'marker' && f.coords.some((c) => haversine(c, x.f.coords[0]) <= 1)).map((x) => x.f.name); const h = km / speed; return (
                    <tr key={f.id} className="clickable" onClick={() => setSelId(f.id)}><td>{f.name}</td><td className="dim">{l.name}</td><td>{f.coords.length}</td><td>{km.toFixed(2)} km</td><td>{h >= 1 ? Math.floor(h) + ' h ' : ''}{Math.round((h % 1) * 60)} min</td><td>{near.join(', ') || '-'}</td></tr>); })}
                    {!all.some((x) => x.f.type === 'route') ? <tr><td colSpan={6} className="dim">No routes. Use Route in Map Components.</td></tr> : null}</tbody></table>
              </div>
            ) : null}
          </div>
        </div>
        <div className="map-foot dim small">{ws.settings.map.tileUrl ? 'Tiles: ' + ws.settings.map.tileUrl : 'Offline base map (country borders). Set a LAN tile server in Settings for street detail.'} · {cursor}</div>
      </div>
      <div className="side-panel">
        <div className="side-head"><Icon name="sliders" size={14} /><b>Properties</b></div>
        {selected ? <FeatureProps f={selected.f} layers={layers} layerId={selected.l.id} readOnly={readOnly} devices={devs} status={status}
          onPatch={(p) => patchFeature(selected.f.id, p)}
          onMove={(to) => setLayers(layers.map((l) => (l.id === selected.l.id ? Object.assign({}, l, { features: l.features.filter((x) => x.id !== selected.f.id) }) : l.id === to ? Object.assign({}, l, { features: l.features.concat([selected.f]) }) : l)))}
          onDelete={() => { setLayers(layers.map((l) => Object.assign({}, l, { features: l.features.filter((x) => x.id !== selected.f.id) }))); setSelId(null); }} />
          : (
            <>
              <PropSection title="Map Properties">
                <PropRow label="Center"><span className="mono small">{(content.center || [31.23, 121.47]).join(', ')}</span></PropRow>
                <PropRow label="Zoom"><span>{content.zoom || 4}</span></PropRow>
                <PropRow label="Min zoom"><Input type="number" value={content.minZoom || 2} disabled={readOnly} onValue={(v) => setContent(Object.assign({}, contentRef.current, { minZoom: Math.max(1, Math.min(18, Number(v) || 2)) }))} /></PropRow>
                <PropRow label="Max zoom"><Input type="number" value={content.maxZoom || 19} disabled={readOnly} onValue={(v) => setContent(Object.assign({}, contentRef.current, { maxZoom: Math.max(2, Math.min(19, Number(v) || 19)) }))} /></PropRow>
                <Btn small icon="pin" disabled={readOnly} onClick={saveView}>Use current view</Btn>
              </PropSection>
              <PropSection title="Base Map">
                <PropRow label="Tiles"><span className="small">{ws.settings.map.tileUrl ? 'LAN tile server' : 'Offline country borders'}</span></PropRow>
                <p className="dim small">{ws.settings.map.tileUrl || 'No internet at runtime: set a LAN tile server URL in Settings for street detail.'}</p>
              </PropSection>
              <PropSection title="Data Source (BizDB)" open={!!ds}>
                <PropRow label="Table"><Select value={(ds && ds.table) || ''} disabled={readOnly} placeholder="(none)" onValue={(v) => setContent(Object.assign({}, contentRef.current, { dataSource: v ? { table: v, lat: '', lng: '', name: '', device: '' } : undefined }))} options={(tables.data ? tables.data.items : []).map((t) => t.name)} /></PropRow>
                {ds ? <>
                  <PropRow label="Latitude"><Select value={ds.lat || ''} disabled={readOnly} placeholder="(column)" onValue={(v) => setContent(Object.assign({}, contentRef.current, { dataSource: Object.assign({}, ds, { lat: v }) }))} options={dsCols} /></PropRow>
                  <PropRow label="Longitude"><Select value={ds.lng || ''} disabled={readOnly} placeholder="(column)" onValue={(v) => setContent(Object.assign({}, contentRef.current, { dataSource: Object.assign({}, ds, { lng: v }) }))} options={dsCols} /></PropRow>
                  <PropRow label="Label"><Select value={ds.name || ''} disabled={readOnly} placeholder="(none)" onValue={(v) => setContent(Object.assign({}, contentRef.current, { dataSource: Object.assign({}, ds, { name: v }) }))} options={dsCols} /></PropRow>
                  <PropRow label="Device code"><Select value={ds.device || ''} disabled={readOnly} placeholder="(none)" onValue={(v) => setContent(Object.assign({}, contentRef.current, { dataSource: Object.assign({}, ds, { device: v }) }))} options={dsCols} /></PropRow>
                  {dsErr ? <ErrorBox error={dsErr} /> : <p className="dim small">{dsRows.length} site(s) with coordinates.</p>}
                </> : <p className="dim small">Show rows of a business table with latitude / longitude columns as live sites.</p>}
              </PropSection>
              <PropSection title="Data Layers" count={dataLayers.length} open={dataLayers.length > 0} actions={!readOnly ? <Btn small icon="plus" onClick={() => { const l: DataLayer = { id: uid('dl'), name: 'Data ' + (dataLayers.length + 1), table: '', lat: '', lng: '', popup: [] }; setDataLayers(dataLayers.concat([l])); setDlSel(l.id); }}>Add</Btn> : null}>
                {dataLayers.map((dl) => (
                  <div key={dl.id} className={'list-item' + (dl.id === dlSel ? ' sel' : '')} onClick={() => setDlSel(dl.id === dlSel ? null : dl.id)}>
                    <Icon name="db" size={12} /><span className="grow ellipsis">{dl.name || dl.table || dl.id}</span><span className="dim small">{dlCounts[dl.id] || ''}</span>
                  </div>
                ))}
                {dlSel && dataLayers.find((x) => x.id === dlSel) ? <DataLayerProps dl={dataLayers.find((x) => x.id === dlSel)!} tables={(tables.data ? tables.data.items : []).map((t) => t.name)} readOnly={readOnly}
                  onPatch={(p) => setDataLayers(dataLayers.map((x) => (x.id === dlSel ? Object.assign({}, x, p) : x)))}
                  onDelete={() => { setDataLayers(dataLayers.filter((x) => x.id !== dlSel)); setDlSel(null); }} /> : null}
                {!dataLayers.length ? <p className="dim small">Rows of business tables as points in the application: filters, colour by a column, and a popup that opens the record.</p> : null}
              </PropSection>
              {layerId && layers.find((l) => l.id === layerId) ? <PropSection title="Layer"><LayerProps l={layers.find((l) => l.id === layerId)!} readOnly={readOnly} onPatch={(p) => setLayers(layers.map((l) => (l.id === layerId ? Object.assign({}, l, p) : l)))} /></PropSection> : null}
            </>
          )}
      </div>
    </div>
  );
}

interface DataLayer { id: string; name?: string; table: string; lat: string; lng: string; label?: string; colorBy?: string; color?: string; colors?: Record<string, string>; popup?: string[]; filters?: { column: string; op?: string; value?: any }[]; limit?: number }
const FILTER_OPS = [{ value: 'eq', label: '=' }, { value: 'ne', label: '≠' }, { value: 'gt', label: '>' }, { value: 'gte', label: '≥' }, { value: 'lt', label: '<' }, { value: 'lte', label: '≤' }, { value: 'like', label: 'contains' }, { value: 'null', label: 'is empty' }, { value: 'notnull', label: 'is not empty' }];

function DataLayerProps({ dl, tables, readOnly, onPatch, onDelete }: { dl: DataLayer; tables: string[]; readOnly: boolean; onPatch(p: Partial<DataLayer>): void; onDelete(): void }) {
  const [cols, setCols] = useState<string[]>([]);
  useEffect(() => { if (dl.table) get<any>('/data/tables/' + encodeURIComponent(dl.table)).then((d) => setCols(d.columns.map((c: any) => c.name))).catch(() => setCols([])); else setCols([]); }, [dl.table]);
  const filters = dl.filters || [];
  const setFilter = (i: number, p: any) => onPatch({ filters: filters.map((f, j) => (j === i ? Object.assign({}, f, p) : f)) });
  return (
    <div className="pad-s data-layer-props">
      <Field label="Name"><Input value={dl.name || ''} onValue={(v) => onPatch({ name: v })} disabled={readOnly} /></Field>
      <Field label="Table"><Select value={dl.table} placeholder="(table)" disabled={readOnly} options={tables} onValue={(v) => onPatch({ table: v, lat: '', lng: '', label: undefined, colorBy: undefined, popup: [], filters: [] })} /></Field>
      <div className="form-grid two">
        <Field label="Latitude"><Select value={dl.lat} placeholder="(column)" disabled={readOnly} options={cols} onValue={(v) => onPatch({ lat: v })} /></Field>
        <Field label="Longitude"><Select value={dl.lng} placeholder="(column)" disabled={readOnly} options={cols} onValue={(v) => onPatch({ lng: v })} /></Field>
        <Field label="Point name"><Select value={dl.label || ''} placeholder="(none)" disabled={readOnly} options={cols} onValue={(v) => onPatch({ label: v || undefined })} /></Field>
        <Field label="Colour by"><Select value={dl.colorBy || ''} placeholder="(one colour)" disabled={readOnly} options={cols} onValue={(v) => onPatch({ colorBy: v || undefined })} /></Field>
      </div>
      {!dl.colorBy ? <Field label="Colour"><div className="row gap">{COLORS.map((c) => <span key={c} className={'swatch big' + (dl.color === c ? ' on' : '')} style={{ background: c }} onClick={() => !readOnly && onPatch({ color: c })} />)}</div></Field>
        : <Field label="Colours of values" hint="Other values get a colour of their own"><ColourMap value={dl.colors || {}} disabled={readOnly} onValue={(m) => onPatch({ colors: Object.keys(m).length ? m : undefined })} /></Field>}
      <Field label="Popup columns"><div className="chips">{cols.map((c) => { const on = (dl.popup || []).indexOf(c) >= 0; return <label key={c} className={'chip-check' + (on ? ' on' : '')}><input type="checkbox" disabled={readOnly} checked={on} onChange={(e) => onPatch({ popup: e.target.checked ? (dl.popup || []).concat([c]) : (dl.popup || []).filter((x) => x !== c) })} />{c}</label>; })}</div></Field>
      <Field label="Filters">
        <div className="filters">
          {filters.map((f, i) => (
            <div key={i} className="row gap">
              <Select value={f.column} options={cols} disabled={readOnly} onValue={(v) => setFilter(i, { column: v })} />
              <Select value={f.op || 'eq'} options={FILTER_OPS} disabled={readOnly} onValue={(v) => setFilter(i, { op: v })} />
              {f.op === 'null' || f.op === 'notnull' ? null : <Input value={f.value === undefined ? '' : f.value} disabled={readOnly} onValue={(v) => setFilter(i, { value: v })} />}
              {!readOnly ? <button className="icon-btn" title="Remove filter" onClick={() => onPatch({ filters: filters.filter((_, j) => j !== i) })}><Icon name="x" size={12} /></button> : null}
            </div>
          ))}
          {!readOnly ? <Btn small icon="plus" disabled={!cols.length} onClick={() => onPatch({ filters: filters.concat([{ column: cols[0], op: 'eq', value: '' }]) })}>Filter</Btn> : null}
        </div>
      </Field>
      <Field label="Most points"><Input type="number" value={dl.limit || 1000} disabled={readOnly} onValue={(v) => onPatch({ limit: Math.max(1, Math.min(5000, Math.round(Number(v)) || 1000)) })} /></Field>
      {!readOnly ? <Btn kind="danger" small icon="trash" onClick={onDelete}>Delete data layer</Btn> : null}
    </div>
  );
}

function LayerProps({ l, readOnly, onPatch }: { l: Layer; readOnly: boolean; onPatch(p: Partial<Layer>): void }) {
  return (
    <div className="pad-s">
      <Field label="Layer name"><Input value={l.name} onValue={(v) => onPatch({ name: v })} disabled={readOnly} /></Field>
      <Field label="Colour"><div className="row gap">{COLORS.map((c) => <span key={c} className={'swatch big' + (l.color === c ? ' on' : '')} style={{ background: c }} onClick={() => !readOnly && onPatch({ color: c })} />)}</div></Field>
      <Field label="Visible"><Toggle value={l.visible} onValue={(v) => onPatch({ visible: v })} /></Field>
      <p className="dim small">{l.features.length} feature(s). Pick a drawing tool and click the map to add to this layer.</p>
    </div>
  );
}

function FeatureProps({ f, layers, layerId, readOnly, devices, status, onPatch, onMove, onDelete }: { f: Feature; layers: Layer[]; layerId: string; readOnly: boolean; devices: any[]; status: Record<string, string>; onPatch(p: Partial<Feature>): void; onMove(to: string): void; onDelete(): void }) {
  const metrics = useMemo(() => (f.type === 'route' ? pathLength(f.coords).toFixed(2) + ' km' : f.type === 'zone' ? polygonArea(f.coords).toFixed(3) + ' km²' : f.coords[0][0].toFixed(5) + ', ' + f.coords[0][1].toFixed(5)), [f]);
  const dev = f.device ? devices.find((d) => d.code === f.device) : null;
  return (
    <div className="pad-s">
      <div className="row gap"><Icon name={f.type === 'marker' ? 'pin' : f.type === 'route' ? 'route' : 'zone'} size={14} /><b className="cap">{f.type === 'marker' ? 'Site' : f.type}</b><span className="dim small">{metrics}</span></div>
      <Field label="Name"><Input value={f.name} onValue={(v) => onPatch({ name: v })} disabled={readOnly} /></Field>
      <Field label="Layer"><Select value={layerId} onValue={onMove} options={layers.map((l) => ({ value: l.id, label: l.name }))} disabled={readOnly} /></Field>
      <Field label="Colour"><div className="row gap">{COLORS.map((c) => <span key={c} className={'swatch big' + (f.color === c ? ' on' : '')} style={{ background: c }} onClick={() => !readOnly && onPatch({ color: c })} />)}</div></Field>
      {f.type === 'marker' ? (
        <>
          <div className="form-grid two">
            <Field label="Latitude"><Input type="number" value={f.coords[0][0]} onValue={(v) => onPatch({ coords: [[Number(v), f.coords[0][1]]] })} disabled={readOnly} /></Field>
            <Field label="Longitude"><Input type="number" value={f.coords[0][1]} onValue={(v) => onPatch({ coords: [[f.coords[0][0], Number(v)]] })} disabled={readOnly} /></Field>
          </div>
          <Field label="Bound device" hint="Its live status colours the marker"><Select value={f.device || ''} onValue={(v) => onPatch({ device: v || undefined })} placeholder="(none)" disabled={readOnly} options={devices.map((d) => ({ value: d.code, label: d.code + ' · ' + d.name }))} /></Field>
          {dev ? <div className="kv small"><span>Status</span><Badge status={status[dev.code] || dev.status}>{status[dev.code] || dev.status}</Badge><span>Protocol</span><b>{dev.protocol}</b><span>Location</span><b>{dev.location || '-'}</b><span>Channels</span><b>{dev.channelCount}</b></div> : null}
        </>
      ) : <div className="dim small">{f.coords.length} vertices</div>}
      <Field label="Notes"><textarea rows={3} value={f.notes || ''} onChange={(e) => onPatch({ notes: e.target.value })} disabled={readOnly} /></Field>
      {!readOnly ? <Btn kind="danger" small icon="trash" onClick={onDelete}>Delete feature</Btn> : null}
    </div>
  );
}

// The colour of each value of the "Colour by" column: a value, then a swatch or any colour from the picker.
function ColourMap({ value, onValue, disabled }: { value: Record<string, string>; onValue(m: Record<string, string>): void; disabled?: boolean }) {
  const [draft, setDraft] = useState('');
  const keys = Object.keys(value);
  const set = (k: string, c: string) => onValue(Object.assign({}, value, { [k]: c }));
  const drop = (k: string) => { const m = Object.assign({}, value); delete m[k]; onValue(m); };
  const swatches = (cur: string, pick: (c: string) => void) => (
    <span className="row gap">
      {COLORS.concat(['#7d8aa5']).map((c) => <span key={c} title={c} className={'swatch' + (cur === c ? ' on' : '')} style={{ background: c }} onClick={() => !disabled && pick(c)} />)}
      <input type="color" title="Another colour" disabled={disabled} value={/^#[0-9a-f]{6}$/i.test(cur) ? cur : '#2f8cff'} onChange={(e) => pick(e.target.value)} />
    </span>
  );
  return (
    <div className="colour-map">
      {keys.map((k) => (
        <div key={k} className="row gap"><span className="grow">{k}</span>{swatches(value[k], (c) => set(k, c))}{!disabled ? <button className="icon-btn" title="Remove" onClick={() => drop(k)}><Icon name="x" size={12} /></button> : null}</div>
      ))}
      {!disabled ? (
        <div className="row gap">
          <Input value={draft} placeholder="a value, e.g. in service" onValue={setDraft} />
          {draft.trim() && keys.indexOf(draft.trim()) < 0 ? swatches('', (c) => { set(draft.trim(), c); setDraft(''); }) : <span className="dim small">type a value, then click its colour</span>}
        </div>
      ) : null}
    </div>
  );
}
