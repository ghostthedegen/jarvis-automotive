/**
 * JARVIS's one voice on the real packaged app: timing, order, cancelling, the
 * tray, and exit.
 *
 *   npm run desktop:pack && node desktop/scripts/voice-engine-live-win.mjs
 *
 * Runs from WSL in a fresh %TEMP%\jarvis-voice-<time> folder, on a copy of the
 * app with a profile of its own and Always Ready off, so it uses no microphone
 * and can run beside an installed JARVIS without touching it. Plays speech
 * through the speakers.
 *
 * JARVIS_LIVE_APP=<Windows folder holding JARVIS.exe> tests that copy of the app
 * instead of copying release/win-unpacked again (Voice 3B makes it 1.8 GB).
 */

import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const ps = (script) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', cwd: '/mnt/c', maxBuffer: 16 * 1024 * 1024 }).replace(/\r/g, '').trim()
const toWsl = (win) => execFileSync('wslpath', ['-u', win], { encoding: 'utf8' }).trim()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const q = (s) => `'${String(s).replace(/'/g, "''")}'`
async function waitFor(fn, ms, every = 150) {
  for (let i = Math.ceil(ms / every); i > 0; i--) {
    const v = await fn()
    if (v) return v
    await sleep(every)
  }
  return fn()
}

const givenApp = process.env.JARVIS_LIVE_APP ?? ''
if (!givenApp && !existsSync('release/win-unpacked/JARVIS.exe')) {
  console.error('No packaged app. Run `npm run desktop:pack` first.')
  process.exit(1)
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const runWin = `${ps('[IO.Path]::GetTempPath()').replace(/\\$/, '')}\\jarvis-voice-${stamp}`
const run = toWsl(runWin)
mkdirSync(path.join(run, 'profile'), { recursive: true })
console.log(`run folder: ${runWin}`)
const appWin = givenApp || `${runWin}\\app`
if (!givenApp) cpSync('release/win-unpacked', path.join(run, 'app'), { recursive: true })
console.log(`app: ${appWin}`)
const profile = path.join(run, 'profile')
writeFileSync(path.join(profile, 'always-ready.json'), JSON.stringify({ enabled: false, startWithWindows: false }))

const checks = []
const facts = {}
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok })
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== '' ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`)
}
const section = (t) => console.log(`\n${t}`)

const events = () => {
  try {
    return readFileSync(path.join(profile, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  } catch {
    return []
  }
}
let seq = 0
async function ask(cmd, timeout = 15000) {
  await waitFor(() => !existsSync(path.join(profile, 'command.json')), 4000)
  const before = events().filter((e) => e.type === cmd.cmd).length
  seq++
  writeFileSync(path.join(profile, 'command.json'), JSON.stringify({ ...cmd, seq }))
  const ev = await waitFor(() => events().filter((e) => e.type === cmd.cmd)[before], timeout)
  return ev ? (ev.result ?? ev) : null
}
const procs = () =>
  ps(`Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like ${q(`${appWin}\\*`)} } | ForEach-Object { $_.ProcessId }`).split('\n').filter(Boolean)

const played = async () => (await ask({ cmd: 'read-tts' }))?.played ?? []
const after = (list, n) => list.slice(n)
const overlapping = (list) => list.some((a, i) => list.some((b, j) => i !== j && a.started && b.started && a.started < b.ended - 30 && b.started < a.ended - 30))

async function speakAndGet(lines, speakers = 1, timeout = 90000) {
  const n = (await played()).length
  const t0 = Date.now()
  await ask({ cmd: 'voice-say', lines, speakers }, timeout)
  const list = await played()
  return { list: after(list, n), ms: Date.now() - t0, all: list }
}

ps(`Start-Process -FilePath ${q(`${appWin}\\JARVIS.exe`)} -ArgumentList ${q(`--always-ready-test=${runWin}\\profile`)}`)
await waitFor(() => events().some((e) => e.type === 'window-created'), 30000)

try {
  section('Start-up: intro, loading screen, model load')
  await waitFor(async () => (await ask({ cmd: 'read-page-state' }, 4000))?.mark, 15000, 500)
  const powered = Date.now()
  await ask({ cmd: 'power-on' })
  const boots = await waitFor(async () => ((await ask({ cmd: 'read-page-state' }, 3000))?.boot === false ? Date.now() : 0), 30000, 300)
  facts.loadingScreenMs = boots - powered
  check('loading screen lasted its six seconds, and did not wait for the voice', facts.loadingScreenMs >= 6000 && facts.loadingScreenMs < 13000, `${facts.loadingScreenMs} ms`)
  const ready = await waitFor(async () => {
    const s = await ask({ cmd: 'voice-state' })
    return s?.status === 'ready' || s?.status === 'failed' ? s : null
  }, 150000, 400)
  check('voice engine loaded', ready?.status === 'ready', ready?.failure || `${ready?.loadMs} ms (load plus first generation)`)
  facts.engineLoadMs = ready?.loadMs
  const intro = (await played())[0]
  check('the intro played, at once, from its recording', intro && intro.chars > 20 && intro.started - intro.asked < 2500, intro)
  facts.introEnded = intro && intro.ended
  check('the intro finished on its own', intro && intro.ended - intro.started >= 3500 && intro.ended - intro.started < 6500, intro && `${intro.ended - intro.started} ms`)

  section('First reply, then later replies')
  const first = await speakAndGet(['Yes, sir?'])
  const f = first.list[0]
  facts.firstReplyMs = f?.started - f?.asked
  check('first reply started promptly', facts.firstReplyMs < 4000, `${facts.firstReplyMs} ms`)
  const memoryAfterFirst = await ask({ cmd: 'voice-state' })
  facts.memory = { workingSetMB: memoryAfterFirst?.memoryMB, privateMB: memoryAfterFirst?.privateMB }
  facts.device = memoryAfterFirst?.device

  const lines = [
    'Good evening, sir. JARVIS systems are online.',
    'Diagnostic trouble code P0301 indicates a cylinder-one misfire.',
    'Registration Golf Kilo five three Uniform Juliett Lima.',
    'Battery voltage is twelve point six volts.',
    'I’ve prepared the customer and vehicle record for your confirmation.',
  ]
  const five = await speakAndGet(lines, 1, 90000)
  check('all five preview lines spoken', five.list.length >= 6, `${five.list.length} pieces`)
  check('every piece used the JARVIS voice', five.list.length > 0 && five.list.every((e) => e.engine === 'jarvis'))
  const firstPiece = five.list[0]
  facts.laterFirstSoundMs = firstPiece?.started - firstPiece?.asked
  facts.pieces = five.list.map((e) => ({ chars: e.chars, askedToSoundMs: e.started - e.asked, genMs: e.genMs, playMs: e.ended - e.started, gapBeforeMs: 0 }))
  for (let i = 1; i < five.list.length; i++) {
    const p = facts.pieces[i]
    p.gapBeforeMs = five.list[i].started - five.list[i - 1].ended
    // Where the gap went: waiting for the audio (generation) past the end of the last piece, or the planned pause.
    p.waitAudioMs = Math.max(0, five.list[i].ready - five.list[i - 1].ended)
    p.plannedPauseMs = five.list[i].pause
  }
  facts.gapSummary = facts.pieces.slice(1).map((p) => `${p.gapBeforeMs}=${p.waitAudioMs > p.plannedPauseMs ? `audio ${p.waitAudioMs}` : `pause ${p.plannedPauseMs}`}`).join(', ')
  console.log('     gaps', facts.gapSummary)
  console.log('    ', JSON.stringify(facts.pieces))
  console.log('     stages', JSON.stringify((await ask({ cmd: 'voice-state' }))?.timings))
  check('no sentence was cut short', five.list.every((e) => e.ended - e.started > 700), five.list.map((e) => e.ended - e.started))
  check('no long silence between pieces', facts.pieces.slice(1).every((p) => p.gapBeforeMs < 6000), facts.pieces.map((p) => p.gapBeforeMs))
  check('later reply starts promptly once warm', facts.laterFirstSoundMs < 4000, `${facts.laterFirstSoundMs} ms`)

  section('Never two voices at once')
  const two = await speakAndGet(['Battery voltage is twelve point six volts.', 'Coolant temperature is normal.'], 2, 60000)
  check('two speakers at once took turns', two.list.length === 4 && !overlapping(two.list), two.list.length)
  check('nothing ever played on top of anything else', (await ask({ cmd: 'read-tts' })).maxPlaying === 1)

  section('Cancelling')
  const countBefore = (await played()).length
  writeFileSync(path.join(profile, 'command.json'), JSON.stringify({ cmd: 'voice-say', lines: ['This sentence will be cut off part of the way through by the test.', 'This sentence must never be heard.', 'Neither must this one.'], speakers: 1 }))
  await waitFor(async () => (await ask({ cmd: 'read-tts' }, 3000))?.lastText?.startsWith('This sentence will'), 15000, 300)
  await sleep(1200)
  await ask({ cmd: 'voice-stop' })
  await sleep(6000)
  const cancelledList = after(await played(), countBefore)
  check('the cancelled lines stayed cancelled', cancelledList.length <= 1, cancelledList.length)
  check('speech stopped when told', cancelledList.every((e) => e.ended - e.started < 4000), cancelledList.map((e) => e.ended - e.started))
  const again = await speakAndGet(['Standing by.'])
  check('speech works after cancelling', again.list.length === 1 && again.list[0].engine === 'jarvis')

  section('Settings')
  await ask({ cmd: 'open-settings' })
  await sleep(600)
  const ui = await ask({ cmd: 'voice-ui' })
  check('one label and one preview button, no choices', ui && /JARVIS Voice/.test(ui.text) && ui.controls === 0 && ui.buttons.length === 1, ui)
  const beforePreview = (await played()).length
  const clicked = await ask({ cmd: 'voice-preview-click' })
  check('preview button pressed', clicked === 'Preview JARVIS Voice', clicked)
  await waitFor(async () => (await played()).length >= beforePreview + 6, 90000, 600)
  // Long lines may be more pieces now: wait until nothing new has played for five seconds.
  for (let n = -1, m = (await played()).length; n !== m; n = m, await sleep(5000), m = (await played()).length);
  const preview = after(await played(), beforePreview)
  check('preview spoke the five lines in the JARVIS voice', preview.length >= 6 && preview.every((e) => e.engine === 'jarvis'), preview.length)

  section('Close to tray and back')
  const memTray = await ask({ cmd: 'voice-state' })
  await ask({ cmd: 'close-window' })
  await waitFor(async () => (await ask({ cmd: 'window-state' }, 3000))?.visible === false, 8000, 300)
  const hidden = await ask({ cmd: 'voice-state' })
  check('the model stays loaded in the tray', hidden?.status === 'ready' && hidden?.running, hidden?.status)
  facts.memoryInTrayMB = hidden?.memoryMB
  await ask({ cmd: 'tray-open' })
  await waitFor(async () => (await ask({ cmd: 'window-state' }, 3000))?.visible === true, 8000, 300)
  await sleep(1000)
  const back = await speakAndGet(['Welcome back, sir.'], 1, 20000)
  check('voice works after restoring from the tray', back.list.length === 1 && back.list[0].engine === 'jarvis', back.list.length)
  const finalState = await ask({ cmd: 'voice-state' })
  facts.device = finalState?.device
  facts.timings = finalState?.timings
  check('still the one engine process', finalState?.status === 'ready', finalState?.status)
  facts.totalMemoryMB = finalState?.processes
  facts.memoryAtRestore = memTray?.memoryMB

  section('Exit')
  const t = Date.now()
  await ask({ cmd: 'tray-exit' }, 2000)
  const gone = await waitFor(() => procs().length === 0, 20000, 400)
  check('JARVIS and the voice engine exited', gone, `${Date.now() - t} ms, ${procs().length} left`)
  facts.exitMs = Date.now() - t
} finally {
  writeFileSync(path.join(run, 'facts.json'), JSON.stringify(facts, null, 1))
  if (procs().length) {
    try {
      writeFileSync(path.join(profile, 'command.json'), JSON.stringify({ cmd: 'quit' }))
    } catch {
      /* it may already be gone */
    }
  }
}

const failed = checks.filter((c) => !c.ok)
console.log(`\nfacts: ${JSON.stringify(facts)}\n\n${checks.length - failed.length}/${checks.length} passed`)
process.exit(failed.length ? 1 : 0)
