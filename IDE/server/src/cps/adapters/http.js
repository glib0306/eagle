'use strict';
// HTTP adapters (no external dependencies; plain HTTP or HTTPS on the plant network):
//   HttpJsonAdapter  devices and gateways with a JSON REST interface. Channel address "/path#json.key"; one request
//                    per path and poll. Outputs: the address may add "> METHOD /path" (default: POST to the same
//                    path) and the body is {"<last key>": value}; the worker reads the value back to verify it.
//   CameraAdapter    IP cameras with an HTTP snapshot URL (JPEG). Keeps the latest picture for the snapshot API;
//                    channels: "online" (1/0), "bytes" (picture size), "latency" (ms), "changed" (% of the picture
//                    bytes that differ from the previous one, a cheap activity indicator).
// Device: host, port; config { https, basePath, headers, username, password, snapshotPath, timeoutMs }.
const http = require('http');
const https = require('https');

function parseAddress(addr) {
  const [read, write] = String(addr || '').split('>').map((x) => x.trim());
  const m = /^(\/[^#\s]*)(?:#([A-Za-z0-9_.[\]-]+))?$/.exec(read || '');
  if (!m) throw new Error('HTTP address must look like /path#json.key');
  let w = { method: 'POST', path: m[1] };
  if (write !== undefined) {
    const wm = /^(?:(POST|PUT|PATCH)\s+)?(\/\S*)$/i.exec(write);
    if (!wm) throw new Error('HTTP write target must look like "PUT /path"');
    w = { method: (wm[1] || 'POST').toUpperCase(), path: wm[2] };
  }
  return { path: m[1], key: m[2] || null, write: w };
}

function pick(o, key) {
  if (!key) return o;
  return key.replace(/\[(\d+)\]/g, '.$1').split('.').reduce((x, k) => (x === null || x === undefined ? undefined : x[k]), o);
}
function toNumber(v) {
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string') { const s = v.trim().toLowerCase(); if (s === 'true' || s === 'on') return 1; if (s === 'false' || s === 'off') return 0; v = s === '' ? NaN : Number(s); }
  return typeof v === 'number' && isFinite(v) ? v : null;
}

class HttpBase {
  constructor(device, opts) {
    this.device = device; this.cfg = device.config || {};
    this.timeoutMs = Number(this.cfg.timeoutMs) || (opts && opts.timeoutMs) || 3000;
    this.agent = null;
  }
  async connect() {
    if (!this.device.host) throw new Error('HTTP device needs a host');
    const lib = this.cfg.https ? https : http;
    this.agent = new lib.Agent({ keepAlive: true, maxSockets: 2 });
  }
  // A reused keep-alive connection that the device closed meanwhile fails with "socket hang up" / ECONNRESET: a read
  // (GET) is tried once more on a new connection before the device counts as unreachable. Writes are never repeated.
  async call(method, path, body) {
    try { return await this.call1(method, path, body); }
    catch (e) {
      if (method !== 'GET' || e.http || !(e.code === 'ECONNRESET' || /socket hang up/i.test(e.message))) throw e;
      return this.call1(method, path, body, true);
    }
  }
  call1(method, path, body, fresh) {
    const lib = this.cfg.https ? https : http;
    const headers = Object.assign({ Accept: 'application/json, image/jpeg, */*' }, this.cfg.headers && typeof this.cfg.headers === 'object' ? this.cfg.headers : {});
    if (this.cfg.username) headers.Authorization = 'Basic ' + Buffer.from(this.cfg.username + ':' + (this.cfg.password || '')).toString('base64');
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    if (data) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = data.length; }
    const full = String(this.cfg.basePath || '').replace(/\/$/, '') + path;
    return new Promise((resolve, reject) => {
      const req = lib.request({ host: this.device.host, port: this.device.port || (this.cfg.https ? 443 : 80), method, path: full, headers, agent: fresh ? false : this.agent,
        rejectUnauthorized: this.cfg.https ? this.cfg.verifyCertificate !== false : undefined }, (res) => {
        const chunks = []; let size = 0;
        res.on('data', (d) => { size += d.length; if (size > 20 * 1024 * 1024) { req.destroy(new Error('response too large')); return; } chunks.push(d); });
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          if (res.statusCode >= 400) reject(Object.assign(new Error('HTTP ' + res.statusCode + ' from ' + method + ' ' + full), { http: true }));
          else resolve({ status: res.statusCode, type: String(res.headers['content-type'] || ''), body: buf });
        });
      });
      req.setTimeout(this.timeoutMs, () => req.destroy(new Error('HTTP request timed out')));
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });
  }
  close() { if (this.agent) { this.agent.destroy(); this.agent = null; } }
}

class HttpJsonAdapter extends HttpBase {
  async read(channels) {
    const byPath = new Map();
    const out = [];
    for (const ch of channels) {
      let a; try { a = parseAddress(ch.address); } catch (e) { out.push({ channelId: ch.id, value: null, quality: 'bad', error: e.message }); continue; }
      if (!byPath.has(a.path)) {
        try {
          const r = await this.call('GET', a.path);
          let json; try { json = JSON.parse(r.body.toString('utf8')); } catch (e) { json = r.body.toString('utf8').trim(); }
          byPath.set(a.path, { json });
        } catch (e) {
          if (!e.http) throw e; // the device is unreachable: report it offline
          byPath.set(a.path, { error: e.message });
        }
      }
      const got = byPath.get(a.path);
      if (got.error) { out.push({ channelId: ch.id, value: null, quality: 'bad', error: got.error }); continue; }
      const v = toNumber(pick(got.json, a.key));
      out.push(v === null ? { channelId: ch.id, value: null, quality: 'bad', error: 'No number at ' + a.path + (a.key ? '#' + a.key : '') }
        : { channelId: ch.id, value: v * ch.scale + ch.offset, quality: 'good' });
    }
    return out;
  }
  async write(ch, value) {
    const a = parseAddress(ch.address);
    const raw = (value - ch.offset) / ch.scale;
    await this.call(a.write.method, a.write.path, a.key ? { [a.key.split('.').pop()]: raw } : { value: raw });
  }
}

class CameraAdapter extends HttpBase {
  constructor(device, opts) { super(device, opts); this.prev = null; this.timeoutMs = Math.max(this.timeoutMs, 5000); }
  async read(channels) {
    const t = Date.now();
    let r;
    try { r = await this.call('GET', this.cfg.snapshotPath || '/snapshot.jpg'); }
    catch (e) { if (!e.http) throw e; return channels.map((ch) => ({ channelId: ch.id, value: ch.address === 'online' ? 0 : null, quality: ch.address === 'online' ? 'good' : 'bad', error: e.message })); }
    const img = r.body;
    if (!(img.length > 3 && img[0] === 0xff && img[1] === 0xd8)) {
      return channels.map((ch) => ({ channelId: ch.id, value: ch.address === 'online' ? 0 : null, quality: ch.address === 'online' ? 'good' : 'bad', error: 'The snapshot is not a JPEG picture' }));
    }
    let changed = null;
    if (this.prev) { const n = Math.min(this.prev.length, img.length); let diff = Math.abs(this.prev.length - img.length); for (let i = 0; i < n; i++) if (this.prev[i] !== img[i]) diff++; changed = Math.round((diff / Math.max(this.prev.length, img.length)) * 1000) / 10; }
    this.prev = img;
    this.snapshot = { jpeg: img, at: new Date().toISOString() };
    const vals = { online: 1, bytes: img.length, latency: Date.now() - t, changed };
    return channels.map((ch) => {
      const v = vals[String(ch.address || '').toLowerCase()];
      if (v === undefined) return { channelId: ch.id, value: null, quality: 'bad', error: 'Camera channels are online, bytes, latency or changed' };
      return v === null ? { channelId: ch.id, value: null, quality: 'uncertain', error: 'Needs two pictures' } : { channelId: ch.id, value: v * ch.scale + ch.offset, quality: 'good' };
    });
  }
  async write() { throw new Error('Camera channels are read-only'); }
  // The latest picture, sent to the CPS service for GET /devices/:id/snapshot.
  takeSnapshot() { const s = this.snapshot; this.snapshot = null; return s; }
}

module.exports = { HttpJsonAdapter, CameraAdapter, parseAddress };
