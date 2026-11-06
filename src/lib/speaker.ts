import { desktop } from './desktop'
import { voiced } from './pcm'
import { SPEAKER_MODEL } from './speakerModel'
import type { SpeakerOut } from './speakerWorker'

/**
 * Voice ID: only the enrolled user's voice becomes a command.
 *
 * Loudness cannot tell a person from a television; neither can the words — a
 * presenter reading "confirm" says it as clearly as anyone. What differs is
 * the voice. Each segment heard while listening for a command is turned into a
 * voice signature on this computer (speakerWorker.ts) and compared with the
 * signature stored at enrolment; below the threshold it is not transcribed and
 * not sent.
 *
 * What is kept, and where:
 *   - Microphone audio: in memory only, for as long as one segment takes to
 *     check and transcribe. Never written, never logged, never sent anywhere
 *     by this module.
 *   - The voice profile: 256 numbers averaged from the enrolment phrases, plus
 *     the threshold. Stored by the desktop shell, encrypted with Windows DPAPI
 *     for this Windows user (desktop/lib/voiceprint.cjs). Deletable from
 *     Settings; nothing else is kept from enrolment.
 *   - Logs: the similarity score and the decision. Never words, never audio.
 */

/** A stored profile, as the desktop shell holds it. */
export type VoiceProfile = {
  v: 1
  model: string
  vector: number[]
  clips: number
  threshold: number
  enrolledAt: string
  /** The audio path it was enrolled through (PROFILE_AUDIO). Absent on older profiles. */
  audio?: number
}

/**
 * Bumped when the audio reaching the voice check changes enough to move scores.
 *
 * 2: the corrected resampler (pcm.ts, to16k). A profile enrolled before it holds
 * a voice heard through the old, aliasing path, so the same voice now scores a
 * little lower against it (synthetic voices: 0.756 down to 0.714, and 0.782
 * against a profile enrolled afresh). Such a profile still works, is neither
 * changed nor deleted, and keeps its threshold; Settings asks for a re-enrolment.
 */
export const PROFILE_AUDIO = 2

/** Enrolled through an older audio path, so its scores may read low. */
export function profileNeedsEnrol(p: Pick<VoiceProfile, 'audio'>): boolean {
  return p.audio !== PROFILE_AUDIO
}

/**
 * Cosine similarity at or above which a segment is the enrolled user.
 *
 * Starting point only, from synthetic voices (16 synthesised speakers; clips
 * of 1.5s and more: 3% of other voices passed, 5% of the speaker's own missed;
 * under 1.5s, 22% missed). Synthetic voices are not people in a room with a
 * television, so the real figure comes from Settings → Voice ID → Check
 * accuracy, which measures both rates on this microphone and can store a
 * threshold with the profile.
 */
export const DEFAULT_THRESHOLD = 0.4
/** The range a stored threshold is held to. */
export const THRESHOLD_MIN = 0.25
export const THRESHOLD_MAX = 0.75

/** Less voiced audio than this says too little about whose voice it is. */
export const MIN_VOICED_S = 0.3
/** Each enrolment phrase must hold at least this much voice. */
export const ENROL_MIN_VOICED_S = 1.0
/** Usable phrases needed for a profile. */
export const ENROL_MIN_CLIPS = 5
/**
 * Two enrolment phrases at least this alike count as agreeing. Phrase against
 * phrase, so lower than a segment against the averaged profile.
 */
export const ENROL_PAIR = 0.3

export type Verdict = {
  verdict: 'match' | 'mismatch' | 'too-short' | 'unavailable'
  /** Similarity to the profile, -1..1; null when not compared. */
  score: number | null
  /** Seconds of voiced audio the decision was made on. */
  voicedS: number
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0
}

/** The decision, on a score already taken. Pure, so it can be tested. */
export function decide(score: number | null, voicedS: number, threshold: number): Verdict['verdict'] {
  if (voicedS < MIN_VOICED_S) return 'too-short'
  if (score === null || !Number.isFinite(score)) return 'unavailable'
  return score >= threshold ? 'match' : 'mismatch'
}

export function clampThreshold(t: unknown): number {
  const n = typeof t === 'number' && Number.isFinite(t) ? t : DEFAULT_THRESHOLD
  return Math.min(THRESHOLD_MAX, Math.max(THRESHOLD_MIN, Math.round(n * 100) / 100))
}

/**
 * A profile from enrolment signatures: the mean of the phrases that agree
 * with most of the others. A phrase is kept when it is at least ENROL_PAIR
 * alike with more than half of the rest — so one phrase drowned by the
 * television is left out, and two people taking turns make no profile at
 * all (against an average, half of each voice would have passed). Refused
 * with fewer than ENROL_MIN_CLIPS left. `agreement` is each phrase's mean
 * likeness to the others, for the screen.
 */
export function buildProfile(
  vectors: ArrayLike<number>[],
): { ok: true; vector: number[]; kept: number[]; agreement: number[] } | { ok: false; reason: string; agreement: number[] } {
  if (vectors.length < ENROL_MIN_CLIPS) return { ok: false, reason: `Only ${vectors.length} usable phrases; ${ENROL_MIN_CLIPS} are needed.`, agreement: [] }
  const n = vectors.length
  const pair = vectors.map((a) => vectors.map((b) => cosine(a, b)))
  const agreement = pair.map((row, i) => row.reduce((s, x, j) => (j === i ? s : s + x), 0) / (n - 1))
  const kept = pair
    .map((row, i) => (row.filter((x, j) => j !== i && x >= ENROL_PAIR).length > (n - 1) / 2 ? i : -1))
    .filter((i) => i >= 0)
  if (kept.length < ENROL_MIN_CLIPS) {
    return {
      ok: false,
      reason: `${n - kept.length} of the ${n} phrases did not sound like the same voice as the rest — another voice, or a lot of noise. Try again somewhere quieter, with only you speaking.`,
      agreement,
    }
  }
  const dim = vectors[0].length
  const m = new Array<number>(dim).fill(0)
  for (const i of kept) for (let k = 0; k < dim; k++) m[k] += vectors[i][k]
  const len = Math.sqrt(m.reduce((a, x) => a + x * x, 0)) || 1
  return { ok: true, vector: m.map((x) => x / len), kept, agreement }
}

/** A stored profile, checked before it is trusted. */
export function validProfile(p: unknown): VoiceProfile | null {
  const x = p as Partial<VoiceProfile> | null
  if (!x || x.v !== 1 || x.model !== SPEAKER_MODEL || !Array.isArray(x.vector)) return null
  if (x.vector.length < 64 || x.vector.length > 1024 || !x.vector.every((n) => typeof n === 'number' && Number.isFinite(n))) return null
  return {
    v: 1,
    model: x.model,
    vector: x.vector,
    clips: typeof x.clips === 'number' ? x.clips : 0,
    threshold: clampThreshold(x.threshold),
    enrolledAt: typeof x.enrolledAt === 'string' ? x.enrolledAt : '',
    ...(typeof x.audio === 'number' ? { audio: x.audio } : {}),
  }
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/** Live state, published on `window.__voiceId` for Diagnostics. Never audio. */
export const speakerState = {
  /** The model: loads on first use. */
  model: 'idle' as 'idle' | 'loading' | 'ready' | 'failed',
  /** 'unavailable' outside the desktop app, or where Windows cannot encrypt. */
  profile: 'unknown' as 'unknown' | 'none' | 'enrolled' | 'unavailable',
  threshold: DEFAULT_THRESHOLD,
  enrolledAt: '',
  /** Enrolment or Check accuracy has the microphone: the voice loop sets segments aside. */
  capturing: false,
  /** Bumped each time a capture starts: a voice-loop segment that was open
   *  across one (even one that has since ended) holds enrolment speech. */
  captureGen: 0,
  lastScore: null as number | null,
  lastVerdict: '' as Verdict['verdict'] | '',
  lastMs: 0,
  matched: 0,
  rejected: 0,
  /** Why the model or a check failed. */
  error: '',
  /** Why a stored profile could not be read. */
  profileError: '',
  /** The stored profile predates the current audio path: it works, but asks for a re-enrolment. */
  profileOld: false,
}

let profile: Float32Array | null = null
let loaded: Promise<void> | null = null

if (typeof window !== 'undefined') {
  ;(window as unknown as Record<string, unknown>).__voiceId = speakerState
}

/** Read the stored profile (again). Resolves once the state says what there is. */
export function refreshVoiceProfile(): Promise<void> {
  loaded = (async () => {
    const api = desktop()?.voiceprint
    if (!api) {
      profile = null
      speakerState.profile = 'unavailable'
      return
    }
    try {
      const r = await api.get()
      speakerState.profileError = ''
      // Stored but unusable — corrupt, another account's, or encryption gone.
      // Treated as enrolled-but-unreadable: commands paused, not opened up.
      if (r?.unreadable) {
        profile = null
        speakerState.profile = 'unknown'
        speakerState.profileError = 'the stored voice profile cannot be used on this account'
        return
      }
      if (!r?.encryption) {
        profile = null
        speakerState.profile = 'unavailable'
        return
      }
      const p = validProfile(r.profile)
      // Stored, but not one this build can compare against — another model, or
      // out of range. Not "no profile": that would let every voice through.
      if (!p && r.profile != null) {
        profile = null
        speakerState.profile = 'unknown'
        speakerState.profileError = 'the stored voice profile was made for another version of Voice ID — enrol again'
        return
      }
      profile = p ? Float32Array.from(p.vector) : null
      speakerState.profile = p ? 'enrolled' : 'none'
      speakerState.threshold = p ? p.threshold : DEFAULT_THRESHOLD
      speakerState.enrolledAt = p ? p.enrolledAt : ''
      speakerState.profileOld = p ? profileNeedsEnrol(p) : false
      if (p) warmSpeaker()
    } catch {
      // Unreadable is not "no profile": with one stored, failing open would
      // let the television back in. Closed, and said.
      profile = null
      speakerState.profile = 'unknown'
      speakerState.profileError = 'the voice profile could not be read'
    }
  })()
  return loaded
}

/**
 * Whether segments must be checked. True once a profile is enrolled — and
 * also when one may be but could not be read, so that a failure to read it
 * blocks voice commands rather than letting every voice through.
 */
export async function voiceIdRequired(): Promise<boolean> {
  await (loaded ?? refreshVoiceProfile())
  return speakerState.profile === 'enrolled' || (speakerState.profile === 'unknown' && !!speakerState.profileError)
}

// ---------------------------------------------------------------------------
// The worker
// ---------------------------------------------------------------------------

let worker: Worker | null = null
let seq = 0
const waiting = new Map<number, { resolve: (v: Float32Array) => void; reject: (e: Error) => void }>()

function boot(): Worker {
  if (worker) return worker
  worker = new Worker(new URL('./speakerWorker.ts', import.meta.url), { type: 'module' })
  worker.onmessage = (e: MessageEvent<SpeakerOut>) => {
    const m = e.data
    if (m.type === 'ready') speakerState.model = 'ready'
    else if (m.type === 'embedding') {
      speakerState.lastMs = m.ms
      waiting.get(m.id)?.resolve(m.vector)
      waiting.delete(m.id)
    } else if (m.type === 'error') {
      if (m.id === undefined) {
        speakerState.model = 'failed'
        speakerState.error = m.message
        for (const w of waiting.values()) w.reject(new Error(m.message))
        waiting.clear()
      } else {
        waiting.get(m.id)?.reject(new Error(m.message))
        waiting.delete(m.id)
      }
    }
  }
  worker.onerror = (e) => {
    speakerState.model = 'failed'
    speakerState.error = e.message || 'voice-check worker crashed'
    for (const w of waiting.values()) w.reject(new Error(speakerState.error))
    waiting.clear()
    worker?.terminate()
    worker = null
  }
  return worker
}

/** Start loading the model. Safe to call again; retries after a failure. */
export function warmSpeaker(): void {
  if (speakerState.model === 'loading' || speakerState.model === 'ready') return
  speakerState.model = 'loading'
  boot().postMessage({ type: 'load' })
}

/** A voice signature for already-voiced 16kHz samples. The array is copied. */
async function embed(voicedPcm: Float32Array): Promise<Float32Array> {
  warmSpeaker()
  const audio = voicedPcm.slice()
  const id = ++seq
  return new Promise<Float32Array>((resolve, reject) => {
    waiting.set(id, { resolve, reject })
    boot().postMessage({ type: 'embed', id, audio }, [audio.buffer])
  })
}

/** Voiced seconds and signature of a 16kHz clip; no signature under MIN_VOICED_S. */
export async function signature(pcm16k: Float32Array): Promise<{ voicedS: number; vector: Float32Array | null }> {
  const v = voiced(pcm16k)
  const voicedS = v.length / 16000
  if (voicedS < MIN_VOICED_S) return { voicedS, vector: null }
  return { voicedS, vector: await embed(v) }
}

/** Score a clip against the enrolled profile. Never throws. */
export async function scoreSpeaker(pcm16k: Float32Array): Promise<Verdict> {
  let voicedS = 0
  try {
    const s = await signature(pcm16k)
    voicedS = s.voicedS
    const score = s.vector && profile ? cosine(s.vector, profile) : null
    return { verdict: decide(score, voicedS, speakerState.threshold), score, voicedS }
  } catch (err) {
    speakerState.error = String((err as Error)?.message ?? err)
    return { verdict: 'unavailable', score: null, voicedS }
  }
}

/** Score a clip and count it, for the voice loop. */
export async function verifySpeaker(pcm16k: Float32Array): Promise<Verdict> {
  const v = await scoreSpeaker(pcm16k)
  speakerState.lastScore = v.score === null ? null : Math.round(v.score * 1000) / 1000
  speakerState.lastVerdict = v.verdict
  if (v.verdict === 'match') speakerState.matched++
  else speakerState.rejected++
  return v
}

// ---------------------------------------------------------------------------
// Enrolment
// ---------------------------------------------------------------------------

let captureOwner = 0

/**
 * Enrolment or Check accuracy takes the microphone. Returns the capture's
 * token; only the newest capture's token ends suppression, so an older one
 * that finished starting late and was stopped cannot switch it off under a
 * newer one.
 */
export function claimCapture(): number {
  captureOwner = ++speakerState.captureGen
  speakerState.capturing = true
  return captureOwner
}

/** End a capture. False (and nothing changed) when a newer one owns it. */
export function releaseCapture(token: number): boolean {
  if (token !== captureOwner) return false
  captureOwner = 0
  speakerState.capturing = false
  return true
}

/** Store a profile built from enrolment signatures. */
export async function saveVoiceProfile(vector: number[], clips: number, threshold = DEFAULT_THRESHOLD): Promise<{ ok: boolean; message: string }> {
  const api = desktop()?.voiceprint
  if (!api) return { ok: false, message: 'Voice ID needs the desktop app: only it can store a voice profile encrypted.' }
  const p: VoiceProfile = { v: 1, model: SPEAKER_MODEL, vector, clips, threshold: clampThreshold(threshold), enrolledAt: new Date().toISOString(), audio: PROFILE_AUDIO }
  const r = await api.set(p)
  await refreshVoiceProfile()
  return r ?? { ok: false, message: 'Not saved.' }
}

/** Keep the profile, with another threshold. */
export async function setVoiceThreshold(threshold: number): Promise<{ ok: boolean; message: string }> {
  const api = desktop()?.voiceprint
  if (!api || !profile) return { ok: false, message: 'No voice profile to change.' }
  const r0 = await api.get()
  const p = validProfile(r0?.profile)
  if (!p) return { ok: false, message: 'No voice profile to change.' }
  const r = await api.set({ ...p, threshold: clampThreshold(threshold) })
  await refreshVoiceProfile()
  return r ?? { ok: false, message: 'Not saved.' }
}

export async function deleteVoiceProfile(): Promise<{ ok: boolean; message: string }> {
  const api = desktop()?.voiceprint
  if (!api) return { ok: false, message: 'There is no stored voice profile in this browser.' }
  const r = await api.clear()
  await refreshVoiceProfile()
  return r ?? { ok: false, message: 'Not removed.' }
}

// ---------------------------------------------------------------------------
// Measuring it: Check accuracy
// ---------------------------------------------------------------------------

/**
 * What a threshold would do to measured scores: the share of the user's
 * segments it would turn away (`missed`), and the share of the other voices'
 * segments it would let through (`falseAccept`). A segment too short to score
 * counts as missed for the user, and as turned away for the others.
 */
export function ratesAt(you: (number | null)[], others: (number | null)[], threshold: number): { missed: number; falseAccept: number } {
  const missed = you.length ? you.filter((s) => s === null || s < threshold).length / you.length : 0
  const falseAccept = others.length ? others.filter((s) => s !== null && s >= threshold).length / others.length : 0
  return { missed, falseAccept }
}

/**
 * A threshold for these measurements: the one with the fewest other voices
 * let through, then the fewest of the user's missed, then the middle of any
 * run of equally good ones (the widest margin either side). Null without
 * scores from both the user and the other voices.
 */
export function suggestThreshold(you: (number | null)[], others: (number | null)[]): number | null {
  if (!you.some((s) => s !== null) || !others.length) return null
  let best: { fa: number; miss: number; ts: number[] } | null = null
  for (let k = Math.round(THRESHOLD_MIN * 100); k <= Math.round(THRESHOLD_MAX * 100); k++) {
    const t = k / 100
    const { missed, falseAccept } = ratesAt(you, others, t)
    if (!best || falseAccept < best.fa || (falseAccept === best.fa && missed < best.miss)) best = { fa: falseAccept, miss: missed, ts: [t] }
    else if (falseAccept === best.fa && missed === best.miss) best.ts.push(t)
  }
  if (!best) return null
  return best.ts[Math.floor(best.ts.length / 2)]
}
