// Unit tests for the logic that does not need a browser.  Run: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { dist, inRing, centroid, areaM2, bboxOf, Grid, sunsetAt, lotCells, areaShape } from '../js/geo.js';
import fs from 'fs';
import { CELL, cellId, cellRing, loadBox, covered, streetOf, buildAreas, MIN_AREA_HOUSES } from '../js/areas.js';
import { analyzeTranscript, parseAppt, isCommand, learnPitch, detectReason } from '../js/analyze.js';
import { orderStops, planRoute, estimateMinPerDoor, sessions, pathLength } from '../js/routing.js';
import { computeStats, rangeStart, forecast } from '../js/stats.js';
import { housesFromOverpass, otherBuildingsFromOverpass, mergeFresh } from '../js/osm.js';
import { ADDRESS_SOURCES, addressKey, addressQueryUrl, sourcesFor, fetchAddressPoints, combineWithAddresses } from '../js/addresses.js';
import { guessMapping, featuresToHouses, mergeImported, titleCase, toFeatures } from '../js/importer.js';
import { applyKnock, restore, passesFilter, isNewOwner, houseLabel, parseDate, normalizeHouse, leadStage, NO_SOLICITING, knockMode, fixKnock, clearKnock, isDoor } from '../js/model.js';
import { cleanHookUrl, postEmail, OfflineError, GMAIL_SCRIPT } from '../js/email.js';
import { b64urlEncode, b64urlDecode, calendarLink, smsLink, fmtWhen } from '../js/util.js';

const M_LAT = 1 / 111320, M_LNG = 1 / (111320 * Math.cos(43.56 * Math.PI / 180));
const at = (dx, dy, base = { lat: 43.56, lng: -116.59 }) => ({ lat: base.lat + dy * M_LAT, lng: base.lng + dx * M_LNG });
const square = (cx, cy, half) => [[cy - half, cx - half], [cy - half, cx + half], [cy + half, cx + half], [cy + half, cx - half]];

// ---------- geo ----------
test('dist is accurate at street scale', () => {
  const a = at(0, 0), b = at(300, 400);
  assert.ok(Math.abs(dist(a, b) - 500) < 2, dist(a, b));
});

test('polygon helpers', () => {
  const r = [[0, 0], [0, 0.001], [0.001, 0.001], [0.001, 0]].map(([la, ln]) => [43.56 + la, -116.59 + ln]);
  assert.ok(inRing(43.5605, -116.5895, r));
  assert.ok(!inRing(43.562, -116.5895, r));
  const c = centroid(r);
  assert.ok(Math.abs(c[0] - 43.5605) < 1e-9 && Math.abs(c[1] + 116.5895) < 1e-9);
  const area = areaM2(r);
  assert.ok(Math.abs(area - 111.32 * 80.6 * 1) < 200, area); // ~111 m x ~80.6 m
  assert.deepEqual(bboxOf(r), { s: 43.56, w: -116.59, n: 43.561, e: -116.589 });
});

test('city limits: inside, outside, and county pockets inside the city', () => {
  const sq = (cx, cy, half) => square(cx, cy, half).map(([y, x]) => { const p = at(x, y); return [p.lat, p.lng]; });
  // Main city with a county pocket, plus a separate piece across the road.
  const shape = areaShape([[sq(0, 0, 500), sq(100, 100, 50)], [sq(1200, 0, 100)]]);
  const has = (x, y) => { const p = at(x, y); return shape.contains(p.lat, p.lng); };
  assert.ok(has(0, 0), 'middle of the city');
  assert.ok(!has(100, 100), 'county pocket inside the city counts as outside');
  assert.ok(has(200, 100), 'next to the pocket is inside');
  assert.ok(!has(800, 0), 'between the pieces is outside');
  assert.ok(has(1200, 0), 'the separate piece is inside');
  assert.ok(!has(0, 700), 'outside the city');
});

test('the bundled city limits: Nampa and the rest of the valley', () => {
  const dir = new URL('../data/cities/', import.meta.url);
  const index = JSON.parse(fs.readFileSync(new URL('index.json', dir), 'utf8'));
  for (const name of ['Nampa', 'Boise', 'Meridian', 'Caldwell', 'Eagle', 'Kuna', 'Star', 'Garden City', 'Middleton']) assert.ok(index.some((c) => c.name === name), name);
  for (const c of index) assert.ok(fs.existsSync(new URL(c.id + '.json', dir)), c.id);
  const nampa = JSON.parse(fs.readFileSync(new URL('nampa.json', dir), 'utf8'));
  const shape = areaShape(nampa.polys);
  assert.ok(shape.contains(43.5807, -116.5625), 'downtown Nampa');
  assert.ok(!shape.contains(43.6178, -116.1997), 'the Capitol in Boise');
  assert.ok(!shape.contains(43.6629, -116.6874), 'downtown Caldwell');
  // The biggest county pocket inside Nampa counts as outside.
  const holes = nampa.polys.flatMap((p) => p.slice(1)).sort((a, b) => areaM2(b) - areaM2(a));
  assert.ok(holes.length > 50, 'Nampa has many county pockets');
  const c = centroid(holes[0]);
  assert.ok(inRing(c[0], c[1], holes[0]));
  assert.ok(!shape.contains(c[0], c[1]), 'inside a county pocket');
});

test('ready-made neighborhoods: squares on a fixed grid, named after their streets', () => {
  assert.equal(streetOf('123 N Palmer Ln'), 'N Palmer Ln');
  assert.equal(streetOf('12B W Elm St'), 'W Elm St');
  assert.equal(streetOf(null), null);
  const p = at(10, 10);
  assert.equal(cellId(p.lat, p.lng), cellId(p.lat + 1e-6, p.lng + 1e-6), 'nearby points share a square');
  const ring = cellRing(cellId(p.lat, p.lng));
  assert.ok(inRing(p.lat, p.lng, ring), 'the square holds its point');
  assert.ok(Math.abs(areaM2(ring) - 250 * 250) < 6000, areaM2(ring));
  const b = loadBox(p.lat, p.lng, 750);
  assert.ok(covered([b], p.lat, p.lng, 600) && !covered([b], p.lat, p.lng, 900), 'about 750 m each way');
  assert.ok(Math.abs(b.s / CELL.lat - Math.round(b.s / CELL.lat)) < 1e-6, 'the box is whole squares');
  // 8 houses on Elm and 3 on Oak in one square; 3 houses in the next square (too few for an area).
  const houses = [];
  for (let i = 0; i < 8; i++) houses.push({ id: 'e' + i, ...at(i * 10, 5), address: `${100 + i * 2} W Elm St` });
  for (let i = 0; i < 3; i++) houses.push({ id: 'o' + i, ...at(i * 10, 30), address: `${200 + i * 2} W Oak St` });
  for (let i = 0; i < 3; i++) houses.push({ id: 'f' + i, ...at(i * 10, 600), address: `${300 + i} W Far St` });
  const areas = buildAreas(houses);
  assert.equal(areas.length, 1);
  assert.equal(areas[0].houses.length, 11);
  assert.equal(areas[0].name, 'W Elm St');
  assert.equal(buildAreas(houses, new Set(['W Elm St']))[0].name, 'W Elm St & W Oak St', 'a taken name gets the next street');
  assert.ok(MIN_AREA_HOUSES > 3);
});

test('grid finds nearest houses in order', () => {
  const g = new Grid();
  const pts = [0, 10, 25, 60].map((d, i) => ({ id: 'h' + i, ...at(d, 0) }));
  pts.forEach((p) => g.add(p));
  const near = g.near(at(0, 0), 30).map(([h]) => h.id);
  assert.deepEqual(near, ['h0', 'h1', 'h2']);
  g.remove('h0');
  assert.equal(g.near(at(0, 0), 5).length, 0);
  // moving an item re-files it
  const h = pts[3]; Object.assign(h, at(1, 0)); g.add(h);
  assert.equal(g.near(at(0, 0), 5)[0][0].id, 'h3');
});

test('end of twilight in Nampa on 1 Dec is about 5:40 pm MST', () => {
  const dusk = sunsetAt(new Date(Date.UTC(2026, 11, 1, 19)), 43.5407, -116.5635, -6);
  const sunset = sunsetAt(new Date(Date.UTC(2026, 11, 1, 19)), 43.5407, -116.5635, -0.833);
  // MST = UTC-7. Published Boise values: sunset ~5:10 pm, civil dusk ~5:41 pm (Nampa ~1 min later).
  const mst = (d) => (d.getUTCHours() - 7 + 24) % 24 + d.getUTCMinutes() / 60;
  assert.ok(Math.abs(mst(sunset) - (17 + 11 / 60)) < 0.2, 'sunset ' + sunset.toISOString());
  assert.ok(Math.abs(mst(dusk) - (17 + 42 / 60)) < 0.2, 'dusk ' + dusk.toISOString());
});

// ---------- voice analysis ----------
test('voice analysis: outcomes, reasons, appointments', () => {
  const now = new Date(2026, 11, 1, 15, 0);
  const cases = [
    [["Hi, we're doing free epoxy quotes this week", "We're not interested, thanks"], 'no', 'Not interested'],
    [['How much would it cost for a two car garage', 'Sounds good, send me a quote'], 'yes', null],
    [['I need to talk to my wife', 'come back tomorrow at 5'], 'no_answer', null],
    [['We rent the house'], 'no', 'Renting'],
    [['the price is too high for us'], 'no', 'Too expensive'],
    [['we already did ours last year'], 'no', 'Already done'],
    [['maybe in the spring, leave a card'], 'no_answer', null],
    [['okay thanks bye'], null, null],
  ];
  for (const [said, outcome, reason] of cases) {
    const a = analyzeTranscript(said, now);
    assert.equal(a.outcome, outcome, JSON.stringify(said));
    assert.equal(a.reason, reason, JSON.stringify(said));
  }
  const a = analyzeTranscript(['I need to talk to my wife', 'come back tomorrow at 5'], now);
  assert.equal(a.appt.at.getTime(), new Date(2026, 11, 2, 17, 0).getTime());
  assert.match(a.summary, /^Come back later — tomorrow at 5\. Mentioned spouse/);
  const y = analyzeTranscript(['How much would it cost for a two car garage'], now);
  assert.match(y.summary, /2-car garage/);
});

test('appointment times', () => {
  const now = new Date(2026, 11, 1, 15, 0); // Tuesday 3 pm
  const t = (s) => { const a = parseAppt(s, now); return a && [a.at.getDate(), a.at.getHours(), a.at.getMinutes()]; };
  assert.deepEqual(t('come back at 6:30'), [1, 18, 30]);
  assert.deepEqual(t('stop by tomorrow'), [2, 17, 0]);
  assert.deepEqual(t('come back friday at 10 am'), [4, 10, 0]);
  assert.deepEqual(t('come back this weekend'), [5, 10, 0]);
  assert.deepEqual(t('come back tonight at 8'), [1, 20, 0]);
  assert.deepEqual(t('swing by in an hour'), [1, 16, 0]);
  assert.equal(t('we did it about 2 years ago'), null);
  assert.equal(t('hello there'), null);
});

test('commands only match short stand-alone phrases', () => {
  assert.ok(isCommand('Next door', 'next door'));
  assert.ok(isCommand('okay next door', 'next door'));
  assert.ok(!isCommand('my neighbor next door got one done last year', 'next door'));
  assert.ok(isCommand('No answer.', 'no answer'));
  assert.ok(isCommand('mark yes', 'mark yes'));
});

test('the rep\'s own pitch is learned and ignored', () => {
  const pitchLine = 'hi there we are doing free epoxy quotes this week in the neighborhood would you be interested';
  const docs = ['not interested', 'sure', 'maybe later', 'no thanks', 'we rent', 'how much'].map((x) => pitchLine + ' ' + x);
  const pitch = learnPitch(docs);
  assert.ok(pitch.size > 5);
  assert.equal(analyzeTranscript([pitchLine, 'no thanks'], new Date(), { pitch }).outcome, 'no');
  assert.equal(analyzeTranscript([pitchLine, 'oh how much is it for a three car'], new Date(), { pitch }).outcome, 'yes');
  assert.equal(learnPitch(docs.slice(0, 2)).size, 0, 'needs a few doors before learning');
});

test('reason detection', () => {
  assert.equal(detectReason('we are selling the house'), 'Moving soon');
  assert.equal(detectReason("I'll do it myself"), 'Do it myself');
  assert.equal(detectReason('nice weather'), null);
});

// ---------- model ----------
test('knock, undo, filters, new owner', () => {
  const h = { id: 'h', knocks: [], outcome: null };
  const { before } = applyKnock(h, 'no_answer', {}, new Date(Date.now() - 20 * 864e5));
  assert.equal(h.outcome, 'no_answer');
  assert.ok(passesFilter(h, 'old_yellow', { yellowDays: 14 }));
  assert.ok(!passesFilter(h, 'old_yellow', { yellowDays: 30 }));
  assert.ok(passesFilter(h, 'no_answer') && !passesFilter(h, 'unknocked'));
  applyKnock(h, 'nosolicit', {});
  assert.equal(h.outcome, 'nosolicit');
  assert.ok(passesFilter(h, 'nosolicit'));
  assert.ok(!passesFilter({ ...h, knocks: [{ t: '2020-01-01T00:00:00Z', o: 'nosolicit' }] }, 'old_red', { redDays: 180 }), 'no-soliciting houses are never suggested again');
  restore(h, before);
  assert.equal(h.outcome, null);
  assert.equal(h.knocks.length, 0);
  assert.ok(isNewOwner({ saleDate: new Date(Date.now() - 100 * 864e5).toISOString() }));
  assert.ok(!isNewOwner({ saleDate: '2019-05-01' }));
  assert.equal(parseDate(20250315).getMonth(), 2);
  assert.equal(houseLabel({ approx: '123 Main St' }), 'Near 123 Main St');
});

// ---------- routing ----------
test('orderStops walks a street in order', () => {
  const stops = [5, 1, 9, 3, 7, 2, 8, 4, 6].map((i) => ({ id: 's' + i, ...at(i * 20, 0) }));
  const ordered = orderStops(at(0, 0), stops).map((s) => s.id);
  assert.deepEqual(ordered, ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9']);
  assert.ok(Math.abs(pathLength(at(0, 0), orderStops(at(0, 0), stops)) - 180) < 2);
});

test('2-opt removes a crossing', () => {
  // Two rows of houses; a pure nearest-neighbour walk zigzags, 2-opt should not be worse.
  const stops = [];
  for (let i = 0; i < 10; i++) { stops.push({ id: 'a' + i, ...at(i * 25, 0) }); stops.push({ id: 'b' + i, ...at(i * 25, 40) }); }
  const p = orderStops(at(-10, 20), stops);
  assert.equal(p.length, 20);
  assert.ok(pathLength(at(-10, 20), p) < 25 * 9 * 2 + 40 * 3 + 60, pathLength(at(-10, 20), p));
});

test('planRoute picks the nearest unworked zone and sizes it to the hours', () => {
  const zoneA = { id: 'A', name: 'A', ring: square(at(0, 0).lng, at(0, 0).lat, 0.001) };
  const zoneB = { id: 'B', name: 'B', ring: square(at(3000, 0).lng, at(3000, 0).lat, 0.001) };
  const houses = [];
  for (let i = 0; i < 40; i++) houses.push({ id: 'a' + i, zoneId: 'A', knocks: i < 30 ? [{ t: '2026-11-01T18:00:00Z', o: 'no' }] : [], ...at((i % 8) * 15 - 50, Math.floor(i / 8) * 20 - 40) });
  for (let i = 0; i < 40; i++) houses.push({ id: 'b' + i, zoneId: 'B', knocks: [], ...at(3000 + (i % 8) * 15 - 50, Math.floor(i / 8) * 20 - 40) });
  const plan = planRoute({ houses, zones: [zoneA, zoneB], from: at(0, 0), minutes: 60, minPerDoor: 2 });
  assert.equal(plan.target, 30);
  assert.equal(plan.ids.length, 30);
  assert.deepEqual(plan.zoneIds, ['B'], 'zone A is mostly worked, so B is chosen even though it is farther');
  // With only 10 minutes, still fine
  assert.equal(planRoute({ houses, zones: [zoneA, zoneB], from: at(0, 0), minutes: 10, minPerDoor: 2 }).ids.length, 5);
});

test('pace estimate and sessions', () => {
  const start = Date.UTC(2026, 10, 2, 23);
  const houses = Array.from({ length: 30 }, (_, i) => ({ knocks: [{ t: new Date(start + i * 3 * 60000).toISOString(), o: 'no' }] }));
  assert.equal(estimateMinPerDoor(houses), 3);
  assert.equal(sessions([0, 60000, 2 * 3600e3]).length, 2);
});

// ---------- stats ----------
test('stats: funnel, rates, hours, reasons, turnarounds, after dark', () => {
  const day = (h, m = 0) => new Date(2026, 10, 2, h, m).toISOString(); // Mon 2 Nov 2026, local time
  const houses = [
    { id: '1', zoneId: 'Z', knocks: [{ t: day(16), o: 'no_answer' }] },
    { id: '2', zoneId: 'Z', knocks: [{ t: day(16, 5), o: 'no', reason: 'Renting' }] },
    { id: '3', zoneId: 'Z', knocks: [{ t: day(16, 10), o: 'yes' }], result: { status: 'sold', amount: 2400, at: day(20) } },
    { id: '4', zoneId: 'Z', knocks: [{ t: day(10), o: 'no', reason: 'Bad time' }, { t: day(19), o: 'yes', transcript: 'ok how much is it' }] },
    { id: '5', zoneId: null, knocks: [{ t: day(19, 30), o: 'no' }] },
  ];
  const st = computeStats(houses, [{ id: 'Z', name: 'Zed', ring: [] }], { from: 0, now: new Date(2026, 10, 3) });
  assert.equal(st.knocks, 6);
  assert.equal(st.opens, 5);
  assert.equal(st.yeses, 2);
  assert.equal(st.closes, 1);
  assert.equal(st.revenue, 2400);
  assert.equal(Math.round(st.openRate * 100), 83);
  assert.deepEqual(st.reasons.map((r) => r.label).sort(), ['Bad time', 'Not tagged', 'Renting']);
  assert.equal(st.noAnswers, 1);
  assert.equal(st.nos, 3);
  assert.equal(st.doorsPerYes, 3);
  assert.equal(st.revenuePerDoor, 400);
  assert.equal(st.dark.knocks + st.day.knocks, 6);
  assert.equal(st.turnarounds.length, 1);
  assert.equal(st.turnarounds[0].said, 'ok how much is it');
  const z = st.zones[0];
  assert.equal(z.knocks, 5);
  assert.equal(z.darkKnocks, 1, 'the 7 pm knock in November is after dark');
  assert.equal(st.hours[0].label, '10a');
  assert.equal(st.days.find((d) => d.label === 'Mon').knocks, 6);
  const fc = forecast(st, 60);
  assert.equal(fc.opens, 50);
  assert.equal(rangeStart('all'), 0);
  assert.equal(new Date(rangeStart('7', new Date(2026, 10, 10, 12))).getDate(), 4);
});

// ---------- OpenStreetMap houses ----------
test('housesFromOverpass keeps homes, joins addresses, drops sheds and shops', () => {
  const b = (id, dx, dy, tags, half = 7) => ({ type: 'way', id, tags: { building: 'house', ...tags }, geometry: square(at(dx, dy).lng, at(dx, dy).lat, half * M_LAT).map(([la, ln]) => ({ lat: la, lon: ln })) });
  const json = {
    elements: [
      b(1, 0, 0, { 'addr:housenumber': '101', 'addr:street': 'Elm St' }),
      b(2, 30, 0, {}),
      { type: 'node', id: 10, lat: at(30, 0).lat, lon: at(30, 0).lng, tags: { 'addr:housenumber': '103', 'addr:street': 'Elm St' } },
      b(3, 60, 0, { building: 'garage' }),
      b(4, 90, 0, { shop: 'convenience' }),
      b(5, 120, 0, { building: 'yes' }, 2), // a shed, too small
      { type: 'node', id: 11, lat: at(150, 0).lat, lon: at(150, 0).lng, tags: { 'addr:housenumber': '109', 'addr:street': 'Elm St' } },
      { type: 'node', id: 12, lat: at(180, 0).lat, lon: at(180, 0).lng, tags: { 'addr:housenumber': '111', name: 'Corner Store', shop: 'yes' } },
      b(6, 0, 500, { 'addr:housenumber': '999' }), // outside the zone
    ],
  };
  const ring = square(at(90, 0).lng, at(90, 0).lat, 150 * M_LAT * 1.5).map(([la, ln]) => [la, ln]);
  const hs = housesFromOverpass(json, ring);
  const byId = Object.fromEntries(hs.map((h) => [h.id, h]));
  assert.deepEqual(Object.keys(byId).sort(), ['osm-n11', 'osm-w1', 'osm-w2']);
  assert.equal(byId['osm-w2'].address, '103 Elm St', 'address point joined to its building');
  assert.equal(byId['osm-n11'].address, '109 Elm St');
  const merged = mergeFresh({ ...byId['osm-w1'], moved: true, lat: 1, knocks: [{ o: 'no' }] }, byId['osm-w1']);
  assert.equal(merged.lat, 1, 'a house the rep moved keeps its spot');
  assert.equal(merged.knocks.length, 1);
});

// ---------- county import ----------
test('county import guesses columns, builds houses, and enriches existing ones', () => {
  const keys = ['OBJECTID', 'PARCEL_ID', 'OWNER_ADDR', 'SITUS_ADDR', 'SALE_DATE', 'ACRES'];
  assert.deepEqual(guessMapping(keys), { full: 'SITUS_ADDR', num: '', street: '', parcel: 'PARCEL_ID', sale: 'SALE_DATE' });
  assert.deepEqual(guessMapping(['ADDNUM', 'STREETNAME', 'PIN']), { full: '', num: 'ADDNUM', street: 'STREETNAME', parcel: 'PIN', sale: '' });
  const poly = (dx, dy) => ({ type: 'Polygon', coordinates: [square(at(dx, dy).lng, at(dx, dy).lat, 12 * M_LAT).map(([la, ln]) => [ln, la])] });
  const fc = { type: 'FeatureCollection', features: [
    { type: 'Feature', geometry: poly(0, 0), properties: { PARCEL_ID: 'R100', SITUS_ADDR: '101 ELM ST', SALE_DATE: '2026-06-01' } },
    { type: 'Feature', geometry: poly(40, 0), properties: { PARCEL_ID: 'R101', SITUS_ADDR: '', SALE_DATE: null } },
    { type: 'Feature', geometry: poly(80, 0), properties: { PARCEL_ID: 'R102', SITUS_ADDR: '105 NW ELM ST', SALE_DATE: '2015-01-01' } },
    { type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[500000, 4800000], [500010, 4800000], [500010, 4800010]]] }, properties: { PARCEL_ID: 'R9', SITUS_ADDR: '1 X' } },
  ] };
  const feats = toFeatures(fc);
  const { houses, skipped, badCoords } = featuresToHouses(feats, guessMapping(keys), { requireAddress: true });
  assert.equal(houses.length, 2);
  assert.equal(skipped, 1);
  assert.equal(badCoords, 1, 'projected coordinates are refused, not misplaced');
  assert.equal(houses[0].address, '101 Elm St');
  assert.equal(houses[1].address, '105 NW Elm St');
  assert.equal(titleCase('Mixed Case'), 'Mixed Case');
  const g = new Grid();
  const existing = [{ id: 'osm-w1', ...at(1, 1), address: null, knocks: [{ o: 'yes' }] }];
  existing.forEach((h) => g.add(h));
  const { add, update } = mergeImported(houses, existing, g);
  assert.equal(add.length, 1);
  assert.equal(update.length, 1);
  assert.equal(update[0].id, 'osm-w1');
  assert.equal(update[0].parcelId, 'R100');
  assert.equal(update[0].address, '101 Elm St');
  assert.equal(update[0].knocks.length, 1, 'knocks are kept');
});

// ---------- util ----------
test('links and encoding', () => {
  const obj = { id: 'x', a: '12 Ñandú Way', amt: 2400 };
  assert.deepEqual(b64urlDecode(b64urlEncode(obj)), obj);
  assert.ok(!/[+/=]/.test(b64urlEncode(obj)));
  const cal = calendarLink({ title: 'Epoxy', start: '2026-12-02T00:00:00.000Z' });
  assert.match(cal, /dates=20261202T000000Z%2F20261202T003000Z/);
  assert.equal(smsLink('(208) 555-0100', 'hi there'), 'sms:2085550100?&body=hi%20there');
  assert.match(fmtWhen(new Date(2026, 11, 2, 17), new Date(2026, 11, 1, 15)), /^Tomorrow 5:00 pm$/);
});

// ---------- three colours, lots ----------
test('old records upgrade to three colours', () => {
  const h = { id: 'x', outcome: 'follow_up', knocks: [{ t: '2026-11-01T18:00:00Z', o: 'follow_up' }], followUpAt: 'x', maybe: true, pendingAppt: {}, sign: false };
  assert.ok(normalizeHouse(h));
  assert.equal(h.outcome, 'no_answer');
  assert.equal(h.knocks[0].o, 'no_answer');
  assert.ok(!('followUpAt' in h) && !('maybe' in h) && !('pendingAppt' in h) && !('sign' in h));
  const s = { id: 'y', outcome: null, knocks: [], sign: true };
  normalizeHouse(s);
  assert.equal(s.outcome, 'nosolicit');
  assert.equal(s.reason, null);
  // Signs saved by versions up to 14 (a "no" with the sign reason) become the black dot; nothing else changes.
  const v14 = { id: 'v', outcome: 'no', reason: NO_SOLICITING, notes: 'dog', knocks: [{ t: '2026-12-03T01:00:00Z', o: 'no_answer', src: 'tap' }, { t: '2026-12-04T01:00:00Z', o: 'no', src: 'tap', reason: NO_SOLICITING }] };
  assert.ok(normalizeHouse(v14));
  assert.deepEqual(v14, { id: 'v', outcome: 'nosolicit', reason: null, notes: 'dog', knocks: [{ t: '2026-12-03T01:00:00Z', o: 'no_answer', src: 'tap' }, { t: '2026-12-04T01:00:00Z', o: 'nosolicit', src: 'tap' }] });
  const plainNo = { id: 'n', outcome: 'no', reason: 'Renting', knocks: [{ t: '2026-12-04T01:00:00Z', o: 'no', reason: 'Renting' }] };
  assert.ok(!normalizeHouse(plainNo), 'other nos are left alone');
  assert.ok(!normalizeHouse({ id: 'z', outcome: 'yes', knocks: [{ o: 'yes' }] }), 'up-to-date records are left alone');
});

test('lead stages', () => {
  assert.equal(leadStage({ outcome: 'yes' }), 'to_send');
  assert.equal(leadStage({ outcome: 'yes', lead: { sentAt: 'x' } }), 'sent');
  assert.equal(leadStage({ outcome: 'yes', result: { status: 'sold' } }), 'sold');
  assert.equal(leadStage({ outcome: 'yes', result: { status: 'not_sold' } }), 'not_sold');
});

test('each house gets its own lot, and the lots fill the zone', () => {
  const items = [];
  for (let i = 0; i < 10; i++) { items.push({ id: 'n' + i, ...at(i * 25, 20) }); items.push({ id: 's' + i, ...at(i * 25, -20) }); }
  const ring = [[-30, -60], [260, -60], [260, 60], [-30, 60]].map(([x, y]) => { const p = at(x, y); return [p.lat, p.lng]; });
  const cells = lotCells(items, ring);
  assert.equal(cells.size, 20);
  let total = 0;
  for (const c of cells.values()) total += areaM2(c);
  assert.ok(Math.abs(total - areaM2(ring)) / areaM2(ring) < 0.01, `lots cover the zone: ${total} vs ${areaM2(ring)}`);
  for (const h of items) assert.ok(inRing(h.lat, h.lng, cells.get(h.id)), 'every house sits inside its own lot');
  const mid = areaM2(cells.get('n5'));
  assert.ok(mid > 1300 && mid < 1700, `an inside lot is about 25 m x 60 m: ${mid}`);
});

// ---------- official address lists (City of Nampa, Ada County) ----------
test('address list: formats, skips flats, matches spelling variants', () => {
  const [nampa, ada] = ADDRESS_SOURCES;
  assert.equal(nampa.address({ SiteAddres: '2319 E Cinnamon Ln' }), '2319 E Cinnamon Ln');
  assert.equal(nampa.address({ SiteAddres: '1313 S Ivy St Apt 102' }), null);
  assert.equal(nampa.address({ SiteAddres: '1815 S Juniper St Apt F41' }), null);
  assert.equal(nampa.address({ SiteAddres: 'S Ivy St' }), null);
  assert.equal(ada.address({ AddNum: 17, AddSfx: '', StPreDir: 'N', StName: 'MAIN', StSuffix: 'ST', StPostDir: '', PrUnitID: '' }), '17 N Main St');
  assert.equal(ada.address({ AddNum: 626, StPreDir: 'N', StName: 'CARSWELL', StSuffix: 'WAY', PrUnitID: '          ' }), '626 N Carswell Way');
  assert.equal(ada.address({ AddNum: 9, StName: 'MAIN', StSuffix: 'ST', PrUnitID: '4' }), null);
  assert.equal(addressKey('123 North Main Street'), addressKey('123 N. Main St'));
  assert.notEqual(addressKey('123 N Main St'), addressKey('125 N Main St'));
  const nampaBox = loadBox(43.555, -116.539), starBox = loadBox(43.692, -116.493), boiseBox = loadBox(43.615, -116.2);
  assert.deepEqual(sourcesFor(starBox).map((s) => s.id), ['ada']);
  assert.ok(sourcesFor(nampaBox).some((s) => s.id === 'nampa'));
  assert.deepEqual(sourcesFor(loadBox(43.0, -117.5)), []);
  assert.ok(sourcesFor(boiseBox).some((s) => s.id === 'ada'));
  const u = new URL(addressQueryUrl(nampa, nampaBox, 2000));
  assert.equal(u.searchParams.get('resultOffset'), '2000');
  assert.equal(u.searchParams.get('outSR'), '4326');
  assert.equal(u.searchParams.get('geometry'), [nampaBox.w, nampaBox.s, nampaBox.e, nampaBox.n].join(','));
});

test('address list fills the map: new houses, missing numbers, no duplicates, no shops', () => {
  const outline = (x, y) => { const c = at(x, y); return [[c.lat - 6 * M_LAT, c.lng - 7 * M_LNG], [c.lat - 6 * M_LAT, c.lng + 7 * M_LNG], [c.lat + 6 * M_LAT, c.lng + 7 * M_LNG], [c.lat + 6 * M_LAT, c.lng - 7 * M_LNG]]; };
  const map = [
    { id: 'osm-w1', ...at(0, 0), outline: outline(0, 0), address: '100 W Elm St', source: 'osm' },
    { id: 'osm-w2', ...at(25, 0), outline: outline(25, 0), address: null, source: 'osm' },
  ];
  const known = [{ id: 'osm-w3', ...at(50, 0), outline: outline(50, 0), address: null, source: 'osm', knocks: [{ o: 'no' }] }];
  const pt = (x, y, address) => ({ ...at(x, y), address, src: 'nampa' });
  const points = [
    pt(1, 1, '100 West Elm Street'), // same as map house 1
    pt(25, 2, '102 W Elm St'), // inside map house 2, which has no number
    pt(50, 1, '104 W Elm St'), // inside a stored house with no number
    pt(0, 200, '300 E Sunflower Dr'), pt(25, 200, '302 E Sunflower Dr'), // a street the map hasn't drawn
    pt(25, 200, '302 E Sunflower Dr'), // listed twice
    pt(-60, 0, '90 W Elm St'), // inside the corner shop
  ];
  const shop = { ...at(-60, 0), outline: outline(-60, 0) };
  const out = combineWithAddresses(map, points, { known, others: [shop] });
  const by = Object.fromEntries(out.map((h) => [h.address, h]));
  assert.equal(map[1].address, '102 W Elm St', 'a map building gets its missing house number');
  assert.equal(by['104 W Elm St'].id, 'osm-w3', 'a stored house gets its number, keeping its id');
  assert.deepEqual(by['104 W Elm St'].knocks, [{ o: 'no' }]);
  assert.equal(known[0].address, null, 'stored houses are copied, not changed in place');
  assert.ok(by['300 E Sunflower Dr'] && by['302 E Sunflower Dr'], 'houses the map lacks are added');
  assert.equal(by['300 E Sunflower Dr'].source, 'address');
  assert.equal(by['300 E Sunflower Dr'].id, 'adr-nampa-300-e-sunflower-dr');
  assert.equal(out.filter((h) => h.address === '302 E Sunflower Dr').length, 1, 'no duplicates');
  assert.equal(out.filter((h) => /Elm/.test(h.address) && h.source === 'address').length, 0, 'no copy of a house the map has');
  assert.ok(!by['90 W Elm St'], 'an address inside a shop is left out');
  assert.equal(out.length, 5);
  const ring = [[at(-100, -50).lat, at(-100, -50).lng], [at(-100, 50).lat, at(-100, 50).lng], [at(100, 50).lat, at(100, 50).lng], [at(100, -50).lat, at(100, -50).lng]];
  assert.ok(!combineWithAddresses([], points, { ring }).some((h) => /Sunflower/.test(h.address)), 'only addresses inside the area');
});

test('address list: pages through big areas and survives one source failing', async () => {
  const box = loadBox(43.52, -116.52); // both Nampa and Ada County
  const calls = [];
  const fake = async (url) => {
    calls.push(url);
    if (url.includes('services2')) return { ok: false, status: 500, json: async () => ({}) };
    const off = Number(new URL(url).searchParams.get('resultOffset'));
    const n = off === 0 ? 2000 : 7;
    const features = Array.from({ length: n }, (_, i) => ({ attributes: { SiteAddres: `${off + i + 1} E Test St` }, geometry: { x: -116.52, y: 43.52 } }));
    return { ok: true, status: 200, json: async () => ({ features, exceededTransferLimit: off === 0 }) };
  };
  const pts = await fetchAddressPoints(box, { fetchImpl: fake });
  assert.equal(pts.length, 2007);
  assert.equal(calls.filter((u) => u.includes('utility')).length, 2);
  await assert.rejects(fetchAddressPoints(box, { fetchImpl: async () => { throw new Error('offline'); } }));
  assert.equal(await fetchAddressPoints(loadBox(43.0, -117.5), { fetchImpl: fake }), null);
});

// ---------- changing dots ----------
test('changing a dot: same day or away from the house fixes the knock; at the door later is a new knock', () => {
  const day1 = new Date(2026, 11, 3, 17, 0), later1 = new Date(2026, 11, 3, 19, 30), day2 = new Date(2026, 11, 5, 17, 0);
  const h = { id: 'h', knocks: [], outcome: null };
  assert.equal(knockMode(h, day1, true), 'new');
  applyKnock(h, 'no_answer', {}, day1);
  assert.equal(knockMode(h, later1, true), 'fix', 'the same day it is a change');
  assert.equal(knockMode(h, day2, false), 'fix', 'from the couch it is a change');
  assert.equal(knockMode(h, day2, true), 'new', 'at the door on a later day it is knocking again');
  const r = fixKnock(h, 'no', { reason: 'Renting' }, later1);
  assert.ok(!r.same);
  assert.equal(h.knocks.length, 1);
  assert.deepEqual([h.outcome, h.reason, h.knocks[0].o, h.knocks[0].reason, h.knocks[0].was, h.knocks[0].t], ['no', 'Renting', 'no', 'Renting', 'no_answer', day1.toISOString()]);
  assert.ok(fixKnock(h, 'no', {}, later1).same, 'the same dot again changes nothing');
  fixKnock(h, 'yes', {}, later1);
  assert.deepEqual([h.outcome, h.reason, h.knocks[0].reason], ['yes', null, undefined]);
  // Stats follow the change: one door, a yes.
  const st = computeStats([h], [], { from: 0, now: new Date(2026, 11, 6) });
  assert.deepEqual([st.knocks, st.yeses, st.noAnswers, st.nos], [1, 1, 0, 0]);
  // Undo puts it back.
  const r2 = fixKnock(h, 'no_answer', {}, later1);
  restore(h, r2.before);
  assert.equal(h.outcome, 'yes');
});

test('clear dot takes the last dot off; signs are not doors', () => {
  const h = { id: 'h', knocks: [], outcome: null };
  applyKnock(h, 'no_answer', {}, new Date(2026, 11, 3, 17));
  applyKnock(h, 'no', { reason: 'Renting' }, new Date(2026, 11, 5, 17));
  let r = clearKnock(h);
  assert.equal(r.removed.o, 'no');
  assert.deepEqual([h.outcome, h.reason, h.knocks.length], ['no_answer', null, 1]);
  clearKnock(h);
  assert.deepEqual([h.outcome, h.knocks.length], [null, 0]);
  restore(h, r.before);
  assert.deepEqual([h.outcome, h.reason, h.knocks.length], ['no', 'Renting', 2]);
  assert.ok(isDoor('no_answer') && isDoor('no') && isDoor('yes') && !isDoor('nosolicit'));
  const sign = { id: 's', knocks: [{ t: new Date(2026, 11, 5, 17).toISOString(), o: 'nosolicit' }], outcome: 'nosolicit' };
  const st = computeStats([h, sign], [], { from: 0, now: new Date(2026, 11, 6) });
  assert.deepEqual([st.knocks, st.signs, st.nos, st.noAnswers], [2, 1, 1, 1]);
  assert.ok(!st.reasons.some((x) => /soliciting/i.test(x.label)), 'signs are not a reason for no');
});

// ---------- Gmail hookup ----------
test('gmail hookup: address check, sending, no signal, sign-in page', async () => {
  assert.equal(cleanHookUrl(' https://script.google.com/macros/s/AKfy_c-1/exec '), 'https://script.google.com/macros/s/AKfy_c-1/exec');
  assert.equal(cleanHookUrl('https://script.google.com/a/macros/acme.com/s/AKfy/exec?x=1'), 'https://script.google.com/a/macros/acme.com/s/AKfy/exec');
  assert.equal(cleanHookUrl('https://script.google.com/macros/s/AKfy/dev'), null);
  assert.equal(cleanHookUrl('https://example.com/macros/s/AKfy/exec'), null);
  assert.doesNotThrow(() => new Function(GMAIL_SCRIPT), 'the Apps Script code parses');
  assert.match(GMAIL_SCRIPT, /function doPost\(e\)/);
  assert.match(GMAIL_SCRIPT, /MailApp\.sendEmail/);
  const seen = [];
  const ok = async (url, init) => { seen.push([url, init]); return new Response(JSON.stringify({ ok: true, to: 'scott@example.com' }), { status: 200 }); };
  const j = await postEmail('https://script.google.com/macros/s/A/exec', { key: 'k'.repeat(20), id: 'mail-1', to: 'scott@example.com', subject: 's', body: 'b' }, { fetchImpl: ok });
  assert.equal(j.to, 'scott@example.com');
  assert.equal(seen[0][1].method, 'POST');
  assert.equal(typeof seen[0][1].body, 'string', 'a plain-text body (no preflight)');
  assert.equal(JSON.parse(seen[0][1].body).id, 'mail-1');
  await assert.rejects(postEmail('u', {}, { fetchImpl: async () => { throw new TypeError('Failed to fetch'); } }), OfflineError);
  let calls = 0;
  const keepaliveRefused = async (url, init) => { calls++; if (init.keepalive) throw new TypeError('keepalive'); return new Response('{"ok":true,"to":"a@b.co"}'); };
  assert.equal((await postEmail('u', {}, { fetchImpl: keepaliveRefused })).to, 'a@b.co');
  assert.equal(calls, 2, 'tried again without keepalive');
  await assert.rejects(postEmail('u', {}, { fetchImpl: async () => new Response('<html>Sign in</html>', { status: 200 }) }), /Anyone/);
  await assert.rejects(postEmail('u', {}, { fetchImpl: async () => new Response('{"ok":false,"error":"Bad key"}') }), /Bad key/);
});

test('dots changed in version 14 (extra knocks the same day) become one knock; originals kept', () => {
  const t = (d, h, m = 0) => new Date(2026, 11, d, h, m).toISOString();
  const h = { id: 'm', outcome: 'yes', reason: null, knocks: [
    { t: t(3, 17), o: 'no_answer', src: 'tap' },
    { t: t(4, 17), o: 'no', src: 'voice', reason: 'Renting', summary: 'Renting', transcript: 'we rent' },
    { t: t(4, 17, 5), o: 'no_answer', src: 'tap' },
    { t: t(4, 19), o: 'yes', src: 'tap' },
  ] };
  const orig = JSON.parse(JSON.stringify(h.knocks));
  assert.ok(normalizeHouse(h));
  assert.deepEqual(h.oldKnocks, orig, 'the original knocks are kept');
  assert.equal(h.knocks.length, 2);
  assert.deepEqual(h.knocks[0], orig[0]);
  assert.deepEqual(h.knocks[1], { t: t(4, 17), o: 'yes', src: 'tap', fixed: t(4, 19), was: 'no', summary: 'Renting', transcript: 'we rent' });
  assert.equal(h.outcome, 'yes');
  assert.ok(!normalizeHouse(h), 'runs once');
  const st = computeStats([h], [], { from: 0, now: new Date(2026, 11, 6) });
  assert.deepEqual([st.knocks, st.yeses, st.nos, st.noAnswers], [2, 1, 0, 1]);
  const twoDays = { id: 'd', outcome: 'no', knocks: [{ t: t(3, 17), o: 'no_answer' }, { t: t(5, 17), o: 'no' }] };
  assert.ok(!normalizeHouse(twoDays) && !twoDays.oldKnocks, 'knocks on different days are left alone');
});
