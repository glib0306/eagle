'use strict';
// Audit trail. Audit records are append-only (there is no API to delete them) and tamper-evident (iso/audit-chain.js).
const db = require('../core/db');
const log = require('../core/logger').child('Audit');

let broadcast = null;

function clientIp(req) {
  return req ? require('../core/netutil').normalizeIp(req.socket && req.socket.remoteAddress) : null;
}

// category: login | operation | change | violation
async function record(req, action, opts) {
  const o = opts || {};
  const user = o.user || (req && req.user) || null;
  const row = {
    user_id: user ? user.id : null,
    username: user ? user.username : (o.username || null),
    ip: o.ip || clientIp(req),
    action,
    category: o.category || 'operation',
    resource_type: o.resourceType || null,
    resource_id: o.resourceId !== undefined && o.resourceId !== null ? String(o.resourceId) : null,
    outcome: o.outcome || 'success',
    details: o.details === undefined ? null : (typeof o.details === 'string' ? o.details : JSON.stringify(o.details))
  };
  try {
    await require('../iso/audit-chain').append(row); // hash-chained: ISO/IEC 27001 A.8.15
    if (broadcast) broadcast(row);
  } catch (e) {
    log.error('Failed to write audit record ' + action, e);
  }
}

const change = (req, action, opts) => record(req, action, Object.assign({ category: 'change' }, opts));
const violation = (req, action, opts) => record(req, action, Object.assign({ category: 'violation', outcome: 'denied' }, opts));

module.exports = { record, change, violation, setBroadcast: (fn) => { broadcast = fn; }, clientIp };
