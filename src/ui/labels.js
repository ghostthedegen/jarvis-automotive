// Pure label placement for line charts: a value label is put where its box touches no point marker, no line segment
// and nothing outside the plot. All numbers are SVG user units.
const CHAR = 0.8;

/** Box of a text drawn with its baseline at y. anchor: start | middle | end. */
export function labelBox(x, y, anchor, text, fs) {
  const w = String(text).length * fs * CHAR + 2;
  const left = anchor === 'end' ? x - w : anchor === 'middle' ? x - w / 2 : x;
  return { x: left, y: y - fs * 0.85, w, h: fs * 1.1 };
}

const inside = (b, o) => b.x >= o.x0 && b.y >= o.y0 && b.x + b.w <= o.x1 && b.y + b.h <= o.y1;
const hitsCircle = (b, [cx, cy], r) => {
  const dx = Math.max(b.x - cx, 0, cx - (b.x + b.w));
  const dy = Math.max(b.y - cy, 0, cy - (b.y + b.h));
  return dx * dx + dy * dy < r * r;
};
const hitsSegment = (b, [x1, y1], [x2, y2]) => {
  for (let k = 0; k <= 24; k++) {
    const x = x1 + ((x2 - x1) * k) / 24;
    const y = y1 + ((y2 - y1) * k) / 24;
    if (x >= b.x - 1 && x <= b.x + b.w + 1 && y >= b.y - 1 && y <= b.y + b.h + 1) return true;
  }
  return false;
};
export const boxesOverlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Candidate positions around a marker, best first (above, then beside, then below). */
function candidates([px, py], r, fs) {
  const g = r + 5;
  const m = fs * 0.35;
  return [[px, py - g, 'middle'], [px - g, py - g, 'end'], [px + g, py - g, 'start'], [px + g, py + m, 'start'], [px - g, py + m, 'end'], [px, py + g + fs, 'middle'], [px + g, py + g + fs, 'start'], [px - g, py + g + fs, 'end']];
}

/**
 * Where to draw the label of point i. pts = [[x, y], ...] in drawing order, bounds = {x0, y0, x1, y1}, taken = boxes of
 * labels already placed. Returns { x, y, anchor, box, clear }; clear is false when no candidate was free (the best one is returned anyway).
 */
export function placeLabel({ pts, i, text, fs, r, bounds, taken = [] }) {
  const list = candidates(pts[i], r, fs).map(([x, y, anchor]) => ({ x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, anchor }));
  const ok = (c) => {
    const box = labelBox(c.x, c.y, c.anchor, text, fs);
    if (!inside(box, bounds)) return null;
    if (pts.some((p) => hitsCircle(box, p, r + 2))) return null;
    for (let k = 0; k < pts.length - 1; k++) if (hitsSegment(box, pts[k], pts[k + 1])) return null;
    return taken.some((t) => boxesOverlap(box, t)) ? null : box;
  };
  for (const c of list) { const box = ok(c); if (box) return { ...c, box, clear: true }; }
  const width = labelBox(0, 0, 'start', text, fs).w;
  const c = { x: Math.max(bounds.x0, Math.min(bounds.x1 - width, pts[i][0])), y: Math.max(bounds.y0 + fs, Math.min(bounds.y1 - fs * 0.25, pts[i][1] - r - 5)), anchor: 'start' };
  return { ...c, box: labelBox(c.x, c.y, c.anchor, text, fs), clear: false };
}
