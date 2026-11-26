/**
 * The God's Eye tab's acceptance scenarios, driven against an isolated copy that is (or will be) running.
 *
 *   node desktop/scripts/gev-scenarios-win.mjs --run=<wsl path of the run folder> <phase> [<phase> ...]
 *
 * Phases: launch, quit, bench-closed, bench-open (the first open, concurrently), bench-idle, bench-hidden, text,
 * sweep, speech-sweep, synth, panel, gum, open-tab. Each one appends to <run>/scenarios.json. Same rules as
 * gev-test-win.mjs: a NEW %TEMP% folder per run, its own profile (--always-ready-test), JARVIS_GEV=1 through WSLENV,
 * the old standalone globe (port 4173) never running, nothing deleted. Typed text goes through the real composer
 * with real key events (path "text"); "synth" speaks with Windows' own voice through the speakers into the real
 * microphone (path "synth-speech").
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { safeStatus } from './gev-safe-log.mjs'

const run = process.argv.find((a) => a.startsWith('--run='))?.slice(6)
const phases = process.argv.slice(2).filter((a) => !a.startsWith('--'))
if (!run) throw new Error('--run=<wsl path of the run folder> is required')
const toWin = (p) => execFileSync('wslpath', ['-w', p], { encoding: 'utf8' }).trim()
const runWin = toWin(run)
const profile = path.join(run, 'profile')
const profileWin = `${runWin}\\profile`
const env = { ...process.env, WSLENV: `${process.env.WSLENV ?? ''}:JARVIS_GEV`.replace(/^:/, ''), JARVIS_GEV: '1' }
const ps = (script) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', cwd: '/mnt/c', maxBuffer: 1 << 26, env }).replace(/\r/g, '').trim()
const q = (s) => `'${String(s).replace(/'/g, "''")}'`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const listening = (port) => Number(ps(`@(Get-NetTCPConnection -LocalPort ${port} -State Listen -ErrorAction SilentlyContinue).Count`))
const procs = () => ps(`Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like ${q(`${runWin}\\app\\*`)} } | ForEach-Object { $_.ProcessId.ToString() + ' ' + $_.Name }`).split('\n').filter(Boolean)

const log = (_k, v) => {
  const safe = safeStatus(v)
  console.log(JSON.stringify(safe))
  appendFileSync(path.join(run, 'scenarios.jsonl'), `${JSON.stringify(safe)}\n`)
}

const eventsOf = (file) => {
  try {
    return readFileSync(path.join(profile, file), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  } catch {
    return []
  }
}
async function waitEvent(file, pred, ms) {
  for (let i = Math.ceil(ms / 200); i > 0; i--) {
    const e = eventsOf(file).find(pred)
    if (e) return e
    await sleep(200)
  }
  return null
}
let n = Date.now()
const gev = async (cmd, ms = 60000) => {
  const tag = `s${++n}`
  writeFileSync(path.join(profile, 'gev-command.json'), JSON.stringify({ ...cmd, tag }))
  return waitEvent('gev-events.jsonl', (e) => e.tag === tag, ms)
}
const main = async (cmd, ms = 20000) => {
  const t = Date.now()
  const before = eventsOf('events.jsonl').filter((e) => e.type === cmd.cmd).length
  writeFileSync(path.join(profile, 'command.json'), JSON.stringify(cmd))
  for (let i = ms / 200; i > 0; i--) {
    const e = eventsOf('events.jsonl').filter((x) => x.type === cmd.cmd)
    if (e.length > before && e[e.length - 1].t >= t - 1000) return e[e.length - 1].result ?? e[e.length - 1]
    await sleep(200)
  }
  return null
}
const keys = (text) => [...text].flatMap((c) => [{ type: 'keyDown', keyCode: c === ' ' ? 'Space' : c }, { type: 'char', keyCode: c }, { type: 'keyUp', keyCode: c === ' ' ? 'Space' : c }])
const ENTER = [{ type: 'keyDown', keyCode: 'Enter' }, { type: 'char', keyCode: '\r' }, { type: 'keyUp', keyCode: 'Enter' }]
const area = async () => (await gev({ cmd: 'gev-window', name: 'area' }, 15000))?.result ?? null
const state = async () => (await gev({ cmd: 'gev-state' }, 15000))?.state ?? null
const tts = async () => (await main({ cmd: 'read-tts' }, 15000)) ?? {}
// The speech layer keeps only its last 40 pieces, so new ones are found by identity, not by count.
const keyOf = (e) => `${e.asked}|${e.started}|${e.chars}`
const seen = async () => new Set(((await tts()).played ?? []).map(keyOf))
const fresh = (t, base) => (t.played ?? []).filter((e) => !base.has(keyOf(e)))
const sum = (c) => (c ? { lookLat: c.lookLat, lookLon: c.lookLon, heightM: c.heightM } : null)

const rlines = () => readFileSync(path.join(profile, 'logs/renderer.log'), 'utf8').split('\n')
/** The globe replies the page logged after line `from`: what was understood (a state word) and the line it spoke. */
const gevReplies = (from) => rlines().slice(from).map((l) => /\[jarvis\] gev: (\w+) -> (.*)$/.exec(l)).filter(Boolean).map((m) => ({ intent: m[1], line: m[2] }))
/** Wait for the speech layer to go quiet: nothing new for `quietMs`. */
async function settle(base, quietMs = 3500, maxMs = 60000) {
  const t0 = Date.now()
  let count = fresh(await tts(), base).length
  let last = Date.now()
  while (Date.now() - t0 < maxMs && Date.now() - last < quietMs) {
    await sleep(500)
    const c = fresh(await tts(), base).length
    if (c !== count) { count = c; last = Date.now() }
  }
}
async function outcome(what, { text, from, base, t0, said, endAt, waitMs, a0, s0, expect }) {
  let replies = []
  for (let i = waitMs / 500; i > 0; i--) {
    replies = gevReplies(from)
    // A globe sentence logs its reply; anything else (settings, the model) just speaks, or says nothing.
    if (replies.length || (!expect && i < waitMs / 500 - 24)) break
    await sleep(500)
  }
  await settle(base)
  const t = await tts()
  const pieces = fresh(t, base)
  const s1 = await state()
  return { said: text, path: what, intent: replies.map((r) => r.intent).join('+') || null, spoken: replies.map((r) => r.line).join(' | ') || null, areaBefore: a0, areaAfter: await area(), phase: s1?.phase, cameraBefore: sum(s0?.camera), cameraAfter: sum(s1?.camera), endOfSpeechToFirstAudioMs: pieces[0] ? pieces[0].started - endAt : null, pieces: pieces.length, took: Date.now() - t0, voiceLog: said }
}

/** Type one utterance like a person (path: text) and wait for the reply to be said. */
async function say(text, { waitMs = 150000, expect = true } = {}) {
  const t0 = Date.now()
  const a0 = await area()
  const s0 = await state()
  const base = await seen()
  const from = rlines().length
  if ((await gev({ cmd: 'gev-window', name: 'composer' }, 15000))?.result?.open) {
    await main({ cmd: 'input', events: [{ type: 'keyDown', keyCode: 'Escape' }, { type: 'keyUp', keyCode: 'Escape' }] }, 15000)
    await sleep(700)
  }
  await main({ cmd: 'input', events: keys('/') }, 30000)
  await sleep(1200)
  await main({ cmd: 'input', events: [...keys(text), ...ENTER] }, 30000)
  const endAt = Date.now()
  return outcome('text', { text, from, base, t0, said: undefined, endAt, waitMs, a0, s0, expect })
}

// Real speech through the speakers into the real microphone: Windows' own voice, WAV clips, SoundPlayer.
function clip(id, text) {
  const dir = path.join(run, 'clips')
  mkdirSync(dir, { recursive: true })
  const wav = `${runWin}\\clips\\${id}.wav`
  if (!existsSync(path.join(dir, `${id}.wav`))) {
    writeFileSync(path.join(run, `clip-${id}.json`), JSON.stringify({ text }))
    ps(`Add-Type -AssemblyName System.Runtime.WindowsRuntime; [Windows.Media.SpeechSynthesis.SpeechSynthesizer,Windows.Media.SpeechSynthesis,ContentType=WindowsRuntime] | Out-Null; [Windows.Storage.Streams.DataReader,Windows.Storage.Streams,ContentType=WindowsRuntime] | Out-Null; $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]; function Await($op, $type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }; $s = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer; foreach ($v in [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices) { if (($v.DisplayName -replace '^Microsoft ', '') -eq 'George') { $s.Voice = $v } }; $j = Get-Content ${q(`${runWin}\\clip-${id}.json`)} -Raw | ConvertFrom-Json; $st = Await ($s.SynthesizeTextToStreamAsync($j.text)) ([Windows.Media.SpeechSynthesis.SpeechSynthesisStream]); $rd = New-Object Windows.Storage.Streams.DataReader($st.GetInputStreamAt(0)); Await ($rd.LoadAsync([uint32]$st.Size)) ([uint32]) | Out-Null; $buf = New-Object byte[] $st.Size; $rd.ReadBytes($buf); [IO.File]::WriteAllBytes(${q(wav)}, $buf)`)
  }
  return wav
}
const play = (wav) => ps(`(New-Object Media.SoundPlayer ${q(wav)}).PlaySync()`)
async function speak(id, text, { waitMs = 150000, expect = true } = {}) {
  const t0 = Date.now()
  const a0 = await area()
  const s0 = await state()
  const base = await seen()
  const from = rlines().length
  play(clip(id, text))
  const endAt = Date.now()
  await sleep(1500)
  const heard = rlines().slice(from).filter((l) => /voice: (command|wake|segment heard|waiting|rec \d+ )|delivered|dropped/.test(l)).map((l) => l.replace(/^\S+ /, '').slice(0, 170)).slice(0, 6)
  return outcome('synth-speech', { text, from, base, t0, said: heard, endAt, waitMs, a0, s0, expect })
}

const LINES = ['Good evening, sir. JARVIS systems are online.', 'Diagnostic trouble code P0301 indicates a cylinder one misfire.', 'The registration is Golf Kilo five three Uniform Juliett Lima.', 'Battery voltage is twelve point six volts.', 'I have prepared the customer record for your confirmation.', 'Coolant temperature is normal and the fans are idle.']
/** Six fixed sentences through the speech engine: time to first audio, the gaps, and CPU and memory per process while it runs. */
async function quiet() {
  for (let i = 0; i < 12; i++) {
    const before = await seen()
    await sleep(6000)
    if (fresh(await tts(), before).length === 0) return
  }
}
async function bench(label, { during } = {}) {
  await quiet()
  const base = await seen()
  const samples = []
  let stop = false
  const sampler = (async () => {
    while (!stop) {
      samples.push((await gev({ cmd: 'gev-metrics' }, 8000))?.processes ?? [])
      await sleep(900)
    }
  })()
  const side = during ? during() : Promise.resolve()
  const t0 = Date.now()
  await main({ cmd: 'voice-say', lines: LINES, speakers: 1 }, 120000)
  stop = true
  await sampler
  const list = fresh(await tts(), base)
  const pieces = list.map((e, i) => ({ chars: e.chars, asked: i === 0 ? 0 : undefined, askedToSoundMs: e.started - e.asked, gapMs: i ? e.started - list[i - 1].ended : null, playMs: e.ended - e.started }))
  const agg = {}
  for (const frame of samples) for (const p of frame) { const k = `${p.type}${p.name ? ` ${p.name}` : ''}`; const a = (agg[k] ??= { maxCpu: 0, maxMB: 0 }); a.maxCpu = Math.max(a.maxCpu, p.cpu); a.maxMB = Math.max(a.maxMB, p.workingSetMB) }
  log(`bench ${label}`, { chars: pieces.map((p) => p.chars), firstAudioMs: pieces[0]?.askedToSoundMs, gapsMs: pieces.slice(1).map((p) => p.gapMs), maxGapMs: Math.max(0, ...pieces.slice(1).map((p) => p.gapMs)), pieces: pieces.length, totalMs: Date.now() - t0, perProcessMaxCpuAndMB: agg, side: await side })
}

async function reachHome() {
  for (let i = 0; i < 4 && (await area()) !== 'home'; i++) {
    await main({ cmd: 'input', events: [{ type: 'keyDown', keyCode: 'Escape' }, { type: 'keyUp', keyCode: 'Escape' }] }, 15000)
    await sleep(1500)
  }
}
const P = {
  async launch() {
    const before = { port4173: listening(4173), port8787: listening(8787), left: procs().length }
    log('before launch', before)
    if (before.port4173 || before.port8787 || before.left) throw new Error('4173/8787 in use or the run still has processes')
    mkdirSync(profile, { recursive: true })
    const pid = Number(ps(`(Start-Process -FilePath ${q(`${runWin}\\app\\JARVIS.exe`)} -ArgumentList ${q(`--always-ready-test=${profileWin}`)} -PassThru).Id`))
    writeFileSync(path.join(run, 'main-pid.txt'), String(pid))
    log('launched pid', pid)
    if (!(await waitEvent('gev-events.jsonl', (e) => e.type === 'gev-selftest-ready' && e.t > Date.now() - 120000, 120000))) throw new Error('globe hooks never came up')
    for (let i = 0; i < 40 && !(await main({ cmd: 'power-on' }, 3000)); i++) await sleep(1500)
    for (let i = 0; i < 120; i++) {
      const l = readFileSync(path.join(profile, 'logs/main.log'), 'utf8')
      if (/voice engine ready|voice engine failed|voice engine unavailable/.test(l.split('starting')[l.split('starting').length - 1])) break
      await sleep(2000)
    }
    const m = readFileSync(path.join(profile, 'logs/main.log'), 'utf8').split('\n').filter((l) => /voice engine|gev/.test(l)).slice(-4)
    log('voice engine', m)
    log('during', { port4173: listening(4173), port8787: listening(8787) })
  },
  async quit() {
    writeFileSync(path.join(profile, 'command.json'), JSON.stringify({ cmd: 'quit' }))
    for (let i = 0; i < 40 && procs().length; i++) await sleep(1000)
    log('after quit', { processesLeft: procs(), port8787: listening(8787), port4173: listening(4173) })
  },
  async 'bench-closed'() { await bench('a: globe closed') },
  async 'bench-open'() {
    await bench('b: first globe open (server + page boot)', {
      during: async () => {
        const t0 = Date.now()
        await main({ cmd: 'input', events: keys('/') }, 30000)
        await sleep(1200)
        await main({ cmd: 'input', events: [...keys("open God's Eye"), ...ENTER] }, 30000)
        for (let i = 0; i < 120; i++) { const s = await state(); if (s?.phase === 'ready') return { readyAfterMs: Date.now() - t0, serverState: s.serverState }; await sleep(1000) }
        return { readyAfterMs: null }
      },
    })
    const fly = (await gev({ cmd: 'gev-call', req: { action: 'flyTo', lat: 51.5074, lon: -0.1278, rangeM: 150000 } }, 120000))?.result
    log('flyTo London after first open', { outcome: fly?.outcome, camera: sum(fly?.observed?.camera) })
  },
  async 'bench-idle'() { await sleep(3000); await bench('c: globe open, idle') },
  async 'bench-hidden'() {
    const r0 = (await gev({ cmd: 'gev-raf', ms: 2000 }, 15000))?.result
    log('S9 frames in 2 s, tab visible', r0)
    const home = await say('home screen')
    log('left the tab by voice grammar', { areaAfter: home.areaAfter, spoken: home.spoken })
    await sleep(2500)
    await bench('d: globe hidden (tab left)')
    const r1 = (await gev({ cmd: 'gev-raf', ms: 2000 }, 15000))?.result
    log('S9 frames in 2 s, tab hidden', r1)
    log('S9 metrics hidden', (await gev({ cmd: 'gev-metrics' }, 10000))?.processes)
  },
  async text() {
    const out = []
    for (const s of ["open God's Eye and show London", 'zoom in', 'zoom out', 'show me a camera in London', 'camera 1', 'turn on earthquakes', 'what am I looking at', 'go home', "open God's Eye"]) {
      const r = await say(s)
      out.push(r)
      log(`text: ${s}`, r)
      if (s === 'camera 1' || s === 'turn on earthquakes') log('panel', (await gev({ cmd: 'gev-window', name: 'panel' }, 15000))?.result)
    }
    log('text done', out.length)
  },
  async sweep() {
    for (const s of ['open settings', 'zoom in', 'return home', "open God's Eye", 'open the library', "open God's Eye", 'go back']) {
      const r = await say(s, { waitMs: 20000, expect: s === "open God's Eye" || s === 'zoom in' })
      log(`sweep: ${s}`, { areaBefore: r.areaBefore, areaAfter: r.areaAfter, spoken: r.spoken?.slice(0, 80) })
    }
  },
  async 'speech-sweep'() {
    await reachHome()
    await say("open God's Eye", { waitMs: 60000 })
    for (const [id, text] of [['amb1', 'Baby, you know how it is sometimes when people talk in the next room.'], ['amb2', 'I think we should get the car booked in for Thursday morning.'], ['amb3', 'No, that is not what I said about the weather yesterday.']]) {
      const r = await speak(id, text, { waitMs: 20000, expect: false })
      log(`ambient: ${text.slice(0, 40)}`, { areaBefore: r.areaBefore, areaAfter: r.areaAfter, spoken: r.spoken, voiceLog: r.voiceLog })
    }
    // In the follow-up window right after a spoken reply: the case that used to leave the globe.
    await say('what am I looking at', { waitMs: 60000 })
    const r = await speak('amb4', 'Baby, you know.', { waitMs: 20000, expect: false })
    log('ambient inside the follow-up window', { areaBefore: r.areaBefore, areaAfter: r.areaAfter, spoken: r.spoken, voiceLog: r.voiceLog })
  },
  async synth() {
    for (const [id, text] of [['s1', "Hi Jarvis, open God's Eye and show London."], ['s2', 'Hi Jarvis, zoom in.'], ['s3', 'Hi Jarvis, show me a camera in London.'], ['s4', 'Hi Jarvis, what am I looking at?'], ['s5', 'Hi Jarvis, go home.']]) {
      const r = await speak(id, text, { waitMs: 170000 })
      log(`synth: ${text}`, r)
    }
  },
  async panel() {
    const open = await gev({ cmd: 'gev-window', name: 'slot' }, 15000)
    log('panel open: slot', open?.result)
    log('panel open: facts', (await gev({ cmd: 'gev-window', name: 'panel' }, 15000))?.result)
    await shot('panel-open')
    await gev({ cmd: 'gev-window', name: 'toggle-panel' }, 15000)
    await sleep(2500)
    log('panel collapsed: slot', (await gev({ cmd: 'gev-window', name: 'slot' }, 15000))?.result)
    log('panel collapsed: facts', (await gev({ cmd: 'gev-window', name: 'panel' }, 15000))?.result)
    log('credits visible in the view', (await gev({ cmd: 'gev-probe', kind: 'shapes' }, 15000))?.result?.credits)
    await shot('panel-collapsed')
    await gev({ cmd: 'gev-window', name: 'toggle-panel' }, 15000)
    await sleep(2000)
    log('panel re-opened: slot', (await gev({ cmd: 'gev-window', name: 'slot' }, 15000))?.result)
  },
  async gum() {
    log('S11 install and reload', (await gev({ cmd: 'gev-gum-from-start' }, 20000)))
    for (let i = 0; i < 90; i++) { if ((await state())?.phase === 'ready') break; await sleep(1500) }
    await sleep(8000)
    log('S11 getUserMedia calls since page start', (await gev({ cmd: 'gev-gum-read' }, 15000))?.result)
    log('S11 microphone permission', (await gev({ cmd: 'gev-probe', kind: 'gum' }, 15000))?.result)
  },
  async shots() {
    for (const [name, toggle] of [['open', false], ['collapsed', true]]) {
      if (toggle) { await gev({ cmd: 'gev-window', name: 'toggle-panel' }, 15000); await sleep(2500) }
      await main({ cmd: 'screenshot', name: `jarvis-page-${name}` })
      log(`page shot ${name}`, (await gev({ cmd: 'gev-view-shot', name: `gev-view-${name}` }, 20000))?.file)
      log(`slot ${name}`, (await gev({ cmd: 'gev-window', name: 'slot' }, 15000))?.result)
    }
    await gev({ cmd: 'gev-window', name: 'toggle-panel' }, 15000)
    await sleep(2000)
    log('slot reopened', (await gev({ cmd: 'gev-window', name: 'slot' }, 15000))?.result)
  },
  async 'open-tab'() {
    log('open tab', await say("open God's Eye", { waitMs: 90000 }))
    for (let i = 0; i < 60; i++) { if ((await state())?.phase === 'ready') break; await sleep(1500) }
    await gev({ cmd: 'gev-call', req: { action: 'flyTo', lat: 51.5074, lon: -0.1278, rangeM: 150000 } }, 120000)
    await sleep(3000)
    await shot('tab-open')
    log('final', { area: await area(), state: await state(), processes: procs() })
  },
}

async function shot(name) {
  const f = `${profileWin}\\jarvis-window-${name}.png`
  ps(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[System.Windows.Forms.SystemInformation]::VirtualScreen; $bmp=New-Object Drawing.Bitmap $b.Width,$b.Height; $g=[Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location,[Drawing.Point]::Empty,$b.Size); $bmp.Save(${q(f)}); $g.Dispose(); $bmp.Dispose()`)
  log('screenshot', f)
}

for (const name of phases) {
  if (!Object.hasOwn(P, name)) throw new Error(`unknown phase ${name}`)
  console.log('scenario started')
  await P[name]()
}
