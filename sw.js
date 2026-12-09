/*
 * Service worker minimo: "prima la rete, poi la copia salvata".
 * Così la pagina si riapre anche se l'hotspot perde internet per un attimo,
 * ma quando c'è rete si usa sempre la versione più recente dell'app.
 */
const CACHE = 'videobooth-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return; // Google, relay ecc.: mai in cache
  e.respondWith((async () => {
    try {
      const res = await fetch(req);
      if (res.ok) (await caches.open(CACHE)).put(req, res.clone());
      return res;
    } catch (err) {
      const hit = await caches.match(req, { ignoreSearch: false });
      if (hit) return hit;
      throw err;
    }
  })());
});
