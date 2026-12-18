'use strict';
// Compatibility matrix of this release (SRS 6.6): what Eagle IIMS supports, the versions its test suites run on, and
// what this installation runs now. "Tested" names the automated suite that exercises it; "Not tested" is said plainly.
const os = require('os');
const db = require('./db');
const pkg = require('../../package.json');

const RELEASE = pkg.version;

// [area, component, supported, tested with, how it is tested]
const MATRIX = [
  ['Operating system', 'Windows', 'Windows 7 SP1, 8.1, 10, 11 (64-bit); Windows Server 2012 R2 and later', 'Windows 11 Pro 64-bit', 'server suite, IDE suite (Electron), installer smoke test'],
  ['Operating system', 'Linux', 'Eagle Engine runs on Node.js 12 and MySQL 5.6 on Linux; no Linux installer is built yet', 'Not tested', 'no Linux test run in this release'],
  ['Operating system', 'Android', 'Android 6.0 (API 23) and later for built APKs (compiled against API 30)', 'API 30 build (AGP 3.4.0, Gradle 5.4.1, JDK 8)', 'Build › Android APK test build'],
  ['Runtime', 'Node.js', '12.22.x (the bundled runtime of Eagle Engine)', 'Node.js 12.22.12', 'every suite'],
  ['Runtime', 'Electron (IDE)', '22.x', 'Electron 22.3.27 (Chromium 108)', 'IDE suite'],
  ['Runtime', 'Python (prediction models)', '3.6 to 3.7 (3.7.9 bundled)', 'Python 3.7.9', 'server suite: model training and predictions'],
  ['Database', 'MySQL', '5.6.x (the bundled, managed BizDB); 5.6 / 5.7 / MariaDB 10.x as external sources', 'MySQL 5.6.51', 'every suite'],
  ['Database', 'SQLite', 'SQLite 3.39 (sql.js) for offline applications in the App Runtime', 'sql.js 1.8.0 (SQLite 3.39.3)', 'server suite: offline sync and conflicts; IDE suite: runtime offline'],
  ['Browser', 'Chromium-based (Chrome, Edge 79+)', 'Chrome / Edge 64 and later (build target chrome64)', 'Chromium 108', 'IDE suite: App Runtime in Chromium'],
  ['Browser', 'Firefox', 'Not supported in this release (built for ES2018; expected to work, not checked)', 'Not tested', 'no automated Firefox run in this release'],
  ['Hardware protocol', 'Modbus TCP / RTU', 'Modbus TCP; RTU over serial ports', 'built-in Modbus simulator', 'server suite'],
  ['Hardware protocol', 'OPC UA', 'OPC UA binary (opc.tcp), SecurityPolicy None with anonymous sign-in (signed or encrypted channels: through a gateway)', 'built-in OPC UA test server', 'server suite'],
  ['Hardware protocol', 'Siemens S7', 'S7-300/400/1200/1500 over ISO-on-TCP (PUT/GET allowed)', 'built-in S7 simulator', 'server suite'],
  ['Hardware protocol', 'MQTT', 'MQTT 3.1.1 brokers', 'built-in test broker', 'server suite'],
  ['Hardware protocol', 'Serial RS-232/485', 'Text devices: values, scales, NMEA GPS, RFID / barcode / QR scanners', 'virtual serial pairs (TCP)', 'server suite'],
  ['Hardware protocol', 'HTTP / JSON devices and cameras', 'REST devices, IP cameras (JPEG snapshot)', 'test HTTP devices', 'server suite'],
  ['Directory', 'LDAP / Active Directory', 'LDAP v3 simple bind (ldap:// and ldaps://)', 'test directory server', 'server suite'],
  ['AI', 'Local model servers', 'OpenAI-compatible: llama.cpp server, LocalAI, Ollama', 'test model server', 'server suite']
];

let sqliteVersion = null;
async function sqlite() {
  if (sqliteVersion) return sqliteVersion;
  try { const S = await require('sql.js')(); const d = new S.Database(); sqliteVersion = d.exec('select sqlite_version()')[0].values[0][0]; d.close(); } catch (e) { sqliteVersion = null; }
  return sqliteVersion;
}

// What this installation runs now.
async function installed() {
  const my = await db.one('SELECT VERSION() AS v').catch(() => null);
  const py = await require('../models/python').find(false).catch(() => ({}));
  return {
    release: RELEASE, os: os.type() + ' ' + os.release() + ' (' + os.arch() + ')', node: process.version, mysql: my ? my.v : null,
    sqlite: await sqlite(), python: py && py.version ? py.version : null,
    libraries: Object.keys(pkg.dependencies || {}).map((k) => k + ' ' + pkg.dependencies[k])
  };
}

async function matrix() {
  return { release: RELEASE, items: MATRIX.map((m) => ({ area: m[0], component: m[1], supported: m[2], tested: m[3], how: m[4], status: m[3] === 'Not tested' ? 'not-tested' : 'tested' })), installed: await installed() };
}

module.exports = { matrix, RELEASE };
