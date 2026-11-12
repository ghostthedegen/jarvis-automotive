import { test } from 'node:test'
import assert from 'node:assert/strict'
import { moveFocus } from './keys'

test('keyboard navigation between result blocks', () => {
  assert.equal(moveFocus(0, 'ArrowRight', 4), 1)
  assert.equal(moveFocus(1, 'ArrowDown', 4), 2)
  assert.equal(moveFocus(3, 'ArrowRight', 4), 3, 'stops at the last block')
  assert.equal(moveFocus(0, 'ArrowLeft', 4), 0, 'stops at the first block')
  assert.equal(moveFocus(2, 'ArrowUp', 4), 1)
  assert.equal(moveFocus(2, 'Home', 4), 0)
  assert.equal(moveFocus(0, 'End', 4), 3)
  assert.equal(moveFocus(0, 'Tab', 4), null, 'Tab is left to the browser')
  assert.equal(moveFocus(0, ' ', 4), null, 'Space is left alone')
  assert.equal(moveFocus(0, 'ArrowRight', 0), null)
})
