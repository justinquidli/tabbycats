// Minimal notification-only service worker (no fetch handler, so it never intercepts or caches requests).
// Handles Web Push events (iOS 16.4+ Home Screen PWAs, Android, background desktop browsers) and
// focuses/opens TabbyCats when a notification is tapped.
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : '' };
  }
  const title = typeof data.title === 'string' && data.title ? data.title : 'TabbyCats';
  const body = typeof data.body === 'string' ? data.body : 'New activity on TabbyCats';
  const tag = typeof data.tag === 'string' ? data.tag : 'tabbycats-push';
  const url = typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/';
  const badgeCount = Number.isInteger(data.badgeCount) && data.badgeCount > 0 ? data.badgeCount : 1;

  event.waitUntil(
    Promise.all([
      self.registration.showNotification(title, {
        body,
        icon: '/icon-192.png',
        badge: '/badge-96.png?v=2',
        tag,
        data: { url },
      }),
      self.navigator && typeof self.navigator.setAppBadge === 'function'
        ? self.navigator.setAppBadge(badgeCount).catch(() => {})
        : Promise.resolve(),
    ]),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const targetUrl = typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          client.focus();
          if (data.cast) client.postMessage({ type: 'tabbycats:open-thread', cast: data.cast });
          else if (targetUrl !== '/') client.postMessage({ type: 'tabbycats:open-url', url: targetUrl });
          return;
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
    }),
  );
});
