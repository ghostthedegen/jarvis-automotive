import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const tokens = readFileSync(new URL('styles/tokens.css', root), 'utf8');
const hex = (name) => { const m = tokens.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`)); assert.ok(m, name); return m[1]; };
const lin = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const lum = (h) => { const n = parseInt(h.slice(1), 16); return 0.2126 * lin(n >> 16) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255); };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('text colours meet WCAG contrast on --panel-solid', () => {
  const bg = hex('panel-solid');
  assert.ok(ratio(hex('text'), bg) >= 7, 'text');
  assert.ok(ratio(hex('dim'), bg) >= 4.5, 'dim');
  assert.ok(ratio(hex('amber'), bg) >= 4.5, 'amber');
  assert.ok(ratio(hex('cyan'), bg) >= 4.5, 'cyan');
  assert.ok(ratio(hex('ok'), bg) >= 4.5, 'ok');
  assert.ok(ratio(hex('dim'), hex('bg')) >= 4.5, 'dim on page');
});

test('text and dim stay at 4.5:1 on the worst-case frame fill (rgba(4,12,24,.92) over white)', () => {
  const fill = [4, 12, 24].map((v) => v * 0.92 + 255 * 0.08);
  const rgb = (h) => { const n = parseInt(h.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
  const l = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
  const r = (a, b) => { const [x, y] = [l(a), l(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  for (const n of ['text', 'dim', 'cyan', 'amber']) assert.ok(r(rgb(hex(n)), fill) >= 4.5, n);
  assert.ok(/rgba\(4, 12, 24, \.92\)/.test(readFileSync(new URL('styles/overlay.css', root), 'utf8')), 'the frame fill the test assumes');
});

test('the walk dim (38%) is a documented exemption: only non-highlighted panels use it', () => {
  const css = readFileSync(new URL('styles/overlay.css', root), 'utf8');
  assert.ok(/\[data-walk="1"\] \.panel:not\(\[data-focus\]\) \{ opacity: \.38; \}/.test(css));
});

test('--faint is decoration only: never used as a text colour', () => {
  const css = readFileSync(new URL('styles/overlay.css', root), 'utf8') + readFileSync(new URL('styles/mock.css', root), 'utf8') + readFileSync(new URL('styles/motion.css', root), 'utf8');
  for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const color = m[2].match(/(?:^|;)\s*color:\s*var\(--faint\)/);
    assert.ok(!color, `--faint used as text colour in ${m[1].trim()}`);
  }
});
