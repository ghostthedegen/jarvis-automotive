// Chart windows: price bars and market-growth line. Drawn only from sourced points; SVG sized in px from the window's own rect.
import { h } from '../dom.js';
import { sourcedPoints, marketLabel } from '../model.js';
import { clampText, unavailable } from './kit.js';
import { placeLabel } from './labels.js';

export function niceMax(max) {
  const v = max > 0 ? max : 1;
  const e = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * e).find((m) => m >= v - 1e-9) || 10 * e;
}
const fmt = (v) => (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString('en-GB') : String(Math.round(v * 10) / 10));
const short = (s, slot, fs) => { const n = Math.max(3, Math.floor(slot / (fs * 0.58))); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
const txt = (cls, x, y, anchor, label) => h('text', { class: cls, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, 'text-anchor': anchor }, label);

function frame(w, hgt, label, children) {
  return h('svg', { class: 'csvg', viewBox: `0 0 ${Math.round(w)} ${Math.round(hgt)}`, width: Math.round(w), height: Math.round(hgt), role: 'img', 'aria-label': label, focusable: 'false' }, children);
}

function axes(m, ticks, top) {
  return ticks.map((v) => {
    const y = m.t + (m.hh * (1 - v / top));
    return [h('line', { class: 'grid', x1: m.l, x2: m.l + m.ww, y1: y, y2: y }), m.axis ? txt('ct dim', m.l - 6, y + 3.5, 'end', fmt(v)) : null];
  });
}

export function drawBar(pts, w, hgt, o) {
  const fs = o.fs;
  const m = { l: o.axis ? 40 : 6, t: fs + 8, ww: 0, hh: 0, axis: o.axis };
  m.ww = w - m.l - 8; m.hh = hgt - m.t - fs - 10;
  const top = niceMax(Math.max(...pts.map((p) => p.y)));
  const slot = m.ww / pts.length;
  const bw = Math.min(o.full ? 180 : 64, slot * 0.58);
  const hi = pts.findIndex((p) => p.y === Math.max(...pts.map((q) => q.y)));
  const bars = pts.map((p, i) => {
    const bh = Math.max(1, (p.y / top) * m.hh);
    const x = m.l + slot * i + (slot - bw) / 2;
    return [h('rect', { class: i === hi ? 'bar hi' : 'bar', x, y: m.t + m.hh - bh, width: bw, height: bh }),
      txt('ct val', x + bw / 2, m.t + m.hh - bh - 5, 'middle', o.labels[i]), txt('ct dim', x + bw / 2, hgt - 5, 'middle', short(p.x, slot, fs))];
  });
  return frame(w, hgt, o.aria, [axes(m, [0, 1, 2, 3, 4].map((k) => (top * k) / 4), top), h('line', { class: 'base', x1: m.l, x2: m.l + m.ww, y1: m.t + m.hh, y2: m.t + m.hh }), bars]);
}

export function drawLine(pts, w, hgt, o) {
  const fs = o.fs;
  const m = { l: o.axis ? 36 : 8, t: fs + 12, ww: 0, hh: 0, axis: o.axis };
  m.ww = w - m.l - 16; m.hh = hgt - m.t - fs - 10;
  const top = niceMax(Math.max(...pts.map((p) => p.y)));
  const xy = pts.map((p, i) => [m.l + (m.ww * i) / Math.max(1, pts.length - 1), m.t + m.hh * (1 - p.y / top)]);
  const every = pts.length > 8 && !o.full ? 2 : 1;
  const area = `${xy.map(([x, y]) => `${Math.round(x * 10) / 10},${Math.round(y * 10) / 10}`).join(' ')} ${m.l + m.ww},${m.t + m.hh} ${m.l},${m.t + m.hh}`;
  const rad = (i) => (o.full || i === pts.length - 1 ? 3.6 : 3);
  const bounds = { x0: 2, y0: 2, x1: w - 2, y1: m.t + m.hh - 2 };
  const taken = [];
  const labelOf = (i) => {
    if (!(o.full || i === 0 || i === pts.length - 1)) return null;
    const at = placeLabel({ pts: xy, i, text: o.labels[i], fs, r: Math.max(rad(i), 3.6), bounds, taken });
    taken.push(at.box);
    return txt(`ct val ${i === pts.length - 1 ? 'hi' : ''}`, at.x, at.y, at.anchor, o.labels[i]);
  };
  const dots = xy.map(([x, y], i) => [h('circle', { class: 'dot-pt', cx: x, cy: y, r: rad(i) }), labelOf(i),
    i % every === 0 ? txt('ct dim', x, hgt - 5, i === 0 ? 'start' : i === pts.length - 1 ? 'end' : 'middle', pts[i].x) : null]);
  return frame(w, hgt, o.aria, [axes(m, [0, 1, 2, 3, 4].map((k) => (top * k) / 4), top), h('line', { class: 'base', x1: m.l, x2: m.l + m.ww, y1: m.t + m.hh, y2: m.t + m.hh }), h('polygon', { class: 'area', points: area }),
    h('polyline', { class: 'line', fill: 'none', points: xy.map(([x, y]) => `${Math.round(x * 10) / 10},${Math.round(y * 10) / 10}`).join(' ') }), dots]);
}

const FS = { xl: 12, md: 10.5, sm: 10 };

function chartWindow(ctx, title, kind, pts, labels) {
  const full = ctx.mode === 'full';
  const fs = full ? 12 : FS[ctx.tier];
  const headH = full ? 28 : 22;
  const w = ctx.bodyW - 2 * ctx.pad;
  const hgt = Math.max(60, ctx.bodyH - 2 * ctx.pad - headH);
  const o = { fs, axis: full || (ctx.tier === 'xl' && ctx.axis !== false), full, labels, aria: `${title}: ${pts.map((p, i) => `${p.x} ${labels[i]}`).join(', ')}` };
  const svg = kind === 'bar' ? drawBar(pts, w, hgt, o) : drawLine(pts, w, hgt, o);
  return [clampText('p', 'disp chart-t', title, 1), h('div', { class: 'chart-box' }, svg)];
}

export function renderPrice(ctx) {
  const w = ctx.model.windows.price;
  if (w.failed) return [unavailable('CHART', w.block.retryable)];
  const pts = sourcedPoints(w.block, ctx.model.ix);
  return chartWindow(ctx, w.block.title, 'bar', pts, pts.map((p) => ctx.model.ix.numbers.get(p.numberId)?.display ?? fmt(p.y)));
}

export function renderGrowth(ctx) {
  const pts = ctx.model.windows.growth.points;
  return chartWindow(ctx, ctx.model.report.market.title, 'line', pts, pts.map((p) => marketLabel(ctx.model.ix, p)));
}
