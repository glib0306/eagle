'use strict';
// Runs a browser scenario in Electron's Chromium (hidden window, empty profile) and prints its result for test/run.js.
// Usage: electron test/browser.js <scenario.js>   (arguments for the scenario in EAGLE_SCENARIO_ARGS, JSON)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app, BrowserWindow } = require('electron');

let scenario;
try { scenario = require(path.resolve(process.argv[process.argv.length - 1])); }
catch (e) { process.stdout.write('@@RESULT@@' + JSON.stringify({ fatal: 'The scenario does not load: ' + (e.stack || String(e)) }) + '\n'); app.exit(1); }
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'eagle-browser-'));
app.setPath('userData', profile);

app.whenReady().then(async () => {
  if (!scenario) return;
  const win = new BrowserWindow({ show: false, width: 1280, height: 860, webPreferences: { contextIsolation: true, sandbox: true } });
  const wc = win.webContents;
  const console = [];
  wc.on('console-message', (e, level, message) => { if (level >= 2) console.push(message); });
  const loaded = () => new Promise((resolve) => wc.once('did-finish-load', resolve));
  const page = {
    goto: async (url) => { const l = loaded(); await win.loadURL(url).catch(() => undefined); await l; },
    reload: async () => { const l = loaded(); wc.reload(); await l; },
    eval: (js) => wc.executeJavaScript(js, true),
    // Cuts the network like DevTools does (every request of the page fails; the service worker's cache still answers).
    offline: async (on) => {
      if (!wc.debugger.isAttached()) { wc.debugger.attach('1.3'); await wc.debugger.sendCommand('Network.enable'); }
      await wc.debugger.sendCommand('Network.emulateNetworkConditions', { offline: !!on, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    },
    resize: (w, h) => win.setContentSize(w, h),
    consoleErrors: () => console.slice()
  };
  let out;
  try { out = await scenario(page, JSON.parse(process.env.EAGLE_SCENARIO_ARGS || '{}')); } catch (e) { out = { fatal: e.stack || String(e) }; }
  process.stdout.write('@@RESULT@@' + JSON.stringify(out) + '\n');
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* removed by the system later */ }
  app.exit(0);
});
