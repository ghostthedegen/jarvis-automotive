import { test } from 'node:test'
import assert from 'node:assert/strict'
import React, { createElement } from 'react'
// The root tsconfig has no JSX setting; tsx uses the classic runtime in this test.
globalThis.React = React
import { renderToStaticMarkup } from 'react-dom/server'
import { DiagnosticsValidationResult } from '../src/ui/DiagnosticsValidationPanel.tsx'

const render = (r) => renderToStaticMarkup(createElement(DiagnosticsValidationResult, { r }))
test('panel surfaces all reply warnings including DTC warnings and sensor guidance', () => {
  const html = render({ state: 'warnings', dtcs: ['P0299'], readings: { coolant_c: { value: 500, unit: 'C', state: 'out_of_range' } }, missing: [], warnings: [
    { code: 'duplicate_dtc', path: 'dtcs[1]', message: 'duplicate code ignored' },
    { code: 'out_of_range', path: 'coolant_c', message: 'check the reading or unit' },
    { code: 'unknown_key', path: '$', message: '<script>unsafe</script>' },
  ] })
  assert.match(html, /duplicate code ignored/)
  assert.match(html, /check the reading or unit/)
  assert.match(html, /outside plausible range/)
  assert.ok(!html.includes('<script>'))
})
test('panel shows validation errors and never labels failures valid', () => {
  assert.match(render({ state: 'invalid', issues: [{ code: 'invalid_dtc', path: 'dtcs[0]', message: 'not a valid DTC code' }] }), /dtcs\[0\]: not a valid DTC code/)
  for (const state of ['disabled', 'unavailable', 'timeout', 'invalid-request', 'malformed-reply']) {
    const html = render({ state })
    assert.match(html, /scan data unaffected/)
    assert.ok(!html.includes('>Valid'))
  }
})
