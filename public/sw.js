// Service worker: makes the site installable and lets the app open offline.
// It never caches /api (personal data, live slots) or the admin panel.
const CACHE = 'pretty-hair-v2';
const SHELL = [
  '/', '/ne', '/app', '/login', '/offline.html', '/manifest.webmanifest',
  '/css/base.css', '/css/home.css', '/css/app.css',
  '/js/ui.js', '/js/fx.js', '/js/landing.js', '/js/app.js', '/js/login.js', '/js/shopform.js', '/js/install.js', '/js/push.js', '/js/growth.js', '/js/pay.js', '/js/dash.js', '/js/track.js', '/js/qr.js', '/js/photo.js',
  '/js/ask.js', '/js/palette.js', '/js/lang.js', '/js/me.js', '/js/biz.js', '/js/money.js', '/js/texts.js',
  '/img/icon.svg', '/img/icon-192.png', '/img/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/admin') || url.pathname.startsWith('/js/admin')) return;
  // Network first, so people always get the latest version; the cache is only the fallback.
  e.respondWith((async () => {
    try {
      const res = await fetch(req);
      if (res.ok && res.type === 'basic') {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
      }
      return res;
    } catch {
      const hit = await caches.match(req, { ignoreSearch: req.mode === 'navigate' });
      if (hit) return hit;
      if (req.mode === 'navigate') return caches.match('/offline.html');
      return Response.error();
    }
  })());
});

// Phone notifications: booking updates for barbers, reminders for customers.
self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch { m = { body: e.data?.text() }; }
  e.waitUntil(self.registration.showNotification(m.title || 'Pretty Hair Unisex Salon', {
    body: m.body || '', icon: '/img/icon-192.png', badge: '/img/icon-192.png', tag: m.tag, renotify: !!m.tag, data: { url: m.url || '/app' },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/app', location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = wins.find((w) => new URL(w.url).pathname.startsWith('/app'));
    if (win) { await win.focus(); return win.navigate(url).catch(() => {}); }
    return self.clients.openWindow(url);
  })());
});
