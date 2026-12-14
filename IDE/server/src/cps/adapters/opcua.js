'use strict';
// OPC UA client (OPC 10000-6 UA TCP binary protocol), plain Node.js with no external dependencies.
//   transport  opc.tcp://host:port/path, Hello / Acknowledge, message chunks (final, intermediate, abort)
//   channel    OpenSecureChannel with SecurityPolicy None (no signing or encryption), renewed at 75 % of its lifetime
//   session    CreateSession + ActivateSession with an anonymous identity token (the policy id the server offers)
//   services   Read (Value attribute), Write (in the data type the node already has), Browse (hierarchical references)
// Security: messages are neither signed nor encrypted, and only anonymous sign-in is used. Use it on a separated plant
// network, or behind a gateway, for servers that allow SecurityPolicy None; servers that demand Sign or SignAndEncrypt
// refuse the session and the device shows that reason.
// Channel address = an OPC UA NodeId in its text form: ns=2;s=Tank1.Level   ns=3;i=1001   i=2258   ns=1;g=<guid>   ns=1;b=<base64>
const net = require('net');
const crypto = require('crypto');

const POLICY_NONE = 'http://opcfoundation.org/UA/SecurityPolicy#None';
const ID = { OpenSecureChannelRequest: 446, OpenSecureChannelResponse: 449, CloseSecureChannelRequest: 452, GetEndpointsRequest: 428, GetEndpointsResponse: 431,
  CreateSessionRequest: 461, CreateSessionResponse: 464, ActivateSessionRequest: 467, ActivateSessionResponse: 470, CloseSessionRequest: 473, CloseSessionResponse: 476,
  ReadRequest: 631, ReadResponse: 634, WriteRequest: 673, WriteResponse: 676, BrowseRequest: 527, BrowseResponse: 530, ServiceFault: 397, AnonymousIdentityToken: 321 };
// Variant built-in type ids
const T = { Null: 0, Boolean: 1, SByte: 2, Byte: 3, Int16: 4, UInt16: 5, Int32: 6, UInt32: 7, Int64: 8, UInt64: 9, Float: 10, Double: 11, String: 12, DateTime: 13, Guid: 14,
  ByteString: 15, XmlElement: 16, NodeId: 17, ExpandedNodeId: 18, StatusCode: 19, QualifiedName: 20, LocalizedText: 21, ExtensionObject: 22, DataValue: 23, Variant: 24, DiagnosticInfo: 25 };
const TYPE_NAME = Object.keys(T).reduce((o, k) => { o[T[k]] = k; return o; }, {});
const NODE_CLASS = { 1: 'Object', 2: 'Variable', 4: 'Method', 8: 'ObjectType', 16: 'VariableType', 32: 'ReferenceType', 64: 'DataType', 128: 'View' };
// A few status codes worth a name in messages; others are shown in hex.
const STATUS = { 0x80340000: 'BadNodeIdUnknown', 0x80350000: 'BadAttributeIdInvalid', 0x803B0000: 'BadNotWritable', 0x80740000: 'BadTypeMismatch', 0x801F0000: 'BadUserAccessDenied',
  0x80250000: 'BadSessionIdInvalid', 0x80260000: 'BadSessionClosed', 0x80270000: 'BadSessionNotActivated', 0x80220000: 'BadSecureChannelIdInvalid', 0x80130000: 'BadIdentityTokenInvalid',
  0x80210000: 'BadIdentityTokenRejected', 0x80550000: 'BadSecurityPolicyRejected', 0x80310000: 'BadNothingToDo', 0x800A0000: 'BadTimeout', 0x80330000: 'BadNodeIdInvalid', 0x803A0000: 'BadNotReadable',
  0x80AB0000: 'BadNoCommunication', 0x80080000: 'BadInternalError', 0x80020000: 'BadUnexpectedError', 0x80110000: 'BadServiceUnsupported', 0x80190000: 'BadSecurityChecksFailed' };
const statusText = (s) => STATUS[s >>> 0] || ('0x' + (s >>> 0).toString(16).toUpperCase().padStart(8, '0'));
const isGood = (s) => (s >>> 30) === 0; // severity bits 00 good, 01 uncertain, 10 bad

// ---------------------------------------------------------------- NodeId text form
function parseNodeId(text) {
  const s = String(text || '').trim();
  const m = /^(?:ns=(\d{1,5});)?([isgb])=(.+)$/.exec(s);
  if (!m) throw new Error('Invalid OPC UA node id "' + text + '" (use ns=2;s=Name, ns=2;i=123, i=2258, ns=1;g=<guid> or ns=1;b=<base64>)');
  const ns = m[1] ? Number(m[1]) : 0;
  if (ns > 65535) throw new Error('Namespace index out of range in "' + text + '"');
  const v = m[3];
  if (m[2] === 'i') { if (!/^\d{1,10}$/.test(v) || Number(v) > 0xffffffff) throw new Error('Numeric node id out of range in "' + text + '"'); return { ns, type: 'i', value: Number(v) }; }
  if (m[2] === 'g') { if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) throw new Error('Invalid GUID in "' + text + '"'); return { ns, type: 'g', value: v.toLowerCase() }; }
  if (m[2] === 'b') return { ns, type: 'b', value: Buffer.from(v, 'base64') };
  return { ns, type: 's', value: v };
}
function nodeIdText(n) {
  if (!n) return '';
  const pre = n.ns ? 'ns=' + n.ns + ';' : '';
  return pre + n.type + '=' + (n.type === 'b' ? n.value.toString('base64') : String(n.value));
}

// ---------------------------------------------------------------- binary writer / reader
class Writer {
  constructor() { this.parts = []; }
  buf(b) { this.parts.push(b); return this; }
  u8(v) { const b = Buffer.alloc(1); b.writeUInt8(v & 0xff, 0); return this.buf(b); }
  i8(v) { const b = Buffer.alloc(1); b.writeInt8(v, 0); return this.buf(b); }
  bool(v) { return this.u8(v ? 1 : 0); }
  u16(v) { const b = Buffer.alloc(2); b.writeUInt16LE(v, 0); return this.buf(b); }
  i16(v) { const b = Buffer.alloc(2); b.writeInt16LE(v, 0); return this.buf(b); }
  u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return this.buf(b); }
  i32(v) { const b = Buffer.alloc(4); b.writeInt32LE(v, 0); return this.buf(b); }
  i64(v) { const b = Buffer.alloc(8); const big = BigInt(Math.trunc(v)); b.writeBigInt64LE(big, 0); return this.buf(b); }
  u64(v) { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(Math.trunc(v)), 0); return this.buf(b); }
  f32(v) { const b = Buffer.alloc(4); b.writeFloatLE(v, 0); return this.buf(b); }
  f64(v) { const b = Buffer.alloc(8); b.writeDoubleLE(v, 0); return this.buf(b); }
  str(s) { if (s === null || s === undefined) return this.i32(-1); const b = Buffer.from(String(s), 'utf8'); this.i32(b.length); return this.buf(b); }
  bytes(b) { if (b === null || b === undefined) return this.i32(-1); this.i32(b.length); return this.buf(b); }
  dateTime(d) {
    if (!d) return this.i64(0);
    return this.i64(d.getTime() * 10000 + 116444736000000000); // 100 ns ticks since 1601-01-01
  }
  guid(text) {
    const h = text.replace(/-/g, '');
    const b = Buffer.alloc(16);
    b.writeUInt32LE(parseInt(h.slice(0, 8), 16), 0); b.writeUInt16LE(parseInt(h.slice(8, 12), 16), 4); b.writeUInt16LE(parseInt(h.slice(12, 16), 16), 6);
    Buffer.from(h.slice(16), 'hex').copy(b, 8);
    return this.buf(b);
  }
  nodeId(n) {
    n = n || { ns: 0, type: 'i', value: 0 };
    if (n.type === 'i') {
      if (n.ns === 0 && n.value <= 255) return this.u8(0x00).u8(n.value);
      if (n.ns <= 255 && n.value <= 65535) return this.u8(0x01).u8(n.ns).u16(n.value);
      return this.u8(0x02).u16(n.ns).u32(n.value);
    }
    if (n.type === 's') return this.u8(0x03).u16(n.ns).str(n.value);
    if (n.type === 'g') return this.u8(0x04).u16(n.ns).guid(n.value);
    return this.u8(0x05).u16(n.ns).bytes(n.value);
  }
  numId(i) { return this.nodeId({ ns: 0, type: 'i', value: i }); }
  qualifiedName(q) { return this.u16((q && q.ns) || 0).str(q ? q.name : null); }
  localizedText(t) { if (!t) return this.u8(0); return this.u8(0x02).str(t); }
  nullExtension() { return this.numId(0).u8(0); }
  extension(typeId, body) { this.numId(typeId).u8(0x01); return this.bytes(body); }
  array(items, fn) { if (!items) return this.i32(-1); this.i32(items.length); items.forEach((x) => fn(this, x)); return this; }
  variant(type, value) {
    this.u8(type);
    switch (type) {
      case T.Boolean: return this.bool(value);
      case T.SByte: return this.i8(value);
      case T.Byte: return this.u8(value);
      case T.Int16: return this.i16(value);
      case T.UInt16: return this.u16(value);
      case T.Int32: return this.i32(value);
      case T.UInt32: return this.u32(value);
      case T.Int64: return this.i64(value);
      case T.UInt64: return this.u64(value);
      case T.Float: return this.f32(value);
      case T.Double: return this.f64(value);
      case T.String: return this.str(value);
      default: throw new Error('Writing OPC UA ' + (TYPE_NAME[type] || type) + ' values is not supported');
    }
  }
  done() { return Buffer.concat(this.parts); }
}

class Reader {
  constructor(buf) { this.b = buf; this.o = 0; }
  need(n) { if (this.o + n > this.b.length) throw new Error('OPC UA message truncated'); }
  u8() { this.need(1); return this.b.readUInt8(this.o++); }
  i8() { this.need(1); return this.b.readInt8(this.o++); }
  bool() { return this.u8() !== 0; }
  u16() { this.need(2); const v = this.b.readUInt16LE(this.o); this.o += 2; return v; }
  i16() { this.need(2); const v = this.b.readInt16LE(this.o); this.o += 2; return v; }
  u32() { this.need(4); const v = this.b.readUInt32LE(this.o); this.o += 4; return v; }
  i32() { this.need(4); const v = this.b.readInt32LE(this.o); this.o += 4; return v; }
  i64() { this.need(8); const v = this.b.readBigInt64LE(this.o); this.o += 8; return Number(v); }
  u64() { this.need(8); const v = this.b.readBigUInt64LE(this.o); this.o += 8; return Number(v); }
  f32() { this.need(4); const v = this.b.readFloatLE(this.o); this.o += 4; return v; }
  f64() { this.need(8); const v = this.b.readDoubleLE(this.o); this.o += 8; return v; }
  raw(n) { this.need(n); const v = this.b.slice(this.o, this.o + n); this.o += n; return v; }
  str() { const n = this.i32(); if (n < 0) return null; return this.raw(n).toString('utf8'); }
  bytes() { const n = this.i32(); if (n < 0) return null; return Buffer.from(this.raw(n)); }
  dateTime() { const t = this.i64(); return t <= 0 ? null : new Date((t - 116444736000000000) / 10000); }
  guid() {
    const b = this.raw(16);
    const h = (n, w) => n.toString(16).padStart(w, '0');
    return h(b.readUInt32LE(0), 8) + '-' + h(b.readUInt16LE(4), 4) + '-' + h(b.readUInt16LE(6), 4) + '-' + b.slice(8, 10).toString('hex') + '-' + b.slice(10).toString('hex');
  }
  nodeId() {
    const e = this.u8();
    const kind = e & 0x3f;
    let n;
    if (kind === 0x00) n = { ns: 0, type: 'i', value: this.u8() };
    else if (kind === 0x01) n = { ns: this.u8(), type: 'i', value: this.u16() };
    else if (kind === 0x02) n = { ns: this.u16(), type: 'i', value: this.u32() };
    else if (kind === 0x03) n = { ns: this.u16(), type: 's', value: this.str() };
    else if (kind === 0x04) n = { ns: this.u16(), type: 'g', value: this.guid() };
    else if (kind === 0x05) n = { ns: this.u16(), type: 'b', value: this.bytes() };
    else throw new Error('Unknown NodeId encoding ' + e);
    if (e & 0x80) n.uri = this.str();
    if (e & 0x40) n.server = this.u32();
    return n;
  }
  qualifiedName() { return { ns: this.u16(), name: this.str() }; }
  localizedText() { const m = this.u8(); const o = {}; if (m & 1) o.locale = this.str(); if (m & 2) o.text = this.str(); return o; }
  extension() { const typeId = this.nodeId(); const enc = this.u8(); const body = enc === 1 || enc === 2 ? this.bytes() : null; return { typeId, enc, body }; }
  array(fn) { const n = this.i32(); if (n < 0) return null; const out = []; for (let i = 0; i < n; i++) out.push(fn(this)); return out; }
  diagnostic() {
    const m = this.u8();
    if (m & 0x01) this.i32(); if (m & 0x02) this.i32(); if (m & 0x04) this.i32(); if (m & 0x08) this.i32();
    if (m & 0x10) this.str(); if (m & 0x20) this.u32(); if (m & 0x40) this.diagnostic();
    return null;
  }
  scalar(type) {
    switch (type) {
      case T.Null: return null;
      case T.Boolean: return this.bool();
      case T.SByte: return this.i8();
      case T.Byte: return this.u8();
      case T.Int16: return this.i16();
      case T.UInt16: return this.u16();
      case T.Int32: return this.i32();
      case T.UInt32: return this.u32();
      case T.Int64: return this.i64();
      case T.UInt64: return this.u64();
      case T.Float: return this.f32();
      case T.Double: return this.f64();
      case T.String: return this.str();
      case T.DateTime: return this.dateTime();
      case T.Guid: return this.guid();
      case T.ByteString: return this.bytes();
      case T.XmlElement: return this.str();
      case T.NodeId: return this.nodeId();
      case T.ExpandedNodeId: return this.nodeId();
      case T.StatusCode: return this.u32();
      case T.QualifiedName: return this.qualifiedName();
      case T.LocalizedText: return this.localizedText();
      case T.ExtensionObject: return this.extension();
      case T.DataValue: return this.dataValue();
      case T.Variant: return this.variant();
      case T.DiagnosticInfo: return this.diagnostic();
      default: throw new Error('Unknown OPC UA built-in type ' + type);
    }
  }
  variant() {
    const e = this.u8();
    const type = e & 0x3f;
    let value;
    if (e & 0x80) {
      value = this.array((r) => r.scalar(type));
      if (e & 0x40) this.array((r) => r.i32());
    } else value = this.scalar(type);
    return { type, array: !!(e & 0x80), value };
  }
  dataValue() {
    const m = this.u8();
    const dv = { status: 0 };
    if (m & 0x01) dv.variant = this.variant();
    if (m & 0x02) dv.status = this.u32();
    if (m & 0x04) dv.sourceTime = this.dateTime();
    if (m & 0x10) this.u16();
    if (m & 0x08) dv.serverTime = this.dateTime();
    if (m & 0x20) this.u16();
    return dv;
  }
  responseHeader() {
    const h = { time: this.dateTime(), handle: this.u32(), result: this.u32() };
    this.diagnostic(); this.array((r) => r.str()); this.extension();
    return h;
  }
}

// ---------------------------------------------------------------- client
class OpcUaClient {
  constructor(endpointUrl, opts) {
    const m = /^opc\.tcp:\/\/([^:/]+)(?::(\d+))?(\/.*)?$/i.exec(String(endpointUrl || ''));
    if (!m) throw new Error('OPC UA endpoint must look like opc.tcp://host:4840/path');
    this.url = endpointUrl; this.host = m[1]; this.port = m[2] ? Number(m[2]) : 4840;
    this.timeoutMs = (opts && opts.timeoutMs) || 5000;
    this.sessionTimeoutMs = (opts && opts.sessionTimeoutMs) || 60000;
    this.lifetimeMs = (opts && opts.lifetimeMs) || 600000;
    this.socket = null; this.rx = Buffer.alloc(0); this.chunks = new Map();
    this.channelId = 0; this.tokenId = 0; this.seq = 0; this.reqId = 0; this.handle = 0;
    this.pending = new Map(); this.authToken = null; this.renewTimer = null; this.waitAck = null;
    this.limits = { send: 65535, recv: 65535, maxMessage: 0 };
  }

  // -- transport
  connect() {
    return new Promise((resolve, reject) => {
      const s = net.createConnection({ host: this.host, port: this.port });
      const t = setTimeout(() => { s.destroy(); reject(new Error('OPC UA connection timed out')); }, this.timeoutMs);
      s.once('connect', () => { clearTimeout(t); s.setNoDelay(true); this.socket = s; resolve(); });
      s.once('error', (e) => { clearTimeout(t); reject(e); });
      s.on('data', (d) => this.onData(d));
      s.on('close', () => { this.socket = null; this.failAll(new Error('OPC UA connection closed')); });
      s.on('error', () => { /* reported through close and pending requests */ });
    }).then(() => this.hello());
  }
  frame(type, chunk, body) {
    const head = Buffer.alloc(8); head.write(type, 0, 'ascii'); head.write(chunk, 3, 'ascii'); head.writeUInt32LE(8 + body.length, 4);
    return Buffer.concat([head, body]);
  }
  hello() {
    return new Promise((resolve, reject) => {
      const body = new Writer().u32(0).u32(65535).u32(65535).u32(0).u32(0).str(this.url).done();
      const t = setTimeout(() => { this.waitAck = null; reject(new Error('OPC UA server did not acknowledge Hello')); }, this.timeoutMs);
      this.waitAck = { resolve: (r) => { clearTimeout(t); resolve(r); }, reject: (e) => { clearTimeout(t); reject(e); } };
      this.socket.write(this.frame('HEL', 'F', body));
    });
  }
  onData(d) {
    this.rx = this.rx.length ? Buffer.concat([this.rx, d]) : d;
    while (this.rx.length >= 8) {
      const size = this.rx.readUInt32LE(4);
      if (size < 8) { this.close(); return; }
      if (this.rx.length < size) return;
      const msg = this.rx.slice(0, size); this.rx = this.rx.slice(size);
      try { this.onMessage(msg.toString('ascii', 0, 3), msg.toString('ascii', 3, 4), msg.slice(8)); } catch (e) { this.failAll(e); }
    }
  }
  onMessage(type, chunk, body) {
    const r = new Reader(body);
    if (type === 'ACK') {
      r.u32(); this.limits.recv = r.u32(); this.limits.send = r.u32(); this.limits.maxMessage = r.u32();
      if (this.waitAck) { const w = this.waitAck; this.waitAck = null; w.resolve(); }
      return;
    }
    if (type === 'ERR') {
      const code = r.u32(); const reason = r.str();
      const e = new Error('OPC UA server error ' + statusText(code) + (reason ? ': ' + reason : ''));
      if (this.waitAck) { const w = this.waitAck; this.waitAck = null; w.reject(e); }
      this.failAll(e);
      return;
    }
    r.u32(); // secure channel id
    if (type === 'OPN') { r.str(); r.bytes(); r.bytes(); } else r.u32(); // security header: asymmetric (policy, cert, thumbprint) or token id
    r.u32(); const requestId = r.u32(); // sequence header
    const part = body.slice(r.o);
    if (chunk === 'A') { this.chunks.delete(requestId); this.reject(requestId, new Error('OPC UA server aborted the response')); return; }
    const acc = (this.chunks.get(requestId) || []).concat([part]);
    if (chunk === 'C') { this.chunks.set(requestId, acc); return; }
    this.chunks.delete(requestId);
    const p = this.pending.get(requestId);
    if (!p) return;
    this.pending.delete(requestId); clearTimeout(p.timer);
    const rr = new Reader(Buffer.concat(acc));
    const typeId = rr.nodeId();
    if (typeId.value === ID.ServiceFault) { const h = rr.responseHeader(); p.reject(Object.assign(new Error('OPC UA service fault ' + statusText(h.result)), { status: h.result })); return; }
    if (typeId.value !== p.expect) { p.reject(new Error('Unexpected OPC UA response ' + typeId.value + ' (expected ' + p.expect + ')')); return; }
    try {
      const h = rr.responseHeader();
      if (!isGood(h.result)) { p.reject(Object.assign(new Error('OPC UA request failed: ' + statusText(h.result)), { status: h.result })); return; }
      p.resolve(rr);
    } catch (e) { p.reject(e); }
  }
  reject(id, e) { const p = this.pending.get(id); if (p) { this.pending.delete(id); clearTimeout(p.timer); p.reject(e); } }
  failAll(e) { this.pending.forEach((p) => { clearTimeout(p.timer); p.reject(e); }); this.pending.clear(); }

  requestHeader(w) {
    w.nodeId(this.authToken).dateTime(new Date()).u32(++this.handle).u32(0).str(null).u32(this.timeoutMs).nullExtension();
    return w;
  }
  // Sends one service request in one or more chunks and resolves with a Reader positioned after the response header.
  send(type, typeId, expect, build) {
    if (!this.socket) return Promise.reject(new Error('OPC UA not connected'));
    const w = new Writer().numId(typeId);
    build(this.requestHeader(w));
    const body = w.done();
    const requestId = ++this.reqId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(requestId); reject(new Error('OPC UA request timed out')); }, this.timeoutMs);
      this.pending.set(requestId, { resolve, reject, timer, expect });
      const sec = type === 'OPN'
        ? new Writer().u32(this.channelId).str(POLICY_NONE).bytes(null).bytes(null).done()
        : new Writer().u32(this.channelId).u32(this.tokenId).done();
      // Chunk to the size the server accepts (header 8 + security + sequence 8 + body part).
      const room = Math.max(1024, (this.limits.recv || 65535) - 8 - sec.length - 8);
      const parts = [];
      for (let o = 0; o < body.length || !parts.length; o += room) parts.push(body.slice(o, o + room));
      if (type === 'OPN' && parts.length > 1) { reject(new Error('OpenSecureChannel request too large')); return; }
      parts.forEach((part, i) => {
        const seqHead = new Writer().u32(++this.seq).u32(requestId).done();
        this.socket.write(this.frame(type, i === parts.length - 1 ? 'F' : 'C', Buffer.concat([sec, seqHead, part])));
      });
    });
  }

  // -- secure channel and session
  async openChannel(renew) {
    const r = await this.send('OPN', ID.OpenSecureChannelRequest, ID.OpenSecureChannelResponse, (w) => {
      w.u32(0).u32(renew ? 1 : 0).u32(1).bytes(Buffer.alloc(0)).u32(this.lifetimeMs);
    });
    r.u32(); // server protocol version
    this.channelId = r.u32(); this.tokenId = r.u32(); r.dateTime(); const lifetime = r.u32(); r.bytes();
    clearTimeout(this.renewTimer);
    this.renewTimer = setTimeout(() => { this.openChannel(true).catch(() => this.close()); }, Math.max(1000, lifetime * 0.75));
    if (this.renewTimer.unref) this.renewTimer.unref();
  }
  async createSession() {
    const r = await this.send('MSG', ID.CreateSessionRequest, ID.CreateSessionResponse, (w) => {
      w.str('urn:eagle-iims:eagle-engine:cps').str('urn:eagle-iims').localizedText('Eagle Engine CPS').u32(1).str(null).str(null).array(null, null); // client description
      w.str(null).str(this.url).str('Eagle Engine ' + crypto.randomBytes(3).toString('hex')).bytes(crypto.randomBytes(32)).bytes(null).f64(this.sessionTimeoutMs).u32(0);
    });
    r.nodeId(); // session id
    const authToken = r.nodeId(); r.f64(); r.bytes(); r.bytes();
    const endpoints = r.array((x) => {
      const e = { url: x.str() };
      x.str(); x.str(); x.localizedText(); x.u32(); x.str(); x.str(); x.array((y) => y.str()); // server application description
      x.bytes(); e.mode = x.u32(); e.policy = x.str();
      e.tokens = x.array((y) => ({ policyId: y.str(), type: y.u32(), issued: y.str(), issuer: y.str(), policy: y.str() })) || [];
      x.str(); x.u8();
      return e;
    }) || [];
    this.authToken = authToken;
    const none = endpoints.filter((e) => e.policy === POLICY_NONE && e.mode === 1);
    const anon = [].concat.apply([], (none.length ? none : endpoints).map((e) => e.tokens)).find((t) => t.type === 0);
    if (!anon) throw new Error('The OPC UA server offers no anonymous sign-in on SecurityPolicy None');
    return anon.policyId;
  }
  async activateSession(policyId) {
    const token = new Writer().str(policyId).done();
    const r = await this.send('MSG', ID.ActivateSessionRequest, ID.ActivateSessionResponse, (w) => {
      w.str(null).bytes(null);              // client signature (none)
      w.array([], null);                    // client software certificates
      w.array(['en'], (x, s) => x.str(s));  // locale ids
      w.extension(ID.AnonymousIdentityToken, token);
      w.str(null).bytes(null);              // user token signature
    });
    r.bytes();
    const results = r.array((x) => x.u32()) || [];
    const bad = results.find((s) => !isGood(s));
    if (bad !== undefined) throw new Error('OPC UA session not activated: ' + statusText(bad));
  }
  async open() {
    await this.connect();
    await this.openChannel(false);
    await this.activateSession(await this.createSession());
  }

  // -- services
  async read(nodeIds) {
    const r = await this.send('MSG', ID.ReadRequest, ID.ReadResponse, (w) => {
      w.f64(0).u32(1); // max age 0, timestamps: server
      w.array(nodeIds, (x, n) => { x.nodeId(n).u32(13).str(null).qualifiedName(null); });
    });
    return r.array((x) => x.dataValue()) || [];
  }
  async write(nodeId, type, value) {
    const r = await this.send('MSG', ID.WriteRequest, ID.WriteResponse, (w) => {
      w.array([nodeId], (x, n) => { x.nodeId(n).u32(13).str(null).u8(0x01).variant(type, value); });
    });
    const results = r.array((x) => x.u32()) || [];
    if (!results.length || !isGood(results[0])) throw Object.assign(new Error('OPC UA write refused: ' + statusText(results[0] || 0x80020000)), { status: results[0] });
  }
  async browse(nodeId) {
    const r = await this.send('MSG', ID.BrowseRequest, ID.BrowseResponse, (w) => {
      w.numId(0).dateTime(null).u32(0); // whole address space view
      w.u32(1000);
      w.array([nodeId], (x, n) => { x.nodeId(n).u32(0).numId(33).bool(true).u32(0).u32(63); }); // forward, HierarchicalReferences and subtypes
    });
    const results = r.array((x) => {
      const status = x.u32(); x.bytes();
      const refs = x.array((y) => {
        y.nodeId(); y.bool(); const id = y.nodeId(); const name = y.qualifiedName(); const dn = y.localizedText(); const cls = y.u32(); y.nodeId();
        return { nodeId: nodeIdText(id), browseName: (name.ns ? name.ns + ':' : '') + name.name, displayName: dn.text || name.name, nodeClass: NODE_CLASS[cls] || String(cls) };
      }) || [];
      return { status, refs };
    }) || [];
    if (!results.length) return [];
    if (!isGood(results[0].status)) throw new Error('OPC UA browse failed: ' + statusText(results[0].status));
    return results[0].refs;
  }
  async close() {
    clearTimeout(this.renewTimer);
    if (this.socket && this.authToken) await this.send('MSG', ID.CloseSessionRequest, ID.CloseSessionResponse, (w) => w.bool(true)).catch(() => {});
    if (this.socket) {
      try {
        const body = this.requestHeader(new Writer().numId(ID.CloseSecureChannelRequest)).done();
        this.socket.write(this.frame('CLO', 'F', Buffer.concat([new Writer().u32(this.channelId).u32(this.tokenId).u32(++this.seq).u32(++this.reqId).done(), body])));
      } catch (e) { /* closing anyway */ }
      this.socket.end(); this.socket.destroy(); this.socket = null;
    }
    this.authToken = null;
    this.failAll(new Error('OPC UA connection closed'));
  }
}

// ---------------------------------------------------------------- CPS adapter
const NUMERIC = [T.Boolean, T.SByte, T.Byte, T.Int16, T.UInt16, T.Int32, T.UInt32, T.Int64, T.UInt64, T.Float, T.Double];
const INTEGER = { [T.SByte]: [-128, 127], [T.Byte]: [0, 255], [T.Int16]: [-32768, 32767], [T.UInt16]: [0, 65535], [T.Int32]: [-2147483648, 2147483647], [T.UInt32]: [0, 4294967295],
  [T.Int64]: [-Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER], [T.UInt64]: [0, Number.MAX_SAFE_INTEGER] };

function endpointOf(device) {
  const cfg = device.config || {};
  if (cfg.endpoint) return String(cfg.endpoint);
  return 'opc.tcp://' + device.host + ':' + (device.port || 4840) + (cfg.path ? '/' + String(cfg.path).replace(/^\//, '') : '');
}

class OpcUaAdapter {
  constructor(device, opts) {
    this.device = device;
    this.opts = opts || {};
    this.client = null;
    this.types = new Map(); // node id text -> variant type the server reported
  }
  connect() {
    const c = new OpcUaClient(endpointOf(this.device), { timeoutMs: this.opts.timeoutMs || 5000 });
    return c.open().then(() => { this.client = c; }, (e) => { c.close().catch(() => {}); throw e; });
  }
  async read(channels) {
    if (!this.client || !this.client.socket) throw new Error('OPC UA not connected');
    const ids = []; const out = [];
    channels.forEach((ch) => { try { ids.push({ ch, id: parseNodeId(ch.address) }); } catch (e) { out.push({ channelId: ch.id, value: null, quality: 'bad', error: e.message }); } });
    if (!ids.length) return out;
    const dvs = await this.client.read(ids.map((x) => x.id));
    ids.forEach((x, i) => {
      const dv = dvs[i] || { status: 0x80020000 };
      if (!isGood(dv.status) || !dv.variant) { out.push({ channelId: x.ch.id, value: null, quality: 'bad', error: 'OPC UA ' + statusText(dv.status) }); return; }
      const v = dv.variant;
      if (v.array || NUMERIC.indexOf(v.type) < 0) { out.push({ channelId: x.ch.id, value: null, quality: 'bad', error: 'Node ' + x.ch.address + ' holds ' + (v.array ? 'an array of ' : '') + (TYPE_NAME[v.type] || v.type) + ', not a number' }); return; }
      this.types.set(nodeIdText(x.id), v.type);
      const raw = v.type === T.Boolean ? (v.value ? 1 : 0) : Number(v.value);
      out.push({ channelId: x.ch.id, value: raw * x.ch.scale + x.ch.offset, quality: 'good' });
    });
    return out;
  }
  // Writes in the data type the node already has (read first when unknown), so a Double tag gets a Double.
  async write(ch, value) {
    if (!this.client || !this.client.socket) throw new Error('OPC UA not connected');
    const id = parseNodeId(ch.address);
    const key = nodeIdText(id);
    if (!this.types.has(key)) await this.read([ch]);
    const type = this.types.get(key);
    if (type === undefined) throw new Error('Cannot tell the data type of ' + ch.address);
    const raw = (value - ch.offset) / ch.scale;
    let v = raw;
    if (type === T.Boolean) v = !!raw;
    else if (INTEGER[type]) {
      v = Math.round(raw);
      if (v < INTEGER[type][0] || v > INTEGER[type][1]) throw new Error('Value ' + value + ' does not fit OPC UA ' + TYPE_NAME[type]);
    }
    await this.client.write(id, type, v);
  }
  close() { if (this.client) { const c = this.client; this.client = null; c.close().catch(() => {}); } }
}

// Browses one level of a server's address space (for picking nodes): a short-lived session, then closed.
async function browseEndpoint(device, nodeText, opts) {
  const c = new OpcUaClient(endpointOf(device), { timeoutMs: (opts && opts.timeoutMs) || 5000 });
  try {
    await c.open();
    const items = await c.browse(parseNodeId(nodeText || 'i=85'));
    const vars = items.filter((x) => x.nodeClass === 'Variable');
    if (vars.length) {
      const dvs = await c.read(vars.map((x) => parseNodeId(x.nodeId))).catch(() => []);
      vars.forEach((x, i) => { const dv = dvs[i]; if (dv && dv.variant) { x.dataType = TYPE_NAME[dv.variant.type]; x.value = dv.variant.array ? '[array]' : (dv.variant.value instanceof Date ? dv.variant.value.toISOString() : typeof dv.variant.value === 'object' && dv.variant.value !== null ? null : dv.variant.value); } });
    }
    return items;
  } finally { await c.close(); }
}

module.exports = { OpcUaClient, OpcUaAdapter, browseEndpoint, parseNodeId, nodeIdText, endpointOf, statusText, Writer, Reader, T, ID, POLICY_NONE };
