/*
 * H5 外壳预缓存。规则只有两条，其余一律放行给浏览器：
 *
 * 1. `/api/` 永远 network-only——缓存接口响应会让学员看到别人的课程、过期的成绩，
 *    任何“离线体验”的收益都抵不上这种数据错乱。
 * 2. 导航请求 network-first，断网时回落到预缓存的外壳；静态资源 cache-first。
 *
 * 版本号变更即清空旧缓存，避免改版后用户仍拿到上一版 index.html。
 */
const CACHE = 'ola-shell-v2';
const SHELL = ['/', '/index.html', '/manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      // 任一外壳文件缺失都不该让整个安装失败：缺的那份仍会走网络。
      .then((cache) => Promise.all(SHELL.map((url) => cache.add(url).catch(() => undefined))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

const cacheable = (response) =>
  response.ok && response.type === 'basic' && !/no-store/i.test(response.headers.get('cache-control') || '');

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (cacheable(response))
            caches.open(CACHE).then((cache) => cache.put('/index.html', response.clone()));
          return response;
        })
        .catch(async () => (await caches.match('/index.html')) || Response.error()),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(
      (hit) =>
        hit ||
        fetch(request).then((response) => {
          if (cacheable(response)) caches.open(CACHE).then((cache) => cache.put(request, response.clone()));
          return response;
        }),
    ),
  );
});
