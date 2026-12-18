'use strict';
// Runs in the browser, not on the server: server.js serves this file at
// /sw.js with VERSION and FILES filled in.
//
// It's what lets phones install the site as an app. It keeps only the
// look of the site (styles, scripts, fonts, icons) and a "no connection"
// page. Pages, posts, chats and pictures always come fresh from the server
// and are never saved on the phone by this worker.

const VERSION = '__VERSION__';
const FILES = __FILES__;
const OFFLINE_PAGE = '/offline';
const CACHE = 'xcution-' + VERSION;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll([OFFLINE_PAGE, ...FILES]))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name.startsWith('xcution-') && name !== CACHE).map((name) => caches.delete(name)));
    if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Pages: always from the server. Only when the phone is offline do we
  // show the saved "no connection" page instead of the browser's error.
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const preloaded = await event.preloadResponse;
        return preloaded || await fetch(request);
      } catch {
        return (await caches.match(OFFLINE_PAGE)) || Response.error();
      }
    })());
    return;
  }

  // The site's own files: these URLs change with every update, so a saved
  // copy is always the right one.
  if (FILES.includes(url.pathname + url.search)) {
    event.respondWith(caches.match(request).then((saved) => saved || fetch(request)));
  }
});
