'use strict';
// The local AI knowledge base (SRS 10.2): an index, kept in Eagle Engine's memory, of
//   docs       technical documentation: the IDE how-to articles, the expression functions, the activity handlers
//   app        application documentation: projects, activities, scripts, workflows, forms, pages, reports, applications
//   template   the industry templates of the application generator
//   database   database metadata: data model tables, columns, relations, views, and the live BizDB tables
//   rule       business rules: decision tables, data model checks, formulas and states
//   document   documents a user marked "Use for AI answers" (their extracted text)
// Search is BM25 over words (and pairs of Chinese characters). Results are filtered for the user who searches: design
// items need projects.view, documents the folder and record access of Documents. Nothing leaves this computer.
const db = require('../core/db');
const log = require('../core/logger').child('ai');

const SOURCES = ['docs', 'app', 'template', 'database', 'rule', 'document'];
const MAX_AGE_MS = 10 * 60 * 1000;
const CHUNK = 1200;

let index = null; // { items, postings: Map<term, [[i, tf]]>, len: [], avg, builtAt, ms, counts }
let building = null;

function tokens(text) {
  const out = [];
  const s = String(text || '').toLowerCase();
  const words = s.match(/[a-z0-9_]+|[一-鿿]+/g) || [];
  words.forEach((w) => {
    if (/^[一-鿿]/.test(w)) { if (w.length === 1) out.push(w); for (let i = 0; i + 1 < w.length; i++) out.push(w.slice(i, i + 2)); }
    else if (w.length > 1 && STOP.indexOf(w) < 0) {
      out.push(w);
      // snake_case and camelCase names are also found by their parts (purchase_order -> purchase, order).
      if (w.indexOf('_') > 0) w.split('_').filter((p) => p.length > 1).forEach((p) => out.push(p));
    }
  });
  return out;
}
const STOP = ['the', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'is', 'are', 'be', 'by', 'it', 'its', 'as', 'at', 'an', 'with', 'from', 'this', 'that', 'what', 'how', 'do', 'does', 'can', 'which', 'when', 'where', 'who', 'my', 'me', 'i', 'you', 'your', 'we'];

function chunks(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (t.length <= CHUNK) return t ? [t] : [];
  const out = [];
  for (let i = 0; i < t.length && out.length < 40; i += CHUNK - 150) out.push(t.slice(i, i + CHUNK));
  return out;
}

const parse = (v) => { try { return typeof v === 'string' ? JSON.parse(v) : v || {}; } catch (e) { return {}; } };

// ---- the sources ----
async function collect(app) {
  const items = [];
  const add = (source, ref, title, text, extra) => chunks(text).forEach((c, i, all) => items.push(Object.assign({ source, ref, title: all.length > 1 ? title + ' (' + (i + 1) + '/' + all.length + ')' : title, text: c }, extra || {})));

  // Technical documentation.
  require('./guide').ARTICLES.forEach((a) => add('docs', 'guide:' + a.id, a.title, a.text));
  try {
    const expr = require('../ecu/expression');
    const docs = require('../api/docs');
    const names = expr.HELPER_NAMES || [];
    const lines = names.map((n) => { const e = (docs.EXPR || {})[n]; return e ? e[0] + ': ' + e[1] : n + '(…)'; });
    add('docs', 'expressions', 'Expression functions', 'Functions of Eagle expressions. ' + lines.join('. '));
  } catch (e) { /* no expression reference */ }
  try {
    require('../ecu/handlers').list().forEach((h) => add('docs', 'handler:' + h.name, 'Handler ' + h.name, [h.name, h.description || '', (h.inputs || h.args || []).map((x) => (typeof x === 'string' ? x : x.name)).join(', '), h.permission ? 'needs ' + h.permission : ''].join('. ')));
  } catch (e) { /* no handler list */ }
  if (app) {
    try {
      const routes = require('../api/docs').routesOf(app._router.stack, '', []).filter((x) => x.path.indexOf('/api/') === 0);
      const groups = {};
      routes.forEach((r) => { const g = r.path.split('/')[2] || ''; (groups[g] = groups[g] || []).push(r.method + ' ' + r.path + (r.perms.length ? ' (' + r.perms.join(', ') + ')' : '')); });
      Object.keys(groups).forEach((g) => add('docs', 'api:' + g, 'REST API /api/' + g, 'Eagle Engine REST API, ' + g + ': ' + groups[g].join('; ')));
    } catch (e) { /* no routes */ }
  }

  // Application documentation.
  const projects = await db.query('SELECT id, code, name, description, domain FROM business_projects');
  const pname = {}; projects.forEach((p) => { pname[p.id] = p.code; });
  projects.forEach((p) => add('app', 'project:' + p.id, 'Project ' + p.code, [p.code, p.name, p.description || '', 'domain ' + p.domain].join('. '), { perm: 'projects.view' }));
  for (const [table, kind] of [['business_activities', 'activity'], ['business_scripts', 'script'], ['business_workflows', 'workflow']]) {
    const rows = await db.query('SELECT id, code, name, description, domain, project_id FROM ' + table).catch(() => []);
    rows.forEach((r) => add('app', kind + ':' + r.id, kind.charAt(0).toUpperCase() + kind.slice(1) + ' ' + r.code, [r.code, r.name, r.description || '', 'domain ' + r.domain, r.project_id ? 'project ' + pname[r.project_id] : ''].join('. '), { perm: 'projects.view' }));
  }
  const res = await db.query('SELECT id, kind, code, name, description, project_id, content FROM business_resources');
  res.forEach((r) => {
    const c = parse(r.content);
    const head = [r.kind + ' ' + r.code, r.name, r.description || '', r.project_id ? 'project ' + pname[r.project_id] : ''].filter(Boolean).join('. ');
    const extra = { perm: 'projects.view' };
    if (r.kind === 'app') add('app', 'resource:' + r.id, 'Application ' + r.code, head + '. Screens: ' + (c.screens || []).map((s) => (s.title || s.id) + ' (' + s.type + (s.table ? ' of ' + s.table : '') + ')').join(', '), extra);
    else if (r.kind === 'form' || r.kind === 'page' || r.kind === 'dashboard' || r.kind === 'report') {
      const fields = JSON.stringify(c).match(/"(?:label|title|field|name|table|source)":"([^"]{1,60})"/g) || [];
      add('app', 'resource:' + r.id, r.kind.charAt(0).toUpperCase() + r.kind.slice(1) + ' ' + r.code, head + '. ' + Array.from(new Set(fields.map((f) => f.replace(/^"[a-z]+":"|"$/g, '')))).slice(0, 80).join(', '), extra);
    } else if (r.kind === 'datamodel') {
      (c.tables || []).forEach((t) => {
        const cols = (t.columns || []).map((col) => col.name + ' ' + (col.type || '') + (col.ref ? ' -> ' + col.ref : '') + (col.values ? ' (' + [].concat(col.values).join(', ') + ')' : '') + (col.formula ? ' = ' + col.formula : '')).join(', ');
        add('database', 'table:' + r.code + ':' + t.name, 'Table ' + t.name + ' (' + r.code + ')', 'Table ' + t.name + (t.label ? ' "' + t.label + '"' : '') + ' in data model ' + r.code + '. Columns: ' + cols, extra);
        const rules = [].concat((t.checks || []).map((k) => 'check ' + k.expr + (k.message ? ' ("' + k.message + '")' : '')),
          (t.columns || []).filter((col) => col.formula).map((col) => 'formula ' + col.name + ' = ' + col.formula),
          t.states ? ['states of ' + (t.states.column || 'status') + ': ' + JSON.stringify(t.states.transitions || t.states).slice(0, 400)] : []);
        if (rules.length) add('rule', 'rules:' + r.code + ':' + t.name, 'Rules of table ' + t.name, 'Business rules of table ' + t.name + ' (' + r.code + '): ' + rules.join('; '), extra);
      });
      (c.relations || []).forEach((rel, i) => add('database', 'relation:' + r.code + ':' + i, 'Relation in ' + r.code, 'Relation ' + JSON.stringify(rel), extra));
      (c.views || []).forEach((v) => add('database', 'view:' + r.code + ':' + v.name, 'View ' + v.name, 'View ' + v.name + ' of ' + (v.from || v.table || '') + ' in ' + r.code + ': columns ' + (v.columns || []).map((x) => (x.fn ? x.fn + '(' + x.source + ')' : x.source || x.name)).join(', '), extra));
    } else if (r.kind === 'decision') {
      const ins = (c.inputs || []).map((x) => x.label || x.expression); const outs = (c.outputs || []).map((x) => x.name);
      const rows = (c.rules || []).slice(0, 60).map((x) => 'if ' + (x.inputEntries || []).map((e, i) => ins[i] + ' ' + e).join(' and ') + ' then ' + (x.outputEntries || []).map((e, i) => outs[i] + ' = ' + e).join(', '));
      add('rule', 'resource:' + r.id, 'Decision table ' + r.code, head + '. Hit policy ' + (c.hitPolicy || 'FIRST') + '. ' + rows.join('; '), extra);
    } else add('app', 'resource:' + r.id, r.kind + ' ' + r.code, head, extra);
  });
  try {
    const live = await require('../resources/appdata').tables();
    add('database', 'bizdb', 'BizDB business tables', 'Tables in BizDB now: ' + live.map((t) => t.name + (t.view ? ' (view)' : ' (~' + t.approxRows + ' rows)')).join(', '), { perm: 'projects.view' });
  } catch (e) { /* database not reachable */ }

  // Industry templates.
  require('./templates').list().forEach((t) => add('template', 'template:' + t.id, 'Template: ' + t.title, t.industry + '. ' + t.title + '. ' + t.summary + '. ' + t.spec.replace(/\n/g, '; ')));

  // User-approved documents.
  const docs = await db.query('SELECT id, name, title, description, tags, content_text FROM documents WHERE ai_approved = 1 AND deleted_at IS NULL').catch(() => []);
  docs.forEach((d) => add('document', 'document:' + d.id, 'Document ' + (d.title || d.name), [d.title || d.name, d.description || '', d.tags ? 'tags ' + d.tags : '', d.content_text || ''].join('. '), { docId: d.id }));
  return items;
}

async function build(app) {
  if (building) return building;
  building = (async () => {
    const t = Date.now();
    const items = await collect(app);
    const postings = new Map(); const len = [];
    items.forEach((it, i) => {
      const toks = tokens(it.title + ' ' + it.text);
      len.push(toks.length);
      const tf = new Map(); toks.forEach((w) => tf.set(w, (tf.get(w) || 0) + 1));
      tf.forEach((n, w) => { if (!postings.has(w)) postings.set(w, []); postings.get(w).push([i, n]); });
    });
    const counts = {}; SOURCES.forEach((s) => { counts[s] = 0; }); items.forEach((it) => { counts[it.source]++; });
    index = { items, postings, len, avg: len.reduce((a, b) => a + b, 0) / Math.max(1, len.length), builtAt: new Date().toISOString(), ms: Date.now() - t, counts, terms: postings.size };
    log.info('AI knowledge base indexed: ' + items.length + ' item(s), ' + postings.size + ' term(s) in ' + index.ms + ' ms');
    return index;
  })();
  try { return await building; } finally { building = null; }
}

async function current(app) {
  if (!index || Date.now() - Date.parse(index.builtAt) > MAX_AGE_MS) await build(app);
  return index;
}

// Marks the index old (a document was approved or withdrawn): it is built again at the next search.
function invalidate() { index = null; }

async function search(q, user, opts) {
  const o = opts || {};
  const ix = await current(o.app);
  const terms = Array.from(new Set(tokens(q)));
  if (!terms.length) return [];
  const N = ix.items.length; const k1 = 1.2; const b = 0.75;
  const score = new Map();
  terms.forEach((w) => {
    const p = ix.postings.get(w); if (!p) return;
    const idf = Math.log(1 + (N - p.length + 0.5) / (p.length + 0.5));
    p.forEach(([i, tf]) => { score.set(i, (score.get(i) || 0) + idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * ix.len[i] / ix.avg))); });
  });
  const sources = Array.isArray(o.sources) && o.sources.length ? o.sources : SOURCES;
  const auth = require('../security/auth');
  const documents = require('../resources/documents');
  const ranked = Array.from(score.entries()).sort((a, c) => c[1] - a[1]);
  const out = [];
  for (const [i, s] of ranked) {
    if (out.length >= (o.limit || 8)) break;
    const it = ix.items[i];
    if (sources.indexOf(it.source) < 0) continue;
    if (it.perm && !auth.can(user, it.perm)) continue;
    if (it.docId && !(await documents.get(it.docId, user.username).then(() => true, () => false))) continue;
    out.push({ source: it.source, ref: it.ref, title: it.title, text: it.text, score: Math.round(s * 100) / 100 });
  }
  return out;
}

function status() {
  return index ? { builtAt: index.builtAt, ms: index.ms, items: index.items.length, terms: index.terms, counts: index.counts, sources: SOURCES } : { builtAt: null, items: 0, counts: null, sources: SOURCES };
}

// The system message that gives the model the passages found for a question (numbered, to be cited as [1], [2]).
function context(hits) {
  if (!hits.length) return null;
  return 'Passages from the local knowledge base of this Eagle IIMS installation (cite them as [n] when you use them; say so when they do not answer the question):\n' +
    hits.map((h, i) => '[' + (i + 1) + '] ' + h.title + ' (' + h.source + '): ' + h.text).join('\n');
}

module.exports = { SOURCES, build, search, status, invalidate, context, tokens };
