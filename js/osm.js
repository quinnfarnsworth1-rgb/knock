// Loads houses for a zone from OpenStreetMap (free, no key) via the Overpass API.
import { areaM2, centroid, inRing, Grid, round6 } from './geo.js';

// The main server first, then free mirrors in case it's busy or down.
const ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

// Buildings people live in. "yes" is OSM's "a building of unknown type"; kept when house-sized.
const HOME_TYPES = new Set(['house', 'residential', 'detached', 'semidetached_house', 'terrace', 'bungalow', 'duplex', 'cabin', 'farm', 'manufactured', 'mobile_home', 'static_caravan', 'yes']);
const BUSINESS_KEYS = ['shop', 'amenity', 'office', 'craft', 'tourism', 'healthcare', 'leisure', 'religion', 'public_transport'];

export function overpassQuery(b) {
  const bb = [b.s, b.w, b.n, b.e].map((x) => x.toFixed(6)).join(',');
  return `[out:json][timeout:90];(way["building"](${bb});node["addr:housenumber"](${bb}););out geom;`;
}

export async function fetchOverpass(query, { signal, fetchImpl = fetch } = {}) {
  let lastErr;
  for (const url of ENDPOINTS) {
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(query),
        signal,
      });
      if (!res.ok) throw new Error('Overpass ' + res.status);
      return await res.json();
    } catch (e) {
      if (signal && signal.aborted) throw e;
      lastErr = e;
    }
  }
  throw lastErr || new Error('Overpass unavailable');
}

function addressOf(tags) {
  const n = tags['addr:housenumber'];
  if (!n) return null;
  const street = tags['addr:street'] || tags['addr:place'] || '';
  return (n + ' ' + street).trim();
}

const isBusiness = (tags) => BUSINESS_KEYS.some((k) => tags[k]) || (tags.name && !tags['addr:housenumber']);

/** Turn an Overpass response into house records that sit inside `ring`. */
export function housesFromOverpass(json, ring) {
  const buildings = [];
  const points = [];
  for (const el of json.elements || []) {
    const tags = el.tags || {};
    if (el.type === 'way' && tags.building && el.geometry && el.geometry.length >= 3) {
      const type = tags.building;
      if (!HOME_TYPES.has(type) || BUSINESS_KEYS.some((k) => tags[k])) continue;
      const outline = el.geometry.map((g) => [round6(g.lat), round6(g.lon)]);
      if (outline.length > 1 && outline[0][0] === outline[outline.length - 1][0] && outline[0][1] === outline[outline.length - 1][1]) outline.pop();
      const area = areaM2(outline);
      if (type === 'yes' ? area < 60 || area > 900 : area < 35 || area > 1500) continue;
      const [lat, lng] = centroid(outline);
      buildings.push({ id: 'osm-w' + el.id, lat: round6(lat), lng: round6(lng), outline, address: addressOf(tags), source: 'osm' });
    } else if (el.type === 'node' && tags['addr:housenumber'] && !isBusiness(tags)) {
      points.push({ id: 'osm-n' + el.id, lat: round6(el.lat), lng: round6(el.lon), address: addressOf(tags), source: 'osm' });
    }
  }

  // Give address points to the building they sit in (or touch), otherwise keep them as houses.
  const g = new Grid(0.001);
  buildings.forEach((b) => g.add(b));
  const standalone = [];
  for (const p of points) {
    const near = g.near(p, 60);
    const inside = near.find(([b]) => inRing(p.lat, p.lng, b.outline));
    const host = inside ? inside[0] : near.find(([b, d]) => d <= 18 && !b.address)?.[0];
    if (host && !host.address) host.address = p.address;
    else if (!host) standalone.push(p);
  }

  return [...buildings, ...standalone].filter((h) => inRing(h.lat, h.lng, ring));
}

// Small outbuildings: an address point is never meant for these.
const OUTBUILDINGS = new Set(['garage', 'garages', 'shed', 'carport', 'roof', 'hut', 'greenhouse', 'barn', 'farm_auxiliary', 'construction']);

/**
 * Map buildings that aren't homes (shops, apartments, churches, schools, big unknown buildings),
 * as { lat, lng, outline }. Official addresses inside them are businesses or flats, not houses.
 */
export function otherBuildingsFromOverpass(json) {
  const out = [];
  for (const el of json.elements || []) {
    const tags = el.tags || {};
    if (el.type !== 'way' || !tags.building || !el.geometry || el.geometry.length < 3) continue;
    const type = tags.building;
    if (OUTBUILDINGS.has(type)) continue;
    const outline = el.geometry.map((g) => [round6(g.lat), round6(g.lon)]);
    const area = areaM2(outline);
    const home = HOME_TYPES.has(type) && !BUSINESS_KEYS.some((k) => tags[k]) && (type === 'yes' ? area <= 900 : area <= 1500);
    if (home) continue;
    const [lat, lng] = centroid(outline);
    out.push({ lat: round6(lat), lng: round6(lng), outline });
  }
  return out;
}

/** Keep the rep's work when fresh map data arrives for houses already stored. */
export function mergeFresh(existing, fresh) {
  if (!existing) return fresh;
  const out = { ...existing };
  if (!existing.moved) { out.lat = fresh.lat; out.lng = fresh.lng; }
  if (fresh.outline) out.outline = fresh.outline;
  if (!existing.addrEdited && fresh.address) out.address = fresh.address;
  return out;
}
