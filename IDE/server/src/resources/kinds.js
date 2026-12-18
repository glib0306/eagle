'use strict';
// Kinds of business resources and validation of their content (used by the resources API and by packages).
const datamodel = require('./datamodel');
const apps = require('./apps');
const visuals = require('./visuals');
const programConfig = require('../cps/program-config');
const dmn = require('../ecu/dmn');

const KINDS = ['form', 'page', 'report', 'datamodel', 'api', 'map', 'spreadsheet', 'dashboard', 'ioconfig', 'testsuite', 'app', 'scene', 'cpsconfig', 'decision', 'plugin', 'component'];
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const SEG_RE = /^(:[A-Za-z_][A-Za-z0-9_]*|[A-Za-z0-9_.-]+)$/;
const ACTIVITY_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,99}$/;

// API definition: { endpoints: [{ method, path, activity, description, enabled }] } (enabled: false = not served)
function validateApi(c) {
  const errors = [];
  if (!Array.isArray(c.endpoints)) return ['API definition needs a list of endpoints'];
  const seen = new Set();
  c.endpoints.forEach((e, i) => {
    const w = 'Endpoint #' + (i + 1);
    if (!e || METHODS.indexOf(e.method) < 0) { errors.push(w + ': method must be one of ' + METHODS.join(', ')); return; }
    const path = String(e.path || '');
    if (path[0] !== '/' || path.split('/').slice(1).some((s) => !SEG_RE.test(s))) errors.push(w + ': path must look like /orders or /orders/:id');
    if (!ACTIVITY_RE.test(e.activity || '')) errors.push(w + ': choose the Business Activity it runs');
    const key = e.method + ' ' + path.replace(/:[^/]+/g, ':');
    if (seen.has(key)) errors.push(w + ': duplicate endpoint ' + e.method + ' ' + path);
    seen.add(key);
  });
  return errors;
}

// code: the resource's own code, when known (a component may not contain itself).
function validateContent(kind, content, code) {
  if (KINDS.indexOf(kind) < 0) return ['Kind must be one of ' + KINDS.join(', ')];
  if (!content || typeof content !== 'object' || Array.isArray(content)) return ['Content must be a JSON object'];
  if (kind === 'datamodel') return datamodel.validate(content);
  if (kind === 'api') return validateApi(content);
  if (kind === 'app') return apps.validate(content);
  if (kind === 'scene') return visuals.validateScene(content);
  if (kind === 'map') return visuals.validateMap(content);
  if (kind === 'cpsconfig') return programConfig.validate(content);
  if (kind === 'decision') return dmn.validate(content);
  if (kind === 'plugin') return require('./plugins').validate(content);
  if (kind === 'component') return require('./components').validate(content, code);
  if (kind === 'form' || kind === 'page' || kind === 'dashboard') return require('./components').validateControls(content);
  return [];
}

module.exports = { KINDS, METHODS, validateContent };
