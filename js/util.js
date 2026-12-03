// Small shared helpers (no DOM needed except el()).

export const $ = (sel, root = document) => root.querySelector(sel);

/** Create an element. Strings become text nodes, so values are never parsed as HTML. */
export function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k === 'style') e.style.cssText = v;
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else if (k in e && typeof v !== 'string') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return e;
}

export function uid(prefix) {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

const time = (d) => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).toLowerCase();
const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** "Today 5:00 pm", "Tomorrow 5:00 pm", "Sat 10:00 am", "Dec 14, 5:00 pm". */
export function fmtWhen(input, now = new Date()) {
  const d = new Date(input);
  if (isNaN(d)) return '';
  const tmr = new Date(now); tmr.setDate(now.getDate() + 1);
  if (sameDay(d, now)) return 'Today ' + time(d);
  if (sameDay(d, tmr)) return 'Tomorrow ' + time(d);
  const days = (d - now) / 864e5;
  if (days > 0 && days < 6) return d.toLocaleDateString('en-US', { weekday: 'short' }) + ' ' + time(d);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ', ' + time(d);
}

/** "just now", "12 min ago", "3 h ago", "yesterday", "4 days ago", "Mar 3". */
export function fmtAgo(input, now = new Date()) {
  const d = new Date(input);
  const s = (now - d) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + ' min ago';
  if (s < 86400 && sameDay(d, now)) return Math.floor(s / 3600) + ' h ago';
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (sameDay(d, y)) return 'yesterday';
  if (s < 7 * 86400) return Math.round(s / 86400) + ' days ago';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}

export function fmtMoney(n) {
  if (n == null || isNaN(n)) return '';
  return '$' + Math.round(n).toLocaleString('en-US');
}

export function fmtPct(x) {
  if (x == null || !isFinite(x)) return '–';
  return Math.round(x * 100) + '%';
}

/** Distance for people in Idaho: feet up close, miles further out. */
export function fmtDist(m) {
  if (m == null) return '';
  const ft = m * 3.28084;
  if (ft < 1000) return Math.round(ft / 10) * 10 + ' ft';
  return (m / 1609.34).toFixed(1) + ' mi';
}

export const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** URL-safe base64 of a JSON value (UTF-8 safe). */
export function b64urlEncode(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlDecode(str) {
  const s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '==='.slice((s.length + 3) % 4));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

export function csvCell(v) {
  if (v == null) return '';
  const s = String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/** Google Calendar "add event" link (opens the Calendar app or site). */
export function calendarLink({ title, start, minutes = 30, details = '', location = '' }) {
  const fmt = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const s = new Date(start), e = new Date(s.getTime() + minutes * 60000);
  const q = new URLSearchParams({ action: 'TEMPLATE', text: title, dates: fmt(s) + '/' + fmt(e), details, location });
  return 'https://calendar.google.com/calendar/render?' + q.toString();
}

/** sms: link that works on both iPhone and Android. */
export function smsLink(phone, body) {
  return 'sms:' + String(phone || '').replace(/[^\d+]/g, '') + '?&body=' + encodeURIComponent(body);
}

export function mailLink(to, subject, body) {
  return 'mailto:' + encodeURIComponent(to || '') + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
}

export function median(arr) {
  if (!arr.length) return null;
  const a = [...arr].sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}
