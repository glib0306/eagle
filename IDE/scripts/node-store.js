'use strict';
// Makes the package store the IDE carries for its Node build engine (server/node-store): every package of
// scripts/node-seed/package-lock.json (React, Next.js 13, Express, three.js, Vite 4, webpack 5, TypeScript, ...),
// downloaded once while developing (online). Projects using these packages build offline with nothing else.
// Usage: node scripts/node-store.js [<seed folder with package-lock.json>] [<out store>]
const path = require('path');
const store = require('../../shared/node/build/node-store');

(async () => {
  const seed = path.resolve(process.argv[2] || path.join(__dirname, 'node-seed'));
  const out = path.resolve(process.argv[3] || path.join(__dirname, '..', 'server', 'node-store'));
  let last = 0;
  const r = await store.prepare(seed, out, (t) => { if (Date.now() - last > 2000) { last = Date.now(); console.log(t); } });
  console.log('added', r.added, 'present', r.present, 'skipped', r.skipped.length, 'failed', r.failed.length);
  r.skipped.forEach((s) => console.log('  skipped', s));
  r.failed.forEach((s) => console.log('  FAILED', s));
  console.log('store', out, store.openStores([out]).count(), 'packages');
  process.exit(r.failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
