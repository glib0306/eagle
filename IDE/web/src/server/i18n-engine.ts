// Translation engine of the Eagle Engine console and of the Eagle IIMS IDE (which uses the console's dictionary too):
// English is the source language; Chinese is applied by translating the rendered text, placeholders and tooltips
// through a dictionary. A MutationObserver translates every change before the browser paints it, so text that React
// renders later (live data, dialogs, toasts) is translated too. The English of every changed node is kept, so going
// back to English needs no reload. Never translated: values typed by users, code, and areas marked data-no-translate.

export type Language = 'en' | 'zh';
export const LANGUAGES: Array<{ value: Language; label: string }> = [{ value: 'en', label: 'English' }, { value: 'zh', label: '中文' }];
// Texts with numbers or names in them: a regular expression and the Chinese built from its match (null: no translation);
// tr translates a part of the match with the same dictionary.
export type Pattern = [RegExp, (m: RegExpMatchArray, tr: (text: string) => string) => string | null];

export interface LanguageOptions {
  dict: Record<string, string>;
  patterns: Pattern[];
  store: string; // localStorage key of the language chosen on this computer
  skip?: string; // more elements whose text is never translated (user content), besides the built-in ones
}

declare class WeakRef<T extends object> { constructor(t: T); deref(): T | undefined; }
const ATTRS = ['placeholder', 'title', 'aria-label'];

export function createLanguage(o: LanguageOptions) {
  const ZH = o.dict;
  const own = (k: string) => Object.prototype.hasOwnProperty.call(ZH, k);
  // Fragments joined with other text in one string, e.g. 'Delete trigger "' + name + '"?'.
  const PREFIXES = Object.keys(ZH).filter((k) => /[\s"(:#]$/.test(k) && k.length > 3).sort((a, b) => b.length - a.length);
  const SUFFIXES = Object.keys(ZH).filter((k) => /^[?)·]/.test(k) && k.length > 3).sort((a, b) => b.length - a.length);
  // Element areas not translated at all (attributes included), and elements whose own text is not translated.
  const OPAQUE = ['[data-no-translate]'].concat(o.skip ? [o.skip] : []).join(',');
  const SKIP = 'TEXTAREA,INPUT,SCRIPT,STYLE,CODE,PRE,[contenteditable="true"],' + OPAQUE;

  function translate(text: string): string | null {
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
    if (!m || !m[2] || !/[A-Za-z]/.test(m[2])) return null;
    const core = m[2].replace(/\s+/g, ' ');
    let t: string | null = own(core) ? ZH[core] : null;
    if (t === null) {
      for (const [re, fn] of o.patterns) { const r = core.match(re); if (r) { const v = fn(r, tr); if (v) { t = v; break; } } }
    }
    if (t === null) {
      const p = PREFIXES.find((k) => core.indexOf(k) === 0 && core.length > k.length);
      if (p) t = ZH[p] + core.slice(p.length);
    }
    if (t === null) {
      const s = SUFFIXES.find((k) => core.length > k.length && core.slice(core.length - k.length) === k);
      if (s) t = core.slice(0, core.length - s.length) + ZH[s];
    }
    return t === null ? null : m[1] + t + m[3];
  }
  // Chinese for an English text (whitespace around it is kept); the text itself when there is none.
  const tr = (text: string): string => { const out = translate(text); return out === null ? text : out; };

  // ---- applying the language to the page ----
  const done = new WeakMap<Node, string>(); // node -> text we wrote, so our own change is not translated again
  const originalText = new WeakMap<Node, string>(); // node -> its English, restored when the language goes back
  const originalAttrs = new WeakMap<Element, Record<string, string>>();
  const touched = new Set<WeakRef<Node>>(); // nodes we changed (for going back to English)

  function translateNode(n: Node) {
    if (n.nodeType === 3) {
      const p = n.parentElement;
      if (!p || p.closest(SKIP)) return;
      const v = n.nodeValue || '';
      if (done.get(n) === v) return;
      const tx = translate(v);
      if (tx !== null && tx !== v) { originalText.set(n, v); done.set(n, tx); n.nodeValue = tx; touched.add(new WeakRef(n)); }
      return;
    }
    if (n.nodeType !== 1) return;
    const el = n as Element;
    if (el.closest(OPAQUE)) return;
    ATTRS.forEach((a) => translateAttr(el, a));
    if (el.matches(SKIP)) return;
    for (let c = el.firstChild; c; c = c.nextSibling) translateNode(c);
  }
  function translateAttr(el: Element, a: string) {
    const v = el.getAttribute(a);
    if (!v) return;
    const rec = originalAttrs.get(el);
    if (rec && rec[a + ':zh'] === v) return; // our own translation
    const tx = translate(v);
    if (tx !== null && tx !== v) {
      const r = rec || {}; r[a] = v; r[a + ':zh'] = tx; originalAttrs.set(el, r);
      el.setAttribute(a, tx); touched.add(new WeakRef(el));
    }
  }

  let observer: MutationObserver | null = null;
  let originalTitle = '';
  function start() {
    if (observer) return;
    translateNode(document.body);
    originalTitle = document.title; document.title = tr(document.title);
    observer = new MutationObserver((list) => {
      list.forEach((r) => {
        if (r.type === 'childList') r.addedNodes.forEach(translateNode);
        else if (r.type === 'characterData') translateNode(r.target);
        else if (r.type === 'attributes' && r.target.nodeType === 1) { const el = r.target as Element; if (!el.closest(OPAQUE)) translateAttr(el, r.attributeName as string); }
      });
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }
  // Back to English: every text and attribute we changed gets its English again (React keeps working on them).
  function stop() {
    if (observer) { observer.disconnect(); observer = null; }
    touched.forEach((ref) => {
      const n = ref.deref();
      if (!n) return;
      if (n.nodeType === 3) { const t = originalText.get(n); if (t !== undefined && n.nodeValue === done.get(n)) n.nodeValue = t; done.delete(n); originalText.delete(n); return; }
      const el = n as Element; const rec = originalAttrs.get(el);
      if (rec) { ATTRS.forEach((a) => { if (rec[a] !== undefined && el.getAttribute(a) === rec[a + ':zh']) el.setAttribute(a, rec[a]); }); originalAttrs.delete(el); }
    });
    touched.clear();
    if (originalTitle && document.title === tr(originalTitle)) document.title = originalTitle;
  }

  let current: Language = 'en';
  const listeners = new Set<(l: Language) => void>();
  // The language last chosen on this computer.
  function savedLanguage(): Language {
    try { return localStorage.getItem(o.store) === 'zh' ? 'zh' : 'en'; } catch (e) { return 'en'; }
  }
  // Applies a language at once, in both directions, and remembers it on this computer.
  function setLanguage(lang: string | undefined) {
    const next: Language = lang === 'zh' ? 'zh' : 'en';
    try { localStorage.setItem(o.store, next); } catch (e) { /* storage unavailable */ }
    if (next === current) return;
    current = next;
    document.documentElement.lang = next === 'zh' ? 'zh-CN' : 'en';
    if (next === 'zh') start(); else stop();
    listeners.forEach((fn) => fn(next));
  }
  return {
    tr,
    // The text in the current language (for texts built outside the page, such as window titles).
    t: (text: string) => (current === 'zh' ? tr(text) : text),
    // True when the dictionary has Chinese for this text (exact, pattern, or a known prefix or suffix).
    hasTranslation: (text: string) => translate(text) !== null,
    language: (): Language => current,
    onLanguage(fn: (l: Language) => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    setLanguage,
    savedLanguage,
    // Applies the saved language at start-up, before the first paint (no English flash).
    initLanguage() { if (savedLanguage() === 'zh') setLanguage('zh'); }
  };
}
