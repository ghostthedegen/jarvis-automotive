import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useStore, accentFor, FOLLOW_UP_CHOICES, RESPONSE_MODES, type Phase, type ResponseMode } from '../store'
import { ENDPOINT_LIMITS } from '../lib/turn'
import { AnswerText } from './AnswerText'
import { ANSWER_DETAILS, plainAnswer, splitAnswer, type AnswerDetail } from '../lib/answer'
import { responseLabel } from '../lib/voiceMode'
import { UP_KEYS, keepFollowing } from '../lib/follow'
import { Icon } from './Shell'
import { VisualStrip } from './Visuals'
import { WebNotes } from './WebNotes'
import { useScan } from '../scanStore'
import { useGarage } from '../garageStore'
import { Updates } from './Updates'
import { AiSetup } from './AiSetup'
import { VoiceId } from './VoiceId'

/**
 * The conversation: JARVIS's card, the prompt chips, the composer and the
 * voice-mode row — the lower half of the workshop console.
 *
 * Voice stays the main way in. The text line is for when voice is the wrong
 * tool — a noisy bay, a fault code you would rather type than spell out, a
 * microphone that is not there — and push-to-talk is for the speaker who wants
 * to say when they are done instead of having the pause decide.
 *
 * It renders only once the interface is up, so it never competes with the
 * ignition screen for a click.
 */

const presence: Record<Phase, string> = {
  offline: 'Offline',
  boot: 'Starting',
  dormant: 'Online',
  waking: 'Listening',
  listening: 'Listening',
  thinking: 'Thinking',
  tooling: 'Working',
  speaking: 'Speaking',
}

/** Starters, not questions: each needs the code or symptom the user adds. */
const CHIPS = [
  { label: 'Explain this fault code', prompt: 'Explain fault code ' },
  { label: 'Analyse XTOOL report', prompt: 'Analyse this XTOOL report: ' },
  { label: 'What could cause this issue?', prompt: 'What could cause ' },
  { label: 'Give repair steps', prompt: 'Give me step-by-step repair steps for ' },
]

/** How many exchanges the card keeps on screen. Older ones scroll off. */
const VISIBLE_TURNS = 8

function Tuning() {
  const settings = useStore((s) => s.voiceSettings)
  const setSettings = useStore((s) => s.setVoiceSettings)
  const setTuning = useStore((s) => s.setTuning)
  const developerMode = useStore((s) => s.developerMode)
  const setDeveloperMode = useStore((s) => s.setDeveloperMode)
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`

  return (
    <motion.div
      className="ax-tune"
      role="group"
      aria-label="Voice timing"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 8 }}
      transition={{ duration: 0.18 }}
    >
      <div className="ax-panel-head">
        <h2 className="ax-h">Voice Timing</h2>
        <button type="button" className="ax-link" onClick={() => setTuning(false)}>
          Close
        </button>
      </div>
      <label className="ax-field">
        <span>
          Pause to send <b>{seconds(settings.endSilenceMs)}</b>
        </span>
        <input
          type="range"
          min={ENDPOINT_LIMITS.endSilenceMs.min}
          max={ENDPOINT_LIMITS.endSilenceMs.max}
          step={ENDPOINT_LIMITS.endSilenceMs.step}
          value={settings.endSilenceMs}
          onChange={(e) => setSettings({ endSilenceMs: Number(e.target.value) })}
        />
        <small>Silence after a finished sentence</small>
      </label>
      <label className="ax-field">
        <span>
          Mid-sentence pause <b>{seconds(settings.continueSilenceMs)}</b>
        </span>
        <input
          type="range"
          min={ENDPOINT_LIMITS.continueSilenceMs.min}
          max={ENDPOINT_LIMITS.continueSilenceMs.max}
          step={ENDPOINT_LIMITS.continueSilenceMs.step}
          value={settings.continueSilenceMs}
          onChange={(e) => setSettings({ continueSilenceMs: Number(e.target.value) })}
        />
        <small>Silence after “…and the”, before sending anyway</small>
      </label>
      <button type="button" className="ax-link" onClick={() => setSettings(null)}>
        Reset defaults
      </button>
      <div className="ax-tune-dev">
        <button
          type="button"
          role="switch"
          aria-checked={developerMode}
          className={`ax-mode ${developerMode ? 'on' : ''}`}
          onClick={() => setDeveloperMode(!developerMode)}
          title="Offers the built-in simulated reports in Vehicle Diagnostics, for testing and demonstrations"
        >
          <span className="ax-mode-radio" />
          <span>
            Developer / Demo Mode
            <small>{developerMode ? 'On · sample data offered in Vehicle Diagnostics' : 'Off · import real scans only'}</small>
          </span>
        </button>
      </div>
      <Updates />
      <AiSetup />
      <VoiceId />
    </motion.div>
  )
}

export function InputDeck({
  onSend,
  onTalk,
  onFinish,
}: {
  onSend: (text: string) => void
  onTalk: () => void
  onFinish: () => void
}) {
  const phase = useStore((s) => s.phase)
  const ui = useStore((s) => s.ui)
  const turns = useStore((s) => s.turns)
  const caption = useStore((s) => s.caption)
  const settings = useStore((s) => s.voiceSettings)
  const setSettings = useStore((s) => s.setVoiceSettings)
  const followUpMs = useStore((s) => s.followUpMs)
  const setFollowUpMs = useStore((s) => s.setFollowUpMs)
  const responseMode = useStore((s) => s.responseMode)
  const setResponseMode = useStore((s) => s.setResponseMode)
  const answerDetail = useStore((s) => s.answerDetail)
  const setAnswerDetail = useStore((s) => s.setAnswerDetail)
  const voiceResponse = useStore((s) => s.voiceResponse)
  const setVoiceResponse = useStore((s) => s.setVoiceResponse)
  const voiceMode = useStore((s) => s.voiceMode)
  const setVoiceMode = useStore((s) => s.setVoiceMode)
  const draft = useStore((s) => s.draft)
  const draftAt = useStore((s) => s.draftAt)
  const setDraft = useStore((s) => s.setDraft)
  const tuning = useStore((s) => s.tuning)
  const setTuning = useStore((s) => s.setTuning)
  const clearScreen = useStore((s) => s.clearScreen)
  const visuals = useStore((s) => s.visuals)
  const web = useStore((s) => s.web)
  // The scan workspace takes the space above; the deck gives up the chips.
  // Either workspace over the reactor leaves the deck the same room.
  const diagnosticsOpen = useScan((s) => s.open)
  const recordsOpen = useGarage((s) => s.open)
  const scanOpen = diagnosticsOpen || recordsOpen

  const input = useRef<HTMLInputElement>(null)
  const log = useRef<HTMLDivElement>(null)
  const logBody = useRef<HTMLDivElement>(null)
  /** A taller card for reading a long diagnostic answer. Up over the reactor
   *  only when asked for; collapsing puts the deck back under it. */
  const [expanded, setExpanded] = useState(false)
  /** Whether the log follows new text down — true until the reader scrolls up. */
  const follow = useRef(true)
  const lastTop = useRef(0)
  /** The reader has hold of the log: a finger on it, or the scrollbar. */
  const held = useRef(false)
  const seenHeight = useRef(0)
  /** Text has landed below where the reader scrolled up to. */
  const [behind, setBehind] = useState(false)

  // A chip or quick tool put a starter in the box: hand over the cursor at the
  // end of it, where the user's code or symptom goes.
  useEffect(() => {
    if (!draftAt || !input.current) return
    const el = input.current
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }, [draftAt])

  // Follow the newest line, including while an answer is still streaming in —
  // but only while the reader is at the bottom. Pinning on every token is what
  // made the start of a long answer impossible to scroll back to.
  const stick = () => {
    const el = log.current
    if (!el) return
    const grew = el.scrollHeight > seenHeight.current
    seenHeight.current = el.scrollHeight
    if (follow.current) {
      el.scrollTop = el.scrollHeight
      lastTop.current = el.scrollTop
      setBehind(false)
    } else if (grew) {
      setBehind(true)
    }
  }

  // Asking something new is a request to see the reply: follow again.
  const last = turns[turns.length - 1]
  const lastUserId = last?.role === 'user' ? last.id : null
  useEffect(() => {
    if (!lastUserId && turns.length > 0) return
    follow.current = true
    stick()
  }, [lastUserId, turns.length])

  // Every change of size goes through stick(): streamed text, a picture
  // loading, links arriving, the scan workspace compacting the deck, Expand.
  // Watching the geometry catches all of them, where a list of store fields
  // missed whichever was not on it.
  const logShown = !tuning && ui.chrome.transcript && phase !== 'offline' && phase !== 'boot'
  useEffect(() => {
    const el = log.current
    const body = logBody.current
    if (!el || !body) return
    // The log is rebuilt when the timing panel or the transcript toggle hid
    // it: put the reader back where they were.
    el.scrollTop = follow.current ? el.scrollHeight : lastTop.current
    lastTop.current = el.scrollTop
    seenHeight.current = el.scrollHeight
    const watch = new ResizeObserver(stick)
    watch.observe(el)
    watch.observe(body)
    // A scrollbar drag can be let go anywhere on the page.
    const release = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') held.current = false
    }
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', release)
    return () => {
      held.current = false
      watch.disconnect()
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', release)
    }
  }, [logShown])

  const onLogScroll = () => {
    const el = log.current
    if (!el) return
    follow.current = keepFollowing(follow.current, lastTop.current, el, held.current)
    lastTop.current = el.scrollTop
    if (follow.current) setBehind(false)
  }
  // The intent to read back arrives before the first scroll frame does; stop
  // following now so a token landing in between cannot cancel the gesture.
  const stopFollowing = () => {
    follow.current = false
  }

  // Space and Enter are global talk keys (App.tsx); on these buttons they must
  // press the button instead of starting or finishing a turn.
  const ownKeys = (e: KeyboardEvent) => {
    if (e.key === ' ' || e.key === 'Enter') e.stopPropagation()
  }

  const toLatest = () => {
    const el = log.current
    if (!el) return
    follow.current = true
    setBehind(false)
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }

  if (phase === 'offline' || phase === 'boot') return null

  const listening = phase === 'listening' || phase === 'waking'
  const busy = phase === 'thinking' || phase === 'tooling'
  const push = settings.inputMode === 'push'
  const lastAnswer = [...turns].reverse().find((t) => t.role === 'jarvis' && t.text)

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!draft.trim()) return
    onSend(draft)
    setDraft('')
  }

  return (
    <div
      className={`ax-deck ${scanOpen ? 'ax-deck-scan' : ''} ${expanded && !tuning ? 'ax-deck-expanded' : ''}`}
      style={{ ['--accent' as string]: accentFor(phase, ui) }}>
      {/* The timing panel takes the card's place rather than stacking on it:
          the deck is height-capped under the reactor, and two panels in that
          space crushed the conversation to a sliver. */}
      {tuning ? (
        <Tuning />
      ) : (
        <section className="ax-panel ax-convo" aria-label="Conversation">
          <header className="ax-convo-head">
            <span className={`ax-avatar ${listening || busy || phase === 'speaking' ? 'live' : ''}`} />
            <span className="ax-convo-who">
              <span className="ax-convo-name">JARVIS</span>
              <span className={`ax-convo-state ${phase === 'dormant' ? 'ax-ok' : 'ax-busy'}`}>
                <span className="ax-sys-dot" />
                {presence[phase]}
              </span>
            </span>
            <span className="ax-convo-acts">
              <button
                type="button"
                className={`ax-icon-btn sm ${expanded ? 'on' : ''}`}
                onClick={() => setExpanded((v) => !v)}
                onKeyDown={ownKeys}
                aria-pressed={expanded}
                title={expanded ? 'Collapse conversation' : 'Expand conversation for reading'}
                aria-label={expanded ? 'Collapse conversation' : 'Expand conversation'}
              >
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  {expanded ? (
                    <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />
                  ) : (
                    <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
                  )}
                </svg>
              </button>
              <button
                type="button"
                className="ax-icon-btn sm"
                disabled={!lastAnswer}
                onClick={() => lastAnswer && void navigator.clipboard?.writeText(plainAnswer(lastAnswer.text))}
                title="Copy last answer"
                aria-label="Copy last answer"
              >
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden>
                  <rect x="8" y="8" width="12" height="12" rx="2" />
                  <path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" />
                </svg>
              </button>
              <button
                type="button"
                className="ax-icon-btn sm"
                disabled={turns.length === 0}
                onClick={() => clearScreen('transcript')}
                title="Clear conversation from screen"
                aria-label="Clear conversation from screen"
              >
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden>
                  <path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13" />
                </svg>
              </button>
            </span>
          </header>

          {ui.chrome.transcript && (
            <div
              className="ax-log"
              ref={log}
              onScroll={onLogScroll}
              onWheel={(e) => e.deltaY < 0 && stopFollowing()}
              onKeyDown={(e) => UP_KEYS.has(e.key) && stopFollowing()}
              // Only a press on the log itself, not on a message, is the
              // scrollbar. Touch is left to the touch events: a pan cancels
              // its pointer as soon as it starts.
              onPointerDown={(e) => {
                if (e.pointerType !== 'touch') held.current = e.target === e.currentTarget
              }}
              onTouchStart={() => (held.current = true)}
              onTouchEnd={() => (held.current = false)}
              onTouchCancel={() => (held.current = false)}
              role="log"
              aria-live="polite"
              aria-label="Conversation history"
              // Focusable so the arrow and Page keys scroll it.
              tabIndex={0}
            >
              <div className="ax-log-body" ref={logBody}>
                {turns.length === 0 && !caption && (
                  <div className="ax-msg ax-msg-jarvis">
                    <p>Ready when you are.</p>
                    <p className="ax-dim">
                      You can ask me about fault codes, scan reports, repairs, or anything automotive.
                    </p>
                  </div>
                )}
                <AnimatePresence initial={false}>
                  {turns.slice(-VISIBLE_TURNS).map((t) => (
                    <motion.div
                      key={t.id}
                      className={`ax-msg ax-msg-${t.role}`}
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ type: 'spring', stiffness: 320, damping: 32 }}
                    >
                      {/* Only his half decodes. What the user said was never
                          transmitted from anywhere — dressing it up as machine
                          output would be a lie about where the words came from. */}
                      {t.role === 'jarvis' ? <AnswerText text={t.text} /> : t.text}
                      {t.id === lastAnswer?.id && !busy && phase !== 'speaking' && splitAnswer(t.text).detail && (
                        <button
                          type="button"
                          className="ax-readall"
                          disabled={!voiceResponse}
                          onClick={() => onSend('Read the full answer aloud')}
                          title={voiceResponse ? 'Have the whole written answer read out' : 'Voice Response is off'}
                        >
                          Read full answer aloud
                        </button>
                      )}
                      {t.role === 'jarvis' && visuals[t.id] && <VisualStrip turnId={t.id} set={visuals[t.id]} />}
                      {t.role === 'jarvis' && web[t.id] && <WebNotes notes={web[t.id]} />}
                    </motion.div>
                  ))}
                </AnimatePresence>
                {/* What the recogniser has so far, before it becomes a turn. */}
                {caption && <div className="ax-msg ax-msg-user ax-msg-pending">{caption}</div>}
                {busy && (
                  <div className="ax-msg ax-msg-jarvis ax-typing" aria-label="JARVIS is thinking">
                    <i />
                    <i />
                    <i />
                  </div>
                )}
              </div>
            </div>
          )}
          {ui.chrome.transcript && behind && (
            <button type="button" className="ax-jump" onClick={toLatest} onKeyDown={ownKeys}>
              Jump to latest
              <Icon name="chevron" size={14} />
            </button>
          )}
        </section>
      )}

      {ui.chrome.suggestions && !tuning && !scanOpen && (
        <div className="ax-chips">
          {CHIPS.map((c) => (
            <button key={c.label} type="button" className="ax-chip" onClick={() => setDraft(c.prompt, true)}>
              {c.label}
              <Icon name="chevron" size={14} />
            </button>
          ))}
        </div>
      )}

      <form className="ax-composer" onSubmit={submit}>
        <button
          type="button"
          className={`ax-mic ${listening ? 'on' : ''}`}
          onClick={listening ? onFinish : onTalk}
          disabled={!voiceMode}
          title={
            !voiceMode ? 'Voice Mode is off' : listening ? 'Send what you have said (Enter)' : 'Start listening (Space)'
          }
          aria-label={!voiceMode ? 'Voice Mode is off' : listening ? 'Finish speaking' : 'Start listening'}
        >
          <Icon name="mic" size={24} />
        </button>
        <input
          ref={input}
          className="ax-input"
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={
            !voiceMode ? 'Voice Mode OFF — type your message…' : listening ? 'Listening…' : 'Speak to JARVIS or type your message…'
          }
          aria-label="Message JARVIS"
          autoComplete="off"
          spellCheck
        />
        <button
          type="button"
          className={`ax-icon-btn ${tuning ? 'on' : ''}`}
          onClick={() => setTuning(!tuning)}
          aria-expanded={tuning}
          title="Voice timing"
          aria-label="Voice timing"
        >
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden>
            <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
            <circle cx="16" cy="7" r="2" />
            <circle cx="8" cy="17" r="2" />
          </svg>
        </button>
        <button type="submit" className="ax-send" disabled={!draft.trim()} aria-label="Send">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden>
            <path d="M21 3 3 10.5l7.5 3L14 21z" />
            <path d="m10.5 13.5 4-4" />
          </svg>
        </button>
      </form>

      <div className="ax-modes">
        <button
          type="button"
          role="switch"
          aria-checked={voiceMode}
          className={`ax-mode ax-voice-master ${voiceMode ? 'on' : 'off'}`}
          onClick={() => setVoiceMode(!voiceMode)}
          title={
            voiceMode
              ? 'Microphone, wake word and speech are on. Turn off to use typed chat only.'
              : 'No microphone, no wake word, nothing spoken. Typed chat still works.'
          }
        >
          <span className="ax-mode-radio" />
          <span>
            Voice Mode
            <small>{voiceMode ? 'ON' : 'OFF · typed chat only'}</small>
          </span>
        </button>
        <div
          className={`ax-mode static ${voiceMode ? '' : 'ax-mode-paused'}`}
          title={voiceMode ? 'Say “Hey JARVIS” any time he is on standby' : 'The wake word is off while Voice Mode is off'}
        >
          <Icon name="mic" size={18} />
          <span>
            Wake Word
            <small>{voiceMode ? 'JARVIS' : 'Off'}</small>
          </span>
        </div>
        <div className="ax-mode-pair" role="radiogroup" aria-label="Voice input mode">
          <button
            type="button"
            role="radio"
            aria-checked={!push}
            className={`ax-mode ${!push ? 'on' : ''}`}
            onClick={() => setSettings({ inputMode: 'auto' })}
            title="Send automatically when you stop talking"
          >
            <span className="ax-mode-radio" />
            <span>
              Auto Listen
              <small>Hands Free</small>
            </span>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={push}
            className={`ax-mode ${push ? 'on' : ''}`}
            onClick={() => setSettings({ inputMode: 'push' })}
            title="Nothing is sent until you press the mic again or Enter"
          >
            <span className="ax-mode-radio" />
            <span>
              Push to Talk
              <small>Press to Send</small>
            </span>
          </button>
        </div>
        <label className="ax-mode static ax-timeout">
          <span>
            <span className="ax-wide">Conversation </span>Timeout
          </span>
          <select value={followUpMs} onChange={(e) => setFollowUpMs(Number(e.target.value))}>
            {FOLLOW_UP_CHOICES.map((ms) => (
              <option key={ms} value={ms}>
                {ms / 1000}s
              </option>
            ))}
          </select>
        </label>
        <label
          className="ax-mode static ax-timeout"
          title="Auto reasons in depth about fault codes and symptoms, and answers everything else quickly"
        >
          <span>Reasoning</span>
          <select value={responseMode} onChange={(e) => setResponseMode(e.target.value as ResponseMode)}>
            {RESPONSE_MODES.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <label
          className="ax-mode static ax-timeout"
          title="How much a diagnostic answer writes out. Say “more detail” for a deeper answer to the last question."
        >
          <span>Answer Detail</span>
          <select value={answerDetail} onChange={(e) => setAnswerDetail(e.target.value as AnswerDetail)}>
            {ANSWER_DETAILS.map((d) => (
              <option key={d.value} value={d.value} title={d.hint}>
                {d.label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          role="switch"
          aria-checked={voiceResponse}
          className={`ax-mode ax-timeout ax-voice-switch ${voiceResponse ? 'on' : ''}`}
          onClick={() => setVoiceResponse(!voiceResponse)}
          title={
            !voiceMode
              ? 'Kept as set, and applied when Voice Mode is turned back on'
              : voiceResponse
                ? 'Speaks a short summary; the full answer is always on screen'
                : 'Nothing is spoken; answers are shown in full and the microphone still works'
          }
        >
          <span className="ax-mode-radio" />
          <span>
            Voice Response
            <small>{responseLabel({ voiceMode, voiceResponse })}</small>
          </span>
        </button>
      </div>
    </div>
  )
}
