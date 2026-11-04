/**
 * The Always Ready listener's accuracy through a real microphone: the clips
 * made by wake-accuracy-win.mjs are played through this PC's speakers while
 * the shipped listener (desktop/wake/bin/JarvisWake.exe) hears them through
 * its microphone, once per engine at the same time, every threshold at zero
 * so the report can sweep them.
 *
 *   node desktop/scripts/wake-live-win.mjs [--clips <wake-accuracy run folder>] [--conditions clean,snr10]
 *
 * THIS PLAYS SPEECH THROUGH THE SPEAKERS: about 16 minutes per condition.
 * Speakers into a laptop microphone are not a person in a workshop, but it is
 * the real capture path — device, driver, room, Windows' own processing —
 * which a file test skips.
 */

import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { WAKE_EXE } from './build-wake.mjs'

const arg = (name) => process.argv.find((a, i) => process.argv[i - 1] === name)
const ps = (script) =>
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', cwd: '/mnt/c' })
    .replace(/\r/g, '')
    .trim()
const toWsl = (win) => execFileSync('wslpath', ['-u', win], { encoding: 'utf8' }).trim()

const temp = ps('[IO.Path]::GetTempPath()').replace(/\\$/, '')
const clipsWin =
  arg('--clips') ??
  `${temp}\\${readdirSync(toWsl(temp))
    .filter((d) => d.startsWith('jarvis-wake-accuracy-'))
    .sort()
    .at(-1)}`
const clipsDir = toWsl(clipsWin)
const conditions = (arg('--conditions') ?? 'clean,snr10').split(',')
console.log(`clips: ${clipsWin}`)

/** Engines heard at once, as shipped, with every threshold at zero. */
const ENGINES = { onecore: ['--engine', 'onecore'], sapi: ['--engine', 'sapi'] }
const OPEN = ['--min-confidence', '0', '--min-word-confidence', '0', '--max-phrase-ms', '100000', '--cooldown-ms', '0']
/** What JarvisWake.cs ships with. */
const SHIPPED = { onecore: { min: 0.05, word: 0, maxMs: 1500 }, sapi: { min: 0.7, word: 0.4, maxMs: 1500 } }

const exe = path.join(clipsDir, 'JarvisWake.exe')
copyFileSync(WAKE_EXE, exe)

const setOf = (f) => ({ pos: 'wake phrase', name: 'name only', conf: 'sounds alike', conv: 'conversation' })[(f.match(/~(pos|name|conf|conv)\d+\.wav$/) ?? [])[1]]
const VOICES = ['onecore-George', 'onecore-Susan', 'onecore-Mark', 'onecore-David', 'onecore-Hazel', 'onecore-Zira', 'sapi-Hazel', 'sapi-David', 'sapi-Zira']

const report = { clips: clipsWin, engines: Object.keys(ENGINES), shipped: SHIPPED, conditions: {} }
for (const cond of conditions) {
  const files = readdirSync(path.join(clipsDir, cond)).filter((f) => f.endsWith('.wav'))
  const pick = (re, voices) => files.filter((f) => re.test(f) && voices.some((v) => f.startsWith(`${v}~`)))
  const clips = [
    ...pick(/~1~pos\d\.wav$/, VOICES),
    ...pick(/~1~name\d\.wav$/, ['onecore-George', 'onecore-Zira', 'sapi-David']),
    ...pick(/~1~conf\d+\.wav$/, ['onecore-Susan', 'onecore-Mark', 'sapi-Hazel']),
    ...pick(/~1~conv\d+\.wav$/, ['onecore-David', 'onecore-Hazel']),
  ]
  // A fixed shuffle, so the sets are interleaved and two runs play the same order.
  let seed = 7
  for (let i = clips.length - 1; i > 0; i--) {
    seed = (seed * 1103515245 + 12345) >>> 0
    const j = seed % (i + 1)
    ;[clips[i], clips[j]] = [clips[j], clips[i]]
  }

  const t0 = Date.now()
  const now = () => Date.now() - t0
  const heard = []
  const listeners = Object.entries(ENGINES).map(([name, args]) => {
    const p = spawn(exe, [...args, ...OPEN], { cwd: '/mnt/c' })
    let buf = ''
    p.stdout.on('data', (d) => {
      buf += d.toString()
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim()
        buf = buf.slice(i + 1)
        if (!line) continue
        try {
          const ev = JSON.parse(line)
          if (ev.event === 'wake' || ev.event === 'near') heard.push({ t: now(), engine: name, ...ev })
          else if (ev.event === 'error' || ev.event === 'ready') console.log(`  ${name}: ${line}`)
        } catch {
          /* not ours */
        }
      }
    })
    return p
  })
  await new Promise((r) => setTimeout(r, 5000))
  const plays = []
  for (const c of clips) {
    const start = now()
    ps(`(New-Object Media.SoundPlayer '${clipsWin}\\${cond}\\${c}').PlaySync()`)
    plays.push({ clip: c, set: setOf(c), start, end: now() })
    await new Promise((r) => setTimeout(r, 1200))
  }
  await new Promise((r) => setTimeout(r, 3000))
  for (const l of listeners) l.stdin.end()

  const result = { minutes: +(now() / 60000).toFixed(1), engines: {} }
  for (const engine of Object.keys(ENGINES)) {
    const sweep = []
    const thresholds = engine === 'onecore' ? [0, 0.02, 0.05, 0.1, 0.2] : [0.5, 0.6, 0.7, 0.8]
    for (const min of thresholds) {
      const word = engine === 'sapi' ? SHIPPED.sapi.word : 0
      const by = {}
      const falses = []
      for (const p of plays) {
        by[p.set] ??= { n: 0, woke: 0 }
        by[p.set].n++
        const hits = heard.filter((h) => h.engine === engine && h.t >= p.start && h.t <= p.end + 1500)
        const woke = hits.some(
          (h) => (h.event === 'wake' || h.recognised) && h.confidence >= min && (h.weakestWord ?? 1) >= word && h.ms <= SHIPPED[engine].maxMs,
        )
        if (woke) {
          by[p.set].woke++
          if (p.set !== 'wake phrase') falses.push(p.clip)
        }
      }
      sweep.push({ minConfidence: min, ...Object.fromEntries(Object.entries(by).map(([k, v]) => [k, `${v.woke}/${v.n}`])), falseWakeClips: falses })
    }
    result.engines[engine] = sweep
    const s = sweep.find((x) => x.minConfidence === SHIPPED[engine].min)
    console.log(
      `${cond.padEnd(6)} ${engine.padEnd(8)} as shipped: wake phrase ${s['wake phrase']}, name only ${s['name only']}, sounds alike ${s['sounds alike']}, conversation ${s.conversation}` +
        (s.falseWakeClips.length ? ` (false: ${s.falseWakeClips.join(', ')})` : ''),
    )
  }
  report.conditions[cond] = result
}

const out = path.join(clipsDir, `live-report-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
writeFileSync(out, JSON.stringify(report, null, 2))
console.log(`report: ${out}`)
