// Code editor: a textarea over a syntax-highlighted copy of the text, with line numbers, breakpoints,
// the debugger's current line, error markers, find / replace, auto-indent and Tab indentation.
import React, { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { Icon } from '@shared/icons';
import { escHtml as esc } from './text';

const KEYWORDS = new Set(('async await break case catch class const continue debugger default delete do else export extends finally for function if import in instanceof let new of return ' +
  'super switch this throw try typeof var void while with yield').split(' '));
const LITERALS = new Set(['true', 'false', 'null', 'undefined', 'NaN', 'Infinity']);
const GLOBALS = new Set(['input', 'eagle', 'console', 'JSON', 'Math', 'Date', 'Object', 'Array', 'String', 'Number', 'Boolean', 'Promise', 'Error', 'Map', 'Set', 'RegExp', 'parseInt', 'parseFloat', 'isNaN']);

export interface Token { t: string; v: string }

// Tokenizes JavaScript for highlighting (not a parser: good enough for colours).
export function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  const n = src.length;
  let lastSignificant = '';
  while (i < n) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { const e = src.indexOf('\n', i); const j = e < 0 ? n : e; out.push({ t: 'com', v: src.slice(i, j) }); i = j; continue; }
    if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); const j = e < 0 ? n : e + 2; out.push({ t: 'com', v: src.slice(i, j) }); i = j; continue; }
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < n && src[j] !== c) { if (src[j] === '\\') j++; else if (c !== '`' && src[j] === '\n') break; j++; }
      j = Math.min(n, j + 1);
      out.push({ t: 'str', v: src.slice(i, j) }); i = j; lastSignificant = 'str'; continue;
    }
    if (c === '/' && /^$|[(,=:[!&|?{};+\-*%<>~^]$|^(return|typeof|case)$/.test(lastSignificant)) {
      let j = i + 1; let cls = false;
      while (j < n && src[j] !== '\n') { if (src[j] === '\\') j++; else if (src[j] === '[') cls = true; else if (src[j] === ']') cls = false; else if (src[j] === '/' && !cls) break; j++; }
      if (src[j] === '/') { j++; while (j < n && /[a-z]/i.test(src[j])) j++; out.push({ t: 're', v: src.slice(i, j) }); i = j; lastSignificant = 're'; continue; }
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) {
      const m = /^(0[xX][0-9a-fA-F_]+|[0-9_]*\.?[0-9_]+([eE][+-]?[0-9]+)?n?)/.exec(src.slice(i, i + 40));
      const v = m ? m[0] : c; out.push({ t: 'num', v }); i += v.length; lastSignificant = 'num'; continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1; while (j < n && /[A-Za-z0-9_$]/.test(src[j])) j++;
      const w = src.slice(i, j);
      const next = src.slice(j).match(/^\s*\(/);
      out.push({ t: KEYWORDS.has(w) ? 'kw' : LITERALS.has(w) ? 'lit' : GLOBALS.has(w) ? 'glob' : next ? 'fn' : src[i - 1] === '.' ? 'prop' : 'id', v: w });
      i = j; lastSignificant = KEYWORDS.has(w) && /^(return|typeof|case)$/.test(w) ? w : 'id'; continue;
    }
    if (/\s/.test(c)) { let j = i + 1; while (j < n && /\s/.test(src[j])) j++; out.push({ t: 'ws', v: src.slice(i, j) }); i = j; continue; }
    out.push({ t: 'op', v: c }); i++; lastSignificant = c;
  }
  return out;
}


function highlight(src: string, find: string): string {
  const html = tokenize(src).map((tk) => (tk.t === 'ws' || tk.t === 'op' ? esc(tk.v) : '<span class="tk-' + tk.t + '">' + esc(tk.v) + '</span>')).join('');
  if (!find) return html + '\n';
  // Find matches are shown with a background mark drawn on a second layer (see .find-layer).
  return html + '\n';
}

export interface CodeEditorHandle { focus(): void; selection(): string; goto(line: number): void; insert(text: string): void; openFind(): void }

export interface CodeEditorProps {
  value: string;
  onChange(v: string): void;
  readOnly?: boolean;
  breakpoints?: number[];
  onToggleBreakpoint?(line: number): void;
  currentLine?: number | null;
  errorLines?: Record<number, string>;
  fontSize?: number;
  tabSize?: number;
  onCursor?(line: number, col: number): void;
}

export const CodeEditor = React.forwardRef<CodeEditorHandle, CodeEditorProps>(function CodeEditor(p, ref) {
  const ta = useRef<HTMLTextAreaElement>(null);
  const pre = useRef<HTMLPreElement>(null);
  const gutter = useRef<HTMLDivElement>(null);
  const marks = useRef<HTMLDivElement>(null);
  const [showFind, setShowFind] = useState(false);
  const [find, setFind] = useState('');
  const [replace, setReplace] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [findInfo, setFindInfo] = useState('');
  const tab = ' '.repeat(p.tabSize || 2);
  const fs = p.fontSize || 13;
  const lineH = Math.round(fs * 1.55);
  const lines = useMemo(() => p.value.split('\n').length, [p.value]);
  const html = useMemo(() => highlight(p.value, find), [p.value, find]);

  const sync = useCallback(() => {
    const t = ta.current; if (!t) return;
    if (pre.current) { pre.current.scrollTop = t.scrollTop; pre.current.scrollLeft = t.scrollLeft; }
    if (gutter.current) gutter.current.scrollTop = t.scrollTop;
    if (marks.current) { marks.current.style.transform = 'translate(' + -t.scrollLeft + 'px,' + -t.scrollTop + 'px)'; }
  }, []);
  useEffect(sync, [p.value, sync]);

  const goto = useCallback((line: number) => {
    const t = ta.current; if (!t) return;
    const ls = p.value.split('\n');
    let pos = 0; for (let i = 0; i < Math.min(line - 1, ls.length); i++) pos += ls[i].length + 1;
    t.focus(); t.setSelectionRange(pos, pos + (ls[line - 1] || '').length);
    t.scrollTop = Math.max(0, (line - 5) * lineH); sync();
  }, [p.value, lineH, sync]);

  useImperativeHandle(ref, () => ({
    focus: () => ta.current && ta.current.focus(),
    selection: () => { const t = ta.current; return t ? p.value.slice(t.selectionStart, t.selectionEnd) : ''; },
    goto,
    openFind: () => { const t = ta.current; setShowFind(true); if (t) { const sel = p.value.slice(t.selectionStart, t.selectionEnd); if (sel && sel.indexOf('\n') < 0) setFind(sel); } },
    insert: (text: string) => { const t = ta.current; if (!t || p.readOnly) return; const s = t.selectionStart; const e = t.selectionEnd; p.onChange(p.value.slice(0, s) + text + p.value.slice(e)); setTimeout(() => t.setSelectionRange(s + text.length, s + text.length)); }
  }), [p, goto]);

  // Keep the debugger's current line in view.
  useEffect(() => {
    const t = ta.current;
    if (!t || !p.currentLine) return;
    const top = (p.currentLine - 1) * lineH;
    if (top < t.scrollTop || top > t.scrollTop + t.clientHeight - lineH * 2) { t.scrollTop = Math.max(0, top - t.clientHeight / 3); sync(); }
  }, [p.currentLine, lineH, sync]);

  const edit = (next: string, selStart: number, selEnd?: number) => {
    p.onChange(next);
    requestAnimationFrame(() => { const t = ta.current; if (t) t.setSelectionRange(selStart, selEnd === undefined ? selStart : selEnd); });
  };

  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const t = e.currentTarget; const v = p.value; const s = t.selectionStart; const en = t.selectionEnd;
    if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'h')) { e.preventDefault(); setShowFind(true); const sel = v.slice(s, en); if (sel && sel.indexOf('\n') < 0) setFind(sel); return; }
    if (e.key === 'F3') { e.preventDefault(); findNext(!e.shiftKey); return; }
    if (e.key === 'Escape' && showFind) { setShowFind(false); return; }
    if (p.readOnly) return;
    if (e.key === 'Tab') {
      e.preventDefault();
      const ls = v.lastIndexOf('\n', s - 1) + 1;
      if (s === en && !e.shiftKey) { edit(v.slice(0, s) + tab + v.slice(en), s + tab.length); return; }
      const le = v.indexOf('\n', en - 1 < s ? en : en - 1); const lineEnd = le < 0 ? v.length : le;
      const block = v.slice(ls, lineEnd);
      const changed = e.shiftKey ? block.split('\n').map((l) => (l.startsWith(tab) ? l.slice(tab.length) : l.replace(/^ +/, ''))).join('\n') : block.split('\n').map((l) => tab + l).join('\n');
      edit(v.slice(0, ls) + changed + v.slice(lineEnd), ls, ls + changed.length);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const ls = v.lastIndexOf('\n', s - 1) + 1;
      const indent = (/^\s*/.exec(v.slice(ls, s)) || [''])[0];
      const before = v.slice(0, s).trimEnd();
      const extra = /[{[(]$/.test(before) ? tab : '';
      const closes = /^[}\])]/.test(v.slice(en).trimStart()) && extra;
      const ins = '\n' + indent + extra + (closes ? '\n' + indent : '');
      edit(v.slice(0, s) + ins + v.slice(en), s + 1 + indent.length + extra.length);
      return;
    }
    if (e.key === '}' && s === en) {
      const ls = v.lastIndexOf('\n', s - 1) + 1;
      if (/^\s+$/.test(v.slice(ls, s)) && v.slice(ls, s).length >= tab.length) { e.preventDefault(); const cut = s - tab.length; edit(v.slice(0, cut) + '}' + v.slice(en), cut + 1); }
    }
    if ((e.ctrlKey || e.metaKey) && e.key === '/') {
      e.preventDefault();
      const ls = v.lastIndexOf('\n', s - 1) + 1; const le0 = v.indexOf('\n', en); const le = le0 < 0 ? v.length : le0;
      const block = v.slice(ls, le).split('\n');
      const all = block.every((l) => /^\s*\/\//.test(l) || !l.trim());
      const changed = block.map((l) => (all ? l.replace(/^(\s*)\/\/ ?/, '$1') : l.trim() ? l.replace(/^(\s*)/, '$1// ') : l)).join('\n');
      edit(v.slice(0, ls) + changed + v.slice(le), ls, ls + changed.length);
    }
  };

  const reportCursor = () => {
    const t = ta.current; if (!t || !p.onCursor) return;
    const before = p.value.slice(0, t.selectionStart);
    const line = before.split('\n').length;
    p.onCursor(line, t.selectionStart - before.lastIndexOf('\n'));
  };

  const findNext = (forward: boolean) => {
    const t = ta.current; if (!t || !find) return;
    const hay = matchCase ? p.value : p.value.toLowerCase(); const needle = matchCase ? find : find.toLowerCase();
    let idx = forward ? hay.indexOf(needle, t.selectionEnd) : hay.lastIndexOf(needle, Math.max(0, t.selectionStart - 1));
    if (idx < 0) idx = forward ? hay.indexOf(needle) : hay.lastIndexOf(needle);
    const count = needle ? hay.split(needle).length - 1 : 0;
    if (idx < 0) { setFindInfo('No results'); return; }
    t.focus(); t.setSelectionRange(idx, idx + find.length);
    const line = p.value.slice(0, idx).split('\n').length;
    t.scrollTop = Math.max(0, (line - 6) * lineH); sync();
    setFindInfo(count + ' match' + (count === 1 ? '' : 'es') + ' · line ' + line);
  };
  const replaceOne = () => {
    const t = ta.current; if (!t || p.readOnly) return;
    const sel = p.value.slice(t.selectionStart, t.selectionEnd);
    if (sel && (matchCase ? sel === find : sel.toLowerCase() === find.toLowerCase())) { edit(p.value.slice(0, t.selectionStart) + replace + p.value.slice(t.selectionEnd), t.selectionStart + replace.length); setTimeout(() => findNext(true), 0); }
    else findNext(true);
  };
  const replaceAll = () => {
    if (!find || p.readOnly) return;
    const re = new RegExp(find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), matchCase ? 'g' : 'gi');
    const count = (p.value.match(re) || []).length;
    p.onChange(p.value.replace(re, () => replace)); setFindInfo(count + ' replaced');
  };

  const err = p.errorLines || {};
  const bps = new Set(p.breakpoints || []);
  return (
    <div className="code-editor" style={{ fontSize: fs, lineHeight: lineH + 'px' }}>
      {showFind ? (
        <div className="find-bar">
          <Icon name="search" size={14} />
          <input autoFocus placeholder="Find" value={find} onChange={(e) => { setFind(e.target.value); setFindInfo(''); }} onKeyDown={(e) => { if (e.key === 'Enter') findNext(!e.shiftKey); if (e.key === 'Escape') setShowFind(false); }} />
          <input placeholder="Replace" value={replace} onChange={(e) => setReplace(e.target.value)} disabled={p.readOnly} onKeyDown={(e) => { if (e.key === 'Enter') replaceOne(); }} />
          <label title="Match case"><input type="checkbox" checked={matchCase} onChange={(e) => setMatchCase(e.target.checked)} />Aa</label>
          <button onClick={() => findNext(false)} title="Previous (Shift+F3)">↑</button><button onClick={() => findNext(true)} title="Next (F3)">↓</button>
          <button onClick={replaceOne} disabled={p.readOnly}>Replace</button><button onClick={replaceAll} disabled={p.readOnly}>All</button>
          <small>{findInfo}</small><span className="grow" /><button onClick={() => setShowFind(false)}><Icon name="x" size={12} /></button>
        </div>
      ) : null}
      <div className="code-wrap">
        <div className="gutter" ref={gutter}>
          <div style={{ height: lines * lineH + 40 }}>
            {Array.from({ length: lines }, (_, i) => i + 1).map((n) => (
              <div key={n} className={'ln' + (bps.has(n) ? ' bp' : '') + (p.currentLine === n ? ' cur' : '') + (err[n] ? ' err' : '')} style={{ height: lineH }}
                title={err[n] || (p.onToggleBreakpoint ? 'Click to toggle a breakpoint' : '')} onClick={() => p.onToggleBreakpoint && p.onToggleBreakpoint(n)}>
                <i />{n}
              </div>
            ))}
          </div>
        </div>
        <div className="code-area">
          <div className="line-marks" ref={marks}>
            {p.currentLine ? <div className="cur-line" style={{ top: (p.currentLine - 1) * lineH, height: lineH }} /> : null}
            {Object.keys(err).map((l) => <div key={l} className="err-line" style={{ top: (Number(l) - 1) * lineH, height: lineH }} />)}
          </div>
          <pre ref={pre} className="code-hl" aria-hidden="true" dangerouslySetInnerHTML={{ __html: html }} />
          <textarea ref={ta} className="code-input" spellCheck={false} autoCapitalize="off" autoComplete="off" wrap="off" readOnly={p.readOnly}
            value={p.value} onChange={(e) => p.onChange(e.target.value)} onScroll={sync} onKeyDown={onKey} onKeyUp={reportCursor} onClick={reportCursor} />
        </div>
      </div>
    </div>
  );
});
