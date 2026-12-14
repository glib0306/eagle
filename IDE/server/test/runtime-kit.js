'use strict';
// What the browser scenarios of the Eagle App Runtime (runtime-*.js, run by test/browser.js) share: the helpers every
// scenario's page code starts with (PRELUDE), Eagle Engine requests over HTTP, and the step runner.
const http = require('http');

// Page helpers: each scenario adds its own after these (buttons, menus, dialogs of its screens).
const PRELUDE = `
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (el) => (el ? el.innerText.replace(/\\s+/g, ' ').trim() : '');
const waitFor = async (fn, ms, what) => {
  const until = Date.now() + (ms || 15000);
  for (;;) { let v = null; try { v = fn(); } catch (e) { v = null; } if (v) return v; if (Date.now() > until) throw new Error('Timed out waiting for ' + what); await sleep(100); }
};
const setValue = (el, value) => {
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
};
const field = (label, root) => {
  const f = Array.from((root || document).querySelectorAll('.field')).find((x) => x.querySelector('span') && text(x.querySelector('span')).indexOf(label) === 0);
  if (!f) throw new Error('No field "' + label + '"');
  return f.querySelector('input, select, textarea');
};
`;

// An Eagle Engine API call with a bearer token: { status, body (JSON or null), text }.
function request(port, method, url, body, token) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const headers = { Authorization: 'Bearer ' + token };
    if (data) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data); }
    const req = http.request({ host: '127.0.0.1', port, method, path: '/api' + url, headers }, (res) => {
      let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => { let j = null; try { j = JSON.parse(t); } catch (e) { /* text */ } resolve({ status: res.statusCode, body: j, text: t }); });
    });
    req.on('error', reject); if (data) req.write(data); req.end();
  });
}

// A scenario's tools: ui(code) runs page code after the prelude (PRELUDE + the scenario's own helpers), admin() calls
// Eagle Engine as the administrator, step() runs one checked step into results (with the screen text when it fails;
// @@STEP@@ lines tell test/run.js where a scenario that does not finish was).
function scenario(page, a, prelude) {
  const results = [];
  const ui = (body) => page.eval('(async () => {' + PRELUDE + prelude + '\n' + body + '\n})()');
  const admin = (method, url, body) => request(a.api, method, url, body, a.adminToken);
  const step = async (name, fn) => {
    const t = Date.now();
    process.stdout.write('@@STEP@@' + name + '\n');
    try { const detail = await fn(); results.push({ name, ok: true, ms: Date.now() - t, detail: detail === undefined ? null : detail }); }
    catch (e) {
      const screen = await page.eval("(document.querySelector('.modal') || document.querySelector('.content') || document.body).innerText.slice(0, 400)").catch(() => '');
      results.push({ name, ok: false, error: e.message, screen });
    }
  };
  return { results, ui, admin, step, J: JSON.stringify };
}

module.exports = { PRELUDE, request, scenario };
