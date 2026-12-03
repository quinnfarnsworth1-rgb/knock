// Phase 4: plan today's knocking from the hours available. Pure functions.
import { dist, centroid } from './geo.js';
import { isKnocked, isNewOwner } from './model.js';
import { median } from './util.js';

export const DEFAULT_MIN_PER_DOOR = 2;

/** Every knock time across all houses, oldest first (ms). */
export function knockTimes(houses) {
  const t = [];
  for (const h of houses) for (const k of h.knocks || []) t.push(new Date(k.t).getTime());
  return t.sort((a, b) => a - b);
}

/** Group knock times into sessions (a gap over 30 minutes starts a new one). */
export function sessions(times, gapMin = 30) {
  const out = [];
  let cur = null;
  for (const t of times) {
    if (!cur || t - cur.end > gapMin * 60000) { cur = { start: t, end: t, knocks: 0 }; out.push(cur); }
    cur.end = t; cur.knocks++;
  }
  return out;
}

/** Typical minutes from one door to the next, learned from past knocks. */
export function estimateMinPerDoor(houses) {
  const t = knockTimes(houses);
  const gaps = [];
  for (let i = 1; i < t.length; i++) {
    const g = (t[i] - t[i - 1]) / 60000;
    if (g > 0.1 && g < 15) gaps.push(g);
  }
  if (gaps.length < 10) return DEFAULT_MIN_PER_DOOR;
  return Math.min(8, Math.max(0.75, median(gaps)));
}

/** Order stops into a short walking path from `start`: nearest neighbour, then 2-opt. */
export function orderStops(start, stops) {
  const rest = [...stops];
  const path = [];
  let at = start;
  while (rest.length) {
    let bi = 0, bd = Infinity;
    for (let i = 0; i < rest.length; i++) { const d = dist(at, rest[i]); if (d < bd) { bd = d; bi = i; } }
    at = rest.splice(bi, 1)[0];
    path.push(at);
  }
  if (path.length < 4 || path.length > 600) return path;
  const p = [start, ...path];
  let improved = true, passes = 0;
  while (improved && passes++ < 40) {
    improved = false;
    for (let i = 1; i < p.length - 1; i++) {
      for (let k = i + 1; k < p.length; k++) {
        const a = p[i - 1], b = p[i], c = p[k], d = p[k + 1];
        const before = dist(a, b) + (d ? dist(c, d) : 0);
        const after = dist(a, c) + (d ? dist(b, d) : 0);
        if (after < before - 0.5) {
          let lo = i, hi = k;
          while (lo < hi) { const tmp = p[lo]; p[lo] = p[hi]; p[hi] = tmp; lo++; hi--; }
          improved = true;
        }
      }
    }
  }
  return p.slice(1);
}

export function pathLength(start, stops) {
  let m = 0, at = start;
  for (const s of stops) { m += dist(at, s); at = s; }
  return m;
}

/**
 * Pick the nearest unworked zone (or zones) holding enough doors for the time
 * available, and order them into a walk.
 */
export function planRoute({ houses, zones, from, minutes, minPerDoor = DEFAULT_MIN_PER_DOOR, now = Date.now() }) {
  const target = Math.max(1, Math.floor(minutes / minPerDoor));
  const open = (h) => !isKnocked(h);
  const byZone = new Map();
  for (const h of houses) {
    if (!h.zoneId) continue;
    if (!byZone.has(h.zoneId)) byZone.set(h.zoneId, { total: 0, knocked: 0, open: [] });
    const z = byZone.get(h.zoneId);
    z.total++;
    if (isKnocked(h)) z.knocked++;
    if (open(h)) z.open.push(h);
  }

  let picked = [];
  const zoneIds = [];
  const candidates = zones
    .map((z) => {
      const st = byZone.get(z.id);
      if (!st || !st.open.length) return null;
      const [lat, lng] = centroid(z.ring);
      return { z, st, worked: st.knocked / st.total, d: dist(from, { lat, lng }) };
    })
    .filter(Boolean)
    // Untouched (or barely touched) zones first, then by distance.
    .sort((a, b) => (a.worked < 0.5 ? 0 : 1) - (b.worked < 0.5 ? 0 : 1) || a.d - b.d);

  for (const c of candidates) {
    if (picked.length >= target) break;
    zoneIds.push(c.z.id);
    picked = picked.concat(c.st.open);
  }
  if (!picked.length) {
    // No zones (or all done): fall back to the nearest unknocked houses anywhere.
    picked = houses.filter(open).map((h) => [h, dist(from, h)]).sort((a, b) => a[1] - b[1]).slice(0, Math.ceil(target * 1.5)).map(([h]) => h);
  }
  if (!picked.length) return { ids: [], zoneIds: [], target, minPerDoor, meters: 0 };

  // New homeowners make the cut first when there are more doors than time.
  if (picked.length > target) {
    const stars = picked.filter((h) => isNewOwner(h, now));
    const others = picked.filter((h) => !isNewOwner(h, now)).sort((a, b) => dist(from, a) - dist(from, b));
    picked = [...stars, ...others].slice(0, target);
  }
  const ordered = orderStops(from, picked);
  return { ids: ordered.map((h) => h.id), zoneIds, target, minPerDoor, meters: pathLength(from, ordered) };
}
