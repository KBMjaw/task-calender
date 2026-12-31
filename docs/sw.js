importScripts('config.js');

const CACHE = 'task-tracker';
const SHELL = ['./', 'styles.css', 'config.js', 'theme.js', 'logic.js', 'app.js', 'hanken-grotesk.woff2', 'icons/192.png', 'manifest.webmanifest'];

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)));
});
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

// Newest files when online, saved files when offline. API calls are never cached.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.registration.scope)) return;
  e.respondWith(fetch(e.request).then(res => {
    if (res.ok) {
      const copy = res.clone();
      e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, copy)));
    }
    return res;
  }).catch(async () => (await caches.match(e.request, { ignoreSearch: true })) || Response.error()));
});

async function reminderText() {
  try {
    const sub = await self.registration.pushManager.getSubscription();
    const res = await fetch(API_URL, { method: 'POST', body: JSON.stringify({ action: 'pending', endpoint: sub.endpoint }) });
    const { data } = await res.json();
    const parts = ['daily', 'weekly', 'monthly'].filter(t => data[t]).map(t => `${data[t]} ${t}`);
    const lines = [];
    if (parts.length) lines.push(`Pending today: ${parts.join(', ')}`);
    if (data.late) lines.push(`Overdue, last day to mark: ${data.late}`);
    if (lines.length) return lines.join('\n');
  } catch (e) { /* offline or slow: use the general text */ }
  return 'Open the app to check your tasks for today.';
}
self.addEventListener('push', e => e.waitUntil(reminderText().then(body =>
  self.registration.showNotification('Task reminder', { body, icon: 'icons/192.png', tag: 'reminder' }))));

self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(list =>
    list.length ? list[0].focus() : self.clients.openWindow('./')));
});
