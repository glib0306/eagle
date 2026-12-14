'use strict';
// What end users look at besides tables and forms: map data layers, 3D scenes and the views users make themselves in an
// application (self-service dashboards, reports and maps). Validation only: everything reads business data through the
// application's own query API, so nothing here can reach a table the application does not let its user read.
//
// Map data layer (map resource content.dataLayers, and user map views):
//   { id, name, table, lat, lng, label?, filters?: [{ column, op, value }], color?, colorBy?, colors?: { value: '#rrggbb' },
//     popup?: [column], limit? }
// Scene (resource kind "scene", screen type "scene"):
//   { title, background?, grid?: { size, step }, camera?: { yaw, pitch, distance, target: [x, y, z] }, refreshSec?,
//     objects: [{ id, type: box|cylinder|sphere|floor|label, name, x, y, z, w, h, d, rotY?, color?, opacity?, text?,
//       bind?: { table, key: { column: value } | filters, column, label?, unit? },
//       thresholds?: [{ min, color }], showValue? }] }
//   x/z lie on the floor, y is up; sizes in metres. A bound object shows the value of one column of one row (or an
//   aggregate) and takes the colour of the highest threshold the value reaches.
// User view (rt_user_views): kind report | dashboard | map
//   report     the report resource format: { title, source: { table, fields, filters, groupBy, aggregates, orderBy, desc,
//              limit }, columns?, totals?, group?, chart? }
//   dashboard  { title, refreshSec?, tiles: [{ id, type: kpi|chart|table, title, table, agg, yField?, xField?, chart?,
//              color?, filters?, columns?, span: 1-4, limit? }] }
//   map        { title, center?, zoom?, layers: [data layer] }
const ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const TABLE_RE = /^[a-z][a-z0-9_]{0,59}$/;
const COL_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const OPS = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'like', 'in', 'nin', 'between', 'null', 'notnull'];
const AGGS = ['count', 'sum', 'avg', 'min', 'max'];
const OBJECT_TYPES = ['box', 'cylinder', 'sphere', 'floor', 'label'];
const TILE_TYPES = ['kpi', 'chart', 'table'];
const CHARTS = ['bar', 'line', 'pie'];
const VIEW_KINDS = ['report', 'dashboard', 'map'];
const MAX_OBJECTS = 2000;

const isObj = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
const num = (v) => typeof v === 'number' && isFinite(v);

function checkFilters(f, w, errors, tables) {
  if (f === undefined) return;
  if (!Array.isArray(f)) { errors.push(w + ': filters must be a list'); return; }
  f.forEach((x, i) => {
    if (!isObj(x) || !COL_RE.test(x.column || '')) errors.push(w + ' filter #' + (i + 1) + ': choose a column');
    else if (x.op !== undefined && OPS.indexOf(x.op) < 0) errors.push(w + ' filter #' + (i + 1) + ': op must be one of ' + OPS.join(', '));
  });
  return tables;
}
function checkColor(c, w, errors) { if (c !== undefined && c !== '' && !COLOR_RE.test(String(c))) errors.push(w + ': colour must look like #1f6fb2'); }

// Tables a definition reads (to check them against what an application may read).
function tablesOfLayers(layers) { return (Array.isArray(layers) ? layers : []).filter(isObj).map((l) => l.table).filter(Boolean); }

function validateLayers(layers, w, errors) {
  if (layers === undefined) return;
  if (!Array.isArray(layers)) { errors.push(w + ': data layers must be a list'); return; }
  if (layers.length > 20) errors.push(w + ': at most 20 data layers');
  const ids = new Set();
  layers.forEach((l, i) => {
    const lw = w + ' layer ' + (l && l.name ? l.name : '#' + (i + 1));
    if (!isObj(l)) { errors.push(lw + ' is invalid'); return; }
    if (!ID_RE.test(l.id || '')) errors.push(lw + ': id must start with a letter');
    else if (ids.has(l.id)) errors.push(lw + ': duplicate id ' + l.id);
    ids.add(l.id);
    if (!TABLE_RE.test(l.table || '')) errors.push(lw + ': choose a table');
    if (!COL_RE.test(l.lat || '') || !COL_RE.test(l.lng || '')) errors.push(lw + ': choose the latitude and longitude columns');
    ['label', 'colorBy'].forEach((k) => { if (l[k] !== undefined && l[k] !== '' && !COL_RE.test(l[k])) errors.push(lw + ': ' + k + ' must be a column'); });
    if (l.popup !== undefined && !(Array.isArray(l.popup) && l.popup.every((c) => COL_RE.test(c || '')))) errors.push(lw + ': popup must list columns');
    checkColor(l.color, lw, errors);
    if (l.colors !== undefined) {
      if (!isObj(l.colors)) errors.push(lw + ': colors must map values to colours');
      else Object.keys(l.colors).forEach((k) => checkColor(l.colors[k], lw + ' colour of ' + k, errors));
    }
    if (l.limit !== undefined && !(Number.isInteger(l.limit) && l.limit >= 1 && l.limit <= 5000)) errors.push(lw + ': limit must be 1-5000');
    checkFilters(l.filters, lw, errors);
  });
}

function validateScene(c) {
  const errors = [];
  if (!Array.isArray(c.objects)) return ['The scene needs a list of objects'];
  if (c.objects.length > MAX_OBJECTS) errors.push('At most ' + MAX_OBJECTS + ' objects');
  checkColor(c.background, 'Background', errors);
  if (c.refreshSec !== undefined && !(num(c.refreshSec) && c.refreshSec >= 2 && c.refreshSec <= 3600)) errors.push('Refresh must be 2-3600 seconds');
  if (c.camera !== undefined) {
    const k = c.camera;
    if (!isObj(k)) errors.push('camera must be an object');
    else {
      ['yaw', 'pitch', 'distance'].forEach((x) => { if (k[x] !== undefined && !num(k[x])) errors.push('camera ' + x + ' must be a number'); });
      if (k.target !== undefined && !(Array.isArray(k.target) && k.target.length === 3 && k.target.every(num))) errors.push('camera target must be [x, y, z]');
    }
  }
  const ids = new Set();
  c.objects.forEach((o, i) => {
    const w = 'Object ' + (o && o.name ? o.name : '#' + (i + 1));
    if (!isObj(o)) { errors.push(w + ' is invalid'); return; }
    if (!ID_RE.test(o.id || '')) errors.push(w + ': id must start with a letter');
    else if (ids.has(o.id)) errors.push(w + ': duplicate id ' + o.id);
    ids.add(o.id);
    if (OBJECT_TYPES.indexOf(o.type) < 0) errors.push(w + ': type must be one of ' + OBJECT_TYPES.join(', '));
    ['x', 'y', 'z', 'rotY'].forEach((k) => { if (o[k] !== undefined && !num(o[k])) errors.push(w + ': ' + k + ' must be a number'); });
    ['w', 'h', 'd'].forEach((k) => { if (o[k] !== undefined && !(num(o[k]) && o[k] > 0 && o[k] <= 100000)) errors.push(w + ': ' + k + ' must be a size above 0'); });
    if (o.opacity !== undefined && !(num(o.opacity) && o.opacity >= 0.05 && o.opacity <= 1)) errors.push(w + ': opacity must be 0.05-1');
    checkColor(o.color, w, errors);
    if (o.bind !== undefined) {
      const b = o.bind;
      if (!isObj(b) || !TABLE_RE.test(b.table || '') || !COL_RE.test(b.column || '')) errors.push(w + ': a data binding needs a table and a column');
      else {
        if (b.key !== undefined && !(isObj(b.key) && Object.keys(b.key).every((k) => COL_RE.test(k)))) errors.push(w + ': key must map columns to values');
        if (b.agg !== undefined && AGGS.indexOf(b.agg) < 0) errors.push(w + ': agg must be one of ' + AGGS.join(', '));
        checkFilters(b.filters, w, errors);
      }
    }
    if (o.thresholds !== undefined) {
      if (!Array.isArray(o.thresholds)) errors.push(w + ': thresholds must be a list');
      else o.thresholds.forEach((t, j) => { if (!isObj(t) || !num(t.min)) errors.push(w + ' threshold #' + (j + 1) + ': min must be a number'); else checkColor(t.color, w + ' threshold #' + (j + 1), errors); });
    }
  });
  return errors;
}
function tablesOfScene(c) { return (c && Array.isArray(c.objects) ? c.objects : []).filter((o) => isObj(o) && isObj(o.bind)).map((o) => o.bind.table).filter(Boolean); }

function validateMap(c) {
  const errors = [];
  validateLayers(c.dataLayers, 'Map', errors);
  return errors;
}

// A view a user makes in an application.
function validateView(kind, c) {
  const errors = [];
  if (VIEW_KINDS.indexOf(kind) < 0) return ['kind must be one of ' + VIEW_KINDS.join(', ')];
  if (!isObj(c)) return ['content must be an object'];
  if (c.title !== undefined && typeof c.title !== 'string') errors.push('title must be a text');
  if (kind === 'report') {
    const s = c.source;
    if (!isObj(s) || !TABLE_RE.test(s.table || '')) errors.push('Choose the table the report lists');
    else {
      ['fields', 'groupBy'].forEach((k) => { if (s[k] !== undefined && !(Array.isArray(s[k]) && s[k].every((x) => COL_RE.test(x || '')))) errors.push(k + ' must list columns'); });
      if (s.aggregates !== undefined && !(Array.isArray(s.aggregates) && s.aggregates.every((a) => isObj(a) && AGGS.indexOf(a.fn) >= 0 && (a.column === '*' || COL_RE.test(a.column || ''))))) errors.push('aggregates must be { fn, column }');
      checkFilters(s.filters, 'Report', errors);
      if (s.limit !== undefined && !(Number.isInteger(s.limit) && s.limit >= 1 && s.limit <= 5000)) errors.push('limit must be 1-5000');
    }
    if (c.chart !== undefined && isObj(c.chart) && c.chart.type !== undefined && c.chart.type !== 'none' && CHARTS.indexOf(c.chart.type) < 0) errors.push('chart must be bar, line or pie');
  } else if (kind === 'dashboard') {
    if (!Array.isArray(c.tiles) || !c.tiles.length) errors.push('A dashboard needs at least one tile');
    else {
      if (c.tiles.length > 40) errors.push('At most 40 tiles');
      const ids = new Set();
      c.tiles.forEach((t, i) => {
        const w = 'Tile ' + (t && t.title ? t.title : '#' + (i + 1));
        if (!isObj(t)) { errors.push(w + ' is invalid'); return; }
        if (!ID_RE.test(t.id || '') || ids.has(t.id)) errors.push(w + ': needs a unique id');
        ids.add(t.id);
        if (TILE_TYPES.indexOf(t.type) < 0) errors.push(w + ': type must be kpi, chart or table');
        if (!TABLE_RE.test(t.table || '')) errors.push(w + ': choose a table');
        if (t.type !== 'table' && AGGS.indexOf(t.agg || 'count') < 0) errors.push(w + ': agg must be one of ' + AGGS.join(', '));
        if (t.type !== 'table' && (t.agg || 'count') !== 'count' && !COL_RE.test(t.yField || '')) errors.push(w + ': choose the column to ' + t.agg);
        if (t.type === 'chart' && !COL_RE.test(t.xField || '')) errors.push(w + ': choose the column to group by');
        if (t.chart !== undefined && CHARTS.indexOf(t.chart) < 0) errors.push(w + ': chart must be bar, line or pie');
        if (t.columns !== undefined && !(Array.isArray(t.columns) && t.columns.every((x) => COL_RE.test(x || '')))) errors.push(w + ': columns must list columns');
        if (t.span !== undefined && !(Number.isInteger(t.span) && t.span >= 1 && t.span <= 4)) errors.push(w + ': span must be 1-4');
        checkColor(t.color, w, errors);
        checkFilters(t.filters, w, errors);
      });
    }
    if (c.refreshSec !== undefined && !(num(c.refreshSec) && c.refreshSec >= 5 && c.refreshSec <= 3600)) errors.push('Refresh must be 5-3600 seconds');
  } else {
    if (!Array.isArray(c.layers) || !c.layers.length) errors.push('A map needs at least one data layer');
    else validateLayers(c.layers, 'Map', errors);
    if (c.center !== undefined && !(Array.isArray(c.center) && c.center.length === 2 && c.center.every(num))) errors.push('center must be [lat, lng]');
  }
  return errors;
}
function tablesOfView(kind, c) {
  if (!isObj(c)) return [];
  if (kind === 'report') return isObj(c.source) && c.source.table ? [c.source.table] : [];
  if (kind === 'dashboard') return (Array.isArray(c.tiles) ? c.tiles : []).filter(isObj).map((t) => t.table).filter(Boolean);
  return tablesOfLayers(c.layers);
}

module.exports = { validateScene, validateMap, validateLayers, validateView, tablesOfScene, tablesOfLayers, tablesOfView, VIEW_KINDS, OBJECT_TYPES, TILE_TYPES };
