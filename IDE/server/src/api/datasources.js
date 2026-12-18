'use strict';
// External local databases (MySQL / MariaDB servers, SQLite files): connect, test, choose the tables Eagle may read (datasources.manage); list them and their
// tables (database.view). Rows are read through POST /data/query with table ext:<source>.<table>.
const express = require('express');
const auth = require('../security/auth');
const audit = require('../security/audit');
const external = require('../resources/external');
const { wrap, badRequest } = require('../core/errors');

const r = express.Router();
const P = auth.requirePerm;

r.get('/datasources', P('database.view'), wrap(async (req, res) => { res.json({ items: await external.list() }); }));

r.post('/datasources/test', P('datasources.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  if (b.kind === 'sqlite') { if (!b.database) throw badRequest('Give the SQLite file to try'); return res.json(await external.test({ kind: 'sqlite', database: String(b.database) })); }
  if (!b.host || !b.database || !b.username) throw badRequest('Give the host, database and user to try');
  res.json(await external.test({ host: String(b.host), port: Number(b.port) || 3306, database: String(b.database), username: String(b.username), password: b.password || '' }));
}));

r.post('/datasources', P('datasources.manage'), wrap(async (req, res) => {
  const s = await external.create(req.body || {}, req.user.username);
  await audit.change(req, 'datasource.create', { resourceType: 'datasource', resourceId: s.code, details: { host: s.host, database: s.database } });
  res.status(201).json(s);
}));

r.put('/datasources/:code', P('datasources.manage'), wrap(async (req, res) => {
  const s = await external.update(req.params.code, req.body || {}, req.user.username);
  await audit.change(req, 'datasource.update', { resourceType: 'datasource', resourceId: s.code, details: { password: (req.body || {}).password !== undefined ? 'changed' : undefined } });
  res.json(s);
}));

r.delete('/datasources/:code', P('datasources.manage'), wrap(async (req, res) => {
  await external.remove(req.params.code);
  await audit.change(req, 'datasource.delete', { resourceType: 'datasource', resourceId: req.params.code });
  res.json({ ok: true });
}));

r.post('/datasources/:code/test', P('datasources.manage'), wrap(async (req, res) => { res.json(await external.testSaved(req.params.code, req.body || {})); }));

r.get('/datasources/:code/tables', P('database.view'), wrap(async (req, res) => {
  const tables = await external.schema(req.params.code, req.query.fresh === '1');
  res.json({ items: Array.from(tables.values()).map((t) => ({ name: t.name, table: t.table, view: t.view, primaryKey: t.primaryKey, columns: t.columns.map((c) => ({ name: c.name, type: c.type, columnType: c.columnType, nullable: c.nullable, label: c.label })) })) });
}));

module.exports = r;
