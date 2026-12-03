// Demo layer: seeds two weeks of sample knocking, draws the streets, walks "you"
// around, plays sample door conversations and Scott's side of a lead.
// The real app loads this too, but it only runs in practice mode (see demo/setup.js).
import { housesFromOverpass } from '../js/osm.js';
import { analyzeTranscript } from '../js/analyze.js';
import { bboxOf, dist } from '../js/geo.js';
import { b64urlDecode, b64urlEncode, fmtMoney } from '../js/util.js';
import { HOMES, ZONES, NEW_BUILD, overpass, reverse, streetLines, toLL } from './world.js';

const K = window.__knock;
const D = window.__demo; // undefined unless the demo or practice mode is on
const PRACTICE = !!window.__knockPractice;
const WORD = PRACTICE ? 'Practice' : 'Demo';
if (D) { D.overpass = overpass; D.reverse = reverse; }

const { S, R } = K;
const { el, toast, openSheet, closeSheet } = K.api;


// ------------------------------------------------------------------
// Sample history
// ------------------------------------------------------------------
function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const PITCH = "Hi, I'm with Scott's Epoxy, we're doing free garage floor quotes in the neighborhood this week";
const NO_LINES = {
  'Not interested': "We're not interested, thanks",
  'Too expensive': "It's too expensive for us right now",
  Renting: 'We rent the house, sorry',
  'Just moved in': 'We just moved in last month',
  'Already done': 'We already did ours last year',
  'Moving soon': "We're moving in the spring",
  'Do it myself': "I'll probably do it myself",
};
const REASON_BAG = ['Not interested', 'Not interested', 'Not interested', 'Too expensive', 'Too expensive', 'Renting', 'Renting', 'Already done', 'Already done', 'Just moved in', 'Do it myself', 'Moving soon'];
const PEOPLE = [
  { name: 'Jordan Avery', phone: '208-555-0131', garage: '3-car', measure: '32 x 24 ft' },
  { name: 'Sam Whitfield', phone: '208-555-0164', garage: '2-car', measure: '22 x 22 ft' },
  { name: 'Riley Chen', phone: '208-555-0188', garage: '2-car', measure: '' },
];

async function seed() {
  const now = new Date();
  const day = (d, h, m) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + d, h, m, 0, 0);
  const zones = ZONES.map((z, i) => ({ id: 'demo-z' + i, name: z.name, ring: z.ring, bbox: bboxOf(z.ring), created: day(-20 + i, 9, 0).toISOString() }));
  for (const z of zones) await K.api.putZone(z);

  const everywhere = [[-90, -120], [760, -120], [760, 220], [-90, 220]].map(([x, y]) => { const p = toLL(x, y); return [p.lat, p.lng]; });
  const houses = housesFromOverpass(overpass(), everywhere);
  const byWay = new Map(HOMES.map((h) => [h.id, h]));
  for (const h of houses) { h.knocks = []; h.outcome = null; h.meta = byWay.get(Number(h.id.replace('osm-w', ''))); }
  K.api.assignZones(houses);

  // Walk order through Sandstone Ridge; the last 8 houses on Juniper's north side are left for you.
  const inA = (h) => h.zoneId === zones[0].id;
  const order = (street, side) => houses.filter((h) => inA(h) && h.meta.street === street && h.meta.side === side).sort((a, b) => a.meta.x - b.meta.x);
  const walk = [...order('W Sandstone Dr', 1), ...order('W Sandstone Dr', -1), ...order('W Juniper St', -1), ...order('W Juniper St', 1).slice(0, 4)];
  const sessions = [[-16, 15, 40], [-13, 16, 30], [-10, 17, 10], [-7, 15, 55], [-4, 17, 25], [-2, 16, 45]];
  const per = Math.ceil(walk.length / sessions.length);
  const rnd = mulberry32(11);
  const pick = (weights) => { let r = rnd(), acc = 0; for (const [o, w] of weights) { acc += w; if (r <= acc) return o; } return weights[0][0]; };
  const weightsAt = (hour) => hour < 16 ? [['no_answer', 0.62], ['no', 0.32], ['yes', 0.06]]
    : hour < 17 ? [['no_answer', 0.5], ['no', 0.41], ['yes', 0.09]]
      : [['no_answer', 0.36], ['no', 0.53], ['yes', 0.11]];

  const knock = (h, t, o, voice, extra = {}) => {
    let k = { t: t.toISOString(), o, src: voice ? 'voice' : 'tap' };
    if (voice && (o !== 'no_answer' || extra.lines)) {
      const reason = extra.reason || REASON_BAG[Math.floor(rnd() * REASON_BAG.length)];
      const lines = extra.lines || (o === 'no' ? [PITCH, NO_LINES[reason]]
        : [PITCH, 'How much would it cost for our three car garage?', 'Sounds good, send me a quote']);
      const a = analyzeTranscript(lines, t);
      k = { ...k, summary: a.summary, transcript: a.transcript };
      if (o === 'no') k.reason = a.reason || reason;
      h.notes = (h.notes ? h.notes + '\n' : '') + `${t.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}: ${a.summary}`;
    } else if (o === 'no') {
      k.reason = extra.reason || (rnd() < 0.5 ? REASON_BAG[Math.floor(rnd() * REASON_BAG.length)] : undefined);
      if (!k.reason) delete k.reason;
    }
    h.knocks.push(k);
    h.outcome = o;
    if (o === 'no') h.reason = k.reason || null;
  };

  walk.forEach((h, i) => {
    const [d, hh, mm] = sessions[Math.min(sessions.length - 1, Math.floor(i / per))];
    const t = new Date(day(d, hh, mm).getTime() + (i % per) * (150 + Math.floor(rnd() * 70)) * 1000);
    knock(h, t, pick(weightsAt(t.getHours())), rnd() < 0.6);
  });

  // Story beats, so every screen has something to show.
  const yesHouses = [walk[5], walk[17], walk[30]];
  yesHouses.forEach((h, i) => {
    h.knocks = []; h.notes = '';
    knock(h, new Date(day(sessions[Math.floor(walk.indexOf(h) / per)][0], 17, 20 + i * 7)), 'yes', true);
    h.lead = { ...PEOPLE[i] };
  });
  yesHouses[0].lead.sentAt = day(-9, 19, 0).toISOString();
  yesHouses[0].result = { status: 'sold', amount: 2850, at: day(-5, 12, 10).toISOString() };
  yesHouses[1].lead.sentAt = day(-6, 18, 30).toISOString();
  yesHouses[1].result = { status: 'not_sold', amount: null, at: day(-3, 9, 40).toISOString() };

  // "Come back later" stays yellow, with what they said in the notes.
  const later = walk[9];
  later.knocks = []; later.notes = '';
  knock(later, day(-4, 17, 50), 'no_answer', true, { lines: [PITCH, "Now's not a good time, we're eating dinner", 'Come back tomorrow at 5:30'] });

  // A no that turned into a yes.
  const turn = walk[2];
  turn.knocks = []; turn.notes = ''; delete turn.lead;
  knock(turn, day(-16, 15, 46), 'no', true, { reason: 'Too expensive', lines: [PITCH, "It's too expensive for us right now"] });
  knock(turn, day(-4, 17, 35), 'yes', true, { lines: [PITCH, "We talked it over since you came by. What would it cost for the two car if we did it this spring?", "OK, let's set something up"] });
  turn.lead = { name: 'Casey Morgan', phone: '208-555-0119', garage: '2-car', measure: '' };

  // No-soliciting signs are simply red.
  for (const [h, d] of [[walk[12], -13], [walk[26], -7]]) { h.knocks = []; h.notes = ''; knock(h, day(d, 16, 40), 'no', false, { reason: 'No soliciting sign' }); }

  // New owners (from county sale dates).
  const saleIn = (days) => day(-days, 12, 0).toISOString().slice(0, 10);
  const juniperNorth = order('W Juniper St', 1);
  juniperNorth[6].saleDate = saleIn(120);
  const quail = houses.filter((h) => h.zoneId === zones[1].id);
  quail[3].saleDate = saleIn(45); quail[14].saleDate = saleIn(200);
  for (const h of houses) delete h.meta;

  await K.api.putHouses(houses);
  Object.assign(S.settings, { repName: '', repPhone: '208-555-0142', scottName: 'Scott', scottPhone: '208-555-0177', scottEmail: 'scott@example.com', directions: true, handsFree: false });
  await K.api.saveSettings();
  Object.assign(S.ui, { zoneId: zones[0].id, filter: 'all', route: null, statsRange: 'all' });
  await K.api.saveUi();
  K.api.refreshPitch();
  K.renderAll();
  K.api.fitInitial();
}

// ------------------------------------------------------------------
// Map: draw the streets (the real app shows OpenStreetMap here)
// ------------------------------------------------------------------
function drawStreets() {
  const map = R.map;
  map.createPane('streets').style.zIndex = 300;
  map.getPane('streets').style.pointerEvents = 'none';
  const casing = [], fill = [], labels = L.layerGroup();
  for (const s of streetLines()) {
    casing.push(L.polyline(s.line, { pane: 'streets', color: '#d6d0c4', weight: 10, lineCap: 'round', interactive: false }).addTo(map));
    fill.push(L.polyline(s.line, { pane: 'streets', color: '#ffffff', weight: 7, lineCap: 'round', interactive: false }).addTo(map));
    const a = s.line[0], b = s.line[1];
    const mid = s.vertical ? [a[0] + (b[0] - a[0]) * 0.62, a[1]] : [a[0], a[1] + (b[1] - a[1]) * 0.5];
    L.marker(mid, { pane: 'streets', interactive: false, keyboard: false, icon: L.divIcon({ className: '', iconSize: null, html: el('span', { class: 'street-label' + (s.vertical ? ' vertical' : ''), text: s.name }) }) }).addTo(labels);
  }
  labels.addTo(map);
  const size = () => {
    const z = map.getZoom();
    const px = Math.max(3, 11 / (156543 * Math.cos((43.58 * Math.PI) / 180) / 2 ** z)); // ~11 m wide roads
    casing.forEach((l) => l.setStyle({ weight: px + 3 }));
    fill.forEach((l) => l.setStyle({ weight: px }));
    if (z >= 16) labels.addTo(map); else map.removeLayer(labels);
  };
  map.on('zoomend', size);
  size();
  map.attributionControl.addAttribution(PRACTICE ? 'Pretend streets' : 'Demo streets');
}

// ------------------------------------------------------------------
// Walking around
// ------------------------------------------------------------------
let walking = null;
function walkTo(lat, lng, ms = 1400) {
  clearInterval(walking);
  const from = D.pos ? { lat: D.pos.coords.latitude, lng: D.pos.coords.longitude } : { lat, lng };
  const steps = Math.max(1, Math.round(ms / 120));
  let i = 0;
  walking = setInterval(() => {
    i++;
    const f = i / steps;
    D.moveTo(from.lat + (lat - from.lat) * f, from.lng + (lng - from.lng) * f);
    if (i >= steps) { clearInterval(walking); walking = null; }
  }, 120);
}

/** Stand on the sidewalk in front of a house. */
function walkToHouse(h, ms) {
  const p = { lat: h.lat, lng: h.lng };
  const street = HOMES.find((x) => { const q = toLL(x.x, x.y); return Math.abs(q.lat - h.lat) < 4e-5 && Math.abs(q.lng - h.lng) < 6e-5; });
  const off = street ? street.side * -9 / 111320 : 0;
  walkTo(p.lat + off, p.lng, ms);
}

function startWalking() {
  if (D.pos) return;
  const first = K.nextCandidate();
  const h = first ? first.h : [...S.houses.values()][0];
  if (!h) return;
  D.moveTo(h.lat - 9 / 111320, h.lng);
}

// ------------------------------------------------------------------
// Links the preview can't open: Maps, texts, email, calendar
// ------------------------------------------------------------------
function interceptLinks() {
  window.__knockExternal = (url) => {
    if (url.startsWith('https://www.google.com/maps/dir/')) {
      const m = url.match(/destination=([-\d.]+),([-\d.]+)/);
      const target = m && [...S.houses.values()].find((h) => Math.abs(h.lat - +m[1]) < 1e-7 && Math.abs(h.lng - +m[2]) < 1e-7);
      if (target) {
        const d = D.pos ? dist({ lat: D.pos.coords.latitude, lng: D.pos.coords.longitude }, target) : 0;
        walkToHouse(target, Math.min(2400, 500 + d * 12));
      }
      toast(PRACTICE ? 'Walking there. When you knock for real, Google Maps opens with directions.' : 'Walking there. On your phone, Google Maps opens with walking directions.', { ms: 3500 });
      return true;
    }
    if (url.startsWith('https://calendar.google.com/')) {
      toast(PRACTICE ? 'When you knock for real, Google Calendar opens with this filled in.' : 'On your phone, Google Calendar opens with this appointment filled in.', { ms: 4500 });
      return true;
    }
    if (url.startsWith('sms:') || url.startsWith('mailto:')) {
      const body = decodeURIComponent((url.split(/[?&]body=/)[1] || '').replace(/\+/g, '%20'));
      showScottMessage(body, url.startsWith('sms:') ? 'Text' : 'Email');
      return true;
    }
    return false;
  };
}

function showScottMessage(body, via) {
  const code = (body.match(/scott\.html#([A-Za-z0-9_-]+)/) || [])[1];
  const app = via === 'Text' ? 'Messages' : 'email';
  openSheet(`${via} to Scott`, PRACTICE ? `Practice: nothing was sent. For real, your ${app} app opens with this ready to send.` : `On your phone this opens your ${app} app with this ready to send.`,
    el('pre', { class: 'demo-msg', text: body.replace(/https?:\/\/\S+scott\.html#\S+/, '[link to Scott\'s sold / not-sold page]') }),
    el('div', { class: 'actions' },
      code ? el('button', { class: 'btn primary', type: 'button', text: 'See what Scott sees', onclick: () => showScottPage(code) }) : null,
      el('button', { class: 'btn ghost', type: 'button', text: 'Close', onclick: closeSheet })));
}

function showScottPage(code) {
  let lead;
  try { lead = b64urlDecode(code); } catch { return; }
  let status = null;
  const amount = el('input', { type: 'text', inputmode: 'decimal', placeholder: 'e.g. 2400', 'aria-label': 'Job amount', value: '2,400' });
  const sold = el('button', { class: 'btn primary', type: 'button', text: 'Sold', 'aria-pressed': 'false' });
  const not = el('button', { class: 'btn ghost', type: 'button', text: 'Not sold', 'aria-pressed': 'false' });
  const send = el('button', { class: 'btn primary', type: 'button', text: `Text the result to ${lead.rn || 'the rep'}`, disabled: true });
  const pickIt = (s) => { status = s; sold.setAttribute('aria-pressed', String(s === 'sold')); not.setAttribute('aria-pressed', String(s !== 'sold')); amountWrap.hidden = s !== 'sold'; send.disabled = false; };
  const amountWrap = el('div', {}, el('label', { text: 'Job amount ($)' }), amount);
  sold.onclick = () => pickIt('sold');
  not.onclick = () => pickIt('not_sold');
  send.onclick = async () => {
    const amt = status === 'sold' ? parseFloat(amount.value.replace(/[^\d.]/g, '')) || null : null;
    const result = b64urlEncode({ id: lead.id, a: lead.a, s: status, amt, t: new Date().toISOString() });
    closeSheet();
    toast(`Scott's text arrives: "Lead result for ${lead.a}: ${status === 'sold' ? 'SOLD ' + fmtMoney(amt) : 'NOT SOLD'}". You tap the link…`, { ms: 2500 });
    setTimeout(() => K.applyResultCode(result), 2200);
  };
  openSheet(lead.a, `Scott's page. He opens it from your text: no app or account needed. Homeowner: ${lead.n || 'not given'}.`,
    el('p', { class: 'demo-note', text: 'Did this job sell?' }),
    el('div', { class: 'row2' }, sold, not),
    amountWrap,
    el('div', { class: 'actions' }, send));
  amountWrap.hidden = true;
}

// ------------------------------------------------------------------
// Demo controls and sample voice phrases
// ------------------------------------------------------------------
const SAMPLES = [
  ['“We rent, sorry”', [PITCH, 'Oh, we rent the house, sorry']],
  ['“How much for a 2-car?”', [PITCH, 'How much would it cost for our two car garage?', 'Sounds good, send me a quote']],
  ['“Come back tomorrow at 5”', [PITCH, "I'd have to talk to my wife first", 'Can you come back tomorrow at 5?']],
  ['“Not interested”', [PITCH, "We're not interested, thanks"]],
];
const COMMANDS = ['No answer', 'Next door', 'Drop pin', 'Mark yes'];

function addControls() {
  R.map.on('contextmenu', (e) => { if (!R.drawing) { walkTo(e.latlng.lat, e.latlng.lng, 900); toast('Walking there…', { ms: 1500 }); } });
  const btn = el('button', { class: 'demo-fab', type: 'button', text: WORD, 'aria-label': `${WORD} controls`, onclick: openDemoSheet });
  document.querySelector('.map-wrap').append(btn);

  const panel = el('div', { class: 'demo-voice', hidden: true, role: 'group', 'aria-label': 'Sample things to say' },
    el('p', { text: 'Tap something to “say” it at this door. Each conversation ends with you saying “next door”.' }),
    el('div', { class: 'demo-phrases' }, SAMPLES.map(([label, lines]) => el('button', { type: 'button', text: label, onclick: () => say([...lines, 'next door']) }))),
    el('div', { class: 'demo-phrases' }, COMMANDS.map((c) => el('button', { type: 'button', class: 'cmd', text: c, onclick: () => say([c]) }))));
  document.querySelector('.map-wrap').append(panel);
  const sync = () => {
    const on = !!(R.voice && R.voice.want);
    panel.hidden = !on || R.tab !== 'knock' || !!R.drawing;
    document.body.classList.toggle('demo-voice-on', !panel.hidden);
    if (!panel.hidden) document.body.style.setProperty('--demo-voice-h', panel.offsetHeight + 'px');
  };
  new MutationObserver(sync).observe(document.getElementById('mic'), { attributes: true, attributeFilter: ['class'] });
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => setTimeout(sync, 0)));
  sync();
}

function say(lines) {
  if (!D.rec) { toast('Turn on the mic first.'); return; }
  lines.forEach((t, i) => setTimeout(() => D.say(t), i * 350));
}

function openDemoSheet() {
  const go = (fn) => () => { closeSheet(); fn(); };
  openSheet(PRACTICE ? 'Practice mode' : 'Demo', PRACTICE
    ? 'A pretend neighbourhood with two weeks of made-up knocking. Everything works. GPS, the microphone, Google Maps, texts and Scott are pretend, so nothing goes out.'
    : 'This is the real app on a sample Nampa-style neighbourhood with two weeks of made-up knocking. GPS, the microphone, Google Maps, texts and Scott are simulated here.',
    el('div', { class: 'actions' },
      el('button', { class: 'btn primary', type: 'button', text: 'Walk to the next house', onclick: go(() => { const c = K.nextCandidate(); if (c) walkToHouse(c.h, 1600); else toast('No unknocked houses left.'); }) }),
      el('button', { class: 'btn ghost', type: 'button', text: 'Turn on hands-free and try voice', onclick: go(() => { if (!(R.voice && R.voice.want)) K.toggleVoice(); }) }),
      el('button', { class: 'btn ghost', type: 'button', text: 'Stand at a new build that isn\'t on the map', onclick: go(() => { walkTo(NEW_BUILD.lat, NEW_BUILD.lng, 1800); R.map.setView([NEW_BUILD.lat, NEW_BUILD.lng], 18); setTimeout(() => toast('No house here. Tap Drop pin.'), 1900); }) }),
      el('button', { class: 'btn ghost', type: 'button', text: 'See leads', onclick: go(() => K.api.switchTab('leads')) }),
      el('button', { class: 'btn ghost', type: 'button', text: 'See stats', onclick: go(() => K.api.switchTab('stats')) }),
      el('button', { class: 'btn danger', type: 'button', text: PRACTICE ? 'Start practice over' : 'Start the demo over', onclick: go(async () => { await K.api.wipeAll(); R.current = null; R.lock = null; R.seg = null; D.pos = null; await seed(); startWalking(); toast(`${WORD} reset`); }) }),
      PRACTICE ? el('button', { class: 'btn ghost', type: 'button', text: 'Leave practice mode', onclick: () => K.api.leavePractice() }) : null),
    el('p', { class: 'note', text: 'Tip: long-press (or right-click) the map to walk somewhere. Next walks you to the next house.' }),
    el('p', { class: 'note', text: 'Things to try: log a door with one tap and watch its patch of land turn red, tap Next, start a timed run from the zone name at the top, and send a yes to Scott from Leads.' }));
}

// ------------------------------------------------------------------
// Start (no top-level await, so older iPhones can run it too)
// ------------------------------------------------------------------
(async () => {
  if (!D) return; // the normal app: nothing to do
  await K.ready;
  drawStreets();
  addControls();
  interceptLinks();
  // A new version of the demo starts from fresh sample data once.
  const DEMO_VERSION = '2';
  let seen = null;
  try { seen = localStorage.getItem('knock-demo-version'); } catch { /* storage blocked */ }
  if (seen !== DEMO_VERSION && S.houses.size) await K.api.wipeAll();
  if (!S.houses.size) await seed();
  try { localStorage.setItem('knock-demo-version', DEMO_VERSION); } catch { /* storage blocked */ }
  startWalking();
})();
