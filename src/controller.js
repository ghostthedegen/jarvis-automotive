// One clock, one cue runner, one state machine. No other timer exists in the app.
// States: before, progress, ready, opening, windows, closing, after. Window state lives in scene.wm (pure wm.js).
import { escapeAction, isEmpty, live, reduce as wmReduce } from './wm.js';
import { RESEARCH_DISPLAY_MS, RESEARCH_SPEED, WALK_DWELL_MS, freshScene, reduce, sceneAt, transition } from './timeline.js';

const TICK_MS = 250;

export function createController({ view, clock, motion = 'full', ids = [], walkIds = [], auto = false }) {
  let scene = freshScene(ids);
  let state = 'before';
  let timer = null;
  let cues = [];
  let origin = 0;
  const listeners = new Set();
  const watchers = new Set();
  const opts = () => ({ motion, auto, ids, walkIds });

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
    if (cue.id === 'walk-dwell') { if (scene.walk && !scene.walk.paused) walkTo(scene.walk.step + 1); return; }
    if (cue.id === 'auto-walk') { api.walkStart(); return; }
    if (cue.id === 'auto-max') { act({ type: 'maximise', id: 'price' }); later([{ id: 'auto-close', at: 1800, next: 'closing' }]); return; }
    if (cue.patch || cue.effect) scene = reduce(scene, cue);
    if (cue.effect === 'dispose') view.dispose?.();
    if (cue.next) go(cue.next);
    else render();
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
  const later = (list) => { schedule(list); arm(); };

  function go(next, { freeze = false, t = 'end', step = 1, page = 1, win = 'price' } = {}) {
    cancel();
    const prev = state;
    const preset = ['sources', 'walk', 'video', 'max'].includes(next); // scene presets of the windows state
    state = preset ? 'windows' : next;
    if (freeze) {
      scene = sceneAt(next, t, { ...opts(), step, win });
      render({ t, page, frozen: true, researchT: next === 'progress' ? (t === 'end' ? RESEARCH_DISPLAY_MS : t) : 0 });
      return;
    }
    if (preset) { go('windows'); return; }
    if (next === 'windows') scene = scene.phase === 'open' ? scene : sceneAt('windows', 'end', opts());
    else if (next === 'closing') scene = scene.phase === 'open' ? scene : sceneAt('windows', 'end', opts());
    else if (!(next === 'ready' && prev === 'progress') && !(next === 'opening' && prev === 'ready')) scene = sceneAt(next, 0, opts());
    render({ page });
    schedule(transition(next, opts()));
    pump();
  }

  const inWindows = () => state === 'windows';
  const rerender = () => render();

  function act(action) {
    if (!inWindows()) return;
    const next = wmReduce(scene.wm, action);
    if (next === scene.wm) return;
    if (scene.walk && action.type !== 'restore') { cancel(); scene = { ...scene, walk: null }; }
    scene = { ...scene, wm: next };
    if (isEmpty(next)) { api.closeAll(); return; }
    rerender();
  }

  function walkTo(i) {
    const w = scene.walk ? scene.walk.ids : walkIds.filter((id) => scene.wm.wins[id] && scene.wm.wins[id] !== 'closed');
    if (i < 0 || i >= w.length) { exitWalk(); return; }
    cancel();
    const wm = scene.wm.wins[w[i]] === 'min' ? wmReduce(scene.wm, { type: 'restore', id: w[i] }) : scene.wm;
    scene = { ...scene, wm, walk: { step: i, paused: false, ids: w } };
    render();
    later([{ id: 'walk-dwell', at: WALK_DWELL_MS }]);
  }

  function exitWalk() {
    cancel();
    scene = { ...scene, walk: null };
    render();
    if (auto) later([{ id: 'auto-max', at: 600 }]);
  }

  const api = {
    get state() { return state; },
    get scene() { return scene; },
    go,
    start: () => { if (state === 'before') go('progress'); },
    cancelResearch: () => { if (state === 'progress') go('before'); },
    present: () => { if (state === 'ready') go('opening'); },
    dismissCard: () => { if (state === 'ready') go('before'); },
    minimise: (id) => act({ type: 'minimise', id }),
    restore: (id) => act({ type: 'restore', id }),
    maximise: (id) => act({ type: 'maximise', id }),
    unmaximise: () => act({ type: 'unmaximise' }),
    closeWin: (id) => act({ type: 'close', id }),
    arrange: () => { if (inWindows()) { cancel(); scene = { ...scene, walk: null, wm: wmReduce(scene.wm, { type: 'arrange' }) }; render({ arrange: true }); } },
    /** CLOSE ALL and Esc: a second call while closing is ignored. */
    closeAll: () => { if (inWindows() || state === 'opening') go('closing'); },
    walkStart: () => { if (inWindows() && !scene.walk && !scene.wm.max && walkIds.some((id) => scene.wm.wins[id] && scene.wm.wins[id] !== 'closed')) walkTo(0); },
    toggleWalk: () => { if (scene && scene.walk) exitWalk(); else api.walkStart(); },
    walkNext: () => { if (scene.walk) walkTo(scene.walk.step + 1); },
    walkPrev: () => { if (scene.walk) walkTo(Math.max(0, scene.walk.step - 1)); },
    walkExit: () => { if (scene.walk) exitWalk(); },
    walkPause: () => {
      if (!scene.walk) return;
      const paused = !scene.walk.paused;
      cancel();
      scene = { ...scene, walk: { ...scene.walk, paused } };
      render();
      if (!paused) later([{ id: 'walk-dwell', at: WALK_DWELL_MS }]);
    },
    /** Esc: leave maximise, then the walkthrough, then close everything (or dismiss the ready card). Returns what it did. */
    escape: () => {
      if (state === 'ready') { api.dismissCard(); return 'card'; }
      if (!inWindows()) return '';
      const a = escapeAction(scene.wm, !!scene.walk);
      if (a === 'unmaximise') api.unmaximise(); else if (a === 'walk-exit') api.walkExit(); else api.closeAll();
      return a;
    },
    liveWindows: () => live(scene.wm),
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
