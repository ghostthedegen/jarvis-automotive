/**
 * Run the installed development build's self-test from WSL and print the
 * report (see desktop/lib/selftest.cjs for what it checks).
 *
 *   npm run desktop:selftest            # after desktop:install-dev
 *   npm run desktop:selftest -- --exe='C:\path\to\JARVIS.exe'
 *   npm run desktop:selftest -- --stt-device=wasm   # force the CPU backend
 *   npm run desktop:selftest -- --stt-model=onnx-community/whisper-tiny.en   # compare models
 *
 * Synthesises a few test phrases with the Windows speech synthesiser (SAPI)
 * first, so on-device transcription is tested on real audio with known words
 * and no one has to speak.
 */

import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import process from 'node:process'

const PHRASES = [
  'Hey Jarvis',
  'Hey Jarvis, what does fault code P0301 mean on a Ford Focus?',
  'Hi Jarvis',
  'The engine misfires at idle and the check engine light is flashing.',
  // Fifth (jarvis_t4.wav): the garage sentence, handed to the command parser (selftest.cjs).
  'Add James Wilson, phone 07700 900123, number plate GK53 UJL.',
  // Registrations read out the ways people say them (jarvis_t5..t9).
  'Add number plate GK53 UJL.',
  "James Wilson's car registration is GK53 UJL.",
  'Add James Wilson, phone 07700 900123, registration G K five three U J L.',
  'His number plate is G K fifty three U J L.',
  'Add reg Y R 6 4 O P K.',
]

const ps = (script) =>
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    cwd: '/mnt/c',
  })
    .replace(/\r/g, '')
    .trim()
const toWsl = (win) => execFileSync('wslpath', ['-u', win], { encoding: 'utf8' }).trim()

const tempWin = ps('[IO.Path]::GetTempPath()').replace(/\\$/, '')
const workWin = `${tempWin}\\jarvis-selftest`
mkdirSync(toWsl(workWin), { recursive: true })

ps(`
  Add-Type -AssemblyName System.Speech
  $fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
  $phrases = @(${PHRASES.map((p) => `'${p.replace(/'/g, "''")}'`).join(', ')})
  for ($i = 0; $i -lt $phrases.Count; $i++) {
    $s = New-Object System.Speech.Synthesis.SpeechSynthesizer
    $s.SetOutputToWaveFile("${workWin}\\jarvis_t$i.wav", $fmt)
    $s.Speak($phrases[$i])
    $s.Dispose()
  }
`)

const exeArg = process.argv.find((a) => a.startsWith('--exe='))
const exe = exeArg
  ? exeArg.slice(6)
  : `${ps('[Environment]::GetFolderPath("LocalApplicationData")')}\\Programs\\JARVIS-Dev\\JARVIS.exe`
const reportWin = `${workWin}\\report.json`

console.log(`running ${exe} --self-test (a window opens for up to a few minutes on first run: model download)`)
const t0 = Date.now()
try {
  const device = process.argv.find((a) => a.startsWith('--stt-device='))
  const model = process.argv.find((a) => a.startsWith('--stt-model='))
  const extra = [...(device ? [`--self-test-stt-device=${device.slice(13)}`] : []), ...(model ? [`--self-test-stt-model=${model.slice(12)}`] : [])]
  execFileSync(toWsl(exe), [`--self-test=${reportWin}`, `--self-test-audio=${workWin}`, ...extra], {
    stdio: 'inherit',
    timeout: 10 * 60 * 1000,
  })
} catch (err) {
  console.error(`the app exited abnormally: ${err.message}`)
}
console.log(`finished in ${Math.round((Date.now() - t0) / 1000)}s\n`)

const report = JSON.parse(readFileSync(toWsl(reportWin), 'utf8'))
console.log(JSON.stringify(report, null, 2))
const clips = report.page?.localStt?.clips ?? []
for (const [i, c] of clips.entries()) {
  console.log(`\nexpected: ${PHRASES[i]}\nheard:    ${c.text}  (${c.ms}ms)`)
}
