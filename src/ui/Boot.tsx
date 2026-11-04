import { AnimatePresence, motion } from 'framer-motion'
import { useStore } from '../store'

/**
 * The loading screen: the holographic core from
 * design/JARVIS holographic core loading screen.png, rebuilt from layers so
 * the centre can move.
 *
 * Each moving part is its own element, animated by CSS on transform/opacity
 * only (compositor work, no repaint per frame):
 *   - the glow behind the name pulses, one breath every 2.5s;
 *   - the bright ring segments turn clockwise, one turn every 6s — one full
 *     cycle in the time the screen is up;
 *   - the faint outer orbit turns clockwise every 20s;
 *   - the inner tick ring turns the other way every 30s;
 *   - a soft scan highlight sweeps round the core every 4s.
 * The name never moves. prefers-reduced-motion stops all of it (index.css).
 *
 * The bar follows the real start-up steps in App.tsx (`bootProgress`): the
 * backend connecting, the speech engines checked, the voice loop started. It
 * shows no number. Before the first step is known it is indeterminate.
 */
export function Boot() {
  const phase = useStore((s) => s.phase)
  const progress = useStore((s) => s.bootProgress)

  return (
    <AnimatePresence>
      {phase === 'boot' && (
        <motion.div
          key="boot"
          className="boot"
          initial={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.4 }}
        >
          <span className="boot-corner boot-corner-tl" aria-hidden />
          <span className="boot-corner boot-corner-tr" aria-hidden />
          <span className="boot-corner boot-corner-bl" aria-hidden />
          <span className="boot-corner boot-corner-br" aria-hidden />
          <span className="boot-marker boot-marker-l" aria-hidden />
          <span className="boot-marker boot-marker-r" aria-hidden />

          <div className="boot-core" aria-hidden>
            <div className="boot-glow" />
            <Orbit />
            <Static />
            <Ticks />
            <Segments />
            <div className="boot-scan" />
          </div>

          <h1 className="boot-title">JARVIS</h1>

          <div
            className="boot-progress"
            role="progressbar"
            aria-label="Loading JARVIS"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress == null ? undefined : Math.round(progress * 100)}
          >
            {progress == null ? (
              <span className="boot-fill boot-fill-indeterminate" />
            ) : (
              <span className="boot-fill" style={{ transform: `scaleX(${Math.max(0.02, progress)})` }} />
            )}
          </div>
          <div className="boot-label">Loading...</div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

/* All layers share one 600x600 box centred on 0,0, so each rotates about the
   core's centre simply by rotating its own element. Angles are degrees
   clockwise from twelve o'clock. */
const VB = '-300 -300 600 600'

function arc(r: number, a0: number, a1: number): string {
  const p = (a: number) => {
    const rad = ((a - 90) * Math.PI) / 180
    return `${(Math.cos(rad) * r).toFixed(2)} ${(Math.sin(rad) * r).toFixed(2)}`
  }
  const large = a1 - a0 > 180 ? 1 : 0
  return `M ${p(a0)} A ${r} ${r} 0 ${large} 1 ${p(a1)}`
}

function at(r: number, a: number): { cx: number; cy: number } {
  const rad = ((a - 90) * Math.PI) / 180
  return { cx: Math.cos(rad) * r, cy: Math.sin(rad) * r }
}

/** Faint outer rings and their two travelling points — 20s clockwise. */
function Orbit() {
  return (
    <svg className="boot-layer boot-orbit" viewBox={VB}>
      <circle r="252" className="boot-line boot-faint" />
      <path d={arc(276, -95, 40)} className="boot-line boot-faint" />
      <path d={arc(276, 100, 230)} className="boot-line boot-faint" />
      <circle {...at(276, 28)} r="2.6" className="boot-dot" />
      <circle {...at(238, 224)} r="2.4" className="boot-dot" />
    </svg>
  )
}

/** The rings that hold still, so the moving ones read as moving. */
function Static() {
  return (
    <svg className="boot-layer" viewBox={VB}>
      <circle r="186" className="boot-line boot-mid" />
      <circle r="128" className="boot-line boot-faint" />
    </svg>
  )
}

/** The tick ring — 30s anticlockwise. Two gaps, as in the design. */
function Ticks() {
  const ticks = []
  for (let i = 0; i < 120; i++) {
    const a = i * 3
    if (Math.abs(a - 90) < 24 || Math.abs(a - 270) < 24) continue
    const p0 = at(158, a)
    const p1 = at(166, a)
    ticks.push(<line key={i} x1={p0.cx} y1={p0.cy} x2={p1.cx} y2={p1.cy} />)
  }
  return (
    <svg className="boot-layer boot-ticks" viewBox={VB}>
      <g className="boot-tick">{ticks}</g>
    </svg>
  )
}

/** The bright ring segments — one clockwise turn in 6s. */
function Segments() {
  return (
    <svg className="boot-layer boot-segments" viewBox={VB}>
      <circle r="200" className="boot-line boot-mid" />
      <g className="boot-seg">
        <path d={arc(200, -20, 20)} />
        <path d={arc(200, -62, -54)} className="boot-seg-dim" />
        <path d={arc(200, -135, -111)} />
        <path d={arc(200, 111, 135)} />
        <path d={arc(186, 168, 192)} className="boot-seg-thin" />
      </g>
    </svg>
  )
}
