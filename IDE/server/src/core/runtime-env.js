'use strict';
// Detects the runtime environment shown on the Server Settings page.
const os = require('os');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const db = require('./db');
const paths = require('./paths');

function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: 10000 }, (err, stdout, stderr) => {
      resolve(err ? null : (String(stdout) + String(stderr)).trim());
    });
  });
}

function windowsName() {
  const r = os.release(); // e.g. 6.1.7601 (Windows 7), 10.0.22631 (Windows 11 when build >= 22000)
  const parts = r.split('.').map(Number);
  let name = 'Windows';
  if (parts[0] === 6 && parts[1] === 1) name = 'Windows 7';
  else if (parts[0] === 6 && parts[1] === 2) name = 'Windows 8';
  else if (parts[0] === 6 && parts[1] === 3) name = 'Windows 8.1';
  else if (parts[0] === 10) name = parts[2] >= 22000 ? 'Windows 11' : 'Windows 10';
  return name;
}

let cache = null;

async function detect(force) {
  if (cache && !force) return cache;
  const pyOut = (await run('python', ['--version'])) || (await run('py', ['-3', '--version']));
  const py = pyOut ? (/Python\s+(\d+\.\d+\.\d+)/.exec(pyOut) || [])[1] : null;
  const node = process.versions.node;
  const mysqlVer = db.getInfo().version;
  const bundled = path.join(paths.MYSQL_HOME, 'bin', 'mysqld.exe');
  const items = [
    { id: 'node', name: 'Node.js', version: 'v' + node, ok: Number(node.split('.')[0]) >= 12, required: '12.x or newer', note: Number(node.split('.')[0]) === 12 ? 'Legacy (Windows 7) profile' : 'Modern profile' },
    { id: 'python', name: 'Python', version: py ? 'v' + py : 'not found', ok: !!py && /^3\.(7|8|9|1\d)/.test(py), required: '3.7 or newer', note: py ? 'Available for processing workers' : 'Install Python 3.7 for Python workers' },
    { id: 'mysql', name: 'MySQL', version: mysqlVer ? 'v' + mysqlVer.split('-')[0] : 'not connected', ok: !!mysqlVer && /^5\.6\.|^5\.7\.|^8\./.test(mysqlVer), required: '5.6 or newer', note: fs.existsSync(bundled) ? 'MySQL managed by Eagle Engine' : 'External MySQL' },
    { id: 'os', name: process.platform === 'win32' ? windowsName() + ' (' + (os.arch() === 'x64' ? '64-bit' : os.arch()) + ')' : os.type() + ' ' + os.arch(), version: os.release(), ok: process.platform === 'win32' ? Number(os.release().split('.')[0]) >= 6 : true, required: 'Windows 7 SP1 or newer', note: os.hostname() }
  ];
  cache = { items, checkedAt: new Date().toISOString() };
  return cache;
}

module.exports = { detect, windowsName };
