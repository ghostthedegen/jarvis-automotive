import { DETAIL_MARK, splitAnswer, speakable } from '../answer'
import type { Recording } from '../scan/types'
import type { Action, Plan } from '../garage/types'

/**
 * Results as blocks: the answer JARVIS gave, laid out to be looked at.
 *
 * Every block is built from something real — the answer text that was shown
 * and spoken, a scan recording that was imported, a preview the workbook
 * produced — and from nothing else. There is no block type that can be filled
 * in without that source: a chart needs samples, sources need the answer to
 * have named them, a saved record needs the workbook to have said so. A field
 * with nothing true to say is left empty, not padded.
 *
 * The written and spoken answer are the same text: the blocks are a layout of
 * it, and a walk-through speaks each block's own visible content.
 */

export type AnswerBlock = { id: string; kind: 'answer'; text: string; highlight: string | null; next: string | null }
export type DiagnosisBlock = {
  id: string
  kind: 'diagnosis'
  vehicle: string
  codes: string[]
  meaning: string[]
  severity: string
  causes: string[]
  checks: string[]
  safety: string[]
  evidence: string[]
  status: string[]
}
export type GarageBlock = {
  id: string
  kind: 'garage'
  planId: string
  operation: string
  customer: string
  phone: string
  registration: string
  warnings: string[]
  blocked: string | null
  requiresAck: boolean
}
export type ReportBlock = {
  id: string
  kind: 'report'
  title: string
  summary: string
  findings: string[]
  recommendations: string[]
  notes: string[]
}
export type ChartBlock = {
  id: string
  kind: 'chart'
  title: string
  unit: string
  /** Seconds from the first sample, thinned for drawing. */
  t: number[]
  v: (number | null)[]
  min: number
  max: number
  latest: number | null
  samples: number
  explanation: string
}
export type ChecklistBlock = { id: string; kind: 'checklist'; title: string; steps: string[]; safety: string[] }
export type SourcesBlock = { id: string; kind: 'sources'; sources: string[]; note: string }
export type ErrorBlock = { id: string; kind: 'error'; failed: string; understood: string; known: string[]; confirm: string[] }

export type Block =
  | AnswerBlock
  | DiagnosisBlock
  | GarageBlock
  | ReportBlock
  | ChartBlock
  | ChecklistBlock
  | SourcesBlock
  | ErrorBlock

export type BlockKind = Block['kind']

export type ResultKind = 'answer' | 'diagnosis' | 'report' | 'procedure' | 'garage' | 'error'

export type Result = {
  id: string
  requestId: string
  kind: ResultKind
  title: string
  createdAt: number
  /** The spoken summary, as said. */
  summary: string
  blocks: Block[]
  tags: { codes: string[]; vehicle: string }
  /**
   * Kept for this session only, never written to storage: it holds customer
   * details, or what the user said, or is not worth keeping.
   */
  sessionOnly: boolean
  /** False while the answer is still streaming in. */
  final: boolean
  /** The conversation turn it was shown beside, for its pictures and links. Session only. */
  turnId?: string
  /** Kept in the library however many newer results arrive (library.ts canPin). */
  pinned?: boolean
}

let seq = 0
const bid = (prefix: string) => `${prefix}${Date.now().toString(36)}${(++seq).toString(36)}`

/**
 * An id for a new result: unique across restarts (it starts with the time), so
 * a new answer can never land on top of one kept from an earlier session, and
 * it says nothing about the request that made it.
 */
export const newResultId = () => bid('res')

/**
 * Blocks named by their place in the result — the second checklist is always
 * `<result>-checklist-1` — so rebuilding a result as more text streams in keeps
 * the same blocks: keyboard focus stays where it was and a walk-through's
 * highlight still finds its block.
 */
function stableIds(resultId: string, blocks: Block[]): Block[] {
  const n: Record<string, number> = {}
  return blocks.map((b) => {
    const i = n[b.kind] ?? 0
    n[b.kind] = i + 1
    return { ...b, id: `${resultId}-${b.kind}-${i}` }
  })
}

/* ------------------------------------------------------------------ text */

/**
 * One line of model text made fit to show: inline markup removed, so nothing
 * like **this** or a leading # is ever on screen, mid-stream or finished.
 */
export function cleanInline(line: string): string {
  return line
    .replace(/^\s{0,3}#{1,6}\s*/, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/(^|[\s(])\*(?!\s)([^*]+?)\*(?=[\s).,;:!?]|$)/g, '$1$2')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*|`/g, '')
    .replace(/^\s*[*•]\s+/, '- ')
    .replace(/\s+$/, '')
}

/** A list line's text, or null when the line is not a list item. */
function listItem(line: string): string | null {
  const m = /^\s*(?:[-*•]|\d{1,2}[.)])\s+(.*)$/.exec(line)
  return m ? m[1].trim() : null
}

/** "Possible causes:" on its own, or "Vehicle: BMW 320d" — a heading and what follows it. */
const HEADING = /^([A-Z][A-Za-z /&()'-]{1,40}):\s*(.*)$/

type Section = { heading: string; items: string[]; ordered: boolean }

/** The written answer split into its sections. Text before any heading goes under ''. */
export function sections(written: string): Section[] {
  const out: Section[] = []
  let cur: Section = { heading: '', items: [], ordered: false }
  for (const raw of written.split('\n')) {
    const line = cleanInline(raw)
    if (!line.trim()) continue
    const item = listItem(line)
    const h = item === null ? HEADING.exec(line.trim()) : null
    // A heading is a short label; "Note: the car was cold" with a long body is
    // also accepted, the body becoming the section's first line.
    if (h && h[1].split(' ').length <= 5) {
      if (cur.heading || cur.items.length) out.push(cur)
      cur = { heading: h[1].trim(), items: h[2] ? [h[2].trim()] : [], ordered: false }
      continue
    }
    if (item !== null) {
      if (/^\s*\d/.test(line)) cur.ordered = true
      cur.items.push(item)
    } else {
      cur.items.push(line.trim())
    }
  }
  if (cur.heading || cur.items.length) out.push(cur)
  return out
}

const has = (heading: string, ...names: RegExp[]) => names.some((n) => n.test(heading))

/** Fault codes as written: P0299, U0100, B1234-00. */
const CODE = /\b[PBCU][0-9A-F]{4}(?:-[0-9A-F]{2})?\b/g

export function codesIn(text: string): string[] {
  return [...new Set((text.toUpperCase().match(CODE) ?? []).map((c) => c.toUpperCase()))]
}

/** A value with a unit worth putting in large type, as written. */
const VALUE = /(?:^|[\s(])((?:-?\d[\d,]*(?:\.\d+)?)\s?(?:%|°C|°F|bar|psi|kPa|mbar|V|A|rpm|mph|km\/h|kph|miles|km|Nm|mm|ms|kg|litres|L|g\/s|kW|hp|bhp|£\d*))(?=$|[\s.,;:)])/

function highlightOf(text: string): string | null {
  const m = VALUE.exec(text)
  return m ? m[1].trim() : null
}

/** A closing offer — "Shall I…?", "Would you like…?" — said as the next step. */
function splitNext(text: string): { body: string; next: string | null } {
  const sentences = text.match(/[^.!?]+[.!?]+(?:\s+|$)|[^.!?]+$/g) ?? [text]
  const last = sentences[sentences.length - 1]?.trim() ?? ''
  if (sentences.length > 1 && /^(?:shall i|would you like|should i|do you want|want me to|i can also)\b/i.test(last)) {
    return { body: sentences.slice(0, -1).join('').trim(), next: last }
  }
  return { body: text.trim(), next: null }
}

/* -------------------------------------------------------------- building */

export type BuildOptions = {
  requestId: string
  /** The answer is complete. While false, a half-written last line is held back. */
  final: boolean
  /** Keeps a result's identity across the rebuilds made while it streams. */
  id?: string
  createdAt?: number
  /** Live-data recordings from the scan the question was about, if any. */
  recordings?: Recording[]
  /** At most this many charts. */
  maxCharts?: number
  turnId?: string
}

/** What is safe to lay out from a stream: never a half line, never half a marker. */
function settledText(text: string, final: boolean): string {
  if (final) return text
  let t = text.replace(/\[D?E?T?A?I?L?$/, '')
  const mark = t.indexOf(DETAIL_MARK)
  if (mark !== -1) {
    // The written part is laid out a whole line at a time.
    const nl = t.lastIndexOf('\n')
    if (nl > mark) t = t.slice(0, nl)
    else t = t.slice(0, mark + DETAIL_MARK.length)
  }
  return t
}

export function buildResult(text: string, opts: BuildOptions): Result {
  const settled = settledText(text, opts.final)
  const { summary: rawSummary, detail } = splitAnswer(settled)
  // The summary is prose. While streaming, its unfinished line can still turn
  // into structure; only lines that cannot are shown as they arrive.
  const summary = rawSummary
    .split('\n')
    .map(cleanInline)
    .filter((l) => l.trim())
    .map((l) => l.replace(/^- /, ''))
    .join(' ')
    .trim()
  const secs = detail ? sections(detail) : []
  const all = `${summary}\n${detail ?? ''}`
  const codes = codesIn(all)

  const find = (...names: RegExp[]) => secs.filter((s) => has(s.heading, ...names)).flatMap((s) => s.items)

  const vehicle = find(/^vehicle$/i).join(' ').trim()
  const codeLines = find(/^(?:fault )?codes?$|^fault codes$|^dtcs?$/i)
  const causes = find(/causes?$/i)
  const tests = find(/^(?:tests?|checks?|recommended checks|test plan|diagnostic steps)$/i)
  const steps = find(/^(?:steps?|procedure|repair steps|how to)$/i)
  const severity = find(/^severity$/i).join(' ').trim()
  const safety = [...find(/^(?:safety|safety warnings?|warnings?|caution)$/i)]
  const evidence = find(/^evidence$/i)
  const status = find(/^status$/i)
  const refs = find(/^(?:references?|sources?)$/i)
  const notes = [
    ...find(/^missing information$/i).map((l) => `Missing: ${l}`),
    ...find(/^expected results?$/i).map((l) => `Expected: ${l}`),
    ...find(/^interpreting results?$/i).map((l) => `Interpreting: ${l}`),
  ]

  const realRefs = refs.filter((r) => !/no verified reference/i.test(r))
  const refNote = refs.some((r) => /no verified reference/i.test(r)) ? 'No verified reference consulted.' : ''

  const isDiagnosis = !!detail && (codeLines.length > 0 || causes.length > 0 || tests.length > 0)
  const blocks: Block[] = []
  let kind: ResultKind = 'answer'
  let title = ''

  if (isDiagnosis) {
    kind = 'diagnosis'
    blocks.push({
      id: bid('dx'),
      kind: 'diagnosis',
      vehicle,
      codes,
      meaning: codeLines,
      severity,
      causes,
      checks: tests,
      safety,
      evidence,
      status,
    })
    if (tests.length) blocks.push({ id: bid('ck'), kind: 'checklist', title: 'Recommended checks', steps: tests, safety })
    if (notes.length) {
      blocks.push({ id: bid('rp'), kind: 'report', title: 'Supporting notes', summary: '', findings: [], recommendations: [], notes })
    }
    title = [codes.slice(0, 3).join(' · '), vehicle.replace(/\[[^\]]*\]/g, '').split(/[,.;]/)[0]?.trim()].filter(Boolean).join(' — ') || 'Diagnosis'
  } else if (detail && secs.some((s) => s.heading)) {
    kind = 'report'
    const findings = find(/findings?$|^evidence$|^summary$|^results?$/i)
    const recommendations = find(/recommendations?$|^next steps?$|^actions?$/i)
    const named = new Set(secs.filter((s) => has(s.heading, /findings?$|^evidence$|^summary$|^results?$|recommendations?$|^next steps?$|^actions?$|^references?$|^sources?$/i)))
    const rest = secs.filter((s) => !named.has(s)).flatMap((s) => (s.heading ? [`${s.heading}: ${s.items.join(' ')}`] : s.items))
    const head = secs.find((s) => s.heading)?.heading ?? 'Report'
    title = secs[0]?.heading ? head : firstSentence(summary) || head
    blocks.push({ id: bid('rp'), kind: 'report', title, summary, findings, recommendations, notes: rest })
    if (steps.length) blocks.push({ id: bid('ck'), kind: 'checklist', title: 'Procedure', steps, safety })
  } else if (detail && (steps.length || secs.some((s) => s.ordered))) {
    kind = 'procedure'
    const list = steps.length ? steps : secs.filter((s) => s.ordered).flatMap((s) => s.items)
    title = firstSentence(summary) || 'Procedure'
    blocks.push({ id: bid('ck'), kind: 'checklist', title, steps: list, safety })
  }

  // The spoken answer leads every result: it is what was heard.
  if (summary) {
    const { body, next } = splitNext(summary)
    blocks.unshift({ id: bid('an'), kind: 'answer', text: body, highlight: highlightOf(body), next })
    if (!title) title = firstSentence(body)
  } else if (detail && !blocks.length) {
    const text = secs.flatMap((s) => s.items).join(' ')
    blocks.push({ id: bid('an'), kind: 'answer', text, highlight: highlightOf(text), next: null })
    title = firstSentence(text)
  }

  if (opts.recordings?.length) {
    for (const c of chartsFrom(all, opts.recordings, opts.maxCharts ?? 2)) blocks.push(c)
  }

  if (realRefs.length || refNote) blocks.push({ id: bid('sr'), kind: 'sources', sources: realRefs, note: refNote })

  const id = opts.id ?? newResultId()
  return {
    id,
    requestId: opts.requestId,
    kind,
    title: title || 'Answer',
    createdAt: opts.createdAt ?? Date.now(),
    summary,
    blocks: stableIds(id, blocks),
    tags: { codes, vehicle: vehicle.replace(/\[[^\]]*\]/g, '').trim() },
    sessionOnly: false,
    final: opts.final,
    ...(opts.turnId ? { turnId: opts.turnId } : {}),
  }
}

function firstSentence(text: string): string {
  const s = (text.match(/^[^.!?]+[.!?]?/) ?? [''])[0].trim()
  return s.length > 72 ? `${s.slice(0, 70).trimEnd()}…` : s
}

/* ----------------------------------------------------------------- charts */

/** Most points a chart draws. The minimum and maximum come from every sample. */
const CHART_POINTS = 120

/**
 * Charts for the channels the answer talks about, from the samples in the
 * imported recording. A channel the answer does not name is not charted, and
 * nothing is charted without samples: no recording, no chart.
 */
export function chartsFrom(text: string, recordings: Recording[], max = 2): ChartBlock[] {
  const said = text.toLowerCase()
  const out: ChartBlock[] = []
  for (const rec of recordings) {
    for (const ch of rec.channels) {
      if (out.length >= max) return out
      const name = ch.name.trim()
      if (name.length < 4 || !said.includes(name.toLowerCase())) continue
      const nums = ch.values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
      if (nums.length < 3) continue
      const step = Math.max(1, Math.ceil(ch.values.length / CHART_POINTS))
      const t: number[] = []
      const v: (number | null)[] = []
      for (let i = 0; i < ch.values.length; i += step) {
        t.push(rec.t[i] ?? i)
        v.push(ch.values[i])
      }
      let min = Infinity
      let maxV = -Infinity
      for (const n of nums) {
        if (n < min) min = n
        if (n > maxV) maxV = n
      }
      const latest = [...ch.values].reverse().find((x): x is number => typeof x === 'number') ?? null
      const span = rec.t.length > 1 ? rec.t[rec.t.length - 1] - rec.t[0] : 0
      const unit = ch.unit || ''
      const fmt = (n: number) => `${Number(n.toFixed(2))}${unit ? ` ${unit}` : ''}`
      out.push({
        id: bid('ch'),
        kind: 'chart',
        title: name,
        unit,
        t,
        v,
        min,
        max: maxV,
        latest,
        samples: nums.length,
        explanation:
          `${nums.length} recorded samples${span > 0 && rec.time.unit === 's' ? ` over ${Math.round(span)} s` : ''}, ` +
          `from ${fmt(min)} to ${fmt(maxV)}. From the imported file ${rec.file}.` +
          (unit ? '' : ' The file gave no unit for this channel.'),
      })
    }
  }
  return out
}

/* ----------------------------------------------------------------- garage */

const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')

/** A preview the workbook made, as a block. Its state is read live from Garage Records. */
export function garageBlock(plan: Plan, action: Action): GarageBlock {
  const a = action as Action & { customer?: Record<string, unknown>; vehicle?: Record<string, unknown>; changes?: Record<string, unknown> }
  const customer = str(a.customer?.name) || str(a.changes?.name)
  const phone = str(a.customer?.phone) || str(a.changes?.phone)
  const registration = str(a.vehicle?.registration) || str(a.changes?.registration)
  return {
    id: bid('ga'),
    kind: 'garage',
    planId: plan.planId,
    operation: plan.title,
    customer,
    phone,
    registration,
    warnings: plan.warnings,
    blocked: plan.blocked,
    requiresAck: plan.requiresAck,
  }
}

export function garageResult(requestId: string, plan: Plan, action: Action, spoken: string): Result {
  const block = garageBlock(plan, action)
  return {
    id: bid('res'),
    requestId,
    kind: 'garage',
    title: plan.title,
    createdAt: Date.now(),
    summary: spoken,
    blocks: [block],
    tags: { codes: [], vehicle: block.registration },
    sessionOnly: true,
    final: true,
  }
}

/* ------------------------------------------------------------------ error */

export function errorResult(requestId: string, opts: { failed: string; understood: string; known?: string[]; confirm?: string[] }): Result {
  return {
    id: bid('res'),
    requestId,
    kind: 'error',
    title: 'That did not work',
    createdAt: Date.now(),
    summary: opts.failed,
    blocks: [
      {
        id: bid('er'),
        kind: 'error',
        failed: opts.failed,
        understood: opts.understood,
        known: opts.known ?? [],
        confirm: opts.confirm ?? [],
      },
    ],
    tags: { codes: codesIn(opts.understood), vehicle: '' },
    // What the user said is in it: this session only.
    sessionOnly: true,
    final: true,
  }
}

/* ----------------------------------------------------------------- layout */

/** Most primary blocks on screen at once. */
export const MAX_PRIMARY = 4

/**
 * Which blocks are on the stage and which wait behind "Show all". Sources are
 * never primary: they sit beside the result as a count.
 */
export function layoutBlocks(blocks: Block[], maxPrimary: number): { primary: Block[]; stacked: Block[]; sources: SourcesBlock | null } {
  const sources = (blocks.find((b) => b.kind === 'sources') as SourcesBlock | undefined) ?? null
  const rest = blocks.filter((b) => b.kind !== 'sources')
  const n = Math.max(1, Math.min(MAX_PRIMARY, maxPrimary))
  return { primary: rest.slice(0, n), stacked: rest.slice(n), sources }
}

/**
 * How much stage there is. A short window (1366×768, or 1920×1080 at 150%
 * scaling) shows two blocks side by side; a tall one shows four; a narrow one
 * stacks them in a column.
 */
export function stageLayout(width: number, height: number): { columns: 1 | 2; maxPrimary: number } {
  if (width < 900) return { columns: 1, maxPrimary: height < 800 ? 1 : 2 }
  return { columns: 2, maxPrimary: height < 900 ? 2 : 4 }
}

/* ------------------------------------------------------------------ speech */

const URL = /\bhttps?:\/\/\S+|\bwww\.\S+/gi

/** A block's own visible content, as one string, labels and links left out. */
function visibleLines(b: Block): string[] {
  switch (b.kind) {
    case 'answer':
      return [b.text, b.next ?? '']
    case 'diagnosis':
      return [
        ...b.meaning,
        b.severity ? `Severity: ${b.severity}` : '',
        b.causes.length ? `Likely causes: ${b.causes.slice(0, 3).join('; ')}` : '',
        ...b.safety.map((s) => `Safety: ${s}`),
      ]
    case 'checklist':
      return [...b.steps.map((s, i) => `Step ${i + 1}: ${s}`), ...b.safety.map((s) => `Safety: ${s}`)]
    case 'report':
      return [b.summary, ...b.findings, ...b.recommendations, ...b.notes]
    case 'chart':
      return [b.explanation.replace(/ From the imported file .*$/, '')]
    case 'garage':
      return [b.operation, b.blocked ?? '', ...b.warnings]
    case 'sources':
      return []
    case 'error':
      return [b.failed, ...b.known]
  }
}

/**
 * What a walk-through says for a block: what is shown in it, readable aloud.
 * Links and the bracketed labels on screen — [current], [Scanner p2 L9] — are
 * for the eye and are not read.
 */
export function spokenFor(b: Block): string {
  const lines = visibleLines(b)
    .map((l) => l.replace(URL, '').replace(/\s*\[[^\]]*\]/g, '').trim())
    .filter(Boolean)
  return speakable(lines.join('\n'))
}

/** A plain-text copy of a result, for the clipboard. */
export function plainResult(r: Result): string {
  return r.blocks
    .flatMap((b) => {
      const lines = visibleLines(b).filter(Boolean)
      if (b.kind === 'sources') return b.sources.length ? ['Sources:', ...b.sources] : b.note ? [b.note] : []
      return lines
    })
    .join('\n')
}
