// Test doubles for the God's Eye view tests: a fake `electron` and window, nothing real.
import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

export class FakeContents extends EventEmitter {
  constructor() {
    super()
    this.muted = false
    this.destroyed = false
    this.url = ''
    this.loads = []
    this.openHandler = null
    this.ignoreLoads = false
  }
  setAudioMuted(v) { this.muted = v }
  setWindowOpenHandler(fn) { this.openHandler = fn }
  loadURL(u) { this.loads.push(u); if (!this.ignoreLoads) this.url = u; return Promise.resolve() }
  getURL() { return this.url }
  isDestroyed() { return this.destroyed }
  close() { this.destroyed = true }
  reload() { this.reloaded = (this.reloaded ?? 0) + 1 }
  /** A scripted page: `scripts` maps a substring of the code to what it answers. */
  executeJavaScript(code) {
    this.executed = [...(this.executed ?? []), code]
    for (const [needle, answer] of this.scripts ?? []) if (code.includes(needle)) return Promise.resolve(typeof answer === 'function' ? answer(code) : answer)
    return Promise.resolve(null)
  }
}

/** A fake utility process: says `listening` (or fails) as scripted. */
export class FakeChild extends EventEmitter {
  constructor(script) {
    super()
    this.script = script
    this.killed = false
    this.posted = []
    this.pid = 4242
    queueMicrotask(() => script.reply?.(this))
  }
  postMessage(m) { this.posted.push(m) }
  kill() { this.killed = true; this.emit('exit', 0) }
}

export function fakeElectron({ zoom = 1, size = { width: 1000, height: 800 }, child = { reply: (c) => c.emit('message', { type: 'listening', port: 50123 }) } } = {}) {
  const views = []
  const forks = []
  const protocols = []
  const sessions = new Map()
  const handles = new Map()
  const appOn = new Map()
  class WebContentsView {
    constructor(opts) {
      this.opts = opts
      this.webContents = new FakeContents()
      this.visible = true
      this.bounds = null
      views.push(this)
    }
    setBounds(b) { this.bounds = b }
    setVisible(v) { this.visible = v }
  }
  const win = Object.assign(new EventEmitter(), {
    children: [],
    focused: 0,
    fullscreen: false,
    sent: [],
    contentView: {
      addChildView(v) { win.children.push(v) },
      removeChildView(v) { win.children.splice(win.children.indexOf(v), 1) },
    },
    getContentBounds: () => size,
    isDestroyed: () => false,
    isFullScreen: () => win.fullscreen,
    setFullScreen(v) { win.fullscreen = v },
  })
  win.webContents = { getZoomFactor: () => zoom, focus() { win.focused += 1 }, send: (...a) => win.sent.push(a), mainFrame: { url: 'app://jarvis/index.html' } }
  const session = {
    fromPartition(name) {
      if (!sessions.has(name)) {
        const s = { name, protocol: { handle: (scheme, fn) => protocols.push([name, scheme, fn]) } }
        for (const m of ['setPermissionRequestHandler', 'setPermissionCheckHandler', 'setDevicePermissionHandler', 'setDisplayMediaRequestHandler', 'setUSBProtectedClassesHandler'])
          s[m] = (fn) => { s[`${m}Fn`] = fn }
        sessions.set(name, s)
      }
      return sessions.get(name)
    },
  }
  const ipcMain = { handle: (ch, fn) => handles.set(ch, fn) }
  const app = { isPackaged: false, on: (ev, fn) => appOn.set(ev, fn), getPath: () => '/tmp/jarvis-gev-fake-userdata' }
  const utilityProcess = { fork: (...a) => { const c = new FakeChild(child); forks.push({ args: a, child: c }); return c } }
  const net = { fetch: async () => new Response('{}') }
  return { electron: { WebContentsView, session, ipcMain, app, utilityProcess, net }, win, views, sessions, handles, appOn, forks, protocols }
}

export const pageEvent = () => ({ prevented: false, preventDefault() { this.prevented = true } })
export const wait = (ms) => new Promise((r) => setTimeout(r, ms))

/** A tiny but complete build folder (manifest included) in a fresh temp folder. Never removed here. */
export function makeBuild(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-gev-test-'))
  const files = { 'client/index.html': '<html>globe</html>', 'client/assets/app.js': 'console.log(1)', 'harness/main.mjs': 'export const startServer = 1', 'places/cities.json': '[]', ...extra }
  const manifest = { version: 1, files: {} }
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), text)
    manifest.files[rel] = { size: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') }
  }
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
  return dir
}
