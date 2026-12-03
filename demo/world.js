// A sample Nampa-style neighbourhood for the demo: two subdivisions, named streets,
// house outlines with addresses, and a new build that isn't on the map yet.

export const ORIGIN = { lat: 43.5826, lng: -116.5947 };
const M_LAT = 1 / 111320;
const M_LNG = 1 / (111320 * Math.cos((ORIGIN.lat * Math.PI) / 180));
export const toLL = (x, y) => ({ lat: ORIGIN.lat + y * M_LAT, lng: ORIGIN.lng + x * M_LNG });
const ll = (x, y) => { const p = toLL(x, y); return [p.lat, p.lng]; };

const LOT = 26; // metres between house centres along a street

// Streets: [name, from(x,y), to(x,y)]
export const STREETS = [
  ['W Sandstone Dr', [-30, 0], [310, 0]],
  ['W Juniper St', [-30, 110], [310, 110]],
  ['N Copper Ave', [-30, -75], [-30, 175]],
  ['W Quail Run Ct', [350, 0], [640, 0]],
  ['W Meadowlark St', [350, 110], [720, 110]],
  ['N Lakeview Ave', [350, -75], [350, 175]],
  ['W Greenhurst Rd', [-90, -75], [740, -75]],
];

// Houses: one row per side of each street.
export const HOMES = [];
let wayId = 7000;
function row(street, yStreet, side, x0, count, firstNum, { skip = [], noAddr = [] } = {}) {
  for (let i = 0; i < count; i++) {
    if (skip.includes(i)) continue;
    const x = x0 + i * LOT;
    const y = yStreet + side * 23;
    const num = firstNum + i * 2;
    HOMES.push({ id: wayId++, x, y, street, num, side, address: noAddr.includes(i) ? null : `${num} ${street}`, sx: (i * 7) % 3, sy: (i * 5) % 3 });
  }
}
// Subdivision 1 (already worked in the demo history)
row('W Sandstone Dr', 0, +1, 0, 12, 1101);
row('W Sandstone Dr', 0, -1, 0, 12, 1100);
row('W Juniper St', 110, -1, 0, 12, 1200);
row('W Juniper St', 110, +1, 0, 12, 1201, { noAddr: [9] });
// Subdivision 2 (untouched)
row('W Quail Run Ct', 0, +1, 380, 10, 1501);
row('W Quail Run Ct', 0, -1, 380, 10, 1500);
row('W Meadowlark St', 110, -1, 380, 10, 1600, { noAddr: [7] });
row('W Meadowlark St', 110, +1, 380, 10, 1601);

export const ZONES = [
  { name: 'Sandstone Ridge', ring: [ll(-48, -55), ll(322, -55), ll(322, 152), ll(-48, 152)] },
  { name: 'Quail Run', ring: [ll(336, -55), ll(668, -55), ll(668, 152), ll(336, 152)] },
];

/** A spot with a new house that isn't on the map yet (for trying Drop pin). */
export const NEW_BUILD = toLL(700, 128);

/** What the map service would return for this neighbourhood (Overpass format). */
export function overpass() {
  const elements = [];
  for (const h of HOMES) {
    const w = 8 + h.sx, d = 6.5 + h.sy * 0.5;
    const pts = [[-w, -d], [w, -d], [w, d], [-w, d], [-w, -d]].map(([dx, dy]) => { const p = toLL(h.x + dx, h.y + dy); return { lat: p.lat, lon: p.lng }; });
    const tags = { building: 'house' };
    if (h.address) { tags['addr:housenumber'] = String(h.num); tags['addr:street'] = h.street; }
    elements.push({ type: 'way', id: h.id, tags, geometry: pts });
  }
  return { version: 0.6, elements };
}

/** What a reverse address lookup would say for a spot. */
export function reverse(lat, lng) {
  let best = null, bd = Infinity;
  for (const h of HOMES) {
    const p = toLL(h.x, h.y);
    const d = Math.hypot((p.lat - lat) / M_LAT, (p.lng - lng) / M_LNG);
    if (d < bd) { bd = d; best = h; }
  }
  if (!best) return { address: {} };
  const x = (lng - ORIGIN.lng) / M_LNG;
  const step = Math.max(1, Math.round(Math.abs(x - best.x) / LOT));
  const num = bd < 8 ? best.num : best.num + (x > best.x ? 2 : -2) * step;
  return { address: { house_number: String(num), road: best.street } };
}

export function streetLines() {
  return STREETS.map(([name, a, b]) => ({ name, line: [ll(...a), ll(...b)], vertical: a[0] === b[0] }));
}
