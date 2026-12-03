// Scott's page: mark a lead sold or not sold. Needs no account and keeps nothing.
import { b64urlDecode, b64urlEncode, smsLink, fmtMoney } from './util.js';

const $ = (s) => document.querySelector(s);
let lead = null, status = null;

try { lead = b64urlDecode(location.hash.slice(1)); } catch { lead = null; }

if (!lead || !lead.id) {
  $('#form').classList.add('hidden');
  $('#error').classList.remove('hidden');
  $('#addr').textContent = 'Lead not found';
} else {
  $('#addr').textContent = lead.a || 'Lead';
  $('#who').textContent = lead.n ? `Homeowner: ${lead.n}` : '';
  $('#from').textContent = lead.rn ? `Lead from ${lead.rn}` : 'Lead result';
  $('#send').textContent = lead.r ? `Text the result to ${lead.rn || 'the rep'}` : 'Get the result link';
  $('#b-sold').addEventListener('click', () => pick('sold'));
  $('#b-not').addEventListener('click', () => pick('not_sold'));
  $('#amount').addEventListener('input', update);
}

function pick(s) {
  status = s;
  $('#b-sold').setAttribute('aria-pressed', String(s === 'sold'));
  $('#b-not').setAttribute('aria-pressed', String(s === 'not_sold'));
  $('#amount-wrap').classList.toggle('hidden', s !== 'sold');
  if (s === 'sold') $('#amount').focus();
  update();
}

function update() {
  const send = $('#send');
  if (!status) { send.setAttribute('aria-disabled', 'true'); return; }
  const amt = status === 'sold' ? parseFloat($('#amount').value.replace(/[^\d.]/g, '')) || null : null;
  const code = b64urlEncode({ id: lead.id, a: lead.a, s: status, amt, t: new Date().toISOString() });
  const link = new URL('./', location.href).href + '#result=' + code;
  const label = status === 'sold' ? `SOLD${amt ? ' ' + fmtMoney(amt) : ''}` : 'NOT SOLD';
  const body = `Lead result for ${lead.a}: ${label}\nTap to record it in Knock: ${link}`;
  send.setAttribute('aria-disabled', 'false');
  if (lead.r) {
    send.href = smsLink(lead.r, body);
  } else {
    send.removeAttribute('href');
    send.onclick = async (e) => {
      e.preventDefault();
      $('#fallback').classList.remove('hidden');
      $('#fallback-link').textContent = link;
      $('#fallback-note').textContent = 'No phone number came with this lead. Send this link to the rep:';
      try { await navigator.clipboard.writeText(link); $('#fallback-note').textContent = 'Link copied. Send it to the rep:'; } catch { /* copy not allowed */ }
    };
  }
}
