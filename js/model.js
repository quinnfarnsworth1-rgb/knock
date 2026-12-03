// The house data model and the rules that read it. Pure functions (no DOM, no storage).
//
// House record (kept deliberately small):
// {
//   id, lat, lng, address, approx?, parcelId?, zoneId, source: 'osm'|'county'|'pin',
//   outline?: [[lat,lng],...], saleDate?, moved?, addrEdited?,
//   outcome: null | 'no_answer' | 'no' | 'yes',            three colours: yellow, red, green
//   knocks: [{ t, o, src: 'tap'|'voice', reason?, summary?, transcript? }],
//   notes?, reason?, lead?: { name, phone, email, garage, measure, sentAt },
//   result?: { status: 'sold'|'not_sold', amount?, at }
// }

export const OUTCOMES = {
  no_answer: { label: 'No answer', color: '#f0b400', name: 'Yellow' },
  no: { label: 'No', color: '#e03131', name: 'Red' },
  yes: { label: 'Yes', color: '#2b8a3e', name: 'Green' },
};

export const NO_SOLICITING = 'No soliciting sign';
export const REASONS = ['Not interested', 'Too expensive', 'Renting', 'Already done', 'Just moved in', 'Moving soon', 'Do it myself', 'Bad time', NO_SOLICITING];

export const FILTERS = [
  { id: 'all', label: 'Everything' },
  { id: 'unknocked', label: 'Not knocked yet' },
  { id: 'no_answer', label: 'No answer', color: OUTCOMES.no_answer.color },
  { id: 'no', label: 'No', color: OUTCOMES.no.color },
  { id: 'yes', label: 'Yes', color: OUTCOMES.yes.color },
  { id: 'old_yellow', label: 'No answer, worth another try', revisit: true },
  { id: 'old_red', label: 'Old nos, worth another try', revisit: true },
];

export const NEW_OWNER_DAYS = 365;

export const isKnocked = (h) => !!(h.knocks && h.knocks.length);
export const lastKnock = (h) => (h.knocks && h.knocks.length ? h.knocks[h.knocks.length - 1] : null);

/** Bring records saved by an older version up to date (follow-ups became "No answer"; sign flags became red). */
export function normalizeHouse(h) {
  let changed = false;
  for (const k of h.knocks || []) if (k.o === 'follow_up') { k.o = 'no_answer'; changed = true; }
  if (h.outcome === 'follow_up') { h.outcome = 'no_answer'; changed = true; }
  if (h.sign && h.outcome !== 'no') {
    h.knocks = [...(h.knocks || []), { t: new Date().toISOString(), o: 'no', src: 'tap', reason: NO_SOLICITING }];
    h.outcome = 'no'; h.reason = NO_SOLICITING; changed = true;
  }
  for (const key of ['sign', 'followUpAt', 'maybe', 'pendingAppt']) if (key in h) { delete h[key]; changed = true; }
  return changed;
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
      return h.outcome === 'no' && h.reason !== NO_SOLICITING && !!k && daysSince(k.t, now) >= (settings.redDays || 180);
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
  if (h.outcome === 'no' && h.reason) s += ' · ' + (h.reason === NO_SOLICITING ? 'no soliciting' : h.reason.toLowerCase());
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
