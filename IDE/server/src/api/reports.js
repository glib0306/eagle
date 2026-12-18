'use strict';
// Report files and scheduled reports. POST /reports/export makes the Excel (.xlsx) or CSV file of a report for the
// signed-in user (database.view, the user's row access); the App Runtime uses /apps/:code/reports/export (api/apps.js).
// /report-schedules: reports that run by themselves and save their file in Documents (reports.manage).
const express = require('express');
const auth = require('../security/auth');
const audit = require('../security/audit');
const db = require('../core/db');
const report = require('../reports/report');
const schedules = require('../reports/schedules');
const { wrap, HttpError } = require('../core/errors');

const r = express.Router();
const P = auth.requirePerm;

// { reportId } (a saved report) or { content, title } (the report being designed), params, format: xlsx | csv.
r.post('/reports/export', P('database.view'), wrap(async (req, res) => {
  const b = req.body || {};
  const format = b.format === 'csv' ? 'csv' : 'xlsx';
  let content = b.content; let title = String(b.title || '');
  if (b.reportId) {
    const row = await db.one("SELECT name, content FROM business_resources WHERE id = ? AND kind = 'report'", [Number(b.reportId) || 0]);
    if (!row) throw new HttpError(404, 'Report ' + b.reportId + ' not found');
    content = db.parse(row.content, {}); title = row.name;
  }
  if (!content || typeof content !== 'object') throw new HttpError(400, 'Give reportId or the report content');
  const out = await report.exportReport(content, title, b.params || {}, format, req.user.username);
  await audit.record(req, 'report.export', { resourceType: 'report', resourceId: String(content.title || title).slice(0, 100), details: { format, rows: out.rows } });
  res.json({ name: out.name, mime: out.mime, size: out.data.length, rows: out.rows, more: out.more, base64: out.data.toString('base64') });
}));

r.get('/report-schedules', P('reports.manage'), wrap(async (req, res) => { res.json({ items: await schedules.list() }); }));
r.get('/report-schedules/reports', P('reports.manage'), wrap(async (req, res) => { res.json({ items: await schedules.reports() }); }));
r.get('/report-schedules/:id', P('reports.manage'), wrap(async (req, res) => { res.json(await schedules.get(req.params.id)); }));
r.post('/report-schedules', P('reports.manage'), wrap(async (req, res) => {
  const s = await schedules.create(req.body || {}, req.user.username);
  await audit.change(req, 'report.schedule.create', { resourceType: 'report_schedule', resourceId: s.name, details: { report: s.report, schedule: s.schedule, format: s.format, recipients: s.recipients } });
  res.status(201).json(s);
}));
r.put('/report-schedules/:id', P('reports.manage'), wrap(async (req, res) => {
  const s = await schedules.update(req.params.id, req.body || {}, req.user.username);
  await audit.change(req, 'report.schedule.update', { resourceType: 'report_schedule', resourceId: s.name, details: { report: s.report, schedule: s.schedule, format: s.format, enabled: s.enabled, recipients: s.recipients } });
  res.json(s);
}));
r.delete('/report-schedules/:id', P('reports.manage'), wrap(async (req, res) => {
  const s = await schedules.remove(req.params.id);
  await audit.change(req, 'report.schedule.delete', { resourceType: 'report_schedule', resourceId: s.name });
  res.json({ deleted: true });
}));
r.post('/report-schedules/:id/run', P('reports.manage'), wrap(async (req, res) => {
  const out = await schedules.run(req.params.id, 'by ' + req.user.username);
  await audit.record(req, 'report.schedule.run', { resourceType: 'report_schedule', resourceId: String(req.params.id), outcome: out.status === 'completed' ? 'success' : 'failure', details: out });
  res.json(out);
}));

module.exports = r;
