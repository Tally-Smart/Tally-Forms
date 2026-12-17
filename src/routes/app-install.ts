import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { FORMS } from '../forms/registry.js';

// Lets Chrome and Edge install Tally Forms as a desktop app (and phones add it to the home screen).
// One app for everyone: it opens on "Choose a form"; technicians pick a form, project managers
// use Backend sign-in, all in the same window.
// The service worker never stores pages or form data. It only shows an "offline" page
// when there is no connection, so nobody can be served an old submission list or a stale form.

const ICONS = [
  { src: '/assets/app/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
  { src: '/assets/app/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
  { src: '/assets/app/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
];

const COMMON = {
  lang: 'en-ZA',
  dir: 'ltr',
  display: 'standalone',
  background_color: '#F1F1F3',
  theme_color: '#141416',
  icons: ICONS,
  categories: ['business', 'productivity'],
};

export const MANIFEST = {
  ...COMMON,
  id: '/',
  name: 'Tally Smart Portal',
  short_name: 'Tally Smart Portal',
  description: 'Tally Smart Portal: staff and subcontractor portal for the Tally Solutions group, and the field forms.',
  // Opens on "Choose a form". Opening a form or Backend sign-in stays in the same app window.
  start_url: '/',
  scope: '/',
  shortcuts: [
    ...FORMS.map((f) => ({ name: f.title, url: `/f/${f.slug}`, icons: [{ src: '/assets/app/icon-192.png', sizes: '192x192' }] })),
    { name: 'Tally Smart Portal', url: '/admin', icons: [{ src: '/assets/app/icon-192.png', sizes: '192x192' }] },
  ],
};

// Bump when sw.js or the offline page changes, so browsers swap the old cache out.
const CACHE = 'tally-offline-v3';

// Drawn inline: the offline page cannot fetch anything else from the server.
const ICON_SVG = fs.readFileSync(path.join(config.publicDir, 'assets', 'app', 'icon.svg'), 'utf8').replace('<svg ', '<svg width="64" height="64" aria-hidden="true" ');

export const SERVICE_WORKER = `// Tally Smart Portal service worker. Pages, API calls and form data are never stored here:
// every request goes to the server. The only thing kept is a small "you're offline" page.
const CACHE = '${CACHE}';
const OFFLINE = '/offline';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.add(OFFLINE)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  // Only page loads are touched, and only to show the offline page when the network fails.
  if (event.request.mode !== 'navigate') return;
  event.respondWith((async () => {
    try {
      return (await event.preloadResponse) || (await fetch(event.request));
    } catch (err) {
      return (await caches.match(OFFLINE)) || Response.error();
    }
  })());
});

// Push notifications (sent by add-ons such as Tasks). The server decides the wording; nothing is stored here.
// A push must always show a notification: iPhones stop delivering to sites that receive pushes silently.
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (err) { data = { body: event.data ? event.data.text() : '' }; }
  const url = typeof data.url === 'string' && data.url.startsWith('/') && !data.url.startsWith('//') ? data.url : '/admin';
  event.waitUntil(self.registration.showNotification(data.title || 'Tally Smart Portal', {
    body: data.body || 'You have a new notification',
    icon: '/assets/app/icon-192.png',
    badge: '/assets/app/icon-192.png',
    tag: data.tag || undefined,
    renotify: !!data.tag,
    data: { url },
  }));
});

// Now and then the browser swaps this device's push address for a new one (Chrome, Edge, Firefox and Safari
// all do). Tell the server the new address, or the next notification goes to the old one, the push service
// says "gone", and the device is dropped. That was the "notifications switch themselves off" bug (v0.1.113).
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    const old = event.oldSubscription || null;
    let sub = event.newSubscription || null;
    if (!sub) {
      const key = old && old.options ? old.options.applicationServerKey : null;
      sub = (await self.registration.pushManager.getSubscription()) ||
        (key ? await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }) : null);
    }
    if (!sub) return;
    const j = sub.toJSON();
    await fetch('/api/admin/tasks/push/renew', {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ oldEndpoint: old ? old.endpoint : null, subscription: { endpoint: j.endpoint, keys: j.keys } }),
    });
  })().catch(() => {}));
});

// Tapping a notification opens the page it points to, reusing an open Tally Forms window when there is one.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || '/admin', self.location.origin).href;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin !== self.location.origin) continue;
      try { await w.focus(); return await w.navigate(url); } catch (err) { /* fall through to a new window */ }
    }
    return self.clients.openWindow(url);
  })());
});
`;

const OFFLINE_PAGE = () => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Offline – Tally Smart Portal</title>
<meta name="theme-color" content="#141416">
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#F1F1F3;font:15px/1.5 Inter,Arial,sans-serif;color:#18181B}
.box{background:#fff;border:1px solid #E2E2E6;border-radius:12px;padding:28px 26px;max-width:380px;margin:20px;text-align:center}
h1{font:800 20px Manrope,Arial,sans-serif;margin:12px 0 6px}
p{color:#52525B;margin:0 0 18px}
button{background:#D60000;color:#fff;border:0;border-radius:8px;padding:10px 18px;font:600 14px Inter,Arial,sans-serif;cursor:pointer}
button:hover{background:#B80000}
</style></head><body>
<div class="box">
  ${ICON_SVG}
  <h1>You're offline</h1>
  <p>Tally Smart Portal needs an internet connection. A form you were filling in keeps its saved draft on this device, so you can carry on once you are back online.</p>
  <button type="button" onclick="location.reload()">Try again</button>
</div>
<script>addEventListener('online', () => location.reload());</script>
</body></html>`;

export default async function appInstallRoutes(app: FastifyInstance) {
  app.get('/manifest.webmanifest', async (_req, reply) =>
    reply.type('application/manifest+json; charset=utf-8').header('cache-control', 'no-cache').send(JSON.stringify(MANIFEST)),
  );

  app.get('/sw.js', async (_req, reply) =>
    reply
      .type('text/javascript; charset=utf-8')
      .header('cache-control', 'no-cache')
      .header('service-worker-allowed', '/')
      .send(SERVICE_WORKER),
  );

  app.get('/offline', async (_req, reply) => reply.type('text/html; charset=utf-8').header('cache-control', 'no-cache').send(OFFLINE_PAGE()));
}
