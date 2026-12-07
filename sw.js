// Offline support: the app itself is cached on first load, and map tiles you
// have looked at are kept so the map still draws with no signal.
const VERSION = 'knock-v15'; // keep in step with APP_VERSION in js/main.js
const APP = [
  './', 'index.html', 'scott.html', 'styles.css', 'manifest.webmanifest',
  'js/main.js', 'js/areas.js', 'js/addresses.js', 'js/email.js', 'js/util.js', 'js/geo.js', 'js/model.js', 'js/store.js', 'js/osm.js', 'js/importer.js',
  'js/analyze.js', 'js/voice.js', 'js/routing.js', 'js/stats.js', 'js/charts.js', 'js/scott.js',
  'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css', 'vendor/shp.min.js',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
  'demo/setup.js', 'demo/demo.js', 'demo/world.js', 'demo/demo.css', // practice mode
  'data/cities/index.json', // the city picker (the chosen city's limits are saved on the phone)
];
const TILES = 'knock-tiles';
const MAX_TILES = 4000;

self.addEventListener('install', (e) => {
  // cache: 'reload' skips the browser's own copy of each file (GitHub Pages lets it keep one
  // for 10 minutes), so a new version never stores the old version's files.
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(APP.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const old = (await caches.keys()).filter((k) => k !== VERSION && k !== TILES);
    for (const k of old) await caches.delete(k);
    await self.clients.claim();
    // An update: reload the open app so the new version shows at once, not on the next
    // open. Scott's page is left alone (he may be typing an amount).
    if (old.length) {
      for (const c of await self.clients.matchAll({ type: 'window' })) {
        if (!new URL(c.url).pathname.endsWith('scott.html') && c.navigate) c.navigate(c.url).catch(() => {});
      }
    }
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
  const fresh = fetch(new Request(req.url, { cache: 'no-cache' })).then((res) => { if (res.ok) cache.put(req, res.clone()); return res; }).catch(() => null);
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
