'use strict';
// Package extensions (Odoo-style inheritance): a package changes a resource that another package owns, without
// copying it. contents.extensions = [{ kind, code, description, ops: [op] }], op = { op, at, value }:
//   append | prepend           add value to the end / start of the list at `at` (value may be a list of items)
//   insertBefore | insertAfter  add value next to the list item `at` names
//   merge                       copy the fields of value (an object) onto the object at `at`
//   replace                     put value in place of the object at `at`
//   remove                      take the list item `at` names out (not in data models: their tables keep the data)
// `at` is a path: segments separated by "/", a segment is a field name, or a list item chosen by its fields:
//   tables[name=animal]/columns        screens[id=home]        menu[label=Reports]/screens
// A list item selector must match exactly one item. An empty path means the resource content itself.
//
// The resource keeps its own content (business_resources.base_content, the one the IDE edits and its package
// upgrades) and every reader sees the result with the extensions applied (business_resources.content). Extensions
// apply in dependency order: a package's extensions come after those of the packages it depends on.
const OPS = ['append', 'prepend', 'insertBefore', 'insertAfter', 'merge', 'replace', 'remove'];
const LIST_OPS = ['append', 'prepend'];
const ITEM_OPS = ['insertBefore', 'insertAfter', 'remove'];
const SEG_RE = /^([A-Za-z_][A-Za-z0-9_]*)(?:\[([A-Za-z_][A-Za-z0-9_]*)=([^\]]*)\])?$/;

function parsePath(at) {
  if (at === undefined || at === null || at === '') return [];
  if (typeof at !== 'string') throw new Error('path must be text');
  return at.split('/').map((s) => {
    const m = SEG_RE.exec(s.trim());
    if (!m) throw new Error('"' + s + '" is not a valid path segment (use field or list[field=value])');
    return m[2] ? { field: m[1], key: m[2], value: m[3] } : { field: m[1] };
  });
}

// The syntax of one extension, without the resource it changes.
function validateEntry(x, kinds) {
  const errors = [];
  const name = (x && x.kind) + ' ' + (x && x.code);
  if (!x || typeof x !== 'object') return ['An extension must be an object'];
  if (kinds.indexOf(x.kind) < 0) errors.push('Extension of ' + name + ': unknown resource kind');
  if (!/^[A-Za-z][A-Za-z0-9_.-]{0,99}$/.test(x.code || '')) errors.push('Extension of ' + name + ': invalid resource code');
  if (!Array.isArray(x.ops) || !x.ops.length) errors.push('Extension of ' + name + ': ops must be a non-empty list');
  (Array.isArray(x.ops) ? x.ops : []).forEach((o, i) => {
    const w = 'Extension of ' + name + ', step ' + (i + 1) + ': ';
    if (!o || OPS.indexOf(o.op) < 0) { errors.push(w + 'op must be one of ' + OPS.join(', ')); return; }
    let segs;
    try { segs = parsePath(o.at); } catch (e) { errors.push(w + e.message); return; }
    if (ITEM_OPS.indexOf(o.op) >= 0 && !(segs.length && segs[segs.length - 1].key)) errors.push(w + o.op + ' needs a path that ends with a list item, e.g. columns[name=x]');
    if (o.op === 'remove' && x.kind === 'datamodel') errors.push(w + 'remove is not allowed in data models (tables and columns keep their data); add or change instead');
    if (o.op !== 'remove' && o.value === undefined) errors.push(w + 'value is missing');
    if ((o.op === 'merge' || o.op === 'replace') && (!o.value || typeof o.value !== 'object' || Array.isArray(o.value))) errors.push(w + o.op + ' needs an object value');
  });
  return errors;
}

const clone = (v) => JSON.parse(JSON.stringify(v));
const sameKey = (item, seg) => item && typeof item === 'object' && item[seg.key] !== undefined && String(item[seg.key]) === seg.value;
const show = (segs) => segs.map((s) => s.field + (s.key ? '[' + s.key + '=' + s.value + ']' : '')).join('/') || '(content)';

// Walks the path. Returns { parent, list, index, value } for the last segment.
function locate(root, segs) {
  let cur = root;
  let last = { value: root };
  segs.forEach((s, n) => {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) throw new Error(show(segs.slice(0, n)) + ' is not an object');
    const v = cur[s.field];
    if (!s.key) { last = { parent: cur, field: s.field, value: v }; cur = v; return; }
    if (!Array.isArray(v)) throw new Error(show(segs.slice(0, n + 1)) + ': ' + s.field + ' is not a list');
    const hits = [];
    v.forEach((it, i) => { if (sameKey(it, s)) hits.push(i); });
    if (hits.length !== 1) throw new Error(show(segs.slice(0, n + 1)) + (hits.length ? ' matches ' + hits.length + ' items' : ' was not found'));
    last = { list: v, index: hits[0], value: v[hits[0]] };
    cur = v[hits[0]];
  });
  return last;
}

function applyOp(content, o) {
  const segs = parsePath(o.at);
  const value = o.value === undefined ? undefined : clone(o.value);
  const items = Array.isArray(value) ? value : [value];
  if (LIST_OPS.indexOf(o.op) >= 0) {
    const t = locate(content, segs);
    let list = t.value;
    if (list === undefined && t.parent) { list = []; t.parent[t.field] = list; }
    if (!Array.isArray(list)) throw new Error(show(segs) + ' is not a list');
    if (o.op === 'append') list.push.apply(list, items); else list.unshift.apply(list, items);
    return;
  }
  const t = locate(content, segs);
  if (o.op === 'insertBefore' || o.op === 'insertAfter') { t.list.splice.apply(t.list, [t.index + (o.op === 'insertAfter' ? 1 : 0), 0].concat(items)); return; }
  if (o.op === 'remove') { t.list.splice(t.index, 1); return; }
  if (!t.value || typeof t.value !== 'object' || Array.isArray(t.value)) throw new Error(show(segs) + ' is not an object');
  if (o.op === 'merge') { Object.assign(t.value, value); return; }
  // replace: the object keeps its place.
  Object.keys(t.value).forEach((k) => { delete t.value[k]; });
  Object.assign(t.value, value);
}

// base: the resource's own content; list: [{ packageName, ops }] in dependency order. Throws with the step that failed.
function applyAll(base, list) {
  const out = clone(base || {});
  list.forEach((x) => (x.ops || []).forEach((o, i) => {
    try { applyOp(out, o); } catch (e) { throw new Error((x.packageName ? 'Package ' + x.packageName + ', ' : '') + 'step ' + (i + 1) + ' (' + o.op + ' ' + (o.at || '(content)') + '): ' + e.message); }
  }));
  return out;
}

// Installed package names in dependency order (a package after everything it depends on; ties by name).
function dependencyOrder(pkgs) {
  const byName = new Map(pkgs.map((p) => [p.name, p]));
  const out = []; const state = new Map();
  const visit = (name) => {
    if (state.get(name) === 2 || !byName.has(name)) return;
    if (state.get(name) === 1) return; // a cycle cannot be installed; keep going
    state.set(name, 1);
    Object.keys(byName.get(name).dependencies || {}).sort().forEach(visit);
    state.set(name, 2); out.push(name);
  };
  Array.from(byName.keys()).sort().forEach(visit);
  return out;
}

module.exports = { OPS, parsePath, validateEntry, applyOp, applyAll, dependencyOrder };
