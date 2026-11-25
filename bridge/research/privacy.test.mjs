import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { rig } from './testkit.mjs'
import { isPrivateTopic } from './sanitise.mjs'

const dir = fileURLToPath(new URL('.', import.meta.url))

test('what the fake provider is sent: the fixed shape, the sanitised topic, the date and evidence it returned', async () => {
  const r = rig()
  await r.run('  Zorblax-9\u202e   hover-bikes  ')
  const sent = r.fake.requests
  assert.ok(sent.length > 0)
  for (const q of sent) {
    assert.ok(['search', 'synthesize', 'compose'].includes(q.op))
    for (const k of Object.keys(q)) assert.ok(['op', 'topic', 'date', 'subtopic', 'evidence', 'kind', 'claims'].includes(k), k)
    if (q.topic !== undefined) assert.equal(q.topic, 'Zorblax-9 hover-bikes')
  }
  const evidenceIn = sent.filter((q) => q.evidence).flatMap((q) => q.evidence)
  for (const e of evidenceIn) assert.deepEqual(Object.keys(e).sort(), ['id', 'text'])
})

test('a private topic is refused and nothing reaches the provider', async () => {
  const r = rig()
  r.send({ type: 'research.create', reqId: 'r1', topic: 'tyres for AB12 CDE belonging to Mr Patel' })
  assert.equal(r.last('research.rejected').code, 'private_topic')
  assert.equal(r.fake.requests.length, 0)
  assert.equal(r.jobs.all().length, 0)
})

test('research modules import only zod, node builtins, ../net.mjs and each other', () => {
  const files = readdirSync(dir).filter((f) => f.endsWith('.mjs') && !f.endsWith('.test.mjs') && f !== 'testkit.mjs')
  assert.ok(files.length >= 12)
  for (const f of files) {
    const src = readFileSync(join(dir, f), 'utf8')
    for (const m of src.matchAll(/(?:^|\n)\s*(?:import|export)\b[^'"\n]*?from\s+'([^']+)'|import\('([^']+)'\)/g)) {
      const spec = m[1] ?? m[2]
      assert.ok(spec === 'zod' || spec.startsWith('node:') || /^\.\/[\w-]+\.mjs$/.test(spec) || spec === '../net.mjs', `${f} imports ${spec}`)
    }
    assert.ok(!/garage|vision|chrome|panels|page\.mjs|visuals/.test([...src.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]).join(' ')), f)
  }
})

test('nothing in research writes to disk or opens a socket of its own', () => {
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.mjs') && !x.endsWith('.test.mjs'))) {
    const src = readFileSync(join(dir, f), 'utf8')
    assert.ok(!/node:fs|node:net|node:http|child_process|writeFile|localStorage/.test(src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')), f)
  }
})

test('phone and email punctuation and case variants are private', () => {
  for (const value of ['07700 900 123', '07700-900-123', '07700.900.123', '+44 7700 900123', '+44 (0) 7700-900-123', 'JANE.DOE+WORK@EXAMPLE.COM']) {
    assert.equal(isPrivateTopic(`look up ${value}`), true, value)
  }
})
