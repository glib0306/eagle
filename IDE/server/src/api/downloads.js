'use strict';
// Application downloads on the local network: the Eagle IIMS IDE publishes the released Windows edition (zip) of an
// application here, and anyone the network filter lets in installs it from http://<server>:<console port>/get/
// (the page and files need no sign-in: they hold no data, only the application and its server address).
// One file per application and edition; publishing again replaces it. Files live in <data>/downloads.
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../core/config');
const paths = require('../core/paths');
const auth = require('../security/auth');
const audit = require('../security/audit');
const { wrap, badRequest, notFound, HttpError } = require('../core/errors');

const CODE_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/;
// Windows only: Android editions are no longer built. Entries of earlier Android uploads stay in downloads.json and on
// disk (never deleted here) but are not offered; an administrator can still remove them.
const EDITIONS = { windows: { ext: '-windows.zip', type: 'application/zip', label: 'Windows' } };
const MAX_BYTES = 1024 * 1024 * 1024;

function dir() { return paths.ensureDir(path.join(paths.resolve(config.get().paths.data), 'downloads')); }
const indexFile = () => path.join(dir(), 'downloads.json');
function listAll() {
  try { const v = JSON.parse(fs.readFileSync(indexFile(), 'utf8')); return Array.isArray(v) ? v.filter((d) => d && fs.existsSync(path.join(dir(), d.file))) : []; } catch (e) { return []; }
}
const list = () => listAll().filter((d) => EDITIONS[d.edition]);
function save(items) { const tmp = indexFile() + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(items, null, 1)); fs.renameSync(tmp, indexFile()); }
const fileName = (code, version, edition) => code + '-' + version + EDITIONS[edition].ext;

// ---------------------------------------------------------------- management (signed in)
const r = express.Router();
const P = auth.requirePerm;

r.get('/app-downloads', P('packages.view'), (req, res) => res.json({ items: listAll().map((d) => (EDITIONS[d.edition] ? d : Object.assign({}, d, { unsupported: true }))), path: '/get/' }));

// The file is the request body (application/octet-stream), streamed to disk and checked before it replaces the old one.
r.put('/app-downloads/:code/:edition', P('packages.deploy'), wrap(async (req, res) => {
  const code = String(req.params.code); const edition = String(req.params.edition);
  if (!CODE_RE.test(code)) throw badRequest('Invalid application code');
  if (!EDITIONS[edition]) throw badRequest('Only the Windows edition is published (Android is not supported)');
  const version = String(req.query.version || '');
  if (!/^\d+(\.\d+){0,3}$/.test(version)) throw badRequest('The version must look like 1.0.0');
  const title = String(req.query.title || code).replace(/[\x00-\x1f<>]/g, '').slice(0, 80) || code;
  if (Number(req.headers['content-length'] || 0) > MAX_BYTES) throw new HttpError(413, 'The file is larger than 1 GB');
  const tmp = path.join(dir(), '.upload-' + process.pid + '-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex'));
  const hash = crypto.createHash('sha256');
  let bytes = 0; let head = Buffer.alloc(0);
  try {
    await new Promise((resolve, reject) => {
      const out = fs.createWriteStream(tmp);
      req.on('data', (c) => {
        bytes += c.length; hash.update(c);
        if (head.length < 4) head = Buffer.concat([head, c.slice(0, 4)]);
        if (bytes > MAX_BYTES) { req.destroy(); reject(new HttpError(413, 'The file is larger than 1 GB')); }
      });
      req.on('error', reject); out.on('error', reject); out.on('finish', resolve);
      req.pipe(out);
    });
    if (!bytes) throw badRequest('No file was sent');
    if (head.readUInt32LE(0) !== 0x04034b50) throw badRequest('This is not a zip file');
    const file = fileName(code, version, edition);
    const items = listAll();
    const old = items.find((d) => d.code === code && d.edition === edition);
    fs.renameSync(tmp, path.join(dir(), file));
    if (old && old.file !== file) { try { fs.unlinkSync(path.join(dir(), old.file)); } catch (e) { /* already gone */ } }
    const entry = { code, title, edition, version, file, bytes, sha256: hash.digest('hex'), publishedAt: new Date().toISOString(), publishedBy: req.user.username };
    save(items.filter((d) => !(d.code === code && d.edition === edition)).concat([entry]).sort((a, b) => (a.title + a.edition).localeCompare(b.title + b.edition)));
    await audit.change(req, 'app.download.publish', { resourceType: 'app', resourceId: code, details: { edition, version, bytes, sha256: entry.sha256 } });
    res.status(201).json(entry);
  } finally { if (fs.existsSync(tmp)) { try { fs.unlinkSync(tmp); } catch (e) { /* left for the next start */ } } }
}));

r.delete('/app-downloads/:code/:edition', P('packages.deploy'), wrap(async (req, res) => {
  const items = listAll();
  const d = items.find((x) => x.code === req.params.code && x.edition === req.params.edition);
  if (!d) throw notFound('Download');
  try { fs.unlinkSync(path.join(dir(), d.file)); } catch (e) { /* already gone */ }
  save(items.filter((x) => x !== d));
  await audit.change(req, 'app.download.remove', { resourceType: 'app', resourceId: d.code, details: { edition: d.edition, version: d.version } });
  res.json({ removed: true });
}));

// ---------------------------------------------------------------- the download page (no sign-in)
const esc = (s) => String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const size = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
function page() {
  const items = list();
  const g = config.get().general;
  const rows = items.map((d) => '<tr><td><b>' + esc(d.title) + '</b><br><small>' + esc(d.code) + '</small></td><td>' + EDITIONS[d.edition].label + '</td><td>' + esc(d.version) + '</td><td>' + size(d.bytes) + '</td><td>' + esc(String(d.publishedAt).slice(0, 10)) +
    '</td><td><a class="btn" href="' + encodeURIComponent(d.file) + '" download>Download</a><br><small title="SHA-256">' + esc(d.sha256.slice(0, 16)) + '…</small></td></tr>').join('');
  return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Applications · ' + esc(g.serverName) + '</title>' +
    '<style>body{font:15px Segoe UI,Roboto,Arial,sans-serif;margin:0;background:#f3f5f9;color:#1c2633}main{max-width:900px;margin:0 auto;padding:24px 16px}h1{font-size:22px;margin:0 0 4px}p{color:#5a6678}' +
    'table{width:100%;border-collapse:collapse;background:#fff;border-radius:8px;overflow:hidden;box-shadow:0 1px 3px rgba(0,0,0,.08)}th,td{padding:10px 12px;text-align:left;border-bottom:1px solid #e6eaf0;vertical-align:top}th{background:#eef2f7;font-size:13px}' +
    'small{color:#7a8596}.btn{display:inline-block;background:#1f6fb2;color:#fff;padding:7px 14px;border-radius:6px;text-decoration:none}</style></head><body><main>' +
    '<h1>Applications of ' + esc(g.serverName) + '</h1><p>Install an application on this network. Windows: unzip the folder and start the program in it. Sign in with your own account.</p>' +
    (items.length ? '<table><thead><tr><th>Application</th><th>For</th><th>Version</th><th>Size</th><th>Published</th><th></th></tr></thead><tbody>' + rows + '</tbody></table>' : '<p><b>No application has been published yet.</b></p>') +
    '</main></body></html>';
}
const pub = express.Router();
pub.get('/', (req, res) => {
  if (!/\/$/.test(req.originalUrl.split('?')[0])) return res.redirect(302, req.baseUrl + '/');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
  res.type('html').send(page());
});
pub.get('/:file', (req, res, next) => {
  const d = list().find((x) => x.file === req.params.file);
  if (!d) return next(notFound('Download'));
  res.setHeader('Content-Type', EDITIONS[d.edition].type);
  res.setHeader('Content-Disposition', 'attachment; filename="' + d.file.replace(/"/g, '') + '"');
  res.setHeader('Cache-Control', 'no-cache');
  fs.createReadStream(path.join(dir(), d.file)).on('error', next).pipe(res);
});

module.exports = { router: r, publicRouter: pub, list, EDITIONS };
