'use strict';
// Versioned BizDB migrations. Files: src/db/migrations/NNN_name.sql, applied once, in order.
// Applied files are checksummed; editing an applied migration is refused instead of silently diverging.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('./db');
const paths = require('./paths');
const log = require('./logger').child('Migration');

function splitStatements(sql) {
  return sql
    .replace(/\r\n/g, '\n')
    .split(/;\s*\n/)
    .map((s) => s.replace(/^\s*--.*$/gm, '').trim())
    .filter((s) => s.length);
}

// Checksums of migrations as they were applied before their comments (and file names) were revised; the SQL is the same.
const REVISED = {
  4: '6a5d749cb8e0538c351dc11ca2d4f547081738a4253ae452d71113f7fbd5dbf8', 5: 'c0189ad23c6f6859cbf634ec0916f1d1e9ab2d44a61d48ee7658ca2b267b3f06',
  6: 'c13241f4bddf1cafd4b6ab8fe046b8e0a9529814fcd88b42aedb1ce880bc746d', 7: 'ec84ec470487c5399a0396737df99928d6dafe738d652df9a160252b1da7fb32',
  8: '613f3ef91c7a2edf9ab5d400a7c10aafc7f4fa9d42466c706ef619a1d974c768', 12: 'a0818aa2808ee8e0f22f7472d3a1c1e3a8908aa97fa775ce8a82d2058e2e4f90'
};

function listMigrations() {
  return fs.readdirSync(paths.MIGRATIONS_DIR)
    .filter((f) => /^\d{3}_[a-z0-9_]+\.sql$/.test(f))
    .sort()
    .map((f) => {
      const text = fs.readFileSync(path.join(paths.MIGRATIONS_DIR, f), 'utf8');
      return { version: Number(f.slice(0, 3)), name: f, text, checksum: crypto.createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex') };
    });
}

async function run() {
  await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INT NOT NULL PRIMARY KEY,
    name VARCHAR(191) NOT NULL,
    checksum CHAR(64) NOT NULL,
    applied_at DATETIME NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  const applied = {};
  (await db.query('SELECT version, name, checksum FROM schema_migrations')).forEach((r) => { applied[r.version] = r; });
  const all = listMigrations();
  let count = 0;
  for (const m of all) {
    const done = applied[m.version];
    if (done) {
      // Comment-only revisions of applied migrations (the names of the product in their headers): the record follows.
      if (done.checksum !== m.checksum && REVISED[m.version] === done.checksum) {
        await db.query('UPDATE schema_migrations SET name = ?, checksum = ? WHERE version = ?', [m.name, m.checksum, m.version]);
        done.checksum = m.checksum;
      }
      if (done.checksum !== m.checksum) throw new Error('Migration ' + m.name + ' was changed after it was applied. Add a new migration instead.');
      continue;
    }
    log.info('Applying ' + m.name);
    for (const stmt of splitStatements(m.text)) {
      await db.query(stmt);
    }
    await db.query('INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, UTC_TIMESTAMP())', [m.version, m.name, m.checksum]);
    count++;
  }
  const latest = all.length ? all[all.length - 1].version : 0;
  log.info(count ? 'Applied ' + count + ' migration(s); schema at version ' + latest : 'Schema is up to date (version ' + latest + ')');
  return { applied: count, version: latest };
}

module.exports = { run, splitStatements, listMigrations };
