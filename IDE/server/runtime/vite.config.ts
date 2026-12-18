import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';

// files.json: every built file with its size and SHA-256. the IDE fetches the runtime from Eagle Engine by this list
// when it builds an application's exe or web edition, and checks each file against it.
function fileList() {
  return {
    name: 'eagle-file-list',
    closeBundle() {
      const dist = path.resolve(__dirname, 'dist');
      const out: { path: string; size: number; sha256: string }[] = [];
      const walk = (dir: string, rel: string) => fs.readdirSync(dir).sort().forEach((n) => {
        const f = path.join(dir, n); const r = rel ? rel + '/' + n : n;
        if (fs.statSync(f).isDirectory()) walk(f, r);
        else if (r !== 'files.json') { const b = fs.readFileSync(f); out.push({ path: r, size: b.length, sha256: crypto.createHash('sha256').update(b).digest('hex') }); }
      });
      walk(dist, '');
      fs.writeFileSync(path.join(dist, 'files.json'), JSON.stringify({ runtime: '2.0.0', built: new Date().toISOString(), files: out }, null, 1));
    }
  };
}

// ISO 22400-2 KPI definitions of Eagle Engine (CommonJS without require), served as an ES module to the shared
// interface controls (the ISO 22400 KPI control), so an application computes KPIs alike, also offline.
const KPI = path.resolve(__dirname, '../src/iso/kpi22400.js');
const EXPRESSION = path.resolve(__dirname, '../src/ecu/expression.js');
function serverKpi() {
  return {
    name: 'eagle-server-kpi',
    transform(code: string, id: string) {
      // Eagle Engine's KPI definitions and expression language (CommonJS without require at load): ES modules here.
      if ([KPI, EXPRESSION].map((f) => f.toLowerCase()).indexOf(path.resolve(id.split('?')[0]).toLowerCase()) < 0) return null;
      const out = code.replace(/^'use strict';/m, '').replace(/module\.exports\s*=\s*\{([^}]*)\};?/, 'export {$1};');
      if (out.indexOf('export {') < 0) throw new Error(id + ': module.exports not found');
      return { code: out, map: null };
    }
  };
}

// Eagle App Runtime: one web build that is served by Eagle Engine (/run/), packed into an application's Windows exe
// (Electron). Every asset path is relative so the same files work in both.
export default defineConfig({
  root: __dirname,
  base: './',
  plugins: [serverKpi(), react(), fileList()],
  resolve: { alias: { '@shared': path.resolve(__dirname, '../../../shared/web'), '@kpi': KPI, '@expression': EXPRESSION } },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // manifest.json lists the built files; the service worker (public/sw.js) keeps them for offline use.
    manifest: true,
    // Chrome 64 (2018) is the oldest engine: dynamic import and import.meta. Windows 7 Electron 22 is far past it.
    target: ['es2018', 'chrome64'],
    sourcemap: false,
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 2000
  },
  server: {
    fs: { allow: ['..', '../../../shared'] },
    port: 5174,
    proxy: { '/api': 'http://127.0.0.1:46100' }
  }
});
