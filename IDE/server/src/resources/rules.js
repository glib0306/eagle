'use strict';
// Table behaviour declared in a data model, enforced by resources/appdata.js on every write to an app_<name> table,
// whatever the path (applications, offline sync, scripts, data handlers, the IDE's data browser, package seeds):
//  formulas  column.formula: computed on every insert and update from the row; values sent for it are ignored
//  defaults  column.defaultExpr: computed at insert when no value is given (e.g. today(), user)
//  checks    table.checks [{ expr, message }]: every saved row must pass them
//  states    table.states { column, initial, states: [{ name, label, locked }], transitions: [{ name, label, from: [state
//            or '*'], to, permission, guard, message, set: { column: expr } }] }: the state column changes only through
//            transitions (checked, logged); rows in a locked state cannot be edited or deleted
//  ledger    table.ledger { amount, balance: { table, column, keys: [{ from, to }] }, nonNegative }: rows are postings that
//            are never changed or deleted (a correction is another posting); each posting adds its amount to the balance
//            row of its keys in the same transaction; nonNegative refuses a posting that would take a balance below zero.
//            The balance column can only be changed by postings.
//  rules     table.rules [{ name, on: insert|update|delete|transition, transition, when, actions }], actions:
//            insert { table, values } / update { table, key, values }  in the same transaction (all or nothing)
//            event { code, payload } / activity { code, input } / notify { to: ['role:x','user:x','column:x'], title, text }
//            after the change is saved; an activity runs as the user who applied the data model (like an event
//            trigger's owner); what they did is kept in datamodel_rule_runs
// Expressions use the server's grammar (ecu/expression.js). Their names are the row's columns, plus old (the row before an
// update or delete), user (who makes the change) and transition (in transition rules). Texts of notify take {{ expr }}.
const crypto = require('crypto');
const db = require('../core/db');
const expr = require('../ecu/expression');
const log = require('../core/logger').child('Rules');

const PREFIX = 'app_';
const NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;
const RULE_RE = /^[A-Za-z][A-Za-z0-9_ .-]{0,63}$/;
const CODE_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/;
const PERM_RE = /^[a-z][a-z0-9_]{1,31}\.[a-z][a-z0-9_.]{1,31}$/;
const NUM_MODEL = ['int', 'bigint', 'decimal', 'float'];
const NUM_SQL = ['int', 'bigint', 'tinyint', 'smallint', 'mediumint', 'decimal', 'double', 'float'];
const ON = ['insert', 'update', 'delete', 'transition'];
const ACTIONS = ['insert', 'update', 'event', 'activity', 'notify'];
const MAX_DEPTH = 4;
const EXTRA_NAMES = ['old', 'user', 'transition'];

function err(status, message) { return Object.assign(new Error(message), { status }); }
const physical = (name) => PREFIX + name;
const isObj = (o) => o && typeof o === 'object' && !Array.isArray(o);

// ---------------------------------------------------------------- validation (in data model terms)
function varsOf(n, out) {
  if (!n || typeof n !== 'object') return out;
  if (n.k === 'var') out.add(n.name);
  ['obj', 'key', 'e', 'l', 'r', 'c', 'a', 'b'].forEach((k) => { if (n[k]) varsOf(n[k], out); });
  (n.args || []).forEach((x) => varsOf(x, out));
  return out;
}
function checkExpr(src, names, where, errors) {
  if (typeof src !== 'string' || !src.trim()) { errors.push(where + ': the expression is empty'); return; }
  let ast;
  try { ast = expr.compile(src); } catch (e) { errors.push(where + ': ' + e.message); return; }
  varsOf(ast, new Set()).forEach((v) => { if (!names.has(v)) errors.push(where + ': unknown name ' + v); });
}
const TEMPLATE_RE = /\{\{([^}]*)\}\}/g;
function checkTemplate(s, names, where, errors) {
  if (s === undefined || s === null) return;
  if (typeof s !== 'string') { errors.push(where + ' must be a text'); return; }
  let m; TEMPLATE_RE.lastIndex = 0;
  while ((m = TEMPLATE_RE.exec(s))) checkExpr(m[1], names, where + ' {{' + m[1].trim() + '}}', errors);
}
function checkMap(map, names, where, errors, targetCols) {
  if (map === undefined) return;
  if (!isObj(map)) { errors.push(where + ' must map names to expressions'); return; }
  Object.keys(map).forEach((k) => {
    if (targetCols && !targetCols.has(k)) errors.push(where + ': ' + k + ' is not a column');
    checkExpr(String(map[k]), names, where + ' ' + k, errors);
  });
}
// Primary key or unique index made of exactly these columns.
function uniqueOn(t, cols) {
  const want = cols.slice().sort().join(',');
  const pk = (t.columns || []).filter((c) => c.primary).map((c) => c.name).sort().join(',');
  if (pk === want) return true;
  if (cols.length === 1 && (t.columns || []).some((c) => c.name === cols[0] && c.unique)) return true;
  return (t.indexes || []).some((ix) => ix.unique && ix.columns.slice().sort().join(',') === want);
}

// m: the model content (already valid as tables and relations); tables: Map name -> table.
function validate(m, tables, errors) {
  (m.tables || []).forEach((t) => {
    const w = 'Table ' + t.name;
    const cols = new Map((t.columns || []).map((c) => [c.name, c]));
    const names = new Set(Array.from(cols.keys()).concat(EXTRA_NAMES));
    const plain = new Set(Array.from(cols.keys()).concat(['user']));
    (t.columns || []).forEach((c) => {
      if (c.formula !== undefined) {
        if (c.primary || c.autoIncrement) errors.push(w + ' column ' + c.name + ': a key column cannot be a formula');
        if (c.defaultExpr !== undefined) errors.push(w + ' column ' + c.name + ': a formula column has no default');
        checkExpr(c.formula, new Set(Array.from(cols.keys()).filter((x) => x !== c.name).concat(['user'])), w + ' formula ' + c.name, errors);
      }
      if (c.defaultExpr !== undefined) checkExpr(c.defaultExpr, plain, w + ' default of ' + c.name, errors);
    });
    if (t.checks !== undefined) {
      if (!Array.isArray(t.checks)) errors.push(w + ': checks must be a list');
      else t.checks.forEach((k, i) => { checkExpr(k && k.expr, plain, w + ' check #' + (i + 1), errors); if (k && k.message !== undefined && typeof k.message !== 'string') errors.push(w + ' check #' + (i + 1) + ': message must be a text'); });
    }
    const s = t.states;
    let stateNames = new Set(); const transitions = new Set();
    if (s !== undefined) {
      const sw = w + ' states';
      const sc = s && cols.get(s.column);
      if (!isObj(s) || !sc) errors.push(sw + ': column must be a column of the table');
      else {
        if (sc.type !== 'varchar') errors.push(sw + ': ' + sc.name + ' must be a varchar column');
        if (sc.formula !== undefined || sc.primary) errors.push(sw + ': ' + sc.name + ' cannot be a formula or a key');
        if (!Array.isArray(s.states) || !s.states.length) errors.push(sw + ' needs at least one state');
        (Array.isArray(s.states) ? s.states : []).forEach((x) => {
          if (!x || !NAME_RE.test(x.name || '')) { errors.push(sw + ': state name ' + (x && x.name) + ' must be lower case (a-z, 0-9, _)'); return; }
          if (stateNames.has(x.name)) errors.push(sw + ': duplicate state ' + x.name);
          if (x.name.length > (sc.length || 255)) errors.push(sw + ': state ' + x.name + ' is longer than ' + sc.name);
          stateNames.add(x.name);
        });
        if (!stateNames.has(s.initial)) errors.push(sw + ': the initial state must be one of the states');
        if (!Array.isArray(s.transitions)) errors.push(sw + ': transitions must be a list');
        (Array.isArray(s.transitions) ? s.transitions : []).forEach((x) => {
          const tw = sw + ' transition ' + (x && x.name);
          if (!x || !NAME_RE.test(x.name || '')) { errors.push(sw + ': transition name ' + (x && x.name) + ' must be lower case (a-z, 0-9, _)'); return; }
          if (transitions.has(x.name)) errors.push(sw + ': duplicate transition ' + x.name);
          transitions.add(x.name);
          if (!Array.isArray(x.from) || !x.from.length || x.from.some((f) => f !== '*' && !stateNames.has(f))) errors.push(tw + ': from must list states (or *)');
          if (!stateNames.has(x.to)) errors.push(tw + ': to must be a state');
          if (x.permission !== undefined && x.permission !== null && x.permission !== '' && !PERM_RE.test(x.permission)) errors.push(tw + ': permission ' + x.permission + ' is not a permission code');
          if (x.guard !== undefined && x.guard !== '') checkExpr(x.guard, new Set(Array.from(cols.keys()).concat(['user'])), tw + ' guard', errors);
          checkMap(x.set, new Set(Array.from(cols.keys()).concat(['user'])), tw + ' set', errors, new Set(Array.from(cols.keys()).filter((c) => c !== s.column && !cols.get(c).primary && cols.get(c).formula === undefined)));
        });
      }
    }
    const L = t.ledger;
    if (L !== undefined) {
      const lw = w + ' ledger';
      const amount = isObj(L) && cols.get(L.amount);
      const bal = isObj(L) && isObj(L.balance) && tables.get(L.balance.table);
      if (!amount || NUM_MODEL.indexOf(amount.type) < 0) errors.push(lw + ': amount must be a number column of the table');
      if (s !== undefined) errors.push(lw + ': a ledger table cannot have states (its rows never change)');
      if (!bal || bal.name === t.name) errors.push(lw + ': balance table must be another table of the model');
      else {
        const bc = (bal.columns || []).find((c) => c.name === L.balance.column);
        if (!bc || NUM_MODEL.indexOf(bc.type) < 0) errors.push(lw + ': balance column must be a number column of ' + bal.name);
        else if (bc.formula !== undefined) errors.push(lw + ': ' + bal.name + '.' + bc.name + ' cannot be a formula');
        const keys = Array.isArray(L.balance.keys) ? L.balance.keys : [];
        if (!keys.length) errors.push(lw + ': keys must map columns of ' + t.name + ' to columns of ' + bal.name);
        keys.forEach((k) => {
          if (!k || !cols.has(k.from)) errors.push(lw + ': key ' + (k && k.from) + ' is not a column of ' + t.name);
          if (!k || !(bal.columns || []).some((c) => c.name === k.to)) errors.push(lw + ': key ' + (k && k.to) + ' is not a column of ' + bal.name);
        });
        if (keys.length && !uniqueOn(bal, keys.map((k) => k && k.to))) errors.push(lw + ': ' + bal.name + ' needs a primary key or unique index on ' + keys.map((k) => k && k.to).join(', '));
      }
      if (L.nonNegative !== undefined && typeof L.nonNegative !== 'boolean') errors.push(lw + ': nonNegative is true or false');
    }
    if (t.rules !== undefined) {
      if (!Array.isArray(t.rules)) { errors.push(w + ': rules must be a list'); return; }
      const seen = new Set();
      t.rules.forEach((r, i) => {
        const rw = w + ' rule ' + (r && r.name ? r.name : '#' + (i + 1));
        if (!r || !RULE_RE.test(r.name || '')) { errors.push(rw + ': name must start with a letter (letters, digits, space, _ . -)'); return; }
        if (seen.has(r.name)) errors.push(w + ': duplicate rule ' + r.name);
        seen.add(r.name);
        if (ON.indexOf(r.on) < 0) errors.push(rw + ': on must be one of ' + ON.join(', '));
        if (r.on === 'transition' && s === undefined) errors.push(rw + ': the table has no states');
        if (r.transition !== undefined && r.transition !== '' && !transitions.has(r.transition)) errors.push(rw + ': unknown transition ' + r.transition);
        if (r.when !== undefined && r.when !== '') checkExpr(r.when, names, rw + ' when', errors);
        if (!Array.isArray(r.actions) || !r.actions.length || r.actions.length > 10) { errors.push(rw + ' needs 1-10 actions'); return; }
        r.actions.forEach((a, j) => {
          const aw = rw + ' action #' + (j + 1);
          if (!a || ACTIONS.indexOf(a.type) < 0) { errors.push(aw + ': type must be one of ' + ACTIONS.join(', ')); return; }
          if (a.type === 'insert' || a.type === 'update') {
            const tt = tables.get(a.table);
            if (!tt) { errors.push(aw + ': ' + a.table + ' is not a table of the model'); return; }
            const tcols = new Set((tt.columns || []).map((c) => c.name));
            checkMap(a.values, names, aw + ' values', errors, tcols);
            if (a.type === 'update') {
              const pk = (tt.columns || []).filter((c) => c.primary).map((c) => c.name);
              if (!isObj(a.key) || pk.some((k) => a.key[k] === undefined)) errors.push(aw + ': key must give ' + pk.join(', '));
              else checkMap(a.key, names, aw + ' key', errors, tcols);
            }
          } else if (a.type === 'event' || a.type === 'activity') {
            if (!CODE_RE.test(a.code || '')) errors.push(aw + ': code is missing');
            checkMap(a.type === 'event' ? a.payload : a.input, names, aw + (a.type === 'event' ? ' payload' : ' input'), errors);
          } else {
            const to = Array.isArray(a.to) ? a.to : [];
            if (!to.length) errors.push(aw + ': to must list recipients (role:<code>, user:<name> or column:<column>)');
            to.forEach((x) => {
              const m2 = /^(role|user|column):(.+)$/.exec(String(x));
              if (!m2) errors.push(aw + ': recipient ' + x + ' must be role:<code>, user:<name> or column:<column>');
              else if (m2[1] === 'column' && !cols.has(m2[2])) errors.push(aw + ': ' + m2[2] + ' is not a column');
            });
            if (typeof a.title !== 'string' || !a.title.trim()) errors.push(aw + ': title is missing');
            checkTemplate(a.title, names, aw + ' title', errors);
            checkTemplate(a.text, names, aw + ' text', errors);
          }
        });
      });
    }
  });
}

// ---------------------------------------------------------------- what is stored per table
function behaviourOf(t) {
  const b = {};
  const f = {}; const d = {};
  (t.columns || []).forEach((c) => { if (c.formula !== undefined) f[c.name] = c.formula; if (c.defaultExpr !== undefined) d[c.name] = c.defaultExpr; });
  if (Object.keys(f).length) b.formulas = f;
  if (Object.keys(d).length) b.defaults = d;
  if (Array.isArray(t.checks) && t.checks.length) b.checks = t.checks.map((k) => ({ expr: k.expr, message: k.message || '' }));
  if (t.states) b.states = { column: t.states.column, initial: t.states.initial, states: t.states.states.map((x) => ({ name: x.name, label: x.label || '', locked: !!x.locked })),
    transitions: (t.states.transitions || []).map((x) => ({ name: x.name, label: x.label || '', from: x.from, to: x.to, permission: x.permission || null, guard: x.guard || null, message: x.message || null, set: x.set || null })) };
  if (t.ledger) b.ledger = { amount: t.ledger.amount, balance: { table: t.ledger.balance.table, column: t.ledger.balance.column, keys: t.ledger.balance.keys.map((k) => ({ from: k.from, to: k.to })) }, nonNegative: !!t.ledger.nonNegative };
  if (Array.isArray(t.rules) && t.rules.length) b.rules = t.rules;
  return Object.keys(b).length ? b : null;
}
const sha = (b) => crypto.createHash('sha256').update(JSON.stringify(b)).digest('hex');

// What applying the model changes: [{ table (physical), behaviour or null, sha, change }].
async function plan(content) {
  const stored = new Map((await db.query('SELECT table_name, sha256 FROM datamodel_rules')).map((r) => [r.table_name, r.sha256]));
  const out = [];
  (content.tables || []).forEach((t) => {
    const name = physical(t.name);
    const b = behaviourOf(t);
    const old = stored.get(name);
    if (b) { const h = sha(b); if (old !== h) out.push({ table: name, behaviour: b, sha: h, change: old ? 'rules changed' : 'rules added' }); }
    else if (old) out.push({ table: name, behaviour: null, sha: null, change: 'rules removed' });
  });
  return out;
}
async function save(entries, opts, tx) {
  const o = opts || {};
  for (const e of entries) {
    if (e.behaviour) await (tx || db).query('INSERT INTO datamodel_rules (table_name, model_code, rules, sha256, owner_user_id, applied_at) VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(3)) ' +
      'ON DUPLICATE KEY UPDATE model_code = VALUES(model_code), rules = VALUES(rules), sha256 = VALUES(sha256), owner_user_id = VALUES(owner_user_id), applied_at = VALUES(applied_at)',
    [e.table, o.model || null, JSON.stringify(e.behaviour), e.sha, o.owner || null]);
    else await (tx || db).query('DELETE FROM datamodel_rules WHERE table_name = ?', [e.table]);
  }
  invalidate();
}

// ---------------------------------------------------------------- what the server enforces (cached)
let cache = null;
function invalidate() { cache = null; }
async function load() {
  if (cache) return cache;
  const m = new Map();
  const entry = (name) => { if (!m.has(name)) m.set(name, { table: name, b: {}, owner: null, protect: {} }); return m.get(name); };
  for (const r of await db.query('SELECT table_name, rules, owner_user_id FROM datamodel_rules')) {
    const e = entry(r.table_name);
    e.b = db.parse(r.rules, {}) || {}; e.owner = r.owner_user_id;
  }
  // A balance column belongs to its ledger: only postings change it.
  Array.from(m.values()).forEach((e) => { if (e.b.ledger) entry(physical(e.b.ledger.balance.table)).protect[e.b.ledger.balance.column] = e.table.slice(PREFIX.length); });
  cache = m;
  return m;
}
async function of(table) { return (await load()).get(table) || null; }

// The row as expression variables: numbers as numbers, dates as 'YYYY-MM-DD' / ISO texts.
function plainValue(c, v) {
  if (v === undefined || v === null) return null;
  if (v instanceof Date) return c && c.type === 'date' ? v.toISOString().slice(0, 10) : v.toISOString();
  if (c && NUM_SQL.indexOf(c.type) >= 0 && typeof v !== 'number' && v !== '') { const n = Number(v); return isFinite(n) ? n : v; }
  return v;
}
function scope(t, row, extra) {
  const s = {};
  t.columns.forEach((c) => { s[c.name] = plainValue(c, row ? row[c.name] : null); });
  return Object.assign(s, extra || {});
}
function evaluate(src, sc, what) {
  try { return expr.evaluate(src, sc); } catch (e) { throw err(400, what + ': ' + e.message); }
}
function mapValues(map, sc, what) {
  const out = {};
  Object.keys(map || {}).forEach((k) => { out[k] = evaluate(String(map[k]), sc, what + ' ' + k); });
  return out;
}
function template(s, sc, what) {
  return String(s || '').replace(TEMPLATE_RE, (m, e) => { const v = evaluate(e, sc, what); return v === null || v === undefined ? '' : String(v); });
}

// What a screen needs to know: computed and protected columns, states and the transitions this user may use.
function publicView(e, can) {
  if (!e) return null;
  const b = e.b || {};
  const out = { formulas: Object.keys(b.formulas || {}), protected: Object.keys(e.protect || {}), ledger: !!b.ledger };
  if (b.states) {
    out.states = { column: b.states.column, initial: b.states.initial, states: b.states.states,
      transitions: b.states.transitions.map((x) => ({ name: x.name, label: x.label, from: x.from, to: x.to, allowed: !x.permission || !!(can && can(x.permission)) })) };
  }
  return out.formulas.length || out.protected.length || out.ledger || out.states ? out : null;
}

// ---------------------------------------------------------------- after the change is saved
async function record(table, rule, action, key, status, detail) {
  try {
    await db.query('INSERT INTO datamodel_rule_runs (table_name, rule_name, action, row_key, status, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3))',
      [table, String(rule).slice(0, 64), action, key ? JSON.stringify(key).slice(0, 255) : null, status, detail ? String(detail).slice(0, 1000) : null]);
  } catch (e) { log.error('Could not record a rule run', e); }
}
async function recipients(list, sc) {
  const ids = new Set();
  for (const x of list || []) {
    const m = /^(role|user|column):(.+)$/.exec(String(x));
    if (!m) continue;
    if (m[1] === 'role') (await require('../terminal/messages').usersWithRole(m[2])).forEach((id) => ids.add(id));
    else {
      const name = m[1] === 'user' ? m[2] : sc[m[2]];
      if (!name) continue;
      const u = await db.one('SELECT id FROM users WHERE username = ? AND is_active = 1', [String(name)]);
      if (u) ids.add(u.id);
    }
  }
  return Array.from(ids);
}
// One action of a rule, prepared while the change was being made (values taken from the row at that moment).
function afterAction(e, rule, a, sc, key) {
  const table = e.table.slice(PREFIX.length);
  if (a.type === 'event') {
    const payload = mapValues(a.payload, sc, 'Rule ' + rule.name + ' payload');
    return async () => {
      const r = await require('../ecu/events').publish(a.code, payload, { source: 'rule:' + table });
      return 'event ' + a.code + ' published' + (r.triggered ? ', ' + r.triggered + ' trigger(s)' : '');
    };
  }
  if (a.type === 'activity') {
    const input = mapValues(a.input, sc, 'Rule ' + rule.name + ' input');
    return async () => {
      const owner = e.owner ? await require('../security/auth').loadUser(e.owner) : null;
      if (!owner || !owner.active) throw new Error('the user who applied the data model is no longer active');
      const x = await require('../ecu/ecu').submit({ type: 'activity', target: a.code, input, triggerType: 'rule', depth: 1 }, owner);
      return 'activity ' + a.code + ' started (execution ' + x.id + ')';
    };
  }
  // notify
  const title = template(a.title, sc, 'Rule ' + rule.name + ' title');
  const body = a.text ? template(a.text, sc, 'Rule ' + rule.name + ' text') : null;
  return async () => {
    const ids = await recipients(a.to, sc);
    const n = await require('../terminal/messages').send(ids, { category: 'notice', title, body, data: { table, key }, sender: 'rules' });
    return n + ' message(s): ' + title;
  };
}
async function runAfter(list) {
  for (const x of list || []) {
    try { const detail = await x.run(); await record(x.table, x.rule, x.action, x.key, 'ok', detail); }
    catch (e) { log.warn('Rule "' + x.rule + '" on ' + x.table + ' (' + x.action + ') failed: ' + e.message); await record(x.table, x.rule, x.action, x.key, 'failed', e.message); }
  }
}

module.exports = { validate, behaviourOf, plan, save, invalidate, of, load, scope, evaluate, mapValues, plainValue, publicView, afterAction, runAfter, MAX_DEPTH, ON, ACTIONS, NUM_SQL };
