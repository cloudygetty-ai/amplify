// AMPLIFY Service Worker — offline shell
// Pages: network first (new deploys show up at once), cache as offline fallback.
// Static assets: cache first.
const CACHE = 'amplify-v7';
const ASSETS = [
  '/',
  '/index.html',
  '/watch.html',
  '/icon-192.png',
  '/icon-512.png',
  '/icon.svg',
  '/manifest.json',
  'https://fonts.googleapis.com/css2?family=Share+Tech+Mono&family=Outfit:wght@300;400;500;600;700&family=Orbitron:wght@400;700;900&display=swap'
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(CACHE).then(cache =>
      cache.addAll(ASSETS).catch(err => console.warn('SW cache partial failure (fonts may fail offline):', err))
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
  );
  self.clients.claim();
});

function put(req, res){
  if(res && res.status === 200 && (res.type === 'basic' || res.type === 'cors')){
    const copy = res.clone();
    caches.open(CACHE).then(c => c.put(req, copy));
  }
  return res;
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if(req.method !== 'GET' || req.url.startsWith('blob:')) return;

  if(req.mode === 'navigate' || req.destination === 'document'){
    e.respondWith(
      fetch(req).then(res => put(req, res))
        .catch(() => caches.match(req).then(r => r || caches.match('/')))
    );
    return;
  }
  e.respondWith(
    caches.match(req).then(cached => cached || fetch(req).then(res => put(req, res)))
  );
});
