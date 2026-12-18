'use strict';
// ERP selling and buying (ERPNext "Selling" / "Buying"): sales and purchase invoices. Submitting one posts, in one
// transaction, to the general ledger (receivable or payable, sales or stock, tax), the party's balance and, when it
// updates stock, the stock ledgers at valuation (a sale at the bin's moving-average rate, with its cost of goods sold).
// Cancelling reverses exactly what was posted. Both extend ERP_Base's data model DM_Erp and need ERP_Accounts and ERP_Stock.
const { id, ref, money, qty, flag, rel, docStates, docHead, amended } = require('./kit');

const VERSION = '1.0.0';

function invoice(o) {
  // o: { head, line, party, partyLabel, prefix, title, priceField }
  const L = o.line;
  const VT = '"' + o.title + '"';
  const gl = (account, debit, credit, more) => ({ type: 'insert', table: 'erp_gl_entry', values: Object.assign({ posting_date: 'posting_date', account, debit, credit, voucher_type: VT, voucher_no: 'code' }, more || {}) });
  const glLine = (account, debit, credit, fetch) => ({ type: 'insert', table: 'erp_gl_entry', each: L, fetch, values: { posting_date: 'posting_date', account, debit, credit, voucher_type: VT, voucher_no: 'code' } });
  const party = (amount) => ({ type: 'insert', table: 'erp_party_entry', values: { posting_date: 'posting_date', party_id: o.party, amount, voucher_type: VT, voucher_no: 'code' } });
  const stockQty = (q) => ({ type: 'insert', table: 'erp_stock_ledger', each: L, values: { posting_date: 'posting_date', item_id: 'line.item_id', warehouse_id: 'warehouse_id', qty: q, voucher_type: VT, voucher_no: 'code' } });
  const stockValue = (v, fetch, reversal) => ({ type: 'insert', table: 'erp_stock_value', each: L, fetch,
    values: { posting_date: 'posting_date', item_id: 'line.item_id', warehouse_id: 'warehouse_id', value: v, voucher_type: VT, voucher_no: 'code', line_id: 'line.id', is_reversal: reversal ? '1' : '0' } });
  const bin = { bin: { table: 'erp_bin', key: { item_id: 'line.item_id', warehouse_id: 'warehouse_id' } } };
  const posted = { posted: { table: 'erp_stock_value', key: { voucher_type: VT, voucher_no: 'code', line_id: 'line.id', warehouse_id: 'warehouse_id', is_reversal: '0' } } };
  const cost = 'line.qty * (bin == null ? 0 : bin.valuation_rate)';
  const selling = o.kind === 'sale';
  const rules = selling ? [
    { name: 'Post the invoice', on: 'transition', transition: 'submit', actions: [
      gl('"1300"', 'grand_total', '0', { party_id: o.party }), gl('"4000"', '0', 'net_total'), gl('"2200"', '0', 'tax'), party('grand_total')] },
    // Cost first, at the bin's rate before the stock leaves, then the stock.
    { name: 'Deliver the stock', on: 'transition', transition: 'submit', when: 'update_stock', actions: [
      glLine('"5000"', cost, '0', bin), glLine('"1400"', '0', cost, bin), stockValue('-(' + cost + ')', bin), stockQty('-line.qty')] },
    { name: 'Reverse the invoice', on: 'transition', transition: 'cancel', actions: [
      gl('"1300"', '0', 'grand_total', { party_id: o.party }), gl('"4000"', 'net_total', '0'), gl('"2200"', 'tax', '0'), party('-grand_total')] },
    { name: 'Return the stock', on: 'transition', transition: 'cancel', when: 'update_stock', actions: [
      glLine('"5000"', '0', '-posted.value', posted), glLine('"1400"', '-posted.value', '0', posted), stockValue('-posted.value', posted, true), stockQty('line.qty')] }
  ] : [
    { name: 'Post the invoice', on: 'transition', transition: 'submit', actions: [
      gl('update_stock ? "1400" : "5100"', 'net_total', '0'), gl('"1500"', 'tax', '0'), gl('"2100"', '0', 'grand_total', { party_id: o.party }), party('-grand_total')] },
    { name: 'Receive the stock', on: 'transition', transition: 'submit', when: 'update_stock', actions: [stockValue('line.amount'), stockQty('line.qty')] },
    { name: 'Reverse the invoice', on: 'transition', transition: 'cancel', actions: [
      gl('update_stock ? "1400" : "5100"', '0', 'net_total'), gl('"1500"', '0', 'tax'), gl('"2100"', 'grand_total', '0', { party_id: o.party }), party('grand_total')] },
    { name: 'Return the stock', on: 'transition', transition: 'cancel', when: 'update_stock', actions: [stockQty('-line.qty'), stockValue('-posted.value', posted, true)] }
  ];
  const head = { name: o.head, label: o.title, category: 'transaction', columns: docHead(o.prefix).concat([ref(o.party, o.partyLabel), ref('warehouse_id', 'Warehouse'),
    flag('update_stock', 'Update stock', { default: 1 }), { name: 'tax_rate', label: 'Tax %', type: 'decimal', precision: 5, scale: 2, default: 0 },
    money('net_total', 'Net total', { nullable: true, rollup: { table: L, fn: 'sum', column: 'amount' } }),
    money('tax', 'Tax', { nullable: true, formula: 'round(net_total * tax_rate / 100, 2)' }), money('grand_total', 'Grand total', { nullable: true, formula: 'net_total + tax' }), amended()]),
  checks: [{ expr: o.party + ' != null && tax_rate >= 0 && (!update_stock || warehouse_id != null)', message: 'An invoice needs the ' + o.partyLabel.toLowerCase() + ', and a warehouse when it updates stock' }],
  states: docStates('net_total > 0', 'Add at least one line'),
  rules,
  print: { title: o.title + ' {code}', fields: ['code', 'posting_date', o.party, 'warehouse_id', 'status'], columns: { [L]: ['item_id', 'qty', 'rate', 'amount'] }, totals: ['net_total', 'tax', 'grand_total'],
    note: selling ? 'Thank you for your business.' : '' } };
  if (!head.print.note) delete head.print.note;
  const line = { name: L, label: o.title + ' line', category: 'transaction', columns: [id(), ref('invoice_id', o.title), ref('item_id', 'Item'), qty('qty', 'Quantity'),
    money('rate', 'Rate', { default: 0, fetchFrom: { column: 'item_id', field: o.priceField } }), money('amount', 'Amount', { nullable: true, formula: 'round(qty * rate, 2)' })],
  childOf: { table: o.head, column: 'invoice_id', label: 'Items' },
  checks: [{ expr: 'qty > 0 && rate >= 0 && item_id != null', message: 'Each line needs an item and a quantity above zero' }] };
  const relations = [rel(o.head, o.party, 'erp_party'), rel(o.head, 'warehouse_id', 'erp_warehouse'), rel(L, 'invoice_id', o.head), rel(L, 'item_id', 'erp_item')];
  return { tables: [head, line], relations };
}

function module_(o) {
  const inv = invoice(o);
  const app = {
    title: o.appTitle, domain: 'erp', description: o.description, home: 'invoices', branding: { color: o.color },
    screens: [
      { id: 'invoices', title: o.title + 's', icon: 'file', type: 'table', table: o.head, create: true, edit: true },
      { id: 'parties', title: o.partyLabel + 's', icon: 'users', type: 'table', table: 'erp_party', create: true, edit: true, filters: [{ column: 'kind', op: 'in', value: [o.partyKind, 'both'] }] },
      { id: 'items', title: 'Items', icon: 'cube', type: 'table', table: 'erp_item' },
      { id: 'bins', title: 'Stock balances', icon: 'layers', type: 'table', table: 'erp_bin' }
    ],
    menu: [{ label: o.appTitle, icon: 'file', screens: ['invoices', 'parties'] }, { label: 'Stock', icon: 'cube', screens: ['items', 'bins'] }]
  };
  return {
    manifest: {
      name: o.name, version: VERSION, description: o.description, category: 'ERP', summary: o.summary, author: 'Eagle IIMS', icon: 'file',
      project: { code: o.project, name: 'ERP ' + o.appTitle.toLowerCase(), domain: 'erp' }, requires: { eagleEngine: '*' },
      dependencies: { ERP_Base: '^1.0.0', ERP_Accounts: '^1.0.0', ERP_Stock: '^1.0.0' }
    },
    contents: {
      resources: [{ kind: 'app', code: o.appCode, name: o.appTitle, domain: 'erp', content: app }],
      extensions: [{ kind: 'datamodel', code: 'DM_Erp', description: o.title + 's and their lines', ops: [
        { op: 'append', at: 'tables', value: inv.tables }, { op: 'append', at: 'relations', value: inv.relations }] }],
      setup: { applyDataModels: true, deploy: true, business: [{ code: o.project, name: o.appTitle, category: 'ERP', accessRoles: ['erp_manager', 'erp_clerk'], projectCode: o.project }] }
    }
  };
}

const selling = module_({ kind: 'sale', name: 'ERP_Selling', project: 'ERP_SELLING', appCode: 'APP_ErpSelling', appTitle: 'Selling', color: '#1d6fa5',
  head: 'erp_sales_invoice', line: 'erp_sales_invoice_line', party: 'customer_id', partyLabel: 'Customer', partyKind: 'customer', prefix: 'SINV-', title: 'Sales Invoice', priceField: 'sale_price',
  description: 'Selling: sales invoices that post receivables, sales, tax, the customer balance and the delivered stock at valuation', summary: 'Sales invoices with stock and accounting' });
const buying = module_({ kind: 'purchase', name: 'ERP_Buying', project: 'ERP_BUYING', appCode: 'APP_ErpBuying', appTitle: 'Buying', color: '#7a3fa0',
  head: 'erp_purchase_invoice', line: 'erp_purchase_invoice_line', party: 'supplier_id', partyLabel: 'Supplier', partyKind: 'supplier', prefix: 'PINV-', title: 'Purchase Invoice', priceField: 'purchase_price',
  description: 'Buying: purchase invoices that post payables, stock or expenses, tax, the supplier balance and the received stock', summary: 'Purchase invoices with stock and accounting' });

module.exports = { selling, buying };
