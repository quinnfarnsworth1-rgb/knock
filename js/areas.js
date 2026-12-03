// Ready-made neighborhoods, so the rep never has to draw a zone. The map is cut into
// squares about 250 m across on a fixed grid (the same square always gets the same id),
// and each square with enough houses becomes an area named after its main street.
import { round6 } from './geo.js';

export const CELL = { lat: 0.00225, lng: 0.0031 }; // about 250 m x 250 m in the Treasure Valley
export const MIN_AREA_HOUSES = 6;

const cellRow = (lat) => Math.floor(lat / CELL.lat);
const cellCol = (lng) => Math.floor(lng / CELL.lng);

export function cellId(lat, lng) { return `area-${cellRow(lat)}-${cellCol(lng)}`; }

/** The square for a cell id, as a [lat, lng] ring. */
export function cellRing(id) {
  const [, r, c] = id.match(/^area-(-?\d+)-(-?\d+)$/).map(Number);
  const s = r * CELL.lat, w = c * CELL.lng;
  return [[s, w], [s, w + CELL.lng], [s + CELL.lat, w + CELL.lng], [s + CELL.lat, w]].map(([a, b]) => [round6(a), round6(b)]);
}

/** The box of whole cells within about `halfM` metres of a point: what gets loaded at once. */
export function loadBox(lat, lng, halfM = 750) {
  const dLat = halfM / 111320, dLng = halfM / (111320 * Math.cos(lat * Math.PI / 180));
  return {
    s: round6(cellRow(lat - dLat) * CELL.lat), n: round6((cellRow(lat + dLat) + 1) * CELL.lat),
    w: round6(cellCol(lng - dLng) * CELL.lng), e: round6((cellCol(lng + dLng) + 1) * CELL.lng),
  };
}

export const boxRing = (b) => [[b.s, b.w], [b.s, b.e], [b.n, b.e], [b.n, b.w]];

/** Is the point at least `marginM` metres inside one of the loaded boxes? */
export function covered(boxes, lat, lng, marginM = 0) {
  const mLat = marginM / 111320, mLng = marginM / (111320 * Math.cos(lat * Math.PI / 180));
  return (boxes || []).some((b) => lat >= b.s + mLat && lat <= b.n - mLat && lng >= b.w + mLng && lng <= b.e - mLng);
}

/** "123 N Palmer Ln" -> "N Palmer Ln". */
export function streetOf(address) {
  const m = /^\s*\d+[A-Za-z]?\s+(.+?)\s*$/.exec(address || '');
  return m ? m[1] : null;
}

/** Streets in a group of houses, most houses first. */
export function topStreets(houses) {
  const n = new Map();
  for (const h of houses) { const s = streetOf(h.address); if (s) n.set(s, (n.get(s) || 0) + 1); }
  return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([s]) => s);
}

/**
 * Group houses into areas. Returns [{ id, ring, bbox, houses: [...] , name }] for every square
 * with at least MIN_AREA_HOUSES houses. Names are the main street, made unique with the
 * next street (or a compass hint) when two areas share one. `taken` holds names already used.
 */
export function buildAreas(houses, taken = new Set()) {
  const cells = new Map();
  for (const h of houses) {
    const id = cellId(h.lat, h.lng);
    if (!cells.has(id)) cells.set(id, []);
    cells.get(id).push(h);
  }
  const out = [];
  for (const [id, list] of cells) {
    if (list.length < MIN_AREA_HOUSES) continue;
    const ring = cellRing(id);
    out.push({ id, ring, bbox: { s: ring[0][0], w: ring[0][1], n: ring[2][0], e: ring[2][1] }, houses: list, streets: topStreets(list) });
  }
  // Busiest areas pick names first.
  out.sort((a, b) => b.houses.length - a.houses.length);
  const used = new Set(taken);
  for (const a of out) {
    const [s1, s2] = a.streets;
    let name = s1 || 'Area';
    if (used.has(name) && s2) name = `${s1} & ${s2}`;
    for (let i = 2; used.has(name); i++) name = `${s1 || 'Area'} (${i})`;
    used.add(name);
    a.name = name;
    delete a.streets;
  }
  return out;
}
