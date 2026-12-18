'use strict';
// ERP stock (ERPNext "Stock"): stock per item and warehouse (bins) with moving-average valuation, kept by two ledgers
// (quantity and value), and stock entries (receipt, issue, transfer). An issue or transfer goes out at the bin's
// valuation rate; cancelling reverses exactly what was posted (each value posting is found again by its line).
// Extends ERP_Base's data model DM_Erp.
const { id, ref, text, money, qty, date, rel, docStates, docHead, amended } = require('./kit');

const VERSION = '1.0.0';

// The stock ledgers, shared by every module that moves stock (selling and buying post to them too).
const tables = [
  { name: 'erp_bin', label: 'Stock balance', category: 'master', columns: [id(), ref('item_id', 'Item'), ref('warehouse_id', 'Warehouse'),
    qty('qty', 'Quantity', { default: 0 }), money('value', 'Stock value', { default: 0 }),
    { name: 'valuation_rate', label: 'Valuation rate', type: 'decimal', precision: 16, scale: 4, nullable: true, formula: 'qty == 0 ? 0 : round(value / qty, 4)' }],
  indexes: [{ name: 'ux_erp_bin', columns: ['item_id', 'warehouse_id'], unique: true }] },
  { name: 'erp_stock_ledger', label: 'Stock ledger entry', category: 'log', columns: [id(), date('posting_date', 'Posting date'), ref('item_id', 'Item'), ref('warehouse_id', 'Warehouse'),
    qty('qty', 'Quantity change'), text('voucher_type', 'Voucher type', 30), text('voucher_no', 'Voucher', 30)],
  ledger: { amount: 'qty', balance: { table: 'erp_bin', column: 'qty', keys: [{ from: 'item_id', to: 'item_id' }, { from: 'warehouse_id', to: 'warehouse_id' }] }, nonNegative: true } },
  // One value posting per line and warehouse (and one reversal): cancelling finds the posting it reverses.
  { name: 'erp_stock_value', label: 'Stock value entry', category: 'log', columns: [id(), date('posting_date', 'Posting date'), ref('item_id', 'Item'), ref('warehouse_id', 'Warehouse'),
    money('value', 'Value change'), text('voucher_type', 'Voucher type', 30), text('voucher_no', 'Voucher', 30), ref('line_id', 'Line'),
    { name: 'is_reversal', label: 'Reversal', type: 'boolean', default: 0 }],
  indexes: [{ name: 'ux_erp_stock_value', columns: ['voucher_type', 'voucher_no', 'line_id', 'warehouse_id', 'is_reversal'], unique: true }],
  ledger: { amount: 'value', balance: { table: 'erp_bin', column: 'value', keys: [{ from: 'item_id', to: 'item_id' }, { from: 'warehouse_id', to: 'warehouse_id' }] } } }
];

// Postings of one line moving `sign` * line.qty in or out of a warehouse (wh: an expression), at `rate`.
const VT = '"Stock Entry"';
const moveQty = (wh, q) => ({ type: 'insert', table: 'erp_stock_ledger', each: 'erp_stock_entry_line', values: { posting_date: 'posting_date', item_id: 'line.item_id', warehouse_id: wh, qty: q, voucher_type: VT, voucher_no: 'code' } });
const moveValue = (wh, v, fetch, reversal) => ({ type: 'insert', table: 'erp_stock_value', each: 'erp_stock_entry_line', fetch,
  values: { posting_date: 'posting_date', item_id: 'line.item_id', warehouse_id: wh, value: v, voucher_type: VT, voucher_no: 'code', line_id: 'line.id', is_reversal: reversal ? '1' : '0' } });
const binAt = (wh) => ({ bin: { table: 'erp_bin', key: { item_id: 'line.item_id', warehouse_id: wh } } });
const posted = (wh) => ({ posted: { table: 'erp_stock_value', key: { voucher_type: VT, voucher_no: 'code', line_id: 'line.id', warehouse_id: wh, is_reversal: '0' } } });

tables.push(
  { name: 'erp_stock_entry', label: 'Stock entry', category: 'transaction', columns: docHead('STE-').concat([text('purpose', 'Purpose', 10, { defaultExpr: '"receipt"' }),
    ref('from_warehouse_id', 'From warehouse'), ref('to_warehouse_id', 'To warehouse'), text('remark', 'Remark', 200, { nullable: true }),
    money('total_value', 'Total value', { nullable: true, rollup: { table: 'erp_stock_entry_line', fn: 'sum', column: 'amount' } }), amended()]),
  checks: [{ expr: '(purpose == "receipt" && to_warehouse_id != null) || (purpose == "issue" && from_warehouse_id != null) || (purpose == "transfer" && from_warehouse_id != null && to_warehouse_id != null && from_warehouse_id != to_warehouse_id)',
    message: 'A receipt needs the warehouse it goes to, an issue the warehouse it comes from, a transfer two different warehouses' }],
  states: docStates(),
  rules: [
    // Valuation first (the bin's rate before the quantity changes), then the quantity.
    { name: 'Receive', on: 'transition', transition: 'submit', when: 'purpose == "receipt"', actions: [moveValue('to_warehouse_id', 'line.amount'), moveQty('to_warehouse_id', 'line.qty')] },
    { name: 'Issue', on: 'transition', transition: 'submit', when: 'purpose == "issue"', actions: [
      moveValue('from_warehouse_id', '-(line.qty * (bin == null ? 0 : bin.valuation_rate))', binAt('from_warehouse_id')), moveQty('from_warehouse_id', '-line.qty')] },
    { name: 'Transfer', on: 'transition', transition: 'submit', when: 'purpose == "transfer"', actions: [
      moveValue('to_warehouse_id', 'line.qty * (bin == null ? 0 : bin.valuation_rate)', binAt('from_warehouse_id')),
      moveValue('from_warehouse_id', '-(line.qty * (bin == null ? 0 : bin.valuation_rate))', binAt('from_warehouse_id')),
      moveQty('from_warehouse_id', '-line.qty'), moveQty('to_warehouse_id', 'line.qty')] },
    { name: 'Reverse a receipt', on: 'transition', transition: 'cancel', when: 'purpose == "receipt"', actions: [
      moveQty('to_warehouse_id', '-line.qty'), moveValue('to_warehouse_id', '-posted.value', posted('to_warehouse_id'), true)] },
    { name: 'Reverse an issue', on: 'transition', transition: 'cancel', when: 'purpose == "issue"', actions: [
      moveValue('from_warehouse_id', '-posted.value', posted('from_warehouse_id'), true), moveQty('from_warehouse_id', 'line.qty')] },
    { name: 'Reverse a transfer', on: 'transition', transition: 'cancel', when: 'purpose == "transfer"', actions: [
      moveQty('to_warehouse_id', '-line.qty'), moveQty('from_warehouse_id', 'line.qty'),
      moveValue('to_warehouse_id', '-posted.value', posted('to_warehouse_id'), true), moveValue('from_warehouse_id', '-posted.value', posted('from_warehouse_id'), true)] }
  ],
  print: { title: 'Stock Entry {code}', fields: ['code', 'posting_date', 'purpose', 'from_warehouse_id', 'to_warehouse_id', 'remark', 'status'], totals: ['total_value'] } },
  { name: 'erp_stock_entry_line', label: 'Stock entry line', category: 'transaction', columns: [id(), ref('stock_entry_id', 'Stock entry'), ref('item_id', 'Item'), qty('qty', 'Quantity'),
    { name: 'rate', label: 'Rate', type: 'decimal', precision: 16, scale: 4, default: 0, fetchFrom: { column: 'item_id', field: 'purchase_price' } },
    money('amount', 'Amount', { nullable: true, formula: 'round(qty * rate, 2)' })],
  childOf: { table: 'erp_stock_entry', column: 'stock_entry_id', label: 'Items' },
  checks: [{ expr: 'qty > 0 && rate >= 0 && item_id != null', message: 'Each line needs an item and a quantity above zero' }] }
);

const relations = [
  rel('erp_bin', 'item_id', 'erp_item'), rel('erp_bin', 'warehouse_id', 'erp_warehouse'),
  rel('erp_stock_ledger', 'item_id', 'erp_item'), rel('erp_stock_ledger', 'warehouse_id', 'erp_warehouse'),
  rel('erp_stock_value', 'item_id', 'erp_item'), rel('erp_stock_value', 'warehouse_id', 'erp_warehouse'),
  rel('erp_stock_entry', 'from_warehouse_id', 'erp_warehouse'), rel('erp_stock_entry', 'to_warehouse_id', 'erp_warehouse'),
  rel('erp_stock_entry_line', 'stock_entry_id', 'erp_stock_entry'), rel('erp_stock_entry_line', 'item_id', 'erp_item')
];

const app = {
  title: 'Stock', domain: 'erp', description: 'Stock entries, stock balances and the stock ledger', home: 'entries', branding: { color: '#8a5a12' },
  screens: [
    { id: 'entries', title: 'Stock entries', icon: 'boxes', type: 'table', table: 'erp_stock_entry', create: true, edit: true },
    { id: 'bins', title: 'Stock balances', icon: 'layers', type: 'table', table: 'erp_bin' },
    { id: 'ledger', title: 'Stock ledger', icon: 'history', type: 'table', table: 'erp_stock_ledger' },
    { id: 'values', title: 'Stock value ledger', icon: 'report', type: 'table', table: 'erp_stock_value' },
    { id: 'items', title: 'Items', icon: 'cube', type: 'table', table: 'erp_item', create: true, edit: true }
  ],
  menu: [{ label: 'Stock', icon: 'boxes', screens: ['entries', 'bins', 'ledger', 'values'] }, { label: 'Masters', icon: 'cube', screens: ['items'] }]
};

module.exports = {
  manifest: {
    name: 'ERP_Stock', version: VERSION, description: 'Stock: receipts, issues and transfers; stock per item and warehouse with moving-average valuation',
    category: 'ERP', summary: 'Inventory with valuation and a stock ledger', author: 'Eagle IIMS', icon: 'boxes',
    project: { code: 'ERP_STOCK', name: 'ERP stock', domain: 'erp' }, requires: { eagleEngine: '*' }, dependencies: { ERP_Base: '^1.0.0' }
  },
  contents: {
    resources: [{ kind: 'app', code: 'APP_ErpStock', name: 'Stock', domain: 'erp', content: app }],
    extensions: [{ kind: 'datamodel', code: 'DM_Erp', description: 'Stock balances, stock ledgers and stock entries', ops: [
      { op: 'append', at: 'tables', value: tables }, { op: 'append', at: 'relations', value: relations }] }],
    setup: {
      applyDataModels: true, deploy: true,
      business: [{ code: 'ERP_STOCK', name: 'Stock', category: 'ERP', accessRoles: ['erp_manager', 'erp_clerk'], projectCode: 'ERP_STOCK' }]
    }
  }
};
