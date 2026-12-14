// The look of the IDE on this computer: colour theme, density, text size, side of the panels, left rail, corners and
// tab style (File › Settings › Appearance). Kept in this computer's IDE storage and applied at once to <html> as
// data-* attributes: the theme and size copies of the style sheets (lib/theme-transform.ts, vite.config.ts) and the
// layout rules of styles.css follow them. Designs, data and code are not changed.
import { useEffect, useState } from 'react';
import { THEMES, DENSITIES, TEXT_SIZES, BASE_TEXT, CORNERS } from './theme-transform';

export type Side = 'left' | 'right';
export type Rail = 'auto' | 'icons' | 'labels' | 'hidden';
export type TabStyle = 'underline' | 'boxed';
export interface Appearance { theme: string; density: string; size: number; side: Side; rail: Rail; corners: string; tabs: TabStyle }
export const DEFAULT_APPEARANCE: Appearance = { theme: 'eagle', density: 'normal', size: BASE_TEXT, side: 'left', rail: 'auto', corners: 'rounded', tabs: 'underline' };
export const RAILS: { id: Rail; label: string }[] = [{ id: 'auto', label: 'Automatic' }, { id: 'icons', label: 'Icons' }, { id: 'labels', label: 'Icons and labels' }, { id: 'hidden', label: 'Hidden' }];
export const SIDES: { id: Side; label: string }[] = [{ id: 'left', label: 'Left' }, { id: 'right', label: 'Right' }];
export const TAB_STYLES: { id: TabStyle; label: string }[] = [{ id: 'underline', label: 'Underline' }, { id: 'boxed', label: 'Boxed' }];

const KEY = 'ide.appearance';
const one = <T>(v: any, ok: T[], d: T): T => (ok.indexOf(v) >= 0 ? v : d);
function clean(a: any): Appearance {
  const d = DEFAULT_APPEARANCE; a = a || {};
  return {
    theme: one(a.theme, THEMES.map((t) => t.id), d.theme), density: one(a.density, DENSITIES.map((x) => x.id), d.density),
    size: one(Number(a.size), TEXT_SIZES, d.size), side: one(a.side, ['left', 'right'] as Side[], d.side),
    rail: one(a.rail, RAILS.map((r) => r.id), d.rail), corners: one(a.corners, CORNERS.map((c) => c.id), d.corners), tabs: one(a.tabs, ['underline', 'boxed'] as TabStyle[], d.tabs)
  };
}
// No window (the unit tests load the IDE's modules in Node): the defaults, applied nowhere.
const inWindow = typeof window !== 'undefined' && typeof document !== 'undefined';
function load(): Appearance {
  let a: any = null;
  try { a = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { a = null; }
  // Before: only the rail's "Expand activity bar" was kept.
  try { if (!a && localStorage.getItem('ide.rail') === '1') a = { rail: 'labels' }; } catch (e) { /* no storage */ }
  return clean(a);
}
let current = load();
const listeners = new Set<(a: Appearance) => void>();

// The defaults leave <html> without the attribute: the style sheets as written.
function apply(a: Appearance) {
  if (!inWindow) return;
  const el = document.documentElement; const d = DEFAULT_APPEARANCE;
  const set = (name: string, v: string, def: string) => { if (v === def) el.removeAttribute(name); else el.setAttribute(name, v); };
  set('data-theme', a.theme, d.theme); set('data-density', a.density, d.density); set('data-size', String(a.size), String(d.size));
  set('data-side', a.side, d.side); set('data-corners', a.corners, d.corners); set('data-tabs', a.tabs, d.tabs);
  const t = THEMES.find((x) => x.id === a.theme);
  el.style.colorScheme = t && !t.dark ? 'light' : 'dark';
}
apply(current);

export const appearance = () => current;
export function setAppearance(patch: Partial<Appearance>) {
  current = clean(Object.assign({}, current, patch));
  try { localStorage.setItem(KEY, JSON.stringify(current)); } catch (e) { /* storage full: applies until the IDE closes */ }
  apply(current);
  listeners.forEach((f) => f(current));
}
export function resetAppearance() { setAppearance(DEFAULT_APPEARANCE); }
export function useAppearance(): Appearance {
  const [a, setA] = useState(current);
  useEffect(() => { listeners.add(setA); return () => { listeners.delete(setA); }; }, []);
  return a;
}
