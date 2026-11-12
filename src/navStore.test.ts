import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

/**
 * Moving between areas against stand-ins for the main store (Vite-only) and the
 * workbook client: nothing here touches a real workbook or scan.
 */
mock.module('./store', { namedExports: { useStore: { getState: () => ({ phase: 'listening' }) } } })
mock.module('./lib/garage/client', {
  namedExports: {
    GarageCallError: class extends Error {},
    garage: async () => ({}),
    exportWorkbook: async () => ({ saved: false }),
    openReceipt: async () => true,
    receiptBlob: async () => new Blob(),
  },
})

const { useNav, followWorkspaces } = await import('./navStore')
const { useScan } = await import('./scanStore')
const { useGarage } = await import('./garageStore')

const go = (...a: Parameters<ReturnType<typeof useNav.getState>['go']>) => useNav.getState().go(...a)
const area = () => useNav.getState().area

test('leaving Automotive puts the workspace away; coming back brings the same one', () => {
  go('automotive', { kind: 'records', tab: 'purchases' })
  assert.equal(useGarage.getState().open, true)
  go('settings')
  assert.equal(useGarage.getState().open, false)
  assert.equal(useScan.getState().open, false)
  // The dock (no particular view): back where the user was.
  go('automotive')
  assert.equal(useGarage.getState().open, true)
  assert.equal(useGarage.getState().tab, 'purchases')
  // Pressing Automotive again while there changes nothing.
  go('automotive')
  assert.equal(useGarage.getState().open, true)
  // The Overview entry is a place of its own.
  go('automotive', { kind: 'overview' })
  assert.equal(useGarage.getState().open, false)
  go('home')
})

test('a workspace opening by itself brings Automotive forward; going Home does not bounce back', () => {
  const stop = followWorkspaces()
  try {
    go('home')
    useScan.getState().show('live')
    assert.equal(area(), 'automotive')
    go('home')
    assert.equal(area(), 'home')
    assert.equal(useScan.getState().open, false)
    // A hidden preview revealed for confirmation is shown, in Automotive.
    go('library')
    useGarage.getState().show()
    assert.equal(area(), 'automotive')
  } finally {
    stop()
    go('home')
  }
})
