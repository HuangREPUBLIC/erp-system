// Service Worker：缓存页面外壳，没网时也能打开（数据接口不缓存）。
// 改了前端就把版本号 +1，旧缓存会被丢弃。
const CACHE = "erp-v102";
const SHELL = [
  "/", "/index.html", "/styles.css", "/manifest.webmanifest", "/app-icon.svg", "/icon-192.png", "/icon-512.png", "/apple-touch-icon.png",
  "/js/util.js", "/js/brand.js", "/js/state.js", "/js/api.js", "/js/ui.js", "/js/router.js", "/js/shell.js", "/js/viewer.js",
  "/shared/sizes.js", "/shared/calc/quantities.js", "/shared/calc/materials.js", "/shared/calc/costing.js", "/shared/calc/index.js",
  "/js/auth.js", "/js/home.js", "/js/contract.js", "/js/packings.js", "/js/import.js",
  "/js/style-editor.js", "/js/style-basic.js", "/js/style-quantity.js", "/js/style-materials.js", "/js/style-cost.js", "/js/style-po.js", "/js/style-sheets.js", "/js/purchase-order.js", "/js/stock.js", "/js/inbound.js", "/js/outbound.js",
  "/js/mine.js", "/js/users.js", "/js/masters.js", "/js/pwa.js", "/js/boot.js",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) =>
    Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  // 只处理本站的 GET；接口一律走网络
  if (req.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api")) return;
  // 优先网络（拿到最新），没网再用缓存
  e.respondWith(
    fetch(req).then((res) => {
      if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req).then((hit) => hit || caches.match("/index.html")))
  );
});
