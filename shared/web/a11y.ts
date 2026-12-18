// Screen reader support (SRS 5.4) for the IDE and the App Runtime, applied to whatever is on the page:
//   - a button or link without text (an icon) is named by its tooltip (title), or "Close" for a dialog's x;
//   - a field without a label is named by its placeholder or title;
//   - dialogs are announced as dialogs with their title; toasts and error boxes are read out when they appear;
//   - the activity rail, the editor area and the status bar are landmarks.
// Names set here follow the tooltip when it changes (e.g. the language); names the page sets itself are kept.
const AUTO = 'data-a11y-auto';

function textOf(el: Element) { return (el.textContent || '').replace(/\s+/g, ' ').trim(); }

function nameControl(el: HTMLElement) {
  if (el.hasAttribute('aria-label') && !el.hasAttribute(AUTO)) return;
  let name = '';
  const tag = el.tagName;
  if (tag === 'BUTTON' || tag === 'A' || el.getAttribute('role') === 'button') {
    if (textOf(el)) { if (el.hasAttribute(AUTO)) { el.removeAttribute('aria-label'); el.removeAttribute(AUTO); } return; }
    name = el.getAttribute('title') || (el.classList.contains('x') ? 'Close' : '');
  } else if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    const input = el as HTMLInputElement;
    if (input.type === 'hidden') return;
    if (input.labels && input.labels.length && Array.from(input.labels).some((l) => textOf(l))) return;
    if (el.getAttribute('aria-labelledby')) return;
    const field = el.closest('.field, label');
    const lab = field ? field.querySelector(':scope > label, :scope > .label, :scope > span.label') : null;
    name = (lab && textOf(lab)) || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || '';
  }
  if (name && el.getAttribute('aria-label') !== name) { el.setAttribute('aria-label', name); el.setAttribute(AUTO, ''); }
}

function nameRegion(el: HTMLElement) {
  if (el.classList.contains('modal') && !el.getAttribute('role')) {
    el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true');
    const t = el.querySelector('.modal-head b, .modal-head h2, .modal-head h3');
    if (t && textOf(t)) el.setAttribute('aria-label', textOf(t));
  }
  if (el.classList.contains('toasts') && !el.getAttribute('role')) { el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite'); }
  if ((el.classList.contains('error-box') || el.classList.contains('error')) && !el.getAttribute('role')) el.setAttribute('role', 'alert');
  if (el.classList.contains('studio-nav') && !el.getAttribute('aria-label')) el.setAttribute('aria-label', 'Activity bar');
  if (el.classList.contains('editor-area') && !el.getAttribute('role')) { el.setAttribute('role', 'main'); el.setAttribute('aria-label', 'Editors'); }
  if (el.classList.contains('statusbar') && !el.getAttribute('role')) el.setAttribute('role', 'contentinfo');
  if (el.classList.contains('editor-tabs') && !el.getAttribute('role')) { el.setAttribute('role', 'tablist'); el.setAttribute('aria-label', 'Open editors'); }
  if (el.classList.contains('etab') && !el.getAttribute('role')) { el.setAttribute('role', 'tab'); }
  if (el.classList.contains('etab')) el.setAttribute('aria-selected', el.classList.contains('on') ? 'true' : 'false');
}

const SEL = 'button, a, [role="button"], input, textarea, select, .modal, .toasts, .error-box, .error, .studio-nav, .editor-area, .statusbar, .editor-tabs, .etab';
function apply(root: ParentNode) {
  root.querySelectorAll<HTMLElement>(SEL).forEach((el) => {
    if (/^(BUTTON|A|INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.getAttribute('role') === 'button') nameControl(el);
    nameRegion(el);
  });
}

let started = false;
export function startA11y(root?: HTMLElement) {
  if (started || typeof MutationObserver === 'undefined') return;
  started = true;
  const host = root || document.body;
  let pending = false;
  const added = new Set<Element>(); // new elements: checked with everything inside them
  const changed = new Set<Element>(); // changed elements: checked themselves (a button whose text, title or class changed)
  const self = (el: Element) => { const h = el as HTMLElement; if (h.matches && h.matches(SEL)) { nameControl(h); nameRegion(h); } };
  const flush = () => {
    pending = false;
    const a = Array.from(added); const c = Array.from(changed); added.clear(); changed.clear();
    a.forEach((n) => { if (n.isConnected) { self(n); apply(n); } });
    c.forEach((n) => { if (n.isConnected) { self(n); const b = n.closest && n.closest('button, a, [role="button"]'); if (b && b !== n) self(b); } });
  };
  const obs = new MutationObserver((list) => {
    list.forEach((m) => {
      if (m.type === 'childList') {
        m.addedNodes.forEach((n) => { if (n.nodeType === 1) added.add(n as Element); });
        if (m.target.nodeType === 1) changed.add(m.target as Element);
      } else if (m.target.nodeType === 1) changed.add(m.target as Element);
    });
    if (!pending && (added.size || changed.size)) { pending = true; requestAnimationFrame(flush); }
  });
  obs.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ['title', 'placeholder', 'class'] });
  apply(host);
}
