import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { voiceIdGate } from './voiceIdPolicy.ts'

test('Voice ID is off by policy', () => {
  assert.equal(voiceIdGate(), false)
})

test('gate off: all profile storage callers are confined to the gated UI and voice loop', () => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? files(path) : /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path) ? [path] : []
  })
  for (const path of files(root)) {
    const source = readFileSync(path, 'utf8')
    const name = relative(root, path)
    if (name !== 'lib/speaker.ts' && name !== 'lib/desktop.ts') assert.doesNotMatch(source, /\.voiceprint\b/, name)
    if (!['lib/speaker.ts', 'lib/voice.ts', 'ui/VoiceId.tsx'].includes(name)) {
      assert.doesNotMatch(source, /\b(?:refreshVoiceProfile|voiceIdRequired|verifySpeaker|saveVoiceProfile|deleteVoiceProfile|setVoiceThreshold)\b/, name)
    }
    if (name !== 'ui/VoiceId.tsx' && name !== 'ui/SettingsPage.tsx') assert.doesNotMatch(source, /\bVoiceId\b/, name)
  }
  const settings = readFileSync(join(root, 'ui/SettingsPage.tsx'), 'utf8')
  assert.match(settings, /voiceIdGate\(\)\s*\?\s*\(\s*<VoiceId\s*\/>/)
  assert.equal(voiceIdGate(), false)
})

test('the voice loop reads the stored profile, loads the model or judges audio only behind the gate; the profile files are never written', () => {
  const v = readFileSync(new URL('./voice.ts', import.meta.url), 'utf8')
  assert.match(v, /if \(voiceIdGate\(\)\) void refreshVoiceProfile\(\)/)
  assert.match(v, /!voiceIdGate\(\) \|\| !\(await voiceIdRequired\(\)\)/)
  for (const f of ['voice.ts', 'voiceTurn.ts', 'voicePieces.ts', 'voiceStandby.ts']) {
    const src = readFileSync(new URL(`./${f}`, import.meta.url), 'utf8')
    assert.doesNotMatch(src, /voice-profile|deleteVoiceprint|saveVoiceprint|enrol\w*\(/i, `${f} touches no voice-profile storage`)
  }
  const s = readFileSync(new URL('../ui/SettingsPage.tsx', import.meta.url), 'utf8')
  assert.match(s, /voiceIdGate\(\) \? \(\s*<VoiceId \/>/)
  assert.match(s, /Voice ID is off/)
})
