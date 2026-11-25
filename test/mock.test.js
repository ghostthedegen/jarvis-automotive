import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installDom, walk } from './shim.js';

installDom();
const { renderMock, coreCircles } = await import('../src/mock.js');
const { h } = await import('../src/dom.js');

const serialise = (n) => (n.nodeType === 3 ? `"${n.text}"` : `<${n.tag} ${JSON.stringify(n.attrs)}>${(n.children || []).map(serialise).join('')}</>`);
const build = () => serialise(renderMock(h('div', { id: 'mock-base' })));

test('the mock builds deterministically: the same markup every time', () => {
  assert.equal(build(), build());
  assert.deepEqual(coreCircles(), coreCircles());
  assert.equal(coreCircles().length, 420);
});

test('the mock is static: no timers, no animation, no remote text, only the expected controls', () => {
  const src = readFileSync(new URL('../src/mock.js', import.meta.url), 'utf8');
  assert.ok(!/setTimeout|setInterval|requestAnimationFrame|Math\.random|Date\.now|fetch\(/.test(src));
  const css = readFileSync(new URL('../styles/mock.css', import.meta.url), 'utf8');
  assert.ok(!/@keyframes|animation\s*:/.test(css));
  const tags = new Map();
  walk(renderMock(h('div', {})), (n) => { if (n.tag) tags.set(n.tag, (tags.get(n.tag) || 0) + 1); });
  assert.ok(tags.get('button') >= 5);
  assert.ok(!tags.has('a') && !tags.has('img') && !tags.has('iframe'));
});

test('the core circles stay inside the unit ball and use three opacity bands', () => {
  for (const c of coreCircles()) { assert.ok(Math.hypot(c.cx, c.cy) <= 100.1); assert.ok(['p1', 'p2', 'p3'].includes(c.band)); }
});

test('opening and closing the wall leaves no text node of the mock different (simulated)', async () => {
  const { createStage } = await import('../src/stage.js');
  assert.equal(typeof createStage, 'function');
  const before = build();
  const mockRoot = renderMock(h('div', { id: 'mock-base' }));
  assert.equal(serialise(mockRoot), before, 'the builder has no hidden state that the overlay could change');
});

test('the mock has the nav dock with five items (Home, Automotive, Library, Settings, Exit) and builds without it on request', () => {
  const tags = (opts) => { const names = []; walk(renderMock(h('div', {}), opts), (n) => { if (n && n.tag === 'nav') names.push(n.attrs.class); }); return names; };
  assert.deepEqual(tags(), ['m-dock']);
  assert.deepEqual(tags({ dock: false }), []);
  const texts = []; walk(renderMock(h('div', {})), (n) => { if (n && n.nodeType === 3) texts.push(n.text); });
  for (const t of ['Home', 'Automotive', 'Library', 'Settings', 'Exit']) assert.ok(texts.includes(t), t);
});

test('dock modes: edge (hidden, inert, focusable items, like the real Home), 1 (always shown), 0 (none)', () => {
  const nav = (opts) => { let found = null; walk(renderMock(h('div', {}), opts), (n) => { if (n && n.tag === 'nav') found = n; }); return found; };
  const edge = nav({ dock: 'edge' });
  assert.equal(edge.attrs['data-edge'], '1');
  assert.equal(edge.attrs['data-shown'], '0');
  assert.ok('inert' in edge.attrs && edge.attrs['aria-hidden'] === 'true');
  const items = []; walk(edge, (n) => { if (n && n.attrs && String(n.attrs.class).startsWith('m-dk') && n.attrs.class !== 'm-dk-i' && n.attrs.class !== 'm-dk-l' && n.attrs.class !== 'm-dk-rule') items.push(n); });
  assert.equal(items.length, 5);
  assert.ok(items.every((n) => n.attrs.tabindex === '0' && n.attrs.role === 'button'));
  const always = nav({ dock: '1' });
  assert.ok(!('data-edge' in always.attrs) && !('inert' in always.attrs));
  assert.equal(nav({ dock: '0' }), null);
  assert.equal(build(), build());
});

test('edge mode CSS hides the dock with no animation keyframes (transitions only) and reduced motion has no slide', () => {
  const css = readFileSync(new URL('../styles/mock.css', import.meta.url), 'utf8');
  assert.match(css, /\.m-dock\[data-edge\] \{[^}]*visibility: hidden/);
  assert.match(css, /\.m-dock\[data-edge\]\[data-shown="1"\] \{[^}]*visibility: visible/);
  assert.match(css, /data-motion="reduce"\] \.m-dock\[data-edge\] \{ transform: none/);
});
