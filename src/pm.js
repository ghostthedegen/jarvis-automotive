// Pure panel-state reducer for the floating panels. Each panel is { s, slot, off, z }:
//   s: hidden (not opened yet) | appearing | open | expanded | min | closed
//   slot: the named layout slot (src/panels.js), off: { dx, dy } the user moved it by, z: stacking order.
// At most one panel is expanded. Invalid or repeated actions return the same state object. No DOM, no viewport.
export const initial = (ids) => ({ panels: Object.fromEntries(ids.map((id) => [id, { s: 'hidden', slot: null, off: null, z: 0 }])), expanded: null, zc: 0 });

const known = (st, id) => Object.prototype.hasOwnProperty.call(st.panels, id);
const patch = (st, id, p, extra = {}) => ({ ...st, ...extra, panels: { ...st.panels, [id]: { ...st.panels[id], ...p } } });
const front = (st, id) => ({ zc: st.zc + 1, z: st.zc + 1, id });
const SHOWN = ['appearing', 'open', 'expanded'];

export function reduce(st, action) {
  const { type, id } = action;
  if (type === 'collapse') return st.expanded ? patch(st, st.expanded, { s: 'open' }, { expanded: null }) : st;
  if (type === 'reset') return initial(Object.keys(st.panels));
  if (!known(st, id)) return st;
  const p = st.panels[id];
  switch (type) {
    case 'show': {
      if (p.s !== 'hidden' && p.s !== 'closed') return st;
      const f = front(st, id);
      const slot = action.slot || p.slot;
      return patch(st, id, { s: 'appearing', slot, off: slot === p.slot ? p.off : null, z: f.z }, { zc: f.zc });
    }
    case 'settle': return p.s === 'appearing' ? patch(st, id, { s: 'open' }) : st;
    case 'minimise': return p.s === 'open' || p.s === 'expanded' ? patch(st, id, { s: 'min' }, st.expanded === id ? { expanded: null } : {}) : st;
    case 'restore': { if (p.s !== 'min') return st; const f = front(st, id); return patch(st, id, { s: 'open', z: f.z }, { zc: f.zc }); }
    case 'close': return SHOWN.includes(p.s) || p.s === 'min' ? patch(st, id, { s: 'closed' }, st.expanded === id ? { expanded: null } : {}) : st;
    case 'expand': {
      if (p.s !== 'open') return st;
      const f = front(st, id);
      const next = st.expanded ? patch(st, st.expanded, { s: 'open' }) : st;
      return patch(next, id, { s: 'expanded', z: f.z }, { expanded: id, zc: f.zc });
    }
    case 'move': return SHOWN.includes(p.s) && action.off ? patch(st, id, { off: { dx: action.off.dx, dy: action.off.dy } }) : st;
    case 'front': { if (!SHOWN.includes(p.s) || p.z === st.zc) return st; const f = front(st, id); return patch(st, id, { z: f.z }, { zc: f.zc }); }
    default: return st;
  }
}

export const ids = (st) => Object.keys(st.panels);
export const shown = (st) => ids(st).filter((id) => SHOWN.includes(st.panels[id].s));
export const minimised = (st) => ids(st).filter((id) => st.panels[id].s === 'min');
/** Panels that are on the screen or in the strip as minimised (not closed, not waiting to be opened). */
export const live = (st) => ids(st).filter((id) => !['hidden', 'closed'].includes(st.panels[id].s));
export const isEmpty = (st) => live(st).length === 0;
/** What Esc does: collapse the expanded panel, otherwise close everything. */
export const escapeAction = (st) => (st.expanded ? 'collapse' : 'close-all');
/** The strip chip state of a panel: lit (on screen), dim (minimised) or outline (closed or not opened yet). */
export const chipState = (st, id) => ({ appearing: 'on', open: 'on', expanded: 'on', min: 'dim' }[st.panels[id].s] || 'off');

/** Which panels exist for a report and which of them open first. windows and plan come from windowSet(). */
const CHART_ORDER = ['growth', 'price'];
export function panelSet(windows, plan) {
  const has = (id) => !!windows[id];
  const out = [];
  if (has('summary') || has('findings')) out.push('summary');
  if (has('video')) out.push('video');
  if (has('preview')) out.push('preview');
  const chart = CHART_ORDER.find(has) || null;
  if (chart) out.push(chart);
  const first = out.slice();
  for (const id of ['findings', 'sources', 'recommendation', ...CHART_ORDER.filter((c) => c !== chart && has(c))]) if (has(id)) out.push(id);
  if (plan && plan.conflict) out.push('conflicts');
  return { all: out, first, extras: out.filter((id) => !first.includes(id)), chart };
}
