'use strict';
// ERP foundation (ERPNext "Setup" / "Stock masters"): parties (customers and suppliers), items, units and warehouses,
// the ERP permissions and roles. The other standard ERP modules extend its data model DM_Erp.
const { id, text, money, flag, rel } = require('./kit');

const VERSION = '1.0.0';
const model = {
  tables: [
    { name: 'erp_uom', label: 'Unit of measure', category: 'reference', columns: [text('code', 'Unit', 16, { primary: true }), text('name', 'Name', 60)] },
    { name: 'erp_party', label: 'Party', category: 'master', columns: [id(), text('code', 'Code', 20, { unique: true, sequence: { prefix: 'P-', pad: 4 } }), text('name', 'Name', 120),
      text('kind', 'Kind', 12, { defaultExpr: '"customer"' }), text('email', 'E-mail', 120, { nullable: true }), text('phone', 'Phone', 40, { nullable: true }),
      { name: 'address', label: 'Address', type: 'text', nullable: true }, text('tax_id', 'Tax ID', 40, { nullable: true })],
    checks: [{ expr: 'kind == "customer" || kind == "supplier" || kind == "both"', message: 'Kind is customer, supplier or both' }] },
    { name: 'erp_item', label: 'Item', category: 'master', columns: [id(), text('code', 'Item code', 30, { unique: true }), text('name', 'Name', 120),
      text('uom', 'Unit', 16, { defaultExpr: '"Nos"' }), text('item_group', 'Item group', 40, { nullable: true }), flag('is_stock', 'Stock item', { default: 1 }),
      money('sale_price', 'Selling price', { default: 0 }), money('purchase_price', 'Buying price', { default: 0 })],
    checks: [{ expr: 'sale_price >= 0 && purchase_price >= 0', message: 'Prices cannot be negative' }] },
    { name: 'erp_warehouse', label: 'Warehouse', category: 'master', columns: [id(), text('code', 'Code', 20, { unique: true }), text('name', 'Name', 120)] }
  ],
  relations: [rel('erp_item', 'uom', 'erp_uom', 'code')]
};

const app = {
  title: 'ERP masters', domain: 'erp', description: 'Customers, suppliers, items, units and warehouses', home: 'parties', branding: { color: '#1f6fb2' },
  screens: [
    { id: 'parties', title: 'Customers & suppliers', icon: 'users', type: 'table', table: 'erp_party', create: true, edit: true },
    { id: 'items', title: 'Items', icon: 'boxes', type: 'table', table: 'erp_item', create: true, edit: true },
    { id: 'warehouses', title: 'Warehouses', icon: 'building', type: 'table', table: 'erp_warehouse', create: true, edit: true },
    { id: 'uoms', title: 'Units', icon: 'ruler', type: 'table', table: 'erp_uom', create: true, edit: true }
  ],
  menu: [{ label: 'Masters', icon: 'boxes', screens: ['parties', 'items', 'warehouses', 'uoms'] }]
};

const RUN = ['executions.run', 'executions.view'];
module.exports = {
  manifest: {
    name: 'ERP_Base', version: VERSION, description: 'ERP foundation: customers and suppliers, items, units and warehouses; the ERP roles',
    category: 'ERP', summary: 'Masters every ERP module builds on', author: 'Eagle IIMS', icon: 'boxes',
    project: { code: 'ERP_BASE', name: 'ERP foundation', domain: 'erp' }, requires: { eagleEngine: '*' }, dependencies: {}
  },
  contents: {
    resources: [
      { kind: 'datamodel', code: 'DM_Erp', name: 'ERP data model', domain: 'erp', content: model },
      { kind: 'app', code: 'APP_ErpMasters', name: 'ERP masters', domain: 'erp', content: app }
    ],
    setup: {
      applyDataModels: true, deploy: true,
      permissions: [{ code: 'erp.post', description: 'Submit and cancel ERP documents (they post to the ledgers)' }],
      roles: [
        { code: 'erp_manager', name: 'ERP manager', description: 'Enters and submits ERP documents (standard ERP modules)', permissions: ['erp.post'].concat(RUN) },
        { code: 'erp_clerk', name: 'ERP clerk', description: 'Enters ERP documents as drafts (standard ERP modules)', permissions: RUN }
      ],
      business: [{ code: 'ERP_BASE', name: 'ERP masters', category: 'ERP', accessRoles: ['erp_manager', 'erp_clerk'], projectCode: 'ERP_BASE' }],
      seed: [
        { table: 'erp_uom', key: 'code', rows: [{ code: 'Nos', name: 'Number' }, { code: 'Kg', name: 'Kilogram' }, { code: 'L', name: 'Litre' }, { code: 'm', name: 'Metre' }, { code: 'Box', name: 'Box' }, { code: 'Hour', name: 'Hour' }] },
        { table: 'erp_warehouse', key: 'code', rows: [{ code: 'MAIN', name: 'Main store' }, { code: 'FG', name: 'Finished goods' }] }
      ]
    }
  }
};
