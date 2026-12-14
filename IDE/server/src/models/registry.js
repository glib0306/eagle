'use strict';
// Model registry: a model is trained on a BizDB table (feature columns, a target column, filters) by a built-in
// algorithm or a model plugin; every training makes a numbered version with its evaluation on held-out rows; one
// version is deployed and serves predictions to the API and to activities (handler model.predict).
const db = require('../core/db');
const bus = require('../core/bus');
const log = require('../core/logger').child('Models');
const appdata = require('../resources/appdata');
const python = require('./python');

const CODE_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;
const COL_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const TABLE_RE = /^[a-z][a-z0-9_]{0,59}$/;
const PLUGIN_RE = /^plugin:[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const BUILTIN = { linear: 'regression', logistic: 'classification', zscore: 'anomaly', tree: 'classification', regtree: 'regression' };
const MAX_TRAIN_ROWS = 200000;
const PAGE = appdata.MAX_ROWS;
const err = (status, message, details) => Object.assign(new Error(message), { status, details });

function validate(m) {
  const errors = [];
  if (!CODE_RE.test(m.code || '')) errors.push('Code must start with a letter (letters, digits, _ . -)');
  if (!m.name || typeof m.name !== 'string' || !m.name.trim()) errors.push('Name is required');
  if (!BUILTIN[m.algorithm] && !PLUGIN_RE.test(m.algorithm || '')) errors.push('Algorithm must be linear, logistic, zscore, tree, regtree or plugin:<name>');
  const s = m.spec;
  if (!s || typeof s !== 'object') { errors.push('Give the training data (table, features, target)'); return errors; }
  if (!TABLE_RE.test(s.table || '')) errors.push('Choose the table to learn from');
  if (!Array.isArray(s.features) || !s.features.length || s.features.length > 50 || !s.features.every((f) => COL_RE.test(f))) errors.push('Choose 1-50 feature columns');
  else if (new Set(s.features).size !== s.features.length) errors.push('A feature column is listed twice');
  if (s.target !== undefined && s.target !== null && s.target !== '' && !COL_RE.test(s.target)) errors.push('Target must be a column');
  if (BUILTIN[m.algorithm] && BUILTIN[m.algorithm] !== 'anomaly' && !s.target) errors.push('Choose the column to predict (target)');
  if (s.target && Array.isArray(s.features) && s.features.indexOf(s.target) >= 0) errors.push('The target cannot also be a feature');
  if (s.filters !== undefined && !Array.isArray(s.filters)) errors.push('Filters must be a list');
  if (s.limit !== undefined && !(Number.isInteger(s.limit) && s.limit >= 10 && s.limit <= MAX_TRAIN_ROWS)) errors.push('Row limit must be 10-' + MAX_TRAIN_ROWS);
  if (s.testShare !== undefined && !(typeof s.testShare === 'number' && s.testShare >= 0 && s.testShare <= 0.5)) errors.push('Held-out share must be 0-0.5');
  if (s.params !== undefined && (typeof s.params !== 'object' || Array.isArray(s.params))) errors.push('Parameters must be an object');
  return errors;
}

function present(r) {
  return { code: r.code, name: r.name, description: r.description, algorithm: r.algorithm, spec: db.parse(r.spec, {}), deployedVersion: r.deployed_version,
    deployedAt: r.deployed_at, deployedBy: r.deployed_by, predictCount: Number(r.predict_count || 0), lastPredictedAt: r.last_predicted_at,
    createdBy: r.created_by, createdAt: r.created_at, updatedAt: r.updated_at };
}
function presentVersion(v) {
  return { model: v.model_code, version: v.version, status: v.status, algorithm: v.algorithm, spec: db.parse(v.spec, {}), metrics: db.parse(v.metrics, null),
    trainRows: v.train_rows, testRows: v.test_rows, skippedRows: v.skipped_rows, error: v.error, python: v.python, trainedBy: v.trained_by,
    startedAt: v.started_at, finishedAt: v.finished_at };
}

async function get(code) {
  const r = await db.one('SELECT * FROM ml_models WHERE code = ?', [code]);
  if (!r) throw err(404, 'Model ' + code + ' not found');
  return r;
}

// The columns must exist, and the user who trains must be able to read the table (database.view).
async function checkColumns(spec) {
  const t = await appdata.describe(spec.table).catch(() => null);
  if (!t) throw err(400, 'Table ' + spec.table + ' does not exist in BizDB');
  const cols = new Set(t.columns.map((c) => c.name));
  const missing = spec.features.concat(spec.target ? [spec.target] : []).filter((c) => !cols.has(c));
  if (missing.length) throw err(400, 'Table ' + spec.table + ' has no column ' + missing.join(', '));
}

async function create(m, user) {
  const errors = validate(m);
  if (errors.length) throw err(400, errors[0], errors);
  await checkColumns(m.spec);
  try {
    await db.query('INSERT INTO ml_models (code, name, description, algorithm, spec, created_by) VALUES (?, ?, ?, ?, ?, ?)',
      [m.code, m.name.trim().slice(0, 191), m.description ? String(m.description).slice(0, 2000) : null, m.algorithm, JSON.stringify(m.spec), user.username]);
  } catch (e) { if (e.code === 'ER_DUP_ENTRY') throw err(409, 'Model ' + m.code + ' already exists'); throw e; }
  return present(await get(m.code));
}

async function update(code, m) {
  const r = await get(code);
  const next = { code, name: m.name !== undefined ? m.name : r.name, algorithm: m.algorithm !== undefined ? m.algorithm : r.algorithm, spec: m.spec !== undefined ? m.spec : db.parse(r.spec, {}),
    description: m.description !== undefined ? m.description : r.description };
  const errors = validate(next);
  if (errors.length) throw err(400, errors[0], errors);
  await checkColumns(next.spec);
  // Versions keep the algorithm and data they were trained with; the deployed one keeps serving until another is.
  await db.query('UPDATE ml_models SET name = ?, description = ?, algorithm = ?, spec = ? WHERE code = ?', [next.name.trim().slice(0, 191), next.description ? String(next.description).slice(0, 2000) : null, next.algorithm, JSON.stringify(next.spec), code]);
  return present(await get(code));
}

async function remove(code) {
  await get(code);
  await db.query('DELETE FROM ml_model_versions WHERE model_code = ?', [code]);
  await db.query('DELETE FROM ml_models WHERE code = ?', [code]);
  cache.forEach((_, k) => { if (k.indexOf(code + '@') === 0) cache.delete(k); });
}

async function list() { return (await db.query('SELECT * FROM ml_models ORDER BY code')).map(present); }
async function versions(code) { await get(code); return (await db.query('SELECT * FROM ml_model_versions WHERE model_code = ? ORDER BY version DESC', [code])).map(presentVersion); }

// The training rows: the feature and target columns of the table, filtered, page by page.
async function rowsFor(spec, limit) {
  const fields = spec.features.concat(spec.target ? [spec.target] : []);
  const out = [];
  for (let offset = 0; out.length < limit; offset += PAGE) {
    const page = await appdata.query({ table: spec.table, fields, filters: spec.filters || [], limit: Math.min(PAGE, limit - out.length), offset });
    out.push.apply(out, page.items);
    if (!page.more) break;
  }
  return out;
}

const running = new Set();
// Trains a new version. Resolves when it is stored (trained or failed); opts.wait=false returns once it has started.
async function train(code, user, opts) {
  const r = await get(code);
  if (running.has(code)) throw err(409, 'Model ' + code + ' is already training');
  const spec = db.parse(r.spec, {});
  await checkColumns(spec);
  const py = await python.find(false);
  if (!py.exe) throw err(503, py.problem || 'Python 3.7 was not found on this server: install it, or set its path in Settings (models.python)');
  running.add(code);
  let version;
  try {
    const last = await db.one('SELECT MAX(version) AS v FROM ml_model_versions WHERE model_code = ?', [code]);
    version = Number((last && last.v) || 0) + 1;
    await db.query("INSERT INTO ml_model_versions (model_code, version, status, algorithm, spec, trained_by, python, started_at) VALUES (?, ?, 'training', ?, ?, ?, ?, UTC_TIMESTAMP(3))",
      [code, version, r.algorithm, r.spec, user.username, py.version]);
  } catch (e) { running.delete(code); throw e; }
  bus.emit('model', { code, version, status: 'training' });
  const job = (async () => {
    try {
      const rows = await rowsFor(spec, spec.limit || 50000);
      const res = await python.train({ algorithm: r.algorithm, features: spec.features, target: spec.target || null, params: spec.params || {}, rows,
        testShare: spec.testShare === undefined ? 0.2 : spec.testShare, seed: 42 });
      await db.query("UPDATE ml_model_versions SET status = 'trained', metrics = ?, artifact = ?, train_rows = ?, test_rows = ?, skipped_rows = ?, finished_at = UTC_TIMESTAMP(3) WHERE model_code = ? AND version = ?",
        [JSON.stringify(Object.assign({ task: res.task }, res.metrics)), JSON.stringify(res.artifact), res.trainRows, res.testRows, res.skipped, code, version]);
      log.info('Model ' + code + ' v' + version + ' trained on ' + res.trainRows + ' rows');
    } catch (e) {
      await db.query("UPDATE ml_model_versions SET status = 'failed', error = ?, finished_at = UTC_TIMESTAMP(3) WHERE model_code = ? AND version = ?", [String(e.message).slice(0, 2000), code, version]).catch(() => {});
      log.warn('Model ' + code + ' v' + version + ' failed: ' + e.message);
    } finally {
      running.delete(code);
      bus.emit('model', { code, version, status: 'done' });
    }
  })();
  if (!opts || opts.wait !== false) await job;
  return presentVersion(await db.one('SELECT * FROM ml_model_versions WHERE model_code = ? AND version = ?', [code, version]));
}

async function deploy(code, version, user) {
  await get(code);
  const v = await db.one('SELECT status FROM ml_model_versions WHERE model_code = ? AND version = ?', [code, version]);
  if (!v) throw err(404, 'Version ' + version + ' of ' + code + ' not found');
  if (v.status !== 'trained') throw err(409, 'Only a trained version can be deployed (v' + version + ' is ' + v.status + ')');
  await db.query('UPDATE ml_models SET deployed_version = ?, deployed_at = UTC_TIMESTAMP(3), deployed_by = ? WHERE code = ?', [version, user.username, code]);
  bus.emit('model', { code, version, status: 'deployed' });
  return present(await get(code));
}

const cache = new Map(); // code@version -> { algorithm, artifact, spec }
async function load(code, version) {
  const r = await get(code);
  const v = version || r.deployed_version;
  if (!v) throw err(409, 'Model ' + code + ' has no deployed version');
  const key = code + '@' + v;
  if (cache.has(key)) return cache.get(key);
  const row = await db.one('SELECT * FROM ml_model_versions WHERE model_code = ? AND version = ?', [code, v]);
  if (!row) throw err(404, 'Version ' + v + ' of ' + code + ' not found');
  if (row.status !== 'trained') throw err(409, 'Version ' + v + ' of ' + code + ' is ' + row.status);
  const m = { version: Number(v), algorithm: row.algorithm, artifact: JSON.parse(row.artifact), spec: db.parse(row.spec, {}) };
  if (cache.size > 50) cache.clear();
  cache.set(key, m);
  return m;
}

// Predictions for rows of feature values ({feature: value}); a row missing a feature gets null.
async function predict(code, rows, opts) {
  if (!Array.isArray(rows) || !rows.length) throw err(400, 'Give rows: a list of {feature: value}');
  if (rows.length > 10000) throw err(400, 'At most 10000 rows per call');
  if (rows.some((x) => !x || typeof x !== 'object' || Array.isArray(x))) throw err(400, 'Every row must be an object of feature values');
  const m = await load(code, opts && opts.version);
  const res = await python.call('predict', { algorithm: m.algorithm, artifact: m.artifact, features: m.spec.features, rows });
  await db.query('UPDATE ml_models SET predict_count = predict_count + ?, last_predicted_at = UTC_TIMESTAMP(3) WHERE code = ?', [rows.length, code]);
  return { model: code, version: m.version, features: m.spec.features, predictions: res.predictions };
}

// A version's quality on today's data (the model's table and filters, or other filters).
async function evaluate(code, version, filters) {
  const m = await load(code, version);
  const spec = Object.assign({}, m.spec, filters ? { filters } : {});
  if (!spec.target && BUILTIN[m.algorithm] !== 'anomaly' && m.algorithm.indexOf('plugin:') !== 0) throw err(400, 'The model has no target to compare with');
  const rows = await rowsFor(spec, spec.limit || 50000);
  const res = await python.call('evaluate', { algorithm: m.algorithm, artifact: m.artifact, features: spec.features, target: spec.target || null, rows });
  return { model: code, version: m.version, rows: rows.length, metrics: res.metrics, skipped: res.skipped };
}

module.exports = { validate, create, update, remove, list, get: async (c) => present(await get(c)), versions, train, deploy, predict, evaluate, BUILTIN };
