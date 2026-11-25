import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { ASSETS, assetId, assetPath, localSrc } from '../src/assets.js';

test('every allow-listed asset exists locally under assets/ and is small', () => {
  for (const [id, p] of Object.entries(ASSETS)) {
    assert.match(p, /^assets\/[a-z0-9/._-]+\.(png|webm|svg)$/, id);
    const f = new URL(`../${p}`, import.meta.url);
    assert.ok(existsSync(f), p);
    assert.ok(statSync(f).size < 600 * 1024, `${p} is ${statSync(f).size}`);
  }
});

test('unknown ids and look-alike paths never resolve; assetId accepts only allow-listed ids', () => {
  for (const bad of ['', 'x', '__proto__', 'constructor', 'img.hero.report/../x', null, undefined, 5]) assert.equal(assetPath(bad), null, String(bad));
  assert.equal(assetPath('img.hero.report'), 'assets/img/hero-report.png');
  assert.equal(assetId('vid.helio.demo'), 'vid.helio.demo');
  assert.equal(assetId('https://x.example/a.png'), null);
  assert.equal(assetId('assets/img/hero-report.png'), null);
});

test('localSrc sets src only from an allow-listed id', () => {
  const el = { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } };
  assert.equal(localSrc(el, 'nope', 'src'), false); assert.deepEqual(el.attrs, {});
  assert.equal(localSrc(el, 'vid.helio.demo', 'src'), true); assert.equal(el.attrs.src, 'assets/video/helio-demo.webm');
});
