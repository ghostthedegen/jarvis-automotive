import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { paintProblems } from '../src/check-wall.js';
import { applyFrozenVisuals } from '../src/stage.js';
import { sceneAt } from '../src/timeline.js';
import { ENTRY_ORDER } from '../src/wall.js';

const rect = { x: 10, y: 10, w: 50, h: 20 };
const good = { id: 'report', kind: 'title', chain: [{ opacity: '1', visibility: 'visible' }, { opacity: '1', visibility: 'visible' }], rect, windowRect: { x: 0, y: 0, w: 100, h: 100 }, hit: true };
test('paint checks reject hidden ancestors, missing bounds, and a covered title', () => {
  assert.deepEqual(paintProblems(good), []);
  assert.ok(paintProblems({ ...good, chain: [{ opacity: '0', visibility: 'visible' }] }).length);
  assert.ok(paintProblems({ ...good, chain: [{ opacity: '1', visibility: 'hidden' }] }).length);
  assert.ok(paintProblems({ ...good, rect: { ...rect, x: 200 } }).length);
  assert.ok(paintProblems({ ...good, hit: false }).length);
  assert.deepEqual(paintProblems({ ...good, expectedOpacity: .45, chain: [{ opacity: '.45', visibility: 'visible' }] }), []);
});
test('frozen settled scenes apply final progress directly and inherit it into content', () => {
  const css = readFileSync(new URL('../styles/wall.css', import.meta.url), 'utf8');
  for (const name of ['pp', 'dm']) assert.match(css, new RegExp(`@property --${name} \\{[^}]*inherits: true`));
  const make = () => ({ dataset: {}, values: {}, style: { setProperty(k, v) { this.owner.values[k] = String(v); } } });
  const node = () => { const n = make(); n.style.owner = n; return n; };
  for (const state of ['windows', 'walk', 'sources', 'max', 'opening']) {
    const root = node(), flurry = node();
    const views = new Map(ENTRY_ORDER.map((id) => [id, { win: { el: node() } }]));
    const scene = sceneAt(state, 'end', { ids: ENTRY_ORDER });
    applyFrozenVisuals(root, flurry, views, scene, { state, t: 'end' }, 'full');
    assert.equal(root.dataset.open, '1');
    for (const v of views.values()) assert.equal(Number(v.win.el.values['--pp']), 1);
  }
});
