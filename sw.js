// Offline support: the app itself is cached on first load, and map tiles you
// have looked at are kept so the map still draws with no signal.
const VERSION = 'knock-v5';
const APP = [
  './', 'index.html', 'scott.html', 'styles.css', 'manifest.webmanifest',
  'js/main.js', 'js/util.js', 'js/geo.js', 'js/model.js', 'js/store.js', 'js/osm.js', 'js/importer.js',
  'js/analyze.js', 'js/voice.js', 'js/routing.js', 'js/stats.js', 'js/charts.js', 'js/scott.js',
  'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css', 'vendor/shp.min.js',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
  'demo/setup.js', 'demo/demo.js', 'demo/world.js', 'demo/demo.css', // practice mode
];
const TILES = 'knock-tiles';
const MAX_TILES = 4000;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(APP)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION && k !== TILES) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.hostname === 'tile.openstreetmap.org') { e.respondWith(tile(req)); return; }
  if (url.origin === self.location.origin) e.respondWith(app(req, e));
});

// App files: answer from cache at once, refresh the cache in the background.
async function app(req, e) {
  const cache = await caches.open(VERSION);
  const hit = await cache.match(req, { ignoreSearch: true });
  const fresh = fetch(req).then((res) => { if (res.ok) cache.put(req, res.clone()); return res; }).catch(() => null);
  if (hit) { e.waitUntil(fresh); return hit; }
  const res = await fresh;
  if (res) return res;
  if (req.mode === 'navigate') return (await cache.match('index.html')) || Response.error();
  return Response.error();
}

let trimming = false;
async function tile(req) {
  const cache = await caches.open(TILES);
  const hit = await cache.match(req);
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (res.ok) {
      await cache.put(req, res.clone());
      if (!trimming && Math.random() < 0.05) trim(cache);
    }
    return res;
  } catch {
    return Response.error();
  }
}

async function trim(cache) {
  trimming = true;
  try {
    const keys = await cache.keys();
    for (let i = 0; i < keys.length - MAX_TILES; i++) await cache.delete(keys[i]);
  } finally { trimming = false; }
}
