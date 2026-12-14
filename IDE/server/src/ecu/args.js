'use strict';
// Business Activity input/output argument definitions and validation.
// Definition: [{ name, type, required, default, description }]
const TYPES = ['string', 'number', 'integer', 'boolean', 'date', 'object', 'array', 'any'];

function normalizeDefs(defs) {
  if (defs === null || defs === undefined || defs === '') return [];
  const list = typeof defs === 'string' ? JSON.parse(defs) : defs;
  if (!Array.isArray(list)) throw new Error('Argument definitions must be a list');
  const seen = new Set();
  return list.map((d, i) => {
    if (!d || typeof d.name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(d.name)) throw new Error('Argument #' + (i + 1) + ' has an invalid name');
    if (seen.has(d.name)) throw new Error('Duplicate argument ' + d.name);
    seen.add(d.name);
    const type = d.type || 'any';
    if (TYPES.indexOf(type) < 0) throw new Error('Argument ' + d.name + ' has unknown type ' + type);
    return { name: d.name, type, required: !!d.required, default: d.default, description: d.description ? String(d.description).slice(0, 255) : '' };
  });
}

function coerce(v, type) {
  switch (type) {
    case 'string': return typeof v === 'string' ? v : (typeof v === 'number' || typeof v === 'boolean' ? String(v) : undefined);
    case 'number': { const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN); return Number.isFinite(n) ? n : undefined; }
    case 'integer': { const n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN); return Number.isInteger(n) ? n : undefined; }
    case 'boolean': if (typeof v === 'boolean') return v; if (v === 'true' || v === 1) return true; if (v === 'false' || v === 0) return false; return undefined;
    case 'date': {
      // A calendar date (YYYY-MM-DD) stays a calendar date: turning it into a UTC timestamp would shift it
      // and DATE columns reject the timestamp form. Other values become ISO timestamps.
      if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim())) { const s = v.trim(); return isNaN(new Date(s + 'T00:00:00Z').getTime()) || new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) !== s ? undefined : s; }
      const d = new Date(v); return (typeof v === 'string' || typeof v === 'number') && !isNaN(d.getTime()) ? d.toISOString() : undefined;
    }
    case 'object': return v && typeof v === 'object' && !Array.isArray(v) ? v : undefined;
    case 'array': return Array.isArray(v) ? v : undefined;
    default: return v;
  }
}

// Returns { values, errors }. Unknown keys are passed through unchanged.
function validate(defs, values, direction) {
  const list = normalizeDefs(defs);
  const src = values && typeof values === 'object' && !Array.isArray(values) ? values : {};
  const out = Object.assign({}, src);
  const errors = [];
  list.forEach((d) => {
    let v = src[d.name];
    if ((v === undefined || v === null || v === '') && d.default !== undefined && direction !== 'output') v = d.default;
    if (v === undefined || v === null || v === '') {
      if (d.required) errors.push((direction === 'output' ? 'Output ' : 'Input ') + d.name + ' is required');
      return;
    }
    const c = coerce(v, d.type);
    if (c === undefined) errors.push((direction === 'output' ? 'Output ' : 'Input ') + d.name + ' must be of type ' + d.type);
    else out[d.name] = c;
  });
  return { values: out, errors };
}

module.exports = { TYPES, normalizeDefs, validate };
