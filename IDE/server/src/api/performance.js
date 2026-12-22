'use strict';
// SRS 6.2 performance targets on this installation (core/perf.js):
//   GET  /performance                   the targets and the saved checks with their hardware and workload (monitoring.view)
//   POST /performance/check             measures now and saves the result (monitoring.view)
//   POST /performance/samples { kind, ref, ms }   a timing from the App Runtime (form / dashboard screens); any signed-in user
const express = require('express');
const auth = require('../security/auth');
const audit = require('../security/audit');
const perf = require('../core/perf');
const { wrap, HttpError } = require('../core/errors');

const r = express.Router();
const P = auth.requirePerm;

r.get('/performance', P('monitoring.view'), wrap(async (req, res) => {
  res.json({ targets: perf.TARGETS, runs: await perf.runs(req.query.limit) });
}));

r.post('/performance/check', P('monitoring.view'), wrap(async (req, res) => {
  const headers = {};
  ['authorization', 'cookie'].forEach((h) => { if (req.headers[h]) headers[h] = req.headers[h]; });
  const out = await perf.check(headers, req.user.username);
  await audit.record(req, 'performance.check', { resourceType: 'performance', resourceId: String(out.id), details: { ok: out.ok, results: out.results.map((x) => x.id + ':' + x.p95) } });
  res.json(out);
}));

// Load test (core/loadtest.js, SRS 15.3): three levels of concurrent users, in the background; one at a time.
//   GET  /performance/load              the levels, the test running now and the saved ones (monitoring.view)
//   POST /performance/load { levels?, seconds?, users?, workflow?, workflowInput? }   starts one (server.control: it loads
//        the whole server); workflow: the code of a workflow that runs by itself, run again and again during the load
r.get('/performance/load', P('monitoring.view'), wrap(async (req, res) => {
  const lt = require('../core/loadtest');
  res.json({ levels: lt.LEVELS, status: lt.status(), runs: await lt.runs(req.query.limit) });
}));
r.post('/performance/load', P('server.control'), wrap(async (req, res) => {
  const headers = {};
  ['authorization', 'cookie'].forEach((h) => { if (req.headers[h]) headers[h] = req.headers[h]; });
  const st = await require('../core/loadtest').start(req.body || {}, headers, req.user);
  await audit.record(req, 'performance.load', { resourceType: 'performance', resourceId: 'load', details: { levels: st.levels, seconds: st.seconds, workflow: st.workflow } });
  res.status(202).json(st);
}));

r.post('/performance/samples', wrap(async (req, res) => {
  const b = req.body || {};
  if (['form', 'dashboard'].indexOf(b.kind) < 0) throw new HttpError(400, 'kind must be form or dashboard');
  const ms = Number(b.ms);
  if (!(ms >= 0 && ms <= 600000)) throw new HttpError(400, 'ms must be 0 to 600000');
  await perf.sample(b.kind, b.ref, ms, req.user.username);
  res.status(204).end();
}));

module.exports = r;
