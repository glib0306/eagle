'use strict';
// Node build engine (shared/node/build/node-build.js), end to end and offline: real projects (Express, Vite + three.js,
// Next.js 13, TypeScript + Express, webpack + React) imported from their source only, their packages installed from the
// IDE's store (server/node-store), built with Electron 22 as Node.js 16, then each output started: the website folder
// checked, the desktop exe and the server exe run with EAGLE_NODE_SMOKE (they write what they showed or answered, then quit).
// Run it with Electron as Node.js (the engine's real runtime):
//   set ELECTRON_RUN_AS_NODE=1 && node_modules\electron\dist\electron.exe IDE\test\node-scenario.js [fixture names]
// KEEP=1 keeps the work folder.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const nodeBuild = require('../../shared/node/build/node-build');
const store = require('../../shared/node/build/node-store');
const zip = require('../../shared/node/build/zip');

const W = fs.mkdtempSync(path.join(os.tmpdir(), 'eagle-node-'));
const SERVER = path.join(__dirname, '..', 'server');
const j = (o) => JSON.stringify(o, null, 2);

const FIX = {
  express: {
    'package.json': j({ name: 'express-api', version: '1.2.0', scripts: { start: 'node server.js' }, dependencies: { express: '^4.18.2', cors: '^2.8.5' } }),
    'server.js': `const express = require('express'); const cors = require('cors'); const path = require('path');
const app = express(); app.use(cors()); app.use(express.static(path.join(__dirname, 'public')));
app.get('/api/ping', (req, res) => res.json({ pong: true, node: process.version }));
const server = app.listen(process.env.PORT || 3000, () => console.log('listening', server.address().port));`,
    'public/index.html': `<!doctype html><html><head><title>Express Fixture</title></head><body><h1>Hello from Express</h1><p id="p">…</p>
<script>fetch('/api/ping').then(r => r.json()).then(d => { document.getElementById('p').textContent = 'pong ' + d.pong + ' on ' + d.node; });</script></body></html>`,
    expect: { outputs: ['desktop', 'server'], text: /pong true on v16/, http: /Hello from Express/ }
  },
  vite: {
    'package.json': j({ name: 'vite-three', version: '0.3.0', private: true, type: 'module', scripts: { dev: 'vite', build: 'vite build' }, dependencies: { three: '^0.160.0' }, devDependencies: { vite: '^4.5.1' } }),
    'index.html': `<!doctype html><html><head><title>Vite Three Fixture</title></head><body><div id="info"></div><script type="module" src="/src/main.js"></script></body></html>`,
    'src/main.js': `import * as THREE from 'three';
const scene = new THREE.Scene(); const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshNormalMaterial()); scene.add(box);
let gl = 'no WebGL';
try { const r = new THREE.WebGLRenderer(); r.setSize(320, 240); document.body.appendChild(r.domElement); const cam = new THREE.PerspectiveCamera(60, 4 / 3, 0.1, 10); cam.position.z = 3; r.render(scene, cam); gl = 'WebGL'; }
catch (e) { const c = document.createElement('canvas'); document.body.appendChild(c); }
document.getElementById('info').textContent = 'three.js r' + THREE.REVISION + ' ' + gl;`,
    expect: { outputs: ['web', 'desktop'], text: /three\.js r160/, canvas: 1, webFile: 'index.html' }
  },
  next: {
    'package.json': j({ name: 'next-thirteen', version: '2.0.0', private: true, scripts: { dev: 'next dev', build: 'next build', start: 'next start' }, dependencies: { next: '13.5.6', react: '18.2.0', 'react-dom': '18.2.0' } }),
    'pages/index.js': `import Head from 'next/head'; import { useEffect, useState } from 'react';
export async function getServerSideProps() { return { props: { node: process.version } }; }
export default function Home({ node }) { const [n, setN] = useState(0); useEffect(() => setN(1), []);
  return <main><Head><title>Next Fixture</title></Head><h1>Hello from Next.js</h1><p>server {node} hydrated {n}</p></main>; }`,
    'pages/api/hello.js': `export default function handler(req, res) { res.status(200).json({ hello: 'next api' }); }`,
    expect: { outputs: ['desktop', 'server'], text: /server v16\.17\.1 hydrated 1/, http: /Hello from Next\.js/ }
  },
  tsexpress: {
    'package.json': j({ name: 'ts-express', version: '1.0.0', main: 'dist/server.js', scripts: { build: 'tsc -p .', start: 'node dist/server.js' }, dependencies: { express: '^4.18.2', dotenv: '^16.3.1' }, devDependencies: { typescript: '~5.3.3', '@types/express': '^4.17.21', '@types/node': '^20.10.5' } }),
    'tsconfig.json': j({ compilerOptions: { target: 'ES2019', module: 'commonjs', outDir: 'dist', rootDir: 'src', strict: true, esModuleInterop: true } }),
    'src/server.ts': `import express, { Request, Response } from 'express'; import 'dotenv/config';
const app = express(); const greet = (who: string): string => 'Hello ' + who + ' from TypeScript';
app.get('/', (req: Request, res: Response) => res.send('<!doctype html><title>TS Fixture</title><h1>' + greet('Eagle') + '</h1>'));
app.listen(Number(process.env.PORT || 4000));`,
    expect: { outputs: ['desktop', 'server'], text: /Hello Eagle from TypeScript/, http: /Hello Eagle from TypeScript/ }
  },
  webpack: {
    'package.json': j({ name: 'webpack-react', version: '1.0.0', private: true, scripts: { build: 'webpack --mode production' }, dependencies: { react: '18.2.0', 'react-dom': '18.2.0' },
      devDependencies: { webpack: '^5.89.0', 'webpack-cli': '^5.1.4', 'html-webpack-plugin': '^5.6.0', 'babel-loader': '^9.1.3', '@babel/core': '^7.23.6', '@babel/preset-react': '^7.23.3', 'css-loader': '^6.8.1', 'style-loader': '^3.3.3' } }),
    'webpack.config.js': `const path = require('path'); const Html = require('html-webpack-plugin');
module.exports = { entry: './src/index.jsx', output: { path: path.resolve(__dirname, 'dist'), filename: 'app.[contenthash].js', clean: true },
  module: { rules: [{ test: /\\.jsx?$/, exclude: /node_modules/, use: { loader: 'babel-loader', options: { presets: ['@babel/preset-react'] } } }, { test: /\\.css$/, use: ['style-loader', 'css-loader'] }] },
  resolve: { extensions: ['.js', '.jsx'] }, plugins: [new Html({ title: 'Webpack Fixture' })] };`,
    'src/index.jsx': `import React from 'react'; import { createRoot } from 'react-dom/client'; import './app.css';
createRoot(document.body.appendChild(document.createElement('div'))).render(<h1>Hello from webpack + React {React.version}</h1>);`,
    'src/app.css': 'h1 { color: #1565c0; }',
    expect: { outputs: ['web', 'desktop'], text: /Hello from webpack \+ React 18\.2\.0/, webFile: 'index.html' }
  }
};

function write(dir, files) { Object.keys(files).filter((f) => f !== 'expect').forEach((f) => { const p = path.join(dir, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, files[f]); }); }
function smoke(exe) {
  const out = path.join(W, 'smoke-' + Date.now() + '.json');
  return new Promise((resolve) => {
    const env = Object.assign({}, process.env, { EAGLE_NODE_SMOKE: out }); delete env.ELECTRON_RUN_AS_NODE;
    const c = spawn(exe, [], { env, cwd: path.dirname(exe), stdio: 'ignore' });
    const t = setTimeout(() => { try { c.kill(); } catch (e) { /* gone */ } }, 120000);
    c.on('exit', () => { clearTimeout(t); try { resolve(JSON.parse(fs.readFileSync(out, 'utf8'))); } catch (e) { resolve({ error: 'no smoke file' }); } });
  });
}

let failed = 0;
const ok = (cond, what, extra) => { console.log((cond ? '  ok   ' : '  FAIL ') + what + (cond || !extra ? '' : '\n         ' + String(extra).split('\n').join('\n         '))); if (!cond) failed++; };

(async () => {
  console.log('node', process.version, 'electron', process.versions.electron || '-', 'work', W);
  const svc = nodeBuild({ roots: [SERVER], workspace: path.join(W, 'ws'), home: path.join(W, 'home'),
    log: (id, l) => { if (process.env.VERBOSE) console.log('    | ' + l); }, progress: (id, t) => console.log('    ' + t) });
  const tc = svc.toolchain();
  ok(tc.ok && tc.builtIn > 300, 'toolchain ready, ' + tc.builtIn + ' packages carried', tc.reason);
  const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(FIX);
  for (const name of names) {
    const f = FIX[name]; console.log('\n== ' + name);
    const src = path.join(W, 'src', name); write(src, f);
    let from = src;
    if (name === 'vite') { // as GitHub's Download ZIP: everything in one top folder
      from = path.join(W, name + '-main.zip');
      const entries = []; (function walk(d, rel) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const r = rel + e.name; if (e.isDirectory()) walk(path.join(d, e.name), r + '/'); else entries.push({ name: name + '-main/' + r, data: fs.readFileSync(path.join(d, e.name)) }); } })(src, '');
      fs.writeFileSync(from, zip.write(entries).buf);
    }
    const p = await svc.importProject(from);
    ok(JSON.stringify(p.analysis.outputs.slice().sort()) === JSON.stringify(f.expect.outputs.slice().sort()), 'analysis: ' + p.analysis.kind + ', outputs ' + p.analysis.outputs.join('+') + ', uses ' + p.analysis.frameworks.join(', '), 'expected ' + f.expect.outputs);
    const blocks = p.report.filter((r) => r.level === 'block');
    ok(!blocks.length, 'every package is available offline', blocks.map((b) => b.text).join('\n'));
    let b;
    const t0 = Date.now();
    try { b = await svc.build(p.id, { outputs: p.analysis.outputs, port: name === 'express' ? 46191 : 0 }); } catch (e) { ok(false, 'build', e.message); continue; }
    ok(b.ok, 'built in ' + Math.round((Date.now() - t0) / 1000) + ' s: ' + b.install.packages + ' packages (' + b.install.mode + ')');
    for (const o of b.outputs) {
      if (o.output === 'web') {
        ok(fs.existsSync(path.join(o.path, f.expect.webFile)), 'website folder: ' + o.files + ' files');
        const html = fs.readFileSync(path.join(o.path, 'index.html'), 'utf8');
        ok(/<script[^>]+src=/.test(html) && !/src="\/src\//.test(html), 'website uses the built scripts');
        continue;
      }
      ok(fs.existsSync(o.exe), o.output + ' exe ' + path.basename(o.exe) + ' (' + Math.round(o.size / 1048576) + ' MB, icon ' + (o.branded ? 'set' : 'NOT set') + ')');
      ok(!fs.existsSync(path.join(path.dirname(o.exe), 'resources', 'app', 'project', 'node_modules', 'typescript')) || name !== 'tsexpress', o.output + ' exe carries no devDependencies');
      const r = await smoke(o.exe);
      if (o.output === 'desktop') {
        ok(!r.error && f.expect.text.test(r.text || ''), 'desktop window shows: ' + JSON.stringify((r.text || '').slice(0, 80)) + ' (title ' + JSON.stringify(r.title) + ')', JSON.stringify(r));
        if (f.expect.canvas) ok(r.canvas >= f.expect.canvas, 'three.js canvas on the page (' + r.canvas + ')');
      } else {
        const body = r.response && r.response.body || '';
        ok(r.response && r.response.status === 200 && f.expect.http.test(body), 'server exe answers ' + (r.response && r.response.status) + ' on port ' + r.port, JSON.stringify(r).slice(0, 600));
        if (name === 'express') ok(r.port === 46191, 'server exe uses the chosen port 46191 (server-settings.json)');
        ok(fs.existsSync(path.join(path.dirname(o.exe), 'logs', 'app.log')), 'server exe writes logs\\app.log');
      }
    }
  }

  console.log('\n== store and packs');
  const missing = path.join(W, 'src', 'missing'); write(missing, { 'package.json': j({ name: 'needs-more', scripts: { start: 'node index.js' }, dependencies: { 'left-pad-not-carried-xyz': '^1.0.0', express: '^4.18.2' } }), 'index.js': 'require("http").createServer().listen(0)' });
  const pm = await svc.importProject(missing);
  ok(pm.report.some((r) => r.level === 'block' && /left-pad-not-carried-xyz/.test(r.text)), 'a package the stores lack is reported before building');
  let threw = null; try { await svc.build(pm.id, { outputs: ['desktop'] }); } catch (e) { threw = e.message; }
  ok(threw && /not available offline/.test(threw), 'its build stops with a clear message');
  // A pack (as "Prepare offline" writes it) adds packages to the IDE: here a small one made from the IDE's store.
  const pack = path.join(W, 'pack'); const w = store.storeWriter(pack);
  const st = store.openStores([path.join(SERVER, 'node-store')]); const v = st.versions('ms')[0];
  w.add('ms', v, fs.readFileSync(st.file('ms', v))); w.flush();
  const r = svc.importPack(pack); ok(r.added === 1 && r.total === 1, 'offline pack imported (' + r.added + ' added)');
  ok(svc.toolchain().imported === 1, 'imported packs counted');
  // ONLINE=1: "Prepare offline" for real (npm makes package-lock.json, the packages are downloaded into .eagle-offline/),
  // then the project with its pack builds exactly as locked, with a package the IDE does not carry (nanoid).
  if (process.env.ONLINE) {
    const lp = path.join(W, 'src', 'locked'); write(lp, { 'package.json': j({ name: 'locked-app', version: '1.0.0', scripts: { start: 'node index.js' }, dependencies: { express: '4.18.2', nanoid: '3.3.7' } }),
      'index.js': "const app = require('express')(); const { nanoid } = require('nanoid'); app.get('/', (q, r) => r.send('<title>Locked</title><h1>id ' + nanoid(8).length + '</h1>')); app.listen(process.env.PORT || 5000);" });
    await new Promise((resolve) => { const env = Object.assign({}, process.env); delete env.ELECTRON_RUN_AS_NODE; spawn(process.env.ComSpec, ['/d', '/c', 'npm install --package-lock-only --no-audit --no-fund'], { cwd: lp, env, stdio: 'ignore' }).on('exit', resolve); });
    const pr = await svc.prepareOffline(lp);
    ok(pr.failed.length === 0 && pr.packages > 50, 'Prepare offline: ' + pr.packages + ' packages in .eagle-offline', pr.failed.join('\n'));
    const lpp = await svc.importProject(lp);
    ok(lpp.report.some((r) => /exactly as package-lock\.json says/.test(r.text)), 'the project\'s pack covers package-lock.json exactly');
    const lb = await svc.build(lpp.id, { outputs: ['server'] });
    ok(lb.install.mode === 'lock', 'installed as locked (' + lb.install.packages + ' packages)');
    const sr = await smoke(lb.outputs[0].exe);
    ok(sr.response && /id 8/.test(sr.response.body), 'server exe with a package from the pack answers', JSON.stringify(sr));
  }
  // Zip slip in a project zip is refused (the file never lands outside the IDE's copy).
  const evil = path.join(W, 'evil.zip'); fs.writeFileSync(evil, zip.write([{ name: 'p/package.json', data: Buffer.from('{"name":"evil","scripts":{"start":"node a.js"}}') }, { name: 'p/a.js', data: Buffer.from('require("http").createServer().listen(0)') }, { name: '../../escaped.txt', data: Buffer.from('x') }]).buf);
  await svc.importProject(evil); ok(!fs.existsSync(path.join(W, 'escaped.txt')) && !fs.existsSync(path.join(W, 'ws', 'escaped.txt')), 'zip slip refused');
  if (!process.env.KEEP) { svc.list().forEach((x) => svc.remove(x.id)); ok(svc.list().length === 0, 'projects removed'); }

  if (!process.env.KEEP) store.rmrf(W); else console.log('kept', W);
  console.log(failed ? '\n' + failed + ' FAILED' : '\nALL PASSED');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
