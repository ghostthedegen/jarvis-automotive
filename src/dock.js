// Navigation dock edge reveal, a port of the real JARVIS rule (src/revealStore.ts, Shell.tsx useDockReveal):
// the dock is hidden on the bare screen, comes out when the pointer is within EDGE_PX of any edge or on the first Tab,
// and goes again NAV_LINGER_MS after pointer and focus have left it. The logic is a pure step function; createDock wires it
// to the controller clock (no interval, no animation frame) and to the register() that releases listeners on dispose.
export const EDGE_PX = 18;
export const NAV_LINGER_MS = 2600;

export const atEdge = (x, y, w, h, edge = EDGE_PX) => x <= edge || y <= edge || x >= w - edge || y >= h - edge;
export const initialDock = () => ({ shown: false, until: null });

/** Does this Tab bring the dock out and into focus? Only on the bare screen, never while the presentation traps Tab. */
export const tabReveals = (st, ev) => !ev.trapped && !st.shown && ev.bare;

/**
 * One step. Events: { type: 'pointer', x, y, w, h, now } | { type: 'tab', now, trapped, bare } | { type: 'tick', now, holding }.
 * Returns the next state ({ shown, until }); the same object when nothing changes.
 */
export function dockStep(st, ev) {
  const stay = (now) => ({ shown: true, until: now + NAV_LINGER_MS });
  switch (ev.type) {
    case 'pointer': return atEdge(ev.x, ev.y, ev.w, ev.h) ? stay(ev.now) : st;
    case 'tab':
      if (ev.trapped) return st;
      if (st.shown) return stay(ev.now);
      return ev.bare ? stay(ev.now) : st;
    case 'tick':
      if (!st.shown || ev.now < st.until) return st;
      return ev.holding ? stay(ev.now) : initialDock();
    default: return st;
  }
}

/** Wire the dock element to the step function. Returns { state, dispose }; null when there is no dock element. */
export function createDock({ el, clock, register, win = globalThis, doc = globalThis.document, isTrapped = () => false }) {
  if (!el) return null;
  let st = initialDock();
  let timer = null;
  const stop = () => { if (timer !== null) { clock.clearTimeout(timer); timer = null; } };
  const paint = () => {
    el.dataset.shown = st.shown ? '1' : '0';
    el.toggleAttribute('inert', !st.shown);
    el.setAttribute('aria-hidden', st.shown ? 'false' : 'true');
  };
  const fire = () => { timer = null; apply(dockStep(st, { type: 'tick', now: clock.now(), holding: el.matches(':hover, :focus-within') })); };
  function apply(next) {
    if (next === st) return;
    st = next;
    paint();
    stop();
    if (st.shown) timer = clock.setTimeout(fire, Math.max(0, st.until - clock.now()));
  }
  const offs = [
    register(win, 'pointermove', (e) => apply(dockStep(st, { type: 'pointer', x: e.clientX, y: e.clientY, w: win.innerWidth, h: win.innerHeight, now: clock.now() }))),
    register(doc, 'keydown', (e) => {
      if (e.key !== 'Tab' || e.ctrlKey || e.metaKey || e.altKey) return;
      const bare = !e.target || e.target === doc.body || e.target === doc.documentElement;
      const ev = { type: 'tab', now: clock.now(), trapped: isTrapped(), bare };
      const reveal = tabReveals(st, ev);
      apply(dockStep(st, ev));
      if (reveal) { e.preventDefault(); const first = el.querySelector('.m-dk'); if (first) first.focus(); }
    }),
  ];
  return { get state() { return st; }, dispose() { stop(); offs.forEach((off) => off()); } };
}
