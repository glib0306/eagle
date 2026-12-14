'use strict';
// The IDE's translation engine (web/src/lib/i18n.ts with its dictionaries), loaded in Node for the tests:
// returns { has(text), tr(text), engine }. The same lookup as in the window: exact text, patterns, prefixes, suffixes.
// It uses the base dictionary and engine (web/src/server/dict.ts, i18n-engine.ts) and the IDE's i18n-zh.json.
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const LIB = path.join(__dirname, '..', 'web', 'src', 'lib');

function loadTs(file, cache) {
  if (cache[file]) return cache[file].exports;
  const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, esModuleInterop: true } }).outputText;
  const m = cache[file] = { exports: {} };
  const req = (p) => {
    if (p.endsWith('.json')) return JSON.parse(fs.readFileSync(path.resolve(path.dirname(file), p), 'utf8'));
    if (p.startsWith('.')) return loadTs(path.resolve(path.dirname(file), p) + '.ts', cache);
    return require(p);
  };
  new Function('module', 'exports', 'require', js)(m, m.exports, req); // eslint-disable-line no-new-func
  return m.exports;
}

module.exports = function load() {
  const e = loadTs(path.join(LIB, 'i18n.ts'), {});
  return { has: (t) => e.hasTranslation(t), tr: (t) => e.tr(t), engine: e };
};
