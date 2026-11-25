import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
// @ts-ignore the test project does not set --jsx; the app project type-checks these components
import { ResearchCardView } from './ResearchCard'
// @ts-ignore as above
import { ResearchWorkspaceView } from './ResearchWorkspace'
import { INITIAL, type ResearchState } from '../../lib/research/state'
import { sampleReport } from '../../lib/research/sample'
import type { ResearchReport } from '../../lib/research/types'

// The views take their state as a prop: a server render of the store always sees its initial state.
let state: ResearchState = INITIAL
const set = (over: Partial<ResearchState>) => {
  state = { ...INITIAL, ...over }
}
const card = () => renderToStaticMarkup(createElement(ResearchCardView, { s: state }))
const space = () => renderToStaticMarkup(createElement(ResearchWorkspaceView, { s: state }))
const open = (over: Partial<typeof INITIAL> = {}, report: ResearchReport = sampleReport()) =>
  set({ flow: 'presenting', workspaceOpen: true, report, jobId: report.jobId, ...over })

beforeEach(() => set({}))

const progress = (stage: 'planning' | 'searching' | 'reading' | 'crosschecking' | 'building', counts = { sourcesFound: null, sourcesCited: null, blocksReady: null, blocksTotal: null } as Record<string, number | null>) => ({
  jobId: 'j', seq: 1, stage, task: 'Searching the web', elapsedMs: 65_000, at: Date.now(), counts: counts as never,
})

test('nothing shows while idle, or while the workspace is open', () => {
  assert.equal(card(), '')
  open()
  assert.equal(card(), '')
  set({})
  assert.equal(space(), '')
})

test('the researching card shows the real stage, dashes for unknown counts, elapsed time and Cancel', () => {
  set({ flow: 'researching', jobId: 'j', topic: 'Zorblax-9 hover-bikes', progress: progress('reading', { sourcesFound: 4, sourcesCited: null, blocksReady: null, blocksTotal: null }) })
  const html = card()
  assert.match(html, /Research: Zorblax-9 hover-bikes/)
  assert.match(html, /Reading/)
  assert.match(html, /<dt>Sources found<\/dt><dd>4<\/dd>/)
  assert.match(html, /<dt>Sources cited<\/dt><dd>—<\/dd>/)
  assert.match(html, /<dt>Panels<\/dt><dd>—<\/dd>/)
  assert.match(html, /<dd>1:0\d<\/dd>/)
  assert.match(html, /Cancel research/)
  assert.match(html, /aria-current="step"[^>]*>Read</)
  assert.doesNotMatch(html, /Present/)
})

test('every stage of the real pipeline can be shown', () => {
  for (const stage of ['planning', 'searching', 'reading', 'crosschecking', 'building'] as const) {
    set({ flow: 'researching', jobId: 'j', progress: progress(stage) })
    assert.match(card(), new RegExp(`aria-current="step"[^>]*>${{ planning: 'Plan', searching: 'Search', reading: 'Read', crosschecking: 'Check', building: 'Build' }[stage]}`))
  }
})

test('the ready card offers Present, Not now and Dismiss, and counts come from the report', () => {
  set({ flow: 'ready_prompt', report: sampleReport(), jobId: 'j' })
  const html = card()
  assert.match(html, /Research ready/)
  assert.match(html, /5 sources checked · 4 findings · 10\/10 panels/)
  for (const label of ['Present', 'Not now', 'Dismiss']) assert.match(html, new RegExp(`>${label}<`))
})

test('failed and cancelled cards say so plainly and never claim research happened', () => {
  set({ flow: 'failed', errorCode: 'no_sources', topic: 'Nimbus quantum kettles' })
  const failed = card()
  assert.match(failed, /nothing to report/)
  assert.match(failed, /Try again/)
  assert.doesNotMatch(failed, /Present/)
  set({ flow: 'failed', errorCode: 'disabled', topic: 'Nimbus quantum kettles' })
  const off = card()
  assert.match(off, /isn’t switched on/)
  assert.doesNotMatch(off, /Try again/)
  set({ flow: 'cancelled' })
  assert.match(card(), /Research cancelled/)
})

test('a closed report keeps a chip with Reopen; pinned says so', () => {
  set({ flow: 'closed', report: sampleReport(), pinned: true })
  const html = card()
  assert.match(html, /pinned/)
  assert.match(html, />Reopen</)
})

test('the workspace shows every ready panel, with all the controls', () => {
  open()
  const html = space()
  for (const id of ['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7', 'b8', 'b9', 'b10']) assert.match(html, new RegExp(`data-panel="${id}"`), id)
  for (const label of ['Walk me through it', 'Previous', 'Next', 'Show sources', 'Expand into full application', 'Pin', 'Close', 'Close and return to tray']) {
    assert.match(html, new RegExp(`>${label}<`), label)
  }
  assert.doesNotMatch(html, /Retry failed section/)
  assert.match(html, /<svg[^>]*role="img"[^>]*aria-label="Price by model: Alpha £1,299, Beta £1,499, Gamma £1,899"/)
  assert.match(html, /No sourced data/)
  assert.match(html, /Sources disagree/)
})

test('a failed panel says so and offers Retry; the bar offers it too; pending and skipped panels are not drawn', () => {
  const r = sampleReport({ failedComparison: true })
  r.blocks = r.blocks.map((b) => (b.kind === 'numbers' ? { ...b, status: 'skipped' as const } : b))
  open({}, r)
  const html = space()
  assert.match(html, /rs-panel-failed/)
  assert.match(html, /This section did not finish/)
  assert.equal((html.match(/Retry failed section/g) ?? []).length, 2)
  assert.doesNotMatch(html, /data-panel="b4"/)
  open({ retrying: 'b3' }, r)
  assert.match(space(), /disabled=""[^>]*>Retrying</)
})

test('the narrated panel is highlighted, and only that one', () => {
  open({ walking: true, activePanel: 'b3' })
  const html = space()
  assert.equal((html.match(/data-active="true"/g) ?? []).length, 1)
  assert.match(html, /data-panel="b3"/)
  assert.match(html, /data-walking="true"/)
  assert.match(html, /rs-scan/)
})

test('the source drawer lists every source and only offers Open for a safe address', () => {
  const r = sampleReport()
  r.sources[1] = { ...r.sources[1], url: 'javascript:alert(1)' }
  open({ sourcesOpen: true, focusSource: 's3' }, r)
  const html = space()
  assert.match(html, /role="dialog" aria-label="Sources"/)
  assert.match(html, /Hide sources/)
  assert.equal((html.match(/<li class="rs-source"/g) ?? []).length, 5)
  assert.match(html, /data-focus="true"/)
  assert.equal((html.match(/Open in browser/g) ?? []).length, 4)
  assert.doesNotMatch(html, /javascript:/)
})

test('hostile report text is shown as text: no script, handlers or markup get through', () => {
  const r = sampleReport()
  r.title = 'Research: <script>alert(1)</script>'
  r.claims[0] = { ...r.claims[0], text: '<img src=x onerror=alert(1)> and <b onmouseover=x>bold</b> javascript:alert(1)' }
  r.sources[0] = { ...r.sources[0], title: '"><svg onload=alert(1)>', publisher: '<i>pub</i>' }
  open({}, r)
  const html = space()
  assert.doesNotMatch(html, /<script/i)
  assert.doesNotMatch(html, /<img/i)
  assert.doesNotMatch(html, /<svg onload/i)
  assert.doesNotMatch(html, /<b onmouseover/i)
  assert.doesNotMatch(html, /<i>pub/)
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/)
})

test('the workspace loads nothing from the web: no images, no remote URLs in the markup', () => {
  open({ sourcesOpen: true })
  const html = space()
  assert.doesNotMatch(html, /<img|<iframe|<video|<link|<object/i)
  assert.doesNotMatch(html, /(?:src|href)="https?:/i)
})

test('no research UI file sets HTML from a string', () => {
  const dir = fileURLToPath(new URL('.', import.meta.url))
  const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]))
  const files = walk(dir).filter((f) => /\.tsx?$/.test(f) && !/\.test\.ts$/.test(f))
  assert.ok(files.length >= 8)
  for (const f of files) {
    const code = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
    assert.ok(!/dangerouslySetInnerHTML|innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/.test(code), f)
    assert.ok(code.split('\n').length < 500, `${f} is too long`)
  }
})

test('fact excerpt is rendered as plain text next to the claim', () => {
  const report = sampleReport()
  const c = report.claims.find((item) => item.kind === 'fact')!
  c.quote = 'Excerpt <quoted> & retained'
  open({}, report)
  assert.match(space(), /Excerpt &lt;quoted&gt; &amp; retained/)
})

test('mixed-sign and all-negative chart bars stay in SVG and start at zero', () => {
  for (const values of [[-10, 5, 20], [-10, -5, -20]]) {
    const report = sampleReport()
    const chart = report.blocks.find((b) => b.kind === 'chart')!
    if (chart.kind !== 'chart') throw new Error('missing chart')
    chart.series[0].points.forEach((p, i) => { p.y = values[i] })
    open({}, report)
    const html = space()
    const axis = html.match(/<line class="rs-axis"[^>]*y1="([\d.]+)"/)
    assert.ok(axis)
    const zero = Number(axis[1])
    const bars = [...html.matchAll(/<rect class="rs-bar"[^>]*y="([\d.]+)"[^>]*height="([\d.]+)"/g)]
    assert.equal(bars.length, 3)
    bars.forEach((bar, i) => {
      const y = Number(bar[1]), height = Number(bar[2])
      assert.ok(y >= 0 && y + height <= 230)
      assert.ok(Math.abs((values[i] < 0 ? y : y + height) - zero) < 0.001)
    })
  }
})
