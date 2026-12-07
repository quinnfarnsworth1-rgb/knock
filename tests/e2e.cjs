// End-to-end test: drives the real app in a phone-sized Chromium with fake GPS,
// a fake map service, a fake microphone and Scott's page. Run: node tests/e2e.cjs
// Screenshots land in tests/screens/.
process.env.TZ = 'America/Boise'; // same clock as the browser below
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SHOTS = path.join(__dirname, 'screens');
const PORT = 8765;
const BASE = `http://localhost:${PORT}/`;
fs.mkdirSync(SHOTS, { recursive: true });

// ---------- a fake neighbourhood in Nampa ----------
const O = { lat: 43.56, lng: -116.59 };
const M_LAT = 1 / 111320, M_LNG = 1 / (111320 * Math.cos(43.56 * Math.PI / 180));
const at = (x, y) => ({ lat: O.lat + y * M_LAT, lng: O.lng + x * M_LNG });
const box = (x, y, hw = 7, hh = 6) => [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh], [-hw, -hh]].map(([dx, dy]) => { const p = at(x + dx, y + dy); return { lat: p.lat, lon: p.lng }; });

const HOMES = []; // { id, x, y, addr }
let wid = 1000, nid = 5000;
function street(name, y, base) {
  for (let i = 0; i < 11; i++) {
    HOMES.push({ id: wid++, x: i * 25, y: y + 20, addr: `${base + 1 + i * 2} ${name}` });
    HOMES.push({ id: wid++, x: i * 25, y: y - 20, addr: `${base + i * 2} ${name}` });
  }
}
street('W Elm St', 0, 100);
street('W Oak St', 100, 200);
const elements = [];
for (const h of HOMES) {
  const tags = { building: 'house' };
  const [num, ...rest] = h.addr.split(' ');
  if (h.addr === '109 W Elm St' || h.addr === '213 W Oak St') {
    // address only on a point inside the building
    const p = at(h.x + 1, h.y + 1);
    elements.push({ type: 'node', id: nid++, lat: p.lat, lon: p.lng, tags: { 'addr:housenumber': num, 'addr:street': rest.join(' ') } });
  } else if (h.addr === '121 W Elm St') {
    h.addr = null; // no address anywhere on the map
  } else {
    tags['addr:housenumber'] = num; tags['addr:street'] = rest.join(' ');
  }
  elements.push({ type: 'way', id: h.id, tags, geometry: box(h.x, h.y) });
}
elements.push({ type: 'way', id: 9001, tags: { building: 'garage' }, geometry: box(12, 35, 4, 3) });
elements.push({ type: 'way', id: 9002, tags: { building: 'retail', shop: 'convenience', name: 'Corner Mart' }, geometry: box(-60, 0, 10, 10) });
const OVERPASS = { version: 0.6, elements };
const byAddr = (a) => HOMES.find((h) => h.addr === a);
const FAKE_ADDR = { points: [] }; // what the fake City of Nampa address list returns
const addrPoint = (x, y, a) => { const p = at(x, y); return { attributes: { SiteAddres: a }, geometry: { x: p.lng, y: p.lat } }; };
const homeId = (a) => 'osm-w' + byAddr(a).id;
const MAIL = { mode: 'ok', sent: [] }; // what the fake Gmail hookup received

// ---------- test helpers ----------
const results = [];
let page, ctx, consoleErrors = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${!ok && detail ? '  -> ' + detail : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const K = (fn, arg) => page.evaluate(fn, arg);
const house = (id) => K((id) => { const h = window.__knock.S.houses.get(id); return h ? JSON.parse(JSON.stringify(h)) : null; }, id);
const text = (sel) => page.locator(sel).first().innerText();
async function waitFor(fn, arg, timeout = 5000) {
  try { await page.waitForFunction(fn, arg, { timeout }); return true; } catch { return false; }
}
async function gps(x, y, acc = 8) {
  const p = at(x, y);
  await ctx.setGeolocation({ latitude: p.lat, longitude: p.lng, accuracy: acc });
  const ok = await waitFor(([la, ln]) => { const r = window.__knock.R.pos; return r && Math.abs(r.lat - la) < 1e-7 && Math.abs(r.lng - ln) < 1e-7; }, [p.lat, p.lng], 3000);
  if (!ok) await K(([la, ln, a]) => window.__knock.setPos(la, ln, a), [p.lat, p.lng, acc]); // fallback if the emulator does not push updates
  await sleep(120);
}
async function mapPoint(x, y) {
  const p = at(x, y);
  return K(([la, ln]) => { const pt = window.__knock.R.map.latLngToContainerPoint([la, ln]); const r = document.getElementById('map').getBoundingClientRect(); return { x: pt.x + r.left, y: pt.y + r.top }; }, [p.lat, p.lng]);
}
async function tapOutcome(o) { await sleep(400); await page.click(`#outcomes button[data-o="${o}"]`); await sleep(150); }
async function shot(name) { await sleep(250); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); }
async function pickFilter(label) {
  await page.click('#filter-btn');
  await page.evaluate((label) => {
    const o = [...document.querySelectorAll('#sheet .option')].find((b) => b.querySelector('.grow').firstChild.textContent.trim() === label);
    o.click();
  }, label);
  await sleep(250);
}
async function sheetButton(label) { await page.locator('#sheet button', { hasText: label }).first().click(); await sleep(150); }
async function fillLabeled(label, value) {
  const input = page.locator(`#sheet input[aria-label="${label}"], #sheet textarea[aria-label="${label}"]`).first();
  await input.fill(value);
  await input.dispatchEvent('change');
}

async function mocks(context, tilePng) {
  const cors = { 'Access-Control-Allow-Origin': '*' };
  await context.route('https://tile.openstreetmap.org/**', (r) => r.fulfill({ status: 200, contentType: 'image/png', headers: cors, body: tilePng }));
  // Free USGS aerial photos: cached tiles when zoomed out, NAIP Plus image server when zoomed in.
  await context.route('https://basemap.nationalmap.gov/**', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: tilePng }));
  await context.route('https://imagery.nationalmap.gov/**', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: tilePng }));
  for (const host of ['https://overpass-api.de/**', 'https://overpass.kumi.systems/**']) {
    await context.route(host, (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify(OVERPASS) }));
  }
  // The City of Nampa / Ada County address lists: empty unless a test fills FAKE_ADDR.
  for (const host of ['https://utility.arcgis.com/**', 'https://services2.arcgis.com/**']) {
    await context.route(host, (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ features: /utility/.test(r.request().url()) ? FAKE_ADDR.points : [] }) }));
  }
  // The rep's Gmail hookup (a Google Apps Script web app): records what Knock sends.
  await context.route('https://script.google.com/**', async (r) => {
    if (MAIL.mode === 'offline') return r.abort('internetdisconnected');
    const body = JSON.parse(r.request().postData() || '{}');
    MAIL.sent.push(body);
    await r.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ ok: true, to: body.test ? 'rep@example.com' : body.to }) });
  });
  await context.route('https://nominatim.openstreetmap.org/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ address: { house_number: '330', road: 'W Elm St' } }) }));
}

const FAKE_SPEECH = () => {
  // Stands in for the browser's speech recognition so the voice flow can be driven by the test.
  class FakeSR {
    start() { window.__sr = this; setTimeout(() => this.onstart && this.onstart(), 0); }
    stop() { setTimeout(() => this.onend && this.onend(), 0); }
    abort() { setTimeout(() => this.onend && this.onend(), 0); }
  }
  window.SpeechRecognition = FakeSR;
  window.__say = (t) => { const res = [{ transcript: t }]; res.isFinal = true; window.__sr.onresult({ resultIndex: 0, results: [res] }); };
  window.__knockNoNav = true;
};

function watchErrors(p) {
  p.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));
  p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) consoleErrors.push('console: ' + m.text()); });
}

(async () => {
  const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
  await sleep(800);
  const browser = await chromium.launch();
  try {
    // A plain map-coloured tile so screenshots look like a map background.
    const tp = await browser.newPage({ viewport: { width: 256, height: 256 } });
    await tp.setContent('<body style="margin:0;background:#ece9e2"><div style="position:absolute;left:0;top:120px;width:256px;height:14px;background:#fff"></div></body>');
    const tilePng = await tp.screenshot();
    await tp.close();

    // ================= Main flow (no service worker, so the fakes stay in charge) =================
    const start = at(0, 20);
    ctx = await browser.newContext({
      viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true,
      permissions: ['geolocation'], geolocation: { latitude: start.lat, longitude: start.lng, accuracy: 8 },
      serviceWorkers: 'block', acceptDownloads: true, locale: 'en-US', timezoneId: 'America/Boise',
    });
    await mocks(ctx, tilePng);
    await ctx.addInitScript(FAKE_SPEECH);
    page = await ctx.newPage();
    watchErrors(page);
    await page.goto(BASE);
    await waitFor(() => window.__knock && window.__knock.R.map);

    // --- Phase 1: onboarding and drawing a zone
    check('Onboarding asks for your city first', (await text('#house-address')) === 'Start by picking your city');
    check('A brand-new app also offers to practise first', await page.locator('#practice-start').isVisible());
    await shot('01-onboarding');
    await page.click('#start-zone');
    await waitFor(() => document.querySelectorAll('#sheet .option').length > 10);
    const cityNames = await page.locator('#sheet .option').allInnerTexts();
    check('The city list has the Treasure Valley cities', ['Nampa', 'Caldwell', 'Meridian', 'Boise', 'Eagle', 'Kuna'].every((n) => cityNames.some((t) => t.startsWith(n))), cityNames.length + ' cities');
    await shot('01b-city-picker');
    await sheetButton('Knock anywhere (no city limits)');
    check('Without a city, the app asks how long to knock', (await text('#house-address')) === 'Ready to knock?');
    await page.click('#start-draw');
    check('Draw mode shows its bar', await page.locator('#draw-bar').isVisible());
    await K(([la, ln]) => window.__knock.R.map.setView([la, ln], 16, { animate: false }), [at(125, 50).lat, at(125, 50).lng]);
    await sleep(200);
    for (const [x, y] of [[-25, -45], [280, -45], [280, 145], [-25, 145]]) { const p = await mapPoint(x, y); await page.mouse.click(p.x, p.y); await sleep(120); }
    check('Four taps make a 4-corner outline', (await K(() => window.__knock.R.drawing.pts.length)) === 4);
    await page.click('#draw-done');
    await page.locator('#sheet input').fill('Sunset Ridge');
    await sheetButton('Save and load houses');
    const loaded = await waitFor(() => /houses loaded/.test(document.getElementById('toast').innerText), null, 8000);
    const nHouses = await K(() => window.__knock.S.houses.size);
    check('Houses load from the map service when a zone is saved', loaded && nHouses === 44, `houses=${nHouses}`);
    check('Garages and shops are left out', !(await house('osm-w9001')) && !(await house('osm-w9002')));
    check('An address point is joined to its building', (await house(homeId('109 W Elm St'))).address === '109 W Elm St');
    check('Every house is assigned to the zone', await K(() => [...window.__knock.S.houses.values()].every((h) => h.zoneId)));

    // --- Phase 1: GPS picks the house, one tap logs it
    await K(([la, ln]) => window.__knock.R.map.setView([la, ln], 18, { animate: false }), [start.lat, start.lng]);
    await gps(0, 20);
    check('GPS shows the house you are standing at', (await text('#house-address')) === '101 W Elm St', await text('#house-address'));
    await shot('02-at-the-door');
    const t0 = Date.now();
    await tapOutcome('no_answer');
    const h101 = await house(homeId('101 W Elm St'));
    check('One tap logs No answer (yellow)', h101.outcome === 'no_answer' && h101.knocks.length === 1);
    check('Logging is instant (under 1 s)', Date.now() - t0 < 1000 + 550);
    const dotColor = await K((id) => window.__knock.R.layers.houses.getLayers().filter((l) => l.options.fillColor === '#f0b400').length, null);
    check('The yellow dot appears on the map', dotColor >= 1);
    const lots = await K(() => { const L_ = window.__knock.R.layers.zones.getLayers(); return { red: L_.filter((l) => l.options.fillColor === '#e03131').length, green: L_.filter((l) => l.options.fillColor === '#2b8a3e').length }; });
    check('That house\'s own patch of land turns red; the rest stays green', lots.red === 1 && lots.green === 43, JSON.stringify(lots));
    await page.locator('#toast button', { hasText: 'Undo' }).click();
    await sleep(200);
    check('Undo takes the knock back', (await house(homeId('101 W Elm St'))).outcome === null);
    await tapOutcome('no_answer');
    await sleep(100);
    await page.click('#outcomes button[data-o="no"]'); // within 350 ms: ignored as a double tap
    check('A fast double tap is ignored', (await house(homeId('101 W Elm St'))).knocks.length === 1);

    // --- Phase 1: Next
    await page.click('#next');
    await sleep(200);
    const ext = await K(() => window.__knock.R.lastExternal);
    const p103 = byAddr('103 W Elm St');
    const want = at(p103.x, p103.y);
    check('Next picks the nearest unknocked house in the zone', (await text('#house-address')) === '103 W Elm St', await text('#house-address'));
    check('Next stays in the app (no jump to Google Maps)', !ext, ext);
    const tripLines = await K(() => window.__knock.R.layers.route.getLayers().map((l) => ({ n: l.getLatLngs().length, cls: l.options.className, end: l.getLatLngs().at(-1) })));
    const lineTo = tripLines.find((t) => t.cls === 'trip-next');
    check('The map draws a line from you to the next house', !!lineTo && lineTo.n === 2 && Math.hypot((lineTo.end.lat - want.lat) * 111320, (lineTo.end.lng - want.lng) * 80640) < 3, JSON.stringify(tripLines));
    check('...and a dotted line on through the next few houses (the trip)', tripLines.some((t) => t.cls === 'trip-ahead' && t.n >= 4));
    const tripOrder = await K(() => window.__knock.tripAhead().map((h) => h.address));
    check('The trip goes street by street, house to house', tripOrder[0] === '103 W Elm St' && tripOrder.slice(1, 3).every((a) => /W Elm St/.test(a)), tripOrder.join(' > '));
    await page.click('#house-address');
    await sheetButton('Directions (Google Maps)');
    const ext2 = await K(() => window.__knock.R.lastExternal) || '';
    const dest = (ext2.match(/destination=([-\d.]+),([-\d.]+)/) || []).slice(1).map(Number);
    const off = dest.length ? Math.hypot((dest[0] - want.lat) * 111320, (dest[1] - want.lng) * 80640) : 1e9;
    check('Google Maps directions are still one tap away in the house card', /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=/.test(ext2) && /travelmode=walking/.test(ext2) && off < 3, ext2);
    await K(() => window.__knock.api.closeSheet());
    await sleep(150);
    await gps(25, 20);
    await tapOutcome('no');
    check('No is logged (red)', (await house(homeId('103 W Elm St'))).outcome === 'no');

    // Changing a dot the same day changes that knock (so the stats change), it doesn't add a door
    await tapOutcome('yes');
    let h103 = await house(homeId('103 W Elm St'));
    check('Changing a dot changes that knock instead of adding a door', h103.outcome === 'yes' && h103.knocks.length === 1 && h103.knocks[0].o === 'yes' && h103.knocks[0].was === 'no', JSON.stringify(h103.knocks));
    check('...and the toast says it was changed', /Changed to Yes/.test(await text('#toast')), await text('#toast'));
    await tapOutcome('no');
    await tapOutcome('no');
    h103 = await house(homeId('103 W Elm St'));
    check('Tapping the same dot again adds nothing', h103.outcome === 'no' && h103.knocks.length === 1 && /Already No/.test(await text('#toast')), JSON.stringify(h103.knocks));
    // The "nothing" dot: Clear takes a mis-tap off
    check('A Clear dot button shows for a house with a dot', await page.locator('#clear-dot').isVisible());
    await shot('02b-dots');
    await sleep(400);
    await page.click('#clear-dot');
    await sleep(200);
    h103 = await house(homeId('103 W Elm St'));
    check('Clear dot takes the dot off (back to not knocked)', h103.outcome === null && h103.knocks.length === 0 && /Dot cleared/.test(await text('#toast')), JSON.stringify(h103));
    check('Clear dot hides once the house has no dot', await page.locator('#clear-dot').isHidden());
    await page.locator('#toast button', { hasText: 'Undo' }).click();
    await sleep(200);
    h103 = await house(homeId('103 W Elm St'));
    check('Undo brings the cleared dot back', h103.outcome === 'no' && h103.knocks.length === 1);

    // No-soliciting sign: its own black dot, not counted as a door
    await gps(50, 20);
    await tapOutcome('nosolicit');
    const h105 = await house(homeId('105 W Elm St'));
    check('No soliciting is its own dot', h105.outcome === 'nosolicit' && !h105.reason && h105.knocks.length === 1, JSON.stringify(h105));
    check('Four dot buttons: no answer, no, yes, no soliciting', (await page.locator('#outcomes button').count()) === 4);
    check('No soliciting shows as a black dot on the map', (await K(() => window.__knock.R.layers.houses.getLayers().filter((l) => l.options.fillColor === '#343a40').length)) === 1);

    // Yes
    await gps(75, 20);
    await tapOutcome('yes');
    check('Yes is logged (green)', (await house(homeId('107 W Elm St'))).outcome === 'yes');
    check('Leads badge counts the unsent yes', (await text('#leads-badge')) === '1');

    // Drop pin where there is no house, then drag it
    await gps(320, 60);
    check('Away from houses the bar says "No house here"', (await text('#house-address')) === 'No house here');
    await page.click('#drop-pin');
    await sleep(300);
    const pinId = await K(() => window.__knock.R.current);
    const pin = await house(pinId);
    check('Drop pin makes a new house where you stand', pin && pin.source === 'pin' && Math.abs(pin.lat - at(320, 60).lat) < 1e-6);
    await waitFor((id) => !!window.__knock.S.houses.get(id).approxTried, pinId, 4000);
    check('A dropped pin gets a "near" address', (await text('#house-address')) === 'Near 330 W Elm St', await text('#house-address'));
    const pinEl = await page.locator('.pin').first().boundingBox();
    const under = await K(([x, y]) => { const e = document.elementFromPoint(x, y); return (e.className || e.tagName) + ' < ' + (e.parentNode && e.parentNode.className); }, [pinEl.x + 17, pinEl.y + 30]);
    await page.mouse.move(pinEl.x + 17, pinEl.y + 30);
    await page.mouse.down();
    await page.mouse.move(pinEl.x + 47, pinEl.y + 30, { steps: 6 });
    await page.mouse.move(pinEl.x + 77, pinEl.y + 30, { steps: 6 });
    await page.mouse.up();
    await sleep(300);
    const moved = await house(pinId);
    check('Dragging the pin moves the house', moved.moved === true && moved.lng > pin.lng, `${pin.lng} -> ${moved.lng}; under finger: ${under}; box ${JSON.stringify(pinEl)}`);
    await tapOutcome('no_answer');

    // Tapping a different house on the map picks it
    await gps(0, 20);
    await page.click('#locate'); // the pin drag paused following; the rep taps "follow me"
    await sleep(400);
    check('Follow-me button re-centres on you', await K(() => window.__knock.R.follow === true));
    const p102 = await mapPoint(0, -20);
    await page.mouse.click(p102.x, p102.y);
    await sleep(200);
    check('Tapping a house on the map picks it', (await text('#house-address')) === '100 W Elm St', await text('#house-address'));
    check('...and opens its profile', (await page.locator('#sheet').isVisible()) && (await text('#sheet-title')) === '100 W Elm St');
    await K(() => window.__knock.api.closeSheet());
    await shot('03-knocking');

    // --- Map filters (filter button on the map)
    for (const [label, color] of [['No', '#e03131'], ['No answer', '#f0b400'], ['Yes', '#2b8a3e']]) {
      await pickFilter(label);
      const f2 = await K(() => window.__knock.R.layers.houses.getLayers().map((l) => l.options.fillColor).filter((c) => c && c !== '#ffffff'));
      check(`"${label}" filter shows only those dots`, f2.length >= 1 && f2.every((c) => c === color), JSON.stringify(f2));
    }
    check('Filter chip says what is showing', /Showing: Yes/.test(await text('#filter-chip')));
    check('Filter button lights up while a filter is on', await page.locator('#filter-btn.active').count() === 1);
    await page.click('#filter-chip');
    check('Tapping the chip clears the filter', await K(() => window.__knock.S.ui.filter === 'all'));

    // --- Tap a dot: the house's profile opens, and its dots change it right there
    await gps(600, 400);
    await K(([la, ln]) => window.__knock.R.map.setView([la, ln], 18, { animate: false }), [at(25, 0).lat, at(25, 0).lng]);
    await sleep(300);
    // Make 103's knock 3 days old, as if fixing dots from the couch later.
    const old = new Date(Date.now() - 3 * 864e5).toISOString();
    await K(([id, t]) => { const h = window.__knock.S.houses.get(id); h.knocks[0].t = t; return window.__knock.api.putHouses([h]); }, [homeId('103 W Elm St'), old]);
    let pt = await mapPoint(25, 20);
    await page.mouse.click(pt.x, pt.y);
    await sleep(300);
    check('Tapping a dot on the map opens that house\'s profile', (await page.locator('#sheet').isVisible()) && (await text('#sheet-title')) === '103 W Elm St', await text('#sheet-title').catch(() => ''));
    check('The profile has the dots, with this house\'s dot picked', (await page.locator('#sheet .dot-pick button').count()) === 5 && (await page.locator('#sheet .dot-pick button[aria-pressed="true"]').getAttribute('data-o')) === 'no');
    await shot('06b-profile-dots');
    await page.locator('#sheet .dot-pick button[data-o="no_answer"]').click();
    await sleep(300);
    h103 = await house(homeId('103 W Elm St'));
    check('Changing a dot from away fixes that old knock (no extra door)', h103.outcome === 'no_answer' && h103.knocks.length === 1 && h103.knocks[0].t === old, JSON.stringify(h103.knocks));
    check('...the profile updates with it', /^No answer/.test(await text('#sheet .sheet-sub')) && (await page.locator('#sheet .dot-pick button[aria-pressed="true"]').getAttribute('data-o')) === 'no_answer', await text('#sheet .sheet-sub'));
    check('...and the toast names the old knock', /Changed to No answer · 103 W Elm St \(the \w+ \d+ knock\)/.test(await text('#toast')), await text('#toast'));
    await K(() => window.__knock.api.closeSheet());
    // At the door on a later day, a new dot is knocking again.
    await gps(25, 20);
    await tapOutcome('no');
    h103 = await house(homeId('103 W Elm St'));
    check('At the door on a later day, a dot counts as knocking again', h103.outcome === 'no' && h103.knocks.length === 2 && /knocked again/.test(await text('#toast')), JSON.stringify(h103.knocks) + ' ' + await text('#toast'));
    await page.locator('#toast button', { hasText: 'Undo' }).click();
    await sleep(200);
    check('Undo takes the new knock back', (await house(homeId('103 W Elm St'))).knocks.length === 1);

    // --- Data survives closing the app
    const before = await K(() => [...window.__knock.S.houses.values()].filter((h) => h.knocks && h.knocks.length).length);
    await page.reload();
    await waitFor(() => window.__knock && window.__knock.S.houses.size > 0);
    const after = await K(() => [...window.__knock.S.houses.values()].filter((h) => h.knocks && h.knocks.length).length);
    check('Knocks survive closing and reopening the app', before === after && before >= 5, `${before} vs ${after}`);
    check('Zone survives too', (await K(() => window.__knock.S.zones.size)) === 1);
    check('Filter chip stays hidden when showing everything', await page.locator('#filter-chip').isHidden());
    await gps(0, 20);
    check('After reopening, the map zooms to you at street level', (await K(() => window.__knock.R.map.getZoom())) >= 18);

    // --- Backup and CSV export
    await page.click('#gear');
    const [dl] = await Promise.all([page.waitForEvent('download'), sheetButton('Back up (save a file)')]);
    const backup = JSON.parse(fs.readFileSync(await dl.path(), 'utf8'));
    check('Backup file holds every house and zone', backup.app === 'knock' && backup.houses.length === nHouses + 1 && backup.zones.length === 1);
    check('Backup time is remembered', await K(() => !!window.__knock.S.settings.lastBackup));
    await page.keyboard.press('Escape');
    await page.click('#gear');
    const [dl2] = await Promise.all([page.waitForEvent('download'), sheetButton('Export spreadsheet (CSV)')]);
    const csv = fs.readFileSync(await dl2.path(), 'utf8');
    check('CSV export lists the knocked houses', csv.split('\n')[0].startsWith('address,lat,lng') && /107 W Elm St/.test(csv));
    await page.keyboard.press('Escape');

    // --- Phase 2: hands-free voice
    await K(() => { window.__knockNoNav = true; });
    await page.click('#mic');
    await waitFor(() => window.__knock.R.voiceState === 'listening');
    check('Mic button turns hands-free on', await page.locator('#mic.on').count() === 1);
    await gps(100, 20); // 109 W Elm St
    check('Arriving at a door starts recording (mic light)', await K(() => !!window.__knock.R.seg) && (await page.locator('#mic.rec').count()) === 1);
    await K(() => { window.__say('Hi there, we are doing free epoxy garage floor quotes this week'); window.__say('We rent the house, sorry'); window.__say('next door'); });
    await sleep(400);
    const h109 = await house(homeId('109 W Elm St'));
    const k109 = h109.knocks[h109.knocks.length - 1];
    check('"next door" stops recording and the app logs the outcome', h109.outcome === 'no' && k109.src === 'voice', JSON.stringify(k109));
    check('Reason for no is tagged from the conversation', k109.reason === 'Renting' && h109.reason === 'Renting');
    check('A summary is saved, the transcript is text only', /No — renting/.test(k109.summary) && typeof k109.transcript === 'string' && !('audio' in k109));
    check('Mic light goes off after "next door"', (await page.locator('#mic.rec').count()) === 0);
    await sleep(300);
    check('The same door does not start recording again', await K(() => !window.__knock.R.seg));

    await gps(125, 20); // 111
    await K(() => { window.__say('I would need to talk to my wife first'); window.__say('can you come back tomorrow at 5'); });
    await gps(150, 20); // walk away to 113: closes the conversation at 111
    await sleep(300);
    const h111 = await house(homeId('111 W Elm St'));
    check('Walking away ends the recording and logs it', h111.knocks.length === 1 && h111.knocks.at(-1).src === 'voice', h111.outcome);
    check('"Come back later" stays yellow so the house comes around again', h111.outcome === 'no_answer' && /Come back later — tomorrow at 5/.test(h111.knocks.at(-1).summary), h111.knocks.at(-1).summary);
    check('No appointment card any more', (await page.locator('#appt-card').count()) === 0);
    await shot('04-voice');

    await K(() => window.__say('No answer'));
    await sleep(250);
    check('Saying "no answer" marks the door yellow at once', (await house(homeId('113 W Elm St'))).outcome === 'no_answer');

    await gps(175, 20); // 115
    await K(() => { window.__say('Hi there, we are doing free epoxy garage floor quotes this week'); window.__say('oh how much would it cost for our three car garage'); window.__say('sounds good, send me a quote'); window.__say('next door'); });
    await sleep(300);
    const h115 = await house(homeId('115 W Elm St'));
    check('A yes is heard and logged green', h115.outcome === 'yes', h115.outcome);
    check('Summary keeps the garage size', /3-car garage/.test(h115.knocks.at(-1).summary), h115.knocks.at(-1).summary);

    await gps(200, 20); // 117: forced outcome
    await K(() => { window.__say('we will see'); window.__say('mark yes'); window.__say('next door'); });
    await sleep(300);
    check('"mark yes" forces a yes', (await house(homeId('117 W Elm St'))).outcome === 'yes');

    await gps(225, -20); // 118: tap during a recording keeps the tap, adds the notes
    await K(() => window.__say('we just moved in last month'));
    await tapOutcome('no');
    await gps(250, -20);
    await sleep(300);
    const h118 = await house(homeId('118 W Elm St'));
    check('A tap during recording wins; the notes still attach', h118.knocks.length === 1 && h118.knocks[0].src === 'tap' && h118.knocks[0].reason === 'Just moved in' && /moved in/.test(h118.notes), JSON.stringify({ k: h118.knocks, notes: h118.notes }));
    await page.click('#mic');
    check('Mic button turns hands-free off', await K(() => !window.__knock.R.voice.want));

    // --- Phase 3: leads to Scott and back
    await page.click('#gear');
    await fillLabeled('Your name', 'Rep');
    await fillLabeled('Your mobile (for Scott\'s replies)', '208-555-0199');
    await fillLabeled('Mobile', '208-555-0100');
    await page.keyboard.press('Escape');
    check('Settings are saved', await K(() => window.__knock.S.settings.scottPhone === '208-555-0100' && window.__knock.S.settings.repPhone === '208-555-0199'));
    await page.click('.tab[data-tab="leads"]');
    check('Leads opens on the yeses still to send', /To send\s*3/.test(await text('#lead-tabs')) && (await page.locator('#leads-list .lead').count()) === 3, await text('#lead-tabs'));
    await shot('05-leads');
    await page.locator('#leads-list .lead', { hasText: '107 W Elm St' }).click();
    await fillLabeled('Name', 'Pat Doe');
    await fillLabeled('Phone', '208-555-0123');
    await page.locator('#sheet .chips button', { hasText: '2-car' }).click();
    await fillLabeled('Measurements', '22 x 24 ft');
    await sleep(150);
    await shot('06-lead-details');
    await sheetButton('Send to Scott');
    const sms = await K(() => window.__knock.R.lastExternal);
    const body = decodeURIComponent(sms.split('&body=')[1] || '');
    check('Send arrow texts Scott', sms.startsWith('sms:2085550100?&body='), sms.slice(0, 40));
    check('Message carries name, phone, garage, measurements, notes', /Name: Pat Doe/.test(body) && /Phone: 208-555-0123/.test(body) && /Garage: 2-car/.test(body) && /Measurements: 22 x 24 ft/.test(body), body);
    const scottUrl = (body.match(/https?:\/\/\S+scott\.html#\S+/) || [])[0];
    check('Message has Scott\'s sold/not-sold link', !!scottUrl);
    check('Lead is marked sent', !!(await house(homeId('107 W Elm St'))).lead.sentAt);
    await page.keyboard.press('Escape');
    check('A sent lead moves to "With Scott"', /With Scott\s*1/.test(await text('#lead-tabs')), await text('#lead-tabs'));

    const sp = await ctx.newPage();
    watchErrors(sp);
    await sp.goto(scottUrl);
    check('Scott\'s page shows the lead', (await sp.locator('#addr').innerText()) === '107 W Elm St' && /Pat Doe/.test(await sp.locator('#who').innerText()));
    await sp.click('#b-sold');
    await sp.fill('#amount', '2,400');
    await sleep(100);
    await sp.screenshot({ path: path.join(SHOTS, '07-scott-page.png') });
    const href = await sp.getAttribute('#send', 'href');
    const reply = decodeURIComponent(href.split('&body=')[1] || '');
    check('Scott\'s page texts the rep back, no account needed', href.startsWith('sms:2085550199?&body=') && /SOLD \$2,400/.test(reply), href.slice(0, 50));
    const resultLink = (reply.match(/https?:\/\/\S+#result=\S+/) || [])[0];
    await sp.close();
    await page.goto(resultLink);
    await waitFor(() => window.__knock && window.__knock.S.houses.size > 0);
    await waitFor((id) => !!(window.__knock.S.houses.get(id) || {}).result, homeId('107 W Elm St'), 4000);
    const h107 = await house(homeId('107 W Elm St'));
    check('Tapping Scott\'s reply records Sold with the amount', h107.result && h107.result.status === 'sold' && h107.result.amount === 2400, JSON.stringify(h107.result));
    check('The result link is cleared from the address bar', !/result=/.test(page.url()));

    // Paste a result by hand (for iPhone home-screen installs)
    const code = await K((id) => { const s = JSON.stringify({ id, a: '115 W Elm St', s: 'not_sold', t: new Date().toISOString() }); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }, homeId('115 W Elm St'));
    await page.click('.tab[data-tab="leads"]');
    await page.click('#paste-result');
    await page.locator('#sheet textarea').fill(`Lead result for 115 W Elm St: NOT SOLD\nTap to record it in Knock: ${BASE}#result=${code}`);
    await sheetButton('Record result');
    check('Pasting Scott\'s text records the result', (await house(homeId('115 W Elm St'))).result?.status === 'not_sold');
    check('Leads are grouped by where they stand with Scott', /Sold\s*1/.test(await text('#lead-tabs')) && /Not sold\s*1/.test(await text('#lead-tabs')), await text('#lead-tabs'));

    // --- Gmail hookup: leads email Scott by themselves
    await page.click('.tab[data-tab="knock"]');
    await page.click('#gear');
    check('Settings offers to hook up Gmail', await page.locator('#sheet button', { hasText: 'Hook up my Gmail' }).isVisible());
    await sheetButton('Hook up my Gmail');
    check('The setup shows 5 steps, the code and a Copy button', (await page.locator('#sheet .steps li').count()) === 5 && (await page.locator('#sheet button', { hasText: 'Copy code' }).count()) === 1 && /function doPost/.test(await page.locator('#sheet textarea.code').inputValue()));
    await page.locator('#sheet details summary').click();
    await shot('06c-gmail-setup');
    await page.locator('#email-hook-url').fill('https://example.com/not-it');
    await sheetButton('Connect and email me a test');
    check('A wrong address is caught before anything is sent', /script\.google\.com/.test(await text('#toast')) && MAIL.sent.length === 0);
    await page.locator('#email-hook-url').fill('https://script.google.com/macros/s/AKfyTEST_hook-1/exec');
    await sheetButton('Connect and email me a test');
    await waitFor(() => !!window.__knock.S.settings.emailHook, null, 5000);
    check('Connect sends a test email to the rep and saves the hookup', MAIL.sent.length === 1 && MAIL.sent[0].test === true && MAIL.sent[0].key.length >= 20 && /rep@example\.com/.test(await text('#toast')), JSON.stringify(MAIL.sent) + ' ' + await text('#toast'));
    await page.click('#gear');
    await fillLabeled('Email', 'scott@example.com');
    await page.keyboard.press('Escape');
    await page.click('.tab[data-tab="leads"]');
    await page.locator('#lead-tabs button', { hasText: 'To send' }).click();
    const toSend = await page.locator('#leads-list .lead').count();
    await page.locator('#leads-list .lead').first().click();
    const leadAddr = (await text('#sheet .sheet-sub')).split(' · ')[0];
    await fillLabeled('Name', 'Sam Lee');
    await sheetButton('Send to Scott');
    const sentOk = await waitFor(() => [...window.__knock.S.houses.values()].some((h) => h.lead && h.lead.email && h.lead.email.state === 'sent'), null, 5000);
    const mail = MAIL.sent[1] || {};
    check('Send to Scott also emails him by itself, from the hookup', sentOk && mail.to === 'scott@example.com' && /^Epoxy lead: Sam Lee, /.test(mail.subject) && /Name: Sam Lee/.test(mail.body) && /scott\.html#/.test(mail.body) && /^mail-/.test(mail.id), JSON.stringify(mail).slice(0, 300));
    check('...and still opens the text to Scott', (await K(() => window.__knock.R.lastExternal)).startsWith('sms:2085550100'));
    check('The lead shows it was emailed', /Emailed to Scott \(scott@example\.com\)/.test(await text('#sheet')), (await text('#sheet')).slice(0, 400));
    await page.keyboard.press('Escape');
    // No signal: the email waits on the phone and goes when signal comes back.
    MAIL.mode = 'offline';
    await page.locator('#lead-tabs button', { hasText: 'With Scott' }).click();
    await page.locator('#leads-list .lead', { hasText: 'Sam Lee' }).click();
    await sheetButton('Send to Scott again');
    await waitFor(() => (window.__knock.S.ui.outbox || []).length === 1 && !window.__knock.R.flushing, null, 5000);
    check('With no signal the email waits (saved on the phone)', (await K(() => window.__knock.S.ui.outbox.length)) === 1 && /waiting for signal/.test(await text('#sheet')), (await text('#sheet')).slice(0, 400));
    const waitingStored = await K(() => JSON.parse(localStorage.getItem('knock-ui') || '{}').outbox?.length);
    check('...and the waiting email is saved, so closing the app keeps it', waitingStored === 1);
    MAIL.mode = 'ok';
    await K(() => window.dispatchEvent(new Event('online')));
    const flushed = await waitFor(() => !(window.__knock.S.ui.outbox || []).length, null, 5000);
    check('When signal comes back it sends by itself', flushed && MAIL.sent.length === 3 && MAIL.sent[2].to === 'scott@example.com', MAIL.sent.length);
    check('Leads list shows it was emailed', toSend >= 1 && /emailed/.test(await text('#leads-list')), await text('#leads-list'));
    await page.keyboard.press('Escape');

    // --- Phase 4: timed runs (no fixed number of doors)
    await page.click('.tab[data-tab="knock"]');
    await page.click('#zone-chip');
    await sheetButton('Start a run');
    await page.locator('#sheet .chips button', { hasText: '1 h' }).click();
    await sleep(300);
    const run = await K(() => window.__knock.S.ui.run);
    check('A run starts with a timer, not a fixed number of doors', run && Math.round((new Date(run.endsAt) - new Date(run.start)) / 60000) === 60 && /60 min left · 0 doors/.test(await text('#run-pill')), JSON.stringify(run) + ' ' + await text('#run-pill'));
    const startedAt = await K(() => window.__knock.R.current);
    await page.click('#next');
    await sleep(200);
    const firstStop = await K(() => window.__knock.R.current);
    check('During a run, Next keeps going to the closest house', firstStop && firstStop !== startedAt);
    await tapOutcome('no_answer');
    await page.click('#next');
    await sleep(200);
    await tapOutcome('no');
    check('The run pill counts doors as you go', /2 doors/.test(await text('#run-pill')), await text('#run-pill'));
    await K(() => { const r = window.__knock.S.ui.run; r.endsAt = new Date(Date.now() - 1000).toISOString(); window.__knock.checkRun(); });
    await sleep(300);
    const sheetText = (await text('#sheet')).replace(/\s+/g, ' ');
    check('When time is up, a summary shows the run and asks to keep going', /Your run is done/.test(sheetText) && /2 doors/.test(sheetText) && /1 answered/.test(sheetText) && /Keep going/.test(sheetText), sheetText.slice(0, 200));
    await sheetButton('Keep going');
    const run2 = await K(() => window.__knock.S.ui.run);
    check('Keep going adds 30 more minutes', run2 && new Date(run2.endsAt) - Date.now() > 29 * 60000 && !run2.prompted);
    await shot('08-run');
    await page.click('#run-pill');
    await sheetButton('End run');
    check('Ending the run clears the timer', (await K(() => !window.__knock.S.ui.run)) && await page.locator('#run-pill').isHidden());

    // Old yellows: revisit filter drives Next
    await K((id) => { const h = window.__knock.S.houses.get(id); h.knocks[0].t = new Date(Date.now() - 20 * 864e5).toISOString(); }, homeId('101 W Elm St'));
    await pickFilter('No answer, worth another try');
    await gps(250, 120);
    await page.click('#next');
    await sleep(200);
    check('With "worth another try" on, Next goes back to old no-answers', (await K(() => window.__knock.R.current)) === homeId('101 W Elm St'));
    await page.click('#filter-chip');

    // --- County import: new-owner star
    const recent = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
    const sq = (x, y, s) => [[[-s, -s], [s, -s], [s, s], [-s, s], [-s, -s]].map(([dx, dy]) => { const p = at(x + dx, y + dy); return [p.lng, p.lat]; })];
    const geo = { type: 'FeatureCollection', features: [
      { type: 'Feature', geometry: { type: 'Polygon', coordinates: sq(250, 120, 12) }, properties: { PARCEL_ID: 'R2001', SITUS_ADDR: '221 W OAK ST', SALE_DATE: recent, OWNER_ADDR: 'PO BOX 1' } },
      { type: 'Feature', geometry: { type: 'Polygon', coordinates: sq(262, 50, 8) }, properties: { PARCEL_ID: 'R2002', SITUS_ADDR: '400 W NEW CT', SALE_DATE: '2012-01-01' } },
      { type: 'Feature', geometry: { type: 'Polygon', coordinates: sq(600, 50, 8) }, properties: { PARCEL_ID: 'R2003', SITUS_ADDR: '999 FAR AWAY', SALE_DATE: '2012-01-01' } },
    ] };
    const tmp = path.join(os.tmpdir(), 'parcels.geojson');
    fs.writeFileSync(tmp, JSON.stringify(geo));
    await page.click('#gear');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), sheetButton('Import county houses')]);
    await chooser.setFiles(tmp);
    await waitFor(() => /Import 3 features/.test(document.getElementById('sheet').innerText), null, 5000);
    check('County file columns are guessed (address, parcel, sale date)', await K(() => [...document.querySelectorAll('#sheet select')].map((s) => s.value).join('|')) === 'SITUS_ADDR|||PARCEL_ID|SALE_DATE');
    await sheetButton('Import');
    await waitFor(() => /Imported/.test(document.getElementById('toast').innerText), null, 4000);
    check('Import adds new houses and enriches existing ones', /Imported 1 new house and updated 1/.test(await text('#toast')), await text('#toast'));
    const h221 = await house(homeId('221 W Oak St'));
    check('Existing house gets its parcel and sale date', h221.parcelId === 'R2001' && h221.saleDate === recent);
    check('Houses outside your zones are skipped', !(await house('pcl-R2003')));
    await gps(0, 80);
    const standingAt = await K(() => window.__knock.R.current);
    await page.click('#next');
    await sleep(200);
    const nextId = await K(() => window.__knock.R.current);
    const nearestOpen = await K(([la, ln, here]) => { let best = null, bd = 1e9; for (const h of window.__knock.S.houses.values()) { if ((h.knocks && h.knocks.length) || h.id === here) continue; const d = Math.hypot((h.lat - la) * 111320, (h.lng - ln) * 80640); if (d < bd) { bd = d; best = h.id; } } return best; }, [at(0, 80).lat, at(0, 80).lng, standingAt]);
    check('Next goes to the closest unknocked house, not a far-away new owner', nextId === nearestOpen && nextId !== homeId('221 W Oak St'), `${nextId} vs ${nearestOpen}`);
    await gps(237, 100);
    await page.click('#next');
    await sleep(200);
    check('A new owner wins when it is practically next door', (await K(() => window.__knock.R.current)) === homeId('221 W Oak St'));
    check('Bar shows the new-owner star', /★ New owner/.test(await text('#house-sub')));

    // --- Phase 5: stats
    await page.click('.tab[data-tab="stats"]');
    await page.locator('#stats-body .stats-range button', { hasText: 'All' }).click();
    await sleep(200);
    const statsText = await text('#stats-body');
    const flat = statsText.replace(/\s+/g, ' ');
    check('Stats opens with how your doors turned out, in a circle chart', /Your doors/.test(flat) && (await page.locator('#stats-body .donut svg').count()) === 1 && (await page.locator('#stats-body .donut-legend li').count()) === 3, flat.slice(0, 200));
    const knocked = await K(() => [...window.__knock.S.houses.values()].reduce((n, h) => n + (h.knocks || []).filter((k) => k.o !== 'nosolicit').length, 0));
    check('The circle\'s middle shows every door knocked', (await page.locator('#stats-body .donut-value').textContent()) === String(knocked), `${await page.locator('#stats-body .donut-value').textContent()} vs ${knocked}`);
    const formulaText = (await page.locator('#stats-body .formula').innerText()).replace(/\s+/g, ' ');
    const rates = await K(() => { let k = 0, y = 0; for (const h of window.__knock.S.houses.values()) for (const x of h.knocks || []) { if (x.o === 'nosolicit') continue; k++; if (x.o === 'yes') y++; } return { k, y }; }); // signs aren't doors
    check('"Your formula" is doors → yeses → sold, with no answer rate', /yeses/.test(formulaText) && /sold/.test(formulaText) && !/answer/i.test(formulaText) && /One sale every [\d.,]+ doors \([\d.,½]+ (min|hours?)\)\. One sale every [\d.,]+ yeses\./.test(formulaText), formulaText);
    const timeText = (await page.locator('#stats-body .formula-time').innerText()).replace(/\s+/g, ' ');
    check('Under the formula: how long 1,000 doors takes at your pace', /^[\d,½]+ (min|hours?) to knock 1,000 doors, at \d+ doors an hour$/.test(timeText), timeText);
    const doorsBox = page.locator('#stats-body .formula input');
    check('Formula starts at 1,000 doors', (await doorsBox.inputValue()) === '1,000');
    await doorsBox.fill('500');
    const yesShown = await page.locator('#stats-body .formula .fstep b').first().innerText();
    const expect = Math.round(500 * rates.y / rates.k);
    check('Typing a door count recalculates the yeses', yesShown === (expect >= 10 ? expect.toLocaleString() : String(Math.round(500 * rates.y / rates.k * 10) / 10)), `${yesShown} vs ${expect}`);
    const time500 = (await page.locator('#stats-body .formula-time').innerText()).replace(/\s+/g, ' ');
    const paceShown = +((time500.match(/at (\d+) doors an hour/) || [])[1] || 0);
    const hrs = 500 / paceShown;
    check('Typing a door count recalculates the time too', /to knock 500 doors/.test(time500) && paceShown > 0 && (hrs < 1 || Math.abs(parseFloat(time500.replace('½', '.5')) - hrs) <= Math.max(0.6, hrs * 0.05)), time500);
    await doorsBox.press('Enter');
    await doorsBox.dispatchEvent('change');
    check('The door count is remembered', await K(() => window.__knock.S.ui.formulaDoors === 500));
    check('Two conversion rings: doors → yes, yes → sold', (await page.locator('#stats-body .ring').count()) === 2 && /Doors → yes/.test(flat) && /Yes → sold/.test(flat) && !/Answered/.test(flat));
    check('Pace shows doors an hour, doors per yes and money sold', /doors an hour/.test(flat) && /doors per yes/.test(flat) && /\$2,400/.test(flat), flat.slice(0, 600));
    check('Best time to knock is spelled out', /When people answer/.test(flat) && /(Your best hour is|Knock at a few different times)/.test(flat));
    check('Reasons for no are listed', /Why people say no/.test(flat) && /Renting/.test(flat) && /Just moved in/.test(flat), flat.slice(0, 900));
    check('No-soliciting signs are counted apart, not as doors or nos', /Plus 1 no-soliciting sign skipped/.test(flat) && !/No soliciting sign\b/.test(flat.replace(/no-soliciting sign/g, '')), flat.slice(0, 900));
    check('Old cluttered sections are gone', !/Funnel|Forecast|After dark|By zone|Best days|turned into a yes/.test(flat));
    const cols = page.locator('#stats-body .viz-cols').first();
    await cols.locator('.viz-hit').last().hover();
    const tipText = await cols.locator('.viz-tip').innerText().catch(() => '');
    check('Tapping an hour shows its answer rate', await cols.locator('.viz-tip').isVisible() && /answered/.test(tipText) && /door/.test(tipText), tipText);
    const bars = page.locator('#stats-body .viz-bars').first();
    await bars.locator('.viz-row').nth(0).focus();
    check('Keyboard focus on a reason shows its tooltip', await bars.locator('.viz-tip').isVisible());
    await page.locator('#stats-body .stats-range button', { hasText: 'Today' }).click();
    check('Switching to Today re-counts', /Your doors/.test(await text('#stats-body')));
    await page.locator('#stats-body .stats-range button', { hasText: 'All' }).click();
    await page.locator('#view-stats').evaluate((e) => e.scrollTo(0, 0));
    await shot('09-stats');
    await page.locator('#view-stats').evaluate((e) => e.scrollTo(0, 1500));
    await shot('10-stats-more');

    // --- Scott page with a broken link
    const bad = await ctx.newPage();
    watchErrors(bad);
    await bad.goto(BASE + 'scott.html#nonsense');
    check('Scott page explains a broken link', await bad.locator('#error').isVisible());
    await bad.close();

    // --- Satellite photos (free USGS imagery)
    await page.click('.tab[data-tab="knock"]');
    const satImgs = () => K(() => [...document.querySelectorAll('#map img.leaflet-tile')].filter((i) => i.src.includes('nationalmap.gov')).length);
    check('The street map is the default', (await satImgs()) === 0 && (await page.getAttribute('#basemap', 'aria-pressed')) === 'false');
    await page.click('#basemap');
    await sleep(600);
    check('One tap switches to satellite photos', (await satImgs()) > 0 && (await K(() => window.__knock.S.ui.basemap)) === 'satellite' && (await page.getAttribute('#basemap', 'aria-pressed')) === 'true');
    const satSources = () => K(() => [...document.querySelectorAll('#map img.leaflet-tile')].map((i) => i.src).filter((u) => u.includes('nationalmap.gov')));
    await K(() => window.__knock.R.map.setZoom(19, { animate: false }));
    await sleep(900);
    const close = await satSources();
    check('Zoomed in to door level, it uses the sharp photos (about 1 ft detail)', close.length > 0 && close.every((u) => u.includes('USGSNAIPPlus/ImageServer/exportImage') && /bbox=-?[\d.]+,-?[\d.]+,-?[\d.]+,-?[\d.]+&bboxSR=3857/.test(u)), close[0]);
    await K(() => window.__knock.R.map.setZoom(13, { animate: false }));
    await sleep(900);
    const far = await satSources();
    check('Zoomed out, it uses the fast cached photos', far.length > 0 && far.some((u) => u.includes('basemap.nationalmap.gov')) && !far.some((u) => u.includes('exportImage') && !/leaflet-tile-loaded/.test(u)), far[0]);
    await K(() => window.__knock.R.map.setZoom(18, { animate: false }));
    await page.reload();
    await waitFor(() => window.__knock && window.__knock.R.map && window.__knock.R.base);
    await sleep(600);
    check('Satellite stays on after closing and reopening', (await satImgs()) > 0 && (await page.getAttribute('#basemap', 'aria-pressed')) === 'true');
    await page.click('#basemap');
    await sleep(400);
    check('Another tap goes back to the street map', (await satImgs()) === 0 && (await K(() => window.__knock.S.ui.basemap)) === 'street');
    await shot('12-satellite-off');

    // --- Practice mode: the real app on a pretend neighbourhood, kept apart from the real doors
    await page.click('.tab[data-tab="knock"]');
    const realNow = () => K(() => ({
      houses: window.__knock.S.houses.size,
      knocks: [...window.__knock.S.houses.values()].reduce((n, h) => n + (h.knocks ? h.knocks.length : 0), 0),
      zones: [...window.__knock.S.zones.values()].map((z) => z.name).sort().join(', '),
    }));
    const realBefore = await realNow();
    check('Outside practice mode none of the pretend code runs', await K(() => !window.__demo && !window.__knockPractice && !document.querySelector('.demo-fab') && document.getElementById('practice-bar').classList.contains('hidden')));
    await page.click('#gear');
    await sheetButton('Practise on a pretend neighbourhood');
    check('Practice explains itself before it starts', /pretend neighbourhood/.test(await text('#sheet')) && /kept separately/.test(await text('#sheet')));
    await Promise.all([page.waitForEvent('load'), page.locator('#sheet button', { hasText: 'Start practice' }).click()]);
    await page.waitForFunction(() => window.__knock && window.__knockPractice && window.__knock.S.houses.size > 50 && window.__knock.R.current, null, { timeout: 15000 });
    const practiceZones = await K(() => [...window.__knock.S.zones.values()].map((z) => z.name).join(', '));
    check('Practice hides the satellite button (its streets are pretend)', !(await page.locator('#basemap').isVisible()));
    check('Practice mode opens on the pretend neighbourhood, with a bar saying so', await page.locator('#practice-bar').isVisible() && /Practice mode/.test(await text('#practice-bar')) && /Sandstone Ridge/.test(practiceZones) && !practiceZones.includes('Sunset Ridge'), practiceZones);
    const pFirst = await text('#house-address');
    await tapOutcome('no');
    const pFirstId = await K(() => window.__knock.R.current);
    check('In practice a tap logs the door for real', (await K((id) => window.__knock.S.houses.get(id).outcome, pFirstId)) === 'no');
    await page.click('#next');
    await page.waitForFunction((a) => document.querySelector('#house-address').textContent !== a, pFirst, { timeout: 8000 });
    check('In practice Next walks you to the next house', (await text('#house-address')) !== pFirst);
    await shot('11-practice');
    await page.click('.tab[data-tab="leads"]');
    await page.locator('#lead-tabs button', { hasText: 'To send' }).click();
    await page.locator('#leads-list .lead').first().click();
    await sheetButton('Send to Scott');
    await sheetButton('Text');
    check('In practice sending to Scott is pretend: nothing is texted', /Text to Scott/.test(await text('#sheet')) && page.url().startsWith(BASE), page.url());
    await page.keyboard.press('Escape');
    await page.click('.tab[data-tab="knock"]');
    await Promise.all([page.waitForEvent('load'), page.click('#practice-leave')]);
    await waitFor(() => window.__knock && window.__knock.R.map && document.body.dataset.tab === 'knock');
    await sleep(300);
    const realAfter = await realNow();
    check('Leaving practice brings back the real doors, untouched', JSON.stringify(realAfter) === JSON.stringify(realBefore) && !(await K(() => !!window.__demo)) && !(await page.locator('#practice-bar').isVisible()), `${JSON.stringify(realBefore)} -> ${JSON.stringify(realAfter)}`);
    await page.click('#gear');
    await sheetButton('Practise on a pretend neighbourhood');
    await Promise.all([page.waitForEvent('load'), page.locator('#sheet button', { hasText: 'Start practice' }).click()]);
    await page.waitForFunction(() => window.__knock && window.__knockPractice && window.__knock.S.houses.size > 50, null, { timeout: 15000 });
    check('Practice remembers where you got to', (await K((id) => (window.__knock.S.houses.get(id) || {}).outcome, pFirstId)) === 'no');
    await page.click('#gear');
    check('Settings in practice offer a way out', /Leave practice mode/.test(await text('#sheet')));
    await Promise.all([page.waitForEvent('load'), page.locator('#sheet button', { hasText: 'Leave practice mode' }).click()]);
    await waitFor(() => window.__knock && window.__knock.R.map && document.body.dataset.tab === 'knock');
    await sleep(300);
    check('Real doors are still untouched after a second practice', JSON.stringify(await realNow()) === JSON.stringify(realBefore));
    check('Practice keeps its data in its own database', await K(async () => !indexedDB.databases || (await indexedDB.databases()).map((d) => d.name).sort().join(',') === 'knock,knock-practice'));
    await ctx.close();

    // ================= Offline (service worker on) =================
    ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ['geolocation'], geolocation: { latitude: start.lat, longitude: start.lng }, timezoneId: 'America/Boise' });
    await mocks(ctx, tilePng);
    await ctx.addInitScript(() => { window.__knockNoNav = true; });
    page = await ctx.newPage();
    watchErrors(page);
    await page.goto(BASE);
    await waitFor(() => window.__knock && window.__knock.R.map);
    await K(([ring]) => window.__knock.createZone('Offline test', ring), [[[-25, -45], [280, -45], [280, 145], [-25, 145]].map(([x, y]) => { const p = at(x, y); return [p.lat, p.lng]; })]);
    await waitFor(() => window.__knock.S.houses.size === 44, null, 6000);
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await page.reload();
    await waitFor(() => !!navigator.serviceWorker.controller, null, 5000);
    await ctx.setOffline(true);
    await page.reload();
    await waitFor(() => window.__knock && window.__knock.S.houses.size > 0, null, 6000);
    check('With no signal the app still opens from the phone', (await K(() => window.__knock.S.houses.size)) === 44);
    await gps(0, 20);
    await tapOutcome('yes');
    check('With no signal a door still logs in one tap', (await house(homeId('101 W Elm St'))).outcome === 'yes');
    await K(([la, ln]) => window.__knock.R.map.setView([la, ln], 18, { animate: false }), [start.lat, start.lng]);
    await sleep(300);
    check('With no signal houses still draw on the map', await K(() => window.__knock.R.layers.houses.getLayers().length > 10));
    await ctx.setOffline(false);
    await ctx.close();

    // ================= City limits =================
    // A pretend Nampa: W Elm St is inside, W Oak St (100 m north) is outside, and 111 W Elm St
    // sits in a county pocket inside the city.
    const rect = (x0, y0, x1, y1) => [[y0, x0], [y0, x1], [y1, x1], [y1, x0]].map(([y, x]) => { const p = at(x, y); return [p.lat, p.lng]; });
    const cityOuter = rect(-60, -70, 320, 50);
    const FAKE_NAMPA = {
      id: 'nampa', name: 'Nampa', county: 'Canyon', updated: '2026-03-19',
      bbox: { s: cityOuter[0][0], w: cityOuter[0][1], n: cityOuter[2][0], e: cityOuter[2][1] },
      polys: [[cityOuter, rect(118, 12, 132, 28)]],
    };
    ctx = await browser.newContext({
      viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, permissions: ['geolocation'],
      geolocation: { latitude: start.lat, longitude: start.lng, accuracy: 8 }, serviceWorkers: 'block', timezoneId: 'America/Boise',
    });
    await mocks(ctx, tilePng);
    await ctx.route('**/data/cities/nampa.json', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(FAKE_NAMPA) }));
    await ctx.addInitScript(FAKE_SPEECH);
    page = await ctx.newPage();
    watchErrors(page);
    await page.goto(BASE);
    await waitFor(() => window.__knock && window.__knock.R.map);
    const both = rect(-25, -45, 280, 145), oakOnly = rect(-25, 60, 280, 160);
    // A zone loaded before any city is set has both streets.
    await page.click('#start-zone');
    await waitFor(() => !!document.querySelector('#sheet .option'));
    await sheetButton('Knock anywhere (no city limits)');
    await K(([ring]) => window.__knock.createZone('Both streets', ring), [both]);
    await waitFor(() => window.__knock.S.houses.size === 44, null, 6000);
    await page.click('#gear');
    await sheetButton('Change');
    await waitFor(() => !!document.querySelector('#sheet .option'));
    await page.locator('#sheet .option', { hasText: 'Nampa' }).click();
    const cityOn = await waitFor(() => /Nampa city limits are on/.test(document.getElementById('toast').innerText), null, 5000);
    check('Picking a city turns on its limits', cityOn && (await K(() => window.__knock.S.city && window.__knock.S.city.name)) === 'Nampa');
    check('The city limits are drawn on the map', (await K(() => window.__knock.R.layers.city.getLayers().length)) >= 2);
    const outsideAddrs = await K(() => [...window.__knock.S.houses.values()].filter((h) => !window.__knock.inCity(h)).map((h) => h.address || ''));
    check('Houses on the far street and in the county pocket count as outside', outsideAddrs.includes('111 W Elm St') && outsideAddrs.every((a) => /W Oak St/.test(a) || a === '111 W Elm St') && outsideAddrs.length > 20, outsideAddrs.length + '');
    check('Picking the city says how many loaded houses it skips', (await text('#toast')).includes(`${outsideAddrs.length} houses already on the map outside them are skipped`), await text('#toast'));
    await K(([la, ln]) => window.__knock.R.map.setView([la, ln], 17, { animate: false }), [at(125, 50).lat, at(125, 50).lng]);
    await gps(0, 100); // standing on W Oak St
    check('Standing outside the city shows a warning', (await page.locator('#city-warn').isVisible()) && (await text('#city-warn')).includes('Outside Nampa city limits'));
    await shot('city-outside');
    await K(() => window.__knock.goNext());
    const nextAddr = await K(() => window.__knock.S.houses.get(window.__knock.R.current).address);
    check('Next never takes you outside the city', /W Elm St$/.test(nextAddr) && nextAddr !== '111 W Elm St', nextAddr);
    await gps(0, 20);
    check('Inside the city the warning goes away', !(await page.locator('#city-warn').isVisible()));
    await K(() => window.__knock.renderAll());
    await sleep(100);
    const dots = await K(() => window.__knock.R.layers.houses.getLayers().map((l) => window.__knock.inCity({ lat: l.getLatLng().lat, lng: l.getLatLng().lng })));
    check('Houses to knock show only inside the city', dots.filter((x) => x).length > 10 && dots.filter((x) => !x).length === 0, `${dots.filter((x) => x).length} in, ${dots.filter((x) => !x).length} out`);
    await gps(125, 20);
    check('A county pocket inside the city counts as outside', (await K(() => window.__knock.S.houses.get(window.__knock.R.current)?.address)) === '111 W Elm St' && (await page.locator('#city-warn').isVisible()));
    await K(([ring]) => window.__knock.createZone('North of Oak', ring), [oakOnly]);
    check('A zone outside the city loads no houses', await waitFor(() => /outside Nampa city limits, so no houses were loaded/.test(document.getElementById('toast').innerText), null, 6000));
    await K(([ring]) => window.__knock.createZone('Across the line', ring), [both]);
    check('A zone across the city line loads only the houses inside it', await waitFor(() => /outside Nampa city limits were left out/.test(document.getElementById('toast').innerText), null, 6000));
    await page.reload();
    await waitFor(() => window.__knock && window.__knock.R.map);
    check('The city is remembered after closing the app', (await K(() => window.__knock.S.city && window.__knock.S.city.name)) === 'Nampa' && (await K(() => window.__knock.R.layers.city.getLayers().length)) >= 2);
    await page.click('#zone-chip');
    await sheetButton('Change');
    await waitFor(() => !!document.querySelector('#sheet .option'));
    await sheetButton('Knock anywhere (no city limits)');
    check('City limits can be turned off', (await K(() => window.__knock.S.city)) === null && (await K(() => window.__knock.R.layers.city.getLayers().length)) === 0 && !(await page.locator('#city-warn').isVisible()));
    await ctx.close();

    // ================= No zone to draw: neighborhoods and closest houses =================
    ctx = await browser.newContext({
      viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, permissions: ['geolocation'],
      geolocation: { latitude: start.lat, longitude: start.lng, accuracy: 8 }, serviceWorkers: 'block', timezoneId: 'America/Boise',
    });
    await mocks(ctx, tilePng);
    await ctx.addInitScript(FAKE_SPEECH);
    page = await ctx.newPage();
    watchErrors(page);
    await page.goto(BASE);
    await waitFor(() => window.__knock && window.__knock.R.map);
    await page.click('#start-zone');
    await waitFor(() => !!document.querySelector('#sheet .option'));
    await sheetButton('Knock anywhere (no city limits)');
    await gps(0, 20);
    check('The start screen offers one-tap 1½ h and 2 h, or a neighborhood', (await text('#house-address')) === 'Ready to knock?' && (await page.locator('#quick-start button').count()) === 2 && (await page.locator('#quick-start').isVisible()) && (await text('#start-zone')).includes('Or pick a neighborhood'));
    await shot('start-modes');
    await page.click('#start-zone');
    await waitFor(() => /How long/.test(document.getElementById('sheet').innerText));
    await sheetButton('1 h');
    const areasShown = await waitFor(() => /Neighborhoods near you/.test(document.getElementById('sheet').innerText), null, 8000);
    const areaRows = await page.locator('#sheet .area-list .option').allInnerTexts();
    check('Picking a time lists neighborhoods near you, with houses, time and distance', areasShown && areaRows.length >= 2 && areaRows.every((t) => /\d+ houses? · about .+ · .+ away/.test(t)), areaRows.join(' | '));
    check('Neighborhoods are named after their streets', areaRows.every((t) => /W (Elm|Oak) St/.test(t)), areaRows.join(' | '));
    check('Houses loaded without drawing anything', (await K(() => window.__knock.S.houses.size)) === 44);
    await shot('neighborhoods');
    await page.locator('#sheet .chips button', { hasText: 'Most houses' }).click();
    await sleep(150);
    const counts = (await page.locator('#sheet .area-list .option small').allInnerTexts()).map((t) => parseInt(t, 10));
    check('Most houses puts the busiest neighborhood first', counts.length >= 2 && counts.every((n, i) => i === 0 || counts[i - 1] >= n), counts.join(','));
    await page.locator('#sheet .area-list .option').first().click();
    const areaId = await K(() => window.__knock.S.ui.zoneId);
    check('Tapping a neighborhood picks it and starts the timer', /^area-/.test(areaId || '') && (await K(() => window.__knock.S.ui.run && window.__knock.S.ui.run.minutes)) === 60);
    await K(() => window.__knock.goNext());
    check('Next stays inside the picked neighborhood', (await K(() => { const k = window.__knock; return k.S.houses.get(k.R.current).zoneId; })) === areaId);
    const elsewhere = await K((id) => { const h = [...window.__knock.S.houses.values()].find((x) => x.zoneId && x.zoneId !== id); return h && [h.lat, h.lng]; }, areaId);
    await K(([la, ln]) => window.__knock.setPos(la, ln, 8), elsewhere);
    check('Walking past another neighborhood keeps the one you picked', (await K(() => window.__knock.S.ui.zoneId)) === areaId);
    await page.click('#zone-chip');
    await sheetButton('Closest houses');
    await sheetButton('No timer');
    await waitFor(() => window.__knock.S.ui.mode === 'closest');
    check('Closest houses needs no zone', (await K(() => window.__knock.S.ui.zoneId)) === null && (await text('#zone-chip')).includes('Closest houses'));
    await gps(0, 20);
    await K(() => window.__knock.goNext());
    check('In Closest houses, Next goes to the closest house', (await K(() => window.__knock.S.houses.get(window.__knock.R.current).address)) === '103 W Elm St');
    const boxes = await K(() => (window.__knock.S.ui.loaded || []).length);
    await K(([la, ln]) => window.__knock.setPos(la, ln, 8), [at(2500, 0).lat, at(2500, 0).lng]);
    check('Walking past the loaded houses loads more ahead of you', await waitFor((n) => (window.__knock.S.ui.loaded || []).length > n, boxes, 6000));
    await ctx.close();

    // ================= One tap to start: 1½ h or 2 h from where you stand =================
    ctx = await browser.newContext({
      viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, permissions: ['geolocation'],
      geolocation: { latitude: start.lat, longitude: start.lng, accuracy: 8 }, serviceWorkers: 'block', timezoneId: 'America/Boise',
    });
    await mocks(ctx, tilePng);
    await ctx.addInitScript(FAKE_SPEECH);
    page = await ctx.newPage();
    watchErrors(page);
    await page.goto(BASE);
    await waitFor(() => window.__knock && window.__knock.R.map);
    check('Before a city is picked, the one-tap buttons wait', !(await page.locator('#quick-start').isVisible()));
    await page.click('#start-zone');
    await waitFor(() => !!document.querySelector('#sheet .option'));
    await sheetButton('Knock anywhere (no city limits)');
    await gps(0, 20);
    await shot('quick-start');
    await page.locator('#quick-start button', { hasText: '2 hours' }).click();
    check('One tap on 2 hours starts a 2-hour run', await waitFor(() => (window.__knock.S.ui.run || {}).minutes === 120, null, 4000));
    check('...loads the houses around you without drawing or picking', await waitFor(() => window.__knock.S.houses.size === 44, null, 8000));
    check('...in Closest houses', (await K(() => window.__knock.S.ui.mode)) === 'closest' && (await K(() => window.__knock.S.ui.zoneId)) === null);
    check('...zoomed in on where you stand, close enough to see each house', (await K(() => window.__knock.R.map.getZoom())) >= 18 && (await K(() => window.__knock.R.follow)) === true);
    await waitFor(() => !document.getElementById('next').classList.contains('hidden'));
    check('...and the run pill shows the time left', /1(19|20) min left/.test(await text('#run-pill')));
    check('While a run is on, the start row is hidden', !(await page.locator('#run-quick').isVisible()));
    await gps(0, 40); await gps(25, 40); await gps(50, 40);
    const trail = await K(() => (window.__knock.S.ui.run.trail || []).length);
    const trailLine = await K(() => window.__knock.R.layers.route.getLayers().find((l) => l.options.className === 'trail'));
    check('During a run, the path you walk is drawn on the map', trail >= 3 && !!trailLine, String(trail));
    await page.click('#next'); await sleep(400); await shot('trip-line');
    await gps(0, 20);
    const expectNext = await K(() => { const k = window.__knock; return { id: k.nextCandidate().h.id, cur: k.R.current && k.S.houses.get(k.R.current).address }; });
    await page.click('#next');
    check('Next then goes to the closest house', (await K(() => window.__knock.R.current)) === expectNext.id && /W Elm St/.test(await text('#house-address')), JSON.stringify(expectNext));
    const migrated = await K(() => { const k = window.__knock; k.S.settings.directions = true; delete k.S.settings.routeInApp; k.migrateSettings(); return k.S.settings.directions; });
    check('Phones that had Next open Google Maps switch to the in-app line once', migrated === false && (await K(() => window.__knock.S.settings.routeInApp)) === true);
    check('Next door, there\'s no Directions button (the line is enough)', !(await page.locator('#directions').isVisible()));
    const lastExt = () => K(() => window.__knock.R.lastExternal || '');
    await K(() => { window.__knock.R.lastExternal = null; });
    // ~600 m from the houses (say, a street that's all knocked): the next house is far now.
    await K(([la, ln]) => window.__knock.setPos(la, ln, 8), [at(0, 620).lat, at(0, 620).lng]);
    await page.click('#next');
    check('Next opens Google Maps by itself when the next house is over ¼ mile away', /google\.com\/maps\/dir\/.*travelmode=walking/.test(await lastExt()), await lastExt());
    check('...and a Directions button shows by its address (over 500 ft away)', await page.locator('#directions').isVisible());
    await K(() => { window.__knock.R.lastExternal = null; });
    await page.click('#directions');
    check('...which opens Google Maps to it again', /google\.com\/maps\/dir\/.*travelmode=walking/.test(await lastExt()), await lastExt());
    await shot('directions-button');
    await K(() => { window.__knock.R.lastExternal = null; });
    await K(([la, ln]) => window.__knock.setPos(la, ln, 8), [at(0, 1300).lat, at(0, 1300).lng]);
    await page.click('#next');
    check('...with driving directions when it\'s over ½ mile', /travelmode=driving/.test(await lastExt()), await lastExt());
    await K(() => { const k = window.__knock; k.R.lastExternal = null; k.S.settings.mapsOnNext = 'never'; });
    await page.click('#next');
    check('With "Never", Next stays in the app and offers Directions in a message instead', !(await lastExt()) && /away/.test(await text('#toast')) && (await page.locator('#toast button', { hasText: 'Directions' }).count()) === 1);
    await gps(0, 20);
    await K(() => { const k = window.__knock; k.R.lastExternal = null; k.S.settings.mapsOnNext = 'always'; });
    await page.click('#next');
    check('With "Every house", Next opens Google Maps even next door', /google\.com\/maps\/dir/.test(await lastExt()));
    await K(() => { window.__knock.S.settings.mapsOnNext = 'far'; });
    await page.click('#gear');
    check('Settings has the Google Maps choice: Never / When far / Every house', /Never\s*When far\s*Every house/.test(await page.locator('#sheet').innerText()) && (await page.locator('#sheet .segmented button[aria-selected="true"]').innerText()) === 'When far');
    await shot('settings-maps');
    await K(() => window.__knock.api.closeSheet());
    await shot('quick-start-running');
    await page.click('#run-pill');
    await sheetButton('End run');
    check('After a run, a slim "Start a run" row offers 1½ h and 2 h', await page.locator('#run-quick').isVisible() && /Start a run\s*1½ h\s*2 h/.test(await text('#run-quick')));
    await shot('quick-start-row');
    const areaPick = await K(() => [...window.__knock.S.zones.values()].find((z) => z.auto).id);
    await K((id) => { const k = window.__knock; k.S.ui.mode = 'areas'; k.S.ui.zoneId = id; }, areaPick);
    await page.locator('#run-quick button', { hasText: '1½ h' }).click();
    check('One tap on 1½ h starts a run in the neighborhood you picked', (await K(() => (window.__knock.S.ui.run || {}).minutes)) === 90 && (await K(() => window.__knock.S.ui.zoneId)) === areaPick);
    await page.click('#run-pill');
    await sheetButton('End run');
    await page.locator('#run-quick button', { hasText: 'Other' }).click();
    await sheetButton('3 h');
    check('Other lets you pick any length', (await K(() => (window.__knock.S.ui.run || {}).minutes)) === 180);
    await ctx.close();

    // ================= Houses the map hasn't drawn come from the city's address list =================
    FAKE_ADDR.points = [
      ...Array.from({ length: 8 }, (_, i) => addrPoint(i * 25, -150, `${2600 + i * 2} E Sunflower Dr`)), // a new street, not on the map
      addrPoint(1, 21, '101 West Elm Street'), // already on the map
      addrPoint(251, 21, '121 W Elm St'), // the map's house with no number
      addrPoint(-60, 0, '95 W Elm St'), // the corner shop
      addrPoint(30, -150, '2611 E Sunflower Dr Apt 2'), // a flat
    ];
    ctx = await browser.newContext({
      viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, permissions: ['geolocation'],
      geolocation: { latitude: start.lat, longitude: start.lng, accuracy: 8 }, serviceWorkers: 'block', timezoneId: 'America/Boise',
    });
    await mocks(ctx, tilePng);
    await ctx.addInitScript(FAKE_SPEECH);
    page = await ctx.newPage();
    watchErrors(page);
    await page.goto(BASE);
    await waitFor(() => window.__knock && window.__knock.R.map);
    await page.click('#start-zone');
    await waitFor(() => !!document.querySelector('#sheet .option'));
    await sheetButton('Knock anywhere (no city limits)');
    await gps(0, 20);
    await page.locator('#quick-start button', { hasText: '2 hours' }).click();
    await waitFor(() => window.__knock.S.houses.size >= 44, null, 8000);
    await sleep(300);
    const addrs = await K(() => [...window.__knock.S.houses.values()].map((h) => [h.address, h.source]));
    const sun = addrs.filter(([a]) => /Sunflower/.test(a || ''));
    check('A street missing from the map loads from the city\'s address list', sun.length === 8 && sun.every(([, s]) => s === 'address'), sun.map(([a]) => a).join(', '));
    check('A map house with no number gets it from the address list', addrs.some(([a, s]) => a === '121 W Elm St' && s === 'osm'));
    check('Houses already on the map aren\'t doubled, and shops and flats stay out', addrs.length === 52 && !addrs.some(([a]) => /^(95 W Elm|.*Apt)/.test(a || '')), addrs.length + ' houses');
    check('The new street makes its own neighborhood', await K(() => [...window.__knock.S.zones.values()].some((z) => /Sunflower/.test(z.name))));
    await K(([la, ln]) => window.__knock.setPos(la, ln, 8), [at(0, -140).lat, at(0, -140).lng]);
    await K(() => window.__knock.goNext());
    check('Next takes you down the new street', /E Sunflower Dr/.test(await text('#house-address')));
    await shot('address-list-street');
    const lot = await K(() => window.__knock.R.current);
    await page.click('#house-address');
    await sheetButton('Not a house (empty lot)');
    check('"Not a house" takes an empty lot off the map', !(await K((id) => window.__knock.S.houses.has(id), lot)) && (await K((id) => window.__knock.S.ui.gone.includes(id), lot)));
    await K(async () => { const k = window.__knock; k.S.ui.loaded = []; await k.loadAround(k.R.pos); });
    check('...and reloading the area doesn\'t bring it back', !(await K((id) => window.__knock.S.houses.has(id), lot)) && (await K(() => window.__knock.S.houses.size)) === 51);
    await K(() => window.__knock.goNext());
    check('...and Next moves on to a real house', (await K(() => window.__knock.R.current)) !== lot && !!(await K(() => window.__knock.R.current)));
    await ctx.close();

    // The map is slow: houses from the address list show at once, the map's merge in later, no doubles.
    ctx = await browser.newContext({
      viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ['geolocation'],
      geolocation: { latitude: start.lat, longitude: start.lng, accuracy: 8 }, serviceWorkers: 'block', timezoneId: 'America/Boise',
    });
    await mocks(ctx, tilePng);
    await ctx.addInitScript(() => { window.__knockMapWaitMs = 300; });
    await ctx.route('https://overpass-api.de/**', async (r) => { await sleep(2500); r.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(OVERPASS) }); });
    page = await ctx.newPage();
    watchErrors(page);
    await page.goto(BASE);
    await waitFor(() => window.__knock && window.__knock.R.map);
    await page.click('#start-zone');
    await waitFor(() => !!document.querySelector('#sheet .option'));
    await sheetButton('Knock anywhere (no city limits)');
    await gps(0, 20);
    const tapped = Date.now();
    await page.locator('#quick-start button', { hasText: '2 hours' }).click();
    await waitFor(() => window.__knock.S.houses.size > 0, null, 8000);
    const firstWave = await K(() => window.__knock.S.houses.size);
    check('When the map is slow, the address list\'s houses show without waiting for it', firstWave === 11 && Date.now() - tapped < 2400, `${firstWave} houses after ${Date.now() - tapped} ms`);
    check('...and the map\'s houses merge in when it answers (the corner shop\'s address drops out)', await waitFor(() => window.__knock.S.houses.size === 52, null, 8000) && !(await K(() => [...window.__knock.S.houses.values()].some((h) => h.address === '95 W Elm St'))), String(await K(() => window.__knock.S.houses.size)));
    const late = await K(() => [...window.__knock.S.houses.values()].map((h) => [h.address, h.source, !!h.outline]));
    check('...without doubling a house that\'s on both', late.filter(([a]) => /^101 W(est)? Elm/.test(a || '')).length === 1 && late.filter(([a]) => a === '121 W Elm St').length === 1 && late.find(([a]) => a === '121 W Elm St')[2], JSON.stringify(late.filter(([a]) => /^(101|121) /.test(a || ''))));
    await ctx.close();

    // The map service is down: the address list alone is enough.
    ctx = await browser.newContext({
      viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ['geolocation'],
      geolocation: { latitude: start.lat, longitude: start.lng, accuracy: 8 }, serviceWorkers: 'block', timezoneId: 'America/Boise',
    });
    await mocks(ctx, tilePng);
    // This phone loaded an area on an older version, before the address lists.
    await ctx.addInitScript(([b]) => { if (!localStorage.getItem('knock-ui')) localStorage.setItem('knock-ui', JSON.stringify({ loaded: [b] })); }, [{ s: start.lat - 0.01, w: start.lng - 0.01, n: start.lat + 0.01, e: start.lng + 0.01 }]);
    for (const host of ['https://overpass-api.de/**', 'https://overpass.kumi.systems/**', 'https://maps.mail.ru/**', 'https://overpass.private.coffee/**']) {
      await ctx.route(host, (r) => r.fulfill({ status: 504, body: 'Gateway timeout' }));
    }
    page = await ctx.newPage();
    watchErrors(page);
    await page.goto(BASE);
    await waitFor(() => window.__knock && window.__knock.R.map);
    await page.click('#start-zone');
    await waitFor(() => !!document.querySelector('#sheet .option'));
    check('Areas loaded on an older version load again to pick up the address list', (await K(() => window.__knock.S.ui.housesVer)) === 2 && (await K(() => (window.__knock.S.ui.loaded || []).length)) === 0);
    await sheetButton('Knock anywhere (no city limits)');
    await gps(0, -150);
    await page.locator('#quick-start button', { hasText: '1½ hours' }).click();
    check('With the map service down, houses still load from the address list', await waitFor(() => [...window.__knock.S.houses.values()].filter((h) => h.source === 'address').length >= 10, null, 8000));
    await page.click('#next');
    check('...and Next works', /\d+ (E Sunflower Dr|W Elm St)/.test(await text('#house-address')));
    FAKE_ADDR.points = [];
    await ctx.close();

    // ================= A new version reaches the phone by itself =================
    // A copy of the site served like GitHub Pages (the browser may keep each file 10 minutes),
    // so the test can ship a new version while the app is open.
    const UPD = fs.mkdtempSync(path.join(os.tmpdir(), 'knock-update-'));
    fs.cpSync(ROOT, UPD, { recursive: true, filter: (f) => !['node_modules', 'tests', '.git'].includes(path.relative(ROOT, f).split(path.sep)[0]) });
    const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
    const updServer = http.createServer((req, res) => {
      let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (p.endsWith('/')) p += 'index.html';
      const f = path.join(UPD, p);
      if (!f.startsWith(UPD) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'max-age=600' });
      fs.createReadStream(f).pipe(res);
    });
    await new Promise((r) => updServer.listen(PORT + 1, r));
    try {
      // No faked requests here: Playwright turns the browser's cache off whenever it fakes
      // any, and that cache is what this test is about. No map tiles, so nothing goes out.
      ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ['geolocation'], geolocation: { latitude: start.lat, longitude: start.lng }, timezoneId: 'America/Boise' });
      await ctx.addInitScript(() => { window.__knockNoNav = true; window.__knockNoTiles = true; });
      page = await ctx.newPage();
      watchErrors(page);
      await page.goto(`http://localhost:${PORT + 1}/`);
      await waitFor(() => window.__knock && window.__knock.R.map);
      await page.evaluate(async () => { await navigator.serviceWorker.ready; });
      await page.reload();
      await waitFor(() => window.__knock && window.__knock.R.map && !!navigator.serviceWorker.controller, null, 5000);
      const swFile = path.join(UPD, 'sw.js'), mainFile = path.join(UPD, 'js', 'main.js');
      fs.writeFileSync(swFile, fs.readFileSync(swFile, 'utf8').replace(/const VERSION = '[^']+'/, "const VERSION = 'knock-v999'"));
      fs.writeFileSync(mainFile, fs.readFileSync(mainFile, 'utf8').replace(/const APP_VERSION = \d+;/, 'const APP_VERSION = 999;'));
      await page.evaluate(() => { window.__oldPage = true; });
      const reloaded = page.waitForEvent('load', { timeout: 20000 }).then(() => true, () => false);
      await page.evaluate(async () => { await (await navigator.serviceWorker.getRegistration()).update(); });
      const didReload = await reloaded;
      await waitFor(() => window.__knock && window.__knock.R.map, null, 8000);
      check('A new version reloads the open app by itself', didReload && (await K(() => !window.__oldPage)));
      await page.click('#gear');
      await waitFor(() => !!document.getElementById('app-version'));
      check('After an update the app runs the new version (shown in Settings)', (await text('#app-version')).startsWith('Knock version 999.'));
      check('The old version\'s offline copy is cleared', JSON.stringify(await K(async () => (await caches.keys()).filter((k) => k.startsWith('knock-v')))) === '["knock-v999"]');
      await ctx.close();
    } finally {
      updServer.close();
      fs.rmSync(UPD, { recursive: true, force: true });
    }
    const swVer = (fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8').match(/const VERSION = 'knock-v(\d+)'/) || [])[1];
    const appVer = (fs.readFileSync(path.join(ROOT, 'js', 'main.js'), 'utf8').match(/const APP_VERSION = (\d+);/) || [])[1];
    check('The app and its offline copy carry the same version number', !!swVer && swVer === appVer, `sw.js ${swVer}, main.js ${appVer}`);

    // ---- The demo also runs as a plain page on a computer (npm run demo), no Claude viewer needed ----
    ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'America/Boise' });
    const demoPage = await ctx.newPage();
    const demoErrors = [];
    demoPage.on('pageerror', (e) => demoErrors.push(e.message));
    demoPage.on('console', (m) => { if (m.type() === 'error') demoErrors.push(m.text()); });
    await demoPage.goto(BASE + 'demo/');
    await demoPage.waitForFunction(() => window.__knock && window.__knock.S.houses.size > 50 && window.__knock.R.current, null, { timeout: 15000 });
    check('The demo opens as a plain page on a laptop, with its sample neighbourhood', (await demoPage.locator('#house-address').innerText()).length > 3 && !(await demoPage.locator('#boot-error').count()));
    check('The demo does not install the real app\'s offline cache', await demoPage.evaluate(async () => !navigator.serviceWorker || (await navigator.serviceWorker.getRegistrations()).length === 0));
    check('No JavaScript errors in the laptop demo', demoErrors.length === 0, demoErrors.join(' | '));
    await ctx.close();

    // ---- The one-file demo opens by double-click: no server, no outside requests ----
    ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, timezoneId: 'America/Boise' });
    const onePage = await ctx.newPage();
    const oneErrors = [], oneOutside = [];
    onePage.on('pageerror', (e) => oneErrors.push(e.message));
    onePage.on('console', (m) => { if (m.type() === 'error') oneErrors.push(m.text()); });
    onePage.on('request', (r) => { if (!/^(file|data|blob):/.test(r.url())) oneOutside.push(r.url()); });
    await onePage.goto('file://' + path.join(ROOT, 'demo', 'knock-demo-standalone.html'));
    await onePage.waitForFunction(() => window.__knock && window.__knock.S.houses.size > 50 && window.__knock.R.current, null, { timeout: 15000 });
    const oneFirst = await onePage.locator('#house-address').innerText();
    await onePage.click('#outcomes button[data-o="no"]');
    await sleep(300);
    await onePage.click('#next');
    await onePage.waitForFunction((a) => document.querySelector('#house-address').textContent !== a, oneFirst, { timeout: 8000 });
    check('The one-file demo opens from a double-clicked file and Next walks to the next house', !(await onePage.locator('#boot-error').count()));
    check('The one-file demo needs nothing from the internet', oneOutside.length === 0, oneOutside.join(' | '));
    check('No JavaScript errors in the one-file demo', oneErrors.length === 0, oneErrors.join(' | '));
    await ctx.close();
  } catch (e) {
    console.error(e);
    check('Test run finished without crashing', false, e.message);
  } finally {
    await browser.close();
    server.kill();
  }

  check('No JavaScript errors in the app', consoleErrors.length === 0, consoleErrors.join(' | '));
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
})();
