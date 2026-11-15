import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_PROFILE, OWNER_KEY, addressOf, cleanName, coerceProfile, loadProfile, saveProfile } from './owner.ts'

/** A fake of the settings storage Electron keeps in %APPDATA%\JARVIS. */
const memory = () => {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), raw: m }
}

test('owner profile: a new installation has no name until one is entered', () => {
  const store = memory()
  const p = loadProfile(store, '')
  assert.deepEqual(p, DEFAULT_PROFILE)
  assert.equal(p.preferredName, '')
  assert.equal(p.nameFrequency, 'naturally')
  assert.equal(p.formalAddress, false)
  assert.equal(addressOf(p), '')
  assert.equal(store.raw.size, 0, 'nothing is written for a profile nobody has set')
})

test('owner profile: the test profile starts as Tam, and keeps it once saved', () => {
  const store = memory()
  const p = loadProfile(store, 'Tam')
  assert.equal(p.preferredName, 'Tam')
  assert.equal(p.relationship, 'owner')
  assert.equal(addressOf(p), 'Tam')
  // A later build with no seed still finds Tam: it was saved the first time.
  assert.equal(loadProfile(store, '').preferredName, 'Tam')
})

test('owner profile: the preferred name is editable and persists', () => {
  const store = memory()
  saveProfile({ ...loadProfile(store, 'Tam'), preferredName: 'Priya', nameFrequency: 'rarely' }, store)
  const back = loadProfile(store, 'Tam')
  assert.equal(back.preferredName, 'Priya', 'the seed never overrides a saved name')
  assert.equal(back.nameFrequency, 'rarely')
  assert.equal(JSON.parse(store.raw.get(OWNER_KEY)!).preferredName, 'Priya')
})

test('owner profile: form of address, formal address', () => {
  assert.equal(addressOf(coerceProfile({ preferredName: 'Tamsin', formOfAddress: 'Tam' })), 'Tam')
  assert.equal(addressOf(coerceProfile({ preferredName: 'Tam', formalAddress: true })), 'sir')
})

test('owner profile: anything stored is made safe', () => {
  assert.equal(cleanName('  Tam  '), 'Tam')
  assert.equal(cleanName('Mary-Jane O’Neil'), 'Mary-Jane O’Neil')
  assert.equal(cleanName("Mary-Jane O'Neil"), "Mary-Jane O'Neil")
  assert.equal(cleanName('<script>Tam</script>'), 'scriptTamscript')
  assert.equal(cleanName('x'.repeat(80)).length, 24)
  assert.equal(cleanName(42), '')
  const p = coerceProfile({ preferredName: 'Tam', relationship: 'admin', nameFrequency: 'always', formalAddress: 'yes' })
  assert.equal(p.relationship, 'owner')
  assert.equal(p.nameFrequency, 'naturally')
  assert.equal(p.formalAddress, false)
  const store = memory()
  store.setItem(OWNER_KEY, '{not json')
  assert.equal(loadProfile(store, '').preferredName, '')
})

/** Every source file, tests excepted. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f)
    if (statSync(p).isDirectory()) return sources(p)
    return /\.(ts|tsx)$/.test(f) && !/\.test\./.test(f) ? [p] : []
  })
}

test('owner profile: "Tam" is not written into the source', () => {
  for (const file of sources('src')) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /\bTam\b/, file)
  }
})

test('owner profile: owner status reaches the speech layer and nothing else', () => {
  // Confirmations, Garage Records, tools and the AI never read it.
  const allowed = new Set(['src/lib/address.ts', 'src/lib/personal.ts', 'src/ui/Personalisation.tsx'])
  for (const file of sources('src')) {
    const text = readFileSync(file, 'utf8')
    if (/from '\.{1,2}\/(?:lib\/)?owner'/.test(text) || /from '\.\/owner'/.test(text)) {
      assert.ok(allowed.has(file.replace(/\\/g, '/')), `${file} reads the owner profile`)
    }
  }
})

test('owner profile: the name is never logged', () => {
  for (const file of ['src/lib/owner.ts', 'src/lib/address.ts', 'src/lib/personal.ts', 'src/ui/Personalisation.tsx']) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /console\.|\blog\(/, file)
  }
})
