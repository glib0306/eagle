'use strict';
// Encrypted connections (TLS) for Eagle Engine: an HTTPS listener next to the plain ones, so computers on the network
// reach the REST API, the App Runtime (/run) and downloads (/get) encrypted. The certificate is the administrator's
// (certFile / keyFile, PEM) or one Eagle Engine makes itself (self-signed, RSA 2048, SHA-256, 10 years) for this
// computer's names and addresses; clients then trust it by its fingerprint or by installing the certificate.
// config network.tls: { enabled, port, certFile, keyFile, requireForRemote }
// requireForRemote: plain HTTP from other computers is refused (this computer keeps using HTTP).
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const config = require('./config');
const paths = require('./paths');
const netutil = require('./netutil');

// ---- DER (just what an X.509 certificate needs) ----
function len(n) {
  if (n < 0x80) return Buffer.from([n]);
  const b = []; while (n > 0) { b.unshift(n & 0xff); n >>= 8; }
  return Buffer.from([0x80 | b.length].concat(b));
}
const tlv = (tag, body) => Buffer.concat([Buffer.from([tag]), len(body.length), body]);
const seq = (...items) => tlv(0x30, Buffer.concat(items));
const set = (...items) => tlv(0x31, Buffer.concat(items));
const ctx = (n, body, constructed) => tlv((constructed === false ? 0x80 : 0xa0) | n, body);
function int(buf) { let b = Buffer.from(buf); if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]); return tlv(0x02, b); }
function oid(s) {
  const p = s.split('.').map(Number);
  const out = [40 * p[0] + p[1]];
  p.slice(2).forEach((v) => { const b = [v & 0x7f]; v = Math.floor(v / 128); while (v > 0) { b.unshift(0x80 | (v & 0x7f)); v = Math.floor(v / 128); } out.push(...b); });
  return tlv(0x06, Buffer.from(out));
}
const utf8 = (s) => tlv(0x0c, Buffer.from(String(s), 'utf8'));
const octets = (b) => tlv(0x04, b);
const bits = (b) => tlv(0x03, Buffer.concat([Buffer.from([0]), b]));
const NULL = Buffer.from([0x05, 0x00]);
function time(d) {
  const p = (n) => ('0' + n).slice(-2);
  const y = d.getUTCFullYear();
  const s = p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + p(d.getUTCHours()) + p(d.getUTCMinutes()) + p(d.getUTCSeconds()) + 'Z';
  return y < 2050 ? tlv(0x17, Buffer.from(String(y).slice(2) + s)) : tlv(0x18, Buffer.from(y + s));
}
function name(cn) { return seq(set(seq(oid('2.5.4.3'), utf8(cn))), set(seq(oid('2.5.4.10'), utf8('Eagle IIMS')))); }
function ipBytes(ip) {
  if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return Buffer.from(ip.split('.').map(Number));
  return null; // IPv6 addresses are left to DNS names
}

// A self-signed server certificate for the names and addresses given. Returns { key, cert } in PEM.
function selfSigned(commonName, names, ips, years) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const sigAlg = seq(oid('1.2.840.113549.1.1.11'), NULL);
  const serial = crypto.randomBytes(16); serial[0] &= 0x7f; if (!serial[0]) serial[0] = 1;
  const from = new Date(Date.now() - 3600e3);
  const to = new Date(from.getTime()); to.setUTCFullYear(to.getUTCFullYear() + (years || 10));
  const alt = Buffer.concat(names.map((n) => ctx(2, Buffer.from(n, 'ascii'), false)).concat(ips.map(ipBytes).filter(Boolean).map((b) => ctx(7, b, false))));
  const ext = (id, critical, value) => seq(oid(id), critical ? Buffer.from([0x01, 0x01, 0xff]) : Buffer.alloc(0), octets(value));
  const extensions = ctx(3, seq(
    ext('2.5.29.17', false, seq(alt)),
    ext('2.5.29.19', true, seq()),                                   // basic constraints: not a CA
    // no key usage extension: with it, OpenSSL 1.1.1 (Node 12) stalls verifying a self-signed certificate trusted directly
    ext('2.5.29.37', false, seq(oid('1.3.6.1.5.5.7.3.1')))           // extended key usage: server authentication
  ));
  const tbs = seq(ctx(0, int(Buffer.from([2]))), int(serial), sigAlg, name(commonName), seq(time(from), time(to)), name(commonName),
    publicKey.export({ type: 'spki', format: 'der' }), extensions);
  const signature = crypto.sign('sha256', tbs, privateKey);
  const der = seq(tbs, sigAlg, bits(signature));
  const pem = (label, b) => '-----BEGIN ' + label + '-----\n' + b.toString('base64').match(/.{1,64}/g).join('\n') + '\n-----END ' + label + '-----\n';
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }), cert: pem('CERTIFICATE', der), notAfter: to.toISOString() };
}

function derOf(pem) { const m = /-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/.exec(pem); return m ? Buffer.from(m[1].replace(/\s+/g, ''), 'base64') : null; }
function fingerprint(pem) { const d = derOf(pem); return d ? crypto.createHash('sha256').update(d).digest('hex').toUpperCase().match(/.{2}/g).join(':') : null; }

// The names and IPv4 addresses of this computer (for the certificate Eagle Engine makes).
function localNames() {
  const ips = ['127.0.0.1'];
  const ifs = os.networkInterfaces();
  Object.keys(ifs).forEach((k) => (ifs[k] || []).forEach((a) => { if (a.family === 'IPv4' && !a.internal && ips.indexOf(a.address) < 0) ips.push(a.address); }));
  const names = ['localhost', os.hostname()].filter((n, i, a) => n && /^[A-Za-z0-9.-]+$/.test(n) && a.indexOf(n) === i);
  return { names, ips };
}

function settings() {
  return Object.assign({ enabled: false, port: 46443, certFile: '', keyFile: '', requireForRemote: false }, config.get().network.tls || {});
}
const ownFiles = () => ({ cert: path.join(paths.CONFIG_DIR, 'tls-cert.pem'), key: path.join(paths.CONFIG_DIR, 'tls-key.pem'), meta: path.join(paths.CONFIG_DIR, 'tls-cert.json') });

// The key and certificate to serve: the configured files, else the made one (made again when missing, expiring within
// 30 days, or made for other names and addresses).
function credentials() {
  const s = settings();
  if (s.certFile || s.keyFile) {
    if (!s.certFile || !s.keyFile) throw new Error('TLS needs both the certificate file and the key file');
    return { cert: fs.readFileSync(paths.resolve(s.certFile), 'utf8'), key: fs.readFileSync(paths.resolve(s.keyFile), 'utf8'), source: 'files' };
  }
  const f = ownFiles(); const want = localNames();
  let meta = null; try { meta = JSON.parse(fs.readFileSync(f.meta, 'utf8')); } catch (e) { meta = null; }
  const fresh = meta && fs.existsSync(f.cert) && fs.existsSync(f.key) && new Date(meta.notAfter).getTime() - Date.now() > 30 * 86400e3 &&
    JSON.stringify(meta.names) === JSON.stringify(want.names) && JSON.stringify(meta.ips) === JSON.stringify(want.ips);
  if (!fresh) {
    const c = selfSigned(want.names[want.names.length - 1] || 'localhost', want.names, want.ips);
    fs.writeFileSync(f.key, c.key); config.restrictFileAccess(f.key);
    fs.writeFileSync(f.cert, c.cert);
    fs.writeFileSync(f.meta, JSON.stringify({ names: want.names, ips: want.ips, notAfter: c.notAfter, madeAt: new Date().toISOString() }));
  }
  return { cert: fs.readFileSync(f.cert, 'utf8'), key: fs.readFileSync(f.key, 'utf8'), source: 'self-signed' };
}

let current = null; // { cert, source, port, error }
function setCurrent(c) { current = c; }
function status() {
  const s = settings();
  const out = { enabled: s.enabled, port: s.port, requireForRemote: s.requireForRemote, certFile: s.certFile, keyFile: s.keyFile, listening: !!(current && current.listening), error: current ? current.error || null : null };
  if (current && current.cert) {
    out.source = current.source; out.fingerprint = fingerprint(current.cert);
    try { const meta = current.source === 'self-signed' ? JSON.parse(fs.readFileSync(ownFiles().meta, 'utf8')) : null; if (meta) { out.names = meta.names; out.addresses = meta.ips; out.validUntil = meta.notAfter; } } catch (e) { /* no meta */ }
  }
  return out;
}
function certificatePem() { return current && current.cert ? current.cert : null; }

// Express middleware: with requireForRemote, plain HTTP from another computer is refused (with the HTTPS address);
// HTTPS responses tell browsers to keep using HTTPS (HSTS).
function guard(req, res, next) {
  const s = settings();
  if (!s.enabled) return next();
  if (req.socket.encrypted) { res.setHeader('Strict-Transport-Security', 'max-age=31536000'); return next(); }
  if (s.requireForRemote && current && current.listening && !netutil.isLoopback(req.socket.remoteAddress)) {
    const host = String(req.headers.host || '').replace(/:\d+$/, '') || 'this-server';
    return res.status(403).json({ error: 'Use the encrypted address https://' + host + ':' + s.port + ' (plain HTTP is only allowed on this computer)' });
  }
  next();
}

module.exports = { selfSigned, fingerprint, credentials, settings, status, setCurrent, certificatePem, guard, localNames };
