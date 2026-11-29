self.addEventListener('push', event => {
  let data;
  try { data = event.data?.json(); } catch { data = {}; }
  event.waitUntil(self.registration.showNotification('JustMail', {
    body: data?.test ? '✓' : '✉',
    icon: '/icon-192.png',
    data: { id: /^[a-f0-9]{64}$/.test(data?.id ?? '') ? data.id : null },
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target = new URL('/', self.location.origin);
  if (event.notification.data?.id) target.searchParams.set('message', event.notification.data.id);
  event.waitUntil(self.clients.openWindow(target.href));
});
