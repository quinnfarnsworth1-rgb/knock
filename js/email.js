// Leads to Scott by email, sent by itself from the rep's own Gmail.
// The rep pastes the small Google Apps Script below into their Google account once and deploys
// it as a web app. Knock then posts each lead to that web app and Gmail sends it. No other
// service sees the leads, and it's free (a Gmail account can send about 100 of these a day).

/** A deployed Apps Script web app address (personal Gmail or a Google Workspace domain). */
export const HOOK_URL_RE = /^https:\/\/script\.google\.com\/(?:a\/macros\/[^/\s]+|macros)\/s\/[\w-]+\/exec$/;

export function cleanHookUrl(s) {
  const u = String(s || '').trim().replace(/[?#].*$/, '');
  return HOOK_URL_RE.test(u) ? u : null;
}

export const GMAIL_SCRIPT = `// Knock email hookup: emails the leads you send to Scott, from your own Gmail.
// Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone.
// Only your copy of Knock can use it (it locks to your phone's key the first time).
function doPost(e) {
  var out;
  try {
    var d = JSON.parse(e.postData.contents);
    var props = PropertiesService.getScriptProperties();
    var key = props.getProperty('KNOCK_KEY');
    if (!d.key || String(d.key).length < 16) throw new Error('Missing key.');
    if (!key) { props.setProperty('KNOCK_KEY', d.key); key = d.key; }
    if (d.key !== key) throw new Error('This hookup belongs to another copy of Knock. In Apps Script, Project Settings, delete the KNOCK_KEY property, then connect again.');
    var me = Session.getEffectiveUser().getEmail();
    var to = d.test ? me : String(d.to || '').trim();
    if (!/^[^\\s@,;]+@[^\\s@,;]+\\.[^\\s@,;]+$/.test(to)) throw new Error('No valid email address to send to.');
    // Each lead has an id, so a retry after a dropped connection never emails Scott twice.
    var cache = CacheService.getScriptCache();
    if (d.id && cache.get('sent-' + d.id)) return reply({ ok: true, to: to, again: true });
    MailApp.sendEmail({
      to: to,
      subject: String(d.subject || 'From Knock').slice(0, 250),
      body: String(d.body || ''),
      name: String(d.name || 'Knock').slice(0, 80),
      replyTo: me
    });
    if (d.id) cache.put('sent-' + d.id, '1', 21600);
    out = { ok: true, to: to };
  } catch (err) {
    out = { ok: false, error: String((err && err.message) || err) };
  }
  return reply(out);
}

function reply(out) {
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return ContentService.createTextOutput('Knock email hookup is on. Paste this address into Knock.');
}
`;

/** A random key that ties the hookup to this phone's copy of Knock. */
export function newKey() {
  const b = new Uint8Array(18);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Raised when the phone couldn't reach Google at all (no signal): try again later. */
export class OfflineError extends Error {}

/**
 * Send one email through the hookup. Resolves to { ok, to } or throws: OfflineError when
 * Google couldn't be reached, a plain Error with the reason otherwise.
 */
export async function postEmail(url, payload, { fetchImpl = (...a) => fetch(...a), timeoutMs = 25000 } = {}) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl && setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  // A plain-text body keeps this a "simple" request, which Apps Script answers without a preflight.
  const go = (keepalive) => fetchImpl(url, { method: 'POST', body: JSON.stringify(payload), redirect: 'follow', ...(keepalive ? { keepalive: true } : {}), ...(ctrl ? { signal: ctrl.signal } : {}) });
  try {
    // keepalive lets it finish even if the phone switches to Messages right after. Some browsers
    // refuse keepalive with a redirect, so it's tried once more without (the id stops doubles).
    try { res = await go(true); } catch (e) {
      if ((ctrl && ctrl.signal.aborted) || (typeof navigator !== 'undefined' && navigator.onLine === false)) throw e;
      res = await go(false);
    }
  } catch (e) {
    throw new OfflineError('No signal');
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!res.ok) throw new Error(res.status === 404 ? 'That hookup address wasn\'t found. Copy the Web app URL again.' : `Google answered ${res.status}. Try again in a bit.`);
  let j;
  try { j = await res.json(); } catch {
    throw new Error('Google asked for a sign-in. In the deployment, set "Who has access" to Anyone.');
  }
  if (!j || !j.ok) throw new Error((j && j.error) || 'Gmail didn\'t send it.');
  return j;
}
