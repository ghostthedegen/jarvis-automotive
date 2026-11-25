// Entry flourish: nine empty one-pixel frames leave the core and scatter to seeded points, then vanish. Pure decoration.
import { h } from '../dom.js';

const rng = (seed) => { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; };

export function createFlurry(core, stageRect) {
  const next = rng(2611);
  const host = h('div', { class: 'rw-flurry', 'data-decor': '1', 'aria-hidden': 'true' });
  for (let i = 0; i < 9; i++) {
    const g = h('i', { class: 'ghost', 'data-decor': '1' });
    const tx = stageRect.x + next() * stageRect.w;
    const ty = stageRect.y + next() * stageRect.h;
    g.style.setProperty('--fx', `${Math.round(tx - core.cx)}px`);
    g.style.setProperty('--fy', `${Math.round(ty - core.cy)}px`);
    g.style.setProperty('--i', String(i));
    host.appendChild(g);
  }
  host.style.setProperty('--cx', `${core.cx}px`);
  host.style.setProperty('--cy', `${core.cy}px`);
  return host;
}
