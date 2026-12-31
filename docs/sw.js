importScripts('config.js');

const CACHE = 'task-tracker';
const SHELL = ['./', 'styles.css', 'config.js', 'theme.js', 'logic.js', 'app.js', 'hanken-grotesk.woff2', 'icons/192.png', 'manifest.webmanifest'];

const fetchShell = () => Promise.all(SHELL.map(async path => {
  const res = await fetch(path, { cache: 'no-cache' });
  if (!res.ok) throw new Error(path);
  return [path, res];
}));

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(Promise.all([caches.open(CACHE), fetchShell()])
    .then(([cache, files]) => Promise.all(files.map(([path, res]) => cache.put(path, res)))));
});
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

// Fetches every file and replaces the saved set only when one has changed, all
// together, so an old page never runs with a new script.
async function update() {
  const cache = await caches.open(CACHE), files = await fetchShell();
  const changed = await Promise.all(files.map(async ([path, res]) => {
    const old = await cache.match(path);
    if (!old) return true;
    const [a, b] = (await Promise.all([old.arrayBuffer(), res.clone().arrayBuffer()])).map(x => new Uint8Array(x));
    return a.length !== b.length || a.some((byte, i) => byte !== b[i]);
  }));
  if (!changed.includes(true)) return;
  await Promise.all(files.map(([path, res]) => cache.put(path, res)));
  (await self.clients.matchAll({ type: 'window' })).forEach(c => c.postMessage('updated'));
}

// The app opens from the saved files at once, then looks for a newer version.
// API calls are never cached.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.registration.scope)) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(saved => saved || fetch(e.request)));
  if (e.request.mode === 'navigate') e.waitUntil(update().catch(() => {}));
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
