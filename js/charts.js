// Small hand-drawn charts for the Stats tab. Every chart has a tooltip on
// hover/tap/focus and a "Show as table" twin, so no value hides behind a hover.
import { el } from './util.js';

const SVGNS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}) => {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
};

/** Path for a bar rounded only at its data end (4px), square at the baseline. */
function columnPath(x, y, w, h, r = 4) {
  r = Math.min(r, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

function tableTwin(caption, head, rows) {
  return el('details', { class: 'viz-table' },
    el('summary', { text: 'Show as table' }),
    el('table', {},
      el('caption', { class: 'sr-only', text: caption }),
      el('thead', {}, el('tr', {}, head.map((h) => el('th', { scope: 'col', text: h })))),
      el('tbody', {}, rows.map((r) => el('tr', {}, r.map((c, i) => (i === 0 ? el('th', { scope: 'row', text: c }) : el('td', { text: c }))))))));
}

function attachTip(wrap) {
  const tip = el('div', { class: 'viz-tip', role: 'status' });
  wrap.append(tip);
  const show = (target, value, label) => {
    tip.replaceChildren(el('strong', { text: value }), el('span', { text: label }));
    tip.style.display = 'block';
    const wr = wrap.getBoundingClientRect(), tr = target.getBoundingClientRect();
    const x = Math.min(Math.max(tr.left + tr.width / 2 - wr.left - tip.offsetWidth / 2, 0), wr.width - tip.offsetWidth);
    tip.style.left = x + 'px';
    tip.style.top = Math.max(0, tr.top - wr.top - tip.offsetHeight - 6) + 'px';
  };
  const hide = () => { tip.style.display = 'none'; };
  return { show, hide };
}

/**
 * Horizontal bars, one row per item (funnel stages, reasons for no).
 * rows: [{ label, value, display, detail }]
 */
export function barList(rows, { caption, valueHead = 'Count' } = {}) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  const wrap = el('div', { class: 'viz viz-bars' });
  const tip = attachTip(wrap);
  for (const r of rows) {
    const pct = (r.value / max) * 100;
    const row = el('div', { class: 'viz-row', tabindex: '0', 'aria-label': `${r.label}: ${r.display}${r.detail ? ', ' + r.detail : ''}` },
      el('span', { class: 'viz-label', text: r.label }),
      el('span', { class: 'viz-track' },
        el('span', { class: 'viz-bar', style: `width:${r.value ? Math.max(pct, 1.5) : 0}%` }),
        el('span', { class: 'viz-val', text: r.display })));
    const on = () => tip.show(row.querySelector('.viz-bar'), r.display, r.detail || r.label);
    row.addEventListener('pointerenter', on);
    row.addEventListener('focus', on);
    row.addEventListener('pointerleave', tip.hide);
    row.addEventListener('blur', tip.hide);
    wrap.append(row);
  }
  wrap.append(tableTwin(caption || 'Values', ['Item', valueHead], rows.map((r) => [r.label, r.display + (r.detail ? ` (${r.detail})` : '')])));
  return wrap;
}

/**
 * Columns on a 0-100% axis (open rate by hour or by day).
 * rows: [{ label, rate (0..1|null), n, detail }]
 */
export function rateColumns(rows, { caption, width = 340, height = 150 } = {}) {
  const wrap = el('div', { class: 'viz viz-cols' });
  const tip = attachTip(wrap);
  const left = 34, right = 6, top = 10, bottom = 22;
  const plotW = Math.max(120, width - left - right), plotH = height - top - bottom;
  const band = plotW / Math.max(rows.length, 1);
  const barW = Math.min(24, Math.max(6, band * 0.62));
  const s = svg('svg', { width, height: height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': caption || 'Chart' });

  for (const v of [0, 0.5, 1]) {
    const y = top + plotH - v * plotH;
    s.append(svg('line', { x1: left, x2: left + plotW, y1: y, y2: y, class: v === 0 ? 'viz-base' : 'viz-grid' }));
    const t = svg('text', { x: left - 6, y: y + 4, 'text-anchor': 'end', class: 'viz-tick' });
    t.textContent = Math.round(v * 100) + '%';
    s.append(t);
  }
  const every = rows.length > 9 ? 2 : 1;
  rows.forEach((r, i) => {
    const cx = left + band * i + band / 2;
    if (r.rate != null && r.rate > 0) {
      const h = Math.max(2, r.rate * plotH);
      s.append(svg('path', { d: columnPath(cx - barW / 2, top + plotH - h, barW, h), class: 'viz-col' }));
    }
    if (i % every === 0) {
      const t = svg('text', { x: cx, y: height - 6, 'text-anchor': 'middle', class: 'viz-tick' });
      t.textContent = r.label;
      s.append(t);
    }
    const hit = svg('rect', { x: left + band * i, y: top, width: band, height: plotH, class: 'viz-hit', tabindex: '0', 'aria-label': `${r.label}: ${r.rate == null ? 'no knocks' : Math.round(r.rate * 100) + '% opened'}, ${r.n} knocks` });
    const on = () => tip.show(hit, r.rate == null ? 'No knocks' : Math.round(r.rate * 100) + '% opened', `${r.detail || r.label} · ${r.n} knock${r.n === 1 ? '' : 's'}`);
    hit.addEventListener('pointerenter', on);
    hit.addEventListener('focus', on);
    hit.addEventListener('pointerleave', tip.hide);
    hit.addEventListener('blur', tip.hide);
    s.append(hit);
  });
  wrap.prepend(s);
  wrap.append(tableTwin(caption || 'Values', ['When', 'Opened', 'Knocks'], rows.map((r) => [r.detail || r.label, r.rate == null ? '–' : Math.round(r.rate * 100) + '%', String(r.n)])));
  return wrap;
}

// ---- Circle charts ----
const arcPath = (cx, cy, r, a0, a1) => {
  const p = (a) => [cx + r * Math.sin(a), cy - r * Math.cos(a)];
  const [x0, y0] = p(a0), [x1, y1] = p(a1);
  return `M${x0.toFixed(2)},${y0.toFixed(2)}A${r},${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${x1.toFixed(2)},${y1.toFixed(2)}`;
};

/**
 * Doughnut of how doors turned out, with the total in the middle and a legend
 * that carries every number (so nothing hides behind a tap).
 * parts: [{ label, value, color }]
 */
export function donut(parts, { centerValue, centerLabel, caption } = {}) {
  const total = parts.reduce((n, p) => n + p.value, 0);
  const size = 168, cx = size / 2, cy = size / 2, r = 66, w = 20;
  const wrap = el('div', { class: 'donut' });
  const s = svg('svg', { width: size, height: size, viewBox: `0 0 ${size} ${size}`, role: 'img', 'aria-label': caption || 'Chart' });
  s.append(svg('circle', { cx, cy, r, class: 'donut-track', 'stroke-width': w, fill: 'none' }));
  const gap = parts.filter((p) => p.value > 0).length > 1 ? 0.035 : 0; // a sliver of background between slices
  let a = 0;
  for (const p of parts) {
    if (!p.value) continue;
    const sweep = (p.value / total) * Math.PI * 2;
    const a0 = a + gap / 2, a1 = a + sweep - gap / 2;
    const path = sweep >= Math.PI * 2 - 1e-6
      ? svg('circle', { cx, cy, r, fill: 'none', stroke: p.color, 'stroke-width': w })
      : svg('path', { d: arcPath(cx, cy, r, a0, Math.max(a0 + 0.001, a1)), fill: 'none', stroke: p.color, 'stroke-width': w });
    s.append(path);
    a += sweep;
  }
  const t1 = svg('text', { x: cx, y: cy + 4, 'text-anchor': 'middle', class: 'donut-value' });
  t1.textContent = centerValue ?? String(total);
  const t2 = svg('text', { x: cx, y: cy + 24, 'text-anchor': 'middle', class: 'donut-label' });
  t2.textContent = centerLabel || '';
  s.append(t1, t2);
  const legend = el('ul', { class: 'donut-legend' }, parts.map((p) => el('li', {},
    el('span', { class: 'key', style: `background:${p.color}` }),
    el('span', { class: 'name', text: p.label }),
    el('span', { class: 'num', text: p.value.toLocaleString() }),
    el('span', { class: 'pct', text: total ? Math.round((p.value / total) * 100) + '%' : '–' }))));
  wrap.append(s, legend);
  return wrap;
}

/** A single ratio as a ring: "58% answered". */
export function ring(rate, { label, detail } = {}) {
  const size = 92, cx = size / 2, cy = size / 2, r = 38, w = 9;
  const s = svg('svg', { width: size, height: size, viewBox: `0 0 ${size} ${size}`, role: 'img', 'aria-label': `${label}: ${rate == null ? 'no data yet' : Math.round(rate * 100) + '%'}` });
  s.append(svg('circle', { cx, cy, r, fill: 'none', class: 'ring-track', 'stroke-width': w }));
  if (rate != null && rate > 0) {
    const a1 = Math.min(rate, 0.9999) * Math.PI * 2;
    s.append(svg('path', { d: arcPath(cx, cy, r, 0, a1), fill: 'none', class: 'ring-fill', 'stroke-width': w, 'stroke-linecap': 'round' }));
  }
  const t = svg('text', { x: cx, y: cy + 7, 'text-anchor': 'middle', class: 'ring-value' });
  t.textContent = rate == null ? '–' : Math.round(rate * 100) + '%';
  s.append(t);
  return el('div', { class: 'ring' }, s, el('strong', { text: label }), detail ? el('span', { text: detail }) : null);
}

/**
 * Answer rate by hour: the best hour in colour, the rest in grey.
 * rows: [{ label, rate, n, detail }]; best: index of the hour to highlight
 */
export function hourBars(rows, best, { width = 320, height = 120, caption } = {}) {
  const wrap = el('div', { class: 'viz viz-cols' });
  const tip = attachTip(wrap);
  const bottom = 20, top = 6, plotH = height - top - bottom;
  const band = width / Math.max(rows.length, 1);
  const barW = Math.min(24, Math.max(6, band * 0.6));
  const s = svg('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': caption || 'Chart' });
  s.append(svg('line', { x1: 0, x2: width, y1: top + plotH, y2: top + plotH, class: 'viz-base' }));
  rows.forEach((r, i) => {
    const cx = band * i + band / 2;
    if (r.rate) {
      const h = Math.max(3, r.rate * plotH);
      s.append(svg('path', { d: columnPath(cx - barW / 2, top + plotH - h, barW, h), class: i === best ? 'viz-col' : 'viz-col muted' }));
    }
    const t = svg('text', { x: cx, y: height - 5, 'text-anchor': 'middle', class: 'viz-tick' + (i === best ? ' strong' : '') });
    t.textContent = r.label;
    s.append(t);
    const hit = svg('rect', { x: band * i, y: top, width: band, height: plotH, class: 'viz-hit', tabindex: '0', 'aria-label': `${r.detail || r.label}: ${r.rate == null ? 'no knocks' : Math.round(r.rate * 100) + '% answered'}, ${r.n} doors` });
    const on = () => tip.show(hit, r.rate == null ? 'No knocks' : Math.round(r.rate * 100) + '% answered', `${r.detail || r.label} · ${r.n} door${r.n === 1 ? '' : 's'}`);
    hit.addEventListener('pointerenter', on); hit.addEventListener('focus', on);
    hit.addEventListener('pointerleave', tip.hide); hit.addEventListener('blur', tip.hide);
    s.append(hit);
  });
  wrap.prepend(s);
  return wrap;
}
