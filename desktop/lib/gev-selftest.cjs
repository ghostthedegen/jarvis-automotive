'use strict'
/**
 * Test hooks for the globe. Inert unless the app was started with
 * --always-ready-test=<absolute folder> (the same flag main.cjs's own hooks use):
 * then a command file <folder>/gev-command.json is read every 300 ms and each
 * answer is appended to <folder>/gev-events.jsonl. Commands are fixed names with
 * plain data; nothing here evaluates text it was given. Answers never contain the
 * data server's secret or any page content beyond the numbers asked for.
 */

const fs = require('node:fs')
const path = require('node:path')

// Named, fixed page probes: S3 (origin, resources), S7 (imagery, credits), S10 (shapes), S11 (microphone).
const PROBES = {
  origin: `(() => ({ origin: location.origin, search: location.search, hidden: document.hidden, resourceOrigins: [...new Set(performance.getEntriesByType('resource').map((e) => { try { return new URL(e.name).origin } catch { return '?' } }))].slice(0, 40), uses4173: performance.getEntriesByType('resource').some((e) => /:4173/.test(e.name)), resources: performance.getEntriesByType('resource').length }))()`,
  shapes: `(() => { const g = window.__godsEyeView; const v = g?.viewer; const s = window.__gevContextStore; const e = s?.entities && typeof s.entities.values === 'function' ? [...s.entities.values()][0] : null; const L = v?.imageryLayers; const host = (u) => { try { return new URL(u, location.href).host } catch { return '?' } }; return { gevKeys: Object.keys(g ?? {}).slice(0, 30), viewerCtor: v?.constructor?.name, cameraKeys: ['heading', 'pitch', 'roll', 'positionCartographic', 'position'].filter((k) => k in (v?.camera ?? {})), heading: v?.camera?.heading, pitch: v?.camera?.pitch, storeKeys: Object.keys(s ?? {}).slice(0, 20), selectedEntityId: s?.selectedEntityId ?? null, entityCount: s?.entities?.size ?? null, entityKeys: e ? Object.keys(e).slice(0, 30) : null, terrain: v?.terrainProvider?.constructor?.name, imagery: L ? Array.from({ length: L.length }, (_, i) => { const p = L.get(i).imageryProvider; return { ctor: p?.constructor?.name, host: host(p?.url ?? p?._url ?? '') } }) : null, layers: g?.dataManager?.getAll?.().length ?? null, credits: [...document.querySelectorAll('.cesium-credit-container, #cesium-credits')].map((n) => n.innerText.replace(/\\s+/g, ' ').slice(0, 300)).slice(0, 3) } })()`,
  loader: `(() => ({ loader: document.querySelector('.loader-status')?.textContent?.slice(0, 200) ?? null, loadingScreenShown: !!document.getElementById('loading-screen') && getComputedStyle(document.getElementById('loading-screen')).display !== 'none', hidden: document.hidden, hasGevView: typeof window.__godsEyeView, hasCesium: typeof window.Cesium, bootBase: globalThis.GEV_APP_BASE_URL ?? null, title: document.title }))()`,
  gumInstall: `(() => { if (window.__gumCount === undefined) { window.__gumCount = 0; const md = navigator.mediaDevices; if (md && md.getUserMedia) { const orig = md.getUserMedia.bind(md); md.getUserMedia = (...a) => { window.__gumCount++; return orig(...a) } } } return true })()`,
  gum: `(async () => { let mic = 'n/a'; try { mic = (await navigator.permissions.query({ name: 'microphone' })).state } catch {} return { gumCalls: window.__gumCount ?? 'not-installed', microphone: mic, hasMediaDevices: !!navigator.mediaDevices } })()`,
}

// Fixed, named reads and clicks of JARVIS's own window (the tab's panel), never text from a command.
const WINDOW = {
  area: `document.documentElement.dataset.area ?? null`,
  composer: `(() => { const i = document.querySelector('.pr-input'); return { open: !!i, hasValue: !!i?.value } })()`,
  panel: `(() => ({ open: !!document.querySelector('.gev-panel'), hasStatus: !!document.querySelector('[data-testid="gev-status"]'), hasCard: !!document.querySelector('[data-testid="gev-card"]') }))()`,
  'toggle-panel': `(() => { const b = document.querySelector('.gev-bar button[aria-expanded]'); if (!b) return false; b.click(); return true })()`,
  'click-first-camera': `(() => { const b = document.querySelector('.gev-list[aria-label="Cameras"] button'); if (!b) return false; b.click(); return true })()`,
  // Real hit-testing: the element under the centre of each control is that control (booleans only).
  hit: `(() => { const at = (sel) => { const el = document.querySelector(sel); if (!el) return false; const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return false; const t = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return !!t && (t === el || el.contains(t)) }; const zoom = [...document.querySelectorAll('.gev-details button')].find((b) => b.textContent.trim() === 'Zoom in'); const z = (() => { if (!zoom) return false; const r = zoom.getBoundingClientRect(); const t = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return !!t && (t === zoom || zoom.contains(t)) })(); return { search: at('.gev-input'), layer: at('.gev-switch'), zoom: z, hide: at('.gev-bar button[aria-expanded]') } })()`,
  'zoom-rect': `(() => { const b = [...document.querySelectorAll('.gev-details button')].find((x) => x.textContent.trim() === 'Zoom in'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), width: Math.round(r.width), height: Math.round(r.height) } })()`,
  slot: `(() => { const r = document.querySelector('.gev-slot')?.getBoundingClientRect(); return r ? { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } : null })()`,
}

// Counts getUserMedia / getDisplayMedia from the very start of every page (S11): added before any page script runs.
const GUM_COUNTER = `(() => { window.__gumCalls = 0; const md = navigator.mediaDevices; if (!md) return; for (const k of ['getUserMedia', 'getDisplayMedia']) { const f = md[k]; if (typeof f === 'function') md[k] = function (...a) { window.__gumCalls++; return f.apply(this, a) } } })()`

// Frames the page really draws in a window of time (S9): zero while the view is hidden means it stops rendering.
const rafProbe = (ms) => `new Promise((resolve) => { let n = 0; const t0 = performance.now(); const tick = () => { n++; if (performance.now() - t0 < ${ms}) requestAnimationFrame(tick); else resolve({ frames: n, ms: Math.round(performance.now() - t0), hidden: document.hidden, visibility: document.visibilityState }) }; requestAnimationFrame(tick); setTimeout(() => resolve({ frames: n, timedOut: true, hidden: document.hidden, visibility: document.visibilityState }), ${ms + 2500}) })`

// Page-controlled values never reach the event log. Keep only known structural facts.
const SAFE_KEYS = new Set(['ok', 'open', 'hasValue', 'hasStatus', 'hasCard', 'hidden', 'loading', 'loadingScreenShown', 'hasMediaDevices', 'timedOut', 'reloading', 'frames', 'ms', 'gumCalls', 'level', 'code', 'phase', 'outcome', 'state', 'result', 'search', 'layer', 'zoom', 'hide', 'x', 'y', 'width', 'height', 'heightM'])
const SAFE_WORDS = new Set(['ready', 'loading', 'starting', 'off', 'failed', 'unavailable', 'degraded', 'stopped', 'confirmed', 'unconfirmed', 'not_ready'])
function safeObservation(value, depth = 0) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || depth > 3) return {}
  const out = {}
  for (const [key, v] of Object.entries(value)) {
    if (!SAFE_KEYS.has(key)) continue
    if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e9) || (typeof v === 'string' && SAFE_WORDS.has(v))) out[key] = v
    else if (v && typeof v === 'object') out[key] = safeObservation(v, depth + 1)
  }
  return out
}

function start({ gev, getWindow = () => null, electron, dir, log = () => {} }) {
  if (!path.isAbsolute(dir)) return
  const file = path.join(dir, 'gev-command.json')
  const emit = (type, data = {}) => {
    try {
      fs.appendFileSync(path.join(dir, 'gev-events.jsonl'), `${JSON.stringify({ t: Date.now(), type, ...(typeof data.tag === 'string' && /^[st]\d{1,20}$/.test(data.tag) ? { tag: data.tag } : {}), ...safeObservation(data) })}\n`)
    } catch {}
  }
  const page = () => gev.view.contents()
  // The page's warnings and errors (text only, trimmed), for the first minutes of each page.
  const watched = new WeakSet()
  let consoleSeen = 0
  const watchConsole = () => {
    const c = page()
    if (!c || watched.has(c)) return
    watched.add(c)
    c.on('console-message', (a, b, c2, d) => {
      const e = a && typeof a === 'object' && 'message' in a ? a : { level: b, message: c2, sourceId: d }
      const level = typeof e.level === 'number' ? e.level : ({ info: 0, warning: 1, error: 2, debug: 0 })[e.level] ?? 0
      if (level < 1 || consoleSeen > 120) return
      consoleSeen++
      emit('gev-console', { level: Math.min(2, level) })
    })
    c.on('render-process-gone', (_e) => emit('gev-page-gone'))
    c.on('did-fail-load', (_e, code) => emit('gev-load-fail', { code: Number.isInteger(code) ? code : 0 }))
  }
  const probe = async (kind) => {
    const c = page()
    if (!c || !Object.hasOwn(PROBES, kind)) return { error: 'no-page-or-probe' }
    try {
      return await c.executeJavaScript(PROBES[kind])
    } catch {
      return { error: 'probe-failed' }
    }
  }
  const metrics = () =>
    electron.app.getAppMetrics().map((m) => ({ type: m.type, name: m.serviceName ?? m.name ?? '', pid: m.pid, cpu: Math.round((m.cpu?.percentCPUUsage ?? 0) * 10) / 10, workingSetMB: Math.round((m.memory?.workingSetSize ?? 0) / 1024) }))

  async function run(cmd) {
    switch (cmd.cmd) {
      case 'gev-call': {
        const v = gev.validateRequest(cmd.req)
        return v.ok ? { result: await gev.dispatch(v.req) } : { result: { ok: false, reason: 'invalid' } }
      }
      case 'gev-probe':
        return { kind: String(cmd.kind), result: await probe(String(cmd.kind)) }
      case 'gev-state':
        return { state: gev.snap() }
      case 'gev-height': {
        const h = gev.snap()?.camera?.heightM
        return { result: { heightM: Number.isFinite(h) ? Math.round(h) : -1 } }
      }
      case 'gev-server':
        return { state: gev.server?.state(), port: gev.server?.endpoint()?.port ?? 0, pid: gev.server?.pid() ?? 0, nodeVersion: gev.server?.versions() ?? '' }
      case 'gev-protocol':
        return { stats: gev.protocolStats?.() ?? null }
      case 'gev-metrics':
        return { processes: metrics() }
      case 'gev-window': {
        const w = getWindow()
        if (!w || w.isDestroyed() || !Object.hasOwn(WINDOW, String(cmd.name))) return { error: 'no-window-or-name' }
        return { name: String(cmd.name), result: await w.webContents.executeJavaScript(WINDOW[String(cmd.name)]) }
      }
      case 'gev-raf': {
        const c = page()
        return c ? { result: await c.executeJavaScript(rafProbe(Math.min(10000, Math.max(500, Number(cmd.ms) || 2000)))) } : { error: 'no-page' }
      }
      case 'gev-gum-from-start': {
        const c = page()
        if (!c) return { error: 'no-page' }
        if (!c.debugger.isAttached()) c.debugger.attach('1.3')
        await c.debugger.sendCommand('Page.enable')
        await c.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: GUM_COUNTER })
        gev.view.reload()
        return { reloading: true }
      }
      case 'gev-gum-read': {
        const c = page()
        return c ? { result: await c.executeJavaScript(`({ gumCalls: window.__gumCalls ?? 'not-installed' })`) } : { error: 'no-page' }
      }
      case 'gev-view-shot': {
        const c = page()
        if (!c) return { error: 'no-page' }
        const img = await c.capturePage()
        const out = path.join(dir, `${String(cmd.name ?? 'view').replace(/[^\w-]/g, '')}.png`)
        fs.writeFileSync(out, img.toPNG())
        return { file: out, size: img.getSize() }
      }
    }
    return { error: 'unknown' }
  }

  setInterval(() => {
    watchConsole()
    let cmd
    try {
      cmd = JSON.parse(fs.readFileSync(file, 'utf8'))
      fs.rmSync(file)
    } catch {
      return
    }
    if (!['gev-call', 'gev-probe', 'gev-state', 'gev-server', 'gev-protocol', 'gev-metrics', 'gev-window', 'gev-raf', 'gev-gum-from-start', 'gev-gum-read', 'gev-view-shot', 'gev-height'].includes(cmd?.cmd)) return
    run(cmd).then((r) => emit(cmd.cmd, { tag: cmd.tag ?? null, ...r }), () => emit(cmd.cmd, { tag: cmd.tag ?? null, error: 'threw' }))
  }, 300).unref()
  emit('gev-selftest-ready', {})
  log('info', 'gev: test hooks on')
}

module.exports = { start, PROBES, WINDOW, safeObservation }
