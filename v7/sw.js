// Network first, so a deploy shows up on the next load. The cache is only for offline.
const CACHE = 'a7-1'; // prefix differs from the root app's cache, which this must not delete
const SHELL = ['./', 'css/app.css', 'fonts/cinzel.woff2', 'fonts/alegreya.woff2', 'manifest.webmanifest', 'icons/icon.svg',
  ...['app', 'engine', 'dsp', 'worklet', 'settings', 'classifier', 'recorder', 'captions', 'orb'].map((f) => `js/${f}.js`)];

self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('a7-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
));
self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;
  e.respondWith(fetch(request).then((res) => {
    if (res.ok) { const copy = res.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(request, copy))); }
    return res;
  }).catch(async () => (await caches.match(request, { ignoreSearch: true })) || Response.error()));
});
