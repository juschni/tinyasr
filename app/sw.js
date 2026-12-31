const CACHE = "diktat-v3";
const SHELL = [
  "./",
  "./index.html",
  "./app.css",
  "./app.js",
  "./langs.js",
  "./worker.js",
  "./manifest.webmanifest",
  "./icon-192.png",
  "./icon-512.png",
  "./og.jpg",
  "./tinyasr.wasm",
  "./tinyasr-relaxed.wasm",
  "./tinyasr-mt.wasm",
  "./tinyasr-mt-relaxed.wasm",
];

self.addEventListener("install", ev => {
  ev.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL);
    self.skipWaiting();
  })());
});

self.addEventListener("activate", ev => {
  ev.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

function withIsolation(res) {
  if (!res || res.status === 0) return res;
  const h = new Headers(res.headers);
  h.set("Cross-Origin-Opener-Policy", "same-origin");
  h.set("Cross-Origin-Embedder-Policy", "require-corp");
  h.set("Cross-Origin-Resource-Policy", "cross-origin");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

self.addEventListener("fetch", ev => {
  const req = ev.request;
  if (req.method !== "GET") return;
  if (req.cache === "only-if-cached" && req.mode !== "same-origin") return;
  ev.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const url = new URL(req.url);
    const model = url.pathname.includes("/models/") || url.pathname.includes("/__cursor/assets/models/");
    const cached = await cache.match(req, { ignoreSearch: true });
    if (model && cached) return withIsolation(cached);
    try {
      const fresh = await fetch(req);
      if (fresh && fresh.ok) cache.put(req, fresh.clone());
      return withIsolation(fresh);
    } catch (err) {
      if (cached) return withIsolation(cached);
      throw err;
    }
  })());
});
