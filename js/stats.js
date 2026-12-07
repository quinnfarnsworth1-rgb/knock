// Phase 5: numbers for the Stats tab. Pure functions over the house records.
import { sunsetAt } from './geo.js';
import { sessions } from './routing.js';
import { isDoor } from './model.js';

export const RANGES = [
  { id: 'today', label: 'Today' },
  { id: '7', label: '7 days' },
  { id: '30', label: '30 days' },
  { id: 'all', label: 'All' },
];

export function rangeStart(id, now = new Date()) {
  if (id === 'all') return 0;
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (id === 'today') return d.getTime();
  d.setDate(d.getDate() - (Number(id) - 1));
  return d.getTime();
}

const OPEN = (o) => o === 'no' || o === 'yes';
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * @param houses array of house records
 * @param zones  array of zones
 * @param opts   { from (ms), now (Date), lat, lng }
 */
export function computeStats(houses, zones, { from = 0, now = new Date(), lat = 43.54, lng = -116.56 } = {}) {
  const to = now.getTime();
  const inRange = (t) => t >= from && t <= to;
  const duskCache = new Map();
  const isDark = (d) => {
    const key = d.toDateString();
    if (!duskCache.has(key)) duskCache.set(key, sunsetAt(d, lat, lng, -6));
    const dusk = duskCache.get(key);
    return (dusk && d >= dusk) || d.getHours() < 6;
  };

  let signs = 0;
  let knocks = 0, opens = 0, yeses = 0, closes = 0, revenue = 0, darkKnocks = 0, darkOpens = 0, dayKnocks = 0, dayOpens = 0;
  const hours = Array.from({ length: 24 }, (_, h) => ({ key: h, knocks: 0, opens: 0, yeses: 0 }));
  const days = Array.from({ length: 7 }, (_, d) => ({ key: d, label: DAY_NAMES[d], knocks: 0, opens: 0, yeses: 0 }));
  const reasons = new Map();
  const times = [];
  const zoneRows = new Map(zones.map((z) => [z.id, { id: z.id, name: z.name, houses: 0, knocked: 0, knocks: 0, opens: 0, yeses: 0, closes: 0, darkKnocks: 0, darkOpens: 0, dayKnocks: 0, dayOpens: 0 }]));
  const turnarounds = [];

  for (const h of houses) {
    const zr = h.zoneId ? zoneRows.get(h.zoneId) : null;
    if (zr) { zr.houses++; if (h.knocks && h.knocks.length) zr.knocked++; }
    let sawNo = null;
    for (const k of h.knocks || []) {
      const d = new Date(k.t);
      const t = d.getTime();
      if (!isDoor(k.o)) { if (k.o === 'nosolicit' && inRange(t)) signs++; continue; } // a sign isn't a door
      if (k.o === 'no') sawNo = k;
      if (k.o === 'yes' && sawNo && inRange(t)) {
        turnarounds.push({ id: h.id, address: h.address || h.approx || 'Address unknown', noAt: sawNo.t, noReason: sawNo.reason || h.reason || null, yesAt: k.t, said: k.transcript || k.summary || '' });
        sawNo = null;
      }
      if (!inRange(t)) continue;
      const open = OPEN(k.o);
      knocks++; times.push(t);
      if (open) opens++;
      if (k.o === 'yes') yeses++;
      const hr = hours[d.getHours()]; hr.knocks++; if (open) hr.opens++; if (k.o === 'yes') hr.yeses++;
      const dy = days[d.getDay()]; dy.knocks++; if (open) dy.opens++; if (k.o === 'yes') dy.yeses++;
      if (k.o === 'no') { const r = k.reason || 'Not tagged'; reasons.set(r, (reasons.get(r) || 0) + 1); }
      const dark = isDark(d);
      if (dark) { darkKnocks++; if (open) darkOpens++; } else { dayKnocks++; if (open) dayOpens++; }
      if (zr) {
        zr.knocks++; if (open) zr.opens++; if (k.o === 'yes') zr.yeses++;
        if (dark) { zr.darkKnocks++; if (open) zr.darkOpens++; } else { zr.dayKnocks++; if (open) zr.dayOpens++; }
      }
    }
    if (h.result && h.result.status === 'sold' && inRange(new Date(h.result.at).getTime())) {
      closes++;
      revenue += Number(h.result.amount) || 0;
      if (zr) zr.closes++;
    }
  }

  times.sort((a, b) => a - b);
  const sess = sessions(times);
  const minutes = sess.reduce((m, s) => m + (s.end - s.start) / 60000 + 2, 0);

  const usedHours = hours.filter((h) => h.knocks > 0);
  const hourSpan = usedHours.length
    ? hours.slice(Math.min(...usedHours.map((h) => h.key)), Math.max(...usedHours.map((h) => h.key)) + 1)
    : [];

  // The hour with the best answer rate, among hours with enough knocks to trust.
  const trusted = hourSpan.filter((h) => h.knocks >= Math.max(3, knocks * 0.05));
  const best = trusted.length ? trusted.reduce((a, b) => (b.opens / b.knocks > a.opens / a.knocks ? b : a)) : null;

  return {
    knocks, opens, yeses, closes, revenue, signs,
    noAnswers: knocks - opens,
    nos: opens - yeses,
    doorsPerYes: yeses ? knocks / yeses : null,
    revenuePerDoor: knocks && revenue ? revenue / knocks : null,
    bestHour: best ? { key: best.key, rate: best.opens / best.knocks, knocks: best.knocks } : null,
    dark: { knocks: darkKnocks, rate: darkKnocks ? darkOpens / darkKnocks : null },
    day: { knocks: dayKnocks, rate: dayKnocks ? dayOpens / dayKnocks : null },
    openRate: knocks ? opens / knocks : null,
    yesRate: knocks ? yeses / knocks : null,
    closeRate: yeses ? closes / yeses : null,
    minutes,
    sessions: sess.length,
    minPerYes: yeses ? minutes / yeses : null,
    doorsPerHour: minutes ? knocks / (minutes / 60) : null,
    hours: hourSpan.map((h) => ({ ...h, label: hourLabel(h.key), rate: h.knocks ? h.opens / h.knocks : null })),
    days: [1, 2, 3, 4, 5, 6, 0].map((i) => days[i]).map((d) => ({ ...d, rate: d.knocks ? d.opens / d.knocks : null })),
    reasons: [...reasons].map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n),
    zones: [...zoneRows.values()].map((z) => ({
      ...z,
      openRate: z.knocks ? z.opens / z.knocks : null,
      darkRate: z.darkKnocks ? z.darkOpens / z.darkKnocks : null,
      dayRate: z.dayKnocks ? z.dayOpens / z.dayKnocks : null,
    })),
    turnarounds: turnarounds.sort((a, b) => b.yesAt.localeCompare(a.yesAt)),
  };
}

export function hourLabel(h) {
  const s = h % 12 === 0 ? 12 : h % 12;
  return s + (h < 12 ? 'a' : 'p');
}

/** Forecast for a session of `doors` knocks, from the open and yes rates seen so far. */
export function forecast(stats, doors) {
  if (!stats.knocks || !doors) return null;
  const y = doors * stats.yesRate;
  return {
    doors,
    opens: Math.round(doors * stats.openRate),
    yeses: y >= 2 ? Math.round(y) : Math.round(y * 10) / 10,
  };
}
