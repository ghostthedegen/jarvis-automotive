import test from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../src/fcontroller.js';
import { closeEnd, openEnd } from '../src/ftimeline.js';

const FIRST = ['summary', 'video', 'preview', 'growth'];
const IDS = [...FIRST, 'findings', 'sources'];

function make(extra = {}) {
  let now = 0;
  let next = 1;
  const timers = new Map();
  const clock = { now: () => now, setTimeout: (f, ms) => { const id = next++; timers.set(id, { f, at: now + ms }); return id; }, clearTimeout: (id) => timers.delete(id) };
  const log = [];
  const view = { render: (scene, ex) => log.push({ phase: scene.phase, cards: scene.cards, state: ex.state }), tick() {}, dispose: () => log.push('dispose') };
  const c = createController({ view, clock, motion: 'full', first: FIRST, ids: IDS, pick: () => 'bc', ...extra });
  const advance = (ms) => {
    const end = now + ms;
    for (;;) {
      const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      now = Math.max(now, due[1].at); timers.delete(due[0]); due[1].f();
    }
    now = end;
  };
  return { c, advance, log, timers };
}
const open = (m) => { m.c.go('ready'); m.c.present(); m.advance(openEnd('full', 4) + 50); };

test('the flow: before -> progress -> ready -> opening -> panels -> closing -> after, and no timer is left', () => {
  const m = make();
  assert.equal(m.c.state, 'before');
  m.c.start();
  assert.equal(m.c.state, 'progress');
  m.advance(10001);
  assert.equal(m.c.state, 'ready');
  m.c.present();
  assert.equal(m.c.state, 'opening');
  m.advance(openEnd('full', 4) + 50);
  assert.equal(m.c.state, 'panels');
  assert.deepEqual(FIRST.map((id) => m.c.scene.pm.panels[id].s), ['open', 'open', 'open', 'open']);
  m.c.closeAll();
  assert.equal(m.c.state, 'closing');
  m.advance(closeEnd('full', 6) + 50);
  assert.equal(m.c.state, 'after');
  assert.equal(m.c.scene.phase, 'closed');
  assert.ok(m.log.includes('dispose'));
  assert.equal(m.c.stats().activeTimers, 0);
  assert.equal(m.timers.size, 0);
});

test('panels appear one at a time during opening', () => {
  const m = make();
  m.c.go('ready');
  m.c.present();
  const seen = [];
  for (let t = 0; t < 1600; t += 20) { m.advance(20); seen.push(FIRST.filter((id) => m.c.scene.pm.panels[id].s !== 'hidden').length); }
  assert.deepEqual([...new Set(seen)].filter((n) => n > 0), [1, 2, 3, 4]);
  assert.ok(seen.every((n, i) => i === 0 || n >= seen[i - 1] && n - seen[i - 1] <= 1));
});

test('the ready card can be dismissed or cancelled; Esc on the ready card dismisses it', () => {
  const m = make();
  m.c.start(); m.c.cancelResearch();
  assert.equal(m.c.state, 'before');
  m.c.go('ready');
  assert.equal(m.c.escape(), 'card');
  assert.equal(m.c.state, 'before');
  assert.equal(m.c.escape(), '');
});

test('panel actions: minimise, restore, close, expand, collapse, move, front', () => {
  const m = make();
  open(m);
  assert.ok(m.c.minimise('video'));
  assert.equal(m.c.scene.pm.panels.video.s, 'min');
  assert.ok(m.c.restore('video'));
  assert.ok(m.c.expand('summary'));
  assert.equal(m.c.scene.pm.expanded, 'summary');
  assert.ok(m.c.toggleExpand('summary'));
  assert.equal(m.c.scene.pm.expanded, null);
  assert.ok(m.c.move('preview', { dx: 5, dy: 6 }));
  assert.deepEqual(m.c.scene.pm.panels.preview.off, { dx: 5, dy: 6 });
  assert.ok(m.c.closePanel('growth'));
  assert.equal(m.c.scene.pm.panels.growth.s, 'closed');
  assert.equal(m.c.minimise('nope'), false);
  assert.equal(m.c.state, 'panels');
});

test('strip chips: open an extra (it settles after its animation), restore a minimised one, reopen a closed one, bring an open one forward', () => {
  const m = make();
  open(m);
  assert.ok(m.c.openPanel('findings'));
  assert.deepEqual([m.c.scene.pm.panels.findings.s, m.c.scene.pm.panels.findings.slot], ['appearing', 'bc']);
  assert.equal(m.c.stats().pendingCues, 1);
  m.advance(300);
  assert.equal(m.c.scene.pm.panels.findings.s, 'open');
  m.c.minimise('video');
  assert.ok(m.c.openPanel('video'));
  assert.equal(m.c.scene.pm.panels.video.s, 'open');
  m.c.closePanel('summary');
  assert.ok(m.c.openPanel('summary'));
  assert.equal(m.c.scene.pm.panels.summary.s, 'appearing');
  m.advance(300);
  const z = m.c.scene.pm.panels.preview.z;
  assert.ok(m.c.openPanel('preview'));
  assert.ok(m.c.scene.pm.panels.preview.z > z);
  assert.equal(m.c.openPanel('nope'), false);
});

test('panel actions do nothing outside the panels state', () => {
  const m = make();
  assert.equal(m.c.openPanel('findings'), false);
  assert.equal(m.c.expand('summary'), false);
  m.c.closeAll();
  assert.equal(m.c.state, 'before');
});

test('Esc order: expanded -> collapse; then close all; a second Esc while closing does nothing', () => {
  const m = make();
  open(m);
  m.c.expand('video');
  assert.equal(m.c.escape(), 'collapse');
  assert.equal(m.c.scene.pm.expanded, null);
  assert.equal(m.c.state, 'panels');
  assert.equal(m.c.escape(), 'close-all');
  assert.equal(m.c.state, 'closing');
  assert.equal(m.c.escape(), '');
});

test('closing while an extra is still appearing leaves nothing behind', () => {
  const m = make();
  open(m);
  m.c.openPanel('sources');
  m.c.closeAll();
  m.advance(closeEnd('full', 6) + 50);
  assert.equal(m.c.state, 'after');
  assert.equal(m.c.stats().pendingCues, 0);
  assert.equal(m.timers.size, 0);
});

test('closing during the stagger preserves the current scene and cancels future openings', () => {
  const m = make();
  m.c.go('ready'); m.c.present(); m.advance(125);
  const before = m.c.scene.pm;
  m.c.closeAll();
  assert.equal(m.c.scene.phase, 'closing');
  assert.equal(m.c.scene.pm, before);
  assert.deepEqual(FIRST.map((id) => m.c.scene.pm.panels[id].s), ['appearing', 'appearing', 'hidden', 'hidden']);
  m.advance(closeEnd('full', IDS.length) + 50);
  assert.equal(m.c.state, 'after');
  assert.equal(m.c.stats().pendingCues, 0);
  assert.equal(m.timers.size, 0);
});

test('frozen deep links render once and start no timer; preset links reach the panels state', () => {
  for (const [state, check] of [['panels', (s) => s.phase === 'open'], ['expanded', (s) => s.pm.expanded === 'summary'], ['moved', (s) => !!s.pm.panels.summary.off], ['minimised', (s) => s.pm.panels.video.s === 'min'], ['strip-extras', (s) => s.pm.panels.findings.s === 'open'], ['video', (s) => !!s.video], ['closing', (s) => s.phase === 'closing']]) {
    const m = make();
    m.c.go(state, { freeze: true, t: state === 'video' ? 2400 : state === 'closing' ? 70 : 'end', win: state === 'strip-extras' ? 'findings' : null });
    assert.ok(check(m.c.scene), state);
    assert.equal(m.c.stats().activeTimers, 0, state);
    assert.equal(m.c.state, state === 'closing' ? 'closing' : 'panels');
  }
});

test('dispose releases every listener and timer', () => {
  const m = make();
  let on = 0;
  const target = { addEventListener: () => { on += 1; }, removeEventListener: () => { on -= 1; } };
  m.c.register(target, 'click', () => {});
  m.c.register(target, 'keydown', () => {});
  assert.equal(on, 2);
  m.c.start();
  m.c.dispose();
  assert.equal(on, 0);
  assert.equal(m.c.stats().activeTimers, 0);
});

test('?auto=1 presents by itself after the ready card', () => {
  const m = make({ auto: true });
  m.c.start();
  m.advance(10001);
  assert.equal(m.c.state, 'ready');
  m.advance(1600);
  assert.ok(['opening', 'panels'].includes(m.c.state));
});

test('only newly opened panels appear: re-renders, paging, expand, move, focus and data updates never start an appear', () => {
  const m = make();
  open(m);
  const snap = () => JSON.stringify(Object.fromEntries(Object.entries(m.c.scene.pm.panels).map(([k, v]) => [k, v.s])));
  const before = snap();
  assert.ok(!before.includes('appearing'));
  assert.equal(m.c.stats().pendingCues, 0);
  m.c.go('panels'); // a re-render of the settled scene
  m.c.expand('summary'); m.c.collapse(); m.c.move('video', { dx: 3, dy: 4 }); m.c.front('preview'); m.c.toggleExpand('growth'); m.c.toggleExpand('growth');
  assert.ok(!snap().includes('appearing'));
  assert.equal(m.c.stats().pendingCues, 0);
  assert.equal(m.c.openPanel('summary'), true); // an open panel is only brought forward
  assert.ok(!snap().includes('appearing'));
  assert.equal(m.c.stats().pendingCues, 0);
  assert.equal(m.c.openPanel('findings'), true); // only the newly opened one appears, and it settles on the controller clock
  assert.equal(m.c.scene.pm.panels.findings.s, 'appearing');
  assert.ok(Object.entries(m.c.scene.pm.panels).filter(([, v]) => v.s === 'appearing').length === 1);
  m.advance(250);
  assert.equal(m.c.scene.pm.panels.findings.s, 'open');
  assert.equal(m.c.stats().pendingCues, 0);
  m.c.closePanel('findings');
  assert.equal(m.c.scene.pm.panels.findings.s, 'closed');
  m.c.openPanel('findings'); // reopening appears again
  assert.equal(m.c.scene.pm.panels.findings.s, 'appearing');
  m.advance(250);
  assert.equal(m.timers.size, 0);
});

test('after(): a callback on the controller clock that can be cancelled and leaves no timer behind', () => {
  const m = make();
  open(m);
  const hits = [];
  m.c.after(() => hits.push('a'), 1000);
  const off = m.c.after(() => hits.push('b'), 500);
  assert.equal(m.c.stats().pendingCues, 2);
  off();
  m.advance(499);
  assert.deepEqual(hits, []);
  m.advance(600);
  assert.deepEqual(hits, ['a']);
  assert.equal(m.c.stats().pendingCues, 0);
  assert.equal(m.timers.size, 0);
});
