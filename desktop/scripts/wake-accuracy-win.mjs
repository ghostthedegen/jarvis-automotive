/**
 * How well does the Always Ready listener (desktop/wake/JarvisWake.exe) tell
 * "Hey Jarvis" and "Hi Jarvis" from everything else said in a workshop?
 *
 *   node desktop/scripts/wake-accuracy-win.mjs [--variants plain,decoys,decoys-en-US] [--reuse <run folder>]
 *
 * Runs from WSL against the Windows side, in a fresh %TEMP%\jarvis-wake-accuracy-<time>
 * folder:
 *   1. Speaks every phrase below with each Windows voice (the six OneCore voices
 *      and the three desktop SAPI ones, en-GB and en-US, male and female) at
 *      three speaking rates, to 16 kHz WAV.
 *   2. Makes noisy copies: synthetic workshop noise (broadband hiss, mains hum,
 *      a compressor drone and random metallic clanks) mixed in at 10 dB and
 *      5 dB signal-to-noise.
 *   3. Feeds each set to the listener's file mode — the same grammars and the
 *      same accept decision as live listening — with every threshold at zero,
 *      so each candidate's confidence is seen, then sweeps the thresholds here.
 *
 * Synthetic voices are a floor, not a verdict: a real mechanic, a real
 * microphone and a real room are harder. The report says so.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { WAKE_EXE } from './build-wake.mjs'

const ps = (script) =>
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    cwd: '/mnt/c',
    maxBuffer: 64 * 1024 * 1024,
  })
    .replace(/\r/g, '')
    .trim()
const toWsl = (win) => execFileSync('wslpath', ['-u', win], { encoding: 'utf8' }).trim()

const arg = (name) => process.argv.find((a, i) => process.argv[i - 1] === name)

/**
 * Listener configurations compared. Measured and dropped: a dictation grammar
 * as the "anything else" model (it swallowed almost every real wake: 20/135
 * on clean speech) and no garbage model at all (more false wakes than
 * wildcard, no more detections).
 */
const VARIANTS = {
  plain: ['--decoys', 'off'],
  decoys: ['--decoys', 'on'],
  'decoys-en-US': ['--decoys', 'on', '--language', 'en-US'],
}
const variantNames = (arg('--variants') ?? Object.keys(VARIANTS).join(',')).split(',')
/** What JarvisWake.cs ships with for SAPI (file tests always use SAPI); the summary line is at these. */
const SHIPPED = { minConfidence: 0.7, minWordConfidence: 0.4, maxMs: 1500 }

export const POSITIVE = [
  'Hey Jarvis.',
  'Hi Jarvis.',
  'Hey Jarvis, what does fault code P0301 mean?',
  'Hi Jarvis, open the garage records.',
  'Hey Jarvis, add a new customer.',
]

/** The name alone, and things that sound like a wake phrase but are not. */
export const NAME_ONLY = [
  'Jarvis.',
  'Jarvis, are you there?',
  'Jarvis, what time is it?',
  'Okay Jarvis.',
  'Thanks Jarvis.',
]

export const CONFUSABLE = [
  'Hey Travis.',
  'Hi Harvey.',
  'Hey Marcus, pass me the torque wrench.',
  'Hi there, is the Jaguar ready?',
  'Hey, have you seen the jack stands?',
  'Hi Charlie, the van is on the ramp.',
  'Hey guys, lunch is here.',
  'Hi, I am here to collect the Corsa.',
  'Harvey is bringing the Jag in tomorrow.',
  'Travis said the clutch is slipping.',
  'Jarvis Street garage called about the invoice.',
  'Hey, the parts delivery has just arrived.',
  'Hi, could I book my car in for a service next week?',
]

export const CONVERSATION = [
  'The brake pads on the Focus are down to two millimetres.',
  'Can you pass me the ten mil socket?',
  'The customer says there is a knocking noise from the front left.',
  'I have booked the Astra in for an MOT on Thursday.',
  'Check the coolant level before you start it.',
  'The engine light came on again after the service.',
  'We need to order a new timing belt kit.',
  'Put the car on the lift and drain the oil.',
  'That will be two hundred and forty pounds including VAT.',
  'The scan tool shows a misfire on cylinder three.',
  'Did you torque the wheel nuts to spec?',
  'It is pulling to the right under braking.',
  'The battery is reading twelve point two volts.',
  'I will ring the customer when it is ready.',
  'Have we got any five W thirty in stock?',
  'The exhaust is blowing at the manifold.',
  'Let us test drive it after lunch.',
  'There is an oil leak from the rocker cover gasket.',
  'The tyres are worn on the inside edge, so it needs an alignment.',
  'What time is the next booking?',
  'Can you hear that rattle when it idles?',
  'The air con is not blowing cold any more.',
  'I think the alternator is on its way out.',
  'It is very busy today, is it not?',
  'Right, let us get this one finished.',
]

const RATES = [0.85, 1.0, 1.2]

// -- run folder --------------------------------------------------------------

// --reuse listens again to a previous run's clips (same speech, same noise).
const reuse = arg('--reuse')
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const runWin = reuse || `${ps('[IO.Path]::GetTempPath()').replace(/\\$/, '')}\\jarvis-wake-accuracy-${stamp}`
const runDir = toWsl(runWin)
mkdirSync(path.join(runDir, 'raw'), { recursive: true })
console.log(`run folder: ${runWin}${reuse ? ' (reused)' : ''}`)

// -- 1. speech -------------------------------------------------------------------

const phrases = [
  ...POSITIVE.map((t, i) => ({ id: `pos${i}`, set: 'positive', text: t })),
  ...NAME_ONLY.map((t, i) => ({ id: `name${i}`, set: 'name-only', text: t })),
  ...CONFUSABLE.map((t, i) => ({ id: `conf${i}`, set: 'confusable', text: t })),
  ...CONVERSATION.map((t, i) => ({ id: `conv${i}`, set: 'conversation', text: t })),
]
if (!reuse) {
writeFileSync(path.join(runDir, 'phrases.json'), JSON.stringify({ phrases, rates: RATES }))

writeFileSync(
  path.join(runDir, 'speak.ps1'),
  `
$ErrorActionPreference = 'Stop'
$run = '${runWin}'
$spec = Get-Content "$run\\phrases.json" -Raw | ConvertFrom-Json
Add-Type -AssemblyName System.Runtime.WindowsRuntime
Add-Type -AssemblyName System.Speech
[Windows.Media.SpeechSynthesis.SpeechSynthesizer,Windows.Media.SpeechSynthesis,ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.Streams.DataReader,Windows.Storage.Streams,ContentType=WindowsRuntime] | Out-Null
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Await($op, $type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }
$one = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
$n = 0
foreach ($v in [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices) {
  $one.Voice = $v
  $tag = 'onecore-' + ($v.DisplayName -replace '^Microsoft ', '')
  foreach ($p in $spec.phrases) {
    $rates = if ($p.set -eq 'positive') { $spec.rates } else { @(1.0) }
    foreach ($r in $rates) {
      $ssml = "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='$($v.Language)'><prosody rate='$r'>" + [Security.SecurityElement]::Escape($p.text) + "</prosody></speak>"
      $st = Await ($one.SynthesizeSsmlToStreamAsync($ssml)) ([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
      $rd = New-Object Windows.Storage.Streams.DataReader($st.GetInputStreamAt(0))
      Await ($rd.LoadAsync([uint32]$st.Size)) ([uint32]) | Out-Null
      $buf = New-Object byte[] $st.Size
      $rd.ReadBytes($buf)
      [IO.File]::WriteAllBytes("$run\\raw\\$tag~$r~$($p.id).wav", $buf)
      $n++
    }
  }
}
$sapi = New-Object System.Speech.Synthesis.SpeechSynthesizer
$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
foreach ($v in $sapi.GetInstalledVoices()) {
  $sapi.SelectVoice($v.VoiceInfo.Name)
  $tag = 'sapi-' + ($v.VoiceInfo.Name -replace '^Microsoft ', '' -replace ' Desktop$', '')
  foreach ($p in $spec.phrases) {
    $rates = if ($p.set -eq 'positive') { $spec.rates } else { @(1.0) }
    foreach ($r in $rates) {
      $sapi.Rate = [int][Math]::Round(($r - 1.0) * 10)
      $sapi.SetOutputToWaveFile("$run\\raw\\$tag~$r~$($p.id).wav", $fmt)
      $sapi.Speak($p.text)
      $sapi.SetOutputToNull()
      $n++
    }
  }
}
"spoken: $n"
`,
)
console.log(
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', `${runWin}\\speak.ps1`], {
    encoding: 'utf8',
    cwd: '/mnt/c',
  }).trim(),
)
}

// -- 2. normalise and add noise -------------------------------------------------------

/** 16-bit PCM WAV of any rate and channel count -> mono Float32 at 16 kHz. */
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
  if (fmt.rate === 16000) return mono
  const out = new Float32Array(Math.floor((frames * 16000) / fmt.rate))
  const step = fmt.rate / 16000
  for (let i = 0; i < out.length; i++) {
    const x = i * step
    const j = Math.floor(x)
    const f = x - j
    out[i] = mono[j] * (1 - f) + (mono[Math.min(j + 1, frames - 1)] ?? 0) * f
  }
  return out
}

function writeWav(file, samples) {
  const b = Buffer.alloc(44 + samples.length * 2)
  b.write('RIFF', 0)
  b.writeUInt32LE(36 + samples.length * 2, 4)
  b.write('WAVEfmt ', 8)
  b.writeUInt32LE(16, 16)
  b.writeUInt16LE(1, 20)
  b.writeUInt16LE(1, 22)
  b.writeUInt32LE(16000, 24)
  b.writeUInt32LE(32000, 28)
  b.writeUInt16LE(2, 32)
  b.writeUInt16LE(16, 34)
  b.write('data', 36)
  b.writeUInt32LE(samples.length * 2, 40)
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), 44 + i * 2)
  writeFileSync(file, b)
}

/** Deterministic, so two runs hear the same workshop. */
function rng(seed) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
}

function workshopNoise(n, seed) {
  const r = rng(seed)
  const out = new Float32Array(n)
  let pink = 0
  let clank = 0
  let clankPhase = 0
  let clankFreq = 0
  for (let i = 0; i < n; i++) {
    const t = i / 16000
    const white = r() * 2 - 1
    pink = 0.97 * pink + 0.03 * white
    const hum = 0.3 * Math.sin(2 * Math.PI * 100 * t) + 0.15 * Math.sin(2 * Math.PI * 150 * t)
    const drone = 0.25 * Math.sin(2 * Math.PI * 47 * t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * 0.7 * t))
    if (clank < 0.001 && r() < 1 / 16000) {
      clank = 1
      clankFreq = 1800 + r() * 2500
    }
    clank *= 0.9993
    clankPhase += (2 * Math.PI * clankFreq) / 16000
    out[i] = 0.5 * white + 2.5 * pink + hum + drone + 1.2 * clank * Math.sin(clankPhase)
  }
  return out
}

const rms = (x) => Math.sqrt(x.reduce((a, v) => a + v * v, 0) / Math.max(1, x.length))
/** RMS over the loud part only, so leading silence does not flatter the SNR. */
function speechRms(x) {
  const frame = 320
  const levels = []
  for (let i = 0; i + frame <= x.length; i += frame) levels.push(rms(x.subarray(i, i + frame)))
  const peak = Math.max(...levels, 1e-9)
  const loud = levels.filter((l) => l > peak * 0.1)
  return Math.sqrt(loud.reduce((a, l) => a + l * l, 0) / Math.max(1, loud.length))
}

const sets = { clean: 'clean', snr10: 10, snr5: 5 }
for (const name of Object.keys(sets)) mkdirSync(path.join(runDir, name), { recursive: true })
const raw = readdirSync(path.join(runDir, 'raw')).filter((f) => f.endsWith('.wav')).sort()
const pad = new Float32Array(16000 * 0.8)
if (!reuse) raw.forEach((f, k) => {
  const speech = readWav(path.join(runDir, 'raw', f))
  const peak = Math.max(...speech.map(Math.abs), 1e-9)
  const x = new Float32Array(pad.length * 2 + speech.length)
  // Normalised to the same level, as a microphone's gain control would.
  x.set(speech.map((v) => (v / peak) * 0.5), pad.length)
  writeWav(path.join(runDir, 'clean', f), x)
  const s = speechRms(x)
  const noise = workshopNoise(x.length, 1000 + k)
  const nr = rms(noise)
  for (const [name, snr] of Object.entries(sets)) {
    if (name === 'clean') continue
    const g = s / (nr * 10 ** (snr / 20))
    writeWav(path.join(runDir, name, f), x.map((v, i) => v + noise[i] * g))
  }
})
console.log(`prepared ${raw.length} clips x ${Object.keys(sets).length} conditions`)

// -- 3. listen ---------------------------------------------------------------------------

const exe = path.join(runDir, 'JarvisWake.exe')
writeFileSync(exe, readFileSync(WAKE_EXE))

function listen(dir, variant) {
  const files = readdirSync(path.join(runDir, dir)).filter((f) => f.endsWith('.wav')).sort()
  const results = new Map(files.map((f) => [f, []]))
  const started = Date.now()
  for (let i = 0; i < files.length; i += 60) {
    const batch = files.slice(i, i + 60)
    const args = [...variant, '--min-confidence', '0', '--min-word-confidence', '0', '--cooldown-ms', '0', '--max-phrase-ms', '100000']
    for (const f of batch) args.push('--test-wav', `${runWin}\\${dir}\\${f}`)
    const out = execFileSync(exe, args, { encoding: 'utf8', cwd: '/mnt/c', maxBuffer: 64 * 1024 * 1024 })
    let current = null
    for (const line of out.split('\n')) {
      if (!line.trim()) continue
      const ev = JSON.parse(line)
      if (ev.event === 'file') current = ev.file
      else if (ev.event === 'wake' || ev.event === 'near') {
        results.get(current)?.push({
          recognised: ev.event === 'wake' || ev.recognised === true,
          confidence: ev.confidence,
          weakest: ev.weakestWord ?? 1,
          ms: typeof ev.ms === 'number' && ev.ms >= 0 ? ev.ms : 0,
          phrase: ev.phrase,
        })
      } else if (ev.event === 'error') console.warn(`  ${current}: ${ev.code} ${ev.message}`)
    }
  }
  return { results, seconds: (Date.now() - started) / 1000 }
}

const phraseById = new Map(phrases.map((p) => [p.id, p]))
const parse = (f) => {
  const [voice, rate, id] = f.replace(/\.wav$/, '').split('~')
  return { voice, rate: Number(rate), ...phraseById.get(id) }
}

const durationOf = (dir, f) => (readFileSync(path.join(runDir, dir, f)).length - 44) / 32000

const report = { runFolder: runWin, clips: raw.length, voices: [...new Set(raw.map((f) => f.split('~')[0]))], modes: {} }
const thresholds = [0.5, 0.6, 0.7, 0.75, 0.8, 0.85, 0.9]
const wordMin = [0, 0.4, 0.5, 0.6]
const maxMsList = [1200, 1400, 1500, 1600, 2000, Infinity]
const ok = (h, t, w, m) => h.recognised && h.confidence >= t && h.weakest >= w && h.ms <= m

for (const name of variantNames) {
  report.modes[name] = {}
  for (const dir of Object.keys(sets)) {
    const { results, seconds } = listen(dir, VARIANTS[name])
    let negativeSeconds = 0
    for (const f of results.keys()) if (parse(f).set !== 'positive') negativeSeconds += durationOf(dir, f)
    const sweep = []
    for (const t of thresholds) {
      for (const w of wordMin) for (const m of maxMsList) {
        const accept = (hits) => hits.some((h) => ok(h, t, w, m))
        const by = {}
        for (const [f, hits] of results) {
          const p = parse(f)
          by[p.set] ??= { n: 0, woke: 0, phrases: [] }
          by[p.set].n++
          if (accept(hits)) {
            by[p.set].woke++
            if (p.set !== 'positive') by[p.set].phrases.push(`${p.voice}: ${p.text}`)
          }
        }
        const falseWakes = (by['name-only']?.woke ?? 0) + (by.confusable?.woke ?? 0) + (by.conversation?.woke ?? 0)
        sweep.push({
          minConfidence: t,
          minWordConfidence: w,
          maxMs: m === Infinity ? null : m,
          detected: `${by.positive.woke}/${by.positive.n}`,
          detectionRate: +(by.positive.woke / by.positive.n).toFixed(3),
          nameOnlyWakes: `${by['name-only'].woke}/${by['name-only'].n}`,
          confusableWakes: `${by.confusable.woke}/${by.confusable.n}`,
          conversationWakes: `${by.conversation.woke}/${by.conversation.n}`,
          falseWakesPerHour: +((falseWakes / negativeSeconds) * 3600).toFixed(1),
          falsePhrases: [...(by['name-only'].phrases), ...(by.confusable.phrases), ...(by.conversation.phrases)],
        })
      }
    }
    // Positives missed at the shipped thresholds, by voice and rate.
    const missed = []
    for (const [f, hits] of results) {
      const p = parse(f)
      if (p.set === 'positive' && !hits.some((h) => ok(h, SHIPPED.minConfidence, SHIPPED.minWordConfidence, SHIPPED.maxMs))) {
        const best = hits.reduce((a, h) => (h.confidence > (a?.confidence ?? -1) ? h : a), null)
        missed.push(
          `${p.voice} x${p.rate}: "${p.text}" best ${best ? `${best.recognised ? '' : 'rejected '}${best.confidence}/${best.weakest} ${best.ms}ms ${best.phrase}` : 'none'}`,
        )
      }
    }
    report.modes[name][dir] = { listenSeconds: seconds, negativeAudioMinutes: +(negativeSeconds / 60).toFixed(1), sweep, missedAtDefaults: missed }
    const d = sweep.find(
      (s) => s.minConfidence === SHIPPED.minConfidence && s.minWordConfidence === SHIPPED.minWordConfidence && s.maxMs === SHIPPED.maxMs,
    )
    console.log(
      `${name.padEnd(13)} ${dir.padEnd(6)} @${SHIPPED.minConfidence}/${SHIPPED.minWordConfidence}/${SHIPPED.maxMs}ms: detected ${d.detected}, name-only ${d.nameOnlyWakes}, confusable ${d.confusableWakes},` +
        ` conversation ${d.conversationWakes} (${d.falseWakesPerHour}/h over ${(negativeSeconds / 60).toFixed(1)} min)  [${seconds.toFixed(0)}s]`,
    )
  }
}

writeFileSync(path.join(runDir, 'report.json'), JSON.stringify(report, null, 2))
console.log(`report: ${runWin}\\report.json`)
if (!existsSync(path.join(runDir, 'report.json'))) process.exit(1)
