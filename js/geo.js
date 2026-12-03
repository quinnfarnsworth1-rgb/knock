// Geometry helpers. Points are {lat, lng}; rings are [[lat, lng], ...].

const R = 6371000;
const RAD = Math.PI / 180;

/** Distance in metres (equirectangular; accurate to well under 1% at street scale). */
export function dist(a, b) {
  const x = (b.lng - a.lng) * RAD * Math.cos(((a.lat + b.lat) / 2) * RAD);
  const y = (b.lat - a.lat) * RAD;
  return Math.sqrt(x * x + y * y) * R;
}

/** Ray-casting point-in-polygon. */
export function inRing(lat, lng, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const yi = ring[i][0], xi = ring[i][1], yj = ring[j][0], xj = ring[j][1];
    if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * A city's limits: polygons with holes ([[outer, ...holes], ...], [lat, lng] rings). Holes are
 * county pockets inside the city, so they count as outside. Each ring keeps a bounding box,
 * so contains() skips most rings without walking their edges.
 */
export function areaShape(polys) {
  const rings = polys.map((p) => p.map((r) => ({ r, b: bboxOf(r) })));
  const inBox = (b, lat, lng) => lat >= b.s && lat <= b.n && lng >= b.w && lng <= b.e;
  return {
    contains(lat, lng) {
      for (const [outer, ...holes] of rings) {
        if (!inBox(outer.b, lat, lng) || !inRing(lat, lng, outer.r)) continue;
        if (!holes.some((h) => inBox(h.b, lat, lng) && inRing(lat, lng, h.r))) return true;
      }
      return false;
    },
  };
}

/** Polygon area in square metres. */
export function areaM2(ring) {
  if (!ring || ring.length < 3) return 0;
  const lat0 = ring[0][0], lng0 = ring[0][1];
  const kx = Math.cos(lat0 * RAD) * RAD * R, ky = RAD * R;
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = (ring[i][1] - lng0) * kx, yi = (ring[i][0] - lat0) * ky;
    const xj = (ring[j][1] - lng0) * kx, yj = (ring[j][0] - lat0) * ky;
    a += xj * yi - xi * yj;
  }
  return Math.abs(a / 2);
}

/** Area-weighted centroid of a ring, as [lat, lng]. */
export function centroid(ring) {
  const n = ring.length;
  if (!n) return null;
  const lat0 = ring[0][0], lng0 = ring[0][1];
  let a = 0, cx = 0, cy = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i][1] - lng0, yi = ring[i][0] - lat0;
    const xj = ring[j][1] - lng0, yj = ring[j][0] - lat0;
    const f = xj * yi - xi * yj;
    a += f; cx += (xi + xj) * f; cy += (yi + yj) * f;
  }
  if (Math.abs(a) < 1e-14) {
    let sl = 0, sg = 0;
    for (const p of ring) { sl += p[0]; sg += p[1]; }
    return [sl / n, sg / n];
  }
  return [lat0 + cy / (3 * a), lng0 + cx / (3 * a)];
}

export function bboxOf(ring) {
  let s = Infinity, w = Infinity, n = -Infinity, e = -Infinity;
  for (const [lat, lng] of ring) {
    if (lat < s) s = lat; if (lat > n) n = lat;
    if (lng < w) w = lng; if (lng > e) e = lng;
  }
  return { s, w, n, e };
}

export function round6(x) { return Math.round(x * 1e6) / 1e6; }

/** Spatial hash for fast "what is near here" lookups. Items need {id, lat, lng}. */
export class Grid {
  constructor(cell = 0.002) {
    this.cell = cell;
    this.cells = new Map();
    this.keyOf = new Map();
  }
  key(lat, lng) { return Math.floor(lat / this.cell) + ':' + Math.floor(lng / this.cell); }
  add(item) {
    this.remove(item.id);
    const k = this.key(item.lat, item.lng);
    let c = this.cells.get(k);
    if (!c) this.cells.set(k, (c = new Map()));
    c.set(item.id, item);
    this.keyOf.set(item.id, k);
  }
  remove(id) {
    const k = this.keyOf.get(id);
    if (k === undefined) return;
    const c = this.cells.get(k);
    if (c) { c.delete(id); if (!c.size) this.cells.delete(k); }
    this.keyOf.delete(id);
  }
  clear() { this.cells.clear(); this.keyOf.clear(); }
  inBox(s, w, n, e) {
    const out = [];
    const i0 = Math.floor(s / this.cell), i1 = Math.floor(n / this.cell);
    const j0 = Math.floor(w / this.cell), j1 = Math.floor(e / this.cell);
    const push = (c) => { for (const it of c.values()) if (it.lat >= s && it.lat <= n && it.lng >= w && it.lng <= e) out.push(it); };
    if ((i1 - i0 + 1) * (j1 - j0 + 1) > this.cells.size) {
      for (const c of this.cells.values()) push(c);
    } else {
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { const c = this.cells.get(i + ':' + j); if (c) push(c); }
    }
    return out;
  }
  /** Items within r metres of p, nearest first, as [item, metres]. */
  near(p, r) {
    const dLat = r / 111320, dLng = r / (111320 * Math.cos(p.lat * RAD));
    return this.inBox(p.lat - dLat, p.lng - dLng, p.lat + dLat, p.lng + dLng)
      .map((it) => [it, dist(p, it)])
      .filter(([, d]) => d <= r)
      .sort((a, b) => a[1] - b[1]);
  }
}

// ---- Sun position (standard NOAA / Meeus approximation) ----
const DAY_MS = 864e5, J1970 = 2440588, J2000 = 2451545, J0 = 0.0009, OBLIQ = RAD * 23.4397;
const toDays = (d) => d.valueOf() / DAY_MS - 0.5 + J1970 - J2000;
const fromJulian = (j) => new Date((j + 0.5 - J1970) * DAY_MS);
const meanAnomaly = (d) => RAD * (357.5291 + 0.98560028 * d);
const eclipticLongitude = (M) => M + RAD * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M)) + RAD * 102.9372 + Math.PI;
const declination = (L) => Math.asin(Math.sin(OBLIQ) * Math.sin(L));
const approxTransit = (Ht, lw, n) => J0 + (Ht + lw) / (2 * Math.PI) + n;
const solarTransitJ = (ds, M, L) => J2000 + ds + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);

/**
 * When the sun sinks to `angle` degrees (default -6 = end of civil twilight,
 * when it is properly dark) on the local calendar day of `date`.
 */
export function sunsetAt(date, lat, lng, angle = -6) {
  const noon = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12);
  const lw = RAD * -lng, phi = RAD * lat;
  const d = toDays(noon);
  const n = Math.round(d - J0 - lw / (2 * Math.PI));
  const ds = approxTransit(0, lw, n);
  const M = meanAnomaly(ds);
  const L = eclipticLongitude(M);
  const dec = declination(L);
  const cosW = (Math.sin(angle * RAD) - Math.sin(phi) * Math.sin(dec)) / (Math.cos(phi) * Math.cos(dec));
  if (cosW < -1 || cosW > 1) return null;
  const w = Math.acos(cosW);
  return fromJulian(solarTransitJ(approxTransit(w, lw, n), M, L));
}

// ---- Per-house lots ----
// Splits a zone into one patch of land per house (each spot belongs to its nearest house),
// so the map can colour land house by house as it gets worked.
function clipHalf(poly, ax, ay, b) {
  const out = [];
  for (let k = 0; k < poly.length; k++) {
    const P = poly[k], Q = poly[(k + 1) % poly.length];
    const dp = ax * P[0] + ay * P[1] - b, dq = ax * Q[0] + ay * Q[1] - b;
    if (dp <= 0) out.push(P);
    if ((dp <= 0) !== (dq <= 0)) { const t = dp / (dp - dq); out.push([P[0] + t * (Q[0] - P[0]), P[1] + t * (Q[1] - P[1])]); }
  }
  return out;
}

/**
 * @param items [{id, lat, lng}] houses inside the zone
 * @param ring  the zone outline [[lat, lng], ...]
 * @returns Map id -> lot outline [[lat, lng], ...]
 */
export function lotCells(items, ring, { maxR = 40, nearR = 100 } = {}) {
  const out = new Map();
  if (!ring || ring.length < 3 || !items.length) return out;
  const lat0 = ring[0][0], lng0 = ring[0][1];
  const kx = Math.cos(lat0 * RAD) * RAD * R, ky = RAD * R;
  const xy = (lat, lng) => [(lng - lng0) * kx, (lat - lat0) * ky];
  const ll = (p) => [round6(lat0 + p[1] / ky), round6(lng0 + p[0] / kx)];
  const zone = ring.map(([la, ln]) => xy(la, ln));
  const pts = items.map((h) => xy(h.lat, h.lng));
  const cell = 50; // bucket neighbours so each house only checks nearby ones
  const buckets = new Map();
  pts.forEach((p, i) => { const k = Math.floor(p[0] / cell) + ':' + Math.floor(p[1] / cell); if (!buckets.has(k)) buckets.set(k, []); buckets.get(k).push(i); });
  const reach = Math.ceil(nearR / cell);
  items.forEach((h, i) => {
    const [x, y] = pts[i];
    let poly = zone;
    poly = clipHalf(poly, 1, 0, x + maxR); poly = clipHalf(poly, -1, 0, -(x - maxR));
    poly = clipHalf(poly, 0, 1, y + maxR); poly = clipHalf(poly, 0, -1, -(y - maxR));
    const bx = Math.floor(x / cell), by = Math.floor(y / cell);
    for (let dx = -reach; dx <= reach && poly.length >= 3; dx++) for (let dy = -reach; dy <= reach && poly.length >= 3; dy++) {
      for (const j of buckets.get((bx + dx) + ':' + (by + dy)) || []) {
        if (j === i) continue;
        const [xj, yj] = pts[j];
        const ax = xj - x, ay = yj - y;
        if (ax * ax + ay * ay < 1e-6 || ax * ax + ay * ay > nearR * nearR) continue;
        poly = clipHalf(poly, ax, ay, ax * (x + xj) / 2 + ay * (y + yj) / 2); // keep the side nearer this house
        if (poly.length < 3) break;
      }
    }
    if (poly.length >= 3) out.set(h.id, poly.map(ll));
  });
  return out;
}
