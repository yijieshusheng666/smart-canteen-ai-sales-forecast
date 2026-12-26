const VERSION = 'canteen-shell-1';
const paths = [
  '/',
  '/static/dishes.png',
  '/static/mark.svg',
  '/static/site.webmanifest',
  '/static/css/app.css',
  '/static/css/desk.css',
  '/static/js/api.js',
  '/static/js/app.js',
  '/static/js/charts.js',
  '/static/js/layout.js',
  '/static/js/offline.js',
  '/static/js/state.js',
  '/static/js/ui.js',
  '/static/js/views/admin_forecast.js',
  '/static/js/views/admin_menu.js',
  '/static/js/views/admin_orders.js',
  '/static/js/views/admin_reconcile.js',
  '/static/js/views/admin_report.js',
  '/static/js/views/admin_reviews.js',
  '/static/js/views/diner.js',
  '/static/js/views/nutrition.js',
  '/static/js/views/prep.js',
  '/static/js/views/store.js',
  '/static/js/views/sys.js',
];
self.addEventListener('install', (e) =>
  e.waitUntil(caches.open(VERSION).then((cache) => cache.addAll(paths))),
);
self.addEventListener('activate', (e) =>
  e.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith('canteen-shell-') && key !== VERSION) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin || !paths.includes(url.pathname))
    return;
  e.respondWith(
    (async () => {
      const cache = await caches.open(VERSION);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      try {
        const response = await fetch(e.request, { signal: controller.signal });
        if (response.ok && !response.redirected) {
          await cache.put(url.pathname, response.clone());
          return response;
        }
        return (await cache.match(url.pathname)) || response;
      } catch (error) {
        return (await cache.match(url.pathname)) || Response.error();
      } finally {
        clearTimeout(timer);
      }
    })(),
  );
});
