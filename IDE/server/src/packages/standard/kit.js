'use strict';
// Helpers the standard modules are written with: columns, documents (a header with states, amend and print, and its
// lines) and the common setup of an ERP module. A standard module is a plain package (manifest + contents); the
// module store offers it like an .epkg file in the store folder (packages/modules.js).
const id = () => ({ name: 'id', type: 'int', primary: true, autoIncrement: true });
const ref = (name, label) => ({ name, label, type: 'int', nullable: true });
const text = (name, label, length, more) => Object.assign({ name, label, type: 'varchar', length: length || 120 }, more || {});
const money = (name, label, more) => Object.assign({ name, label, type: 'decimal', precision: 16, scale: 2 }, more || {});
const qty = (name, label, more) => Object.assign({ name, label, type: 'decimal', precision: 14, scale: 3 }, more || {});
const date = (name, label, more) => Object.assign({ name, label, type: 'date' }, more || {});
const flag = (name, label, more) => Object.assign({ name, label, type: 'boolean' }, more || {});
const rel = (fromTable, fromColumn, toTable, toColumn) => ({ id: fromTable + '.' + fromColumn, from: { table: fromTable, column: fromColumn }, to: { table: toTable, column: toColumn || 'id' } });

// The life of a submittable document (ERPNext): draft -> submitted (locked) -> cancelled (locked), amended from cancelled.
function docStates(guard, message) {
  const submit = { name: 'submit', label: 'Submit', from: ['draft'], to: 'submitted', permission: 'erp.post' };
  if (guard) { submit.guard = guard; submit.message = message; }
  return {
    column: 'status', initial: 'draft',
    states: [{ name: 'draft', label: 'Draft' }, { name: 'submitted', label: 'Submitted', locked: true }, { name: 'cancelled', label: 'Cancelled', locked: true }],
    transitions: [submit, { name: 'cancel', label: 'Cancel', from: ['submitted'], to: 'cancelled', permission: 'erp.post' }],
    amend: { from: ['cancelled'], column: 'amended_from' }
  };
}
// The columns every document header has: its number (from a sequence), the posting date, the state and the amendment link.
function docHead(prefix) {
  return [id(), text('code', 'Number', 30, { unique: true, sequence: { prefix, pad: 5 } }), date('posting_date', 'Posting date', { defaultExpr: 'today()' }),
    text('status', 'Status', 12)];
}
const amended = () => ref('amended_from', 'Amended from');

module.exports = { id, ref, text, money, qty, date, flag, rel, docStates, docHead, amended };
