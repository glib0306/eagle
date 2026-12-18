'use strict';
// HTTP calls of workflow "http" steps: only to this computer or the allowed networks, by IP address (Eagle IIMS sends
// nothing to the internet). JSON in and out; 15 s time limit; answers up to 2 MB.
const http = require('http');
const https = require('https');
const config = require('../core/config');
const netutil = require('../core/netutil');

function checkUrl(u) {
  let url;
  try { url = new URL(String(u || '')); } catch (e) { throw new Error('Not an address: ' + u); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only http:// and https:// addresses can be called');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || netutil.isLoopback(host)) return url;
  if (!/^[0-9.]+$/.test(host) && host.indexOf(':') < 0) throw new Error('Give the address by IP (a name could lead outside the local network): ' + host);
  const nets = config.get().network.allowedNetworks.filter((n) => !/^0\.0\.0\.0\/0$|^::\/0$/.test(n));
  if (!nets.some((n) => netutil.ipInCidr(host, n))) throw new Error(host + ' is not on this computer or in the allowed networks');
  return url;
}

function call(o) {
  const url = checkUrl(o.url);
  const method = String(o.method || 'GET').toUpperCase();
  const data = o.body === undefined || method === 'GET' ? null : Buffer.from(typeof o.body === 'string' ? o.body : JSON.stringify(o.body));
  const headers = Object.assign({ Accept: 'application/json' }, data ? { 'Content-Type': typeof o.body === 'string' ? 'text/plain' : 'application/json', 'Content-Length': data.length } : {});
  Object.keys(o.headers || {}).forEach((k) => { if (/^[A-Za-z0-9-]{1,64}$/.test(k) && !/^(host|content-length|connection)$/i.test(k)) headers[k] = String(o.headers[k]).slice(0, 1000); });
  const lib = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request({ hostname: url.hostname, port: url.port || (url.protocol === 'https:' ? 443 : 80), path: url.pathname + url.search, method, headers, agent: false, rejectUnauthorized: false }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; if (text.length > 2 * 1024 * 1024) req.destroy(new Error('The answer is larger than 2 MB')); });
      res.on('end', () => {
        let body = text;
        if (/json/i.test(res.headers['content-type'] || '')) { try { body = JSON.parse(text); } catch (e) { body = text; } }
        resolve({ status: res.statusCode, body, headers: { 'content-type': res.headers['content-type'] || null } });
      });
    });
    req.setTimeout(15000, () => req.destroy(new Error('No answer from ' + url.host + ' within 15 s')));
    req.on('error', (e) => reject(new Error('HTTP call to ' + url.host + ' failed: ' + e.message)));
    req.end(data || undefined);
  });
}

module.exports = { call, checkUrl };
