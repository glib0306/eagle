'use strict';
// Connection of the Eagle IIMS desktop clients (the Eagle IIMS IDE) to Eagle Engine: REST over HTTP and live
// updates over WebSocket. Runs in Electron's main process, so the session token never reaches the page and no CORS rules
// apply. opts.client names the client to Eagle Engine (sessions, audit trail).
const http = require('http');
const fs = require('fs');
const WebSocket = require('ws');
const license = require('./license'); // next to this file in eagle_IIMS/shared/node and in the programs' lib/

class EagleClient {
  constructor(opts) {
    this.client = opts.client || 'api';
    this.host = opts.host || '127.0.0.1';
    this.apiPort = opts.apiPort || 46101;
    this.wsPort = opts.wsPort || null;
    this.timeoutMs = opts.timeoutMs || 130000;
    this.token = null;
    this.user = null;
    this.license = null;
    this.ws = null;
    this.wsState = 'closed';
    this.onMessage = opts.onMessage || (() => {});
    this.onState = opts.onState || (() => {});
    this.reconnectTimer = null;
    this.watched = new Set();
  }

  // Raw request: resolves { status, body, text, headers } for every HTTP status; rejects only when unreachable.
  request(method, path, body, extra) {
    const o = extra || {};
    return new Promise((resolve, reject) => {
      const data = body === undefined || body === null ? null : (typeof body === 'string' ? body : JSON.stringify(body));
      const headers = Object.assign({ Accept: 'application/json', 'X-Eagle-Client': this.client }, o.headers || {});
      if (data !== null) { headers['Content-Type'] = o.contentType || 'application/json'; headers['Content-Length'] = Buffer.byteLength(data); }
      if (this.token && !o.noAuth) headers.Authorization = 'Bearer ' + this.token;
      const req = http.request({ host: this.host, port: this.apiPort, method, path, headers, timeout: o.timeoutMs || this.timeoutMs }, (res) => {
        const chunks = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          if (/json/.test(res.headers['content-type'] || '')) { try { json = JSON.parse(text); } catch (e) { json = null; } }
          if (res.statusCode === 401 && this.token && !o.noAuth) { this.token = null; this.user = null; this.closeWs(); this.onState({ session: 'expired' }); }
          resolve({ status: res.statusCode, body: json, text: json ? undefined : text, headers: { 'x-execution-id': res.headers['x-execution-id'], 'content-disposition': res.headers['content-disposition'] } });
        });
      });
      req.on('timeout', () => req.destroy(new Error('Eagle Engine did not answer in time')));
      req.on('error', (e) => reject(new Error(e.code === 'ECONNREFUSED' ? 'Eagle Engine is not reachable at ' + this.host + ':' + this.apiPort : e.message)));
      if (data !== null) req.write(data);
      req.end();
    });
  }

  // Streams a file as the request body (e.g. a Windows edition published for download); resolves like request().
  upload(method, path, file, contentType) {
    return new Promise((resolve, reject) => {
      const headers = { Accept: 'application/json', 'X-Eagle-Client': this.client, 'Content-Type': contentType || 'application/octet-stream', 'Content-Length': fs.statSync(file).size };
      if (this.token) headers.Authorization = 'Bearer ' + this.token;
      const req = http.request({ host: this.host, port: this.apiPort, method, path, headers, timeout: 600000 }, (res) => {
        const chunks = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null; try { json = JSON.parse(text); } catch (e) { json = null; }
          resolve({ status: res.statusCode, body: json, text: json ? undefined : text, headers: {} });
        });
      });
      req.on('timeout', () => req.destroy(new Error('Eagle Engine did not answer in time')));
      req.on('error', (e) => reject(new Error(e.code === 'ECONNREFUSED' ? 'Eagle Engine is not reachable at ' + this.host + ':' + this.apiPort : e.message)));
      fs.createReadStream(file).on('error', (e) => req.destroy(e)).pipe(req);
    });
  }

  // Streams a binary response (e.g. a gzip backup) into a file; resolves { status, bytes } and removes partial files.
  download(path, file) {
    return new Promise((resolve, reject) => {
      const headers = { 'X-Eagle-Client': this.client };
      if (this.token) headers.Authorization = 'Bearer ' + this.token;
      const req = http.request({ host: this.host, port: this.apiPort, method: 'GET', path, headers, timeout: 600000 }, (res) => {
        if (res.statusCode !== 200) {
          const chunks = []; res.on('data', (d) => chunks.push(d));
          res.on('end', () => { let msg = 'HTTP ' + res.statusCode; try { msg = JSON.parse(Buffer.concat(chunks).toString('utf8')).error || msg; } catch (e) { /* not JSON */ } reject(new Error(msg)); });
          return;
        }
        const out = fs.createWriteStream(file); let bytes = 0;
        res.on('data', (d) => { bytes += d.length; });
        res.pipe(out);
        out.on('finish', () => resolve({ status: 200, bytes }));
        const fail = (e) => { out.destroy(); try { fs.unlinkSync(file); } catch (x) { /* nothing written */ } reject(e); };
        res.on('error', fail); out.on('error', fail);
      });
      req.on('timeout', () => req.destroy(new Error('Eagle Engine did not answer in time')));
      req.on('error', (e) => reject(e));
      req.end();
    });
  }

  async identity() {
    const r = await this.request('GET', '/api/system/identity', null, { noAuth: true, timeoutMs: 5000 });
    if (r.status !== 200) throw new Error('Unexpected answer from ' + this.host + ':' + this.apiPort + ' (HTTP ' + r.status + ')');
    if (r.body && r.body.wsPort) this.wsPort = r.body.wsPort;
    return r.body;
  }

  // License of the Eagle Engine (QR code license, see license.js). The code the server sends is checked here as well:
  // it must be signed by QR Generator. Resolves the server's license status with `usable` and, when not usable, `reason`.
  async checkLicense() {
    const r = await this.request('GET', '/api/license', null, { noAuth: true, timeoutMs: 8000 });
    if (r.status === 404) throw new Error('This Eagle Engine does not support licenses; update it');
    if (r.status !== 200 || !r.body) throw new Error((r.body && r.body.error) || 'License status not available (HTTP ' + r.status + ')');
    const s = r.body;
    let reason = null;
    if (!s.licensed) reason = 'Eagle Engine is not licensed: ' + (s.message || 'no license installed') + (s.machineId && String(s.message || '').indexOf(s.machineId) < 0 ? ' (machine ID of the Eagle Engine computer: ' + s.machineId + ')' : '');
    else {
      const p = license.parse(s.code);
      if (!p.license || p.license.id !== s.license.id) reason = 'Eagle Engine sent a license that was not issued by Eagle IIMS QR Generator';
    }
    this.license = Object.assign({}, s, { usable: !reason, reason, clientMachineId: (() => { try { return license.machineId(); } catch (e) { return null; } })() });
    return this.license;
  }

  async login(username, password) {
    const lic = await this.checkLicense();
    if (!lic.usable) throw new Error(lic.reason);
    const r = await this.request('POST', '/api/auth/login', { username, password, client: this.client }, { noAuth: true, timeoutMs: 15000 });
    if (r.status !== 200) throw new Error((r.body && r.body.error) || 'Login failed (HTTP ' + r.status + ')');
    // Two-step sign-in is on for this user: the code from the authenticator app comes next (loginMfa).
    if (r.body.mfaRequired) return { mfaRequired: true, mfaToken: r.body.mfaToken };
    this.token = r.body.token;
    this.user = r.body.user;
    this.connectWs();
    return { user: r.body.user, expiresInMin: r.body.expiresInMin };
  }

  async loginMfa(mfaToken, code) {
    const r = await this.request('POST', '/api/auth/mfa', { mfaToken, code }, { noAuth: true, timeoutMs: 15000 });
    if (r.status !== 200) throw new Error((r.body && r.body.error) || 'Sign-in failed (HTTP ' + r.status + ')');
    this.token = r.body.token;
    this.user = r.body.user;
    this.connectWs();
    return { user: r.body.user, expiresInMin: r.body.expiresInMin };
  }

  // First-run setup on the computer Eagle Engine runs on: creates the first System Administrator (only while Eagle
  // Engine has no users) and signs in as that user, like login(). Needs a usable license, like every sign-in.
  async setup(o) {
    const lic = await this.checkLicense();
    if (!lic.usable) throw new Error(lic.reason);
    const body = { username: String(o.username || '').trim(), password: String(o.password || ''), displayName: o.displayName || undefined, email: o.email || undefined, client: this.client };
    const r = await this.request('POST', '/api/auth/setup', body, { noAuth: true, timeoutMs: 20000 });
    if (r.status !== 201) throw new Error((r.body && r.body.error) || 'Setup failed (HTTP ' + r.status + ')');
    if (!r.body.token) throw new Error('This Eagle Engine is too old for the first-run setup of the IDE; update it');
    this.token = r.body.token;
    this.user = r.body.user;
    this.connectWs();
    return { user: r.body.user, expiresInMin: r.body.expiresInMin };
  }

  // Sign-in on the computer Eagle Engine runs on, without a password: masterKey comes from that installation's
  // config/secrets.json. Resolves null when Eagle Engine does not offer it (turned off, or another computer).
  async localLogin(masterKey) {
    const lic = await this.checkLicense();
    if (!lic.usable) throw new Error(lic.reason);
    const c = await this.request('GET', '/api/auth/local', null, { noAuth: true, timeoutMs: 8000 });
    if (c.status !== 200 || !c.body || !c.body.enabled) return null;
    const crypto = require('crypto');
    const k = crypto.createHmac('sha256', String(masterKey)).update('eagle-ide-local-signin-v1').digest();
    const proof = crypto.createHmac('sha256', k).update(String(c.body.nonce)).digest('hex');
    const r = await this.request('POST', '/api/auth/local', { nonce: c.body.nonce, proof }, { noAuth: true, timeoutMs: 15000 });
    if (r.status !== 200) throw new Error((r.body && r.body.error) || 'Sign-in failed (HTTP ' + r.status + ')');
    this.token = r.body.token;
    this.user = r.body.user;
    this.connectWs();
    return { user: r.body.user, expiresInMin: r.body.expiresInMin };
  }

  async logout() {
    if (this.token) await this.request('POST', '/api/auth/logout', {}).catch(() => {});
    this.token = null; this.user = null;
    this.closeWs();
  }

  connectWs() {
    this.closeWs();
    if (!this.token) return;
    const port = this.wsPort || this.apiPort + 1;
    const ws = new WebSocket('ws://' + this.host + ':' + port + '/?token=' + encodeURIComponent(this.token));
    this.ws = ws;
    this.setWs('connecting');
    ws.on('open', () => { this.setWs('open'); this.watched.forEach((id) => ws.send(JSON.stringify({ type: 'watchExecution', id }))); });
    ws.on('message', (m) => { try { this.onMessage(JSON.parse(m)); } catch (e) { /* ignore malformed */ } });
    ws.on('error', () => {});
    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.setWs('closed');
      if (this.token) this.reconnectTimer = setTimeout(() => this.connectWs(), 3000);
    });
  }

  // Live log lines of an execution are sent only to connections that watch it.
  watchExecution(id, on) {
    if (on) this.watched.add(id); else this.watched.delete(id);
    if (this.ws && this.wsState === 'open') this.ws.send(JSON.stringify({ type: on ? 'watchExecution' : 'unwatchExecution', id }));
  }

  closeWs() {
    clearTimeout(this.reconnectTimer);
    const ws = this.ws; this.ws = null;
    if (ws) { try { ws.close(); } catch (e) { /* closed */ } }
    this.setWs('closed');
  }

  setWs(s) { if (s !== this.wsState) { this.wsState = s; this.onState({ ws: s }); } }
}

module.exports = { EagleClient };
