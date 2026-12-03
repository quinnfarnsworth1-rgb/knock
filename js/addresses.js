// Official address points: every address the city or county has given out, read live from their
// public map servers (free, no key). They add the houses OpenStreetMap hasn't mapped yet (new
// subdivisions) and give a house number to map buildings that have none.
import { Grid, inRing, round6 } from './geo.js';

const title = (s) => String(s || '').toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
const clean = (s) => String(s || '').trim();

// Apartments, suites, mobile-home spaces: not houses with a garage, so they're left out
// (the map already leaves apartment buildings out).
const UNIT = /\s(?:apt|unit|ste|suite|spc|space|trlr|bldg|lot|#)\.?\s*#?[\w-]+$/i;

export const ADDRESS_SOURCES = [
  {
    id: 'nampa',
    name: 'City of Nampa',
    // The City of Nampa's "Nampa Information" map, layer 35 "Address Points" (Nampa and its impact area).
    url: 'https://utility.arcgis.com/usrsvcs/servers/2cb0c34984644eb19ebeb3f8a17b7dc9/rest/services/Public/CityInformation_Public/MapServer/35',
    where: '1=1',
    fields: 'SiteAddres',
    bbox: { s: 43.505, w: -116.68, n: 43.68, e: -116.47 },
    address(a) {
      const s = clean(a.SiteAddres).replace(/\s+/g, ' ');
      return /^\d/.test(s) && !UNIT.test(s) ? s : null;
    },
  },
  {
    id: 'ada',
    name: 'Ada County',
    // Ada County's Address Points (public domain, updated weekly). Covers Star, Eagle, Meridian, Kuna, Boise.
    url: 'https://services2.arcgis.com/dgGjZc6xAH5m5JyP/arcgis/rest/services/Address_Points/FeatureServer/21',
    where: "Status='Active'",
    fields: 'AddNum,AddSfx,StPreDir,StName,StSuffix,StPostDir,PrUnitID',
    bbox: { s: 42.99, w: -116.53, n: 43.81, e: -115.96 },
    address(a) {
      if (!a.AddNum || clean(a.PrUnitID)) return null;
      const num = String(a.AddNum) + (clean(a.AddSfx) ? ' ' + clean(a.AddSfx) : '');
      const parts = [num, clean(a.StPreDir).toUpperCase(), title(clean(a.StName)), title(clean(a.StSuffix)), clean(a.StPostDir).toUpperCase()];
      return parts.filter(Boolean).join(' ');
    },
  },
];

const overlaps = (a, b) => a.s <= b.n && a.n >= b.s && a.w <= b.e && a.e >= b.w;

/** The sources that cover a box (none outside Nampa and Ada County). */
export const sourcesFor = (box) => ADDRESS_SOURCES.filter((s) => overlaps(s.bbox, box));

export function addressQueryUrl(src, b, offset = 0) {
  const q = new URLSearchParams({
    where: src.where,
    geometry: [b.w, b.s, b.e, b.n].join(','),
    geometryType: 'esriGeometryEnvelope',
    inSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
    outFields: src.fields,
    returnGeometry: 'true',
    outSR: '4326',
    geometryPrecision: '6',
    orderByFields: 'OBJECTID',
    resultOffset: String(offset),
    resultRecordCount: '2000',
    f: 'json',
  });
  return `${src.url}/query?${q}`;
}

async function fetchSource(src, box, fetchImpl, timeoutMs) {
  const out = [];
  for (let page = 0, offset = 0; page < 8; page++) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl && setTimeout(() => ctrl.abort(), timeoutMs);
    let json;
    try {
      const res = await fetchImpl(addressQueryUrl(src, box, offset), ctrl ? { signal: ctrl.signal } : {});
      if (!res.ok) throw new Error(`${src.name} addresses: ${res.status}`);
      json = await res.json();
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (json.error) throw new Error(`${src.name} addresses: ${json.error.message || json.error.code}`);
    const feats = json.features || [];
    for (const f of feats) {
      const g = f.geometry;
      if (!g || !Number.isFinite(g.x) || !Number.isFinite(g.y)) continue;
      const address = src.address(f.attributes || {});
      if (address) out.push({ lat: round6(g.y), lng: round6(g.x), address, src: src.id });
    }
    if (!json.exceededTransferLimit || !feats.length) break;
    offset += feats.length;
  }
  return out;
}

/**
 * Address points inside a box, from every source that covers it. Resolves to null when no
 * source covers the box, and rejects only when every source failed.
 */
export async function fetchAddressPoints(box, { fetchImpl = (...a) => fetch(...a), timeoutMs = 25000 } = {}) {
  const srcs = sourcesFor(box);
  if (!srcs.length) return null;
  const res = await Promise.allSettled(srcs.map((s) => fetchSource(s, box, fetchImpl, timeoutMs)));
  const ok = res.filter((r) => r.status === 'fulfilled');
  if (!ok.length) throw res[0].reason;
  return ok.flatMap((r) => r.value);
}

// "123 North Main Street" and "123 N Main St" are the same address.
const WORDS = {
  north: 'n', south: 's', east: 'e', west: 'w', northeast: 'ne', northwest: 'nw', southeast: 'se', southwest: 'sw',
  street: 'st', avenue: 'ave', av: 'ave', drive: 'dr', lane: 'ln', road: 'rd', court: 'ct', place: 'pl', circle: 'cir',
  boulevard: 'blvd', parkway: 'pkwy', trail: 'trl', terrace: 'ter', highway: 'hwy', square: 'sq', crossing: 'xing',
};
export function addressKey(a) {
  return String(a || '').toLowerCase().replace(/[.,]/g, ' ').split(/\s+/).filter(Boolean).map((w) => WORDS[w] || w).join(' ');
}

/**
 * Put the official addresses together with the map's houses. Returns the houses to save:
 *  - the map's houses (`mapHouses`), a few now with a house number they lacked,
 *  - stored houses (`known`) that gained a house number (copies; the rest are left alone),
 *  - one new house (source "address") for each address with no house on the map.
 * An address inside a map building that isn't a home (`others`: shops, apartments, churches)
 * is left out. Houses keep their place on the map; new ones sit on the address point.
 */
export function combineWithAddresses(mapHouses, points, { known = [], others = [], ring = null } = {}) {
  const byKey = new Map();
  const grid = new Grid(0.001);
  const filled = new Set();
  for (const h of [...known, ...mapHouses]) {
    grid.add(h);
    if (h.address) byKey.set(addressKey(h.address), h);
  }
  const otherGrid = new Grid(0.002);
  others.forEach((o, i) => otherGrid.add({ id: 'o' + i, lat: o.lat, lng: o.lng, outline: o.outline }));
  const knownIds = new Set(known.map((h) => h.id));
  const updated = new Map();
  const added = [];
  for (const p of points) {
    if (ring && !inRing(p.lat, p.lng, ring)) continue;
    const key = addressKey(p.address);
    if (byKey.has(key)) continue;
    const near = grid.near(p, 40);
    const inside = near.find(([h]) => h.outline && inRing(p.lat, p.lng, h.outline));
    const host = inside ? inside[0] : near.find(([h, d]) => d <= 15 && !h.address && !filled.has(h.id))?.[0];
    if (host) {
      // A building that already has its own number keeps it (the point is a second unit).
      if (!host.address && !host.addrEdited && !filled.has(host.id)) {
        filled.add(host.id);
        if (knownIds.has(host.id)) updated.set(host.id, { ...host, address: p.address });
        else host.address = p.address;
      }
      byKey.set(key, host);
      continue;
    }
    if (otherGrid.near(p, 120).some(([o]) => inRing(p.lat, p.lng, o.outline))) continue;
    const h = { id: `adr-${p.src}-${key.replace(/[^a-z0-9]+/g, '-')}`, lat: p.lat, lng: p.lng, address: p.address, source: 'address' };
    added.push(h);
    grid.add(h);
    byKey.set(key, h);
  }
  return [...mapHouses, ...updated.values(), ...added];
}
