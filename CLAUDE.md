# Knock: notes for Claude Code

Door-knocking app for one rep selling epoxy garage floors in Nampa, Idaho. Yeses go to Scott, who closes. Static PWA: plain HTML/CSS/ES modules, no build step, no server, no accounts, no paid services. Data lives on the phone (IndexedDB). The README explains the app for the rep; this file explains how to work on it.

## Run it
```
npm run setup      # once: installs Playwright and its Chromium
npm run serve      # http://localhost:8080
npm test           # 31 logic tests
npm run e2e        # 226 checks in a phone-sized Chromium (fake GPS, mic and map service, no internet needed)
npm run demo       # rebuilds the demo and serves it: open http://localhost:8081/demo/
```
The build also writes `demo/knock-demo-standalone.html`. It's the whole demo in one file (the modules are packed by a small packer in `demo/build.mjs`), so it opens with a double-click and no server. Keep imports in the simple form `import { a, b } from './x.js';`, or the packer stops with an error.
`node demo/build.mjs` also writes `demo/knock-demo.html` and `demo/files.json`: the same demo built for the Claude artifact viewer, using a content-hashed folder per build. That viewer refuses older Safari versions ("This browser isn't supported"). When that happens, use Chrome or `npm run demo`.
Run both test suites after every change. Add an e2e check for every new behaviour.

**Live app:** https://quinnfarnsworth1-rgb.github.io/knock/ (GitHub Pages, `main` branch, root). A push to `main` deploys it in about a minute. To ship a change, bump `VERSION` in `sw.js` **and** `APP_VERSION` in `js/main.js` to the same number (an e2e check fails if they differ). Settings shows "Knock version N", so the owner can tell which version the phone runs.
Updates: the new service worker installs with `cache: 'reload'` (GitHub Pages lets the browser keep files 10 minutes, which once left a phone on the old code), then reloads the open app. The e2e update check runs without request mocks because Playwright turns the HTTP cache off when routing.

## Working with the owner
- Do nearly everything yourself. When the owner has to do something (an account, an approval), send a direct link that lands on the exact button to press. Don't send instructions to go find things.
- Keep messages short and plain. The owner often reads on an iPhone.

## Decisions the owner has made (keep them)
- **Four dots:** no answer = yellow `#f0b400`, no = red `#e03131`, yes = green `#2b8a3e`, no soliciting = black `#343a40` (2026-12-07: the owner asked for a no-soliciting dot). Return appointments and follow-ups were removed on purpose ("we can add it later"). "Come back later" from voice counts as no answer.
- **No-soliciting sign** is its own outcome `nosolicit` (4th button in the row): a black dot, not a door knocked (`isDoor()`; Stats shows "Plus N no-soliciting signs skipped"), never suggested again. Up to v14 it was saved as `no` + reason `No soliciting sign`; `normalizeHouse` converts those.
- **Changing a dot changes the data** (owner: "I changed a bunch of dots but the data didn't change"; v14 added a knock per tap). `knockMode`: the same day, or away from the house (over `AT_DOOR_M` 50 m, e.g. fixing dots on the couch), a different dot fixes the last knock (`fixKnock`: keeps its time, sets `was`/`fixed`); the same dot again adds nothing; only at the door on a later day is it a new knock. Same-day doubles saved by v14 were folded into one knock on upgrade (`mergeSameDay`; originals kept in `h.oldKnocks`).
- **Clear dot** (the "nothing" dot, by the address and in the profile): `clearKnock` removes the last knock, back to the house's previous dot or not knocked. Undo in the toast.
- **Tapping a dot on the map opens the house profile** (`onHouseTap` → `openHouse`), with the five dot buttons at the top; the sheet re-renders when one is tapped.
- **Map:** every house gets its own patch of land (Voronoi cell inside the zone). It's green until knocked and red once knocked (whatever the answer), so the red spreads as the rep works. The dot shows the outcome colour. Keep the dots tidy.
- **Next** goes to the closest unknocked house and works street by street. When a zone is done it moves to the closest next zone. It must never jump to a random house. New owners (★) get only a 10 m bonus.
- **City limits:** the owner may only knock inside one city (Nampa). The first step is "Pick your city"; outside the limits the map is shaded, houses don't load, Next never goes there, white to-knock dots aren't drawn, and a red "Outside <city> city limits" pill shows. County pockets (holes) count as outside. "Knock anywhere" turns it off (`settings.anyCity`).
- **No drawing zones by default** (the owner said drawing takes too long). Two modes: **Pick a neighborhood** (pick a time, then tap one of the ready-made areas listed nearby with houses, time and distance; sort Closest / Most houses) and **Closest houses** (no zone; Next = closest unknocked house; more houses load ahead as the rep walks). Drawing a zone is still there as "Or draw your own zone". Areas come from `js/areas.js`: 250 m squares on a fixed grid (ids `area-<row>-<col>`, zones with `auto: true`), loaded 1.5 km at a time around the rep (`loadAround`), named after the main street, at least 6 houses. A picked area stays picked while walking (GPS only switches zones the rep drew). Auto-area outlines are drawn only for the current one.
- **One tap to start** (the owner wants to "just click and start"): a new app shows big **1½ hours** / **2 hours** buttons that start a timed run in Closest houses from where the rep stands (`quickStart`), loading houses around them. Whenever no run is on, a slim "Start a run: 1½ h · 2 h · Other" row sits under Next; it keeps a picked neighborhood, otherwise switches to Closest houses.
- **Next stays in the app** (the owner said jumping to Google Maps every house wasted time). The map shows the trip: a solid navy line from the rep to the next house, a dotted line on through the next 5 houses in Next's order (`tripAhead`, stops at a 400 m jump), and during a run a light-blue line of the path walked (`S.ui.run.trail`, a point every 8 m). Drawn in the `route` pane by `renderTrip`. Google Maps only when it helps (the owner: "if I'm walking the houses, I don't need directions to the next door"): a **Directions** button by the address when the house is over 150 m (~500 ft) away; Next opens Maps by itself past 400 m (¼ mile), driving past 800 m (½ mile) (`MAPS_*_M`). Settings "Open Google Maps on Next": Never / When far (default) / Every house (`settings.mapsOnNext`; the old `directions` flag is unused, `migrateSettings` turned it off once). Also **Directions (Google Maps)** in the house card. In-app turn-by-turn was considered and not built: it needs a routing service, and the free ones are demo servers not meant for business use. Practice mode walks the rep via `window.__knockWalk`.
- **Runs** are timed (30 min to 3 h), not a door count. When time is up the rep chooses Keep going (+30 min) or Finish.
- **Stats:** keep them simple and calm, with circle charts. The order is:
  1. a doughnut of doors (no answer / no / yes)
  2. **the formula**: [editable doors, 1,000 to start] → yeses → sold, then the hours those doors take at the rep's pace, then "one sale every N doors (time), one sale every M yeses"
  3. two rings (doors → yes, yes → sold)
  4. pace
  5. best hour
  6. reasons for no

  The owner does not want an answer rate.
- **Email to Scott, automatic** (owner: "hook up my email ... every time I send to Scott it automatically sends to his email"). The rep deploys `GMAIL_SCRIPT` (`js/email.js`) as a Google Apps Script web app from their own Gmail (Execute as me, access Anyone); Settings → Hook up my Gmail walks through it (`email-setup.html` is the same for a computer) and stores `settings.emailHook` + `settings.emailKey` (the script locks to the first key it sees). With a hookup and Scott's email, Send to Scott queues an email in `S.ui.outbox` and still opens the text. The outbox retries on `online`, on opening the app and every minute; a real error waits for "Try again". Each email has an id the script remembers for 6 h, so retries never double. Status shows on the lead (`h.lead.email`). Can't be tested against real Google from the cloud container; e2e mocks `script.google.com`.
- Design: clean, modern, easy to use one-handed. The owner disliked "blocky, 2005" looks and busy screens. Colours are tokens in `styles.css`, with a dark mode.
- The owner uses an **iPhone**. Test layouts at phone width.

## Map background
The street map is OpenStreetMap. Satellite (the `#basemap` button) is free US government imagery: public domain, no key, fine for business use.
- Zoom 15 and out: USGS National Map cached tiles (`basemap.nationalmap.gov`, `USGSImageryOnly`). These stop at zoom 16 (404 above it), so they can't be used close up.
- Zoom 16 and in: USDA NAIP aerial photos (about 1 ft per pixel) from the USGS `USGSNAIPPlus` ImageServer. `NaipLayer` in `js/main.js` asks `exportImage` for each tile by its Web Mercator bbox, at 512 px on retina screens. `maxNativeZoom: 18` plus bilinear resampling keeps zoom 19–20 smooth instead of blocky. Tiles take about 0.5–3 s each.

Google satellite needs a billing account, and Esri imagery needs an account for business use, so neither is used. Satellite tiles aren't cached offline.

## City limits data
`data/cities/*.json` (one file per city plus `index.json`) comes from the Idaho Transportation Department's statewide City Areas layer (`gisp.itd.idaho.gov/.../Reference/CityArea/FeatureServer/0`, updated 2026-03-19; it matched the Census TIGER boundaries but has newer annexations). Rebuild with `tools/build-cities.mjs` (the curl command is at the top of that file). Rings are `[lat, lng]`, simplified to 1 m. The chosen city is saved in IndexedDB (`meta/city`) and in backups, so it works offline; only `index.json` is in the offline cache. `areaShape()` in `js/geo.js` does the inside test (holes count as outside); `inCity()` in `js/main.js` caches it per house.

## Houses: map + official address lists
Houses come from two free sources, asked at the same time (`fetchHouses` in `js/main.js`):
1. **OpenStreetMap** buildings (Overpass, `js/osm.js`): outlines and some house numbers, but new subdivisions are often missing (SE Nampa around Sunflower Dr had no buildings).
2. **Official address points** (`js/addresses.js`), read live by box from the phone (CORS is open; nothing is bundled):
   - City of Nampa: "Nampa Information" map, layer 35 Address Points (`utility.arcgis.com/.../CityInformation_Public/MapServer/35`, field `SiteAddres`; Nampa and its impact area, about 61,000 addresses). Its terms are a disclaimer (reference use, no warranty).
   - Ada County Address Points (`services2.arcgis.com/dgGjZc6xAH5m5JyP/.../Address_Points/FeatureServer/21`, CC0, updated weekly): Star, Eagle, Meridian, Kuna, Boise. Star's Canyon County side has only ~70 addresses (OSM covers it).
   `combineWithAddresses` matches them up: an address already on the map is skipped (`addressKey` treats "North Main Street" = "N Main St"), a map building with no number gets one, every other address becomes a house (`source: 'address'`, id `adr-<src>-<address>`). Apartments/units/spaces are left out, and so are addresses inside map buildings that aren't homes (shops, churches, apartment blocks). Once the address list answers, the map gets 4 s more; if slower, its houses merge in later (`mergeLateMap`) without doubles, and unknocked addresses inside shops are removed then. Either source alone is enough when the other is down. Not used (checked): IDWR statewide parcels (says it "cannot be shared outside IDWR", no addresses), City of Boise's Ada County Addresses (asks not to redistribute).
   `S.ui.housesVer` (2) makes areas loaded before the address lists load once more.
   Address lists include lots that have an address but no house yet (Star, 2026-12-03: about 10,200 addresses inside the city limits vs 4,700–7,400 homes in other counts). The house sheet's **Not a house (empty lot)** removes one for good (`notAHouse`; ids kept in `S.ui.gone` so a reload doesn't bring it back; Undo in the toast).

## Practice mode
The real app has a practice mode: Settings → "Practise on a pretend neighbourhood". It sets `localStorage['knock-practice'] = '1'` and reloads. `index.html` always loads `demo/setup.js` (with `data-practice`) and `demo/demo.js`, but both stay inert unless that flag is set. When it is set, they fake GPS, the mic and the house service, walk the rep on Next, and intercept Maps, texts and email.
Practice and every demo build store their data in the `knock-practice` IndexedDB database and the `knock-practice-ui` localStorage key, never in `knock`, so pretend data can't mix with or wipe real data. The e2e suite checks real data is byte-for-byte unchanged after practice.

## Open items
- Overpass mirrors kumi.systems and private.coffee were down on 2026-12-03, and overpass-api.de refuses this cloud container, so real map loads can't be tested from here (the address lists can).
- Voice hands-free hasn't been tried on a real iPhone yet.
- The owner wants ideas from the LDS missionaries' "My Area Book" app. Ask what they liked about it.
- Later, not now: multiple reps each with their own account, plus an admin who can see everyone's stats and open their accounts. That needs a backend. Today everything is single-user and on the device.

## Where things are
- `js/main.js`: all screens (map, house bar, leads, runs, stats, settings)
- `js/model.js`: house record, outcomes, filters
- `js/geo.js`: lots, distances, city-limit test (`areaShape`)
- `js/areas.js`: ready-made neighborhoods (grid squares, names, load boxes)
- `js/addresses.js`: City of Nampa / Ada County address points, and merging them with map houses
- `js/email.js`, `email-setup.html`: the Gmail hookup (Apps Script code, sending)
- `js/stats.js`, `js/charts.js`: stats and charts
- `js/analyze.js`, `js/voice.js`: hands-free voice
- `scott.html`: Scott's Sold / Not sold page
- `demo/`: the artifact demo (fake GPS, mic and neighbourhood)
- `sw.js`: offline cache and updates. Bump `VERSION` (and `APP_VERSION` in `js/main.js`) when shipping changes.
