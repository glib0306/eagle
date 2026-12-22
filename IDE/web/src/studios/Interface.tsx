// Business Interface designer for forms, UI pages and dashboards: a free design canvas (drag, multi-select, smart
// guides, align and distribute, undo), themes and modern components, a responsive layout that reflows for tablets
// and phones, templates to start from, and a live Preview against Eagle Engine.
import React, { useEffect, useRef, useState } from 'react';
import { bridge, get, post, Activity, runAndWait, errorText } from '../api';
import { useWs, useLoad } from '../store';
import { Btn, Field, Input, Select, Toggle, Tabs, Empty, uid, PropSection, PropRow, useToolbox } from '../ui';
import { Icon, ICON_NAMES } from '@shared/icons';
import * as expr from '@expression';
import { copyText } from '@shared/clipboard';
import { DesignerProps } from './index';
import { useExpert } from '../lib/expert';
import ExprBuilder, { TemplateBuilder, MapBuilder, ExprField } from '../lib/ExprBuilder';
import { Control, ISO_KPIS, KPI_INPUT_LABEL, kpiSourceInputs, INPUT_TYPES, CONTAINER_TYPES, THEMES, FONTS, ControlView, InterfaceRuntime, InterfaceSource, ctlStyle, pageStyle, themeOf, flowLayout, FlowView, expandControls } from '@shared/interface';

// Controls, their look and their live behaviour are shared with the Eagle App Runtime (shared/web/interface.tsx).
export { INPUT_TYPES } from '@shared/interface';
export type { Control } from '@shared/interface';

export const CONTROL_TYPES: { type: string; label: string; icon: string; w: number; h: number; group: string }[] = [
  { type: 'heading', label: 'Heading', icon: 'type', w: 360, h: 40, group: 'Basic' },
  { type: 'label', label: 'Text / Label', icon: 'type', w: 240, h: 28, group: 'Basic' },
  { type: 'icon', label: 'Icon', icon: 'star', w: 48, h: 48, group: 'Basic' },
  { type: 'badge', label: 'Badge', icon: 'dot', w: 110, h: 28, group: 'Basic' },
  { type: 'image', label: 'Image', icon: 'image', w: 200, h: 140, group: 'Basic' },
  { type: 'text', label: 'Text box', icon: 'edit', w: 260, h: 58, group: 'Input' },
  { type: 'number', label: 'Number', icon: 'hash', w: 180, h: 58, group: 'Input' },
  { type: 'date', label: 'Date', icon: 'calendar', w: 200, h: 58, group: 'Input' },
  { type: 'select', label: 'Drop-down', icon: 'list', w: 240, h: 58, group: 'Input' },
  { type: 'checkbox', label: 'Check box', icon: 'check', w: 200, h: 30, group: 'Input' },
  { type: 'radio', label: 'Radio group', icon: 'radio', w: 240, h: 70, group: 'Input' },
  { type: 'switch', label: 'Switch', icon: 'toggle', w: 180, h: 30, group: 'Input' },
  { type: 'textarea', label: 'Text area', icon: 'form', w: 360, h: 100, group: 'Input' },
  { type: 'search', label: 'Search', icon: 'search', w: 280, h: 58, group: 'Input' },
  { type: 'upload', label: 'File / image upload', icon: 'upload', w: 300, h: 90, group: 'Input' },
  { type: 'signature', label: 'Signature', icon: 'edit', w: 360, h: 210, group: 'Input' },
  { type: 'button', label: 'Button', icon: 'button', w: 140, h: 40, group: 'Action' },
  { type: 'table', label: 'Data table', icon: 'table', w: 560, h: 240, group: 'Data' },
  { type: 'chart', label: 'Chart', icon: 'chart', w: 420, h: 260, group: 'Charts' },
  { type: 'kpi', label: 'KPI card', icon: 'sigma', w: 200, h: 100, group: 'Charts' },
  { type: 'isokpi', label: 'ISO 22400 KPI', icon: 'gauge', w: 240, h: 110, group: 'Charts' },
  { type: 'progress', label: 'Progress bar', icon: 'percent', w: 260, h: 44, group: 'Charts' },
  { type: 'card', label: 'Card', icon: 'layers', w: 400, h: 220, group: 'Layout' },
  { type: 'hero', label: 'Hero banner', icon: 'rocket', w: 900, h: 160, group: 'Layout' },
  { type: 'box', label: 'Group box', icon: 'grid', w: 400, h: 200, group: 'Layout' },
  { type: 'divider', label: 'Divider', icon: 'menu', w: 400, h: 10, group: 'Layout' },
  { type: 'tabs', label: 'Tabs', icon: 'layers', w: 480, h: 40, group: 'Layout' },
  { type: 'component', label: 'Component', icon: 'layers', w: 400, h: 200, group: 'Components' }
];
const ctInfo = (t: string) => CONTROL_TYPES.find((c) => c.type === t) || CONTROL_TYPES[0];

const DEVICES: { id: string; icon: string; label: string; w: number | null }[] = [
  { id: 'desktop', icon: 'desktop', label: 'Desktop (design width)', w: null },
  { id: 'tablet', icon: 'tablet', label: 'Tablet 768 px', w: 768 },
  { id: 'phone', icon: 'phone', label: 'Phone 390 px', w: 390 }
];
const GROUPS = ['Basic', 'Input', 'Action', 'Data', 'Charts', 'Layout', 'Components'];
const within = (a: Control, b: Control) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;
const bounds = (cs: Control[]) => {
  const x = Math.min(...cs.map((c) => c.x)); const y = Math.min(...cs.map((c) => c.y));
  return { x, y, w: Math.max(...cs.map((c) => c.x + c.w)) - x, h: Math.max(...cs.map((c) => c.y + c.h)) - y };
};
// Copied controls, kept for pasting into any page of this session.
let clipboard: Control[] = [];

// Page templates: a complete, themed, responsive starting point.
type Tpl = Omit<Control, 'id'>;
export const TEMPLATES: { id: string; label: string; text: string; icon: string; theme: string | null; build(kind: string): { page: any; controls: Tpl[] } }[] = [
  { id: 'blank', label: 'Blank modern page', text: 'Light theme, responsive, empty', icon: 'file', theme: 'light', build: () => ({ page: { theme: 'light', responsive: true, width: 1000, height: 640 }, controls: [] }) },
  { id: 'form', label: 'Data entry form', text: 'Fields in a card, Save and Clear', icon: 'form', theme: 'light', build: (kind) => ({
    page: { theme: 'light', responsive: true, width: 1000, height: 600, accent: '#2563eb' },
    controls: [
      { type: 'heading', x: 40, y: 30, w: 600, h: 40, text: 'New record', size: 26, anim: 'fade' },
      { type: 'label', x: 40, y: 72, w: 600, h: 24, text: 'Fill in the details and press Save.', fg: '#5d6b80' },
      { type: 'card', x: 40, y: 120, w: 920, h: 380, label: 'Details', sub: 'Fields marked * are required', icon: 'form', anim: 'rise' },
      { type: 'text', x: 60, y: 190, w: 430, h: 58, label: 'Name', bind: 'name', required: true },
      { type: 'text', x: 510, y: 190, w: 430, h: 58, label: 'Email', bind: 'email' },
      { type: 'date', x: 60, y: 270, w: 430, h: 58, label: 'Date', bind: 'date' },
      { type: 'select', x: 510, y: 270, w: 430, h: 58, label: 'Category', bind: 'category', options: 'A, B, C' },
      { type: 'textarea', x: 60, y: 350, w: 880, h: 120, label: 'Notes', bind: 'notes' },
      { type: 'button', x: 720, y: 530, w: 110, h: 42, label: 'Clear', action: 'clear', bg: '#e9eef6', fg: '#1b2536' },
      { type: 'button', x: 850, y: 530, w: 110, h: 42, label: 'Save', icon: 'save', action: kind === 'form' ? 'submit' : 'activity' }
    ]
  }) },
  { id: 'dashboard', label: 'Analytics dashboard', text: 'Hero, KPI cards, charts and a table', icon: 'chart', theme: 'midnight', build: () => ({
    page: { theme: 'midnight', responsive: true, width: 1000, height: 780 },
    controls: [
      { type: 'hero', x: 30, y: 24, w: 940, h: 130, text: 'Operations overview', sub: 'Live figures from your business data', icon: 'chart', anim: 'rise' },
      { type: 'kpi', x: 30, y: 180, w: 220, h: 100, label: 'Total records', agg: 'count', anim: 'rise' },
      { type: 'kpi', x: 270, y: 180, w: 220, h: 100, label: 'Today', agg: 'count', anim: 'rise', color: '#22d3ee' },
      { type: 'kpi', x: 510, y: 180, w: 220, h: 100, label: 'Open', agg: 'count', anim: 'rise', color: '#f5c518' },
      { type: 'kpi', x: 750, y: 180, w: 220, h: 100, label: 'Done', agg: 'count', anim: 'rise', color: '#22d36b' },
      { type: 'chart', x: 30, y: 305, w: 560, h: 260, label: 'By category', chart: 'bar', agg: 'count', anim: 'fade', color: '#8b5cf6' },
      { type: 'chart', x: 610, y: 305, w: 360, h: 260, label: 'Share', chart: 'pie', agg: 'count', anim: 'fade' },
      { type: 'table', x: 30, y: 590, w: 940, h: 170, label: 'Latest', source: 'table', pageSize: 5 }
    ]
  }) },
  { id: 'master', label: 'List and details', text: 'A table; the chosen row in a card', icon: 'table', theme: 'ocean', build: () => ({
    page: { theme: 'ocean', responsive: true, width: 1000, height: 540 },
    controls: [
      { type: 'heading', x: 30, y: 24, w: 600, h: 40, text: 'Records', size: 26 },
      { type: 'badge', x: 860, y: 32, w: 110, h: 28, text: 'Live', icon: 'dot', color: '#14b8a6' },
      { type: 'table', x: 30, y: 80, w: 580, h: 420, label: 'All records', source: 'table', pageSize: 10, bind: 'selected' },
      { type: 'card', x: 630, y: 80, w: 340, h: 420, label: 'Selected', sub: 'Click a row in the list', icon: 'eye' },
      { type: 'label', x: 650, y: 150, w: 300, h: 260, text: '{{selected}}' },
      { type: 'button', x: 650, y: 430, w: 140, h: 40, label: 'Refresh', icon: 'refresh', action: 'refresh' }
    ]
  }) },
  { id: 'landing', label: 'Welcome page', text: 'A hero with a call to action and feature cards', icon: 'rocket', theme: 'sunset', build: () => ({
    page: { theme: 'sunset', responsive: true, width: 1000, height: 460 },
    controls: [
      { type: 'hero', x: 30, y: 24, w: 940, h: 220, text: 'Welcome', sub: 'Everything your team needs, in one place.', icon: 'rocket', size: 38, anim: 'rise' },
      { type: 'button', x: 58, y: 180, w: 160, h: 44, label: 'Get started', icon: 'play', action: 'activity', bg: '#ffffff', fg: '#3b2416' },
      { type: 'card', x: 30, y: 270, w: 300, h: 150, label: 'Fast', sub: 'Works offline and syncs when connected', icon: 'zap', anim: 'rise' },
      { type: 'card', x: 350, y: 270, w: 300, h: 150, label: 'Secure', sub: 'Roles and permissions for every user', icon: 'shield', anim: 'rise' },
      { type: 'card', x: 670, y: 270, w: 300, h: 150, label: 'Insightful', sub: 'Live charts from your own data', icon: 'chart', anim: 'rise' }
    ]
  }) }
];

// Horizontal or vertical ruler with a tick every 10 px and a label every 100 px (design units).
function Ruler({ length, zoom, vertical }: { length: number; zoom: number; vertical?: boolean }) {
  const marks: number[] = [];
  for (let v = 0; v <= length; v += 50) marks.push(v);
  return (
    <div className={'ruler ' + (vertical ? 'v' : 'h')} style={vertical ? { height: length * zoom, backgroundSize: '100% ' + 10 * zoom + 'px' } : { width: length * zoom, backgroundSize: 10 * zoom + 'px 100%' }}>
      {marks.map((m) => <span key={m} className={m % 100 ? 'minor' : ''} style={vertical ? { top: m * zoom } : { left: m * zoom }}>{m % 100 ? '' : m}</span>)}
    </div>
  );
}

// Icon chooser: every icon of the Eagle icon set, searchable.
export function IconPicker({ value, onValue, disabled }: { value?: string; onValue(v: string): void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const names = ICON_NAMES.filter((n) => !q || n.toLowerCase().indexOf(q.toLowerCase()) >= 0);
  return (
    <div className="icon-pick">
      <button className="icon-pick-btn" disabled={disabled} onClick={() => setOpen(!open)}>{value ? <Icon name={value} size={16} /> : null}<span>{value || '(none)'}</span><Icon name="chevronDown" size={12} /></button>
      {open ? (
        <div className="icon-pick-pop">
          <input autoFocus placeholder="Search icons" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="icon-pick-grid">
            <button title="No icon" onClick={() => { onValue(''); setOpen(false); }}><Icon name="x" size={16} /></button>
            {names.map((n) => <button key={n} title={n} className={n === value ? 'on' : ''} onClick={() => { onValue(n); setOpen(false); }}><Icon name={n} size={18} /></button>)}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ColorRow({ label, value, fallback, onValue, disabled }: { label: string; value?: string; fallback: string; onValue(v: string | undefined): void; disabled?: boolean }) {
  return (
    <PropRow label={label}>
      <input type="color" value={value || fallback} disabled={disabled} onChange={(e) => onValue(e.target.value)} />
      <span className="dim small mono">{value || 'theme'}</span>
      {value ? <button className="x" title="Use the theme's colour" disabled={disabled} onClick={() => onValue(undefined)}><Icon name="x" size={12} /></button> : null}
    </PropRow>
  );
}

export default function InterfaceDesigner({ res, content, setContent, active, readOnly, register }: DesignerProps) {
  const ws = useWs();
  const [mode, setMode] = useState('design');
  const expert = useExpert(); // the generated code, hand-written CSS and the raw definition are for experts
  const [side, setSide] = useState('props');
  const [sels, setSels] = useState<string[]>([]);
  const [zoom, setZoom] = useState(1);
  const [device, setDevice] = useState('desktop');
  const [q, setQ] = useState('');
  const [guides, setGuides] = useState<{ x: number[]; y: number[] }>({ x: [], y: [] });
  const [marquee, setMarquee] = useState<null | { x0: number; y0: number; x1: number; y1: number }>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const drag = useRef<null | { ids: string[]; mode: 'move' | 'resize' | 'page'; sx: number; sy: number; orig: Control[]; moved: boolean; axis?: string; w0?: number; h0?: number }>(null);
  const undo = useRef<any[]>([]); const redo = useRef<any[]>([]); const lastPush = useRef(0);
  const tables = useLoad(() => get<{ items: { name: string }[] }>('/data/tables').catch(() => ({ items: [] })), []);
  const activities = useLoad(() => get<{ items: Activity[] }>('/activities'), []);
  // Reusable components (interfaces of kind component), drawn where a component control is placed.
  const comps = useLoad(() => get<{ items: { code: string; name: string; content: any }[] }>('/resources?kind=component&content=1').catch(() => ({ items: [] as { code: string; name: string; content: any }[] })), [mode]);
  const compItems = (comps.data ? comps.data.items : []).filter((x) => !(res.kind === 'component' && x.code === res.code));
  const compLib: Record<string, any> = {}; compItems.forEach((x) => { compLib[x.code] = x.content; });
  const controls: Control[] = content.controls || [];
  const width = content.width || 800; const height = content.height || 500;

  // Every change goes through commit, which keeps the undo history (quick successive edits count as one step).
  const commit = (next: any, coalesce?: boolean) => {
    const now = Date.now();
    if (!coalesce || now - lastPush.current > 700) { undo.current.push(content); if (undo.current.length > 100) undo.current.shift(); redo.current = []; }
    lastPush.current = coalesce ? now : 0;
    setContent(next);
  };
  const set = (patch: any) => commit(Object.assign({}, content, patch), true);
  const setControls = (cs: Control[], coalesce?: boolean) => commit(Object.assign({}, content, { controls: cs }), coalesce);
  const doUndo = () => { const p = undo.current.pop(); if (p) { redo.current.push(content); lastPush.current = 0; setContent(p); } };
  const doRedo = () => { const p = redo.current.pop(); if (p) { undo.current.push(content); lastPush.current = 0; setContent(p); } };

  const selList = controls.filter((c) => sels.indexOf(c.id) >= 0);
  const selC = selList.length === 1 ? selList[0] : null;
  const upd = (patch: Partial<Control>) => selC && setControls(controls.map((c) => (c.id === selC.id ? Object.assign({}, c, patch) : c)), true);
  const updMany = (fn: (c: Control) => Partial<Control> | null) => setControls(controls.map((c) => { if (sels.indexOf(c.id) < 0) return c; const p = fn(c); return p ? Object.assign({}, c, p) : c; }));
  const kindLabel = res.kind === 'form' ? 'Form' : res.kind === 'dashboard' ? 'Dashboard' : res.kind === 'component' ? 'Component' : 'Page';
  const actOptions = (activities.data ? activities.data.items : []).map((a) => ({ value: a.code, label: a.code + ' · ' + a.name }));
  // A container moves with everything drawn inside it.
  const withChildren = (ids: string[]) => {
    const out = ids.slice();
    controls.forEach((p) => { if (ids.indexOf(p.id) >= 0 && CONTAINER_TYPES.indexOf(p.type) >= 0) controls.forEach((c) => { if (c !== p && out.indexOf(c.id) < 0 && c.w * c.h < p.w * p.h && within(c, p)) out.push(c.id); }); });
    return out;
  };

  useEffect(() => { register({ run: () => setMode('preview'), test: () => setMode('preview'), preview: () => setMode('preview') }); }, [register]);
  useEffect(() => { ws.setStatus({ [kindLabel]: res.code, Mode: mode === 'design' ? 'Design' : mode, Controls: String(controls.length), Selected: String(sels.length), Size: width + ' × ' + height, Layout: content.responsive ? 'Responsive' : 'Fixed' }); }, [mode, controls.length, sels.length, width, height, content.responsive]); // eslint-disable-line react-hooks/exhaustive-deps

  const add = (type: string, x?: number, y?: number) => {
    if (readOnly) return;
    const info = ctInfo(type);
    const n = controls.filter((c) => c.type === type).length + 1;
    const c: Control = { id: uid(type), type, x: Math.round((x === undefined ? 20 : x) / 10) * 10, y: Math.round((y === undefined ? 20 + controls.reduce((m, o) => Math.max(m, o.y + o.h), 0) : y) / 10) * 10, w: Math.min(info.w, width), h: info.h, label: info.label + (type === 'heading' ? '' : ' ' + n) };
    if (INPUT_TYPES.indexOf(type) >= 0) c.bind = type + n;
    if (type === 'heading') c.text = content.title || res.name;
    if (type === 'label') c.text = 'Text';
    if (type === 'radio') c.options = 'Option A, Option B';
    if (type === 'progress') { c.bind = 'progress'; c.label = 'Progress'; }
    if (type === 'button') { c.label = res.kind === 'form' ? 'Submit' : 'Run'; c.action = res.kind === 'form' ? 'submit' : 'activity'; }
    if (type === 'table') { c.source = 'table'; c.pageSize = 10; }
    if (type === 'chart') { c.chart = 'bar'; c.agg = 'sum'; }
    if (type === 'kpi') { c.agg = 'count'; c.label = 'Total'; }
    if (type === 'isokpi') { c.kpi = 'oee'; c.label = 'OEE'; c.target = 85; c.mapping = {}; }
    if (type === 'icon') { c.icon = 'star'; delete c.label; }
    if (type === 'badge') { c.text = 'New'; delete c.label; }
    if (type === 'card') { c.label = 'Card ' + n; c.sub = 'Description'; c.icon = 'layers'; }
    if (type === 'hero') { c.text = content.title || res.name; c.sub = 'A short, friendly introduction'; delete c.label; }
    // Containers go behind the controls already there, so dropping a card over fields frames them.
    setControls(CONTAINER_TYPES.indexOf(type) >= 0 ? [c].concat(controls) : controls.concat([c])); setSels([c.id]);
  };
  const order = (front: boolean) => { if (!selList.length) return; const rest = controls.filter((c) => sels.indexOf(c.id) < 0); setControls(front ? rest.concat(selList) : selList.concat(rest)); };
  const paste = (list: Control[]) => {
    if (readOnly || !list.length) return;
    const taken = new Set(controls.map((c) => c.bind).filter(Boolean));
    const copies = list.map((c) => { const n = Object.assign({}, c, { id: uid(c.type), x: c.x + 20, y: c.y + 20 }); if (n.bind && INPUT_TYPES.indexOf(n.type) >= 0) { let b = n.bind; let i = 2; while (taken.has(b)) b = c.bind + '_' + i++; n.bind = b; taken.add(b); } return n; });
    setControls(controls.concat(copies)); setSels(copies.map((c) => c.id));
  };
  const duplicate = () => paste(controls.filter((c) => withChildren(sels).indexOf(c.id) >= 0));
  const remove = () => { if (!sels.length) return; const gone = withChildren(sels); setControls(controls.filter((c) => gone.indexOf(c.id) < 0)); setSels([]); };
  const align = (how: 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom') => {
    const b = bounds(selList);
    updMany((c) => how === 'left' ? { x: b.x } : how === 'right' ? { x: b.x + b.w - c.w } : how === 'center' ? { x: Math.round(b.x + (b.w - c.w) / 2) } : how === 'top' ? { y: b.y } : how === 'bottom' ? { y: b.y + b.h - c.h } : { y: Math.round(b.y + (b.h - c.h) / 2) });
  };
  const distribute = (axis: 'x' | 'y') => {
    const list = selList.slice().sort((a, b) => a[axis] - b[axis]);
    const size = axis === 'x' ? 'w' : 'h';
    const b = bounds(list); const total = list.reduce((s, c) => s + c[size], 0);
    const gap = ((axis === 'x' ? b.w : b.h) - total) / Math.max(1, list.length - 1);
    let pos = axis === 'x' ? b.x : b.y; const at: Record<string, number> = {};
    list.forEach((c) => { at[c.id] = Math.round(pos); pos += c[size] + gap; });
    updMany((c) => ({ [axis]: at[c.id] }));
  };
  const sameSize = (dim: 'w' | 'h') => { const ref = selList[0]; updMany((c) => (c === ref ? null : { [dim]: ref[dim] })); };
  const exportTsx = async () => {
    const r = await bridge.saveFile({ defaultName: componentName(res.code) + '.tsx', content: generateTsx(res, content), filters: [{ name: 'TypeScript React', extensions: ['tsx'] }] });
    if (r.saved) ws.log('success', res.code, 'Component exported to ' + r.path);
  };
  const applyTemplate = (id: string) => {
    const t = TEMPLATES.find((x) => x.id === id); if (!t || readOnly) return;
    const b = t.build(res.kind);
    commit(Object.assign({}, content, { background: undefined, background2: undefined, accent: undefined }, b.page, { controls: b.controls.map((c) => Object.assign({ id: uid(c.type) }, c)) }));
    setSels([]); ws.log('info', res.code, 'Started from the template ' + t.label);
  };

  useEffect(() => {
    if (!active || mode !== 'design') return undefined;
    const k = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || readOnly) return;
      const key = e.key.toLowerCase();
      if (e.ctrlKey && key === 'z' && !e.shiftKey) { e.preventDefault(); doUndo(); return; }
      if (e.ctrlKey && (key === 'y' || (key === 'z' && e.shiftKey))) { e.preventDefault(); doRedo(); return; }
      if (e.ctrlKey && key === 'a') { e.preventDefault(); setSels(controls.map((c) => c.id)); return; }
      if (e.ctrlKey && key === 'v') { e.preventDefault(); paste(clipboard); return; }
      if (e.key === 'Escape') { setSels([]); return; }
      if (!sels.length) return;
      if (e.ctrlKey && key === 'c') { e.preventDefault(); clipboard = controls.filter((c) => withChildren(sels).indexOf(c.id) >= 0).map((c) => Object.assign({}, c)); ws.toast(clipboard.length + ' copied'); return; }
      if (e.ctrlKey && key === 'x') { e.preventDefault(); clipboard = controls.filter((c) => withChildren(sels).indexOf(c.id) >= 0).map((c) => Object.assign({}, c)); remove(); return; }
      if (e.ctrlKey && key === 'd') { e.preventDefault(); duplicate(); return; }
      if (e.key === 'Delete') { remove(); return; }
      const step = e.shiftKey ? 10 : 1;
      const mv: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      if (mv[e.key]) {
        e.preventDefault(); const ids = withChildren(sels);
        setControls(controls.map((c) => (ids.indexOf(c.id) < 0 || c.locked ? c : Object.assign({}, c, { x: Math.max(0, c.x + mv[e.key][0]), y: Math.max(0, c.y + mv[e.key][1]) }))), true);
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  const many = selList.length > 1;
  useToolbox(() => ({ title: kindLabel + ' Tools', groups: [
    { label: 'Edit', items: [
      { icon: 'undo', label: 'Undo', disabled: readOnly || !undo.current.length, title: 'Undo (Ctrl+Z)', run: doUndo },
      { icon: 'redo', label: 'Redo', disabled: readOnly || !redo.current.length, title: 'Redo (Ctrl+Y)', run: doRedo },
      { icon: 'copy', label: 'Duplicate', disabled: readOnly || !sels.length, title: 'Duplicate (Ctrl+D)', run: duplicate },
      { icon: 'trash', label: 'Delete', disabled: readOnly || !sels.length, title: 'Delete (Del)', run: remove },
      { icon: 'layers', label: 'To Front', disabled: readOnly || !sels.length, run: () => order(true) },
      { icon: 'layers', label: 'To Back', disabled: readOnly || !sels.length, run: () => order(false) }
    ] },
    { label: 'Arrange', items: [
      { icon: 'chevronLeft', label: 'Align Left', disabled: readOnly || !many, run: () => align('left') },
      { icon: 'pin', label: 'Align Center', disabled: readOnly || !many, run: () => align('center') },
      { icon: 'chevronRight', label: 'Align Right', disabled: readOnly || !many, run: () => align('right') },
      { icon: 'upload', label: 'Align Top', disabled: readOnly || !many, run: () => align('top') },
      { icon: 'minimize', label: 'Align Middle', disabled: readOnly || !many, run: () => align('middle') },
      { icon: 'download', label: 'Align Bottom', disabled: readOnly || !many, run: () => align('bottom') },
      { icon: 'grid', label: 'Distribute ↔', disabled: readOnly || selList.length < 3, title: 'Equal horizontal spacing', run: () => distribute('x') },
      { icon: 'list', label: 'Distribute ↕', disabled: readOnly || selList.length < 3, title: 'Equal vertical spacing', run: () => distribute('y') },
      { icon: 'ruler', label: 'Same Width', disabled: readOnly || !many, title: 'Width of the first selected control', run: () => sameSize('w') },
      { icon: 'sliders', label: 'Same Height', disabled: readOnly || !many, title: 'Height of the first selected control', run: () => sameSize('h') },
      { icon: 'expand', label: 'Center', disabled: readOnly || !sels.length, title: 'Center horizontally on the page', run: () => { const b = bounds(selList); const dx = Math.round((width - b.w) / 2) - b.x; const ids = withChildren(sels); setControls(controls.map((c) => (ids.indexOf(c.id) >= 0 ? Object.assign({}, c, { x: c.x + dx }) : c))); } }
    ] },
    { label: 'Page', items: [
      { icon: 'template', label: 'Templates', disabled: readOnly || controls.length > 0, title: 'Start from a template (empty pages)', run: () => setMode('design') },
      { icon: 'ruler', label: 'Fit Canvas', disabled: readOnly || !controls.length, title: 'Resize the canvas to its controls', run: () => set({ width: Math.max(200, controls.reduce((m, c) => Math.max(m, c.x + c.w), 0) + 20), height: Math.max(150, controls.reduce((m, c) => Math.max(m, c.y + c.h), 0) + 20) }) },
      { icon: 'eye', label: 'Preview', run: () => setMode('preview') },
      ...(expert ? [{ icon: 'code', label: 'Code (TSX)', run: () => setMode('code') }] : []),
      { icon: 'download', label: 'Export TSX', run: () => { exportTsx().catch((e) => ws.toast(errorText(e), 'error')); } }
    ] }
  ] }), [readOnly, sels, controls, width, content]);

  // Canvas coordinates (design units) of a mouse event.
  const at = (e: { clientX: number; clientY: number }) => { const r = canvas.current!.getBoundingClientRect(); return { x: (e.clientX - r.left) / zoom, y: (e.clientY - r.top) / zoom }; };
  const onCtlDown = (e: React.MouseEvent, c: Control, m: 'move' | 'resize') => {
    e.stopPropagation();
    if (e.button !== 0) return;
    let next = sels;
    if (e.ctrlKey || e.shiftKey) { setSels((s) => (s.indexOf(c.id) >= 0 ? s.filter((x) => x !== c.id) : s.concat([c.id]))); return; }
    if (sels.indexOf(c.id) < 0) { next = [c.id]; setSels(next); }
    if (readOnly) return;
    const ids = m === 'resize' ? [c.id] : withChildren(next).filter((id) => { const x = controls.find((o) => o.id === id); return x && !x.locked; });
    if (!ids.length) return;
    drag.current = { ids, mode: m, sx: e.clientX, sy: e.clientY, orig: controls.filter((o) => ids.indexOf(o.id) >= 0), moved: false };
  };
  // The form's own size: dragged by the handles on its right edge, bottom edge and corner (10 px steps).
  const onPageDown = (e: React.MouseEvent, axis: 'x' | 'y' | 'xy') => {
    e.stopPropagation(); e.preventDefault();
    if (e.button !== 0 || readOnly) return;
    drag.current = { ids: [], mode: 'page', axis, sx: e.clientX, sy: e.clientY, orig: [], moved: false, w0: width, h0: height };
  };
  const onCanvasDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    const p = at(e); setMarquee({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
    if (!e.ctrlKey && !e.shiftKey) setSels([]);
  };
  const onMouseMove = (e: React.MouseEvent) => {
    if (marquee) { const p = at(e); setMarquee(Object.assign({}, marquee, { x1: p.x, y1: p.y })); return; }
    const d = drag.current; if (!d) return;
    const dx = (e.clientX - d.sx) / zoom; const dy = (e.clientY - d.sy) / zoom;
    if (!d.moved && Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
    if (!d.moved) { undo.current.push(content); redo.current = []; d.moved = true; }
    const snap10 = (v: number) => Math.round(v / 10) * 10;
    if (d.mode === 'page') {
      const next: any = {};
      if (d.axis !== 'y') next.width = Math.min(4000, Math.max(200, snap10(d.w0! + dx)));
      if (d.axis !== 'x') next.height = Math.min(4000, Math.max(150, snap10(d.h0! + dy)));
      setContent(Object.assign({}, content, next));
      return;
    }
    if (d.mode === 'resize') {
      const o = d.orig[0];
      setContent(Object.assign({}, content, { controls: controls.map((c) => (c.id !== o.id ? c : Object.assign({}, c, { w: Math.max(20, snap10(o.w + dx)), h: Math.max(10, snap10(o.h + dy)) }))) }));
      return;
    }
    // Smart guides: edges and centres line up with other controls and with the page; otherwise a 10 px grid.
    const b = bounds(d.orig); const others = controls.filter((c) => d.ids.indexOf(c.id) < 0 && !c.hidden);
    const xs = [0, width / 2, width].concat(...others.map((c) => [c.x, c.x + c.w / 2, c.x + c.w]));
    const ys = [0].concat(...others.map((c) => [c.y, c.y + c.h / 2, c.y + c.h]));
    const fit = (start: number, size: number, lines: number[]) => {
      let best: { pos: number; line: number } | null = null; let dist = 6 / zoom;
      [0, size / 2, size].forEach((off) => lines.forEach((l) => { const dd = Math.abs(start + off - l); if (dd < dist) { dist = dd; best = { pos: l - off, line: l }; } }));
      return best as { pos: number; line: number } | null;
    };
    const gx = fit(b.x + dx, b.w, xs); const gy = fit(b.y + dy, b.h, ys);
    const nx = gx ? gx.pos : snap10(b.x + dx); const ny = gy ? gy.pos : snap10(b.y + dy);
    const ddx = Math.max(-b.x, Math.round(nx - b.x)); const ddy = Math.max(-b.y, Math.round(ny - b.y));
    setGuides({ x: gx ? [gx.line] : [], y: gy ? [gy.line] : [] });
    const orig = new Map(d.orig.map((o) => [o.id, o] as [string, Control]));
    setContent(Object.assign({}, content, { controls: controls.map((c) => { const o = orig.get(c.id); return o ? Object.assign({}, c, { x: o.x + ddx, y: o.y + ddy }) : c; }) }));
  };
  const onMouseUp = () => {
    if (marquee) {
      const x0 = Math.min(marquee.x0, marquee.x1); const x1 = Math.max(marquee.x0, marquee.x1); const y0 = Math.min(marquee.y0, marquee.y1); const y1 = Math.max(marquee.y0, marquee.y1);
      if (x1 - x0 > 3 || y1 - y0 > 3) {
        const hit = controls.filter((c) => c.x < x1 && c.x + c.w > x0 && c.y < y1 && c.y + c.h > y0).map((c) => c.id);
        setSels((s) => Array.from(new Set(s.concat(hit))));
      }
      setMarquee(null);
    }
    drag.current = null; setGuides({ x: [], y: [] });
  };

  const dev = DEVICES.find((d) => d.id === device)!;
  const frameW = dev.w || width;
  const flowDesign = !!content.responsive && device !== 'desktop' && frameW < width;
  const lib = CONTROL_TYPES.filter((c) => !q || (c.label + ' ' + c.type + ' ' + c.group).toLowerCase().indexOf(q.toLowerCase()) >= 0);
  const events: { source: string; event: string; action: string }[] = [];
  if (content.onLoad && content.onLoad.activity) events.push({ source: kindLabel, event: 'Load', action: 'Run ' + content.onLoad.activity + ' → ' + (content.onLoad.resultTo || 'data') });
  if (res.kind === 'form' && content.submit && content.submit.activity) events.push({ source: kindLabel, event: 'Submit', action: 'Run ' + content.submit.activity + ' → ' + (content.submit.resultTo || 'result') });
  if (res.kind === 'dashboard' && content.refreshSec) events.push({ source: kindLabel, event: 'Timer (' + content.refreshSec + ' s)', action: 'Refresh data' });
  controls.filter((c) => c.type === 'button').forEach((c) => events.push({ source: c.label || c.id, event: 'Click', action: c.action === 'activity' ? 'Run ' + (c.activity || '(not set)') + ' → ' + (c.resultTo || 'result') : c.action === 'submit' ? 'Submit form' : c.action === 'clear' ? 'Clear fields' : 'Refresh data' }));
  controls.filter((c) => c.type === 'table' && c.bind).forEach((c) => events.push({ source: c.label || c.id, event: 'Row select', action: 'Set ' + c.bind }));
  const bindings = controls.filter((c) => c.bind || c.table || c.variable || c.activity);
  const theme = themeOf(content);
  const pageCls = 'ui-canvas theme-' + (content.theme || 'eagle') + (theme ? ' themed' : '');
  const ctlName = (c: Control) => c.label || c.text || ctInfo(c.type).label;

  const formProps = (
    <>
      <PropSection title="General">
        <PropRow label="Title"><Input value={content.title || ''} disabled={readOnly} onValue={(v) => set({ title: v })} /></PropRow>
        <PropRow label="Width"><Input type="number" value={width} disabled={readOnly} onValue={(v) => set({ width: Math.max(200, Number(v) || 800) })} /></PropRow>
        <PropRow label="Height"><Input type="number" value={height} disabled={readOnly} onValue={(v) => set({ height: Math.max(150, Number(v) || 500) })} /></PropRow>
        <PropRow label="Responsive"><Toggle value={!!content.responsive} disabled={readOnly} onValue={(v) => set({ responsive: v || undefined })} /><span className="dim small">{content.responsive ? 'reflows on tablets and phones' : 'fixed; scaled down on small screens'}</span></PropRow>
      </PropSection>
      <PropSection title="Theme">
        <div className="theme-gallery">
          <button className={'theme-swatch' + (!theme ? ' on' : '')} disabled={readOnly} title="The application's own look" onClick={() => set({ theme: undefined })}><span className="sw" style={{ background: 'repeating-linear-gradient(45deg, #8da4c8 0 4px, transparent 4px 8px)' }} /><small>App look</small></button>
          {THEMES.map((t) => (
            <button key={t.id} className={'theme-swatch' + (theme && theme.id === t.id ? ' on' : '')} disabled={readOnly} title={t.label} onClick={() => set({ theme: t.id, background: undefined, background2: undefined, accent: undefined })}>
              <span className="sw" style={{ background: t.bgImage || t.bg }}><i style={{ background: t.surface, borderColor: t.line }} /><b style={{ background: t.accent }} /></span><small>{t.label}</small>
            </button>
          ))}
        </div>
        <ColorRow label="Accent" value={content.accent} fallback={theme ? theme.accent : '#1e8bff'} disabled={readOnly} onValue={(v) => set({ accent: v })} />
        <PropRow label="Font"><Select value={content.font || ''} disabled={readOnly} placeholder="Theme default" onValue={(v) => set({ font: v || undefined })} options={FONTS.map((f) => ({ value: f.id, label: f.label }))} /></PropRow>
        <PropRow label="Corners"><Input type="number" value={content.radius !== undefined ? content.radius : theme ? theme.radius : ''} placeholder="theme" disabled={readOnly} onValue={(v) => set({ radius: v === '' ? undefined : Math.max(0, Math.min(40, Number(v) || 0)) })} /></PropRow>
        <ColorRow label="Background" value={content.background} fallback={theme ? theme.bg : '#0b1a33'} disabled={readOnly} onValue={(v) => set({ background: v, background2: v ? content.background2 : undefined })} />
        {content.background ? <ColorRow label="Gradient to" value={content.background2} fallback={content.background} disabled={readOnly} onValue={(v) => set({ background2: v })} /> : null}
        <PropRow label="Font size"><Input type="number" value={content.fontSize || 13} disabled={readOnly} onValue={(v) => set({ fontSize: Math.min(24, Math.max(9, Number(v) || 13)) })} /></PropRow>
      </PropSection>
      {res.kind === 'form' ? (
        <PropSection title="Submit">
          <Field label="Business Activity run on submit"><Select value={(content.submit || {}).activity || ''} disabled={readOnly} placeholder="(none)" onValue={(v) => set({ submit: Object.assign({}, content.submit, { activity: v }) })} options={actOptions} /></Field>
          <Field label="Store result in variable"><Input value={(content.submit || {}).resultTo || ''} disabled={readOnly} onValue={(v) => set({ submit: Object.assign({}, content.submit, { resultTo: v }) })} placeholder="result" /></Field>
          <p className="dim small">Submit sends every bound field (by its variable name) as the activity input; required fields are checked first.</p>
        </PropSection>
      ) : null}
      {res.kind === 'dashboard' ? <PropSection title="Data refresh"><Field label="Auto refresh (seconds, 0 = off)"><Input type="number" value={content.refreshSec || 0} disabled={readOnly} onValue={(v) => set({ refreshSec: Math.max(0, Number(v) || 0) })} /></Field></PropSection> : null}
      <PropSection title="Layers" count={controls.length}>
        <div className="layers">
          {controls.slice().reverse().map((c) => (
            <div key={c.id} className={'layer-row' + (sels.indexOf(c.id) >= 0 ? ' on' : '') + (c.hidden ? ' off' : '')} onClick={(e) => setSels(e.ctrlKey || e.shiftKey ? (sels.indexOf(c.id) >= 0 ? sels.filter((x) => x !== c.id) : sels.concat([c.id])) : [c.id])}>
              <Icon name={ctInfo(c.type).icon} size={13} /><span className="ellipsis grow">{ctlName(c)}</span><span className="dim small">{c.bind || c.table || ''}</span>
              <button className="x" title={c.hidden ? 'Show' : 'Hide'} disabled={readOnly} onClick={(e) => { e.stopPropagation(); setControls(controls.map((x) => (x.id === c.id ? Object.assign({}, x, { hidden: !x.hidden || undefined }) : x))); }}><Icon name={c.hidden ? 'eye' : 'eye'} size={12} style={{ opacity: c.hidden ? 0.35 : 1 }} /></button>
              <button className="x" title={c.locked ? 'Unlock' : 'Lock position'} disabled={readOnly} onClick={(e) => { e.stopPropagation(); setControls(controls.map((x) => (x.id === c.id ? Object.assign({}, x, { locked: !x.locked || undefined }) : x))); }}><Icon name="lock" size={12} style={{ opacity: c.locked ? 1 : 0.3 }} /></button>
            </div>
          ))}
          {!controls.length ? <div className="dim small">No controls yet.</div> : null}
        </div>
      </PropSection>
    </>
  );
  const eventsPanel = (
    <>
      <PropSection title={kindLabel + ' events'}>
        <Field label="On load: run activity" hint="Runs when the page opens; the result is stored in a variable"><Select value={(content.onLoad || {}).activity || ''} disabled={readOnly} placeholder="(none)" onValue={(v) => set({ onLoad: v ? Object.assign({}, content.onLoad, { activity: v }) : undefined })} options={actOptions} /></Field>
        {content.onLoad && content.onLoad.activity ? <Field label="Store result in"><Input value={content.onLoad.resultTo || ''} placeholder="data" disabled={readOnly} onValue={(v) => set({ onLoad: Object.assign({}, content.onLoad, { resultTo: v }) })} /></Field> : null}
      </PropSection>
      {selC && selC.type === 'button' ? <PropSection title={'Click: ' + (selC.label || selC.id)}><ControlProps c={selC} upd={upd} readOnly={readOnly} tables={[]} activities={activities.data ? activities.data.items : []} kind={res.kind} only="events" controls={controls} /></PropSection> : null}
      <PropSection title="All events" count={events.length}>{events.map((e, i) => <div key={i} className="list-row"><b>{e.event}</b><span className="dim ellipsis">{e.source}</span><span className="grow" /><small className="dim">{e.action}</small></div>)}{!events.length ? <div className="dim small">No events yet.</div> : null}</PropSection>
    </>
  );
  const multiProps = (
    <>
      <div className="props-title"><Icon name="layers" size={18} className="c-blue" /><b>{selList.length} controls selected</b></div>
      <PropSection title="Arrange">
        <div className="align-grid">
          {([['left', 'chevronLeft', 'Left'], ['center', 'pin', 'Center'], ['right', 'chevronRight', 'Right'], ['top', 'upload', 'Top'], ['middle', 'minimize', 'Middle'], ['bottom', 'download', 'Bottom']] as [any, string, string][]).map(([k, ic, l]) => <Btn key={k} small icon={ic} disabled={readOnly} onClick={() => align(k)}>{l}</Btn>)}
          <Btn small icon="grid" disabled={readOnly || selList.length < 3} onClick={() => distribute('x')}>Spread ↔</Btn>
          <Btn small icon="list" disabled={readOnly || selList.length < 3} onClick={() => distribute('y')}>Spread ↕</Btn>
          <Btn small icon="ruler" disabled={readOnly} onClick={() => sameSize('w')}>Same width</Btn>
          <Btn small icon="sliders" disabled={readOnly} onClick={() => sameSize('h')}>Same height</Btn>
        </div>
      </PropSection>
      <PropSection title="Appearance (all selected)">
        <PropRow label="Shadow"><Select value="" disabled={readOnly} placeholder="(keep)" onValue={(v) => updMany(() => ({ shadow: (v === 'none' ? undefined : v) as any }))} options={[{ value: 'none', label: 'None' }, { value: 'sm', label: 'Small' }, { value: 'md', label: 'Medium' }, { value: 'lg', label: 'Large' }, { value: 'glow', label: 'Glow' }]} /></PropRow>
        <PropRow label="Animation"><Select value="" disabled={readOnly} placeholder="(keep)" onValue={(v) => updMany(() => ({ anim: (v === 'none' ? undefined : v) as any }))} options={[{ value: 'none', label: 'None' }, { value: 'fade', label: 'Fade in' }, { value: 'rise', label: 'Rise' }, { value: 'zoom', label: 'Zoom' }, { value: 'slide', label: 'Slide in' }]} /></PropRow>
      </PropSection>
      <div className="row gap pad-s"><Btn small icon="copy" disabled={readOnly} onClick={duplicate}>Duplicate</Btn><Btn small icon="trash" kind="danger" disabled={readOnly} onClick={remove}>Delete</Btn></div>
    </>
  );

  // The controls of a placed component, drawn (not editable here) inside its frame.
  const componentInside = (c: Control): React.ReactNode | null => {
    const def = c.component ? compLib[c.component] : null;
    if (!def) return null;
    return <div className="comp-inner">{expandControls(def.controls || [], compLib, 1, [res.code, c.component as string]).map((k) => (
      <div key={k.id} className={'ui-ctl t-' + k.type} style={Object.assign({ position: 'absolute', left: k.x, top: k.y, width: k.w, height: k.h } as React.CSSProperties, ctlStyle(k))}><ControlView c={k} design /></div>))}</div>;
  };
  const designCtl = (c: Control, children: React.ReactNode | null, place: React.CSSProperties) => (
    <div key={c.id} className={'ui-ctl design t-' + c.type + (sels.indexOf(c.id) >= 0 ? ' sel' : '') + (c.hidden ? ' hidden-ctl' : '') + (c.locked ? ' locked' : '')} style={Object.assign({}, place, ctlStyle(c))} onMouseDown={(e) => onCtlDown(e, c, 'move')}>
      <ControlView c={c} design>{c.type === 'component' ? componentInside(c) : children}</ControlView>
      {selC && selC.id === c.id && !readOnly && !flowDesign && !c.locked ? <span className="resize" onMouseDown={(e) => onCtlDown(e, c, 'resize')} /> : null}
    </div>
  );

  return (
    <div className="designer-body">
      <Tabs value={mode} onChange={setMode} tabs={[{ id: 'design', label: 'Design', icon: 'edit' }, { id: 'code', label: 'Code (TSX)', icon: 'code', expert: true }, { id: 'style', label: 'Style (CSS)', icon: 'brush', expert: true }, { id: 'events', label: 'Events', icon: 'zap' }, { id: 'binding', label: 'Data Binding', icon: 'link' }, { id: 'preview', label: 'Preview (live)', icon: 'eye' }, { id: 'json', label: 'Definition', icon: 'braces', expert: true }].filter((t) => expert || !t.expert)}
        right={mode === 'design' || mode === 'preview' ? <>
          {DEVICES.map((d) => <button key={d.id} className={'dev-btn' + (device === d.id ? ' on' : '')} title={d.label} onClick={() => setDevice(d.id)}><Icon name={d.icon} size={15} /></button>)}
          <span className="dim small">{frameW} × {flowDesign ? 'auto' : height}</span>
          {mode === 'design' ? <><Btn small icon="undo" disabled={readOnly || !undo.current.length} onClick={doUndo} title="Undo (Ctrl+Z)" /><Btn small icon="redo" disabled={readOnly || !redo.current.length} onClick={doRedo} title="Redo (Ctrl+Y)" />
            <Btn small icon="zoomOut" onClick={() => setZoom(Math.max(0.4, zoom - 0.1))} /><span className="dim small">{Math.round(zoom * 100)}%</span><Btn small icon="zoomIn" onClick={() => setZoom(Math.min(1.6, zoom + 0.1))} /></> : null}
        </> : null} />
      {mode === 'design' ? (
        <div className="ui-layout">
          <aside className="palette">
            <div className="pal-search"><Icon name="search" size={13} /><input placeholder="Search components" value={q} onChange={(e) => setQ(e.target.value)} /></div>
            {GROUPS.map((g) => lib.some((c) => c.group === g) ? (
              <React.Fragment key={g}>
                <h5>{g}</h5>
                <div className="pal-grid">
                  {lib.filter((c) => c.group === g).map((c) => (
                    <button key={c.type} disabled={readOnly} draggable={!readOnly} title={c.label} onClick={() => add(c.type)} onDragStart={(e) => e.dataTransfer.setData('text/ui-control', c.type)}><span className="pal-icon"><Icon name={c.icon} size={15} /></span>{c.label}</button>
                  ))}
                </div>
              </React.Fragment>
            ) : null)}
          </aside>
          {flowDesign ? (
            <div className="ui-canvas-wrap flow-wrap" onMouseDown={() => setSels([])}>
              <div className="flow-note"><Icon name={dev.icon} size={14} />{dev.label}: the page reflows by itself. Click a control to edit it; move and size controls in the desktop view.</div>
              <div className={pageCls + ' flow design'} style={Object.assign({ width: frameW }, pageStyle(content))}>
                <FlowView rows={flowLayout(controls, width)} ratio={frameW / width} draw={designCtl} />
              </div>
            </div>
          ) : (
            <div className="ui-canvas-wrap ruled" onMouseMove={onMouseMove} onMouseUp={onMouseUp} onMouseLeave={onMouseUp}
              onDragOver={(e) => e.preventDefault()} onDrop={(e) => { const t = e.dataTransfer.getData('text/ui-control'); if (t && canvas.current) { const p = at(e); add(t, p.x, p.y); } }}>
              <div className="ruler-corner" />
              <Ruler length={Math.max(frameW, width)} zoom={zoom} />
              <Ruler length={height} zoom={zoom} vertical />
              <div ref={canvas} className={pageCls} style={Object.assign({ width: frameW, height, transform: 'scale(' + zoom + ')' }, pageStyle(content))} onMouseDown={onCanvasDown}>
                {controls.map((c) => designCtl(c, null, { left: c.x, top: c.y, width: c.w, height: c.h }))}
                {guides.x.map((g) => <i key={'gx' + g} className="ui-guide v" style={{ left: g }} />)}
                {guides.y.map((g) => <i key={'gy' + g} className="ui-guide h" style={{ top: g }} />)}
                {!readOnly ? <>
                  {device === 'desktop' ? <i className="page-handle e" title="Drag to change the width" onMouseDown={(e) => onPageDown(e, 'x')} /> : null}
                  <i className="page-handle s" title="Drag to change the height" onMouseDown={(e) => onPageDown(e, 'y')} />
                  {device === 'desktop' ? <i className="page-handle se" title="Drag to change the size" onMouseDown={(e) => onPageDown(e, 'xy')} /> : null}
                </> : null}
                {drag.current && drag.current.mode === 'page' && drag.current.moved ? <span className="page-size-tip">{width} × {height}</span> : null}
                {marquee ? <i className="ui-marquee" style={{ left: Math.min(marquee.x0, marquee.x1), top: Math.min(marquee.y0, marquee.y1), width: Math.abs(marquee.x1 - marquee.x0), height: Math.abs(marquee.y1 - marquee.y0) }} /> : null}
                {!controls.length ? (
                  <div className="canvas-hint" onMouseDown={(e) => e.stopPropagation()}>
                    {readOnly ? <Empty icon="form">This {kindLabel.toLowerCase()} is empty.</Empty> : (
                      <div className="tpl-gallery">
                        <h3>Start from a template</h3>
                        <p className="dim small">Or drag components from the library onto the canvas.</p>
                        <div className="tpl-grid">
                          {TEMPLATES.map((t) => { const th = THEMES.find((x) => x.id === t.theme); return (
                            <button key={t.id} className="tpl-card" data-template={t.id} onClick={() => applyTemplate(t.id)}>
                              <span className="tpl-thumb" style={{ background: th ? th.bgImage || th.bg : undefined }}><Icon name={t.icon} size={22} style={{ color: th ? th.accent : undefined }} /></span>
                              <b>{t.label}</b><small>{t.text}</small>
                            </button>); })}
                        </div>
                      </div>
                    )}
                  </div>
                ) : null}
              </div>
            </div>
          )}
          <aside className="props-panel">
            <div className="side-tabs"><button className={side === 'props' ? 'on' : ''} onClick={() => setSide('props')}>Properties</button><button className={side === 'events' ? 'on' : ''} onClick={() => setSide('events')}>Events</button></div>
            {side === 'events' ? eventsPanel : many ? multiProps : selC ? (
              <>
                <div className="props-title"><Icon name={ctInfo(selC.type).icon} size={18} className="c-blue" /><b>{ctInfo(selC.type).label}: {ctlName(selC)}</b><span className="grow" />
                  {!readOnly ? <><button className="x" title="Duplicate (Ctrl+D)" onClick={duplicate}><Icon name="copy" size={14} /></button><button className="x" title="Delete (Del)" onClick={remove}><Icon name="trash" size={14} /></button></> : null}</div>
                <PropSection title="Component">
                  <ControlProps c={selC} upd={upd} readOnly={readOnly} tables={(tables.data ? tables.data.items : []).map((t) => t.name)} activities={activities.data ? activities.data.items : []} kind={res.kind} comps={compItems} controls={controls} />
                </PropSection>
                <PropSection title="Layout">
                  <div className="form-grid">
                    <Field label="X"><Input type="number" value={selC.x} disabled={readOnly} onValue={(v) => upd({ x: Number(v) || 0 })} /></Field>
                    <Field label="Y"><Input type="number" value={selC.y} disabled={readOnly} onValue={(v) => upd({ y: Number(v) || 0 })} /></Field>
                    <Field label="Width"><Input type="number" value={selC.w} disabled={readOnly} onValue={(v) => upd({ w: Number(v) || 40 })} /></Field>
                    <Field label="Height"><Input type="number" value={selC.h} disabled={readOnly} onValue={(v) => upd({ h: Number(v) || 10 })} /></Field>
                  </div>
                  <PropRow label="Locked"><Toggle value={!!selC.locked} disabled={readOnly} onValue={(v) => upd({ locked: v || undefined })} /></PropRow>
                </PropSection>
                <PropSection title="Appearance">
                  <ColorRow label="Text color" value={selC.fg} fallback={theme ? theme.text : '#e6eefc'} disabled={readOnly} onValue={(v) => upd({ fg: v })} />
                  <ColorRow label="Background" value={selC.bg} fallback={theme ? theme.surface.charAt(0) === '#' ? theme.surface : theme.bg : '#0d1f3a'} disabled={readOnly} onValue={(v) => upd({ bg: v, bg2: v ? selC.bg2 : undefined })} />
                  {selC.bg ? <ColorRow label="Gradient to" value={selC.bg2} fallback={selC.bg} disabled={readOnly} onValue={(v) => upd({ bg2: v })} /> : null}
                  <ColorRow label="Border" value={selC.border} fallback={theme ? theme.line2.charAt(0) === '#' ? theme.line2 : '#888888' : '#22497f'} disabled={readOnly} onValue={(v) => upd({ border: v })} />
                  <PropRow label="Shadow"><Select value={selC.shadow || ''} disabled={readOnly} placeholder="None" onValue={(v) => upd({ shadow: (v || undefined) as any })} options={[{ value: 'sm', label: 'Small' }, { value: 'md', label: 'Medium' }, { value: 'lg', label: 'Large' }, { value: 'glow', label: 'Glow (accent)' }]} /></PropRow>
                  <PropRow label="Corner radius"><Input type="number" value={selC.radius || 0} disabled={readOnly} onValue={(v) => upd({ radius: Math.max(0, Number(v) || 0) || undefined })} /></PropRow>
                  <PropRow label="Font weight"><Select value={String(selC.weight || '')} disabled={readOnly} placeholder="Normal" onValue={(v) => upd({ weight: Number(v) || undefined })} options={[{ value: '300', label: 'Light' }, { value: '500', label: 'Medium' }, { value: '600', label: 'Semi-bold' }, { value: '700', label: 'Bold' }, { value: '800', label: 'Extra bold' }]} /></PropRow>
                  <PropRow label="Align"><Select value={selC.align || ''} disabled={readOnly} placeholder="Default" onValue={(v) => upd({ align: (v || undefined) as any })} options={['left', 'center', 'right']} /></PropRow>
                  <PropRow label="Inner space"><Input type="number" value={selC.pad || 0} disabled={readOnly} onValue={(v) => upd({ pad: Math.max(0, Number(v) || 0) || undefined })} /></PropRow>
                  <PropRow label="Opacity"><input type="range" min={10} max={100} value={Math.round((selC.opacity === undefined ? 1 : selC.opacity) * 100)} disabled={readOnly} onChange={(e) => upd({ opacity: Number(e.target.value) >= 100 ? undefined : Number(e.target.value) / 100 })} /></PropRow>
                  <PropRow label="Animation"><Select value={selC.anim || ''} disabled={readOnly} placeholder="None" onValue={(v) => upd({ anim: (v || undefined) as any })} options={[{ value: 'fade', label: 'Fade in' }, { value: 'rise', label: 'Rise' }, { value: 'zoom', label: 'Zoom' }, { value: 'slide', label: 'Slide in' }]} /></PropRow>
                  <PropRow label="CSS class"><Input value={selC.className || ''} disabled={readOnly} placeholder="for Style (CSS)" onValue={(v) => upd({ className: v.replace(/[^A-Za-z0-9_-]/g, '') || undefined })} /></PropRow>
                  <PropRow label="Hidden"><Toggle value={!!selC.hidden} disabled={readOnly} onValue={(v) => upd({ hidden: v || undefined })} /></PropRow>
                </PropSection>
              </>
            ) : formProps}
          </aside>
        </div>
      ) : null}
      {mode === 'code' ? (
        <div className="code-tab">
          <div className="row gap pad-s"><span className="dim small">React + TypeScript component generated from this definition. It renders the same controls and calls Eagle Engine through a <code>runActivity</code> function you supply.</span><span className="grow" />
            <Btn small icon="copy" onClick={() => { copyText(generateTsx(res, content)).then((ok) => ws.toast(ok ? 'Copied' : 'Copy failed')); }}>Copy</Btn>
            <Btn small icon="download" onClick={() => { exportTsx().catch((e) => ws.toast(errorText(e), 'error')); }}>Export .tsx</Btn></div>
          <pre className="code-view">{generateTsx(res, content)}</pre>
        </div>
      ) : null}
      {mode === 'style' ? (
        <div className="code-tab">
          <div className="pad-s dim small">CSS for this {kindLabel.toLowerCase()}. Rules are scoped to it in Preview; target a control with the CSS class set in its Appearance, or with <code>.t-button</code>, <code>.t-table</code> and so on.</div>
          <textarea className="css-edit mono" spellCheck={false} value={content.css || ''} disabled={readOnly} placeholder={'.t-button button { background: #22d36b; }\n.big { font-size: 18px; }'} onChange={(e) => set({ css: e.target.value })} />
        </div>
      ) : null}
      {mode === 'events' ? (
        <div className="pad scroll">
          <div className="row gap"><Field label="On load: run activity"><Select value={(content.onLoad || {}).activity || ''} disabled={readOnly} placeholder="(none)" onValue={(v) => set({ onLoad: v ? Object.assign({}, content.onLoad, { activity: v }) : undefined })} options={actOptions} /></Field>
            <Field label="Store result in"><Input value={(content.onLoad || {}).resultTo || ''} placeholder="data" disabled={readOnly || !(content.onLoad && content.onLoad.activity)} onValue={(v) => set({ onLoad: Object.assign({}, content.onLoad, { resultTo: v }) })} /></Field></div>
          <table className="grid-table hover"><thead><tr><th>Source</th><th>Event</th><th>Action</th></tr></thead>
            <tbody>{events.map((e, i) => <tr key={i} className="clickable" onClick={() => { const c = controls.find((x) => (x.label || x.id) === e.source); if (c) { setSels([c.id]); setMode('design'); setSide('events'); } }}><td>{e.source}</td><td>{e.event}</td><td className="mono">{e.action}</td></tr>)}
              {!events.length ? <tr><td colSpan={3} className="dim">No events. Add a button, a submit activity or an on-load activity.</td></tr> : null}</tbody></table>
        </div>
      ) : null}
      {mode === 'binding' ? (
        <div className="pad scroll">
          <p className="dim small">Each input writes its variable; tables, charts and KPIs read business data (BizDB app_ tables) or a variable; buttons run Business Activities on Eagle Engine with the variables as input.</p>
          <table className="grid-table edit"><thead><tr><th>Control</th><th>Type</th><th>Variable</th><th>Table</th><th>Activity</th></tr></thead>
            <tbody>{bindings.map((c) => <tr key={c.id}><td>{c.label || c.id}</td><td>{ctInfo(c.type).label}</td>
              <td><input value={c.bind || c.variable || ''} disabled={readOnly || (!c.bind && !c.variable)} onChange={(e) => setControls(controls.map((x) => (x.id === c.id ? Object.assign({}, x, x.variable !== undefined && !x.bind ? { variable: e.target.value } : { bind: e.target.value.replace(/[^A-Za-z0-9_.]/g, '') }) : x)), true)} /></td>
              <td className="mono">{c.table ? 'app_' + c.table : ''}</td><td className="mono">{c.activity || ''}</td></tr>)}
              {!bindings.length ? <tr><td colSpan={5} className="dim">No bound controls yet.</td></tr> : null}</tbody></table>
        </div>
      ) : null}
      {mode === 'preview' ? <div className="ui-preview-wrap"><InterfaceRuntime content={Object.assign({}, content, { components: compLib }, device === 'desktop' || content.responsive ? {} : { width: frameW })} viewWidth={content.responsive ? frameW : undefined} kind={res.kind} source={SERVER_SOURCE} debug onLog={(l, t) => ws.log(l, res.code, t)} /></div> : null}
      {mode === 'json' ? <pre className="code-view pad">{JSON.stringify(content, null, 2)}</pre> : null}
    </div>
  );
}

function componentName(code: string): string { return code.replace(/[^A-Za-z0-9]+(.)?/g, (_, ch) => (ch ? ch.toUpperCase() : '')).replace(/^[a-z]/, (m) => m.toUpperCase()).replace(/^[^A-Za-z]/, 'C'); }

// React + TypeScript source of an interface definition: one component with state for every bound field.
export function generateTsx(res: { code: string; name: string; kind: string }, content: any): string {
  const controls: Control[] = content.controls || [];
  const name = componentName(res.code);
  const q = (s: any) => JSON.stringify(s === undefined ? '' : s);
  const fields = controls.filter((c) => c.bind && INPUT_TYPES.indexOf(c.type) >= 0);
  const lines: string[] = [];
  lines.push('// ' + res.code + ' (' + res.kind + '): ' + res.name);
  lines.push('// Generated by Eagle IIMS from the interface definition. Edit the design, not this file.');
  lines.push("import React, { useState } from 'react';");
  lines.push('');
  lines.push('export interface ' + name + 'Props {');
  lines.push('  runActivity(code: string, input: Record<string, unknown>): Promise<unknown>;');
  lines.push('}');
  lines.push('');
  lines.push('export default function ' + name + '({ runActivity }: ' + name + 'Props) {');
  lines.push('  const [vars, setVars] = useState<Record<string, any>>({' + fields.filter((c) => c.default !== undefined && c.default !== '').map((c) => ' ' + q(c.bind) + ': ' + (c.type === 'number' ? Number(c.default) : q(c.default))).join(',') + ' });');
  lines.push('  const [message, setMessage] = useState<string>(\'\');');
  lines.push('  const set = (k: string, v: unknown) => setVars((o) => ({ ...o, [k]: v }));');
  if (res.kind === 'form') {
    const sub = content.submit || {};
    lines.push('  const submit = async () => {');
    fields.filter((c) => c.required).forEach((c) => lines.push('    if (vars[' + q(c.bind) + '] === undefined || vars[' + q(c.bind) + '] === \'\') { setMessage(' + q((c.label || c.bind) + ' required') + '); return; }'));
    lines.push(sub.activity ? '    const result = await runActivity(' + q(sub.activity) + ', { ' + fields.map((c) => q(c.bind) + ': vars[' + q(c.bind) + ']').join(', ') + ' });\n    set(' + q(sub.resultTo || 'result') + ', result);' : "    setMessage('No submit activity configured');");
    lines.push('  };');
  }
  lines.push('  return (');
  lines.push('    <div className="eagle-' + res.kind + '" style={{ position: \'relative\', width: ' + (content.width || 800) + ', height: ' + (content.height || 500) + ' }}>');
  controls.forEach((c) => {
    const pos = 'style={{ position: \'absolute\', left: ' + c.x + ', top: ' + c.y + ', width: ' + c.w + ', height: ' + c.h + ' }}';
    const b = c.bind ? q(c.bind) : '';
    let inner: string;
    switch (c.type) {
      case 'heading': inner = '<h2>' + (c.text || '') + '</h2>'; break;
      case 'label': inner = '<span>' + (c.text || '') + '</span>'; break;
      case 'text': case 'date': case 'number': inner = '<label>' + (c.label || '') + '<input type="' + (c.type === 'text' ? 'text' : c.type) + '"' + (c.required ? ' required' : '') + ' value={vars[' + b + '] ?? \'\'} onChange={(e) => set(' + b + ', ' + (c.type === 'number' ? 'Number(e.target.value)' : 'e.target.value') + ')} /></label>'; break;
      case 'textarea': inner = '<label>' + (c.label || '') + '<textarea value={vars[' + b + '] ?? \'\'} onChange={(e) => set(' + b + ', e.target.value)} /></label>'; break;
      case 'checkbox': case 'switch': inner = '<label><input type="checkbox" checked={!!vars[' + b + ']} onChange={(e) => set(' + b + ', e.target.checked)} />' + (c.label || '') + '</label>'; break;
      case 'select': inner = '<label>' + (c.label || '') + '<select value={vars[' + b + '] ?? \'\'} onChange={(e) => set(' + b + ', e.target.value)}>' + String(c.options || '').split(',').map((o) => o.trim()).filter(Boolean).map((o) => '<option>' + o + '</option>').join('') + '</select></label>'; break;
      case 'radio': inner = '<fieldset><legend>' + (c.label || '') + '</legend>' + String(c.options || '').split(',').map((o) => o.trim()).filter(Boolean).map((o) => '<label><input type="radio" checked={vars[' + b + '] === ' + q(o) + '} onChange={() => set(' + b + ', ' + q(o) + ')} />' + o + '</label>').join('') + '</fieldset>'; break;
      case 'progress': inner = '<progress max={100} value={Number(vars[' + b + ']) || 0} />'; break;
      case 'button': inner = c.action === 'submit' ? '<button onClick={submit}>' + (c.label || 'Submit') + '</button>' : c.action === 'activity' && c.activity ? '<button onClick={async () => set(' + q(c.resultTo || 'result') + ', await runActivity(' + q(c.activity) + ', vars))}>' + (c.label || 'Run') + '</button>' : '<button>' + (c.label || 'Button') + '</button>'; break;
      case 'table': inner = '{/* data table: ' + (c.source === 'variable' ? 'variable ' + (c.variable || '') : 'BizDB app_' + (c.table || '?')) + ' */}<table />'; break;
      case 'chart': inner = '{/* ' + (c.chart || 'bar') + ' chart: ' + (c.agg || 'sum') + '(' + (c.yField || '*') + ') by ' + (c.xField || '?') + ' from app_' + (c.table || '?') + ' */}<svg />'; break;
      case 'isokpi': inner = '{/* ISO 22400-2 KPI ' + (c.kpi || '?') + ' from app_' + (c.table || '?') + ': ' + Object.keys(c.mapping || {}).map((k) => k + ' = ' + (c.mapping || {})[k]).join(', ') + ' */}<b>' + (c.label || '') + '</b>'; break;
      case 'kpi': inner = '{/* KPI: ' + (c.agg || 'count') + '(' + (c.yField || '*') + ') from app_' + (c.table || '?') + ' */}<b>' + (c.label || '') + '</b>'; break;
      case 'image': inner = '<img alt="" src=' + q(c.text || '') + ' />'; break;
      case 'box': inner = '<fieldset><legend>' + (c.label || '') + '</legend></fieldset>'; break;
      case 'card': inner = '<section className="card"><b>' + (c.label || '') + '</b>' + (c.sub ? '<small>' + c.sub + '</small>' : '') + '</section>'; break;
      case 'hero': inner = '<header className="hero"><h1>' + (c.text || '') + '</h1>' + (c.sub ? '<p>' + c.sub + '</p>' : '') + '</header>'; break;
      case 'badge': inner = '<span className="badge">' + (c.text || '') + '</span>'; break;
      case 'icon': inner = '{/* icon: ' + (c.icon || 'star') + ' */}<i />'; break;
      case 'divider': inner = '<hr />'; break;
      default: inner = '<div />';
    }
    lines.push('      <div ' + pos + (c.className ? ' className=' + q(c.className) : '') + '>' + inner + '</div>');
  });
  lines.push('      {message ? <div className="message">{message}</div> : null}');
  lines.push('    </div>');
  lines.push('  );');
  lines.push('}');
  return lines.join('\n') + '\n';
}

function ControlProps({ c, upd, readOnly, tables, activities, kind, only, comps, controls }: { c: Control; upd(p: Partial<Control>): void; readOnly: boolean; tables: string[]; activities: Activity[]; kind: string; only?: 'events'; comps?: { code: string; name: string; content: any }[]; controls?: Control[] }) {
  const isInput = INPUT_TYPES.indexOf(c.type) >= 0;
  const rowTables = (controls || []).filter((x) => x.type === 'table' && x.bind && x.table).map((x) => x.table as string).filter((t, i, a) => a.indexOf(t) === i);
  const rowCols = useLoad(() => Promise.all(rowTables.map((t) => get<{ columns: { name: string }[] }>('/data/tables/' + encodeURIComponent(t)).then((d) => [t, d.columns.map((x) => x.name)] as [string, string[]]).catch(() => [t, []] as [string, string[]])))
    .then((l) => l.reduce((o: Record<string, string[]>, [t, cs]) => { o[t] = cs; return o; }, {})), [rowTables.join(',')]);
  const vars = pageVars(controls || [], activities, rowCols.data || {});
  const tcols = useLoad(() => (c.table ? get<{ columns: { name: string }[] }>('/data/tables/' + encodeURIComponent(c.table)) : Promise.resolve({ columns: [] as { name: string }[] })), [c.table]);
  const columns = tcols.data ? tcols.data.columns.map((x) => x.name) : [];
  const colSel = (value: string | undefined, onValue: (v: string) => void, placeholder?: string) => <ColumnSelect value={value} columns={columns} disabled={readOnly} placeholder={placeholder} onValue={onValue} />;
  const tableSel = <Select value={c.table || ''} disabled={readOnly} placeholder="(choose table)" onValue={(v) => upd({ table: v })} options={tables} />;
  const actSel = <Select value={c.activity || ''} disabled={readOnly} placeholder="(choose)" onValue={(v) => upd({ activity: v })} options={activities.map((a) => ({ value: a.code, label: a.code + ' · ' + a.name }))} />;
  const buttonProps = c.type === 'button' ? (
    <>
      <Field label="Action"><Select value={c.action || 'activity'} disabled={readOnly} onValue={(v) => upd({ action: v as any })} options={[...(kind === 'form' ? [{ value: 'submit', label: 'Submit form' }] : []), { value: 'activity', label: 'Run a Business Activity' }, { value: 'refresh', label: 'Refresh data' }, { value: 'clear', label: 'Clear fields' }]} /></Field>
      {c.action === 'activity' ? <><Field label="Business Activity">{actSel}</Field>
        <Field label="Store result in variable"><Input value={c.resultTo || ''} disabled={readOnly} onValue={(v) => upd({ resultTo: v })} placeholder="result" /></Field>
        <h4>Input mapping</h4><p className="dim small">Which variable fills each input of the activity. None chosen: all variables are sent.</p>
        <InputMapping activity={activities.find((a) => a.code === c.activity)} value={c.mapping || {}} vars={vars} disabled={readOnly} onValue={(v) => upd({ mapping: v })} /></> : null}
    </>
  ) : null;
  if (only === 'events') return buttonProps;
  const cols = String(c.columns || '').split(',').map((x) => x.trim()).filter(Boolean);
  if (c.type === 'component') {
    const list = comps || [];
    return (
      <>
        <Field label="Component"><Select value={c.component || ''} disabled={readOnly} placeholder="(choose a component)" onValue={(v) => { const d = list.find((x) => x.code === v); upd(Object.assign({ component: v, label: d ? d.name : c.label }, d && d.content ? { w: d.content.width || c.w, h: d.content.height || c.h } : {})); }} options={list.map((x) => ({ value: x.code, label: x.code + ' · ' + x.name }))} /></Field>
        <Field label="Variable prefix" hint="Empty: its variables keep their names. With a prefix such as billing, its field name becomes billing.name, so the same component can be placed twice."><Input value={c.bind || ''} disabled={readOnly} placeholder="(none)" onValue={(v) => upd({ bind: v || undefined })} /></Field>
        {!list.length ? <p className="dim small">No components yet: create one with Business Interface › New › Component.</p> : <p className="dim small">Changes to the component show on every form and page that uses it.</p>}
        <Field label="Visible when" hint="Empty: always"><ExprBuilder kind="condition" value={c.visibleIf || ''} fields={vars} disabled={readOnly} placeholder="(always)" onValue={(v) => upd({ visibleIf: v || undefined })} /></Field>
      </>
    );
  }
  return (
    <>
      {c.type === 'hero' || c.type === 'badge' ? <Field label={c.type === 'hero' ? 'Title' : 'Text'} hint="+ value shows a variable in the text"><TemplateBuilder value={c.text || ''} fields={vars} disabled={readOnly} onValue={(v) => upd({ text: v })} /></Field> : null}
      {c.type === 'hero' || c.type === 'card' ? <Field label={c.type === 'hero' ? 'Subtitle' : 'Description'}><Input value={c.sub || ''} disabled={readOnly} onValue={(v) => upd({ sub: v || undefined })} /></Field> : null}
      {c.type === 'hero' || c.type === 'icon' ? <Field label={c.type === 'hero' ? 'Title size' : 'Icon size'}><Input type="number" value={c.size || (c.type === 'hero' ? 30 : '')} placeholder="fit" disabled={readOnly} onValue={(v) => upd({ size: Number(v) || undefined })} /></Field> : null}
      {['card', 'hero', 'icon', 'badge', 'button'].indexOf(c.type) >= 0 ? <Field label="Icon"><IconPicker value={c.icon} disabled={readOnly} onValue={(v) => upd({ icon: v || undefined })} /></Field> : null}
      {c.type === 'icon' || c.type === 'badge' ? <Field label="Color"><input type="color" value={c.color || '#2f8cff'} disabled={readOnly} onChange={(e) => upd({ color: e.target.value })} /></Field> : null}
      {CONTAINER_TYPES.indexOf(c.type) >= 0 ? <p className="dim small">Controls drawn inside this {c.type === 'box' ? 'group box' : c.type} belong to it: they move with it and stay inside it when the page reflows.</p> : null}
      {c.type === 'image' ? <Field label="Image source" hint="A path served with the page or a data: URL (no internet at runtime)"><Input value={c.text || ''} disabled={readOnly} onValue={(v) => upd({ text: v })} /></Field> : null}
      {c.type === 'progress' ? <Field label="Value variable (0-100)"><Input value={c.bind || ''} disabled={readOnly} onValue={(v) => upd({ bind: v.replace(/[^A-Za-z0-9_.]/g, '') })} /></Field> : null}
      {c.type === 'heading' || c.type === 'label' ? <Field label="Text" hint="+ value shows a variable in the text, e.g. Total: and then the total"><TemplateBuilder value={c.text || ''} fields={vars} disabled={readOnly} onValue={(v) => upd({ text: v })} /></Field> : null}
      {c.type === 'heading' || c.type === 'label' ? <Field label="Font size"><Input type="number" value={c.size || (c.type === 'heading' ? 22 : 14)} disabled={readOnly} onValue={(v) => upd({ size: Number(v) || 14 })} /></Field> : null}
      {['heading', 'label', 'divider', 'hero', 'icon', 'badge'].indexOf(c.type) < 0 ? <Field label={c.type === 'card' ? 'Title' : 'Label'}><Input value={c.label || ''} disabled={readOnly} onValue={(v) => upd({ label: v })} /></Field> : null}
      {isInput ? (
        <>
          <Field label="Variable (bind)" hint="Name of the value sent to activities"><Input value={c.bind || ''} disabled={readOnly} onValue={(v) => upd({ bind: v.replace(/[^A-Za-z0-9_.]/g, '') })} /></Field>
          {c.type !== 'checkbox' && c.type !== 'switch' && c.type !== 'radio' ? <Field label="Placeholder"><Input value={c.placeholder || ''} disabled={readOnly} onValue={(v) => upd({ placeholder: v })} /></Field> : null}
          <Field label="Default value"><Input value={c.default || ''} disabled={readOnly} onValue={(v) => upd({ default: v })} /></Field>
          {c.type === 'tabs' ? <Field label="Tabs" hint="Tab names separated by commas. The chosen tab is kept in the variable; show a control on one tab with its Show when."><Input value={c.options || ''} disabled={readOnly} placeholder="General, Details, History" onValue={(v) => upd({ options: v })} /></Field> : null}
          {c.type === 'upload' ? <Field label="File types" hint="At most 5 MB"><Select value={c.accept || ''} disabled={readOnly} onValue={(v) => upd({ accept: v || undefined })} options={FILE_TYPES.concat(c.accept && !FILE_TYPES.some((f) => f.value === c.accept) ? [{ value: c.accept, label: c.accept }] : [])} /></Field> : null}
          {c.type === 'select' || c.type === 'radio' ? <Field label="Options"><OptionsPicker value={c.options || ''} tables={tables} disabled={readOnly} onValue={(v) => upd({ options: v })} /></Field> : null}
          <div className="row gap"><label className="check"><Toggle value={!!c.required} disabled={readOnly} onValue={(v) => upd({ required: v })} />Mandatory</label><label className="check"><Toggle value={!!c.readOnly} disabled={readOnly} onValue={(v) => upd({ readOnly: v })} />Read-only</label></div>
        </>
      ) : null}
      {buttonProps}
      {c.type === 'table' ? (
        <>
          <Field label="Data source"><Select value={c.source || 'table'} disabled={readOnly} onValue={(v) => upd({ source: v as any })} options={[{ value: 'table', label: 'Business data table' }, { value: 'variable', label: 'Variable (e.g. activity result)' }]} /></Field>
          {c.source === 'variable' ? <Field label="Variable" hint="A list of rows, for example the result of an activity"><Select value={c.variable || ''} disabled={readOnly} placeholder="(choose)" onValue={(v) => upd({ variable: v })} options={listVars(vars, c.variable)} /></Field> : <Field label="Table">{tableSel}</Field>}
          <Field label="Columns" hint="None chosen: all columns">{columns.length ? <ColumnList value={c.columns || ''} columns={columns} disabled={readOnly} chips={false} onValue={(v) => upd({ columns: v })} /> : <Input value={c.columns || ''} disabled={readOnly} placeholder="(all)" onValue={(v) => upd({ columns: v })} />}</Field>
          {cols.length ? <div className="col-editor"><div className="dim small">Column headers</div>{cols.map((k, i) => (
            <div key={k} className="row gap"><span className="mono grow">{k}</span><input value={(c.headers || {})[k] || ''} placeholder={k} disabled={readOnly} onChange={(e) => upd({ headers: Object.assign({}, c.headers, { [k]: e.target.value }) })} />
              <button className="x" title="Move up" disabled={readOnly || !i} onClick={() => { const n = cols.slice(); n.splice(i - 1, 0, n.splice(i, 1)[0]); upd({ columns: n.join(', ') }); }}><Icon name="chevronLeft" size={12} style={{ transform: 'rotate(90deg)' }} /></button>
              <button className="x" title="Remove" disabled={readOnly} onClick={() => upd({ columns: cols.filter((x) => x !== k).join(', ') })}><Icon name="x" size={12} /></button></div>))}</div> : null}
          <Field label="Rows per page"><Input type="number" value={c.pageSize || 10} disabled={readOnly} onValue={(v) => upd({ pageSize: Math.max(1, Number(v) || 10) })} /></Field>
          <Field label="Selected row → variable"><Input value={c.bind || ''} disabled={readOnly} onValue={(v) => upd({ bind: v })} placeholder="selected" /></Field>
          {c.source !== 'variable' ? <div className="form-grid">
            <Field label="Search variable" hint="The Search control that narrows this table"><Select value={c.searchVar || ''} disabled={readOnly} placeholder="(none)" onValue={(v) => upd({ searchVar: v || undefined })} options={(controls || []).filter((x) => x.type === 'search' && x.bind).map((x) => ({ value: x.bind as string, label: (x.label || x.bind) + ' (' + x.bind + ')' }))} /></Field>
            <Field label="Search in columns" hint="None chosen: the shown columns"><ColumnList value={c.searchFields || ''} columns={columns} disabled={readOnly} onValue={(v) => upd({ searchFields: v || undefined })} /></Field>
          </div> : null}
        </>
      ) : null}
      <h4>Behaviour</h4>
      <Field label="Show when" hint="Empty: always">
        <ExprBuilder kind="condition" value={c.visibleIf || ''} fields={vars} disabled={readOnly} placeholder="(always)" onValue={(v) => upd({ visibleIf: v.trim() ? v : undefined })} />
      </Field>
      {c.visibleIf && expr.validate(c.visibleIf) ? <div className="c-red small">{expr.validate(c.visibleIf)}</div> : null}
      {isInput && c.type !== 'search' ? <>
        <div className="dim small">When the value changes: set variables and / or run an activity</div>
        <MapBuilder value={(c.change && c.change.assign) || {}} fields={[{ path: 'value', label: 'the new value', type: 'any' } as ExprField].concat(vars)} targets={vars.filter((x) => x.path.indexOf('.') < 0).map((x) => x.path)} disabled={readOnly} addLabel="set a variable" onValue={(v) => upd({ change: v || (c.change && c.change.activity) ? Object.assign({}, c.change, { assign: v }) : undefined })} />
        <Field label="Run activity on change"><Select value={(c.change && c.change.activity) || ''} disabled={readOnly} placeholder="(none)" onValue={(v) => upd({ change: v || (c.change && c.change.assign) ? Object.assign({}, c.change, { activity: v || undefined }) : undefined })} options={activities.map((a) => ({ value: a.code, label: a.code + ' · ' + a.name }))} /></Field>
        {c.change && c.change.activity ? <Field label="Store its result in"><Input value={c.change.resultTo || ''} placeholder="result" disabled={readOnly} onValue={(v) => upd({ change: Object.assign({}, c.change, { resultTo: v || undefined }) })} /></Field> : null}
      </> : null}
      {c.type === 'isokpi' ? <IsoKpiProps c={c} upd={upd} readOnly={readOnly} tableSel={tableSel} colSel={colSel} /> : null}
      {c.type === 'chart' || c.type === 'kpi' ? (
        <>
          <Field label="Table">{tableSel}</Field>
          {c.type === 'chart' ? <Field label="Chart type"><Select value={c.chart || 'bar'} disabled={readOnly} onValue={(v) => upd({ chart: v as any })} options={['bar', 'line', 'pie']} /></Field> : null}
          {c.type === 'chart' ? <Field label="Category (group by)">{colSel(c.xField, (v) => upd({ xField: v }))}</Field> : null}
          <Field label="Aggregate"><Select value={c.agg || 'sum'} disabled={readOnly} onValue={(v) => upd({ agg: v })} options={['count', 'sum', 'avg', 'min', 'max']} /></Field>
          {c.agg !== 'count' ? <Field label="Value column">{colSel(c.yField, (v) => upd({ yField: v }))}</Field> : null}
          <div className="form-grid"><Field label="Filter column">{colSel(c.filterField, (v) => upd({ filterField: v }), '(no filter)')}</Field><Field label="equals"><Input value={c.filterValue || ''} disabled={readOnly} onValue={(v) => upd({ filterValue: v })} /></Field></div>
          {c.type === 'kpi' ? <Field label="Number format"><Select value={c.format || 'number'} disabled={readOnly} onValue={(v) => upd({ format: v })} options={['number', 'currency', 'percent']} /></Field> : null}
          <Field label="Color"><input type="color" value={c.color || '#2f8cff'} disabled={readOnly} onChange={(e) => upd({ color: e.target.value })} /></Field>
        </>
      ) : null}
    </>
  );
}

// ISO 22400 KPI control: the indicator, where each of its inputs comes from (an aggregate of a column of the table, or a
// fixed number), an optional filter and the target; the value turns green or red against the target.
const KPI_AGG = [{ value: 'sum', label: 'Sum of' }, { value: 'avg', label: 'Average of' }, { value: 'min', label: 'Smallest' }, { value: 'max', label: 'Largest' }, { value: 'count', label: 'Number of rows' }, { value: 'value', label: 'Fixed value' }];
function IsoKpiProps({ c, upd, readOnly, tableSel, colSel }: { c: Control; upd(p: Partial<Control>): void; readOnly: boolean; tableSel: React.ReactNode; colSel(value: string | undefined, onValue: (v: string) => void, placeholder?: string): React.ReactNode }) {
  const k = ISO_KPIS.find((x) => x.id === c.kpi) || null;
  const map = c.mapping || {};
  const setIn = (i: string, v: string) => upd({ mapping: Object.assign({}, map, { [i]: v }) });
  return (
    <>
      <Field label="Indicator"><Select value={c.kpi || ''} disabled={readOnly} placeholder="(choose)" onValue={(v) => { const n = ISO_KPIS.find((x) => x.id === v); upd({ kpi: v, label: n ? n.name.replace(/ \(.*\)$/, '') : c.label }); }} options={ISO_KPIS.map((x) => ({ value: x.id, label: x.name }))} /></Field>
      {k ? <div className="dim small">{k.ref} · {k.formula} · {k.good === 'higher' ? 'higher is better' : 'lower is better'}</div> : null}
      <Field label="Table">{tableSel}</Field>
      {k ? kpiSourceInputs(k).map((i) => {
        const cur = /^(\w+):(.*)$/.exec(map[i] || '') || [null, 'sum', ''];
        return (
          <div key={i} className="kpi-in">
            <div className="small">{KPI_INPUT_LABEL[i] || i} <span className="mono dim">{i}</span></div>
            <div className="row gap">
              <Select value={cur[1]} disabled={readOnly} onValue={(v) => setIn(i, v + ':' + (v === 'count' ? '*' : v === 'value' ? '' : cur[2] === '*' ? '' : cur[2]))} options={KPI_AGG} />
              {cur[1] === 'count' ? null : cur[1] === 'value' ? <Input type="number" value={cur[2] || ''} disabled={readOnly} placeholder="number" onValue={(v) => setIn(i, cur[1] + ':' + v)} /> : colSel(cur[2] || undefined, (v) => setIn(i, cur[1] + ':' + v), '(column)')}
            </div>
          </div>
        );
      }) : null}
      <div className="form-grid"><Field label="Filter column">{colSel(c.filterField, (v) => upd({ filterField: v || undefined }), '(no filter)')}</Field><Field label="equals"><Input value={c.filterValue || ''} disabled={readOnly} onValue={(v) => upd({ filterValue: v })} /></Field></div>
      <Field label={'Target' + (k && k.unit === '%' ? ' (%)' : '')} hint="Green when met, red when not"><Input type="number" value={c.target === undefined || c.target === null ? '' : c.target} disabled={readOnly} onValue={(v) => upd({ target: v === '' ? undefined : Number(v) })} /></Field>
      <Field label="Color"><input type="color" value={c.color || '#2f8cff'} disabled={readOnly} onChange={(e) => upd({ color: e.target.value })} /></Field>
    </>
  );
}

// The IDE previews against Eagle Engine's data API with the developer's own rights.
const SERVER_SOURCE: InterfaceSource = {
  query: (spec) => post<any>('/data/query', spec),
  rows: (table, o) => get<any>('/data/tables/' + encodeURIComponent(table) + '/rows?limit=' + o.limit + '&offset=' + o.offset + (o.filters ? '&filters=' + encodeURIComponent(JSON.stringify(o.filters)) : '')),
  run: (code, input) => runAndWait('activity', code, input)
};

// ---- No-code pickers for control properties

// The page's variables: the bound controls, and the results of the activities its buttons and changes run.
function pageVars(controls: Control[], activities: Activity[], rowCols?: Record<string, string[]>): ExprField[] {
  const out: ExprField[] = [];
  const add = (f: ExprField) => { if (f.path && !out.some((x) => x.path === f.path)) out.push(f); };
  controls.forEach((x) => {
    if (x.bind && (INPUT_TYPES.indexOf(x.type) >= 0 || x.type === 'table')) add({ path: x.bind, label: (x.label || x.bind) + (x.type === 'table' ? ' (selected row)' : ''), type: x.type === 'number' ? 'number' : x.type === 'date' ? 'date' : x.type === 'checkbox' || x.type === 'switch' ? 'bool' : 'any' });
  });
  // Each column of the row chosen in a table: "priority of Requests (selected row)".
  controls.forEach((x) => {
    if (x.type !== 'table' || !x.bind || !x.table || !rowCols) return;
    (rowCols[x.table] || []).forEach((col) => add({ path: x.bind + '.' + col, label: col + ' of ' + (x.label || x.bind) + ' (selected row)', type: 'any' }));
  });
  controls.forEach((x) => {
    const act = x.type === 'button' && x.action === 'activity' ? x.activity : x.change && x.change.activity;
    if (!act) return;
    const to = (x.type === 'button' ? x.resultTo : x.change && x.change.resultTo) || 'result';
    const a = activities.find((y) => y.code === act);
    add({ path: to, label: 'result of ' + act, type: 'any' });
    (a && a.outputArgs ? a.outputArgs : []).forEach((o) => add({ path: to + '.' + o.name, label: o.name + ' (result of ' + act + ')', type: o.type === 'number' || o.type === 'integer' ? 'number' : 'any' }));
  });
  return out;
}

function listVars(vars: ExprField[], current?: string) {
  const o: { value: string; label: string }[] = [];
  vars.filter((v) => v.path.indexOf('.') < 0 && /result/.test(v.label || '')).forEach((v) => { o.push({ value: v.path + '.items', label: 'the rows of ' + v.label }); o.push({ value: v.path, label: v.label as string }); });
  vars.filter((v) => !o.some((x) => x.value === v.path)).forEach((v) => o.push({ value: v.path, label: v.label || v.path }));
  if (current && !o.some((x) => x.value === current)) o.unshift({ value: current, label: current });
  return o;
}

const FILE_TYPES = [{ value: '', label: 'Any file' }, { value: 'image/*', label: 'Pictures' }, { value: '.pdf', label: 'PDF documents' }, { value: '.pdf,.docx,.xlsx', label: 'PDF, Word and Excel files' }];

function ColumnSelect({ value, columns, onValue, disabled, placeholder }: { value?: string; columns: string[]; onValue(v: string): void; disabled?: boolean; placeholder?: string }) {
  const list = value && columns.indexOf(value) < 0 ? [value].concat(columns) : columns;
  return <Select value={value || ''} disabled={disabled || !list.length} placeholder={list.length ? placeholder || '(choose a column)' : '(choose a table first)'} onValue={onValue} options={list} />;
}

function ColumnList({ value, columns, onValue, disabled, chips = true }: { value: string; columns: string[]; onValue(v: string): void; disabled?: boolean; chips?: boolean }) {
  const list = String(value || '').split(',').map((x) => x.trim()).filter(Boolean);
  return (
    <span className="xb-tpl">
      {chips ? list.map((k) => <span key={k} className="xb-chip">{k}{!disabled ? <button className="x" title="Remove" onClick={() => onValue(list.filter((x) => x !== k).join(', '))}><Icon name="x" size={10} /></button> : null}</span>) : null}
      {!list.length ? <span className="dim small">(all)</span> : null}
      {!disabled ? <select className="xb-in xb-add" value="" onChange={(e) => { if (e.target.value) onValue(list.concat([e.target.value]).join(', ')); }}><option value="">+ column</option>{columns.filter((k) => list.indexOf(k) < 0).map((k) => <option key={k} value={k}>{k}</option>)}</select> : null}
    </span>
  );
}

// Options of a drop-down or radio group: choices typed one by one, or the values of a column of business data (table:column).
function OptionsPicker({ value, tables, onValue, disabled }: { value: string; tables: string[]; onValue(v: string): void; disabled?: boolean }) {
  const m = /^\s*([A-Za-z_]\w*):([A-Za-z_]\w*)\s*$/.exec(value || '');
  const [mode, setMode] = useState(m ? 'table' : 'list');
  const [draft, setDraft] = useState('');
  const t = m ? m[1] : '';
  const cols = useLoad(() => (t ? get<{ columns: { name: string }[] }>('/data/tables/' + encodeURIComponent(t)) : Promise.resolve({ columns: [] as { name: string }[] })), [t]);
  const list = m ? [] : String(value || '').split(',').map((x) => x.trim()).filter(Boolean);
  const addChoice = () => { const x = draft.replace(/,/g, ' ').trim(); if (x && list.indexOf(x) < 0) onValue(list.concat([x]).join(', ')); setDraft(''); };
  return (
    <div className="opt-picker">
      <Select value={mode} disabled={disabled} onValue={(v) => { setMode(v); onValue(''); }} options={[{ value: 'list', label: 'These choices' }, { value: 'table', label: 'Values from business data' }]} />
      {mode === 'list' ? (
        <span className="xb-tpl">
          {list.map((k) => <span key={k} className="xb-chip">{k}{!disabled ? <button className="x" title="Remove" onClick={() => onValue(list.filter((x) => x !== k).join(', '))}><Icon name="x" size={10} /></button> : null}</span>)}
          {!disabled ? <input className="xb-in" value={draft} placeholder="a choice, then Enter" size={14} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addChoice(); } }} onBlur={addChoice} /> : null}
        </span>
      ) : (
        <span className="row gap">
          <Select value={t} disabled={disabled} placeholder="(table)" onValue={(v) => onValue(v ? v + ':' + 'id' : '')} options={tables} />
          <Select value={m ? m[2] : ''} disabled={disabled || !t} placeholder="(column)" onValue={(v) => onValue(t + ':' + v)} options={cols.data ? cols.data.columns.map((x) => x.name) : []} />
        </span>
      )}
    </div>
  );
}

// Each input of the button's activity is filled from a variable of the page.
function InputMapping({ activity, value, vars, onValue, disabled }: { activity?: Activity; value: Record<string, string>; vars: ExprField[]; onValue(v: Record<string, string>): void; disabled?: boolean }) {
  const names = Array.from(new Set((activity && activity.inputArgs ? activity.inputArgs.map((a) => a.name) : []).concat(Object.keys(value || {}))));
  if (!names.length) return <p className="dim small">{activity ? 'The activity declares no inputs.' : 'Choose the activity first.'}</p>;
  const set = (k: string, v: string) => { const o = Object.assign({}, value); if (v) o[k] = v; else delete o[k]; onValue(o); };
  return (
    <div className="input-map">
      {names.map((k) => <div key={k} className="row gap"><span className="mono grow">{k}</span><span>←</span>
        <Select value={value[k] || ''} disabled={disabled} placeholder="(not sent)" onValue={(v) => set(k, v)} options={vars.map((x) => ({ value: x.path, label: x.label || x.path })).concat(value[k] && !vars.some((x) => x.path === value[k]) ? [{ value: value[k], label: value[k] }] : [])} />
      </div>)}
    </div>
  );
}
