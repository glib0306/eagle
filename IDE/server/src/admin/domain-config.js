'use strict';
// ERP and MES configuration (IDE administration): sections of typed settings with defaults, stored as JSON values in
// domain_settings. Business scripts read them with `await eagle.config('erp', 'numbering')`.
const db = require('../core/db');
const iso = require('../iso/formats');

// ISO 4217 currencies and ISO 80000 units as pick-lists (value = code, shown with its name).
const CURRENCY_CODES = iso.CURRENCIES.map((c) => c.code);
const CURRENCY_LABELS = iso.CURRENCIES.reduce((o, c) => Object.assign(o, { [c.code]: c.code + ' · ' + c.name }), {});
const UNIT_SYMBOLS = [''].concat(iso.UNITS.map((u) => u.symbol));
const UNIT_LABELS = iso.UNITS.reduce((o, u) => Object.assign(o, { [u.symbol]: u.symbol + ' · ' + u.name + ' (' + u.quantity.toLowerCase() + ')' }), { '': '(none)' });

const MONTHS = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12'];
const mod = (key, label) => ({ key, label, type: 'bool', default: true });

const SCHEMAS = {
  erp: {
    name: 'Enterprise Resource Planning (ERP)',
    sections: [
      { id: 'general', label: 'General Settings', icon: 'gear', fields: [
        { key: 'name', label: 'ERP name', type: 'text', default: 'Enterprise Resource Planning (ERP)' },
        { key: 'version', label: 'Version', type: 'text', default: '2.0.0' },
        { key: 'status', label: 'Status', type: 'select', options: ['active', 'inactive'], default: 'active' },
        { key: 'currency', label: 'Base currency (ISO 4217)', type: 'select', options: CURRENCY_CODES, optionLabels: CURRENCY_LABELS, default: 'CNY' },
        { key: 'fiscalYearStart', label: 'Fiscal year starts (month)', type: 'select', options: MONTHS, default: '01' },
        { key: 'costingMethod', label: 'Inventory costing', type: 'select', options: ['fifo', 'moving-average', 'standard'], default: 'moving-average' },
        { key: 'defaultWarehouse', label: 'Default warehouse', type: 'text', default: 'WH01' }
      ] },
      { id: 'modules', label: 'ERP Modules', icon: 'grid', modules: true, fields: [
        mod('finance', 'Finance & Accounting'), mod('procurement', 'Procurement'), mod('inventory', 'Inventory Management'), mod('sales', 'Sales & Distribution'),
        mod('production', 'Production Management'), mod('hr', 'Human Resources'), mod('assets', 'Asset Management'), mod('maintenance', 'Maintenance Management'),
        mod('quality', 'Quality Management'), mod('projects', 'Project Management'), mod('costing', 'Cost Management'), mod('reports', 'Reports & Analytics')
      ] },
      { id: 'processes', label: 'Business Processes', icon: 'layers', fields: [
        { key: 'purchaseApprovalLimit', label: 'Purchase approval above', type: 'number', min: 0, default: 10000 },
        { key: 'salesCreditCheck', label: 'Check customer credit on sales orders', type: 'bool', default: true },
        { key: 'autoReserveStock', label: 'Reserve stock when a sales order is confirmed', type: 'bool', default: true },
        { key: 'allowNegativeStock', label: 'Allow negative stock', type: 'bool', default: false }
      ] },
      { id: 'workflows', label: 'Workflow Configuration', icon: 'workflow', fields: [
        { key: 'purchaseOrder', label: 'Purchase order approval', type: 'workflow', default: '' },
        { key: 'salesOrder', label: 'Sales order approval', type: 'workflow', default: '' },
        { key: 'invoice', label: 'Invoice posting', type: 'workflow', default: '' },
        { key: 'goodsReceipt', label: 'Goods receipt', type: 'workflow', default: '' }
      ] },
      { id: 'masterData', label: 'Master Data', icon: 'db', fields: [
        { key: 'itemCodeLength', label: 'Item code length', type: 'number', min: 4, max: 32, default: 10 },
        { key: 'customerPrefix', label: 'Customer code prefix', type: 'text', default: 'C' },
        { key: 'supplierPrefix', label: 'Supplier code prefix', type: 'text', default: 'S' },
        { key: 'units', label: 'Units of measure', type: 'table', columns: [{ key: 'code', label: 'Code', type: 'text' }, { key: 'name', label: 'Name', type: 'text' },
          { key: 'symbol', label: 'ISO 80000 / SI symbol', type: 'select', options: UNIT_SYMBOLS, optionLabels: UNIT_LABELS }],
          default: [{ code: 'EA', name: 'Each', symbol: 'pcs' }, { code: 'KG', name: 'Kilogram', symbol: 'kg' }, { code: 'M', name: 'Metre', symbol: 'm' }, { code: 'L', name: 'Litre', symbol: 'L' }] }
      ] },
      { id: 'numbering', label: 'Numbering Rules', icon: 'hash', fields: [
        { key: 'rules', label: 'Document numbers', type: 'table', columns: [{ key: 'document', label: 'Document', type: 'text' }, { key: 'prefix', label: 'Prefix', type: 'text' },
          { key: 'dateFormat', label: 'Date part', type: 'select', options: ['', 'YYYY', 'YYYYMM', 'YYYYMMDD'] }, { key: 'digits', label: 'Digits', type: 'number', min: 2, max: 12 }],
          default: [{ document: 'Purchase order', prefix: 'PO', dateFormat: 'YYYYMM', digits: 5 }, { document: 'Sales order', prefix: 'SO', dateFormat: 'YYYYMM', digits: 5 },
            { document: 'Invoice', prefix: 'INV', dateFormat: 'YYYY', digits: 6 }, { document: 'Goods receipt', prefix: 'GR', dateFormat: 'YYYYMMDD', digits: 4 }] }
      ] },
      { id: 'templates', label: 'Document Templates', icon: 'file', fields: [
        { key: 'templates', label: 'Print templates', type: 'table', columns: [{ key: 'document', label: 'Document', type: 'text' }, { key: 'report', label: 'Report code', type: 'text' }, { key: 'copies', label: 'Copies', type: 'number', min: 1, max: 9 }],
          default: [{ document: 'Purchase order', report: '', copies: 1 }, { document: 'Invoice', report: '', copies: 2 }] }
      ] },
      { id: 'approval', label: 'Approval & Authorization', icon: 'shield', fields: [
        { key: 'rules', label: 'Approval rules', type: 'table', columns: [{ key: 'document', label: 'Document', type: 'text' }, { key: 'minAmount', label: 'From amount', type: 'number', min: 0 }, { key: 'role', label: 'Approver role', type: 'role' }],
          default: [{ document: 'Purchase order', minAmount: 10000, role: 'manager' }] }
      ] },
      { id: 'integration', label: 'Data & Integration', icon: 'link', fields: [
        { key: 'mesIntegration', label: 'Exchange orders with MES', type: 'bool', default: true },
        { key: 'cpsIntegration', label: 'Use CPS measurements', type: 'bool', default: false },
        { key: 'exportFormat', label: 'Export format', type: 'select', options: ['csv', 'json'], default: 'csv' },
        { key: 'syncIntervalMin', label: 'Sync interval (min)', type: 'number', min: 1, max: 1440, default: 15 }
      ] },
      { id: 'parameters', label: 'System Parameters', icon: 'sliders', fields: [
        { key: 'items', label: 'Parameters', type: 'table', columns: [{ key: 'key', label: 'Key', type: 'text' }, { key: 'value', label: 'Value', type: 'text' }, { key: 'description', label: 'Description', type: 'text' }], default: [] }
      ] },
      { id: 'deployment', label: 'Deployment & Version', icon: 'package', fields: [
        { key: 'project', label: 'Implementing project', type: 'project', default: '' },
        { key: 'releaseNotes', label: 'Release notes', type: 'textarea', default: '' }
      ] }
    ]
  },
  mes: {
    name: 'Manufacturing Execution System (MES)',
    sections: [
      { id: 'general', label: 'General Settings', icon: 'gear', fields: [
        { key: 'name', label: 'MES name', type: 'text', default: 'Manufacturing Execution System (MES)' },
        { key: 'version', label: 'Version', type: 'text', default: '2.0.0' },
        { key: 'status', label: 'Status', type: 'select', options: ['active', 'inactive'], default: 'active' },
        { key: 'shiftsPerDay', label: 'Shifts per day', type: 'number', min: 1, max: 4, default: 2 },
        { key: 'firstShiftStart', label: 'First shift starts', type: 'text', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', default: '08:00' }
      ] },
      { id: 'modules', label: 'MES Modules', icon: 'grid', modules: true, fields: [
        mod('production', 'Production Management'), mod('scheduling', 'Scheduling & Dispatching'), mod('sop', 'Work Instruction (SOP)'), mod('dataCollection', 'Shop Floor Data Collection'),
        mod('equipment', 'Equipment Management'), mod('quality', 'Quality Management'), mod('traceability', 'Traceability (Lot / Serial)'), mod('oee', 'OEE & Performance'),
        mod('alarms', 'Alarms & Events'), mod('reports', 'Reports & Analytics')
      ] },
      { id: 'workCenters', label: 'Work Centers', icon: 'factory', fields: [
        { key: 'items', label: 'Work centers', type: 'table', columns: [{ key: 'code', label: 'Code', type: 'text' }, { key: 'name', label: 'Name', type: 'text' }, { key: 'capacityPerHour', label: 'Capacity / h', type: 'number', min: 0 }], default: [] }
      ] },
      { id: 'productionLines', label: 'Production Lines', icon: 'route', fields: [
        { key: 'items', label: 'Production lines', type: 'table', columns: [{ key: 'code', label: 'Code', type: 'text' }, { key: 'name', label: 'Name', type: 'text' }, { key: 'workCenter', label: 'Work center', type: 'text' }, { key: 'status', label: 'Status', type: 'select', options: ['active', 'idle', 'maintenance'] }], default: [] }
      ] },
      { id: 'operations', label: 'Operations (Routing)', icon: 'layers', fields: [
        { key: 'items', label: 'Operations', type: 'table', columns: [{ key: 'code', label: 'Code', type: 'text' }, { key: 'name', label: 'Name', type: 'text' }, { key: 'workCenter', label: 'Work center', type: 'text' }, { key: 'stdMinutes', label: 'Std. minutes', type: 'number', min: 0 }], default: [] }
      ] },
      { id: 'orders', label: 'Production Orders', icon: 'list', fields: [
        { key: 'prefix', label: 'Order number prefix', type: 'text', default: 'WO' },
        { key: 'autoRelease', label: 'Release orders automatically', type: 'bool', default: false },
        { key: 'overproductionPct', label: 'Allowed overproduction (%)', type: 'number', min: 0, max: 100, default: 5 },
        { key: 'releaseWorkflow', label: 'Release workflow', type: 'workflow', default: '' }
      ] },
      { id: 'dispatching', label: 'Dispatching & Scheduling', icon: 'calendar', fields: [
        { key: 'method', label: 'Dispatch rule', type: 'select', options: ['fifo', 'priority', 'due-date', 'shortest-job'], default: 'priority' },
        { key: 'horizonDays', label: 'Scheduling horizon (days)', type: 'number', min: 1, max: 90, default: 7 }
      ] },
      { id: 'dataCollection', label: 'Data Collection (Shop Floor)', icon: 'db', fields: [
        { key: 'sampleIntervalSec', label: 'Sample interval (s)', type: 'number', min: 1, max: 3600, default: 10 },
        { key: 'storeRaw', label: 'Store raw device values', type: 'bool', default: true },
        { key: 'deviceGroup', label: 'Device group (code)', type: 'text', default: '' }
      ] },
      { id: 'equipment', label: 'Equipment & Resources', icon: 'wrench', fields: [
        { key: 'maintenanceIntervalDays', label: 'Preventive maintenance every (days)', type: 'number', min: 1, max: 3650, default: 90 },
        { key: 'downtimeReasonRequired', label: 'Downtime reason required', type: 'bool', default: true }
      ] },
      { id: 'quality', label: 'Quality Management', icon: 'shield', fields: [
        { key: 'samplingPlan', label: 'Sampling plan', type: 'select', options: ['none', 'aql-1.0', 'aql-2.5', '100%'], default: 'aql-2.5' },
        { key: 'defectCodes', label: 'Defect codes', type: 'table', columns: [{ key: 'code', label: 'Code', type: 'text' }, { key: 'description', label: 'Description', type: 'text' }], default: [{ code: 'D01', description: 'Dimension out of tolerance' }, { code: 'D02', description: 'Surface defect' }] }
      ] },
      { id: 'traceability', label: 'Traceability (Lot/Serial)', icon: 'qr', fields: [
        { key: 'lotPattern', label: 'Lot number pattern', type: 'text', default: 'LOT-{YYYYMMDD}-{####}' },
        { key: 'serialPattern', label: 'Serial number pattern', type: 'text', default: 'SN{YY}{######}' },
        { key: 'genealogy', label: 'Record genealogy (parent / child lots)', type: 'bool', default: true }
      ] },
      { id: 'oee', label: 'Performance (OEE)', icon: 'chart', fields: [
        { key: 'targetOee', label: 'Target OEE (%)', type: 'number', min: 0, max: 100, default: 85 },
        { key: 'plannedDowntimeMin', label: 'Planned downtime per shift (min)', type: 'number', min: 0, max: 480, default: 30 }
      ] },
      { id: 'alerts', label: 'Alerts & Events', icon: 'bell', fields: [
        { key: 'escalationMin', label: 'Escalate unacknowledged alarms after (min)', type: 'number', min: 1, max: 1440, default: 15 },
        { key: 'escalationRole', label: 'Escalate to role', type: 'role', default: 'production_manager' }
      ] },
      { id: 'integration', label: 'Integration & Parameters', icon: 'link', fields: [
        { key: 'erpSync', label: 'Receive orders from ERP', type: 'bool', default: true },
        { key: 'cpsSource', label: 'Collect data from CPS devices', type: 'bool', default: true },
        { key: 'project', label: 'Implementing project', type: 'project', default: '' },
        { key: 'parameters', label: 'Parameters', type: 'table', columns: [{ key: 'key', label: 'Key', type: 'text' }, { key: 'value', label: 'Value', type: 'text' }], default: [] }
      ] }
    ]
  }
};

const DOMAINS = Object.keys(SCHEMAS);
const clone = (v) => JSON.parse(JSON.stringify(v));
function section(domain, id) { const s = SCHEMAS[domain]; return s ? s.sections.find((x) => x.id === id) : null; }

// Options of the dynamic field types, from BizDB.
async function dynamicOptions(domain) {
  const [wf, roles, projects] = await Promise.all([
    db.query('SELECT code, name, domain FROM business_workflows ORDER BY code'),
    db.query('SELECT code, name FROM roles ORDER BY name'),
    db.query('SELECT code, name, domain FROM business_projects ORDER BY code')
  ]);
  return {
    workflow: wf.filter((w) => w.domain === domain || w.domain === 'common').map((w) => ({ value: w.code, label: w.code + ' · ' + w.name })),
    role: roles.map((r) => ({ value: r.code, label: r.name })),
    project: projects.filter((p) => p.domain === domain || p.domain === 'common').map((p) => ({ value: p.code, label: p.code + ' · ' + p.name }))
  };
}

async function stored(domain) {
  const rows = await db.query('SELECT section, setting_key AS k, value, updated_by AS updatedBy, updated_at AS updatedAt FROM domain_settings WHERE domain = ?', [domain]);
  return rows;
}

// Values of every section, defaults merged with what is stored.
async function values(domain) {
  const schema = SCHEMAS[domain]; if (!schema) return null;
  const rows = await stored(domain);
  const out = {};
  schema.sections.forEach((s) => {
    out[s.id] = {};
    s.fields.forEach((f) => {
      const r = rows.find((x) => x.section === s.id && x.k === f.key);
      out[s.id][f.key] = r ? db.parse(r.value, clone(f.default)) : clone(f.default);
    });
  });
  const last = rows.reduce((a, r) => (!a || new Date(r.updatedAt) > new Date(a.updatedAt) ? r : a), null);
  return { values: out, lastChange: last ? { by: last.updatedBy, at: last.updatedAt } : null, customised: rows.length };
}

async function read(domain, sectionId) {
  const v = await values(String(domain));
  if (!v) throw new Error('Unknown configuration domain: ' + domain);
  if (!sectionId) return v.values;
  if (!(sectionId in v.values)) throw new Error('Unknown ' + domain + ' configuration section: ' + sectionId);
  return v.values[sectionId];
}

function checkScalar(f, label, v, opts, errors) {
  const t = f.type;
  if (t === 'bool') { if (typeof v !== 'boolean') errors.push(label + ' must be true or false'); return v; }
  if (t === 'number') {
    const n = typeof v === 'number' ? v : Number(v);
    if (v === '' || v === null || !Number.isFinite(n)) { errors.push(label + ' must be a number'); return v; }
    if (f.min !== undefined && n < f.min) errors.push(label + ' must be at least ' + f.min);
    if (f.max !== undefined && n > f.max) errors.push(label + ' must be at most ' + f.max);
    return n;
  }
  const s = v === null || v === undefined ? '' : String(v);
  if (s.length > (t === 'textarea' ? 20000 : 500)) errors.push(label + ' is too long');
  if (t === 'select' && f.options.indexOf(s) < 0) errors.push(label + ' must be one of ' + f.options.filter(Boolean).join(', '));
  if ((t === 'workflow' || t === 'role' || t === 'project') && s && !opts[t].some((o) => o.value === s)) errors.push(label + ': ' + s + ' does not exist');
  if (f.pattern && s && !new RegExp(f.pattern).test(s)) errors.push(label + ' has the wrong format');
  return s;
}

// Validates a { section: { key: value } } patch; returns cleaned values and errors.
async function validate(domain, patch) {
  const schema = SCHEMAS[domain];
  const errors = []; const clean = {};
  if (!patch || typeof patch !== 'object') return { errors: ['Values are required'], clean };
  const opts = await dynamicOptions(domain);
  Object.keys(patch).forEach((sid) => {
    const s = section(domain, sid);
    if (!s) { errors.push('Unknown section ' + sid); return; }
    const vals = patch[sid] || {};
    clean[sid] = {};
    Object.keys(vals).forEach((k) => {
      const f = s.fields.find((x) => x.key === k);
      if (!f) { errors.push(s.label + ': unknown setting ' + k); return; }
      const label = s.label + ' / ' + f.label;
      if (f.type === 'table') {
        const rows = vals[k];
        if (!Array.isArray(rows)) { errors.push(label + ' must be a list'); return; }
        if (rows.length > 500) { errors.push(label + ': at most 500 rows'); return; }
        clean[sid][k] = rows.map((row, i) => {
          const o = {};
          f.columns.forEach((c) => { o[c.key] = checkScalar(c, label + ' row ' + (i + 1) + ' ' + c.label, row ? row[c.key] : undefined, opts, errors); });
          return o;
        });
        const first = f.columns[0].key;
        const seen = new Set();
        clean[sid][k].forEach((row, i) => { const key = String(row[first] || ''); if (!key) errors.push(label + ' row ' + (i + 1) + ': ' + f.columns[0].label + ' is required'); else if (seen.has(key)) errors.push(label + ': duplicate ' + key); seen.add(key); });
      } else clean[sid][k] = checkScalar(f, label, vals[k], opts, errors);
    });
  });
  return { errors, clean };
}

async function save(domain, clean, username) {
  await db.transaction(async (tx) => {
    for (const sid of Object.keys(clean)) {
      for (const k of Object.keys(clean[sid])) {
        await tx.query('INSERT INTO domain_settings (domain, section, setting_key, value, updated_by) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value), updated_by = VALUES(updated_by)',
          [domain, sid, k, JSON.stringify(clean[sid][k]), username]);
      }
    }
  });
}

async function reset(domain, sectionId) {
  if (sectionId) await db.query('DELETE FROM domain_settings WHERE domain = ? AND section = ?', [domain, sectionId]);
  else await db.query('DELETE FROM domain_settings WHERE domain = ?', [domain]);
}

// The schema sent to the IDE, with the options of dynamic fields filled in.
async function describe(domain) {
  const schema = clone(SCHEMAS[domain]);
  const opts = await dynamicOptions(domain);
  const fill = (f) => { if (opts[f.type]) f.options = [{ value: '', label: '(none)' }].concat(opts[f.type]); };
  schema.sections.forEach((s) => s.fields.forEach((f) => { fill(f); (f.columns || []).forEach(fill); }));
  return schema;
}

module.exports = { SCHEMAS, DOMAINS, describe, values, read, validate, save, reset, section };
