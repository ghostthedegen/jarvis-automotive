import { useEffect, useRef, useState } from 'react'
import { useStore } from '../store'
import {
  buildProfile,
  deleteVoiceProfile,
  ENROL_MIN_CLIPS,
  ENROL_MIN_VOICED_S,
  ratesAt,
  refreshVoiceProfile,
  saveVoiceProfile,
  scoreSpeaker,
  setVoiceThreshold,
  signature,
  speakerState,
  suggestThreshold,
  warmSpeaker,
} from '../lib/speaker'
import { startCapture, type Capture } from '../lib/voiceCapture'

/**
 * Settings → Voice ID. Enrol your voice so only you can give spoken commands;
 * measure how well it tells you from the television; delete the profile.
 *
 * Audio here is handled as everywhere else in the voice loop: in memory, for
 * as long as one phrase takes to turn into a voice signature, and gone. What
 * is kept is the averaged signature, encrypted by the desktop shell.
 */

const PHRASES = [
  'Check the battery voltage on the Ford Focus.',
  'What should the boost pressure be at idle?',
  'Add a new customer and save the record.',
  'Show me the receipts from last week, please.',
  'How far is Beijing from Shanghai?',
  'Read the fault code, then tell me what it means.',
  'Yes, confirm. No, cancel that. Stop.',
]

type Phase = 'you' | 'tv' | 'both'
const PHASES: { id: Phase; title: string; say: string }[] = [
  { id: 'you', title: '1 · Your voice, quiet room', say: 'Say about ten ordinary commands, short and long, one at a time — “Stop.”, “Save it.”, “Check the boost pressure at idle.”' },
  { id: 'tv', title: '2 · The television, you silent', say: 'Turn the TV on at its usual volume, with people talking, and stay silent for about a minute.' },
  { id: 'both', title: '3 · You, with the television on', say: 'Leave the TV on and say about ten commands again.' },
]

const pct = (x: number) => `${Math.round(x * 100)}%`
const fmt = (s: number | null) => (s === null ? '—' : s.toFixed(2))

export function VoiceId() {
  const voiceMode = useStore((s) => s.voiceMode)
  const [, redraw] = useState(0)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [level, setLevel] = useState(0)
  // Enrolment
  const [step, setStep] = useState<number | null>(null)
  // Check accuracy
  const [phase, setPhase] = useState<Phase | null>(null)
  const [scores, setScores] = useState<Record<Phase, (number | null)[]>>({ you: [], tv: [], both: [] })
  const capture = useRef<Capture | null>(null)
  /**
   * Bumped whenever a capture ends — Cancel, Done, a new one, or leaving
   * Settings. A capture still starting, and a phrase still being turned into
   * a signature, check it after every wait: one from an ended capture does
   * nothing, so a cancelled enrolment can never save, and a microphone that
   * finished opening after Cancel is closed at once.
   */
  const gen = useRef(0)

  useEffect(() => {
    void refreshVoiceProfile().then(() => redraw((n) => n + 1))
    // The live counters in speakerState change without React knowing.
    const t = setInterval(() => redraw((n) => n + 1), 1000)
    return () => {
      clearInterval(t)
      gen.current++
      capture.current?.stop()
      capture.current = null
    }
  }, [])

  const s = speakerState
  if (s.profile === 'unavailable') {
    return (
      <div className="ax-tune-dev ax-update ax-ai" role="group" aria-label="Voice ID">
        <div className="ax-update-head">
          <span>
            Voice ID
            <small>Needs the desktop app with Windows encryption: there is nowhere safe to keep a voice profile here.</small>
          </span>
        </div>
      </div>
    )
  }

  const stopCapture = () => {
    gen.current++
    capture.current?.stop()
    capture.current = null
    setLevel(0)
  }

  /** Start a capture; returns a check that is true while it is still the current one. */
  const begin = (onClip: (pcm: Float32Array, live: () => boolean) => void | Promise<void>): (() => boolean) => {
    stopCapture()
    const mine = gen.current
    const live = () => gen.current === mine
    warmSpeaker()
    void startCapture({
      onClip: (pcm) => {
        if (live()) void onClip(pcm, live)
      },
      onLevel: (v) => live() && setLevel(v),
      onError: (m) => live() && setNote({ ok: false, text: m }),
      release: !voiceMode,
    }).then((c) => {
      if (live()) capture.current = c
      else c.stop()
    })
    return live
  }

  // -- enrolment ------------------------------------------------------------

  const startEnrol = () => {
    setNote(null)
    setPhase(null)
    setStep(0)
    let at = 0
    // This enrolment's own phrases: never shared with another attempt.
    const vectors: Float32Array[] = []
    begin(async (pcm, live) => {
      const sig = await signature(pcm).catch(() => null)
      if (!live()) return
      if (!sig) {
        setNote({ ok: false, text: 'The voice-check model could not run. See Diagnostics.' })
        return
      }
      if (!sig.vector || sig.voicedS < ENROL_MIN_VOICED_S) {
        setNote({ ok: false, text: 'That was too short — read the whole line.' })
        return
      }
      vectors.push(sig.vector)
      at++
      setNote(null)
      if (at < PHRASES.length) {
        setStep(at)
        return
      }
      stopCapture()
      setStep(null)
      await finishEnrol(vectors)
    })
  }

  const finishEnrol = async (vectors: Float32Array[]) => {
    setBusy(true)
    try {
      const p = buildProfile(vectors)
      vectors.length = 0
      if (!p.ok) {
        setNote({ ok: false, text: p.reason })
        return
      }
      // Enrolling again keeps the threshold the user has settled on.
      const r = await saveVoiceProfile(p.vector, p.kept.length, s.profile === 'enrolled' ? s.threshold : undefined)
      setNote({ ok: r.ok, text: r.ok ? `Enrolled from ${p.kept.length} phrases. ${r.message} Voice commands now need your voice.` : r.message })
      console.info(`[jarvis] voice id: enrolled from ${p.kept.length} of ${p.agreement.length} phrases (agreement ${p.agreement.map((a) => a.toFixed(2)).join(' ')})`)
    } finally {
      setBusy(false)
    }
  }

  const cancelAll = () => {
    stopCapture()
    setStep(null)
    setPhase(null)
  }

  // -- check accuracy -------------------------------------------------------

  const startPhase = (p: Phase) => {
    setNote(null)
    setStep(null)
    setPhase(p)
    setScores((x) => ({ ...x, [p]: [] }))
    begin(async (pcm, live) => {
      const v = await scoreSpeaker(pcm)
      if (!live()) return
      if (v.verdict === 'unavailable' && v.score === null && v.voicedS >= 0.3) {
        setNote({ ok: false, text: 'The voice-check model could not run. See Diagnostics.' })
        return
      }
      setScores((x) => ({ ...x, [p]: [...x[p], v.score] }))
    })
  }

  const endPhase = () => {
    stopCapture()
    const p = phase
    setPhase(null)
    if (!p) return
    const n = scores[p].length
    console.info(`[jarvis] voice id: check accuracy, ${p}: ${n} segments, scores ${scores[p].map(fmt).join(' ')}`)
  }

  const suggested = suggestThreshold(scores.you, scores.tv)
  const measured = scores.you.length > 0 && scores.tv.length > 0

  const applyThreshold = async (t: number) => {
    setBusy(true)
    try {
      const r = await setVoiceThreshold(t)
      setNote({ ok: r.ok, text: r.ok ? `Threshold set to ${t.toFixed(2)}.` : r.message })
      if (r.ok) {
        const now = ratesAt(scores.you, scores.tv, t)
        console.info(`[jarvis] voice id: threshold ${t.toFixed(2)} stored (measured: missed ${pct(now.missed)} of ${scores.you.length}, TV accepted ${pct(now.falseAccept)} of ${scores.tv.length})`)
      }
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    setBusy(true)
    try {
      const r = await deleteVoiceProfile()
      setNote({ ok: r.ok, text: r.message })
    } finally {
      setBusy(false)
    }
  }

  const enrolled = s.profile === 'enrolled'
  const status = enrolled
    ? `Enrolled${s.enrolledAt ? ` ${new Date(s.enrolledAt).toLocaleDateString()}` : ''} · threshold ${s.threshold.toFixed(2)} · only your voice gives commands`
    : s.profile === 'unknown'
      ? s.profileError
        ? `The stored profile could not be read (${s.profileError}) — voice commands are paused until it is deleted or re-enrolled`
        : 'Reading…'
      : 'Not enrolled · any voice the microphone hears can give a command, the TV included'
  const last =
    s.lastVerdict && enrolled ? `Last check: ${s.lastVerdict === 'match' ? 'your voice' : s.lastVerdict === 'mismatch' ? 'not your voice' : s.lastVerdict} (${fmt(s.lastScore)}) · ${s.matched} accepted, ${s.rejected} turned away` : ''

  return (
    <div className="ax-tune-dev ax-update ax-ai" role="group" aria-label="Voice ID">
      <div className="ax-update-head">
        <span>
          Voice ID
          <small>{status}</small>
          {enrolled && s.profileOld && (
            <small className="ax-update-line" role="status">
              This voice profile was made before JARVIS's audio fix, so your match scores may read a little low. It still works and nothing has been changed. Choose Re-enrol to bring them back up; your threshold stays as it is.
            </small>
          )}
          <small>Model: {s.model === 'failed' ? `failed to load (${s.error})` : s.model === 'ready' ? 'ready, on this PC' : s.model === 'loading' ? 'loading…' : 'loads when needed'}</small>
          {last && <small>{last}</small>}
        </span>
        {step === null && phase === null && (
          <button type="button" className="ax-link" disabled={busy} onClick={startEnrol}>
            {enrolled ? 'Re-enrol' : 'Enrol my voice'}
          </button>
        )}
      </div>

      {step !== null && (
        <div role="status">
          <small className="ax-update-line">
            Phrase {step + 1} of {PHRASES.length} — read it aloud in your normal voice{level > 0.04 ? ' · hearing you' : ''}:
          </small>
          <p className="ax-update-line">“{PHRASES[step]}”</p>
          <small className="ax-update-line">
            At least {ENROL_MIN_CLIPS} phrases must sound alike. Only you should be speaking; turn the TV off.
          </small>
          <button type="button" className="ax-link" onClick={cancelAll}>
            Cancel
          </button>
        </div>
      )}

      {enrolled && step === null && (
        <div>
          <small className="ax-update-line">
            Check accuracy measures, on this microphone, how often your commands are missed and how often the TV gets through.
          </small>
          {PHASES.map((p) => (
            <div key={p.id}>
              <small className="ax-update-line">
                {p.title} — {scores[p.id].length} segments
                {phase === p.id && <> · listening{level > 0.04 ? ' · hearing' : ''}</>}
              </small>
              {phase === p.id ? (
                <>
                  <small className="ax-update-line">{p.say}</small>
                  <button type="button" className="ax-link" onClick={endPhase}>
                    Done
                  </button>
                </>
              ) : (
                phase === null && (
                  <button type="button" className="ax-link" disabled={busy} onClick={() => startPhase(p.id)}>
                    {scores[p.id].length ? 'Again' : 'Start'}
                  </button>
                )
              )}
            </div>
          ))}
          {measured && (
            <div role="status">
              <small className="ax-update-line">
                At {s.threshold.toFixed(2)} (now): your commands missed {pct(ratesAt(scores.you, scores.tv, s.threshold).missed)}, TV let through{' '}
                {pct(ratesAt(scores.you, scores.tv, s.threshold).falseAccept)}
                {scores.both.length ? `, with the TV on you were heard in ${pct(1 - ratesAt(scores.both, [], s.threshold).missed)} of segments` : ''}.
              </small>
              <small className="ax-update-line">
                Your scores: {scores.you.map(fmt).join(' ')} · TV: {scores.tv.map(fmt).join(' ')}
              </small>
              {suggested !== null && (
                <small className="ax-update-line">
                  Suggested {suggested.toFixed(2)}: missed {pct(ratesAt(scores.you, scores.tv, suggested).missed)}, TV let through{' '}
                  {pct(ratesAt(scores.you, scores.tv, suggested).falseAccept)}.{' '}
                  {suggested !== s.threshold && (
                    <button type="button" className="ax-link" disabled={busy} onClick={() => void applyThreshold(suggested)}>
                      Use {suggested.toFixed(2)}
                    </button>
                  )}
                </small>
              )}
            </div>
          )}
        </div>
      )}

      {(enrolled || (s.profile === 'unknown' && s.profileError)) && step === null && phase === null && (
        <button type="button" className="ax-link" disabled={busy} onClick={() => void remove()}>
          Delete voice profile
        </button>
      )}

      {note && (
        <small className={`ax-update-line ${note.ok ? 'ax-ai-ok' : 'ax-ai-bad'}`} role="status">
          {note.text}
        </small>
      )}
      <small className="ax-update-line">
        Runs on this PC: no audio is saved or sent anywhere. Only a voice signature is kept, encrypted for this Windows user, and it
        is kept when JARVIS is updated or reinstalled. Re-enrol or delete it here at any time.
      </small>
    </div>
  )
}
