'use strict';
// Document management (resources/documents.js): documents.view to find, read and download; documents.manage to upload,
// add versions, change details, move, trash, restore and delete; folders likewise. File content goes in and out as
// base64 in JSON (?format=base64) or as the file itself (GET .../content), so the IDE, the App Runtime and API callers
// use the same routes.
const express = require('express');
const auth = require('../security/auth');
const audit = require('../security/audit');
const docs = require('../resources/documents');
const { wrap } = require('../core/errors');

const r = express.Router();
const P = auth.requirePerm;
// Uploads are base64 in JSON: 25 MB of file is about 34 MB of text.
const big = express.json({ limit: '36mb' });

r.get('/documents', P('documents.view'), wrap(async (req, res) => {
  const q = req.query;
  res.json(await docs.list({ folderId: q.folder, q: q.q, tag: q.tag, table: q.table, key: q.key, trash: q.trash === '1' || q.trash === 'true', limit: q.limit, offset: q.offset }, req.user.username));
}));
r.get('/documents/:id(\\d+)', P('documents.view'), wrap(async (req, res) => { res.json(await docs.get(req.params.id, req.user.username)); }));

r.get('/documents/:id(\\d+)/content', P('documents.view'), wrap(async (req, res) => {
  const c = await docs.content(req.params.id, req.query.version, req.user.username);
  if (req.query.format === 'base64') return res.json({ name: c.name, mime: c.mime, version: c.version, size: c.data.length, data: c.data.toString('base64') });
  // Always as a download, never shown inside an Eagle page: an uploaded HTML or SVG file cannot run there.
  res.set('Content-Type', c.mime).set('X-Content-Type-Options', 'nosniff').set('Content-Security-Policy', "default-src 'none'; sandbox")
    .set('Content-Disposition', 'attachment; filename="' + c.name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, "'") + '"; filename*=UTF-8\'\'' + encodeURIComponent(c.name));
  res.send(c.data);
}));

r.post('/documents', P('documents.manage'), big, wrap(async (req, res) => {
  const d = await docs.create(req.body || {}, req.user.username);
  await audit.change(req, 'document.upload', { resourceType: 'document', resourceId: d.id, details: { name: d.name, size: d.size, record: d.record || undefined } });
  res.status(201).json(d);
}));
r.post('/documents/:id(\\d+)/versions', P('documents.manage'), big, wrap(async (req, res) => {
  const d = await docs.addVersion(req.params.id, req.body || {}, req.user.username);
  await audit.change(req, 'document.version', { resourceType: 'document', resourceId: d.id, details: { name: d.name, version: d.version, size: d.size } });
  res.status(201).json(d);
}));
r.put('/documents/:id(\\d+)', P('documents.manage'), wrap(async (req, res) => {
  const d = await docs.update(req.params.id, req.body || {}, req.user.username);
  require('../ai/knowledge').invalidate();
  await audit.change(req, 'document.update', { resourceType: 'document', resourceId: d.id, details: { name: d.name, folderId: d.folderId, aiApproved: d.aiApproved } });
  res.json(d);
}));
r.post('/documents/:id(\\d+)/:action(trash|restore)', P('documents.manage'), wrap(async (req, res) => {
  const d = await docs.trash(req.params.id, req.user.username, req.params.action === 'restore');
  require('../ai/knowledge').invalidate();
  await audit.change(req, 'document.' + req.params.action, { resourceType: 'document', resourceId: d.id, details: { name: d.name } });
  res.json(d);
}));
r.delete('/documents/:id(\\d+)', P('documents.manage'), wrap(async (req, res) => {
  const d = await docs.purge(req.params.id, req.user.username);
  require('../ai/knowledge').invalidate();
  await audit.change(req, 'document.delete', { resourceType: 'document', resourceId: d.id, details: { name: d.name } });
  res.json(d);
}));

r.get('/doc-folders', P('documents.view'), wrap(async (req, res) => { res.json({ items: await docs.folders(req.user.username) }); }));
// Folder permissions: the roles that may use the folder and its subfolders ([]: everyone with documents.view).
r.put('/doc-folders/:id(\\d+)/access', P('documents.manage'), wrap(async (req, res) => {
  if (!(await docs.folderAllowed(Number(req.params.id), req.user.username))) throw Object.assign(new Error('The folder is limited to other roles'), { status: 403, expose: true });
  const out = await docs.setFolderRoles(req.params.id, (req.body || {}).roles);
  await audit.change(req, 'document.folder.access', { resourceType: 'doc_folder', resourceId: String(out.id), details: { name: out.name, roles: out.roles } });
  res.json(out);
}));
// A picture, or the text of the document (also extracted from Office files and PDFs).
r.get('/documents/:id(\\d+)/preview', P('documents.view'), wrap(async (req, res) => { res.json(await docs.preview(req.params.id, req.user.username)); }));
// Reads the text of documents again (added before Office files and PDFs were indexed).
r.post('/documents/reindex', P('documents.manage'), wrap(async (req, res) => {
  const out = await docs.reindex();
  await audit.record(req, 'document.reindex', { resourceType: 'document', resourceId: 'all', details: out });
  res.json(out);
}));
r.post('/doc-folders', P('documents.manage'), wrap(async (req, res) => {
  const f = await docs.createFolder(req.body || {}, req.user.username);
  await audit.change(req, 'document.folder.create', { resourceType: 'doc_folder', resourceId: f.id, details: { name: f.name } });
  res.status(201).json(f);
}));
r.put('/doc-folders/:id(\\d+)', P('documents.manage'), wrap(async (req, res) => {
  const f = await docs.renameFolder(req.params.id, req.body || {});
  await audit.change(req, 'document.folder.rename', { resourceType: 'doc_folder', resourceId: f.id, details: { name: f.name } });
  res.json(f);
}));
r.delete('/doc-folders/:id(\\d+)', P('documents.manage'), wrap(async (req, res) => {
  const f = await docs.removeFolder(req.params.id);
  await audit.change(req, 'document.folder.delete', { resourceType: 'doc_folder', resourceId: f.id, details: { name: f.name } });
  res.json(f);
}));

module.exports = r;
