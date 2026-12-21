/* Service Worker Push Notification Handlers */

self.addEventListener('push', (event) => {
  if (!event.data) return;

  let data;
  try {
    data = event.data.json();
  } catch (e) {
    data = { title: 'agy', body: event.data.text() };
  }

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      // Skip push notification if the webapp is currently visible in any window (unless it's a test push)
      const isVisible = clientList.some((client) => client.visibilityState === 'visible');
      if (isVisible && data.state !== 'test') {
        return;
      }

      return self.registration.showNotification(data.title || 'agy', {
        body: data.body || '',
        icon: '/icon-192.png',
        badge: '/badge-96.png',
        tag: data.tag || 'agy-notif',
        renotify: true,
        data: {
          session: data.session || null,
          state: data.state || null,
          url: '/'
        }
      });
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const session = event.notification.data?.session || null;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          client.focus();
          if (session) {
            client.postMessage({ type: 'focus-session', session });
          }
          return;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow('/').then((newClient) => {
          if (newClient && session) {
            newClient.postMessage({ type: 'focus-session', session });
          }
        });
      }
    })
  );
});
