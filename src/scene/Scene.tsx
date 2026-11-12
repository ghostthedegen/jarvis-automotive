import { useEffect, useMemo, useRef, useState } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'
import { ParticleCore, type CoreDrive } from './ParticleCore'
import { Orbits } from './Orbits'
import { useStore } from '../store'
import { presenceNow, useAssistant } from '../assistantStore'
import { coreMotionFor, motionFor } from '../lib/assistant/presence'
import { coreTarget } from '../lib/assistant/corePlacement'
import { START, TIERS, corePerf, observe, particlesFor, type Quality } from '../lib/assistant/coreQuality'

/**
 * The scene: the Living Particle core, and any images JARVIS hangs in orbit
 * around it (ui_orbit). No lights, no post-processing: the core is additive
 * particles and one glow sprite, which is what keeps it cheap enough to run
 * at full rate on a workshop laptop.
 *
 * Nothing here subscribes to React state. The frame loop reads the stores
 * directly, eases every value towards its target and writes them into the
 * core's drive, so the canvas mounts once and React never reconciles it.
 */

/** Read once and kept current: the system's reduced-motion setting. */
const reducedQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null

/** The camera: fixed, so screen pixels map to the scene exactly. */
const CAM_Z = 6.2
const FOV = 45
const HALF_H = CAM_Z * Math.tan(((FOV / 2) * Math.PI) / 180)

/** Pulse length for a real event, in milliseconds. */
const CORE_CYAN = '#4fdcff'
const PULSE_MS = 420

function ease(from: number, to: number, k: number): number {
  return from + (to - from) * k
}

function Rig() {
  const drive = useMemo<CoreDrive>(
    () => ({
      time: 0,
      spin: 0,
      level: 0,
      expand: 0,
      swirl: 0.2,
      inflow: 0,
      order: 0,
      wave: 0,
      react: 0,
      glow: 0.2,
      settle: 0.6,
      pulse: 0,
      color: new THREE.Color('#3cc6ff'),
      hot: new THREE.Color('#d8f6ff'),
      radiusPx: 200,
      count: TIERS[0],
    }),
    [],
  )
  const group = useRef<THREE.Group>(null)
  const orbit = useRef<THREE.Group>(null)
  const quality = useRef<Quality>(START)
  const tint = useMemo(() => ({ key: '', color: new THREE.Color() }), [])
  const white = useMemo(() => new THREE.Color('#ffffff'), [])
  const perf = useRef({ frames: 0, since: 0 })
  const { setDpr } = useThree()
  const dprCap = useRef(Math.min(globalThis.devicePixelRatio || 1, 1.75))

  useFrame((state, dt) => {
    const { phase, level, ui } = useStore.getState()
    const marks = useAssistant.getState().marks
    const reduced = !!reducedQuery?.matches
    const now = Date.now()
    const presence = presenceNow(now)
    const motion = coreMotionFor(presence, reduced)
    const look = motionFor(presence, reduced)

    drive.time += dt

    const k = Math.min(1, dt * 3)
    const cold = phase === 'offline' || phase === 'boot'
    drive.expand = ease(drive.expand, motion.expand, k)
    drive.swirl = ease(drive.swirl, motion.swirl * (ui.reactor.spin || 1) * (cold ? 0.4 : 1), k)
    // Rotation accumulates at the eased rate, so slowing down (an error,
    // sleep) slows the sphere rather than jumping it.
    drive.spin += dt * drive.swirl
    drive.inflow = ease(drive.inflow, motion.inflow, k)
    drive.order = ease(drive.order, motion.order, Math.min(1, dt * 2))
    drive.wave = ease(drive.wave, motion.wave, k)
    drive.react = ease(drive.react, motion.react, k)
    drive.glow = ease(drive.glow, motion.glow * (ui.reactor.intensity || 1) * (phase === 'offline' ? 0.35 : 1), k)
    drive.settle = ease(drive.settle, phase === 'offline' ? 0.55 : motion.settle, Math.min(1, dt * 1.6))
    drive.level = ease(drive.level, Math.min(1, level), Math.min(1, dt * 10))

    // One short pulse for each real event: heard, a task milestone, a result
    // presented, an interruption. Never from a timer of its own.
    const last = Math.max(marks.heardAt, marks.milestoneAt ?? 0, marks.presentedAt, marks.interruptedAt)
    const since = last ? now - last : Infinity
    drive.pulse = since < PULSE_MS * 3 ? Math.exp(-since / PULSE_MS) * (reduced ? 0.4 : 1) : 0

    // Colour: cyan, unless JARVIS was asked for another, or the state has its
    // own (amber for a failure).
    const css = look.color ?? ui.reactor.color ?? CORE_CYAN
    if (tint.key !== css) {
      tint.key = css
      tint.color.set(css)
    }
    drive.color.lerp(tint.color, Math.min(1, dt * 2.5))
    drive.hot.copy(drive.color).lerp(white, 0.6)

    // Placement: where the page wants the core, in pixels, mapped onto the
    // plane at the origin. Snapped rather than travelled with reduced motion.
    const { width, height } = state.size
    const unit = (2 * HALF_H) / Math.max(1, height)
    const want = coreTarget.r > 0 ? coreTarget : { x: width / 2, y: height / 2, r: Math.min(width, height) * 0.21 }
    const g = group.current
    if (g) {
      const tx = (want.x - width / 2) * unit
      const ty = (height / 2 - want.y) * unit
      const ts = want.r * unit * (ui.reactor.scale || 1)
      const m = reduced ? 1 : Math.min(1, dt * 4)
      g.position.x = ease(g.position.x, tx, m)
      g.position.y = ease(g.position.y, ty, m)
      const s = ease(g.scale.x, ts, m)
      g.scale.setScalar(s)
      g.visible = ui.reactor.visible
      drive.radiusPx = (s / unit) * state.gl.getPixelRatio()
      if (orbit.current) orbit.current.position.set(g.position.x, g.position.y, 0)
    }

    // Quality: fewer particles if the frames are slow, back up when they are not.
    const q = observe(quality.current, dt * 1000)
    if (q.tier !== quality.current.tier) {
      const cap = q.tier >= 3 ? 1 : dprCap.current
      if (state.gl.getPixelRatio() !== cap) setDpr(cap)
    }
    quality.current = q
    drive.count = particlesFor(q)

    // The developer readout, about once a second.
    perf.current.frames += 1
    perf.current.since += dt
    if (perf.current.since >= 1) {
      corePerf.fps = Math.round(perf.current.frames / perf.current.since)
      corePerf.frameMs = Math.round((perf.current.since / perf.current.frames) * 10000) / 10
      corePerf.particles = drive.count
      corePerf.tier = q.tier
      corePerf.dpr = state.gl.getPixelRatio()
      perf.current.frames = 0
      perf.current.since = 0
    }
  })

  return (
    <>
      <group ref={group}>
        <ParticleCore drive={drive} />
      </group>
      <group ref={orbit}>
        <Orbits />
      </group>
    </>
  )
}

/** Hidden (minimised, in the tray, another tab): nothing to draw, so nothing is drawn. */
function useVisible(): boolean {
  const [visible, setVisible] = useState(() => typeof document === 'undefined' || !document.hidden)
  useEffect(() => {
    const on = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', on)
    return () => document.removeEventListener('visibilitychange', on)
  }, [])
  return visible
}

export function Scene() {
  const visible = useVisible()
  useEffect(() => {
    corePerf.paused = !visible
  }, [visible])
  return (
    <Canvas
      className="scene"
      camera={{ position: [0, 0, CAM_Z], fov: FOV }}
      gl={{ antialias: false, alpha: true, powerPreference: 'high-performance' }}
      dpr={[1, 1.75]}
      frameloop={visible ? 'always' : 'never'}
    >
      <Rig />
    </Canvas>
  )
}
