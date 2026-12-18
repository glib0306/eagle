'use strict';
// API rate limiting (SRS API rate limits): token buckets kept in memory.
//  - every /api request, per client address (anonymous floods, bad tokens);
//  - sign-in requests (/api/auth: login, two-step code, first setup), per address, much lower;
//  - signed-in requests, per user (after authentication), so one busy client cannot starve the others.
// Requests from this computer (loopback: the IDE, local services) are not limited unless exemptLocal is off.
// Over the limit: 429 with Retry-After; limited responses carry X-RateLimit-Limit / X-RateLimit-Remaining.
// The first refusal of a client in a minute is written to the audit trail as a violation.
const config = require('./config');
const netutil = require('./netutil');

const buckets = new Map(); // key -> { tokens, at, limit, refused, lastAudit }
const stats = { refused: 0, since: new Date().toISOString() };
const MAX_KEYS = 50000;

function settings() {
  return Object.assign({ enabled: true, perIpPerMinute: 1200, perUserPerMinute: 600, authPerMinute: 20, burst: 200, exemptLocal: true }, config.get().security.rateLimit || {});
}

// Takes one token from the bucket of key (capacity: burst, refill: perMinute / 60 per second).
// Returns { ok, remaining, retryAfter (s) }.
function take(key, perMinute, burst) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b) {
    if (buckets.size >= MAX_KEYS) sweep(true);
    b = { tokens: burst, at: now, limit: perMinute, refused: 0, lastAudit: 0 };
    buckets.set(key, b);
  }
  b.tokens = Math.min(burst, b.tokens + ((now - b.at) / 60000) * perMinute);
  b.at = now; b.limit = perMinute;
  if (b.tokens >= 1) { b.tokens -= 1; return { ok: true, remaining: Math.floor(b.tokens), bucket: b }; }
  b.refused++; stats.refused++;
  return { ok: false, remaining: 0, retryAfter: Math.max(1, Math.ceil(((1 - b.tokens) * 60) / perMinute)), bucket: b };
}

// Drops buckets that are full again (idle clients); hard: also the oldest half when the map is too big.
function sweep(hard) {
  const now = Date.now();
  buckets.forEach((b, k) => { if (now - b.at > 120000) buckets.delete(k); });
  if (hard && buckets.size >= MAX_KEYS) Array.from(buckets.keys()).slice(0, Math.floor(buckets.size / 2)).forEach((k) => buckets.delete(k));
}
setInterval(() => sweep(false), 60000).unref();

function refuse(req, res, r, what, key) {
  res.setHeader('Retry-After', String(r.retryAfter));
  res.setHeader('X-RateLimit-Limit', String(r.bucket.limit));
  res.setHeader('X-RateLimit-Remaining', '0');
  if (Date.now() - r.bucket.lastAudit > 60000) {
    r.bucket.lastAudit = Date.now();
    require('../security/audit').violation(req, 'api.rate_limited', { resourceType: 'api', resourceId: key.slice(0, 100), details: { limit: what, perMinute: r.bucket.limit, path: req.originalUrl.split('?')[0].slice(0, 200) } }).catch(() => undefined);
  }
  res.status(429).json({ error: 'Too many requests (' + what + '): try again in ' + r.retryAfter + ' s' });
}

function exempt(req, s) { return !s.enabled || (s.exemptLocal && netutil.isLoopback(req.socket.remoteAddress)); }
const ipOf = (req) => netutil.normalizeIp(req.socket.remoteAddress);

// Every /api request, per address.
function perIp(req, res, next) {
  const s = settings();
  if (exempt(req, s)) return next();
  const key = 'ip:' + ipOf(req);
  // The address bucket holds a minute of requests (several users may share one address); burst is for users.
  const r = take(key, s.perIpPerMinute, s.perIpPerMinute);
  if (!r.ok) return refuse(req, res, r, 'address', key);
  next();
}
// Sign-in requests, per address (the bucket holds at most one minute of requests).
function signIn(req, res, next) {
  const s = settings();
  if (req.method !== 'POST' || exempt(req, s)) return next();
  const key = 'auth:' + ipOf(req);
  const r = take(key, s.authPerMinute, s.authPerMinute);
  if (!r.ok) return refuse(req, res, r, 'sign-in', key);
  next();
}
// Signed-in requests, per user (after authentication).
function perUser(req, res, next) {
  const s = settings();
  if (exempt(req, s) || !req.user) return next();
  const key = 'user:' + req.user.username;
  const r = take(key, s.perUserPerMinute, Math.max(s.burst, 1));
  res.setHeader('X-RateLimit-Limit', String(s.perUserPerMinute));
  res.setHeader('X-RateLimit-Remaining', String(r.remaining));
  if (!r.ok) return refuse(req, res, r, 'user', key);
  next();
}

// Clients that were refused recently, for Sessions & Security.
function status() {
  const now = Date.now();
  const items = [];
  buckets.forEach((b, k) => { if (b.refused && now - b.at < 600000) items.push({ key: k, refused: b.refused, perMinute: b.limit, tokens: Math.floor(b.tokens), lastAt: new Date(b.at).toISOString() }); });
  items.sort((a, b) => b.refused - a.refused);
  return { settings: settings(), refused: stats.refused, since: stats.since, clients: buckets.size, throttled: items.slice(0, 100) };
}
function reset() { buckets.clear(); }

module.exports = { perIp, signIn, perUser, status, reset, take };
