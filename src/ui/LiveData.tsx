import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent, type KeyboardEvent as RKeyboardEvent } from 'react'
import { useScan } from '../scanStore'
import { useUnsaved } from '../unsaved'
import { importFile, ImportError } from '../lib/scan/importer'
import { analyse, pairs, rpmChannel, type Analysis, type Comparison } from '../lib/scan/analysis'
import { pressureNote, type LiveView } from '../lib/scan/liveContext'
import { fmt } from '../lib/scan/numbers'
import { keyReadings } from '../lib/scan/keyReadings'
import type { Channel, Recording, ScanCase } from '../lib/scan/types'

/**
 * Live Data: a recording's channels as graphs, and what the analysis found.
 *
 * One panel per unit, stacked on a shared time axis — never two scales on one
 * panel, so a pressure and an engine speed are never drawn as though one
 * could be read off the other. Requested and actual of the same unit share a
 * panel, requested dashed, so a shortfall is the gap between two lines.
 *
 * Every figure under the graph comes from analysis.ts and states its rule.
 * The words matter: a deviation is "measured", never "a fault"; the
 * thresholds are settings on this screen, not the manufacturer's numbers.
 */

/** Categorical slots, validated as a set against the workspace's dark surface. Fixed order, never cycled. */
const SERIES = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#9085e9']
const MAX_SELECTED = SERIES.length

const REQ = /\b(?:requested|request|req|specified|spec|desired|target|commanded|command|cmd|set ?point|setpoint|nominal)\b/i
const ACT = /\b(?:actual|measured)\b/i

const tUnit = (r: Recording) => (r.time.unit === 's' ? 's' : '')
const timeLabel = (r: Recording, t: number) => `${fmt(t, 4)}${tUnit(r) || ' (no unit)'}`

/** Graph keys by unit — and, for pressure, by absolute/gauge, which must not share a scale. */
const panelKey = (c: Channel) => (c.unit ? `${c.unit}|${c.pressure?.ref ?? ''}` : `id:${c.id}`)

function niceTicks(lo: number, hi: number, count = 4): number[] {
  const span = hi - lo
  if (!(span > 0)) return [lo]
  const raw = span / count
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) ?? 10 * mag
  const out: number[] = []
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Number(v.toPrecision(10)))
  return out
}

/** Index of the sample nearest time t. */
function nearest(ts: number[], t: number): number {
  let lo = 0
  let hi = ts.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (ts[mid] < t) lo = mid
    else hi = mid
  }
  return Math.abs(ts[lo] - t) <= Math.abs(ts[hi] - t) ? lo : hi
}

/** The first pair, with engine speed; otherwise the first channels. */
function defaultChannels(rec: Recording): string[] {
  const p = pairs(rec)[0]
  const rpm = rpmChannel(rec)
  const ids = p ? [p.reference.id, p.measured.id] : rec.channels.slice(0, 2).map((c) => c.id)
  if (rpm && !ids.includes(rpm.id)) ids.push(rpm.id)
  return ids.slice(0, MAX_SELECTED)
}

/* ------------------------------------------------------------------ chart */

type Hover = { i: number; x: number }

const PANEL_H = 118
const AXIS_H = 22
const GAP = 10
const M = { l: 58, r: 14, t: 8 }

function Chart({
  rec,
  a,
  channels,
  slot,
  win,
  onZoom,
}: {
  rec: Recording
  a: Analysis
  channels: Channel[]
  slot: (id: string) => number
  win: [number, number]
  onZoom: (w: [number, number] | null) => void
}) {
  const wrap = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(640)
  const [hover, setHover] = useState<Hover | null>(null)
  const [drag, setDrag] = useState<{ x0: number; x1: number } | null>(null)

  useEffect(() => {
    const el = wrap.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(280, Math.floor(e.contentRect.width))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const groups = useMemo(() => {
    const by = new Map<string, Channel[]>()
    for (const c of channels) by.set(panelKey(c), [...(by.get(panelKey(c)) ?? []), c])
    return [...by.values()]
  }, [channels])

  const [t0, t1] = win
  const plotW = width - M.l - M.r
  const x = (t: number) => M.l + ((t - t0) / (t1 - t0 || 1)) * plotW
  const tOf = (px: number) => t0 + ((px - M.l) / plotW) * (t1 - t0 || 1)
  const height = groups.length * (PANEL_H + GAP) + AXIS_H + M.t
  const inWin = (i: number) => rec.t[i] >= t0 && rec.t[i] <= t1

  // Indices inside the window, plus one either side so lines reach the edges.
  const idx: number[] = []
  for (let i = 0; i < rec.t.length; i++) {
    if (inWin(i) || (i + 1 < rec.t.length && rec.t[i + 1] >= t0 && rec.t[i] < t0) || (i > 0 && rec.t[i - 1] <= t1 && rec.t[i] > t1)) idx.push(i)
  }

  const panels = groups.map((g, k) => {
    const top = M.t + k * (PANEL_H + GAP)
    const vals = g.flatMap((c) => idx.filter(inWin).map((i) => c.values[i]).filter((v): v is number => v != null))
    let lo = vals.length ? Math.min(...vals) : 0
    let hi = vals.length ? Math.max(...vals) : 1
    if (lo === hi) {
      lo -= Math.abs(lo) * 0.05 || 1
      hi += Math.abs(hi) * 0.05 || 1
    }
    const pad = (hi - lo) * 0.08
    lo -= pad
    hi += pad
    const y = (v: number) => top + PANEL_H - ((v - lo) / (hi - lo)) * PANEL_H
    return { g, top, lo, hi, y, ticks: niceTicks(lo, hi, 3) }
  })

  const path = (c: Channel, y: (v: number) => number) => {
    let d = ''
    let pen = false
    for (const i of idx) {
      const v = c.values[i]
      if (v == null) {
        pen = false
        continue
      }
      d += `${pen ? 'L' : 'M'}${x(rec.t[i]).toFixed(1)},${y(v).toFixed(1)}`
      pen = true
    }
    return d
  }

  const shownIds = new Set(channels.map((c) => c.id))
  const comps = a.comparisons.filter((c) => c.comparable && shownIds.has(c.reference.id) && shownIds.has(c.measured.id))
  const xTicks = niceTicks(t0, t1, Math.max(3, Math.floor(plotW / 90)))

  const pointer = (e: RPointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    return Math.min(Math.max(e.clientX - box.left, M.l), M.l + plotW)
  }
  const move = (e: RPointerEvent<SVGSVGElement>) => {
    const px = pointer(e)
    if (drag) setDrag({ ...drag, x1: px })
    const i = nearest(rec.t, tOf(px))
    setHover({ i, x: x(rec.t[i]) })
  }
  const up = () => {
    if (drag && Math.abs(drag.x1 - drag.x0) > 6) {
      const a0 = tOf(Math.min(drag.x0, drag.x1))
      const a1 = tOf(Math.max(drag.x0, drag.x1))
      onZoom([a0, a1])
    }
    setDrag(null)
  }
  const key = (e: RKeyboardEvent<SVGSVGElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Escape') return
    e.preventDefault()
    if (e.key === 'Escape') return setHover(null)
    const cur = hover?.i ?? nearest(rec.t, t0)
    const i = Math.min(rec.t.length - 1, Math.max(0, cur + (e.key === 'ArrowRight' ? 1 : -1)))
    setHover({ i, x: x(rec.t[i]) })
  }

  const hi = hover && inWin(hover.i) ? hover : null

  return (
    <div className="ld-chart" ref={wrap}>
      <svg
        width={width}
        height={height}
        role="img"
        aria-label={`Graph of ${channels.map((c) => c.name).join(', ')} against time. Use the arrow keys to step through samples.`}
        tabIndex={0}
        onPointerMove={move}
        onPointerLeave={() => {
          setHover(null)
          setDrag(null)
        }}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          const px = pointer(e)
          setDrag({ x0: px, x1: px })
        }}
        onPointerUp={up}
        onDoubleClick={() => onZoom(null)}
        onKeyDown={key}
      >
        <defs>
          <pattern id="ld-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="6" className="ld-hatch-line" />
          </pattern>
        </defs>
        {panels.map((p, k) => (
          <g key={p.g.map((c) => c.id).join()}>
            <clipPath id={`ld-clip-${k}`}>
              <rect x={M.l} y={p.top} width={plotW} height={PANEL_H} />
            </clipPath>
            <rect x={M.l} y={p.top} width={plotW} height={PANEL_H} className="ld-plot" />
            {p.ticks.map((v) => (
              <g key={v}>
                <line x1={M.l} x2={M.l + plotW} y1={p.y(v)} y2={p.y(v)} className="ld-grid" />
                <text x={M.l - 6} y={p.y(v)} className="ld-tick" textAnchor="end" dominantBaseline="middle">
                  {fmt(v, 4)}
                </text>
              </g>
            ))}
            <text x={M.l + 6} y={p.top + 12} className="ld-unit">
              {p.g[0].unit || 'no unit in file'}
              {p.g[0].pressure ? (p.g[0].pressure.ref === 'unstated' ? ' · abs/gauge not stated' : ` · ${p.g[0].pressure.ref}`) : ''}
            </text>
            {/* Sustained deviations of a pair drawn in this panel. */}
            {comps
              .filter((c) => p.g.includes(c.reference) && p.g.includes(c.measured))
              .flatMap((c) => c.runs.map((run, k) => ({ c, run, k })))
              .filter(({ run }) => run.to.t >= t0 && run.from.t <= t1)
              .map(({ c, run, k }) => (
                <g key={`${c.measured.id}-${k}`}>
                  <rect
                    x={x(Math.max(run.from.t, t0))}
                    width={Math.max(2, x(Math.min(run.to.t, t1)) - x(Math.max(run.from.t, t0)))}
                    y={p.top}
                    height={PANEL_H}
                    className="ld-dev"
                  />
                  <text x={x(Math.max(run.from.t, t0)) + 4} y={p.top + PANEL_H - 6} className="ld-dev-label">
                    measured {run.dir} requested
                  </text>
                </g>
              ))}
            {a.gaps
              .filter((g) => g.to >= t0 && g.from <= t1)
              .map((g) => (
                <rect key={g.fromLine} x={x(Math.max(g.from, t0))} width={Math.max(2, x(Math.min(g.to, t1)) - x(Math.max(g.from, t0)))} y={p.top} height={PANEL_H} fill="url(#ld-hatch)" />
              ))}
            {/* Lines reach one sample past each edge when zoomed; the clip keeps them in the panel. */}
            {p.g.map((c) => (
              <path
                clipPath={`url(#ld-clip-${k})`}
                key={c.id}
                d={path(c, p.y)}
                className="ld-line"
                stroke={SERIES[slot(c.id)]}
                strokeDasharray={REQ.test(c.name) ? '5 4' : undefined}
              />
            ))}
            {/* Missing samples: a tick on the floor of the panel, in the channel's colour. */}
            {p.g.map((c) =>
              idx
                .filter((i) => inWin(i) && c.values[i] == null)
                .map((i) => (
                  <line key={`${c.id}-m${i}`} x1={x(rec.t[i])} x2={x(rec.t[i])} y1={p.top + PANEL_H - 7} y2={p.top + PANEL_H} stroke={SERIES[slot(c.id)]} className="ld-miss" />
                )),
            )}
            {a.channels
              .filter((s) => p.g.some((c) => c.id === s.id))
              .flatMap((s) => s.spikes.map((sp) => ({ s, sp })))
              .filter(({ sp }) => inWin(sp.at.i))
              .map(({ s, sp }) => (
                <circle key={`${s.id}-s${sp.at.i}`} clipPath={`url(#ld-clip-${k})`} cx={x(sp.at.t)} cy={p.y(sp.at.v)} r={5} className="ld-spike" stroke={SERIES[slot(s.id)]} />
              ))}
            {hi &&
              p.g.map((c) =>
                c.values[hi.i] == null ? null : (
                  <circle key={`${c.id}-h`} cx={hi.x} cy={p.y(c.values[hi.i]!)} r={4} fill={SERIES[slot(c.id)]} className="ld-dot" />
                ),
              )}
          </g>
        ))}
        {xTicks.map((t) => (
          <text key={t} x={x(t)} y={height - 6} className="ld-tick" textAnchor="middle">
            {fmt(t, 4)}
            {tUnit(rec)}
          </text>
        ))}
        {hi && <line x1={hi.x} x2={hi.x} y1={M.t} y2={height - AXIS_H} className="ld-cross" />}
        {drag && Math.abs(drag.x1 - drag.x0) > 2 && (
          <rect x={Math.min(drag.x0, drag.x1)} width={Math.abs(drag.x1 - drag.x0)} y={M.t} height={height - AXIS_H - M.t} className="ld-brush" />
        )}
      </svg>
      {hi && (
        <div className="ld-tip" style={{ left: hi.x + 12 + 250 > width ? Math.max(0, hi.x - 262) : hi.x + 12, top: 6 }} role="status">
          <div className="ld-tip-head">
            {timeLabel(rec, rec.t[hi.i])} · row {rec.lines[hi.i]}
          </div>
          {channels.map((c) => (
            <div key={c.id} className="ld-tip-row">
              <svg width="14" height="6" aria-hidden="true">
                <line x1="0" x2="14" y1="3" y2="3" stroke={SERIES[slot(c.id)]} strokeWidth="2" strokeDasharray={REQ.test(c.name) ? '4 2' : undefined} />
              </svg>
              <b>{c.values[hi.i] == null ? 'missing' : `${fmt(c.values[hi.i]!)}${c.unit ? ` ${c.unit}` : ''}`}</b>
              <span>{c.name}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/* --------------------------------------------------------------- findings */

function CompLine({ rec, c, onShow }: { rec: Recording; c: Comparison; onShow: (ids: string[], w: [number, number] | null) => void }) {
  const u = c.unit ? ` ${c.unit}` : ''
  const at = (t: number, line: number) => `${timeLabel(rec, t)} (row ${line})`
  return (
    <li>
      <button type="button" className="ax-link" onClick={() => onShow([c.reference.id, c.measured.id], null)}>
        {c.measured.name} vs {c.reference.name}
      </button>
      {!c.comparable ? (
        <span className="sw-dim"> — not compared: {c.reason}.</span>
      ) : (
        <>
          {c.worstBelow && (
            <span>
              {' '}— largest shortfall <b>{fmt(Math.abs(c.worstBelow.diff))}{u}</b>
              {c.worstBelow.pct != null && ` (${fmt(Math.abs(c.worstBelow.pct), 3)}%)`} at {at(c.worstBelow.at.t, c.worstBelow.at.line)}
            </span>
          )}
          {c.worstAbove && (
            <span className="sw-dim">
              ; largest excess {fmt(c.worstAbove.diff)}{u} at {at(c.worstAbove.at.t, c.worstAbove.at.line)}
            </span>
          )}
          {c.conversion && <span className="sw-dim"> · {c.conversion}</span>}
          {c.reason && <span className="sw-dim"> · {c.reason}</span>}
          {c.runs.length ? (
            <ul>
              {c.runs.map((r, k) => (
                <li key={k}>
                  <span className="sw-chip sw-st-pending">measured</span> actual {r.dir} requested for {fmt(r.duration, 3)}
                  {tUnit(rec) || ' time units'} ({r.samples} samples), {at(r.from.t, r.from.line)} → {at(r.to.t, r.to.line)}; worst {fmt(r.worst.diff)}
                  {u}
                  {r.worst.pct != null && ` (${fmt(r.worst.pct, 3)}%)`}{' '}
                  <button
                    type="button"
                    className="ax-link"
                    onClick={() => {
                      const pad = Math.max(r.duration * 0.5, 1)
                      onShow([c.reference.id, c.measured.id], [r.from.t - pad, r.to.t + pad])
                    }}
                  >
                    Show
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <span className="sw-dim"> — no sustained deviation by the rule set below.</span>
          )}
        </>
      )}
    </li>
  )
}

/* ------------------------------------------------------------------- tab */

export function LiveData({ c, onAsk, up }: { c: ScanCase; onAsk: (q: string) => void; up: boolean }) {
  const recs = c.report.recordings ?? []
  const view = useScan((s) => s.liveView)
  const setView = useScan((s) => s.setLiveView)
  const settings = useScan((s) => s.liveSettings)
  const setSettings = useScan((s) => s.setLiveSettings)
  const attach = useScan((s) => s.attach)
  const fileRef = useRef<HTMLInputElement>(null)
  const [attachMsg, setAttachMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [showTable, setShowTable] = useState(false)
  useUnsaved('A recording being added', busy)
  const slots = useRef(new Map<string, number>())

  const rec = recs.find((r) => r.id === view?.recordingId) ?? recs[0]
  const a = useMemo(() => (rec ? analyse(rec, settings) : null), [rec, settings])
  const selected = rec ? (view?.recordingId === rec.id ? view.channels : defaultChannels(rec)) : []
  const win: [number, number] | null = view?.recordingId === rec?.id ? (view?.window ?? null) : null

  // The view is stored, so a question asked now knows what is on screen.
  useEffect(() => {
    if (rec && view?.recordingId !== rec.id) {
      slots.current.clear()
      setView({ recordingId: rec.id, channels: defaultChannels(rec), window: null })
    }
  }, [rec, view?.recordingId, setView])

  // A colour stays with its channel while it is selected; it is freed when it is not.
  for (const id of [...slots.current.keys()]) if (!selected.includes(id)) slots.current.delete(id)
  for (const id of selected) {
    if (slots.current.has(id)) continue
    const used = new Set(slots.current.values())
    slots.current.set(id, SERIES.findIndex((_, k) => !used.has(k)))
  }
  const slot = (id: string) => Math.max(0, slots.current.get(id) ?? 0)

  const put = (v: Partial<LiveView>) => rec && setView({ recordingId: rec.id, channels: selected, window: win, ...v })

  const pick = async (file: File) => {
    setBusy(true)
    setAttachMsg(null)
    try {
      const report = await importFile(file)
      const err = attach(c.id, report)
      setAttachMsg(err ? { ok: false, text: err } : { ok: true, text: `Added the recording from "${file.name}" to this case.` })
    } catch (e) {
      setAttachMsg({ ok: false, text: e instanceof ImportError ? e.message : `"${file.name}" could not be read: ${(e as Error)?.message ?? e}` })
    } finally {
      setBusy(false)
    }
  }

  const attachButton = (
    <>
      <input
        ref={fileRef}
        type="file"
        accept=".csv,.txt,.tsv,text/csv"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) void pick(f)
        }}
      />
      <button type="button" className="ax-link" disabled={busy} onClick={() => fileRef.current?.click()} title="Add a live-data CSV for this same vehicle to this case">
        {busy ? 'Reading…' : 'Add recording to this case'}
      </button>
    </>
  )
  const attachNote = attachMsg && (
    <p className={attachMsg.ok ? 'sw-dim sw-hint' : 'sw-err'} role={attachMsg.ok ? 'status' : 'alert'}>
      {attachMsg.text}
    </p>
  )

  if (!rec || !a) {
    const summarised = c.report.measurements.some((m) => m.samples)
    return (
      <section className="sw-sec">
        <div className="sw-sec-head">
          <h3>Live data</h3>
          {attachButton}
        </div>
        <p className="sw-missing">
          {summarised
            ? 'This case was saved before graphs were kept, so only each channel’s summary is stored. Import the CSV again to graph it.'
            : 'This case has no live-data recording. Add a CSV recorded from the same vehicle — a time column with sensor readings.'}
        </p>
        {attachNote}
      </section>
    )
  }

  const chans = selected.map((id) => rec.channels.find((ch) => ch.id === id)).filter((x): x is Channel => !!x)
  const full: [number, number] = [rec.t[0] ?? 0, rec.t[rec.t.length - 1] ?? 1]
  const shown: [number, number] = win ?? full
  const toggle = (id: string) => {
    const on = selected.includes(id)
    if (!on && selected.length >= MAX_SELECTED) return
    put({ channels: on ? selected.filter((x) => x !== id) : [...selected, id] })
  }
  const show = (ids: string[], w: [number, number] | null) => put({ channels: [...new Set([...ids, ...selected])].slice(0, MAX_SELECTED), window: w })

  // Questions worded with this recording's own channel names.
  const pressureAct = rec.channels.find((ch) => ch.quantity === 'pressure' && ACT.test(ch.name)) ?? rec.channels.find((ch) => ch.quantity === 'pressure')
  const firstPair = a.comparisons[0]
  const questions = [
    'Explain the graph on screen using the recorded readings.',
    pressureAct && `Where did ${pressureAct.name} drop?`,
    firstPair && `Compare ${firstPair.reference.name} and ${firstPair.measured.name}.`,
    a.rpm && `What changed when ${a.rpm.name} increased?`,
    'Which measurements should I record next?',
  ].filter((q): q is string => !!q)

  const sums = a.channels.filter((s) => selected.includes(s.id))
  const keys = keyReadings(a)
  const rows = rec.t.map((_, i) => i).filter((i) => rec.t[i] >= shown[0] && rec.t[i] <= shown[1])

  return (
    <>
      <section className="sw-sec">
        <div className="sw-sec-head">
          <h3>
            Live data · {rec.channels.length} channels · {rec.t.length} samples over {timeLabel(rec, full[1])}
          </h3>
          <span className="sw-acts">
            {recs.length > 1 && (
              <select
                className="sw-in sw-sel"
                value={rec.id}
                onChange={(e) => setView({ recordingId: e.target.value, channels: defaultChannels(recs.find((r) => r.id === e.target.value)!), window: null })}
                aria-label="Recording"
              >
                {recs.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.file} · row {r.headerLine}
                  </option>
                ))}
              </select>
            )}
            {attachButton}
          </span>
        </div>
        {attachNote}
        <p className="sw-dim sw-hint">
          From {rec.file}, headings on row {rec.headerLine}. Time column “{rec.time.header}”
          {rec.time.format === 'clock' ? `, clock times from ${rec.time.first}` : ''}
          {rec.time.unit ? '' : ' — no unit given, so times are as printed'}.
          {rec.truncated && ` Only the first ${rec.truncated.kept} of ${rec.truncated.total} samples are kept.`}
        </p>

        <ul
          className="ld-keys"
          aria-label="Key readings"
          // Space and Enter are global talk keys (App.tsx): here they press the reading.
          onKeyDown={(e: RKeyboardEvent) => (e.key === ' ' || e.key === 'Enter') && e.stopPropagation()}
        >
          {keys.map((k) => {
            const on = selected.includes(k.id)
            return (
              <li key={k.id}>
                <button
                  type="button"
                  className={`ld-key ld-key-${k.state} ${on ? 'on' : ''}`}
                  aria-pressed={on}
                  disabled={!on && selected.length >= MAX_SELECTED}
                  onClick={() => toggle(k.id)}
                  title={on ? 'On the graph: click to take it off' : 'Put it on the graph'}
                >
                  <span className="ld-key-name">{k.name}</span>
                  <span className="ld-key-val">{k.last}</span>
                  <span className="ld-key-range">Recorded {k.range}</span>
                  {k.notes.map((n) => (
                    <span key={n} className="ld-key-note">
                      {n}
                    </span>
                  ))}
                </button>
              </li>
            )
          })}
        </ul>
        <p className="sw-dim sw-hint">Latest value and the range recorded. The file holds no manufacturer limits, so a warning is a measured deviation, spike or gap in this recording.</p>

        <details className="ld-more">
          <summary>All sensors ({rec.channels.length})</summary>
        <div className="ld-pick" role="group" aria-label={`Channels to graph, up to ${MAX_SELECTED}`}>
          {rec.channels.map((ch) => {
            const on = selected.includes(ch.id)
            return (
              <button
                key={ch.id}
                type="button"
                className={`ld-chan ${on ? 'on' : ''}`}
                aria-pressed={on}
                disabled={!on && selected.length >= MAX_SELECTED}
                onClick={() => toggle(ch.id)}
                title={`${ch.header}${ch.unit ? '' : ' — no unit in the file'}${pressureNote(ch)}`}
              >
                {on && (
                  <svg width="14" height="6" aria-hidden="true">
                    <line x1="0" x2="14" y1="3" y2="3" stroke={SERIES[slot(ch.id)]} strokeWidth="2" strokeDasharray={REQ.test(ch.name) ? '4 2' : undefined} />
                  </svg>
                )}
                {ch.name}
                <span className="sw-dim">{ch.unit ? ` ${ch.unit}` : ' · no unit'}</span>
              </button>
            )
          })}
        </div>
        </details>
        {pairs(rec).length > 0 && (
          <div className="sw-acts ld-pairs">
            <span className="sw-dim">Compare:</span>
            {pairs(rec).map((p) => (
              <button key={p.measured.id} type="button" className="ax-link" onClick={() => put({ channels: [p.reference.id, p.measured.id, ...(a.rpm ? [a.rpm.id] : [])], window: null })}>
                {p.reference.name} vs {p.measured.name}
              </button>
            ))}
          </div>
        )}

        {chans.length ? (
          <>
            <Chart rec={rec} a={a} channels={chans} slot={slot} win={shown} onZoom={(w) => put({ window: w })} />
            <div className="sw-acts ld-under">
              <span className="sw-dim">
                Drag across the graph to zoom; double-click to reset. Dashed = requested/specified. Hatched = no samples. Ticks on the floor = missing samples.
              </span>
              {win && (
                <button type="button" className="ax-link" onClick={() => put({ window: null })}>
                  Reset zoom ({timeLabel(rec, shown[0])}–{timeLabel(rec, shown[1])})
                </button>
              )}
              <button type="button" className="ax-link" onClick={() => setShowTable((v) => !v)} aria-expanded={showTable}>
                {showTable ? 'Hide table' : 'Show as table'}
              </button>
            </div>
            {showTable && (
              <div className="sw-table-wrap ld-table">
                <table className="sw-table">
                  <thead>
                    <tr>
                      <th>Row</th>
                      <th>Time{tUnit(rec) ? ` (${tUnit(rec)})` : ''}</th>
                      {chans.map((ch) => (
                        <th key={ch.id}>
                          {ch.name}
                          {ch.unit ? ` (${ch.unit})` : ''}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.slice(0, 500).map((i) => (
                      <tr key={i}>
                        <td className="sw-src">{rec.lines[i]}</td>
                        <td className="sw-num">{fmt(rec.t[i])}</td>
                        {chans.map((ch) => (
                          <td key={ch.id} className="sw-num" title={ch.original?.[i] ? `Printed in the file as ${ch.original[i]}` : undefined}>
                            {ch.values[i] == null ? <span className="sw-missing">missing</span> : fmt(ch.values[i]!)}
                            {ch.original?.[i] && <span className="sw-dim"> ({ch.original[i]})</span>}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {rows.length > 500 && <p className="sw-dim sw-hint">First 500 of {rows.length} rows in view. Zoom in to see the rest.</p>}
              </div>
            )}
          </>
        ) : (
          <p className="sw-dim">Choose one or more channels to graph.</p>
        )}
      </section>

      <section className="sw-sec">
        <div className="sw-sec-head">
          <h3>Ask about this recording</h3>
        </div>
        <div className="sw-acts">
          {questions.map((q) => (
            <button key={q} type="button" className="sw-btn" disabled={!up} onClick={() => onAsk(q)}>
              {q}
            </button>
          ))}
        </div>
        <p className="sw-dim sw-hint">JARVIS is given the calculations below and the recorded samples, and told which channels are on the graph.</p>
      </section>

      <details className="sw-sec ld-more ld-patterns">
        <summary>
          <h3>Measured patterns and calculations</h3>
        </summary>
        <p className="sw-dim sw-hint ld-caveat">
          These are calculations on the recorded numbers. A deviation, spike or drop is a measured abnormality, not a confirmed fault — only a test you record
          confirms a fault. Thresholds are settings here, not manufacturer specifications.
        </p>

        <h4 className="ld-h4">Requested against actual</h4>
        {a.comparisons.length ? (
          <ul className="ld-list">
            {a.comparisons.map((comp) => (
              <CompLine key={comp.measured.id} rec={rec} c={comp} onShow={show} />
            ))}
          </ul>
        ) : (
          <p className="sw-dim">No requested/actual pair was found by channel name.</p>
        )}
        <form className="sw-form ld-settings" onSubmit={(e) => e.preventDefault()}>
          <label>
            Deviation over{' '}
            <input
              className="sw-in ld-num"
              type="number"
              min={1}
              max={100}
              step={1}
              value={settings.deviationPct}
              onChange={(e) => Number(e.target.value) > 0 && setSettings({ ...settings, deviationPct: Number(e.target.value) })}
            />{' '}
            % of requested
          </label>
          <label>
            for at least{' '}
            <input
              className="sw-in ld-num"
              type="number"
              min={0}
              step={0.5}
              value={settings.minDuration}
              onChange={(e) => Number(e.target.value) >= 0 && setSettings({ ...settings, minDuration: Number(e.target.value) })}
            />{' '}
            {tUnit(rec) || 'time units'}
          </label>
        </form>

        <h4 className="ld-h4">Channels on the graph</h4>
        <ul className="ld-list">
          {sums.map((s) => {
            const ch = rec.channels.find((x) => x.id === s.id)!
            const u = ch.unit ? ` ${ch.unit}` : ''
            if (!s.n) return <li key={s.id}>{s.name}: no numeric samples.</li>
            return (
              <li key={s.id}>
                <b>{s.name}</b>
                <span className="sw-dim">{pressureNote(ch)}</span>: {fmt(s.min!.v)}–{fmt(s.max!.v)}
                {u}, mean {fmt(s.mean!, 4)}
                {u}
                {s.missing > 0 && (
                  <span className="sw-chip sw-st-pending" title={`Rows ${s.missingLines.join(', ')}`}>
                    {s.missing} missing
                  </span>
                )}
                {s.trend.kind === 'rising' || s.trend.kind === 'falling' ? (
                  <span className="sw-dim">
                    {' '}
                    · trend {s.trend.kind} ({s.trend.change >= 0 ? '+' : ''}
                    {fmt(s.trend.change, 3)}
                    {u}, R² {s.trend.r2.toFixed(2)})
                  </span>
                ) : null}
                {s.moves.map((m, k) => (
                  <span key={k}>
                    {' '}
                    ·{' '}
                    <button type="button" className="ax-link" onClick={() => show([s.id], [m.from.t, m.to.t])}>
                      {m.dir} {fmt(m.from.v)} → {fmt(m.to.v)}
                      {u}
                    </button>{' '}
                    <span className="sw-dim">
                      {timeLabel(rec, m.from.t)}–{timeLabel(rec, m.to.t)}, rows {m.from.line}–{m.to.line}
                    </span>
                  </span>
                ))}
                {s.spikes.map((sp, k) => (
                  <span key={`s${k}`}>
                    {' '}
                    · <span className="sw-chip sw-st-pending">spike</span> {fmt(sp.at.v)}
                    {u} at {timeLabel(rec, sp.at.t)} (row {sp.at.line}), {fmt(sp.deviation, 4)} off its neighbours
                  </span>
                ))}
                {s.increments && s.increments.length > 0 && (
                  <span className="sw-dim"> · count rose at {s.increments.slice(0, 8).map((p) => timeLabel(rec, p.t)).join(', ')}{s.increments.length > 8 ? '…' : ''}</span>
                )}
              </li>
            )
          })}
        </ul>
        <p className="sw-dim sw-hint">
          A rise or drop is counted once the value turns back by 15% of its range. A spike is one sample above or below both neighbours by more than 4× the
          channel’s typical step and 5% of its range (of two side by side, only the larger). Missing = an empty or non-numeric cell in the file; nothing is filled in.
        </p>

        {(a.gaps.length > 0 || rec.issues.length > 0) && (
          <>
            <h4 className="ld-h4">Gaps and reading problems</h4>
            <ul className="ld-list">
              {a.gaps.map((g) => (
                <li key={g.fromLine}>
                  No samples for {fmt(g.dt, 3)}
                  {tUnit(rec) || ' time units'} between rows {g.fromLine} and {g.toLine} (usual step {fmt(a.interval, 3)}
                  {tUnit(rec)}).
                </li>
              ))}
              {rec.issues.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          </>
        )}

        {a.suggestions.length > 0 && (
          <>
            <h4 className="ld-h4">Worth recording next</h4>
            <ul className="ld-list">
              {a.suggestions.map((x) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
            <p className="sw-dim sw-hint">From what this recording lacks — not from data for this vehicle.</p>
          </>
        )}
      </details>
    </>
  )
}
