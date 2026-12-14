'use strict';
// License status and activation (mounted before sign-in, so an unlicensed Eagle Engine can be activated).
//  GET    /api/license   status, machine ID of this computer, allowed functions (no sign-in needed)
//  POST   /api/license   { code } installs a license. Without a valid license this is allowed from this computer
//                        only; replacing a valid license needs a signed-in user with settings.manage.
//  DELETE /api/license   removes the license (settings.manage)
const express = require('express');
const netutil = require('../core/netutil');
const auth = require('../security/auth');
const audit = require('../security/audit');
const license = require('../security/license');
const { wrap, HttpError } = require('../core/errors');

const r = express.Router();

r.get('/license', wrap(async (req, res) => { res.json(await license.status()); }));

// Signed-in user with settings.manage, or (without a valid license) anyone at this computer.
function canChange(req, res, next) {
  if (!license.valid() && netutil.isLoopback(req.socket.remoteAddress) && !auth.tokenFrom(req)) return next();
  auth.authenticate(req, res, (err) => {
    if (err) return next(license.valid() || err.status !== 401 ? err : new HttpError(403, 'Install the first license on the Eagle Engine computer'));
    auth.requirePerm('settings.manage')(req, res, next);
  });
}

r.post('/license', canChange, wrap(async (req, res) => {
  const before = license.valid();
  const v = license.install(String((req.body || {}).code || ''));
  await audit.change(req, 'license.install', {
    user: req.user || { id: null, username: 'local' }, resourceType: 'license', resourceId: v.license.id,
    details: { role: v.license.role, licensee: v.license.name, expires: v.license.exp, replaced: before ? before.id : null }
  });
  res.json(await license.status());
}));

r.delete('/license', auth.authenticate, auth.requirePerm('settings.manage'), wrap(async (req, res) => {
  const before = license.valid();
  license.remove();
  await audit.change(req, 'license.remove', { resourceType: 'license', resourceId: before ? before.id : null });
  res.json(await license.status());
}));

module.exports = r;
