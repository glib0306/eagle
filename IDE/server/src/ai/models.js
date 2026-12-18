'use strict';
// Local AI model management (SRS 10.1) and the local inference log (SRS 10.4).
// A model is registered with the address of the local model server that runs it (llama.cpp server, LocalAI,
// Ollama, any OpenAI-compatible server on this computer or the allowed networks) and the model name that server
// knows; its file (GGUF, ONNX, ...) may be imported into Eagle Engine's local model storage, with its SHA-256, so the
// site keeps the exact version it runs. Versions of one model share a code; one enabled model is the default the AI
// gateway uses. Every inference is logged here (who, which model, how long, how much text); the texts themselves
// only when config ai.logText is on. The log is kept ai.logRetentionDays days.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('../core/db');
const config = require('../core/config');
const paths = require('../core/paths');
const { httpError: err } = require('../core/errors');

const PURPOSES = ['chat', 'embedding', 'generation'];
const FILE_TYPES = ['.gguf', '.ggml', '.bin', '.onnx', '.safetensors', '.pt', '.tflite'];
const MAX_FILE = 64 * 1024 * 1024 * 1024; // 64 GB

function storeDir() { return paths.ensureDir(path.join(paths.resolve(config.get().paths.data), 'ai-models')); }

function present(r) {
  let params = {};
  try { params = r.params_json ? JSON.parse(r.params_json) : {}; } catch (e) { params = {}; }
  return {
    id: r.id, code: r.code, version: r.version, name: r.name, purpose: r.purpose, endpoint: r.endpoint, serverModel: r.server_model,
    file: r.file_name ? { name: r.file_name, size: Number(r.file_size), sha256: r.file_sha256 } : null,
    params, notes: r.notes, enabled: !!r.enabled, isDefault: !!r.is_default,
    lastTest: r.last_test_at ? { at: r.last_test_at, ok: !!r.last_test_ok, ms: r.last_test_ms, error: r.last_test_error } : null,
    createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at
  };
}

function cleanParams(p) {
  const o = p && typeof p === 'object' ? p : {};
  const out = {};
  if (o.temperature !== undefined && o.temperature !== '' && o.temperature !== null) {
    const t = Number(o.temperature); if (!(t >= 0 && t <= 2)) throw err(400, 'Temperature must be 0 to 2'); out.temperature = t;
  }
  if (o.maxTokens !== undefined && o.maxTokens !== '' && o.maxTokens !== null) {
    const m = Number(o.maxTokens); if (!(Number.isInteger(m) && m >= 16 && m <= 4000)) throw err(400, 'Answer length must be 16 to 4000 tokens'); out.maxTokens = m;
  }
  if (o.timeoutMs !== undefined && o.timeoutMs !== '' && o.timeoutMs !== null) {
    const m = Number(o.timeoutMs); if (!(Number.isInteger(m) && m >= 1000 && m <= 600000)) throw err(400, 'Time limit must be 1000 to 600000 ms'); out.timeoutMs = m;
  }
  return out;
}

function validate(b, partial) {
  const s = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  const out = {};
  if (!partial || b.code !== undefined) { out.code = s(b.code, 64); if (!/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(out.code)) throw err(400, 'The code starts with a letter and has letters, digits, _ . - only'); }
  if (!partial || b.version !== undefined) { out.version = s(b.version, 32) || '1'; if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/.test(out.version)) throw err(400, 'The version has letters, digits, _ . - only'); }
  if (!partial || b.name !== undefined) { out.name = s(b.name, 128); if (!out.name) throw err(400, 'Give the model a name'); }
  if (!partial || b.purpose !== undefined) { out.purpose = s(b.purpose, 16) || 'chat'; if (PURPOSES.indexOf(out.purpose) < 0) throw err(400, 'Purpose: ' + PURPOSES.join(', ')); }
  if (!partial || b.endpoint !== undefined) {
    out.endpoint = s(b.endpoint, 300);
    if (out.endpoint) { const bad = require('./gateway').checkEndpoint(out.endpoint); if (bad) throw err(400, bad); }
  }
  if (!partial || b.serverModel !== undefined) out.serverModel = s(b.serverModel, 120);
  if (!partial || b.notes !== undefined) out.notes = s(b.notes, 500);
  if (!partial || b.params !== undefined) out.params = cleanParams(b.params);
  return out;
}

async function list() { return (await db.query('SELECT * FROM ai_models ORDER BY code, created_at')).map(present); }
async function get(id) { const r = await db.one('SELECT * FROM ai_models WHERE id = ?', [id]); if (!r) throw err(404, 'Model not found'); return present(r); }

async function create(b, username) {
  const v = validate(b || {}, false);
  if (await db.one('SELECT id FROM ai_models WHERE code = ? AND version = ?', [v.code, v.version])) throw err(409, 'Model ' + v.code + ' version ' + v.version + ' exists already');
  const first = !(await db.one('SELECT id FROM ai_models WHERE enabled = 1 AND is_default = 1'));
  const r = await db.query('INSERT INTO ai_models (code, version, name, purpose, endpoint, server_model, params_json, notes, enabled, is_default, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)',
    [v.code, v.version, v.name, v.purpose, v.endpoint, v.serverModel, JSON.stringify(v.params), v.notes, first && v.purpose === 'chat' && v.endpoint ? 1 : 0, username || null]);
  return get(r.insertId);
}

async function update(id, b) {
  const cur = await get(id);
  const v = validate(b || {}, true);
  delete v.code; // the code and version name the model; a new version is a new model
  delete v.version;
  const sets = []; const vals = [];
  const map = { name: 'name', purpose: 'purpose', endpoint: 'endpoint', serverModel: 'server_model', notes: 'notes' };
  Object.keys(map).forEach((k) => { if (v[k] !== undefined) { sets.push(map[k] + ' = ?'); vals.push(v[k]); } });
  if (v.params !== undefined) { sets.push('params_json = ?'); vals.push(JSON.stringify(v.params)); }
  if (!sets.length) return cur;
  await db.query('UPDATE ai_models SET ' + sets.join(', ') + ' WHERE id = ?', vals.concat([id]));
  const after = await get(id);
  if (after.isDefault && (after.purpose !== 'chat' || !after.endpoint)) await db.query('UPDATE ai_models SET is_default = 0 WHERE id = ?', [id]);
  return get(id);
}

async function setEnabled(id, on) {
  const m = await get(id);
  await db.query('UPDATE ai_models SET enabled = ?, is_default = IF(?, is_default, 0) WHERE id = ?', [on ? 1 : 0, on ? 1 : 0, m.id]);
  return get(id);
}

async function setDefault(id) {
  const m = await get(id);
  if (!m.enabled) throw err(409, 'Enable the model first');
  if (m.purpose !== 'chat') throw err(409, 'Only a chat model can be the default of the AI gateway');
  if (!m.endpoint) throw err(409, 'Give the address of the local model server that runs it first');
  await db.transaction(async (tx) => {
    await tx.query('UPDATE ai_models SET is_default = 0 WHERE is_default = 1');
    await tx.query('UPDATE ai_models SET is_default = 1 WHERE id = ?', [m.id]);
  });
  return get(id);
}

async function remove(id) {
  const m = await get(id);
  if (m.isDefault) throw err(409, 'Choose another default model first');
  await db.query('DELETE FROM ai_models WHERE id = ?', [m.id]);
  if (m.file) {
    const others = await db.one('SELECT COUNT(*) AS n FROM ai_models WHERE file_sha256 = ?', [m.file.sha256]);
    if (!Number(others.n)) { try { fs.unlinkSync(path.join(storeDir(), m.file.sha256 + path.extname(m.file.name))); } catch (e) { /* gone already */ } }
  }
  return m;
}

// Copies a model file of this computer into the local model storage (by its SHA-256) and links it to the model.
async function importFile(id, source) {
  const m = await get(id);
  const src = String(source || '').trim();
  if (!src || !path.isAbsolute(src)) throw err(400, 'Give the full path of the model file on the Eagle Engine computer');
  const ext = path.extname(src).toLowerCase();
  if (FILE_TYPES.indexOf(ext) < 0) throw err(400, 'Model files: ' + FILE_TYPES.join(' '));
  let st;
  try { st = fs.statSync(src); } catch (e) { throw err(404, 'No file at ' + src); }
  if (!st.isFile()) throw err(400, src + ' is not a file');
  if (st.size > MAX_FILE) throw err(400, 'The file is larger than 64 GB');
  const dir = storeDir();
  const tmp = path.join(dir, '.import-' + crypto.randomBytes(6).toString('hex'));
  const hash = crypto.createHash('sha256');
  await new Promise((resolve, reject) => {
    const rs = fs.createReadStream(src); const ws = fs.createWriteStream(tmp);
    rs.on('data', (c) => hash.update(c));
    rs.on('error', reject); ws.on('error', reject); ws.on('finish', resolve);
    rs.pipe(ws);
  }).catch((e) => { try { fs.unlinkSync(tmp); } catch (x) { /* none */ } throw err(500, 'The file could not be copied: ' + e.message); });
  const sha = hash.digest('hex');
  const dest = path.join(dir, sha + ext);
  if (fs.existsSync(dest)) fs.unlinkSync(tmp); else fs.renameSync(tmp, dest);
  await db.query('UPDATE ai_models SET file_name = ?, file_size = ?, file_sha256 = ? WHERE id = ?', [path.basename(src).slice(0, 255), st.size, sha, m.id]);
  return get(id);
}

// Checks the stored file against its SHA-256 (the site runs the version it imported).
async function verifyFile(id) {
  const m = await get(id);
  if (!m.file) throw err(409, 'No file was imported for this model');
  const f = path.join(storeDir(), m.file.sha256 + path.extname(m.file.name));
  if (!fs.existsSync(f)) return { ok: false, error: 'The stored file is missing' };
  const hash = crypto.createHash('sha256');
  await new Promise((resolve, reject) => fs.createReadStream(f).on('data', (c) => hash.update(c)).on('end', resolve).on('error', reject));
  const sha = hash.digest('hex');
  return { ok: sha === m.file.sha256, sha256: sha, path: f };
}

// The model the gateway uses: by code (its newest enabled version) or the default; null: none registered.
async function pick(code) {
  if (code) {
    const r = await db.one('SELECT * FROM ai_models WHERE code = ? AND enabled = 1 ORDER BY created_at DESC, id DESC LIMIT 1', [String(code)]);
    if (!r) throw err(404, 'No enabled model ' + code);
    return present(r);
  }
  const d = await db.one('SELECT * FROM ai_models WHERE enabled = 1 AND is_default = 1 LIMIT 1');
  return d ? present(d) : null;
}

async function recordTest(id, out) {
  await db.query('UPDATE ai_models SET last_test_at = UTC_TIMESTAMP(3), last_test_ok = ?, last_test_ms = ?, last_test_error = ? WHERE id = ?',
    [out.ok ? 1 : 0, Math.round(out.ms || 0), out.ok ? null : String(out.error || '').slice(0, 500), id]);
}

function logSettings() { const a = config.get().ai || {}; return { logText: !!a.logText, retentionDays: Number(a.logRetentionDays) || 90 }; }

// One inference: never fails the call it describes.
async function log(e) {
  try {
    if (!db.isConnected()) return;
    const keep = logSettings().logText;
    await db.query('INSERT INTO ai_inference_log (model_id, model_label, username, purpose, ok, error, ms, prompt_chars, answer_chars, prompt_tokens, answer_tokens, prompt_text, answer_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [e.modelId || null, String(e.label || '').slice(0, 200), e.username || null, String(e.purpose || 'chat').slice(0, 32), e.ok ? 1 : 0, e.ok ? null : String(e.error || '').slice(0, 500),
        Math.round(e.ms || 0), e.promptChars || 0, e.answerChars || 0, e.promptTokens == null ? null : e.promptTokens, e.answerTokens == null ? null : e.answerTokens,
        keep ? String(e.promptText || '').slice(0, 200000) : null, keep && e.ok ? String(e.answerText || '').slice(0, 200000) : null]);
  } catch (x) { /* the log must not break the AI call */ }
}

async function logPage(q) {
  const limit = Math.min(Number(q.limit) || 50, 500);
  const where = []; const vals = [];
  if (q.model) { where.push('model_id = ?'); vals.push(Number(q.model)); }
  if (q.user) { where.push('username = ?'); vals.push(String(q.user)); }
  if (q.failed === '1' || q.failed === true) where.push('ok = 0');
  const w = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const rows = await db.query('SELECT id, created_at AS createdAt, model_id AS modelId, model_label AS model, username, purpose, ok, error, ms, prompt_chars AS promptChars, answer_chars AS answerChars, prompt_tokens AS promptTokens, answer_tokens AS answerTokens, prompt_text AS promptText, answer_text AS answerText FROM ai_inference_log' + w + ' ORDER BY id DESC LIMIT ' + limit, vals);
  rows.forEach((r) => { r.ok = !!r.ok; });
  return { items: rows, settings: logSettings() };
}

// Usage of each model over the last days: calls, failures, time, text and tokens; and the size of the model storage.
async function usage(days) {
  const d = Math.max(1, Math.min(Number(days) || 30, 365));
  const rows = await db.query('SELECT model_id AS modelId, model_label AS model, COUNT(*) AS calls, SUM(ok = 0) AS failed, ROUND(AVG(ms)) AS avgMs, MAX(ms) AS maxMs, SUM(prompt_chars) AS promptChars, SUM(answer_chars) AS answerChars, SUM(prompt_tokens) AS promptTokens, SUM(answer_tokens) AS answerTokens, MAX(created_at) AS lastAt FROM ai_inference_log WHERE created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY) GROUP BY model_id, model_label ORDER BY calls DESC', [d]);
  rows.forEach((r) => ['calls', 'failed', 'avgMs', 'maxMs', 'promptChars', 'answerChars', 'promptTokens', 'answerTokens'].forEach((k) => { r[k] = r[k] == null ? null : Number(r[k]); }));
  let storage = 0; let files = 0;
  try { fs.readdirSync(storeDir()).forEach((f) => { if (f[0] !== '.') { storage += fs.statSync(path.join(storeDir(), f)).size; files++; } }); } catch (e) { /* empty */ }
  return { days: d, items: rows, storage: { bytes: storage, files, folder: storeDir() } };
}

// Deletes log rows older than the retention period.
async function purge() {
  const r = await db.query('DELETE FROM ai_inference_log WHERE created_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY) LIMIT 200000', [logSettings().retentionDays]);
  return r.affectedRows || 0;
}

module.exports = { PURPOSES, FILE_TYPES, list, get, create, update, setEnabled, setDefault, remove, importFile, verifyFile, pick, recordTest, log, logPage, usage, purge, logSettings, storeDir };
