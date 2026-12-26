// Minimal notification-only service worker (no fetch handler, so it never intercepts or caches requests).
// Used so desktop/mobile PWAs and browsers that require ServiceWorkerRegistration.showNotification()
// can deliver alerts and focus the TabbyCats window when clicked.
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          client.focus();
          if (data.cast) client.postMessage({ type: 'tabbycats:open-thread', cast: data.cast });
          return;
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow('/');
    }),
  );
});
