// All data lives on the phone in IndexedDB. Nothing is sent anywhere unless the rep sends it.
import { Grid, inRing } from './geo.js';
import { normalizeHouse } from './model.js';

export const DEFAULT_SETTINGS = {
  repName: '',
  repPhone: '',
  scottName: 'Scott',
  scottEmail: '',
  scottPhone: '',
  directions: false, // (old setting, replaced by mapsOnNext)
  mapsOnNext: 'far', // open Google Maps on Next: 'never' | 'far' (over ¼ mile) | 'always'
  handsFree: false,
  kwNext: 'next door',
  kwNoAnswer: 'no answer',
  kwDrop: 'drop pin',
  kwYes: 'mark yes',
  kwNo: 'mark no',
  yellowDays: 14,
  redDays: 180,
  lastBackup: null,
  anyCity: false, // the rep chose to knock without city limits
  emailHook: '', // the rep's Gmail hookup (a Google Apps Script web app address); '' = not hooked up
  emailKey: '',  // ties that hookup to this phone's Knock
};

export const S = {
  houses: new Map(),
  zones: new Map(),
  settings: { ...DEFAULT_SETTINGS },
  ui: { zoneId: null, filter: 'all', route: null, statsRange: '30' },
  city: null, // the city the rep may knock in: { id, name, county, bbox, polys }, or null for anywhere
  storageOk: true,
};

export const grid = new Grid();

let db = null;
const STORES = ['houses', 'zones', 'meta'];
// Practice mode and the demo keep their pretend data in a separate database, so they can
// never mix with (or wipe) the rep's real doors, even when served from the same address.
const PRETEND = typeof window !== 'undefined' && !!window.__knockDemo;
const DB_NAME = PRETEND ? 'knock-practice' : 'knock';

function req(r) {
  return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
function done(tx) {
  return new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = tx.onabort = () => rej(tx.error); });
}

export async function openDB() {
  if (typeof indexedDB === 'undefined') throw new Error('No storage in this browser');
  // Some browsers never answer when storage is blocked; give up after a few seconds and run without saving.
  const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('Storage did not open')), 4000));
  db = await Promise.race([timeout, new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('houses')) d.createObjectStore('houses', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('zones')) d.createObjectStore('zones', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.onblocked = () => rej(new Error('Storage blocked'));
  })]);
}

export async function loadAll() {
  const [houses, zones, settings, ui, city] = await Promise.all([
    req(db.transaction('houses').objectStore('houses').getAll()),
    req(db.transaction('zones').objectStore('zones').getAll()),
    req(db.transaction('meta').objectStore('meta').get('settings')),
    req(db.transaction('meta').objectStore('meta').get('ui')),
    req(db.transaction('meta').objectStore('meta').get('city')),
  ]);
  S.city = city || null;
  S.houses.clear(); grid.clear(); S.zones.clear();
  const upgraded = [];
  for (const h of houses) { if (normalizeHouse(h)) upgraded.push(h); S.houses.set(h.id, h); grid.add(h); }
  for (const z of zones) S.zones.set(z.id, z);
  if (upgraded.length) await putHouses(upgraded);
  S.settings = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  S.ui = { ...S.ui, ...(ui || {}), ...readUiMirror() };
}

// Screen state (filter, zone, route) is also kept in localStorage, which saves instantly,
// so closing the app a split second after a tap never brings back the old filter.
const UI_KEY = PRETEND ? 'knock-practice-ui' : 'knock-ui';
function readUiMirror() {
  try { return JSON.parse(localStorage.getItem(UI_KEY) || '{}') || {}; } catch { return {}; }
}
function writeUiMirror() {
  try { localStorage.setItem(UI_KEY, JSON.stringify(S.ui)); } catch { /* storage blocked */ }
}

async function write(store, fn) {
  if (!db || !S.storageOk) return;
  try {
    const tx = db.transaction(store, 'readwrite');
    fn(tx.objectStore(store));
    await done(tx);
  } catch (e) {
    console.error('Save failed', e);
    throw e;
  }
}

const plain = (o) => JSON.parse(JSON.stringify(o));

export function putHouse(h) {
  S.houses.set(h.id, h); grid.add(h);
  return write('houses', (os) => os.put(plain(h)));
}

export function putHouses(list) {
  for (const h of list) { S.houses.set(h.id, h); grid.add(h); }
  return write('houses', (os) => { for (const h of list) os.put(plain(h)); });
}

export function removeHouse(id) {
  S.houses.delete(id); grid.remove(id);
  return write('houses', (os) => os.delete(id));
}

export function putZone(z) {
  S.zones.set(z.id, z);
  return write('zones', (os) => os.put(plain(z)));
}

export function removeZone(id) {
  S.zones.delete(id);
  return write('zones', (os) => os.delete(id));
}

export function saveSettings() { return write('meta', (os) => os.put(plain(S.settings), 'settings')); }
export function saveCity() { return write('meta', (os) => (S.city ? os.put(plain(S.city), 'city') : os.delete('city'))); }
export function saveUi() { writeUiMirror(); return write('meta', (os) => os.put(plain(S.ui), 'ui')); }

/** The zone a point falls in (oldest zone wins where zones overlap). */
export function zoneAt(lat, lng) {
  let best = null;
  for (const z of S.zones.values()) {
    const b = z.bbox;
    if (lat < b.s || lat > b.n || lng < b.w || lng > b.e) continue;
    if (inRing(lat, lng, z.ring) && (!best || z.created < best.created)) best = z;
  }
  return best;
}

/** Re-check which zone each house is in; returns the houses whose zone changed. */
export function assignZones(houses = S.houses.values()) {
  const changed = [];
  for (const h of houses) {
    const z = zoneAt(h.lat, h.lng);
    const id = z ? z.id : null;
    if ((h.zoneId || null) !== id) { h.zoneId = id; changed.push(h); }
  }
  return changed;
}

export async function wipeAll() {
  S.houses.clear(); S.zones.clear(); grid.clear();
  S.settings = { ...DEFAULT_SETTINGS };
  S.city = null;
  S.ui = { zoneId: null, filter: 'all', route: null, statsRange: '30' };
  try { localStorage.removeItem(UI_KEY); } catch { /* storage blocked */ }
  if (!db) return;
  const tx = db.transaction(STORES, 'readwrite');
  for (const s of STORES) tx.objectStore(s).clear();
  await done(tx);
}

export function exportData() {
  return {
    app: 'knock',
    version: 1,
    exportedAt: new Date().toISOString(),
    settings: S.settings,
    ui: S.ui,
    city: S.city,
    zones: [...S.zones.values()],
    houses: [...S.houses.values()],
  };
}

export async function importData(data) {
  if (!data || data.app !== 'knock' || !Array.isArray(data.houses) || !Array.isArray(data.zones)) throw new Error('This is not a Knock backup file.');
  await wipeAll();
  for (const h of data.houses) normalizeHouse(h);
  S.settings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
  S.ui = { ...S.ui, ...(data.ui || {}) };
  S.city = data.city || null;
  for (const z of data.zones) S.zones.set(z.id, z);
  await write('zones', (os) => { for (const z of data.zones) os.put(z); });
  await putHouses(data.houses);
  await saveSettings();
  await saveUi();
  await saveCity();
}

export async function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch { /* not supported */ }
}
