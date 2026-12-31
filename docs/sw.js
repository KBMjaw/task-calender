importScripts('config.js');

const CACHE = 'task-tracker';
const SHELL = ['./', 'styles.css', 'config.js', 'theme.js', 'logic.js', 'buddy.js', 'buddy.css', 'app.js', 'hanken-grotesk.woff2', 'icons/192.png', 'manifest.webmanifest'];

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

async function message() {
  try {
    const sub = await self.registration.pushManager.getSubscription();
    const res = await fetch(API_URL, { method: 'POST', body: JSON.stringify({ action: 'pending', endpoint: sub.endpoint }) });
    const { data } = await res.json();
    if (data.progress) {
      const [now, ...others] = data.progress;
      const line = p => `${p.done} of ${p.total} daily tasks done`;
      if (now) return { title: `${now.name}: ${now.level}% done today`, tag: 'progress',
        body: [line(now), ...others.map(p => `${p.name}: ${p.level}%`)].join('\n') };
      return { title: 'Team progress', body: 'Open the app to see today\'s progress.', tag: 'progress' };
    }
    const parts = ['daily', 'weekly', 'monthly'].filter(t => data[t]).map(t => `${data[t]} ${t}`);
    const lines = [];
    if (parts.length) lines.push(`Pending today: ${parts.join(', ')}`);
    if (data.late) lines.push(`Overdue, last day to mark: ${data.late}`);
    if (lines.length) return { title: 'Task reminder', body: lines.join('\n'), tag: 'reminder' };
  } catch (e) { /* offline or slow: use the general text */ }
  return { title: 'Task Tracker', body: 'Open the app to see today\'s tasks.', tag: 'reminder' };
}
self.addEventListener('push', e => e.waitUntil(message().then(async ({ title, body, tag }) => {
  await self.registration.showNotification(title, { body, tag, renotify: true, icon: 'icons/192.png' });
  // An open app refreshes, so the admin sees the new numbers too.
  if (tag === 'progress') (await self.clients.matchAll({ type: 'window' })).forEach(c => c.postMessage('progress'));
})));

self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then(list =>
    list.length ? list[0].focus() : self.clients.openWindow('./')));
});
