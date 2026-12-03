// Builds data/cities/*.json (city limits for the city picker) from the Idaho Transportation
// Department's statewide "City Areas" layer (city limits, updated by the state).
//
// 1. Download the Treasure Valley cities (Ada, Canyon, Gem, Payette and Owyhee counties):
//    curl -s "https://gisp.itd.idaho.gov/server/rest/services/Reference/CityArea/FeatureServer/0/query?where=CountyName%20IN%20('Ada','Canyon','Gem','Payette','Owyhee')&outFields=CityName,CountyName,ServiceLastUpdatedUTC&outSR=4326&f=geojson" -o itd.geojson
// 2. node tools/build-cities.mjs itd.geojson
//
// Each city file holds its limits as polygons with holes (county pockets inside the city),
// as [lat, lng] rings like the rest of the app, lightly simplified (1 m) to keep files small.
import fs from 'fs';
import path from 'path';

const SRC = process.argv[2];
if (!SRC) { console.error('Usage: node tools/build-cities.mjs itd.geojson'); process.exit(1); }
const OUT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'data', 'cities');
const TOL_M = 1;          // simplification tolerance, metres
const MIN_RING_M2 = 20;   // slivers smaller than this (no house fits) are dropped

const RAD = Math.PI / 180, R = 6371000;
const r6 = (x) => Math.round(x * 1e6) / 1e6;

function toXY(ring, lat0) {
  const kx = Math.cos(lat0 * RAD) * RAD * R, ky = RAD * R;
  return ring.map(([lat, lng]) => [lng * kx, lat * ky]);
}
function areaXY(p) {
  let a = 0;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += p[j][0] * p[i][1] - p[i][0] * p[j][1];
  return Math.abs(a / 2);
}
function segDist(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = dx || dy ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy))) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
// Douglas-Peucker on an open polyline; returns the indexes to keep.
function dp(xy, tol) {
  const keep = new Uint8Array(xy.length); keep[0] = keep[xy.length - 1] = 1;
  const stack = [[0, xy.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop();
    let md = 0, mi = -1;
    for (let i = s + 1; i < e; i++) { const d = segDist(xy[i], xy[s], xy[e]); if (d > md) { md = d; mi = i; } }
    if (md > tol) { keep[mi] = 1; stack.push([s, mi], [mi, e]); }
  }
  return keep;
}
function simplify(ring, lat0) {
  // GeoJSON [lng, lat] closed ring -> [lat, lng] open ring
  let pts = ring.map(([lng, lat]) => [r6(lat), r6(lng)]);
  if (pts.length > 1 && pts[0][0] === pts.at(-1)[0] && pts[0][1] === pts.at(-1)[1]) pts.pop();
  const xy = toXY(pts, lat0);
  if (areaXY(xy) < MIN_RING_M2) return null;
  // Split the ring at its farthest-apart point so both halves simplify as open lines.
  let far = 0, fd = 0;
  for (let i = 1; i < xy.length; i++) { const d = Math.hypot(xy[i][0] - xy[0][0], xy[i][1] - xy[0][1]); if (d > fd) { fd = d; far = i; } }
  const a = [...xy.slice(0, far + 1)], b = [...xy.slice(far), xy[0]];
  const ka = dp(a, TOL_M), kb = dp(b, TOL_M);
  const out = [];
  for (let i = 0; i < a.length; i++) if (ka[i]) out.push(pts[i]);
  for (let i = 1; i < b.length - 1; i++) if (kb[i]) out.push(pts[far + i]);
  return out.length >= 3 ? out : null;
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const src = JSON.parse(fs.readFileSync(SRC, 'utf8'));
if (!src.features || !src.features.length) { console.error('No features in ' + SRC); process.exit(1); }
fs.mkdirSync(OUT, { recursive: true });
const index = [];
let before = 0, after = 0;
for (const f of src.features) {
  const p = f.properties;
  const g = f.geometry;
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
  const lat0 = polys[0][0][0][1];
  const outPolys = [];
  for (const poly of polys) {
    before += poly.reduce((n, r) => n + r.length, 0);
    const outer = simplify(poly[0], lat0);
    if (!outer) continue;
    const holes = poly.slice(1).map((r) => simplify(r, lat0)).filter(Boolean);
    outPolys.push([outer, ...holes]);
    after += outer.length + holes.reduce((n, r) => n + r.length, 0);
  }
  let s = 90, w = 180, n = -90, e = -180;
  for (const [lat, lng] of outPolys.flatMap((q) => q[0])) { s = Math.min(s, lat); n = Math.max(n, lat); w = Math.min(w, lng); e = Math.max(e, lng); }
  const id = slug(p.CityName);
  const updated = p.ServiceLastUpdatedUTC ? new Date(p.ServiceLastUpdatedUTC).toISOString().slice(0, 10) : null;
  const city = { id, name: p.CityName, county: p.CountyName, updated, source: 'Idaho Transportation Department, City Areas', bbox: { s, w, n, e }, polys: outPolys };
  fs.writeFileSync(path.join(OUT, id + '.json'), JSON.stringify(city));
  index.push({ id, name: p.CityName, county: p.CountyName, updated, bbox: city.bbox });
}
index.sort((a, b) => a.name.localeCompare(b.name));
fs.writeFileSync(path.join(OUT, 'index.json'), JSON.stringify(index, null, 0));
console.log(`${index.length} cities written to ${OUT} (${before} points simplified to ${after})`);
