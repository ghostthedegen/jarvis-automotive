import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
const { WINDOW, safeObservation } = createRequire(import.meta.url)('./lib/gev-selftest.cjs')
const css = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8')
const rule = (text, sel) => new RegExp(`${sel.replace(/[.:]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(text)?.[1] ?? ''

test('the God\'s Eye tab takes pointer events back inside Shell\'s click-through layer', () => {
  assert.match(rule(css('index.css'), '.ax'), /pointer-events:\s*none/)
  assert.match(rule(css('ui/gev.css'), 'html:root .gev'), /pointer-events:\s*auto/)
  assert.doesNotMatch(css('ui/gev.css'), /pointer-events:\s*none/)
})

test('the real hit-test probe asks elementFromPoint for the four controls and returns booleans only', () => {
  const p = WINDOW.hit
  for (const needle of ['elementFromPoint', '.gev-input', '.gev-switch', 'Zoom in', 'aria-expanded', 'getBoundingClientRect']) assert.ok(p.includes(needle), needle)
  assert.doesNotMatch(p, /textContent\s*[^.]|innerText|value\b(?!\))/)
  assert.deepEqual(safeObservation({ result: { search: true, layer: true, zoom: false, hide: true, other: true } }), { result: { search: true, layer: true, zoom: false, hide: true } })
  assert.ok(WINDOW['zoom-rect'].includes('Zoom in'))
  assert.deepEqual(safeObservation({ result: { x: 5, y: 6, width: 7, height: 8 } }), { result: { x: 5, y: 6, width: 7, height: 8 } })
})

test('the height command is on the self-test allowlist and returns only a rounded number', () => {
  const text = readFileSync(new URL('./lib/gev-selftest.cjs', import.meta.url), 'utf8')
  assert.match(text, /'gev-view-shot', 'gev-height'\]\.includes/)
  assert.match(text, /case 'gev-height'[\s\S]{0,200}Math\.round\(h\)/)
})
