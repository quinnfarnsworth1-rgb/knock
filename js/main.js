// Knock: one-tap (or zero-tap) door logging for one rep. Phases 1-5.
import { $, el, uid, fmtAgo, fmtMoney, fmtPct, fmtDist, plural, b64urlEncode, b64urlDecode, csvCell, smsLink, mailLink } from './util.js';
import { dist, inRing, bboxOf, areaM2, round6, lotCells, areaShape, Grid } from './geo.js';
import { OUTCOMES, REASONS, FILTERS, isKnocked, isDoor, lastKnock, isNewOwner, houseLabel, passesFilter, applyKnock, knockMode, fixKnock, clearKnock, restore, statusLine, leadStage } from './model.js';
import { S, grid, openDB, loadAll, putHouse, putHouses, removeHouse, putZone, removeZone, saveSettings, saveUi, saveCity, zoneAt, assignZones, wipeAll, exportData, importData, requestPersistence } from './store.js';
import { overpassQuery, fetchOverpass, housesFromOverpass, otherBuildingsFromOverpass, mergeFresh } from './osm.js';
import { fetchAddressPoints, combineWithAddresses, addressKey } from './addresses.js';
import { GMAIL_SCRIPT, cleanHookUrl, newKey, postEmail, OfflineError } from './email.js';
import { guessMapping, sampleValues, collectKeys, toFeatures, featuresToHouses, mergeImported } from './importer.js';
import { analyzeTranscript, isCommand, learnPitch } from './analyze.js';
import { VoiceEngine } from './voice.js';
import { computeStats, RANGES, rangeStart } from './stats.js';
import { barList, donut, ring, hourBars } from './charts.js';
import { estimateMinPerDoor } from './routing.js';
import { loadBox, boxRing, covered, buildAreas } from './areas.js';

// Shown in Settings. Keep in step with VERSION in sw.js ('knock-v' + this number).
const APP_VERSION = 15;

const NAMPA = { lat: 43.5407, lng: -116.5635 };
const NEAR_M = 35;          // a house this close counts as "the house I'm at"
const LOCK_RELEASE_M = 70;  // a picked house stays picked until you walk this far away
const AT_DOOR_M = 50;       // closer than this, a new dot on a later day counts as knocking again
const SEG_KEEP_M = 30;      // a conversation stays with its house within this distance
const DOT_ZOOM = 16;        // result dots show from this zoom in (zoomed out you see the red/green land)
const HOUSE_DOT_ZOOM = 17;  // white dots for houses not knocked yet show from this zoom in
const MAX_DRAWN = 4000;

// Runtime state (not saved).
const R = {
  map: null, renderer: null, layers: {}, pinMarker: null, pinFor: null,
  pos: null, follow: true, followOffAt: 0, firstFix: true, gpsError: null,
  current: null, lock: null, drawing: null,
  voice: null, voiceState: 'off', seg: null, segDoneFor: null, pitch: null,
  tab: 'knock', leadTab: null, toastTimer: null, lastTap: 0, geocoding: false, lastGeocode: 0,
  lastExternal: null, onSheetClose: null,
};

const currentHouse = () => (R.current ? S.houses.get(R.current) || null : null);
const buzz = (p = 18) => { try { navigator.vibrate && navigator.vibrate(p); } catch { /* no vibration */ } };

// ====================================================================
// Start-up
// ====================================================================
async function init() {
  document.body.dataset.tab = 'knock';
  if (window.__knockPractice) { document.body.classList.add('practice'); $('#practice-bar').classList.remove('hidden'); }
  initMap();
  bindUI();
  try {
    await openDB();
    await loadAll();
  } catch (e) {
    S.storageOk = false;
    console.error(e);
    if (!window.__knockDemo) toast('Knock can\'t save on this browser, so knocks are lost when you close it. On iPhone, open it in Safari, not a private tab.', { ms: 10000 });
  }
  // Areas loaded before the city/county address lists were added load once more, to pick up
  // the houses the map was missing. Knocks are kept (houses merge by id and by address).
  if ((S.ui.housesVer || 1) < 2) { S.ui.loaded = []; S.ui.housesVer = 2; saveUi(); }
  migrateSettings();
  if (!window.__knockNoTiles && S.ui.basemap === 'satellite') setBasemap('satellite', false);
  checkRun();
  setInterval(checkRun, 10000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { checkRun(); flushOutbox(); } });
  // Emails to Scott that waited for signal go out as soon as there is some.
  window.addEventListener('online', () => flushOutbox());
  setInterval(() => { if ((S.ui.outbox || []).length && navigator.onLine !== false) flushOutbox(); }, 60000);
  setTimeout(() => flushOutbox(), 1500);
  refreshPitch();
  renderCity();
  renderAll();
  fitInitial();
  startGPS();
  setupVoice();
  handleHash();
  window.addEventListener('hashchange', handleHash);
  registerSW();
}

function registerSW() {
  if (window.__knockDemo && !window.__knockPractice) return; // the stand-alone demo never installs the real app's offline cache
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('Offline mode unavailable', e));
    // A new version has taken over (sw.js reloads open pages itself). If this browser
    // can't do that, reload here so the new version shows straight away.
    let had = !!navigator.serviceWorker.controller, leaving = false;
    window.addEventListener('pagehide', () => { leaving = true; });
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!had) { had = true; return; } // first install: this page is already the newest
      setTimeout(() => { if (!leaving) location.reload(); }, 1500);
    });
  }
}

function fitInitial() {
  const z = S.ui.zoneId && S.zones.get(S.ui.zoneId);
  // No animation: a zoom animation still running when the first GPS fix arrives would undo it.
  if (z) { R.map.fitBounds([[z.bbox.s, z.bbox.w], [z.bbox.n, z.bbox.e]], { padding: [20, 20], animate: false }); return; }
  if (S.houses.size) {
    const ring = [...S.houses.values()].slice(0, 5000).map((h) => [h.lat, h.lng]);
    const b = bboxOf(ring);
    R.map.fitBounds([[b.s, b.w], [b.n, b.e]], { padding: [20, 20], maxZoom: 17, animate: false });
    return;
  }
  if (S.city) R.map.fitBounds([[S.city.bbox.s, S.city.bbox.w], [S.city.bbox.n, S.city.bbox.e]], { padding: [10, 10], animate: false });
}

// ====================================================================
// Map
// ====================================================================
const PIN_ICON = L.divIcon({ className: '', html: '<div class="pin"></div>', iconSize: [34, 46], iconAnchor: [17, 44] });

// Map background: the OpenStreetMap street map, or free US government aerial photos
// (public domain: no key, no account, fine for business use). Zoomed out, the USGS
// National Map's cached photos load fast; from zoom 16 in, the sharper NAIP Plus photos
// (about 1 ft detail) are drawn tile by tile from the USGS image server.
const NaipLayer = L.TileLayer.extend({
  getTileUrl(c) {
    const size = (2 * Math.PI * 6378137) / 2 ** c.z, o = Math.PI * 6378137;
    const minx = -o + c.x * size, maxy = o - c.y * size;
    const px = (window.devicePixelRatio || 1) >= 2 && c.z <= 18 ? 512 : 256; // crisper on phone screens
    return 'https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer/exportImage'
      + `?bbox=${minx},${maxy - size},${minx + size},${maxy}&bboxSR=3857&imageSR=3857&size=${px},${px}`
      + '&interpolation=RSP_BilinearInterpolation&format=jpg&f=image';
  },
});
const SAT_CREDIT = 'Aerial photos: <a href="https://www.usgs.gov/programs/national-geospatial-program/national-map">USGS</a> / USDA NAIP';
const BASEMAPS = {
  street: () => L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 20, maxNativeZoom: 19, crossOrigin: 'anonymous',
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }),
  satellite: () => L.layerGroup([
    L.tileLayer('https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}', { maxZoom: 15, attribution: SAT_CREDIT }),
    // Past zoom 18 the photos have no more detail: enlarge zoom-18 tiles smoothly instead of blocky ones.
    new NaipLayer('', { minZoom: 16, maxZoom: 20, maxNativeZoom: 18, attribution: SAT_CREDIT }),
  ]),
};

function setBasemap(kind, save = true) {
  if (R.base) R.map.removeLayer(R.base);
  R.base = BASEMAPS[kind]().addTo(R.map);
  if (R.base.bringToBack) R.base.bringToBack(); else R.base.eachLayer((l) => l.bringToBack());
  const sat = kind === 'satellite';
  const btn = $('#basemap');
  if (save) { S.ui.basemap = kind; saveUi(); }
  if (!btn) return;
  btn.classList.toggle('active', sat);
  btn.setAttribute('aria-pressed', String(sat));
  btn.setAttribute('aria-label', sat ? 'Show the street map' : 'Show satellite photos');
}

function initMap() {
  const map = L.map('map', { zoomControl: false, center: [NAMPA.lat, NAMPA.lng], zoom: 13, maxZoom: 20 });
  map.attributionControl.setPrefix(false);
  R.map = map;
  if (!window.__knockNoTiles) setBasemap('street', false); // the saved choice is applied once data has loaded
  else if ($('#basemap')) $('#basemap').classList.add('hidden'); // the demo and practice draw their own streets
  for (const [name, z] of [['zones', 390], ['city', 395], ['route', 405], ['houses', 410], ['badges', 615], ['me', 620]]) map.createPane(name).style.zIndex = z;
  for (const p of ['city', 'zones', 'route', 'badges', 'me']) map.getPane(p).style.pointerEvents = 'none';
  R.renderer = L.canvas({ pane: 'houses', tolerance: 12, padding: 0.4 });
  R.lotRenderer = L.canvas({ pane: 'zones', padding: 0.4 });
  R.cityRenderer = L.canvas({ pane: 'city', padding: 0.4 });
  for (const k of ['city', 'zones', 'route', 'houses', 'badges', 'current', 'me', 'draw']) R.layers[k] = L.layerGroup().addTo(map);
  map.on('moveend', scheduleHouses);
  map.on('dragstart', stopFollow);
  map.on('click', onMapClick);
  new ResizeObserver(() => map.invalidateSize()).observe($('#map'));
}

let housesQueued = false;
function scheduleHouses() {
  if (housesQueued) return;
  housesQueued = true;
  requestAnimationFrame(() => { housesQueued = false; renderHouses(); });
}

function zoneCounts() {
  const m = new Map();
  for (const h of S.houses.values()) {
    if (!h.zoneId) continue;
    const c = m.get(h.zoneId) || { total: 0, knocked: 0 };
    c.total++; if (isKnocked(h)) c.knocked++;
    m.set(h.zoneId, c);
  }
  return m;
}

// Each house owns a patch of land. Untouched land is green; it turns red house by house as you knock.
const lotCache = new Map();
function zoneLots(z) {
  const items = [];
  let sig = 0;
  for (const h of S.houses.values()) if (h.zoneId === z.id) { items.push(h); sig += h.lat * 1000 + h.lng; }
  const key = `${items.length}:${sig.toFixed(6)}:${z.ring.length}`;
  const hit = lotCache.get(z.id);
  if (hit && hit.key === key) return hit.cells;
  const cells = lotCells(items, z.ring);
  lotCache.set(z.id, { key, cells });
  return cells;
}

function renderZones() {
  const lay = R.layers.zones;
  lay.clearLayers();
  for (const z of S.zones.values()) {
    for (const [id, lot] of zoneLots(z)) {
      const h = S.houses.get(id);
      if (!h) continue;
      const worked = isKnocked(h);
      L.polygon(lot, {
        renderer: R.lotRenderer, interactive: false, color: '#ffffff', weight: 1, opacity: 0.85,
        fillColor: worked ? OUTCOMES.no.color : OUTCOMES.yes.color, fillOpacity: worked ? 0.32 : 0.18,
      }).addTo(lay);
    }
    if (!z.auto || z.id === S.ui.zoneId) L.polygon(z.ring, { renderer: R.lotRenderer, interactive: false, fill: false, color: '#14213d', weight: z.id === S.ui.zoneId ? 2 : 1.2, opacity: 0.5 }).addTo(lay);
  }
}

// ---- City limits. The rep may only knock inside one city: outside it the map is shaded,
// houses don't load, and Next never goes there.
let cityMemo = { city: undefined, shape: null, at: new Map() };
function cityShape() {
  if (cityMemo.city !== S.city) cityMemo = { city: S.city, shape: S.city ? areaShape(S.city.polys) : null, at: new Map() };
  return cityMemo.shape;
}
/** Inside the chosen city's limits? Always true when no city is set. */
function inCity(p) {
  const shape = cityShape();
  if (!shape || !p) return true;
  if (!p.id) return shape.contains(p.lat, p.lng);
  const m = cityMemo.at.get(p.id);
  if (m && m[0] === p.lat && m[1] === p.lng) return m[2];
  const v = shape.contains(p.lat, p.lng);
  cityMemo.at.set(p.id, [p.lat, p.lng, v]);
  return v;
}
const needCity = () => !S.city && !S.settings.anyCity && !window.__knockDemo;

function renderCity() {
  const lay = R.layers.city;
  lay.clearLayers();
  const c = S.city;
  if (!c) return;
  const b = c.bbox, pad = 0.6;
  const frame = [[b.s - pad, b.w - pad], [b.s - pad, b.e + pad], [b.n + pad, b.e + pad], [b.n + pad, b.w - pad]];
  // One shape filled even-odd: everything around the city, plus the county pockets inside it.
  L.polygon([frame, ...c.polys.flat()], { renderer: R.cityRenderer, interactive: false, stroke: false, fillColor: '#111827', fillOpacity: 0.3, fillRule: 'evenodd' }).addTo(lay);
  for (const poly of c.polys) L.polygon(poly, { renderer: R.cityRenderer, interactive: false, fill: false, color: '#6741d9', weight: 3, opacity: 0.9, dashArray: '9 6' }).addTo(lay);
}

function renderCityWarn() {
  const w = $('#city-warn');
  const h = currentHouse();
  const out = !!S.city && !R.drawing && (h ? !inCity(h) : !!R.pos && !inCity(R.pos));
  w.classList.toggle('hidden', !out);
  if (out) w.textContent = `Outside ${S.city.name} city limits`;
}

async function openCityPicker() {
  let list;
  try {
    const res = await fetch('data/cities/index.json');
    if (!res.ok) throw new Error('City list ' + res.status);
    list = await res.json();
  } catch (e) {
    console.warn(e);
    toast('Couldn\'t load the list of cities. Try again with signal.');
    return;
  }
  const row = (c) => el('button', {
    class: 'option', type: 'button', role: 'menuitemradio', 'aria-checked': String(!!S.city && S.city.id === c.id), onclick: () => pickCity(c),
  }, el('span', { class: 'grow' }, c.name, el('small', { text: `${c.county} County` })));
  const when = list[0] && list[0].updated ? new Date(list[0].updated + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) : '';
  openSheet('Pick your city', 'You\'ll see its city limits on the map. Only houses inside them load, and Next never takes you outside them.',
    el('div', { class: 'option-list', role: 'menu' }, list.map(row)),
    el('div', { class: 'actions' }, el('button', { class: 'btn ghost', type: 'button', text: 'Knock anywhere (no city limits)', onclick: () => setCity(null) })),
    el('p', { class: 'note', text: `City limits from the Idaho Transportation Department${when ? ', ' + when : ''}. A street annexed since then may be missing, so check with the city if a house is right on the line.` }));
}

async function pickCity(c) {
  try {
    const res = await fetch(`data/cities/${c.id}.json`);
    if (!res.ok) throw new Error('City ' + res.status);
    await setCity(await res.json());
  } catch (e) {
    console.warn(e);
    toast('Couldn\'t load that city. Try again with signal.');
  }
}

async function setCity(city) {
  closeSheet();
  S.city = city;
  S.settings.anyCity = !city;
  await Promise.all([saveCity(), saveSettings()]);
  renderCity();
  renderAll();
  if (!city) { toast('No city limits. Next can go anywhere.'); return; }
  if (!S.zones.size) { stopFollow(); R.map.fitBounds([[city.bbox.s, city.bbox.w], [city.bbox.n, city.bbox.e]], { padding: [10, 10] }); }
  let outside = 0;
  for (const h of S.houses.values()) if (!isKnocked(h) && !inCity(h)) outside++;
  const skip = outside ? ` ${plural(outside, 'house', 'houses')} already on the map outside them ${outside === 1 ? 'is' : 'are'} skipped.` : '';
  toast(`${city.name} city limits are on (the dashed line). Next stays inside them.${skip}`, { ms: 7000 });
}

/** The city row in the Zones sheet and Settings. */
function cityRow() {
  return el('div', { class: 'zone-row city-row' },
    el('button', { class: 'zname', type: 'button', onclick: openCityPicker },
      el('strong', { text: S.city ? S.city.name : 'Anywhere' }),
      el('span', { text: S.city ? 'Only houses inside the city limits' : 'No city limits set' })),
    el('button', { class: 'btn ghost small', type: 'button', text: 'Change', onclick: openCityPicker }));
}

function renderHouses() {
  const map = R.map, lay = R.layers.houses, badges = R.layers.badges;
  lay.clearLayers(); badges.clearLayers();
  const z = map.getZoom();
  $('#zoom-hint').classList.toggle('hidden', !(z < 14 && S.houses.size > 0 && !R.drawing));
  if (z < DOT_ZOOM) return;
  const b = map.getBounds().pad(0.15);
  const now = Date.now();
  let list = grid.inBox(b.getSouth(), b.getWest(), b.getNorth(), b.getEast()).filter((h) => passesFilter(h, S.ui.filter, S.settings, now));
  if (list.length > MAX_DRAWN) list = list.sort((a, b2) => Number(isKnocked(b2)) - Number(isKnocked(a))).slice(0, MAX_DRAWN);
  const big = z >= 18 ? 8 : z >= 17 ? 7 : 5;
  for (const h of list) {
    const tap = () => onHouseTap(h);
    if (h.outcome) {
      L.circleMarker([h.lat, h.lng], { renderer: R.renderer, radius: big, color: '#ffffff', weight: 2, fillColor: OUTCOMES[h.outcome].color, fillOpacity: 1 }).on('click', tap).addTo(lay);
    } else if ((z >= HOUSE_DOT_ZOOM && inCity(h)) || R.current === h.id) {
      // A house not knocked yet: a small white dot, only when zoomed in close (and none outside the city).
      L.circleMarker([h.lat, h.lng], { renderer: R.renderer, radius: Math.max(3, big - 3), color: '#374151', opacity: 0.6, weight: 1.5, fillColor: '#ffffff', fillOpacity: 1 }).on('click', tap).addTo(lay);
    }
    if (z >= 16 && isNewOwner(h, now) && !isKnocked(h)) {
      L.marker([h.lat, h.lng], { pane: 'badges', interactive: false, keyboard: false, icon: L.divIcon({ className: '', iconSize: [16, 16], iconAnchor: [-4, 18], html: '<span class="badge-icon">★</span>' }) }).addTo(badges);
    }
  }
}

function renderCurrentPin() {
  const h = currentHouse();
  if (!h || R.drawing) {
    if (R.pinMarker) { R.layers.current.removeLayer(R.pinMarker); R.pinMarker = null; R.pinFor = null; }
    return;
  }
  if (R.pinMarker && R.pinFor === h.id) {
    if (!R.pinMarker._dragging) R.pinMarker.setLatLng([h.lat, h.lng]);
    return;
  }
  if (R.pinMarker) R.layers.current.removeLayer(R.pinMarker);
  const m = L.marker([h.lat, h.lng], { icon: PIN_ICON, draggable: true, autoPan: true, zIndexOffset: 1000, keyboard: false, title: 'Drag to move this house' });
  m.on('dragstart', () => { m._dragging = true; stopFollow(); });
  m.on('dragend', () => { m._dragging = false; const ll = m.getLatLng(); moveHouse(h.id, ll.lat, ll.lng); });
  m.addTo(R.layers.current);
  R.pinMarker = m; R.pinFor = h.id;
}

function renderMe() {
  const lay = R.layers.me;
  lay.clearLayers();
  if (!R.pos) return;
  const ll = [R.pos.lat, R.pos.lng];
  L.circle(ll, { pane: 'me', radius: Math.min(R.pos.acc || 0, 100), stroke: false, fillColor: '#1971c2', fillOpacity: 0.12, interactive: false }).addTo(lay);
  L.circleMarker(ll, { pane: 'me', radius: 7, color: '#ffffff', weight: 3, fillColor: '#1971c2', fillOpacity: 1, interactive: false }).addTo(lay);
}

function renderLocate() { $('#locate').classList.toggle('on', R.follow); }

/** Stop the map following GPS (the rep is looking around). It resumes by itself after a minute. */
function stopFollow() {
  R.follow = false;
  R.followOffAt = Date.now();
  renderLocate();
}

function renderAll() {
  renderRunPill();
  renderZones();
  renderHouses();
  renderCurrentPin();
  renderZoneChip();
  renderFilterChip();
  renderBar();
  renderMic();
  renderLeadsBadge();
  if (R.tab === 'leads') renderLeads();
  if (R.tab === 'stats') renderStats();
}

/** After any change to a house: redraw what shows it. */
function refreshHouseViews() {
  scheduleHouses();
  renderRunPill();
  renderZones();
  renderCurrentPin();
  renderZoneChip();
  renderBar();
  renderLeadsBadge();
  if (R.tab === 'leads') renderLeads();
  if (R.tab === 'stats') renderStats();
}

// ====================================================================
// GPS and "which house am I at?"
// ====================================================================
function startGPS() {
  if (!('geolocation' in navigator)) { R.gpsError = 'This browser has no location access.'; renderBar(); return; }
  navigator.geolocation.watchPosition(
    (p) => setPos(p.coords.latitude, p.coords.longitude, p.coords.accuracy),
    (e) => { if (e.code === 1) { R.gpsError = 'Location is off for Knock. Tap houses on the map, or allow location in your browser settings.'; renderBar(); } },
    { enableHighAccuracy: true, maximumAge: 2000, timeout: 30000 },
  );
}

function setPos(lat, lng, acc = 10) {
  R.pos = { lat, lng, acc, t: Date.now() };
  recordTrail(lat, lng, acc);
  R.gpsError = null;
  if (R.firstFix) {
    R.firstFix = false;
    if (!R.drawing) R.map.setView([lat, lng], Math.max(R.map.getZoom(), 18), { animate: false });
  } else if (!R.drawing) {
    if (!R.follow && Date.now() - R.followOffAt > 60000 && !(R.pinMarker && R.pinMarker._dragging)) { R.follow = true; renderLocate(); }
    if (R.follow) R.map.panTo([lat, lng], { animate: true });
  }
  // Walking into a zone you drew makes it the current one. A picked neighborhood stays picked,
  // and Closest houses has no zone at all.
  const z = S.ui.mode !== 'closest' && zoneAt(lat, lng);
  if (z && !z.auto && z.id !== S.ui.zoneId) { S.ui.zoneId = z.id; saveUi(); renderZones(); renderZoneChip(); }
  maybeLoadAround();
  renderMe();
  updateCurrent();
  maybeOpenSegment();
  renderBar();
}

function updateCurrent() {
  const prev = R.current;
  R.current = pickCurrent();
  if (R.current !== prev) onCurrentChanged();
}

function pickCurrent() {
  const pos = R.pos;
  if (R.seg) {
    // A conversation stays with its house until the rep walks off or is clearly at another door.
    const sh = S.houses.get(R.seg.houseId);
    if (sh && !pos) return sh.id;
    if (sh) {
      const d = dist(pos, sh), nearer = grid.near(pos, NEAR_M)[0];
      const atAnother = nearer && nearer[0].id !== sh.id && nearer[1] + 10 < d;
      if (d <= SEG_KEEP_M && !atAnother) return sh.id;
    }
  }
  if (R.lock) {
    const h = S.houses.get(R.lock.id);
    if (!h) R.lock = null;
    else {
      if (!pos) return h.id;
      if (!R.lock.origin) R.lock.origin = { lat: pos.lat, lng: pos.lng };
      const walkedOn = R.lock.loggedAt && dist(pos, R.lock.loggedAt) > 12;   // logged it, then left
      const wentFar = dist(pos, R.lock.origin) > LOCK_RELEASE_M && dist(pos, h) > NEAR_M;
      const nearer = grid.near(pos, NEAR_M)[0];                                  // standing at a different door
      // (GPS drifts indoors, so a jump no bigger than its accuracy isn't walking somewhere)
      const elsewhere = dist(pos, R.lock.origin) > Math.max(20, Math.min(pos.acc || 0, 60)) && nearer && nearer[0].id !== h.id && nearer[1] + 10 < dist(pos, h);
      if (walkedOn || wentFar || elsewhere) R.lock = null;
      else return h.id;
    }
  }
  if (!pos) return null;
  const r = Math.max(NEAR_M, Math.min(pos.acc || 0, 50));
  const near = grid.near(pos, r);
  if (!near.length) return null;
  const cur = currentHouse();
  if (cur) {
    const dc = dist(pos, cur);
    if (dc <= r && near[0][1] > dc - 4) return cur.id; // don't flicker between neighbours
  }
  return near[0][0].id;
}

function onCurrentChanged() {
  if (R.seg && R.seg.houseId !== R.current) closeSegment('walked away');
  if (R.segDoneFor !== R.current) R.segDoneFor = null;
  renderCurrentPin();
  renderBar();
  const h = currentHouse();
  if (h) { maybeOpenSegment(); queueGeocode(h); }
}

function lockTo(id) {
  if (R.seg && R.seg.houseId !== id) closeSegment('switched');
  if (R.segDoneFor !== id) R.segDoneFor = null;
  R.lock = { id, origin: R.pos ? { lat: R.pos.lat, lng: R.pos.lng } : null };
  updateCurrent();
  renderBar();
}

/** Tapping a house's dot on the map picks it and opens its profile. */
function onHouseTap(h) {
  if (R.drawing) return;
  lockTo(h.id);
  buzz(10);
  openHouse(h);
}

// Addresses for houses the map has no number for (e.g. dropped pins). One lookup at a time.
async function queueGeocode(h) {
  if (h.address || h.approxTried || R.geocoding || !navigator.onLine) return;
  const wait = 1100 - (Date.now() - R.lastGeocode);
  R.geocoding = true;
  try {
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&lat=${h.lat}&lon=${h.lng}`;
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    R.lastGeocode = Date.now();
    if (res.ok) {
      const j = await res.json();
      const a = j.address || {};
      const approx = [a.house_number, a.road].filter(Boolean).join(' ');
      if (approx) h.approx = approx;
    }
    h.approxTried = true;
    await save(h);
    if (R.current === h.id) renderBar();
  } catch { /* offline: try again next time */ }
  R.geocoding = false;
}

// ====================================================================
// The bottom bar
// ====================================================================
function renderBar() {
  const h = currentHouse();
  $('#house-bar').classList.toggle('hidden', !!R.drawing);
  const addr = $('#house-address'), sub = $('#house-sub'), clr = $('#clear-dot');
  const outcomes = $('#outcomes'), drop = $('#drop-pin'), start = $('#start-zone'), next = $('#next');

  renderCityWarn();
  renderTrip();
  const empty = !S.zones.size && !S.houses.size;
  $('#house-bar').classList.toggle('is-empty', empty);
  renderQuick();
  if (empty) {
    const pick = needCity();
    addr.textContent = pick ? 'Start by picking your city' : 'Ready to knock?';
    sub.textContent = pick ? 'You\'ll see its city limits, and only houses inside them load.' : 'Tap how long. Next takes you to the closest house, street by street.';
    start.querySelector('.next-label').textContent = pick ? 'Pick your city' : 'Or pick a neighborhood';
    start.classList.toggle('next', pick);
    start.classList.toggle('closest', !pick); start.classList.toggle('start-alt', !pick);
    $('#start-draw').classList.toggle('hidden', pick || !!window.__knockDemo);
    for (const x of [outcomes, drop, next, clr, $('#directions')]) x.classList.add('hidden');
    start.classList.remove('hidden');
    $('#practice-start').classList.toggle('hidden', !!window.__knockDemo);
    return;
  }
  start.classList.add('hidden'); next.classList.remove('hidden');
  $('#start-draw').classList.add('hidden');
  $('#practice-start').classList.add('hidden');

  if (h) {
    addr.textContent = houseLabel(h);
    sub.replaceChildren();
    if (isNewOwner(h)) sub.append(el('span', { class: 'star', text: '★ New owner' }), ' · ');
    let line = statusLine(h, fmtAgo);
    if (R.pos) { const d = dist(R.pos, h); if (d > 25) line += ' · ' + fmtDist(d) + ' away'; }
    sub.append(line);
    outcomes.classList.remove('hidden');
    clr.classList.toggle('hidden', !isKnocked(h));
    $('#directions').classList.toggle('hidden', !(R.pos && dist(R.pos, h) > MAPS_BUTTON_M));
    for (const b of outcomes.querySelectorAll('button')) b.setAttribute('aria-pressed', String(h.outcome === b.dataset.o));
    drop.classList.add('hidden');
  } else {
    addr.textContent = R.pos ? 'No house here' : R.gpsError ? 'Location is off' : 'Finding your location…';
    sub.textContent = R.pos ? 'Tap a house on the map, or drop a pin where you stand.' : R.gpsError || 'Or tap a house on the map.';
    outcomes.classList.add('hidden'); clr.classList.add('hidden'); $('#directions').classList.add('hidden');
    drop.classList.remove('hidden');
    drop.textContent = R.pos ? 'Drop a pin here' : 'Drop a pin at the map center';
  }
  renderNext();
}

// ====================================================================
// Runs (Phase 4): knock for a set time; Next keeps going house to house
// ====================================================================
const activeRun = () => S.ui.run || null;

function runCounts(run) {
  const from = new Date(run.start).getTime();
  let doors = 0, answered = 0, yeses = 0;
  for (const h of S.houses.values()) for (const k of h.knocks || []) {
    if (new Date(k.t).getTime() < from || !isDoor(k.o)) continue;
    doors++; if (k.o !== 'no_answer') answered++; if (k.o === 'yes') yeses++;
  }
  return { doors, answered, yeses };
}

function startRun(minutes, { quiet = false } = {}) {
  const now = Date.now();
  S.ui.run = { start: new Date(now).toISOString(), endsAt: new Date(now + minutes * 60000).toISOString(), minutes, prompted: false };
  saveUi();
  closeSheet();
  switchTab('knock');
  renderRunPill();
  if (!quiet) toast(`Run started: ${fmtMinutes(minutes)}. Next takes you house to house until time's up.`, { ms: 5000 });
}

/** The one-tap start buttons: the big 1½ h / 2 h on a new app, the slim "Start a run" row otherwise. */
function renderQuick() {
  const empty = !S.zones.size && !S.houses.size;
  $('#quick-start').classList.toggle('hidden', !empty || needCity());
  $('#run-quick').classList.toggle('hidden', empty || !!activeRun() || !!R.drawing);
}

/**
 * One tap: start the timer and knock from right here. Keeps a neighborhood the rep picked;
 * otherwise it's Closest houses, loading the houses around them if they aren't loaded yet.
 */
async function quickStart(minutes) {
  if (needCity()) { openCityPicker(); return; }
  if (activeRun()) { openRunSheet(false); return; }
  const zone = S.ui.mode !== 'closest' && S.ui.zoneId && S.zones.get(S.ui.zoneId);
  if (!zone) { S.ui.mode = 'closest'; S.ui.zoneId = null; saveUi(); }
  startRun(minutes, { quiet: true });
  // Show the street you're standing on, close enough to see each house, and follow you.
  if (R.pos) { R.follow = true; renderLocate(); R.map.setView([R.pos.lat, R.pos.lng], Math.max(R.map.getZoom(), HOUSE_DOT_ZOOM + 1), { animate: false }); }
  renderAll();
  const ref = R.pos || mapCenter();
  if (!zone && !covered(S.ui.loaded, ref.lat, ref.lng, 250)) await loadAround(ref);
  renderAll();
  const where = zone ? ` in ${zone.name}` : '';
  if (nextCandidate()) toast(`${fmtMinutes(minutes)} run started${where}. Tap Next for the closest house.`, { ms: 5000 });
  else if (R.pos && S.city && !inCity(R.pos)) toast(`Timer's on. You're outside ${S.city.name} city limits, so houses load once you're inside the dashed line.`, { ms: 8000 });
  else if (!aroundFailedAt || Date.now() - aroundFailedAt > 5000) toast('Timer\'s on. The map has no houses right here yet: drop a pin at each door, or move the map and tap Next.', { ms: 8000 });
}

function extendRun(minutes) {
  const run = activeRun();
  if (!run) return;
  run.endsAt = new Date(Math.max(Date.now(), new Date(run.endsAt).getTime()) + minutes * 60000).toISOString();
  run.minutes += minutes;
  run.prompted = false;
  saveUi(); closeSheet(); renderRunPill();
  toast(`${fmtMinutes(minutes)} added. Keep going.`);
}

function endRun() {
  const run = activeRun();
  if (!run) return;
  const c = runCounts(run);
  S.ui.run = null;
  saveUi(); closeSheet(); renderRunPill();
  toast(`Run finished: ${plural(c.doors, 'door', 'doors')}, ${c.answered} answered, ${plural(c.yeses, 'yes', 'yeses')}.`, { ms: 7000 });
}

function fmtMinutes(m) {
  if (m < 60) return `${m} min`;
  const h = m / 60;
  return `${Number.isInteger(h) ? h : h.toFixed(1)} hour${h === 1 ? '' : 's'}`;
}

function renderRunPill() {
  const pill = $('#run-pill');
  const run = activeRun();
  document.body.classList.toggle('has-run', !!run);
  renderQuick();
  renderTrip();
  if (!run) { pill.classList.add('hidden'); return; }
  const left = Math.ceil((new Date(run.endsAt).getTime() - Date.now()) / 60000);
  const c = runCounts(run);
  pill.textContent = `${left > 0 ? `${left} min left` : 'Time\'s up'} · ${plural(c.doors, 'door', 'doors')}`;
  pill.classList.toggle('over', left <= 0);
  pill.classList.remove('hidden');
}

/** Called every few seconds: when the run's time is up, show the summary once. */
function checkRun() {
  renderRunPill();
  const run = activeRun();
  if (!run || run.prompted || Date.now() < new Date(run.endsAt).getTime()) return;
  run.prompted = true;
  saveUi();
  buzz([40, 80, 40]);
  openRunSheet(true);
}

function openRunSheet(done = false) {
  const run = activeRun();
  if (!run) return;
  const c = runCounts(run);
  const mins = Math.max(1, Math.round((Date.now() - new Date(run.start).getTime()) / 60000));
  const left = Math.ceil((new Date(run.endsAt).getTime() - Date.now()) / 60000);
  const tile = (v, label) => el('div', { class: 'tile' }, el('b', { text: v }), el('span', { text: label }));
  openSheet(done ? 'Your run is done' : 'Current run', done ? `${fmtMinutes(run.minutes)} is up. Nice work.` : `${left > 0 ? left + ' min left' : 'Time\'s up'} · started ${mins} min ago`,
    el('div', { class: 'tiles' }, tile(c.doors.toLocaleString(), c.doors === 1 ? 'door' : 'doors'), tile(c.answered.toLocaleString(), 'answered'), tile(c.yeses.toLocaleString(), c.yeses === 1 ? 'yes' : 'yeses')),
    el('div', { class: 'actions' },
      el('button', { class: 'btn primary', type: 'button', text: done ? 'Keep going (30 more min)' : 'Add 30 minutes', onclick: () => extendRun(30) }),
      el('button', { class: 'btn ghost', type: 'button', text: done ? 'Finish for today' : 'End run', onclick: endRun })));
}

function openRunPicker() {
  const run = activeRun();
  if (run) { openRunSheet(false); return; }
  openSheet('Start a run', 'Pick how long you\'re knocking. Next keeps taking you to the closest house, street after street, until time\'s up.',
    el('div', { class: 'chips time-chips' }, TIMES.map(([m, label]) => el('button', { type: 'button', text: label, onclick: () => { closeSheet(); quickStart(m); } }))));
}

function nextCandidate() {
  const ref = R.pos || currentHouse() || NAMPA;
  const cur = R.current;
  const now = Date.now();
  const f = FILTERS.find((x) => x.id === S.ui.filter);
  if (f && f.revisit) {
    let best = null, bd = Infinity;
    for (const h of S.houses.values()) {
      if (h.id === cur || !passesFilter(h, f.id, S.settings, now) || !inCity(h)) continue;
      const d = dist(ref, h); if (d < bd) { bd = d; best = h; }
    }
    return best ? { h: best, mode: 'revisit', d: bd } : null;
  }
  const { pool, mode } = nextPool(new Set([cur]));
  if (!pool.length) return null;
  // Always the closest unknocked house, so you sweep a street and roll on to the next street or
  // neighbourhood. A new homeowner only gets priority when it's practically next door.
  let best = null, bd = Infinity;
  for (const h of pool) { const d = dist(ref, h) - (isNewOwner(h, now) ? 10 : 0); if (d < bd) { bd = d; best = h; } }
  return { h: best, mode, d: dist(ref, best) };
}

/** The houses Next chooses from: not knocked, inside the city, in the picked zone while it has any. */
function nextPool(skip = new Set()) {
  let pool = [];
  for (const h of S.houses.values()) if (!isKnocked(h) && !skip.has(h.id) && inCity(h)) pool.push(h);
  let mode = 'zone';
  const zid = S.ui.zoneId;
  if (zid && S.zones.has(zid)) {
    const inZone = pool.filter((h) => h.zoneId === zid);
    if (inZone.length) pool = inZone; else mode = 'outside';
  }
  return { pool, mode };
}

// ---- The trip: a line on the map to the next house and the few after it, plus where you've walked ----
const TRIP_STOPS = 5;

/** The house you're heading to, then the next few in the order Next will take them. */
function tripAhead() {
  const cur = currentHouse();
  const c = !(cur && !isKnocked(cur)) && nextCandidate();
  const target = cur && !isKnocked(cur) ? cur : c && c.h;
  if (!target) return [];
  const f = FILTERS.find((x) => x.id === S.ui.filter);
  if (f && f.revisit) return [target];
  const { pool } = nextPool(new Set([target.id, R.current]));
  const out = [target];
  let at = target;
  for (let i = 0; i < TRIP_STOPS && pool.length; i++) {
    let bi = -1, bd = Infinity;
    for (let j = 0; j < pool.length; j++) { const d = dist(at, pool[j]); if (d < bd) { bd = d; bi = j; } }
    if (bd > 400) break; // the rest is another neighbourhood: Next will get there
    at = pool[bi];
    out.push(at);
    pool.splice(bi, 1);
  }
  return out;
}

const TRIP_COLOR = '#14213d', TRAIL_COLOR = '#1971c2';
function renderTrip() {
  const lay = R.layers.route;
  if (!lay) return;
  lay.clearLayers();
  if (R.drawing) return;
  const run = activeRun();
  if (run && run.trail && run.trail.length > 1) {
    L.polyline(run.trail, { pane: 'route', color: TRAIL_COLOR, weight: 5, opacity: 0.35, lineCap: 'round', lineJoin: 'round', interactive: false, className: 'trail' }).addTo(lay);
  }
  const trip = tripAhead();
  if (!trip.length) return;
  const ll = (h) => [h.lat, h.lng];
  if (trip.length > 1) L.polyline(trip.map(ll), { pane: 'route', color: TRIP_COLOR, weight: 3, opacity: 0.5, dashArray: '1 9', lineCap: 'round', lineJoin: 'round', interactive: false, className: 'trip-ahead' }).addTo(lay);
  if (R.pos && dist(R.pos, trip[0]) > 6) L.polyline([[R.pos.lat, R.pos.lng], ll(trip[0])], { pane: 'route', color: TRIP_COLOR, weight: 5, opacity: 0.85, lineCap: 'round', interactive: false, className: 'trip-next' }).addTo(lay);
}

/** During a run, keep the path walked (a point every 8 m) so it shows on the map. */
function recordTrail(lat, lng, acc) {
  const run = activeRun();
  if (!run || acc > 35) return;
  const t = run.trail || (run.trail = []);
  const last = t[t.length - 1];
  if (last && dist({ lat: last[0], lng: last[1] }, { lat, lng }) < 8) return;
  t.push([round6(lat), round6(lng)]);
  if (t.length > 3000) t.splice(0, t.length - 3000);
  if (Date.now() - (R.trailSavedAt || 0) > 15000) { R.trailSavedAt = Date.now(); saveUi(); }
}

function renderNext() {
  const c = nextCandidate();
  const sub = $('#next-sub');
  if (!c) { sub.textContent = S.houses.size ? 'Every house here is knocked' : 'Pick a neighborhood to load houses'; return; }
  const parts = [];
  if (c.mode === 'revisit') parts.push('Another try');
  if (isNewOwner(c.h)) parts.push('★');
  parts.push(houseLabel(c.h));
  if (R.pos) parts.push(fmtDist(c.d));
  sub.textContent = parts.join(' · ');
}

async function goNext() {
  if (R.seg) closeSegment('next');
  let c = nextCandidate();
  if (!c && !window.__knockDemo) {
    // Nothing left that's loaded: load the houses around here and try again.
    const ref = R.pos || mapCenter();
    if (!covered(S.ui.loaded, ref.lat, ref.lng, 250) && (await loadAround(ref))) c = nextCandidate();
  }
  if (!c) {
    toast(S.houses.size ? 'Every house loaded here is knocked. Tap the top-left button to pick another neighborhood, or use the filter button to revisit old no-answers.' : 'Tap Pick a neighborhood or Closest houses first.', { ms: 7000 });
    return;
  }
  lockTo(c.h.id);
  // Keep you and the next house both on screen; the line on the map shows the way.
  const to = [c.h.lat, c.h.lng];
  if (R.pos) {
    const b = L.latLngBounds([[R.pos.lat, R.pos.lng], to]);
    if (!R.map.getBounds().pad(-0.15).contains(b)) R.map.fitBounds(b, { padding: [70, 70], maxZoom: 18, animate: true });
  } else R.map.panTo(to);
  if (window.__knockWalk) window.__knockWalk(c.h); // practice mode walks you there
  // Next door, the line on the map is enough. Far away (a new street or neighborhood), Maps.
  const far = !!R.pos && c.d > MAPS_AUTO_M;
  const maps = S.settings.mapsOnNext || 'far';
  if (c.mode === 'outside') toast('This area is done. On to the closest street that isn\'t.');
  if (maps === 'always' || (maps === 'far' && far)) openDirections(c.h);
  else if (far) toast(`That's ${fmtDist(c.d)} away.`, { ms: 8000, action: 'Directions', onAction: () => openDirections(c.h) });
}

// How far before Maps helps: the Directions button shows past ~500 ft, Next opens Maps by
// itself past ¼ mile ("When far"), and the directions are for driving past ½ mile.
const MAPS_BUTTON_M = 150, MAPS_AUTO_M = 400, MAPS_DRIVE_M = 800;

function openDirections(h) {
  const mode = R.pos && dist(R.pos, h) > MAPS_DRIVE_M ? 'driving' : 'walking';
  openExternal(`https://www.google.com/maps/dir/?api=1&destination=${h.lat},${h.lng}&travelmode=${mode}`, true);
}

/** Every link that leaves the app goes through here (Maps, Calendar, texts, email). */
function openExternal(url, newTab = false) {
  R.lastExternal = url;
  if (window.__knockExternal && window.__knockExternal(url) !== false) return; // a host (e.g. the demo) handles it
  if (window.__knockNoNav) return;
  if (newTab) window.open(url, '_blank', 'noopener');
  else window.location.href = url;
}

// ====================================================================
// Logging a door
// ====================================================================
async function save(h) {
  try { await putHouse(h); requestPersistence(); }
  catch { toast('Could not save. Is the phone out of storage?', { ms: 7000 }); }
}

/**
 * Give a house a dot. A new knock, unless it's a change: the same day, or from away from the
 * house (fixing dots on the map), the last knock is changed instead, so the stats change with it.
 * Only at the door on a later day does it count as knocking again.
 */
async function logOutcome(o, opts = {}) {
  const h = opts.house || currentHouse();
  if (!h || !OUTCOMES[o]) return;
  const reason = opts.reason;
  const src = opts.src || 'tap';
  const now = new Date();
  const atDoor = !!(R.pos && dist(R.pos, h) <= AT_DOOR_M);
  const mode = knockMode(h, now, atDoor);
  const extra = { src, summary: opts.summary, transcript: opts.transcript, reason };
  const prev = lastKnock(h);
  const res = mode === 'fix' ? fixKnock(h, o, extra, now) : applyKnock(h, o, extra, now);
  if (R.lock && R.lock.id === h.id && R.pos) R.lock.loggedAt = { lat: R.pos.lat, lng: R.pos.lng };
  if (opts.note) appendNote(h, opts.note);
  if (R.seg && R.seg.houseId === h.id && src === 'tap') {
    R.seg.manualKnock = res.knock;
    if (o === 'no_answer' || o === 'nosolicit') { R.seg = null; R.segDoneFor = h.id; renderMic(); }
  }
  if (res.same && !opts.note) { refreshHouseViews(); toast(`Already ${OUTCOMES[o].label} · ${houseLabel(h)}`, { ms: 2500 }); return res; }
  await save(h);
  buzz();
  refreshHouseViews();
  const label = OUTCOMES[o].label;
  let msg;
  if (mode === 'fix') msg = `Changed to ${label} · ${houseLabel(h)}${prev && !sameDayAs(prev.t, now) ? ` (the ${fmtDay(prev.t)} knock)` : ''}`;
  else msg = `${label}${src === 'voice' ? ' (heard)' : ''} · ${houseLabel(h)}${h.knocks.length > 1 ? ` · knocked again (${ordinal(h.knocks.length)} time)` : ''}`;
  toast(msg, { action: 'Undo', onAction: () => undoTo(h, res.before) });
  return res;
}

/** The "nothing" dot: takes the last dot off a house (a mis-tap), back to how it was. */
async function clearDot(h) {
  if (!h || !isKnocked(h)) return;
  const { before } = clearKnock(h);
  if (R.seg && R.seg.houseId === h.id) { R.seg.manualKnock = null; }
  await save(h);
  buzz();
  refreshHouseViews();
  const back = h.outcome ? `back to ${OUTCOMES[h.outcome] ? OUTCOMES[h.outcome].label : 'knocked'} (${fmtDay(lastKnock(h).t)})` : 'not knocked';
  toast(`Dot cleared · ${houseLabel(h)} · ${back}`, { action: 'Undo', onAction: () => undoTo(h, before) });
}

const sameDayAs = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
const fmtDay = (iso) => (sameDayAs(iso, Date.now()) ? 'today' : new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }));
const ordinal = (n) => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');

async function undoTo(h, before) {
  restore(h, before);
  await save(h);
  if (R.sheetHouse === h.id) openHouse(h); else closeSheet();
  refreshHouseViews();
  toast('Undone');
}

function appendNote(h, text) {
  if (!text) return;
  const d = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  h.notes = (h.notes ? h.notes + '\n' : '') + `${d}: ${text}`;
}

// ====================================================================
// Pins: drop and drag
// ====================================================================
async function dropPin() {
  const c = R.map.getCenter();
  const p = R.pos || { lat: c.lat, lng: c.lng };
  const h = { id: uid('pin-'), lat: round6(p.lat), lng: round6(p.lng), address: null, source: 'pin', knocks: [], outcome: null, created: new Date().toISOString() };
  const z = zoneAt(h.lat, h.lng);
  h.zoneId = z ? z.id : null;
  await save(h);
  lockTo(h.id);
  refreshHouseViews();
  R.map.panTo([h.lat, h.lng]);
  queueGeocode(h);
  buzz();
  toast('Pin dropped. Drag it if it\'s off.', {
    action: 'Undo',
    onAction: async () => { await removeHouse(h.id); if (R.lock && R.lock.id === h.id) R.lock = null; updateCurrent(); refreshHouseViews(); },
  });
}

async function moveHouse(id, lat, lng) {
  const h = S.houses.get(id);
  if (!h) return;
  const was = { lat: h.lat, lng: h.lng, zoneId: h.zoneId, moved: h.moved };
  h.lat = round6(lat); h.lng = round6(lng); h.moved = true;
  const z = zoneAt(h.lat, h.lng); h.zoneId = z ? z.id : null;
  await save(h);
  refreshHouseViews();
  toast('House pin moved', { action: 'Undo', onAction: async () => { Object.assign(h, was); await save(h); refreshHouseViews(); } });
}

// ====================================================================
// Voice (Phase 2)
// ====================================================================
function setupVoice() {
  R.voice = new VoiceEngine({
    onFinal: onHeard,
    onState: (s) => {
      R.voiceState = s;
      if (s === 'denied') toast('Microphone is blocked. Allow it for this site to log hands-free.', { ms: 7000 });
      if (s === 'nomic') toast('No microphone found.', { ms: 5000 });
      if (s === 'network') toast('Voice needs signal on this phone. Tap the buttons for now.', { ms: 5000 });
      renderMic();
    },
  });
  // Browsers only allow the mic after a tap; try quietly, the mic button covers the rest.
  if (S.settings.handsFree && VoiceEngine.supported) R.voice.start();
}

const voiceOn = () => !!(R.voice && R.voice.want);

function toggleVoice() {
  if (voiceOn()) {
    closeSegment('mic off');
    R.voice.stop();
    S.settings.handsFree = false;
    saveSettings();
    toast('Hands-free off');
  } else {
    if (!VoiceEngine.supported) { toast('Hands-free needs Chrome on Android or Safari on iPhone.', { ms: 6000 }); return; }
    R.voice.start();
    S.settings.handsFree = true;
    saveSettings();
    maybeOpenSegment();
    toast(`Hands-free on. Say “${S.settings.kwNext}” when you leave, or “${S.settings.kwNoAnswer}”.`, { ms: 6000 });
  }
  renderMic();
}

function maybeOpenSegment() {
  if (!voiceOn() || R.seg) return;
  const h = currentHouse();
  if (!h || R.segDoneFor === h.id) return; // this door's conversation is already logged
  if (R.pos && dist(R.pos, h) > NEAR_M + 10) return; // still walking there
  R.seg = { houseId: h.id, started: Date.now(), heard: [], manualKnock: null, forced: null };
  renderMic();
}

function onHeard(text) {
  const st = S.settings;
  if (isCommand(text, st.kwNoAnswer)) {
    const h = (R.seg && S.houses.get(R.seg.houseId)) || currentHouse();
    R.seg = null;
    if (h) R.segDoneFor = h.id;
    renderMic();
    if (h) logOutcome('no_answer', { src: 'voice', house: h });
    return;
  }
  if (isCommand(text, st.kwNext)) { closeSegment('next door'); return; }
  if (isCommand(text, st.kwDrop)) { closeSegment('drop pin'); dropPin(); return; }
  for (const [kw, o] of [[st.kwYes, 'yes'], [st.kwNo, 'no']]) {
    if (isCommand(text, kw)) {
      if (R.seg) { R.seg.forced = o; toast(`Got it: ${OUTCOMES[o].label}. Say “${st.kwNext}” when you leave.`); }
      else { const h = currentHouse(); if (h) logOutcome(o, { src: 'voice', house: h }); }
      return;
    }
  }
  if (!R.seg) maybeOpenSegment();
  if (R.seg) { R.seg.heard.push(text); renderMic(); }
}

async function closeSegment() {
  const seg = R.seg;
  R.seg = null;
  renderMic();
  if (!seg) return;
  R.segDoneFor = seg.houseId;
  const h = S.houses.get(seg.houseId);
  if (!h || (!seg.heard.length && !seg.forced)) return;
  const a = seg.heard.length ? analyzeTranscript(seg.heard, new Date(), { pitch: R.pitch }) : null;
  const outcome = seg.forced || (a && a.outcome);

  if (seg.manualKnock) {
    // The rep tapped during the conversation: keep their outcome, attach what was said.
    if (a) {
      seg.manualKnock.summary = a.summary;
      seg.manualKnock.transcript = a.transcript;
      if (seg.manualKnock.o === 'no' && a.reason) { seg.manualKnock.reason = a.reason; h.reason = a.reason; }
      appendNote(h, a.summary);
    }
    await save(h);
  } else if (outcome) {
    await logOutcome(outcome, {
      src: 'voice', house: h,
      summary: a && a.summary, transcript: a && a.transcript, note: a && a.summary,
      reason: outcome === 'no' ? (a && a.reason) || 'Not interested' : undefined,
    });
  } else if (a) {
    appendNote(h, a.summary);
    await save(h);
    toast(`Couldn't tell how ${houseLabel(h)} went. Tap an outcome.`, { ms: 6000 });
  }
  refreshPitch();
  refreshHouseViews();
}

function refreshPitch() {
  const t = [];
  for (const h of S.houses.values()) for (const k of h.knocks || []) if (k.transcript) t.push([k.t, k.transcript]);
  t.sort((a, b) => b[0].localeCompare(a[0]));
  R.pitch = learnPitch(t.slice(0, 40).map((x) => x[1]));
}

function renderMic() {
  const b = $('#mic');
  const on = voiceOn();
  b.classList.toggle('on', on);
  b.classList.toggle('rec', on && !!R.seg);
  b.classList.toggle('err', ['denied', 'nomic', 'network', 'unsupported'].includes(R.voiceState) && !on);
  b.setAttribute('aria-pressed', String(on));
  b.setAttribute('aria-label', !on ? 'Turn on hands-free logging' : R.seg ? 'Recording this door. Tap to turn hands-free off' : 'Hands-free is listening. Tap to turn off');
}

// ====================================================================
// Zones, drawing and loading houses
// ====================================================================
function renderZoneChip() {
  const chip = $('#zone-chip');
  const z = S.ui.zoneId && S.zones.get(S.ui.zoneId);
  if (!z) { chip.replaceChildren(el('strong', { text: S.ui.mode === 'closest' && S.houses.size ? 'Closest houses' : S.zones.size || S.houses.size ? 'Where to knock' : needCity() ? 'Pick your city' : 'Start knocking' })); return; }
  const c = zoneCounts().get(z.id) || { total: 0, knocked: 0 };
  const pct = c.total ? Math.round((c.knocked / c.total) * 100) : 0;
  chip.replaceChildren(
    el('strong', { text: z.name }),
    el('span', { class: 'zone-progress' }, el('span', { class: 'meter' }, el('i', { style: `width:${pct}%` })), `${c.knocked} of ${c.total} done`));
  chip.setAttribute('aria-label', `${z.name}: ${c.knocked} of ${c.total} houses knocked. Open zones`);
}

function renderFilterChip() {
  const chip = $('#filter-chip');
  const f = FILTERS.find((x) => x.id === S.ui.filter);
  const on = f && f.id !== 'all';
  $('#filter-btn').classList.toggle('active', !!on);
  if (!on) { chip.classList.add('hidden'); return; }
  chip.textContent = `Showing: ${f.label} ✕`;
  chip.classList.remove('hidden');
}

function openFilters() {
  const now = Date.now();
  const counts = Object.fromEntries(FILTERS.map((f) => [f.id, 0]));
  for (const h of S.houses.values()) for (const f of FILTERS) if (passesFilter(h, f.id, S.settings, now)) counts[f.id]++;
  const row = (f) => el('button', {
    class: 'option', type: 'button', role: 'menuitemradio', 'aria-checked': String(S.ui.filter === f.id),
    onclick: () => { closeSheet(); setFilter(f.id); if (f.revisit && counts[f.id]) toast('Next now takes you to these houses.'); },
  },
  el('span', { class: 'sw', style: f.color ? `background:${f.color};border-color:${f.color}` : '' }),
  el('span', { class: 'grow' }, f.label, f.revisit ? el('small', { text: f.id === 'old_yellow' ? `Nobody answered ${S.settings.yellowDays}+ days ago` : `Said no ${S.settings.redDays}+ days ago` }) : null),
  el('span', { class: 'count', text: counts[f.id].toLocaleString() }));
  openSheet('Show on the map', null,
    el('div', { class: 'option-list', role: 'menu' }, FILTERS.filter((f) => !f.revisit).map(row)),
    el('div', { class: 'section' }, el('h4', { text: 'Worth another try' }), el('div', { class: 'option-list', role: 'menu' }, FILTERS.filter((f) => f.revisit).map(row))));
}

function setFilter(id) {
  S.ui.filter = id;
  saveUi();
  renderFilterChip();
  scheduleHouses();
  renderBar();
  if (R.tab === 'stats') renderStats();
}

function openZones() {
  if (!S.zones.size && !S.houses.size) { if (needCity()) openCityPicker(); else startNeighborhoods(); return; }
  const counts = zoneCounts();
  const run = activeRun();
  const rows = [...S.zones.values()].filter((z) => !z.auto || z.id === S.ui.zoneId).sort((a, b) => a.created.localeCompare(b.created)).map((z) => {
    const c = counts.get(z.id) || { total: 0, knocked: 0 };
    return el('div', { class: 'zone-row' },
      el('button', { class: 'zname', type: 'button', onclick: () => goToZone(z) },
        el('strong', { text: z.name }),
        el('span', {}, `${c.knocked} of ${c.total} houses knocked`, z.id === S.ui.zoneId ? el('span', { class: 'zone-current', text: ' · current' }) : null)),
      el('button', { class: 'btn ghost small', type: 'button', text: '•••', 'aria-label': 'Zone options for ' + z.name, onclick: () => zoneActions(z) }));
  });
  const closestOn = S.ui.mode === 'closest' && !S.ui.zoneId;
  openSheet('Where to knock', run ? 'A run is going. Tap it to see how it\'s going or end it.' : 'Pick a neighborhood, go door to door, or start a timed run.',
    el('div', { class: 'actions' },
      el('button', { class: 'btn primary', type: 'button', text: 'Pick a neighborhood', onclick: startNeighborhoods }),
      el('button', { class: 'btn ghost', type: 'button', text: closestOn ? 'Closest houses (on now)' : 'Closest houses', onclick: startClosest }),
      el('button', { class: 'btn ghost', type: 'button', text: run ? 'See current run' : 'Start a run', onclick: () => (run ? openRunSheet(false) : openRunPicker()) })),
    el('div', { class: 'section' }, el('h4', { text: 'City' }), cityRow()),
    rows.length ? el('div', { class: 'section' }, el('h4', { text: 'Your zones' }), ...rows) : null,
    el('div', { class: 'actions' }, el('button', { class: 'btn ghost', type: 'button', text: '+ Draw your own zone', onclick: startDraw })));
}

function goToZone(z) {
  S.ui.zoneId = z.id;
  S.ui.mode = 'areas';
  saveUi();
  closeSheet();
  stopFollow();
  R.map.fitBounds([[z.bbox.s, z.bbox.w], [z.bbox.n, z.bbox.e]], { padding: [20, 20] });
  renderZones(); renderZoneChip(); renderBar();
}

function zoneActions(z) {
  const name = el('input', { type: 'text', value: z.name, 'aria-label': 'Zone name' });
  openSheet(z.name, null,
    el('label', { text: 'Name' }), name,
    el('div', { class: 'actions' },
      el('button', { class: 'btn primary', type: 'button', text: 'Save name', onclick: async () => { z.name = name.value.trim() || z.name; await putZone(z); closeSheet(); renderAll(); } }),
      el('button', { class: 'btn ghost', type: 'button', text: 'Reload houses from the map', onclick: () => { closeSheet(); loadZoneHouses(z); } }),
      el('button', { class: 'btn danger', type: 'button', text: 'Delete zone', onclick: async () => {
        if (!(await confirmSheet('Delete this zone?', 'Houses and their knocks stay on the map. Only the zone outline goes.', 'Delete zone'))) return;
        await removeZone(z.id);
        await putHouses(assignZones());
        if (S.ui.zoneId === z.id) { S.ui.zoneId = null; saveUi(); }
        renderAll();
      } })));
}

function startDraw() {
  closeSheet();
  switchTab('knock');
  R.drawing = { pts: [] };
  stopFollow();
  $('#draw-bar').classList.remove('hidden');
  renderDraw();
  renderBar();
  renderCurrentPin();
}

function onMapClick(e) {
  if (!R.drawing) return;
  R.drawing.pts.push([round6(e.latlng.lat), round6(e.latlng.lng)]);
  renderDraw();
}

function renderDraw() {
  const lay = R.layers.draw;
  lay.clearLayers();
  if (!R.drawing) return;
  const pts = R.drawing.pts;
  if (pts.length >= 3) L.polygon(pts, { color: '#14213d', weight: 3, fillOpacity: 0.12, interactive: false }).addTo(lay);
  else if (pts.length === 2) L.polyline(pts, { color: '#14213d', weight: 3, interactive: false }).addTo(lay);
  for (const p of pts) L.circleMarker(p, { radius: 6, color: '#ffffff', weight: 2, fillColor: '#14213d', fillOpacity: 1, interactive: false }).addTo(lay);
  $('#draw-help').textContent = pts.length < 3 ? `Tap the map around the streets you'll knock (${pts.length} of 3+ points).` : `${pts.length} points. Keep tapping to add corners, or save.`;
  $('#draw-done').disabled = pts.length < 3;
  $('#draw-undo').disabled = !pts.length;
}

function endDraw() {
  R.drawing = null;
  R.layers.draw.clearLayers();
  $('#draw-bar').classList.add('hidden');
  renderAll();
}

function finishDraw() {
  const ring = R.drawing && R.drawing.pts;
  if (!ring || ring.length < 3) return;
  const sqmi = areaM2(ring) / 2.59e6;
  if (sqmi > 4.5) { toast(`That zone is ${sqmi.toFixed(1)} square miles. Draw something about the size of a neighborhood.`, { ms: 6000 }); return; }
  const name = el('input', { type: 'text', value: `Zone ${S.zones.size + 1}`, 'aria-label': 'Zone name' });
  openSheet('Name this zone', 'A subdivision or street name works well.', name,
    el('div', { class: 'actions' }, el('button', { class: 'btn primary', type: 'button', text: 'Save and load houses', onclick: () => { closeSheet(); createZone(name.value.trim() || 'Zone', ring); } })));
  setTimeout(() => name.select(), 50);
}

async function createZone(name, ring) {
  const z = { id: uid('z'), name, ring, bbox: bboxOf(ring), created: new Date().toISOString() };
  await putZone(z);
  S.ui.zoneId = z.id;
  saveUi();
  endDraw();
  const changed = assignZones(grid.inBox(z.bbox.s, z.bbox.w, z.bbox.n, z.bbox.e));
  if (changed.length) await putHouses(changed);
  renderAll();
  await loadZoneHouses(z);
  return z;
}

async function loadZoneHouses(z) {
  if (!navigator.onLine) { toast('No signal. Open the zone menu and tap Reload houses when you have signal.', { ms: 7000 }); return; }
  toast(`Loading houses for ${z.name}…`, { ms: 90000 });
  try {
    const all = await fetchHouses(z.bbox, z.ring);
    const fresh = all.filter((f) => inCity(f));
    const outside = all.length - fresh.length;
    if (!fresh.length && outside) { toast(`This zone is outside ${S.city.name} city limits, so no houses were loaded.`, { ms: 7000 }); return; }
    const { out, noAddr } = await mergeLoaded(fresh);
    refreshHouseViews();
    const extra = noAddr ? ` ${plural(noAddr, 'has', 'have')} no house number on the map yet; you'll see a "near" address instead.` : '';
    const left = outside ? ` ${plural(outside, 'house', 'houses')} outside ${S.city.name} city limits ${outside === 1 ? 'was' : 'were'} left out.` : '';
    toast(`${plural(out.length, 'house', 'houses')} loaded in ${z.name}.${left}${extra}`, { ms: 7000 });
  } catch (e) {
    console.error(e);
    toast('Couldn\'t reach the map service. Open the zone menu and tap Reload houses later.', { ms: 7000 });
  }
}

/**
 * Houses in a box: OpenStreetMap's buildings and the city/county address list, asked at the same
 * time. The address list adds houses the map hasn't drawn yet (new subdivisions) and house
 * numbers it lacks; either one alone is enough if the other service is down.
 */
async function fetchHouses(b, ring, { areas = false } = {}) {
  const osmP = fetchOverpass(overpassQuery(b));
  osmP.catch(() => {}); // handled below; stops a stray "unhandled rejection" if we stop waiting
  const points = await fetchAddressPoints(b).catch((e) => { console.warn('Address list unavailable:', e); return null; });
  let json = null;
  if (points && points.length) {
    // The address list is enough to start knocking. Give the map a few seconds for building
    // outlines; if it's slower than that, its houses merge in when they arrive.
    const r = await Promise.race([osmP.then((j) => ({ j }), (e) => ({ e })), new Promise((res) => setTimeout(() => res(null), window.__knockMapWaitMs || MAP_WAIT_MS))]);
    if (!r) osmP.then((j) => mergeLateMap(j, b, ring, areas), () => {});
    else if (r.e) console.warn('Map service unavailable, using the address list only:', r.e);
    else json = r.j;
  } else {
    json = await osmP;
  }
  json = json || { elements: [] };
  const mapHouses = housesFromOverpass(json, ring);
  if (!points) return mapHouses;
  const known = grid.inBox(b.s, b.w, b.n, b.e).filter((h) => inRing(h.lat, h.lng, ring));
  return combineWithAddresses(mapHouses, points, { known, others: otherBuildingsFromOverpass(json), ring });
}
const MAP_WAIT_MS = 4000;

/** The map answered after the address list was already shown: add its houses (no doubles). */
async function mergeLateMap(json, b, ring, areas) {
  try {
    // Addresses that turn out to be inside a shop, church or apartment block (and weren't knocked) go.
    const others = otherBuildingsFromOverpass(json);
    if (others.length) {
      const og = new Grid(0.002);
      others.forEach((o, i) => og.add({ id: 'o' + i, ...o }));
      for (const h of grid.inBox(b.s, b.w, b.n, b.e)) {
        if (h.source === 'address' && !isKnocked(h) && og.near(h, 120).some(([o]) => inRing(h.lat, h.lng, o.outline))) {
          await removeHouse(h.id);
          if (R.lock && R.lock.id === h.id) R.lock = null;
        }
      }
      updateCurrent();
    }
    const fresh = housesFromOverpass(json, ring).filter((f) => inCity(f));
    if (!fresh.length) { refreshHouseViews(); return; }
    await mergeLoaded(fresh);
    if (areas) await finishBox(b);
    refreshHouseViews();
  } catch (e) { console.error(e); }
}

/**
 * An address with no house on it (a lot not built yet, a field): take it off the map for good,
 * so Next skips it and reloading the area doesn't bring it back.
 */
async function notAHouse(h) {
  closeSheet();
  await removeHouse(h.id);
  S.ui.gone = [...new Set([...(S.ui.gone || []), h.id])].slice(-5000);
  saveUi();
  if (R.lock && R.lock.id === h.id) R.lock = null;
  updateCurrent(); refreshHouseViews();
  toast(`${houseLabel(h)} is off the map.`, {
    action: 'Undo',
    onAction: async () => { S.ui.gone = (S.ui.gone || []).filter((id) => id !== h.id); saveUi(); await putHouse(h); updateCurrent(); refreshHouseViews(); },
  });
}

/** Next used to open Google Maps every time; now the way shows on the app's own map. Once per phone. */
function migrateSettings() {
  if (S.settings.routeInApp) return;
  S.settings.directions = false;
  S.settings.routeInApp = true;
  saveSettings();
}

/** Store houses fresh from the map, keeping the rep's work on ones already here. */
async function mergeLoaded(fresh) {
  const out = [];
  let noAddr = 0;
  const gone = new Set(S.ui.gone || []);
  for (const f of fresh) {
    if (gone.has(f.id)) continue;
    const existing = S.houses.get(f.id);
    if (!existing) {
      // Skip a map house that duplicates an address-list house, imported house or dropped pin
      // already here. (Two address-list houses close together are a duplex: keep both.)
      const fk = f.address && addressKey(f.address);
      const dup = grid.near(f, 60).find(([x, d]) => x.source !== 'osm' && !(f.source === 'address' && x.source === 'address') && (
        (d < 30 && (d < 8 || (f.outline && inRing(x.lat, x.lng, f.outline))))
        || (x.source === 'address' && (fk ? addressKey(x.address) === fk : d < 15))));
      if (dup) { if (f.outline && !dup[0].outline) { dup[0].outline = f.outline; out.push(dup[0]); } continue; }
    }
    const h = mergeFresh(existing, { ...f, knocks: [], outcome: null });
    const zz = zoneAt(h.lat, h.lng); h.zoneId = zz ? zz.id : null;
    if (!h.address) noAddr++;
    out.push(h);
  }
  await putHouses(out);
  return { out, noAddr };
}

// ====================================================================
// Ready-made neighborhoods and Closest houses: no zone to draw. Houses load around the rep
// in squares of the map (js/areas.js); each square with enough houses is a neighborhood.
// ====================================================================
const mapCenter = () => { const c = R.map.getCenter(); return { lat: c.lat, lng: c.lng }; };
let aroundBusy = null, aroundFailedAt = 0;

async function loadAround(p, { quiet = false } = {}) {
  if (aroundBusy) return aroundBusy;
  if (!navigator.onLine) { if (!quiet) toast('No signal. Houses load when you have signal again.', { ms: 6000 }); return null; }
  aroundBusy = (async () => {
    const box = loadBox(p.lat, p.lng);
    if (!quiet) toast('Finding houses around you…', { ms: 90000 });
    try {
      const all = await fetchHouses(box, boxRing(box), { areas: true });
      const fresh = all.filter((f) => inCity(f));
      const { out } = await mergeLoaded(fresh);
      const made = await finishBox(box);
      S.ui.loaded = [...(S.ui.loaded || []), box].slice(-40);
      saveUi();
      refreshHouseViews();
      if (!quiet) hideToast();
      return { houses: out.length, areas: made };
    } catch (e) {
      console.error(e);
      aroundFailedAt = Date.now();
      if (!quiet) toast('Couldn\'t reach the map service. Try again in a minute.', { ms: 7000 });
      return null;
    } finally {
      aroundBusy = null;
    }
  })();
  return aroundBusy;
}

/** Make neighborhoods for the squares in a freshly loaded box, and put houses in them. */
async function finishBox(box) {
  const inBox = grid.inBox(box.s, box.w, box.n, box.e).filter((h) => inCity(h));
  const taken = new Set([...S.zones.values()].map((z) => z.name));
  let made = 0;
  for (const a of buildAreas(inBox, taken)) {
    if (S.zones.has(a.id)) continue;
    await putZone({ id: a.id, name: a.name, ring: a.ring, bbox: a.bbox, created: new Date().toISOString(), auto: true });
    made++;
  }
  const changed = assignZones(inBox);
  if (changed.length) await putHouses(changed);
  return made;
}

/** In Closest houses, keep houses loaded ahead of the rep as they walk. */
function maybeLoadAround() {
  if (S.ui.mode !== 'closest' || !R.pos || aroundBusy || window.__knockDemo || !navigator.onLine) return;
  if (Date.now() - aroundFailedAt < 60000 || !inCity(R.pos) || covered(S.ui.loaded, R.pos.lat, R.pos.lng, 250)) return;
  loadAround(R.pos, { quiet: true });
}

const TIMES = [[30, '30 min'], [60, '1 h'], [90, '1½ h'], [120, '2 h'], [180, '3 h']];
function askTime(title, then) {
  openSheet(title, 'How long are you knocking? When time\'s up you choose to keep going or finish.',
    el('div', { class: 'chips time-chips' }, [...TIMES.map(([m, label]) => el('button', { type: 'button', text: label, onclick: () => then(m) })),
      el('button', { type: 'button', text: 'No timer', onclick: () => then(0) })]));
}

function startNeighborhoods() {
  askTime('Pick a neighborhood', async (minutes) => {
    closeSheet();
    const ref = R.pos || mapCenter();
    if (!covered(S.ui.loaded, ref.lat, ref.lng, 300) && !(await loadAround(ref))) return;
    openAreas(minutes);
  });
}

const fmtAbout = (m) => (m < 55 ? `${Math.max(5, Math.round(m / 5) * 5)} min` : fmtMinutes(Math.max(60, Math.round(m / 30) * 30)));

function openAreas(minutes, sort = 'near') {
  const ref = R.pos || mapCenter();
  const minPer = estimateMinPerDoor([...S.houses.values()]);
  const left = new Map();
  for (const h of S.houses.values()) if (h.zoneId && !isKnocked(h) && inCity(h)) left.set(h.zoneId, (left.get(h.zoneId) || 0) + 1);
  let list = [...S.zones.values()].map((z) => {
    const n = left.get(z.id) || 0;
    return { z, n, mins: n * minPer, d: dist(ref, { lat: (z.bbox.s + z.bbox.n) / 2, lng: (z.bbox.w + z.bbox.e) / 2 }) };
  }).filter((a) => a.n > 0 && a.d < 5000);
  if (!list.length) { toast('The map has no houses around here yet. Try Closest houses, or move the map and try again.', { ms: 7000 }); return; }
  const fits = (a) => !minutes || a.mins >= minutes;
  list.sort(sort === 'most' ? (a, b) => b.n - a.n : (a, b) => Number(fits(b)) - Number(fits(a)) || a.d - b.d);
  const row = (a) => el('button', { class: 'option', type: 'button', onclick: () => chooseArea(a.z, minutes) },
    el('span', { class: 'grow' }, a.z.name, el('small', { text: `${plural(a.n, 'house', 'houses')} · about ${fmtAbout(a.mins)} · ${fmtDist(a.d)} away` })),
    minutes && fits(a) ? el('span', { class: 'fits', text: 'Fits' }) : null);
  const tab = (id, label) => el('button', { type: 'button', text: label, 'aria-pressed': String(sort === id), onclick: () => openAreas(minutes, id) });
  openSheet('Neighborhoods near you', minutes ? `"Fits" means enough doors for ${fmtMinutes(minutes)} at your pace.` : 'Tap one and Next takes you door to door inside it.',
    el('div', { class: 'chips' }, tab('near', 'Closest'), tab('most', 'Most houses')),
    el('div', { class: 'option-list area-list', role: 'menu' }, list.slice(0, 25).map(row)),
    el('div', { class: 'actions' }, el('button', { class: 'btn ghost', type: 'button', text: 'Draw your own zone instead', onclick: startDraw })));
}

function chooseArea(z, minutes) {
  goToZone(z);
  if (minutes && !activeRun()) startRun(minutes);
  else toast(`${z.name}. Tap Next for the closest house.`, { ms: 5000 });
}

function startClosest() {
  askTime('Closest houses', async (minutes) => {
    closeSheet();
    S.ui.mode = 'closest';
    S.ui.zoneId = null;
    saveUi();
    const ref = R.pos || mapCenter();
    if (!covered(S.ui.loaded, ref.lat, ref.lng, 250)) await loadAround(ref);
    renderAll();
    if (!nextCandidate()) { toast('The map has no houses around here yet. Move the map and try again, or drop pins as you go.', { ms: 7000 }); return; }
    if (minutes && !activeRun()) startRun(minutes);
    else toast('Closest houses: tap Next and it takes you door to door from where you are.', { ms: 5000 });
  });
}

// ====================================================================
// Leads (Phase 1 list + Phase 3 sending to Scott)
// ====================================================================
const STAGES = [
  { id: 'to_send', label: 'To send', note: 'Yeses you haven\'t sent to Scott yet. Add their details, then send.' },
  { id: 'sent', label: 'With Scott', note: 'Sent to Scott. Waiting on him to say sold or not sold.' },
  { id: 'sold', label: 'Sold', note: 'Jobs Scott sold.' },
  { id: 'not_sold', label: 'Not sold', note: 'Leads Scott didn\'t close.' },
];

function leadHouses() {
  return [...S.houses.values()].filter((h) => h.outcome === 'yes' || h.result)
    .sort((a, b) => ((b.result && b.result.at) || (lastKnock(b) || {}).t || '').localeCompare((a.result && a.result.at) || (lastKnock(a) || {}).t || ''));
}

function renderLeadsBadge() {
  const n = leadHouses().filter((h) => leadStage(h) === 'to_send').length;
  const b = $('#leads-badge');
  b.textContent = n;
  b.classList.toggle('hidden', !n);
}

function renderLeads() {
  const leads = leadHouses();
  const by = Object.fromEntries(STAGES.map((st) => [st.id, leads.filter((h) => leadStage(h) === st.id)]));
  if (!R.leadTab) R.leadTab = (STAGES.find((st) => by[st.id].length) || STAGES[0]).id;
  const stage = STAGES.find((st) => st.id === R.leadTab);
  $('#lead-tabs').replaceChildren(...STAGES.map((st) => el('button', {
    type: 'button', role: 'tab', 'aria-selected': String(st.id === R.leadTab),
    onclick: () => { R.leadTab = st.id; renderLeads(); },
  }, st.label, el('span', { class: 'count', text: String(by[st.id].length) }))));
  $('#lead-tab-note').textContent = stage.note;
  const list = $('#leads-list');
  const rows = by[R.leadTab].map((h) => {
    const L_ = h.lead || {};
    const initials = (L_.name || '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
    const mailed = L_.email ? (L_.email.state === 'sent' ? ' · emailed' : L_.email.state === 'waiting' ? ' · email waiting' : ' · email failed') : '';
    const when = h.result ? `${h.result.status === 'sold' ? 'Sold' : 'Not sold'} ${fmtAgo(h.result.at)}` : L_.sentAt ? `Sent ${fmtAgo(L_.sentAt)}${mailed}` : `Said yes ${fmtAgo((lastKnock(h) || {}).t || Date.now())}`;
    return el('button', { class: 'lead', type: 'button', onclick: () => openHouse(h) },
      el('span', { class: 'avatar', 'aria-hidden': 'true', text: initials || '⌂' }),
      el('span', { class: 'lead-main' },
        el('strong', { class: L_.name ? '' : 'placeholder', text: L_.name || 'No name yet' }),
        el('span', { class: 'sub', text: `${houseLabel(h)} · ${when}` })),
      h.result && h.result.status === 'sold' && h.result.amount ? el('span', { class: 'amount', text: fmtMoney(h.result.amount) }) : null,
      el('span', { class: 'chev', 'aria-hidden': 'true', text: '›' }));
  });
  list.replaceChildren(...rows);
  const empty = $('#leads-empty') || el('div', { id: 'leads-empty', class: 'empty' });
  if (!rows.length) {
    empty.replaceChildren(el('strong', { text: leads.length ? 'Nothing here right now' : 'No leads yet' }), leads.length ? '' : 'When someone says yes, they show up here.');
    list.after(empty);
  } else empty.remove();
}

/** The house sheet: address, lead details, sending to Scott, result, notes, history. */
/** One house: for a yes, the lead details and sending to Scott; for anything else, the address, reason and notes. */
function openHouse(h) {
  h.lead = h.lead || {};
  const isLead = h.outcome === 'yes' || !!h.result;
  const field = (label, key, type = 'text', extra = {}) => {
    const input = el('input', { type, value: h.lead[key] || '', 'aria-label': label, ...extra });
    input.addEventListener('change', () => { h.lead[key] = input.value.trim(); save(h); renderLeadsBadge(); if (R.tab === 'leads') renderLeads(); });
    return [el('label', { text: label }), input];
  };
  const addr = el('input', { type: 'text', value: h.address || h.approx || '', 'aria-label': 'Address' });
  addr.addEventListener('change', () => { h.address = addr.value.trim() || null; h.addrEdited = true; save(h); refreshHouseViews(); });
  const notes = el('textarea', { 'aria-label': 'Notes', text: h.notes || '' });
  notes.addEventListener('change', () => { h.notes = notes.value; save(h); });
  const parts = [];
  const stage = leadStage(h);

  // The dots: change this house's answer right here (or clear it after a mis-tap).
  const pick = async (o) => {
    if (o === 'clear') await clearDot(h); else await logOutcome(o, { house: h });
    if (S.houses.has(h.id)) openHouse(h);
  };
  const dotBtn = (o, label, cls) => el('button', {
    type: 'button', class: 'dot-pick-btn ' + cls, 'data-o': o, 'aria-pressed': String(o !== 'clear' && h.outcome === o),
    disabled: o === 'clear' && !isKnocked(h), onclick: () => pick(o),
  }, el('span', { class: 'dot-swatch', 'aria-hidden': 'true' }), el('span', { class: 'dot-label', text: label }));
  parts.push(el('div', { class: 'dot-pick', role: 'group', 'aria-label': 'This house\'s dot' },
    dotBtn('no_answer', 'No answer', 'd-no_answer'), dotBtn('no', 'No', 'd-no'), dotBtn('yes', 'Yes', 'd-yes'),
    dotBtn('nosolicit', 'No soliciting', 'd-nosolicit'), dotBtn('clear', 'Clear', 'd-clear')));

  if (isLead) {
    const garage = el('div', { class: 'chips' }, ['1-car', '2-car', '3-car', '4-car'].map((g) => el('button', {
      type: 'button', text: g, 'aria-pressed': String(h.lead.garage === g),
      onclick: (e) => { h.lead.garage = g; save(h); for (const b of e.target.parentNode.children) b.setAttribute('aria-pressed', String(b === e.target)); },
    })));
    parts.push(el('div', { class: 'group' }, el('h4', { text: 'Homeowner' }),
      ...field('Name', 'name'), ...field('Phone', 'phone', 'tel', { inputmode: 'tel' }), ...field('Email', 'email', 'email')));
    parts.push(el('div', { class: 'group' }, el('h4', { text: 'Garage' }),
      el('label', { text: 'Size' }), garage, ...field('Measurements', 'measure', 'text', { placeholder: 'e.g. 22 x 24 ft' })));
    parts.push(el('div', { class: 'group' }, el('h4', { text: 'Notes' }), notes));
    parts.push(el('div', { class: 'actions' },
      el('button', { class: 'btn primary', type: 'button', text: stage === 'to_send' ? 'Send to ' + (S.settings.scottName || 'Scott') : 'Send to ' + (S.settings.scottName || 'Scott') + ' again', onclick: () => sendLead(h) }),
      h.lead.phone ? el('a', { class: 'btn ghost', href: 'tel:' + h.lead.phone.replace(/[^\d+]/g, ''), text: 'Call ' + (h.lead.name || 'them') }) : null));
    parts.push(emailStatusEl(h));
    if (stage !== 'to_send') {
      const amount = el('input', { type: 'text', inputmode: 'decimal', placeholder: 'Job amount, e.g. 2400', value: h.result && h.result.amount ? String(h.result.amount) : '', 'aria-label': 'Job amount' });
      const setResult = async (status) => {
        h.result = { status, amount: status === 'sold' ? parseFloat(amount.value.replace(/[^\d.]/g, '')) || null : null, at: new Date().toISOString() };
        await save(h); refreshHouseViews(); closeSheet(); toast(status === 'sold' ? `Sold ${fmtMoney(h.result.amount)} · ${houseLabel(h)}` : `Not sold · ${houseLabel(h)}`);
      };
      parts.push(el('div', { class: 'group' }, el('h4', { text: 'Scott\'s answer' }),
        el('p', { class: 'note', text: h.result ? (h.result.status === 'sold' ? `Sold ${fmtMoney(h.result.amount)}` : 'Not sold') + ` · ${fmtAgo(h.result.at)}` : 'Scott marks this from the link in your text. You can also set it here.' }),
        el('label', { text: 'Job amount' }), amount,
        el('div', { class: 'row2', style: 'margin-top:10px' },
          el('button', { class: 'btn good', type: 'button', text: 'Sold', onclick: () => setResult('sold') }),
          el('button', { class: 'btn ghost', type: 'button', text: 'Not sold', onclick: () => setResult('not_sold') }))));
    }
  } else {
    parts.push(el('label', { text: 'Address' }), addr);
    if (h.outcome === 'no') {
      parts.push(el('div', { class: 'section' }, el('h4', { text: 'Why they said no' }),
        el('div', { class: 'chips' }, REASONS.map((r) => el('button', {
          type: 'button', text: r, 'aria-pressed': String(h.reason === r),
          onclick: async (e) => { h.reason = r; const k = lastKnock(h); if (k && k.o === 'no') k.reason = r; await save(h); for (const b of e.target.parentNode.children) b.setAttribute('aria-pressed', String(b === e.target)); renderBar(); },
        })))));
    }
    parts.push(el('div', { class: 'section' }, el('h4', { text: 'Notes' }), notes));
  }

  const hist = (h.knocks || []).slice().reverse().map((k) => el('div', { class: 'hist' },
    el('span', { class: 'dot', style: `background:${(OUTCOMES[k.o] || OUTCOMES.no_answer).color}` }),
    el('div', {}, el('strong', { text: `${(OUTCOMES[k.o] || OUTCOMES.no_answer).label} · ${new Date(k.t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}${k.src === 'voice' ? ' · heard' : ''}` }),
      k.was && k.was !== k.o && OUTCOMES[k.was] ? el('p', { class: 'muted', text: `Changed from ${OUTCOMES[k.was].label}` }) : null,
      k.summary ? el('p', { text: k.summary }) : null)));
  if (hist.length) parts.push(el('details', {}, el('summary', { text: `Knock history (${hist.length})` }), ...hist));

  parts.push(el('div', { class: 'actions' },
    el('button', { class: 'btn ghost', type: 'button', text: 'Show on map', onclick: () => { closeSheet(); switchTab('knock'); lockTo(h.id); stopFollow(); R.map.setView([h.lat, h.lng], 18); } }),
    el('button', { class: 'btn ghost', type: 'button', text: 'Directions (Google Maps)', onclick: () => openDirections(h) }),
    h.source === 'pin' ? el('button', { class: 'btn danger', type: 'button', text: 'Delete this pin', onclick: async () => {
      if (!(await confirmSheet('Delete this pin?', 'Its knocks go too.', 'Delete pin'))) return;
      await removeHouse(h.id); if (R.lock && R.lock.id === h.id) R.lock = null; updateCurrent(); refreshHouseViews();
    } }) : !isLead ? el('button', { class: 'btn ghost', type: 'button', text: 'Not a house (empty lot)', onclick: () => notAHouse(h) }) : null));

  const title = isLead && h.lead.name ? h.lead.name : houseLabel(h);
  const sub = isLead ? `${h.lead.name ? houseLabel(h) + ' · ' : ''}${STAGES.find((x) => x.id === stage).label}` : statusLine(h, fmtAgo);
  openSheet(title, sub, ...parts);
  R.sheetHouse = h.id;
}

function appBase() { return new URL('./', location.href).href; }

function scottLink(h) {
  return appBase() + 'scott.html#' + b64urlEncode({ v: 1, id: h.id, a: houseLabel(h), n: (h.lead && h.lead.name) || '', r: S.settings.repPhone || '', rn: S.settings.repName || '' });
}

function leadMessage(h) {
  const L_ = h.lead || {};
  const lines = [`New epoxy lead${S.settings.repName ? ' from ' + S.settings.repName : ''}`, ''];
  lines.push(`Name: ${L_.name || '-'}`, `Phone: ${L_.phone || '-'}`);
  if (L_.email) lines.push(`Email: ${L_.email}`);
  lines.push(`Address: ${houseLabel(h)}, Nampa, ID`);
  if (L_.garage) lines.push(`Garage: ${L_.garage}`);
  if (L_.measure) lines.push(`Measurements: ${L_.measure}`);
  if (h.notes) lines.push('', 'Notes:', h.notes);
  lines.push('', 'Tap to mark sold or not sold:', scottLink(h));
  return lines.join('\n');
}

const leadSubject = (h) => `Epoxy lead: ${h.lead && h.lead.name ? h.lead.name + ', ' : ''}${houseLabel(h)}`;

function sendLead(h) {
  const st = S.settings;
  if (!st.scottPhone && !st.scottEmail) {
    toast('Add Scott\'s phone or email in Settings first.', { action: 'Settings', onAction: openSettings, ms: 7000 });
    return;
  }
  const body = leadMessage(h);
  const subject = leadSubject(h);
  const mark = async () => { h.lead = h.lead || {}; h.lead.sentAt = new Date().toISOString(); await save(h); refreshHouseViews(); };
  if (emailOn()) {
    // Gmail is hooked up: the email goes by itself, and the text opens too if Scott has a mobile.
    h.lead = h.lead || {};
    h.lead.sentAt = new Date().toISOString();
    queueLeadEmail(h);
    refreshHouseViews();
    if (st.scottPhone) openExternal(smsLink(st.scottPhone, body));
    else { if (R.sheetHouse === h.id) openHouse(h); toast(`Emailing ${st.scottName || 'Scott'}…`); }
    return;
  }
  const viaText = () => { mark(); openExternal(smsLink(st.scottPhone, body)); };
  const viaMail = () => { mark(); openExternal(mailLink(st.scottEmail, subject, body)); };
  if (st.scottPhone && !st.scottEmail) return viaText();
  if (st.scottEmail && !st.scottPhone) return viaMail();
  openSheet('Send to ' + (st.scottName || 'Scott'), 'Your notes and measurements go with it, plus a link Scott taps to mark sold or not sold.',
    el('div', { class: 'actions' },
      el('button', { class: 'btn primary', type: 'button', text: 'Text', onclick: () => { closeSheet(); viaText(); } }),
      el('button', { class: 'btn ghost', type: 'button', text: 'Email', onclick: () => { closeSheet(); viaMail(); } })));
}

// ====================================================================
// Email to Scott, sent by itself from the rep's Gmail (see js/email.js). Emails wait in an
// outbox (saved on the phone) until they go, so no signal just means "later".
// ====================================================================
const emailOn = () => !!(S.settings.emailHook && S.settings.scottEmail);

function queueLeadEmail(h) {
  const st = S.settings;
  const item = { id: uid('mail-'), houseId: h.id, to: st.scottEmail, subject: leadSubject(h), body: leadMessage(h), queuedAt: new Date().toISOString() };
  S.ui.outbox = [...(S.ui.outbox || []), item];
  h.lead = h.lead || {};
  h.lead.email = { state: 'waiting', at: item.queuedAt, to: item.to };
  const sending = flushOutbox({ fresh: item.id }); // starts the request right away, before Messages opens
  saveUi(); save(h);
  return sending;
}

async function flushOutbox({ fresh = null, retry = false } = {}) {
  if (R.flushing) { R.flushAgain = true; return; }
  const st = S.settings;
  if (!st.emailHook || !(S.ui.outbox || []).length) return;
  R.flushing = true;
  try {
    for (const item of (S.ui.outbox || []).slice()) {
      if (item.failed && !retry && item.id !== fresh) continue; // a real error waits for "Try again"
      const h = S.houses.get(item.houseId);
      const setState = async (email) => { if (h) { h.lead = h.lead || {}; h.lead.email = email; await save(h); showEmailStatus(h); } };
      try {
        await postEmail(st.emailHook, { key: st.emailKey, id: item.id, to: item.to, subject: item.subject, body: item.body, name: st.repName ? `${st.repName} (Knock)` : 'Knock' });
        S.ui.outbox = (S.ui.outbox || []).filter((x) => x.id !== item.id);
        await saveUi();
        await setState({ state: 'sent', at: new Date().toISOString(), to: item.to });
        toast(`Emailed ${st.scottName || 'Scott'} · ${h ? houseLabel(h) : item.subject}`);
      } catch (e) {
        const offline = e instanceof OfflineError;
        item.failed = !offline; item.error = offline ? null : e.message;
        await saveUi();
        await setState({ state: offline ? 'waiting' : 'failed', at: item.queuedAt, to: item.to, error: item.error });
        if (item.id === fresh || retry) {
          toast(offline ? `No signal. The email to ${st.scottName || 'Scott'} sends by itself when you have signal.` : `Email to ${st.scottName || 'Scott'} didn't send: ${e.message}`, { ms: 8000 });
        }
        if (offline) break; // no signal: the rest wait too
      }
    }
  } finally {
    R.flushing = false;
  }
  if (R.flushAgain) { R.flushAgain = false; return flushOutbox(); }
}

function emailStatusEl(h) {
  const m = h.lead && h.lead.email;
  if (!m) return el('p', { id: 'lead-email-status', class: 'note hidden' });
  const who = S.settings.scottName || 'Scott';
  if (m.state === 'sent') return el('p', { id: 'lead-email-status', class: 'note email-ok', text: `✓ Emailed to ${who} (${m.to}) ${fmtAgo(m.at)}` });
  if (m.state === 'waiting') return el('p', { id: 'lead-email-status', class: 'note', text: `Email to ${who} is waiting for signal. It sends by itself.` });
  return el('div', { id: 'lead-email-status', class: 'email-failed' },
    el('p', { class: 'note', text: `Email to ${who} didn't send: ${m.error || 'unknown error'}` }),
    el('button', { class: 'btn ghost small', type: 'button', text: 'Try again', onclick: () => flushOutbox({ retry: true }) }));
}

function showEmailStatus(h) {
  const cur = $('#lead-email-status');
  if (cur && R.sheetHouse === h.id) cur.replaceWith(emailStatusEl(h));
  if (R.tab === 'leads') renderLeads();
}

function emailSection() {
  const st = S.settings;
  const who = st.scottName || 'Scott';
  const waiting = (S.ui.outbox || []).length;
  const on = !!st.emailHook;
  return el('div', { class: 'section' }, el('h4', { text: `Email leads to ${who}` }),
    el('p', { class: 'note', text: on
      ? (st.scottEmail ? `On. Every lead you send ${who} is also emailed to ${st.scottEmail} from your Gmail, by itself.` : `Your Gmail is hooked up. Add ${who}'s email above so leads go to him.`)
      : `Hook up your Gmail once, and every lead you send ${who} is also emailed to him by itself, from your Gmail. Free.` }),
    waiting ? el('p', { class: 'note', text: `${plural(waiting, 'email', 'emails')} waiting to send.` }) : null,
    el('div', { class: 'actions' }, on ? [
      el('button', { class: 'btn ghost', type: 'button', text: 'Send me a test email', onclick: () => connectEmail(st.emailHook) }),
      waiting ? el('button', { class: 'btn ghost', type: 'button', text: 'Send waiting emails now', onclick: () => flushOutbox({ retry: true }) }) : null,
      el('button', { class: 'btn ghost', type: 'button', text: 'Unhook Gmail', onclick: async () => { st.emailHook = ''; await saveSettings(); closeSheet(); toast('Gmail unhooked. Leads go by text or your mail app again.'); } }),
    ] : el('button', { class: 'btn primary', type: 'button', text: 'Hook up my Gmail', onclick: openEmailSetup })));
}

function openEmailSetup() {
  const st = S.settings;
  if (!st.emailKey) { st.emailKey = newKey(); saveSettings(); }
  const url = el('input', { type: 'url', id: 'email-hook-url', placeholder: 'https://script.google.com/macros/s/…/exec', value: st.emailHook || '', 'aria-label': 'Web app URL', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' });
  const code = el('textarea', { class: 'code', readonly: true, 'aria-label': 'The code', text: GMAIL_SCRIPT });
  const copy = async () => {
    try { await navigator.clipboard.writeText(GMAIL_SCRIPT); toast('Code copied. Now open Google Apps Script.'); }
    catch { code.closest('details').open = true; code.focus(); code.select(); toast('Copy the selected code.'); }
  };
  const step = (n, text, ...extra) => el('li', {}, el('span', { class: 'step-n', text: n }), el('div', { class: 'step-body' }, el('p', { text }), ...extra));
  openSheet('Hook up your Gmail', 'Once, about 2 minutes. Then every lead you send Scott is emailed to him from your Gmail, by itself.',
    el('ol', { class: 'steps' },
      step('1', 'Copy the code.', el('button', { class: 'btn primary small', type: 'button', text: 'Copy code', onclick: copy })),
      step('2', 'Open Google Apps Script, signed in with your Gmail. Select everything in the editor and paste over it.',
        el('button', { class: 'btn ghost small', type: 'button', text: 'Open Google Apps Script', onclick: () => openExternal('https://script.new', true) })),
      step('3', 'Tap Deploy, then New deployment. Tap the gear next to "Select type" and pick Web app. Set "Who has access" to Anyone, then tap Deploy.'),
      step('4', 'Tap Authorize access and pick your Gmail. Google warns the app isn\'t verified (it\'s your own script): tap Advanced, then "Go to Untitled project", then Allow.'),
      step('5', 'Copy the Web app URL (it ends in /exec), paste it here and tap Connect.', url,
        el('button', { class: 'btn primary', type: 'button', text: 'Connect and email me a test', onclick: () => connectEmail(url.value) }))),
    el('details', {}, el('summary', { text: 'See the code' }), code),
    el('p', { class: 'note', text: `Easier on a computer: open ${appBase()}email-setup.html there for steps 1 to 4, then paste the URL here. Only this phone's Knock can use your hookup.` }));
}

async function connectEmail(raw) {
  const u = cleanHookUrl(raw);
  if (!u) { toast('Paste the Web app URL. It starts with https://script.google.com and ends in /exec.', { ms: 7000 }); return false; }
  const st = S.settings;
  if (!st.emailKey) { st.emailKey = newKey(); await saveSettings(); }
  toast('Connecting to your Gmail…', { ms: 30000 });
  try {
    const j = await postEmail(u, { key: st.emailKey, test: true, name: 'Knock', subject: 'Knock is hooked up to your Gmail',
      body: `This is a test from Knock.

Leads you send ${st.scottName || 'Scott'} are now emailed to ${st.scottEmail || 'him (add his email in Knock Settings)'} from this Gmail, by themselves.` });
    st.emailHook = u;
    await saveSettings();
    closeSheet();
    toast(`Hooked up. A test email went to ${j.to}.${st.scottEmail ? '' : ' Add Scott\'s email in Settings.'}`, { ms: 8000 });
    flushOutbox({ retry: true });
    return true;
  } catch (e) {
    toast(e instanceof OfflineError ? 'Couldn\'t reach Google. Try again with signal.' : e.message, { ms: 9000 });
    return false;
  }
}

// Scott's result comes back as a link: …/#result=<code>
function handleHash() {
  const m = location.hash.match(/result=([A-Za-z0-9_-]+)/);
  if (!m) return;
  history.replaceState(null, '', location.pathname + location.search);
  if (!$('#sheet').classList.contains('hidden')) closeSheet();
  applyResultCode(m[1]);
}

async function applyResultCode(code) {
  let r;
  try { r = b64urlDecode(code); } catch { toast('That result link is damaged.'); return false; }
  const h = S.houses.get(r.id);
  const label = r.s === 'sold' ? `Sold ${fmtMoney(r.amt)}` : 'Not sold';
  if (!h) {
    const box = el('input', { type: 'text', value: code, readonly: true, 'aria-label': 'Result code' });
    openSheet(`${r.a || 'Lead'}: ${label}`, 'This lead isn\'t saved in this browser. If you use Knock from your home screen, open it there, go to Leads, tap Paste result, and paste this code.',
      box, el('div', { class: 'actions' }, el('button', { class: 'btn primary', type: 'button', text: 'Copy code', onclick: async () => { try { await navigator.clipboard.writeText(code); toast('Copied'); } catch { box.select(); } } })));
    return false;
  }
  h.result = { status: r.s === 'sold' ? 'sold' : 'not_sold', amount: r.amt ? Number(r.amt) : null, at: r.t || new Date().toISOString() };
  await save(h);
  refreshHouseViews();
  toast(`${houseLabel(h)}: ${label}`, { ms: 7000 });
  return true;
}

function openPasteResult() {
  const ta = el('textarea', { 'aria-label': 'Paste Scott\'s message or code', placeholder: 'Paste Scott\'s text here' });
  openSheet('Paste result from Scott', 'Paste the whole message or just the code.', ta,
    el('div', { class: 'actions' }, el('button', { class: 'btn primary', type: 'button', text: 'Record result', onclick: async () => {
      const m = ta.value.match(/result=([A-Za-z0-9_-]+)/) || ta.value.trim().match(/^([A-Za-z0-9_-]{12,})$/);
      if (!m) { toast('No result code found in that text.'); return; }
      if (await applyResultCode(m[1])) closeSheet();
    } })));
}

// ====================================================================
// Stats (Phase 5)
// ====================================================================
function renderStats() {
  const root = $('#stats-body');
  const all = [...S.houses.values()];
  const st = computeStats(all, [...S.zones.values()], { from: rangeStart(S.ui.statsRange), now: new Date(), lat: NAMPA.lat, lng: NAMPA.lng });
  const width = Math.max(260, Math.min(560, ($('#view-stats').clientWidth || 360) - 32 - 32));
  const out = [];

  out.push(el('div', { class: 'segmented stats-range', role: 'tablist', 'aria-label': 'Time period' }, RANGES.map((r) => el('button', {
    type: 'button', role: 'tab', text: r.label, 'aria-selected': String(S.ui.statsRange === r.id),
    onclick: () => { S.ui.statsRange = r.id; saveUi(); renderStats(); },
  }))));

  if (!st.knocks) {
    out.push(el('div', { class: 'card empty' }, el('strong', { text: 'No doors yet' }), 'Knock a few and your numbers show up here.'));
    root.replaceChildren(...out);
    return;
  }

  // 1. How your doors turned out
  out.push(el('div', { class: 'card' },
    el('h2', { text: 'Your doors' }),
    el('p', { class: 'lede' }, 'You knocked ', el('b', { text: plural(st.knocks, 'door', 'doors') }), '. ', el('b', { text: st.opens.toLocaleString() }), ' answered and ', el('b', { text: st.yeses.toLocaleString() }), ' said yes.'),
    st.signs ? el('p', { class: 'note', text: `Plus ${plural(st.signs, 'no-soliciting sign', 'no-soliciting signs')} skipped (black dots, not counted as doors).` }) : null,
    donut([
      { label: 'No answer', value: st.noAnswers, color: OUTCOMES.no_answer.color },
      { label: 'No', value: st.nos, color: OUTCOMES.no.color },
      { label: 'Yes', value: st.yeses, color: OUTCOMES.yes.color },
    ], { centerValue: st.knocks.toLocaleString(), centerLabel: st.knocks === 1 ? 'door' : 'doors', caption: 'How your doors turned out' }),
    formula(st)));

  // 2. Doors to yeses, yeses to sales
  out.push(el('div', { class: 'card' },
    el('h2', { text: 'Your conversion' }),
    el('p', { class: 'lede', text: 'How many doors turn into a yes, and how many yeses Scott sells.' }),
    el('div', { class: 'rings two' },
      ring(st.knocks ? st.yeses / st.knocks : null, { label: 'Doors → yes', detail: `${st.yeses} of ${st.knocks} doors` }),
      ring(st.yeses ? st.closes / st.yeses : null, { label: 'Yes → sold', detail: `${st.closes} of ${st.yeses} yeses` }))));

  // 3. Pace and money
  const tile = (value, label) => el('div', { class: 'tile' }, el('b', { text: value }), el('span', { text: label }));
  out.push(el('div', { class: 'card' },
    el('h2', { text: 'Pace' }),
    el('p', { class: 'lede', text: `Over ${plural(st.sessions, 'session', 'sessions')} of knocking.` }),
    el('div', { class: 'tiles' },
      tile(st.doorsPerHour ? Math.round(st.doorsPerHour).toString() : '–', 'doors an hour'),
      tile(st.doorsPerYes ? Math.round(st.doorsPerYes).toString() : '–', 'doors per yes'),
      tile(st.revenue ? fmtMoney(st.revenue) : '$0', `sold (${plural(st.closes, 'job', 'jobs')})`))));

  // 4. When people answer
  if (st.hours.length) {
    const bestIdx = st.bestHour ? st.hours.findIndex((h) => h.key === st.bestHour.key) : -1;
    const darkLine = st.dark.knocks >= 5 && st.day.knocks >= 5
      ? el('p', { class: 'insight' }, 'After dark, ', el('b', { text: fmtPct(st.dark.rate) }), ' answered, vs ', el('b', { text: fmtPct(st.day.rate) }), ' in daylight.')
      : null;
    out.push(el('div', { class: 'card' },
      el('h2', { text: 'When people answer' }),
      st.bestHour
        ? el('p', { class: 'lede' }, 'Your best hour is ', el('b', { text: hourRange(st.bestHour.key) }), `: ${fmtPct(st.bestHour.rate)} of doors answered.`)
        : el('p', { class: 'lede', text: 'Knock at a few different times to see your best hour.' }),
      hourBars(st.hours.map((h) => ({ label: h.label, rate: h.rate, n: h.knocks, detail: hourRange(h.key) })), bestIdx, { width, caption: 'Share of doors answered by hour' }),
      darkLine));
  }

  // 5. Why people say no
  if (st.reasons.length) {
    const top = st.reasons.filter((r) => r.label !== 'Not tagged').slice(0, 5);
    if (top.length) {
      out.push(el('div', { class: 'card' },
        el('h2', { text: 'Why people say no' }),
        el('p', { class: 'lede', text: `Top reasons from ${plural(st.nos, 'no', 'nos')}.` }),
        barList(top.map((r) => ({ label: r.label, value: r.n, display: String(r.n) })), { caption: 'Reasons for no', valueHead: 'Nos' })));
    }
  }

  root.replaceChildren(...out);
}

/** "Every 1,000 doors -> 670 answer -> 140 say yes -> 23 sold", at your own rates. */
/** A calculator: "If I knock [1,000] doors → about 33 yeses → about 10 sold", at your own rates. */
function formula(st) {
  const yesPerDoor = st.knocks ? st.yeses / st.knocks : 0;
  const soldPerYes = st.yeses ? st.closes / st.yeses : 0;
  const pace = st.doorsPerHour || 0; // doors an hour, walking included
  const n = (x) => (x >= 10 ? Math.round(x).toLocaleString() : x >= 1 ? String(Math.round(x * 10) / 10) : x > 0 ? '<1' : '0');
  const per = (x) => (x >= 10 ? Math.round(x).toLocaleString() : String(Math.round(x * 10) / 10));
  const doorsIn = el('input', { type: 'text', inputmode: 'numeric', 'aria-label': 'Doors you knock', value: (S.ui.formulaDoors || 1000).toLocaleString() });
  const yesOut = el('b'), soldOut = el('b'), timeOut = el('b'), timeSub = el('span');
  const update = () => {
    const doors = parseInt(doorsIn.value.replace(/[^\d]/g, ''), 10) || 0;
    const yes = doors * yesPerDoor;
    yesOut.textContent = n(yes);
    soldOut.textContent = n(yes * soldPerYes);
    if (pace) {
      timeOut.textContent = fmtHours(doors / pace);
      timeSub.textContent = `to knock ${doors.toLocaleString()} ${doors === 1 ? 'door' : 'doors'}, at ${Math.round(pace)} doors an hour`;
    }
    return doors;
  };
  doorsIn.addEventListener('input', update);
  doorsIn.addEventListener('change', () => { const d = update(); if (d) { S.ui.formulaDoors = d; saveUi(); doorsIn.value = d.toLocaleString(); } });
  doorsIn.addEventListener('focus', () => doorsIn.select());
  update();
  const lines = [];
  if (yesPerDoor && soldPerYes) {
    const doorsPerSale = 1 / (yesPerDoor * soldPerYes);
    lines.push(`One sale every ${per(doorsPerSale)} doors${pace ? ` (${fmtHours(doorsPerSale / pace)})` : ''}.`, `One sale every ${per(1 / soldPerYes)} yeses.`);
  } else if (yesPerDoor) lines.push(`One yes every ${per(1 / yesPerDoor)} doors.`, 'Once Scott sells a job, this shows how many yeses make a sale.');
  else lines.push('Get a few yeses and this fills in.');
  let clock = null;
  if (pace) {
    clock = el('span', { class: 'ftime-ico', 'aria-hidden': 'true' });
    clock.innerHTML = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 7.5V12l3 2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }
  return el('div', { class: 'formula', role: 'group', 'aria-label': 'Your formula' },
    el('p', { class: 'formula-title', text: 'Your formula · tap the doors to change it' }),
    el('div', { class: 'formula-row' },
      el('label', { class: 'fstep' }, doorsIn, el('span', { text: 'doors' })),
      el('span', { class: 'farrow', 'aria-hidden': 'true', text: '→' }),
      el('div', { class: 'fstep' }, yesOut, el('span', { text: 'yeses' })),
      el('span', { class: 'farrow', 'aria-hidden': 'true', text: '→' }),
      el('div', { class: 'fstep' }, soldOut, el('span', { text: 'sold' }))),
    pace ? el('div', { class: 'formula-time' }, clock, el('div', {}, timeOut, timeSub)) : null,
    el('p', { class: 'formula-note', text: lines.join(' ') }));
}

/** 0.4 → "24 min", 2.3 → "2½ hours", 58.8 → "59 hours". */
function fmtHours(h) {
  if (!(h > 0)) return '0 hours';
  if (h * 60 < 59.5) return `${Math.max(1, Math.round(h * 60))} min`;
  const r = h < 10 ? Math.round(h * 2) / 2 : Math.round(h);
  const whole = Math.floor(r);
  return `${whole.toLocaleString()}${r > whole ? '½' : ''} ${r === 1 ? 'hour' : 'hours'}`;
}

function hourRange(h) {
  const f = (x) => { const s = x % 12 === 0 ? 12 : x % 12; return s + (x < 12 || x === 24 ? ' am' : ' pm'); };
  return `${f(h)}–${f(h + 1)}`;
}

// ====================================================================
// Settings, backup, import
// ====================================================================
function openSettings() {
  const st = S.settings;
  const text = (label, key, type = 'text', extra = {}) => {
    const i = el('input', { type, value: st[key] ?? '', 'aria-label': label, ...extra });
    i.addEventListener('change', () => { st[key] = type === 'number' ? Math.max(1, parseInt(i.value, 10) || DEFAULT_NUM[key]) : i.value.trim(); saveSettings(); renderBar(); });
    return [el('label', { text: label }), i];
  };
  const check = (label, key, onChange) => {
    const i = el('input', { type: 'checkbox', checked: !!st[key] });
    i.addEventListener('change', () => { st[key] = i.checked; saveSettings(); onChange && onChange(i.checked); });
    return el('label', { class: 'check' }, i, label);
  };
  const choice = (label, key, options, note) => {
    const wrap = el('div', { class: 'segmented', role: 'group', 'aria-label': label });
    const draw = () => { for (const b of wrap.children) b.setAttribute('aria-selected', String(b.dataset.v === st[key])); };
    for (const [v, t] of options) wrap.append(el('button', { type: 'button', text: t, 'data-v': v, onclick: () => { st[key] = v; saveSettings(); draw(); } }));
    draw();
    return [el('label', { text: label }), wrap, note ? el('p', { class: 'note', text: note }) : null];
  };
  const fileBtn = (label, accept, handler) => el('button', { class: 'btn ghost', type: 'button', text: label, onclick: () => pickFile(accept, handler) });

  openSheet('Settings', null,
    el('div', { class: 'section first' }, el('h4', { text: 'You' }), ...text('Your name', 'repName'), ...text('Your mobile (for Scott\'s replies)', 'repPhone', 'tel')),
    el('div', { class: 'section' }, el('h4', { text: 'Scott' }), ...text('Name', 'scottName'), ...text('Mobile', 'scottPhone', 'tel'), ...text('Email', 'scottEmail', 'email')),
    emailSection(),
    el('div', { class: 'section' }, el('h4', { text: 'Knocking' }),
      el('label', { text: 'City you knock in' }), cityRow(),
      ...choice('Open Google Maps on Next', 'mapsOnNext', [['never', 'Never'], ['far', 'When far'], ['always', 'Every house']],
        '"When far": only when the next house is over ¼ mile away (driving directions past ½ mile). Next door, the line on the map shows the way. A Directions button shows by the address when a house is over 500 ft away.'),
      ...text('Try no-answers again after (days)', 'yellowDays', 'number'), ...text('Try old nos again after (days)', 'redDays', 'number')),
    el('div', { class: 'section' }, el('h4', { text: 'Voice keywords' }),
      el('p', { class: 'note', text: 'Say these on their own. Knock never speaks out loud and keeps no audio, only the words it heard.' }),
      ...text('Stop recording', 'kwNext'), ...text('Mark no answer', 'kwNoAnswer'), ...text('Drop a pin', 'kwDrop'),
      ...text('Force yes', 'kwYes'), ...text('Force no', 'kwNo')),
    practiceSection(),
    el('div', { class: 'section' }, el('h4', { text: window.__knockPractice ? 'Practice data' : 'Your data' }),
      el('p', { class: 'note', text: `${S.houses.size.toLocaleString()} houses, ${[...S.houses.values()].reduce((n, h) => n + (h.knocks ? h.knocks.length : 0), 0).toLocaleString()} knocks, saved on this phone.${st.lastBackup ? ' Last backup ' + fmtAgo(st.lastBackup) + '.' : ' No backup yet.'}` }),
      el('div', { class: 'actions' },
        el('button', { class: 'btn primary', type: 'button', text: 'Back up (save a file)', onclick: backup }),
        el('button', { class: 'btn ghost', type: 'button', text: 'Export spreadsheet (CSV)', onclick: exportCsv }),
        fileBtn('Restore a backup', '.json,application/json', restoreBackup),
        fileBtn('Import county houses (GeoJSON or zipped shapefile)', '.geojson,.json,.zip', importCounty),
        el('button', { class: 'btn danger', type: 'button', text: 'Delete everything', onclick: deleteEverything }))),
    el('p', { class: 'note', id: 'app-version', text: `Knock version ${APP_VERSION}. Map and houses © OpenStreetMap contributors. Addresses: City of Nampa and Ada County. Satellite photos: USGS / USDA NAIP. Free and open data.` }));
}

const DEFAULT_NUM = { yellowDays: 14, redDays: 180 };

// ====================================================================
// Practice mode: the real app on a pretend neighbourhood. Its data lives in its own
// database (see store.js), and switching in or out reloads the app.
// ====================================================================
function practiceSection() {
  if (window.__knockDemo && !window.__knockPractice) return null; // the stand-alone demo has its own controls
  if (window.__knockPractice) {
    return el('div', { class: 'section' }, el('h4', { text: 'Practice mode' }),
      el('p', { class: 'note', text: 'You\'re on a pretend neighbourhood. Your real doors, leads and stats are safe and come back when you leave.' }),
      el('div', { class: 'actions' }, el('button', { class: 'btn primary', type: 'button', text: 'Leave practice mode', onclick: leavePractice })));
  }
  return el('div', { class: 'section' }, el('h4', { text: 'Practice' }),
    el('p', { class: 'note', text: 'Try everything on a pretend neighbourhood before you go out. Nothing touches your real doors.' }),
    el('div', { class: 'actions' }, el('button', { class: 'btn ghost', type: 'button', text: 'Practise on a pretend neighbourhood', onclick: () => openPractice() })));
}

function openPractice() {
  openSheet('Practice mode', 'The real app on a pretend neighbourhood with two weeks of made-up knocking. Everything works: tap doors, Next, leads, Scott, stats and timed runs.',
    el('ul', { class: 'plain-list' },
      el('li', { text: 'You walk by tapping Next. Your phone\'s GPS isn\'t used.' }),
      el('li', { text: 'Google Maps, texts to Scott and his reply are pretend, so nothing goes out.' }),
      el('li', { text: 'Your real doors, leads and stats are kept separately and come back when you leave.' })),
    el('div', { class: 'actions' },
      el('button', { class: 'btn primary', type: 'button', text: 'Start practice', onclick: enterPractice }),
      el('button', { class: 'btn ghost', type: 'button', text: 'Not now', onclick: closeSheet })));
}

function enterPractice() {
  try { localStorage.setItem('knock-practice', '1'); } catch {
    toast('Practice mode needs this browser to allow saving. On iPhone, use Safari, not a private tab.', { ms: 7000 });
    return;
  }
  if (R.voice && R.voice.want) toggleVoice();
  location.reload();
}

function leavePractice() {
  try { localStorage.removeItem('knock-practice'); } catch { /* storage blocked: practice could not have started */ }
  if (R.voice && R.voice.want) toggleVoice();
  location.reload();
}

function pickFile(accept, handler) {
  const input = $('#file-input');
  input.value = '';
  input.accept = accept;
  input.onchange = () => { const f = input.files && input.files[0]; if (f) handler(f); };
  input.click();
}

async function saveFile(name, type, text) {
  const blob = new Blob([text], { type });
  try {
    const file = new File([blob], name, { type });
    if (navigator.canShare && navigator.canShare({ files: [file] }) && /Android|iPhone|iPad/.test(navigator.userAgent)) {
      await navigator.share({ files: [file], title: name });
      return true;
    }
  } catch (e) { if (e.name === 'AbortError') return false; }
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  return true;
}

async function backup() {
  const day = new Date().toISOString().slice(0, 10);
  if (await saveFile(`knock-backup-${day}.json`, 'application/json', JSON.stringify(exportData()))) {
    S.settings.lastBackup = new Date().toISOString();
    saveSettings();
    toast('Backup saved');
  }
}

async function exportCsv() {
  const head = ['address', 'lat', 'lng', 'zone', 'outcome', 'last_knock', 'knocks', 'reason_for_no', 'new_owner', 'sale_date', 'parcel_id', 'name', 'phone', 'email', 'garage', 'measurements', 'result', 'amount', 'notes'];
  const rows = [head.join(',')];
  for (const h of S.houses.values()) {
    if (!isKnocked(h) && !h.lead) continue;
    const L_ = h.lead || {};
    rows.push([houseLabel(h), h.lat, h.lng, S.zones.get(h.zoneId)?.name || '', h.outcome ? OUTCOMES[h.outcome].label : '', lastKnock(h)?.t || '', (h.knocks || []).length,
      h.reason || '', isNewOwner(h) ? 'yes' : '', h.saleDate || '', h.parcelId || '',
      L_.name || '', L_.phone || '', L_.email || '', L_.garage || '', L_.measure || '', h.result ? h.result.status : '', h.result?.amount || '', h.notes || ''].map(csvCell).join(','));
  }
  await saveFile(`knock-${new Date().toISOString().slice(0, 10)}.csv`, 'text/csv', rows.join('\n'));
}

async function restoreBackup(file) {
  try {
    const data = JSON.parse(await file.text());
    if (!(await confirmSheet('Replace everything with this backup?', `It has ${data.houses?.length ?? 0} houses from ${data.exportedAt ? new Date(data.exportedAt).toLocaleDateString() : 'an unknown date'}. What's on the phone now will be replaced.`, 'Restore backup'))) return;
    await importData(data);
    R.current = null; R.lock = null;
    renderAll();
    fitInitial();
    toast('Backup restored');
  } catch (e) {
    toast(e.message || 'That file could not be read.', { ms: 6000 });
  }
}

function loadScript(src) {
  return new Promise((res, rej) => { const s = el('script', { src }); s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src)); document.head.append(s); });
}

async function importCounty(file) {
  toast(`Reading ${file.name}…`, { ms: 120000 });
  try {
    let geo;
    if (/\.zip$/i.test(file.name)) {
      if (!window.shp) await loadScript('vendor/shp.min.js');
      geo = await window.shp(await file.arrayBuffer());
    } else {
      geo = JSON.parse(await file.text());
    }
    const features = toFeatures(geo);
    hideToast();
    if (!features.length) { toast('No map features found in that file.'); return; }
    openMapping(features);
  } catch (e) {
    console.error(e);
    toast('Could not read that file. Use GeoJSON, or a .zip with the .shp, .dbf and .prj files.', { ms: 8000 });
  }
}

function openMapping(features) {
  const keys = collectKeys(features);
  const guess = guessMapping(keys);
  const samples = sampleValues(features, keys);
  const sel = (label, key) => {
    const s = el('select', { 'aria-label': label },
      el('option', { value: '', text: '(none)' }),
      keys.map((k) => el('option', { value: k, text: samples[k] ? `${k} — e.g. ${samples[k]}` : k, selected: guess[key] === k })));
    return [el('label', { text: label }), s];
  };
  const [lf, full] = sel('Full address', 'full');
  const [ln, num] = sel('…or house number', 'num');
  const [ls, street] = sel('…and street name', 'street');
  const [lp, parcel] = sel('Parcel ID', 'parcel');
  const [ld, sale] = sel('Sale date (for the new-owner star)', 'sale');
  const needAddr = el('input', { type: 'checkbox', checked: true });
  const onlyZones = el('input', { type: 'checkbox', checked: S.zones.size > 0, disabled: !S.zones.size });
  openSheet(`Import ${features.length.toLocaleString()} features`, 'Check which columns hold what. Knocks already on the map are kept.',
    lf, full, ln, num, ls, street, lp, parcel, ld, sale,
    el('label', { class: 'check' }, needAddr, 'Skip parcels with no address'),
    el('label', { class: 'check' }, onlyZones, 'Only keep houses inside my zones'),
    el('div', { class: 'actions' }, el('button', { class: 'btn primary', type: 'button', text: 'Import', onclick: async () => {
      const mapping = { full: full.value, num: num.value, street: street.value, parcel: parcel.value, sale: sale.value };
      const keep = onlyZones.checked ? (lat, lng) => !!zoneAt(lat, lng) : null;
      const { houses, badCoords } = featuresToHouses(features, mapping, { requireAddress: needAddr.checked, keep });
      if (!houses.length) {
        toast(badCoords ? 'The file\'s coordinates aren\'t latitude/longitude. Re-export as GeoJSON (WGS84), or include the .prj file in the zip.' : 'Nothing to import with those settings.', { ms: 9000 });
        return;
      }
      const { add, update } = mergeImported(houses, [...S.houses.values()], grid);
      for (const h of add) { h.knocks = []; h.outcome = null; const z = zoneAt(h.lat, h.lng); h.zoneId = z ? z.id : null; }
      await putHouses([...add, ...update]);
      closeSheet();
      refreshHouseViews();
      toast(`Imported ${plural(add.length, 'new house', 'new houses')} and updated ${update.length.toLocaleString()}.`, { ms: 7000 });
    } })));
}

async function deleteEverything() {
  if (!(await confirmSheet('Delete everything?', 'Every house, knock, lead and zone on this phone goes. Back up first if you might want it.', 'Delete everything'))) return;
  await wipeAll();
  R.current = null; R.lock = null; R.seg = null;
  renderAll();
  toast('Everything deleted');
}

// ====================================================================
// Tabs, sheets, toasts
// ====================================================================
function switchTab(tab) {
  R.tab = tab;
  document.body.dataset.tab = tab;
  for (const v of document.querySelectorAll('.view')) v.classList.toggle('active', v.id === 'view-' + tab);
  for (const t of document.querySelectorAll('.tab')) { const on = t.dataset.tab === tab; t.classList.toggle('active', on); t.setAttribute('aria-current', on ? 'page' : 'false'); }
  if (tab === 'knock') { R.map.invalidateSize(); renderBar(); }
  if (tab === 'leads') renderLeads();
  if (tab === 'stats') renderStats();
}

function openSheet(title, sub, ...content) {
  R.sheetHouse = null;
  const s = $('#sheet');
  s.replaceChildren(...[
    el('div', { class: 'sheet-head' }, el('h3', { id: 'sheet-title', text: title }), el('button', { class: 'sheet-close', type: 'button', 'aria-label': 'Close', text: '✕', onclick: closeSheet })),
    sub ? el('p', { class: 'sheet-sub', text: sub }) : null,
    ...content].filter((x) => x != null && x !== false));
  s.classList.remove('hidden');
  $('#backdrop').classList.remove('hidden');
  s.scrollTop = 0;
}

function closeSheet() {
  R.sheetHouse = null;
  $('#sheet').classList.add('hidden');
  $('#backdrop').classList.add('hidden');
  const cb = R.onSheetClose; R.onSheetClose = null;
  if (cb) cb();
}

function confirmSheet(title, text, okLabel) {
  return new Promise((resolve) => {
    let answered = false;
    openSheet(title, text, el('div', { class: 'actions' },
      el('button', { class: 'btn danger', type: 'button', text: okLabel, onclick: () => { answered = true; closeSheet(); resolve(true); } }),
      el('button', { class: 'btn ghost', type: 'button', text: 'Cancel', onclick: () => { closeSheet(); } })));
    R.onSheetClose = () => { if (!answered) resolve(false); };
  });
}

function toast(msg, { action, onAction, ms = 5000 } = {}) {
  const t = $('#toast');
  clearTimeout(R.toastTimer);
  t.replaceChildren(el('span', { class: 'toast-msg', text: msg }));
  if (action) t.append(el('button', { type: 'button', text: action, onclick: () => { hideToast(); onAction(); } }));
  t.classList.remove('hidden');
  R.toastTimer = setTimeout(hideToast, ms);
}
function hideToast() { $('#toast').classList.add('hidden'); }

// ====================================================================
// Wiring
// ====================================================================
function bindUI() {
  for (const b of document.querySelectorAll('#outcomes button')) {
    b.addEventListener('click', () => {
      const now = Date.now();
      if (now - R.lastTap < 350) return; // ignore accidental double taps
      R.lastTap = now;
      logOutcome(b.dataset.o);
    });
  }
  $('#next').addEventListener('click', goNext);
  $('#drop-pin').addEventListener('click', dropPin);
  $('#start-zone').addEventListener('click', () => (needCity() ? openCityPicker() : startNeighborhoods()));
  for (const b of document.querySelectorAll('#quick-start button, #run-quick button')) {
    b.addEventListener('click', () => (b.dataset.min === 'other' ? openRunPicker() : quickStart(Number(b.dataset.min))));
  }
  $('#start-draw').addEventListener('click', startDraw);
  $('#practice-start').addEventListener('click', () => openPractice());
  $('#practice-leave').addEventListener('click', () => leavePractice());
  $('#house-address').addEventListener('click', () => { const h = currentHouse(); if (h) openHouse(h); });
  $('#directions').addEventListener('click', () => { const h = currentHouse(); if (h) openDirections(h); });
  $('#zone-chip').addEventListener('click', openZones);
  $('#filter-chip').addEventListener('click', () => setFilter('all'));
  $('#gear').addEventListener('click', openSettings);
  $('#filter-btn').addEventListener('click', openFilters);
  $('#run-pill').addEventListener('click', () => openRunSheet(false));
  $('#clear-dot').addEventListener('click', () => { const now = Date.now(); if (now - R.lastTap < 350) return; R.lastTap = now; clearDot(currentHouse()); });
  $('#mic').addEventListener('click', toggleVoice);
  if ($('#basemap')) $('#basemap').addEventListener('click', () => {
    const sat = S.ui.basemap !== 'satellite';
    setBasemap(sat ? 'satellite' : 'street');
    toast(sat ? 'Satellite photos (free, from the USGS). They need signal.' : 'Street map', { ms: 2500 });
  });
  $('#locate').addEventListener('click', () => {
    R.follow = true; renderLocate();
    if (R.pos) R.map.setView([R.pos.lat, R.pos.lng], Math.max(R.map.getZoom(), 17));
    else toast('Waiting for GPS…');
  });
  $('#draw-undo').addEventListener('click', () => { if (R.drawing) { R.drawing.pts.pop(); renderDraw(); } });
  $('#draw-cancel').addEventListener('click', endDraw);
  $('#draw-done').addEventListener('click', finishDraw);
  $('#paste-result').addEventListener('click', openPasteResult);
  $('#backdrop').addEventListener('click', closeSheet);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#sheet').classList.contains('hidden')) closeSheet(); });
  for (const t of document.querySelectorAll('.tab')) t.addEventListener('click', () => switchTab(t.dataset.tab));
  window.addEventListener('resize', () => { if (R.tab === 'stats') renderStats(); });
}

// Hooks for automated tests, the demo and troubleshooting.
window.__knock = {
  S, R, grid, setPos, inCity, setCity, openCityPicker, loadAround, startNeighborhoods, startClosest, quickStart, tripAhead, migrateSettings, hear: onHeard, goNext, nextCandidate, checkRun, startRun, logOutcome, clearDot, onHouseTap, dropPin, createZone, loadZoneHouses, applyResultCode,
  sendLead, flushOutbox, connectEmail, openEmailSetup,
  renderAll, closeSegment, toggleVoice, openHouse, leadMessage,
  api: { putHouses, putZone, saveUi, saveSettings, wipeAll, assignZones, fitInitial, switchTab, toast, openSheet, closeSheet, el, refreshPitch, leavePractice },
};
window.__knock.ready = init();
