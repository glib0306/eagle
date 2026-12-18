'use strict';
// ERP manufacturing (ERPNext "Manufacturing"): bills of materials and work orders. Submitting a work order
// manufactures: it consumes the materials of its bill of materials (scaled to the quantity) from the source
// warehouse at their valuation rate, collects that cost in the order's work-in-progress balance and puts the finished
// goods into the target warehouse at that cost. Cancelling reverses exactly what was posted. Extends DM_Erp; needs
// ERP_Stock (its ledgers) and ERP_Base.
const { id, ref, text, money, qty, rel, docStates, docHead, amended } = require('./kit');

const VERSION = '1.0.0';
const VT = '"Work Order"';
// The materials of the order's bill of materials, one rule action run per material (line.<column>).
const BOM_ITEMS = { table: 'erp_bom_item', match: { bom_id: 'bom_id' } };
const bom = { bom: { table: 'erp_bom', key: { id: 'bom_id' } } };
const need = 'line.qty * qty / bom.quantity';
const rate = '(bin == null ? 0 : bin.valuation_rate)';
const binOf = (item, wh) => ({ table: 'erp_bin', key: { item_id: item, warehouse_id: wh } });
const stockValue = (each, fetch, item, wh, value, lineId, reversal) => ({ type: 'insert', table: 'erp_stock_value', each, fetch,
  values: { posting_date: 'posting_date', item_id: item, warehouse_id: wh, value, voucher_type: VT, voucher_no: 'code', line_id: lineId, is_reversal: reversal ? '1' : '0' } });
const stockQty = (each, fetch, item, wh, q) => ({ type: 'insert', table: 'erp_stock_ledger', each, fetch, values: { posting_date: 'posting_date', item_id: item, warehouse_id: wh, qty: q, voucher_type: VT, voucher_no: 'code' } });
const wip = (each, fetch, value) => ({ type: 'insert', table: 'erp_wip_entry', each, fetch, values: { posting_date: 'posting_date', work_order_id: 'id', value, voucher_no: 'code' } });
// The finished goods' own value posting is told apart from the materials' by a negative line id (the order's id).
const postedMaterial = { posted: { table: 'erp_stock_value', key: { voucher_type: VT, voucher_no: 'code', line_id: 'line.id', warehouse_id: 'source_warehouse_id', is_reversal: '0' } } };
const postedProduct = { posted: { table: 'erp_stock_value', key: { voucher_type: VT, voucher_no: 'code', line_id: '-id', warehouse_id: 'target_warehouse_id', is_reversal: '0' } } };
const wipRow = { w: { table: 'erp_wip', key: { work_order_id: 'id' } } };

const tables = [
  { name: 'erp_bom', label: 'Bill of materials', category: 'master', columns: docHead('BOM-').concat([ref('item_id', 'Item made'), qty('quantity', 'Quantity made', { default: 1 }),
    money('material_cost', 'Material cost (standard)', { nullable: true, rollup: { table: 'erp_bom_item', fn: 'sum', column: 'amount' } }),
    { name: 'unit_cost', label: 'Cost per unit', type: 'decimal', precision: 16, scale: 4, nullable: true, formula: 'quantity > 0 ? round(material_cost / quantity, 4) : 0' }, amended()]),
  checks: [{ expr: 'item_id != null && quantity > 0', message: 'A bill of materials makes an item, in a quantity above zero' }],
  // Submitted, a bill of materials is fixed (work orders use it); a change is an amendment.
  states: docStates('material_cost > 0', 'Add the materials first'),
  print: { title: 'Bill of Materials {code}', fields: ['code', 'item_id', 'quantity', 'status'], totals: ['material_cost', 'unit_cost'] } },
  { name: 'erp_bom_item', label: 'Material', category: 'master', columns: [id(), ref('bom_id', 'Bill of materials'), ref('item_id', 'Material'), qty('qty', 'Quantity'),
    { name: 'rate', label: 'Standard rate', type: 'decimal', precision: 16, scale: 4, default: 0, fetchFrom: { column: 'item_id', field: 'purchase_price' } },
    money('amount', 'Amount', { nullable: true, formula: 'round(qty * rate, 2)' })],
  childOf: { table: 'erp_bom', column: 'bom_id', label: 'Materials' },
  checks: [{ expr: 'item_id != null && qty > 0', message: 'Each material needs an item and a quantity above zero' }] },
  // Work in progress: the cost collected by a work order while it consumes materials.
  { name: 'erp_wip', label: 'Work in progress', category: 'log', columns: [id(), ref('work_order_id', 'Work order'), money('value', 'Value', { default: 0 })],
    indexes: [{ name: 'ux_erp_wip', columns: ['work_order_id'], unique: true }] },
  { name: 'erp_wip_entry', label: 'Work in progress entry', category: 'log', columns: [id(), { name: 'posting_date', label: 'Posting date', type: 'date' }, ref('work_order_id', 'Work order'),
    money('value', 'Value change'), text('voucher_no', 'Voucher', 30)],
  ledger: { amount: 'value', balance: { table: 'erp_wip', column: 'value', keys: [{ from: 'work_order_id', to: 'work_order_id' }] } } },
  { name: 'erp_work_order', label: 'Work order', category: 'transaction', columns: docHead('WO-').concat([ref('item_id', 'Item to make'),
    ref('bom_id', 'Bill of materials'), qty('qty', 'Quantity to make'), ref('source_warehouse_id', 'Materials from'), ref('target_warehouse_id', 'Finished goods to'),
    amended()]),
  checks: [{ expr: 'item_id != null && bom_id != null && qty > 0 && source_warehouse_id != null && target_warehouse_id != null', message: 'A work order needs the item, its bill of materials, a quantity and both warehouses' }],
  states: docStates(),
  rules: [
    // Cost first (the bins' rates before anything leaves), then the quantities; then the finished goods at that cost.
    { name: 'Manufacture', on: 'transition', transition: 'submit', actions: [
      wip(BOM_ITEMS, Object.assign({}, bom, { bin: binOf('line.item_id', 'source_warehouse_id') }), need + ' * ' + rate),
      stockValue(BOM_ITEMS, Object.assign({}, bom, { bin: binOf('line.item_id', 'source_warehouse_id') }), 'line.item_id', 'source_warehouse_id', '-(' + need + ' * ' + rate + ')', 'line.id'),
      stockQty(BOM_ITEMS, bom, 'line.item_id', 'source_warehouse_id', '-(' + need + ')'),
      stockValue(undefined, wipRow, 'item_id', 'target_warehouse_id', 'w == null ? 0 : w.value', '-id'),
      stockQty(undefined, undefined, 'item_id', 'target_warehouse_id', 'qty'),
      wip(undefined, wipRow, 'w == null ? 0 : -w.value')] },
    { name: 'Reverse the manufacture', on: 'transition', transition: 'cancel', actions: [
      stockQty(undefined, undefined, 'item_id', 'target_warehouse_id', '-qty'),
      stockValue(undefined, postedProduct, 'item_id', 'target_warehouse_id', '-posted.value', '-id', true),
      stockValue(BOM_ITEMS, postedMaterial, 'line.item_id', 'source_warehouse_id', '-posted.value', 'line.id', true),
      stockQty(BOM_ITEMS, bom, 'line.item_id', 'source_warehouse_id', need)] }
  ],
  print: { title: 'Work Order {code}', fields: ['code', 'posting_date', 'item_id', 'bom_id', 'qty', 'source_warehouse_id', 'target_warehouse_id', 'status'] } }
];

const relations = [
  rel('erp_bom', 'item_id', 'erp_item'), rel('erp_bom_item', 'bom_id', 'erp_bom'), rel('erp_bom_item', 'item_id', 'erp_item'),
  rel('erp_wip', 'work_order_id', 'erp_work_order'), rel('erp_wip_entry', 'work_order_id', 'erp_work_order'),
  rel('erp_work_order', 'item_id', 'erp_item'), rel('erp_work_order', 'bom_id', 'erp_bom'),
  rel('erp_work_order', 'source_warehouse_id', 'erp_warehouse'), rel('erp_work_order', 'target_warehouse_id', 'erp_warehouse')
];

const app = {
  title: 'Manufacturing', domain: 'erp', description: 'Bills of materials and work orders', home: 'orders', branding: { color: '#b0541c' },
  screens: [
    { id: 'orders', title: 'Work orders', icon: 'gear', type: 'table', table: 'erp_work_order', create: true, edit: true },
    { id: 'boms', title: 'Bills of materials', icon: 'layers', type: 'table', table: 'erp_bom', create: true, edit: true },
    { id: 'bins', title: 'Stock balances', icon: 'boxes', type: 'table', table: 'erp_bin' },
    { id: 'items', title: 'Items', icon: 'cube', type: 'table', table: 'erp_item', create: true, edit: true }
  ],
  menu: [{ label: 'Production', icon: 'gear', screens: ['orders', 'boms'] }, { label: 'Stock', icon: 'boxes', screens: ['bins', 'items'] }]
};

module.exports = {
  manifest: {
    name: 'ERP_Manufacturing', version: VERSION, description: 'Manufacturing: bills of materials and work orders that consume materials at valuation and produce finished goods at cost',
    category: 'ERP', summary: 'Bills of materials and work orders', author: 'Eagle IIMS', icon: 'gear',
    project: { code: 'ERP_MANUFACTURING', name: 'ERP manufacturing', domain: 'erp' }, requires: { eagleEngine: '*' },
    dependencies: { ERP_Base: '^1.0.0', ERP_Stock: '^1.0.0' }
  },
  contents: {
    resources: [{ kind: 'app', code: 'APP_ErpManufacturing', name: 'Manufacturing', domain: 'erp', content: app }],
    extensions: [{ kind: 'datamodel', code: 'DM_Erp', description: 'Bills of materials, work orders and work in progress', ops: [
      { op: 'append', at: 'tables', value: tables }, { op: 'append', at: 'relations', value: relations }] }],
    setup: { applyDataModels: true, deploy: true, business: [{ code: 'ERP_MANUFACTURING', name: 'Manufacturing', category: 'ERP', accessRoles: ['erp_manager', 'erp_clerk'], projectCode: 'ERP_MANUFACTURING' }] }
  }
};
