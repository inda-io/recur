// Recur service worker: makes the app installable, opens offline from the last copy, and shows push notifications.
const SHELL = 'recur-shell-v1';
const FILES = ['/', '/styles.css', '/recur.js', '/api.js', '/app.js', '/favicon.svg', '/icons/logo.svg', '/icons/icon-192.png', '/manifest.webmanifest'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== SHELL).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// App shell: network first (so a deploy shows up at once), the cached copy when offline.
// Data, sign-in and pictures always go to the network.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (/^\/(api|inda|profilepic)\//.test(url.pathname)) return;
  e.respondWith(fetch(e.request)
    .then(res => {
      if (res.ok && res.type === 'basic') {
        const copy = res.clone();
        caches.open(SHELL).then(c => c.put(e.request.mode === 'navigate' ? '/' : e.request, copy));
      }
      return res;
    })
    .catch(() => caches.match(e.request.mode === 'navigate' ? '/' : e.request).then(r => r || Response.error())));
});

// Payload from the server: { title, body, url, tag }.
self.addEventListener('push', e => {
  let msg;
  try { msg = e.data.json(); } catch { msg = { title: 'Recur', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(msg.title || 'Recur', {
    body: msg.body || '',
    icon: '/icons/icon-192.png',
    tag: msg.tag || undefined,
    data: { url: msg.url || '/' },
  }));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/', location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const open = list.find(c => c.url.startsWith(location.origin));
    return open ? open.focus().then(c => c.navigate(url)) : self.clients.openWindow(url);
  }));
});
