// Imports a county parcel or address file (GeoJSON, or a zipped shapefile).
import { centroid, inRing, round6, areaM2 } from './geo.js';
import { parseDate } from './model.js';

const SKIP_FIELD = /mail|owner|own_|taxpayer|grantee|grantor|buyer|seller/i;

const GUESS = {
  full: [/^situs_?addr(ess)?$/i, /^site_?addr(ess)?$/i, /^prop(erty)?_?addr(ess)?$/i, /^full_?addr(ess)?$/i, /^situs$/i, /^address$/i, /^addr$/i, /situs.*addr|addr.*situs/i, /full.*addr/i],
  num: [/^(addr|house|st|situs|hse|add)_?(num|no|number|nbr)$/i, /^addnum$/i, /^hse_?num/i, /^house_?num/i, /^situs_?num/i, /^number$/i],
  street: [/^(street|st|situs|addr|road)_?(name|nm)$/i, /^street$/i, /^stname$/i, /^full_?st(reet)?_?name$/i, /^st_?full$/i, /^situs_?st/i],
  parcel: [/^parcel_?id$/i, /^parcel_?(no|num|number|nbr)$/i, /^parcel$/i, /^pin$/i, /^pid$/i, /^parcelnum/i, /^account/i, /^acct/i, /parcel/i],
  sale: [/^(last_?)?sale_?date$/i, /^sale_?dt$/i, /^saledt$/i, /^deed_?date$/i, /^transfer_?date$/i, /^(doc|instr)_?date$/i, /^record(ed|ing)?_?date$/i, /sale.*date|date.*sale/i],
};

export function guessMapping(keys) {
  const usable = keys.filter((k) => !SKIP_FIELD.test(k));
  const pick = (res) => { for (const re of res) { const k = usable.find((x) => re.test(x)); if (k) return k; } return ''; };
  return { full: pick(GUESS.full), num: pick(GUESS.num), street: pick(GUESS.street), parcel: pick(GUESS.parcel), sale: pick(GUESS.sale) };
}

/** First non-empty value per key, for showing samples next to each field. */
export function sampleValues(features, keys, max = 300) {
  const out = {};
  for (const f of features.slice(0, max)) {
    const p = f.properties || {};
    for (const k of keys) if (out[k] == null && p[k] != null && String(p[k]).trim() !== '') out[k] = String(p[k]).slice(0, 40);
  }
  return out;
}

export function collectKeys(features, max = 200) {
  const keys = new Set();
  for (const f of features.slice(0, max)) for (const k of Object.keys(f.properties || {})) keys.add(k);
  return [...keys];
}

/** Flatten GeoJSON or a shapefile result (which can be several collections) into features. */
export function toFeatures(geo) {
  if (!geo) return [];
  if (Array.isArray(geo)) return geo.flatMap(toFeatures);
  if (geo.type === 'FeatureCollection') return geo.features || [];
  if (geo.type === 'Feature') return [geo];
  return [];
}

function outerRing(geom) {
  if (!geom) return null;
  if (geom.type === 'Polygon') return geom.coordinates[0];
  if (geom.type === 'MultiPolygon') {
    let best = null, bestA = -1;
    for (const poly of geom.coordinates) {
      const r = poly[0].map(([x, y]) => [y, x]);
      const a = areaM2(r);
      if (a > bestA) { bestA = a; best = poly[0]; }
    }
    return best;
  }
  return null;
}

const looksLikeLngLat = (x, y) => Math.abs(x) <= 180 && Math.abs(y) <= 90;

/**
 * Convert features to house candidates.
 * Returns { houses, skipped, badCoords }.
 */
export function featuresToHouses(features, mapping, { requireAddress = true, keep = null } = {}) {
  const houses = [];
  let skipped = 0, badCoords = 0;
  for (const f of features) {
    const p = f.properties || {};
    const g = f.geometry;
    let lat, lng, outline = null;
    if (g && g.type === 'Point') { [lng, lat] = g.coordinates; }
    else {
      const ring = outerRing(g);
      if (!ring || ring.length < 3) { skipped++; continue; }
      if (!looksLikeLngLat(ring[0][0], ring[0][1])) { badCoords++; continue; }
      outline = ring.map(([x, y]) => [round6(y), round6(x)]);
      [lat, lng] = centroid(outline);
    }
    if (!looksLikeLngLat(lng, lat)) { badCoords++; continue; }
    lat = round6(lat); lng = round6(lng);
    if (keep && !keep(lat, lng)) { skipped++; continue; }

    let address = '';
    if (mapping.full && p[mapping.full]) address = String(p[mapping.full]).trim();
    else if (mapping.num || mapping.street) address = [p[mapping.num], p[mapping.street]].filter((x) => x != null && String(x).trim() !== '' && String(x).trim() !== '0').join(' ').trim();
    address = address.replace(/\s+/g, ' ');
    if (requireAddress && !address) { skipped++; continue; }

    const parcelId = mapping.parcel && p[mapping.parcel] != null ? String(p[mapping.parcel]).trim() : '';
    const sale = mapping.sale ? parseDate(p[mapping.sale]) : null;
    houses.push({
      id: parcelId ? 'pcl-' + parcelId : 'imp-' + lat.toFixed(6) + ',' + lng.toFixed(6),
      lat, lng, outline,
      address: address ? titleCase(address) : null,
      parcelId: parcelId || null,
      saleDate: sale ? sale.toISOString().slice(0, 10) : null,
      source: 'county',
    });
  }
  return { houses, skipped, badCoords };
}

export function titleCase(s) {
  if (s !== s.toUpperCase()) return s;
  return s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/\b(Ne|Nw|Se|Sw|N|S|E|W)\b/g, (m) => m.toUpperCase());
}

/**
 * Merge imported houses into the existing set.
 * - An existing house inside an imported parcel outline (or within 12 m of an imported point) is enriched, not duplicated.
 * - Knocks and edits are never overwritten.
 * Returns { add: [...new houses], update: [...changed existing houses] }.
 */
export function mergeImported(imported, existingList, grid) {
  const add = [], update = new Map();
  const byId = new Map(existingList.map((h) => [h.id, h]));
  for (const nh of imported) {
    const same = byId.get(nh.id);
    if (same) { update.set(same.id, enrich(same, nh)); continue; }
    let matched = null;
    if (nh.outline) {
      const near = grid.near(nh, 80);
      const inside = near.filter(([h]) => inRing(h.lat, h.lng, nh.outline)).map(([h]) => h);
      if (inside.length) matched = inside;
    } else {
      const near = grid.near(nh, 12);
      if (near.length) matched = [near[0][0]];
    }
    if (matched) for (const h of matched) update.set(h.id, enrich(update.get(h.id) || h, nh));
    else add.push(nh);
  }
  return { add, update: [...update.values()] };
}

function enrich(h, nh) {
  const out = { ...h };
  if (nh.parcelId) out.parcelId = nh.parcelId;
  if (nh.saleDate) out.saleDate = nh.saleDate;
  if (nh.address && !h.addrEdited) out.address = nh.address;
  if (nh.outline && !h.outline) out.outline = nh.outline;
  return out;
}
