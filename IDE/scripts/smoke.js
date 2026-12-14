'use strict';
// Starts the Eagle IIMS IDE (source tree, or the packaged exe given as argument) in smoke-test mode: the window is not shown,
// the page must load, render the login or the workbench, and expose the main-process bridge.
//   node scripts/smoke.js                     -> electron . from the source tree
//   node scripts/smoke.js dist\...\EagleIDE.exe -> the packaged application
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
const exe = process.argv[2];
const outFile = path.join(os.tmpdir(), 'eagle-ide-smoke-' + process.pid + '.json');
const cmd = exe ? path.resolve(exe) : require('electron');
const args = (exe ? [] : [root]).concat(['--smoke-test=' + outFile]);

const child = spawn(cmd, args, { cwd: root, stdio: 'inherit', windowsHide: true });
const timer = setTimeout(() => { child.kill(); console.error('Smoke test: no answer within 60 s'); process.exit(1); }, 60000);
child.on('exit', (code) => {
  clearTimeout(timer);
  let r = null;
  try { r = JSON.parse(fs.readFileSync(outFile, 'utf8')); fs.unlinkSync(outFile); } catch (e) { /* no result written */ }
  if (!r) { console.error('Smoke test: the IDE exited (' + code + ') without a result'); process.exit(1); }
  console.log(JSON.stringify(r, null, 2));
  console.log(r.ok ? 'Smoke test passed' : 'Smoke test FAILED');
  process.exit(r.ok ? 0 : 1);
});
