// Business interfaces (forms, UI pages, dashboards) as designed in the IDE: the controls, their look on the design
// canvas and their live behaviour. The IDE's Preview and the Eagle App Runtime render with this same code; only the
// data source differs (the IDE reads Eagle Engine's data API, an application reads through its own declared rights or
// from its offline copy on the device).
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './icons';
import { fmtValue, getPath, setPath } from './form';
import { BarChart } from './charts';
import { compute as computeKpi, KPI_LIST } from '@kpi';
import * as expr from '@expression';

export interface Control {
  id: string; type: string; x: number; y: number; w: number; h: number;
  label?: string; bind?: string; placeholder?: string; required?: boolean; readOnly?: boolean; options?: string; default?: string;
  action?: 'submit' | 'activity' | 'clear' | 'refresh'; activity?: string; resultTo?: string; mapping?: Record<string, string>;
  table?: string; columns?: string; source?: 'table' | 'variable'; variable?: string; pageSize?: number;
  chart?: 'bar' | 'line' | 'pie'; xField?: string; yField?: string; agg?: string; color?: string; text?: string; size?: number; format?: string; filterField?: string; filterValue?: string;
  headers?: Record<string, string>; fg?: string; bg?: string; radius?: number; className?: string; hidden?: boolean;
  // Look: second background colour (gradient), shadow, border colour, weight and alignment of text, inner space,
  // opacity, entrance animation; icon and sub text of cards, heroes and icons; locked = not movable in the designer.
  bg2?: string; shadow?: 'sm' | 'md' | 'lg' | 'glow'; border?: string; weight?: number; align?: 'left' | 'center' | 'right'; pad?: number;
  opacity?: number; anim?: 'fade' | 'rise' | 'zoom' | 'slide'; icon?: string; sub?: string; locked?: boolean;
  // ISO 22400 KPI control: the indicator, where each input comes from (mapping: input -> 'sum:column', 'avg:column',
  // 'count:*', 'min:column', 'max:column' or 'value:480'), and the target it is measured against.
  kpi?: string; target?: number;
  // Behaviour: shown only while the condition holds (expression over the page's variables); when the value of an input
  // changes: variables set from expressions and / or an activity run (its input from mapping, its result kept in resultTo).
  visibleIf?: string; change?: { assign?: Record<string, string>; activity?: string; mapping?: Record<string, string>; resultTo?: string };
  // upload: accepted file types (e.g. image/*, .pdf); table: the search control's variable and the columns it searches.
  accept?: string; searchVar?: string; searchFields?: string;
  // component: the reusable component (an interface of kind component) drawn here; bind is then the prefix of its variables.
  component?: string;
}

// ---------------------------------------------------------------- ISO 22400-2 KPIs
export interface IsoKpiDef { id: string; name: string; ref: string; unit: string; formula: string; inputs: string[]; alt?: string[]; good: string }
export const ISO_KPIS: IsoKpiDef[] = KPI_LIST as any;
export const KPI_INPUT_LABEL: Record<string, string> = {
  PBT: 'Planned busy time', APT: 'Actual production time', PRT: 'Planned run time per unit', PQ: 'Produced quantity', GQ: 'Good quantity', SQ: 'Scrap quantity',
  RQ: 'Rework quantity', AUBT: 'Actual unit busy time', APWT: 'Actual personnel work time', APAT: 'Actual personnel attendance time', AUPT: 'Actual unit processing time',
  AOET: 'Actual order execution time', POQ: 'Planned order quantity', ADET: 'Actual unit delay time', AUST: 'Actual unit setup time', TBF: 'Times between failures',
  TTR: 'Times to restoration', operatingTime: 'Operating time', downTime: 'Down time (failures)', FE: 'Failure events'
};
// The inputs a table-based KPI control asks for: the totals (alt) where the KPI's own inputs are lists.
export const kpiSourceInputs = (k: IsoKpiDef) => (k.alt && k.inputs.some((i) => i === 'TBF' || i === 'TTR') ? k.alt : k.inputs);
export function parseKpiSource(src: string | undefined): { fn: string; column: string } | { value: number } | null {
  const m = /^(sum|avg|min|max|count|value):(.*)$/.exec(String(src || '').trim());
  if (!m) return null;
  if (m[1] === 'value') return isFinite(Number(m[2])) && m[2].trim() !== '' ? { value: Number(m[2]) } : null;
  if (m[1] !== 'count' && !m[2].trim()) return null;
  return { fn: m[1], column: m[1] === 'count' ? '*' : m[2].trim() };
}
// Shown value of a KPI result: percent for ratios, else the number with up to 2 decimals.
export function kpiText(r: { value: number | null; percent: number | null }): string {
  if (r.value === null) return '–';
  return r.percent !== null ? (Math.round(r.percent * 10) / 10).toFixed(1) + ' %' : String(Math.round(r.value * 100) / 100);
}

// Controls whose value is a variable the user edits.
export const INPUT_TYPES = ['text', 'number', 'date', 'select', 'checkbox', 'textarea', 'radio', 'switch', 'tabs', 'upload', 'signature', 'search'];
// Whether a control is shown: not hidden, and its condition (if any) holds for the variables (a condition that cannot
// be evaluated shows the control, so a page is never left empty by a mistake).
export function visibleWith(c: Control, vars: any): boolean {
  if (c.hidden) return false;
  if (!c.visibleIf || !String(c.visibleIf).trim()) return true;
  try { return !!expr.evaluate(String(c.visibleIf), Object.assign({}, vars, { vars })); } catch (e) { return true; }
}
// Reusable components: a control of type component stands for the controls of a component (an interface of kind
// component), moved to where it is placed. With a prefix (the control's bind) the component's variables become
// prefix.variable, so the same component can be used twice on a page. Components may use other components (5 deep).
export function componentCodes(controls: Control[]): string[] {
  return (controls || []).filter((c) => c.type === 'component' && c.component).map((c) => c.component as string);
}
export function expandControls(controls: Control[], lib: Record<string, any>, depth?: number, stack?: string[]): Control[] {
  const d = depth || 0; const st = stack || [];
  const out: Control[] = [];
  (controls || []).forEach((c) => {
    if (c.type !== 'component') { out.push(c); return; }
    const code = c.component || '';
    const def = code ? lib[code] : null;
    if (!def || d >= 5 || st.indexOf(code) >= 0) { out.push(Object.assign({}, c, { type: 'label', text: 'Component ' + (code || '?') + ' is not available' })); return; }
    const pre = c.bind ? c.bind + '.' : '';
    expandControls(def.controls || [], lib, d + 1, st.concat([code])).forEach((k) => {
      const n: Control = Object.assign({}, k, { id: c.id + '__' + k.id, x: c.x + k.x, y: c.y + k.y });
      if (pre) {
        if (k.bind) n.bind = pre + k.bind;
        if (k.resultTo) n.resultTo = pre + k.resultTo;
        if (k.searchVar) n.searchVar = pre + k.searchVar;
        if (k.variable) n.variable = pre + k.variable;
        if (k.mapping) { const m: Record<string, string> = {}; Object.keys(k.mapping).forEach((x) => { m[x] = pre + (k.mapping as any)[x]; }); n.mapping = m; }
      }
      if (c.hidden) n.hidden = true;
      if (c.visibleIf && String(c.visibleIf).trim()) n.visibleIf = k.visibleIf && String(k.visibleIf).trim() ? '(' + c.visibleIf + ') && (' + k.visibleIf + ')' : c.visibleIf;
      out.push(n);
    });
  });
  return out;
}
// The content with its components replaced by their controls (content.components: code -> component content).
export function expandComponents(content: any): any {
  if (!content || !(content.controls || []).some((c: Control) => c.type === 'component')) return content;
  return Object.assign({}, content, { controls: expandControls(content.controls, content.components || {}) });
}
// Controls that hold other controls: everything drawn inside one belongs to it (and moves and reflows with it).
export const CONTAINER_TYPES = ['box', 'card', 'hero'];

// Page themes: design tokens applied as CSS variables on the page, so the designer, the preview and every built
// application show the page alike. Only fonts installed with Windows are used (no internet at runtime).
export interface Theme { id: string; label: string; dark: boolean; bg: string; bgImage?: string; surface: string; surface2: string; input: string; text: string; dim: string; faint: string; line: string; line2: string; accent: string; accent2: string; radius: number; glass?: boolean }
export const THEMES: Theme[] = [
  { id: 'eagle', label: 'Eagle Dark', dark: true, bg: '#0d1b31', surface: '#10223d', surface2: '#0d2244', input: '#071733', text: '#e6eefc', dim: '#8da4c8', faint: '#50668c', line: '#17345f', line2: '#22497f', accent: '#1e8bff', accent2: '#22d3ee', radius: 10 },
  { id: 'light', label: 'Light', dark: false, bg: '#f4f7fb', surface: '#ffffff', surface2: '#eef2f8', input: '#ffffff', text: '#1b2536', dim: '#5d6b80', faint: '#98a3b4', line: '#dfe4ec', line2: '#c4cfdf', accent: '#1f6fb2', accent2: '#0e7490', radius: 10 },
  { id: 'midnight', label: 'Midnight Glass', dark: true, bg: '#14112e', bgImage: 'linear-gradient(135deg, #0f0c29, #302b63 60%, #24243e)', surface: 'rgba(255,255,255,.07)', surface2: 'rgba(255,255,255,.11)', input: 'rgba(0,0,0,.28)', text: '#f1efff', dim: '#b8b1de', faint: '#7d76a8', line: 'rgba(255,255,255,.13)', line2: 'rgba(255,255,255,.24)', accent: '#8b5cf6', accent2: '#ec4899', radius: 14, glass: true },
  { id: 'ocean', label: 'Ocean', dark: false, bg: '#eef6fb', bgImage: 'linear-gradient(160deg, #f4faff, #e1f0fa)', surface: '#ffffff', surface2: '#f0f7fc', input: '#ffffff', text: '#0f2a3d', dim: '#4d6b80', faint: '#8ca5b6', line: '#d5e5f0', line2: '#b9d2e3', accent: '#0284c7', accent2: '#14b8a6', radius: 12 },
  { id: 'forest', label: 'Forest', dark: true, bg: '#0e1f17', surface: '#132a1f', surface2: '#183527', input: '#0b1a13', text: '#e5f5ec', dim: '#93b8a3', faint: '#5c8270', line: '#1f4231', line2: '#2b5a43', accent: '#22c55e', accent2: '#a3e635', radius: 10 },
  { id: 'sunset', label: 'Sunset', dark: false, bg: '#fff7f0', bgImage: 'linear-gradient(160deg, #fff9f3, #ffece0)', surface: '#ffffff', surface2: '#fff3e8', input: '#ffffff', text: '#3b2416', dim: '#8a6650', faint: '#c0a08c', line: '#f3dccb', line2: '#e8c6ad', accent: '#f97316', accent2: '#e11d48', radius: 14 },
  { id: 'graphite', label: 'Graphite', dark: true, bg: '#161719', surface: '#1f2023', surface2: '#26282c', input: '#121315', text: '#ececec', dim: '#a1a1aa', faint: '#6b6b73', line: '#2d2f33', line2: '#3a3d42', accent: '#38bdf8', accent2: '#a78bfa', radius: 8 },
  { id: 'paper', label: 'Paper (minimal)', dark: false, bg: '#fafafa', surface: '#ffffff', surface2: '#f4f4f5', input: '#ffffff', text: '#18181b', dim: '#52525b', faint: '#a1a1aa', line: '#e4e4e7', line2: '#d4d4d8', accent: '#18181b', accent2: '#71717a', radius: 6 },
  { id: 'contrast', label: 'High contrast', dark: true, bg: '#000000', surface: '#000000', surface2: '#111111', input: '#000000', text: '#ffffff', dim: '#e0e0e0', faint: '#bdbdbd', line: '#ffffff', line2: '#ffffff', accent: '#ffd400', accent2: '#00e5ff', radius: 4 }
];
export const FONTS: { id: string; label: string; css: string }[] = [
  { id: 'segoe', label: 'Segoe UI (modern)', css: '"Segoe UI", "Microsoft YaHei", Tahoma, Arial, sans-serif' },
  { id: 'calibri', label: 'Calibri (soft)', css: 'Calibri, "Segoe UI", "Microsoft YaHei", Arial, sans-serif' },
  { id: 'trebuchet', label: 'Trebuchet (friendly)', css: '"Trebuchet MS", "Segoe UI", "Microsoft YaHei", Arial, sans-serif' },
  { id: 'verdana', label: 'Verdana (wide, readable)', css: 'Verdana, Tahoma, "Microsoft YaHei", sans-serif' },
  { id: 'georgia', label: 'Georgia (classic serif)', css: 'Georgia, Cambria, "Times New Roman", "Microsoft YaHei", serif' },
  { id: 'mono', label: 'Consolas (technical)', css: 'Consolas, "Courier New", "Microsoft YaHei", monospace' }
];
export const SHADOWS: Record<string, string> = {
  sm: '0 1px 3px rgba(0,0,0,.18)', md: '0 6px 18px rgba(0,0,0,.22)', lg: '0 18px 42px rgba(0,0,0,.32)',
  glow: '0 0 0 1px var(--brand, var(--blue)), 0 8px 30px var(--brand-soft, rgba(30,139,255,.35))'
};

function hexRgb(c: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(c || '').trim()); if (!m) return null;
  const h = m[1].length === 3 ? m[1].split('').map((x) => x + x).join('') : m[1];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}
// Text colour that reads best on a background colour: dark or white, whichever has the higher WCAG contrast.
export function inkOn(c: string): string {
  const v = hexRgb(c); if (!v) return '#ffffff';
  const l = v.map((x) => { const s = x / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); });
  const lum = 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2];
  const dark = 0.0056; // #111111
  return (lum + 0.05) / (dark + 0.05) > 1.05 / (lum + 0.05) ? '#111111' : '#ffffff';
}
export function themeOf(content: any): Theme | null { return content && content.theme ? THEMES.find((t) => t.id === content.theme) || null : null; }

// The page's look: tokens of its theme (a page without a theme follows the application's own look), then the
// page's own accent, corner radius, font, background and font size.
export function pageStyle(content: any): React.CSSProperties {
  const t = themeOf(content);
  const s: any = {};
  if (t) {
    Object.assign(s, {
      '--bg': t.bg, '--panel': t.surface, '--panel2': t.surface2, '--raise': t.surface2, '--line': t.line, '--line2': t.line2,
      '--text': t.text, '--dim': t.dim, '--faint': t.faint, '--ui-input': t.input, '--ui-accent2': t.accent2,
      '--green': t.dark ? '#22d36b' : '#1f9d55', '--red': t.dark ? '#ff4d5e' : '#d64545',
      '--ui-shadow': t.dark ? '0 6px 20px rgba(0,0,0,.35)' : '0 4px 16px rgba(30,45,70,.08)',
      '--ui-blur': t.glass ? 'blur(10px)' : 'none',
      color: t.text, background: t.bgImage || t.bg
    });
  }
  const accent = content.accent || (t ? t.accent : '');
  if (accent) {
    const v = hexRgb(accent);
    Object.assign(s, { '--blue': accent, '--brand': accent, '--ui-on-accent': inkOn(accent), '--brand-soft': v ? 'rgba(' + v.join(',') + ',.35)' : accent });
  }
  const radius = content.radius !== undefined && content.radius !== '' ? Number(content.radius) : t ? t.radius : null;
  if (radius !== null && !isNaN(radius)) s['--radius'] = radius + 'px';
  const font = FONTS.find((f) => f.id === content.font);
  if (font) s.fontFamily = font.css;
  if (content.background) s.background = content.background2 ? 'linear-gradient(' + (content.gradientAngle || 135) + 'deg, ' + content.background + ', ' + content.background2 + ')' : content.background;
  if (content.fontSize) s.fontSize = content.fontSize;
  return s;
}

// Where a live interface gets its data and runs its activities.
export interface InterfaceSource {
  // Aggregate query ({ table, fields, groupBy, aggregates, filters, orderBy, limit }) as Eagle Engine's /data/query.
  query(spec: any): Promise<{ items: any[] }>;
  rows(table: string, o: { limit: number; offset: number; filters?: any[] }): Promise<{ items: any[]; total: number }>;
  run(activity: string, input: any): Promise<{ status: string; output?: any; error?: string | null }>;
}

// Inline style of a control from its Appearance properties.
// Colours, corners, shadow and border: on a button they belong to the button itself, on others to the frame.
function surfaceStyle(c: Control): React.CSSProperties {
  const s: React.CSSProperties = {};
  if (c.fg) s.color = c.fg;
  if (c.bg) s.background = c.bg2 ? 'linear-gradient(135deg, ' + c.bg + ', ' + c.bg2 + ')' : c.bg;
  if (c.radius) { s.borderRadius = c.radius; s.overflow = 'hidden'; }
  if (c.shadow && SHADOWS[c.shadow]) s.boxShadow = SHADOWS[c.shadow];
  if (c.border) s.border = '1px solid ' + c.border;
  return s;
}
export function ctlStyle(c: Control): React.CSSProperties {
  const s: React.CSSProperties = c.type === 'button' ? {} : surfaceStyle(c);
  if (c.weight) s.fontWeight = c.weight;
  if (c.align) { s.textAlign = c.align; s.justifyContent = c.align === 'center' ? 'center' : c.align === 'right' ? 'flex-end' : 'flex-start'; }
  if (c.pad) s.padding = c.pad;
  if (c.opacity !== undefined && c.opacity !== null && c.opacity < 1) s.opacity = Math.max(0.05, c.opacity);
  return s;
}

// Responsive layout: a free design reflows on screens narrower than the page. Controls are grouped into rows
// (controls whose heights overlap form one row, read left to right); each container gets the controls drawn inside
// it. On a narrow screen a row wraps, so on a phone the page becomes one readable column.
export interface FlowItem { c: Control; rows: FlowRow[] }
export interface FlowRow { gap: number; justify: 'start' | 'center' | 'end'; items: FlowItem[] }
const inside = (a: Control, b: Control) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;
export function flowLayout(controls: Control[], width: number): FlowRow[] {
  const vis = controls.filter((c) => !c.hidden);
  const parent = new Map<string, string | null>();
  vis.forEach((c) => {
    let best: Control | null = null;
    vis.forEach((p) => {
      if (p === c || CONTAINER_TYPES.indexOf(p.type) < 0 || p.w * p.h <= c.w * c.h || !inside(c, p)) return;
      if (!best || p.w * p.h < best.w * best.h) best = p;
    });
    parent.set(c.id, best ? (best as Control).id : null);
  });
  const rowsOf = (owner: Control | null): FlowRow[] => {
    const list = vis.filter((c) => parent.get(c.id) === (owner ? owner.id : null)).sort((a, b) => a.y - b.y || a.x - b.x);
    const rows: { top: number; bottom: number; items: Control[] }[] = [];
    list.forEach((c) => {
      const r = rows[rows.length - 1];
      if (r && c.y < r.bottom - 2) { r.items.push(c); r.bottom = Math.max(r.bottom, c.y + c.h); } else rows.push({ top: c.y, bottom: c.y + c.h, items: [c] });
    });
    const left = owner ? owner.x : 0; const right = owner ? owner.x + owner.w : width;
    let prev = owner ? owner.y : 0;
    return rows.map((r, i) => {
      const items = r.items.sort((a, b) => a.x - b.x);
      const gap = owner && i === 0 ? 0 : Math.max(0, Math.min(40, r.top - prev));
      prev = r.bottom;
      let justify: FlowRow['justify'] = 'start';
      if (items.length === 1) {
        const c = items[0]; const mid = (left + right) / 2; const span = right - left;
        if (Math.abs(c.x + c.w / 2 - mid) < span * 0.06 && c.w < span * 0.8) justify = 'center';
        else if (right - (c.x + c.w) < span * 0.06 && c.x - left > span * 0.3) justify = 'end';
      }
      return { gap, justify, items: items.map((c) => ({ c, rows: CONTAINER_TYPES.indexOf(c.type) >= 0 ? rowsOf(c) : [] })) };
    });
  };
  return rowsOf(null);
}
// Controls that keep their own width in a reflowed row; all others share the row's width.
const INTRINSIC = ['button', 'checkbox', 'switch', 'icon', 'badge', 'image'];
// Controls whose height is their content (text grows on a narrow screen) rather than their design height.
const AUTO_HEIGHT = ['heading', 'label', 'text', 'number', 'date', 'select', 'checkbox', 'switch', 'radio', 'badge', 'card', 'hero', 'box'];
export function flowItemStyle(c: Control, ratio: number): React.CSSProperties {
  const intrinsic = INTRINSIC.indexOf(c.type) >= 0;
  const basis = Math.round(Math.max(Math.min(c.w, intrinsic ? c.w : 220), c.w * ratio));
  const s: React.CSSProperties = intrinsic ? { flex: '0 1 ' + basis + 'px', maxWidth: '100%' } : { flex: c.w + ' 1 ' + basis + 'px', minWidth: 0 };
  if (AUTO_HEIGHT.indexOf(c.type) >= 0) s.minHeight = c.type === 'card' || c.type === 'hero' || c.type === 'box' ? undefined : c.h; else s.height = c.h;
  return s;
}
// Renders flow rows; draw(c, children) draws one control (children: the rows of a container).
export function FlowView({ rows, ratio, draw }: { rows: FlowRow[]; ratio: number; draw(c: Control, children: React.ReactNode | null, style: React.CSSProperties): React.ReactNode }) {
  return <>{rows.map((r, i) => (
    <div key={i} className={'ui-flow-row j-' + r.justify} style={{ marginTop: r.gap }}>
      {r.items.map((it) => <React.Fragment key={it.c.id}>{draw(it.c, it.rows.length ? <FlowView rows={it.rows} ratio={ratio} draw={draw} /> : null, flowItemStyle(it.c, ratio))}</React.Fragment>)}
    </div>
  ))}</>;
}

// Prefixes every selector of a style sheet with a scope class so a page's CSS cannot restyle the application around it.
export function scopeCss(css: string, scope: string): string {
  return String(css || '').replace(/\/\*[\s\S]*?\*\//g, '').split('}').map((block) => {
    const i = block.indexOf('{'); if (i < 0) return '';
    const sel = block.slice(0, i).trim(); const body = block.slice(i + 1);
    if (!sel || sel.charAt(0) === '@') return '';
    return sel.split(',').map((x) => '.' + scope + ' ' + x.trim()).join(', ') + ' {' + body + '}';
  }).join('\n');
}

export interface RuntimeApi { vars: any; busy: string | null; tick: number; click(c: Control): void; template(t: string): string; options(c: Control): string[]; get(path: string): any; setVar(name: string, v: any): void; optionData: Record<string, string[]>; source: InterfaceSource }

// Static look of a control (design canvas) or its live form (preview / runtime).
export function ControlView({ c, design, value, onValue, run, children }: { c: Control; design?: boolean; value?: any; onValue?: (v: any) => void; run?: RuntimeApi; children?: React.ReactNode }) {
  const label = c.label ? <span className="ctl-label">{c.label}{c.required ? <b className="req">*</b> : null}</span> : null;
  const dis = design || c.readOnly;
  const tpl = (t?: string) => (run ? run.template(t || '') : t || '');
  switch (c.type) {
    case 'card': return (
      <div className="ctl-card">
        {c.label || c.sub || c.icon ? <div className="ctl-card-head">{c.icon ? <span className="ctl-card-icon"><Icon name={c.icon} size={18} /></span> : null}<div><b>{tpl(c.label)}</b>{c.sub ? <small>{tpl(c.sub)}</small> : null}</div></div> : null}
        {children ? <div className="ctl-card-body">{children}</div> : null}
      </div>
    );
    case 'hero': return (
      <div className="ctl-hero">
        <div className="ctl-hero-text">{c.icon ? <Icon name={c.icon} size={30} /> : null}<h1 style={{ fontSize: c.size || 30 }}>{tpl(c.text)}</h1>{c.sub ? <p>{tpl(c.sub)}</p> : null}</div>
        {children ? <div className="ctl-hero-body">{children}</div> : null}
      </div>
    );
    case 'icon': return <div className="ctl-icon" style={{ color: c.color || undefined }}><Icon name={c.icon || 'star'} size={c.size || Math.max(16, Math.min(c.w, c.h) - 8)} /></div>;
    case 'badge': return <div className="ctl-badge-wrap"><span className="ctl-badge" style={c.color ? { background: c.color, color: inkOn(c.color) } : undefined}>{c.icon ? <Icon name={c.icon} size={13} /> : null}{tpl(c.text)}</span></div>;
    case 'heading': return <div className="ctl-heading" style={{ fontSize: c.size || 22 }}>{run ? run.template(c.text || '') : c.text}</div>;
    case 'label': return <div className="ctl-text" style={{ fontSize: c.size || 14 }}>{run ? run.template(c.text || '') : c.text}</div>;
    case 'text': return <label className="ctl-field">{label}<input disabled={dis} placeholder={c.placeholder} value={value === undefined || value === null ? '' : value} onChange={(e) => onValue && onValue(e.target.value)} /></label>;
    case 'number': return <label className="ctl-field">{label}<input type="number" disabled={dis} placeholder={c.placeholder} value={value === undefined || value === null ? '' : value} onChange={(e) => onValue && onValue(e.target.value === '' ? '' : Number(e.target.value))} /></label>;
    case 'date': return <label className="ctl-field">{label}<input type="date" disabled={dis} value={value || ''} onChange={(e) => onValue && onValue(e.target.value)} /></label>;
    case 'textarea': return <label className="ctl-field fill">{label}<textarea disabled={dis} placeholder={c.placeholder} value={value || ''} onChange={(e) => onValue && onValue(e.target.value)} /></label>;
    case 'checkbox': return <label className="ctl-check"><input type="checkbox" disabled={dis} checked={!!value} onChange={(e) => onValue && onValue(e.target.checked)} />{c.label}</label>;
    case 'switch': return <label className="ctl-check ctl-switch"><input type="checkbox" disabled={dis} checked={!!value} onChange={(e) => onValue && onValue(e.target.checked)} /><i />{c.label}</label>;
    case 'radio': {
      const opts = String(c.options || '').split(',').map((s) => s.trim()).filter(Boolean);
      return <fieldset className="ctl-radio"><legend>{c.label}{c.required ? <b className="req">*</b> : null}</legend>{opts.map((o) => <label key={o}><input type="radio" disabled={dis} checked={value === o} onChange={() => onValue && onValue(o)} />{o}</label>)}</fieldset>;
    }
    case 'progress': { const v = design ? 60 : Math.max(0, Math.min(100, Number(run ? run.get(c.bind || '') : 0) || 0)); return <div className="ctl-progress">{label}<div className="track"><i style={{ width: v + '%', background: c.color || undefined }} /></div><small>{design ? (c.bind || '?') : Math.round(v) + '%'}</small></div>; }
    case 'image': return c.text ? <img className="ctl-image" src={c.text} alt={c.label || ''} draggable={false} /> : <div className="ctl-table-ph"><Icon name="image" size={22} /><small>set the image source</small></div>;
    case 'select': {
      const opts = run ? run.options(c) : String(c.options || '').split(',').map((s) => s.trim()).filter(Boolean);
      return <label className="ctl-field">{label}<select disabled={dis} value={value === undefined || value === null ? '' : value} onChange={(e) => onValue && onValue(e.target.value)}><option value="">{c.placeholder || '(choose)'}</option>{opts.map((o) => <option key={o} value={o}>{o}</option>)}</select></label>;
    }
    case 'button': return <button className={'ctl-button' + (run && run.busy === c.id ? ' busy' : '')} style={surfaceStyle(c)} disabled={design || (run && !!run.busy)} onClick={() => run && run.click(c)}>{run && run.busy === c.id ? <span className="spin" /> : c.icon ? <Icon name={c.icon} size={16} /> : null}{c.label || 'Button'}</button>;
    case 'divider': return <hr className="ctl-divider" />;
    case 'tabs': {
      const tabs = String(c.options || '').split(',').map((s) => s.trim()).filter(Boolean);
      const cur = value || c.default || tabs[0] || '';
      return <div className="ctl-tabs">{tabs.map((t) => <button key={t} type="button" className={cur === t ? 'on' : ''} disabled={design} onClick={() => onValue && onValue(t)}>{t}</button>)}</div>;
    }
    case 'upload': return <label className="ctl-field">{label}<UploadInput c={c} value={value} onValue={onValue} disabled={!!dis} /></label>;
    case 'signature': return <div className="ctl-field fill">{label}<SignaturePad value={value} onValue={onValue} disabled={!!dis} /></div>;
    case 'search': return <label className="ctl-field ctl-search">{label}<SearchInput value={value} placeholder={c.placeholder || 'Search'} onValue={onValue} disabled={!!dis} /></label>;
    case 'component': return <div className="ctl-component">{children || <div className="ctl-table-ph"><Icon name="layers" size={22} /><span>{c.component || 'choose a component'}</span></div>}</div>;
    case 'box': return <fieldset className="ctl-box"><legend>{c.label}</legend>{children}</fieldset>;
    case 'table': return run ? <RuntimeTable c={c} run={run} /> : <div className="ctl-table-ph"><Icon name="table" size={22} /><span>{c.label}</span><small>{c.source === 'variable' ? 'from ' + (c.variable || '?') : c.table ? 'app_' + c.table : 'choose a table'}</small></div>;
    case 'chart': return run ? <RuntimeChart c={c} run={run} /> : <div className="ctl-table-ph"><Icon name="chart" size={22} /><span>{c.label}</span><small>{c.chart} · {c.agg}({c.yField || '*'}) by {c.xField || '?'} · {c.table || 'choose a table'}</small></div>;
    case 'isokpi': return run ? <RuntimeIsoKpi c={c} run={run} /> : <IsoKpiView c={c} result={null} />;
    case 'kpi': return run ? <RuntimeKpi c={c} run={run} /> : <div className="ctl-kpi"><small>{c.label}</small><b style={{ color: c.color }}>123</b><small>{c.agg}({c.yField || '*'}) {c.table || ''}</small></div>;
    default: return <div>{c.type}</div>;
  }
}

const errText = (e: any) => (e && e.message) || String(e);

// A file chosen on the device, kept as { name, mime, size, data (base64) }; pictures are shown.
function UploadInput({ c, value, onValue, disabled }: { c: Control; value: any; onValue?: (v: any) => void; disabled: boolean }) {
  const [err, setErr] = useState<string | null>(null);
  const pick = (f: File | null) => {
    setErr(null);
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) { setErr('The file is larger than 5 MB'); return; }
    const r = new FileReader();
    r.onload = () => { const s = String(r.result || ''); onValue && onValue({ name: f.name, mime: f.type || 'application/octet-stream', size: f.size, data: s.slice(s.indexOf(',') + 1) }); };
    r.onerror = () => setErr('The file cannot be read');
    r.readAsDataURL(f);
  };
  const v = value && typeof value === 'object' ? value : null;
  return <div className="ctl-upload">
    <input type="file" accept={c.accept || undefined} disabled={disabled} onChange={(e) => pick(e.target.files && e.target.files[0] ? e.target.files[0] : null)} />
    {v ? <div className="ctl-upload-file">{/^image\//.test(v.mime || '') ? <img src={'data:' + v.mime + ';base64,' + v.data} alt={v.name} /> : <Icon name="file" size={16} />}<span>{v.name}</span><small>{Math.round((v.size || 0) / 1024)} KB</small>{!disabled ? <button type="button" className="x" onClick={() => onValue && onValue(null)}><Icon name="x" size={12} /></button> : null}</div> : null}
    {err ? <div className="ctl-err">{err}</div> : null}
  </div>;
}

// A signature drawn with a finger, pen or mouse, kept as a PNG image (base64).
function SignaturePad({ value, onValue, disabled }: { value: any; onValue?: (v: any) => void; disabled: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const last = useRef<{ x: number; y: number } | null>(null);
  const inked = useRef(false);
  const pos = (e: React.PointerEvent) => { const r = ref.current!.getBoundingClientRect(); return { x: (e.clientX - r.left) * (ref.current!.width / r.width), y: (e.clientY - r.top) * (ref.current!.height / r.height) }; };
  const down = (e: React.PointerEvent) => { if (disabled) return; e.preventDefault(); last.current = pos(e); };
  const move = (e: React.PointerEvent) => { if (!last.current || disabled) return; const g = ref.current!.getContext('2d')!; const p = pos(e); g.strokeStyle = '#0b2a66'; g.lineWidth = 2.5; g.lineCap = 'round'; g.beginPath(); g.moveTo(last.current.x, last.current.y); g.lineTo(p.x, p.y); g.stroke(); last.current = p; inked.current = true; };
  const up = () => { if (!last.current) return; last.current = null; if (inked.current && onValue) { const u = ref.current!.toDataURL('image/png'); onValue(u.slice(u.indexOf(',') + 1)); } };
  const clear = () => { const g = ref.current && ref.current.getContext('2d'); if (g) g.clearRect(0, 0, ref.current!.width, ref.current!.height); inked.current = false; onValue && onValue(''); };
  if (value && !inked.current) return <div className="ctl-sig"><img src={'data:image/png;base64,' + value} alt="signature" />{!disabled ? <button type="button" className="ctl-sig-clear" onClick={() => onValue && onValue('')}>Sign again</button> : null}</div>;
  return <div className="ctl-sig"><canvas ref={ref} width={480} height={160} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={up} />{!disabled ? <button type="button" className="ctl-sig-clear" onClick={clear}>Clear</button> : null}</div>;
}

// Search text, passed on after a short pause (tables with this search control refresh with it).
function SearchInput({ value, placeholder, onValue, disabled }: { value: any; placeholder: string; onValue?: (v: any) => void; disabled: boolean }) {
  const [t, setT] = useState(value || '');
  useEffect(() => { const h = setTimeout(() => { if ((value || '') !== t && onValue) onValue(t); }, 300); return () => clearTimeout(h); }, [t]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div className="ctl-search-box"><Icon name="search" size={14} /><input value={t} placeholder={placeholder} disabled={disabled} onChange={(e) => setT(e.target.value)} />{t ? <button type="button" className="x" onClick={() => setT('')}><Icon name="x" size={12} /></button> : null}</div>;
}
// Kept here (not from ./ui) so the module has no dependency on any one application's api or store.
function ErrorBox({ error }: { error: string }) { return <div className="error-box"><Icon name="alert" size={16} />{error}</div>; }
function Empty({ icon, children }: { icon?: string; children: React.ReactNode }) { return <div className="empty">{icon ? <Icon name={icon} size={30} /> : null}<div>{children}</div></div>; }

// A live form, page or dashboard. onLog receives what happens (the IDE shows it in its Output panel).
// viewWidth: the screen width to show (the designer's tablet and phone preview); otherwise a responsive page
// measures the space it is given.
export function InterfaceRuntime({ content: rawContent, kind, source, onLog, debug, onResult, viewWidth }: { content: any; kind: string; source: InterfaceSource; onLog?(level: 'info' | 'error' | 'success', text: string): void; debug?: boolean; onResult?(activity: string, output: any): void; viewWidth?: number }) {
  const log = onLog || (() => undefined);
  const content = useMemo(() => expandComponents(rawContent), [rawContent]);
  const host = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState(0);
  useEffect(() => {
    const el = host.current;
    if (!el || !content.responsive || viewWidth) return undefined;
    const fit = () => setMeasured(el.clientWidth);
    fit();
    const RO = (window as any).ResizeObserver;
    if (RO) { const ro = new RO(fit); ro.observe(el); return () => ro.disconnect(); }
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [content.responsive, viewWidth]);
  const controls: Control[] = content.controls || [];
  const initial = useMemo(() => { let v: any = {}; controls.forEach((c) => { if (c.bind && c.default !== undefined && c.default !== '') v = setPath(v, c.bind, c.type === 'number' ? Number(c.default) : c.type === 'checkbox' ? c.default === 'true' : c.default); }); return v; }, [content]); // eslint-disable-line react-hooks/exhaustive-deps
  const [vars, setVars] = useState<any>(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ level: string; text: string } | null>(null);
  const [tick, setTick] = useState(0);
  const [optionData, setOptionData] = useState<Record<string, string[]>>({});

  useEffect(() => {
    controls.filter((c) => c.type === 'select' && /^\w+:\w+$/.test(c.options || '')).forEach((c) => {
      const [t, col] = String(c.options).split(':');
      source.query({ table: t, fields: [col], groupBy: [col], orderBy: col, limit: 500 }).then((r) => setOptionData((o) => Object.assign({}, o, { [c.id]: r.items.map((x: any) => String(x[col])) }))).catch(() => undefined);
    });
  }, [content, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  // On load: run the configured activity once and keep its result.
  useEffect(() => {
    const ol = content.onLoad;
    if (!ol || !ol.activity) return;
    runActivity(ol.activity, Object.assign({}, initial), ol.resultTo || 'data', { id: '__load' } as Control);
  }, [content.onLoad && content.onLoad.activity]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (kind !== 'dashboard' || !content.refreshSec) return undefined;
    const t = setInterval(() => setTick((x) => x + 1), Math.max(5, content.refreshSec) * 1000);
    return () => clearInterval(t);
  }, [kind, content.refreshSec]);

  const runActivity = async (code: string, input: any, resultTo: string, c: Control) => {
    setBusy(c.id); setMsg(null);
    try {
      log('info', 'Run ' + code + ' ' + JSON.stringify(input));
      const e = await source.run(code, input);
      if (e.status === 'completed') {
        setVars((v: any) => setPath(v, resultTo || 'result', e.output));
        setMsg({ level: 'success', text: code + ' completed' }); log('success', code + ' completed: ' + JSON.stringify(e.output));
        if (onResult) onResult(code, e.output);
        setTick((x) => x + 1);
      } else if (e.status === 'queued-offline') {
        setMsg({ level: 'info', text: code + ' will run when the connection to the server is back' }); log('info', code + ' queued offline');
      } else { setMsg({ level: 'error', text: code + ' ' + e.status + ': ' + (e.error || '') }); log('error', code + ': ' + (e.error || e.status)); }
    } catch (x: any) { setMsg({ level: 'error', text: errText(x) }); log('error', errText(x)); } finally { setBusy(null); }
  };

  const api: RuntimeApi = {
    vars, busy, tick, optionData, source,
    get: (p) => getPath(vars, p),
    setVar: (n, v) => setVars((o: any) => setPath(o, n, v)),
    template: (t) => t.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, p) => fmtValue(getPath(vars, p))),
    options: (c) => optionData[c.id] || String(c.options || '').split(',').map((s) => s.trim()).filter((s) => s && !/^\w+:\w+$/.test(s)),
    click: (c) => {
      if (c.action === 'clear') { setVars(initial); setMsg(null); return; }
      if (c.action === 'refresh') { setTick((x) => x + 1); return; }
      const fields = controls.filter((x) => x.bind && INPUT_TYPES.indexOf(x.type) >= 0);
      if (c.action === 'submit') {
        const missing = fields.filter((x) => x.required && (getPath(vars, x.bind!) === undefined || getPath(vars, x.bind!) === ''));
        if (missing.length) { setMsg({ level: 'error', text: missing.map((m) => m.label || m.bind).join(', ') + ' required' }); return; }
        const code = (content.submit || {}).activity;
        if (!code) { setMsg({ level: 'error', text: 'No submit activity configured' }); return; }
        const input: any = {}; fields.forEach((x) => { const v = getPath(vars, x.bind!); if (v !== undefined && v !== '') input[x.bind!] = v; });
        runActivity(code, input, (content.submit || {}).resultTo || 'result', c);
        return;
      }
      if (!c.activity) { setMsg({ level: 'error', text: 'Choose the activity this button runs' }); return; }
      const m = c.mapping || {};
      const input = Object.keys(m).length ? Object.keys(m).reduce((o: any, k) => { o[k] = getPath(vars, m[k]); return o; }, {}) : Object.assign({}, vars);
      runActivity(c.activity, input, c.resultTo || 'result', c);
    }
  };

  const scope = 'uis-' + String(content.title || 'page').replace(/[^A-Za-z0-9]/g, '').slice(0, 20) + (controls.length);
  const width = content.width || 800;
  const avail = viewWidth || measured;
  const flow = !!content.responsive && avail > 0 && avail < width;
  // A new value of an input; then its change behaviour: assignments (evaluated with the new value) and an activity.
  const changed = (c: Control, v: any) => {
    if (!c.bind) return;
    let nv = setPath(vars, c.bind, v);
    const ch = c.change;
    if (ch && ch.assign) Object.keys(ch.assign).forEach((k) => { try { nv = setPath(nv, k, expr.evaluate(String(ch.assign![k]), Object.assign({}, nv, { vars: nv, value: v }))); } catch (e) { log('error', c.id + ' change ' + k + ': ' + errText(e)); } });
    setVars(nv);
    if (ch && ch.activity) {
      const m = ch.mapping || {};
      const input = Object.keys(m).length ? Object.keys(m).reduce((o: any, k) => { o[k] = getPath(nv, m[k]); return o; }, {}) : Object.assign({}, nv);
      runActivity(ch.activity, input, ch.resultTo || 'result', c);
    }
  };
  const shown = controls.filter((c) => visibleWith(c, vars));
  const draw = (c: Control, children: React.ReactNode | null, place: React.CSSProperties) => (
    <div key={c.id} className={'ui-ctl t-' + c.type + (c.anim ? ' ui-anim-' + c.anim : '') + (c.className ? ' ' + c.className : '')} style={Object.assign({}, place, ctlStyle(c))}>
      <ControlView c={c} run={api} value={c.bind ? getPath(vars, c.bind) : undefined} onValue={(v) => changed(c, v)}>{children}</ControlView>
    </div>
  );
  return (
    <div className={'ui-runtime' + (content.responsive ? ' responsive' : '')} ref={host}>
      {content.css ? <style>{scopeCss(content.css, scope)}</style> : null}
      <div className={'ui-canvas run theme-' + (content.theme || 'eagle') + (themeOf(content) ? ' themed' : '') + (flow ? ' flow' : '') + ' ' + scope} style={Object.assign(flow ? { width: avail } : { width, height: content.height || 500 }, pageStyle(content))}>
        {flow ? <FlowView rows={flowLayout(shown, width)} ratio={avail / width} draw={draw} />
          : shown.map((c) => draw(c, null, { left: c.x, top: c.y, width: c.w, height: c.h }))}
      </div>
      {msg ? <div className={'ui-msg ' + msg.level}>{msg.text}</div> : null}
      {debug ? <details className="ui-vars"><summary>Variables</summary><pre className="code-view">{JSON.stringify(vars, null, 2)}</pre></details> : null}
    </div>
  );
}

function asRows(v: any): any[] { if (Array.isArray(v)) return v; if (v && Array.isArray(v.items)) return v.items; if (v && typeof v === 'object') return [v]; return []; }

function RuntimeTable({ c, run }: { c: Control; run: RuntimeApi }) {
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const size = c.pageSize || 10;
  const fromVar = c.source === 'variable';
  const varRows = fromVar ? asRows(run.get(c.variable || '')) : null;
  const [total, setTotal] = useState(0);
  // A search control's text (searchVar) finds rows whose search columns contain it.
  const q = c.searchVar ? String(run.get(c.searchVar) || '').trim() : '';
  const searchCols = String(c.searchFields || c.columns || '').split(',').map((s) => s.trim()).filter(Boolean);
  useEffect(() => { setPage(0); }, [q]);
  useEffect(() => {
    if (fromVar || !c.table) return;
    const filters = q && searchCols.length ? [{ or: searchCols.map((col) => ({ column: col, op: 'like', value: '%' + q + '%' })) }] : undefined;
    run.source.rows(c.table, { limit: size, offset: page * size, filters }).then((r) => { setRows(r.items); setTotal(r.total); setErr(null); }).catch((e) => setErr(errText(e)));
  }, [c.table, page, size, run.tick, fromVar, q]); // eslint-disable-line react-hooks/exhaustive-deps
  const data = fromVar ? varRows!.slice(page * size, page * size + size) : rows;
  const count = fromVar ? varRows!.length : total;
  const cols = c.columns ? c.columns.split(',').map((s) => s.trim()).filter(Boolean) : Object.keys(data[0] || {});
  return (
    <div className="ctl-table">
      {c.label ? <div className="ctl-label">{c.label}</div> : null}
      {err ? <ErrorBox error={err} /> : null}
      <div className="tbl-scroll"><table className="grid-table hover"><thead><tr>{cols.map((k) => <th key={k}>{(c.headers || {})[k] || k}</th>)}</tr></thead>
        <tbody>{data.map((r, i) => <tr key={i} className={c.bind && run.get(c.bind) === r ? 'on clickable' : 'clickable'} onClick={() => c.bind && run.setVar(c.bind, r)}>{cols.map((k) => <td key={k}>{fmtValue(r[k])}</td>)}</tr>)}</tbody></table></div>
      <div className="pager"><button disabled={page === 0} onClick={() => setPage(page - 1)}>‹</button><span>{count ? page * size + 1 : 0}-{Math.min(count, (page + 1) * size)} of {count}</span><button disabled={(page + 1) * size >= count} onClick={() => setPage(page + 1)}>›</button></div>
    </div>
  );
}

function useAggregate(c: Control, run: RuntimeApi, grouped: boolean) {
  const [data, setData] = useState<any[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (!c.table || (grouped && !c.xField)) return;
    const agg = c.agg || 'sum';
    run.source.query({
      table: c.table, groupBy: grouped ? [c.xField] : [], fields: grouped ? [c.xField] : [],
      aggregates: [{ fn: agg, column: agg === 'count' ? '*' : c.yField, as: 'value' }],
      filters: c.filterField && c.filterValue !== undefined && c.filterValue !== '' ? [{ column: c.filterField, op: 'eq', value: run.template(c.filterValue) }] : [],
      orderBy: grouped ? c.xField : undefined, limit: 200
    }).then((r) => { setData(r.items); setErr(null); }).catch((e) => setErr(errText(e)));
  }, [c.table, c.xField, c.yField, c.agg, c.filterField, c.filterValue, run.tick, grouped]); // eslint-disable-line react-hooks/exhaustive-deps
  return { data, err };
}

function RuntimeChart({ c, run }: { c: Control; run: RuntimeApi }) {
  const { data, err } = useAggregate(c, run, true);
  if (!c.table) return <Empty icon="chart">Choose a table</Empty>;
  return (
    <div className="ctl-chart">
      {c.label ? <div className="ctl-label">{c.label}</div> : null}
      {err ? <ErrorBox error={err} /> : data ? <BarChart type={c.chart || 'bar'} data={data.map((r) => ({ label: fmtValue(r[c.xField!]), value: Number(r.value) || 0 }))} color={c.color} /> : <span className="spin" />}
    </div>
  );
}

function RuntimeKpi({ c, run }: { c: Control; run: RuntimeApi }) {
  const { data, err } = useAggregate(c, run, false);
  const v = data && data[0] ? Number(data[0].value) || 0 : null;
  const text = v === null ? '…' : c.format === 'currency' ? v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : c.format === 'percent' ? (v * 100).toFixed(1) + '%' : v.toLocaleString();
  return <div className="ctl-kpi"><small>{c.label}</small>{err ? <small className="c-red">{err}</small> : <b style={{ color: c.color }}>{text}</b>}<small>{c.agg}{c.yField ? '(' + c.yField + ')' : ''} · {c.table}</small></div>;
}

// ISO 22400-2 KPI from a business table: each input is an aggregate of a column (or a fixed value); one query, then
// the KPI formula of Eagle Engine (iso/kpi22400.js), so the number equals the engine's and works offline as well.
function RuntimeIsoKpi({ c, run }: { c: Control; run: RuntimeApi }) {
  const [res, setRes] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const k = ISO_KPIS.find((x) => x.id === c.kpi);
  const map = c.mapping || {};
  useEffect(() => {
    if (!k) return;
    const inputs = kpiSourceInputs(k);
    const values: Record<string, number> = {};
    const aggs: any[] = [];
    inputs.forEach((i) => {
      const s = parseKpiSource(map[i]);
      if (s && 'value' in s) values[i] = s.value;
      else if (s) aggs.push({ fn: s.fn, column: s.column, as: i });
    });
    const done = (row: any) => { aggs.forEach((a) => { const v = row ? row[a.as] : null; if (v !== null && v !== undefined) values[a.as] = Number(v); }); setRes(computeKpi(k.id, values)); setErr(null); };
    if (!aggs.length) { done(null); return; }
    if (!c.table) { setErr('Choose a table'); return; }
    run.source.query({ table: c.table, fields: [], groupBy: [], aggregates: aggs,
      filters: c.filterField && c.filterValue !== undefined && c.filterValue !== '' ? [{ column: c.filterField, op: 'eq', value: run.template(c.filterValue) }] : [], limit: 1 })
      .then((r) => done(r.items[0] || null)).catch((e) => setErr(errText(e)));
  }, [c.kpi, c.table, JSON.stringify(map), c.filterField, c.filterValue, run.tick]); // eslint-disable-line react-hooks/exhaustive-deps
  return err ? <div className="ctl-kpi"><small>{c.label || (k ? k.name : 'ISO 22400 KPI')}</small><small className="c-red">{err}</small></div> : <IsoKpiView c={c} result={res} />;
}

function IsoKpiView({ c, result }: { c: Control; result: any }) {
  const k = ISO_KPIS.find((x) => x.id === c.kpi);
  // Live: the computed value; on the design canvas a sample of the indicator's kind.
  const shown = result ? kpiText(result) : !k ? '–' : k.unit === '%' ? '85.0 %' : '120';
  let color = c.color;
  if (result && result.value !== null && c.target !== undefined && c.target !== null && k) {
    const v = result.percent !== null ? result.percent : result.value;
    color = (k.good === 'higher' ? v >= c.target : v <= c.target) ? '#22c55e' : '#ef4444';
  }
  return (
    <div className="ctl-kpi" title={k ? k.name + ' = ' + k.formula + ' (' + k.ref + ')' : ''}>
      <small>{c.label || (k ? k.name : 'Choose an ISO 22400 KPI')}</small>
      <b style={{ color }}>{shown}</b>
      <small>{k ? k.formula : 'ISO 22400-2'}{c.target !== undefined && c.target !== null ? ' · target ' + c.target + (k && k.unit === '%' ? ' %' : '') : ''}{result && result.missing && result.missing.length ? ' · missing ' + result.missing.join(', ') : ''}</small>
    </div>
  );
}
