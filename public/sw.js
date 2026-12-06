// Capri service worker: speeds up repeat visits by caching static assets.
// Navigations are never cached and never served from the cache: a page saved
// during a deploy window left the app blank on phones where it was installed
// (2026-12-05); the app needs the network anyway. Bumped to v7 on 2026-12-05.
const CACHE = "capri-v7";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    // Pages always come from the network: never cache them, never serve a
    // cached one. A page saved during a deploy window once left the app
    // blank on phones where it was installed, and the cached copy kept
    // being served instead of the fresh page.
    return; // let the browser handle the navigation
  }

  // Static assets (JS, CSS, fonts, images): serve from cache, refresh in the background.
  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached);
      return cached ?? network;
    }),
  );
});
