/**
 * Voice input and spoken registrations, tested on the real packaged app
 * (release/win-unpacked) through this PC's real microphone.
 *
 *   npm run desktop:pack && node desktop/scripts/voice-live-win.mjs
 *
 * Runs from WSL. Everything happens in a fresh %TEMP%\jarvis-voice-live-<time>
 * folder: a copy of the app, its own profile (--always-ready-test) and its own
 * garage workbook with made-up customers. The installed JARVIS and its data
 * are not touched.
 *
 * THIS PLAYS SPEECH THROUGH THE SPEAKERS for a few minutes, synthesised by the
 * Windows voices, so the app hears it through the real microphone: the real
 * capture path (device, driver, Windows' processing, the app's own detector
 * and on-device recogniser). It is not a person: a pass here says the pipeline
 * works end to end, not that every voice in every room will be understood.
 *
 * Covers: typed registrations as the baseline; "Hi Jarvis" with the window
 * open, and the background listener standing down while the window listens;
 * spoken plates, spelled and as digits; the customer-and-vehicle command; a
 * misheard plate corrected, and a preview cancelled; a duplicate refused;
 * closing to the tray and waking it again; and the records after a restart.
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

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const runWin = `${ps('[IO.Path]::GetTempPath()').replace(/\\$/, '')}\\jarvis-voice-live-${stamp}`
const run = toWsl(runWin)
mkdirSync(run, { recursive: true })
console.log(`run folder: ${runWin}`)
cpSync('release/win-unpacked', path.join(run, 'app'), { recursive: true })
const exeWin = `${runWin}\\app\\JARVIS.exe`

const checks = []
function check(name, ok, detail = '') {
  checks.push({ name, ok: !!ok, detail })
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== '' ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`)
}
const section = (title) => console.log(`\n${title}`)

// -- speech ----------------------------------------------------------------------

const VOICE = 'George' // en-GB
const CLIPS = {
  hi: 'Hi Jarvis.',
  plate: 'Add number plate G K five three U J L.',
  correct: "No, it's G K five three U J M.",
  cancel: 'Cancel.',
  both: 'Add James Wilson, phone 07700 900123, registration G K fifty three U J L.',
  confirm: 'Confirm.',
  owned: "James Wilson's car registration is B D five one S M R.",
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
  $st = Await ($s.SynthesizeTextToStreamAsync($c.text)) ([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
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
const records = () => ask('garage-records')
const procs = (name) => Number(ps(`@(Get-Process ${name} -ErrorAction SilentlyContinue | Where-Object { $_.Path -like ${q(`${runWin}\\app\\*`)} }).Count`, { allowFail: true }) || 0)

/** Powered on, model loaded, listening for its name. */
async function ready() {
  await waitFor(async () => (await ask('power-on')) !== undefined, 60000, 2000)
  return waitFor(async () => {
    const v = await voice()
    return v?.voice?.running && v?.stt?.status === 'ready' && /Ready|Waiting for/.test(v.input ?? '') ? v : null
  }, 180000, 2000)
}
/** The preview on screen once it mentions `text` (null after `ms`). */
const previewWith = (text, ms = 40000) => waitFor(async () => ((await voice())?.preview ?? '').includes(text) && (await voice()), ms, 1000)
/** He has finished talking: what is said now is heard as the user, as a person would wait for. */
const quiet = () => waitFor(async () => (await voice())?.voice?.mode !== 'guard', 40000, 700)
/** No change left waiting from an earlier scenario. */
async function clearPreview() {
  if ((await voice())?.preview) await typed('cancel')
}
/** Say "Hi Jarvis" until he is listening (a synthetic voice is not always heard first time). */
async function wake() {
  await quiet()
  await sleep(1500)
  for (let i = 0; i < 3; i++) {
    const before = (await voice())?.voice?.wakes ?? 0
    say('hi')
    const v = await waitFor(async () => {
      const r = await voice()
      return r?.chip && /LISTENING|HEARING|UNDERSTANDING/.test(r.chip) ? r : null
    }, 15000, 700)
    if (v) {
      // The wake chime, then the command.
      await sleep(1200)
      return { heard: true, attempt: i + 1, pageWakes: (v.voice?.wakes ?? 0) - before }
    }
    await sleep(3000)
  }
  return { heard: false }
}

// -- scenarios -------------------------------------------------------------------

launch()
section('1. Start-up and the microphone indicator')
const first = await ready()
check('powered on, speech model loaded, Voice Input reads Ready', first, first?.input)
const created = await ask('garage-create')
check('a test workbook of its own', created?.ok, created)
await sleep(2000)
const paused = since(0).filter((e) => e.type === 'listener').at(-1)
check('the background listener stands down while the window listens', paused?.state === 'paused' && paused?.detail === 'window', paused)

section('2. Typed registration (baseline)')
await typed('Add James Wilson, phone 07700 900123, registration GK53 UJL')
let v = await previewWith('GK53 UJL', 15000)
check('typed: one combined preview, customer and vehicle', v && /James Wilson/.test(v.preview) && /07700 900123/.test(v.preview), v?.preview)
await typed('cancel')
await sleep(1500)
v = await voice()
check('typed: cancelled, nothing on screen to confirm', !v?.preview, v?.preview)
let recs = await records()
check('typed: nothing was saved', recs?.customers?.length === 0 && recs?.vehicles?.length === 0, recs)

section('3. Spoken, with the window open')
let w = await wake()
check('"Hi Jarvis" heard by the window itself', w.heard, w)
say('plate')
v = await previewWith('GK53 UJL')
check('spoken letters and digits: "G K five three U J L" → GK53 UJL', v, v?.messages?.slice(-2))
check('the plate is read back before saving', v && v.messages.some((m) => /registration as G K 5 3 U J L/.test(m)), v?.messages?.slice(-2))
await sleep(4000)
w = await wake()
say('correct')
v = await previewWith('GK53 UJM')
check('a misheard plate corrected by voice: "No, it\'s … U J M" → GK53 UJM', v, v?.messages?.slice(-2))
await sleep(4000)
w = await wake()
say('cancel')
const cancelled = await waitFor(async () => !(await voice())?.preview, 25000, 1000)
check('cancelled by voice, preview gone', cancelled)
recs = await records()
check('nothing saved by the cancelled preview', recs?.vehicles?.length === 0, recs)

section('4. Customer and vehicle in one spoken sentence')
await quiet()
await clearPreview()
w = await wake()
say('both')
v = await previewWith('GK53 UJL', 50000)
check('one preview for the customer and the vehicle', v && /James Wilson/.test(v.preview), v?.preview ?? v?.messages?.slice(-2))
const heardBoth = v?.voice?.heard
console.log(`        heard: ${heardBoth}`)
await sleep(4000)
w = await wake()
say('confirm')
let saved = await waitFor(async () => (await records())?.vehicles?.length === 1, 25000, 1500)
if (!saved) {
  console.log('        spoken "Confirm" not acted on; confirming by typing')
  await typed('confirm')
  saved = await waitFor(async () => (await records())?.vehicles?.length === 1, 10000, 1000)
}
recs = await records()
check('saved: James Wilson with GK53 UJL linked', recs?.customers?.length === 1 && recs.vehicles[0]?.registration === 'GK53 UJL', recs)
v = await voice()
check('"Saved" only after the workbook said so', v?.messages?.some((m) => /Saved, sir/.test(m)), v?.messages?.slice(-2))

section('5. The same registration again is refused')
await typed('Add number plate GK53UJL')
v = await previewWith('GK53 UJL', 15000)
check('duplicate registration blocked', v && /already recorded|already on/.test(v.preview), v?.preview)
await typed('cancel')

section('6. Close to the tray, then "Hi Jarvis"')
await quiet()
await clearPreview()
let t = nowMs()
await ask('close-window')
const released = await waitFor(() => since(t).find((e) => e.type === 'window-released'), 15000)
check('closed to the tray: window and its microphone released', released)
const resumed = await waitFor(() => since(t).find((e) => e.type === 'listener' && e.state === 'listening'), 20000)
check('the background listener has the microphone back', resumed)
await sleep(3000)
t = nowMs()
let opened = null
for (let i = 0; i < 4 && !opened; i++) {
  say('hi')
  opened = await waitFor(() => since(t).find((e) => e.type === 'window-created' && e.woken), 8000)
}
check('"Hi Jarvis" from the tray opens the window', opened)
const back = await waitFor(async () => {
  const r = await voice()
  return r?.voice?.running && r?.stt?.status === 'ready' ? r : null
}, 180000, 2000)
check('after reopening, the microphone is live again', back, back?.input)
await quiet()
w = await wake()
say('owned')
v = await previewWith('BD51 SMR', 50000)
check('spoken after reopening: "James Wilson\'s car registration is B D five one S M R"', v, v?.messages?.slice(-2) ?? v)
if (v) {
  await typed('confirm')
  await waitFor(async () => (await records())?.vehicles?.length === 2, 10000, 1000)
}

section('7. After a restart')
await ask('quit')
await waitFor(() => procs('JARVIS') === 0, 20000)
launch()
await ready()
recs = await records()
check('records read back from the workbook after a restart', recs?.customers?.length === 1 && recs.vehicles.map((x) => x.registration).sort().join(',') === 'BD51 SMR,GK53 UJL', recs)
await ask('quit')
await waitFor(() => procs('JARVIS') === 0 && procs('JarvisWake') === 0, 20000)

const failed = checks.filter((c) => !c.ok)
console.log(`\n${checks.length - failed.length}/${checks.length} passed`)
writeFileSync(path.join(run, 'report.json'), JSON.stringify({ checks }, null, 2))
process.exit(failed.length ? 1 : 0)
