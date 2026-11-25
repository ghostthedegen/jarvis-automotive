// One clock, one cue runner, one state machine for the floating panels. No other timer exists in the app.
// Replay: the flow has no way back from `after` to `ready` (no new UI by design); reload `?state=ready` to present again.
// States: before, progress, ready, opening, panels, closing, after. Panel state lives in scene.pm (pure pm.js); the preset deep links
// (expanded, moved, minimised, strip-extras, video) are scenes of the panels state.
import { escapeAction, reduce as pmReduce } from './pm.js';
import { RESEARCH_DISPLAY_MS, RESEARCH_SPEED } from './timeline.js';
import { PANEL_DUR, freshScene, openTable, reduce, sceneAt, transition } from './ftimeline.js';

const TICK_MS = 250;
export const PRESETS = ['expanded', 'moved', 'minimised', 'strip-extras', 'video'];

export function createController({ view, clock, motion = 'full', first = [], ids = first, auto = false, pick = () => 'ml' }) {
  let scene = freshScene(ids);
  let state = 'before';
  let timer = null;
  let cues = [];
  let origin = 0;
  const listeners = new Set();
  const watchers = new Set();
  const opts = (extra = {}) => ({ motion, first, ids, auto, pick, ...extra });
  const dur = () => (motion === 'reduce' ? openTable('reduce').dur : PANEL_DUR);

  const researchT = () => (state === 'progress' ? Math.min(RESEARCH_DISPLAY_MS, (clock.now() - origin) * RESEARCH_SPEED) : 0);
  const render = (extra = {}) => { view.render(scene, { state, researchT: researchT(), ...extra }); watchers.forEach((fn) => fn(state)); };
  const cancel = () => { cues = []; if (timer !== null) { clock.clearTimeout(timer); timer = null; } };

  function arm() {
    if (timer !== null) { clock.clearTimeout(timer); timer = null; }
    const now = clock.now();
    let due = cues.length ? cues[0].abs : Infinity;
    if (state === 'progress') due = Math.min(due, now + TICK_MS);
    if (due !== Infinity) timer = clock.setTimeout(pump, Math.max(0, due - now));
  }

  function apply(cue) {
    if (cue.run) { cue.run(); return; }
    if (cue.patch || cue.action || cue.effect) scene = reduce(scene, cue);
    if (cue.effect === 'dispose') view.dispose?.();
    if (cue.next) go(cue.next); else render();
  }

  function pump() {
    timer = null;
    const now = clock.now();
    while (cues.length && cues[0].abs <= now) apply(cues.shift());
    if (state === 'progress') view.tick?.({ t: researchT() });
    arm();
  }

  function schedule(list) {
    origin = clock.now();
    cues = list.map((c) => ({ ...c, abs: origin + c.at }));
  }
  /** Add cues to the running list (a panel that settles while others are still due). */
  function later(list) {
    const now = clock.now();
    cues = [...cues, ...list.map((c) => ({ ...c, abs: now + c.at }))].sort((a, b) => a.abs - b.abs);
    arm();
  }

  function go(next, { freeze = false, t = 'end', page = 1, win = null } = {}) {
    cancel();
    const prev = state;
    const preset = PRESETS.includes(next);
    state = preset ? 'panels' : next;
    if (freeze || preset) {
      scene = sceneAt(next, freeze ? t : 'end', opts({ win }));
      render({ t, page, frozen: freeze, researchT: next === 'progress' ? (t === 'end' ? RESEARCH_DISPLAY_MS : t) : 0 });
      return;
    }
    if (next === 'panels' || next === 'closing') scene = scene.phase === 'open' || (next === 'closing' && prev === 'opening') ? scene : sceneAt('panels', 'end', opts());
    else if (!(next === 'ready' && prev === 'progress') && !(next === 'opening' && prev === 'ready')) scene = sceneAt(next, 0, opts());
    render({ page });
    schedule(transition(next, opts()));
    pump();
  }

  const inPanels = () => state === 'panels';
  function act(action) {
    if (!inPanels()) return false;
    const next = pmReduce(scene.pm, action);
    if (next === scene.pm) return false;
    scene = { ...scene, pm: next };
    render();
    return true;
  }

  /** Show a hidden or closed panel in the first free slot; it settles after its appear animation. */
  function reveal(id) {
    const slot = pick(scene.pm, id);
    if (!act({ type: 'show', id, slot })) return false;
    later([{ id: `settle-${id}`, at: dur(), action: { type: 'settle', id } }]);
    return true;
  }

  let seq = 0;
  /** A one-shot callback on the controller clock (the embedded players' load timeout and handshake). Returns its canceller. */
  function after(fn, ms) {
    const id = `after-${++seq}`;
    later([{ id, at: ms, run: fn }]);
    return () => { cues = cues.filter((c) => c.id !== id); arm(); };
  }

  const api = {
    after,
    get state() { return state; },
    get scene() { return scene; },
    go,
    start: () => { if (state === 'before') go('progress'); },
    cancelResearch: () => { if (state === 'progress') go('before'); },
    present: () => { if (state === 'ready') go('opening'); },
    dismissCard: () => { if (state === 'ready') go('before'); },
    minimise: (id) => act({ type: 'minimise', id }),
    restore: (id) => act({ type: 'restore', id }),
    closePanel: (id) => act({ type: 'close', id }),
    expand: (id) => act({ type: 'expand', id }),
    collapse: () => act({ type: 'collapse' }),
    toggleExpand: (id) => (scene.pm.expanded === id ? api.collapse() : api.expand(id)),
    move: (id, off) => act({ type: 'move', id, off }),
    front: (id) => act({ type: 'front', id }),
    /** A strip chip: open what is hidden or closed, restore what is minimised, bring forward what is open. */
    openPanel(id) {
      const p = scene.pm.panels[id];
      if (!inPanels() || !p) return false;
      if (p.s === 'hidden' || p.s === 'closed') return reveal(id);
      if (p.s === 'min') return api.restore(id);
      return api.front(id);
    },
    /** CLOSE ALL and Esc: a second call while closing is ignored. */
    closeAll: () => { if (inPanels() || state === 'opening') go('closing'); },
    /** Esc: collapse the expanded panel, then close everything (or dismiss the ready card). Returns what it did. */
    escape() {
      if (state === 'ready') { api.dismissCard(); return 'card'; }
      if (!inPanels()) return '';
      const a = escapeAction(scene.pm);
      if (a === 'collapse') api.collapse(); else api.closeAll();
      return a;
    },
    watch(fn) { watchers.add(fn); return () => watchers.delete(fn); },
    register(target, type, fn, o) {
      target.addEventListener(type, fn, o);
      const rec = { target, type, fn, o };
      listeners.add(rec);
      return () => { target.removeEventListener(type, fn, o); listeners.delete(rec); };
    },
    stats: () => ({ activeTimers: timer === null ? 0 : 1, listeners: listeners.size, pendingCues: cues.length }),
    dispose() {
      cancel();
      for (const l of listeners) l.target.removeEventListener(l.type, l.fn, l.o);
      listeners.clear();
      watchers.clear();
    },
  };
  return api;
}
