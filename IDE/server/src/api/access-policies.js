'use strict';
// Access policies (security/abac.js): read with users.view, change with security.manage; every change is audited.
// GET /access-policies/explain?username= shows a user's attributes and the restrictions that apply to them.
const express = require('express');
const auth = require('../security/auth');
const audit = require('../security/audit');
const abac = require('../security/abac');
const { wrap, HttpError } = require('../core/errors');

const r = express.Router();
const P = auth.requirePerm;

r.get('/access-policies', P('users.view'), wrap(async (req, res) => { res.json({ items: await abac.list(), attributes: abac.ATTRIBUTES }); }));
r.get('/access-policies/explain', P('users.view'), wrap(async (req, res) => {
  const u = String(req.query.username || '').trim();
  if (!u) throw new HttpError(400, 'Give the user name');
  res.json(await abac.explain(u));
}));
r.post('/access-policies', P('security.manage'), wrap(async (req, res) => {
  const p = await abac.create(req.body || {}, req.user.username);
  await audit.change(req, 'access_policy.create', { resourceType: 'access_policy', resourceId: p.name, details: p });
  res.status(201).json(p);
}));
r.put('/access-policies/:id', P('security.manage'), wrap(async (req, res) => {
  const p = await abac.update(req.params.id, req.body || {}, req.user.username);
  await audit.change(req, 'access_policy.update', { resourceType: 'access_policy', resourceId: p.name, details: p });
  res.json(p);
}));
r.delete('/access-policies/:id', P('security.manage'), wrap(async (req, res) => {
  const p = await abac.remove(req.params.id);
  await audit.change(req, 'access_policy.delete', { resourceType: 'access_policy', resourceId: p.name });
  res.json({ deleted: true });
}));

module.exports = r;
