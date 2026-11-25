// Pure geometry: size tiers and the overlay rectangle. styles/overlay.css uses the same numbers.
export const tierFor = (w) => (w >= 1700 ? 'xl' : w >= 1300 ? 'md' : 'sm');

// top / side / bottom margins in CSS px per tier (side is a floor: width is never below 5% of the viewport).
export const MARGINS = { xl: { top: 220, side: 96, bottom: 44 }, md: { top: 160, side: 56, bottom: 32 }, sm: { top: 152, side: 48, bottom: 28 } };
// The mock core: centre y 8.7vh, radius 7.2vh, then 12px gap and a 20px caption line.
export const CORE = { yVh: 8.7, rVh: 7.2, captionGap: 12, captionH: 20 };

export function coreGeometry(w, h) {
  const cy = (CORE.yVh / 100) * h;
  const r = (CORE.rVh / 100) * h;
  const bottom = cy + r;
  return { cx: w / 2, cy, r, coreBottom: bottom, captionTop: bottom + CORE.captionGap, captionBottom: bottom + CORE.captionGap + CORE.captionH };
}

/** The overlay rect; the top never rises above the caption plus 4px. */
export function overlayRect(w, h, tier = tierFor(w)) {
  const m = MARGINS[tier];
  const top = Math.max(m.top, coreGeometry(w, h).captionBottom + 4);
  return { x: m.side, y: top, w: w - 2 * m.side, h: Math.max(0, h - top - m.bottom) };
}

/** Keep source cards tall enough for three complete text lines on short screens. */
export const sourcePageSize = (tier, height) => height <= 700 ? (tier === 'xl' ? 5 : 3) : (tier === 'xl' ? 7 : tier === 'md' ? 5 : 4);

// ---- multi-window wall (stage, rows, window rectangles). styles/wall.css mirrors these numbers. ----
export const WALL = {
  xl: { left: 116, right: 16, bottom: 64, gap: 14, tb: 32, barH: 44, barOff: 10 },
  md: { left: 108, right: 12, bottom: 54, gap: 10, tb: 28, barH: 40, barOff: 8 },
  sm: { left: 104, right: 10, bottom: 52, gap: 8, tb: 26, barH: 40, barOff: 8 },
};
export const ROW_FR = [3.1, 2.7, 2.0];
export const DOCK = { left: 16, width: 76, topVh: 30, heightVh: 40 };

/** The stage: the window area. Its top sits 6px below the mock core's centre line, so the upper half of the core stays free. */
export function stageRect(w, h, tier = tierFor(w)) {
  const t = WALL[tier];
  const top = Math.round((CORE.yVh / 100) * h) + 6;
  return { x: t.left, y: top, w: w - t.left - t.right, h: Math.max(0, h - top - t.bottom) };
}

export function dockRect(h) {
  return { x: DOCK.left, y: (DOCK.topVh / 100) * h, w: DOCK.width, h: (DOCK.heightVh / 100) * h };
}

/** Row heights for the rows that exist (frs = fractions of the rows kept), splitting the height minus the gaps. */
export function rowHeights(stageH, gap, frs) {
  const avail = Math.max(0, stageH - gap * (frs.length - 1));
  const sum = frs.reduce((a, b) => a + b, 0) || 1;
  return frs.map((f) => (avail * f) / sum);
}

/** Absolute rects of every window of a wall plan ({areas, rows}), in CSS px. Same maths as the CSS grid (12 columns). */
export function wallRects(plan, w, h, tier = tierFor(w)) {
  const s = stageRect(w, h, tier);
  const gap = WALL[tier].gap;
  const rh = rowHeights(s.h, gap, plan.rows);
  const colW = (s.w - gap * 11) / 12;
  const out = {};
  for (const [id, a] of Object.entries(plan.areas)) {
    const y0 = rh.slice(0, a.r[0] - 1).reduce((acc, v) => acc + v + gap, 0);
    const hh = rh.slice(a.r[0] - 1, a.r[1]).reduce((acc, v) => acc + v, 0) + gap * (a.r[1] - a.r[0]);
    out[id] = { x: s.x + (a.c[0] - 1) * (colW + gap), y: s.y + y0, w: (a.c[1] - a.c[0] + 1) * colW + gap * (a.c[1] - a.c[0]), h: hh };
  }
  return out;
}

/** Fraction of the core disc (n x n grid inside the disc) not covered by any of the given rects; upper half separately. */
export function coreVisible(w, h, rects, n = 15) {
  const c = coreGeometry(w, h);
  let total = 0, free = 0, upTotal = 0, upFree = 0;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const x = c.cx - c.r + ((i + 0.5) * 2 * c.r) / n;
    const y = c.cy - c.r + ((j + 0.5) * 2 * c.r) / n;
    if ((x - c.cx) ** 2 + (y - c.cy) ** 2 > c.r * c.r) continue;
    const hit = rects.some((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h);
    total += 1; if (!hit) free += 1;
    if (y < c.cy) { upTotal += 1; if (!hit) upFree += 1; }
  }
  return { all: total ? free / total : 1, upper: upTotal ? upFree / upTotal : 1 };
}
