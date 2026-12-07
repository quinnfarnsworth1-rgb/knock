// The house data model and the rules that read it. Pure functions (no DOM, no storage).
//
// House record (kept deliberately small):
// {
//   id, lat, lng, address, approx?, parcelId?, zoneId, source: 'osm'|'county'|'pin',
//   outline?: [[lat,lng],...], saleDate?, moved?, addrEdited?,
//   outcome: null | 'no_answer' | 'no' | 'yes' | 'nosolicit',   yellow, red, green, black
//   knocks: [{ t, o, src: 'tap'|'voice', reason?, summary?, transcript?, fixed?, was? }],
//   notes?, reason?, lead?: { name, phone, email, garage, measure, sentAt },
//   result?: { status: 'sold'|'not_sold', amount?, at }
// }

export const OUTCOMES = {
  no_answer: { label: 'No answer', color: '#f0b400', name: 'Yellow' },
  no: { label: 'No', color: '#e03131', name: 'Red' },
  yes: { label: 'Yes', color: '#2b8a3e', name: 'Green' },
  nosolicit: { label: 'No soliciting', color: '#343a40', name: 'Black' }, // a sign: not a door knocked
};

/** Knocks that count as a door knocked (a no-soliciting sign doesn't). */
export const isDoor = (o) => o === 'no_answer' || o === 'no' || o === 'yes';

export const NO_SOLICITING = 'No soliciting sign'; // how older versions saved a sign (a "no" with this reason)
export const REASONS = ['Not interested', 'Too expensive', 'Renting', 'Already done', 'Just moved in', 'Moving soon', 'Do it myself', 'Bad time'];

export const FILTERS = [
  { id: 'all', label: 'Everything' },
  { id: 'unknocked', label: 'Not knocked yet' },
  { id: 'no_answer', label: 'No answer', color: OUTCOMES.no_answer.color },
  { id: 'no', label: 'No', color: OUTCOMES.no.color },
  { id: 'yes', label: 'Yes', color: OUTCOMES.yes.color },
  { id: 'nosolicit', label: 'No soliciting', color: OUTCOMES.nosolicit.color },
  { id: 'old_yellow', label: 'No answer, worth another try', revisit: true },
  { id: 'old_red', label: 'Old nos, worth another try', revisit: true },
];

export const NEW_OWNER_DAYS = 365;

export const isKnocked = (h) => !!(h.knocks && h.knocks.length);
export const sameDay = (a, b) => { const x = new Date(a), y = new Date(b); return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate(); };
export const lastKnock = (h) => (h.knocks && h.knocks.length ? h.knocks[h.knocks.length - 1] : null);

/**
 * Bring records saved by an older version up to date. Nothing is dropped: follow-ups became
 * "No answer", and no-soliciting signs (saved as a "no" with that reason) became their own black dot.
 */
export function normalizeHouse(h) {
  let changed = false;
  for (const k of h.knocks || []) {
    if (k.o === 'follow_up') { k.o = 'no_answer'; changed = true; }
    if (k.o === 'no' && k.reason === NO_SOLICITING) { k.o = 'nosolicit'; delete k.reason; changed = true; }
  }
  if (h.outcome === 'follow_up') { h.outcome = 'no_answer'; changed = true; }
  if (h.outcome === 'no' && h.reason === NO_SOLICITING) { h.outcome = 'nosolicit'; h.reason = null; changed = true; }
  if (h.sign && h.outcome !== 'nosolicit') {
    h.knocks = [...(h.knocks || []), { t: new Date().toISOString(), o: 'nosolicit', src: 'tap' }];
    h.outcome = 'nosolicit'; h.reason = null; changed = true;
  }
  for (const key of ['sign', 'followUpAt', 'maybe', 'pendingAppt']) if (key in h) { delete h[key]; changed = true; }
  if (mergeSameDay(h)) changed = true;
  return changed;
}

/**
 * One knock per house per day. Up to version 14, changing a dot added another knock, so the
 * stats never changed. Those same-day knocks become one: the time of the first, the answer of
 * the last (`was` keeps the first answer). The original knocks stay in `oldKnocks`.
 */
function mergeSameDay(h) {
  const ks = h.knocks || [];
  if (ks.length < 2 || ks.every((k, i) => !i || !sameDay(ks[i - 1].t, k.t))) return false;
  if (!h.oldKnocks) h.oldKnocks = JSON.parse(JSON.stringify(ks));
  const out = [];
  for (const k of ks) {
    const prev = out[out.length - 1];
    if (!prev || !sameDay(prev.t, k.t)) { out.push({ ...k }); continue; }
    const was = prev.was || prev.o;
    const m = { ...prev, ...k, t: prev.t, fixed: k.t };
    if (!k.reason) delete m.reason;
    if (!k.summary && prev.summary) { m.summary = prev.summary; if (prev.transcript) m.transcript = prev.transcript; }
    if (was !== m.o) m.was = was; else delete m.was;
    out[out.length - 1] = m;
  }
  h.knocks = out;
  return true;
}

export function parseDate(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) return isNaN(v) ? null : v;
  if (typeof v === 'number') {
    if (v > 1e11) return new Date(v); // epoch ms
    if (v > 19000000 && v < 21000000) { const s = String(v); return new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)); }
    return null;
  }
  const s = String(v).trim();
  if (/^\d{8}$/.test(s)) return new Date(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8));
  const d = new Date(s);
  return isNaN(d) ? null : d;
}

export function isNewOwner(h, now = Date.now()) {
  const d = parseDate(h.saleDate);
  if (!d) return false;
  const age = now - d.getTime();
  return age >= 0 && age < NEW_OWNER_DAYS * 864e5;
}

export function houseLabel(h) {
  if (!h) return '';
  if (h.address) return h.address;
  if (h.approx) return 'Near ' + h.approx;
  return h.source === 'pin' ? 'Dropped pin' : 'Address unknown';
}

export function daysSince(iso, now = Date.now()) {
  return (now - new Date(iso).getTime()) / 864e5;
}

/** Does house h show under map filter f? */
export function passesFilter(h, f, settings = {}, now = Date.now()) {
  switch (f) {
    case 'all': return true;
    case 'unknocked': return !isKnocked(h);
    case 'old_yellow': {
      const k = lastKnock(h);
      return h.outcome === 'no_answer' && !!k && daysSince(k.t, now) >= (settings.yellowDays || 14);
    }
    case 'old_red': {
      const k = lastKnock(h);
      return h.outcome === 'no' && !!k && daysSince(k.t, now) >= (settings.redDays || 180);
    }
    default: return h.outcome === f;
  }
}

/** Record a knock. Returns a snapshot that restore() can put back (for Undo). */
export function applyKnock(h, o, extra = {}, now = new Date()) {
  const before = snapshot(h);
  const k = { t: now.toISOString(), o, src: extra.src || 'tap' };
  for (const key of ['reason', 'summary', 'transcript']) if (extra[key]) k[key] = extra[key];
  h.knocks = [...(h.knocks || []), k];
  h.outcome = o;
  h.reason = o === 'no' ? extra.reason || null : null;
  return { before, knock: k };
}

/**
 * Changing a house's dot: does it fix the last knock, or is it a new knock?
 * A new knock only when the rep is at the door on a later day (knocking again). The same day,
 * or from anywhere else (fixing dots on the map), it changes the last knock, so the stats change too.
 */
export function knockMode(h, now = new Date(), atDoor = true) {
  const k = lastKnock(h);
  if (!k) return 'new';
  if (sameDay(k.t, now)) return 'fix';
  return atDoor ? 'new' : 'fix';
}

/** Change the last knock to outcome o (keeps its time). `same` when nothing changed. */
export function fixKnock(h, o, extra = {}, now = new Date()) {
  const before = snapshot(h);
  const k = lastKnock(h);
  const reason = o === 'no' ? extra.reason || (k.o === 'no' ? k.reason : null) || null : null;
  if (k.o === o && (o !== 'no' || !extra.reason || extra.reason === k.reason)) return { before, knock: k, same: true };
  if (!k.was) k.was = k.o;
  k.o = o;
  k.fixed = now.toISOString();
  if (reason) k.reason = reason; else delete k.reason;
  for (const key of ['summary', 'transcript']) if (extra[key]) k[key] = extra[key];
  h.outcome = o;
  h.reason = reason;
  return { before, knock: k, same: false };
}

/** Take the last dot off (a mis-tap): the house goes back to how it was before it. */
export function clearKnock(h) {
  const before = snapshot(h);
  const knocks = (h.knocks || []).slice();
  const removed = knocks.pop() || null;
  h.knocks = knocks;
  const k = knocks[knocks.length - 1];
  h.outcome = k ? k.o : null;
  h.reason = k && k.o === 'no' ? k.reason || null : null;
  return { before, removed };
}

export function snapshot(h) {
  return JSON.parse(JSON.stringify({ knocks: h.knocks || [], outcome: h.outcome || null, reason: h.reason || null, notes: h.notes || '' }));
}

export function restore(h, snap) { Object.assign(h, JSON.parse(JSON.stringify(snap))); }

/** One line describing where a house stands. */
export function statusLine(h, fmtAgo) {
  const k = lastKnock(h);
  if (!k) return 'Not knocked yet';
  const n = h.knocks.length;
  let s = OUTCOMES[h.outcome] ? OUTCOMES[h.outcome].label : 'Knocked';
  if (h.outcome === 'no' && h.reason) s += ' · ' + h.reason.toLowerCase();
  s += ' · ' + fmtAgo(k.t);
  if (n > 1) s += ` · ${n} knocks`;
  return s;
}

/** Where a yes stands with Scott. */
export function leadStage(h) {
  if (h.result) return h.result.status === 'sold' ? 'sold' : 'not_sold';
  if (h.lead && h.lead.sentAt) return 'sent';
  return 'to_send';
}
