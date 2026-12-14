'use strict';
// Child process of a program built by the Eagle IIMS IDE from a Node project (main.js starts it with Electron as
// Node.js 16, cwd = the project). It starts the project and tells main.js the port the project listens on.
const net = require('net');
const http = require('http');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

const conf = JSON.parse(process.env.EAGLE_NODE_CONF || '{}');
const dir = process.cwd();
const report = (m) => { if (process.send) process.send(m); };

// The first server that listens is the project's: its port is reported.
let reported = false;
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function patched() {
  this.once('listening', () => {
    const a = this.address();
    if (!reported && a && typeof a === 'object' && a.port) { reported = true; report({ listening: a.port }); }
  });
  return listen.apply(this, arguments);
};
process.on('uncaughtException', (e) => { console.error(e); if (!reported) report({ error: String(e && e.stack || e) }); });
process.on('unhandledRejection', (e) => { console.error(e); if (!reported) report({ error: String(e && e.stack || e) }); });
const port = () => (process.env.PORT === undefined ? (conf.port || 3000) : Number(process.env.PORT));

async function main() {
  if (conf.kind === 'next') {
    // Next.js production server (the project was built with "next build").
    const next = require(path.join(dir, 'node_modules', 'next'));
    const app = next({ dev: false, dir, hostname: conf.bind, port: port() });
    await app.prepare();
    const handle = app.getRequestHandler();
    http.createServer((req, res) => handle(req, res)).listen(port(), conf.bind);
  } else if (conf.kind === 'static') {
    staticServer(path.join(dir, conf.www || 'www')).listen(port(), conf.bind);
  } else {
    // The project's own server: its start file, CommonJS or ES module.
    const entry = path.resolve(dir, conf.entry || 'index.js');
    process.argv = [process.argv[0], entry].concat(conf.args || []);
    await import(pathToFileURL(entry).href);
  }
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
  '.hdr': 'application/octet-stream', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json' };
// A built website: files of www/, folders by their index.html, other paths the single-page application's index.html.
function staticServer(www) {
  return http.createServer((req, res) => {
    let rel = decodeURIComponent(String(req.url || '/').split('?')[0]);
    let f = path.join(www, path.normalize(rel).replace(/^([\\/]*\.\.)+/, ''));
    if (f.indexOf(www) !== 0) { res.writeHead(403); res.end(); return; }
    if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
    if (!fs.existsSync(f) && fs.existsSync(f + '.html')) f += '.html';
    if (!fs.existsSync(f)) {
      if (path.extname(rel)) { res.writeHead(404); res.end('Not found'); return; }
      f = path.join(www, 'index.html');
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(f).toLowerCase()] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
}

main().catch((e) => { console.error(e); report({ error: String(e && e.stack || e) }); process.exit(1); });
