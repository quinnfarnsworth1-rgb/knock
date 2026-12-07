# Knock

A door-knocking app for one rep selling epoxy garage floors in Nampa, Idaho. It covers Phases 1 to 5 of the Door Knocking App Plan.

The point is speed. At the door the screen shows the map, the house you're at, five outcome buttons and **Next**. With hands-free on, most doors need no tap at all.

It's a plain website with no build step, no accounts, no paid services and no server. Everything is saved on the phone.

## Putting it on your phone

GPS, the microphone and offline mode only work when the site is served over **https**. Any free static host works. Two easy options:

**GitHub Pages (free)**
1. Make a GitHub repository and upload everything in this folder.
2. In the repository go to Settings → Pages, choose "Deploy from a branch", then `main` and `/ (root)`.
3. Open `https://<your-name>.github.io/<repo>/` on the phone.

**Netlify Drop (free account)**
1. Go to app.netlify.com/drop and drag this folder onto the page.
2. Open the address it gives you on the phone.

Then add it to the home screen:
- **Android (Chrome):** menu ⋮ → Add to Home screen. This is the best setup: hands-free works well and Scott's reply links open straight into the app.
- **iPhone (Safari):** Share → Add to Home Screen. See the iPhone notes below.

Allow location (and the microphone, if you use hands-free) when asked.

## Practice mode

Want to try everything before you go out? Open **Settings → Practise on a pretend neighbourhood** (a brand-new app also offers it under **Draw a zone**). The app switches to a pretend Nampa-style neighbourhood with two weeks of made-up knocking, and everything works: tap doors, **Next**, hands-free with sample phrases, leads, sending to Scott, his reply, stats and timed runs.

- You move by tapping **Next** (or the **Practice** button → Walk to the next house). Your phone's GPS isn't used.
- Google Maps, texts and emails to Scott, and his reply are pretend, so nothing goes out.
- Practice keeps its own data. Your real doors, leads and stats are untouched and come back when you tap **Leave** on the yellow bar at the bottom. Practice remembers where you got to; **Practice → Start practice over** resets it.

## First day

1. Tap **Pick your city** and choose the city you're allowed to knock in (for example Nampa). Its city limits show as a purple dashed line, and everything outside is shaded grey. Houses outside the line never load, **Next** never sends you there, and a red **Outside Nampa city limits** warning shows if you walk out. County pockets inside the city (shaded islands) count as outside. Change it any time in **Settings** or the zone menu.
2. Open **Settings** (gear icon). Enter your name, your mobile, and Scott's mobile and/or email.
3. Tap **1½ hours** or **2 hours**. That's it: the timer starts, the houses around you load, and **Next** takes you to the closest house, street by street. Next time you open the app, the same buttons sit under **Next** ("Start a run: 1½ h · 2 h").
4. Or choose another way to knock. There's no zone to draw:
   - **Pick a neighborhood:** pick how long you're knocking (30 min to 3 h). The app loads the houses around you and lists the neighborhoods nearby, each named after its main street, with how many houses, about how long they take at your pace, and how far away they are. **Closest** or **Most houses** sorts them, and **Fits** marks ones with enough doors for your time. Tap one and **Next** takes you door to door inside it, then on to the closest neighborhood next to it.
   - **Closest houses:** just go. **Next** always takes you to the closest house you haven't knocked, and more houses load ahead of you as you walk.
   - You can still draw your own zone ("Or draw your own zone"). Switch any time from the top-left button (**Where to knock**).

   Houses load from OpenStreetMap and from the City of Nampa's and Ada County's official address lists, so new subdivisions that aren't on the map yet still have every house. Each house gets its own patch of land: green until you knock it, red after, so the red spreads as you work. If a house is still missing, drop a pin at its door (**Drop a pin here**). New subdivisions get addresses before the houses are built, so if Next sends you to an empty lot, tap the address and **Not a house (empty lot)**: it's gone for good.
5. Walk up to a house. The bar shows its address. Tap one outcome:

   | Button | Dot | Meaning |
   | --- | --- | --- |
   | No answer | yellow | knocked, nobody came |
   | No | red | answered, said no |
   | Yes | green | wants a quote |
   | No soliciting | black | a sign on the door (not counted as a door knocked) |

   Tapped the wrong one? Tap the right dot: the same day (or from anywhere but that door) it **changes** that knock, so your stats change too. Only at the door on a later day does a dot count as knocking again. **Clear dot** (next to the address) takes the dot off a mis-tap. Every tap can also be undone from the message at the top.

   Tap any dot on the map to open that house's profile: its dots (change or clear it there), address, why they said no, notes, the lead details for a yes, and its knock history.
6. Tap **Next**. It picks the nearest house you haven't knocked (new homeowners ★ first) and stays in the app: a solid line on the map goes from you to that house, and a dotted line shows the next few houses after it. During a run, a light-blue line shows where you've walked. When the house is over 500 ft away, a **Directions** button shows by its address (one tap to Google Maps), and if it's over ¼ mile, Next opens Google Maps by itself (driving directions past ½ mile). Change this in Settings, "Open Google Maps on Next": Never / When far / Every house.

Wrong house? Tap the right one on the map, or drag the pin. No house in the data, as in new builds? The bar says **No house here**. Tap **Drop pin here**, or say "drop pin".

**Satellite:** tap the stacked-squares button above the arrow (bottom right) to switch to aerial photos, and tap it again for the street map. The photos are free US government aerial photos (USGS and USDA), sharp enough to see driveways and garage doors when you zoom in: no account and no cost. They need signal, and the app remembers your choice.

**City limits** come from the Idaho Transportation Department's city areas (updated March 2026) for 21 Treasure Valley cities. A street annexed after that may be missing, so if a house is right on the line, check with the city.

## Hands-free (Phase 2)

Tap the **mic** button once per session. After that:
- When you arrive at a door, the mic light turns red and the app listens.
- Say **"next door"** when you leave, or just walk away. The app works out the outcome, writes a one-line summary, tags the reason for a no (too expensive, renting, just moved in, already done, moving soon, do it myself, bad time), and colours the dot.
- Say **"no answer"** to mark the door yellow at once.
- If they say "come back later" or "maybe", the house stays yellow so it comes around again, with what they said in its notes.
- To override, say **"mark yes"** or **"mark no"**, or just tap a button. A tap always wins, and the notes still attach.
- After a few doors it learns your pitch (the lines you say at every door) and ignores them. That way "free quote" in your pitch isn't mistaken for the homeowner asking for one.

You can change the keywords in Settings. The app never speaks.

**What to know about voice:**
- The summary and outcome are worked out on the phone by matching common phrases. No paid AI is involved, and it costs nothing. It handles everyday answers well, but it is not as smart as an AI summary. When it can't tell, it says so and you tap.
- The app keeps **no audio**, only the words it heard. But the browser's speech recognition is the phone's own: Google on Android, Apple on iPhone. They may process the audio on their servers, so voice usually needs signal. Idaho is a one-party-consent state, but check with Scott before relying on it (as your plan says).
- Keep the app open on screen while hands-free is on. It keeps the screen awake. Carry a power bank.

## Leads and Scott (Phase 3)

**Leads** sorts your yeses by where they stand: **To send**, **With Scott**, **Sold**, **Not sold**. Tap one to add the name, phone, email, garage size and measurements, then tap **Send to Scott ➤**. It opens a text (or an email) with everything filled in, plus a link.

**Email Scott automatically:** Settings → **Hook up my Gmail** (once, about 2 minutes: paste a small script into Google Apps Script and deploy it). After that, every lead you send Scott is also emailed to his saved email from your Gmail, by itself. With no signal it waits on the phone and goes when signal comes back. Easier on a computer: open `email-setup.html` there.

Scott taps the link, chooses **Sold** (with the amount) or **Not sold**, and taps the button that texts the result back to you. Tap the link in that text and the lead updates. No accounts are involved anywhere.

On iPhone, links open in Safari rather than in the home-screen app, and the two keep separate data. If the result doesn't land, go to **Leads → Paste result** and paste Scott's text there. You can also mark Sold or Not sold yourself in the lead.

## Runs (Phase 4)

Tap the zone name at the top, then **Start a run**, and pick how long: 30 min, 1 h, 1½ h, 2 h or 3 h. There's no set number of doors. **Next** keeps taking you to the closest house you haven't knocked, street after street; when one neighbourhood is done it moves to the closest one after it. A pill on the map shows the time left and doors so far. When time's up you get a summary (doors, answered, yeses) and choose **Keep going** (30 more minutes) or **Finish for today**.

## Stats (Phase 5)

Pick **Today**, **7 days**, **30 days** or **All**, then read top to bottom:
- **Your doors:** a circle showing how many doors you knocked, split into no answer, no and yes. Under it, **your formula**: at your rates, so many doors → so many yeses → so many sold, plus how many doors and how many yeses one sale takes. Under that, how long those doors take at your pace (for example, 1,000 doors at 17 doors an hour is about 59 hours). Tap the door number (1,000 to start) to work out any amount; the app remembers it.
- **Your conversion:** two rings: the share of doors that turn into a yes, and the share of yeses Scott sells.
- **Pace:** doors an hour, doors per yes, and money sold.
- **When people answer:** your best hour, with a bar for each hour.
- **Why people say no:** the top reasons.

**Filters** live on the map (the button with three lines, top right): show only one colour or houses not knocked yet. **No answer, worth another try** (nobody home 14+ days ago) and **Old nos, worth another try** (6+ months ago) turn Next into a revisit run. The day counts are in Settings.

## House data

- **OpenStreetMap** plus the **City of Nampa** and **Ada County** address lists are used by default. All free, no key. Houses come from building outlines and official address points (Nampa and its impact area; Star and the rest of Ada County), so new subdivisions are covered. A house with no number anywhere shows a "near" address, and you can drop pins where there's no house at all.
- **Canyon County:** in Settings, tap **Import county houses** and choose a GeoJSON file or a zipped shapefile (include the `.prj`). This takes the county's free parcel download, or the address file from the public records request. The app guesses which columns hold the address, parcel ID and sale date, and you can correct them. Houses already on the map are updated, not duplicated, and your knocks are kept. Sale dates in the last 12 months get a ★ new-owner star.

## Your data

Everything lives on the phone. Use **Settings → Back up** often (weekly is good). It saves a file you can restore on a new phone. **Export spreadsheet (CSV)** gives a sheet of every knocked house and lead.

Updates install themselves: open the app with signal and it reloads onto the new version within a few seconds. **Settings** shows the version number at the bottom.

Offline: once the app has loaded, it opens and logs doors with no signal. Map tiles you've already viewed are kept. Loading a new zone's houses and voice transcription need signal.

## For Claude Code / developers

| File | What it does |
| --- | --- |
| `index.html`, `styles.css` | The three tabs and all styling |
| `js/main.js` | Screens, map, GPS, logging, voice flow, leads, routing UI, stats UI, settings |
| `js/model.js` | The house record and the rules that read it (filters, undo) |
| `js/store.js` | IndexedDB storage, backup and restore |
| `js/geo.js` | Distances, polygons, per-house lots, spatial index, sunset times |
| `js/osm.js` | Loads houses from OpenStreetMap (Overpass) |
| `js/addresses.js` | City of Nampa / Ada County address lists, merged with the map's houses |
| `js/email.js`, `email-setup.html` | Gmail hookup: the Apps Script the rep deploys, and sending leads through it |
| `js/importer.js` | County GeoJSON or shapefile import |
| `js/analyze.js` | Voice transcript → outcome, reason for no, summary |
| `js/voice.js` | Browser speech recognition wrapper |
| `js/routing.js` | Pace and walking-order helpers |
| `js/stats.js`, `js/charts.js` | Phase 5 numbers and charts |
| `scott.html`, `js/scott.js` | Scott's Sold / Not sold page |
| `sw.js`, `manifest.webmanifest` | Offline support and install-to-home-screen |

Tests:
```
npm test            # 31 logic tests (Node 18+)
npm run e2e         # 226 checks in a phone-sized Chrome (needs Playwright); screenshots go to tests/screens/
npm run serve       # local preview at http://localhost:8080
npm run demo        # the clickable demo with a sample neighbourhood: open http://localhost:8081/demo/
                    # (or just double-click demo/knock-demo-standalone.html: the same demo in one file)
```
The end-to-end test uses simulated GPS, a simulated microphone and a fake map service, so it runs without the internet.
