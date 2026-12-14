'use strict';
const path = require('path');
const fs = require('fs');

// Eagle Engine root folder (the folder holding package.json).
const ROOT = path.resolve(__dirname, '..', '..');

function resolve(p) {
  if (!p) return ROOT;
  return path.isAbsolute(p) ? path.normalize(p) : path.join(ROOT, p);
}

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
  return p;
}

module.exports = {
  ROOT,
  resolve,
  ensureDir,
  CONFIG_DIR: path.join(ROOT, 'config'),
  CONFIG_FILE: path.join(ROOT, 'config', 'server.json'),
  SECRETS_FILE: path.join(ROOT, 'config', 'secrets.json'),
  MYSQL_HOME: path.join(ROOT, 'mysql'),
  RUNTIME_DIST: path.join(ROOT, 'runtime', 'dist'),
  MIGRATIONS_DIR: path.join(ROOT, 'src', 'db', 'migrations')
};
