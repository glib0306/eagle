'use strict';
// A small, strict XML reader and writer for model files (BPMN 2.0, DMN 1.3) made by other tools. It reads elements,
// attributes, text and CDATA; it refuses DOCTYPE (no DTDs, no entity expansion: safe on untrusted files) and knows only
// the five predefined entities and character references. Names keep their prefix; local() drops it.
const MAX = 8 * 1024 * 1024;

function decode(s) {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|lt|gt|amp|quot|apos);/g, (m, e) => {
    if (e[0] === '#') { const n = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''; }
    return { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[e];
  });
}

// -> { name, attrs, children: [element], text }
function parse(src) {
  if (typeof src !== 'string') throw new Error('The file is not text');
  if (src.length > MAX) throw new Error('The file is larger than 8 MB');
  let i = 0;
  const root = { name: '#document', attrs: {}, children: [], text: '' };
  const stack = [root];
  const fail = (msg) => { const line = src.slice(0, i).split('\n').length; throw new Error('XML line ' + line + ': ' + msg); };
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    const top = stack[stack.length - 1];
    if (lt < 0) { if (src.slice(i).trim()) fail('text outside the root element'); break; }
    if (lt > i) top.text += decode(src.slice(i, lt));
    i = lt;
    if (src.startsWith('<?', i)) { const e = src.indexOf('?>', i); if (e < 0) fail('unterminated <?'); i = e + 2; continue; }
    if (src.startsWith('<!--', i)) { const e = src.indexOf('-->', i); if (e < 0) fail('unterminated comment'); i = e + 3; continue; }
    if (src.startsWith('<![CDATA[', i)) { const e = src.indexOf(']]>', i); if (e < 0) fail('unterminated CDATA'); top.text += src.slice(i + 9, e); i = e + 3; continue; }
    if (src.startsWith('<!', i)) fail('DOCTYPE and declarations are not accepted');
    if (src[i + 1] === '/') {
      const e = src.indexOf('>', i); if (e < 0) fail('unterminated end tag');
      const name = src.slice(i + 2, e).trim();
      const open = stack.pop();
      if (!open || open === root || open.name !== name) fail('</' + name + '> does not close <' + (open ? open.name : '') + '>');
      i = e + 1; continue;
    }
    const m = /^<([A-Za-z_][\w.:-]*)/.exec(src.slice(i, i + 200));
    if (!m) fail('bad tag');
    const el = { name: m[1], attrs: {}, children: [], text: '' };
    i += m[0].length;
    for (;;) {
      while (/\s/.test(src[i] || '')) i++;
      if (src[i] === '>') { i++; top.children.push(el); stack.push(el); break; }
      if (src.startsWith('/>', i)) { i += 2; top.children.push(el); break; }
      const a = /^([A-Za-z_][\w.:-]*)\s*=\s*("([^"]*)"|'([^']*)')/.exec(src.slice(i, i + 100000));
      if (!a) fail('bad attribute in <' + el.name + '>');
      el.attrs[a[1]] = decode(a[3] !== undefined ? a[3] : a[4]);
      i += a[0].length;
    }
    if (stack.length > 200) fail('nested too deeply');
  }
  if (stack.length !== 1) fail('<' + stack[stack.length - 1].name + '> is not closed');
  const tops = root.children;
  if (tops.length !== 1) throw new Error('An XML file has one root element');
  return tops[0];
}

const local = (name) => String(name || '').replace(/^.*:/, '');
const kids = (el, name) => (el ? el.children.filter((c) => !name || local(c.name) === name) : []);
const kid = (el, name) => kids(el, name)[0] || null;
// An attribute by its local name (any prefix).
const attr = (el, name) => { if (!el) return undefined; const k = Object.keys(el.attrs).find((x) => local(x) === name); return k === undefined ? undefined : el.attrs[k]; };
// All elements below el (depth first).
function walk(el, fn) { el.children.forEach((c) => { fn(c); walk(c, fn); }); }

const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// Writes { name, attrs, children, text } as indented XML.
function write(el, depth) {
  const d = depth || 0; const pad = new Array(d + 1).join('  ');
  const at = Object.keys(el.attrs || {}).filter((k) => el.attrs[k] !== undefined && el.attrs[k] !== null).map((k) => ' ' + k + '="' + esc(el.attrs[k]) + '"').join('');
  const ch = el.children || [];
  if (!ch.length && (el.text === undefined || el.text === '')) return pad + '<' + el.name + at + '/>';
  if (!ch.length) return pad + '<' + el.name + at + '>' + esc(el.text) + '</' + el.name + '>';
  return pad + '<' + el.name + at + '>\n' + ch.map((c) => write(c, d + 1)).join('\n') + '\n' + pad + '</' + el.name + '>';
}
const E = (name, attrs, children, text) => ({ name, attrs: attrs || {}, children: children || [], text: text === undefined ? '' : text });

module.exports = { parse, write, E, local, kids, kid, attr, walk, esc };
