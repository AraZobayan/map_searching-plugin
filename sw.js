// 源码预览使用下面的版本和清单。发布时由 tools/build.cjs 生成这一段。
const VERSION = '6.3.0';
const files = [
  './', 'style.css', 'manifest.webmanifest',
  'assets/shop.svg', 'assets/shop-180.png', 'assets/shop-192.png', 'assets/shop-512.png',
  'cities.js', 'city-picker.js', 'place-picker.js', 'travel-time.js', 'memory-cache.js',
  'poi-categories.js', 'poi-search.js', 'poi-store.js', 'route-stations.js',
  'line-search.js', 'walking-poi.js', 'shop-card.js', 'debug-panel.js',
  'map-renderer.js', 'result-panel.js', 'app.js', 'pwa.js',
];
// end-precache

const base = self.registration.scope;
const prefix = 'metro-shops:' + base + ':';
const cacheName = prefix + VERSION;
const assets = new Set(files.map(file => new URL(file, base).href));

self.addEventListener('install', event => {
  // addAll 整批成功才写入，避免安装了一半的版本接管页面。
  // 带摘要的文件可以直接复用首屏下载的副本，固定路径的文件仍需获取本次发布的版本。
  const requests = files.map(file => new Request(new URL(file, base), {
    cache: file.startsWith('bundles/') ? 'default' : 'reload',
  }));
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(requests)));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith(prefix) && name !== cacheName)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data === 'activate-update') event.waitUntil(self.skipWaiting());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (request.mode === 'navigate') {
    url.search = '';
    if (url.href === base + 'index.html') url.href = base;
  }
  // 仅接管上述静态文件。配置、高德 SDK、地图、查询和代理请求均由浏览器直接处理。
  if (!assets.has(url.href)) return;
  event.respondWith(caches.match(url.href, { cacheName }).then(hit => hit || fetch(request)));
});
