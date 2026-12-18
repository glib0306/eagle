'use strict';
// A small LDAP v3 client (RFC 4511) for sign-in through a local directory: simple bind, subtree search with an
// equality filter, unbind; ldap:// or ldaps://. The BER codec is exported for the tests' directory server.
const net = require('net');
const tls = require('tls');

// ---- BER
function len(n) {
  if (n < 0x80) return Buffer.from([n]);
  const b = []; let x = n;
  while (x > 0) { b.unshift(x & 0xff); x = Math.floor(x / 256); }
  return Buffer.from([0x80 | b.length].concat(b));
}
function tlv(tag, body) { const b = Buffer.isBuffer(body) ? body : Buffer.concat(body); return Buffer.concat([Buffer.from([tag]), len(b.length), b]); }
function int(n, tag) {
  const b = []; let x = n;
  do { b.unshift(x & 0xff); x = Math.floor(x / 256); } while (x > 0);
  if (b[0] & 0x80) b.unshift(0);
  return tlv(tag || 0x02, Buffer.from(b));
}
function str(s, tag) { return tlv(tag || 0x04, Buffer.from(String(s), 'utf8')); }
function bool(v) { return tlv(0x01, Buffer.from([v ? 0xff : 0])); }

// One element at offset o: { tag, start, end (of its content), next }; null while incomplete.
function read(buf, o) {
  if (o + 2 > buf.length) return null;
  const tag = buf[o]; let l = buf[o + 1]; let p = o + 2;
  if (l & 0x80) {
    const k = l & 0x7f;
    if (k === 0 || k > 4) throw new Error('LDAP: unsupported length');
    if (p + k > buf.length) return null;
    l = 0; for (let i = 0; i < k; i++) l = l * 256 + buf[p + i];
    p += k;
  }
  if (p + l > buf.length) return null;
  return { tag, start: p, end: p + l, next: p + l };
}
function children(buf, el) {
  const out = []; let o = el.start;
  while (o < el.end) { const c = read(buf, o); if (!c || c.end > el.end) throw new Error('LDAP: malformed message'); out.push(c); o = c.next; }
  return out;
}
function toInt(buf, el) { let n = 0; for (let i = el.start; i < el.end; i++) n = n * 256 + buf[i]; return n; }
function toStr(buf, el) { return buf.slice(el.start, el.end).toString('utf8'); }

// LDAPMessage { messageID, protocolOp } -> { id, op (tag), parts (children of the op), raw }
function decodeMessage(buf, el) {
  const kids = children(buf, el);
  if (kids.length < 2) throw new Error('LDAP: malformed message');
  const op = kids[1];
  return { id: toInt(buf, kids[0]), op: op.tag, parts: op.tag & 0x20 ? children(buf, op) : [], el: op, buf };
}
function message(id, op) { return tlv(0x30, [int(id), op]); }

const RESULTS = { 0: 'success', 32: 'no such object', 34: 'invalid DN syntax', 48: 'inappropriate authentication', 49: 'invalid credentials', 50: 'insufficient access rights', 51: 'busy', 52: 'unavailable', 53: 'unwilling to perform' };

// ---- client
function connect(url, o) {
  let u;
  try { u = new URL(url); } catch (e) { throw new Error('The directory address must look like ldap://192.168.1.10:389 or ldaps://...'); }
  if (u.protocol !== 'ldap:' && u.protocol !== 'ldaps:') throw new Error('The directory address must start with ldap:// or ldaps://');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const port = Number(u.port) || (u.protocol === 'ldaps:' ? 636 : 389);
  const timeout = o.timeoutMs || 5000;
  return new Promise((resolve, reject) => {
    let done = false;
    const sock = u.protocol === 'ldaps:' ? tls.connect({ host, port, rejectUnauthorized: o.verifyTls !== false, servername: /^[0-9.:]+$/.test(host) ? undefined : host }) : net.connect({ host, port });
    const timer = setTimeout(() => { if (!done) { done = true; sock.destroy(); reject(new Error('The directory did not answer within ' + timeout + ' ms')); } }, timeout);
    sock.once(u.protocol === 'ldaps:' ? 'secureConnect' : 'connect', () => { if (done) return; done = true; clearTimeout(timer); resolve(new Client(sock, timeout)); });
    sock.once('error', (e) => { if (done) return; done = true; clearTimeout(timer); reject(new Error('Cannot reach the directory: ' + e.message)); });
  });
}

class Client {
  constructor(sock, timeout) {
    this.sock = sock; this.timeout = timeout; this.seq = 0; this.buf = Buffer.alloc(0); this.waiting = new Map(); this.closed = false;
    sock.on('data', (d) => this.onData(d));
    const fail = (e) => { this.closed = true; this.waiting.forEach((w) => w.reject(e)); this.waiting.clear(); };
    sock.on('error', (e) => fail(new Error('Directory connection: ' + e.message)));
    sock.on('close', () => fail(new Error('The directory closed the connection')));
  }
  onData(d) {
    this.buf = Buffer.concat([this.buf, d]);
    if (this.buf.length > 4 * 1024 * 1024) { this.sock.destroy(); return; }
    for (;;) {
      let el;
      try { el = read(this.buf, 0); } catch (e) { this.sock.destroy(); return; }
      if (!el) return;
      const raw = this.buf.slice(0, el.next);
      this.buf = this.buf.slice(el.next);
      let m;
      try { m = decodeMessage(raw, read(raw, 0)); } catch (e) { this.sock.destroy(); return; }
      const w = this.waiting.get(m.id);
      if (w) w.onMessage(m);
    }
  }
  request(op, collect) {
    if (this.closed) return Promise.reject(new Error('The directory connection is closed'));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiting.delete(id); reject(new Error('The directory did not answer within ' + this.timeout + ' ms')); }, this.timeout);
      const entries = [];
      this.waiting.set(id, {
        reject: (e) => { clearTimeout(timer); reject(e); },
        onMessage: (m) => {
          if (collect && m.op === 0x64) { entries.push(m); return; }
          clearTimeout(timer); this.waiting.delete(id);
          resolve({ result: result(m), entries });
        }
      });
      this.sock.write(message(id, op));
    });
  }
  async bind(dn, password) {
    const r = await this.request(tlv(0x60, [int(3), str(dn), str(password, 0x80)]));
    return r.result;
  }
  // Subtree search below base for attribute = value; returns [{ dn, attrs: { name: [values] } }].
  async search(base, attribute, value, attributes, sizeLimit) {
    const filter = tlv(0xa3, [str(attribute), str(value)]);
    const op = tlv(0x63, [str(base), int(2, 0x0a), int(0, 0x0a), int(sizeLimit || 2), int(Math.ceil(this.timeout / 1000)), bool(false), filter, tlv(0x30, (attributes || []).map((a) => str(a)))]);
    const r = await this.request(op, true);
    if (r.result.code !== 0 && r.result.code !== 4) throw new Error('Directory search failed: ' + r.result.text);
    return r.entries.map((m) => {
      const attrs = {};
      children(m.buf, m.parts[1]).forEach((a) => {
        const [t, vals] = children(m.buf, a);
        attrs[toStr(m.buf, t).toLowerCase()] = children(m.buf, vals).map((v) => toStr(m.buf, v));
      });
      return { dn: toStr(m.buf, m.parts[0]), attrs };
    });
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    try { this.sock.end(message(++this.seq, Buffer.from([0x42, 0x00]))); } catch (e) { /* closed already */ }
    setTimeout(() => this.sock.destroy(), 200);
  }
}
function result(m) {
  const p = m.parts;
  const code = p[0] ? toInt(m.buf, p[0]) : 80;
  const diag = p[2] ? toStr(m.buf, p[2]) : '';
  return { code, text: (RESULTS[code] || 'result ' + code) + (diag ? ': ' + diag : '') };
}

module.exports = { connect, ber: { tlv, int, str, bool, read, children, toInt, toStr, decodeMessage, message } };
