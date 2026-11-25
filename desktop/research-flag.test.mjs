import { test } from 'node:test'
import assert from 'node:assert/strict'
import bridge from './lib/bridge.cjs'

const AR = ['--always-ready-test=C:\\Temp\\jarvis-research-test\\profile']
const ST = ['--self-test=smoke', '--self-test-profile=C:\\Temp\\jarvis-st']
const cfgEmbedded = { mode: 'embedded', url: 'http://127.0.0.1:1', modulePath: '/m.mjs', ai: { provider: 'anthropic' } }
const cfgWsl = { url: 'http://127.0.0.1:8787', repo: '/r', node: '/n/node' }
const base = { APPDATA: 'C:\\Users\\test\\AppData\\Roaming', PATH: 'C:\\Windows', ANTHROPIC_API_KEY: 'sk-ant-dev', JARVIS_AI_TOKEN: 'jvs_x' }

test('research reaches the embedded bridge only with an isolated profile flag, and only as `fake` or `1`', () => {
  for (const [argv, label] of [[AR, 'always-ready-test'], [ST, 'self-test profile']]) {
    for (const v of ['fake', '1']) {
      assert.equal(bridge.embeddedEnv(cfgEmbedded, { ...base, JARVIS_RESEARCH: v }, argv).JARVIS_RESEARCH, v, `${label} ${v}`)
    }
  }
})

test('research is stripped without an isolated profile flag (installed and development profiles)', () => {
  const none = ['electron.exe', 'main.cjs']
  const background = [...none, '--background']
  for (const argv of [none, background, ['--self-test=smoke'], ['--self-test-profile=C:\\x'], ['--always-ready-test='], ['--always-ready-test=relative\\dir'], ['--self-test=a', '--always-ready-test=C:\\Temp\\p']]) {
    assert.equal(bridge.embeddedEnv(cfgEmbedded, { ...base, JARVIS_RESEARCH: 'fake' }, argv).JARVIS_RESEARCH, undefined, argv.join(' '))
    assert.ok(!bridge.wslArgs(cfgWsl, { JARVIS_RESEARCH: '1' }, argv).some((a) => a.startsWith('JARVIS_RESEARCH=')), argv.join(' '))
  }
})

test('invalid values are stripped even with an isolated profile', () => {
  for (const v of ['', '0', 'true', 'yes', 'FAKE', ' 1', '1 ', 'fake;rm', '2', undefined]) {
    assert.equal(bridge.embeddedEnv(cfgEmbedded, { ...base, JARVIS_RESEARCH: v }, AR).JARVIS_RESEARCH, undefined, String(v))
    assert.ok(!bridge.wslArgs(cfgWsl, { JARVIS_RESEARCH: v }, AR).some((a) => a.startsWith('JARVIS_RESEARCH=')), String(v))
  }
})

test('the WSL bridge gets the flag as one env entry only with an isolated profile', () => {
  const args = bridge.wslArgs(cfgWsl, { ...base, JARVIS_RESEARCH: 'fake' }, AR)
  assert.equal(args.filter((a) => a.startsWith('JARVIS_RESEARCH=')).length, 1)
  assert.ok(args.includes('JARVIS_RESEARCH=fake'))
  assert.ok(args.indexOf('JARVIS_RESEARCH=fake') < args.indexOf('/n/node'))
})

test('credentials still go only over the process port: the flag adds nothing else to the environment', () => {
  const plain = bridge.embeddedEnv(cfgEmbedded, base, AR)
  const withFlag = bridge.embeddedEnv(cfgEmbedded, { ...base, JARVIS_RESEARCH: '1' }, AR)
  assert.deepEqual({ ...withFlag, JARVIS_RESEARCH: undefined }, { ...plain, JARVIS_RESEARCH: undefined })
  for (const k of Object.keys(withFlag)) assert.ok(!/KEY|TOKEN|SECRET/i.test(k), k)
  assert.equal(withFlag.ANTHROPIC_API_KEY, undefined)
  assert.equal(withFlag.JARVIS_AI_TOKEN, undefined)
  assert.ok(!bridge.wslArgs({ ...cfgWsl, clientKey: 'k'.repeat(43) }, { JARVIS_RESEARCH: '1', ANTHROPIC_API_KEY: 'sk-ant-dev' }, AR).join(' ').includes('sk-ant'))
})

test('the flag is read from the launch alone: main.cjs is not involved', async () => {
  const { readFileSync } = await import('node:fs')
  assert.ok(!/JARVIS_RESEARCH/.test(readFileSync(new URL('./main.cjs', import.meta.url), 'utf8')))
})


test('default profiles and their ancestors and descendants are rejected in both modes', () => {
  for (const profile of ['C:\\Users\\test\\AppData\\Roaming\\JARVIS', 'c:\\users\\TEST\\appdata\\roaming\\jarvis-dev\\child', 'C:\\Users\\test\\AppData\\Roaming']) {
    for (const argv of [[`--always-ready-test=${profile}`], ['--self-test=smoke', `--self-test-profile=${profile}`]]) {
      assert.equal(bridge.researchFlag({ ...base, JARVIS_RESEARCH: '1' }, argv), '')
    }
  }
})

test('WSL clears inherited research before any allowed assignment', () => {
  const args = bridge.wslArgs(cfgWsl, { ...base, JARVIS_RESEARCH: '1' }, [])
  assert.deepEqual(args.slice(args.indexOf('env') + 1, args.indexOf('env') + 3), ['-u', 'JARVIS_RESEARCH'])
  assert.ok(!args.includes('JARVIS_RESEARCH=1'))
})

test('symlinked and resolved aliases and case variants of default profiles are rejected', async () => {
  const { mkdtempSync, mkdirSync, symlinkSync, realpathSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const tmp = mkdtempSync(join(tmpdir(), 'jarvis-profile-test-'))
  const appdata = join(tmp, 'roaming')
  const profile = join(appdata, 'JARVIS')
  mkdirSync(profile, { recursive: true })
  const alias = join(tmp, 'alias')
  symlinkSync(profile, alias, 'dir')
  const env = { APPDATA: appdata, JARVIS_RESEARCH: '1' }
  for (const p of [alias, realpathSync(alias), join(appdata, 'jarvis'), join(appdata, 'jArViS-DeV')]) {
    assert.equal(bridge.researchFlag(env, [`--always-ready-test=${p}`]), '', p)
  }
})
