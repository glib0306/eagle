'use strict';
// Minimal OPC UA server (UA TCP binary, SecurityPolicy None, anonymous sessions) for testing the OPC UA adapter
// without a PLC. Usage: node tools/opcua-sim.js [port=4840] [channelLifetimeMs=600000] [bufferSize=8192]
// Endpoint opc.tcp://127.0.0.1:<port>/eagle. Address space: Objects (i=85) > Plant (ns=1;s=Plant) with
//   ns=1;s=Tank1.Level  Double   slowly varying 40-60, writable
//   ns=1;s=Tank1.Pump   Boolean  writable
//   ns=1;s=Motor.Speed  Int16    writable
//   ns=1;i=1001         UInt32   counter, read-only
//   ns=1;s=Fixed        Double   3.5, read-only
//   ns=1;s=Name         String   'Tank 1'
// Services: Hello, OpenSecureChannel (issue and renew), CloseSecureChannel, CreateSession, ActivateSession, CloseSession,
// Read (Value), Write (Value, type must match), Browse (forward hierarchical). Messages larger than the buffer size are
// sent and accepted in several chunks. Run from Eagle Engine's tests over IPC: 'stats' answers with counters.
const net = require('net');
const crypto = require('crypto');
const { Writer, Reader, T, ID, POLICY_NONE, parseNodeId, nodeIdText } = require('../src/cps/adapters/opcua');

const port = Number(process.argv[2]) || 4840;
const lifetimeMs = Number(process.argv[3]) || 600000;
const bufferSize = Math.max(8192, Number(process.argv[4]) || 8192);
const url = 'opc.tcp://127.0.0.1:' + port + '/eagle';
const BAD = { NodeIdUnknown: 0x80340000, NotWritable: 0x803B0000, TypeMismatch: 0x80740000, SessionIdInvalid: 0x80250000, ServiceUnsupported: 0x80110000,
  AttributeIdInvalid: 0x80350000, IdentityTokenInvalid: 0x80130000, SecureChannelIdInvalid: 0x80220000, SessionNotActivated: 0x80270000 };
const stats = { channels: 0, renewals: 0, sessions: 0, reads: 0, writes: 0, chunksIn: 0, chunksOut: 0 };

const t0 = Date.now();
const nodes = new Map();
function addVar(id, name, type, value, writable) { nodes.set(id, { id, name, cls: 2, type, value, writable }); }
nodes.set('i=85', { id: 'i=85', name: 'Objects', cls: 1, children: ['ns=1;s=Plant'] });
nodes.set('ns=1;s=Plant', { id: 'ns=1;s=Plant', name: 'Plant', ns: 1, cls: 1, children: ['ns=1;s=Tank1.Level', 'ns=1;s=Tank1.Pump', 'ns=1;s=Motor.Speed', 'ns=1;i=1001', 'ns=1;s=Fixed', 'ns=1;s=Name'] });
addVar('ns=1;s=Tank1.Level', 'Level', T.Double, 50, true);
addVar('ns=1;s=Tank1.Pump', 'Pump', T.Boolean, false, true);
addVar('ns=1;s=Motor.Speed', 'Speed', T.Int16, 1200, true);
addVar('ns=1;i=1001', 'Count', T.UInt32, 0, false);
addVar('ns=1;s=Fixed', 'Fixed', T.Double, 3.5, false);
addVar('ns=1;s=Name', 'Name', T.String, 'Tank 1', false);
let levelWritten = null;
function current(n) {
  if (n.id === 'ns=1;s=Tank1.Level' && levelWritten === null) return Math.round((50 + 10 * Math.sin((Date.now() - t0) / 20000)) * 100) / 100;
  if (n.id === 'ns=1;s=Tank1.Level') return levelWritten;
  if (n.id === 'ns=1;i=1001') return Math.floor((Date.now() - t0) / 1000);
  return n.value;
}

let nextChannel = 1;
let nextToken = 1;
const sessions = new Map(); // auth token text -> { activated }

function responseHeader(w, handle, result) {
  w.dateTime(new Date()).u32(handle).u32(result || 0).u8(0).i32(-1).nullExtension();
  return w;
}

function serve(sock) {
  let rx = Buffer.alloc(0);
  let channelId = 0;
  const tokens = new Set();
  let sendSize = 8192;
  const partial = new Map();
  let seq = 0;
  const reply = (type, requestId, body, sec) => {
    const room = sendSize - 8 - sec.length - 8;
    for (let o = 0, first = true; first || o < body.length; o += room, first = false) {
      const part = body.slice(o, o + room);
      const last = o + room >= body.length;
      const head = Buffer.alloc(8); head.write(type, 0, 'ascii'); head.write(last ? 'F' : 'C', 3, 'ascii');
      const payload = Buffer.concat([sec, new Writer().u32(++seq).u32(requestId).done(), part]);
      head.writeUInt32LE(8 + payload.length, 4);
      sock.write(Buffer.concat([head, payload]));
      stats.chunksOut++;
    }
  };
  const fail = (code, reason) => { const b = new Writer().u32(code).str(reason).done(); const h = Buffer.alloc(8); h.write('ERRF', 0, 'ascii'); h.writeUInt32LE(8 + b.length, 4); sock.end(Buffer.concat([h, b])); };

  function service(r, requestId, sec, typeId) {
    const auth = r.nodeId(); r.dateTime(); const handle = r.u32(); r.u32(); r.str(); r.u32(); r.extension();
    const w = new Writer();
    const fault = (code) => { reply('MSG', requestId, responseHeader(new Writer().numId(ID.ServiceFault), handle, code).done(), sec); };
    if (typeId === ID.CreateSessionRequest) {
      const token = { ns: 1, type: 'g', value: crypto.randomBytes(16).toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-') };
      sessions.set(nodeIdText(token), { activated: false });
      stats.sessions++;
      responseHeader(w.numId(ID.CreateSessionResponse), handle);
      w.nodeId({ ns: 1, type: 'i', value: stats.sessions }).nodeId(token).f64(60000).bytes(crypto.randomBytes(32)).bytes(null);
      w.array([0], (x) => {
        x.str(url).str('urn:eagle-iims:opcua-sim').str('urn:eagle-iims').localizedText('Eagle OPC UA simulator').u32(0).str(null).str(null).array([url], (y, s) => y.str(s));
        x.bytes(null).u32(1).str(POLICY_NONE).array([{ id: 'anonymous', t: 0 }], (y, p) => y.str(p.id).u32(p.t).str(null).str(null).str(null));
        x.str('http://opcfoundation.org/UA-Profile/Transport/uatcp-uasc-uabinary').u8(0);
      });
      w.array(null).str(null).bytes(null).u32(0);
      return reply('MSG', requestId, w.done(), sec);
    }
    const sess = sessions.get(nodeIdText(auth));
    if (!sess) return fault(BAD.SessionIdInvalid);
    if (typeId === ID.ActivateSessionRequest) {
      r.str(); r.bytes(); r.array((x) => { x.bytes(); x.bytes(); }); r.array((x) => x.str());
      const tok = r.extension();
      if (tok.typeId.value !== ID.AnonymousIdentityToken || new Reader(tok.body).str() !== 'anonymous') return fault(BAD.IdentityTokenInvalid);
      sess.activated = true;
      responseHeader(w.numId(ID.ActivateSessionResponse), handle).bytes(crypto.randomBytes(32)).array([], null).i32(-1);
      return reply('MSG', requestId, w.done(), sec);
    }
    if (!sess.activated) return fault(BAD.SessionNotActivated);
    if (typeId === ID.CloseSessionRequest) {
      sessions.delete(nodeIdText(auth));
      return reply('MSG', requestId, responseHeader(w.numId(ID.CloseSessionResponse), handle).done(), sec);
    }
    if (typeId === ID.ReadRequest) {
      r.f64(); r.u32();
      const items = r.array((x) => { const id = x.nodeId(); const attr = x.u32(); x.str(); x.qualifiedName(); return { id, attr }; }) || [];
      stats.reads++;
      responseHeader(w.numId(ID.ReadResponse), handle);
      w.array(items, (x, it) => {
        const n = nodes.get(nodeIdText(it.id));
        if (!n) return x.u8(0x02).u32(BAD.NodeIdUnknown);
        if (it.attr !== 13 || n.cls !== 2) return x.u8(0x02).u32(BAD.AttributeIdInvalid);
        x.u8(0x09).variant(n.type, current(n)).dateTime(new Date());
      });
      w.i32(-1);
      return reply('MSG', requestId, w.done(), sec);
    }
    if (typeId === ID.WriteRequest) {
      const items = r.array((x) => { const id = x.nodeId(); const attr = x.u32(); x.str(); return { id, attr, dv: x.dataValue() }; }) || [];
      responseHeader(w.numId(ID.WriteResponse), handle);
      w.array(items, (x, it) => {
        const n = nodes.get(nodeIdText(it.id));
        if (!n) return x.u32(BAD.NodeIdUnknown);
        if (it.attr !== 13 || n.cls !== 2) return x.u32(BAD.AttributeIdInvalid);
        if (!n.writable) return x.u32(BAD.NotWritable);
        if (!it.dv.variant || it.dv.variant.type !== n.type || it.dv.variant.array) return x.u32(BAD.TypeMismatch);
        n.value = it.dv.variant.value; if (n.id === 'ns=1;s=Tank1.Level') levelWritten = n.value;
        stats.writes++;
        x.u32(0);
      });
      w.i32(-1);
      return reply('MSG', requestId, w.done(), sec);
    }
    if (typeId === ID.BrowseRequest) {
      r.nodeId(); r.dateTime(); r.u32(); r.u32();
      const items = r.array((x) => { const id = x.nodeId(); x.u32(); x.nodeId(); x.bool(); x.u32(); x.u32(); return id; }) || [];
      responseHeader(w.numId(ID.BrowseResponse), handle);
      w.array(items, (x, id) => {
        const n = nodes.get(nodeIdText(id));
        if (!n) return x.u32(BAD.NodeIdUnknown).bytes(null).i32(-1);
        x.u32(0).bytes(null).array(n.children || [], (y, cid) => {
          const c = nodes.get(cid);
          y.numId(c.cls === 2 ? 47 : 35).bool(true).nodeId(parseNodeId(cid)).qualifiedName({ ns: 1, name: c.name }).localizedText(c.name).u32(c.cls).numId(c.cls === 2 ? 63 : 58);
        });
      });
      w.i32(-1);
      return reply('MSG', requestId, w.done(), sec);
    }
    return fault(BAD.ServiceUnsupported);
  }

  function onChunk(type, chunk, body) {
    stats.chunksIn++;
    if (type === 'HEL') {
      const r = new Reader(body); r.u32(); const clientRecv = r.u32();
      sendSize = Math.max(8192, Math.min(clientRecv, bufferSize));
      const b = new Writer().u32(0).u32(bufferSize).u32(sendSize).u32(0).u32(0).done();
      const h = Buffer.alloc(8); h.write('ACKF', 0, 'ascii'); h.writeUInt32LE(8 + b.length, 4);
      return sock.write(Buffer.concat([h, b]));
    }
    if (type === 'CLO') return sock.end();
    const r = new Reader(body);
    const cid = r.u32();
    let sec;
    if (type === 'OPN') { const policy = r.str(); r.bytes(); r.bytes(); if (policy !== POLICY_NONE) return fail(0x80550000, 'Only SecurityPolicy None'); sec = null; }
    else { const tok = r.u32(); if (cid !== channelId || !tokens.has(tok)) return fail(BAD.SecureChannelIdInvalid, 'Unknown channel or token'); sec = new Writer().u32(channelId).u32(tok).done(); }
    r.u32(); const requestId = r.u32();
    const acc = (partial.get(requestId) || []).concat([body.slice(r.o)]);
    if (chunk === 'C') { partial.set(requestId, acc); return; }
    partial.delete(requestId);
    const m = new Reader(Buffer.concat(acc));
    const typeId = m.nodeId().value;
    if (type === 'OPN') {
      m.nodeId(); m.dateTime(); const handle = m.u32(); m.u32(); m.str(); m.u32(); m.extension();
      m.u32(); const reqType = m.u32(); m.u32(); m.bytes(); const want = m.u32();
      if (reqType === 1) { if (cid !== channelId) return fail(BAD.SecureChannelIdInvalid, 'Renewal for an unknown channel'); stats.renewals++; }
      else { channelId = nextChannel++; stats.channels++; }
      const tok = nextToken++; tokens.add(tok);
      const life = Math.min(want || lifetimeMs, lifetimeMs);
      const w = responseHeader(new Writer().numId(ID.OpenSecureChannelResponse), handle).u32(0).u32(channelId).u32(tok).dateTime(new Date()).u32(life).bytes(null);
      return reply('OPN', requestId, w.done(), new Writer().u32(channelId).str(POLICY_NONE).bytes(null).bytes(null).done());
    }
    service(m, requestId, sec, typeId);
  }

  sock.on('data', (d) => {
    rx = rx.length ? Buffer.concat([rx, d]) : d;
    while (rx.length >= 8) {
      const size = rx.readUInt32LE(4);
      if (size < 8 || size > bufferSize) return fail(0x80080000, 'Chunk larger than the receive buffer');
      if (rx.length < size) return;
      const msg = rx.slice(0, size); rx = rx.slice(size);
      try { onChunk(msg.toString('ascii', 0, 3), msg.toString('ascii', 3, 4), msg.slice(8)); } catch (e) { return fail(0x80020000, e.message); }
    }
  });
  sock.on('error', () => {});
}

const server = net.createServer(serve);
server.listen(port, '127.0.0.1', () => { console.log('OPC UA simulator listening on ' + url); if (process.send) process.send('ready'); });
process.on('message', (m) => { if (m === 'stats' && process.send) process.send({ stats }); });
process.on('disconnect', () => process.exit(0));
