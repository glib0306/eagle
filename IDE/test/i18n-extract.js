'use strict';
// Texts of the IDE's user interface, read from its TypeScript sources: JSX text, the text attributes of elements
// (title, placeholder, label, ...), text properties of objects (label, title, desc, ...) and the messages passed to
// toasts, confirmations and errors. The language test checks that each has a Chinese translation
// (web/src/lib/i18n-zh.ts); `node test/i18n-extract.js [--missing]` lists them.
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

const IDE = path.join(__dirname, '..');
const SHARED = path.join(IDE, '..', 'shared', 'web');
// Not user interface: the debugger worker, instrumentation, the expression grammar, the translations themselves.
const SKIP_FILE = /[\\/](debug-worker|instrument|expression|i18n|i18n-zh|dict)\.(t|j)sx?$|\.d\.ts$/;

const TEXT_ATTRS = new Set(['title', 'placeholder', 'label', 'hint', 'subtitle', 'aria-label', 'alt', 'text', 'desc', 'empty', 'emptyText', 'confirmText', 'header', 'caption', 'note', 'help', 'tip', 'description', 'heading', 'okText', 'cancelText', 'okLabel', 'message']);
const TEXT_PROPS = new Set(['label', 'title', 'desc', 'hint', 'subtitle', 'text', 'placeholder', 'help', 'description', 'area', 'empty', 'tip', 'caption', 'header', 'note', 'heading', 'okText', 'okLabel', 'message', 'roleText', 'detail', 'summary', 'group']);
const TEXT_CALLS = new Set(['toast', 'confirm', 'alert', 'prompt', 'setErr', 'setError', 'setMsg', 'setMessage', 'setStatus', 'setNote', 'setInfo', 'say', 'fail', 'Error', 'notify', 'log', 'warn', 'ask']);

function files() {
  const out = [];
  const walk = (d) => fs.readdirSync(d).forEach((n) => {
    const p = path.join(d, n);
    if (fs.statSync(p).isDirectory()) walk(p);
    else if (/\.tsx?$/.test(n) && !SKIP_FILE.test(p)) out.push(p);
  });
  walk(path.join(IDE, 'web', 'src'));
  ['ui.tsx', 'form.tsx', 'license.tsx', 'charts.tsx'].forEach((n) => out.push(path.join(SHARED, n)));
  return out;
}

// Natural-language text, not code, identifiers, paths, formats or CSS.
function isText(s) {
  const t = s.replace(/\s+/g, ' ').trim();
  if (!t || !/[A-Za-z]{2}/.test(t)) return false;
  if (/^[a-z][a-zA-Z0-9]*$/.test(t) && !/^(on|off|yes|no|or|and|to|of|by|in|at|for|from|with|ok|none|all|new|open|run|test|test case)$/.test(t)) return false; // identifier
  if (/^[a-z0-9_.-]+$/.test(t) && /[_.]/.test(t)) return false; // permission codes, keys
  if (/^[A-Z0-9_]+$/.test(t) && t.length > 1 && /_/.test(t)) return false; // CONSTANTS
  if (/^(https?:|\/|\.\/|#|\.|\$|\{|<|@)/.test(t)) return false;
  if (/^[\w-]+(\s[\w-]+)*$/.test(t) && /^(c-|ui-|btn|on |row|col|grid|flex|pill|nav|tab|kpi)/.test(t)) return false; // class names
  if (/=>|===|\(\)\s*\{|;\s*$|^\w+\(/.test(t)) return false; // code
  if (/^(YYYY|HH|DD|MM)/.test(t)) return false;
  return true;
}

function extract() {
  const texts = new Map(); // text -> first place
  const add = (s, where) => { const t = s.replace(/\s+/g, ' ').trim(); if (isText(t) && !texts.has(t)) texts.set(t, where); };
  files().forEach((file) => {
    const src = fs.readFileSync(file, 'utf8');
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.ES2019, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const rel = path.relative(path.join(IDE, '..'), file).replace(/\\/g, '/');
    const at = (n) => rel + ':' + (sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1);
    // Every literal inside a text context (conditions and concatenations included; not inside nested functions'
    // other calls such as className helpers).
    const literals = (n) => {
      if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) { add(n.text, at(n)); return; }
      if (ts.isTemplateExpression(n)) { add(n.head.text, at(n)); n.templateSpans.forEach((s) => { literals(s.expression); add(s.literal.text, at(n)); }); return; }
      if (ts.isConditionalExpression(n)) { literals(n.whenTrue); literals(n.whenFalse); return; }
      if (ts.isBinaryExpression(n)) { if (n.operatorToken.kind === ts.SyntaxKind.PlusToken || n.operatorToken.kind === ts.SyntaxKind.BarBarToken || n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) { literals(n.left); literals(n.right); } return; }
      if (ts.isParenthesizedExpression(n)) { literals(n.expression); return; }
      if (ts.isArrayLiteralExpression(n)) { n.elements.forEach(literals); return; }
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && /^(join|concat)$/.test(n.expression.name.text)) { literals(n.expression.expression); return; }
    };
    const visit = (n) => {
      if (ts.isJsxText(n)) add(n.text, at(n));
      else if (ts.isJsxAttribute(n) && TEXT_ATTRS.has(n.name.text) && n.initializer) {
        if (ts.isStringLiteral(n.initializer)) add(n.initializer.text, at(n));
        else if (ts.isJsxExpression(n.initializer) && n.initializer.expression) literals(n.initializer.expression);
      } else if (ts.isJsxExpression(n) && n.expression && n.parent && (ts.isJsxElement(n.parent) || ts.isJsxFragment(n.parent))) literals(n.expression);
      else if (ts.isPropertyAssignment(n) && (ts.isIdentifier(n.name) || ts.isStringLiteral(n.name)) && TEXT_PROPS.has(n.name.text)) literals(n.initializer);
      else if ((ts.isCallExpression(n) || ts.isNewExpression(n)) && n.arguments) {
        const e = n.expression; const name = ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : '';
        if (TEXT_CALLS.has(name)) n.arguments.forEach(literals);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  });
  return texts;
}

module.exports = { extract, isText };

if (require.main === module) {
  const texts = extract();
  if (process.argv.indexOf('--missing') >= 0) {
    const zh = require('./i18n-dict')();
    const miss = Array.from(texts.keys()).filter((t) => !zh.has(t));
    if (process.argv.indexOf('--json') >= 0) console.log(JSON.stringify(miss, null, 1)); else miss.forEach((t) => console.log(texts.get(t) + '\t' + t));
    console.error(miss.length + ' of ' + texts.size + ' texts have no translation');
  } else {
    texts.forEach((where, t) => console.log(where + '\t' + t));
    console.error(texts.size + ' texts');
  }
}
