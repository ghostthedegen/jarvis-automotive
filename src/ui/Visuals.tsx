import { useCallback, useEffect, useRef, useState, type PointerEvent, type WheelEvent } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useStore } from '../store'
import { isAiGenerated, isExact, describeVehicle } from '../lib/visuals/resolve'
import type { ImageEntry, ResolvedVisual, VisualSet } from '../lib/visuals/types'

/**
 * The pictures beside an answer, and the full-size view behind them.
 *
 * Every card carries what the picture IS, in words, at thumbnail size: the
 * kind (photograph, diagram, illustration), whether it is AI-generated, and
 * whether it shows this vehicle's part or only an example of one. A mechanic
 * glancing over from under a bonnet will not open the lightbox to read a
 * caveat, so the caveat cannot live only in the lightbox.
 */

const src = (e: ImageEntry) => `${import.meta.env.BASE_URL}${e.file}`

const KIND = { photo: 'Photo', diagram: 'Diagram', illustration: 'Illustration' } as const

/** The short label: "AI illustration · Generic" / "Photo · This vehicle". */
function typeLabel(v: ResolvedVisual): string {
  if (!v.image) return 'No image'
  const kind = isAiGenerated(v.image) ? `AI ${KIND[v.image.kind].toLowerCase()}` : KIND[v.image.kind]
  return `${kind} · ${v.specificity === 'vehicle_verified' ? 'This vehicle' : 'Generic'}`
}

/**
 * Browser caching does the rest: every picture is a static file, so a second
 * answer about the turbo loads it from cache. This only remembers which ones
 * failed, so a broken file is not retried on every re-render of the log.
 */
const broken = new Set<string>()

function Thumb({ v, onOpen }: { v: ResolvedVisual; onOpen: () => void }) {
  const [failed, setFailed] = useState(() => !!v.image && broken.has(v.image.id))

  if (!v.image || failed) {
    return (
      <div className="ax-vis-card ax-vis-missing" title={v.notes.join(' ')}>
        <div className="ax-vis-img">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden>
            <rect x="3.5" y="5" width="17" height="14" rx="2" />
            <path d="m3.5 15 5-4 4 3 3-2 5 4M4 4l16 16" />
          </svg>
        </div>
        <span className="ax-vis-name">{v.item.component}</span>
        <span className="ax-vis-type">{failed ? 'Image failed to load' : 'No image available'}</span>
      </div>
    )
  }

  const ai = isAiGenerated(v.image)
  return (
    <button
      type="button"
      className={`ax-vis-card ${v.specificity === 'vehicle_verified' ? 'ax-vis-verified' : ''}`}
      onClick={onOpen}
      title={`${v.image.description}\n${v.notes.join('\n')}`}
      aria-label={`Enlarge: ${v.image.component}, ${typeLabel(v)}`}
    >
      <div className="ax-vis-img">
        <img
          src={src(v.image)}
          alt={v.image.description}
          loading="lazy"
          decoding="async"
          onError={() => {
            broken.add(v.image!.id)
            setFailed(true)
          }}
        />
        {ai && <span className="ax-vis-ai">AI</span>}
      </div>
      {/* What the picture shows, not what was asked for — the two differ
          when this is only the closest picture available. */}
      <span className="ax-vis-name">{v.image.component}</span>
      <span className="ax-vis-type">{typeLabel(v)}</span>
      {!isExact(v.image, v.item) && <span className="ax-vis-type ax-vis-closest">Closest match</span>}
    </button>
  )
}

export function VisualStrip({ turnId, set }: { turnId: string; set: VisualSet }) {
  const setLightbox = useStore((s) => s.setLightbox)
  // Only shown pictures are in the lightbox's sequence; the gaps stay here.
  const shown = set.visuals.filter((v) => v.image)
  return (
    <div className="ax-vis" aria-label={`Pictures: ${set.topic}`}>
      {set.visuals.map((v, i) => (
        <Thumb
          key={`${v.image?.id ?? 'none'}-${i}`}
          v={v}
          onOpen={() => setLightbox({ turnId, index: shown.indexOf(v) })}
        />
      ))}
      {set.origin === 'text' && <span className="ax-vis-origin">Matched from the conversation</span>}
    </div>
  )
}

/* ---------------------------------------------------------------- lightbox */

const MIN_ZOOM = 1
const MAX_ZOOM = 6

export function Lightbox() {
  const open = useStore((s) => s.lightbox)
  const sets = useStore((s) => s.visuals)
  const setLightbox = useStore((s) => s.setLightbox)

  const set = open ? sets[open.turnId] : undefined
  const shown = set?.visuals.filter((v) => v.image) ?? []
  const index = open ? Math.min(Math.max(open.index, 0), shown.length - 1) : 0
  const v = shown[index]

  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const drag = useRef<{ x: number; y: number; px: number; py: number } | null>(null)
  const frame = useRef<HTMLDivElement>(null)

  const close = useCallback(() => setLightbox(null), [setLightbox])
  const go = useCallback(
    (d: number) => {
      if (!open || shown.length < 2) return
      setLightbox({ turnId: open.turnId, index: (index + d + shown.length) % shown.length })
    },
    [open, index, shown.length, setLightbox],
  )

  // A new picture starts unzoomed.
  useEffect(() => {
    setZoom(1)
    setPan({ x: 0, y: 0 })
  }, [v?.image?.id])

  const zoomTo = useCallback((next: number) => {
    const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next))
    setZoom(z)
    if (z === 1) setPan({ x: 0, y: 0 })
  }, [])

  useEffect(() => {
    if (!v) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close()
      else if (e.key === 'ArrowRight') go(1)
      else if (e.key === 'ArrowLeft') go(-1)
      else if (e.key === '+' || e.key === '=') zoomTo(zoom * 1.4)
      else if (e.key === '-') zoomTo(zoom / 1.4)
      else if (e.key === '0') zoomTo(1)
      else return
      // Space and Enter belong to the voice controls; these keys are ours
      // only while the lightbox is open.
      e.stopPropagation()
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [v, zoom, close, go, zoomTo])

  /** Zoom about the pointer, so the bolt under the cursor stays under it. */
  const onWheel = (e: WheelEvent) => {
    const el = frame.current
    if (!el) return
    const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2)))
    if (next === zoom) return
    const r = el.getBoundingClientRect()
    const cx = e.clientX - r.left - r.width / 2
    const cy = e.clientY - r.top - r.height / 2
    const k = next / zoom
    setPan((p) => (next === 1 ? { x: 0, y: 0 } : { x: cx - (cx - p.x) * k, y: cy - (cy - p.y) * k }))
    setZoom(next)
  }

  const onDown = (e: PointerEvent) => {
    if (zoom === 1) return
    drag.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y }
    ;(e.target as Element).setPointerCapture?.(e.pointerId)
  }
  const onMove = (e: PointerEvent) => {
    const d = drag.current
    if (d) setPan({ x: d.px + e.clientX - d.x, y: d.py + e.clientY - d.y })
  }
  const onUp = () => {
    drag.current = null
  }

  const img = v?.image
  const car = describeVehicle(set?.vehicle)

  return (
    <AnimatePresence>
      {v && img && (
        <motion.div
          className="ax-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={`${img.component} — ${typeLabel(v)}`}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          onClick={(e) => e.target === e.currentTarget && close()}
        >
          <div className="ax-lb-body">
            <div
              ref={frame}
              className={`ax-lb-frame ${zoom > 1 ? 'zoomed' : ''}`}
              onWheel={onWheel}
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onUp}
              onDoubleClick={() => zoomTo(zoom > 1 ? 1 : 2.5)}
            >
              <img
                src={src(img)}
                alt={img.description}
                draggable={false}
                style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
              />
              <span className="ax-lb-badge">{typeLabel(v)}</span>
            </div>

            <aside className="ax-lb-info">
              <div className="ax-panel-head">
                <h2 className="ax-h">{img.component}</h2>
                <button type="button" className="ax-link" onClick={close} aria-label="Close">
                  Close
                </button>
              </div>
              <p className="ax-lb-desc">{img.description}</p>
              {v.item.relevance && (
                <p>
                  <b>Why look:</b> {v.item.relevance}
                </p>
              )}
              {v.notes.length > 0 && (
                <ul className="ax-lb-notes">
                  {v.notes.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              )}
              <dl className="ax-lb-meta">
                <dt>Type</dt>
                <dd>{typeLabel(v)}</dd>
                <dt>Applies to</dt>
                <dd>
                  {v.specificity === 'vehicle_verified' && img.vehicle
                    ? `${describeVehicle({ make: img.vehicle.make, model: img.vehicle.model, engine: img.vehicle.engine })} (verified by ${img.vehicle.verifiedBy})`
                    : car
                      ? `Generic — not specific to the ${car}`
                      : 'Generic — not specific to any vehicle'}
                </dd>
                <dt>Source</dt>
                <dd>{img.source.name}</dd>
                <dt>Attribution</dt>
                <dd>{img.attribution}</dd>
                <dt>Usage</dt>
                <dd>{img.license.usage}</dd>
                {set?.caseRef && (
                  <>
                    <dt>Case</dt>
                    <dd>{set.caseRef}</dd>
                  </>
                )}
              </dl>
              <div className="ax-lb-ctrl">
                <button type="button" className="ax-icon-btn sm" onClick={() => zoomTo(zoom / 1.4)} disabled={zoom <= MIN_ZOOM} aria-label="Zoom out">
                  −
                </button>
                <span className="ax-lb-zoom">{Math.round(zoom * 100)}%</span>
                <button type="button" className="ax-icon-btn sm" onClick={() => zoomTo(zoom * 1.4)} disabled={zoom >= MAX_ZOOM} aria-label="Zoom in">
                  +
                </button>
                <button type="button" className="ax-link" onClick={() => zoomTo(1)} disabled={zoom === 1}>
                  Fit
                </button>
                {shown.length > 1 && (
                  <span className="ax-lb-nav">
                    <button type="button" className="ax-icon-btn sm" onClick={() => go(-1)} aria-label="Previous picture">
                      ‹
                    </button>
                    {index + 1} / {shown.length}
                    <button type="button" className="ax-icon-btn sm" onClick={() => go(1)} aria-label="Next picture">
                      ›
                    </button>
                  </span>
                )}
              </div>
            </aside>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
