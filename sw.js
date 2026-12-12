/* Хөгжил баг — офлайн кэш (зөвхөн апп-ын үндсэн файлууд). Өгөгдөл үргэлж серверээс ирнэ. */
const CACHE = 'hb-v1';
const SHELL = ['./', 'index.html', 'backend.js', 'config.js', 'vendor/supabase.js', 'manifest.webmanifest', 'img/logo-mark.png', 'img/logo-full.png', 'img/icon-192.png', 'img/icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // Supabase, CDN — шууд сүлжээгээр
  e.respondWith(fetch(e.request).then(r => { const c = r.clone(); caches.open(CACHE).then(cc => cc.put(e.request, c)); return r; }).catch(() => caches.match(e.request).then(r => r || caches.match('index.html'))));
});
