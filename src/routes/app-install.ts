import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';

// Lets Chrome and Edge install Tally Forms as a desktop app (and phones add it to the home screen).
// Two apps, so each opens where its people work:
//   "Tally Forms"        backend for project managers, opens /admin
//   "Tally Field Forms"  the public forms for technicians, opens the form list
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

export const MANIFESTS = {
  admin: {
    ...COMMON,
    id: '/admin',
    name: 'Tally Forms',
    short_name: 'Tally Forms',
    description: 'Tally Forms backend: submissions, form links, users and settings.',
    start_url: '/admin',
    scope: '/admin',
    shortcuts: [
      { name: 'Submissions', url: '/admin/submissions', icons: [{ src: '/assets/app/icon-192.png', sizes: '192x192' }] },
      { name: 'Forms & links', url: '/admin/forms', icons: [{ src: '/assets/app/icon-192.png', sizes: '192x192' }] },
    ],
  },
  forms: {
    ...COMMON,
    id: '/',
    name: 'Tally Field Forms',
    short_name: 'Field Forms',
    description: 'Tally Solutions field forms: Sign-off & Handover and Training Register.',
    start_url: '/',
    scope: '/',
  },
};

// Bump when sw.js or the offline page changes, so browsers swap the old cache out.
const CACHE = 'tally-offline-v1';

// Drawn inline: the offline page cannot fetch anything else from the server.
const ICON_SVG = fs.readFileSync(path.join(config.publicDir, 'assets', 'app', 'icon.svg'), 'utf8').replace('<svg ', '<svg width="64" height="64" aria-hidden="true" ');

const SERVICE_WORKER = `// Tally Forms service worker. Pages, API calls and form data are never stored here:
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
`;

const OFFLINE_PAGE = () => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Offline – Tally Forms</title>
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
  <p>Tally Forms needs an internet connection. A form you were filling in keeps its saved draft on this device, so you can carry on once you are back online.</p>
  <button type="button" onclick="location.reload()">Try again</button>
</div>
<script>addEventListener('online', () => location.reload());</script>
</body></html>`;

export default async function appInstallRoutes(app: FastifyInstance) {
  for (const [name, manifest] of Object.entries(MANIFESTS)) {
    app.get(`/${name}.webmanifest`, async (_req, reply) =>
      reply.type('application/manifest+json; charset=utf-8').header('cache-control', 'no-cache').send(JSON.stringify(manifest)),
    );
  }

  app.get('/sw.js', async (_req, reply) =>
    reply
      .type('text/javascript; charset=utf-8')
      .header('cache-control', 'no-cache')
      .header('service-worker-allowed', '/')
      .send(SERVICE_WORKER),
  );

  app.get('/offline', async (_req, reply) => reply.type('text/html; charset=utf-8').header('cache-control', 'no-cache').send(OFFLINE_PAGE()));
}
