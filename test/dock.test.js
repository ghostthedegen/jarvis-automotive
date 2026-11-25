import test from 'node:test';
import assert from 'node:assert/strict';
import { EDGE_PX, NAV_LINGER_MS, atEdge, createDock, dockStep, initialDock, tabReveals } from '../src/dock.js';

test('the constants match the real JARVIS (EDGE_PX 18, NAV_LINGER_MS 2600)', () => {
  assert.equal(EDGE_PX, 18);
  assert.equal(NAV_LINGER_MS, 2600);
});

test('atEdge: within 18px of any edge, inclusive', () => {
  assert.ok(atEdge(18, 500, 1920, 1080) && atEdge(500, 18, 1920, 1080) && atEdge(1902, 500, 1920, 1080) && atEdge(500, 1062, 1920, 1080));
  assert.ok(!atEdge(19, 500, 1920, 1080) && !atEdge(500, 19, 1920, 1080) && !atEdge(1901, 500, 1920, 1080) && !atEdge(500, 1061, 1920, 1080));
  assert.ok(atEdge(0, 0, 1920, 1080) && !atEdge(960, 540, 1920, 1080));
  assert.ok(atEdge(5, 500, 1920, 1080, 4) === false && atEdge(4, 500, 1920, 1080, 4));
});

test('pointer at an edge shows the dock and sets the linger deadline; elsewhere nothing changes', () => {
  const st = initialDock();
  assert.equal(dockStep(st, { type: 'pointer', x: 500, y: 500, w: 1920, h: 1080, now: 10 }), st);
  const on = dockStep(st, { type: 'pointer', x: 3, y: 500, w: 1920, h: 1080, now: 100 });
  assert.deepEqual(on, { shown: true, until: 100 + NAV_LINGER_MS });
  assert.deepEqual(dockStep(on, { type: 'pointer', x: 2, y: 400, w: 1920, h: 1080, now: 900 }), { shown: true, until: 900 + NAV_LINGER_MS });
});

test('the dock goes after the linger, but stays while hovered or focused', () => {
  const on = { shown: true, until: 3000 };
  assert.equal(dockStep(on, { type: 'tick', now: 2999, holding: false }), on);
  assert.deepEqual(dockStep(on, { type: 'tick', now: 3000, holding: false }), { shown: false, until: null });
  assert.deepEqual(dockStep(on, { type: 'tick', now: 3000, holding: true }), { shown: true, until: 3000 + NAV_LINGER_MS });
  const off = initialDock();
  assert.equal(dockStep(off, { type: 'tick', now: 9999, holding: false }), off);
});

test('Tab: the first Tab on the bare screen reveals; a shown dock only extends; never while the presentation traps Tab', () => {
  const off = initialDock();
  assert.ok(tabReveals(off, { trapped: false, bare: true }));
  assert.ok(!tabReveals(off, { trapped: true, bare: true }));
  assert.ok(!tabReveals(off, { trapped: false, bare: false }));
  assert.ok(!tabReveals({ shown: true, until: 1 }, { trapped: false, bare: true }));
  assert.deepEqual(dockStep(off, { type: 'tab', now: 50, trapped: false, bare: true }), { shown: true, until: 50 + NAV_LINGER_MS });
  assert.equal(dockStep(off, { type: 'tab', now: 50, trapped: true, bare: true }), off);
  assert.equal(dockStep(off, { type: 'tab', now: 50, trapped: false, bare: false }), off);
  assert.deepEqual(dockStep({ shown: true, until: 10 }, { type: 'tab', now: 70, trapped: false, bare: false }), { shown: true, until: 70 + NAV_LINGER_MS });
  assert.equal(dockStep({ shown: true, until: 10 }, { type: 'tab', now: 70, trapped: true, bare: true }).until, 10);
});

test('unknown events change nothing', () => {
  const st = { shown: true, until: 5 };
  assert.equal(dockStep(st, { type: 'wheel' }), st);
});

function fakes() {
  let now = 0;
  const timers = new Map();
  let id = 0;
  const clock = { now: () => now, setTimeout: (f, ms) => { id += 1; timers.set(id, { f, at: now + ms }); return id; }, clearTimeout: (i) => timers.delete(i) };
  const handlers = {};
  const attrs = { inert: true, 'aria-hidden': 'true' };
  const first = { focused: 0, focus() { this.focused += 1; } };
  const el = { dataset: { shown: '0' }, holding: false, matches() { return this.holding; }, toggleAttribute(n, on) { attrs[n] = on ? '' : undefined; if (!on) delete attrs[n]; }, setAttribute(n, v) { attrs[n] = v; }, querySelector: () => first };
  const doc = { body: { tag: 'body' }, documentElement: { tag: 'html' } };
  const register = (target, type, fn) => { handlers[`${target === doc ? 'doc' : 'win'}:${type}`] = fn; return () => { delete handlers[`${target === doc ? 'doc' : 'win'}:${type}`]; }; };
  const win = { innerWidth: 1920, innerHeight: 1080 };
  const advance = (ms) => { now += ms; for (const [i, t] of [...timers]) if (t.at <= now) { timers.delete(i); t.f(); } };
  return { clock, handlers, attrs, el, doc, win, register, timers, advance, first };
}

test('createDock: reveals at the edge, lingers 2600ms, hides, and leaves no timer', () => {
  const f = fakes();
  const d = createDock({ el: f.el, clock: f.clock, register: f.register, win: f.win, doc: f.doc });
  f.handlers['win:pointermove']({ clientX: 500, clientY: 500 });
  assert.equal(f.el.dataset.shown, '0');
  f.handlers['win:pointermove']({ clientX: 4, clientY: 500 });
  assert.equal(f.el.dataset.shown, '1');
  assert.ok(!('inert' in f.attrs) && f.attrs['aria-hidden'] === 'false');
  assert.equal(f.timers.size, 1);
  f.advance(2599);
  assert.equal(f.el.dataset.shown, '1');
  f.advance(1);
  assert.equal(f.el.dataset.shown, '0');
  assert.ok('inert' in f.attrs && f.attrs['aria-hidden'] === 'true');
  assert.equal(f.timers.size, 0);
  d.dispose();
  assert.deepEqual(Object.keys(f.handlers), []);
});

test('createDock: held while hovered or focused; Tab on the bare screen reveals and focuses the first item; trapped Tab does nothing', () => {
  const f = fakes();
  let trapped = false;
  createDock({ el: f.el, clock: f.clock, register: f.register, win: f.win, doc: f.doc, isTrapped: () => trapped });
  const tab = (target) => { const e = { key: 'Tab', target, preventDefault() { this.stopped = true; } }; f.handlers['doc:keydown'](e); return e; };
  trapped = true;
  assert.equal(tab(f.doc.body).stopped, undefined);
  assert.equal(f.el.dataset.shown, '0');
  trapped = false;
  const e = tab(f.doc.body);
  assert.ok(e.stopped);
  assert.equal(f.el.dataset.shown, '1');
  assert.equal(f.first.focused, 1);
  f.el.holding = true;
  f.advance(2600);
  assert.equal(f.el.dataset.shown, '1');
  f.el.holding = false;
  f.advance(2600);
  assert.equal(f.el.dataset.shown, '0');
  const other = tab({ tag: 'button' });
  assert.equal(other.stopped, undefined);
  assert.equal(f.el.dataset.shown, '0');
});

test('createDock without an element does nothing', () => {
  assert.equal(createDock({ el: null, clock: {}, register: () => () => {} }), null);
});

for (const reason of ['hover', 'focus-within']) {
  test(`createDock extends linger for ${reason} and expires after release`, () => {
    const f = fakes();
    let held = true;
    f.el.matches = (selector) => { assert.equal(selector, ':hover, :focus-within'); return held; };
    const d = createDock({ el: f.el, clock: f.clock, register: f.register, win: f.win, doc: f.doc });
    f.handlers['win:pointermove']({ clientX: 4, clientY: 500 });
    f.advance(NAV_LINGER_MS);
    assert.equal(f.el.dataset.shown, '1');
    held = false;
    f.advance(NAV_LINGER_MS);
    assert.equal(f.el.dataset.shown, '0');
    assert.equal(f.timers.size, 0);
    d.dispose();
  });
}
