// Turns a door conversation transcript into an outcome (no answer / no / yes),
// a reason for a no and a one-line summary. Runs entirely on the phone:
// no paid AI service, no audio kept. Pure functions, so they can be tested.

const NUM = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const SPOUSE = '(?:wife|husband|spouse|partner|hubby|boyfriend|girlfriend)';

export function normalize(text) {
  return ' ' + String(text || '')
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/(\d),(\d)/g, '$1$2')
    .replace(/\b([ap])\.\s?m\.?/g, '$1m')
    .replace(/[^a-z0-9'$: ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() + ' ';
}

const wordCount = (t) => (t.trim() ? t.trim().split(' ').length : 0);

/** True when a short, stand-alone utterance is the given command phrase. */
export function isCommand(utterance, phrase) {
  const t = normalize(utterance).trim();
  const p = normalize(phrase).trim();
  if (!p || !t.includes(p)) return false;
  return wordCount(t) <= wordCount(p) + 2;
}

// ---- Reasons for a no ----
const REASON_RULES = [
  ['Too expensive', /too (expensive|much|pricey)|can't afford|cannot afford|out of (our|my) budget|(no|don't have the|don't have) money|money('s| is) tight|cost(s)? too much|price is too/],
  ['Renting', / (we|i) rent | renting |renter|landlord|don't own|do not own|(it's|its) a rental|rental property/],
  ['Just moved in', /just moved|moved in (last|a few|two|three|this)|new to the (house|neighborhood|area)|just bought/],
  ['Moving soon', /(we're|we are|i'm|i am) moving|(selling|sell) (the|our|my) house|house is (for sale|on the market)|about to move/],
  ['Already done', /already (have|has|had|did|done|got|coated|epoxied|finished)|just (had|did) (it|ours|the floor|the garage)|someone (already|else) (did|does)|floor is (already )?(done|finished|coated)/],
  ['Do it myself', /do it (my ?self|our ?selves)|diy|do it on my own/],
  ['Bad time', /bad time|not a good time|in the middle of|busy right now|we're eating|eating dinner|on a call|baby('s| is) (sleeping|asleep)/],
];

export function detectReason(text) {
  const t = typeof text === 'string' && text.startsWith(' ') ? text : normalize(text);
  for (const [label, re] of REASON_RULES) if (re.test(t)) return label;
  return null;
}

// ---- Outcome cues ----
const NO_RE = [
  /not interested/g, /no thank(s| you)/g, /(we're|we are|i'm|i am) (good|fine|all set|okay|ok|not interested)/g,
  /all set/g, /(don't|do not|doesn't) need/g, /no soliciting/g, /go away/g, /leave (us|me) alone/g,
  /not for (us|me)/g, /no way/g, /nope/g, /pass on/g, /we'll pass|i'll pass/g, /not gonna/g,
];
// Phrased the way a homeowner says it (the rep's own pitch says "quote" and "price" at every door).
const YES_STRONG = /how much (is|would|does|will|do|for|to|are|you)|what (does|would|do|will) (it|that|this|you|y'all) (cost|run|charge)|what('s| is) (the|your) (price|cost)|(give|get|send|email|text) (me|us) (a|an|the) (quote|price|bid|estimate)|sounds (good|great|interesting)|let's do it|sign (me|us) up|set (it|that|something|one) up|when can you|can you come (measure|look|out)|come (take a )?look|come measure|(we'd|we would|i'd|i would) (like|love) (a|an|to|that|one|it)|yes please|(we've|i've) been (wanting|meaning|thinking)|been wanting to (do|get)|what colors/;
const YES_WEAK = / (yes|yeah|yep|sure|okay|ok|absolutely|definitely) /;
const FOLLOW_RE = [
  /come back/, /stop by/, /swing by/, /check back/, /another time/, /some other time/, /\bmaybe\b/, /think about it/,
  /let me think/, /not (right )?now/, /\blater\b/, /next (week|month|year|spring|summer)/, /in the (spring|summer|fall)/,
  /call me/, /text me/, /give (me|us) a call/, /leave (a|your) (card|flyer|info|number)/,
  new RegExp(`(talk|check) (to|with) (my )?${SPOUSE}`), new RegExp(`ask (my )?${SPOUSE}`), new RegExp(`${SPOUSE} (decides|handles|isn't home|is not home|is at work)`),
];

// ---- Return appointment ----
function wordNum(s) { return /^\d+$/.test(s) ? +s : NUM[s]; }

export function parseAppt(raw, now = new Date()) {
  const t = normalize(raw);
  const cue = /(come|stop|swing|drop|circle) (back|by|over|around)|check back|come again|try (us )?again|(be|we're|i'm|we are|i am) (home|back|around|off)|works (for|better)|how about|after work|get off work|off work|see you/.test(t);

  let m = t.match(/ in (an?|one|two|three|\d+) (hour|hours) /);
  if (m && cue) {
    const d = new Date(now.getTime() + wordNum(m[1]) * 3600e3);
    d.setMinutes(Math.round(d.getMinutes() / 15) * 15, 0, 0);
    return { at: d, said: m[0].trim() };
  }

  let day = null, hour = null, minute = 0, dayWord = '', timeWord = '', weekend = false;
  if ((m = t.match(/ (today|this afternoon|this evening|tonight) /))) { day = 0; dayWord = m[1]; }
  else if ((m = t.match(/ (tomorrow( morning| afternoon| evening| night)?) /))) { day = 1; dayWord = m[1]; }
  else if ((m = t.match(/ ((this|next|on the) weekend|on saturday or sunday) /))) {
    weekend = true; dayWord = m[1];
    day = (6 - now.getDay() + 7) % 7 + (m[2] === 'next' && now.getDay() !== 6 && now.getDay() !== 0 ? 7 : 0);
  } else if ((m = t.match(/ (next |this |on )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)s? /))) {
    let diff = (DAYS.indexOf(m[2]) - now.getDay() + 7) % 7;
    if (diff === 0 && m[1] === 'next ') diff = 7;
    day = diff; dayWord = (m[1] || '') + m[2];
  } else if ((m = t.match(/ next week /))) { day = ((1 - now.getDay() + 7) % 7) || 7; dayWord = 'next week'; }

  const numW = '(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)';
  const re1 = new RegExp(` (?:at|around|about|after|by|say) ${numW}(?::(\\d{2})| (thirty|fifteen|forty five|o'clock|oclock))? ?(am|pm)? `);
  const re2 = new RegExp(` ${numW}(?::(\\d{2}))? ?(am|pm) `);
  if ((m = t.match(re1))) {
    hour = wordNum(m[1]);
    minute = m[2] ? +m[2] : m[3] === 'thirty' ? 30 : m[3] === 'fifteen' ? 15 : m[3] === 'forty five' ? 45 : 0;
    if (m[4] === 'pm' && hour < 12) hour += 12; else if (m[4] === 'am' && hour === 12) hour = 0;
    else if (!m[4]) hour = guessPm(hour, day, now);
    timeWord = m[0].trim();
  } else if ((m = t.match(re2))) {
    hour = wordNum(m[1]); minute = m[2] ? +m[2] : 0;
    if (m[3] === 'pm' && hour < 12) hour += 12; else if (m[3] === 'am' && hour === 12) hour = 0;
    timeWord = m[0].trim();
  } else if ((m = t.match(/ (in the )?(morning|noon|lunch ?time|afternoon|evening|after work|after dinner|tonight) /))) {
    hour = { morning: 10, noon: 12, lunchtime: 12, 'lunch time': 12, afternoon: 14, evening: 17, 'after work': 17, 'after dinner': 18, tonight: 18 }[m[2]];
    timeWord = m[0].trim();
  }
  if (dayWord.includes('morning')) hour = hour ?? 10;
  if (dayWord.includes('afternoon')) hour = hour ?? 14;
  if (dayWord.includes('evening') || dayWord.includes('night') || dayWord === 'tonight') hour = hour ?? 18;

  if (day === null && hour === null) return null;
  if (!cue && (day === null || hour === null)) return null;
  if (hour === null) hour = weekend ? 10 : 17;
  if (day === null) {
    const today = new Date(now); today.setHours(hour, minute, 0, 0);
    day = today.getTime() > now.getTime() + 15 * 60000 ? 0 : 1;
  }
  const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + day, hour, minute, 0, 0);
  if (at <= now) return null;
  return { at, said: [dayWord, timeWord].filter(Boolean).join(' ') };
}

function guessPm(h, day, now) {
  if (h === 12) return 12;
  if (h >= 1 && h <= 7) return h + 12;
  if (h >= 8 && h <= 11) {
    // "at 8" said this evening means 8 pm; said about tomorrow means 8 am unless it's 8-ish already.
    if (day === 0 || day === null) return now.getHours() >= h ? h + 12 : h;
    return h === 8 || h === 9 ? h + 12 : h;
  }
  return h;
}

// ---- Facts worth keeping ----
function facts(t) {
  const out = [];
  let m;
  if ((m = t.match(/ (one|two|three|four|1|2|3|4)[ -]?(car|stall|bay)/))) out.push(`${wordNum(m[1])}-car garage`);
  if ((m = t.match(/ (\d{2,4}) ?(square feet|sq ?ft|sqft|square foot)/))) out.push(`${m[1]} sq ft`);
  if ((m = t.match(/ (\d{1,2}) ?(by|x) ?(\d{1,2})( feet| foot| ft)? /))) out.push(`${m[1]} x ${m[3]} ft`);
  if (new RegExp(`${SPOUSE}`).test(t)) out.push('Mentioned spouse/partner');
  if (/how much|what (does|would|do|will) (it|that|this|you) (cost|run|charge)|price|pricing/.test(t)) out.push('Asked about price');
  if (/cracks?|oil stain|stains?|peeling|chipping/.test(t)) out.push('Floor has damage/stains');
  if (/\bdogs?\b|beware of dog/.test(t)) out.push('Dog');
  return out;
}

const LABEL = { yes: 'Yes', no: 'No', no_answer: 'Come back later' };

/**
 * Analyse one door's transcript.
 * `utterances` may be a string or an array of the separate things that were heard.
 */
export function analyzeTranscript(utterances, now = new Date(), { pitch = null } = {}) {
  const parts = (Array.isArray(utterances) ? utterances : String(utterances || '').split(/[.!?]+/))
    .map((s) => String(s).trim()).filter(Boolean);
  const raw = parts.join('. ');
  const t = pitch && pitch.size ? stripPitch(normalize(raw), pitch) : normalize(raw);
  const words = wordCount(t);
  if (!words) return null;

  const reason = detectReason(t);
  let stripped = t, noScore = 0;
  for (const re of NO_RE) {
    const hits = stripped.match(re);
    if (hits) { noScore += hits.length; stripped = stripped.replace(re, ' '); }
  }
  if (reason && reason !== 'Bad time') noScore += 1;
  for (const [, re] of REASON_RULES) stripped = stripped.replace(new RegExp(re.source, 'g'), ' ');

  const strongYes = YES_STRONG.test(stripped);
  const yesScore = (strongYes ? 2 : 0) + (YES_WEAK.test(stripped) ? 1 : 0);
  let followScore = FOLLOW_RE.reduce((n, re) => n + (re.test(stripped) ? 1 : 0), 0);
  const appt = parseAppt(raw, now);
  if (appt) followScore += 2;
  if (reason === 'Bad time') followScore += 1;

  let outcome = null;
  if (strongYes && yesScore > noScore) outcome = 'yes';
  // "Come back later" or "maybe" stays yellow, so the house comes around again.
  else if (followScore > 0 && followScore >= noScore) outcome = 'no_answer';
  else if (noScore > 0) outcome = 'no';

  const f = facts(t).filter((x) => !(x === 'Asked about price' && reason === 'Too expensive'));
  const quote = pickQuote(parts, outcome);
  let summary = outcome ? LABEL[outcome] : 'Unclear';
  if (outcome === 'yes') summary += ' — wants a quote';
  if (outcome === 'no') summary += ' — ' + (reason || 'Not interested').toLowerCase();
  if (outcome === 'no_answer' && appt) summary += ' — ' + appt.said;
  if (f.length) summary += '. ' + f.join('. ');
  summary += '.';
  if (quote) summary += ` “${quote}”`;

  return {
    outcome,
    reason: outcome === 'no' ? reason || 'Not interested' : null,
    appt,
    facts: f,
    summary,
    words,
    transcript: raw,
  };
}

function pickQuote(parts, outcome) {
  if (!parts.length) return '';
  const cue = outcome === 'yes' ? YES_STRONG : outcome === 'no' ? /not|no |don't|rent|afford|already|moving|expensive/ : outcome === 'no_answer' ? /back|later|maybe|think|tomorrow|week|call/ : null;
  let best = parts.find((p) => cue && cue.test(normalize(p))) || parts[parts.length - 1];
  best = best.replace(/\s+/g, ' ').trim();
  return best.length > 90 ? best.slice(0, 87).trimEnd() + '…' : best;
}

// ---- Learning the rep's pitch ----
// Three-word runs that show up in at least half of recent door conversations are
// the rep's own lines ("free quote this week"), so they are ignored when scoring.
function trigrams(t) {
  const w = normalize(t).trim().split(' ').filter(Boolean);
  const out = new Set();
  for (let i = 0; i + 2 < w.length; i++) out.add(w[i] + ' ' + w[i + 1] + ' ' + w[i + 2]);
  return out;
}

export function learnPitch(transcripts, { minDocs = 4, share = 0.5 } = {}) {
  const docs = transcripts.filter((x) => x && x.trim());
  const pitch = new Set();
  if (docs.length < minDocs) return pitch;
  const df = new Map();
  for (const d of docs) for (const g of trigrams(d)) df.set(g, (df.get(g) || 0) + 1);
  for (const [g, n] of df) if (n / docs.length >= share) pitch.add(g);
  return pitch;
}

export function stripPitch(normalized, pitch) {
  const w = normalized.trim().split(' ');
  const drop = new Array(w.length).fill(false);
  for (let i = 0; i + 2 < w.length; i++) {
    if (pitch.has(w[i] + ' ' + w[i + 1] + ' ' + w[i + 2])) drop[i] = drop[i + 1] = drop[i + 2] = true;
  }
  return ' ' + w.filter((_, i) => !drop[i]).join(' ') + ' ';
}
