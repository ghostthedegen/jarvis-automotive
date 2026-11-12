import type { Phase } from '../../store'
import type { TaskStatus } from './lifecycle'

/**
 * The core's state: what the reactor shows about JARVIS right now.
 *
 * Derived, never set: every input is a fact the application already holds —
 * the conversation phase, the task's status, when a transcript last arrived,
 * when a result was last put up. A derived state cannot drift from the thing
 * it describes, which a separately animated one eventually would.
 */
export type Presence =
  | 'standby'
  | 'listening'
  | 'heard'
  | 'thinking'
  | 'working'
  | 'presenting'
  | 'speaking'
  | 'error'
  | 'interrupted'
  | 'sleep'

export type PresenceInput = {
  phase: Phase
  task: TaskStatus | null
  /** A tool or action is genuinely running for the current task. */
  working: boolean
  /** The window is going to (or is in) the tray. */
  sleeping: boolean
  now: number
  /** When the last final transcript arrived. */
  heardAt: number
  /** When the user last cut him off. */
  interruptedAt: number
  /** When a result was last put on screen. */
  presentedAt: number
  /** When the last failure was reported. */
  errorAt: number
}

/** How long each brief state is shown for. */
export const HEARD_MS = 650
export const INTERRUPTED_MS = 500
export const PRESENTING_MS = 900
export const ERROR_MS = 2600

export function presenceOf(i: PresenceInput): Presence {
  if (i.sleeping) return 'sleep'
  if (i.phase === 'offline' || i.phase === 'boot') return 'standby'
  // A failure is shown whatever comes next, briefly, so it is not missed.
  if (i.errorAt && i.now - i.errorAt < ERROR_MS && i.task === 'failed') return 'error'
  // Cut off: straight back to listening, with a beat that says so.
  if (i.interruptedAt && i.now - i.interruptedAt < INTERRUPTED_MS && (i.phase === 'listening' || i.phase === 'waking')) {
    return 'interrupted'
  }
  if (i.phase === 'listening' || i.phase === 'waking') return 'listening'
  if (i.phase === 'tooling' || (i.phase === 'thinking' && i.working)) return 'working'
  if (i.phase === 'thinking') {
    return i.heardAt && i.now - i.heardAt < HEARD_MS ? 'heard' : 'thinking'
  }
  if (i.phase === 'speaking') {
    return i.presentedAt && i.now - i.presentedAt < PRESENTING_MS ? 'presenting' : 'speaking'
  }
  if (i.presentedAt && i.now - i.presentedAt < PRESENTING_MS) return 'presenting'
  return 'standby'
}

/**
 * How the reactor moves in each state, as multipliers on its authored look.
 * One is "as it always was". Restrained on purpose: the differences are a
 * little faster, a little brighter, never a strobe.
 */
export type Motion = {
  /** On the ring's rotation rate. */
  spin: number
  /** On its brightness. */
  intensity: number
  /** Added to the loudness the ring breathes with, 0..1. */
  lift: number
  /** How much the idle breathing moves, 0..1 of the usual. */
  breathe: number
  /** Overrides the phase colour while set. */
  color: string | null
}

const MOTION: Record<Presence, Motion> = {
  standby: { spin: 1, intensity: 1, lift: 0, breathe: 1, color: null },
  listening: { spin: 1, intensity: 1.12, lift: 0, breathe: 1, color: null },
  heard: { spin: 1.1, intensity: 1.25, lift: 0.28, breathe: 1, color: null },
  thinking: { spin: 1, intensity: 1.05, lift: 0, breathe: 1, color: null },
  working: { spin: 1.15, intensity: 1.08, lift: 0.06, breathe: 1, color: null },
  presenting: { spin: 0.9, intensity: 1.2, lift: 0.14, breathe: 1, color: null },
  speaking: { spin: 1, intensity: 1, lift: 0, breathe: 1, color: null },
  error: { spin: 0.6, intensity: 0.95, lift: 0, breathe: 0.6, color: '#ff8a3d' },
  interrupted: { spin: 1, intensity: 1.15, lift: 0.18, breathe: 1, color: null },
  sleep: { spin: 0.35, intensity: 0.35, lift: 0, breathe: 0.3, color: null },
}

/**
 * The motion for a state. With reduced motion the ring still changes colour
 * and brightness, which carry the meaning, but nothing speeds up and the
 * pulses do not fire.
 */
export function motionFor(p: Presence, reduced: boolean): Motion {
  const m = MOTION[p]
  if (!reduced) return m
  return { ...m, spin: Math.min(m.spin, 1) * 0.4, lift: 0, breathe: 0 }
}

/**
 * How the particle core moves in each state (scene/ParticleCore.tsx). Every
 * value is 0..1 and eased towards by the scene, so a change of state flows
 * rather than cuts.
 *
 * - expand: the sphere grows a little (listening, speaking).
 * - swirl: how fast the particles travel round it.
 * - inflow: energy drawn towards the centre (thinking, working).
 * - order: the surface settles into even bands (thinking).
 * - wave: a restrained ripple across the surface (listening).
 * - react: how much the outer particles follow the live level — the existing
 *   microphone reading while listening, the speaker's while speaking.
 * - glow: the soft inner energy.
 * - settle: particles drawn into the centre and dimmed (sleep, the tray).
 */
export type CoreMotion = {
  expand: number
  swirl: number
  inflow: number
  order: number
  wave: number
  react: number
  glow: number
  settle: number
}

const CORE: Record<Presence, CoreMotion> = {
  standby: { expand: 0, swirl: 0.22, inflow: 0, order: 0, wave: 0, react: 0.15, glow: 0.5, settle: 0 },
  listening: { expand: 1, swirl: 0.3, inflow: 0, order: 0, wave: 1, react: 1, glow: 0.72, settle: 0 },
  heard: { expand: 0.7, swirl: 0.34, inflow: 0.2, order: 0.1, wave: 0.3, react: 0.3, glow: 1, settle: 0 },
  thinking: { expand: 0.2, swirl: 0.5, inflow: 1, order: 1, wave: 0, react: 0, glow: 0.78, settle: 0 },
  working: { expand: 0.35, swirl: 0.7, inflow: 0.75, order: 0.55, wave: 0, react: 0, glow: 0.88, settle: 0 },
  presenting: { expand: 0.3, swirl: 0.28, inflow: 0.1, order: 0.15, wave: 0, react: 0.2, glow: 0.9, settle: 0 },
  speaking: { expand: 0.5, swirl: 0.32, inflow: 0, order: 0, wave: 0.35, react: 1, glow: 0.82, settle: 0 },
  error: { expand: 0, swirl: 0.06, inflow: 0, order: 0, wave: 0, react: 0, glow: 0.45, settle: 0.15 },
  interrupted: { expand: 0.45, swirl: 0.4, inflow: 0, order: 0, wave: 0.2, react: 0.6, glow: 0.9, settle: 0 },
  sleep: { expand: 0, swirl: 0.08, inflow: 0, order: 0, wave: 0, react: 0, glow: 0.12, settle: 1 },
}

/**
 * The core's motion for a state. With reduced motion the state still shows,
 * through brightness, size and colour, but nothing travels quickly and the
 * surface does not ripple or chase the level.
 */
export function coreMotionFor(p: Presence, reduced: boolean): CoreMotion {
  const m = CORE[p]
  if (!reduced) return m
  return { ...m, swirl: m.swirl * 0.25, wave: 0, react: m.react * 0.25, inflow: m.inflow * 0.3 }
}

/** Short text for assistive technology and the status line. */
export const PRESENCE_LABEL: Record<Presence, string> = {
  standby: 'Standing by',
  listening: 'Listening',
  heard: 'Heard you',
  thinking: 'Thinking',
  working: 'Working',
  presenting: 'Presenting',
  speaking: 'Speaking',
  error: 'Something went wrong',
  interrupted: 'Stopped · listening',
  sleep: 'Going to sleep',
}
