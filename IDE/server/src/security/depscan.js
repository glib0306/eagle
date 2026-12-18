'use strict';
// Dependency scanning without the internet (SRS 12.4): the Node.js packages Eagle Engine runs on are listed from
// their package.json files and matched against an advisory database imported from a file (no online lookup).
// Accepted advisory files:
//   - npm's bulk advisory format: { "<package>": [{ id, title, severity, vulnerable_versions, url, patched_versions? }] }
//   - a list: [{ package, vulnerable (range), severity, id, title, url?, fixed? }]
// Ranges use npm's syntax: <, <=, >, >=, =, ^, ~, 1.2.x, *, "a - b", several joined by ||.
const fs = require('fs');
const path = require('path');
const config = require('../core/config');
const paths = require('../core/paths');
const { httpError: err } = require('../core/errors');

const SEVERITIES = ['critical', 'high', 'moderate', 'low', 'info'];
const ROOT = path.join(__dirname, '..', '..');

function dir() { return paths.ensureDir(path.join(paths.resolve(config.get().paths.data), 'security')); }
const advisoryFile = () => path.join(dir(), 'advisories.json');
const lastFile = () => path.join(dir(), 'last-scan.json');

// ---- versions and ranges ----
function parse(v) {
  const m = /^\s*v?(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?(?:-([0-9A-Za-z.-]+))?/.exec(String(v || ''));
  if (!m) return null;
  const n = (x) => (x === undefined || x === 'x' || x === '*' ? null : Number(x));
  return { major: Number(m[1]), minor: n(m[2]), patch: n(m[3]), pre: m[4] || null };
}
function cmp(a, b) {
  for (const k of ['major', 'minor', 'patch']) { const x = a[k] || 0; const y = b[k] || 0; if (x !== y) return x < y ? -1 : 1; }
  if (a.pre && !b.pre) return -1;
  if (!a.pre && b.pre) return 1;
  if (a.pre && b.pre) return a.pre < b.pre ? -1 : a.pre > b.pre ? 1 : 0;
  return 0;
}
// One comparator set (space-separated) -> list of [op, version]
function comparators(set) {
  const s = set.trim();
  if (!s || s === '*' || s === 'x') return [];
  const hy = /^(\S+)\s+-\s+(\S+)$/.exec(s);
  if (hy) return [['>=', parse(hy[1])], ['<=', parse(hy[2])]];
  const out = [];
  s.split(/\s+/).forEach((tok) => {
    const m = /^(<=|>=|<|>|=|\^|~)?\s*(.+)$/.exec(tok);
    if (!m) return;
    const op = m[1] || '';
    const v = parse(m[2]);
    if (!v) return;
    if (op === '^') {
      const upper = v.major > 0 ? { major: v.major + 1, minor: 0, patch: 0 } : (v.minor || 0) > 0 ? { major: 0, minor: v.minor + 1, patch: 0 } : { major: 0, minor: 0, patch: (v.patch || 0) + 1 };
      out.push(['>=', v], ['<', upper]);
    } else if (op === '~') {
      out.push(['>=', v], ['<', v.minor === null ? { major: v.major + 1, minor: 0, patch: 0 } : { major: v.major, minor: v.minor + 1, patch: 0 }]);
    } else if (!op || op === '=') {
      if (v.minor === null) out.push(['>=', v], ['<', { major: v.major + 1, minor: 0, patch: 0 }]);
      else if (v.patch === null) out.push(['>=', v], ['<', { major: v.major, minor: v.minor + 1, patch: 0 }]);
      else out.push(['=', v]);
    } else out.push([op, v]);
  });
  return out;
}
function satisfies(version, range) {
  const v = parse(version);
  if (!v) return false;
  return String(range || '').split('||').some((set) => comparators(set).every(([op, r]) => {
    const c = cmp(v, r);
    return op === '<' ? c < 0 : op === '<=' ? c <= 0 : op === '>' ? c > 0 : op === '>=' ? c >= 0 : c === 0;
  }));
}

// ---- installed packages ----
function inventory() {
  const roots = [path.join(ROOT, 'node_modules'), path.join(ROOT, '..', 'node_modules'), path.join(ROOT, '..', '..', 'node_modules')].filter((p) => fs.existsSync(p));
  const found = new Map();
  const seenDirs = new Set();
  const walk = (nm, depth) => {
    if (depth > 8 || found.size > 20000) return;
    let real; try { real = fs.realpathSync(nm); } catch (e) { return; }
    if (seenDirs.has(real)) return;
    seenDirs.add(real);
    let names = []; try { names = fs.readdirSync(nm); } catch (e) { return; }
    names.forEach((n) => {
      if (n[0] === '.') return;
      const dirs = n[0] === '@' ? (() => { try { return fs.readdirSync(path.join(nm, n)).map((x) => path.join(nm, n, x)); } catch (e) { return []; } })() : [path.join(nm, n)];
      dirs.forEach((d) => {
        let pj = null;
        try { pj = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8')); } catch (e) { return; }
        if (!pj || !pj.name || !pj.version) return;
        const key = pj.name + '@' + pj.version;
        const cur = found.get(key) || { name: pj.name, version: pj.version, copies: 0 };
        cur.copies++;
        found.set(key, cur);
        const inner = path.join(d, 'node_modules');
        if (fs.existsSync(inner)) walk(inner, depth + 1);
      });
    });
  };
  roots.forEach((r) => walk(r, 0));
  return Array.from(found.values()).sort((a, b) => (a.name + a.version).localeCompare(b.name + b.version));
}

// ---- advisory database ----
function normalise(json) {
  const out = [];
  const sev = (s) => { const x = String(s || '').toLowerCase(); return SEVERITIES.indexOf(x) >= 0 ? x : x === 'medium' ? 'moderate' : 'low'; };
  const add = (pkg, a) => {
    const range = a.vulnerable_versions || a.vulnerable || a.range;
    if (!pkg || !range) return;
    out.push({ package: String(pkg).slice(0, 214), vulnerable: String(range).slice(0, 300), severity: sev(a.severity), id: String(a.id || a.ghsa || a.cve || '').slice(0, 80),
      title: String(a.title || a.summary || '').slice(0, 300), url: a.url ? String(a.url).slice(0, 300) : null, fixed: a.patched_versions || a.fixed ? String(a.patched_versions || a.fixed).slice(0, 120) : null });
  };
  if (Array.isArray(json)) json.forEach((a) => a && add(a.package || a.name || a.module_name, a));
  else if (json && typeof json === 'object') Object.keys(json).forEach((k) => (Array.isArray(json[k]) ? json[k] : [json[k]]).forEach((a) => a && add(a.module_name || k, a)));
  return out;
}

function importAdvisories(text, source) {
  let json;
  try { json = JSON.parse(String(text || '')); } catch (e) { throw err(400, 'The advisory file is not JSON'); }
  const list = normalise(json);
  if (!list.length) throw err(400, 'No advisories found in the file (npm bulk advisory format or a list of { package, vulnerable, severity })');
  const data = { importedAt: new Date().toISOString(), source: String(source || '').slice(0, 200), count: list.length, advisories: list };
  fs.writeFileSync(advisoryFile(), JSON.stringify(data));
  return { importedAt: data.importedAt, source: data.source, count: data.count };
}

function advisories() {
  try { return JSON.parse(fs.readFileSync(advisoryFile(), 'utf8')); } catch (e) { return { importedAt: null, source: '', count: 0, advisories: [] }; }
}

// Installed packages matched against the advisories.
function scanDependencies() {
  const pk = inventory();
  const db = advisories();
  const byName = new Map();
  db.advisories.forEach((a) => { if (!byName.has(a.package)) byName.set(a.package, []); byName.get(a.package).push(a); });
  const items = [];
  pk.forEach((p) => (byName.get(p.name) || []).forEach((a) => { if (satisfies(p.version, a.vulnerable)) items.push({ package: p.name, version: p.version, severity: a.severity, id: a.id, title: a.title, url: a.url, fixed: a.fixed, vulnerable: a.vulnerable }); }));
  items.sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || a.package.localeCompare(b.package));
  return { packages: pk.length, advisories: { count: db.count, importedAt: db.importedAt, source: db.source }, items };
}

// Both scans (dependencies, and the code people wrote: security/codescan.js); the result is kept as the last scan.
async function scanAll(by) {
  const t = Date.now();
  const deps = scanDependencies();
  const code = await require('./codescan').scan();
  const count = (list) => list.reduce((o, f) => { o[f.severity] = (o[f.severity] || 0) + 1; return o; }, {});
  const out = { at: new Date().toISOString(), by: by || 'system', ms: Date.now() - t, dependencies: Object.assign(deps, { bySeverity: count(deps.items) }), code: Object.assign(code, { bySeverity: count(code.items) }) };
  fs.writeFileSync(lastFile(), JSON.stringify(out));
  return out;
}
function last() { try { return JSON.parse(fs.readFileSync(lastFile(), 'utf8')); } catch (e) { return null; } }

module.exports = { SEVERITIES, satisfies, inventory, importAdvisories, advisories, scanDependencies, scanAll, last };
