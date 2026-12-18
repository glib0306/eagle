'use strict';
// ERP accounting (ERPNext "Accounts"): chart of accounts with balances, the general ledger, party balances, journal
// entries and payments. Extends ERP_Base's data model DM_Erp (Odoo-style): its tables join that model and erp_party
// gets a balance column. Submitting a document posts to the ledgers in the same transaction; cancelling posts the
// reverse; a cancelled document can be amended.
const { id, ref, text, money, date, rel, docStates, docHead, amended } = require('./kit');

const VERSION = '1.0.0';
const gl = (account, debit, credit, more) => Object.assign({ posting_date: 'posting_date', account, debit, credit, voucher_no: 'code' }, more || {});

const tables = [
  { name: 'erp_account', label: 'Account', category: 'master', columns: [text('code', 'Account', 20, { primary: true }), text('name', 'Name', 120),
    text('root_type', 'Root type', 12), money('balance', 'Balance (debit - credit)', { default: 0 })],
  checks: [{ expr: 'root_type == "asset" || root_type == "liability" || root_type == "equity" || root_type == "income" || root_type == "expense"', message: 'Root type is asset, liability, equity, income or expense' }] },
  // The general ledger: postings only (never changed); each adds debit - credit to its account's balance.
  { name: 'erp_gl_entry', label: 'General ledger entry', category: 'log', columns: [id(), date('posting_date', 'Posting date'), text('account', 'Account', 20),
    money('debit', 'Debit', { default: 0 }), money('credit', 'Credit', { default: 0 }), money('amount', 'Debit - credit', { formula: 'debit - credit' }),
    ref('party_id', 'Party'), text('voucher_type', 'Voucher type', 30), text('voucher_no', 'Voucher', 30)],
  ledger: { amount: 'amount', balance: { table: 'erp_account', column: 'balance', keys: [{ from: 'account', to: 'code' }] } } },
  // What each customer owes (positive) or each supplier is owed (negative).
  { name: 'erp_party_entry', label: 'Party ledger entry', category: 'log', columns: [id(), date('posting_date', 'Posting date'), ref('party_id', 'Party'),
    money('amount', 'Amount'), text('voucher_type', 'Voucher type', 30), text('voucher_no', 'Voucher', 30)],
  ledger: { amount: 'amount', balance: { table: 'erp_party', column: 'balance', keys: [{ from: 'party_id', to: 'id' }] } } },
  { name: 'erp_journal', label: 'Journal entry', category: 'transaction', columns: docHead('JV-').concat([text('remark', 'Remark', 200, { nullable: true }),
    money('total_debit', 'Total debit', { nullable: true, rollup: { table: 'erp_journal_line', fn: 'sum', column: 'debit' } }),
    money('total_credit', 'Total credit', { nullable: true, rollup: { table: 'erp_journal_line', fn: 'sum', column: 'credit' } }), amended()]),
  states: docStates('total_debit == total_credit && total_debit > 0', 'Total debit and total credit must be equal and above zero'),
  rules: [
    { name: 'Post to the ledger', on: 'transition', transition: 'submit', actions: [{ type: 'insert', table: 'erp_gl_entry', each: 'erp_journal_line',
      values: gl('line.account', 'line.debit', 'line.credit', { party_id: 'line.party_id', voucher_type: '"Journal Entry"' }) }] },
    { name: 'Reverse on cancel', on: 'transition', transition: 'cancel', actions: [{ type: 'insert', table: 'erp_gl_entry', each: 'erp_journal_line',
      values: gl('line.account', 'line.credit', 'line.debit', { party_id: 'line.party_id', voucher_type: '"Journal Entry"' }) }] }
  ],
  print: { title: 'Journal Entry {code}', fields: ['code', 'posting_date', 'status', 'remark'], totals: ['total_debit', 'total_credit'] } },
  { name: 'erp_journal_line', label: 'Journal entry line', category: 'transaction', columns: [id(), ref('journal_id', 'Journal entry'), text('account', 'Account', 20),
    ref('party_id', 'Party'), money('debit', 'Debit', { default: 0 }), money('credit', 'Credit', { default: 0 })],
  childOf: { table: 'erp_journal', column: 'journal_id', label: 'Accounting entries' },
  checks: [{ expr: 'debit >= 0 && credit >= 0 && (debit > 0 || credit > 0) && !(debit > 0 && credit > 0)', message: 'A line has either a debit or a credit above zero' }] },
  // Money received from a customer or paid to a supplier, through a cash or bank account.
  { name: 'erp_payment', label: 'Payment', category: 'transaction', columns: docHead('PAY-').concat([text('payment_type', 'Payment type', 10, { defaultExpr: '"receive"' }),
    ref('party_id', 'Party'), text('account', 'Paid through (cash or bank)', 20, { defaultExpr: '"1100"' }), money('amount', 'Amount'),
    text('reference', 'Reference', 60, { nullable: true }), amended()]),
  checks: [{ expr: '(payment_type == "receive" || payment_type == "pay") && amount > 0 && party_id != null', message: 'A payment receives or pays an amount above zero to a party' }],
  states: docStates(),
  rules: [
    { name: 'Receive', on: 'transition', transition: 'submit', when: 'payment_type == "receive"', actions: [
      { type: 'insert', table: 'erp_gl_entry', values: gl('account', 'amount', '0', { voucher_type: '"Payment"' }) },
      { type: 'insert', table: 'erp_gl_entry', values: gl('"1300"', '0', 'amount', { party_id: 'party_id', voucher_type: '"Payment"' }) },
      { type: 'insert', table: 'erp_party_entry', values: { posting_date: 'posting_date', party_id: 'party_id', amount: '-amount', voucher_type: '"Payment"', voucher_no: 'code' } }] },
    { name: 'Pay', on: 'transition', transition: 'submit', when: 'payment_type == "pay"', actions: [
      { type: 'insert', table: 'erp_gl_entry', values: gl('"2100"', 'amount', '0', { party_id: 'party_id', voucher_type: '"Payment"' }) },
      { type: 'insert', table: 'erp_gl_entry', values: gl('account', '0', 'amount', { voucher_type: '"Payment"' }) },
      { type: 'insert', table: 'erp_party_entry', values: { posting_date: 'posting_date', party_id: 'party_id', amount: 'amount', voucher_type: '"Payment"', voucher_no: 'code' } }] },
    { name: 'Reverse a receipt', on: 'transition', transition: 'cancel', when: 'payment_type == "receive"', actions: [
      { type: 'insert', table: 'erp_gl_entry', values: gl('account', '0', 'amount', { voucher_type: '"Payment"' }) },
      { type: 'insert', table: 'erp_gl_entry', values: gl('"1300"', 'amount', '0', { party_id: 'party_id', voucher_type: '"Payment"' }) },
      { type: 'insert', table: 'erp_party_entry', values: { posting_date: 'posting_date', party_id: 'party_id', amount: 'amount', voucher_type: '"Payment"', voucher_no: 'code' } }] },
    { name: 'Reverse a payment', on: 'transition', transition: 'cancel', when: 'payment_type == "pay"', actions: [
      { type: 'insert', table: 'erp_gl_entry', values: gl('"2100"', '0', 'amount', { party_id: 'party_id', voucher_type: '"Payment"' }) },
      { type: 'insert', table: 'erp_gl_entry', values: gl('account', 'amount', '0', { voucher_type: '"Payment"' }) },
      { type: 'insert', table: 'erp_party_entry', values: { posting_date: 'posting_date', party_id: 'party_id', amount: '-amount', voucher_type: '"Payment"', voucher_no: 'code' } }] }
  ],
  print: { title: 'Payment {code}', fields: ['code', 'posting_date', 'payment_type', 'party_id', 'account', 'reference', 'status'], totals: ['amount'] } }
];

const relations = [
  rel('erp_gl_entry', 'account', 'erp_account', 'code'), rel('erp_gl_entry', 'party_id', 'erp_party'), rel('erp_party_entry', 'party_id', 'erp_party'),
  rel('erp_journal_line', 'journal_id', 'erp_journal'), rel('erp_journal_line', 'account', 'erp_account', 'code'), rel('erp_journal_line', 'party_id', 'erp_party'),
  rel('erp_payment', 'party_id', 'erp_party'), rel('erp_payment', 'account', 'erp_account', 'code')
];

// A small standard chart of accounts; the codes the standard modules post to are fixed (1100 cash ... 5100 expenses).
const ACCOUNTS = [
  ['1100', 'Cash', 'asset'], ['1200', 'Bank', 'asset'], ['1300', 'Accounts receivable', 'asset'], ['1400', 'Stock in hand', 'asset'], ['1500', 'Input tax', 'asset'],
  ['2100', 'Accounts payable', 'liability'], ['2200', 'Output tax', 'liability'], ['3000', 'Capital', 'equity'], ['3100', 'Retained earnings', 'equity'],
  ['4000', 'Sales', 'income'], ['4100', 'Other income', 'income'], ['5000', 'Cost of goods sold', 'expense'], ['5100', 'Purchases and expenses', 'expense'], ['5200', 'Salaries', 'expense']
];

const app = {
  title: 'Accounting', domain: 'erp', description: 'Journal entries, payments, chart of accounts and the general ledger', home: 'journals', branding: { color: '#2b7a4b' },
  screens: [
    { id: 'journals', title: 'Journal entries', icon: 'list', type: 'table', table: 'erp_journal', create: true, edit: true },
    { id: 'payments', title: 'Payments', icon: 'send', type: 'table', table: 'erp_payment', create: true, edit: true },
    { id: 'accounts', title: 'Chart of accounts', icon: 'layers', type: 'table', table: 'erp_account', create: true, edit: true },
    { id: 'gl', title: 'General ledger', icon: 'report', type: 'table', table: 'erp_gl_entry' },
    { id: 'parties', title: 'Party balances', icon: 'users', type: 'table', table: 'erp_party' },
    { id: 'party_ledger', title: 'Party ledger', icon: 'history', type: 'table', table: 'erp_party_entry' }
  ],
  menu: [{ label: 'Transactions', icon: 'list', screens: ['journals', 'payments'] }, { label: 'Ledgers', icon: 'report', screens: ['accounts', 'gl', 'parties', 'party_ledger'] }]
};

module.exports = {
  manifest: {
    name: 'ERP_Accounts', version: VERSION, description: 'Accounting: chart of accounts, general ledger, party balances, journal entries and payments',
    category: 'ERP', summary: 'Double-entry accounting with submit, cancel and amend', author: 'Eagle IIMS', icon: 'report',
    project: { code: 'ERP_ACCOUNTS', name: 'ERP accounting', domain: 'erp' }, requires: { eagleEngine: '*' }, dependencies: { ERP_Base: '^1.0.0' }
  },
  contents: {
    resources: [{ kind: 'app', code: 'APP_ErpAccounts', name: 'Accounting', domain: 'erp', content: app }],
    extensions: [{ kind: 'datamodel', code: 'DM_Erp', description: 'Accounting tables; a balance on each party', ops: [
      { op: 'append', at: 'tables[name=erp_party]/columns', value: { name: 'balance', label: 'Balance (owes us)', type: 'decimal', precision: 16, scale: 2, default: 0 } },
      { op: 'append', at: 'tables', value: tables },
      { op: 'append', at: 'relations', value: relations }
    ] }],
    setup: {
      applyDataModels: true, deploy: true,
      business: [{ code: 'ERP_ACCOUNTS', name: 'Accounting', category: 'ERP', accessRoles: ['erp_manager', 'erp_clerk'], projectCode: 'ERP_ACCOUNTS' }],
      seed: [{ table: 'erp_account', key: 'code', rows: ACCOUNTS.map((a) => ({ code: a[0], name: a[1], root_type: a[2] })) }]
    }
  }
};
