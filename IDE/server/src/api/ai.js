'use strict';
// Local AI gateway and the application generator.
//   GET  /ai/status                 whether the gateway is on and its local server (settings.view)
//   POST /ai/chat { messages, knowledge? }  a chat with the local model (ai.use); audited without the text. With
//                                   knowledge: true the passages the local knowledge base finds for the last question
//                                   are given to the model, and returned as sources
//   GET  /ai/knowledge              what the knowledge base holds (ai.use); GET /ai/knowledge/search?q=  (ai.use)
//   POST /ai/knowledge/reindex      builds it again now (ai.use)
//   POST /ai/spec { text }          free text -> a description the generator reads, by the local model (projects.manage)
//   POST /ai/generate/preview { spec, title?, prefix?, domain? }  the data model and application of a description,
//                                   checked like saved ones (projects.manage); the IDE then saves them as resources
const express = require('express');
const auth = require('../security/auth');
const audit = require('../security/audit');
const gateway = require('../ai/gateway');
const generator = require('../ai/generator');
const knowledge = require('../ai/knowledge');
const { wrap, HttpError } = require('../core/errors');

const r = express.Router();
const P = auth.requirePerm;

r.get('/ai/status', P('settings.view'), (req, res) => res.json(gateway.status()));
// The industry template library (ai/templates.js): descriptions to start Generate App from.
r.get('/ai/templates', P('projects.view'), (req, res) => res.json({ items: require('../ai/templates').list() }));

// The key the local AI server wants (if any): kept in the secrets file, never shown again. '' removes it.
r.put('/ai/key', P('settings.manage'), wrap(async (req, res) => {
  const key = String((req.body || {}).apiKey || '').trim();
  if (key.length > 500) throw new HttpError(400, 'The key is too long');
  const config = require('../core/config');
  const s = config.ensureSecrets();
  if (key) s.aiApiKey = key; else delete s.aiApiKey;
  config.writeSecrets(s);
  await audit.change(req, 'ai.key', { resourceType: 'ai', resourceId: 'key', details: { set: !!key } });
  res.json(gateway.status());
}));

r.post('/ai/chat', P('ai.use'), wrap(async (req, res) => {
  let msgs = (req.body || {}).messages;
  let sources = null;
  if ((req.body || {}).knowledge === true && Array.isArray(msgs)) {
    const last = msgs.slice().reverse().find((m) => m && m.role === 'user' && typeof m.content === 'string');
    const hits = last ? await knowledge.search(last.content.slice(0, 2000), req.user, { app: req.app, limit: 5 }) : [];
    const ctx = knowledge.context(hits);
    if (ctx) {
      let i = 0; while (i < msgs.length && msgs[i] && msgs[i].role === 'system') i++;
      msgs = msgs.slice(0, i).concat([{ role: 'system', content: ctx }], msgs.slice(i));
    }
    sources = hits.map((h, n) => ({ n: n + 1, source: h.source, ref: h.ref, title: h.title }));
  }
  const out = await gateway.chat(msgs, { purpose: 'chat', username: req.user.username, model: (req.body || {}).model || null });
  await audit.record(req, 'ai.chat', { resourceType: 'ai', resourceId: out.model || 'local', details: { messages: Array.isArray(msgs) ? msgs.length : 0, chars: (msgs || []).reduce((n, m) => n + String((m && m.content) || '').length, 0), answer: out.text.length, ms: out.ms, sources: sources ? sources.length : undefined } });
  res.json(sources ? Object.assign({}, out, { sources }) : out);
}));

r.get('/ai/knowledge', P('ai.use'), wrap(async (req, res) => { res.json(knowledge.status()); }));
r.get('/ai/knowledge/search', P('ai.use'), wrap(async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) throw new HttpError(400, 'Type what to look for');
  const sources = req.query.source ? String(req.query.source).split(',').filter((s) => knowledge.SOURCES.indexOf(s) >= 0) : null;
  res.json({ items: await knowledge.search(q.slice(0, 500), req.user, { app: req.app, limit: Math.min(Number(req.query.limit) || 10, 50), sources }), status: knowledge.status() });
}));
r.post('/ai/knowledge/reindex', P('ai.use'), wrap(async (req, res) => {
  const ix = await knowledge.build(req.app);
  await audit.record(req, 'ai.knowledge.reindex', { resourceType: 'ai', resourceId: 'knowledge', details: { items: ix.items.length, ms: ix.ms } });
  res.json(knowledge.status());
}));

r.post('/ai/spec', P('projects.manage'), wrap(async (req, res) => {
  const text = String((req.body || {}).text || '').trim();
  if (!text) throw new HttpError(400, 'Describe the application first');
  const out = await gateway.chat([{ role: 'system', content: generator.SPEC_PROMPT }, { role: 'user', content: text.slice(0, 8000) }], { temperature: 0, purpose: 'generation', username: req.user.username });
  // Keep only the lines the generator reads (models like to add words around them).
  const spec = out.text.split(/\r?\n/).map((l) => l.replace(/^\s*[-*\d.)]+\s+/, '').replace(/[`*]/g, '').trim()).filter((l) => /^[A-Za-z][A-Za-z0-9 _-]{0,40}\s*[:：]\s*\S/.test(l)).join('\n');
  await audit.record(req, 'ai.spec', { resourceType: 'ai', resourceId: out.model || 'local', details: { chars: text.length, lines: spec ? spec.split('\n').length : 0, ms: out.ms } });
  if (!spec) throw new HttpError(502, 'The local model did not answer with a description; write one yourself (Thing: field, field)');
  res.json({ spec, model: out.model });
}));

r.post('/ai/generate/preview', P('projects.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  let out;
  try { out = generator.generate(String(b.spec || ''), { title: b.title ? String(b.title).slice(0, 100) : undefined, prefix: b.prefix ? String(b.prefix) : '', domain: ['erp', 'mes', 'cps', 'common'].indexOf(b.domain) >= 0 ? b.domain : 'common' }); }
  catch (e) { throw new HttpError(400, e.message); }
  const errors = require('../resources/datamodel').validate(out.datamodel).concat(require('../resources/apps').validate(out.app));
  // Tables that already exist in BizDB: the generated model would change them, so they are reported.
  const existing = await require('../resources/appdata').tables().catch(() => []);
  const names = new Set((existing || []).map((t) => (typeof t === 'string' ? t : t.name)));
  out.datamodel.tables.forEach((t) => { if (names.has(t.name)) out.warnings.push('A table ' + t.name + ' already exists in BizDB: choose a prefix to keep it apart'); });
  res.json(Object.assign(out, { errors }));
}));

// ---- Local AI models (ai/models.js, SRS 10.1) and the inference log (SRS 10.4), for AI administrators (ai.manage) ----
//   GET  /ai/models                      registered models, their versions, files and last test
//   POST /ai/models { code, version, name, purpose, endpoint, serverModel, params, notes }   register
//   PUT  /ai/models/:id                  configure (code and version stay: a new version is registered anew)
//   POST /ai/models/:id/import { path }  copy a model file of the Eagle Engine computer into the local model storage
//   POST /ai/models/:id/verify           its stored file against its SHA-256
//   POST /ai/models/:id/enable | /disable | /default ; DELETE /ai/models/:id
//   POST /ai/models/:id/test { prompt? } a short question to the model; the answer and the time are kept
//   GET  /ai/usage?days=                 calls, failures, time, text and tokens per model; the model storage
//   GET  /ai/log?model=&user=&failed=1   the inference log
const models = require('../ai/models');
const M = P('ai.manage');
const id = (req) => Number(req.params.id);
const changed = (req, action, m, details) => audit.change(req, action, { resourceType: 'ai_model', resourceId: m.code + '@' + m.version, details: details || {} });

r.get('/ai/models', P('ai.use'), wrap(async (req, res) => {
  const all = await models.list();
  // Users of the AI see the enabled models only (to choose one); AI administrators see them all.
  res.json({ items: auth.can(req.user, 'ai.manage') ? all : all.filter((m) => m.enabled).map((m) => ({ id: m.id, code: m.code, version: m.version, name: m.name, purpose: m.purpose, isDefault: m.isDefault })), purposes: models.PURPOSES, fileTypes: models.FILE_TYPES });
}));
r.post('/ai/models', M, wrap(async (req, res) => {
  const m = await models.create(req.body || {}, req.user.username);
  await changed(req, 'ai.model.create', m, { endpoint: m.endpoint, serverModel: m.serverModel });
  res.status(201).json(m);
}));
r.put('/ai/models/:id(\\d+)', M, wrap(async (req, res) => {
  const m = await models.update(id(req), req.body || {});
  await changed(req, 'ai.model.update', m, { endpoint: m.endpoint, serverModel: m.serverModel, params: m.params });
  res.json(m);
}));
r.post('/ai/models/:id(\\d+)/import', M, wrap(async (req, res) => {
  const m = await models.importFile(id(req), (req.body || {}).path);
  await changed(req, 'ai.model.import', m, { file: m.file });
  res.json(m);
}));
r.post('/ai/models/:id(\\d+)/verify', M, wrap(async (req, res) => { res.json(await models.verifyFile(id(req))); }));
r.post('/ai/models/:id(\\d+)/enable', M, wrap(async (req, res) => { const m = await models.setEnabled(id(req), true); await changed(req, 'ai.model.enable', m); res.json(m); }));
r.post('/ai/models/:id(\\d+)/disable', M, wrap(async (req, res) => { const m = await models.setEnabled(id(req), false); await changed(req, 'ai.model.disable', m); res.json(m); }));
r.post('/ai/models/:id(\\d+)/default', M, wrap(async (req, res) => { const m = await models.setDefault(id(req)); await changed(req, 'ai.model.default', m); res.json(m); }));
r.delete('/ai/models/:id(\\d+)', M, wrap(async (req, res) => { const m = await models.remove(id(req)); await changed(req, 'ai.model.delete', m); res.json({ ok: true }); }));
r.post('/ai/models/:id(\\d+)/test', M, wrap(async (req, res) => {
  const m = await models.get(id(req));
  if (!m.endpoint) throw new HttpError(409, 'Give the address of the local model server that runs this model first');
  const prompt = String((req.body || {}).prompt || 'Answer with one word: ready').slice(0, 2000);
  const t = Date.now();
  let out;
  try { out = await gateway.chat([{ role: 'user', content: prompt }], { modelObject: m, purpose: 'test', username: req.user.username, maxTokens: 64 }); } catch (e) {
    await models.recordTest(m.id, { ok: false, ms: Date.now() - t, error: e.message });
    res.json({ ok: false, error: e.message, ms: Date.now() - t, model: await models.get(m.id) });
    return;
  }
  await models.recordTest(m.id, { ok: true, ms: out.ms });
  res.json({ ok: true, answer: out.text.slice(0, 2000), ms: out.ms, usage: out.usage, model: await models.get(m.id) });
}));
r.get('/ai/usage', M, wrap(async (req, res) => { res.json(await models.usage(req.query.days)); }));
r.get('/ai/log', M, wrap(async (req, res) => { res.json(await models.logPage(req.query || {})); }));
// Applies the retention period now (it also runs every night).
r.post('/ai/log/purge', M, wrap(async (req, res) => {
  const removed = await models.purge();
  await audit.record(req, 'ai.log.purge', { resourceType: 'ai', resourceId: 'log', details: { removed, days: models.logSettings().retentionDays } });
  res.json({ removed, retentionDays: models.logSettings().retentionDays });
}));

module.exports = r;
