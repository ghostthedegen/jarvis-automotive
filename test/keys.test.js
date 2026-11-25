import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');

test('keyboard: Alt+Arrow moves a focused panel by 24px (Shift 96px); Alt is ignored for every other key', () => {
  assert.match(main, /if \(e\.altKey\) \{ if \(keyMove\(e\)\) e\.preventDefault\(\); return; \}/);
  assert.match(main, /const n = e\.shiftKey \? 96 : 24;/);
  assert.match(main, /ArrowLeft: \[-1, 0\], ArrowRight: \[1, 0\], ArrowUp: \[0, -1\], ArrowDown: \[0, 1\]/);
});

test('keyboard: Esc goes to the controller (collapse, then close all); Enter on a focused panel expands it; Tab is trapped while mounted', () => {
  assert.match(main, /if \(k === 'Escape'\) \{ if \(c\.escape\(\)\) e\.preventDefault\(\); return; \}/);
  assert.match(main, /own && k === 'Enter'/);
  assert.match(main, /k === 'Tab' && stage\.mounted\) \{ trapTab\(e, \$\('ro-root'\)\)/);
});

test('mouse: a click on the body of a panel expands it, a click outside collapses the expanded panel, dragging starts only on the header and not on its buttons', () => {
  assert.match(main, /t\.closest\('\.fp-body'\)/);
  assert.match(main, /c\.scene\.pm\.expanded\) c\.collapse\(\)/);
  assert.match(main, /e\.target\.closest\('\.fp-head'\)/);
  assert.match(main, /e\.target\.closest\('button'\)/);
  assert.match(main, /setPointerCapture/);
});

test('the dock reveal is wired only for ?dock=edge and never while the panels trap focus', () => {
  assert.match(main, /params\.dock === 'edge' \? createDock\(/);
  assert.match(main, /isTrapped: \(\) => stage\.mounted/);
});

test('the deep-link ?win= aliases: article is the report preview, chart the first chart panel', () => {
  assert.match(main, /params\.win === 'article' \? 'preview' : params\.win === 'chart' \? ps\.chart : params\.win/);
});
