// Appearance of the IDE: colour themes and layout sizes, worked out from the IDE's own style sheets.
// The style sheets are written for the Eagle Dark theme. At build time (vite.config.ts, themeVariants) every rule that
// carries a colour, a padding, a font size or a corner radius gets one copy per theme / density / text size / corner
// style, holding only the values that change; a copy applies when <html> carries that choice (data-theme, data-density,
// data-size, data-corners: lib/appearance.ts), so a choice applies at once, without a reload. The same functions give
// the theme previews of File › Settings. Pure functions: used by the build (Node) and by the window.

// ---------------------------------------------------------------- the choices
export interface ThemeSpec {
  id: string; label: string; dark: boolean;
  hue?: number; chroma?: number;        // dark themes: the hue and colourfulness of the neutral greys (backgrounds, text, lines)
  light?: boolean; contrast?: boolean;  // light: lightness turned over; contrast: black and white with bright accents
}
export const THEMES: ThemeSpec[] = [
  { id: 'eagle', label: 'Eagle Dark', dark: true },
  { id: 'midnight', label: 'Midnight', dark: true, hue: 292, chroma: 1.35 },
  { id: 'graphite', label: 'Graphite', dark: true, chroma: 0.12 },
  { id: 'forest', label: 'Forest', dark: true, hue: 160, chroma: 0.95 },
  { id: 'ocean', label: 'Ocean', dark: true, hue: 205, chroma: 1.2 },
  { id: 'light', label: 'Light', dark: false, light: true, chroma: 0.55 },
  { id: 'paper', label: 'Warm Light', dark: false, light: true, hue: 75, chroma: 0.45 },
  { id: 'contrast', label: 'High Contrast', dark: true, contrast: true }
];
export const DENSITIES = [{ id: 'compact', label: 'Compact', factor: 0.72 }, { id: 'normal', label: 'Normal', factor: 1 }, { id: 'comfortable', label: 'Comfortable', factor: 1.3 }];
export const TEXT_SIZES = [12, 13, 14, 15, 16];
export const BASE_TEXT = 13;
export const CORNERS = [{ id: 'square', label: 'Square' }, { id: 'rounded', label: 'Rounded' }, { id: 'round', label: 'Round' }];

// ---------------------------------------------------------------- colours (sRGB <-> OKLCH)
interface Rgba { r: number; g: number; b: number; a: number }
interface Lch { l: number; c: number; h: number; a: number }
const toLin = (v: number) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
const fromLin = (v: number) => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
function toLch(c: Rgba): Lch {
  const r = toLin(c.r); const g = toLin(c.g); const b = toLin(c.b);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { l: L, c: Math.sqrt(A * A + B * B), h: (Math.atan2(B, A) * 180 / Math.PI + 360) % 360, a: c.a };
}
function fromLch(x: Lch): Rgba {
  const A = x.c * Math.cos(x.h * Math.PI / 180); const B = x.c * Math.sin(x.h * Math.PI / 180);
  const l = Math.pow(x.l + 0.3963377774 * A + 0.2158037573 * B, 3);
  const m = Math.pow(x.l - 0.1055613458 * A - 0.0638541728 * B, 3);
  const s = Math.pow(x.l - 0.0894841775 * A - 1.291485548 * B, 3);
  const cl = (v: number) => Math.max(0, Math.min(255, Math.round(fromLin(v))));
  return { r: cl(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s), g: cl(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s), b: cl(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s), a: x.a };
}
const COLOR_RE = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|\b(?:white|black)\b/g;
function parse(t: string): Rgba | null {
  if (t === 'white') return { r: 255, g: 255, b: 255, a: 1 };
  if (t === 'black') return { r: 0, g: 0, b: 0, a: 1 };
  if (t.charAt(0) === '#') {
    let h = t.slice(1);
    if (h.length === 3 || h.length === 4) h = h.split('').map((x) => x + x).join('');
    if (h.length !== 6 && h.length !== 8) return null;
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16), a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1 };
  }
  const p = t.replace(/^rgba?\(|\)$/g, '').split(/[\s,/]+/).filter(Boolean);
  if (p.length < 3) return null;
  const n = (v: string, max: number) => (/%$/.test(v) ? parseFloat(v) / 100 * max : parseFloat(v));
  const out = { r: n(p[0], 255), g: n(p[1], 255), b: n(p[2], 255), a: p[3] !== undefined ? n(p[3], 1) : 1 };
  return [out.r, out.g, out.b, out.a].some((v) => isNaN(v)) ? null : out;
}
const hex2 = (v: number) => ('0' + Math.round(v).toString(16)).slice(-2);
const fmt = (c: Rgba) => (c.a >= 1 ? '#' + hex2(c.r) + hex2(c.g) + hex2(c.b) : 'rgba(' + Math.round(c.r) + ', ' + Math.round(c.g) + ', ' + Math.round(c.b) + ', ' + (Math.round(c.a * 1000) / 1000) + ')');

// What a colour does: a background, text, a line, a shadow, or anything (a variable).
export type Role = 'bg' | 'fg' | 'line' | 'shadow' | 'any';
const ACCENT = 0.09; // OKLCH chroma above which a colour is an accent (blue, green, red, ...), below it a neutral grey
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
// Dark lightness to light lightness: the dark backgrounds become near white (panels a little darker than the page),
// the bright text near black, lines a clear mid-light grey.
const turnOver = (l: number, role: Role) => {
  if (role === 'line') return clamp(0.86 - (l - 0.3) * 0.6, 0.62, 0.9);
  if (l <= 0.35) return 0.99 - (Math.max(l, 0.13) - 0.13) * 0.45;
  return clamp(0.88 - (l - 0.35) * (0.68 / 0.61), 0.18, 0.88);
};

function recolor(c: Rgba, t: ThemeSpec, role: Role, keepWhite: boolean): Rgba {
  const x = toLch(c);
  const accent = x.c >= ACCENT;
  if (role === 'shadow' && (t.light || t.contrast)) return Object.assign({}, c, { a: c.a * (t.light ? 0.35 : 1) });
  if (t.contrast) {
    if (accent) return fromLch({ l: Math.max(x.l, 0.76), c: x.c * 1.1, h: x.h, a: x.a });
    const r = role === 'any' ? (x.l < 0.5 ? 'bg' : 'fg') : role;
    if (r === 'bg') return fromLch({ l: x.l * 0.12, c: 0, h: x.h, a: x.a });
    if (r === 'line') return fromLch({ l: 0.78, c: 0, h: x.h, a: Math.max(x.a, 0.6) });
    return fromLch({ l: x.l > 0.55 ? 1 : 0.9, c: 0, h: x.h, a: x.a });
  }
  if (t.light) {
    if (accent) return fromLch({ l: Math.min(x.l, 0.6), c: x.c, h: x.h, a: x.a });
    if (keepWhite && x.l > 0.97) return c;
    return fromLch({ l: turnOver(x.l, role), c: Math.max(x.c * (t.chroma || 1), t.hue !== undefined ? 0.018 : 0), h: t.hue !== undefined ? t.hue : x.h, a: x.a });
  }
  if (accent || (t.hue === undefined && t.chroma === undefined)) return c;
  return fromLch({ l: x.l, c: x.c * (t.chroma !== undefined ? t.chroma : 1), h: t.hue !== undefined ? t.hue : x.h, a: x.a });
}
// Every colour in a CSS value, recoloured for a theme.
export function themeValue(value: string, t: ThemeSpec, role: Role, keepWhite = false): string {
  if (t.id === 'eagle') return value;
  return value.replace(COLOR_RE, (m) => { const c = parse(m); return c ? fmt(recolor(c, t, role, keepWhite)) : m; });
}
export const themeColor = (hex: string, id: string, role: Role) => themeValue(hex, THEMES.find((x) => x.id === id) || THEMES[0], role);
export function isAccentBackground(value: string): boolean {
  const m = value.match(COLOR_RE); if (!m) return false;
  return m.some((s) => { const c = parse(s); return !!c && c.a >= 0.6 && toLch(c).c >= ACCENT; });
}

// The role of a property's colours; null: the property carries no colour of the IDE (fonts, sizes, images, ...).
export function colorRole(prop: string): Role | null {
  const p = prop.toLowerCase();
  if (p.indexOf('--') === 0) return /bg|panel|raise|surface|input|back/.test(p) ? 'bg' : /text|dim|faint|fg|ink/.test(p) ? 'fg' : /line|border|rule/.test(p) ? 'line' : 'any';
  if (/^background|^fill$/.test(p)) return 'bg';
  if (/^(color|caret-color|stroke|text-decoration-color|-webkit-text-fill-color)$/.test(p)) return 'fg';
  if (/^(border|outline|column-rule)/.test(p) && !/radius|width|style|collapse|spacing|image/.test(p)) return 'line';
  if (/shadow/.test(p)) return 'shadow';
  if (/^(accent-color|scrollbar-color)$/.test(p)) return 'any';
  return null;
}

// ---------------------------------------------------------------- sizes
const scalePx = (value: string, f: (v: number) => number) => value.replace(/(-?\d*\.?\d+)px/g, (m, n) => { const v = parseFloat(n); const r = f(v); return r === v ? m : (Math.round(r * 2) / 2) + 'px'; });
// Spacing (padding, gaps) for a density; hairlines (1-2 px) stay.
export function densityValue(prop: string, value: string, factor: number): string | null {
  if (factor === 1 || !/^(padding|gap|row-gap|column-gap)/.test(prop)) return null;
  return scalePx(value, (v) => (Math.abs(v) <= 2 ? v : v * factor));
}
export function textSizeValue(prop: string, value: string, size: number): string | null {
  if (size === BASE_TEXT || !/^(font-size|font)$/.test(prop)) return null;
  return scalePx(value, (v) => v * size / BASE_TEXT);
}
// Corners: square (none), rounded (as designed), round (about twice as round). Circles and pills (50 %, 99 px) stay.
export function cornerValue(prop: string, value: string, style: string): string | null {
  if (style === 'rounded' || !/radius/.test(prop)) return null;
  return scalePx(value, (v) => (v <= 0 || v >= 40 ? v : style === 'square' ? 0 : Math.min(v * 2.2, 20)));
}
