import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, relative } from 'node:path'

const src = fileURLToPath(new URL('../../', import.meta.url))

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) files(p, out)
    else if (/\.(ts|tsx)$/.test(name)) out.push(p)
  }
  return out
}
const imports = (text: string) => [...text.matchAll(/(?:from|import)\s+['"]([^'"]+)['"]/g)].map((m) => m[1])
const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
const research = () => files(join(src, 'lib/research')).concat(files(join(src, 'ui/research')), [join(src, 'researchStore.ts')]).filter((f) => !/\.test\.ts$/.test(f))

test('research modules never import the voice, microphone, speech or wake code', () => {
  const banned = /(?:^|\/)(?:voice[\w]*|vad|speaker[\w]*|stt[\w]*|localStt|tts|audio|alwaysReady|clap|hands|camera|garage[\w/]*|scan[\w/]*)$/
  for (const f of research()) {
    if (/live\.ts$/.test(f)) continue
    for (const spec of imports(strip(readFileSync(f, 'utf8')))) {
      if (!spec.startsWith('.')) continue
      assert.ok(!banned.test(spec), `${relative(src, f)} imports ${spec}`)
    }
  }
})

test('the only thing research takes from the speech side is number-to-words', () => {
  for (const f of research()) {
    for (const spec of imports(strip(readFileSync(f, 'utf8')))) {
      if (/speechText|\/answer$/.test(spec)) assert.ok(/lines\.ts$|walk\.ts$/.test(f), `${relative(src, f)} imports ${spec}`)
    }
  }
})

test('no research code reads or writes browser storage, or sets HTML from strings', () => {
  for (const f of research()) {
    const code = strip(readFileSync(f, 'utf8'))
    assert.ok(!/localStorage|sessionStorage|indexedDB|saveLibrary|dangerouslySetInnerHTML|innerHTML/.test(code), relative(src, f))
  }
})

test('nothing outside src/research-demo imports the demo, and the demo stays out of the app entry', () => {
  for (const f of files(src)) {
    if (f.includes('/research-demo/')) continue
    for (const spec of imports(strip(readFileSync(f, 'utf8')))) assert.ok(!/research-demo/.test(spec), `${relative(src, f)} imports ${spec}`)
  }
  const html = readFileSync(join(src, '../index.html'), 'utf8')
  assert.ok(!/research-demo/.test(html))
  assert.ok(!/research-demo/.test(readFileSync(join(src, '../vite.config.ts'), 'utf8')))
})
