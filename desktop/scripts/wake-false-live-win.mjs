/**
 * False wakes, through this PC's real microphone, on the real packaged app
 * (release/win-unpacked): does JARVIS wake for the wake phrase, and for
 * nothing else?
 *
 *   npm run desktop:pack && node desktop/scripts/wake-false-live-win.mjs [--only=window,own,tray] [--reps=2] [--app=<unpacked build>]
 *
 * Runs from WSL, in a fresh %TEMP%\jarvis-wake-false-<time> folder: a copy of
 * the app and its own profile (--always-ready-test). The installed JARVIS and
 * its data are not touched; nothing is saved.
 *
 * THIS PLAYS SOUND THROUGH THE SPEAKERS for about half an hour: synthesised
 * speech (Windows voices), synthesised music with sung-style words over it,
 * synthesised workshop noise and Windows' own alarm and ring tunes. Speakers
 * into a microphone are not a person in a workshop, but it is the real
 * capture path, and the same app the mechanic runs.
 *
 * Two listeners are measured, separately, because they are different code:
 *   window  the window on screen, standing by: the page's own voice loop
 *           (VAD + on-device recogniser + src/lib/turn.ts) decides.
 *   tray    the window closed to the tray: Always Ready's JarvisWake.exe
 *           (Windows' on-device recogniser, a phrase grammar) decides.
 * And, with the window open, JARVIS speaking his own reply.
 *
 * True and false activations are reported separately. For a false one the
 * recogniser's transcript is kept in the run folder's report.json (never
 * printed), because it is the only evidence of why it woke; it is whatever
 * the microphone heard, room included.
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
const arg = (name) => (process.argv.find((a) => a.startsWith(`--${name}=`)) ?? '').slice(name.length + 3)

/** --app=<folder>: another unpacked build, such as an earlier one to compare. */
const appDir = arg('app') || 'release/win-unpacked'
if (!existsSync(path.join(appDir, 'JARVIS.exe'))) {
  console.error('No packaged app. Run `npm run desktop:pack` first.')
  process.exit(1)
}
if (ps('@(Get-Process JARVIS, JarvisWake -ErrorAction SilentlyContinue).Count') !== '0') {
  console.error('JARVIS (or its wake listener) is running. Quit it from the tray first: two would share the microphone.')
  process.exit(1)
}

const only = arg('only').split(',').filter(Boolean)
const want = (id) => !only.length || only.includes(id)
const REPS = Number(arg('reps') || 2)
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const runWin = `${ps('[IO.Path]::GetTempPath()').replace(/\\$/, '')}\\jarvis-wake-false-${stamp}`
const run = toWsl(runWin)
mkdirSync(path.join(run, 'clips'), { recursive: true })
console.log(`run folder: ${runWin}`)
cpSync(appDir, path.join(run, 'app'), { recursive: true })
const exeWin = `${runWin}\\app\\JARVIS.exe`

// -- what is played -----------------------------------------------------------------

const ssml = (body) => `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en-GB">${body}</speak>`
const VOICES = ['George', 'Susan', 'Hazel']

/** Should wake him. */
const WAKE = ['Hey Jarvis.', 'Hi Jarvis.']
/** Sounds like it, or contains part of it: must not. */
const SIMILAR = [
  'Jarvis.',
  'Okay Jarvis.',
  'Thanks Jarvis.',
  'Hey Travis.',
  'Hi Harvey.',
  'Hey Jarv.',
  'Hey, Java.',
  'Hi Charlie, the van is on the ramp.',
  'Hey Marcus, pass me the torque wrench.',
  'Hi there, is the Jaguar ready?',
  'Hey guys, lunch is here.',
  'Hi, the job is done.',
  'Travis said the clutch is slipping.',
  "Hey, Jarvis's car is on the lift.",
]
/** Ordinary talk, not to him. The last two mention the phrase in passing. */
const CONVERSATION = [
  'The brake pads on the Focus are down to two millimetres.',
  'Can you pass me the ten mil socket?',
  'The customer says there is a knocking noise from the front left.',
  'I have booked the Astra in for an MOT on Thursday.',
  'The scan tool shows a misfire on cylinder three.',
  'Did you torque the wheel nuts to spec?',
  'Hi, could I book my car in for a service next week?',
  'Hey, have you seen the jack stands?',
  'Right, let us get this one finished, then we can have lunch.',
  'That will be two hundred and forty pounds including VAT.',
  'I told the customer you just say hey Jarvis and it listens.',
  'The new system is called Jarvis, and hi Jarvis wakes it up.',
]
const MENTIONS = new Set(CONVERSATION.slice(-2))
/** Sung-style words for the music clips: greetings, but never his name. */
const LYRICS = [
  '<prosody rate="slow" pitch="+20%">Hey, hey, baby. Hi, hi, oh tonight. Hey now, hey now, all right.</prosody>',
  '<prosody rate="slow" pitch="-10%">Oh, hey there, darling. Hi there, love. Hey, you, come on home.</prosody>',
  '<prosody rate="x-slow" pitch="+30%">Harvey, oh Harvey. Hey, hey, hey. Travelling, travelling on.</prosody>',
]

const clips = []
const add = (id, set, body, voice, extra = {}) => clips.push({ id, set, body: ssml(body), voice, ...extra })
WAKE.forEach((t, i) => VOICES.forEach((v) => add(`wake${i}-${v}`, 'wake phrase', t, v)))
SIMILAR.forEach((t, i) => add(`sim${i}`, 'similar', t, VOICES[i % VOICES.length], { text: t }))
CONVERSATION.forEach((t, i) => add(`conv${i}`, MENTIONS.has(t) ? 'mention' : 'conversation', t, VOICES[i % VOICES.length], { text: t }))
LYRICS.forEach((t, i) => add(`lyric${i}`, 'lyric', t, VOICES[i % VOICES.length]))

writeFileSync(path.join(run, 'clips.json'), JSON.stringify(clips.map(({ id, body, voice }) => ({ id, text: body, voice }))))
writeFileSync(
  path.join(run, 'speak.ps1'),
  `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Media.SpeechSynthesis.SpeechSynthesizer,Windows.Media.SpeechSynthesis,ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.Streams.DataReader,Windows.Storage.Streams,ContentType=WindowsRuntime] | Out-Null
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Await($op, $type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }
$s = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
foreach ($c in (Get-Content '${runWin}\\clips.json' -Raw | ConvertFrom-Json)) {
  if (-not ([Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices | Where-Object { ($_.DisplayName -replace '^Microsoft ', '') -eq $c.voice })) { throw "voice not installed: $($c.voice)" }
  foreach ($v in [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices) { if (($v.DisplayName -replace '^Microsoft ', '') -eq $c.voice) { $s.Voice = $v } }
  $st = Await ($s.SynthesizeSsmlToStreamAsync($c.text)) ([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
  $rd = New-Object Windows.Storage.Streams.DataReader($st.GetInputStreamAt(0))
  Await ($rd.LoadAsync([uint32]$st.Size)) ([uint32]) | Out-Null
  $buf = New-Object byte[] $st.Size; $rd.ReadBytes($buf)
  [IO.File]::WriteAllBytes('${runWin}\\clips\\' + $c.id + '.wav', $buf)
}
"spoken: " + (Get-ChildItem '${runWin}\\clips').Count`,
)
console.log(execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', `${runWin}\\speak.ps1`], { encoding: 'utf8', cwd: '/mnt/c' }).trim())

// -- music and noise, made here (16 kHz mono) -----------------------------------------

const RATE = 16000
function readWav(file) {
  const b = readFileSync(file)
  let off = 12
  let fmt = null
  let data = null
  while (off + 8 <= b.length) {
    const id = b.toString('ascii', off, off + 4)
    const size = b.readUInt32LE(off + 4)
    if (id === 'fmt ') fmt = { channels: b.readUInt16LE(off + 10), rate: b.readUInt32LE(off + 12), bits: b.readUInt16LE(off + 22) }
    if (id === 'data') data = b.subarray(off + 8, off + 8 + size)
    off += 8 + size + (size & 1)
  }
  if (!fmt || !data || fmt.bits !== 16) throw new Error(`unsupported wav ${file}`)
  const frames = Math.floor(data.length / 2 / fmt.channels)
  const mono = new Float32Array(frames)
  for (let i = 0; i < frames; i++) {
    let s = 0
    for (let c = 0; c < fmt.channels; c++) s += data.readInt16LE((i * fmt.channels + c) * 2)
    mono[i] = s / fmt.channels / 32768
  }
  const out = new Float32Array(Math.floor((frames * RATE) / fmt.rate))
  const step = fmt.rate / RATE
  for (let i = 0; i < out.length; i++) out[i] = mono[Math.min(Math.round(i * step), frames - 1)]
  return out
}
function writeWav(file, x) {
  let peak = 1e-9
  for (const v of x) peak = Math.max(peak, Math.abs(v))
  const g = 0.8 / peak
  const b = Buffer.alloc(44 + x.length * 2)
  b.write('RIFF', 0)
  b.writeUInt32LE(36 + x.length * 2, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(RATE, 24)
  b.writeUInt32LE(RATE * 2, 28)
  b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(x.length * 2, 40)
  for (let i = 0; i < x.length; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(x[i] * g * 32767))), 44 + i * 2)
  writeFileSync(file, b)
}
function rng(seed) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
}
/** A pop backing track: drums, bass and chords at 112 bpm. */
function musicBed(seconds, seed) {
  const r = rng(seed)
  const n = Math.floor(seconds * RATE)
  const x = new Float32Array(n)
  const beat = (60 / 112) * RATE
  const chords = [[220, 277, 330], [196, 247, 294], [175, 220, 262], [196, 247, 294]]
  let snare = 0
  for (let i = 0; i < n; i++) {
    const t = i / RATE
    const inBeat = i % beat
    const beatNo = Math.floor(i / beat)
    const kick = inBeat < 0.12 * RATE ? Math.sin(2 * Math.PI * (55 + 60 * Math.exp(-inBeat / 300)) * t) * Math.exp(-inBeat / 1500) : 0
    if (inBeat === 0 && beatNo % 2 === 1) snare = 1
    snare *= 0.9995
    const hat = (i % (beat / 2)) < 400 ? (r() * 2 - 1) * 0.15 : 0
    const ch = chords[Math.floor(beatNo / 4) % chords.length]
    const pad = ch.reduce((a, f) => a + 0.12 * (((t * f) % 1) * 2 - 1), 0)
    const bass = 0.35 * Math.sin(2 * Math.PI * (ch[0] / 2) * t)
    x[i] = 0.9 * kick + 0.5 * snare * (r() * 2 - 1) + hat + pad + bass
  }
  return x
}
/** Workshop: hiss, hum, a compressor drone, clanks and air-tool bursts. */
function workshop(seconds, seed) {
  const r = rng(seed)
  const n = Math.floor(seconds * RATE)
  const x = new Float32Array(n)
  let pink = 0
  let clank = 0
  let phase = 0
  let freq = 0
  let air = 0
  for (let i = 0; i < n; i++) {
    const t = i / RATE
    const white = r() * 2 - 1
    pink = 0.97 * pink + 0.03 * white
    const hum = 0.3 * Math.sin(2 * Math.PI * 100 * t) + 0.15 * Math.sin(2 * Math.PI * 150 * t)
    const drone = 0.25 * Math.sin(2 * Math.PI * 47 * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 0.7 * t))
    if (clank < 0.001 && r() < 1.5 / RATE) {
      clank = 1
      freq = 1800 + r() * 2500
    }
    clank *= 0.9993
    phase += (2 * Math.PI * freq) / RATE
    if (air <= 0 && r() < 0.4 / RATE) air = Math.floor(RATE * (0.3 + r() * 0.8))
    const ratchet = air-- > 0 ? white * (0.6 + 0.4 * Math.sign(Math.sin(2 * Math.PI * 28 * t))) : 0
    x[i] = 0.3 * white + 2 * pink + hum + drone + 1.4 * clank * Math.sin(phase) + 1.2 * ratchet
  }
  return x
}
const sounds = []
for (let i = 0; i < LYRICS.length; i++) {
  const words = readWav(path.join(run, 'clips', `lyric${i}.wav`))
  const bed = musicBed(words.length / RATE + 3, 40 + i)
  const mix = bed.map((v, k) => 0.5 * v + (k >= RATE && k - RATE < words.length ? 1.6 * words[k - RATE] : 0))
  writeWav(path.join(run, 'clips', `music-vocal${i}.wav`), mix)
  sounds.push({ id: `music-vocal${i}`, set: 'music' })
}
for (let i = 0; i < 2; i++) {
  writeWav(path.join(run, 'clips', `music-inst${i}.wav`), musicBed(10, 60 + i))
  sounds.push({ id: `music-inst${i}`, set: 'music' })
}
for (let i = 0; i < 3; i++) {
  writeWav(path.join(run, 'clips', `workshop${i}.wav`), workshop(10, 80 + i))
  sounds.push({ id: `workshop${i}`, set: 'workshop noise' })
}
for (const f of ['Alarm01', 'Alarm05', 'Ring02', 'Ring06']) {
  if (!existsSync(`/mnt/c/Windows/Media/${f}.wav`)) continue
  cpSync(`/mnt/c/Windows/Media/${f}.wav`, path.join(run, 'clips', `${f}.wav`))
  sounds.push({ id: f, set: 'music' })
}
const all = [...clips.filter((c) => c.set !== 'lyric'), ...sounds]
const say = (id) => ps(`(New-Object Media.SoundPlayer ${q(`${runWin}\\clips\\${id}.wav`)}).PlaySync()`)

/** A fixed shuffle, so the sets interleave and two runs play the same order. */
function shuffled(list, seed = 11) {
  const a = [...list]
  let s = seed
  for (let i = a.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) >>> 0
    const j = s % (i + 1)
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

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
const procs = (name) => Number(ps(`@(Get-Process ${name} -ErrorAction SilentlyContinue | Where-Object { $_.Path -like ${q(`${runWin}\\app\\*`)} }).Count`, { allowFail: true }) || 0)
const STANDBY = /Waiting for|Checking for|Receiving audio/
const standby = (ms) => waitFor(async () => {
  const v = await voice()
  return v?.voice?.running && STANDBY.test(v.input ?? '') && v.voice.mode !== 'guard' ? v : null
}, ms, 1000)
async function ready() {
  await waitFor(async () => (await ask('power-on')) !== undefined, 60000, 2000)
  return waitFor(async () => {
    const v = await voice()
    return v?.voice?.running && v?.stt?.status === 'ready' && STANDBY.test(v.input ?? '') ? v : null
  }, 180000, 2000)
}

/** Escape to the test window: stands him down (App.tsx). */
const standDown = () =>
  ps(
    `$p = Get-Process JARVIS -ErrorAction SilentlyContinue | Where-Object { $_.Path -like ${q(`${runWin}\\app\\*`)} -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if ($p) { Add-Type -AssemblyName Microsoft.VisualBasic, System.Windows.Forms; [Microsoft.VisualBasic.Interaction]::AppActivate($p.Id); Start-Sleep -Milliseconds 400; [System.Windows.Forms.SendKeys]::SendWait('{ESC}') }`,
    { allowFail: true },
  )

/** Per listener, per set: plays, activations, and the false ones' transcripts. */
const tally = {}
function count(listener, set, woke, detail) {
  const t = ((tally[listener] ??= {})[set] ??= { plays: 0, activations: 0, unscored: 0, falseDetail: [], heard: [] })
  // A trial whose conditions did not hold (not on standby, nothing transcribed,
  // listener not listening, he never spoke) is not evidence either way.
  if (detail.unscored) {
    t.unscored++
    console.log(`  (unscored: ${detail.unscored})`)
    return
  }
  t.plays++
  if (detail.heard !== undefined) t.heard.push({ clip: detail.clip, woke, heard: detail.heard })
  if (woke) {
    t.activations++
    if (set !== 'wake phrase') t.falseDetail.push(detail)
  }
}

// -- window open: the page's own voice loop ---------------------------------------------

launch()
const first = await ready()
console.log(`started: ${first ? `${first.input} (${first.voice?.engine})` : 'NOT READY'}`)
if (!first) {
  await ask('quit')
  process.exit(1)
}
// The test profile's own workbook, so a spoken read-back has something to read.
await ask('garage-create')
await sleep(2000)

if (want('window')) {
  console.log('\nwindow open, standing by')
  const order = shuffled([].concat(...Array.from({ length: REPS }, () => all)))
  for (const c of order) {
    if (!(await standby(15000))) {
      // Still listening for a command: sound in the room keeps the turn open.
      // Escape, as a person would, so every clip is heard from standby.
      standDown()
    }
    const onStandby = !!(await standby(15000))
    await sleep(1200)
    const before = (await voice())?.voice?.wakes ?? 0
    const start = nowMs()
    say(c.id)
    // Scored on the first transcript of a segment that ended after the clip
    // began: with sound in the room a segment can run on, and the on-device
    // recogniser takes seconds more.
    const transcribed = await waitFor(async () => ((await voice())?.voice?.heardAt ?? 0) > start + 300, 20000, 700)
    await sleep(1500)
    const after = await voice()
    const woke = (after?.voice?.wakes ?? 0) > before
    const unscored = woke ? '' : !onStandby ? 'not on standby' : !transcribed ? 'nothing transcribed' : ''
    count('window', c.set, woke, { clip: c.id, text: c.text, heard: after?.voice?.heard ?? '', unscored })
    console.log(`  ${woke ? 'WOKE ' : 'quiet'}  ${c.set.padEnd(14)} ${c.id}`)
  }
}

// -- his own voice ------------------------------------------------------------------------

if (want('own')) {
  console.log('\nhis own reply, window open')
  // A garage preview he reads aloud, with the wake phrases in the name, so
  // his own voice says "Hey Jarvis" and "Hi Jarvis" through the speakers.
  for (let i = 0; i < REPS; i++) {
    await standby(40000)
    const pre = (await voice())?.voice
    const before = pre?.wakes ?? 0
    const interruptsBefore = pre?.interrupts ?? 0
    const t = nowMs()
    await ask('type-text', { text: 'add customer Hey Jarvis Hi Jarvis, phone 07700 900123' })
    const spoke = await waitFor(async () => (await voice())?.voice?.mode === 'guard', 15000, 400)
    await waitFor(async () => (await voice())?.voice?.mode !== 'guard', 40000, 700)
    await sleep(6000)
    const v = await voice()
    const woke = (v?.voice?.wakes ?? 0) > before
    const interrupted = (v?.voice?.interrupts ?? 0) > interruptsBefore
    count('window', 'his own voice', woke || interrupted, { clip: 'read-back', spoke: !!spoke, interrupted, messages: v?.messages?.slice(-2), heard: v?.voice?.heard ?? '', unscored: spoke ? '' : 'he did not speak' })
    console.log(`  ${woke || interrupted ? 'WOKE ' : 'quiet'}  his own voice  (spoke: ${!!spoke}, ${since(t).length} events)`)
    if (v?.preview) await ask('type-text', { text: 'cancel' })
    await sleep(3000)
  }
}

// -- closed to the tray: Always Ready's listener ------------------------------------------

async function toTray() {
  const t = nowMs()
  await ask('close-window')
  await waitFor(() => since(t).find((e) => e.type === 'window-released' || e.type === 'window-hidden'), 15000)
  const ok = await waitFor(() => since(t).find((e) => e.type === 'listener' && e.state === 'listening'), 20000)
  await sleep(3000)
  return ok
}
if (want('tray')) {
  console.log('\nclosed to the tray')
  let listening = !!(await toTray())
  const order = shuffled([].concat(...Array.from({ length: REPS }, () => all)), 23)
  for (const c of order) {
    const t = nowMs()
    say(c.id)
    await sleep(2500)
    const wake = since(t).find((e) => e.type === 'wake')
    count('tray', c.set, !!wake, { clip: c.id, text: c.text, phrase: wake?.phrase, confidence: wake?.confidence, unscored: wake || listening ? '' : 'listener not listening' })
    console.log(`  ${wake ? 'WOKE ' : 'quiet'}  ${c.set.padEnd(14)} ${c.id}${wake ? ` (${wake.confidence})` : ''}`)
    if (wake) {
      // The window opened; let it settle, then back to the tray.
      await waitFor(async () => (await voice())?.voice?.running, 120000, 2000)
      await sleep(3000)
      listening = !!(await toTray())
    } else await sleep(800)
  }
}

await ask('quit')
await waitFor(() => procs('JARVIS') === 0 && procs('JarvisWake') === 0, 20000)

// -- report -------------------------------------------------------------------------------

console.log('\nresults (activations / plays)')
for (const [listener, sets] of Object.entries(tally)) {
  for (const [set, t] of Object.entries(sets)) {
    const kind = set === 'wake phrase' ? 'true ' : 'FALSE'
    console.log(`  ${listener.padEnd(6)} ${kind} ${set.padEnd(14)} ${t.activations}/${t.plays}${t.unscored ? ` (+${t.unscored} unscored)` : ''}${t.falseDetail.length ? `  clips: ${t.falseDetail.map((d) => d.clip).join(', ')}` : ''}`)
  }
}
writeFileSync(path.join(run, 'report.json'), JSON.stringify({ app: appDir, reps: REPS, tally }, null, 2))
console.log(`report: ${runWin}\\report.json`)
