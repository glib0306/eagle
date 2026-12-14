// Eagle App Runtime service worker (web edition, where the browser allows one: https or this computer): keeps the
// runtime's own files so an application opens and reloads without the network. Business data is never cached here
// (the offline copy lives in the runtime's own database); /api requests always go to Eagle Engine.
const CACHE = 'eagle-runtime';
const scope = new URL(self.registration.scope).pathname; // e.g. /run/

async function listed() {
  const files = new Set(['./']);
  try {
    const m = await (await fetch('./manifest.json', { cache: 'no-store' })).json();
    Object.keys(m).forEach((k) => {
      const x = m[k];
      files.add('./' + x.file);
      (x.css || []).forEach((f) => files.add('./' + f));
      (x.assets || []).forEach((f) => files.add('./' + f));
    });
  } catch (e) { /* no manifest: files are cached as they are used */ }
  return Array.from(files).map((f) => new URL(f, self.registration.scope).href);
}

// Keeps the files of the current build and drops those of earlier builds.
async function refresh() {
  const want = await listed();
  const root = new URL('./', self.registration.scope).href;
  const c = await caches.open(CACHE);
  await Promise.all(want.map((u) => c.match(u).then((hit) => (hit && u !== root ? null : fetch(u, { cache: 'no-store' }).then((r) => (r.ok ? c.put(u, r) : null)))).catch(() => null)));
  const keys = await c.keys();
  await Promise.all(keys.filter((r) => /\/assets\//.test(r.url) && want.indexOf(r.url) < 0).map((r) => c.delete(r)));
}

self.addEventListener('install', (e) => { e.waitUntil(refresh().then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(self.clients.claim()); });

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.indexOf(scope) !== 0) return;
  const fresh = req.mode === 'navigate' || /\/(eagle-app|manifest)\.json$/.test(url.pathname) || url.pathname === scope;
  if (fresh) {
    // The page and its settings: the network first (updates arrive at once), the cache when offline.
    e.respondWith(fetch(req).then((r) => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(req.mode === 'navigate' ? new URL('./', self.registration.scope).href : req, copy)); if (req.mode === 'navigate') refresh().catch(() => undefined); }
      return r;
    }).catch(() => caches.match(req.mode === 'navigate' ? new URL('./', self.registration.scope).href : req, { ignoreSearch: true }).then((r) => r || Response.error())));
    return;
  }
  // Built files have content hashes in their names: the cache first.
  e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((r) => {
    if (r.ok && /\/assets\//.test(url.pathname)) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
    return r;
  })));
});
