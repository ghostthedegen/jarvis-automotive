'use strict'
/**
 * `JARVIS.exe --update-probe=<report.json> [--update-probe-seed] [--update-probe-wait=<seconds>]`
 *
 * For the Windows install-and-update test (desktop/scripts/update-test-win.mjs)
 * and nothing else: it exists only in builds stamped for the 'test' channel —
 * main.cjs never calls it in a stable build. Unlike --self-test it runs on the
 * real profile, because the point is to see that profile survive an update.
 *
 *   --update-probe-seed   save a marked diagnostic case and a setting the way
 *                         the app does (localStorage), then reload so the app
 *                         itself loads them
 *   --update-probe-wait   wait up to N seconds for the updater to finish
 *                         (ready, current or error) before reporting
 *   --update-probe-claude ask Claude one short question through the bridge,
 *                         over the page's own WebSocket, and report the answer
 *   --update-probe-restart then try "Restart and install": first with unsaved
 *                         work reported (must be refused), then without
 *
 * The report says which version is running, what the updater did, whether the
 * marked case and setting are there and still readable, and whether the bridge
 * answers. Then the app quits — normally, so a ready update installs exactly
 * as it would for a mechanic closing JARVIS.
 */

const fs = require('node:fs')

const MARKER = 'update-probe-case'

/** Runs in the page; serialised, so self-contained. */
function seedInPage(marker) {
  const now = Date.now()
  const report = {
    fileName: 'update-probe.csv',
    kind: 'csv',
    importedAt: now,
    sample: true,
    vehicle: { make: 'Probe', model: 'Update Test', vin: 'WBA0SAMPLE0000077' },
    manual: [],
    customer: {},
    dtcs: [{ code: 'P0299', description: 'Turbocharger underboost', status: 'confirmed', source: { file: 'update-probe.csv', row: 2 } }],
    measurements: [],
    clearSystems: [],
    warnings: [],
    rowCount: 1,
  }
  const kase = {
    id: marker,
    createdAt: now,
    updatedAt: now,
    vehicleKey: 'VIN:WBA0SAMPLE0000077',
    conversationIds: ['update-probe'],
    report,
    notes: 'Saved before the update.',
    tests: [],
    findings: [],
    thread: [],
    customerReport: null,
  }
  const raw = localStorage.getItem('jarvis.cases.v1')
  const cases = (raw ? JSON.parse(raw) : []).filter((c) => c && c.id !== marker)
  cases.push(kase)
  localStorage.setItem('jarvis.cases.v1', JSON.stringify(cases))
  localStorage.setItem('jarvis.answerDetail', 'detailed')
  return cases.length
}

/** Runs in the page. */
function readInPage(marker) {
  let cases = []
  let error = null
  try {
    cases = JSON.parse(localStorage.getItem('jarvis.cases.v1') || '[]')
  } catch (e) {
    error = String(e)
  }
  // The same test loadCases applies: what the app would actually show.
  const usable = Array.isArray(cases) ? cases.filter((c) => c && typeof c.id === 'string' && c.report && Array.isArray(c.report.dtcs)) : []
  const probe = usable.find((c) => c.id === marker)
  return {
    keys: Object.keys(localStorage).sort(),
    cases: usable.length,
    markerCase: probe ? { notes: probe.notes, dtc: probe.report.dtcs[0] && probe.report.dtcs[0].code } : null,
    answerDetail: localStorage.getItem('jarvis.answerDetail'),
    error,
  }
}

/** Runs in the page: the bridge as the interface reaches it — its origin, its CSP. */
async function bridgeInPage(url) {
  try {
    const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(5000) })
    const body = await res.json().catch(() => null)
    return { status: res.status, ok: body ? body.ok === true : false }
  } catch (err) {
    return { error: String(err && err.message ? err.message : err) }
  }
}

/** Runs in the page: one question to Claude, the way the interface asks. */
async function claudeInPage(url) {
  const key = (window.jarvisDesktop && window.jarvisDesktop.bridgeKey && (await window.jarvisDesktop.bridgeKey())) || ''
  return new Promise((resolve) => {
    const id = `update-probe-${Date.now()}`
    const target = `${url.replace(/^http/, 'ws')}/ws`
    const ws = key ? new WebSocket(target, ['jarvis.v1', `jarvis-key.${key}`]) : new WebSocket(target)
    let text = ''
    const done = (r) => {
      clearTimeout(timer)
      try {
        ws.close()
      } catch {
        /* closed */
      }
      resolve(r)
    }
    const timer = setTimeout(() => done({ error: 'no answer within 120s', text }), 120000)
    ws.onopen = () => ws.send(JSON.stringify({ type: 'ask', id, text: 'Connection test from the JARVIS update check. Reply with the single word PONG.' }))
    ws.onerror = () => done({ error: 'websocket error' })
    ws.onmessage = (e) => {
      let m
      try {
        m = JSON.parse(e.data)
      } catch {
        return
      }
      if (m.ask !== id) return
      if (m.type === 'text' && typeof m.delta === 'string') text += m.delta
      if (m.type === 'error') done({ error: m.message, text })
      if (m.type === 'done') done({ ok: /pong/i.test(text), text: text.slice(0, 200) })
    }
  })
}

async function runProbe({ win, out, seed, waitSeconds, claude, restart, updater, bridgeUrl, extra }) {
  const report = { at: new Date().toISOString(), ...extra() }
  const wc = win.webContents
  const run = (fn, ...args) => wc.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`, true)
  try {
    if (seed) {
      report.seeded = await run(seedInPage, MARKER)
      await new Promise((resolve) => {
        wc.once('did-finish-load', resolve)
        wc.reload()
      })
    }
    if (waitSeconds > 0) {
      const until = Date.now() + waitSeconds * 1000
      while (Date.now() < until && !['ready', 'current', 'error', 'disabled'].includes(updater.state().status)) {
        await new Promise((r) => setTimeout(r, 500))
      }
    }
    report.updater = updater.state()
    report.storage = await run(readInPage, MARKER)
    report.bridge = await run(bridgeInPage, bridgeUrl)
    if (claude) report.claude = await run(claudeInPage, bridgeUrl)
    report.pageTitle = wc.getTitle()
    if (restart) {
      updater.setUnsaved(['Technician notes not saved'])
      report.restartWhileUnsaved = await restart()
      updater.setUnsaved([])
      report.restart = await restart()
    }
  } catch (err) {
    report.error = String(err && err.stack ? err.stack : err)
  }
  fs.writeFileSync(out, JSON.stringify(report, null, 2))
}

module.exports = { runProbe, MARKER }
