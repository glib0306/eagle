'use strict';
// Prediction models: the registry (create, train, versions, evaluate, deploy, predict), the local Python runtime that
// runs them, and model plugins (a folder with plugin.json, its entry module and its bundled libraries).
const fs = require('fs');
const path = require('path');
const express = require('express');
const registry = require('../models/registry');
const python = require('../models/python');
const auth = require('../security/auth');
const audit = require('../security/audit');
const { wrap, badRequest, notFound } = require('../core/errors');

const r = express.Router();
const P = auth.requirePerm;
const CODE_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const PLUGIN_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const FILE_RE = /^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*$/;
const MAX_PLUGIN_BYTES = 20 * 1024 * 1024;

function code(v) { if (!CODE_RE.test(String(v || ''))) throw badRequest('Invalid model code'); return String(v); }
function version(v) { const n = Number(v); if (!Number.isInteger(n) || n < 1) throw badRequest('Invalid version'); return n; }

r.get('/models', P('models.view'), wrap(async (req, res) => res.json({ items: await registry.list() })));
r.get('/models/runtime', P('models.view'), wrap(async (req, res) => res.json(await python.status())));

r.post('/models', P('models.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const m = await registry.create({ code: b.code, name: b.name, description: b.description, algorithm: b.algorithm, spec: b.spec }, req.user);
  await audit.change(req, 'model.create', { resourceType: 'model', resourceId: m.code, details: { algorithm: m.algorithm, table: m.spec.table } });
  res.status(201).json(m);
}));

r.get('/models/:code', P('models.view'), wrap(async (req, res) => {
  const c = code(req.params.code);
  res.json(Object.assign(await registry.get(c), { versions: await registry.versions(c) }));
}));

r.put('/models/:code', P('models.manage'), wrap(async (req, res) => {
  const c = code(req.params.code);
  const b = req.body || {};
  const m = await registry.update(c, { name: b.name, description: b.description, algorithm: b.algorithm, spec: b.spec });
  await audit.change(req, 'model.update', { resourceType: 'model', resourceId: c, details: { algorithm: m.algorithm, table: m.spec.table } });
  res.json(m);
}));

r.delete('/models/:code', P('models.manage'), wrap(async (req, res) => {
  const c = code(req.params.code);
  await registry.remove(c);
  await audit.change(req, 'model.delete', { resourceType: 'model', resourceId: c });
  res.json({ ok: true });
}));

// Training reads the model's table, so it also needs database.view. wait=false answers as soon as training started.
r.post('/models/:code/train', P('models.manage'), P('database.view'), wrap(async (req, res) => {
  const c = code(req.params.code);
  const wait = !(req.query.wait === '0' || req.query.wait === 'false' || (req.body || {}).wait === false);
  const v = await registry.train(c, req.user, { wait });
  await audit.change(req, 'model.train', { resourceType: 'model', resourceId: c, outcome: v.status === 'failed' ? 'failure' : 'success',
    details: { version: v.version, status: v.status, error: v.error || undefined } });
  res.status(wait ? 200 : 202).json(v);
}));

r.get('/models/:code/versions', P('models.view'), wrap(async (req, res) => res.json({ items: await registry.versions(code(req.params.code)) })));

r.post('/models/:code/versions/:version/deploy', P('models.manage'), wrap(async (req, res) => {
  const c = code(req.params.code); const v = version(req.params.version);
  const m = await registry.deploy(c, v, req.user);
  await audit.change(req, 'model.deploy', { resourceType: 'model', resourceId: c, details: { version: v } });
  res.json(m);
}));

r.post('/models/:code/versions/:version/evaluate', P('models.view'), P('database.view'), wrap(async (req, res) => {
  const filters = (req.body || {}).filters;
  if (filters !== undefined && !Array.isArray(filters)) throw badRequest('filters must be a list');
  res.json(await registry.evaluate(code(req.params.code), version(req.params.version), filters));
}));

r.post('/models/:code/predict', P('models.run'), wrap(async (req, res) => {
  const b = req.body || {};
  const single = b.row && typeof b.row === 'object' && !Array.isArray(b.row) && !b.rows;
  const out = await registry.predict(code(req.params.code), single ? [b.row] : b.rows, { version: b.version ? version(b.version) : undefined });
  res.json(single ? { model: out.model, version: out.version, prediction: out.predictions[0] } : out);
}));

// ---- model plugins: installing one runs its code on the server, so it needs settings.manage as well ----
r.get('/models-plugins', P('models.view'), wrap(async (req, res) => {
  const st = await python.status();
  res.json({ dir: st.pluginDir, items: st.plugins || [], python: st.found ? st.version : null, error: st.error });
}));

// Body: { name, files: [{ path: 'plugin.json' | 'model.py' | 'lib/pkg/__init__.py', data: base64 }] }
r.post('/models-plugins', P('models.manage'), P('settings.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  if (!PLUGIN_NAME_RE.test(String(b.name || ''))) throw badRequest('Plugin name: a letter, then letters, digits, _ or -');
  if (!Array.isArray(b.files) || !b.files.length || b.files.length > 2000) throw badRequest('Give the plugin files (1-2000)');
  let total = 0;
  const files = b.files.map((f) => {
    const p = String((f && f.path) || '').replace(/\\/g, '/');
    if (!FILE_RE.test(p) || p.split('/').some((s) => s === '.' || s === '..')) throw badRequest('Invalid file path ' + p);
    const data = Buffer.from(String(f.data || ''), 'base64');
    total += data.length;
    return { path: p, data };
  });
  if (total > MAX_PLUGIN_BYTES) throw badRequest('A plugin may hold at most 20 MB');
  const manifest = files.find((f) => f.path === 'plugin.json');
  if (!manifest) throw badRequest('The plugin needs a plugin.json');
  let info;
  try { info = JSON.parse(manifest.data.toString('utf8')); } catch (e) { throw badRequest('plugin.json is not valid JSON'); }
  if (['regression', 'classification', 'anomaly'].indexOf(info.task) < 0) throw badRequest('plugin.json: task must be regression, classification or anomaly');
  const entry = String(info.entry || 'model.py');
  if (!files.some((f) => f.path === entry)) throw badRequest('plugin.json names ' + entry + ' as its entry, but the plugin has no such file');
  // Written next to the target, then swapped in, so a failed upload leaves the installed version as it was.
  const root = python.pluginDir();
  const dest = path.join(root, b.name);
  const tmp = path.join(root, '.' + b.name + '.' + Date.now());
  fs.mkdirSync(tmp, { recursive: true });
  try {
    files.forEach((f) => { const to = path.join(tmp, f.path); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, f.data); });
    const replaced = fs.existsSync(dest);
    // The Python worker may have the old version's files open: it is stopped first (started again on the next call).
    python.stop();
    if (replaced) removeDir(dest);
    // Windows can hold a folder for a moment after its files were closed or removed (indexer, antivirus): retried.
    for (let i = 0; ; i++) {
      try { fs.renameSync(tmp, dest); break; } catch (e) {
        if (i >= 20 || ['EPERM', 'EACCES', 'EBUSY'].indexOf(e.code) < 0) throw e;
        await new Promise((r) => setTimeout(r, 100 + i * 50));
        if (fs.existsSync(dest)) removeDir(dest);
      }
    }
    python.restart();
    await audit.change(req, 'model.plugin.install', { resourceType: 'model-plugin', resourceId: b.name, details: { version: info.version || null, files: files.length, bytes: total, replaced } });
  } catch (e) { if (fs.existsSync(tmp)) removeDir(tmp); throw e; }
  const st = await python.status();
  res.status(201).json((st.plugins || []).find((p) => p.name === b.name) || { name: b.name });
}));

r.delete('/models-plugins/:name', P('models.manage'), P('settings.manage'), wrap(async (req, res) => {
  const name = req.params.name;
  if (!PLUGIN_NAME_RE.test(name)) throw badRequest('Invalid plugin name');
  const dest = path.join(python.pluginDir(), name);
  if (!fs.existsSync(path.join(dest, 'plugin.json'))) throw notFound('Plugin ' + name + ' not found');
  removeDir(dest);
  python.restart();
  await audit.change(req, 'model.plugin.remove', { resourceType: 'model-plugin', resourceId: name });
  res.json({ ok: true });
}));

// Node 12 has no fs.rmSync.
function removeDir(dir) {
  fs.readdirSync(dir, { withFileTypes: true }).forEach((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) removeDir(p); else fs.unlinkSync(p);
  });
  fs.rmdirSync(dir);
}

module.exports = r;
