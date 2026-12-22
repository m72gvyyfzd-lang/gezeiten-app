// Cached nur die App selbst (HTML/CSS/JS/Icons/Gezeitentafeln), damit die App
// auch offline sofort öffnet. Die BSH-Live-Daten laufen bewusst NICHT über den
// Cache, damit immer die aktuelle Vorhersage geladen wird, sobald Internet da ist.
//
// Strategie:
// - App-Shell (HTML/CSS/JS/...): NETZ ZUERST, Cache nur als Offline-Fallback —
//   so kommen neue Versionen sofort an, ohne dass die Cache-Version erhöht
//   werden muss.
// - tides/ (astronomische Gezeitentafeln): CACHE ZUERST — die Daten sind fix;
//   nach einem Lauf von scripts/aktualisiere-gezeitentafeln.py die
//   CACHE_NAME-Version erhöhen, damit sie neu geladen werden.
// - stroemung/ (BSH-Strömungsvorhersage, Tab „Strömung“): eigener Cache.
//   index.json NETZ ZUERST (zeigt, welcher Stand aktuell ist), die Datenblöcke
//   CACHE ZUERST (ihr Dateiname enthält die Zeit). Blöcke, die im neuen
//   index.json nicht mehr vorkommen, räumt stroemung.js weg.
// - Kartenkacheln (OpenStreetMap): CACHE ZUERST, begrenzte Anzahl, damit die
//   zuletzt angesehene Gegend auch ohne Netz erscheint.
const CACHE_NAME = 'gezeiten-app-v7';
const STROEMUNG_CACHE = 'gezeiten-stroemung-v1';
const KACHEL_CACHE = 'gezeiten-kacheln-v1';
const KACHEL_HOST = 'tile.openstreetmap.org';
const SEEKARTE_HOST = 'gdi.bsh.de'; // BSH-Seekarte (Kartendienst), nur der Pfad /mapservice_gs/
const MAX_KACHELN = 600;
const APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './stroemung.js',
  './vendor/leaflet/leaflet.js',
  './vendor/leaflet/leaflet.css',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
  './icon-512-maskable.png',
  './apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => ![CACHE_NAME, STROEMUNG_CACHE, KACHEL_CACHE].includes(key))
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

function fetchUndCache(request, cacheName = CACHE_NAME) {
  return fetch(request).then((response) => {
    if (response.ok) {
      const clone = response.clone();
      caches.open(cacheName).then((cache) => cache.put(request, clone));
    }
    return response;
  });
}

function cacheZuerst(request, cacheName) {
  return caches.open(cacheName).then((cache) =>
    cache.match(request).then((cached) => cached || fetchUndCache(request, cacheName)),
  );
}

// Älteste Kacheln entfernen, wenn es zu viele werden (Reihenfolge = Reihenfolge des Speicherns).
function begrenzeKacheln() {
  return caches.open(KACHEL_CACHE).then((cache) =>
    cache.keys().then((keys) => Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_KACHELN)).map((k) => cache.delete(k)))),
  );
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;

  if (url.hostname === KACHEL_HOST || (url.hostname === SEEKARTE_HOST && url.pathname.startsWith('/mapservice_gs/'))) {
    event.respondWith(cacheZuerst(event.request, KACHEL_CACHE));
    event.waitUntil(begrenzeKacheln());
    return;
  }
  if (url.origin !== self.location.origin) return;

  if (url.pathname.includes('/stroemung/')) {
    if (url.pathname.endsWith('/index.json')) {
      // Übersicht: Netz zuerst, offline der zuletzt gespeicherte Stand
      event.respondWith(
        fetchUndCache(event.request, STROEMUNG_CACHE).catch(() =>
          caches.open(STROEMUNG_CACHE).then((cache) => cache.match(event.request, { ignoreVary: true })),
        ),
      );
    } else {
      event.respondWith(cacheZuerst(event.request, STROEMUNG_CACHE));
    }
  } else if (url.pathname.includes('/tides/')) {
    // Gezeitentafeln: Cache zuerst (statische Daten)
    event.respondWith(caches.match(event.request).then((cached) => cached || fetchUndCache(event.request)));
  } else {
    // App-Shell: Netz zuerst, Cache nur offline
    event.respondWith(fetchUndCache(event.request).catch(() => caches.match(event.request)));
  }
});
