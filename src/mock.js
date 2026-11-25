// The static mock of the current JARVIS Home screen: core, caption, answer card and the two top-right controls.
// It is deliberately frozen (no animation, no timers), so that "the screen is unchanged" is provable byte for byte.
// Geometry (proportions of the real Home at 1600x899) lives in styles/mock.css; fictional content only.
import { h } from './dom.js';

const POINTS = 420;
const rng = (seed) => { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; };

/** Seeded particle ball: the same 420 circles every time, denser toward the centre. */
export function coreCircles() {
  const next = rng(7910);
  return Array.from({ length: POINTS }, () => {
    const a = next() * Math.PI * 2;
    const d = 100 * next() ** 0.62;
    const r = 0.8 + next() * 2;
    const band = d < 35 ? 'p1' : d < 68 ? 'p2' : 'p3';
    return { cx: Math.round(Math.cos(a) * d * 10) / 10, cy: Math.round(Math.sin(a) * d * 10) / 10, r: Math.round(r * 10) / 10, band };
  });
}

function icon() {
  return h('svg', { viewBox: '0 0 16 16', class: 'm-ico', focusable: 'false', 'aria-hidden': 'true' },
    h('path', { d: 'M9.5 2.5h4v4M13.5 2.5l-4.5 4.5M6.5 13.5h-4v-4M2.5 13.5l4.5-4.5', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.2 }));
}

const GLYPHS = {
  Home: ['M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z'],
  Automotive: ['M4 15v-3l2-5h12l2 5v3', 'M3 15h18v3H3z', 'M7 18v2M17 18v2'],
  Library: ['M12 7v5l3 2', 'M4 12a8 8 0 1 0 2.5-5.8', 'M4 4v4h4'],
  Settings: ['M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z', 'M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1'],
  Exit: ['M12 3v8', 'M7 6.5a7 7 0 1 0 10 0'],
};

/**
 * The nav dock of the concept. mode '1': always visible (the old concept look). mode 'edge' (default in the app): like the real Home,
 * hidden and inert until the edge reveal (src/dock.js) brings it out. Static either way: no handlers here.
 */
function dock(mode) {
  const edge = mode === 'edge';
  const item = (name) => h('div', { class: name === 'Home' ? 'm-dk on' : 'm-dk', role: edge ? 'button' : 'presentation', tabindex: edge ? 0 : null, 'aria-label': edge ? name : null },
    h('svg', { viewBox: '0 0 24 24', class: 'm-dk-i', focusable: 'false', 'aria-hidden': 'true' }, GLYPHS[name].map((d) => h('path', { d, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }))),
    h('span', { class: 'm-dk-l' }, name));
  const nav = h('nav', { class: 'm-dock', 'aria-label': 'Navigation', 'data-edge': edge ? '1' : null, 'data-shown': edge ? '0' : null }, item('Home'), item('Automotive'), item('Library'), item('Settings'), h('div', { class: 'm-dk-rule' }), item('Exit'));
  if (edge) { nav.setAttribute('inert', ''); nav.setAttribute('aria-hidden', 'true'); }
  return nav;
}

/** Build the screen into the #mock-base element. */
export function renderMock(base, { dock: mode = '1' } = {}) {
  const dockMode = mode === true ? '1' : mode;
  const core = h('svg', { class: 'm-core', viewBox: '-100 -100 200 200', focusable: 'false', 'aria-hidden': 'true' },
    coreCircles().map((c) => h('circle', { class: c.band, cx: c.cx, cy: c.cy, r: c.r })));
  const answer = h('section', { class: 'm-answer', 'aria-label': 'Answer' },
    h('header', { class: 'm-a-head' }, h('h2', { class: 'm-a-title' }, 'Answer'), h('button', { type: 'button', class: 'm-ibtn', 'aria-label': 'Expand' }, icon())),
    h('p', { class: 'm-a-body' }, 'A descaled kettle boils faster and uses less power. Soak it with equal parts water and white vinegar for an hour, then rinse it well.'),
    h('div', { class: 'm-a-pills' }, h('button', { type: 'button', class: 'm-pill' }, 'Read it again'), h('button', { type: 'button', class: 'm-pill' }, 'Tell me more')));
  const actions = h('div', { class: 'm-actions' }, h('button', { type: 'button', class: 'm-pill m-walk' }, 'Walk me through it'), h('button', { type: 'button', class: 'm-x', 'aria-label': 'Close answer' }, '×'));
  base.replaceChildren(h('div', { class: 'm-ground' }), h('div', { class: 'm-glow' }), core, h('p', { class: 'm-caption' }, 'Here is the answer to your last question.'), answer, actions, dockMode === false || dockMode === '0' ? null : dock(dockMode));
  return base;
}
