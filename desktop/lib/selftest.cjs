'use strict'
/**
 * `JARVIS.exe --self-test=<report.json> [--self-test-audio=<dir>]`
 *
 * Opens the real window, runs the checks below inside the real page, writes a
 * JSON report and quits. It exists because the questions that matter for the
 * desktop app — does the microphone open, does Chrome's speech recognition
 * work here (it does not), does on-device Whisper load and transcribe, can the
 * page reach the bridge, is Node really out of reach — can only be answered
 * inside Electron on Windows, not in a unit test.
 *
 * <dir> may hold jarvis_t0.wav ... jarvis_t9.wav (16-bit PCM); each is run
 * through the local transcriber exactly as a recorded segment would be.
 * --self-test-stt-device=webgpu|wasm forces the inference backend.
 */

const fs = require('node:fs')
const path = require('node:path')

/** Runs in the page. Must be self-contained: it is serialised as a string. */
async function inPage(clips, bridgeUrl, sttDevice) {
  const r = {}
  const step = async (name, fn, ms = 20000) => {
    const t0 = performance.now()
    try {
      r[name] = await Promise.race([
        fn(),
        new Promise((_, no) => setTimeout(() => no(new Error(`timed out after ${ms}ms`)), ms)),
      ])
    } catch (err) {
      r[name] = { error: String(err && err.message ? err.message : err) }
    }
    if (r[name] && typeof r[name] === 'object') r[name].ms = Math.round(performance.now() - t0)
  }

  await step('isolation', async () => ({
    desktopApi: typeof window.jarvisDesktop === 'object' && Object.keys(window.jarvisDesktop),
    require: typeof window.require,
    process: typeof window.process,
    origin: location.origin,
    secureContext: window.isSecureContext,
    crossOriginIsolated: window.crossOriginIsolated,
  }))

  await step('microphone', async () => {
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput')
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    const track = stream.getAudioTracks()[0]
    const ctx = new AudioContext()
    const an = ctx.createAnalyser()
    ctx.createMediaStreamSource(stream).connect(an)
    const buf = new Float32Array(an.fftSize)
    let peak = 0
    const until = performance.now() + 1500
    while (performance.now() < until) {
      await new Promise((ok) => setTimeout(ok, 50))
      an.getFloatTimeDomainData(buf)
      for (const v of buf) peak = Math.max(peak, Math.abs(v))
    }
    const rec = typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
    stream.getTracks().forEach((t) => t.stop())
    await ctx.close()
    return { inputs: devices.length, label: track && track.label, peak: Number(peak.toFixed(4)), opusRecorder: rec }
  })

  await step('webSpeechRecognition', async () => {
    const Ctor = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!Ctor) return { exists: false }
    return await new Promise((ok) => {
      const rec = new Ctor()
      rec.continuous = true
      const done = (outcome) => {
        try {
          rec.abort()
        } catch {}
        ok({ exists: true, outcome })
      }
      rec.onerror = (e) => done(`error: ${e.error}`)
      rec.onresult = () => done('result')
      rec.onend = () => done('ended without result')
      try {
        rec.start()
      } catch (err) {
        done(`threw: ${err.message}`)
      }
      setTimeout(() => done('no event within 8s'), 8000)
    })
  }, 12000)

  await step('speechSynthesis', async () => {
    let voices = speechSynthesis.getVoices()
    if (!voices.length) {
      await new Promise((ok) => {
        speechSynthesis.addEventListener('voiceschanged', ok, { once: true })
        setTimeout(ok, 3000)
      })
      voices = speechSynthesis.getVoices()
    }
    return { voices: voices.length, british: voices.filter((v) => /en-GB/i.test(v.lang)).map((v) => v.name) }
  })

  await step('webgpu', async () => {
    if (!navigator.gpu) return { available: false }
    const a = await navigator.gpu.requestAdapter()
    return { available: Boolean(a) }
  })

  await step('bridgeHttp', async () => {
    const res = await fetch(`${bridgeUrl}/health`)
    return { status: res.status, body: await res.json() }
  }, 8000)

  await step('bridgeSocket', async () => {
    const ws = new WebSocket(bridgeUrl.replace(/^http/, 'ws'))
    return await new Promise((ok) => {
      ws.onopen = () => {
        ws.close()
        ok({ open: true })
      }
      ws.onerror = () => ok({ open: false })
    })
  }, 8000)

  await step('localStt', async () => {
    const stt = window.__jarvisStt
    if (!stt) return { error: 'window.__jarvisStt missing' }
    stt.warm(sttDevice || undefined)
    const out = []
    for (const c of clips) {
      const bytes = Uint8Array.from(atob(c.b64), (ch) => ch.charCodeAt(0))
      const t0 = performance.now()
      const text = await stt.transcribe(new Blob([bytes], { type: 'audio/wav' }))
      out.push({ clip: c.name, text, ms: Math.round(performance.now() - t0), inferMs: stt.state.lastMs })
    }
    return { ...JSON.parse(JSON.stringify(stt.state)), clips: out }
  }, 300000)

  return r
}

function clipsFrom(dir) {
  if (!dir) return []
  return fs
    .readdirSync(dir)
    .filter((f) => /^jarvis_t\d+\.wav$/.test(f))
    .sort()
    .map((f) => ({ name: f, b64: fs.readFileSync(path.join(dir, f)).toString('base64') }))
}

async function runSelfTest({ win, out, audioDir, sttDevice, bridgeUrl, extra, log }) {
  const started = Date.now()
  let report
  try {
    const clips = clipsFrom(audioDir)
    const page = await win.webContents.executeJavaScript(
      `(${inPage.toString()})(${JSON.stringify(clips)}, ${JSON.stringify(bridgeUrl)}, ${JSON.stringify(sttDevice || '')})`,
      true,
    )
    // Proof the interface itself rendered, not only that the page loaded:
    // the ignition screen, then power up as a user would and let the boot
    // sequence, the reactor and the voice loop start.
    const base = out.replace(/\.json$/i, '')
    const shots = [`${base}-ignition.png`, `${base}-running.png`]
    fs.writeFileSync(shots[0], (await win.webContents.capturePage()).toPNG())
    const booted = await win.webContents.executeJavaScript(`(async () => {
      const button = document.querySelector('button.ignition')
      if (!button) return { error: 'no ignition button' }
      button.click()
      await new Promise((r) => setTimeout(r, 16000))
      const v = window.__voice || {}
      return { voiceEngine: v.engine, voiceRunning: v.running, voiceError: v.lastError, canvas: Boolean(document.querySelector('canvas')) }
    })()`, true)
    fs.writeFileSync(shots[1], (await win.webContents.capturePage()).toPNG())
    report = { ok: true, page, booted, screenshots: shots }
  } catch (err) {
    report = { ok: false, error: String(err && err.stack ? err.stack : err) }
  }
  report = { ...report, ...extra(), seconds: Math.round((Date.now() - started) / 1000) }
  fs.writeFileSync(out, JSON.stringify(report, null, 2))
  log.info(`self-test written to ${out}`)
  return report
}

module.exports = { runSelfTest }
