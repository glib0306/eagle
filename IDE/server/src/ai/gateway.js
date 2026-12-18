'use strict';
// Local AI gateway: Eagle Engine passes chat requests to a language model server on this computer or the local
// network (llama.cpp server, LocalAI, Ollama or any OpenAI-compatible /v1/chat/completions), never to the internet.
// config ai: { enabled, endpoint (base URL), model, timeoutMs, maxTokens, temperature }; an API key, when the local
// server wants one, is kept in the secrets file. The endpoint must be on this computer or in the allowed networks.
const http = require('http');
const https = require('https');
const config = require('../core/config');
const netutil = require('../core/netutil');
const { httpError: err } = require('../core/errors');

function settings() { return Object.assign({ enabled: false, endpoint: '', model: '', timeoutMs: 60000, maxTokens: 800, temperature: 0.2, logText: false, logRetentionDays: 90 }, config.get().ai || {}); }

// The endpoint as a URL whose host is local (loopback or inside the allowed networks); else an error message.
function checkEndpoint(endpoint) {
  let u;
  try { u = new URL(String(endpoint || '')); } catch (e) { return 'The AI server address must be a URL such as http://127.0.0.1:8080'; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'The AI server address must start with http:// or https://';
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost') return null;
  if (!/^[0-9.]+$/.test(host) && host.indexOf(':') < 0) return 'Give the AI server by its IP address (a name could lead outside the local network)';
  if (netutil.isLoopback(host)) return null;
  const nets = config.get().network.allowedNetworks.filter((n) => !/^0\.0\.0\.0\/0$|^::\/0$/.test(n));
  if (nets.some((n) => netutil.ipInCidr(host, n))) return null;
  return 'The AI server ' + host + ' is not on this computer or in the allowed networks: Eagle IIMS sends nothing to the internet';
}

function postJson(urlString, body, timeoutMs, apiKey) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlString);
    const data = Buffer.from(JSON.stringify(body));
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request({ hostname: u.hostname, port: u.port || (u.protocol === 'https:' ? 443 : 80), path: u.pathname + u.search, method: 'POST', agent: false,
      headers: Object.assign({ 'Content-Type': 'application/json', 'Content-Length': data.length }, apiKey ? { Authorization: 'Bearer ' + apiKey } : {}), rejectUnauthorized: false }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; if (text.length > 4 * 1024 * 1024) req.destroy(new Error('The AI answer is too long')); });
      res.on('end', () => {
        let json = null; try { json = JSON.parse(text); } catch (e) { json = null; }
        if (res.statusCode >= 400) return reject(err(502, 'The AI server answered ' + res.statusCode + ': ' + String((json && json.error && (json.error.message || json.error)) || text).slice(0, 300)));
        if (!json) return reject(err(502, 'The AI server did not answer with JSON'));
        resolve(json);
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(Object.assign(new Error('The AI server did not answer in ' + Math.round(timeoutMs / 1000) + ' s'), { status: 504 })));
    req.on('error', (e) => reject(e.status ? e : err(502, 'The AI server cannot be reached: ' + e.message)));
    req.end(data);
  });
}

// The model a call goes to: the one given (a model test), the enabled model of that code, the default registered
// model (ai/models.js), else the server and model of the AI gateway settings.
async function target(o) {
  const s = settings();
  const models = require('./models');
  const db = require('../core/db');
  const m = o.modelObject || (db.isConnected() ? await models.pick(o.model || null) : null);
  if (m) {
    const p = m.params || {};
    return { endpoint: m.endpoint, model: m.serverModel, temperature: p.temperature !== undefined ? p.temperature : s.temperature, maxTokens: p.maxTokens || s.maxTokens,
      timeoutMs: p.timeoutMs || s.timeoutMs, id: m.id, label: m.code + ' ' + m.version };
  }
  return { endpoint: s.endpoint, model: s.model, temperature: s.temperature, maxTokens: s.maxTokens, timeoutMs: s.timeoutMs, id: null, label: s.model || 'AI gateway' };
}

// messages: [{ role: system|user|assistant, content }] -> { text, model, usage, ms }
// opts: { model (code), purpose, username, temperature, maxTokens, modelObject (a model test: the gateway may be off) }
// Every call, answered or not, goes to the local inference log (ai/models.js).
async function chat(messages, opts) {
  const s = settings();
  const o0 = opts || {};
  if (!s.enabled && !o0.modelObject) throw err(409, 'The AI gateway is off: an administrator turns it on under Settings › AI Gateway');
  const tg = await target(o0);
  if (!tg.endpoint) throw err(409, 'No local AI model: an administrator registers one under AI Models, or sets the AI server under Settings');
  const bad = checkEndpoint(tg.endpoint);
  if (bad) throw err(409, bad);
  if (!Array.isArray(messages) || !messages.length || messages.length > 50) throw err(400, 'Give 1 to 50 messages');
  const clean = messages.map((m) => {
    const role = ['system', 'user', 'assistant'].indexOf(m && m.role) >= 0 ? m.role : null;
    if (!role || typeof m.content !== 'string') throw err(400, 'Each message needs a role (system, user, assistant) and its text');
    return { role, content: m.content.slice(0, 20000) };
  });
  const o = o0;
  const base = tg.endpoint.replace(/\/+$/, '');
  const url = /\/chat\/completions$/.test(base) ? base : /\/v1$/.test(base) ? base + '/chat/completions' : base + '/v1/chat/completions';
  const secrets = config.loadSecrets() || {};
  const t = Date.now();
  const promptText = clean.map((m) => m.role + ': ' + m.content).join('\n');
  const entry = { modelId: tg.id, label: tg.label, username: o.username || null, purpose: o.purpose || 'chat', promptChars: clean.reduce((n, m) => n + m.content.length, 0), promptText };
  let out; let text = null;
  try {
    out = await postJson(url, { model: tg.model || undefined, messages: clean, max_tokens: Math.min(Number(o.maxTokens) || tg.maxTokens, 4000), temperature: o.temperature !== undefined ? o.temperature : tg.temperature, stream: false },
      tg.timeoutMs, secrets.aiApiKey || null);
    const choice = out.choices && out.choices[0];
    text = choice && choice.message && typeof choice.message.content === 'string' ? choice.message.content : choice && typeof choice.text === 'string' ? choice.text : null;
    if (text === null) throw err(502, 'The AI server answered without a message');
  } catch (e) {
    await require('./models').log(Object.assign(entry, { ok: false, error: e.message, ms: Date.now() - t }));
    throw e;
  }
  const usage = out.usage || null;
  const ms = Date.now() - t;
  await require('./models').log(Object.assign(entry, { ok: true, ms, answerChars: text.length, answerText: text,
    promptTokens: usage && Number.isInteger(usage.prompt_tokens) ? usage.prompt_tokens : null, answerTokens: usage && Number.isInteger(usage.completion_tokens) ? usage.completion_tokens : null }));
  return { text, model: out.model || tg.model || null, modelId: tg.id, usage, ms };
}

function status() { const s = settings(); return { enabled: s.enabled, endpoint: s.endpoint, model: s.model, problem: s.enabled && s.endpoint ? checkEndpoint(s.endpoint) : null, apiKey: !!(config.loadSecrets() || {}).aiApiKey, logText: !!s.logText, logRetentionDays: s.logRetentionDays }; }

module.exports = { settings, checkEndpoint, chat, status };
