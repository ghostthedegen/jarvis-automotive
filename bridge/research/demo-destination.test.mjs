import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { validDestination } from '../../scripts/research-demo.mjs'

test('demo destination rejects the repo, its ancestor and a symlink into it without building', () => {
  const root = resolve('.')
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-demo-test-'))
  const alias = join(dir, 'repo-link')
  symlinkSync(root, alias, 'dir')
  for (const path of [root, dirname(root), join(alias, 'new-output')]) assert.equal(validDestination(path), false, path)
  assert.equal(validDestination(join(dir, 'new-output')), true)
})
