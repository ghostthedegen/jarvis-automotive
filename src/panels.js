// Pure layout of the floating research panels: sizes per tier, the slots arranged around the JARVIS core, the expanded
// rectangle, the drag clamp and the layout rules the self-check and the tests share. No DOM. All numbers are CSS px.
import { coreGeometry, tierFor } from './geometry.js';

export { tierFor };
/** Compact panel size (video-led, so every slot has the same box) and header height per tier. */
export const SIZES = { xl: { w: 340, h: 232, tb: 32 }, md: { w: 300, h: 208, tb: 28 }, sm: { w: 270, h: 190, tb: 26 } };
/** Left edge no panel may cross: the dock zone. */
export const LEFT_SAFE = { xl: 116, md: 108, sm: 104 };
export const GAP = 24;
export const STRIP = { h: 40, off: 12 };
export const KEEP_VISIBLE = 40;
export const CASCADE = 28;
/** The order in which free slots are offered to panels that open later. */
export const FREE_ORDER = ['ul', 'ur', 'll', 'lr', 'bc', 'ml', 'mr'];
/** The default slots for 3 and for 4 panels. */
export const SLOT_SETS = { 3: ['ul', 'ur', 'bc'], 4: ['ul', 'ur', 'll', 'lr'] };

export const stripTop = (h) => h - STRIP.off - STRIP.h;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** The core and its caption: the rectangle no panel may come within GAP of (the caption line is about 300px wide). */
export function coreZone(w, h) {
  const c = coreGeometry(w, h);
  const half = Math.max(c.r, 160);
  return { cx: c.cx, cy: c.cy, r: c.r, x: c.cx - half, y: 0, w: 2 * half, h: c.captionBottom, bottom: c.captionBottom };
}

export const slotsFor = (n) => SLOT_SETS[n >= 4 ? 4 : 3].slice(0, Math.max(0, Math.min(n, 4)));

/** Find four compact positions around measured mock controls. Short screens use a shorter tile. */
export function planSlots(w, h, tier = tierFor(w), obstacles = []) {
  const { w: pw, h: nominal } = SIZES[tier];
  const zones = [coreZone(w, h), ...obstacles];
  for (let ph = nominal; ph >= 140; ph -= 10) {
    const xs = new Set([LEFT_SAFE[tier], w - GAP - pw]);
    const ys = new Set([GAP, stripTop(h) - GAP - ph]);
    for (const z of zones) {
      xs.add(Math.ceil(z.x + z.w + GAP)); xs.add(Math.floor(z.x - GAP - pw));
      ys.add(Math.ceil(z.y + z.h + GAP)); ys.add(Math.floor(z.y - GAP - ph));
    }
    // Additional positions make room for three panels in the lower band.
    for (const x of [...xs]) for (let i = 1; i < 4; i++) { xs.add(x + i * (pw + GAP)); xs.add(x - i * (pw + GAP)); }
    const candidates = [...ys].sort((a,b) => a-b).flatMap(y => [...xs].sort((a,b) => b-a).map(x => ({ x, y, w: pw, h: ph })))
      .filter(r => r.x >= LEFT_SAFE[tier] && r.x + pw <= w - GAP && r.y >= GAP && r.y + ph <= stripTop(h) - GAP && !zones.some(z => overlaps(r, z, GAP)));
    const choose = (chosen, start) => {
      if (chosen.length === 4) return chosen;
      for (let i = start; i < candidates.length; i++) {
        const r = candidates[i];
        if (!chosen.some(c => overlaps(c, r, GAP))) { const result = choose([...chosen, r], i + 1); if (result) return result; }
      }
      return null;
    };
    const result = choose([], 0);
    if (result) return result;
  }
  return [];
}

export function slotRect(name, w, h, tier = tierFor(w), obstacles = []) {
  const planned = planSlots(w, h, tier, obstacles);
  const encoded = /^p(-?\d+)_(-?\d+)$/.exec(name);
  if (encoded && planned.length) return { ...planned[0], x: Number(encoded[1]), y: Number(encoded[2]) };
  const index = name === 'bc' ? 2 : FREE_ORDER.indexOf(name);
  if (index >= 0 && planned.length) return planned[index % planned.length];
  const base = planned[0] || { x: LEFT_SAFE[tier], y: GAP, ...SIZES[tier] };
  const m = /^c(\d{1,2})$/.exec(name);
  return m ? { ...base, x: base.x + CASCADE * Number(m[1]), y: base.y - CASCADE * Number(m[1]) } : base;
}

export const overlaps = (a, b, pad = 0) => a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;

export function freeSlot(shown, w, h, tier = tierFor(w), obstacles = []) {
  const named = FREE_ORDER.find((s) => !shown.some((r) => overlaps(slotRect(s, w, h, tier, obstacles), r, GAP)));
  if (named) return named;
  const base = slotRect('ul', w, h, tier, obstacles);
  const zones = [coreZone(w, h), ...obstacles];
  const xs = new Set([LEFT_SAFE[tier], w - GAP - base.w]);
  const ys = new Set([GAP, stripTop(h) - GAP - base.h]);
  for (const r of [...zones, ...shown]) {
    xs.add(Math.ceil(r.x + r.w + GAP)); xs.add(Math.floor(r.x - base.w - GAP));
    ys.add(Math.ceil(r.y + r.h + GAP)); ys.add(Math.floor(r.y - base.h - GAP));
    ys.add(Math.ceil(r.y + SIZES[tier].tb));
  }
  const candidates = [...ys].flatMap(y => [...xs].map(x => ({ ...base, x, y })))
    .filter(r => r.x >= LEFT_SAFE[tier] && r.x + r.w <= w - GAP && r.y >= GAP && r.y + r.h <= stripTop(h) - GAP && !zones.some(z => overlaps(r, z, GAP)));
  const free = candidates.find(r => !shown.some(s => overlaps(r, s, GAP)));
  const safe = free || candidates.find(r => !shown.some(s => overlaps(r, { ...s, h: SIZES[tier].tb })));
  return safe ? `p${safe.x}_${safe.y}` : 'ul';
}

/** A dragged rectangle stays inside the viewport with at least KEEP_VISIBLE px showing and its header above the strip. */
export function clampRect(r, w, h) {
  return { ...r, x: clamp(r.x, KEEP_VISIBLE - r.w, w - KEEP_VISIBLE), y: clamp(r.y, 0, stripTop(h) - KEEP_VISIBLE) };
}
/** The rectangle of a panel: its slot moved by the stored offset, then clamped. */
export const placed = (base, off, w, h) => clampRect({ ...base, x: base.x + (off ? off.dx : 0), y: base.y + (off ? off.dy : 0) }, w, h);
/** The offset that puts `base` where `rect` is. */
export const offsetOf = (base, rect) => ({ dx: Math.round(rect.x - base.x), dy: Math.round(rect.y - base.y) });
/** Keyboard move of a panel by (dx, dy), clamped; returns the new offset relative to base. */
export function avoidCore(rect, w, h) {
  const r = clampRect(rect, w, h), z = coreZone(w, h);
  if (!overlaps(r, z, GAP)) return r;
  const options = [ { ...r, x: z.x - GAP - r.w }, { ...r, x: z.x + z.w + GAP }, { ...r, y: z.bottom + GAP } ]
    .map(p => clampRect(p, w, h)).filter(p => !overlaps(p, z, GAP));
  return options.sort((a,b) => Math.hypot(a.x-r.x,a.y-r.y) - Math.hypot(b.x-r.x,b.y-r.y))[0] || r;
}
export const nudge = (base, off, dx, dy, w, h) => offsetOf(base, avoidCore(placed(base, { dx: (off ? off.dx : 0) + dx, dy: (off ? off.dy : 0) + dy }, w, h), w, h));

/**
 * The expanded detail view: up to 56% of the width and 72% of the height, below the core and its caption, on the side the panel came from
 * (so it sits beside the core rather than over it), above the strip.
 */
export function expandedRect(base, w, h, tier = tierFor(w), obstacles = [], id = '') {
  const z = coreZone(w, h);
  const ew = Math.round(clamp(w * 0.56, 420, 1000));
  const y = Math.ceil(z.bottom + GAP);
  const eh = Math.max(SIZES[tier].h, Math.min(id === 'summary' ? 400 : Math.round(h * 0.72), stripTop(h) - GAP - y));
  const leftSide = base.x + base.w / 2 < z.cx;
  const fallback = { x: leftSide ? LEFT_SAFE[tier] : w - GAP - ew, y, w: ew, h: eh };
  const xs = [fallback.x, LEFT_SAFE[tier], w - GAP - ew];
  const ys = [y, ...obstacles.map(o => Math.ceil(o.y + o.h + GAP))];
  for (let width = ew; width >= 420; width -= 40) {
    const sides = [...xs, w - GAP - width];
    const match = ys.flatMap(yy => sides.map(x => ({ x, y: yy, w: width, h: eh }))).find(r => r.x >= LEFT_SAFE[tier] && r.x + r.w <= w - GAP && r.y + r.h <= stripTop(h) - GAP && !obstacles.some(o => overlaps(r, o, GAP)));
    if (match) return match;
  }
  return fallback;
}

const apart = (a, b) => { const dx = Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w)); const dy = Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h)); return Math.max(dx, dy); };

/** The layout rules for panels at rest ({id: rect}): inside the viewport, off the dock zone, clear of the core, apart, above the strip. */
export function layoutProblems(rects, w, h, tier = tierFor(w), obstacles = []) {
  const out = [];
  const z = coreZone(w, h);
  const ids = Object.keys(rects);
  for (const id of ids) {
    const r = rects[id];
    if (r.x < LEFT_SAFE[tier] - 0.5) out.push(`${id} is inside the dock zone`);
    if (r.y < GAP - 0.5 || r.x + r.w > w - GAP + 0.5) out.push(`${id} is closer than ${GAP}px to an edge`);
    if (r.y + r.h > stripTop(h) - GAP + 0.5) out.push(`${id} is not ${GAP}px above the strip`);
    if (obstacles.some(o => apart(r, o) < GAP - 0.5)) out.push(`${id} is closer than ${GAP}px to the answer or actions`);
    if (apart(r, z) < GAP - 0.5) out.push(`${id} is closer than ${GAP}px to the core`);
  }
  ids.forEach((a, i) => ids.slice(i + 1).forEach((b) => { if (apart(rects[a], rects[b]) < GAP - 0.5) out.push(`${a} and ${b} are closer than ${GAP}px`); }));
  return out;
}
