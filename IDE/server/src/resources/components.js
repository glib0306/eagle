'use strict';
// Reusable interface components: interfaces of kind component, placed on forms, pages and dashboards by a control of
// type component. Applications receive the components a screen uses with it (content.components), so the runtime
// draws them also offline.
const db = require('../core/db');

const CODE_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/;
const MAX_DEPTH = 5;

function used(controls) {
  return (Array.isArray(controls) ? controls : []).filter((c) => c && c.type === 'component' && typeof c.component === 'string' && c.component).map((c) => c.component);
}

// Checks of a form, page, dashboard or component: every component control names a component.
function validateControls(content, selfCode) {
  const errors = [];
  (Array.isArray(content.controls) ? content.controls : []).forEach((c) => {
    if (!c || c.type !== 'component') return;
    if (!CODE_RE.test(c.component || '')) errors.push('Control ' + (c.id || '?') + ': choose the component it shows');
    else if (selfCode && c.component === selfCode) errors.push('Control ' + (c.id || '?') + ': a component cannot contain itself');
    if (c.bind !== undefined && c.bind !== '' && !/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(String(c.bind))) errors.push('Control ' + (c.id || '?') + ': the variable prefix must be a name such as billing or order.address');
  });
  return errors;
}

function validate(content, code) {
  if (!Array.isArray(content.controls)) return ['A component needs a list of controls'];
  return validateControls(content, code);
}

// code -> content of every component the controls use, directly or through other components.
async function resolve(controls) {
  const out = {};
  let todo = used(controls);
  for (let depth = 0; todo.length && depth < MAX_DEPTH; depth++) {
    const want = todo.filter((c, i) => todo.indexOf(c) === i && !out[c]);
    if (!want.length) break;
    const rows = await db.query("SELECT code, content FROM business_resources WHERE kind = 'component' AND code IN (?)", [want]);
    todo = [];
    rows.forEach((r) => { const c = db.parse(r.content, {}); out[r.code] = c; todo = todo.concat(used(c.controls)); });
  }
  return out;
}

// The content with content.components filled in (unchanged when it uses no component).
async function attach(content) {
  if (!content || !used(content.controls).length) return content;
  return Object.assign({}, content, { components: await resolve(content.controls) });
}

module.exports = { used, validate, validateControls, resolve, attach };
