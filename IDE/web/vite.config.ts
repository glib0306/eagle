import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { THEMES, DENSITIES, TEXT_SIZES, BASE_TEXT, CORNERS, themeValue, colorRole, isAccentBackground, densityValue, textSizeValue, cornerValue } from './src/lib/theme-transform';

const SHARED = path.resolve(__dirname, '../../shared/web');
const BASE_CSS = path.join(SHARED, 'base.css');
// The style sheet of the server pages (src/server: executions, services, logs, security) is confined to their pane
// (.srv) the same way as base.css to .adm (below).
const CONSOLE_CSS = path.resolve(__dirname, 'src/server/styles.css');
// Eagle Engine's expression grammar (events, workflow conditions): the workflow designer's simulation and the data
// model checks use the server's own file, a CommonJS module, served to the window as an ES module (see serverExpression).
const EXPRESSION = path.resolve(__dirname, '../server/src/ecu/expression.js');
// ISO 22400-2 KPI definitions (shared/web/interface.tsx: the ISO 22400 KPI control).
const KPI = path.resolve(__dirname, '../server/src/iso/kpi22400.js');
// ISO 8601 / 4217 / 3166 / 80000 formats and pick-lists (lib/iso.ts).
const FORMATS = path.resolve(__dirname, '../server/src/iso/formats.js');
const SCOPES: Record<string, string> = { [BASE_CSS.toLowerCase()]: '.adm', [CONSOLE_CSS.toLowerCase()]: '.srv' };

// The administration pages come with the console style sheet of the Eagle IIMS applications (shared/web/base.css),
// whose global classes (.app, .login, .content, .status-bar, ...) would restyle the IDE shell. Here every rule of that
// sheet is confined to the administration pane (.adm): :root and body become .adm, the page-level html/body/#root
// sizing is dropped and every other selector is prefixed.
function splitSelectors(sel: string): string[] {
  const out: string[] = []; let depth = 0; let cur = '';
  for (const ch of sel) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
function scopeAdmin() {
  return {
    postcssPlugin: 'eagle-scope-admin',
    Once(root: any) {
      const file = root.source && root.source.input && root.source.input.file ? path.resolve(String(root.source.input.file)) : '';
      const scope = SCOPES[file.toLowerCase()];
      if (!scope) return;
      root.walkRules((rule: any) => {
        if (rule.parent && rule.parent.type === 'atrule' && /keyframes$/i.test(rule.parent.name)) return;
        const sels = splitSelectors(rule.selector).filter((s) => !/^(html|#root)$/.test(s));
        const scoped = sels.filter((s) => s !== 'html' && s !== '#root').map((s) => {
          if (s === ':root' || s === 'body') return scope;
          if (/^(html|body)\s+/.test(s)) return s.replace(/^(html|body)\s+/, scope + ' ');
          if (s === '*') return scope + ' *';
          return scope + ' ' + s;
        });
        // html, body, #root { height: 100%; overflow: hidden } sizes the whole page: not wanted inside a pane.
        if (/^html\s*,\s*body/.test(rule.selector)) { rule.remove(); return; }
        if (!scoped.length) { rule.remove(); return; }
        rule.selector = Array.from(new Set(scoped)).join(', ');
      });
    }
  };
}
(scopeAdmin as any).postcss = true;

// The IDE's themes and layout sizes (src/lib/theme-transform.ts): after each rule, its copies for the other colour
// themes, densities, text sizes and corner styles, with only the values that change. A copy has the selectors of its
// rule under :where(html[data-...]) (no added weight), so the cascade of the style sheets stays as written.
// Not themed: the page designs of Business Interface (shared/web/interface.css and .ui-canvas rules: user content) and
// third-party sheets.
const NOT_THEMED = [path.join(SHARED, 'interface.css').toLowerCase()];
function themeVariants() {
  const variants: { attr: string; value: string; change(prop: string, value: string, rule: any): string | null }[] = [];
  THEMES.filter((t) => t.id !== 'eagle').forEach((t) => variants.push({ attr: 'data-theme', value: t.id, change: (prop, value, rule) => {
    const role = colorRole(prop); if (!role) return null;
    const keepWhite = role === 'fg' && rule.nodes.some((d: any) => d.type === 'decl' && /^background/.test(d.prop) && isAccentBackground(d.value));
    const v = themeValue(value, t, role, keepWhite); return v === value ? null : v;
  } }));
  DENSITIES.filter((d) => d.factor !== 1).forEach((d) => variants.push({ attr: 'data-density', value: d.id, change: (prop, value) => densityValue(prop, value, d.factor) }));
  TEXT_SIZES.filter((n) => n !== BASE_TEXT).forEach((n) => variants.push({ attr: 'data-size', value: String(n), change: (prop, value) => textSizeValue(prop, value, n) }));
  CORNERS.filter((c) => c.id !== 'rounded').forEach((c) => variants.push({ attr: 'data-corners', value: c.id, change: (prop, value) => cornerValue(prop, value, c.id) }));
  const under = (sel: string, attr: string, value: string) => {
    const w = ':where([' + attr + '="' + value + '"])';
    if (/^:root\b/.test(sel)) return ':root' + w + sel.slice(5);
    if (/^html\b/.test(sel)) return 'html' + w + sel.slice(4);
    return ':where(html[' + attr + '="' + value + '"]) ' + sel;
  };
  return {
    postcssPlugin: 'eagle-theme-variants',
    OnceExit(root: any) {
      const file = root.source && root.source.input && root.source.input.file ? path.resolve(String(root.source.input.file)).toLowerCase() : '';
      if (!file || NOT_THEMED.indexOf(file) >= 0 || /node_modules/.test(file)) return;
      const rules: any[] = [];
      root.walkRules((rule: any) => { if (!(rule.parent && rule.parent.type === 'atrule' && /keyframes$/i.test(rule.parent.name))) rules.push(rule); });
      rules.forEach((rule) => {
        const sels = splitSelectors(rule.selector).filter((s) => !/\.ui-canvas|\.ui-ctl|\.ctl-/.test(s));
        if (!sels.length) return;
        let after = rule;
        variants.forEach((v) => {
          const decls: any[] = [];
          rule.each((d: any) => { if (d.type !== 'decl') return; const nv = v.change(d.prop.toLowerCase(), d.value, rule); if (nv !== null && nv !== d.value) decls.push(d.clone({ value: nv })); });
          if (!decls.length) return;
          const copy = rule.clone({ selector: sels.map((s) => under(s, v.attr, v.value)).join(', ') });
          copy.removeAll(); decls.forEach((d) => copy.append(d));
          after.after(copy); after = copy;
        });
      });
    }
  };
}
(themeVariants as any).postcss = true;

// Eagle Engine modules the window uses as they are (CommonJS, no require): served as ES modules.
function serverExpression() {
  const files = [EXPRESSION, KPI, FORMATS].map((f) => f.toLowerCase());
  return {
    name: 'eagle-server-cjs',
    transform(code: string, id: string) {
      if (files.indexOf(path.resolve(id.split('?')[0]).toLowerCase()) < 0) return null;
      const out = code.replace(/^'use strict';/m, '').replace(/module\.exports\s*=\s*\{([^}]*)\};?/, 'export {$1};');
      if (out.indexOf('export {') < 0) throw new Error(id + ': module.exports not found');
      return { code: out, map: null };
    }
  };
}

// The IDE's page is loaded from disk by Electron (file://), so every asset path is relative.
export default defineConfig({
  root: __dirname,
  base: './',
  plugins: [serverExpression(), react()],
  css: { postcss: { plugins: [scopeAdmin() as any, themeVariants() as any] } },
  // Components, icons and styles shared by the Eagle IIMS applications (eagle_IIMS/shared/web).
  // @app: the session and file bridge the shared administration components use (the IDE's administration session).
  resolve: { alias: { '@shared': SHARED, '@app': path.resolve(__dirname, 'src/admin'), '@expression': EXPRESSION, '@kpi': KPI, '@isoformats': FORMATS } },
  server: { fs: { allow: ['..', '../../shared'] } },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome108',
    sourcemap: false,
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 4000
  }
});
