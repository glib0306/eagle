'use strict';
// Express application. The same app serves the Eagle Engine console (console port) and the
// REST API for the Eagle IIMS IDE and the App Runtime (API port, with CORS).
const fs = require('fs');
const path = require('path');
const express = require('express');
const rateLimit = require('../core/ratelimit');
const config = require('../core/config');
const paths = require('../core/paths');
const log = require('../core/logger').child('API');
const auth = require('../security/auth');
const license = require('../security/license');
const { HttpError } = require('../core/errors');

// The Windows exe of an application loads the Eagle App Runtime from these origins. They sign in with
// a bearer token (no cookies), so answering them cannot leak a browser session.
const RUNTIME_ORIGINS = ['eagle-app://app', 'http://app.eagle.local'];

function cors(req, res, next) {
  const origin = req.headers.origin;
  if (origin) {
    const allowed = RUNTIME_ORIGINS.indexOf(origin) >= 0 || config.get().network.corsOrigins.some((o) => origin === o || origin.indexOf(o + ':') === 0);
    if (allowed) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Requested-With');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Max-Age', '600');
    }
  }
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
}

function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
}

// Versioned REST API: /api/v1/... is version 1, the current one; /api/... stays the same version 1 for existing
// clients. Every API answer names its version (header X-Eagle-API-Version); other versions are refused clearly.
const API_VERSIONS = [1];
function apiVersion(req, res, next) {
  const m = /^\/api\/v(\d+)(\/.*|$)/.exec(req.url);
  if (m) {
    const v = Number(m[1]);
    if (API_VERSIONS.indexOf(v) < 0) { res.status(404).json({ error: 'API version ' + v + ' is not supported (supported: ' + API_VERSIONS.join(', ') + ')' }); return; }
    req.url = '/api' + (m[2] || '/');
  }
  if (req.url === '/api' || req.url.indexOf('/api/') === 0) res.setHeader('X-Eagle-API-Version', String(API_VERSIONS[API_VERSIONS.length - 1]));
  next();
}

function create(kind) {
  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);
  app.use(apiVersion);
  app.use(securityHeaders);
  app.use(require('../core/tls').guard);
  app.use(auth.networkFilter);
  if (kind === 'api') app.use(cors);
  app.use('/api/packages/import', express.text({ type: '*/*', limit: '50mb' }));
  app.use('/api/settings/import', express.text({ type: '*/*', limit: '1mb' }));
  app.use('/api/security/advisories', express.text({ type: '*/*', limit: '100mb' })); // advisory databases are large
  app.use('/api/documents', express.json({ limit: '36mb' })); // uploads: 25 MB files as base64
  app.use(express.json({ limit: '5mb' }));

  app.use('/api', (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  app.use('/api', rateLimit.perIp); // core/ratelimit.js: per address, sign-in, per user
  app.use('/api', require('./public'));
  app.use('/api', require('./license'));
  app.use('/api/auth', rateLimit.signIn, license.requireLicense, require('./auth'));
  app.use('/api', auth.authenticate);
  app.use('/api', rateLimit.perUser);
  app.use('/api', license.requireRole);
  app.use('/api', require('./dashboard'));
  app.use('/api', require('./ecu'));
  app.use('/api', require('./catalog'));
  app.use('/api', require('./services'));
  app.use('/api', require('./projects'));
  app.use('/api', require('./resources'));
  app.use('/api', require('./datasources'));
  app.use('/api', require('./documents'));
  app.use('/api', require('./reports'));
  app.use('/api', require('./access-policies'));
  app.use('/api', require('./ai'));
  app.use('/api', require('./docs'));
  app.use('/api', require('./performance'));
  app.use('/api', require('./devices'));
  app.use('/api', require('./cps-programs'));
  app.use('/api', require('./models'));
  app.use('/api', require('./monitoring'));
  app.use('/api', require('./logs'));
  app.use('/api', require('./security'));
  app.use('/api', require('./settings'));
  app.use('/api', require('./admin'));
  app.use('/api', require('./admin-ops'));
  app.use('/api', require('./iso'));
  app.use('/api', require('./terminal'));
  app.use('/api', require('./apps'));
  app.use('/api', require('./downloads').router);
  app.use('/api', (req, res, next) => next(new HttpError(404, 'API endpoint not found: ' + req.method + ' ' + req.path)));

  // Eagle App Runtime: the web edition of every application (/run/#/<APP_CODE>), on the console and API ports.
  const runIndex = path.join(paths.RUNTIME_DIST, 'index.html');
  app.get('/run', (req, res) => {
    // Express matches /run and /run/ alike; the page needs the slash for its relative asset paths.
    if (!/\/$/.test(req.originalUrl.split('?')[0])) return res.redirect(302, '/run/');
    if (fs.existsSync(runIndex)) { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(runIndex); }
    else res.status(503).type('text').send('The Eagle App Runtime is not built. Run: npm run build:runtime');
  });
  app.use('/run', express.static(paths.RUNTIME_DIST, { index: false, maxAge: '1h', setHeaders: (res, file) => { if (/(sw\.js|manifest\.json|files\.json|eagle-app\.json)$/.test(file)) res.setHeader('Cache-Control', 'no-cache'); } }));
  app.get('/run/:code([A-Za-z][A-Za-z0-9_.-]{0,99})', (req, res) => res.redirect(302, '/run/#/' + req.params.code));
  // Released Windows editions published by the Eagle IIMS IDE, for installing on the local network.
  app.use('/get', require('./downloads').publicRouter);

  // The web port's front page is the App Runtime: the engine is administered in the Eagle IIMS IDE, not in a browser.
  if (kind === 'console') app.get('/', (req, res) => res.redirect(302, '/run/'));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    let status = err.status || err.statusCode || 500;
    if (err.type === 'entity.parse.failed') status = 400;
    if (err.type === 'entity.too.large') status = 413;
    if (status >= 500) log.error(req.method + ' ' + req.originalUrl + ' failed', err);
    const body = { error: status >= 500 && !err.expose && !(err instanceof HttpError) ? 'Internal server error: ' + err.message : err.message };
    if (err.details) body.details = err.details;
    if (!res.headersSent) res.status(status).json(body);
  });
  return app;
}

module.exports = { create };
