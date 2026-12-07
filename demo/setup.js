// Demo stand-ins, loaded before the app. The preview frame blocks GPS, the
// microphone and outside map services, so these play their part.
//
// In the real app (index.html loads this with data-practice) it only switches on in
// practice mode: a pretend neighbourhood with its own saved data, chosen in Settings.
(function () {
  'use strict';
  var me = document.currentScript;
  if (me && me.hasAttribute('data-practice')) {
    var on = false;
    try { on = localStorage.getItem('knock-practice') === '1'; } catch (e) { /* storage blocked */ }
    if (!on) return;
    window.__knockPractice = true;
  }
  document.documentElement.classList.add('knock-demo');
  window.__demo = { pos: null, watchers: [], say: null };
  window.__knockDemo = true;
  window.__knockNoTiles = true; // the preview can't load OpenStreetMap images; the demo draws its own streets

  // --- GPS: the demo moves "you" around ---
  var nextId = 1;
  var fakeGeo = {
    watchPosition: function (ok) {
      var id = nextId++;
      window.__demo.watchers.push({ id: id, ok: ok });
      if (window.__demo.pos) setTimeout(function () { ok(window.__demo.pos); }, 0);
      return id;
    },
    clearWatch: function (id) { window.__demo.watchers = window.__demo.watchers.filter(function (w) { return w.id !== id; }); },
    getCurrentPosition: function (ok, err) { if (window.__demo.pos) ok(window.__demo.pos); else if (err) err({ code: 2, message: 'No position yet' }); },
  };
  try { Object.defineProperty(navigator, 'geolocation', { value: fakeGeo, configurable: true }); } catch (e) { /* keep the real one */ }
  window.__demo.moveTo = function (lat, lng) {
    window.__demo.pos = { coords: { latitude: lat, longitude: lng, accuracy: 6 }, timestamp: Date.now() };
    window.__demo.watchers.forEach(function (w) { w.ok(window.__demo.pos); });
  };

  // --- Microphone: the demo "hears" sample phrases ---
  function FakeRecognition() {}
  FakeRecognition.prototype.start = function () { var self = this; window.__demo.rec = self; setTimeout(function () { self.onstart && self.onstart(); }, 0); };
  FakeRecognition.prototype.stop = function () { var self = this; setTimeout(function () { self.onend && self.onend(); }, 0); };
  FakeRecognition.prototype.abort = FakeRecognition.prototype.stop;
  window.SpeechRecognition = FakeRecognition;
  window.__demo.say = function (text) {
    var r = window.__demo.rec;
    if (!r || !r.onresult) return false;
    var res = [{ transcript: text }];
    res.isFinal = true;
    r.onresult({ resultIndex: 0, results: [res] });
    return true;
  };

  // --- Map service: houses come from the demo neighbourhood ---
  var realFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    var json = function (obj) { return Promise.resolve(new Response(JSON.stringify(obj), { status: 200, headers: { 'Content-Type': 'application/json' } })); };
    if (/overpass/.test(url) && window.__demo.overpass) return new Promise(function (res) { setTimeout(function () { res(json(window.__demo.overpass())); }, 600); }).then(function (r) { return r; });
    // The city/county address lists: the pretend neighbourhood has none.
    if (/\/rest\/services\/.*\/query\?/.test(url) && window.__demo.overpass) return json({ features: [] });
    // Practice: the Gmail hookup pretends to send.
    if (/^https:\/\/script\.google\.com\//.test(url) && window.__demo.overpass) return new Promise(function (res) { setTimeout(function () { res(json({ ok: true, to: 'you@gmail.com (practice: nothing sent)' })); }, 500); });
    if (/nominatim/.test(url) && window.__demo.reverse) {
      var m = url.match(/lat=([-\d.]+)&lon=([-\d.]+)/);
      return json(window.__demo.reverse(m ? +m[1] : 0, m ? +m[2] : 0));
    }
    return realFetch(input, init);
  };

  // --- File saves are switched off in the preview frame ---
  var click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.hasAttribute('download')) {
      if (window.__knock && window.__knock.api) window.__knock.api.toast(window.__knockPractice
        ? 'Practice mode doesn\'t save files. Leave practice to back up your real doors.'
        : 'In the real app this saves "' + this.getAttribute('download') + '" to your phone. Saving files is off in this preview.', { ms: 6000 });
      return;
    }
    return click.apply(this, arguments);
  };
})();
