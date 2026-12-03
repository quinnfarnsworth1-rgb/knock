// Phase 2: listens through the browser's built-in speech recognition.
// Only text is kept; no audio is ever recorded or stored by the app.

export class VoiceEngine {
  constructor({ onFinal, onState }) {
    this.onFinal = onFinal;
    this.onState = onState;
    this.want = false;
    this.rec = null;
    this.fails = 0;
    this.startedAt = 0;
    this.wakeLock = null;
    this.state = 'off';
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.want) { this._wake(); if (!this.rec) this._spawn(); }
    });
  }

  static get supported() { return !!(window.SpeechRecognition || window.webkitSpeechRecognition); }

  /** Must be called from a tap the first time (browsers require it for the microphone). */
  start() {
    if (!VoiceEngine.supported) { this._set('unsupported'); return false; }
    this.want = true;
    this.fails = 0;
    this._spawn();
    this._wake();
    return true;
  }

  stop() {
    this.want = false;
    if (this.rec) { try { this.rec.abort(); } catch { /* already stopped */ } }
    this.rec = null;
    if (this.wakeLock) { this.wakeLock.release().catch(() => {}); this.wakeLock = null; }
    this._set('off');
  }

  _set(s) { this.state = s; this.onState && this.onState(s); }

  _spawn() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR || this.rec) return;
    const r = new SR();
    r.lang = 'en-US';
    r.continuous = true;
    r.interimResults = false;
    r.maxAlternatives = 1;
    r.onstart = () => { this.startedAt = Date.now(); this._set('listening'); };
    r.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) { const txt = (res[0] && res[0].transcript || '').trim(); if (txt) this.onFinal(txt); }
      }
    };
    r.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { this.want = false; this._set('denied'); }
      else if (e.error === 'network') this._set('network');
      else if (e.error === 'audio-capture') { this.want = false; this._set('nomic'); }
    };
    r.onend = () => {
      this.rec = null;
      if (!this.want) { if (this.state !== 'denied' && this.state !== 'nomic') this._set('off'); return; }
      // Browsers end recognition after silence; start again, backing off if it keeps failing fast.
      this.fails = Date.now() - this.startedAt < 1500 ? this.fails + 1 : 0;
      const delay = Math.min(8000, 200 * 2 ** this.fails);
      setTimeout(() => { if (this.want && document.visibilityState === 'visible') this._spawn(); }, delay);
    };
    try { r.start(); this.rec = r; } catch { this.rec = null; }
  }

  async _wake() {
    try {
      if ('wakeLock' in navigator && !this.wakeLock) {
        this.wakeLock = await navigator.wakeLock.request('screen');
        this.wakeLock.addEventListener('release', () => { this.wakeLock = null; });
      }
    } catch { /* screen lock not available */ }
  }
}
