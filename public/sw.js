// 我愛鐵支撐 離線快取 Service Worker
// 只快取網頁檔案（Cache Storage），不會碰到 localStorage 裡的使用者資料。
const CACHE = "atc-v2"; // 改版本號 → 舊快取在啟用時會被全部清掉
const CORE = [
  "/",
  "/index.html",
  "/manifest.json",
  "/apple-touch-icon.png",
  "/icon-192.png",
  "/icon-512.png",
  "/favicon-32.png",
];

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE).then((cache) =>
      Promise.all(CORE.map((url) => cache.add(url).catch(() => {})))
    )
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.protocol !== "http:" && url.protocol !== "https:") return;

  // 開啟網頁：有網路就拿最新版（並更新快取）。
  // 網路太慢（超過 3 秒）先用快取讓畫面能開，但「背景繼續下載」，下載完會更新快取，下次開啟就是最新版。
  if (req.mode === "navigate") {
    event.respondWith(
      (async () => {
        const network = fetch(req).then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put("/index.html", copy));
          }
          return res;
        });
        const fallback = () => caches.match("/index.html").then((r) => r || caches.match("/"));
        const timeout = new Promise((resolve) => setTimeout(() => resolve(null), 3000));
        try {
          const first = await Promise.race([network, timeout]);
          if (first) return first;
          const cached = await fallback();
          if (cached) {
            event.waitUntil(network.catch(() => {})); // 背景繼續更新快取
            return cached;
          }
          return await network;
        } catch (e) {
          return (await fallback()) || Response.error();
        }
      })()
    );
    return;
  }

  // 其他檔案（程式、字型、圖片）：先用快取，同時背景更新
  event.respondWith(
    caches.match(req).then((cached) => {
      const network = fetch(req)
        .then((res) => {
          if (res && (res.ok || res.type === "opaque")) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
