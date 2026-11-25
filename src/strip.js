// The small bottom tab strip: one chip per panel (lit = on screen, dim = minimised, outline = closed or not opened yet), and CLOSE ALL.
// Pure data in, DOM nodes out through h(). Clicking a chip restores, reopens or opens its panel (src/main.js routes data-act="chip").
import { h } from './dom.js';
import { SHORT, TITLES } from './ui/panel.js';
import { chipState } from './pm.js';

const VERB = { on: 'Bring forward', dim: 'Restore', off: 'Open' };

/** The chip label: short name plus a count where the panel is a list. */
export function chipLabel(id, counts, tier) {
  const base = tier === 'xl' ? TITLES[id] : SHORT[id];
  const n = counts[id];
  return n === undefined || n === null ? base : `${base} ${n}`;
}

/** order: panel ids in strip order. counts: { findings, sources, conflicts }. */
export function renderStrip({ pm, order, counts, tier }) {
  const chips = order.map((id) => {
    const state = chipState(pm, id);
    return h('button', { type: 'button', class: 'fp-chip mono', 'data-act': 'chip', 'data-id': id, 'data-state': state, 'aria-pressed': state === 'on' ? 'true' : 'false', 'aria-label': `${VERB[state]} ${TITLES[id].toLowerCase()}`, title: TITLES[id] }, chipLabel(id, counts, tier));
  });
  return [h('div', { class: 'fp-chips', role: 'group', 'aria-label': 'Research panels' }, chips), h('i', { class: 'fp-sep', 'aria-hidden': 'true' }),
    h('button', { type: 'button', class: 'fp-chip fp-close mono', 'data-act': 'close-all', 'aria-label': 'Close all research panels' }, 'CLOSE ALL')];
}
