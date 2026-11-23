import { useEffect, useRef, type KeyboardEvent } from 'react'
import { useStore, FOLLOW_UP_CHOICES, RESPONSE_MODES, type ResponseMode } from '../store'
import { ENDPOINT_LIMITS } from '../lib/turn'
import { ANSWER_DETAILS, type AnswerDetail } from '../lib/answer'
import { responseLabel } from '../lib/voiceMode'
import { useNav } from '../navStore'
import { Icon, SystemStatus } from './Shell'
import { Updates } from './Updates'
import { AiSetup } from './AiSetup'
import { VoiceId } from './VoiceId'
import { voiceIdGate } from '../lib/voiceIdPolicy'
import { VoiceOutput } from './VoiceOutput'
import { StartupSetting } from './StartupSetting'
import { Personalisation } from './Personalisation'

/**
 * Settings, as a page of their own rather than a drawer over the
 * conversation: system status, how the conversation works, voice timing,
 * startup and tray, updates, the Claude connection and Voice ID.
 *
 * Every control here is the one that was in the conversation deck before,
 * moved, with the same store fields behind it. The protected voice settings
 * components (VoiceOutput, StartupSetting, VoiceId) are rendered as they are.
 */

/** How the conversation runs: Voice Mode, listening, timeout, reasoning, detail, Voice Response. */
function ConversationSettings() {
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
  const push = settings.inputMode === 'push'
  return (
    <section className="ax-panel ax-set-section" aria-labelledby="set-convo">
      <h2 className="ax-h" id="set-convo">
        Conversation
      </h2>
      <div className="ax-modes ax-set-modes">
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
        <button
          type="button"
          role="switch"
          aria-checked={voiceResponse}
          className={`ax-mode ax-voice-switch ${voiceResponse ? 'on' : ''}`}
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
      </div>
      <div className="ax-set-selects">
        <label className="ax-field">
          <span>Conversation timeout</span>
          <select value={followUpMs} onChange={(e) => setFollowUpMs(Number(e.target.value))}>
            {FOLLOW_UP_CHOICES.map((ms) => (
              <option key={ms} value={ms}>
                {ms === 0 ? 'Off' : `${ms / 1000}s`}
              </option>
            ))}
          </select>
          <small>How long he keeps listening after answering. Off: say Hey JARVIS or press the microphone each time.</small>
        </label>
        <label className="ax-field" title="Auto reasons in depth about fault codes and symptoms, and answers everything else quickly">
          <span>Reasoning</span>
          <select value={responseMode} onChange={(e) => setResponseMode(e.target.value as ResponseMode)}>
            {RESPONSE_MODES.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <label className="ax-field" title="How much a diagnostic answer writes out. Say “more detail” for a deeper answer to the last question.">
          <span>Answer detail</span>
          <select value={answerDetail} onChange={(e) => setAnswerDetail(e.target.value as AnswerDetail)}>
            {ANSWER_DETAILS.map((d) => (
              <option key={d.value} value={d.value} title={d.hint}>
                {d.label}
              </option>
            ))}
          </select>
        </label>
      </div>
    </section>
  )
}

function VoiceTiming() {
  const settings = useStore((s) => s.voiceSettings)
  const setSettings = useStore((s) => s.setVoiceSettings)
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`
  return (
    <section className="ax-panel ax-set-section" aria-labelledby="set-timing">
      <h2 className="ax-h" id="set-timing">
        Voice timing
      </h2>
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
      <button type="button" className="ax-link ax-set-reset" onClick={() => setSettings(null)}>
        Reset defaults
      </button>
    </section>
  )
}

function DeveloperMode() {
  const developerMode = useStore((s) => s.developerMode)
  const setDeveloperMode = useStore((s) => s.setDeveloperMode)
  return (
    <section className="ax-panel ax-set-section" aria-labelledby="set-dev">
      <h2 className="ax-h" id="set-dev">
        Developer
      </h2>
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
      <p className="ax-set-note">Press D anywhere for the voice diagnostics panel: what the microphone heard and what speech played.</p>
    </section>
  )
}

export function SettingsPage({ onMicRetry }: { onMicRetry: () => void }) {
  const go = useNav((s) => s.go)
  const heading = useRef<HTMLHeadingElement>(null)
  // Focus lands on the page, so a keyboard user starts at its top.
  useEffect(() => heading.current?.focus(), [])
  // Space and Enter are global talk keys (App.tsx); inside Settings they press
  // the control under focus. Escape goes back to Home.
  const keys = (e: KeyboardEvent) => {
    if (e.key === ' ' || e.key === 'Enter') e.stopPropagation()
    if (e.key === 'Escape') {
      e.stopPropagation()
      e.preventDefault()
      go('home')
    }
  }
  return (
    <div className="ax-page ax-settings" role="region" aria-labelledby="set-title" onKeyDown={keys}>
      <header className="ax-page-head">
        <h1 className="ax-page-title" id="set-title" ref={heading} tabIndex={-1}>
          Settings
        </h1>
      </header>
      <div className="ax-page-body ax-set-body">
        <section className="ax-set-group" aria-labelledby="set-g-status">
          <h2 className="ax-set-gh" id="set-g-status">Status</h2>
          <SystemStatus onMicRetry={onMicRetry} />
        </section>
        <section className="ax-set-group" aria-labelledby="set-g-conv">
          <h2 className="ax-set-gh" id="set-g-conv">Conversation</h2>
          <ConversationSettings />
        </section>
        <section className="ax-set-group ax-tune" aria-labelledby="set-g-you">
          <h2 className="ax-set-gh" id="set-g-you">Personalisation</h2>
          <Personalisation />
        </section>
        <section className="ax-set-group ax-tune" aria-labelledby="set-g-voice">
          <h2 className="ax-set-gh" id="set-g-voice">Voice</h2>
          <VoiceOutput />
          <VoiceTiming />
          {voiceIdGate() ? (
            <VoiceId />
          ) : (
            <p className="ax-set-note">Voice ID is off. JARVIS answers whoever says Hey JARVIS, or presses the microphone or Space.</p>
          )}
        </section>
        <section className="ax-set-group ax-tune" aria-labelledby="set-g-start">
          <h2 className="ax-set-gh" id="set-g-start">Startup and updates</h2>
          <StartupSetting />
          <Updates />
        </section>
        <section className="ax-set-group ax-tune" aria-labelledby="set-g-ai">
          <h2 className="ax-set-gh" id="set-g-ai">AI</h2>
          <AiSetup />
        </section>
        <section className="ax-set-group" aria-labelledby="set-g-dev">
          <h2 className="ax-set-gh" id="set-g-dev">Developer</h2>
          <DeveloperMode />
        </section>
      </div>
    </div>
  )
}
