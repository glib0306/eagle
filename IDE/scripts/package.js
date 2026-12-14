'use strict';
// Builds dist/EagleIDE-win32-x64/EagleIDE.exe (settings for eagle_IIMS/shared/node/package-app.js).
// One product: the IDE carries its Eagle Engine as resources/server (staged from IDE/server by scripts/stage-server.js:
// real files on disk for MySQL and Node.js), which it starts, stops and restarts (lib/local-server.js), and from which
// it builds branded servers (Build › Server, with shells/server).
//
// The Eagle Engine installed with the IDE keeps its live state in resources/server (config, data with BizDB, logs,
// provision). Packaging replaces the whole dist/EagleIDE-win32-x64 folder, so that state is moved aside first and put
// back afterwards, and never while that server runs.
const fs = require('fs');
const path = require('path');
const packageApp = require('../../shared/node/package-app');
const { control } = require('../lib/local-server');
const settings = require('./app-settings');

const ROOT = path.join(__dirname, '..');
const SERVER = path.join(ROOT, 'dist', 'EagleIDE-win32-x64', 'resources', 'server');
const ASIDE = path.join(ROOT, 'dist', '.server-live-state');
const LIVE = ['config', 'data', 'logs', 'provision'];

function count(dir) { let n = 0; (function walk(d) { fs.readdirSync(d).forEach((x) => { const p = path.join(d, x); if (fs.lstatSync(p).isDirectory()) walk(p); else n++; }); })(dir); return n; }

async function main() {
  if (fs.existsSync(ASIDE)) throw new Error('A previous packaging left the server\'s live state in ' + ASIDE + ': put it back into ' + SERVER + ' first');
  const live = fs.existsSync(SERVER) ? LIVE.filter((n) => fs.existsSync(path.join(SERVER, n))) : [];
  const counts = {};
  if (live.length) {
    if (await control(SERVER, 'status', 2000)) throw new Error('Eagle Engine of the packaged IDE is running (' + SERVER + '): stop it first (EagleIDE.exe --stop)');
    fs.mkdirSync(ASIDE, { recursive: true });
    live.forEach((n) => { counts[n] = count(path.join(SERVER, n)); fs.renameSync(path.join(SERVER, n), path.join(ASIDE, n)); });
    console.log('Live state of the installed Eagle Engine set aside: ' + live.map((n) => n + ' (' + counts[n] + ' files)').join(', '));
  }
  // Put it back whatever happens (also when packaging fails and exits).
  let restored = !live.length;
  const restore = () => {
    if (restored) return;
    fs.mkdirSync(SERVER, { recursive: true });
    live.forEach((n) => { const to = path.join(SERVER, n); if (fs.existsSync(to)) fs.rmdirSync(to, { recursive: true }); fs.renameSync(path.join(ASIDE, n), to); });
    fs.rmdirSync(ASIDE);
    restored = true;
  };
  process.on('exit', restore);

  await packageApp(settings(ROOT));
  restore();
  if (live.length) {
    const bad = live.filter((n) => count(path.join(SERVER, n)) !== counts[n]);
    if (bad.length) throw new Error('Live state restored with different file counts: ' + bad.join(', '));
    console.log('Live state of the installed Eagle Engine put back: ' + live.map((n) => n + ' (' + counts[n] + ' files)').join(', '));
  }
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
