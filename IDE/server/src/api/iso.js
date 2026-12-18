'use strict';
// ISO standards: conformance self-assessment and evidence report, audit-chain verification, access reviews,
// ISO 22400 KPIs.
const express = require('express');
const auth = require('../security/auth');
const audit = require('../security/audit');
const conformance = require('../iso/conformance');
const chain = require('../iso/audit-chain');
const kpi = require('../iso/kpi22400');
const quality = require('../iso/quality');
const db = require('../core/db');
const { wrap, badRequest, HttpError } = require('../core/errors');

const r = express.Router();
const P = auth.requirePerm;

r.get('/iso/conformance', P('iso.view'), wrap(async (req, res) => {
  const only = req.query.groups ? String(req.query.groups).split(',') : null;
  res.json(await conformance.assess(only));
}));

// The evidence report: the full assessment as a file, itself recorded in the audit trail with its SHA-256.
r.get('/iso/evidence', P('iso.view'), wrap(async (req, res) => {
  const report = await conformance.assess(null);
  report.generatedBy = req.user.username;
  const body = JSON.stringify(report, null, 2);
  const sha256 = require('crypto').createHash('sha256').update(body).digest('hex');
  await audit.record(req, 'iso.evidence.export', { resourceType: 'iso', details: { sha256, score: report.score, summary: report.summary } });
  const name = 'eagle-iso-evidence-' + report.generatedAt.slice(0, 10) + '.json';
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="' + name + '"');
  res.setHeader('X-Content-SHA256', sha256);
  res.send(body);
}));

r.get('/iso/audit-chain', P('audit.view'), wrap(async (req, res) => { res.json(await chain.verify()); }));

// Recorded reviews: ISO/IEC 27001 A.5.18 access review (users.manage), ISO 9001 9.2 internal audit and 9.3 management
// review (quality.manage). The record goes to the tamper-evident audit trail; an access review stores the users and roles.
const REVIEWS = { 'access-review': ['iso.access.review', 'users.manage'], 'internal-audit': ['iso.internal.audit', 'quality.manage'], 'management-review': ['iso.management.review', 'quality.manage'] };
r.post('/iso/reviews/:kind', wrap(async (req, res, next) => {
  const k = REVIEWS[req.params.kind];
  if (!k) throw badRequest('Unknown review ' + req.params.kind);
  if (!auth.can(req.user, k[1])) throw new HttpError(403, 'Permission ' + k[1] + ' is required');
  const note = String((req.body || {}).note || '').trim().slice(0, 4000);
  if (req.params.kind !== 'access-review' && !note) throw badRequest('Describe the scope, findings and decisions');
  const details = { note };
  if (req.params.kind === 'access-review') {
    const users = await db.query('SELECT u.username, u.is_active AS active, GROUP_CONCAT(DISTINCT r.code ORDER BY r.code) AS roles FROM users u LEFT JOIN ' + require('../security/roles-sql').EFFECTIVE_ROLES + ' ur ON ur.user_id = u.id LEFT JOIN roles r ON r.id = ur.role_id GROUP BY u.id ORDER BY u.username');
    details.users = users.map((u) => ({ username: u.username, active: !!u.active, roles: u.roles ? u.roles.split(',') : [] }));
  }
  await audit.record(req, k[0], { resourceType: 'iso', details });
  res.status(201).json({ ok: true, action: k[0] });
}));

// ISO 9001 design-change review
r.get('/iso/design-changes', P('iso.view'), wrap(async (req, res) => {
  res.json({ items: await quality.designChanges({ days: req.query.days, pending: req.query.pending === '1' }) });
}));
r.post('/iso/design-changes/:source/:id(\\d+)', P('quality.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const out = await quality.reviewDesign(req.params.source, Number(req.params.id), b.decision, req.user.username, b.comment);
  await audit.change(req, 'iso.design.' + out.decision, { resourceType: 'design', resourceId: req.params.source + ':' + req.params.id, details: { comment: b.comment || null } });
  res.json(out);
}));

// ISO 9001 nonconformities and corrective actions
r.get('/iso/nonconformities', P('iso.view'), wrap(async (req, res) => { res.json({ items: await quality.listNc({ status: req.query.status }) }); }));
r.get('/iso/nonconformities/:id(\\d+)', P('iso.view'), wrap(async (req, res) => { res.json(await quality.getNc(Number(req.params.id))); }));
r.post('/iso/nonconformities', P('quality.manage'), wrap(async (req, res) => {
  const nc = await quality.createNc(req.body, req.user.username);
  await audit.change(req, 'iso.ncr.create', { resourceType: 'nonconformity', resourceId: nc.code, details: { title: nc.title, severity: nc.severity } });
  res.status(201).json(nc);
}));
r.put('/iso/nonconformities/:id(\\d+)', P('quality.manage'), wrap(async (req, res) => {
  const nc = await quality.updateNc(Number(req.params.id), req.body, req.user.username);
  await audit.change(req, 'iso.ncr.update', { resourceType: 'nonconformity', resourceId: nc.code, details: { status: nc.status } });
  res.json(nc);
}));

// ISO 4217 currencies, ISO 3166-1 countries and ISO 80000 units (pick-lists of clients other than the IDE).
r.get('/iso/formats', (req, res) => {
  const f = require('../iso/formats');
  res.json({ currencies: f.CURRENCIES, countries: f.COUNTRIES, units: f.UNITS, now: { display: f.isoDateTime(new Date()), exchange: f.isoTimestamp(new Date()) } });
});

// ISO 22400-2 KPIs
r.get('/iso/kpis', P('server.view'), (req, res) => res.json({ items: kpi.KPI_LIST }));
r.post('/iso/kpis/:id', P('server.view'), wrap(async (req, res) => {
  const b = req.body || {};
  let values = b.values || {};
  if (Array.isArray(b.intervals)) values = Object.assign({}, kpi.timeModel(b.intervals, b.from, b.to), values);
  if (kpi.ids.indexOf(req.params.id) < 0) throw badRequest('Unknown KPI ' + req.params.id);
  res.json(kpi.compute(req.params.id, values));
}));

module.exports = r;
