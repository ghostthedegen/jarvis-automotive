import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { windowSet } from '../src/model.js';
import { normalise } from '../src/normalise.js';
import { makeReport } from '../src/fixtures.js';

const src = readFileSync(new URL('../src/ui/win-video.js', import.meta.url), 'utf8');

test('the video element has no controls attribute, is muted, preloads metadata only and never autoplays', () => {
  assert.ok(/preload: 'metadata'/.test(src));
  assert.ok(/v\.muted = true; v\.controls = false; v\.autoplay = false/.test(src));
  assert.ok(!/setAttribute\('controls'|controls: true|autoplay: true/.test(src));
});

test('the manifest duration is the displayed duration, src and poster come only from allow-listed asset ids, and the dispose path releases the media', () => {
  const { windows } = windowSet(normalise(makeReport('default')).report);
  assert.equal(windows.video.video.durationMs, 6000);
  assert.ok(/localSrc\(v, meta\.assetId\)/.test(src) && /localSrc\(v, meta\.posterId, 'poster'\)/.test(src));
  assert.ok(/removeAttribute\('src'\)/.test(src) && /\.load\(\)/.test(src), 'dispose detaches the source and reloads to release it');
});
