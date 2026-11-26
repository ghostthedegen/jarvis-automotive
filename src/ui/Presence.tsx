import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { useStore } from '../store'
import { presenceNow, useAssistant } from '../assistantStore'
import { useNav } from '../navStore'
import { useReveal } from '../revealStore'
import { captionFor } from '../lib/assistant/caption'
import { PRESENCE_LABEL, type Presence as PresenceState } from '../lib/assistant/presence'
import { ResultStage } from './AssistantHud'
import { Icon } from './Shell'

/**
 * Everything of JARVIS's own that is not the core itself:
 *
 * - an invisible hit area on the core: click it for the text and microphone
 *   controls;
 * - one caption beside the core — the words being heard, a real step being
 *   worked on, or a real failure with its fix;
 * - the result on stage: under the raised core on Home, in a side sheet over
 *   Automotive;
 * - the composer, only when asked for.
 *
 * When nothing is happening, none of it shows: idle Home is the core alone.
 */

/** The core's state, re-read while a brief state (heard, presenting…) can lapse. */
function usePresenceState(): PresenceState {
  useStore((s) => s.phase)
  useAssistant((s) => s.lifecycle)
  useAssistant((s) => s.marks)
  useAssistant((s) => s.sleeping)
  const [ticks, tick] = useState(0)
  const p = presenceNow()
  useEffect(() => {
    if (p !== 'heard' && p !== 'presenting' && p !== 'interrupted' && p !== 'error') return
    // Every tick re-runs this while the brief state lasts, so it always lapses.
    const t = setTimeout(() => tick((n) => n + 1), 260)
    return () => clearTimeout(t)
  }, [p, ticks])
  return p
}

/** Space and Enter are global talk keys (App.tsx): on these controls they press the control. */
const ownKeys = (e: ReactKeyboardEvent) => {
  if (e.key === ' ' || e.key === 'Enter') e.stopPropagation()
}

/** Whether a key event belongs to something being typed into. */
function typingIn(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null
  if (!el) return false
  const tag = el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable
}

export function Presence({
  onSend,
  onTalk,
  onFinish,
  onMicRetry,
}: {
  onSend: (text: string) => void
  onTalk: () => void
  onFinish: () => void
  onMicRetry: () => void
}) {
  const phase = useStore((s) => s.phase)
  const live = useStore((s) => s.caption)
  const voiceMode = useStore((s) => s.voiceMode)
  const mic = useStore((s) => s.mic)
  const draft = useStore((s) => s.draft)
  const draftAt = useStore((s) => s.draftAt)
  const setDraft = useStore((s) => s.setDraft)
  const task = useAssistant((s) => s.lifecycle.task)
  const currentId = useAssistant((s) => s.currentId)
  const area = useNav((s) => s.area)
  const composer = useReveal((s) => s.composer)
  const setComposer = useReveal((s) => s.setComposer)
  const presence = usePresenceState()
  const reduced = useReducedMotion()
  const input = useRef<HTMLInputElement>(null)
  const [dismissed, setDismissed] = useState<string | null>(null)

  const up = phase !== 'offline' && phase !== 'boot'
  const listening = phase === 'listening' || phase === 'waking'
  const micError = up && voiceMode && mic?.state === 'error' ? mic.detail : null
  const caption = captionFor({ presence, live, task, micError, dismissed })
  const onPage = area === 'library' || area === 'settings' || area === 'globe'

  // A starter put in the box (a quick action, "Ask"): bring the composer out
  // and hand over the cursor at the end of it.
  useEffect(() => {
    if (!draftAt) return
    setComposer(true)
  }, [draftAt, setComposer])
  useEffect(() => {
    if (!composer || !input.current) return
    const el = input.current
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }, [composer, draftAt])

  // Keys with nothing focused: "/" opens the composer; Escape closes, in
  // order, the composer, a maximised block, an expanded result, the result,
  // then the area.
  useEffect(() => {
    if (!up) return
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented && e.key !== 'Escape') return
      if (typingIn(e.target) || e.ctrlKey || e.metaKey || e.altKey) return
      if (document.querySelector('[role="alertdialog"]')) return
      if (e.key === 'Escape') {
        // An image open over the result closes on its own (Visuals.tsx); only
        // the topmost layer answers a press.
        if (document.querySelector('.ax-lightbox')) return
        const a = useAssistant.getState()
        let handled = true
        if (useReveal.getState().composer) useReveal.getState().setComposer(false)
        else if (a.maximised) a.maximise(null)
        else if (a.showAll) a.setShowAll(false)
        else if (a.currentId) a.close()
        else if (useNav.getState().area !== 'home') useNav.getState().go('home')
        else handled = false
        // One press does one thing: a dismissal here is consumed, so App's
        // Escape (standing the voice loop down) only runs when nothing was
        // open to close.
        if (handled) e.preventDefault()
        return
      }
      // "/" brings the composer out. Not any letter: bare letters are already
      // developer keys (G camera, T audio test, D diagnostics).
      if (e.key === '/') {
        e.preventDefault()
        useReveal.getState().setComposer(true)
      }
    }
    // Capture phase: runs before App's own window listener, whatever order
    // the two effects registered in.
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [up])

  if (!up) return null

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!draft.trim()) return
    onSend(draft)
    setDraft('')
    setComposer(false)
  }
  const composerKeys = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      setComposer(false)
      input.current?.blur()
    }
  }

  const fade = reduced ? { initial: false, animate: { opacity: 1 }, exit: { opacity: 0 } } : { initial: { opacity: 0, y: 6 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0, y: -4 } }
  const showStage = !!currentId && !onPage

  return (
    <div className={`pr pr-${area} ${showStage ? 'pr-presenting' : ''}`} data-presence={presence}>
      {area === 'home' && (
        <button
          type="button"
          className="pr-core-hit"
          data-core-hit
          onKeyDown={ownKeys}
          onClick={() => setComposer(true)}
          aria-label={`JARVIS · ${PRESENCE_LABEL[presence]}. Show the text and microphone controls`}
        />
      )}

      <div className="pr-caption" role="status" aria-live="polite">
        <AnimatePresence mode="wait">
          {caption.kind !== 'none' && (
            <motion.div key={caption.kind + ('text' in caption ? caption.text : '')} className={`pr-line pr-${caption.kind}`} transition={{ duration: 0.25 }} {...fade}>
              {caption.kind === 'listening' && !caption.text ? <span className="pr-dim">Listening</span> : <span>{caption.text}</span>}
              {caption.kind === 'error' && (
                <span className="pr-fix">
                  {caption.retry === 'mic' && (
                    <button type="button" className="pr-link" onKeyDown={ownKeys} onClick={onMicRetry}>
                      Retry microphone
                    </button>
                  )}
                  {caption.retry === 'request' && task?.text && (
                    <button type="button" className="pr-link" onKeyDown={ownKeys} onClick={() => onSend(task.text)}>
                      Try again
                    </button>
                  )}
                  {caption.requestId && (
                    <button type="button" className="pr-link" onKeyDown={ownKeys} onClick={() => setDismissed(caption.requestId)}>
                      Dismiss
                    </button>
                  )}
                </span>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <AnimatePresence>
        {showStage && (
          <motion.div key="stage" className="pr-stage" transition={{ duration: reduced ? 0 : 0.3, ease: [0.2, 0.8, 0.2, 1] }} {...fade}>
            <ResultStage />
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {composer && (
          <motion.form key="composer" className="pr-composer" onSubmit={submit} transition={{ duration: reduced ? 0 : 0.2 }} {...fade}>
            <button
              type="button"
              className={`pr-mic ${listening ? 'on' : ''}`}
              onKeyDown={ownKeys}
              onClick={listening ? onFinish : onTalk}
              disabled={!voiceMode}
              title={!voiceMode ? 'Voice Mode is off' : listening ? 'Send what you have said (Enter)' : 'Start listening (Space)'}
              aria-label={!voiceMode ? 'Voice Mode is off' : listening ? 'Finish speaking' : 'Start listening'}
            >
              <Icon name="mic" size={20} />
            </button>
            <input
              ref={input}
              className="pr-input"
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={composerKeys}
              placeholder={listening ? 'Listening…' : 'Ask JARVIS anything'}
              aria-label="Message JARVIS"
              autoComplete="off"
              spellCheck
            />
            <button type="submit" className="pr-send" onKeyDown={ownKeys} disabled={!draft.trim()} aria-label="Send">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden>
                <path d="M21 3 3 10.5l7.5 3L14 21z" />
                <path d="m10.5 13.5 4-4" />
              </svg>
            </button>
            <button type="button" className="pr-close" onKeyDown={ownKeys} onClick={() => setComposer(false)} aria-label="Hide" title="Hide (Esc)">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
          </motion.form>
        )}
      </AnimatePresence>
    </div>
  )
}
