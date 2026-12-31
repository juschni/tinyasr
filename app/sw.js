const CACHE = "diktat-v6";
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
const STARTUP = [
  "models/silero_vad.onnx.gz",
  "models/tinylid.bin.gz",
  "models/tinypar.tpar.gz",
  "models/fr-de.tzf.gz",
  "__cursor/assets/models/silero_vad.onnx",
  "__cursor/assets/models/tinylid.bin",
  "__cursor/assets/models/tinypar.tpar",
  "__cursor/assets/models/fr-de.tzf",
];

async function cacheOne(cache, url) {
  try {
    const res = await fetch(url);
    if (res && res.ok) await cache.put(url, res);
  } catch {}
}

self.addEventListener("install", ev => {
  ev.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL);
    await Promise.all(STARTUP.map(url => cacheOne(cache, url)));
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

function cacheable(url) {
  return url.pathname.includes("/models/") || url.pathname.includes("/__cursor/assets/models/")
    || SHELL.some(item => url.pathname.endsWith(item.replace("./", "/")) || url.pathname.endsWith(item.slice(1)));
}

self.addEventListener("fetch", ev => {
  const req = ev.request;
  if (req.method !== "GET") return;
  if (req.cache === "only-if-cached" && req.mode !== "same-origin") return;
  ev.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const url = new URL(req.url);
    const cached = await cache.match(req, { ignoreSearch: true });
    if (cached && cacheable(url)) return withIsolation(cached);
    try {
      const fresh = await fetch(req);
      if (fresh && fresh.ok) await cache.put(req, fresh.clone());
      return withIsolation(fresh);
    } catch (err) {
      if (cached) return withIsolation(cached);
      throw err;
    }
  })());
});
