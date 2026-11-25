import test from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../src/controller.js';
import { ENTRY_ORDER, WALK_ORDER } from '../src/wall.js';

function fakeClock() {
  let t = 0; let id = 0; let setCalls = 0;
  const pending = new Map();
  return {
    now: () => t, get setCalls() { return setCalls; }, get pending() { return pending.size; },
    setTimeout: (fn, ms) => { setCalls += 1; const i = ++id; pending.set(i, { fn, at: t + ms }); return i; },
    clearTimeout: (i) => pending.delete(i),
    advance(ms) {
      const end = t + ms;
      for (;;) {
        const next = [...pending.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        pending.delete(next[0]); t = Math.max(t, next[1].at); next[1].fn();
      }
      t = end;
    },
  };
}
const fakeView = () => ({ last: null, log: [], disposed: 0, render(s, m) { this.last = { s, m }; this.log.push(s.phase); }, tick() {}, dispose() { this.disposed += 1; } });
const make = (extra = {}) => { const clock = fakeClock(); const view = fakeView(); const c = createController({ view, clock, ids: ENTRY_ORDER, walkIds: WALK_ORDER, ...extra }); return { clock, view, c }; };
const toReady = (c, clock) => { c.start(); clock.advance(10000); };
const toWindows = (c, clock) => { toReady(c, clock); c.present(); clock.advance(1800); };

test('the whole flow: before, progress, ready, opening, windows, closing, after, with at most one timer pending', () => {
  const { c, clock, view } = make();
  assert.equal(c.state, 'before');
  c.start();
  assert.equal(c.state, 'progress'); assert.equal(c.scene.cards, 'progress');
  clock.advance(9000); assert.equal(c.state, 'progress'); assert.ok(clock.pending <= 1);
  clock.advance(1100); assert.equal(c.state, 'ready'); assert.equal(c.scene.cards, 'ready');
  c.present(); assert.equal(c.state, 'opening'); assert.equal(c.scene.phase, 'opening'); assert.equal(c.scene.flurry, true);
  clock.advance(200); assert.equal(c.scene.cards, 'none');
  clock.advance(300); assert.equal(c.scene.flurry, false, 'the flurry is removed at 420 ms');
  clock.advance(1300); assert.equal(c.state, 'windows'); assert.equal(c.scene.phase, 'open');
  c.closeAll(); assert.equal(c.state, 'closing');
  clock.advance(800); assert.equal(c.state, 'after'); assert.equal(c.scene.phase, 'closed');
  assert.equal(view.disposed, 1);
  assert.equal(clock.pending, 0); assert.equal(c.stats().activeTimers, 0); assert.equal(c.stats().pendingCues, 0);
});

test('entry settles at 1700 ms (full) and 620 ms (reduced); exit disposes at 760 and 300; zero timers afterwards', () => {
  for (const [motion, open, close] of [['full', 1700, 760], ['reduce', 620, 300]]) {
    const { c, clock } = make({ motion });
    toReady(c, clock); c.present();
    clock.advance(open - 1); assert.equal(c.state, 'opening', motion);
    clock.advance(1); assert.equal(c.state, 'windows', motion);
    c.closeAll(); clock.advance(close - 1); assert.equal(c.state, 'closing', motion);
    clock.advance(1); assert.equal(c.state, 'after', motion); assert.equal(clock.pending, 0, motion);
  }
});

test('double Present and double Close All are ignored; dispose is idempotent', () => {
  const { c, clock, view } = make();
  toReady(c, clock);
  c.present(); c.present(); c.present();
  assert.equal(c.state, 'opening');
  clock.advance(1800);
  c.closeAll(); c.closeAll(); c.closeAll();
  clock.advance(800);
  assert.equal(c.state, 'after'); assert.equal(view.disposed, 1);
  c.closeAll(); assert.equal(c.state, 'after');
  c.dispose(); c.dispose();
});

test('Esc priority: leave maximise, then the walkthrough, then close all; Esc on the ready card dismisses it', () => {
  const { c, clock } = make();
  toWindows(c, clock);
  c.maximise('price');
  assert.equal(c.scene.wm.max, 'price');
  assert.equal(c.escape(), 'unmaximise'); assert.equal(c.scene.wm.max, null); assert.equal(c.state, 'windows');
  c.walkStart(); assert.ok(c.scene.walk);
  assert.equal(c.escape(), 'walk-exit'); assert.equal(c.scene.walk, null); assert.equal(c.state, 'windows');
  assert.equal(c.escape(), 'close-all'); assert.equal(c.state, 'closing');
  const r = make(); toReady(r.c, r.clock);
  assert.equal(r.c.escape(), 'card'); assert.equal(r.c.state, 'before');
});

test('window operations through the controller: minimise, restore, close; the last close ends the presentation', () => {
  const { c, clock } = make();
  toWindows(c, clock);
  c.minimise('report'); assert.equal(c.scene.wm.wins.report, 'min');
  c.restore('report'); assert.equal(c.scene.wm.wins.report, 'open');
  c.closeWin('growth'); assert.equal(c.scene.wm.wins.growth, 'closed');
  c.arrange(); assert.equal(c.scene.wm.wins.growth, 'open');
  for (const id of ENTRY_ORDER) c.closeWin(id);
  assert.equal(c.state, 'closing');
});

test('walk: dwell advances, pause removes the cue, next and previous work, the last step ends the walk; closed windows are skipped and minimised ones restored', () => {
  const { c, clock } = make();
  toWindows(c, clock);
  c.closeWin('growth'); c.minimise('video');
  c.walkStart();
  assert.deepEqual(c.scene.walk.ids, WALK_ORDER.filter((id) => id !== 'growth'));
  assert.equal(c.scene.walk.step, 0);
  clock.advance(4200); assert.equal(c.scene.walk.step, 1);
  c.walkPause(); assert.equal(c.scene.walk.paused, true); assert.equal(c.stats().pendingCues, 0);
  clock.advance(20000); assert.equal(c.scene.walk.step, 1);
  c.walkPause(); c.walkNext(); c.walkNext(); c.walkNext();
  assert.equal(c.scene.walk.ids[c.scene.walk.step], 'video'); assert.equal(c.scene.wm.wins.video, 'open', 'a minimised window is restored when its step arrives');
  c.walkPrev(); assert.equal(c.scene.walk.step, 3);
  for (let i = 0; i < 20; i++) c.walkNext();
  assert.equal(c.scene.walk, null); assert.equal(c.state, 'windows');
});

test('maximise during a walk ends the walk; the walk cannot start while maximised', () => {
  const { c, clock } = make();
  toWindows(c, clock);
  c.maximise('sources'); c.walkStart(); assert.equal(c.scene.walk, null);
  c.unmaximise(); c.walkStart(); assert.ok(c.scene.walk);
  c.maximise('price'); assert.equal(c.scene.walk, null); assert.equal(c.scene.wm.max, 'price');
});

test('Not now and Cancel return to the unchanged screen; nothing else is scheduled', () => {
  const { c, clock } = make();
  c.start(); c.cancelResearch(); assert.equal(c.state, 'before'); assert.equal(c.scene.cards, 'none'); assert.equal(clock.pending, 0);
  toReady(c, clock); c.dismissCard(); assert.equal(c.state, 'before'); assert.equal(clock.pending, 0);
});

test('frozen snapshots set the scene directly and schedule nothing; sources, walk, video and max are scene presets of windows', () => {
  const { c, clock } = make();
  c.go('windows', { freeze: true });
  assert.equal(clock.pending, 0); assert.equal(c.scene.phase, 'open');
  c.go('sources', { freeze: true }); assert.equal(c.state, 'windows'); assert.equal(c.scene.wm.max, 'sources');
  c.go('walk', { freeze: true, step: 2 }); assert.equal(c.scene.walk.ids[c.scene.walk.step], 'summary');
  c.go('video', { freeze: true, t: 2400 }); assert.deepEqual(c.scene.video, { playing: true, t: 2400 });
  c.go('max', { freeze: true, win: 'growth' }); assert.equal(c.scene.wm.max, 'growth');
  c.go('closing', { freeze: true, t: 320 }); assert.equal(c.scene.phase, 'closing');
  assert.equal(clock.pending, 0); assert.equal(clock.setCalls, 0);
});

test('auto flow plays progress, ready, present, walk, maximise, close', () => {
  const { c, clock } = make({ auto: true });
  c.start();
  clock.advance(10000 + 1500 + 1800 + 800);
  assert.ok(c.scene.walk, 'the auto flow walks');
  clock.advance(4200 * 9);
  assert.equal(c.scene.walk, null);
  clock.advance(700); assert.equal(c.scene.wm.max, 'price');
  clock.advance(1900 + 800); assert.equal(c.state, 'after'); assert.equal(clock.pending, 0);
});

test('dispose cancels the timer and drops listeners', () => {
  const { c, clock } = make();
  const target = { added: 0, removed: 0, addEventListener() { this.added += 1; }, removeEventListener() { this.removed += 1; } };
  c.register(target, 'x', () => {}); c.start();
  assert.equal(c.stats().listeners, 1);
  c.dispose();
  assert.equal(target.removed, 1); assert.equal(clock.pending, 0); assert.equal(c.stats().activeTimers, 0);
});
