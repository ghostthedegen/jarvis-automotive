// Pure window-state reducer. wins: {id: 'open' | 'min' | 'closed'}; max: id | null. No DOM. Invalid or repeated actions return the same state.
export const initial = (ids) => ({ wins: Object.fromEntries(ids.map((id) => [id, 'open'])), max: null });
const set = (st, id, s, max = st.max) => ({ wins: { ...st.wins, [id]: s }, max });
const known = (st, id) => Object.prototype.hasOwnProperty.call(st.wins, id);

export function reduce(st, action) {
  const { type, id } = action;
  switch (type) {
    case 'minimise': return known(st, id) && st.wins[id] === 'open' && st.max !== id ? set(st, id, 'min') : st;
    case 'restore': return known(st, id) && st.wins[id] === 'min' ? set(st, id, 'open') : st;
    case 'maximise': return known(st, id) && st.wins[id] !== 'closed' && st.max !== id ? { wins: { ...st.wins, [id]: 'open' }, max: id } : st;
    case 'unmaximise': return st.max ? { ...st, max: null } : st;
    case 'close': return known(st, id) && st.wins[id] !== 'closed' ? set(st, id, 'closed', st.max === id ? null : st.max) : st;
    case 'arrange': return { wins: Object.fromEntries(Object.keys(st.wins).map((k) => [k, 'open'])), max: null };
    default: return st;
  }
}

export const live = (st) => Object.keys(st.wins).filter((id) => st.wins[id] !== 'closed');
export const shown = (st) => Object.keys(st.wins).filter((id) => st.wins[id] === 'open');
export const minimised = (st) => Object.keys(st.wins).filter((id) => st.wins[id] === 'min');
export const isEmpty = (st) => live(st).length === 0;

/** What Esc does, in priority order: leave maximise, leave the walkthrough, close everything. */
export const escapeAction = (st, walking) => (st.max ? 'unmaximise' : walking ? 'walk-exit' : 'close-all');
