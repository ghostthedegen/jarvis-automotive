/**
 * Does a command spoken after "Hi Jarvis" actually arrive? Tested on the real
 * packaged app (release/win-unpacked) through this PC's real microphone.
 *
 *   npm run desktop:pack && node desktop/scripts/voice-pickup-live-win.mjs
 *
 * Runs from WSL, in a fresh %TEMP%\jarvis-voice-pickup-<time> folder: a copy
 * of the app, its own profile (--always-ready-test) and its own garage
 * workbook. The installed JARVIS and its data are not touched; nothing is
 * saved (every preview is cancelled).
 *
 * THIS PLAYS SPEECH THROUGH THE SPEAKERS, synthesised by a Windows voice, so
 * the app hears it through the real microphone. Not a person: a pass says the
 * pipeline delivers the words, not that every voice in every room is heard.
 *
 * voice-live-win.mjs always waits for the wake chime, and from the tray says
 * "Hi Jarvis" a second time once the window is up. People do neither. This
 * covers what they do: the command straight after the wake phrase, in one
 * breath or after a short pause, from the tray and with the window open; a
 * command with a pause in the middle; and, after each reply, that his own
 * read-back did not come back as a second command.
 */

import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const ps = (script, { allowFail = false } = {}) => {
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', cwd: '/mnt/c', maxBuffer: 16 * 1024 * 1024 })
      .replace(/\r/g, '')
      .trim()
  } catch (err) {
    if (allowFail) return ''
    throw err
  }
}
const toWsl = (win) => execFileSync('wslpath', ['-u', win], { encoding: 'utf8' }).trim()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const q = (s) => `'${String(s).replace(/'/g, "''")}'`

if (!existsSync('release/win-unpacked/JARVIS.exe')) {
  console.error('No packaged app. Run `npm run desktop:pack` first.')
  process.exit(1)
}
if (ps("@(Get-Process JARVIS, JarvisWake -ErrorAction SilentlyContinue).Count") !== '0') {
  console.error('JARVIS (or its wake listener) is running. Quit it from the tray first: two would share the microphone.')
  process.exit(1)
}

const only = (process.argv.find((a) => a.startsWith('--only=')) ?? '').slice(7).split(',').filter(Boolean)
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const runWin = `${ps('[IO.Path]::GetTempPath()').replace(/\\$/, '')}\\jarvis-voice-pickup-${stamp}`
const run = toWsl(runWin)
mkdirSync(run, { recursive: true })
console.log(`run folder: ${runWin}`)
cpSync('release/win-unpacked', path.join(run, 'app'), { recursive: true })
const exeWin = `${runWin}\\app\\JARVIS.exe`

const results = []
function record(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail })
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== '' ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`)
}

// -- speech (SSML, so a pause is part of one continuous clip) -------------------

const VOICE = 'George' // en-GB
const PLATE = 'G K five three U J L.'
const ssml = (body) =>
  `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en-GB">${body}</speak>`
const CLIPS = {
  hi: ssml('Hi Jarvis.'),
  plate: ssml(`Add number plate ${PLATE}`),
  hiPlate: ssml(`Hi Jarvis, add number plate ${PLATE}`),
  hiPausePlate: ssml(`Hi Jarvis. <break time="1500ms"/> Add number plate ${PLATE}`),
  long: ssml('Add James Wilson, phone 07700 900123. <break time="1600ms"/> Registration G K fifty three U J L.'),
}
mkdirSync(path.join(run, 'clips'), { recursive: true })
writeFileSync(path.join(run, 'clips.json'), JSON.stringify(Object.entries(CLIPS).map(([id, text]) => ({ id, text }))))
writeFileSync(
  path.join(run, 'speak.ps1'),
  `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Media.SpeechSynthesis.SpeechSynthesizer,Windows.Media.SpeechSynthesis,ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.Streams.DataReader,Windows.Storage.Streams,ContentType=WindowsRuntime] | Out-Null
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Await($op, $type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }
$s = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
foreach ($v in [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices) { if (($v.DisplayName -replace '^Microsoft ', '') -eq '${VOICE}') { $s.Voice = $v } }
foreach ($c in (Get-Content '${runWin}\\clips.json' -Raw | ConvertFrom-Json)) {
  $st = Await ($s.SynthesizeSsmlToStreamAsync($c.text)) ([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
  $rd = New-Object Windows.Storage.Streams.DataReader($st.GetInputStreamAt(0))
  Await ($rd.LoadAsync([uint32]$st.Size)) ([uint32]) | Out-Null
  $buf = New-Object byte[] $st.Size; $rd.ReadBytes($buf)
  [IO.File]::WriteAllBytes('${runWin}\\clips\\' + $c.id + '.wav', $buf)
}
"spoken: " + (Get-ChildItem '${runWin}\\clips').Count`,
)
console.log(execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', `${runWin}\\speak.ps1`], { encoding: 'utf8', cwd: '/mnt/c' }).trim())
const say = (id) => ps(`(New-Object Media.SoundPlayer ${q(`${runWin}\\clips\\${id}.wav`)}).PlaySync()`)

// -- the app ---------------------------------------------------------------------

const profile = { dir: path.join(run, 'profile'), win: `${runWin}\\profile` }
mkdirSync(profile.dir, { recursive: true })
writeFileSync(path.join(profile.dir, 'always-ready.json'), JSON.stringify({ enabled: true, startWithWindows: false }))

const launch = () => ps(`(Start-Process -FilePath ${q(exeWin)} -ArgumentList ${q(`--always-ready-test=${profile.win}`)} -PassThru).Id`)
function events() {
  try {
    return readFileSync(path.join(profile.dir, 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  } catch {
    return []
  }
}
const nowMs = () => Number(ps('[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()'))
const since = (t) => events().filter((e) => e.t >= t)
async function waitFor(fn, ms, every = 500) {
  for (let i = Math.ceil(ms / every); i > 0; i--) {
    const v = await fn()
    if (v) return v
    await sleep(every)
  }
  return fn()
}
async function ask(cmd, extra = {}, ms = 10000) {
  const t = nowMs()
  writeFileSync(path.join(profile.dir, 'command.json'), JSON.stringify({ cmd, ...extra }))
  return (await waitFor(() => since(t).find((e) => e.type === cmd), ms))?.result
}
const voice = () => ask('read-voice')
const typed = async (text) => {
  await ask('type-text', { text })
  await sleep(2500)
}
const procs = (name) => Number(ps(`@(Get-Process ${name} -ErrorAction SilentlyContinue | Where-Object { $_.Path -like ${q(`${runWin}\\app\\*`)} }).Count`, { allowFail: true }) || 0)

async function ready() {
  await waitFor(async () => (await ask('power-on')) !== undefined, 60000, 2000)
  return waitFor(async () => {
    const v = await voice()
    return v?.voice?.running && v?.stt?.status === 'ready' && /Ready|Waiting for/.test(v.input ?? '') ? v : null
  }, 180000, 2000)
}
const previewWith = (text, ms) => waitFor(async () => ((await voice())?.preview ?? '').includes(text) && (await voice()), ms, 1000)
const quiet = () => waitFor(async () => (await voice())?.voice?.mode !== 'guard', 40000, 700)
async function clearPreview() {
  if ((await voice())?.preview) await typed('cancel')
  await quiet()
}
/** The chip says he is listening (the wake was heard by the page). */
const listening = (ms) =>
  waitFor(async () => {
    const r = await voice()
    return r?.chip && /LISTENING|HEARING|UNDERSTANDING/.test(r.chip) ? r : null
  }, ms, 500)

/** Where a missing command went: the voice loop's own counters. */
const why = (v) => {
  const d = v?.voice ?? {}
  // Counts and states only. The microphone also hears whoever else is in the
  // room, so no recognised text is written to the report.
  const n = (t) => (t ? String(t).trim().split(/\s+/).length : 0)
  return { accepted: d.accepted, wakes: d.wakes, sessions: d.sessions, lastHeardWords: n(d.heard), chip: v?.chip ?? null, input: v?.input ?? null, previewShown: Boolean(v?.preview) }
}

/** One command; then, once he has read it back and gone quiet, no second
 *  utterance may have arrived — that would be his own voice taken as yours. */
async function expectPlate(name, acceptedBefore) {
  const v = await previewWith('GK53 UJL', 45000)
  record(name, v, v ? '' : why(await voice()))
  if (v) {
    await quiet()
    await sleep(5000)
    const after = await voice()
    const extra = (after?.voice?.accepted ?? 0) - acceptedBefore
    record(`${name}: his read-back not taken as a command`, extra === 1, { utterances: extra })
  }
  await clearPreview()
}

async function toTray() {
  await clearPreview()
  const t = nowMs()
  await ask('close-window')
  const released = await waitFor(() => since(t).find((e) => e.type === 'window-released'), 15000)
  const resumed = await waitFor(() => since(t).find((e) => e.type === 'listener' && e.state === 'listening'), 20000)
  await sleep(3000)
  return released && resumed
}

/** From the tray: play `clip` (which starts with the wake phrase) and wait for
 *  the window. Retried only if the background listener missed the phrase. */
async function trayWake(clip) {
  for (let i = 0; i < 3; i++) {
    const t = nowMs()
    say(clip)
    const opened = await waitFor(() => since(t).find((e) => e.type === 'window-created' && e.woken), 8000)
    if (opened) return { attempt: i + 1, at: t }
    await sleep(3000)
  }
  return null
}
async function windowBack() {
  return waitFor(async () => {
    const r = await voice()
    return r?.voice?.running && r?.stt?.status === 'ready' ? r : null
  }, 180000, 1000)
}

const want = (id) => !only.length || only.includes(id)

// -- scenarios -------------------------------------------------------------------

launch()
console.log('\nstart-up')
const first = await ready()
record('powered on, speech model loaded, Voice Input reads Ready', first, first?.input)
await ask('garage-create')
await sleep(2000)

console.log('\nwindow open')
for (const [id, clip, name] of [
  ['W1', 'hiPlate', 'window open: "Hi Jarvis, add number plate …" in one breath'],
  ['W2', 'hiPausePlate', 'window open: "Hi Jarvis." 1.5s pause, then the command'],
]) {
  if (!want(id)) continue
  await quiet()
  await sleep(1500)
  const before = (await voice())?.voice?.accepted ?? 0
  say(clip)
  await expectPlate(`${id} ${name}`, before)
}
if (want('W3')) {
  await quiet()
  await sleep(1500)
  const before = (await voice())?.voice?.accepted ?? 0
  say('hi')
  const l = await listening(15000)
  record('W3 window open: "Hi Jarvis" heard by the page', l, l ? '' : why(await voice()))
  await sleep(1200)
  say('plate')
  await expectPlate('W3 window open: command after the wake chime', before)
}
if (want('L1')) {
  await quiet()
  await sleep(1500)
  const before = (await voice())?.voice?.accepted ?? 0
  say('hi')
  await listening(15000)
  await sleep(1200)
  say('long')
  const v = await previewWith('James Wilson', 45000)
  const whole = v && /GK53 UJL/.test(v.preview) && /07700 900123/.test(v.preview)
  record('L1 a long command with a 1.6s pause in the middle arrives whole', whole, whole ? '' : { ...why(await voice()), plate: Boolean(v && /GK53 UJL/.test(v.preview)), phone: Boolean(v && /07700 900123/.test(v.preview)) })
  const after = await voice()
  record('L1: delivered as one utterance', (after?.voice?.accepted ?? 0) - before === 1, { utterances: (after?.voice?.accepted ?? 0) - before })
  await clearPreview()
}

console.log('\nfrom the tray')
for (const [id, clip, name] of [
  ['T1', 'hiPlate', 'tray: "Hi Jarvis, add number plate …" in one breath'],
  ['T2', 'hiPausePlate', 'tray: "Hi Jarvis." 1.5s pause, then the command'],
]) {
  if (!want(id)) continue
  record(`${id}: closed to the tray, listener has the microphone`, await toTray())
  const woke = await trayWake(clip)
  record(`${id}: the background listener opened the window`, woke, woke ?? '')
  if (!woke) continue
  const back = await windowBack()
  record(`${id}: microphone live again after reopening`, back, back?.input)
  await expectPlate(`${id} ${name}`, 0)
}
if (want('T3')) {
  record('T3: closed to the tray, listener has the microphone', await toTray())
  const woke = await trayWake('hi')
  record('T3: the background listener opened the window', woke, woke ?? '')
  if (woke) {
    await windowBack()
    // As a person who waits: for the greeting to finish.
    // The greeting is about a second; the voice loop's mode readout only
    // updates when a segment starts, so it cannot say when he has finished.
    await listening(30000)
    await sleep(2500)
    say('plate')
    await expectPlate('T3 tray: waits for "Yes, sir?", then the command', 0)
  }
}

await ask('quit')
await waitFor(() => procs('JARVIS') === 0 && procs('JarvisWake') === 0, 20000)

const failed = results.filter((c) => !c.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
writeFileSync(path.join(run, 'report.json'), JSON.stringify({ results }, null, 2))
process.exit(failed.length ? 1 : 0)
