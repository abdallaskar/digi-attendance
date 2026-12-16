/**
 * sw.js — Digi Attendance PWA Service Worker
 * Pre-caches static app shell for fast offline loading while letting Firebase Auth
 * & Cloud Firestore (which uses persistentLocalCache) bypass the service worker directly.
 */

const CACHE_NAME = 'digi-attendance-shell-v11';

const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './HTML/dashboard.html',
  './HTML/manager.html',
  './CSS/theme.css',
  './CSS/main.css',
  './JAVASCRIPT/firebase-config.js',
  './JAVASCRIPT/time-utils.js',
  './JAVASCRIPT/reporting-utils.js',
  './JAVASCRIPT/auth.js',
  './JAVASCRIPT/app.js',
  './JAVASCRIPT/pwa.js',
  './manifest.webmanifest',
  './icons/android/launchericon-192x192.png',
  './icons/android/launchericon-512x512.png',
  './icons/ios/32.png',
  './icons/ios/180.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // Never intercept non-GET requests (e.g. Firebase POST/PUT/DELETE)
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never intercept cross-origin requests (Firebase Auth, Firestore, Google Fonts, gstatic CDN)
  if (url.origin !== self.location.origin) return;

  // Cache-first for app icons
  if (url.pathname.includes('/icons/')) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request).then((response) => {
            if (response && response.ok) {
              const copy = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
            }
            return response;
          })
      )
    );
    return;
  }

  // Network-first (revalidating HTTP cache) with offline cache fallback for HTML, CSS, JS & manifest
  // Prevents stale JS module mismatches (e.g. missing named exports after updates)
  event.respondWith(
    fetch(new Request(request, { cache: 'no-cache' }))
      .then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request).then((cached) => cached || caches.match('./index.html')))
  );
});
