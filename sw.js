const CACHE_NAME = 'shmoney-v4';
const FILES = ['./', './index.html', './style.css', './script.js', './manifest.json', './icon-192.png', './icon-512.png'];
const urls = new Set(FILES.map(path => new URL(path, self.location.href).href));
self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(FILES.map(path => new Request(path, {cache:'reload'})));
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith('shmoney-') && key !== CACHE_NAME) await caches.delete(key);
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || !url.pathname.startsWith(new URL('./', self.location.href).pathname)) return;
  const isNavigation = request.mode === 'navigate';
  if (!isNavigation && !urls.has(url.href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    try {
      const response = await fetch(request, {cache:'no-cache'});
      if (response.ok) { try { await cache.put(request, response.clone()); } catch (_) {} }
      return response;
    } catch (_) {
      return await cache.match(request) || (isNavigation && await cache.match('./index.html')) || new Response('Offline', {status:503});
    }
  })());
});
