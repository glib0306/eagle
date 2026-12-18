'use strict';
// Static analysis of the code people write in Eagle IIMS (SRS 12.4): Business Scripts and the handlers of server
// plugins. The sandbox already refuses what these rules find at run time; the scan shows it before it runs, with the
// line, so a reviewer sees risky code in one list.
const db = require('../core/db');

// id, severity (high | medium | low), what it finds, why it matters
const RULES = [
  { id: 'eval', severity: 'high', re: /\beval\s*\(/, text: 'eval runs text as code: anything that reaches it runs with the script\'s rights' },
  { id: 'function-constructor', severity: 'high', re: /\bnew\s+Function\s*\(|\bFunction\s*\(\s*['"`]/, text: 'The Function constructor runs text as code' },
  { id: 'sandbox-escape', severity: 'high', re: /constructor\s*\.\s*constructor|__proto__|Object\s*\.\s*setPrototypeOf|\bprocess\s*\.|\brequire\s*\(|\bglobalThis\b|\bmodule\s*\.\s*exports/, text: 'Reaches for Node.js or the objects around the sandbox; the sandbox refuses it' },
  { id: 'hardcoded-secret', severity: 'high', re: /\b(password|passwd|pwd|secret|api[_-]?key|access[_-]?token|token)\b\s*[:=]\s*['"`][^'"`\s]{4,}['"`]/i, text: 'A password, key or token written into the code: keep it in the secrets of a data source or integration instead' },
  { id: 'sql-concatenation', severity: 'medium', re: /\b(SELECT|INSERT|UPDATE|DELETE)\b[^;]*?['"`]\s*\+\s*[A-Za-z_$]/i, text: 'A query built by joining text: use parameters (?) so values cannot change the query' },
  { id: 'external-address', severity: 'medium', re: /\bhttps?:\/\/(?!(127\.|localhost\b|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1))[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+/i, text: 'An address outside the local network: Eagle IIMS sends nothing to the internet, the call will be refused' },
  { id: 'endless-loop', severity: 'medium', re: /\bwhile\s*\(\s*(true|1)\s*\)|\bfor\s*\(\s*;\s*;\s*\)/, text: 'A loop without an end condition: the script runs until its time limit stops it' },
  { id: 'debug-output', severity: 'low', re: /\bconsole\s*\.\s*(log|debug)\s*\(/, text: 'Debug output left in the code (goes to the execution log)' }
];

// Findings in one source: [{ rule, severity, line, text, snippet }]. Comments are not checked.
function analyse(source) {
  const out = [];
  const src = String(source || '');
  let inBlock = false;
  src.split(/\r?\n/).forEach((raw, i) => {
    let line = raw;
    if (inBlock) { const e = line.indexOf('*/'); if (e < 0) return; line = line.slice(e + 2); inBlock = false; }
    line = line.replace(/\/\*.*?\*\//g, '');
    const b = line.indexOf('/*'); if (b >= 0) { inBlock = true; line = line.slice(0, b); }
    const c = line.search(/(^|[^:])\/\//); if (c >= 0) line = line.slice(0, c + (line[c] === '/' ? 0 : 1));
    if (!line.trim()) return;
    RULES.forEach((r) => { if (r.re.test(line)) out.push({ rule: r.id, severity: r.severity, line: i + 1, text: r.text, snippet: raw.trim().slice(0, 160) }); });
  });
  const v = src.trim() ? require('../ecu/script-runner').validate(src) : { ok: true };
  const syntax = v.ok ? null : v.error;
  if (syntax) out.unshift({ rule: 'syntax', severity: 'high', line: 0, text: 'The code does not compile: ' + String(syntax).slice(0, 200), snippet: '' });
  return out;
}

// Every Business Script and plugin handler.
async function scan() {
  const items = [];
  const scripts = await db.query('SELECT code, name, source FROM business_scripts ORDER BY code');
  scripts.forEach((s) => analyse(s.source).forEach((f) => items.push(Object.assign({ kind: 'script', ref: s.code, name: s.name }, f))));
  const plugins = await db.query("SELECT code, name, content FROM business_resources WHERE kind = 'plugin' ORDER BY code");
  plugins.forEach((p) => {
    let c = {};
    try { c = typeof p.content === 'string' ? JSON.parse(p.content) : p.content || {}; } catch (e) { c = {}; }
    (Array.isArray(c.handlers) ? c.handlers : []).forEach((h) => analyse(h && h.source).forEach((f) => items.push(Object.assign({ kind: 'plugin', ref: p.code + ' › ' + String((h && h.name) || ''), name: p.name }, f))));
  });
  return { checked: { scripts: scripts.length, plugins: plugins.length }, items };
}

module.exports = { RULES: RULES.map((r) => ({ id: r.id, severity: r.severity, text: r.text })), analyse, scan };
