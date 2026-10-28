import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { REGISTRY } from './registry.ts'

/** Each entry is a promise about a file; these hold it to that. */

const PUBLIC = join(import.meta.dirname, '../../../public')

test('every registered image exists on disk and is a sane size', () => {
  for (const e of REGISTRY) {
    const path = join(PUBLIC, e.file)
    assert.ok(existsSync(path), `${e.id}: missing ${e.file}`)
    const bytes = statSync(path).size
    assert.ok(bytes > 1024 && bytes < 5 * 1024 * 1024, `${e.id}: ${bytes} bytes`)
    assert.match(e.file, /^images\/diagnostics\/[a-z0-9-]+\.(png|jpe?g|webp|svg)$/, e.id)
  }
})

test('ids are unique', () => {
  const ids = REGISTRY.map((e) => e.id)
  assert.equal(new Set(ids).size, ids.length)
})

test('every entry says where it came from and how it may be used', () => {
  for (const e of REGISTRY) {
    assert.ok(e.source.name && e.attribution && e.license.name && e.license.usage, e.id)
    assert.ok(e.aliases.length > 0 && e.description, e.id)
    for (const a of e.aliases) assert.equal(a, a.toLowerCase().trim(), `${e.id}: alias "${a}"`)
  }
})

test('nothing generated or generic claims fitment', () => {
  for (const e of REGISTRY) {
    if (e.generator || e.tier === 'local_generic' || e.tier === 'ai_generated') {
      assert.equal(e.vehicle, undefined, `${e.id} is generic but carries a vehicle`)
    }
    if (e.vehicle) assert.ok(e.vehicle.verifiedBy, `${e.id}: fitment without a verifier`)
  }
})
