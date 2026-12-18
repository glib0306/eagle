'use strict';
// Server plugins (resource kind "plugin", NocoBase-style extensibility): a plugin adds handlers that Simple Business
// Activities, workflows, scripts (eagle.call through an activity) and packages use like the built-in ones.
// A handler is JavaScript run by the Business Script sandbox (isolated worker, timeout, memory limit, eagle.* API),
// with the permissions of the user it runs for plus the grants of the activity around it: a plugin never gives
// anyone more rights. Plugins are registered at start and again whenever one is saved, installed or removed.
//
// content: {
//   prefix: 'acme',                       handler names are <prefix>.<name>; a prefix belongs to one plugin
//   description,
//   handlers: [{ name: 'acme.label', description, domain: common|erp|mes|cps, permission?, timeoutMs?,
//                inputs: [{ name, type, required, default, description }], source }]
// }
const db = require('../core/db');
const handlers = require('../ecu/handlers');
const scriptRunner = require('../ecu/script-runner');
const log = require('../core/logger').child('Plugins');

const PREFIX_RE = /^[a-z][a-z0-9_]{1,31}$/;
const NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const ARG_TYPES = ['string', 'number', 'integer', 'boolean', 'date', 'object', 'array', 'any'];
const DOMAINS = ['common', 'erp', 'mes', 'cps'];
const PERM_RE = /^[a-z][a-z0-9_.-]{1,99}$/;
const isObj = (o) => o && typeof o === 'object' && !Array.isArray(o);

// Prefixes of the built-in handlers (common, data, cps, ...): no plugin may use them.
let builtin = null;
function builtinPrefixes() {
  if (!builtin) builtin = new Set(handlers.list().filter((h) => !handlers.get(h.name).plugin).map((h) => h.name.split('.')[0]));
  return builtin;
}

function validate(c) {
  const errors = [];
  if (!isObj(c)) return ['A plugin is an object'];
  if (!PREFIX_RE.test(c.prefix || '')) errors.push('Prefix must be 2-32 lowercase letters, digits or _ (handler names start with it)');
  else if (builtinPrefixes().has(c.prefix)) errors.push('Prefix ' + c.prefix + ' belongs to the built-in handlers');
  if (!Array.isArray(c.handlers) || !c.handlers.length) { errors.push('A plugin has at least one handler'); return errors; }
  if (c.handlers.length > 100) errors.push('At most 100 handlers in a plugin');
  const seen = new Set();
  c.handlers.forEach((h, i) => {
    const w = 'Handler ' + (i + 1) + (h && h.name ? ' (' + h.name + ')' : '');
    if (!isObj(h)) { errors.push(w + ' is not an object'); return; }
    const parts = String(h.name || '').split('.');
    if (parts.length !== 2 || parts[0] !== c.prefix || !NAME_RE.test(parts[1])) errors.push(w + ': name must be ' + (c.prefix || '<prefix>') + '.<name>');
    else if (seen.has(h.name)) errors.push(w + ': duplicate name'); else seen.add(h.name);
    if (h.domain !== undefined && DOMAINS.indexOf(h.domain) < 0) errors.push(w + ': domain must be ' + DOMAINS.join(', '));
    if (h.permission !== undefined && h.permission !== null && h.permission !== '' && !PERM_RE.test(h.permission)) errors.push(w + ': permission is not a permission code');
    if (h.timeoutMs !== undefined && !(Number(h.timeoutMs) >= 100 && Number(h.timeoutMs) <= 3600000)) errors.push(w + ': timeoutMs must be 100 .. 3600000');
    const ins = h.inputs === undefined ? [] : h.inputs;
    if (!Array.isArray(ins)) errors.push(w + ': inputs must be a list');
    else {
      const names = new Set();
      ins.forEach((a, j) => {
        if (!isObj(a) || !NAME_RE.test(a.name || '')) { errors.push(w + ', input ' + (j + 1) + ': needs a name'); return; }
        if (names.has(a.name)) errors.push(w + ': duplicate input ' + a.name); names.add(a.name);
        if (a.type !== undefined && ARG_TYPES.indexOf(a.type) < 0) errors.push(w + ', input ' + a.name + ': type must be ' + ARG_TYPES.join(', '));
      });
    }
    const v = scriptRunner.validate(h.source);
    if (!v.ok) errors.push(w + ': ' + v.error);
  });
  return errors;
}

function unregisterAll() { handlers.list().forEach((h) => { const x = handlers.get(h.name); if (x && x.plugin) handlers.unregister(h.name); }); }

// Registers every plugin's handlers (all plugins: they are server-wide like installed packages).
async function reload() {
  builtinPrefixes();
  const rows = await db.query("SELECT id, code, content FROM business_resources WHERE kind = 'plugin' ORDER BY id");
  unregisterAll();
  const owner = new Map();
  let n = 0;
  rows.forEach((r) => {
    const c = db.parse(r.content, {});
    const errors = validate(c);
    if (errors.length) { log.warn('Plugin ' + r.code + ' is not loaded: ' + errors[0]); return; }
    if (owner.has(c.prefix)) { log.warn('Plugin ' + r.code + ' is not loaded: prefix ' + c.prefix + ' belongs to ' + owner.get(c.prefix)); return; }
    owner.set(c.prefix, r.code);
    c.handlers.forEach((h) => {
      handlers.register(h.name, {
        plugin: r.code, domain: h.domain || 'common', description: h.description || 'Plugin ' + r.code, permission: h.permission || undefined,
        inputs: (h.inputs || []).map((a) => ({ name: a.name, type: a.type || 'any', required: !!a.required, default: a.default, description: a.description })),
        run: (input, ctx) => scriptRunner.run({ source: h.source, input, name: h.name, timeoutMs: h.timeoutMs ? Number(h.timeoutMs) : undefined }, ctx)
      });
      n++;
    });
  });
  return n;
}

// The plugin that already uses a prefix (another resource than `code`).
async function prefixOwner(prefix, code) {
  const rows = await db.query("SELECT code, content FROM business_resources WHERE kind = 'plugin' AND code <> ?", [code || '']);
  const r = rows.find((x) => db.parse(x.content, {}).prefix === prefix);
  return r ? r.code : null;
}

module.exports = { validate, reload, prefixOwner };
