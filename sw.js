const CACHE_NAME = "taiwan-cp-guide-v54";
const CORE = [
  "./",
  "./index.html",
  "./v2/index.html",
  "./v2/style.css",
  "./v2/effects.css",
  "./v2/effects.js",
  "./v2/app.js",
  "./v2/appearance.js",
  "./v2/appearance-options.json",
  "./data/notion_catalog_snapshot.js",
  "./data/notion_image_mirror.js",
  "./data/competition_ladders.js",
  "./manifest.json"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(CORE))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys
        .filter(key => (key.startsWith("taiwan-cp-guide-") || key.startsWith("coding-course-live-api-")) && key !== CACHE_NAME && key !== API_CACHE_NAME)
        .map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

const LIVE_API_ORIGIN = self.location.hostname.endsWith(".github.io") ? "https://taiwan-cp-guide.vercel.app" : self.location.origin;
const LIVE_API_PREFIX = "/api/coding-course/";
const API_CACHE_NAME = "coding-course-live-api-v2";

async function cacheLiveResponse(request, response) {
  if (!response || !response.ok) return response;
  const cache = await caches.open(API_CACHE_NAME);
  await cache.put(request, response.clone());
  return response;
}

async function networkFirst(request) {
  // Manual refreshes must never read or populate the offline API cache.
  if (new URL(request.url).searchParams.has("fresh")) return fetch(request);
  const cache = await caches.open(API_CACHE_NAME);
  try {
    const response = await fetch(request);
    if (response.ok) return await cacheLiveResponse(request, response);
    if (response.status < 500) return response; // Never resurrect deleted/missing pages.
    return (await cache.match(request)) || response;
  } catch (error) {
    const cached = await cache.match(request);
    if (cached) return cached;
    throw error;
  }
}

self.addEventListener("fetch", event => {
  if (!event.request.url.startsWith("http")) return;

  const url = new URL(event.request.url);

  if (url.origin === LIVE_API_ORIGIN && url.pathname.startsWith(LIVE_API_PREFIX)) {
    event.respondWith(networkFirst(event.request));
    return;
  }

  if (url.origin !== self.location.origin) return;

  if (event.request.mode === "navigate") {
    event.respondWith(
      fetch(event.request)
        .then(response => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
          }
          return response;
        })
        .catch(() => caches.match(event.request).then(r => r || caches.match("./v2/index.html")))
    );
    return;
  }

  const isNetworkFirstAsset = /\/(?:v2\/(?:app|style|appearance|notion-renderer)\.(?:js|css)|v2\/appearance-options\.json|data\/(?:notion_catalog_snapshot|notion_image_mirror)\.js)$/.test(url.pathname);
  event.respondWith(
    isNetworkFirstAsset
      ? fetch(event.request)
          .then(response => {
            if (response && response.ok) {
              const copy = response.clone();
              caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
            }
            return response;
          })
          .catch(() => caches.match(event.request))
      : caches.match(event.request).then(cached => {
          const network = fetch(event.request)
            .then(response => {
              if (response && response.ok) {
                const copy = response.clone();
                caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
              }
              return response;
            })
            .catch(() => cached);
          return cached || network;
        })
  );
});
